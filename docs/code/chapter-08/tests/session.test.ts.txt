import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseTaskRequest, TaskError } from '../src/contracts.ts'
import type { Message } from '../src/model.ts'
import {
  estimateMessagesChars,
  FILE_TASK_REDACTED_ASSISTANT_NOTE,
  FILE_TASK_REDACTED_USER_NOTE,
  naiveSliceProtocolMessages,
  pruneProtocolMessages,
  SESSION_LIMITS,
  SessionStore,
  validateToolPairing,
} from '../src/session.ts'

const SAMPLE_STATUS = {
  sampledAt: '2026-01-01T00:00:00.000Z',
  cpuUsagePercent: 24.5,
  memoryTotalBytes: 16 * 1024 ** 3,
  memoryFreeBytes: 7 * 1024 ** 3,
}

function makeToolTurn(prefix: string, prompt: string, answer: string): Message[] {
  return [
    { role: 'user', content: prompt },
    {
      role: 'assistant',
      content: null,
      tool_calls: [{ id: `${prefix}-call`, type: 'function', function: { name: 'get_system_status', arguments: '{}' } }],
    },
    { role: 'tool', tool_call_id: `${prefix}-call`, content: JSON.stringify(SAMPLE_STATUS) },
    { role: 'assistant', content: answer },
  ]
}

test('validateToolPairing accepts valid sequences and catches orphan, unmatched, duplicate and interrupted tool calls', () => {
  const validMessages: Message[] = [
    { role: 'system', content: 'sys' },
    ...makeToolTurn('t1', '第 1 轮', '第 1 轮回答'),
    { role: 'user', content: '第 2 轮' },
    { role: 'assistant', content: '纯文本回答' },
  ]
  assert.deepEqual(validateToolPairing(validMessages), {
    valid: true,
    orphanToolCallIds: [],
    unmatchedAssistantCallIds: [],
  })

  const orphanTool: Message[] = [
    { role: 'system', content: 'sys' },
    { role: 'tool', tool_call_id: 'orphan-1', content: '{}' },
    { role: 'assistant', content: '回答' },
  ]
  assert.deepEqual(validateToolPairing(orphanTool), {
    valid: false,
    orphanToolCallIds: ['orphan-1'],
    unmatchedAssistantCallIds: [],
  })

  const unmatchedAssistant: Message[] = [
    { role: 'system', content: 'sys' },
    { role: 'user', content: '查状态' },
    {
      role: 'assistant',
      content: null,
      tool_calls: [{ id: 'unmatched-1', type: 'function', function: { name: 'get_system_status', arguments: '{}' } }],
    },
  ]
  assert.deepEqual(validateToolPairing(unmatchedAssistant), {
    valid: false,
    orphanToolCallIds: [],
    unmatchedAssistantCallIds: ['unmatched-1'],
  })

  const duplicateTool: Message[] = [
    { role: 'system', content: 'sys' },
    { role: 'user', content: '查状态' },
    {
      role: 'assistant',
      content: null,
      tool_calls: [{ id: 'dup-1', type: 'function', function: { name: 'get_system_status', arguments: '{}' } }],
    },
    { role: 'tool', tool_call_id: 'dup-1', content: '{}' },
    { role: 'tool', tool_call_id: 'dup-1', content: '{}' },
  ]
  assert.deepEqual(validateToolPairing(duplicateTool), {
    valid: false,
    orphanToolCallIds: ['dup-1'],
    unmatchedAssistantCallIds: [],
  })

  const interrupted: Message[] = [
    { role: 'system', content: 'sys' },
    { role: 'user', content: '查状态' },
    {
      role: 'assistant',
      content: null,
      tool_calls: [{ id: 'gap-1', type: 'function', function: { name: 'get_system_status', arguments: '{}' } }],
    },
    { role: 'user', content: '插话' },
    { role: 'tool', tool_call_id: 'gap-1', content: '{}' },
  ]
  assert.deepEqual(validateToolPairing(interrupted), {
    valid: false,
    orphanToolCallIds: ['gap-1'],
    unmatchedAssistantCallIds: ['gap-1'],
  })
})

test('naiveSliceProtocolMessages breaks tool pairing while pruneProtocolMessages preserves atomic groups', () => {
  const messages: Message[] = [
    { role: 'system', content: 'SYSTEM_INSTRUCTIONS' },
    ...makeToolTurn('t1', '第 1 轮查状态', '第 1 轮结论'),
    ...makeToolTurn('t2', '第 2 轮查状态', '第 2 轮结论'),
    { role: 'user', content: '第 3 轮追问' },
  ]

  // Keeping the last 3 non-system messages cuts between assistant(t2-call) and tool(t2-call).
  const naive = naiveSliceProtocolMessages(messages, 3)
  assert.equal(naive[0]?.role, 'system')
  const naiveCheck = validateToolPairing(naive)
  assert.equal(naiveCheck.valid, false)
  assert.deepEqual(naiveCheck.orphanToolCallIds, ['t2-call'])

  // Atomic pruning drops Turn 1 as a whole and keeps system + Turn 2 + Turn 3 valid.
  const budgetForTwo = estimateMessagesChars([messages[0]!, ...messages.slice(5)])
  const pruned = pruneProtocolMessages(messages, budgetForTwo)
  assert.equal(pruned.droppedGroups, 1)
  assert.ok(pruned.estimatedChars <= budgetForTwo)
  assert.equal(pruned.messages[0]?.role, 'system')
  assert.equal(validateToolPairing(pruned.messages).valid, true)
  assert.deepEqual(
    pruned.messages.map(m => m.role),
    ['system', 'user', 'assistant', 'tool', 'assistant', 'user'],
  )

  // Even under an extreme budget, atomic pruning retains system + the latest group intact.
  const tiny = pruneProtocolMessages(messages, 10)
  assert.equal(tiny.droppedGroups, 2)
  assert.deepEqual(tiny.messages.map(m => m.role), ['system', 'user'])
  assert.equal(validateToolPairing(tiny.messages).valid, true)

  // Reject already corrupted sequences instead of silently propagating invalid pairing.
  assert.throws(
    () => pruneProtocolMessages(naive, 10_000),
    error => error instanceof TaskError && error.stopReason === 'config_error',
  )
})

test('pruneProtocolMessages keeps standalone assistant(tool_calls)+tool groups atomic without user turns', () => {
  const messages: Message[] = [
    { role: 'system', content: 'SYS' },
    {
      role: 'assistant',
      content: null,
      tool_calls: [{ id: 'a1', type: 'function', function: { name: 'get_system_status', arguments: '{}' } }],
    },
    { role: 'tool', tool_call_id: 'a1', content: '{"v":1}' },
    {
      role: 'assistant',
      content: null,
      tool_calls: [{ id: 'a2', type: 'function', function: { name: 'get_system_status', arguments: '{}' } }],
    },
    { role: 'tool', tool_call_id: 'a2', content: '{"v":2}' },
  ]
  const budgetForLatest = estimateMessagesChars([messages[0]!, messages[3]!, messages[4]!])
  const pruned = pruneProtocolMessages(messages, budgetForLatest)
  assert.equal(pruned.droppedGroups, 1)
  assert.equal(validateToolPairing(pruned.messages).valid, true)
  assert.deepEqual(pruned.messages.map(m => m.role), ['system', 'assistant', 'tool'])
})

test('SessionStore enforces maxStoredTurns, maxContextTurns, maxHistoryChars and chronological ordering', () => {
  const store = new SessionStore({
    maxStoredTurns: 4,
    maxContextTurns: 3,
    maxHistoryChars: 45,
    approxCharsPerToken: 4,
  })

  for (let i = 1; i <= 6; i++) {
    store.commitTurn({
      turnId: `turn-${i}`,
      createdAt: `2026-01-01T00:00:0${i}.000Z`,
      mode: 'model_chat',
      userText: `问题-${i}`,
      assistantText: `回答-${i}-1234567890`,
    })
  }

  // Only the newest 4 turns (3..6) remain stored.
  const snap = store.snapshot()
  assert.equal(snap.turnCount, 4)
  assert.equal(snap.maxTurns, 4)
  assert.equal(snap.maxHistoryChars, 45)
  assert.ok(snap.estimatedChars <= 45)

  // Each turn is 19 chars (4 + 15); maxHistoryChars = 45 fits 2 turns (38 chars) and drops 2.
  const ctx = store.buildContext()
  assert.equal(ctx.includedTurns, 2)
  assert.equal(ctx.droppedTurns, 2)
  assert.ok(ctx.estimatedChars <= 45)
  assert.equal(ctx.estimatedTokens, Math.ceil(ctx.estimatedChars / 4))
  assert.equal(ctx.hasHistoricalStatus, false)
  assert.deepEqual(
    ctx.messages.map(m => m.content),
    ['问题-5', '回答-5-1234567890', '问题-6', '回答-6-1234567890'],
  )

  // With a larger char budget, maxContextTurns = 3 bounds selection to turns 4, 5, 6.
  const wider = store.buildContext({ ...SESSION_LIMITS, maxContextTurns: 3, maxHistoryChars: 5_000 })
  assert.equal(wider.includedTurns, 3)
  assert.equal(wider.droppedTurns, 1)
  assert.deepEqual(
    wider.messages.map(m => m.content),
    ['问题-4', '回答-4-1234567890', '问题-5', '回答-5-1234567890', '问题-6', '回答-6-1234567890'],
  )
})

test('SessionStore isolates file task privacy and annotates historical system status timestamps', () => {
  const store = new SessionStore()

  // Commit a status chat turn
  store.commitTurn({
    turnId: 'status-1',
    createdAt: '2026-01-01T00:00:01.000Z',
    mode: 'model_chat',
    userText: '查看当前电脑状态',
    assistantText: '当前 CPU 24.5%，空闲内存 7.00 GiB。',
    statusSummary: SAMPLE_STATUS,
  })

  // Commit a file task turn with intentional secret probes and injected extra properties
  const unsafeTurn = {
    turnId: 'file-1',
    createdAt: '2026-01-01T00:00:02.000Z',
    mode: 'model_files' as const,
    userText: '读取 notes/report-secret.txt 里的 SECRET_CONTENT_PROBE_7319',
    assistantText: '已读取 C:\\Users\\synthetic\\notes\\report-secret.txt，正文：SECRET_CONTENT_PROBE_7319',
    fileTaskRedacted: true,
    paths: ['notes/report-secret.txt'],
    content: 'SECRET_CONTENT_PROBE_7319',
    root: 'C:\\Users\\synthetic\\scope',
    allowedPaths: ['notes/report-secret.txt'],
  }
  store.commitTurn(unsafeTurn)

  const ctx = store.buildContext()
  assert.equal(ctx.includedTurns, 2)
  assert.equal(ctx.droppedTurns, 0)
  assert.equal(ctx.hasHistoricalStatus, true)
  assert.equal(validateToolPairing(ctx.messages).valid, true)

  const serialized = JSON.stringify(ctx.messages)
  for (const forbidden of [
    'report-secret.txt',
    'SECRET_CONTENT_PROBE_7319',
    'C:\\Users\\synthetic',
    'scope',
  ]) {
    assert.equal(serialized.includes(forbidden), false, `Session context leaked forbidden text: ${forbidden}`)
  }

  // Verify historical status annotation with timestamp
  assert.ok(serialized.includes(`[历史采样 @ ${SAMPLE_STATUS.sampledAt}，可能已过期；询问当前状态必须重新调用 get_system_status`))
  // Verify redacted file turn markers
  assert.equal(ctx.messages[2]?.content, FILE_TASK_REDACTED_USER_NOTE)
  assert.equal(ctx.messages[3]?.content, FILE_TASK_REDACTED_ASSISTANT_NOTE)

  // Clear resets store to 0
  const cleared = store.clear()
  assert.equal(cleared.turnCount, 0)
  assert.equal(cleared.estimatedChars, 0)
  assert.equal(cleared.estimatedTokens, 0)
  assert.deepEqual(store.buildContext().messages, [])
})

test('parseTaskRequest accepts optional boolean useSession and rejects injected history fields', () => {
  assert.deepEqual(parseTaskRequest({ taskId: 'req-1', text: '查看状态' }), { taskId: 'req-1', text: '查看状态' })
  assert.deepEqual(parseTaskRequest({ taskId: 'req-2', text: '查看状态', useSession: false }), { taskId: 'req-2', text: '查看状态', useSession: false })
  assert.deepEqual(parseTaskRequest({ taskId: 'req-3', text: '查看状态', useSession: true }), { taskId: 'req-3', text: '查看状态', useSession: true })
  for (const invalid of [
    { taskId: 'req-4', text: '查看状态', useSession: 'true' },
    { taskId: 'req-5', text: '查看状态', useSession: 1 },
    { taskId: 'req-6', text: '查看状态', messages: [] },
    { taskId: 'req-7', text: '查看状态', history: [] },
    { taskId: 'req-8', text: '查看状态', useSession: true, extra: 1 },
  ]) {
    assert.throws(() => parseTaskRequest(invalid), TaskError)
  }
})

test('validateToolPairing catches early tool, cross-turn duplicate IDs, multi-tool missing responses and whitespace IDs; pruneProtocolMessages preserves multi-tool groups idempotently', () => {
  // tool appears before its corresponding assistant
  const toolBeforeAssistant: Message[] = [
    { role: 'system', content: 'sys' },
    { role: 'tool', tool_call_id: 'early-1', content: '{}' },
    {
      role: 'assistant',
      content: null,
      tool_calls: [{ id: 'early-1', type: 'function', function: { name: 'get_system_status', arguments: '{}' } }],
    },
  ]
  assert.deepEqual(validateToolPairing(toolBeforeAssistant), {
    valid: false,
    orphanToolCallIds: ['early-1'],
    unmatchedAssistantCallIds: ['early-1'],
  })

  // duplicate tool_call_id inside the same assistant message
  const sameAssistantDuplicate: Message[] = [
    { role: 'system', content: 'sys' },
    { role: 'user', content: '查状态' },
    {
      role: 'assistant',
      content: null,
      tool_calls: [
        { id: 'same-dup', type: 'function', function: { name: 'get_system_status', arguments: '{}' } },
        { id: 'same-dup', type: 'function', function: { name: 'get_system_status', arguments: '{}' } },
      ],
    },
    { role: 'tool', tool_call_id: 'same-dup', content: '{}' },
  ]
  assert.deepEqual(validateToolPairing(sameAssistantDuplicate), {
    valid: false,
    orphanToolCallIds: [],
    unmatchedAssistantCallIds: ['same-dup'],
  })

  // duplicate tool_call_id reused across two separate assistant turns
  const crossTurnDuplicate: Message[] = [
    { role: 'system', content: 'sys' },
    ...makeToolTurn('reused', '第 1 轮', '第 1 轮回答'),
    ...makeToolTurn('reused', '第 2 轮', '第 2 轮回答'),
  ]
  assert.deepEqual(validateToolPairing(crossTurnDuplicate), {
    valid: false,
    orphanToolCallIds: ['reused-call'],
    unmatchedAssistantCallIds: ['reused-call'],
  })

  // multi-tool assistant call missing one tool response & whitespace-only IDs
  const missingSecondTool: Message[] = [
    { role: 'system', content: 'sys' },
    {
      role: 'assistant',
      content: null,
      tool_calls: [
        { id: 'm1', type: 'function', function: { name: 'get_system_status', arguments: '{}' } },
        { id: 'm2', type: 'function', function: { name: 'get_system_status', arguments: '{}' } },
      ],
    },
    { role: 'tool', tool_call_id: 'm1', content: '{}' },
    { role: 'assistant', content: '少了一个工具结果' },
  ]
  assert.deepEqual(validateToolPairing(missingSecondTool), {
    valid: false,
    orphanToolCallIds: [],
    unmatchedAssistantCallIds: ['m2'],
  })
  assert.deepEqual(
    validateToolPairing([
      {
        role: 'assistant',
        content: null,
        tool_calls: [{ id: '   ', type: 'function', function: { name: 'get_system_status', arguments: '{}' } }],
      },
      { role: 'tool', tool_call_id: '   ', content: '{}' },
    ]),
    {
      valid: false,
      orphanToolCallIds: ['(missing)'],
      unmatchedAssistantCallIds: ['(missing)'],
    },
  )

  // multi-tool atomic group under extreme tiny maxChars (0 and -10) remains intact and idempotent
  const multiToolConversation: Message[] = [
    { role: 'system', content: 'SYSTEM_BASE' },
    { role: 'user', content: '第 1 轮：两次工具调用' },
    {
      role: 'assistant',
      content: null,
      tool_calls: [
        { id: 'g1-a', type: 'function', function: { name: 'get_system_status', arguments: '{}' } },
        { id: 'g1-b', type: 'function', function: { name: 'get_system_status', arguments: '{}' } },
      ],
    },
    { role: 'tool', tool_call_id: 'g1-a', content: '{"a":1}' },
    { role: 'tool', tool_call_id: 'g1-b', content: '{"b":2}' },
    { role: 'assistant', content: '第 1 轮结论' },
    { role: 'user', content: '第 2 轮：最新多工具组' },
    {
      role: 'assistant',
      content: null,
      tool_calls: [
        { id: 'g2-a', type: 'function', function: { name: 'get_system_status', arguments: '{}' } },
        { id: 'g2-b', type: 'function', function: { name: 'get_system_status', arguments: '{}' } },
      ],
    },
    { role: 'tool', tool_call_id: 'g2-a', content: '{"a":3}' },
    { role: 'tool', tool_call_id: 'g2-b', content: '{"b":4}' },
    { role: 'assistant', content: '第 2 轮结论' },
  ]
  for (const tinyBudget of [0, -10, 1]) {
    const first = pruneProtocolMessages(multiToolConversation, tinyBudget)
    assert.equal(first.droppedGroups, 1)
    assert.equal(validateToolPairing(first.messages).valid, true)
    assert.deepEqual(first.messages.map(m => m.role), ['system', 'user', 'assistant', 'tool', 'tool', 'assistant'])
    const repeated = pruneProtocolMessages(first.messages, tinyBudget)
    assert.equal(repeated.droppedGroups, 0)
    assert.deepEqual(repeated.messages, first.messages)
    assert.equal(repeated.estimatedChars, first.estimatedChars)
  }
  assert.throws(() => pruneProtocolMessages(multiToolConversation, Number.NaN), RangeError)
})

test('SessionStore drops oversized newest turn cleanly without skipping it, and redacts model_files even without fileTaskRedacted flag', () => {
  const store = new SessionStore({
    maxStoredTurns: 6,
    maxContextTurns: 4,
    maxHistoryChars: 50,
    approxCharsPerToken: 4,
  })
  store.commitTurn({
    turnId: 'small-1',
    createdAt: '2026-01-01T00:00:01.000Z',
    mode: 'model_chat',
    userText: '短问题',
    assistantText: '短回答',
  })
  store.commitTurn({
    turnId: 'huge-2',
    createdAt: '2026-01-01T00:00:02.000Z',
    mode: 'model_chat',
    userText: '超长输入：' + 'x'.repeat(80),
    assistantText: '超长回答：' + 'y'.repeat(80),
  })

  // Because the newest turn exceeds maxHistoryChars on its own, buildContext stops instead of skipping it to resurrect older turns.
  const ctx = store.buildContext()
  assert.equal(ctx.includedTurns, 0)
  assert.equal(ctx.droppedTurns, 2)
  assert.equal(ctx.estimatedChars, 0)
  assert.equal(ctx.estimatedTokens, 0)
  assert.deepEqual(ctx.messages, [])
  const snap = store.snapshot()
  assert.equal(snap.turnCount, 2)
  assert.equal(snap.estimatedChars, 0)

  // Even when fileTaskRedacted is omitted, mode === 'model_files' forces full redaction on commit.
  const fileStore = new SessionStore()
  fileStore.commitTurn({
    turnId: 'implicit-file-1',
    createdAt: '2026-01-01T00:00:03.000Z',
    mode: 'model_files',
    userText: '读取 private/secret.txt',
    assistantText: '正文内容 SECRET_IMPLICIT_9999',
  })
  const fileCtx = fileStore.buildContext()
  assert.equal(fileCtx.includedTurns, 1)
  assert.equal(fileCtx.droppedTurns, 0)
  assert.equal(fileCtx.messages[0]?.content, FILE_TASK_REDACTED_USER_NOTE)
  assert.equal(fileCtx.messages[1]?.content, FILE_TASK_REDACTED_ASSISTANT_NOTE)
  const serialized = JSON.stringify(fileCtx.messages)
  assert.equal(serialized.includes('secret.txt'), false)
  assert.equal(serialized.includes('SECRET_IMPLICIT_9999'), false)
})
