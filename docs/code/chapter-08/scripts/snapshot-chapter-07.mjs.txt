import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'

// Chapter 07 snapshots, eval report and screenshot are frozen at baseline commit 730e56b.
// This script verifies the frozen artifacts read-only and never overwrites them from source/.
const frozenFiles = {
  'src/agent.ts': 'bb936580128d1d33364408624f45772f309d81c07cf7fc18908b94fce5ec252a',
  'src/contracts.ts': '69bed4802a055761259cfd9355e21234094da0d345e7a78ea3f912a439c97489',
  'src/protocol.ts': 'c491744bc26b5e7001bda203c38b31992965c2cb08ffa807de7d9c4da24904f6',
  'src/session.ts': 'f0a153002cd6f156d31bdc38e9859067ff23788b1320aaef56c842e532a88041',
  'src/trace.ts': '0c16aa3424e0539fec0d053fd1264d03a04bf87af7db58be5be7a7a6044c8534',
  'src/main.ts': 'd451731a9e9f99e6c8a28981d9dc54a68c596c461e4940f5539b62bdbcf6b916',
  'src/model.ts': 'db7160594e8a73cad157483de4470e0e964f3aec68e3a9e04c3d06433b189a2d',
  'src/preload.ts': 'f30021ad13d1d56516fa8a0f9cd0278ebf6deec147bc97d4d1611d155ba7773e',
  'src/renderer.ts': 'd4f3387acafdbb75e1a91e19e7966406eeaf54dadbdfc69d1ea5b1413654418f',
  'src/file-search.ts': 'b99a5c2005c168a88d22518430321c96a8543660e3e90d1ab5f3904a99d4939e',
  'src/file-metadata.ts': '34f061023dfaec26d85f4cedd37a3cae51486721f44ea9dccdbfd3293302426f',
  'src/file-excerpt.ts': '20a469c20b6f9455365adb6507eb7657f6c0d5febbc3b2ea975e068218158d09',
  'src/mcp-client.ts': '3c3847d3799fa1e104078a0c060e7a76fed1a6fab2bb60400b73703a8fc54e18',
  'src/tools.ts': '1cc9a37785471275b331b6e610be9ae80a5ed1fac97e279bd3e78c1aafa4e3f6',
  'src/system-status.ts': 'f284680ebdb0927033ae1789408e5d810f7d7784b9c9c0a50637606dd7b7ec8c',
  'src/index.html': '59b096954f9a8db37f5fd85adba48256e6a3c6815928c19d1321901d43c7af7e',
  'src/style.css': '50ec5fc7ea7f44cc343258f0165af43b6029ab2308c2cccca522bff25aeaa1c3',
  'tests/agent.test.ts': '5b91dde7ebeb57b6670443aa6b2a0f96c5320b2842cdc2729bca497de6cdcc15',
  'tests/mcp.test.ts': 'bf140b80d75e7d9704b75328cd810df171a561850852cb8eba4ef4a78321a2f8',
  'tests/protocol.test.ts': '6e133ee1c1fea797158e3f58f8b63ee4a7705e8dc9c76696e951284264616b67',
  'tests/session.test.ts': '05ee9cb38857b7526aa8a1199d4c0b9fc9a29ee7543f966b18f894996620f02b',
  'tests/trace.test.ts': '15ad8dbe24b4eecb962d2dadbca77c73b82cc06a1d6d0e0cdb0c39a70e5c913f',
  'tests/file-search.test.ts': '9e085ff72a9f2cfa0af435df302f1f3e02ebb0342c63d6b33688cbe1aa198c85',
  'tests/file-excerpt.test.ts': '475be198afe153ae874d4fde20b391f74c66ebe9281447032f9db96465a71040',
  'tests/system-status.test.ts': '9d69b532c980806747b36f41ac44caa92c3b380ab052ec7632e2c27e79926f07',
  'tests/desktop.mjs': 'fe90a3af7b4fd6259e8266082e8a59ab443d5ec06e25a048a41b4a1b1671d918',
  'tests/site.mjs': '7216b5ccbf438cf6fa498b2184770dbe8f8ccaea3da58b88b8f613124a6eb131',
  'scripts/replay-chapter.ts': '3e4faacb57b609ac7d7e924d99cc9a6b23ce24bc87a4ffa025f2b4c692c11212',
  'scripts/eval-agent.ts': '3f59e883983a3794579fc44a409cb10490777479938d853c6499a796a4146112',
  'scripts/mcp-demo-server.mjs': '9eba24cc303a2dcf3bd6286dc5bcf30c84af52ff4a30c0601e89828036b9348c',
  'scripts/preflight-check.mjs': '3f037bce744692fb69cc0c28f6353664d5e3859ef18c50320e302d195b0a9c4a',
  'scripts/snapshot-chapter-02.mjs': 'ae8b6e2eeff5bd4c3913a9eda10302da605b9cdc1f8313b22c786ccb1f66cab8',
  'scripts/snapshot-chapter-03.mjs': '81b3657e49be2599eb6774ef4b9b6d2023c2e73b4f421bd3175dc03020d41a9c',
  'scripts/snapshot-chapter-04.mjs': '14689cfd83042cd7cb1484c95ba08a7fb5df78a708a81b55158a1313945a7605',
  'scripts/snapshot-chapter-05.mjs': '2a7d4ace32ef3d3a2ad9e952e419331a9e78187dd8f8fee0a174f0ea821d314a',
  'scripts/snapshot-chapter-06.mjs': 'c8ad07d6e848222391840afaf77cc7dafb62ff6112f1bce02f992e70ecc908c3',
  'scripts/snapshot-chapter-07.mjs': '8d693e79bb0c1439c5abffb4157bda0573e1137449170a15406859fc011a2495',
  'package.json': '80de97cfb4c08168af1e58a3bb4be6798b94e6524968a3473288c07e41929755',
  '.env.example': '43e6e76a335fa167799a548368fe449bd8e7d4f7966499bca5c4f748997c549a',
}
const frozenEvalReportSha256 = '695a0247b5b49501272c23a576a6055532ed5cf905f6ac994e9d2818ddf762a7'
const frozenImage = {
  bytes: 58252,
  sha256: '79c6b47722c946efd7e37d1b85203d9277d933c499e553187c0a8dab4ab683b4',
}

const entries = Object.entries(frozenFiles)
for (const [file, expectedSha256] of entries) {
  const target = new URL(`../../docs/code/chapter-07/${file}.txt`, import.meta.url)
  const normalized = readFileSync(target, 'utf8').replaceAll('\r\n', '\n')
  const actualSha256 = createHash('sha256').update(normalized).digest('hex')
  assert.equal(actualSha256, expectedSha256, `Frozen chapter 07 snapshot mismatch: ${file}`)
}
const evalReport = readFileSync(new URL('../../docs/code/chapter-07/07-eval-report.json', import.meta.url), 'utf8').replaceAll('\r\n', '\n')
assert.equal(createHash('sha256').update(evalReport).digest('hex'), frozenEvalReportSha256, 'Frozen chapter 07 eval report hash mismatch')
const image = readFileSync(new URL('../../docs/assets/07-mcp-ops.png', import.meta.url))
assert.equal(image.length, frozenImage.bytes, 'Frozen chapter 07 screenshot size mismatch')
assert.equal(createHash('sha256').update(image).digest('hex'), frozenImage.sha256, 'Frozen chapter 07 screenshot hash mismatch')
console.log(`PASS: ${entries.length} frozen chapter 07 snapshots, eval report and screenshot match baseline 730e56b; no files written.`)
