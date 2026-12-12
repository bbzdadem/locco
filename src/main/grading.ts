// Grade with Claude: it sees a few frames of the clip with numbers measured from them, sets the same controls the Colour
// tab has, looks at its own result once and corrects it. The frames go through the colour table the export uses, so what
// Claude judges is what the video will look like. Only small stills leave the Mac, never the video.
import type Anthropic from '@anthropic-ai/sdk'
import { nativeImage } from 'electron'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { type ClaudeGrade, fromClaude, levels, toClaude, type Tone, toneOf } from '../shared/grade'
import type { ClipRange, GradeRequest, Look, Ref } from '../shared/types'
import { claudeJson } from './claude'
import { lookFilter } from './editor'
import { pathOf } from './media'
import { ffmpeg } from './series'

type Block = Anthropic.Beta.BetaContentBlockParam

const num = (description: string) => ({ type: 'number', description })
const shape = (properties: Record<string, object>) => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false })
const wheel = (part: string) => ({
  ...shape({ hue: num('degrees: 0 red, 60 yellow, 120 green, 180 cyan, 240 blue, 300 magenta'), strength: num('0 to 1'), brightness: num('-1 to 1') }),
  description: `Tints the ${part} toward a hue. 0.1 is subtle, 0.3 clearly visible, 0.5 strong. brightness lifts or lowers the ${part}.`,
})
const SCHEMA = shape({
  exposure: num('-2 to 2 stops, 0 neutral'),
  contrast: num('0.6 to 1.6 around middle grey, 1 neutral'),
  highlights: num('-1 to 1, 0 neutral: bright tones only; white stays put'),
  shadows: num('-1 to 1, 0 neutral: dark tones only; black stays put'),
  brightness: num('-0.3 to 0.3 added everywhere, 0 neutral; prefer exposure'),
  temperature: num('-1 blue to 1 orange, 0 neutral; 0.2 is clearly visible'),
  tint: num('-1 green to 1 magenta, 0 neutral; 0.1 is clearly visible'),
  saturation: num('0 to 2, 1 neutral'),
  vibrance: num('-1 to 1, 0 neutral: boosts dull colours more than strong ones, kind to skin'),
  shadow_wheel: wheel('shadows'),
  midtone_wheel: wheel('midtones'),
  highlight_wheel: wheel('highlights'),
  curve: { type: 'array', description: 'Tone curve points from (0,0) to (1,1), 2 to 6 of them, rising; just those two for no curve', items: shape({ in: num('0 to 1'), out: num('0 to 1') }) },
  note: { type: 'string', description: 'For the person: one or two short plain sentences on what you did to the colours. Same language as their request.' },
})
const SYSTEM = `You are the colourist in a video editor. You grade one clip by setting the editor's controls; your settings are applied to the whole clip exactly as given, replacing the grade it has.

The frames you get are already normal (Rec.709) colour. First make the picture right (exposure, white balance, contrast), then give it the look that was asked for. With no look asked for, aim for a natural, finished picture.

- Keep skin believable and keep detail in skies, snow and white clothes: the share of clipped pixels should not grow noticeably.
- One setting has to suit every frame of the clip.
- Controls add up: temperature, tint and the wheels all shift colour, so a strong look needs only moderate values of each.
- If a reference picture is given, aim for its colours, contrast and mood, not its subject or its brightness where the scene differs.
- If the clip already has a grade and the request is a change to it ("less orange"), start from that grade and change only what was asked.`

// One frame of a file through ffmpeg filters, as bytes: raw RGB, or a PNG.
const still = async (ref: Ref, at: number | undefined, filters: string, as: 'raw' | 'png') =>
  (await promisify(execFile)(ffmpeg(), ['-hide_banner', '-loglevel', 'error', ...(at === undefined ? [] : ['-ss', at.toFixed(3)]), '-i', pathOf(ref),
    '-frames:v', '1', '-vf', `${filters},format=rgb24`, ...(as === 'png' ? ['-f', 'image2pipe', '-c:v', 'png'] : ['-f', 'rawvideo']), '-'], { encoding: 'buffer', maxBuffer: 64 << 20 })).stdout
const through = (look: Look, size: number) => `scale=${size}:${size}:force_original_aspect_ratio=decrease:in_color_matrix=bt709:out_color_matrix=bt709${lookFilter(look, true) || ',scale=in_color_matrix=bt709'}`
const timesOf = (c: ClipRange) => (c.media === 'image' ? [undefined] : [0.15, 0.5, 0.85].map((f) => (c.from ?? 0) + ((c.to ?? 0) - (c.from ?? 0)) * f))

// The clip's brightness and colour before any grade, for matching it to another. Nothing leaves the Mac.
export async function measureClip(c: ClipRange & { conv?: string }): Promise<Tone> {
  return toneOf(Buffer.concat(await Promise.all(timesOf(c).map((t) => still(c.ref, t, through({ conv: c.conv }, 240), 'raw')))))
}

// A small frame from the middle of the clip, converted but ungraded, for showing it in each saved style.
export async function clipFrame(c: ClipRange & { conv?: string }): Promise<{ w: number; h: number; rgb: Uint8Array }> {
  const times = timesOf(c)
  const img = nativeImage.createFromBuffer(await still(c.ref, times[Math.floor(times.length / 2)], through({ conv: c.conv }, 160), 'png'))
  if (img.isEmpty()) throw new Error('Couldn’t read a frame of this clip.')
  const { width: w, height: h } = img.getSize()
  const px = img.toBitmap()
  const rgb = new Uint8Array(w * h * 3)
  for (let i = 0; i < w * h; i++) rgb.set([px[i * 4 + 2], px[i * 4 + 1], px[i * 4]], i * 3)
  return { w, h, rgb }
}

const picture = (png: Buffer) => {
  const img = nativeImage.createFromBuffer(png)
  if (img.isEmpty()) throw new Error('Couldn’t read that picture.')
  // Written anew as a JPEG, so nothing but the picture goes along (a phone photo's file holds its location).
  return { img, block: { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: img.toJPEG(90).toString('base64') } } as Block }
}
// A frame of the clip through its grade, as Claude sees it, and the numbers from it.
async function frame(req: GradeRequest, at: number | undefined, look: Look): Promise<Block[]> {
  const { img, block } = picture(await still(req.ref, at, through(look, 960), 'png'))
  return [block, { type: 'text', text: `Measured: ${levels(img.toBitmap())}` }]
}

export async function gradeWithClaude(req: GradeRequest): Promise<{ look: Look; note: string }> {
  const times = timesOf(req)
  const frames = async (look: Look) => (await Promise.all(times.map((t) => frame(req, t, look)))).flat()
  // The clip's conversion and creative look stay as they are; Claude's grade sits between them.
  const own: Look = { conv: req.look.conv, lut: req.look.lut, lutMix: req.look.lutMix }
  const now = toClaude(req.look)
  const has = Object.keys(fromClaude(now)).length > 0
  const reference = req.reference ? [picture(await still(req.reference, undefined, 'scale=1280:1280:force_original_aspect_ratio=decrease', 'png')).block] : []
  const messages: Anthropic.Beta.BetaMessageParam[] = [{
    role: 'user',
    content: [
      { type: 'text', text: 'Frames from the clip, ungraded:' }, ...(await frames(own)),
      ...(has ? [{ type: 'text' as const, text: `The clip's grade now: ${JSON.stringify(now)}\nThe same frames with it:` }, ...(await frames(req.look))] : []),
      ...(reference.length ? [{ type: 'text' as const, text: 'Reference picture, for its colours:' }, ...reference] : []),
      { type: 'text', text: `What the person wants: ${req.words.trim() || (reference.length ? 'the look of the reference picture' : 'a natural, finished grade')}` },
    ],
  }]
  type Answer = ClaudeGrade & { note: string }
  const first = await claudeJson<Answer>(SYSTEM, messages, SCHEMA)
  messages.push(first.reply, {
    role: 'user',
    content: [{ type: 'text', text: 'The frames with your settings:' }, ...(await frames({ ...own, ...fromClaude(first.value) })),
      { type: 'text', text: 'Check them against the request: colour casts, skin, clipped or muddy tones, too strong or too weak. Answer with the final settings, corrected where needed, or the same again if they are right. The note describes the finished grade, not this correction.' }],
  })
  const { value } = await claudeJson<Answer>(SYSTEM, messages, SCHEMA)
  return { look: fromClaude(value), note: value.note }
}
