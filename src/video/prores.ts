// Apple ProRes 4444: el vídeo con el que trabajan los programas de montaje. Cada fotograma va entero, con el color a su tamaño y, si se quiere, con su
// transparencia (sin pérdida). La norma es la SMPTE RDD 36. Lo hacen los hilos del corro, fila de cuadros a fila de cuadros.

import { room, scratch, share } from "../side/pool.ts"

/** En qué orden van los números de un cuadro de 8 × 8: el de los fotogramas enteros. */
const SCAN = Uint8Array.from([
  0, 1, 8, 9, 2, 3, 10, 11, 16, 17, 24, 25, 18, 19, 26, 27, 4, 5, 12, 20, 13, 6, 7, 14, 21, 28, 29, 22, 15, 23, 30, 31, 32, 33, 40, 48, 41, 34, 35, 42, 49, 56, 57, 50, 43, 36, 37, 44, 51, 58, 59, 52, 45, 38, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63,
])
/** Cuánto se redondea cada frecuencia: casi igual todas, como en los perfiles altos. */
const WEIGHT = Uint8Array.from([4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 5, 4, 4, 4, 4, 4, 4, 5, 5, 4, 4, 4, 4, 4, 5, 5, 6, 4, 4, 4, 4, 5, 5, 6, 7, 4, 4, 4, 4, 5, 6, 7, 7])
const AAN = [1, 1.387039845, 1.306562965, 1.175875602, 1, 0.785694958, 0.5411961, 0.275899379]
// Los códigos que tocan según lo que haya salido antes
const DC = [0x04, 0x28, 0x28, 0x4d, 0x4d, 0x70, 0x70], RUN = [0x06, 0x06, 0x05, 0x05, 0x04, 0x29, 0x29, 0x29, 0x29, 0x28, 0x28, 0x28, 0x28, 0x28, 0x28, 0x4c], LEVEL = [0x04, 0x0a, 0x05, 0x06, 0x04, 0x28, 0x28, 0x28, 0x28, 0x4c]
/** Cuadros de 16 que van juntos en una tajada, como mucho. */
const WIDE = 8
/** Bytes que puede ocupar una, con el peor ruido del mundo. */
const MOST = 40_000

let out: Uint8Array = new Uint8Array(0), at = 0, acc = 0, have = 0
function put(size: number, value: number): void {
  while (size > 0) {
    const take = Math.min(size, 8 - have)
    acc = (acc << take) | ((value >>> (size - take)) & ((1 << take) - 1))
    have += take
    size -= take
    if (have === 8) {
      out[at++] = acc
      acc = have = 0
    }
  }
}
function flush(): void {
  if (have) out[at++] = acc << (8 - have)
  acc = have = 0
}
/** Un número en el código que toca: Rice hasta un punto y, desde ahí, exponencial. */
function code(book: number, v: number): void {
  const bits = (book & 3) + 1, rice = book >> 5, order = (book >> 2) & 7, turn = bits << rice
  if (v >= turn) {
    v -= turn - (1 << order)
    const e = 31 - Math.clz32(v)
    put(e - order + bits, 0)
    put(e + 1, v)
    return
  }
  put(v >> rice, 0)
  put(1, 1)
  if (rice) put(rice, v & ((1 << rice) - 1))
}
const signed = (v: number): number => (v < 0 ? -2 * v - 1 : 2 * v)

function dct(d: Float32Array, o: number, s: number): void {
  const a0 = d[o], a1 = d[o + s], a2 = d[o + 2 * s], a3 = d[o + 3 * s], a4 = d[o + 4 * s], a5 = d[o + 5 * s], a6 = d[o + 6 * s], a7 = d[o + 7 * s]
  const t0 = a0 + a7, t7 = a0 - a7, t1 = a1 + a6, t6 = a1 - a6, t2 = a2 + a5, t5 = a2 - a5, t3 = a3 + a4, t4 = a3 - a4
  const e0 = t0 + t3, e3 = t0 - t3, e1 = t1 + t2, e2 = t1 - t2, z1 = (e2 + e3) * 0.707106781
  d[o] = e0 + e1
  d[o + 4 * s] = e0 - e1
  d[o + 2 * s] = e3 + z1
  d[o + 6 * s] = e3 - z1
  const f0 = t4 + t5, f1 = t5 + t6, f2 = t6 + t7, z5 = (f0 - f2) * 0.382683433, z2 = 0.5411961 * f0 + z5, z4 = 1.306562965 * f2 + z5, z3 = f1 * 0.707106781, z11 = t7 + z3, z13 = t7 - z3
  d[o + 5 * s] = z13 + z2
  d[o + 3 * s] = z13 - z2
  d[o + s] = z11 + z4
  d[o + 7 * s] = z11 - z4
}
/** Los factores de esa transformada, y los cuatro pasos por escalón de la norma, sin la división de cada tajada. */
const SCALE = Float32Array.from({ length: 64 }, (_, i) => 4 / (8 * AAN[i >> 3] * AAN[i & 7] * WEIGHT[i]))

/** Los números de una tajada: `n` cuadros de 8 × 8 ya transformados y redondeados. */
function blocks(q: Int32Array, n: number): void {
  let was = q[0], sign = 0, book = 5
  code(0xb8, signed(was))
  for (let b = 1; b < n; b++) {
    const v = q[b * 64], d = v - was, c = signed(sign ? -d : d)
    code(DC[book], c)
    book = c < 6 ? c : 6
    sign = d < 0 ? 1 : 0
    was = v
  }
  let run = 0, r = 4, l = 2
  for (let i = 1; i < 64; i++) {
    const s = SCAN[i]
    for (let k = s; k < n * 64; k += 64) {
      const v = q[k]
      if (!v) {
        run++
        continue
      }
      const a = v < 0 ? -v : v
      code(RUN[r], run)
      code(LEVEL[l], a - 1)
      put(1, v < 0 ? 1 : 0)
      r = run < 15 ? run : 15
      l = a < 9 ? a : 9
      run = 0
    }
  }
  flush()
}
/** La transparencia de una tajada, en 16 bits: lo que cambia de un punto al siguiente, y cuántos siguen igual. */
function veil(px: Uint8Array, W: number, H: number, x0: number, y0: number, wide: number): void {
  let was = 65535, run = -1
  const change = (v: number): void => {
    let d = (v - was) & 65535
    if (d >= 65536 - 64) d -= 65536
    if (d < -64 || d > 64 || !d) {
      put(1, 1)
      put(16, d & 65535)
    } else {
      put(1, 0)
      put(6, Math.abs(d) - 1)
      put(1, d < 0 ? 1 : 0)
    }
  }
  const repeat = (): void => {
    if (!run) return put(1, 1)
    put(1, 0)
    put(run < 16 ? 4 : 15, run)
  }
  for (let y = 0; y < 16; y++) {
    const row = Math.min(H - 1, y0 + y) * W
    for (let x = 0; x < wide; x++) {
      const v = px[(row + Math.min(W - 1, x0 + x)) * 4 + 3] * 257
      if (v === was && run >= 0) {
        run++
        continue
      }
      if (run >= 0) repeat()
      change(v)
      was = v
      run = 0
    }
  }
  repeat()
  flush()
}

/** Los anchos de las tajadas de una fila, en cuadros de 16: de ocho en ocho y, al final, mitades. */
export function slicesOf(mbs: number): number[] {
  const all: number[] = []
  for (let left = mbs, w = WIDE; left > 0; ) if (w <= left) (all.push(w), (left -= w))
    else w >>= 1
  return all
}
export type ProresWork = { px: Uint8Array; channels: 3 | 4; alpha: boolean; width: number; height: number; quant: number; slices: number[]; into: Uint8Array; cap: number; sizes: Uint32Array }
/** Las filas de cuadros [from, to): cada tajada, en su sitio de `into`. */
export function proresRows({ px, channels: k, alpha, width: W, height: H, quant, slices, into, cap, sizes }: ProresWork, from: number, to: number): void {
  const d = new Float32Array(64), q = new Int32Array(WIDE * 4 * 64), Y = new Float32Array(WIDE * 256), B = new Float32Array(WIDE * 256), R = new Float32Array(WIDE * 256)
  out = into
  for (let row = from; row < to; row++)
    for (let s = 0, x0 = 0; s < slices.length; x0 += slices[s++] * 16) {
      const n = slices[s], wide = n * 16, id = row * slices.length + s, start = id * cap
      // De la pantalla a luz y dos diferencias de color (BT.709), en la escala de 10 bits y con el gris medio en cero
      for (let y = 0; y < 16; y++) {
        const line = Math.min(H - 1, row * 16 + y) * W
        for (let x = 0; x < wide; x++) {
          const i = (line + Math.min(W - 1, x0 + x)) * k, r = px[i], g = px[i + 1], b = px[i + 2], l = 0.2126 * r + 0.7152 * g + 0.0722 * b, t = y * wide + x
          Y[t] = 64 - 512 + (l * 876) / 255
          B[t] = ((b - l) * 896) / (255 * 1.8556)
          R[t] = ((r - l) * 896) / (255 * 1.5748)
        }
      }
      const ends: number[] = [], own = alpha ? 8 : 6
      at = start + own
      acc = have = 0
      for (const [c, P] of [Y, B, R].entries()) {
        for (let m = 0, o = 0; m < n; m++)
          for (let b = 0; b < 4; b++, o += 64) {
            // Los de luz van por filas; los de color, por columnas
            const bx = m * 16 + (c ? b >> 1 : b & 1) * 8, by = (c ? b & 1 : b >> 1) * 8
            for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) d[y * 8 + x] = P[(by + y) * wide + bx + x]
            for (let i = 0; i < 8; i++) dct(d, i * 8, 1)
            for (let i = 0; i < 8; i++) dct(d, i, 8)
            for (let i = 0; i < 64; i++) q[o + i] = Math.round((d[i] * SCALE[i]) / quant)
          }
        blocks(q, n * 4)
        ends.push(at)
      }
      if (alpha) veil(px, W, H, x0, row * 16, wide)
      const [a, b, c] = ends, y = a - start - own, u = b - a, v = c - b
      out.set([own << 3, quant, y >> 8, y, u >> 8, u, ...(alpha ? [v >> 8, v] : [])], start)
      sizes[id] = at - start
    }
}

/** Un fotograma. `px`: RGB o RGBA de 8 bits, sin premultiplicar. `quant`: cuánto se redondea, de 1 a 128 (2 no se nota ni ampliando). */
export function proresFrame(px: Uint8Array | Uint8ClampedArray, channels: 3 | 4, width: number, height: number, alpha: boolean, quant = 2): Buffer {
  return scratch(() => {
    const mbs = Math.ceil(width / 16), rows = Math.ceil(height / 16), slices = slicesOf(mbs), n = rows * slices.length, cap = MOST, into = room(Uint8Array, n * cap, false), sizes = room(Uint32Array, n, false)
    share("proresRows", proresRows, { px: px as Uint8Array, channels, alpha, width, height, quant, slices, into, cap, sizes }, rows, 1)
    let size = 0
    for (let i = 0; i < n; i++) size += sizes[i]
    const head = Buffer.alloc(8 + 20 + 64 + 64 + 8 + n * 2), picture = 8 + n * 2 + size
    head.writeUInt32BE(head.length + size, 0)
    head.write("icpf", 4, "latin1")
    head.writeUInt16BE(148, 8)
    // Versión 1: lleva el color entero, y quizá transparencia. Color y curva, BT.709
    head.set([0, 1, ...Buffer.from("kult"), width >> 8, width & 255, height >> 8, height & 255, 0xc0, 0, 1, 1, 1, alpha ? 2 : 0, 0, 3], 10)
    head.set(WEIGHT, 28)
    head.set(WEIGHT, 92)
    head[156] = 8 << 3
    head.writeUInt32BE(picture, 157)
    head.writeUInt16BE(n > 65535 ? 0 : n, 161)
    head[163] = 3 << 4
    const parts: Uint8Array[] = [head]
    for (let i = 0; i < n; i++) {
      head.writeUInt16BE(sizes[i], 164 + i * 2)
      parts.push(into.subarray(i * cap, i * cap + sizes[i]))
    }
    return Buffer.concat(parts)
  })
}
