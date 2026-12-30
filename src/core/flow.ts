// Una película de la forma, entera: lo que en cada instante es otra superficie (un líquido que cae, se junta y salpica) no cabe en formas
// clave, que solo mueven los mismos vértices. Cada fotograma lleva los suyos, en números enteros para que ocupe poco. Y la de un líquido que
// revienta en el aire no se guarda: se cuenta (fluid/splash.ts). Son siempre las mismas caras y se sabe dónde están en cualquier instante. Lo que vuela a
// miles (motes/motes.ts), igual.

import type { Vec3 } from "../math/vec.ts"
import { PolyMesh } from "../mesh/mesh.ts"
import type { Splash } from "../fluid/splash.ts"
import type { Motes } from "../motes/motes.ts"
import { lazily } from "./lazy.ts"

const splashLater = lazily(import.meta.url)<typeof import("../fluid/splash.ts")>("../fluid/splash.ts")
const motesLater = lazily(import.meta.url)<typeof import("../motes/motes.ts")>("../motes/motes.ts")

export type Frame = { /** Tres enteros por vértice. */ readonly P: Uint16Array; /** Cuatro vértices por cara; en un triángulo, el último repetido. */ readonly Q: Uint16Array | Uint32Array }
/**
 * Una que se cuenta: la receta, de qué segundo a cuál de la escena, y a qué paso corre su tiempo: [segundos desde que empieza, segundos de verdad
 * por cada uno de la escena], y entre uno y otro, a medio camino. `gone`: al acabar desaparece.
 */
type Telling = { readonly start: number; readonly end: number; readonly pace: readonly (readonly [number, number])[]; readonly gone?: true }
export type Told = Telling & ({ readonly splash: Splash } | { readonly motes: Motes })
export type Flow = Filmed | Told
export type Filmed = {
  readonly start: number
  readonly fps: number
  /** De los enteros a metros, en el espacio del objeto: `lo` + n · `unit`. */
  readonly lo: Vec3
  readonly unit: number
  readonly region: string
  readonly frames: readonly Frame[]
  /** El fotograma en que el líquido echa a moverse con su recipiente. Si es el primero, antes de empezar ya se ve, quieto. */
  readonly rest?: number
  /** Si lleva varios materiales: qué cuadros van con cada uno, seguidos: [desde cuál, cuántos, la ranura]. */
  readonly groups?: readonly (readonly [number, number, number])[]
}

/** Guarda unas superficies como película. Las caras, de tres o cuatro lados. */
export function flowOf(meshes: readonly PolyMesh[], { start, fps, region, rest }: { start: number; fps: number; region: string; rest?: number }): Filmed {
  const late = rest === undefined ? {} : { rest }
  const lo: Vec3 = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity]
  for (const m of meshes) for (let i = 0; i < m.P.length; i++) (lo[i % 3] = Math.min(lo[i % 3], m.P[i])), (hi[i % 3] = Math.max(hi[i % 3], m.P[i]))
  if (!Number.isFinite(lo[0])) return { start, fps, lo: [0, 0, 0], unit: 1, region, ...late, frames: meshes.map(() => ({ P: new Uint16Array(0), Q: new Uint16Array(0) })) }
  const unit = Math.max(1e-9, hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) / 65535
  // El mismo dibujo muchas veces seguidas (un líquido en reposo) se guarda una
  const drawn = new Map<PolyMesh, Frame>()
  return { start, fps, lo, unit, region, ...late, frames: meshes.map((m) => {
    const known = drawn.get(m)
    if (known) return known
    const Q = m.nv > 65535 ? new Uint32Array(m.nf * 4) : new Uint16Array(m.nf * 4)
    for (let f = 0; f < m.nf; f++) { const v = m.face(f); for (let c = 0; c < 4; c++) Q[f * 4 + c] = v[Math.min(c, v.length - 1)] }
    const made = { P: Uint16Array.from(m.P, (v, i) => Math.round((v - lo[i % 3]) / unit)), Q }
    drawn.set(m, made)
    return made
  }) }
}

const made = new WeakMap<Frame, PolyMesh>()
/** La superficie de un fotograma. */
export function frameMesh(flow: Filmed, i: number): PolyMesh {
  const f = flow.frames[i]
  let m = made.get(f)
  if (m) return m
  const FO = [0], FV: number[] = [], n = f.Q.length / 4
  for (let q = 0; q < n; q++) { const o = q * 4; FV.push(f.Q[o], f.Q[o + 1], f.Q[o + 2]); if (f.Q[o + 3] !== f.Q[o + 2]) FV.push(f.Q[o + 3]); FO.push(FV.length) }
  m = new PolyMesh(Array.from(f.P, (v, k) => flow.lo[k % 3] + v * flow.unit), FO, FV, new Array(n).fill(1), new Array(n).fill(0), ["", flow.region])
  made.set(f, m)
  return m
}
export const isTold = (flow: Flow): flow is Told => "splash" in flow || "motes" in flow
/** Cada cuántos segundos vuelve a empezar, si no para nunca. */
export const rounds = (flow: Flow): number => ("motes" in flow && flow.motes.loop ? flow.end - flow.start : 0)
/** Qué fotograma toca en un instante; −1 si aún no ha empezado. Al acabar se queda en el último. */
export function frameAt(flow: Flow, t: number): number {
  const lap = rounds(flow)
  if (lap && isTold(flow)) { const { fps, count } = steps(flow); return Math.round((((((t - flow.start) % lap) + lap) % lap)) * fps) % count }
  if (t < flow.start - 1e-9) return !isTold(flow) && flow.rest === 0 ? 0 : -1
  const { fps, count } = isTold(flow) ? steps(flow) : { fps: flow.fps, count: flow.frames.length }
  return Math.min(count - 1, Math.round((t - flow.start) * fps))
}
export const flowEnd = (flow: Flow): number => (isTold(flow) ? flow.end : flow.start + (flow.frames.length - 1) / flow.fps)
/** La superficie de una que se cuenta. Antes de empezar está como empieza: con el obturador abierto no viene de ningún otro sitio. `held`: de unas partículas, las que hay en ese otro instante. */
export function toldMesh(flow: Told, t: number, held = t): PolyMesh {
  const at = (t: number): number => passed(flow.pace, Math.max(0, (rounds(flow) ? t : Math.min(t, flow.end)) - flow.start)), real = at(t)
  return "motes" in flow ? motesLater().meshAt(motesLater().planOf(flow.motes), real, held === t ? real : at(held)) : splashLater().meshAt(splashLater().planOf(flow.splash), real)
}
/** Cómo se ve fuera del tiempo: en su mejor momento. En un archivo no va: sale de la receta. */
export function toldStill(flow: Told): PolyMesh {
  if ("motes" in flow) { const plan = motesLater().planOf(flow.motes); return motesLater().meshAt(plan, plan.best) }
  const plan = splashLater().planOf(flow.splash)
  return splashLater().meshAt(plan, plan.best)
}
/** Los segundos de verdad que han pasado a los `t` de empezar. */
export function passed(pace: Told["pace"], t: number): number {
  let sum = 0
  for (let i = 0; i < pace.length; i++) {
    const [a, r] = pace[i], [b, q] = pace[i + 1] ?? [Infinity, r], w = Math.min(t, b) - a
    if (w <= 0) break
    sum += w * (r + ((q - r) * w) / (2 * (b - a)))
  }
  return sum
}
/** Lo contrario: a cuántos segundos de empezar han pasado `real` de verdad. */
export function sceneTime(pace: Told["pace"], real: number): number {
  let a = 0, b = 1e-3
  while (passed(pace, b) < real && b < 1e6) b *= 2
  for (let i = 0; i < 60; i++) { const m = (a + b) / 2; if (passed(pace, m) < real) a = m; else b = m }
  return b
}

/** Lo más que ocupa la película de una que se cuenta, para quien solo sabe pasar fotogramas (el visor). */
const MOST = 40e6, MOST_MOTES = 16e6
/** Cuántos fotogramas se le hacen, y a qué paso. */
function steps(flow: Told): { fps: number; count: number } {
  if ("motes" in flow) {
    // Mejor menos partículas que a tirones: con las que quepan a veinte fotogramas por segundo
    const long = Math.max(1e-6, flow.end - flow.start), count = Math.max(8, Math.min(600, Math.round(long * 24) + (rounds(flow) ? 0 : 1)))
    return { count, fps: (rounds(flow) ? count : count - 1) / long }
  }
  const count = Math.max(8, Math.min(Math.round((flow.end - flow.start) * 30) + 1, Math.floor(MOST / (6 * splashLater().planOf(flow.splash).nv))))
  return { count, fps: (count - 1) / Math.max(1e-6, flow.end - flow.start) }
}
/** Una que se cuenta, fotograma a fotograma: todos con las mismas caras. */
export function filmed(flow: Flow): Filmed {
  if (!isTold(flow)) return flow
  if ("motes" in flow) return motesFilm(flow, flow.motes)
  const { fps, count } = steps(flow), plan = splashLater().planOf(flow.splash), P = Array.from({ length: count }, (_, i) => Float32Array.from(splashLater().meshAt(plan, passed(flow.pace, i / fps)).P)), lo: Vec3 = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity]
  for (const l of P) for (let i = 0; i < l.length; i++) (lo[i % 3] = Math.min(lo[i % 3], l[i])), (hi[i % 3] = Math.max(hi[i % 3], l[i]))
  const unit = Math.max(1e-9, hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) / 65535, n = plan.FV.length / 3, Q = new Uint32Array(n * 4)
  for (let f = 0; f < n; f++) (Q[f * 4] = plan.FV[f * 3]), (Q[f * 4 + 1] = plan.FV[f * 3 + 1]), (Q[f * 4 + 2] = Q[f * 4 + 3] = plan.FV[f * 3 + 2])
  return { start: flow.start, fps, lo, unit, region: "surface", frames: P.map((l) => ({ P: Uint16Array.from(l, (v, i) => Math.round((v - lo[i % 3]) / unit)), Q })) }
}
/** Las partículas, para el visor: las que quepan, con sus caras juntas por materiales. */
function motesFilm(flow: Told, m: Motes): Filmed {
  const { fps, count } = steps(flow), plan = motesLater().fewer(motesLater().planOf(m), Math.floor(MOST_MOTES / (6 * count))), P = Array.from({ length: count }, (_, i) => motesLater().meshAt(plan, passed(flow.pace, i / fps)).P), lo: Vec3 = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity]
  for (const l of P) for (let i = 0; i < l.length; i++) (lo[i % 3] = Math.min(lo[i % 3], l[i])), (hi[i % 3] = Math.max(hi[i % 3], l[i]))
  const unit = Math.max(1e-9, hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) / 65535, { FM, FV } = plan, by = Uint32Array.from(FM, (_, f) => f).sort((a, b) => FM[a] - FM[b] || a - b), Q = new Uint32Array(FM.length * 4), groups: [number, number, number][] = []
  by.forEach((f, q) => {
    for (let c = 0; c < 4; c++) Q[q * 4 + c] = FV[f * 3 + Math.min(c, 2)]
    const last = groups.at(-1)
    if (last && last[2] === FM[f]) last[1]++
    else groups.push([q, 1, FM[f]])
  })
  return { start: flow.start, fps, lo, unit, region: "surface", groups, frames: P.map((l) => ({ P: Uint16Array.from(l, (v, i) => Math.round((v - lo[i % 3]) / unit)), Q })) }
}

/** Como va en un archivo de texto: los números, en base 64. */
export const packed = (flow: Flow): unknown => (isTold(flow) ? ("motes" in flow ? { ...flow, motes: motesLater().packedMotes(flow.motes) } : flow) : { ...flow, frames: flow.frames.map(({ P, Q }) => ({ p: text(P), q: text(Q), ...(Q instanceof Uint32Array ? { wide: true } : {}) })) })
const text = (a: Uint16Array | Uint32Array): string => Buffer.from(a.buffer, a.byteOffset, a.byteLength).toString("base64")
/** De un archivo. null si no está bien. */
export function unpacked(raw: any): Flow | null {
  if (raw?.splash || raw?.motes) return told(raw)
  if (!raw || typeof raw.start !== "number" || !(raw.fps > 0) || !(raw.unit > 0) || !Array.isArray(raw.lo) || raw.lo.length !== 3 || !Array.isArray(raw.frames) || !raw.frames.length) return null
  const frames: Frame[] = []
  for (const f of raw.frames) {
    // En un proyecto a granel los números vienen tal cual
    if (f?.P instanceof Uint16Array && (f.Q instanceof Uint16Array || f.Q instanceof Uint32Array)) {
      if (f.P.length % 3 || f.Q.length % 4) return null
      for (const v of f.Q) if (v >= f.P.length / 3) return null
      frames.push({ P: f.P, Q: f.Q })
      continue
    }
    if (typeof f?.p !== "string" || typeof f.q !== "string") return null
    const p = Uint8Array.from(Buffer.from(f.p, "base64")), q = Uint8Array.from(Buffer.from(f.q, "base64"))
    if (p.length % 6 || q.length % (f.wide ? 16 : 8)) return null
    const P = new Uint16Array(p.buffer), Q = f.wide ? new Uint32Array(q.buffer) : new Uint16Array(q.buffer)
    for (const v of Q) if (v >= P.length / 3) return null
    frames.push({ P, Q })
  }
  return { start: raw.start, fps: raw.fps, lo: raw.lo, unit: raw.unit, region: String(raw.region ?? "surface"), ...(Number.isInteger(raw.rest) ? { rest: raw.rest } : {}), frames }
}
/** La receta de un archivo: con todos sus números, y dentro de lo que se puede contar. */
function told({ start, end, pace, gone, splash: s, motes }: any): Told | null {
  const n = (v: unknown, a: number, b: number): boolean => typeof v === "number" && v >= a && v <= b, dir = (v: unknown): boolean => Array.isArray(v) && v.length === 3 && v.every((x) => n(x, -1e3, 1e3))
  const when = n(start, 0, 1e6) && n(end, start, 1e6) && Array.isArray(pace) && pace.length > 0 && pace.length < 65 && pace.every((p: unknown, i: number) => Array.isArray(p) && p.length === 2 && n(p[0], i ? pace[i - 1][0] + 1e-9 : 0, i ? 1e6 : 0) && n(p[1], 1e-4, 1e3))
  if (when && motes) { const m = motesLater().unpackedMotes(motes); return m && { start, end, pace, ...(gone ? { gone: true as const } : {}), motes: m } }
  const ok = when && ["burst", "crown", "cut", "throw"].includes(s.how) && n(s.volume, 1e-9, 10) && n(s.radius, 1e-4, 10) && dir(s.dir) && dir(s.side) && dir(s.drift) && n(s.speed, 1e-2, 200) && n(s.pull, 1e-6, 1e-2) && n(s.thick, 0, 10) && Number.isInteger(s.seed) && n(s.detail, 0.1, 4) && typeof s.halves === "boolean" && (s.floor === null || n(s.floor, -1e4, 1e4))
  if (!ok) return null
  const { how, volume, radius, dir: d, side, speed, drift, halves, pull, thick, seed, detail, floor } = s
  return { start, end, pace, ...(gone ? { gone: true as const } : {}), splash: { how, volume, radius, dir: d, side, speed, drift, halves, pull, thick, seed, detail, floor } }
}
