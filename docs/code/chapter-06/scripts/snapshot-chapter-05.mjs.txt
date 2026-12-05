import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'

// Chapter 05 snapshots, eval report and screenshot are frozen at baseline commit a5a7bb4.
// This script verifies the frozen artifacts read-only and never overwrites them from source/.
const frozenFiles = {
  'src/agent.ts': '0d4c2267923d5d53166fc5279eb12930987fb82b1e85540efc37e1d893a4b941',
  'src/contracts.ts': '4c4a138155b29dca49d7e524d6096347c635b3d71bb9195676f88bd839eeb32e',
  'src/session.ts': '296a98565bd71f423b71f1670b4c4b732655bf294183c19890ed1faf330c9fd9',
  'src/trace.ts': '9489031c52a72b50049385f513b42948cdc537ae5db9e0f6e1a7532e06fd47b6',
  'src/main.ts': '4817c6b684a298b2b654437530a0e5e5e5da333a70a39fdd9050d47cbe417aa7',
  'src/model.ts': '1fc81691ee4539acbd44cd70cbbd6f33db16d6109699047b01210f2e6be51dae',
  'src/preload.ts': '78576ad33ba778e3328916008aa4c6b910858e428b33c73c80a8f00b0e1f3557',
  'src/renderer.ts': '1f1201d842a9b9fe232485ca06c06280935ef0e95a0d8b63ffb9cd0cd27b70b2',
  'src/file-search.ts': 'b99a5c2005c168a88d22518430321c96a8543660e3e90d1ab5f3904a99d4939e',
  'src/file-metadata.ts': '34f061023dfaec26d85f4cedd37a3cae51486721f44ea9dccdbfd3293302426f',
  'src/file-excerpt.ts': '2dd1e7255dd096211dbae74bf0331a8bd02e42768239e170a40988a7de097fd2',
  'src/tools.ts': 'b67db552041545869df9b6ed18b3c4f9b4abf459cdf415069fd1b59ce9ff0552',
  'src/system-status.ts': 'f284680ebdb0927033ae1789408e5d810f7d7784b9c9c0a50637606dd7b7ec8c',
  'src/index.html': '54aa2c8006ad98ffa66a66f93a78d8aa1c518fe81f72d78518080c7f3f36d5cd',
  'src/style.css': '6f781ecd606328869cc5cc6be0f27551af63804e7cbef67ccebc40981e45ab1e',
  'tests/agent.test.ts': 'a4a7a9dc8bd167ed0dbb4d3d5c2ab3167ff4aa48327494a7daf1ff70f88fd83f',
  'tests/session.test.ts': '05ee9cb38857b7526aa8a1199d4c0b9fc9a29ee7543f966b18f894996620f02b',
  'tests/trace.test.ts': 'c6377a0bb3b7fbf72c2a9123ff7dba1f3d7ddfae48b8aa611c7eef94abfc208f',
  'tests/file-search.test.ts': '9e085ff72a9f2cfa0af435df302f1f3e02ebb0342c63d6b33688cbe1aa198c85',
  'tests/file-excerpt.test.ts': '07cee1e8c3aa12cd7465266ac4d7a29048f34866564bdd0850549f2977deef53',
  'tests/system-status.test.ts': '9d69b532c980806747b36f41ac44caa92c3b380ab052ec7632e2c27e79926f07',
  'tests/desktop.mjs': '64957835d1d25e46375d6e81a27ceb3fe909596f397ed495b1fff6e1bf862d3c',
  'tests/site.mjs': '83accb10abaab2bb6df6a4056855ec6f24521c48dbab02a3e0e7b10b4b8f68b5',
  'scripts/replay-chapter.ts': '3e4faacb57b609ac7d7e924d99cc9a6b23ce24bc87a4ffa025f2b4c692c11212',
  'scripts/eval-agent.ts': '5ecf882e5f4feb7a4ea65cfe21c09814eedf312f4d9211b0b340408600aa8e02',
  'scripts/snapshot-chapter-02.mjs': 'ae8b6e2eeff5bd4c3913a9eda10302da605b9cdc1f8313b22c786ccb1f66cab8',
  'scripts/snapshot-chapter-03.mjs': '81b3657e49be2599eb6774ef4b9b6d2023c2e73b4f421bd3175dc03020d41a9c',
  'scripts/snapshot-chapter-04.mjs': '14689cfd83042cd7cb1484c95ba08a7fb5df78a708a81b55158a1313945a7605',
  'scripts/snapshot-chapter-05.mjs': 'de547785240bbe85de8289f6a7caa1f7e01f442888ef4eb13f7cc6603d00d2b1',
  'package.json': '8dde143989a1ae6fea818d22093aba83fedaacf00685b02fef65f7036d3687a5',
}
const frozenEvalReportSha256 = '227eb0cd00a77a6e2371df0168bd5affbe5914622232371055bdb34a5fb02d88'
const frozenImage = {
  bytes: 78782,
  sha256: 'e78349dbec4e979e3734d69b0326e0fa9fae8cddb54e4858ba720fc647562850',
}

const entries = Object.entries(frozenFiles)
for (const [file, expectedSha256] of entries) {
  const target = new URL(`../../docs/code/chapter-05/${file}.txt`, import.meta.url)
  const normalized = readFileSync(target, 'utf8').replaceAll('\r\n', '\n')
  const actualSha256 = createHash('sha256').update(normalized).digest('hex')
  assert.equal(actualSha256, expectedSha256, `Frozen chapter 05 snapshot mismatch: ${file}`)
}
const evalReport = readFileSync(new URL('../../docs/code/chapter-05/05-eval-report.json', import.meta.url), 'utf8').replaceAll('\r\n', '\n')
assert.equal(createHash('sha256').update(evalReport).digest('hex'), frozenEvalReportSha256, 'Frozen chapter 05 eval report hash mismatch')
const image = readFileSync(new URL('../../docs/assets/05-context-memory.png', import.meta.url))
assert.equal(image.length, frozenImage.bytes, 'Frozen chapter 05 screenshot size mismatch')
assert.equal(createHash('sha256').update(image).digest('hex'), frozenImage.sha256, 'Frozen chapter 05 screenshot hash mismatch')
console.log(`PASS: ${entries.length} frozen chapter 05 snapshots, eval report and screenshot match baseline a5a7bb4; no files written.`)
