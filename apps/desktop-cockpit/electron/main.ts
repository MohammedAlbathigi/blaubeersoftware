import { app, BrowserWindow, ipcMain, Menu } from 'electron'
import { existsSync } from 'fs'
import { join } from 'path'
import { getEngineBaseUrl, startPythonSidecar, stopPythonSidecar } from './python-sidecar'

ipcMain.handle('get-engine-url', () => getEngineBaseUrl())

async function createWindow(): Promise<void> {
  Menu.setApplicationMenu(null)
  await startPythonSidecar()

  const iconPath = app.isPackaged
    ? join(__dirname, '../renderer/icon.ico')
    : join(__dirname, '../../public/icon.ico')

  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    title: 'Blaubeerkuchen',
    ...(existsSync(iconPath) ? { icon: iconPath } : {}),
    autoHideMenuBar: true,
    fullscreenable: true,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true
    }
  })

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

app.on('window-all-closed', () => {
  stopPythonSidecar()
  app.quit()
})

app.on('will-quit', () => {
  stopPythonSidecar()
})
