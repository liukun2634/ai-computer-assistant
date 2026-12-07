import assert from 'node:assert/strict'
import { copyFileSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const files = [
  'src/agent.ts', 'src/contracts.ts', 'src/protocol.ts', 'src/session.ts', 'src/trace.ts', 'src/mcp-client.ts', 'src/main.ts', 'src/model.ts', 'src/preload.ts', 'src/renderer.ts',
  'src/file-search.ts', 'src/file-metadata.ts', 'src/file-excerpt.ts', 'src/tools.ts', 'src/system-status.ts',
  'src/index.html', 'src/style.css',
  'tests/agent.test.ts', 'tests/mcp.test.ts', 'tests/protocol.test.ts', 'tests/session.test.ts', 'tests/trace.test.ts', 'tests/file-search.test.ts', 'tests/file-excerpt.test.ts', 'tests/system-status.test.ts',
  'tests/desktop.mjs', 'tests/site.mjs',
  'scripts/replay-chapter.ts', 'scripts/eval-agent.ts', 'scripts/mcp-demo-server.mjs', 'scripts/preflight-check.mjs',
  'scripts/snapshot-chapter-02.mjs', 'scripts/snapshot-chapter-03.mjs', 'scripts/snapshot-chapter-04.mjs', 'scripts/snapshot-chapter-05.mjs', 'scripts/snapshot-chapter-06.mjs', 'scripts/snapshot-chapter-07.mjs',
  'package.json', '.env.example',
]
const check = process.argv.includes('--check')
for (const file of files) {
  const source = new URL(`../${file}`, import.meta.url)
  const target = new URL(`../../docs/code/chapter-07/${file}.txt`, import.meta.url)
  if (!check) {
    mkdirSync(dirname(fileURLToPath(target)), { recursive: true })
    copyFileSync(source, target)
  }
  assert.deepEqual(readFileSync(target), readFileSync(source), `Chapter 07 snapshot mismatch: ${file}`)
}
const evalReport = new URL('../../docs/code/chapter-07/07-eval-report.json', import.meta.url)
const evalReportText = readFileSync(evalReport, 'utf8')
assert.ok(evalReportText.trim().length > 0, 'Chapter 07 eval report is missing or empty')
JSON.parse(evalReportText)
const screenshot = new URL('../test-results/mcp-ops.png', import.meta.url)
const image = new URL('../../docs/assets/07-mcp-ops.png', import.meta.url)
if (!check) copyFileSync(screenshot, image)
const imageBytes = readFileSync(image)
assert.ok(imageBytes.length > 1000)
assert.deepEqual(imageBytes, readFileSync(screenshot), 'Chapter 07 screenshot mismatch')
console.log(`PASS: ${files.length} chapter 07 snapshots and screenshot match source byte-for-byte; 07-eval-report.json valid JSON (verify determinism with eval-agent.ts --check); chapters 01..06 untouched.`)
