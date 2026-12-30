// Una foto lista para medir en ella: a un tamaño manejable, en luz lineal y en un espacio de color donde «lo mismo de
// distinto» es la misma distancia (Oklab). Las coordenadas que ve una IA son siempre las de la imagen original.

import type { Image } from "../io/image.ts"
import { linearToSrgb, srgbToLinear } from "../tex/color.ts"

export type Picture = {
  w: number
  h: number
  /** Luz lineal, 3 por píxel. */
  rgb: Float32Array
  /** Oklab × 100, 3 por píxel: claridad de 0 a 100, verde-rojo y azul-amarillo. */
  lab: Float32Array
  /** De 0 a 1, o null si es opaca. */
  alpha: Float32Array | null
  /** Tamaño de la imagen original. */
  full: [number, number]
}

/** Luz lineal → Oklab × 100, en `out[o…]`. */
export function toLab(r: number, g: number, b: number, out: Float32Array | Float64Array | number[], o = 0): void {
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b), m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b), s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
  out[o] = 100 * (0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s)
  out[o + 1] = 100 * (1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s)
  out[o + 2] = 100 * (0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s)
}

/** Reduce (nunca amplía) a `side` píxeles de lado mayor. */
export function pictureFrom(im: Image, side: number): Picture {
  const { width: W, height: H } = im, k = Math.min(1, side / Math.max(W, H)), w = Math.max(1, Math.round(W * k)), h = Math.max(1, Math.round(H * k)), { rgb, alpha } = resized(im, w, h)
  return { w, h, rgb, lab: labOf(rgb), alpha: alpha?.some((v) => v < 0.98) ? alpha : null, full: [W, H] }
}

/** Una imagen (o un trozo: izquierda, arriba, derecha, abajo, de 0 a 1) a ese tamaño, promediando la luz de verdad. */
export function resized(im: Image, w: number, h: number, box: readonly [number, number, number, number] = [0, 0, 1, 1]): { rgb: Float32Array; alpha: Float32Array | null } {
  const { width: W, height: H, channels: c, data } = im, top = im.bits === 16 ? 65535 : 255, left = box[0] * W, wide = (box[2] - box[0]) * W, up = box[1] * H, tall = (box[3] - box[1]) * H
  const light = Float32Array.from({ length: top + 1 }, (_, i) => srgbToLinear(i / top)), hasAlpha = c === 2 || c === 4, grey = c < 3
  const rgb = new Float32Array(w * h * 3), alpha = hasAlpha ? new Float32Array(w * h) : null
  // Primero a lo ancho y después a lo alto: cada píxel de salida es la media del trozo que tapa
  const rows = new Float32Array(w * H * 4)
  for (let x = 0; x < w; x++) {
    const a = left + (x * wide) / w, b = left + ((x + 1) * wide) / w, i0 = Math.min(W - 1, Math.floor(a)), i1 = Math.min(W, Math.max(i0 + 1, Math.ceil(b - 1e-9)))
    for (let y = 0; y < H; y++) {
      let r = 0, g = 0, bl = 0, al = 0, n = 0
      for (let i = i0; i < i1; i++) {
        const u = Math.min(i + 1, b) - Math.max(i, a), o = (y * W + i) * c, q = hasAlpha ? data[o + c - 1] / top : 1
        r += u * q * light[data[o]]
        g += u * q * light[data[o + (grey ? 0 : 1)]]
        bl += u * q * light[data[o + (grey ? 0 : 2)]]
        al += u * q
        n += u
      }
      const o = (y * w + x) * 4
      rows[o] = r / n
      rows[o + 1] = g / n
      rows[o + 2] = bl / n
      rows[o + 3] = al / n
    }
  }
  for (let y = 0; y < h; y++) {
    const a = up + (y * tall) / h, b = up + ((y + 1) * tall) / h, i0 = Math.min(H - 1, Math.floor(a)), i1 = Math.min(H, Math.max(i0 + 1, Math.ceil(b - 1e-9)))
    for (let x = 0; x < w; x++) {
      let r = 0, g = 0, bl = 0, al = 0, n = 0
      for (let i = i0; i < i1; i++) {
        const u = Math.min(i + 1, b) - Math.max(i, a), o = (i * w + x) * 4
        r += u * rows[o]
        g += u * rows[o + 1]
        bl += u * rows[o + 2]
        al += u * rows[o + 3]
        n += u
      }
      const i = y * w + x, q = al > 1e-6 ? 1 / al : 0
      rgb[i * 3] = r * q
      rgb[i * 3 + 1] = g * q
      rgb[i * 3 + 2] = bl * q
      if (alpha) alpha[i] = al / n
    }
  }
  return { rgb, alpha }
}

/** El mismo dibujo en Oklab. */
export function labOf(rgb: Float32Array): Float32Array {
  const lab = new Float32Array(rgb.length)
  for (let i = 0; i < rgb.length; i += 3) toLab(Math.max(0, rgb[i]), Math.max(0, rgb[i + 1]), Math.max(0, rgb[i + 2]), lab, i)
  return lab
}

/** Suaviza un canal con una campana de `sigma` píxeles. `step`: canales por píxel; `c`: cuál. */
export function blur(src: Float32Array, w: number, h: number, sigma: number, step = 1, c = 0): Float32Array {
  const r = Math.max(1, Math.ceil(sigma * 3)), k = Float32Array.from({ length: r + 1 }, (_, i) => Math.exp((-i * i) / (2 * sigma * sigma)))
  const a = new Float32Array(w * h), out = new Float32Array(w * h)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let s = 0, n = 0
    for (let d = -r; d <= r; d++) {
      const i = x + d
      if (i < 0 || i >= w) continue
      const q = k[d < 0 ? -d : d]
      s += q * src[(y * w + i) * step + c]
      n += q
    }
    a[y * w + x] = s / n
  }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let s = 0, n = 0
    for (let d = -r; d <= r; d++) {
      const i = y + d
      if (i < 0 || i >= h) continue
      const q = k[d < 0 ? -d : d]
      s += q * a[i * w + x]
      n += q
    }
    out[y * w + x] = s / n
  }
  return out
}

/** La mitad de grande, promediando de cuatro en cuatro. */
export function halve(p: Picture): Picture {
  const w = Math.max(1, p.w >> 1), h = Math.max(1, p.h >> 1), rgb = new Float32Array(w * h * 3), alpha = p.alpha ? new Float32Array(w * h) : null
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const a = (y * 2 * p.w + x * 2), b = a + Math.min(1, p.w - 1), c = a + p.w * Math.min(1, p.h - 1), d = c + (b - a), o = y * w + x
    for (let k = 0; k < 3; k++) rgb[o * 3 + k] = (p.rgb[a * 3 + k] + p.rgb[b * 3 + k] + p.rgb[c * 3 + k] + p.rgb[d * 3 + k]) / 4
    if (alpha) alpha[o] = (p.alpha![a] + p.alpha![b] + p.alpha![c] + p.alpha![d]) / 4
  }
  return { w, h, rgb, lab: labOf(rgb), alpha, full: p.full }
}

/** Luz lineal → "#rrggbb". */
export function hexOf(r: number, g: number, b: number): string {
  return "#" + [r, g, b].map((v) => Math.round(Math.min(1, Math.max(0, linearToSrgb(Math.min(1, Math.max(0, v))))) * 255).toString(16).padStart(2, "0")).join("")
}
