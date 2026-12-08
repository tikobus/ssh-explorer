#!/usr/bin/env node
// Builds a Chromium-free application package:
//
//   dist/app.asar                     -> Electron app code (main/preload/renderer)
//   dist/app.asar.unpacked/backend/   -> native Go backend (must live outside the asar)
//
// Run it with any existing Electron runtime:
//
//   electron dist/app.asar
//
// Nothing is downloaded here: @electron/asar is the only dependency involved and
// Electron itself is optional (any existing runtime can open the archive).
import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const distDir = path.join(root, 'dist')
const stageDir = path.join(distDir, '.asar-stage')
const unpackedDir = path.join(distDir, 'app.asar.unpacked')
const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'))

// The target platform, not the host: CI cross-packs a windows asar from Linux,
// where the backend is still `ssh-explorer-backend.exe`.
const targetOS = process.env.GOOS || (process.platform === 'win32' ? 'windows' : process.platform)
const binaryName = targetOS === 'windows' ? 'ssh-explorer-backend.exe' : 'ssh-explorer-backend'
const binaryPath = path.join(root, 'backend', binaryName)

if (!existsSync(binaryPath)) {
  process.stdout.write('backend binary missing, building it first…\n')
  execFileSync(process.execPath, [path.join(root, 'scripts', 'build-backend.mjs')], { stdio: 'inherit' })
}
if (!existsSync(binaryPath)) {
  console.error(`Cannot find ${binaryPath} after building. Aborting.`)
  process.exit(1)
}

async function loadAsar() {
  try {
    const mod = await import('@electron/asar')
    return mod.createPackage ? mod : mod.default
  } catch (error) {
    console.error('Missing dependency @electron/asar. Install it with:')
    console.error('  npm install --ignore-scripts')
    console.error(error.message)
    process.exit(1)
  }
}

const asar = await loadAsar()

rmSync(stageDir, { recursive: true, force: true })
rmSync(path.join(distDir, 'app.asar'), { force: true })
rmSync(unpackedDir, { recursive: true, force: true })
mkdirSync(stageDir, { recursive: true })

for (const entry of ['electron', 'renderer']) {
  cpSync(path.join(root, entry), path.join(stageDir, entry), { recursive: true })
}
cpSync(path.join(root, 'package.json'), path.join(stageDir, 'package.json'))

// Keep the archive small: no node_modules, no Go backend inside the asar.
writeFileSync(
  path.join(stageDir, 'package.json'),
  JSON.stringify({ ...pkg, devDependencies: {}, build: undefined }, null, 2) + '\n'
)

mkdirSync(distDir, { recursive: true })
await asar.createPackage(stageDir, path.join(distDir, 'app.asar'))

mkdirSync(path.join(unpackedDir, 'backend'), { recursive: true })
cpSync(binaryPath, path.join(unpackedDir, 'backend', binaryName))
if (targetOS !== 'windows') {
  execFileSync('chmod', ['755', path.join(unpackedDir, 'backend', binaryName)])
}

rmSync(stageDir, { recursive: true, force: true })

const asarSize = statSync(path.join(distDir, 'app.asar')).size
const binSize = statSync(path.join(unpackedDir, 'backend', binaryName)).size
writeFileSync(
  path.join(distDir, 'README.txt'),
  [
    'SSH Explorer — asar package (no Chromium bundled)',
    '',
    'Layout:',
    '  app.asar                      Electron application code',
    '  app.asar.unpacked/backend/    Go backend executable',
    '',
    'Run with any Electron runtime of a matching platform:',
    '  electron dist/app.asar',
    '',
    'Or drop app.asar (+ app.asar.unpacked) into an existing Electron app resources folder.',
    '',
  ].join('\n')
)

process.stdout.write(
  [
    '',
    'asar package ready:',
    `  dist/app.asar                    ${(asarSize / 1024).toFixed(0)} KB`,
    `  dist/app.asar.unpacked/backend   ${(binSize / 1024 / 1024).toFixed(1)} MB`,
    '',
    'Run it with:  electron dist/app.asar',
    '',
  ].join('\n')
)
