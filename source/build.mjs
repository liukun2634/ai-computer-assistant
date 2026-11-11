import { build } from 'esbuild'
import { copyFileSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(fileURLToPath(import.meta.url))
const output = join(root, 'dist')
mkdirSync(output, { recursive: true })
await build({ entryPoints: [join(root, 'src/main.ts')], outfile: join(output, 'main.cjs'), bundle: true, platform: 'node', format: 'cjs', external: ['electron', 'openai'], target: 'node22' })
await build({ entryPoints: [join(root, 'src/preload.ts')], outfile: join(output, 'preload.cjs'), bundle: true, platform: 'node', format: 'cjs', external: ['electron'], target: 'node22' })
await build({ entryPoints: [join(root, 'src/renderer.ts')], outfile: join(output, 'renderer.js'), bundle: true, platform: 'browser', format: 'esm', target: 'es2022' })
for (const name of ['index.html', 'style.css']) copyFileSync(join(root, 'src', name), join(output, name))
console.log('Built main, preload and renderer.')