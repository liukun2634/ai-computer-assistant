import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdirSync } from 'node:fs'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron as electron } from 'playwright'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(import.meta.url)
const artifacts = join(root, 'test-results')
mkdirSync(artifacts, { recursive: true })
const requests = []
const requestUrls = []
let scenario = 'status'
let includeUsage = true
let delayedRequestEntered = null
let resolveDelayedRequest = null
const fixture = await mkdtemp(join(tmpdir(), 'assistant-desktop-'))
const searchRoot = join(fixture, 'synthetic-scope')
await mkdir(join(searchRoot, 'notes'), { recursive: true })
await mkdir(join(searchRoot, 'config'), { recursive: true })
await writeFile(join(searchRoot, 'report.txt'), 'synthetic data')
await writeFile(join(searchRoot, 'notes', 'report-draft.txt'), [
  '标题：合成周报（测试文件）',
  '要点：只读摘录仅限本次查找命中的相对路径。',
  '转义核对：<img src=x onerror=alert(1)> 必须按纯文本显示。',
  '结论：验证通过，未访问真实用户目录或外部模型。',
].join('\n'), 'utf8')
await writeFile(join(searchRoot, 'notes', 'long-preview.txt'), Array.from({ length: 40 }, (_, i) => `LINE_${i + 1}:${'a'.repeat(110)}"\\`).join('\n'), 'utf8')
await writeFile(join(searchRoot, 'config', 'service.ini'), [
  '[service]',
  'request_timeout_ms=4500',
  'listen_port=8443',
  'escape_check=<script>alert(1)</script>',
  'mode=readonly',
].join('\n'), 'utf8')
await writeFile(join(searchRoot, 'config', 'binary.dat'), Buffer.from('request_timeout_ms\x00binary'))
await writeFile(join(searchRoot, '.env'), 'not a credential; synthetic fixture')
function writeSse(response, payload, eventName) {
  if (eventName) response.write(`event: ${eventName}\n`)
  response.write(`data: ${typeof payload === 'string' ? payload : JSON.stringify(payload)}\n\n`)
}
const server = createServer(async (request, response) => {
  const chunks = []
  for await (const chunk of request) chunks.push(chunk)
  const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  requests.push(body)
  requestUrls.push(request.url ?? '')
  const isResponses = (request.url ?? '').endsWith('/responses')
  const isStream = body.stream === true
  const toolCount = isResponses
    ? (Array.isArray(body.input) ? body.input : []).filter(item => item.type === 'function_call_output').length
    : (Array.isArray(body.messages) ? body.messages : []).filter(message => message.role === 'tool').length

  if (scenario === 'stream-truncated' && isStream) {
    response.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' })
    if (isResponses) {
      writeSse(response, { type: 'response.created', sequence_number: 1, response: { id: 'resp-trunc', object: 'response', status: 'in_progress', output: [] } }, 'response.created')
      writeSse(response, { type: 'response.output_text.delta', sequence_number: 2, item_id: 'msg-trunc', output_index: 0, content_index: 0, delta: '半截未完成内容：', logprobs: [] }, 'response.output_text.delta')
      writeSse(response, { type: 'response.output_text.delta', sequence_number: 3, item_id: 'msg-trunc', output_index: 0, content_index: 0, delta: '连接即将断开', logprobs: [] }, 'response.output_text.delta')
    } else {
      writeSse(response, { id: 'chat-trunc', object: 'chat.completion.chunk', created: 0, model: 'local-fixture', choices: [{ index: 0, delta: { content: '半截未完成内容' }, finish_reason: null }] })
    }
    response.end()
    return
  }

  let message
  if (scenario === 'delayed-session') {
    delayedRequestEntered?.()
    await new Promise(resolveDelay => { resolveDelayedRequest = resolveDelay })
    message = { role: 'assistant', content: '延迟返回：绝不应在窗口销毁后反向写入 sessionStore。' }
  } else if (scenario === 'refusal') {
    message = { role: 'assistant', content: null, refusal: 'synthetic refusal' }
  } else if (scenario === 'text') {
    message = { role: 'assistant', content: 'synthetic answer without evidence' }
  } else if (scenario === 'session-followup') {
    message = { role: 'assistant', content: '模拟模型：已参考带时间戳的历史采样上下文回答上一轮总内存；如需当前实时数值请重新调用只读状态采样。' }
  } else if (scenario === 'excerpt') {
    if (toolCount === 0) {
      message = { role: 'assistant', content: null, tool_calls: [{ id: 'call-excerpt-search', type: 'function', function: { name: 'search_files', arguments: '{"query":"report"}' } }] }
    } else if (toolCount === 1) {
      message = { role: 'assistant', content: null, tool_calls: [{ id: 'call-excerpt-read', type: 'function', function: { name: 'read_file_excerpt', arguments: '{"path":"notes/report-draft.txt","startLine":1,"lineCount":4}' } }] }
    } else {
      message = {
        role: 'assistant',
        content: isResponses
          ? '模拟模型（Responses 流式）：已查找并读取 notes/report-draft.txt 第 1-4 行摘录。正文显示只读摘录验证完成，标签 <img src=x onerror=alert(1)> 按纯文本保留。'
          : '模拟模型：已查找并读取 notes/report-draft.txt 第 1-4 行摘录。正文显示只读摘录验证完成，其中的标签文本按纯文本保留。',
      }
    }
  } else if (scenario === 'long-excerpt') {
    if (toolCount === 0) {
      message = { role: 'assistant', content: null, tool_calls: [{ id: 'call-long-search', type: 'function', function: { name: 'search_files', arguments: '{"query":"long-preview"}' } }] }
    } else if (toolCount === 1) {
      message = { role: 'assistant', content: null, tool_calls: [{ id: 'call-long-read', type: 'function', function: { name: 'read_file_excerpt', arguments: '{"path":"notes/long-preview.txt","startLine":1,"lineCount":40}' } }] }
    } else {
      message = { role: 'assistant', content: '模拟模型：已收到长正文摘录。' }
    }
  } else if (scenario === 'content-search') {
    if (toolCount === 0) {
      message = {
        role: 'assistant',
        content: null,
        tool_calls: [{ id: 'call-content-search', type: 'function', function: { name: 'search_file_content', arguments: '{"query":"request_timeout_ms"}' } }],
      }
    } else if (toolCount === 1) {
      message = {
        role: 'assistant',
        content: null,
        tool_calls: [{ id: 'call-content-excerpt', type: 'function', function: { name: 'read_file_excerpt', arguments: '{"path":"config/service.ini","startLine":1,"lineCount":5}' } }],
      }
    } else {
      message = {
        role: 'assistant',
        content: '模拟模型：已通过 search_file_content 定位 config/service.ini 第 2 行，并经 read_file_excerpt 精读确认 request_timeout_ms=4500、listen_port=8443；转义探针 <script>alert(1)</script> 按纯文本保留。',
      }
    }
  } else if (scenario === 'mcp') {
    if (toolCount === 0) {
      message = {
        role: 'assistant',
        content: null,
        tool_calls: [{ id: 'call-mcp-demo', type: 'function', function: { name: 'mcp__demo__runtime_info', arguments: '{}' } }],
      }
    } else {
      message = {
        role: 'assistant',
        content: '模拟模型：已调用外部只读演示 MCP 工具 mcp__demo__runtime_info，收到运行环境摘要（协议 2025-03-26，未读取文件系统或环境变量）。',
      }
    }
  } else if (toolCount > 0) {
    message = { role: 'assistant', content: scenario === 'search' ? '模拟模型：在本轮授权目录中找到两条 report 文件名。未读取文件正文。' : '测试响应：已收到只读工具返回的真实数据。CPU 为短窗口采样，不能据此判断持续故障。' }
  } else {
    message = { role: 'assistant', content: null, tool_calls: [{ id: 'call-desktop-fixture', type: 'function', function: scenario === 'search' ? { name: 'search_files', arguments: '{"query":"report"}' } : { name: 'get_system_status', arguments: '{}' } }] }
  }

  const promptTokens = 140 + toolCount * 45
  const completionTokens = 26 + toolCount * 8
  const totalTokens = 166 + toolCount * 53

  if (isResponses) {
    const respUsage = includeUsage
      ? { input_tokens: promptTokens, output_tokens: completionTokens, total_tokens: totalTokens }
      : undefined
    const output = message.refusal
      ? [{ id: 'msg_ref', type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'refusal', refusal: message.refusal }] }]
      : message.tool_calls
        ? message.tool_calls.map((tc, idx) => ({
            id: `fc_${toolCount}_${idx}`,
            type: 'function_call',
            call_id: tc.id,
            name: tc.function.name,
            arguments: tc.function.arguments,
            status: 'completed',
          }))
        : [{ id: `msg_${toolCount}`, type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: message.content ?? '', annotations: [] }] }]

    if (!isStream) {
      response.writeHead(200, { 'Content-Type': 'application/json' })
      response.end(JSON.stringify({
        id: 'response-fixture',
        object: 'response',
        created_at: 0,
        status: 'completed',
        model: 'local-fixture',
        output,
        ...(respUsage ? { usage: respUsage } : {}),
      }))
      return
    }

    await new Promise(resolveTick => setTimeout(resolveTick, 10))
    response.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' })
    let seq = 1
    writeSse(response, { type: 'response.created', sequence_number: seq++, response: { id: 'response-stream-fixture', object: 'response', status: 'in_progress', output: [] } }, 'response.created')
    if (message.refusal) {
      writeSse(response, { type: 'response.refusal.delta', sequence_number: seq++, item_id: 'msg_ref', output_index: 0, content_index: 0, delta: message.refusal }, 'response.refusal.delta')
      response.end()
      return
    }
    if (message.tool_calls) {
      if (toolCount === 0) {
        writeSse(response, { type: 'response.output_text.delta', sequence_number: seq++, item_id: 'msg_draft', output_index: 0, content_index: 0, delta: '草稿：正在准备查找文件...', logprobs: [] }, 'response.output_text.delta')
      }
      const tc = message.tool_calls[0]
      const itemId = `fc_${toolCount}_0`
      const outIdx = toolCount === 0 ? 1 : 0
      writeSse(response, { type: 'response.output_item.added', sequence_number: seq++, output_index: outIdx, item: { id: itemId, type: 'function_call', call_id: tc.id, name: tc.function.name, arguments: '', status: 'in_progress' } }, 'response.output_item.added')
      const mid = Math.max(1, Math.floor(tc.function.arguments.length / 2))
      writeSse(response, { type: 'response.function_call_arguments.delta', sequence_number: seq++, item_id: itemId, output_index: outIdx, delta: tc.function.arguments.slice(0, mid) }, 'response.function_call_arguments.delta')
      writeSse(response, { type: 'response.function_call_arguments.delta', sequence_number: seq++, item_id: itemId, output_index: outIdx, delta: tc.function.arguments.slice(mid) }, 'response.function_call_arguments.delta')
      const doneItem = { id: itemId, type: 'function_call', call_id: tc.id, name: tc.function.name, arguments: tc.function.arguments, status: 'completed' }
      writeSse(response, { type: 'response.output_item.done', sequence_number: seq++, output_index: outIdx, item: doneItem }, 'response.output_item.done')
      writeSse(response, { type: 'response.completed', sequence_number: seq++, response: { id: 'response-stream-fixture', object: 'response', status: 'completed', output: [doneItem], ...(respUsage ? { usage: respUsage } : {}) } }, 'response.completed')
    } else {
      const fullText = message.content ?? ''
      const chunkSize = Math.max(1, Math.ceil(fullText.length / 3))
      for (let offset = 0; offset < fullText.length; offset += chunkSize) {
        writeSse(response, { type: 'response.output_text.delta', sequence_number: seq++, item_id: 'msg_final', output_index: 0, content_index: 0, delta: fullText.slice(offset, offset + chunkSize), logprobs: [] }, 'response.output_text.delta')
      }
      const doneMsg = { id: 'msg_final', type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: fullText, annotations: [] }] }
      writeSse(response, { type: 'response.output_item.done', sequence_number: seq++, output_index: 0, item: doneMsg }, 'response.output_item.done')
      writeSse(response, { type: 'response.completed', sequence_number: seq++, response: { id: 'response-stream-fixture', object: 'response', status: 'completed', output: [doneMsg], ...(respUsage ? { usage: respUsage } : {}) } }, 'response.completed')
    }
    response.end()
    return
  }

  const usage = includeUsage
    ? {
        prompt_tokens: promptTokens,
        completion_tokens: completionTokens,
        total_tokens: totalTokens,
      }
    : undefined

  if (isStream) {
    await new Promise(resolveTick => setTimeout(resolveTick, 10))
    response.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' })
    if (message.refusal) {
      writeSse(response, { id: 'chat-stream-ref', object: 'chat.completion.chunk', created: 0, model: 'local-fixture', choices: [{ index: 0, delta: { refusal: message.refusal }, finish_reason: null }] })
      writeSse(response, { id: 'chat-stream-ref', object: 'chat.completion.chunk', created: 0, model: 'local-fixture', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })
    } else if (message.tool_calls) {
      const tc = message.tool_calls[0]
      const mid = Math.max(1, Math.floor(tc.function.arguments.length / 2))
      writeSse(response, { id: 'chat-stream-tc', object: 'chat.completion.chunk', created: 0, model: 'local-fixture', choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: tc.id, type: 'function', function: { name: tc.function.name, arguments: tc.function.arguments.slice(0, mid) } }] }, finish_reason: null }] })
      writeSse(response, { id: 'chat-stream-tc', object: 'chat.completion.chunk', created: 0, model: 'local-fixture', choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: tc.function.arguments.slice(mid) } }] }, finish_reason: null }] })
      writeSse(response, { id: 'chat-stream-tc', object: 'chat.completion.chunk', created: 0, model: 'local-fixture', choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] })
    } else {
      const fullText = message.content ?? ''
      const chunkSize = Math.max(1, Math.ceil(fullText.length / 3))
      for (let offset = 0; offset < fullText.length; offset += chunkSize) {
        writeSse(response, { id: 'chat-stream-txt', object: 'chat.completion.chunk', created: 0, model: 'local-fixture', choices: [{ index: 0, delta: { content: fullText.slice(offset, offset + chunkSize) }, finish_reason: null }] })
      }
      writeSse(response, { id: 'chat-stream-txt', object: 'chat.completion.chunk', created: 0, model: 'local-fixture', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })
    }
    if (usage) {
      writeSse(response, { id: 'chat-stream-usage', object: 'chat.completion.chunk', created: 0, model: 'local-fixture', choices: [], usage })
    }
    writeSse(response, '[DONE]')
    response.end()
    return
  }

  response.writeHead(200, { 'Content-Type': 'application/json' })
  response.end(JSON.stringify({
    id: 'completion-fixture',
    object: 'chat.completion',
    created: 0,
    model: 'local-fixture',
    choices: [{ index: 0, message, finish_reason: message.tool_calls ? 'tool_calls' : 'stop' }],
    ...(usage ? { usage } : {}),
  }))
})
await new Promise(resolveListen => server.listen(0, '127.0.0.1', resolveListen))
const environment = { ...process.env, ASSISTANT_MODEL: 'local-fixture', ASSISTANT_BASE_URL: `http://127.0.0.1:${server.address().port}/v1`, ASSISTANT_API_KEY: 'local-test-only' }
delete environment.ELECTRON_RUN_AS_NODE
let application
let passed = 0
function pass(label) { passed++; console.log(`PASS: ${label}`) }

try {
  application = await electron.launch({ executablePath: require('electron'), args: [root], cwd: root, env: environment })
  let page = await application.firstWindow()
  await page.waitForSelector('#task-input')
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  const bridge = await page.evaluate(() => ({ methods: Object.keys(window.assistant).sort(), node: typeof window.require }))
  assert.deepEqual(bridge.methods, ['cancel', 'clearSession', 'getMcpState', 'getSessionState', 'inspectSystem', 'onEvent', 'run', 'runFiles', 'searchFiles', 'selectDirectory'])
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
  async function dialogs(approvals = [], selection = 'accept') {
    await application.evaluate(({ dialog }, options) => {
      globalThis.confirmations = []
      globalThis.dialogEntered = new Promise(resolveEntered => { globalThis.enterDialog = resolveEntered })
      dialog.showOpenDialog = async () => {
        if (options.selection === 'wait') {
          globalThis.enterDialog()
          return new Promise(resolveSelection => { globalThis.resolveSelection = resolveSelection })
        }
        return { canceled: options.selection === 'cancel', filePaths: [options.root] }
      }
      dialog.showMessageBox = async (_owner, message) => {
        globalThis.confirmations.push({ message: message.message, detail: message.detail, defaultId: message.defaultId, cancelId: message.cancelId })
        const response = options.approvals.shift()
        if (response === 'throw') throw new Error('synthetic dialog failure')
        if (response === 'wait') {
          globalThis.enterDialog()
          return new Promise(resolveApproval => { globalThis.resolveApproval = resolveApproval })
        }
        return { response: response ?? 0, checkboxChecked: false }
      }
    }, { root: searchRoot, approvals, selection })
  }
  async function select() {
    const selection = await page.evaluate(() => window.assistant.selectDirectory())
    assert.equal(selection.selected, true)
    assert.deepEqual(Object.keys(selection).sort(), ['expiresAt', 'selected'])
    assert.ok(selection.expiresAt > Date.now())
  }
  async function fileTask(taskId = 'file-test') {
    return page.evaluate(id => window.assistant.runFiles({ taskId: id, text: '查找 report 文件名' }), taskId)
  }
  async function localTask() {
    return page.evaluate(() => window.assistant.searchFiles({ taskId: 'local-file-test', query: 'report' }))
  }
  scenario = 'search'
  const localStart = requests.length
  assert.equal((await localTask()).state, 'failed')
  await dialogs()
  await select()
  for (const request of [{ taskId: 'bad', query: '../report' }, { taskId: 'bad', query: 'report', root: 'forbidden' }, { taskId: 'bad', query: 7 }]) {
    await assert.rejects(page.evaluate(value => window.assistant.searchFiles(value), request))
  }
  const localResult = await localTask()
  assert.equal(localResult.state, 'completed')
  assert.deepEqual(localResult.search.paths, ['notes/report-draft.txt', 'report.txt'])
  assert.equal(JSON.stringify(localResult).includes(searchRoot), false)
  assert.equal((await localTask()).state, 'failed')
  assert.equal(requests.length, localStart)
  await select()
  const expired = await application.evaluate(async ({ BrowserWindow }) => {
    const originalNow = Date.now
    Date.now = () => originalNow() + 300_001
    try { return await BrowserWindow.getAllWindows()[0].webContents.executeJavaScript("window.assistant.searchFiles({taskId:'expired',query:'report'})") }
    finally { Date.now = originalNow }
  })
  assert.equal(expired.state, 'failed')
  await page.reload()
  await dialogs()
  await page.locator('#file-query').fill('report')
  await page.locator('#file-mode').check()
  await page.locator('#task-input').fill('report')
  await application.evaluate(() => {
    globalThis.originalGrantNow = Date.now
    Date.now = () => globalThis.originalGrantNow() - 299_700
  })
  try {
    await page.locator('#select-directory').click()
    await page.waitForFunction(() => document.getElementById('scope-state').textContent.includes('已选择'))
  } finally {
    await application.evaluate(() => { Date.now = globalThis.originalGrantNow })
  }
  await page.waitForFunction(() => document.getElementById('scope-state').textContent.includes('已过期'))
  assert.equal(await page.locator('#search-local').isDisabled(), true)
  assert.equal(await page.locator('#send').isDisabled(), true)
  assert.equal((await localTask()).state, 'failed')
  assert.equal(requests.length, localStart)
  pass('local filename search: no model, no arbitrary path IPC, one-use and expired grants rejected')

  const rogueFiles = await application.evaluate(async ({ BrowserWindow }) => {
    const original = BrowserWindow.getAllWindows()[0]
    const rogue = new BrowserWindow({ show: false, webPreferences: { preload: original.webContents.getLastWebPreferences().preload, contextIsolation: true, sandbox: true, nodeIntegration: false } })
    try {
      await rogue.loadURL('assistant://app/index.html')
      const outcomes = []
      for (const script of ["window.assistant.selectDirectory()", "window.assistant.searchFiles({taskId:'rogue',query:'report'})", "window.assistant.runFiles({taskId:'rogue',text:'report'})"]) {
        try { await rogue.webContents.executeJavaScript(script); outcomes.push(false) } catch { outcomes.push(true) }
      }
      return outcomes
    } finally { rogue.destroy() }
  })
  assert.deepEqual(rogueFiles, [true, true, true])
  await dialogs([], 'wait')
  await page.evaluate(() => { window.pendingSelection = window.assistant.selectDirectory() })
  await application.evaluate(async () => { await globalThis.dialogEntered })
  await assert.rejects(page.evaluate(() => window.assistant.selectDirectory()))
  await assert.rejects(localTask())
  await application.evaluate(() => globalThis.resolveSelection({ canceled: true, filePaths: [] }))
  assert.deepEqual(await page.evaluate(() => window.pendingSelection), { selected: false })
  pass('file IPC rejects other windows; native directory selection cannot reenter')

  for (const [approvals, expectedCount, state] of [[[0], 0, 'cancelled'], [[1, 0], 1, 'cancelled'], [[1, 1], 2, 'completed'], [['throw'], 0, 'failed']]) {
    const before = requests.length
    await dialogs(approvals)
    await select()
    const result = await fileTask()
    assert.equal(result.state, state)
    assert.equal(requests.length - before, expectedCount)
    assert.equal((await localTask()).state, 'failed')
    if (expectedCount === 1) assert.equal(requests.at(-1).messages.some(message => message.role === 'tool'), false)
    const confirmations = await application.evaluate(() => globalThis.confirmations)
    for (const confirmation of confirmations) {
      assert.equal(confirmation.defaultId, 0)
      assert.equal(confirmation.cancelId, 0)
      assert.ok(confirmation.message.includes(new URL(environment.ASSISTANT_BASE_URL).host))
      assert.ok(confirmation.message.includes('本机服务'))
      assert.equal(confirmation.detail.includes(searchRoot), false)
      assert.equal(confirmation.detail.includes('synthetic-scope'), false)
    }
    if (state === 'completed') {
      const history = requests.at(-1).messages
      assert.equal(history.at(-1).tool_call_id, history.at(-2).tool_calls[0].id)
      assert.deepEqual(JSON.parse(history.at(-1).content), result.search)
      assert.ok(confirmations[1].detail.endsWith(JSON.stringify(result.search, null, 2)))
      assert.equal(JSON.stringify(requests.slice(before)).includes('synthetic-scope'), false)
      assert.equal(JSON.stringify(requests.slice(before)).includes(fixture), false)
    }
  }
  pass('two native approvals gate requests (0 / 1 / 2); declined and exceptional sends never report success')

  for (const approvals of [['wait'], [1, 'wait']]) {
    const before = requests.length
    await dialogs(approvals)
    await select()
    await page.evaluate(() => { window.pendingFile = window.assistant.runFiles({ taskId: 'cancel-files', text: 'report' }) })
    await application.evaluate(async () => { await globalThis.dialogEntered })
    await assert.rejects(localTask())
    await assert.rejects(page.evaluate(() => window.assistant.selectDirectory()))
    await page.evaluate(() => window.assistant.cancel('cancel-files'))
    assert.equal((await page.evaluate(() => window.pendingFile)).state, 'cancelled')
    await application.evaluate(() => globalThis.resolveApproval({ response: 1 }))
    assert.equal(requests.length - before, approvals.length - 1)
    assert.equal((await localTask()).state, 'failed')
  }
  await dialogs(['wait'])
  await select()
  const beforeTimeout = requests.length
  await application.evaluate(() => {
    globalThis.originalTimeout = AbortSignal.timeout
    AbortSignal.timeout = () => globalThis.originalTimeout(30)
  })
  const timedOut = await fileTask('timeout-files')
  assert.equal(timedOut.state, 'failed')
  assert.equal(timedOut.stopReason, 'timeout')
  assert.equal(timedOut.trace?.stopReason, 'timeout')
  assert.ok(timedOut.text.includes('超时'))
  await application.evaluate(() => { AbortSignal.timeout = globalThis.originalTimeout; globalThis.resolveApproval({ response: 1 }) })
  assert.equal(requests.length, beforeTimeout)
  assert.equal((await localTask()).state, 'failed')
  pass('cancel and timeout release captured grants; late approval cannot continue; tasks cannot reenter')

  for (const [mode, expectedStop] of [['refusal', 'model_refusal'], ['text', 'model_error']]) {
    scenario = mode
    await dialogs([1])
    await select()
    const failed = await fileTask(`fail-${mode}`)
    assert.equal(failed.state, 'failed')
    assert.equal(failed.stopReason, expectedStop)
    assert.equal(failed.trace?.stopReason, expectedStop)
    assert.equal((await localTask()).state, 'failed')
  }
  pass('model refusal and text without file evidence are explicit failures')
  scenario = 'search'
  await page.reload()
  await dialogs()
  await page.locator('#select-directory').click()
  await page.waitForFunction(() => document.getElementById('scope-state').textContent.includes('已选择'))
  await page.locator('#file-query').fill('report')
  const beforeLocalUi = requests.length
  await page.locator('#search-local').click()
  await page.waitForFunction(() => document.getElementById('state').textContent === '已完成')
  assert.equal(requests.length, beforeLocalUi)
  assert.equal(await page.locator('#file-results li').count(), 2)
  assert.ok((await page.locator('#scope-state').textContent()).includes('已结束'))
  await dialogs([1, 1])
  await page.locator('#select-directory').click()
  await page.waitForFunction(() => document.getElementById('scope-state').textContent.includes('已选择'))
  await page.locator('#file-mode').check()
  await page.locator('#task-input').fill('找一下 report 文件名，不读取正文')
  await page.locator('#send').click()
  await page.waitForFunction(() => document.getElementById('state').textContent === '已完成')
  assert.equal(await page.locator('#file-results li').count(), 2)
  assert.equal(await page.locator('#search-local').isDisabled(), true)
  assert.ok((await page.locator('.message.assistant').last().textContent()).includes('模拟模型'))
  await page.screenshot({ path: join(artifacts, 'file-search.png'), fullPage: true, animations: 'disabled' })
  pass('local and AI file controls render relative paths and end one-use authorization')

  scenario = 'excerpt'
  for (const [approvals, expectedCount, state] of [[[1, 1, 0], 2, 'cancelled'], [[1, 1, 1], 3, 'completed']]) {
    const before = requests.length
    await dialogs(approvals)
    await select()
    const result = await fileTask('excerpt-chain-test')
    assert.equal(result.state, state)
    assert.equal(requests.length - before, expectedCount)
    assert.equal((await localTask()).state, 'failed')
    const confirmations = await application.evaluate(() => globalThis.confirmations)
    assert.equal(confirmations.length, 3)
    const excerptConfirmation = confirmations[2]
    assert.equal(excerptConfirmation.defaultId, 0)
    assert.equal(excerptConfirmation.cancelId, 0)
    assert.ok(excerptConfirmation.message.includes(new URL(environment.ASSISTANT_BASE_URL).host))
    assert.ok(excerptConfirmation.message.includes('本机服务'))
    assert.ok(excerptConfirmation.detail.includes('"notes/report-draft.txt"'))
    assert.ok(excerptConfirmation.detail.includes('第 1-4 行'))
    assert.ok(excerptConfirmation.detail.includes('合成周报'))
    assert.equal(excerptConfirmation.detail.includes(searchRoot), false)
    assert.equal(excerptConfirmation.detail.includes('synthetic-scope'), false)
    if (state === 'cancelled') {
      assert.equal(result.stopReason, 'approval_declined')
      assert.equal(result.trace?.stopReason, 'approval_declined')
      assert.equal(requests.slice(before).flatMap(item => item.messages).some(message => message.role === 'tool' && message.tool_call_id === 'call-excerpt-read'), false)
    } else {
      assert.equal(result.stopReason, 'completed')
      assert.equal(result.trace?.stopReason, 'completed')
      assert.equal(result.trace?.rounds, 3)
      assert.equal(result.trace?.toolAttempts, 2)
      assert.equal(result.trace?.toolSuccesses, 2)
      assert.deepEqual(result.trace?.usage, { status: 'available', promptTokens: 555, completionTokens: 102, totalTokens: 657 })
      assert.ok(result.excerpt)
      assert.equal(result.excerpt.path, 'notes/report-draft.txt')
      assert.equal(result.excerpt.startLine, 1)
      assert.equal(result.excerpt.endLine, 4)
      const finalMessages = requests.at(-1).messages
      assert.equal(finalMessages.at(-1).tool_call_id, 'call-excerpt-read')
      assert.deepEqual(JSON.parse(finalMessages.at(-1).content), result.excerpt)
      assert.equal(JSON.stringify(requests.slice(before)).includes(searchRoot), false)
      assert.equal(JSON.stringify(requests.slice(before)).includes(fixture), false)
      assert.equal(JSON.stringify(requests.slice(before)).includes('synthetic-scope'), false)
    }
    const serializedTrace = JSON.stringify(result.trace)
    for (const forbidden of [searchRoot, fixture, 'synthetic-scope', 'notes/report-draft.txt', 'report-draft.txt', '合成周报', 'local-test-only']) {
      assert.equal(serializedTrace.includes(forbidden), false, `TaskResult.trace leaked: ${forbidden}`)
    }
  }
  pass('multi-step search -> excerpt chain enforces 3 native approvals and blocks declined excerpt return')

  scenario = 'long-excerpt'
  await dialogs([1, 1, 1])
  await select()
  const longResult = await fileTask('long-excerpt-preview')
  assert.equal(longResult.state, 'completed')
  assert.ok(longResult.excerpt)
  const longConfirmations = await application.evaluate(() => globalThis.confirmations)
  assert.equal(longConfirmations.length, 3)
  const longDetail = longConfirmations[2].detail
  const previewLine = longDetail.split('\n').at(-1)
  assert.ok(previewLine.includes('…（预览已按 3200 字符截断'))
  assert.ok(longDetail.includes(`正文字节：${longResult.excerpt.byteLength} 字节`))
  const jsonPrefix = previewLine.split('…')[0]
  assert.ok(jsonPrefix.length <= 3200)
  assert.ok(longResult.excerpt.content.startsWith(JSON.parse(jsonPrefix)))
  pass('long excerpt confirmation truncates preview on valid JSON boundary')
  scenario = 'excerpt'

  await page.reload()
  await dialogs([1, 1, 1])
  await page.locator('#select-directory').click()
  await page.waitForFunction(() => document.getElementById('scope-state').textContent.includes('已选择'))
  await page.locator('#file-mode').check()
  await page.locator('#task-input').fill('查找 report 草稿并读取第 1 到 4 行正文摘录')
  await page.locator('#send').click()
  await page.waitForFunction(() => document.getElementById('state').textContent === '已完成')
  assert.equal(await page.locator('#file-results li').count(), 2)
  assert.ok((await page.locator('#file-excerpt-meta').textContent()).includes('"notes/report-draft.txt"'))
  assert.ok((await page.locator('#file-excerpt-meta').textContent()).includes('1-4'))
  assert.equal(await page.locator('#file-excerpt-content').isVisible(), true)
  assert.ok((await page.locator('#file-excerpt-content').textContent()).includes('合成周报'))
  assert.ok((await page.locator('#file-excerpt-content').textContent()).includes('<img src=x onerror=alert(1)>'))
  assert.equal(await page.locator('#file-excerpt-content img').count(), 0)
  assert.equal((await page.locator('#events li').last().textContent()).includes('未采集状态'), false)
  await page.screenshot({ path: join(artifacts, 'file-excerpt.png'), fullPage: true, animations: 'disabled' })
  assert.equal(await page.locator('#trace-status').textContent(), '已完成')
  assert.equal(await page.locator('#trace-status').getAttribute('data-stop-reason'), 'completed')
  const durationText = await page.locator('#trace-duration').textContent()
  assert.ok(durationText.includes('模型') && durationText.includes('工具') && durationText.includes('审批') && durationText.includes('自纠'))
  assert.ok((await page.locator('#trace-counts').textContent()).includes('模型 3 轮 · 工具尝试 2 / 成功 2 / 自纠 0 次'))
  const usageText = await page.locator('#trace-usage').textContent()
  assert.ok(usageText.includes('输入 555 / 输出 102 / 合计 657'))
  assert.ok(usageText.includes('Token 不等于精确费用'))
  assert.equal(await page.locator('#trace-spans li').count(), 9)
  const spansText = await page.locator('#trace-spans').textContent()
  for (const forbidden of ['report-draft.txt', '合成周报', 'synthetic-scope', searchRoot]) {
    assert.equal(spansText.includes(forbidden), false, `Trace spans UI leaked: ${forbidden}`)
  }
  await page.locator('#timeline-heading').scrollIntoViewIfNeeded()
  await page.screenshot({ path: join(artifacts, 'trace-eval.png'), fullPage: true, animations: 'disabled' })

  await dialogs(['wait'])
  await page.locator('#select-directory').click()
  await page.waitForFunction(() => document.getElementById('scope-state').textContent.includes('已选择'))
  await page.locator('#file-mode').check()
  await page.locator('#task-input').fill('测试进行中与拒绝观测状态')
  await page.locator('#send').click()
  await application.evaluate(async () => { await globalThis.dialogEntered })
  assert.equal(await page.locator('#trace-status').textContent(), '运行中')
  assert.equal(await page.locator('#trace-spans li').count(), 0)
  await application.evaluate(() => globalThis.resolveApproval({ response: 0 }))
  await page.waitForFunction(() => document.getElementById('state').textContent === '已取消')
  assert.equal(await page.locator('#trace-status').textContent(), '已拒绝发送')
  assert.equal(await page.locator('#trace-status').getAttribute('data-stop-reason'), 'approval_declined')

  includeUsage = false
  scenario = 'status'
  await page.locator('#file-mode').uncheck()
  await page.locator('#task-input').fill('测试无 usage 返回场景')
  await page.locator('#send').click()
  await page.waitForFunction(() => document.getElementById('state').textContent === '已完成')
  assert.equal(await page.locator('#trace-status').textContent(), '已完成')
  assert.equal(await page.locator('#trace-usage').textContent(), '模型未返回 Token 用量')
  includeUsage = true

  await page.locator('#inspect').click()
  await page.waitForFunction(() => document.getElementById('state').textContent === '已完成')
  assert.equal(await page.locator('#file-results li').count(), 0)
  assert.equal(await page.locator('#file-result-state').textContent(), '暂无文件查找结果')
  assert.equal(await page.locator('#file-excerpt-content').isVisible(), false)
  assert.equal(await page.locator('#file-excerpt-meta').textContent(), '暂无正文摘录')
  assert.equal(await page.locator('#trace-usage').textContent(), '模型未返回 Token 用量')
  pass('excerpt panel renders markup as plain text, captures synthetic screenshot, and clears on new task')
  pass('trace observability panel renders stopReason, phased durations, available/unavailable token usage, and zero-leak spans')

  // Chapter 5: session IPC boundary, multi-turn confirmation/decline/accept, privacy isolation and clearSession
  const rogueSession = await application.evaluate(async ({ BrowserWindow }) => {
    const original = BrowserWindow.getAllWindows()[0]
    const rogue = new BrowserWindow({ show: false, webPreferences: { preload: original.webContents.getLastWebPreferences().preload, contextIsolation: true, sandbox: true, nodeIntegration: false } })
    try {
      await rogue.loadURL('assistant://app/index.html')
      const outcomes = []
      for (const script of ['window.assistant.getSessionState()', 'window.assistant.clearSession()']) {
        try { await rogue.webContents.executeJavaScript(script); outcomes.push(false) } catch { outcomes.push(true) }
      }
      return outcomes
    } finally { rogue.destroy() }
  })
  assert.deepEqual(rogueSession, [true, true])
  await assert.rejects(page.evaluate(() => window.assistant.run({ taskId: 'bad-session-field', text: 'hi', useSession: 'yes' })))
  await assert.rejects(page.evaluate(() => window.assistant.run({ taskId: 'bad-history-field', text: 'hi', messages: [] })))
  await dialogs([], 'wait')
  await page.evaluate(() => { window.pendingSessionSelect = window.assistant.selectDirectory() })
  await application.evaluate(async () => { await globalThis.dialogEntered })
  await assert.rejects(page.evaluate(() => window.assistant.clearSession()))
  await application.evaluate(() => globalThis.resolveSelection({ canceled: true, filePaths: [] }))
  await page.evaluate(() => window.pendingSessionSelect)
  pass('session IPC rejects other windows, invalid history payloads, and clearSession during active selection/task')

  await page.reload()
  await page.waitForFunction(() => document.getElementById('session-state').textContent.includes('当前会话：0 轮'))
  scenario = 'status'
  await page.locator('#session-mode').check()
  await page.locator('#task-input').fill('看看当前电脑状态')
  await page.locator('#send').click()
  await page.waitForFunction(() => document.getElementById('state').textContent === '已完成')
  assert.ok((await page.locator('#session-state').textContent()).includes('当前会话：1 轮'))

  // Round 2 follow-up: first decline native confirmation -> 0 model requests, approval_declined, stays at 1 turn
  scenario = 'session-followup'
  await dialogs([0])
  const beforeSessionDecline = requests.length
  await page.locator('#task-input').fill('刚才记录的总内存是多少？')
  await page.locator('#send').click()
  await page.waitForFunction(() => document.getElementById('state').textContent === '已取消')
  assert.equal(requests.length, beforeSessionDecline)
  assert.equal(await page.locator('#trace-status').textContent(), '已拒绝发送')
  assert.equal(await page.locator('#trace-status').getAttribute('data-stop-reason'), 'approval_declined')
  assert.ok((await page.locator('#session-state').textContent()).includes('当前会话：1 轮'))
  const sessionDeclineConfirms = await application.evaluate(() => globalThis.confirmations)
  assert.equal(sessionDeclineConfirms.length, 1)
  assert.equal(sessionDeclineConfirms[0].defaultId, 0)
  assert.equal(sessionDeclineConfirms[0].cancelId, 0)
  assert.ok(sessionDeclineConfirms[0].message.includes(new URL(environment.ASSISTANT_BASE_URL).host))
  assert.ok(sessionDeclineConfirms[0].message.includes('本机服务'))
  assert.ok(sessionDeclineConfirms[0].detail.includes('1 轮历史'))
  assert.ok(sessionDeclineConfirms[0].detail.includes('绝不含旧文件名、旧文件正文或旧目录授权'))

  // Round 2 follow-up: accept confirmation -> sends timestamped historical status context, updates to 2 turns
  await dialogs([1])
  const beforeSessionAccept = requests.length
  await page.locator('#send').click()
  await page.waitForFunction(() => document.getElementById('state').textContent === '已完成')
  assert.equal(requests.length, beforeSessionAccept + 1)
  const followupPayload = JSON.stringify(requests.at(-1).messages)
  assert.ok(followupPayload.includes('[历史采样 @'))
  assert.ok(followupPayload.includes('可能已过期；询问当前状态必须重新调用 get_system_status'))
  assert.ok((await page.locator('#session-state').textContent()).includes('当前会话：2 轮'))
  assert.ok((await page.locator('#trace-counts').textContent()).includes('上下文 1 轮'))
  await page.locator('#timeline-heading').scrollIntoViewIfNeeded()
  await page.screenshot({ path: join(artifacts, 'context-memory.png'), fullPage: true, animations: 'disabled' })
  pass('multi-turn session gates history send with native approval, preserves state on decline, and injects timestamped history on accept')

  // Privacy isolation: first decline initial approval on file task with history -> 0 model requests, approval_declined, grant released, session stays at 2 turns
  scenario = 'excerpt'
  await dialogs([0])
  await select()
  const beforeFileSessionDecline = requests.length
  const declinedFileSession = await page.evaluate(() => window.assistant.runFiles({ taskId: 'decline-file-session', text: '查找 report-draft.txt', useSession: true }))
  assert.equal(declinedFileSession.state, 'cancelled')
  assert.equal(declinedFileSession.stopReason, 'approval_declined')
  assert.equal(requests.length, beforeFileSessionDecline)
  assert.equal((await localTask()).state, 'failed')
  assert.equal((await page.evaluate(() => window.assistant.getSessionState())).turnCount, 2)
  const declinedFileConfirms = await application.evaluate(() => globalThis.confirmations)
  assert.equal(declinedFileConfirms.length, 1)
  assert.ok(declinedFileConfirms[0].message.includes(new URL(environment.ASSISTANT_BASE_URL).host))
  assert.ok(declinedFileConfirms[0].detail.includes('2 轮历史'))
  assert.ok(declinedFileConfirms[0].detail.includes('绝不含旧文件名、旧文件正文或旧目录授权'))

  // Privacy isolation: AI file task with report-draft.txt -> next normal chat turn carries redacted marker and 0 leaks
  await dialogs([1, 1, 1])
  await page.locator('#select-directory').click()
  await page.waitForFunction(() => document.getElementById('scope-state').textContent.includes('已选择'))
  await page.locator('#file-mode').check()
  await page.locator('#task-input').fill('查找并读取 report-draft.txt 第 1 到 4 行')
  await page.locator('#send').click()
  await page.waitForFunction(() => document.getElementById('state').textContent === '已完成')
  const fileSessionConfirms = await application.evaluate(() => globalThis.confirmations)
  assert.ok(fileSessionConfirms[0].detail.includes('2 轮历史'))
  assert.ok(fileSessionConfirms[0].detail.includes('绝不含旧文件名、旧文件正文或旧目录授权'))
  assert.ok((await page.locator('#session-state').textContent()).includes('当前会话：3 轮'))

  scenario = 'text'
  await dialogs([1])
  await page.locator('#file-mode').uncheck()
  const beforeIsolatedChat = requests.length
  await page.locator('#task-input').fill('概括一下前几轮任务记录')
  await page.locator('#send').click()
  await page.waitForFunction(() => document.getElementById('state').textContent === '已完成')
  assert.equal(requests.length, beforeIsolatedChat + 1)
  const isolatedPayload = JSON.stringify(requests.at(-1))
  assert.ok(isolatedPayload.includes('[本轮文件任务的文件名与正文未保留在跨轮历史中]'))
  for (const forbidden of ['report-draft.txt', '合成周报', 'synthetic-scope', searchRoot, fixture]) {
    assert.equal(isolatedPayload.includes(forbidden), false, `Cross-turn chat payload leaked file task data: ${forbidden}`)
  }
  pass('cross-turn session isolates file task filenames, contents, and directory root from subsequent chat turns')

  // Clear session button resets UI + main-process memory; next turn sends no old history and needs no history confirmation
  await page.locator('#clear-session').click()
  await page.waitForFunction(() => document.getElementById('session-state').textContent.includes('当前会话：0 轮 · 约 0 字符'))
  assert.equal(await page.locator('.message').count(), 0)
  assert.equal(await page.locator('#file-results li').count(), 0)
  assert.equal(await page.locator('#file-excerpt-content').isVisible(), false)
  assert.equal(await page.locator('#trace-spans li').count(), 0)
  await dialogs([])
  const beforePostClear = requests.length
  await page.locator('#task-input').fill('清空后的首轮对话')
  await page.locator('#send').click()
  await page.waitForFunction(() => document.getElementById('state').textContent === '已完成')
  assert.equal(requests.length, beforePostClear + 1)
  assert.equal((await application.evaluate(() => globalThis.confirmations)).length, 0)
  assert.deepEqual(requests.at(-1).messages.map(m => m.role), ['system', 'user'])
  await page.locator('#clear-session').click()
  await page.waitForFunction(() => document.getElementById('session-state').textContent.includes('当前会话：0 轮'))
  pass('clear-session resets in-memory session and UI, and subsequent turn sends no prior history')

  // Chapter 6: Responses API + safe SSE streaming multi-step chain, single converged bubble, protocol & firstChunkMs trace UI, and screenshot
  await application.evaluate(() => {
    process.env.ASSISTANT_MODEL = 'local-fixture'
    process.env.ASSISTANT_API_MODE = 'responses'
    process.env.ASSISTANT_STREAM = 'true'
  })
  scenario = 'excerpt'
  await page.reload()
  await page.waitForSelector('#task-input')
  await dialogs([1, 1, 1])
  const beforeResponsesStream = requests.length
  await page.locator('#select-directory').click()
  await page.waitForFunction(() => document.getElementById('scope-state').textContent.includes('已选择'))
  await page.locator('#file-mode').check()
  await page.locator('#task-input').fill('查找 report-draft 草稿并读取第 1 到 4 行正文摘录')
  await page.locator('#send').click()
  await page.waitForFunction(() => document.getElementById('state').textContent === '已完成')
  assert.equal(requests.length - beforeResponsesStream, 3)
  assert.equal(requestUrls.slice(beforeResponsesStream).every(url => url.endsWith('/responses')), true)
  assert.equal(requests.slice(beforeResponsesStream).every(req => req.stream === true), true)
  const respStreamConfirmations = await application.evaluate(() => globalThis.confirmations)
  assert.equal(respStreamConfirmations.length, 3)
  for (const confirmation of respStreamConfirmations) {
    assert.equal(confirmation.defaultId, 0)
    assert.equal(confirmation.cancelId, 0)
    assert.ok(confirmation.message.includes(new URL(environment.ASSISTANT_BASE_URL).host))
    assert.ok(confirmation.message.includes('本机服务'))
    assert.ok(confirmation.message.includes('responses'))
    assert.ok(confirmation.message.includes('流式'))
    assert.equal(confirmation.detail.includes(searchRoot), false)
    assert.equal(confirmation.detail.includes('synthetic-scope'), false)
  }
  assert.equal(await page.locator('.message.assistant').count(), 1)
  assert.equal(await page.locator('.message.streaming').count(), 0)
  assert.equal(await page.locator('.message.assistant img').count(), 0)
  const streamedAnswerText = await page.locator('.message.assistant').first().textContent()
  assert.ok(streamedAnswerText.includes('Responses 流式'))
  assert.ok(streamedAnswerText.includes('<img src=x onerror=alert(1)>'))
  assert.equal(streamedAnswerText.includes('草稿：正在准备查找文件'), false)
  assert.equal(await page.locator('#events li[data-stage="delta"]').count(), 0)
  assert.equal(await page.locator('#trace-protocol-row').isVisible(), true)
  assert.equal(await page.locator('#trace-protocol').textContent(), '协议：responses · 流式')
  const modelSpanItems = await page.locator('#trace-spans li[data-kind="model"]').allTextContents()
  assert.equal(modelSpanItems.length, 3)
  for (const itemText of modelSpanItems) {
    assert.match(itemText, /首块 \d+ ms/)
  }
  const respSpansText = await page.locator('#trace-spans').textContent()
  for (const forbidden of ['report-draft.txt', '合成周报', 'synthetic-scope', searchRoot, 'local-test-only']) {
    assert.equal(respSpansText.includes(forbidden), false, `Responses streaming trace UI leaked: ${forbidden}`)
  }
  await page.locator('#timeline-heading').scrollIntoViewIfNeeded()
  await page.screenshot({ path: join(artifacts, 'protocol-streaming.png'), fullPage: true, animations: 'disabled' })
  pass('responses + streaming completes multi-step file excerpt with 3 approvals, single plain-text bubble, protocol/firstChunkMs trace UI, and 0 leaks')

  // Chapter 6: truncated stream fails explicitly without leaving a half-finished completed bubble; invalid config fast-fails
  scenario = 'stream-truncated'
  const assistantCountBeforeTrunc = await page.locator('.message.assistant').count()
  await page.locator('#file-mode').uncheck()
  await page.locator('#task-input').fill('测试流式半途断流')
  await page.locator('#send').click()
  await page.waitForFunction(() => document.getElementById('state').textContent === '未完成')
  assert.equal(await page.locator('.message.assistant').count(), assistantCountBeforeTrunc)
  assert.equal(await page.locator('.message.streaming').count(), 0)
  assert.equal(await page.locator('#trace-status').textContent(), '模型响应异常')
  assert.equal(await page.locator('#trace-status').getAttribute('data-stop-reason'), 'model_error')
  assert.ok((await page.locator('.message.error').last().textContent()).includes('中断'))
  const beforeInvalidConfig = requests.length
  await application.evaluate(() => { process.env.ASSISTANT_API_MODE = 'unsupported-mode' })
  const invalidModeResult = await page.evaluate(() => window.assistant.run({ taskId: 'bad-api-mode', text: '测试非法协议' }))
  assert.equal(invalidModeResult.state, 'failed')
  assert.equal(invalidModeResult.stopReason, 'config_error')
  await application.evaluate(() => {
    process.env.ASSISTANT_API_MODE = 'responses'
    process.env.ASSISTANT_STREAM = 'maybe'
  })
  const invalidStreamResult = await page.evaluate(() => window.assistant.run({ taskId: 'bad-stream-flag', text: '测试非法流式开关' }))
  assert.equal(invalidStreamResult.state, 'failed')
  assert.equal(invalidStreamResult.stopReason, 'config_error')
  assert.equal(requests.length, beforeInvalidConfig)
  await application.evaluate(() => {
    delete process.env.ASSISTANT_API_MODE
    delete process.env.ASSISTANT_STREAM
  })
  pass('truncated SSE stream fails explicitly with no partial completed bubble, and invalid protocol/stream env config fast-fails')

  // Chapter 7: MCP disabled-by-default boundary, rogue window rejection, invalid env config, 3 native approvals (decline call/output & accept all), UI panel, zero-leak trace, session redaction, and mcp-ops.png
  await application.evaluate(() => { delete process.env.ASSISTANT_MCP_DEMO })
  await page.reload()
  await page.waitForSelector('#mcp-mode')
  assert.deepEqual(await page.evaluate(() => window.assistant.getMcpState()), { enabled: false })
  assert.equal(await page.locator('#mcp-mode').isDisabled(), true)
  assert.ok((await page.locator('#mcp-mode-hint').textContent()).includes('需配置 ASSISTANT_MCP_DEMO=true'))
  const beforeMcpDisabled = requests.length
  const disabledMcpResult = await page.evaluate(() => window.assistant.run({ taskId: 'mcp-disabled-test', text: '查询运行环境', useMcp: true }))
  assert.equal(disabledMcpResult.state, 'failed')
  assert.equal(disabledMcpResult.stopReason, 'config_error')
  await application.evaluate(() => { process.env.ASSISTANT_MCP_DEMO = 'maybe' })
  const badMcpEnvResult = await page.evaluate(() => window.assistant.run({ taskId: 'mcp-bad-env', text: '查询运行环境', useMcp: true }))
  assert.equal(badMcpEnvResult.state, 'failed')
  assert.equal(badMcpEnvResult.stopReason, 'config_error')
  assert.equal(requests.length, beforeMcpDisabled)
  await assert.rejects(page.evaluate(() => window.assistant.run({ taskId: 'mcp-bad-flag', text: '查询', useMcp: 'yes' })))

  await application.evaluate(() => { process.env.ASSISTANT_MCP_DEMO = 'true' })
  assert.deepEqual(await page.evaluate(() => window.assistant.getMcpState()), { enabled: true, serverId: 'demo' })
  const rogueMcpRejected = await application.evaluate(async ({ BrowserWindow }) => {
    const original = BrowserWindow.getAllWindows()[0]
    const rogue = new BrowserWindow({ show: false, webPreferences: { preload: original.webContents.getLastWebPreferences().preload, contextIsolation: true, sandbox: true, nodeIntegration: false } })
    try {
      await rogue.loadURL('assistant://app/index.html')
      try { await rogue.webContents.executeJavaScript('window.assistant.getMcpState()'); return false } catch { return true }
    } finally { rogue.destroy() }
  })
  assert.equal(rogueMcpRejected, true)
  pass('MCP is disabled by default, rejects invalid env/IPC flags and rogue windows, and reports enabled state when ASSISTANT_MCP_DEMO=true')

  scenario = 'mcp'
  // Pre-call decline -> 1 model request, 0 tool executions, approval_declined
  await dialogs([1, 0])
  const beforeMcpCallDecline = requests.length
  const callDeclinedMcp = await page.evaluate(() => window.assistant.run({ taskId: 'mcp-decline-call', text: '测试拒绝调用外部 MCP 工具', useMcp: true }))
  assert.equal(callDeclinedMcp.state, 'cancelled')
  assert.equal(callDeclinedMcp.stopReason, 'approval_declined')
  assert.equal(callDeclinedMcp.mcp, undefined)
  assert.equal(requests.length - beforeMcpCallDecline, 1)
  assert.equal(callDeclinedMcp.trace?.spans.some(span => span.name === 'approval.mcp_call' && span.outcome === 'declined'), true)
  assert.equal(callDeclinedMcp.trace?.spans.some(span => span.kind === 'tool'), false)

  // Pre-output decline -> 1 model request (no round 2), approval_declined, no tool message sent to model
  await dialogs([1, 1, 0])
  const beforeMcpOutputDecline = requests.length
  const outputDeclinedMcp = await page.evaluate(() => window.assistant.run({ taskId: 'mcp-decline-output', text: '测试拒绝回传外部 MCP 输出', useMcp: true }))
  assert.equal(outputDeclinedMcp.state, 'cancelled')
  assert.equal(outputDeclinedMcp.stopReason, 'approval_declined')
  assert.equal(outputDeclinedMcp.mcp, undefined)
  assert.equal(requests.length - beforeMcpOutputDecline, 1)
  assert.equal(outputDeclinedMcp.trace?.spans.some(span => span.name === 'approval.mcp_output' && span.outcome === 'declined'), true)
  pass('MCP native approvals block tool execution on call decline and block round-2 send on output decline')

  // Full UI end-to-end MCP demo server round trip + session redaction + screenshot
  await page.reload()
  await page.waitForFunction(() => document.getElementById('mcp-mode') && !document.getElementById('mcp-mode').disabled)
  assert.ok((await page.locator('#mcp-mode-hint').textContent()).includes('demo'))
  await dialogs([1, 1, 1])
  const beforeMcpFull = requests.length
  await page.locator('#session-mode').check()
  await page.locator('#mcp-mode').check()
  await page.locator('#task-input').fill('调用内置只读演示 MCP 服务查看运行环境摘要')
  await page.locator('#send').click()
  await page.waitForFunction(() => document.getElementById('state').textContent === '已完成')
  assert.equal(requests.length - beforeMcpFull, 2)
  const firstMcpReq = requests[beforeMcpFull]
  const secondMcpReq = requests[beforeMcpFull + 1]
  assert.equal(firstMcpReq.tools.some(t => t.function?.name === 'mcp__demo__runtime_info'), true)
  const mcpToolMessage = secondMcpReq.messages.at(-1)
  assert.equal(mcpToolMessage.role, 'tool')
  assert.equal(mcpToolMessage.tool_call_id, 'call-mcp-demo')
  const toolEnvelope = JSON.parse(mcpToolMessage.content)
  assert.equal(toolEnvelope.serverId, 'demo')
  assert.equal(toolEnvelope.toolName, 'runtime_info')
  assert.equal(toolEnvelope.namespacedName, 'mcp__demo__runtime_info')
  assert.equal(toolEnvelope.isError, false)
  assert.equal(toolEnvelope.truncated, false)
  const demoRuntimePayload = JSON.parse(toolEnvelope.text)
  assert.equal(demoRuntimePayload.server, 'demo-readonly')
  assert.equal(demoRuntimePayload.protocolVersion, '2025-03-26')
  assert.equal(demoRuntimePayload.readOnlyDemo, true)

  const mcpConfirmations = await application.evaluate(() => globalThis.confirmations)
  assert.equal(mcpConfirmations.length, 3)
  for (const confirmation of mcpConfirmations) {
    assert.equal(confirmation.defaultId, 0)
    assert.equal(confirmation.cancelId, 0)
  }
  assert.ok(mcpConfirmations[0].message.includes(new URL(environment.ASSISTANT_BASE_URL).host))
  assert.ok(mcpConfirmations[0].detail.includes('mcp__demo__runtime_info'))
  assert.ok(mcpConfirmations[1].detail.includes('demo') && mcpConfirmations[1].detail.includes('runtime_info'))
  assert.ok(mcpConfirmations[2].detail.includes('返回字节') && mcpConfirmations[2].detail.includes('截断状态：否'))

  assert.ok((await page.locator('#mcp-result-meta').textContent()).includes('demo/runtime_info（mcp__demo__runtime_info）'))
  assert.equal(await page.locator('#mcp-result-content').isVisible(), true)
  assert.ok((await page.locator('#mcp-result-content').textContent()).includes('demo-readonly'))
  assert.equal(await page.locator('#mcp-result-content *').count(), 0)
  const mcpTraceSpansText = await page.locator('#trace-spans').textContent()
  assert.ok(mcpTraceSpansText.includes('tool.mcp_tool'))
  assert.ok(mcpTraceSpansText.includes('approval.mcp_call'))
  assert.ok(mcpTraceSpansText.includes('approval.mcp_output'))
  assert.ok(mcpTraceSpansText.includes('服务 demo'))
  for (const forbidden of ['demo-readonly', 'tzOffsetMinutes', 'local-test-only']) {
    assert.equal(mcpTraceSpansText.includes(forbidden), false, `MCP trace UI leaked: ${forbidden}`)
  }
  await page.locator('#mcp-heading').scrollIntoViewIfNeeded()
  await page.screenshot({ path: join(artifacts, 'mcp-ops.png'), fullPage: true, animations: 'disabled' })

  // Cross-turn session redaction for MCP turn
  scenario = 'text'
  await dialogs([1])
  await page.locator('#mcp-mode').uncheck()
  const beforeMcpFollowup = requests.length
  await page.locator('#task-input').fill('上一轮外部 MCP 工具返回了什么？')
  await page.locator('#send').click()
  await page.waitForFunction(() => document.getElementById('state').textContent === '已完成')
  assert.equal(requests.length, beforeMcpFollowup + 1)
  const mcpFollowupPayload = JSON.stringify(requests.at(-1))
  assert.ok(mcpFollowupPayload.includes('[本轮外部 MCP 工具的参数与输出未保留在跨轮历史中]'))
  assert.equal(mcpFollowupPayload.includes('demo-readonly'), false)
  assert.equal(mcpFollowupPayload.includes('tzOffsetMinutes'), false)

  // New task automatically clears MCP panel
  await page.locator('#inspect').click()
  await page.waitForFunction(() => document.getElementById('state').textContent === '已完成')
  assert.equal(await page.locator('#mcp-result-content').isVisible(), false)
  assert.equal(await page.locator('#mcp-result-meta').textContent(), '暂无外部 MCP 工具结果')
  await page.locator('#clear-session').click()
  await page.waitForFunction(() => document.getElementById('session-state').textContent.includes('当前会话：0 轮'))
  await application.evaluate(() => { delete process.env.ASSISTANT_MCP_DEMO })
  pass('real Electron MCP demo server executes via 3 native approvals, renders plain-text panel, redacts trace and cross-turn session, clears on new task, and captures mcp-ops.png')

  // Chapter 8: On-demand content search -> allowedPaths -> read_file_excerpt grounded chain, decline gate, UI rendering, zero-leak trace, clear on new task, and retrieval-packaging.png
  scenario = 'content-search'
  await dialogs([1, 0])
  await select()
  const beforeCsDecline = requests.length
  const declinedCs = await page.evaluate(() => window.assistant.runFiles({ taskId: 'cs-decline-test', text: '检索 request_timeout_ms 配置' }))
  assert.equal(declinedCs.state, 'cancelled')
  assert.equal(declinedCs.stopReason, 'approval_declined')
  assert.equal(declinedCs.contentSearch, undefined)
  assert.equal(requests.length - beforeCsDecline, 1)
  assert.equal(requests.slice(beforeCsDecline).flatMap(item => item.messages).some(message => message.role === 'tool'), false)
  assert.equal(declinedCs.trace?.spans.some(span => span.name === 'approval.content_search_output' && span.outcome === 'declined'), true)
  assert.equal((await localTask()).state, 'failed')
  pass('content search output decline stops after 1 model request with no tool message and releases directory grant')

  await page.reload()
  await page.waitForSelector('#task-input')
  await dialogs([1, 1, 1])
  const beforeCsFull = requests.length
  await page.locator('#select-directory').click()
  await page.waitForFunction(() => document.getElementById('scope-state').textContent.includes('已选择'))
  await page.locator('#file-mode').check()
  await page.locator('#task-input').fill('不记得文件名，请检索 request_timeout_ms 配置并精读所在行')
  await page.locator('#send').click()
  await page.waitForFunction(() => document.getElementById('state').textContent === '已完成')
  assert.equal(requests.length - beforeCsFull, 3)
  const csConfirmations = await application.evaluate(() => globalThis.confirmations)
  assert.equal(csConfirmations.length, 3)
  for (const confirmation of csConfirmations) {
    assert.equal(confirmation.defaultId, 0)
    assert.equal(confirmation.cancelId, 0)
    assert.ok(confirmation.message.includes(new URL(environment.ASSISTANT_BASE_URL).host))
    assert.equal(confirmation.detail.includes(searchRoot), false)
    assert.equal(confirmation.detail.includes('synthetic-scope'), false)
  }
  assert.ok(csConfirmations[1].message.includes('回传正文检索片段'))
  assert.ok(csConfirmations[1].detail.includes('命中数：1 条'))
  assert.ok(csConfirmations[1].detail.includes('config/service.ini'))
  assert.ok(csConfirmations[2].detail.includes('"config/service.ini"'))
  assert.ok(csConfirmations[2].detail.includes('第 1-5 行'))

  const csStateText = await page.locator('#content-search-state').textContent()
  assert.ok(csStateText.includes('正文检索：1 条命中'))
  assert.ok(csStateText.includes('扫描'))
  assert.ok(csStateText.includes('跳过 1 个'))
  assert.equal(await page.locator('#content-search-results li').count(), 1)
  const csItemText = await page.locator('#content-search-results li').first().textContent()
  assert.ok(csItemText.includes('"config/service.ini":2'))
  assert.ok(csItemText.includes('request_timeout_ms=4500'))
  assert.equal(await page.locator('#content-search-results script').count(), 0)
  assert.ok((await page.locator('#file-excerpt-meta').textContent()).includes('"config/service.ini"'))
  assert.equal(await page.locator('#file-excerpt-content').isVisible(), true)
  assert.ok((await page.locator('#file-excerpt-content').textContent()).includes('request_timeout_ms=4500'))
  assert.ok((await page.locator('#file-excerpt-content').textContent()).includes('<script>alert(1)</script>'))
  assert.equal(await page.locator('#file-excerpt-content script').count(), 0)
  assert.ok((await page.locator('.message.assistant').last().textContent()).includes('config/service.ini'))
  assert.equal(await page.locator('.message.assistant script').count(), 0)

  const csTraceSpansText = await page.locator('#trace-spans').textContent()
  assert.ok(csTraceSpansText.includes('tool.search_file_content'))
  assert.ok(csTraceSpansText.includes('approval.content_search_output'))
  assert.ok(csTraceSpansText.includes('tool.read_file_excerpt'))
  assert.ok(csTraceSpansText.includes('approval.excerpt_output'))
  for (const forbidden of ['service.ini', 'request_timeout_ms', 'listen_port', 'synthetic-scope', searchRoot, 'local-test-only']) {
    assert.equal(csTraceSpansText.includes(forbidden), false, `Content search trace UI leaked: ${forbidden}`)
  }
  await page.locator('#content-search-heading').scrollIntoViewIfNeeded()
  await page.screenshot({ path: join(artifacts, 'retrieval-packaging.png'), fullPage: true, animations: 'disabled' })

  // New task automatically clears content search panel
  await page.locator('#inspect').click()
  await page.waitForFunction(() => document.getElementById('state').textContent === '已完成')
  assert.equal(await page.locator('#content-search-results li').count(), 0)
  assert.equal(await page.locator('#content-search-state').textContent(), '暂无正文检索结果')
  assert.equal(await page.locator('#file-excerpt-content').isVisible(), false)
  pass('on-demand content search chains into read_file_excerpt via allowedPaths, renders plain-text panels and zero-leak trace, clears on new task, and captures retrieval-packaging.png')
  scenario = 'status'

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
  scenario = 'text'
  const preCloseResult = await page.evaluate(() => window.assistant.run({ taskId: 'pre-close-session', text: '记录一轮以验证关窗清空', useSession: true }))
  assert.equal(preCloseResult.state, 'completed')
  assert.equal((await page.evaluate(() => window.assistant.getSessionState())).turnCount, 1)
  scenario = 'search'
  await dialogs(['wait'])
  await select()
  const beforeClose = requests.length
  await page.evaluate(() => { window.pendingFile = window.assistant.runFiles({ taskId: 'close-files', text: 'report' }).catch(() => {}) })
  await application.evaluate(async () => { await globalThis.dialogEntered })
  const reopened = application.waitForEvent('window')
  await application.evaluate(({ app, BrowserWindow }) => {
    globalThis.preventTestQuit = event => event.preventDefault()
    app.on('before-quit', globalThis.preventTestQuit)
    BrowserWindow.getAllWindows()[0].destroy()
    app.emit('activate')
  })
  page = await reopened
  await page.waitForSelector('#task-input')
  await application.evaluate(() => globalThis.resolveApproval({ response: 1 }))
  assert.equal((await localTask()).state, 'failed')
  assert.equal(requests.length, beforeClose)
  assert.equal((await page.evaluate(() => window.assistant.getSessionState())).turnCount, 0)

  // Async in-flight model race: start a useSession=true chat task, destroy & reopen window while model HTTP response is pending,
  // then release the delayed HTTP response and verify it NEVER re-commits into sessionStore after clear().
  scenario = 'delayed-session'
  let enteredResolve
  const enteredPromise = new Promise(resolveWait => { enteredResolve = resolveWait })
  delayedRequestEntered = enteredResolve
  resolveDelayedRequest = null
  await page.evaluate(() => { window.pendingDelayedSession = window.assistant.run({ taskId: 'race-close-session', text: '测试窗口销毁竞态', useSession: true }).catch(() => {}) })
  await enteredPromise
  const reopenedRace = application.waitForEvent('window')
  await application.evaluate(({ app, BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0].destroy()
    app.emit('activate')
  })
  page = await reopenedRace
  await page.waitForSelector('#task-input')
  resolveDelayedRequest?.()
  await new Promise(resolveTick => setTimeout(resolveTick, 120))
  assert.equal((await page.evaluate(() => window.assistant.getSessionState())).turnCount, 0)
  await application.evaluate(({ app }) => app.removeListener('before-quit', globalThis.preventTestQuit))
  pass('closing the owner window invalidates authorization, clears session memory, and blocks late approval or delayed session commit after reopening')
  console.log(`${passed} desktop checks passed; model responses are local fixtures, measurements are live.`)
} finally {
  if (application) await application.close()
  await new Promise(resolveClose => server.close(resolveClose))
  await rm(fixture, { recursive: true, force: true })
}