import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { runAgent } from '../src/agent.ts'
import type { SystemStatus, TaskEvent, TaskResult } from '../src/contracts.ts'
import type { Message, ModelClient } from '../src/model.ts'

const fixture: SystemStatus = {
  sampledAt: '2026-01-01T00:00:00.000Z',
  cpuWindowMs: 500,
  cpuUsagePercent: 25,
  logicalCores: 4,
  memoryTotalBytes: 16 * 1024 ** 3,
  memoryFreeBytes: 8 * 1024 ** 3,
}
const agentFile = new URL('../src/agent.ts', import.meta.url)
const originalSource = readFileSync(agentFile, 'utf8')

async function replay(execute: typeof runAgent, repeat: boolean) {
  const requests: Message[][] = []
  const events: TaskEvent[] = []
  let toolExecutions = 0
  let result: TaskResult | undefined
  let error: string | undefined
  const model: ModelClient = {
    async next(messages) {
      requests.push(structuredClone(messages))
      if (repeat || requests.length === 1) {
        return {
          content: null,
          calls: [{ id: `call-memory-${requests.length}`, type: 'function', function: { name: 'get_system_status', arguments: '{}' } }],
        }
      }
      return { content: 'TEST RESPONSE: total 16 GiB, free 8 GiB.', calls: [] }
    },
  }
  try {
    result = await execute(
      { taskId: 'chapter-replay', text: 'Query total memory and free memory.' },
      model,
      async () => { toolExecutions++; return fixture },
      new AbortController().signal,
      event => events.push(event),
    )
  } catch (caught) {
    assert.ok(caught instanceof Error)
    error = caught.message
  }
  return { requests, events, toolExecutions, state: result?.state ?? 'failed', answer: result?.text ?? null, error: error ?? null }
}

const baseline = await replay(runAgent, false)
assert.equal(baseline.state, 'completed')
assert.equal(baseline.toolExecutions, 1)
assert.deepEqual(baseline.requests.map(history => history.map(message => message.role)), [
  ['system', 'user'],
  ['system', 'user', 'assistant', 'tool'],
])
const toolMessage = baseline.requests[1]!.at(-1)!
assert.equal(toolMessage.role, 'tool')
if (toolMessage.role === 'tool') {
  assert.equal(toolMessage.tool_call_id, 'call-memory-1')
  assert.deepEqual(JSON.parse(toolMessage.content as string), fixture)
}

const resultLine = "    messages.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify(snapshot) })"
assert.equal(originalSource.split(resultLine).length, 2)
const compiled = await build({
  stdin: { contents: originalSource.replace(resultLine, ''), resolveDir: dirname(fileURLToPath(agentFile)), sourcefile: 'agent-memory-variant.ts', loader: 'ts' },
  bundle: true,
  write: false,
  format: 'esm',
  platform: 'node',
  target: 'node22',
})
const variant = await import(`data:text/javascript;base64,${Buffer.from(compiled.outputFiles[0]!.text).toString('base64')}`) as { runAgent: typeof runAgent }
const missingResult = await replay(variant.runAgent, false)
assert.equal(missingResult.toolExecutions, 1)
assert.equal(missingResult.state, 'completed')
assert.equal(missingResult.requests[1]!.at(-1)!.role, 'assistant')
assert.throws(() => assert.equal(missingResult.requests[1]!.at(-1)!.role, 'tool'))

const repeatedCalls = await replay(runAgent, true)
assert.equal(repeatedCalls.state, 'failed')
assert.equal(repeatedCalls.requests.length, 3)
assert.equal(repeatedCalls.toolExecutions, 2)
assert.match(repeatedCalls.error ?? '', /预算/)
assert.equal(readFileSync(agentFile, 'utf8'), originalSource)

const output = new URL('../../docs/code/01-iteration-trace.json', import.meta.url)
mkdirSync(dirname(fileURLToPath(output)), { recursive: true })
writeFileSync(output, JSON.stringify({
  evidence: 'Executed local teaching experiment; scripted model responses and fixed fixture, not a real model or system measurement.',
  agentSourceEncoding: 'utf8-lf',
  agentSourceSha256: createHash('sha256').update(originalSource.replaceAll('\r\n', '\n')).digest('hex'),
  originalSourceUnchanged: true,
  fixture,
  baseline,
  missingResult: { ...missingResult, faultDetected: true, expectedLastRole: 'tool', observedLastRole: 'assistant' },
  repeatedCalls,
}, null, 2) + '\n')
copyFileSync(fileURLToPath(import.meta.url), new URL('../../docs/code/replay-chapter.ts.txt', import.meta.url))
console.log('PASS baseline: 2 model requests, 1 tool execution, matching tool result in request 2.')
console.log('PASS fault injection: tool still runs and scripted text still returns; history assertion detects the missing tool result.')
console.log('PASS budget: 3 model requests, 2 tool executions; the third tool request is rejected.')
console.log('Saved sanitized fixture-only request histories; production source unchanged.')