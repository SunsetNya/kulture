// La cuchilla: corta la malla por una línea de puntos, de uno a otro por la superficie, o proyectada desde un lado y atravesándolo todo. Cada arista que se
// cruza se parte una sola vez, para las dos caras que la comparten; dentro de cada cara, los tramos de la línea y el borde cierran los polígonos nuevos.

import { type Vec3, v3 } from "../math/vec.ts"
import { KultureError } from "../core/errors.ts"
import { PolyMesh } from "./mesh.ts"
import { type P2, area2 } from "./outline.ts"
import { fillRim } from "./planar.ts"
import { type Crossing, type Place, crossSurface, firstHit, nearestOn } from "./trace.ts"
import { creased, uncreased, warped } from "./warp.ts"

export type Cut = {
  mesh: PolyMesh
  /** Las aristas del corte, en la malla nueva. */
  line: Set<number>
  /** De qué cara sale cada una. */
  from: number[]
  /** Cuántas caras se han partido. */
  split: number
}
/** Un punto del corte: un vértice que ya había, uno en mitad de una arista o uno dentro de una cara. */
export type Knot = { p: Vec3; v?: number; edge?: readonly [number, number] }
/** Un tramo recto dentro de una cara. */
export type Leg = { a: Knot; b: Knot; f: number }

/** Hace un corte; si pisa caras alabeadas, otra vez con ellas en triángulos. */
function exactly(m: PolyMesh, legsOf: (m: PolyMesh) => Leg[], snap: number): Cut {
  let mesh = m, home: ArrayLike<number> | null = null
  const bent = new Set<number>()
  for (let round = 0; ; round++) {
    const legs = legsOf(mesh), more = legs.map((l) => (home ? home[l.f] : l.f)).filter((f) => !bent.has(f) && warped(m, f))
    if (!more.length || round > 8) {
      const cut = apply(mesh, legs, snap)
      if (!home) return cut
      const back = cut.from.map((f) => home![f]), { mesh: joined, of } = uncreased(m, cut.mesh, back, bent), line = new Set<number>()
      if (!of) return { ...cut, from: back }
      for (const k of cut.line) { const [a, b] = cut.mesh.edgeFromKey(k); line.add(joined.edgeKey(a, b)) }
      return { mesh: joined, line, from: Array.from(of, (f) => back[f]), split: cut.split }
    }
    for (const f of more) bent.add(f)
    ;({ mesh, home } = creased(m, bent))
  }
}

/** Corta por una línea de puntos que se apoya en la superficie. `facing`: desde dónde se mira; sin él, cada punto va al sitio más cercano. */
export function cutAlong(m: PolyMesh, path: readonly Vec3[], o: { closed?: boolean; facing?: Vec3; snap?: number }): Cut {
  const { min, max } = m.bbox(), size = v3.dist(min, max) || 1, snap = o.snap ?? size * 1e-5
  return exactly(m, (x) => along(x, path, o, size, snap), snap)
}
function along(m: PolyMesh, path: readonly Vec3[], o: { closed?: boolean; facing?: Vec3 }, size: number, snap: number): Leg[] {
  const { min } = m.bbox(), edges = m.edges(), view = o.facing && v3.norm(o.facing)
  const places: Place[] = path.map((p, i) => {
    const hit = view ? firstHit(m, v3.add(p, v3.scale(view, 2 * size + v3.len(v3.sub(p, min)))), v3.neg(view)) : nearestOn(m, p)
    if (!hit) throw new KultureError("no_effect", `El punto ${i + 1} de \`path\` no cae en la malla mirando desde \`facing\`.`, { path: `path[${i}]`, received: p })
    return hit
  })
  const legs: Leg[] = [], knots = places.map((p) => settle(m, p, snap)), [first, around] = m.vertexFaces(), pass = (a: number, b: number): readonly number[] | null => { const f = edges.get(m.edgeKey(a, b))!; return f.length === 2 ? f : null }
  /** Un punto en una arista es de sus dos caras, y en un vértice, de todas las suyas: se sale por la que toque. */
  const faces = (i: number): readonly number[] => { const k = knots[i]; return k.v !== undefined ? [...around.subarray(first[k.v], first[k.v + 1])] : k.edge ? edges.get(m.edgeKey(k.edge[0], k.edge[1]))! : [places[i].f] }
  for (let i = 0; i < places.length - (o.closed ? 0 : 1); i++) {
    const j = (i + 1) % places.length, from = faces(i), to = faces(j)
    let best: { hits: Crossing[]; f: number } | null = null, least = Infinity
    for (const f of from) for (const g of to) {
      const hits = crossSurface(m, { f, p: knots[i].p }, { f: g, p: knots[j].p }, { pass, view })
      if (!hits) continue
      const far = [...hits.map((h) => h.p), knots[j].p].reduce((s, p, n, all) => s + v3.dist(p, n ? all[n - 1] : knots[i].p), 0)
      if (far < least - 1e-9 * size) { least = far; best = { hits, f: g } }
    }
    if (!best) throw new KultureError("bad_params", `Del punto ${i + 1} al ${j + 1} de \`path\` no se llega en línea recta por la superficie: hay un borde o un hueco en medio, o están en lados opuestos.`, { path: "path", hint: "Pon un punto intermedio, por donde quieras que pase." })
    // Dos puntos en el mismo sitio no hacen ningún tramo
    let last = knots[i]
    const go = (to: Knot, f: number): void => { if (v3.dist(last.p, to.p) > 0) legs.push({ a: last, b: to, f }); last = to }
    for (const h of best.hits) go(settle(m, { f: h.f, p: h.p }, snap, h.edge), h.f)
    go(knots[j], best.f)
  }
  return legs
}

/** Dónde está de verdad un punto de una cara: en un vértice o en una arista, si casi los toca. */
function settle(m: PolyMesh, { f, p }: Place, snap: number, edge?: readonly [number, number]): Knot {
  const vs = edge ?? m.face(f)
  let best = snap, v = -1
  for (const u of vs) { const d = v3.dist(m.vert(u), p); if (d <= best) { best = d; v = u } }
  if (v >= 0) return { p: m.vert(v), v }
  if (edge) return { p, edge }
  for (let i = 0; i < vs.length; i++) {
    const a = m.vert(vs[i]), b = m.vert(vs[(i + 1) % vs.length]), d = v3.sub(b, a), t = v3.dot(v3.sub(p, a), d) / (v3.dot(d, d) || 1), q = v3.lerp(a, b, t)
    if (t > 0 && t < 1 && v3.dist(p, q) <= snap) return { p: q, edge: [vs[i], vs[(i + 1) % vs.length]] }
  }
  return { p }
}

/** Corta todo lo que haya detrás de una línea de puntos mirada desde `facing`, por las dos caras: la proyección de la línea, no solo lo primero que se ve. */
export function cutThrough(m: PolyMesh, path: readonly Vec3[], facing: Vec3, o: { closed?: boolean; snap?: number }): Cut {
  const { min, max } = m.bbox(), size = v3.dist(min, max) || 1, snap = o.snap ?? size * 1e-5
  return exactly(m, (x) => through(x, path, facing, o, snap), snap)
}
function through(m: PolyMesh, path: readonly Vec3[], facing: Vec3, o: { closed?: boolean }, snap: number): Leg[] {
  const Z = v3.norm(facing), X = v3.norm(v3.cross(Math.abs(Z[0]) < 0.8 ? [1, 0, 0] : [0, 1, 0], Z)), Y = v3.cross(Z, X)
  const flat = (p: Vec3): P2 => [v3.dot(p, X), v3.dot(p, Y)], Q = Array.from({ length: m.nv }, (_, v) => flat(m.vert(v))), line = path.map(flat), n = line.length, count = o.closed ? n : n - 1, edges = m.edges()
  /** La línea en un punto suyo: el tramo y qué parte de él. */
  const at = (u: number): P2 => { const i = Math.min(count - 1, Math.floor(u)), a = line[i], b = line[(i + 1) % n], t = u - i; return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t] }
  const found = new Map<number, { u: number; k: Knot }[]>()
  for (const key of edges.keys()) {
    const [x, y] = m.edgeFromKey(key), p = Q[x], q = Q[y], list: { u: number; k: Knot }[] = []
    for (let i = 0; i < count; i++) {
      const a = line[i], b = line[(i + 1) % n], dx = b[0] - a[0], dy = b[1] - a[1], s1 = dx * (p[1] - a[1]) - dy * (p[0] - a[0]), s2 = dx * (q[1] - a[1]) - dy * (q[0] - a[0])
      if (s1 > 0 === s2 > 0) continue
      const t = s1 / (s1 - s2), hx = p[0] + (q[0] - p[0]) * t, hy = p[1] + (q[1] - p[1]) * t, l2 = dx * dx + dy * dy, s = ((hx - a[0]) * dx + (hy - a[1]) * dy) / l2, slack = snap / Math.sqrt(l2)
      if (s < -slack || s > 1 + slack) continue
      list.push({ u: i + Math.min(1, Math.max(0, s)), k: settle(m, { f: -1, p: v3.lerp(m.vert(x), m.vert(y), t) }, snap, [x, y]) })
    }
    if (list.length) found.set(key, list)
  }
  const legs: Leg[] = []
  for (let f = 0; f < m.nf; f++) {
    const vs = m.face(f), hits = vs.flatMap((a, i) => found.get(m.edgeKey(a, vs[(i + 1) % vs.length])) ?? []), poly = vs.map((v) => Q[v]), nf = m.faceNormal(f), tilt = v3.dot(nf, Z)
    const box = poly.reduce((b, [x, y]) => [Math.min(b[0], x), Math.min(b[1], y), Math.max(b[2], x), Math.max(b[3], y)], [Infinity, Infinity, -Infinity, -Infinity])
    // De canto: la línea la corta de arriba abajo, de cruce a cruce
    if (Math.abs(tilt) < 1e-6) {
      const by = new Map<string, Knot[]>()
      for (const { u, k } of hits) { const key = u.toFixed(7), l = by.get(key); if (l) { if (!l.some((x) => v3.dist(x.p, k.p) <= snap)) l.push(k) } else by.set(key, [k]) }
      for (const l of by.values()) { l.sort((a, b) => v3.dot(a.p, Z) - v3.dot(b.p, Z)); for (let i = 0; i + 1 < l.length; i += 2) legs.push({ a: l[i], b: l[i + 1], f }) }
      continue
    }
    const inside = (p: P2): boolean => { let k = false; for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) if (poly[i][1] > p[1] !== poly[j][1] > p[1] && p[0] < ((poly[j][0] - poly[i][0]) * (p[1] - poly[i][1])) / (poly[j][1] - poly[i][1]) + poly[i][0]) k = !k; return k }
    const c = m.vert(vs[0]), lift = ([x, y]: P2): Vec3 => { const p = v3.add(v3.scale(X, x), v3.scale(Y, y)); return v3.add(p, v3.scale(Z, v3.dot(v3.sub(c, p), nf) / tilt)) }
    const all = [...hits]
    line.forEach((p, i) => { if (p[0] > box[0] && p[0] < box[2] && p[1] > box[1] && p[1] < box[3] && inside(p)) { const k = settle(m, { f, p: lift(p) }, snap); if (k.v === undefined && !k.edge) all.push({ u: i, k }) } })
    if (all.length < 2 && !all.length) continue
    all.sort((a, b) => a.u - b.u)
    const one = all.filter((x, i) => !i || v3.dist(x.k.p, all[i - 1].k.p) > snap || x.u - all[i - 1].u > 1e-6)
    for (let i = 0; i < one.length - (o.closed ? 0 : 1); i++) {
      const a = one[i], b = one[(i + 1) % one.length], ub = b.u > a.u ? b.u : b.u + count, mid = (a.u + ub) / 2
      if (v3.dist(a.k.p, b.k.p) > snap && inside(at(mid % count))) legs.push({ a: a.k, b: b.k, f })
    }
  }
  if (!legs.length) throw new KultureError("no_effect", "La línea no pasa por ninguna cara mirada desde ahí.", { path: "facing", hint: "`facing` es hacia dónde mira la cara que se corta: \"-y\" para el frente." })
  return legs
}

/** Lo mismo para quien ya sabe por dónde va cada tramo (graft.ts). null si no se puede. */
export function slit(m: PolyMesh, legs: readonly Leg[], snap: number): Cut | null {
  try {
    return apply(m, legs, snap)
  } catch (e) {
    if (e instanceof KultureError) return null
    throw e
  }
}
/** Parte las caras por sus tramos. */
function apply(m: PolyMesh, legs: readonly Leg[], snap: number): Cut {
  const more: number[] = [], cuts = new Map<number, { t: number; id: number }[]>(), free = new Map<Knot, number>(), inside = new Map<number, [number, number][]>()
  const add = (p: Vec3): number => { more.push(...p); return m.nv + more.length / 3 - 1 }
  const name = (k: Knot): number => {
    if (k.v !== undefined) return k.v
    if (!k.edge) { let id = free.get(k); if (id === undefined) free.set(k, (id = add(k.p))); return id }
    const [a, b] = k.edge[0] < k.edge[1] ? k.edge : [k.edge[1], k.edge[0]], key = m.edgeKey(a, b), long = v3.dist(m.vert(a), m.vert(b)), t = v3.dist(k.p, m.vert(a)) / long, list = cuts.get(key) ?? [], same = list.find((x) => Math.abs(x.t - t) * long <= snap)
    if (same) return same.id
    const id = add(k.p)
    list.push({ t, id })
    cuts.set(key, list.sort((x, y) => x.t - y.t))
    return id
  }
  for (const { a, b, f } of legs) { const x = name(a), y = name(b); if (x !== y) { const l = inside.get(f) ?? []; if (!l.some(([u, w]) => (u === x && w === y) || (u === y && w === x))) l.push([x, y]); inside.set(f, l) } }
  const spot = (v: number): Vec3 => (v < m.nv ? m.vert(v) : [more[(v - m.nv) * 3], more[(v - m.nv) * 3 + 1], more[(v - m.nv) * 3 + 2]]), seams = new Set<number>(), most = m.nv + 4 * legs.length + 64, edges = m.edges(), touched = new Set<number>(inside.keys()), made = new Map<number, number[][]>()
  for (const key of cuts.keys()) for (const f of edges.get(key)!) touched.add(f)
  let split = 0, extraFaces = 0, extraCorners = 0
  for (const f of touched) {
    const ring: number[] = [], vs = m.face(f)
    vs.forEach((a, i) => { const b = vs[(i + 1) % vs.length], l = cuts.get(m.edgeKey(a, b)); ring.push(a); if (l) for (const h of a < b ? l : l.toReversed()) ring.push(h.id) })
    const own = (inside.get(f) ?? []).filter(([a, b]) => { const i = ring.indexOf(a), j = ring.indexOf(b); return i < 0 || j < 0 || ((i + 1) % ring.length !== j && (j + 1) % ring.length !== i) })
    const parts = own.length ? divide(ring, own, m.faceNormal(f), spot, add) : [ring]
    // Las uniones de las puntas no son del corte
    for (const [a, b] of [...own, ...(inside.get(f) ?? [])]) seams.add(a < b ? a * most + b : b * most + a)
    if (parts.length > 1) split++
    made.set(f, parts)
    extraFaces += parts.length - 1
    extraCorners += parts.reduce((n, l) => n + l.length, 0) - vs.length
  }
  // Lo que no pisa el corte pasa tal cual
  const nf = m.nf + extraFaces, FO = new Int32Array(nf + 1), FV = new Int32Array(m.FV.length + extraCorners), same = (l: Uint16Array): Uint16Array => new (l.constructor as Uint16ArrayConstructor)(nf), FR = same(m.FR), FM = same(m.FM), from = new Array<number>(nf), P = new Float64Array(m.P.length + more.length)
  P.set(m.P)
  P.set(more, m.P.length)
  for (let f = 0, n = 0, c = 0; f < m.nf; f++) {
    const parts = made.get(f)
    for (let i = 0; i < (parts?.length ?? 1); i++) {
      if (parts) { FV.set(parts[i], c); c += parts[i].length }
      else for (let k = m.FO[f]; k < m.FO[f + 1]; k++) FV[c++] = m.FV[k]
      FR[n] = m.FR[f]
      FM[n] = m.FM[f]
      from[n] = f
      FO[++n] = c
    }
  }
  // Los lados de los trozos tienen que casar entre sí, y los de fuera ser los que ya había, con sus puntos nuevos: basta con mirar esas caras
  const mesh = new PolyMesh(P, FO, FV, FR, FM, m.regions), line = new Set<number>(), sides = new Set<number>(), key = (a: number, b: number): number => a * most + b
  let sound = true
  for (const parts of made.values()) for (const l of parts) l.forEach((a, i) => { const k = key(a, l[(i + 1) % l.length]); if (sides.has(k)) sound = false; sides.add(k) })
  for (const f of touched) m.face(f).forEach((a, i, vs) => { const b = vs[(i + 1) % vs.length], l = cuts.get(m.edgeKey(a, b)) ?? [], row = [a, ...(a < b ? l : l.toReversed()).map((h) => h.id), b]; for (let j = 0; j + 1 < row.length; j++) if (!sides.delete(key(row[j], row[j + 1]))) sound = false })
  for (const k of sides) if (!sides.has(key(k % most, Math.floor(k / most)))) sound = false
  if (!sound) throw new KultureError("bad_params", "La línea se repasa a sí misma: va y vuelve por el mismo sitio, y así no se puede cortar.", { path: "path", hint: "Quita los puntos repetidos, o haz dos cortes." })
  for (const s of seams) { const a = Math.floor(s / most), b = s % most, k = mesh.edgeKey(a, b); if (sides.has(key(a, b)) || mesh.edges().has(k)) line.add(k) }
  return { mesh, line, from, split }
}

/** Casi siempre el corte entra por un lado de la cara y sale por otro, en unos tramos que siguen uno a otro sin cruzarse: son sus dos mitades. null si es otra cosa. */
function parted(ring: readonly number[], legs: readonly (readonly [number, number])[], n: Vec3, spot: (v: number) => Vec3): number[][] | null {
  const count = legs.length, rim = (v: number): number => ring.indexOf(v)
  // Los tramos, seguidos de un punto del borde a otro
  let at = -1, start = -1
  for (let k = 0; k < count && at < 0; k++) { if (rim(legs[k][0]) >= 0) { at = k; start = legs[k][0] } else if (rim(legs[k][1]) >= 0) { at = k; start = legs[k][1] } }
  if (at < 0) return null
  const line = [start], done = new Uint8Array(count)
  let v = legs[at][0] === start ? legs[at][1] : legs[at][0]
  done[at] = 1
  for (;;) {
    line.push(v)
    let next = -1
    for (let k = 0; k < count; k++) if (!done[k] && (legs[k][0] === v || legs[k][1] === v)) { if (next >= 0) return null; next = k }
    if (rim(v) >= 0) { if (next >= 0) return null; break }
    if (next < 0) return null
    done[next] = 1
    v = legs[next][0] === v ? legs[next][1] : legs[next][0]
  }
  if (line.length !== count + 1) return null
  // Con tres tramos o más, dos que no se siguen podrían cruzarse
  if (count > 2) {
    const ax = Math.abs(n[0]), ay = Math.abs(n[1]), az = Math.abs(n[2]), i = ax >= ay && ax >= az ? 1 : ay >= az ? 2 : 0, j = i === 1 ? 2 : i === 2 ? 0 : 1, q = line.map((u): P2 => { const p = spot(u); return [p[i], p[j]] })
    for (let a = 0; a < count; a++) for (let b = a + 2; b < count; b++) if (cross(q[a], q[a + 1], q[b]) > 0 !== cross(q[a], q[a + 1], q[b + 1]) > 0 && cross(q[b], q[b + 1], q[a]) > 0 !== cross(q[b], q[b + 1], q[a + 1]) > 0) return null
  }
  const i = rim(start), j = rim(line[count]), size = ring.length
  if (i === j) return null
  const one: number[] = [], two: number[] = []
  for (let k = i; ; k = (k + 1) % size) { one.push(ring[k]); if (k === j) break }
  for (let k = j; ; k = (k + 1) % size) { two.push(ring[k]); if (k === i) break }
  for (let k = count - 1; k > 0; k--) one.push(line[k])
  for (let k = 1; k < count; k++) two.push(line[k])
  return one.length > 2 && two.length > 2 ? [one, two] : null
}
const cross = (a: P2, b: P2, c: P2): number => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
/**
 * Divide un polígono por unos tramos de dentro. Donde la línea se cruza consigo misma queda un punto, y una punta que se queda en medio se une a la esquina
 * más cercana que se vea desde ella.
 */
function divide(ring: readonly number[], legs: [number, number][], n: Vec3, spot: (v: number) => Vec3, add: (p: Vec3) => number): number[][] {
  const halves = parted(ring, legs, n, spot)
  if (halves) return halves
  const X = v3.norm(v3.cross(Math.abs(n[0]) < 0.8 ? [1, 0, 0] : [0, 1, 0], n)), Y = v3.cross(n, X), known = new Map<number, P2>()
  const at = (v: number): P2 => { let p = known.get(v); if (!p) { const q = spot(v); known.set(v, (p = [v3.dot(q, X), v3.dot(q, Y)])) } return p }
  for (let i = 0; i < legs.length; i++) for (let j = 0; j < i; j++) {
    const [a, b] = legs[i], [c, d] = legs[j]
    if (a === c || a === d || b === c || b === d) continue
    const p = at(a), q = at(b), r = at(c), t = at(d), d1 = cross(r, t, p), d2 = cross(r, t, q), d3 = cross(p, q, r), d4 = cross(p, q, t)
    if (d1 > 0 === d2 > 0 || d3 > 0 === d4 > 0) continue
    // Rozándose por una punta no hay cruce que valga
    const u = d1 / (d1 - d2), w = d3 / (d3 - d4)
    if (Math.min(u, 1 - u, w, 1 - w) < 1e-7) continue
    const x = add(v3.lerp(spot(a), spot(b), u))
    legs[i] = [a, x]
    legs[j] = [c, x]
    legs.push([x, b], [x, d])
  }
  const sides: [number, number][] = [...ring.map((a, i): [number, number] => [a, ring[(i + 1) % ring.length]]), ...legs], rim = new Set(ring), degree = new Map<number, number>(), joins: [number, number][] = []
  for (const [a, b] of legs) for (const v of [a, b]) degree.set(v, (degree.get(v) ?? 0) + 1)
  for (const [v, d] of degree) {
    if (d !== 1 || rim.has(v)) continue
    const p = at(v), other = legs.find((l) => l.includes(v))!.find((x) => x !== v)!
    const sees = (u: number): boolean => sides.every(([a, b]) => a === u || b === u || a === v || b === v || cross(p, at(u), at(a)) > 0 === cross(p, at(u), at(b)) > 0 || cross(at(a), at(b), p) > 0 === cross(at(a), at(b), at(u)) > 0)
    const goal = [...rim].filter((u) => u !== other && ![...legs, ...joins].some((l) => l.includes(u) && (l.includes(v) || l.includes(other))) && sees(u)).sort((a, b) => Math.hypot(at(a)[0] - p[0], at(a)[1] - p[1]) - Math.hypot(at(b)[0] - p[0], at(b)[1] - p[1]))[0]
    if (goal === undefined) continue
    joins.push([v, goal])
    sides.push([v, goal])
    degree.set(goal, 2)
  }
  // El contorno va en su sentido; los tramos, en los dos. De cada lado se pasa al siguiente girando lo menos posible hacia el mismo
  const out = new Map<number, number[]>(), put = (a: number, b: number): void => { const l = out.get(a); if (l) l.push(b); else out.set(a, [b]) }
  ring.forEach((a, i) => put(a, ring[(i + 1) % ring.length]))
  for (const [a, b] of [...legs, ...joins]) { put(a, b); put(b, a) }
  const done = new Set<string>(), loops: number[][] = [], holes: number[][] = []
  for (const [a0, list] of out) for (const b0 of list) {
    if (done.has(`${a0},${b0}`)) continue
    const loop: number[] = []
    for (let a = a0, b = b0; !done.has(`${a},${b}`); ) {
      done.add(`${a},${b}`)
      loop.push(a)
      const p = at(b), q = at(a), back = Math.atan2(q[1] - p[1], q[0] - p[0])
      let least = Infinity, next = -1
      for (const c of out.get(b)!) { const r = at(c), t = back - Math.atan2(r[1] - p[1], r[0] - p[0]), turn = c === a ? 2 * Math.PI : t <= 1e-12 ? t + 2 * Math.PI : t; if (turn < least) { least = turn; next = c } }
      a = b
      b = next
    }
    const area = area2(loop.map(at))
    if (loop.length > 2 && area > 0) loops.push(loop)
    else if (loop.length > 2 && !rim.has(loop[0])) holes.push(loop)
  }
  if (!holes.length) return loops.every((l) => new Set(l).size === l.length) ? loops : [[...ring]]
  // Un dibujo cerrado que no toca el borde deja un agujero en la cara que lo rodea: se parte en polígonos sin agujeros
  const made: number[][] = [], within = (p: P2, l: number[]): boolean => { let k = false; for (let i = 0, j = l.length - 1; i < l.length; j = i++) { const a = at(l[i]), b = at(l[j]); if (a[1] > p[1] !== b[1] > p[1] && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]) k = !k } return k }
  for (const l of loops) {
    const mine = holes.filter((h) => !h.some((v) => l.includes(v)) && within(at(h[0]), l))
    const parts = mine.length ? fillRim([l, ...mine].flatMap((x) => x.map((a, i) => [a, x[(i + 1) % x.length]] as const)), at) : null
    made.push(...(parts ?? [l]))
  }
  return made
}
