import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'

// Chapter 03 snapshots and screenshot are frozen at baseline commit a7381b8.
// This script verifies the frozen artifacts read-only and never overwrites them from source/.
const frozenFiles = {
  'src/agent.ts': '6d9474357821e511c43f21a5259fc69b2bdbc4e98d323071c5e0a4f338002414',
  'src/contracts.ts': 'ace8a8ef49e362e259e263fdf0d32bc788d37adbbede3cc6fed080a6f460d170',
  'src/main.ts': 'afc02d45be87c1d289f717080953f392c4ff2c70dabd3ef948e69c96a45a4b4b',
  'src/model.ts': '2d1c1726f46f2549b0f1b343dff8d16a5eb113cd8252d05081c17c5cc320f1e9',
  'src/preload.ts': '7a1fdd3fd23244926d1f11bc64f3e739a03b82f5920ff90738efb52d589ca778',
  'src/renderer.ts': '843efa2b4b66001ffa5b09765d8231797ad1bbd58aa2c76a091949aa0c529b68',
  'src/file-search.ts': '08c3c7068132e52edaa4cb5bb1704186d2b20acc3f0b3b40df0705fbce5705d0',
  'src/file-metadata.ts': '34f061023dfaec26d85f4cedd37a3cae51486721f44ea9dccdbfd3293302426f',
  'src/file-excerpt.ts': 'cade5c0af52a2e935b1790cfa547b304b04848f29498061dbd74c0f40f2a959d',
  'src/tools.ts': '111634e7f61d3f06adb2c4f6ea1edbbd418af1e9932a2e0a1295f6e5b250f4d0',
  'src/system-status.ts': 'f284680ebdb0927033ae1789408e5d810f7d7784b9c9c0a50637606dd7b7ec8c',
  'src/index.html': '2b265d052baf7b7c2bea5ac144dbdeeccecc8aa1a4f7e675801f81c6ec09ca72',
  'src/style.css': '691263ed94aaa55b2651a89c9e75e088663a1862aa2bd44541b53d643345bdf8',
  'tests/agent.test.ts': 'ffad2026f3506ced4793d9cb95278e22237fad1f5bac376ea6075284fcf48792',
  'tests/file-search.test.ts': '9e085ff72a9f2cfa0af435df302f1f3e02ebb0342c63d6b33688cbe1aa198c85',
  'tests/file-excerpt.test.ts': '07cee1e8c3aa12cd7465266ac4d7a29048f34866564bdd0850549f2977deef53',
  'tests/system-status.test.ts': '9d69b532c980806747b36f41ac44caa92c3b380ab052ec7632e2c27e79926f07',
  'tests/desktop.mjs': '5c63e90325e0056a52abdbeb63097c0fea59a17b82db6e82070d0e564a0ce442',
  'tests/site.mjs': '85851bfe15f2282cd62fab6cb27e0a4f18eedabb6a2ea018a19194cd0dd2b9f5',
  'scripts/replay-chapter.ts': '3e4faacb57b609ac7d7e924d99cc9a6b23ce24bc87a4ffa025f2b4c692c11212',
  'scripts/snapshot-chapter-02.mjs': 'ae8b6e2eeff5bd4c3913a9eda10302da605b9cdc1f8313b22c786ccb1f66cab8',
  'scripts/snapshot-chapter-03.mjs': '2e86a07264ef783809afbde0b573a5515518caa39be7efb9c87886c9ce4db73b',
  'package.json': '8dde143989a1ae6fea818d22093aba83fedaacf00685b02fef65f7036d3687a5',
}
const frozenImage = {
  bytes: 56463,
  sha256: 'c483defe643a75bd28aba8525f3e8ef8e98b688889d66f786279f4e36a12de88',
}

const entries = Object.entries(frozenFiles)
for (const [file, expectedSha256] of entries) {
  const target = new URL(`../../docs/code/chapter-03/${file}.txt`, import.meta.url)
  const normalized = readFileSync(target, 'utf8').replaceAll('\r\n', '\n')
  const actualSha256 = createHash('sha256').update(normalized).digest('hex')
  assert.equal(actualSha256, expectedSha256, `Frozen chapter 03 snapshot mismatch: ${file}`)
}
const image = readFileSync(new URL('../../docs/assets/03-file-excerpt.png', import.meta.url))
assert.equal(image.length, frozenImage.bytes, 'Frozen chapter 03 screenshot size mismatch')
assert.equal(createHash('sha256').update(image).digest('hex'), frozenImage.sha256, 'Frozen chapter 03 screenshot hash mismatch')
console.log(`PASS: ${entries.length} frozen chapter 03 snapshots and screenshot match baseline a7381b8; no files written.`)
