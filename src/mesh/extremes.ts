// Qué vértice de una malla llega más lejos en una dirección, sin mirarlos todos. Con eso salen su caja en el mundo, lo que
// ocupa en pantalla y el encuadre: mil copias de una roca, giradas cada una a su manera, preguntan seis mil veces lo mismo.
//
// Las direcciones se reparten en triángulos sobre una esfera (un octaedro que se va partiendo en cuatro). Dentro de cada
// triángulo solo unos pocos vértices pueden ser el extremo: si uno queda por detrás de otro en las tres esquinas, queda por
// detrás en todas las direcciones de dentro, que son mezclas de esas tres. Es exacto, y las listas se hacen al pedirlas.

import { derived } from "../core/attic.ts"
import type { Vec3 } from "../math/vec.ts"

/** Un triángulo de direcciones: sus esquinas y los vértices que pueden ser el extremo (dónde empiezan en P; null = todos). */
type Cell = { a: Vec3; b: Vec3; c: Vec3; list: Int32Array | null; kids: (Cell | null)[] }
type Points = ArrayLike<number> & object

const index = derived<object, { asked: number; roots: Cell[] }>()
/** Preguntas a partir de las que compensa el índice, y vértices por debajo de los que nunca. */
const OFTEN = 24, FEW = 100

const add = (p: Vec3, q: Vec3): Vec3 => [p[0] + q[0], p[1] + q[1], p[2] + q[2]]

/** Los vértices de `from` que pueden ser el extremo en algún punto del triángulo de direcciones. */
function candidates(P: Points, from: Int32Array | null, a: Vec3, b: Vec3, c: Vec3): Int32Array {
  const n = from ? from.length : P.length / 3, ha = new Float64Array(n), hb = new Float64Array(n), hc = new Float64Array(n)
  // Los que ganan en cada esquina y en el centro: contra ellos se mide a los demás
  const win = [0, 0, 0, 0], top = [-Infinity, -Infinity, -Infinity, -Infinity]
  for (let i = 0; i < n; i++) {
    const o = from ? from[i] : i * 3, x = P[o], y = P[o + 1], z = P[o + 2]
    const u = (ha[i] = a[0] * x + a[1] * y + a[2] * z), v = (hb[i] = b[0] * x + b[1] * y + b[2] * z), w = (hc[i] = c[0] * x + c[1] * y + c[2] * z), s = u + v + w
    if (u > top[0]) (top[0] = u), (win[0] = i)
    if (v > top[1]) (top[1] = v), (win[1] = i)
    if (w > top[2]) (top[2] = w), (win[2] = i)
    if (s > top[3]) (top[3] = s), (win[3] = i)
  }
  const out: number[] = []
  next: for (let i = 0; i < n; i++) {
    for (const k of win) if (ha[i] < ha[k] && hb[i] < hb[k] && hc[i] < hc[k]) continue next
    out.push(from ? from[i] : i * 3)
  }
  return Int32Array.from(out)
}

/** Dónde empieza en P (tres números por vértice) el que llega más lejos en la dirección (x, y, z). P no debe estar vacío. */
export function extreme(P: Points, x: number, y: number, z: number): number {
  let known = index.get(P)
  if (!known) {
    const roots: Cell[] = []
    for (let k = 0; k < 8; k++) roots.push({ a: [k & 1 ? -1 : 1, 0, 0], b: [0, k & 2 ? -1 : 1, 0], c: [0, 0, k & 4 ? -1 : 1], list: null, kids: [null, null, null, null] })
    index.set(P, (known = { asked: 0, roots }))
  }
  let list: Int32Array | null = null
  if (P.length > FEW * 3 && known.asked++ >= OFTEN) {
    let cell = known.roots[(x < 0 ? 1 : 0) | (y < 0 ? 2 : 0) | (z < 0 ? 4 : 0)]
    // La dirección como mezcla de las esquinas: u·a + v·b + w·c
    let u = Math.abs(x), v = Math.abs(y), w = Math.abs(z)
    list = cell.list ??= candidates(P, null, cell.a, cell.b, cell.c)
    for (let depth = 0; list.length > 12 && depth < 8; depth++) {
      const { a, b, c, kids }: Cell = cell, k = u >= v + w ? 0 : v >= u + w ? 1 : w >= u + v ? 2 : 3
      if (!kids[k]) {
        const ab = add(a, b), bc = add(b, c), ca = add(c, a), [p, q, r] = k === 0 ? [a, ab, ca] : k === 1 ? [ab, b, bc] : k === 2 ? [ca, bc, c] : [ab, bc, ca]
        kids[k] = { a: p, b: q, c: r, list: candidates(P, list, p, q, r), kids: [null, null, null, null] }
      }
      cell = kids[k]!
      list = cell.list!
      if (k === 0) u -= v + w
      else if (k === 1) v -= u + w
      else if (k === 2) w -= u + v
      else [u, v, w] = [(u + v - w) / 2, (v + w - u) / 2, (w + u - v) / 2]
    }
  }
  let best = -Infinity, at = 0
  for (let i = 0, n = list ? list.length : P.length / 3; i < n; i++) {
    const o = list ? list[i] : i * 3, d = x * P[o] + y * P[o + 1] + z * P[o + 2]
    if (d > best) {
      best = d
      at = o
    }
  }
  return at
}
