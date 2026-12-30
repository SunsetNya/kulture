// La nieve en polvo (o el polvo, o la arena) que el viento arrastra a ras de suelo: hebras muy tenues que corren con él, se deshacen y vuelven a
// salir, y que al llegar a un canto siguen por el aire. No se traza: se suma al revelar, mirando por cada píxel la capa pegada al suelo, así que no
// tiene ruido ni pasa por ningún filtro (el que junta varios fotogramas de un vídeo la borraría: ninguna hebra dura en su sitio más de uno o dos).
// La misma cuenta está en src/gpu/wgsl/drift.wgsl, para los fotogramas de un vídeo; las fotos se revelan aquí, vengan del trazador que vengan. Por dónde corre lo prepara driftbed.ts.

import { unbent } from "../core/eye.ts"
import { noise3 } from "../tex/noise.ts"
import type { PackedCamera } from "./types.ts"

/**
 * Posiciones: esquina de la rejilla (2), casillas por metro, cuántas (2), hacia dónde sopla (2), metros que lleva andados, segundo, alto de la capa,
 * extinción por metro, largo de una hebra, listón de las rachas, semilla, hasta dónde se mira, a qué altura no queda nada, luz a la sombra (3), luz del
 * sol (3) y hacia dónde está (3). Detrás, por casilla: altura por la que va la capa, cuánta queda y altura a la que empieza a darle el sol.
 */
export const DRIFT = 26, CELL = 3
/** Pasos por rayo. */
const STEPS = 64

const smooth = (a: number, b: number, x: number): number => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t) }
const SPOT = new Float64Array(3)
/** La rejilla en un punto, entre las cuatro casillas de alrededor. */
function groundAt(A: Float32Array, x: number, y: number): void {
  const nx = A[3], ny = A[4], u = Math.min(nx - 1.001, Math.max(0, (x - A[0]) * A[2])), v = Math.min(ny - 1.001, Math.max(0, (y - A[1]) * A[2])), i = Math.floor(u), j = Math.floor(v), a = u - i, b = v - j, o = DRIFT + (j * nx + i) * CELL, q = o + nx * CELL
  for (let c = 0; c < 3; c++) SPOT[c] = (A[o + c] * (1 - a) + A[o + CELL + c] * a) * (1 - b) + (A[q + c] * (1 - a) + A[q + CELL + c] * a) * b
}
/** Cuánta hay en un punto a `u` metros por encima de la altura de la capa, de 0 a 1: rachas que corren con el viento y, en ellas, hebras a lo largo de él. */
function strands(A: Float32Array, x: number, y: number, u: number): number {
  const L = A[11], t = A[8], seed = A[13], a = x * A[5] + y * A[6] - A[7], b0 = y * A[5] - x * A[6]
  const gust = smooth(A[12], A[12] + 0.35, noise3(a / (8 * L), b0 / (3.2 * L), t * 0.45, seed))
  if (gust <= 0) return 0
  const b = b0 + 0.4 * L * noise3(a / (2 * L), b0 / (1.8 * L), t * 0.8, seed + 7)
  const n = 0.64 * noise3(a / L, b / (0.24 * L), u / (0.6 * L) + t * 3.8, seed + 13) + 0.36 * noise3((a - 0.12 * A[7]) / (0.45 * L), b / (0.12 * L), u / (0.3 * L) + t * 6.5, seed + 29)
  return gust * smooth(0, 0.42, n)
}
/** Por un rayo hasta `t` metros: cuánto tapa la que se cruza (out[0]) y qué parte de lo que tapa está al sol (out[1], ya multiplicada). */
export function driftAlong(A: Float32Array, ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, t: number, out: Float64Array): void {
  out[0] = out[1] = 0
  const h = A[9], end = Math.min(t, A[14]), x1 = A[0] + (A[3] - 1) / A[2], y1 = A[1] + (A[4] - 1) / A[2], fall = Math.abs(dz) + 1.2
  let s = 0.15, left = 1, lit = 0
  // Por encima de todo el suelo no hay nada que mirar
  if (oz + dz * s > A[15]) s = dz < 0 ? (A[15] - oz) / dz : end
  for (let k = 0; k < STEPS && s < end; k++) {
    const x = ox + dx * s, y = oy + dy * s, z = oz + dz * s, inside = x >= A[0] && y >= A[1] && x <= x1 && y <= y1
    groundAt(A, x, y)
    const u = z - SPOT[0], gap = Math.abs(u) - 3 * h
    // Un paso que no se salte un canto, aunque el suelo de debajo esté lejos
    if (gap > 0) { s += Math.max(Math.min(gap / fall, 0.35 + 0.12 * s), 0.5 * h); continue }
    const step = Math.min(end - s, h * (0.45 + 0.05 * s))
    if (inside && SPOT[1] > 0.01) {
      const m = s + step / 2, d = strands(A, ox + dx * m, oy + dy * m, u + (dz * step) / 2) * Math.exp(-Math.abs(u) / h) * SPOT[1] * (1 - smooth(0.6 * A[14], A[14], s))
      if (d > 0) {
        const c = left * -Math.expm1(-A[10] * d * step)
        left -= c
        // Un sol bajo cruza mucha nieve antes de llegar a lo de más abajo
        lit += c * smooth(SPOT[2] - 0.2 * h, SPOT[2] + 1.6 * h, z)
      }
    }
    s += step
  }
  out[0] = 1 - left
  out[1] = lit
}
/** Cuánta de la luz del sol manda hacia quien mira: más a contraluz. 1 = repartida por igual. */
export const toSun = (A: Float32Array, dx: number, dy: number, dz: number): number => 0.6 + (0.4 * 0.64) / Math.pow(1.36 - 1.2 * (dx * A[22] + dy * A[23] + dz * A[24]), 1.5)

export type Swept = { w: number; h: number; light: Float32Array; alpha: Float32Array; depth: Float32Array; camera: PackedCamera; drift: Float32Array }
/** La suma sobre la luz de cada píxel, por filas (side/kernels.ts). */
export function driftRows({ w, h, light, alpha, depth, camera: cam, drift: A }: Swept, from: number, to: number): void {
  const got = new Float64Array(2)
  for (let y = from; y < to; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x, u = (((x + 0.5) / w) * 2 - 1 + (cam.crop?.x ?? 0)) * cam.tanX, v = (1 - ((y + 0.5) / h) * 2 + (cam.crop?.y ?? 0)) * cam.tanY, k = cam.ortho ? 1 : unbent(cam.bend, u * u + v * v), r = cam.right, q = cam.up, f = cam.forward
    let [ox, oy, oz] = cam.eye, [dx, dy, dz] = f
    if (cam.ortho) (ox += r[0] * u + q[0] * v), (oy += r[1] * u + q[1] * v), (oz += r[2] * u + q[2] * v)
    else {
      ;(dx += (r[0] * u + q[0] * v) * k), (dy += (r[1] * u + q[1] * v) * k), (dz += (r[2] * u + q[2] * v) * k)
      const l = Math.sqrt(dx * dx + dy * dy + dz * dz)
      ;(dx /= l), (dy /= l), (dz /= l)
    }
    driftAlong(A, ox, oy, oz, dx, dy, dz, alpha[i] > 0 ? depth[i] / alpha[i] : 1e6, got)
    if (!(got[0] > 0)) continue
    const p = got[1] * toSun(A, dx, dy, dz)
    for (let c = 0; c < 3; c++) light[i * 3 + c] = light[i * 3 + c] * (1 - got[0]) + A[16 + c] * got[0] + A[19 + c] * p
  }
}
