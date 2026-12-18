// locco from the terminal, for an AI editor (a Claude skill) to drive. The app starts without a window, does one thing,
// prints JSON and quits:
//   locco --cli analyze <video>   copies it into locco and describes it as text: transcript lines, pauses, scene cuts, and
//                                 one contact-sheet picture (12 frames), so the editor rarely needs to look at frames.
//   locco --cli sheet <video> <from> <to> [frames]
//                                 a contact sheet of one stretch (seconds or m:ss), to look closely where you cut.
//   locco --cli render <cut.json> builds an Edit project from a short cut list, saves it (it opens in the Edit tab) and
//                                 exports it. Captions, text, transitions and music come from the renderer, as in the app.
import { app, BrowserWindow } from 'electron'
import { existsSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { settingsOf, transcriptParts } from '../shared/timeline'
import type { Ref } from '../shared/types'
import { db, dirs } from './db'
import { type Spoken, wordsCache, wordsIn } from './editor'
import { cloneIn } from './footage'
import { pathOf } from './media'
import { ffmpeg, probe, run } from './series'

export const cliArgs = () => {
  const i = process.argv.indexOf('--cli')
  return i < 0 ? null : process.argv.slice(i + 1)
}

// A file from anywhere, cloned into locco's media once and listed with your footage.
async function importFile(path: string): Promise<Ref> {
  const file = await cloneIn(path)
  db.prepare("INSERT OR IGNORE INTO tasks (id, model_id, variant, label, prompt, input, state, files, created_at, completed_at) VALUES (?, 'footage', 'image', 'Your footage', ?, '{}', 'success', ?, ?, ?)")
    .run(file.replace(/\.\w+$/, ''), basename(path), JSON.stringify([file]), Date.now(), Date.now())
  return { kind: 'media', file }
}

const r2 = (n: number) => +n.toFixed(2)
const seconds = (t: string) => t.split(':').reduce((a, x) => a * 60 + Number(x), 0)
// A video by its path, or by its name inside locco (what analyze printed as `file`, or a render's path).
const refOf = (v: string): Promise<Ref> =>
  existsSync(v) && dirname(v) !== dirs.media ? importFile(v) : Promise.resolve({ kind: 'media', file: basename(v) })

// `count` frames evenly spread over from…to, in one small picture, 4 across; frame i is from about times[i].
async function contactSheet(ref: Ref, from: number, to: number, count = 12) {
  const len = Math.max(to - from, 0.1)
  const sheet = join(dirs.media, `${ref.file}.sheet-${Math.round(from)}-${Math.round(to)}.jpg`)
  await run(ffmpeg(), ['-y', '-hide_banner', '-loglevel', 'error', '-ss', from.toFixed(3), '-t', len.toFixed(3), '-i', pathOf(ref),
    '-vf', `fps=${count}/${len.toFixed(3)},scale=240:240:force_original_aspect_ratio=decrease,tile=4x${Math.ceil(count / 4)}`, '-frames:v', '1', '-q:v', '4', sheet])
  return { sheet, times: Array.from({ length: count }, (_, i) => r2(from + ((i + 0.5) * len) / count)) }
}

// kie transcribes at most 60 minutes at a time, so longer sound goes in parts of about 20 minutes, all at once, each
// split in the middle of the pause nearest its mark (so no word is cut in two). Speaker labels are kie's, per part:
// "2.0" is the first voice of part 2, who may also be part 1's "1.0".
async function transcribeWhole(ref: Ref, length: number, pauses: number[][]): Promise<Spoken[]> {
  const cuts = transcriptParts(length, pauses)
  const parts = await Promise.all(cuts.slice(0, -1).map((from, i) => wordsIn(ref, from, cuts[i + 1])))
  return parts.flatMap((ws, i) => ws.map((w) => ({ ...w, start: +(w.start + cuts[i]).toFixed(3), end: +(w.end + cuts[i]).toFixed(3),
    ...(w.speaker != null && { speaker: parts.length > 1 ? `${i + 1}.${w.speaker}` : w.speaker }) })))
}

async function analyze(path: string) {
  if (!path || !existsSync(path)) throw new Error(`No such file: ${path}`)
  const ref = await importFile(path)
  const src = pathOf(ref)
  const { seconds: length, audio } = await probe(src)
  const head: string = await run(ffmpeg(), ['-hide_banner', '-i', src]).then(() => '', (e) => String(e.stderr ?? ''))
  const size = /Video: .*?(\d{2,5})x(\d{2,5})/.exec(head)
  const turned = /rotation of -?90/.test(head)
  const [width, height] = size ? (turned ? [+size[2], +size[1]] : [+size[1], +size[2]]) : [0, 0]

  // One pass: scene cuts and pauses, both printed by ffmpeg as text. Plain software decoding is the fast way here:
  // measured, the Mac's hardware decoder (videotoolbox) was 2-30x slower and shrinking frames first slower too; 4K runs
  // at 10-30x real time.
  const scan: string = await run(ffmpeg(), ['-hide_banner', '-nostats', '-i', src, '-vf', 'scdet=threshold=10',
    ...(audio ? ['-af', 'silencedetect=noise=-35dB:d=0.4'] : []), '-f', 'null', '-'],
    { maxBuffer: 64 * 1024 * 1024, timeout: 30 * 60_000 }).then((o) => String(o.stderr), (e) => String(e.stderr ?? ''))
  const scenes = [...scan.matchAll(/lavfi\.scd\.time: ([\d.]+)/g)].map((m) => r2(+m[1]))
  const starts = [...scan.matchAll(/silence_start: ([\d.]+)/g)].map((m) => +m[1])
  const ends = [...scan.matchAll(/silence_end: ([\d.]+)/g)].map((m) => +m[1])
  const pauses = starts.map((s, i) => [r2(s), r2(ends[i] ?? length)])

  const { sheet, times: sheetTimes } = await contactSheet(ref, 0, length)

  // Words with times, kept beside the file so captions later don't pay again; printed as phrases (a new line at a pause,
  // a sentence end or a new voice), which is all the editor needs to choose cuts. A line starts with its speaker
  // (S0, S1…) when there's more than one and the voice changed.
  let transcript: string[] = []
  if (audio) {
    let words: Spoken[] = await readFile(wordsCache(ref), 'utf8').then(JSON.parse, () => [])
    if (!words.length) {
      words = await transcribeWhole(ref, length, pauses)
      await writeFile(wordsCache(ref), JSON.stringify(words))
    }
    const lines: Spoken[][] = []
    for (const w of words) {
      const l = lines.at(-1)
      if (l && w.speaker === l.at(-1)!.speaker && w.start - l.at(-1)!.end < 0.35 && !/[.!?]$/.test(l.at(-1)!.text)) l.push(w)
      else lines.push([w])
    }
    const voices = new Set(words.map((w) => w.speaker)).size > 1
    transcript = lines.map((l, i) => `${voices && l[0].speaker !== lines[i - 1]?.[0].speaker ? `S${l[0].speaker} ` : ''}${l[0].start.toFixed(2)}-${l.at(-1)!.end.toFixed(2)} ${l.map((w) => w.text).join(' ')}`)
  }
  // The transcript is always saved as a text file, one phrase a line; it's printed too while short (an hour is ~60 KB,
  // more than a terminal tool shows at once). Pauses are printed only when nothing is said: the transcript's gaps show them.
  const transcriptFile = join(dirs.media, `${ref.file}.transcript.txt`)
  if (transcript.length) await writeFile(transcriptFile, transcript.join('\n') + '\n')
  return {
    file: ref.file, name: basename(path), seconds: r2(length), width, height, audio, scenes, sheet, sheetTimes,
    ...(transcript.length ? { lines: transcript.length, transcriptFile, ...(transcript.length <= 300 && { transcript }) } : { pauses }),
  }
}

// The cut list is built and exported inside a hidden window, where text is drawn the same way as in the app.
async function render(cutPath: string) {
  const cut = JSON.parse(await readFile(cutPath, 'utf8'))
  // Files given by path anywhere in the list (clips, music) are copied in first; the renderer only sees locco files.
  for (const x of [...(cut.clips ?? []), ...(cut.music ? [cut.music] : [])])
    if (x.path) (x.file = (await importFile(x.path)).file), delete x.path
  // The edit keeps its footage's own size (the largest, when clips differ) and the first clip's frame rate, unless the
  // cut list says otherwise.
  const files = [...new Set<string>((cut.clips ?? []).filter((c: { media?: string }) => c.media !== 'image').map((c: { file: string }) => c.file))]
  const own = await Promise.all(files.map((file) => run(ffmpeg(), ['-hide_banner', '-i', pathOf({ kind: 'media', file })]).then(() => settingsOf(''), (e) => settingsOf(String(e.stderr ?? '')))))
  cut.resolution ??= (['2160p', '1080p', '720p'] as const).find((r) => own.some((o) => o.resolution === r))
  cut.fps ??= own[0]?.fps
  const win = new BrowserWindow({ show: false, webPreferences: { preload: join(__dirname, '../preload/index.js'), sandbox: true, contextIsolation: true } })
  if (process.env.ELECTRON_RENDERER_URL) await win.loadURL(process.env.ELECTRON_RENDERER_URL)
  else await win.loadFile(join(__dirname, '../renderer/index.html'))
  const out: { id: string; file: string; seconds: number; error?: string } =
    await win.webContents.executeJavaScript(`window.loccoBuild(${JSON.stringify(cut)}).catch((e) => ({ error: String(e?.message ?? e) }))`)
  if (out.error) throw new Error(out.error)
  return { ...out, path: join(dirs.media, out.file) }
}

export async function runCli(args: string[]) {
  app.dock?.hide()
  const [cmd, arg, ...rest] = args
  try {
    const result = cmd === 'analyze' ? await analyze(arg)
      : cmd === 'sheet' && rest.length >= 2 ? await contactSheet(await refOf(arg), seconds(rest[0]), seconds(rest[1]), Number(rest[2]) || 12)
      : cmd === 'render' ? await render(arg) : null
    if (!result) throw new Error('Usage: locco --cli analyze <video> | sheet <video> <from> <to> [frames] | render <cut.json>')
    process.stdout.write(JSON.stringify(result) + '\n')
    app.exit(0)
  } catch (e) {
    process.stderr.write(`Error: ${e instanceof Error ? e.message : String(e)}\n`)
    app.exit(1)
  }
}
