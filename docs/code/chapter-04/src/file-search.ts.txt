import { lstat, opendir, realpath } from 'node:fs/promises'
import { isAbsolute, join, relative, sep } from 'node:path'
import { RecoverableToolError, TaskError } from './contracts.ts'
import { hiddenFilter } from './file-metadata.ts'

export type SearchResult = {
  paths: string[]
  scannedEntries: number
  partial: boolean
  reasons: Array<'depth' | 'entries' | 'results' | 'time' | 'io' | 'payload'>
  ioErrors: number
}
export const SEARCH_LIMITS = { depth: 8, entries: 10_000, results: 20, milliseconds: 5_000, characters: 2_000 }

export function parseSearchQuery(value: unknown): string {
  if (typeof value !== 'string') throw new RecoverableToolError('INVALID_QUERY', '文件名查询必须是文字。')
  const query = value.trim()
  if (query === '.' || /[/\\:\x00-\x1f\x7f]|\.\./.test(query)) {
    throw new TaskError('文件名查询不接受路径分隔符、上级目录或控制字符。', 'invalid_tool_call')
  }
  if (!query || query.length > 128 || /[*?\[\]{}]/.test(query)) {
    throw new RecoverableToolError('INVALID_QUERY', '请输入 1 到 128 个字符的文件名片段，不接受通配符。')
  }
  return query
}

export async function normalizeSearchRoot(path: string): Promise<string> {
  try {
    const root = await realpath(path)
    if (!(await lstat(root)).isDirectory()) throw new Error('not a directory')
    return root
  } catch {
    throw new TaskError('所选目录不可访问，请重新选择。')
  }
}

export function contained(root: string, path: string): boolean {
  const suffix = relative(root, path)
  return suffix === '' || (!isAbsolute(suffix) && suffix !== '..' && !suffix.startsWith(`..${sep}`))
}

export function excluded(name: string): boolean {
  return name.startsWith('.') || /^(node_modules|id_rsa|id_ed25519|credentials(?:\..*)?|secrets?(?:\..*)?)$/i.test(name) || /\.(pem|key|p12|pfx)$/i.test(name)
}

export async function searchFiles(
  root: string,
  input: unknown,
  signal: AbortSignal,
  limits = SEARCH_LIMITS,
  now: () => number = () => performance.now(),
): Promise<SearchResult> {
  const query = parseSearchQuery(input).toLowerCase()
  signal.throwIfAborted()
  const deadline = now() + limits.milliseconds
  try {
    if ((await lstat(root)).isSymbolicLink()) throw new Error('root changed')
  } catch { throw new TaskError('授权目录已变化或不可访问，请重新选择。') }
  const canonicalRoot = await normalizeSearchRoot(root)
  if (relative(root, canonicalRoot) !== '') throw new TaskError('授权目录已变化，请重新选择。')
  signal.throwIfAborted()
  const result: SearchResult = { paths: [], scannedEntries: 0, partial: false, reasons: [], ioErrors: 0 }
  let pathCharacters = 0
  const metadataController = new AbortController()
  const metadata = hiddenFilter(AbortSignal.any([signal, metadataController.signal]))
  const metadataTimer = setTimeout(() => metadataController.abort(), Math.max(0, deadline - now()))
  const mark = (reason: SearchResult['reasons'][number]) => {
    result.partial = true
    if (!result.reasons.includes(reason)) result.reasons.push(reason)
  }
  const stopped = () => {
    signal.throwIfAborted()
    if (now() >= deadline) { mark('time'); return true }
    return false
  }
  const visit = async (directory: string, depth: number): Promise<boolean> => {
    if (stopped()) return false
    try {
      if ((await lstat(directory)).isSymbolicLink()) return true
      const canonical = await realpath(directory)
      if (stopped()) return false
      if (!contained(canonicalRoot, canonical)) { mark('io'); result.ioErrors++; return true }
      const handle = await opendir(canonical, { bufferSize: 32 })
      try {
        while (true) {
          if (stopped()) return false
          const entry = await handle.read()
          if (stopped()) return false
          if (!entry) return true
          if (result.scannedEntries >= limits.entries) { mark('entries'); return false }
          result.scannedEntries++
          if (excluded(entry.name) || entry.isSymbolicLink()) continue
          const path = join(canonical, entry.name)
          if (await metadata.check(path)) continue
          const attributes = await lstat(path)
          if (stopped()) return false
          if (attributes.isSymbolicLink()) continue
          if (attributes.isDirectory()) {
            if (depth >= limits.depth) { mark('depth'); continue }
            if (!await visit(path, depth + 1)) return false
          } else if (attributes.isFile() && entry.name.toLowerCase().includes(query)) {
            if (result.paths.length >= limits.results) { mark('results'); return false }
            const match = relative(canonicalRoot, path).split(sep).join('/')
            const characters = JSON.stringify(match).length + 6
            if (pathCharacters + characters > limits.characters) { mark('payload'); return false }
            pathCharacters += characters
            result.paths.push(match)
          }
        }
      } finally {
        await handle.close()
      }
    } catch (error) {
      signal.throwIfAborted()
      if (stopped()) return false
      mark('io')
      result.ioErrors++
      return !stopped()
    }
  }
  try { await visit(canonicalRoot, 0) }
  finally { clearTimeout(metadataTimer); metadata.close() }
  signal.throwIfAborted()
  result.paths.sort()
  result.reasons.sort()
  return result
}