import { app, BrowserWindow, ipcMain, Menu } from 'electron'
import { join } from 'path'
import { startLlmSidecar, stopLlmSidecar } from './llm-sidecar'
import { getEngineBaseUrl, startPythonSidecar, stopPythonSidecar } from './python-sidecar'

ipcMain.handle('get-engine-url', () => getEngineBaseUrl())

async function createWindow(): Promise<void> {
  Menu.setApplicationMenu(null)

  const llmUrl = await startLlmSidecar()
  await startPythonSidecar(llmUrl ? { BLAUBEER_LLM_URL: llmUrl } : {})

    const iconPath = app.isPackaged
    ? join(__dirname, '../renderer/icon.ico')
    : join(__dirname, '../../public/icon.ico')

  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    title: 'Blaubeerkuchen',
    icon: iconPath,
    autoHideMenuBar: true,
    fullscreenable: true,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true
    }
  })

  // F11 schaltet Vollbild ein/aus (und Esc verlaesst Vollbild)
  win.webContents.on('before-input-event', (event, input) => {
    if (input.type === 'keyDown' && input.key === 'F11') {
      event.preventDefault()
      win.setFullScreen(!win.isFullScreen())
    } else if (input.type === 'keyDown' && input.key === 'Escape' && win.isFullScreen()) {
      win.setFullScreen(false)
    }
  })

  if (process.env['ELECTRON_RENDERER_URL']) {
    await win.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    await win.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

app.whenReady().then(createWindow)

function shutdownAll(): void {
  stopPythonSidecar()
  stopLlmSidecar()
}

app.on('window-all-closed', () => {
  shutdownAll()
  app.quit()
})

app.on('will-quit', shutdownAll)
