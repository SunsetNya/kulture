// Cuánto recorre en la foto lo que se mueve con el obturador abierto. Las unidades de trazado lo tienen puesto en unos pocos instantes (rays.ts), los
// mismos para todos los píxeles: si entre uno y otro avanza mucho, en vez de una estela se ven varias copias. Con esto se sabe cuándo hay que dar a los
// píxeles vecinos instantes distintos.

import type { PackedCamera } from "../render/types.ts"

/** Puntos de una malla que se miran. */
const POINTS = 48

/** Unos cuantos puntos de una lista de sitios, y qué matriz mueve a cada uno. */
export type Sample = { P: Float32Array; row: Uint32Array }
export function sampleOf(P: ArrayLike<number>, row: (v: number) => number = () => 0): Sample {
  const n = P.length / 3, m = Math.min(n, POINTS), out = { P: new Float32Array(m * 3), row: new Uint32Array(m) }
  for (let i = 0; i < m; i++) {
    const v = Math.floor(((i + 0.5) * n) / m)
    for (let k = 0; k < 3; k++) out.P[i * 3 + k] = P[v * 3 + k]
    out.row[i] = row(v)
  }
  return out
}

/** Los píxeles que recorre el que más. `rows`: las matrices de cada momento, por filas (12 números); entre un momento y el siguiente hay `each` matrices. */
export function reachOf(c: PackedCamera, width: number, { P, row }: Sample, rows: ArrayLike<number>, each: number, times: number): number {
  const half = width / 2, tall = (1.2 * c.tanY) / c.tanX, { eye, right: R, up: U, forward: F } = c
  let most = 0
  for (let i = 0; i < row.length; i++) {
    let path = 0, seen = false, x0 = NaN, y0 = NaN
    for (let k = 0; k < times; k++) {
      const m = (k * each + row[i]) * 12, d = [0, 1, 2].map((r) => rows[m + r * 4] * P[i * 3] + rows[m + r * 4 + 1] * P[i * 3 + 1] + rows[m + r * 4 + 2] * P[i * 3 + 2] + rows[m + r * 4 + 3] - eye[r])
      const z = c.ortho ? 1 : d[0] * F[0] + d[1] * F[1] + d[2] * F[2]
      if (z < 1e-3) {
        x0 = NaN
        continue
      }
      // Las dos en medias anchuras de la foto
      const x = (d[0] * R[0] + d[1] * R[1] + d[2] * R[2]) / (z * c.tanX), y = (d[0] * U[0] + d[1] * U[1] + d[2] * U[2]) / (z * c.tanX)
      if (Math.abs(x) < 1.2 && Math.abs(y) < tall) seen = true
      if (x0 === x0) path += Math.hypot(x - x0, y - y0)
      x0 = x
      y0 = y
    }
    if (seen && path > most) most = path
  }
  return most * half
}

/** Píxeles que puede avanzar algo de un instante al siguiente sin que se note que va a saltos. */
const STRIDE = 3
/** Cuántos instantes distintos se reparten entre los píxeles vecinos para una misma muestra: uno si nada corre tanto; en un latigazo, los que quepan. */
export function fanOf(reach: number, samples: number, most: number): number {
  let fan = 1
  while (fan * 2 <= most && reach > samples * fan * STRIDE) fan *= 2
  return fan
}
