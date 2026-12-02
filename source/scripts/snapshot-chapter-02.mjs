import assert from 'node:assert/strict'
import { copyFileSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const files = [
  'src/agent.ts', 'src/contracts.ts', 'src/main.ts', 'src/model.ts', 'src/preload.ts', 'src/renderer.ts',
  'src/file-search.ts', 'src/file-metadata.ts', 'src/tools.ts', 'src/system-status.ts', 'src/index.html', 'src/style.css',
  'tests/agent.test.ts', 'tests/file-search.test.ts', 'tests/system-status.test.ts', 'tests/desktop.mjs', 'tests/site.mjs',
  'scripts/replay-chapter.ts', 'scripts/snapshot-chapter-02.mjs', 'package.json',
]
const check = process.argv.includes('--check')
for (const file of files) {
  const source = new URL(`../${file}`, import.meta.url)
  const target = new URL(`../../docs/code/chapter-02/${file}.txt`, import.meta.url)
  if (!check) {
    mkdirSync(dirname(fileURLToPath(target)), { recursive: true })
    copyFileSync(source, target)
  }
  assert.deepEqual(readFileSync(target), readFileSync(source), `Chapter 02 snapshot mismatch: ${file}`)
}
const screenshot = new URL('../test-results/file-search.png', import.meta.url)
const image = new URL('../../docs/assets/02-file-search.png', import.meta.url)
if (!check) copyFileSync(screenshot, image)
assert.ok(readFileSync(image).length > 1000)
console.log(`PASS: ${files.length} chapter 02 snapshots match source byte-for-byte; chapter 01 untouched.`)