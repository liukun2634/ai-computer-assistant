import { createIcons, Activity, ArrowUp, Monitor, Square } from 'lucide'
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
let activeTask: string | null = null
let composing = false

createIcons({ icons: { Activity, ArrowUp, Monitor, Square } })

function refreshInput(): void {
  const text = input.value.trim()
  element('count').textContent = `${text.length} / ${MAX_INPUT_LENGTH}`
  element('input-error').textContent = text.length > MAX_INPUT_LENGTH ? '输入超过长度限制' : ''
  send.disabled = Boolean(activeTask) || !text || text.length > MAX_INPUT_LENGTH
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

async function execute(direct: boolean): Promise<void> {
  if (activeTask) return
  const text = input.value.trim()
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
  appendMessage('user', direct ? '直接采集当前电脑状态' : text)
  refreshInput()
  try {
    const result: TaskResult = direct ? await window.assistant.inspectSystem(taskId) : await window.assistant.run({ taskId, text })
    if (result.taskId !== activeTask) throw new Error('Task mismatch')
    appendMessage(result.state === 'failed' ? 'error' : 'assistant', result.text)
    if (result.snapshot) showSnapshot(result.snapshot, direct)
    else element('sample-source').textContent = '本次任务未采集，数值如有显示则为上次结果'
    element('state').textContent = result.state === 'completed' ? '已完成' : result.state === 'cancelled' ? '已取消' : '未完成'
    if (!direct && result.state === 'completed') input.value = ''
  } catch {
    appendMessage('error', '任务请求失败，输入已保留。')
    element('state').textContent = '未完成'
    element('sample-source').textContent = '本次请求失败，数值如有显示则为上次结果'
  } finally {
    activeTask = null
    input.disabled = false
    inspect.disabled = false
    cancel.hidden = true
    refreshInput()
    input.focus()
  }
}

element<HTMLFormElement>('composer').addEventListener('submit', event => { event.preventDefault(); void execute(false) })
input.addEventListener('input', refreshInput)
input.addEventListener('compositionstart', () => { composing = true })
input.addEventListener('compositionend', () => { composing = false; refreshInput() })
input.addEventListener('keydown', event => {
  if (event.ctrlKey && event.key === 'Enter' && !event.isComposing && !composing) {
    event.preventDefault()
    void execute(false)
  }
})
inspect.addEventListener('click', () => { void execute(true) })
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