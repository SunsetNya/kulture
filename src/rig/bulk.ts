// Lo que ocupa un cuerpo: los puntos de su piel, para saber dónde acaba al sentarse, al tumbarse o al arrodillarse. Lo que cuelga (una falda, los
// faldones de un abrigo, una melena) no cuenta: nadie se sienta más alto por llevar falda. Se distingue en que va atado a un hueso que le queda lejos
// habiendo otro más cerca, o en que hay otra capa del cuerpo mucho más adentro. Se mira una vez por personaje; posarlo después son milésimas.

import { type Shared, withMidways } from "./midway.ts"
import { type Mat4, type Vec3, m4, v3 } from "../math/vec.ts"
import { type Obj, type State, isShown, midwaysOf, neutralMesh } from "../core/doc.ts"
import type { PolyMesh } from "../mesh/mesh.ts"
import { skinnedBy } from "./bind.ts"
import type { Body } from "./gait.ts"
import { type Pose, type RigDef, skinMatrices, tall } from "./rig.ts"

/** Puntos en reposo, en el espacio del esqueleto, con sus cuatro huesos y sus pesos. */
export type Bulk = { readonly n: number; readonly P: Float64Array; readonly idx: Uint16Array; readonly w: Float32Array; /** Cómo se doblan de verdad (rig/midway.ts): sus pesos entre huesos y pasos, y de qué punto a qué punto va cada malla. */ readonly flex: { readonly idx: Uint16Array; readonly w: Float32Array; readonly runs: readonly { readonly from: number; readonly to: number; readonly of: Shared | null }[] }; /** Las mallas que le cuelgan del tronco sin doblarse con las piernas: una falda atada a la cadera. */ readonly drapes: readonly string[] }
/** Puntos que se miran como mucho: de una malla muy fina, uno de cada tantos. */
const MOST = 24000, RINGS = 6, SECTORS = 12

/** De qué pieza suelta es cada vértice. */
function shellsOf(m: PolyMesh): Int32Array {
  const up = Int32Array.from({ length: m.nv }, (_, i) => i), root = (v: number): number => { while (up[v] !== v) v = up[v] = up[up[v]]; return v }
  for (let f = 0; f < m.nf; f++) for (let i = m.FO[f] + 1; i < m.FO[f + 1]; i++) up[root(m.FV[i])] = root(m.FV[m.FO[f]])
  return up.map((_, v) => root(v))
}

const known = new WeakMap<RigDef["bones"], { of: readonly unknown[]; out: Bulk }>()
/** Lo que ocupa un personaje. Vacío, si solo son huesos. */
export function bulkOf(state: State, o: Obj & { rig: RigDef }, body: Body): Bulk {
  const { bones } = o.rig, meshes = skinnedBy(state, o.id).filter((m) => m.skin && isShown(state, m) && !m.tags.includes("strands")), of = meshes.flatMap((m) => [m.mesh, m.modifiers, m.skin!.w, m.skin!.idx]), hit = known.get(bones)
  if (hit && hit.of.length === of.length && hit.of.every((x, i) => x === of[i])) return hit.out
  const size = tall(o.rig), index = new Map(bones.map((b, i) => [b.name, i])), main = [body.root, ...body.spine, ...body.neck, ...[...body.legs, ...body.arms].flatMap((l) => [l.top, l.low, ...(l.end ? [l.end] : [])])].map((n) => bones[index.get(n)!])
  const all = meshes.map((m) => ({ mesh: neutralMesh(m), skin: m.skin!, of: m.skin!.mode === "rigid" ? null : midwaysOf(m) })).filter((x) => x.skin.n === x.mesh.nv), step = Math.max(1, Math.ceil(all.reduce((s, x) => s + x.mesh.nv, 0) / MOST))
  // Lo que hay de un punto al eje de un hueso: a mano, que son miles de puntos por veinte huesos
  const axes = (list: readonly { head: Vec3; tail: Vec3 }[]): Float64Array => Float64Array.from(list.flatMap(({ head, tail }) => { const d = v3.sub(tail, head); return [...head, ...d, v3.dot(d, d) || 1] })), A = axes(main), B = axes(bones), off: Vec3 = [0, 0, 0]
  let along = 0
  const far2 = (L: Float64Array, k: number, x: number, y: number, z: number): number => {
    const o = k * 7, px = x - L[o], py = y - L[o + 1], pz = z - L[o + 2], u = Math.min(1, Math.max(0, (px * L[o + 3] + py * L[o + 4] + pz * L[o + 5]) / L[o + 6]))
    along = u
    off[0] = px - u * L[o + 3]
    off[1] = py - u * L[o + 4]
    off[2] = pz - u * L[o + 5]
    return off[0] * off[0] + off[1] * off[1] + off[2] * off[2]
  }
  // De qué hueso del cuerpo cuelga cada uno: los de una falda o un faldón, de la cadera
  const named = new Set(main.map((b) => b.name)), owner = bones.map((b) => { let x: typeof b | undefined = b; while (x && !named.has(x.name) && x.parent !== null) x = bones[index.get(x.parent)!]; return x ? index.get(x.name)! : -1 }), extra = bones.map((b) => !named.has(b.name))
  const trunk = new Set([body.root, ...body.spine].map((n) => index.get(n)!)), hip = main[0].head[2] - 0.05 * size
  type Spot = { p: Vec3; sk: number; v: number; shell: number; far: boolean; low: boolean; d: number; bin: number }
  const spots: Spot[] = []
  let shells = 0
  for (const [k, { mesh, skin }] of all.entries()) {
    const shell = shellsOf(mesh)
    for (let v = 0; v < mesh.nv; v += step) {
      let most = v * 4
      for (let j = most + 1; j < v * 4 + 4; j++) if (skin.w[j] > skin.w[most]) most = j
      const p = m4.point(skin.bind as unknown as Mat4, mesh.vert(v))
      let near = 0, least = Infinity
      for (let i = 0; i < main.length; i++) { const x = far2(A, i, p[0], p[1], p[2]); if (x < least) (least = x), (near = i) }
      const own = Math.sqrt(far2(B, skin.idx[most], p[0], p[1], p[2])), d = Math.sqrt(far2(A, near, p[0], p[1], p[2])), u = along
      spots.push({ p, sk: k, v, shell: shells + shell[v], far: own > 1.35 * d + 0.012 * size || (extra[skin.idx[most]] && trunk.has(owner[skin.idx[most]]) && p[2] < hip), low: trunk.has(owner[skin.idx[most]]) && p[2] < hip, d, bin: (near * RINGS + Math.min(RINGS - 1, Math.floor(u * RINGS))) * SECTORS + Math.floor(((Math.atan2(off[1], off[0]) / (2 * Math.PI) + 1) % 1) * SECTORS) })
    }
    shells += mesh.nv
  }
  // Una pieza que en buena parte cuelga de un hueso lejano, entera fuera; de una que no, solo esos puntos
  const tally = new Map<number, { n: number; far: number; loose: number }>()
  for (const s of spots) { const t = tally.get(s.shell) ?? { n: 0, far: 0, loose: 0 }; t.n++; if (s.far) t.far++; tally.set(s.shell, t) }
  const hangs = (s: Spot): boolean => s.far || tally.get(s.shell)!.far > 0.15 * tally.get(s.shell)!.n
  // Y la que rodea de lejos a otra que va por dentro
  const inner = new Map<number, [shell: number, d: number][]>()
  for (const s of spots) if (!hangs(s)) { const l = inner.get(s.bin), mine = l?.find((x) => x[0] === s.shell); if (!l) inner.set(s.bin, [[s.shell, s.d]]); else if (!mine) l.push([s.shell, s.d]); else if (s.d < mine[1]) mine[1] = s.d }
  for (const s of spots) if (inner.get(s.bin)?.some(([shell, d]) => shell !== s.shell && s.d > 1.5 * d + 0.012 * size)) tally.get(s.shell)!.loose++
  const runs: { sk: number; from: number; to: number; of: Shared | null }[] = []
  const kept = spots.filter((s) => !hangs(s) && tally.get(s.shell)!.loose <= 0.25 * tally.get(s.shell)!.n), drapes = meshes.filter((m) => { const k = all.findIndex((x) => x.skin === m.skin), mine = spots.filter((s) => s.sk === k); return mine.filter((s) => s.far && s.low).length > 0.15 * mine.length }).map((m) => m.id), out: Bulk = { n: kept.length, P: new Float64Array(kept.length * 3), idx: new Uint16Array(kept.length * 4), w: new Float32Array(kept.length * 4), flex: { idx: new Uint16Array(kept.length * 4), w: new Float32Array(kept.length * 4), runs }, drapes }
  for (const [i, { p, sk, v }] of kept.entries()) { out.P.set(p, i * 3); for (let j = 0; j < 4; j++) (out.idx[i * 4 + j] = all[sk].skin.idx[v * 4 + j]), (out.w[i * 4 + j] = all[sk].skin.w[v * 4 + j]) }
  kept.forEach(({ sk, v }, i) => {
    const from = all[sk].of ?? all[sk].skin
    for (let j = 0; j < 4; j++) (out.flex.idx[i * 4 + j] = from.idx[v * 4 + j]), (out.flex.w[i * 4 + j] = from.w[v * 4 + j])
    const run = runs.at(-1)
    if (run?.sk === sk) run.to = i + 1
    else runs.push({ sk, from: i, to: i + 1, of: all[sk].of })
  })
  known.set(bones, { of, out })
  return out
}

/** Los puntos de un cuerpo en una pose, en su espacio. */
export function bulkAt({ n, P, flex: { idx, w, runs } }: Bulk, { bones }: RigDef, pose: Pose): Float64Array {
  const plain = skinMatrices(bones, pose), out = new Float64Array(n * 3), full = new Map<Shared, Float32Array>()
  for (const { from, to, of } of runs) {
  let M = plain
  if (of) { M = full.get(of) ?? withMidways(plain, of.bones, of.mid); full.set(of, M) }
  for (let v = from; v < to; v++) {
    const x = P[v * 3], y = P[v * 3 + 1], z = P[v * 3 + 2]
    let a = 0, b = 0, c = 0, sum = 0
    for (let j = v * 4; j < v * 4 + 4; j++) {
      const k = w[j], o = idx[j] * 16
      if (!(k > 0)) continue
      a += k * (M[o] * x + M[o + 4] * y + M[o + 8] * z + M[o + 12])
      b += k * (M[o + 1] * x + M[o + 5] * y + M[o + 9] * z + M[o + 13])
      c += k * (M[o + 2] * x + M[o + 6] * y + M[o + 10] * z + M[o + 14])
      sum += k
    }
    out[v * 3] = sum > 0 ? a / sum : x
    out[v * 3 + 1] = sum > 0 ? b / sum : y
    out[v * 3 + 2] = sum > 0 ? c / sum : z
  }
  }
  return out
}

/** Lo gordo que es un hueso de un cuerpo: lo que hay de su eje a la piel. `toward`: solo hacia ese lado, y lo más que hay. */
export function girthIn({ n, P, idx, w }: Bulk, rig: RigDef, bone: string, toward?: Vec3): number {
  const i = rig.bones.findIndex((x) => x.name === bone), { head, tail } = rig.bones[i], u = v3.norm(v3.sub(tail, head)), long = v3.dist(head, tail), all: number[] = []
  for (let v = 0; v < n; v++) for (let j = v * 4; j < v * 4 + 4; j++) if (idx[j] === i && w[j] > 0.7) {
    const d = v3.sub([P[v * 3], P[v * 3 + 1], P[v * 3 + 2]], head), x = v3.dot(d, u), off = v3.sub(d, v3.scale(u, x))
    if (toward ? x > 0 : x > 0.2 * long && x < 0.8 * long) all.push(toward ? v3.dot(off, toward) : v3.len(off))
  }
  return all.length > 8 ? all.sort((a, b) => a - b)[Math.floor((toward ? 0.985 : 0.7) * all.length)] : (toward ? 0.012 : 0.042) * tall(rig)
}
