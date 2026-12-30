// Los formatos de imagen sencillos o de otros tiempos, que siguen llegando: BMP, GIF (su primer fotograma), TGA, PSD (la imagen entera, no sus capas), DDS
// (los de los juegos), PNM, QOI, SGI, JPEG 2000 y los del cine (DPX y Cineon). Todos vienen de fuera: nada de lo que digan se da por bueno.

import { isWebP } from "./image.ts"
import { bc7 } from "./bptc.ts"
import { readCineon, readDPX } from "./cine.ts"
import { readJP2 } from "./jp2.ts"
import { type Drawn, readWebP } from "./webp.ts"

const word = (b: Uint8Array, o: number): number => b[o] | (b[o + 1] << 8), long = (b: Uint8Array, o: number): number => (word(b, o) | (word(b, o + 2) << 16)) >>> 0
const word2 = (b: Uint8Array, o: number): number => (b[o] << 8) | b[o + 1], long2 = (b: Uint8Array, o: number): number => ((word2(b, o) << 16) | word2(b, o + 2)) >>> 0
const says = (b: Uint8Array, o: number, n: number): string => String.fromCharCode(...b.subarray(o, o + n))
type Raw = { width: number; height: number; channels: 1 | 2 | 3 | 4; bits: 8 | 16; data: Uint8Array | Uint16Array }
const short = (): never => { throw new Error("está cortado") }
function canvas(width: number, height: number, most: number): Uint8Array {
  if (!(width > 0 && height > 0)) throw new Error("está dañado")
  if (width * height > most) throw new Error(`mide ${width} × ${height}, demasiado`)
  return new Uint8Array(width * height * 4)
}
/** Sin los canales que no dicen nada. */
function slim({ width, height, px, alpha }: Drawn): Raw {
  if (alpha) return { width, height, channels: 4, bits: 8, data: px }
  const out = new Uint8Array(width * height * 3)
  for (let i = 0, a = 0, b = 0; i < width * height; i++, a += 4, b += 3) (out[b] = px[a]), (out[b + 1] = px[a + 1]), (out[b + 2] = px[a + 2])
  return { width, height, channels: 3, bits: 8, data: out }
}
/** Cómo se llega a un color de unos pocos bits dentro de un número. */
function field(mask: number): (v: number) => number {
  if (!mask) return () => 0
  const low = 31 - Math.clz32(mask & -mask), top = mask >>> low
  return (v) => Math.round((((v & mask) >>> low) * 255) / top)
}

function bmp(b: Uint8Array, most: number): Raw {
  const head = long(b, 14), old = head === 12, width = old ? word(b, 18) : long(b, 18) | 0, tall = old ? word(b, 20) : long(b, 22) | 0, height = Math.abs(tall), bpp = old ? word(b, 24) : word(b, 28), how = old ? 0 : long(b, 30), px = canvas(width, height, most)
  if (![1, 2, 4, 8, 16, 24, 32].includes(bpp) || ![0, 1, 2, 3, 6].includes(how)) throw new Error("es un BMP de una clase que no se conoce")
  const masks = how === 3 || how === 6 || head >= 108 ? [54, 58, 62, 66].map((o, i) => (i === 3 && head < 56 && how !== 6 ? 0 : long(b, o))) : bpp === 16 ? [0x7c00, 0x3e0, 0x1f, 0] : [0xff0000, 0xff00, 0xff, 0], use = how === 3 || how === 6 || (head >= 108 && masks[0]) ? masks : bpp === 16 ? [0x7c00, 0x3e0, 0x1f, 0] : [0xff0000, 0xff00, 0xff, 0]
  const [r, g, bl, a] = use.map(field), start = long(b, 10), stride = Math.ceil((width * bpp) / 32) * 4, each = old ? 3 : 4, table = 14 + head + (how === 3 && head === 40 ? 12 : how === 6 && head === 40 ? 16 : 0)
  const paint = (o: number, i: number): void => { const c = table + i * each; if (c + 3 > start && start > table) return; px[o] = b[c + 2]; px[o + 1] = b[c + 1]; px[o + 2] = b[c]; px[o + 3] = 255 }
  let alpha = false
  if (how === 1 || how === 2) {
    // Seguidos de puntos iguales; lo que se salta queda del primer color
    for (let i = 0; i < width * height; i++) paint(i * 4, 0)
    for (let p = start, x = 0, y = height - 1; p + 1 < b.length && y >= 0; ) {
      const n = b[p++], v = b[p++], put = (i: number): void => { if (x < width && y >= 0) paint((y * width + x) * 4, i); x++ }
      if (n) for (let k = 0; k < n; k++) put(how === 1 ? v : k & 1 ? v & 15 : v >> 4)
      else if (v === 0) (x = 0), y--
      else if (v === 1) break
      else if (v === 2) (x += b[p++]), (y -= b[p++])
      else {
        for (let k = 0; k < v; k++) put(how === 1 ? b[p + k] : k & 1 ? b[p + (k >> 1)] & 15 : b[p + (k >> 1)] >> 4)
        const size = how === 1 ? v : (v + 1) >> 1
        p += size + (size & 1)
      }
    }
    return slim({ width, height, px, alpha })
  }
  if (start + stride * height > b.length + 3) short()
  for (let y = 0; y < height; y++) {
    const row = start + (tall < 0 ? y : height - 1 - y) * stride
    for (let x = 0, o = y * width * 4; x < width; x++, o += 4) {
      if (bpp <= 8) paint(o, (b[row + ((x * bpp) >> 3)] >> (8 - bpp - ((x * bpp) & 7))) & ((1 << bpp) - 1))
      else if (bpp === 24) (px[o] = b[row + x * 3 + 2]), (px[o + 1] = b[row + x * 3 + 1]), (px[o + 2] = b[row + x * 3]), (px[o + 3] = 255)
      else {
        const v = bpp === 16 ? word(b, row + x * 2) : long(b, row + x * 4)
        px[o] = r(v)
        px[o + 1] = g(v)
        px[o + 2] = bl(v)
        px[o + 3] = use[3] ? a(v) : 255
        if (use[3] && (px[o + 3] || head >= 108)) alpha = true
      }
    }
  }
  // Hay quien deja la opacidad a cero queriendo decir que no la hay
  if (use[3] && !alpha && head < 108) for (let i = 3; i < px.length; i += 4) px[i] = 255
  return slim({ width, height, px, alpha })
}

function gif(b: Uint8Array, most: number): Raw {
  const width = word(b, 6), height = word(b, 8), px = canvas(width, height, most), size = b[10] & 128 ? 2 << (b[10] & 7) : 0
  let clear = -1, alpha = false
  for (let p = 13 + size * 3; p < b.length; ) {
    const what = b[p++]
    if (what === 0x21) {
      if (b[p] === 0xf9) clear = b[p + 2] & 1 ? b[p + 5] : -1
      for (p++; b[p]; ) p += b[p] + 1
      p++
      continue
    }
    if (what !== 0x2c) break
    const x0 = word(b, p), y0 = word(b, p + 2), w = word(b, p + 4), h = word(b, p + 6), flags = b[p + 8], own = flags & 128 ? 2 << (flags & 7) : 0, table = own ? p + 9 : 13, count = own || size
    p += 9 + own * 3
    const least = b[p++], codes: Uint8Array[] = []
    while (b[p]) (codes.push(b.subarray(p + 1, p + 1 + b[p])), (p += b[p] + 1))
    const data = Buffer.concat(codes), out = new Uint8Array(w * h), from = new Uint16Array(4096), last = new Uint8Array(4096), stack = new Uint8Array(4097), stop = 1 << least
    if (least > 11 || w * h > most) throw new Error("está dañado")
    for (let i = 0; i < stop; i++) last[i] = i
    let bits = least + 1, next = stop + 2, was = -1, first = 0, acc = 0, have = 0, at = 0
    for (let i = 0; at < out.length; ) {
      while (have < bits && i < data.length) (acc |= data[i++] << have), (have += 8)
      if (have < bits) break
      const code = acc & ((1 << bits) - 1)
      acc >>>= bits
      have -= bits
      if (code === stop) (bits = least + 1), (next = stop + 2), (was = -1)
      else if (code === stop + 1) break
      else {
        if (code > next || (code === next && was < 0)) throw new Error("está dañado")
        let n = 0, c = code
        if (code === next) (stack[n++] = first), (c = was)
        while (c >= stop) (stack[n++] = last[c]), (c = from[c])
        first = last[c]
        stack[n++] = first
        if (was >= 0 && next < 4096) {
          from[next] = was
          last[next++] = first
          if (next === 1 << bits && bits < 12) bits++
        }
        while (n && at < out.length) out[at++] = stack[--n]
        was = code
      }
    }
    // Por tandas: una de cada ocho filas, las de en medio…
    const rows = flags & 64 ? [[0, 8], [4, 8], [2, 4], [1, 2]].flatMap(([a, s]) => Array.from({ length: Math.max(0, Math.ceil((h - a) / s)) }, (_, i) => a + i * s)) : null
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = out[y * w + x], Y = y0 + (rows ? rows[y] : y), X = x0 + x
      if (i === clear || X >= width || Y >= height || i >= count) continue
      px.set([b[table + i * 3], b[table + i * 3 + 1], b[table + i * 3 + 2], 255], (Y * width + X) * 4)
    }
    for (let i = 3; i < px.length; i += 4) if (!px[i]) { alpha = true; break }
    return slim({ width, height, px, alpha })
  }
  throw new Error("no lleva ninguna imagen")
}

/** Un TGA no lleva nada que lo delate: hay que mirar si su cabecera tiene sentido. */
export const looksTGA = (b: Uint8Array): boolean => b.length > 18 && b[1] <= 1 && [1, 2, 3, 9, 10, 11].includes(b[2]) && [8, 15, 16, 24, 32].includes(b[16]) && word(b, 12) > 0 && word(b, 14) > 0 && (b[2] & 7) === (b[1] ? 1 : b[2] & 7) && !(b[17] & 0xc0)
function tga(b: Uint8Array, most: number): Raw {
  const kind = b[2] & 7, packed = b[2] > 8, width = word(b, 12), height = word(b, 14), bpp = b[16], px = canvas(width, height, most), size = (bpp + 7) >> 3, mapAt = 18 + b[0], mapSize = (b[7] + 7) >> 3, map0 = word(b, 3), veil = (b[17] & 15) > 0, up = !(b[17] & 32), back = (b[17] & 16) > 0
  let p = mapAt + (b[1] ? word(b, 5) * mapSize : 0), alpha = false
  const color = (at: number, n: number, o: number): void => {
    if (n === 1) px[o] = px[o + 1] = px[o + 2] = b[at]
    else if (n === 2) { const v = word(b, at); (px[o] = Math.round((((v >> 10) & 31) * 255) / 31)), (px[o + 1] = Math.round((((v >> 5) & 31) * 255) / 31)), (px[o + 2] = Math.round(((v & 31) * 255) / 31)) }
    else (px[o] = b[at + 2]), (px[o + 1] = b[at + 1]), (px[o + 2] = b[at])
    px[o + 3] = n === 4 && veil ? b[at + 3] : 255
    if (px[o + 3] < 255) alpha = true
  }
  let run = 0, raw = 0
  for (let i = 0; i < width * height; i++) {
    if (packed && !run && !raw) { const v = b[p++]; v & 128 ? (run = (v & 127) + 1) : (raw = v + 1) }
    if (p + size > b.length) short()
    const x = i % width, y = (i - x) / width, o = ((up ? height - 1 - y : y) * width + (back ? width - 1 - x : x)) * 4
    if (kind === 1) color(mapAt + ((size === 1 ? b[p] : word(b, p)) - map0) * mapSize, mapSize, o)
    else color(p, size, o)
    if (run) { if (!--run) p += size } else { p += size; if (raw) raw-- }
  }
  if (kind === 3) { const data = new Uint8Array(width * height); for (let i = 0; i < data.length; i++) data[i] = px[i * 4]; return { width, height, channels: 1, bits: 8, data } }
  return slim({ width, height, px, alpha })
}

function psd(b: Uint8Array, most: number): Raw {
  const huge = word2(b, 4) === 2, count = word2(b, 12), height = long2(b, 14), width = long2(b, 18), bits = word2(b, 22), mode = word2(b, 24), n = width * height
  if (![8, 16].includes(bits) || ![1, 2, 3, 4].includes(mode)) throw new Error("es un PSD de una clase que no se lee")
  if (!(n > 0) || n > most) throw new Error(`mide ${width} × ${height}, demasiado`)
  const mapAt = 30
  let p = 26
  p += 4 + long2(b, p)
  p += 4 + long2(b, p)
  const lay = p, size = huge ? long2(b, p) * 2 ** 32 + long2(b, p + 4) : long2(b, p)
  // Con un número de capas negativo, el primer canal de más es la transparencia de la imagen junta
  const info = lay + (huge ? 8 : 4), layers = size >= 6 ? (word2(b, info + (huge ? 8 : 4)) << 16) >> 16 : 0
  p = info + size
  const how = word2(b, p), color = mode === 3 ? 3 : mode === 4 ? 4 : 1, own = Math.min(count, color + (layers < 0 ? 1 : 0)), line = width * (bits >> 3), planes: Uint8Array[] = []
  p += 2
  if (how > 1) throw new Error("es un PSD de una clase que no se lee")
  if (how) {
    const each = huge ? 4 : 2, sizes = (i: number): number => (huge ? long2(b, p + i * 4) : word2(b, p + i * 2))
    let at = p + count * height * each
    for (let c = 0; c < own; c++) {
      const out = new Uint8Array(line * height)
      for (let y = 0; y < height; y++) {
        const end = at + sizes(c * height + y)
        for (let o = y * line, q = at; q < end && o < (y + 1) * line; ) { const v = (b[q++] << 24) >> 24; if (v >= 0) { out.set(b.subarray(q, Math.min(q + v + 1, end)), o); (q += v + 1), (o += v + 1) } else if (v > -128) { out.fill(b[q++], o, Math.min(o + 1 - v, (y + 1) * line)); o += 1 - v } }
        at = end
      }
      planes.push(out)
    }
  } else for (let c = 0; c < own; c++) planes.push(b.subarray(p + c * line * height, p + (c + 1) * line * height))
  if (planes.length < Math.min(count, color) || planes.some((x) => x.length < line * height)) short()
  const top = bits === 8 ? 255 : 65535, get = (c: number, i: number): number => (bits === 8 ? planes[c][i] : word2(planes[c], i * 2)), veil = own > color, base = mode === 3 || mode === 4 || mode === 2 ? 3 : 1, k = base + (veil ? 1 : 0), data = bits === 8 ? new Uint8Array(n * k) : new Uint16Array(n * k), pal = b.subarray(mapAt, mapAt + 768)
  for (let i = 0; i < n; i++) {
    const a = veil ? get(color, i) : top
    for (let c = 0; c < base; c++) {
      const v = mode === 2 ? pal[c * 256 + get(0, i)] : mode === 4 ? Math.round((get(c, i) * get(3, i)) / top) : get(c, i)
      // La imagen junta va puesta sobre blanco
      data[i * k + c] = veil && a && mode !== 2 ? Math.max(0, Math.min(top, Math.round(((v - top + a) * top) / a))) : v
    }
    if (veil) data[i * k + base] = a
  }
  return { width, height, channels: k as Raw["channels"], bits: bits as 8 | 16, data }
}

/** Los cuatro colores de un bloque de 4 × 4 de los de siempre (BC1), y cuál toca a cada punto. */
function block(b: Uint8Array, p: number, solid: boolean, put: (i: number, r: number, g: number, b: number, a: number) => void): void {
  const a = word(b, p), c = word(b, p + 2), open = (v: number): number[] => { const r = v >> 11, g = (v >> 5) & 63, l = v & 31; return [(r << 3) | (r >> 2), (g << 2) | (g >> 4), (l << 3) | (l >> 2)] }, A = open(a), C = open(c), four = solid || a > c, bits = long(b, p + 4)
  const all = [A, C, A.map((v, i) => (four ? Math.round((2 * v + C[i]) / 3) : Math.round((v + C[i]) / 2))), four ? A.map((v, i) => Math.round((v + 2 * C[i]) / 3)) : [0, 0, 0]]
  for (let i = 0; i < 16; i++) { const k = (bits >>> (i * 2)) & 3, v = all[k]; put(i, v[0], v[1], v[2], !four && k === 3 ? 0 : 255) }
}
/** Un canal suelto de 4 × 4 (BC4): dos valores y los de en medio. */
function ramp(b: Uint8Array, p: number, put: (i: number, v: number) => void): void {
  const a = b[p], c = b[p + 1], all = [a, c, ...Array.from({ length: a > c ? 6 : 4 }, (_, i) => (a > c ? Math.round(((6 - i) * a + (i + 1) * c) / 7) : Math.round(((4 - i) * a + (i + 1) * c) / 5))), ...(a > c ? [] : [0, 255])]
  let low = b[p + 2] | (b[p + 3] << 8) | (b[p + 4] << 16), high = b[p + 5] | (b[p + 6] << 8) | (b[p + 7] << 16)
  for (let i = 0; i < 8; i++) (put(i, all[low & 7]), put(i + 8, all[high & 7]), (low >>= 3), (high >>= 3))
}
function dds(b: Uint8Array, most: number): Raw {
  const height = long(b, 12), width = long(b, 16), flags = long(b, 80), px = canvas(width, height, most), code = flags & 4 ? says(b, 84, 4) : "", dx = code === "DX10" ? long(b, 128) : 0, at = code === "DX10" ? 148 : 128
  const kind = ({ DXT1: 1, DXT2: 2, DXT3: 2, DXT4: 3, DXT5: 3, ATI1: 4, BC4U: 4, ATI2: 5, BC5U: 5 } as Record<string, number>)[code] ?? ({ 70: 1, 71: 1, 72: 1, 73: 2, 74: 2, 75: 2, 76: 3, 77: 3, 78: 3, 79: 4, 80: 4, 82: 5, 83: 5, 97: 7, 98: 7, 99: 7 } as Record<number, number>)[dx] ?? 0
  let alpha = false
  if (kind) {
    const four = new Uint8Array(64), size = kind === 1 || kind === 4 ? 8 : 16, cols = (width + 3) >> 2, rows = (height + 3) >> 2
    if (at + cols * rows * size > b.length) short()
    for (let by = 0, p = at; by < rows; by++) for (let bx = 0; bx < cols; bx++, p += size) {
      const seat = (i: number): number => { const x = bx * 4 + (i & 3), y = by * 4 + (i >> 2); return x < width && y < height ? (y * width + x) * 4 : -1 }, one = (c: number) => (i: number, v: number): void => { const o = seat(i); if (o >= 0) px[o + c] = v }
      if (kind === 7) {
        bc7(b, p, four)
        for (let i = 0; i < 16; i++) { const o = seat(i); if (o >= 0) for (let c = 0; c < 4; c++) px[o + c] = four[i * 4 + c] }
      } else if (kind < 4) block(b, p + (kind > 1 ? 8 : 0), kind > 1, (i, r, g, l, a) => { const o = seat(i); if (o >= 0) (px[o] = r), (px[o + 1] = g), (px[o + 2] = l), (px[o + 3] = a) })
      if (kind === 2) for (let i = 0; i < 16; i++) one(3)(i, ((b[p + (i >> 1)] >> ((i & 1) * 4)) & 15) * 17)
      else if (kind === 3) ramp(b, p, one(3))
      else if (kind === 4) ramp(b, p, (i, v) => { const o = seat(i); if (o >= 0) (px[o] = px[o + 1] = px[o + 2] = v), (px[o + 3] = 255) })
      else if (kind === 5) {
        ramp(b, p, one(0))
        ramp(b, p + 8, one(1))
        // Un mapa de normales con dos ejes: el tercero sale de ellos
        for (let i = 0; i < 16; i++) { const o = seat(i); if (o >= 0) { const x = px[o] / 127.5 - 1, y = px[o + 1] / 127.5 - 1; (px[o + 2] = Math.round(127.5 + 127.5 * Math.sqrt(Math.max(0, 1 - x * x - y * y)))), (px[o + 3] = 255) } }
      }
    }
    for (let i = 3; i < px.length; i += 4) if (px[i] < 255) { alpha = true; break }
    return slim({ width, height, px, alpha })
  }
  const bpp = dx === 28 || dx === 29 || dx === 87 || dx === 91 ? 32 : code ? 0 : long(b, 88), masks = dx === 28 || dx === 29 ? [0xff, 0xff00, 0xff0000, 0xff000000] : dx ? [0xff0000, 0xff00, 0xff, 0xff000000] : [long(b, 92), long(b, 96), long(b, 100), flags & 1 ? long(b, 104) : 0]
  if (![8, 16, 24, 32].includes(bpp)) throw new Error(`es un DDS comprimido de una manera que no se lee (${code === "DX10" ? `DXGI ${dx}` : code})`)
  const size = bpp >> 3, [r, g, l, a] = masks.map(field), gray = !masks[1]
  if (at + width * height * size > b.length) short()
  for (let i = 0, p = at, o = 0; i < width * height; i++, p += size, o += 4) {
    const v = size === 1 ? b[p] : size === 2 ? word(b, p) : size === 3 ? word(b, p) | (b[p + 2] << 16) : long(b, p)
    px[o] = r(v)
    px[o + 1] = gray ? px[o] : g(v)
    px[o + 2] = gray ? px[o] : l(v)
    px[o + 3] = masks[3] ? a(v) : 255
    if (px[o + 3] < 255) alpha = true
  }
  return slim({ width, height, px, alpha })
}

function pnm(b: Uint8Array, most: number): Raw {
  const kind = b[1] - 48, numbers: number[] = []
  let p = 2
  const number = (): number => {
    for (;;) {
      if (p >= b.length) short()
      if (b[p] === 35) while (p < b.length && b[p] !== 10) p++
      else if (b[p] <= 32) p++
      else break
    }
    let v = 0
    if (b[p] < 48 || b[p] > 57) throw new Error("está dañado")
    while (b[p] >= 48 && b[p] <= 57) v = v * 10 + b[p++] - 48
    return v
  }
  for (let i = 0; i < (kind === 1 || kind === 4 ? 2 : 3); i++) numbers.push(number())
  const [width, height, top = 1] = numbers, k = kind === 3 || kind === 6 ? 3 : 1, n = width * height * k, wide = top > 255
  if (!(width * height > 0) || width * height > most || top > 65535) throw new Error(`mide ${width} × ${height}, demasiado`)
  const data = wide ? new Uint16Array(n) : new Uint8Array(n), full = wide ? 65535 : 255
  p++
  if (kind > 3 && b.length - p < (kind === 4 ? ((width + 7) >> 3) * height : n * (wide ? 2 : 1))) short()
  for (let i = 0; i < n; i++) {
    if (kind === 1) { while (b[p] !== 48 && b[p] !== 49) if (p++ > b.length) short(); data[i] = b[p++] === 49 ? 0 : 255 }
    else if (kind === 4) { const x = i % width, y = (i - x) / width; data[i] = (b[p + y * ((width + 7) >> 3) + (x >> 3)] >> (7 - (x & 7))) & 1 ? 0 : 255 }
    else data[i] = Math.round(((kind < 4 ? number() : wide ? word2(b, p + i * 2) : b[p + i]) * full) / top)
  }
  return { width, height, channels: k, bits: wide ? 16 : 8, data }
}

function qoi(b: Uint8Array, most: number): Raw {
  const width = long2(b, 4), height = long2(b, 8), px = canvas(width, height, most), seen = new Uint8Array(256)
  let r = 0, g = 0, l = 0, a = 255, run = 0, p = 14, alpha = false
  for (let o = 0; o < px.length; o += 4) {
    if (run) run--
    else {
      if (p >= b.length) short()
      const v = b[p++]
      if (v === 254 || v === 255) { (r = b[p]), (g = b[p + 1]), (l = b[p + 2]); p += 3; if (v === 255) a = b[p++] }
      else if (v < 64) { const i = v * 4; (r = seen[i]), (g = seen[i + 1]), (l = seen[i + 2]), (a = seen[i + 3]) }
      else if (v < 128) (r = (r + ((v >> 4) & 3) - 2) & 255), (g = (g + ((v >> 2) & 3) - 2) & 255), (l = (l + (v & 3) - 2) & 255)
      else if (v < 192) { const d = (v & 63) - 32, w = b[p++]; (r = (r + d - 8 + (w >> 4)) & 255), (g = (g + d) & 255), (l = (l + d - 8 + (w & 15)) & 255) }
      else run = v & 63
      seen.set([r, g, l, a], ((r * 3 + g * 5 + l * 7 + a * 11) & 63) * 4)
    }
    px[o] = r
    px[o + 1] = g
    px[o + 2] = l
    px[o + 3] = a
    if (a < 255) alpha = true
  }
  return slim({ width, height, px, alpha })
}

function sgi(b: Uint8Array, most: number): Raw {
  const packed = b[2] === 1, bpc = b[3], width = word2(b, 6), height = Math.max(1, word2(b, 8)), k = (word2(b, 4) < 3 ? 1 : Math.min(4, word2(b, 10))) as Raw["channels"], n = width * height
  if (!(n > 0) || n > most || (bpc !== 1 && bpc !== 2)) throw new Error("está dañado")
  const data = bpc === 1 ? new Uint8Array(n * k) : new Uint16Array(n * k)
  for (let c = 0; c < k; c++) for (let y = 0; y < height; y++) {
    const row = height - 1 - y, i = c * height + y, get = (p: number): number => (p + bpc > b.length ? short() : bpc === 1 ? b[p] : word2(b, p))
    let o = (row * width) * k + c
    const end = o + width * k
    if (!packed) for (let x = 0, p = 512 + i * width * bpc; x < width; x++, p += bpc, o += k) data[o] = get(p)
    else for (let p = long2(b, 512 + i * 4); o < end; ) {
      const v = get(p), m = v & 127
      p += bpc
      if (!m) break
      for (let j = 0; j < m && o < end; j++, o += k) { data[o] = get(p); if (v & 128) p += bpc }
      if (!(v & 128)) p += bpc
    }
  }
  return { width, height, channels: k, bits: bpc === 1 ? 8 : 16, data }
}

/** Lee una de estas por su contenido. null si no es ninguna. `name`: con su terminación, que un TGA no se conoce por dentro. */
export function readPlain(b: Uint8Array, name: string, most: number): Raw | null {
  if (isWebP(b)) return slim(readWebP(b, most))
  const four = b.length > 16 ? says(b, 0, 4) : ""
  if (four.startsWith("BM") && [12, 40, 52, 56, 64, 108, 124].includes(long(b, 14))) return bmp(b, most)
  if (four === "GIF8") return gif(b, most)
  if (four === "8BPS") return psd(b, most)
  if (four === "DDS ") return dds(b, most)
  if (four === "qoif") return qoi(b, most)
  if (/^P[1-6]\s/.test(four)) return pnm(b, most)
  if (word2(b, 0) === 474 && b[2] < 2) return sgi(b, most)
  if ((b[0] === 0xff && b[1] === 0x4f && b[2] === 0xff && b[3] === 0x51) || says(b, 4, 4) === "jP  ") return readJP2(b, most)
  if (four === "SDPX" || four === "XPDS") return readDPX(b, most)
  if (long2(b, 0) === 0x802a5fd7 || long(b, 0) === 0x802a5fd7) return readCineon(b, most)
  if (/\.(tga|targa|icb|vda|vst)$/i.test(name) || says(b, Math.max(0, b.length - 18), 16) === "TRUEVISION-XFILE") { if (looksTGA(b)) return tga(b, most) }
  return null
}
