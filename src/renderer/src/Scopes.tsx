import { useEffect, useRef, useState } from 'react'
import { measure } from '../../shared/grade'

// Scopes for grading: what the preview shows for the clip at the playhead (graded, if it has a grade), measured about 8
// times a second on a small copy. The waveform is brightness (bottom black, top white) across the picture left to right;
// the histogram counts red, green and blue at each level. Clipping is the share of the picture at pure black or white,
// where detail is lost.
const [W, H] = [256, 144]
export type ScopeSource = { current: (() => CanvasImageSource | undefined) | null }

export function Scopes({ source }: { source: ScopeSource }) {
  const wave = useRef<HTMLCanvasElement>(null)
  const hist = useRef<HTMLCanvasElement>(null)
  const [clip, setClip] = useState({ black: 0, white: 0 })
  useEffect(() => {
    const work = Object.assign(document.createElement('canvas'), { width: W, height: H }).getContext('2d', { willReadFrequently: true })!
    let raf = 0
    let last = 0
    const tick = (now: number) => {
      raf = requestAnimationFrame(tick)
      if (now - last < 120) return
      last = now
      const src = source.current?.()
      if (!src) return
      try {
        work.drawImage(src, 0, 0, W, H)
      } catch {
        return // not loaded yet
      }
      const m = measure(work.getImageData(0, 0, W, H).data, W)
      setClip((c) => (Math.abs(c.black - m.black) + Math.abs(c.white - m.white) > 0.001 ? { black: m.black, white: m.white } : c))

      // Waveform: each column's brightness levels, brighter where more of the column sits.
      const wc = wave.current!.getContext('2d')!
      const img = wc.createImageData(W, 128)
      for (let x = 0; x < W; x++)
        for (let l = 0; l < 256; l++) {
          const c = m.wave[x * 256 + l]
          if (!c) continue
          const i = ((127 - (l >> 1)) * W + x) * 4
          const v = Math.min(255, img.data[i] + 40 + c * 30)
          img.data.set([v, v, v, 255], i)
        }
      wc.fillStyle = '#000'
      wc.fillRect(0, 0, W, 128)
      wc.putImageData(img, 0, 0)
      wc.fillStyle = 'rgb(255 255 255 / 0.18)'
      for (const l of [0.25, 0.5, 0.75]) wc.fillRect(0, Math.round(128 * (1 - l)), W, 1)

      // Histogram: the three channels drawn over each other, adding up to white where they agree.
      const hc = hist.current!.getContext('2d')!
      hc.globalCompositeOperation = 'source-over'
      hc.fillStyle = '#000'
      hc.fillRect(0, 0, W, 80)
      hc.globalCompositeOperation = 'lighter'
      // Each level averaged with its neighbours: video's levels stretched to full range leave every few levels empty,
      // which would draw as a comb. Scaled to the tallest level away from the two ends, so a clipped spike doesn't
      // flatten the rest.
      const smooth = m.hist.map((h) => h.map((_, l) => (h[Math.max(0, l - 2)] + h[Math.max(0, l - 1)] + h[l] + h[Math.min(255, l + 1)] + h[Math.min(255, l + 2)]) / 5))
      const top = Math.max(1, ...smooth.map((h) => Math.max(...h.subarray(3, 253))))
      smooth.forEach((h, ch) => {
        hc.fillStyle = ['rgb(230 60 60 / 0.75)', 'rgb(60 200 80 / 0.75)', 'rgb(70 110 240 / 0.75)'][ch]
        hc.beginPath()
        hc.moveTo(0, 80)
        for (let l = 0; l < 256; l++) hc.lineTo(l, 80 - Math.min(80, (h[l] / top) * 78))
        hc.lineTo(255, 80)
        hc.fill()
      })
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [source])
  const pct = (v: number) => (v >= 0.0005 ? `${(v * 100).toFixed(v < 0.1 ? 1 : 0)}%` : 'none')
  return (
    <div className="flex w-[208px] shrink-0 flex-col gap-1.5 self-center text-[11px] text-muted">
      <span>Waveform</span>
      <canvas ref={wave} width={W} height={128} aria-label="Waveform: brightness across the picture" className="w-full rounded-md border border-line" />
      <span>Histogram</span>
      <canvas ref={hist} width={W} height={80} aria-label="Histogram: red, green and blue levels" className="w-full rounded-md border border-line" />
      <span className="tabular-nums" title="Share of the picture at pure black or pure white, where detail is lost">
        Clipped: <span className={clip.black > 0.02 ? 'text-fg' : ''}>blacks {pct(clip.black)}</span> · <span className={clip.white > 0.02 ? 'text-fg' : ''}>whites {pct(clip.white)}</span>
      </span>
    </div>
  )
}
