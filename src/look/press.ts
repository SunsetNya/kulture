// Comprimir los puntos de una imagen (lo de dentro de un PNG) por trozos de unas cuantas filas, entre los hilos del corro. Los trozos no dependen de cuántos
// hilos haya: la misma imagen da siempre los mismos bytes.

import { constants, deflateRawSync } from "../core/zip.ts"
import { room, scratch, share } from "../side/pool.ts"

/** Bytes de cada trozo, más o menos: lo que se deja de encontrar repetido entre uno y otro no llega al 1 %. */
const PART = 1 << 18
type Pressing = {
  data: Uint8Array | Uint8ClampedArray
  /** Bytes de una fila, cuántas hay, de cuántas en cuántas se reparten y bytes por píxel. */
  stride: number
  h: number
  high: number
  channels: number
  photo: boolean
  /** Es una franja de una imagen mayor: si lleva delante la última fila de la anterior (1), y si detrás viene más. */
  lead?: 0 | 1
  more?: boolean
  /** Lo comprimido de cada trozo, de `cap` en `cap`, y de cada uno cuánto ocupa y su suma de control. */
  out: Uint8Array
  cap: number
  sums: Uint32Array
}
const BASE = 65521
/** La suma de control de zlib (Adler-32). */
export function adler(b: Uint8Array): number {
  let x = 1, y = 0
  for (let i = 0; i < b.length; ) {
    for (const end = Math.min(b.length, i + 5552); i < end; i++) {
      x += b[i]
      y += x
    }
    x %= BASE
    y %= BASE
  }
  return ((y << 16) | x) >>> 0
}
/** La de dos trozos seguidos, sabiendo la de cada uno y lo que mide el segundo. */
export function joined(a: number, b: number, length: number): number {
  const n = length % BASE, x = a & 0xffff, low = (x + (b & 0xffff) + BASE - 1) % BASE, high = (n * x + (a >>> 16) + (b >>> 16) + BASE - n) % BASE
  return ((high << 16) | low) >>> 0
}
export function pressParts({ data, stride, h, high, channels, photo, lead = 0, more = false, out, cap, sums }: Pressing, first: number, last: number): void {
  for (let k = first; k < last; k++) {
    const from = k * high, to = Math.min(h, from + high), raw = Buffer.allocUnsafe((stride + 1) * (to - from))
    for (let y = from, o = 1; y < to; y++, o += stride + 1) {
      const r = (y + lead) * stride
      if (!photo) {
        raw[o - 1] = 0
        raw.set(data.subarray(r, r + stride), o)
        continue
      }
      // Filtro 3 del PNG: cada byte menos la media del de la izquierda y el de arriba
      raw[o - 1] = 3
      for (let x = 0; x < stride; x++) raw[o + x] = data[r + x] - (((x >= channels ? data[r + x - channels] : 0) + (y + lead ? data[r + x - stride] : 0)) >> 1)
    }
    const small = deflateRawSync(raw, { ...(photo ? { level: 6, strategy: constants.Z_RLE } : { level: 3 }), finishFlush: to === h && !more ? constants.Z_FINISH : constants.Z_FULL_FLUSH })
    out.set(small, k * cap)
    sums[k * 2] = small.length
    sums[k * 2 + 1] = adler(raw)
  }
}
/** Los puntos de una imagen comprimidos como los quiere un PNG. `photo`: guarda la diferencia con los vecinos. */
export function pressed(data: Uint8Array | Uint8ClampedArray, stride: number, h: number, channels: number, photo: boolean): Buffer {
  const { parts, sum } = pressBand(data, stride, h, channels, photo), end = Buffer.alloc(4)
  end.writeUInt32BE(sum)
  return Buffer.concat([Uint8Array.of(0x78, 0x01), ...parts, end])
}
/** Una franja de `h` filas, sin principio ni final: sus trozos y su suma de control. `lead` y `more`, como en Pressing. */
export function pressBand(data: Uint8Array | Uint8ClampedArray, stride: number, h: number, channels: number, photo: boolean, lead: 0 | 1 = 0, more = false): { parts: Uint8Array[]; sum: number } {
  return scratch(() => {
    const high = Math.max(1, Math.ceil(PART / (stride + 1))), n = Math.max(1, Math.ceil(h / high)), whole = (stride + 1) * high, cap = whole + (whole >> 9) + 1024
    const out = room(Uint8Array, n * cap, false), sums = room(Uint32Array, n * 2, false)
    share("pressParts", pressParts, { data, stride, h, high, channels, photo, lead, more, out, cap, sums }, n, 1)
    let sum = 1
    const parts: Uint8Array[] = []
    for (let k = 0; k < n; k++) {
      parts.push(out.slice(k * cap, k * cap + sums[k * 2]))
      sum = joined(sum, sums[k * 2 + 1], (stride + 1) * (Math.min(h, (k + 1) * high) - k * high))
    }
    return { parts, sum }
  })
}
