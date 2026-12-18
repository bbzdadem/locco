// Text items are drawn once on a canvas, full frame and transparent; the same picture is shown in the preview and laid
// over the video on export, so what you see is what you get.
import { SIZE, sizeOf } from '../../shared/timeline'
import type { Aspect, EditProject, Item } from '../../shared/types'

const cache = new Map<string, string>()
const keyOf = (it: Item, aspect: Aspect, res: string | undefined, hl: number | undefined, upTo: number | undefined) =>
  JSON.stringify([it.text, it.style, it.position, it.color, it.size, it.x, it.y, it.font, it.align, it.width, it.outline, it.shadow, it.boxAlpha, it.hlColor, it.hlStyle, hl, upTo, aspect, res])
// The fonts, as the Mac draws them.
// Any other name is a font installed on the Mac, with the system font standing in for letters it doesn't have.
const FAMILY: Record<string, string> = {
  sans: '-apple-system, "SF Pro Display", "Helvetica Neue", Arial, sans-serif',
  rounded: 'ui-rounded, "SF Pro Rounded", -apple-system, sans-serif',
  serif: 'ui-serif, "New York", Georgia, serif',
  mono: 'ui-monospace, Menlo, monospace',
  impact: 'Impact, "Arial Black", sans-serif',
}
export const HIGHLIGHT = '#FFE14D'

function wrap(ctx: CanvasRenderingContext2D, text: string, width: number) {
  const lines: string[][] = []
  for (const para of text.split('\n')) {
    let line: string[] = []
    for (const word of para.split(/\s+/).filter(Boolean)) {
      const next = [...line, word]
      if (ctx.measureText(next.join(' ')).width > width && line.length) (lines.push(line), (line = [word]))
      else line = next
    }
    lines.push(line)
  }
  return lines
}
// Black or white, whichever reads on the given colour.
const ink = (hex: string) => {
  const n = parseInt(hex.replace('#', '').padEnd(6, '0').slice(0, 6), 16)
  return 0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255) > 150 ? '#000000' : '#ffffff'
}
// Where a text's block sits by default (its centre, 0-1 of the frame), for each preset position.
export function textCentre(it: Item) {
  const pos = it.position ?? (it.style === 'title' ? 'middle' : 'bottom')
  return { x: it.x ?? 0.5, y: it.y ?? (pos === 'top' ? 0.17 : pos === 'middle' ? 0.5 : 0.74) }
}

// hl lights up one word (the word being said, in a word-by-word caption); upTo shows only that many letters (spaces
// aside), laid out as the whole text is, for typewriter text.
export function textImage(it: Item, aspect: Aspect, res?: EditProject['resolution'], hl?: number, upTo?: number): string {
  const key = keyOf(it, aspect, res, hl, upTo)
  const hit = cache.get(key)
  if (hit) return hit
  const [W, H] = res ? sizeOf(aspect, res) : SIZE[aspect]
  const canvas = document.createElement('canvas')
  canvas.width = W
  canvas.height = H
  const ctx = canvas.getContext('2d')!
  const title = it.style === 'title'
  const box = it.style === 'box'
  const size = Math.round((title ? 0.09 : 0.064) * Math.min(W, H * 0.5625) * (it.size ?? 1))
  const own = it.font && !FAMILY[it.font]
  ctx.font = `${it.font === 'impact' ? 400 : title && !own ? 800 : 700} ${size}px ${own ? `"${it.font!.replace(/"/g, '')}", ${FAMILY.sans}` : FAMILY[it.font ?? 'sans']}`
  ctx.textAlign = 'left'
  ctx.textBaseline = 'middle'
  const lines = wrap(ctx, (it.text ?? '').trim(), W * (it.width ?? 0.84))
  const lh = size * (box ? 1.42 : 1.22)
  const block = lines.length * lh
  const c = textCentre(it)
  const top = c.y * H - block / 2
  const color = it.color ?? (box ? '#ffffff' : '#ffffff')
  const lit = it.hlColor ?? (box ? '#e11d48' : HIGHLIGHT)
  // Lines line up on the block's left or right edge, or each is centred.
  const widest = Math.max(...lines.map((ws) => ctx.measureText(ws.join(' ')).width))
  const outline = it.outline ?? 1
  let word = 0
  let left = upTo ?? Infinity // letters still to show
  lines.forEach((words, i) => {
    // As much of the line as is shown yet (typewriter): whole words, then part of one.
    const shown: string[] = []
    for (const part of words) {
      if (left <= 0) break
      shown.push(part.slice(0, left))
      left -= part.length
    }
    if (!shown.length) return void (word += words.length)
    const line = words.join(' ')
    const w = ctx.measureText(line).width
    const sw = ctx.measureText(shown.join(' ')).width
    const y = top + i * lh + lh / 2
    const want = it.align === 'left' ? c.x * W - widest / 2 : it.align === 'right' ? c.x * W + widest / 2 - w : c.x * W - w / 2
    const from = Math.min(Math.max(want, W * 0.04), W * 0.96 - w)
    if (box) {
      // Native-style text: each line on its own rounded box in the chosen colour, text in black or white to match.
      const pad = size * 0.32
      ctx.fillStyle = color
      ctx.globalAlpha = it.boxAlpha ?? 1
      ctx.beginPath()
      ctx.roundRect(from - pad, y - lh / 2 + size * 0.06, sw + pad * 2, lh - size * 0.12, size * 0.22)
      ctx.fill()
      ctx.globalAlpha = 1
    }
    // Word by word, so one word can stand out (word-by-word captions): in its colour, on a box of it, or bigger in it.
    // A bigger lit word takes more room: the words after it move along, and the line moves back by half of that, so it
    // stays centred.
    const litHere = it.hlStyle === 'big' && hl !== undefined && hl >= word && hl < word + words.length ? words[hl - word] : undefined
    const bigFont = ctx.font.replace(/(\d+)px/, `${Math.round(size * 1.18)}px`)
    const normal = ctx.font
    const grow = litHere === undefined ? 0 : (() => {
      const w0 = ctx.measureText(litHere).width
      ctx.font = bigFont
      const w1 = ctx.measureText(litHere).width
      ctx.font = normal
      return w1 - w0
    })()
    let x = from - grow / 2
    words.forEach((full, k) => {
      const part = shown[k]
      const on = hl === word++
      const step = ctx.measureText(`${full} `).width
      if (part === undefined) return
      const big = on && it.hlStyle === 'big'
      const boxed = on && it.hlStyle === 'box' && !box
      const pw = ctx.measureText(part).width
      if (big) ctx.font = bigFont
      const at = x
      if (boxed) {
        const pad = size * 0.14
        ctx.fillStyle = lit
        ctx.beginPath()
        ctx.roundRect(x - pad, y - size * 0.62, pw + pad * 2, size * 1.24, size * 0.18)
        ctx.fill()
      } else if (!box && outline > 0) {
        ctx.lineJoin = 'round'
        ctx.lineWidth = Math.max(2, size * 0.16 * outline)
        ctx.strokeStyle = 'rgba(0,0,0,0.85)'
        ctx.strokeText(part, at, y)
      }
      // A soft shadow under the letters.
      if (it.shadow && !boxed) Object.assign(ctx, { shadowColor: 'rgba(0,0,0,0.6)', shadowBlur: size * 0.3, shadowOffsetY: size * 0.06 })
      ctx.fillStyle = boxed ? ink(lit) : box ? (on ? (lit.toLowerCase() === color.toLowerCase() ? ink(color) : lit) : ink(color)) : on ? (color.toLowerCase() === lit.toLowerCase() ? '#ffffff' : lit) : color
      ctx.fillText(part, at, y)
      Object.assign(ctx, { shadowColor: 'transparent', shadowBlur: 0, shadowOffsetY: 0 })
      if (big) ctx.font = normal
      x += step + (big ? grow : 0)
    })
  })
  const url = canvas.toDataURL('image/png')
  cache.set(key, url)
  return url
}

export const pngBytes = (dataUrl: string) => Uint8Array.from(atob(dataUrl.split(',')[1]), (c) => c.charCodeAt(0))
