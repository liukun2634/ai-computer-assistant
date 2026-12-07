export const MAX_INPUT_LENGTH = 4000
export const RUN_CHANNEL = 'assistant:run'
export const STATUS_CHANNEL = 'assistant:status'
export const CANCEL_CHANNEL = 'assistant:cancel'
export const EVENT_CHANNEL = 'assistant:event'
export const SELECT_CHANNEL = 'assistant:select-directory'
export const SEARCH_CHANNEL = 'assistant:search'
export const FILE_RUN_CHANNEL = 'assistant:run-files'
export const CLEAR_SESSION_CHANNEL = 'assistant:clear-session'
export const SESSION_STATE_CHANNEL = 'assistant:session-state'
export const MCP_STATE_CHANNEL = 'assistant:mcp-state'

export type McpState = { enabled: boolean; serverId?: string }

export type McpOutputSummary = {
  serverId: string
  toolName: string
  namespacedName: string
  byteLength: number
  truncated: boolean
  isError: boolean
  text: string
}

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
  stage: 'model' | 'tool' | 'answer' | 'delta'
  message: string
  durationMs?: number
}

export type StopReason =
  | 'completed'
  | 'cancelled'
  | 'approval_declined'
  | 'timeout'
  | 'budget_exhausted'
  | 'model_refusal'
  | 'invalid_tool_call'
  | 'tool_error'
  | 'config_error'
  | 'model_error'
  | 'window_closed'

export type TokenUsage =
  | { status: 'available'; promptTokens: number; completionTokens: number; totalTokens: number }
  | { status: 'unavailable' }

export type TraceSpanKind = 'model' | 'tool' | 'approval' | 'recovery' | 'terminal'
export type TraceSpanOutcome = 'ok' | 'recoverable_error' | 'declined' | 'error' | 'cancelled'
export type TraceToolName = 'get_system_status' | 'search_files' | 'read_file_excerpt' | 'search_file_content' | 'mcp_tool'
export type TraceFinishReason = 'stop' | 'tool_calls' | 'refusal' | 'other'
export type TaskMode = 'status_direct' | 'local_search' | 'model_chat' | 'model_files' | 'model_mcp'

export type TraceContextMeta = {
  includedTurns: number
  droppedTurns: number
  estimatedChars: number
}

export type TraceProtocolMeta = {
  apiMode: 'chat' | 'responses'
  streamed: boolean
}

export type TraceSpanMeta = {
  resultCount?: number
  scannedEntries?: number
  partial?: boolean
  truncated?: boolean
  byteLength?: number
  lineCount?: number
  stopReason?: StopReason
  context?: TraceContextMeta
  apiMode?: 'chat' | 'responses'
  streamed?: boolean
  firstChunkMs?: number
  mcpServerId?: string
}

export type TraceSpan = {
  id: string
  kind: TraceSpanKind
  name: string
  startMs: number
  durationMs: number
  outcome: TraceSpanOutcome
  round?: number
  toolName?: TraceToolName
  errorCode?: string
  finishReason?: TraceFinishReason
  usage?: TokenUsage
  meta?: TraceSpanMeta
}

export type TaskTrace = {
  schemaVersion: 1
  taskId: string
  mode: TaskMode
  startedAt: string
  durationMs: number
  state: 'completed' | 'failed' | 'cancelled'
  stopReason: StopReason
  rounds: number
  toolAttempts: number
  toolSuccesses: number
  recoverableErrors: number
  fatalErrors: number
  usage: TokenUsage
  totalsMs: {
    model: number
    tool: number
    approval: number
    recovery: number
  }
  context?: TraceContextMeta
  protocol?: TraceProtocolMeta
  spans: readonly TraceSpan[]
}

export type TaskRequest = { taskId: string; text: string; useSession?: boolean; useMcp?: boolean }
export type SearchRequest = { taskId: string; query: string }
export type DirectorySelection = { selected: false } | { selected: true; expiresAt: number }
export type TaskResult = {
  taskId: string
  state: 'completed' | 'failed' | 'cancelled'
  text: string
  stopReason?: StopReason
  trace?: TaskTrace
  session?: import('./session.ts').SessionSnapshot
  snapshot?: SystemStatus
  search?: import('./file-search.ts').SearchResult
  contentSearch?: import('./content-search.ts').ContentSearchResult
  excerpt?: import('./file-excerpt.ts').FileExcerpt
  mcp?: McpOutputSummary
}

export type AssistantApi = {
  run(request: TaskRequest): Promise<TaskResult>
  inspectSystem(taskId: string): Promise<TaskResult>
  selectDirectory(): Promise<DirectorySelection>
  searchFiles(request: SearchRequest): Promise<TaskResult>
  runFiles(request: TaskRequest): Promise<TaskResult>
  clearSession(): Promise<import('./session.ts').SessionSnapshot>
  getSessionState(): Promise<import('./session.ts').SessionSnapshot>
  getMcpState(): Promise<McpState>
  cancel(taskId: string): Promise<void>
  onEvent(listener: (event: TaskEvent) => void): () => void
}

export class TaskError extends Error {
  readonly stopReason?: StopReason
  constructor(message?: string, stopReason?: StopReason) {
    super(message)
    if (stopReason !== undefined) this.stopReason = stopReason
  }
}
export class RecoverableToolError extends TaskError {
  readonly code: string
  constructor(code: string, message: string) {
    super(message)
    this.code = code
  }
}
export class TaskCancelled extends TaskError {
  constructor(message?: string, stopReason: StopReason = 'cancelled') {
    super(message, stopReason)
  }
}

export function parseTaskId(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9-]{1,80}$/.test(value)) {
    throw new TaskError('任务标识无效。')
  }
  return value
}

const ALLOWED_TASK_REQUEST_KEYS = new Set(['taskId', 'text', 'useSession', 'useMcp'])

export function parseTaskRequest(value: unknown): TaskRequest {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new TaskError('任务请求必须是对象。')
  }
  const request = value as Record<string, unknown>
  const keys = Object.keys(request)
  if (!('taskId' in request) || !('text' in request) || keys.some(key => !ALLOWED_TASK_REQUEST_KEYS.has(key))) {
    throw new TaskError('任务请求包含不支持的字段。')
  }
  const taskId = parseTaskId(request.taskId)
  if (typeof request.text !== 'string') throw new TaskError('输入必须是文字。')
  const text = request.text.trim()
  if (!text || text.length > MAX_INPUT_LENGTH) {
    throw new TaskError('请输入 1 到 4000 个字符。')
  }
  let useSession: boolean | undefined
  if ('useSession' in request) {
    if (typeof request.useSession !== 'boolean') {
      throw new TaskError('多轮会话参数必须是布尔值。')
    }
    useSession = request.useSession
  }
  let useMcp: boolean | undefined
  if ('useMcp' in request) {
    if (typeof request.useMcp !== 'boolean') {
      throw new TaskError('外部 MCP 工具参数必须是布尔值。')
    }
    useMcp = request.useMcp
  }
  return {
    taskId,
    text,
    ...(useSession !== undefined ? { useSession } : {}),
    ...(useMcp !== undefined ? { useMcp } : {}),
  }
}