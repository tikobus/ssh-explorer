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

// jsdom ships no matchMedia, and the renderer uses it both to resolve "auto" and
// to follow the system while running. This fake lets a test drive the OS setting.
let systemLight = true
const queries = []
const mediaQuery = (query) => {
  const matches = () => (query.includes('light') ? systemLight : !systemLight)
  const listeners = new Set()
  const mql = {
    media: query,
    matches: matches(),
    onchange: null,
    addEventListener: (type, fn) => { if (type === 'change') listeners.add(fn) },
    removeEventListener: (type, fn) => { if (type === 'change') listeners.delete(fn) },
    addListener: (fn) => listeners.add(fn),
    removeListener: (fn) => listeners.delete(fn),
    dispatchEvent: () => true,
  }
  queries.push({ mql, matches, listeners })
  return mql
}
const setSystemLight = (on) => {
  systemLight = on
  for (const entry of queries) {
    const next = entry.matches()
    if (next === entry.mql.matches) continue
    entry.mql.matches = next
    for (const fn of entry.listeners) fn({ matches: next, media: entry.mql.media })
  }
}
window.matchMedia = globalThis.matchMedia = mediaQuery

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
check('Chinese appearance chips', $$('.mode-chip').map((chip) => chip.textContent.trim()).join('/') === '浅色/深色/自动', $$('.mode-chip').map((chip) => chip.textContent.trim()).join('/'))
check('appearance chips keep a translated tooltip', $$('.mode-chip').every((chip) => chip.title.length > 0))
document.body.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
langSelect.value = 'en'
langSelect.dispatchEvent(new window.Event('change', { bubbles: true }))
await tick(60)
check('switching back restores English', $('#btn-up').textContent === '↑ Up', $('#btn-up').textContent)

// --- theme palettes + finishes --------------------------------------------
const swatches = () => $$('.theme-dot')
const fxChips = () => $$('.fx-chip')
const modeChips = () => $$('.mode-chip')
const modeChip = (id) => modeChips().find((chip) => chip.dataset.mode === id)
const picked = (id) => swatches().find((dot) => dot.dataset.theme === id)
const click = (node) => node.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
const root = () => document.documentElement.dataset
const storedPalettes = () => JSON.parse(window.localStorage.getItem('sshx.palettes'))

check('sidebar exposes appearance, theme and effects rows', $$('.theme-row').length === 3, String($$('.theme-row').length))
check('eight palettes have a swatch', swatches().length === 8, String(swatches().length))
const swatchOrder = swatches().map((dot) => dot.dataset.theme).join(',')
check(
  'the light palettes come first',
  swatchOrder === 'daylight,paper,mint,lavender,midnight,aurora,forest,sunset',
  swatchOrder,
)
check('three appearance modes are offered', modeChips().map((chip) => chip.dataset.mode).join(',') === 'light,dark,auto', modeChips().map((chip) => chip.dataset.mode).join(','))
check('swatch has an accessible label', swatches().every((dot) => dot.getAttribute('aria-label')), JSON.stringify(swatches().map((dot) => dot.getAttribute('aria-label'))))

// --- light is the default --------------------------------------------------
check('default appearance is light', root().appearance === 'light', root().appearance)
check('default palette is daylight', root().theme === 'daylight', root().theme)
const htmlTag = html.match(/<html[^>]*>/)[0]
check('markup ships the light default for the first paint', /data-theme="daylight"/.test(htmlTag) && /data-appearance="light"/.test(htmlTag), htmlTag)
check('light chip is pressed by default', modeChip('light').getAttribute('aria-pressed') === 'true', modeChip('light').getAttribute('aria-pressed'))
check('daylight swatch is marked', picked('daylight').getAttribute('aria-checked') === 'true')

// --- dark mode ------------------------------------------------------------
click(modeChip('dark'))
await tick(40)
check('dark mode applies a dark palette', root().theme === 'midnight' && root().appearance === 'dark', `${root().theme}/${root().appearance}`)
check('mode is persisted', window.localStorage.getItem('sshx.mode') === 'dark', window.localStorage.getItem('sshx.mode'))
check('dark chip is pressed', modeChip('dark').getAttribute('aria-pressed') === 'true')

// A palette pick inside the current side is not a mode change.
click(picked('forest'))
await tick(40)
check('clicking a swatch applies the palette', root().theme === 'forest', root().theme)
check('active swatch is marked', picked('forest').getAttribute('aria-checked') === 'true')
check('mode survives a same-side palette change', window.localStorage.getItem('sshx.mode') === 'dark', window.localStorage.getItem('sshx.mode'))
check('palette is remembered per side', storedPalettes().dark === 'forest' && storedPalettes().light === 'daylight', window.localStorage.getItem('sshx.palettes'))
check('palette choice is persisted', window.localStorage.getItem('sshx.theme') === 'forest', window.localStorage.getItem('sshx.theme'))

// Switching sides brings back the colour last used on that side.
click(modeChip('light'))
await tick(40)
check('light mode restores the light palette', root().theme === 'daylight' && root().appearance === 'light', `${root().theme}/${root().appearance}`)
click(modeChip('dark'))
await tick(40)
check('dark mode restores the dark palette', root().theme === 'forest', root().theme)

// A palette from the other side is also a mode choice (midnight is dark, so a
// light pick has to flip the mode).
click(picked('daylight'))
await tick(40)
check('picking a light palette switches the mode', root().theme === 'daylight' && root().appearance === 'light', `${root().theme}/${root().appearance}`)
check('the flipped mode is persisted', window.localStorage.getItem('sshx.mode') === 'light', window.localStorage.getItem('sshx.mode'))

// --- auto follows the system ----------------------------------------------
setSystemLight(false) // the OS is dark
click(modeChip('auto'))
await tick(40)
check('auto follows a dark system', root().theme === 'forest' && root().appearance === 'dark', `${root().theme}/${root().appearance}`)
check('auto chip is pressed', modeChip('auto').getAttribute('aria-pressed') === 'true')
check('auto is persisted', window.localStorage.getItem('sshx.mode') === 'auto', window.localStorage.getItem('sshx.mode'))

setSystemLight(true) // the OS turns light while the app runs
await tick(40)
check('auto re-resolves when the system changes', root().theme === 'daylight' && root().appearance === 'light', `${root().theme}/${root().appearance}`)
check('the swatch selection follows auto', picked('daylight').getAttribute('aria-checked') === 'true')

setSystemLight(false)
await tick(40)
// A pick inside the resolved side must not cancel auto.
click(picked('sunset'))
await tick(40)
check('a same-side pick keeps auto alive', window.localStorage.getItem('sshx.mode') === 'auto', window.localStorage.getItem('sshx.mode'))
setSystemLight(true)
await tick(40)
check('auto still tracks after a same-side pick', root().theme === 'daylight' && root().appearance === 'light', `${root().theme}/${root().appearance}`)

// Leave the app on the default appearance for the assertions that follow.
click(modeChip('light'))
await tick(40)
check('back to the default appearance', root().theme === 'daylight' && root().appearance === 'light', `${root().theme}/${root().appearance}`)

// --- migrating from the single-palette key --------------------------------
// Older builds stored one palette in `sshx.theme`. A fresh boot has to adopt it
// as the palette of its own side instead of throwing the choice away.
const themeMod = await import(`${REPO}/renderer/theme.js`)
window.localStorage.clear()
window.localStorage.setItem('sshx.theme', 'sunset')
themeMod.initTheme()
check('an older single-palette choice is migrated', root().theme === 'sunset' && root().appearance === 'dark', `${root().theme}/${root().appearance}`)
themeMod.setTheme('daylight')
check('the migrated palette is kept for its own side', storedPalettes().dark === 'sunset', window.localStorage.getItem('sshx.palettes'))
themeMod.setMode('dark')
await tick(20)
check('and returns when dark mode comes back', root().theme === 'sunset', root().theme)
themeMod.setMode('light')
await tick(20)
check('a migrated session still reports the default', root().theme === 'daylight' && root().appearance === 'light', `${root().theme}/${root().appearance}`)

// A palette id that no longer exists must fall back, not break the boot.
window.localStorage.clear()
window.localStorage.setItem('sshx.palettes', JSON.stringify({ light: 'violet', dark: 'sakura' }))
themeMod.initTheme()
check('retired palettes fall back quietly', root().theme === 'daylight' && root().appearance === 'light', `${root().theme}/${root().appearance}`)

// --- palette inventory ----------------------------------------------------
// The palettes are split evenly between the two sides and the light ones are
// listed first, which is also the order the picker renders in.
const palettesOf = (side) => themeMod.THEMES.filter((theme) => theme.appearance === side)
const paletteIds = themeMod.THEMES.map((theme) => theme.id)
check('four light and four dark palettes', palettesOf('light').length === 4 && palettesOf('dark').length === 4, `${palettesOf('light').length}/${palettesOf('dark').length}`)
check('the light palettes are listed first', themeMod.THEMES.slice(0, 4).every((theme) => theme.appearance === 'light'), paletteIds.join(','))

// Each palette is a ~20 line block of seeds in styles.css; midnight is :root.
const cssText = readFileSync(`${REPO}/renderer/styles.css`, 'utf8')
const paletteBlock = (id) => {
  const pattern = id === 'midnight' ? /:root \{([\s\S]*?)\n\}/ : new RegExp(`html\\[data-theme="${id}"\\] \\{([\\s\\S]*?)\\n\\}`)
  const found = cssText.match(pattern)
  return found ? found[1] : ''
}
const seed = (id, name) => {
  const found = paletteBlock(id).match(new RegExp(`--${name}:\\s*(#[0-9a-f]{6})`, 'i'))
  return found ? found[1] : null
}
const seeds = ['bg-solid', 'bg-sidebar-solid', 'bg-elev-solid', 'bg-elev2-solid', 'bg-hover-solid', 'border-solid', 'border-soft-solid', 'text', 'text-dim', 'text-faint', 'accent', 'accent-strong', 'accent-ink', 'accent-2', 'accent-3']
const missingSeeds = paletteIds.flatMap((id) => seeds.filter((name) => !seed(id, name)).map((name) => `${id}.${name}`))
check('every palette defines the full seed set', missingSeeds.length === 0, missingSeeds.join(' '))
check('every palette has a swatch colour pair', paletteIds.every((id) => cssText.includes(`.theme-dot[data-theme="${id}"]`)), paletteIds.join(','))

// The dark status colours and shadow would disappear on a light surface.
const lightExtras = ['green', 'amber', 'red', 'shadow']
const missingExtras = palettesOf('light').flatMap(({ id }) => lightExtras.filter((name) => !new RegExp(`--${name}:`).test(paletteBlock(id))).map((name) => `${id}.${name}`))
check('light palettes retune the status colours and the shadow', missingExtras.length === 0, missingExtras.join(' '))

// WCAG relative luminance, so a hand-written palette cannot quietly ship with
// unreadable text. Floors: body text 7:1, dimmed 4.5:1, accent 4:1.
const contrast = (a, b) => {
  const luminance = (hex) => {
    const channels = [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16) / 255)
    const linear = channels.map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
    return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2]
  }
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (high + 0.05) / (low + 0.05)
}
const dimChecks = paletteIds.flatMap((id) => [
  ['text', 'bg-solid', 7],
  ['text-dim', 'bg-sidebar-solid', 4.5],
  ['accent', 'bg-solid', 4],
]
  .map(([name, surface, floor]) => ({ id, name, floor, ratio: contrast(seed(id, name), seed(id, surface)) }))
  .filter((entry) => entry.ratio < entry.floor))
check('palette text and accents stay legible', dimChecks.length === 0, dimChecks.map((entry) => `${entry.id}.${entry.name}=${entry.ratio.toFixed(2)}<${entry.floor}`).join(' '))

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
  'the light side swaps back to the true-colour logo',
  /html\[data-appearance="light"\] \.brand-mark img,[^{]*\{\s*content: url\("logo\.png"\)/.test(css),
)
const icon = png(`${REPO}/build/icon.png`)
check('installer icon is at least 512px', icon.width >= 512 && icon.height >= 512, JSON.stringify({ width: icon.width, height: icon.height }))

// The window is created before the renderer can repaint, so its colour has to
// match the palette index.html ships with.
const mainSource = readFileSync(`${REPO}/electron/main.js`, 'utf8')
const daylightBg = css.match(/html\[data-theme="daylight"\][^{]*\{[^}]*--bg-solid:\s*(#[0-9a-f]{6})/i)
check(
  'window chrome matches the light default',
  Boolean(daylightBg) && mainSource.includes(`backgroundColor: '${daylightBg[1]}'`),
  daylightBg && daylightBg[1],
)

// --- CI wiring ------------------------------------------------------------
// GitHub retires macOS images without warning and an unsupported label fails the
// job with "The configuration '<image>-arm64-us-default' is not supported", which
// reads like a permissions problem. Pin the labels we are allowed to ask for.
const workflow = readFileSync(`${REPO}/.github/workflows/build.yml`, 'utf8')
const workflowCode = workflow.replace(/^\s*#.*$/gm, '') // the comments explain the labels too
const macOSLabels = [...workflowCode.matchAll(/\bmacos-[\w.-]+/g)].map((m) => m[0])
const staleMacOS = macOSLabels.filter((label) => {
  const pinned = label.match(/^macos-(\d+)$/)
  return pinned && Number(pinned[1]) < 15
})
check('CI avoids retired macOS runner images', staleMacOS.length === 0, macOSLabels.join(' '))

// The asar is just an archive and Go cross-compiles, so this job must not depend
// on a macOS runner (comment lines mention macOS on purpose).
const asarJob = workflowCode.slice(workflowCode.indexOf('  package-asar:'))
check(
  'the asar matrix runs on plain Linux runners',
  /runs-on: ubuntu-latest/.test(asarJob) && !/macos/i.test(asarJob),
)
check('no installer job: the asar package is the only artifact', !/\binstaller:/i.test(workflowCode))

// GitHub force-runs old actions on Node 24 and prints "The following actions target
// Node.js 20 but are being forced to run on Node.js 24". These four only left Node 20
// behind in v7, so any lower pin brings the warning back.
const NODE24_ACTIONS = [
  'actions/checkout',
  'actions/setup-go',
  'actions/setup-node',
  'actions/upload-artifact',
  'actions/download-artifact',
]
const stalePins = [...workflowCode.matchAll(/uses:\s+(\S+?)@v(\d+)/g)]
  .filter(([, a, v]) => NODE24_ACTIONS.includes(a) && Number(v) < 7)
  .map(([line]) => line.trim())
check('CI actions use their Node 24 runtime majors', stalePins.length === 0, stalePins.join(' ') || 'all v7+')

// Builds on `main` only produce run artifacts; a v* tag is what puts files on the
// Releases page, and that job is the single place allowed to write to the repo.
const releaseJob = workflowCode.slice(workflowCode.indexOf('  release:'))
check(
  'a tag publishes the asar archives to Releases',
  Boolean(releaseJob) &&
    /if: startsWith\(github\.ref, 'refs\/tags\/v'\)/.test(releaseJob) &&
    /gh release create/.test(releaseJob) &&
    /out\/\*\.zip/.test(releaseJob),
)
check(
  'only the release job gets write access',
  (workflowCode.match(/contents: write/g) || []).length === 1 &&
    /permissions:\s*\n\s+contents: write/.test(releaseJob) &&
    /permissions:\s*\n\s+contents: read/.test(workflowCode.slice(0, workflowCode.indexOf('jobs:'))),
)
check('re-running a tag replaces the release assets', /gh release upload[^\n]*--clobber/.test(releaseJob))
check('the release ships checksums too', /SHA256SUMS\.txt/.test(releaseJob))
// `gh` calls git to resolve the repo and the tag. A job without a checkout dies with
// "failed to run git: fatal: not a git repository" before it uploads anything.
check(
  'the release job has a git context for gh',
  /- uses: actions\/checkout@v\d+/.test(releaseJob) && /GH_REPO: \$\{\{ github\.repository \}\}/.test(releaseJob),
)

const packSource = readFileSync(`${REPO}/scripts/pack-asar.mjs`, 'utf8')
check('the asar packer picks the backend by target OS, not by host', /const targetOS = process\.env\.GOOS/.test(packSource))

// The `dist` script called electron-builder for months while it was never declared as
// a dependency, so CI failed with "sh: electron-builder: command not found". Anything
// a script invokes has to be installed by `npm install`.
const pkgJson = JSON.parse(readFileSync(`${REPO}/package.json`, 'utf8'))
// Packaging tools read the app's package.json and refuse to build without an author
// e-mail ("Please specify author 'email' in the application package.json").
check(
  'package.json carries an author name, e-mail and url',
  typeof pkgJson.author === 'object' &&
    Boolean(pkgJson.author.name) &&
    /^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(pkgJson.author.email || '') &&
    /^https?:\/\//.test(pkgJson.author.url || ''),
  JSON.stringify(pkgJson.author),
)
const declared = new Set([
  ...Object.keys(pkgJson.dependencies || {}),
  ...Object.keys(pkgJson.devDependencies || {}),
])
const PROVIDED = new Set(['node', 'npm', 'npx', 'cd', 'go', 'gofmt'])
const invoked = new Set()
for (const script of Object.values(pkgJson.scripts)) {
  for (const segment of script.split('&&')) {
    const cmd = segment.trim().split(/\s+/)[0]
    if (cmd && !PROVIDED.has(cmd)) invoked.add(cmd)
  }
}
const undeclared = [...invoked].filter((cmd) => !declared.has(cmd))
check(
  'every tool an npm script runs is a declared dependency',
  undeclared.length === 0,
  undeclared.length ? `missing: ${undeclared.join(' ')}` : [...invoked].join(' '),
)
check('no installer toolchain is pulled in', !declared.has('electron-builder'))

const failed = results.filter((r) => !r.ok)
console.log(`\n${results.length - failed.length}/${results.length} checks passed`)
process.exit(failed.length ? 1 : 0)
