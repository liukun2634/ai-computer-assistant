import assert from 'node:assert/strict'
import { collectSystemStatus } from '../src/system-status.ts'

const snapshot = await collectSystemStatus(AbortSignal.timeout(5000))
assert.ok(snapshot.cpuUsagePercent >= 0 && snapshot.cpuUsagePercent <= 100)
assert.ok(snapshot.memoryTotalBytes > 0)
assert.ok(snapshot.memoryFreeBytes >= 0 && snapshot.memoryFreeBytes <= snapshot.memoryTotalBytes)
assert.ok(snapshot.cpuWindowMs >= 450)
assert.deepEqual(Object.keys(snapshot).sort(), ['cpuUsagePercent', 'cpuWindowMs', 'logicalCores', 'memoryFreeBytes', 'memoryTotalBytes', 'sampledAt'].sort())
console.log('PASS: live CPU and memory sample, valid units/ranges and allowlisted fields; values not logged.')