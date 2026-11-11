import { TaskError } from './contracts.ts'
import type { SystemStatus, TaskEvent, TaskRequest, TaskResult } from './contracts.ts'
import type { Message, ModelClient } from './model.ts'

export const INSTRUCTIONS = [
  '你是只读电脑状态助手，用中文回答。',
  '询问当前电脑状态时调用 get_system_status，不能猜测数据。',
  'memoryFreeBytes 是操作系统报告的空闲内存，不等于应用用量，也不保证等于所有可回收内存。',
  'CPU 百分比来自短时采样，不能据此断言持续故障或变慢根因。',
  '没有工具证据就不能声称已查看电脑；第一版不能清理、关闭应用、查文件或修改项目。',
].join('')

export function validateToolCall(name: string, argumentsText: string): void {
  if (name !== 'get_system_status') throw new TaskError('模型请求了未开放的工具。')
  let value: unknown
  try { value = JSON.parse(argumentsText) } catch { throw new TaskError('工具参数不是合法 JSON。') }
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== 0) {
    throw new TaskError('get_system_status 只接受空参数对象。')
  }
}

export async function runAgent(
  request: TaskRequest,
  model: ModelClient,
  collect: (signal: AbortSignal) => Promise<SystemStatus>,
  signal: AbortSignal,
  emit: (event: TaskEvent) => void,
): Promise<TaskResult> {
  const messages: Message[] = [
    { role: 'system', content: INSTRUCTIONS },
    { role: 'user', content: request.text },
  ]
  let snapshot: SystemStatus | undefined
  let toolCount = 0
  for (let round = 1; round <= 3; round++) {
    signal.throwIfAborted()
    emit({ taskId: request.taskId, stage: 'model', message: `请求模型，第 ${round} 轮` })
    const turn = await model.next(messages, signal)
    signal.throwIfAborted()
    if (!turn.calls.length) {
      if (!turn.content?.trim()) throw new TaskError('模型没有返回可显示的回答。')
      emit({ taskId: request.taskId, stage: 'answer', message: snapshot ? '回答已返回，可对照采样数据' : '未采集状态，仅返回文字' })
      return { taskId: request.taskId, state: 'completed', text: turn.content, ...(snapshot ? { snapshot } : {}) }
    }
    if (turn.calls.length !== 1) throw new TaskError('本版每轮只执行一个工具调用。')
    if (round === 3 || toolCount >= 2) throw new TaskError('达到调用预算，停止执行新工具。')
    const call = turn.calls[0]!
    if (!call.id) throw new TaskError('工具调用缺少标识。')
    validateToolCall(call.function.name, call.function.arguments)
    messages.push({ role: 'assistant', content: turn.content, tool_calls: turn.calls })
    emit({ taskId: request.taskId, stage: 'tool', message: '调用 get_system_status' })
    snapshot = await collect(signal)
    signal.throwIfAborted()
    toolCount++
    messages.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify(snapshot) })
  }
  throw new TaskError('任务未完成。')
}