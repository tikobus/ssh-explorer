// SSH Explorer renderer. Plain ES modules - no bundler, no build step.
import { initConfig, backend, uploadFile, downloadBlob } from './api.js'
import { t, getLang, setLang, initI18n, applyStaticTranslations, LANGS } from './i18n.js'
import { initTheme, getTheme, getMode, getFx, setTheme, setMode, setFx, onThemeChange, themeLabel, THEMES } from './theme.js'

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
  const pct = el('span', {
    class: 'transfer-pct',
    text: kind === 'upload' ? t('transfer.uploading') : t('transfer.download'),
  })
  const status = el('div', { class: 'transfer-status', text: t('transfer.starting') })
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
  transfer.status.textContent =
    transfer.kind === 'upload' ? t('transfer.uploadingEllipsis') : t('transfer.downloadingEllipsis')
}

function finishTransfer(transfer, error) {
  transfer.node.classList.add(error ? 'error' : 'done')
  if (error) {
    transfer.bar.style.width = '100%'
    transfer.status.textContent = String(error.message || error)
    transfer.pct.textContent = t('transfer.failed')
  } else {
    transfer.bar.style.width = '100%'
    transfer.status.textContent = t('transfer.done')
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
    el('button', { class: 'icon-btn', title: t('common.close'), text: '×', onclick: () => close() })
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

function confirmDialog(title, message, confirmLabel = t('common.delete')) {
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
        text: t('common.cancel'),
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

function promptDialog({ title, label, value = '', placeholder = '', confirmLabel = t('dialog.ok'), hint }) {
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
        text: t('common.cancel'),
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
    toast(t('hosts.readError', { error: error.message }), 'error', 9000)
  }
}

function renderHostMeta() {
  $('#brand-sub').textContent = state.configPath || '~/.ssh/config'
  const meta = $('#sidebar-meta')
  const knownHosts = state.knownHostsPath || t('hosts.noKnownHosts')
  meta.textContent = t(state.hosts.length === 1 ? 'hosts.metaOne' : 'hosts.meta', {
    count: state.hosts.length,
    knownHosts,
  })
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
        { class: 'host-group-label', text: state.filter ? t('hosts.noMatchTitle') : t('hosts.emptyTitle') },
        el('div', {
          class: 'sidebar-meta',
          style: 'text-transform:none;letter-spacing:0;padding-top:6px',
          text: state.filter
            ? t('hosts.noMatchText')
            : t('hosts.emptyText', { path: state.configPath }),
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

  section(t('hosts.sectionSaved'), saved)
  section(t('hosts.sectionConfig'), fromConfig)
}

function hostRow(host) {
  const active = Boolean(state.session && state.session.alias === host.alias)
  const connecting = state.hostBusy === host.alias
  const target = `${host.user || state.defaultUser || t('hosts.defaultUser')}@${host.hostName || host.alias}:${host.port || 22}`
  const status = active ? t('hosts.connected') : connecting ? t('hosts.connecting') : ''

  const row = el('button', {
    class: `host-item${active ? ' active' : ''}${connecting ? ' connecting' : ''}`,
    title: status ? `${host.note || target} · ${status}` : host.note || target,
    role: 'option',
    'aria-selected': active ? 'true' : 'false',
    onclick: () => connectHost(host),
  })

  // A live dot on the avatar: green when the session is up, amber while dialling.
  const avatar = el('div', { class: 'host-avatar', text: (host.alias || '?').slice(0, 1).toUpperCase() })
  if (active || connecting) {
    avatar.append(
      el('span', {
        class: 'host-dot',
        'data-state': active ? 'connected' : 'connecting',
        'aria-hidden': 'true',
      })
    )
  }

  row.append(
    avatar,
    el(
      'div',
      { class: 'host-body' },
      el('div', { class: 'host-alias', text: host.alias }),
      el('div', { class: 'host-target', text: connecting ? t('hosts.connecting') : target })
    )
  )

  if (status) row.append(el('span', { class: 'sr-only', text: status }))
  if (host.proxyJump) row.append(el('span', { class: 'host-badge', text: t('hosts.badgeJump') }))
  else if (host.source === 'custom') row.append(el('span', { class: 'host-badge', text: t('hosts.badgeSaved') }))

  if (host.source === 'custom') {
    row.append(
      el('span', {
        class: 'host-delete',
        title: t('hosts.removeTitle'),
        role: 'button',
        text: '×',
        onclick: async (event) => {
          event.stopPropagation()
          const ok = await confirmDialog(
            t('hosts.removeConfirmTitle'),
            t('hosts.removeConfirmBody', { alias: host.alias }),
            t('hosts.removeAction')
          )
          if (!ok) return
          try {
            await backend.deleteHost(host.alias)
            if (state.session && state.session.alias === host.alias) await disconnect({ keepPath: true })
            toast(t('hosts.removed', { alias: host.alias }), 'success')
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

  const aliasInput = text('alias', t('hostForm.aliasPlaceholder'))
  const hostInput = text('hostName', t('hostForm.hostNamePlaceholder'))
  const userInput = text('user', state.defaultUser || t('hostForm.userPlaceholder'))
  const portInput = el('input', { type: 'number', value: String(values.port), min: '1', max: '65535' })
  const identityInput = text('identityFile', t('hostForm.identityPlaceholder'))
  const jumpInput = text('proxyJump', t('hostForm.proxyJumpPlaceholder'))
  const noteInput = text('note', t('hostForm.notePlaceholder'))
  const passInput = el('input', { type: 'password', placeholder: t('hostForm.passphrasePlaceholder'), autocomplete: 'off' })

  const body = el(
    'div',
    { style: 'display:flex;flex-direction:column;gap:12px' },
    el(
      'div',
      { class: 'field-row' },
      field('alias', t('hostForm.alias'), aliasInput, t('hostForm.aliasHint')),
      field('port', t('hostForm.port'), portInput)
    ),
    field('hostName', t('hostForm.hostName'), hostInput, t('hostForm.hostNameHint')),
    field('user', t('hostForm.user'), userInput),
    field('identityFile', t('hostForm.identityFile'), identityInput, t('hostForm.identityHint')),
    field('proxyJump', t('hostForm.proxyJump'), jumpInput, t('hostForm.proxyJumpHint')),
    field('note', t('hostForm.note'), noteInput),
    field('passphrase', t('hostForm.passphrase'), passInput, t('hostForm.passphraseHint'))
  )

  const submit = async () => {
    const alias = aliasInput.value.trim()
    const hostName = hostInput.value.trim()
    if (!alias) {
      aliasInput.focus()
      toast(t('hostForm.aliasRequired'), 'error')
      return
    }
    if (!hostName) {
      hostInput.focus()
      toast(t('hostForm.hostNameRequired'), 'error')
      return
    }
    const port = Number(portInput.value)
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      portInput.focus()
      toast(t('hostForm.portRange'), 'error')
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
      toast(t('hostForm.saved', { alias }), 'success')
      const host = state.hosts.find((h) => h.alias === alias)
      if (host && prefill.connectAfter !== false) connectHost(host)
    } catch (error) {
      toast(error.message, 'error')
    }
  }

  const footer = [
    el('button', { class: 'btn', text: t('common.cancel'), onclick: () => modal.close() }),
    el('button', {
      class: 'btn primary',
      text: isEdit ? t('common.save') : t('hostForm.saveConnect'),
      onclick: submit,
    }),
  ]

  const modal = openModal({
    title: isEdit ? t('hostForm.titleEdit', { alias: prefill.alias }) : t('hostForm.titleNew'),
    subtitle: t('hostForm.subtitle'),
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
    toast(t('hosts.connectError', { alias: host.alias, error: error.message }), 'error', 11000)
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
    label.textContent = t('conn.notConnected')
    return
  }
  const s = state.session
  dot.classList.add('online')
  clear(label)
  label.append(
    el('strong', { text: s.alias }),
    ` — ${s.user}@${s.hostName}:${s.port}`,
    el('span', {
      class: 'muted',
      text: `  ·  ${(s.authUsed || []).join(', ') || t('conn.authenticated')}`,
    })
  )
  label.title = t('conn.targetTitle', {
    alias: s.alias,
    target: `${s.user}@${s.hostName}:${s.port}`,
    time: formatDate(s.connectedAt),
    auth: (s.authUsed || []).join(', '),
  })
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
    toast(t('session.listError', { path: dir, error: error.message }), 'error', 9000)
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
    empty.querySelector('.empty-title').textContent = t('empty.title')
    empty.querySelector('.empty-text').textContent = t('empty.text')
    $('#btn-empty-add').hidden = false
    return
  }

  const entries = visibleEntries()
  table.style.visibility = 'visible'
  empty.hidden = entries.length > 0
  if (!entries.length) {
    empty.querySelector('.empty-title').textContent = t('empty.directoryTitle')
    empty.querySelector('.empty-text').textContent = t('empty.directoryText')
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
  return el('button', { class: 'btn', text: t('common.close'), onclick: () => modal.close() })
}

function downloadButton(entry) {
  return el('button', { class: 'btn primary', text: t('common.download'), onclick: () => downloadEntries([entry]) })
}

async function previewImage(entry) {
  if (!state.session) return
  let objectUrl = ''
  const modal = openModal({
    title: entry.name,
    subtitle: `${formatSize(entry.size)} · ${formatPerm(entry.perm || 0, false)}`,
    body: el('div', { class: 'muted', text: t('editor.loadingImage') }),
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
    toast(t('editor.loadFailed', { name: entry.name, error: error.message }), 'error')
    modal.close()
  }
}

function showBinaryNotice(entry, data) {
  const modal = openModal({
    title: entry.name,
    subtitle: `${formatSize(data.size)} · ${t('editor.binaryTag')}`,
    body: [
      el('div', { class: 'muted', text: t('editor.binaryNotice') }),
      el('dl', { class: 'props' },
        el('dt', { text: t('props.path') }),
        el('dd', { text: entry.path }),
        el('dt', { text: t('props.permissions') }),
        el('dd', { text: data.mode || formatPerm(entry.perm || 0, false) }),
        el('dt', { text: t('props.modified') }),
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
    toast(t('editor.loadFailed', { name: entry.name, error: error.message }), 'error')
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
    'aria-label': t('editor.aria', { name: entry.name }),
    readonly: data.editable ? undefined : true,
  })
  input.value = saved

  const shell = el('div', { class: `editor${data.editable ? '' : ' readonly'}` }, gutter, input)
  const position = el('span', { class: 'editor-pos', text: '1:1' })
  const dirtyMark = el('span', { class: 'editor-dirty' })
  const saveBtn = el('button', { class: 'btn primary', text: t('common.save'), disabled: true, title: 'Ctrl+S' })
  const wrapId = `editor-wrap-${++editorSeq}`
  const wrapBox = el('input', { type: 'checkbox', id: wrapId, class: 'editor-wrap-box' })

  const toolbar = el(
    'div',
    { class: 'editor-toolbar' },
    position,
    dirtyMark,
    el('span', { class: 'spacer' }),
    data.truncated
      ? el('span', {
          class: 'editor-note',
          text: t('editor.truncated', {
            limit: formatSize(EDITOR_READ_LIMIT),
            size: formatSize(data.size),
          }),
        })
      : el('span', { class: 'editor-note', text: t('editor.meta', { size: formatSize(data.size), mode: data.mode }) }),
    el('label', { class: 'editor-wrap-label', for: wrapId }, wrapBox, el('span', { text: t('editor.wrap') }))
  )

  const modal = openModal({
    title: entry.name,
    subtitle: entry.path,
    wide: true,
    modalClass: 'editor-modal',
    bodyClass: 'editor-body',
    body: el('div', { class: 'editor-stack' }, toolbar, shell),
    footer: [el('button', { class: 'btn', text: t('common.close'), onclick: () => modal.close() }), saveBtn],
    onBeforeClose: () => {
      if (!dirty) return true
      return confirmDialog(
        t('editor.discardTitle'),
        t('editor.discardBody', { name: entry.name }),
        t('editor.discardAction')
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
    dirtyMark.textContent = value ? t('editor.dirty') : ''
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
    saveBtn.textContent = t('common.saving')
    try {
      const result = await backend.write(sessionId, entry.path, input.value)
      saved = input.value
      entry.size = result && typeof result.size === 'number' ? result.size : saved.length
      entry.modTime = new Date().toISOString()
      renderFiles()
      toast(t('editor.saved', { name: entry.name }), 'success', 1800)
    } catch (error) {
      toast(t('editor.saveFailed', { error: error.message }), 'error')
    } finally {
      saving = false
      saveBtn.textContent = t('common.save')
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

  let type = t('props.typeFile')
  if (info.isDir) type = t('props.typeFolder')
  else if (info.isSymlink)
    type = info.target ? t('props.typeLinkTarget', { target: info.target }) : t('props.typeLink')

  const rows = [
    [t('props.name'), info.name],
    [t('props.path'), info.path],
    [t('props.type'), type],
    [
      t('props.size'),
      info.isDir
        ? '—'
        : t('props.sizeValue', {
            size: formatSize(info.size),
            bytes: Number(info.size || 0).toLocaleString(),
          }),
    ],
    [t('props.modified'), info.modTime ? formatDate(info.modTime) : '—'],
    [t('props.permissions'), info.mode || formatPerm(info.perm || 0, info.isDir)],
  ]

  const grid = el('dl', { class: 'props' })
  for (const [key, value] of rows) {
    grid.append(el('dt', { text: key }), el('dd', { text: String(value) }))
  }

  const modal = openModal({
    title: t('props.title'),
    subtitle: info.name,
    body: grid,
    footer: [
      el('button', {
        class: 'btn',
        text: t('props.copyPath'),
        onclick: () => copyText(info.path, t('props.pathCopied')),
      }),
      el('button', { class: 'btn primary', text: t('common.close'), onclick: () => modal.close() }),
    ],
  })
}

async function copyText(text, message = t('common.copied')) {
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
  else toast(t('clipboard.unavailable'), 'error', 4000)
}

// ---------------------------------------------------------------------------
// File operations
// ---------------------------------------------------------------------------

async function downloadEntries(entries) {
  if (!state.session) return
  for (const entry of entries) {
    if (entry.isDir) {
      toast(t('download.dirUnsupported'), 'error')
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
      toast(t('download.failed', { error: error.message }), 'error')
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
      toast(t('download.saveFailed', { error: result.error }), 'error')
      return
    }
    toast(t('download.savedTo', { path: result.path }), 'success')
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
    toast(t('upload.connectFirst'), 'error')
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
      if (result && result.path) toast(t('upload.uploaded', { name: file.name }), 'success', 2600)
    } catch (error) {
      finishTransfer(transfer, error)
      if (error.status === 409) {
        const overwrite = await confirmDialog(
          t('upload.existsTitle'),
          t('upload.existsBody', { name: file.name }),
          t('upload.replace')
        )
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
            toast(t('upload.failed', { error: retryError.message }), 'error')
          }
        }
      } else {
        toast(t('upload.failed', { error: error.message }), 'error')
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
    toast(t('refresh.failed', { error: error.message }), 'error')
  }
}

async function newFolder() {
  if (!state.session) return
  const name = await promptDialog({
    title: t('folder.title'),
    label: t('folder.label'),
    placeholder: t('folder.placeholder'),
    confirmLabel: t('folder.create'),
  })
  if (!name) return
  try {
    await backend.mkdir(state.session.id, joinPath(state.path, name))
    toast(t('folder.created', { name }), 'success', 2500)
    await refreshSilently()
  } catch (error) {
    toast(error.message, 'error')
  }
}

async function createFile() {
  if (!state.session) return
  const name = await promptDialog({
    title: t('file.title'),
    label: t('file.label'),
    placeholder: t('file.placeholder'),
    confirmLabel: t('common.create'),
  })
  if (!name) return
  const target = joinPath(state.path, name)
  try {
    await backend.write(state.session.id, target, '')
    await refreshSilently()
    const entry = visibleEntries().find((item) => item.path === target)
    if (entry) openEditor(entry)
    else toast(t('file.created', { name }), 'success', 2500)
  } catch (error) {
    toast(error.message, 'error')
  }
}

async function renameEntry(entry) {
  if (!state.session) return
  const name = await promptDialog({
    title: t('rename.title'),
    label: t('rename.label'),
    value: entry.name,
    confirmLabel: t('rename.action'),
  })
  if (!name || name === entry.name) return
  try {
    await backend.rename(state.session.id, entry.path, name)
    toast(t('rename.done', { name }), 'success', 2500)
    navigate(state.path)
  } catch (error) {
    toast(error.message, 'error')
  }
}

async function deleteEntries(entries) {
  if (!state.session || !entries.length) return
  const count = entries.length
  const ok = await confirmDialog(
    t('delete.title'),
    count === 1 ? t('delete.confirmOne', { name: entries[0].name }) : t('delete.confirmMany', { count }),
    t('common.delete')
  )
  if (!ok) return
  try {
    const result = await backend.remove(
      state.session.id,
      entries.map((entry) => entry.path)
    )
    if (result.failures && result.failures.length) {
      toast(
        t('delete.partial', { count: result.failures.length, error: result.failures[0].error }),
        'error',
        9000
      )
    } else {
      toast(
        count === 1 ? t('delete.doneOne', { name: entries[0].name }) : t('delete.doneMany', { count }),
        'success',
        2500
      )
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
      if (single.isDir)
        item(t('menu.open'), { shortcut: t('shortcut.enter'), action: () => navigate(single.path) })
      else if (isImageEntry(single) && single.size <= IMAGE_PREVIEW_LIMIT)
        item(t('menu.viewImage'), { shortcut: t('shortcut.enter'), action: () => previewImage(single) })
      else item(t('menu.edit'), { shortcut: t('shortcut.enter'), action: () => openEditor(single) })

      if (!single.isDir) item(t('menu.download'), { action: () => downloadEntries([single]) })
      sep()
      item(t('menu.rename'), { shortcut: t('shortcut.f2'), action: () => renameEntry(single) })
      item(t('menu.copyPath'), { action: () => copyText(single.path, t('menu.pathCopied')) })
      item(t('menu.copyName'), { action: () => copyText(single.name, t('menu.nameCopied')) })
      sep()
      item(t('menu.properties'), { shortcut: t('shortcut.altEnter'), action: () => showProperties(single) })
      sep()
      item(t('menu.delete'), { shortcut: t('shortcut.del'), danger: true, action: () => deleteEntries(entries) })
    } else {
      item(t(files.length === 1 ? 'menu.downloadManyOne' : 'menu.downloadMany', { count: files.length }), {
        disabled: files.length === 0,
        action: () => downloadEntries(files),
      })
      sep()
      item(t('menu.copyPaths', { count: entries.length }), {
        action: () => copyText(entries.map((e) => e.path).join('\n'), t('menu.pathCopied')),
      })
      item(t('menu.copyNames'), {
        action: () => copyText(entries.map((e) => e.name).join('\n'), t('menu.nameCopied')),
      })
      sep()
      item(t('menu.deleteMany', { count: entries.length }), {
        shortcut: t('shortcut.del'),
        danger: true,
        action: () => deleteEntries(entries),
      })
    }
  } else {
    const connected = Boolean(state.session)
    item(t('menu.newFolder'), { shortcut: t('shortcut.ctrlShiftN'), disabled: !connected, action: newFolder })
    item(t('menu.newFile'), { disabled: !connected, action: createFile })
    item(t('menu.upload'), {
      shortcut: t('shortcut.ctrlU'),
      disabled: !connected,
      action: () => $('#file-input').click(),
    })
    sep()
    item(t('menu.refresh'), {
      shortcut: t('shortcut.f5'),
      action: () => (connected ? refreshSilently() : refreshHosts()),
    })
    item(t('menu.selectAll'), {
      shortcut: t('shortcut.ctrlA'),
      disabled: !connected || visibleEntries().length === 0,
      action: selectAll,
    })
    sep()
    item(t('menu.properties'), {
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
  const summaryKey =
    files === 1
      ? dirs === 1
        ? 'status.summaryOneBoth'
        : 'status.summaryOneFile'
      : dirs === 1
        ? 'status.summaryOneDir'
        : 'status.summary'
  $('#status-items').textContent = state.session
    ? t(summaryKey, { files, dirs })
    : t('status.notConnected')

  const selected = selectedEntries()
  if (!selected.length) {
    $('#status-selection').textContent = t('status.noSelection')
  } else if (selected.length === 1) {
    const entry = selected[0]
    $('#status-selection').textContent = t('status.selectionOne', {
      name: entry.name,
      detail: entry.isDir ? t('status.folder') : formatSize(entry.size),
    })
  } else {
    const total = selected.reduce((sum, entry) => sum + (entry.isDir ? 0 : entry.size), 0)
    $('#status-selection').textContent = t('status.selectionMany', {
      count: selected.length,
      size: formatSize(total),
    })
  }

  const active = state.transfers.size
  $('#status-transfer').textContent = active
    ? t(active === 1 ? 'status.transfersActiveOne' : 'status.transfersActive', { count: active })
    : t('status.idle')

  for (const th of document.querySelectorAll('.file-table thead th')) {
    th.classList.toggle('sorted', th.dataset.sort === state.sort.key)
    if (th.dataset.sort === state.sort.key) {
      th.dataset.dir = state.sort.dir === 1 ? 'asc' : 'desc'
    } else {
      delete th.dataset.dir
    }
  }

  const cfg = state.cfg
  $('#status-backend').textContent = cfg
    ? `ssh-explorer ${cfg.backendVersion} · ${cfg.platform}/${cfg.arch}`
    : t('status.backend')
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

// Re-renders every translated surface after the language changes. Dialogs that
// are already open keep their original language, which is fine - they are
// short-lived and the next one opens translated.
function rerenderUi() {
  renderConn()
  renderHostMeta()
  renderHosts()
  renderCrumbs()
  renderFiles()
  renderStatus()
  renderThemePicker()
}

function setupLanguage() {
  const select = $('#lang-select')
  if (!select) return
  select.replaceChildren()
  for (const lang of LANGS) {
    const option = el('option', { value: lang.code, text: lang.label })
    if (lang.code === getLang()) option.selected = true
    select.append(option)
  }
  select.value = getLang()
  select.addEventListener('change', () => {
    setLang(select.value)
    applyStaticTranslations()
    rerenderUi()
  })
}

// Renders the colour swatches. Every chip is painted by CSS (see the
// .theme-dot[data-theme] rules), so there is no inline styling here.
function renderThemePicker() {
  const swatches = $('#theme-swatches')
  if (swatches) {
    const lang = getLang()
    swatches.replaceChildren()
    for (const theme of THEMES) {
      const label = themeLabel(theme, lang)
      const dot = el('button', {
        class: 'theme-dot',
        type: 'button',
        role: 'radio',
        title: label,
        'aria-label': label,
        'data-theme': theme.id,
        onclick: () => {
          if (getTheme() === theme.id) return
          setTheme(theme.id)
          syncThemePicker()
        },
      })
      swatches.append(dot)
    }
  }
  syncThemePicker()
}

// Updates the selected state without rebuilding the nodes, so a click keeps its
// focus ring and never reflows the footer.
function syncThemePicker() {
  const active = getTheme()
  for (const dot of document.querySelectorAll('.theme-dot')) {
    dot.setAttribute('aria-checked', String(dot.dataset.theme === active))
  }
  const mode = getMode()
  for (const chip of document.querySelectorAll('.mode-chip')) {
    chip.setAttribute('aria-pressed', String(chip.dataset.mode === mode))
  }
  const fx = getFx()
  for (const chip of document.querySelectorAll('.fx-chip')) {
    chip.setAttribute('aria-pressed', String(Boolean(fx[chip.dataset.fx])))
  }
}

function setupTheme() {
  initTheme()
  renderThemePicker()

  const modes = $('#mode-chips')
  if (modes) {
    modes.addEventListener('click', (event) => {
      const chip = event.target.closest('.mode-chip')
      if (!chip || chip.dataset.mode === getMode()) return
      setMode(chip.dataset.mode)
      syncThemePicker()
    })
  }

  const chips = $('#fx-chips')
  if (chips) {
    chips.addEventListener('click', (event) => {
      const chip = event.target.closest('.fx-chip')
      if (!chip) return
      const fx = getFx()
      setFx(chip.dataset.fx, !fx[chip.dataset.fx])
      syncThemePicker()
    })
  }

  // Auto mode can be re-resolved by the system while the app is running;
  // theme.js re-applies the palette and tells us so the chips follow along.
  onThemeChange(syncThemePicker)
}

function setupControls() {
  setupTheme()
  setupLanguage()
  $('#btn-add-host').addEventListener('click', () => openHostForm({}))
  $('#btn-empty-add').addEventListener('click', () => openHostForm({}))
  $('#btn-reload-hosts').addEventListener('click', async () => {
    await refreshHosts()
    toast(t('hosts.reloaded'), 'success', 1800)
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
  initI18n()
  setupControls()
  setupKeyboard()
  setupDragAndDrop()

  try {
    state.cfg = await initConfig()
  } catch (error) {
    toast(t('boot.startupFailed', { error: error.message }), 'error', 20000)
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
    toast(t('boot.healthFailed', { error: error.message }), 'error', 12000)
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
        toast(t('hosts.reconnected', { alias: host.alias }), 'success', 2200)
      } catch (error) {
        toast(t('hosts.silentFailed', { alias: host.alias, error: error.message }), 'error', 10000)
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
