// Doblar sin perder carne. Mezclar las matrices de dos huesos por peso acorta el camino: un codo a 90° se hunde y una muñeca girada se estrangula. Lo que hay
// que mezclar es el giro, y alrededor del centro de lo que gira junto (Le y Hodgins, 2016). Aquí se hace sin que nadie más se entere: entre los huesos que
// comparten un punto se ponen pasos intermedios, cada uno con su parte del giro y su centro, y cada punto pasa a ir con los dos (o tres, o cuatro) pasos que tiene
// alrededor en vez de con los huesos. Sigue siendo una suma de matrices por pesos, con cuatro como mucho: la hacen igual el motor, la tarjeta y el visor.
//
// Los pasos son una rejilla en los pesos: con dos huesos, octavos de uno a otro; con tres, un triángulo partido en triángulos. En el borde del triángulo quedan
// los octavos de los otros dos: al entrar un tercer hueso no hay ningún salto.

import type { PolyMesh } from "../mesh/mesh.ts"

/** En cuántas partes se reparte el giro de un hueso a otro. */
export const STEPS = 8
/** Unos pasos: de qué cuatro huesos es cada uno (los que no, con 0 partes), cuántas partes de cada uno, y su centro en reposo, en los ejes del esqueleto. */
export type Midways = { readonly bone: Uint16Array; readonly part: Uint8Array; readonly at: Float32Array }
/** Los pesos de una malla sobre huesos y pasos. Un paso es el hueso número `bones` + el suyo. */
export type Shared = { readonly bones: number; readonly idx: Uint16Array; readonly w: Float32Array; readonly mid: Midways }

type Weights = { readonly idx: Uint16Array; readonly w: Float32Array }
const CODE = (STEPS + 1) ** 3

/**
 * Reparte los pesos de una malla entre huesos y pasos. `bind`: de la malla al esqueleto. `from`: los pasos de la piel que lleva debajo: una prenda tiene que
 * girar alrededor de los mismos centros, o la atraviesa. null si cada punto va con un solo hueso.
 */
export function sharedOut(m: PolyMesh, { idx, w }: Weights, bones: number, bind: ArrayLike<number>, from?: Midways): Shared | null {
  const nv = m.nv, I = new Uint16Array(nv * 4), V = new Float32Array(nv * 4), N = bones + 1
  // Cada grupo de huesos, con sus pasos ya numerados
  const groups = new Map<number, Int32Array>(), bone: number[] = [], part: number[] = []
  const stepOf = (b: number[], n: number[]): number => {
    // Los que no ponen ninguna parte no cuentan: un paso del borde es el mismo desde los dos lados
    let key = 0, code = 0, k = 0
    const B = [0, 0, 0, 0], P = [0, 0, 0, 0]
    for (let i = 0; i < b.length; i++) if (n[i]) (B[k] = b[i]), (P[k++] = n[i])
    if (k === 1) return B[0]
    for (let i = k - 1; i >= 0; i--) key = key * N + B[i] + 1
    for (let i = 1; i < 4; i++) code = code * (STEPS + 1) + P[i]
    let g = groups.get(key)
    if (!g) groups.set(key, (g = new Int32Array(CODE).fill(-1)))
    if (g[code] < 0) { g[code] = part.length / 4; bone.push(...B); part.push(...P) }
    return bones + g[code]
  }
  const b: number[] = [], x: number[] = [], y = [0, 0, 0, 0], low = [0, 0, 0, 0], frac = [0, 0, 0, 0], order = [0, 0, 0]
  let shared = false, last = -1
  for (let v = 0; v < nv; v++) {
    const o = v * 4
    if (last >= 0 && [0, 1, 2, 3].every((j) => idx[o + j] === idx[last + j] && w[o + j] === w[last + j])) { for (let j = 0; j < 4; j++) (I[o + j] = I[last + j]), (V[o + j] = V[last + j]); continue }
    last = o
    b.length = x.length = 0
    let sum = 0
    // De menor a mayor número: así dos puntos vecinos parten igual su triángulo
    for (let j = 0; j < 4; j++) {
      const t = w[o + j], q = idx[o + j]
      if (!(t > 0)) continue
      sum += t
      const had = b.indexOf(q)
      if (had >= 0) { x[had] += t; continue }
      let k = b.length
      while (k > 0 && b[k - 1] > q) k--
      b.splice(k, 0, q)
      x.splice(k, 0, t)
    }
    const n = b.length
    if (n < 2) { if (n) (I[o] = b[0]), (V[o] = sum); continue }
    shared = true
    // Lo que queda de cada uno en adelante, en partes: un cubo partido en pirámides, y la de este punto es la del orden de sus restos (Freudenthal)
    let rest = STEPS
    for (let i = 0; i < n; i++) {
      y[i] = rest
      rest -= (x[i] / sum) * STEPS
      if (rest < 1e-6) rest = 0
    }
    for (let i = 1; i < n; i++) { const near = Math.round(y[i]), f = Math.abs(y[i] - near) < 1e-6 ? near : Math.floor(y[i]); low[i] = f; frac[i] = y[i] - f; order[i - 1] = i }
    const few = order.slice(0, n - 1).sort((p, q) => frac[q] - frac[p] || p - q)
    let left = 1
    for (let k = 0; k < n; k++) {
      const next = k < n - 1 ? frac[few[k]] : 0, share = left - next
      if (share > 1e-6) {
        const parts = b.map((_, i) => (i ? low[i] : STEPS) - (i < n - 1 ? low[i + 1] : 0))
        I[o + k] = stepOf(b, parts)
        V[o + k] = share * sum
      }
      left = next
      if (k < n - 1) low[few[k]]++
    }
  }
  if (!shared) return null
  // El centro de cada paso: el de la superficie que va con él
  const count = part.length / 4, at = new Float64Array(count * 3), much = new Float64Array(count), area = new Float64Array(nv)
  // Lo que mide cada cara, en los ejes del esqueleto: una malla a escala da los mismos centros que ya horneada
  const A: number[] = [0, 0, 0], B: number[] = [0, 0, 0], dir = (a: number, b: number, out: number[]): void => { const x = m.P[b * 3] - m.P[a * 3], y = m.P[b * 3 + 1] - m.P[a * 3 + 1], z = m.P[b * 3 + 2] - m.P[a * 3 + 2]; for (let c = 0; c < 3; c++) out[c] = bind[c] * x + bind[4 + c] * y + bind[8 + c] * z }
  for (let f = 0; f < m.nf; f++) {
    const o = m.FO[f], n = m.FO[f + 1] - o
    let X = 0, Y = 0, Z = 0
    for (let i = 1; i + 1 < n; i++) { dir(m.FV[o], m.FV[o + i], A); dir(m.FV[o], m.FV[o + i + 1], B); X += A[1] * B[2] - A[2] * B[1]; Y += A[2] * B[0] - A[0] * B[2]; Z += A[0] * B[1] - A[1] * B[0] }
    const part = Math.sqrt(X * X + Y * Y + Z * Z) / 2 / n
    for (let i = o; i < o + n; i++) area[m.FV[i]] += part
  }
  for (let v = 0; v < nv; v++) {
    const p = m.P, s = v * 3, X = bind[0] * p[s] + bind[4] * p[s + 1] + bind[8] * p[s + 2] + bind[12], Y = bind[1] * p[s] + bind[5] * p[s + 1] + bind[9] * p[s + 2] + bind[13], Z = bind[2] * p[s] + bind[6] * p[s + 1] + bind[10] * p[s + 2] + bind[14]
    for (let j = v * 4; j < v * 4 + 4; j++) {
      const n = I[j] - bones, t = V[j] * (area[v] || 1e-12)
      if (n < 0 || !(t > 0)) continue
      at[n * 3] += t * X; at[n * 3 + 1] += t * Y; at[n * 3 + 2] += t * Z
      much[n] += t
    }
  }
  for (let n = 0; n < count; n++) for (let k = 0; k < 3; k++) at[n * 3 + k] /= much[n] || 1
  if (from) {
    const known = new Map<string, number>(), name = (q: Midways, n: number): string => `${q.bone.subarray(n * 4, n * 4 + 4)}:${q.part.subarray(n * 4, n * 4 + 4)}`, mine = { bone: Uint16Array.from(bone), part: Uint8Array.from(part), at: new Float32Array(0) }
    for (let n = 0; n < from.part.length / 4; n++) known.set(name(from, n), n)
    for (let n = 0; n < count; n++) { const k = known.get(name(mine, n)); if (k !== undefined) for (let c = 0; c < 3; c++) at[n * 3 + c] = from.at[k * 3 + c] }
  }
  return { bones, idx: I, w: V, mid: { bone: Uint16Array.from(bone), part: Uint8Array.from(part), at: Float32Array.from(at) } }
}

/** Las matrices de una postura con las de sus pasos detrás: cada uno gira su parte alrededor de su centro, que va a donde lo llevan sus huesos. */
export function withMidways(mats: Float32Array, bones: number, { bone, part, at }: Midways): Float32Array {
  const n = part.length / 4, out = new Float32Array((bones + n) * 16), Q = new Float64Array(bones * 5)
  out.set(mats.subarray(0, bones * 16))
  // De cada hueso, su giro y su escala
  for (let b = 0; b < bones; b++) {
    const o = b * 16, s = Math.hypot(mats[o], mats[o + 1], mats[o + 2]) || 1, a = mats[o] / s, c = mats[o + 5] / s, e = mats[o + 10] / s, t = a + c + e, q = b * 5
    let x: number, y: number, z: number, w: number
    if (t > 0) { const r = Math.sqrt(1 + t) * 2; w = r / 4; x = (mats[o + 6] - mats[o + 9]) / s / r; y = (mats[o + 8] - mats[o + 2]) / s / r; z = (mats[o + 1] - mats[o + 4]) / s / r }
    else if (a > c && a > e) { const r = Math.sqrt(1 + a - c - e) * 2; x = r / 4; w = (mats[o + 6] - mats[o + 9]) / s / r; y = (mats[o + 1] + mats[o + 4]) / s / r; z = (mats[o + 8] + mats[o + 2]) / s / r }
    else if (c > e) { const r = Math.sqrt(1 + c - a - e) * 2; y = r / 4; w = (mats[o + 8] - mats[o + 2]) / s / r; x = (mats[o + 1] + mats[o + 4]) / s / r; z = (mats[o + 6] + mats[o + 9]) / s / r }
    else { const r = Math.sqrt(1 + e - a - c) * 2; z = r / 4; w = (mats[o + 1] - mats[o + 4]) / s / r; x = (mats[o + 8] + mats[o + 2]) / s / r; y = (mats[o + 6] + mats[o + 9]) / s / r }
    Q[q] = x; Q[q + 1] = y; Q[q + 2] = z; Q[q + 3] = w; Q[q + 4] = s
  }
  for (let k = 0; k < n; k++) {
    let top = 0
    for (let j = 1; j < 4; j++) if (part[k * 4 + j] > part[k * 4 + top]) top = j
    const r = bone[k * 4 + top] * 5, p0 = at[k * 3], p1 = at[k * 3 + 1], p2 = at[k * 3 + 2]
    let x = 0, y = 0, z = 0, w = 0, s = 0, c0 = 0, c1 = 0, c2 = 0
    for (let j = 0; j < 4; j++) {
      const t = part[k * 4 + j] / STEPS
      if (!t) continue
      const b = bone[k * 4 + j], q = b * 5, o = b * 16, u = Q[q] * Q[r] + Q[q + 1] * Q[r + 1] + Q[q + 2] * Q[r + 2] + Q[q + 3] * Q[r + 3] < 0 ? -t : t
      x += u * Q[q]; y += u * Q[q + 1]; z += u * Q[q + 2]; w += u * Q[q + 3]; s += t * Q[q + 4]
      c0 += t * (mats[o] * p0 + mats[o + 4] * p1 + mats[o + 8] * p2 + mats[o + 12])
      c1 += t * (mats[o + 1] * p0 + mats[o + 5] * p1 + mats[o + 9] * p2 + mats[o + 13])
      c2 += t * (mats[o + 2] * p0 + mats[o + 6] * p1 + mats[o + 10] * p2 + mats[o + 14])
    }
    const l = Math.sqrt(x * x + y * y + z * z + w * w) || 1
    x /= l; y /= l; z /= l; w /= l
    const o = (bones + k) * 16, m0 = s * (1 - 2 * (y * y + z * z)), m1 = 2 * s * (x * y + z * w), m2 = 2 * s * (x * z - y * w), m4 = 2 * s * (x * y - z * w), m5 = s * (1 - 2 * (x * x + z * z)), m6 = 2 * s * (y * z + x * w), m8 = 2 * s * (x * z + y * w), m9 = 2 * s * (y * z - x * w), m10 = s * (1 - 2 * (x * x + y * y))
    out[o] = m0; out[o + 1] = m1; out[o + 2] = m2
    out[o + 4] = m4; out[o + 5] = m5; out[o + 6] = m6
    out[o + 8] = m8; out[o + 9] = m9; out[o + 10] = m10
    out[o + 12] = c0 - m0 * p0 - m4 * p1 - m8 * p2; out[o + 13] = c1 - m1 * p0 - m5 * p1 - m9 * p2; out[o + 14] = c2 - m2 * p0 - m6 * p1 - m10 * p2
    out[o + 15] = 1
  }
  return out
}
