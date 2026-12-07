import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runPreflightChecks } from './preflight-check.mjs'

export const BUNDLE_WHITELIST = Object.freeze([
  'dist/main.cjs',
  'dist/preload.cjs',
  'dist/renderer.js',
  'dist/index.html',
  'dist/style.css',
  'scripts/mcp-demo-server.mjs',
  '.env.example',
])

export const THIRD_PARTY_LICENSE_PACKAGES = Object.freeze([
  'electron',
  'openai',
  'lucide',
])

export const HONEST_BUNDLE_NOTICE =
  'This bundle is an unsigned reproducible distribution layout, not a code-signed Windows .exe installer.'

const GENERATED_BUNDLE_FILES = Object.freeze([
  'package.json',
  'THIRD_PARTY_NOTICES.txt',
  'SHA256SUMS.txt',
])

const FORBIDDEN_TOP_OR_SEGMENT_NAMES = new Set([
  '.env',
  'tests',
  'test-results',
  'node_modules',
  'src',
  'release',
  'package-lock.json',
  'tsconfig.json',
  'build.mjs',
])

const ABS_USER_PATH_PATTERN = /[A-Za-z]:\\Users\\|[A-Za-z]:\/Users\/|\/Users\/|\/home\//

function compareCodeUnits(left, right) {
  return left < right ? -1 : left > right ? 1 : 0
}

function normalizeRelPath(root, target) {
  return relative(root, target).split(sep).join('/')
}

function sha256Buffer(buffer) {
  return createHash('sha256').update(buffer).digest('hex')
}

function collectBundleFiles(dir, rootDir = dir, out = []) {
  const entries = readdirSync(dir, { withFileTypes: true })
  entries.sort((a, b) => compareCodeUnits(a.name, b.name))
  for (const entry of entries) {
    const fullPath = join(dir, entry.name)
    if (entry.isSymbolicLink()) {
      throw new Error(`Bundle contains disallowed symbolic link: ${normalizeRelPath(rootDir, fullPath)}`)
    }
    if (entry.isDirectory()) {
      if (FORBIDDEN_TOP_OR_SEGMENT_NAMES.has(entry.name)) {
        throw new Error(`Bundle contains forbidden directory: ${normalizeRelPath(rootDir, fullPath)}`)
      }
      collectBundleFiles(fullPath, rootDir, out)
    } else if (entry.isFile()) {
      const relPath = normalizeRelPath(rootDir, fullPath)
      const segments = relPath.split('/')
      if (segments.some(segment => FORBIDDEN_TOP_OR_SEGMENT_NAMES.has(segment))) {
        throw new Error(`Bundle contains forbidden file: ${relPath}`)
      }
      out.push(relPath)
    } else {
      throw new Error(`Bundle contains unsupported entry: ${normalizeRelPath(rootDir, fullPath)}`)
    }
  }
  return out
}

function assertNoMachineAbsolutePaths(outDir, relPaths, forbiddenLiterals) {
  const uniqueLiterals = [...new Set(forbiddenLiterals.filter(item => typeof item === 'string' && item.length > 3))]
  for (const relPath of relPaths) {
    const content = readFileSync(join(outDir, relPath), 'utf8')
    for (const literal of uniqueLiterals) {
      if (content.includes(literal)) {
        throw new Error(`Bundle file ${relPath} contains a forbidden machine absolute path literal.`)
      }
    }
    if (ABS_USER_PATH_PATTERN.test(content)) {
      throw new Error(`Bundle file ${relPath} contains an embedded user absolute path pattern.`)
    }
  }
}

function buildTrimmedPackageJson(sourcePkg) {
  const dependencies = sourcePkg.dependencies && typeof sourcePkg.dependencies === 'object'
    ? Object.fromEntries(
        Object.entries(sourcePkg.dependencies).sort(([a], [b]) => compareCodeUnits(a, b)),
      )
    : {}
  return {
    name: sourcePkg.name,
    version: sourcePkg.version,
    private: Boolean(sourcePkg.private),
    type: sourcePkg.type ?? 'module',
    main: sourcePkg.main ?? 'dist/main.cjs',
    ...(sourcePkg.engines ? { engines: sourcePkg.engines } : {}),
    scripts: {
      start: 'electron .',
    },
    dependencies,
  }
}

function buildThirdPartyNotices(sourceRoot, sourcePkg) {
  const sections = [
    'THIRD-PARTY SOFTWARE NOTICES AND INFORMATION',
    'This file aggregates full license texts for core runtime/framework dependencies included in or required by this distribution layout.',
    '',
  ]
  for (const pkgName of THIRD_PARTY_LICENSE_PACKAGES) {
    const licensePath = join(sourceRoot, 'node_modules', pkgName, 'LICENSE')
    if (!existsSync(licensePath)) {
      throw new Error(`Missing required third-party license file: node_modules/${pkgName}/LICENSE`)
    }
    const pkgVersion =
      sourcePkg?.dependencies?.[pkgName]
      ?? sourcePkg?.devDependencies?.[pkgName]
      ?? JSON.parse(readFileSync(join(sourceRoot, 'node_modules', pkgName, 'package.json'), 'utf8')).version
    const licenseBody = readFileSync(licensePath, 'utf8').replace(/\r\n/g, '\n').trimEnd()
    sections.push(`========================================================================`)
    sections.push(`Package: ${pkgName}@${pkgVersion}`)
    sections.push(`License source: node_modules/${pkgName}/LICENSE`)
    sections.push(`========================================================================`)
    sections.push(licenseBody)
    sections.push('')
  }
  return `${sections.join('\n')}`
}

function verifyBundleLayout({ sourceRoot, outDir }) {
  if (!existsSync(outDir) || !statSync(outDir).isDirectory()) {
    throw new Error('Bundle output directory does not exist.')
  }

  const allFiles = collectBundleFiles(outDir).sort(compareCodeUnits)
  const expectedAll = [...BUNDLE_WHITELIST, ...GENERATED_BUNDLE_FILES].sort(compareCodeUnits)
  const missing = expectedAll.filter(item => !allFiles.includes(item))
  if (missing.length > 0) {
    throw new Error(`Bundle is missing required files: ${missing.join(', ')}`)
  }
  const unexpected = allFiles.filter(item => !expectedAll.includes(item))
  if (unexpected.length > 0) {
    throw new Error(`Bundle contains unexpected non-whitelist files: ${unexpected.join(', ')}`)
  }

  const bundlePkg = JSON.parse(readFileSync(join(outDir, 'package.json'), 'utf8'))
  if ('devDependencies' in bundlePkg) {
    throw new Error('Bundle package.json must not include devDependencies.')
  }
  const scriptNames = Object.keys(bundlePkg.scripts ?? {})
  if (scriptNames.length !== 1 || scriptNames[0] !== 'start') {
    throw new Error(`Bundle package.json scripts must contain only "start", got: ${scriptNames.join(', ')}`)
  }

  const noticesText = readFileSync(join(outDir, 'THIRD_PARTY_NOTICES.txt'), 'utf8')
  for (const pkgName of THIRD_PARTY_LICENSE_PACKAGES) {
    if (!noticesText.includes(`Package: ${pkgName}@`)) {
      throw new Error(`THIRD_PARTY_NOTICES.txt is missing license section for ${pkgName}.`)
    }
  }

  const sumsRaw = readFileSync(join(outDir, 'SHA256SUMS.txt'), 'utf8').replace(/\r\n/g, '\n')
  const sumLines = sumsRaw.split('\n').filter(line => line.length > 0)
  const parsedEntries = []
  const seenPaths = new Set()
  for (const line of sumLines) {
    const match = /^([0-9a-f]{64})  (\d+)  (.+)$/.exec(line)
    if (!match) {
      throw new Error(`Invalid SHA256SUMS.txt entry format: ${line}`)
    }
    const [, sha256, bytesStr, relPath] = match
    if (seenPaths.has(relPath)) {
      throw new Error(`Duplicate SHA256SUMS.txt entry: ${relPath}`)
    }
    seenPaths.add(relPath)
    parsedEntries.push({ path: relPath, sha256, bytes: Number(bytesStr) })
  }

  const expectedHashedFiles = allFiles.filter(item => item !== 'SHA256SUMS.txt').sort(compareCodeUnits)
  const recordedPaths = parsedEntries.map(item => item.path)
  const sortedRecordedPaths = [...recordedPaths].sort(compareCodeUnits)
  if (JSON.stringify(recordedPaths) !== JSON.stringify(sortedRecordedPaths)) {
    throw new Error('SHA256SUMS.txt entries are not sorted in lexicographical order.')
  }
  if (JSON.stringify(recordedPaths) !== JSON.stringify(expectedHashedFiles)) {
    throw new Error('SHA256SUMS.txt file list does not match bundle contents.')
  }

  for (const entry of parsedEntries) {
    const data = readFileSync(join(outDir, entry.path))
    if (data.length !== entry.bytes) {
      throw new Error(`Byte size mismatch for ${entry.path}: expected ${entry.bytes}, got ${data.length}`)
    }
    const actualHash = sha256Buffer(data)
    if (actualHash !== entry.sha256) {
      throw new Error(`SHA-256 mismatch for ${entry.path}: expected ${entry.sha256}, got ${actualHash}`)
    }
  }

  const home = homedir()
  assertNoMachineAbsolutePaths(outDir, allFiles, [
    sourceRoot,
    sourceRoot.split(sep).join('/'),
    outDir,
    outDir.split(sep).join('/'),
    home,
    home.split(sep).join('/'),
  ])

  return parsedEntries
}

function defaultOutDir(sourceRoot) {
  const pkgPath = join(sourceRoot, 'package.json')
  const pkg = existsSync(pkgPath) ? JSON.parse(readFileSync(pkgPath, 'utf8')) : { name: 'ai-computer-assistant', version: '0.1.0' }
  return join(sourceRoot, 'release', `${pkg.name}-${pkg.version}-bundle`)
}

export function assembleReleaseBundle(options = {}) {
  const sourceRoot = resolve(options.sourceRoot ?? resolve(dirname(fileURLToPath(import.meta.url)), '..'))
  const outDir = resolve(options.outDir ?? defaultOutDir(sourceRoot))
  const checkOnly = options.checkOnly === true

  if (checkOnly) {
    const verifiedFiles = verifyBundleLayout({ sourceRoot, outDir })
    return {
      ok: true,
      mode: 'verify',
      outDir,
      fileCount: verifiedFiles.length + 1,
      files: verifiedFiles,
      notice: HONEST_BUNDLE_NOTICE,
    }
  }

  const preflight = runPreflightChecks({ sourceRoot })
  if (!preflight.passed) {
    const failed = preflight.checks.filter(item => !item.passed).map(item => `[${item.id}] ${item.detail}`)
    throw new Error(`Preflight checks failed; refusing to assemble bundle: ${failed.join(' | ')}`)
  }

  const relSourceToOut = relative(outDir, sourceRoot)
  if (outDir === sourceRoot || (!isAbsolute(relSourceToOut) && relSourceToOut !== '' && !relSourceToOut.startsWith(`..${sep}`) && relSourceToOut !== '..')) {
    throw new Error('Refusing to overwrite sourceRoot or a parent directory of sourceRoot.')
  }

  const sourcePkg = JSON.parse(readFileSync(join(sourceRoot, 'package.json'), 'utf8'))
  rmSync(outDir, { recursive: true, force: true })
  mkdirSync(outDir, { recursive: true })

  for (const relPath of BUNDLE_WHITELIST) {
    const srcPath = join(sourceRoot, relPath)
    if (!existsSync(srcPath) || !statSync(srcPath).isFile()) {
      throw new Error(`Missing whitelist runtime file: ${relPath}`)
    }
    const dstPath = join(outDir, relPath)
    mkdirSync(dirname(dstPath), { recursive: true })
    copyFileSync(srcPath, dstPath)
  }

  const trimmedPkg = buildTrimmedPackageJson(sourcePkg)
  writeFileSync(join(outDir, 'package.json'), `${JSON.stringify(trimmedPkg, null, 2)}\n`, 'utf8')

  const notices = buildThirdPartyNotices(sourceRoot, sourcePkg)
  writeFileSync(join(outDir, 'THIRD_PARTY_NOTICES.txt'), notices, 'utf8')

  const bundleFiles = collectBundleFiles(outDir).sort(compareCodeUnits)
  const sumLines = bundleFiles.map(relPath => {
    const data = readFileSync(join(outDir, relPath))
    return `${sha256Buffer(data)}  ${data.length}  ${relPath}`
  })
  writeFileSync(join(outDir, 'SHA256SUMS.txt'), `${sumLines.join('\n')}\n`, 'utf8')

  const verifiedFiles = verifyBundleLayout({ sourceRoot, outDir })
  return {
    ok: true,
    mode: 'assemble',
    outDir,
    fileCount: verifiedFiles.length + 1,
    files: verifiedFiles,
    notice: HONEST_BUNDLE_NOTICE,
  }
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)

if (isMain) {
  const args = process.argv.slice(2)
  const verifyMode = args.includes('--verify')
  const outFlagIndex = args.indexOf('--out')
  const sourceRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
  const outDir = outFlagIndex >= 0 && args[outFlagIndex + 1] ? resolve(args[outFlagIndex + 1]) : defaultOutDir(sourceRoot)

  try {
    const report = assembleReleaseBundle({ sourceRoot, outDir, checkOnly: verifyMode })
    const displayTarget = relative(sourceRoot, report.outDir).startsWith('..')
      ? basename(report.outDir)
      : normalizeRelPath(sourceRoot, report.outDir)
    console.log(
      `PASS package:bundle${verifyMode ? ' --verify' : ''}: ${report.files.length} checksummed files (${report.fileCount} total) in ${displayTarget}.`,
    )
    console.log(report.notice)
  } catch (error) {
    console.error(`FAIL package:bundle${verifyMode ? ' --verify' : ''}: ${error instanceof Error ? error.message : String(error)}`)
    process.exitCode = 1
  }
}
