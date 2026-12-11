import { useEffect, useRef, useState } from 'react'
import { curveFn, lutLabel } from '../../shared/grade'
import type { Wheel } from '../../shared/types'
import { api, errMsg } from './lib'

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
export function LookPicker({ value, onChange }: { value?: string; onChange: (file?: string) => void }) {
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
  const shown = value && !looks.includes(value) ? [...looks, value] : looks
  return (
    <div className="flex flex-col gap-1">
      <select aria-label="Look" value={value ?? ''} className="h-8 rounded-lg border border-line bg-bg px-1.5 text-[13px]"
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
