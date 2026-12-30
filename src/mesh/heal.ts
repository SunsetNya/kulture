// Reparar una malla rota: piezas que se pisan, una superficie que se mete en sí misma. Cada arreglo devuelve la misma malla si no hacía falta. Lo que no sale
// de las caras (las que no tienen área, las repetidas) está en cleanup.ts.

import { type Mat4, type Vec3, m4, v3 } from "../math/vec.ts"
import { solidVolume } from "./boolean.ts"
import { coplanarGroups, dissolveCollinear, mergeFaces } from "./cleanup.ts"
import { PolyMesh } from "./mesh.ts"
import { loose, part, shells, solids } from "./pieces.ts"
import { box } from "./primitives.ts"
import { lazily } from "../core/lazy.ts"

const graft = lazily(import.meta.url)<typeof import("./graft.ts")>("./graft.ts")
const tangle = lazily(import.meta.url)<typeof import("./tangle.ts")>("./tangle.ts")

export type Fused = { mesh: PolyMesh; /** Piezas que había y las que quedan. */ pieces: [number, number]; /** Cruces de la superficie consigo misma: los que había y los que quedan. */ knots: [number, number] }
/**
 * Funde lo que se atraviesa en una malla cerrada: las piezas sueltas entre sí y, donde se puede, la superficie consigo misma. Lo demás sale como estaba, con
 * las mismas caras: para eso cada una lleva por región su número mientras dura. Si no había nada que fundir, la misma malla.
 */
export function fuse(m: PolyMesh, smooth?: number): Fused {
  const s = shells(m), before = s?.count ?? 1, knotted = (x: PolyMesh): number => tangle().tangleOf(x).spots.length
  let mesh = new PolyMesh(m.P, m.FO, m.FV, Int32Array.from({ length: m.nf }, (_, f) => f + 1), m.FM, ["", ...Array.from({ length: m.nf }, (_, f) => `${f}`)], m.soft)
  const list = s ? solids(m, s) : []
  if (list.length > 1) mesh = graft().combine("union", list.map((faces, i) => ({ name: `pieza ${i + 1}`, mesh: part(mesh, faces), smooth }))).mesh
  const first = knotted(mesh), united = loose(mesh).count
  if (!first && united === before) return { mesh: m, pieces: [before, before], knots: [0, 0] }
  let now = first
  for (let round = 0; now && round < 24; round++) {
    const better = untie(mesh, smooth)
    if (!better) break
    const left = knotted(better)
    if (left >= now) break
    mesh = better
    now = left
  }
  if (first && now === first && united === before) return { mesh: m, pieces: [before, before], knots: [first, now] }
  return { mesh: whole(mesh, m, s?.of), pieces: [before, loose(mesh).count], knots: [first, now] }
}
/** Vuelve a unir los trozos planos de cada cara de `was`, que llevan su número por región, y les devuelve su nombre. Donde dos piezas han quedado a ras, cada una con una sola cara, esas dos también son una. */
function whole(m: PolyMesh, was: PolyMesh, piece?: Int32Array): PolyMesh {
  const number = Int32Array.from(m.regions, (r) => (r === "" ? -1 : +r)), src = Int32Array.from(m.FR, (r) => number[r]), all = (x: PolyMesh): Uint8Array => new Uint8Array(x.nf).fill(1), one = mergeFaces(m, coplanarGroups(m, all(m), 0.01)), from = (f: number): number => src[one.from?.[f] ?? f], { mesh: x } = one
  const named = new PolyMesh(x.P, x.FO, x.FV, Int32Array.from({ length: x.nf }, (_, f) => (from(f) < 0 ? 0 : was.FR[from(f)])), x.FM, was.regions, x.soft)
  if (!piece) return dissolveCollinear(named).mesh
  const group = coplanarGroups(named, all(named), 0.01), seen = new Map<string, number>(), split = new Set<number>()
  for (let f = 0; f < named.nf; f++) { const key = `${group[f]}:${piece[from(f)]}`, old = seen.get(key); if (old === undefined) seen.set(key, from(f)); else if (old !== from(f)) split.add(group[f]) }
  return dissolveCollinear(mergeFaces(named, group.map((g) => (split.has(g) ? -1 : g))).mesh).mesh
}

/**
 * Deshace un cruce de una superficie consigo misma. Alrededor de él se recorta un trozo: ahí dentro lo que se cruza son dos piezas sueltas, que solo se unen
 * lejos, y dos piezas sueltas sí se saben fundir. Después se vuelve a pegar en su sitio.
 */
function untie(m: PolyMesh, smooth?: number): PolyMesh | null {
  const { min, max } = m.bbox(), size = v3.dist(min, max)
  for (const s of tangle().tangleOf(m).spots.slice(0, 4)) for (const extra of [0.02, 0.05, 0.12, 0.25]) {
    const half = [0, 1, 2].map((k) => (s.max[k] - s.min[k]) / 2 + extra * size * (1 + 0.07 * k)) as Vec3, at = v3.lerp(s.min, s.max, 0.5), place: Mat4 = m4.translation(at), cube = { name: "trozo", mesh: box(v3.scale(half, 2)), matrix: place }, base = { name: "malla", mesh: m, smooth }
    try {
      const inside = graft().combine("intersect", [base, cube]).mesh, { of, count } = loose(inside)
      if (count < 2) continue
      const groups: number[][] = Array.from({ length: count }, () => [])
      for (let f = 0; f < inside.nf; f++) groups[of[f]].push(f)
      const joined = graft().combine("union", groups.map((l, i) => ({ name: `trozo ${i}`, mesh: part(inside, l), smooth }))).mesh, outside = graft().combine("difference", [base, cube]).mesh
      const both = outside.nf ? graft().combine("union", [{ name: "resto", mesh: outside, smooth }, { name: "trozo", mesh: joined, smooth }]).mesh : joined, was = solidVolume(m), now = both.volume()
      // Lo que se comparte deja de contar dos veces: tiene que ocupar algo menos, no la mitad
      if (both.nf && was !== null && now > 0.3 * was && now < was * (1 + 1e-9) && tangle().tangleOf(both).spots.length < tangle().tangleOf(m).spots.length) return both
    } catch { /* con otro tamaño de trozo puede salir */ }
  }
  return null
}
