// Your own videos, brought in by path (never read into memory: camera files run to many GB). On the Mac's own disk the
// copy is a clone (cp -c; Node's clone flag quietly does a full copy on macOS): instant, and no extra space until one
// of the two changes. A video on an external drive isn't copied: the media folder gets a link to it, which everything else
// (preview, thumbnails, export) follows, so the drive has to be connected to work on it. Camera cards are copied, since
// they get wiped.
// ponytail: a link holds the file's path, so moving or renaming the original (or the drive) breaks it; add relinking if that happens.
//
// D-Log: with a LUT chosen in Settings, 10-bit video without HDR tags is taken as log footage (DJI's D-Log M is 10-bit;
// its HLG mode says so in the file's colour tags) and converted to normal colour once, on import, through the LUT.
// The preview and the export then both show it right, and colour tweaks apply on top. It stays 10-bit (HEVC, the Mac's
// hardware encoder) so later grading doesn't band.
import { createHash } from 'node:crypto'
import { app } from 'electron'
import { copyFileSync, existsSync, readdirSync, readFileSync } from 'node:fs'
import { copyFile, realpath, rename, stat, symlink, unlink, writeFile } from 'node:fs/promises'
import { type Cube, isConversion, lutLabel, parseCube } from '../shared/grade'
import { basename, extname, join } from 'node:path'
import type { Attachment, Ref } from '../shared/types'
import { dirs, getSetting, setSetting } from './db'
import { createdAt, driveOf, mimeOf, pathOf } from './media'
import { ffmpeg, probe, run, runProgress } from './series'

export const lutPath = () => join(dirs.root, 'dlog.cube')
export const lutName = () => (existsSync(lutPath()) ? getSetting('dlogLut') || 'dlog.cube' : '')

export async function setLut(name: string, text: string) {
  parseCube(text)
  await writeFile(lutPath(), text)
  setSetting('dlogLut', name)
}
export async function clearLut() {
  await unlink(lutPath()).catch(() => {})
  setSetting('dlogLut', '')
}

// Creative looks: .cube files picked for clips, kept in luts/ under their own name plus a short code from their content
// (the same content added twice is kept once, even under another name; a changed file with the same name is kept apart).
export async function addLook(name: string, text: string) {
  parseCube(text)
  const base = basename(name, extname(name)).replace(/[^\w .()+-]+/g, '').trim().slice(0, 60) || 'Look'
  const tail = `-${createHash('sha256').update(text).digest('hex').slice(0, 8)}.cube`
  const same = readdirSync(dirs.luts).find((f) => f.endsWith(tail))
  if (same) return same
  const file = base + tail
  await writeFile(join(dirs.luts, file), text)
  return file
}
// The looks locco comes with (resources/luts, already named with their content code), put back at each start if missing.
export function seedLooks() {
  const from = app.isPackaged ? join(process.resourcesPath, 'luts') : join(app.getAppPath(), 'resources/luts')
  if (!existsSync(from)) return
  for (const f of readdirSync(from).filter((f) => f.endsWith('.cube'))) if (!existsSync(join(dirs.luts, f))) copyFileSync(join(from, f), join(dirs.luts, f))
}
export const listLooks = () => readdirSync(dirs.luts).filter((f) => f.endsWith('.cube')).sort((a, b) => lutLabel(a).localeCompare(lutLabel(b)))
const cubes = new Map<string, Cube>()
export function cubeFor(file: string): Cube {
  const path = join(dirs.luts, basename(file))
  if (!cubes.has(file)) {
    if (!existsSync(path)) throw new Error(`The look “${lutLabel(file)}” is missing from Locco’s LUT folder: pick it again in the clip’s Colour tab, or choose None.`)
    cubes.set(file, parseCube(readFileSync(path, 'utf8')))
  }
  return cubes.get(file)!
}

// Same path, size and date → the same copy, so importing a file twice doesn't copy it twice.
const keyOf = async (path: string) => {
  const s = await stat(path)
  return `footage-${createHash('sha256').update(`${path}|${s.size}|${s.mtimeMs}`).digest('hex').slice(0, 16)}`
}

export async function cloneIn(path: string): Promise<string> {
  const file = (await keyOf(path)) + (extname(path).toLowerCase() || '.mp4')
  const to = join(dirs.media, file)
  if (existsSync(to)) return file
  const drive = driveOf(path)
  if (drive && !existsSync(join(drive, 'DCIM'))) await symlink(await realpath(path), to)
  else await run('/bin/cp', ['-c', path, to]).catch(() => copyFile(path, to))
  return file
}

// The conversion a clip needs, from the recording mode DJI's Pocket 4 cameras write in the file ("D-Log", "D-Log2"): the
// newest plain (not vivid) LUT for that mode. Nothing for other cameras: their log isn't the same, so it's picked by hand.
const conversions = new Map<string, string>()
export async function conversionFor(ref: Ref): Promise<{ mode: string; file: string } | undefined> {
  if (!existsSync(pathOf(ref))) return
  if (!conversions.has(ref.file)) {
    const head: string = await run(ffmpeg(), ['-hide_banner', '-i', pathOf(ref)]).then(() => '', (e) => String(e.stderr ?? ''))
    conversions.set(ref.file, /Osmo ?Pocket ?4/i.test(head) && !/locco: from D-Log/.test(head) ? (/ColorGammaSxS\s*:\s*(D-Log ?2?)\s*$/im.exec(head)?.[1].replace(' ', '') ?? '') : '')
  }
  const mode = conversions.get(ref.file)
  if (!mode) return
  const version = (f: string) => +(/ V(\d+(?:\.\d+)?)/.exec(f)?.[1] ?? 0)
  const file = listLooks().filter((f) => isConversion(f) && f.includes(`${mode} to `) && !/vivid/i.test(f)).sort((a, b) => version(b) - version(a))[0]
  return file ? { mode, file } : undefined
}

// Is this log footage? 10-bit, not tagged HLG or PQ (HDR), and not one locco already converted (marked in its comment).
export async function isLog(path: string) {
  const head: string = await run(ffmpeg(), ['-hide_banner', '-i', path]).then(() => '', (e) => String(e.stderr ?? ''))
  const video = /Stream #\S+.*Video: .*/.exec(head)?.[0] ?? ''
  return /p10|p12|p010/.test(video) && !/arib-std-b67|smpte2084/.test(video) && !/comment\s*:\s*locco: from D-Log/.test(head)
}

export async function importVideo(path: string, onProgress: (done: number) => void = () => {}): Promise<Attachment> {
  if (!existsSync(path)) throw new Error(`Can’t find ${basename(path)}: it may have moved.`)
  const name = basename(path)
  const created = await createdAt(path)
  if (!lutName() || !(await isLog(path))) {
    const file = await cloneIn(path)
    return { kind: 'media', file, name, mime: mimeOf(file), created }
  }
  const file = `${await keyOf(path)}-normal.mp4`
  const to = join(dirs.media, file)
  if (!existsSync(to)) {
    const part = `${to}.part.mp4`
    await runProgress(['-y', '-hide_banner', '-loglevel', 'error', '-i', path, '-map', '0:v:0', '-map', '0:a?',
      '-vf', `lut3d=file='${lutPath().replace(/'/g, "\\\\'")}':interp=tetrahedral,format=p010le`,
      '-c:v', 'hevc_videotoolbox', '-profile:v', 'main10', '-q:v', '70', '-tag:v', 'hvc1',
      '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709', '-metadata', 'comment=locco: from D-Log', '-c:a', 'copy', part],
    (await probe(path)).seconds, onProgress, 6 * 3600_000).catch(async (e) => {
      await unlink(part).catch(() => {})
      throw new Error(`Couldn’t convert ${name} from D-Log: ${String(e.stderr || e.message).trim().split('\n').at(-1)}`)
    })
    await rename(part, to)
  }
  return { kind: 'media', file, name: `${name} (D-Log → normal)`, mime: 'video/mp4', created }
}
