// Lo que comparte un cuerpo con una caja (el suelo, una pared, el asiento de una silla) sin cortar sólidos: se recorren sus triángulos
// una vez. El volumen de lo que queda a un lado de unos planos es la suma de las pirámides de sus trozos vistas desde un punto que esté
// en todos ellos: las tapas del corte pasan por ese punto y no suman nada. Vale mientras el cuerpo no asome a la vez por dos caras opuestas.

import { m4 } from "../math/vec.ts"
import { type Obj, type State, evaluatedMesh, worldMatrix } from "../core/doc.ts"
import type { PolyMesh } from "../mesh/mesh.ts"
import { lazily } from "../core/lazy.ts"

const contact = lazily(import.meta.url)<typeof import("./contact.ts")>("./contact.ts")

type Range = { readonly lo: readonly number[]; readonly hi: readonly number[] }
const boxes = new WeakMap<PolyMesh, Range | null>()
/** De una malla que es una caja recta en su espacio, de dónde a dónde va; null si no lo es. */
function boxOf(m: PolyMesh): Range | null {
  let hit = boxes.get(m)
  if (hit === undefined) {
    const { P } = m, lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity]
    let is = m.nv === 8 && m.nf === 6 && m.FO[6] === 24
    for (let i = 0; is && i < 24; i++) (lo[i % 3] = Math.min(lo[i % 3], P[i])), (hi[i % 3] = Math.max(hi[i % 3], P[i]))
    const tiny = is ? 1e-9 * Math.max(...hi.map((h, k) => h - lo[k])) : 0, seen = new Set<number>()
    for (let v = 0; is && v < 8; v++) {
      let corner = 0
      for (let k = 0; k < 3; k++) { const x = P[v * 3 + k]; if (x > hi[k] - tiny) corner |= 1 << k; else if (x > lo[k] + tiny) is = false }
      seen.add(corner)
    }
    boxes.set(m, (hit = is && seen.size === 8 && contact().isClosed(m) ? { lo, hi } : null))
  }
  return hit
}

let Q = new Float64Array(3072)
const A = new Float64Array(64), B = new Float64Array(64)
/** Lo que comparten dos cosas, en metros cúbicos, si una es una caja y la otra un sólido cerrado que no la cruza de parte a parte; si no, null. Lo que está dentro del todo no la atraviesa: 0. */
export function sharedWithBox(state: State, a: Obj, b: Obj): number | null {
  let box = boxOf(evaluatedMesh(b)), body = a, crate = b
  if (!box) {
    box = boxOf(evaluatedMesh(a))
    if (!box) return null
    ;(body = b), (crate = a)
  }
  const m = evaluatedMesh(body)
  if (!contact().isClosed(m)) return null
  const { lo, hi } = box, W = worldMatrix(state, crate), M = m4.mul(m4.invert(W), worldMatrix(state, body)), { P, FO, FV, nv, nf } = m, min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity]
  if (Q.length < nv * 3) Q = new Float64Array(nv * 3)
  for (let v = 0; v < nv * 3; v += 3) {
    const x = P[v], y = P[v + 1], z = P[v + 2]
    for (let k = 0; k < 3; k++) {
      const c = M[k] * x + M[k + 4] * y + M[k + 8] * z + M[k + 12]
      Q[v + k] = c
      if (c < min[k]) min[k] = c
      if (c > max[k]) max[k] = c
    }
  }
  // Los planos por los que asoma: el eje, por qué lado, y el punto que está en todos
  const cuts: { k: number; sign: number; at: number }[] = [], O = [0, 1, 2].map((k) => (min[k] + max[k]) / 2)
  for (let k = 0; k < 3; k++) {
    if (min[k] >= hi[k] || max[k] <= lo[k]) return 0
    const over = max[k] > hi[k], below = min[k] < lo[k]
    if (over && below) return null
    if (over || below) cuts.push({ k, sign: over ? 1 : -1, at: (O[k] = over ? hi[k] : lo[k]) })
  }
  if (!cuts.length) return 0
  let sum = 0
  for (let f = 0; f < nf; f++) {
    const s = FO[f], e = FO[f + 1], i = FV[s] * 3
    for (let j = s + 1; j + 1 < e; j++) {
      const u = FV[j] * 3, w = FV[j + 1] * 3
      if (cuts.some(({ k, sign, at }) => sign * (Q[i + k] - at) >= 0 && sign * (Q[u + k] - at) >= 0 && sign * (Q[w + k] - at) >= 0)) continue
      for (let k = 0; k < 3; k++) (A[k] = Q[i + k]), (A[3 + k] = Q[u + k]), (A[6 + k] = Q[w + k])
      let n = 3, from = A, to = B
      for (const { k, sign, at } of cuts) {
        let c = 0
        for (let p = 0; p < n; p++) {
          const g = p * 3, h = ((p + 1) % n) * 3, dg = sign * (from[g + k] - at), dh = sign * (from[h + k] - at)
          if (dg <= 0) { for (let q = 0; q < 3; q++) to[c * 3 + q] = from[g + q]; c++ }
          if ((dg < 0 && dh > 0) || (dg > 0 && dh < 0)) { const t = dg / (dg - dh); for (let q = 0; q < 3; q++) to[c * 3 + q] = from[g + q] + (from[h + q] - from[g + q]) * t; c++ }
        }
        n = c
        ;[from, to] = [to, from]
        if (n < 3) break
      }
      const x0 = from[0] - O[0], y0 = from[1] - O[1], z0 = from[2] - O[2]
      for (let p = 1; p + 1 < n; p++) {
        const g = p * 3, x1 = from[g] - O[0], y1 = from[g + 1] - O[1], z1 = from[g + 2] - O[2], x2 = from[g + 3] - O[0], y2 = from[g + 4] - O[1], z2 = from[g + 5] - O[2]
        sum += x0 * (y1 * z2 - z1 * y2) - y0 * (x1 * z2 - z1 * x2) + z0 * (x1 * y2 - y1 * x2)
      }
    }
  }
  return Math.abs((sum / 6) * m4.det3(W))
}
