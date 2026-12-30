// Leer imágenes sin librerías: las fotos que se usan como textura o como referencia. PNG y JPEG, aquí; los demás formatos, cada uno en su archivo, que se
// carga la primera vez que llega uno. Los archivos pueden venir de fuera, así
// que nada de lo que digan se da por bueno: medidas, longitudes y tablas se comprueban, y lo que no cuadra es un
// error con el nombre del archivo, nunca una lectura fuera de sitio.

import { createRequire } from "node:module"
import { inflateSync } from "../core/zip.ts"
import { KultureError } from "../core/errors.ts"

/** Filas de arriba abajo; `channels`: 1 gris, 2 gris y opacidad, 3 color, 4 color y opacidad. */
export type Image = { width: number; height: number; channels: 1 | 2 | 3 | 4; bits: 8 | 16; data: Uint8Array | Uint16Array }

const MAX_PIXELS = 1 << 27

const bad = (file: string, why: string, hint?: string): never => {
  throw new KultureError("bad_image", `No se puede leer "${file}": ${why}.`, { hint: hint ?? HINT })
}
export const FORMATS = "PNG, JPEG, WebP, TIFF, EXR, HDR, GIF, BMP, TGA, PSD, DDS, DPX, Cineon, JPEG 2000, AVIF y HEIC"
const HINT = `Se admiten ${FORMATS}.`
/** Las terminaciones que se saben leer. */
export const READABLE = /\.(png|jpe?g|webp|tiff?|exr|hdr|gif|bmp|dib|tga|targa|psd|psb|dds|avif|heic|heif|qoi|p[bgpn]m|sgi|rgba?|bw|dpx|cin|jp2|j2k|j2c|jpx)$/i
/** ¿Es un WebP? */
export const isWebP = (b: Uint8Array): boolean => b.length > 20 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50
const need = createRequire(import.meta.url) as (file: string) => any

/** Lee una imagen por su contenido, no por su terminación. `as`: "data" si no es una foto sino un mapa de números (alturas, normales); solo cambia los formatos que guardan luz. */
/** Un DDS que lleva luz (BC6H), y no color. */
export const isBC6 = (b: Uint8Array): boolean => b.length > 148 && b[0] === 0x44 && b[1] === 0x44 && b[2] === 0x53 && b[84] === 0x44 && b[85] === 0x58 && b[86] === 0x31 && b[87] === 0x30 && (b[128] === 95 || b[128] === 96)
export function readImage(bytes: Uint8Array, file = "imagen", as: "color" | "data" = "color"): Image {
  const b = bytes
  if (b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return readPNG(b, file)
  if (b.length > 4 && b[0] === 0xff && b[1] === 0xd8) return readJPEG(b, file)
  const text = String.fromCharCode(...b.subarray(0, 16))
  if (/^(v\/1\x01|II[*+]\0|MM\0[*+]|#\?R)/.test(text) || (text.startsWith("DDS ") && isBC6(b))) return need("./light.ts").pictureOf(b, file, as)
  let got: Image | null
  try {
    got = /ftyp(avi[fs]|hei[cxms]|mif1|msf1)/.test(text) ? need("./foreign.ts").readForeign(b) : need("./pictures.ts").readPlain(b, file, MAX_PIXELS)
  } catch (e) {
    return bad(file, (e as Error).message)
  }
  return got ?? bad(file, /^\s*</.test(text) ? "es una página web o un SVG, no una foto" : "no es una imagen conocida", `${HINT} Conviértela antes a uno de ellos.`)
}

/** Lo que mide una imagen, sin leerla: ancho y alto ya enderezados, o null si no se entiende. */
export function imageSize(b: Uint8Array): [number, number] | null {
  if (b.length > 24 && b[0] === 0x89 && b[1] === 0x50) return [((b[16] << 24) | (b[17] << 16) | (b[18] << 8) | b[19]) >>> 0, ((b[20] << 24) | (b[21] << 16) | (b[22] << 8) | b[23]) >>> 0]
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null
  for (let p = 2, turn = 0; p + 9 < b.length; ) {
    const m = b[p + 1]
    if (b[p] !== 0xff || m === 0xff) { p++; continue }
    if (m === 0 || m === 1 || (m >= 0xd0 && m <= 0xd8)) { p += 2; continue }
    const len = (b[p + 2] << 8) | b[p + 3]
    if (m === 0xe1) turn = exifTurn(b, p + 4, Math.min(b.length, p + 2 + len)) || turn
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) { const h = (b[p + 5] << 8) | b[p + 6], w = (b[p + 7] << 8) | b[p + 8]; return turn > 4 ? [h, w] : [w, h] }
    if (m === 0xda || len < 2) return null
    p += 2 + len
  }
  return null
}

// ------------------------------------------------------------------ PNG

function readPNG(b: Uint8Array, file: string): Image {
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength)
  let width = 0, height = 0, depth = 0, type = 0, interlaced = false
  let palette: Uint8Array | null = null, trns: Uint8Array | null = null
  const parts: Uint8Array[] = []
  for (let p = 8; p + 12 <= b.length; ) {
    const len = view.getUint32(p), name = String.fromCharCode(b[p + 4], b[p + 5], b[p + 6], b[p + 7]), at = p + 8
    if (at + len > b.length) {
      if (name === "IDAT") parts.push(b.subarray(at))
      break
    }
    if (name === "IHDR") {
      width = view.getUint32(at)
      height = view.getUint32(at + 4)
      depth = b[at + 8]
      type = b[at + 9]
      interlaced = b[at + 12] === 1
    } else if (name === "PLTE") palette = b.subarray(at, at + len)
    else if (name === "tRNS") trns = b.subarray(at, at + len)
    else if (name === "IDAT") parts.push(b.subarray(at, at + len))
    else if (name === "IEND") break
    p = at + len + 4
  }
  if (!(width > 0 && height > 0)) bad(file, "le falta la cabecera")
  if (width * height > MAX_PIXELS) bad(file, `mide ${width} × ${height}, demasiado`)
  const samples = ({ 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 } as Record<number, number>)[type]
  if (!samples || ![1, 2, 4, 8, 16].includes(depth) || (depth < 8 && type !== 0 && type !== 3)) bad(file, "usa un formato de PNG que no existe")
  if (type === 3 && !palette) bad(file, "le falta la paleta")
  let raw: Uint8Array
  try {
    raw = inflateSync(parts.length > 1 ? Buffer.concat(parts) : parts[0] ?? new Uint8Array(0), { chunkSize: Math.max(1024, Math.min(1 << 26, (Math.ceil((width * samples * depth) / 8) + 1) * height + 64)) })
  } catch {
    return bad(file, "está dañado o cortado")
  }
  const bpp = Math.max(1, (samples * depth) >> 3)
  const wide = depth === 16
  const flat = wide ? new Uint16Array(width * height * samples) : new Uint8Array(width * height * samples)
  // Entrelazado: siete imágenes pequeñas que se reparten por la grande
  const passes = interlaced ? [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]] : [[0, 0, 1, 1]]
  let p = 0
  for (const [x0, y0, dx, dy] of passes) {
    const w = Math.ceil((width - x0) / dx), h = Math.ceil((height - y0) / dy)
    if (w <= 0 || h <= 0) continue
    const line = Math.ceil((w * samples * depth) / 8)
    if (p + (line + 1) * h > raw.length) bad(file, "está cortado")
    let prev: Uint8Array = new Uint8Array(line)
    for (let y = 0; y < h; y++) {
      const filter = raw[p++], row = raw.subarray(p, p + line)
      p += line
      if (filter === 1) for (let i = bpp; i < line; i++) row[i] += row[i - bpp]
      else if (filter === 2) for (let i = 0; i < line; i++) row[i] += prev[i]
      else if (filter === 3) {
        for (let i = 0; i < bpp; i++) row[i] += prev[i] >> 1
        for (let i = bpp; i < line; i++) row[i] += (row[i - bpp] + prev[i]) >> 1
      }
      else if (filter === 4)
        for (let i = 0; i < line; i++) {
          const a = i >= bpp ? row[i - bpp] : 0, u = prev[i], c = i >= bpp ? prev[i - bpp] : 0
          const e = a + u - c, da = Math.abs(e - a), du = Math.abs(e - u), dc = Math.abs(e - c)
          row[i] += da <= du && da <= dc ? a : du <= dc ? u : c
        }
      else if (filter !== 0) bad(file, "está dañado")
      prev = row
      const o = (y0 + y * dy) * width
      if (depth === 8 && dx === 1) flat.set(row, o * samples)
      else
        for (let x = 0; x < w; x++) {
          const to = (o + x0 + x * dx) * samples
          for (let s = 0; s < samples; s++) {
            const i = x * samples + s
            if (wide) flat[to + s] = (row[i * 2] << 8) | row[i * 2 + 1]
            else if (depth === 8) flat[to + s] = row[i]
            else {
              const v = (row[(i * depth) >> 3] >> (8 - depth - ((i * depth) & 7))) & ((1 << depth) - 1)
              flat[to + s] = type === 3 ? v : (v * 255) / ((1 << depth) - 1)
            }
          }
        }
    }
  }
  const n = width * height
  if (type === 3) {
    const alpha = !!trns, k = alpha ? 4 : 3, out = new Uint8Array(n * k), pal = palette!
    for (let i = 0; i < n; i++) {
      const c = flat[i]
      out[i * k] = pal[c * 3] ?? 0
      out[i * k + 1] = pal[c * 3 + 1] ?? 0
      out[i * k + 2] = pal[c * 3 + 2] ?? 0
      if (alpha) out[i * k + 3] = trns![c] ?? 255
    }
    return { width, height, channels: k as 3 | 4, bits: 8, data: out }
  }
  return { width, height, channels: samples as Image["channels"], bits: wide ? 16 : 8, data: flat }
}

// ------------------------------------------------------------------ JPEG

/** Orden en zigzag → posición en el bloque. */
const ZIGZAG = Uint8Array.from([
  0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5, 12, 19, 26, 33, 40, 48, 41, 34, 27, 20, 13, 6, 7, 14, 21, 28, 35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51, 58, 59, 52, 45, 38, 31, 39, 46,
  53, 60, 61, 54, 47, 55, 62, 63,
  // De sobra: un archivo dañado puede pasarse de 63
  63, 63, 63, 63, 63, 63, 63, 63, 63, 63, 63, 63, 63, 63, 63, 63,
])

type Huffman = { look: Uint16Array; max: Int32Array; first: Int32Array; at: Int32Array; symbols: Uint8Array }
type Component = { id: number; h: number; v: number; q: number; dc: Huffman | null; ac: Huffman | null; pred: number; cols: number; rows: number; wide: number; high: number; coef: Int16Array }

function huffman(counts: Uint8Array, symbols: Uint8Array): Huffman {
  const t: Huffman = { look: new Uint16Array(512), max: new Int32Array(18).fill(-1), first: new Int32Array(18), at: new Int32Array(18), symbols }
  let code = 0, k = 0
  for (let len = 1; len <= 16; len++) {
    t.first[len] = code
    t.at[len] = k
    for (let i = 0; i < counts[len - 1]; i++, k++, code++)
      if (len <= 9) t.look.fill((len << 8) | symbols[k], code << (9 - len), (code + 1) << (9 - len))
    t.max[len] = counts[len - 1] ? code - 1 : -1
    code <<= 1
  }
  return t
}

// Lector de bits: `acc` guarda los `cnt` bits siguientes en su parte baja
let src: Uint8Array = new Uint8Array(0), pos = 0, acc = 0, cnt = 0, stopped = false
function fill(): void {
  while (cnt <= 24) {
    let v = 0
    if (!stopped) {
      if (pos >= src.length) stopped = true
      else {
        v = src[pos++]
        if (v === 0xff) {
          if (src[pos] === 0) pos++
          else {
            // Una marca: aquí se acaban los datos
            pos--
            stopped = true
            v = 0
          }
        }
      }
    }
    acc = (acc << 8) | v
    cnt += 8
  }
}
function symbol(t: Huffman): number {
  if (cnt < 16) fill()
  const k = t.look[(acc >>> (cnt - 9)) & 511]
  if (k) {
    cnt -= k >> 8
    return k & 255
  }
  for (let len = 10; len <= 16; len++) {
    const code = (acc >>> (cnt - len)) & ((1 << len) - 1)
    if (code <= t.max[len]) {
      cnt -= len
      return t.symbols[t.at[len] + code - t.first[len]]
    }
  }
  cnt -= 16
  return 0
}
function bits(n: number): number {
  if (n === 0) return 0
  if (cnt < n) fill()
  cnt -= n
  return (acc >>> cnt) & ((1 << n) - 1)
}
/** Un número con signo de `n` bits, como los escribe JPEG. */
function signed(n: number): number {
  const v = bits(n)
  return n && v < 1 << (n - 1) ? v - (1 << n) + 1 : v
}

const AAN = [1, 1.387039845, 1.306562965, 1.175875602, 1, 0.785694958, 0.5411961, 0.275899379]
const work = new Float32Array(64)
/** Transformada inversa de un bloque (algoritmo AAN: la tabla `q` lleva ya sus factores). Escribe 8 × 8 bytes. */
function inverseDCT(c: Int16Array, o: number, q: Float32Array, out: Uint8Array, at: number, stride: number): void {
  const w = work
  if (!c[o + 1] && !c[o + 8] && !c[o + 9]) {
    // Muy corriente: un bloque liso
    let flat = true
    for (let i = 1; i < 64; i++) if (c[o + i]) { flat = false; break }
    if (flat) {
      let v = c[o] * q[0] + 128.5
      v = v < 0 ? 0 : v > 255 ? 255 : v
      for (let y = 0; y < 8; y++) out.fill(v, at + y * stride, at + y * stride + 8)
      return
    }
  }
  // Primero las columnas: casi todas llevan solo su primer número, y entonces las ocho filas son iguales
  for (let i = 0; i < 8; i++) {
    const p = o + i, i0 = c[p] * q[i]
    if (!(c[p + 8] | c[p + 16] | c[p + 24] | c[p + 32] | c[p + 40] | c[p + 48] | c[p + 56])) {
      w[i] = w[i + 8] = w[i + 16] = w[i + 24] = w[i + 32] = w[i + 40] = w[i + 48] = w[i + 56] = i0
      continue
    }
    const i1 = c[p + 8] * q[i + 8], i2 = c[p + 16] * q[i + 16], i3 = c[p + 24] * q[i + 24], i4 = c[p + 32] * q[i + 32], i5 = c[p + 40] * q[i + 40], i6 = c[p + 48] * q[i + 48], i7 = c[p + 56] * q[i + 56]
    const t10 = i0 + i4, t11 = i0 - i4, t13 = i2 + i6, t12 = (i2 - i6) * 1.414213562 - t13, e0 = t10 + t13, e3 = t10 - t13, e1 = t11 + t12, e2 = t11 - t12
    const z13 = i5 + i3, z10 = i5 - i3, z11 = i1 + i7, z12 = i1 - i7, o7 = z11 + z13, z5 = (z10 + z12) * 1.847759065, o6 = -2.61312593 * z10 + z5 - o7, o5 = (z11 - z13) * 1.414213562 - o6, o4 = 1.0823922 * z12 - z5 + o5
    w[i] = e0 + o7
    w[i + 8] = e1 + o6
    w[i + 16] = e2 + o5
    w[i + 24] = e3 - o4
    w[i + 32] = e3 + o4
    w[i + 40] = e2 - o5
    w[i + 48] = e1 - o6
    w[i + 56] = e0 - o7
  }
  for (let y = 0, a = 0; y < 8; y++, a += 8) {
    const i0 = w[a], i1 = w[a + 1], i2 = w[a + 2], i3 = w[a + 3], i4 = w[a + 4], i5 = w[a + 5], i6 = w[a + 6], i7 = w[a + 7]
    const t10 = i0 + i4, t11 = i0 - i4, t13 = i2 + i6, t12 = (i2 - i6) * 1.414213562 - t13, e0 = t10 + t13, e3 = t10 - t13, e1 = t11 + t12, e2 = t11 - t12
    const z13 = i5 + i3, z10 = i5 - i3, z11 = i1 + i7, z12 = i1 - i7, o7 = z11 + z13, z5 = (z10 + z12) * 1.847759065, o6 = -2.61312593 * z10 + z5 - o7, o5 = (z11 - z13) * 1.414213562 - o6, o4 = 1.0823922 * z12 - z5 + o5
    w[a] = e0 + o7
    w[a + 1] = e1 + o6
    w[a + 2] = e2 + o5
    w[a + 3] = e3 - o4
    w[a + 4] = e3 + o4
    w[a + 5] = e2 - o5
    w[a + 6] = e1 - o6
    w[a + 7] = e0 - o7
  }
  for (let y = 0; y < 8; y++) {
    const r = at + y * stride
    for (let x = 0; x < 8; x++) {
      const v = w[y * 8 + x] + 128.5
      out[r + x] = v < 0 ? 0 : v > 255 ? 255 : v
    }
  }
}

/** Una fila de brillo y dos diferencias de color, en rojo, verde y azul. */
function colored(A: Float32Array, B: Float32Array, C: Float32Array, out: Uint8Array, o: number): void {
  for (let x = 0; x < A.length; x++, o += 3) {
    const v = A[x] + 0.5, cb = B[x] - 128, cr = C[x] - 128, r = v + 1.402 * cr, g = v - 0.344136 * cb - 0.714136 * cr, l = v + 1.772 * cb
    out[o] = r < 0 ? 0 : r > 255 ? 255 : r | 0
    out[o + 1] = g < 0 ? 0 : g > 255 ? 255 : g | 0
    out[o + 2] = l < 0 ? 0 : l > 255 ? 255 : l | 0
  }
}

function readJPEG(b: Uint8Array, file: string): Image {
  const u16 = (p: number): number => (b[p] << 8) | b[p + 1]
  const quant: Float32Array[] = [], dcTables: Huffman[] = [], acTables: Huffman[] = []
  let comps: Component[] = [], width = 0, height = 0, progressive = false, restart = 0, adobe = -1, turn = 1, scans = 0
  let hMax = 1, vMax = 1
  let p = 2
  while (p < b.length - 1) {
    if (b[p] !== 0xff) {
      p++
      continue
    }
    const m = b[p + 1]
    if (m === 0xff || m === 0 || m === 1 || (m >= 0xd0 && m <= 0xd8)) {
      p += m === 0xff ? 1 : 2
      continue
    }
    if (m === 0xd9) break
    const len = u16(p + 2), at = p + 4, end = p + 2 + len
    if (len < 2 || end > b.length) {
      if (!scans) bad(file, "está cortado")
      break
    }
    p = end
    if (m === 0xdb) {
      for (let q = at; q < end; ) {
        const wide = b[q] >> 4, t = new Float32Array(64), id = b[q++] & 15
        for (let i = 0; i < 64; i++) {
          const v = wide ? u16(q) : b[q], z = ZIGZAG[i]
          q += wide ? 2 : 1
          t[z] = (v * AAN[z >> 3] * AAN[z & 7]) / 8
        }
        quant[id] = t
      }
    } else if (m === 0xc4) {
      for (let q = at; q + 17 <= end; ) {
        const kind = b[q] >> 4, id = b[q] & 15, counts = b.subarray(q + 1, q + 17)
        const n = counts.reduce((s, v) => s + v, 0)
        if (n > 256 || q + 17 + n > end) bad(file, "está dañado")
        ;(kind ? acTables : dcTables)[id] = huffman(counts, b.slice(q + 17, q + 17 + n))
        q += 17 + n
      }
    } else if (m === 0xdd) restart = u16(at)
    else if (m === 0xee && len >= 14 && b[at] === 0x41 && b[at + 1] === 0x64) adobe = b[at + 11]
    else if (m === 0xe1) turn = exifTurn(b, at, end) || turn
    else if (m === 0xc0 || m === 0xc1 || m === 0xc2) {
      if (comps.length) bad(file, "está dañado")
      progressive = m === 0xc2
      if (b[at] !== 8) bad(file, `guarda ${b[at]} bits por color y solo se admiten 8`)
      height = u16(at + 1)
      width = u16(at + 3)
      const n = b[at + 5]
      if (!(width > 0 && height > 0) || width * height > MAX_PIXELS) bad(file, `mide ${width} × ${height}`)
      if (![1, 3, 4].includes(n) || at + 6 + n * 3 > end) bad(file, `tiene ${n} canales`)
      comps = Array.from({ length: n }, (_, i): Component => {
        const o = at + 6 + i * 3
        return { id: b[o], h: b[o + 1] >> 4, v: b[o + 1] & 15, q: b[o + 2], dc: null, ac: null, pred: 0, cols: 0, rows: 0, wide: 0, high: 0, coef: new Int16Array(0) }
      })
      if (comps.some((c) => c.h < 1 || c.h > 4 || c.v < 1 || c.v > 4)) bad(file, "está dañado")
      hMax = Math.max(...comps.map((c) => c.h))
      vMax = Math.max(...comps.map((c) => c.v))
      const mx = Math.ceil(width / (8 * hMax)), my = Math.ceil(height / (8 * vMax))
      for (const c of comps) {
        c.cols = Math.ceil((width * c.h) / (8 * hMax))
        c.rows = Math.ceil((height * c.v) / (8 * vMax))
        c.wide = mx * c.h
        c.high = my * c.v
        c.coef = new Int16Array(c.wide * c.high * 64)
      }
    } else if (m >= 0xc3 && m <= 0xcf && m !== 0xc8 && m !== 0xcc) bad(file, "usa una variante de JPEG poco corriente (sin pérdida o aritmética)")
    else if (m === 0xda) {
      if (!comps.length) bad(file, "está dañado")
      const n = b[at], list: Component[] = []
      for (let i = 0; i < n; i++) {
        const c = comps.find((k) => k.id === b[at + 1 + i * 2]), t = b[at + 2 + i * 2]
        if (!c) return bad(file, "está dañado")
        c.dc = dcTables[t >> 4] ?? null
        c.ac = acTables[t & 15] ?? null
        list.push(c)
      }
      const o = at + 1 + n * 2
      p = scan(b, end, list, progressive ? b[o] : 0, progressive ? b[o + 1] : 63, progressive ? b[o + 2] >> 4 : 0, progressive ? b[o + 2] & 15 : 0, progressive, restart, comps.length, width, height, hMax, vMax, file)
      scans++
    }
  }
  if (!comps.length || !scans) bad(file, "no trae imagen")
  // De coeficientes a planos
  const planes = comps.map((c) => {
    const w = c.wide * 8, plane = new Uint8Array(w * c.high * 8), q = quant[c.q]
    if (!q) return bad(file, "le falta una tabla")
    for (let y = 0; y < c.high; y++) for (let x = 0; x < c.wide; x++) inverseDCT(c.coef, (y * c.wide + x) * 64, q, plane, y * 8 * w + x * 8, w)
    c.coef = new Int16Array(0)
    return plane
  })
  const channels = comps.length === 1 ? 1 : 3
  const out = new Uint8Array(width * height * channels)
  // Cada canal, estirado a tamaño completo fila a fila (el color suele venir a la mitad): primero a lo ancho, y de esas filas se guardan las dos últimas
  const stretch = comps.map((c, i) => {
    const plane = planes[i], w = c.wide * 8, sx = c.h / hMax, sy = c.v / vMax, W = Math.ceil(width * sx), H = Math.ceil(height * sy), full = c.h === hMax && c.v === vMax
    let r = new Float32Array(full ? 0 : width)
    const X0 = new Int32Array(r.length), X1 = new Int32Array(r.length), T = new Float64Array(r.length), wide = [new Float64Array(r.length), new Float64Array(r.length)], of = [-1, -1]
    for (let x = 0; x < r.length; x++) { const fx = (x + 0.5) * sx - 0.5, x0 = fx < 0 ? 0 : Math.floor(fx); X0[x] = x0; X1[x] = x0 + 1 < W ? x0 + 1 : x0; T[x] = fx < 0 ? 0 : fx - x0 }
    const across = (row: number): Float64Array => {
      const k = row & 1, out = wide[k], at = row * w
      if (of[k] !== row) for (let x = ((of[k] = row), 0); x < width; x++) { const p = plane[at + X0[x]]; out[x] = p + (plane[at + X1[x]] - p) * T[x] }
      return out
    }
    if (full) r = new Float32Array(width)
    return (y: number): Float32Array => {
      if (full) {
        for (let x = 0, p = y * w; x < width; x++, p++) r[x] = plane[p]
        return r
      }
      const fy = Math.max(0, Math.min(H - 1, (y + 0.5) * sy - 0.5)), y0 = Math.floor(fy), ty = fy - y0, u = across(y0), v = across(Math.min(H - 1, y0 + 1))
      for (let x = 0; x < width; x++) r[x] = u[x] + (v[x] - u[x]) * ty
      return r
    }
  })
  const clamp = (v: number): number => (v < 0 ? 0 : v > 255 ? 255 : v)
  const ycc = channels === 3 && (adobe >= 0 ? adobe !== 0 : comps.length === 3 && !(comps[0].id === 82 && comps[1].id === 71 && comps[2].id === 66))
  for (let y = 0, o = 0; y < height; y++) {
    if (channels === 1) {
      out.set(planes[0].subarray(y * comps[0].wide * 8, y * comps[0].wide * 8 + width), o)
      o += width
      continue
    }
    const A = stretch[0](y), B = stretch[1](y), C = stretch[2](y), K = comps.length === 4 ? stretch[3](y) : null
    // Lo de casi siempre: brillo y dos diferencias de color
    if (ycc && !K) {
      colored(A, B, C, out, o)
      o += width * 3
      continue
    }
    for (let x = 0; x < width; x++, o += 3) {
      let r = A[x], g = B[x], l = C[x]
      if (ycc) {
        const cb = g - 128, cr = l - 128
        l = r + 1.772 * cb
        g = r - 0.344136 * cb - 0.714136 * cr
        r += 1.402 * cr
      }
      if (K) {
        // Cuatro tintas (guardadas al revés, como hace Adobe)
        const k = K[x] / 255
        r *= k
        g *= k
        l *= k
      }
      out[o] = clamp(r + 0.5)
      out[o + 1] = clamp(g + 0.5)
      out[o + 2] = clamp(l + 0.5)
    }
  }
  return upright({ width, height, channels, bits: 8, data: out }, turn)
}

/** Lee una pasada de datos comprimidos. Devuelve dónde sigue el archivo. */
function scan(b: Uint8Array, start: number, list: Component[], from: number, to: number, high: number, low: number, progressive: boolean, restart: number, total: number, width: number, height: number, hMax: number, vMax: number, file: string): number {
  src = b
  pos = start
  acc = cnt = 0
  stopped = false
  if (from > 63 || to > 63 || (list.some((c) => (from === 0 && !high && !c.dc) || (to > 0 && !c.ac)))) bad(file, "está dañado")
  let run = 0
  const one = 1 << low, minus = -1 << low

  const block = (c: Component, o: number): void => {
    const k = c.coef
    if (!progressive) {
      c.pred += signed(symbol(c.dc!))
      k[o] = c.pred
      for (let i = 1; i < 64; ) {
        const rs = symbol(c.ac!), s = rs & 15, r = rs >> 4
        if (!s) {
          if (r < 15) break
          i += 16
          continue
        }
        i += r
        k[o + ZIGZAG[i]] = signed(s)
        i++
      }
      return
    }
    if (from === 0) {
      if (!high) {
        c.pred += signed(symbol(c.dc!))
        k[o] = c.pred * one
      } else if (bits(1)) k[o] |= one
      return
    }
    if (!high) {
      if (run > 0) {
        run--
        return
      }
      for (let i = from; i <= to; ) {
        const rs = symbol(c.ac!), s = rs & 15, r = rs >> 4
        if (!s) {
          if (r < 15) {
            run = (1 << r) - 1 + bits(r)
            break
          }
          i += 16
          continue
        }
        i += r
        k[o + ZIGZAG[i]] = signed(s) * one
        i++
      }
      return
    }
    // Afinar lo que ya había: un bit más para cada número que no era cero
    let i = from
    if (run === 0)
      for (; i <= to; i++) {
        const rs = symbol(c.ac!), s = rs & 15
        let r = rs >> 4, value = 0
        if (s) value = bits(1) ? one : minus
        else if (r < 15) {
          run = (1 << r) + bits(r)
          break
        }
        for (; i <= to; i++) {
          const z = o + ZIGZAG[i]
          if (k[z]) {
            if (bits(1) && !(k[z] & one)) k[z] += k[z] > 0 ? one : minus
          } else {
            if (r === 0) {
              if (value) k[z] = value
              break
            }
            r--
          }
        }
      }
    if (run > 0) {
      for (; i <= to; i++) {
        const z = o + ZIGZAG[i]
        if (k[z] && bits(1) && !(k[z] & one)) k[z] += k[z] > 0 ? one : minus
      }
      run--
    }
  }

  // Con un solo canal los bloques van en su propia rejilla; con varios, en grupos entrelazados
  const single = list.length === 1
  const cols = single ? list[0].cols : Math.ceil(width / (8 * hMax)), rows = single ? list[0].rows : Math.ceil(height / (8 * vMax)), units = cols * rows
  void total
  for (let u = 0; u < units; u++) {
    if (restart && u && u % restart === 0) {
      // Marca de reinicio: se tiran los bits que sobran y se sigue detrás de ella
      cnt = acc = 0
      stopped = false
      while (pos < b.length - 1 && !(b[pos] === 0xff && b[pos + 1] >= 0xd0 && b[pos + 1] <= 0xd7)) {
        if (b[pos] === 0xff && b[pos + 1] !== 0 && b[pos + 1] !== 0xff) return pos
        pos++
      }
      pos += 2
      run = 0
      for (const c of list) c.pred = 0
    }
    const x = u % cols, y = (u / cols) | 0
    if (single) block(list[0], (y * list[0].wide + x) * 64)
    else for (const c of list) for (let j = 0; j < c.v; j++) for (let i = 0; i < c.h; i++) block(c, ((y * c.v + j) * c.wide + x * c.h + i) * 64)
  }
  for (const c of list) c.pred = 0
  // Hasta la siguiente marca
  while (pos < b.length - 1 && !(b[pos] === 0xff && b[pos + 1] !== 0 && b[pos + 1] !== 0xff && !(b[pos + 1] >= 0xd0 && b[pos + 1] <= 0xd7))) pos++
  return pos
}

/** Cómo estaba girada la cámara (1 a 8), según los datos EXIF. 0 si no lo dice. */
function exifTurn(b: Uint8Array, at: number, end: number): number {
  if (String.fromCharCode(...b.subarray(at, at + 4)) !== "Exif" || end - at < 14) return 0
  const t = at + 6, little = b[t] === 0x49, v = new DataView(b.buffer, b.byteOffset, b.byteLength)
  const dir = t + v.getUint32(t + 4, little)
  if (dir + 2 > end) return 0
  const n = v.getUint16(dir, little)
  for (let i = 0; i < n && dir + 14 + i * 12 <= end; i++) if (v.getUint16(dir + 2 + i * 12, little) === 0x112) return v.getUint16(dir + 10 + i * 12, little)
  return 0
}

/** Endereza una foto hecha con la cámara girada. */
function upright(img: Image, turn: number): Image {
  if (turn < 2 || turn > 8) return img
  const { width: w, height: h, channels: k, data } = img, swap = turn > 4
  const W = swap ? h : w, H = swap ? w : h, out = new Uint8Array(W * H * k)
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const sx = turn === 2 || turn === 3 ? w - 1 - x : turn === 4 ? x : turn === 5 || turn === 6 ? y : w - 1 - y
      const sy = turn === 2 ? y : turn === 3 || turn === 4 ? h - 1 - y : turn === 5 || turn === 8 ? x : h - 1 - x
      for (let c = 0; c < k; c++) out[(y * W + x) * k + c] = data[(sy * w + sx) * k + c]
    }
  return { ...img, width: W, height: H, data: out }
}
