import { useEffect, useRef, useState } from 'react'
import { Sparkles, X } from 'lucide-react'
import { curveFn, gradePixel, isConversion, LOOK_KEYS, lookOf, lutLabel, matchedLook } from '../../shared/grade'
import type { Attachment, EditProject, ImageItem, Item, Look, Style, VideoItem, Wheel } from '../../shared/types'
import { cubeOf } from './GradeCanvas'
import { api, errMsg, mediaUrl, toAttachments } from './lib'

const clamp = (v: number) => Math.min(1, Math.max(0, v))

// A colour wheel (shadows, midtones or highlights): drag the dot toward a colour to push that part of the picture to
// it, further out is stronger; double-click puts it back in the middle. The slider under it brightens or darkens that
// part. The wheel is a conic gradient with red at the top, which is how shared/grade reads the dot's position.
export function ColourWheel({ label, value, onChange }: { label: string; value?: Wheel; onChange: (w: Wheel) => void }) {
  const [x, y, l] = value ?? [0, 0, 0]
  const set = (e: React.PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect()
    let [nx, ny] = [((e.clientX - r.left) / r.width) * 2 - 1, ((e.clientY - r.top) / r.height) * 2 - 1]
    const d = Math.hypot(nx, ny)
    if (d > 1) [nx, ny] = [nx / d, ny / d]
    onChange([+nx.toFixed(3), +ny.toFixed(3), l])
  }
  return (
    <div className="flex min-w-0 flex-1 flex-col items-center gap-1">
      <div role="slider" aria-label={`${label} colour`} aria-valuetext={x || y ? `pushed ${Math.round(Math.min(1, Math.hypot(x, y)) * 100)}%` : 'neutral'} tabIndex={0}
        title="Drag toward a colour; double-click to reset"
        onPointerDown={(e) => (e.currentTarget.setPointerCapture(e.pointerId), set(e))} onPointerMove={(e) => e.buttons && set(e)} onDoubleClick={() => onChange([0, 0, l])}
        className="relative aspect-square w-full max-w-[84px] cursor-crosshair touch-none rounded-full border border-line"
        style={{ background: 'radial-gradient(circle closest-side, rgb(120 120 120), rgb(120 120 120 / 0)), conic-gradient(red, yellow, lime, cyan, blue, magenta, red)' }}>
        <span className="pointer-events-none absolute size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow" style={{ left: `${(x + 1) * 50}%`, top: `${(y + 1) * 50}%` }} />
      </div>
      <span className="text-xs text-muted">{label}</span>
      <input aria-label={`${label} brightness`} type="range" min={-1} max={1} step={0.01} value={l} onChange={(e) => onChange([x, y, +e.target.value])} onDoubleClick={() => onChange([x, y, 0])} className="w-full" />
    </div>
  )
}

// A tone curve: click to add a point, drag points, double-click a point to remove it. The two end points only move up
// and down. Brightness in along the bottom, out up the side.
export function CurveBox({ value, onChange }: { value?: [number, number][]; onChange: (c: [number, number][]) => void }) {
  const pts = value ?? [[0, 0], [1, 1]]
  const svg = useRef<SVGSVGElement>(null)
  const held = useRef<number | null>(null)
  const at = (e: React.PointerEvent) => {
    const r = svg.current!.getBoundingClientRect()
    return [clamp((e.clientX - r.left) / r.width), clamp(1 - (e.clientY - r.top) / r.height)]
  }
  const move = (i: number, [x, y]: number[], list = pts) => {
    const next = list.map((p) => [...p] as [number, number])
    const lo = i === 0 ? 0 : next[i - 1][0] + 0.02
    const hi = i === next.length - 1 ? 1 : next[i + 1][0] - 0.02
    next[i] = [i === 0 ? 0 : i === next.length - 1 ? 1 : +Math.min(hi, Math.max(lo, x)).toFixed(3), +y.toFixed(3)]
    onChange(next)
  }
  const down = (e: React.PointerEvent<SVGSVGElement>) => {
    svg.current!.setPointerCapture(e.pointerId)
    const [x, y] = at(e)
    // Grab the nearest point if one is close, otherwise add one.
    const near = pts.findIndex(([px, py]) => Math.hypot(px - x, py - y) < 0.06)
    if (near >= 0) return void (held.current = near)
    const i = pts.findIndex(([px]) => px > x)
    if (i <= 0) return
    const list = [...pts.slice(0, i), [x, y] as [number, number], ...pts.slice(i)]
    held.current = i
    move(i, [x, y], list)
  }
  const f = curveFn(pts)
  const path = Array.from({ length: 65 }, (_, k) => `${k ? 'L' : 'M'}${(k / 64) * 100} ${100 - clamp(f(k / 64)) * 100}`).join(' ')
  return (
    <svg ref={svg} viewBox="0 0 100 100" role="img" aria-label="Tone curve: click to add a point, drag to bend, double-click a point to remove it"
      onPointerDown={down} onPointerMove={(e) => held.current !== null && e.buttons && move(held.current, at(e))} onPointerUp={() => (held.current = null)}
      onDoubleClick={(e) => {
        const [x, y] = at(e as unknown as React.PointerEvent)
        const i = pts.findIndex(([px, py]) => Math.hypot(px - x, py - y) < 0.06)
        if (i > 0 && i < pts.length - 1) onChange(pts.filter((_, k) => k !== i))
      }}
      className="aspect-square w-full max-w-[240px] cursor-crosshair touch-none rounded-lg border border-line bg-raised">
      {[25, 50, 75].map((v) => <g key={v} stroke="currentColor" className="text-line" strokeWidth={0.4}><line x1={v} y1={0} x2={v} y2={100} /><line x1={0} y1={v} x2={100} y2={v} /></g>)}
      <line x1={0} y1={100} x2={100} y2={0} stroke="currentColor" className="text-line" strokeWidth={0.4} strokeDasharray="2 2" />
      <path d={path} fill="none" stroke="currentColor" className="text-fg" strokeWidth={1.2} />
      {pts.map(([x, y], i) => <circle key={i} cx={x * 100} cy={100 - y * 100} r={2.6} className="fill-bg stroke-fg" strokeWidth={1} />)}
    </svg>
  )
}

// A creative look (.cube LUT) for a clip: the looks added before, or a new .cube file, which Locco keeps a copy of.
export function LookPicker({ value, conversion = false, onChange }: { value?: string; conversion?: boolean; onChange: (file?: string) => void }) {
  const [looks, setLooks] = useState<string[]>([])
  const [error, setError] = useState('')
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => void api.listLooks().then(setLooks), [])
  const add = async (f?: File) => {
    if (!f) return
    setError('')
    try {
      const file = await api.addLook(f.name, await f.text())
      setLooks(await api.listLooks())
      onChange(file)
    } catch (e) {
      setError(errMsg(e))
    }
  }
  // Conversions are kept out of the looks (on top of a grade they'd ruin it); as a conversion any file can be picked.
  const fits = conversion ? [...looks.filter(isConversion), ...looks.filter((f) => !isConversion(f))] : looks.filter((f) => !isConversion(f))
  const shown = value && !fits.includes(value) ? [...fits, value] : fits
  return (
    <div className="flex flex-col gap-1">
      <select aria-label={conversion ? 'Conversion' : 'Look'} value={value ?? ''} className="h-8 rounded-lg border border-line bg-bg px-1.5 text-[13px]"
        onChange={(e) => (e.target.value === '+' ? input.current?.click() : onChange(e.target.value || undefined))}>
        <option value="">None</option>
        {shown.map((f) => <option key={f} value={f}>{lutLabel(f)}{looks.includes(f) ? '' : ' (missing)'}</option>)}
        <option value="+">Add a .cube file…</option>
      </select>
      <input ref={input} type="file" accept=".cube" hidden onChange={(e) => (void add(e.target.files?.[0]), (e.target.value = ''))} />
      {error && <p className="text-xs text-red-400">{error}</p>}
    </div>
  )
}

// The clip's first step: log footage into normal colour, before the grade. Set by itself when a Pocket 4 clip is added
// (the camera writes the mode in the file); offered here for clips added before that, or when another one is on.
type Picture = VideoItem | ImageItem
type Change = (fn: (it: Item) => void, key?: string) => void
const convert = (x: Item, file?: string) => {
  if (file) x.conv = file
  else delete x.conv
  // A conversion that was put on as a look would now be applied twice.
  if (file && x.lut && isConversion(x.lut)) delete x.lut, delete x.lutMix
}
const range = (it: Picture) => ({ ref: it.ref, media: it.media, ...(it.media === 'video' && { from: it.in, to: it.out }) })
export function Conversion({ it, change }: { it: Picture; change: Change }) {
  const [found, setFound] = useState<{ mode: string; file: string }>()
  useEffect(() => {
    if (it.media === 'video') void api.conversionFor(it.ref).then(setFound)
  }, [it.media, it.ref.file])
  const other = found && !(it.conv ?? '').includes(`${found.mode} to `)
  return (
    <div className="flex flex-col gap-1.5">
      <span className="w-full text-xs text-muted">Conversion: log footage into normal colour, before the grade</span>
      <LookPicker conversion value={it.conv} onChange={(f) => change((x) => convert(x, f))} />
      {other && (
        <button type="button" className="self-start text-left text-xs text-fg underline underline-offset-2" onClick={() => change((x) => convert(x, found.file))}>
          This clip was recorded in {found.mode}. Use its conversion
        </button>
      )}
    </div>
  )
}

// Grade with Claude: what you want in words, a picture to match, or both. It sets the controls below; asking again
// changes the grade that's there. One undo takes it back.
const PICTURES = 'image/png,image/jpeg,image/webp'
export function ClaudeGrade({ it, change }: { it: Picture; change: Change }) {
  const [words, setWords] = useState('')
  const [reference, setReference] = useState<Attachment>()
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')
  const [error, setError] = useState('')
  const input = useRef<HTMLInputElement>(null)
  const run = async () => {
    if (busy) return
    setBusy(true)
    setError('')
    setNote('')
    try {
      // Log footage is converted first, or Claude would be grading a grey picture.
      const base = structuredClone(it) as Item
      if (!base.conv) {
        const found = it.media === 'video' ? await api.conversionFor(it.ref) : undefined
        convert(base, found?.file ?? (base.lut && isConversion(base.lut) ? base.lut : undefined))
      }
      const { look, note } = await api.gradeWithClaude({ ...range(it), look: base, words, reference })
      change((x) => {
        if (!x) return // deleted while Claude was looking
        convert(x, base.conv)
        for (const k of LOOK_KEYS) if (k !== 'lut' && k !== 'lutMix') delete x[k]
        Object.assign(x, look)
      })
      setNote(note)
      setWords('')
    } catch (e) {
      setError(errMsg(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="flex flex-col gap-1.5">
      <span className="w-full text-xs text-muted">Grade with Claude</span>
      <textarea aria-label="What the grade should look like" rows={2} value={words} disabled={busy} onChange={(e) => setWords(e.target.value)}
        onKeyDown={(e) => (e.stopPropagation(), e.key === 'Enter' && !e.shiftKey && (e.preventDefault(), void run()))}
        placeholder={note ? 'Change something: less orange, darker shadows…' : 'Cosy Christmas evening, warm lights, natural skin…'}
        className="resize-none rounded-lg border border-line bg-bg px-2 py-1.5 text-[13px] placeholder:text-faint" />
      <div className="flex items-center gap-1.5">
        <button type="button" disabled={busy} onClick={() => void run()} title="Sends a few small frames of this clip to Anthropic, on your Claude key"
          className="inline-flex h-7 items-center gap-1.5 rounded-full bg-fg px-3 text-xs font-medium text-bg disabled:opacity-50"><Sparkles size={12} /> {busy ? 'Looking at the clip…' : 'Grade'}</button>
        {reference ? (
          <button type="button" disabled={busy} title="Remove the reference picture" onClick={() => setReference(undefined)} className="inline-flex h-7 items-center gap-1 rounded-full bg-raised pr-2 pl-1 text-xs text-muted hover:text-fg">
            <img src={mediaUrl(reference)} alt="Reference" className="h-5 w-8 rounded-full object-cover" /> <X size={11} /></button>
        ) : (
          <button type="button" disabled={busy} title="A picture whose colours you like" onClick={() => input.current?.click()} className="h-7 rounded-full bg-raised px-3 text-xs text-muted hover:text-fg">Match a picture…</button>
        )}
        <input ref={input} type="file" accept={PICTURES} hidden onChange={(e) => {
          const files = [...(e.target.files ?? [])]
          e.target.value = ''
          void toAttachments(files, PICTURES).then((a) => setReference(a[0]), (err) => setError(errMsg(err)))
        }} />
      </div>
      {note && <p className="text-xs text-muted">{note}</p>}
      {error && <p className="text-xs text-red-400">{error}</p>}
    </div>
  )
}

// Gives other clips this one's grade, each with its own correction in exposure and white balance so they look shot in the
// same light. Measured on the Mac from a few frames; one undo takes it all back.
export function MatchClips({ it, others, picked, changeAll }: { it: Picture; others: Picture[]; picked: boolean; changeAll: (fn: (p: EditProject) => void) => void }) {
  const [done, setDone] = useState<number>()
  const [note, setNote] = useState('')
  const [error, setError] = useState('')
  const run = async () => {
    setError('')
    setNote('')
    if (!it.conv && it.lut && isConversion(it.lut)) return setError('This clip’s conversion is still under Look. Pick it under Conversion at the top first.')
    setDone(0)
    try {
      const to = await api.measureClip({ ...range(it), conv: it.conv })
      const matched = new Map<string, { look: Look; conv?: string; far: boolean }>()
      for (const [i, c] of others.entries()) {
        const conv = c.conv ?? (c.media === 'video' ? (await api.conversionFor(c.ref))?.file : undefined) ?? (c.lut && isConversion(c.lut) ? c.lut : undefined)
        matched.set(c.id, { conv, ...matchedLook(it, to, await api.measureClip({ ...range(c), conv })) })
        setDone(i + 1)
      }
      changeAll((p) => p.items.forEach((x) => {
        const m = matched.get(x.id)
        if (!m) return
        for (const k of LOOK_KEYS) delete x[k]
        convert(x, m.conv)
        Object.assign(x, structuredClone(m.look))
      }))
      const far = others.filter((c) => matched.get(c.id)?.far).map((c) => c.label)
      setNote(`Matched ${others.length} ${others.length === 1 ? 'clip' : 'clips'}.${far.length ? ` Very different light, so brightness was left alone: ${far.slice(0, 3).join(', ')}${far.length > 3 ? ` and ${far.length - 3} more` : ''}.` : ''}`)
    } catch (e) {
      setError(errMsg(e))
    } finally {
      setDone(undefined)
    }
  }
  return (
    <div className="flex flex-col gap-1.5">
      <button type="button" disabled={done !== undefined || !others.length} onClick={() => void run()}
        title={others.length ? 'Gives them this grade, each corrected in brightness and white balance to sit with this clip. ⇧-click or ⌘-click clips on the timeline to match only those' : 'Add more clips to match them to this one'}
        className="h-7 self-start rounded-full bg-raised px-3 text-xs hover:text-fg disabled:opacity-40">
        {done !== undefined ? `Matching ${Math.min(done + 1, others.length)} of ${others.length}…` : picked ? `Match ${others.length} picked ${others.length === 1 ? 'clip' : 'clips'} to this one` : 'Match all clips to this one'}
      </button>
      {note && <p className="text-xs text-muted">{note}</p>}
      {error && <p className="text-xs text-red-400">{error}</p>}
    </div>
  )
}

// Saved styles: this clip's grade kept under a name, and the library to pick one from, each shown on this clip. A style
// goes on the picked clips when several are picked, with one undo.
type Frame = { w: number; h: number; rgb: Uint8Array }
function StylePicture({ frame, look }: { frame?: Frame; look: Look }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    if (!frame) return
    let live = true
    void (look.lut ? cubeOf(look.lut) : Promise.resolve(undefined)).then((cube) => {
      const c = ref.current
      if (!live || !c) return
      ;[c.width, c.height] = [frame.w, frame.h]
      const x = c.getContext('2d')!
      const img = x.createImageData(frame.w, frame.h)
      const curve = look.curve && curveFn(look.curve)
      for (let i = 0; i < frame.w * frame.h; i++) {
        const [r, g, b] = gradePixel(look, frame.rgb[i * 3] / 255, frame.rgb[i * 3 + 1] / 255, frame.rgb[i * 3 + 2] / 255, curve, cube)
        img.data.set([r * 255, g * 255, b * 255, 255], i * 4)
      }
      x.putImageData(img, 0, 0)
    })
    return () => void (live = false)
  }, [frame, look])
  return <canvas ref={ref} className="aspect-video w-full rounded-md bg-raised object-cover" />
}
export function Styles({ it, targets, changeAll }: { it: Picture; targets: string[]; changeAll: (fn: (p: EditProject) => void) => void }) {
  const [styles, setStyles] = useState<Style[]>([])
  const [frame, setFrame] = useState<Frame>()
  const [naming, setNaming] = useState<string>()
  const [deleting, setDeleting] = useState<string>()
  const [error, setError] = useState('')
  const conv = it.conv ?? (it.lut && isConversion(it.lut) ? it.lut : undefined)
  useEffect(() => void api.listStyles().then(setStyles), [])
  // A frame is read only when there are styles to show on it.
  const { from, to } = range(it) as { from?: number; to?: number }
  useEffect(() => {
    if (!styles.length) return
    let live = true
    api.clipFrame({ ...range(it), conv }).then((f) => live && setFrame(f), () => {})
    return () => void (live = false)
  }, [styles.length > 0, it.ref.file, from, to, conv])

  // The grade alone: no conversion, nor one left under Look.
  const { conv: _conv, ...grade } = lookOf(it) ?? {}
  if (grade.lut && isConversion(grade.lut)) delete grade.lut, delete grade.lutMix
  const name = naming?.trim() ?? ''
  const same = styles.find((s) => s.name.toLowerCase() === name.toLowerCase())
  const keep = async (next: Style[]) => {
    setError('')
    try {
      await api.saveStyles(next)
      setStyles(next)
    } catch (e) {
      setError(errMsg(e))
    }
  }
  const save = () => {
    if (!name) return
    const look = structuredClone(grade)
    void keep(same ? styles.map((s) => (s === same ? { ...s, look } : s)) : [{ id: crypto.randomUUID(), name, look }, ...styles])
    setNaming(undefined)
  }
  const apply = (look: Look) =>
    changeAll((p) => p.items.filter((x) => (targets.length > 1 ? targets.includes(x.id) : x.id === it.id)).forEach((x) => {
      if (x.lut && isConversion(x.lut) && !x.conv) convert(x, x.lut)
      for (const k of LOOK_KEYS) delete x[k]
      Object.assign(x, structuredClone(look))
    }))
  return (
    <div className="flex flex-col gap-1.5">
      <span className="w-full text-xs text-muted">My styles{targets.length > 1 ? `: click one to put it on ${targets.length} clips` : ''}</span>
      {styles.length > 0 && (
        <div className="grid max-h-64 grid-cols-2 gap-2 overflow-y-auto">
          {styles.map((s) => (
            <div key={s.id} className="group relative flex flex-col gap-1">
              <button type="button" title={`Use “${s.name}”`} onClick={() => apply(s.look)} className="flex flex-col gap-1 rounded-md text-left text-xs text-muted hover:text-fg">
                <StylePicture frame={frame} look={s.look} />
                <span className="w-full truncate">{s.name}</span>
              </button>
              {deleting === s.id ? (
                <button type="button" autoFocus onBlur={() => setDeleting(undefined)} onClick={() => (setDeleting(undefined), void keep(styles.filter((x) => x.id !== s.id)))}
                  className="absolute top-1 right-1 rounded-full bg-black/75 px-2 py-0.5 text-[11px] text-white">Delete?</button>
              ) : (
                <button type="button" aria-label={`Delete ${s.name}`} title="Delete this style (clips that use it keep their colours)" onClick={() => setDeleting(s.id)}
                  className="absolute top-1 right-1 rounded-full bg-black/60 p-1 text-white opacity-0 group-hover:opacity-100 focus:opacity-100"><X size={11} /></button>
              )}
            </div>
          ))}
        </div>
      )}
      {naming === undefined ? (
        <button type="button" disabled={!Object.keys(grade).length} onClick={() => setNaming('')} title={Object.keys(grade).length ? 'Keeps this clip’s grade under a name, for any clip in any edit' : 'Grade this clip first'}
          className="h-7 self-start rounded-full bg-raised px-3 text-xs hover:text-fg disabled:opacity-40">Save this grade as a style</button>
      ) : (
        <div className="flex items-center gap-1.5">
          <input autoFocus aria-label="Style name" value={naming} maxLength={40} placeholder="Name, e.g. Cosy market" onChange={(e) => setNaming(e.target.value)}
            onKeyDown={(e) => (e.stopPropagation(), e.key === 'Enter' ? save() : e.key === 'Escape' && setNaming(undefined))}
            className="h-7 min-w-0 flex-1 rounded-lg border border-line bg-bg px-2 text-[13px] placeholder:text-faint" />
          <button type="button" disabled={!name} onClick={save} title={same ? 'You already have a style with this name: this replaces it' : undefined}
            className="h-7 rounded-full bg-fg px-3 text-xs font-medium text-bg disabled:opacity-40">{same ? 'Replace' : 'Save'}</button>
        </div>
      )}
      {error && <p className="text-xs text-red-400">{error}</p>}
    </div>
  )
}
