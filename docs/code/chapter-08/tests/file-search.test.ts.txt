import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises'
import { rmSync } from 'node:fs'
import childProcess, { execFileSync } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import { getEventListeners } from 'node:events'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { parseSearchQuery, searchFiles, SEARCH_LIMITS } from '../src/file-search.ts'
import { hiddenFilter } from '../src/file-metadata.ts'

const signal = () => new AbortController().signal

test('filename-only matching, containment and bounded enumeration', async context => {
  const fixture = await mkdtemp(join(tmpdir(), 'assistant-search-'))
  context.after(() => rm(fixture, { recursive: true, force: true }))
  const root = join(fixture, 'scope')
  await mkdir(join(root, 'nested'), { recursive: true })
  await mkdir(join(root, '.hidden'))
  await mkdir(join(root, 'node_modules'))
  await mkdir(join(fixture, 'outside'))
  for (const name of ['Report.TXT', 'nested/report-draft.txt', '.report', '.hidden/report.txt', 'node_modules/report.txt', 'report.pem', 'report.key', 'id_rsa', 'id_ed25519', 'credentials.json', 'empty.bin']) {
    await writeFile(join(root, name), 'report appears in synthetic content only')
  }
  await writeFile(join(fixture, 'outside', 'report-secret.txt'), '')
  if (process.platform === 'win32') {
    await writeFile(join(root, 'report-hidden.txt'), '')
    execFileSync('attrib.exe', ['+H', join(root, 'report-hidden.txt')])
  }
  await symlink(join(fixture, 'outside'), join(root, 'linked'), process.platform === 'win32' ? 'junction' : 'dir')
  const exact = await searchFiles(root, 'REPORT.TXT', signal())
  assert.deepEqual(exact.paths, ['Report.TXT'])
  const matches = await searchFiles(root, 'report', signal())
  assert.deepEqual(matches.paths, ['Report.TXT', 'nested/report-draft.txt'])
  assert.equal(matches.partial, false)
  await writeFile(join(root, '\u5408\u6210\u62a5\u544a.txt'), '')
  assert.deepEqual((await searchFiles(root, '\u62a5\u544a', signal())).paths, ['\u5408\u6210\u62a5\u544a.txt'])
  for (const query of ['no-match', 'id_', 'credentials', 'synthetic']) {
    const empty = await searchFiles(root, query, signal())
    assert.deepEqual(empty.paths, [])
    assert.equal(empty.partial, false)
  }
  for (const [field, value, reason] of [['depth', 0, 'depth'], ['entries', 1, 'entries'], ['results', 1, 'results'], ['milliseconds', 0, 'time'], ['characters', 0, 'payload']] as const) {
    const bounded = await searchFiles(root, 'report', signal(), { ...SEARCH_LIMITS, [field]: value })
    assert.equal(bounded.partial, true)
    assert.ok(bounded.reasons.includes(reason))
  }
  await assert.rejects(searchFiles(join(fixture, 'missing'), 'report', signal()), /不可访问/)
  await assert.rejects(searchFiles(join(root, 'linked'), 'report', signal()), /已变化/)
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(searchFiles(root, 'report', controller.signal))
  const during = new AbortController()
  let ticks = 0
  await assert.rejects(searchFiles(root, 'report', during.signal, SEARCH_LIMITS, () => {
    if (++ticks === 4) during.abort()
    return ticks
  }))
  ticks = 0
  const broken = await searchFiles(root, 'report', signal(), SEARCH_LIMITS, () => {
    if (++ticks === 3) rmSync(root, { recursive: true, force: true })
    return 0
  })
  assert.ok(broken.ioErrors > 0)
  assert.equal(broken.partial, true)
  assert.ok(broken.reasons.includes('io'))
})

test('query parser rejects paths, expressions and extra-long input', () => {
  for (const query of ['', ' ', '.', '..', '../report', 'folder/report', 'folder\\report', 'C:report', '*.txt', '[abc]', 'x\ny', 'a'.repeat(129), null, {}]) {
    assert.throws(() => parseSearchQuery(query))
  }
  assert.equal(parseSearchQuery(' .txt '), '.txt')
})

test('Windows metadata helper fails closed and releases processes on cancellation and timeout', { skip: process.platform !== 'win32' }, async context => {
  const fixture = await mkdtemp(join(tmpdir(), 'assistant-metadata-'))
  await writeFile(join(fixture, 'report.txt'), 'synthetic fixture')
  const originalSpawn = childProcess.spawn
  const workers: Array<{ child: ChildProcess; closed: Promise<void> }> = []
  let mode: 'missing' | 'denied' | 'pending' = 'missing'
  context.mock.method(childProcess, 'spawn', () => {
    const code = mode === 'denied'
      ? "process.stdin.on('data', () => process.stdout.write('error\\n'))"
      : 'process.stdin.resume()'
    const child = originalSpawn(mode === 'missing' ? join(fixture, 'missing-worker.exe') : process.execPath, ['-e', code], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] })
    workers.push({ child, closed: new Promise(resolveClose => child.once('close', () => resolveClose())) })
    return child
  })
  syncBuiltinESMExports()
  const checkClosed = async () => {
    const worker = workers.at(-1)!
    await worker.closed
    assert.ok(worker.child.pid === undefined || worker.child.exitCode !== null || worker.child.signalCode !== null)
    assert.equal(worker.child.stdin?.destroyed, true)
    assert.equal(worker.child.stdout?.destroyed, true)
    assert.equal(worker.child.stdout?.listenerCount('data'), 0)
  }
  try {
    const controller = new AbortController()
    const unavailable = hiddenFilter(controller.signal)
    await assert.rejects(unavailable.check(join(fixture, 'report.txt')), /metadata/)
    unavailable.close()
    await checkClosed()
    assert.equal(getEventListeners(controller.signal, 'abort').length, 0)

    mode = 'denied'
    const denied = await searchFiles(fixture, 'report', signal())
    assert.deepEqual(denied.paths, [])
    assert.equal(denied.partial, true)
    assert.ok(denied.ioErrors > 0)
    assert.ok(denied.reasons.includes('io'))
    await checkClosed()

    mode = 'pending'
    const cancellation = new AbortController()
    const pending = hiddenFilter(cancellation.signal)
    const rejected = assert.rejects(pending.check(join(fixture, 'report.txt')), /metadata/)
    cancellation.abort()
    await rejected
    await checkClosed()
    assert.equal(getEventListeners(cancellation.signal, 'abort').length, 0)

    const timedOut = await searchFiles(fixture, 'report', signal(), { ...SEARCH_LIMITS, milliseconds: 100 })
    assert.deepEqual(timedOut.paths, [])
    assert.equal(timedOut.partial, true)
    assert.ok(timedOut.reasons.includes('time'))
    await checkClosed()
  } finally {
    context.mock.restoreAll()
    syncBuiltinESMExports()
    for (const worker of workers) worker.child.kill()
    await Promise.all(workers.map(worker => worker.closed))
    await rm(fixture, { recursive: true, force: true })
  }
})