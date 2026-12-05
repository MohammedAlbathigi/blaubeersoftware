import { contextBridge, ipcRenderer } from 'electron'

contextBridge.exposeInMainWorld('blaubeerBridge', {
  getEngineUrl: (): Promise<string> => ipcRenderer.invoke('get-engine-url')
})
