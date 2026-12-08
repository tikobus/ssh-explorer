// Theme handling for the renderer.
//
// Two independent choices:
//
//   mode      "light" | "dark" | "auto"   auto follows prefers-color-scheme
//   palette   one of THEMES               the concrete set of colours in use
//
// Every palette declares which side of the light/dark divide it belongs to, so a
// mode is really "which side", and the palette is "which colours on that side".
// One palette per side is remembered, so flipping light -> dark -> light returns
// you to the colour you last used on each side.
//
// All palettes live in styles.css; this module only decides which one is active
// by setting attributes on <html>:
//
//   data-theme="daylight|paper|mint|lavender|midnight|aurora|forest|sunset"
//   data-appearance="dark|light"   derived from the palette, for the rare rule
//                                  that has to work for a whole side
//   data-fx-gradient="1"           animated aurora wash behind the window
//   data-fx-glass="1"              frosted-glass surfaces (backdrop-filter)
//
// Mode, palette and finishes are independent, so any palette works with either
// finish, and auto keeps tracking the system while you pick colours within the
// side it resolved to. The choice is persisted in localStorage.

// Four light palettes, then four dark ones; the picker renders in this order.
export const THEMES = [
  { id: 'daylight', label: { en: 'Daylight', zh: '日光' }, appearance: 'light' },
  { id: 'paper', label: { en: 'Paper', zh: '纸白' }, appearance: 'light' },
  { id: 'mint', label: { en: 'Mint', zh: '薄荷' }, appearance: 'light' },
  { id: 'lavender', label: { en: 'Lavender', zh: '薰衣草' }, appearance: 'light' },
  { id: 'midnight', label: { en: 'Midnight', zh: '午夜蓝' }, appearance: 'dark' },
  { id: 'aurora', label: { en: 'Aurora', zh: '极光' }, appearance: 'dark' },
  { id: 'forest', label: { en: 'Forest', zh: '森林' }, appearance: 'dark' },
  { id: 'sunset', label: { en: 'Sunset', zh: '日落' }, appearance: 'dark' },
]

// The three appearances. The visible labels live in i18n.js (`sidebar.mode*`),
// since the chips are static markup.
export const MODES = ['light', 'dark', 'auto']

export const FX_KEYS = ['gradient', 'glass']
const SIDES = ['light', 'dark']

export const DEFAULT_MODE = 'light'

// The palette each side falls back to when nothing was chosen yet.
const FALLBACK = { light: 'daylight', dark: 'midnight' }

const MODE_KEY = 'sshx.mode'
const PALETTE_KEY = 'sshx.palettes'
const THEME_KEY = 'sshx.theme' // single-palette key from older builds; still read
const FX_KEY = 'sshx.fx'

const LIGHT_QUERY = '(prefers-color-scheme: light)'

let current = FALLBACK[DEFAULT_MODE]
let mode = DEFAULT_MODE
const palettes = { ...FALLBACK }
const fx = { gradient: true, glass: true }
const listeners = new Set()

const DATASET_KEYS = {
  gradient: 'fxGradient',
  glass: 'fxGlass',
}

function readStore(key) {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

function writeStore(key, value) {
  try {
    localStorage.setItem(key, value)
  } catch {
    /* storage may be unavailable - the session still works */
  }
}

function themeExists(id) {
  return Boolean(id) && THEMES.some((theme) => theme.id === id)
}

function modeExists(id) {
  return Boolean(id) && MODES.includes(id)
}

export function themeAppearance(id) {
  return findTheme(id).appearance
}

// The system preference, as one of the two sides. Chromium always provides
// matchMedia; the fallback keeps the module usable (and testable) without it.
function systemAppearance() {
  try {
    if (typeof matchMedia === 'function') {
      return matchMedia(LIGHT_QUERY).matches ? 'light' : 'dark'
    }
  } catch {
    /* treat an unreadable preference as light */
  }
  return DEFAULT_MODE
}

export function getMode() {
  return mode
}

export function getTheme() {
  return current
}

export function getFx() {
  return { ...fx }
}

// "auto" resolved against the system; otherwise just the chosen side.
export function resolvedAppearance() {
  return mode === 'auto' ? systemAppearance() : mode
}

export function themeLabel(theme, lang) {
  return theme.label[lang] || theme.label.en
}

export function findTheme(id) {
  return THEMES.find((theme) => theme.id === id) || THEMES[0]
}

// Writes the current selection to <html>. Everything else is pure CSS.
export function applyTheme() {
  const root = document.documentElement
  if (!root) return
  root.dataset.theme = current
  root.dataset.appearance = themeAppearance(current)
  for (const key of FX_KEYS) {
    const datasetKey = DATASET_KEYS[key]
    if (fx[key]) root.dataset[datasetKey] = '1'
    else delete root.dataset[datasetKey]
  }
}

function persist() {
  writeStore(MODE_KEY, mode)
  writeStore(PALETTE_KEY, JSON.stringify(palettes))
  writeStore(THEME_KEY, current)
}

function notify() {
  for (const listener of listeners) {
    try {
      listener()
    } catch {
      /* a broken listener must not break the theme */
    }
  }
}

// Lets the UI follow changes it did not initiate (e.g. the system turning dark
// while auto is active).
export function onThemeChange(listener) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function setTheme(id) {
  const fallback = palettes[resolvedAppearance()] || FALLBACK[resolvedAppearance()]
  const next = themeExists(id) ? id : fallback
  const side = themeAppearance(next)
  // Choosing a palette from the other side of the divide is also a mode choice.
  // Choosing one within the side auto resolved to leaves auto in place.
  if (side !== resolvedAppearance()) mode = side
  current = next
  palettes[side] = next
  persist()
  applyTheme()
  notify()
  return current
}

export function setMode(id) {
  mode = modeExists(id) ? id : DEFAULT_MODE
  const side = resolvedAppearance()
  current = palettes[side] || FALLBACK[side]
  persist()
  applyTheme()
  notify()
  return mode
}

export function setFx(key, on) {
  if (!FX_KEYS.includes(key)) return getFx()
  fx[key] = Boolean(on)
  writeStore(FX_KEY, JSON.stringify(fx))
  applyTheme()
  notify()
  return getFx()
}

let watching = false

// In auto mode the palette has to follow the system while the app is running.
function watchSystem() {
  if (watching || typeof matchMedia !== 'function') return
  try {
    const query = matchMedia(LIGHT_QUERY)
    const onChange = () => {
      if (mode !== 'auto') return
      const side = systemAppearance()
      if (themeAppearance(current) === side) return
      current = palettes[side] || FALLBACK[side]
      persist()
      applyTheme()
      notify()
    }
    if (typeof query.addEventListener === 'function') query.addEventListener('change', onChange)
    else if (typeof query.addListener === 'function') query.addListener(onChange)
    watching = true
  } catch {
    /* no live updates; the initial resolution still stands */
  }
}

function readStoredPalettes() {
  try {
    const parsed = JSON.parse(readStore(PALETTE_KEY))
    return parsed && typeof parsed === 'object' ? parsed : null
  } catch {
    return null
  }
}

export function initTheme() {
  // Palettes: one remembered per side. A palette saved by an older build (single
  // `sshx.theme` key) seeds its own side.
  const stored = readStoredPalettes()
  const legacy = themeExists(readStore(THEME_KEY)) ? readStore(THEME_KEY) : null
  for (const side of SIDES) {
    const candidates = [stored?.[side], legacy && themeAppearance(legacy) === side ? legacy : null, FALLBACK[side]]
    const picked = candidates.find((id) => themeExists(id) && themeAppearance(id) === side)
    palettes[side] = picked || FALLBACK[side]
  }

  // Mode: an explicit choice wins, then the side of the saved palette, then the
  // default (light).
  const storedMode = readStore(MODE_KEY)
  if (modeExists(storedMode)) mode = storedMode
  else if (legacy) mode = themeAppearance(legacy)

  current = palettes[resolvedAppearance()] || FALLBACK[resolvedAppearance()]

  const storedFx = readStore(FX_KEY)
  if (storedFx) {
    try {
      const parsed = JSON.parse(storedFx)
      for (const key of FX_KEYS) {
        if (typeof parsed?.[key] === 'boolean') fx[key] = parsed[key]
      }
    } catch {
      /* ignore a corrupt value and keep the defaults */
    }
  }

  watchSystem()
  applyTheme()
  return current
}
