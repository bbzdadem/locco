// The render half of `locco --cli render` (see main/cli.ts): a cut list becomes an Edit project, saved and exported. Runs
// in a hidden window, so text and captions are drawn exactly as the app draws them.
import { layout, MAIN, upgrade, videoEnd } from '../../shared/timeline'
import type { Aspect, EditProject, Item, Resolution, TextItem, VideoItem } from '../../shared/types'
import { api } from './lib'
import { captionChunks, newProject, putCaptions, toProjectRender } from './Studio'

// Clips go on the video track in order; any other clip or text setting (zoom, pan, motion, transition, speed, style,
// position…) passes straight through to the item.
type Cut = {
  id?: string
  title?: string
  aspect?: Aspect
  quality?: 'standard' | 'high'
  resolution?: Resolution
  fps?: number
  clips: (Partial<VideoItem> & { file: string; in: number; out: number })[]
  texts?: (Partial<TextItem> & { text: string; start: number; duration: number })[]
  music?: { file: string; volume?: number }
  captions?: boolean
}

async function build(cut: Cut) {
  if (!cut.clips?.length) throw new Error('The cut list has no clips.')
  const p: EditProject = { ...newProject(cut.title ?? 'AI edit', cut.aspect ?? '9:16'), ...(cut.id && { id: cut.id }), ...(cut.resolution && { resolution: cut.resolution }), ...(cut.fps && { fps: cut.fps }) }
  const textTrack = p.tracks.find((t) => t.kind === 'text')!.id
  const audioTrack = p.tracks.find((t) => t.kind === 'audio')!
  const item = (x: Partial<Item>) => ({ id: crypto.randomUUID(), start: 0, ...x }) as Item
  p.items = cut.clips.map(({ file, ...c }) => item({ track: MAIN, label: 'Clip', media: 'video', ref: { kind: 'media', file }, speed: 1, sound: true, ...c }))
  // Log footage gets its conversion, unless the cut list says otherwise (conv, or a look of its own).
  for (const it of p.items) if (it.media === 'video' && it.conv === undefined && !it.lut) it.conv = (await api.conversionFor(it.ref))?.file
  Object.assign(p, layout(p))
  for (const t of cut.texts ?? []) p.items.push(item({ track: textTrack, label: 'Text', style: 'title', position: 'top', ...t }))
  if (cut.music) {
    const len = await api.mediaSeconds({ kind: 'media', file: cut.music.file })
    audioTrack.name = 'Music'
    p.items.push(item({ track: audioTrack.id, label: 'Music', media: 'audio', ref: { kind: 'media', file: cut.music.file }, in: 0, out: +Math.min(len, videoEnd(p)).toFixed(3), volume: cut.music.volume ?? 0.15, fadeOut: 1.5 }))
  }
  Object.assign(p, upgrade(p)) // a text's anim, written the old way, becomes its enter and exit
  if (cut.captions) putCaptions(p, await captionChunks(p))
  await api.saveEdit(p)
  const file = await api.renderEdit(await toProjectRender(p, { quality: cut.quality }))
  p.exports.push({ file, at: Date.now(), what: 'video', quality: cut.quality, resolution: p.resolution ?? '1080p', fps: p.fps })
  await api.saveEdit(p)
  return { id: p.id, file, seconds: +videoEnd(p).toFixed(2) }
}

declare global {
  interface Window { loccoBuild: typeof build }
}
window.loccoBuild = build
