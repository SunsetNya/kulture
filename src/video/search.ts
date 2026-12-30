// Medir lo que se parecen dos bloques y buscar de dónde viene uno en el fotograma anterior.

import { seBits } from "./bits.ts"
import { OUT, type Picture, aim, spot } from "./predict.ts"

const T = new Int32Array(16)

/** La segunda mitad de la Hadamard, por columnas, y la suma de los valores absolutos de las dos mitades. */
function finish(): number {
  let sum = 0
  for (let i = 0; i < 4; i++) {
    const a0 = T[i], a1 = T[i + 4], a2 = T[i + 8], a3 = T[i + 12]
    const t0 = (a0 + a1) | 0, t1 = (a0 - a1) | 0, t2 = (a2 + a3) | 0, t3 = (a2 - a3) | 0
    const b0 = (t0 + t2) | 0, b1 = (t1 + t3) | 0, b2 = (t0 - t2) | 0, b3 = (t1 - t3) | 0
    const s0 = Math.imul((b0 >> 15) & 0x10001, 0xffff), s1 = Math.imul((b1 >> 15) & 0x10001, 0xffff), s2 = Math.imul((b2 >> 15) & 0x10001, 0xffff), s3 = Math.imul((b3 >> 15) & 0x10001, 0xffff)
    sum = (sum + ((b0 + s0) ^ s0) + ((b1 + s1) ^ s1)) | 0
    sum = (sum + ((b2 + s2) ^ s2) + ((b3 + s3) ^ s3)) | 0
  }
  return ((sum & 0xffff) + (sum >>> 16)) >> 1
}
/**
 * SATD de una fila de bloques de 4×4 de dos en dos: la diferencia pasada por una Hadamard, que se parece a lo que va a
 * costar en bits. Cada número lleva dos columnas a la vez, una en los 16 bits altos.
 */
function satd8x4(a: Uint8Array, ao: number, as: number, p: Uint8Array, po: number, ps: number): number {
  for (let i = 0; i < 16; i += 4, ao += as, po += ps) {
    const a0 = (a[ao] - p[po] + ((a[ao + 4] - p[po + 4]) << 16)) | 0, a1 = (a[ao + 1] - p[po + 1] + ((a[ao + 5] - p[po + 5]) << 16)) | 0
    const a2 = (a[ao + 2] - p[po + 2] + ((a[ao + 6] - p[po + 6]) << 16)) | 0, a3 = (a[ao + 3] - p[po + 3] + ((a[ao + 7] - p[po + 7]) << 16)) | 0
    const t0 = (a0 + a1) | 0, t1 = (a0 - a1) | 0, t2 = (a2 + a3) | 0, t3 = (a2 - a3) | 0
    T[i] = t0 + t2
    T[i + 1] = t1 + t3
    T[i + 2] = t0 - t2
    T[i + 3] = t1 - t3
  }
  return finish()
}
/** SATD de un bloque; ancho múltiplo de 8 y alto de 4. */
export function satd(a: Uint8Array, ao: number, as: number, p: Uint8Array, po: number, ps: number, w: number, h: number): number {
  let sum = 0
  for (let y = 0; y < h; y += 4, ao += 4 * as, po += 4 * ps) for (let x = 0; x < w; x += 8) sum += satd8x4(a, ao + x, as, p, po + x, ps)
  return sum
}
/** Lo mismo contra la media de dos imágenes `p` y `q` (un cuarto de píxel), sin escribirla antes en ningún sitio. */
function satdMean8x4(a: Uint8Array, ao: number, as: number, p: Uint8Array, po: number, q: Uint8Array, qo: number, ps: number): number {
  for (let i = 0; i < 16; i += 4, ao += as, po += ps, qo += ps) {
    const a0 = (a[ao] - ((p[po] + q[qo] + 1) >> 1) + ((a[ao + 4] - ((p[po + 4] + q[qo + 4] + 1) >> 1)) << 16)) | 0
    const a1 = (a[ao + 1] - ((p[po + 1] + q[qo + 1] + 1) >> 1) + ((a[ao + 5] - ((p[po + 5] + q[qo + 5] + 1) >> 1)) << 16)) | 0
    const a2 = (a[ao + 2] - ((p[po + 2] + q[qo + 2] + 1) >> 1) + ((a[ao + 6] - ((p[po + 6] + q[qo + 6] + 1) >> 1)) << 16)) | 0
    const a3 = (a[ao + 3] - ((p[po + 3] + q[qo + 3] + 1) >> 1) + ((a[ao + 7] - ((p[po + 7] + q[qo + 7] + 1) >> 1)) << 16)) | 0
    const t0 = (a0 + a1) | 0, t1 = (a0 - a1) | 0, t2 = (a2 + a3) | 0, t3 = (a2 - a3) | 0
    T[i] = t0 + t2
    T[i + 1] = t1 + t3
    T[i + 2] = t0 - t2
    T[i + 3] = t1 - t3
  }
  return finish()
}
/** SATD de un bloque de 4×4. */
export function satd4(a: Uint8Array, ao: number, as: number, p: Uint8Array, po: number, ps: number): number {
  for (let i = 0; i < 16; i += 4, ao += as, po += ps) {
    const a0 = a[ao] - p[po], a1 = a[ao + 1] - p[po + 1], a2 = a[ao + 2] - p[po + 2], a3 = a[ao + 3] - p[po + 3]
    const t0 = a0 + a1, t1 = a0 - a1, t2 = a2 + a3, t3 = a2 - a3
    T[i] = t0 + t2
    T[i + 1] = t1 + t3
    T[i + 2] = t0 - t2
    T[i + 3] = t1 - t3
  }
  let sum = 0
  for (let i = 0; i < 4; i++) {
    const a0 = T[i], a1 = T[i + 4], a2 = T[i + 8], a3 = T[i + 12]
    const t0 = a0 + a1, t1 = a0 - a1, t2 = a2 + a3, t3 = a2 - a3
    sum += Math.abs(t0 + t2) + Math.abs(t1 + t3) + Math.abs(t0 - t2) + Math.abs(t1 - t3)
  }
  return sum >> 1
}

/** Suma de diferencias; deja de contar en cuanto pasa de `most`. */
export function sad(a: Uint8Array, ao: number, b: Uint8Array, bo: number, s: number, w: number, h: number, most: number): number {
  let sum = 0
  for (let y = 0; y < h; y++, ao += s, bo += s) {
    for (let x = 0; x < w; x += 8) {
      const i = ao + x, j = bo + x
      sum += Math.abs(a[i] - b[j]) + Math.abs(a[i + 1] - b[j + 1]) + Math.abs(a[i + 2] - b[j + 2]) + Math.abs(a[i + 3] - b[j + 3])
        + Math.abs(a[i + 4] - b[j + 4]) + Math.abs(a[i + 5] - b[j + 5]) + Math.abs(a[i + 6] - b[j + 6]) + Math.abs(a[i + 7] - b[j + 7])
    }
    if (sum >= most) return sum
  }
  return sum
}

/** Suma de los cuadrados de las diferencias. */
export function ssd(a: Uint8Array, ao: number, as: number, p: Uint8Array | Uint8ClampedArray, po: number, ps: number, w: number, h: number): number {
  let sum = 0
  for (let y = 0; y < h; y++, ao += as, po += ps)
    for (let x = 0; x < w; x++) {
      const d = a[ao + x] - p[po + x]
      sum += d * d
    }
  return sum
}

const HEX = [-2, 0, -1, 2, 1, 2, 2, 0, 1, -2, -1, -2], SQUARE = [-1, 0, 1, 0, 0, -1, 0, 1, -1, -1, 1, -1, -1, 1, 1, 1]

/** SATD de un bloque contra un trozo movido; deja de contar en cuanto pasa de `most`. */
function against(a: Uint8Array, o: number, s: number, ref: Picture, x: number, y: number, mx: number, my: number, w: number, h: number, most: number): number {
  aim(ref, x, y, mx, my)
  const p = spot.a, q = spot.b
  let i = spot.i, j = spot.j, sum = 0
  for (let r = 0; r < h; r += 4, o += 4 * s, i += 4 * s, j += 4 * s) {
    if (q) for (let c = 0; c < w; c += 8) sum += satdMean8x4(a, o + c, s, p, i + c, q, j + c, s)
    else for (let c = 0; c < w; c += 8) sum += satd8x4(a, o + c, s, p, i + c, s)
    if (sum >= most) return sum
  }
  return sum
}

/** Lo que ha encontrado la última búsqueda: de dónde viene, en cuartos de píxel, y lo que cuesta. */
export const found = { mx: 0, my: 0, cost: 0 }

export type Hunt = {
  src: Picture
  ref: Picture
  /** Lo que vale un bit al lado de la SATD. */
  lambda: number
  /** Cuánto se puede mover hacia abajo o hacia arriba, en píxeles (depende del nivel). */
  tall: number
  /** Movimientos probables, en cuartos de píxel: x, y, x, y… */
  guess: Int32Array
  guesses: number
  /** Pasos de la búsqueda gruesa. */
  range: number
}

/** Busca de dónde viene el bloque de w×h que está en (x, y). (px, py): el movimiento que se espera, del que solo viaja la diferencia. */
export function hunt(k: Hunt, x: number, y: number, w: number, h: number, px: number, py: number): void {
  const { src, ref, lambda, guess } = k, { ys: s, yo, mw, mh } = src.at, a = src.y, b = ref.y, o = yo + y * s + x
  const x0 = Math.max(-OUT - x, -2047), x1 = Math.min(mw * 16 + OUT - w - x, 2047), y0 = Math.max(-OUT - y, -k.tall), y1 = Math.min(mh * 16 + OUT - h - y, k.tall)
  const mvCost = (mx: number, my: number): number => lambda * (seBits(mx - px) + seBits(my - py))
  // En píxeles enteros, desde lo más probable
  let bx = 0, by = 0, best = Infinity
  const point = (mx: number, my: number): void => {
    if (mx < x0 || mx > x1 || my < y0 || my > y1) return
    const c = mvCost(mx * 4, my * 4)
    if (c >= best) return
    const t = c + sad(a, o, b, o + my * s + mx, s, w, h, best - c)
    if (t < best) (best = t), (bx = mx), (by = my)
  }
  point(0, 0)
  point((px + 2) >> 2, (py + 2) >> 2)
  for (let i = 0; i < k.guesses; i++) {
    const gx = (guess[2 * i] + 2) >> 2, gy = (guess[2 * i + 1] + 2) >> 2
    if (gx !== bx || gy !== by) point(gx, gy)
  }
  for (let n = 0; n < k.range; n++) {
    const cx = bx, cy = by
    for (let i = 0; i < 12; i += 2) point(cx + HEX[i], cy + HEX[i + 1])
    if (cx === bx && cy === by) break
  }
  const cx = bx, cy = by
  for (let i = 0; i < 16; i += 2) point(cx + SQUARE[i], cy + SQUARE[i + 1])
  // Y afinando a medios y a cuartos, ya con la medida buena
  let qx = bx * 4, qy = by * 4
  ref.halves(x + bx - 1, y + by - 1, x + bx + w + 1, y + by + h + 1)
  best = against(a, o, s, ref, x, y, qx, qy, w, h, Infinity) + mvCost(qx, qy)
  for (let step = 2; step >= 1; step--) {
    for (let n = 0; n < 2; n++) {
      const cx = qx, cy = qy
      for (let i = 0; i < 8; i += 2) {
        const mx = cx + SQUARE[i] * step, my = cy + SQUARE[i + 1] * step
        if (mx < x0 * 4 || mx > x1 * 4 || my < y0 * 4 || my > y1 * 4 || Math.abs(mx - bx * 4) > 4 || Math.abs(my - by * 4) > 4) continue
        const c = mvCost(mx, my)
        if (c >= best) continue
        const t = c + against(a, o, s, ref, x, y, mx, my, w, h, best - c)
        if (t < best) (best = t), (qx = mx), (qy = my)
      }
      if (cx === qx && cy === qy) break
    }
  }
  found.mx = qx
  found.my = qy
  found.cost = best
}
