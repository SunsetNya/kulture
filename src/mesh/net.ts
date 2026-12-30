// De una rejilla de distancias a una superficie en cuadros: un vértice en cada celda que cruza y un cuadro por cada arista cruzada.

import type { Vec3 } from "../math/vec.ts"

/** Puntos y caras de tres o cuatro lados. */
export type Loose = { P: number[]; Q: number[][] }
/** La superficie donde `F` vale 0 (dentro, negativo), mirando hacia fuera. `F` va por x, luego y, luego z. */
export function net(F: ArrayLike<number>, lo: Vec3, [nx, ny, nz]: readonly number[], h: number): Loose | null {
  const N = nx * ny * nz, id = (x: number, y: number, z: number): number => x + nx * (y + ny * z)
  const spot = new Int32Array(N).fill(-1), P: number[] = [], Q: number[][] = []
  for (let z = 0; z + 1 < nz; z++) for (let y = 0; y + 1 < ny; y++) for (let x = 0; x + 1 < nx; x++) {
    // Casi todas las celdas están enteras dentro o enteras fuera
    const o = id(x, y, z), out = F[o] > 0
    if (F[o + 1] > 0 === out && F[o + nx] > 0 === out && F[o + nx + 1] > 0 === out && F[o + nx * ny] > 0 === out && F[o + nx * ny + 1] > 0 === out && F[o + nx * ny + nx] > 0 === out && F[o + nx * ny + nx + 1] > 0 === out) continue
    let sx = 0, sy = 0, sz = 0, c = 0
    for (let e = 0; e < 12; e++) {
      const axis = e >> 2, u = e & 1, v = (e >> 1) & 1, p = axis === 0 ? [0, u, v] : axis === 1 ? [u, 0, v] : [u, v, 0], q = [...p]
      q[axis] = 1
      const f0 = F[id(x + p[0], y + p[1], z + p[2])], f1 = F[id(x + q[0], y + q[1], z + q[2])]
      if (f0 > 0 === f1 > 0) continue
      const t = Math.max(0.02, Math.min(0.98, Number.isFinite(f0) && Number.isFinite(f1) ? f0 / (f0 - f1) : 0.5))
      ;(sx += p[0] + (axis === 0 ? t : 0)), (sy += p[1] + (axis === 1 ? t : 0)), (sz += p[2] + (axis === 2 ? t : 0)), c++
    }
    if (c) (spot[id(x, y, z)] = P.length / 3), P.push(lo[0] + (x + sx / c) * h, lo[1] + (y + sy / c) * h, lo[2] + (z + sz / c) * h)
  }
  for (let z = 1; z + 1 < nz; z++) for (let y = 1; y + 1 < ny; y++) for (let x = 1; x + 1 < nx; x++) {
    const i = id(x, y, z), inside = !(F[i] > 0)
    if (inside === !(F[i + 1] > 0) && inside === !(F[i + nx] > 0) && inside === !(F[i + nx * ny] > 0)) continue
    for (const [j, q] of [[i + 1, [id(x, y - 1, z - 1), id(x, y, z - 1), i, id(x, y - 1, z)]], [i + nx, [id(x - 1, y, z - 1), id(x - 1, y, z), i, id(x, y, z - 1)]], [i + nx * ny, [id(x - 1, y - 1, z), id(x, y - 1, z), i, id(x - 1, y, z)]]] as const) {
      if (inside === !(F[j] > 0)) continue
      const v = q.map((c) => spot[c])
      if (v.every((c) => c >= 0)) Q.push(inside ? v : v.toReversed())
    }
  }
  return Q.length ? { P, Q } : null
}
/** Quita los escalones de la rejilla sin encoger la prenda (Taubin). */
export function relaxed({ P, Q }: Loose, rounds: number): Loose {
  const n = P.length / 3, near: Set<number>[] = Array.from({ length: n }, () => new Set())
  for (const q of Q) q.forEach((a, i) => { const b = q[(i + 1) % q.length]; near[a].add(b); near[b].add(a) })
  let X = P
  for (let r = 0; r < rounds; r++) for (const k of [0.55, -0.57]) {
    const Y = X.slice()
    near.forEach((list, i) => { if (!list.size) return; for (let c = 0; c < 3; c++) { let s = 0; for (const j of list) s += X[j * 3 + c]; Y[i * 3 + c] += k * (s / list.size - X[i * 3 + c]) } })
    X = Y
  }
  return { P: X, Q }
}
