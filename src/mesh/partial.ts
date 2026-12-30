// Lo que un modificador hace a medias o por partes: cuánto manda en cada punto, una onda que recorre la superficie, y una malla que va apareciendo trozo a trozo.

import { type Vec3, v3 } from "../math/vec.ts"
import type { Layer } from "../tex/types.ts"
import { maskAtVertices } from "./displace.ts"
import * as edit from "./edit.ts"
import { type PolyMesh, trianglesOf } from "./mesh.ts"

type Mask = Layer["mask"]
type Axis = 0 | 1 | 2
/** Lo que vale una máscara en cada punto de una malla. `frame`: de la malla al espacio donde se lee. */
export const weightsOn = (m: PolyMesh, mask: Mask, frame: number[] | undefined): Float64Array => maskAtVertices({ id: "", mesh: m, tri: trianglesOf(m, 30), smooth: 30, toTex: (frame ?? IDENTITY) as never }, mask, edit.vertexNormals(m)).values
const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]

/** Entre una malla y la misma ya cambiada: `strength` en todas partes y, si se da, lo que valga la máscara en cada punto. */
export function between(from: PolyMesh, to: PolyMesh, strength: number, weights: Float64Array | null): PolyMesh {
  if (strength === 1 && !weights) return to
  const A = from.P, B = to.P, P = new Float64Array(A.length)
  for (let i = 0; i < P.length; i++) P[i] = A[i] + (B[i] - A[i]) * strength * (weights ? weights[(i / 3) | 0] : 1)
  return to.withPositions(P)
}

export type Wave = {
  /** De la cresta al punto de reposo, y de una cresta a la siguiente, en metros. */
  readonly height: number
  readonly length: number
  /** Cuántas ondas han pasado: al subir, avanzan. */
  readonly phase: number
  /** Hacia dónde avanzan las crestas; con `center`, en círculos desde ahí. */
  readonly axis: Axis
  readonly center?: Vec3
  /** Hacia dónde sube la superficie; sin él, hacia donde mire cada punto. */
  readonly push?: Vec3
  /** En cuántos metros desde el centro (o desde donde empieza la pieza) se va apagando hasta no notarse. */
  readonly fade?: number
  /** Lo picudas que son: 0, redondas como un seno; 1, crestas afiladas y valles anchos. */
  readonly peak?: number
}
/** Una onda que recorre la malla. */
export function waved(m: PolyMesh, w: Wave): PolyMesh {
  const P = new Float64Array(m.P), N = w.push ? null : edit.vertexNormals(m), up = w.push && v3.norm(w.push), k = (2 * Math.PI) / w.length, start = w.center ? 0 : m.bbox().min[w.axis], peak = w.peak ?? 0
  // En círculos, la distancia se cuenta en el plano que no mira hacia donde sube
  const flat = [0, 1, 2].filter((i) => !up || Math.abs(up[i]) < 0.999)
  for (let v = 0; v < m.nv; v++) {
    const o = v * 3, s = w.center ? Math.sqrt(flat.reduce((n, i) => n + (m.P[o + i] - w.center![i]) ** 2, 0)) : m.P[o + w.axis] - start
    const live = w.fade === undefined ? 1 : Math.max(0, 1 - s / w.fade), c = Math.cos(k * s - 2 * Math.PI * w.phase)
    // Una potencia de lo que sube por encima del valle afila la cresta sin mover la altura
    const h = w.height * live * live * (3 - 2 * live) * (peak ? 2 * ((c + 1) / 2) ** (1 + 3 * peak) - 1 : c)
    for (let i = 0; i < 3; i++) P[o + i] += h * (up ? up[i] : N![o + i])
  }
  return m.withPositions(P)
}

/** Las piezas sueltas de una malla: a cuál es cada cara. */
function pieces(m: PolyMesh): { of: Int32Array; n: number } {
  const up = Int32Array.from({ length: m.nv }, (_, i) => i), top = (i: number): number => { while (up[i] !== i) i = up[i] = up[up[i]]; return i }
  for (let f = 0; f < m.nf; f++) for (let c = m.FO[f] + 1; c < m.FO[f + 1]; c++) { const a = top(m.FV[m.FO[f]]), b = top(m.FV[c]); if (a !== b) up[b] = a }
  const ids = new Map<number, number>(), of = new Int32Array(m.nf)
  for (let f = 0; f < m.nf; f++) { const r = top(m.FV[m.FO[f]]); let i = ids.get(r); if (i === undefined) ids.set(r, (i = ids.size)); of[f] = i }
  return { of, n: ids.size }
}
/** Un número al azar, siempre el mismo para el mismo sitio. */
const dice = (i: number, seed: number): number => { let h = Math.imul(i ^ Math.imul(seed + 1, 0x27d4eb2f), 0x9e3779b1); h = Math.imul(h ^ (h >>> 15), 0x85ebca6b); h ^= h >>> 13; return (h >>> 0) / 0xffffffff }

export type Build = { readonly shown: number; readonly order: "x" | "y" | "z" | "-x" | "-y" | "-z" | "random" | "index" | "mask"; readonly by: "faces" | "pieces"; readonly seed: number; readonly mask?: Mask }
/** En qué puesto sale cada cara, y cuántos hay. De la misma malla y el mismo orden, una vez: al animarlo solo cambia hasta cuál se llega. */
const ranks = new WeakMap<PolyMesh, { key: string; of: Int32Array; n: number }>()
function rankOf(m: PolyMesh, b: Build, frame?: number[]): { of: Int32Array; n: number } {
  const id = JSON.stringify([b.order, b.by, b.seed, b.mask, frame]), had = ranks.get(m)
  if (had?.key === id) return had
  const group = b.by === "pieces" ? pieces(m) : null, n = group ? group.n : m.nf, sum = new Float64Array(n), count = new Float64Array(n), axis = "xyz".indexOf(b.order[b.order.length - 1]), sign = b.order[0] === "-" ? -1 : 1, W = b.order === "mask" && b.mask !== undefined ? weightsOn(m, b.mask, frame) : null
  for (let f = 0; f < m.nf; f++) {
    const g = group ? group.of[f] : f
    for (let c = m.FO[f]; c < m.FO[f + 1]; c++) { const v = m.FV[c]; sum[g] += W ? W[v] : b.order === "random" || b.order === "index" ? 0 : sign * m.P[v * 3 + axis]; count[g]++ }
  }
  const at = Array.from({ length: n }, (_, i) => i), key = b.order === "random" ? at.map((i) => dice(i, b.seed)) : b.order === "index" ? at : at.map((i) => sum[i] / count[i])
  at.sort((p, q) => key[p] - key[q] || p - q)
  const rank = new Int32Array(n), of = new Int32Array(m.nf)
  at.forEach((g, i) => (rank[g] = i))
  for (let f = 0; f < m.nf; f++) of[f] = rank[group ? group.of[f] : f]
  const out = { key: id, of, n }
  ranks.set(m, out)
  return out
}
/** Qué caras hay ya cuando va por `shown`. */
export function builtFaces(m: PolyMesh, b: Build, frame?: number[]): Uint8Array {
  if (b.shown >= 1 || b.shown <= 0) return new Uint8Array(m.nf).fill(b.shown > 0 ? 1 : 0)
  const { of, n } = rankOf(m, b, frame), much = Math.round(b.shown * n), keep = new Uint8Array(m.nf)
  for (let f = 0; f < m.nf; f++) keep[f] = of[f] < much ? 1 : 0
  return keep
}
