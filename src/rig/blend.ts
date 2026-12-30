// Varias animaciones a la vez en un esqueleto: van una encima de otra, y cada una se funde con lo de debajo según lo que mande,
// en todo el cuerpo o solo en unos huesos (saludar mientras anda). Con los gestos pasa igual.

import { type Bone, type Pose, QI, blendBone, blendPoses, qmul, qnorm, qslerp } from "./rig.ts"

/** Los pesos de las formas clave de cada malla. */
export type Faces = { readonly [mesh: string]: { readonly [name: string]: number } }
/** Una animación en un instante: su pose, sus gestos y cuánto manda. `bones`: solo en esos. */
export type Voice = { readonly pose: Pose; readonly faces: Faces; readonly weight: number; readonly bones: ReadonlySet<string> | null; /** Se suma en vez de tapar. */ readonly adds?: boolean }

/** La pose que sale de fundirlas sobre la de partida. */
export function mixPoses(base: Pose, voices: readonly Voice[]): Pose {
  let pose = base
  for (const { pose: p, weight, bones, adds } of voices) {
    if (adds) {
      const out = { ...pose }
      for (const [b, { q, t }] of Object.entries(p)) {
        if (bones && !bones.has(b)) continue
        if (q) out[b] = { ...out[b], q: qnorm(qmul(pose[b]?.q ?? QI, qslerp(QI, q, weight))) }
        // Lo que se corre también se suma: la cadera de quien cambia el peso de pierna
        if (t) { const was = pose[b]?.t ?? [0, 0, 0]; out[b] = { ...out[b], t: [was[0] + t[0] * weight, was[1] + t[1] * weight, was[2] + t[2] * weight] } }
      }
      pose = out
      continue
    }
    if (!bones) {
      pose = weight >= 1 ? p : blendPoses(pose, p, weight)
      continue
    }
    const out = { ...pose }
    for (const b of bones) if (pose[b] || p[b]) out[b] = blendBone(pose[b], p[b], weight)
    pose = out
  }
  return pose
}

/** Los gestos que salen de fundirlas. `rest`: los de partida de una malla. */
export function mixFaces(voices: readonly Voice[], rest: (mesh: string) => { readonly [name: string]: number }): Faces {
  const out: { [mesh: string]: { readonly [name: string]: number } } = {}
  for (const { faces, weight, adds } of voices) for (const [mesh, said] of Object.entries(faces)) {
    if (adds) {
      const now = out[mesh] ?? rest(mesh)
      out[mesh] = { ...now, ...Object.fromEntries(Object.entries(said).map(([k, w]) => [k, (now[k] ?? 0) + w * weight])) }
      continue
    }
    if (weight >= 1) {
      out[mesh] = said
      continue
    }
    const now = out[mesh] ?? rest(mesh)
    out[mesh] = Object.fromEntries([...new Set([...Object.keys(now), ...Object.keys(said)])].map((k) => [k, (now[k] ?? 0) + ((said[k] ?? 0) - (now[k] ?? 0)) * weight]))
  }
  return out
}

/** Lo que pone en un hueso la pose de partida y lo que pone cada animación. Suma 1. */
export function sharesOf(voices: readonly Pick<Voice, "weight" | "bones" | "adds">[], bone: string): { base: number; each: number[] } {
  let base = 1
  const each = new Array<number>(voices.length)
  for (let k = voices.length - 1; k >= 0; k--) {
    const { weight, bones, adds } = voices[k]
    base -= each[k] = !adds && (!bones || bones.has(bone)) ? base * weight : 0
  }
  return { base, each }
}

const branches = new WeakMap<readonly Bone[], Map<string, ReadonlySet<string>>>()
/** Esos huesos y todo lo que cuelga de ellos. */
export function branchOf(bones: readonly Bone[], names: readonly string[]): ReadonlySet<string> {
  let mine = branches.get(bones)
  if (!mine) branches.set(bones, (mine = new Map()))
  const key = names.join("\n")
  let out = mine.get(key)
  if (!out) {
    // Cada padre va antes que sus hijos
    const all = new Set(names)
    for (const b of bones) if (b.parent !== null && all.has(b.parent)) all.add(b.name)
    mine.set(key, (out = all))
  }
  return out
}
