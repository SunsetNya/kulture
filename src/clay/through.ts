// Una piel que pasa por unos puntos: desde un centro, a cada dirección le toca una distancia, y entre punto y punto va suave (una placa que se dobla lo
// menos posible). Es como se levanta una cara de unas medidas: la frente a tanto, el pómulo a tanto, la punta de la nariz a tanto.

import { type Vec3, hypot } from "../math/vec.ts"

/** Pasos por vuelta y de polo a polo de la rejilla en la que se apunta lo ya calculado, y el lado de cada azulejo. */
const TURN = 768, TALL = 384, TILE = 16
/** Lo lejos que queda la piel en cada dirección, y lo que se inclina ahí respecto a la que sería una esfera (0, nada). */
export type Around = { readonly far: (dx: number, dy: number, dz: number) => number; readonly lean: (dx: number, dy: number, dz: number) => number; readonly most: number; readonly least: number }

/**
 * `points`: cada uno, su sitio y, si lleva un cuarto número, lo que puede apartarse de él la piel, en metros: 0, pasa justo por ahí; con más, lo medido a ojo
 * no deja bultos.
 */
export function through(center: Vec3, points: readonly (readonly number[])[]): Around {
  const n = points.length, m = n + 4, D = new Float64Array(n * 3), R = new Float64Array(n)
  let mean = 0
  points.forEach((p, i) => { const x = p[0] - center[0], y = p[1] - center[1], z = p[2] - center[2], r = hypot(x, y, z); D.set([x / r, y / r, z / r], i * 3); R[i] = r; mean += r / n })
  // Cada punto tira con el cubo de lo que dista la dirección de la suya, y un plano para lo que sea parejo: lo más liso que pasa por todos
  const A = new Float64Array(m * (m + 1)), W = m + 1
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) { const d = hypot(D[i * 3] - D[j * 3], D[i * 3 + 1] - D[j * 3 + 1], D[i * 3 + 2] - D[j * 3 + 2]); A[i * W + j] = d * d * d }
    A[i * W + i] = ((points[i][3] ?? 0) / mean) * 0.02
    for (let c = 0; c < 4; c++) { const v = c === 3 ? 1 : D[i * 3 + c]; A[i * W + n + c] = v; A[(n + c) * W + i] = v }
    A[i * W + m] = R[i]
  }
  for (let c = 0; c < m; c++) {
    let p = c
    for (let r = c + 1; r < m; r++) if (Math.abs(A[r * W + c]) > Math.abs(A[p * W + c])) p = r
    if (p !== c) for (let k = c; k <= m; k++) { const t = A[c * W + k]; A[c * W + k] = A[p * W + k]; A[p * W + k] = t }
    const d = A[c * W + c] || 1e-12
    for (let r = c + 1; r < m; r++) { const f = A[r * W + c] / d; if (f !== 0) for (let k = c; k <= m; k++) A[r * W + k] -= f * A[c * W + k] }
  }
  const w = new Float64Array(m)
  for (let r = m - 1; r >= 0; r--) { let s = A[r * W + m]; for (let k = r + 1; k < m; k++) s -= A[r * W + k] * w[k]; w[r] = s / (A[r * W + r] || 1e-12) }
  const lo = Math.min(...R) * 0.6, hi = Math.max(...R) * 1.15
  const exact = (x: number, y: number, z: number): number => { let s = w[n] * x + w[n + 1] * y + w[n + 2] * z + w[n + 3]; for (let i = 0, o = 0; i < n; i++, o += 3) { const a = x - D[o], b = y - D[o + 1], c = z - D[o + 2], q = a * a + b * b + c * c; s += w[i] * q * Math.sqrt(q) } return s < lo ? lo : s > hi ? hi : s }
  // Solo se calcula lo que se mira, a azulejos; entre nudos, curva por cuatro
  const tiles: (Float64Array | undefined)[] = [], across = TURN / TILE, wide = TILE + 3
  const tile = (i: number, j: number): Float64Array => {
    const id = j * across + i, had = tiles[id]
    if (had) return had
    const t = new Float64Array(wide * wide)
    for (let b = 0; b < wide; b++) for (let a = 0; a < wide; a++) { const u = ((i * TILE + a - 1) / TURN) * 2 * Math.PI, v = ((j * TILE + b - 1) / TALL - 0.5) * Math.PI, c = Math.cos(v); t[b * wide + a] = exact(Math.sin(u) * c, -Math.cos(u) * c, Math.sin(v)) }
    return (tiles[id] = t)
  }
  const curve = (a: number, b: number, c: number, d: number, t: number): number => b + 0.5 * t * (c - a + t * (2 * a - 5 * b + 4 * c - d + t * (3 * (b - c) + d - a)))
  const at = (u: number, v: number): number => {
    const U = u < 0 ? u + TURN : u >= TURN ? u - TURN : u, V = v < 0 ? 0 : v > TALL - 1e-6 ? TALL - 1e-6 : v, iu = Math.floor(U), iv = Math.floor(V), i = Math.floor(iu / TILE), j = Math.floor(iv / TILE), t = tile(i, j), a = iu - i * TILE, b = iv - j * TILE, fu = U - iu, fv = V - iv, o = b * wide + a
    return curve(curve(t[o], t[o + 1], t[o + 2], t[o + 3], fu), curve(t[o + wide], t[o + wide + 1], t[o + wide + 2], t[o + wide + 3], fu), curve(t[o + 2 * wide], t[o + 2 * wide + 1], t[o + 2 * wide + 2], t[o + 2 * wide + 3], fu), curve(t[o + 3 * wide], t[o + 3 * wide + 1], t[o + 3 * wide + 2], t[o + 3 * wide + 3], fu), fv)
  }
  const U = (dx: number, dy: number): number => (Math.atan2(dx, -dy) / (2 * Math.PI)) * TURN, V = (dz: number): number => (Math.asin(dz < -1 ? -1 : dz > 1 ? 1 : dz) / Math.PI + 0.5) * TALL
  return {
    most: hi, least: lo, far: (x, y, z) => at(U(x, y), V(z)),
    lean: (x, y, z) => { const u = U(x, y), v = V(z), c = Math.max(0.05, Math.sqrt(1 - z * z)), k = TURN / (4 * Math.PI), r = at(u, v), a = ((at(u + 1, v) - at(u - 1, v)) * k) / c / r, b = ((at(u, v + 1) - at(u, v - 1)) * (TALL / Math.PI)) / 2 / r; return Math.sqrt(a * a + b * b) },
  }
}
