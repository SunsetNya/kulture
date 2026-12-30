// Romper un sólido en trozos que casan. El espacio se reparte entre unos puntos (cada sitio, para el que tenga más cerca) y cada trozo es lo que
// el sólido tiene en la celda de uno. Las grietas de verdad no son planas: las paredes de las celdas se dividen y se tuercen todas con el mismo
// campo suave. Como el campo es uno, las dos caras de una grieta se tuercen igual y siguen encajando sin holgura.

import { type Vec3, v3, hypot2 } from "../math/vec.ts"
import { booleanMeshes } from "./boolean.ts"
import { noise3 } from "./edit.ts"
import { MeshBuilder, PolyMesh, triangulateFace } from "./mesh.ts"
import { rnd } from "./scatter.ts"

export type ShatterOpts = {
  pieces: number
  seed: number
  /** Dónde se golpeó: ahí los trozos son más menudos. */
  at?: Vec3 | undefined
  /** De 0 (cortes planos) a 1. */
  rough: number
  /** Fibra: los trozos salen así de largos en esa dirección. */
  grain?: { readonly axis: Vec3; readonly by: number } | undefined
  /** Como un cristal: rayos desde el golpe y corros, en el plano perpendicular a esta dirección. */
  rays?: Vec3 | undefined
  /** Región y ranura de material de las caras de dentro. */
  region: string
  slot: number
  smooth: number
}
export type Shard = { readonly mesh: PolyMesh; readonly volume: number; readonly center: Vec3 }

/** Los trozos, de mayor a menor. `crumbs`: el volumen de las migas que no llegan a serlo. */
export function shatter(name: string, m: PolyMesh, o: ShatterOpts): { shards: Shard[]; crumbs: number; volume: number } {
  const g = o.grain, squeeze = (p: Vec3, k: number): Vec3 => (g ? v3.add(p, v3.scale(g.axis, v3.dot(p, g.axis) * (k - 1))) : p), into = (p: Vec3): Vec3 => squeeze(p, 1 / (g?.by ?? 1)), out = (p: Vec3): Vec3 => squeeze(p, g?.by ?? 1)
  const all = Array.from({ length: m.nv }, (_, i) => into(m.vert(i))), min: Vec3 = [0, 1, 2].map((k) => Math.min(...all.map((p) => p[k]))) as Vec3, max: Vec3 = [0, 1, 2].map((k) => Math.max(...all.map((p) => p[k]))) as Vec3, size = v3.dist(min, max)
  const sites = (o.rays && o.at ? web(o.at, o.rays, m, o) : spread(m, o)).map(into)
  // Lo que separa a un punto de su vecino, de media: con eso se mide lo que se tuercen las grietas
  const gap = sites.reduce((s, p, i) => s + Math.min(size, ...sites.map((q, j) => (i === j ? Infinity : v3.dist(p, q)))), 0) / sites.length, amp = 0.32 * o.rough * gap, f = 1.1 / gap
  const field = (p: Vec3, n: number, k: number): number => noise3(p[0] * k + 11.3 * n, p[1] * k - 7.7 * n, p[2] * k + 3.1 * n, o.seed + n)
  const bend = (p: Vec3): Vec3 => (amp > 0 ? (p.map((x, n) => x + amp * (field(p, n, f) + 0.35 * field(p, n + 3, 2.7 * f))) as unknown as Vec3) : p)
  const pad = 0.1 * size + 2 * amp, shards: Shard[] = []
  let crumbs = 0
  const volume = m.volume(), least = (2e-4 * volume) / 1
  sites.forEach((_, i) => {
    const cell = cellOf(i, sites, min.map((x) => x - pad) as Vec3, max.map((x) => x + pad) as Vec3)
    if (!cell) return
    const wall = walls(cell, amp > 0 ? 2 : 0, (p) => out(bend(p)))
    const r = booleanMeshes("intersect", [{ name, mesh: m, smooth: o.smooth }, { name: "grieta", mesh: wall, region: () => o.region, material: () => o.slot, smooth: amp > 0 ? 35 : 1 }])
    if (!r.mesh.nf) return
    for (const mesh of loose(r.mesh)) { const v = mesh.volume(); if (v < least) crumbs += Math.max(0, v); else shards.push({ mesh, volume: v, center: middle(mesh) }) }
  })
  shards.sort((a, b) => b.volume - a.volume)
  return { shards, crumbs, volume }
}

// ------------------------------------------------------------------ dónde se parte

/** Puntos dentro del sólido, repartidos; cerca del golpe, más juntos. */
function spread(m: PolyMesh, { pieces, seed, at }: ShatterOpts): Vec3[] {
  const T: number[] = []
  for (let f = 0; f < m.nf; f++) triangulateFace(m, f, T)
  const n = T.length / 3, sums = new Float64Array(n + 1), P = (i: number): Vec3 => m.vert(T[i])
  for (let t = 0; t < n; t++) sums[t + 1] = sums[t] + v3.len(v3.cross(v3.sub(P(t * 3 + 1), P(t * 3)), v3.sub(P(t * 3 + 2), P(t * 3))))
  /** Un punto de dentro: se entra por uno de la superficie y se para a cualquier altura antes de salir. */
  const inside = (k: number): Vec3 => {
    const x = rnd(k, 1, seed) * sums[n]
    let lo = 0, hi = n
    while (hi - lo > 1) { const c = (lo + hi) >> 1; if (sums[c] <= x) lo = c; else hi = c }
    const [a, b, c] = [P(lo * 3), P(lo * 3 + 1), P(lo * 3 + 2)], u = Math.sqrt(rnd(k, 2, seed)), v = rnd(k, 3, seed), p = [0, 1, 2].map((e) => a[e] * (1 - u) + b[e] * u * (1 - v) + c[e] * u * v) as Vec3, N = v3.norm(v3.cross(v3.sub(b, a), v3.sub(c, a)))
    const d = v3.norm([0, 1, 2].map((e) => -N[e] + 0.6 * (rnd(k, 4 + e, seed) - 0.5)) as Vec3)
    let far = Infinity
    for (let t = 0; t < n; t++) { if (t === lo) continue; const h = hit(p, d, P(t * 3), P(t * 3 + 1), P(t * 3 + 2)); if (h > 1e-9 && h < far) far = h }
    return v3.add(p, v3.scale(d, far < Infinity ? far * (0.1 + 0.8 * rnd(k, 7, seed)) : 0))
  }
  const list: Vec3[] = [], pool = Array.from({ length: Math.min(4000, pieces * 10) }, (_, k) => inside(k)), size = Math.max(1e-9, ...pool.map((p) => v3.dist(p, pool[0]))), grain = pool.map((p) => (at ? 0.12 + (v3.dist(p, at) / size) ** 1.2 : 1)), near = new Float64Array(pool.length).fill(Infinity)
  // Cada vez, el que más lejos quede de los ya puestos para lo menudo que tiene que ser ahí
  let next = at ? pool.reduce((b, p, k) => (v3.dist(p, at) < v3.dist(pool[b], at) ? k : b), 0) : 0
  while (list.length < pieces && list.length < pool.length) {
    list.push(pool[next])
    near[next] = -1
    let best = -1
    pool.forEach((p, k) => { if (near[k] < 0) return; near[k] = Math.min(near[k], v3.dist(p, pool[next]) / grain[k]); if (best < 0 || near[k] > near[best]) best = k })
    if (best < 0) break
    next = best
  }
  return list
}
/** Una telaraña: rayos desde el golpe, y corros cada vez más separados. */
function web(at: Vec3, normal: Vec3, m: PolyMesh, { pieces, seed }: ShatterOpts): Vec3[] {
  const n = v3.norm(normal), x = v3.norm(v3.cross(Math.abs(n[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0], n)), y = v3.cross(n, x), far = Math.max(...Array.from({ length: m.nv }, (_, i) => { const d = v3.sub(m.vert(i), at); return hypot2(v3.dot(d, x), v3.dot(d, y)) })), spokes = Math.max(5, Math.round(Math.sqrt(pieces * 2.4))), rings = Math.max(1, Math.round(pieces / spokes)), out: Vec3[] = []
  for (let r = 0; r < rings; r++) for (let s = 0; s < spokes; s++) {
    const a = (2 * Math.PI * (s + 0.55 * (rnd(s, 1, seed) - 0.5) + 0.25 * (rnd(s, r + 9, seed) - 0.5))) / spokes, d = far * 1.05 * ((r + 0.35 + 0.35 * rnd(s * 31 + r, 2, seed)) / rings) ** 1.7
    out.push(v3.add(at, v3.add(v3.scale(x, d * Math.cos(a)), v3.scale(y, d * Math.sin(a)))))
  }
  return out
}
/** A qué distancia corta un rayo a un triángulo, o Infinity. */
function hit(p: Vec3, d: Vec3, a: Vec3, b: Vec3, c: Vec3): number {
  const e = v3.sub(b, a), f = v3.sub(c, a), h = v3.cross(d, f), k = v3.dot(e, h)
  if (Math.abs(k) < 1e-15) return Infinity
  const s = v3.sub(p, a), u = v3.dot(s, h) / k, q = v3.cross(s, e), v = v3.dot(d, q) / k
  return u < 0 || v < 0 || u + v > 1 ? Infinity : v3.dot(f, q) / k
}

// ------------------------------------------------------------------ las celdas

/** Lo que queda más cerca de un punto que de los demás, dentro de una caja: sus paredes, cada una como lista de vértices. */
type Cell = { P: Vec3[]; faces: number[][] }
function cellOf(i: number, sites: readonly Vec3[], min: Vec3, max: Vec3): Cell | null {
  const me = sites[i], box = (k: number): Vec3 => [k & 1 ? max[0] : min[0], k & 2 ? max[1] : min[1], k & 4 ? max[2] : min[2]]
  let cell: Cell = { P: Array.from({ length: 8 }, (_, k) => box(k)), faces: [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]] }
  const order = sites.map((_, j) => j).filter((j) => j !== i).sort((a, b) => v3.dist(sites[a], me) - v3.dist(sites[b], me))
  for (const j of order) {
    const d = v3.sub(sites[j], me), l = v3.len(d)
    if (l < 1e-9) { if (j < i) return null; continue }
    if (l / 2 > Math.max(...cell.P.map((p) => v3.dist(p, me)))) break
    const n = v3.scale(d, 1 / l), at = v3.dot(n, me) + l / 2
    const next = clip(cell, n, at)
    if (!next) return null
    cell = next
  }
  return cell
}
/** La parte de una celda con n · p ≤ at. */
function clip({ P, faces }: Cell, n: Vec3, at: number): Cell | null {
  const side = P.map((p) => v3.dot(n, p) - at)
  if (side.every((s) => s <= 0)) return { P, faces }
  const Q: Vec3[] = [], keep = new Map<number, number>(), cuts = new Map<string, number>(), next = new Map<number, number>()
  const old = (v: number): number => { let k = keep.get(v); if (k === undefined) keep.set(v, (k = Q.push(P[v]) - 1)); return k }
  const cut = (a: number, b: number): number => { const [u, v] = a < b ? [a, b] : [b, a], key = `${u} ${v}`; let k = cuts.get(key); if (k === undefined) cuts.set(key, (k = Q.push(v3.lerp(P[u], P[v], side[u] / (side[u] - side[v]))) - 1)); return k }
  const made: number[][] = []
  for (const f of faces) {
    const list: number[] = []
    let enter = -1, leave = -1
    f.forEach((a, i) => {
      const b = f[(i + 1) % f.length], ina = side[a] <= 0, inb = side[b] <= 0
      if (ina) list.push(old(a))
      if (ina && !inb) list.push((leave = cut(a, b)))
      if (!ina && inb) list.push((enter = cut(a, b)))
    })
    if (list.length > 2) made.push(list)
    // La pared nueva recorre el corte de cada cara al revés
    if (enter >= 0 && leave >= 0) next.set(enter, leave)
  }
  const lid: number[] = [], start = next.keys().next().value
  if (start === undefined) return made.length ? { P: Q, faces: made } : null
  for (let v = start, k = 0; k <= next.size; k++) { lid.push(v); const to = next.get(v); if (to === undefined || to === start) break; v = to }
  return { P: Q, faces: [...made, lid] }
}
/** La celda como malla cerrada: cada pared, en abanico desde su centro, dividida `levels` veces y torcida con `bend`. Las dos celdas que la comparten la dividen igual. */
function walls({ P, faces }: Cell, levels: number, bend: (p: Vec3) => Vec3): PolyMesh {
  const Q = P.map((p) => p), mids = new Map<string, number>(), tris: [number, number, number, number][] = []
  if (!levels) { const b = new MeshBuilder(); for (const p of Q) b.vertex(bend(p)); faces.forEach((f) => b.face(f, "grieta")); return b.build() }
  faces.forEach((f, w) => { const c = Q.push(v3.scale(f.reduce((s, v) => v3.add(s, P[v]), [0, 0, 0] as Vec3), 1 / f.length)) - 1; f.forEach((a, i) => tris.push([a, f[(i + 1) % f.length], c, w])) })
  const mid = (a: number, b: number): number => { const key = a < b ? `${a} ${b}` : `${b} ${a}`; let k = mids.get(key); if (k === undefined) mids.set(key, (k = Q.push(v3.lerp(Q[Math.min(a, b)], Q[Math.max(a, b)], 0.5)) - 1)); return k }
  let list = tris
  for (let l = 0; l < levels; l++) list = list.flatMap(([a, b, c, w]): [number, number, number, number][] => { const x = mid(a, b), y = mid(b, c), z = mid(c, a); return [[a, x, z, w], [x, b, y, w], [z, y, c, w], [x, y, z, w]] })
  const b = new MeshBuilder()
  for (const p of Q) b.vertex(bend(p))
  for (const [x, y, z] of list) b.face([x, y, z], "grieta")
  return b.build()
}

// ------------------------------------------------------------------ los trozos

/** Lo que ha quedado suelto dentro de una celda, cada cosa por su lado; un hueco va con lo que lo rodea. */
function loose(m: PolyMesh): PolyMesh[] {
  const up = Int32Array.from({ length: m.nv }, (_, i) => i), root = (v: number): number => { while (up[v] !== v) v = up[v] = up[up[v]]; return v }, groups = new Map<number, number[]>()
  for (let f = 0; f < m.nf; f++) for (let i = m.FO[f] + 1; i < m.FO[f + 1]; i++) up[root(m.FV[i])] = root(m.FV[m.FO[f]])
  for (let f = 0; f < m.nf; f++) { const r = root(m.FV[m.FO[f]]), l = groups.get(r); if (l) l.push(f); else groups.set(r, [f]) }
  if (groups.size < 2) return [m]
  const made = [...groups.values()].map((faces) => { const b = new MeshBuilder(); b.appendVertices(m); for (const f of faces) b.copyFace(m, f); return { faces, mesh: b.build() } }), solid = made.filter((x) => x.mesh.volume() > 0), holes = made.filter((x) => x.mesh.volume() <= 0)
  if (!holes.length) return solid.map((x) => x.mesh)
  const own = new Map(solid.map((x) => [x, [...x.faces]]))
  for (const h of holes) { const b = h.mesh.bbox(), home = solid.filter((s) => { const c = s.mesh.bbox(); return [0, 1, 2].every((k) => c.min[k] <= b.min[k] && c.max[k] >= b.max[k]) }).sort((x, y) => x.mesh.volume() - y.mesh.volume())[0]; if (home) own.get(home)!.push(...h.faces) }
  return [...own.values()].map((faces) => { const b = new MeshBuilder(); b.appendVertices(m); for (const f of faces) b.copyFace(m, f); return b.build() })
}
/** El centro de lo que encierra. */
function middle(m: PolyMesh): Vec3 {
  const T: number[] = []
  let v = 0
  const c: [number, number, number] = [0, 0, 0]
  for (let f = 0; f < m.nf; f++) triangulateFace(m, f, T)
  for (let i = 0; i < T.length; i += 3) { const [a, b, d] = [m.vert(T[i]), m.vert(T[i + 1]), m.vert(T[i + 2])], w = v3.dot(a, v3.cross(b, d)); v += w; for (let k = 0; k < 3; k++) c[k] += ((a[k] + b[k] + d[k]) * w) / 4 }
  return c.map((x) => x / v) as unknown as Vec3
}
