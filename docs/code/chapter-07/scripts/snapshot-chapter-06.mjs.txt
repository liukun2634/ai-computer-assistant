import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'

// Chapter 06 snapshots, eval report and screenshot are frozen at baseline commit e508eb6.
// This script verifies the frozen artifacts read-only and never overwrites them from source/.
const frozenFiles = {
  'src/agent.ts': '92125f6db4269cd8e5ea5b36af2b84a994dcb8675cf0eed8a07f14f2cf61d7b8',
  'src/contracts.ts': '4d4da563691efb7833d052740c87a7ace5d0c0e77c769aab49c64bed8fd2ee9f',
  'src/protocol.ts': 'c491744bc26b5e7001bda203c38b31992965c2cb08ffa807de7d9c4da24904f6',
  'src/session.ts': 'd08b6d5a5c5846d2115b523c88e2e3e0237e048b7aa85802affafae96cdaca66',
  'src/trace.ts': '4e9bd54a9668690f037cc58912b43c6b85bb5505c530d05ce29a9800e71b67f4',
  'src/main.ts': '415e7a7b7209a49740001ba071098d2173f8fd9d16c611d8c1a99f082bce1548',
  'src/model.ts': 'a0bc0e54f925a0e81d415ecd79e08f10f80ed31bb0d00b464d91c9e53805bf82',
  'src/preload.ts': '78576ad33ba778e3328916008aa4c6b910858e428b33c73c80a8f00b0e1f3557',
  'src/renderer.ts': '53251db0313fa164f835ffbc405e837ff0c28922c693a10fc891fef62464499e',
  'src/file-search.ts': 'b99a5c2005c168a88d22518430321c96a8543660e3e90d1ab5f3904a99d4939e',
  'src/file-metadata.ts': '34f061023dfaec26d85f4cedd37a3cae51486721f44ea9dccdbfd3293302426f',
  'src/file-excerpt.ts': '20a469c20b6f9455365adb6507eb7657f6c0d5febbc3b2ea975e068218158d09',
  'src/tools.ts': '1cc9a37785471275b331b6e610be9ae80a5ed1fac97e279bd3e78c1aafa4e3f6',
  'src/system-status.ts': 'f284680ebdb0927033ae1789408e5d810f7d7784b9c9c0a50637606dd7b7ec8c',
  'src/index.html': '53af1f0ac281dbb9946cd2c783b91d39fe9ce7a73ae1c3f377a8c4b697d558ad',
  'src/style.css': '6f781ecd606328869cc5cc6be0f27551af63804e7cbef67ccebc40981e45ab1e',
  'tests/agent.test.ts': '76c54aa7b9dd26284f7ce33fcf640368aaf5817bc522b4f39dff1e3a4acce406',
  'tests/protocol.test.ts': '6e133ee1c1fea797158e3f58f8b63ee4a7705e8dc9c76696e951284264616b67',
  'tests/session.test.ts': '05ee9cb38857b7526aa8a1199d4c0b9fc9a29ee7543f966b18f894996620f02b',
  'tests/trace.test.ts': 'fedbe20b594c946ee500e8fb8d645d3b5d65f2b70e9b00fe9c7a2af464646eed',
  'tests/file-search.test.ts': '9e085ff72a9f2cfa0af435df302f1f3e02ebb0342c63d6b33688cbe1aa198c85',
  'tests/file-excerpt.test.ts': '475be198afe153ae874d4fde20b391f74c66ebe9281447032f9db96465a71040',
  'tests/system-status.test.ts': '9d69b532c980806747b36f41ac44caa92c3b380ab052ec7632e2c27e79926f07',
  'tests/desktop.mjs': '14556e5eae3819a455b7244769ca2ee3ba24ddf3622a3170017c1ad5bcf17f0e',
  'tests/site.mjs': '66e9363d068190d9b89a478648cc3365ac954890a513c13216d3d6d12c54c155',
  'scripts/replay-chapter.ts': '3e4faacb57b609ac7d7e924d99cc9a6b23ce24bc87a4ffa025f2b4c692c11212',
  'scripts/eval-agent.ts': '8a6d64349dd7210cd928b2f2afc2d317f62d10d4a19bbabfc95b4f0bebe86d49',
  'scripts/snapshot-chapter-02.mjs': 'ae8b6e2eeff5bd4c3913a9eda10302da605b9cdc1f8313b22c786ccb1f66cab8',
  'scripts/snapshot-chapter-03.mjs': '81b3657e49be2599eb6774ef4b9b6d2023c2e73b4f421bd3175dc03020d41a9c',
  'scripts/snapshot-chapter-04.mjs': '14689cfd83042cd7cb1484c95ba08a7fb5df78a708a81b55158a1313945a7605',
  'scripts/snapshot-chapter-05.mjs': '2a7d4ace32ef3d3a2ad9e952e419331a9e78187dd8f8fee0a174f0ea821d314a',
  'scripts/snapshot-chapter-06.mjs': 'eb96d094af3e1e9f52bb5303921a9dcdf1151559e8123149497e0d9e51d9fb87',
  'package.json': '8dde143989a1ae6fea818d22093aba83fedaacf00685b02fef65f7036d3687a5',
  '.env.example': '9a9f10f257923562b6199214f4ab6d2350e8edbc1780875151300973a46449b4',
}
const frozenEvalReportSha256 = '2516070524a52380be36f2f0ff479e802fd9c16c17f8880f5f79febbaa2ae94c'
const frozenImage = {
  bytes: 61819,
  sha256: '81ed69c8be97797f91a7da147b61f01cd420ce47b096e27b6de73cb3c47b7237',
}

const entries = Object.entries(frozenFiles)
for (const [file, expectedSha256] of entries) {
  const target = new URL(`../../docs/code/chapter-06/${file}.txt`, import.meta.url)
  const normalized = readFileSync(target, 'utf8').replaceAll('\r\n', '\n')
  const actualSha256 = createHash('sha256').update(normalized).digest('hex')
  assert.equal(actualSha256, expectedSha256, `Frozen chapter 06 snapshot mismatch: ${file}`)
}
const evalReport = readFileSync(new URL('../../docs/code/chapter-06/06-eval-report.json', import.meta.url), 'utf8').replaceAll('\r\n', '\n')
assert.equal(createHash('sha256').update(evalReport).digest('hex'), frozenEvalReportSha256, 'Frozen chapter 06 eval report hash mismatch')
const image = readFileSync(new URL('../../docs/assets/06-protocol-streaming.png', import.meta.url))
assert.equal(image.length, frozenImage.bytes, 'Frozen chapter 06 screenshot size mismatch')
assert.equal(createHash('sha256').update(image).digest('hex'), frozenImage.sha256, 'Frozen chapter 06 screenshot hash mismatch')
console.log(`PASS: ${entries.length} frozen chapter 06 snapshots, eval report and screenshot match baseline e508eb6; no files written.`)
