// ¿Se atraviesa una malla a sí misma? Dos cubos cruzados en un mismo objeto, un pliegue que se mete en otro, una manga que pasa por dentro del costado. No se
// nota en las aristas ni en las caras, que están bien una a una: hay que buscar parejas de triángulos que se corten. Con un árbol de cajas, para no mirar
// todos contra todos.

import { type Vec3, v3 } from "../math/vec.ts"
import { derived } from "../core/attic.ts"
import type { PolyMesh } from "./mesh.ts"
import { loose, part } from "./pieces.ts"
import { eachTriangle } from "./trace.ts"

export type Tangle = {
  /** Cuántas parejas de caras se cortan. */
  pairs: number
  /** Las caras metidas en algún corte. */
  faces: Set<number>
  /** Cuánto mide la línea por la que se cortan, en metros. */
  length: number
  /** Los sitios, del corte más largo al más corto: su caja, lo que mide y qué piezas sueltas son (la misma dos veces, si se cruza una consigo misma). `faces`: las dos del tramo más largo; `touched`, todas las de ese corte. */
  spots: { min: Vec3; max: Vec3; length: number; pieces: [number, number]; faces: [number, number]; touched: Set<number> }[]
  /** Se ha dejado de contar al llegar a este número: hay más. */
  capped: boolean
  /** Superficie pegada justo encima de otra (se ve a rayas): las parejas de caras, los metros cuadrados y dónde. Dos piezas sueltas apoyadas una en otra no cuentan. */
  doubled?: Doubled
}
/** Lo que hacen unas caras: dónde cortan y cuántos metros cuadrados han quedado pegados encima de otra. */
export type Near = { spots: Tangle["spots"]; doubled: number }
export type Doubled = { pairs: [number, number][]; faces: Set<number>; area: number; at: Vec3 }
const known = derived<PolyMesh, Tangle>()
/** Con tantas parejas ya se sabe de sobra que está enredada; y cuántos triángulos van en cada hoja del árbol. */
const MOST = 50_000, LEAF = 4

/** Los triángulos por orden de cercanía: los que van seguidos están juntos (curva de Morton: los bits de x, y, z entreverados, y se ordena por ese número). */
function nearby(boxes: Float32Array, n: number, min: Vec3, max: Vec3): Uint32Array {
  const code = new Uint32Array(n), scale = [0, 1, 2].map((d) => 1023 / (2 * (max[d] - min[d]) || 1)), spread = (x: number): number => { x = (x | (x << 16)) & 0x030000ff; x = (x | (x << 8)) & 0x0300f00f; x = (x | (x << 4)) & 0x030c30c3; return (x | (x << 2)) & 0x09249249 }
  for (let i = 0; i < n; i++) { const o = i * 6, at = (d: number): number => Math.min(1023, Math.max(0, ((boxes[o + d] + boxes[o + 3 + d] - 2 * min[d]) * scale[d]) | 0)); code[i] = (spread(at(0)) << 2) | (spread(at(1)) << 1) | spread(at(2)) }
  let from = Uint32Array.from({ length: n }, (_, i) => i), to = new Uint32Array(n)
  for (let shift = 0; shift < 30; shift += 10) {
    const count = new Uint32Array(1025)
    for (let i = 0; i < n; i++) count[((code[i] >>> shift) & 1023) + 1]++
    for (let i = 0; i < 1024; i++) count[i + 1] += count[i]
    for (let i = 0; i < n; i++) { const v = from[i]; to[count[(code[v] >>> shift) & 1023]++] = v }
    ;[from, to] = [to, from]
  }
  return from
}

/** Los cortes de una malla consigo misma. Se guarda: una malla no cambia. */
export function tangleOf(m: PolyMesh): Tangle {
  let t = known.get(m)
  if (!t) known.set(m, (t = search(m)))
  return t
}

/** Los cortes de unas caras con todo lo demás (y entre ellas), sin mirar lo que queda lejos: para comprobar lo que se acaba de añadir. Con más de `most` caras cerca, null: no se mira. */
export function tangleWith(m: PolyMesh, mask: Uint8Array, most: number): Near | null
export function tangleWith(m: PolyMesh, mask: Uint8Array): Near
export function tangleWith(m: PolyMesh, mask: Uint8Array, most = Infinity): Near | null {
  const lo: Vec3 = [Infinity, Infinity, Infinity], hi: Vec3 = [-Infinity, -Infinity, -Infinity], near: number[] = [], { P, FO, FV } = m
  for (let f = 0; f < m.nf; f++) if (mask[f]) for (let k = FO[f]; k < FO[f + 1]; k++) for (let d = 0; d < 3; d++) { const x = P[FV[k] * 3 + d]; if (x < lo[d]) lo[d] = x; if (x > hi[d]) hi[d] = x }
  for (let f = 0; f < m.nf; f++) {
    let out = false
    for (let d = 0; d < 3 && !out; d++) { let a = Infinity, b = -Infinity; for (let k = FO[f]; k < FO[f + 1]; k++) { const x = P[FV[k] * 3 + d]; if (x < a) a = x; if (x > b) b = x } out = b < lo[d] || a > hi[d] }
    if (!out) near.push(f)
  }
  if (near.length > most) return null
  const t = tangleOf(near.length === m.nf ? m : part(m, near))
  return { spots: t.spots.filter((s) => [...s.touched].some((f) => mask[near[f]])), doubled: t.doubled?.pairs.some((p) => p.some((f) => mask[near[f]])) ? t.doubled.area : 0 }
}

function search(m: PolyMesh): Tangle {
  const none: Tangle = { pairs: 0, faces: new Set(), length: 0, spots: [], capped: false }
  let n = 0
  for (let f = 0; f < m.nf; f++) n += m.FO[f + 1] - m.FO[f] - 2
  if (n < 2) return none
  const P = m.P, T = new Int32Array(n * 3), F = new Int32Array(n), boxes = new Float32Array(n * 6)
  let k = 0
  eachTriangle(m, (f, a, b, c) => { T[k * 3] = a; T[k * 3 + 1] = b; T[k * 3 + 2] = c; F[k++] = f })
  n = k
  for (let i = 0; i < n; i++) for (let d = 0; d < 3; d++) {
    const a = P[T[i * 3] + d], b = P[T[i * 3 + 1] + d], c = P[T[i * 3 + 2] + d], low = a < b ? a : b, high = a > b ? a : b, slack = 1e-6 * (a < 0 ? -a : a)
    // En float32 y sin quedarse corto
    boxes[i * 6 + d] = (low < c ? low : c) - slack
    boxes[i * 6 + 3 + d] = (high > c ? high : c) + slack
  }
  const { min, max } = m.bbox(), size = v3.dist(min, max), tol = 1e-7 * size, hits: number[] = [], where: number[] = [], order = nearby(boxes, n, min, max)
  // Las cajas en ese orden, seguidas, y encima un árbol completo: el nodo i tiene debajo el 2i + 1 y el 2i + 2, y las hojas, cuatro triángulos seguidos
  const O = new Float32Array(n * 6), V = new Int32Array(n * 3), G = new Int32Array(n)
  for (let s = 0; s < n; s++) { const i = order[s]; G[s] = F[i]; for (let d = 0; d < 6; d++) O[s * 6 + d] = boxes[i * 6 + d]; V[s * 3] = T[i * 3]; V[s * 3 + 1] = T[i * 3 + 1]; V[s * 3 + 2] = T[i * 3 + 2] }
  // El plano de cada uno: hacia dónde mira y a qué distancia. Con él se descarta casi todo: el otro triángulo queda entero a un lado
  const N = new Float64Array(n * 4)
  for (let s = 0; s < n; s++) {
    const a = V[s * 3], b = V[s * 3 + 1], c = V[s * 3 + 2], x1 = P[b] - P[a], y1 = P[b + 1] - P[a + 1], z1 = P[b + 2] - P[a + 2], x2 = P[c] - P[a], y2 = P[c + 1] - P[a + 1], z2 = P[c + 2] - P[a + 2]
    const x = y1 * z2 - z1 * y2, y = z1 * x2 - x1 * z2, z = x1 * y2 - y1 * x2, l = Math.sqrt(x * x + y * y + z * z) || 1
    N[s * 4] = x / l
    N[s * 4 + 1] = y / l
    N[s * 4 + 2] = z / l
    N[s * 4 + 3] = (x * P[a] + y * P[a + 1] + z * P[a + 2]) / l
  }
  let wide = 1
  while (wide * LEAF < n) wide *= 2
  const first = wide - 1, B = new Float32Array((2 * wide - 1) * 6)
  for (let i = 0; i < wide; i++) {
    const o = (first + i) * 6
    B[o] = B[o + 1] = B[o + 2] = Infinity
    B[o + 3] = B[o + 4] = B[o + 5] = -Infinity
    for (let s = i * LEAF, end = Math.min(n, s + LEAF); s < end; s++) for (let d = 0; d < 3; d++) { if (O[s * 6 + d] < B[o + d]) B[o + d] = O[s * 6 + d]; if (O[s * 6 + 3 + d] > B[o + 3 + d]) B[o + 3 + d] = O[s * 6 + 3 + d] }
  }
  for (let i = first - 1; i >= 0; i--) { const o = i * 6, l = (2 * i + 1) * 6, r = l + 6; for (let d = 0; d < 3; d++) { B[o + d] = Math.min(B[l + d], B[r + d]); B[o + 3 + d] = Math.max(B[l + 3 + d], B[r + 3 + d]) } }
  let capped = false, total = 0
  const seg = new Float64Array(6), twice: number[] = [], over: number[] = []
  /** Un triángulo contra unos cuantos seguidos. */
  const against = (s: number, from: number, to: number): void => {
    const o = s * 6, x0 = O[o], y0 = O[o + 1], z0 = O[o + 2], x1 = O[o + 3], y1 = O[o + 4], z1 = O[o + 5], a = V[s * 3], b = V[s * 3 + 1], c = V[s * 3 + 2]
    for (let e = from, p = from * 6; e < to; e++, p += 6) {
      if (O[p] > x1 || O[p + 3] < x0 || O[p + 1] > y1 || O[p + 4] < y0 || O[p + 2] > z1 || O[p + 5] < z0) continue
      const u = V[e * 3], v = V[e * 3 + 1], w = V[e * 3 + 2], same = +(u === a || u === b || u === c) + +(v === a || v === b || v === c) + +(w === a || w === b || w === c)
      const S = s * 4, E = e * 4, cos = N[S] * N[E] + N[S + 1] * N[E + 1] + N[S + 2] * N[E + 2]
      if (cos > FLAT || cos < -FLAT) {
        if (G[s] === G[e]) continue
        // Las vecinas de una superficie lisa, casi todas: con un lado en común siguen al otro lado de él, y con un punto, en otro sector
        if (cos > 0 && (same === 2 || (same === 1 && aside(P, N, S, a, b, c, u, v, w)))) continue
        const area = same < 3 ? stacked(P, N, S, a, b, c, u, v, w, tol) : 0
        if (area > 0 || same === 3) {
          twice.push(cos > 0 ? s : -s - 1, e)
          over.push(area || areaOf(P, a, b, c))
          if (over.length >= MOST) capped = true
          continue
        }
      }
      if (same > 1 || G[s] === G[e] || !crossing(P, N, S, E, a, b, c, u, v, w, tol, same === 1, seg)) continue
      hits.push(order[s], order[e])
      for (let d = 0; d < 6; d++) where.push(seg[d])
      total += Math.hypot(seg[0] - seg[3], seg[1] - seg[4], seg[2] - seg[5])
      if (hits.length >= 2 * MOST) capped = true
    }
  }
  // El árbol contra sí mismo: cada nodo con su hermano, y dentro de cada uno, otra vez. Dos ramas que no se tocan se descartan de una vez
  let stack = new Int32Array(1024), top = 0
  const push = (x: number, y: number): void => { if (top + 2 > stack.length) { const more = new Int32Array(stack.length * 2); more.set(stack); stack = more } stack[top++] = x; stack[top++] = y }
  push(0, 0)
  while (top && !capped) {
    const y = stack[--top], x = stack[--top], leaf = x >= first, p = x * 6, q = y * 6
    if (x === y) {
      if (!leaf) { push(2 * x + 1, 2 * x + 1); push(2 * x + 2, 2 * x + 2); push(2 * x + 1, 2 * x + 2) }
      else for (let i = (x - first) * LEAF, end = Math.min(n, i + LEAF); i < end; i++) against(i, i + 1, end)
      continue
    }
    if (B[p] > B[q + 3] || B[p + 3] < B[q] || B[p + 1] > B[q + 4] || B[p + 4] < B[q + 1] || B[p + 2] > B[q + 5] || B[p + 5] < B[q + 2]) continue
    // Los dos van siempre a la misma altura del árbol
    if (leaf) {
      const from = (y - first) * LEAF, to = Math.min(n, from + LEAF)
      for (let i = (x - first) * LEAF, end = Math.min(n, i + LEAF), o = i * 6; i < end; i++, o += 6) if (O[o] <= B[q + 3] && O[o + 3] >= B[q] && O[o + 1] <= B[q + 4] && O[o + 4] >= B[q + 1] && O[o + 2] <= B[q + 5] && O[o + 5] >= B[q + 2]) against(i, from, to)
    }
    else { const l = 2 * x + 1, r = 2 * y + 1; push(l, r); push(l, r + 1); push(l + 1, r); push(l + 1, r + 1) }
  }
  const doubled = twice.length ? doubledOf(m, twice, over, order, F) : undefined
  if (!hits.length) return doubled ? { ...none, doubled, capped } : none
  // Cada línea de corte es un sitio: se juntan los tramos que acaban donde empieza otro. Dos cuadrículas, media casilla corrida una de otra, para que nadie
  // se quede solo por caer justo en una raya
  const { of } = loose(m), pairs = hits.length / 2, up = Int32Array.from({ length: pairs }, (_, i) => i), root = (x: number): number => { while (up[x] !== x) x = up[x] = up[up[x]]; return x }, faces = new Set<number>(), cell = 1e-6 * size
  for (const t of hits) faces.add(F[t])
  for (const shift of [0, 0.5]) {
    const ends = new Map<string, number>(), at = (x: number): number => Math.floor(x / cell + shift)
    for (let e = 0; e < pairs * 2; e++) { const key = `${at(where[e * 3])},${at(where[e * 3 + 1])},${at(where[e * 3 + 2])}`, h = e >> 1, old = ends.get(key); if (old === undefined) ends.set(key, h); else up[root(h)] = root(old) }
  }
  const groups = new Map<number, Tangle["spots"][number] & { long: number }>()
  for (let h = 0; h < pairs; h++) {
    const r = root(h), f = F[hits[h * 2]], g = F[hits[h * 2 + 1]], S = where.slice(h * 6, h * 6 + 6), l = Math.hypot(S[0] - S[3], S[1] - S[4], S[2] - S[5]), pq: [number, number] = of[f] < of[g] ? [of[f], of[g]] : [of[g], of[f]]
    let s = groups.get(r)
    if (!s) groups.set(r, (s = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity], length: 0, long: 0, pieces: pq, faces: [f, g], touched: new Set() }))
    for (let d = 0; d < 3; d++) { s.min[d] = Math.min(s.min[d], S[d], S[d + 3]); s.max[d] = Math.max(s.max[d], S[d], S[d + 3]) }
    s.length += l
    s.touched.add(f).add(g)
    if (l > s.long) { s.long = l; s.faces = [f, g]; s.pieces = pq }
  }
  return { pairs, faces, length: total, spots: [...groups.values()].map(({ long: _, ...s }) => s).sort((x, y) => y.length - x.length), capped, ...(doubled ? { doubled } : {}) }
}

/** Coseno a partir del cual dos triángulos pueden estar en el mismo plano: después se mide. */
const FLAT = 1 - 1e-9
/**
 * De las parejas de triángulos pegados uno encima de otro, las que están mal. Dos piezas sueltas que se apoyan (cada una mira a un lado) solo se tocan; dentro
 * de una misma pieza, o mirando las dos al mismo lado, la superficie está dos veces. También si una es el hueco de la otra: ahí no hay dos piezas, sino un
 * agujero tapado con la tapa de fuera y la de dentro.
 */
function doubledOf(m: PolyMesh, twice: readonly number[], over: readonly number[], order: Uint32Array, F: Int32Array): Doubled | undefined {
  const { of } = loose(m), pairs = new Map<number, [number, number]>(), faces = new Set<number>()
  let area = 0, big = 0, at: Vec3 = [0, 0, 0], hollow: Uint8Array | null = null
  for (let i = 0; i < over.length; i++) {
    const s = twice[i * 2], f = F[order[s < 0 ? -s - 1 : s]], g = F[order[twice[i * 2 + 1]]]
    if (s < 0 && of[f] !== of[g] && (hollow ??= hollows(m, of))[of[f]] === hollow[of[g]]) continue
    area += over[i]
    pairs.set(f < g ? f * m.nf + g : g * m.nf + f, [f, g])
    faces.add(f).add(g)
    const least = m.faceArea(f) < m.faceArea(g) ? f : g
    if (over[i] > big) { big = over[i]; at = m.faceCenter(least) }
  }
  return pairs.size ? { pairs: [...pairs.values()], faces, area, at } : undefined
}
/** Qué piezas sueltas son un hueco: cerradas y vueltas hacia dentro. */
function hollows(m: PolyMesh, of: Int32Array): Uint8Array {
  let n = 0
  for (let f = 0; f < m.nf; f++) n = Math.max(n, of[f] + 1)
  const full = new Float64Array(n), open = new Uint8Array(n), P = m.P
  eachTriangle(m, (f, a, b, c) => { full[of[f]] += P[a] * (P[b + 1] * P[c + 2] - P[b + 2] * P[c + 1]) + P[a + 1] * (P[b + 2] * P[c] - P[b] * P[c + 2]) + P[a + 2] * (P[b] * P[c + 1] - P[b + 1] * P[c]) })
  for (const f of m.edges().values()) if (f.length === 1) open[of[f[0]]] = 1
  return Uint8Array.from(full, (v, i) => +(v < 0 && !open[i]))
}
const areaOf = (P: Float64Array, a: number, b: number, c: number): number => {
  const x1 = P[b] - P[a], y1 = P[b + 1] - P[a + 1], z1 = P[b + 2] - P[a + 2], x2 = P[c] - P[a], y2 = P[c + 1] - P[a + 1], z2 = P[c + 2] - P[a + 2]
  return Math.hypot(y1 * z2 - z1 * y2, z1 * x2 - x1 * z2, x1 * y2 - y1 * x2) / 2
}
/** Dos triángulos de un plano que miran igual y comparten una esquina: ¿sale cada uno hacia un lado distinto? */
function aside(P: Float64Array, N: Float64Array, s: number, a: number, b: number, c: number, u: number, v: number, w: number): boolean {
  const first = a === u || a === v || a === w, second = !first && (b === u || b === v || b === w), p = first ? a : second ? b : c, a1 = first ? b : second ? c : a, a2 = first ? c : second ? a : b, b1 = p === u ? v : p === v ? w : u, b2 = p === u ? w : p === v ? u : v
  const nx = N[s], ny = N[s + 1], nz = N[s + 2], ax = Math.abs(nx), ay = Math.abs(ny), az = Math.abs(nz), i = ax >= ay && ax >= az ? 1 : ay >= az ? 2 : 0, j = i === 1 ? 2 : i === 2 ? 0 : 1, way = (i === 1 ? nx : i === 2 ? ny : nz) < 0 ? -1 : 1, x = P[p + i], y = P[p + j]
  const px = P[a1 + i] - x, py = P[a1 + j] - y, qx = P[a2 + i] - x, qy = P[a2 + j] - y, rx = P[b1 + i] - x, ry = P[b1 + j] - y, tx = P[b2 + i] - x, ty = P[b2 + j] - y
  const pr = (px * ry - py * rx) * way, pt = (px * ty - py * tx) * way, qr = (qx * ry - qy * rx) * way, qt = (qx * ty - qy * tx) * way
  return (pr <= 0 && pt <= 0) || (qr >= 0 && qt >= 0) || (pr >= 0 && qr >= 0) || (pt <= 0 && qt <= 0)
}
const A2 = new Float64Array(6), B2 = new Float64Array(6)
let clip = new Float64Array(24), next = new Float64Array(24)
/** Cuánto se tapan dos triángulos que están en el mismo plano: 0 si no lo están, o si solo se tocan por un lado. */
function stacked(P: Float64Array, N: Float64Array, s: number, a: number, b: number, c: number, u: number, v: number, w: number, tol: number): number {
  const nx = N[s], ny = N[s + 1], nz = N[s + 2], d = N[s + 3]
  if (Math.abs(nx * P[u] + ny * P[u + 1] + nz * P[u + 2] - d) > tol || Math.abs(nx * P[v] + ny * P[v + 1] + nz * P[v + 2] - d) > tol || Math.abs(nx * P[w] + ny * P[w + 1] + nz * P[w + 2] - d) > tol) return 0
  // En el plano de los ejes que mejor lo miran, los dos antihorarios
  const ax = Math.abs(nx), ay = Math.abs(ny), az = Math.abs(nz), i = ax >= ay && ax >= az ? 1 : ay >= az ? 2 : 0, j = i === 1 ? 2 : i === 2 ? 0 : 1, long = Math.max(ax, ay, az)
  flat(P, a, b, c, i, j, P[a + i], P[a + j], A2)
  flat(P, u, v, w, i, j, P[a + i], P[a + j], B2)
  if (apart(A2, B2, tol) || apart(B2, A2, tol)) return 0
  let n = 3
  clip.set(B2)
  for (let e = 0; e < 3 && n; e++) {
    const x = A2[e * 2], y = A2[e * 2 + 1], f = (e + 1) % 3, dx = A2[f * 2] - x, dy = A2[f * 2 + 1] - y
    let k = 0
    for (let q = 0; q < n; q++) {
      const r = (q + 1) % n, px = clip[q * 2], py = clip[q * 2 + 1], qx = clip[r * 2], qy = clip[r * 2 + 1], h = dx * (py - y) - dy * (px - x), g = dx * (qy - y) - dy * (qx - x)
      if (h >= 0) { next[k * 2] = px; next[k++ * 2 + 1] = py }
      if (h > 0 !== g > 0 && h !== g) { const t = h / (h - g); next[k * 2] = px + (qx - px) * t; next[k++ * 2 + 1] = py + (qy - py) * t }
    }
    n = k
    ;[clip, next] = [next, clip]
  }
  let area = 0
  for (let q = 0; q < n; q++) { const r = (q + 1) % n; area += clip[q * 2] * clip[r * 2 + 1] - clip[r * 2] * clip[q * 2 + 1] }
  return Math.max(0, area) / 2 / long
}
/** Un triángulo en dos ejes, antihorario y medido desde (x0, y0): lejos del origen se perdería precisión. */
function flat(P: Float64Array, a: number, b: number, c: number, i: number, j: number, x0: number, y0: number, out: Float64Array): void {
  out[0] = P[a + i] - x0; out[1] = P[a + j] - y0; out[2] = P[b + i] - x0; out[3] = P[b + j] - y0; out[4] = P[c + i] - x0; out[5] = P[c + j] - y0
  if ((out[2] - out[0]) * (out[5] - out[1]) - (out[3] - out[1]) * (out[4] - out[0]) < 0) { const x = out[2], y = out[3]; out[2] = out[4]; out[3] = out[5]; out[4] = x; out[5] = y }
}
/** ¿Hay un lado de A con todo B al otro lado? */
function apart(A: Float64Array, B: Float64Array, tol: number): boolean {
  for (let e = 0; e < 3; e++) {
    const x = A[e * 2], y = A[e * 2 + 1], f = (e + 1) % 3, dx = A[f * 2] - x, dy = A[f * 2 + 1] - y, most = 2 * tol * Math.sqrt(dx * dx + dy * dy)
    if (dx * (B[1] - y) - dy * (B[0] - x) <= most && dx * (B[3] - y) - dy * (B[2] - x) <= most && dx * (B[5] - y) - dy * (B[4] - x) <= most) return true
  }
  return false
}

/**
 * ¿Se cortan de verdad dos triángulos? Tocarse no cuenta: ni una cara apoyada en otra, ni una esquina que llega justo. `corner`: comparten un vértice, y ahí
 * ya se tocan. Deja en `out` los dos extremos del corte. Método de Möller: los dos planos se cortan en una recta, y en ella tienen que pisarse los dos tramos.
 */
function crossing(P: Float64Array, N: Float64Array, s: number, e: number, a: number, b: number, c: number, u: number, v: number, w: number, tol: number, corner: boolean, out: Float64Array): boolean {
  const nx = N[s], ny = N[s + 1], nz = N[s + 2], d = N[s + 3]
  let du = nx * P[u] + ny * P[u + 1] + nz * P[u + 2] - d, dv = nx * P[v] + ny * P[v + 1] + nz * P[v + 2] - d, dw = nx * P[w] + ny * P[w + 1] + nz * P[w + 2] - d
  if ((du > -tol && dv > -tol && dw > -tol) || (du < tol && dv < tol && dw < tol)) return false
  const mx = N[e], my = N[e + 1], mz = N[e + 2], g = N[e + 3]
  let da = mx * P[a] + my * P[a + 1] + mz * P[a + 2] - g, db = mx * P[b] + my * P[b + 1] + mz * P[b + 2] - g, dc = mx * P[c] + my * P[c + 1] + mz * P[c + 2] - g
  if ((da > -tol && db > -tol && dc > -tol) || (da < tol && db < tol && dc < tol)) return false
  if (Math.abs(du) < tol) du = 0
  if (Math.abs(dv) < tol) dv = 0
  if (Math.abs(dw) < tol) dw = 0
  if (Math.abs(da) < tol) da = 0
  if (Math.abs(db) < tol) db = 0
  if (Math.abs(dc) < tol) dc = 0
  // La recta de los dos planos, y dónde entra y sale de ella cada triángulo
  let lx = ny * mz - nz * my, ly = nz * mx - nx * mz, lz = nx * my - ny * mx
  const ll = Math.sqrt(lx * lx + ly * ly + lz * lz)
  if (ll < 1e-9) return false
  lx /= ll; ly /= ll; lz /= ll
  span(P, a, b, c, da, db, dc, lx, ly, lz)
  const s0 = lo.t, s1 = hi.t, ax = lo.x, ay = lo.y, az = lo.z, bx = hi.x, by = hi.y, bz = hi.z
  span(P, u, v, w, du, dv, dw, lx, ly, lz)
  const t0 = Math.max(s0, lo.t), t1 = Math.min(s1, hi.t)
  // Con un vértice en común el tramo empieza en él: tiene que seguir más allá
  if (!(t1 - t0 > (corner ? 10 * tol : 2 * tol))) return false
  if (s0 >= lo.t) (out[0] = ax), (out[1] = ay), (out[2] = az)
  else (out[0] = lo.x), (out[1] = lo.y), (out[2] = lo.z)
  if (s1 <= hi.t) (out[3] = bx), (out[4] = by), (out[5] = bz)
  else (out[3] = hi.x), (out[4] = hi.y), (out[5] = hi.z)
  return true
}
const lo = { t: 0, x: 0, y: 0, z: 0 }, hi = { t: 0, x: 0, y: 0, z: 0 }
/** Por dónde cruza el otro plano un triángulo, sabiendo a cuánto de él está cada vértice. */
function span(P: Float64Array, a: number, b: number, c: number, da: number, db: number, dc: number, lx: number, ly: number, lz: number): void {
  lo.t = Infinity
  hi.t = -Infinity
  for (let i = 0; i < 3; i++) {
    const p = i === 0 ? a : i === 1 ? b : c, q = i === 0 ? b : i === 1 ? c : a, dp = i === 0 ? da : i === 1 ? db : dc, dq = i === 0 ? db : i === 1 ? dc : da
    if (dp > 0 === dq > 0 && dp !== 0 && dq !== 0) continue
    if (dp === dq) continue
    const s = dp / (dp - dq)
    if (s < 0 || s > 1) continue
    const x = P[p] + (P[q] - P[p]) * s, y = P[p + 1] + (P[q + 1] - P[p + 1]) * s, z = P[p + 2] + (P[q + 2] - P[p + 2]) * s, t = x * lx + y * ly + z * lz
    if (t < lo.t) (lo.t = t), (lo.x = x), (lo.y = y), (lo.z = z)
    if (t > hi.t) (hi.t = t), (hi.x = x), (hi.y = y), (hi.z = z)
  }
}
