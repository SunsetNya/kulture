// Encontrar los puntos que están en el mismo sitio, entre los hilos del corro. Lo que sale no depende de cuántos haya: de cada sitio, el primero de la lista.

import { list } from "../core/shared.ts"
import { room, scratch, share } from "../side/pool.ts"

const real = new Float64Array(3), bits = new Int32Array(real.buffer)
/** El cajón de un punto. Sumar cero deja un solo cero: −0 y 0 son el mismo sitio. */
function drawer(P: ArrayLike<number>, o: number, mask: number): number {
  real[0] = P[o] + 0
  real[1] = P[o + 1] + 0
  real[2] = P[o + 2] + 0
  const h = Math.imul(Math.imul(Math.imul(bits[0] ^ Math.imul(bits[1], 0x9e3779b1), 0x85ebca6b) ^ bits[2] ^ Math.imul(bits[3], 0xc2b2ae35), 0x27d4eb2f) ^ bits[4] ^ Math.imul(bits[5], 0x165667b1), 0x9e3779b1)
  return (h ^ (h >>> 15)) & mask
}
type Claim = { P: Float64Array | Float32Array; table: Int32Array; mask: number }
/** Cada punto se apunta en su cajón; de los del mismo sitio queda el menor, lleguen en el orden que lleguen. En la tabla, el cero es «vacío». */
export function weldClaim({ P, table, mask }: Claim, from: number, to: number): void {
  for (let v = from; v < to; v++) {
    const o = v * 3, x = P[o], y = P[o + 1], z = P[o + 2]
    for (let h = drawer(P, o, mask); ; ) {
      let u = Atomics.load(table, h)
      if (u === 0 && (u = Atomics.compareExchange(table, h, 0, v + 1)) === 0) break
      const q = (u - 1) * 3
      if (P[q] === x && P[q + 1] === y && P[q + 2] === z) {
        while (v + 1 < u) { const now = Atomics.compareExchange(table, h, u, v + 1); if (now === u) break; u = now }
        break
      }
      h = (h + 1) & mask
    }
  }
}
export function weldFind({ P, table, mask, root }: Claim & { root: Int32Array }, from: number, to: number): void {
  for (let v = from; v < to; v++) {
    const o = v * 3, x = P[o], y = P[o + 1], z = P[o + 2]
    for (let h = drawer(P, o, mask); ; h = (h + 1) & mask) {
      const u = table[h] - 1, q = u * 3
      if (u < 0 || (P[q] === x && P[q + 1] === y && P[q + 2] === z)) { root[v] = u < 0 ? v : u; break }
    }
  }
}
/** De cada punto, cuál es (numerados en orden de aparición), y de cada uno de esos, el primero de la lista. */
export function weldMany(P: Float64Array | Float32Array): { id: Int32Array; first: Int32Array } {
  const nv = P.length / 3, id = list(Int32Array, nv)
  let cap = 16
  while (cap < nv * 1.5) cap *= 2
  let n = 0
  scratch(() => {
    const table = room(Int32Array, cap), data = { P, table, mask: cap - 1, root: id }
    share("weldClaim", weldClaim, data, nv, 1 << 15)
    share("weldFind", weldFind, data, nv, 1 << 15)
  })
  const first = new Int32Array(nv)
  // El primero de cada sitio va siempre antes que los demás: al llegar a ellos ya tiene su número
  for (let v = 0; v < nv; v++) { const r = id[v]; if (r === v) { first[n] = v; id[v] = n++ } else id[v] = id[r] }
  return { id, first: first.slice(0, n) }
}
