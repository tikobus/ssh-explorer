#!/usr/bin/env node
// Derives the shipped logo assets from the master artwork in the repo root.
//
// The master (`logo.png`) is an opaque badge - a rounded square filled with dark
// navy and teal, carrying white line art - drawn on a white page. Two things have
// to happen for it to work in the UI:
//
//   1. drop the white page outside the badge, and
//   2. push the dark navy far enough up the lightness scale that the badge does
//      not sink into the dark themes (the fill is only ~1.4:1 against the
//      midnight surface, while it is ~14:1 against white).
//
// Step 1 only removes white that is *connected to the border*, so the white line
// art inside the badge survives - that is the whole design, and a plain
// "how close to white is this pixel" key would punch it out into holes.
//
// Outputs:
//   renderer/logo.png       transparent, true colours   (light themes)
//   renderer/logo-dark.png  transparent, lifted         (the four dark themes)
//   build/icon.png          transparent, lifted, 1024px (window + dock icon)
//
// ImageMagick does the decoding/encoding (and the trim + resize); the pixel maths
// happens here. Re-run with:  node scripts/make-logo.mjs
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const src = process.argv[2] || path.join(root, 'logo.png')

// Distance from white (max channel deficit) at which a pixel is unambiguously
// page: the backdrop sits below 8, the artwork above 100.
const PAGE_WHITE = 12
// Alpha ramp for the one-pixel anti-aliased ring where the badge meets the page.
const EDGE_FLOOR = 14
const EDGE_RAMP = 30

function magick(args) {
  const out = spawnSync('magick', args, { maxBuffer: 1 << 28 })
  if (out.error) throw new Error(`magick not found (brew install imagemagick): ${out.error.message}`)
  if (out.status !== 0) throw new Error(`magick ${args.join(' ')}\n${out.stderr}`)
  return out.stdout
}

const clamp255 = (v) => (v < 0 ? 0 : v > 255 ? 255 : v)

function decode(file) {
  const [width, height] = magick([file, '-format', '%w %h', 'info:']).toString().trim().split(' ').map(Number)
  const rgb = magick([file, '-alpha', 'off', '-depth', '8', `rgb:-`])
  return { width, height, rgb }
}

/** Page white -> alpha. Only the page, never the white inside the badge. */
function keyedOutPage({ width, height, rgb }) {
  const pixels = width * height
  const distance = new Uint8Array(pixels)
  for (let i = 0; i < pixels; i++) {
    const r = rgb[i * 3]
    const g = rgb[i * 3 + 1]
    const b = rgb[i * 3 + 2]
    distance[i] = Math.max(255 - r, 255 - g, 255 - b)
  }

  // Flood in from every border pixel that is page white. White line art inside
  // the badge is enclosed by artwork, so the fill can never reach it.
  const page = new Uint8Array(pixels)
  const stack = []
  const seed = (i) => {
    if (page[i] || distance[i] > PAGE_WHITE) return
    page[i] = 1
    stack.push(i)
  }
  for (let x = 0; x < width; x++) {
    seed(x)
    seed((height - 1) * width + x)
  }
  for (let y = 0; y < height; y++) {
    seed(y * width)
    seed(y * width + width - 1)
  }
  while (stack.length) {
    const i = stack.pop()
    const x = i % width
    const y = (i - x) / width
    if (x > 0) seed(i - 1)
    if (x < width - 1) seed(i + 1)
    if (y > 0) seed(i - width)
    if (y < height - 1) seed(i + width)
  }

  const out = Buffer.alloc(pixels * 4)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x
      if (page[i]) continue
      const r = rgb[i * 3]
      const g = rgb[i * 3 + 1]
      const b = rgb[i * 3 + 2]
      // Only the ring that touches the page is feathered; everywhere else keeps
      // full alpha, including the badge's own white line art.
      const ring =
        (x > 0 && page[i - 1]) ||
        (x < width - 1 && page[i + 1]) ||
        (y > 0 && page[i - width]) ||
        (y < height - 1 && page[i + width])
      const alpha = ring ? Math.min(1, Math.max(0, (distance[i] - EDGE_FLOOR) / EDGE_RAMP)) : 1
      if (alpha <= 0) continue
      if (alpha >= 1) {
        out[i * 4] = r
        out[i * 4 + 1] = g
        out[i * 4 + 2] = b
        out[i * 4 + 3] = 255
        continue
      }
      // Edge pixels are a blend towards white; un-blend so they do not leave a
      // pale halo once the page is gone.
      const rest = 255 * (1 - alpha)
      out[i * 4] = Math.round(clamp255((r - rest) / alpha))
      out[i * 4 + 1] = Math.round(clamp255((g - rest) / alpha))
      out[i * 4 + 2] = Math.round(clamp255((b - rest) / alpha))
      out[i * 4 + 3] = Math.round(alpha * 255)
    }
  }
  return out
}

/** RGB -> HSL -> RGB with L' = L**gamma: darks climb, lights stay light. */
function lift(rgba, gamma = 0.45) {
  const out = Buffer.from(rgba)
  for (let i = 0; i < out.length; i += 4) {
    if (out[i + 3] === 0) continue
    const r = out[i] / 255
    const g = out[i + 1] / 255
    const b = out[i + 2] / 255
    const max = Math.max(r, g, b)
    const min = Math.min(r, g, b)
    const l = (max + min) / 2
    if (max === min) continue // grey: no hue to preserve, nothing to lift
    const d = max - min
    const s = l > 0.5 ? d / (2 - max - min) : d / (max + min)
    let h
    if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) / 6
    else if (max === g) h = ((b - r) / d + 2) / 6
    else h = ((r - g) / d + 4) / 6

    const nl = Math.pow(l, gamma)
    const q = nl < 0.5 ? nl * (1 + s) : nl + s - nl * s
    const p = 2 * nl - q
    const channel = (t) => {
      if (t < 0) t += 1
      if (t > 1) t -= 1
      if (t < 1 / 6) return p + (q - p) * 6 * t
      if (t < 1 / 2) return q
      if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6
      return p
    }
    out[i] = Math.round(channel(h + 1 / 3) * 255)
    out[i + 1] = Math.round(channel(h) * 255)
    out[i + 2] = Math.round(channel(h - 1 / 3) * 255)
  }
  return out
}

/** Trim to the visible artwork, pad to a square, scale, and write a PNG. */
function write({ width, height, rgba, target, size, pad }) {
  const dir = mkdtempSync(path.join(tmpdir(), 'sshx-logo-'))
  const raw = path.join(dir, 'in.rgba')
  writeFileSync(raw, rgba)
  // Padding is a fraction of the artwork so it survives a different master size.
  const gap = Math.round(Math.max(width, height) * pad)
  const square = magick([
    '-size', `${width}x${height}`, '-depth', '8', `rgba:${raw}`,
    '-trim', '+repage',
    '-background', 'none', '-gravity', 'center',
    '-extent', `%[fx:max(w,h)+2*${gap}]x%[fx:max(w,h)+2*${gap}]`,
    '-resize', `${size}x${size}`,
    '-strip', 'PNG32:-',
  ])
  writeFileSync(path.join(root, target), square)
  rmSync(dir, { recursive: true, force: true })
  const kb = (statSync(path.join(root, target)).size / 1024).toFixed(1)
  console.log(`  ${target.padEnd(24)} ${size}x${size}  ${kb} KB`)
}

const image = decode(src)
const keyed = keyedOutPage(image)
const lifted = lift(keyed)

// Breathing room around the badge, as a fraction of its own width: enough that
// the rounded corners read as a mark in the UI, more in the dock icon because
// macOS puts it on a large translucent tile.
const PAD_MARK = 0.02
const PAD_ICON = 0.07

console.log(`source: ${path.relative(root, src)} (${image.width}x${image.height})`)
write({ ...image, rgba: keyed, target: 'renderer/logo.png', size: 128, pad: PAD_MARK })
write({ ...image, rgba: lifted, target: 'renderer/logo-dark.png', size: 128, pad: PAD_MARK })
write({ ...image, rgba: lifted, target: 'build/icon.png', size: 1024, pad: PAD_ICON })
