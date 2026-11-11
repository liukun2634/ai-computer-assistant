import { contextBridge, ipcRenderer } from 'electron'
import { CANCEL_CHANNEL, EVENT_CHANNEL, RUN_CHANNEL, STATUS_CHANNEL } from './contracts.ts'
import type { AssistantApi, TaskEvent } from './contracts.ts'

const api: AssistantApi = {
  run: request => ipcRenderer.invoke(RUN_CHANNEL, request),
  inspectSystem: taskId => ipcRenderer.invoke(STATUS_CHANNEL, taskId),
  cancel: taskId => ipcRenderer.invoke(CANCEL_CHANNEL, taskId),
  onEvent: listener => {
    const handler = (_event: Electron.IpcRendererEvent, value: TaskEvent): void => listener(value)
    ipcRenderer.on(EVENT_CHANNEL, handler)
    return () => { ipcRenderer.removeListener(EVENT_CHANNEL, handler) }
  },
}
contextBridge.exposeInMainWorld('assistant', api)