// Matar esquinas: cada vértice elegido se cambia por un punto en cada una de sus aristas, a `width` de donde estaba, y el hueco se tapa. Con
// `segments: 1` queda un corte recto. Con más, un trozo de la esfera que toca a todas esas aristas justo en esos puntos: donde se juntan tres
// aristas hay una y solo una, y lo que corta en cada cara es un arco que sale de una arista y entra en la otra sin quiebro. En una chapa
// abierta son sus esquinas redondeadas.

import { type Vec3, v3 } from "../math/vec.ts"
import { KultureError } from "../core/errors.ts"
import { CORNER_KEYS, formsIn } from "./forms.ts"
import { ANGLE_SLACK, MeshBuilder, PolyMesh } from "./mesh.ts"
import { isSound } from "./planar.ts"
import { type FaceSel, selectFaces } from "./select.ts"
import { compileWhere } from "./where.ts"

export type CornerSel = true | string | { sharp: number } | { where: string } | { near: Vec3; radius?: number } | { of: FaceSel } | readonly CornerSel[]
export type CornerOpts = { width: number; segments?: number; tag?: string; clamp?: boolean }
export type CornerResult = { mesh: PolyMesh; corners: number; skipped: number; width: number; minWidth: number; clamped: boolean }

const FLAT = Math.cos(Math.PI / 180), HELP = 'Formas: true (las vivas), "boundary" (las de un borde abierto), "all", { sharp: grados }, { where: "z > 0.4 && x > 0" }, { near: [x, y, z], radius }, { of: caras }, o una lista de ellas.'

/** Las caras de un vértice, en orden: cada una comparte con la siguiente la arista por la que entra. null si no es un abanico entero. */
type Fan = { /** Esquinas (posición en FV). */ corners: number[]; /** El otro extremo de cada arista: uno más que esquinas si está abierto. */ to: number[]; open: boolean }
function fans(m: PolyMesh): (v: number) => Fan | null {
  const { FO, FV } = m, from = new Map<number, number>(), first = new Int32Array(m.nv).fill(-1), valence = new Int32Array(m.nv), prev = new Int32Array(FV.length), next = new Int32Array(FV.length), broken = new Uint8Array(m.nv)
  for (let f = 0; f < m.nf; f++) for (let k = FO[f]; k < FO[f + 1]; k++) {
    const n = k + 1 < FO[f + 1] ? k + 1 : FO[f], key = FV[k] * m.nv + FV[n]
    next[k] = n
    prev[n] = k
    valence[FV[k]]++
    if (from.has(key)) broken[FV[k]] = broken[FV[n]] = 1
    from.set(key, k)
    if (first[FV[k]] < 0 || !from.has(FV[n] * m.nv + FV[k])) first[FV[k]] = k
  }
  return (v) => {
    if (broken[v] || !valence[v]) return null
    // Hacia atrás hasta el borde, o hasta dar la vuelta
    let k = first[v]
    for (let i = 0; i < valence[v]; i++) { const back = from.get(FV[next[k]] * m.nv + v); if (back === undefined) break; k = next[back] }
    const start = k, corners: number[] = [], to = [FV[next[k]]], open = from.get(FV[next[k]] * m.nv + v) === undefined
    for (;;) {
      corners.push(k)
      if (corners.length > valence[v]) return null
      const go = from.get(v * m.nv + FV[prev[k]])
      if (go === undefined) { if (!open) return null; to.push(FV[prev[k]]); break }
      if (go === start) break
      to.push(FV[prev[k]])
      k = go
    }
    return corners.length === valence[v] ? { corners, to, open } : null
  }
}
/** Qué aristas del abanico son de verdad: las que doblan más que `min` (coseno), y las dos de un borde. */
function real(m: PolyMesh, fan: Fan, min: number): boolean[] {
  const N = m.faceNormals(), face = (k: number): number => { let lo = 0, hi = m.nf; while (hi - lo > 1) { const c = (lo + hi) >> 1; if (m.FO[c] <= k) lo = c; else hi = c } return lo }, F = fan.corners.map(face), n = F.length
  return fan.to.map((_, i) => { if (fan.open && (i === 0 || i === n)) return true; const a = F[(i + n - 1) % n] * 3, b = F[i] * 3; return N[a] * N[b] + N[a + 1] * N[b + 1] + N[a + 2] * N[b + 2] < min })
}

/** Los vértices que se piden. Por defecto, las esquinas vivas: tres aristas o más que doblen, o un quiebro del borde de una chapa. */
export function selectCorners(m: PolyMesh, sel: CornerSel | undefined): Set<number> {
  const out = new Set<number>(), bad = (received: unknown): never => { throw new KultureError("bad_selection", "Selección de esquinas desconocida.", { path: "corners", received, hint: HELP }) }
  if (Array.isArray(sel)) { for (const s of sel) for (const v of selectCorners(m, s)) out.add(v); return out }
  if (sel === undefined || sel === true || sel === "sharp") return selectCorners(m, { sharp: 30 })
  if (sel === "all") { for (const v of m.FV) out.add(v); return out }
  if (sel === "boundary") { const edge = new Set<number>(); for (const [k, f] of m.edges()) if (f.length === 1) for (const v of m.edgeFromKey(k)) edge.add(v); for (const v of selectCorners(m, { sharp: 30 })) if (edge.has(v)) out.add(v); return out }
  if (typeof sel !== "object" || sel === null) return bad(sel)
  const s = sel as Exclude<CornerSel, true | string | readonly CornerSel[]>, forms = formsIn(s, CORNER_KEYS, "corners", HELP)
  if (forms.length > 1) { const sets = forms.map((f) => selectCorners(m, f as CornerSel)); for (const v of sets[0]) if (sets.every((x) => x.has(v))) out.add(v); return out }
  if ("sharp" in s) {
    if (typeof s.sharp !== "number") bad(sel)
    const fan = fans(m), min = Math.cos(((s.sharp + ANGLE_SLACK) * Math.PI) / 180)
    for (let v = 0; v < m.nv; v++) {
      const f = fan(v)
      if (!f) continue
      const on = real(m, f, min), count = on.filter(Boolean).length
      if (!f.open ? count > 2 : count > 2) { out.add(v); continue }
      if (!f.open) continue
      const p = m.vert(v), a = v3.norm(v3.sub(p, m.vert(f.to[0]))), b = v3.norm(v3.sub(m.vert(f.to[f.to.length - 1]), p))
      if (v3.dot(a, b) < min) out.add(v)
    }
    return out
  }
  if ("where" in s) {
    const fn = compileWhere(s.where, { args: ["x", "y", "z"], help: 'Variables: x, y, z del vértice, en coordenadas del objeto. Ejemplo: "z > 0.4 && abs(x) < 0.1".', example: { where: "z > 0.4" } })
    for (const v of m.FV) if (!out.has(v) && fn(m.P[v * 3], m.P[v * 3 + 1], m.P[v * 3 + 2])) out.add(v)
    return out
  }
  if ("near" in s) {
    if (!Array.isArray(s.near) || s.near.length !== 3 || s.near.some((x) => typeof x !== "number")) bad(sel)
    let least = Infinity, best = -1
    for (const v of m.FV) { const d = v3.dist(s.near, m.vert(v)); if (s.radius !== undefined) { if (d <= s.radius) out.add(v) } else if (d < least) (least = d), (best = v) }
    if (best >= 0) out.add(best)
    return out
  }
  if ("of" in s) { const mask = selectFaces(m, s.of); for (let f = 0; f < m.nf; f++) if (mask[f]) for (const v of m.face(f)) out.add(v); return out }
  return bad(sel)
}

/** Corta o redondea esas esquinas. */
export function bevelCorners(m: PolyMesh, corners: Iterable<number>, { width, segments = 1, tag = "corner", clamp = true }: CornerOpts): CornerResult {
  const fan = fans(m), chosen = new Map<number, Fan>()
  let skipped = 0
  for (const v of corners) { const f = fan(v); if (f && f.corners.length >= (f.open ? 1 : 2) && f.to.length >= 2) chosen.set(v, f); else skipped++ }
  const wide = new Map<number, number>()
  for (const [v, f] of chosen) { let w = width; if (clamp) for (const x of f.to) w = Math.min(w, v3.dist(m.vert(v), m.vert(x)) * (chosen.has(x) ? 0.5 : 0.95)); wide.set(v, w) }
  for (let turn = 0; ; turn++) {
    const { mesh, crossed } = cut(m, chosen, wide, Math.max(1, Math.min(32, Math.floor(segments))), tag)
    if (!clamp || !crossed.size || turn === 6) {
      const all = [...wide.values()]
      return { mesh, corners: chosen.size, skipped, width: Math.max(0, ...all), minWidth: Math.min(width, ...all), clamped: all.some((w) => w < width * (1 - 1e-9)) }
    }
    // En una cara con entrantes el corte puede cruzar otro lado: ahí se estrecha
    for (const v of crossed) wide.set(v, wide.get(v)! * 0.6)
  }
}

function cut(m: PolyMesh, chosen: ReadonlyMap<number, Fan>, wide: ReadonlyMap<number, number>, n: number, tag: string): { mesh: PolyMesh; crossed: Set<number> } {
  const b = new MeshBuilder(), N = m.faceNormals(), instead = new Map<number, number[]>(), shared = new Map<number, number>(), caps: { ring: number[]; at: Vec3; w: number; C: Vec3; off: number[]; mat: number }[] = [], owner = new Int32Array(m.FV.length)
  b.appendVertices(m)
  for (let f = 0; f < m.nf; f++) owner.fill(f, m.FO[f], m.FO[f + 1])
  for (const [v, f] of chosen) {
    const p = m.vert(v), w = wide.get(v)!, count = f.to.length, D = f.to.map((x) => v3.norm(v3.sub(m.vert(x), p))), on = real(m, f, FLAT), spots = new Array<number>(count)
    if (!f.open && on.filter(Boolean).length < 3) on.fill(true)
    /** El punto de la arista número i. Si por el otro extremo llega a la mitad, es el mismo para los dos. */
    const edgePoint = (i: number): number => {
      const x = f.to[i], key = Math.min(v, x) * m.nv + Math.max(v, x), l = v3.dist(p, m.vert(x)), both = chosen.has(x) && w + wide.get(x)! >= l * (1 - 1e-6), had = both ? shared.get(key) : undefined
      if (had !== undefined) return had
      const id = b.vertex(v3.add(p, v3.scale(D[i], w)))
      if (both) shared.set(key, id)
      return id
    }
    on.forEach((yes, i) => { if (yes) spots[i] = edgePoint(i) })
    const start = on.indexOf(true), at = (i: number): number => (f.open ? i : i % count), ring: number[] = [], off: number[] = [], pieces = f.corners.map((): number[] => [])
    const C = touching(D.filter((_, i) => on[i]), w)
    for (let i = start; i < start + (f.open ? count - 1 : count); ) {
      let j = i + 1
      while (!on[at(j)]) j++
      sector(i, j)
      i = j
    }
    /** Entre dos aristas de verdad: el corte, con los puntos en que cruza las costuras que haya en medio. */
    function sector(i: number, j: number): void {
      const d0 = D[at(i)], d1 = D[at(j)], cos = v3.dot(d0, d1)
      let sweep = 0
      for (let k = i; k < j; k++) sweep += Math.acos(Math.min(1, Math.max(-1, v3.dot(D[at(k)], D[at(k + 1)]))))
      if (j > i + 1 && sweep > Math.PI * 0.995) { for (let k = i + 1; k < j; k++) { on[at(k)] = true; spots[at(k)] = edgePoint(at(k)) } for (let k = i; k < j; k++) sector(k, k + 1); return }
      const straight = 1 + cos < 1e-4, c = straight ? null : v3.scale(v3.add(d0, d1), w / (1 + cos)), side = v3.norm(v3.sub(d1, v3.scale(d0, cos))), where = (q: Vec3): number => Math.atan2(v3.dot(q, side), v3.dot(q, d0)), list: { id: number; a: number; q: Vec3 }[] = [{ id: spots[at(i)], a: 0, q: v3.scale(d0, w) }]
      if (c && n > 1) {
        const e0 = v3.sub(v3.scale(d0, w), c), e1 = v3.sub(v3.scale(d1, w), c), phi = Math.acos(Math.min(1, Math.max(-1, v3.dot(e0, e1) / (v3.len(e0) * v3.len(e1) || 1)))), s = Math.sin(phi)
        for (let k = 1; k < n && s > 1e-9; k++) { const t = k / n, q = v3.add(c, v3.add(v3.scale(e0, Math.sin((1 - t) * phi) / s), v3.scale(e1, Math.sin(t * phi) / s))); list.push({ id: -1, a: where(q), q }) }
      }
      const seams: { k: number; a: number; q: Vec3 }[] = []
      for (let k = i + 1; k < j; k++) { const u = D[at(k)], h = c ? v3.dot(u, c) : w, far = n > 1 ? h - Math.sqrt(Math.max(0, h * h - w * w)) : (w * w) / Math.max(1e-9, h), q = v3.scale(u, far); seams.push({ k, a: where(q), q }) }
      const near = where(d1) / (3 * n)
      for (const s of seams) {
        // Un punto del arco que caiga junto a la costura se cambia por el de la costura
        const twin = list.findIndex((x) => x.id < 0 && Math.abs(x.a - s.a) < near)
        if (twin >= 0) list.splice(twin, 1)
        spots[at(s.k)] = b.vertex(v3.add(p, s.q))
        list.push({ id: spots[at(s.k)], a: s.a, q: s.q })
      }
      list.sort((x, y) => x.a - y.a)
      for (const x of list) if (x.id < 0) x.id = b.vertex(v3.add(p, x.q))
      for (const x of list) { ring.push(x.id); const u = v3.norm(x.q); off.push(c ? v3.dot(u, c) - v3.dot(u, C) : 0) }
      const ends = [...list.map((x) => x.id), spots[at(j)]]
      for (let k = i, from = 0; k < j; k++) { const to = ends.indexOf(spots[at(k + 1)], from + 1); pieces[at(k)] = ends.slice(from, to + 1); from = to }
    }
    f.corners.forEach((k, i) => instead.set(k, pieces[i].slice().reverse()))
    if (!f.open) caps.push({ ring, at: p, w, C, off, mat: m.FM[owner[f.corners[0]]] })
  }
  const crossed = new Set<number>()
  for (let f = 0; f < m.nf; f++) {
    const poly: number[] = [], soft = m.softOf(f), kept: number[] = [], touched: number[] = []
    for (let k = m.FO[f]; k < m.FO[f + 1]; k++) {
      const more = instead.get(k)
      if (more) { touched.push(m.FV[k]); for (const id of more) { poly.push(id); kept.push(0, 0, 0) } }
      else { poly.push(m.FV[k]); for (let c = 0; c < 3; c++) kept.push(soft ? soft[(k - m.FO[f]) * 3 + c] : 0) }
    }
    if (touched.length && m.FO[f + 1] - m.FO[f] > 3) {
      const z: Vec3 = [N[f * 3], N[f * 3 + 1], N[f * 3 + 2]], x = v3.norm(v3.cross(Math.abs(z[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0], z)), y = v3.cross(z, x), clean = poly.filter((a, i) => a !== poly[(i + 1) % poly.length])
      if (!isSound(clean, (i) => { const q: Vec3 = [b.P[i * 3], b.P[i * 3 + 1], b.P[i * 3 + 2]]; return [v3.dot(q, x), v3.dot(q, y)] })) for (const v of touched) crossed.add(v)
    }
    b.face(poly, m.regionOf(f), m.FM[f], soft ? kept : undefined)
  }
  for (const cap of caps) fill(b, cap, n, tag)
  return { mesh: b.build(), crossed }
}

/** El centro (visto desde la esquina) de la esfera que toca cada arista a distancia w: su proyección en todas es w. Con más de tres, la que mejor. */
function touching(D: readonly Vec3[], w: number): Vec3 {
  const A = [0, 0, 0, 0, 0, 0], r: [number, number, number] = [0, 0, 0]
  for (const d of D) { A[0] += d[0] * d[0]; A[1] += d[0] * d[1]; A[2] += d[0] * d[2]; A[3] += d[1] * d[1]; A[4] += d[1] * d[2]; A[5] += d[2] * d[2]; for (let c = 0; c < 3; c++) r[c] += d[c] * w }
  for (const k of [0, 3, 5]) A[k] += 1e-9
  const c0: Vec3 = [A[0], A[1], A[2]], c1: Vec3 = [A[1], A[3], A[4]], c2: Vec3 = [A[2], A[4], A[5]], det = v3.dot(c0, v3.cross(c1, c2))
  return [v3.dot(r, v3.cross(c1, c2)) / det, v3.dot(c0, v3.cross(r, c2)) / det, v3.dot(c0, v3.cross(c1, r)) / det]
}

/** La tapa: plana si lo es, o en anillos que se cierran sobre la esfera. */
function fill(b: MeshBuilder, { ring, at, w, C, off, mat }: { ring: number[]; at: Vec3; w: number; C: Vec3; off: number[]; mat: number }, n: number, tag: string): void {
  const Q = ring.map((i): Vec3 => v3.sub([b.P[i * 3], b.P[i * 3 + 1], b.P[i * 3 + 2]], at)), M = ring.length, mid = v3.scale(Q.reduce((s, q) => v3.add(s, q), [0, 0, 0] as Vec3), 1 / M)
  if (n === 1) {
    const z = v3.norm(Q.reduce((s, q, i) => v3.add(s, v3.cross(q, Q[(i + 1) % M])), [0, 0, 0] as Vec3))
    if (M < 4 || Q.every((q) => Math.abs(v3.dot(v3.sub(q, mid), z)) < 0.01 * w)) { b.face(ring, tag, mat); return }
  }
  /** Desde la esquina hacia `q`, dónde está la esfera. `t`: 0 en el borde, 1 en el centro. */
  const onto = (q: Vec3, i: number, t: number): number => {
    const l = v3.len(q)
    if (n === 1 || l < 1e-12) return b.vertex(v3.add(at, q))
    const u = v3.scale(q, 1 / l), h = v3.dot(u, C) + (1 - t) * off[i]
    return b.vertex(v3.add(at, h > w ? v3.scale(u, h - Math.sqrt(h * h - w * w)) : q))
  }
  const rings = n === 1 ? 1 : Math.max(1, Math.round(n * 0.6)), centre = onto(mid, 0, 1)
  let last = ring
  for (let k = 1; k < rings; k++) { const t = k / rings, now = Q.map((q, i) => onto(v3.lerp(q, mid, t), i, t)); for (let i = 0; i < M; i++) b.face([last[i], last[(i + 1) % M], now[(i + 1) % M], now[i]], tag, mat); last = now }
  for (let i = 0; i < M; i++) b.face([last[i], last[(i + 1) % M], centre], tag, mat)
}
