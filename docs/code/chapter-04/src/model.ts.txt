import OpenAI from 'openai'
import type { ChatCompletionMessageParam } from 'openai/resources/chat/completions'
import { TaskError } from './contracts.ts'
import type { TokenUsage } from './contracts.ts'
import { modelTools } from './tools.ts'
import { normalizeTokenUsage } from './trace.ts'

export type Message = ChatCompletionMessageParam
export type ToolCall = { id: string; type: 'function'; function: { name: string; arguments: string } }
export type ModelTurn = {
  content: string | null
  calls: ToolCall[]
  finishReason?: 'stop' | 'tool_calls'
  usage?: TokenUsage
}
export type ModelClient = { next(messages: Message[], signal: AbortSignal): Promise<ModelTurn> }
export type ModelConfig = { model?: string; baseURL?: string; apiKey?: string }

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

export function createChatModel(config: ModelConfig, fileSearch = false): ModelClient {
  if (!config.model?.trim()) throw new TaskError('尚未配置运行模型。可以先使用“状态采集”检查只读工具。', 'config_error')
  const endpoint = modelEndpoint(config)
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(endpoint.hostname)
  if (!local && !config.apiKey) throw new TaskError('尚未配置模型服务凭据。', 'config_error')
  const client = new OpenAI({
    apiKey: config.apiKey || 'local-model',
    baseURL: endpoint.href,
    timeout: 15_000,
    maxRetries: 0,
    fetch: (input, init) => fetch(input, { ...init, redirect: 'error' }),
  })
  return {
    async next(messages, signal) {
      const response = await client.chat.completions.create({
        model: config.model!,
        messages,
        tools: modelTools(fileSearch),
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
        calls.push(call)
      }
      const finishReason = choice.finish_reason as 'stop' | 'tool_calls'
      const usage = normalizeTokenUsage(response.usage)
      return { content: choice.message.content, calls, finishReason, usage }
    },
  }
}