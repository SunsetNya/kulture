// Lo que sigue a algo en una malla: la línea de aristas que continúa por el otro lado de cada vértice, las que quedan enfrente en cada cuadro, el camino
// más corto entre dos puntos, la superficie que se ve de una pieza. Con esto se elige por vecindad, sin saber el número de nada.

import { type Vec3, v3 } from "../math/vec.ts"
import { ANGLE_SLACK, type PolyMesh } from "./mesh.ts"
import { derived } from "../core/attic.ts"

/** Las aristas de cada vértice: `to[from[v] … from[v + 1]]` son los otros extremos. */
export type Star = { from: Int32Array; to: Int32Array }
const stars = derived<PolyMesh, Star>()
export function starOf(m: PolyMesh): Star {
  let s = stars.get(m)
  if (s) return s
  const { a, b } = m.edges().flat(), from = new Int32Array(m.nv + 1), to = new Int32Array(a.length * 2)
  for (let e = 0; e < a.length; e++) from[a[e] + 1]++, from[b[e] + 1]++
  for (let v = 0; v < m.nv; v++) from[v + 1] += from[v]
  const at = from.slice(0, m.nv)
  for (let e = 0; e < a.length; e++) {
    to[at[a[e]]++] = b[e]
    to[at[b[e]]++] = a[e]
  }
  stars.set(m, (s = { from, to }))
  return s
}
export const neighbours = (s: Star, v: number): Int32Array => s.to.subarray(s.from[v], s.from[v + 1])

/** La línea de aristas que pasa por cada una: en un vértice de cuatro, la de enfrente; por un borde, el borde. */
export function loops(m: PolyMesh, seeds: Iterable<number>): Set<number> {
  const edges = m.edges(), s = starOf(m), out = new Set<number>()
  for (const seed of seeds) {
    if (out.has(seed)) continue
    out.add(seed)
    const [p, q] = m.edgeFromKey(seed), rim = edges.get(seed)!.length === 1
    for (const [from, to] of [[p, q], [q, p]]) for (let a = from, b = to; ; ) {
      const near = neighbours(s, b), here = edges.get(m.edgeKey(a, b))!
      const next = rim ? [...near].filter((c) => c !== a && edges.get(m.edgeKey(b, c))!.length === 1) : near.length === 4 ? [...near].filter((c) => c !== a && !edges.get(m.edgeKey(b, c))!.some((f) => here.includes(f))) : []
      if (next.length !== 1) break
      const k = m.edgeKey(b, next[0])
      if (out.has(k)) break
      out.add(k)
      a = b
      b = next[0]
    }
  }
  return out
}

/** Las que quedan enfrente, de cuadro en cuadro, y los cuadros por los que se pasa. */
export function rings(m: PolyMesh, seeds: Iterable<number>): { edges: Set<number>; faces: Set<number> } {
  const edges = m.edges(), out = new Set<number>(seeds), faces = new Set<number>()
  for (const k of out) for (const f of edges.get(k)!) {
    if (m.faceSize(f) !== 4) continue
    faces.add(f)
    const [a, b] = m.edgeFromKey(k), v = m.face(f), i = v.findIndex((x, j) => (x === a && v[(j + 1) % 4] === b) || (x === b && v[(j + 1) % 4] === a))
    out.add(m.edgeKey(v[(i + 2) % 4], v[(i + 3) % 4]))
  }
  return { edges: out, faces }
}

/** El ángulo en grados entre las dos caras de cada arista; una de borde, 180. */
export function bendOf(m: PolyMesh, faces: readonly number[]): number {
  if (faces.length !== 2) return 180
  const N = m.faceNormals(), f = faces[0] * 3, g = faces[1] * 3
  return (Math.acos(Math.min(1, Math.max(-1, N[f] * N[g] + N[f + 1] * N[g + 1] + N[f + 2] * N[g + 2]))) * 180) / Math.PI
}

/** La línea que sigue a cada arista sin torcer más de `angle` grados y sin dejar de ser del mismo tipo: una viva sigue por las vivas; un borde, por el borde. */
export function chains(m: PolyMesh, seeds: Iterable<number>, angle: number): Set<number> {
  const edges = m.edges(), s = starOf(m), out = new Set<number>(), least = Math.cos(((angle + ANGLE_SLACK) * Math.PI) / 180), kind = (k: number): number => { const f = edges.get(k)!; return f.length !== 2 ? 2 : +(bendOf(m, f) > 30 + ANGLE_SLACK) }
  for (const seed of seeds) {
    if (out.has(seed)) continue
    out.add(seed)
    const [p, q] = m.edgeFromKey(seed), mine = kind(seed)
    for (const [from, to] of [[p, q], [q, p]]) for (let a = from, b = to; ; ) {
      const way = v3.norm(v3.sub(m.vert(b), m.vert(a)))
      let best = least, next = -1
      for (const c of neighbours(s, b)) {
        if (c === a || kind(m.edgeKey(b, c)) !== mine) continue
        const straight = v3.dot(way, v3.norm(v3.sub(m.vert(c), m.vert(b))))
        if (straight > best) { best = straight; next = c }
      }
      if (next < 0 || out.has(m.edgeKey(b, next))) break
      out.add(m.edgeKey(b, next))
      a = b
      b = next
    }
  }
  return out
}

/** El vértice más cercano a un punto. */
export function nearest(m: PolyMesh, p: Vec3): number {
  let best = -1, least = Infinity
  for (let v = 0, P = m.P; v < m.nv; v++) {
    const x = P[v * 3] - p[0], y = P[v * 3 + 1] - p[1], z = P[v * 3 + 2] - p[2], d = x * x + y * y + z * z
    if (d < least) { least = d; best = v }
  }
  return best
}

/** Distancia por las aristas desde unos vértices, hasta `far`; y de cuál se llega a cada uno. */
export function spread(m: PolyMesh, seeds: Iterable<number>, far = Infinity, goal = -1): { d: Float64Array; back: Int32Array } {
  const s = starOf(m), d = new Float64Array(m.nv).fill(Infinity), back = new Int32Array(m.nv).fill(-1), heap: number[] = [], P = m.P
  // Un montón de parejas (distancia, vértice), en una sola lista
  const push = (v: number, k: number): void => {
    let i = heap.length / 2
    heap.push(k, v)
    while (i) {
      const up = (i - 1) >> 1
      if (heap[up * 2] <= k) break
      heap[i * 2] = heap[up * 2]
      heap[i * 2 + 1] = heap[up * 2 + 1]
      i = up
    }
    heap[i * 2] = k
    heap[i * 2 + 1] = v
  }
  const pop = (): [number, number] => {
    const k = heap[0], v = heap[1], lv = heap.pop()!, lk = heap.pop()!, n = heap.length / 2
    if (n) {
      let i = 0
      for (;;) {
        let c = i * 2 + 1
        if (c >= n) break
        if (c + 1 < n && heap[(c + 1) * 2] < heap[c * 2]) c++
        if (heap[c * 2] >= lk) break
        heap[i * 2] = heap[c * 2]
        heap[i * 2 + 1] = heap[c * 2 + 1]
        i = c
      }
      heap[i * 2] = lk
      heap[i * 2 + 1] = lv
    }
    return [k, v]
  }
  for (const v of seeds) if (d[v]) { d[v] = 0; push(v, 0) }
  while (heap.length) {
    const [k, v] = pop()
    if (k > d[v]) continue
    if (v === goal) break
    for (let i = s.from[v]; i < s.from[v + 1]; i++) {
      const u = s.to[i], x = P[u * 3] - P[v * 3], y = P[u * 3 + 1] - P[v * 3 + 1], z = P[u * 3 + 2] - P[v * 3 + 2], n = k + Math.sqrt(x * x + y * y + z * z)
      if (n < d[u] && n <= far) { d[u] = n; back[u] = v; push(u, n) }
    }
  }
  return { d, back }
}

/** El camino más corto por las aristas que pasa por unos vértices, en orden. null si están en piezas distintas. */
export function route(m: PolyMesh, stops: readonly number[]): number[] | null {
  const out = [stops[0]]
  for (let i = 0; i + 1 < stops.length; i++) {
    const { back } = spread(m, [stops[i]], Infinity, stops[i + 1]), leg: number[] = []
    for (let v = stops[i + 1]; v !== stops[i]; v = back[v]) {
      if (v < 0) return null
      leg.push(v)
    }
    out.push(...leg.reverse())
  }
  return out
}

/** Las caras a las que se llega desde unas sin cruzar una arista de más de `angle` grados. */
export function patch(m: PolyMesh, mask: Uint8Array, angle: number): Uint8Array {
  const out = mask.slice(), { a, b, one, two, many } = m.edges().flat(), N = m.faceNormals(), least = Math.cos((Math.min(180, angle + ANGLE_SLACK) * Math.PI) / 180), first = new Int32Array(m.nf + 1), links: number[] = []
  for (let e = 0; e < a.length; e++) {
    const f = one[e], g = two[e]
    if (many[e] !== 2 || N[f * 3] * N[g * 3] + N[f * 3 + 1] * N[g * 3 + 1] + N[f * 3 + 2] * N[g * 3 + 2] < least) continue
    first[f + 1]++
    first[g + 1]++
    links.push(f, g)
  }
  for (let f = 0; f < m.nf; f++) first[f + 1] += first[f]
  const at = first.slice(0, m.nf), to = new Int32Array(links.length), queue: number[] = []
  for (let i = 0; i < links.length; i += 2) {
    to[at[links[i]]++] = links[i + 1]
    to[at[links[i + 1]]++] = links[i]
  }
  for (let f = 0; f < m.nf; f++) if (out[f]) queue.push(f)
  while (queue.length) {
    const f = queue.pop()!
    for (let i = first[f]; i < first[f + 1]; i++) if (!out[to[i]]) { out[to[i]] = 1; queue.push(to[i]) }
  }
  return out
}
