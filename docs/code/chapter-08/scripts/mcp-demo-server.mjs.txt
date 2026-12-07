import { createInterface } from 'node:readline'

const PROTOCOL_VERSION = '2025-03-26'

const DEMO_TOOLS = [
  {
    name: 'runtime_info',
    description: '返回内置只读演示 MCP 服务的运行环境摘要（Node 版本、平台、架构与时区偏移），不读取文件系统、用户名或环境变量。',
    inputSchema: {
      type: 'object',
      properties: {},
      required: [],
      additionalProperties: false,
    },
  },
]

function writeMessage(payload) {
  process.stdout.write(`${JSON.stringify(payload)}\n`)
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity })

rl.on('line', line => {
  if (!line.trim()) return
  let message
  try {
    message = JSON.parse(line)
  } catch {
    writeMessage({
      jsonrpc: '2.0',
      id: null,
      error: { code: -32700, message: 'Parse error' },
    })
    return
  }

  if (!isPlainObject(message) || message.jsonrpc !== '2.0' || typeof message.method !== 'string') {
    if (isPlainObject(message) && ('id' in message)) {
      writeMessage({
        jsonrpc: '2.0',
        id: message.id,
        error: { code: -32600, message: 'Invalid Request' },
      })
    }
    return
  }

  const hasId = 'id' in message
  const { id, method, params } = message

  if (method === 'notifications/initialized') {
    return
  }

  if (!hasId) {
    return
  }

  if (method === 'initialize') {
    writeMessage({
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo: { name: 'demo-readonly', version: '0.1.0' },
      },
    })
    return
  }

  if (method === 'tools/list') {
    writeMessage({
      jsonrpc: '2.0',
      id,
      result: { tools: DEMO_TOOLS },
    })
    return
  }

  if (method === 'tools/call') {
    const toolName = isPlainObject(params) ? params.name : undefined
    const toolArgs = isPlainObject(params) ? params.arguments : undefined
    if (toolName !== 'runtime_info') {
      writeMessage({
        jsonrpc: '2.0',
        id,
        error: { code: -32602, message: 'Unknown tool' },
      })
      return
    }
    if (toolArgs !== undefined && (!isPlainObject(toolArgs) || Object.keys(toolArgs).length > 0)) {
      writeMessage({
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: 'runtime_info 不接受额外参数。' }],
          isError: true,
        },
      })
      return
    }
    const payload = {
      server: 'demo-readonly',
      protocolVersion: PROTOCOL_VERSION,
      nodeVersion: process.version,
      platform: process.platform,
      arch: process.arch,
      tzOffsetMinutes: new Date().getTimezoneOffset(),
      readOnlyDemo: true,
    }
    writeMessage({
      jsonrpc: '2.0',
      id,
      result: {
        content: [{ type: 'text', text: JSON.stringify(payload) }],
        isError: false,
      },
    })
    return
  }

  writeMessage({
    jsonrpc: '2.0',
    id,
    error: { code: -32601, message: 'Method not found' },
  })
})

rl.on('close', () => {
  process.exit(0)
})
