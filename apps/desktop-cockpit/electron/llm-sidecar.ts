import { ChildProcess, spawn } from 'child_process'
import { app } from 'electron'
import { existsSync, readdirSync } from 'fs'
import { createServer } from 'net'
import { cpus } from 'os'
import { join, resolve } from 'path'

let llmProcess: ChildProcess | null = null
let llmBaseUrl = ''

function findFreePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const server = createServer()
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address()
      const port = typeof addr === 'object' && addr ? addr.port : 8090
      server.close(() => resolvePort(port))
    })
    server.on('error', reject)
  })
}

export async function startLlmSidecar(): Promise<string> {
  const llmRoot = app.isPackaged
    ? join(process.resourcesPath, 'llm')
    : resolve(__dirname, '../../../../llm-runtime')

  const binDir = join(llmRoot, 'bin')
  const serverExe = join(binDir, 'llama-server.exe')
  const modelsDir = join(llmRoot, 'models')

  const ggufFile = existsSync(modelsDir)
    ? readdirSync(modelsDir).find((f) => f.toLowerCase().endsWith('.gguf'))
    : undefined

  if (!existsSync(serverExe) || !ggufFile) {
    console.warn('[LLM] Kein gebuendeltes Modell in llm-runtime gefunden -> nutze falls vorhanden Ollama.')
    return ''
  }

  const port = await findFreePort()
  llmBaseUrl = 'http://127.0.0.1:' + String(port)
  const modelPath = join(modelsDir, ggufFile)
  const optimalThreads = String(Math.max(2, Math.floor(cpus().length / 2)))

  llmProcess = spawn(
    serverExe,
    [
      '-m', modelPath,
      '--host', '127.0.0.1',
      '--port', String(port),
      '--jinja',
      '-ngl', '99',
      '-c', '4096',
      '-b', '512',
      '-t', optimalThreads
    ],
    {
      cwd: binDir,
      windowsHide: true,
      shell: false
    }
  )

  llmProcess.stderr?.on('data', (chunk) => {
    console.log('[LLM]', chunk.toString().trim())
  })

  return llmBaseUrl
}

export function stopLlmSidecar(): void {
  if (llmProcess && !llmProcess.killed) {
    llmProcess.kill()
    llmProcess = null
  }
}
