// Marcos dentro de las caras: cada lado se mete lo mismo, y lo que queda en medio es la cara de dentro. Un marco cabe hasta que dos lados se encuentran; más
// allá la cara de dentro saldría del revés, así que ahí se para, y se dice cuánto cabía.

import { type Vec3, v3 } from "../math/vec.ts"
import { type FaceMask, evenNormals, followCurve, keepOrder, maskVertices, selectionBoundary } from "./edit.ts"
import { crispWalls } from "./soft.ts"
import { MeshBuilder, type PolyMesh, foldedFace } from "./mesh.ts"
import { cornersOf, part } from "./pieces.ts"
import { nearestOn } from "./trace.ts"

export type InsetOpts = { amount: number; depth?: number; mode?: "region" | "individual"; tag?: string; /** Hasta cuántos grados se ven redondas las aristas de la pieza. */ smooth?: number }
export type Inset = { mesh: PolyMesh; /** Cuántas caras (o conjuntos) no daban para el ancho pedido, y se han quedado con el que cabe. */ tight: number; of: number; /** El ancho menor que se ha puesto, y el mayor que cabe en la que más. */ least: number; most: number; /** Lo que no deja más son las líneas que parten la zona por dentro. */ inner?: boolean }

/** Lo que se mete cada esquina por cada metro de marco: por la bisectriz, lo justo para que los dos lados se muevan lo mismo. */
function ways(pts: readonly Vec3[], n: Vec3): Vec3[] {
  const k = pts.length
  return pts.map((cur, i) => {
    const e1 = v3.norm(v3.sub(cur, pts[(i + k - 1) % k])), e2 = v3.norm(v3.sub(pts[(i + 1) % k], cur)), in1 = v3.cross(n, e1), bis = v3.norm(v3.add(in1, v3.cross(n, e2)))
    return v3.scale(bis, 1 / Math.max(0.2, v3.dot(bis, in1)))
  })
}
/** Hasta qué ancho cabe un marco en un contorno: cuando un lado se queda sin largo, o cuando un rincón llega al lado de enfrente. */
function room(pts: readonly Vec3[], n: Vec3, W: readonly Vec3[]): number {
  const k = pts.length
  let most = Infinity
  const inn = pts.map((p, i) => v3.cross(n, v3.norm(v3.sub(pts[(i + 1) % k], p))))
  for (let i = 0; i < k; i++) {
    const j = (i + 1) % k, e = v3.sub(pts[j], pts[i]), l = v3.len(e), grows = l > 0 ? v3.dot(v3.sub(W[j], W[i]), e) / l : 0
    if (grows < -1e-12) most = Math.min(most, -l / grows)
  }
  for (let i = 0; i < k; i++) {
    const a = v3.sub(pts[i], pts[(i + k - 1) % k]), b = v3.sub(pts[(i + 1) % k], pts[i])
    if (v3.dot(v3.cross(a, b), n) >= -1e-12 * v3.len(a) * v3.len(b)) continue
    // Un rincón hacia dentro avanza contra los lados que no son suyos
    for (let j = 0; j < k; j++) {
      if (j === i || (j + 1) % k === i) continue
      const off = v3.dot(v3.sub(pts[i], pts[j]), inn[j]), nears = 1 - v3.dot(W[i], inn[j])
      if (off <= 0 || nears <= 1e-9) continue
      const t = off / nears
      if (t >= most) continue
      const q = v3.add(pts[i], v3.scale(W[i], t)), p0 = v3.add(pts[j], v3.scale(W[j], t)), p1 = v3.add(pts[(j + 1) % k], v3.scale(W[(j + 1) % k], t)), d = v3.sub(p1, p0), s = v3.dot(v3.sub(q, p0), d), dd = v3.dot(d, d)
      if (s >= -1e-9 * dd && s <= dd * (1 + 1e-9)) most = t
    }
  }
  return most
}
/** Un pelo menos de lo que cabe, para que la cara de dentro siga siendo una cara. */
const SNUG = 0.98

/** Desde cuántos grados un punto del borde es una esquina, y no uno más de un lado: vistos de frente, porque un lado que rodea algo curvo también dobla. */
const CORNER = Math.sin((4 * Math.PI) / 180)
/**
 * En una esquina aguda el borde se mete mucho más que a los lados, y pasaría por delante de los puntos que parten el lado. Cada uno de esos corre también a lo
 * largo, en proporción a lo que corren las esquinas de sus dos puntas: el lado se acorta y todos siguen en su orden.
 */
function slideAlong(m: PolyMesh, boundary: readonly (readonly [number, number, number])[], W: Map<number, Vec3>, N: Float64Array): void {
  const next = new Map<number, number>(), way = new Map<number, Vec3>(), back = new Map<number, Vec3>(), twice = new Set<number>()
  for (const [a, c] of boundary) { if (next.has(a)) twice.add(a); next.set(a, c); const d = v3.norm(v3.sub(m.vert(c), m.vert(a))); way.set(a, d); back.set(c, d) }
  const corner = (v: number): boolean => twice.has(v) || !back.has(v) || !way.has(v) || v3.dot(back.get(v)!, way.get(v)!) < 0.5 || Math.abs(v3.dot(v3.cross(back.get(v)!, way.get(v)!), v3.norm([N[v * 3], N[v * 3 + 1], N[v * 3 + 2]]))) > CORNER, own = new Map(W)
  for (const start of next.keys()) if (corner(start) && !twice.has(start)) {
    const side: number[] = [start], at = [0]
    let v = next.get(start)!
    for (;;) { at.push(at.at(-1)! + v3.dist(m.vert(side.at(-1)!), m.vert(v))); side.push(v); if (corner(v) || !next.has(v)) break; v = next.get(v)! }
    if (side.length < 3) continue
    const long = at.at(-1)!, one = v3.dot(own.get(start)!, way.get(start)!), two = v3.dot(own.get(v)!, back.get(v)!)
    for (let i = 1; i + 1 < side.length; i++) { const u = side[i], t = at[i] / long, along = v3.norm(v3.add(back.get(u)!, way.get(u)!)); W.set(u, v3.add(own.get(u)!, v3.scale(along, one * (1 - t) + two * t))) }
  }
}
/**
 * Cuánto se mueve cada punto de dentro de un conjunto cuando su borde se mete: la media de lo que se mueven sus vecinos, contando más el que tapa más ángulo y
 * está más cerca. Así las líneas de dentro se aprietan en orden, en vez de que el marco pase por encima de ellas. Añade a `W` los que faltan.
 */
function squeeze(m: PolyMesh, mask: FaceMask, W: Map<number, Vec3>): void {
  const near = new Map<number, { u: number; w: number }[]>()
  for (let f = 0; f < m.nf; f++) if (mask[f]) {
    const l = m.face(f), n = l.length
    for (let i = 0; i < n; i++) {
      if (W.has(l[i])) continue
      const p = m.vert(l[i]), sides = [l[(i + 1) % n], l[(i + n - 1) % n]], [a, b] = sides.map((u) => v3.sub(m.vert(u), p)), half = Math.tan(Math.min(3, Math.atan2(v3.len(v3.cross(a, b)), v3.dot(a, b))) / 2)
      const row = near.get(l[i]) ?? []
      for (const [u, d] of [[sides[0], v3.len(a)], [sides[1], v3.len(b)]]) { const w = half / Math.max(d, 1e-12), hit = row.find((x) => x.u === u); if (hit) hit.w += w; else row.push({ u, w }) }
      near.set(l[i], row)
    }
  }
  if (!near.size) return
  const free = [...near.keys()], big = Math.max(...[...W.values()].map(v3.len))
  for (const v of free) W.set(v, [0, 0, 0])
  // Vuelta y vuelta hasta que nadie se mueve, pasándose un poco para llegar antes
  for (let round = 0; round < 2000; round++) {
    let most = 0
    for (const v of round % 2 ? free.toReversed() : free) {
      let x = 0, y = 0, z = 0, t = 0
      for (const { u, w } of near.get(v)!) { const o = W.get(u)!; x += o[0] * w; y += o[1] * w; z += o[2] * w; t += w }
      const was = W.get(v)!, now: Vec3 = [was[0] + 1.6 * (x / t - was[0]), was[1] + 1.6 * (y / t - was[1]), was[2] + 1.6 * (z / t - was[2])]
      most = Math.max(most, v3.dist(was, now))
      W.set(v, now)
    }
    if (most < 1e-5 * big) return
  }
}

/** La superficie de una zona, si es curva: meterse en línea recta despegaría el marco de ella, y más en una esquina aguda. Con demasiado que mirar, null. */
function bentSkin(m: PolyMesh, mask: FaceMask, points: number): PolyMesh | null {
  const N = m.faceNormals(), list: number[] = []
  let bent = false
  for (let f = 0; f < m.nf; f++) if (mask[f]) { list.push(f); const g = list[0] * 3; if (N[f * 3] * N[g] + N[f * 3 + 1] * N[g + 1] + N[f * 3 + 2] * N[g + 2] < 1 - 1e-7) bent = true }
  return bent && list.length * points < 5e6 ? part(m, list) : null
}

/**
 * Inserta caras: crea un marco dentro de cada cara (individual) o del conjunto (region) y deja la cara interior más pequeña. `depth` hunde (negativo) o levanta
 * (positivo) la cara interior. Caras nuevas: `${tag}.rim`.
 */
export function insetFaces(m: PolyMesh, mask: FaceMask, opts: InsetOpts): Inset {
  const tag = opts.tag ?? "inset", depth = opts.depth ?? 0, b = new MeshBuilder(), FN = m.faceNormals()
  let tight = 0, of = 0, least = opts.amount, most = 0
  b.appendVertices(m)
  if ((opts.mode ?? "individual") === "individual") {
    for (let f = 0; f < m.nf; f++) {
      if (!mask[f]) { b.copyFace(m, f); continue }
      const verts = m.face(f), n: Vec3 = [FN[f * 3], FN[f * 3 + 1], FN[f * 3 + 2]], pts = verts.map((v) => m.vert(v)), W = ways(pts, n), fits = room(pts, n, W)
      let amount = opts.amount
      of++
      most = Math.max(most, fits)
      if (amount >= fits * (1 - 1e-9)) { tight++; amount = fits * SNUG; least = Math.min(least, amount) }
      const nv = pts.map((p, i) => b.vertex(v3.add(v3.add(p, v3.scale(W[i], amount)), v3.scale(n, depth))))
      b.face(nv, m.regionOf(f), m.FM[f])
      for (let i = 0; i < verts.length; i++) { const j = (i + 1) % verts.length; b.face([verts[i], verts[j], nv[j], nv[i]], `${tag}.rim`, m.FM[f]) }
    }
    return { mesh: b.build(), tight, of, least, most }
  }

  // Región: solo se mueven hacia dentro los vértices del borde de la selección
  const used = maskVertices(m, mask), VN = evenNormals(m, mask)
  if (depth) followCurve(m, mask, VN)
  const boundary = selectionBoundary(m, mask), inward = new Map<number, Vec3>(), first = new Map<number, Vec3>()
  for (const [a, c, f] of boundary) {
    const inn = v3.cross([FN[f * 3], FN[f * 3 + 1], FN[f * 3 + 2]], v3.norm(v3.sub(m.vert(c), m.vert(a))))
    for (const v of [a, c]) { inward.set(v, v3.add(inward.get(v) ?? [0, 0, 0], inn)); if (!first.has(v)) first.set(v, inn) }
  }
  const W = new Map([...inward].map(([v, d]) => { const bis = v3.norm(d); return [v, v3.scale(bis, 1 / Math.max(0.2, v3.dot(bis, first.get(v)!)))] as const }))
  let rim: number[] = []
  for (let f = 0; f < m.nf; f++) if (mask[f] && m.face(f).some((v) => W.has(v))) rim.push(f)
  const inner = rim.some((f) => m.face(f).some((v) => !W.has(v)))
  const skin = opts.amount > 0 ? bentSkin(m, mask, boundary.length) : null
  /** Dónde queda un punto con ese ancho. */
  const put = (v: number, amount: number): Vec3 => { const p = m.vert(v), w = W.get(v); if (!w) return p; const q = v3.add(p, v3.scale(w, amount)); return skin ? nearestOn(skin, q).p : q }
  /** ¿Sigue cada cara del derecho y sin doblarse, y los lados del borde hacia donde iban? */
  const sound = (amount: number): boolean => {
    for (const [a, c] of boundary) { const u = W.get(a)!, w = W.get(c)!; let along = 0; for (let k = 0; k < 3; k++) { const d = m.P[c * 3 + k] - m.P[a * 3 + k]; along += d * (d + (w[k] - u[k]) * amount) } if (along <= 0) return false }
    const { vert } = cornersOf(m, rim), P = new Float64Array(vert.length * 3)
    vert.forEach((v, i) => P.set(put(v, amount), i * 3))
    const now = part(m, rim).withPositions(P), N = now.faceNormals()
    return rim.every((f, i) => N[i * 3] * FN[f * 3] + N[i * 3 + 1] * FN[f * 3 + 1] + N[i * 3 + 2] * FN[f * 3 + 2] > 0 && !foldedFace(now, i))
  }
  let amount = opts.amount
  of = 1
  most = amount
  // Si lo que estorba son los puntos que parten un lado, corren con él; y las líneas de dentro se aprietan
  if (amount > 0 && !sound(amount)) {
    slideAlong(m, boundary, W, VN)
    // Un lado diminuto entre dos quiebros se lo come el marco: sus dos puntas van juntas
    const all = new Float64Array(m.nv * 3)
    for (const [v, w] of W) all.set(w, v * 3)
    keepOrder(m, mask, all, amount)
    for (const v of W.keys()) W.set(v, [all[v * 3], all[v * 3 + 1], all[v * 3 + 2]])
  }
  if (amount > 0 && inner && !sound(amount)) { squeeze(m, mask, W); rim = []; for (let f = 0; f < m.nf; f++) if (mask[f]) rim.push(f) }
  if (amount > 0 && !sound(amount)) {
    let lo = 0, hi = amount
    for (let i = 0; i < 40; i++) { const mid = (lo + hi) / 2; if (sound(mid)) lo = mid; else hi = mid }
    tight = 1
    most = lo
    least = amount = lo * SNUG
  }
  // Lo que se mueve cada punto en total: hacia dentro y a lo hondo
  const map = new Int32Array(m.nv).fill(-1), D = VN.map((x) => x * depth)
  for (const v of W.keys()) { const p = m.vert(v), to = put(v, amount); for (let k = 0; k < 3; k++) D[v * 3 + k] += to[k] - p[k] }
  if (depth) keepOrder(m, mask, D, 1, 1, 0.35 * Math.abs(depth))
  for (let v = 0; v < m.nv; v++) if (used[v]) map[v] = b.vertex([m.P[v * 3] + D[v * 3], m.P[v * 3 + 1] + D[v * 3 + 1], m.P[v * 3 + 2] + D[v * 3 + 2]])
  for (let f = 0; f < m.nf; f++) if (!mask[f]) b.copyFace(m, f)
    else b.face(m.face(f).map((v) => map[v]), m.regionOf(f), m.FM[f])
  for (const [a, c, f] of boundary) b.face([a, c, map[c], map[a]], `${tag}.rim`, m.FM[f])
  return { mesh: crispWalls(b.build(), m, mask, opts.smooth ?? 0), tight, of, least, most, ...(tight && inner ? { inner } : {}) }
}
