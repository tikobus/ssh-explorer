// Theme handling for the renderer.
//
// All palettes live in styles.css; this module only decides which one is active
// by setting attributes on <html>:
//
//   data-theme="midnight|aurora|forest|violet|sakura|sunset|daylight"
//   data-fx-gradient="1"   animated aurora wash behind the window
//   data-fx-glass="1"      frosted-glass surfaces (backdrop-filter)
//
// Palette and finish are independent, so every theme can be combined with every
// finish. The choice is persisted in localStorage.

export const THEMES = [
  { id: 'midnight', label: { en: 'Midnight', zh: '午夜蓝' } },
  { id: 'aurora', label: { en: 'Aurora', zh: '极光' } },
  { id: 'forest', label: { en: 'Forest', zh: '森林' } },
  { id: 'violet', label: { en: 'Violet', zh: '紫罗兰' } },
  { id: 'sakura', label: { en: 'Sakura', zh: '樱花' } },
  { id: 'sunset', label: { en: 'Sunset', zh: '日落' } },
  { id: 'daylight', label: { en: 'Daylight', zh: '日光' } },
]

export const FX_KEYS = ['gradient', 'glass']

export const DEFAULT_THEME = 'midnight'
const THEME_KEY = 'sshx.theme'
const FX_KEY = 'sshx.fx'

let current = DEFAULT_THEME
let fx = { gradient: true, glass: true }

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

function preferredTheme() {
  try {
    if (typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: light)').matches) {
      return 'daylight'
    }
  } catch {
    /* ignore */
  }
  return DEFAULT_THEME
}

export function getTheme() {
  return current
}

export function getFx() {
  return { ...fx }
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
  for (const key of FX_KEYS) {
    const datasetKey = DATASET_KEYS[key]
    if (fx[key]) root.dataset[datasetKey] = '1'
    else delete root.dataset[datasetKey]
  }
}

export function setTheme(id) {
  current = themeExists(id) ? id : DEFAULT_THEME
  writeStore(THEME_KEY, current)
  applyTheme()
  return current
}

export function setFx(key, on) {
  if (!FX_KEYS.includes(key)) return getFx()
  fx[key] = Boolean(on)
  writeStore(FX_KEY, JSON.stringify(fx))
  applyTheme()
  return getFx()
}

export function toggleFx(key) {
  return setFx(key, !fx[key])
}

export function cycleTheme(step = 1) {
  const index = THEMES.findIndex((theme) => theme.id === current)
  const next = THEMES[(index + step + THEMES.length) % THEMES.length]
  return setTheme(next.id)
}

export function initTheme() {
  const storedTheme = readStore(THEME_KEY)
  current = themeExists(storedTheme) ? storedTheme : preferredTheme()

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

  applyTheme()
  return current
}
