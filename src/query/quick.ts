// Un árbol de triángulos para tocar una superficie: se ordenan por cercanía (código de Morton) y se parten por la mitad. Se hace diez veces antes que el del
// trazador (render/bvh.ts), que reparte por superficie para que cada rayo mire lo menos posible; aquí hay miles de preguntas, no millones.

import type { BVH } from "../render/types.ts"

const LEAF = 4
const spread = (v: number): number => {
  v = (v | (v << 16)) & 0x030000ff
  v = (v | (v << 8)) & 0x0300f00f
  v = (v | (v << 4)) & 0x030c30c3
  return (v | (v << 2)) & 0x09249249
}

/** `P`: 9 números por triángulo. `tri` y `triSrc` como en BVH. */
export function quickBVH(P: Float32Array): BVH {
  const n = Math.floor(P.length / 9)
  let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity
  const C = new Float32Array(n * 3)
  for (let t = 0, i = 0, c = 0; t < n; t++, i += 9, c += 3) {
    const x = P[i] + P[i + 3] + P[i + 6], y = P[i + 1] + P[i + 4] + P[i + 7], z = P[i + 2] + P[i + 5] + P[i + 8]
    C[c] = x
    C[c + 1] = y
    C[c + 2] = z
    if (x < x0) x0 = x
    if (x > x1) x1 = x
    if (y < y0) y0 = y
    if (y > y1) y1 = y
    if (z < z0) z0 = z
    if (z > z1) z1 = z
  }
  // El mismo paso en los tres ejes: una pieza alargada no debe quedar partida en lonchas
  const s = 1023.99 / Math.max(x1 - x0, y1 - y0, z1 - z0, 1e-30)
  let key = new Uint32Array(n), idx = new Uint32Array(n), key2 = new Uint32Array(n), idx2 = new Uint32Array(n)
  const h0 = new Uint32Array(1024), h1 = new Uint32Array(1024), h2 = new Uint32Array(1024)
  for (let t = 0, c = 0; t < n; t++, c += 3) {
    const k = (spread((C[c] - x0) * s) | (spread((C[c + 1] - y0) * s) << 1) | (spread((C[c + 2] - z0) * s) << 2)) >>> 0
    key[t] = k
    idx[t] = t
    h0[k & 1023]++
    h1[(k >>> 10) & 1023]++
    h2[k >>> 20]++
  }
  for (const [h, shift] of [[h0, 0], [h1, 10], [h2, 20]] as const) {
    let sum = 0
    for (let b = 0; b < 1024; b++) {
      const c = h[b]
      h[b] = sum
      sum += c
    }
    for (let i = 0; i < n; i++) {
      const k = key[i], at = h[(k >>> shift) & 1023]++
      key2[at] = k
      idx2[at] = idx[i]
    }
    ;[key, key2, idx, idx2] = [key2, key, idx2, idx]
  }
  // Los triángulos, ya en orden: primera esquina y los dos lados
  const tri = new Float32Array(n * 9)
  for (let i = 0, d = 0; i < n; i++, d += 9) {
    const o = idx[i] * 9, x = P[o], y = P[o + 1], z = P[o + 2]
    tri[d] = x
    tri[d + 1] = y
    tri[d + 2] = z
    tri[d + 3] = P[o + 3] - x
    tri[d + 4] = P[o + 4] - y
    tri[d + 5] = P[o + 5] - z
    tri[d + 6] = P[o + 6] - x
    tri[d + 7] = P[o + 7] - y
    tri[d + 8] = P[o + 8] - z
  }
  const nf = new Float32Array(Math.max(1, 2 * n) * 8), ni = new Int32Array(nf.buffer)
  let nodes = 1
  const stack = new Int32Array(192)
  let sp = 3
  stack[1] = 0
  stack[2] = n
  while (sp) {
    const end = stack[--sp], start = stack[--sp], node = stack[--sp], o = node * 8, count = end - start
    if (count <= LEAF) {
      ni[o + 6] = start
      ni[o + 7] = count
      continue
    }
    const l = nodes
    nodes += 2
    ni[o + 6] = l
    ni[o + 7] = 0
    // Se parte donde cambia el bit más alto que cambia; si deja un lado casi vacío, por la mitad
    let mid = (start + end) >> 1
    const a = key[start], b = key[end - 1]
    if (a !== b) {
      const bit = 31 - Math.clz32(a ^ b), limit = ((b >>> bit) << bit) >>> 0
      let lo = start, hi = end - 1
      while (lo < hi) {
        const m = (lo + hi) >> 1
        if (key[m] < limit) lo = m + 1
        else hi = m
      }
      mid = lo
    }
    stack[sp++] = l
    stack[sp++] = start
    stack[sp++] = mid
    stack[sp++] = l + 1
    stack[sp++] = mid
    stack[sp++] = end
  }
  for (let j = nodes - 1; j >= 0; j--) {
    const o = j * 8, a = ni[o + 6], c = ni[o + 7]
    let bx = Infinity, by = Infinity, bz = Infinity, tx = -Infinity, ty = -Infinity, tz = -Infinity
    if (c > 0) {
      for (let i = a; i < a + c; i++)
        for (let k = idx[i] * 9, e = k + 9; k < e; k += 3) {
          const x = P[k], y = P[k + 1], z = P[k + 2]
          if (x < bx) bx = x
          if (x > tx) tx = x
          if (y < by) by = y
          if (y > ty) ty = y
          if (z < bz) bz = z
          if (z > tz) tz = z
        }
    } else if (a > 0)
      for (let e = a * 8, w = 0; w < 2; w++, e += 8) {
        if (nf[e] < bx) bx = nf[e]
        if (nf[e + 1] < by) by = nf[e + 1]
        if (nf[e + 2] < bz) bz = nf[e + 2]
        if (nf[e + 3] > tx) tx = nf[e + 3]
        if (nf[e + 4] > ty) ty = nf[e + 4]
        if (nf[e + 5] > tz) tz = nf[e + 5]
      }
    nf[o] = bx
    nf[o + 1] = by
    nf[o + 2] = bz
    nf[o + 3] = tx
    nf[o + 4] = ty
    nf[o + 5] = tz
  }
  const F = nf.slice(0, nodes * 8)
  return { nodesF: F, nodesI: new Int32Array(F.buffer), tri, triSrc: idx }
}
