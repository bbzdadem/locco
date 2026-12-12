// A clip's colour grade as one 3D colour table (a LUT): the export applies it with ffmpeg's lut3d and the preview with
// the same table on the graphics card, both interpolating trilinearly, so what you see is what you export. Every grade
// control is a step in gradePixel; the table is just that function sampled on a grid.
import type { Look, Wheel } from './types'

export const LUT_SIZE = 33

const luma = (r: number, g: number, b: number) => 0.2126 * r + 0.7152 * g + 0.0722 * b
const clamp = (v: number) => Math.min(1, Math.max(0, v))

// What each slider is when it does nothing.
const NEUTRAL = { exposure: 0, warm: 0, tint: 0, bright: 0, contrast: 1, highlights: 0, shadows: 0, sat: 1, vibrance: 0, lutMix: 1 }
// The grade itself: what copying, pasting and resetting a grade cover (not conv, which is the clip's own).
export const LOOK_KEYS: (keyof Look)[] = [...(Object.keys(NEUTRAL) as (keyof Look)[]), 'lift', 'gamma', 'gain', 'curve', 'lut']

const flatCurve = (c: [number, number][]) => c.every(([x, y]) => Math.abs(x - y) < 1e-4)
const doesNothing = (k: keyof Look, v: unknown) =>
  v === undefined || v === '' || (k in NEUTRAL ? v === NEUTRAL[k as keyof typeof NEUTRAL]
    : k === 'curve' ? flatCurve(v as [number, number][]) : k === 'lut' ? false : (v as Wheel).every((n) => !n))

// A clip's grade: only the controls that change something, or nothing when it's ungraded (no table then).
export function lookOf(it: Look): Look | undefined {
  const l: Look = {}
  for (const k of LOOK_KEYS) if (!doesNothing(k, it[k])) (l as Record<string, unknown>)[k] = it[k]
  if (!l.lut || l.lutMix === 0) delete l.lut, delete l.lutMix
  if (it.conv) l.conv = it.conv
  return Object.keys(l).length ? l : undefined
}

// A creative look's .cube file: its table (red changing fastest) and the input range it covers.
export type Cube = { size: number; data: Float32Array; min: number[]; max: number[] }
export function parseCube(text: string): Cube {
  let size = 0
  let [min, max] = [[0, 0, 0], [1, 1, 1]]
  const v: number[] = []
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line[0] === '#') continue
    const [k, ...rest] = line.split(/\s+/)
    if (k === 'LUT_3D_SIZE') size = +rest[0]
    else if (k === 'LUT_1D_SIZE') throw new Error('That’s a 1D LUT. Locco takes 3D LUTs (.cube files with LUT_3D_SIZE).')
    else if (k === 'DOMAIN_MIN') min = rest.map(Number)
    else if (k === 'DOMAIN_MAX') max = rest.map(Number)
    else if (k === 'LUT_3D_INPUT_RANGE') [min, max] = [[+rest[0], +rest[0], +rest[0]], [+rest[1], +rest[1], +rest[1]]]
    else if (/^[-+.\d]/.test(k)) v.push(+k, +rest[0], +rest[1])
  }
  if (!(size >= 2 && size <= 256) || v.length !== size ** 3 * 3 || v.some(Number.isNaN)) throw new Error('That isn’t a 3D LUT (.cube) file.')
  return { size, data: Float32Array.from(v), min, max }
}
// A colour through a .cube table, interpolated between its 8 nearest entries (trilinear, as ffmpeg and the GPU do).
export function sampleCube(c: Cube, r: number, g: number, b: number): [number, number, number] {
  const n = c.size - 1
  const at = (v: number, i: number) => clamp((v - c.min[i]) / (c.max[i] - c.min[i] || 1)) * n
  const [x, y, z] = [at(r, 0), at(g, 1), at(b, 2)]
  const [x0, y0, z0] = [Math.min(n - 1, Math.floor(x)), Math.min(n - 1, Math.floor(y)), Math.min(n - 1, Math.floor(z))]
  const [fx, fy, fz] = [x - x0, y - y0, z - z0]
  const out: [number, number, number] = [0, 0, 0]
  for (let k = 0; k < 8; k++) {
    const [dx, dy, dz] = [k & 1, (k >> 1) & 1, (k >> 2) & 1]
    const w = (dx ? fx : 1 - fx) * (dy ? fy : 1 - fy) * (dz ? fz : 1 - fz)
    const i = (((z0 + dz) * c.size + y0 + dy) * c.size + x0 + dx) * 3
    for (let ch = 0; ch < 3; ch++) out[ch] += w * c.data[i + ch]
  }
  return out
}
// A look's name as shown: its saved file name without the short code that keeps different files apart.
export const lutLabel = (file: string) => file.replace(/-[0-9a-f]{8}\.cube$/i, '').replace(/\.cube$/i, '')
// LUTs that turn log footage into normal colour, told by their name: offered as conversions, not as looks.
export const isConversion = (file: string) => /rec\.?\s*709/i.test(file)
export const graded = (l?: Look): l is Look => !!l && !!lookOf(l)

// A colour wheel's push per channel. The wheel is drawn as a CSS conic gradient (red at the top, clockwise), so the
// point's angle is that hue; how far out it is, is how strong. The push sums to zero (a tint, not a brightness change),
// and the wheel's slider adds the same to all three.
export function wheelRgb(w?: Wheel): [number, number, number] {
  if (!w) return [0, 0, 0]
  const [x, y, l] = w
  const a = Math.min(1, Math.hypot(x, y))
  const hue = ((Math.atan2(x, -y) * 180) / Math.PI + 360) % 360
  const f = (n: number) => {
    const k = (n + hue / 30) % 12
    return 0.5 - 0.5 * Math.max(-1, Math.min(k - 3, 9 - k, 1))
  }
  const c = [f(0), f(8), f(4)]
  const mean = (c[0] + c[1] + c[2]) / 3
  return c.map((v) => l + a * (v - mean)) as [number, number, number]
}

// A curve through its points, smooth without overshooting (monotone cubic, Fritsch-Carlson), flat past the ends.
export function curveFn(pts: [number, number][]): (x: number) => number {
  const p = [...pts].sort((a, b) => a[0] - b[0])
  const n = p.length
  if (n < 2) return (x) => x
  const d = p.slice(1).map((q, i) => (q[1] - p[i][1]) / Math.max(1e-6, q[0] - p[i][0]))
  const m = p.map((_, i) => (i === 0 ? d[0] : i === n - 1 ? d[n - 2] : d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2))
  for (let i = 0; i < n - 1; i++) {
    if (!d[i]) (m[i] = 0), (m[i + 1] = 0)
    else {
      const [a, b] = [m[i] / d[i], m[i + 1] / d[i]]
      const s = a * a + b * b
      if (s > 9) (m[i] = (3 * a * d[i]) / Math.sqrt(s)), (m[i + 1] = (3 * b * d[i]) / Math.sqrt(s))
    }
  }
  return (x) => {
    if (x <= p[0][0]) return p[0][1]
    if (x >= p[n - 1][0]) return p[n - 1][1]
    let i = 0
    while (x > p[i + 1][0]) i++
    const h = p[i + 1][0] - p[i][0]
    const t = (x - p[i][0]) / h
    const [t2, t3] = [t * t, t * t * t]
    return (2 * t3 - 3 * t2 + 1) * p[i][1] + (t3 - 2 * t2 + t) * h * m[i] + (-2 * t3 + 3 * t2) * p[i + 1][1] + (t3 - t2) * h * m[i + 1]
  }
}

// One colour, 0-1 RGB as the video shows it, through the grade, in this order: the camera's conversion (conv), white
// balance, exposure (in linear
// light), the shadows/midtones/highlights wheels (lift, gamma, gain), brightness and contrast, highlights and shadows,
// the curve, saturation and vibrance, then the creative look (its .cube table, mixed in by lutMix). Used to build the
// table (lutOf), not per frame. Without its table (cube, convCube) the look or conversion is left out.
export function gradePixel(l: Look, r: number, g: number, b: number, curve = l.curve && curveFn(l.curve), cube?: Cube, convCube?: Cube): [number, number, number] {
  if (l.conv && convCube) [r, g, b] = sampleCube(convCube, r, g, b)
  const [w, t] = [l.warm ?? 0, l.tint ?? 0]
  ;[r, g, b] = [r * (1 + 0.12 * w + 0.05 * t), g * (1 + 0.02 * w - 0.1 * t), b * (1 - 0.12 * w + 0.05 * t)]
  if (l.exposure) {
    const k = 2 ** l.exposure
    ;[r, g, b] = [r, g, b].map((v) => (Math.max(0, v) ** 2.2 * k) ** (1 / 2.2))
  }
  if (l.lift || l.gamma || l.gain) {
    const [lift, gamma, gain] = [wheelRgb(l.lift), wheelRgb(l.gamma), wheelRgb(l.gain)]
    ;[r, g, b] = [r, g, b].map((v, c) => Math.max(0, (v + 0.15 * lift[c] * (1 - v)) * (1 + 0.5 * gain[c])) ** (2 ** (-0.7 * gamma[c])))
  }
  const y = luma(r, g, b)
  let y2 = (y - 0.5) * (l.contrast ?? 1) + 0.5 + (l.bright ?? 0)
  // Shadows move the dark tones and highlights the bright ones (strongest at a quarter and three quarters); black and
  // white stay put.
  const yc = clamp(y2)
  y2 += 1.5 * ((l.shadows ?? 0) * yc * (1 - yc) ** 3 + (l.highlights ?? 0) * (1 - yc) * yc ** 3)
  ;[r, g, b] = [r + y2 - y, g + y2 - y, b + y2 - y]
  if (curve) [r, g, b] = [curve(clamp(r)), curve(clamp(g)), curve(clamp(b))]
  // Vibrance boosts the dull colours more than the strong ones, so skin stays natural.
  const y3 = luma(r, g, b)
  const s = (l.sat ?? 1) * (1 + (l.vibrance ?? 0) * (1 - Math.min(1, Math.max(r, g, b) - Math.min(r, g, b))))
  const out: [number, number, number] = [clamp(y3 + (r - y3) * s), clamp(y3 + (g - y3) * s), clamp(y3 + (b - y3) * s)]
  if (!cube || !l.lut) return out
  const [m, c] = [l.lutMix ?? 1, sampleCube(cube, ...out)]
  return out.map((v, i) => clamp(v + (c[i] - v) * m)) as [number, number, number]
}

// The table: size³ RGB entries, red changing fastest (the .cube order, and a WebGL 3D texture's x, y, z).
export function lutOf(l: Look, size = LUT_SIZE, cube?: Cube, convCube?: Cube): Float32Array {
  const out = new Float32Array(size ** 3 * 3)
  const curve = l.curve && curveFn(l.curve)
  let i = 0
  for (let b = 0; b < size; b++)
    for (let g = 0; g < size; g++)
      for (let r = 0; r < size; r++) {
        const [x, y, z] = gradePixel(l, r / (size - 1), g / (size - 1), b / (size - 1), curve, cube, convCube)
        out[i++] = x
        out[i++] = y
        out[i++] = z
      }
  return out
}

export function cubeText(l: Look, size = LUT_SIZE, cube?: Cube, convCube?: Cube): string {
  const t = lutOf(l, size, cube, convCube)
  const rows: string[] = [`LUT_3D_SIZE ${size}`]
  for (let i = 0; i < t.length; i += 3) rows.push(`${t[i].toFixed(5)} ${t[i + 1].toFixed(5)} ${t[i + 2].toFixed(5)}`)
  return rows.join('\n') + '\n'
}

// A short name for a grade, for caching its table: a 53-bit hash (cyrb53) of its settings.
export function gradeKey(l: Look): string {
  const s = JSON.stringify(lookOf(l) ?? {}, (_, v) => (typeof v === 'number' ? +v.toFixed(4) : v))
  let [h1, h2] = [0xdeadbeef, 0x41c6ce57]
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i)
    h1 = Math.imul(h1 ^ c, 2654435761)
    h2 = Math.imul(h2 ^ c, 1597334677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36)
}

// A picture's numbers in words, from its pixels (BGRA, as Electron gives them): brightness from dark to bright, the mean
// colour, and how much is clipped.
export function levels(bgra: Uint8Array): string {
  const px = new Uint8ClampedArray(bgra)
  for (let i = 0; i < px.length; i += 4) [px[i], px[i + 2]] = [px[i + 2], px[i]]
  const { wave, hist, black, white } = measure(px, 1)
  const n = px.length / 4
  const at = (share: number) => {
    let seen = 0
    return wave.findIndex((c) => (seen += c) >= share * n)
  }
  const mean = hist.map((h) => Math.round(h.reduce((s, c, v) => s + c * v, 0) / n))
  return `brightness (0-255) darkest 1% ${at(0.01)}, quarter ${at(0.25)}, middle ${at(0.5)}, three quarters ${at(0.75)}, brightest 1% ${at(0.99)}; mean red ${mean[0]}, green ${mean[1]}, blue ${mean[2]}; clipped black ${(black * 100).toFixed(1)}%, white ${(white * 100).toFixed(1)}%`
}

// What matching needs to know about a clip, from the RGB pixels of a few frames (converted, ungraded): its middle, bright
// and brightest tones (0-1), and the mean colour of what should be grey (stone, snow, coats), if there's enough of that.
export type Tone = { mid: number; high: number; top: number; grey?: [number, number, number] }
export function toneOf(rgb: Uint8Array): Tone {
  const n = rgb.length / 3
  const hist = new Uint32Array(256)
  const grey = [0, 0, 0]
  let greys = 0
  for (let i = 0; i < rgb.length; i += 3) {
    const [r, g, b] = [rgb[i], rgb[i + 1], rgb[i + 2]]
    const y = luma(r, g, b)
    hist[Math.round(y)]++
    if (y > 38 && y < 230 && Math.max(r, g, b) - Math.min(r, g, b) < 0.18 * y) (greys++, (grey[0] += r), (grey[1] += g), (grey[2] += b))
  }
  const at = (share: number) => {
    let seen = 0
    return hist.findIndex((c) => (seen += c) >= share * n) / 255
  }
  return { mid: at(0.5), high: at(0.9), top: at(0.99), ...(greys > 0.05 * n && { grey: grey.map((v) => v / greys / 255) as [number, number, number] }) }
}
// How much to move a clip's exposure, temperature and tint so it sits with another. The greys are brought to the same
// colour; brightness changes only as far as the middle and the bright tones agree on (a shot full of dark coats has a dark middle
// but the same bright tones), three quarters of that, and never so far that the brightest tones clip. Light more than 1.2 stops apart is taken for another scene (night after day), which
// shouldn't be evened out: far, and its exposure is left alone.
// ponytail: whole-frame measuring; compare faces or use Claude if it misjudges.
export function matchTone(to: Tone, clip: Tone): { exposure: number; warm: number; tint: number; far: boolean } {
  const apart = (k: 'mid' | 'high') => 2.2 * Math.log2(Math.max(0.02, to[k]) / Math.max(0.02, clip[k]))
  const [m, h] = [apart('mid'), apart('high')]
  const stops = m * h <= 0 ? 0 : Math.sign(m) * Math.min(Math.abs(m), Math.abs(h))
  const far = Math.abs(stops) > 1.2
  const room = Math.max(0, 2.2 * Math.log2(Math.max(to.top, 0.9) / Math.max(0.02, clip.top)))
  let [warm, tint] = [0, 0]
  if (to.grey && clip.grey) {
    // gradePixel's white balance as ratios to green: ln(r/g) moves by .10 warm + .15 tint, ln(b/g) by -.14 warm + .15 tint.
    const [a, b] = [0, 2].map((c) => Math.log(to.grey![c] / to.grey![1]) - Math.log(clip.grey![c] / clip.grey![1]))
    warm = (a - b) / 0.24
    tint = (a - 0.1 * warm) / 0.15
  }
  const lim = (v: number, m: number) => +Math.min(m, Math.max(-m, v)).toFixed(3) + 0
  return { exposure: far ? 0 : lim(Math.min(0.75 * stops, room), 1), warm: lim(warm, 0.5), tint: lim(tint, 0.5), far }
}
// A clip's grade when it's matched to another: that one's grade, with the clip's own correction added.
export function matchedLook(look: Look, to: Tone, clip: Tone): { look: Look; far: boolean } {
  const { far, ...by } = matchTone(to, clip)
  const own = structuredClone(Object.fromEntries(LOOK_KEYS.map((k) => [k, look[k]]).filter(([, v]) => v !== undefined))) as Look
  const add = (k: 'exposure' | 'warm' | 'tint', m: number) => (own[k] = +Math.min(m, Math.max(-m, (look[k] ?? 0) + by[k])).toFixed(3))
  add('exposure', 2), add('warm', 1), add('tint', 1)
  return { look: lookOf(own) ?? {}, far }
}

// A grade as Claude gives it: every control, the wheels as a hue (degrees: 0 red, 120 green, 240 blue), a strength and a
// brightness, the curve as points. Into a Look: kept within the sliders' ranges, controls that do nothing left out.
export type ClaudeWheel = { hue: number; strength: number; brightness: number }
export type ClaudeGrade = {
  exposure: number; contrast: number; highlights: number; shadows: number; brightness: number; temperature: number; tint: number
  saturation: number; vibrance: number; shadow_wheel: ClaudeWheel; midtone_wheel: ClaudeWheel; highlight_wheel: ClaudeWheel
  curve: { in: number; out: number }[]
}
export function fromClaude(g: ClaudeGrade): Look {
  const lim = (v: number, lo: number, hi: number) => +Math.min(hi, Math.max(lo, v)).toFixed(3)
  const wheel = (w: ClaudeWheel): Wheel => {
    const [a, s] = [(w.hue * Math.PI) / 180, Math.min(1, Math.max(0, w.strength))]
    return [+(Math.sin(a) * s).toFixed(3) + 0, +(-Math.cos(a) * s).toFixed(3) + 0, lim(w.brightness, -1, 1)]
  }
  const pts = new Map(g.curve.map((p) => [lim(p.in, 0, 1), lim(p.out, 0, 1)]))
  if (!pts.has(0)) pts.set(0, 0)
  if (!pts.has(1)) pts.set(1, 1)
  return lookOf({
    exposure: lim(g.exposure, -2, 2), contrast: lim(g.contrast, 0.6, 1.6), highlights: lim(g.highlights, -1, 1), shadows: lim(g.shadows, -1, 1),
    bright: lim(g.brightness, -0.3, 0.3), warm: lim(g.temperature, -1, 1), tint: lim(g.tint, -1, 1), sat: lim(g.saturation, 0, 2), vibrance: lim(g.vibrance, -1, 1),
    lift: wheel(g.shadow_wheel), gamma: wheel(g.midtone_wheel), gain: wheel(g.highlight_wheel), curve: [...pts].sort((a, b) => a[0] - b[0]),
  }) ?? {}
}
// And back, to show Claude the grade a clip already has.
export function toClaude(l: Look): ClaudeGrade {
  const wheel = ([x, y, b]: Wheel = [0, 0, 0]): ClaudeWheel => ({ hue: Math.round(((Math.atan2(x, -y) * 180) / Math.PI + 360) % 360), strength: +Math.min(1, Math.hypot(x, y)).toFixed(3), brightness: b })
  return {
    exposure: l.exposure ?? 0, contrast: l.contrast ?? 1, highlights: l.highlights ?? 0, shadows: l.shadows ?? 0, brightness: l.bright ?? 0, temperature: l.warm ?? 0, tint: l.tint ?? 0,
    saturation: l.sat ?? 1, vibrance: l.vibrance ?? 0, shadow_wheel: wheel(l.lift), midtone_wheel: wheel(l.gamma), highlight_wheel: wheel(l.gain),
    curve: (l.curve ?? [[0, 0], [1, 1]]).map(([i, o]) => ({ in: i, out: o })),
  }
}

// The numbers behind the scopes, from RGBA pixels: brightness by column (waveform, 256 levels per column), the three
// channels' level counts, and the share of pixels clipped at either end. Split out so it can be checked.
export function measure(px: Uint8ClampedArray, w: number) {
  const wave = new Uint32Array(w * 256)
  const hist = [new Uint32Array(256), new Uint32Array(256), new Uint32Array(256)]
  let [lo, hi] = [0, 0]
  const n = px.length / 4
  for (let i = 0; i < n; i++) {
    const [r, g, b] = [px[i * 4], px[i * 4 + 1], px[i * 4 + 2]]
    const y = Math.round(0.2126 * r + 0.7152 * g + 0.0722 * b)
    wave[(i % w) * 256 + y]++
    hist[0][r]++
    hist[1][g]++
    hist[2][b]++
    if (y <= 2) lo++
    else if (y >= 253) hi++
  }
  return { wave, hist, black: lo / n, white: hi / n }
}
