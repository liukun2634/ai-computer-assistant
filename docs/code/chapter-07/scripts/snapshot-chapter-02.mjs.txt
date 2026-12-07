import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'

// Chapter 02 snapshots and screenshot are frozen at baseline commit 511b72d.
// This script verifies the frozen artifacts read-only and never overwrites them from source/.
const frozenFiles = {
  'src/agent.ts': 'd6c2a0c3ffa93ad9bbcc556c9353a8bdc071f5e7a1d06d5148ebc84cd3c71b31',
  'src/contracts.ts': '5638031c3696524e05ba06b777c510b49dd75e2eaf12c287c8d3843f2c9ca3aa',
  'src/main.ts': 'edcfc2d92a08c047a3c04af54c01356cac9c3f96119f6990c6f1c4317f5fe2f6',
  'src/model.ts': '2d1c1726f46f2549b0f1b343dff8d16a5eb113cd8252d05081c17c5cc320f1e9',
  'src/preload.ts': '7a1fdd3fd23244926d1f11bc64f3e739a03b82f5920ff90738efb52d589ca778',
  'src/renderer.ts': '726cefd0ec71b4c8a34853c7c159d99f43a4a1dd29aead497457a70336eebc42',
  'src/file-search.ts': '3ca0dd55685fa6271bcd41776c0d90f758e69b20cf23ce42d2f2f155052d169a',
  'src/file-metadata.ts': '34f061023dfaec26d85f4cedd37a3cae51486721f44ea9dccdbfd3293302426f',
  'src/tools.ts': 'dc5e9d27fcd52bc3f0c5a4a15a15ad248cb5e499167685effedd0ee2c44dbb5a',
  'src/system-status.ts': 'f284680ebdb0927033ae1789408e5d810f7d7784b9c9c0a50637606dd7b7ec8c',
  'src/index.html': 'b8b8d359fca9f74b38a4b85a9162a55903663905020851054f2ed3a9bc89b5eb',
  'src/style.css': '16d3dc284c74c081bf9b5669dc3dab5b7e2f4e3a790d521567697f31a6ed7374',
  'tests/agent.test.ts': 'ac4419d0892f1d30feff7b7208af22bb72f2fd4e4c452862494ec7453c9c3234',
  'tests/file-search.test.ts': '9e085ff72a9f2cfa0af435df302f1f3e02ebb0342c63d6b33688cbe1aa198c85',
  'tests/system-status.test.ts': '9d69b532c980806747b36f41ac44caa92c3b380ab052ec7632e2c27e79926f07',
  'tests/desktop.mjs': 'a8f279c6fbd1128878d3c1887cb3f5f4867d101074d0d5dac60aafc87026abf1',
  'tests/site.mjs': 'ff49749aa7a590123331ae95b46a3241e7a038ee31a51ccf5588e98a5769d48d',
  'scripts/replay-chapter.ts': '3e4faacb57b609ac7d7e924d99cc9a6b23ce24bc87a4ffa025f2b4c692c11212',
  'scripts/snapshot-chapter-02.mjs': '11c4d676fe56a35ac1c93e2d6977157ffd620d2ca8b4ec13c5a1421b3121cc32',
  'package.json': '8dde143989a1ae6fea818d22093aba83fedaacf00685b02fef65f7036d3687a5',
}
const frozenImage = {
  bytes: 78210,
  sha256: '718d5ca0905054edcfbbcbd370ca7f72b4fc7f7b228a07b24461ecbb9dd7c5b6',
}

const entries = Object.entries(frozenFiles)
for (const [file, expectedSha256] of entries) {
  const target = new URL(`../../docs/code/chapter-02/${file}.txt`, import.meta.url)
  const normalized = readFileSync(target, 'utf8').replaceAll('\r\n', '\n')
  const actualSha256 = createHash('sha256').update(normalized).digest('hex')
  assert.equal(actualSha256, expectedSha256, `Frozen chapter 02 snapshot mismatch: ${file}`)
}
const image = readFileSync(new URL('../../docs/assets/02-file-search.png', import.meta.url))
assert.equal(image.length, frozenImage.bytes, 'Frozen chapter 02 screenshot size mismatch')
assert.equal(createHash('sha256').update(image).digest('hex'), frozenImage.sha256, 'Frozen chapter 02 screenshot hash mismatch')
console.log(`PASS: ${entries.length} frozen chapter 02 snapshots and screenshot match baseline 511b72d; no files written.`)