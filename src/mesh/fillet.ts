// Redondear por donde se encuentran dos superficies curvas: la junta de dos tubos, un asa en una taza. Ahí la arista es una línea quebrada de tramos muy
// desiguales, porque a cada paso la cortan las facetas de una y de otra, y el bisel de vértice en vértice (bevel.ts) no cabe entre ellos: sale con dientes.
//
// Aquí la arista se trata como una curva. Se anda por ella a pasos iguales y, en cada uno, se camina por la superficie de cada lado `width` metros, cruzando
// facetas como si estuviera extendida. Los puntos a los que se llega son los dos raíles del canto: se cortan las caras por ellos, se quita lo que queda en
// medio y se tiende el perfil de uno a otro. Donde un raíl cruza una faceta se pone otra costilla, y así todo casa sin puntos sueltos.

import { type Vec3, v3 } from "../math/vec.ts"
import { collapse } from "./cleanup.ts"
import { MeshBuilder, PolyMesh, foldedFace } from "./mesh.ts"
import { fillRim } from "./planar.ts"
import type { Shape } from "./profile.ts"
import { softened } from "./soft.ts"
import { crossSurface } from "./trace.ts"
import { lazily } from "../core/lazy.ts"

const tangle = lazily(import.meta.url)<typeof import("./tangle.ts")>("./tangle.ts")

export type Filleted = {
  mesh: PolyMesh
  /** De qué cara sale cada una; -1, las del canto. */
  from: Int32Array
  /** De qué vértice sale cada uno; -1, los nuevos. */
  verts: Int32Array
  /** Qué parte de la anchura pedida ha cabido. */
  scale: number
}
/**
 * Una cadena de aristas: sus vértices, en orden. Cerrada, el último sigue en el primero; si no, el canto mengua hasta nada en las puntas. `corner`: qué puntas
 * no menguan porque ahí se juntan otras cadenas del mismo grupo, y entre todas hacen una esquina.
 */
export type Chain = { verts: number[]; closed: boolean; corner?: readonly [boolean, boolean] }
/** Una esquina ya abierta: el final de la franja de cada canto, de la cara i a la i + 1, y hacia dónde miran las caras y van los cantos. */
export type Nook = { sides: number[][]; normals: Vec3[]; dirs: Vec3[]; at: Vec3 }

/** Un sitio de la superficie. `along`: hacia dónde se iba al llegar. */
type Spot = { f: number; p: Vec3; along: Vec3 }
/** Un punto de un raíl. `u`: a qué altura de la cadena, en costillas. `edge`: si cruza una arista, cuál; `v`: si es un vértice que ya había; `f`: la cara por la que se llega a él. */
type Node = { u: number; p: Vec3; f: number; edge?: readonly [number, number]; v?: number; /** Es la esquina de una cara, compartida con el raíl de otra cadena: cuál. */ k?: string }

/** Las aristas más dobladas que esto son un canto: por ahí no se pasa. */
const SMOOTH = Math.cos((46 * Math.PI) / 180)
/** Dos costillas más juntas que esta parte de un paso se hacen una. */
const CLOSE = 0.15

/** Las cadenas de unas aristas que no se cruzan con otras: vueltas enteras o líneas con las dos puntas sueltas. */
export function chainsOf(m: PolyMesh, keys: Iterable<number>): Chain[] {
  const at = new Map<number, number[]>(), out: Chain[] = [], done = new Set<number>()
  for (const k of keys) { const [a, b] = m.edgeFromKey(k); for (const [v, w] of [[a, b], [b, a]]) { const l = at.get(v); if (l) l.push(w); else at.set(v, [w]) } }
  const walk = (from: number, to: number): number[] => {
    const line = [from]
    for (let prev = from, v = to; ; ) {
      line.push(v)
      const next = at.get(v)!
      if (next.length !== 2 || v === from) return line
      const go = next[0] === prev ? next[1] : next[0]
      prev = v
      v = go
    }
  }
  const tell = (line: number[]): void => { for (let i = 0; i + 1 < line.length; i++) done.add(m.edgeKey(line[i], line[i + 1])) }
  for (const [v, next] of at) if (next.length !== 2) for (const w of next) if (!done.has(m.edgeKey(v, w))) {
    const line = walk(v, w)
    tell(line)
    if (next.length === 1 && at.get(line[line.length - 1])!.length === 1) out.push({ verts: line, closed: false })
  }
  for (const [v, next] of at) if (next.length === 2 && !done.has(m.edgeKey(v, next[0]))) {
    const line = walk(v, next[0])
    tell(line)
    if (line.length > 3) out.push({ verts: line.slice(0, -1), closed: true })
  }
  return out
}

/** Los grupos de cadenas que se encuentran en esquinas: tres cantos o más, y ninguno que se quede sin redondear en ellas. */
export function netsOf(m: PolyMesh, keys: ReadonlySet<number>): Chain[][] {
  const at = new Map<number, number[]>(), out: Chain[][] = [], seen = new Set<number>()
  for (const k of keys) { const [a, b] = m.edgeFromKey(k); for (const [v, w] of [[a, b], [b, a]]) { const l = at.get(v); if (l) l.push(w); else at.set(v, [w]) } }
  for (const [v0, l0] of at) if (l0.length > 2 && !seen.has(v0)) {
    const net: Chain[] = [], nodes = [v0]
    let whole = true
    seen.add(v0)
    for (let q = 0; q < nodes.length; q++) for (const w of at.get(nodes[q])!) {
      const verts = [nodes[q], w]
      for (let l = at.get(w)!; l.length === 2; l = at.get(verts[verts.length - 1])!) { const go = l[0] === verts[verts.length - 2] ? l[1] : l[0]; if (go === verts[0] || verts.length > keys.size) break; verts.push(go) }
      const end = verts[verts.length - 1], many = at.get(end)!.length
      if (many === 2) { whole = false; continue }
      if (many > 2 && !seen.has(end)) { seen.add(end); nodes.push(end) }
      // Cada cadena se encuentra dos veces, una desde cada punta
      if (many === 1 || nodes[q] < end || (nodes[q] === end && verts[1] < verts[verts.length - 2])) net.push({ verts, closed: false, corner: [true, many > 2] })
    }
    if (whole && net.length) out.push(net)
  }
  return out
}

type Ask = { width: number; widthAt?: (key: number, v: number) => number; shape: Shape; tag: string; slot: number; stop: ReadonlySet<number>; fresh?: Uint8Array; leftFirst: (chain: Chain) => boolean; smooth?: number; /** Tapa una esquina con las franjas ya puestas. */ nook?: (b: MeshBuilder, nook: Nook) => void }

/**
 * Redondea una cadena, o varias que se encuentran en esquinas. `widthAt`: la anchura en cada punto de la cadena, en metros desde su principio; `fresh`: caras por
 * las que no se pasa. null si no se puede.
 */
export function fillet(m: PolyMesh, chains: readonly Chain[], o: Ask): Filleted | null {
  const edges = m.edges(), N = m.faceNormals(), normal = (f: number): Vec3 => [N[f * 3], N[f * 3 + 1], N[f * 3 + 2]], smooth = (a: number, b: number): readonly number[] | null => { const key = m.edgeKey(a, b), f = edges.get(key)!; return f.length === 2 && !o.stop.has(key) && v3.dot(normal(f[0]), normal(f[1])) >= SMOOTH ? f : null }
  const corners = chains.some((c) => c.corner) ? cornersOf(m, chains, o, smooth) : new Map<number, Sector[]>()
  if (!corners) return null
  const lines = chains.map((c) => lineOf(m, c, o, smooth, corners))
  if (lines.some((l) => !l)) return null
  for (const scale of [1, 0.85, 0.7, 0.55, 0.4, 0.28, 0.18]) {
    const spots = kneesOf(m, corners, scale * o.width, o, smooth), rails = spots && lines.map((l) => { const a = l!.rails(scale, spots); return a })
    if (!rails || rails.some((r) => !r)) continue
    const made = build(m, lines.map((l, i) => ({ ...l!, ...rails[i]! })), corners, o, smooth)
    if (made) return { ...made, scale }
  }
  return null
}

/** Las caras entre dos cantos de una esquina, y hacia dónde va cada uno (el de la derecha es el siguiente). */
type Sector = { faces: number[]; /** El otro extremo de la primera arista de cada canto. */ from: number; to: number; ways: readonly [Vec3, Vec3]; normal: Vec3 }
type Smooth = (a: number, b: number) => readonly number[] | null
/** Las esquinas de unas cadenas: sus sectores, en orden alrededor del vértice. null si alguna no la rodean del todo cantos y superficie lisa. */
function cornersOf(m: PolyMesh, chains: readonly Chain[], o: Ask, smooth: Smooth): Map<number, Sector[]> | null {
  const out = new Map<number, Sector[]>(), [off, list] = m.vertexFaces(), way = new Map<string, Vec3>()
  // Hacia dónde sale cada canto: a un ancho de distancia, que su primer tramo puede ser cualquier cosa
  for (const c of chains) if (c.corner) c.corner.forEach((is, e) => {
    if (!is) return
    const v = e ? c.verts.toReversed() : c.verts, a = m.vert(v[0])
    let k = 1
    while (k + 1 < v.length && v3.dist(m.vert(v[k]), a) < o.width) k++
    way.set(`${v[0]}:${v[1]}`, v3.norm(v3.sub(m.vert(v[k]), a)))
    out.set(v[0], [])
  })
  for (const v of out.keys()) {
    const faces = [...list.subarray(off[v], off[v + 1])], next = new Map<number, [number, number]>()
    for (const f of faces) { const l = m.face(f), i = l.indexOf(v); next.set(l[(i + 1) % l.length], [f, l[(i + l.length - 1) % l.length]]) }
    const start = [...next.keys()].find((x) => way.has(`${v}:${x}`))
    if (start === undefined || next.size !== faces.length) return null
    const sectors: Sector[] = []
    let x = start, mine: number[] = [], from = start
    for (let guard = 0; guard < faces.length; guard++) {
      const got = next.get(x)
      if (!got) return null
      mine.push(got[0])
      x = got[1]
      const go = way.get(`${v}:${x}`)
      if (go) { sectors.push({ faces: mine, from, to: x, ways: [way.get(`${v}:${from}`)!, go], normal: v3.norm(mine.reduce((s, f) => v3.add(s, v3.scale(m.faceNormal(f), m.faceArea(f))), [0, 0, 0] as Vec3)) }); mine = []; from = x }
      // Un canto vivo que no se redondea acaba aquí: con eso no se sabe
      else if (!smooth(v, x)) return null
    }
    if (x !== start || mine.length || sectors.length < 3) return null
    out.set(v, sectors)
  }
  return out
}
/** Dónde se juntan los dos raíles de cada cara de una esquina: a `width` de sus dos cantos. null si no se llega. */
function kneesOf(m: PolyMesh, corners: ReadonlyMap<number, Sector[]>, width: number, o: Ask, smooth: Smooth): Map<string, Spot> | null {
  const out = new Map<string, Spot>()
  for (const [v, sectors] of corners) for (let i = 0; i < sectors.length; i++) {
    const { faces, ways: [a, b] } = sectors[i], P = m.vert(v), first = m.faceNormal(faces[0]), last = m.faceNormal(faces[faces.length - 1]), x = v3.norm(v3.cross(first, a)), y = v3.norm(v3.cross(b, last)), c = v3.dot(x, y)
    if (c < -0.94) return null
    const d = v3.scale(v3.add(x, y), 1 / (1 + c)), far = v3.len(d) * width
    let best: Spot | null = null
    for (const f of faces) {
      const n = m.faceNormal(f), e = v3.norm(v3.sub(d, v3.scale(n, v3.dot(d, n)))), l = m.face(f), k = l.indexOf(v), out1 = v3.sub(m.vert(l[(k + 1) % l.length]), P), in1 = v3.sub(m.vert(l[(k + l.length - 1) % l.length]), P)
      // La cara por la que se sale: la que tiene esa dirección entre sus dos lados
      const wide = v3.dot(v3.cross(out1, in1), n) >= 0, s = v3.dot(v3.cross(out1, e), n) >= -1e-12, t = v3.dot(v3.cross(e, in1), n) >= -1e-12
      if (!(wide ? s && t : s || t)) continue
      const p = v3.add(P, v3.scale(e, 1e-4 * width))
      best = walkOn(m, f, p, e, far * (1 - 1e-4), [-1, -1], o, smooth)
      if (best) break
    }
    if (!best) return null
    out.set(`${v}:${i}`, best)
  }
  return out
}

/** Camina por la superficie en línea recta desde un punto de una cara. Si algo corta el paso, null. */
function walkOn(m: PolyMesh, f0: number, p0: Vec3, d0: Vec3, far: number, skip: readonly [number, number], o: Ask, smooth: Smooth): Spot | null {
  /** Hacia dentro de una cara, desde la arista a → b tal como ella la recorre. */
  const inward = (f: number, a: number, b: number): Vec3 => v3.norm(v3.cross(m.faceNormal(f), v3.sub(m.vert(b), m.vert(a))))
  let f = f0, p = p0, d = d0, left = far, from: readonly [number, number] = skip
  for (let guard = 0; guard < 256; guard++) {
    if (o.fresh?.[f]) return null
    const nf = m.faceNormal(f), side = v3.cross(nf, d), vs = m.face(f)
    let best = Infinity, ea = -1, eb = -1
    for (let i = 0; i < vs.length; i++) {
      const a = vs[i], b = vs[(i + 1) % vs.length]
      if ((a === from[0] && b === from[1]) || (a === from[1] && b === from[0])) continue
      const A = v3.sub(m.vert(a), p), B = v3.sub(m.vert(b), p), x = v3.dot(A, side), y = v3.dot(B, side)
      // Sale por donde el borde pasa de la derecha a la izquierda de su camino
      if (!(x <= 0 && y > 0)) continue
      const t = v3.dot(A, d) + (v3.dot(B, d) - v3.dot(A, d)) * (x / (x - y))
      if (t >= -1e-9 * far && t < best) { best = t; ea = a; eb = b }
    }
    if (ea < 0) return null
    if (best >= left) return { f, p: v3.add(p, v3.scale(d, left)), along: d }
    const near = smooth(ea, eb)
    if (!near) return null
    const g = near[0] === f ? near[1] : near[0], u = v3.norm(v3.sub(m.vert(eb), m.vert(ea))), A = v3.sub(m.vert(ea), p), x = v3.dot(A, side), y = v3.dot(v3.sub(m.vert(eb), p), side)
    p = v3.lerp(m.vert(ea), m.vert(eb), x / (x - y))
    left -= best
    d = v3.norm(v3.add(v3.scale(u, v3.dot(d, u)), v3.scale(inward(g, eb, ea), Math.max(1e-9, -v3.dot(d, inward(f, ea, eb))))))
    from = [ea, eb]
    f = g
  }
  return null
}

type Rail = { nodes: Node[]; ends: (Spot | null)[] }
/** Una costilla: dónde cae en la cadena, y hacia dónde va ahí. `tip`: es la de una esquina. */
type Rib = { i: number; t: number; p: Vec3; way: Vec3; tip: boolean }
type Line = { chain: Chain; pos: Vec3[]; left: number[]; right: number[]; total: number; step: number; rails: (scale: number, knees: ReadonlyMap<string, Spot>) => { A: Rail; D: Rail; ribs: Rib[] } | null }
/** Una cadena lista para andar por ella. */
function lineOf(m: PolyMesh, chain: Chain, o: Ask, smooth: Smooth, corners: ReadonlyMap<number, Sector[]>): Line | null {
  const { verts, closed } = chain, n = verts.length, sides = closed ? n : n - 1, edges = m.edges(), normal = (f: number): Vec3 => m.faceNormal(f), pos = verts.map((v) => m.vert(v))
  /** La cara que recorre la arista de `a` a `b`, o −1. */
  const runs = (a: number, b: number): number => (edges.get(m.edgeKey(a, b)) ?? []).find((f) => { const vs = m.face(f); return vs[(vs.indexOf(a) + 1) % vs.length] === b }) ?? -1
  const left: number[] = [], right: number[] = [], start = [0]
  for (let i = 0; i < sides; i++) {
    const a = verts[i], b = verts[(i + 1) % n]
    if (edges.get(m.edgeKey(a, b))?.length !== 2) return null
    left.push(runs(a, b))
    right.push(runs(b, a))
    if (left[i] < 0 || right[i] < 0) return null
    start.push(start[i] + v3.dist(pos[i], pos[(i + 1) % n]))
  }
  const total = start[sides], full = (i: number): number => (o.widthAt ? o.widthAt(m.edgeKey(verts[i], verts[(i + 1) % n]), verts[i]) : o.width)
  // Los pasos: los que daría la malla si todos sus tramos fueran iguales, y ninguno mucho más corto que lo que se redondea
  const steps = Math.max(closed ? 8 : 4, Math.min(sides, Math.ceil(total / (0.2 * o.width)))), step = total / steps
  const on = (s: number): { i: number; p: Vec3; t: number } => {
    const x = closed ? ((s % total) + total) % total : Math.min(total, Math.max(0, s))
    let lo = 0, hi = sides
    while (hi - lo > 1) { const c = (lo + hi) >> 1; if (start[c] <= x) lo = c; else hi = c }
    const t = (x - start[lo]) / (start[lo + 1] - start[lo] || 1)
    return { i: lo, t, p: v3.lerp(pos[lo], pos[(lo + 1) % n], t) }
  }
  const tips = chain.corner ?? [false, false], place = (s: number): Omit<Rib, "tip"> => { const d = Math.max(step, o.width * 0.4), a = on(s - d).p, b = on(s + d).p; return { ...on(s), way: v3.norm(v3.sub(b, a)) } }
  // Los dos raíles de una punta en esquina, y a qué altura de la cadena caen
  const kneeKeys = tips.map((is, e) => { if (!is) return null; const v = verts[e ? n - 1 : 0], w = verts[e ? n - 2 : 1], l = corners.get(v)!, k = l.findIndex((x) => x.from === w); return e ? [`${v}:${(k + l.length - 1) % l.length}`, `${v}:${k}`] : [`${v}:${k}`, `${v}:${(k + l.length - 1) % l.length}`] })
  const ribsAt = (knees: ReadonlyMap<string, Spot>): Rib[] | null => {
    if (!tips[0] && !tips[1]) {
      // Un poco corridos, para no empezar a andar justo en un vértice, donde no se sabe en qué cara se está
      const shift = closed ? 0.37 : 0.0137
      return Array.from({ length: closed ? steps : steps + 1 }, (_, j) => ({ ...place((j + shift) * step), tip: false }))
    }
    // De esquina a esquina: la primera costilla de verdad, pasados los dos raíles que llegan a ella
    const ends = tips.map((is, e) => { if (!is) return null; const v = m.vert(verts[e ? n - 1 : 0]), sec = corners.get(verts[e ? n - 1 : 0])!.find((x) => x.from === verts[e ? n - 2 : 1])!, way = sec.ways[0], far = kneeKeys[e]!.map((k) => v3.dot(v3.sub(knees.get(k)!.p, v), way)); return { way, far: Math.max(0, ...far), knee: Math.max(0, (far[0] + far[1]) / 2), v } })
    const s0 = ends[0] ? ends[0].far + 0.4 * step : 0.0137 * step, s1 = total - (ends[1] ? ends[1].far + 0.4 * step : 0)
    if (s1 < s0) return null
    const count = Math.max(1, Math.round((s1 - s0) / step)), out: Rib[] = Array.from({ length: s1 - s0 < 0.2 * step ? 1 : count + 1 }, (_, j) => ({ ...place(s0 + ((s1 - s0) * j) / count), tip: false }))
    if (ends[0]) out.unshift({ i: 0, t: 0, p: v3.add(ends[0].v, v3.scale(ends[0].way, ends[0].knee)), way: ends[0].way, tip: true })
    if (ends[1]) out.push({ i: sides - 1, t: 1, p: v3.add(ends[1].v, v3.scale(ends[1].way, ends[1].knee)), way: v3.neg(ends[1].way), tip: true })
    return out
  }

  /** De un punto de un raíl al siguiente, por la superficie: las aristas que cruza, en orden. null si no se llega. */
  const across = (a: Spot, b: Spot, ua: number, ub: number, end?: number): Node[] | null =>
    crossSurface(m, a, b, { pass: smooth, shut: (f) => !!o.fresh?.[f], end })?.map((h) => ({ u: ua + (ub - ua) * h.t, p: h.p, f: h.f, edge: h.edge })) ?? null

  /** El raíl de un lado, en el sentido de la cadena. */
  const rail = (side: 1 | -1, scale: number, spots: readonly Rib[], knees: ReadonlyMap<string, Spot>): Rail | null => {
    const ends: (Spot | null)[] = [], ribs = spots.length
    for (let j = 0; j < ribs; j++) {
      if (spots[j].tip) { ends.push(knees.get(kneeKeys[j ? 1 : 0]![side > 0 ? 0 : 1])!); continue }
      const { i, p, t, way } = spots[j], f = side > 0 ? left[i] : right[i], a = verts[i], b = verts[(i + 1) % n]
      let w = scale * (full(i) * (1 - t) + (o.widthAt ? o.widthAt(m.edgeKey(a, b), b) : o.width) * t)
      if (!closed && !(tips[0] && tips[1])) {
        const near = Math.min(tips[0] ? Infinity : j, tips[1] ? Infinity : ribs - 1 - j) * step
        if (near === 0) { ends.push(null); continue }
        if (near < 1.5 * w) w *= Math.sqrt(1 - (1 - near / (1.5 * w)) ** 2)
      }
      const nf = normal(f), d = v3.norm(v3.cross(nf, v3.scale(way, side))), s = walkOn(m, f, p, d, w, [a, b], o, smooth)
      if (!s) return null
      ends.push(s)
    }
    const nodes: Node[] = [], tip = (j: number): Node => ends[j] ? { u: j, p: ends[j]!.p, f: ends[j]!.f, ...(spots[j].tip ? { k: kneeKeys[j ? 1 : 0]![side > 0 ? 0 : 1] } : {}) } : { u: j, p: spots[j].p, f: -1, v: verts[j ? n - 1 : 0] }
    for (let j = 0; j < ribs; j++) {
      const k = (j + 1) % ribs, a = ends[j], b = ends[k]
      nodes.push(tip(j))
      if (!closed && j === ribs - 1) break
      // Que no se cruce consigo mismo: cada paso va en el sentido de la cadena
      const p = a?.p ?? spots[j].p, q = b?.p ?? spots[k].p
      if (v3.dot(v3.sub(q, p), v3.add(spots[j].way, spots[k].way)) <= (spots[j].tip || spots[k].tip ? 0 : 0.1 * step)) return null
      let hits: Node[] | null
      if (a && b) hits = across(a, b, j, j + 1)
      // De una punta se sale (o a ella se llega) por la cara suya que toque
      else if (b) hits = across(b, { f: -1, p, along: p }, j + 1, j, verts[0])?.reverse().map((h) => ({ ...h, f: edges.get(m.edgeKey(h.edge![0], h.edge![1]))!.find((g) => g !== h.f)! })) ?? null
      else if (a) hits = across(a, { f: -1, p: q, along: q }, j, j + 1, verts[n - 1])
      else hits = null
      if (!hits) return null
      nodes.push(...hits)
    }
    return { nodes, ends }
  }

  return { chain, pos, left, right, total, step, rails(scale, knees) {
    const ribs = ribsAt(knees)
    if (!ribs) return null
    // Una curva: de una costilla a otra no dobla más que un pentágono
    for (let j = 0; j < (closed ? ribs.length : ribs.length - 1); j++) if (v3.dot(ribs[j].way, ribs[(j + 1) % ribs.length].way) < 0.3) return null
    const A = rail(1, scale, ribs, knees), D = A && rail(-1, scale, ribs, knees)
    return A && D ? { A, D, ribs } : null
  } }
}

/** Corta por los raíles, quita lo de en medio y tiende los perfiles; en las esquinas, la tapa. */
function build(m: PolyMesh, lines: (Line & { A: Rail; D: Rail; ribs: Rib[] })[], corners: ReadonlyMap<number, Sector[]>, o: Ask, smooth: Smooth): Omit<Filleted, "scale"> | null {
  const edges = m.edges(), normal = (f: number): Vec3 => m.faceNormal(f)
  // La cara por la que pasa cada tramo de un raíl: la del punto al que llega, si no es un cruce de otra
  const b = new MeshBuilder(), from: number[] = [], cut = new Map<number, { t: number; id: number; out: number }[]>(), inside = new Map<number, [number, number][]>(), kneeIds = new Map<string, number>(), laid: { pairs: [Node, Node][]; ia: number[]; id: number[] }[] = []
  b.appendVertices(m)
  for (const line of lines) { const r = lay(line); if (!r) return null; laid.push(r) }
  for (const l of cut.values()) l.sort((x, y) => x.t - y.t)

  function lay({ chain: { closed }, A, D, ribs }: (typeof lines)[number]): (typeof laid)[number] | null {
    const turns = closed ? ribs.length : ribs.length - 1
    // De cada raíl sobran los puntos sueltos que caen junto a un cruce, y cada uno necesita uno a la altura de los del otro
    const thin = ({ nodes }: Rail): Node[] => nodes.filter((q) => q.edge || q.v !== undefined || q.k || !nodes.some((x) => x.edge && Math.min(Math.abs(x.u - q.u), closed ? Math.abs(Math.abs(x.u - q.u) - turns) : Infinity) < CLOSE)).sort((x, y) => x.u - y.u)
    const la = thin(A), ld = thin(D), pairs: [Node, Node][] = []
    if (la.length < (closed ? 3 : 2) || ld.length < (closed ? 3 : 2)) return null
    const tipped = (q: Node): boolean => q.k !== undefined || q.v !== undefined
    /** El punto de un raíl a una altura en la que no tiene ninguno. */
    const between = (list: Node[], u: number): Node => {
      let i = list.findIndex((q) => q.u > u)
      const b = i < 0 ? list[0] : list[i], a = i > 0 ? list[i - 1] : list[list.length - 1], ua = a.u > u ? a.u - turns : a.u, ub = b.u < u ? b.u + turns : b.u
      return { u, p: v3.lerp(a.p, b.p, (u - ua) / (ub - ua || 1)), f: b.f >= 0 ? b.f : a.f }
    }
    for (let i = 0, j = 0; i < la.length || j < ld.length; ) {
      const a = la[i], d = ld[j]
      // Una punta va con la del otro raíl, y con nadie más; y si entre los dos cae otro punto, ese iría hacia atrás
      if (a && d && Math.abs(a.u - d.u) < CLOSE && tipped(a) === tipped(d) && !(la[i + 1]?.u < d.u) && !(ld[j + 1]?.u < a.u)) { pairs.push([a, d]); i++; j++ }
      else if (a && (!d || a.u < d.u)) { pairs.push([a, between(ld, a.u)]); i++ }
      else { pairs.push([between(la, d.u), d]); j++ }
    }
    const put = (list: Node[], side: 1 | -1): number[] | null => {
      const ids = list.map((q) => { if (q.v !== undefined) return q.v; if (!q.k) return b.vertex(q.p); let v = kneeIds.get(q.k); if (v === undefined) kneeIds.set(q.k, (v = b.vertex(q.p))); return v }), count = list.length
      for (let i = 0; i < (closed ? count : count - 1); i++) {
        const j = (i + 1) % count, a = list[i], c = list[j]
        // De un cruce se sale a la cara de enfrente
        const f = c.edge ? c.f : c.v !== undefined ? shared(a, c) : c.f, [x, y] = side > 0 ? [ids[i], ids[j]] : [ids[j], ids[i]]
        if (f < 0) return null
        const l = inside.get(f)
        if (l) l.push([x, y])
        else inside.set(f, [[x, y]])
      }
      list.forEach((q, i) => {
        if (!q.edge) return
        const [x, y] = q.edge, key = m.edgeKey(x, y), lo = Math.min(x, y), t = v3.dist(q.p, m.vert(lo)) / (v3.dist(m.vert(x), m.vert(y)) || 1), l = cut.get(key) ?? [], g = edges.get(key)!.find((h) => h !== q.f)!
        // `out`: de qué cara sale el raíl por ahí, tal como lo recorre la superficie que se queda
        l.push({ t, id: ids[i], out: side > 0 ? q.f : g })
        cut.set(key, l)
      })
      return ids
    }
    /** La cara que comparten un punto suelto o un cruce y una punta de la cadena. */
    function shared(a: Node, c: Node): number {
      const near = a.edge ? edges.get(m.edgeKey(a.edge[0], a.edge[1]))! : [a.f]
      return near.find((f) => m.face(f).includes(c.v!) && (!a.edge || f !== a.f)) ?? near.find((f) => m.face(f).includes(c.v!)) ?? -1
    }
    const ia = put(pairs.map((p) => p[0]), 1), id = put(pairs.map((p) => p[1]), -1)
    return ia && id ? { pairs, ia, id } : null
  }
    // Las puntas de una cadena abierta: de qué cara sale y a cuál llega cada raíl
    const corner = new Map<string, boolean>()
    for (const [f, l] of inside) for (const [x, y] of l) {
      if (x < m.nv) corner.set(`${f}:${x}`, false)
      if (y < m.nv) corner.set(`${f}:${y}`, true)
    }

    // Cada cara cortada se queda con lo de fuera; lo de dentro llega hasta la cadena y se va
    const touched = new Set<number>(inside.keys()), state = new Int8Array(m.nf), queue: number[] = [], keep = new Map<number, [number, number][]>(), lineKeys = new Set(lines.flatMap(({ chain: { verts, closed } }) => verts.slice(closed ? 0 : 1).map((v, i) => m.edgeKey(verts[closed ? (i + verts.length - 1) % verts.length : i], v)))), pos = lines.flatMap((l) => l.pos), stride = Math.max(...lines.map((l) => l.total / l.left.length))
    for (const key of cut.keys()) for (const f of edges.get(key)!) touched.add(f)
    for (const f of touched) {
      const vs = m.face(f), ring: { id: number; key: number; turn: boolean | null }[] = []
      vs.forEach((a, i) => {
        const c = vs[(i + 1) % vs.length], key = m.edgeKey(a, c), l = cut.get(key) ?? []
        ring.push({ id: a, key, turn: corner.get(`${f}:${a}`) ?? null })
        for (const h of a < c ? l : l.toReversed()) ring.push({ id: h.id, key, turn: h.out === f })
      })
      const first = ring.findIndex((r) => r.turn !== null)
      // Una cara a la que todos los cantos rodean (el lado de una caja): los raíles dan la vuelta por dentro, y se queda lo que encierran
      if (first < 0) { if (!ring.every((r) => lineKeys.has(r.key))) return null; keep.set(f, inside.get(f)!); continue }
      const rim: [number, number][] = []
      let now = false
      for (let i = 0; i < ring.length; i++) {
        const r = ring[(first + i) % ring.length], next = ring[(first + i + 1) % ring.length]
        if (r.turn !== null) {
          if (i && r.turn === now) return null
          now = r.turn
        }
        if (now) {
          if (lineKeys.has(r.key)) return null
          rim.push([r.id, next.id])
        } else if (!lineKeys.has(r.key) && r.id < m.nv && next.id < m.nv) for (const g of edges.get(r.key)!) if (g !== f && !touched.has(g) && !state[g]) { state[g] = 1; queue.push(g) }
      }
      keep.set(f, [...rim, ...(inside.get(f) ?? [])])
    }
    for (const f of lines.flatMap((l) => [...l.left, ...l.right])) if (!touched.has(f) && !state[f]) { state[f] = 1; queue.push(f) }
    const reach = 4 * o.width
    while (queue.length) {
      const f = queue.pop()!, vs = m.face(f)
      for (let i = 0; i < vs.length; i++) {
        const key = m.edgeKey(vs[i], vs[(i + 1) % vs.length])
        if (lineKeys.has(key)) continue
        if (cut.has(key) || !smooth(vs[i], vs[(i + 1) % vs.length])) return null
        for (const g of edges.get(key)!) if (!touched.has(g) && !state[g]) { state[g] = 1; queue.push(g) }
      }
      if (!pos.some((p) => v3.dist(p, m.vert(vs[0])) < reach + stride)) return null
    }
    const spot = (i: number): Vec3 => [b.P[i * 3], b.P[i * 3 + 1], b.P[i * 3 + 2]]
    for (let f = 0; f < m.nf; f++) {
      if (state[f]) continue
      const rim = keep.get(f)
      if (!rim) {
        if (b.copyFace(m, f) >= 0) from.push(f)
        continue
      }
      if (!rim.length) continue
      // Casi siempre es un solo contorno; si no (o si sale del revés), se parte en el plano de la cara
      const nf = normal(f), X = v3.norm(v3.cross(Math.abs(nf[0]) < 0.8 ? [1, 0, 0] : [0, 1, 0], nf)), Y = v3.cross(nf, X), at = (i: number): [number, number] => { const p = spot(i); return [v3.dot(p, X), v3.dot(p, Y)] }, next = new Map(rim)
      let polys: number[][] | null = null
      if (next.size === rim.length) {
        const loop = [rim[0][0]]
        for (let v = next.get(loop[0]); v !== undefined && v !== loop[0] && loop.length <= rim.length; v = next.get(v)) loop.push(v)
        if (loop.length === rim.length) polys = [loop]
      }
      polys ??= fillRim(rim, at)
      if (!polys) return null
      for (const p of polys) {
        let area = 0
        for (let i = 0; i < p.length; i++) { const [x, y] = at(p[i]), [u, w] = at(p[(i + 1) % p.length]); area += x * w - u * y }
        if (area < -1e-12 * o.width) return null
        if (b.face(p, m.regionOf(f), m.FM[f]) >= 0) from.push(f)
      }
    }

    // El perfil: el codo de cada costilla está donde se cortan las dos superficies, seguidas en línea recta desde los raíles. De faceta en faceta va a
    // saltos, así que se reparte entre las costillas de al lado
    const ends = new Map<string, number[]>()
    lines.forEach(({ chain, A, D, ribs: spots, step, left }, which) => {
    const { closed } = chain, ribs = spots.length, { pairs, ia, id } = laid[which], leftFirst = o.leftFirst(chain)
    let bend = A.ends.map((p, j): Vec3 => {
      const q = D.ends[j], s = spots[j].p
      // En una esquina el codo está en la propia arista
      if (!p || !q || spots[j].tip) return [0, 0, 0]
      const x = p.along, y = q.along, w = v3.sub(p.p, q.p), xy = v3.dot(x, y), den = 1 - xy * xy
      if (den < 1e-3) return [0, 0, 0]
      const a = (v3.dot(w, x) - v3.dot(w, y) * xy) / den, c = (v3.dot(w, x) * xy - v3.dot(w, y)) / den, far = v3.dist(p.p, s) + v3.dist(q.p, s)
      return a > 0 && c > 0 && a < far && c < far ? v3.sub(v3.lerp(v3.sub(p.p, v3.scale(x, a)), v3.sub(q.p, v3.scale(y, c)), 0.5), s) : [0, 0, 0]
    })
    /** Cada uno, con parte de lo que dicen sus vecinos. */
    const even = (l: Vec3[], k: number): Vec3[] => l.map((v, j) => (closed || (j && j < ribs - 1) ? v3.lerp(v, v3.scale(v3.add(l[(j + ribs - 1) % ribs], l[(j + 1) % ribs]), 0.5), k) : v))
    for (let pass = Math.min(24, 2 + Math.ceil((o.width / step) ** 2 / 2)); pass > 0; pass--) bend = even(bend, 0.5)
    // La cadena también va a saltos: se alisa sin que encoja, una de cal y otra de arena
    let line = spots.map((s) => s.p)
    for (let pass = 0; pass < 6; pass++) line = even(even(line, 0.5), -0.53)
    const elbow = line.map((p, j) => v3.add(p, bend[j]))
    const cols = pairs.map(([p, q], i) => {
      if (p.v !== undefined) return new Array<number>(o.shape.parts + 1).fill(ia[i])
      const j = Math.floor(p.u), K = v3.lerp(elbow[j % ribs], elbow[(j + 1) % ribs], p.u - j)
      const x = v3.sub(p.p, K), y = v3.sub(q.p, K), beta = Math.PI - Math.acos(Math.min(1, Math.max(-1, v3.dot(x, y) / (v3.len(x) * v3.len(y) || 1)))), w = o.shape.at(beta), turned = !o.shape.even && !leftFirst
      return [ia[i], ...Array.from({ length: w.length }, (_, k) => { const [wa, wk, wd] = turned ? [w[w.length - 1 - k][2], w[w.length - 1 - k][1], w[w.length - 1 - k][0]] : w[k]; return b.vertex([0, 1, 2].map((c) => wa * p.p[c] + wk * K[c] + wd * q.p[c]) as Vec3) }), id[i]]
    })
    for (let c = 0; c < (closed ? cols.length : cols.length - 1); c++) {
      const u = cols[c], w = cols[(c + 1) % cols.length]
      for (let j = 0; j < o.shape.parts; j++) if (b.face([u[j], u[j + 1], w[j + 1], w[j]], o.tag, o.slot >= 0 ? o.slot : m.FM[left[0]]) >= 0) from.push(-1)
    }
    // En las esquinas, el final de la franja, mirado desde ella: de la cara de la izquierda a la de la derecha
    chain.corner?.forEach((is, e) => { if (!is) return; const v = chain.verts, col = cols[e ? cols.length - 1 : 0]; ends.set(`${v[e ? v.length - 1 : 0]}:${v[e ? v.length - 2 : 1]}`, e ? col.toReversed() : col) })
    })
    for (const [v, sectors] of corners) {
      const sides = sectors.map((sec) => ends.get(`${v}:${sec.to}`)?.toReversed())
      if (sides.some((l) => !l) || !o.nook) return null
      o.nook(b, { sides: sides as number[][], normals: sectors.map((sec) => sec.normal), dirs: sectors.map((sec) => sec.ways[1]), at: m.vert(v) })
      while (from.length < b.nf) from.push(-1)
    }
    // Los vértices que se quedan siguen en su orden, y detrás van los nuevos
    const used = new Uint8Array(b.nv), ids: number[] = []
    for (const v of b.FV) used[v] = 1
    for (let v = 0; v < used.length; v++) if (used[v]) ids.push(v < m.nv ? v : -1)
    // Donde un raíl pasa rozando una esquina quedan aristas de nada
    const whole = b.build(), shut = collapse(whole, 2e-3 * o.width), made = shut?.mesh ?? whole, source = shut ? shut.faces.map((f) => from[f]) : from, { open, crowded } = made.edges().tally, was = m.edges().tally
    if (open !== was.open || crowded !== was.crowded) return null
    // Si con esta anchura se cruza algo, se prueba con menos
    for (let f = 0; f < made.nf; f++) if ((source[f] < 0 || touched.has(source[f])) && foldedFace(made, f)) return null
    if (tangle().tangleWith(made, Uint8Array.from({ length: made.nf }, (_, f) => +(source[f] < 0)), 20_000)?.spots.length) return null
    return { mesh: rounded(m, made, source, o.smooth ?? 30), from: Int32Array.from(source), verts: Int32Array.from(shut ? shut.verts.map((v) => ids[v]) : ids) }
}

/** Lo cortado se sigue viendo redondo, y el canto sale de sus raíles mirando hacia donde mira ahí la superficie. */
function rounded(m: PolyMesh, made: PolyMesh, from: readonly number[], smooth: number): PolyMesh {
  const out = softened(made, (f) => (from[f] >= 0 ? { mesh: m, face: from[f] } : null), smooth)
  if (!out.soft) return out
  const S = out.soft, at = new Map<number, Vec3>()
  for (let f = 0; f < out.nf; f++) if (from[f] >= 0) for (let k = out.FO[f]; k < out.FO[f + 1]; k++) if (S[k * 3] || S[k * 3 + 1] || S[k * 3 + 2]) at.set(out.FV[k], [S[k * 3], S[k * 3 + 1], S[k * 3 + 2]])
  for (let f = 0; f < out.nf; f++) if (from[f] < 0) for (let k = out.FO[f]; k < out.FO[f + 1]; k++) { const s = at.get(out.FV[k]); if (s && v3.dot(s, out.faceNormal(f)) > 0.86) S.set(s, k * 3) }
  return out
}
