import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { TraceSpanMeta } from '../src/contracts.ts'
import { normalizeTokenUsage, TraceRecorder, TraceStore } from '../src/trace.ts'
import { runEvalSuite } from '../scripts/eval-agent.ts'

test('TraceRecorder attributes non-overlapping monotonic durations and closes dangling spans idempotently', () => {
  let now = 100
  const recorder = new TraceRecorder({
    taskId: 'trace-timing-1',
    mode: 'model_files',
    now: () => now,
    startedAt: '2026-01-01T00:00:00.000Z',
  })

  const approval1 = recorder.startSpan('approval', 'approval.initial_send')
  now += 250
  approval1.end('ok')

  const model1 = recorder.startSpan('model', 'model.turn', { round: 1 })
  now += 120
  model1.end('ok', {
    finishReason: 'tool_calls',
    usage: { status: 'available', promptTokens: 100, completionTokens: 20, totalTokens: 120 },
  })

  const recovery1 = recorder.startSpan('recovery', 'recovery.parse', {
    round: 1,
    toolName: 'read_file_excerpt',
    errorCode: 'INVALID_LINE_RANGE',
  })
  now += 15
  recovery1.end('recoverable_error')

  const tool1 = recorder.startSpan('tool', 'tool.search_files', { round: 2, toolName: 'search_files' })
  now += 45
  tool1.end('ok', { meta: { resultCount: 2, scannedEntries: 10, partial: false } })

  // Intentionally leave a span open to verify finish() closes dangling spans cleanly.
  recorder.startSpan('approval', 'approval.search_output', { round: 2, toolName: 'search_files' })
  now += 80

  const trace = recorder.finish('cancelled', 'window_closed')
  const secondFinish = recorder.finish('completed', 'completed')
  assert.equal(secondFinish, trace)
  assert.equal(trace.state, 'cancelled')
  assert.equal(trace.stopReason, 'window_closed')
  assert.equal(trace.durationMs, 510)
  assert.deepEqual(trace.totalsMs, { model: 120, tool: 45, approval: 330, recovery: 15 })
  assert.equal(trace.rounds, 1)
  assert.equal(trace.toolAttempts, 2)
  assert.equal(trace.toolSuccesses, 1)
  assert.equal(trace.recoverableErrors, 1)
  assert.equal(trace.fatalErrors, 0)
  assert.equal(trace.spans.filter(span => span.kind === 'terminal').length, 1)
  const danglingSpan = trace.spans.find(span => span.name === 'approval.search_output')
  assert.equal(danglingSpan?.outcome, 'cancelled')
  assert.equal(danglingSpan?.durationMs, 80)

  const nonTerminal = trace.spans.filter(span => span.kind !== 'terminal')
  for (let index = 1; index < nonTerminal.length; index++) {
    assert.ok(nonTerminal[index - 1]!.startMs + nonTerminal[index - 1]!.durationMs <= nonTerminal[index]!.startMs)
  }
})

test('TraceRecorder keeps sub-millisecond serial spans non-overlapping and bounded by total duration', () => {
  const ticks = [100.0, 100.4, 101.0, 101.0, 101.6, 101.6, 102.2, 102.2, 102.2, 102.2]
  let cursor = 0
  const recorder = new TraceRecorder({
    taskId: 'trace-subms-1',
    mode: 'model_files',
    now: () => ticks[Math.min(cursor++, ticks.length - 1)]!,
    startedAt: '2026-01-01T00:00:00.000Z',
  })

  recorder.startSpan('model', 'model.turn', { round: 1 }).end('ok')
  recorder.startSpan('tool', 'tool.search_files', { round: 1, toolName: 'search_files' }).end('ok')
  recorder.startSpan('approval', 'approval.search_output', { round: 1, toolName: 'search_files' }).end('ok')

  const trace = recorder.finish('completed', 'completed')
  const nonTerminal = trace.spans.filter(span => span.kind !== 'terminal')
  for (let index = 1; index < nonTerminal.length; index++) {
    assert.ok(
      nonTerminal[index - 1]!.startMs + nonTerminal[index - 1]!.durationMs <= nonTerminal[index]!.startMs,
      `Span ${index - 1} overlapped span ${index}`,
    )
  }
  const sum = trace.totalsMs.model + trace.totalsMs.tool + trace.totalsMs.approval + trace.totalsMs.recovery
  assert.ok(sum <= trace.durationMs, `Phase sum ${sum} exceeded task duration ${trace.durationMs}`)
})

test('TokenUsage aggregation requires all model rounds to report valid non-negative integers', () => {
  assert.deepEqual(normalizeTokenUsage(undefined), { status: 'unavailable' })
  assert.deepEqual(normalizeTokenUsage(null), { status: 'unavailable' })
  assert.deepEqual(normalizeTokenUsage({ prompt_tokens: -1, completion_tokens: 5, total_tokens: 4 }), { status: 'unavailable' })
  assert.deepEqual(normalizeTokenUsage({ prompt_tokens: 10.5, completion_tokens: 5, total_tokens: 15.5 }), { status: 'unavailable' })
  assert.deepEqual(normalizeTokenUsage({ prompt_tokens: 10, completion_tokens: 5 }), { status: 'unavailable' })
  assert.deepEqual(normalizeTokenUsage({ prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 }), {
    status: 'available',
    promptTokens: 0,
    completionTokens: 0,
    totalTokens: 0,
  })

  // Case 1: All model rounds provide valid usage -> available sum
  const allValid = new TraceRecorder({ taskId: 'usage-all-valid', mode: 'model_chat', now: () => 0 })
  allValid.startSpan('model', 'model.turn', { round: 1 }).end('ok', {
    usage: { status: 'available', promptTokens: 110, completionTokens: 25, totalTokens: 135 },
  })
  allValid.startSpan('model', 'model.turn', { round: 2 }).end('ok', {
    usage: { status: 'available', promptTokens: 190, completionTokens: 45, totalTokens: 235 },
  })
  assert.deepEqual(allValid.finish('completed', 'completed').usage, {
    status: 'available',
    promptTokens: 300,
    completionTokens: 70,
    totalTokens: 370,
  })

  // Case 2: Partial missing usage -> unavailable (never treat missing as 0)
  const partialMissing = new TraceRecorder({ taskId: 'usage-partial', mode: 'model_chat', now: () => 0 })
  partialMissing.startSpan('model', 'model.turn', { round: 1 }).end('ok', {
    usage: { status: 'available', promptTokens: 110, completionTokens: 25, totalTokens: 135 },
  })
  partialMissing.startSpan('model', 'model.turn', { round: 2 }).end('ok', {
    usage: { status: 'unavailable' },
  })
  assert.deepEqual(partialMissing.finish('completed', 'completed').usage, { status: 'unavailable' })

  // Case 3: No model rounds (direct tool) -> unavailable
  const noModel = new TraceRecorder({ taskId: 'usage-direct', mode: 'status_direct', now: () => 0 })
  noModel.startSpan('tool', 'tool.get_system_status', { toolName: 'get_system_status' }).end('ok')
  assert.deepEqual(noModel.finish('completed', 'completed').usage, { status: 'unavailable' })
})

test('TraceStore enforces bounded ring capacity and clears in-memory history', () => {
  const store = new TraceStore(3)
  assert.equal(store.size, 0)
  assert.equal(store.latest(), undefined)

  for (let index = 1; index <= 5; index++) {
    const recorder = new TraceRecorder({ taskId: `ring-${index}`, mode: 'status_direct', now: () => 0 })
    store.record(recorder.finish('completed', 'completed'))
  }
  assert.equal(store.size, 3)
  assert.deepEqual(store.list().map(item => item.taskId), ['ring-3', 'ring-4', 'ring-5'])
  assert.equal(store.latest()?.taskId, 'ring-5')

  store.clear()
  assert.equal(store.size, 0)
  assert.deepEqual(store.list(), [])
})

test('TraceRecorder strict allowlist strips paths, file contents, credentials and unknown fields', () => {
  const recorder = new TraceRecorder({ taskId: 'redact-1', mode: 'model_files', now: () => 0 })
  const unsafeMeta = {
    resultCount: 2,
    scannedEntries: 10,
    partial: false,
    path: 'C:\\Users\\synthetic\\secret.txt',
    content: 'SECRET_CONTENT_BODY_NEVER_LEAK',
    prompt: 'USER_PROMPT_RAW_TEXT',
    apiKey: 'sk-never-leak-token',
    baseURL: 'https://private.example.invalid/v1',
  } as unknown as TraceSpanMeta

  recorder.startSpan('tool', 'C:\\Users\\synthetic\\secret.txt', {
    toolName: 'run_shell_SECRET',
    errorCode: 'C:\\Users\\bad-code',
    meta: unsafeMeta,
  }).end('ok', { meta: unsafeMeta })

  const trace = recorder.finish('completed', 'completed')
  const serialized = JSON.stringify(trace)
  for (const forbidden of [
    'C:\\Users',
    'secret.txt',
    'SECRET_CONTENT_BODY_NEVER_LEAK',
    'USER_PROMPT_RAW_TEXT',
    'sk-never-leak-token',
    'private.example.invalid',
    'run_shell_SECRET',
    'bad-code',
  ]) {
    assert.equal(serialized.includes(forbidden), false, `Trace leaked forbidden text: ${forbidden}`)
  }
  const toolSpan = trace.spans[0]!
  assert.equal(toolSpan.name, 'tool.step')
  assert.equal(toolSpan.toolName, undefined)
  assert.equal(toolSpan.errorCode, undefined)
  assert.deepEqual(toolSpan.meta, { resultCount: 2, scannedEntries: 10, partial: false })

  // Context and protocol metadata allowlists accept only safe primitives and strip text probes/URLs.
  const ctxRecorder = new TraceRecorder({ taskId: 'redact-ctx-1', mode: 'model_chat', now: () => 0 })
  ctxRecorder.setContext({
    includedTurns: 2,
    droppedTurns: 1,
    estimatedChars: 340,
    rawHistory: 'SECRET_HISTORY_NEVER_LEAK',
  } as unknown as { includedTurns: number; droppedTurns: number; estimatedChars: number })
  ctxRecorder.setProtocol({
    apiMode: 'responses',
    streamed: true,
    baseURL: 'https://private.example.invalid/v1',
  } as unknown as { apiMode: 'chat' | 'responses'; streamed: boolean })
  ctxRecorder.startSpan('model', 'model.turn', { round: 1 }).end('ok', {
    finishReason: 'stop',
    meta: {
      apiMode: 'responses',
      streamed: true,
      firstChunkMs: 14,
      url: 'https://private.example.invalid/v1',
    } as unknown as TraceSpanMeta,
  })
  const ctxTrace = ctxRecorder.finish('completed', 'completed')
  assert.deepEqual(ctxTrace.context, { includedTurns: 2, droppedTurns: 1, estimatedChars: 340 })
  assert.deepEqual(ctxTrace.protocol, { apiMode: 'responses', streamed: true })
  assert.deepEqual(ctxTrace.spans[0]?.meta, { apiMode: 'responses', streamed: true, firstChunkMs: 14 })
  assert.equal(JSON.stringify(ctxTrace).includes('SECRET_HISTORY_NEVER_LEAK'), false)
  assert.equal(JSON.stringify(ctxTrace).includes('private.example.invalid'), false)
})

test('offline eval runner is deterministic across runs and catches degraded regressions with zero leaks', async () => {
  const first = await runEvalSuite()
  const second = await runEvalSuite()
  assert.deepEqual(first, second)
  assert.equal(first.summary.totalScenarios, 21)
  assert.equal(first.summary.passedScenarios, 21)
  assert.deepEqual(first.summary.failedIds, [])
  assert.deepEqual(
    first.experiments.controlledDegradation.productionControlRegressionIds,
    ['excerpt-recoverable-retry', 'budget-exhausted'],
  )
  assert.deepEqual(
    first.experiments.controlledDegradation.evaluatorAssertionSelfCheckIds,
    ['search-partial-honest'],
  )
  assert.equal(first.experiments.latencyAttributionAndUsageBoundary.passed, true)
  assert.equal(first.experiments.contextPruningComparison.passed, true)
  assert.equal(first.experiments.contextPruningComparison.naiveSlice.validToolPairing, false)
  assert.equal(first.experiments.contextPruningComparison.atomicPrune.validToolPairing, true)
  assert.equal(first.experiments.contextPruningComparison.atomicPrune.withinBudget, true)
  assert.equal(first.experiments.protocolAndStreamingParity.passed, true)
  assert.equal(first.experiments.mcpIsolationAndApproval.passed, true)
  assert.equal(first.experiments.groundedRetrievalAndIsolation.passed, true)
  assert.equal(first.redactionAudit.passed, true)
  assert.ok(first.redactionAudit.rawTracesScanned > 0)
  assert.equal(first.redactionAudit.reportScanned, true)
  assert.deepEqual(first.redactionAudit.leakedCategories, [])
})
