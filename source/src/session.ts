import { TaskError } from './contracts.ts'
import type { Message } from './protocol.ts'

export type SessionLimits = {
  maxStoredTurns: number
  maxContextTurns: number
  maxHistoryChars: number
  approxCharsPerToken: number
}

// Conservative local character-budget estimate; not an exact model tokenizer count.
export const SESSION_LIMITS: Readonly<SessionLimits> = Object.freeze({
  maxStoredTurns: 12,
  maxContextTurns: 6,
  maxHistoryChars: 8_000,
  approxCharsPerToken: 4,
})

export const FILE_TASK_REDACTED_USER_NOTE = '[已脱敏的只读文件任务请求]'
export const FILE_TASK_REDACTED_ASSISTANT_NOTE = '[本轮文件任务的文件名与正文未保留在跨轮历史中]'
export const MCP_TASK_REDACTED_USER_NOTE = '[已脱敏的外部 MCP 工具任务请求]'
export const MCP_TASK_REDACTED_ASSISTANT_NOTE = '[本轮外部 MCP 工具的参数与输出未保留在跨轮历史中]'

export type HistoricalStatusSummary = {
  sampledAt: string
  cpuUsagePercent: number
  memoryTotalBytes: number
  memoryFreeBytes: number
}

export type SessionTurn = {
  turnId: string
  createdAt: string
  mode: 'model_chat' | 'model_files' | 'model_mcp'
  userText: string
  assistantText: string
  statusSummary?: HistoricalStatusSummary
  fileTaskRedacted?: boolean
  mcpTaskRedacted?: boolean
}

export type SessionSnapshot = {
  turnCount: number
  estimatedChars: number
  estimatedTokens: number
  maxTurns: number
  maxHistoryChars: number
}

export type ContextBuildResult = {
  messages: Message[]
  includedTurns: number
  droppedTurns: number
  estimatedChars: number
  estimatedTokens: number
  hasHistoricalStatus: boolean
}

export type ToolPairingResult = {
  valid: boolean
  orphanToolCallIds: string[]
  unmatchedAssistantCallIds: string[]
}

export type PruneProtocolResult = {
  messages: Message[]
  droppedGroups: number
  estimatedChars: number
}

function estimateMessageChars(message: Message): number {
  let chars = 0
  if (typeof message.content === 'string') {
    chars += message.content.length
  }
  if (message.role === 'assistant' && Array.isArray(message.tool_calls)) {
    for (const call of message.tool_calls) {
      chars += call.id.length + call.function.name.length + call.function.arguments.length
    }
  }
  if (message.role === 'tool' && typeof message.tool_call_id === 'string') {
    chars += message.tool_call_id.length
  }
  return chars
}

export function estimateMessagesChars(messages: readonly Message[]): number {
  let total = 0
  for (const message of messages) {
    total += estimateMessageChars(message)
  }
  return total
}

export function estimateTokens(chars: number, approxCharsPerToken: number = SESSION_LIMITS.approxCharsPerToken): number {
  if (chars <= 0) return 0
  const divisor = Number.isFinite(approxCharsPerToken) && approxCharsPerToken > 0
    ? approxCharsPerToken
    : SESSION_LIMITS.approxCharsPerToken
  return Math.ceil(chars / divisor)
}

function assistantToolCalls(message: Message): readonly { id: string }[] {
  if (message.role === 'assistant' && 'tool_calls' in message && Array.isArray(message.tool_calls)) {
    return message.tool_calls
  }
  return []
}

export function validateToolPairing(messages: readonly Message[]): ToolPairingResult {
  const orphanToolCallIds: string[] = []
  const unmatchedAssistantCallIds: string[] = []
  const pending = new Set<string>()
  const seenCallIds = new Set<string>()

  for (const message of messages) {
    if (message.role === 'tool') {
      const id = typeof message.tool_call_id === 'string' && message.tool_call_id.trim().length > 0
        ? message.tool_call_id
        : ''
      if (id && pending.has(id)) {
        pending.delete(id)
      } else {
        orphanToolCallIds.push(id || '(missing)')
      }
      continue
    }

    if (pending.size > 0) {
      for (const id of pending) unmatchedAssistantCallIds.push(id)
      pending.clear()
    }

    const calls = assistantToolCalls(message)
    if (calls.length > 0) {
      for (const call of calls) {
        const id = typeof call.id === 'string' && call.id.trim().length > 0 ? call.id : ''
        if (!id) {
          unmatchedAssistantCallIds.push('(missing)')
        } else if (seenCallIds.has(id)) {
          unmatchedAssistantCallIds.push(id)
        } else {
          seenCallIds.add(id)
          pending.add(id)
        }
      }
    }
  }

  if (pending.size > 0) {
    for (const id of pending) unmatchedAssistantCallIds.push(id)
    pending.clear()
  }

  return {
    valid: orphanToolCallIds.length === 0 && unmatchedAssistantCallIds.length === 0,
    orphanToolCallIds,
    unmatchedAssistantCallIds,
  }
}

export function naiveSliceProtocolMessages(messages: readonly Message[], keepTailCount: number): Message[] {
  let systemEnd = 0
  while (systemEnd < messages.length && messages[systemEnd]!.role === 'system') {
    systemEnd++
  }
  const systemMessages = messages.slice(0, systemEnd)
  const rest = messages.slice(systemEnd)
  const count = Math.max(0, Math.floor(keepTailCount))
  const tail = count === 0 ? [] : rest.slice(-count)
  return structuredClone([...systemMessages, ...tail])
}

export function pruneProtocolMessages(messages: readonly Message[], maxChars: number): PruneProtocolResult {
  if (typeof maxChars !== 'number' || Number.isNaN(maxChars)) {
    throw new RangeError('maxChars must be a number.')
  }
  const pairing = validateToolPairing(messages)
  if (!pairing.valid) {
    throw new TaskError('消息序列存在未配对的工具调用或孤立工具结果，无法安全裁剪。', 'config_error')
  }

  let systemEnd = 0
  while (systemEnd < messages.length && messages[systemEnd]!.role === 'system') {
    systemEnd++
  }
  const systemMessages = messages.slice(0, systemEnd)
  const rest = messages.slice(systemEnd)

  if (rest.length === 0) {
    const cloned = structuredClone(systemMessages)
    return { messages: cloned, droppedGroups: 0, estimatedChars: estimateMessagesChars(cloned) }
  }

  const groups: Message[][] = []
  let index = 0
  while (index < rest.length) {
    const current = rest[index]!
    if (current.role === 'user') {
      const group: Message[] = [current]
      index++
      while (index < rest.length && rest[index]!.role !== 'user') {
        group.push(rest[index]!)
        index++
      }
      groups.push(group)
      continue
    }
    if (assistantToolCalls(current).length > 0) {
      const group: Message[] = [current]
      index++
      while (index < rest.length && rest[index]!.role === 'tool') {
        group.push(rest[index]!)
        index++
      }
      groups.push(group)
      continue
    }
    groups.push([current])
    index++
  }

  const systemChars = estimateMessagesChars(systemMessages)
  const groupChars = groups.map(estimateMessagesChars)
  let totalChars = systemChars + groupChars.reduce((sum, value) => sum + value, 0)
  let droppedGroups = 0

  while (groups.length - droppedGroups > 1 && totalChars > maxChars) {
    totalChars -= groupChars[droppedGroups]!
    droppedGroups++
  }

  const kept = structuredClone([...systemMessages, ...groups.slice(droppedGroups).flat()])
  const afterPairing = validateToolPairing(kept)
  if (!afterPairing.valid) {
    throw new TaskError('原子裁剪结果未通过工具配对校验。', 'config_error')
  }

  return {
    messages: kept,
    droppedGroups,
    estimatedChars: totalChars,
  }
}

function sanitizeStatusSummary(raw: HistoricalStatusSummary | undefined): HistoricalStatusSummary | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  if (
    typeof raw.sampledAt !== 'string'
    || !raw.sampledAt.trim()
    || typeof raw.cpuUsagePercent !== 'number'
    || !Number.isFinite(raw.cpuUsagePercent)
    || typeof raw.memoryTotalBytes !== 'number'
    || !Number.isFinite(raw.memoryTotalBytes)
    || raw.memoryTotalBytes < 0
    || typeof raw.memoryFreeBytes !== 'number'
    || !Number.isFinite(raw.memoryFreeBytes)
    || raw.memoryFreeBytes < 0
  ) {
    return undefined
  }
  return Object.freeze({
    sampledAt: raw.sampledAt.trim(),
    cpuUsagePercent: raw.cpuUsagePercent,
    memoryTotalBytes: raw.memoryTotalBytes,
    memoryFreeBytes: raw.memoryFreeBytes,
  })
}

function formatStatusNote(summary: HistoricalStatusSummary): string {
  const totalGiB = (summary.memoryTotalBytes / 1024 ** 3).toFixed(2)
  const freeGiB = (summary.memoryFreeBytes / 1024 ** 3).toFixed(2)
  return `[历史采样 @ ${summary.sampledAt}，可能已过期；询问当前状态必须重新调用 get_system_status；CPU ${summary.cpuUsagePercent.toFixed(1)}%，总内存 ${totalGiB} GiB，空闲内存 ${freeGiB} GiB]`
}

function formatTurnMessages(turn: SessionTurn): Message[] {
  if (turn.mcpTaskRedacted || turn.mode === 'model_mcp') {
    const assistantParts = [MCP_TASK_REDACTED_ASSISTANT_NOTE]
    if (turn.statusSummary) assistantParts.push(formatStatusNote(turn.statusSummary))
    return [
      { role: 'user', content: MCP_TASK_REDACTED_USER_NOTE },
      { role: 'assistant', content: assistantParts.join('\n') },
    ]
  }
  if (turn.fileTaskRedacted || turn.mode === 'model_files') {
    const assistantParts = [FILE_TASK_REDACTED_ASSISTANT_NOTE]
    if (turn.statusSummary) assistantParts.push(formatStatusNote(turn.statusSummary))
    return [
      { role: 'user', content: FILE_TASK_REDACTED_USER_NOTE },
      { role: 'assistant', content: assistantParts.join('\n') },
    ]
  }

  const assistantParts = [turn.assistantText]
  if (turn.statusSummary) {
    assistantParts.push(formatStatusNote(turn.statusSummary))
  }
  return [
    { role: 'user', content: turn.userText },
    { role: 'assistant', content: assistantParts.join('\n') },
  ]
}

function validateLimits(limits: SessionLimits): SessionLimits {
  const { maxStoredTurns, maxContextTurns, maxHistoryChars, approxCharsPerToken } = limits
  if (
    !Number.isSafeInteger(maxStoredTurns) || maxStoredTurns < 1
    || !Number.isSafeInteger(maxContextTurns) || maxContextTurns < 1
    || !Number.isSafeInteger(maxHistoryChars) || maxHistoryChars < 1
    || !Number.isSafeInteger(approxCharsPerToken) || approxCharsPerToken < 1
  ) {
    throw new RangeError('Session limits must be positive integers.')
  }
  return Object.freeze({ maxStoredTurns, maxContextTurns, maxHistoryChars, approxCharsPerToken })
}

export class SessionStore {
  readonly limits: Readonly<SessionLimits>
  private readonly turns: SessionTurn[] = []

  constructor(limits: SessionLimits = SESSION_LIMITS) {
    this.limits = validateLimits(limits)
  }

  commitTurn(turn: SessionTurn): SessionSnapshot {
    const mcpRedacted = turn.mode === 'model_mcp' || turn.mcpTaskRedacted === true
    const fileRedacted = !mcpRedacted && (turn.mode === 'model_files' || turn.fileTaskRedacted === true)
    const statusSummary = sanitizeStatusSummary(turn.statusSummary)
    const mode: SessionTurn['mode'] = turn.mode === 'model_mcp'
      ? 'model_mcp'
      : turn.mode === 'model_files'
        ? 'model_files'
        : 'model_chat'
    const sanitized: SessionTurn = Object.freeze({
      turnId: String(turn.turnId),
      createdAt: String(turn.createdAt),
      mode,
      userText: mcpRedacted
        ? MCP_TASK_REDACTED_USER_NOTE
        : fileRedacted
          ? FILE_TASK_REDACTED_USER_NOTE
          : String(turn.userText).trim(),
      assistantText: mcpRedacted
        ? MCP_TASK_REDACTED_ASSISTANT_NOTE
        : fileRedacted
          ? FILE_TASK_REDACTED_ASSISTANT_NOTE
          : String(turn.assistantText).trim(),
      ...(statusSummary ? { statusSummary } : {}),
      ...(fileRedacted ? { fileTaskRedacted: true } : {}),
      ...(mcpRedacted ? { mcpTaskRedacted: true } : {}),
    })

    if (this.turns.length >= this.limits.maxStoredTurns) {
      this.turns.splice(0, this.turns.length - this.limits.maxStoredTurns + 1)
    }
    this.turns.push(sanitized)
    return this.snapshot()
  }

  buildContext(limits: SessionLimits = this.limits): ContextBuildResult {
    const activeLimits = limits === this.limits ? this.limits : validateLimits(limits)
    const selected: { messages: Message[]; chars: number; hasStatus: boolean }[] = []
    let usedChars = 0

    for (let index = this.turns.length - 1; index >= 0; index--) {
      if (selected.length >= activeLimits.maxContextTurns) break
      const turn = this.turns[index]!
      const pair = formatTurnMessages(turn)
      const chars = estimateMessagesChars(pair)
      if (usedChars + chars > activeLimits.maxHistoryChars) break
      selected.push({ messages: pair, chars, hasStatus: Boolean(turn.statusSummary) })
      usedChars += chars
    }

    selected.reverse()
    const messages = selected.flatMap(entry => entry.messages)
    const includedTurns = selected.length
    const droppedTurns = this.turns.length - includedTurns
    const hasHistoricalStatus = selected.some(entry => entry.hasStatus)

    return {
      messages,
      includedTurns,
      droppedTurns,
      estimatedChars: usedChars,
      estimatedTokens: estimateTokens(usedChars, activeLimits.approxCharsPerToken),
      hasHistoricalStatus,
    }
  }

  snapshot(): SessionSnapshot {
    const context = this.buildContext(this.limits)
    return Object.freeze({
      turnCount: this.turns.length,
      estimatedChars: context.estimatedChars,
      estimatedTokens: context.estimatedTokens,
      maxTurns: this.limits.maxStoredTurns,
      maxHistoryChars: this.limits.maxHistoryChars,
    })
  }

  clear(): SessionSnapshot {
    this.turns.length = 0
    return this.snapshot()
  }
}
