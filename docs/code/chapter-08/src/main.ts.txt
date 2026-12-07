import { app, BrowserWindow, dialog, ipcMain, protocol, session } from 'electron'
import type { IpcMainInvokeEvent } from 'electron'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { CANCEL_CHANNEL, CLEAR_SESSION_CHANNEL, EVENT_CHANNEL, FILE_RUN_CHANNEL, MCP_STATE_CHANNEL, RUN_CHANNEL, SEARCH_CHANNEL, SELECT_CHANNEL, SESSION_STATE_CHANNEL, STATUS_CHANNEL, TaskCancelled, TaskError, parseTaskId, parseTaskRequest } from './contracts.ts'
import type { McpState, StopReason, TaskEvent, TaskMode, TaskResult } from './contracts.ts'
import { runAgent } from './agent.ts'
import { formatMcpConfirmDetail, StdioMcpClient } from './mcp-client.ts'
import { createModel, modelEndpoint } from './model.ts'
import type { ModelConfig } from './model.ts'
import { parseApiMode, parseStreamFlag } from './protocol.ts'
import type { ApiMode, Message } from './protocol.ts'
import { collectSystemStatus } from './system-status.ts'
import { formatContentSearchConfirmDetail, searchFileContent } from './content-search.ts'
import { formatExcerptConfirmDetail, readFileExcerpt } from './file-excerpt.ts'
import { normalizeSearchRoot, parseSearchQuery, searchFiles } from './file-search.ts'
import { SessionStore } from './session.ts'
import type { ContextBuildResult, SessionSnapshot } from './session.ts'
import { modelTools } from './tools.ts'
import { TraceRecorder, TraceStore } from './trace.ts'

const pageUrl = 'assistant://app/index.html'
const traceStore = new TraceStore()
const sessionStore = new SessionStore()
let traceEpoch = 0
let sessionEpoch = 0
let mainWindow: BrowserWindow | null = null
let active: { taskId: string; controller: AbortController } | null = null
let selecting = false
let grant: { owner: BrowserWindow; root: string; expires: number } | null = null
let grantTimer: ReturnType<typeof setTimeout> | undefined

function clearEphemeralStores(): void {
  traceEpoch++
  sessionEpoch++
  traceStore.clear()
  sessionStore.clear()
}

function releaseGrant(): void {
  grant = null
  clearTimeout(grantTimer)
}

function takeGrant(): string {
  const current = grant
  releaseGrant()
  if (!current || current.owner !== mainWindow || current.expires <= Date.now()) {
    throw new TaskError('没有可用的一次目录授权，请重新选择目录。', 'config_error')
  }
  return current.root
}

async function confirmSend(
  message: string,
  detail: string,
  signal: AbortSignal,
  declineMessage = '已拒绝发送，本次 AI 文件任务未完成；目录授权已释放。',
  confirmLabel = '同意发送',
): Promise<void> {
  signal.throwIfAborted()
  const owner = mainWindow
  if (!owner) throw new TaskCancelled('窗口已关闭。', 'window_closed')
  let response: number
  try {
    response = await new Promise<number>((resolve, reject) => {
      const aborted = () => reject(signal.reason)
      signal.addEventListener('abort', aborted, { once: true })
      void dialog.showMessageBox(owner, {
        type: 'warning', title: '确认发送给模型服务', message, detail,
        buttons: ['取消', confirmLabel], defaultId: 0, cancelId: 0, noLink: true, signal,
      }).then(result => resolve(result.response), reject).finally(() => signal.removeEventListener('abort', aborted))
    })
  } catch (error) {
    signal.throwIfAborted()
    if (error instanceof TaskCancelled || error instanceof TaskError) throw error
    throw new TaskError('确认对话框失败，本次任务未发送。', 'tool_error')
  }
  signal.throwIfAborted()
  if (owner !== mainWindow || owner.isDestroyed()) throw new TaskCancelled('窗口已关闭。', 'window_closed')
  if (response !== 1) throw new TaskCancelled(declineMessage, 'approval_declined')
}

function parseMcpDemoFlag(value?: string): boolean {
  if (value === undefined) return false
  const normalized = value.trim().toLowerCase()
  if (normalized === '' || normalized === 'false' || normalized === '0') return false
  if (normalized === 'true' || normalized === '1') return true
  throw new TaskError('ASSISTANT_MCP_DEMO 配置无效，仅支持 true、false、1 或 0。', 'config_error')
}

function getMcpState(): McpState {
  const enabled = parseMcpDemoFlag(process.env.ASSISTANT_MCP_DEMO)
  return enabled ? { enabled: true, serverId: 'demo' } : { enabled: false }
}

function formatSessionNotice(context: ContextBuildResult): string {
  return `本次将附带最近 ${context.includedTurns} 轮历史（已裁剪 ${context.droppedTurns} 轮，约 ${context.estimatedChars} 字符 / 约 ${context.estimatedTokens} 估算 Token）；绝不含旧文件名、旧文件正文或旧目录授权。`
}

function loadModelConfig(): { config: ModelConfig; apiMode: ApiMode; stream: boolean } {
  const apiMode = parseApiMode(process.env.ASSISTANT_API_MODE)
  const stream = parseStreamFlag(process.env.ASSISTANT_STREAM)
  return {
    apiMode,
    stream,
    config: {
      model: process.env.ASSISTANT_MODEL || '',
      baseURL: process.env.ASSISTANT_BASE_URL || '',
      apiKey: process.env.ASSISTANT_API_KEY || '',
      apiMode,
      stream,
    },
  }
}

function formatServiceTarget(endpoint: URL, apiMode: ApiMode, stream: boolean): string {
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(endpoint.hostname)
  return `${endpoint.host}（${local ? '本机服务' : '网络服务'} · ${apiMode} · ${stream ? '流式' : '非流式'}）`
}

function commitCompletedTurn(
  owner: BrowserWindow | null,
  startSessionEpoch: number,
  mode: 'model_chat' | 'model_files' | 'model_mcp',
  taskId: string,
  userText: string,
  result: TaskResult,
): SessionSnapshot {
  if (
    !owner
    || owner !== mainWindow
    || owner.isDestroyed()
    || startSessionEpoch !== sessionEpoch
    || result.state !== 'completed'
  ) {
    return sessionStore.snapshot()
  }
  const statusSummary = result.snapshot
    ? {
        sampledAt: result.snapshot.sampledAt,
        cpuUsagePercent: result.snapshot.cpuUsagePercent,
        memoryTotalBytes: result.snapshot.memoryTotalBytes,
        memoryFreeBytes: result.snapshot.memoryFreeBytes,
      }
    : undefined
  if (mode === 'model_mcp') {
    return sessionStore.commitTurn({
      turnId: taskId,
      createdAt: new Date().toISOString(),
      mode,
      userText: '',
      assistantText: '',
      mcpTaskRedacted: true,
      ...(statusSummary ? { statusSummary } : {}),
    })
  }
  if (mode === 'model_files') {
    return sessionStore.commitTurn({
      turnId: taskId,
      createdAt: new Date().toISOString(),
      mode,
      userText: '',
      assistantText: '',
      fileTaskRedacted: true,
      ...(statusSummary ? { statusSummary } : {}),
    })
  }
  return sessionStore.commitTurn({
    turnId: taskId,
    createdAt: new Date().toISOString(),
    mode,
    userText,
    assistantText: result.text,
    ...(statusSummary ? { statusSummary } : {}),
  })
}

protocol.registerSchemesAsPrivileged([{ scheme: 'assistant', privileges: { standard: true, secure: true, supportFetchAPI: true } }])

function validateSender(event: IpcMainInvokeEvent): void {
  if (!mainWindow || event.sender !== mainWindow.webContents || event.senderFrame !== mainWindow.webContents.mainFrame || event.senderFrame.url !== pageUrl) {
    throw new TaskError('请求来源无效。', 'config_error')
  }
}

function publish(event: TaskEvent): void {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(EVENT_CHANNEL, event)
}

async function perform(
  taskId: string,
  mode: TaskMode,
  operation: (signal: AbortSignal, trace: TraceRecorder) => Promise<TaskResult>,
): Promise<TaskResult> {
  if (active || selecting) throw new TaskError('已有任务或目录选择正在进行。', 'config_error')
  const owner = mainWindow
  const startTraceEpoch = traceEpoch
  const controller = new AbortController()
  const timeoutSignal = AbortSignal.timeout(35_000)
  active = { taskId, controller }
  const signal = AbortSignal.any([controller.signal, timeoutSignal])
  const trace = new TraceRecorder({ taskId, mode })
  const persistTrace = (finalized: ReturnType<TraceRecorder['finish']>): void => {
    if (owner && owner === mainWindow && !owner.isDestroyed() && startTraceEpoch === traceEpoch) {
      traceStore.record(finalized)
    }
  }
  try {
    const result = await operation(signal, trace)
    signal.throwIfAborted()
    const stopReason: StopReason = result.stopReason ?? (result.state === 'completed' ? 'completed' : result.state === 'cancelled' ? 'cancelled' : 'tool_error')
    const finalized = trace.finish(result.state, stopReason)
    persistTrace(finalized)
    return { ...result, stopReason, trace: finalized }
  } catch (error) {
    if (controller.signal.aborted) {
      const closed = controller.signal.reason instanceof TaskCancelled && controller.signal.reason.stopReason === 'window_closed'
      const stopReason: StopReason = closed ? 'window_closed' : 'cancelled'
      const text = closed ? controller.signal.reason.message : '任务已取消，未继续执行操作。'
      const finalized = trace.finish('cancelled', stopReason)
      persistTrace(finalized)
      return { taskId, state: 'cancelled', stopReason, text, trace: finalized }
    }
    if (error instanceof TaskCancelled) {
      const stopReason: StopReason = error.stopReason ?? 'cancelled'
      const finalized = trace.finish('cancelled', stopReason)
      persistTrace(finalized)
      return { taskId, state: 'cancelled', stopReason, text: error.message, trace: finalized }
    }
    if (timeoutSignal.aborted || signal.aborted) {
      const finalized = trace.finish('failed', 'timeout')
      persistTrace(finalized)
      return { taskId, state: 'failed', stopReason: 'timeout', text: '任务超时，已停止。', trace: finalized }
    }
    if (error instanceof TaskError) {
      const stopReason: StopReason = error.stopReason ?? 'tool_error'
      const finalized = trace.finish('failed', stopReason)
      persistTrace(finalized)
      return { taskId, state: 'failed', stopReason, text: error.message, trace: finalized }
    }
    const stopReason: StopReason = mode === 'model_chat' || mode === 'model_files' || mode === 'model_mcp' ? 'model_error' : 'tool_error'
    const finalized = trace.finish('failed', stopReason)
    persistTrace(finalized)
    return { taskId, state: 'failed', stopReason, text: '请求失败，请检查本地模型配置或服务状态。', trace: finalized }
  } finally {
    active = null
  }
}

async function createWindow(): Promise<void> {
  const window = new BrowserWindow({
    title: 'AI 电脑助手', width: 1100, height: 800, minWidth: 360, minHeight: 540,
    backgroundColor: '#f7f9fa', autoHideMenuBar: true,
    webPreferences: { preload: join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false },
  })
  mainWindow = window
  window.webContents.on('will-navigate', event => event.preventDefault())
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.on('closed', () => {
    active?.controller.abort(new TaskCancelled('窗口已关闭。', 'window_closed'))
    releaseGrant()
    clearEphemeralStores()
    mainWindow = null
  })
  window.webContents.on('render-process-gone', () => {
    active?.controller.abort(new TaskCancelled('窗口已关闭。', 'window_closed'))
    releaseGrant()
    clearEphemeralStores()
  })
  await window.loadURL(pageUrl)
}

app.whenReady().then(async () => {
  try { process.loadEnvFile(join(app.getAppPath(), '.env')) } catch (error) {
    if (!(error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT')) throw error
  }
  const assets: Record<string, { file: string; type: string }> = {
    '/index.html': { file: 'index.html', type: 'text/html; charset=utf-8' },
    '/renderer.js': { file: 'renderer.js', type: 'text/javascript; charset=utf-8' },
    '/style.css': { file: 'style.css', type: 'text/css; charset=utf-8' },
  }
  protocol.handle('assistant', async request => {
    const url = new URL(request.url)
    const asset = url.hostname === 'app' ? assets[url.pathname] : undefined
    if (!asset) return new Response('Not found', { status: 404 })
    return new Response(await readFile(join(__dirname, asset.file), 'utf8'), { headers: { 'Content-Type': asset.type } })
  })
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
  ipcMain.handle(SELECT_CHANNEL, async (event, value: unknown) => {
    validateSender(event)
    if (value !== undefined) throw new TaskError('目录选择不接受路径或其他参数。')
    if (active || selecting) throw new TaskError('任务中不能切换目录，或目录选择正在进行。')
    const owner = mainWindow!
    selecting = true
    releaseGrant()
    try {
      const selection = await dialog.showOpenDialog(owner, { title: '授权下一次文件查找（5 分钟内有效）', properties: ['openDirectory'], buttonLabel: '使用此目录一次' })
      if (selection.canceled || selection.filePaths.length !== 1) return { selected: false }
      const root = await normalizeSearchRoot(selection.filePaths[0]!)
      if (owner !== mainWindow || owner.isDestroyed()) return { selected: false }
      grant = { owner, root, expires: Date.now() + 300_000 }
      grantTimer = setTimeout(releaseGrant, 300_000)
      grantTimer.unref()
      return { selected: true, expiresAt: grant.expires }
    } finally { selecting = false }
  })
  ipcMain.handle(SEARCH_CHANNEL, (event, value: unknown) => {
    validateSender(event)
    if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).sort().join(',') !== 'query,taskId') throw new TaskError('查找请求只接受 taskId 和 query。')
    const request = value as Record<string, unknown>
    const taskId = parseTaskId(request.taskId)
    const query = parseSearchQuery(request.query)
    return perform(taskId, 'local_search', async (signal, trace) => {
      const root = takeGrant()
      publish({ taskId, stage: 'tool', message: '本地文件名查找，不经过模型' })
      const span = trace.startSpan('tool', 'tool.search_files', { toolName: 'search_files' })
      let search
      try {
        search = await searchFiles(root, query, signal)
      } catch (error) {
        span.end(signal.aborted ? 'cancelled' : 'error')
        throw error
      }
      span.end(search.ioErrors > 0 ? 'error' : 'ok', {
        meta: { resultCount: search.paths.length, scannedEntries: search.scannedEntries, partial: search.partial },
      })
      return {
        taskId,
        state: search.ioErrors ? 'failed' : 'completed',
        stopReason: search.ioErrors ? 'tool_error' : 'completed',
        text: search.ioErrors ? '查找遇到 I/O 错误，结果不完整。' : search.partial ? '查找达到限制，以下仅为部分结果。' : search.paths.length ? '本地查找完成，未调用模型。' : '本次范围内未找到匹配文件名。',
        search,
      }
    })
  })
  ipcMain.handle(FILE_RUN_CHANNEL, (event, value: unknown) => {
    validateSender(event)
    const request = parseTaskRequest(value)
    if (request.useMcp === true) {
      throw new TaskError('AI 文件任务与外部 MCP 工具任务请分开执行。', 'config_error')
    }
    const owner = mainWindow
    const startSessionEpoch = sessionEpoch
    return perform(request.taskId, 'model_files', async (signal, trace) => {
      const root = takeGrant()
      const allowedPaths = new Set<string>()
      let excerptCount = 0
      const { config, apiMode, stream } = loadModelConfig()
      trace.setProtocol({ apiMode, streamed: stream })
      const endpoint = modelEndpoint(config)
      const target = formatServiceTarget(endpoint, apiMode, stream)
      const useSession = request.useSession === true
      const context = useSession ? sessionStore.buildContext() : undefined
      const contextMeta = context
        ? {
            includedTurns: context.includedTurns,
            droppedTurns: context.droppedTurns,
            estimatedChars: context.estimatedChars,
          }
        : undefined
      if (contextMeta) trace.setContext(contextMeta)
      const historyNotice = context && context.includedTurns > 0
        ? `\n多轮历史范围：${formatSessionNotice(context)}`
        : ''
      const approvalSpan = trace.startSpan(
        'approval',
        'approval.initial_send',
        contextMeta ? { meta: { context: contextMeta } } : undefined,
      )
      try {
        await confirmSend(`第一次发送：${target}`, `协议模式：${apiMode}（${stream ? '流式' : '非流式'}）。本轮输入及工具说明将发送给上述服务。不会附加所选目录的绝对路径或名称。${historyNotice}\n输入（JSON 转义）：\n${JSON.stringify(request.text)}\n工具说明：\n${JSON.stringify(modelTools(true))}`, signal)
      } catch (error) {
        if (error instanceof TaskCancelled) {
          approvalSpan.end(error.stopReason === 'approval_declined' ? 'declined' : 'cancelled')
        } else if (signal.aborted) {
          approvalSpan.end('cancelled')
        } else {
          approvalSpan.end('error')
        }
        throw error
      }
      approvalSpan.end('ok')
      const result = await runAgent(request, createModel(config, true), collectSystemStatus, signal, publish, {
        search: async (query, currentSignal) => {
          const searchResult = await searchFiles(root, query, currentSignal)
          for (const path of searchResult.paths) allowedPaths.add(path)
          return searchResult
        },
        searchContent: async (query, currentSignal) => {
          const contentResult = await searchFileContent(root, query, currentSignal)
          for (const match of contentResult.matches) allowedPaths.add(match.path)
          return contentResult
        },
        readExcerpt: async (args, currentSignal) => {
          if (excerptCount >= 2) throw new TaskError('单次任务最多读取两次文件摘录。', 'budget_exhausted')
          const excerptResult = await readFileExcerpt(root, allowedPaths, args, currentSignal)
          excerptCount++
          return excerptResult
        },
        confirmOutput: (output, currentSignal) => output.kind === 'search'
          ? confirmSend(`回传查找结果：${target}`, `以下相对路径及计数将发送给模型；文件名是不可信数据。拒绝将停止本次任务。\n${JSON.stringify(output.data, null, 2)}`, currentSignal)
          : output.kind === 'content_search'
            ? confirmSend(`回传正文检索片段：${target}`, formatContentSearchConfirmDetail(output.data), currentSignal)
            : confirmSend(`回传文件正文摘录：${target}`, formatExcerptConfirmDetail(output.data), currentSignal),
      }, trace, context && context.includedTurns > 0 ? context.messages : undefined)
      signal.throwIfAborted()
      if (!useSession) return result
      const sessionSnapshot = commitCompletedTurn(owner, startSessionEpoch, 'model_files', request.taskId, request.text, result)
      return { ...result, session: sessionSnapshot }
    })
  })
  ipcMain.handle(RUN_CHANNEL, (event, value: unknown) => {
    validateSender(event)
    const request = parseTaskRequest(value)
    const owner = mainWindow
    const startSessionEpoch = sessionEpoch
    const useMcp = request.useMcp === true
    const mode: TaskMode = useMcp ? 'model_mcp' : 'model_chat'
    return perform(request.taskId, mode, async (signal, trace) => {
      if (useMcp) {
        if (!parseMcpDemoFlag(process.env.ASSISTANT_MCP_DEMO)) {
          throw new TaskError('尚未启用内置演示 MCP 服务，请设置 ASSISTANT_MCP_DEMO=true 后重试。', 'config_error')
        }
        const { config, apiMode, stream } = loadModelConfig()
        trace.setProtocol({ apiMode, streamed: stream })
        const endpoint = modelEndpoint(config)
        const target = formatServiceTarget(endpoint, apiMode, stream)
        const demoServerScript = join(app.getAppPath(), 'scripts', 'mcp-demo-server.mjs')
        const mcpClient = new StdioMcpClient({
          serverId: 'demo',
          command: process.execPath,
          args: [demoServerScript],
          electronRunAsNode: true,
        })
        try {
          publish({ taskId: request.taskId, stage: 'tool', message: '连接内置只读演示 MCP 服务并发现工具' })
          await mcpClient.connect(signal)
          const discovered = await mcpClient.listTools(signal)
          if (discovered.length === 0) {
            throw new TaskError('外部 MCP 服务未暴露可用工具。', 'tool_error')
          }
          const model = createModel(
            config,
            false,
            discovered.map(tool => ({
              name: tool.namespacedName,
              description: tool.description,
              parameters: tool.parameters,
            })),
          )
          const useSession = request.useSession === true
          const context = useSession ? sessionStore.buildContext() : undefined
          const contextMeta = context
            ? {
                includedTurns: context.includedTurns,
                droppedTurns: context.droppedTurns,
                estimatedChars: context.estimatedChars,
              }
            : undefined
          if (contextMeta) trace.setContext(contextMeta)
          const historyNotice = context && context.includedTurns > 0
            ? `\n多轮历史范围：${formatSessionNotice(context)}`
            : ''
          const approvalSpan = trace.startSpan(
            'approval',
            'approval.initial_send',
            contextMeta ? { meta: { context: contextMeta } } : undefined,
          )
          try {
            await confirmSend(
              `第一次发送（含 MCP 工具）：${target}`,
              `协议模式：${apiMode}（${stream ? '流式' : '非流式'}）。本轮输入与已发现的外部 MCP 工具清单将发送给上述服务；子进程仅获得最小白名单环境变量，不含凭据。${historyNotice}\n已发现外部 MCP 工具：${discovered.map(tool => tool.namespacedName).join(', ')}\n输入（JSON 转义）：\n${JSON.stringify(request.text)}`,
              signal,
              '已拒绝发送，本次外部 MCP 工具任务未发送给模型服务。',
            )
          } catch (error) {
            if (error instanceof TaskCancelled) {
              approvalSpan.end(error.stopReason === 'approval_declined' ? 'declined' : 'cancelled')
            } else if (signal.aborted) {
              approvalSpan.end('cancelled')
            } else {
              approvalSpan.end('error')
            }
            throw error
          }
          approvalSpan.end('ok')
          const result = await runAgent(
            request,
            model,
            collectSystemStatus,
            signal,
            publish,
            undefined,
            trace,
            context && context.includedTurns > 0 ? context.messages : undefined,
            {
              tools: discovered,
              confirmCall: (tool, args, currentSignal) => confirmSend(
                `确认调用外部 MCP 工具：${tool.serverId}/${tool.rawName}`,
                formatMcpConfirmDetail('call', {
                  serverId: tool.serverId,
                  toolName: tool.rawName,
                  namespacedName: tool.namespacedName,
                  args,
                }),
                currentSignal,
                '已拒绝调用外部 MCP 工具，本次任务已停止，未执行子进程调用。',
                '同意调用',
              ),
              callTool: (tool, args, currentSignal) => mcpClient.callTool(tool.rawName, args, currentSignal),
              confirmOutput: (output, currentSignal) => confirmSend(
                `回传外部 MCP 工具输出：${target}`,
                formatMcpConfirmDetail('output', output),
                currentSignal,
                '已拒绝回传外部 MCP 工具输出，本次任务已停止。',
              ),
            },
          )
          signal.throwIfAborted()
          if (!useSession) return result
          const sessionSnapshot = commitCompletedTurn(owner, startSessionEpoch, 'model_mcp', request.taskId, request.text, result)
          return { ...result, session: sessionSnapshot }
        } finally {
          mcpClient.close()
        }
      }
      const { config, apiMode, stream } = loadModelConfig()
      trace.setProtocol({ apiMode, streamed: stream })
      const useSession = request.useSession === true
      let history: Message[] | undefined
      if (useSession) {
        const context = sessionStore.buildContext()
        const contextMeta = {
          includedTurns: context.includedTurns,
          droppedTurns: context.droppedTurns,
          estimatedChars: context.estimatedChars,
        }
        trace.setContext(contextMeta)
        if (context.includedTurns > 0) {
          const endpoint = modelEndpoint(config)
          const target = formatServiceTarget(endpoint, apiMode, stream)
          const approvalSpan = trace.startSpan('approval', 'approval.initial_send', { meta: { context: contextMeta } })
          try {
            await confirmSend(
              `确认附带历史发送：${target}`,
              `协议模式：${apiMode}（${stream ? '流式' : '非流式'}）。${formatSessionNotice(context)}\n本轮输入（JSON 转义）：\n${JSON.stringify(request.text)}`,
              signal,
              '已拒绝发送，本次多轮对话未发送给模型服务。',
            )
          } catch (error) {
            if (error instanceof TaskCancelled) {
              approvalSpan.end(error.stopReason === 'approval_declined' ? 'declined' : 'cancelled')
            } else if (signal.aborted) {
              approvalSpan.end('cancelled')
            } else {
              approvalSpan.end('error')
            }
            throw error
          }
          approvalSpan.end('ok')
          history = context.messages
        }
      }
      const result = await runAgent(
        request,
        createModel(config),
        collectSystemStatus,
        signal,
        publish,
        undefined,
        trace,
        history,
      )
      signal.throwIfAborted()
      if (!useSession) return result
      const sessionSnapshot = commitCompletedTurn(owner, startSessionEpoch, 'model_chat', request.taskId, request.text, result)
      return { ...result, session: sessionSnapshot }
    })
  })
  ipcMain.handle(MCP_STATE_CHANNEL, (event, value: unknown) => {
    validateSender(event)
    if (value !== undefined) throw new TaskError('查询 MCP 状态不接受额外参数。', 'config_error')
    return getMcpState()
  })
  ipcMain.handle(CLEAR_SESSION_CHANNEL, (event, value: unknown) => {
    validateSender(event)
    if (value !== undefined) throw new TaskError('清空会话不接受额外参数。', 'config_error')
    if (active || selecting) throw new TaskError('任务或目录选择进行中，无法清空会话。', 'config_error')
    sessionEpoch++
    return sessionStore.clear()
  })
  ipcMain.handle(SESSION_STATE_CHANNEL, (event, value: unknown) => {
    validateSender(event)
    if (value !== undefined) throw new TaskError('查询会话状态不接受额外参数。', 'config_error')
    return sessionStore.snapshot()
  })
  ipcMain.handle(STATUS_CHANNEL, (event, value: unknown) => {
    validateSender(event)
    const taskId = parseTaskId(value)
    return perform(taskId, 'status_direct', async (signal, trace) => {
      publish({ taskId, stage: 'tool', message: '直接调用只读工具，不经过模型' })
      const span = trace.startSpan('tool', 'tool.get_system_status', { toolName: 'get_system_status' })
      let snapshot
      try {
        snapshot = await collectSystemStatus(signal)
      } catch (error) {
        span.end(signal.aborted ? 'cancelled' : 'error')
        throw error
      }
      span.end('ok')
      return { taskId, state: 'completed', stopReason: 'completed', text: '只读采集完成。本次未调用模型，指标来自系统采样。', snapshot }
    })
  })
  ipcMain.handle(CANCEL_CHANNEL, (event, value: unknown) => {
    validateSender(event)
    if (active?.taskId === parseTaskId(value)) active.controller.abort()
  })
  await createWindow()
  app.on('activate', () => { if (!mainWindow) void createWindow() })
}).catch(() => { console.error('Application startup failed.'); app.exit(1) })

app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit() })