import type { ChatCompletionMessageParam, ChatCompletionTool } from 'openai/resources/chat/completions'
import type { FunctionTool, ResponseInputItem } from 'openai/resources/responses/responses'
import { TaskError } from './contracts.ts'

export type ApiMode = 'chat' | 'responses'

export type ToolDefinition = {
  name: string
  description: string
  parameters: Record<string, unknown>
}

export type ToolCall = {
  id: string
  type: 'function'
  function: {
    name: string
    arguments: string
  }
}

export type ConversationMessage =
  | { role: 'system'; content: string }
  | { role: 'user'; content: string }
  | { role: 'assistant'; content: string | null; tool_calls?: ToolCall[] }
  | { role: 'tool'; tool_call_id: string; content: string }

export type Message = ConversationMessage

export type ResponsesRequestPayload = {
  instructions?: string
  input: ResponseInputItem[]
}

export const MAX_TOOL_CALL_ARGUMENTS_BYTES = 64 * 1024

export function parseApiMode(value?: string): ApiMode {
  if (value === undefined) return 'chat'
  if (typeof value !== 'string') {
    throw new TaskError('ASSISTANT_API_MODE 配置无效，仅支持 chat 或 responses。', 'config_error')
  }
  const normalized = value.trim().toLowerCase()
  if (normalized === '') return 'chat'
  if (normalized === 'chat' || normalized === 'responses') return normalized
  throw new TaskError('ASSISTANT_API_MODE 配置无效，仅支持 chat 或 responses。', 'config_error')
}

export function parseStreamFlag(value?: boolean | string): boolean {
  if (value === undefined) return false
  if (typeof value === 'boolean') return value
  if (typeof value !== 'string') {
    throw new TaskError('ASSISTANT_STREAM 配置无效，仅支持 true、false、1 或 0。', 'config_error')
  }
  const normalized = value.trim().toLowerCase()
  if (normalized === '' || normalized === 'false' || normalized === '0') return false
  if (normalized === 'true' || normalized === '1') return true
  throw new TaskError('ASSISTANT_STREAM 配置无效，仅支持 true、false、1 或 0。', 'config_error')
}

export function toChatTools(tools: readonly ToolDefinition[]): ChatCompletionTool[] {
  return tools.map(({ name, description, parameters }) => ({
    type: 'function',
    function: { name, description, parameters, strict: true },
  }))
}

export function toChatMessages(messages: readonly ConversationMessage[]): ChatCompletionMessageParam[] {
  const result: ChatCompletionMessageParam[] = []
  for (const message of messages) {
    if (!message || typeof message !== 'object') {
      throw new TaskError('消息格式无效。', 'config_error')
    }
    switch (message.role) {
      case 'system':
        result.push({ role: 'system', content: message.content })
        break
      case 'user':
        result.push({ role: 'user', content: message.content })
        break
      case 'assistant': {
        const calls = message.tool_calls
        if (calls && calls.length > 0) {
          result.push({
            role: 'assistant',
            content: message.content,
            tool_calls: calls.map(call => {
              if (call.type !== 'function') {
                throw new TaskError('本版不支持这种工具类型。', 'invalid_tool_call')
              }
              return {
                id: call.id,
                type: 'function',
                function: {
                  name: call.function.name,
                  arguments: call.function.arguments,
                },
              }
            }),
          })
        } else {
          result.push({ role: 'assistant', content: message.content })
        }
        break
      }
      case 'tool':
        result.push({
          role: 'tool',
          tool_call_id: message.tool_call_id,
          content: message.content,
        })
        break
      default:
        throw new TaskError('消息包含未识别的角色。', 'config_error')
    }
  }
  return result
}

export function toResponsesTools(tools: readonly ToolDefinition[]): FunctionTool[] {
  return tools.map(({ name, description, parameters }) => ({
    type: 'function',
    name,
    description,
    parameters,
    strict: true,
  }))
}

export function toResponsesRequest(messages: readonly ConversationMessage[]): ResponsesRequestPayload {
  const systemParts: string[] = []
  const input: ResponseInputItem[] = []
  for (const message of messages) {
    if (!message || typeof message !== 'object') {
      throw new TaskError('消息格式无效。', 'config_error')
    }
    switch (message.role) {
      case 'system':
        systemParts.push(message.content)
        break
      case 'user':
        input.push({ type: 'message', role: 'user', content: message.content })
        break
      case 'assistant': {
        const calls = message.tool_calls
        const hasCalls = Boolean(calls && calls.length > 0)
        if (message.content !== null && (message.content.length > 0 || !hasCalls)) {
          input.push({ type: 'message', role: 'assistant', content: message.content })
        }
        if (calls && calls.length > 0) {
          for (const call of calls) {
            if (call.type !== 'function') {
              throw new TaskError('本版不支持这种工具类型。', 'invalid_tool_call')
            }
            if (!call.id.trim() || !call.function.name.trim()) {
              throw new TaskError('工具调用缺少标识或名称。', 'invalid_tool_call')
            }
            input.push({
              type: 'function_call',
              call_id: call.id,
              name: call.function.name,
              arguments: call.function.arguments,
            })
          }
        }
        break
      }
      case 'tool':
        if (!message.tool_call_id.trim()) {
          throw new TaskError('工具结果缺少 tool_call_id。', 'config_error')
        }
        input.push({
          type: 'function_call_output',
          call_id: message.tool_call_id,
          output: message.content,
        })
        break
      default:
        throw new TaskError('消息包含未识别的角色。', 'config_error')
    }
  }
  const instructions = systemParts.length > 0 ? systemParts.join('\n\n') : undefined
  return instructions !== undefined ? { instructions, input } : { input }
}

export type ChatToolCallDelta = {
  index: number
  id?: string | undefined
  type?: string | undefined
  function?: {
    name?: string | undefined
    arguments?: string | undefined
  } | undefined
}

export type ResponsesFunctionCallItem = {
  id?: string | undefined
  call_id?: string | undefined
  name?: string | undefined
  arguments?: string | undefined
}

export type StreamAssembleResult = {
  content: string | null
  calls: ToolCall[]
  firstChunkMs?: number
}

export type ToolCallStreamAssemblerOptions = {
  now?: () => number
  maxArgumentsBytes?: number
}

type ToolCallSlot = {
  index: number
  itemId?: string
  id?: string
  name?: string
  arguments: string
  argumentBytes: number
}

export class ToolCallStreamAssembler {
  private readonly now: () => number
  private readonly startedAt: number
  private readonly maxArgumentsBytes: number
  private readonly bufferedDeltas: string[] = []
  private readonly slots = new Map<number, ToolCallSlot>()
  private readonly itemIdToIndex = new Map<string, number>()
  private readonly callIdToIndex = new Map<string, number>()
  private _firstChunkMs: number | undefined

  constructor(options: ToolCallStreamAssemblerOptions = {}) {
    this.now = options.now ?? (() => performance.now())
    this.startedAt = this.now()
    const limit = options.maxArgumentsBytes ?? MAX_TOOL_CALL_ARGUMENTS_BYTES
    if (!Number.isSafeInteger(limit) || limit < 1) {
      throw new RangeError('maxArgumentsBytes must be a positive integer.')
    }
    this.maxArgumentsBytes = limit
  }

  get firstChunkMs(): number | undefined {
    return this._firstChunkMs
  }

  recordChunk(): void {
    if (this._firstChunkMs === undefined) {
      this._firstChunkMs = Math.max(0, Math.round(this.now() - this.startedAt))
    }
  }

  addTextDelta(delta: string): void {
    this.recordChunk()
    if (typeof delta !== 'string') {
      throw new TaskError('流式文本分片格式无效。', 'model_error')
    }
    if (delta.length > 0) {
      this.bufferedDeltas.push(delta)
    }
  }

  hasToolCalls(): boolean {
    return this.slots.size > 0
  }

  hasBufferedText(): boolean {
    return this.bufferedDeltas.length > 0
  }

  private getOrCreateSlot(index: number): ToolCallSlot {
    if (!Number.isSafeInteger(index) || index < 0) {
      throw new TaskError('流式工具调用索引无效。', 'invalid_tool_call')
    }
    let slot = this.slots.get(index)
    if (!slot) {
      slot = { index, arguments: '', argumentBytes: 0 }
      this.slots.set(index, slot)
    }
    return slot
  }

  private bindItemId(slot: ToolCallSlot, itemId: string | undefined): void {
    if (itemId === undefined || itemId === '') return
    if (!itemId.trim()) {
      throw new TaskError('流式工具调用条目标识无效。', 'invalid_tool_call')
    }
    if (slot.itemId !== undefined && slot.itemId !== itemId) {
      throw new TaskError('流式工具调用条目标识冲突。', 'invalid_tool_call')
    }
    const existingIndex = this.itemIdToIndex.get(itemId)
    if (existingIndex !== undefined && existingIndex !== slot.index) {
      throw new TaskError('流式工具调用分片索引与条目不匹配。', 'invalid_tool_call')
    }
    slot.itemId = itemId
    this.itemIdToIndex.set(itemId, slot.index)
  }

  private bindCallId(slot: ToolCallSlot, id: string | undefined): void {
    if (id === undefined || id === '') return
    if (!id.trim()) {
      throw new TaskError('流式工具调用标识无效。', 'invalid_tool_call')
    }
    if (slot.id !== undefined && slot.id !== id) {
      throw new TaskError('流式工具调用标识冲突。', 'invalid_tool_call')
    }
    const owner = this.callIdToIndex.get(id)
    if (owner !== undefined && owner !== slot.index) {
      throw new TaskError('流式工具调用包含重复标识。', 'invalid_tool_call')
    }
    slot.id = id
    this.callIdToIndex.set(id, slot.index)
  }

  private bindName(slot: ToolCallSlot, name: string | undefined): void {
    if (name === undefined || name === '') return
    if (!name.trim()) {
      throw new TaskError('流式工具调用名称无效。', 'invalid_tool_call')
    }
    if (slot.name !== undefined && slot.name !== name) {
      throw new TaskError('流式工具调用名称冲突。', 'invalid_tool_call')
    }
    slot.name = name
  }

  private appendArguments(slot: ToolCallSlot, fragment: string | undefined): void {
    if (fragment === undefined || fragment.length === 0) return
    const fragmentBytes = Buffer.byteLength(fragment, 'utf8')
    if (slot.argumentBytes + fragmentBytes > this.maxArgumentsBytes) {
      throw new TaskError('流式工具调用参数超过 64 KiB 限制。', 'invalid_tool_call')
    }
    slot.arguments += fragment
    slot.argumentBytes += fragmentBytes
  }

  addChatToolCallDelta(delta: ChatToolCallDelta): void {
    this.recordChunk()
    if (delta.type !== undefined && delta.type !== 'function') {
      throw new TaskError('本版不支持这种工具类型。', 'invalid_tool_call')
    }
    const slot = this.getOrCreateSlot(delta.index)
    this.bindCallId(slot, delta.id)
    this.bindName(slot, delta.function?.name)
    this.appendArguments(slot, delta.function?.arguments)
  }

  addResponsesToolCallAdded(outputIndex: number, item: ResponsesFunctionCallItem): void {
    this.recordChunk()
    const slot = this.getOrCreateSlot(outputIndex)
    this.bindItemId(slot, item.id)
    this.bindCallId(slot, item.call_id)
    this.bindName(slot, item.name)
    this.appendArguments(slot, item.arguments)
  }

  addResponsesArgumentsDelta(outputIndex: number, itemId: string, delta: string): void {
    this.recordChunk()
    const slot = this.getOrCreateSlot(outputIndex)
    this.bindItemId(slot, itemId)
    this.appendArguments(slot, delta)
  }

  completeResponsesToolCall(outputIndex: number, item: ResponsesFunctionCallItem): void {
    this.recordChunk()
    const slot = this.getOrCreateSlot(outputIndex)
    this.bindItemId(slot, item.id)
    this.bindCallId(slot, item.call_id)
    this.bindName(slot, item.name)
    if (item.arguments !== undefined && item.arguments.length > 0) {
      const doneBytes = Buffer.byteLength(item.arguments, 'utf8')
      if (doneBytes > this.maxArgumentsBytes) {
        throw new TaskError('流式工具调用参数超过 64 KiB 限制。', 'invalid_tool_call')
      }
      if (slot.arguments.length === 0) {
        slot.arguments = item.arguments
        slot.argumentBytes = doneBytes
      } else if (slot.arguments !== item.arguments) {
        throw new TaskError('流式工具调用参数与结束事件不一致。', 'invalid_tool_call')
      }
    }
  }

  finalize(options?: {
    onDelta?: ((chunk: string) => void) | undefined
    expectedFinishReason?: 'stop' | 'tool_calls' | undefined
  }): StreamAssembleResult {
    const orderedSlots = [...this.slots.values()].sort((a, b) => a.index - b.index)
    const calls: ToolCall[] = []
    const seenIds = new Set<string>()

    for (const slot of orderedSlots) {
      if (!slot.id || !slot.id.trim()) {
        throw new TaskError('流式工具调用缺少标识。', 'invalid_tool_call')
      }
      if (!slot.name || !slot.name.trim()) {
        throw new TaskError('流式工具调用缺少名称。', 'invalid_tool_call')
      }
      if (seenIds.has(slot.id)) {
        throw new TaskError('流式工具调用包含重复标识。', 'invalid_tool_call')
      }
      seenIds.add(slot.id)
      calls.push({
        id: slot.id,
        type: 'function',
        function: {
          name: slot.name,
          arguments: slot.arguments,
        },
      })
    }

    if (options?.expectedFinishReason === 'tool_calls' && calls.length === 0) {
      throw new TaskError('模型流式响应缺少工具调用内容。', 'model_error')
    }
    if (options?.expectedFinishReason === 'stop' && calls.length > 0) {
      throw new TaskError('模型流式响应结束标记与工具调用冲突。', 'model_error')
    }

    if (calls.length > 0) {
      // Safe buffering: discard uncommitted draft text whenever the round invokes tools.
      this.bufferedDeltas.length = 0
      return {
        content: null,
        calls,
        ...(this._firstChunkMs !== undefined ? { firstChunkMs: this._firstChunkMs } : {}),
      }
    }

    const fullText = this.bufferedDeltas.join('')
    if (fullText.trim().length > 0 && options?.onDelta) {
      for (const chunk of this.bufferedDeltas) {
        options.onDelta(chunk)
      }
    }

    return {
      content: fullText.length > 0 ? fullText : null,
      calls: [],
      ...(this._firstChunkMs !== undefined ? { firstChunkMs: this._firstChunkMs } : {}),
    }
  }
}
