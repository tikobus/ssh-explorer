#!/usr/bin/env node
// Builds the Go backend, then launches the Electron shell.
// Electron is intentionally NOT downloaded automatically - point the script at an
// existing runtime with ELECTRON_BINARY, or install the dev dependency yourself.
import { execFileSync, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

execFileSync(process.execPath, [path.join(root, 'scripts', 'build-backend.mjs')], { stdio: 'inherit' })

function findElectron() {
  const candidates = []
  if (process.env.ELECTRON_BINARY) candidates.push(process.env.ELECTRON_BINARY)

  const require = createRequire(path.join(root, 'package.json'))
  try {
    const resolved = require('electron')
    if (typeof resolved === 'string') candidates.push(resolved)
  } catch {
    /* not installed, or installed without its binary */
  }

  const binName = process.platform === 'win32' ? 'electron.cmd' : 'electron'
  candidates.push(path.join(root, 'node_modules', '.bin', binName))
  if (process.platform === 'darwin') candidates.push('/Applications/Electron.app/Contents/MacOS/Electron')

  return candidates.find((candidate) => typeof candidate === 'string' && candidate.length > 0 && existsSync(candidate))
}

const electron = findElectron()
if (!electron) {
  console.error(
    [
      '',
      'No Electron runtime found.',
      '',
      'Options:',
      '  • install it locally:   npm install --save-dev electron',
      '  • reuse an existing one: ELECTRON_BINARY=/path/to/electron npm start',
      '',
      'This project deliberately never downloads Chromium on its own.',
      'To build the Chromium-free asar package instead: npm run pack:asar',
      '',
    ].join('\n')
  )
  process.exit(1)
}

const child = spawn(electron, [root, ...process.argv.slice(2)], {
  stdio: 'inherit',
  env: { ...process.env, ELECTRON_ENABLE_LOGGING: process.env.ELECTRON_ENABLE_LOGGING || '1' },
})
child.on('exit', (code) => process.exit(code ?? 0))
