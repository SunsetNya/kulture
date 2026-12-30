// Desplegar una malla: cortarla por unas aristas y aplanar cada trozo deformándolo lo menos posible, como un patrón de costura. Primero se
// aplana conservando los ángulos (LSCM) y luego se iguala el tamaño (ARAP): cada triángulo queda casi como era, solo girado. Las medidas
// salen en metros, así que una textura tiene el mismo grano en todas partes.

import { Solver, rowsOf } from "../math/sparse.ts"
import { type Vec3, v3, hypot2 } from "../math/vec.ts"
import { type PolyMesh, triangulateFace } from "./mesh.ts"

export type Unwrapped = {
  /** Dos números por esquina de cara, de 0 a 1. */
  readonly uv: Float32Array
  /** De qué trozo es cada cara, y cuántos hay. */
  readonly island: Int32Array
  readonly islands: number
  /** Metros que mide el cuadrado entero. */
  readonly metres: number
  /** Qué parte del cuadrado se aprovecha. */
  readonly used: number
  /** Cuánto se deforma: 1, nada. De media (por área) y en el peor 1 %. */
  readonly stretch: { readonly mean: number; readonly worst: number }
  /** Triángulos que han quedado del revés, y trozos cerrados que hubo que abrir. */
  readonly flipped: number
  readonly opened: number
  /** Las veces que se ha partido un trozo por no poder tumbarse bien. */
  readonly split: number
}
type Piece = { faces: number[]; /** Las aristas que siguen unidas. */ glue: number[]; /** Vértice plano de cada esquina de sus caras. */ at: Map<number, number>; n: number; uv: Float64Array; tris: number[]; flat: Float64Array; opened: boolean; w: number; h: number }

/** Despliega las caras elegidas. `seams`: las aristas por las que se corta. */
export function unwrap(m: PolyMesh, seams: ReadonlySet<number>, { faces, margin = 0.004, rounds = 12, limit = 0 }: { faces?: ArrayLike<number> | undefined; margin?: number; rounds?: number; /** Hasta cuánto se deja estirar un trozo antes de partirlo. 0: no se parte. */ limit?: number } = {}): Unwrapped {
  const on = (f: number): boolean => !faces || !!faces[f], up = Int32Array.from({ length: m.nf }, (_, f) => f), find = (f: number): number => { while (up[f] !== f) f = up[f] = up[up[f]]; return f }, joined = new Map<number, [number, number]>()
  for (const [key, list] of m.edges()) if (list.length === 2 && !seams.has(key) && on(list[0]) && on(list[1]) && list[0] !== list[1]) { joined.set(key, [list[0], list[1]]); up[find(list[0])] = find(list[1]) }
  const groups = new Map<number, number[]>()
  for (let f = 0; f < m.nf; f++) if (on(f)) { const r = find(f), l = groups.get(r); if (l) l.push(f); else groups.set(r, [f]) }
  const edgesOf = new Map<number, number[]>()
  for (const [key, [a]] of joined) { const r = find(a), l = edgesOf.get(r); if (l) l.push(key); else edgesOf.set(r, [key]) }
  // Lo que no hay manera de tumbar bien de una pieza se parte en dos, y cada mitad otra vez, hasta que quede bien
  const pieces: Piece[] = [], todo: [number[], number[]][] = [...groups].map(([r, list]) => [list, edgesOf.get(r) ?? []])
  let split = 0
  while (todo.length) {
    const [list, glue] = todo.pop()!, more = limit && pieces.length + todo.length < 400 && list.length > 8
    if (more && steep(m, list)) { todo.push(...halves(m, list, glue, joined)); split++; continue }
    const p = piece(m, list, glue, joined)
    flatten(p, rounds)
    if (more && poor(p, limit)) { todo.push(...halves(m, list, glue, joined)); split++; continue }
    // Puede quedar sin estirar y, aun así, pisarse: una rampa de caracol da dos vueltas sobre el mismo sitio. Lo que cae encima, aparte
    const two = limit && list.length > 1 && pieces.length + todo.length < 4000 ? layers(m, p, joined) : null
    if (two) { todo.push(...two); split++ } else pieces.push(p)
  }
  const sheet = pack(pieces, margin), uv = new Float32Array(m.FV.length * 2), island = new Int32Array(m.nf).fill(-1)
  let area = 0, sum = 0, flipped = 0
  const bad: [number, number][] = []
  pieces.forEach((p, i) => {
    for (const f of p.faces) { island[f] = i; for (let c = m.FO[f]; c < m.FO[f + 1]; c++) { const v = p.at.get(c)!; uv[c * 2] = p.uv[v * 2]; uv[c * 2 + 1] = p.uv[v * 2 + 1] } }
    for (let t = 0; t < p.tris.length / 3; t++) {
      const { size, s1, s2, det } = bent(p, t)
      if (!(size > 0)) continue
      const k = Math.max(s1, 1 / Math.max(1e-6, s2))
      area += size; sum += size * k
      bad.push([k, size])
      if (det < 0) flipped++
    }
  })
  bad.sort((a, b) => b[0] - a[0])
  let left = 0.01 * area, worst = 1
  for (const [k, a] of bad) { worst = k; if ((left -= a) <= 0) break }
  return { uv, island, islands: pieces.length, metres: sheet, used: area / sheet ** 2, stretch: { mean: area ? sum / area : 1, worst }, flipped, opened: pieces.filter((p) => p.opened).length, split }
}

/** Un trozo que da la vuelta entera no se tumba bien: ni se intenta. */
function steep(m: PolyMesh, faces: readonly number[]): boolean {
  if (faces.length < 600) return false
  const N = m.faceNormals(), s: Vec3 = [0, 0, 0]
  let area = 0
  for (const f of faces) { const a = m.faceArea(f); area += a; for (let c = 0; c < 3; c++) s[c] += N[f * 3 + c] * a }
  return v3.len(s) < 0.35 * area
}
const poor = (p: Piece, limit: number): boolean => { let area = 0, sum = 0, bad = 0; p.w = 1; for (let t = 0; t < p.tris.length / 3; t++) { const { size, s1, s2, det } = bent(p, t), k = Math.max(s1, 1 / Math.max(1e-6, s2)); area += size; sum += size * k; if (det < 0 || k > 2 * limit) bad += size } return sum > limit * area || bad > 0.01 * area }
const SPOTS = 40000
/**
 * ¿Se pisa a sí mismo un trozo ya tumbado? Lo que se dibujara ahí saldría en dos sitios. Se mira en unos 40.000 puntos repartidos por él, yendo de
 * cara en cara desde la más metida: la que cae sobre otra ya puesta se queda fuera. Devuelve lo puesto y lo de fuera, o null si nada se pisa.
 */
function layers(m: PolyMesh, { faces, glue, uv, tris }: Piece, joined: ReadonlyMap<number, [number, number]>): [number[], number[]][] | null {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, area = 0
  for (let i = 0; i < uv.length; i += 2) { x0 = Math.min(x0, uv[i]); x1 = Math.max(x1, uv[i]); y0 = Math.min(y0, uv[i + 1]); y1 = Math.max(y1, uv[i + 1]) }
  for (let t = 0; t < tris.length; t += 3) { const a = tris[t] * 2, b = tris[t + 1] * 2, c = tris[t + 2] * 2; area += Math.abs((uv[b] - uv[a]) * (uv[c + 1] - uv[a + 1]) - (uv[c] - uv[a]) * (uv[b + 1] - uv[a + 1])) / 2 }
  const step = Math.max(Math.sqrt(area / SPOTS), (x1 - x0) / 4000, (y1 - y0) / 4000)
  if (!(step > 0)) return null
  const w = Math.ceil((x1 - x0) / step) + 1, h = Math.ceil((y1 - y0) / step) + 1, seen = new Uint8Array(w * h)
  /** Los puntos que caen dentro de un triángulo; los del borde, que son de dos vecinos, no cuentan. Para en cuanto `see` dice que no. */
  const spots = (t: number, see: (i: number) => boolean): boolean => {
    const [ax, ay, bx, by, cx, cy] = [tris[t], tris[t + 1], tris[t + 2]].flatMap((v) => [(uv[v * 2] - x0) / step, (uv[v * 2 + 1] - y0) / step]), all = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay)
    if (!(Math.abs(all) > 1e-12)) return true
    for (let y = Math.max(0, Math.ceil(Math.min(ay, by, cy) - 0.37)), yb = Math.min(h - 1, Math.floor(Math.max(ay, by, cy) - 0.37)); y <= yb; y++) for (let x = Math.max(0, Math.ceil(Math.min(ax, bx, cx) - 0.41)), xb = Math.min(w - 1, Math.floor(Math.max(ax, bx, cx) - 0.41)); x <= xb; x++) {
      const px = x + 0.41, py = y + 0.37, u = ((bx - px) * (cy - py) - (cx - px) * (by - py)) / all, v = ((cx - px) * (ay - py) - (ax - px) * (cy - py)) / all
      if (u > 1e-6 && v > 1e-6 && u + v < 1 - 1e-6 && !see(y * w + x)) return false
    }
    return true
  }
  let twice = 0
  for (let t = 0; t < tris.length; t += 3) spots(t, (i) => { if (seen[i]++) twice++; return true })
  if (twice < 3) return null
  // De qué triángulos es cada cara, y con cuáles sigue unida
  const own = new Map<number, number[]>(), next = new Map<number, number[]>(faces.map((f) => [f, []]))
  { let t = 0; for (const f of faces) { const n = Math.max(0, m.FO[f + 1] - m.FO[f] - 2); own.set(f, Array.from({ length: n }, (_, i) => (t + i) * 3)); t += n } }
  for (const k of glue) { const [a, b] = joined.get(k)!; next.get(a)!.push(b); next.get(b)!.push(a) }
  // Cuántas caras hay hasta lo que se pisa: se empieza por la más lejana
  const far = new Map<number, number>(), line = faces.filter((f) => own.get(f)!.some((t) => !spots(t, (i) => seen[i] < 2)))
  for (const f of line) far.set(f, 0)
  for (let i = 0; i < line.length; i++) for (const g of next.get(line[i])!) if (!far.has(g)) { far.set(g, far.get(line[i])! + 1); line.push(g) }
  const first = line.length ? line[line.length - 1] : faces[0], put = new Map<number, boolean>([[first, true]]), queue = [first], laid = new Uint8Array(w * h)
  let kept = 0
  for (let i = 0; i < queue.length; i++) {
    const f = queue[i], free = own.get(f)!.every((t) => spots(t, (q) => !laid[q]))
    put.set(f, free)
    if (!free) continue
    kept++
    for (const t of own.get(f)!) spots(t, (q) => { laid[q] = 1; return true })
    for (const g of next.get(f)!) if (!put.has(g)) { put.set(g, true); queue.push(g) }
  }
  for (const f of faces) if (!put.has(f)) put.set(f, false)
  return kept === faces.length || kept < 2 ? halves(m, faces, glue, joined) : apart(faces, glue, joined, put)
}
/** Parte un trozo en dos por la mitad del camino entre sus dos puntas. */
function halves(m: PolyMesh, faces: readonly number[], glue: readonly number[], joined: ReadonlyMap<number, [number, number]>): [number[], number[]][] {
  const next = new Map<number, [number, number][]>(faces.map((f) => [f, []])), mid = new Map(faces.map((f) => { const v = m.face(f).map((i) => m.vert(i)); return [f, v.reduce((s, q) => v3.add(s, v3.scale(q, 1 / v.length)), [0, 0, 0] as Vec3)] }))
  for (const k of glue) { const [a, b] = joined.get(k)!, l = v3.dist(mid.get(a)!, mid.get(b)!); next.get(a)!.push([b, l]); next.get(b)!.push([a, l]) }
  const walk = (from: number): Map<number, number> => { const far = new Map([[from, 0]]), heap: [number, number][] = [[0, from]], done = new Set<number>(); while (heap.length) { const [d, f] = pop(heap); if (done.has(f)) continue; done.add(f); for (const [g, l] of next.get(f)!) if (d + l < (far.get(g) ?? Infinity)) { far.set(g, d + l); push(heap, [d + l, g]) } } return far }, tip = (d: Map<number, number>): number => [...d].reduce((a, b) => (b[1] > a[1] ? b : a))[0]
  const a = tip(walk(faces[0])), da = walk(a), b = tip(da), db = walk(b), side = new Map(faces.map((f) => [f, (da.get(f) ?? 0) <= (db.get(f) ?? 0)]))
  return apart(faces, glue, joined, side)
}
/** Separa las caras de un lado de las del otro. Cada lado puede quedar en varios trozos. */
function apart(faces: readonly number[], glue: readonly number[], joined: ReadonlyMap<number, [number, number]>, side: ReadonlyMap<number, boolean>): [number[], number[]][] {
  const next = new Map<number, number[]>(faces.map((f) => [f, []])), out: [number[], number[]][] = []
  for (const k of glue) { const [a, b] = joined.get(k)!; next.get(a)!.push(b); next.get(b)!.push(a) }
  const kept = glue.filter((k) => { const [x, y] = joined.get(k)!; return side.get(x) === side.get(y) }), group = new Map<number, number>()
  for (const f of faces) { if (group.has(f)) continue; const list = [f]; group.set(f, out.length); for (let i = 0; i < list.length; i++) for (const g of next.get(list[i])!) if (!group.has(g) && side.get(g) === side.get(f)) { group.set(g, out.length); list.push(g) } out.push([list, []]) }
  for (const k of kept) out[group.get(joined.get(k)![0])!][1].push(k)
  return out
}

/** Por debajo de esta parte de su lado más largo, un triángulo no tiene ancho. */
const THIN = 1e-7
/** Un trozo: sus esquinas unidas por las aristas que no se cortan. Si no es un disco (un tubo, una bola), se abre por el camino más corto. */
function piece(m: PolyMesh, faces: number[], glue: number[], joined: ReadonlyMap<number, [number, number]>): Piece {
  const cut = opening(m, faces, glue), index = new Map<number, number>(), corner = (f: number, v: number): number => { for (let c = m.FO[f]; c < m.FO[f + 1]; c++) if (m.FV[c] === v) return c; return -1 }
  for (const f of faces) for (let c = m.FO[f]; c < m.FO[f + 1]; c++) index.set(c, index.size)
  const up = Int32Array.from({ length: index.size }, (_, i) => i), find = (i: number): number => { while (up[i] !== i) i = up[i] = up[up[i]]; return i }
  for (const key of glue) {
    if (cut.has(key)) continue
    const [f, g] = joined.get(key)!
    for (const v of m.edgeFromKey(key)) up[find(index.get(corner(f, v))!)] = find(index.get(corner(g, v))!)
  }
  const ids = new Map<number, number>(), at = new Map<number, number>(), tris: number[] = [], flat: number[] = []
  for (const [c, i] of index) { const r = find(i); if (!ids.has(r)) ids.set(r, ids.size); at.set(c, ids.get(r)!) }
  for (const f of faces) {
    const out: number[] = []
    triangulateFace(m, f, out)
    for (let t = 0; t < out.length; t += 3) {
      const [a, b, c] = [0, 1, 2].map((k) => m.vert(out[t + k])), x = v3.sub(b, a), y = v3.sub(c, a), l = v3.len(x), u: Vec3 = l > 0 ? v3.scale(x, 1 / l) : [1, 0, 0], d = v3.dot(y, u)
      for (let k = 0; k < 3; k++) tris.push(at.get(corner(f, out[t + k]))!)
      // El triángulo tal como es, tumbado. Uno de ancho 1e-16 (la punta de una esfera hecha a mano) no tiene forma: es ruido, y vale por uno sin área
      const high = Math.sqrt(Math.max(0, v3.dot(y, y) - d * d)), long = Math.max(l, v3.len(y), v3.len(v3.sub(c, b)))
      flat.push(0, 0, l > THIN * long ? l : 0, 0, d, l * high > THIN * long * long ? high : 0)
    }
  }
  return { faces, glue, at, n: ids.size, uv: new Float64Array(ids.size * 2), tris, flat: Float64Array.from(flat), opened: cut.size > 0, w: 0, h: 0 }
}

/** Las aristas por las que hay que cortar además un trozo para que se pueda tumbar sin romperse. */
function opening(m: PolyMesh, faces: number[], glue: number[]): Set<number> {
  const cut = new Set<number>(), verts = new Set<number>(), glued = new Set(glue), rim = new Map<number, number[]>()
  let sides = 0
  const add = (a: number, b: number): void => { const l = rim.get(a); if (l) l.push(b); else rim.set(a, [b]) }
  for (const f of faces) { const v = m.face(f); v.forEach((a, i) => { const b = v[(i + 1) % v.length]; verts.add(a); sides++; if (!glued.has(m.edgeKey(a, b))) (add(a, b), add(b, a)) }) }
  // Las esquinas del borde que tocan dos veces el trozo cuentan como vértices distintos: se mira por las vueltas del borde
  const loops: number[][] = [], seen = new Set<number>()
  for (const s of rim.keys()) { if (seen.has(s)) continue; const list = [s]; seen.add(s); for (let i = 0; i < list.length; i++) for (const b of rim.get(list[i])!) if (!seen.has(b)) (seen.add(b), list.push(b)); loops.push(list) }
  const euler = verts.size - (sides - glue.length) + faces.length
  if (loops.length === 1 && euler >= 1) return cut
  const near = new Map<number, [number, number][]>()
  for (const key of glue) { const [a, b] = m.edgeFromKey(key), l = v3.dist(m.vert(a), m.vert(b)); for (const [p, q] of [[a, b], [b, a]]) { const list = near.get(p); if (list) list.push([q, l]); else near.set(p, [[q, l]]) } }
  /** El camino más corto por dentro, de unos vértices al primero que cumpla. */
  const path = (from: readonly number[], done: (v: number) => boolean): { to: number; keys: number[]; far: Map<number, number> } | null => {
    const far = new Map(from.map((v) => [v, 0])), back = new Map<number, number>(), heap: [number, number][] = from.map((v) => [0, v]), fixed = new Set<number>()
    while (heap.length) {
      const [d, v] = pop(heap)
      if (fixed.has(v)) continue
      fixed.add(v)
      if (done(v)) { const keys: number[] = []; for (let x = v; back.has(x); x = back.get(x)!) keys.push(m.edgeKey(x, back.get(x)!)); return { to: v, keys, far } }
      for (const [w, l] of near.get(v) ?? []) if (d + l < (far.get(w) ?? Infinity)) { far.set(w, d + l); back.set(w, v); push(heap, [d + l, w]) }
    }
    return { to: -1, keys: [], far }
  }
  if (loops.length > 1) {
    // Un tubo, o una chapa con agujeros: cada borde se une con los demás
    const open = new Set(loops[0]), left = loops.slice(1).map((l) => new Set(l))
    while (left.length) {
      const hit = path([...open], (v) => left.some((l) => l.has(v)))
      if (!hit || hit.to < 0) break
      const i = left.findIndex((l) => l.has(hit.to))
      for (const k of hit.keys) { cut.add(k); for (const v of m.edgeFromKey(k)) open.add(v) }
      for (const v of left.splice(i, 1)[0]) open.add(v)
    }
    if (verts.size - (sides - glue.length) + faces.length + loops.length - 1 >= 1) return cut
  } else if (!loops.length && euler === 2) {
    // Una bola: de un punto al más lejano
    const start = verts.values().next().value!, ends = (from: number): number => { const { far } = path([from], () => false)!; return [...far].reduce((a, b) => (b[1] > a[1] ? b : a))[0] }, a = ends(start), b = ends(a)
    for (const k of path([a], (v) => v === b)!.keys) cut.add(k)
    return cut
  }
  // Con asas (una rosquilla, una taza): se corta todo lo que no hace falta para que las caras sigan unidas, y se quitan los callejones
  const tree = new Set<number>(), reached = new Set([faces[0]]), queue = [faces[0]], by = m.edges()
  for (let i = 0; i < queue.length; i++) { const v = m.face(queue[i]); v.forEach((a, k) => { const key = m.edgeKey(a, v[(k + 1) % v.length]); if (!glued.has(key) || cut.has(key)) return; for (const g of by.get(key)!) if (!reached.has(g)) { reached.add(g); tree.add(key); queue.push(g) } }) }
  const rest = new Set(glue.filter((k) => !tree.has(k))), count = new Map<number, number>()
  for (const k of rest) for (const v of m.edgeFromKey(k)) count.set(v, (count.get(v) ?? 0) + 1)
  for (let any = true; any; ) { any = false; for (const k of rest) { const [a, b] = m.edgeFromKey(k); if (cut.has(k) || (!rim.has(a) && count.get(a) === 1) || (!rim.has(b) && count.get(b) === 1)) { if (cut.has(k)) continue; rest.delete(k); count.set(a, count.get(a)! - 1); count.set(b, count.get(b)! - 1); any = true } } }
  for (const k of rest) cut.add(k)
  return cut
}
function push(h: [number, number][], x: [number, number]): void { let i = h.push(x) - 1; while (i > 0) { const p = (i - 1) >> 1; if (h[p][0] <= h[i][0]) break; [h[p], h[i]] = [h[i], h[p]]; i = p } }
function pop(h: [number, number][]): [number, number] { const top = h[0], last = h.pop()!; if (h.length) { h[0] = last; for (let i = 0; ; ) { const l = 2 * i + 1, r = l + 1; let s = i; if (l < h.length && h[l][0] < h[s][0]) s = l; if (r < h.length && h[r][0] < h[s][0]) s = r; if (s === i) break; [h[s], h[i]] = [h[i], h[s]]; i = s } } return top }

/** Tumba un trozo. */
function flatten(p: Piece, rounds: number): void {
  const { n, tris, flat, uv } = p, T = tris.length / 3
  // ---- conservando los ángulos: mínimos cuadrados, con dos puntos fijos lo más lejos posible
  const X = new Float64Array(n * 2), A = new Float64Array(T * 3), Bi = new Float64Array(T * 3)
  let solid = 0
  for (let t = 0; t < T; t++) {
    const q = flat.subarray(t * 6, t * 6 + 6), twice = q[2] * q[5]
    if (!(twice > 1e-18)) continue
    const s = 1 / Math.sqrt(twice), o = t * 3
    solid++
    A[o] = (q[4] - q[2]) * s; A[o + 1] = -q[4] * s; A[o + 2] = q[2] * s
    Bi[o] = q[5] * s; Bi[o + 1] = -q[5] * s
  }
  if (!solid) return
  // Una primera vuelta sin fijar nada da dónde están las puntas: se reparte desde un triángulo a sus vecinos
  spread(p, X)
  // Las dos que se fijan han de sujetar a las demás: van en el grupo más grande de triángulos con área. Si no, todo se encoge hasta un punto
  const up = Int32Array.from({ length: n }, (_, v) => v), find = (v: number): number => { while (up[v] !== v) v = up[v] = up[up[v]]; return v }, weight = new Float64Array(n)
  for (let t = 0; t < T; t++) if (Bi[t * 3]) for (const e of [1, 2]) up[find(tris[t * 3])] = find(tris[t * 3 + e])
  for (let t = 0; t < T; t++) if (Bi[t * 3]) weight[find(tris[t * 3])] += flat[t * 6 + 2] * flat[t * 6 + 5]
  const main = weight.indexOf(weight.reduce((a, b) => Math.max(a, b)))
  let lo = 0, hi = 0, best = -1
  for (const dir of [[1, 0], [0, 1], [0.7071, 0.7071], [0.7071, -0.7071]]) { let a = 0, b = 0, x = Infinity, y = -Infinity; for (let v = 0; v < n; v++) { if (find(v) !== main) continue; const d = X[v * 2] * dir[0] + X[v * 2 + 1] * dir[1]; if (d < x) (x = d), (a = v); if (d > y) (y = d), (b = v) } if (y - x > best) (best = y - x), (lo = a), (hi = b) }
  const fixed = new Uint8Array(n * 2)
  for (const v of [lo, hi]) fixed[v * 2] = fixed[v * 2 + 1] = 1
  // A·x: por triángulo, lo que le falta para ser semejante al suyo (dos ecuaciones)
  const mul = (x: Float64Array, out: Float64Array): void => {
    out.fill(0)
    for (let o = 0; o < T * 3; o += 3) {
      let re = 0, im = 0
      for (let k = o; k < o + 3; k++) { const v = tris[k] * 2; re += A[k] * x[v] - Bi[k] * x[v + 1]; im += A[k] * x[v + 1] + Bi[k] * x[v] }
      for (let k = o; k < o + 3; k++) { const v = tris[k] * 2; out[v] += A[k] * re + Bi[k] * im; out[v + 1] += A[k] * im - Bi[k] * re }
    }
    for (let k = 0; k < fixed.length; k++) if (fixed[k]) out[k] = 0
  }
  const diag = new Float64Array(n * 2).fill(1e-12)
  for (let k = 0; k < T * 3; k++) { const d = A[k] * A[k] + Bi[k] * Bi[k], v = tris[k] * 2; diag[v] += d; diag[v + 1] += d }
  // De una vez; si la matriz no se deja (todo aplastado), a tanteo
  if (!angles(n, tris, A, Bi, X, lo, hi)) conjugate(mul, diag, X, new Float64Array(n * 2), fixed, Math.min(3000, 100 + 24 * Math.ceil(Math.sqrt(n))), 1e-8)
  // Al tamaño de verdad
  let real = 0, now = 0
  for (let t = 0; t < T; t++) { real += Math.abs(flat[t * 6 + 2] * flat[t * 6 + 5]); const [a, b, c] = [tris[t * 3], tris[t * 3 + 1], tris[t * 3 + 2]]; now += (X[b * 2] - X[a * 2]) * (X[c * 2 + 1] - X[a * 2 + 1]) - (X[c * 2] - X[a * 2]) * (X[b * 2 + 1] - X[a * 2 + 1]) }
  const k = Math.sqrt(real / Math.max(1e-30, Math.abs(now))), mirror = now < 0 ? -1 : 1
  for (let v = 0; v < n; v++) (uv[v * 2] = X[v * 2] * k * mirror), (uv[v * 2 + 1] = X[v * 2 + 1] * k)
  // ---- igualando tamaños: cada triángulo busca su giro, y entre todos se ponen de acuerdo
  const W = new Float64Array(T * 3), D = new Float64Array(n * 2).fill(1e-12)
  for (let t = 0; t < T; t++) for (let e = 0; e < 3; e++) {
    // El peso de cada lado, por el ángulo que tiene enfrente
    const o = t * 6, i = e, j = (e + 1) % 3, l = (e + 2) % 3, x1 = flat[o + i * 2] - flat[o + l * 2], y1 = flat[o + i * 2 + 1] - flat[o + l * 2 + 1], x2 = flat[o + j * 2] - flat[o + l * 2], y2 = flat[o + j * 2 + 1] - flat[o + l * 2 + 1], cross = Math.abs(x1 * y2 - x2 * y1), w = cross > 1e-18 ? Math.max(1e-4, Math.min(1e4, (x1 * x2 + y1 * y2) / cross)) : 0
    W[t * 3 + e] = w
    for (const v of [tris[t * 3 + i], tris[t * 3 + j]]) (D[v * 2] += w), (D[v * 2 + 1] += w)
  }
  const laplace = (x: Float64Array, out: Float64Array): void => { out.fill(0); for (let t = 0; t < T; t++) for (let e = 0; e < 3; e++) { const a = tris[t * 3 + e], b = tris[t * 3 + ((e + 1) % 3)], w = W[t * 3 + e]; for (let c = 0; c < 2; c++) { const d = w * (x[a * 2 + c] - x[b * 2 + c]); out[a * 2 + c] += d; out[b * 2 + c] -= d } } out[0] = out[1] = 0 }, one = new Uint8Array(n * 2), B = new Float64Array(n * 2)
  one[0] = one[1] = 1
  // Es la misma cuenta en todas las vueltas: se descompone una vez y cada una sale de dos pasadas
  const solver = pulls(n, tris, W)
  for (let r = 0; r < rounds; r++) {
    B.fill(0)
    for (let t = 0; t < T; t++) {
      let c = 0, s = 0
      for (let e = 0; e < 3; e++) { const a = tris[t * 3 + e], b = tris[t * 3 + ((e + 1) % 3)], o = t * 6, f = ((e + 1) % 3) * 2, x = flat[o + e * 2] - flat[o + f], y = flat[o + e * 2 + 1] - flat[o + f + 1], u = uv[a * 2] - uv[b * 2], v = uv[a * 2 + 1] - uv[b * 2 + 1], w = W[t * 3 + e]; c += w * (x * u + y * v); s += w * (x * v - y * u) }
      const l = hypot2(c, s) || 1
      c /= l; s /= l
      for (let e = 0; e < 3; e++) { const a = tris[t * 3 + e], b = tris[t * 3 + ((e + 1) % 3)], o = t * 6, f = ((e + 1) % 3) * 2, x = flat[o + e * 2] - flat[o + f], y = flat[o + e * 2 + 1] - flat[o + f + 1], w = W[t * 3 + e], du = w * (c * x - s * y), dv = w * (s * x + c * y); B[a * 2] += du; B[a * 2 + 1] += dv; B[b * 2] -= du; B[b * 2 + 1] -= dv }
    }
    const was = uv.slice()
    if (solver) {
      // Todos menos el primero, que no se mueve: lo que tira de sus vecinos ya va en su lado
      const x = uv[0], y = uv[1], N = new Float64Array(n * 2)
      for (const [v, w] of solver.held) (B[v * 2] += w * x), (B[v * 2 + 1] += w * y)
      for (let i = 2; i < B.length; i++) B[i] += solver.hold * uv[i]
      for (let c = 0; c < 2; c++) solver.all.solve(B, N, 2 + c, 2)
      uv.set(N.subarray(2), 2)
    } else conjugate(laplace, D, uv, B, one, 200, 1e-7)
    let most = 0
    for (let i = 0; i < uv.length; i++) most = Math.max(most, Math.abs(uv[i] - was[i]))
    if (most < 1e-5 * Math.sqrt(real)) break
  }
}
/** El reparto que conserva los ángulos, resuelto de una vez, con `lo` y `hi` donde están. Falso si no se puede. */
function angles(n: number, tris: readonly number[], A: Float64Array, B: Float64Array, X: Float64Array, lo: number, hi: number): boolean {
  if (lo === hi || n < 3) return false
  const own = new Int32Array(n), I: number[] = [], J: number[] = [], V: number[] = [], right = new Float64Array((n - 2) * 2)
  for (let v = 0, k = 0; v < n; v++) own[v] = v === lo || v === hi ? -1 : k++
  for (let o = 0; o < tris.length; o += 3) for (let a = o; a < o + 3; a++) {
    const i = own[tris[a]]
    if (i < 0) continue
    for (let b = o; b < o + 3; b++) {
      const v = tris[b], j = own[v], re = A[a] * A[b] + B[a] * B[b], im = A[a] * B[b] - B[a] * A[b]
      if (j < 0) { right[i * 2] -= re * X[v * 2] - im * X[v * 2 + 1]; right[i * 2 + 1] -= re * X[v * 2 + 1] + im * X[v * 2]; continue }
      I.push(i * 2, i * 2 + 1, i * 2, i * 2 + 1); J.push(j * 2, j * 2 + 1, j * 2 + 1, j * 2); V.push(re, re, -im, im)
    }
  }
  // Lo que solo toca triángulos sin área no lo sujeta nada, y se iría a kilómetros: un pelo de cada uno tira de donde ya estaba
  let sum = 0
  for (let k = 0; k < V.length; k++) if (I[k] === J[k]) sum += V[k]
  const hold = Math.max(1e-300, (1e-9 * sum) / ((n - 2) * 2))
  for (let v = 0; v < n; v++) if (own[v] >= 0) for (let c = 0; c < 2; c++) { const i = own[v] * 2 + c; I.push(i); J.push(i); V.push(hold); right[i] += hold * X[v * 2 + c] }
  const s = Solver.of(rowsOf((n - 2) * 2, I, J, V))
  if (!s) return false
  const out = new Float64Array(right.length)
  s.solve(right, out)
  if (!out.every(Number.isFinite)) return false
  for (let v = 0; v < n; v++) if (own[v] >= 0) (X[v * 2] = out[own[v] * 2]), (X[v * 2 + 1] = out[own[v] * 2 + 1])
  return true
}
/** Lo que tiran unos de otros por los lados, descompuesto, sin el primero; y cuánto tira él de cada vecino. null si algo queda suelto. */
function pulls(n: number, tris: readonly number[], W: Float64Array): { all: Solver; held: [number, number][]; /** Lo que cada uno tira de donde estaba. */ hold: number } | null {
  if (n < 3) return null
  const I: number[] = [], J: number[] = [], V: number[] = [], held = new Map<number, number>()
  for (let t = 0; t < tris.length; t += 3) for (let e = 0; e < 3; e++) {
    const a = tris[t + e] - 1, b = tris[t + ((e + 1) % 3)] - 1, w = W[t + e]
    for (const [i, j] of [[a, b], [b, a]]) {
      if (i < 0) continue
      I.push(i); J.push(i); V.push(w)
      if (j < 0) held.set(i + 1, (held.get(i + 1) ?? 0) + w)
      else I.push(i), J.push(j), V.push(-w)
    }
  }
  let sum = 0
  for (let k = 0; k < V.length; k++) if (I[k] === J[k]) sum += V[k]
  const hold = Math.max(1e-300, (1e-9 * sum) / (n - 1))
  for (let i = 0; i < n - 1; i++) I.push(i), J.push(i), V.push(hold)
  const all = Solver.of(rowsOf(n - 1, I, J, V))
  return all && { all, held: [...held], hold }
}
/** Un primer reparto: cada triángulo, pegado a su vecino. */
function spread({ n, tris, flat }: Piece, X: Float64Array): void {
  const by = new Map<string, number[]>(), T = tris.length / 3, put = new Uint8Array(n), seen = new Uint8Array(T), key = (a: number, b: number): string => (a < b ? `${a} ${b}` : `${b} ${a}`)
  for (let t = 0; t < T; t++) for (let e = 0; e < 3; e++) { const k = key(tris[t * 3 + e], tris[t * 3 + ((e + 1) % 3)]), l = by.get(k); if (l) l.push(t); else by.set(k, [t]) }
  for (let s = 0; s < T; s++) {
    if (seen[s]) continue
    for (let k = 0; k < 3; k++) { const v = tris[s * 3 + k]; if (!put[v]) { X[v * 2] = flat[s * 6 + k * 2]; X[v * 2 + 1] = flat[s * 6 + k * 2 + 1]; put[v] = 1 } }
    const queue = [s]
    seen[s] = 1
    for (let i = 0; i < queue.length; i++) for (let e = 0; e < 3; e++) for (const t of by.get(key(tris[queue[i] * 3 + e], tris[queue[i] * 3 + ((e + 1) % 3)]))!) {
      if (seen[t]) continue
      seen[t] = 1
      queue.push(t)
      const k = [0, 1, 2].find((c) => !put[tris[t * 3 + c]])
      if (k === undefined) continue
      const i0 = (k + 1) % 3, i1 = (k + 2) % 3, a = tris[t * 3 + i0], b = tris[t * 3 + i1], o = t * 6, x = flat[o + i1 * 2] - flat[o + i0 * 2], y = flat[o + i1 * 2 + 1] - flat[o + i0 * 2 + 1], px = flat[o + k * 2] - flat[o + i0 * 2], py = flat[o + k * 2 + 1] - flat[o + i0 * 2 + 1], l2 = x * x + y * y, u = l2 && (px * x + py * y) / l2, w = l2 && (py * x - px * y) / l2, dx = X[b * 2] - X[a * 2], dy = X[b * 2 + 1] - X[a * 2 + 1], v = tris[t * 3 + k]
      X[v * 2] = X[a * 2] + (l2 ? u * dx - w * dy : px)
      X[v * 2 + 1] = X[a * 2 + 1] + (l2 ? u * dy + w * dx : py)
      put[v] = 1
    }
  }
}
/** Gradientes conjugados con la diagonal: resuelve A·x = b sin mover lo fijo. */
function conjugate(mul: (x: Float64Array, out: Float64Array) => void, diag: Float64Array, x: Float64Array, b: Float64Array, fixed: Uint8Array, most: number, tol: number): void {
  const n = x.length, r = new Float64Array(n), z = new Float64Array(n), d = new Float64Array(n), q = new Float64Array(n), all = x.slice()
  mul(all, q)
  let rz = 0, first = 0
  for (let i = 0; i < n; i++) { r[i] = fixed[i] ? 0 : b[i] - q[i]; z[i] = r[i] / diag[i]; d[i] = z[i]; rz += r[i] * z[i] }
  first = rz
  for (let it = 0; it < most && rz > tol * tol * first && rz > 1e-30; it++) {
    mul(d, q)
    let dq = 0
    for (let i = 0; i < n; i++) dq += d[i] * q[i]
    if (!(dq > 0)) return
    const a = rz / dq
    let next = 0
    for (let i = 0; i < n; i++) { if (fixed[i]) continue; x[i] += a * d[i]; r[i] -= a * q[i]; z[i] = r[i] / diag[i]; next += r[i] * z[i] }
    const k = next / rz
    rz = next
    for (let i = 0; i < n; i++) d[i] = fixed[i] ? 0 : z[i] + k * d[i]
  }
}

/** Cuánto se ha estirado un triángulo en cada dirección. */
function bent(p: Piece, t: number): { size: number; s1: number; s2: number; det: number } {
  const q = p.flat.subarray(t * 6, t * 6 + 6), [a, b, c] = [p.tris[t * 3], p.tris[t * 3 + 1], p.tris[t * 3 + 2]], size = (q[2] * q[5]) / 2
  if (!(size > 1e-18)) return { size: 0, s1: 1, s2: 1, det: 1 }
  const k = p.w, u1 = (p.uv[b * 2] - p.uv[a * 2]) * k, v1 = (p.uv[b * 2 + 1] - p.uv[a * 2 + 1]) * k, u2 = (p.uv[c * 2] - p.uv[a * 2]) * k, v2 = (p.uv[c * 2 + 1] - p.uv[a * 2 + 1]) * k, A = u1 / q[2], C = v1 / q[2], B = (u2 - A * q[4]) / q[5], D = (v2 - C * q[4]) / q[5], det = A * D - B * C, s = (A * A + B * B + C * C + D * D) / 2, r = Math.sqrt(Math.max(0, s * s - det * det))
  return { size, s1: Math.sqrt(s + r), s2: Math.sqrt(Math.max(0, s - r)), det }
}

/** Coloca los trozos en un cuadrado, cada uno girado para ocupar poco. Devuelve los metros que mide. */
function pack(pieces: Piece[], margin: number): number {
  for (const p of pieces) {
    // El giro cuyo rectángulo es menor, entre los de los lados de su contorno
    const pts = hull(p.uv), n = pts.length
    let best = Infinity, turn = 0
    for (let i = 0; i < n; i++) { const a = pts[i], b = pts[(i + 1) % n], l = hypot2(b[0] - a[0], b[1] - a[1]); if (l < 1e-12) continue; const c = (b[0] - a[0]) / l, s = (b[1] - a[1]) / l; let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity; for (const [x, y] of pts) { const u = x * c + y * s, v = y * c - x * s; x0 = Math.min(x0, u); x1 = Math.max(x1, u); y0 = Math.min(y0, v); y1 = Math.max(y1, v) } const area = (x1 - x0) * (y1 - y0); if (area < best * (1 - 1e-9)) (best = area), (turn = Math.atan2(s, c) + (y1 - y0 > x1 - x0 ? Math.PI / 2 : 0)) }
    const c = Math.cos(turn), s = Math.sin(turn)
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
    for (let v = 0; v < p.n; v++) { const x = p.uv[v * 2], y = p.uv[v * 2 + 1], a = x * c + y * s, b = y * c - x * s; p.uv[v * 2] = a; p.uv[v * 2 + 1] = b; x0 = Math.min(x0, a); x1 = Math.max(x1, a); y0 = Math.min(y0, b); y1 = Math.max(y1, b) }
    for (let v = 0; v < p.n; v++) (p.uv[v * 2] -= x0), (p.uv[v * 2 + 1] -= y0)
    p.w = x1 - x0 || 1e-9
    p.h = y1 - y0 || 1e-9
  }
  // Contorno de lo ya puesto: cada trozo va donde quede más abajo. El lado del cuadrado, el menor en el que caben todos
  const order = pieces.slice().sort((a, b) => b.h - a.h || b.w - a.w), total = pieces.reduce((s, p) => s + p.w * p.h, 0), spots = new Map<Piece, [number, number]>()
  const fits = (side: number): boolean => {
    const gap = margin * side
    let line: [number, number, number][] = [[gap, side, gap]]
    for (const p of order) {
      let best = Infinity, at = -1
      for (let i = 0; i < line.length; i++) { const x = line[i][0]; if (x + p.w + gap > side) break; let y = 0; for (let j = i; j < line.length && line[j][0] < x + p.w + gap; j++) y = Math.max(y, line[j][2]); if (y + p.h + gap <= side && y < best) (best = y), (at = i) }
      if (at < 0) return false
      const x = line[at][0], end = x + p.w + gap
      spots.set(p, [x, best])
      line = [...line.slice(0, at), [x, end, best + p.h + gap] as [number, number, number], ...line.slice(at).flatMap(([a, b, y]): [number, number, number][] => (b <= end ? [] : [[Math.max(a, end), b, y]]))]
    }
    return true
  }
  let lo = Math.sqrt(total), hi = Math.max(lo * 1.1, ...pieces.map((p) => Math.max(p.w, p.h) * 1.05))
  while (!fits(hi)) hi *= 1.25
  for (let i = 0; i < 16; i++) { const mid = (lo + hi) / 2; if (fits(mid)) hi = mid; else lo = mid }
  fits(hi)
  for (const p of pieces) { const [x, y] = spots.get(p)!; for (let v = 0; v < p.n; v++) (p.uv[v * 2] = (p.uv[v * 2] + x) / hi), (p.uv[v * 2 + 1] = (p.uv[v * 2 + 1] + y) / hi); p.w = hi }
  return hi
}
function hull(uv: Float64Array): [number, number][] {
  const p = Array.from({ length: uv.length / 2 }, (_, i): [number, number] => [uv[i * 2], uv[i * 2 + 1]]).sort((a, b) => a[0] - b[0] || a[1] - b[1]), half = (l: [number, number][]): [number, number][] => { const h: [number, number][] = []; for (const q of l) { while (h.length > 1 && (h[h.length - 1][0] - h[h.length - 2][0]) * (q[1] - h[h.length - 2][1]) - (h[h.length - 1][1] - h[h.length - 2][1]) * (q[0] - h[h.length - 2][0]) <= 0) h.pop(); h.push(q) } h.pop(); return h }
  return p.length < 3 ? p : [...half(p), ...half(p.slice().reverse())]
}
