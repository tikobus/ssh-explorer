'use strict'

const { app, BrowserWindow, Menu, dialog, ipcMain, shell } = require('electron')
const path = require('node:path')
const fs = require('node:fs')
const fsp = require('node:fs/promises')
const crypto = require('node:crypto')
const { spawn } = require('node:child_process')

const isDev = !app.isPackaged

/** @type {{ proc: import('node:child_process').ChildProcess, port: number, token: string, version: string, home: string } | null} */
let backend = null
let backendStderr = ''
/** @type {BrowserWindow | null} */
let mainWindow = null
let quitting = false

// ---------------------------------------------------------------------------
// Backend process management
// ---------------------------------------------------------------------------

function backendBinaryName() {
  return process.platform === 'win32' ? 'ssh-explorer-backend.exe' : 'ssh-explorer-backend'
}

function candidateBackendPaths() {
  const name = backendBinaryName()
  const appPath = app.getAppPath()
  const candidates = []

  if (process.env.SSH_EXPLORER_BACKEND) candidates.push(process.env.SSH_EXPLORER_BACKEND)

  // asar distribution: <dist>/app.asar + <dist>/app.asar.unpacked/backend/<binary>
  candidates.push(path.join(path.dirname(appPath), 'app.asar.unpacked', 'backend', name))
  candidates.push(path.join(path.dirname(appPath), 'backend', name))

  // electron-builder style packaging: <app>/resources/backend/<binary>
  if (process.resourcesPath) candidates.push(path.join(process.resourcesPath, 'backend', name))

  // running straight from the repository (`npm start` / `electron .`)
  candidates.push(path.join(__dirname, '..', 'backend', name))
  candidates.push(path.join(appPath, 'backend', name))

  return [...new Set(candidates)]
}

function startBackend() {
  return new Promise((resolve, reject) => {
    const binary = candidateBackendPaths().find((p) => {
      try {
        return fs.statSync(p).isFile()
      } catch {
        return false
      }
    })

    if (!binary) {
      reject(
        new Error(
          'The Go backend executable was not found. Looked in:\n  ' +
            candidateBackendPaths().join('\n  ') +
            '\n\nRun "npm run build:backend" (or "node scripts/build-backend.mjs") first.'
        )
      )
      return
    }

    try {
      fs.chmodSync(binary, 0o755)
    } catch {
      /* not fatal, e.g. on Windows */
    }

    const token = crypto.randomBytes(24).toString('hex')
    const proc = spawn(binary, ['-addr', '127.0.0.1:0'], {
      env: { ...process.env, SSH_EXPLORER_TOKEN: token },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    })

    let buffer = ''
    const timer = setTimeout(() => {
      cleanup()
      reject(new Error(`Backend did not become ready within 20s.\n${backendStderr}`))
    }, 20000)

    const cleanup = () => {
      clearTimeout(timer)
      proc.stdout.removeAllListeners()
      proc.stderr.removeAllListeners()
    }

    proc.stdout.setEncoding('utf8')
    proc.stdout.on('data', (chunk) => {
      buffer += chunk
      let index
      while ((index = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, index).trim()
        buffer = buffer.slice(index + 1)
        if (!line) continue
        try {
          const msg = JSON.parse(line)
          if (msg.ready) {
            cleanup()
            backend = {
              proc,
              port: msg.port,
              token: token,
              version: msg.version || '0.0.0',
              home: msg.home || '',
            }
            resolve(backend)
          }
        } catch {
          // Not a protocol line (should not happen) - keep going.
        }
      }
    })

    proc.stderr.setEncoding('utf8')
    proc.stderr.on('data', (chunk) => {
      backendStderr += chunk
      if (backendStderr.length > 8000) backendStderr = backendStderr.slice(-8000)
      for (const line of String(chunk).split('\n')) {
        if (line.trim()) console.error('[backend]', line)
      }
    })

    proc.on('error', (err) => {
      cleanup()
      reject(new Error(`Failed to start backend ${binary}: ${err.message}`))
    })

    proc.on('exit', (code, signal) => {
      backend = null
      if (quitting) return
      console.error(`[backend] exited (code=${code} signal=${signal})`)
      if (mainWindow && !mainWindow.isDestroyed()) {
        dialog.showErrorBox(
          'Backend stopped',
          `The SSH backend exited unexpectedly (code ${code}${signal ? `, signal ${signal}` : ''}).\n\n${backendStderr.slice(-2000)}`
        )
        app.quit()
      }
    })
  })
}

function stopBackend() {
  if (!backend) return
  try {
    backend.proc.kill()
  } catch {
    /* ignore */
  }
  backend = null
}

// ---------------------------------------------------------------------------
// Window
// ---------------------------------------------------------------------------

// The packaged app gets its icon from the bundle, but a dev run (and Linux
// builds) want an explicit file. build/icon.png only exists in a checkout.
function appIcon() {
  const candidates = [
    path.join(__dirname, '..', 'build', 'icon.png'),
    path.join(__dirname, '..', 'renderer', 'logo-dark.png'),
  ]
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) return candidate
    } catch {
      /* ignore and try the next one */
    }
  }
  return undefined
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 940,
    minHeight: 560,
    // Matches the first paint: index.html ships with data-theme="daylight" (the
    // default appearance is light) and the renderer repaints before the window
    // is shown, so this only covers the resize gutter and the pre-paint frame.
    backgroundColor: '#f5f7fb',
    title: 'SSH Explorer',
    icon: appIcon(),
    show: false,
    autoHideMenuBar: process.platform !== 'darwin',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  })

  mainWindow.once('ready-to-show', () => mainWindow.show())
  mainWindow.on('closed', () => {
    mainWindow = null
  })

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) shell.openExternal(url)
    return { action: 'deny' }
  })

  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith('file://')) {
      event.preventDefault()
      if (/^https?:/i.test(url)) shell.openExternal(url)
    }
  })

  mainWindow.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'))
}

function buildMenu() {
  const isMac = process.platform === 'darwin'
  const template = [
    ...(isMac
      ? [
          {
            label: app.name,
            submenu: [
              { role: 'about' },
              { type: 'separator' },
              { role: 'hide' },
              { role: 'hideOthers' },
              { role: 'unhide' },
              { type: 'separator' },
              { role: 'quit' },
            ],
          },
        ]
      : []),
    {
      label: 'File',
      submenu: [isMac ? { role: 'close' } : { role: 'quit' }],
    },
    {
      label: 'Edit',
      submenu: [{ role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }],
    },
    {
      label: 'View',
      submenu: [
        { role: 'reload' },
        { role: 'forceReload' },
        { role: 'toggleDevTools' },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    {
      label: 'Window',
      submenu: [{ role: 'minimize' }, { role: 'zoom' }, ...(isMac ? [{ role: 'front' }] : [])],
    },
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

// ---------------------------------------------------------------------------
// IPC
// ---------------------------------------------------------------------------

function registerIpc() {
  ipcMain.handle('app:config', () => {
    if (!backend) throw new Error('backend is not running')
    return {
      apiBase: `http://127.0.0.1:${backend.port}`,
      token: backend.token,
      backendVersion: backend.version,
      appVersion: app.getVersion(),
      platform: process.platform,
      arch: process.arch,
      isDev,
      home: backend.home,
    }
  })

  ipcMain.handle('dialog:saveFile', async (_event, { name, data }) => {
    const suggested = typeof name === 'string' && name.trim() ? name : 'download'
    const result = await dialog.showSaveDialog(mainWindow || undefined, {
      title: 'Save file',
      defaultPath: path.join(app.getPath('downloads'), suggested),
      buttonLabel: 'Save',
    })
    if (result.canceled || !result.filePath) return { canceled: true }
    try {
      await fsp.writeFile(result.filePath, Buffer.from(data))
      return { canceled: false, path: result.filePath }
    } catch (err) {
      return { canceled: false, error: err.message }
    }
  })

  ipcMain.handle('shell:showItemInFolder', (_event, target) => {
    if (typeof target === 'string' && fs.existsSync(target)) shell.showItemInFolder(target)
    return true
  })
}

// ---------------------------------------------------------------------------
// Lifecycle
// ---------------------------------------------------------------------------

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore()
      mainWindow.focus()
    }
  })

  app.whenReady().then(async () => {
    if (process.platform === 'win32') app.setAppUserModelId('dev.sshexplorer.app')
    // A dev run is not a bundle, so macOS would show the stock Electron icon.
    if (process.platform === 'darwin' && !app.isPackaged && app.dock) {
      const icon = appIcon()
      if (icon) {
        try {
          app.dock.setIcon(icon)
        } catch {
          /* non-fatal */
        }
      }
    }
    buildMenu()
    registerIpc()
    try {
      await startBackend()
    } catch (err) {
      dialog.showErrorBox('SSH Explorer could not start', String(err && err.message ? err.message : err))
      app.quit()
      return
    }
    createWindow()

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow()
    })
  })

  app.on('window-all-closed', () => {
    app.quit()
  })

  app.on('before-quit', () => {
    quitting = true
    stopBackend()
  })

  process.on('exit', stopBackend)
}
