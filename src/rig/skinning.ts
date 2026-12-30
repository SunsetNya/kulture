// Doblar una malla con sus huesos: vértice a vértice, y por eso se reparte entre los hilos del corro (side/pool.ts). La transformación de cada uno se hace y se
// usa en el momento: guardar las de todos (doce números por vértice) pesaba cuatro veces lo que la malla.

import { jointList } from "../core/shared.ts"
import { share } from "../side/pool.ts"
import { NO_BONE, type Slopes, readTilt } from "./slopes.ts"

/** Con qué se dobla: las matrices de los huesos, dónde estaba la malla al vincularla y, de cada vértice, sus cuatro huesos y sus pesos. */
type Bones = { mats: Float32Array; bind: readonly number[]; idx: Uint16Array; w: Float32Array }
type Bending = Bones & {
  /** Lo que se mueve: puntos y, si son esquinas de triángulos, hacia dónde miran y de qué vértice sale cada una. */
  P: Float64Array | Float32Array
  N: Float32Array | null
  vert: Uint32Array | null
  toP: Float64Array | Float32Array
  toN: Float32Array | null
  /** Cuánto cambian los pesos alrededor de cada esquina (slopes.ts); null si van todas a una. */
  slopes: Slopes | null
}

/**
 * Quien da la transformación de cada vértice (12 números: 3×3 por columnas y traslación), que lo lleva del reposo a la pose ya en el espacio local de la
 * malla: vínculo⁻¹ · Σ pesoᵢ · pielᵢ · vínculo. La deja siempre en la misma lista. `apart`: cuánto separan dos huesos a un punto de la malla.
 */
export function transformer({ mats: M, bind: B, idx, w }: Bones): { L: Float64Array; at: (v: number) => void; apart: (a: number, b: number, x: number, y: number, z: number, out: Float64Array) => void } {
  const L = new Float64Array(12), S = new Float64Array(12)
  const a = B[0], b = B[1], c = B[2], d = B[4], e = B[5], f = B[6], g = B[8], h = B[9], i = B[10]
  const det = a * (e * i - f * h) - d * (b * i - c * h) + g * (b * f - c * e)
  const k = Math.abs(det) > 1e-300 ? 1 / det : 0
  // Inversa de la parte 3×3 del vínculo (filas)
  const i00 = (e * i - f * h) * k, i01 = (g * f - d * i) * k, i02 = (d * h - g * e) * k
  const i10 = (c * h - b * i) * k, i11 = (a * i - g * c) * k, i12 = (g * b - a * h) * k
  const i20 = (b * f - c * e) * k, i21 = (d * c - a * f) * k, i22 = (a * e - d * b) * k
  let last = -1
  /** ¿Tira de los dos lo mismo? Una hebilla va entera con un hueso. */
  const alike = (p: number, q: number): boolean => w[p] === w[q] && idx[p] === idx[q] && w[p + 1] === w[q + 1] && idx[p + 1] === idx[q + 1] && w[p + 2] === w[q + 2] && idx[p + 2] === idx[q + 2] && w[p + 3] === w[q + 3] && idx[p + 3] === idx[q + 3]
  return {
    L,
    apart(p, q, x, y, z, out) {
      // En el espacio del esqueleto, y de vuelta
      const X = B[0] * x + B[4] * y + B[8] * z + B[12], Y = B[1] * x + B[5] * y + B[9] * z + B[13], Z = B[2] * x + B[6] * y + B[10] * z + B[14], o = p * 16, u = q * 16
      const dx = (M[u] - M[o]) * X + (M[u + 4] - M[o + 4]) * Y + (M[u + 8] - M[o + 8]) * Z + M[u + 12] - M[o + 12]
      const dy = (M[u + 1] - M[o + 1]) * X + (M[u + 5] - M[o + 5]) * Y + (M[u + 9] - M[o + 9]) * Z + M[u + 13] - M[o + 13]
      const dz = (M[u + 2] - M[o + 2]) * X + (M[u + 6] - M[o + 6]) * Y + (M[u + 10] - M[o + 10]) * Z + M[u + 14] - M[o + 14]
      out[0] = i00 * dx + i01 * dy + i02 * dz
      out[1] = i10 * dx + i11 * dy + i12 * dz
      out[2] = i20 * dx + i21 * dy + i22 * dz
    },
    at(v) {
      if (last >= 0 && (v === last || alike(v * 4, last * 4))) return
      last = v
      S.fill(0)
      let sw = 0
      for (let j = 0; j < 4; j++) {
        const wt = w[v * 4 + j]
        if (!(wt > 0)) continue
        const o = idx[v * 4 + j] * 16
        S[0] += wt * M[o]; S[1] += wt * M[o + 1]; S[2] += wt * M[o + 2]
        S[3] += wt * M[o + 4]; S[4] += wt * M[o + 5]; S[5] += wt * M[o + 6]
        S[6] += wt * M[o + 8]; S[7] += wt * M[o + 9]; S[8] += wt * M[o + 10]
        S[9] += wt * M[o + 12]; S[10] += wt * M[o + 13]; S[11] += wt * M[o + 14]
        sw += wt
      }
      if (!(sw > 0)) {
        S.fill(0)
        S[0] = S[4] = S[8] = 1
      }
      // T = S · B  (3×3 y traslación)
      const t0 = S[0] * B[0] + S[3] * B[1] + S[6] * B[2], t1 = S[1] * B[0] + S[4] * B[1] + S[7] * B[2], t2 = S[2] * B[0] + S[5] * B[1] + S[8] * B[2]
      const t3 = S[0] * B[4] + S[3] * B[5] + S[6] * B[6], t4 = S[1] * B[4] + S[4] * B[5] + S[7] * B[6], t5 = S[2] * B[4] + S[5] * B[5] + S[8] * B[6]
      const t6 = S[0] * B[8] + S[3] * B[9] + S[6] * B[10], t7 = S[1] * B[8] + S[4] * B[9] + S[7] * B[10], t8 = S[2] * B[8] + S[5] * B[9] + S[8] * B[10]
      const t9 = S[0] * B[12] + S[3] * B[13] + S[6] * B[14] + S[9] - B[12]
      const t10 = S[1] * B[12] + S[4] * B[13] + S[7] * B[14] + S[10] - B[13]
      const t11 = S[2] * B[12] + S[5] * B[13] + S[8] * B[14] + S[11] - B[14]
      // L = B⁻¹ · T
      L[0] = i00 * t0 + i01 * t1 + i02 * t2; L[1] = i10 * t0 + i11 * t1 + i12 * t2; L[2] = i20 * t0 + i21 * t1 + i22 * t2
      L[3] = i00 * t3 + i01 * t4 + i02 * t5; L[4] = i10 * t3 + i11 * t4 + i12 * t5; L[5] = i20 * t3 + i21 * t4 + i22 * t5
      L[6] = i00 * t6 + i01 * t7 + i02 * t8; L[7] = i10 * t6 + i11 * t7 + i12 * t8; L[8] = i20 * t6 + i21 * t7 + i22 * t8
      L[9] = i00 * t9 + i01 * t10 + i02 * t11; L[10] = i10 * t9 + i11 * t10 + i12 * t11; L[11] = i20 * t9 + i21 * t10 + i22 * t11
    },
  }
}
/** Dobla los puntos de `from` a `to`. */
export function bendPart(t: Bending, from: number, to: number): void {
  const { P, N, vert, toP, toN, slopes } = t, { L, at, apart } = transformer(t), T = new Float64Array(9), D = new Float64Array(3)
  for (let c = from; c < to; c++) {
    at(vert ? vert[c] : c)
    const s = c * 3, x = P[s], y = P[s + 1], z = P[s + 2]
    toP[s] = L[0] * x + L[3] * y + L[6] * z + L[9]
    toP[s + 1] = L[1] * x + L[4] * y + L[7] * z + L[10]
    toP[s + 2] = L[2] * x + L[5] * y + L[8] * z + L[11]
    if (!N) continue
    // Dos pasos por la superficie, a dónde van a parar, y la que corta a los dos
    const nx = N[s], ny = N[s + 1], nz = N[s + 2], k = nz > -0.99999 ? 1 / (1 + nz) : 0
    const ex = k ? 1 - nx * nx * k : 0, ey = k ? -nx * ny * k : -1, ez = k ? -nx : 0, fx = ny * ez - nz * ey, fy = nz * ex - nx * ez, fz = nx * ey - ny * ex
    let ax = L[0] * ex + L[3] * ey + L[6] * ez, ay = L[1] * ex + L[4] * ey + L[7] * ez, az = L[2] * ex + L[5] * ey + L[8] * ez
    let bx = L[0] * fx + L[3] * fy + L[6] * fz, by = L[1] * fx + L[4] * fy + L[7] * fz, bz = L[2] * fx + L[5] * fy + L[8] * fz
    const r = slopes ? slopes.at[c] : -1
    if (r >= 0) {
      const { bone } = slopes!, o = r * 4
      readTilt(slopes!.tilt, r, T)
      for (let j = 1; j < 4 && bone[o + j] !== NO_BONE; j++) {
        const e = j * 3 - 3, u = T[e] * ex + T[e + 1] * ey + T[e + 2] * ez, v = T[e] * fx + T[e + 1] * fy + T[e + 2] * fz
        apart(bone[o], bone[o + j], x, y, z, D)
        ax += D[0] * u; ay += D[1] * u; az += D[2] * u
        bx += D[0] * v; by += D[1] * v; bz += D[2] * v
      }
    }
    let mx = ay * bz - az * by, my = az * bx - ax * bz, mz = ax * by - ay * bx, l = Math.sqrt(mx * mx + my * my + mz * mz)
    if (!(l > 1e-20)) (mx = nx), (my = ny), (mz = nz), (l = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1)
    toN![s] = mx / l
    toN![s + 1] = my / l
    toN![s + 2] = mz / l
  }
}

/** Los vértices de una malla (`n`) doblados. Los puntos y el resultado van en el espacio local de la malla. */
export function bentPoints(P: Float64Array, n: number, { mats, bind, idx, w }: Bones): Float64Array {
  const toP = jointList(Float64Array, n * 3)
  share("bendPart", bendPart, { mats, bind, idx, w, P, N: null, vert: null, toP, toN: null, slopes: null }, n)
  return toP
}
/**
 * Las esquinas de unos triángulos ya preparados para dibujar (dónde están, hacia dónde miran y de qué vértice sale cada una), dobladas sin cambiar su orden: así
 * las UV y las texturas, que se calculan con la malla en reposo, siguen casando con la malla posada. `slopes`: las cuestas de sus pesos.
 */
export function bentCorners(P: Float32Array, N: Float32Array, vert: Uint32Array, { mats, bind, idx, w }: Bones, slopes: Slopes | null): { positions: Float32Array; normals: Float32Array } {
  const toP = jointList(Float32Array, P.length), toN = jointList(Float32Array, N.length)
  share("bendPart", bendPart, { mats, bind, idx, w, P, N, vert, toP, toN, slopes }, vert.length)
  return { positions: toP, normals: toN }
}
