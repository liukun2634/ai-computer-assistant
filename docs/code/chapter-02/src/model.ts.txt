import OpenAI from 'openai'
import type { ChatCompletionMessageParam } from 'openai/resources/chat/completions'
import { TaskError } from './contracts.ts'
import { modelTools } from './tools.ts'

export type Message = ChatCompletionMessageParam
export type ToolCall = { id: string; type: 'function'; function: { name: string; arguments: string } }
export type ModelTurn = { content: string | null; calls: ToolCall[] }
export type ModelClient = { next(messages: Message[], signal: AbortSignal): Promise<ModelTurn> }
export type ModelConfig = { model?: string; baseURL?: string; apiKey?: string }

export function modelEndpoint(config: ModelConfig): URL {
  const endpoint = new URL(config.baseURL || 'https://api.openai.com/v1')
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(endpoint.hostname)
  if (endpoint.protocol !== 'https:' && !(local && endpoint.protocol === 'http:')) {
    throw new TaskError('模型地址必须使用 HTTPS，或本机 HTTP 地址。')
  }
  if (endpoint.username || endpoint.password || endpoint.search || endpoint.hash) throw new TaskError('模型地址不能包含凭据、查询参数或片段。')
  return endpoint
}

export function createChatModel(config: ModelConfig, fileSearch = false): ModelClient {
  if (!config.model?.trim()) throw new TaskError('尚未配置运行模型。可以先使用“状态采集”检查只读工具。')
  const endpoint = modelEndpoint(config)
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(endpoint.hostname)
  if (!local && !config.apiKey) throw new TaskError('尚未配置模型服务凭据。')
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
      if (!choice || !['stop', 'tool_calls'].includes(choice.finish_reason)) {
        throw new TaskError('模型响应未完整结束。')
      }
      if (choice.message.refusal) throw new TaskError('模型拒绝了本次请求。')
      const calls: ToolCall[] = []
      for (const call of choice.message.tool_calls || []) {
        if (call.type !== 'function') throw new TaskError('本版不支持这种工具类型。')
        calls.push(call)
      }
      return { content: choice.message.content, calls }
    },
  }
}