// npm run check: every model builds a request and gets a price, and @ mentions turn into what each model understands.
import assert from 'node:assert/strict'
import { buildInput, fill, resolveMentions, slotLabel, slotsOf, type Refs } from '../src/shared/inputs'
import { generators, isEleven, MEDIA_MODELS } from '../src/shared/models'
import { estimate, priceLabel } from '../src/shared/prices'
import { clipFor, clipLength, split, starts, timing } from '../src/shared/timing'
import { cubeText, curveFn, fromClaude, gradeKey, gradePixel, graded, isConversion, levels, lookOf, lutLabel, lutOf, matchedLook, matchTone, measure, parseCube, sampleCube, toClaude, toneOf, wheelRgb } from '../src/shared/grade'
import { animAt, beatsIn, overlaps, PEAKS, roll, slip, loopAt, typeTimes, typedAt, smoothKeys, PAUSES, pausesIn, removePauses, atempo, audible, batchesOf, chapters, duration, EDIT_VERSION, keyAt, onFrames, overlap, peaksOf, setKeyed, settingsOf, sizeOf, toggleKey, valueAt, itemLength, layout, litWord, MAIN, nameDate, removeItems, snap, splitAt, splitClip, toFrame, toSrt, transcriptParts, upgrade, within } from '../src/shared/timeline'
import { oneAtATime } from '../src/shared/queue'
import type { Attachment, Item, MediaKind } from '../src/shared/types'

const img = (file: string): Attachment => ({ kind: 'uploads', file, name: file, mime: 'image/png' })
const model = (id: string) => MEDIA_MODELS.find((m) => m.id === id)!
const credits = (id: string, input: Record<string, unknown>) => estimate(id, input)!

let unpriced = 0
for (const kind of ['image', 'video', 'audio'] as MediaKind[]) {
  for (const m of generators(kind)) {
    const plain = buildInput(m, {}, {})
    const framed = slotsOf(m).length ? buildInput(m, {}, fill({}, slotsOf(m), [img('a.png'), img('b.png')])) : null
    const price = (input: Record<string, unknown>) => priceLabel(estimate(m.id, input, 100)) || 'no price'
    if (!estimate(m.id, plain.input, 100) && !isEleven(m.id)) unpriced++
    console.log(
      `${kind.padEnd(5)} ${m.label.padEnd(28)} ${m.text ? price(plain.input).padEnd(34) : 'needs an image'.padEnd(34)}` +
        (framed ? ` with images: ${price(framed.input)}${framed.missing ? ' (missing a slot)' : ''}` : ''),
    )
  }
}

// Prices narrowed from kie's list by the chosen settings.
assert.equal(credits('kling-2-6', { duration: '5', sound: false }).hi, 63)
assert.equal(credits('kling-2-6', { duration: '10', sound: true }).hi, 252)
assert.equal(credits('kling-3-turbo', { duration: '10', resolution: '1080p' }).hi, 252)
assert.equal(credits('minimax-h3-reference', { duration: '5', resolution: '768P' }).hi, 40)
assert.equal(credits('imagen-4-fast', {}).hi, 4)
assert.equal(credits('flux-3-klein', { resolution: '2K' }).hi, 2.5)
assert.equal(credits('gpt-image-1-5', { quality: 'high' }).hi, 22)
// Hand-checked prices still win.
assert.equal(credits('nano-banana-pro', { resolution: '4K' }).hi, 24)

// One request makes one result: models that default to several (Wan 2.7 Image makes 4, all billed) are pinned to 1.
for (const m of MEDIA_MODELS) for (const sp of [m.text, m.image]) {
  if (!sp) continue
  const count = sp.fields.find((f) => /^(n|num_images|number_of_images|num_outputs)$/.test(f.name))
  assert.ok(!count || count.default === undefined || Number(count.default) === 1, `${m.id} would make ${count?.default} results per request`)
  assert.ok(!count || count.default !== undefined || sp.fixed?.[count.name] !== undefined || /default: ?1\b/.test(count.description), `${m.id}: ${count?.name} has no default; pin it in fixed`)
}

// Series: a scene runs as long as its dialogue (plus short pauses), and the clip asked for is the shortest that covers it.
assert.deepEqual(timing({ lines: [] }), { voices: [], seconds: 3 })
const two = timing({ lines: [{ speaker: 'A', text: '', seconds: 2 }, { speaker: 'B', text: '', seconds: 1.5 }] })
assert.deepEqual(two.voices.map((v) => +v.toFixed(2)), [0.3, 2.65])
assert.equal(+two.seconds.toFixed(2), 4.8)
assert.equal(clipFor([5, 10, 15], 4.8), 5)
assert.equal(clipFor([6, 10, 15], 11), 15)
assert.equal(clipFor([5, 10], 20), 10)

// Editor: clip length counts trim, speed and held frames; splitting moves later voices to the second part.
const clip = { id: 'a', sceneId: 's', in: 1, out: 7, speed: 1.25, pan: 0, zoom: 1, hold: 0.5, sound: false, voices: [{ line: 0, at: 0.3 }, { line: 1, at: 3 }] }
assert.equal(clipLength(clip), 5.3)
assert.deepEqual(starts([clip, { ...clip, speed: 1, hold: 0 }]), { at: [0, 5.3], total: 11.3 })
const parts = split(clip, 4, 'b')!
assert.deepEqual([parts[0].out, parts[0].hold, parts[0].voices.length], [4, 0, 1])
assert.deepEqual([parts[1].in, parts[1].hold, parts[1].voices], [4, 0.5, [{ line: 1, at: 0.6 }]])
assert.equal(split(clip, 1.05, 'c'), null)

// Video editor: lengths, back-to-back main track, splitting (inside the clip and inside a held frame), snapping.
const vid = { id: 'v', track: MAIN, start: 0, label: '', media: 'video' as const, in: 1, out: 5, speed: 2, hold: 1 }
assert.equal(itemLength(vid), 3)
const proj = layout({ id: 'p', title: '', aspect: '9:16', imports: [], exports: [], createdAt: 0, tracks: [],
  items: [vid, { id: 'i', track: MAIN, start: 99, label: '', media: 'image', duration: 2 }, { id: 'a', track: 'a1', start: 7, label: '', media: 'audio', in: 0, out: 1 }] })
assert.deepEqual(proj.items.map((it) => it.start), [0, 3, 7])
assert.equal(duration(proj), 8)
const [p1, p2] = splitAt(vid, 1, 'w')!
assert.deepEqual([p1.out, p2.in, p2.start, itemLength(p1) + itemLength(p2)], [3, 3, 1, 3])
const [h1, h2] = splitAt(vid, 2.5, 'h')!
assert.deepEqual([h1.hold, h2.in, h2.hold, itemLength(h2)], [0.5, 5, 0.5, 0.5])
assert.equal(splitAt(vid, 0.02, 'x'), null)
assert.equal(snap(4.93, [0, 5, 9], 0.2), 5)
assert.equal(snap(4.5, [0, 5, 9], 0.2), 4.5)

// Deleting the 2-5 s clip closes its gap: other tracks keep everything, uncut; what started inside moves to 2, later items move up.
const cut = layout({ id: 'c', title: '', aspect: '9:16', imports: [], exports: [], createdAt: 0, tracks: [], items: [
  { id: 'm1', track: MAIN, start: 0, label: '', media: 'image', duration: 2 }, { id: 'm2', track: MAIN, start: 0, label: '', media: 'image', duration: 3 },
  { id: 'm3', track: MAIN, start: 0, label: '', media: 'image', duration: 4 },
  { id: 'in', track: 't', start: 2.5, label: '', text: 'x', duration: 1 }, { id: 'across', track: 't', start: 1, label: '', text: 'x', duration: 6 },
  { id: 'head', track: 'a', start: 4, label: '', media: 'audio', in: 0, out: 3 }, { id: 'after', track: 'a', start: 6, label: '', media: 'audio', in: 0, out: 1 },
  { id: 'music', track: 'a', start: 0, label: '', media: 'audio', in: 0, out: 9 }] })
removeItems(cut, ['m2'])
const by = (id: string) => cut.items.find((it) => it.id === id)
assert.deepEqual([by('in')!.start, by('in')!.duration], [2, 1])
assert.deepEqual([by('across')!.start, by('across')!.duration], [1, 6])
assert.deepEqual([by('head')!.start, by('head')!.in, itemLength(by('head')!)], [2, 0, 3])
assert.equal(by('after')!.start, 3)
assert.deepEqual([by('music')!.start, itemLength(by('music')!)], [0, 9])
assert.equal(layout(cut).items.filter((it) => it.track === MAIN).map((it) => it.start).join(), '0,2')
// Links: what's linked to a clip moves when it moves and is cut with it; deleting the clip unlinks and keeps it.
const vref = { kind: 'media' as const, file: 'x.mp4' }
const clipA = { id: 'A', track: MAIN, start: 0, label: 'A', media: 'video' as const, ref: vref, in: 0, out: 2, speed: 1 }
const clipB = { id: 'B', track: MAIN, start: 2, label: 'B', media: 'video' as const, ref: vref, in: 0, out: 3, speed: 1 }
const line = { id: 'v', track: 'au', start: 2.5, label: 'v', media: 'audio' as const, ref: vref, in: 0, out: 2, link: 'B' }
const free = { id: 'f', track: 'au2', start: 2.5, label: 'f', media: 'audio' as const, ref: vref, in: 0, out: 1 }
const linked = layout({ id: 'l', version: 1, fps: 30, title: '', aspect: '9:16', imports: [], exports: [], createdAt: 0, tracks: [], items: [clipA, clipB, line, free] })
// B moved first: its voice comes along (still 0.5 s into B), the unlinked sound stays.
const swapped = layout({ ...linked, items: [linked.items[1], linked.items[0], ...linked.items.slice(2)] })
assert.deepEqual(swapped.items.map((it) => it.start), [0, 3, 0.5, 2.5])
// Cutting B at 3.5 cuts its voice there too; the second half of the voice follows the second half of B.
const cutB = structuredClone(linked)
let n = 0
assert.ok(splitClip(cutB, 'B', 3.5, () => `n${n++}`))
assert.deepEqual(cutB.items.filter((it) => it.track === 'au').map((it) => [it.start, it.link]), [[2.5, 'B'], [3.5, 'n0']])
// Deleting B keeps its voice, now unlinked, and the free sound; both move to where B was.
const noB = structuredClone(linked)
removeItems(noB, ['B'])
assert.deepEqual(noB.items.map((it) => [it.id, it.start, it.link]), [['A', 0, undefined], ['v', 2, undefined], ['f', 2, undefined]])
// A clip's own extracted sound stays in step with it, whatever is done to the clip, until it's disconnected.
{
  const own = { id: 's', track: 'au', start: 2, label: 's', media: 'audio' as const, ref: vref, in: 0, out: 3, link: 'B', tied: true }
  const q = layout({ ...structuredClone(linked), items: [clipA, clipB, own, free] })
  const step = (x: typeof q) => layout(x).items.filter((it) => it.tied).map((it) => { const c = layout(x).items.find((y) => y.id === it.link)!; return it.start === c.start && it.in === c.in && it.out === c.out && itemLength(it) === itemLength(c) })
  assert.deepEqual(step({ ...q, items: [q.items[1], q.items[0], ...q.items.slice(2)] }), [true])
  assert.deepEqual(step({ ...q, items: q.items.map((it) => (it.id === 'B' ? { ...it, in: 1, speed: 2 } as typeof it : it)) }), [true])
  let k = 0
  const two = structuredClone(q)
  splitClip(two, 'B', 3.5, () => `k${k++}`)
  assert.deepEqual(step(two), [true, true])
  assert.deepEqual(layout(two).items.filter((it) => it.tied).map((it) => [it.start, it.in, it.out]), [[2, 0, 1.5], [3.5, 1.5, 3]])
  const over = layout({ ...structuredClone(q), items: structuredClone(q.items).map((it) => (it.id === 'B' ? { ...it, track: 'ov', start: 7 } : it)) })
  splitClip(over, 'B', 8, () => `k${k++}`)
  assert.deepEqual(step(over), [true, true])
  const gone = structuredClone(q)
  removeItems(gone, ['B'])
  assert.ok(gone.items.some((it) => it.id === 's' && !it.tied && !it.link))
  // A quiet voice fills the waveform; near silence stays flat.
  const wave = (a: number) => peaksOf(Int16Array.from({ length: 8000 }, (_, i) => Math.round(a * Math.sin(i))), 8000)
  assert.ok(wave(800).length === 200 && Math.max(...wave(800)) === 255 && Math.max(...wave(20)) < 40)
}
// A sound has no held frame: splitting one never gives it one.
const [s1, s2] = splitAt(line, 3, 's')!
assert.ok(!('hold' in s1) && !('hold' in s2))
// Word-by-word captions: one item, words timed from its start; cutting it gives each half its words.
const cap = { id: 'c', track: 't', start: 10, label: 'Caption', text: 'one two three', duration: 1.5, words: [{ text: 'one', start: 0, end: 0.4 }, { text: 'two', start: 0.5, end: 0.9 }, { text: 'three', start: 1, end: 1.4 }] }
assert.deepEqual([litWord(cap.words, 0), litWord(cap.words, 0.45), litWord(cap.words, 0.5), litWord(cap.words, 1.4)], [0, 0, 1, 2])
const [c1, c2] = splitAt(cap, 10.7, 'c2') as [typeof cap, typeof cap]
assert.deepEqual([c1.text, c2.text, c2.words[0].start, c2.words.length], ['one two', 'three', 0.3, 1])
assert.equal(toFrame(4.933, 30), 148 / 30)
// Upgrading a project saved before versions: a frame rate, and one item per caption instead of one per word.
const old = upgrade({ id: 'o', title: '', aspect: '9:16', imports: [], exports: [], createdAt: 0, tracks: [], items: [
  { id: 'w0', track: 't', start: 1, label: 'Caption', text: 'hi there', style: 'caption', hl: 0, y: 0.68, duration: 0.5 },
  { id: 'w1', track: 't', start: 1.5, label: 'Caption', text: 'hi there', style: 'caption', hl: 1, y: 0.68, duration: 0.6 },
  { id: 'w2', track: 't', start: 2.2, label: 'Caption', text: 'bye', style: 'caption', hl: 0, y: 0.68, duration: 0.4 },
  { id: 'v0', track: MAIN, start: 0, label: 'clip', media: 'video', ref: vref, in: 0, out: 2 }] })
assert.deepEqual([old.version, old.fps], [EDIT_VERSION, 30])
assert.deepEqual(old.items.map((it) => it.id), ['w0', 'w2', 'v0'])
assert.deepEqual(old.items[0].words, [{ text: 'hi', start: 0, end: 0.5 }, { text: 'there', start: 0.5, end: 1.1 }])
assert.equal(old.items[0].duration, 1.1)
assert.ok(!('hl' in old.items[0]) && !('hl' in old.items[1]))
assert.equal(old.items[2].speed, 1)
// Upgrading is safe to run again.
assert.deepEqual(upgrade(old), old)
// Export sizes: 1080p by default, 720p and 4K on request, for every shape.
assert.deepEqual([sizeOf('9:16'), sizeOf('4:5'), sizeOf('4:5', '720p'), sizeOf('9:16', '2160p'), sizeOf('16:9', '2160p')], [[1080, 1920], [1080, 1350], [720, 900], [2160, 3840], [3840, 2160]])
// Crossfades: the clip fading in overlaps the one before by the fade's length (at most half of either), so the video is
// that much shorter; other transitions don't move anything.
const fadeProj = layout({ id: 'x', version: 2, fps: 30, title: '', aspect: '9:16', imports: [], exports: [], createdAt: 0, tracks: [], items: [
  { ...clipA, id: 'f1', out: 3 }, { ...clipB, id: 'f2', start: 0, transition: { type: 'fade' as const, seconds: 1 } }, { ...clipA, id: 'f3', start: 0, transition: { type: 'black' as const, seconds: 0.2 } }] })
assert.deepEqual(fadeProj.items.map((it) => it.start), [0, 2, 5])
assert.equal(overlap({ ...clipA, out: 0.6 }, { ...clipB, transition: { type: 'fade', seconds: 1 } }), 0.3)
// Keyframes: straight lines between keys, held outside them; the slider sets the key at the playhead, the diamond adds
// or removes one; cutting an item keeps the value at the cut on both sides.
const ks = [{ t: 1, v: 0 }, { t: 3, v: 1 }]
assert.deepEqual([valueAt(ks, 0, 9), valueAt(ks, 2, 9), valueAt(ks, 5, 9), valueAt(undefined, 2, 9)], [0, 0.5, 1, 9])
const fadingIn = { ...clipA, id: 'k', out: 4 } as Item
let plain = 0
setKeyed(fadingIn, 'volume', 1, 0.7, (v) => (plain = v))
assert.deepEqual([plain, fadingIn.keys], [0.7, undefined])
toggleKey(fadingIn, 'volume', 0, 0.2)
toggleKey(fadingIn, 'volume', 2, 1)
setKeyed(fadingIn, 'volume', 2, 0.8, () => {})
assert.deepEqual(fadingIn.keys!.volume, [{ t: 0, v: 0.2 }, { t: 2, v: 0.8 }])
assert.ok(keyAt(fadingIn.keys!.volume, 2.01))
const [kA, kB] = splitAt(fadingIn, 1, 'k2')!
assert.deepEqual([kA.keys!.volume!.at(-1), kB.keys!.volume![0], kB.keys!.volume![1]], [{ t: 1, v: 0.5 }, { t: 0, v: 0.5 }, { t: 1, v: 0.8 }])
toggleKey(fadingIn, 'volume', 0, 0)
toggleKey(fadingIn, 'volume', 2, 0)
assert.equal(fadingIn.keys, undefined)
// A reversed clip's first part is the end of its footage; the second part never repeats the transition into the clip.
const back = { ...clipA, out: 4, reverse: true, transition: { type: 'black' as const, seconds: 0.2 } }
const [r1, r2] = splitAt(back, 1, 'r2')!
assert.deepEqual([r1.in, r1.out, r2.in, r2.out, r2.transition], [3, 4, 0, 3, undefined])
// A sped-up sound is shorter, and cut where its sped-up footage is.
const fast = { ...line, out: 4, speed: 2 }
assert.equal(itemLength(fast), 2)
assert.equal(splitAt(fast, 3.5, 'q')![0].out, 2)
// Solo: when any track is soloed, only soloed tracks are heard; otherwise every track not muted.
const solo = { ...linked, tracks: [{ id: 'au', kind: 'audio' as const, name: 'a', solo: true }, { id: 'au2', kind: 'audio' as const, name: 'b' }, { id: 'au3', kind: 'audio' as const, name: 'c', muted: true }] }
assert.deepEqual([audible(solo, 'au'), audible(solo, 'au2'), audible({ ...solo, tracks: solo.tracks.slice(1) }, 'au2'), audible({ ...solo, tracks: solo.tracks.slice(1) }, 'au3')], [true, false, true, false])
// Upgrading from 1: a transition gets its length, an export becomes a record.
const v1 = upgrade({ ...linked, version: 1, exports: ['a.mp4'], createdAt: 5, items: [{ ...clipA, transition: 'zoom' }] })
assert.deepEqual([v1.version, v1.items[0].transition, v1.exports], [EDIT_VERSION, { type: 'zoom', seconds: 0.3 }, [{ file: 'a.mp4', at: 5 }]])
// Upgrading from 2: a text's anim becomes how it comes in (fade, or slide up) and goes out (a fade).
const v2 = upgrade({ ...linked, version: 2, items: [{ id: 't', track: 'tx', start: 0, label: '', text: 'hi', duration: 2, anim: 'slide' }] })
assert.deepEqual([v2.items[0].enter, v2.items[0].exit, 'anim' in v2.items[0]], ['slide-up', 'fade', false])
// Animations: a slide up starts below its place, faded out, and is in place by 0.3 s; it leaves upwards. Pop starts at
// 60% and overshoots before settling; nothing moves without one. A short item's animation takes at most half of it.
const near = (a: number, b: number) => Math.abs(a - b) < 1e-9
const up = (t: number) => animAt('slide-up', 'slide-up', t, 2)
assert.ok(up(0).y > 0 && up(0).opacity === 0 && near(up(0.3).y, 0) && up(1).opacity === 1 && up(2).y < 0 && up(2).opacity === 0)
assert.ok(near(animAt('pop', undefined, 0, 2).scale, 0.6) && animAt('pop', undefined, 0.2, 2).scale > 1 && near(animAt('pop', undefined, 0.3, 2).scale, 1))
assert.deepEqual(animAt(undefined, undefined, 0, 2), { opacity: 1, x: 0, y: 0, scale: 1 })
assert.equal(animAt('fade', undefined, 0.1, 0.4).opacity, 0.5)
// Pauses: a 10 s sound, loud except 2-3 s (a pause) and 5-5.2 s (a breath, too short to cut). Natural keeps 0.15 s each side.
const wave = new Uint8Array(10 * 200).fill(200)
wave.fill(3, 400, 600)
wave.fill(3, 1000, 1040)
assert.deepEqual(pausesIn(wave, 0, 10), [[2.15, 2.85]])
assert.deepEqual(pausesIn(wave, 0, 10, PAUSES.tight), [[2.06, 2.94]])
assert.deepEqual(pausesIn(wave, 2.5, 10), [], 'a pause cut short by the clip\'s start is too short to remove')
// Cut from a clip on the main track (in 1 s, at 2× from 4 s on the timeline): the pause goes with its connected sound, the
// clip closes up and what comes after moves up by the pause's length on the timeline.
const talk = layout({ ...linked, items: [{ ...clipA, out: 1 }, { ...clipB, id: 'T', in: 1, out: 9, speed: 2 }, { id: 'ts', track: 'au', start: 0, label: '', media: 'audio' as const, ref: vref, in: 1, out: 9, tied: true, link: 'T' }, { ...clipB, id: 'after', out: 1 }] })
let made = 0
const saved = removePauses(talk, 'T', [[2.15, 2.85]], () => `n${++made}`)
const cutUp = layout(talk)
assert.equal(saved, 0.35)
assert.deepEqual(cutUp.items.filter((it) => it.track === MAIN).map((it) => [it.id, it.in, it.out]), [['A', 0, 1], ['T', 1, 2.15], ['n1', 2.85, 9], ['after', 0, 1]])
assert.equal(cutUp.items.filter((it) => it.tied).length, 2)
assert.equal(cutUp.items.find((it) => it.id === 'after')!.start, 1 + 4 - 0.35)
// Smooth keys: the same ends, but slow at both (a quarter of the way through it's gone 15.6%, not 25%), halfway at the
// middle; keys added after are smooth too, and cutting keeps it.
const eased = { ...clipA, keys: { zoom: [{ t: 0, v: 1 }, { t: 2, v: 2 }] } }
smoothKeys(eased, 'zoom', true)
assert.deepEqual([valueAt(eased.keys.zoom, 0, 0), valueAt(eased.keys.zoom, 0.5, 0), valueAt(eased.keys.zoom, 1, 0), valueAt(eased.keys.zoom, 2, 0)], [1, 1.15625, 1.5, 2])
toggleKey(eased, 'zoom', 1.5, 1.8)
assert.ok(eased.keys!.zoom!.every((k) => k.ease))
const [e1, e2] = splitAt(eased, 1, 'e2')!
assert.ok([...e1.keys!.zoom!, ...e2.keys!.zoom!].every((k) => k.ease))
smoothKeys(eased, 'zoom', false)
assert.ok(eased.keys!.zoom!.every((k) => !('ease' in k)))
// Typewriter: a letter every 0.05 s (spaces don't count), all in by half the text's length; a long text adds several
// letters a step (at most 60 pictures); typing a typed text never shows a letter before its time.
assert.deepEqual(typeTimes('ab c', 3), [[1, 0], [2, 0.05], [3, 0.1]])
assert.deepEqual(typeTimes('abcd', 0.2).map(([, at]) => at), [0, 0.025, 0.05, 0.075])
const long = typeTimes('x'.repeat(150), 20)
assert.ok(long.length <= 60 && long.at(-1)![0] === 150 && long[0][0] === 3)
assert.deepEqual([typedAt('ab c', 3, 0), typedAt('ab c', 3, 0.06), typedAt('ab c', 3, 9)], [1, 2, 3])
assert.equal(animAt('type', undefined, 0, 2).opacity, 1, 'typing does its own appearing')
// Loops: bounce is in place at each beat and highest halfway; pulse is normal size at each beat, largest halfway.
assert.ok(near(loopAt('bounce', 0).y, 0) && near(loopAt('bounce', 0.4).y, -0.03) && near(loopAt('bounce', 0.8).y, 0))
assert.ok(near(loopAt('pulse', 0).scale, 1) && near(loopAt('pulse', 0.4).scale, 1.12) && loopAt(undefined, 0.4).scale === 1)
// Wipes, slides and circles overlap like a crossfade (shortening the video, kept in one batch); dips and zooms don't.
assert.ok(overlaps({ type: 'wipe' }) && overlaps({ type: 'slide' }) && overlaps({ type: 'circle' }) && !overlaps({ type: 'black' }) && !overlaps(undefined))
assert.equal(overlap({ ...clipA, out: 4 }, { ...clipB, transition: { type: 'slide', seconds: 0.5 } }), 0.5)
const slid = layout({ ...linked, items: [{ ...clipA, out: 4 }, { ...clipB, transition: { type: 'circle' as const, seconds: 0.6 } }] })
assert.equal(slid.items[1].start, 3.4)
// Slip: same place and length, another part of the file, never past either end of it.
const slipped = { ...clipB, source: 5 }
slip(slipped, { ...clipB, source: 5 }, 1.5)
assert.deepEqual([slipped.in, slipped.out, slipped.start], [1.5, 4.5, 2])
slip(slipped, { ...clipB, source: 5 }, 9)
assert.deepEqual([slipped.in, slipped.out], [2, 5])
slip(slipped, { ...clipB, source: 5 }, -1)
assert.deepEqual([slipped.in, slipped.out], [0, 3])
// Roll: the cut moves, A grows as much as B shrinks; capped by A's file (4 s) and by B keeping 0.1 s.
const [ra, rb] = [{ ...clipA, source: 4 }, { ...clipB }]
assert.equal(roll(ra, rb, { ...clipA, source: 4 }, clipB, 0.5), 0.5)
assert.deepEqual([ra.out, rb.in, rb.start, rb.out], [2.5, 0.5, 2.5, 3])
assert.equal(roll(ra, rb, { ...clipA, source: 4 }, clipB, 5), 2)
assert.equal(roll(ra, rb, { ...clipA, source: 4 }, { ...clipB, in: 0.3 }, -1), -0.3)
assert.deepEqual([ra.out, rb.in], [1.7, 0])
// Beats: a hit every 0.5 s over a steady hum (with a softer one between, too weak to count) is found on each hit.
const song = new Uint8Array(4 * PEAKS).fill(60)
for (let t = 0.5; t < 4; t += 0.5) song.fill(200, Math.round(t * PEAKS), Math.round(t * PEAKS) + 8)
for (let t = 0.75; t < 4; t += 0.5) song.fill(75, Math.round(t * PEAKS), Math.round(t * PEAKS) + 8)
assert.deepEqual(beatsIn(song, 0, 4), [0.5, 1, 1.5, 2, 2.5, 3, 3.5])
assert.deepEqual(beatsIn(song, 1.2, 2.6), [1.5, 2, 2.5])
assert.deepEqual(beatsIn(new Uint8Array(400).fill(90), 0, 2), [])
// Slow clips chain atempo, which only goes down to 0.5×.
assert.equal(atempo(1), 'anull')
assert.equal(atempo(1.25), 'atempo=1.25')
assert.equal(atempo(0.25), 'atempo=0.5,atempo=0.5')
assert.equal(atempo(0.1), 'atempo=0.5,atempo=0.5,atempo=0.5,atempo=0.8')

// @ mentions
const a = img('a.png'), b = img('b.png')
assert.equal(resolveMentions('from @img1 to @img2', model('kling-4-keyframes'), { first_frame_url: [a], last_frame_url: [b] }), 'from @first_frame to @last_frame')
assert.equal(resolveMentions('@img2 wears @img1', model('kling-4-reference'), { image_urls: [a, b] }), '@image_2 wears @image_1')
assert.equal(resolveMentions('put @img2 on @img1', model('nano-banana-pro'), { image_input: [a, b] }), 'put image 2 on image 1')
assert.equal(resolveMentions('fade @img1 into @img2', model('minimax-h3'), { first_frame_url: [a], last_frame_url: [b] }), 'fade the start frame into the end frame')
assert.equal(resolveMentions('@img9 stays', model('nano-banana-pro'), { image_input: [a] }), '@img9 stays')

// Frames or references (Seedance 2.x, Wan 3.0, Gemini Omni Flash): one image is the start frame, two become references,
// filling one mode by hand empties the other, and files only go into slots that take their kind.
const sd = slotsOf(model('seedance-2'))
assert.deepEqual(Object.entries(fill({}, sd, [a])).filter(([, v]) => v.length).map(([k]) => k), ['first_frame_url'])
const two2 = fill({}, sd, [a, b])
assert.deepEqual([two2.first_frame_url, two2.last_frame_url, two2.reference_image_urls], [undefined, undefined, [a, b]])
assert.deepEqual(fill(fill({}, sd, [a]), sd, [b]).reference_image_urls, [a, b])
const ended = fill(two2, sd, [b], 'last_frame_url')
assert.deepEqual([ended.reference_image_urls, ended.last_frame_url], [undefined, [b]])
assert.deepEqual(fill({}, slotsOf(model('kling-4-keyframes')), [a, b]).first_frame_url, [a]) // keyframes aren't references
const voice: Attachment = { kind: 'uploads', file: 'v.mp3', name: 'v.mp3', mime: 'audio/mpeg' }
const av = fill({}, slotsOf(model('kling-avatar')), [voice, a])
assert.deepEqual([av.image_url, av.audio_url], [[a], [voice]])
const mo = fill({}, slotsOf(model('kling-motion')), [{ kind: 'uploads', file: 'm.mp4', name: 'm.mp4', mime: 'video/mp4' }, a])
assert.deepEqual([mo.input_urls?.[0].file, mo.video_urls?.[0].file], ['a.png', 'm.mp4'])
assert.equal(slotLabel(slotsOf(model('kling-motion')).find((f) => f.accept === 'video')!, 'video'), 'Motion video')

// Reference videos: a video makes it references (the start frame moves over), and kie's "with video input" rate applies,
// over the clip's seconds too on Seedance 2.x.
const refClip: Attachment = { kind: 'uploads', file: 'c.mp4', name: 'c.mp4', mime: 'video/mp4' }
const sv = fill(fill({}, sd, [a]), sd, [refClip])
assert.deepEqual([sv.first_frame_url, sv.reference_image_urls, sv.reference_video_urls], [undefined, [a], [refClip]])
assert.equal(slotLabel(sd.find((f) => f.name === 'reference_video_urls')!, 'video'), 'Reference videos')
const sdIn = (refs: Refs) => buildInput(model('seedance-2'), { resolution: '720p', duration: '5' }, refs).input
assert.equal(credits('seedance-2', sdIn({ reference_image_urls: [a] })).hi, 41 * 5)
assert.equal(estimate('seedance-2', sdIn(sv), 0, 4)!.hi, 25 * 9)
const ko = buildInput(model('kling-3-omni-video'), { resolution: '1080p', duration: '5' }, { image_urls: [a], video_urls: [refClip] })
assert.deepEqual([ko.missing, estimate('kling-3-omni-video', ko.input, 0, 4)!.hi], [undefined, 30.2 * 5])

// Settings kie turns down together are changed, with a note.
const hai = buildInput(model('hailuo-2-3'), { duration: '10', resolution: '1080P' }, { image_url: [a] })
assert.deepEqual([hai.input.resolution, hai.notes.length], ['768P', 1])
const veo = buildInput(model('veo-3-1'), { duration: '4' }, { image_urls: [a, b, a] })
assert.equal(veo.input.duration, '8')
const grok = buildInput(model('grok-imagine'), { mode: 'spicy', resolution: '1080p' }, { image_urls: [a, b] })
assert.deepEqual([grok.input.mode, grok.input.resolution], ['normal', '720p'])
assert.deepEqual(buildInput(model('grok-imagine'), { mode: 'spicy' }, {}).notes, [])

console.log(`\nAll checks passed. ${generators('image').length + generators('video').length + generators('audio').length} models, ${unpriced} without a price.`)

// Long recordings are transcribed in parts under kie's 60 minutes, split in pauses.
assert.deepEqual(transcriptParts(600, []), [0, 600])
assert.deepEqual(transcriptParts(1300, []), [0, 1300]) // a few minutes over one part: kept whole
assert.deepEqual(transcriptParts(4200, [[1190, 1192], [1290, 1300], [2405, 2407]]), [0, 1191, 2406, 3606, 4200])
assert.deepEqual(transcriptParts(4200, [[1500, 1501]]), [0, 1200, 2400, 3600, 4200]) // no pause near a mark: split on the mark
for (const len of [3601, 7200, 36000]) {
  const c = transcriptParts(len, [])
  for (let i = 1; i < c.length; i++) assert.ok(c[i] - c[i - 1] <= 22 * 60 + 1e-9, `part over 22 min in ${len} s`)
}
console.log('Transcript parts ok.')

// Sticky notes move with the clip they're on: when clips are swapped, cut or deleted.
{
  const v = (id: string, start: number) => ({ id, track: MAIN, start, label: id, media: 'image' as const, ref: { kind: 'media' as const, file: 'x.png' }, duration: 4 }) as unknown as Item
  const p = layout({ id: 'n', version: 2, fps: 30, title: '', aspect: '16:9', imports: [], exports: [], createdAt: 0, tracks: [], items: [v('A', 0), v('B', 4)],
    notes: [{ id: '1', start: 1, text: 'a', link: 'A' }, { id: '2', start: 7, text: 'b', link: 'B' }, { id: '3', start: 9, text: 'after' }] })
  const at = (x: typeof p) => x.notes!.map((n) => n.start).join()
  assert.equal(at(layout({ ...p, items: [p.items[1], p.items[0]] })), '5,3,9')
  const cut = structuredClone(p)
  splitClip(cut, 'B', 6, () => 'B2')
  assert.equal(cut.notes![1].link, 'B2')
  const gone = structuredClone(p)
  removeItems(gone, ['A'])
  assert.equal(at(layout(gone)), '0,3,5')
  // A note whose clip was deleted still follows: the clip after it, or at the end of the video the one before.
  const long = layout({ ...p, items: [...p.items, v('C', 8)] })
  const without = (x: typeof p, ...ids: string[]) => (removeItems((x = structuredClone(x)), ids), layout(x))
  const trimmed = (x: typeof p) => layout({ ...x, items: x.items.map((it) => (it.id === 'A' ? { ...it, duration: 1 } as Item : it)) })
  assert.equal(at(without(long, 'B')), '1,4,5')
  assert.equal(at(trimmed(without(long, 'B'))), '1,1,5')
  assert.equal(at(without(long, 'A', 'B')), '0,0,1')
  assert.deepEqual([at(without(p, 'B')), without(p, 'B').notes![1].link], ['1,4,5', 'A'])
}

// A file's date from a camera's name for it; numbers that aren't a date are left alone.
assert.equal(nameDate('DJI_20261212133310_0009_D.MP4'), +new Date(2026, 11, 12, 13, 33, 10))
assert.equal(nameDate('IMG_20261212_133310.jpg'), +new Date(2026, 11, 12, 13, 33, 10))
for (const n of ['clip.mp4', 'a-20269912133310.mp4', '120261212133310.mp4']) assert.equal(nameDate(n), undefined, n)

// Long edits render their video track in batches, split only at plain cuts.
{
  const clip = (start: number, fade = false) => ({ start, length: 1, ...(fade && { transition: { type: 'fade' as const, seconds: 0.5 } }) })
  const plain = Array.from({ length: 45 }, (_, i) => clip(i))
  assert.deepEqual(batchesOf(plain, 20).map((g) => g.length), [20, 20, 5])
  assert.deepEqual(batchesOf(plain.slice(0, 20), 20).map((g) => g.length), [20])
  // clip 20 crossfades into 19 (it starts before 19 ends): it stays in the first batch, and so does a chain after it.
  const faded = plain.map((c, i) => (i === 20 ? clip(19.5, true) : i === 21 ? clip(20, true) : c))
  assert.deepEqual(batchesOf(faded, 20).map((g) => g.length), [22, 20, 3])
  // For export, clips are put on whole frames without drifting: however many, each starts within half a frame of its own
  // time and ends where the next one starts.
  const fps = 24
  const cut = onFrames(Array.from({ length: 213 }, (_, i) => ({ start: +(i * 2.537).toFixed(3), length: 2.5370001 })), fps)
  cut.forEach((c, i) => {
    assert.ok(Math.abs(c.start - i * 2.537) <= 0.5 / fps + 0.001, `clip ${i} starts at ${c.start}`)
    if (cut[i + 1]) assert.equal(Math.round((c.start + c.length) * fps), Math.round(cut[i + 1].start * fps))
  })
  // A label over the join of two batches is drawn in both.
  const label = [{ start: 9, length: 2 }]
  assert.deepEqual([within(label, 0, 10), within(label, 10, 20), within(label, 11, 20)].map((x) => x.length), [1, 1, 0])
  console.log('Batches ok.')
}

// YouTube extras: captions as .srt within the exported part, markers as chapter lines.
{
  const p = upgradeForCheck()
  assert.equal(toSrt(p), '1\n00:00:01,500 --> 00:00:03,000\nHello there\n\n2\n01:01:05,000 --> 01:01:06,250\nLater\n')
  assert.equal(toSrt(p, [2, 10]), '1\n00:00:00,000 --> 00:00:01,000\nHello there\n')
  assert.equal(chapters(p).text, '0:00 Intro\n1:05 Chapter 2\n1:01:00 Chapter 3')
  assert.equal(chapters(p).problem, undefined)
  assert.match(chapters(p, [0, 100]).problem!, /at least 3/)
  assert.match(chapters({ ...p, markers: [5, 65] }).problem!, /10 seconds/)
  console.log('YouTube extras ok.')
}
function upgradeForCheck() {
  return {
    id: 'x', version: 2, title: 't', aspect: '16:9', fps: 30, imports: [], exports: [], createdAt: 0, markers: [65, 3660],
    tracks: [{ id: 'main', kind: 'video', name: 'Video' }, { id: 'c', kind: 'text', name: 'Captions' }, { id: 'h', kind: 'text', name: 'Hidden', hidden: true }],
    items: [
      { id: '1', track: 'c', start: 1.5, duration: 1.5, text: 'Hello there', style: 'caption' },
      { id: '2', track: 'c', start: 3665, duration: 1.25, text: 'Later', style: 'caption' },
      { id: '3', track: 'c', start: 5, duration: 1, text: 'A title', style: 'title' },
      { id: '4', track: 'h', start: 6, duration: 1, text: 'Hidden caption', style: 'caption' },
      { id: '5', track: 'main', start: 0, length: 3700, media: 'video', ref: { kind: 'media', file: 'a.mp4' }, in: 0, out: 3700, speed: 1 },
    ],
  } as any
}

// Grading: no table for an ungraded clip; a neutral grade changes nothing; each control moves colour the right way.
{
  assert.equal(graded({}), false)
  assert.equal(graded({ contrast: 1, sat: 1 }), false)
  const close = (a: number[], b: number[]) => a.every((v, i) => Math.abs(v - b[i]) < 1e-6)
  assert.ok(close(gradePixel({ contrast: 1, sat: 1 }, 0.2, 0.5, 0.8), [0.2, 0.5, 0.8]))
  const [r, , b] = gradePixel({ warm: 1 }, 0.5, 0.5, 0.5)
  assert.ok(r > 0.5 && b < 0.5, 'warmth')
  assert.ok(gradePixel({ bright: 0.1 }, 0.4, 0.4, 0.4)[0] > 0.4, 'brightness')
  const grey = gradePixel({ sat: 0 }, 0.9, 0.2, 0.1)
  assert.ok(Math.abs(grey[0] - grey[1]) < 1e-6 && Math.abs(grey[1] - grey[2]) < 1e-6, 'no saturation is grey')
  assert.equal(lutOf({ bright: 0.1 }).length, 33 ** 3 * 3)
  assert.equal(cubeText({ bright: 0.1 }).split('\n').length, 33 ** 3 + 2)
  // Neutral controls are no grade; different grades get different table names.
  assert.equal(lookOf({ exposure: 0, tint: 0, lift: [0, 0, 0], curve: [[0, 0], [1, 1]] }), undefined)
  assert.notEqual(gradeKey({ exposure: 0.5 }), gradeKey({ exposure: 0.51 }))
  assert.equal(gradeKey({ exposure: 0.5 }), gradeKey({ exposure: 0.5, tint: 0 }))
  assert.ok(gradePixel({ exposure: 1 }, 0.3, 0.3, 0.3)[0] > 0.4, 'exposure brightens')
  // Shadows lift dark tones and leave black and white alone; highlights work on bright tones.
  assert.ok(gradePixel({ shadows: 1 }, 0.25, 0.25, 0.25)[0] > 0.3)
  assert.deepEqual(gradePixel({ shadows: 1, highlights: -1 }, 0, 0, 0), [0, 0, 0])
  assert.ok(gradePixel({ highlights: -1 }, 0.75, 0.75, 0.75)[0] < 0.7)
  // A wheel pushed to the top (red) adds red and takes from the others, summing to zero; its slider adds to all.
  const push = wheelRgb([0, -1, 0])
  assert.ok(push[0] > 0 && push[1] < 0 && push[2] < 0 && Math.abs(push[0] + push[1] + push[2]) < 1e-9)
  assert.deepEqual(wheelRgb([0, 0, 0.5]), [0.5, 0.5, 0.5])
  const [lr, , lb] = gradePixel({ lift: [0, -1, 0] }, 0.1, 0.1, 0.1)
  assert.ok(lr > lb, 'red lift tints shadows red')
  // The curve passes through its points without overshooting, and a lifted midpoint brightens mid grey.
  const c = curveFn([[0, 0], [0.5, 0.7], [1, 1]])
  assert.ok(Math.abs(c(0.5) - 0.7) < 1e-9 && c(0) === 0 && c(1) === 1)
  for (let x = 0; x <= 1; x += 0.01) assert.ok(c(x) >= -1e-9 && c(x) <= 1 + 1e-9)
  assert.ok(gradePixel({ curve: [[0, 0], [0.5, 0.7], [1, 1]] }, 0.5, 0.5, 0.5)[0] > 0.65)
  // Vibrance boosts a dull colour more than a strong one.
  const sat = (p: number[]) => Math.max(...p) - Math.min(...p)
  assert.ok(sat(gradePixel({ vibrance: 1 }, 0.5, 0.45, 0.4)) / 0.1 > sat(gradePixel({ vibrance: 1 }, 0.9, 0.2, 0.1)) / 0.8)
  // A creative look: a .cube written red-fastest whose output is (g, b, r) must read back as that, not mirrored.
  const n = 5
  const rows = [`TITLE "shift"`, `LUT_3D_SIZE ${n}`]
  for (let b = 0; b < n; b++) for (let g = 0; g < n; g++) for (let r = 0; r < n; r++) rows.push(`${g / (n - 1)} ${b / (n - 1)} ${r / (n - 1)}`)
  const shift = parseCube(rows.join('\n'))
  const near = (a: number[], b: number[]) => a.every((v, i) => Math.abs(v - b[i]) < 1e-6)
  assert.ok(near(sampleCube(shift, 0.9, 0.3, 0.1), [0.3, 0.1, 0.9]), 'cube entry order')
  assert.ok(near(gradePixel({ lut: 'shift.cube' }, 0.9, 0.3, 0.1, undefined, shift), [0.3, 0.1, 0.9]))
  assert.ok(near(gradePixel({ lut: 'shift.cube', lutMix: 0.5 }, 0.9, 0.3, 0.1, undefined, shift), [0.6, 0.2, 0.5]), 'strength mixes')
  assert.ok(near(gradePixel({ lut: 'shift.cube' }, 0.9, 0.3, 0.1), [0.9, 0.3, 0.1]), 'no table, no look')
  // An input range other than 0-1 is honoured.
  const wide = parseCube(['LUT_3D_SIZE 2', 'DOMAIN_MAX 2 2 2', '0 0 0', '1 0 0', '0 1 0', '1 1 0', '0 0 1', '1 0 1', '0 1 1', '1 1 1'].join('\n'))
  assert.ok(near(sampleCube(wide, 1, 1, 1), [0.5, 0.5, 0.5]))
  assert.throws(() => parseCube('LUT_1D_SIZE 2\n0 0 0\n1 1 1'), /1D/)
  assert.throws(() => parseCube('LUT_3D_SIZE 2\n0 0 0'), /isn’t a 3D LUT/)
  // A look without strength, or at none, is no look; the look's name drops the saved file's code.
  assert.equal(lookOf({ lutMix: 0.5 }), undefined)
  // A conversion runs before the grade (shift rotates red, green and blue): saturation 0 after it is grey, and a push to
  // one channel lands on the converted colour.
  const plain = gradePixel({ conv: 'c.cube' }, 0.9, 0.3, 0.1, undefined, undefined, shift)
  assert.ok(near(plain, gradePixel({ lut: 'shift.cube' }, 0.9, 0.3, 0.1, undefined, shift)))
  assert.ok(near(gradePixel({ conv: 'c.cube', warm: 0.5 }, 0.9, 0.3, 0.1, undefined, undefined, shift), gradePixel({ warm: 0.5 }, ...plain)), 'conversion first')
  assert.deepEqual(lookOf({ conv: 'c.cube' }), { conv: 'c.cube' })
  assert.notEqual(gradeKey({ conv: 'a.cube' }), gradeKey({ lut: 'a.cube' }))
  assert.ok(isConversion('DJI OSMO Pocket 4P D-Log to Rec.709 V2.0 size33-d029a958.cube') && !isConversion('Teal Orange-0123abcd.cube'))
  // Claude's grade: hue 0 is the wheel's red, values are kept in range, neutral ones left out, and it survives a round trip.
  const none = { hue: 0, strength: 0, brightness: 0 }
  const flat = { exposure: 0, contrast: 1, highlights: 0, shadows: 0, brightness: 0, temperature: 0, tint: 0, saturation: 1, vibrance: 0, shadow_wheel: none, midtone_wheel: none, highlight_wheel: none, curve: [{ in: 0, out: 0 }, { in: 1, out: 1 }] }
  assert.deepEqual(fromClaude(flat), {})
  const red = wheelRgb(fromClaude({ ...flat, shadow_wheel: { hue: 0, strength: 1, brightness: 0 } }).lift)
  const blue = wheelRgb(fromClaude({ ...flat, gain: 0, highlight_wheel: { hue: 240, strength: 1, brightness: 0 } } as typeof flat).gain)
  assert.ok(red[0] > 0.5 && red[1] < 0 && red[2] < 0 && blue[2] > 0.5 && blue[0] < 0, 'hues match the wheel')
  assert.equal(fromClaude({ ...flat, exposure: 9 }).exposure, 2)
  const back = fromClaude({ ...flat, temperature: 0.3, midtone_wheel: { hue: 30, strength: 0.4, brightness: 0.1 }, curve: [{ in: 0.5, out: 0.6 }] })
  assert.deepEqual(back.curve, [[0, 0], [0.5, 0.6], [1, 1]])
  const again = fromClaude(toClaude(back))
  assert.ok(Math.abs(again.gamma![0] - back.gamma![0]) < 0.01 && again.warm === 0.3)
  assert.match(levels(new Uint8Array([0, 0, 255, 255])), /mean red 255, green 0, blue 0/)
  // Matching: a scene shot darker and bluer is brought back toward the original, and its greys to the same colour.
  const scene = Uint8Array.from({ length: 3000 }, (_, i) => 60 + ((Math.floor(i / 3) * 7) % 120))
  const through = (l: Parameters<typeof gradePixel>[0], px: Uint8Array) =>
    Uint8Array.from(Array.from({ length: px.length / 3 }, (_, i) => gradePixel(l, px[i * 3] / 255, px[i * 3 + 1] / 255, px[i * 3 + 2] / 255).map((v) => Math.round(v * 255))).flat())
  const cold = through({ exposure: -0.5, warm: -0.3, tint: 0.1 }, scene)
  const fix = matchTone(toneOf(scene), toneOf(cold))
  assert.ok(Math.abs(fix.warm - 0.3) < 0.05 && Math.abs(fix.tint + 0.1) < 0.05, `white balance ${fix.warm} ${fix.tint}`)
  assert.ok(fix.exposure > 0.3 && fix.exposure < 0.45 && !fix.far, `exposure ${fix.exposure}`)
  const fixed = toneOf(through(matchedLook({}, toneOf(scene), toneOf(cold)).look, cold)).grey!
  assert.ok(Math.abs(fixed[0] - fixed[2]) < 0.01, 'greys are grey again')
  const same = matchTone(toneOf(scene), toneOf(scene))
  assert.deepEqual([same.exposure, same.warm, same.tint], [0, 0, 0])
  // Night isn't lifted to match day, bright shots aren't pushed into clipping, and the grade itself comes along.
  assert.deepEqual([matchTone({ mid: 0.6, high: 0.8, top: 0.9 }, { mid: 0.1, high: 0.2, top: 0.9 })].map((m) => [m.far, m.exposure]), [[true, 0]])
  assert.ok(matchTone({ mid: 0.6, high: 0.8, top: 0.97 }, { mid: 0.45, high: 0.6, top: 0.96 }).exposure < 0.04)
  assert.equal(matchTone({ mid: 0.6, high: 0.8, top: 0.9 }, { mid: 0.4, high: 0.82, top: 0.9 }).exposure, 0, 'dark coats, same light')
  assert.deepEqual(matchedLook({ conv: 'c.cube', sat: 1.2, exposure: 0.2 }, toneOf(scene), toneOf(scene)).look, { sat: 1.2, exposure: 0.2 })
  assert.equal(lookOf({ lut: 'x.cube', lutMix: 0 }), undefined)
  assert.notEqual(gradeKey({ lut: 'a-0123abcd.cube' }), gradeKey({ lut: 'b-0123abcd.cube' }))
  assert.equal(lutLabel('Kodak 2383-0123abcd.cube'), 'Kodak 2383')
  // Scopes: a picture black on the left half and white on the right shows up as such in the waveform, the
  // histogram and the clipping shares.
  const px = new Uint8ClampedArray(4 * 4 * 2)
  for (let i = 0; i < 8; i++) px.set(i % 4 < 2 ? [0, 0, 0, 255] : [255, 255, 255, 255], i * 4)
  const m = measure(px, 4)
  assert.equal(m.wave[0 * 256 + 0], 2)
  assert.equal(m.wave[3 * 256 + 255], 2)
  assert.equal(m.hist[1][255], 4)
  assert.deepEqual([m.black, m.white], [0.5, 0.5])
  console.log('Grade ok.')
}

// An AI edit keeps its clip's own size and frame rate.
{
  const of = (size: string, fps: string) => Object.values(settingsOf(`Stream #0:0: Video: hevc (Main 10) (hvc1 / 0x31637668), yuv420p10le, ${size} [SAR 1:1 DAR 16:9], 90000 kb/s, ${fps} fps, ${fps} tbr`))
  assert.deepEqual(of('3840x2160', '23.98'), ['2160p', 24])
  assert.deepEqual(of('1080x1920', '29.97'), ['1080p', 30])
  assert.deepEqual(of('2560x1440', '50'), ['2160p', 25])
  assert.deepEqual(of('1280x720', '59.94'), ['720p', 60])
  assert.deepEqual(of('1920x1080', '120'), ['1080p', 60])
  assert.deepEqual(settingsOf('Stream #0:0: Audio: aac'), {})
}

// The queue: one job at a time, in order, and a failed one doesn't stop the rest.
void (async () => {
  const run = oneAtATime()
  let now = 0
  let most = 0
  const order: number[] = []
  const job = (n: number) => run(async () => {
    most = Math.max(most, ++now)
    await new Promise((r) => setTimeout(r, 5 - n))
    now--
    order.push(n)
    if (n === 2) throw new Error('no')
    return n
  })
  assert.deepEqual((await Promise.allSettled([1, 2, 3, 4].map(job))).map((r) => r.status), ['fulfilled', 'rejected', 'fulfilled', 'fulfilled'])
  assert.deepEqual([most, order], [1, [1, 2, 3, 4]])
  console.log('Queue ok.')
})()
