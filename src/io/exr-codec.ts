// Cómo se aprieta un bloque de líneas de un OpenEXR, y cómo se abre. Lo hacen los hilos del corro (side/kernels.ts), que lo cargan la primera vez que hace falta.

import { constants, deflateSync, inflateSync } from "../core/zip.ts"
import { dwa, undwa } from "./exr-dwa.ts"
import { pack, unpack, waveIn, waveOut } from "./exr-piz.ts"

export const HALF = 1, FLOAT = 2, UINT = 0
/** Un canal: dónde están sus números en `data` (el primero y cada cuántos), y cómo se guardan. */
export type Plane = { data: Float32Array | Float16Array | Uint32Array; at: number; step: number; type: 0 | 1 | 2; /** Por cuánto se multiplican al guardarlos. */ times: number; /** Cómo se llama: DWA trata aparte el color. */ name?: string }
/** Compresiones, con el número que llevan en el archivo y las líneas que van en cada bloque. */
export const CODECS = { none: [0, 1], rle: [1, 1], zips: [2, 1], zip: [3, 16], piz: [4, 32], pxr24: [5, 16], b44: [6, 32], b44a: [7, 32], dwaa: [8, 32], dwab: [9, 256] } as const
export type Codec = keyof typeof CODECS

const TOP = 65504, { Z_RLE } = constants
/** Reales a mitades: lo que no cabe se queda en el tope, que un infinito estropea lo que se haga después. */
function halves(p: Plane, from: number, n: number, out: Float16Array): void {
  const { data, step, times } = p
  // Ya vienen en mitades (los pases que ha recogido la tarjeta)
  if (step === 1 && times === 1 && data instanceof Float16Array) return out.set(data.subarray(p.at + from, p.at + from + n))
  for (let i = 0, k = p.at + from * step; i < n; i++, k += step) {
    const x = data[k] * times
    out[i] = x > TOP ? TOP : x < -TOP ? -TOP : x
  }
}

/** Cada byte, al lado del que ocupa su mismo sitio en los números vecinos, y la diferencia con el de antes: así comprime zlib. */
function shuffled(b: Uint8Array, n: number): Uint8Array {
  const t = new Uint8Array(n), half = (n + 1) >> 1
  let was = b[0] + 128
  for (let i = 0, k = 0; i < n; i += 2, k++) {
    const v = b[i]
    t[k] = v - was + 128
    was = v
  }
  for (let i = 1, k = half; i < n; i += 2, k++) {
    const v = b[i]
    t[k] = v - was + 128
    was = v
  }
  t[0] = b[0]
  return t
}
function gathered(t: Uint8Array, n: number): Uint8Array {
  const b = new Uint8Array(n), half = (n + 1) >> 1
  for (let i = 1; i < n; i++) t[i] = t[i] + t[i - 1] - 128
  for (let i = 0, k = 0; i < n; i += 2, k++) b[i] = t[k]
  for (let i = 1, k = half; i < n; i += 2, k++) b[i] = t[k]
  return b
}
function runs(b: Uint8Array, n: number): Uint8Array {
  const out = new Uint8Array(n + (n >> 6) + 8)
  let o = 0
  for (let i = 0; i < n; ) {
    let j = i + 1
    while (j < n && b[j] === b[i] && j - i < 128) j++
    if (j - i >= 3) {
      out[o++] = j - i - 1
      out[o++] = b[i]
      i = j
      continue
    }
    // Lo que no se repite, seguido
    j = i
    while (j < n && j - i < 127 && !(j + 2 < n && b[j] === b[j + 1] && b[j] === b[j + 2])) j++
    out[o++] = -(j - i)
    out.set(b.subarray(i, j), o)
    o += j - i
    i = j
  }
  return out.subarray(0, o)
}
function unrun(b: Uint8Array, n: number): Uint8Array | null {
  const out = new Uint8Array(n)
  let o = 0
  for (let i = 0; i < b.length; ) {
    const c = (b[i++] << 24) >> 24
    if (c < 0) {
      if (o - c > n || i - c > b.length) return null
      out.set(b.subarray(i, i - c), o)
      o -= c
      i -= c
    } else {
      if (o + c + 1 > n) return null
      out.fill(b[i++], o, (o += c + 1))
    }
  }
  return o === n ? out : null
}

/** Las líneas [y0, y1) tal como van sin comprimir: línea a línea, y en cada una los canales seguidos. */
function plain(planes: readonly Plane[], width: number, y0: number, y1: number, size: number): Uint8Array {
  const out = new Uint8Array(size), row16 = new Float16Array(width), bytes16 = new Uint8Array(row16.buffer), row32 = new Uint32Array(width), real = new Float32Array(row32.buffer), bytes32 = new Uint8Array(row32.buffer)
  let o = 0
  for (let y = y0; y < y1; y++)
    for (const p of planes) {
      if (p.type === HALF) {
        halves(p, y * width, width, row16)
        out.set(bytes16, o)
        o += width * 2
        continue
      }
      const to = p.type === FLOAT ? real : row32
      if (p.step === 1 && p.times === 1 && p.type === FLOAT && p.data instanceof Float32Array) real.set(p.data.subarray(p.at + y * width, p.at + (y + 1) * width))
      else for (let i = 0, k = p.at + y * width * p.step; i < width; i++, k += p.step) to[i] = p.data[k] * p.times
      out.set(bytes32, o)
      o += width * 4
    }
  return out
}

function piz(planes: readonly Plane[], width: number, y0: number, y1: number, size: number): Uint8Array | null {
  const rows = y1 - y0, n = size >> 1, d = new Uint16Array(n), half = new Float16Array(d.buffer), starts: number[] = [], one = new Uint32Array(1), oneF = new Float32Array(one.buffer)
  let at = 0
  for (const p of planes) {
    starts.push(at)
    if (p.type === HALF) {
      halves(p, y0 * width, width * rows, half.subarray(at, at + width * rows))
      at += width * rows
    } else {
      for (let i = 0, k = p.at + y0 * width * p.step; i < width * rows; i++, k += p.step) {
        if (p.type === FLOAT) oneF[0] = p.data[k] * p.times
        else one[0] = p.data[k]
        d[at++] = one[0]
        d[at++] = one[0] >>> 16
      }
    }
  }
  // Qué números salen: se cambian por su puesto entre ellos, que son menos
  const seen = new Uint8Array(8192), place = new Uint16Array(65536)
  for (let i = 0; i < n; i++) seen[d[i] >> 3] |= 1 << (d[i] & 7)
  seen[0] &= ~1
  let lo = 8191, hi = 0, most = 0
  for (let i = 0; i < 8192; i++) if (seen[i]) (lo = Math.min(lo, i)), (hi = i)
  for (let i = 1; i < 65536; i++) if (seen[i >> 3] & (1 << (i & 7))) place[i] = ++most
  for (let i = 0; i < n; i++) d[i] = place[d[i]]
  planes.forEach((p, i) => {
    const w = p.type === HALF ? 1 : 2
    for (let j = 0; j < w; j++) waveIn(d, starts[i] + j, width, w, rows, width * w, most)
  })
  const out = new Uint8Array(size * 2 + 80000), view = new DataView(out.buffer)
  view.setUint16(0, lo, true)
  view.setUint16(2, hi, true)
  let o = 4
  if (lo <= hi) (out.set(seen.subarray(lo, hi + 1), o), (o += hi - lo + 1))
  const end = pack(d, n, out, o + 4)
  view.setInt32(o, end - o - 4, true)
  return out.subarray(0, end)
}
function unpiz(b: Uint8Array, types: readonly number[], width: number, rows: number, size: number): Uint8Array | null {
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength), lo = view.getUint16(0, true), hi = view.getUint16(2, true), seen = new Uint8Array(8192), n = size >> 1, d = new Uint16Array(n), back = new Uint16Array(65536)
  let o = 4
  if (hi >= 8192) return null
  if (lo <= hi) (seen.set(b.subarray(o, o + hi - lo + 1), lo), (o += hi - lo + 1))
  if (o + 4 > b.length) return null
  let most = 0
  for (let i = 1; i < 65536; i++) if (seen[i >> 3] & (1 << (i & 7))) back[++most] = i
  const length = view.getInt32(o, true)
  if (length < 0 || o + 4 + length > b.length || !unpack(b, o + 4, length, d, n)) return null
  let at = 0
  const starts = types.map((t) => {
    const from = at, w = t === HALF ? 1 : 2
    for (let j = 0; j < w; j++) waveOut(d, from + j, width, w, rows, width * w, most)
    at += width * rows * w
    return from
  })
  for (let i = 0; i < n; i++) d[i] = back[d[i]]
  const out = new Uint16Array(n)
  for (let y = 0, k = 0; y < rows; y++) types.forEach((t, i) => {
    const w = width * (t === HALF ? 1 : 2), from = starts[i] + y * w
    out.set(d.subarray(from, from + w), k)
    k += w
  })
  return new Uint8Array(out.buffer)
}

/** Reales de 24 bits, y todo por planos de bytes con la diferencia de uno a otro. */
function pxr24(planes: readonly Plane[], width: number, y0: number, y1: number): Uint8Array {
  const line = planes.reduce((n, p) => n + width * (p.type === HALF ? 2 : p.type === FLOAT ? 3 : 4), 0), out = new Uint8Array(line * (y1 - y0)), row16 = new Float16Array(width), bits16 = new Uint16Array(row16.buffer), one = new Uint32Array(1), oneF = new Float32Array(one.buffer)
  let o = 0
  for (let y = y0; y < y1; y++)
    for (const p of planes) {
      let was = 0
      if (p.type === HALF) {
        halves(p, y * width, width, row16)
        for (let i = 0; i < width; i++) {
          const x = bits16[i], d = x - was
          out[o + i] = d >> 8
          out[o + width + i] = d
          was = x
        }
        o += width * 2
        continue
      }
      const w = p.type === FLOAT ? 3 : 4
      for (let i = 0, k = p.at + y * width * p.step; i < width; i++, k += p.step) {
        if (p.type === UINT) one[0] = p.data[k]
        else oneF[0] = p.data[k] * p.times
        const x = p.type === UINT ? one[0] : near24(one[0]), d = (x - was) | 0
        for (let j = 0; j < w; j++) out[o + j * width + i] = d >>> ((w - 1 - j) * 8)
        was = x
      }
      o += width * w
    }
  return out
}
/** El real de 24 bits más cercano. */
function near24(bits: number): number {
  const sign = bits & 0x80000000, e = bits & 0x7f800000, m = bits & 0x7fffff
  if (e === 0x7f800000) return (m ? (sign >>> 8) | (e >>> 8) | (m >> 8) || 1 : (sign >>> 8) | (e >>> 8)) >>> 0
  let i = ((e | m) + (m & 0x80)) >>> 8
  if (i >= 0x7f8000) i = (e | m) >>> 8
  return ((sign >>> 8) | i) >>> 0
}
function unpxr24(b: Uint8Array, types: readonly number[], width: number, rows: number, size: number): Uint8Array | null {
  const out = new Uint8Array(size), view = new DataView(out.buffer)
  let i = 0, o = 0
  if (b.length < rows * types.reduce((n, t) => n + width * (t === HALF ? 2 : t === FLOAT ? 3 : 4), 0)) return null
  for (let y = 0; y < rows; y++)
    for (const t of types) {
      const w = t === HALF ? 2 : t === FLOAT ? 3 : 4
      let x = 0
      for (let k = 0; k < width; k++) {
        let d = 0
        for (let j = 0; j < w; j++) d = (d << 8) | b[i + j * width + k]
        x = (x + (t === FLOAT ? d << 8 : d)) | 0
        if (t === HALF) (view.setUint16(o, x, true), (o += 2))
        else (view.setInt32(o, x, true), (o += 4))
      }
      i += width * w
    }
  return out
}

/** Cuadros de 4 × 4 en 14 bytes (o 3, si son lisos). Solo las mitades. */
function unb44(b: Uint8Array, types: readonly number[], linear: readonly boolean[], width: number, rows: number, size: number): Uint8Array | null {
  const starts: number[] = [], all = new Uint16Array(size >> 1), s = new Uint16Array(16)
  let at = 0, i = 0
  for (const [c, t] of types.entries()) {
    starts.push(at)
    if (t !== HALF) {
      const n = width * rows * 4
      if (i + n > b.length) return null
      new Uint8Array(all.buffer).set(b.subarray(i, i + n), at * 2)
      i += n
      at += n >> 1
      continue
    }
    for (let y = 0; y < rows; y += 4)
      for (let x = 0; x < width; x += 4) {
        if (i + 3 > b.length) return null
        const flat = b[i + 2] >= 13 << 2, k = i
        s[0] = (b[k] << 8) | b[k + 1]
        if (flat) {
          const v = s[0] & 0x8000 ? s[0] & 0x7fff : ~s[0]
          s.fill(v)
          i += 3
        } else {
          if (i + 14 > b.length) return null
          const shift = b[k + 2] >> 2, bias = 0x20 << shift, more = (from: number, v: number): number => s[from] + ((v & 63) << shift) - bias
          s[4] = more(0, (b[k + 2] << 4) | (b[k + 3] >> 4))
          s[8] = more(4, (b[k + 3] << 2) | (b[k + 4] >> 6))
          s[12] = more(8, b[k + 4])
          for (let q = 1; q < 4; q++) {
            const e = k + 2 + q * 3
            s[q] = more(q - 1, b[e] >> 2)
            s[4 + q] = more(3 + q, (b[e] << 4) | (b[e + 1] >> 4))
            s[8 + q] = more(7 + q, (b[e + 1] << 2) | (b[e + 2] >> 6))
            s[12 + q] = more(11 + q, b[e + 2])
          }
          for (let q = 0; q < 16; q++) s[q] = s[q] & 0x8000 ? s[q] & 0x7fff : ~s[q]
          i += 14
        }
        if (linear[c]) for (let q = 0; q < 16; q++) s[q] = fromLog(s[q])
        for (let q = 0; q < 4 && y + q < rows; q++) for (let r = 0; r < 4 && x + r < width; r++) all[at + (y + q) * width + x + r] = s[q * 4 + r]
      }
    at += width * rows
  }
  const out = new Uint16Array(size >> 1)
  for (let y = 0, k = 0; y < rows; y++) types.forEach((t, c) => {
    const w = width * (t === HALF ? 1 : 2), from = starts[c] + y * w
    out.set(all.subarray(from, from + w), k)
    k += w
  })
  return new Uint8Array(out.buffer)
}
const h16 = new Float16Array(1), b16 = new Uint16Array(h16.buffer)
/** Un canal marcado como logarítmico se guarda en B44 como 8 · log(x). */
function fromLog(x: number): number {
  if ((x & 0x7c00) === 0x7c00) return 0
  if (x >= 0x558c && x < 0x8000) return 0x7bff
  b16[0] = x
  h16[0] = Math.exp(h16[0] / 8)
  return b16[0]
}

/** Un bloque comprimido, o tal cual si comprimido ocupa más. */
export function press(planes: readonly Plane[], width: number, y0: number, y1: number, codec: Codec, level: number, loss = LOSS): Uint8Array {
  const size = planes.reduce((n, p) => n + width * (p.type === HALF ? 2 : 4), 0) * (y1 - y0)
  let small: Uint8Array | null = null, raw: Uint8Array | null = null
  if (codec === "dwaa" || codec === "dwab") return dwa(plain(planes, width, y0, y1, size), planes.map((p) => p.name ?? ""), planes.map((p) => p.type), width, y1 - y0, loss, runs)
  if (codec === "piz") small = piz(planes, width, y0, y1, size)
  else if (codec === "pxr24") small = deflateSync(pxr24(planes, width, y0, y1), { level })
  else {
    raw = plain(planes, width, y0, y1, size)
    // Ya en diferencias, lo que se repite en la luz son bytes sueltos seguidos: buscar más lejos cuesta el doble y no encuentra nada. En los recortes, sí
    if (codec === "zip" || codec === "zips") small = deflateSync(shuffled(raw, size), planes.some((p) => p.type !== HALF) ? { level: 1 } : { level, strategy: Z_RLE })
    else if (codec === "rle") small = runs(shuffled(raw, size), size)
  }
  return small && small.length < size ? small : (raw ?? plain(planes, width, y0, y1, size))
}
/** Cuánto pierde DWA: lo corriente, que no se nota. */
export const LOSS = 45
/** Los números de un bloque como si no se hubiera comprimido. null = está dañado. */
export function open(b: Uint8Array, codec: Codec, types: readonly number[], linear: readonly boolean[], width: number, rows: number, names: readonly string[] = []): Uint8Array | null {
  const size = types.reduce((n, t) => n + width * (t === HALF ? 2 : 4), 0) * rows
  if (codec === "none" || b.length === size) return b.length === size ? b : null
  try {
    switch (codec) {
      case "rle": {
        const t = unrun(b, size)
        return t && gathered(t, size)
      }
      case "zip":
      case "zips": {
        const t = inflateSync(b)
        return t.length === size ? gathered(t, size) : null
      }
      case "piz":
        return unpiz(b, types, width, rows, size)
      case "pxr24":
        return unpxr24(inflateSync(b), types, width, rows, size)
      case "b44":
      case "b44a":
        return unb44(b, types, linear, width, rows, size)
      case "dwaa":
      case "dwab":
        return undwa(b, names, types, linear, width, rows, size, unrun)
      default:
        return null
    }
  } catch {
    return null
  }
}

/** Lo que hace un hilo al guardar: los bloques [from, to), cada uno en su sitio de `out` (de `cap` en `cap`), y lo que mide en `sizes`. */
export type Pressing = { planes: readonly Plane[]; width: number; height: number; lines: number; codec: Codec; level: number; /** Cuánto pierde DWA. */ loss: number; out: Uint8Array; cap: number; sizes: Uint32Array }
export function pressBlocks({ planes, width, height, lines, codec, level, loss, out, cap, sizes }: Pressing, from: number, to: number): void {
  for (let k = from; k < to; k++) {
    const b = press(planes, width, k * lines, Math.min(height, (k + 1) * lines), codec, level, loss)
    out.set(b, k * cap)
    sizes[k] = b.length
  }
}
/** Y al leer: de cada bloque, dónde está y qué trozo de la imagen es (6 números: sitio, bytes, x, y, ancho y alto), a los canales que se quieren. */
export type Opening = { bytes: Uint8Array; blocks: Float64Array; codec: Codec; types: readonly number[]; linear: readonly boolean[]; names: readonly string[]; width: number; want: readonly (Float32Array | Uint32Array | null)[]; failed: Int32Array }
export function openBlocks({ bytes, blocks, codec, types, linear, names, width, want, failed }: Opening, from: number, to: number): void {
  for (let k = from; k < to; k++) {
    const [at, size, x0, y0, w, h] = blocks.subarray(k * 6, k * 6 + 6), raw = open(bytes.subarray(at, at + size), codec, types, linear, w, h, names)
    if (!raw) {
      Atomics.store(failed, 0, 1)
      continue
    }
    const own = raw.byteOffset & 3 ? new Uint8Array(raw) : raw, half = new Float16Array(own.buffer, own.byteOffset, own.byteLength >> 1)
    // Una línea puede empezar a mitad de una palabra: los de 32 bits se leen con cuidado
    const view = new DataView(own.buffer, own.byteOffset, own.byteLength)
    let o = 0
    for (let y = 0; y < h; y++)
      for (let c = 0; c < types.length; c++) {
        const t = types[c], to = want[c], at0 = (y0 + y) * width + x0
        if (t === HALF) {
          if (to) to.set(half.subarray(o >> 1, (o >> 1) + w), at0)
          o += w * 2
        } else {
          if (to) for (let i = 0; i < w; i++) to[at0 + i] = t === FLOAT ? view.getFloat32(o + i * 4, true) : view.getUint32(o + i * 4, true)
          o += w * 4
        }
      }
  }
}
