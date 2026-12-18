import { cloneElement, Fragment, useEffect, useRef } from 'react'
import { animAt, CENSOR_BLUR, loopAt, overlaps, typedAt, audible, BLUR, duckGain, ducks, itemLength, litWord, MAIN, motionAt, SHAKE, shakeAt, speechSpans, tiedClip, tiedSound, trackVolume, valueAt, videoEnd, ZOOM_IN } from '../../shared/timeline'
import { lookOf } from '../../shared/grade'
import type { EditProject, Item, Ref } from '../../shared/types'
import { GradeCanvas } from './GradeCanvas'
import type { ScopeSource } from './Scopes'
import { mediaUrl } from './lib'
import { textCentre, textImage } from './textImage'



// Noise for the grain effect: one tile, moved about every frame so it seems to move.
const GRAIN = `url("data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200"><filter id="n"><feTurbulence type="fractalNoise" baseFrequency="0.9" numOctaves="2" stitchTiles="stitch"/><feColorMatrix type="saturate" values="0"/></filter><rect width="200" height="200" filter="url(#n)"/></svg>')}")`

// Live preview of a project: the main track's clips (moving and cutting as they will in the export), overlays, the text
// on top and every audio item, all following one clock. Clips around the playhead stay loaded, so cuts play without a gap.
// The selected text or overlay can be dragged into place; safe-zone guides show what TikTok's buttons and caption cover.
// rate is the shuttle speed (J/K/L): 2 and 4 play faster; below 0 plays backwards, silent, frame by frame.
export function Player({ p, time, playing, rate = 1, onTime, onEnd, guides, selected, onPlace, scopes, proxies }: {
  p: EditProject; time: number; playing: boolean; rate?: number; onTime: (t: number) => void; onEnd: () => void
  guides?: boolean; selected?: Item; onPlace?: (x: number, y: number, done: boolean) => void
  // Filled in with what shows the clip at the playhead (its graded canvas, or the video or picture), for the scopes.
  scopes?: ScopeSource
  // Smaller copies of 4K clips (by file), played instead of the originals; the export always uses the originals.
  proxies?: Record<string, Ref>
}) {
  const els = useRef(new Map<string, HTMLMediaElement>())
  const frame = useRef<HTMLDivElement>(null)
  const clock = useRef({ t: time, at: 0 })
  const latest = useRef({ p, playing })
  latest.current = { p, playing }
  const total = videoEnd(p)
  const videoUrl = (ref: Ref) => mediaUrl(proxies?.[`${ref.kind}/${ref.file}`] ?? ref)

  // Puts every video and audio element where the clock says it should be.
  const sync = (t: number, play: boolean) => {
    const proj = latest.current.p
    const speech = speechSpans(proj)
    // A clip with a blurred background has a second, silent copy behind it that plays along.
    for (const [it, el, copy] of proj.items.flatMap((it) => [[it, els.current.get(it.id), false], [it, els.current.get(`${it.id}#bg`), true]] as const)) {
      if (!el) continue
      // A clip's connected sound is heard from the clip itself, at the sound's own settings: one player can't drift from the lips.
      const snd = tiedSound(proj, it) ?? it
      const heard = audible(proj, snd.track) && (snd !== it || it.media === 'audio' || !!it.sound)
      const local = t - it.start
      const speed = it.speed || 1
      const playable = ((it.out ?? 0) - (it.in ?? 0)) / speed
      const inside = local >= 0 && local < itemLength(it)
      // A reversed clip runs from out back to in; it's shown frame by frame (a video element can't play backwards).
      const along = Math.min(Math.max(0, local) * speed, (it.out ?? 0) - (it.in ?? 0))
      const expected = it.reverse ? (it.out ?? 0) - along : (it.in ?? 0) + along
      el.playbackRate = speed * Math.max(1, rate)
      if (it.media === 'video') el.muted = copy || !heard || !!it.reverse
      else if (it.media === 'audio') el.muted = !heard
      // Volume (keyframed or not), faded in and out, lowered under speech if it ducks, times its track's volume (above 100%
      // only the export is louder).
      const fade = Math.min(1, snd.fadeIn ? local / snd.fadeIn : 1, snd.fadeOut ? (playable - local) / snd.fadeOut : 1)
      const duck = ducks(proj, snd) ? duckGain(speech, t, snd.duckTo) : 1
      el.volume = Math.max(0, Math.min(1, valueAt(snd.keys?.volume, local, snd.volume ?? 1) * fade * duck * trackVolume(proj, snd.track)))
      const run = play && inside && local < playable && !it.reverse
      if (!inside && it.media === 'video' && local < 0 && local > -3) {
        if (Math.abs(el.currentTime - (it.in ?? 0)) > 0.05) el.currentTime = it.in ?? 0 // ready for the cut
      }
      if (run) {
        if (Math.abs(el.currentTime - expected) > 0.3) el.currentTime = expected
        if (el.paused) void el.play().catch(() => {})
      } else {
        if (!el.paused) el.pause()
        if (inside && Math.abs(el.currentTime - expected) > 0.04) el.currentTime = expected
      }
    }
  }

  useEffect(() => {
    if (!playing) return void sync(time, false)
    // Play at the end starts again from the beginning.
    const from = rate > 0 && time >= total - 0.05 ? 0 : time
    if (from !== time) onTime(from)
    clock.current = { t: from, at: performance.now() }
    let raf = 0
    let last = 0
    const tick = (now: number) => {
      // A frame's time can be just before play was pressed; going below 0 would show the last clip for a moment.
      const t = clock.current.t + (Math.max(0, now - clock.current.at) / 1000) * rate
      if (t >= total) return sync(total, false), onTime(total), onEnd()
      if (rate < 0 && t <= 0) return sync(0, false), onTime(0), onEnd()
      sync(t, rate > 0)
      if (now - last > 30) (onTime(t), (last = now))
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing, rate])
  useEffect(() => void (!playing && sync(time, false)), [time, p])
  useEffect(() => () => els.current.forEach((el) => el.pause()), [])

  const main = p.items.filter((it) => it.track === MAIN)
  // The clip on screen is the last one under the playhead: during a crossfade, the one fading in.
  const active = main.findLastIndex((it) => time >= it.start && time < it.start + itemLength(it))
  const shown = active < 0 ? main.length - 1 : active
  const near = main.filter((_, i) => Math.abs(i - shown) <= 2)
  const kindOf = (it: Item) => p.tracks.find((tr) => tr.id === it.track)?.kind
  const at = (it: Item) => time >= it.start && time < it.start + itemLength(it)
  // Tracks are drawn in list order (later ones on top); hidden ones aren't.
  const layer = (it: Item) => p.tracks.findIndex((tr) => tr.id === it.track) + 1
  const shownTrack = (it: Item) => !p.tracks.find((tr) => tr.id === it.track)?.hidden
  const texts = p.items.filter((it) => kindOf(it) === 'text' && at(it) && shownTrack(it))
  // Only those around the playhead are loaded: each graded one needs a WebGL canvas, and past 16 the browser drops the oldest (white).
  const close = (it: Item) => time > it.start - 10 && time < it.start + itemLength(it) + 3
  const overlays = p.items.filter((it) => kindOf(it) === 'video' && it.track !== MAIN && it.ref && shownTrack(it) && close(it))
  const audio = p.items.filter((it) => it.media === 'audio' && it.ref && !tiedClip(p, it))
  // A clip that leaves the preview gives its decoder back at once: the browser only does it when it cleans up, and scrubbing
  // through a long 4K project could fill the Mac's memory before that. (A redraw also calls this with null: it's still there then.)
  const register = (it: Item, as = '') => (el: HTMLMediaElement | null) => {
    const was = els.current.get(it.id + as)
    if (el) return void els.current.set(it.id + as, el)
    els.current.delete(it.id + as)
    if (was) queueMicrotask(() => was.isConnected || (was.removeAttribute('src'), was.load()))
  }
  const imgs = useRef(new Map<string, HTMLImageElement>())
  const keep = (key: string) => (el: HTMLImageElement | null) => void (el ? imgs.current.set(key, el) : imgs.current.delete(key))
  const graded = useRef(new Map<string, HTMLCanvasElement>())
  // A graded picture: its source stays (invisible, still playing) and a canvas in the same place shows it graded.
  const withGrade = (it: Item, key: string, el: React.ReactElement<{ style?: React.CSSProperties; className?: string }>) => {
    const look = lookOf(it) ?? (it.chroma ? {} : undefined)
    if (!look) return el
    const { style, className } = el.props
    const source = () => (it.media === 'image' ? imgs.current.get(key) : (els.current.get(key) as HTMLVideoElement | undefined))
    return [cloneElement(el, { style: { ...style, opacity: 0 } }), <GradeCanvas key={`${key}#grade`} look={look} chroma={it.chroma} source={source} onCanvas={(c) => void (c ? graded.current.set(key, c) : graded.current.delete(key))} style={style} className={className} />]
  }

  // A main clip's framing at this moment: its zoom and reframe, its movement, and a zoom transition settling in.
  const frameStyle = (it: Item) => {
    const local = Math.max(0, time - it.start)
    const playable = it.media === 'video' ? ((it.out ?? 0) - (it.in ?? 0)) / (it.speed ?? 1) : itemLength(it)
    const m = motionAt(it.motion, local / Math.max(0.1, playable))
    const tr = it.transition
    const settle = tr?.type === 'zoom' && local < tr.seconds ? 1 + ZOOM_IN.scale * (1 - local / tr.seconds) : 1
    const s = m.zoom * settle * valueAt(it.keys?.zoom, local, 1)
    const whole = it.fit === 'fit' || it.fit === 'blur'
    const sh = it.fx?.includes('shake') && shakeAt(local)
    return {
      objectFit: whole ? 'contain' : 'cover', objectPosition: whole ? '50% 50%' : `${((it.pan ?? 0) + 1) * 50}% ${((it.tilt ?? 0) + 1) * 50}%`,
      transform: (sh ? `translate(${-sh.x * SHAKE * 100}%, ${-sh.y * SHAKE * 100}%) scale(${1 + 2 * SHAKE}) ` : '') +
        `scale(${it.keys?.zoom?.length ? 1 : it.zoom ?? 1}) translateX(${(0.5 - m.x) * (s - 1) * 100}%) scale(${s})${it.flip ? ' scaleX(-1)' : ''}`,
      filter: fxFilter(it),
    } as const
  }
  // Effects that are CSS filters (as the export's: shared/timeline BLUR for blur's radius).
  const fxFilter = (it: Item) => it.fx?.map((f) => ({ bw: 'grayscale(1)', sepia: 'sepia(1)', invert: 'invert(1)', blur: `blur(${(frame.current?.clientWidth ?? 300) * BLUR}px)` } as Record<string, string>)[f]).filter(Boolean).join(' ') || undefined
  // A dip through black or white around a cut: the clip fades in from it, the clip before fades out to it.
  const cur = main[shown]
  if (scopes) scopes.current = () => cur && (graded.current.get(cur.id) ?? (cur.media === 'image' ? imgs.current.get(cur.id) : (els.current.get(cur.id) as HTMLVideoElement | undefined)))
  const nxt = main[shown + 1]
  const prev = main[shown - 1]
  const dip = (() => {
    if (!cur) return null
    const local = time - cur.start
    const left = cur.start + itemLength(cur) - time
    const dipping = (t?: Item['transition']) => (t?.type === 'black' || t?.type === 'flash' ? t : undefined)
    const [into, out] = [dipping(cur.transition), dipping(nxt?.transition)]
    if (into && local < into.seconds) return { color: into.type === 'flash' ? '#ffffff' : '#000000', opacity: 1 - local / into.seconds }
    if (out && left < out.seconds) return { color: out.type === 'flash' ? '#ffffff' : '#000000', opacity: 1 - left / out.seconds }
    return null
  })()
  // A crossfade (wipe, slide, circle): the clip before stays under the one coming in until the overlap is over.
  const fading = cur && prev && overlaps(cur.transition) && time < prev.start + itemLength(prev) ? Math.min(1, (time - cur.start) / Math.max(0.01, prev.start + itemLength(prev) - cur.start)) : null
  // A text comes in and goes out: it's a whole-frame picture, so it moves by parts of the frame and grows from its centre.
  const textStyle = (it: Item) => {
    if (!it.enter && !it.exit && !it.loop) return undefined
    const a = animAt(it.enter, it.exit, time - it.start, itemLength(it))
    const l = loopAt(it.loop, time - it.start)
    const c = textCentre(it)
    return { opacity: a.opacity, transform: `translate(${a.x * 100}%, ${(a.y + l.y) * 100}%) scale(${a.scale * l.scale})`, transformOrigin: `${c.x * 100}% ${c.y * 100}%` }
  }
  // Vignette and grain on the clip on screen (the export's: vignette darkens the corners, grain is moving noise).
  const vignette = cur?.fx?.includes('vignette')
  const grain = cur?.fx?.includes('grain')

  // Dragging the selected text or overlay: its centre follows the pointer, in parts of the frame.
  const handle = selected?.track === MAIN && selected.censor && at(selected) ? { x: selected.censor.x, y: selected.censor.y }
    : selected && (kindOf(selected) === 'text' || (kindOf(selected) === 'video' && selected.track !== MAIN)) && at(selected)
    ? kindOf(selected) === 'text' ? textCentre(selected) : { x: valueAt(selected.keys?.x, time - selected.start, selected.x ?? 0.5), y: valueAt(selected.keys?.y, time - selected.start, selected.y ?? 0.5) } : null
  const place = (e: React.PointerEvent, done: boolean) => {
    const r = frame.current!.getBoundingClientRect()
    const x = Math.min(0.98, Math.max(0.02, (e.clientX - r.left) / r.width))
    const y = Math.min(0.98, Math.max(0.02, (e.clientY - r.top) / r.height))
    onPlace?.(+x.toFixed(3), +y.toFixed(3), done)
  }

  return (
    // As large as fits its box both ways, any shape: the box is a size container (container-type: size).
    <div ref={frame} className="relative shrink-0 overflow-hidden rounded-lg" style={{ aspectRatio: p.aspect.replace(':', ' / '), width: `min(100cqw, 100cqh * ${p.aspect.replace(':', ' / ')})`, background: p.background ?? '#000000' }}>
      {near.map((it) => {
        const hide = it === cur || (it === prev && fading !== null) ? '' : 'opacity-0'
        // How far the clip coming in has come (as ffmpeg's xfade: fade, wipeleft, slideleft, circleopen).
        const f = fading ?? 1
        const kind = cur?.transition?.type
        const mine = (base?: string): React.CSSProperties => fading === null || (it !== cur && it !== prev) ? {}
          : kind === 'slide' ? { transform: `translateX(${it === cur ? (1 - f) * 100 : -f * 100}%) ${base ?? ''}` }
          : it !== cur ? {}
          : kind === 'wipe' ? { clipPath: `inset(0 0 0 ${(1 - f) * 100}%)` }
          : kind === 'circle' ? { clipPath: `circle(${f * 70.72}% at 50% 50%)` }
          : { opacity: f }
        // Blurred background: the same picture filling the frame, blurred, behind the whole one.
        const behind = it.fit === 'blur' && {
          style: { filter: `blur(${Math.round(frame.current ? frame.current.clientWidth / 40 : 8)}px) ${fxFilter(it) ?? ''}`, transform: `scale(1.1)${it.flip ? ' scaleX(-1)' : ''}` },
          className: `absolute inset-0 size-full object-cover ${hide}`,
        }
        // Keyed by clip: without it React goes by place in the list, and every cut would load all the clips again (black).
        return <Fragment key={it.id}>{it.media === 'image' ? [
          behind && withGrade(it, `${it.id}#bg`, <img key={`${it.id}#bg`} ref={keep(`${it.id}#bg`)} src={mediaUrl(it.ref!)} crossOrigin="anonymous" alt="" {...behind} style={{ ...behind.style, ...mine(behind.style.transform) }} />),
          withGrade(it, it.id, <img key={it.id} ref={keep(it.id)} src={mediaUrl(it.ref!)} crossOrigin="anonymous" alt="" style={{ ...frameStyle(it), ...mine(frameStyle(it).transform) }} className={`absolute inset-0 size-full ${hide}`} />),
        ] : [
          behind && withGrade(it, `${it.id}#bg`, <video key={`${it.id}#bg`} ref={register(it, '#bg')} src={videoUrl(it.ref!)} crossOrigin="anonymous" preload="auto" playsInline muted {...behind} style={{ ...behind.style, ...mine(behind.style.transform) }} />),
          withGrade(it, it.id, <video key={it.id} ref={register(it)} src={videoUrl(it.ref!)} crossOrigin="anonymous" preload="auto" playsInline style={{ ...frameStyle(it), ...mine(frameStyle(it).transform) }} className={`absolute inset-0 size-full ${hide}`} />),
        ]}</Fragment>
      })}
      {vignette && <div className="pointer-events-none absolute inset-0" style={{ background: 'radial-gradient(ellipse closest-corner, transparent 55%, rgba(0,0,0,0.7) 130%)' }} />}
      {grain && <div className="pointer-events-none absolute inset-0 opacity-30 mix-blend-overlay" style={{ backgroundImage: GRAIN, backgroundPosition: `${(Math.floor(time * p.fps) * 37) % 200}px ${(Math.floor(time * p.fps) * 91) % 200}px` }} />}
      {cur?.censor && (() => {
        // The censor box: what's under it blurred (the export's: a blurred copy of that part laid back over it).
        const z = cur.censor
        return <div className="pointer-events-none absolute" style={{ left: `${(z.x - z.w / 2) * 100}%`, top: `${(z.y - z.h / 2) * 100}%`, width: `${z.w * 100}%`, height: `${z.h * 100}%`, backdropFilter: `blur(${(frame.current?.clientWidth ?? 300) * CENSOR_BLUR}px)` }} />
      })()}
      {dip && <div className="pointer-events-none absolute inset-0" style={{ background: dip.color, opacity: dip.opacity }} />}
      {overlays.map((it) => {
        const c = it.crop
        const local = time - it.start
        const k = it.keys
        const a = animAt(it.enter, it.exit, local, itemLength(it))
        const l = loopAt(it.loop, local)
        const style = {
          left: `${(valueAt(k?.x, local, it.x ?? 0.5) + a.x) * 100}%`, top: `${(valueAt(k?.y, local, it.y ?? 0.5) + a.y + l.y) * 100}%`, width: `${(it.scale ?? 0.4) * 100}%`,
          opacity: valueAt(k?.opacity, local, it.opacity ?? 1) * a.opacity, zIndex: layer(it), mixBlendMode: it.blend,
          transform: `translate(-50%, -50%) scale(${a.scale * l.scale}) rotate(${valueAt(k?.rotate, local, it.rotate ?? 0)}deg)${it.flip ? ' scaleX(-1)' : ''}`,
          // Cropping changes the picture's own shape, so its height follows the cropped part (as in the export).
          ...(c && { objectViewBox: `inset(${c.t * 100}% ${c.r * 100}% ${c.b * 100}% ${c.l * 100}%)` }),
        } as React.CSSProperties
        const cls = `pointer-events-none absolute h-auto ${at(it) ? '' : 'invisible'}`
        return <Fragment key={it.id}>{it.media === 'image'
          ? withGrade(it, it.id, <img key={it.id} ref={keep(it.id)} src={mediaUrl(it.ref!)} crossOrigin="anonymous" alt="" style={style} className={cls} />)
          : withGrade(it, it.id, <video key={it.id} ref={register(it)} src={videoUrl(it.ref!)} crossOrigin="anonymous" preload="auto" playsInline style={style} className={cls} />)}</Fragment>
      })}
      {audio.map((it) => <audio key={it.id} ref={register(it)} src={mediaUrl(it.ref!)} crossOrigin="anonymous" preload="auto" />)}
      {texts.map((it) => <img key={it.id} src={textImage(it, p.aspect, undefined, it.words && litWord(it.words, time - it.start), it.enter === 'type' && !it.words ? typedAt(it.text ?? '', itemLength(it), time - it.start) : undefined)} alt={it.text} style={{ ...textStyle(it), zIndex: layer(it) }} className="pointer-events-none absolute inset-0 size-full" />)}
      {guides && p.aspect === '9:16' && (
        // What TikTok, Instagram and Facebook Reels and YouTube Shorts cover, together (Reels covers the most at the bottom).
        <div className="pointer-events-none absolute inset-0 z-50 text-[9px] font-medium text-white/80">
          <div className="absolute inset-x-0 top-0 flex h-[13%] items-center justify-center bg-white/15">Top bar</div>
          <div className="absolute top-[35%] right-0 bottom-[30%] flex w-[15%] items-center justify-center bg-white/15 text-center [writing-mode:vertical-rl]">Like · comment · share</div>
          <div className="absolute right-0 bottom-0 left-0 flex h-[30%] items-center justify-center bg-white/15">Caption, account and sound</div>
        </div>
      )}
      {handle && onPlace && (
        <button type="button" aria-label="Drag to place" title="Drag to place it"
          onPointerDown={(e) => { e.preventDefault(); try { e.currentTarget.setPointerCapture(e.pointerId) } catch {} }}
          onPointerMove={(e) => e.buttons && place(e, false)} onPointerUp={(e) => place(e, true)}
          style={{ left: `${handle.x * 100}%`, top: `${handle.y * 100}%` }}
          className="absolute z-50 size-6 -translate-x-1/2 -translate-y-1/2 cursor-move rounded-full border-2 border-white bg-black/50 shadow" />
      )}
      {!main.length && <div className="absolute inset-0 flex items-center justify-center p-6 text-center text-[13px] text-white/60">Add clips from the media on the left</div>}
    </div>
  )
}
