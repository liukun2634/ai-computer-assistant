import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'

// Chapter 04 snapshots, eval report and screenshot are frozen at baseline commit a6727d1.
// This script verifies the frozen artifacts read-only and never overwrites them from source/.
const frozenFiles = {
  'src/agent.ts': '440201d0953ac9ff1d3717694653244f6402da40a99effd3eb564d5e59aa9ef6',
  'src/contracts.ts': 'f7aaaf7031899e1094f213347838d58f608873a72a3aa5c8e7eda54ae1f3b9b7',
  'src/trace.ts': 'dd8fc6cb9352d910b0164a783dddf11c9a8639d6851cdf815536d5b7df933a5e',
  'src/main.ts': 'ca24e1e6fc9e256d1d8d8967041c22b73a103dcae4d071a84caf68597402027d',
  'src/model.ts': '1fc81691ee4539acbd44cd70cbbd6f33db16d6109699047b01210f2e6be51dae',
  'src/preload.ts': '7a1fdd3fd23244926d1f11bc64f3e739a03b82f5920ff90738efb52d589ca778',
  'src/renderer.ts': '159a7776cb3181492f7c75c56342ca6ef1c20a1edeec25daa26d89e8d8d68f3b',
  'src/file-search.ts': 'b99a5c2005c168a88d22518430321c96a8543660e3e90d1ab5f3904a99d4939e',
  'src/file-metadata.ts': '34f061023dfaec26d85f4cedd37a3cae51486721f44ea9dccdbfd3293302426f',
  'src/file-excerpt.ts': '2dd1e7255dd096211dbae74bf0331a8bd02e42768239e170a40988a7de097fd2',
  'src/tools.ts': 'b67db552041545869df9b6ed18b3c4f9b4abf459cdf415069fd1b59ce9ff0552',
  'src/system-status.ts': 'f284680ebdb0927033ae1789408e5d810f7d7784b9c9c0a50637606dd7b7ec8c',
  'src/index.html': '455b2dee6cd3551dcca7b84a685744c1652958ef26bdd92d15ea7cf0a4d219d2',
  'src/style.css': '994b0c7f2f03a5207ce476d8f0ea09863fdee8a9769cf173ce55fd4eec83d6c9',
  'tests/agent.test.ts': '9e81145dd882a867f7f23ee0b4743b4ae1efb4be92c9100162412960c8b4defb',
  'tests/trace.test.ts': '07a62e211ddf23e488d6ea6eec4b188240a31d4720430abdd582cdd77227d8da',
  'tests/file-search.test.ts': '9e085ff72a9f2cfa0af435df302f1f3e02ebb0342c63d6b33688cbe1aa198c85',
  'tests/file-excerpt.test.ts': '07cee1e8c3aa12cd7465266ac4d7a29048f34866564bdd0850549f2977deef53',
  'tests/system-status.test.ts': '9d69b532c980806747b36f41ac44caa92c3b380ab052ec7632e2c27e79926f07',
  'tests/desktop.mjs': 'd7959342aba0e42f7f74bc7067d4d9d9adc457c782cb1cd6e43b71e3d9d60967',
  'tests/site.mjs': '6ce1a87423292241118aa416277cc0f848efa450fca879508a452e717cce2352',
  'scripts/replay-chapter.ts': '3e4faacb57b609ac7d7e924d99cc9a6b23ce24bc87a4ffa025f2b4c692c11212',
  'scripts/eval-agent.ts': '06a8ccb0d592a9720449d08e6b7214cb38f78af52e70eed9a1b218aaaf406ad9',
  'scripts/snapshot-chapter-02.mjs': 'ae8b6e2eeff5bd4c3913a9eda10302da605b9cdc1f8313b22c786ccb1f66cab8',
  'scripts/snapshot-chapter-03.mjs': '81b3657e49be2599eb6774ef4b9b6d2023c2e73b4f421bd3175dc03020d41a9c',
  'scripts/snapshot-chapter-04.mjs': '3ac83a0cd0caac0a667fb183103675b72e6f82e62fff2a3bc67f692eebfedaf7',
  'package.json': '8dde143989a1ae6fea818d22093aba83fedaacf00685b02fef65f7036d3687a5',
}
const frozenEvalReportSha256 = '33dbc2eee50e9ae456671e6f73ccfb8d76bd7b826b6bce08934cbf84be13b44b'
const frozenImage = {
  bytes: 52941,
  sha256: 'a2adee8a611cefd98e1e2f9671d8adffb634f14d4d5c5536b62b833d5c4e6917',
}

const entries = Object.entries(frozenFiles)
for (const [file, expectedSha256] of entries) {
  const target = new URL(`../../docs/code/chapter-04/${file}.txt`, import.meta.url)
  const normalized = readFileSync(target, 'utf8').replaceAll('\r\n', '\n')
  const actualSha256 = createHash('sha256').update(normalized).digest('hex')
  assert.equal(actualSha256, expectedSha256, `Frozen chapter 04 snapshot mismatch: ${file}`)
}
const evalReport = readFileSync(new URL('../../docs/code/chapter-04/04-eval-report.json', import.meta.url), 'utf8').replaceAll('\r\n', '\n')
assert.equal(createHash('sha256').update(evalReport).digest('hex'), frozenEvalReportSha256, 'Frozen chapter 04 eval report hash mismatch')
const image = readFileSync(new URL('../../docs/assets/04-trace-eval.png', import.meta.url))
assert.equal(image.length, frozenImage.bytes, 'Frozen chapter 04 screenshot size mismatch')
assert.equal(createHash('sha256').update(image).digest('hex'), frozenImage.sha256, 'Frozen chapter 04 screenshot hash mismatch')
console.log(`PASS: ${entries.length} frozen chapter 04 snapshots, eval report and screenshot match baseline a6727d1; no files written.`)
