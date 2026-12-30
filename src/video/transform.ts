// La transformada entera de 4×4, la cuantización y cómo viajan los coeficientes (CAVLC).

import { type BitReader, type Bits } from "./bits.ts"
import { MF, RUN_BITS, RUN_LEN, SCALE, SCALE_DC, TOKEN_BITS, TOKEN_LEN, ZEROS_BITS, ZEROS_DC_BITS, ZEROS_DC_LEN, ZEROS_LEN, ZIGZAG } from "./tables.ts"

/** Resta la predicción `p` a la imagen `a` y transforma el bloque: 16 coeficientes por filas en `w` desde `o`. */
export function forward(a: Uint8Array, ao: number, as: number, p: Uint8Array, po: number, ps: number, w: Int32Array, o: number): void {
  for (let i = o; i < o + 16; i += 4, ao += as, po += ps) {
    const d0 = a[ao] - p[po], d1 = a[ao + 1] - p[po + 1], d2 = a[ao + 2] - p[po + 2], d3 = a[ao + 3] - p[po + 3]
    const s0 = d0 + d3, s1 = d1 + d2, t0 = d0 - d3, t1 = d1 - d2
    w[i] = s0 + s1
    w[i + 1] = 2 * t0 + t1
    w[i + 2] = s0 - s1
    w[i + 3] = t0 - 2 * t1
  }
  for (let i = o; i < o + 4; i++) {
    const d0 = w[i], d1 = w[i + 4], d2 = w[i + 8], d3 = w[i + 12]
    const s0 = d0 + d3, s1 = d1 + d2, t0 = d0 - d3, t1 = d1 - d2
    w[i] = s0 + s1
    w[i + 4] = 2 * t0 + t1
    w[i + 8] = s0 - s1
    w[i + 12] = t0 - 2 * t1
  }
}

/** Deshace la transformada (primero filas y luego columnas, como manda el estándar) y suma la predicción. */
export function inverse(w: Int32Array, o: number, p: Uint8Array, po: number, ps: number, d: Uint8ClampedArray, to: number, ds: number): void {
  for (let i = o; i < o + 16; i += 4) {
    const a = w[i], b = w[i + 1], c = w[i + 2], e = w[i + 3]
    const s = a + c, t = a - c, u = (b >> 1) - e, v = b + (e >> 1)
    w[i] = s + v
    w[i + 1] = t + u
    w[i + 2] = t - u
    w[i + 3] = s - v
  }
  for (let i = 0; i < 4; i++) {
    const a = w[o + i], b = w[o + i + 4], c = w[o + i + 8], e = w[o + i + 12]
    const s = a + c + 32, t = a - c + 32, u = (b >> 1) - e, v = b + (e >> 1)
    d[to + i] = p[po + i] + ((s + v) >> 6)
    d[to + i + ds] = p[po + i + ps] + ((t + u) >> 6)
    d[to + i + 2 * ds] = p[po + i + 2 * ps] + ((t - u) >> 6)
    d[to + i + 3 * ds] = p[po + i + 3 * ps] + ((s - v) >> 6)
  }
}
/** Lo mismo cuando solo hay media: todo el bloque sube o baja igual. */
export function inverseDC(dc: number, p: Uint8Array, po: number, ps: number, d: Uint8ClampedArray, to: number, ds: number): void {
  const v = (dc + 32) >> 6
  for (let y = 0; y < 4; y++, po += ps, to += ds) {
    d[to] = p[po] + v
    d[to + 1] = p[po + 1] + v
    d[to + 2] = p[po + 2] + v
    d[to + 3] = p[po + 3] + v
  }
}

/** Transformada de Hadamard de 4×4 (las medias de un 16×16), en el sitio. Sin redondeo: vale para la ida y para la vuelta. */
export function hadamard(w: Int32Array, o: number): void {
  for (let i = o; i < o + 16; i += 4) {
    const a = w[i], b = w[i + 1], c = w[i + 2], d = w[i + 3], s = a + b, t = a - b, u = c + d, v = c - d
    w[i] = s + u
    w[i + 1] = s - u
    w[i + 2] = t - v
    w[i + 3] = t + v
  }
  for (let i = o; i < o + 4; i++) {
    const a = w[i], b = w[i + 4], c = w[i + 8], d = w[i + 12], s = a + b, t = a - b, u = c + d, v = c - d
    w[i] = s + u
    w[i + 4] = s - u
    w[i + 8] = t - v
    w[i + 12] = t + v
  }
}

/** El nivel más grande que cabe en los códigos del perfil básico. */
const MOST = 2063

/**
 * Cuantiza un bloque desde el coeficiente `first`: deja los niveles en zigzag en `c` desde `co` y los coeficientes
 * devueltos a su escala en `w`. `round`: qué parte de un paso se redondea hacia arriba (sobre 64). Devuelve cuántos quedan.
 */
export function quantize(w: Int32Array, o: number, c: Int32Array, co: number, first: number, qp: number, round: number): number {
  const q = qp * 16, shift = 15 + ((qp / 6) | 0), f = round << (shift - 6)
  let n = 0
  for (let k = first; k < 16; k++) {
    const r = ZIGZAG[k], v = w[o + r], a = v < 0 ? -v : v
    let l = (a * MF[q + r] + f) >> shift
    if (l === 0) {
      c[co + k] = w[o + r] = 0
      continue
    }
    if (l > MOST) l = MOST
    if (v < 0) l = -l
    c[co + k] = l
    w[o + r] = l * SCALE[q + r]
    n++
  }
  return n
}
/** Devuelve a su escala, por filas en `w`, los niveles en zigzag de `c`. */
export function rescale(c: Int32Array, co: number, w: Int32Array, o: number, first: number, qp: number): void {
  const q = qp * 16
  for (let k = first; k < 16; k++) {
    const r = ZIGZAG[k]
    w[o + r] = c[co + k] * SCALE[q + r]
  }
}

/** Cuantiza las 16 medias de un 16×16 (ya transformadas, por filas) a niveles en zigzag. */
export function quantizeDC(w: Int32Array, c: Int32Array, qp: number, round: number): number {
  const m = MF[qp * 16], shift = 16 + ((qp / 6) | 0), f = round << (shift - 6)
  let n = 0
  for (let k = 0; k < 16; k++) {
    const v = (w[ZIGZAG[k]] + 1) >> 1, a = v < 0 ? -v : v
    const l = Math.min(MOST, (a * m + f) >> shift)
    c[k] = v < 0 ? -l : l
    if (l) n++
  }
  return n
}
/** Las medias de un 16×16, por filas, a partir de sus niveles. */
export function rescaleDC(c: Int32Array, w: Int32Array, qp: number): void {
  for (let k = 0; k < 16; k++) w[ZIGZAG[k]] = c[k]
  hadamard(w, 0)
  const s = 16 * SCALE_DC[qp], q = (qp / 6) | 0
  for (let i = 0; i < 16; i++) w[i] = q >= 6 ? (w[i] * s) << (q - 6) : (w[i] * s + (1 << (5 - q))) >> (6 - q)
}
/** Las cuatro medias de un color de 8×8, a partir de sus niveles, en `d` desde `o`. `qp`: el del color. */
export function rescaleChromaDC(c: Int32Array, co: number, d: Int32Array, o: number, qp: number): void {
  const a = c[co], b = c[co + 1], e = c[co + 2], f = c[co + 3], s = 16 * SCALE_DC[qp], q = (qp / 6) | 0
  d[o] = ((a + b + e + f) * s << q) >> 5
  d[o + 1] = ((a - b + e - f) * s << q) >> 5
  d[o + 2] = ((a + b - e - f) * s << q) >> 5
  d[o + 3] = ((a - b - e + f) * s << q) >> 5
}

const LEV = new Int32Array(16), RUN = new Int32Array(17)

/**
 * Escribe los niveles de un bloque: `max` en zigzag desde `o`. `table`: la de coeff_token (4 = las medias del color).
 * Devuelve cuántos no son cero.
 */
export function writeLevels(b: Bits, c: Int32Array, o: number, max: number, table: number): number {
  let last = o + max - 1
  while (last >= o && c[last] === 0) last--
  if (last < o) {
    b.put(TOKEN_BITS[table * 68], TOKEN_LEN[table * 68])
    return 0
  }
  let n = 0
  for (let i = last; i >= o; i--) {
    if (c[i] !== 0) {
      LEV[n] = c[i]
      RUN[n++] = 0
    } else RUN[n - 1]++
  }
  let t = 0
  while (t < 3 && t < n && (LEV[t] === 1 || LEV[t] === -1)) t++
  const k = table * 68 + n * 4 + t
  b.put(TOKEN_BITS[k], TOKEN_LEN[k])
  for (let i = 0; i < t; i++) b.put(LEV[i] < 0 ? 1 : 0, 1)
  let size = n > 10 && t < 3 ? 1 : 0
  for (let i = t; i < n; i++) {
    const v = LEV[i], a = v < 0 ? -v : v
    let code = v > 0 ? 2 * v - 2 : -2 * v - 1
    if (i === t && t < 3) code -= 2
    if (size === 0) {
      if (code < 14) b.put(1, code + 1)
      else if (code < 30) {
        b.put(1, 15)
        b.put(code - 14, 4)
      } else {
        b.put(1, 16)
        b.put(code - 30, 12)
      }
      size = 1
    } else if (code < 15 << size) {
      b.put(1, (code >> size) + 1)
      b.put(code & ((1 << size) - 1), size)
    } else {
      b.put(1, 16)
      b.put(code - (15 << size), 12)
    }
    if (size < 6 && a > 3 << (size - 1)) size++
  }
  let zeros = last + 1 - o - n
  if (n < max) {
    if (table === 4) b.put(ZEROS_DC_BITS[n * 4 - 4 + zeros], ZEROS_DC_LEN[n * 4 - 4 + zeros])
    else b.put(ZEROS_BITS[n * 16 - 16 + zeros], ZEROS_LEN[n * 16 - 16 + zeros])
  }
  for (let i = 0; i < n - 1 && zeros > 0; i++) {
    const r = (zeros > 7 ? 6 : zeros - 1) * 16 + RUN[i]
    b.put(RUN_BITS[r], RUN_LEN[r])
    zeros -= RUN[i]
  }
  return n
}

/** Tablas para leer: con los próximos 16 bits se sabe el código y cuántos ocupa (valor · 32 + bits). */
const lookup = (codes: Iterable<[bits: number, length: number, value: number]>, width: number): Uint16Array => {
  const out = new Uint16Array(1 << width)
  for (const [bits, length, value] of codes) if (length) out.fill(value * 32 + length, bits << (width - length), (bits + 1) << (width - length))
  return out
}
const list = (n: number, f: (i: number) => [number, number, number]): [number, number, number][] => Array.from({ length: n }, (_, i) => f(i))
let readers: { token: Uint16Array[]; zeros: Uint16Array[]; dc: Uint16Array[]; run: Uint16Array[] } | null = null
const tables = () =>
  (readers ??= {
    token: [0, 1, 2, 3, 4].map((t) => lookup(list(t === 4 ? 20 : 68, (i) => [TOKEN_BITS[t * 68 + i], (i & 3) > i >> 2 ? 0 : TOKEN_LEN[t * 68 + i], i]), 16)),
    zeros: Array.from({ length: 15 }, (_, n) => lookup(list(16 - n, (i) => [ZEROS_BITS[n * 16 + i], ZEROS_LEN[n * 16 + i], i]), 9)),
    dc: Array.from({ length: 3 }, (_, n) => lookup(list(4 - n, (i) => [ZEROS_DC_BITS[n * 4 + i], ZEROS_DC_LEN[n * 4 + i], i]), 3)),
    run: Array.from({ length: 7 }, (_, n) => lookup(list(n === 6 ? 15 : n + 2, (i) => [RUN_BITS[n * 16 + i], RUN_LEN[n * 16 + i], i]), 11)),
  })

/** Lee lo que escribe `writeLevels`. Deja los niveles en `c` desde `o` (que tiene que venir a cero) y devuelve cuántos hay. */
export function readLevels(b: BitReader, c: Int32Array, o: number, max: number, table: number): number {
  const T = tables(), look = (t: Uint16Array, width: number): number => {
    const v = t[b.peek(width)]
    if (!v) throw new Error("código desconocido")
    b.pos += v & 31
    return v >> 5
  }
  const k = look(T.token[table], 16), n = k >> 2, t = k & 3
  if (!n) return 0
  if (n > max) throw new Error("más coeficientes de los que caben")
  let size = n > 10 && t < 3 ? 1 : 0
  for (let i = 0; i < n; i++) {
    if (i < t) {
      LEV[i] = b.take(1) ? -1 : 1
      continue
    }
    let prefix = 0
    while (!b.take(1)) if (++prefix > 15) throw new Error("nivel demasiado grande")
    let code = Math.min(15, prefix) << size
    if (size === 0) code += prefix === 14 ? b.take(4) : prefix === 15 ? 15 + b.take(12) : 0
    else code += b.take(prefix === 15 ? 12 : size)
    if (i === t && t < 3) code += 2
    LEV[i] = code & 1 ? -(code + 1) / 2 : (code + 2) / 2
    if (size === 0) size = 1
    if (size < 6 && Math.abs(LEV[i]) > 3 << (size - 1)) size++
  }
  let zeros = n < max ? (table === 4 ? look(T.dc[n - 1], 3) : look(T.zeros[n - 1], 9)) : 0
  if (n + zeros > max) throw new Error("más ceros de los que caben")
  for (let i = 0, at = o + n + zeros - 1; i < n; i++) {
    c[at] = LEV[i]
    const run = zeros > 0 && i < n - 1 ? look(T.run[Math.min(zeros, 7) - 1], 11) : 0
    if (run > zeros) throw new Error("más ceros de los que quedan")
    zeros -= run
    at -= 1 + run
  }
  return n
}
