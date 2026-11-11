import { cpus, freemem, totalmem } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { TaskError } from './contracts.ts'
import type { SystemStatus } from './contracts.ts'

export type CpuSample = { idle: number; total: number; cores: number }

function readCpu(): CpuSample {
  const processors = cpus()
  if (!processors.length) throw new TaskError('无法获取 CPU 采样。')
  return processors.reduce((sample, processor) => ({
    idle: sample.idle + processor.times.idle,
    total: sample.total + Object.values(processor.times).reduce((sum, value) => sum + value, 0),
    cores: processors.length,
  }), { idle: 0, total: 0, cores: processors.length })
}

export function calculateCpuUsage(before: CpuSample, after: CpuSample): number {
  const elapsed = after.total - before.total
  const idle = after.idle - before.idle
  if (before.cores !== after.cores || elapsed <= 0 || idle < 0 || idle > elapsed) {
    throw new TaskError('CPU 采样无效，请重试。')
  }
  return Math.round((1 - idle / elapsed) * 1000) / 10
}

export async function collectSystemStatus(signal: AbortSignal): Promise<SystemStatus> {
  signal.throwIfAborted()
  const started = performance.now()
  const before = readCpu()
  await delay(500, undefined, { signal })
  const after = readCpu()
  const memoryTotalBytes = totalmem()
  const memoryFreeBytes = freemem()
  if (memoryTotalBytes <= 0 || memoryFreeBytes < 0 || memoryFreeBytes > memoryTotalBytes) {
    throw new TaskError('内存采样无效，请重试。')
  }
  return {
    sampledAt: new Date().toISOString(),
    cpuWindowMs: Math.round(performance.now() - started),
    cpuUsagePercent: calculateCpuUsage(before, after),
    logicalCores: after.cores,
    memoryTotalBytes,
    memoryFreeBytes,
  }
}