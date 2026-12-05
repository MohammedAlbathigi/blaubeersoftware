import { ChildProcess, spawn } from 'child_process'
import { app } from 'electron'
import { existsSync } from 'fs'
import { createServer } from 'net'
import { join, resolve } from 'path'

let pyProcess: ChildProcess | null = null
let engineBaseUrl = ''

function findFreePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const server = createServer()
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address()
      const port = typeof addr === 'object' && addr ? addr.port : 8000
      server.close(() => resolvePort(port))
    })
    server.on('error', reject)
  })
}

async function waitForHealth(url: string, timeoutMs = 15000): Promise<void> {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url + '/health')
      if (res.ok) return
    } catch {
      // Engine startet noch...
    }
    await new Promise((r) => setTimeout(r, 150))
  }
  throw new Error('Python-Service hat nicht rechtzeitig geantwortet.')
}

export async function startPythonSidecar(): Promise<string> {
  const port = await findFreePort()
  engineBaseUrl = 'http://127.0.0.1:' + String(port)

  if (app.isPackaged) {
    // PRODUKTIV-MODUS (fertige .exe): Startet mitgelieferte blaubeer-engine.exe
    const exeName = process.platform === 'win32' ? 'blaubeer-engine.exe' : 'blaubeer-engine'
    const engineExe = join(process.resourcesPath, 'engine', exeName)
    const packagedDataDir = join(process.resourcesPath, 'workspace-data')

    pyProcess = spawn(engineExe, ['--port', String(port)], {
      env: { ...process.env, BLAUBEER_DATA_DIR: packagedDataDir },
      windowsHide: true,
      shell: false
    })
  } else {
    // ENTWICKLUNGS-MODUS (npm run dev): Startet lokale .venv
    const repoRoot = resolve(__dirname, '../../../..')
    const engineRoot = join(repoRoot, 'services', 'simulation-engine')
    const srcDir = join(engineRoot, 'src')
    const devDataDir = join(repoRoot, 'workspace-data')

    const winPython = join(engineRoot, '.venv', 'Scripts', 'python.exe')
    const unixPython = join(engineRoot, '.venv', 'bin', 'python')
    const pythonBin =
      process.platform === 'win32'
        ? existsSync(winPython)
          ? winPython
          : 'python'
        : existsSync(unixPython)
          ? unixPython
          : 'python3'

    pyProcess = spawn(pythonBin, ['-m', 'simulation_engine.main', '--port', String(port)], {
      cwd: srcDir,
      env: { ...process.env, PYTHONPATH: srcDir, BLAUBEER_DATA_DIR: devDataDir },
      windowsHide: true,
      shell: false
    })
  }

  pyProcess.stderr?.on('data', (chunk) => {
    console.error('[Python]', chunk.toString())
  })

  await waitForHealth(engineBaseUrl)
  return engineBaseUrl
}

export function getEngineBaseUrl(): string {
  return engineBaseUrl
}

export function stopPythonSidecar(): void {
  if (pyProcess && !pyProcess.killed) {
    pyProcess.kill()
    pyProcess = null
  }
}
