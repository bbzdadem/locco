// Timeline math for the editor, shared by the screen and the checks.
import type { Anim, EditProject, Loop, Item, Key, KeyProp, Keys, Resolution, Transition, Word } from './types'

export const MAIN = 'main'
// The saved project's shape: bump it, and add a step to upgrade(), whenever that changes.
export const EDIT_VERSION = 3
export const FRAME_RATES = [24, 25, 30, 60]
// A time on the project's frame grid.
export const toFrame = (t: number, fps: number) => Math.round(t * fps) / fps

// How long an item runs on the timeline.
export function itemLength(it: Item) {
  if (it.media === 'video') return Math.max(0.1, (it.out - it.in) / (it.speed || 1) + (it.hold ?? 0))
  if (it.media === 'audio') return Math.max(0.1, (it.out - it.in) / (it.speed || 1))
  return Math.max(0.1, it.duration)
}
// How long each transition lasts unless set.
export const TRANSITION_SECONDS: Record<Transition['type'], number> = { fade: 0.5, black: 0.2, flash: 0.2, zoom: 0.3, wipe: 0.5, slide: 0.5, circle: 0.6 }
// Transitions where the two clips overlap (the video gets that much shorter), and ffmpeg's xfade for each.
export const XFADE: Partial<Record<Transition['type'], string>> = { fade: 'fade', wipe: 'wipeleft', slide: 'slideleft', circle: 'circleopen' }
export const overlaps = (t?: { type: string }) => !!t && t.type in XFADE
// How much a clip overlaps the one before it: a crossfade's (or wipe's…) length, at most half of either clip.
export const overlap = (before: Item | undefined, it: Item) =>
  before && overlaps(it.transition) ? Math.min(it.transition!.seconds, itemLength(before) / 2, itemLength(it) / 2) : 0
// A clip's own extracted sound, still connected to it, and the clip a connected sound belongs to.
export const tiedSound = (p: EditProject, clip: Item) => p.items.find((it) => it.tied && it.link === clip.id)
export const tiedClip = (p: EditProject, it: Item) => (it.tied ? p.items.find((c) => c.id === it.link) : undefined)
// The main track plays its clips in order, back to back (a crossfade overlaps the two); their start times follow from
// that. What's linked to a clip moves by as much as the clip did; a clip's connected sound takes its place, trim, speed and
// direction, so nothing done to the clip can put the two out of step.
export function layout(p: EditProject): EditProject {
  let t = 0
  let before: Item | undefined
  const moved = new Map<string, number>()
  const items = p.items.map((it) => {
    if (it.track !== MAIN) return it
    const start = +Math.max(0, t - overlap(before, it)).toFixed(3)
    t = start + itemLength(it)
    before = it
    if (start !== it.start) moved.set(it.id, start - it.start)
    return { ...it, start }
  })
  const follow = <T extends { start: number; link?: string }>(it: T): T => (it.link && moved.has(it.link) ? { ...it, start: +(it.start + moved.get(it.link)!).toFixed(3) } : it)
  const clips = new Map(items.map((it) => [it.id, it]))
  const tie = (it: Item): Item => {
    const c = it.media === 'audio' && it.tied ? clips.get(it.link!) : undefined
    return it.media === 'audio' && c?.media === 'video' ? { ...it, start: c.start, in: c.in, out: c.out, speed: c.speed, reverse: c.reverse } : it
  }
  return { ...p, items: items.map((it) => (it.track === MAIN ? it : tie(follow(it)))), ...(p.notes && moved.size && { notes: p.notes.map(follow) }) }
}
export const mainItems = (p: EditProject) => p.items.filter((it) => it.track === MAIN)
export const duration = (p: EditProject) => Math.max(0, ...p.items.map((it) => it.start + itemLength(it)))
// The video's length is the video track's: audio or text running past its end is cut off, as in any editor.
export const videoEnd = (p: EditProject) => Math.max(0, ...p.items.filter((it) => it.track === MAIN).map((it) => it.start + itemLength(it)))
export const itemAt = (p: EditProject, track: string, t: number) => p.items.find((it) => it.track === track && t >= it.start && t < it.start + itemLength(it))

// A word-by-word caption's words on either side of `local` seconds into it (the second half's from its own start).
function splitWords(words: Word[], local: number): [Word[], Word[]] {
  return [words.filter((w) => w.start < local).map((w) => ({ ...w, end: Math.min(w.end, local) })),
    words.filter((w) => w.start >= local).map((w) => ({ ...w, start: +(w.start - local).toFixed(3), end: +(w.end - local).toFixed(3) }))]
}
const withWords = (words: Word[] | undefined) => (words?.length ? { words, text: words.map((w) => w.text).join(' ') } : {})
// The word lit `local` seconds into a word-by-word caption: the last one to have started.
export const litWord = (words: Word[], local: number) => Math.max(0, words.findLastIndex((w) => w.start <= local + 1e-6))

// Cuts an item in two at timeline time t. Returns null when t is too close to either end.
export function splitAt(it: Item, t: number, newId: string): [Item, Item] | null {
  const local = t - it.start
  if (local <= 0.05 || local >= itemLength(it) - 0.05) return null
  const [ka, kb] = it.keys ? splitKeys(it.keys, local) : []
  const keyed = (keys: Keys | undefined) => (keys ? { keys } : {})
  if (it.media === 'video') {
    const playable = (it.out - it.in) / it.speed
    // Held at the end: the second part is all held frame.
    if (local >= playable) {
      const last = it.reverse ? it.in : it.out
      return [{ ...it, hold: +(local - playable).toFixed(3), ...keyed(ka) }, { ...it, id: newId, start: t, in: last, out: last, hold: +((it.hold ?? 0) - (local - playable)).toFixed(3), transition: undefined, ...keyed(kb) }]
    }
    // A reversed clip plays from out down to in, so its first part is the end of the source.
    const cut = +(it.reverse ? it.out - local * it.speed : it.in + local * it.speed).toFixed(3)
    const [first, second] = it.reverse ? [{ in: cut }, { out: cut }] : [{ out: cut }, { in: cut }]
    return [{ ...it, ...first, hold: 0, fadeOut: 0, ...keyed(ka) }, { ...it, id: newId, start: t, ...second, fadeIn: 0, transition: undefined, ...keyed(kb) }]
  }
  if (it.media === 'audio') {
    const cut = +(it.in + local * (it.speed || 1)).toFixed(3)
    return [{ ...it, out: cut, fadeOut: 0, ...keyed(ka) }, { ...it, id: newId, start: t, in: cut, fadeIn: 0, ...keyed(kb) }]
  }
  const rest = +(it.duration - local).toFixed(3)
  if (it.media === 'image') return [{ ...it, duration: +local.toFixed(3), ...keyed(ka) }, { ...it, id: newId, start: t, duration: rest, transition: undefined, ...keyed(kb) }]
  const [a, b] = it.words ? splitWords(it.words, local) : []
  return [{ ...it, duration: +local.toFixed(3), ...withWords(a), ...keyed(ka) }, { ...it, id: newId, start: t, duration: rest, ...withWords(b), ...keyed(kb) }]
}

// Slip: a video clip keeps its length and place but shows a later (d > 0, in seconds of the timeline) or earlier part of
// its file, as far as the file goes. `o` is the clip as it was when the drag began.
export function slip(it: Item, o: Item, d: number) {
  if (o.media !== 'video' || it.media !== 'video') return
  const span = o.out - o.in
  const inn = Math.min(Math.max(0, o.in + d * o.speed), Math.max(0, (o.source ?? Infinity) - span))
  Object.assign(it, { in: +inn.toFixed(3), out: +(inn + span).toFixed(3) })
}
// Roll: the cut between two clips on the video track moves by d seconds (later when d > 0); the clip before grows by as
// much as the one after shrinks, so nothing else moves. Each keeps at least 0.1 s (a picture 0.2 s) and a clip can't run
// past its file. The one after starts where the cut now is, so what's linked to it stays where it was on the timeline.
// Returns how far it moved. oa and ob are the clips as they were when the drag began.
export function roll(a: Item, b: Item, oa: Item, ob: Item, d: number) {
  const grow = (x: Item, atEnd: boolean) => x.media === 'video' ? (atEnd ? ((x.source ?? Infinity) - x.out) / x.speed : x.in / x.speed) : Infinity
  const shrink = (x: Item) => (x.media === 'video' ? (x.out - x.in - 0.1) / x.speed : itemLength(x) - 0.2)
  const by = Math.min(Math.max(d, -Math.min(shrink(oa), grow(ob, false))), Math.min(grow(oa, true), shrink(ob)))
  if (a.media === 'video' && oa.media === 'video') a.out = +(oa.out + by * oa.speed).toFixed(3)
  else if (oa.duration !== undefined) a.duration = +(oa.duration + by).toFixed(3)
  if (b.media === 'video' && ob.media === 'video') b.in = +(ob.in + by * ob.speed).toFixed(3)
  else if (ob.duration !== undefined) b.duration = +(ob.duration - by).toFixed(3)
  b.start = +(ob.start + by).toFixed(3)
  return by
}

// Cuts a clip at t: what's linked to it and starts after t follows the second part, and linked sound or text
// running across t is cut too. Returns false when t is too close to either end of the clip.
export function splitClip(p: EditProject, id: string, t: number, newId: () => string): boolean {
  const clip = p.items.find((it) => it.id === id)
  const parts = clip && splitAt(clip, t, newId())
  if (!clip || !parts) return false
  p.items.splice(p.items.indexOf(clip), 1, ...parts)
  for (const it of p.items.filter((x) => x.link === id)) {
    const cut = splitAt(it, t, newId())
    if (cut) p.items.splice(p.items.indexOf(it), 1, cut[0], { ...cut[1], link: parts[1].id })
    else if (it.start >= t - 0.05) it.link = parts[1].id
  }
  for (const n of p.notes ?? []) if (n.link === id && n.start >= t) n.link = parts[1].id
  return true
}

// Deletes items. Only the chosen items go: a deleted video-track clip closes its gap, and what was linked to it (its
// extracted sound, its texts) is unlinked and kept. Other tracks slide up with the gap, never cut or deleted: what started
// inside it now starts where the gap was.
export function removeItems(p: EditProject, ids: string[]) {
  const clips = new Set(p.items.filter((it) => ids.includes(it.id) && it.track === MAIN).map((it) => it.id))
  const gaps = p.items.filter((it) => clips.has(it.id)).map((it) => [it.start, it.start + itemLength(it)]).sort((a, b) => b[0] - a[0])
  // A note on a deleted clip goes to the clip that takes its place (at the very end, the one before), so it keeps following
  // the edit; layout moves it with that clip.
  const main = mainItems(p)
  for (const n of p.notes ?? []) {
    const i = n.link && clips.has(n.link) ? main.findIndex((it) => it.id === n.link) : -1
    if (i < 0) continue
    const next = main.slice(i).find((it) => !clips.has(it.id))
    const last = main.slice(0, i).findLast((it) => !clips.has(it.id))
    if (next) Object.assign(n, { link: next.id, start: next.start })
    else if (last) Object.assign(n, { link: last.id, start: last.start + itemLength(last) })
  }
  p.items = p.items.filter((it) => !ids.includes(it.id))
  const others = [...p.items.filter((it) => it.track !== MAIN), ...(p.notes ?? [])]
  for (const it of others) if (it.link && ids.includes(it.link)) {
    delete it.link
    if ('tied' in it) delete it.tied
  }
  for (const [a, b] of gaps) {
    for (const it of others) {
      if (it.link) continue
      it.start = +(it.start < a ? it.start : it.start < b ? a : it.start - (b - a)).toFixed(3)
    }
  }
}

// Brings a saved project up to the current shape. Before versions (0): no frame rate (they were made at 30), a clip's
// trim and speed could be missing, and a word-by-word caption was one item per word (hl was its lit word, each holding the
// whole line); those become one caption with its words.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function upgrade(saved: any): EditProject {
  const p = { ...saved, items: [...(saved.items ?? [])] }
  if (!p.version) {
    p.fps ??= 30
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const out: any[] = []
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let group: any[] = []
    const flush = () => {
      if (!group.length) return
      const [first] = group
      const said = String(first.text ?? '').split(/\s+/)
      const words = group.map((g, i) => ({ text: said[i] ?? '', start: +(g.start - first.start).toFixed(3), end: +(g.start + (g.duration ?? 0.3) - first.start).toFixed(3) }))
      const { hl: _, ...rest } = first
      out.push({ ...rest, duration: words.at(-1)!.end, words })
      group = []
    }
    for (const raw of p.items) {
      const it = { ...raw }
      if (it.media === 'video') Object.assign(it, { in: it.in ?? 0, out: it.out ?? it.source ?? 0, speed: it.speed ?? 1 })
      if (it.media === 'audio') Object.assign(it, { in: it.in ?? 0, out: it.out ?? it.source ?? 0 })
      if (!it.media) it.text ??= ''
      if ((!it.media || it.media === 'image') && it.duration === undefined) it.duration = 3
      const last = group.at(-1)
      if (it.hl !== undefined && it.hl > 0 && last && last.track === it.track && last.text === it.text && last.hl === it.hl - 1) group.push(it)
      else {
        flush()
        if (it.hl === 0) group.push(it)
        else out.push((({ hl: _, ...x }) => x)(it))
      }
    }
    flush()
    p.items = out
  }
  // 1 → 2: a transition was just its kind (now its kind and length), an export just its file name.
  if ((p.version ?? 0) < 2) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    p.items = p.items.map((it: any) => (typeof it.transition === 'string' ? { ...it, transition: { type: it.transition, seconds: TRANSITION_SECONDS[it.transition as Transition['type']] ?? 0.2 } } : it))
    p.exports = (p.exports ?? []).map((e: unknown) => (typeof e === 'string' ? { file: e, at: p.createdAt ?? 0 } : e))
  }
  // 2 → 3: a text's anim (fade, or slide up, both fading out) became how it comes in and goes out. Done whatever the version,
  // so cut lists written the old way (locco --cli) still work.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  p.items = p.items.map(({ anim, ...it }: any) => (anim ? { ...it, enter: anim === 'slide' ? 'slide-up' : 'fade', exit: 'fade' } : it))
  p.version = EDIT_VERSION
  return p as EditProject
}

// ffmpeg's atempo takes 0.5 to 100; slower speeds chain it (0.25× = 0.5 × 0.5). At normal speed the sound is left alone:
// atempo=1 still cuts it up and overlaps it again, which smears voices.
export function atempo(speed: number) {
  if (speed === 1) return 'anull'
  const steps: number[] = []
  for (let s = speed; ; s /= 0.5) if (s >= 0.5) { steps.push(+s.toFixed(4)); break } else steps.push(0.5)
  return steps.map((s) => `atempo=${s}`).join(',')
}

// Pulls a time onto the nearest edge (clip starts and ends, the playhead) within `within` seconds.
export function snap(t: number, edges: number[], within: number) {
  let best = t
  let gap = within
  for (const e of edges) if (Math.abs(e - t) < gap) (gap = Math.abs(e - t)), (best = e)
  return best
}

export const SIZE: Record<EditProject['aspect'], [number, number]> = { '9:16': [720, 1280], '4:5': [720, 900], '1:1': [720, 720], '16:9': [1280, 720] }
// The export's size: 1080p unless the project asks for 720p or 4K (2160p).
export function sizeOf(aspect: EditProject['aspect'], resolution?: EditProject['resolution']): [number, number] {
  const [w, h] = SIZE[aspect]
  const k = resolution === '720p' ? 1 : resolution === '2160p' ? 3 : 1.5
  return [w * k, h * k]
}

// A video's own size and frame rate as project settings, from what ffmpeg prints about the file. Size: the smallest that
// loses nothing. Rate: the fastest of ours that divides the video's evenly (23.98 → 24, 50 → 25, 120 → 60), else the nearest.
export function settingsOf(head: string): { resolution?: Resolution; fps?: number } {
  const line = /Video: .*/.exec(head)?.[0] ?? ''
  const size = /\b(\d{2,5})x(\d{2,5})\b/.exec(line)
  const rate = +(/([\d.]+) fps/.exec(line)?.[1] ?? 0)
  const short = size ? Math.min(+size[1], +size[2]) : 0
  const even = FRAME_RATES.filter((f) => Math.round(rate / f) >= 1 && Math.abs(rate / f / Math.round(rate / f) - 1) < 0.01)
  return {
    ...(short && { resolution: short > 1080 ? '2160p' : short > 720 ? '1080p' : '720p' }),
    ...(rate && { fps: even.at(-1) ?? [...FRAME_RATES].sort((a, b) => Math.abs(a - rate) - Math.abs(b - rate))[0] }),
  }
}

// Movement and transitions, shared by the preview and the export so they match. A moving clip is shown 12% larger and
// moves inside that margin over the clip; a zoom transition starts 25% closer and settles over 0.3 s; a dip through
// black or white lasts 0.2 s on each side of the cut.
export const MOVE = 0.12
export const ZOOM_IN = { scale: 0.25, seconds: 0.3 }
export const DIP = 0.2
// Music (an item called Music, or on a track called Music) is lowered under speech unless you turn that off.
export const isMusic = (p: EditProject, it: Item) => /music/i.test(`${it.label} ${p.tracks.find((t) => t.id === it.track)?.name ?? ''}`)
export const ducks = (p: EditProject, it: Item) => it.media === 'audio' && (it.duck ?? isMusic(p, it))
// Whether a track's sound is heard: when any track is soloed only those are, otherwise every track not muted.
export function audible(p: EditProject, track: string) {
  const tr = p.tracks.find((t) => t.id === track)
  return p.tracks.some((t) => t.solo) ? !!tr?.solo : !tr?.muted
}
// A track's own volume, which every sound on it is scaled by.
export const trackVolume = (p: EditProject, track: string) => p.tracks.find((t) => t.id === track)?.volume ?? 1
// When someone speaks: the spans of every voice and sound that isn't itself lowered, merged, on the timeline.
export function speechSpans(p: EditProject): [number, number][] {
  const spans = p.items.filter((it) => it.media === 'audio' && it.ref && audible(p, it.track) && !ducks(p, it)).map((it) => [it.start, it.start + itemLength(it)] as [number, number]).sort((a, b) => a[0] - b[0])
  const out: [number, number][] = []
  for (const s of spans) out.length && s[0] <= out.at(-1)![1] + 0.3 ? (out.at(-1)![1] = Math.max(out.at(-1)![1], s[1])) : out.push([...s])
  return out
}
// How loud lowered music is at time t: down to `level` (30% unless set) while someone speaks, easing over 0.25 s either
// side.
export const DUCK = { level: 0.3, ramp: 0.25 }
export function duckGain(spans: [number, number][], t: number, level = DUCK.level) {
  let g = 0
  for (const [a, b] of spans) g = Math.max(g, Math.min(1, Math.max(0, (t - a + DUCK.ramp) / DUCK.ramp), Math.max(0, (b + DUCK.ramp - t) / DUCK.ramp)))
  return 1 - (1 - level) * g
}

// Keyframes. A setting's value `local` seconds into its item: straight lines between keys (eased from a key with ease:
// smoothstep, 3f²-2f³, the same in the export), held before the first and after the last; without keys, the item's own
// setting.
export function valueAt(keys: Key[] | undefined, local: number, fallback: number) {
  if (!keys?.length) return fallback
  const i = keys.findIndex((k) => k.t > local)
  if (i === 0) return keys[0].v
  if (i < 0) return keys.at(-1)!.v
  const [a, b] = [keys[i - 1], keys[i]]
  const f = (local - a.t) / (b.t - a.t)
  return a.v + (b.v - a.v) * (a.ease ? f * f * (3 - 2 * f) : f)
}
// A new key is smooth when the setting's keys already are.
const easeOf = (keys: Key[]) => (keys.some((k) => k.ease) ? { ease: true } : {})
// Makes every key of a setting smooth, or straight again.
export function smoothKeys(it: Item, prop: KeyProp, on: boolean) {
  const keys = it.keys?.[prop]
  if (keys) it.keys = { ...it.keys, [prop]: keys.map(({ ease: _, ...k }) => (on ? { ...k, ease: true } : k)) }
}
// Within half a frame (at 30 fps) counts as the same moment.
const SAME = 1 / 60
export const keyAt = (keys: Key[] | undefined, local: number) => keys?.find((k) => Math.abs(k.t - local) < SAME)
// Sets a setting at `local`: on its key there (added if there's none) when it has keys, otherwise the setting itself.
export function setKeyed(it: Item, prop: KeyProp, local: number, v: number, plain: (v: number) => void) {
  const keys = it.keys?.[prop]
  if (!keys?.length) return plain(v)
  const t = +local.toFixed(3)
  it.keys = { ...it.keys, [prop]: [...keys.filter((k) => Math.abs(k.t - t) >= SAME), { t, v, ...easeOf(keys) }].sort((a, b) => a.t - b.t) }
}
// Adds or removes the key at `local`, the first one keeping the value the setting has there.
export function toggleKey(it: Item, prop: KeyProp, local: number, now: number) {
  const keys = it.keys?.[prop] ?? []
  const t = +local.toFixed(3)
  const next = keyAt(keys, t) ? keys.filter((k) => Math.abs(k.t - t) >= SAME) : [...keys, { t, v: now, ...easeOf(keys) }].sort((a, b) => a.t - b.t)
  const rest = { ...it.keys }
  delete rest[prop]
  it.keys = next.length ? { ...rest, [prop]: next } : rest
  if (!Object.keys(it.keys).length) delete it.keys
}
// Keys on either side of `local` seconds into an item, each side keeping the value at the cut (the second half's from its
// own start).
function splitKeys(keys: Keys, local: number): [Keys, Keys] {
  const a: Keys = {}
  const b: Keys = {}
  for (const [prop, ks] of Object.entries(keys) as [KeyProp, Key[]][]) {
    const at = { t: +local.toFixed(3), v: valueAt(ks, local, 0), ...easeOf(ks) }
    a[prop] = [...ks.filter((k) => k.t < local), at]
    b[prop] = [{ ...at, t: 0 }, ...ks.filter((k) => k.t > local).map((k) => ({ ...k, t: +(k.t - local).toFixed(3) }))]
  }
  return [a, b]
}

// How a moving clip looks at progress f (0 to 1 through the clip): its zoom and its horizontal place (0 left, 1 right).
export function motionAt(motion: Item['motion'], f: number) {
  const p = Math.min(1, Math.max(0, f))
  const zoom = motion === 'push-in' ? 1 + MOVE * p : motion === 'pull-out' ? 1 + MOVE * (1 - p) : motion ? 1 + MOVE : 1
  const x = motion === 'pan-left' ? 1 - p : motion === 'pan-right' ? p : 0.5
  return { zoom, x }
}

// How an overlay or a text comes in and goes out, `local` seconds into its `len`: over ANIM.seconds at each end (at most
// half of it), always fading. A slide moves ANIM.slide of the frame, easing out (coming in from the side it's named
// against: slide-up comes from below, and leaves upwards); pop grows from ANIM.pop of its size, overshooting a little.
// x and y are its offset (parts of the frame), scale its size. The export does the same with ffmpeg (animFilters).
export const ANIM = { seconds: 0.3, slide: 0.05, pop: 0.6 }
export const SLIDES: Partial<Record<Anim, [number, number]>> = { 'slide-up': [0, -1], 'slide-down': [0, 1], 'slide-left': [-1, 0], 'slide-right': [1, 0] }
export const popAt = (f: number) => ANIM.pop + (1 - ANIM.pop) * (1 + 2.70158 * (f - 1) ** 3 + 1.70158 * (f - 1) ** 2)
export function animAt(enter: Anim | undefined, exit: Anim | undefined, local: number, len: number) {
  if (enter === 'type') enter = undefined // the text's pictures do it (typeTimes)
  const d = Math.min(ANIM.seconds, len / 2)
  const [fin, fout] = [enter ? Math.min(1, Math.max(0, local / d)) : 1, exit ? Math.min(1, Math.max(0, (len - local) / d)) : 1]
  // Still to travel: all of it at the start of a slide in (and the end of one out), none once it's done.
  const [rin, rout] = [(1 - fin) ** 3, (1 - fout) ** 3]
  const [ix, iy] = SLIDES[enter!] ?? [0, 0]
  const [ox, oy] = SLIDES[exit!] ?? [0, 0]
  return {
    opacity: Math.min(fin, fout),
    x: ANIM.slide * (-ix * rin + ox * rout), y: ANIM.slide * (-iy * rin + oy * rout),
    scale: (enter === 'pop' ? popAt(fin) : 1) * (exit === 'pop' ? popAt(fout) : 1),
  }
}
// A loop while it's on screen, `local` seconds in, every LOOP.seconds: bounce hops up LOOP.bounce of the frame, pulse
// grows by LOOP.pulse and back. The export does the same with ffmpeg (loopFilters).
export const LOOP = { seconds: 0.8, bounce: 0.03, pulse: 0.12 }
export function loopAt(loop: Loop | undefined, local: number) {
  const ph = (2 * Math.PI * local) / LOOP.seconds
  return { y: loop === 'bounce' ? -LOOP.bounce * Math.abs(Math.sin(ph / 2)) : 0, scale: loop === 'pulse' ? 1 + LOOP.pulse * (0.5 - 0.5 * Math.cos(ph)) : 1 }
}
// Typewriter: a text's letters (not spaces) appear one by one, TYPE seconds each, all in by half its length at most;
// a long one adds a few letters at a time (at most TYPE_STEPS pictures). Each step: how many letters, from when.
export const TYPE = { seconds: 0.05, steps: 60 }
export function typeTimes(text: string, len: number): [letters: number, at: number][] {
  const n = text.replace(/\s/g, '').length
  if (!n) return [[0, 0]]
  const every = Math.ceil(n / TYPE.steps)
  const per = Math.min(TYPE.seconds, len / 2 / n)
  const out: [number, number][] = []
  for (let k = every; k < n + every; k += every) out.push([Math.min(k, n), +((k - every) * per).toFixed(3)])
  return out
}
export const typedAt = (text: string, len: number, local: number) => typeTimes(text, len).findLast(([, at]) => at <= local + 1e-6)?.[0] ?? 0
// The settings that make a text's look (not its words, place or timing): what a text style saves and puts on.
export const TEXT_LOOK = ['style', 'color', 'size', 'font', 'align', 'width', 'outline', 'shadow', 'boxAlpha', 'hlColor', 'hlStyle', 'enter', 'exit', 'loop'] as const

// A censor box's blur (its radius, a part of the frame's width), the same in the preview and the export.
export const CENSOR_BLUR = 0.03
// Effects on a video-track clip. Blur's radius is BLUR of the frame's width; shake moves the picture, enlarged to cover
// it, up to SHAKE of the frame each way (shakeAt: -1…1 at `t` seconds into the clip, two waves each way so it doesn't
// look like a loop; the export uses the same waves).
export const BLUR = 0.012
export const SHAKE = 0.02
export const SHAKE_WAVES = { x: [[37, 0, 0.6], [23, 2, 0.4]], y: [[29, 1, 0.6], [17, 3, 0.4]] } as const
export const shakeAt = (t: number) => {
  const wave = (ws: readonly (readonly number[])[]) => ws.reduce((sum, [f, ph, a]) => sum + a * Math.sin(t * f + ph), 0)
  return { x: wave(SHAKE_WAVES.x), y: wave(SHAKE_WAVES.y) }
}

// Pauses in a sound, from its waveform (peaksOf): stretches quieter than `level` dB under its loud parts, lasting at least
// `min` seconds, between `from` and `to` (seconds in the file). Each is shortened by `keep` at both ends, so a little
// breath stays and no word is clipped.
export const PAUSES = { natural: { level: -30, min: 0.6, keep: 0.15 }, tight: { level: -30, min: 0.3, keep: 0.06 } }
export function pausesIn(peaks: Uint8Array, from: number, to: number, { level, min, keep } = PAUSES.natural): [number, number][] {
  const quiet = 255 * (10 ** (level / 20)) ** 0.8 // as peaksOf scales
  const out: [number, number][] = []
  let run = -1
  const last = Math.min(peaks.length, Math.ceil(to * PEAKS))
  for (let k = Math.max(0, Math.floor(from * PEAKS)); k <= last; k++) {
    if (k < last && peaks[k] < quiet) { if (run < 0) run = k; continue }
    if (run < 0) continue
    const [a, b] = [Math.max(from, run / PEAKS), Math.min(to, k / PEAKS)]
    if (b - a >= min && b - a - 2 * keep > 0.05) out.push([+(a + keep).toFixed(3), +(b - keep).toFixed(3)])
    run = -1
  }
  return out
}
// Beats in a song, from its waveform between from and to (seconds in its file): moments where it gets suddenly louder
// than the 50 ms just before, by clearly more than such jumps around it (the half second either side), at least
// BEAT_GAP apart. Returns seconds in the file.
// ponytail: loudness jumps only, no tempo tracking; soft songs with no drums find few beats. A real beat tracker if it matters.
export const BEAT_GAP = 0.25
export function beatsIn(peaks: Uint8Array, from: number, to: number): number[] {
  const [a, b] = [Math.max(0, Math.floor(from * PEAKS)), Math.min(peaks.length, Math.ceil(to * PEAKS))]
  const back = Math.round(0.05 * PEAKS)
  const rise = new Float32Array(b - a)
  for (let k = a + back; k < b; k++) {
    let m = 0
    for (let j = k - back; j < k; j++) m = Math.max(m, peaks[j])
    rise[k - a] = Math.max(0, peaks[k] - m)
  }
  const half = Math.round(0.5 * PEAKS), gap = Math.round(BEAT_GAP * PEAKS)
  const out: number[] = []
  let sum = 0
  for (let k = 0; k < Math.min(rise.length, half); k++) sum += rise[k]
  for (let k = 0; k < rise.length; k++) {
    if (k + half < rise.length) sum += rise[k + half]
    if (k - half - 1 >= 0) sum -= rise[k - half - 1]
    const n = Math.min(rise.length, k + half + 1) - Math.max(0, k - half)
    if (rise[k] < 12 || rise[k] < 3 * (sum / n)) continue
    let top = true
    for (let j = Math.max(0, k - gap); j <= Math.min(rise.length - 1, k + gap) && top; j++) if (rise[j] > rise[k] || (rise[j] === rise[k] && j < k)) top = false
    if (top && (!out.length || (a + k) / PEAKS - out.at(-1)! >= BEAT_GAP)) out.push(+((a + k) / PEAKS).toFixed(3))
  }
  return out
}

// Cuts pauses (seconds in its file) out of a video-track clip: it's cut at both ends of each and the part between goes,
// with its connected sound; anything else linked to it stays, moved up to the gap (see removeItems). A clip that's all
// pause, or plays backwards, is left alone. Returns the seconds taken out.
export function removePauses(p: EditProject, id: string, pauses: [number, number][], newId: () => string): number {
  const clip = p.items.find((it) => it.id === id)
  if (clip?.media !== 'video' || clip.reverse) return 0
  const at = (s: number) => clip.start + (s - clip.in) / clip.speed
  // The first id splitClip asks for is the clip's second part (the rest go to what's linked to it).
  const cut = (t: number) => {
    let made = ''
    return splitClip(p, id, t, () => {
      const x = newId()
      made ||= x
      return x
    }) ? made : ''
  }
  let saved = 0
  for (const [a, b] of [...pauses].sort((x, y) => y[0] - x[0])) {
    const tail = cut(at(b))
    const mid = cut(at(a)) || (at(a) - clip.start < 0.06 ? id : '')
    if (!mid || (mid === id && !tail)) continue
    const sound = tiedSound(p, p.items.find((it) => it.id === mid)!)
    removeItems(p, [mid, ...(sound ? [sound.id] : [])])
    saved += (b - a) / clip.speed
  }
  return +saved.toFixed(3)
}

// Where to split a long recording for transcription (kie takes at most 60 minutes): about every 20 minutes, in the middle
// of the pause nearest each mark (within 3 minutes), so no word is cut in two. Returns the edges, from 0 to length; the
// last part may run up to 22 minutes rather than leave a sliver.
export function transcriptParts(length: number, pauses: number[][], part = 20 * 60): number[] {
  const cuts = [0]
  while (length - cuts.at(-1)! > part + 120) {
    const mark = cuts.at(-1)! + part
    const near = pauses.map(([a, b]) => (a + b) / 2).filter((m) => Math.abs(m - mark) < 180).sort((a, b) => Math.abs(a - mark) - Math.abs(b - mark))[0]
    cuts.push(near ?? mark)
  }
  return [...cuts, length]
}

// Items for export: each starts and ends on a whole frame, the nearest to its own times, or where the next one starts if
// they touch. Rounding only their lengths let small errors add up (0.35 s over 213 clips), so labels and effects drifted
// ahead of the picture.
export function onFrames<T extends { start: number; length: number }>(items: T[], fps: number): T[] {
  return items.map((x, i) => {
    const end = x.start + x.length
    const next = items[i + 1]?.start
    const start = toFrame(x.start, fps)
    return { ...x, start, length: Math.max(1 / fps, toFrame(next !== undefined && Math.abs(next - end) < 0.01 ? next : end, fps) - start) }
  })
}
// The items seen between two times.
export const within = <T extends { start: number; length: number }>(items: T[], from: number, to: number) => items.filter((x) => x.start < to && x.start + x.length > from)

// A long edit's video track in batches of about `size` clips, for export (one ffmpeg decoder per clip: 150 4K clips
// at once ran a 16 GB Mac out of memory). Measured on 40 cuts of 10-bit HEVC: batches of 10 were fastest (30 s) at the
// least memory (1.2 GB); 5 was as lean but slower, 20 took 1.7 GB, split only at plain cuts (a crossfade needs both its clips in one
// batch, so a long run of them makes a bigger batch). Short edits stay one batch.
export function batchesOf<T extends { start: number; length: number; transition?: { type: string } }>(main: T[], size = 10): T[][] {
  const groups: T[][] = [[]]
  main.forEach((c, i) => {
    const g = groups.at(-1)!
    const before = main[i - 1]
    const crossfade = overlaps(c.transition) && before && before.start + before.length - c.start > 0.01
    if (g.length >= size && !crossfade) groups.push([c])
    else g.push(c)
  })
  return groups
}

// Captions as an .srt file for YouTube: the caption-style texts on shown text tracks, timed within the exported part.
export function toSrt(p: EditProject, range?: [number, number]): string {
  const [from, to] = range ?? [0, duration(p)]
  const shown = new Set(p.tracks.filter((t) => t.kind === 'text' && !t.hidden).map((t) => t.id))
  const stamp = (t: number) => {
    const ms = Math.round(Math.max(0, t) * 1000)
    const [h, m, s] = [Math.floor(ms / 3_600_000), Math.floor(ms / 60_000) % 60, Math.floor(ms / 1000) % 60]
    return `${[h, m, s].map((x) => String(x).padStart(2, '0')).join(':')},${String(ms % 1000).padStart(3, '0')}`
  }
  return p.items
    .filter((it) => shown.has(it.track) && it.style === 'caption' && it.text?.trim() && it.start < to && it.start + itemLength(it) > from)
    .sort((a, b) => a.start - b.start)
    .map((it, i) => `${i + 1}\n${stamp(Math.max(it.start, from) - from)} --> ${stamp(Math.min(it.start + itemLength(it), to) - from)}\n${it.text!.trim()}\n`)
    .join('\n')
}

// Markers as YouTube chapter lines for the description. YouTube shows chapters only when the first is at 0:00, there
// are at least 3, and each lasts 10 seconds or more: the first line is added at 0:00, and `problem` says what's missing.
export function chapters(p: EditProject, range?: [number, number]): { text: string; problem?: string } {
  const [from, to] = range ?? [0, duration(p)]
  const at = [0, ...(p.markers ?? []).filter((m) => m > from + 0.5 && m < to).map((m) => m - from)]
  const stamp = (t: number) => {
    const s = Math.floor(t)
    const [h, m] = [Math.floor(s / 3600), Math.floor(s / 60) % 60]
    return `${h ? `${h}:${String(m).padStart(2, '0')}` : m}:${String(s % 60).padStart(2, '0')}`
  }
  const text = at.map((t, i) => `${stamp(t)} ${i ? `Chapter ${i + 1}` : 'Intro'}`).join('\n')
  const short = at.some((t, i) => (at[i + 1] ?? to - from) - t < 10)
  const problem = at.length < 3 ? 'YouTube needs at least 3 chapters: add markers (M) where each part starts.'
    : short ? 'YouTube needs every chapter to last at least 10 seconds: move or remove the markers that are too close.' : undefined
  return { text, ...(problem && { problem }) }
}

// When a file was made, from a name cameras give it (DJI_20261212133310_0009_D.MP4, IMG_20261212_133310.jpg), in ms.
export function nameDate(name: string): number | undefined {
  const m = /(?<!\d)(20\d\d)(\d\d)(\d\d)[_-]?(\d\d)(\d\d)(\d\d)(?!\d)/.exec(name)
  if (!m) return
  const [y, mo, d, h, mi, s] = m.slice(1).map(Number)
  return mo >= 1 && mo <= 12 && d >= 1 && d <= 31 && h < 24 && mi < 60 && s < 60 ? +new Date(y, mo - 1, d, h, mi, s) : undefined
}

// A sound's waveform for the timeline: its loudest moment in each 1/200 s, 0-255. Scaled to the file's own loud parts (a
// voice recorded quietly would be a flat line otherwise), but never so far that near silence looks like sound.
export const PEAKS = 200
export function peaksOf(samples: Int16Array, rate: number): Uint8Array {
  const per = rate / PEAKS
  const raw = new Uint16Array(Math.ceil(samples.length / per))
  for (let i = 0; i < samples.length; i++) {
    const [k, v] = [Math.floor(i / per), Math.abs(samples[i])]
    if (v > raw[k]) raw[k] = v
  }
  const loud = Math.max(328, Uint16Array.from(raw).sort()[Math.floor((raw.length - 1) * 0.995)] ?? 0)
  return Uint8Array.from(raw, (v) => Math.round(255 * Math.min(1, v / loud) ** 0.8))
}
