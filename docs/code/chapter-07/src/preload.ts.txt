import { contextBridge, ipcRenderer } from 'electron'
import { CANCEL_CHANNEL, CLEAR_SESSION_CHANNEL, EVENT_CHANNEL, FILE_RUN_CHANNEL, MCP_STATE_CHANNEL, RUN_CHANNEL, SEARCH_CHANNEL, SELECT_CHANNEL, SESSION_STATE_CHANNEL, STATUS_CHANNEL } from './contracts.ts'
import type { AssistantApi, TaskEvent } from './contracts.ts'

const api: AssistantApi = {
  run: request => ipcRenderer.invoke(RUN_CHANNEL, request),
  inspectSystem: taskId => ipcRenderer.invoke(STATUS_CHANNEL, taskId),
  selectDirectory: () => ipcRenderer.invoke(SELECT_CHANNEL),
  searchFiles: request => ipcRenderer.invoke(SEARCH_CHANNEL, request),
  runFiles: request => ipcRenderer.invoke(FILE_RUN_CHANNEL, request),
  clearSession: () => ipcRenderer.invoke(CLEAR_SESSION_CHANNEL),
  getSessionState: () => ipcRenderer.invoke(SESSION_STATE_CHANNEL),
  getMcpState: () => ipcRenderer.invoke(MCP_STATE_CHANNEL),
  cancel: taskId => ipcRenderer.invoke(CANCEL_CHANNEL, taskId),
  onEvent: listener => {
    const handler = (_event: Electron.IpcRendererEvent, value: TaskEvent): void => listener(value)
    ipcRenderer.on(EVENT_CHANNEL, handler)
    return () => { ipcRenderer.removeListener(EVENT_CHANNEL, handler) }
  },
}
contextBridge.exposeInMainWorld('assistant', api)