// Codificador PNG mínimo (RGB de 8 bits) y lienzo con texto. Sin dependencias: solo zlib de Node.

import { crc32 } from "../core/zip.ts"
import { FONT_GLYPHS, FONT_HEIGHT } from "./font-data.ts"
import { pressed } from "./press.ts"

function chunk(type: string, data: Uint8Array): Buffer {
  const out = Buffer.alloc(12 + data.length)
  out.writeUInt32BE(data.length, 0)
  out.write(type, 4, "ascii")
  out.set(data, 8)
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length)
  return out
}

/**
 * Codifica una imagen de 8 bits por canal en PNG. `channels`: 1 gris, 3 RGB, 4 RGBA (alfa sin premultiplicar).
 * `data` va por filas de arriba abajo, `channels` bytes por píxel.
 * `kind`: "flat" para dibujos con zonas lisas (con más empeño saldría un 10 % menor y tardaría el triple); "photo" para renders y texturas: guarda la diferencia con los vecinos y
 * busca menos repeticiones (en una foto no las hay): cinco veces más rápido y un 30 % más pequeño.
 */
export function encodePNG(w: number, h: number, data: Uint8Array | Uint8ClampedArray, channels: 1 | 3 | 4 = 3, kind: "flat" | "photo" = "flat"): Buffer {
  if (data.length < w * h * channels) throw new Error(`encodePNG: faltan datos (${data.length} bytes para ${w}x${h}x${channels})`)
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(w, 0)
  ihdr.writeUInt32BE(h, 4)
  ihdr[8] = 8 // bits por canal
  ihdr[9] = channels === 1 ? 0 : channels === 3 ? 2 : 6 // gris, RGB o RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", pressed(data, w * channels, h, channels, kind === "photo")),
    chunk("IEND", new Uint8Array(0)),
  ])
}

/** Imagen RGB en memoria. */
/** Un texto recortado para que quepa en `width` píxeles. */
export function fitText(text: string, width: number): string {
  if (textWidth(text) <= width) return text
  let n = text.length
  while (n > 1 && textWidth(`${text.slice(0, n)}...`) > width) n--
  return `${text.slice(0, n)}...`
}

export class Canvas {
  w: number
  h: number
  /** 3 bytes por píxel. */
  px: Uint8ClampedArray

  constructor(w: number, h: number, fill: [number, number, number] = [0, 0, 0]) {
    this.w = w
    this.h = h
    this.px = new Uint8ClampedArray(w * h * 3)
    if (fill.some(Boolean)) for (let i = 0; i < this.px.length; i += 3) {
      this.px[i] = fill[0]
      this.px[i + 1] = fill[1]
      this.px[i + 2] = fill[2]
    }
  }

  blend(x: number, y: number, c: [number, number, number], a: number): void {
    if (x < 0 || y < 0 || x >= this.w || y >= this.h) return
    const i = (y * this.w + x) * 3
    this.px[i] += (c[0] - this.px[i]) * a
    this.px[i + 1] += (c[1] - this.px[i + 1]) * a
    this.px[i + 2] += (c[2] - this.px[i + 2]) * a
  }

  rect(x: number, y: number, w: number, h: number, c: [number, number, number], a = 1): void {
    for (let j = Math.max(0, y); j < Math.min(this.h, y + h); j++)
      for (let i = Math.max(0, x); i < Math.min(this.w, x + w); i++) this.blend(i, j, c, a)
  }

  line(x0: number, y0: number, x1: number, y1: number, c: [number, number, number], a = 1): void {
    const steps = Math.max(1, Math.ceil(Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0))))
    for (let s = 0; s <= steps; s++) this.blend(Math.round(x0 + ((x1 - x0) * s) / steps), Math.round(y0 + ((y1 - y0) * s) / steps), c, a)
  }

  /** Copia otro lienzo dentro de este. */
  paste(src: Canvas, ox: number, oy: number): void {
    for (let y = 0; y < src.h; y++) {
      if (y + oy < 0 || y + oy >= this.h) continue
      for (let x = 0; x < src.w; x++) {
        if (x + ox < 0 || x + ox >= this.w) continue
        const s = (y * src.w + x) * 3, d = ((y + oy) * this.w + x + ox) * 3
        this.px[d] = src.px[s]
        this.px[d + 1] = src.px[s + 1]
        this.px[d + 2] = src.px[s + 2]
      }
    }
  }

  /** Escribe texto. Con `box`, sobre una placa oscura para que se lea encima de cualquier cosa. */
  text(str: string, x: number, y: number, c: [number, number, number] = [255, 255, 255], box?: [number, number, number]): number {
    const width = textWidth(str)
    if (box) this.rect(x - 3, y - 1, width + 6, FONT_HEIGHT + 1, box, 0.78)
    let cx = x
    for (const ch of str) {
      const g = glyph(ch)
      for (let j = 0; j < FONT_HEIGHT; j++)
        for (let i = 0; i < g.w; i++) {
          const a = g.alpha[j * g.w + i]
          if (a) this.blend(cx + i, y + j, c, a / 15)
        }
      cx += g.w - 2
    }
    return width
  }

  toPNG(): Buffer {
    return encodePNG(this.w, this.h, this.px, 3)
  }
}

/** Los signos que no tienen dibujo propio, con el que más se les parece. */
const SIMILAR: Record<string, string> = { "–": "-", "—": "-", "−": "-", "«": '"', "»": '"', "“": '"', "”": '"', "‘": "'", "’": "'", "…": ".", "º": "°", "•": "·", "≥": ">", "≤": "<", "←": "<" }
/** El dibujo de una letra; si no está (ç, ã, ö), el de la misma sin su acento. */
const shape = (ch: string): { w: number; a: string } => FONT_GLYPHS[ch] ?? FONT_GLYPHS[SIMILAR[ch] ?? ch.normalize("NFD")[0]] ?? FONT_GLYPHS["?"]

const glyphCache = new Map<string, { w: number; alpha: Uint8Array }>()
function glyph(ch: string): { w: number; alpha: Uint8Array } {
  let g = glyphCache.get(ch)
  if (g) return g
  const src = shape(ch)
  const packed = Buffer.from(src.a, "base64")
  const alpha = new Uint8Array(src.w * FONT_HEIGHT)
  for (let i = 0; i < alpha.length; i++) alpha[i] = i % 2 === 0 ? packed[i >> 1] >> 4 : packed[i >> 1] & 15
  g = { w: src.w, alpha }
  glyphCache.set(ch, g)
  return g
}

export function textWidth(str: string): number {
  let w = 2
  for (const ch of str) w += shape(ch).w - 2
  return w
}

export { FONT_HEIGHT }
