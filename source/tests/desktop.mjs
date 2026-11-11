import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron as electron } from 'playwright'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(import.meta.url)
const artifacts = join(root, 'test-results')
mkdirSync(artifacts, { recursive: true })
const requests = []
const server = createServer(async (request, response) => {
  const chunks = []
  for await (const chunk of request) chunks.push(chunk)
  const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  requests.push(body)
  const toolResult = body.messages.findLast(message => message.role === 'tool')
  const message = toolResult
    ? { role: 'assistant', content: '测试响应：已收到只读工具返回的真实数据。CPU 为短窗口采样，不能据此判断持续故障。' }
    : { role: 'assistant', content: null, tool_calls: [{ id: 'call-desktop-fixture', type: 'function', function: { name: 'get_system_status', arguments: '{}' } }] }
  response.writeHead(200, { 'Content-Type': 'application/json' })
  response.end(JSON.stringify({ id: 'completion-fixture', object: 'chat.completion', created: 0, model: 'local-fixture', choices: [{ index: 0, message, finish_reason: toolResult ? 'stop' : 'tool_calls' }] }))
})
await new Promise(resolveListen => server.listen(0, '127.0.0.1', resolveListen))
const environment = { ...process.env, ASSISTANT_MODEL: 'local-fixture', ASSISTANT_BASE_URL: `http://127.0.0.1:${server.address().port}/v1`, ASSISTANT_API_KEY: 'local-test-only' }
delete environment.ELECTRON_RUN_AS_NODE
let application
let passed = 0
function pass(label) { passed++; console.log(`PASS: ${label}`) }

try {
  application = await electron.launch({ executablePath: require('electron'), args: [root], cwd: root, env: environment })
  const page = await application.firstWindow()
  await page.waitForSelector('#task-input')
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  const bridge = await page.evaluate(() => ({ methods: Object.keys(window.assistant).sort(), node: typeof window.require }))
  assert.deepEqual(bridge.methods, ['cancel', 'inspectSystem', 'onEvent', 'run'])
  assert.equal(bridge.node, 'undefined')
  const preferences = await application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.getLastWebPreferences())
  assert.equal(preferences.contextIsolation, true)
  assert.equal(preferences.sandbox, true)
  assert.equal(preferences.nodeIntegration, false)
  pass('restricted bridge and isolated renderer')

  await page.locator('#task-input').fill('   ')
  assert.equal(await page.locator('#send').isDisabled(), true)
  await page.locator('#task-input').fill('a'.repeat(4001))
  assert.equal(await page.locator('#send').isDisabled(), true)
  assert.ok(await page.locator('#input-error').textContent())
  await assert.rejects(page.evaluate(() => window.assistant.run({ taskId: 'invalid-test', text: 7 })))
  pass('empty, oversized and invalid IPC input rejected')

  await page.locator('#task-input').fill('看看当前电脑状态')
  await page.evaluate(() => {
    const input = document.getElementById('task-input')
    input.dispatchEvent(new CompositionEvent('compositionstart'))
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, isComposing: true, bubbles: true }))
  })
  assert.equal(await page.locator('.message.user').count(), 0)
  await page.evaluate(() => document.getElementById('task-input').dispatchEvent(new CompositionEvent('compositionend')))
  await page.locator('#task-input').press('Enter')
  assert.ok((await page.locator('#task-input').inputValue()).includes('\n'))
  await page.locator('#task-input').press('Control+Enter')
  await page.waitForFunction(() => document.getElementById('state').textContent === '已完成')
  assert.equal(requests.length, 2)
  const history = requests[1].messages
  assert.equal(history.at(-2).tool_calls[0].id, history.at(-1).tool_call_id)
  const snapshot = JSON.parse(history.at(-1).content)
  assert.ok(snapshot.cpuUsagePercent >= 0 && snapshot.cpuUsagePercent <= 100)
  assert.ok(snapshot.memoryFreeBytes <= snapshot.memoryTotalBytes)
  assert.equal(await page.locator('#cpu').textContent(), `${snapshot.cpuUsagePercent.toFixed(1)}%`)
  assert.equal(await page.locator('#events li').count(), 4)
  assert.ok((await page.locator('.message.assistant').last().textContent()).includes('测试响应'))
  pass('Chinese input, synthetic composition guard and SDK/tool round trip')

  await page.screenshot({ path: join(artifacts, 'desktop.png') })
  const countBefore = await page.locator('.message.user').count()
  await page.locator('#task-input').fill('<img src=x onerror=alert(1)>查看状态')
  await page.evaluate(() => { const form = document.getElementById('composer'); form.requestSubmit(); form.requestSubmit() })
  await page.waitForFunction(() => document.getElementById('state').textContent === '已完成')
  assert.equal(await page.locator('.message.user').count(), countBefore + 1)
  assert.equal(await page.locator('.message.user img').count(), 0)
  assert.ok((await page.locator('.message.user').last().textContent()).includes('<img'))
  pass('duplicate submission blocked and markup rendered as text')

  const countRequests = requests.length
  await page.locator('#inspect').click()
  await page.waitForFunction(() => document.getElementById('state').textContent === '已完成')
  assert.equal(requests.length, countRequests)
  assert.ok((await page.locator('#sample-source').textContent()).includes('未经过模型'))
  pass('direct read-only collection is separate from the model path')

  await page.evaluate(() => { document.getElementById('inspect').click(); document.getElementById('cancel').click() })
  await page.waitForFunction(() => document.getElementById('state').textContent === '已取消')
  assert.equal(await page.locator('#snapshot').getAttribute('data-ready'), 'false')
  pass('cancellation stops sampling and does not mark stale data current')

  await application.evaluate(() => { process.env.ASSISTANT_MODEL = '' })
  await page.locator('#task-input').fill('缺少模型配置时保留输入')
  await page.locator('#send').click()
  await page.waitForFunction(() => document.getElementById('state').textContent === '未完成')
  assert.equal(await page.locator('#task-input').inputValue(), '缺少模型配置时保留输入')
  assert.ok((await page.locator('.message.error').last().textContent()).includes('尚未配置'))
  pass('missing model configuration fails explicitly and preserves input')

  const rejected = await application.evaluate(async ({ BrowserWindow }) => {
    const original = BrowserWindow.getAllWindows()[0]
    const rogue = new BrowserWindow({ show: false, webPreferences: { preload: original.webContents.getLastWebPreferences().preload, contextIsolation: true, sandbox: true, nodeIntegration: false } })
    try {
      await rogue.loadURL('assistant://app/index.html')
      try { await rogue.webContents.executeJavaScript("window.assistant.inspectSystem('rogue-test')"); return false } catch { return true }
    } finally { rogue.destroy() }
  })
  assert.equal(rejected, true)
  pass('another renderer cannot invoke privileged handlers')

  await application.evaluate(() => { process.env.ASSISTANT_MODEL = 'local-fixture' })
  await page.reload()
  await page.locator('#task-input').fill('看看当前电脑状态')
  await page.locator('#send').click()
  await page.waitForFunction(() => document.getElementById('state').textContent === '已完成')
  for (const width of [1100, 420]) {
    await application.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setSize(size, 820), width)
    await page.waitForFunction(size => Math.abs(window.innerWidth - size) < 40, width)
    const layout = await page.evaluate(() => ({ viewport: innerWidth, content: document.documentElement.scrollWidth }))
    assert.ok(layout.content <= layout.viewport)
  }
  await page.screenshot({ path: join(artifacts, 'narrow.png'), fullPage: true })
  assert.equal(errors.length, 0, errors.join('\n'))
  pass('desktop and narrow layouts render without page errors or horizontal overflow')
  console.log(`${passed} desktop checks passed; model responses are local fixtures, measurements are live.`)
} finally {
  if (application) await application.close()
  await new Promise(resolveClose => server.close(resolveClose))
}