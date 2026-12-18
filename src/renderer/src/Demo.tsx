import type { Anim, Effect, Loop, Transition } from '../../shared/types'

// A button that shows what it does: a small looping preview (CSS, styles.css's .demo rules) over its name. in and out
// are how a text or overlay comes in and goes out (out plays the opposite way in, backwards), loop what it does while
// it's on screen, fx an effect on a clip, cut a transition from one clip (a blue day) into the next (an orange evening).
type Props = { label: string; on: boolean; onClick: () => void; title?: string } & (
  | { kind: 'in' | 'out'; name?: Anim }
  | { kind: 'loop'; name?: Loop }
  | { kind: 'fx'; name: Effect }
  | { kind: 'cut'; name?: Transition['type'] }
)
const OPPOSITE: Partial<Record<Anim, Anim>> = { 'slide-up': 'slide-down', 'slide-down': 'slide-up', 'slide-left': 'slide-right', 'slide-right': 'slide-left' }

export function Demo(p: Props) {
  return (
    <button type="button" aria-pressed={p.on} title={p.title} onClick={p.onClick}
      className={`flex min-w-0 flex-col gap-1 rounded-lg p-1 text-[11px] leading-tight ${p.on ? 'bg-raised text-fg ring-1 ring-fg' : 'text-muted hover:bg-raised hover:text-fg'}`}>
      <span className="demo relative block aspect-[4/3] w-full overflow-hidden rounded-md">{scene(p)}</span>
      <span className="line-clamp-2 break-words">{p.label}</span>
    </button>
  )
}

function scene(p: Props) {
  if (p.kind === 'fx') return <>
    <span className={`demo-scene d-fx-${p.name}`} />
    {(p.name === 'vignette' || p.name === 'grain') && <span className={`demo-over d-over-${p.name}`} />}
  </>
  if (p.kind === 'cut') return <>
    <span className={`demo-scene ${p.name === 'slide' ? 'd-tr-slide-a' : ''}`} />
    <span className={`demo-scene demo-b d-tr-${p.name === 'black' || p.name === 'flash' ? 'cut' : p.name ?? 'cut'}`} />
    {(p.name === 'black' || p.name === 'flash') && <span className={`demo-over d-dip d-dip-${p.name}`} />}
  </>
  const move = p.kind === 'loop' ? `d-loop-${p.name ?? 'none'}` : p.kind === 'in' ? `d-in-${p.name ?? 'none'}` : `d-in-${(p.name && OPPOSITE[p.name]) ?? p.name ?? 'none'} d-rev`
  return <>
    <span className="demo-scene" />
    <span className="absolute inset-0 flex items-center justify-center">
      <span className={`demo-chip ${move}`}>{p.name === 'type' ? 'Hello' : 'Aa'}</span>
    </span>
  </>
}
