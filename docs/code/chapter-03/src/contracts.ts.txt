export const MAX_INPUT_LENGTH = 4000
export const RUN_CHANNEL = 'assistant:run'
export const STATUS_CHANNEL = 'assistant:status'
export const CANCEL_CHANNEL = 'assistant:cancel'
export const EVENT_CHANNEL = 'assistant:event'
export const SELECT_CHANNEL = 'assistant:select-directory'
export const SEARCH_CHANNEL = 'assistant:search'
export const FILE_RUN_CHANNEL = 'assistant:run-files'

export type SystemStatus = {
  sampledAt: string
  cpuWindowMs: number
  cpuUsagePercent: number
  logicalCores: number
  memoryTotalBytes: number
  memoryFreeBytes: number
}

export type TaskEvent = {
  taskId: string
  stage: 'model' | 'tool' | 'answer'
  message: string
}

export type TaskRequest = { taskId: string; text: string }
export type SearchRequest = { taskId: string; query: string }
export type DirectorySelection = { selected: false } | { selected: true; expiresAt: number }
export type TaskResult = {
  taskId: string
  state: 'completed' | 'failed' | 'cancelled'
  text: string
  snapshot?: SystemStatus
  search?: import('./file-search.ts').SearchResult
  excerpt?: import('./file-excerpt.ts').FileExcerpt
}

export type AssistantApi = {
  run(request: TaskRequest): Promise<TaskResult>
  inspectSystem(taskId: string): Promise<TaskResult>
  selectDirectory(): Promise<DirectorySelection>
  searchFiles(request: SearchRequest): Promise<TaskResult>
  runFiles(request: TaskRequest): Promise<TaskResult>
  cancel(taskId: string): Promise<void>
  onEvent(listener: (event: TaskEvent) => void): () => void
}

export class TaskError extends Error {}
export class RecoverableToolError extends TaskError {
  readonly code: string
  constructor(code: string, message: string) {
    super(message)
    this.code = code
  }
}
export class TaskCancelled extends TaskError {}

export function parseTaskId(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9-]{1,80}$/.test(value)) {
    throw new TaskError('任务标识无效。')
  }
  return value
}

export function parseTaskRequest(value: unknown): TaskRequest {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new TaskError('任务请求必须是对象。')
  }
  const request = value as Record<string, unknown>
  if (Object.keys(request).sort().join(',') !== 'taskId,text') {
    throw new TaskError('任务请求包含不支持的字段。')
  }
  const taskId = parseTaskId(request.taskId)
  if (typeof request.text !== 'string') throw new TaskError('输入必须是文字。')
  const text = request.text.trim()
  if (!text || text.length > MAX_INPUT_LENGTH) {
    throw new TaskError('请输入 1 到 4000 个字符。')
  }
  return { taskId, text }
}