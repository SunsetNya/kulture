// Lo que queda de un humo o un fuego simulado: de cada fotograma, cuánto humo y cuánto calor hay en la caja que ocupa, comprimido. Va dentro del documento,
// en la receta de su volumen (VolumeDef.film), y quien lo mira abre solo los dos fotogramas entre los que cae.

import type { Vec3 } from "../math/vec.ts"
import { zstdCompress, zstdCompressSync, zstdDecompressSync, constants } from "../core/zip.ts"

/** Un fotograma: dónde empieza en `data` y cuánto ocupa, y qué trozo de la rejilla lleva (de qué celda, y cuántas). Sin celdas, no hay nada. */
export type GasFrame = { readonly at: number; readonly bytes: number; readonly lo: Vec3; readonly n: Vec3; readonly hot: boolean }
export type GasFilm = {
  /** En qué segundo de la escena empieza y cuántos van por segundo. */
  readonly start: number
  readonly fps: number
  /** true: al acabar vuelve a empezar, sin que se note. */
  readonly loop: boolean
  /** Celdas de la caja entera. */
  readonly cells: Vec3
  /** Metros de humo del más denso que se cruzan en su parte espesa: con esto se sabe cuánto tapa. */
  readonly deep: number
  /** Metros de llama con los que brilla lo que se pide (`glow.strength`). */
  readonly span: number
  /** El fotograma que mejor lo enseña. */
  readonly best: number
  readonly frames: readonly GasFrame[]
  /** Los fotogramas uno detrás de otro: el humo de sus celdas (la raíz, de 0 a 255) y, si `hot`, el calor (en centésimas). */
  readonly data: Uint8Array
}
/** Lo que hay en un momento: el trozo de rejilla que ocupa, con su humo y su calor. */
export type GasNow = { readonly lo: Vec3; readonly n: Vec3; readonly smoke: Uint8Array; readonly heat: Uint8Array | null }

/** Por debajo de esto no se ve nada: humo (en raíz) y calor. Guardarlo era un tercio de lo que ocupaba. */
const FAINT = 5, COLD = 16
const LIGHT = { params: { [constants.ZSTD_c_compressionLevel]: 1 } }
/** De una rejilla entera (dos bytes por celda, humo y calor), el trozo donde hay algo: primero el humo y después, si quema, el calor. */
function cropped(raw: Uint8Array, cells: Vec3, warmth: boolean): { lo: Vec3; n: Vec3; hot: boolean; out: Uint8Array } {
  const [nx, ny, nz] = cells, words = new Uint16Array(raw.buffer, raw.byteOffset, nx * ny * nz), lo = [nx, ny, nz], hi = [-1, -1, -1]
  let hot = false
  for (let z = 0, i = 0; z < nz; z++) for (let y = 0; y < ny; y++) {
    let a = -1, b = -1
    for (let x = 0; x < nx; x++, i++) {
      const w = words[i]
      if (!w) continue
      const warm = warmth && w >> 8 >= COLD
      if (!warm && (w & 255) < FAINT) continue
      hot ||= warm
      if (a < 0) a = x
      b = x
    }
    if (a < 0) continue
    if (a < lo[0]) lo[0] = a
    if (b > hi[0]) hi[0] = b
    if (y < lo[1]) lo[1] = y
    if (y > hi[1]) hi[1] = y
    if (z < lo[2]) lo[2] = z
    hi[2] = z
  }
  if (hi[0] < 0) return { lo: [0, 0, 0], n: [0, 0, 0], hot: false, out: new Uint8Array(0) }
  // Una celda más por cada lado: que acabe en nada, y no cortado
  const from = lo.map((v) => Math.max(0, v - 1)) as Vec3, n = hi.map((v, c) => Math.min(cells[c] - 1, v + 1) - from[c] + 1) as Vec3, count = n[0] * n[1] * n[2], out = new Uint8Array(count * (hot ? 2 : 1))
  for (let z = 0, o = 0; z < n[2]; z++) for (let y = 0; y < n[1]; y++) {
    const row = from[0] + nx * (from[1] + y + ny * (from[2] + z))
    for (let x = 0; x < n[0]; x++, o++) {
      const w = words[row + x]
      if ((w & 255) >= FAINT) out[o] = w & 255
      if (hot && w >> 8 >= COLD) out[count + o] = w >> 8
    }
  }
  return { lo: from, n, hot, out }
}
/** Lo mismo que un GasReel, de una vez: fotogramas que ya están hechos. */
export function filmed(raws: readonly Uint8Array[], cells: Vec3, warmth: boolean): Pick<GasFilm, "frames" | "data"> {
  const all = raws.map((raw) => { const { out, ...f } = cropped(raw, cells, warmth); return { ...f, bytes: out.length ? new Uint8Array(zstdCompressSync(out, LIGHT)) : out } }), data = new Uint8Array(new SharedArrayBuffer(all.reduce((n, f) => n + f.bytes.length, 0)))
  let at = 0
  return { frames: all.map(({ bytes, ...f }) => { data.set(bytes, at); at += bytes.length; return { at: at - bytes.length, bytes: bytes.length, ...f } }), data }
}
/** Va juntando los fotogramas de una simulación según salen. */
export class GasReel {
  private readonly cells: Vec3
  private readonly warm: boolean
  private readonly jobs: Promise<{ lo: Vec3; n: Vec3; hot: boolean; bytes: Uint8Array }>[] = []
  /** `warm`: si hace falta el calor, porque brilla. */
  constructor(cells: Vec3, warm = true) { this.cells = cells; this.warm = warm }
  /** `raw`: dos bytes por celda, humo y calor. */
  add(raw: Uint8Array): void {
    const f = cropped(raw, this.cells, this.warm)
    this.jobs.push(f.out.length ? zstdCompress(f.out, LIGHT).then((bytes) => ({ lo: f.lo, n: f.n, hot: f.hot, bytes })) : Promise.resolve({ lo: f.lo, n: f.n, hot: f.hot, bytes: f.out }))
  }
  /** Cuántos quedan por comprimir: que no se junten todos en la memoria. */
  async settle(): Promise<void> { await Promise.all(this.jobs) }
  async done(): Promise<Pick<GasFilm, "frames" | "data">> {
    const all = await Promise.all(this.jobs), data = new Uint8Array(new SharedArrayBuffer(all.reduce((n, f) => n + f.bytes.length, 0)))
    let at = 0
    const frames = all.map(({ bytes, ...f }) => { data.set(bytes, at); at += bytes.length; return { at: at - bytes.length, bytes: bytes.length, ...f } })
    return { frames, data }
  }
}

const EMPTY: GasNow = { lo: [0, 0, 0], n: [0, 0, 0], smoke: new Uint8Array(0), heat: null }
/** Los últimos abiertos: al rodar, cada fotograma pide el de antes y el de después. */
const open: { film: GasFilm; i: number; made: GasNow }[] = []
export function frameOf(film: GasFilm, i: number): GasNow {
  const f = film.frames[i]
  if (!f?.bytes) return EMPTY
  const k = open.findIndex((x) => x.i === i && x.film.data === film.data)
  if (k >= 0) return open[k].made
  // zstd no lee de memoria compartida
  const raw = new Uint8Array(zstdDecompressSync(film.data.slice(f.at, f.at + f.bytes))), count = f.n[0] * f.n[1] * f.n[2], made: GasNow = { lo: f.lo, n: f.n, smoke: raw.subarray(0, count), heat: f.hot ? raw.subarray(count, 2 * count) : null }
  open.push({ film, i, made })
  if (open.length > 6) open.shift()
  return made
}

/** Entre qué dos fotogramas cae un segundo de la escena, y cuánto del segundo; null si aún no ha empezado o ya se ha acabado. */
export function between(film: GasFilm, t: number): { i: number; j: number; w: number } | null {
  const last = film.frames.length - 1, count = film.frames.length
  let u = (t - film.start) * film.fps
  if (u < -1e-6) return null
  if (film.loop) { u = Math.max(0, u) % count; const i = Math.min(last, Math.floor(u)); return { i, j: (i + 1) % count, w: u - i } }
  if (u > last + 0.5) return null
  u = Math.min(last, Math.max(0, u))
  const i = Math.floor(u + 1e-6)
  return { i, j: Math.min(last, i + 1), w: Math.max(0, u - i) }
}
/** En una que da la vuelta, el mismo momento de la primera: dos instantes que se ven igual son el mismo. */
export const lapped = (film: GasFilm, t: number): number => { const lap = film.frames.length / film.fps, u = t - film.start; return film.loop && u >= lap - 1e-9 ? film.start + Math.max(0, u - lap * Math.floor(u / lap + 1e-9)) : t }
/** Lo que hay en un segundo de la escena: a medio camino entre dos fotogramas, si cae entre ellos. */
export function gasAt(film: GasFilm, t: number): GasNow {
  const at = between(film, t)
  if (!at) return EMPTY
  const a = frameOf(film, at.i)
  if (at.w < 0.02) return a
  const b = frameOf(film, at.j)
  if (at.w > 0.98) return b
  return mixed(a, b, at.w)
}
const SQUARE = Float32Array.from({ length: 256 }, (_, i) => i * i)
/** Dos momentos mezclados, en la caja que hace falta para los dos. */
export function mixed(a: GasNow, b: GasNow, w: number): GasNow {
  if (!a.smoke.length && !b.smoke.length) return EMPTY
  const both = [a, b].filter((g) => g.smoke.length), lo = [0, 1, 2].map((c) => Math.min(...both.map((g) => g.lo[c]))) as Vec3, n = [0, 1, 2].map((c) => Math.max(...both.map((g) => g.lo[c] + g.n[c])) - lo[c]) as Vec3, count = n[0] * n[1] * n[2]
  const sum = new Float32Array(count), warm = a.heat || b.heat ? new Float32Array(count) : null
  for (const [g, k] of [[a, 1 - w], [b, w]] as const) for (let z = 0, i = 0; z < g.n[2]; z++) for (let y = 0; y < g.n[1]; y++) {
    let o = g.lo[0] - lo[0] + n[0] * (g.lo[1] - lo[1] + y + n[1] * (g.lo[2] - lo[2] + z))
    for (let x = 0; x < g.n[0]; x++, i++, o++) { sum[o] += k * SQUARE[g.smoke[i]]; if (g.heat) warm![o] += k * g.heat[i] }
  }
  const smoke = new Uint8Array(count), heat = warm && new Uint8Array(count)
  for (let i = 0; i < count; i++) { if (sum[i]) smoke[i] = Math.sqrt(sum[i]) + 0.5; if (heat) heat[i] = warm![i] + 0.5 }
  return { lo, n, smoke, heat }
}
export const filmEnd = (film: GasFilm): number => film.start + (film.loop ? 0 : (film.frames.length - 1) / film.fps)

/** Como va en un archivo de texto. */
export const packedFilm = (film: GasFilm): unknown => ({ ...film, data: Buffer.from(film.data.buffer, film.data.byteOffset, film.data.byteLength).toString("base64") })
/** De un archivo, ya con sus bytes. null si no está bien. */
export function unpackedFilm(raw: any): GasFilm | null {
  const three = (v: any, least: number): boolean => Array.isArray(v) && v.length === 3 && v.every((x) => Number.isInteger(x) && x >= least && x <= 4096)
  if (!raw || !(raw.start >= 0) || !(raw.fps > 0) || !(raw.deep >= 0) || !(raw.span > 0) || !three(raw.cells, 1) || !Array.isArray(raw.frames) || !raw.frames.length || !Number.isInteger(raw.best) || !raw.frames[raw.best]) return null
  const from = typeof raw.data === "string" ? Buffer.from(raw.data, "base64") : raw.data
  if (!(from instanceof Uint8Array)) return null
  for (const f of raw.frames) if (!f || !three(f.lo, 0) || !three(f.n, 0) || !Number.isInteger(f.at) || !Number.isInteger(f.bytes) || f.at < 0 || f.bytes < 0 || f.at + f.bytes > from.length || f.lo.some((v: number, c: number) => v + f.n[c] > raw.cells[c]) || (f.bytes > 0) !== f.n.every((v: number) => v > 0)) return null
  const data = from.buffer instanceof SharedArrayBuffer ? from : new Uint8Array(new SharedArrayBuffer(from.length))
  if (data !== from) data.set(from)
  return { start: raw.start, fps: raw.fps, loop: !!raw.loop, cells: raw.cells, deep: raw.deep, span: raw.span, best: raw.best, frames: raw.frames.map((f: any) => ({ at: f.at, bytes: f.bytes, lo: f.lo, n: f.n, hot: !!f.hot })), data }
}
