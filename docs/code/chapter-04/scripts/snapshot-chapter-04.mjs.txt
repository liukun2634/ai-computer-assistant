import assert from 'node:assert/strict'
import { copyFileSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const files = [
  'src/agent.ts', 'src/contracts.ts', 'src/trace.ts', 'src/main.ts', 'src/model.ts', 'src/preload.ts', 'src/renderer.ts',
  'src/file-search.ts', 'src/file-metadata.ts', 'src/file-excerpt.ts', 'src/tools.ts', 'src/system-status.ts',
  'src/index.html', 'src/style.css',
  'tests/agent.test.ts', 'tests/trace.test.ts', 'tests/file-search.test.ts', 'tests/file-excerpt.test.ts', 'tests/system-status.test.ts',
  'tests/desktop.mjs', 'tests/site.mjs',
  'scripts/replay-chapter.ts', 'scripts/eval-agent.ts', 'scripts/snapshot-chapter-02.mjs', 'scripts/snapshot-chapter-03.mjs', 'scripts/snapshot-chapter-04.mjs', 'package.json',
]
const check = process.argv.includes('--check')
for (const file of files) {
  const source = new URL(`../${file}`, import.meta.url)
  const target = new URL(`../../docs/code/chapter-04/${file}.txt`, import.meta.url)
  if (!check) {
    mkdirSync(dirname(fileURLToPath(target)), { recursive: true })
    copyFileSync(source, target)
  }
  assert.deepEqual(readFileSync(target), readFileSync(source), `Chapter 04 snapshot mismatch: ${file}`)
}
const screenshot = new URL('../test-results/trace-eval.png', import.meta.url)
const image = new URL('../../docs/assets/04-trace-eval.png', import.meta.url)
if (!check) copyFileSync(screenshot, image)
const imageBytes = readFileSync(image)
assert.ok(imageBytes.length > 1000)
assert.deepEqual(imageBytes, readFileSync(screenshot), 'Chapter 04 screenshot mismatch')
console.log(`PASS: ${files.length} chapter 04 snapshots and screenshot match source byte-for-byte; chapters 01, 02 and 03 untouched.`)
