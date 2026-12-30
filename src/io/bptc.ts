// Las dos compresiones de textura de los juegos de ahora, que van dentro de un DDS: BC7 (color, con o sin opacidad) y BC6H (luz de verdad, en mitades). Bloques de 4 × 4
// puntos en 16 bytes. Cada bloque dice su clase, cómo reparte sus puntos en grupos y, de cada grupo, dos colores y por dónde cae cada punto entre ellos.

/** A qué grupo va cada punto, un bit por punto, en los repartos de dos; y en los de tres, dos bits. */
const TWO = [0xcccc, 0x8888, 0xeeee, 0xecc8, 0xc880, 0xfeec, 0xfec8, 0xec80, 0xc800, 0xffec, 0xfe80, 0xe800, 0xffe8, 0xff00, 0xfff0, 0xf000, 0xf710, 0x008e, 0x7100, 0x08ce, 0x008c, 0x7310, 0x3100, 0x8cce, 0x088c, 0x3110, 0x6666, 0x366c, 0x17e8, 0x0ff0, 0x718e, 0x399c, 0xaaaa, 0xf0f0, 0x5a5a, 0x33cc, 0x3c3c, 0x55aa, 0x9696, 0xa55a, 0x73ce, 0x13c8, 0x324c, 0x3bdc, 0x6996, 0xc33c, 0x9966, 0x0660, 0x0272, 0x04e4, 0x4e40, 0x2720, 0xc936, 0x936c, 0x39c6, 0x639c, 0x9336, 0x9cc6, 0x817e, 0xe718, 0xccf0, 0x0fcc, 0x7744, 0xee22]
const THREE = [0xaa685050, 0x6a5a5040, 0x5a5a4200, 0x5450a0a8, 0xa5a50000, 0xa0a05050, 0x5555a0a0, 0x5a5a5050, 0xaa550000, 0xaa555500, 0xaaaa5500, 0x90909090, 0x94949494, 0xa4a4a4a4, 0xa9a59450, 0x2a0a4250, 0xa5945040, 0x0a425054, 0xa5a5a500, 0x55a0a0a0, 0xa8a85454, 0x6a6a4040, 0xa4a45000, 0x1a1a0500, 0x0050a4a4, 0xaaa59090, 0x14696914, 0x69691400, 0xa08585a0, 0xaa821414, 0x50a4a450, 0x6a5a0200, 0xa9a58000, 0x5090a0a8, 0xa8a09050, 0x24242424, 0x00aa5500, 0x24924924, 0x24499224, 0x50a50a50, 0x500aa550, 0xaaaa4444, 0x66660000, 0xa5a0a5a0, 0x50a050a0, 0x69286928, 0x44aaaa44, 0x66666600, 0xaa444444, 0x54a854a8, 0x95809580, 0x96969600, 0xa85454a8, 0x80959580, 0xaa141414, 0x96960000, 0xaaaa1414, 0xa05050a0, 0xa0a5a5a0, 0x96000000, 0x40804080, 0xa9a8a9a8, 0xaaaaaa44, 0x2a4a5254]
/** El punto de cada grupo que lleva un bit menos (el del primero es siempre el 0): en base 16, uno por reparto. */
const digits = (s: string): number[] => Array.from(s, (c) => parseInt(c, 16))
const LAST2 = digits("ffffffffffffffff" + "f282288f28228822" + "ff6828ff28222ff6" + "6268ff22fffff22f"), LAST3A = digits("33ff83ff88666533" + "338f336a588685ff" + "8f356a8ff3f5ffff" + "3f55585a5a8dfc33"), LAST3B = digits("f883ff38fffffff8" + "f8f3f8f83f6affa8" + "f3faa89a6f8f3668" + "f3ffffffffff3ff8")
const WEIGHTS = [[], [], [0, 21, 43, 64], [0, 9, 18, 27, 37, 46, 55, 64], [0, 4, 9, 13, 17, 21, 26, 30, 34, 38, 43, 47, 51, 55, 60, 64]]

/** Un bloque: sus bits, del más bajo al más alto. */
class Bits {
  at = 0
  private readonly b: Uint8Array
  private readonly p: number
  constructor(b: Uint8Array, p: number) {
    this.b = b
    this.p = p
  }
  take(n: number): number {
    let v = 0
    for (let i = 0; i < n; i++, this.at++) v |= ((this.b[this.p + (this.at >> 3)] >> (this.at & 7)) & 1) << i
    return v
  }
}
const groupOf = (groups: number, part: number, i: number): number => (groups === 1 ? 0 : groups === 2 ? (TWO[part] >> i) & 1 : (THREE[part] >>> (i * 2)) & 3)
const isLast = (groups: number, part: number, i: number): boolean => i === 0 || (groups === 2 ? i === LAST2[part] : groups === 3 && (i === LAST3A[part] || i === LAST3B[part]))

/** Las ocho clases de BC7: grupos, bits del reparto, del cambio de canal y de qué índices van con el color, de cada color y opacidad; un bit de más por extremo o por grupo; y los de los índices. */
const KINDS7 = [[3, 4, 0, 0, 4, 0, 1, 0, 3, 0], [2, 6, 0, 0, 6, 0, 0, 1, 3, 0], [3, 6, 0, 0, 5, 0, 0, 0, 2, 0], [2, 6, 0, 0, 7, 0, 1, 0, 2, 0], [1, 0, 2, 1, 5, 6, 0, 0, 2, 3], [1, 0, 2, 0, 7, 8, 0, 0, 2, 2], [1, 0, 0, 0, 7, 7, 1, 0, 4, 0], [2, 6, 0, 0, 5, 5, 1, 0, 2, 0]] as const
/** `out`: 16 puntos RGBA de ocho bits. */
export function bc7(b: Uint8Array, p: number, out: Uint8Array): void {
  let kind = 0
  while (kind < 8 && !((b[p] >> kind) & 1)) kind++
  if (kind === 8) return void out.fill(0)
  const [groups, partBits, turnBits, swapBits, colorBits, alphaBits, each, shared, first, second] = KINDS7[kind], bits = new Bits(b, p)
  bits.take(kind + 1)
  const part = bits.take(partBits), turn = bits.take(turnBits), swap = bits.take(swapBits), ends = new Uint8Array(24)
  for (let c = 0; c < (alphaBits ? 4 : 3); c++) for (let e = 0; e < groups * 2; e++) ends[e * 4 + c] = bits.take(c === 3 ? alphaBits : colorBits)
  const extra = each || shared ? Array.from({ length: each ? groups * 2 : groups }, () => bits.take(1)) : null
  for (let e = 0; e < groups * 2; e++) for (let c = 0; c < 4; c++) {
    if (c === 3 && !alphaBits) { ends[e * 4 + 3] = 255; continue }
    let v = ends[e * 4 + c], n: number = c === 3 ? alphaBits : colorBits
    if (extra) (v = (v << 1) | extra[each ? e : e >> 1]), n++
    ends[e * 4 + c] = (v << (8 - n)) | (v >> (2 * n - 8))
  }
  const one = Array.from({ length: 16 }, (_, i) => bits.take(first - (isLast(groups, part, i) ? 1 : 0))), two = second ? Array.from({ length: 16 }, (_, i) => bits.take(second - (i ? 0 : 1))) : one, wOne = WEIGHTS[first], wTwo = WEIGHTS[second || first]
  for (let i = 0; i < 16; i++) {
    const e = groupOf(groups, part, i) * 8, o = i * 4, color = swap ? wTwo[two[i]] : wOne[one[i]], alpha = swap ? wOne[one[i]] : wTwo[two[i]]
    for (let c = 0; c < 4; c++) { const w = c === 3 ? alpha : color; out[o + c] = ((64 - w) * ends[e + c] + w * ends[e + 4 + c] + 32) >> 6 }
    if (turn) { const a = out[o + 3]; (out[o + 3] = out[o + turn - 1]), (out[o + turn - 1] = a) }
  }
}

/** Dónde va cada bit de los extremos en las catorce clases de BC6H: color, extremo (w y x, los del primer grupo; y, z, los del segundo) y qué bits suyos, en orden. Y cuántos tiene el primero, y los demás. */
const KINDS6: readonly [code: number, base: number, rest: readonly [number, number, number], fields: string][] = [
  [0, 10, [5, 5, 5], "gy4 by4 bz4 rw0-9 gw0-9 bw0-9 rx0-4 gz4 gy0-3 gx0-4 bz0 gz0-3 bx0-4 bz1 by0-3 ry0-4 bz2 rz0-4 bz3"],
  [1, 7, [6, 6, 6], "gy5 gz4 gz5 rw0-6 bz0 bz1 by4 gw0-6 by5 bz2 gy4 bw0-6 bz3 bz5 bz4 rx0-5 gy0-3 gx0-5 gz0-3 bx0-5 by0-3 ry0-5 rz0-5"],
  [2, 11, [5, 4, 4], "rw0-9 gw0-9 bw0-9 rx0-4 rw10 gy0-3 gx0-3 gw10 bz0 gz0-3 bx0-3 bw10 bz1 by0-3 ry0-4 bz2 rz0-4 bz3"],
  [6, 11, [4, 5, 4], "rw0-9 gw0-9 bw0-9 rx0-3 rw10 gz4 gy0-3 gx0-4 gw10 gz0-3 bx0-3 bw10 bz1 by0-3 ry0-3 bz0 bz2 rz0-3 gy4 bz3"],
  [10, 11, [4, 4, 5], "rw0-9 gw0-9 bw0-9 rx0-3 rw10 by4 gy0-3 gx0-3 gw10 bz0 gz0-3 bx0-4 bw10 by0-3 ry0-3 bz1 bz2 rz0-3 bz4 bz3"],
  [14, 9, [5, 5, 5], "rw0-8 by4 gw0-8 gy4 bw0-8 bz4 rx0-4 gz4 gy0-3 gx0-4 bz0 gz0-3 bx0-4 bz1 by0-3 ry0-4 bz2 rz0-4 bz3"],
  [18, 8, [6, 5, 5], "rw0-7 gz4 by4 gw0-7 bz2 gy4 bw0-7 bz3 bz4 rx0-5 gy0-3 gx0-4 bz0 gz0-3 bx0-4 bz1 by0-3 ry0-5 rz0-5"],
  [22, 8, [5, 6, 5], "rw0-7 bz0 by4 gw0-7 gy5 gy4 bw0-7 gz5 bz4 rx0-4 gz4 gy0-3 gx0-5 gz0-3 bx0-4 bz1 by0-3 ry0-4 bz2 rz0-4 bz3"],
  [26, 8, [5, 5, 6], "rw0-7 bz1 by4 gw0-7 by5 gy4 bw0-7 bz5 bz4 rx0-4 gz4 gy0-3 gx0-4 bz0 gz0-3 bx0-5 by0-3 ry0-4 bz2 rz0-4 bz3"],
  [30, 6, [6, 6, 6], "rw0-5 gz4 bz0 bz1 by4 gw0-5 gy5 by5 bz2 gy4 bw0-5 gz5 bz3 bz5 bz4 rx0-5 gy0-3 gx0-5 gz0-3 bx0-5 by0-3 ry0-5 rz0-5"],
  [3, 10, [10, 10, 10], "rw0-9 gw0-9 bw0-9 rx0-9 gx0-9 bx0-9"],
  [7, 11, [9, 9, 9], "rw0-9 gw0-9 bw0-9 rx0-8 rw10 gx0-8 gw10 bx0-8 bw10"],
  [11, 12, [8, 8, 8], "rw0-9 gw0-9 bw0-9 rx0-7 rw11-10 gx0-7 gw11-10 bx0-7 bw11-10"],
  [15, 16, [4, 4, 4], "rw0-9 gw0-9 bw0-9 rx0-3 rw15-10 gx0-3 gw15-10 bx0-3 bw15-10"],
]
/** Lo mismo, bit a bit: a qué número de los doce va, y a qué bit suyo. */
const PLACES = KINDS6.map(([, , , fields]) => fields.split(" ").flatMap((f) => {
  const [, c, e, from, to] = /^([rgb])([wxyz])(\d+)(?:-(\d+))?$/.exec(f)!, a = +from, z = to ? +to : a, step = z < a ? -1 : 1
  return Array.from({ length: Math.abs(z - a) + 1 }, (_, i) => ["wxyz".indexOf(e) * 3 + "rgb".indexOf(c), a + i * step] as const)
}))
const signedOf = (v: number, n: number): number => (v << (32 - n)) >> (32 - n)
const half = new Uint16Array(1), halves = new Float16Array(half.buffer)
/** `out`: 16 puntos RGB, luz lineal. `minus`: con números negativos (SF16). */
export function bc6(b: Uint8Array, p: number, minus: boolean, out: Float32Array): void {
  const bits = new Bits(b, p), low = bits.take(2), code = low < 2 ? low : low | (bits.take(3) << 2), k = KINDS6.findIndex(([c]) => c === code)
  if (k < 0) return void out.fill(0)
  const [, base, rest] = KINDS6[k], ends = new Int32Array(12), two = k < 10
  for (const [n, bit] of PLACES[k]) ends[n] |= bits.take(1) << bit
  const part = two ? bits.take(5) : 0, wide = two ? 3 : 4, weights = WEIGHTS[wide], mask = 2 ** base - 1
  // Menos en dos clases, todos los extremos son lo que se apartan del primero
  const apart = k !== 9 && k !== 10
  for (let c = 0; c < 3; c++) {
    if (minus) ends[c] = signedOf(ends[c], base)
    for (let e = 1; e < (two ? 4 : 2); e++) {
      let v = ends[e * 3 + c]
      if (apart) v = (ends[c] + signedOf(v, rest[c])) & mask
      ends[e * 3 + c] = minus ? signedOf(v, base) : v
    }
  }
  // De los pocos bits que llevan a dieciséis
  for (let i = 0; i < 12; i++) {
    const v = ends[i], a = Math.abs(v)
    if (minus) { const w = base >= 16 ? a : a === 0 ? 0 : a >= 2 ** (base - 1) - 1 ? 0x7fff : ((a << 15) + 0x4000) >> (base - 1); ends[i] = v < 0 ? -w : w }
    else ends[i] = base >= 15 ? v : v === 0 ? 0 : v === mask ? 0xffff : ((v << 16) + 0x8000) >>> base
  }
  for (let i = 0; i < 16; i++) {
    const e = groupOf(two ? 2 : 1, part, i) * 6, w = weights[bits.take(wide - (isLast(two ? 2 : 1, part, i) ? 1 : 0))]
    for (let c = 0; c < 3; c++) {
      const v = (ends[e + c] * (64 - w) + ends[e + 3 + c] * w + 32) >> 6
      half[0] = minus ? (v < 0 ? 0x8000 | ((-v * 31) >> 5) : (v * 31) >> 5) : (v * 31) >> 6
      out[i * 3 + c] = halves[0]
    }
  }
}
