#!/usr/bin/env node
// Cross-compiles the Go backend. No CGO, so every target builds from any host.
//
//   node scripts/build-backend.mjs          # current platform -> backend/ssh-explorer-backend
//   node scripts/build-backend.mjs --dev    # same, with a -dev version suffix
//   node scripts/build-backend.mjs --all    # full matrix, suffixed file names
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const goDir = path.join(root, 'go')
const outDir = path.join(root, 'backend')
const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'))

const argv = new Set(process.argv.slice(2))
const dev = argv.has('--dev')
const buildAll = argv.has('--all')
const version = process.env.VERSION || pkg.version
const baseName = 'ssh-explorer-backend'

const defaultOS = process.platform === 'win32' ? 'windows' : process.platform
const defaultArch = process.arch === 'x64' ? 'amd64' : process.arch === 'ia32' ? '386' : process.arch

// CI passes GOOS/GOARCH explicitly; locally we default to the current platform.
const hostOS = process.env.GOOS || defaultOS
const hostArch = process.env.GOARCH || defaultArch

const MATRIX = [
  ['darwin', 'arm64'],
  ['darwin', 'amd64'],
  ['linux', 'amd64'],
  ['linux', 'arm64'],
  ['windows', 'amd64'],
  ['windows', 'arm64'],
]

function fileName(goos, goarch, plain) {
  const suffix = goos === 'windows' ? '.exe' : ''
  if (plain) return baseName + suffix
  return `${baseName}-${goos}-${goarch}${suffix}`
}

function build(goos, goarch, outputName) {
  const stamp = dev ? `${version}-dev` : version
  const ldflags = `-s -w -X main.version=${stamp}`
  const out = path.join(outDir, outputName)
  process.stdout.write(`building ${goos}/${goarch} -> backend/${outputName}\n`)
  execFileSync(
    'go',
    ['build', '-trimpath', '-buildvcs=false', '-ldflags', ldflags, '-o', out, '.'],
    {
      cwd: goDir,
      stdio: 'inherit',
      env: { ...process.env, GOOS: goos, GOARCH: goarch, CGO_ENABLED: '0' },
    }
  )
  const size = statSync(out).size
  process.stdout.write(`  ${(size / 1024 / 1024).toFixed(1)} MB\n`)
}

mkdirSync(outDir, { recursive: true })

if (buildAll) {
  for (const [goos, goarch] of MATRIX) {
    build(goos, goarch, fileName(goos, goarch, false))
  }
  // Also produce the plain host binary that the Electron shell expects.
  build(hostOS, hostArch, fileName(hostOS, hostArch, true))
} else {
  build(hostOS, hostArch, fileName(hostOS, hostArch, true))
}
