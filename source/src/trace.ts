import { parseTaskId } from './contracts.ts'
import type {
  StopReason,
  TaskMode,
  TaskTrace,
  TokenUsage,
  TraceContextMeta,
  TraceFinishReason,
  TraceProtocolMeta,
  TraceSpan,
  TraceSpanKind,
  TraceSpanMeta,
  TraceSpanOutcome,
  TraceToolName,
} from './contracts.ts'

export const TRACE_SCHEMA_VERSION = 1 as const
export const DEFAULT_TRACE_CAPACITY = 20

const ALLOWED_TOOL_NAMES = new Set<TraceToolName>(['get_system_status', 'search_files', 'read_file_excerpt', 'search_file_content', 'mcp_tool'])
const ALLOWED_FINISH_REASONS = new Set<TraceFinishReason>(['stop', 'tool_calls', 'refusal', 'other'])
const ALLOWED_API_MODES = new Set<'chat' | 'responses'>(['chat', 'responses'])
const ALLOWED_STOP_REASONS = new Set<StopReason>([
  'completed',
  'cancelled',
  'approval_declined',
  'timeout',
  'budget_exhausted',
  'model_refusal',
  'invalid_tool_call',
  'tool_error',
  'config_error',
  'model_error',
  'window_closed',
])
const ALLOWED_SPAN_NAMES = new Set<string>([
  'model.turn',
  'tool.get_system_status',
  'tool.search_files',
  'tool.read_file_excerpt',
  'tool.search_file_content',
  'tool.mcp_tool',
  'approval.initial_send',
  'approval.search_output',
  'approval.content_search_output',
  'approval.excerpt_output',
  'approval.mcp_call',
  'approval.mcp_output',
  'recovery.parse',
  'recovery.tool',
  'task.terminal',
])

export const STOP_REASON_LABELS: Record<StopReason, string> = {
  completed: '已完成',
  cancelled: '已取消',
  approval_declined: '已拒绝发送',
  timeout: '任务超时',
  budget_exhausted: '达到调用预算',
  model_refusal: '模型拒绝',
  invalid_tool_call: '非法工具调用',
  tool_error: '工具执行失败',
  config_error: '配置或授权无效',
  model_error: '模型响应异常',
  window_closed: '窗口已关闭',
}

function nonNegativeInt(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined
}

function positiveInt(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 ? value : undefined
}

export function sanitizeToolName(value: unknown): TraceToolName | undefined {
  return typeof value === 'string' && ALLOWED_TOOL_NAMES.has(value as TraceToolName) ? (value as TraceToolName) : undefined
}

export function sanitizeFinishReason(value: unknown): TraceFinishReason | undefined {
  return typeof value === 'string' && ALLOWED_FINISH_REASONS.has(value as TraceFinishReason) ? (value as TraceFinishReason) : undefined
}

export function sanitizeStopReason(value: unknown): StopReason | undefined {
  return typeof value === 'string' && ALLOWED_STOP_REASONS.has(value as StopReason) ? (value as StopReason) : undefined
}

export function sanitizeErrorCode(value: unknown): string | undefined {
  return typeof value === 'string' && /^[A-Z0-9_]{1,48}$/.test(value) ? value : undefined
}

export function sanitizeApiMode(value: unknown): 'chat' | 'responses' | undefined {
  return typeof value === 'string' && ALLOWED_API_MODES.has(value as 'chat' | 'responses')
    ? (value as 'chat' | 'responses')
    : undefined
}

export function sanitizeMcpServerId(value: unknown): string | undefined {
  return typeof value === 'string' && /^[a-z][a-z0-9_-]{0,31}$/.test(value) ? value : undefined
}

export function sanitizeProtocolMeta(raw: TraceProtocolMeta | undefined): TraceProtocolMeta | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const apiMode = sanitizeApiMode(raw.apiMode)
  if (apiMode === undefined || typeof raw.streamed !== 'boolean') return undefined
  return Object.freeze({ apiMode, streamed: raw.streamed })
}

function sanitizeSpanName(kind: TraceSpanKind, name: string): string {
  return ALLOWED_SPAN_NAMES.has(name) ? name : `${kind}.step`
}

export function normalizeTokenUsage(value: unknown): TokenUsage {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return { status: 'unavailable' }
  }
  const raw = value as Record<string, unknown>
  if (raw.status === 'unavailable') return { status: 'unavailable' }
  const promptTokens = nonNegativeInt(raw.promptTokens ?? raw.prompt_tokens ?? raw.input_tokens)
  const completionTokens = nonNegativeInt(raw.completionTokens ?? raw.completion_tokens ?? raw.output_tokens)
  const totalTokens = nonNegativeInt(raw.totalTokens ?? raw.total_tokens)
  if (promptTokens === undefined || completionTokens === undefined || totalTokens === undefined) {
    return { status: 'unavailable' }
  }
  return { status: 'available', promptTokens, completionTokens, totalTokens }
}

export function sanitizeContextMeta(raw: TraceContextMeta | undefined): TraceContextMeta | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const includedTurns = nonNegativeInt(raw.includedTurns)
  const droppedTurns = nonNegativeInt(raw.droppedTurns)
  const estimatedChars = nonNegativeInt(raw.estimatedChars)
  if (includedTurns === undefined || droppedTurns === undefined || estimatedChars === undefined) {
    return undefined
  }
  return Object.freeze({ includedTurns, droppedTurns, estimatedChars })
}

export function sanitizeSpanMeta(raw: TraceSpanMeta | undefined): TraceSpanMeta | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const meta: TraceSpanMeta = {}
  const resultCount = nonNegativeInt(raw.resultCount)
  if (resultCount !== undefined) meta.resultCount = resultCount
  const scannedEntries = nonNegativeInt(raw.scannedEntries)
  if (scannedEntries !== undefined) meta.scannedEntries = scannedEntries
  if (typeof raw.partial === 'boolean') meta.partial = raw.partial
  if (typeof raw.truncated === 'boolean') meta.truncated = raw.truncated
  const byteLength = nonNegativeInt(raw.byteLength)
  if (byteLength !== undefined) meta.byteLength = byteLength
  const lineCount = nonNegativeInt(raw.lineCount)
  if (lineCount !== undefined) meta.lineCount = lineCount
  const stopReason = sanitizeStopReason(raw.stopReason)
  if (stopReason !== undefined) meta.stopReason = stopReason
  const context = sanitizeContextMeta(raw.context)
  if (context !== undefined) meta.context = context
  const apiMode = sanitizeApiMode(raw.apiMode)
  const mcpServerId = sanitizeMcpServerId(raw.mcpServerId)
  if (mcpServerId !== undefined) meta.mcpServerId = mcpServerId
  if (apiMode !== undefined) meta.apiMode = apiMode
  if (typeof raw.streamed === 'boolean') meta.streamed = raw.streamed
  const firstChunkMs = nonNegativeInt(raw.firstChunkMs)
  if (firstChunkMs !== undefined) meta.firstChunkMs = firstChunkMs
  return Object.keys(meta).length > 0 ? Object.freeze(meta) : undefined
}

export type TraceSpanExtra = {
  round?: number
  toolName?: string
  errorCode?: string
  finishReason?: TraceFinishReason
  usage?: TokenUsage
  meta?: TraceSpanMeta
}

export type ActiveSpan = {
  end(outcome: TraceSpanOutcome, extra?: TraceSpanExtra): TraceSpan
}

export type TraceRecorderOptions = {
  taskId: string
  mode: TaskMode
  now?: () => number
  startedAt?: string
  context?: TraceContextMeta
  protocol?: TraceProtocolMeta
}

type OpenSpanRecord = {
  closeOnFinish: (outcome: TraceSpanOutcome) => void
}

export class TraceRecorder {
  readonly taskId: string
  readonly mode: TaskMode
  readonly startedAt: string
  private readonly now: () => number
  private readonly taskStartRaw: number
  private readonly spans: TraceSpan[] = []
  private readonly activeSpans = new Set<OpenSpanRecord>()
  private context: TraceContextMeta | undefined
  private protocol: TraceProtocolMeta | undefined
  private sequence = 0
  private finishedTrace: TaskTrace | null = null

  constructor(options: TraceRecorderOptions) {
    this.taskId = parseTaskId(options.taskId)
    this.mode = options.mode
    this.now = options.now ?? (() => performance.now())
    this.startedAt = options.startedAt ?? new Date().toISOString()
    this.taskStartRaw = this.now()
    this.context = sanitizeContextMeta(options.context)
    this.protocol = sanitizeProtocolMeta(options.protocol)
  }

  setContext(context: TraceContextMeta): void {
    if (this.finishedTrace) return
    const safe = sanitizeContextMeta(context)
    if (safe) this.context = safe
  }

  setProtocol(protocol: TraceProtocolMeta): void {
    if (this.finishedTrace) return
    const safe = sanitizeProtocolMeta(protocol)
    if (safe) this.protocol = safe
  }

  startSpan(kind: TraceSpanKind, name: string, startExtra?: TraceSpanExtra): ActiveSpan {
    const startRaw = this.now()
    const id = `span-${++this.sequence}`
    const safeName = sanitizeSpanName(kind, name)
    let endedSpan: TraceSpan | null = null
    const record: OpenSpanRecord = {
      closeOnFinish: (outcome: TraceSpanOutcome) => {
        finishSpan(outcome)
      },
    }
    this.activeSpans.add(record)

    const finishSpan = (outcome: TraceSpanOutcome, endExtra?: TraceSpanExtra): TraceSpan => {
      if (endedSpan) return endedSpan
      this.activeSpans.delete(record)
      const endRaw = this.now()
      const startMs = Math.max(0, Math.round(startRaw - this.taskStartRaw))
      const endMs = Math.max(startMs, Math.round(endRaw - this.taskStartRaw))
      const durationMs = endMs - startMs
      const merged: TraceSpanExtra = { ...startExtra, ...endExtra }
      const round = positiveInt(merged.round)
      const toolName = sanitizeToolName(merged.toolName)
      const errorCode = sanitizeErrorCode(merged.errorCode)
      const finishReason = sanitizeFinishReason(merged.finishReason)
      const usage = merged.usage ? Object.freeze(normalizeTokenUsage(merged.usage)) : undefined
      const meta = sanitizeSpanMeta(merged.meta)
      const span: TraceSpan = Object.freeze({
        id,
        kind,
        name: safeName,
        startMs,
        durationMs,
        outcome,
        ...(round !== undefined ? { round } : {}),
        ...(toolName !== undefined ? { toolName } : {}),
        ...(errorCode !== undefined ? { errorCode } : {}),
        ...(finishReason !== undefined ? { finishReason } : {}),
        ...(usage !== undefined ? { usage } : {}),
        ...(meta !== undefined ? { meta } : {}),
      })
      endedSpan = span
      if (!this.finishedTrace) {
        this.spans.push(span)
      }
      return span
    }

    return {
      end(outcome, endExtra) {
        return finishSpan(outcome, endExtra)
      },
    }
  }

  finish(state: 'completed' | 'failed' | 'cancelled', stopReason: StopReason): TaskTrace {
    if (this.finishedTrace) return this.finishedTrace
    const safeStopReason = sanitizeStopReason(stopReason) ?? (state === 'completed' ? 'completed' : state === 'cancelled' ? 'cancelled' : 'tool_error')
    const danglingOutcome: TraceSpanOutcome =
      state === 'cancelled'
        ? (safeStopReason === 'approval_declined' ? 'declined' : 'cancelled')
        : state === 'failed'
          ? 'error'
          : 'ok'
    for (const active of [...this.activeSpans]) {
      active.closeOnFinish(danglingOutcome)
    }

    const terminalOutcome: TraceSpanOutcome =
      state === 'completed'
        ? 'ok'
        : state === 'cancelled'
          ? (safeStopReason === 'approval_declined' ? 'declined' : 'cancelled')
          : 'error'
    const terminalSpan = this.startSpan('terminal', 'task.terminal', { meta: { stopReason: safeStopReason } })
    terminalSpan.end(terminalOutcome, { meta: { stopReason: safeStopReason } })

    const endRaw = this.now()
    const maxSpanEndMs = this.spans.reduce((max, span) => Math.max(max, span.startMs + span.durationMs), 0)
    const durationMs = Math.max(maxSpanEndMs, Math.max(0, Math.round(endRaw - this.taskStartRaw)))

    let rounds = 0
    let toolAttempts = 0
    let toolSuccesses = 0
    let recoverableErrors = 0
    let errorSpans = 0
    const totalsMs = { model: 0, tool: 0, approval: 0, recovery: 0 }
    const modelSpans: TraceSpan[] = []

    for (const span of this.spans) {
      if (span.kind === 'model') {
        rounds++
        totalsMs.model += span.durationMs
        modelSpans.push(span)
      } else if (span.kind === 'tool') {
        toolAttempts++
        totalsMs.tool += span.durationMs
        if (span.outcome === 'ok') toolSuccesses++
      } else if (span.kind === 'approval') {
        totalsMs.approval += span.durationMs
      } else if (span.kind === 'recovery') {
        toolAttempts++
        totalsMs.recovery += span.durationMs
      }
      if (span.outcome === 'recoverable_error') recoverableErrors++
      if (span.kind !== 'terminal' && span.outcome === 'error') errorSpans++
    }

    let usage: TokenUsage = { status: 'unavailable' }
    if (modelSpans.length > 0 && modelSpans.every(span => span.usage?.status === 'available')) {
      let promptTokens = 0
      let completionTokens = 0
      let totalTokens = 0
      for (const span of modelSpans) {
        if (span.usage?.status === 'available') {
          promptTokens += span.usage.promptTokens
          completionTokens += span.usage.completionTokens
          totalTokens += span.usage.totalTokens
        }
      }
      usage = { status: 'available', promptTokens, completionTokens, totalTokens }
    }

    let protocol = this.protocol
    if (!protocol) {
      for (const span of modelSpans) {
        if (span.meta?.apiMode !== undefined && typeof span.meta?.streamed === 'boolean') {
          protocol = Object.freeze({ apiMode: span.meta.apiMode, streamed: span.meta.streamed })
          break
        }
      }
    }

    const fatalErrors = state === 'failed' ? Math.max(1, errorSpans) : 0
    const trace: TaskTrace = Object.freeze({
      schemaVersion: TRACE_SCHEMA_VERSION,
      taskId: this.taskId,
      mode: this.mode,
      startedAt: this.startedAt,
      durationMs,
      ...(this.context ? { context: this.context } : {}),
      ...(protocol ? { protocol } : {}),
      state,
      stopReason: safeStopReason,
      rounds,
      toolAttempts,
      toolSuccesses,
      recoverableErrors,
      fatalErrors,
      usage: Object.freeze(usage),
      totalsMs: Object.freeze(totalsMs),
      spans: Object.freeze([...this.spans]),
    })
    this.finishedTrace = trace
    return trace
  }
}

export class TraceStore {
  readonly capacity: number
  private readonly items: TaskTrace[] = []

  constructor(capacity = DEFAULT_TRACE_CAPACITY) {
    if (!Number.isSafeInteger(capacity) || capacity < 1) {
      throw new RangeError('TraceStore capacity must be a positive integer.')
    }
    this.capacity = capacity
  }

  get size(): number {
    return this.items.length
  }

  record(trace: TaskTrace): void {
    if (this.items.length >= this.capacity) {
      this.items.shift()
    }
    this.items.push(trace)
  }

  list(): readonly TaskTrace[] {
    return Object.freeze([...this.items])
  }

  latest(): TaskTrace | undefined {
    return this.items.at(-1)
  }

  clear(): void {
    this.items.length = 0
  }
}
