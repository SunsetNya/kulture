// Leer WebP: las que guardan todo (VP8L), las que comprimen como un vídeo (VP8, RFC 6386) y su opacidad aparte; de una animada, su primer fotograma. Da
// los mismos números que el lector de Google (test/formatos-imagen.test.ts). Aquí, el envoltorio y lo que va sin pérdida; lo otro, en vp8.ts.

import { NEAR } from "./webp-tables.ts"
import { readVP8 } from "./vp8.ts"

const le24 = (b: Uint8Array, o: number): number => b[o] | (b[o + 1] << 8) | (b[o + 2] << 16)
const le32 = (b: Uint8Array, o: number): number => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0

type Piece = { type: string; at: number; to: number }
function pieces(b: Uint8Array, at: number, to: number): Piece[] {
  const out: Piece[] = []
  for (let o = at; o + 8 <= to; ) {
    const size = le32(b, o + 4), end = Math.min(to, o + 8 + size)
    out.push({ type: String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]), at: o + 8, to: end })
    o = o + 8 + size + (size & 1)
  }
  return out
}
/** RGBA de 8 bits, sin premultiplicar. `alpha`: si algo de ella no tapa del todo. */
export type Drawn = { width: number; height: number; px: Uint8Array; alpha: boolean }
/** `most`: puntos que se aceptan. */
export function readWebP(b: Uint8Array, most: number): Drawn {
  const all = pieces(b, 12, Math.min(b.length, le32(b, 4) + 8)), head = all.find((p) => p.type === "VP8X"), first = all.find((p) => p.type === "ANMF")
  if (!first) return still(b, all, most)
  // Una animada: su primer fotograma, en su sitio
  if (!head) throw new Error("le falta la cabecera")
  const width = le24(b, head.at + 4) + 1, height = le24(b, head.at + 7) + 1
  if (width * height > most) throw new Error(`mide ${width} × ${height}, demasiado`)
  const one = still(b, pieces(b, first.at + 16, first.to), most), x0 = le24(b, first.at) * 2, y0 = le24(b, first.at + 3) * 2
  if (one.width === width && one.height === height) return one
  const px = new Uint8Array(width * height * 4)
  for (let y = 0; y < one.height && y0 + y < height; y++) px.set(one.px.subarray(y * one.width * 4, (y * one.width + Math.min(one.width, width - x0)) * 4), ((y0 + y) * width + x0) * 4)
  return { width, height, px, alpha: true }
}
function still(b: Uint8Array, all: readonly Piece[], most: number): Drawn {
  const whole = all.find((p) => p.type === "VP8L")
  if (whole) {
    if (b[whole.at] !== 0x2f) throw new Error("le falta la cabecera")
    const bits = new Bits(b, whole.at + 1, whole.to), width = bits.take(14) + 1, height = bits.take(14) + 1, alpha = bits.take(1) === 1
    if (bits.take(3)) throw new Error("es de una versión que no se conoce")
    if (width * height > most) throw new Error(`mide ${width} × ${height}, demasiado`)
    const argb = pixels(bits, width, height), px = new Uint8Array(argb.length * 4)
    for (let i = 0, o = 0; i < argb.length; i++, o += 4) {
      const v = argb[i]
      px[o] = v >>> 16
      px[o + 1] = v >>> 8
      px[o + 2] = v
      px[o + 3] = alpha ? v >>> 24 : 255
    }
    return { width, height, px, alpha }
  }
  const lossy = all.find((p) => p.type === "VP8 ")
  if (!lossy) throw new Error("no lleva ninguna imagen")
  const image = readVP8(b.subarray(lossy.at, lossy.to), most), veil = all.find((p) => p.type === "ALPH")
  if (veil) opacity(b.subarray(veil.at, veil.to), image)
  return { ...image, alpha: !!veil }
}

/** La opacidad de una con pérdida, que va aparte y entera. */
function opacity(b: Uint8Array, { width: w, height: h, px }: { width: number; height: number; px: Uint8Array }): void {
  const how = b[0] & 3, filter = (b[0] >> 2) & 3, n = w * h
  if (how > 1) throw new Error("la opacidad va de una manera que no se conoce")
  const flat = how ? pixels(new Bits(b, 1, b.length), w, h) : null, a = new Uint8Array(n)
  if (!flat && b.length < 1 + n) throw new Error("está cortado")
  for (let y = 0, i = 0; y < h; y++)
    for (let x = 0; x < w; x++, i++) {
      const left = x ? a[i - 1] : 0, up = y ? a[i - w] : 0, c = x && y ? a[i - w - 1] : 0
      // Lo que se adivina por los de al lado
      const guess = !filter || !i ? 0 : filter === 1 ? (x ? left : up) : filter === 2 ? (y ? up : left) : !y ? left : !x ? up : Math.max(0, Math.min(255, left + up - c))
      px[i * 4 + 3] = a[i] = (flat ? (flat[i] >>> 8) & 255 : b[1 + i]) + guess
    }
}

// ------------------------------------------------------------------ sin pérdida

/** Los bits de un trozo, empezando por el de menos peso. */
class Bits {
  private readonly b: Uint8Array
  private at: number
  private readonly to: number
  private acc = 0
  private have = 0
  constructor(b: Uint8Array, at: number, to: number) {
    this.b = b
    this.at = at
    this.to = to
  }
  /** Que haya 16 por lo menos; pasado el final, ceros, y a los pocos bytes, que está cortado. */
  private fill(): void {
    while (this.have <= 24) {
      if (this.at < this.to) this.acc |= this.b[this.at] << this.have
      else if (this.at > this.to + 16) throw new Error("está cortado")
      this.at++
      this.have += 8
    }
  }
  take(n: number): number {
    if (n > 16) return this.take(16) | (this.take(n - 16) << 16)
    if (this.have < n) this.fill()
    const v = this.acc & ((1 << n) - 1)
    this.acc >>>= n
    this.have -= n
    return v
  }
  /** Un símbolo de un árbol. */
  symbol(t: Tree): number {
    if (t.only >= 0) return t.only
    if (this.have < 16) this.fill()
    let e = t.table[this.acc & 1023]
    if (e & 0x80000000) {
      // De los largos: a la segunda tabla
      e = t.table[((e >>> 4) & 0x7ffffff) + ((this.acc >>> 10) & ((1 << (e & 15)) - 1))]
      this.acc >>>= 10
      this.have -= 10
    }
    const n = e & 15
    this.acc >>>= n
    this.have -= n
    return e >>> 4
  }
}
/** Un código de largos distintos. `table`: por los 10 bits que vienen, símbolo × 16 + largo; o, con el bit alto, dónde sigue y cuántos bits más se miran. */
type Tree = { only: number; table: Int32Array }
const flip = (v: number, n: number): number => { let r = 0; for (let i = 0; i < n; i++) r |= ((v >> i) & 1) << (n - 1 - i); return r }
function treeOf(lengths: Uint8Array): Tree {
  const count = new Int32Array(17)
  let used = 0, last = 0
  for (let s = 0; s < lengths.length; s++) if (lengths[s]) (count[lengths[s]]++, used++, (last = s))
  if (used <= 1) return { only: last, table: new Int32Array(0) }
  const next = new Int32Array(17)
  let code = 0, room = 0
  for (let n = 1; n <= 15; n++) {
    code = (code + count[n - 1]) << 1
    next[n] = code
    room += count[n] << (15 - n)
  }
  if (room !== 1 << 15) throw new Error("está dañado")
  // Los largos se reparten por sus diez primeros bits: cuántos más hacen falta en cada caso
  const codes = new Int32Array(lengths.length), more = new Uint8Array(1024)
  for (let s = 0; s < lengths.length; s++) {
    const n = lengths[s]
    if (!n) continue
    codes[s] = flip(next[n]++, n)
    if (n > 10) more[codes[s] & 1023] = Math.max(more[codes[s] & 1023], n - 10)
  }
  let size = 1024
  const at = new Int32Array(1024)
  for (let i = 0; i < 1024; i++) if (more[i]) (at[i] = size), (size += 1 << more[i])
  const table = new Int32Array(size)
  for (let i = 0; i < 1024; i++) if (more[i]) table[i] = 0x80000000 | (at[i] << 4) | more[i]
  for (let s = 0; s < lengths.length; s++) {
    const n = lengths[s], c = codes[s]
    if (!n) continue
    if (n <= 10) for (let i = c; i < 1024; i += 1 << n) table[i] = (s << 4) | n
    else for (let i = c >> 10, k = c & 1023; i < 1 << more[k]; i += 1 << (n - 10)) table[at[k] + i] = (s << 4) | (n - 10)
  }
  return { only: -1, table }
}
const ORDER = [17, 18, 0, 1, 2, 3, 4, 5, 16, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]
function readTree(bits: Bits, size: number): Tree {
  const lengths = new Uint8Array(size)
  if (bits.take(1)) {
    // Uno o dos símbolos, dichos tal cual
    const two = bits.take(1), a = bits.take(bits.take(1) ? 8 : 1), b = two ? bits.take(8) : a
    if (a >= size || b >= size) throw new Error("está dañado")
    lengths[a] = lengths[b] = 1
    return treeOf(lengths)
  }
  const small = new Uint8Array(19)
  for (let i = 0, n = 4 + bits.take(4); i < n; i++) small[ORDER[i]] = bits.take(3)
  const t = treeOf(small)
  let left = bits.take(1) ? 2 + bits.take(2 + 2 * bits.take(3)) : size
  for (let s = 0, was = 8; s < size && left-- > 0; ) {
    const v = bits.symbol(t)
    if (v < 16) {
      lengths[s++] = v
      if (v) was = v
      continue
    }
    const n = v === 16 ? 3 + bits.take(2) : v === 17 ? 3 + bits.take(3) : 11 + bits.take(7)
    if (s + n > size) throw new Error("está dañado")
    if (v === 16) lengths.fill(was, s, s + n)
    s += n
  }
  return treeOf(lengths)
}
/** Lo que mide un salto o un trozo repetido. */
function span(bits: Bits, symbol: number): number {
  if (symbol < 4) return symbol + 1
  const extra = (symbol - 2) >> 1
  return ((2 + (symbol & 1)) << extra) + bits.take(extra) + 1
}

/** Una tanda de puntos ARGB. `main`: la imagen de verdad, que puede llevar varios juegos de árboles repartidos por zonas. */
function plane(bits: Bits, w: number, h: number, main: boolean): Uint32Array {
  const cacheBits = bits.take(1) ? bits.take(4) : 0
  if (cacheBits > 11) throw new Error("está dañado")
  let zones: Uint32Array | null = null, zoneBits = 0, zoneW = 0, groups = 1
  if (main && bits.take(1)) {
    zoneBits = bits.take(3) + 2
    zoneW = (w + (1 << zoneBits) - 1) >> zoneBits
    zones = plane(bits, zoneW, (h + (1 << zoneBits) - 1) >> zoneBits, false)
    for (let i = 0; i < zones.length; i++) groups = Math.max(groups, (zones[i] = (zones[i] >>> 8) & 0xffff) + 1)
  }
  const sizes = [256 + 24 + (cacheBits ? 1 << cacheBits : 0), 256, 256, 256, 40], trees: Tree[] = []
  for (let g = 0; g < groups; g++) for (const s of sizes) trees.push(readTree(bits, s))
  const n = w * h, out = new Uint32Array(n), cache = cacheBits ? new Uint32Array(1 << cacheBits) : null, shift = 32 - cacheBits, mask = (1 << zoneBits) - 1
  let G = trees[0], R = trees[1], B = trees[2], A = trees[3], D = trees[4], kept = 0
  const keep = (to: number): void => { for (; kept < to; kept++) cache![Math.imul(0x1e35a7bd, out[kept]) >>> shift] = out[kept] }
  for (let i = 0, x = 0, y = 0; i < n; ) {
    if (zones && (!(x & mask) || !i)) {
      const g = zones[(y >> zoneBits) * zoneW + (x >> zoneBits)] * 5
      ;[G, R, B, A, D] = [trees[g], trees[g + 1], trees[g + 2], trees[g + 3], trees[g + 4]]
    }
    const s = bits.symbol(G)
    if (s < 256) {
      const r = bits.symbol(R), b = bits.symbol(B)
      out[i++] = (bits.symbol(A) << 24) | (r << 16) | (s << 8) | b
      if (++x === w) (x = 0), y++
      continue
    }
    if (s >= 280) {
      // Uno de los que han salido hace poco
      keep(i)
      out[i++] = cache![s - 280]
      if (++x === w) (x = 0), y++
      continue
    }
    const len = span(bits, s - 256), far = span(bits, bits.symbol(D)), back = far > 120 ? far - 120 : Math.max(1, NEAR[far * 2 - 2] + NEAR[far * 2 - 1] * w)
    if (back > i || i + len > n) throw new Error("está dañado")
    if (back >= len) out.copyWithin(i, i - back, i - back + len)
    else for (let k = 0; k < len; k++) out[i + k] = out[i + k - back]
    i += len
    x += len
    while (x >= w) (x -= w), y++
    // Al caer en medio de una zona hay que saber cuál es
    if (zones && i < n && x & mask) {
      const g = zones[(y >> zoneBits) * zoneW + (x >> zoneBits)] * 5
      ;[G, R, B, A, D] = [trees[g], trees[g + 1], trees[g + 2], trees[g + 3], trees[g + 4]]
    }
  }
  return out
}

const half = (a: number, b: number): number => (((a ^ b) & 0xfefefefe) >>> 1) + (a & b)
const clip = (v: number): number => (v < 0 ? 0 : v > 255 ? 255 : v)
/** Los cuatro colores a la vez, sin que uno le pase nada al siguiente. */
const plus = (a: number, b: number): number => ((((a & 0xff00ff00) >>> 0) + ((b & 0xff00ff00) >>> 0)) & 0xff00ff00) | (((a & 0xff00ff) + (b & 0xff00ff)) & 0xff00ff)
function select(L: number, T: number, C: number): number {
  let d = 0
  for (let s = 0; s < 32; s += 8) {
    const l = (L >>> s) & 255, t = (T >>> s) & 255, c = (C >>> s) & 255
    d += Math.abs(t - c) - Math.abs(l - c)
  }
  return d < 0 ? L : T
}
function full(L: number, T: number, C: number): number {
  let v = 0
  for (let s = 0; s < 32; s += 8) v |= clip(((L >>> s) & 255) + ((T >>> s) & 255) - ((C >>> s) & 255)) << s
  return v
}
function middle(a: number, C: number): number {
  let v = 0
  for (let s = 0; s < 32; s += 8) {
    const x = (a >>> s) & 255
    v |= clip(x + Math.trunc((x - ((C >>> s) & 255)) / 2)) << s
  }
  return v
}
/** Lo que se adivina de un punto por los de alrededor: izquierda, arriba, arriba a la derecha y arriba a la izquierda. */
export function guess(mode: number, L: number, T: number, R: number, C: number): number {
  switch (mode) {
    case 1: return L
    case 2: return T
    case 3: return R
    case 4: return C
    case 5: return half(half(L, R), T)
    case 6: return half(L, C)
    case 7: return half(L, T)
    case 8: return half(C, T)
    case 9: return half(T, R)
    case 10: return half(half(L, C), half(T, R))
    case 11: return select(L, T, C)
    case 12: return full(L, T, C)
    case 13: return middle(half(L, T), C)
    default: return 0xff000000
  }
}
const small = (v: number): number => (v << 24) >> 24

/** Una imagen sin pérdida, con sus arreglos deshechos. */
function pixels(bits: Bits, w: number, h: number): Uint32Array {
  const undo: ((p: Uint32Array) => Uint32Array)[] = [], seen = new Set<number>()
  let wide = w
  while (bits.take(1)) {
    const kind = bits.take(2)
    if (seen.has(kind)) throw new Error("está dañado")
    seen.add(kind)
    if (kind === 2) undo.push((p) => { for (let i = 0; i < p.length; i++) { const v = p[i], g = (v >>> 8) & 255; p[i] = (v & 0xff00ff00) | (((v & 0xff00ff) + ((g << 16) | g)) & 0xff00ff) } return p })
    else if (kind === 3) {
      // Una paleta, y con pocos colores, varios puntos en cada uno
      const size = bits.take(8) + 1, table = plane(bits, size, 1, false), pack = size <= 2 ? 3 : size <= 4 ? 2 : size <= 16 ? 1 : 0, own = wide, narrow = (own + (1 << pack) - 1) >> pack
      for (let i = 1; i < size; i++) table[i] = plus(table[i], table[i - 1])
      wide = narrow
      undo.push((p) => {
        const out = pack ? new Uint32Array(own * h) : p, per = (1 << pack) - 1, each = 8 >> pack, mask = (1 << each) - 1
        for (let y = 0; y < h; y++) for (let x = 0, o = y * own; x < own; x++, o++) out[o] = table[(p[y * narrow + (x >> pack)] >>> (8 + (x & per) * each)) & mask] ?? 0
        return out
      })
    } else {
      const size = bits.take(3) + 2, own = wide, cols = (own + (1 << size) - 1) >> size, map = plane(bits, cols, (h + (1 << size) - 1) >> size, false)
      if (kind === 1) undo.push((p) => {
        for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < own; x++, i++) {
          const m = map[(y >> size) * cols + (x >> size)], v = p[i], g = small(v >>> 8), r = ((v >>> 16) + ((small(m) * g) >> 5)) & 255, b = ((v & 255) + ((small(m >>> 8) * g) >> 5) + ((small(m >>> 16) * small(r)) >> 5)) & 255
          p[i] = (v & 0xff00ff00) | (r << 16) | b
        }
        return p
      })
      else undo.push((p) => {
        p[0] = plus(p[0], 0xff000000)
        for (let x = 1; x < own; x++) p[x] = plus(p[x], p[x - 1])
        for (let y = 1, i = own; y < h; y++) {
          p[i] = plus(p[i], p[i - own])
          i++
          for (let x = 1; x < own; x++, i++) p[i] = plus(p[i], guess((map[(y >> size) * cols + (x >> size)] >>> 8) & 15, p[i - 1], p[i - own], p[i - own + 1], p[i - own - 1]))
        }
        return p
      })
    }
  }
  let p = plane(bits, wide, h, true)
  for (const f of undo.reverse()) p = f(p)
  return p
}
