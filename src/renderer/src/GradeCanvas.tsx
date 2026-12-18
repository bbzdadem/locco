import { useEffect, useRef } from 'react'
import { type Cube, gradeKey, LUT_SIZE, lutOf, parseCube } from '../../shared/grade'
import type { Chroma, Look } from '../../shared/types'

// A graded picture in the preview: the clip's video or image drawn through its colour table on the graphics card — the
// same table the export applies (shared/grade), sampled the same way (trilinear), so the preview matches the export.
// The canvas takes the source's place and styling; the source stays in the page (playing, invisible) and feeds it.
const VS = `#version 300 es
in vec2 p; out vec2 uv;
void main() { uv = vec2(p.x + 1.0, 1.0 - p.y) * 0.5; gl_Position = vec4(p, 0.0, 1.0); }`
// The browser cuts 10-bit video to 8 bits by dropping the last two, which takes 3/8 of a level off brightness and both
// colour channels on average: a faint green cast that converting log footage then stretches until it shows. LOST is
// that loss as RGB (bt709), put back before the table. Only for clips with a conversion: log is 10-bit, and others
// aren't stretched enough to see it.
const LOST = [1.11, 0.16, 1.23].map((v) => v / 255)
// Green screen, as ffmpeg's chromakey: how far a pixel's colour (U, V; HD's matrix, video range) is from the key's (which
// ffmpeg works out with SD's), over sim, softened over 0.06. sim below 0 is none.
const FS = `#version 300 es
precision highp float; precision highp sampler3D;
uniform sampler2D src; uniform sampler3D lut; uniform vec3 lost; uniform vec2 keyuv; uniform float sim; in vec2 uv; out vec4 o;
const float N = ${LUT_SIZE}.0;
void main() {
  vec4 c = texture(src, uv);
  float a = c.a;
  if (sim >= 0.0) {
    vec2 p = vec2(dot(c.rgb, vec3(-0.1006, -0.3386, 0.4392)), dot(c.rgb, vec3(0.4392, -0.3989, -0.0403)));
    a *= clamp((length(p - keyuv) / sqrt(2.0) - sim) / 0.06, 0.0, 1.0);
  }
  o = vec4(texture(lut, (c.rgb + lost) * ((N - 1.0) / N) + 0.5 / N).rgb, a);
}`

// A creative look's .cube table, fetched once per file (none if it's missing: the preview then leaves the look out,
// and the export says it's missing).
const cubes = new Map<string, Promise<Cube | undefined>>()
export const cubeOf = (file: string) => {
  if (!cubes.has(file)) cubes.set(file, fetch(`locco://luts/${encodeURIComponent(file)}`).then((r) => (r.ok ? r.text() : Promise.reject())).then(parseCube).catch(() => undefined))
  return cubes.get(file)!
}

type Source = HTMLVideoElement | HTMLImageElement
export function GradeCanvas({ look, chroma, source, style, className, onCanvas }: {
  look: Look; chroma?: Chroma; source: () => Source | undefined; style?: React.CSSProperties; className?: string; onCanvas?: (c: HTMLCanvasElement | null) => void
}) {
  const ref = useRef<HTMLCanvasElement>(null)
  // Set up once; a new grade only uploads a new table (setLut) and redraws.
  const setLut = useRef<(l: Look, cube?: Cube, conv?: Cube) => void>(() => {})
  const src = useRef(source)
  src.current = source
  const setKey = useRef<(k?: Chroma) => void>(() => {})
  const keyNow = useRef(chroma)
  keyNow.current = chroma
  useEffect(() => setKey.current(chroma), [chroma?.color, chroma?.similarity])
  const key = gradeKey(look)
  useEffect(() => {
    const c = ref.current!
    const gl = c.getContext('webgl2', { premultipliedAlpha: false, preserveDrawingBuffer: true })
    if (!gl) return
    const shader = (type: number, src: string) => {
      const s = gl.createShader(type)!
      gl.shaderSource(s, src)
      gl.compileShader(s)
      return s
    }
    const prog = gl.createProgram()!
    gl.attachShader(prog, shader(gl.VERTEX_SHADER, VS))
    gl.attachShader(prog, shader(gl.FRAGMENT_SHADER, FS))
    gl.linkProgram(prog)
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return void console.error('Grade preview:', gl.getProgramInfoLog(prog))
    gl.useProgram(prog)
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer())
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW)
    const at = gl.getAttribLocation(prog, 'p')
    gl.enableVertexAttribArray(at)
    gl.vertexAttribPointer(at, 2, gl.FLOAT, false, 0, 0)
    const tex = (unit: number, target: number) => {
      const t = gl.createTexture()
      gl.activeTexture(gl.TEXTURE0 + unit)
      gl.bindTexture(target, t)
      for (const w of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T, gl.TEXTURE_WRAP_R]) gl.texParameteri(target, w, gl.CLAMP_TO_EDGE)
      gl.texParameteri(target, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
      gl.texParameteri(target, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    }
    tex(1, gl.TEXTURE_3D)
    const lost = gl.getUniformLocation(prog, 'lost')
    let last = ''
    const [keyuv, sim] = [gl.getUniformLocation(prog, 'keyuv'), gl.getUniformLocation(prog, 'sim')]
    setKey.current = (k) => {
      const n = parseInt((k?.color ?? '#000000').replace('#', ''), 16)
      const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => v / 255)
      gl.uniform2f(keyuv, -0.148 * r - 0.291 * g + 0.439 * b, 0.439 * r - 0.368 * g - 0.071 * b)
      gl.uniform1f(sim, k ? k.similarity : -1)
      last = ''
    }
    setKey.current(keyNow.current)
    setLut.current = (l, cube, conv) => {
      gl.activeTexture(gl.TEXTURE1)
      gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGB16F, LUT_SIZE, LUT_SIZE, LUT_SIZE, 0, gl.RGB, gl.FLOAT, lutOf(l, LUT_SIZE, cube, conv))
      gl.activeTexture(gl.TEXTURE0)
      gl.uniform3fv(lost, l.conv ? LOST : [0, 0, 0])
      last = ''
    }
    tex(0, gl.TEXTURE_2D)
    gl.uniform1i(gl.getUniformLocation(prog, 'src'), 0)
    gl.uniform1i(gl.getUniformLocation(prog, 'lut'), 1)

    // Redraws when the source shows a new frame (or has just loaded).
    let raf = 0
    const draw = () => {
      raf = requestAnimationFrame(draw)
      const s = src.current()
      const video = s instanceof HTMLVideoElement
      if (!s || (video ? s.readyState < 2 : !s.complete || !s.naturalWidth)) return
      const [w, h] = video ? [s.videoWidth, s.videoHeight] : [s.naturalWidth, s.naturalHeight]
      const now = `${video ? s.currentTime : s.src}|${w}x${h}`
      if (now === last) return
      last = video && s.seeking ? '' : now // mid-jump the picture is still the old one: draw again when it lands
      if (c.width !== w || c.height !== h) (c.width = w, c.height = h)
      gl.viewport(0, 0, w, h)
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, s)
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
    }
    draw()
    return () => (cancelAnimationFrame(raf), (setLut.current = () => {}), gl.getExtension('WEBGL_lose_context')?.loseContext())
  }, [])
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => {
    let live = true
    setLut.current(look)
    if (look.lut || look.conv) void Promise.all([look.lut, look.conv].map((f) => f ? cubeOf(f) : undefined)).then(([c, v]) => live && setLut.current(look, c, v))
    return () => void (live = false)
  }, [key])
  return <canvas ref={(c) => ((ref.current = c), onCanvas?.(c))} style={style} className={className} />
}
