import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import { test } from 'node:test'
import { runAgent } from '../src/agent.ts'
import type { FileTask } from '../src/agent.ts'
import { TaskCancelled, TaskError } from '../src/contracts.ts'
import type { SystemStatus, TaskEvent } from '../src/contracts.ts'
import type { FileExcerpt } from '../src/file-excerpt.ts'
import type { SearchResult } from '../src/file-search.ts'
import { createModel } from '../src/model.ts'
import {
  MAX_TOOL_CALL_ARGUMENTS_BYTES,
  parseApiMode,
  parseStreamFlag,
  toChatMessages,
  toChatTools,
  ToolCallStreamAssembler,
  toResponsesRequest,
  toResponsesTools,
} from '../src/protocol.ts'
import type { ApiMode, ConversationMessage } from '../src/protocol.ts'
import { modelTools } from '../src/tools.ts'
import { TraceRecorder } from '../src/trace.ts'

const SNAPSHOT: SystemStatus = {
  sampledAt: '2026-01-01T00:00:00.000Z',
  cpuWindowMs: 500,
  cpuUsagePercent: 22.5,
  logicalCores: 8,
  memoryTotalBytes: 16 * 1024 ** 3,
  memoryFreeBytes: 9 * 1024 ** 3,
}

const SAMPLE_SEARCH: SearchResult = {
  paths: ['notes/report.txt'],
  scannedEntries: 5,
  partial: false,
  reasons: [],
  ioErrors: 0,
}

const SAMPLE_EXCERPT: FileExcerpt = {
  path: 'notes/report.txt',
  startLine: 1,
  endLine: 2,
  totalLines: 2,
  truncated: false,
  reasons: [],
  byteLength: Buffer.byteLength('第一行：合成报告\n第二行：只读验证通过', 'utf8'),
  content: '第一行：合成报告\n第二行：只读验证通过',
}

async function readJsonBody(request: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []
  for await (const chunk of request) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk)
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>
}

async function withMockServer<T>(
  handler: (request: IncomingMessage, response: ServerResponse, body: Record<string, unknown>) => Promise<void> | void,
  run: (baseURL: string) => Promise<T>,
): Promise<T> {
  const server: Server = createServer(async (request, response) => {
    try {
      const body = await readJsonBody(request)
      await handler(request, response, body)
    } catch (error) {
      if (!response.headersSent) {
        response.writeHead(500, { 'Content-Type': 'application/json' })
        response.end(JSON.stringify({ error: { message: error instanceof Error ? error.message : 'server error' } }))
      } else {
        response.end()
      }
    }
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  const baseURL = `http://127.0.0.1:${address.port}/v1`
  try {
    return await run(baseURL)
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()))
  }
}

function writeSse(response: ServerResponse, payload: unknown, eventName?: string): void {
  if (eventName) {
    response.write(`event: ${eventName}\n`)
  }
  response.write(`data: ${typeof payload === 'string' ? payload : JSON.stringify(payload)}\n\n`)
}

test('parseApiMode and parseStreamFlag accept valid values and fast-fail on invalid config without fallback', () => {
  assert.equal(parseApiMode(undefined), 'chat')
  assert.equal(parseApiMode(''), 'chat')
  assert.equal(parseApiMode('   '), 'chat')
  assert.equal(parseApiMode('chat'), 'chat')
  assert.equal(parseApiMode('responses'), 'responses')
  assert.equal(parseApiMode('  RESPONSES  '), 'responses')

  for (const invalid of ['completions', 'legacy', 'auto', 'stream', 'chat-v2']) {
    assert.throws(
      () => parseApiMode(invalid),
      error => error instanceof TaskError && error.stopReason === 'config_error',
    )
  }

  assert.equal(parseStreamFlag(undefined), false)
  assert.equal(parseStreamFlag(''), false)
  assert.equal(parseStreamFlag('false'), false)
  assert.equal(parseStreamFlag('FALSE'), false)
  assert.equal(parseStreamFlag('0'), false)
  assert.equal(parseStreamFlag(false), false)
  assert.equal(parseStreamFlag('true'), true)
  assert.equal(parseStreamFlag('TRUE'), true)
  assert.equal(parseStreamFlag('1'), true)
  assert.equal(parseStreamFlag(true), true)

  for (const invalid of ['yes', 'no', 'on', 'off', '2', 'maybe']) {
    assert.throws(
      () => parseStreamFlag(invalid),
      error => error instanceof TaskError && error.stopReason === 'config_error',
    )
  }

  // createModel fails fast on invalid apiMode or stream before any network request.
  assert.throws(
    () => createModel({ model: 'local-fixture', baseURL: 'http://127.0.0.1:9999/v1', apiMode: 'bad-mode' }),
    error => error instanceof TaskError && error.stopReason === 'config_error',
  )
  assert.throws(
    () => createModel({ model: 'local-fixture', baseURL: 'http://127.0.0.1:9999/v1', stream: 'yes' }),
    error => error instanceof TaskError && error.stopReason === 'config_error',
  )
})

test('toChatMessages, toResponsesRequest and tool mappers convert protocol-agnostic messages cleanly and reject unknown roles', () => {
  const tools = modelTools(true)
  const chatTools = toChatTools(tools)
  const responsesTools = toResponsesTools(tools)
  assert.deepEqual(chatTools.map(t => t.type === 'function' && t.function.name), ['get_system_status', 'search_files', 'read_file_excerpt', 'search_file_content'])
  assert.deepEqual(responsesTools.map(t => t.name), ['get_system_status', 'search_files', 'read_file_excerpt', 'search_file_content'])
  assert.equal(responsesTools.every(t => t.type === 'function' && t.strict === true), true)

  const conversation: ConversationMessage[] = [
    { role: 'system', content: '系统规则一' },
    { role: 'user', content: '查找并读取 report.txt' },
    {
      role: 'assistant',
      content: null,
      tool_calls: [{ id: 'call-1', type: 'function', function: { name: 'search_files', arguments: '{"query":"report"}' } }],
    },
    { role: 'tool', tool_call_id: 'call-1', content: JSON.stringify(SAMPLE_SEARCH) },
    {
      role: 'assistant',
      content: '准备读取正文。',
      tool_calls: [{ id: 'call-2', type: 'function', function: { name: 'read_file_excerpt', arguments: '{"path":"notes/report.txt","startLine":1,"lineCount":2}' } }],
    },
    { role: 'tool', tool_call_id: 'call-2', content: JSON.stringify(SAMPLE_EXCERPT) },
    { role: 'assistant', content: '已完成只读摘录。' },
  ]

  const chatMessages = toChatMessages(conversation)
  assert.deepEqual(chatMessages.map(m => m.role), ['system', 'user', 'assistant', 'tool', 'assistant', 'tool', 'assistant'])
  assert.equal(chatMessages[3]?.role === 'tool' && chatMessages[3].tool_call_id, 'call-1')

  const responsesReq = toResponsesRequest(conversation)
  assert.equal(responsesReq.instructions, '系统规则一')
  assert.deepEqual(
    responsesReq.input.map(item => ('role' in item ? `${item.type}:${item.role}` : item.type)),
    ['message:user', 'function_call', 'function_call_output', 'message:assistant', 'function_call', 'function_call_output', 'message:assistant'],
  )
  const fc1 = responsesReq.input[1]!
  const fco1 = responsesReq.input[2]!
  assert.equal(fc1.type, 'function_call')
  assert.equal(fco1.type, 'function_call_output')
  if (fc1.type === 'function_call' && fco1.type === 'function_call_output') {
    assert.equal(fc1.call_id, 'call-1')
    assert.equal(fc1.name, 'search_files')
    assert.equal(fc1.arguments, '{"query":"report"}')
    assert.equal(fco1.call_id, 'call-1')
    assert.deepEqual(JSON.parse(fco1.output as string), SAMPLE_SEARCH)
  }

  // Without system message, instructions is omitted.
  const noSystem = toResponsesRequest([{ role: 'user', content: '你好' }])
  assert.equal('instructions' in noSystem, false)
  assert.equal(noSystem.input.length, 1)

  // Unrecognized roles are rejected in both mappers.
  const badRole = [{ role: 'developer', content: 'unknown' }] as unknown as ConversationMessage[]
  assert.throws(() => toChatMessages(badRole), error => error instanceof TaskError && error.stopReason === 'config_error')
  assert.throws(() => toResponsesRequest(badRole), error => error instanceof TaskError && error.stopReason === 'config_error')
})

test('ToolCallStreamAssembler assembles Chat/Responses chunks, enforces malformed defenses, and buffers text safely', () => {
  // 1. Chat SSE chunk assembly with multi-byte UTF-8 arguments and discarded preamble text
  let now = 100
  const chatAssembler = new ToolCallStreamAssembler({ now: () => now })
  now += 15
  chatAssembler.addTextDelta('我先帮你查一下')
  now += 10
  chatAssembler.addChatToolCallDelta({ index: 0, id: 'call-chat-1', type: 'function', function: { name: 'search_files', arguments: '{"que' } })
  chatAssembler.addChatToolCallDelta({ index: 0, function: { arguments: 'ry":"报告"}' } })
  const leakedDeltas: string[] = []
  const chatResult = chatAssembler.finalize({ onDelta: chunk => leakedDeltas.push(chunk) })
  assert.equal(chatResult.firstChunkMs, 15)
  assert.equal(chatResult.content, null)
  assert.deepEqual(leakedDeltas, [])
  assert.deepEqual(chatResult.calls, [
    { id: 'call-chat-1', type: 'function', function: { name: 'search_files', arguments: '{"query":"报告"}' } },
  ])

  // 2. Responses SSE chunk assembly
  let respNow = 0
  const respAssembler = new ToolCallStreamAssembler({ now: () => respNow })
  respNow += 22
  respAssembler.addResponsesToolCallAdded(0, { id: 'fc_1', call_id: 'call-resp-1', name: 'read_file_excerpt', arguments: '' })
  respAssembler.addResponsesArgumentsDelta(0, 'fc_1', '{"path":"notes/')
  respAssembler.addResponsesArgumentsDelta(0, 'fc_1', 'report.txt","startLine":1,"lineCount":2}')
  respAssembler.completeResponsesToolCall(0, {
    id: 'fc_1',
    call_id: 'call-resp-1',
    name: 'read_file_excerpt',
    arguments: '{"path":"notes/report.txt","startLine":1,"lineCount":2}',
  })
  const respResult = respAssembler.finalize()
  assert.equal(respResult.firstChunkMs, 22)
  assert.deepEqual(respResult.calls, [
    { id: 'call-resp-1', type: 'function', function: { name: 'read_file_excerpt', arguments: '{"path":"notes/report.txt","startLine":1,"lineCount":2}' } },
  ])

  // 3. Text-only finalization releases buffered deltas in order
  let textNow = 50
  const textAssembler = new ToolCallStreamAssembler({ now: () => textNow })
  textNow += 12
  textAssembler.addTextDelta('第一段')
  textNow += 8
  textAssembler.addTextDelta('第二段')
  const emitted: string[] = []
  const textResult = textAssembler.finalize({ onDelta: chunk => emitted.push(chunk) })
  assert.equal(textResult.firstChunkMs, 12)
  assert.equal(textResult.content, '第一段第二段')
  assert.deepEqual(emitted, ['第一段', '第二段'])

  // 4. Conflicting ID
  const conflictId = new ToolCallStreamAssembler()
  conflictId.addChatToolCallDelta({ index: 0, id: 'call-a', function: { name: 'search_files' } })
  assert.throws(
    () => conflictId.addChatToolCallDelta({ index: 0, id: 'call-b' }),
    error => error instanceof TaskError && error.stopReason === 'invalid_tool_call',
  )

  // 5. Conflicting name
  const conflictName = new ToolCallStreamAssembler()
  conflictName.addChatToolCallDelta({ index: 0, id: 'call-a', function: { name: 'search_files' } })
  assert.throws(
    () => conflictName.addChatToolCallDelta({ index: 0, function: { name: 'read_file_excerpt' } }),
    error => error instanceof TaskError && error.stopReason === 'invalid_tool_call',
  )

  // 6. Duplicate call.id across indices
  const dupId = new ToolCallStreamAssembler()
  dupId.addChatToolCallDelta({ index: 0, id: 'dup-id', function: { name: 'search_files', arguments: '{}' } })
  assert.throws(
    () => dupId.addChatToolCallDelta({ index: 1, id: 'dup-id', function: { name: 'search_files', arguments: '{}' } }),
    error => error instanceof TaskError && error.stopReason === 'invalid_tool_call',
  )

  // 7. Missing id or missing name rejected at finalize
  const missingId = new ToolCallStreamAssembler()
  missingId.addChatToolCallDelta({ index: 0, function: { name: 'search_files', arguments: '{"query":"a"}' } })
  assert.throws(
    () => missingId.finalize(),
    error => error instanceof TaskError && error.stopReason === 'invalid_tool_call',
  )
  const missingName = new ToolCallStreamAssembler()
  missingName.addChatToolCallDelta({ index: 0, id: 'only-id', function: { arguments: '{"query":"a"}' } })
  assert.throws(
    () => missingName.finalize(),
    error => error instanceof TaskError && error.stopReason === 'invalid_tool_call',
  )

  // 8. Arguments exceeding 64 KiB rejected
  const oversized = new ToolCallStreamAssembler()
  oversized.addChatToolCallDelta({ index: 0, id: 'big-1', function: { name: 'search_files', arguments: 'a'.repeat(MAX_TOOL_CALL_ARGUMENTS_BYTES) } })
  assert.throws(
    () => oversized.addChatToolCallDelta({ index: 0, function: { arguments: 'x' } }),
    error => error instanceof TaskError && error.stopReason === 'invalid_tool_call',
  )
})

test('ToolCallStreamAssembler rejects UTF-8 multi-byte overflow and Responses item/argument mismatches', () => {
  const oversizedUtf8 = new ToolCallStreamAssembler()
  assert.throws(
    () => oversizedUtf8.addChatToolCallDelta({ index: 0, id: 'big-utf8', function: { name: 'search_files', arguments: '中'.repeat(21_846) } }),
    error => error instanceof TaskError && error.stopReason === 'invalid_tool_call',
  )

  const itemConflict = new ToolCallStreamAssembler()
  itemConflict.addResponsesToolCallAdded(0, { id: 'fc_1', call_id: 'call-1', name: 'search_files', arguments: '' })
  assert.throws(
    () => itemConflict.addResponsesArgumentsDelta(0, 'fc_other', '{"query":"r"}'),
    error => error instanceof TaskError && error.stopReason === 'invalid_tool_call',
  )

  const doneMismatch = new ToolCallStreamAssembler()
  doneMismatch.addResponsesToolCallAdded(0, { id: 'fc_1', call_id: 'call-1', name: 'search_files', arguments: '' })
  doneMismatch.addResponsesArgumentsDelta(0, 'fc_1', '{"query":"report"}')
  assert.throws(
    () => doneMismatch.completeResponsesToolCall(0, { id: 'fc_1', call_id: 'call-1', name: 'search_files', arguments: '{"query":"tampered"}' }),
    error => error instanceof TaskError && error.stopReason === 'invalid_tool_call',
  )
})

test('all 4 SDK combinations (chat/responses x non-stream/stream) reach exact parity on multi-step file excerpt and approval boundaries', async () => {
  const receivedRequests: Array<{ url: string; body: Record<string, unknown> }> = []
  let includeUsage = true

  await withMockServer(async (request, response, body) => {
    receivedRequests.push({ url: request.url ?? '', body })
    const isResponses = (request.url ?? '').endsWith('/responses')
    const isStream = body.stream === true

    const completedTools = isResponses
      ? (Array.isArray(body.input) ? body.input : []).filter(item => (item as { type?: string }).type === 'function_call_output').length
      : (Array.isArray(body.messages) ? body.messages : []).filter(m => (m as { role?: string }).role === 'tool').length

    const promptTokens = 100 + completedTools * 50
    const completionTokens = 20 + completedTools * 10
    const totalTokens = promptTokens + completionTokens

    if (!isResponses) {
      // Chat Completions API
      if (!isStream) {
        let message: Record<string, unknown>
        if (completedTools === 0) {
          message = { role: 'assistant', content: null, tool_calls: [{ id: 'call-step-1', type: 'function', function: { name: 'search_files', arguments: '{"query":"report"}' } }] }
        } else if (completedTools === 1) {
          message = { role: 'assistant', content: null, tool_calls: [{ id: 'call-step-2', type: 'function', function: { name: 'read_file_excerpt', arguments: '{"path":"notes/report.txt","startLine":1,"lineCount":2}' } }] }
        } else {
          message = { role: 'assistant', content: '已完成查找与摘录：只读验证通过。' }
        }
        response.writeHead(200, { 'Content-Type': 'application/json' })
        response.end(JSON.stringify({
          id: 'chat-cmpl-1',
          object: 'chat.completion',
          created: 0,
          model: 'local-fixture',
          choices: [{ index: 0, message, finish_reason: completedTools < 2 ? 'tool_calls' : 'stop' }],
          ...(includeUsage ? { usage: { prompt_tokens: promptTokens, completion_tokens: completionTokens, total_tokens: totalTokens } } : {}),
        }))
        return
      }

      // Chat Completions SSE streaming
      response.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' })
      if (completedTools === 0) {
        // Include preamble text in tool round to verify safe buffering discards it.
        writeSse(response, { id: 'c1', object: 'chat.completion.chunk', created: 0, model: 'local-fixture', choices: [{ index: 0, delta: { role: 'assistant', content: '先查一下文件名...' }, finish_reason: null }] })
        writeSse(response, { id: 'c1', object: 'chat.completion.chunk', created: 0, model: 'local-fixture', choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'call-step-1', type: 'function', function: { name: 'search_files', arguments: '{"que' } }] }, finish_reason: null }] })
        writeSse(response, { id: 'c1', object: 'chat.completion.chunk', created: 0, model: 'local-fixture', choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: 'ry":"report"}' } }] }, finish_reason: null }] })
        writeSse(response, { id: 'c1', object: 'chat.completion.chunk', created: 0, model: 'local-fixture', choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] })
      } else if (completedTools === 1) {
        writeSse(response, { id: 'c2', object: 'chat.completion.chunk', created: 0, model: 'local-fixture', choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'call-step-2', type: 'function', function: { name: 'read_file_excerpt', arguments: '{"path":"notes/report.txt",' } }] }, finish_reason: null }] })
        writeSse(response, { id: 'c2', object: 'chat.completion.chunk', created: 0, model: 'local-fixture', choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: '"startLine":1,"lineCount":2}' } }] }, finish_reason: null }] })
        writeSse(response, { id: 'c2', object: 'chat.completion.chunk', created: 0, model: 'local-fixture', choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] })
      } else {
        for (const piece of ['已完成', '查找与摘录：', '只读验证通过。']) {
          writeSse(response, { id: 'c3', object: 'chat.completion.chunk', created: 0, model: 'local-fixture', choices: [{ index: 0, delta: { content: piece }, finish_reason: null }] })
        }
        writeSse(response, { id: 'c3', object: 'chat.completion.chunk', created: 0, model: 'local-fixture', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })
      }
      if (includeUsage) {
        writeSse(response, { id: 'cu', object: 'chat.completion.chunk', created: 0, model: 'local-fixture', choices: [], usage: { prompt_tokens: promptTokens, completion_tokens: completionTokens, total_tokens: totalTokens } })
      }
      writeSse(response, '[DONE]')
      response.end()
      return
    }

    // Responses API
    const usage = includeUsage
      ? { input_tokens: promptTokens, output_tokens: completionTokens, total_tokens: totalTokens }
      : undefined

    if (!isStream) {
      const output = completedTools === 0
        ? [{ id: 'fc_1', type: 'function_call', call_id: 'call-step-1', name: 'search_files', arguments: '{"query":"report"}', status: 'completed' }]
        : completedTools === 1
          ? [{ id: 'fc_2', type: 'function_call', call_id: 'call-step-2', name: 'read_file_excerpt', arguments: '{"path":"notes/report.txt","startLine":1,"lineCount":2}', status: 'completed' }]
          : [{ id: 'msg_1', type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: '已完成查找与摘录：只读验证通过。', annotations: [] }] }]
      response.writeHead(200, { 'Content-Type': 'application/json' })
      response.end(JSON.stringify({
        id: 'resp_1',
        object: 'response',
        created_at: 0,
        status: 'completed',
        model: 'local-fixture',
        output,
        ...(usage ? { usage } : {}),
      }))
      return
    }

    // Responses API SSE streaming
    response.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' })
    writeSse(response, { type: 'response.created', sequence_number: 1, response: { id: 'resp_s', object: 'response', status: 'in_progress', output: [] } }, 'response.created')
    if (completedTools === 0) {
      // Preamble draft text during tool round MUST be buffered and discarded.
      writeSse(response, { type: 'response.output_text.delta', sequence_number: 2, item_id: 'msg_draft', output_index: 0, content_index: 0, delta: '正在准备查找...', logprobs: [] }, 'response.output_text.delta')
      writeSse(response, { type: 'response.output_item.added', sequence_number: 3, output_index: 1, item: { id: 'fc_1', type: 'function_call', call_id: 'call-step-1', name: 'search_files', arguments: '', status: 'in_progress' } }, 'response.output_item.added')
      writeSse(response, { type: 'response.function_call_arguments.delta', sequence_number: 4, item_id: 'fc_1', output_index: 1, delta: '{"query":' }, 'response.function_call_arguments.delta')
      writeSse(response, { type: 'response.function_call_arguments.delta', sequence_number: 5, item_id: 'fc_1', output_index: 1, delta: '"report"}' }, 'response.function_call_arguments.delta')
      const doneItem = { id: 'fc_1', type: 'function_call', call_id: 'call-step-1', name: 'search_files', arguments: '{"query":"report"}', status: 'completed' }
      writeSse(response, { type: 'response.output_item.done', sequence_number: 6, output_index: 1, item: doneItem }, 'response.output_item.done')
      writeSse(response, { type: 'response.completed', sequence_number: 7, response: { id: 'resp_s', object: 'response', status: 'completed', output: [doneItem], ...(usage ? { usage } : {}) } }, 'response.completed')
    } else if (completedTools === 1) {
      writeSse(response, { type: 'response.output_item.added', sequence_number: 2, output_index: 0, item: { id: 'fc_2', type: 'function_call', call_id: 'call-step-2', name: 'read_file_excerpt', arguments: '', status: 'in_progress' } }, 'response.output_item.added')
      writeSse(response, { type: 'response.function_call_arguments.delta', sequence_number: 3, item_id: 'fc_2', output_index: 0, delta: '{"path":"notes/report.txt","startLine":1,' }, 'response.function_call_arguments.delta')
      writeSse(response, { type: 'response.function_call_arguments.delta', sequence_number: 4, item_id: 'fc_2', output_index: 0, delta: '"lineCount":2}' }, 'response.function_call_arguments.delta')
      const doneItem = { id: 'fc_2', type: 'function_call', call_id: 'call-step-2', name: 'read_file_excerpt', arguments: '{"path":"notes/report.txt","startLine":1,"lineCount":2}', status: 'completed' }
      writeSse(response, { type: 'response.output_item.done', sequence_number: 5, output_index: 0, item: doneItem }, 'response.output_item.done')
      writeSse(response, { type: 'response.completed', sequence_number: 6, response: { id: 'resp_s', object: 'response', status: 'completed', output: [doneItem], ...(usage ? { usage } : {}) } }, 'response.completed')
    } else {
      const pieces = ['已完成', '查找与摘录：', '只读验证通过。']
      let seq = 2
      for (const piece of pieces) {
        writeSse(response, { type: 'response.output_text.delta', sequence_number: seq++, item_id: 'msg_final', output_index: 0, content_index: 0, delta: piece, logprobs: [] }, 'response.output_text.delta')
      }
      const doneMsg = { id: 'msg_final', type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: pieces.join(''), annotations: [] }] }
      writeSse(response, { type: 'response.output_item.done', sequence_number: seq++, output_index: 0, item: doneMsg }, 'response.output_item.done')
      writeSse(response, { type: 'response.completed', sequence_number: seq++, response: { id: 'resp_s', object: 'response', status: 'completed', output: [doneMsg], ...(usage ? { usage } : {}) } }, 'response.completed')
    }
    response.end()
  }, async baseURL => {
    const combinations: Array<{ apiMode: ApiMode; stream: boolean }> = [
      { apiMode: 'chat', stream: false },
      { apiMode: 'chat', stream: true },
      { apiMode: 'responses', stream: false },
      { apiMode: 'responses', stream: true },
    ]

    for (const combo of combinations) {
      const startIndex = receivedRequests.length
      const events: TaskEvent[] = []
      const approvals: string[] = []
      const executedTools: string[] = []
      const recorder = new TraceRecorder({ taskId: `parity-${combo.apiMode}-${combo.stream ? 'stream' : 'sync'}`, mode: 'model_files' })
      const model = createModel({ model: 'local-fixture', baseURL, apiKey: 'local-test', apiMode: combo.apiMode, stream: combo.stream }, true)
      const files: FileTask = {
        async search(query) {
          assert.equal(query, 'report')
          executedTools.push('search_files')
          return SAMPLE_SEARCH
        },
        async readExcerpt(args) {
          assert.deepEqual(args, { path: 'notes/report.txt', startLine: 1, lineCount: 2 })
          executedTools.push('read_file_excerpt')
          return SAMPLE_EXCERPT
        },
        async confirmOutput(output) {
          approvals.push(output.kind)
        },
      }
      const result = await runAgent(
        { taskId: `parity-${combo.apiMode}-${combo.stream ? 'stream' : 'sync'}`, text: '查找并读取 report.txt' },
        model,
        async () => SNAPSHOT,
        new AbortController().signal,
        event => events.push(event),
        files,
        recorder,
      )
      const trace = recorder.finish(result.state, result.stopReason ?? 'completed')

      assert.equal(result.state, 'completed')
      assert.equal(result.stopReason, 'completed')
      assert.equal(result.text, '已完成查找与摘录：只读验证通过。')
      assert.deepEqual(executedTools, ['search_files', 'read_file_excerpt'])
      assert.deepEqual(approvals, ['search', 'excerpt'])
      assert.equal(receivedRequests.length - startIndex, 3)
      assert.equal(
        receivedRequests.slice(startIndex).every(r => r.url.endsWith(combo.apiMode === 'responses' ? '/responses' : '/chat/completions')),
        true,
      )
      assert.deepEqual(trace.protocol, { apiMode: combo.apiMode, streamed: combo.stream })
      assert.deepEqual(trace.usage, { status: 'available', promptTokens: 450, completionTokens: 90, totalTokens: 540 })

      const modelSpans = trace.spans.filter(s => s.kind === 'model')
      assert.equal(modelSpans.length, 3)
      if (combo.stream) {
        assert.equal(modelSpans.every(s => typeof s.meta?.firstChunkMs === 'number' && s.meta.firstChunkMs >= 0), true)
        const deltas = events.filter(e => e.stage === 'delta')
        assert.equal(deltas.length, 3)
        assert.equal(deltas.map(d => d.message).join(''), result.text)
        // Verify zero deltas occurred before the 3rd (final) model round
        const thirdModelIdx = events.findIndex(e => e.stage === 'model' && e.message.includes('第 3 轮'))
        const firstDeltaIdx = events.findIndex(e => e.stage === 'delta')
        assert.ok(thirdModelIdx >= 0 && firstDeltaIdx > thirdModelIdx)
      } else {
        assert.equal(modelSpans.every(s => s.meta?.firstChunkMs === undefined), true)
        assert.equal(events.filter(e => e.stage === 'delta').length, 0)
      }

      // Declining excerpt approval stops identically before round 3 across all 4 modes.
      const beforeDecline = receivedRequests.length
      const declineEvents: TaskEvent[] = []
      await assert.rejects(
        runAgent(
          { taskId: `decline-${combo.apiMode}-${combo.stream ? 'stream' : 'sync'}`, text: '查找并读取 report.txt' },
          model,
          async () => SNAPSHOT,
          new AbortController().signal,
          event => declineEvents.push(event),
          {
            async search() { return SAMPLE_SEARCH },
            async readExcerpt() { return SAMPLE_EXCERPT },
            async confirmOutput(output) {
              if (output.kind === 'excerpt') throw new TaskCancelled('已拒绝回传正文。', 'approval_declined')
            },
          },
        ),
        error => error instanceof TaskCancelled && error.stopReason === 'approval_declined',
      )
      assert.equal(receivedRequests.length - beforeDecline, 2)
      assert.equal(declineEvents.filter(e => e.stage === 'delta').length, 0)
    }

    // Responses API without usage reports unavailable cleanly
    includeUsage = false
    for (const stream of [false, true]) {
      const model = createModel({ model: 'local-fixture', baseURL, apiKey: 'local-test', apiMode: 'responses', stream }, false)
      const turn = await model.next(
        [
          { role: 'system', content: 'sys' },
          { role: 'user', content: 'hello' },
          { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'search_files', arguments: '{}' } }] },
          { role: 'tool', tool_call_id: 'c1', content: '{}' },
          { role: 'assistant', content: null, tool_calls: [{ id: 'c2', type: 'function', function: { name: 'read_file_excerpt', arguments: '{}' } }] },
          { role: 'tool', tool_call_id: 'c2', content: '{}' },
        ],
        new AbortController().signal,
      )
      assert.deepEqual(turn.usage, { status: 'unavailable' })
    }
  })
})

test('streaming fault handling: truncated SSE, invalid JSON recovery vs malformed stream, abort mid-stream, and refusal', async () => {
  let mode:
    | 'chat-truncated'
    | 'responses-truncated'
    | 'chat-invalid-json-then-fix'
    | 'chat-malformed-conflict'
    | 'chat-abort'
    | 'responses-abort'
    | 'chat-refusal'
    | 'responses-refusal'
    | 'responses-incomplete'
    | 'responses-nonstream-refusal' = 'chat-truncated'
  let streamStarted: (() => void) | undefined
  let streamClosed: ((info: { closedByAbort: boolean; elapsedMs: number }) => void) | undefined
  let invalidJsonStep = 0

  await withMockServer(async (_request, response) => {
    if (mode === 'chat-truncated') {
      response.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' })
      writeSse(response, { id: 'tr1', object: 'chat.completion.chunk', created: 0, model: 'local-fixture', choices: [{ index: 0, delta: { content: '半截内容' }, finish_reason: null }] })
      response.end() // Missing finish_reason and [DONE]
      return
    }
    if (mode === 'responses-truncated') {
      response.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' })
      writeSse(response, { type: 'response.created', sequence_number: 1, response: { id: 'r_tr', object: 'response', status: 'in_progress', output: [] } }, 'response.created')
      writeSse(response, { type: 'response.output_text.delta', sequence_number: 2, item_id: 'm1', output_index: 0, content_index: 0, delta: '半截回答', logprobs: [] }, 'response.output_text.delta')
      response.end() // Missing response.completed
      return
    }
    if (mode === 'chat-invalid-json-then-fix') {
      invalidJsonStep++
      response.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' })
      if (invalidJsonStep === 1) {
        // Syntactically valid SSE stream, but tool arguments are invalid JSON -> recoverable INVALID_JSON!
        writeSse(response, { id: 'j1', object: 'chat.completion.chunk', created: 0, model: 'local-fixture', choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'call-bad-json', type: 'function', function: { name: 'search_files', arguments: '{"query":' } }] }, finish_reason: null }] })
        writeSse(response, { id: 'j1', object: 'chat.completion.chunk', created: 0, model: 'local-fixture', choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] })
      } else if (invalidJsonStep === 2) {
        writeSse(response, { id: 'j2', object: 'chat.completion.chunk', created: 0, model: 'local-fixture', choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'call-good-json', type: 'function', function: { name: 'search_files', arguments: '{"query":"report"}' } }] }, finish_reason: null }] })
        writeSse(response, { id: 'j2', object: 'chat.completion.chunk', created: 0, model: 'local-fixture', choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] })
      } else {
        writeSse(response, { id: 'j3', object: 'chat.completion.chunk', created: 0, model: 'local-fixture', choices: [{ index: 0, delta: { content: '修正 JSON 后已找到文件。' }, finish_reason: null }] })
        writeSse(response, { id: 'j3', object: 'chat.completion.chunk', created: 0, model: 'local-fixture', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })
      }
      writeSse(response, '[DONE]')
      response.end()
      return
    }
    if (mode === 'chat-malformed-conflict') {
      response.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' })
      writeSse(response, { id: 'm1', object: 'chat.completion.chunk', created: 0, model: 'local-fixture', choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'call-1', type: 'function', function: { name: 'search_files', arguments: '{}' } }] }, finish_reason: null }] })
      writeSse(response, { id: 'm1', object: 'chat.completion.chunk', created: 0, model: 'local-fixture', choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'call-2', type: 'function', function: { name: 'search_files', arguments: '{}' } }] }, finish_reason: null }] })
      writeSse(response, { id: 'm1', object: 'chat.completion.chunk', created: 0, model: 'local-fixture', choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] })
      writeSse(response, '[DONE]')
      response.end()
      return
    }
    if (mode === 'chat-abort') {
      response.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' })
      writeSse(response, { id: 'ab1', object: 'chat.completion.chunk', created: 0, model: 'local-fixture', choices: [{ index: 0, delta: { content: '开始输出...' }, finish_reason: null }] })
      const waitStartedAt = performance.now()
      streamStarted?.()
      const closedByAbort = response.destroyed
        ? true
        : await new Promise<boolean>(resolve => {
            let settled = false
            const finish = (byAbort: boolean) => {
              if (settled) return
              settled = true
              clearTimeout(timer)
              resolve(byAbort)
            }
            const timer = setTimeout(() => finish(false), 2000)
            timer.unref()
            response.once('close', () => finish(!response.writableEnded))
          })
      streamClosed?.({ closedByAbort, elapsedMs: Math.round(performance.now() - waitStartedAt) })
      if (!response.writableEnded) response.end()
      return
    }
    if (mode === 'responses-abort') {
      response.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' })
      writeSse(response, { type: 'response.created', sequence_number: 1, response: { id: 'r_ab', object: 'response', status: 'in_progress', output: [] } }, 'response.created')
      writeSse(response, { type: 'response.output_text.delta', sequence_number: 2, item_id: 'm1', output_index: 0, content_index: 0, delta: '开始流式...', logprobs: [] }, 'response.output_text.delta')
      const waitStartedAt = performance.now()
      streamStarted?.()
      const closedByAbort = response.destroyed
        ? true
        : await new Promise<boolean>(resolve => {
            let settled = false
            const finish = (byAbort: boolean) => {
              if (settled) return
              settled = true
              clearTimeout(timer)
              resolve(byAbort)
            }
            const timer = setTimeout(() => finish(false), 2000)
            timer.unref()
            response.once('close', () => finish(!response.writableEnded))
          })
      streamClosed?.({ closedByAbort, elapsedMs: Math.round(performance.now() - waitStartedAt) })
      if (!response.writableEnded) response.end()
      return
    }
    if (mode === 'chat-refusal') {
      response.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' })
      writeSse(response, { id: 'ref1', object: 'chat.completion.chunk', created: 0, model: 'local-fixture', choices: [{ index: 0, delta: { refusal: 'cannot comply' }, finish_reason: null }] })
      writeSse(response, { id: 'ref1', object: 'chat.completion.chunk', created: 0, model: 'local-fixture', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })
      writeSse(response, '[DONE]')
      response.end()
      return
    }
    if (mode === 'responses-refusal') {
      response.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' })
      writeSse(response, { type: 'response.created', sequence_number: 1, response: { id: 'r_ref', object: 'response', status: 'in_progress', output: [] } }, 'response.created')
      writeSse(response, { type: 'response.refusal.delta', sequence_number: 2, item_id: 'm1', output_index: 0, content_index: 0, delta: 'refused' }, 'response.refusal.delta')
      response.end()
      return
    }
    if (mode === 'responses-incomplete') {
      response.writeHead(200, { 'Content-Type': 'application/json' })
      response.end(JSON.stringify({
        id: 'resp_inc',
        object: 'response',
        created_at: 0,
        status: 'incomplete',
        incomplete_details: { reason: 'max_output_tokens' },
        model: 'local-fixture',
        output: [],
      }))
      return
    }
    if (mode === 'responses-nonstream-refusal') {
      response.writeHead(200, { 'Content-Type': 'application/json' })
      response.end(JSON.stringify({
        id: 'resp_ref',
        object: 'response',
        created_at: 0,
        status: 'completed',
        model: 'local-fixture',
        output: [{ id: 'm1', type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'refusal', refusal: 'policy refusal' }] }],
      }))
    }
  }, async baseURL => {
    // 1. Truncated Chat SSE and Responses SSE both fail explicitly with model_error and 0 deltas
    for (const [m, apiMode] of [['chat-truncated', 'chat'], ['responses-truncated', 'responses']] as const) {
      mode = m
      const events: TaskEvent[] = []
      const model = createModel({ model: 'local-fixture', baseURL, apiMode, stream: true })
      await assert.rejects(
        runAgent({ taskId: `t-${m}`, text: '测试断流' }, model, async () => SNAPSHOT, new AbortController().signal, e => events.push(e)),
        error => error instanceof TaskError && error.stopReason === 'model_error',
      )
      assert.equal(events.filter(e => e.stage === 'delta').length, 0)
    }

    // 2. Fragmented invalid JSON tool arguments -> recoverable INVALID_JSON self-correction succeeds!
    mode = 'chat-invalid-json-then-fix'
    invalidJsonStep = 0
    const recoveryRecorder = new TraceRecorder({ taskId: 'stream-json-recover', mode: 'model_files' })
    const recoveryModel = createModel({ model: 'local-fixture', baseURL, apiMode: 'chat', stream: true }, true)
    const recovered = await runAgent(
      { taskId: 'stream-json-recover', text: '查找 report' },
      recoveryModel,
      async () => SNAPSHOT,
      new AbortController().signal,
      () => {},
      {
        async search() { return SAMPLE_SEARCH },
        async readExcerpt() { return SAMPLE_EXCERPT },
        async confirmOutput() {},
      },
      recoveryRecorder,
    )
    const recoveryTrace = recoveryRecorder.finish(recovered.state, recovered.stopReason ?? 'completed')
    assert.equal(recovered.state, 'completed')
    assert.equal(recoveryTrace.recoverableErrors, 1)
    assert.equal(recoveryTrace.spans.some(s => s.kind === 'recovery' && s.errorCode === 'INVALID_JSON'), true)

    // 3. Malformed stream with conflicting tool call IDs -> immediate fatal invalid_tool_call (0 retries)
    mode = 'chat-malformed-conflict'
    const conflictRecorder = new TraceRecorder({ taskId: 'stream-conflict', mode: 'model_files' })
    await assert.rejects(
      runAgent(
        { taskId: 'stream-conflict', text: '查找 report' },
        createModel({ model: 'local-fixture', baseURL, apiMode: 'chat', stream: true }, true),
        async () => SNAPSHOT,
        new AbortController().signal,
        () => {},
        {
          async search() { return SAMPLE_SEARCH },
          async readExcerpt() { return SAMPLE_EXCERPT },
          async confirmOutput() {},
        },
        conflictRecorder,
      ),
      error => error instanceof TaskError && error.stopReason === 'invalid_tool_call',
    )
    const conflictTrace = conflictRecorder.finish('failed', 'invalid_tool_call')
    assert.equal(conflictTrace.recoverableErrors, 0)

    // 4. Mid-stream AbortSignal cancellation for both Chat SSE and Responses SSE
    for (const [m, apiMode] of [['chat-abort', 'chat'], ['responses-abort', 'responses']] as const) {
      mode = m
      const controller = new AbortController()
      const events: TaskEvent[] = []
      const recorder = new TraceRecorder({ taskId: `abort-${apiMode}`, mode: 'model_chat' })
      const started = new Promise<void>(resolve => { streamStarted = resolve })
      const closePromise = new Promise<{ closedByAbort: boolean; elapsedMs: number }>(resolve => {
        streamClosed = resolve
      })
      const running = runAgent(
        { taskId: `abort-${apiMode}`, text: '测试取消' },
        createModel({ model: 'local-fixture', baseURL, apiMode, stream: true }),
        async () => SNAPSHOT,
        controller.signal,
        e => events.push(e),
        undefined,
        recorder,
      )
      await started
      const abortedAt = performance.now()
      controller.abort()
      await assert.rejects(running, error => !(error instanceof TaskError && error.stopReason === 'model_error'))
      const closeInfo = await closePromise
      const closeAfterAbortMs = Math.round(performance.now() - abortedAt)
      assert.equal(closeInfo.closedByAbort, true, `expected server to receive connection close on abort for ${apiMode}`)
      assert.ok(closeAfterAbortMs < 1000, `expected server connection close < 1000ms after abort for ${apiMode}, got ${closeAfterAbortMs}ms`)
      assert.ok(closeInfo.elapsedMs < 1000, `expected server handler not to hit 2000ms timeout for ${apiMode}, got ${closeInfo.elapsedMs}ms`)
      const trace = recorder.finish('cancelled', 'cancelled')
      assert.equal(trace.spans[0]?.outcome, 'cancelled')
      assert.equal(events.filter(e => e.stage === 'delta').length, 0)
    }

    // 5. Streaming refusal for Chat SSE and Responses SSE -> explicit model_refusal
    for (const [m, apiMode] of [['chat-refusal', 'chat'], ['responses-refusal', 'responses']] as const) {
      mode = m
      const events: TaskEvent[] = []
      await assert.rejects(
        runAgent(
          { taskId: `refusal-${apiMode}`, text: '拒绝测试' },
          createModel({ model: 'local-fixture', baseURL, apiMode, stream: true }),
          async () => SNAPSHOT,
          new AbortController().signal,
          e => events.push(e),
        ),
        error => error instanceof TaskError && error.stopReason === 'model_refusal',
      )
      assert.equal(events.filter(e => e.stage === 'delta').length, 0)
    }

    // 6. Non-streaming Responses incomplete and refusal
    mode = 'responses-incomplete'
    await assert.rejects(
      runAgent(
        { taskId: 'resp-inc', text: '不完整测试' },
        createModel({ model: 'local-fixture', baseURL, apiMode: 'responses', stream: false }),
        async () => SNAPSHOT,
        new AbortController().signal,
        () => {},
      ),
      error => error instanceof TaskError && error.stopReason === 'model_error',
    )

    mode = 'responses-nonstream-refusal'
    await assert.rejects(
      runAgent(
        { taskId: 'resp-ref', text: '拒绝测试' },
        createModel({ model: 'local-fixture', baseURL, apiMode: 'responses', stream: false }),
        async () => SNAPSHOT,
        new AbortController().signal,
        () => {},
      ),
      error => error instanceof TaskError && error.stopReason === 'model_refusal',
    )
  })
})

test('streaming terminal error events (response.failed, response.incomplete, error, finish_reason=length) fail explicitly with 0 deltas', async () => {
  let fault: 'response.failed' | 'response.incomplete' | 'sse-error' | 'chat-length' = 'response.failed'

  await withMockServer(async (_request, response) => {
    response.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' })
    if (fault === 'chat-length') {
      writeSse(response, { id: 'len1', object: 'chat.completion.chunk', created: 0, model: 'local-fixture', choices: [{ index: 0, delta: { content: '被长度截断的半截回答' }, finish_reason: null }] })
      writeSse(response, { id: 'len1', object: 'chat.completion.chunk', created: 0, model: 'local-fixture', choices: [{ index: 0, delta: {}, finish_reason: 'length' }] })
      writeSse(response, '[DONE]')
      response.end()
      return
    }
    writeSse(response, { type: 'response.created', sequence_number: 1, response: { id: 'r_err', object: 'response', status: 'in_progress', output: [] } }, 'response.created')
    writeSse(response, { type: 'response.output_text.delta', sequence_number: 2, item_id: 'm1', output_index: 0, content_index: 0, delta: '不应提交的草稿', logprobs: [] }, 'response.output_text.delta')
    if (fault === 'response.failed') {
      writeSse(response, { type: 'response.failed', sequence_number: 3, response: { id: 'r_err', object: 'response', status: 'failed', output: [] } }, 'response.failed')
    } else if (fault === 'response.incomplete') {
      writeSse(response, { type: 'response.incomplete', sequence_number: 3, response: { id: 'r_err', object: 'response', status: 'incomplete', output: [] } }, 'response.incomplete')
    } else {
      writeSse(response, { type: 'error', code: 'server_error', message: 'synthetic stream error', param: null, sequence_number: 3 })
    }
    response.end()
  }, async baseURL => {
    for (const [currentFault, apiMode] of [
      ['response.failed', 'responses'],
      ['response.incomplete', 'responses'],
      ['sse-error', 'responses'],
      ['chat-length', 'chat'],
    ] as const) {
      fault = currentFault
      const events: TaskEvent[] = []
      await assert.rejects(
        runAgent(
          { taskId: `fault-${currentFault.replace('.', '-')}`, text: '错误事件测试' },
          createModel({ model: 'local-fixture', baseURL, apiMode, stream: true }),
          async () => SNAPSHOT,
          new AbortController().signal,
          e => events.push(e),
        ),
        error => error instanceof TaskError && error.stopReason === 'model_error',
      )
      assert.equal(events.filter(e => e.stage === 'delta').length, 0)
    }
  })
})

test('chat SSE finish_reason contradictions (tool_calls without slots, stop with tool slots) fail with model_error and 0 onDelta calls', async () => {
  let variant: 'tool-calls-without-slots' | 'stop-with-tool-slots' = 'tool-calls-without-slots'

  await withMockServer(async (_request, response) => {
    response.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' })
    if (variant === 'tool-calls-without-slots') {
      writeSse(response, { id: 'bad-tc-1', object: 'chat.completion.chunk', created: 0, model: 'local-fixture', choices: [{ index: 0, delta: { content: '绝不能提前派发给界面的草稿文本' }, finish_reason: null }] })
      writeSse(response, { id: 'bad-tc-1', object: 'chat.completion.chunk', created: 0, model: 'local-fixture', choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] })
      writeSse(response, '[DONE]')
      response.end()
      return
    }
    writeSse(response, { id: 'bad-stop-1', object: 'chat.completion.chunk', created: 0, model: 'local-fixture', choices: [{ index: 0, delta: { content: '草稿前导' }, finish_reason: null }] })
    writeSse(response, { id: 'bad-stop-1', object: 'chat.completion.chunk', created: 0, model: 'local-fixture', choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'call-mismatch', type: 'function', function: { name: 'get_system_status', arguments: '{}' } }] }, finish_reason: null }] })
    writeSse(response, { id: 'bad-stop-1', object: 'chat.completion.chunk', created: 0, model: 'local-fixture', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })
    writeSse(response, '[DONE]')
    response.end()
  }, async baseURL => {
    for (const currentVariant of ['tool-calls-without-slots', 'stop-with-tool-slots'] as const) {
      variant = currentVariant
      const model = createModel({ model: 'local-fixture', baseURL, apiMode: 'chat', stream: true })
      const directDeltas: string[] = []
      await assert.rejects(
        model.next(
          [{ role: 'user', content: '测试异常流终态校验' }],
          new AbortController().signal,
          { onDelta: chunk => directDeltas.push(chunk) },
        ),
        error => error instanceof TaskError && error.stopReason === 'model_error',
      )
      assert.deepEqual(directDeltas, [])

      const agentEvents: TaskEvent[] = []
      await assert.rejects(
        runAgent(
          { taskId: `contradict-${currentVariant}`, text: '测试异常流终态校验' },
          model,
          async () => SNAPSHOT,
          new AbortController().signal,
          e => agentEvents.push(e),
        ),
        error => error instanceof TaskError && error.stopReason === 'model_error',
      )
      assert.equal(agentEvents.filter(e => e.stage === 'delta').length, 0)
    }
  })

  // Direct assembler contract check: expectedFinishReason mismatch throws before emitting onDelta.
  const assembler = new ToolCallStreamAssembler()
  assembler.addTextDelta('未提交草稿')
  const leaked: string[] = []
  assert.throws(
    () => assembler.finalize({ onDelta: chunk => leaked.push(chunk), expectedFinishReason: 'tool_calls' }),
    error => error instanceof TaskError && error.stopReason === 'model_error',
  )
  assert.deepEqual(leaked, [])
})
