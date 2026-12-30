// TIFF: escribir y leer. Se escribe por tiras, comprimido sin pérdida (Deflate) y con la diferencia entre vecinos, en 8, 16 o 32 bits (estos, reales). Se
// leen además los comprimidos con LZW o PackBits, los de cuadros, los de grises, los de paleta y los de más de 4 GB.

import { deflateSync, inflateSync } from "../core/zip.ts"
import { KultureError } from "../core/errors.ts"
import { room, scratch, share } from "../side/pool.ts"

type Samples = Uint8Array | Uint16Array | Float32Array
export type Packing = "deflate" | "lzw" | "packbits" | "none"
/** Con qué número se dice cada una en el archivo. */
const PACKINGS: Record<Packing, number> = { none: 1, lzw: 5, deflate: 8, packbits: 32773 }
export type StripWork = { data: Samples; width: number; rows: number; channels: number; lines: number; out: Uint8Array; cap: number; sizes: Uint32Array; packing: Packing }
/** Las tiras [from, to), comprimidas cada una en su sitio. */
export function tiffStrips({ data, width, rows, channels, lines, out, cap, sizes, packing }: StripWork, from: number, to: number): void {
  const w = data.BYTES_PER_ELEMENT, n = width * channels, line = n * w
  for (let s = from; s < to; s++) {
    const y0 = s * lines, high = Math.min(lines, rows - y0), raw = new Uint8Array(line * high)
    if (packing === "none" || packing === "packbits") {
      // Tal cual: guardar la diferencia con el de al lado solo ayuda a los otros dos
      raw.set(new Uint8Array(data.buffer, data.byteOffset + y0 * line, line * high))
      const b = packing === "none" ? raw : repeats(raw, line)
      out.set(b, s * cap)
      sizes[s] = b.length
      continue
    }
    if (data instanceof Float32Array) {
      // Reales: los bytes de más peso primero, todos juntos, y la diferencia con el de antes (el predictor 3)
      const bytes = new Uint8Array(data.buffer, data.byteOffset + y0 * line, line * high)
      for (let y = 0; y < high; y++) {
        const a = y * line
        for (let i = 0; i < n; i++) for (let b = 0; b < 4; b++) raw[a + b * n + i] = bytes[a + i * 4 + 3 - b]
        for (let i = line - 1; i >= channels; i--) raw[a + i] -= raw[a + i - channels]
      }
    } else {
      const t = w === 1 ? raw : new Uint16Array(raw.buffer)
      for (let y = 0; y < high; y++) {
        const a = y * n, d = (y0 + y) * n
        for (let i = 0; i < channels; i++) t[a + i] = data[d + i]
        for (let i = channels; i < n; i++) t[a + i] = data[d + i] - data[d + i - channels]
      }
    }
    const b = packing === "lzw" ? tolzw(raw) : deflateSync(raw, { level: 5 })
    out.set(b, s * cap)
    sizes[s] = b.length
  }
}

/** Un TIFF que se escribe por franjas. `put` recibe los trozos seguidos; al acabar, `head` va al principio del archivo. */
/** PackBits, fila a fila: los bytes que se repiten, una vez y cuántas. */
function repeats(raw: Uint8Array, line: number): Uint8Array {
  const out = new Uint8Array(Math.ceil(raw.length * 1.5) + 2)
  let o = 0
  for (let y = 0; y < raw.length; y += line) for (let i = y, end = y + line; i < end; ) {
    let n = 1
    while (n < 128 && i + n < end && raw[i + n] === raw[i]) n++
    if (n > 2) { out[o++] = 257 - n; out[o++] = raw[i]; i += n; continue }
    // Dos iguales entre otros distintos no merecen cortar
    while (n < 128 && i + n < end && !(i + n + 2 < end && raw[i + n] === raw[i + n + 1] && raw[i + n] === raw[i + n + 2])) n++
    out[o++] = n - 1
    out.set(raw.subarray(i, i + n), o)
    o += n
    i += n
  }
  return out.subarray(0, o)
}
/** LZW a la manera de TIFF: los bits altos primero, y cada código un bit más ancho uno antes de que haga falta. */
function tolzw(raw: Uint8Array): Uint8Array {
  const out = new Uint8Array(Math.ceil(raw.length * 1.6) + 16), SIZE = 1 << 14, keys = new Int32Array(SIZE).fill(-1), codes = new Uint16Array(SIZE)
  let o = 0, acc = 0, have = 0, wide = 9, next = 258
  const put = (code: number): void => {
    acc = (acc << wide) | code
    have += wide
    while (have >= 8) { out[o++] = (acc >> (have - 8)) & 255; have -= 8 }
    acc &= (1 << have) - 1
  }
  put(256)
  let was = raw[0]
  for (let i = 1; i < raw.length; i++) {
    const key = (was << 8) | raw[i]
    let h = Math.imul(key, 0x9e3779b1) >>> 18
    while (keys[h] !== -1 && keys[h] !== key) h = (h + 1) & (SIZE - 1)
    if (keys[h] === key) { was = codes[h]; continue }
    put(was)
    keys[h] = key
    codes[h] = next++
    if (next === 4095) {
      put(256)
      keys.fill(-1)
      wide = 9
      next = 258
    } else if (next === (1 << wide)) wide++
    was = raw[i]
  }
  put(was)
  if (++next === (1 << wide) && wide < 12) wide++
  put(257)
  if (have) out[o++] = (acc << (8 - have)) & 255
  return out.subarray(0, o)
}

export class TiffWriter {
  private readonly width: number
  private readonly height: number
  private readonly channels: 3 | 4
  private readonly bits: 8 | 16 | 32
  private readonly put: (b: Buffer) => void
  private readonly offsets: number[] = []
  private readonly sizes: number[] = []
  private at: number
  /** Con más de 4 GB hacen falta direcciones de 64 bits (BigTIFF). */
  private readonly big: boolean
  readonly lines: number
  /** `alpha`: cómo va la opacidad: suelta ("loose", como en un PNG) o ya multiplicada ("tied", como en un EXR). */
  private readonly alpha: "loose" | "tied"
  private readonly note: string
  private readonly packing: Packing
  constructor(o: { width: number; height: number; channels: 3 | 4; bits: 8 | 16 | 32; alpha: "loose" | "tied"; note?: string; packing?: Packing }, put: (b: Buffer) => void) {
    this.width = o.width
    this.height = o.height
    this.channels = o.channels
    this.bits = o.bits
    this.alpha = o.alpha
    this.note = o.note ?? ""
    this.packing = o.packing ?? "deflate"
    this.put = put
    const line = (o.width * o.channels * o.bits) / 8
    this.big = line * o.height > 3.9e9
    this.lines = Math.max(1, Math.min(o.height, Math.ceil(262144 / line)))
    this.at = this.big ? 16 : 8
    put(Buffer.alloc(this.at))
  }
  /** Las filas siguientes: enteras por tiras (`lines`), menos al final. */
  add(data: Samples, rows: number): void {
    const { width, channels, lines } = this
    for (const b of scratch(() => {
      const n = Math.ceil(rows / lines), size = width * channels * data.BYTES_PER_ELEMENT * lines, cap = this.packing === "lzw" || this.packing === "packbits" ? Math.ceil(size * 1.6) + 16 : size + (size >> 9) + 128, out = room(Uint8Array, n * cap, false), sizes = room(Uint32Array, n, false)
      share("tiffStrips", tiffStrips, { data, width, rows, channels, lines, out, cap, sizes, packing: this.packing }, n, 1)
      return Array.from({ length: n }, (_, k) => Buffer.from(out.subarray(k * cap, k * cap + sizes[k])))
    })) {
      this.offsets.push(this.at)
      this.sizes.push(b.length)
      this.put(b)
      this.at += b.length
    }
  }
  /** Escribe el índice y devuelve la cabecera, que va en el sitio 0. */
  end(): Buffer {
    const { big, channels, bits, put } = this, tags: [number, number, readonly number[]][] = [], word = big ? 8 : 4, pad = this.at & 1
    if (pad) put(Buffer.alloc(1))
    const start = this.at + pad, text = Buffer.from(`${this.note}\0`, "latin1")
    tags.push([256, 4, [this.width]], [257, 4, [this.height]], [258, 3, Array(channels).fill(bits)], [259, 3, [PACKINGS[this.packing]]], [262, 3, [2]])
    if (this.note) tags.push([270, 2, [...text]])
    tags.push([273, big ? 16 : 4, this.offsets], [274, 3, [1]], [277, 3, [channels]], [278, 4, [this.lines]], [279, big ? 16 : 4, this.sizes], [282, 5, [72, 1]], [283, 5, [72, 1]], [284, 3, [1]], [296, 3, [2]], [305, 2, [...Buffer.from("Kulture\0")]], [317, 3, [this.packing === "none" || this.packing === "packbits" ? 1 : bits === 32 ? 3 : 2]])
    if (channels === 4) tags.push([338, 3, [this.alpha === "tied" ? 1 : 2]])
    tags.push([339, 3, Array(channels).fill(bits === 32 ? 3 : 1)])
    const size = { 2: 1, 3: 2, 4: 4, 5: 4, 16: 8 } as Record<number, number>, each = big ? 20 : 12, index = Buffer.alloc((big ? 8 : 2) + tags.length * each + word), far: Buffer[] = []
    let next = start + index.length, o = big ? 8 : 2
    if (big) index.writeBigUInt64LE(BigInt(tags.length))
    else index.writeUInt16LE(tags.length)
    for (const [tag, type, v] of tags) {
      const w = size[type], data = Buffer.alloc(Math.max(word, v.length * w)), count = type === 5 ? v.length / 2 : v.length
      v.forEach((x, i) => (w === 1 ? data.writeUInt8(x, i) : w === 2 ? data.writeUInt16LE(x, i * 2) : w === 4 ? data.writeUInt32LE(x, i * 4) : data.writeBigUInt64LE(BigInt(x), i * 8)))
      index.writeUInt16LE(tag, o)
      index.writeUInt16LE(type, o + 2)
      if (big) index.writeBigUInt64LE(BigInt(count), o + 4)
      else index.writeUInt32LE(count, o + 4)
      if (v.length * w <= word) data.copy(index, o + 4 + word, 0, word)
      else {
        if (big) index.writeBigUInt64LE(BigInt(next), o + 12)
        else index.writeUInt32LE(next, o + 8)
        const even = data.length & 1 ? Buffer.concat([data, Buffer.alloc(1)]) : data
        far.push(even)
        next += even.length
      }
      o += each
    }
    put(index)
    for (const b of far) put(b)
    const head = Buffer.alloc(big ? 16 : 8)
    head.write("II", 0, "latin1")
    head.writeUInt16LE(big ? 43 : 42, 2)
    if (big) (head.writeUInt16LE(8, 4), head.writeBigUInt64LE(BigInt(start), 8))
    else head.writeUInt32LE(start, 4)
    return head
  }
}

// ------------------------------------------------------------------ leer

/** Lo leído: filas de arriba abajo. `linear`: son reales, luz sin curva. */
export type TiffRead = { width: number; height: number; channels: 1 | 2 | 3 | 4; bits: 8 | 16 | 32; data: Samples }
const bad = (file: string, why: string): never => {
  throw new KultureError("bad_image", `No se puede leer "${file}": ${why}.`, { hint: "De los TIFF se leen los de gris, color o paleta, de 8, 16 o 32 bits, sin comprimir o con LZW, Deflate o PackBits." })
}
export const isTIFF = (b: Uint8Array): boolean => b.length > 8 && ((b[0] === 0x49 && b[1] === 0x49 && (b[2] === 42 || b[2] === 43) && b[3] === 0) || (b[0] === 0x4d && b[1] === 0x4d && b[2] === 0 && (b[3] === 42 || b[3] === 43)))

function lzw(b: Uint8Array, size: number): Uint8Array {
  const out = new Uint8Array(size), from = new Int32Array(4097), length = new Int32Array(4097)
  let o = 0, acc = 0, have = 0, wide = 9, next = 258, was = -1, i = 0
  while (o < size) {
    while (have < wide) {
      if (i >= b.length) return out
      acc = ((acc << 8) | b[i++]) & 0xffffff
      have += 8
    }
    const code = (acc >> (have - wide)) & ((1 << wide) - 1)
    have -= wide
    if (code === 257) break
    if (code === 256) {
      wide = 9
      next = 258
      was = -1
      continue
    }
    const at = o
    // Lo de antes con una letra más, la primera de lo que viene: está ya escrito seguido. Puede ser esa misma la que se pide ahora
    if (was >= 0 && next < 4096) {
      from[next] = was
      length[next++] = at - was + 1
    }
    if (code < 256) out[o++] = code
    else if (code < next && was >= 0) for (let k = 0, p = from[code], l = length[code]; k < l && o < size; k++) out[o++] = out[p + k]
    else break
    was = at
    // La siguiente ya se escribe contando la que va a nacer con ella
    wide = next >= 2047 ? 12 : next >= 1023 ? 11 : next >= 511 ? 10 : 9
  }
  return out
}
function packbits(b: Uint8Array, size: number): Uint8Array {
  const out = new Uint8Array(size)
  for (let i = 0, o = 0; i < b.length && o < size; ) {
    const n = (b[i++] << 24) >> 24
    if (n >= 0) (out.set(b.subarray(i, i + Math.min(n + 1, size - o)), o), (o += n + 1), (i += n + 1))
    else if (n !== -128) out.fill(b[i++], o, (o += 1 - n))
  }
  return out
}

export function readTIFF(bytes: Uint8Array, file = "imagen.tif"): TiffRead {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), le = bytes[0] === 0x49, big = v.getUint16(2, le) === 43, end = bytes.length
  const wide = (o: number): number => (o + 8 <= end ? Number(v.getBigUint64(o, le)) : bad(file, "está cortado"))
  let at = big ? wide(8) : v.getUint32(4, le)
  const tags = new Map<number, number[]>()
  if (at + 2 > end) bad(file, "está cortado")
  const count = big ? wide(at) : v.getUint16(at, le)
  at += big ? 8 : 2
  if (count > 4096 || at + count * (big ? 20 : 12) > end) bad(file, "está cortado")
  for (let i = 0; i < count; i++, at += big ? 20 : 12) {
    const tag = v.getUint16(at, le), type = v.getUint16(at + 2, le), n = big ? wide(at + 4) : v.getUint32(at + 4, le), w = ({ 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 11: 4, 12: 8, 13: 4, 16: 8, 17: 8, 18: 8 } as Record<number, number>)[type]
    // Solo interesa lo que dice cómo es la imagen
    if (!w || ![256, 257, 258, 259, 262, 273, 274, 277, 278, 279, 284, 317, 320, 322, 323, 324, 325, 338, 339].includes(tag)) continue
    const room_ = big ? 8 : 4, from = n * w <= room_ ? at + (big ? 12 : 8) : big ? wide(at + 12) : v.getUint32(at + 8, le)
    if (from + n * w > end) bad(file, "está cortado")
    tags.set(tag, Array.from({ length: n }, (_, k) => (w === 1 ? bytes[from + k] : w === 2 ? v.getUint16(from + k * 2, le) : type === 11 ? v.getFloat32(from + k * 4, le) : w === 4 ? v.getUint32(from + k * 4, le) : wide(from + k * 8))))
  }
  const one = (tag: number, or: number): number => tags.get(tag)?.[0] ?? or
  const width = one(256, 0), height = one(257, 0), spp = one(277, 1), depth = one(258, 1), packing = one(259, 1), kind = one(262, 1), predictor = one(317, 1), format = one(339, 1), apart = one(284, 1) === 2, tiled = tags.has(322)
  if (!(width > 0 && height > 0 && width * height <= 1 << 28)) bad(file, `mide ${width} × ${height}`)
  if (![1, 8, 16, 32].includes(depth) || (depth === 32 && format !== 3) || spp > 8 || (depth === 1 && (spp > 1 || kind > 1))) bad(file, `guarda ${spp} canales de ${depth} bits${format === 2 ? " con signo" : ""}`)
  if (![1, 5, 8, 32946, 32773].includes(packing)) bad(file, `usa una compresión que aquí no se conoce (la ${packing})`)
  if (kind > 3) bad(file, kind === 5 ? "va en cuatro tintas" : kind === 6 ? "va en YCbCr" : `usa un modo de color que aquí no se conoce (el ${kind})`)
  const bw = tiled ? one(322, width) : width, bh = tiled ? one(323, height) : Math.min(height, one(278, height)), starts = tags.get(tiled ? 324 : 273) ?? bad(file, "le falta la imagen"), sizes = tags.get(tiled ? 325 : 279) ?? [], across = Math.ceil(width / bw), down = Math.ceil(height / bh), planes = apart ? spp : 1, per = apart ? 1 : spp
  if (!(bw > 0 && bh > 0) || starts.length < across * down * planes) bad(file, "está dañado")
  const real = depth === 32 || format === 3, w = depth === 1 ? 1 : depth / 8, all = real ? new Float32Array(width * height * spp) : depth === 16 ? new Uint16Array(width * height * spp) : new Uint8Array(width * height * spp), line = depth === 1 ? Math.ceil(bw / 8) : bw * per * w
  for (let p = 0; p < planes; p++)
    for (let k = 0; k < across * down; k++) {
      const n = p * across * down + k, x0 = (k % across) * bw, y0 = Math.floor(k / across) * bh, rows = tiled ? bh : Math.min(bh, height - y0), size = line * rows, from = starts[n], packed = bytes.subarray(from, from + (sizes[n] ?? size))
      if (from + packed.length > end || !packed.length) bad(file, "está cortado")
      let raw: Uint8Array
      try {
        raw = packing === 1 ? new Uint8Array(packed) : packing === 5 ? lzw(packed, size) : packing === 32773 ? packbits(packed, size) : new Uint8Array(inflateSync(packed))
      } catch {
        return bad(file, "está dañado")
      }
      if (raw.length < size) bad(file, "está cortado")
      const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength)
      for (let y = 0; y < rows; y++) {
        const a = y * line, ny = y0 + y
        if (ny >= height) break
        if (predictor === 3 && real) {
          for (let i = per; i < line; i++) raw[a + i] += raw[a + i - per]
          // De vuelta a su sitio: cada número, con sus bytes seguidos, el de más peso primero
          const t = raw.slice(a, a + line), m = bw * per
          for (let i = 0; i < m; i++) for (let b = 0; b < w; b++) raw[a + i * w + b] = t[b * m + i]
        } else if (predictor === 2 && w === 1) for (let i = per; i < line; i++) raw[a + i] += raw[a + i - per]
        const little = predictor === 3 && real ? false : le
        let last: number[] | null = predictor === 2 && w === 2 ? Array(per).fill(0) : null
        for (let x = 0; x < bw; x++) {
          const nx = x0 + x
          if (nx >= width && !last) break
          for (let c = 0; c < per; c++) {
            const o = a + (x * per + c) * w, to = (ny * width + nx) * spp + (apart ? p : c)
            let q = depth === 1 ? ((raw[a + (x >> 3)] >> (7 - (x & 7))) & 1) * 255 : w === 1 ? raw[o] : w === 2 ? (real ? view.getFloat16(o, little) : view.getUint16(o, little)) : view.getFloat32(o, little)
            if (last) q = last[c] = (last[c] + q) & 65535
            if (nx < width) all[to] = q
          }
        }
        last = null
      }
    }
  const n = width * height, top = real ? 1 : depth === 16 ? 65535 : 255
  if (kind === 0) for (let i = 0; i < n; i++) all[i * spp] = top - all[i * spp]
  if (kind === 3) {
    const map = tags.get(320) ?? bad(file, "le falta la paleta"), m = map.length / 3, out = new Uint8Array(n * 3)
    for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) out[i * 3 + c] = map[c * m + all[i * spp]] >> 8
    return { width, height, channels: 3, bits: 8, data: out }
  }
  // De más canales, los que se entienden; una opacidad ya multiplicada se deshace, menos en los reales, que es luz
  const color = kind === 2 ? 3 : 1, extra = tags.get(338)?.[0], alpha = spp > color && extra !== 0, channels = (color + (alpha ? 1 : 0)) as 1 | 2 | 3 | 4
  if (alpha && extra === 1 && !real) for (let i = 0; i < n; i++) { const a = all[i * spp + color]; if (a && a < top) for (let c = 0; c < color; c++) all[i * spp + c] = Math.min(top, Math.round((all[i * spp + c] * top) / a)) }
  let data: Samples = all
  if (channels !== spp) {
    data = new (all.constructor as { new (n: number): Samples })(n * channels)
    for (let i = 0; i < n; i++) for (let c = 0; c < channels; c++) data[i * channels + c] = all[i * spp + c]
  }
  return { width, height, channels, bits: real ? 32 : depth === 16 ? 16 : 8, data }
}
