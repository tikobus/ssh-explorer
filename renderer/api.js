// Thin transport layer between the renderer and the Go backend.
// No bundler: this file is loaded directly as an ES module.

let apiBase = ''
let token = ''
let shellConfig = null

export function getConfig() {
  return shellConfig
}

export async function initConfig() {
  if (window.sshExplorer && typeof window.sshExplorer.getConfig === 'function') {
    shellConfig = await window.sshExplorer.getConfig()
  } else {
    // Browser-only development mode: the Go server is started with
    // `-static renderer` and the token is passed on the query string.
    const q = new URLSearchParams(location.search)
    shellConfig = {
      apiBase: q.get('api') || location.origin,
      token: q.get('token') || '',
      appVersion: 'dev',
      backendVersion: 'dev',
      platform: 'web',
      arch: '',
      isDev: true,
      home: '',
    }
  }
  apiBase = String(shellConfig.apiBase || '').replace(/\/+$/, '')
  token = shellConfig.token || ''
  return shellConfig
}

function buildUrl(pathname, params) {
  const url = new URL(apiBase + pathname)
  if (params) {
    for (const [key, value] of Object.entries(params)) {
      if (value === undefined || value === null || value === '') continue
      url.searchParams.set(key, value)
    }
  }
  return url.toString()
}

export async function api(method, pathname, { params, body } = {}) {
  const headers = { 'X-Auth-Token': token }
  let payload
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json'
    payload = JSON.stringify(body)
  }
  let res
  try {
    res = await fetch(buildUrl(pathname, params), { method, headers, body: payload })
  } catch (err) {
    throw new Error(`Cannot reach the SSH backend (${err.message}). Is it still running?`)
  }
  const text = await res.text()
  let data = null
  if (text) {
    try {
      data = JSON.parse(text)
    } catch {
      data = { raw: text }
    }
  }
  if (!res.ok) {
    const message = (data && (data.error || data.raw)) || `${res.status} ${res.statusText}`
    const error = new Error(message)
    error.status = res.status
    error.data = data
    throw error
  }
  return data
}

export function uploadFile({ sessionId, dir, file, overwrite, onProgress, signal }) {
  return new Promise((resolve, reject) => {
    const url = buildUrl('/api/upload', { session: sessionId, path: dir, name: file.name, overwrite: overwrite ? '1' : '' })
    const xhr = new XMLHttpRequest()
    xhr.open('POST', url, true)
    xhr.setRequestHeader('X-Auth-Token', token)
    xhr.setRequestHeader('Content-Type', 'application/octet-stream')
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && onProgress) onProgress(event.loaded / event.total)
    }
    xhr.onload = () => {
      let data = null
      try {
        data = JSON.parse(xhr.responseText)
      } catch {
        data = { raw: xhr.responseText }
      }
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve(data)
      } else {
        const error = new Error((data && data.error) || `upload failed (${xhr.status})`)
        error.status = xhr.status
        reject(error)
      }
    }
    xhr.onerror = () => reject(new Error('network error during upload'))
    xhr.onabort = () => reject(new DOMException('aborted', 'AbortError'))
    if (signal) signal.addEventListener('abort', () => xhr.abort(), { once: true })
    xhr.send(file)
  })
}

export function downloadBlob({ sessionId, path, onProgress, signal }) {
  return new Promise((resolve, reject) => {
    const url = buildUrl('/api/download', { session: sessionId, path })
    const xhr = new XMLHttpRequest()
    xhr.open('GET', url, true)
    xhr.responseType = 'blob'
    xhr.setRequestHeader('X-Auth-Token', token)
    xhr.onprogress = (event) => {
      if (event.lengthComputable && onProgress) onProgress(event.loaded / event.total)
    }
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve(xhr.response)
        return
      }
      // Errors are JSON even though responseType is blob.
      const reader = new FileReader()
      reader.onload = () => {
        let message = `download failed (${xhr.status})`
        try {
          message = JSON.parse(String(reader.result)).error || message
        } catch {
          /* keep default */
        }
        reject(new Error(message))
      }
      reader.onerror = () => reject(new Error(`download failed (${xhr.status})`))
      reader.readAsText(xhr.response)
    }
    xhr.onerror = () => reject(new Error('network error during download'))
    xhr.onabort = () => reject(new DOMException('aborted', 'AbortError'))
    if (signal) signal.addEventListener('abort', () => xhr.abort(), { once: true })
    xhr.send()
  })
}

// ---------------------------------------------------------------------------
// Convenience wrappers
// ---------------------------------------------------------------------------

export const backend = {
  health: () => api('GET', '/api/health'),
  hosts: () => api('GET', '/api/hosts'),
  saveHost: (host) => api('POST', '/api/hosts', { body: host }),
  deleteHost: (alias) => api('DELETE', '/api/hosts', { params: { alias } }),
  sessions: () => api('GET', '/api/sessions'),
  connect: (req) => api('POST', '/api/connect', { body: req }),
  disconnect: (sessionId) => api('POST', '/api/disconnect', { body: { sessionId } }),
  list: (sessionId, path) => api('GET', '/api/list', { params: { session: sessionId, path } }),
  stat: (sessionId, path) => api('GET', '/api/stat', { params: { session: sessionId, path } }),
  read: (sessionId, path, limit) => api('GET', '/api/read', { params: { session: sessionId, path, limit } }),
  write: async (sessionId, path, text) => {
    const res = await fetch(buildUrl('/api/write', { session: sessionId, path }), {
      method: 'PUT',
      headers: { 'X-Auth-Token': token, 'Content-Type': 'text/plain; charset=utf-8' },
      body: text,
    })
    const raw = await res.text()
    let data = null
    try {
      data = raw ? JSON.parse(raw) : null
    } catch {
      data = { raw }
    }
    if (!res.ok) {
      const error = new Error((data && (data.error || data.raw)) || `save failed (${res.status})`)
      error.status = res.status
      throw error
    }
    return data
  },
  mkdir: (sessionId, path) => api('POST', '/api/mkdir', { body: { session: sessionId, path } }),
  rename: (sessionId, path, newName) =>
    api('POST', '/api/rename', { body: { session: sessionId, path, newName } }),
  remove: (sessionId, paths) => api('POST', '/api/delete', { body: { session: sessionId, paths } }),
}
