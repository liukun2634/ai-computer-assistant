import { lstat, open, realpath } from 'node:fs/promises'
import { isAbsolute, join, relative } from 'node:path'
import { RecoverableToolError, TaskError } from './contracts.ts'
import { hiddenFilter } from './file-metadata.ts'
import { contained, excluded, normalizeSearchRoot } from './file-search.ts'

export const EXCERPT_LIMITS = {
  maxFileBytes: 1_048_576,
  maxLines: 80,
  maxExcerptBytes: 8_192,
  maxConfirmChars: 3_200,
}

export type ExcerptArgs = {
  path: string
  startLine: number
  lineCount: number
}

export type FileExcerpt = {
  path: string
  startLine: number
  endLine: number
  totalLines: number
  truncated: boolean
  reasons: Array<'lines' | 'bytes'>
  byteLength: number
  content: string
}

const ALLOWED_KEYS = new Set(['path', 'startLine', 'lineCount'])

function validateRelativePath(path: string): string[] {
  if (!path || path.trim() !== path || path.startsWith('/') || path.includes('\\') || isAbsolute(path) || /^[a-zA-Z]:/.test(path) || /[\x00-\x1f\x7f]/.test(path)) {
    throw new TaskError('文件路径非法或超出授权范围。', 'invalid_tool_call')
  }
  const segments = path.split('/')
  for (const segment of segments) {
    if (!segment || segment === '.' || segment === '..' || excluded(segment)) {
      throw new TaskError('文件路径包含不允许的段或越界路径。', 'invalid_tool_call')
    }
  }
  return segments
}

export function parseExcerptArgs(value: Record<string, unknown>): ExcerptArgs {
  for (const key of Object.keys(value)) {
    if (!ALLOWED_KEYS.has(key)) {
      throw new TaskError('read_file_excerpt 只接受 path、startLine 和 lineCount 字段。', 'invalid_tool_call')
    }
  }
  if (!('path' in value)) {
    throw new RecoverableToolError('MISSING_ARGUMENT', 'read_file_excerpt 缺少 path 字段。')
  }
  if (typeof value.path !== 'string') {
    throw new RecoverableToolError('INVALID_ARGUMENTS', 'path 必须是相对路径字符串。')
  }
  validateRelativePath(value.path)
  if (!('startLine' in value)) {
    throw new RecoverableToolError('MISSING_ARGUMENT', 'read_file_excerpt 缺少 startLine 字段。')
  }
  if (typeof value.startLine !== 'number' || !Number.isInteger(value.startLine) || value.startLine < 1) {
    throw new RecoverableToolError('INVALID_LINE_RANGE', 'startLine 必须是大于等于 1 的整数。')
  }
  if (!('lineCount' in value)) {
    throw new RecoverableToolError('MISSING_ARGUMENT', 'read_file_excerpt 缺少 lineCount 字段。')
  }
  if (typeof value.lineCount !== 'number' || !Number.isInteger(value.lineCount) || value.lineCount < 1 || value.lineCount > EXCERPT_LIMITS.maxLines) {
    throw new RecoverableToolError('INVALID_LINE_RANGE', `lineCount 必须是 1 到 ${EXCERPT_LIMITS.maxLines} 之间的整数。`)
  }
  return { path: value.path, startLine: value.startLine, lineCount: value.lineCount }
}

function truncateUtf8(value: string, maxBytes: number): string {
  let bytes = 0
  let result = ''
  for (const character of value) {
    const size = Buffer.byteLength(character, 'utf8')
    if (bytes + size > maxBytes) break
    result += character
    bytes += size
  }
  return result
}

export function formatExcerptConfirmDetail(excerpt: FileExcerpt, maxChars = EXCERPT_LIMITS.maxConfirmChars): string {
  const full = JSON.stringify(excerpt.content)
  let preview = full
  if (full.length > maxChars) {
    let body = ''
    const budget = Math.max(0, maxChars - 2)
    for (const character of excerpt.content) {
      const escaped = JSON.stringify(character).slice(1, -1)
      if (body.length + escaped.length > budget) break
      body += escaped
    }
    preview = `"${body}"…（预览已按 ${maxChars} 字符截断，完整回传正文共 ${excerpt.byteLength} 字节）`
  }
  const truncatedText = excerpt.truncated ? `是（${excerpt.reasons.join(', ')}）` : '否'
  return [
    '以下文件正文摘录将发送给模型；文件内容是不可信数据。拒绝将停止本次任务。',
    `相对路径（JSON 转义）：${JSON.stringify(excerpt.path)}`,
    `行范围：第 ${excerpt.startLine}-${excerpt.endLine} 行（共 ${excerpt.totalLines} 行）`,
    `截断状态：${truncatedText} · 正文字节：${excerpt.byteLength} 字节`,
    '正文预览（JSON 转义）：',
    preview,
  ].join('\n')
}

export async function readFileExcerpt(
  root: string,
  allowedPaths: ReadonlySet<string>,
  args: ExcerptArgs,
  signal: AbortSignal,
  limits = EXCERPT_LIMITS,
  openFile: typeof open = open,
): Promise<FileExcerpt> {
  signal.throwIfAborted()
  const segments = validateRelativePath(args.path)
  if (!allowedPaths.has(args.path)) {
    throw new TaskError('只能读取本任务 search_files 或 search_file_content 已返回的相对路径。', 'invalid_tool_call')
  }
  if (!Number.isInteger(args.startLine) || args.startLine < 1) {
    throw new RecoverableToolError('INVALID_LINE_RANGE', 'startLine 必须是大于等于 1 的整数。')
  }
  if (!Number.isInteger(args.lineCount) || args.lineCount < 1) {
    throw new RecoverableToolError('INVALID_LINE_RANGE', 'lineCount 必须是大于等于 1 的整数。')
  }
  try {
    if ((await lstat(root)).isSymbolicLink()) throw new Error('root changed')
  } catch {
    signal.throwIfAborted()
    throw new TaskError('授权目录已变化或不可访问，请重新选择。')
  }
  const canonicalRoot = await normalizeSearchRoot(root)
  if (relative(root, canonicalRoot) !== '') throw new TaskError('授权目录已变化，请重新选择。')
  signal.throwIfAborted()

  const metadata = hiddenFilter(signal)
  let targetPath = ''
  let targetStats: { dev: number; ino: number } | undefined
  try {
    let current = canonicalRoot
    for (let index = 0; index < segments.length; index++) {
      signal.throwIfAborted()
      const segment = segments[index]!
      current = join(current, segment)
      let stats
      try {
        stats = await lstat(current)
      } catch {
        signal.throwIfAborted()
        throw new TaskError('目标文件或目录不可访问。')
      }
      signal.throwIfAborted()
      if (stats.isSymbolicLink()) throw new TaskError('拒绝读取符号链接或目录联接。')
      let hidden: boolean
      try {
        hidden = await metadata.check(current)
      } catch {
        signal.throwIfAborted()
        throw new TaskError('无法确认文件隐藏属性，已拒绝读取。')
      }
      signal.throwIfAborted()
      if (hidden) throw new TaskError('拒绝读取隐藏目录或隐藏文件。')
      let canonicalCurrent: string
      try {
        canonicalCurrent = await realpath(current)
      } catch {
        signal.throwIfAborted()
        throw new TaskError('目标路径不可解析。')
      }
      signal.throwIfAborted()
      if (!contained(canonicalRoot, canonicalCurrent)) {
        throw new TaskError('目标路径超出授权目录范围。')
      }
      if (index === segments.length - 1) {
        if (!stats.isFile()) throw new TaskError('目标不是普通文件。')
        if (stats.size > limits.maxFileBytes) {
          throw new TaskError(`文件大小超过 ${limits.maxFileBytes} 字节上限，已拒绝读取。`)
        }
        targetPath = canonicalCurrent
        if (typeof stats.dev === 'number' && Number.isFinite(stats.dev) && typeof stats.ino === 'number' && Number.isFinite(stats.ino)) {
          targetStats = { dev: stats.dev, ino: stats.ino }
        }
      } else if (!stats.isDirectory()) {
        throw new TaskError('路径中间段不是目录。')
      }
    }
  } finally {
    metadata.close()
  }

  signal.throwIfAborted()
  let handle
  try {
    handle = await openFile(targetPath, 'r')
  } catch {
    signal.throwIfAborted()
    throw new TaskError('目标文件无法打开。')
  }
  const chunks: Buffer[] = []
  let totalBytes = 0
  try {
    const fileStats = await handle.stat()
    signal.throwIfAborted()
    if (!fileStats.isFile()) throw new TaskError('目标不是普通文件。')
    if (
      targetStats !== undefined
      && typeof fileStats.dev === 'number' && Number.isFinite(fileStats.dev)
      && typeof fileStats.ino === 'number' && Number.isFinite(fileStats.ino)
      && (fileStats.dev !== targetStats.dev || fileStats.ino !== targetStats.ino)
    ) {
      throw new TaskError('目标文件在打开前后发生变化，已拒绝读取。', 'tool_error')
    }
    if (fileStats.size > limits.maxFileBytes) {
      throw new TaskError(`文件大小超过 ${limits.maxFileBytes} 字节上限，已拒绝读取。`)
    }
    const chunkSize = Math.min(65_536, limits.maxFileBytes + 1)
    const buffer = Buffer.allocUnsafe(chunkSize)
    while (true) {
      signal.throwIfAborted()
      const { bytesRead } = await handle.read(buffer, 0, chunkSize, null)
      signal.throwIfAborted()
      if (bytesRead === 0) break
      totalBytes += bytesRead
      if (totalBytes > limits.maxFileBytes) {
        throw new TaskError(`文件读取超过 ${limits.maxFileBytes} 字节上限，已拒绝读取。`)
      }
      chunks.push(Buffer.from(buffer.subarray(0, bytesRead)))
    }
  } finally {
    await handle.close()
  }

  const raw = Buffer.concat(chunks, totalBytes)
  if (raw.includes(0)) {
    throw new TaskError('检测到二进制文件内容，已拒绝读取。')
  }
  let text: string
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(raw)
  } catch {
    throw new TaskError('文件不是有效的 UTF-8 文本，已拒绝读取。')
  }
  if (text.length === 0) {
    return {
      path: args.path,
      startLine: 1,
      endLine: 0,
      totalLines: 0,
      truncated: false,
      reasons: [],
      byteLength: 0,
      content: '',
    }
  }

  const normalized = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
  const trimmed = normalized.endsWith('\n') ? normalized.slice(0, -1) : normalized
  const lines = trimmed.split('\n')
  const totalLines = lines.length
  if (args.startLine > totalLines) {
    throw new RecoverableToolError('LINE_OUT_OF_RANGE', `起始行 ${args.startLine} 超出文件总行数 ${totalLines}，请在 1 到 ${totalLines} 之间重试。`)
  }

  const startIndex = args.startLine - 1
  const maxLinesToRead = Math.min(args.lineCount, limits.maxLines)
  const selected: string[] = []
  let byteLength = 0
  let hitByteLimit = false
  for (let offset = 0; offset < maxLinesToRead && startIndex + offset < totalLines; offset++) {
    const line = lines[startIndex + offset]!
    const prefix = selected.length > 0 ? '\n' : ''
    const pieceBytes = Buffer.byteLength(prefix + line, 'utf8')
    if (byteLength + pieceBytes > limits.maxExcerptBytes) {
      hitByteLimit = true
      if (selected.length === 0 && limits.maxExcerptBytes > 0) {
        const clipped = truncateUtf8(line, limits.maxExcerptBytes)
        selected.push(clipped)
        byteLength = Buffer.byteLength(clipped, 'utf8')
      }
      break
    }
    selected.push(line)
    byteLength += pieceBytes
  }

  const endLine = selected.length === 0 ? args.startLine - 1 : args.startLine + selected.length - 1
  const reasons: Array<'lines' | 'bytes'> = []
  if (hitByteLimit) reasons.push('bytes')
  if ((!hitByteLimit && endLine < totalLines) || (args.lineCount > limits.maxLines && endLine < totalLines)) {
    reasons.push('lines')
  }
  return {
    path: args.path,
    startLine: args.startLine,
    endLine,
    totalLines,
    truncated: reasons.length > 0,
    reasons,
    byteLength,
    content: selected.join('\n'),
  }
}
