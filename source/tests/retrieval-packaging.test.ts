import assert from 'node:assert/strict'
import childProcess, { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { lstat, mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { RecoverableToolError, TaskError } from '../src/contracts.ts'
import {
  CONTENT_SEARCH_LIMITS,
  formatContentSearchConfirmDetail,
  parseContentQuery,
  searchFileContent,
} from '../src/content-search.ts'
import { parseToolCall } from '../src/tools.ts'
import {
  assembleReleaseBundle,
  BUNDLE_WHITELIST,
  HONEST_BUNDLE_NOTICE,
  THIRD_PARTY_LICENSE_PACKAGES,
} from '../scripts/package-bundle.mjs'

const sourceRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const signal = () => new AbortController().signal

test('parseContentQuery and search_file_content parser separate recoverable errors from fatal control/extra-field errors', () => {
  assert.equal(parseContentQuery('timeout'), 'timeout')
  assert.equal(parseContentQuery('  port: 8443  '), 'port: 8443')
  assert.equal(parseContentQuery('ab'), 'ab')
  assert.equal(parseContentQuery('中文关键词'), '中文关键词')
  assert.equal(parseContentQuery('a'.repeat(128)), 'a'.repeat(128))

  for (const recoverable of [null, undefined, 42, {}, [], '', '   ', '\u3000\u3000', 'a', ' a ', 'x'.repeat(129)]) {
    assert.throws(
      () => parseContentQuery(recoverable),
      error => error instanceof RecoverableToolError && error.code === 'INVALID_CONTENT_QUERY',
    )
  }

  for (const fatal of ['timeout\n', 'foo\rbar', 'foo\x00bar', 'foo\x1bbar', '\x7fab', 'a\tb']) {
    assert.throws(
      () => parseContentQuery(fatal),
      error => error instanceof TaskError && !(error instanceof RecoverableToolError) && error.stopReason === 'invalid_tool_call',
    )
  }

  assert.throws(
    () => parseToolCall('search_file_content', '{}', true),
    error => error instanceof RecoverableToolError && error.code === 'MISSING_ARGUMENT',
  )
  for (const extraArgs of [
    '{"query":"timeout","root":"C:\\\\"}',
    '{"query":"timeout","path":"config/app.ini"}',
    '{"query":"timeout","extra":1}',
  ]) {
    assert.throws(
      () => parseToolCall('search_file_content', extraArgs, true),
      error => error instanceof TaskError && !(error instanceof RecoverableToolError) && error.stopReason === 'invalid_tool_call',
    )
  }
  assert.throws(
    () => parseToolCall('search_file_content', '{"query":"timeout"}', false),
    error => error instanceof TaskError && !(error instanceof RecoverableToolError) && error.stopReason === 'invalid_tool_call',
  )
  assert.deepEqual(parseToolCall('search_file_content', '{"query":"timeout"}', true).args, { query: 'timeout' })
})

test('searchFileContent matches case-insensitively with line numbers, skips binary/invalid-UTF8/oversized/links/hidden/sensitive files, and enforces all bounds', async context => {
  const fixture = await mkdtemp(join(tmpdir(), 'assistant-content-search-'))
  context.after(() => rm(fixture, { recursive: true, force: true }))
  const root = join(fixture, 'scope')
  const outside = join(fixture, 'outside')
  await mkdir(join(root, 'config'), { recursive: true })
  await mkdir(join(root, 'nested', 'deep'), { recursive: true })
  await mkdir(join(root, '.hidden-dir'), { recursive: true })
  await mkdir(join(root, 'node_modules', 'pkg'), { recursive: true })
  await mkdir(outside, { recursive: true })

  await writeFile(join(root, 'config', 'app.ini'), [
    '# synthetic config',
    'REQUEST_TIMEOUT_MS=4500',
    'listen_port=8443',
    'retry_timeout_ms=1200',
  ].join('\r\n') + '\r\n', 'utf8')
  const longLine = `${'前缀😀'.repeat(35)}TIMEOUT_TARGET_KEY=9999${'后缀汉'.repeat(35)}`
  await writeFile(join(root, 'nested', 'deep', 'notes.txt'), `alpha\n${longLine}\n`, 'utf8')
  await writeFile(join(root, 'empty.txt'), '', 'utf8')

  // Skipped binary / invalid UTF-8 / oversized (>256 KiB)
  await writeFile(join(root, 'binary.dat'), Buffer.from('timeout\x00binary'))
  await writeFile(join(root, 'invalid-utf8.txt'), Buffer.concat([Buffer.from('timeout '), Buffer.from([0xff, 0xfe, 0xfd])]))
  await writeFile(join(root, 'oversized.txt'), Buffer.concat([Buffer.from('timeout\n'), Buffer.alloc(CONTENT_SEARCH_LIMITS.maxFileBytes + 32, 0x61)]))

  // Excluded hidden / sensitive / node_modules / symlink
  await writeFile(join(root, '.env'), 'timeout=secret_env_never_match')
  await writeFile(join(root, '.hidden-dir', 'a.txt'), 'timeout=hidden_dir_never_match')
  await writeFile(join(root, 'node_modules', 'pkg', 'index.js'), 'const timeout = 1')
  await writeFile(join(root, 'credentials.json'), '{"timeout":"secret"}')
  await writeFile(join(root, 'secrets.yaml'), 'timeout: secret')
  await writeFile(join(root, 'id_rsa'), 'timeout private key')
  await writeFile(join(root, 'cert.pem'), 'timeout pem')
  await writeFile(join(outside, 'escape.txt'), 'timeout outside')
  await symlink(outside, join(root, 'linked'), process.platform === 'win32' ? 'junction' : 'dir')

  if (process.platform === 'win32') {
    await writeFile(join(root, 'win-hidden.txt'), 'timeout hidden windows file')
    execFileSync('attrib.exe', ['+H', join(root, 'win-hidden.txt')])
  }

  const found = await searchFileContent(root, 'timeout', signal())
  assert.equal(found.query, 'timeout')
  assert.equal(found.partial, false)
  assert.deepEqual(found.reasons, [])
  assert.equal(found.ioErrors, 0)
  assert.equal(found.scannedFiles, 3)
  assert.equal(found.skippedBinaryOrLarge, 3)
  assert.deepEqual(
    found.matches.map(item => ({ path: item.path, line: item.line })),
    [
      { path: 'config/app.ini', line: 2 },
      { path: 'config/app.ini', line: 4 },
      { path: 'nested/deep/notes.txt', line: 2 },
    ],
  )
  assert.equal(found.matches[0]!.snippet, 'REQUEST_TIMEOUT_MS=4500')
  const centered = found.matches[2]!.snippet
  assert.ok(centered.length <= CONTENT_SEARCH_LIMITS.maxSnippetChars)
  assert.ok(centered.includes('TIMEOUT_TARGET_KEY=9999'))
  assert.equal(centered.includes('\uFFFD'), false)
  assert.equal(Buffer.from(centered, 'utf8').toString('utf8'), centered)

  // Verify each partial limit reason: depth, files, matches, payload, time
  for (const [field, value, expectedReason] of [
    ['depth', 0, 'depth'],
    ['maxScannedFiles', 1, 'files'],
    ['maxMatches', 1, 'matches'],
    ['maxPayloadChars', 20, 'payload'],
    ['milliseconds', 0, 'time'],
  ] as const) {
    const bounded = await searchFileContent(root, 'timeout', signal(), { ...CONTENT_SEARCH_LIMITS, [field]: value })
    assert.equal(bounded.partial, true, `expected partial=true for ${field}`)
    assert.ok(bounded.reasons.includes(expectedReason), `expected reason ${expectedReason} for ${field}, got ${bounded.reasons.join(',')}`)
  }

  // Symlinked root and missing root fail fatally
  await assert.rejects(searchFileContent(join(root, 'linked'), 'timeout', signal()), /已变化/)
  await assert.rejects(searchFileContent(join(fixture, 'missing'), 'timeout', signal()), /不可访问/)

  // Pre-aborted and mid-scan cancellation
  const preAborted = new AbortController()
  preAborted.abort()
  await assert.rejects(searchFileContent(root, 'timeout', preAborted.signal))

  const midAbort = new AbortController()
  let ticks = 0
  await assert.rejects(
    searchFileContent(root, 'timeout', midAbort.signal, CONTENT_SEARCH_LIMITS, () => {
      if (++ticks === 3) midAbort.abort()
      return ticks
    }),
  )
})

test('searchFileContent fails closed on post-open ino mismatch and closes handle without reading', async context => {
  const fixture = await mkdtemp(join(tmpdir(), 'assistant-content-ino-'))
  context.after(() => rm(fixture, { recursive: true, force: true }))
  const targetFile = join(fixture, 'config.ini')
  await writeFile(targetFile, 'timeout=3000\n', 'utf8')
  const beforeStats = await lstat(targetFile)
  const mutatedIno = beforeStats.ino === 1 ? 2 : 1

  let readCalled = false
  let closed = false
  const result = await searchFileContent(
    fixture,
    'timeout',
    signal(),
    CONTENT_SEARCH_LIMITS,
    () => 0,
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
        throw new Error('should not read after ino mismatch')
      },
      async close() {
        closed = true
      },
    })) as unknown as typeof import('node:fs/promises').open,
  )

  assert.equal(readCalled, false)
  assert.equal(closed, true)
  assert.deepEqual(result.matches, [])
  assert.equal(result.scannedFiles, 0)
  assert.equal(result.partial, true)
  assert.equal(result.ioErrors, 1)
  assert.ok(result.reasons.includes('io'))
})

test('searchFileContent fails closed when Windows hidden metadata worker is unavailable', { skip: process.platform !== 'win32' }, async context => {
  const fixture = await mkdtemp(join(tmpdir(), 'assistant-content-meta-'))
  await writeFile(join(fixture, 'config.ini'), 'timeout=3000\n', 'utf8')
  const originalSpawn = childProcess.spawn
  context.mock.method(childProcess, 'spawn', () =>
    originalSpawn(process.execPath, ['-e', "process.stdin.on('data', () => process.stdout.write('error\\n'))"], {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'ignore'],
    }),
  )
  syncBuiltinESMExports()
  try {
    const result = await searchFileContent(fixture, 'timeout', signal())
    assert.deepEqual(result.matches, [])
    assert.equal(result.partial, true)
    assert.ok(result.ioErrors > 0)
    assert.ok(result.reasons.includes('io'))
  } finally {
    context.mock.restoreAll()
    syncBuiltinESMExports()
    await rm(fixture, { recursive: true, force: true })
  }
})

test('formatContentSearchConfirmDetail truncates cleanly on valid Unicode and JSON escape boundaries without absolute paths', () => {
  const result = {
    query: 'timeout',
    matches: [
      { path: 'config/service.ini', line: 12, snippet: `key="value"\\😀\n${'汉'.repeat(40)}` },
      { path: 'config/backup.ini', line: 28, snippet: `timeout=5000\\"${'a'.repeat(50)}` },
    ],
    scannedFiles: 8,
    skippedBinaryOrLarge: 2,
    partial: true,
    reasons: ['matches' as const],
    ioErrors: 0,
  }
  const detail = formatContentSearchConfirmDetail(result, 80)
  assert.ok(detail.includes('命中数：2 条'))
  assert.ok(detail.includes('已扫描文件：8 个'))
  assert.ok(detail.includes('截断状态：是（matches）'))
  assert.equal(detail.includes(homedir()), false)
  const previewLine = detail.split('\n').at(-1)!
  assert.ok(previewLine.includes('…（预览已按 80 字符截断，待回传结果共'))
  const jsonPrefix = previewLine.split('…')[0]!
  assert.ok(jsonPrefix.length <= 80)
  const parsed = JSON.parse(jsonPrefix) as string
  assert.ok(parsed.includes('config/service.ini'))
  assert.equal(parsed.includes('\uFFFD'), false)
  assert.equal(Buffer.from(parsed, 'utf8').toString('utf8'), parsed)
})

test('assembleReleaseBundle produces a verified whitelist bundle, rejects tampered checksums, and refuses failed preflight', async context => {
  const tempDir = await mkdtemp(join(tmpdir(), 'assistant-bundle-test-'))
  context.after(() => rm(tempDir, { recursive: true, force: true }))
  const outDir = join(tempDir, 'bundle')

  const assembled = assembleReleaseBundle({ sourceRoot, outDir })
  assert.equal(assembled.ok, true)
  assert.equal(assembled.mode, 'assemble')
  assert.equal(assembled.notice, HONEST_BUNDLE_NOTICE)
  assert.equal(assembled.files.length, BUNDLE_WHITELIST.length + 2)

  for (const relPath of [...BUNDLE_WHITELIST, 'package.json', 'THIRD_PARTY_NOTICES.txt', 'SHA256SUMS.txt']) {
    assert.equal(existsSync(join(outDir, relPath)), true, `missing expected bundle file: ${relPath}`)
  }
  for (const forbidden of ['.env', 'tests', 'test-results', 'node_modules', 'src', 'package-lock.json']) {
    assert.equal(existsSync(join(outDir, forbidden)), false, `bundle must not include ${forbidden}`)
  }

  const bundlePkg = JSON.parse(readFileSync(join(outDir, 'package.json'), 'utf8')) as Record<string, unknown>
  assert.equal('devDependencies' in bundlePkg, false)
  assert.deepEqual(bundlePkg.scripts, { start: 'electron .' })
  assert.deepEqual(Object.keys(bundlePkg.dependencies as Record<string, string>).sort(), ['lucide', 'openai'])

  const notices = readFileSync(join(outDir, 'THIRD_PARTY_NOTICES.txt'), 'utf8')
  for (const pkgName of THIRD_PARTY_LICENSE_PACKAGES) {
    assert.ok(notices.includes(`Package: ${pkgName}@`), `THIRD_PARTY_NOTICES.txt missing ${pkgName}`)
  }

  const verified = assembleReleaseBundle({ sourceRoot, outDir, checkOnly: true })
  assert.equal(verified.ok, true)
  assert.equal(verified.mode, 'verify')
  assert.equal(verified.files.length, assembled.files.length)

  // Tampering with SHA256SUMS.txt must fail verify
  const sumsPath = join(outDir, 'SHA256SUMS.txt')
  const originalSums = readFileSync(sumsPath, 'utf8')
  await writeFile(sumsPath, originalSums.replace(/[0-9a-f]{64}/, '0'.repeat(64)), 'utf8')
  assert.throws(() => assembleReleaseBundle({ sourceRoot, outDir, checkOnly: true }), /SHA-256 mismatch/)
  await writeFile(sumsPath, originalSums, 'utf8')

  // Injecting a forbidden .env file must fail verify
  await writeFile(join(outDir, '.env'), 'ASSISTANT_API_KEY=synthetic', 'utf8')
  assert.throws(() => assembleReleaseBundle({ sourceRoot, outDir, checkOnly: true }), /forbidden/)
  await rm(join(outDir, '.env'))

  // Failed preflight on incomplete sourceRoot must refuse packaging
  const brokenSource = join(tempDir, 'broken-source')
  const brokenOut = join(tempDir, 'broken-bundle')
  await mkdir(brokenSource, { recursive: true })
  assert.throws(() => assembleReleaseBundle({ sourceRoot: brokenSource, outDir: brokenOut }), /Preflight checks failed/)
  assert.equal(existsSync(brokenOut), false)
})
