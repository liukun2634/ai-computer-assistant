import OpenAI from 'openai'
import type { Response as OpenAIResponse, ResponseOutputItem } from 'openai/resources/responses/responses'
import { TaskError } from './contracts.ts'
import type { TokenUsage } from './contracts.ts'
import {
  MAX_TOOL_CALL_ARGUMENTS_BYTES,
  parseApiMode,
  parseStreamFlag,
  toChatMessages,
  toChatTools,
  ToolCallStreamAssembler,
  toResponsesRequest,
  toResponsesTools,
} from './protocol.ts'
import type { ApiMode, ConversationMessage, Message, ToolCall, ToolDefinition } from './protocol.ts'
import { validateNamespacedMcpToolName } from './mcp-client.ts'
import { modelTools } from './tools.ts'
import { normalizeTokenUsage } from './trace.ts'

export type { ApiMode, ConversationMessage, Message, ToolCall, ToolDefinition }

export type ModelNextOptions = {
  onDelta?: (chunk: string) => void
}

export type ModelTurn = {
  content: string | null
  calls: ToolCall[]
  finishReason?: 'stop' | 'tool_calls'
  usage?: TokenUsage
  apiMode?: ApiMode
  streamed?: boolean
  firstChunkMs?: number
}

export type ModelClient = {
  next(messages: Message[], signal: AbortSignal, options?: ModelNextOptions): Promise<ModelTurn>
}

export type ModelConfig = {
  model?: string
  baseURL?: string
  apiKey?: string
  apiMode?: string
  stream?: boolean | string
}

export function modelEndpoint(config: ModelConfig): URL {
  let endpoint: URL
  try {
    endpoint = new URL(config.baseURL || 'https://api.openai.com/v1')
  } catch {
    throw new TaskError('模型地址格式无效。', 'config_error')
  }
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(endpoint.hostname)
  if (endpoint.protocol !== 'https:' && !(local && endpoint.protocol === 'http:')) {
    throw new TaskError('模型地址必须使用 HTTPS，或本机 HTTP 地址。', 'config_error')
  }
  if (endpoint.username || endpoint.password || endpoint.search || endpoint.hash) {
    throw new TaskError('模型地址不能包含凭据、查询参数或片段。', 'config_error')
  }
  return endpoint
}

function inspectResponsesOutputItems(items: readonly ResponseOutputItem[]): { textParts: string[]; calls: ToolCall[] } {
  const textParts: string[] = []
  const calls: ToolCall[] = []
  const seenCallIds = new Set<string>()

  for (const item of items) {
    if (item.type === 'message') {
      for (const part of item.content || []) {
        if (part.type === 'refusal') {
          throw new TaskError('模型拒绝了本次请求。', 'model_refusal')
        }
        if (part.type === 'output_text') {
          textParts.push(part.text)
        }
      }
      continue
    }
    if (item.type === 'function_call') {
      const id = typeof item.call_id === 'string' ? item.call_id : ''
      const name = typeof item.name === 'string' ? item.name : ''
      const args = typeof item.arguments === 'string' ? item.arguments : ''
      if (!id.trim()) throw new TaskError('工具调用缺少标识。', 'invalid_tool_call')
      if (!name.trim()) throw new TaskError('工具调用缺少名称。', 'invalid_tool_call')
      if (seenCallIds.has(id)) throw new TaskError('工具调用包含重复标识。', 'invalid_tool_call')
      if (Buffer.byteLength(args, 'utf8') > MAX_TOOL_CALL_ARGUMENTS_BYTES) {
        throw new TaskError('工具调用参数超过 64 KiB 限制。', 'invalid_tool_call')
      }
      seenCallIds.add(id)
      calls.push({
        id,
        type: 'function',
        function: { name, arguments: args },
      })
      continue
    }
    if (item.type === 'reasoning') {
      continue
    }
    throw new TaskError('本版不支持这种工具类型。', 'invalid_tool_call')
  }

  return { textParts, calls }
}

async function runChatNonStreaming(
  client: OpenAI,
  model: string,
  messages: readonly Message[],
  tools: readonly ToolDefinition[],
  signal: AbortSignal,
): Promise<ModelTurn> {
  const response = await client.chat.completions.create({
    model,
    messages: toChatMessages(messages),
    tools: toChatTools(tools),
    parallel_tool_calls: false,
    max_completion_tokens: 1024,
  }, { signal })
  const choice = response.choices[0]
  if (choice?.message.refusal) throw new TaskError('模型拒绝了本次请求。', 'model_refusal')
  if (!choice || !['stop', 'tool_calls'].includes(choice.finish_reason)) {
    throw new TaskError('模型响应未完整结束。', 'model_error')
  }
  const calls: ToolCall[] = []
  for (const call of choice.message.tool_calls || []) {
    if (call.type !== 'function') throw new TaskError('本版不支持这种工具类型。', 'invalid_tool_call')
    calls.push({
      id: call.id,
      type: 'function',
      function: {
        name: call.function.name,
        arguments: call.function.arguments,
      },
    })
  }
  const finishReason = choice.finish_reason as 'stop' | 'tool_calls'
  const usage = normalizeTokenUsage(response.usage)
  return {
    content: choice.message.content,
    calls,
    finishReason,
    usage,
    apiMode: 'chat',
    streamed: false,
  }
}

export type ChatStreamTurnInput = {
  assembler: ToolCallStreamAssembler
  finishReason?: string | null | undefined
  usage?: unknown
  options?: ModelNextOptions | undefined
}

export function finalizeChatStreamTurn(input: ChatStreamTurnInput): ModelTurn {
  const { assembler, finishReason, options } = input
  if (finishReason === undefined || finishReason === null) {
    throw new TaskError('模型流式响应意外中断，未收到结束标记。', 'model_error')
  }
  if (finishReason !== 'stop' && finishReason !== 'tool_calls') {
    throw new TaskError('模型响应未完整结束。', 'model_error')
  }
  const usage = normalizeTokenUsage(input.usage)
  const assembled = assembler.finalize({
    onDelta: options?.onDelta,
    expectedFinishReason: finishReason,
  })
  return {
    content: assembled.content,
    calls: assembled.calls,
    finishReason,
    usage,
    apiMode: 'chat',
    streamed: true,
    ...(assembled.firstChunkMs !== undefined ? { firstChunkMs: assembled.firstChunkMs } : {}),
  }
}

export type CompletedResponsesSnapshot = {
  status?: string | null | undefined
  output?: readonly ResponseOutputItem[] | null | undefined
  usage?: unknown
}

export type ResponsesStreamTurnInput = {
  assembler: ToolCallStreamAssembler
  completedResponse?: CompletedResponsesSnapshot | undefined
  sawTextDelta: boolean
  options?: ModelNextOptions | undefined
}

export function finalizeResponsesStreamTurn(input: ResponsesStreamTurnInput): ModelTurn {
  const { assembler, completedResponse, sawTextDelta, options } = input
  if (!completedResponse) {
    throw new TaskError('模型流式响应意外中断，未收到完成事件。', 'model_error')
  }
  if (completedResponse.status !== 'completed') {
    throw new TaskError('模型响应未完整结束。', 'model_error')
  }
  const completedOutput = inspectResponsesOutputItems(completedResponse.output || [])
  if (!assembler.hasToolCalls() && completedOutput.calls.length > 0) {
    completedOutput.calls.forEach((call, index) => {
      assembler.completeResponsesToolCall(index, {
        call_id: call.id,
        name: call.function.name,
        arguments: call.function.arguments,
      })
    })
  }
  if (!sawTextDelta && !assembler.hasBufferedText() && completedOutput.textParts.length > 0) {
    for (const text of completedOutput.textParts) {
      assembler.addTextDelta(text)
    }
  }
  const usage = normalizeTokenUsage(completedResponse.usage)
  const assembled = assembler.finalize(options)
  const finishReason: 'stop' | 'tool_calls' = assembled.calls.length > 0 ? 'tool_calls' : 'stop'
  return {
    content: assembled.content,
    calls: assembled.calls,
    finishReason,
    usage,
    apiMode: 'responses',
    streamed: true,
    ...(assembled.firstChunkMs !== undefined ? { firstChunkMs: assembled.firstChunkMs } : {}),
  }
}

async function runChatStreaming(
  client: OpenAI,
  model: string,
  messages: readonly Message[],
  tools: readonly ToolDefinition[],
  signal: AbortSignal,
  options?: ModelNextOptions,
): Promise<ModelTurn> {
  const assembler = new ToolCallStreamAssembler()
  let finishReason: 'stop' | 'tool_calls' | undefined
  let usage: TokenUsage = { status: 'unavailable' }

  try {
    const stream = await client.chat.completions.create({
      model,
      messages: toChatMessages(messages),
      tools: toChatTools(tools),
      parallel_tool_calls: false,
      max_completion_tokens: 1024,
      stream: true,
      stream_options: { include_usage: true },
    }, { signal })

    for await (const chunk of stream) {
      signal.throwIfAborted()
      assembler.recordChunk()
      if (chunk.usage !== undefined && chunk.usage !== null) {
        usage = normalizeTokenUsage(chunk.usage)
      }
      const choice = chunk.choices?.[0]
      if (!choice) continue
      if (choice.delta?.refusal) {
        throw new TaskError('模型拒绝了本次请求。', 'model_refusal')
      }
      if (typeof choice.delta?.content === 'string' && choice.delta.content.length > 0) {
        assembler.addTextDelta(choice.delta.content)
      }
      if (Array.isArray(choice.delta?.tool_calls)) {
        for (const deltaCall of choice.delta.tool_calls) {
          assembler.addChatToolCallDelta(deltaCall)
        }
      }
      if (choice.finish_reason !== null && choice.finish_reason !== undefined) {
        if (choice.finish_reason === 'stop' || choice.finish_reason === 'tool_calls') {
          finishReason = choice.finish_reason
        } else {
          throw new TaskError('模型响应未完整结束。', 'model_error')
        }
      }
    }
  } catch (error) {
    if (signal.aborted) signal.throwIfAborted()
    if (error instanceof TaskError) throw error
    throw new TaskError('模型流式响应异常或已中断。', 'model_error')
  }

  signal.throwIfAborted()
  return finalizeChatStreamTurn({
    assembler,
    finishReason,
    usage,
    options,
  })
}

async function runResponsesNonStreaming(
  client: OpenAI,
  model: string,
  messages: readonly Message[],
  tools: readonly ToolDefinition[],
  signal: AbortSignal,
): Promise<ModelTurn> {
  const req = toResponsesRequest(messages)
  const response = await client.responses.create({
    model,
    ...(req.instructions !== undefined ? { instructions: req.instructions } : {}),
    input: req.input,
    tools: toResponsesTools(tools),
    parallel_tool_calls: false,
    max_output_tokens: 1024,
  }, { signal })

  if (response.status !== 'completed') {
    throw new TaskError('模型响应未完整结束。', 'model_error')
  }
  const { textParts, calls } = inspectResponsesOutputItems(response.output || [])
  const content = textParts.length > 0 ? textParts.join('') : null
  const finishReason: 'stop' | 'tool_calls' = calls.length > 0 ? 'tool_calls' : 'stop'
  const usage = normalizeTokenUsage(response.usage)
  return {
    content,
    calls,
    finishReason,
    usage,
    apiMode: 'responses',
    streamed: false,
  }
}

async function runResponsesStreaming(
  client: OpenAI,
  model: string,
  messages: readonly Message[],
  tools: readonly ToolDefinition[],
  signal: AbortSignal,
  options?: ModelNextOptions,
): Promise<ModelTurn> {
  const req = toResponsesRequest(messages)
  const assembler = new ToolCallStreamAssembler()
  let completedResponse: OpenAIResponse | undefined
  let sawTextDelta = false

  try {
    const stream = await client.responses.create({
      model,
      ...(req.instructions !== undefined ? { instructions: req.instructions } : {}),
      input: req.input,
      tools: toResponsesTools(tools),
      parallel_tool_calls: false,
      max_output_tokens: 1024,
      stream: true,
    }, { signal })

    for await (const event of stream) {
      signal.throwIfAborted()
      assembler.recordChunk()
      switch (event.type) {
        case 'response.output_text.delta':
          sawTextDelta = true
          assembler.addTextDelta(event.delta)
          break
        case 'response.refusal.delta':
        case 'response.refusal.done':
          throw new TaskError('模型拒绝了本次请求。', 'model_refusal')
        case 'response.output_item.added':
          if (event.item.type === 'function_call') {
            assembler.addResponsesToolCallAdded(event.output_index, event.item)
          } else if (event.item.type === 'message') {
            for (const part of event.item.content || []) {
              if (part.type === 'refusal') throw new TaskError('模型拒绝了本次请求。', 'model_refusal')
            }
          } else if (event.item.type !== 'reasoning') {
            throw new TaskError('本版不支持这种工具类型。', 'invalid_tool_call')
          }
          break
        case 'response.function_call_arguments.delta':
          assembler.addResponsesArgumentsDelta(event.output_index, event.item_id, event.delta)
          break
        case 'response.output_item.done':
          if (event.item.type === 'function_call') {
            assembler.completeResponsesToolCall(event.output_index, event.item)
          } else if (event.item.type === 'message') {
            for (const part of event.item.content || []) {
              if (part.type === 'refusal') throw new TaskError('模型拒绝了本次请求。', 'model_refusal')
              if (part.type === 'output_text' && !sawTextDelta) {
                assembler.addTextDelta(part.text)
              }
            }
          } else if (event.item.type !== 'reasoning') {
            throw new TaskError('本版不支持这种工具类型。', 'invalid_tool_call')
          }
          break
        case 'response.completed':
          if (event.response.status !== 'completed') {
            throw new TaskError('模型响应未完整结束。', 'model_error')
          }
          completedResponse = event.response
          break
        case 'response.failed':
        case 'response.incomplete':
        case 'error':
          throw new TaskError('模型响应未完整结束。', 'model_error')
        default:
          break
      }
    }
  } catch (error) {
    if (signal.aborted) signal.throwIfAborted()
    if (error instanceof TaskError) throw error
    throw new TaskError('模型流式响应异常或已中断。', 'model_error')
  }

  signal.throwIfAborted()
  return finalizeResponsesStreamTurn({
    assembler,
    completedResponse,
    sawTextDelta,
    options,
  })
}

export function createModel(
  config: ModelConfig,
  fileSearch = false,
  extraTools: readonly ToolDefinition[] = [],
): ModelClient {
  if (!config.model?.trim()) throw new TaskError('尚未配置运行模型。可以先使用“状态采集”检查只读工具。', 'config_error')
  const apiMode = parseApiMode(config.apiMode)
  const stream = parseStreamFlag(config.stream)
  const endpoint = modelEndpoint(config)
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(endpoint.hostname)
  if (!local && !config.apiKey) throw new TaskError('尚未配置模型服务凭据。', 'config_error')
  const model = config.model.trim()
  const tools: ToolDefinition[] = [...modelTools(fileSearch)]
  const seenToolNames = new Set(tools.map(tool => tool.name))
  for (const extra of extraTools) {
    validateNamespacedMcpToolName(extra.name)
    if (seenToolNames.has(extra.name)) {
      throw new TaskError(`存在重复的工具名称：${extra.name}。`, 'config_error')
    }
    if (
      !extra.parameters
      || typeof extra.parameters !== 'object'
      || Array.isArray(extra.parameters)
      || extra.parameters.type !== 'object'
    ) {
      throw new TaskError(`外部 MCP 工具 ${extra.name} 参数 schema 无效。`, 'config_error')
    }
    seenToolNames.add(extra.name)
    tools.push({
      name: extra.name,
      description: extra.description,
      parameters: structuredClone(extra.parameters),
    })
  }
  const client = new OpenAI({
    apiKey: config.apiKey || 'local-model',
    baseURL: endpoint.href,
    timeout: 15_000,
    maxRetries: 0,
    fetch: (input, init) => fetch(input, { ...init, redirect: 'error' }),
  })
  return {
    async next(messages, signal, options) {
      if (apiMode === 'responses') {
        return stream
          ? runResponsesStreaming(client, model, messages, tools, signal, options)
          : runResponsesNonStreaming(client, model, messages, tools, signal)
      }
      return stream
        ? runChatStreaming(client, model, messages, tools, signal, options)
        : runChatNonStreaming(client, model, messages, tools, signal)
    },
  }
}

export function createChatModel(
  config: ModelConfig,
  fileSearch = false,
  extraTools: readonly ToolDefinition[] = [],
): ModelClient {
  return createModel(config, fileSearch, extraTools)
}