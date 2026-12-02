import { createIcons, Activity, ArrowUp, Monitor, Square, FolderOpen, Search } from 'lucide'
import { MAX_INPUT_LENGTH } from './contracts.ts'
import type { AssistantApi, SystemStatus, TaskResult } from './contracts.ts'

declare global { interface Window { assistant: AssistantApi } }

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
let activeTask: string | null = null
let composing = false
let choosing = false
let selected = false
let selectedUntil = 0
let selectionTimer: ReturnType<typeof setTimeout> | undefined

createIcons({ icons: { Activity, ArrowUp, Monitor, Square, FolderOpen, Search } })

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
  const busy = Boolean(activeTask) || choosing
  send.disabled = busy || !text || text.length > MAX_INPUT_LENGTH || (fileMode.checked && !selected)
  chooseDirectory.disabled = busy
  localSearch.disabled = busy || !selected || !fileQuery.value.trim()
  fileQuery.disabled = busy
  fileMode.disabled = busy
  inspect.disabled = busy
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

async function execute(mode: 'status' | 'model' | 'local'): Promise<void> {
  if (activeTask || choosing) return
  refreshInput()
  const direct = mode === 'status'
  const files = mode === 'local' || (mode === 'model' && fileMode.checked)
  const text = mode === 'local' ? fileQuery.value.trim() : input.value.trim()
  if (files && !selected) return
  if (!direct && (!text || text.length > MAX_INPUT_LENGTH)) return
  const taskId = crypto.randomUUID()
  activeTask = taskId
  input.disabled = true
  inspect.disabled = true
  cancel.hidden = false
  cancel.disabled = false
  element('state').textContent = '处理中'
  events.replaceChildren()
  element('snapshot').dataset.ready = 'false'
  element('sample-source').textContent = '等待本次任务采样'
  const excerptPre = element<HTMLPreElement>('file-excerpt-content')
  element('file-excerpt-meta').textContent = '暂无正文摘录'
  excerptPre.textContent = ''
  excerptPre.hidden = true
  if (files) {
    clearSelection()
    element('file-results').replaceChildren()
    element('file-result-state').textContent = '查找中'
    element('scope-state').textContent = '正在提交本次目录授权'
  }
  appendMessage('user', direct ? '直接采集当前电脑状态' : text)
  refreshInput()
  try {
    const result: TaskResult = direct ? await window.assistant.inspectSystem(taskId) : mode === 'local' ? await window.assistant.searchFiles({ taskId, query: text }) : files ? await window.assistant.runFiles({ taskId, text }) : await window.assistant.run({ taskId, text })
    if (result.taskId !== activeTask) throw new Error('Task mismatch')
    appendMessage(result.state !== 'completed' ? 'error' : 'assistant', result.text)
    if (result.snapshot) showSnapshot(result.snapshot, direct)
    else element('sample-source').textContent = '本次任务未采集，数值如有显示则为上次结果'
    if (files) {
      element('file-result-state').textContent = result.search ? `${result.search.paths.length} 条结果 · 扫描 ${result.search.scannedEntries} 项${result.search.partial ? ` · 不完整：${result.search.reasons.join(', ')}` : ' · 完整'}${result.search.ioErrors ? ` · I/O 错误 ${result.search.ioErrors}` : ''}` : '本轮未完成文件查找'
      for (const path of result.search?.paths ?? []) {
        const item = document.createElement('li')
        item.textContent = JSON.stringify(path)
        element('file-results').append(item)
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
    appendMessage('error', '任务请求失败，输入已保留。')
    element('state').textContent = '未完成'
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
fileMode.addEventListener('change', refreshInput)
chooseDirectory.addEventListener('click', async () => {
  if (activeTask || choosing) return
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
  const item = document.createElement('li')
  item.dataset.stage = event.stage
  item.textContent = event.message
  events.append(item)
})
window.addEventListener('beforeunload', unsubscribe, { once: true })
refreshInput()