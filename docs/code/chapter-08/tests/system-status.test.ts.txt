import assert from 'node:assert/strict'
import { test } from 'node:test'
import { calculateCpuUsage, collectSystemStatus } from '../src/system-status.ts'
import { parseTaskRequest } from '../src/contracts.ts'

test('CPU usage uses counter differences, not lifetime totals', () => {
  const before = { idle: 900, total: 1000, cores: 4 }
  const after = { idle: 950, total: 1200, cores: 4 }
  assert.equal(calculateCpuUsage(before, after), 75)
})

test('CPU usage covers idle, busy and invalid samples', () => {
  const before = { idle: 100, total: 200, cores: 2 }
  assert.equal(calculateCpuUsage(before, { idle: 200, total: 300, cores: 2 }), 0)
  assert.equal(calculateCpuUsage(before, { idle: 100, total: 300, cores: 2 }), 100)
  for (const after of [before, { idle: 90, total: 300, cores: 2 }, { idle: 400, total: 300, cores: 2 }, { idle: 150, total: 300, cores: 3 }]) {
    assert.throws(() => calculateCpuUsage(before, after))
  }
})

test('already cancelled collection stops before sampling', async () => {
  await assert.rejects(collectSystemStatus(AbortSignal.abort()))
})

test('input is validated again at the boundary', () => {
  assert.deepEqual(parseTaskRequest({ taskId: 'task-1', text: ' hello ' }), { taskId: 'task-1', text: 'hello' })
  for (const request of [null, [], {}, { taskId: 'task-1', text: 7 }, { taskId: 'task-1', text: ' ' }, { taskId: 'task-1', text: 'a'.repeat(4001) }, { taskId: 'task-1', text: 'hello', command: 'anything' }]) {
    assert.throws(() => parseTaskRequest(request))
  }
})