// Renderer smoke test: drives the real app.js against an in-memory fake backend
// using jsdom. No Chromium, no bundler, no network.
//
//   npm run test:renderer
import { JSDOM } from 'jsdom'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const REPO = fileURLToPath(new URL('..', import.meta.url))
const html = readFileSync(`${REPO}/renderer/index.html`, 'utf8')

const dom = new JSDOM(html, { url: 'http://127.0.0.1:9/?token=tok', pretendToBeVisual: true })
const { window } = dom
const { document } = window

// --- globals the renderer expects -----------------------------------------
globalThis.window = window
globalThis.document = document
for (const key of ['localStorage', 'location', 'Node', 'HTMLElement', 'KeyboardEvent', 'Event', 'MouseEvent']) {
  Object.defineProperty(globalThis, key, { value: window[key], configurable: true, writable: true })
}
Object.defineProperty(globalThis, 'navigator', { value: window.navigator, configurable: true, writable: true })
window.Element.prototype.scrollIntoView = function () {}
Object.defineProperty(window.navigator, 'clipboard', {
  value: { writeText: async (t) => { globalThis.__copied = t } },
  configurable: true,
})

// --- fake backend ----------------------------------------------------------
const fs = {
  '/home/me': [
    { name: 'docs', path: '/home/me/docs', size: 0, modTime: '2024-05-01T10:00:00Z', perm: 0o40755, isDir: true },
    { name: 'note.txt', path: '/home/me/note.txt', size: 17, modTime: '2024-05-02T10:00:00Z', perm: 0o100644, isDir: false },
    { name: 'pic.png', path: '/home/me/pic.png', size: 2048, modTime: '2024-05-03T10:00:00Z', perm: 0o100644, isDir: false },
  ],
  '/home/me/docs': [],
}
const files = { '/home/me/note.txt': 'line one\nline two\nline three\n' }
const calls = []
let written = null

const listBody = (p) => ({ path: p, entries: fs[p] || [] })
const session = { id: 's1', alias: 'test', hostName: 'example.com', user: 'me', port: 22, source: 'config', home: '/home/me', authUsed: ['key:~/.ssh/id_ed25519'], connectedAt: new Date().toISOString() }

const reply = (body, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  statusText: String(status),
  text: async () => JSON.stringify(body),
  json: async () => body,
})

globalThis.fetch = async (input, init = {}) => {
  const url = new URL(String(input))
  const p = url.pathname
  const q = url.searchParams
  const method = (init.method || 'GET').toUpperCase()
  calls.push(`${method} ${p}${q.get('path') ? ` path=${q.get('path')}` : ''}`)

  if (p === '/api/hosts') {
    return reply({
      hosts: [
        { alias: 'test', hostName: 'example.com', user: 'me', port: 22, source: 'config', identityFiles: ['/home/me/.ssh/id_ed25519'] },
        { alias: 'saved', hostName: '10.0.0.5', user: 'root', port: 2222, source: 'app' },
      ],
      configPath: '/home/me/.ssh/config',
      warnings: [],
      knownHostsPath: '/home/me/.ssh/known_hosts',
      hostKeyMode: 'accept-new',
      dataDir: '/home/me/.ssh-explorer',
      sshDir: '/home/me/.ssh',
      defaultUser: 'me',
    })
  }
  if (p === '/api/health') return reply({ ok: true, version: '1.0.0', home: '/home/me', user: 'me' })
  if (p === '/api/connect') return reply({ session })
  if (p === '/api/sessions') return reply({ sessions: [] })
  if (p === '/api/disconnect') return reply({ ok: true })
  if (p === '/api/list') return reply(listBody(q.get('path')))
  if (p === '/api/stat') {
    const path = q.get('path')
    const entry = Object.values(fs).flat().find((e) => e.path === path) || { name: path.split('/').pop(), path }
    return reply({ name: entry.name, path, size: entry.size ?? 0, modTime: entry.modTime, mode: 'drwxr-xr-x', isDir: Boolean(entry.isDir) })
  }
  if (p === '/api/read') {
    const path = q.get('path')
    const text = files[path] ?? ''
    return reply({
      path, size: text.length, truncated: false, binary: false, editable: true,
      mode: '-rw-r--r--', modTime: '2024-05-02T10:00:00Z', text,
    })
  }
  if (p === '/api/write' && method === 'PUT') {
    written = { path: q.get('path'), body: init.body }
    files[q.get('path')] = init.body
    return reply({ ok: true, path: q.get('path'), size: init.body.length })
  }
  if (p === '/api/mkdir' || p === '/api/rename' || p === '/api/delete') return reply({ ok: true })
  if (p === '/api/download') return reply({})
  return reply({ error: `unhandled ${method} ${p}` }, 404)
}

// --- helpers ---------------------------------------------------------------
const $ = (sel) => document.querySelector(sel)
const $$ = (sel) => [...document.querySelectorAll(sel)]
const tick = (ms = 60) => new Promise((r) => setTimeout(r, ms))
const results = []
const check = (name, cond, extra = '') => {
  results.push({ name, ok: Boolean(cond), extra })
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : `  ${extra}`}`)
}
const menuItems = () => $$('#context-menu button').map((b) => ({ label: b.firstChild.textContent, disabled: b.disabled }))
const rowByName = (name) => $$('#file-body tr').find((tr) => tr.textContent.includes(name))

await import(`${REPO}/renderer/app.js`)
await tick(120)

// --- boot ------------------------------------------------------------------
check('hosts from ssh config + saved host listed', $$('#host-list .host-item, #host-list [data-alias]').length >= 2, $('#host-list').innerHTML.slice(0, 120))

// connect by clicking the host row
const hostRow = $$('#host-list [data-alias="test"]')[0] || $$('#host-list .host-item')[0]
hostRow.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
await tick(150)
check('connected and listed files', $$('#file-body tr').length === 3, `${$$('#file-body tr').length} rows`)
check('path set to home', $('#status-items').textContent.includes('2 files'), $('#status-items').textContent)

// --- connected indicator ---------------------------------------------------
const connectedRow = $$('#host-list .host-item').find((row) => row.textContent.includes('test'))
const dot = connectedRow && connectedRow.querySelector('.host-dot')
check('connected host shows a status dot', Boolean(dot), connectedRow && connectedRow.className)
check('dot reports the connected state', Boolean(dot) && dot.dataset.state === 'connected', dot && dot.dataset.state)
check('dot is decorative for screen readers', Boolean(dot) && dot.getAttribute('aria-hidden') === 'true')
check('connected host title mentions the state', /connected/.test(connectedRow.title), connectedRow.title)
check(
  'state is exposed as text for screen readers',
  connectedRow.querySelector('.sr-only')?.textContent === 'connected',
  connectedRow.querySelector('.sr-only')?.textContent
)
check(
  'other hosts have no dot',
  $$('#host-list .host-item').every((row) => row === connectedRow || !row.querySelector('.host-dot')),
  $('#host-list .host-dot').length ? `${$$('#host-list .host-dot').length} dots` : ''
)

// --- editor ----------------------------------------------------------------
rowByName('note.txt').dispatchEvent(new window.MouseEvent('dblclick', { bubbles: true }))
await tick(120)
const editorModal = $('.editor-modal')
check('editor modal opens for text file', Boolean(editorModal))
check('editor has line numbers', $('.editor-gutter') && $('.editor-gutter').textContent === '1\n2\n3\n4', JSON.stringify($('.editor-gutter')?.textContent))
check('editor textarea filled', $('.editor-input').value === files['/home/me/note.txt'])
check('save button disabled when clean', $('.modal.editor-modal .btn.primary').disabled === true)
check('position indicator 1:1', $('.editor-pos').textContent === '1:1', $('.editor-pos').textContent)

// wrap toggle
const wrapBox = $('.editor-wrap-box')
wrapBox.checked = true
wrapBox.dispatchEvent(new window.Event('change', { bubbles: true }))
check('wrap toggle adds wrap class', $('.editor').classList.contains('wrap'))

const input = $('.editor-input')
input.value = 'line one\nline two changed\nline three\n'
input.dispatchEvent(new window.Event('input', { bubbles: true }))
check('dirty marker appears', $('.editor-dirty').textContent.includes('unsaved'), $('.editor-dirty').textContent)
check('save enabled when dirty', $('.modal.editor-modal .btn.primary').disabled === false)

// Tab inserts spaces
input.setSelectionRange(0, 0)
input.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }))
check('Tab inserts 2 spaces', input.value.startsWith('  line one'), JSON.stringify(input.value.slice(0, 12)))

// Ctrl+S saves
input.dispatchEvent(new window.KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true, cancelable: true }))
await tick(120)
check('save wrote the buffer', written && written.path === '/home/me/note.txt', JSON.stringify(written))
check('save cleared dirty marker', $('.editor-dirty').textContent === '', $('.editor-dirty').textContent)

// Escape closes a clean editor
document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
await tick(80)
check('Escape closes clean editor', !document.querySelector('.editor-modal'))

// --- unsaved-changes guard (nested modal) ----------------------------------
rowByName('note.txt').dispatchEvent(new window.MouseEvent('dblclick', { bubbles: true }))
await tick(120)
const input2 = $('.editor-input')
input2.value = 'dirty!'
input2.dispatchEvent(new window.Event('input', { bubbles: true }))
document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
await tick(80)
const confirmModal = $$('.modal').find((m) => m.textContent.includes('Discard changes?'))
check('dirty close asks for confirmation on top', Boolean(confirmModal) && Boolean($('.editor-modal')), document.querySelector('#modal-root').children.length)

// cancel -> editor stays
const cancelBtn = confirmModal.querySelectorAll('.modal-footer .btn')[0]
cancelBtn.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
await tick(80)
check('cancel keeps editor open', Boolean($('.editor-modal')) && $$('#modal-root .modal-backdrop').length === 1, String($$('#modal-root .modal-backdrop').length))

// discard -> both close
document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
await tick(80)
const confirm2 = $$('.modal').find((m) => m.textContent.includes('Discard changes?'))
const discardBtn = [...confirm2.querySelectorAll('.modal-footer .btn')].find((b) => b.textContent === 'Discard')
discardBtn.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
await tick(100)
check('discard closes editor and confirm', $$('#modal-root .modal-backdrop').length === 0, String($$('#modal-root .modal-backdrop').length))

// --- row context menu ------------------------------------------------------
rowByName('note.txt').dispatchEvent(new window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 40 }))
await tick(40)
const rowMenu = menuItems()
check('row menu opens', $('#context-menu').hidden === false)
check('row menu has Edit/Download/Rename/Properties/Delete', ['Edit', 'Download', 'Rename…', 'Properties', 'Delete'].every((l) => rowMenu.some((i) => i.label === l)), JSON.stringify(rowMenu.map((i) => i.label)))
check('row menu shortcuts shown', rowMenu.some((i) => i.label === 'Edit') && $('#context-menu .kbd') !== null)

// copy path goes to the clipboard
;[...$$('#context-menu button')].find((b) => b.textContent.startsWith('Copy path')).dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
await tick(40)
check('copy path writes the clipboard', globalThis.__copied === '/home/me/note.txt', String(globalThis.__copied))

// properties from the menu (menu reopened; the copy click closed it)
rowByName('note.txt').dispatchEvent(new window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 40 }))
await tick(40)
;[...$$('#context-menu button')].find((b) => b.textContent.startsWith('Properties')).dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
await tick(100)
const props = $$('.modal').find((m) => m.textContent.includes('Properties'))
check('properties dialog shows path + size', props && props.textContent.includes('/home/me/note.txt') && props.textContent.includes('bytes'), props?.textContent.slice(0, 160))
;[...props.querySelectorAll('.modal-footer .btn')].find((b) => b.textContent === 'Close').dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
await tick(60)

// directory row menu has Open, no Download
rowByName('docs').dispatchEvent(new window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 60 }))
await tick(40)
const dirMenu = menuItems().map((i) => i.label)
check('folder menu: Open + Rename, no Download', dirMenu.includes('Open') && dirMenu.includes('Rename…') && !dirMenu.includes('Download'), JSON.stringify(dirMenu))
document.body.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
await tick(30)

// multi-select menu
rowByName('note.txt').dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
rowByName('pic.png').dispatchEvent(new window.MouseEvent('click', { bubbles: true, ctrlKey: true }))
rowByName('pic.png').dispatchEvent(new window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 80 }))
await tick(40)
const multiMenu = menuItems().map((i) => i.label)
check('multi-select menu counts items', multiMenu.includes('Download 2 files') && multiMenu.includes('Delete 2 items'), JSON.stringify(multiMenu))
document.body.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
await tick(30)

// --- background context menu ----------------------------------------------
$('#table-wrap').dispatchEvent(new window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 400, clientY: 300 }))
await tick(40)
const bgMenu = menuItems()
check('background menu opens', $('#context-menu').hidden === false)
check('background menu has New folder/New file/Upload/Refresh/Select all', ['New folder…', 'New file…', 'Upload files…', 'Refresh', 'Select all'].every((l) => bgMenu.some((i) => i.label === l)), JSON.stringify(bgMenu.map((i) => i.label)))

// select all item works
;[...$$('#context-menu button')].find((b) => b.textContent.startsWith('Select all')).dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
await tick(60)
check('select all selects 3 rows', $$('#file-body tr.selected').length === 3, String($$('#file-body tr.selected').length))

// --- keyboard shortcuts ----------------------------------------------------
document.body.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
$$('#file-body tr')[1].dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
check('one row selected before Ctrl+E', $$('#file-body tr.selected').length === 1, $('#status-selection').textContent)
document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'e', ctrlKey: true, bubbles: true, cancelable: true }))
await tick(200)
check('Ctrl+E opens editor', Boolean($('.editor-modal')))
document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
await tick(60)

document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', altKey: true, bubbles: true, cancelable: true }))
await tick(120)
check('Alt+Enter opens properties', $$('.modal').some((m) => m.textContent.includes('Properties')))
document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
await tick(60)

// --- image preview opens viewer, not editor -------------------------------
rowByName('pic.png').dispatchEvent(new window.MouseEvent('dblclick', { bubbles: true }))
await tick(80)
check('image file does not open text editor', !document.querySelector('.editor-modal'))

// --- language switching ----------------------------------------------------
const langSelect = $('#lang-select')
check('language selector defaults to English', langSelect.value === 'en', langSelect.value)
langSelect.value = 'zh'
langSelect.dispatchEvent(new window.Event('change', { bubbles: true }))
await tick(60)
check('switching to Chinese translates the shell', $('#btn-up').textContent === '↑ 上级', $('#btn-up').textContent)
check('document lang reflects Chinese', document.documentElement.lang === 'zh-CN', document.documentElement.lang)
check('Chinese status summary', $('#status-items').textContent.includes('个文件'), $('#status-items').textContent)
rowByName('note.txt').dispatchEvent(new window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 40 }))
await tick(40)
check('Chinese context menu labels', menuItems().some((i) => i.label === '编辑'), JSON.stringify(menuItems().map((i) => i.label)))
document.body.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
langSelect.value = 'en'
langSelect.dispatchEvent(new window.Event('change', { bubbles: true }))
await tick(60)
check('switching back restores English', $('#btn-up').textContent === '↑ Up', $('#btn-up').textContent)

// --- theme palettes + finishes --------------------------------------------
const swatches = () => $$('.theme-dot')
const fxChips = () => $$('.fx-chip')
check('sidebar exposes theme and effects rows', $$('.theme-row').length === 2, String($$('.theme-row').length))
check('every palette has a swatch', swatches().length === 7, String(swatches().length))
check('default theme is midnight', document.documentElement.dataset.theme === 'midnight', document.documentElement.dataset.theme)
check('swatch has an accessible label', swatches().every((dot) => dot.getAttribute('aria-label')), JSON.stringify(swatches().map((dot) => dot.getAttribute('aria-label'))))

swatches().find((dot) => dot.dataset.theme === 'violet').dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
await tick(40)
check('clicking a swatch applies the palette', document.documentElement.dataset.theme === 'violet', document.documentElement.dataset.theme)
check('active swatch is marked', swatches().find((dot) => dot.dataset.theme === 'violet').getAttribute('aria-checked') === 'true')
check('theme choice is persisted', window.localStorage.getItem('sshx.theme') === 'violet', window.localStorage.getItem('sshx.theme'))

check('both finishes start enabled', fxChips().every((chip) => chip.getAttribute('aria-pressed') === 'true'), JSON.stringify(fxChips().map((chip) => chip.getAttribute('aria-pressed'))))
check('gradient finish marks the root element', document.documentElement.dataset.fxGradient === '1', document.documentElement.dataset.fxGradient)
fxChips().find((chip) => chip.dataset.fx === 'glass').dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
await tick(40)
check('toggling glass drops the root attribute', !document.documentElement.dataset.fxGlass, String(document.documentElement.dataset.fxGlass))
check('glass chip reflects the new state', fxChips().find((chip) => chip.dataset.fx === 'glass').getAttribute('aria-pressed') === 'false')
check('finish state is persisted', JSON.parse(window.localStorage.getItem('sshx.fx')).glass === false, window.localStorage.getItem('sshx.fx'))

// --- disconnect clears the indicator ---------------------------------------
$('#btn-disconnect').dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
await tick(150)
check('status dot is gone after disconnect', $$('#host-list .host-dot').length === 0, `${$$('#host-list .host-dot').length} dots left`)
check('no host row is active after disconnect', $$('#host-list .host-item.active').length === 0)

// --- branding -------------------------------------------------------------
const brandImg = $('.brand-mark img')
check('sidebar brand mark uses the dark-surface logo', Boolean(brandImg) && brandImg.getAttribute('src') === 'logo-dark.png', brandImg && brandImg.getAttribute('src'))
check('empty state shows the logo', Boolean($('#empty-state .empty-logo')))

// PNG IHDR carries the pixel size and colour type at fixed offsets - no decoder
// needed. Colour type 6 is truecolour with an alpha channel.
const png = (file) => {
  const buf = readFileSync(file)
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20), bytes: buf.length, colorType: buf[25] }
}
const mark = png(`${REPO}/renderer/logo.png`)
const markDark = png(`${REPO}/renderer/logo-dark.png`)
check('renderer logo is retina sized but light', mark.width >= 96 && mark.width === mark.height && mark.bytes < 64 * 1024, JSON.stringify(mark))
check('dark-surface logo matches the same budget', markDark.width === mark.width && markDark.height === mark.height && markDark.bytes < 64 * 1024, JSON.stringify(markDark))
check('both logos ship with an alpha channel', mark.colorType === 6 && markDark.colorType === 6, `${mark.colorType} / ${markDark.colorType}`)
const css = readFileSync(`${REPO}/renderer/styles.css`, 'utf8')
check(
  'daylight swaps back to the true-colour logo',
  /html\[data-theme="daylight"\] \.brand-mark img,[^{]*\{\s*content: url\("logo\.png"\)/.test(css),
)
const icon = png(`${REPO}/build/icon.png`)
check('installer icon is at least 512px', icon.width >= 512 && icon.height >= 512, JSON.stringify({ width: icon.width, height: icon.height }))

const failed = results.filter((r) => !r.ok)
console.log(`\n${results.length - failed.length}/${results.length} checks passed`)
process.exit(failed.length ? 1 : 0)
