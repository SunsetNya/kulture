// El cuarto oscuro: lo que se hace al revelar (post.ts) punto a punto, por filas, para repartirlo entre los hilos del corro (side/pool.ts). Cada fila sale igual
// la haga quien la haga.

import type { Tone } from "../core/scene.ts"
import { srgbToLinear } from "../tex/color.ts"
import { type Look, type Toner, encode255, encode65535, makeToner } from "./tone.ts"

const lum = (r: number, g: number, b: number) => 0.2126 * r + 0.7152 * g + 0.0722 * b

// ------------------------------------------------------------------ el resplandor

/** Una imagen de luz, tres números por punto. */
export type Level = { w: number; h: number; d: Float32Array }
/** Encoge `a` a la mitad de ancho en `b`, con un filtro 1-3-3-1: ni parpadea ni deja cuadros. */
export function shrinkAcross({ a, b }: { a: Level; b: Level }, from: number, to: number): void {
  for (let y = from; y < to; y++)
    for (let x = 0; x < b.w; x++) {
      const r = y * a.w, e = a.w - 1, c = x * 2
      const i0 = (r + (c > 0 ? c - 1 : 0)) * 3, i1 = (r + (c > e ? e : c)) * 3, i2 = (r + (c + 1 > e ? e : c + 1)) * 3, i3 = (r + (c + 2 > e ? e : c + 2)) * 3, o = (y * b.w + x) * 3
      for (let k = 0; k < 3; k++) b.d[o + k] = (a.d[i0 + k] + a.d[i3 + k] + 3 * (a.d[i1 + k] + a.d[i2 + k])) / 8
    }
}
/** Lo mismo de alto. */
export function shrinkDown({ a, b }: { a: Level; b: Level }, from: number, to: number): void {
  const row = b.w * 3
  for (let y = from; y < to; y++) {
    const e = a.h - 1, c = y * 2
    const i0 = (c > 0 ? c - 1 : 0) * row, i1 = (c > e ? e : c) * row, i2 = (c + 1 > e ? e : c + 1) * row, i3 = (c + 2 > e ? e : c + 2) * row, o = y * row
    for (let k = 0; k < row; k++) b.d[o + k] = (a.d[i0 + k] + a.d[i3 + k] + 3 * (a.d[i1 + k] + a.d[i2 + k])) / 8
  }
}
/** Agranda `b` al tamaño de `a` y las mezcla en `out`: `own` de la grande y `wide` de la agrandada. */
export function spreadRows({ a, b, out, own, wide }: { a: Level; b: Level; out: Level; own: number; wide: number }, from: number, to: number): void {
  const row = b.w * 3, line = new Float32Array(row), { d } = out
  for (let y = from; y < to; y++) {
    const fy = (y - 0.5) / 2, y0 = Math.max(0, Math.floor(fy)), y1 = Math.min(b.h - 1, y0 + 1), v = fy < 0 ? 0 : fy - y0
    const r0 = y0 * row, r1 = y1 * row
    for (let k = 0; k < row; k++) line[k] = b.d[r0 + k] * (1 - v) + b.d[r1 + k] * v
    for (let x = 0; x < a.w; x++) {
      const fx = (x - 0.5) / 2, x0 = Math.max(0, Math.floor(fx)), x1 = Math.min(b.w - 1, x0 + 1), u = fx < 0 ? 0 : fx - x0
      const o = (y * a.w + x) * 3
      for (let k = 0; k < 3; k++) d[o + k] = a.d[o + k] * own + (line[x0 * 3 + k] * (1 - u) + line[x1 * 3 + k] * u) * wide
    }
  }
}

/** Un trozo de una imagen: su sitio en la entera, en puntos, y lo que mide esta. `cut`: el recorte de la cámara. */
export function seatOf(cut: { x: number; y: number; w: number; h: number } | null | undefined, w: number, h: number): { x: number; y: number; width: number; height: number } {
  if (!cut) return { x: 0, y: 0, width: w, height: h }
  const width = Math.round(w / cut.w), height = Math.round(h / cut.h)
  return { x: Math.round(((cut.x * cut.w + 1 - cut.w) / 2) * width), y: Math.round(((1 - cut.y * cut.h - cut.h) / 2) * height), width, height }
}
/** El resplandor de una imagen pequeña, a su tamaño de verdad y solo en un trozo: del punto (`x0`, `y0`) de la pequeña, a pasos de `dx` y `dy`. */
export function haloRows({ a, out, w, x0, y0, dx, dy }: { a: Level; out: Float32Array; w: number; x0: number; y0: number; dx: number; dy: number }, from: number, to: number): void {
  for (let y = from, o = from * w * 3; y < to; y++) {
    const fy = Math.max(0, Math.min(a.h - 1, y0 + y * dy)), r = Math.min(a.h - 2 < 0 ? 0 : a.h - 2, Math.floor(fy)), v = fy - r, s = a.h > 1 ? a.w * 3 : 0
    for (let x = 0; x < w; x++, o += 3) {
      const fx = Math.max(0, Math.min(a.w - 1, x0 + x * dx)), c = Math.min(a.w - 2 < 0 ? 0 : a.w - 2, Math.floor(fx)), u = fx - c, i = (r * a.w + c) * 3, n = a.w > 1 ? 3 : 0
      for (let k = 0; k < 3; k++) out[o + k] = (a.d[i + k] * (1 - u) + a.d[i + n + k] * u) * (1 - v) + (a.d[i + s + k] * (1 - u) + a.d[i + s + n + k] * u) * v
    }
  }
}

// ------------------------------------------------------------------ a la pantalla

/** Lo que se cuenta de toda la imagen (puntos del sujeto, quemados, a oscuras, en los que se mira el ruido y no del todo opacos) y lo que se suma en cada fila (luz, ruido y lo cubierto). */
export const COUNTS = 5, SUMS = 3
export type Print = {
  w: number
  h: number
  /** Muestras por punto. */
  S: number
  alpha: Float32Array
  colorA: Float32Array
  colorB: Float32Array
  /** La luz por punto, por su cobertura, y su resplandor. */
  light: Float32Array
  halo: Float32Array | null
  shade: Float32Array | null
  bloom: number
  vignette: number
  tone: Tone
  gain: number
  look: Look
  transparent: boolean
  gradient: boolean
  useEnv: boolean
  /** Con aire por medio, el color de fondo pedido se pasa a la luz que daría ese color, y lo que no se alcance se suma después. */
  mixed: boolean
  bg: Float64Array
  /** Una foto de fondo, en vez de un color. */
  backdrop: Level | null
  top: Float64Array
  bottom: Float64Array
  crop: { x: number; y: number; w: number; h: number } | null
  /** Lo que sale: la imagen, y sus números. `reach`: de qué columna a cuál llega el sujeto en cada fila. */
  rgba: Uint8Array
  /** La misma imagen en 16 bits, si se va a guardar así: con la curva exacta y sin tramar. */
  deep: Uint16Array | null
  hist: Uint32Array
  counts: Int32Array
  sums: Float64Array
  reach: Int32Array
}

/** Tramado triangular de ±1 nivel, en un azulejo de 128 × 128 por canal: rompe las bandas de los degradados oscuros. */
const DITHER = (() => {
  const t = new Float32Array(128 * 128 * 3)
  const at = (i: number, k: number): number => {
    let h = Math.imul(i + 1, 0x9e3779b1) ^ Math.imul(k + 7, 0x85ebca6b)
    h ^= h >>> 15
    h = Math.imul(h, 0x2c1b3c6d)
    h ^= h >>> 12
    return (h >>> 8) / 16777216
  }
  for (let i = 0; i < t.length; i++) t[i] = at(i, 1) + at(i, 2) - 1
  return t
})()

/** La luz que, revelada con esa curva, sale de ese color (`max` como mucho: el blanco puro no se alcanza nunca). */
export function untone(tone: (r: number, g: number, b: number, out: Float64Array) => void, color: Float64Array, max: number, out: Float64Array): void {
  const got = new Float64Array(3)
  for (let c = 0; c < 3; c++) out[c] = color[c] > 1e-5 ? color[c] * max * 0.5 : 0
  for (let k = 0; k < 60; k++) {
    tone(out[0], out[1], out[2], got)
    for (let c = 0; c < 3; c++) out[c] = Math.min(max, out[c] * Math.min(4, Math.max(0.25, color[c] / Math.max(got[c], 1e-7))))
  }
}

/** Un color de fondo `v` con `k` veces su luz: exacto hasta su sitio y, por encima, se acerca al blanco sin pasarse. */
const lighten = (v: number, k: number): number => (k <= 1 || v >= 1 ? Math.min(v * k, Math.max(1, v)) : 1 - (1 - v) * Math.exp((-v * (k - 1)) / (1 - v)))

/** La curva de los últimos ajustes: hacerla son cuarenta mil cuentas, y cada hilo revela muchas filas con la misma. */
let last: { key: string; tone: Toner } | null = null
function toner(mode: Tone, gain: number, look: Look, exact: boolean): Toner {
  const key = `${exact} ${mode} ${gain} ${look.contrast} ${look.saturation} ${look.warmth} ${look.tint ?? 0} ${look.faded ?? 0} ${look.lift ?? 0} ${look.vivid ?? 0}`
  if (last?.key !== key) last = { key, tone: makeToner(mode, gain, look, exact) }
  return last.tone
}

/** Un punto cualquiera de una imagen, entre los cuatro que tiene alrededor. */
export function sampleAt({ w, h, d }: Level, x: number, y: number, out: Float64Array): void {
  const fx = x < 0 ? 0 : x > w - 1 ? w - 1 : x, fy = y < 0 ? 0 : y > h - 1 ? h - 1 : y, x0 = Math.floor(fx), y0 = Math.floor(fy), u = fx - x0, v = fy - y0, a = (y0 * w + x0) * 3, r = x0 + 1 < w ? 3 : 0, b = y0 + 1 < h ? w * 3 : 0
  for (let c = 0; c < 3; c++) out[c] = (d[a + c] * (1 - u) + d[a + r + c] * u) * (1 - v) + (d[a + b + c] * (1 - u) + d[a + b + r + c] * u) * v
}
/** De luz a puntos de pantalla, de la fila `from` a la `to`. */
export function printRows(p: Print, from: number, to: number): void {
  const { w, h, S, alpha, colorA, colorB, light, halo, shade, bloom, vignette, gain, transparent, gradient, useEnv, mixed, bg, backdrop, top, bottom, crop: cut, rgba, deep, sums, reach } = p, tone = toner(p.tone, gain, p.look, !!deep)
  const tm = new Float64Array(3), row = new Float64Array(3), behind = new Float64Array(3), shown = new Float64Array(3)
  if (mixed && !gradient) untone(tone, bg, 2 / gain, behind)
  // Lo que le queda de luz al suelo de detrás
  const SH = new Float64Array([1, 1, 1]), hist = new Uint32Array(256)
  let subj = 0, clipped = 0, dark = 0, probes = 0, clear = 0
  // El viñeteo va con la imagen entera, aunque solo se revele un trozo
  const half2 = ((w / (cut?.w ?? 1)) ** 2 + (h / (cut?.h ?? 1)) ** 2) / 4, midX = (w / 2) * (1 - (cut?.x ?? 0)), midY = (h / 2) * (1 + (cut?.y ?? 0)), seat = seatOf(cut, w, h)
  for (let y = from; y < to; y++) {
    let lumSum = 0, noise = 0, cover = 0, x0 = w, x1 = -1
    if (gradient) {
      const t = seat.height > 1 ? (seat.y + y) / (seat.height - 1) : 0
      for (let c = 0; c < 3; c++) row[c] = srgbToLinear(top[c] + (bottom[c] - top[c]) * t)
      if (mixed) untone(tone, row, 2 / gain, behind)
    } else row.set(bg)
    for (let x = 0; x < w; x++) {
      const i = y * w + x, k = i * 3
      const cov = alpha[i] >= S ? 1 : alpha[i] / S
      if (shade) for (let c = 0; c < 3; c++) SH[c] = shade[k + c]
      // En un fondo transparente solo cabe lo que oscurece
      const dim = Math.max(0, 1 - lum(SH[0], SH[1], SH[2]))
      cover += cov
      let fade = 1
      if (vignette > 0) {
        const dx = x + 0.5 - midX, dy = y + 0.5 - midY, r2 = (dx * dx + dy * dy) / half2
        fade = 1 - vignette * r2 * (0.4 + 0.6 * r2)
      }
      let or: number, og: number, ob: number, a8 = 255, solid = 1
      let l = 0, top3 = 0
      if (useEnv) {
        const g = fade * (1 - bloom)
        if (halo) tone(light[k] * g + halo[k] * bloom * fade, light[k + 1] * g + halo[k + 1] * bloom * fade, light[k + 2] * g + halo[k + 2] * bloom * fade, tm)
        else tone(light[k] * fade, light[k + 1] * fade, light[k + 2] * fade, tm)
        or = tm[0]
        og = tm[1]
        ob = tm[2]
        if (cov > 0.5) {
          l = lum(encode255(or), encode255(og), encode255(ob)) / 255
          top3 = Math.max(or, og, ob)
        }
      } else if (mixed) {
        // Una llama brilla aunque no tape nada, y el humo deja ver a medias: la luz y el fondo se suman antes de la curva
        const miss = 1 - cov, a = fade * (1 - bloom), e = halo ? bloom * fade : 0, q = transparent ? 0 : miss * fade
        tone(light[k] * a + (halo ? halo[k] * e : 0) + behind[0] * q * SH[0], light[k + 1] * a + (halo ? halo[k + 1] * e : 0) + behind[1] * q * SH[1], light[k + 2] * a + (halo ? halo[k + 2] * e : 0) + behind[2] * q * SH[2], tm)
        or = tm[0]
        og = tm[1]
        ob = tm[2]
        if (transparent) {
          // Lo que brilla sin tapar necesita algo de opacidad para verse
          const see = Math.min(1, Math.max(cov + miss * dim, or, og, ob)), inv = see > 1e-6 ? 1 / see : 0
          or *= inv
          og *= inv
          ob *= inv
          a8 = Math.round(see * 255)
          solid = see
        } else if (miss > 0) {
          tone(behind[0] * SH[0] * fade, behind[1] * SH[1] * fade, behind[2] * SH[2] * fade, shown)
          or += (lighten(row[0], SH[0]) * fade - shown[0]) * miss
          og += (lighten(row[1], SH[1]) * fade - shown[1]) * miss
          ob += (lighten(row[2], SH[2]) * fade - shown[2]) * miss
        }
        if (cov > 0.5) {
          l = lum(encode255(or), encode255(og), encode255(ob)) / 255
          top3 = Math.max(or, og, ob)
        }
      } else {
        // El sujeto con su curva y, aparte, el fondo: un color de fondo pedido tiene que salir exacto
        let r = 0, g = 0, b = 0
        if (cov > 0) {
          const q = (fade * (1 - bloom)) / cov, e = halo ? bloom * fade : 0
          tone(light[k] * q + (halo ? halo[k] * e : 0), light[k + 1] * q + (halo ? halo[k + 1] * e : 0), light[k + 2] * q + (halo ? halo[k + 2] * e : 0), tm)
          r = tm[0]
          g = tm[1]
          b = tm[2]
          if (cov > 0.5) {
            l = lum(encode255(r), encode255(g), encode255(b)) / 255
            top3 = Math.max(r, g, b)
          }
        }
        if (transparent) {
          // Sobre negro: la sombra del suelo se guarda como opacidad
          const see = cov + (1 - cov) * dim, inv = see > 1e-6 ? cov / see : 0
          or = r * inv
          og = g * inv
          ob = b * inv
          a8 = Math.round(see * 255)
          solid = see
        } else {
          if (backdrop && cov < 1) sampleAt(backdrop, ((seat.x + x + 0.5) * backdrop.w) / seat.width - 0.5, ((seat.y + y + 0.5) * backdrop.h) / seat.height - 0.5, row)
          let br = lighten(row[0], SH[0]) * fade, bg2 = lighten(row[1], SH[1]) * fade, bb = lighten(row[2], SH[2]) * fade
          if (halo && cov < 1) {
            // El resplandor del sujeto se suma al fondo sin pasarse del blanco
            tone(halo[k] * bloom, halo[k + 1] * bloom, halo[k + 2] * bloom, tm)
            br += tm[0] * (1 - br)
            bg2 += tm[1] * (1 - bg2)
            bb += tm[2] * (1 - bb)
          }
          or = r * cov + br * (1 - cov)
          og = g * cov + bg2 * (1 - cov)
          ob = b * cov + bb * (1 - cov)
        }
      }
      const d = (((seat.y + y) & 127) * 128 + ((seat.x + x) & 127)) * 3
      const er = (encode255(or) + DITHER[d] + 0.5) | 0, eg = (encode255(og) + DITHER[d + 1] + 0.5) | 0, eb = (encode255(ob) + DITHER[d + 2] + 0.5) | 0
      const o = i * 4
      rgba[o] = er < 0 ? 0 : er > 255 ? 255 : er
      rgba[o + 1] = eg < 0 ? 0 : eg > 255 ? 255 : eg
      rgba[o + 2] = eb < 0 ? 0 : eb > 255 ? 255 : eb
      rgba[o + 3] = a8
      if (deep) {
        deep[o] = encode65535(or)
        deep[o + 1] = encode65535(og)
        deep[o + 2] = encode65535(ob)
        deep[o + 3] = Math.round((solid < 1 ? solid : 1) * 65535)
      }
      if (a8 < 255) clear++
      if (cov > 0.5) {
        lumSum += l
        subj++
        hist[Math.min(255, (l * 255.999) | 0)]++
        if (top3 >= 0.955) clipped++
        if (l <= 0.02) dark++
        if (x < x0) x0 = x
        if (x > x1) x1 = x
        if ((x & 1) === 0 && (y & 1) === 0) {
          // Ruido: diferencia entre las dos mitades de las muestras, ya con curva. Basta mirarlo en un píxel de cada cuatro
          const q = 2 / (alpha[i] || 1)
          tone(colorA[k] * q, colorA[k + 1] * q, colorA[k + 2] * q, tm)
          const la = lum(encode255(tm[0]), encode255(tm[1]), encode255(tm[2]))
          tone(colorB[k] * q, colorB[k + 1] * q, colorB[k + 2] * q, tm)
          noise += Math.abs(la - lum(encode255(tm[0]), encode255(tm[1]), encode255(tm[2]))) / 510
          probes++
        }
      }
    }
    sums[y * SUMS] = lumSum
    sums[y * SUMS + 1] = noise
    sums[y * SUMS + 2] = cover
    reach[y * 2] = x0
    reach[y * 2 + 1] = x1
  }
  for (let k = 0; k < 256; k++) if (hist[k]) Atomics.add(p.hist, k, hist[k])
  ;[subj, clipped, dark, probes, clear].forEach((v, k) => Atomics.add(p.counts, k, v))
}
