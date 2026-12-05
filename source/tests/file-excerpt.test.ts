import assert from 'node:assert/strict'
import childProcess, { execFileSync } from 'node:child_process'
import { lstat, mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { RecoverableToolError, TaskError } from '../src/contracts.ts'
import { EXCERPT_LIMITS, formatExcerptConfirmDetail, parseExcerptArgs, readFileExcerpt } from '../src/file-excerpt.ts'

const signal = () => new AbortController().signal

test('parseExcerptArgs separates recoverable range/type errors from fatal path/extra-field errors', () => {
  assert.deepEqual(parseExcerptArgs({ path: 'notes/report.txt', startLine: 1, lineCount: 20 }), {
    path: 'notes/report.txt',
    startLine: 1,
    lineCount: 20,
  })
  for (const recoverable of [
    { startLine: 1, lineCount: 10 },
    { path: 123, startLine: 1, lineCount: 10 },
    { path: 'report.txt', lineCount: 10 },
    { path: 'report.txt', startLine: 0, lineCount: 10 },
    { path: 'report.txt', startLine: 1.5, lineCount: 10 },
    { path: 'report.txt', startLine: 1 },
    { path: 'report.txt', startLine: 1, lineCount: 0 },
    { path: 'report.txt', startLine: 1, lineCount: EXCERPT_LIMITS.maxLines + 1 },
  ]) {
    assert.throws(() => parseExcerptArgs(recoverable as Record<string, unknown>), error => error instanceof RecoverableToolError)
  }
  for (const fatal of [
    { path: 'report.txt', startLine: 1, lineCount: 10, root: 'C:\\secret' },
    { path: '../secret.txt', startLine: 1, lineCount: 10 },
    { path: 'notes\\report.txt', startLine: 1, lineCount: 10 },
    { path: '/etc/passwd', startLine: 1, lineCount: 10 },
    { path: 'C:report.txt', startLine: 1, lineCount: 10 },
    { path: '', startLine: 1, lineCount: 10 },
    { path: 'report.txt\n', startLine: 1, lineCount: 10 },
    { path: '.env', startLine: 1, lineCount: 10 },
    { path: 'credentials.json', startLine: 1, lineCount: 10 },
    { path: 'node_modules/pkg/index.js', startLine: 1, lineCount: 10 },
    { path: '../secret.txt', startLine: 0, lineCount: 999 },
  ]) {
    assert.throws(() => parseExcerptArgs(fatal as Record<string, unknown>), error => error instanceof TaskError && !(error instanceof RecoverableToolError))
  }
})

test('readFileExcerpt handles line slices, 80-line and 8 KiB truncation, empty files and out-of-range recovery', async context => {
  const fixture = await mkdtemp(join(tmpdir(), 'assistant-excerpt-'))
  context.after(() => rm(fixture, { recursive: true, force: true }))
  const root = join(fixture, 'scope')
  await mkdir(join(root, 'notes'), { recursive: true })

  const sampleLines = Array.from({ length: 100 }, (_, i) => `第 ${i + 1} 行：合成报告内容`)
  await writeFile(join(root, 'notes', 'report.txt'), sampleLines.join('\r\n') + '\r\n', 'utf8')
  await writeFile(join(root, 'empty.txt'), '', 'utf8')
  await writeFile(join(root, 'long-lines.txt'), Array.from({ length: 10 }, (_, i) => `L${i + 1}:${'汉'.repeat(900)}`).join('\n'), 'utf8')
  await writeFile(join(root, 'single-huge-line.txt'), '中'.repeat(4000), 'utf8')

  const allowed = new Set(['notes/report.txt', 'empty.txt', 'long-lines.txt', 'single-huge-line.txt'])

  const slice = await readFileExcerpt(root, allowed, { path: 'notes/report.txt', startLine: 5, lineCount: 3 }, signal())
  assert.equal(slice.startLine, 5)
  assert.equal(slice.endLine, 7)
  assert.equal(slice.totalLines, 100)
  assert.equal(slice.truncated, true)
  assert.deepEqual(slice.reasons, ['lines'])
  assert.equal(slice.content, '第 5 行：合成报告内容\n第 6 行：合成报告内容\n第 7 行：合成报告内容')
  assert.equal(slice.byteLength, Buffer.byteLength(slice.content, 'utf8'))

  const cappedLines = await readFileExcerpt(root, allowed, { path: 'notes/report.txt', startLine: 1, lineCount: 80 }, signal())
  assert.equal(cappedLines.startLine, 1)
  assert.equal(cappedLines.endLine, 80)
  assert.equal(cappedLines.truncated, true)
  assert.deepEqual(cappedLines.reasons, ['lines'])

  const tail = await readFileExcerpt(root, allowed, { path: 'notes/report.txt', startLine: 96, lineCount: 10 }, signal())
  assert.equal(tail.startLine, 96)
  assert.equal(tail.endLine, 100)
  assert.equal(tail.truncated, false)
  assert.deepEqual(tail.reasons, [])

  const byBytes = await readFileExcerpt(root, allowed, { path: 'long-lines.txt', startLine: 1, lineCount: 10 }, signal())
  assert.equal(byBytes.truncated, true)
  assert.ok(byBytes.reasons.includes('bytes'))
  assert.ok(byBytes.byteLength <= EXCERPT_LIMITS.maxExcerptBytes)
  assert.ok(byBytes.endLine >= 1 && byBytes.endLine < 10)

  const singleHuge = await readFileExcerpt(root, allowed, { path: 'single-huge-line.txt', startLine: 1, lineCount: 1 }, signal())
  assert.equal(singleHuge.truncated, true)
  assert.deepEqual(singleHuge.reasons, ['bytes'])
  assert.ok(singleHuge.byteLength <= EXCERPT_LIMITS.maxExcerptBytes)
  assert.equal(Buffer.byteLength(singleHuge.content, 'utf8'), singleHuge.byteLength)
  assert.equal(singleHuge.content.includes('\uFFFD'), false)

  const empty = await readFileExcerpt(root, allowed, { path: 'empty.txt', startLine: 1, lineCount: 10 }, signal())
  assert.deepEqual(empty, {
    path: 'empty.txt',
    startLine: 1,
    endLine: 0,
    totalLines: 0,
    truncated: false,
    reasons: [],
    byteLength: 0,
    content: '',
  })

  await assert.rejects(
    readFileExcerpt(root, allowed, { path: 'notes/report.txt', startLine: 101, lineCount: 5 }, signal()),
    error => error instanceof RecoverableToolError && error.code === 'LINE_OUT_OF_RANGE',
  )
})

test('readFileExcerpt fatally rejects unallowed siblings, oversized, binary, invalid UTF-8, links, hidden and cancelled reads', async context => {
  const fixture = await mkdtemp(join(tmpdir(), 'assistant-excerpt-sec-'))
  context.after(() => rm(fixture, { recursive: true, force: true }))
  const root = join(fixture, 'scope')
  const outside = join(fixture, 'outside')
  await mkdir(root, { recursive: true })
  await mkdir(outside, { recursive: true })

  await writeFile(join(root, 'allowed.txt'), 'ok\n', 'utf8')
  await writeFile(join(root, 'sibling.txt'), 'not returned by search\n', 'utf8')
  await writeFile(join(root, 'oversized.txt'), Buffer.alloc(EXCERPT_LIMITS.maxFileBytes + 1, 0x61))
  await writeFile(join(root, 'binary.bin'), Buffer.from([0x61, 0x00, 0x62]))
  await writeFile(join(root, 'invalid-utf8.txt'), Buffer.from([0xff, 0xfe, 0xfd]))
  await writeFile(join(root, '.env'), 'SECRET=synthetic')
  await writeFile(join(outside, 'escape.txt'), 'outside text')
  await symlink(outside, join(root, 'linked'), process.platform === 'win32' ? 'junction' : 'dir')

  if (process.platform === 'win32') {
    await writeFile(join(root, 'hidden.txt'), 'hidden content')
    execFileSync('attrib.exe', ['+H', join(root, 'hidden.txt')])
  }

  const isFatal = (error: unknown) => error instanceof TaskError && !(error instanceof RecoverableToolError)

  await assert.rejects(
    readFileExcerpt(root, new Set(['allowed.txt']), { path: 'sibling.txt', startLine: 1, lineCount: 10 }, signal()),
    isFatal,
  )
  await assert.rejects(
    readFileExcerpt(root, new Set(['oversized.txt']), { path: 'oversized.txt', startLine: 1, lineCount: 10 }, signal()),
    isFatal,
  )
  await assert.rejects(
    readFileExcerpt(root, new Set(['binary.bin']), { path: 'binary.bin', startLine: 1, lineCount: 10 }, signal()),
    isFatal,
  )
  await assert.rejects(
    readFileExcerpt(root, new Set(['invalid-utf8.txt']), { path: 'invalid-utf8.txt', startLine: 1, lineCount: 10 }, signal()),
    isFatal,
  )
  await assert.rejects(
    readFileExcerpt(root, new Set(['linked/escape.txt']), { path: 'linked/escape.txt', startLine: 1, lineCount: 10 }, signal()),
    isFatal,
  )
  await assert.rejects(
    readFileExcerpt(root, new Set(['.env']), { path: '.env', startLine: 1, lineCount: 10 }, signal()),
    isFatal,
  )
  await assert.rejects(
    readFileExcerpt(join(root, 'linked'), new Set(['escape.txt']), { path: 'escape.txt', startLine: 1, lineCount: 10 }, signal()),
    isFatal,
  )
  if (process.platform === 'win32') {
    await assert.rejects(
      readFileExcerpt(root, new Set(['hidden.txt']), { path: 'hidden.txt', startLine: 1, lineCount: 10 }, signal()),
      isFatal,
    )
  }

  const aborted = new AbortController()
  aborted.abort()
  await assert.rejects(
    readFileExcerpt(root, new Set(['allowed.txt']), { path: 'allowed.txt', startLine: 1, lineCount: 5 }, aborted.signal),
  )
})

test('readFileExcerpt fails closed when Windows metadata worker is unavailable', { skip: process.platform !== 'win32' }, async context => {
  const fixture = await mkdtemp(join(tmpdir(), 'assistant-excerpt-meta-'))
  await writeFile(join(fixture, 'report.txt'), 'synthetic line\n', 'utf8')
  const originalSpawn = childProcess.spawn
  context.mock.method(childProcess, 'spawn', () =>
    originalSpawn(process.execPath, ['-e', "process.stdin.on('data', () => process.stdout.write('error\\n'))"], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] }),
  )
  syncBuiltinESMExports()
  try {
    await assert.rejects(
      readFileExcerpt(fixture, new Set(['report.txt']), { path: 'report.txt', startLine: 1, lineCount: 5 }, signal()),
      error => error instanceof TaskError && !(error instanceof RecoverableToolError),
    )
  } finally {
    context.mock.restoreAll()
    syncBuiltinESMExports()
    await rm(fixture, { recursive: true, force: true })
  }
})

test('readFileExcerpt enforces post-open fstat and streaming growth limits and always closes handles', async context => {
  const fixture = await mkdtemp(join(tmpdir(), 'assistant-excerpt-growth-'))
  context.after(() => rm(fixture, { recursive: true, force: true }))
  await writeFile(join(fixture, 'small.txt'), 'ok\n', 'utf8')
  const limits = { ...EXCERPT_LIMITS, maxFileBytes: 64 }
  const isFatal = (error: unknown) => error instanceof TaskError && !(error instanceof RecoverableToolError)

  let closedAfterFstat = false
  await assert.rejects(
    readFileExcerpt(
      fixture,
      new Set(['small.txt']),
      { path: 'small.txt', startLine: 1, lineCount: 5 },
      signal(),
      limits,
      (async () => ({
        async stat() { return { isFile: () => true, size: 65 } },
        async read() { throw new Error('should not read after fstat rejection') },
        async close() { closedAfterFstat = true },
      })) as unknown as typeof import('node:fs/promises').open,
    ),
    isFatal,
  )
  assert.equal(closedAfterFstat, true)

  let closedAfterGrowth = false
  let readCount = 0
  await assert.rejects(
    readFileExcerpt(
      fixture,
      new Set(['small.txt']),
      { path: 'small.txt', startLine: 1, lineCount: 5 },
      signal(),
      limits,
      (async () => ({
        async stat() { return { isFile: () => true, size: 10 } },
        async read(buffer: Buffer) {
          readCount++
          const bytes = readCount === 1 ? 40 : 30
          buffer.fill(0x61, 0, bytes)
          return { bytesRead: bytes, buffer }
        },
        async close() { closedAfterGrowth = true },
      })) as unknown as typeof import('node:fs/promises').open,
    ),
    isFatal,
  )
  assert.equal(readCount, 2)
  assert.equal(closedAfterGrowth, true)
})

test('readFileExcerpt fatally rejects post-open handle identity mismatch and closes handle', async context => {
  const fixture = await mkdtemp(join(tmpdir(), 'assistant-excerpt-identity-'))
  context.after(() => rm(fixture, { recursive: true, force: true }))
  const targetFile = join(fixture, 'target.txt')
  await writeFile(targetFile, 'ok\n', 'utf8')
  const beforeStats = await lstat(targetFile)
  const mutatedIno = beforeStats.ino === 1 ? 2 : 1
  assert.notEqual(mutatedIno, beforeStats.ino)

  let readCalled = false
  let closed = false
  await assert.rejects(
    readFileExcerpt(
      fixture,
      new Set(['target.txt']),
      { path: 'target.txt', startLine: 1, lineCount: 5 },
      signal(),
      EXCERPT_LIMITS,
      (async () => ({
        async stat() {
          return {
            isFile: () => true,
            size: beforeStats.size,
            dev: beforeStats.dev,
            ino: mutatedIno,
          }
        },
        async read() {
          readCalled = true
          throw new Error('should not read after file identity mismatch')
        },
        async close() {
          closed = true
        },
      })) as unknown as typeof import('node:fs/promises').open,
    ),
    error => error instanceof TaskError && !(error instanceof RecoverableToolError) && error.stopReason === 'tool_error',
  )
  assert.equal(readCalled, false)
  assert.equal(closed, true)
})

test('formatExcerptConfirmDetail truncates long previews on valid JSON escape boundaries', () => {
  const content = `${'a'.repeat(30)}\n\u001b"😀${'汉'.repeat(20)}`
  const detail = formatExcerptConfirmDetail({
    path: 'notes/long.txt',
    startLine: 1,
    endLine: 2,
    totalLines: 2,
    truncated: false,
    reasons: [],
    byteLength: Buffer.byteLength(content, 'utf8'),
    content,
  }, 40)
  const previewLine = detail.split('\n').at(-1)!
  assert.ok(previewLine.includes('…（预览已按 40 字符截断'))
  assert.ok(detail.includes(`正文字节：${Buffer.byteLength(content, 'utf8')} 字节`))
  const jsonPrefix = previewLine.split('…')[0]!
  assert.ok(jsonPrefix.length <= 40)
  const parsed = JSON.parse(jsonPrefix) as string
  assert.ok(content.startsWith(parsed))
  assert.equal(parsed.includes('\uFFFD'), false)
})
