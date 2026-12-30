// Escribir JPEG: transformada, tablas de calidad de siempre (las de IJG, con las que cuentan todos los programas) y Huffman a la medida de cada imagen. Los
// bloques los hacen los hilos del corro.

import { room, scratch, share } from "../side/pool.ts"

const ZIGZAG = Uint8Array.from([0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5, 12, 19, 26, 33, 40, 48, 41, 34, 27, 20, 13, 6, 7, 14, 21, 28, 35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51, 58, 59, 52, 45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63])
const LUMA = [16, 11, 10, 16, 24, 40, 51, 61, 12, 12, 14, 19, 26, 58, 60, 55, 14, 13, 16, 24, 40, 57, 69, 56, 14, 17, 22, 29, 51, 87, 80, 62, 18, 22, 37, 56, 68, 109, 103, 77, 24, 35, 55, 64, 81, 104, 113, 92, 49, 64, 78, 87, 103, 121, 120, 101, 72, 92, 95, 98, 112, 100, 103, 99]
const CHROMA = [17, 18, 24, 47, 99, 99, 99, 99, 18, 21, 26, 66, 99, 99, 99, 99, 24, 26, 56, 99, 99, 99, 99, 99, 47, 66, 99, 99, 99, 99, 99, 99, ...Array(32).fill(99)]
const AAN = [1, 1.387039845, 1.306562965, 1.175875602, 1, 0.785694958, 0.5411961, 0.275899379]

const scaled = (t: readonly number[], quality: number): Uint8Array => {
  const k = quality < 50 ? 5000 / quality : 200 - quality * 2
  return Uint8Array.from(t, (v) => Math.max(1, Math.min(255, Math.floor((v * k + 50) / 100))))
}

/** Transformada de 8 números (AAN, sin sus factores, que van en la tabla). */
function dct(d: Float32Array, at: number, s: number): void {
  const a0 = d[at], a1 = d[at + s], a2 = d[at + 2 * s], a3 = d[at + 3 * s], a4 = d[at + 4 * s], a5 = d[at + 5 * s], a6 = d[at + 6 * s], a7 = d[at + 7 * s]
  const t0 = a0 + a7, t7 = a0 - a7, t1 = a1 + a6, t6 = a1 - a6, t2 = a2 + a5, t5 = a2 - a5, t3 = a3 + a4, t4 = a3 - a4
  const e0 = t0 + t3, e3 = t0 - t3, e1 = t1 + t2, e2 = t1 - t2, z1 = (e2 + e3) * 0.707106781
  d[at] = e0 + e1
  d[at + 4 * s] = e0 - e1
  d[at + 2 * s] = e3 + z1
  d[at + 6 * s] = e3 - z1
  const f0 = t4 + t5, f1 = t5 + t6, f2 = t6 + t7, z5 = (f0 - f2) * 0.382683433, z2 = 0.5411961 * f0 + z5, z4 = 1.306562965 * f2 + z5, z3 = f1 * 0.707106781, z11 = t7 + z3, z13 = t7 - z3
  d[at + 5 * s] = z13 + z2
  d[at + 3 * s] = z13 - z2
  d[at + s] = z11 + z4
  d[at + 7 * s] = z11 - z4
}

export type JpegWork = { px: Uint8Array; channels: number; width: number; height: number; /** Lado del cuadro que va junto: 8 (color entero) o 16 (color a la mitad). */ mcu: number; tables: readonly [Float32Array, Float32Array]; coef: Int16Array }
/** Los cuadros de las filas [from, to): los coeficientes ya redondeados, en el orden del archivo. */
export function jpegRows({ px, channels: k, width, height, mcu, tables, coef }: JpegWork, from: number, to: number): void {
  const cols = Math.ceil(width / mcu), lumas = mcu === 16 ? 4 : 1, each = (lumas + 2) * 64, Y = new Float32Array(mcu * mcu), B = new Float32Array(mcu * mcu), R = new Float32Array(mcu * mcu), d = new Float32Array(64)
  const put = (o: number, q: Float32Array): void => {
    for (let i = 0; i < 8; i++) dct(d, i * 8, 1)
    for (let i = 0; i < 8; i++) dct(d, i, 8)
    for (let i = 0; i < 64; i++) {
      const v = d[ZIGZAG[i]] * q[ZIGZAG[i]]
      coef[o + i] = v < 0 ? v - 0.5 : v + 0.5
    }
  }
  for (let row = from; row < to; row++)
    for (let col = 0; col < cols; col++) {
      let o = (row * cols + col) * each
      for (let y = 0; y < mcu; y++) {
        const sy = Math.min(height - 1, row * mcu + y) * width
        for (let x = 0; x < mcu; x++) {
          const i = (sy + Math.min(width - 1, col * mcu + x)) * k, r = px[i], g = px[i + 1], b = px[i + 2], t = y * mcu + x
          Y[t] = 0.299 * r + 0.587 * g + 0.114 * b - 128
          B[t] = -0.168735892 * r - 0.331264108 * g + 0.5 * b
          R[t] = 0.5 * r - 0.418687589 * g - 0.081312411 * b
        }
      }
      for (let n = 0; n < lumas; n++, o += 64) {
        const at = (n >> 1) * 8 * mcu + (n & 1) * 8
        for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) d[y * 8 + x] = Y[at + y * mcu + x]
        put(o, tables[0])
      }
      for (const C of [B, R]) {
        if (mcu === 8) d.set(C)
        else for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) { const t = y * 32 + x * 2; d[y * 8 + x] = (C[t] + C[t + 1] + C[t + 16] + C[t + 17]) / 4 }
        put(o, tables[1])
        o += 64
      }
    }
}

type Codes = { counts: Uint8Array; symbols: Uint8Array; code: Uint32Array; size: Uint8Array }
/** Los códigos más cortos para lo que sale, de 16 bits como mucho y sin usar el de todo unos (anexo K.2 de la norma). */
function codesFor(freq: Float64Array): Codes {
  const f = Float64Array.from({ length: 257 }, (_, i) => (i < 256 ? freq[i] : 1)), size = new Uint8Array(257), next = new Int32Array(257).fill(-1)
  for (;;) {
    let a = -1, b = -1
    for (let i = 0; i < 257; i++) if (f[i]) {
      if (a < 0 || f[i] <= f[a]) (b = a), (a = i)
      else if (b < 0 || f[i] <= f[b]) b = i
    }
    if (b < 0) break
    f[a] += f[b]
    f[b] = 0
    for (size[a]++; next[a] >= 0; ) size[(a = next[a])]++
    next[a] = b
    for (size[b]++; next[b] >= 0; ) size[(b = next[b])]++
  }
  const bits = new Uint32Array(258)
  for (let i = 0; i < 257; i++) if (size[i]) bits[size[i]]++
  for (let l = 257; l > 16; l--) while (bits[l] > 0) {
    let j = l - 2
    while (!bits[j]) j--
    bits[l] -= 2
    bits[l - 1]++
    bits[j + 1] += 2
    bits[j]--
  }
  let top = 16
  while (!bits[top]) top--
  bits[top]--
  const symbols: number[] = []
  for (let l = 1; l <= 256; l++) for (let i = 0; i < 256; i++) if (size[i] === l) symbols.push(i)
  const out: Codes = { counts: Uint8Array.from({ length: 16 }, (_, i) => bits[i + 1]), symbols: Uint8Array.from(symbols), code: new Uint32Array(256), size: new Uint8Array(256) }
  for (let l = 1, c = 0, n = 0; l <= 16; l++, c <<= 1) for (let i = 0; i < bits[l]; i++) (out.code[symbols[n]] = c++), (out.size[symbols[n++]] = l)
  return out
}

/** Una imagen de 8 bits, RGB o RGBA (la opacidad no cabe en un JPEG). `quality`: de 1 a 100; desde 90 guarda el color a su tamaño, por debajo a la mitad. */
export function encodeJPEG(width: number, height: number, px: Uint8Array, channels: 3 | 4, quality = 92): Buffer {
  return scratch(() => {
    const mcu = quality >= 90 ? 8 : 16, q = [scaled(LUMA, quality), scaled(CHROMA, quality)] as const, tables = q.map((t) => Float32Array.from(t, (v, i) => 1 / (v * AAN[i >> 3] * AAN[i & 7] * 8))) as [Float32Array, Float32Array]
    const cols = Math.ceil(width / mcu), rows = Math.ceil(height / mcu), lumas = mcu === 16 ? 4 : 1, blocks = lumas + 2, coef = room(Int16Array, cols * rows * blocks * 64, false)
    share("jpegRows", jpegRows, { px, channels, width, height, mcu, tables, coef }, rows)
    // Lo que sale en cada tabla
    const seen = [0, 1, 2, 3].map(() => new Float64Array(256)), each = (dc: (chroma: 0 | 1, size: number, v: number) => void, ac: (chroma: 0 | 1, symbol: number, v: number) => void): void => {
      const was = [0, 0, 0]
      for (let n = 0, o = 0; n < cols * rows; n++)
        for (let b = 0; b < blocks; b++, o += 64) {
          const plane = b < lumas ? 0 : b - lumas + 1, chroma = plane ? 1 : 0, diff = coef[o] - was[plane]
          was[plane] = coef[o]
          dc(chroma, 32 - Math.clz32(diff < 0 ? -diff : diff), diff)
          let zeros = 0
          for (let i = 1; i < 64; i++) {
            const v = coef[o + i]
            if (!v) {
              zeros++
              continue
            }
            for (; zeros > 15; zeros -= 16) ac(chroma, 0xf0, 0)
            ac(chroma, (zeros << 4) | (32 - Math.clz32(v < 0 ? -v : v)), v)
            zeros = 0
          }
          if (zeros) ac(chroma, 0, 0)
        }
    }
    each((c, s) => seen[c * 2][s]++, (c, s) => seen[c * 2 + 1][s]++)
    const codes = seen.map(codesFor), head: number[] = [0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]
    q.forEach((t, i) => head.push(0xff, 0xdb, 0, 67, i, ...Array.from(ZIGZAG, (z) => t[z])))
    head.push(0xff, 0xc0, 0, 17, 8, height >> 8, height & 255, width >> 8, width & 255, 3, 1, mcu === 16 ? 0x22 : 0x11, 0, 2, 0x11, 1, 3, 0x11, 1)
    codes.forEach((c, i) => head.push(0xff, 0xc4, 0, 19 + c.symbols.length, ((i & 1) << 4) | (i >> 1), ...c.counts, ...c.symbols))
    head.push(0xff, 0xda, 0, 12, 3, 1, 0, 2, 0x11, 3, 0x11, 0, 63, 0)
    let out = Buffer.allocUnsafe(Math.max(4096, width * height)), at = 0, acc = 0, have = 0
    const put = (size: number, value: number): void => {
      acc = (acc << size) | value
      have += size
      while (have >= 8) {
        const b = (acc >>> (have - 8)) & 255
        out[at++] = b
        if (b === 255) out[at++] = 0
        have -= 8
      }
      if (at + 16 > out.length) out = Buffer.concat([out, Buffer.allocUnsafe(out.length)])
    }
    const extra = (size: number, v: number): void => { if (size) put(size, (v < 0 ? v - 1 : v) & ((1 << size) - 1)) }
    each((c, s, v) => { const t = codes[c * 2]; put(t.size[s], t.code[s]); extra(s, v) }, (c, s, v) => { const t = codes[c * 2 + 1]; put(t.size[s], t.code[s]); extra(s & 15, v) })
    if (have) put(8 - have, (1 << (8 - have)) - 1)
    return Buffer.concat([Uint8Array.from(head), out.subarray(0, at), Uint8Array.of(0xff, 0xd9)])
  })
}
