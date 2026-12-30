// Las tablas del estándar H.264 (ITU-T H.264 | ISO/IEC 14496-10) que usan el codificador y el lector.

/** Orden en zigzag de los 16 coeficientes de un bloque de 4×4. */
export const ZIGZAG = Uint8Array.of(0, 1, 4, 8, 5, 2, 3, 6, 9, 12, 13, 10, 7, 11, 14, 15)
/** Columna y fila (de 0 a 3) de cada bloque de 4×4 de un macrobloque, en el orden en que viajan. */
export const BX = Uint8Array.of(0, 1, 0, 1, 2, 3, 2, 3, 0, 1, 0, 1, 2, 3, 2, 3)
export const BY = Uint8Array.of(0, 0, 1, 1, 0, 0, 1, 1, 2, 2, 3, 3, 2, 2, 3, 3)

// ---- Cuantización. Tres clases de sitio: los dos pares, los dos impares y el resto

const place = (i: number): number => (i & 1) + ((i >> 2) & 1)
const byPlace = (rows: number[][], shift: (qp: number) => number): Int32Array => {
  const out = new Int32Array(52 * 16)
  for (let qp = 0; qp < 52; qp++) for (let i = 0; i < 16; i++) out[qp * 16 + i] = rows[qp % 6][[0, 2, 1][place(i)]] << shift(qp)
  return out
}
/** Por cuánto se multiplica al cuantizar, por QP y sitio: nivel = (|w| · MF + f) >> (15 + QP/6). */
export const MF = byPlace([[13107, 5243, 8066], [11916, 4660, 7490], [10082, 4194, 6554], [9362, 3647, 5825], [8192, 3355, 5243], [7282, 2893, 4559]], () => 0)
/** Por cuánto se multiplica un nivel para volver al coeficiente. */
export const SCALE = byPlace([[10, 16, 13], [11, 18, 14], [13, 20, 16], [14, 23, 18], [16, 25, 20], [18, 29, 23]], (qp) => Math.floor(qp / 6))
/** Lo mismo sin el factor 2^(QP/6): para los coeficientes de la media, que llevan su propio redondeo. */
export const SCALE_DC = Uint8Array.from({ length: 52 }, (_, qp) => [10, 11, 13, 14, 16, 18][qp % 6])

/** QP del color que va con cada QP de la luz. */
export const CHROMA_QP = Uint8Array.from({ length: 52 }, (_, q) => (q < 30 ? q : [29, 30, 31, 32, 32, 33, 34, 34, 35, 35, 36, 36, 37, 37, 37, 38, 38, 38, 39, 39, 39, 39][q - 30]))

// ---- Filtro de bloques

export const ALPHA = Uint8Array.of(0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 4, 4, 5, 6, 7, 8, 9, 10, 12, 13, 15, 17, 20, 22, 25, 28, 32, 36, 40, 45, 50, 56, 63, 71, 80, 90, 101, 113, 127, 144, 162, 182, 203, 226, 255, 255)
export const BETA = Uint8Array.of(0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13, 14, 14, 15, 15, 16, 16, 17, 17, 18, 18)
/** Cuánto puede mover un píxel el filtro, por QP y fuerza del borde (1, 2 y 3). */
export const TC0 = Uint8Array.from([
  ...new Array(17).fill([0, 0, 0]), ...new Array(4).fill([0, 0, 1]), ...new Array(2).fill([0, 1, 1]), ...new Array(4).fill([1, 1, 1]), ...new Array(4).fill([1, 1, 2]), ...new Array(2).fill([1, 2, 3]),
  [2, 2, 3], [2, 2, 4], [2, 3, 4], [2, 3, 4], [3, 3, 5], [3, 4, 6], [3, 4, 6], [4, 5, 7], [4, 5, 8], [4, 6, 9], [5, 7, 10], [6, 8, 11], [6, 8, 13], [7, 10, 14], [8, 11, 16], [9, 12, 18], [10, 13, 20], [11, 15, 23], [13, 17, 25],
].flat())

// ---- Qué bloques llevan algo (coded_block_pattern), del más corriente al más raro

export const CBP_INTRA = Uint8Array.of(47, 31, 15, 0, 23, 27, 29, 30, 7, 11, 13, 14, 39, 43, 45, 46, 16, 3, 5, 10, 12, 19, 21, 26, 28, 35, 37, 42, 44, 1, 2, 4, 8, 17, 18, 20, 24, 6, 9, 22, 25, 32, 33, 34, 36, 40, 38, 41)
export const CBP_INTER = Uint8Array.of(0, 16, 1, 2, 4, 8, 32, 3, 5, 10, 12, 15, 47, 7, 11, 13, 14, 6, 9, 31, 35, 37, 42, 44, 33, 34, 36, 40, 39, 43, 45, 46, 17, 18, 20, 24, 19, 21, 26, 28, 23, 27, 29, 30, 22, 25, 38, 41)
const inverse = (t: Uint8Array): Uint8Array => {
  const out = new Uint8Array(t.length)
  t.forEach((v, i) => (out[v] = i))
  return out
}
export const CBP_INTRA_CODE = inverse(CBP_INTRA), CBP_INTER_CODE = inverse(CBP_INTER)

// ---- Códigos de longitud variable (CAVLC). Cada código es un número y cuántos bits ocupa

/**
 * coeff_token: cuántos coeficientes hay (n) y cuántos ±1 al final (t). Índice: tabla · 68 + n · 4 + t.
 * Tablas 0 a 3: según lo llenos que estén los vecinos (0-1, 2-3, 4-7, 8 o más). Tabla 4: la media del color.
 */
export const TOKEN_LEN = Uint8Array.of(
  1, 0, 0, 0, 6, 2, 0, 0, 8, 6, 3, 0, 9, 8, 7, 5, 10, 9, 8, 6, 11, 10, 9, 7, 13, 11, 10, 8, 13, 13, 11, 9, 13, 13, 13, 10, 14, 14, 13, 11, 14, 14, 14, 13, 15, 15, 14, 14, 15, 15, 15, 14, 16, 15, 15, 15, 16, 16, 16, 15, 16, 16, 16, 16, 16, 16, 16, 16,
  2, 0, 0, 0, 6, 2, 0, 0, 6, 5, 3, 0, 7, 6, 6, 4, 8, 6, 6, 4, 8, 7, 7, 5, 9, 8, 8, 6, 11, 9, 9, 6, 11, 11, 11, 7, 12, 11, 11, 9, 12, 12, 12, 11, 12, 12, 12, 11, 13, 13, 13, 12, 13, 13, 13, 13, 13, 14, 13, 13, 14, 14, 14, 13, 14, 14, 14, 14,
  4, 0, 0, 0, 6, 4, 0, 0, 6, 5, 4, 0, 6, 5, 5, 4, 7, 5, 5, 4, 7, 5, 5, 4, 7, 6, 6, 4, 7, 6, 6, 4, 8, 7, 7, 5, 8, 8, 7, 6, 9, 8, 8, 7, 9, 9, 8, 8, 9, 9, 9, 8, 10, 9, 9, 9, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10,
  6, 0, 0, 0, 6, 6, 0, 0, 6, 6, 6, 0, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6,
  2, 0, 0, 0, 6, 1, 0, 0, 6, 6, 3, 0, 6, 7, 7, 6, 6, 8, 8, 7,
)
export const TOKEN_BITS = Uint8Array.of(
  1, 0, 0, 0, 5, 1, 0, 0, 7, 4, 1, 0, 7, 6, 5, 3, 7, 6, 5, 3, 7, 6, 5, 4, 15, 6, 5, 4, 11, 14, 5, 4, 8, 10, 13, 4, 15, 14, 9, 4, 11, 10, 13, 12, 15, 14, 9, 12, 11, 10, 13, 8, 15, 1, 9, 12, 11, 14, 13, 8, 7, 10, 9, 12, 4, 6, 5, 8,
  3, 0, 0, 0, 11, 2, 0, 0, 7, 7, 3, 0, 7, 10, 9, 5, 7, 6, 5, 4, 4, 6, 5, 6, 7, 6, 5, 8, 15, 6, 5, 4, 11, 14, 13, 4, 15, 10, 9, 4, 11, 14, 13, 12, 8, 10, 9, 8, 15, 14, 13, 12, 11, 10, 9, 12, 7, 11, 6, 8, 9, 8, 10, 1, 7, 6, 5, 4,
  15, 0, 0, 0, 15, 14, 0, 0, 11, 15, 13, 0, 8, 12, 14, 12, 15, 10, 11, 11, 11, 8, 9, 10, 9, 14, 13, 9, 8, 10, 9, 8, 15, 14, 13, 13, 11, 14, 10, 12, 15, 10, 13, 12, 11, 14, 9, 12, 8, 10, 13, 8, 13, 7, 9, 12, 9, 12, 11, 10, 5, 8, 7, 6, 1, 4, 3, 2,
  3, 0, 0, 0, 0, 1, 0, 0, 4, 5, 6, 0, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42, 43, 44, 45, 46, 47, 48, 49, 50, 51, 52, 53, 54, 55, 56, 57, 58, 59, 60, 61, 62, 63,
  1, 0, 0, 0, 7, 1, 0, 0, 4, 6, 1, 0, 3, 3, 2, 5, 2, 3, 2, 0,
)
/** Qué tabla de coeff_token toca con los vecinos así de llenos. */
export const TOKEN_TABLE = Uint8Array.from({ length: 17 }, (_, n) => (n < 2 ? 0 : n < 4 ? 1 : n < 8 ? 2 : 3))

const rows = (width: number, table: number[][]): Uint8Array => {
  const out = new Uint8Array(table.length * width)
  table.forEach((r, i) => out.set(r, i * width))
  return out
}
/** total_zeros: cuántos ceros hay entre los coeficientes. Índice: (n − 1) · 16 + ceros. */
export const ZEROS_LEN = rows(16, [
  [1, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 9], [3, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 6, 6, 6, 6], [4, 3, 3, 3, 4, 4, 3, 3, 4, 5, 5, 6, 5, 6], [5, 3, 4, 4, 3, 3, 3, 4, 3, 4, 5, 5, 5], [4, 4, 4, 3, 3, 3, 3, 3, 4, 5, 4, 5],
  [6, 5, 3, 3, 3, 3, 3, 3, 4, 3, 6], [6, 5, 3, 3, 3, 2, 3, 4, 3, 6], [6, 4, 5, 3, 2, 2, 3, 3, 6], [6, 6, 4, 2, 2, 3, 2, 5], [5, 5, 3, 2, 2, 2, 4], [4, 4, 3, 3, 1, 3], [4, 4, 2, 1, 3], [3, 3, 1, 2], [2, 2, 1], [1, 1],
])
export const ZEROS_BITS = rows(16, [
  [1, 3, 2, 3, 2, 3, 2, 3, 2, 3, 2, 3, 2, 3, 2, 1], [7, 6, 5, 4, 3, 5, 4, 3, 2, 3, 2, 3, 2, 1, 0], [5, 7, 6, 5, 4, 3, 4, 3, 2, 3, 2, 1, 1, 0], [3, 7, 5, 4, 6, 5, 4, 3, 3, 2, 2, 1, 0], [5, 4, 3, 7, 6, 5, 4, 3, 2, 1, 1, 0],
  [1, 1, 7, 6, 5, 4, 3, 2, 1, 1, 0], [1, 1, 5, 4, 3, 3, 2, 1, 1, 0], [1, 1, 1, 3, 3, 2, 2, 1, 0], [1, 0, 1, 3, 2, 1, 1, 1], [1, 0, 1, 3, 2, 1, 1], [0, 1, 1, 2, 1, 3], [0, 1, 1, 1, 1], [0, 1, 1, 1], [0, 1, 1], [0, 1],
])
/** Lo mismo para la media del color, que son cuatro. Índice: (n − 1) · 4 + ceros. */
export const ZEROS_DC_LEN = Uint8Array.of(1, 2, 3, 3, 1, 2, 2, 0, 1, 1, 0, 0)
export const ZEROS_DC_BITS = Uint8Array.of(1, 1, 1, 0, 1, 1, 0, 0, 1, 0, 0, 0)
/** run_before: ceros justo antes de un coeficiente, según los que quedan por repartir (de 1 a 7 o más). Índice: (quedan − 1) · 16 + ceros. */
export const RUN_LEN = rows(16, [[1, 1], [1, 2, 2], [2, 2, 2, 2], [2, 2, 2, 3, 3], [2, 2, 3, 3, 3, 3], [2, 3, 3, 3, 3, 3, 3], [3, 3, 3, 3, 3, 3, 3, 4, 5, 6, 7, 8, 9, 10, 11]])
export const RUN_BITS = rows(16, [[1, 0], [1, 1, 0], [3, 2, 1, 0], [3, 2, 1, 1, 0], [3, 2, 3, 2, 1, 0], [3, 0, 1, 3, 2, 5, 4], [7, 6, 5, 4, 3, 2, 1, 1, 1, 1, 1, 1, 1, 1, 1]])
