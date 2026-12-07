#!/usr/bin/env node
// Runs only the Go backend, serving the renderer as static files so the UI can be
// developed in a normal browser (no Electron, no bundler):
//
//   npm run dev:backend
//   open http://127.0.0.1:7801/?token=<printed token>
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const token = process.env.SSH_EXPLORER_TOKEN || randomBytes(16).toString('hex')
const addr = process.env.SSH_EXPLORER_ADDR || '127.0.0.1:7801'
const [host, port = '7801'] = addr.split(':')

process.stdout.write(
  ['', 'SSH Explorer backend (browser mode)', `  http://${host}:${port}/?token=${token}`, ''].join('\n')
)

const child = spawn('go', ['run', '.', '-addr', addr, '-static', '../renderer'], {
  cwd: path.join(root, 'go'),
  stdio: 'inherit',
  env: { ...process.env, SSH_EXPLORER_TOKEN: token },
})

const stop = () => child.kill('SIGTERM')
process.on('SIGINT', stop)
process.on('SIGTERM', stop)
child.on('exit', (code) => process.exit(code ?? 0))
