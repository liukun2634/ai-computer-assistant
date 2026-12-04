import { app, BrowserWindow, dialog, ipcMain, protocol, session } from 'electron'
import type { IpcMainInvokeEvent } from 'electron'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { CANCEL_CHANNEL, EVENT_CHANNEL, RUN_CHANNEL, STATUS_CHANNEL, SELECT_CHANNEL, SEARCH_CHANNEL, FILE_RUN_CHANNEL, TaskCancelled, TaskError, parseTaskId, parseTaskRequest } from './contracts.ts'
import type { StopReason, TaskEvent, TaskMode, TaskResult } from './contracts.ts'
import { runAgent } from './agent.ts'
import { createChatModel, modelEndpoint } from './model.ts'
import { collectSystemStatus } from './system-status.ts'
import { formatExcerptConfirmDetail, readFileExcerpt } from './file-excerpt.ts'
import { normalizeSearchRoot, parseSearchQuery, searchFiles } from './file-search.ts'
import { modelTools } from './tools.ts'
import { TraceRecorder, TraceStore } from './trace.ts'

const pageUrl = 'assistant://app/index.html'
const traceStore = new TraceStore()
let mainWindow: BrowserWindow | null = null
let active: { taskId: string; controller: AbortController } | null = null
let selecting = false
let grant: { owner: BrowserWindow; root: string; expires: number } | null = null
let grantTimer: ReturnType<typeof setTimeout> | undefined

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

async function confirmSend(message: string, detail: string, signal: AbortSignal): Promise<void> {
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
        buttons: ['取消', '同意发送'], defaultId: 0, cancelId: 0, noLink: true, signal,
      }).then(result => resolve(result.response), reject).finally(() => signal.removeEventListener('abort', aborted))
    })
  } catch (error) {
    signal.throwIfAborted()
    if (error instanceof TaskCancelled || error instanceof TaskError) throw error
    throw new TaskError('确认对话框失败，本次任务未发送。', 'tool_error')
  }
  signal.throwIfAborted()
  if (owner !== mainWindow || owner.isDestroyed()) throw new TaskCancelled('窗口已关闭。', 'window_closed')
  if (response !== 1) throw new TaskCancelled('已拒绝发送，本次 AI 文件任务未完成；目录授权已释放。', 'approval_declined')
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
  const controller = new AbortController()
  const timeoutSignal = AbortSignal.timeout(35_000)
  active = { taskId, controller }
  const signal = AbortSignal.any([controller.signal, timeoutSignal])
  const trace = new TraceRecorder({ taskId, mode })
  const persistTrace = (finalized: ReturnType<TraceRecorder['finish']>): void => {
    if (owner && owner === mainWindow && !owner.isDestroyed()) traceStore.record(finalized)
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
    const stopReason: StopReason = mode === 'model_chat' || mode === 'model_files' ? 'model_error' : 'tool_error'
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
    traceStore.clear()
    mainWindow = null
  })
  window.webContents.on('render-process-gone', () => {
    active?.controller.abort(new TaskCancelled('窗口已关闭。', 'window_closed'))
    releaseGrant()
    traceStore.clear()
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
    return perform(request.taskId, 'model_files', async (signal, trace) => {
      const root = takeGrant()
      const allowedPaths = new Set<string>()
      let excerptCount = 0
      const config = { model: process.env.ASSISTANT_MODEL || '', baseURL: process.env.ASSISTANT_BASE_URL || '', apiKey: process.env.ASSISTANT_API_KEY || '' }
      const endpoint = modelEndpoint(config)
      const local = ['127.0.0.1', 'localhost', '[::1]'].includes(endpoint.hostname)
      const target = `${endpoint.host}（${local ? '本机服务' : '网络服务'}）`
      const approvalSpan = trace.startSpan('approval', 'approval.initial_send')
      try {
        await confirmSend(`第一次发送：${target}`, `本轮输入及工具说明将发送给上述服务。不会附加所选目录的绝对路径或名称。\n输入（JSON 转义）：\n${JSON.stringify(request.text)}\n工具说明：\n${JSON.stringify(modelTools(true))}`, signal)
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
      return runAgent(request, createChatModel(config, true), collectSystemStatus, signal, publish, {
        search: async (query, currentSignal) => {
          const result = await searchFiles(root, query, currentSignal)
          for (const path of result.paths) allowedPaths.add(path)
          return result
        },
        readExcerpt: async (args, currentSignal) => {
          if (excerptCount >= 2) throw new TaskError('单次任务最多读取两次文件摘录。', 'budget_exhausted')
          const result = await readFileExcerpt(root, allowedPaths, args, currentSignal)
          excerptCount++
          return result
        },
        confirmOutput: (output, currentSignal) => output.kind === 'search'
          ? confirmSend(`回传查找结果：${target}`, `以下相对路径及计数将发送给模型；文件名是不可信数据。拒绝将停止本次任务。\n${JSON.stringify(output.data, null, 2)}`, currentSignal)
          : confirmSend(`回传文件正文摘录：${target}`, formatExcerptConfirmDetail(output.data), currentSignal),
      }, trace)
    })
  })
  ipcMain.handle(RUN_CHANNEL, (event, value: unknown) => {
    validateSender(event)
    const request = parseTaskRequest(value)
    return perform(request.taskId, 'model_chat', (signal, trace) => runAgent(request, createChatModel({
      model: process.env.ASSISTANT_MODEL || '',
      baseURL: process.env.ASSISTANT_BASE_URL || '',
      apiKey: process.env.ASSISTANT_API_KEY || '',
    }), collectSystemStatus, signal, publish, undefined, trace))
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