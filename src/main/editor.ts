// The Edit section: editing projects, thumbnails for the timeline, and the ffmpeg export of a whole project.
import { randomUUID } from 'node:crypto'
import { accessSync, constants, existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { readFile, rename, symlink, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join, parse } from 'node:path'
import { cubeText, gradeKey, graded, LUT_SIZE } from '../shared/grade'
import { cubeFor } from './footage'
import { oneAtATime } from '../shared/queue'
import { ANIM, CENSOR_BLUR, LOOP, XFADE, atempo, batchesOf, BLUR, DUCK, MOVE, onFrames, peaksOf, SHAKE, SHAKE_WAVES, SLIDES, sizeOf, toFrame, upgrade, within, ZOOM_IN } from '../shared/timeline'
import type { Anim, Clean, Loop, EditProject, Effect, Key, Keys, Look, ProjectRender, Ref, Transition, VoiceFx } from '../shared/types'
import { db, dirs } from './db'
import { taskInfo } from './kie'
import { generate } from './tasks'
import { driveOf, pathOf } from './media'
import { ffmpeg, probe, run, runProgress, STRIP } from './series'

export const listProjects = () =>
  (db.prepare('SELECT data FROM edits ORDER BY updated_at DESC').all() as { data: string }[]).map((r) => upgrade(JSON.parse(r.data)))
export const saveProject = (p: EditProject) =>
  void db.prepare('INSERT INTO edits (id, data, updated_at) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at')
    .run(p.id, JSON.stringify(p), Date.now())
export const deleteProject = (id: string) => {
  db.prepare('DELETE FROM edits WHERE id = ?').run(id)
  db.prepare('DELETE FROM edit_versions WHERE edit_id = ?').run(id)
}

// Saved versions of an edit (one is kept each time it's exported, and when you save one): the newest 30 are kept.
export const listVersions = (editId: string) =>
  db.prepare('SELECT id, at, label FROM edit_versions WHERE edit_id = ? ORDER BY at DESC').all(editId) as { id: string; at: number; label: string }[]
export function getVersion(id: string) {
  const row = db.prepare('SELECT data FROM edit_versions WHERE id = ?').get(id) as { data: string } | undefined
  return row ? upgrade(JSON.parse(row.data)) : null
}
export function saveVersion(p: EditProject, label: string) {
  db.prepare('INSERT INTO edit_versions (id, edit_id, at, label, data) VALUES (?, ?, ?, ?, ?)').run(randomUUID(), p.id, Date.now(), label, JSON.stringify(p))
  db.prepare('DELETE FROM edit_versions WHERE edit_id = ? AND id NOT IN (SELECT id FROM edit_versions WHERE edit_id = ? ORDER BY at DESC LIMIT 30)').run(p.id, p.id)
}

// A small frame from a video for the timeline and the media list, made once and kept next to the media. One at a time and
// on two threads: decoding 4K takes a lot of memory (150 MB this way, 700 MB on every core), and an edit can have a
// hundred clips. Written under another name first, so quitting halfway doesn't leave a broken picture behind.
const thumbQueue = oneAtATime()
export async function thumb(ref: Ref): Promise<Ref> {
  const file = `thumb-${ref.kind}-${ref.file.replace(/\.[^.]+$/, '')}.jpg`
  const out = join(dirs.media, file)
  const part = `${out}.part.jpg`
  const make = (at: string) => run(ffmpeg(), ['-y', '-hide_banner', '-loglevel', 'error', '-threads', '2', '-ss', at, '-i', pathOf(ref), '-frames:v', '1', '-vf', 'scale=240:-2', part]).then(() => rename(part, out))
  // A clip shorter than half a second has no frame there: its first one, then.
  if (!existsSync(out)) await thumbQueue(async () => existsSync(out) || (await make('0.5').catch(() => make('0'))))
  return { kind: 'media', file }
}

// A smaller copy of a clip larger than 1080p, for the preview only (the export always reads the original): 720p on its
// short side, made once, one at a time, by the Mac's own encoder (HEVC). 10-bit stays 10-bit, so the preview's colour
// (GradeCanvas puts back what the browser drops from 10-bit) and its colour tags (HDR, log) are the original's. Kept in
// the media folder (about 30 MB a minute). None for a clip small enough already, or when the copy can't be made.
const proxyQueue = oneAtATime()
export async function proxy(ref: Ref): Promise<Ref | null> {
  const file = `proxy-${ref.kind}-${ref.file.replace(/\.[^.]+$/, '')}.mp4`
  const out = join(dirs.media, file)
  return proxyQueue(async () => {
    if (existsSync(out)) return { kind: 'media', file } as Ref
    const src = pathOf(ref)
    const head: string = await run(ffmpeg(), ['-hide_banner', '-i', src]).then(() => '', (e) => String(e.stderr ?? ''))
    const line = /Video: .*/.exec(head)?.[0] ?? ''
    const size = /\b(\d{2,5})x(\d{2,5})\b/.exec(line)
    if (!size || Math.min(+size[1], +size[2]) <= 1080) return null
    const ten = /10le|10be|p010/.test(line)
    const { seconds, video } = await probe(src)
    const part = `${out}.part.mp4`
    try {
      // Autorotated first, so iw and ih are the picture as seen: a portrait phone clip gets 720 wide.
      await runProgress([...chipFor({ video }), '-y', '-hide_banner', '-loglevel', 'error', '-i', src, '-map', '0:v:0', '-map', '0:a:0?',
        '-vf', `scale='if(gt(iw\\,ih)\\,-2\\,720)':'if(gt(iw\\,ih)\\,720\\,-2)',format=${ten ? 'p010le' : 'nv12'}`,
        '-c:v', 'hevc_videotoolbox', '-profile:v', ten ? 'main10' : 'main', '-b:v', '4M', '-tag:v', 'hvc1', '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', part],
      seconds, () => {}, Math.max(10 * 60_000, seconds * 2000))
      await rename(part, out)
      return { kind: 'media', file } as Ref
    } catch (e) {
      await unlink(part).catch(() => {})
      console.error('Proxy:', String((e as { stderr?: string }).stderr ?? e).slice(-500))
      return null
    }
  })
}

// A clip's whole sound as its own audio file, made once: copied exactly as the camera recorded it (AAC), or without loss
// (FLAC) from formats an audio file can't hold as they are. Whole, so the clip can still be trimmed longer afterwards.
export async function extractSound(ref: Ref): Promise<{ ref: Ref; seconds: number }> {
  const src = pathOf(ref)
  const { seconds, audio, codec } = await probe(src)
  if (!audio) throw new Error('This clip has no sound to extract.')
  const ext = codec === 'aac' ? '.m4a' : '.flac'
  const file = `sound-${ref.kind}-${ref.file.replace(/\.[^.]+$/, '')}${ext}`
  const out = join(dirs.media, file)
  if (!existsSync(out)) {
    const part = `${out}.part${ext}`
    await run(ffmpeg(), ['-y', '-hide_banner', '-loglevel', 'error', '-i', src, '-map', '0:a:0', '-c:a', codec === 'aac' ? 'copy' : 'flac', part])
    await rename(part, out)
  }
  return { ref: { kind: 'media', file }, seconds }
}

// An audio file's waveform for the timeline (see peaksOf), made once and kept next to the media.
export async function waveform(ref: Ref): Promise<Uint8Array> {
  const out = join(dirs.media, `wave-${ref.kind}-${ref.file.replace(/\.[^.]+$/, '')}.peaks`)
  if (existsSync(out)) return readFile(out)
  const raw = `${out}.${randomUUID()}.raw`
  try {
    await run(ffmpeg(), ['-y', '-hide_banner', '-loglevel', 'error', '-i', pathOf(ref), '-map', '0:a:0', '-ac', '1', '-ar', '8000', '-f', 's16le', raw])
    const b = await readFile(raw)
    const peaks = peaksOf(new Int16Array(b.buffer.slice(b.byteOffset, b.byteOffset + (b.length & ~1))), 8000)
    await writeFile(out, peaks)
    return peaks
  } finally {
    await unlink(raw).catch(() => {})
  }
}

// Built-in sound effects, synthesised by ffmpeg the first time they're used (free, no account): a whoosh of filtered
// noise, a pitch-dropping pop, a bell, a click, a camera shutter, a riser, a bass drop, a two-tone alert, typing.
export const SOUNDS: Record<string, { label: string; src: string }> = {
  swoosh: { label: 'Whoosh', src: "anoisesrc=d=0.7:c=pink:a=0.7,bandpass=f=1200:t=h:w=1800,volume=8dB,afade=t=in:d=0.35:curve=exp,afade=t=out:st=0.35:d=0.35" },
  riser: { label: 'Riser', src: "aevalsrc='0.4*sin(2*PI*(300*t+700*t*t))':d=1.2,afade=t=in:d=1,afade=t=out:st=1.1:d=0.1" },
  pop: { label: 'Pop', src: "aevalsrc='0.8*sin(2*PI*(900-3000*t)*t)*exp(-35*t)':d=0.15" },
  ding: { label: 'Ding', src: "aevalsrc='0.45*(sin(2*PI*1320*t)+0.4*sin(2*PI*2640*t))*exp(-3*t)':d=1.4" },
  click: { label: 'Click', src: "aevalsrc='0.9*(random(0)*2-1)*exp(-400*t)':d=0.05" },
  shutter: { label: 'Camera shutter', src: "aevalsrc='0.8*(random(0)*2-1)*(exp(-250*t)+exp(-250*(t-0.09))*gte(t\,0.09))':d=0.25" },
  drop: { label: 'Bass drop', src: "aevalsrc='0.9*sin(2*PI*(110*t-35*t*t))*exp(-1.2*t)':d=1.5" },
  alert: { label: 'Notification', src: "aevalsrc='0.5*sin(2*PI*880*t)*exp(-6*t)*lt(t\,0.18)+0.5*sin(2*PI*1320*(t-0.18))*exp(-6*(t-0.18))*gte(t\,0.18)':d=0.7" },
  typing: { label: 'Typing', src: "aevalsrc='0.5*(random(0)*2-1)*exp(-500*mod(t\,0.11))':d=1.1" },
}
// Your own sounds come after them: any sound file in media/ named pack-<its name>, such as pack-Bruh.wav. Meme clips are
// the videos there named meme-<their name>.
const named = (prefix: string) => readdirSync(dirs.media).filter((f) => f.startsWith(prefix)).sort((a, b) => a.localeCompare(b)).map((f) => ({ id: f, label: parse(f).name.slice(prefix.length) }))
export const listMemes = () => named('meme-')
export const listSounds = () => [
  ...Object.entries(SOUNDS).map(([id, x]) => ({ id, label: x.label, pack: false })),
  ...named('pack-').map((x) => ({ ...x, pack: true })),
]
export async function sound(name: string): Promise<Ref> {
  if (name.startsWith('pack-') && existsSync(join(dirs.media, basename(name)))) return { kind: 'media', file: basename(name) }
  const s = SOUNDS[name]
  if (!s) throw new Error('That sound isn’t in the list.')
  const file = `sfx-${name}.wav`
  const out = join(dirs.media, file)
  if (!existsSync(out)) await run(ffmpeg(), ['-y', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', s.src, '-ar', '48000', '-ac', '2', out])
  return { kind: 'media', file }
}

// A still from an exported video at time t, to use as the post's cover.
export async function cover(file: string, t: number): Promise<Ref> {
  const out = `cover-${file.replace(/\.[^.]+$/, '')}-${Math.round(t * 10)}.png`
  await run(ffmpeg(), ['-y', '-hide_banner', '-loglevel', 'error', '-ss', f3(Math.max(0, t)), '-i', join(dirs.media, file), '-frames:v', '1', join(dirs.media, out)])
  return { kind: 'media', file: out }
}

const even = (n: number) => Math.round(n / 2) * 2
const f3 = (n: number) => n.toFixed(3)
const f6 = (n: number) => n.toFixed(6)

// A picture's colour: brightness, contrast and saturation with eq, warmth as a colour temperature (6500 K neutral).
// A clip's grade: its colour table (shared/grade, the same the preview draws with), written once per grade. The picture
// goes to 16-bit RGB with the HD (bt709) matrix both ways (ffmpeg's default SD matrix shifted colours) and comes back as
// full-chroma YUV for the main track, or stays RGB, with its transparency, for an overlay (which goes to RGBA next).
export function lookFilter(look?: Look, rgbOut = false) {
  if (!graded(look)) return ''
  const dir = join(tmpdir(), 'locco-looks')
  const file = join(dir, `${gradeKey(look)}.cube`)
  if (!existsSync(file)) (mkdirSync(dir, { recursive: true }), writeFileSync(file, cubeText(look, LUT_SIZE, look.lut ? cubeFor(look.lut) : undefined, look.conv ? cubeFor(look.conv) : undefined)))
  return `,scale=in_color_matrix=bt709,format=${rgbOut ? 'gbrap16le' : 'gbrp16le'},lut3d=file='${file.replace(/'/g, "\\\\'")}':interp=trilinear` + (rgbOut ? '' : ',scale=out_color_matrix=bt709,format=yuv444p16le')
}
// Lowering music under speech: a volume that follows duckGain() in shared/timeline, as an ffmpeg expression in the
// item's own time.
function duckFilter(spans: [number, number][] | undefined, level: number) {
  if (!spans?.length) return ''
  const r = DUCK.ramp
  const term = ([a, b]: [number, number]) => `min(1\\,min(max(0\\,(t-${f3(a - r)})/${r})\\,max(0\\,(${f3(b + r)}-t)/${r})))`
  const g = spans.map(term).reduce((x, y) => `max(${x}\\,${y})`)
  return `,volume=1-${f3(1 - level)}*${g}:eval=frame`
}
// A keyframed setting as an ffmpeg expression of T (seconds from the item's start): straight lines between keys, held
// before the first and after the last, eased from a key with ease, as valueAt() in shared/timeline. Without keys, the plain value.
function keyExpr(keys: Key[] | undefined, plain: number, T: string) {
  if (!keys?.length) return f3(plain)
  let e = f3(keys.at(-1)!.v)
  for (let i = keys.length - 1; i > 0; i--) {
    const [a, b] = [keys[i - 1], keys[i]]
    const f = `(${T}-${f3(a.t)})/${f3(Math.max(0.001, b.t - a.t))}`
    e = `if(lt(${T}\\,${f3(b.t)})\\,${f3(a.v)}+(${f3(b.v - a.v)})*${a.ease ? `(${f})*(${f})*(3-2*(${f}))` : f}\\,${e})`
  }
  return `if(lt(${T}\\,${f3(keys[0].t)})\\,${f3(keys[0].v)}\\,${e})`
}
// A sound's level and place, in its own seconds: volume (keyframed or not), fades in and out over `len`, and its
// left-right balance.
function soundFilter(s: { volume: number; fadeIn: number; fadeOut: number; balance: number; clean?: Clean; voice?: VoiceFx; keys?: Keys }, len: number, duck = '') {
  return cleanFilter(s.clean) + (s.voice ? `,${VOICE[s.voice]}` : '') + levelFilter(s, len, duck)
}
// Voice cleanup: rumble under 80 Hz cut, then FFT noise reduction that keeps learning the noise as it changes (wind,
// passing traffic). Its noise floor matters most: measured on pink noise under a tone, light took the noise down ~7 dB
// and strong ~18 dB, the tone unchanged.
// Voice effects. Deep and high change the pitch by 4 semitones and play it back at the same speed (asetrate shifts both,
// atempo puts the speed back); the sound is 48 kHz here. Robot keeps each frequency's strength and drops its phase,
// which costs it 9 dB (measured on pink noise), put back. Echo stays within 1.5 dB.
const VOICE: Record<VoiceFx, string> = {
  deep: 'asetrate=48000*0.7937,aresample=48000,atempo=1.26',
  high: 'asetrate=48000*1.26,aresample=48000,atempo=0.7937',
  echo: 'aecho=1:0.8:120|240:0.35|0.18',
  radio: 'highpass=f=300,lowpass=f=3400,acompressor=threshold=0.1:ratio=6:makeup=2',
  robot: "afftfilt=real='hypot(re\\,im)':imag='0':win_size=512:overlap=0.75,volume=9dB",
}
const cleanFilter = (clean?: Clean) => (clean ? `,highpass=f=80,afftdn=${clean === 'strong' ? 'nr=24:nf=-30' : 'nr=12:nf=-40'}:tn=1` : '')
function levelFilter(s: { volume: number; fadeIn: number; fadeOut: number; balance: number; keys?: Keys }, len: number, duck: string) {
  const fades = [s.fadeIn > 0 && `afade=t=in:d=${f3(s.fadeIn)}`, s.fadeOut > 0 && `afade=t=out:st=${f3(Math.max(0, len - s.fadeOut))}:d=${f3(s.fadeOut)}`].filter(Boolean)
  return `,volume=${keyExpr(s.keys?.volume, s.volume, 't')}${s.keys?.volume ? ':eval=frame' : ''}${duck}` + fades.map((f) => `,${f}`).join('') +
    // Balance turns the other side down (left at -1 is the left channel alone, at full level).
    (s.balance ? `,pan=stereo|c0=${f3(Math.min(1, 1 - s.balance))}*c0|c1=${f3(Math.min(1, 1 + s.balance))}*c1` : '')
}

// Movement inside a clip, a zoom transition and keyframed zoom, with ffmpeg's zoompan, frame by frame, on a frame made 1.5x
// larger first so the slow move doesn't step. Matches motionAt() in shared/timeline, which the preview uses. A zoomed
// frame is cropped where pan and tilt say.
function moveFilter(c: ProjectRender['main'][number], seconds: number, W: number, H: number, fps: number) {
  const zoomIn = c.transition?.type === 'zoom'
  const keyed = !!c.keys?.zoom?.length
  if (!c.motion && !zoomIn && !keyed) return ''
  const F = Math.max(1, Math.round(seconds * fps))
  const p = `min(on/${F}\\,1)`
  const motion = c.motion
  const base = motion === 'push-in' ? `(1+${MOVE}*${p})` : motion === 'pull-out' ? `(1+${MOVE}*(1-${p}))` : motion ? `${1 + MOVE}` : '1'
  const frames = Math.round((c.transition?.seconds ?? ZOOM_IN.seconds) * fps)
  const settle = zoomIn ? `*(1+${ZOOM_IN.scale}*max(0\\,1-on/${frames}))` : ''
  const z = `${base}${settle}${keyed ? `*(${keyExpr(c.keys!.zoom, 1, `(on/${fps})`)})` : ''}`
  const [px, py] = [f3((c.pan + 1) / 2), f3((c.tilt + 1) / 2)]
  const x = motion === 'pan-left' ? `(iw-iw/zoom)*(1-${p})` : motion === 'pan-right' ? `(iw-iw/zoom)*${p}` : `(iw-iw/zoom)*${px}`
  return `,scale=${even(W * 1.5)}:${even(H * 1.5)},zoompan=z=${z}:x=${x}:y=(ih-ih/zoom)*${py}:d=1:s=${W}x${H}:fps=${fps}`
}

// A video-track clip's effects, on the W×H frame (as the preview's: CSS filters, and shared/timeline for blur and shake).
// Sepia is CSS's own matrix.
function fxFilter(fx: Effect[] | undefined, W: number, H: number) {
  const wave = (ws: readonly (readonly number[])[]) => ws.map(([f, ph, a]) => `${a}*sin(t*${f}+${ph})`).join('+')
  const one: Record<Effect, string> = {
    bw: 'hue=s=0',
    sepia: 'colorchannelmixer=.393:.769:.189:0:.349:.686:.168:0:.272:.534:.131',
    invert: 'negate',
    blur: `gblur=sigma=${f3(W * BLUR)}`,
    vignette: 'vignette',
    grain: 'noise=c0s=18:c0f=t+u',
    stabilize: '', // on the clip's own frames, before it's framed (stabilizeFilter)
    shake: `scale=${even(W * (1 + 2 * SHAKE))}:${even(H * (1 + 2 * SHAKE))},crop=${W}:${H}:(iw-ow)/2*(1+(${wave(SHAKE_WAVES.x)})):(ih-oh)/2*(1+(${wave(SHAKE_WAVES.y)}))`,
  }
  return (fx ?? []).filter((f) => one[f]).map((f) => `,${one[f]}`).join('')
}
// Stabilising a clip with ffmpeg's deshake, on its own frames before it's framed (vid.stab's two passes would be smoother,
// but this ffmpeg can't read its own measurements back), then cropped 7% to hide the moving edges. Measured on a shaky
// test clip: frame-to-frame movement down from 29.9 to 16.8. Export only: the preview shows the clip as shot.
const stabilizeFilter = (on?: boolean) => (on ? ',deshake=rx=48:ry=48:edge=mirror,crop=trunc(iw/1.08/2)*2:trunc(ih/1.08/2)*2' : '')

// An overlay or a text coming in and going out, as animAt() in shared/timeline: fades on its own seconds (`len` long),
// pop as a size following T (its own seconds) and slides as the offset to add to its place (parts of the frame) at T.
function animFilters(enter: Anim | undefined, exit: Anim | undefined, len: number, T: string) {
  if (enter === 'type') enter = undefined // a typed text is several pictures already
  const d = Math.min(ANIM.seconds, len / 2)
  const [fin, fout] = [`min(1\\,max(0\\,${T}/${f3(d)}))`, `min(1\\,max(0\\,(${f3(len)}-${T})/${f3(d)}))`]
  const pop = (f: string) => `(${ANIM.pop}+${1 - ANIM.pop}*(1+2.70158*pow(${f}-1\\,3)+1.70158*pow(${f}-1\\,2)))`
  const fades = [enter && `fade=t=in:st=0:d=${f3(d)}:alpha=1`, exit && `fade=t=out:st=${f3(Math.max(0, len - d))}:d=${f3(d)}:alpha=1`].filter(Boolean).map((f) => `,${f}`).join('')
  const scale = enter === 'pop' || exit === 'pop' ? `${enter === 'pop' ? pop(fin) : '1'}*${exit === 'pop' ? pop(fout) : '1'}` : ''
  const offset = (axis: 0 | 1) => {
    const [i, o] = [SLIDES[enter!]?.[axis] ?? 0, SLIDES[exit!]?.[axis] ?? 0]
    return [i && `${-i * ANIM.slide}*pow(1-${fin}\\,3)`, o && `${o * ANIM.slide}*pow(1-${fout}\\,3)`].filter(Boolean).join('+') || '0'
  }
  return { fades, scale, x: offset(0), y: offset(1) }
}

// A loop while it's on screen, as loopAt() in shared/timeline, `from` seconds in at T = 0: a size (pulse) and an upward
// hop (bounce, parts of the frame).
function loopFilters(loop: Loop | undefined, from: number, T: string) {
  const ph = `(2*PI*(${T}+${f3(from)})/${LOOP.seconds})`
  return { scale: loop === 'pulse' ? `(1+${LOOP.pulse}*(0.5-0.5*cos(${ph})))` : '', y: loop === 'bounce' ? `-${LOOP.bounce}*abs(sin(${ph}/2))` : '0' }
}
const sizeFilter = (...exprs: string[]) => (exprs.some(Boolean) ? `,scale=w='max(2\\,iw*${exprs.filter(Boolean).join('*')})':h=-1:eval=frame` : '')

// A video-track picture fitted to the W×H frame: cropped to fill it (reframed by pan and tilt), whole with bars in the
// background colour, or whole over a blurred copy of itself filling the frame. Zoom enlarges it first (a whole picture
// zoomed past the frame is cropped where pan and tilt say); flip mirrors it.
function framing(c: ProjectRender['main'][number], from: string, to: string, W: number, H: number, bg: string) {
  const zoom = c.keys?.zoom?.length ? 1 : c.zoom // keyframed zoom happens in moveFilter
  const [w, h] = [even(W * zoom), even(H * zoom)]
  const [px, py] = [f3((c.pan + 1) / 2), f3((c.tilt + 1) / 2)]
  const flip = c.flip ? 'hflip,' : ''
  const whole = `scale=${w}:${h}:force_original_aspect_ratio=decrease:force_divisible_by=2,crop=min(iw\\,${W}):min(ih\\,${H}):(iw-ow)*${px}:(ih-oh)*${py}`
  if (c.fit === 'fit') return `[${from}]${flip}${whole},pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2:color=${bg}[${to}]`
  if (c.fit === 'blur')
    return `[${from}]${flip}split=2[${to}a][${to}b];[${to}a]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},boxblur=${Math.round(W / 40)}:2[${to}c];` +
      `[${to}b]${whole}[${to}d];[${to}c][${to}d]overlay=(W-w)/2:(H-h)/2[${to}]`
  return `[${from}]${flip}scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${W}:${H}:(iw-${W})*${px}:(ih-${H})*${py}[${to}]`
}

// Where an export and its working files are written: on the external drive its clips are on, if any (in "Locco exports",
// with a link in the media folder), so a long export doesn't need room on the Mac. A drive that can't be written to is skipped.
function exportDir(req: ProjectRender): string {
  const drive = !req.preview && [...req.main, ...req.overlays].map((c) => driveOf(pathOf(c.ref))).find(Boolean)
  if (!drive) return dirs.media
  const dir = join(drive, 'Locco exports')
  try {
    mkdirSync(dir, { recursive: true })
    accessSync(dir, constants.W_OK)
    return dir
  } catch {
    return dirs.media
  }
}

// Text pictures are made fresh for each render and deleted after it; two renders at once can share one (they're stored by
// content), so a picture goes only when no render still uses it.
const textsInUse = new Map<string, number>()
export async function renderProject(req: ProjectRender, onProgress: (done: number) => void = () => {}): Promise<string> {
  const texts = [...new Set(req.texts.map((t) => pathOf(t.ref)))]
  texts.forEach((f) => textsInUse.set(f, (textsInUse.get(f) ?? 0) + 1))
  try {
    return await renderOnce(req, onProgress, exportDir(req))
  } finally {
    for (const f of texts) {
      const left = (textsInUse.get(f) ?? 1) - 1
      if (left > 0) textsInUse.set(f, left)
      else (textsInUse.delete(f), await unlink(f).catch(() => {}))
    }
  }
}

// The main track becomes one picture-and-sound stream: clips trimmed, reversed, sped, framed, moved, held; stills shown
// for their length; dips through black or white at cuts; crossfades where clips overlap. Overlays and texts are laid on
// top in their tracks' order, at their times and places (keyframed where they have keys); every sound is trimmed, sped,
// faded, balanced, placed and mixed, then evened out to -14 LUFS.
// A long edit is made in batches (batchesOf in shared/timeline), two at a time, so ffmpeg never opens more than ~20 clips
// at once. Each is finished, with its overlays and texts and the final picture quality, and the batches are then joined
// as they are, without encoding the picture again; only the sound is mixed over the whole video.
// `part` marks one such batch, whose own sound stays uncompressed: `after` is the transition into the clip that follows it
// (for a dip through black or white across the batch's end), `signal` stops it when another batch failed, and `colour` is
// the whole video's colour tags.
async function renderOnce(req: ProjectRender, onProgress: (done: number) => void, dir: string, part?: { after?: Transition; signal: AbortSignal; colour: string }): Promise<string> {
  if (!req.main.length) throw new Error('Put at least one clip on the video track first.')
  const gone = [...req.main, ...req.overlays, ...req.audio].find((x) => !existsSync(pathOf(x.ref)))
  if (gone) throw new Error(`A file this edit uses is missing (${gone.ref.file}). If it’s on an external drive, connect the drive. If it was moved to the Trash, put it back, or delete the clip marked missing.`)
  const [W, H] = sizeOf(req.aspect, req.resolution)
  const fps = req.fps || 30
  req = { ...req, main: onFrames(req.main, fps), overlays: onFrames(req.overlays, fps), texts: onFrames(req.texts, fps) }
  // A frame's own time, a quarter of a frame early: rounded the wrong way, a thing would start or end a frame late.
  const at = (t: number) => f6(t - 0.25 / fps)
  const bg = /^#[0-9a-f]{6}$/i.test(req.background) ? req.background : '#000000'
  const args = ['-y', '-hide_banner', '-loglevel', 'error']
  const filters: string[] = []
  let n = 0
  const total = Math.max(...req.main.map((c) => c.start + c.length))
  const probeOf = (c: { media: string; ref: Ref }) => (c.media === 'video' ? probe(pathOf(c.ref)) : Promise.resolve({ seconds: 0, audio: false, video: undefined, hdr: undefined }))
  const info = await Promise.all(req.main.map(probeOf))
  const overlayInfo = await Promise.all(req.overlays.map(probeOf))
  // The video's colour tags: HD's, unless it opens on an ungraded HDR clip, which looks washed out without its own. One
  // set for every batch: joined, they all get the first one's.
  const hdr = graded(req.main[0].look) ? undefined : info[0].hdr
  const colour = part?.colour ?? `setparams=range=tv:${hdr ? `color_primaries=bt2020:color_trc=${hdr}:colorspace=bt2020nc` : 'color_primaries=bt709:color_trc=bt709:colorspace=bt709'}`
  const AF = 'aformat=sample_rates=48000:channel_layouts=stereo'
  let [video, sound] = ['v0', 'a0']
  // A part of the video: from its first second to its last, on whole frames.
  const [from, to] = req.range ? [toFrame(Math.max(0, req.range[0]), fps), toFrame(Math.min(total, req.range[1]), fps)] : [0, total]
  if (!part && to - from < 0.2) throw new Error('The part to export is too short: choose at least a fifth of a second.')
  const batches = (part ? [] : batchesOf(req.main)).map((g, k, all) => ({ main: g, at: g[0].start, end: g.at(-1)!.start + g.at(-1)!.length, after: all[k + 1]?.[0].transition }))
  const joined = batches.length > 1 && !req.range
  const partsShare = joined ? 0.95 : 0.8 // of the progress bar
  const temps: string[] = []
  // Where the joined batches start: an export of a part only makes the batches it touches.
  let first = 0
  if (batches.length > 1) {
    const todo = batches.filter((b) => b.at < to && b.end > from)
    first = todo[0].at
    const done = todo.map(() => 0)
    const all = todo.reduce((t, b) => t + b.end - b.at, 0)
    const stop = new AbortController()
    const queue = [...todo.entries()]
    const worker = async () => {
      for (let next = queue.shift(); next && !stop.signal.aborted; next = queue.shift()) {
        const [k, b] = next
        const own = <T extends { start: number; length: number }>(xs: T[]) => within(xs, b.at, b.end).map((x) => ({ ...x, start: x.start - b.at }))
        const file = await renderOnce({ ...req, name: 'part', main: b.main.map((c) => ({ ...c, start: c.start - b.at })), overlays: own(req.overlays).map((o) => ({ ...o, sound: false })), texts: own(req.texts), audio: [], normalize: false, range: undefined },
          (f) => ((done[k] = f * (b.end - b.at)), onProgress((partsShare * done.reduce((t, x) => t + x, 0)) / all)), dir, { after: b.after, signal: stop.signal, colour })
        temps[k] = join(dir, file)
      }
    }
    let failed: unknown
    await Promise.all(Array.from({ length: 2 }, () => worker().catch((e) => ((failed ??= e), stop.abort()))))
    const list = join(dirs.media, `parts-${randomUUID()}.txt`)
    if (!failed) await writeFile(list, temps.map((t) => `file '${t.replace(/'/g, "'\\''")}'`).join('\n')).catch((e) => (failed = e))
    if (failed) {
      await Promise.all(temps.filter(Boolean).map((t) => unlink(t).catch(() => {})))
      throw failed
    }
    temps.push(list)
    // Opened twice, picture from one and sound from the other: from a single input, loudness evening's ~3 s look-ahead on
    // the sound froze the picture for the last seconds of each part.
    args.push('-f', 'concat', '-safe', '0', '-i', list, '-f', 'concat', '-safe', '0', '-i', list)
    filters.push(`[1:a]adelay=${Math.round(first * 48000)}S:all=1[maina]`)
    ;[video, sound] = ['0:v', 'maina']
    n = 2
  } else req.main.forEach((c, i) => {
    const len = f3(c.length)
    const frames = Math.round(c.length * fps)
    const samples = Math.round(c.length * 48000)
    // A clip's file is opened at its in point (-ss before -i seeks, then decodes to the exact frame) instead of decoded
    // from the start and thrown away up to it: a cut 12 minutes into a recording used to decode those 12 minutes. Two
    // decoding threads each: a 4K HEVC decoder holds frames per thread, and measured, 2 kept memory low at little cost.
    const seek = c.media === 'video' ? f3(c.in) : '0'
    if (c.media === 'image') args.push('-threads', '1', '-loop', '1', '-t', len, '-i', pathOf(c.ref))
    else args.push(...chipFor(info[i]), '-threads', '2', '-ss', seek, '-t', f3(c.out - c.in + 0.5), '-i', pathOf(c.ref))
    const playable = c.media === 'image' ? c.length : Math.min(c.length, (c.out - c.in) / c.speed)
    const frame = `fps=${fps},setsar=1` + lookFilter(c.look) + moveFilter(c, playable, W, H, fps) + fxFilter(c.fx, W, H) + ',format=yuv420p'
    // A dip through black or white: this clip fades in from it, and the clip before fades out to it.
    const dip = (t?: ProjectRender['main'][number]['transition']) => (t?.type === 'black' || t?.type === 'flash' ? t : undefined)
    const [into, next] = [dip(c.transition), dip(i + 1 < req.main.length ? req.main[i + 1].transition : part?.after)]
    const fades = [
      into && `fade=t=in:st=0:d=${f3(into.seconds)}${into.type === 'flash' ? ':color=white' : ''}`,
      next && `fade=t=out:st=${f3(Math.max(0, c.length - next.seconds))}:d=${f3(next.seconds)}${next.type === 'flash' ? ':color=white' : ''}`,
    ].filter(Boolean).map((f) => `,${f}`).join('')
    const back = c.reverse ? ',reverse' : ''
    if (c.media === 'image') filters.push(framing(c, `${n}:v`, `fr${i}`, W, H, bg))
    else filters.push(`[${n}:v]trim=start=0:end=${f3(c.out - c.in)},setpts=PTS-STARTPTS${stabilizeFilter(c.fx?.includes('stabilize'))}${back},setpts=(PTS-STARTPTS)/${c.speed}[src${i}]`, framing(c, `src${i}`, `fr${i}`, W, H, bg))
    // A censor box: that part of the frame, blurred, laid back over it.
    let pic = `fr${i}`
    const cz = c.censor
    if (cz) {
      const [w, h] = [even(W * cz.w), even(H * cz.h)]
      const [x, y] = [Math.round(Math.min(W - w, Math.max(0, W * cz.x - w / 2))), Math.round(Math.min(H - h, Math.max(0, H * cz.y - h / 2)))]
      filters.push(`[fr${i}]${frame},split=2[ca${i}][cb${i}]`, `[cb${i}]crop=${w}:${h}:${x}:${y},gblur=sigma=${f3(W * CENSOR_BLUR)}[cc${i}]`, `[ca${i}][cc${i}]overlay=${x}:${y},format=yuv420p[cz${i}]`)
      pic = `cz${i}`
    }
    // Cut to an exact number of frames, and its sound to as many samples, so picture and sound are equally long.
    filters.push(`[${pic}]${cz ? 'null' : frame},tpad=stop_mode=clone:stop_duration=${f3(c.length + 30)},trim=end_frame=${frames},setpts=PTS-STARTPTS${fades},settb=AVTB[v${i}]`)
    n++
    // Its sound is opened apart from its picture. Read together, sound that waits (for a crossfade, or loudness evening's
    // 3 s look-ahead) made the pictures read with it wait too: 2 GB of 4K for each crossfade.
    const heard = c.media === 'video' && c.sound && info[i].audio
    if (heard) args.push('-vn', '-ss', seek, '-t', f3(c.out - c.in + 0.5), '-i', pathOf(c.ref))
    filters.push(heard
      ? `[${n}:a]atrim=start=0:end=${f3(c.out - c.in)},asetpts=PTS-STARTPTS${c.reverse ? ',areverse' : ''},${atempo(c.speed)},${AF}${soundFilter(c, playable)},apad,atrim=end_sample=${samples},asetpts=PTS-STARTPTS[a${i}]`
      : `anullsrc=r=48000:cl=stereo,atrim=end_sample=${samples}[a${i}]`)
    if (heard) n++
  })
  // Joined in order: a crossfade where a clip overlaps the one before (offset is where the overlap starts), a cut elsewhere.
  // Every clip ends on the same time base as concat's output (settb=AVTB above): xfade refuses a cut followed by a fade otherwise.
  if (!temps.length) req.main.slice(1).forEach((c, k) => {
    const i = k + 1
    const before = req.main[k]
    const d = before.start + before.length - c.start
    if (XFADE[c.transition?.type ?? 'black'] && d > 0.01)
      filters.push(`[${video}][v${i}]xfade=transition=${XFADE[c.transition!.type]}:duration=${f6(d)}:offset=${at(c.start)}[xv${i}]`, `[${sound}][a${i}]acrossfade=ns=${Math.round(d * 48000)}[xa${i}]`)
    else filters.push(`[${video}][${sound}][v${i}][a${i}]concat=n=2:v=1:a=1[xv${i}][xa${i}]`)
    ;[video, sound] = [`xv${i}`, `xa${i}`]
  })
  const abase = sound
  const mix: string[] = []
  // Overlays and texts, drawn in their tracks' order (joined batches have theirs already). In a batch, one that began
  // before it has a start below 0.
  // Each is there for exactly its own frames, plus one that's never seen: overlay lets go of the last one at once.
  // (Not by overlay's enable=, which it reads a frame off; and in microseconds, or its start is rounded down a frame.)
  const placed = (x: { start: number; length: number }) => `trim=end_frame=${Math.round(x.length * fps) + 1},settb=AVTB,setpts=PTS-STARTPTS+(${at(x.start)})/TB`
  type Layer = { layer: number; i: number; overlay?: ProjectRender['overlays'][number]; text?: ProjectRender['texts'][number] }
  const layers: Layer[] = [...req.overlays.map((o, i) => ({ layer: o.layer, overlay: o, i })), ...req.texts.map((t, i) => ({ layer: t.layer, text: t, i }))].sort((a, b) => a.layer - b.layer)
  for (const l of batches.length > 1 ? [] : layers) {
    if (l.overlay) {
      const [o, i] = [l.overlay, l.i]
      if (o.media === 'image') args.push('-threads', '1', '-loop', '1', '-framerate', String(fps), '-t', f3(o.length + 2 / fps), '-i', pathOf(o.ref))
      else args.push(...chipFor(overlayInfo[i]), '-threads', '2', '-ss', f3(o.in), '-t', f3(o.out - o.in + 0.5), '-i', pathOf(o.ref)) // opened at its in point, as main clips
      // Cropped, mirrored and sized, then turned (the corners stay see-through) and faded; turn and fade can follow keys
      // (t is its own seconds here), its place too (t is the video's seconds there). A keyed turn gets a canvas wide enough
      // for any angle.
      const k = o.keys ?? {}
      const c = o.crop
      const crop = c ? `crop=iw*${f3(1 - c.l - c.r)}:ih*${f3(1 - c.t - c.b)}:iw*${f3(c.l)}:ih*${f3(c.t)},` : ''
      const size = `scale=${even(W * o.scale)}:-2`
      const deg = keyExpr(k.rotate, o.rotate, 't')
      // (c=none would leave the last frame's pixels around a turning picture: the corners are filled see-through instead.)
      const rad = f3((o.rotate * Math.PI) / 180)
      const turn = k.rotate?.length ? `,rotate=(${deg})*PI/180:c=black@0:ow=hypot(iw\\,ih):oh=ow` : o.rotate ? `,rotate=${rad}:c=black@0:ow=rotw(${rad}):oh=roth(${rad})` : ''
      const fade = k.opacity?.length ? `,geq=r=r(X\\,Y):g=g(X\\,Y):b=b(X\\,Y):a=alpha(X\\,Y)*(${keyExpr(k.opacity, o.opacity, 'T')})` : o.opacity < 1 ? `,colorchannelmixer=aa=${f3(o.opacity)}` : ''
      // Green screen: its colour taken out first (ffmpeg's chromakey, which the preview's GradeCanvas copies).
      const key = o.chroma ? `chromakey=0x${o.chroma.color.replace('#', '')}:${f3(o.chroma.similarity)}:0.06,` : ''
      const look = `${crop}${o.flip ? 'hflip,' : ''}${key}${size}${lookFilter(o.look, true)},format=rgba${fade}${turn}`
      const chain = o.media === 'image' ? look
        : `trim=start=0:end=${f3(o.out - o.in)},setpts=(PTS-STARTPTS)/${o.speed},fps=${fps},${look},tpad=stop_mode=clone:stop_duration=${f3(o.length + 30)}`
      const T = `(t-(${f3(o.start)}))`
      // Coming in and going out: pop sizes it (t is its own seconds here), slides move its place.
      const an = animFilters(o.enter, o.exit, o.length, 't')
      const move = animFilters(o.enter, o.exit, o.length, T)
      const pop = sizeFilter(an.scale, loopFilters(o.loop, 0, 't').scale)
      const hop = loopFilters(o.loop, 0, T).y
      const at = `overlay=x=${W}*(${keyExpr(k.x, o.x, T)}+${move.x})-overlay_w/2:y=${H}*(${keyExpr(k.y, o.y, T)}+${move.y}+${hop})-overlay_h/2`
      filters.push(`[${n}:v]${chain}${pop}${an.fades},${placed(o)}[ol${i}]`,
        ...(o.blend ? [] : [`[${video}][ol${i}]${at}:eof_action=pass[olv${i}]`]))
      // Blended: laid on a frame of the colour that blending leaves unchanged (black for screen, white for multiply, grey for
      // overlay), which is then blended with the video in RGB, the video as the backdrop (as CSS's mix-blend-mode).
      if (o.blend) filters.push(`[${video}]split=2[bm${i}][bb${i}]`, `[bb${i}]drawbox=c=${{ screen: 'black', multiply: 'white', overlay: '0x808080' }[o.blend]}:t=fill[bn${i}]`,
        `[bn${i}][ol${i}]${at}:eof_action=pass,scale=in_color_matrix=bt709,format=gbrp[bo${i}]`, `[bm${i}]scale=in_color_matrix=bt709,format=gbrp[bf${i}]`,
        `[bf${i}][bo${i}]blend=all_mode=${o.blend},scale=out_color_matrix=bt709,format=yuv420p[olv${i}]`)
      video = `olv${i}`
      n++
    } else if (l.text) {
      // Each text's picture runs only for its own length, moved to its start (word-by-word captions make hundreds of
      // these; looping each one for the whole video made exports crawl).
      const [t, i] = [l.text, l.i]
      args.push('-threads', '1', '-loop', '1', '-framerate', String(fps), '-t', f3(t.length + 2 / fps), '-i', pathOf(t.ref))
      // A whole-frame picture: pop grows it from the text's centre, slides move it.
      const T = `(t-(${f3(t.start)}))`
      const an = animFilters(t.enter, t.exit, t.length, 't')
      const move = animFilters(t.enter, t.exit, t.length, T)
      const pop = sizeFilter(an.scale, loopFilters(t.loop, t.loopFrom ?? 0, 't').scale)
      const hop = loopFilters(t.loop, t.loopFrom ?? 0, T).y
      filters.push(`[${n}:v]scale=${W}:${H},format=rgba${pop}${an.fades},${placed(t)}[tx${i}]`,
        `[${video}][tx${i}]overlay=x=${W}*(${f3(t.cx)}+${move.x})-overlay_w*${f3(t.cx)}:y=${H}*(${f3(t.cy)}+${move.y}+${hop})-overlay_h*${f3(t.cy)}:eof_action=pass[ov${i}]`)
      video = `ov${i}`
      n++
    }
  }
  // Every sound that isn't a main clip's own: overlay videos' and the audio tracks'.
  const sounds: (Omit<ProjectRender['audio'][number], 'duckTo' | 'reverse'> & Partial<ProjectRender['audio'][number]>)[] =
    [...req.overlays.filter((o, i) => o.media === 'video' && o.sound && overlayInfo[i].audio), ...req.audio]
  sounds.forEach((a, i) => {
    args.push('-vn', '-ss', f3(a.in), '-t', f3(a.out - a.in + 0.5), '-i', pathOf(a.ref)) // opened at its in point, as main clips
    const len = Math.max(0.1, (a.out - a.in) / (a.speed || 1))
    const ms = Math.max(0, Math.round(a.start * 1000))
    filters.push(`[${n}:a]atrim=start=0:end=${f3(a.out - a.in)},asetpts=PTS-STARTPTS${a.reverse ? ',areverse' : ''},${atempo(a.speed || 1)},${AF}${soundFilter(a, len, duckFilter(a.duck, a.duckTo ?? 1))},adelay=${ms}|${ms}[au${i}]`)
    mix.push(`[au${i}]`)
    n++
  })
  // An export of a part is cut out before its loudness is evened, so it's evened for itself.
  const cut = req.range ? `,atrim=start_sample=${Math.round(from * 48000)}:end_sample=${Math.round(to * 48000)},asetpts=PTS-STARTPTS` : ''
  // Evened out to -14 LUFS (with peaks kept under -1.5 dB), the loudness TikTok, Reels and YouTube play at.
  // Not over pure silence (no clip with sound, no music or voice): loudnorm turns silence into NaN, which the AAC
  // encoder refuses, failing the export.
  const heard = mix.length > 0 || req.main.some((c, i) => c.media === 'video' && c.sound && info[i].audio)
  const level = req.normalize && heard ? `,loudnorm=I=-14:TP=-1.5:LRA=11,${AF}` : ''
  // Gaps of a few milliseconds are filled with silence: in the file they'd be holes in the sound, and QuickTime can go
  // silent after one. Then cut to the picture's length, which loudness evening rounds up to a tenth of a second.
  const fill = `,aresample=async=1:min_hard_comp=0.01,atrim=end_sample=${Math.round((to - from) * 48000)}`
  filters.push(`[${abase}]${mix.length ? `${mix.join('')}amix=inputs=${mix.length + 1}:duration=first:normalize=0` : 'anull'}${cut}${level}${fill}[aout]`)
  const high = req.quality === 'high'
  // Joined batches are copied as they are, unless only a part is exported, which can start between their key frames.
  // Cut to its frames, because an overlay running past the end would hold the last one.
  if (!joined) filters.push(`[${video}]trim=start_frame=${Math.round((from - first) * fps)}:end_frame=${Math.round((to - first) * fps)},setpts=PTS-STARTPTS,${colour}[vout]`)
  // Every filter starts a thread per core, and hundreds of items' filters together pass what macOS allows one program.
  if (n > 40) args.push('-filter_complex_threads', '2')
  args.push('-filter_complex', filters.join(';'), ...(joined ? ['-map', '0:v', '-c:v', 'copy'] : ['-map', '[vout]', ...encoder(high, !!req.preview, fps)]), '-map', '[aout]')
  if (part) {
    // (MOV, not MKV: MKV rounds frame times to milliseconds, and the joined video would keep those.)
    const file = `part-${randomUUID()}.mov`
    await runProgress([...args, '-c:a', 'pcm_s16le', join(dir, file)], total, onProgress, Math.max(45 * 60, total * 12) * 1000, part.signal).catch((e) => (unlink(join(dir, file)).catch(() => {}), exportError(e)))
    return file
  }
  const safe = req.name.replace(/[^a-z0-9-]+/gi, '-').slice(0, 60) || 'edit'
  const file = req.preview ? `preview-${safe}.mp4` : `${safe}-${Date.now()}.mp4`
  args.push('-c:a', 'aac', '-b:a', high ? '256k' : '160k', ...STRIP, '-movflags', '+faststart', join(dir, file))
  try {
    // Far longer than a working export takes: only there for a stuck one.
    await runProgress(args, to - from, (f) => onProgress(temps.length ? partsShare + (1 - partsShare) * f : f), Math.max(45 * 60, to * 12) * 1000).catch((e) => (unlink(join(dir, file)).catch(() => {}), exportError(e)))
    if (dir !== dirs.media) await symlink(join(dir, file), join(dirs.media, file))
  } finally {
    await Promise.all(temps.map((t) => unlink(t).catch(() => {})))
  }
  return file
}

// Clips are read and the video is written by the Mac's video chip: measured on an M4 with 4K footage, as good as x264
// (VMAF 99.5 and 99.1 in high, at the same file size) and 4x faster. Its quality scale only works on Apple silicon; an
// Intel Mac keeps x264. A key frame every 2 seconds, and always yuv420p: a crossfade alone comes out as yuv444p, which
// QuickTime can't show.
const encoder = (high: boolean, preview: boolean, fps: number) => [
  ...(process.arch === 'arm64' ? ['-c:v', 'h264_videotoolbox', '-q:v', preview ? '45' : high ? '78' : '65']
    : ['-c:v', 'libx264', '-preset', preview ? 'ultrafast' : high ? 'medium' : 'veryfast', '-crf', preview ? '28' : high ? '16' : '20']),
  '-g', String(fps * 2), '-pix_fmt', 'yuv420p',
]
// (Other formats stay with the processor: some, such as ProRes 4444, can be see-through, which the chip's reader may drop.)
const chipFor = (file: { video?: string }) => (file.video === 'hevc' || file.video === 'h264' ? ['-hwaccel', 'auto'] : [])

function exportError(e: { killed?: boolean; signal?: string; stderr?: string; message?: string }): never {
  if (e.killed) throw new Error('Export stopped: it was taking far too long. Try a shorter part or the normal quality.')
  if (e.signal) throw new Error('Export stopped: the Mac ran out of memory for it. Close other apps and try again, or export at 1080p.')
  // ffmpeg ends with lines that only say something failed; the reason is the last one before them.
  const lines = String(e.stderr || e.message).trim().split('\n')
  throw new Error(`Export failed: ${lines.findLast((l) => !/^(Error (while|reinit)|Failed to inject|Conversion failed)|Error initializing filters/.test(l)) ?? lines.at(-1)}`)
}


// Words and their times in a stretch of a file (seconds from `from`), for word-by-word captions: the stretch is cut out as
// a small MP3 and transcribed on kie (Nemotron, with word timestamps). Its end times are close; its start times can be
// up to half a second early, so a word starts where the one before it ended (and at most 0.6 s before its own end).
// A file transcribed whole once (the analyze command does this) keeps its words beside it, so captions after that are free.
// speaker is kie's label for who said it ("0", "1"…), within one transcription. kie takes at most 60 minutes at a time.
export type Spoken = { text: string; start: number; end: number; speaker?: string }
export const wordsCache = (ref: Ref) => `${pathOf(ref)}.words.json`
export async function wordsIn(ref: Ref, from: number, to: number): Promise<Spoken[]> {
  const cached: Spoken[] | null = await readFile(wordsCache(ref), 'utf8').then(JSON.parse, () => null)
  if (cached) return cached.filter((w) => w.end > from && w.start < to).map((w) => ({ ...w, start: +Math.max(0, w.start - from).toFixed(3), end: +(Math.min(to, w.end) - from).toFixed(3) }))
  const file = `words-${randomUUID()}.mp3`
  await run(ffmpeg(), ['-y', '-hide_banner', '-loglevel', 'error', '-ss', f3(from), '-t', f3(Math.max(0.3, to - from)), '-i', pathOf(ref), '-vn', '-ac', '1', '-ar', '16000', '-b:a', '64k', join(dirs.media, file)])
  try {
    const [id] = await generate({ modelId: 'transcribe', variant: 'tool', prompt: '', input: { audio_url: { kind: 'media', file }, timestamps: true }, count: 1 })
    // Four minutes, plus about one more for every five minutes of sound.
    for (let i = 0, tries = 160 + Math.ceil((to - from) / 7.5); i < tries; i++) {
      await new Promise((r) => setTimeout(r, 1500))
      const info = await taskInfo(id)
      if (info.state === 'fail') throw new Error(info.failMsg || 'Transcription failed.')
      if (info.state !== 'success') continue
      const result = JSON.parse(info.resultJson || '{}').resultObject ?? {}
      if (!result.url) return []
      const words: any[] = (await (await fetch(result.url)).json()).words ?? []
      let last = 0
      return words.filter((w) => String(w.word ?? '').trim()).map((w) => {
        const end = +w.end
        const start = Math.min(end - 0.05, Math.max(+w.start, last, end - 0.6))
        last = end
        return { text: String(w.word).trim(), start, end, ...(w.speaker != null && { speaker: String(w.speaker) }) }
      })
    }
    throw new Error('Transcription took too long. Try again.')
  } finally {
    await unlink(join(dirs.media, file)).catch(() => {})
  }
}
