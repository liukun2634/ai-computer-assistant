import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

export function hiddenFilter(signal: AbortSignal): { check(path: string): Promise<boolean>; close(): void } {
  if (process.platform !== 'win32') return { async check() { return false }, close() {} }
  const script = "$ErrorActionPreference='Stop'; [Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false); while ($null -ne ($line = [Console]::In.ReadLine())) { try { $path = ConvertFrom-Json -InputObject $line; [Console]::Out.WriteLine([int][System.IO.File]::GetAttributes($path)) } catch { [Console]::Out.WriteLine('error') } }"
  const child = spawn(join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] })
  const lines = createInterface({ input: child.stdout })
  let pending: { resolve(value: boolean): void; reject(error: Error): void } | undefined
  let failure: Error | undefined
  const fail = () => {
    failure = new Error('File metadata unavailable')
    pending?.reject(failure)
    pending = undefined
  }
  lines.on('line', line => {
    const current = pending
    pending = undefined
    if (!current) return
    if (!/^\d+$/.test(line)) current.reject(new Error('File metadata unavailable'))
    else current.resolve((Number(line) & 2) !== 0)
  })
  child.on('error', fail)
  child.on('exit', fail)
  child.stdin.on('error', fail)
  const close = () => { fail(); lines.close(); child.kill(); signal.removeEventListener('abort', close) }
  signal.addEventListener('abort', close, { once: true })
  if (signal.aborted) close()
  return {
    check(path) {
      if (failure) return Promise.reject(failure)
      return new Promise((resolve, reject) => {
        pending = { resolve, reject }
        child.stdin.write(`${JSON.stringify(path)}\n`)
      })
    },
    close,
  }
}