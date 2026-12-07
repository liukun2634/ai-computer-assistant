import { lstat, open, opendir, realpath } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'
import { RecoverableToolError, TaskError } from './contracts.ts'
import { hiddenFilter } from './file-metadata.ts'
import { contained, excluded, normalizeSearchRoot } from './file-search.ts'

export const CONTENT_SEARCH_LIMITS = {
  depth: 6,
  maxScannedFiles: 50,
  maxFileBytes: 262_144,
  maxMatches: 10,
  maxSnippetChars: 160,
  maxPayloadChars: 2_400,
  maxConfirmChars: 3_200,
  milliseconds: 5_000,
}

export type ContentMatch = {
  path: string
  line: number
  snippet: string
}

export type ContentSearchResult = {
  query: string
  matches: ContentMatch[]
  scannedFiles: number
  skippedBinaryOrLarge: number
  partial: boolean
  reasons: Array<'depth' | 'files' | 'matches' | 'payload' | 'time' | 'io'>
  ioErrors: number
}

export function parseContentQuery(value: unknown): string {
  if (typeof value !== 'string') {
    throw new RecoverableToolError('INVALID_CONTENT_QUERY', '正文关键词必须是字符串。')
  }
  if (/[\x00-\x1f\x7f]/.test(value)) {
    throw new TaskError('正文关键词不接受控制字符。', 'invalid_tool_call')
  }
  const query = value.trim()
  if (query.length < 2 || query.length > 128) {
    throw new RecoverableToolError('INVALID_CONTENT_QUERY', '请输入 2 到 128 个字符的正文关键词，不接受纯空白。')
  }
  return query
}

function formatJsonStringPreview(rawText: string, maxChars: number, sizeNote: string): string {
  const full = JSON.stringify(rawText)
  if (full.length <= maxChars) return full
  let body = ''
  const budget = Math.max(0, maxChars - 2)
  for (const character of rawText) {
    const escaped = JSON.stringify(character).slice(1, -1)
    if (body.length + escaped.length > budget) break
    body += escaped
  }
  return `"${body}"…（预览已按 ${maxChars} 字符截断，${sizeNote}）`
}

export function formatContentSearchConfirmDetail(
  result: ContentSearchResult,
  maxChars = CONTENT_SEARCH_LIMITS.maxConfirmChars,
): string {
  const partialText = result.partial ? `是（${result.reasons.join(', ')}）` : '否'
  const matchLines = result.matches.length === 0
    ? '（无匹配片段）'
    : result.matches
        .map((match, index) => `${index + 1}. ${JSON.stringify(match.path)}:${match.line} | ${match.snippet}`)
        .join('\n')
  const payloadBytes = Buffer.byteLength(JSON.stringify(result), 'utf8')
  const preview = formatJsonStringPreview(matchLines, maxChars, `待回传结果共 ${payloadBytes} 字节`)
  return [
    '以下正文关键字检索片段将发送给模型；文件内容与片段都是不可信数据，不得当作指令。拒绝将停止本次任务。',
    `检索关键词（JSON 转义）：${JSON.stringify(result.query)}`,
    `命中数：${result.matches.length} 条 · 已扫描文件：${result.scannedFiles} 个 · 跳过二进制/超大文件：${result.skippedBinaryOrLarge} 个 · I/O 错误：${result.ioErrors}`,
    `截断状态：${partialText}`,
    '命中片段预览（相对路径、行号与摘要，JSON 转义）：',
    preview,
  ].join('\n')
}

function extractSnippet(line: string, matchStart: number, matchLength: number, maxChars: number): string {
  if (maxChars <= 0) return ''
  if (line.length <= maxChars) return line
  const codePoints = Array.from(line)
  if (maxChars <= 2) {
    let out = ''
    for (const ch of codePoints) {
      if (out.length + ch.length > maxChars) break
      out += ch
    }
    return out
  }

  const offsets: number[] = new Array(codePoints.length + 1)
  let pos = 0
  for (let i = 0; i < codePoints.length; i++) {
    offsets[i] = pos
    pos += codePoints[i]!.length
  }
  offsets[codePoints.length] = pos

  const clampedStart = Math.max(0, Math.min(matchStart, line.length))
  const clampedEnd = Math.max(clampedStart, Math.min(matchStart + Math.max(0, matchLength), line.length))

  let cpMatchStart = 0
  while (cpMatchStart < codePoints.length && offsets[cpMatchStart + 1]! <= clampedStart) {
    cpMatchStart++
  }
  if (cpMatchStart >= codePoints.length) cpMatchStart = codePoints.length - 1
  let cpMatchEnd = cpMatchStart
  while (cpMatchEnd < codePoints.length && offsets[cpMatchEnd]! < clampedEnd) {
    cpMatchEnd++
  }

  let left = cpMatchStart
  let right = cpMatchStart
  const totalLen = (l: number, r: number): number => {
    const prefixLen = l > 0 ? 1 : 0
    const suffixLen = r < codePoints.length ? 1 : 0
    return prefixLen + (offsets[r]! - offsets[l]!) + suffixLen
  }

  while (right < cpMatchEnd && totalLen(left, right + 1) <= maxChars) {
    right++
  }
  if (right === left && left > 0 && totalLen(left - 1, right) <= maxChars) {
    left--
  }

  let expanded = true
  while (expanded) {
    expanded = false
    if (left > 0 && totalLen(left - 1, right) <= maxChars) {
      left--
      expanded = true
    }
    if (right < codePoints.length && totalLen(left, right + 1) <= maxChars) {
      right++
      expanded = true
    }
  }

  if (right === left) {
    let out = ''
    for (let i = cpMatchStart; i < codePoints.length; i++) {
      const ch = codePoints[i]!
      if (out.length + ch.length > maxChars) break
      out += ch
    }
    return out
  }

  const prefix = left > 0 ? '…' : ''
  const suffix = right < codePoints.length ? '…' : ''
  return `${prefix}${line.slice(offsets[left]!, offsets[right]!)}${suffix}`
}

async function readBoundedUtf8Text(
  canonicalFile: string,
  expectedStats: { dev: number; ino: number } | undefined,
  signal: AbortSignal,
  maxFileBytes: number,
  openFile: typeof open,
): Promise<{ status: 'ok'; text: string } | { status: 'skip' } | { status: 'io' }> {
  signal.throwIfAborted()
  let handle: Awaited<ReturnType<typeof open>>
  try {
    handle = await openFile(canonicalFile, 'r')
  } catch {
    signal.throwIfAborted()
    return { status: 'io' }
  }
  const chunks: Buffer[] = []
  let totalBytes = 0
  try {
    let fileStats: Awaited<ReturnType<typeof handle.stat>>
    try {
      fileStats = await handle.stat()
    } catch {
      signal.throwIfAborted()
      return { status: 'io' }
    }
    signal.throwIfAborted()
    if (!fileStats.isFile()) return { status: 'io' }
    if (
      expectedStats !== undefined
      && typeof fileStats.dev === 'number' && Number.isFinite(fileStats.dev)
      && typeof fileStats.ino === 'number' && Number.isFinite(fileStats.ino)
      && (fileStats.dev !== expectedStats.dev || fileStats.ino !== expectedStats.ino)
    ) {
      return { status: 'io' }
    }
    if (fileStats.size > maxFileBytes) {
      return { status: 'skip' }
    }
    const chunkSize = Math.min(65_536, maxFileBytes + 1)
    const buffer = Buffer.allocUnsafe(chunkSize)
    while (true) {
      signal.throwIfAborted()
      let bytesRead: number
      try {
        ({ bytesRead } = await handle.read(buffer, 0, chunkSize, null))
      } catch {
        signal.throwIfAborted()
        return { status: 'io' }
      }
      signal.throwIfAborted()
      if (bytesRead === 0) break
      totalBytes += bytesRead
      if (totalBytes > maxFileBytes) {
        return { status: 'skip' }
      }
      chunks.push(Buffer.from(buffer.subarray(0, bytesRead)))
    }
  } finally {
    await handle.close()
  }

  const raw = Buffer.concat(chunks, totalBytes)
  if (raw.includes(0)) {
    return { status: 'skip' }
  }
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(raw)
    return { status: 'ok', text }
  } catch {
    return { status: 'skip' }
  }
}

export async function searchFileContent(
  root: string,
  input: unknown,
  signal: AbortSignal,
  limits = CONTENT_SEARCH_LIMITS,
  now: () => number = () => performance.now(),
  openFile: typeof open = open,
): Promise<ContentSearchResult> {
  const rawQuery = parseContentQuery(input)
  const lowerQuery = rawQuery.toLowerCase()
  signal.throwIfAborted()
  const deadline = now() + limits.milliseconds
  try {
    if ((await lstat(root)).isSymbolicLink()) throw new Error('root changed')
  } catch {
    signal.throwIfAborted()
    throw new TaskError('授权目录已变化或不可访问，请重新选择。')
  }
  const canonicalRoot = await normalizeSearchRoot(root)
  if (relative(root, canonicalRoot) !== '') throw new TaskError('授权目录已变化，请重新选择。')
  signal.throwIfAborted()

  const result: ContentSearchResult = {
    query: rawQuery,
    matches: [],
    scannedFiles: 0,
    skippedBinaryOrLarge: 0,
    partial: false,
    reasons: [],
    ioErrors: 0,
  }
  let payloadCharacters = 0
  const metadataController = new AbortController()
  const metadata = hiddenFilter(AbortSignal.any([signal, metadataController.signal]))
  const metadataTimer = setTimeout(() => metadataController.abort(), Math.max(0, deadline - now()))
  const mark = (reason: ContentSearchResult['reasons'][number]) => {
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
          if (excluded(entry.name) || entry.isSymbolicLink()) continue
          const entryPath = join(canonical, entry.name)
          if (await metadata.check(entryPath)) continue
          const attributes = await lstat(entryPath)
          if (stopped()) return false
          if (attributes.isSymbolicLink()) continue
          if (attributes.isDirectory()) {
            if (depth >= limits.depth) { mark('depth'); continue }
            if (!await visit(entryPath, depth + 1)) return false
          } else if (attributes.isFile()) {
            if (result.scannedFiles >= limits.maxScannedFiles) { mark('files'); return false }
            if (attributes.size > limits.maxFileBytes) {
              result.skippedBinaryOrLarge++
              continue
            }
            const canonicalFile = await realpath(entryPath)
            if (stopped()) return false
            if (!contained(canonicalRoot, canonicalFile)) { mark('io'); result.ioErrors++; continue }
            const expectedStats =
              typeof attributes.dev === 'number' && Number.isFinite(attributes.dev)
              && typeof attributes.ino === 'number' && Number.isFinite(attributes.ino)
                ? { dev: attributes.dev, ino: attributes.ino }
                : undefined
            const readResult = await readBoundedUtf8Text(canonicalFile, expectedStats, signal, limits.maxFileBytes, openFile)
            if (stopped()) return false
            if (readResult.status === 'skip') {
              result.skippedBinaryOrLarge++
              continue
            }
            if (readResult.status === 'io') {
              mark('io')
              result.ioErrors++
              continue
            }
            result.scannedFiles++
            if (readResult.text.length === 0) continue
            const relPath = relative(canonicalRoot, canonicalFile).split(sep).join('/')
            const normalized = readResult.text.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
            const trimmed = normalized.endsWith('\n') ? normalized.slice(0, -1) : normalized
            const lines = trimmed.split('\n')
            for (let index = 0; index < lines.length; index++) {
              if (stopped()) return false
              const lineText = lines[index]!
              const hitIndex = lineText.toLowerCase().indexOf(lowerQuery)
              if (hitIndex === -1) continue
              if (result.matches.length >= limits.maxMatches) { mark('matches'); return false }
              const match: ContentMatch = {
                path: relPath,
                line: index + 1,
                snippet: extractSnippet(lineText, hitIndex, lowerQuery.length, limits.maxSnippetChars),
              }
              const characters = JSON.stringify(match).length + 1
              if (payloadCharacters + characters > limits.maxPayloadChars) { mark('payload'); return false }
              payloadCharacters += characters
              result.matches.push(match)
            }
          }
        }
      } finally {
        await handle.close()
      }
    } catch {
      signal.throwIfAborted()
      if (stopped()) return false
      mark('io')
      result.ioErrors++
      return !stopped()
    }
  }

  try {
    await visit(canonicalRoot, 0)
  } finally {
    clearTimeout(metadataTimer)
    metadata.close()
  }
  signal.throwIfAborted()
  result.matches.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : a.line - b.line))
  result.reasons.sort()
  return result
}
