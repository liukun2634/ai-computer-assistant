import { createIcons, Activity, ArrowUp, Monitor, Square, FolderOpen, Search } from 'lucide'
import { MAX_INPUT_LENGTH } from './contracts.ts'
import type { AssistantApi, McpState, SystemStatus, TaskResult, TaskTrace, TraceSpanKind, TraceSpanOutcome } from './contracts.ts'
import type { SessionSnapshot } from './session.ts'
import { STOP_REASON_LABELS } from './trace.ts'

declare global { interface Window { assistant: AssistantApi } }

const SPAN_KIND_LABELS: Record<TraceSpanKind, string> = {
  model: '模型',
  tool: '工具',
  approval: '审批',
  recovery: '自纠',
  terminal: '终态',
}

const SPAN_OUTCOME_LABELS: Record<TraceSpanOutcome, string> = {
  ok: '正常',
  recoverable_error: '可恢复错误',
  declined: '已拒绝',
  error: '失败',
  cancelled: '已取消',
}

function element<ElementType extends HTMLElement>(id: string): ElementType {
  const value = document.getElementById(id)
  if (!value) throw new Error(`Missing element: ${id}`)
  return value as ElementType
}

const input = element<HTMLTextAreaElement>('task-input')
const send = element<HTMLButtonElement>('send')
const inspect = element<HTMLButtonElement>('inspect')
const cancel = element<HTMLButtonElement>('cancel')
const messages = element('messages')
const events = element('events')
const chooseDirectory = element<HTMLButtonElement>('select-directory')
const fileQuery = element<HTMLInputElement>('file-query')
const localSearch = element<HTMLButtonElement>('search-local')
const fileMode = element<HTMLInputElement>('file-mode')
const mcpMode = element<HTMLInputElement>('mcp-mode')
const mcpModeLabel = element('mcp-mode-label')
const mcpModeHint = element('mcp-mode-hint')
const sessionMode = element<HTMLInputElement>('session-mode')
const clearSessionButton = element<HTMLButtonElement>('clear-session')
const sessionState = element('session-state')
let activeTask: string | null = null
let streamingBubble: { taskId: string; article: HTMLElement; content: HTMLParagraphElement } | null = null
let composing = false
let choosing = false
let clearing = false
let selected = false
let selectedUntil = 0
let selectionTimer: ReturnType<typeof setTimeout> | undefined
let mcpEnabled = false
let mcpServerId = ''

createIcons({ icons: { Activity, ArrowUp, Monitor, Square, FolderOpen, Search } })

function renderSession(snapshot: SessionSnapshot): void {
  sessionState.textContent = `当前会话：${snapshot.turnCount} 轮 · 约 ${snapshot.estimatedChars} 字符（仅内存，关窗即清空）`
}

function renderMcpState(state: McpState): void {
  mcpEnabled = state.enabled
  mcpServerId = state.serverId ?? ''
  if (!mcpEnabled) {
    mcpMode.checked = false
    mcpModeHint.textContent = '（需配置 ASSISTANT_MCP_DEMO=true）'
    mcpModeLabel.title = '需配置 ASSISTANT_MCP_DEMO=true'
  } else {
    mcpModeHint.textContent = mcpServerId ? `（演示服务：${mcpServerId}）` : '（演示服务已启用）'
    mcpModeLabel.title = `内置只读演示 MCP 服务（${mcpServerId || 'demo'}）`
  }
  refreshInput()
}

function clearSelection(): void {
  selected = false
  selectedUntil = 0
  clearTimeout(selectionTimer)
}

function refreshInput(): void {
  if (selected && Date.now() >= selectedUntil) {
    clearSelection()
    element('scope-state').textContent = '目录授权已过期，请重新选择目录'
  }
  const text = input.value.trim()
  element('count').textContent = `${text.length} / ${MAX_INPUT_LENGTH}`
  element('input-error').textContent = text.length > MAX_INPUT_LENGTH ? '输入超过长度限制' : ''
  const busy = Boolean(activeTask) || choosing || clearing
  send.disabled = busy || !text || text.length > MAX_INPUT_LENGTH || (fileMode.checked && !selected)
  chooseDirectory.disabled = busy
  localSearch.disabled = busy || !selected || !fileQuery.value.trim()
  fileQuery.disabled = busy
  fileMode.disabled = busy
  mcpMode.disabled = busy || !mcpEnabled
  sessionMode.disabled = busy
  clearSessionButton.disabled = busy
  inspect.disabled = busy
}

function clearStreamingBubble(): void {
  streamingBubble?.article.remove()
  streamingBubble = null
}

function appendStreamingDelta(taskId: string, chunk: string): void {
  if (!chunk) return
  if (!streamingBubble || streamingBubble.taskId !== taskId) {
    clearStreamingBubble()
    messages.querySelector('.empty')?.remove()
    const article = document.createElement('article')
    article.className = 'message assistant streaming'
    const heading = document.createElement('span')
    heading.className = 'message-role'
    heading.textContent = '助手'
    const content = document.createElement('p')
    content.textContent = chunk
    article.append(heading, content)
    messages.append(article)
    streamingBubble = { taskId, article, content }
  } else {
    streamingBubble.content.textContent = (streamingBubble.content.textContent ?? '') + chunk
  }
  streamingBubble.article.scrollIntoView({ block: 'nearest' })
}

function appendMessage(role: 'user' | 'assistant' | 'error', text: string): void {
  messages.querySelector('.empty')?.remove()
  const message = document.createElement('article')
  message.className = `message ${role}`
  const heading = document.createElement('span')
  heading.className = 'message-role'
  heading.textContent = role === 'user' ? '你' : role === 'error' ? '未完成' : '助手'
  const content = document.createElement('p')
  content.textContent = text
  message.append(heading, content)
  messages.append(message)
  message.scrollIntoView({ block: 'nearest' })
}

function showSnapshot(snapshot: SystemStatus, direct: boolean): void {
  element('cpu').textContent = `${snapshot.cpuUsagePercent.toFixed(1)}%`
  element('cpu-window').textContent = `${snapshot.cpuWindowMs} ms 采样窗口`
  element('memory-total').textContent = `${(snapshot.memoryTotalBytes / 1024 ** 3).toFixed(2)} GiB`
  element('memory-free').textContent = `${(snapshot.memoryFreeBytes / 1024 ** 3).toFixed(2)} GiB`
  element('cores').textContent = String(snapshot.logicalCores)
  element('sampled-at').textContent = new Date(snapshot.sampledAt).toLocaleTimeString('zh-CN')
  element('sample-source').textContent = direct ? '本机只读工具 · 未经过模型' : '模型调用本机只读工具'
  element('snapshot').dataset.ready = 'true'
}

function resetTraceRunning(): void {
  const status = element('trace-status')
  status.textContent = '运行中'
  delete status.dataset.stopReason
  element('trace-summary').dataset.ready = 'false'
  element('trace-protocol-row').hidden = true
  element('trace-protocol').textContent = '--'
  element('trace-duration').textContent = '统计中…'
  element('trace-counts').textContent = '统计中…'
  element('trace-usage').textContent = '等待任务结束'
  element('trace-spans').replaceChildren()
}

function renderTrace(trace: TaskTrace): void {
  const status = element('trace-status')
  status.textContent = STOP_REASON_LABELS[trace.stopReason]
  status.dataset.stopReason = trace.stopReason
  element('trace-summary').dataset.ready = 'true'
  if (trace.protocol) {
    element('trace-protocol-row').hidden = false
    element('trace-protocol').textContent = `协议：${trace.protocol.apiMode} · ${trace.protocol.streamed ? '流式' : '非流式'}`
  } else {
    element('trace-protocol-row').hidden = true
    element('trace-protocol').textContent = '--'
  }
  element('trace-duration').textContent = `总计 ${trace.durationMs} ms（模型 ${trace.totalsMs.model} / 工具 ${trace.totalsMs.tool} / 审批 ${trace.totalsMs.approval} / 自纠 ${trace.totalsMs.recovery} ms）`
  const contextSuffix = trace.context
    ? ` · 上下文 ${trace.context.includedTurns} 轮（裁剪 ${trace.context.droppedTurns}，约 ${trace.context.estimatedChars} 字符）`
    : ''
  element('trace-counts').textContent = `模型 ${trace.rounds} 轮 · 工具尝试 ${trace.toolAttempts} / 成功 ${trace.toolSuccesses} / 自纠 ${trace.recoverableErrors} 次${contextSuffix}`
  element('trace-usage').textContent = trace.usage.status === 'available'
    ? `输入 ${trace.usage.promptTokens} / 输出 ${trace.usage.completionTokens} / 合计 ${trace.usage.totalTokens}（Token 不等于精确费用）`
    : '模型未返回 Token 用量'
  const spanList = element('trace-spans')
  spanList.replaceChildren()
  for (const span of trace.spans) {
    const item = document.createElement('li')
    item.dataset.kind = span.kind
    item.dataset.outcome = span.outcome
    const parts = [
      `[${SPAN_KIND_LABELS[span.kind]}] ${span.name}`,
      `${span.durationMs} ms`,
      SPAN_OUTCOME_LABELS[span.outcome],
    ]
    if (span.meta?.mcpServerId) parts.push(`服务 ${span.meta.mcpServerId}`)
    if (span.kind === 'model' && span.meta?.firstChunkMs !== undefined) parts.push(`首块 ${span.meta.firstChunkMs} ms`)
    if (span.errorCode) parts.push(span.errorCode)
    if (span.meta?.partial) parts.push('部分结果')
    if (span.meta?.truncated) parts.push('已截断')
    item.textContent = parts.join(' · ')
    spanList.append(item)
  }
}

async function execute(mode: 'status' | 'model' | 'local'): Promise<void> {
  if (activeTask || choosing || clearing) return
  refreshInput()
  const direct = mode === 'status'
  const files = mode === 'local' || (mode === 'model' && fileMode.checked)
  const text = mode === 'local' ? fileQuery.value.trim() : input.value.trim()
  if (files && !selected) return
  if (!direct && (!text || text.length > MAX_INPUT_LENGTH)) return
  const taskId = crypto.randomUUID()
  activeTask = taskId
  clearStreamingBubble()
  input.disabled = true
  inspect.disabled = true
  cancel.hidden = false
  cancel.disabled = false
  element('state').textContent = '处理中'
  events.replaceChildren()
  resetTraceRunning()
  element('snapshot').dataset.ready = 'false'
  element('sample-source').textContent = '等待本次任务采样'
  const excerptPre = element<HTMLPreElement>('file-excerpt-content')
  element('file-excerpt-meta').textContent = '暂无正文摘录'
  excerptPre.textContent = ''
  excerptPre.hidden = true
  const mcpPre = element<HTMLPreElement>('mcp-result-content')
  element('mcp-result-meta').textContent = '暂无外部 MCP 工具结果'
  mcpPre.textContent = ''
  mcpPre.hidden = true
  element('content-search-results').replaceChildren()
  element('content-search-state').textContent = '暂无正文检索结果'
  element('file-results').replaceChildren()
  element('file-result-state').textContent = files ? '查找中' : '暂无文件查找结果'
  if (files) {
    clearSelection()
    element('scope-state').textContent = '正在提交本次目录授权'
  }
  appendMessage('user', direct ? '直接采集当前电脑状态' : text)
  refreshInput()
  try {
    const useSession = sessionMode.checked
    const useMcp = mode === 'model' && !files && mcpMode.checked && mcpEnabled
    const result: TaskResult = direct
      ? await window.assistant.inspectSystem(taskId)
      : mode === 'local'
        ? await window.assistant.searchFiles({ taskId, query: text })
        : files
          ? await window.assistant.runFiles({ taskId, text, useSession })
          : await window.assistant.run({ taskId, text, useSession, ...(useMcp ? { useMcp: true } : {}) })
    if (result.taskId !== activeTask) throw new Error('Task mismatch')
    if (result.state === 'completed') {
      if (streamingBubble && streamingBubble.taskId === taskId) {
        streamingBubble.article.className = 'message assistant'
        streamingBubble.content.textContent = result.text
        streamingBubble.article.scrollIntoView({ block: 'nearest' })
        streamingBubble = null
      } else {
        appendMessage('assistant', result.text)
      }
    } else {
      clearStreamingBubble()
      appendMessage('error', result.text)
    }
    if (result.session) renderSession(result.session)
    if (result.trace) renderTrace(result.trace)
    if (result.snapshot) showSnapshot(result.snapshot, direct)
    else element('sample-source').textContent = '本次任务未采集，数值如有显示则为上次结果'
    if (result.mcp) {
      const mcp = result.mcp
      const truncation = mcp.truncated ? ' · 已截断（8 KiB 上限）' : ' · 完整输出'
      const errorFlag = mcp.isError ? ' · 工具报错' : ''
      element('mcp-result-meta').textContent = `${mcp.serverId}/${mcp.toolName}（${mcp.namespacedName}）· ${mcp.byteLength} 字节${truncation}${errorFlag}`
      mcpPre.textContent = mcp.text
      mcpPre.hidden = false
    } else if (useMcp) {
      element('mcp-result-meta').textContent = '本次未调用外部 MCP 工具'
    }
    if (files) {
      element('file-result-state').textContent = result.search
        ? `${result.search.paths.length} 条结果 · 扫描 ${result.search.scannedEntries} 项${result.search.partial ? ` · 不完整：${result.search.reasons.join(', ')}` : ' · 完整'}${result.search.ioErrors ? ` · I/O 错误 ${result.search.ioErrors}` : ''}`
        : result.contentSearch
          ? '本次使用正文关键字检索（未调用文件名查找）'
          : '本轮未完成文件查找'
      for (const path of result.search?.paths ?? []) {
        const item = document.createElement('li')
        item.textContent = JSON.stringify(path)
        element('file-results').append(item)
      }
      if (result.contentSearch) {
        const cs = result.contentSearch
        const completeness = cs.partial ? `不完整：${cs.reasons.join(', ')}` : '完整'
        const skippedNote = cs.skippedBinaryOrLarge > 0 ? ` · 跳过 ${cs.skippedBinaryOrLarge} 个` : ''
        const ioNote = cs.ioErrors > 0 ? ` · I/O 错误 ${cs.ioErrors}` : ''
        element('content-search-state').textContent = `正文检索：${cs.matches.length} 条命中（扫描 ${cs.scannedFiles} 个文件 · ${completeness}${skippedNote}${ioNote}）`
        for (const match of cs.matches) {
          const item = document.createElement('li')
          item.textContent = `${JSON.stringify(match.path)}:${match.line} — ${JSON.stringify(match.snippet)}`
          element('content-search-results').append(item)
        }
      } else if (mode === 'model') {
        element('content-search-state').textContent = '本次未执行正文检索'
      }
      if (result.excerpt) {
        const excerpt = result.excerpt
        const range = excerpt.totalLines === 0 ? '空文件（0 行）' : `第 ${excerpt.startLine}-${excerpt.endLine} / ${excerpt.totalLines} 行`
        const truncation = excerpt.truncated ? ` · 已截断：${excerpt.reasons.join(', ')}` : ' · 完整范围'
        element('file-excerpt-meta').textContent = `${JSON.stringify(excerpt.path)} · ${range} · ${excerpt.byteLength} 字节${truncation}`
        excerptPre.textContent = excerpt.content
        excerptPre.hidden = excerpt.totalLines === 0
      } else if (mode === 'model') {
        element('file-excerpt-meta').textContent = '本次未读取文件正文'
      }
    }
    element('state').textContent = result.state === 'completed' ? '已完成' : result.state === 'cancelled' ? '已取消' : '未完成'
    if (mode === 'model' && result.state === 'completed') input.value = ''
  } catch {
    clearStreamingBubble()
    appendMessage('error', '任务请求失败，输入已保留。')
    element('state').textContent = '未完成'
    const status = element('trace-status')
    status.textContent = '请求异常'
    delete status.dataset.stopReason
    element('trace-summary').dataset.ready = 'false'
    element('trace-protocol-row').hidden = true
    element('trace-protocol').textContent = '--'
    element('trace-duration').textContent = '--'
    element('trace-counts').textContent = '--'
    element('trace-usage').textContent = '模型未返回 Token 用量'
    element('trace-spans').replaceChildren()
    element('sample-source').textContent = '本次请求失败，数值如有显示则为上次结果'
    if (files) element('file-result-state').textContent = '本轮查找失败'
  } finally {
    if (files) {
      clearSelection()
      element('scope-state').textContent = '本轮授权已结束，请重新选择目录'
    }
    activeTask = null
    input.disabled = false
    inspect.disabled = false
    cancel.hidden = true
    refreshInput()
    input.focus()
  }
}

element<HTMLFormElement>('composer').addEventListener('submit', event => { event.preventDefault(); void execute('model') })
element<HTMLFormElement>('file-search-form').addEventListener('submit', event => { event.preventDefault(); void execute('local') })
fileQuery.addEventListener('input', refreshInput)
fileMode.addEventListener('change', () => {
  if (fileMode.checked) mcpMode.checked = false
  refreshInput()
})
mcpMode.addEventListener('change', () => {
  if (mcpMode.checked) fileMode.checked = false
  refreshInput()
})
chooseDirectory.addEventListener('click', async () => {
  if (activeTask || choosing || clearing) return
  choosing = true
  clearSelection()
  refreshInput()
  try {
    const selection = await window.assistant.selectDirectory()
    selected = selection.selected
    if (selection.selected) {
      selectedUntil = selection.expiresAt
      selectionTimer = setTimeout(refreshInput, Math.max(0, selectedUntil - Date.now()))
    }
    element('scope-state').textContent = selected ? '已选择目录 · 一次使用 · 5 分钟内有效' : '未选择目录'
  } catch { element('scope-state').textContent = '目录选择失败' }
  finally { choosing = false; refreshInput() }
})
clearSessionButton.addEventListener('click', async () => {
  if (activeTask || choosing || clearing) return
  clearing = true
  refreshInput()
  try {
    const snapshot = await window.assistant.clearSession()
    clearStreamingBubble()
    renderSession(snapshot)
    const emptyMsg = document.createElement('p')
    emptyMsg.className = 'empty'
    emptyMsg.textContent = '暂无消息'
    messages.replaceChildren(emptyMsg)
    element('state').textContent = '就绪'
    element('file-results').replaceChildren()
    element('file-result-state').textContent = '暂无查找结果'
    element('content-search-results').replaceChildren()
    element('content-search-state').textContent = '暂无正文检索结果'
    element('file-excerpt-meta').textContent = '暂无正文摘录'
    const excerptPre = element<HTMLPreElement>('file-excerpt-content')
    excerptPre.textContent = ''
    excerptPre.hidden = true
    element('mcp-result-meta').textContent = '暂无外部 MCP 工具结果'
    const mcpPre = element<HTMLPreElement>('mcp-result-content')
    mcpPre.textContent = ''
    mcpPre.hidden = true
    const traceStatus = element('trace-status')
    traceStatus.textContent = '暂无观测记录'
    delete traceStatus.dataset.stopReason
    element('trace-summary').dataset.ready = 'false'
    element('trace-protocol-row').hidden = true
    element('trace-protocol').textContent = '--'
    element('trace-duration').textContent = '--'
    element('trace-counts').textContent = '--'
    element('trace-usage').textContent = '--'
    element('trace-spans').replaceChildren()
    const emptyEvent = document.createElement('li')
    emptyEvent.className = 'empty'
    emptyEvent.textContent = '暂无执行记录'
    events.replaceChildren(emptyEvent)
  } catch {
    element('state').textContent = '清空会话失败'
  } finally {
    clearing = false
    refreshInput()
  }
})
input.addEventListener('input', refreshInput)
input.addEventListener('compositionstart', () => { composing = true })
input.addEventListener('compositionend', () => { composing = false; refreshInput() })
input.addEventListener('keydown', event => {
  if (event.ctrlKey && event.key === 'Enter' && !event.isComposing && !composing) {
    event.preventDefault()
    void execute('model')
  }
})
inspect.addEventListener('click', () => { void execute('status') })
cancel.addEventListener('click', async () => {
  if (!activeTask) return
  cancel.disabled = true
  try { await window.assistant.cancel(activeTask) } catch { element('state').textContent = '取消请求失败' }
})
const unsubscribe = window.assistant.onEvent(event => {
  if (event.taskId !== activeTask) return
  if (event.stage === 'delta') {
    appendStreamingDelta(event.taskId, event.message)
    return
  }
  const item = document.createElement('li')
  item.dataset.stage = event.stage
  item.textContent = event.message
  events.append(item)
})
window.addEventListener('beforeunload', unsubscribe, { once: true })
refreshInput()
void window.assistant.getSessionState().then(renderSession).catch(() => {})
void window.assistant.getMcpState().then(renderMcpState).catch(() => renderMcpState({ enabled: false }))