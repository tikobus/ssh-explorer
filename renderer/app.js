// SSH Explorer renderer. Plain ES modules - no bundler, no build step.
import { initConfig, backend, uploadFile, downloadBlob } from './api.js'

const $ = (selector) => document.querySelector(selector)

const state = {
  cfg: null,
  hosts: [],
  warnings: [],
  configPath: '',
  knownHostsPath: '',
  defaultUser: '',
  filter: '',
  session: null,
  path: '',
  entries: [],
  selection: new Set(),
  anchorIndex: -1,
  sort: { key: 'name', dir: 1 },
  showHidden: localStorage.getItem('sshx.showHidden') === '1',
  busy: false,
  hostBusy: null,
  transfers: new Map(),
  lastHostAlias: localStorage.getItem('sshx.lastHost') || '',
  warningsShown: false,
}

const IMAGE_EXT = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'ico', 'svg', 'avif'])
const CODE_EXT = new Set([
  'js', 'mjs', 'cjs', 'ts', 'tsx', 'jsx', 'json', 'go', 'py', 'rb', 'rs', 'sh', 'bash', 'zsh', 'fish',
  'c', 'h', 'cc', 'cpp', 'hpp', 'java', 'kt', 'php', 'html', 'css', 'scss', 'yml', 'yaml', 'toml',
  'sql', 'lua', 'vim', 'pl', 'md', 'txt', 'conf', 'ini', 'env', 'service', 'mod', 'sum', 'lock',
])
const ARCHIVE_EXT = new Set(['zip', 'tar', 'gz', 'tgz', 'bz2', 'xz', 'zst', '7z', 'rar', 'deb', 'rpm', 'dmg', 'pkg'])

// ---------------------------------------------------------------------------
// Tiny DOM helpers
// ---------------------------------------------------------------------------

function el(tag, props, ...children) {
  const node = document.createElement(tag)
  if (props) {
    for (const [key, value] of Object.entries(props)) {
      if (value === undefined || value === null || value === false) continue
      if (key === 'class') node.className = value
      else if (key === 'dataset') Object.assign(node.dataset, value)
      else if (key === 'style') node.setAttribute('style', value)
      else if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2), value)
      else if (key === 'text') node.textContent = value
      else if (key === 'html') node.innerHTML = value
      else if (value === true) node.setAttribute(key, '')
      else node.setAttribute(key, value)
    }
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue
    node.append(child instanceof Node ? child : document.createTextNode(String(child)))
  }
  return node
}

function clear(node) {
  while (node.firstChild) node.removeChild(node.firstChild)
}

// ---------------------------------------------------------------------------
// Formatting
// ---------------------------------------------------------------------------

function formatSize(bytes) {
  if (bytes === null || bytes === undefined) return ''
  if (bytes < 1024) return `${bytes} B`
  const units = ['KB', 'MB', 'GB', 'TB', 'PB']
  let value = bytes / 1024
  let index = 0
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024
    index++
  }
  return `${value >= 100 ? value.toFixed(0) : value.toFixed(1)} ${units[index]}`
}

function formatDate(iso) {
  if (!iso) return ''
  const date = new Date(iso)
  if (Number.isNaN(date.getTime()) || date.getFullYear() < 1971) return ''
  const pad = (n) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function formatPerm(perm, isDir) {
  const bits = perm & 0o777
  let out = isDir ? 'd' : '-'
  for (const shift of [6, 3, 0]) {
    const chunk = (bits >> shift) & 7
    out += chunk & 4 ? 'r' : '-'
    out += chunk & 2 ? 'w' : '-'
    out += chunk & 1 ? 'x' : '-'
  }
  return out
}

function extension(name) {
  const index = name.lastIndexOf('.')
  return index > 0 ? name.slice(index + 1).toLowerCase() : ''
}

function fileKind(entry) {
  if (entry.isSymlink) return 'link'
  if (entry.isDir) return 'dir'
  const ext = extension(entry.name)
  if (IMAGE_EXT.has(ext)) return 'image'
  if (ARCHIVE_EXT.has(ext)) return 'archive'
  if (CODE_EXT.has(ext) || entry.isExec) return 'code'
  return 'file'
}

const ICONS = { dir: '▸', link: '⇢', image: '◉', archive: '▤', code: '‹›', file: '·' }

function parentOf(p) {
  if (!p || p === '/' || p === '.') return null
  const parts = p.split('/').filter(Boolean)
  if (parts.length <= 1) return '/'
  return '/' + parts.slice(0, -1).join('/')
}

function joinPath(dir, name) {
  if (dir === '/' || dir === '' || dir === '.') return '/' + name
  return `${dir.replace(/\/+$/, '')}/${name}`
}

// ---------------------------------------------------------------------------
// Toasts + transfers
// ---------------------------------------------------------------------------

function toast(message, kind = 'info', timeout = 5200) {
  const node = el('div', { class: `toast ${kind === 'info' ? '' : kind}`, text: message })
  $('#toasts').append(node)
  setTimeout(() => {
    node.style.transition = 'opacity .2s, transform .2s'
    node.style.opacity = '0'
    node.style.transform = 'translateY(-4px)'
    setTimeout(() => node.remove(), 220)
  }, timeout)
}

function addTransfer(name, kind) {
  const id = Math.random().toString(36).slice(2)
  const bar = el('div', { style: 'width:0%' })
  const pct = el('span', { class: 'transfer-pct', text: kind === 'upload' ? 'uploading' : 'download' })
  const status = el('div', { class: 'transfer-status', text: 'starting…' })
  const node = el(
    'div',
    { class: 'transfer' },
    el('div', { class: 'transfer-name' }, el('span', { text: name }), pct),
    el('div', { class: 'transfer-bar' }, bar),
    status
  )
  $('#transfers').append(node)
  const transfer = { id, node, bar, pct, status, name, kind }
  state.transfers.set(id, transfer)
  renderStatus()
  return transfer
}

function updateTransfer(transfer, ratio) {
  const percent = Math.max(0, Math.min(1, ratio)) * 100
  transfer.bar.style.width = `${percent.toFixed(1)}%`
  transfer.pct.textContent = `${percent.toFixed(0)}%`
  transfer.status.textContent = transfer.kind === 'upload' ? 'uploading…' : 'downloading…'
}

function finishTransfer(transfer, error) {
  transfer.node.classList.add(error ? 'error' : 'done')
  if (error) {
    transfer.bar.style.width = '100%'
    transfer.status.textContent = String(error.message || error)
    transfer.pct.textContent = 'failed'
  } else {
    transfer.bar.style.width = '100%'
    transfer.status.textContent = 'done'
    transfer.pct.textContent = '100%'
  }
  state.transfers.delete(transfer.id)
  renderStatus()
  setTimeout(() => transfer.node.remove(), error ? 9000 : 2200)
}

// ---------------------------------------------------------------------------
// Modal helper
// ---------------------------------------------------------------------------

// Modals can stack (e.g. an editor asking "discard changes?"). Only the top one
// reacts to Escape, and closing the top one reveals the one underneath.
const modalStack = []

function topModal() {
  return modalStack.length ? modalStack[modalStack.length - 1] : null
}

function openModal({ title, subtitle, body, footer, wide = false, modalClass = '', bodyClass = '', onClose, onBeforeClose }) {
  const backdrop = el('div', { class: 'modal-backdrop' })
  backdrop.style.zIndex = String(200 + modalStack.length * 2)
  const modal = el('div', { class: `modal${wide ? ' wide' : ''}${modalClass ? ` ${modalClass}` : ''}` })
  let settled = false
  const handle = { backdrop, modal, close: null }

  const close = async (force = false) => {
    if (settled) return
    if (!force && onBeforeClose) {
      const verdict = await onBeforeClose()
      if (verdict === false) return
    }
    settled = true
    const index = modalStack.indexOf(handle)
    if (index >= 0) modalStack.splice(index, 1)
    backdrop.remove()
    document.removeEventListener('keydown', onKey)
    if (onClose) onClose()
  }
  handle.close = close

  const header = el(
    'div',
    { class: 'modal-header' },
    el('div', { class: 'modal-title', text: title }),
    subtitle ? el('div', { class: 'modal-sub', text: subtitle }) : null,
    el('button', { class: 'icon-btn', title: 'Close', text: '×', onclick: () => close() })
  )

  modal.append(header)
  if (body) modal.append(el('div', { class: `modal-body${bodyClass ? ` ${bodyClass}` : ''}` }, body))
  if (footer) modal.append(el('div', { class: 'modal-footer' }, footer))
  backdrop.append(modal)
  backdrop.addEventListener('mousedown', (event) => {
    if (event.target === backdrop) close()
  })
  const onKey = (event) => {
    if (topModal() !== handle) return
    if (event.key === 'Escape') {
      event.stopPropagation()
      close()
    }
  }
  document.addEventListener('keydown', onKey)
  $('#modal-root').append(backdrop)
  modalStack.push(handle)
  return handle
}

function closeModal() {
  const top = topModal()
  if (top) top.close()
}

function confirmDialog(title, message, confirmLabel = 'Delete') {
  return new Promise((resolve) => {
    let settled = false
    const finish = (value) => {
      if (settled) return
      settled = true
      resolve(value)
    }
    const footer = [
      el('button', {
        class: 'btn',
        text: 'Cancel',
        onclick: () => {
          finish(false)
          modal.close()
        },
      }),
      el('button', {
        class: 'btn danger-ghost',
        text: confirmLabel,
        onclick: () => {
          finish(true)
          modal.close()
        },
      }),
    ]
    const modal = openModal({
      title,
      body: el('div', { class: 'muted', text: message }),
      footer,
      onClose: () => finish(false),
    })
  })
}

function promptDialog({ title, label, value = '', placeholder = '', confirmLabel = 'OK', hint }) {
  return new Promise((resolve) => {
    let settled = false
    const finish = (result) => {
      if (settled) return
      settled = true
      resolve(result)
    }
    const input = el('input', { type: 'text', value, placeholder, spellcheck: 'false' })
    const body = el(
      'div',
      { class: 'field' },
      el('label', { text: label }),
      input,
      hint ? el('div', { class: 'hint', text: hint }) : null
    )
    const submit = () => {
      const result = input.value.trim()
      if (!result) {
        input.focus()
        return
      }
      finish(result)
      modal.close()
    }
    const footer = [
      el('button', {
        class: 'btn',
        text: 'Cancel',
        onclick: () => {
          finish(null)
          modal.close()
        },
      }),
      el('button', { class: 'btn primary', text: confirmLabel, onclick: submit }),
    ]
    const modal = openModal({ title, body, footer, onClose: () => finish(null) })
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault()
        submit()
      }
    })
    setTimeout(() => {
      input.focus()
      const dot = value.lastIndexOf('.')
      if (dot > 0) input.setSelectionRange(0, dot)
      else input.select()
    }, 30)
  })
}

// ---------------------------------------------------------------------------
// Hosts
// ---------------------------------------------------------------------------

async function refreshHosts({ silent = false } = {}) {
  try {
    const data = await backend.hosts()
    state.hosts = data.hosts || []
    state.warnings = data.warnings || []
    state.configPath = data.configPath || ''
    state.knownHostsPath = data.knownHostsPath || ''
    state.defaultUser = data.defaultUser || ''
    renderHosts()
    renderHostMeta()
    if (!silent && state.warnings.length && !state.warningsShown) {
      state.warningsShown = true
      toast(state.warnings[0], 'error', 8000)
    }
  } catch (error) {
    toast(`Cannot read hosts: ${error.message}`, 'error', 9000)
  }
}

function renderHostMeta() {
  $('#brand-sub').textContent = state.configPath || '~/.ssh/config'
  const meta = $('#sidebar-meta')
  meta.textContent = `${state.hosts.length} host${state.hosts.length === 1 ? '' : 's'} · ${state.knownHostsPath || 'no known_hosts'}`
  meta.title = meta.textContent
}

function hostMatchesFilter(host) {
  if (!state.filter) return true
  const needle = state.filter.toLowerCase()
  return (
    host.alias.toLowerCase().includes(needle) ||
    (host.hostName || '').toLowerCase().includes(needle) ||
    (host.user || '').toLowerCase().includes(needle) ||
    (host.note || '').toLowerCase().includes(needle)
  )
}

function renderHosts() {
  const list = $('#host-list')
  clear(list)
  const hosts = state.hosts.filter(hostMatchesFilter)

  if (!hosts.length) {
    list.append(
      el(
        'div',
        { class: 'host-group-label', text: state.filter ? 'no matching host' : 'no hosts found' },
        el('div', {
          class: 'sidebar-meta',
          style: 'text-transform:none;letter-spacing:0;padding-top:6px',
          text: state.filter
            ? 'Try a different search term.'
            : `Add a Host block to ${state.configPath}, or create a connection here.`,
        })
      )
    )
    return
  }

  const saved = hosts.filter((h) => h.source === 'custom')
  const fromConfig = hosts.filter((h) => h.source !== 'custom')

  const section = (label, items) => {
    if (!items.length) return
    list.append(el('div', { class: 'host-group-label', text: label }))
    for (const host of items) list.append(hostRow(host))
  }

  section('Saved in SSH Explorer', saved)
  section('From ssh config', fromConfig)
}

function hostRow(host) {
  const active = state.session && state.session.alias === host.alias
  const connecting = state.hostBusy === host.alias
  const target = `${host.user || state.defaultUser || 'user'}@${host.hostName || host.alias}:${host.port || 22}`

  const row = el('button', {
    class: `host-item${active ? ' active' : ''}${connecting ? ' connecting' : ''}`,
    title: host.note || target,
    role: 'option',
    'aria-selected': active ? 'true' : 'false',
    onclick: () => connectHost(host),
  })

  row.append(
    el('div', { class: 'host-avatar', text: (host.alias || '?').slice(0, 1).toUpperCase() }),
    el(
      'div',
      { class: 'host-body' },
      el('div', { class: 'host-alias', text: host.alias }),
      el('div', { class: 'host-target', text: connecting ? 'connecting…' : target })
    )
  )

  if (host.proxyJump) row.append(el('span', { class: 'host-badge', text: 'jump' }))
  else if (host.source === 'custom') row.append(el('span', { class: 'host-badge', text: 'saved' }))

  if (host.source === 'custom') {
    row.append(
      el('span', {
        class: 'host-delete',
        title: 'Remove saved connection',
        role: 'button',
        text: '×',
        onclick: async (event) => {
          event.stopPropagation()
          const ok = await confirmDialog('Remove connection', `Remove "${host.alias}" from SSH Explorer? Your ~/.ssh/config is untouched.`, 'Remove')
          if (!ok) return
          try {
            await backend.deleteHost(host.alias)
            if (state.session && state.session.alias === host.alias) await disconnect({ keepPath: true })
            toast(`Removed ${host.alias}`, 'success')
            await refreshHosts({ silent: true })
          } catch (error) {
            toast(error.message, 'error')
          }
        },
      })
    )
  }
  return row
}

function openHostForm(prefill = {}) {
  const isEdit = Boolean(prefill.alias) && prefill.editing
  const values = {
    alias: prefill.alias || '',
    hostName: prefill.hostName || '',
    user: prefill.user || state.defaultUser || '',
    port: prefill.port || 22,
    identityFile: prefill.identityFile || '',
    proxyJump: prefill.proxyJump || '',
    note: prefill.note || '',
    passphrase: '',
  }

  const inputs = {}
  const field = (key, label, input, hint) => {
    inputs[key] = input
    return el('div', { class: 'field' }, el('label', { text: label }), input, hint ? el('div', { class: 'hint', text: hint }) : null)
  }
  const text = (key, placeholder) =>
    el('input', { type: 'text', value: values[key], placeholder, spellcheck: 'false', autocomplete: 'off' })

  const aliasInput = text('alias', 'my-server')
  const hostInput = text('hostName', '10.0.0.5 or example.com')
  const userInput = text('user', state.defaultUser || 'root')
  const portInput = el('input', { type: 'number', value: String(values.port), min: '1', max: '65535' })
  const identityInput = text('identityFile', '~/.ssh/id_ed25519')
  const jumpInput = text('proxyJump', 'bastion  (optional)')
  const noteInput = text('note', 'what is this box for?')
  const passInput = el('input', { type: 'password', placeholder: 'optional, stored in ~/.ssh-explorer/hosts.json', autocomplete: 'off' })

  const body = el(
    'div',
    { style: 'display:flex;flex-direction:column;gap:12px' },
    el('div', { class: 'field-row' }, field('alias', 'Alias', aliasInput, 'How this host shows up in the sidebar.'), field('port', 'Port', portInput)),
    field('hostName', 'Host name', hostInput, 'Address the SSH client connects to.'),
    field('user', 'User', userInput),
    field('identityFile', 'Identity file', identityInput, 'Leave empty to use ssh-agent and the default keys (~/.ssh/id_ed25519, id_rsa, …).'),
    field('proxyJump', 'Proxy jump', jumpInput, 'Connect through another host (ProxyJump).'),
    field('note', 'Note', noteInput),
    field('passphrase', 'Key passphrase', passInput, 'Only needed for encrypted keys that are not handled by ssh-agent. Stored with 0600 permissions.')
  )

  const submit = async () => {
    const alias = aliasInput.value.trim()
    const hostName = hostInput.value.trim()
    if (!alias) {
      aliasInput.focus()
      toast('Alias is required', 'error')
      return
    }
    if (!hostName) {
      hostInput.focus()
      toast('Host name is required', 'error')
      return
    }
    const port = Number(portInput.value)
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      portInput.focus()
      toast('Port must be between 1 and 65535', 'error')
      return
    }
    const payload = {
      alias,
      hostName,
      user: userInput.value.trim(),
      port,
      identityFile: identityInput.value.trim(),
      proxyJump: jumpInput.value.trim(),
      note: noteInput.value.trim(),
      passphrase: passInput.value,
    }
    try {
      const data = await backend.saveHost(payload)
      state.hosts = data.hosts || state.hosts
      renderHosts()
      renderHostMeta()
      modal.close()
      toast(`Saved ${alias}`, 'success')
      const host = state.hosts.find((h) => h.alias === alias)
      if (host && prefill.connectAfter !== false) connectHost(host)
    } catch (error) {
      toast(error.message, 'error')
    }
  }

  const footer = [
    el('button', { class: 'btn', text: 'Cancel', onclick: () => modal.close() }),
    el('button', { class: 'btn primary', text: isEdit ? 'Save' : 'Save & connect', onclick: submit }),
  ]

  const modal = openModal({
    title: isEdit ? `Edit ${prefill.alias}` : 'New connection',
    subtitle: 'stored outside ~/.ssh/config',
    body,
    footer,
  })
  setTimeout(() => aliasInput.focus(), 30)
  body.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && event.target.tagName === 'INPUT') {
      event.preventDefault()
      submit()
    }
  })
}

// ---------------------------------------------------------------------------
// Connection
// ---------------------------------------------------------------------------

async function connectHost(host) {
  if (state.hostBusy) return
  state.hostBusy = host.alias
  renderHosts()
  try {
    const data = await backend.connect({ alias: host.alias })
    applySession(data.session)
    state.lastHostAlias = host.alias
    localStorage.setItem('sshx.lastHost', host.alias)
    if (data.session.authWarnings && data.session.authWarnings.length) {
      toast(data.session.authWarnings[0], 'error', 8000)
    }
  } catch (error) {
    toast(`Cannot connect to ${host.alias}: ${error.message}`, 'error', 11000)
  } finally {
    state.hostBusy = null
    renderHosts()
  }
}

function applySession(session) {
  state.session = session
  state.selection.clear()
  state.anchorIndex = -1
  renderHosts()
  renderConn()
  $('#btn-disconnect').disabled = false
  $('#btn-refresh').disabled = false
  $('#btn-mkdir').disabled = false
  $('#btn-upload').disabled = false
  navigate(session.home || '.')
}

async function disconnect({ keepPath = false } = {}) {
  const session = state.session
  if (!session) return
  try {
    await backend.disconnect(session.id)
  } catch {
    /* the backend may already have dropped it */
  }
  state.session = null
  state.entries = []
  state.selection.clear()
  if (!keepPath) state.path = ''
  localStorage.removeItem('sshx.lastHost')
  state.lastHostAlias = ''
  renderHosts()
  renderConn()
  renderCrumbs()
  renderFiles()
  renderStatus()
  $('#btn-disconnect').disabled = true
  $('#btn-refresh').disabled = true
  $('#btn-mkdir').disabled = true
  $('#btn-upload').disabled = true
}

function renderConn() {
  const dot = $('#conn-dot')
  const label = $('#conn-label')
  if (!state.session) {
    dot.classList.remove('online')
    label.textContent = 'Not connected'
    return
  }
  const s = state.session
  dot.classList.add('online')
  clear(label)
  label.append(
    el('strong', { text: s.alias }),
    ` — ${s.user}@${s.hostName}:${s.port}`,
    el('span', { class: 'muted', text: `  ·  ${(s.authUsed || []).join(', ') || 'authenticated'}` })
  )
  label.title = `${s.alias} → ${s.user}@${s.hostName}:${s.port}\nconnected ${formatDate(s.connectedAt)}\nauth: ${(s.authUsed || []).join(', ')}`
}

// ---------------------------------------------------------------------------
// Directory listing
// ---------------------------------------------------------------------------

async function navigate(target) {
  if (!state.session) return
  const dir = target || state.session.home || '.'
  state.busy = true
  $('#table-wrap').classList.add('busy')
  try {
    const data = await backend.list(state.session.id, dir)
    state.path = data.path
    state.entries = data.entries || []
    state.selection.clear()
    state.anchorIndex = -1
    if (data.session) {
      state.session = { ...state.session, home: data.session.home || state.session.home }
    }
    renderCrumbs()
    renderFiles()
    renderStatus()
    $('#btn-up').disabled = !parentOf(state.path)
    $('#table-wrap').scrollTop = 0
  } catch (error) {
    toast(`Cannot list ${dir}: ${error.message}`, 'error', 9000)
    if (error.status === 404) {
      state.session = null
      renderConn()
    }
  } finally {
    state.busy = false
    $('#table-wrap').classList.remove('busy')
  }
}

function visibleEntries() {
  const entries = state.showHidden ? state.entries : state.entries.filter((e) => !e.name.startsWith('.'))
  const { key, dir } = state.sort
  const sorted = [...entries].sort((a, b) => {
    if (a.isDir !== b.isDir) return a.isDir ? -1 : 1
    let result = 0
    if (key === 'size') result = a.size - b.size
    else if (key === 'time') result = new Date(a.modTime) - new Date(b.modTime)
    else if (key === 'perm') result = (a.perm || 0) - (b.perm || 0)
    else result = a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' })
    return result * dir
  })
  return sorted
}

function renderCrumbs() {
  const nav = $('#crumbs')
  clear(nav)
  const path = state.path
  if (!path) {
    nav.append(el('span', { class: 'crumb current', text: '—' }))
    $('#path-input').value = ''
    return
  }
  const absolute = path.startsWith('/')
  const parts = path.split('/').filter(Boolean)
  if (absolute) {
    nav.append(el('button', { class: 'crumb' + (parts.length === 0 ? ' current' : ''), text: '/', onclick: () => navigate('/') }))
  }
  let accumulated = ''
  if (!absolute) {
    nav.append(el('span', { class: 'crumb current', text: path }))
    $('#path-input').value = path
    return
  }
  parts.forEach((part, index) => {
    accumulated += '/' + part
    const target = accumulated
    const isLast = index === parts.length - 1
    nav.append(el('span', { class: 'crumb-sep', text: '/' }))
    nav.append(
      el('button', {
        class: 'crumb' + (isLast ? ' current' : ''),
        text: part,
        title: target,
        onclick: () => navigate(target),
      })
    )
  })
  $('#path-input').value = path
}

function renderFiles() {
  const body = $('#file-body')
  clear(body)

  const hasSession = Boolean(state.session)
  const empty = $('#empty-state')
  const table = $('#file-table')

  if (!hasSession) {
    table.style.visibility = 'hidden'
    empty.hidden = false
    empty.querySelector('.empty-title').textContent = 'Pick a host to begin'
    empty.querySelector('.empty-text').textContent =
      'Hosts are read from your local ~/.ssh/config and log in silently with your ssh-agent and existing keys.'
    $('#btn-empty-add').hidden = false
    return
  }

  const entries = visibleEntries()
  table.style.visibility = 'visible'
  empty.hidden = entries.length > 0
  if (!entries.length) {
    empty.querySelector('.empty-title').textContent = 'Empty directory'
    empty.querySelector('.empty-text').textContent = 'Nothing here yet. Drop files onto the window or use Upload.'
    $('#btn-empty-add').hidden = true
  }

  for (const [index, entry] of entries.entries()) {
    const kind = fileKind(entry)
    const selected = state.selection.has(entry.path)
    const tr = el('tr', {
      class: `${entry.isDir ? 'row-dir' : ''}${selected ? ' selected' : ''}`,
      dataset: { path: entry.path },
      draggable: 'false',
    })

    const nameCell = el(
      'div',
      { class: 'name-cell' },
      el('span', { class: `name-icon ${kind}`, text: ICONS[kind] || ICONS.file }),
      el('span', { class: 'name-text', text: entry.name })
    )
    if (entry.isSymlink && entry.target) nameCell.append(el('span', { class: 'name-target', text: `→ ${entry.target}` }))

    tr.append(
      el('td', {}, nameCell),
      el('td', { class: 'size-cell', text: entry.isDir ? '—' : formatSize(entry.size) }),
      el('td', { class: 'time-cell', text: formatDate(entry.modTime) }),
      el('td', { class: 'perm-cell', text: formatPerm(entry.perm || 0, entry.isDir) })
    )

    tr.addEventListener('click', (event) => onRowClick(entry, index, event))
    tr.addEventListener('dblclick', () => openEntry(entry))
    tr.addEventListener('contextmenu', (event) => {
      event.preventDefault()
      if (!state.selection.has(entry.path)) selectOnly(entry, index)
      showContextMenu(event.clientX, event.clientY)
    })
    body.append(tr)
  }

  renderStatus()
}

function onRowClick(entry, index, event) {
  if (event.shiftKey && state.anchorIndex >= 0) {
    const entries = visibleEntries()
    const [from, to] = [state.anchorIndex, index].sort((a, b) => a - b)
    state.selection.clear()
    for (let i = from; i <= to; i++) state.selection.add(entries[i].path)
  } else if (event.metaKey || event.ctrlKey) {
    if (state.selection.has(entry.path)) state.selection.delete(entry.path)
    else state.selection.add(entry.path)
    state.anchorIndex = index
  } else {
    selectOnly(entry, index)
  }
  updateSelectionClasses()
  renderStatus()
}

function selectOnly(entry, index) {
  state.selection.clear()
  state.selection.add(entry.path)
  state.anchorIndex = index
  updateSelectionClasses()
}

function updateSelectionClasses() {
  for (const tr of $('#file-body').children) {
    tr.classList.toggle('selected', state.selection.has(tr.dataset.path))
  }
}

function selectedEntries() {
  return visibleEntries().filter((entry) => state.selection.has(entry.path))
}

function openEntry(entry) {
  if (entry.isDir) return navigate(entry.path)
  if (isImageEntry(entry) && entry.size <= IMAGE_PREVIEW_LIMIT) return previewImage(entry)
  openEditor(entry)
}

function selectAll() {
  if (!state.session) return
  state.selection = new Set(visibleEntries().map((entry) => entry.path))
  updateSelectionClasses()
  renderStatus()
}

// ---------------------------------------------------------------------------
// Preview / text editor / properties
// ---------------------------------------------------------------------------

const IMAGE_PREVIEW_LIMIT = 12 * 1024 * 1024
const EDITOR_READ_LIMIT = 8 * 1024 * 1024
const TAB_WIDTH = 2
let editorSeq = 0

function isImageEntry(entry) {
  return IMAGE_EXT.has(extension(entry.name))
}

function closeButton(modal) {
  return el('button', { class: 'btn', text: 'Close', onclick: () => modal.close() })
}

function downloadButton(entry) {
  return el('button', { class: 'btn primary', text: 'Download', onclick: () => downloadEntries([entry]) })
}

async function previewImage(entry) {
  if (!state.session) return
  let objectUrl = ''
  const modal = openModal({
    title: entry.name,
    subtitle: `${formatSize(entry.size)} · ${formatPerm(entry.perm || 0, false)}`,
    body: el('div', { class: 'muted', text: 'loading image…' }),
    wide: true,
    onClose: () => {
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    },
  })

  try {
    const blob = await downloadBlob({ sessionId: state.session.id, path: entry.path })
    objectUrl = URL.createObjectURL(blob)
    modal.modal.replaceChild(
      el(
        'div',
        { class: 'modal-body preview-body' },
        el('div', { class: 'preview-image-wrap' }, el('img', { src: objectUrl, alt: entry.name }))
      ),
      modal.modal.querySelector('.modal-body')
    )
    modal.modal.append(el('div', { class: 'modal-footer' }, closeButton(modal), downloadButton(entry)))
  } catch (error) {
    toast(`Cannot open ${entry.name}: ${error.message}`, 'error')
    modal.close()
  }
}

function showBinaryNotice(entry, data) {
  const modal = openModal({
    title: entry.name,
    subtitle: `${formatSize(data.size)} · binary`,
    body: [
      el('div', { class: 'muted', text: 'This file contains binary data, so the text editor stays read-only.' }),
      el('dl', { class: 'props' },
        el('dt', { text: 'Path' }),
        el('dd', { text: entry.path }),
        el('dt', { text: 'Permissions' }),
        el('dd', { text: data.mode || formatPerm(entry.perm || 0, false) }),
        el('dt', { text: 'Modified' }),
        el('dd', { text: formatDate(data.modTime || entry.modTime) })
      ),
    ],
  })
  modal.modal.append(el('div', { class: 'modal-footer' }, closeButton(modal), downloadButton(entry)))
}

async function openEditor(entry) {
  if (!state.session) return
  const sessionId = state.session.id

  let data
  try {
    data = await backend.read(sessionId, entry.path, EDITOR_READ_LIMIT)
  } catch (error) {
    toast(`Cannot open ${entry.name}: ${error.message}`, 'error')
    return
  }
  if (data.binary) {
    showBinaryNotice(entry, data)
    return
  }

  let saved = data.text || ''
  let dirty = false
  let saving = false
  let gutterLines = 0

  const gutter = el('pre', { class: 'editor-gutter', 'aria-hidden': 'true' })
  const input = el('textarea', {
    class: 'editor-input',
    spellcheck: 'false',
    wrap: 'off',
    'aria-label': `Editing ${entry.name}`,
    readonly: data.editable ? undefined : true,
  })
  input.value = saved

  const shell = el('div', { class: `editor${data.editable ? '' : ' readonly'}` }, gutter, input)
  const position = el('span', { class: 'editor-pos', text: '1:1' })
  const dirtyMark = el('span', { class: 'editor-dirty' })
  const saveBtn = el('button', { class: 'btn primary', text: 'Save', disabled: true, title: 'Ctrl+S' })
  const wrapId = `editor-wrap-${++editorSeq}`
  const wrapBox = el('input', { type: 'checkbox', id: wrapId, class: 'editor-wrap-box' })

  const toolbar = el(
    'div',
    { class: 'editor-toolbar' },
    position,
    dirtyMark,
    el('span', { class: 'spacer' }),
    data.truncated
      ? el('span', { class: 'editor-note', text: `showing the first ${formatSize(EDITOR_READ_LIMIT)} of ${formatSize(data.size)} — read only` })
      : el('span', { class: 'editor-note', text: `${formatSize(data.size)} · ${data.mode}` }),
    el('label', { class: 'editor-wrap-label', for: wrapId }, wrapBox, el('span', { text: 'wrap' }))
  )

  const modal = openModal({
    title: entry.name,
    subtitle: entry.path,
    wide: true,
    modalClass: 'editor-modal',
    bodyClass: 'editor-body',
    body: el('div', { class: 'editor-stack' }, toolbar, shell),
    footer: [el('button', { class: 'btn', text: 'Close', onclick: () => modal.close() }), saveBtn],
    onBeforeClose: () => {
      if (!dirty) return true
      return confirmDialog(
        'Discard changes?',
        `${entry.name} has unsaved changes. Close the editor without saving?`,
        'Discard'
      )
    },
  })

  const countLines = (value) => {
    let lines = 1
    for (let i = 0; i < value.length; i++) if (value.charCodeAt(i) === 10) lines++
    return lines
  }

  const renderGutter = () => {
    const lines = countLines(input.value)
    if (lines === gutterLines) return
    gutterLines = lines
    let text = ''
    for (let i = 1; i <= lines; i++) text += i === lines ? String(i) : `${i}\n`
    gutter.textContent = text
    gutter.scrollTop = input.scrollTop
  }

  const renderPosition = () => {
    const upto = input.value.slice(0, input.selectionStart)
    const row = upto.split('\n').length
    const col = upto.length - upto.lastIndexOf('\n')
    position.textContent = `${row}:${col}`
  }

  const setDirty = (value) => {
    dirty = value
    dirtyMark.textContent = value ? '● unsaved' : ''
    saveBtn.disabled = !value || saving
  }

  const sync = () => {
    renderGutter()
    renderPosition()
  }

  const save = async () => {
    if (!dirty || saving) return
    saving = true
    saveBtn.disabled = true
    saveBtn.textContent = 'Saving…'
    try {
      const result = await backend.write(sessionId, entry.path, input.value)
      saved = input.value
      entry.size = result && typeof result.size === 'number' ? result.size : saved.length
      entry.modTime = new Date().toISOString()
      renderFiles()
      toast(`Saved ${entry.name}`, 'success', 1800)
    } catch (error) {
      toast(`Save failed: ${error.message}`, 'error')
    } finally {
      saving = false
      saveBtn.textContent = 'Save'
      setDirty(input.value !== saved)
    }
  }

  saveBtn.addEventListener('click', save)
  wrapBox.addEventListener('change', () => shell.classList.toggle('wrap', wrapBox.checked))
  input.addEventListener('scroll', () => {
    gutter.scrollTop = input.scrollTop
    gutter.scrollLeft = input.scrollLeft
  })
  input.addEventListener('input', () => {
    setDirty(input.value !== saved)
    sync()
  })
  for (const type of ['keyup', 'click', 'select']) input.addEventListener(type, renderPosition)
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Tab') {
      event.preventDefault()
      const start = input.selectionStart
      const end = input.selectionEnd
      input.setRangeText(' '.repeat(TAB_WIDTH), start, end, 'end')
      setDirty(input.value !== saved)
      sync()
      return
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
      event.preventDefault()
      event.stopPropagation()
      save()
    }
  })

  sync()
  input.focus()
  input.setSelectionRange(0, 0)
}

async function showProperties(entry) {
  let info = entry
  if (state.session) {
    try {
      info = { ...entry, ...(await backend.stat(state.session.id, entry.path)) }
    } catch {
      // fall back to the cached listing entry
    }
  }

  let type = 'file'
  if (info.isDir) type = 'folder'
  else if (info.isSymlink) type = `symbolic link${info.target ? ` → ${info.target}` : ''}`

  const rows = [
    ['Name', info.name],
    ['Path', info.path],
    ['Type', type],
    ['Size', info.isDir ? '—' : `${formatSize(info.size)} (${Number(info.size || 0).toLocaleString()} bytes)`],
    ['Modified', info.modTime ? formatDate(info.modTime) : '—'],
    ['Permissions', info.mode || formatPerm(info.perm || 0, info.isDir)],
  ]

  const grid = el('dl', { class: 'props' })
  for (const [key, value] of rows) {
    grid.append(el('dt', { text: key }), el('dd', { text: String(value) }))
  }

  const modal = openModal({
    title: 'Properties',
    subtitle: info.name,
    body: grid,
    footer: [
      el('button', { class: 'btn', text: 'Copy path', onclick: () => copyText(info.path, 'Path copied') }),
      el('button', { class: 'btn primary', text: 'Close', onclick: () => modal.close() }),
    ],
  })
}

async function copyText(text, message = 'Copied') {
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text)
      toast(message, 'success', 1600)
      return
    }
  } catch {
    /* fall through to the legacy path (file:// can deny the async API) */
  }
  const scratch = el('textarea', { class: 'clipboard-scratch', readonly: true })
  scratch.value = text
  document.body.append(scratch)
  scratch.select()
  let ok = false
  try {
    ok = document.execCommand('copy')
  } catch {
    ok = false
  }
  scratch.remove()
  if (ok) toast(message, 'success', 1600)
  else toast('Clipboard is not available', 'error', 4000)
}

// ---------------------------------------------------------------------------
// File operations
// ---------------------------------------------------------------------------

async function downloadEntries(entries) {
  if (!state.session) return
  for (const entry of entries) {
    if (entry.isDir) {
      toast('Directory download is not supported yet — open it and pick files.', 'error')
      continue
    }
    const transfer = addTransfer(entry.name, 'download')
    try {
      const blob = await downloadBlob({
        sessionId: state.session.id,
        path: entry.path,
        onProgress: (ratio) => updateTransfer(transfer, ratio),
      })
      finishTransfer(transfer, null)
      await saveBlob(blob, entry.name)
    } catch (error) {
      finishTransfer(transfer, error)
      toast(`Download failed: ${error.message}`, 'error')
    }
  }
}

async function saveBlob(blob, name) {
  const shell = window.sshExplorer
  if (shell && typeof shell.saveFile === 'function') {
    const buffer = new Uint8Array(await blob.arrayBuffer())
    const result = await shell.saveFile(name, buffer)
    if (result.canceled) return
    if (result.error) {
      toast(`Save failed: ${result.error}`, 'error')
      return
    }
    toast(`Saved to ${result.path}`, 'success')
    return
  }
  const url = URL.createObjectURL(blob)
  const link = el('a', { href: url, download: name })
  document.body.append(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 4000)
}

async function uploadFiles(files) {
  if (!state.session) {
    toast('Connect to a host first', 'error')
    return
  }
  const list = Array.from(files || [])
  if (!list.length) return
  for (const file of list) {
    const transfer = addTransfer(file.name, 'upload')
    try {
      const result = await uploadFile({
        sessionId: state.session.id,
        dir: state.path,
        file,
        overwrite: false,
        onProgress: (ratio) => updateTransfer(transfer, ratio),
      })
      finishTransfer(transfer, null)
      if (result && result.path) toast(`Uploaded ${file.name}`, 'success', 2600)
    } catch (error) {
      finishTransfer(transfer, error)
      if (error.status === 409) {
        const overwrite = await confirmDialog('File exists', `${file.name} already exists in this folder. Replace it?`, 'Replace')
        if (overwrite) {
          const retry = addTransfer(file.name, 'upload')
          try {
            await uploadFile({
              sessionId: state.session.id,
              dir: state.path,
              file,
              overwrite: true,
              onProgress: (ratio) => updateTransfer(retry, ratio),
            })
            finishTransfer(retry, null)
          } catch (retryError) {
            finishTransfer(retry, retryError)
            toast(`Upload failed: ${retryError.message}`, 'error')
          }
        }
      } else {
        toast(`Upload failed: ${error.message}`, 'error')
      }
    }
  }
  navigate(state.path)
}

async function refreshSilently() {
  if (!state.session) return
  try {
    const data = await backend.list(state.session.id, state.path)
    state.entries = data.entries || []
    const known = new Set(state.entries.map((entry) => entry.path))
    state.selection = new Set([...state.selection].filter((p) => known.has(p)))
    renderFiles()
    renderStatus()
  } catch (error) {
    toast(`Refresh failed: ${error.message}`, 'error')
  }
}

async function newFolder() {
  if (!state.session) return
  const name = await promptDialog({ title: 'New folder', label: 'Folder name', placeholder: 'logs', confirmLabel: 'Create' })
  if (!name) return
  try {
    await backend.mkdir(state.session.id, joinPath(state.path, name))
    toast(`Created ${name}`, 'success', 2500)
    await refreshSilently()
  } catch (error) {
    toast(error.message, 'error')
  }
}

async function createFile() {
  if (!state.session) return
  const name = await promptDialog({
    title: 'New file',
    label: 'File name',
    placeholder: 'notes.txt',
    confirmLabel: 'Create',
  })
  if (!name) return
  const target = joinPath(state.path, name)
  try {
    await backend.write(state.session.id, target, '')
    await refreshSilently()
    const entry = visibleEntries().find((item) => item.path === target)
    if (entry) openEditor(entry)
    else toast(`Created ${name}`, 'success', 2500)
  } catch (error) {
    toast(error.message, 'error')
  }
}

async function renameEntry(entry) {
  if (!state.session) return
  const name = await promptDialog({
    title: 'Rename',
    label: 'New name',
    value: entry.name,
    confirmLabel: 'Rename',
  })
  if (!name || name === entry.name) return
  try {
    await backend.rename(state.session.id, entry.path, name)
    toast(`Renamed to ${name}`, 'success', 2500)
    navigate(state.path)
  } catch (error) {
    toast(error.message, 'error')
  }
}

async function deleteEntries(entries) {
  if (!state.session || !entries.length) return
  const count = entries.length
  const label = count === 1 ? `"${entries[0].name}"` : `${count} items`
  const ok = await confirmDialog(
    'Delete',
    `Permanently delete ${label}? Directories are removed recursively.`,
    'Delete'
  )
  if (!ok) return
  try {
    const result = await backend.remove(
      state.session.id,
      entries.map((entry) => entry.path)
    )
    if (result.failures && result.failures.length) {
      toast(`${result.failures.length} item(s) could not be deleted: ${result.failures[0].error}`, 'error', 9000)
    } else {
      toast(`Deleted ${label}`, 'success', 2500)
    }
    navigate(state.path)
  } catch (error) {
    toast(error.message, 'error')
  }
}

// ---------------------------------------------------------------------------
// Context menu
// ---------------------------------------------------------------------------

function hideContextMenu() {
  const menu = $('#context-menu')
  if (menu.hidden) return
  menu.hidden = true
  clear(menu)
}

// mode: 'row' for a file/folder selection, 'background' for empty table space.
function showContextMenu(x, y, mode = 'row') {
  const menu = $('#context-menu')
  clear(menu)

  let entries = mode === 'row' ? selectedEntries() : []
  if (mode === 'row' && entries.length === 0) mode = 'background'

  const groups = [[]]
  const group = () => groups[groups.length - 1]
  const item = (label, { shortcut = '', action = null, danger = false, disabled = false } = {}) => {
    group().push({ label, shortcut, action, danger, disabled })
  }
  const sep = () => {
    if (group().length) groups.push([])
  }

  if (mode === 'row') {
    const single = entries.length === 1 ? entries[0] : null
    const files = entries.filter((entry) => !entry.isDir)

    if (single) {
      if (single.isDir) item('Open', { shortcut: 'Enter', action: () => navigate(single.path) })
      else if (isImageEntry(single) && single.size <= IMAGE_PREVIEW_LIMIT)
        item('View image', { shortcut: 'Enter', action: () => previewImage(single) })
      else item('Edit', { shortcut: 'Enter', action: () => openEditor(single) })

      if (!single.isDir) item('Download', { action: () => downloadEntries([single]) })
      sep()
      item('Rename…', { shortcut: 'F2', action: () => renameEntry(single) })
      item('Copy path', { action: () => copyText(single.path, 'Path copied') })
      item('Copy name', { action: () => copyText(single.name, 'Name copied') })
      sep()
      item('Properties', { shortcut: 'Alt+Enter', action: () => showProperties(single) })
      sep()
      item('Delete', { shortcut: 'Del', danger: true, action: () => deleteEntries(entries) })
    } else {
      item(`Download ${files.length} file${files.length === 1 ? '' : 's'}`, {
        disabled: files.length === 0,
        action: () => downloadEntries(files),
      })
      sep()
      item(`Copy ${entries.length} paths`, { action: () => copyText(entries.map((e) => e.path).join('\n'), 'Paths copied') })
      item('Copy names', { action: () => copyText(entries.map((e) => e.name).join('\n'), 'Names copied') })
      sep()
      item(`Delete ${entries.length} items`, { shortcut: 'Del', danger: true, action: () => deleteEntries(entries) })
    }
  } else {
    const connected = Boolean(state.session)
    item('New folder…', { shortcut: 'Ctrl+Shift+N', disabled: !connected, action: newFolder })
    item('New file…', { disabled: !connected, action: createFile })
    item('Upload files…', { shortcut: 'Ctrl+U', disabled: !connected, action: () => $('#file-input').click() })
    sep()
    item('Refresh', { shortcut: 'F5', action: () => (connected ? refreshSilently() : refreshHosts()) })
    item('Select all', { shortcut: 'Ctrl+A', disabled: !connected || visibleEntries().length === 0, action: selectAll })
    sep()
    item('Properties', {
      disabled: !connected,
      action: () => showProperties({ name: state.path, path: state.path, isDir: true, size: 0, perm: 0 }),
    })
  }

  for (const items of groups) {
    if (!items.length) continue
    if (menu.childNodes.length) menu.append(el('hr'))
    for (const entry of items) {
      menu.append(
        el(
          'button',
          {
            class: entry.danger ? 'danger' : '',
            disabled: entry.disabled,
            onclick: () => {
              hideContextMenu()
              if (!entry.disabled && entry.action) entry.action()
            },
          },
          el('span', { text: entry.label }),
          entry.shortcut ? el('span', { class: 'kbd', text: entry.shortcut }) : null
        )
      )
    }
  }

  if (!menu.childNodes.length) return
  menu.hidden = false
  const rect = menu.getBoundingClientRect()
  const left = Math.min(x, window.innerWidth - rect.width - 8)
  const top = Math.min(y, window.innerHeight - rect.height - 8)
  menu.style.left = `${Math.max(8, left)}px`
  menu.style.top = `${Math.max(8, top)}px`
}

// ---------------------------------------------------------------------------
// Status bar
// ---------------------------------------------------------------------------

function renderStatus() {
  const entries = state.session ? visibleEntries() : []
  const dirs = entries.filter((entry) => entry.isDir).length
  const files = entries.length - dirs
  $('#status-items').textContent = state.session
    ? `${files} file${files === 1 ? '' : 's'}, ${dirs} folder${dirs === 1 ? '' : 's'}`
    : 'not connected'

  const selected = selectedEntries()
  if (!selected.length) {
    $('#status-selection').textContent = 'no selection'
  } else if (selected.length === 1) {
    const entry = selected[0]
    $('#status-selection').textContent = `${entry.name} · ${entry.isDir ? 'folder' : formatSize(entry.size)}`
  } else {
    const total = selected.reduce((sum, entry) => sum + (entry.isDir ? 0 : entry.size), 0)
    $('#status-selection').textContent = `${selected.length} selected · ${formatSize(total)}`
  }

  const active = state.transfers.size
  $('#status-transfer').textContent = active ? `${active} transfer${active === 1 ? '' : 's'} active` : 'idle'

  for (const th of document.querySelectorAll('.file-table thead th')) {
    th.classList.toggle('sorted', th.dataset.sort === state.sort.key)
    if (th.dataset.sort === state.sort.key) {
      th.dataset.dir = state.sort.dir === 1 ? 'asc' : 'desc'
    } else {
      delete th.dataset.dir
    }
  }

  const cfg = state.cfg
  $('#status-backend').textContent = cfg ? `ssh-explorer ${cfg.backendVersion} · ${cfg.platform}/${cfg.arch}` : 'backend'
}

// ---------------------------------------------------------------------------
// Keyboard + drag & drop
// ---------------------------------------------------------------------------

function setupKeyboard() {
  document.addEventListener('keydown', (event) => {
    if (topModal()) return
    const inField = ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement && document.activeElement.tagName)

    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'n' && !event.shiftKey) {
      event.preventDefault()
      openHostForm({})
      return
    }
    if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === 'n') {
      event.preventDefault()
      newFolder()
      return
    }
    if (event.key === 'F5') {
      event.preventDefault()
      if (state.session) refreshSilently()
      else refreshHosts()
      return
    }
    if (inField) return

    if (event.key === 'Escape') {
      hideContextMenu()
      return
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'a' && state.session) {
      event.preventDefault()
      selectAll()
      return
    }
    if ((event.ctrlKey || event.metaKey) && !event.shiftKey && event.key.toLowerCase() === 'u' && state.session) {
      event.preventDefault()
      $('#file-input').click()
      return
    }
    if (!state.session) return

    if (event.altKey && event.key === 'Enter') {
      const entries = selectedEntries()
      if (entries.length === 1) {
        event.preventDefault()
        showProperties(entries[0])
      }
      return
    }
    if ((event.ctrlKey || event.metaKey) && !event.shiftKey && event.key.toLowerCase() === 'e') {
      const entries = selectedEntries()
      if (entries.length === 1 && !entries[0].isDir) {
        event.preventDefault()
        openEditor(entries[0])
      }
      return
    }

    if (event.key === 'Delete' || (event.key === 'Backspace' && (event.metaKey || event.ctrlKey))) {
      event.preventDefault()
      const entries = selectedEntries()
      if (entries.length) deleteEntries(entries)
      return
    }
    if (event.key === 'F2') {
      const entries = selectedEntries()
      if (entries.length === 1) renameEntry(entries[0])
      return
    }
    if (event.key === 'Enter') {
      const entries = selectedEntries()
      if (entries.length === 1) openEntry(entries[0])
      return
    }
    if (event.key === 'Backspace' || (event.altKey && event.key === 'ArrowUp')) {
      event.preventDefault()
      const parent = parentOf(state.path)
      if (parent) navigate(parent)
      return
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const entries = visibleEntries()
      if (!entries.length) return
      const current = state.anchorIndex
      let next = current < 0 ? 0 : current + (event.key === 'ArrowDown' ? 1 : -1)
      next = Math.max(0, Math.min(entries.length - 1, next))
      selectOnly(entries[next], next)
      renderStatus()
      const row = $('#file-body').children[next]
      if (row) row.scrollIntoView({ block: 'nearest' })
    }
  })

  window.addEventListener('blur', hideContextMenu)
  window.addEventListener('resize', hideContextMenu)
  document.addEventListener('click', (event) => {
    if (!event.target.closest('#context-menu')) hideContextMenu()
  })
  $('#table-wrap').addEventListener('scroll', hideContextMenu, { passive: true })
  // Right-clicking anywhere that is not a data row opens the folder menu.
  $('#table-wrap').addEventListener('contextmenu', (event) => {
    if (event.target.closest('#file-body tr')) return
    event.preventDefault()
    if (!state.session) return
    showContextMenu(event.clientX, event.clientY, 'background')
  })
}

function setupDragAndDrop() {
  const overlay = $('#drop-overlay')
  let depth = 0

  window.addEventListener('dragenter', (event) => {
    if (!state.session) return
    if (!Array.from(event.dataTransfer.types || []).includes('Files')) return
    depth++
    overlay.classList.add('visible')
  })
  window.addEventListener('dragover', (event) => {
    if (state.session) event.preventDefault()
  })
  window.addEventListener('dragleave', () => {
    depth = Math.max(0, depth - 1)
    if (depth === 0) overlay.classList.remove('visible')
  })
  window.addEventListener('drop', (event) => {
    if (!state.session) return
    event.preventDefault()
    depth = 0
    overlay.classList.remove('visible')
    if (event.dataTransfer.files && event.dataTransfer.files.length) uploadFiles(event.dataTransfer.files)
  })
}

// ---------------------------------------------------------------------------
// Wiring
// ---------------------------------------------------------------------------

function setupControls() {
  $('#btn-add-host').addEventListener('click', () => openHostForm({}))
  $('#btn-empty-add').addEventListener('click', () => openHostForm({}))
  $('#btn-reload-hosts').addEventListener('click', async () => {
    await refreshHosts()
    toast('ssh config reloaded', 'success', 1800)
  })
  $('#host-search').addEventListener('input', (event) => {
    state.filter = event.target.value.trim()
    renderHosts()
  })

  const refresh = () => {
    if (state.session) navigate(state.path)
    else refreshHosts()
  }
  $('#btn-refresh').addEventListener('click', refresh)
  $('#btn-up').addEventListener('click', () => {
    const parent = parentOf(state.path)
    if (parent) navigate(parent)
  })
  $('#btn-mkdir').addEventListener('click', newFolder)
  $('#btn-disconnect').addEventListener('click', () => disconnect())
  $('#btn-upload').addEventListener('click', () => $('#file-input').click())
  $('#file-input').addEventListener('change', async (event) => {
    const files = event.target.files
    event.target.value = ''
    await uploadFiles(files)
  })

  const hiddenToggle = $('#toggle-hidden')
  hiddenToggle.checked = state.showHidden
  hiddenToggle.addEventListener('change', () => {
    state.showHidden = hiddenToggle.checked
    localStorage.setItem('sshx.showHidden', state.showHidden ? '1' : '0')
    renderFiles()
    renderStatus()
  })

  for (const th of document.querySelectorAll('.file-table thead th')) {
    th.addEventListener('click', () => {
      const key = th.dataset.sort
      if (state.sort.key === key) state.sort.dir *= -1
      else state.sort = { key, dir: 1 }
      renderFiles()
      renderStatus()
    })
  }

  $('#path-form').addEventListener('submit', (event) => {
    event.preventDefault()
    const value = $('#path-input').value.trim()
    if (value) navigate(value)
  })
  $('#path-input').addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.target.value = state.path
      event.target.blur()
    }
  })

  $('#btn-up').disabled = true
  $('#btn-refresh').disabled = true
  $('#btn-mkdir').disabled = true
  $('#btn-upload').disabled = true
  $('#btn-disconnect').disabled = true
}

async function boot() {
  setupControls()
  setupKeyboard()
  setupDragAndDrop()

  try {
    state.cfg = await initConfig()
  } catch (error) {
    toast(`Startup failed: ${error.message}`, 'error', 20000)
    return
  }

  renderConn()
  renderCrumbs()
  renderFiles()
  renderStatus()
  await refreshHosts({ silent: true })

  try {
    const health = await backend.health()
    state.cfg = { ...state.cfg, ...health }
    renderStatus()
  } catch (error) {
    toast(`Backend health check failed: ${error.message}`, 'error', 12000)
  }

  const last = state.lastHostAlias
  if (last) {
    const host = state.hosts.find((h) => h.alias === last)
    if (host) {
      state.hostBusy = host.alias
      renderHosts()
      try {
        const data = await backend.connect({ alias: host.alias })
        applySession(data.session)
        toast(`Reconnected to ${host.alias}`, 'success', 2200)
      } catch (error) {
        toast(`Silent login to ${host.alias} failed: ${error.message}`, 'error', 10000)
        localStorage.removeItem('sshx.lastHost')
        state.lastHostAlias = ''
      } finally {
        state.hostBusy = null
        renderHosts()
      }
    }
  }
}

boot()
