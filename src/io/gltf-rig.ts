// Los esqueletos y las animaciones de un glTF, pasados a los de Kulture. Un archivo no dice de cada hueso más que un nodo con su sitio
// y su giro, cada programa a su manera; aquí un hueso va de su cabeza a su punta y sus giros se cuentan desde el reposo. La punta se
// saca de lo que cuelga de él o de los vértices que mueve, y el reposo, de las matrices con las que se vinculó la malla.
//
// Lo que deforma la malla es cuánto se ha movido cada hueso desde el reposo, y eso no depende de cómo se midan sus ejes: con ello se
// rehace la pose, y sale la misma malla.

import { trs } from "./glb-make.ts"
import { type Mat4, type Vec3, m4, v3 } from "../math/vec.ts"
import type { Take, Track as Taken } from "../core/motion.ts"
import { type Bone, type BonePose, type Clip, type Key, type Pose, type Quat, qconj, qfromAxes, qmul, qnorm, qrot, qslerp, restQuat, tall } from "../rig/rig.ts"
import { bodyOf } from "../rig/gait.ts"
import { type Limits, templateLimits } from "../rig/limits.ts"
import { christened } from "../rig/roles.ts"
import { type Track, thin } from "./glb-time.ts"

/** De Y arriba (glTF) a Z arriba. */
export const UP: Mat4 = [1, 0, 0, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1], DOWN: Mat4 = m4.invert(UP)

export type ModelRig = {
  readonly name: string
  /** Su sitio: el suelo por donde está de pie y, en grados alrededor de Z, lo que hay de mirar al frente (−Y) a mirar a donde mira. */
  readonly at: Vec3
  readonly yaw: number
  /** Sus huesos en ese espacio, en las unidades del archivo. */
  readonly bones: Bone[]
  /** Hasta dónde gira cada uno, si se sabe qué es. */
  readonly limits?: Limits
  readonly pose: Pose
  /** Las claves de los gestos dicen de qué malla son con su número en la lista de piezas. */
  readonly clips: { [name: string]: Clip }
}
/** Lo que hace falta saber del archivo. */
export type Tree = {
  readonly nodes: readonly any[]
  readonly skins: readonly any[]
  readonly animations: readonly any[]
  /** Los nodos que son huesos aunque no tiren de ninguna malla. */
  readonly limbs?: ReadonlySet<number>
  /** Los nodos de la escena, cada padre antes que sus hijos, y de quién cuelga cada uno. */
  readonly order: readonly number[]
  readonly above: ReadonlyMap<number, number>
  readonly world: readonly (Mat4 | undefined)[]
  /** Los números de un accesor. */
  readonly read: (accessor: number, size: number) => ArrayLike<number>
  readonly count: (accessor: number) => number
  /** De cuántos números es cada elemento. */
  readonly width: (accessor: number) => number
  readonly note: (s: string) => void
}
/** Un esqueleto a medio hacer: sus articulaciones (números de nodo) y dónde está cada una en reposo, en los ejes del archivo. */
export type Joints = { readonly list: readonly number[]; readonly slot: ReadonlyMap<number, number>; readonly up: readonly number[]; readonly rest: readonly Mat4[] }

const at = (m: Mat4): Vec3 => [m[12], m[13], m[14]]
const upright = (m: Mat4): Mat4 => m4.mul(m4.mul(UP, m), DOWN)
const sizeOf = (m: Mat4): number => Math.cbrt(Math.abs(m4.det3(m)))
/** Los nombres con que un programa marca dónde acaba el último hueso. */
const ENDS = /(^|[_.\-: ])(end|nub|tip|effector|null)([_.\-: ]*\d*)$|end$/i

const inverse = (tree: Tree, skin: any): Mat4[] => {
  const list: number[] = skin.joints ?? [], v = skin.inverseBindMatrices !== undefined ? tree.read(skin.inverseBindMatrices, 16) : null
  return list.map((_, k) => (v ? (Array.from({ length: 16 }, (_x, i) => v[k * 16 + i]) as unknown as Mat4) : m4.identity()))
}

/**
 * Un archivo que no dice qué es hueso: los nodos vacíos que forman un esqueleto. Una rama de tres o más sin nada que se vea en ella, y que gira por dos sitios al
 * menos o, si en el archivo no hay ninguna malla, que va en fila.
 */
export function bareBones(nodes: readonly any[], order: readonly number[], above: ReadonlyMap<number, number>, animations: readonly any[]): Set<number> {
  const out = new Set<number>(), kids = new Map<number, number[]>(), full = new Set<number>(), turns = new Set<number>(), moves = new Set<number>()
  for (const a of animations) for (const c of Array.isArray(a.channels) ? a.channels : []) { moves.add(c.target?.node); if (c.target?.path === "rotation") turns.add(c.target.node) }
  for (const i of order) { const p = above.get(i); if (p !== undefined) kids.set(p, [...(kids.get(p) ?? []), i]) }
  const empty = (i: number): boolean => nodes[i].mesh === undefined && nodes[i].camera === undefined && !nodes[i].extensions?.KHR_lights_punctual && !nodes[i].extensions?.EXT_mesh_gpu_instancing
  for (const i of [...order].reverse()) if (!empty(i) || (kids.get(i) ?? []).some((c) => full.has(c))) full.add(i)
  const some = nodes.some((n) => n?.mesh !== undefined), branch = (i: number): number[] => [i, ...(kids.get(i) ?? []).flatMap(branch)], deep = (i: number): number => 1 + Math.max(0, ...(kids.get(i) ?? []).map(deep))
  for (const i of order) {
    if (full.has(i) || (above.has(i) && !full.has(above.get(i)!))) continue
    // Lo de más arriba suele ser un envoltorio: quieto, en el origen y con una sola cosa dentro
    let top = i
    const still = (n: any): boolean => !n.matrix && !(n.translation ?? []).some((v: number) => Math.abs(v) > 1e-9)
    while (!moves.has(top) && still(nodes[top]) && kids.get(top)?.length === 1) top = kids.get(top)![0]
    const all = branch(top)
    if (all.length >= 3 && (all.filter((n) => turns.has(n)).length >= 2 || (!some && deep(top) >= 3))) for (const n of all) out.add(n)
  }
  return out
}

/** Las articulaciones de cada esqueleto. Los vínculos que comparten huesos, o cuyos huesos cuelgan unos de otros, son el mismo. */
export function jointsOf(tree: Tree): { rigs: Joints[]; rigOf: Map<any, number> } {
  const used = tree.order.filter((i) => tree.nodes[i].mesh !== undefined && tree.nodes[i].skin !== undefined).map((i) => ({ node: i, skin: tree.skins[tree.nodes[i].skin] })).filter((x) => Array.isArray(x.skin?.joints) && x.skin.joints.length)
  const boss = new Map<number, number>(), find = (x: number): number => { while (boss.get(x) !== x) x = boss.get(x)!; return x }, join = (a: number, b: number): void => void boss.set(find(a), find(b))
  // Un esqueleto sin malla (un movimiento suelto) cuenta si se mueve, o si en el archivo no hay nada más
  const moving = new Set(tree.animations.flatMap((a) => (Array.isArray(a.channels) ? a.channels : []).map((c: any) => c.target?.node))), spare = tree.skins.filter((s) => Array.isArray(s?.joints) && s.joints.length && !used.some((x) => x.skin === s) && (!tree.nodes.some((n) => n?.mesh !== undefined) || s.joints.some((j: number) => moving.has(j))))
  // Sin sus matrices no se sabe cómo estaba al atarse: vale como está
  const loose = spare.filter((s) => s.inverseBindMatrices !== undefined), plain = spare.flatMap((s) => (s.inverseBindMatrices === undefined ? (s.joints as number[]) : []))
  const list = [...new Set([...used.map((x) => x.skin), ...loose])]
  for (const s of list) for (const j of s.joints as number[]) if (tree.world[j]) boss.has(j) || boss.set(j, j)
  for (const j of [...(tree.limbs ?? []), ...plain]) if (tree.world[j]) boss.has(j) || boss.set(j, j)
  for (const s of list) { const own = (s.joints as number[]).filter((j) => boss.has(j)); own.forEach((j) => join(j, own[0])) }
  for (const j of boss.keys()) for (let a = tree.above.get(j); a !== undefined; a = tree.above.get(a)) if (boss.has(a)) { join(j, a); break }
  const groups = new Map<number, number[]>(), rigs: Joints[] = [], rigOf = new Map<any, number>()
  for (const i of tree.order) if (boss.has(i)) { const g = find(i); groups.has(g) ? groups.get(g)!.push(i) : groups.set(g, [i]) }
  for (const [g, own] of groups) {
    // Un hueso suelto sin nada que mover no es un esqueleto
    if (own.length < 2 && !list.some((s) => s.joints.includes(own[0]))) continue
    const slot = new Map(own.map((j, k) => [j, k])), up = own.map((j) => {
      for (let a = tree.above.get(j); a !== undefined; a = tree.above.get(a)) if (slot.has(a)) return slot.get(a)!
      return -1
    })
    const binds = list.filter((s) => s.joints.some((j: number) => boss.has(j) && find(j) === g)).map((s) => ({ of: new Map((s.joints as number[]).map((j, k) => [j, k])), inv: inverse(tree, s), mesh: used.find((x) => x.skin === s)?.node }))
    rigs.push({ list: own, slot, up, rest: restOf(tree, own, up, binds) })
    for (const s of list) if (s.joints.some((j: number) => slot.has(j))) rigOf.set(s, rigs.length - 1)
  }
  return { rigs, rigOf }
}

/**
 * Dónde está cada articulación en reposo. Las matrices del vínculo dicen dónde estaba cada una respecto a las demás al atar la malla;
 * la raíz se deja donde el archivo la tiene, o donde dice el vínculo si eso se parece igual de bien: un personaje que viene andando
 * no tiene la cadera girada en reposo.
 */
function restOf(tree: Tree, own: readonly number[], up: readonly number[], binds: readonly { of: Map<number, number>; inv: Mat4[]; mesh: number | undefined }[]): Mat4[] {
  const W = own.map((j) => tree.world[j]!), local = own.map((j, k): Mat4 => {
    if (up[k] < 0) return m4.identity()
    const p = own[up[k]], b = binds.find((x) => x.of.has(j) && x.of.has(p))
    return b ? m4.mul(b.inv[b.of.get(p)!], m4.invert(b.inv[b.of.get(j)!])) : m4.mul(m4.invert(W[up[k]]), W[k])
  })
  const root = own.map((_, k) => { let r = k; while (up[r] >= 0) r = up[r]; return r })
  const from = (r: number, base: Mat4): Mat4[] => { const out: Mat4[] = []; own.forEach((_, k) => root[k] === r && (out[k] = k === r ? base : m4.mul(out[up[k]], local[k]))); return out }
  const rest: Mat4[] = []
  for (const r of new Set(root)) {
    const here = from(r, W[r]), b = binds.find((x) => x.of.has(own[r])), size = Math.max(1e-9, ...own.flatMap((_, k) => (root[k] === r ? [v3.dist(at(W[k]), at(W[r]))] : [])))
    const off = (R: Mat4[]): number => { let s = 0, n = 0; R.forEach((m, k) => { s += v3.dist(at(m), at(W[k])); n++ }); return s / n / size }
    let best = here, far = off(here)
    if (b && far > 1e-3) {
      const bound = m4.invert(b.inv[b.of.get(own[r])!]), over = tree.above.get(own[r]), k = sizeOf(W[r])
      for (const B of [over === undefined ? m4.identity() : tree.world[over]!, m4.identity(), ...(b.mesh === undefined ? [] : [tree.world[b.mesh]!])]) {
        const R = from(r, m4.mul(B, bound)), d = off(R)
        if (Math.abs(sizeOf(R[r]) / k - 1) < 0.01 && d < 1.5 * off(here) + 0.05 && (best === here || d < far)) (best = R), (far = d)
      }
    }
    best.forEach((m, k) => (rest[k] = m))
  }
  return rest
}

/** Con qué matrices se lleva una malla a la postura de reposo, y qué articulación es cada una de las que nombra. */
export function toRest(tree: Tree, rig: Joints, skin: any): { mats: Mat4[]; slots: number[] } {
  const inv = inverse(tree, skin), slots = (skin.joints as number[]).map((j) => rig.slot.get(j) ?? -1)
  return { slots, mats: slots.map((s, k) => (s < 0 ? inv[k] : m4.mul(rig.rest[s], inv[k]))) }
}

/** Lo que una malla de un esqueleto cuenta de él: sus vértices en reposo, con Z arriba, y qué articulaciones los mueven. */
export type Flesh = { readonly P: ArrayLike<number>; readonly idx: ArrayLike<number>; readonly w: ArrayLike<number>; readonly part: number }

/** Un giro y un tamaño de una matriz; lo que tenga de torcida se pierde. */
function parted(m: Mat4): { q: Quat; s: number; skewed: boolean } {
  const x: Vec3 = [m[0], m[1], m[2]], y: Vec3 = [m[4], m[5], m[6]], z = v3.norm(v3.cross(x, y)), u = v3.norm(x), l = [v3.len(x), v3.len(y), v3.len([m[8], m[9], m[10]])]
  return { q: qfromAxes(u, v3.cross(z, u), z), s: sizeOf(m), skewed: Math.max(...l) > 1.02 * Math.min(...l) }
}

/** Los huesos, la pose y las animaciones de un esqueleto. `held`: las articulaciones de las que cuelga una pieza sin huesos. */
export function buildRig(tree: Tree, joints: Joints, flesh: readonly Flesh[], held: ReadonlySet<number>, name: string): { rig: ModelRig; bone: number[]; space: Mat4 } {
  const { list, up, rest } = joints, n = list.length, heads = rest.map((m) => m4.point(UP, at(m))), names = named(list.map((j, k) => String(tree.nodes[j].name ?? `hueso.${k + 1}`)))
  // Los vértices de los que cada articulación es la que más tira
  const mine: Vec3[][] = heads.map(() => []), some = heads.map(() => false)
  const lo: Vec3 = [Infinity, Infinity, Infinity], hi: Vec3 = [-Infinity, -Infinity, -Infinity]
  for (const f of flesh) for (let v = 0; v < f.P.length / 3; v++) {
    const p: Vec3 = [f.P[v * 3], f.P[v * 3 + 1], f.P[v * 3 + 2]]
    let most = v * 4
    for (let k = v * 4; k < v * 4 + 4; k++) { if (f.w[k] > 0.05) some[f.idx[k]] = true; if (f.w[k] > f.w[most]) most = k }
    mine[f.idx[most]].push(p)
    for (let a = 0; a < 3; a++) (lo[a] = Math.min(lo[a], p[a])), (hi[a] = Math.max(hi[a], p[a]))
  }
  // Un movimiento grabado no trae cuerpo: sus medidas son las de sus huesos
  if (!flesh.length) for (const h of heads) for (let a = 0; a < 3; a++) (lo[a] = Math.min(lo[a], h[a])), (hi[a] = Math.max(hi[a], h[a]))
  const size = Math.max(1e-9, v3.dist(lo, hi))
  const kids: number[][] = heads.map(() => [])
  up.forEach((p, k) => p >= 0 && kids[p].push(k))
  // Las marcas de «aquí acaba» no son huesos: dicen dónde está la punta del anterior
  const mark = new Set<number>()
  for (let k = n - 1; k >= 0; k--) if (up[k] >= 0 && !some[k] && !held.has(list[k]) && kids[k].every((c) => mark.has(c)) && (ENDS.test(names[k]) || (some[up[k]] && kids[up[k]].length === 1))) mark.add(k)
  const keep = list.map((_, k) => k).filter((k) => !mark.has(k)), below = heads.map(() => 1)
  for (let k = n - 1; k >= 0; k--) if (up[k] >= 0) below[up[k]] += below[k]
  const { side, middle: pivot } = lateral(heads, size), off = (p: Vec3): number => Math.abs(v3.dot(p, side) - pivot), aside = (k: number): number => Math.round(off(heads[k]) / (0.004 * size))
  const tails = heads.map((h, k): Vec3 => {
    const on = kids[k].filter((c) => v3.dist(heads[c], h) > 1e-3 * size), way = up[k] >= 0 ? v3.sub(h, heads[up[k]]) : null
    // En el tronco, hacia el que siga más por el medio (el cuello, no los hombros); si no, hacia el que siga más recto
    const next = on.length < 2 ? on : off(h) < 0.02 * size ? on.filter((c) => off(heads[c]) < 0.02 * size).sort((a, b) => aside(a) - aside(b) || below[b] - below[a]) : way && v3.len(way) > 1e-6 * size ? [...on].sort((a, b) => v3.dot(v3.norm(v3.sub(heads[b], h)), way) - v3.dot(v3.norm(v3.sub(heads[a], h)), way)) : on
    if (next.length) return heads[next[0]]
    // El último de su rama: hasta lo más lejano que mueve (la puntera, los dedos, la coronilla)
    if (mine[k].length > 3) {
      const most = Math.max(...mine[k].map((p) => v3.dist(p, h))), tips = mine[k].filter((p) => v3.dist(p, h) > 0.9 * most), end = v3.scale(tips.reduce((s, p) => v3.add(s, p), [0, 0, 0] as Vec3), 1 / tips.length)
      // Una cabeza con un cuerno a un lado sigue siendo la del medio
      const tip = off(h) < 0.02 * size ? v3.sub(end, v3.scale(side, v3.dot(v3.sub(end, h), side))) : end
      if (most > 5e-3 * size && v3.dist(tip, h) > 0.75 * most) return tip
      // Si eso queda por todos los lados, hacia donde hay más
      const mean = v3.scale(mine[k].reduce((s, p) => v3.add(s, v3.sub(p, h)), [0, 0, 0] as Vec3), 1 / mine[k].length), l = v3.len(mean)
      if (l > 5e-3 * size) { const u = v3.scale(mean, 1 / l); return v3.add(h, v3.scale(u, Math.max(...mine[k].map((p) => v3.dot(v3.sub(p, h), u))))) }
    }
    return v3.add(h, way && v3.len(way) > 1e-3 * size ? v3.scale(way, 0.5) : [0, 0, 0.05 * size])
  })

  // Dónde está de pie y hacia dónde mira
  const raw = keep.map((k): Bone => ({ name: names[k], parent: up[k] < 0 ? null : names[up[k]], head: heads[k], tail: tails[k] }))
  const first = keep.find((k) => up[k] < 0)!, over = tree.above.get(list[first]), home = m4.point(UP, over === undefined ? [0, 0, 0] : at(tree.world[over]!)), hips = heads[first]
  const [x, y] = Math.hypot(home[0] - (lo[0] + hi[0]) / 2, home[1] - (lo[1] + hi[1]) / 2) < 0.35 * size ? home : hips, origin: Vec3 = [x, y, Math.abs(home[2] - lo[2]) < 0.03 * size ? home[2] : lo[2]]
  const yaw = facing(raw, side, over === undefined ? null : tree.world[over]!), space = m4.mul(m4.translation(origin), m4.rotationEuler([0, 0, yaw])), into = m4.invert(space)
  const bones = christened(raw.map((b): Bone => ({ ...b, head: clean(m4.point(into, b.head), size), tail: clean(m4.point(into, b.tail), size) }))), legs = bodyOf({ bones, pose: {}, poses: {}, clips: {} })?.legs.length

  // Cuánto se ha movido cada hueso desde el reposo, y de ahí su giro, su sitio y su tamaño vistos desde su padre
  const slot = new Map(keep.map((k, i) => [k, i])), back = keep.map((k) => m4.mul(m4.invert(m4.mul(UP, rest[k])), space)), front = m4.mul(into, UP)
  const body = poser(bones, size), poseOf = (W: (j: number) => Mat4): Turned[] => body.poseOf(keep.map((k, i) => m4.mul(m4.mul(front, W(list[k])), back[i])))
  const chain = new Set(list)
  for (const j of list) for (let a = tree.above.get(j); a !== undefined && !chain.has(a); a = tree.above.get(a)) chain.add(a)
  const path = tree.order.filter((i) => chain.has(i)), clips: { [name: string]: Clip } = {}, idle: string[] = []
  for (const a of tree.animations) {
    const play = player(tree, a), moved = path.filter((i) => play.moves(i)), faces = flesh.filter((f) => play.weights(f.part))
    if (!moved.length && !faces.length) continue
    const times = play.times([...moved, ...faces.map((f) => -1 - f.part)])
    const all = times.map((t) => {
      const W = new Map<number, Mat4>()
      for (const i of path) { const p = tree.above.get(i), l = play.local(i, t); W.set(i, p === undefined || !W.has(p) ? (p === undefined ? l : m4.mul(tree.world[p]!, l)) : m4.mul(W.get(p)!, l)) }
      return poseOf((j) => W.get(j)!)
    })
    const on = faces.map((f) => times.map((t) => play.weightsAt(f.part, t)!))
    const { clip, idle: still } = clipOf(bones, body, times, all, play.length, faces.map((f, k) => ({ part: f.part, on: on[k] })))
    clips[play.name] = clip
    if (still) idle.push(play.name)
  }
  // Blender apunta a cada cosa las acciones de todas: la que no dobla ningún hueso no es la suya, y no va la primera, que es la que suena
  if (idle.length < Object.keys(clips).length) for (const k of idle) { const c = clips[k]; delete clips[k]; clips[k] = c }
  const pose = body.written(poseOf((j) => tree.world[j]!))
  if (body.skewed) tree.note(`Algún hueso de "${name}" se estira más por un lado que por otro, y aquí crece igual por todos: puede no quedar idéntico.`)
  const bone = list.map((_, k) => { let i = k; while (mark.has(i)) i = up[i]; return slot.get(i)! })
  return { rig: { name, at: origin, yaw, bones, pose, clips, ...(legs ? { limits: templateLimits(legs === 2 ? "biped" : "quadruped", bones) } : {}) }, bone, space }
}

/** Cómo está un hueso visto desde su padre: su giro, lo que se ha corrido y lo que ha crecido. */
type Turned = { q: Quat; t: Vec3; s: number }
export type Poser = { readonly poseOf: (moved: readonly Mat4[]) => Turned[]; readonly written: (at: readonly Turned[]) => Pose; readonly size: number; readonly skewed: boolean }
/** Pasa a posturas lo que se ha movido cada hueso desde su reposo (una matriz en el espacio del esqueleto, cada padre antes que sus hijos). */
export function poser(bones: readonly Bone[], size: number): Poser {
  const slot = new Map(bones.map((b, i) => [b.name, i])), parent = bones.map((b) => (b.parent === null ? -1 : slot.get(b.parent)!)), Q = bones.map(restQuat)
  let skewed = false
  return {
    size, get skewed() { return skewed },
    poseOf(moved) {
      const q: Quat[] = [], h: Vec3[] = [], s: number[] = []
      return bones.map((b, i) => {
        const D = moved[i], d = parted(D), p = parent[i]
        skewed ||= d.skewed
        q[i] = qmul(d.q, Q[i])
        h[i] = m4.point(D, b.head)
        s[i] = d.s
        const fs = p < 0 ? 1 : s[p] || 1, fq = p < 0 ? Q[i] : qmul(q[p], qmul(qconj(Q[p]), Q[i])), o = p < 0 ? b.head : v3.add(h[p], v3.scale(qrot(q[p], qrot(qconj(Q[p]), v3.sub(b.head, bones[p].head))), fs))
        return { q: qnorm(qmul(qconj(fq), q[i])), t: v3.scale(qrot(qconj(fq), v3.sub(h[i], o)), 1 / fs), s: s[i] / fs }
      })
    },
    written(at) {
      const out: { [bone: string]: BonePose } = {}
      at.forEach(({ q, t, s }, i) => {
        const p: { q?: Quat; t?: Vec3; s?: number } = {}
        if (Math.hypot(q[0], q[1], q[2]) > 1e-5) p.q = (q[3] < 0 ? q.map((v) => -v) : q).map((v) => Math.round(v * 1e6) / 1e6) as Quat
        if (v3.len(t) > 2e-5 * size) p.t = t.map((v) => Number(v.toPrecision(6))) as Vec3
        if (Math.abs(s - 1) > 1e-4) p.s = Math.round(s * 1e5) / 1e5
        if (Object.keys(p).length) out[bones[i].name] = p
      })
      return out
    },
  }
}
/** Las claves que hacen falta para que ningún hueso se aparte de donde lo pone el archivo. `once`: no se repite, aunque acabe como empieza. `idle`: no mueve ninguno. */
export function clipOf(bones: readonly Bone[], { size, written }: Poser, times: readonly number[], all: readonly Turned[][], length: number, faces: readonly { part: number; on: readonly (readonly number[])[] }[] = [], once = false): { clip: Clip; idle: boolean } {
  const tracks: { track: Track; values: Float64Array }[] = [
    ...bones.flatMap((_, i) => [
      { track: line(4, "turn", 1e-3), values: aligned(all.map((x) => x[i].q)) }, { track: line(3, "line", 1e-4 * size), values: Float64Array.from(all.flatMap((x) => x[i].t)) }, { track: line(1, "line", 1e-3), values: Float64Array.from(all, (x) => x[i].s) },
    ]),
    ...faces.map(({ on }) => ({ track: line(on[0].length, "line", 1e-3), values: Float64Array.from(on.flat()) })),
  ]
  const need = thin(times, tracks), duration = Math.max(length, 1e-3), keys = need.map((i): Key => ({
    t: Math.round(times[i] * 1e5) / 1e5, ease: "linear", pose: written(all[i]),
    ...(faces.length ? { morphs: Object.fromEntries(faces.map((f) => [f.part, Object.fromEntries(f.on[i].map((w, c) => [String(c), Math.round(w * 1e4) / 1e4]))])) } : {}),
  }))
  const a0 = all[0], a1 = all[all.length - 1], loop = !once && keys.length > 1 && a0.every((b, i) => Math.abs(b.q.reduce((s, v, c) => s + v * a1[i].q[c], 0)) > Math.cos(0.045) && v3.dist(b.t, a1[i].t) < 0.02 * size) && faces.every(({ on }) => on[0].every((v, c) => Math.abs(v - on[on.length - 1][c]) < 0.05))
  // En bucle, después de la última clave se vuelve a la primera: la que la repite al final sobra
  if (loop && keys.length > 2 && keys[0].t < 1e-4 && keys.at(-1)!.t > duration - 1e-4) keys.pop()
  return { clip: { duration: Math.round(duration * 1e5) / 1e5, loop, keys }, idle: !faces.length && bones.length > 1 && !all.some((x) => x.some((b, i) => Math.abs(b.q.reduce((s, v, c) => s + v * a0[i].q[c], 0)) < 0.99999)) }
}

const line = (size: number, how: Track["how"], tol: number): Track => ({ target: { path: "" }, type: "SCALAR", size, how, tol, still: [] })
/** Los giros seguidos, cada uno por el lado del anterior. */
function aligned(q: readonly Quat[]): Float64Array {
  const out = new Float64Array(q.length * 4)
  q.forEach((v, i) => {
    let dot = 0
    if (i) for (let k = 0; k < 4; k++) dot += v[k] * out[i * 4 - 4 + k]
    for (let k = 0; k < 4; k++) out[i * 4 + k] = dot < 0 ? -v[k] : v[k]
  })
  return out
}
const clean = (p: Vec3, size: number): Vec3 => p.map((v) => (Math.abs(v) < 1e-7 * size ? 0 : v)) as Vec3

/** Nombres cortos y sin repetir: sin lo que se repite delante de todos ("mixamorig:", "Armature|"). */
export function named(list: readonly string[]): string[] {
  const front = /^[^:|]*[:|]/.exec(list[0] ?? "")?.[0], cut = front && list.length > 1 && list.every((s) => s.startsWith(front) && s.length > front.length) ? front.length : 0, seen = new Set<string>()
  return list.map((s) => {
    const base = s.slice(cut).trim() || "hueso"
    let name = base
    for (let n = 2; seen.has(name); n++) name = `${base}.${n}`
    seen.add(name)
    return name
  })
}

/**
 * El eje de sus dos lados y dónde cae su medio: aquel en el que es simétrico y, si lo es en varios (visto de canto, un cuerpo con los
 * brazos en cruz es casi plano), en el que más se extiende. Si no lo es en ninguno, el X. El medio pasa por alguno de sus huesos: a un
 * robot le puede faltar una mano, y entonces no es la media.
 */
export function lateral(heads: readonly Vec3[], size: number): { side: Vec3; middle: number } {
  const some = heads.slice(0, 160), axis = (deg: number): Vec3 => [Math.cos((deg * Math.PI) / 180), Math.sin((deg * Math.PI) / 180), 0]
  /** Lo que se aparta de su reflejo, por el mejor plano, y hasta dónde llega. */
  const fold = (u: Vec3, given?: number): { off: number; at: number; wide: number } => {
    const x = some.map((p) => v3.dot(p, u)), planes = given === undefined ? [...new Map(x.map((v) => [Math.round(v / (0.01 * size)), v])).values()].slice(0, 24) : [given]
    let off = Infinity, at = 0
    for (const c of planes) {
      let s = 0
      for (let i = 0; i < some.length && s / some.length / size < off; i++) { const q = v3.sub(some[i], v3.scale(u, 2 * (x[i] - c))); let near = Infinity; for (const p of some) near = Math.min(near, v3.dist(p, q)); s += near }
      if (s / some.length / size < off - 1e-9) (off = s / some.length / size), (at = c)
    }
    return { off, at, wide: Math.max(...x.map((v) => Math.abs(v - at))) / size }
  }
  const front = [0, 90].map((deg) => ({ deg, ...fold(axis(deg)) })), good = (list: typeof front) => list.filter((f) => f.off < 0.03).sort((a, b) => (Math.abs(a.wide - b.wide) > 0.02 ? b.wide - a.wide : a.off - b.off))[0]
  // Primero los ejes del archivo, que casi todos vienen de frente; si no es simétrico en ninguno, se busca dando la vuelta
  let best = good(front)
  if (!best || (best.wide < 0.1 && best.off > 1e-3)) best = good([...front, ...Array.from({ length: 35 }, (_, i) => (i + 1) * 5).filter((d) => d !== 90).map((deg) => ({ deg, ...fold(axis(deg)) }))])
  if (!best) return { side: [1, 0, 0], middle: front[0].at }
  if (best.deg % 90) for (const step of [2, 1, 0.5, 0.2, 0.1, 0.05]) for (const deg of [best.deg - step, best.deg + step]) { const f = fold(axis(deg)); if (f.off < best.off - 1e-7) best = { deg, ...f } }
  return { side: axis(best.deg), middle: best.at }
}

/**
 * Hacia dónde mira, en grados desde −Y: un cuerpo de cuatro patas, de la cadera a la cabeza; uno de dos, por donde van los pies. De
 * eso sale por qué lado de su simetría; el ángulo justo, de ella, o del nodo del que cuelga si dice casi lo mismo.
 */
function facing(bones: readonly Bone[], side: Vec3, over: Mat4 | null): number {
  const rig = { bones, pose: {}, poses: {}, clips: {} }, by = new Map(bones.map((b) => [b.name, b])), size = tall(rig), low = Math.min(...bones.flatMap((b) => [b.head[2], b.tail[2]]))
  // De lado, de pie y en el suelo: el cuerpo se reconoce mirando a los dos lados de X
  const own = (Math.atan2(side[1], side[0]) * 180) / Math.PI, flat = m4.mul(m4.rotationEuler([0, 0, -own]), m4.translation([0, 0, -low])), body = bodyOf({ ...rig, bones: bones.map((b) => ({ ...b, head: m4.point(flat, b.head), tail: m4.point(flat, b.tail) })) })
  if (!body) return 0
  let way: Vec3 = [0, 0, 0]
  if (body.legs.length === 4) way = v3.sub(by.get(body.neck.at(-1) ?? body.spine.at(-1)!)!.head, by.get(body.root)!.head)
  else for (const l of body.legs) { const f = by.get(l.end!)!; way = v3.add(way, v3.sub(f.tail, f.head)) }
  if (Math.hypot(way[0], way[1]) < 0.03 * size) return 0
  const wrap = (d: number): number => ((((d + 180) % 360) + 360) % 360) - 180, deg = (Math.atan2(way[0], -way[1]) * 180) / Math.PI, yaw = wrap(Math.abs(wrap(own - deg)) < 90 ? own : own + 180)
  if (Math.abs(yaw) < 1e-6) return 0
  const turns = over ? [0, 1, 2].flatMap((k) => { const v = m4.dir(UP, [over[k * 4], over[k * 4 + 1], over[k * 4 + 2]]); return Math.hypot(v[0], v[1]) > 0.9 * v3.len(v) ? [0, 90, 180, 270].map((d) => wrap((Math.atan2(v[1], v[0]) * 180) / Math.PI + d)) : [] }) : []
  const near = turns.filter((d) => Math.abs(wrap(d - yaw)) < 3).sort((a, b) => Math.abs(wrap(a - yaw)) - Math.abs(wrap(b - yaw)))[0]
  return Math.round((near ?? yaw) * 1e4) / 1e4
}

// ------------------------------------------------------------------ animaciones

type Channel = { t: ArrayLike<number>; v: ArrayLike<number>; n: number; how: "LINEAR" | "STEP" | "CUBICSPLINE"; turn: boolean }
type Player = {
  readonly name: string
  /** Lo que dura: hasta la última clave de cualquiera de sus canales. */
  readonly length: number
  moves(node: number): boolean
  /** ¿Mueve los gestos de esa pieza? (con el nodo que le tocó, ver `faces`) */
  weights(part: number): boolean
  weightsAt(part: number, t: number): number[] | null
  local(node: number, t: number): Mat4
  times(nodes: readonly number[]): number[]
  channel(node: number, path: string): Channel | undefined
  /** Lo que se mueve apuntando a ello por su camino en el archivo ("/cameras/0/perspective/yfov"). */
  pointed(to: string): Channel | undefined
}

/** Qué nodo lleva cada pieza: para saber de quién son los gestos de una animación. */
const faces = new WeakMap<Tree, Map<number, number>>()
export const wears = (tree: Tree, part: number, node: number): void => { if (!faces.has(tree)) faces.set(tree, new Map()); faces.get(tree)!.set(part, node) }

function valueAt(c: Channel, t: number): number[] {
  const { n, how, turn } = c, T = c.t, V = c.v, last = T.length - 1, take = (i: number, part = how === "CUBICSPLINE" ? 1 : 0): number[] => { const w = how === "CUBICSPLINE" ? 3 : 1; return Array.from({ length: n }, (_, k) => V[(i * w + part) * n + k]) }
  if (t <= T[0]) return take(0)
  if (t >= T[last]) return take(last)
  let lo = 0, hi = last
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (T[m] <= t) lo = m; else hi = m }
  if (how === "STEP") return take(lo)
  const h = T[hi] - T[lo], u = h > 0 ? (t - T[lo]) / h : 1, a = take(lo), b = take(hi)
  if (how === "LINEAR") return turn ? qslerp(qnorm(a as Quat), qnorm(b as Quat), u) : a.map((x, k) => x + (b[k] - x) * u)
  const out = take(lo, 2), into = take(hi, 0), u2 = u * u, u3 = u2 * u, p = a.map((x, k) => (2 * u3 - 3 * u2 + 1) * x + (u3 - 2 * u2 + u) * h * out[k] + (3 * u2 - 2 * u3) * b[k] + (u3 - u2) * h * into[k])
  return turn ? qnorm(p as Quat) : p
}

/** ¿Su tamaño solo pasa de cero a uno fijo y al revés, de golpe? Es como esconden y enseñan las cosas casi todos los programas. */
function onOff(c: Channel): boolean {
  if (c.how === "CUBICSPLINE") return false
  let full: number[] | null = null, gone = false
  for (let i = 0; i < c.t.length; i++) {
    const v = [0, 1, 2].map((k) => c.v[i * 3 + k]), none = v.every((x) => Math.abs(x) < 1e-6)
    if (none) gone = true
    else if (full && v.some((x, k) => Math.abs(x - full![k]) > 1e-4 * Math.abs(full![k]))) return false
    else full = v
    if (c.how === "LINEAR" && i && none !== [0, 1, 2].every((k) => Math.abs(c.v[i * 3 - 3 + k]) < 1e-6) && c.t[i] - c.t[i - 1] > 0.05) return false
  }
  return gone
}
/** El tamaño de un nodo cuando se ve entero: el mayor de los que le dan sus animaciones. null si ninguna le da uno. */
export function fullSize(tree: Pick<Tree, "animations" | "nodes" | "read" | "count" | "width">, i: number): number[] | null {
  let best: number[] | null = null
  for (const a of tree.animations) {
    const c = player(tree as Tree, a).channel(i, "scale")
    if (c) for (let k = 0; k < c.t.length; k++) { const v = [0, 1, 2].map((x) => c.v[(k * (c.how === "CUBICSPLINE" ? 3 : 1) + (c.how === "CUBICSPLINE" ? 1 : 0)) * 3 + x]); if (Math.min(...v.map(Math.abs)) > 1e-6 && (!best || Math.hypot(...v) > Math.hypot(...best))) best = v }
  }
  return best
}

const players = new WeakMap<any, Player>()
/** Una animación del archivo, lista para preguntarle cómo está algo en un instante. */
export function player(tree: Tree, a: any): Player {
  const known = players.get(a)
  if (known) return known
  const SIZE: Record<string, number> = { translation: 3, rotation: 4, scale: 3 }, by = new Map<string, Channel>()
  let length = 0
  for (const c of Array.isArray(a.channels) ? a.channels : []) {
    const s = a.samplers?.[c.sampler], node = c.target?.node, path = c.target?.path, to = path === "pointer" ? c.target.extensions?.KHR_animation_pointer?.pointer : undefined
    if (!s || (typeof to !== "string" && (node === undefined || !tree.nodes[node] || !(path in SIZE || path === "weights")))) continue
    const t = tree.read(s.input, 1), how = s.interpolation === "STEP" || s.interpolation === "CUBICSPLINE" ? s.interpolation : "LINEAR", keys = t.length * (how === "CUBICSPLINE" ? 3 : 1), n = SIZE[path] ?? (to !== undefined ? tree.width(s.output) : tree.count(s.output) / keys)
    if (!t.length || !Number.isInteger(n) || n < 1) continue
    const v = tree.read(s.output, SIZE[path] ?? (to !== undefined ? n : 1))
    if (v.length < keys * n) continue
    by.set(to ?? `${node} ${path}`, { t, v, n, how, turn: path === "rotation" })
    length = Math.max(length, t[t.length - 1])
  }
  const node = (i: number): number => (i < 0 ? (faces.get(tree)?.get(-1 - i) ?? -1) : i), at0 = (i: number, path: string, t: number): number[] | null => { const c = by.get(`${i} ${path}`); return c ? valueAt(c, t) : null }
  const made: Player = {
    name: String(a.name ?? "").trim(), length,
    moves: (i) => ["translation", "rotation", "scale"].some((p) => by.has(`${i} ${p}`)),
    weights: (part) => by.has(`${node(-1 - part)} weights`),
    weightsAt: (part, t) => at0(node(-1 - part), "weights", t),
    channel: (i, path) => by.get(`${i} ${path}`),
    pointed: (to) => by.get(to),
    local: (i, t) => {
      const n = tree.nodes[i], own = Array.isArray(n.matrix) && n.matrix.length === 16
      if (!made.moves(i)) return own ? n.matrix : trs(n.translation ?? [0, 0, 0], n.rotation ?? [0, 0, 0, 1], n.scale ?? [1, 1, 1])
      return trs(at0(i, "translation", t) ?? n.translation ?? [0, 0, 0], at0(i, "rotation", t) ?? n.rotation ?? [0, 0, 0, 1], at0(i, "scale", t) ?? n.scale ?? [1, 1, 1])
    },
    times: (list) => {
      const all = new Set<number>()
      for (const i of list) for (const path of i < 0 ? ["weights"] : ["translation", "rotation", "scale"]) {
        const c = by.get(`${node(i)} ${path}`)
        if (!c) continue
        for (let k = 0; k < c.t.length; k++) {
          all.add(c.t[k])
          if (!k) continue
          const h = c.t[k] - c.t[k - 1]
          // Lo que cambia de golpe lleva una clave justo antes; lo que va en curva, las de en medio
          if (c.how === "STEP" && h > 2e-3) all.add(c.t[k] - 1e-3)
          if (c.how === "CUBICSPLINE") for (let m = 1, parts = Math.min(120, Math.ceil(h * 30)); m < parts; m++) all.add(c.t[k - 1] + (h * m) / parts)
        }
      }
      const sorted = [...all].filter((t) => Number.isFinite(t)).sort((x, y) => x - y)
      return sorted.filter((t, k) => !k || t - sorted[k - 1] > 1e-5)
    },
  }
  players.set(a, made)
  return made
}

/** Lo que se mueve apuntando a ello: por su camino, cómo se llama aquí, cómo se pasa su valor y si no va en proporción (un ángulo a una focal). */
export type Pointed = { readonly [to: string]: readonly [what: string, put: (v: number[]) => number | string, curved?: true] }
/**
 * Lo que hace cada animación con un nodo que no es un hueso. `frame` y `post` llevan sus sitios, que van en el espacio del nodo del que
 * cuelga en el archivo, a los del objeto en que ha acabado. `morphs`: los nombres de los gestos de su malla.
 */
export function takesOf(tree: Tree, i: number, frame: Mat4, post: Mat4, morphs: readonly string[] = [], more: Pointed = {}): { [name: string]: Take } {
  const out: { [name: string]: Take } = {}, { rotation: turn, scale: size } = tree.nodes[i] ?? {}
  // Un espejo se puede escribir de varias maneras (-x, -z, los tres…), cada una con su giro, y aquí va siempre en x: el giro y el tamaño del archivo solo valen juntos
  const mirrored = Array.isArray(size) && (size[1] < 0 || size[2] < 0)
  for (const a of tree.animations) {
    const play = player(tree, a), tracks: { [what: string]: Taken } = {}, ways: [string, string, (v: number[]) => number[]][] = [["translation", "t", (v) => [v[0], -v[2], v[1]]], ["rotation", "r", (v) => [v[0], -v[2], v[1], v[3]]], ["scale", "s", (v) => [v[0], v[2], v[1]]]]
    for (const [path, what, put] of ways) {
      const c = play.channel(i, path)
      if (!c) continue
      if (what === "s" && onOff(c)) tracks.visible = { t: Array.from(c.t, (t) => Math.round(t * 1e5) / 1e5), v: Array.from(c.t, (_, k) => Math.abs(c.v[k * 3]) > 1e-6), ease: "step" }
      else tracks[what] = track(c, put)
    }
    if (mirrored && !tracks.r !== !tracks.s) for (const [k, put, v] of [["r", ways[1][2], turn ?? [0, 0, 0, 1]], ["s", ways[2][2], size]] as const) tracks[k] ??= { t: [0], v: [put(v)], ease: "linear" }
    const w = play.channel(i, "weights")
    if (w) morphs.forEach((k, c) => c < w.n && (tracks[`morphs.${k}`] = track(w, (v) => [v[c]], true)))
    for (const [to, [what, put, curved]] of Object.entries(more)) {
      const c = play.pointed(to)
      if (!c) continue
      const k = track(c, (v) => v, false, true, curved)
      tracks[what] = { t: k.t, v: k.v.map((v) => put([v].flat() as number[])), ease: k.ease }
    }
    if (!Object.keys(tracks).length) continue
    const same = (k: Taken): boolean => { if (typeof k.v[0] === "string" || typeof k.v[0] === "boolean") return k.v[0] === k.v.at(-1); const a = [k.v[0]].flat() as number[], b = [k.v.at(-1)!].flat() as number[], off = a.reduce((s, v, c) => s + Math.abs(v - b[c]), 0), or = a.reduce((s, v, c) => s + Math.abs(v + b[c]), 0); return (a.length === 4 ? Math.min(off, or) : off) < 1e-3 }
    const plain = (m: Mat4): boolean => m.every((v, k) => Math.abs(v - (k % 5 ? 0 : 1)) < 1e-9)
    out[play.name] = { duration: Math.max(play.length, 1e-3), loop: Object.values(tracks).every(same) && Object.values(tracks).some((k) => k.t.length > 2), tracks, ...(plain(frame) ? {} : { frame }), ...(plain(post) ? {} : { post }) }
  }
  return out
}
/** `single`: un número suelto. `loose`: ni es un sitio ni un giro. `curved`: no va en proporción a lo del archivo. */
function track(c: Channel, put: (v: number[]) => number[], single = false, loose = single, curved = false): Taken {
  // Esos no saben de curvas: van punto a punto
  if ((loose && c.how === "CUBICSPLINE") || (curved && c.how === "LINEAR")) {
    const from = c.t[0], long = c.t[c.t.length - 1] - from, parts = Math.max(1, Math.ceil(long * 30)), t = Array.from({ length: parts + 1 }, (_, i) => Math.round((from + (long * i) / parts) * 1e5) / 1e5)
    return { t, v: t.map((x) => { const v = put(valueAt(c, x)); return single ? v[0] : v }), ease: "linear" }
  }
  const w = c.how === "CUBICSPLINE" ? 3 : 1, get = (i: number, part: number): number[] => put(Array.from({ length: c.n }, (_, k) => c.v[(i * w + part) * c.n + k])).map((v) => Number(v.toPrecision(7))), n = c.t.length
  return {
    t: Array.from({ length: n }, (_, i) => Math.round(c.t[i] * 1e5) / 1e5), v: Array.from({ length: n }, (_, i) => { const v = get(i, w === 3 ? 1 : 0); return single ? v[0] : v }), ease: c.how === "STEP" ? "step" : "linear",
    ...(w === 3 && !single ? { tan: Array.from({ length: n }, (_, i) => [get(i, 0), get(i, 2)] as const) } : {}),
  }
}
