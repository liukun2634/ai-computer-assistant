import { existsSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const REQUIRED_NODE_MIN = '22.18.0'
const EXACT_STABLE_SEMVER = /^\d+\.\d+\.\d+$/
const REQUIRED_BUILD_FILES = ['main.cjs', 'preload.cjs', 'renderer.js', 'index.html', 'style.css']
const REQUIRED_LICENSE_FILES = [
  'node_modules/electron/LICENSE',
  'node_modules/openai/LICENSE',
  'node_modules/lucide/LICENSE',
]
const VALID_API_MODES = new Set(['', 'chat', 'responses'])
const VALID_BOOL_FLAGS = new Set(['', 'true', 'false', '1', '0'])

function parseSemver(version) {
  if (typeof version !== 'string') return null
  const clean = version.trim().replace(/^v/, '')
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(clean)
  if (!match) return null
  return {
    raw: clean,
    tuple: [Number(match[1]), Number(match[2]), Number(match[3])],
    prerelease: match[4] ?? null,
  }
}

function compareSemver(left, right) {
  for (let i = 0; i < 3; i++) {
    if (left[i] !== right[i]) return left[i] - right[i]
  }
  return 0
}

export function checkNodeVersion(currentVersion = process.versions.node, minVersion = REQUIRED_NODE_MIN) {
  const current = parseSemver(currentVersion)
  const minimum = parseSemver(minVersion)
  if (!current || !minimum) {
    return {
      id: 'node_version',
      label: 'Node.js 版本基线',
      passed: false,
      detail: `无法解析版本号（当前 ${String(currentVersion)}，要求 >= ${String(minVersion)}）`,
    }
  }
  const cmp = compareSemver(current.tuple, minimum.tuple)
  const ok = cmp > 0 || (cmp === 0 && (current.prerelease === null || minimum.prerelease !== null))
  return {
    id: 'node_version',
    label: 'Node.js 版本基线',
    passed: ok,
    detail: ok
      ? `Node.js ${current.raw} >= ${minimum.raw}`
      : `Node.js ${current.raw} 低于要求的 ${minimum.raw}`,
  }
}

export function checkPinnedVersions(pkg, lock) {
  const issues = []
  const sections = ['dependencies', 'devDependencies']
  const rootPkg = lock?.packages?.[''] ?? {}
  let checkedCount = 0

  for (const section of sections) {
    const entries = pkg?.[section] && typeof pkg[section] === 'object' ? Object.entries(pkg[section]) : []
    const lockSection = rootPkg?.[section] && typeof rootPkg[section] === 'object' ? rootPkg[section] : {}
    for (const [name, version] of entries) {
      checkedCount++
      if (typeof version !== 'string' || !EXACT_STABLE_SEMVER.test(version)) {
        issues.push(`${section}.${name}="${String(version)}" 不是精确锁定的稳定版本号`)
        continue
      }
      if (lockSection[name] !== version) {
        issues.push(`package-lock.json 顶层 ${section}.${name}="${String(lockSection[name])}" 与 package.json (${version}) 不一致`)
      }
      const installedLockEntry = lock?.packages?.[`node_modules/${name}`]
      if (!installedLockEntry || installedLockEntry.version !== version) {
        issues.push(`package-lock.json 条目 node_modules/${name} 版本 "${String(installedLockEntry?.version)}" 与 ${version} 不匹配`)
      }
    }
  }

  return {
    id: 'pinned_versions',
    label: '依赖精确锁定稳定版',
    passed: checkedCount > 0 && issues.length === 0,
    detail: checkedCount === 0
      ? '未在 package.json 中找到依赖声明'
      : issues.length === 0
        ? `全部 ${checkedCount} 项依赖均为精确锁定稳定版且与 package-lock.json 一致`
        : issues.join('；'),
  }
}

export function checkBuildArtifacts(sourceRoot) {
  const missing = []
  for (const rel of REQUIRED_BUILD_FILES) {
    const fullPath = join(sourceRoot, 'dist', rel)
    if (!existsSync(fullPath)) {
      missing.push(`dist/${rel}（缺失）`)
      continue
    }
    const stats = statSync(fullPath)
    if (!stats.isFile() || stats.size <= 0) {
      missing.push(`dist/${rel}（空文件）`)
    }
  }
  return {
    id: 'build_artifacts',
    label: '构建产物完整性',
    passed: missing.length === 0,
    detail: missing.length === 0
      ? `dist/ 全部 ${REQUIRED_BUILD_FILES.length} 个产物存在且非空`
      : `缺失或空文件：${missing.join(', ')}`,
  }
}

function parseDotEnvLines(content) {
  const parsed = new Map()
  const lines = String(content).replace(/\r\n/g, '\n').split('\n')
  for (const rawLine of lines) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    const eqIndex = line.indexOf('=')
    if (eqIndex <= 0) continue
    const key = line.slice(0, eqIndex).trim()
    let value = line.slice(eqIndex + 1).trim()
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith('\'') && value.endsWith('\''))) {
      value = value.slice(1, -1).trim()
    }
    parsed.set(key, value)
  }
  return parsed
}

export function checkEnvExample(content) {
  if (typeof content !== 'string' || !content.trim()) {
    return {
      id: 'env_example',
      label: '.env.example 凭据留空检查',
      passed: false,
      detail: '.env.example 不存在或内容为空',
    }
  }
  const entries = parseDotEnvLines(content)
  if (!entries.has('ASSISTANT_API_KEY')) {
    return {
      id: 'env_example',
      label: '.env.example 凭据留空检查',
      passed: false,
      detail: '.env.example 缺少 ASSISTANT_API_KEY 占位项',
    }
  }
  const leakedKeys = []
  for (const [key, value] of entries) {
    if (/(?:^|_)(?:API_KEY|KEY|SECRET|TOKEN|PASSWORD|PRIVATE_KEY)(?:_|$)/i.test(key) && value.length > 0) {
      leakedKeys.push(key)
    }
  }
  return {
    id: 'env_example',
    label: '.env.example 凭据留空检查',
    passed: leakedKeys.length === 0,
    detail: leakedKeys.length === 0
      ? '.env.example 存在且凭据占位项均留空'
      : `检测到非空凭据占位项：${leakedKeys.join(', ')}`,
  }
}

export function checkLicenseFiles(sourceRoot) {
  const missing = []
  for (const rel of REQUIRED_LICENSE_FILES) {
    const fullPath = join(sourceRoot, rel)
    if (!existsSync(fullPath)) {
      missing.push(rel)
      continue
    }
    const stats = statSync(fullPath)
    if (!stats.isFile() || stats.size <= 0) {
      missing.push(`${rel}（空文件）`)
    }
  }
  return {
    id: 'license_files',
    label: '核心第三方许可证文件',
    passed: missing.length === 0,
    detail: missing.length === 0
      ? `核心第三方依赖许可证文件均存在（${REQUIRED_LICENSE_FILES.length}/${REQUIRED_LICENSE_FILES.length}）`
      : `缺少许可证文件：${missing.join(', ')}`,
  }
}

export function checkEnvConfig(env = process.env, dotEnvContent) {
  const sources = []
  if (typeof dotEnvContent === 'string') {
    const fileMap = parseDotEnvLines(dotEnvContent)
    sources.push({ label: '.env', get: key => fileMap.get(key) })
  }
  sources.push({ label: 'process.env', get: key => env?.[key] })

  const issues = []
  for (const source of sources) {
    const apiMode = source.get('ASSISTANT_API_MODE')
    if (apiMode !== undefined && !VALID_API_MODES.has(String(apiMode).trim().toLowerCase())) {
      issues.push(`${source.label} 中 ASSISTANT_API_MODE 取值非法（仅支持 chat 或 responses）`)
    }
    const stream = source.get('ASSISTANT_STREAM')
    if (stream !== undefined && !VALID_BOOL_FLAGS.has(String(stream).trim().toLowerCase())) {
      issues.push(`${source.label} 中 ASSISTANT_STREAM 取值非法（仅支持 true、false、1 或 0）`)
    }
    const mcpDemo = source.get('ASSISTANT_MCP_DEMO')
    if (mcpDemo !== undefined && !VALID_BOOL_FLAGS.has(String(mcpDemo).trim().toLowerCase())) {
      issues.push(`${source.label} 中 ASSISTANT_MCP_DEMO 取值非法（仅支持 true、false、1 或 0）`)
    }
  }

  return {
    id: 'env_config',
    label: '环境变量配置语法体检',
    passed: issues.length === 0,
    detail: issues.length === 0
      ? 'ASSISTANT_API_MODE / ASSISTANT_STREAM / ASSISTANT_MCP_DEMO 语法合法（未输出任何凭据值）'
      : issues.join('；'),
  }
}

export function runPreflightChecks(options = {}) {
  const sourceRoot = options.sourceRoot ?? resolve(dirname(fileURLToPath(import.meta.url)), '..')
  const pkgPath = join(sourceRoot, 'package.json')
  const lockPath = join(sourceRoot, 'package-lock.json')
  const envExamplePath = join(sourceRoot, '.env.example')
  const dotEnvPath = join(sourceRoot, '.env')

  const pkg = existsSync(pkgPath) ? JSON.parse(readFileSync(pkgPath, 'utf8')) : null
  const lock = existsSync(lockPath) ? JSON.parse(readFileSync(lockPath, 'utf8')) : null
  const envExampleContent = existsSync(envExamplePath) ? readFileSync(envExamplePath, 'utf8') : ''
  const dotEnvContent = existsSync(dotEnvPath) ? readFileSync(dotEnvPath, 'utf8') : undefined

  const checks = [
    checkNodeVersion(options.nodeVersion ?? process.versions.node),
    checkPinnedVersions(pkg, lock),
    checkBuildArtifacts(sourceRoot),
    checkEnvExample(envExampleContent),
    checkLicenseFiles(sourceRoot),
    checkEnvConfig(options.env ?? process.env, dotEnvContent),
  ]

  return {
    passed: checks.every(item => item.passed),
    checks,
  }
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)

if (isMain) {
  const report = runPreflightChecks()
  for (const item of report.checks) {
    console.log(`${item.passed ? 'PASS' : 'FAIL'} [${item.id}] ${item.label}: ${item.detail}`)
  }
  const passedCount = report.checks.filter(item => item.passed).length
  console.log(`${report.passed ? 'PASS' : 'FAIL'} preflight: ${passedCount}/${report.checks.length} checks passed.`)
  if (!report.passed) {
    process.exitCode = 1
  }
}
