// El laboratorio: aplica el acabado de un dibujo en la tarjeta (gpu/wgsl/finish.wgsl), de la imagen que deja draw.ts a la que se ve. Aquí se decide qué pasadas hacen falta y a
// qué tamaño: lo muy desenfocado se hace en pequeño, que se nota igual y cuesta la centésima parte.

import { KultureError } from "../core/errors.ts"
import type { Gpu } from "../gpu/device.ts"
import { compile, shaderText } from "../gpu/shaders.ts"
import type { Look } from "./finish.ts"

/** Búferes que toca, después de los dos de ajustes. */
const KINDS = ["uniform", "uniform", "read-only-storage", "storage", "storage", "storage", "storage", "storage"]
const layouts = new WeakMap<object, { group: any; pipeline: any }>()
function layoutOf(gpu: Gpu): { group: any; pipeline: any } {
  let l = layouts.get(gpu.device)
  if (!l) {
    const group = gpu.device.createBindGroupLayout({ entries: KINDS.map((type, binding) => ({ binding, visibility: 4, buffer: { type } })) })
    layouts.set(gpu.device, (l = { group, pipeline: gpu.device.createPipelineLayout({ bindGroupLayouts: [group] }) }))
  }
  return l
}
const CLEAR = 1, FOCUS = 2, SCREEN = 4, GRADE = 8, TILE = 16
/** Lo que mide cada copia borrosa, en píxeles de una imagen de 1080: la que dice qué borde está cerca de lo de detrás, y las dos de la difusión. */
const EDGE = 9, SOFT = 7, WIDE = 34

type Floor = { at: number; w: number; h: number }
const NOWHERE: Floor = { at: 0, w: 1, h: 1 }
export type Plate = {
  width: number; height: number
  /** La imagen entera de la que esta es un trozo, y dónde cae en ella. */
  whole: readonly [number, number]; corner: readonly [number, number]
  /** Lo que se pide, si se ha dibujado de más alrededor: izquierda, arriba, derecha y abajo. */
  inner?: readonly [number, number, number, number]
  /** El fondo, en lineal, arriba y abajo. null: transparente. */
  behind: { top: readonly number[]; bottom: readonly number[] } | null
  /** De qué segundo es: cambia el grano. */
  time: number
}

/** Cuántas veces más pequeño se desenfoca un círculo de ese radio. */
const smaller = (radius: number): number => { let s = 1; while (radius / s > (s === 1 ? 12 : 16)) s *= 2; return s }

/** Aplica el acabado. `film`: lo que da drawScene a su `use`. Devuelve la imagen (o lo de `inner`), RGBA de 8 bits, y qué parte tapa lo dibujado. */
export async function finish(gpu: Gpu, film: any, look: Look, p: Plate): Promise<{ rgba: Uint8Array; covered: number }> {
  const { device, usage: U } = gpu, { width: w, height: h } = p, n = w * h, px = p.whole[1] / 1080, l = layoutOf(gpu), code = shaderText(["finish"]), owned: any[] = []
  const [x0, y0, x1, y1] = p.inner ?? [0, 0, w, h], iw = x1 - x0, ih = y1 - y0
  const blur = look.blur * px, most = blur > 0 && look.focus!.near > 0 ? 1.5 * blur : 0
  // El sitio en la mesa, en palabras
  let room = 0
  const place = (fw: number, fh: number, words: number): Floor => { const f = { at: room, w: fw, h: fh }; room += fw * fh * words; return f }
  const small = (k: number): [number, number] => [Math.ceil(w / k), Math.ceil(h / k)]
  // Los pisos: para rellenar hace falta bajar hasta un solo punto; para el resplandor, hasta donde ya no se nota
  const floors: Floor[] = []
  if (blur > 0 || look.glow > 0) for (let a = w, b = h; ; a = (a + 1) >> 1, b = (b + 1) >> 1) { floors.push(place(a, b, 3)); if (a * b === 1) break }
  const whole: Floor = { at: 0, w, h }, backScale = smaller(blur), foreScale = smaller(most), none = NOWHERE
  const back = blur > 0 ? place(w, h, 2) : none, backLow = blur > 0 && backScale > 1 ? place(...small(backScale), 3) : null, backSoft = backLow ? place(backLow.w, backLow.h, 2) : none
  const fore = most > 0 ? place(w, h, 2) : none, foreLow = most > 0 && foreScale > 1 ? place(...small(foreScale), 3) : null, foreSoft = foreLow ? place(foreLow.w, foreLow.h, 2) : none
  const tiles = most > 0 ? place(...small(TILE), 1) : none, near = most > 0 ? place(...small(TILE), 1) : none
  /** Una copia borrosa: a qué escala y con qué anchura de campana, en sus puntos. Van dos, para ir de una a otra. */
  const copy = (sigma: number): { k: number; s: number; a: Floor; b: Floor } => { const want = sigma * px; let k = 1; while (want / k > 3.2 && k < 64) k *= 2; return { k, s: Math.max(0.3, want / k), a: place(...small(k), 2), b: place(...small(k), 2) } }
  const edge = look.light && look.focus ? copy(EDGE) : null, soft = look.diffusion > 0 ? copy(SOFT) : null, wide = look.diffusion > 0 ? copy(WIDE) : null
  const dabs = look.brush > 0 ? place(w, h, 2) : null
  if (Math.max(n * 40, room * 4) > gpu.maxBuffer) throw new KultureError("unsupported", `La imagen, de ${w} × ${h}, es demasiado grande para darle el acabado en esta tarjeta.`, { path: "width", hint: "Hazla más pequeña, o por trozos con `crop`." })
  const buffer = (src: ArrayBufferView | ArrayBuffer, usage: number): any => {
    const bytes = src instanceof ArrayBuffer ? new Uint8Array(src) : new Uint8Array(src.buffer, src.byteOffset, src.byteLength), b = device.createBuffer({ size: bytes.length, usage, mappedAtCreation: true })
    new Uint8Array(b.getMappedRange()).set(bytes)
    b.unmap()
    owned.push(b)
    return b
  }
  const empty = (size: number, usage: number): any => { const b = device.createBuffer({ size: Math.max(16, size), usage }); owned.push(b); return b }
  try {
    const set = new ArrayBuffer(400), f = new Float32Array(set), u = new Uint32Array(set), row = (at: number, ...v: number[]): void => f.set(v, at * 4), spot = (at: number, a: number, b: number, c: number, d: number): void => u.set([a, b, c, d], at * 4)
    const { focus, haze, light, shade, air, grade } = look, seed = new Uint32Array(new Float32Array([p.time]).buffer)[0]
    spot(0, w, h, (p.behind ? 0 : CLEAR) | (focus ? FOCUS : 0) | (air?.screen ? SCREEN : 0) | (grade ? GRADE : 0), Math.imul(seed, 0x9e3779b1) >>> 0)
    row(1, ...p.whole, ...p.corner)
    row(2, focus?.near ?? 0, focus?.far ?? 3e38, focus?.fade ?? 1, blur)
    row(3, ...(p.behind?.top ?? [0, 0, 0]), most)
    row(4, ...(p.behind?.bottom ?? [0, 0, 0]), px)
    if (haze) (row(5, ...haze.color, haze.amount), row(6, haze.near, haze.far))
    f[26] = look.diffusion; f[27] = look.vignette
    if (light) (row(7, ...light.from, light.size, light.amount), row(8, ...light.color))
    f[35] = look.grain
    if (shade) (row(9, ...shade.from, shade.size, shade.amount), row(10, ...shade.color))
    f[43] = look.split * px
    if (air) (row(11, ...air.top, air.amount), row(12, ...air.bottom))
    f[51] = look.glow
    if (grade) (row(13, ...grade.shadows), row(14, ...grade.mids), row(15, ...grade.highs))
    if (air) f[55] = air.subject
    if (look.flare) { const q = look.flare; row(22, ...q.at, q.size, q.amount); row(23, ...q.color); row(24, q.rays, q.ghosts, q.turn) }
    f[95] = look.brush
    f[99] = look.vivid
    spot(16, back.at, backSoft.at, backSoft.w, backSoft.h)
    spot(17, fore.at, foreSoft.at, foreSoft.w, foreSoft.h)
    if (edge) spot(18, edge.a.at, edge.a.w, edge.a.h, edge.k)
    if (soft && wide) (spot(19, soft.a.at, soft.a.w, soft.a.h, soft.k), spot(20, wide.a.at, wide.a.w, wide.a.h, wide.k))
    spot(21, backScale, foreScale, x0 | (y0 << 16), x1 | (y1 << 16))
    const pixels = empty(n * 4, U.STORAGE | U.COPY_SRC), tally = empty(16, U.STORAGE | U.COPY_SRC | U.COPY_DST), fixed = [buffer(set, U.UNIFORM), film, empty(n * 20, U.STORAGE), empty(room * 4, U.STORAGE), empty(n * 8, U.STORAGE), pixels, tally]
    // Primero se apuntan todas las pasadas, y luego se compilan juntas las que hagan falta
    const plan: { entry: string; from: Floor; to: Floor; scale: number; kind: number; reals: number[] }[] = [], step = (entry: string, to: Floor = whole, from: Floor = none, o: { scale?: number; kind?: number; reals?: number[] } = {}): void => void plan.push({ entry, from, to, scale: o.scale ?? 1, kind: o.kind ?? 0, reals: o.reals ?? [] })
    const fill = (): void => { for (let i = 1; i < floors.length; i++) step("push", floors[i], floors[i - 1]); for (let i = floors.length - 2; i >= 0; i--) step("pull", floors[i], floors[i + 1]) }
    const smear = (c: NonNullable<typeof edge>, kind: number): void => { step("thin", c.a, none, { scale: c.k, kind }); step("smear", c.b, c.a, { kind: 0, reals: [c.s] }); step("smear", c.a, c.b, { kind: 1, reals: [c.s] }) }
    step("sort")
    if (blur > 0) {
      fill()
      step("bokeh", back, whole, { reals: [backLow ? 2 * backScale : 0] })
      if (backLow) (step("thinBack", backLow, none, { scale: backScale }), step("bokeh", backSoft, backLow, { scale: backScale, kind: 1 }))
      step("stack")
      if (most > 0) {
        step("tiles", tiles); step("reachTiles", near, tiles)
        step("fore", fore, none, { kind: near.at, reals: [near.w] })
        if (foreLow) (step("thinFore", foreLow, none, { scale: foreScale }), step("fore", foreSoft, foreLow, { scale: foreScale, kind: near.at, reals: [near.w] }))
        step("uncover"); fill(); step("stack", whole, none, { kind: 1 })
      }
    }
    if (edge) smear(edge, 0)
    if (light || air) step("spill")
    if (dabs) (step("dab", dabs), step("lift", whole, dabs))
    if (look.flare) step("gauge")
    if (soft && wide) (smear(soft, 1), smear(wide, 1))
    if (look.glow > 0) {
      let last = 0
      while (last < 8 && Math.min(floors[last].w, floors[last].h) >= 8) last++
      step("hot", floors[0])
      for (let i = 1; i <= last; i++) step("shrink", floors[i], floors[i - 1])
      // En cada paso, cuatro quintos de la luz siguen hacia lo más ancho; de la imagen de partida no se suma nada
      for (let i = last - 1; i >= 0; i--) step("spread", floors[i], floors[i + 1], { reals: i ? [0.2, 0.8] : [0, 1] })
    }
    step("tone"); step("press")
    const names = [...new Set(plan.map((s) => s.entry))], made = new Map(await Promise.all(names.map(async (entry) => [entry, await compile(gpu, "acabado", code, entry, l.pipeline)] as const))), enc = device.createCommandEncoder()
    enc.clearBuffer(tally)
    for (const s of plan) {
      const b = new ArrayBuffer(48)
      new Uint32Array(b).set([s.from.at, s.from.w, s.from.h, s.to.at, s.to.w, s.to.h, s.scale, s.kind])
      new Float32Array(b).set(s.reals, 8)
      const pass = enc.beginComputePass(), all = [fixed[0], buffer(b, U.UNIFORM), ...fixed.slice(1)]
      pass.setPipeline(made.get(s.entry))
      pass.setBindGroup(0, device.createBindGroup({ layout: l.group, entries: all.map((x, binding) => ({ binding, resource: { buffer: x } })) }))
      pass.dispatchWorkgroups(Math.ceil(s.to.w / 8), Math.ceil(s.to.h / 8))
      pass.end()
    }
    const out = empty(n * 4 + 16, U.COPY_DST | U.MAP_READ)
    enc.copyBufferToBuffer(pixels, 0, out, 0, n * 4)
    enc.copyBufferToBuffer(tally, 0, out, n * 4, 16)
    device.queue.submit([enc.finish()])
    await out.mapAsync(gpu.mapRead)
    if (gpu.lost || gpu.error) {
      const why = gpu.lost ?? gpu.error
      gpu.error = null
      throw new KultureError("internal", `La tarjeta gráfica falló al dar el acabado: ${String(why).split("\n")[0]}`)
    }
    const bytes = new Uint8Array(out.getMappedRange().slice(0))
    let rgba = bytes.subarray(0, n * 4)
    if (p.inner) {
      rgba = new Uint8Array(iw * ih * 4)
      for (let y = 0; y < ih; y++) rgba.set(bytes.subarray(((y + y0) * w + x0) * 4, ((y + y0) * w + x1) * 4), y * iw * 4)
    }
    return { rgba, covered: new Uint32Array(bytes.buffer, n * 4, 1)[0] / 64 / (iw * ih) }
  } finally {
    for (const b of owned) b.destroy()
  }
}
