import { app, BrowserWindow, ipcMain } from 'electron'
import { join } from 'path'
import { getEngineBaseUrl, startPythonSidecar, stopPythonSidecar } from './python-sidecar'

ipcMain.handle('get-engine-url', () => getEngineBaseUrl())

async function createWindow(): Promise<void> {
  await startPythonSidecar()

  const win = new BrowserWindow({
    width: 1050,
    height: 700,
    title: 'Blaubeer-Software (Hybrid Cockpit)',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true
    }
  })

  if (process.env['ELECTRON_RENDERER_URL']) {
    await win.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    await win.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

app.whenReady().then(createWindow)

app.on('window-all-closed', () => {
  stopPythonSidecar()
  app.quit()
})

app.on('will-quit', () => {
  stopPythonSidecar()
})
