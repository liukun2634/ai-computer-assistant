import assert from 'node:assert/strict'
import { test } from 'node:test'
import { runAgent, validateToolCall } from '../src/agent.ts'
import type { ModelClient, ModelTurn, Message } from '../src/model.ts'
import type { SystemStatus, TaskEvent } from '../src/contracts.ts'
import { availableTools, modelTools, parseToolCall } from '../src/tools.ts'

const snapshot: SystemStatus = { sampledAt: '2026-01-01T00:00:00.000Z', cpuWindowMs: 500, cpuUsagePercent: 25, logicalCores: 4, memoryTotalBytes: 16 * 1024 ** 3, memoryFreeBytes: 8 * 1024 ** 3 }
const call: ModelTurn = { content: '先查询状态。', calls: [{ id: 'call-test', type: 'function', function: { name: 'get_system_status', arguments: '{}' } }] }
const request = { taskId: 'test-1', text: '查看电脑状态' }

function scripted(turns: ModelTurn[], requests: Message[][] = []): ModelClient {
  return { async next(messages) { requests.push(structuredClone(messages)); return turns.shift()! } }
}

test('tool result and matching call are returned to the next model request', async () => {
  const requests: Message[][] = []
  const events: TaskEvent[] = []
  const result = await runAgent(request, scripted([call, { content: 'CPU 为 25%。', calls: [] }], requests), async () => snapshot, new AbortController().signal, event => events.push(event))
  assert.equal(result.state, 'completed')
  assert.equal(result.snapshot, snapshot)
  assert.equal(requests.length, 2)
  const history = requests[1]!
  assert.equal(history[2]?.role, 'assistant')
  const output = history[3]!
  assert.equal(output.role, 'tool')
  if (output.role === 'tool') {
    assert.equal(output.tool_call_id, 'call-test')
    assert.deepEqual(JSON.parse(output.content as string), snapshot)
  }
  assert.deepEqual(events.map(event => event.stage), ['model', 'tool', 'model', 'answer'])
})

test('text-only response has no fabricated measurement', async () => {
  let calls = 0
  const result = await runAgent(request, scripted([{ content: '你好。', calls: [] }]), async () => { calls++; return snapshot }, new AbortController().signal, () => {})
  assert.equal(calls, 0)
  assert.equal(result.snapshot, undefined)
})

test('unknown tools and nonempty arguments are rejected', () => {
  for (const [name, args] of [['delete_files', '{}'], ['get_system_status', '{'], ['get_system_status', 'null'], ['get_system_status', '[]'], ['get_system_status', '{"command":"anything"}']]) {
    assert.throws(() => validateToolCall(name!, args!))
  }
})

test('last model round cannot trigger another tool', async () => {
  let calls = 0
  await assert.rejects(runAgent(request, scripted([call, call, call]), async () => { calls++; return snapshot }, new AbortController().signal, () => {}))
  assert.equal(calls, 2)
})

test('multiple calls stop before any tool runs', async () => {
  let calls = 0
  await assert.rejects(runAgent(request, scripted([{ content: null, calls: [...call.calls, ...call.calls] }]), async () => { calls++; return snapshot }, new AbortController().signal, () => {}))
  assert.equal(calls, 0)
})

test('sampling errors are not replaced with normal data', async () => {
  const model = scripted([call])
  await assert.rejects(runAgent(request, model, async () => { throw new Error('test failure') }, new AbortController().signal, () => {}), /test failure/)
})

test('cancellation after model response prevents tool execution', async () => {
  const controller = new AbortController()
  let calls = 0
  const model: ModelClient = { async next() { controller.abort(); return call } }
  await assert.rejects(runAgent(request, model, async () => { calls++; return snapshot }, controller.signal, () => {}))
  assert.equal(calls, 0)
})

test('empty answer is not accepted as task completion', async () => {
  await assert.rejects(runAgent(request, scripted([{ content: ' ', calls: [] }]), async () => snapshot, new AbortController().signal, () => {}))
})

test('catalog schema and runtime tool sets agree; parse is stricter than schema', () => {
  for (const enabled of [false, true]) {
    assert.deepEqual(modelTools(enabled).map(tool => tool.type === 'function' && tool.function.name), availableTools(enabled).map(tool => tool.name))
  }
  for (const args of ['{}', '{"query":"../file"}', '{"query":"file","root":"anything"}', '{"query":4}']) {
    assert.throws(() => parseToolCall('search_files', args))
  }
  assert.throws(() => parseToolCall('search_files', '{"query":"file"}', false))
  assert.deepEqual(parseToolCall('search_files', '{"query":"file"}').args, { query: 'file' })
})

test('file results require approval before a tool message or next request', async () => {
  const fileCall: ModelTurn = { content: null, calls: [{ id: 'file-call', type: 'function', function: { name: 'search_files', arguments: '{"query":"report"}' } }] }
  const search = { paths: ['report.txt'], scannedEntries: 1, partial: false, reasons: [], ioErrors: 0 }
  for (const approval of ['accept', 'reject', 'cancel'] as const) {
    const requests: Message[][] = []
    const controller = new AbortController()
    const operation = runAgent(request, scripted([fileCall, { content: '找到 report.txt', calls: [] }], requests), async () => snapshot, controller.signal, () => {}, {
      async search(query) { assert.equal(query, 'report'); return search },
      async confirmResults(value) {
        assert.deepEqual(value, search)
        if (approval === 'reject') throw new Error('declined')
        if (approval === 'cancel') controller.abort()
      },
    })
    if (approval === 'accept') {
      assert.deepEqual((await operation).search, search)
      assert.equal(requests.length, 2)
      const message = requests[1]!.at(-1)!
      assert.equal(message.role, 'tool')
      if (message.role === 'tool') {
        assert.equal(message.tool_call_id, 'file-call')
        assert.deepEqual(JSON.parse(message.content as string), search)
      }
    } else {
      await assert.rejects(operation)
      assert.equal(requests.length, 1)
      assert.equal(requests.flat().some(message => message.role === 'tool'), false)
    }
  }
})