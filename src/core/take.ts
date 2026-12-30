// Una toma: la forma de una malla grabada fotograma a fotograma, con las mismas caras de principio a fin. Es lo que hace una tela en marcha (la manga de
// quien clava un piolet): cientos de miles de arrugas que van y vienen, que en unas pocas formas clave se quedarían en ondas. Se guarda en enteros, dos bytes por
// número, y entre dos fotogramas se va en línea recta: así se ve igual a 60, a cámara lenta y con el obturador abierto.

import { type Mat4, type Vec3, m4 } from "../math/vec.ts"
import type { Filmed } from "./flow.ts"

export type Take = {
  /** En qué segundo de la escena empieza y cuántos fotogramas lleva por segundo. Antes y después se queda como en el primero y en el último. */
  readonly start: number
  readonly fps: number
  /** De los enteros a metros, en el espacio de la malla: `lo` + n · `unit`. */
  readonly lo: Vec3
  readonly unit: number
  /** Tres enteros por vértice. */
  readonly frames: readonly Uint16Array[]
}

export function takeOf(frames: readonly ArrayLike<number>[], start: number, fps: number): Take {
  const lo: Vec3 = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity]
  for (const f of frames) for (let i = 0; i < f.length; i++) { const k = i % 3, v = f[i]; if (v < lo[k]) lo[k] = v; if (v > hi[k]) hi[k] = v }
  const unit = Math.max(1e-9, hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) / 65535
  return { start, fps, lo, unit, frames: frames.map((f) => { const out = new Uint16Array(f.length); for (let i = 0; i < f.length; i++) out[i] = Math.round((f[i] - lo[i % 3]) / unit); return out }) }
}
export const takeEnd = (t: Take): number => t.start + (t.frames.length - 1) / t.fps
/** Por qué fotograma va en un segundo de la escena, con decimales. */
export const nowIn = (t: Take, second: number): number => Math.max(0, Math.min(t.frames.length - 1, Math.round((second - t.start) * t.fps * 1e4) / 1e4))
/** Dónde está cada vértice en un fotograma, con decimales. */
export function takeAt({ frames, lo, unit }: Take, now: number): Float64Array {
  const i = Math.min(frames.length - 1, Math.floor(now)), u = now - i, a = frames[i], b = frames[Math.min(frames.length - 1, i + 1)], out = new Float64Array(a.length), [x, y, z] = lo
  for (let o = 0; o < a.length; o += 3) {
    out[o] = x + unit * (a[o] + (b[o] - a[o]) * u)
    out[o + 1] = y + unit * (a[o + 1] + (b[o + 1] - a[o + 1]) * u)
    out[o + 2] = z + unit * (a[o + 2] + (b[o + 2] - a[o + 2]) * u)
  }
  return out
}
/** La misma con una matriz ya metida en sus vértices. */
export const turnTake = (t: Take, m: Mat4): Take => takeOf(t.frames.map((_, i) => { const P = takeAt(t, i); for (let o = 0; o < P.length; o += 3) P.set(m4.point(m, [P[o], P[o + 1], P[o + 2]]), o); return P }), t.start, t.fps)
/** Como la película de un líquido, para quien solo sabe pasar fotogramas (el visor): todos con las caras de la malla. */
export function takeFilm(t: Take, { FO, FV, nf }: { readonly FO: ArrayLike<number>; readonly FV: ArrayLike<number>; readonly nf: number }): Filmed {
  const Q: number[] = []
  for (let f = 0; f < nf; f++) for (let c = FO[f] + 1; c + 1 < FO[f + 1]; c += 2) { const d = Math.min(c + 2, FO[f + 1] - 1); Q.push(FV[FO[f]], FV[c], FV[c + 1], FV[d]) }
  const quads = Uint32Array.from(Q)
  return { start: t.start, fps: t.fps, lo: t.lo, unit: t.unit, region: "cloth", rest: 0, frames: t.frames.map((P) => ({ P, Q: quads })) }
}

/** Como va en un archivo de texto: los números, en base 64. */
export const packedTake = (t: Take): unknown => ({ ...t, frames: t.frames.map((f) => Buffer.from(f.buffer, f.byteOffset, f.byteLength).toString("base64")) })
/** De un archivo, para una malla de `nv` vértices. null si no está bien. */
export function unpackedTake(raw: any, nv: number): Take | null {
  if (!raw || !Number.isFinite(raw.start) || !(raw.fps > 0) || !(raw.unit > 0) || !Array.isArray(raw.lo) || raw.lo.length !== 3 || !raw.lo.every(Number.isFinite) || !Array.isArray(raw.frames) || !raw.frames.length) return null
  const frames: Uint16Array[] = []
  for (const f of raw.frames) {
    const P = f instanceof Uint16Array ? f : typeof f === "string" ? new Uint16Array(Uint8Array.from(Buffer.from(f, "base64")).buffer) : null
    if (P?.length !== nv * 3) return null
    frames.push(P)
  }
  return { start: raw.start, fps: raw.fps, lo: raw.lo, unit: raw.unit, frames }
}
