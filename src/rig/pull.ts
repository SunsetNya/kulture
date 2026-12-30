// Entre qué y qué queda una piel en su pose, sin escribirla (doblarla de verdad es cosa de skinning.ts), a tandas que se reparten entre hilos. Cada hueso, de
// una vez en los ejes de la malla: así cada punto son cuatro multiplicaciones por una matriz y no hay que hacerle la suya.

/** `A`: por hueso, 12 números (3×3 por columnas y traslación) que llevan un punto de la malla en reposo a donde lo pone ese hueso solo. `c`: lo que corrige que los cuatro pesos no sumen uno justo. */
export type Bones = { A: Float64Array; c: Float64Array }

/** Vértices que se miden de una vez. */
export const LOT = 8192
export type ReachTask = Bones & { idx: Uint16Array; w: Float32Array; P: Float64Array | Float32Array; n: number; /** De la malla al mundo. */ W: Float64Array; /** Por tanda: lo más bajo y lo más alto en cada eje. */ out: Float64Array }
/** Entre qué y qué quedan los vértices de unas tandas, sin escribirlos: para una caja no hace falta la malla. */
export function pulledReach({ A, c, idx, w, P, n, W, out }: ReachTask, a: number, b: number): void {
  const c0 = c[0], c1 = c[1], c2 = c[2]
  for (let lot = a; lot < b; lot++) {
    let x1 = Infinity, y1 = Infinity, z1 = Infinity, x2 = -Infinity, y2 = -Infinity, z2 = -Infinity
    for (let i = lot * LOT, end = Math.min(n, i + LOT); i < end; i++) {
      const s = i * 3, x = P[s], y = P[s + 1], z = P[s + 2]
      let px = 0, py = 0, pz = 0, sum = 0
      for (let j = i * 4, e = j + 4; j < e; j++) {
        const t = w[j]
        if (!(t > 0)) continue
        const o = idx[j] * 12
        px += t * (A[o] * x + A[o + 3] * y + A[o + 6] * z + A[o + 9])
        py += t * (A[o + 1] * x + A[o + 4] * y + A[o + 7] * z + A[o + 10])
        pz += t * (A[o + 2] * x + A[o + 5] * y + A[o + 8] * z + A[o + 11])
        sum += t
      }
      if (!(sum > 0)) (px = x), (py = y), (pz = z)
      else (px += (sum - 1) * c0), (py += (sum - 1) * c1), (pz += (sum - 1) * c2)
      const u = W[0] * px + W[4] * py + W[8] * pz, v = W[1] * px + W[5] * py + W[9] * pz, q = W[2] * px + W[6] * py + W[10] * pz
      if (u < x1) x1 = u
      if (u > x2) x2 = u
      if (v < y1) y1 = v
      if (v > y2) y2 = v
      if (q < z1) z1 = q
      if (q > z2) z2 = q
    }
    out.set([x1, y1, z1, x2, y2, z2], lot * 6)
  }
}
