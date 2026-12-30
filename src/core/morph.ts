// Formas clave: gestos de una cara, un bíceps que se hincha, una tela que se infla. Cada una guarda cuánto se mueve cada
// vértice desde la forma neutra, que es la malla base y no se toca; lo que se ve es la neutra más cada forma por su peso.

import { type Mat4, type Vec3, m4 } from "../math/vec.ts"
import { PolyMesh, trianglesOf } from "../mesh/mesh.ts"
import { Probe } from "../query/probe.ts"
import { type BonePose, type Pose, qrot } from "../rig/rig.ts"
import { derived } from "./attic.ts"
import { type Take, takeAt } from "./take.ts"

/** El peso lo pone un hueso: 0 cuando se ha doblado `from` grados desde su reposo y 1 cuando se ha doblado `to`. */
export type Drive = { readonly bone: string; readonly from: number; readonly to: number }
/** Una lista de números; las largas, una vez en el documento, en memoria compartida (core/share.ts). */
export type Numbers = readonly number[] | Int32Array | Float64Array
/** Los vértices que se mueven (`at`) y cuánto (`d`, tres números cada uno), en el espacio de la malla. */
export type Morph = {
  readonly at: Numbers; readonly d: Numbers; readonly drive?: Drive
  /** La prenda que tapa esta piel: mientras la lleve puesta y se vea, se aparta. */
  readonly worn?: string
  /**
   * El peso que de verdad lleva depende de otra forma, a la que se suma: un párpado que se cierra. `cap`: no pasa de 1. `between`: nada en los
   * extremos y todo a medio camino (rodea el ojo en vez de atravesarlo). `rest`: lo que le falte a esa. `open`: solo mientras esa no está.
   */
  readonly with?: { readonly of: string; readonly how: "cap" | "between" | "rest" | "open" }
}
export type Morphs = {
  /** La malla neutra con la que casan los números de vértice. */
  readonly mesh: PolyMesh
  readonly keys: { readonly [name: string]: Morph }
  /** Pesos distintos de 0. */
  readonly on: { readonly [name: string]: number }
  /** Una tela en marcha: dónde está cada vértice en cada fotograma (core/take.ts), y por cuál va; en el documento, sin decir, por ninguno. Las claves se suman encima. */
  readonly take?: Take
  readonly now?: number
}

/** Diferencia entre dos mallas con las mismas caras. Lo que no llega a una millonésima del tamaño no cuenta. */
export function morphBetween(neutral: PolyMesh, moved: PolyMesh): Morph {
  const at: number[] = [], d: number[] = [], b = neutral.bbox(), eps = 1e-6 * Math.max(1e-9, b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2])
  for (let v = 0; v < neutral.nv; v++) {
    const x = moved.P[v * 3] - neutral.P[v * 3], y = moved.P[v * 3 + 1] - neutral.P[v * 3 + 1], z = moved.P[v * 3 + 2] - neutral.P[v * 3 + 2]
    if (Math.abs(x) <= eps && Math.abs(y) <= eps && Math.abs(z) <= eps) continue
    at.push(v)
    d.push(x, y, z)
  }
  return { at, d }
}

/** Los pesos con los que se calcula la forma: los puestos, con los que dependen de otro al día. Así un parpadeo sumado a unos ojos entornados no se pasa de cerrado. */
export function settledOn({ keys, on }: Pick<Morphs, "keys" | "on">): Morphs["on"] {
  let out: { [k: string]: number } | null = null
  for (const [k, { with: tie }] of Object.entries(keys)) {
    if (!tie) continue
    const w = on[k] ?? 0, u = Math.max(0, Math.min(1, on[tie.of] ?? 0)), x = tie.how === "cap" ? Math.min(1, w) : tie.how === "between" ? 4 * u * (1 - u) : tie.how === "rest" && w > 0 ? Math.max(0, w - u) : w * (1 - u)
    if (x !== w) (out ??= { ...on })[k] = x
  }
  return out ?? on
}

type Made = { keys: Morphs["keys"]; on: string; take: Take | null; out: PolyMesh }
const made = derived<PolyMesh, Made[]>()
/** La malla neutra con sus formas puestas. Las últimas se guardan: una animación vuelve a pasar por las mismas. */
export function morphed(neutral: PolyMesh, m: Pick<Morphs, "keys" | "on" | "take" | "now">): PolyMesh {
  const live = Object.entries(settledOn(m)).filter(([k, w]) => w !== 0 && m.keys[k]?.at.length)
  const take = m.take && m.now !== undefined ? m.take : null
  if (!live.length && !take) return neutral
  const on = JSON.stringify(take ? [m.now, live] : live)
  let list = made.get(neutral)
  if (!list) made.set(neutral, (list = []))
  let hit = list.find((x) => x.keys === m.keys && x.on === on && x.take === take)
  if (!hit) {
    const P = take ? takeAt(take, m.now!) : neutral.P.slice()
    for (const [k, w] of live) {
      const { at, d } = m.keys[k]
      for (let i = 0; i < at.length; i++) for (let c = 0; c < 3; c++) P[at[i] * 3 + c] += w * d[i * 3 + c]
    }
    if (list.length >= Math.min(32, Math.max(3, 5e6 / P.length))) list.shift()
    list.push((hit = { keys: m.keys, on, take, out: neutral.withPositions(P) }))
  }
  return hit.out
}

/** ¿Hay alguna forma puesta ahora mismo? */
export const anyOn = (m: Morphs): boolean => (!!m.take && m.now !== undefined) || Object.entries(m.on).some(([k, w]) => w !== 0 && !!m.keys[k]?.at.length)

/** Pesos sin los ceros ni los de formas que no existen. */
export const cleanOn = (keys: Morphs["keys"], on: Morphs["on"]): Morphs["on"] => Object.fromEntries(Object.entries(on).filter(([k, w]) => w !== 0 && keys[k]))

/** Las formas de una malla que ya lleva dentro la matriz `m` (los vértices siguen siendo los mismos). */
export const turnMorphs = (keys: Morphs["keys"], m: Mat4): Morphs["keys"] =>
  Object.fromEntries(Object.entries(keys).map(([k, key]) => {
    const d = new Array<number>(key.d.length)
    for (let i = 0; i < key.d.length; i += 3) [d[i], d[i + 1], d[i + 2]] = m4.dir(m, [key.d[i], key.d[i + 1], key.d[i + 2]])
    return [k, { ...key, d }]
  }))

/**
 * Pasa unas formas a otra malla que ocupa (más o menos) el mismo sitio: tras subdividir, extruir o reducir caras. Un vértice
 * que sigue donde estaba se lleva lo suyo; uno nuevo, lo que se mueve la superficie en el punto más cercano.
 */
export function carryMorphs(from: PolyMesh, keys: Morphs["keys"], to: PolyMesh, warp: (p: Vec3) => Vec3 = (p) => p): Morphs["keys"] {
  const names = Object.keys(keys)
  if (!names.length || !from.nf) return {}
  const b = from.bbox(), q = 1e6 / (Math.max(b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]) || 1)
  const spot = (p: ArrayLike<number>, i: number) => `${Math.round(p[i] * q)},${Math.round(p[i + 1] * q)},${Math.round(p[i + 2] * q)}`
  // Dos vértices en el mismo sitio (los labios cerrados) se distinguen por el orden en que venían
  const spots = new Map<string, number[]>()
  for (let v = 0; v < from.nv; v++) {
    const k = spot(from.P, v * 3), l = spots.get(k)
    if (l) l.push(v)
    else spots.set(k, [v])
  }
  const tri = trianglesOf(from, 180)
  let probe: Probe | null = null
  // De qué vértices viejos sale cada nuevo, y con cuánto de cada uno
  const src = new Int32Array(to.nv * 3), part = new Float64Array(to.nv * 3), used = new Map<string, number>()
  for (let v = 0; v < to.nv; v++) {
    const p = warp(to.vert(v)), k = spot(p, 0), same = spots.get(k)
    if (same) {
      const n = used.get(k) ?? 0
      used.set(k, n + 1)
      src[v * 3] = same[Math.min(n, same.length - 1)]
      part[v * 3] = 1
      continue
    }
    probe ??= new Probe(tri.positions, tri.normals)
    const hit = probe.nearest(p)!
    for (let c = 0; c < 3; c++) (src[v * 3 + c] = tri.triVert[hit.tri * 3 + c]), (part[v * 3 + c] = c === 0 ? 1 - hit.u - hit.v : c === 1 ? hit.u : hit.v)
  }
  const out: { [k: string]: Morph } = {}
  for (const name of names) {
    const key = keys[name], full = new Float64Array(from.nv * 3), at: number[] = [], d: number[] = []
    key.at.forEach((v, i) => full.set(key.d.slice(i * 3, i * 3 + 3), v * 3))
    for (let v = 0; v < to.nv; v++) {
      const m = [0, 0, 0]
      for (let c = 0; c < 3; c++) if (part[v * 3 + c]) for (let e = 0; e < 3; e++) m[e] += part[v * 3 + c] * full[src[v * 3 + c] * 3 + e]
      if (Math.abs(m[0]) + Math.abs(m[1]) + Math.abs(m[2]) > 1 / q) at.push(v), d.push(...m)
    }
    out[name] = { ...key, at, d }
  }
  return out
}

/** Cuántos grados se ha doblado un hueso desde su reposo, sin contar lo que gira sobre su propio eje. */
export function bendOf(p: BonePose | undefined): number {
  if (!p?.q) return 0
  const y = qrot(p.q, [0, 1, 0])[1]
  return (Math.acos(Math.max(-1, Math.min(1, y))) * 180) / Math.PI
}

/** Los pesos con esta pose: los que manda un hueso, puestos al día. Devuelve los mismos si nada cambia. */
export function drivenBy(m: Morphs, pose: Pose): Morphs {
  let on: { [k: string]: number } | null = null
  for (const [k, { drive }] of Object.entries(m.keys)) {
    if (!drive) continue
    const x = Math.max(0, Math.min(1, (bendOf(pose[drive.bone]) - drive.from) / (drive.to - drive.from))), w = Math.round(x * x * (3 - 2 * x) * 1e6) / 1e6
    if ((m.on[k] ?? 0) !== w) (on ??= { ...m.on })[k] = w
  }
  return on ? { ...m, on: cleanOn(m.keys, on) } : m
}
