import { app, BrowserWindow, ipcMain, protocol, session } from 'electron'
import type { IpcMainInvokeEvent } from 'electron'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { CANCEL_CHANNEL, EVENT_CHANNEL, RUN_CHANNEL, STATUS_CHANNEL, TaskError, parseTaskId, parseTaskRequest } from './contracts.ts'
import type { TaskEvent, TaskResult } from './contracts.ts'
import { runAgent } from './agent.ts'
import { createChatModel } from './model.ts'
import { collectSystemStatus } from './system-status.ts'

const pageUrl = 'assistant://app/index.html'
let mainWindow: BrowserWindow | null = null
let active: { taskId: string; controller: AbortController } | null = null

protocol.registerSchemesAsPrivileged([{ scheme: 'assistant', privileges: { standard: true, secure: true, supportFetchAPI: true } }])

function validateSender(event: IpcMainInvokeEvent): void {
  if (!mainWindow || event.sender !== mainWindow.webContents || event.senderFrame !== mainWindow.webContents.mainFrame || event.senderFrame.url !== pageUrl) {
    throw new TaskError('请求来源无效。')
  }
}

function publish(event: TaskEvent): void {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(EVENT_CHANNEL, event)
}

async function perform(taskId: string, operation: (signal: AbortSignal) => Promise<TaskResult>): Promise<TaskResult> {
  if (active) throw new TaskError('已有任务正在运行。')
  const controller = new AbortController()
  active = { taskId, controller }
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(35_000)])
  try {
    return await operation(signal)
  } catch (error) {
    if (controller.signal.aborted) return { taskId, state: 'cancelled', text: '任务已取消，未继续执行操作。' }
    const text = error instanceof TaskError ? error.message : signal.aborted ? '任务超时，已停止。' : '请求失败，请检查本地模型配置或服务状态。'
    return { taskId, state: 'failed', text }
  } finally {
    active = null
  }
}

async function createWindow(): Promise<void> {
  const window = new BrowserWindow({
    title: 'AI 电脑助手', width: 1100, height: 800, minWidth: 360, minHeight: 540,
    backgroundColor: '#f7f9fa', autoHideMenuBar: true,
    webPreferences: { preload: join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false },
  })
  mainWindow = window
  window.webContents.on('will-navigate', event => event.preventDefault())
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.on('closed', () => { active?.controller.abort(); mainWindow = null })
  await window.loadURL(pageUrl)
}

app.whenReady().then(async () => {
  try { process.loadEnvFile(join(app.getAppPath(), '.env')) } catch (error) {
    if (!(error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT')) throw error
  }
  const assets: Record<string, { file: string; type: string }> = {
    '/index.html': { file: 'index.html', type: 'text/html; charset=utf-8' },
    '/renderer.js': { file: 'renderer.js', type: 'text/javascript; charset=utf-8' },
    '/style.css': { file: 'style.css', type: 'text/css; charset=utf-8' },
  }
  protocol.handle('assistant', async request => {
    const url = new URL(request.url)
    const asset = url.hostname === 'app' ? assets[url.pathname] : undefined
    if (!asset) return new Response('Not found', { status: 404 })
    return new Response(await readFile(join(__dirname, asset.file), 'utf8'), { headers: { 'Content-Type': asset.type } })
  })
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
  ipcMain.handle(RUN_CHANNEL, (event, value: unknown) => {
    validateSender(event)
    const request = parseTaskRequest(value)
    return perform(request.taskId, signal => runAgent(request, createChatModel({
      model: process.env.ASSISTANT_MODEL || '',
      baseURL: process.env.ASSISTANT_BASE_URL || '',
      apiKey: process.env.ASSISTANT_API_KEY || '',
    }), collectSystemStatus, signal, publish))
  })
  ipcMain.handle(STATUS_CHANNEL, (event, value: unknown) => {
    validateSender(event)
    const taskId = parseTaskId(value)
    return perform(taskId, async signal => {
      publish({ taskId, stage: 'tool', message: '直接调用只读工具，不经过模型' })
      const snapshot = await collectSystemStatus(signal)
      return { taskId, state: 'completed', text: '只读采集完成。本次未调用模型，指标来自系统采样。', snapshot }
    })
  })
  ipcMain.handle(CANCEL_CHANNEL, (event, value: unknown) => {
    validateSender(event)
    if (active?.taskId === parseTaskId(value)) active.controller.abort()
  })
  await createWindow()
  app.on('activate', () => { if (!mainWindow) void createWindow() })
}).catch(() => { console.error('Application startup failed.'); app.exit(1) })

app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit() })