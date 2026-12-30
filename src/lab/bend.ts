// Mover, girar, agrandar y recortar una imagen, ponerla sobre otra, y lo que le hace una lente: curvar las líneas y separar los colores.

import { room, share } from "../side/pool.ts"
import { clamp01, readAt, readSharp } from "./image.ts"

type Pic = { w: number; h: number; d: Float32Array }

/** De un punto de la imagen que sale al de la de partida. */
export type Move = { a: Pic; b: Pic; /** x de partida = m[0]·x + m[1]·y + m[2]; y = m[3]·x + m[4]·y + m[5]. */ m: readonly number[]; edge: boolean; shrink: number }
export function moveRows({ a, b, m, edge, shrink }: Move, from: number, to: number): void {
  const c = new Float64Array(4), n = Math.max(1, Math.min(8, Math.ceil(shrink)))
  for (let y = from; y < to; y++) for (let x = 0; x < b.w; x++) {
    const o = (y * b.w + x) * 4
    if (n === 1) {
      const px = x + 0.5, py = y + 0.5
      readSharp(a, m[0] * px + m[1] * py + m[2] - 0.5, m[3] * px + m[4] * py + m[5] - 0.5, c, edge)
      b.d[o] = c[0]; b.d[o + 1] = c[1]; b.d[o + 2] = c[2]; b.d[o + 3] = c[3]
      continue
    }
    // Al encoger, la media de los que caen en cada punto
    let r = 0, g = 0, l = 0, s = 0
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const px = x + (i + 0.5) / n, py = y + (j + 0.5) / n
      readAt(a, m[0] * px + m[1] * py + m[2] - 0.5, m[3] * px + m[4] * py + m[5] - 0.5, c, edge)
      r += c[0]; g += c[1]; l += c[2]; s += c[3]
    }
    const k = 1 / (n * n)
    b.d[o] = r * k; b.d[o + 1] = g * k; b.d[o + 2] = l * k; b.d[o + 3] = s * k
  }
}
/** Cómo se coloca una imagen en un cuadro de `w` × `h`. `at`: dónde queda su centro, de 0 a 1; `scale`: 1 es como dice `fit`. */
export type Place = { at?: readonly [number, number]; scale?: number; rotate?: number; flip?: "x" | "y" | "xy"; fit?: "cover" | "contain" | "stretch" | "none" }
export function placed(a: Pic, w: number, h: number, p: Place, edge = false): Pic {
  const { at = [0.5, 0.5], scale = 1, rotate = 0, flip = "", fit = "cover" } = p
  if (a.w === w && a.h === h && at[0] === 0.5 && at[1] === 0.5 && scale === 1 && !rotate && !flip) return a
  const cover = Math.max(w / a.w, h / a.h), inside = Math.min(w / a.w, h / a.h), kx = scale * (fit === "stretch" ? w / a.w : fit === "none" ? 1 : fit === "contain" ? inside : cover), ky = scale * (fit === "stretch" ? h / a.h : fit === "none" ? 1 : fit === "contain" ? inside : cover)
  const t = (-rotate * Math.PI) / 180, c = Math.cos(t), s = Math.sin(t), fx = flip.includes("x") ? -1 : 1, fy = flip.includes("y") ? -1 : 1, cx = at[0] * w, cy = at[1] * h
  // De vuelta: se quita el sitio, el giro, el tamaño y el espejo
  const m = [(c / kx) * fx, (s / kx) * fx, 0, (-s / ky) * fy, (c / ky) * fy, 0]
  m[2] = a.w / 2 - m[0] * cx - m[1] * cy
  m[5] = a.h / 2 - m[3] * cx - m[4] * cy
  const b = { w, h, d: room(Float32Array, w * h * 4, false) }
  share("moveRows", moveRows, { a, b, m, edge, shrink: 1 / Math.min(Math.abs(kx), Math.abs(ky)) }, h)
  return b
}
export function cropped(a: Pic, x0: number, y0: number, x1: number, y1: number): Pic {
  const w = x1 - x0, h = y1 - y0, d = room(Float32Array, w * h * 4, false)
  for (let y = 0; y < h; y++) d.set(a.d.subarray(((y + y0) * a.w + x0) * 4, ((y + y0) * a.w + x1) * 4), y * w * 4)
  return { w, h, d }
}

export type Lens = { a: Pic; b: Pic; /** Cuánto curva: más de 0, barril; menos, cojín. */ bend: number; /** Cuánto se separan rojo y azul en la esquina, en partes. */ split: number; zoom: number }
/** La lente: las líneas se curvan y cada color cae en un sitio un poco distinto, más hacia las esquinas. */
export function lensRows({ a, b, bend, split, zoom }: Lens, from: number, to: number): void {
  const { w, h } = a, c = new Float64Array(4), cx = w / 2, cy = h / 2, far2 = cx * cx + cy * cy, n = split ? 7 : 1
  for (let y = from; y < to; y++) for (let x = 0; x < w; x++) {
    const dx = (x + 0.5 - cx) * zoom, dy = (y + 0.5 - cy) * zoom, r2 = (dx * dx + dy * dy) / far2, k = 1 + bend * r2, o = (y * w + x) * 4
    if (!split) { if (bend || zoom !== 1) { readSharp(a, cx + dx * k - 0.5, cy + dy * k - 0.5, c, true); b.d[o] = c[0]; b.d[o + 1] = c[1]; b.d[o + 2] = c[2]; b.d[o + 3] = c[3] } else b.d.set(a.d.subarray(o, o + 4), o); continue }
    // Del rojo al azul pasando por los de en medio: un borde sale con su arco iris y no con tres fantasmas
    let r = 0, g = 0, l = 0, s = 0
    for (let i = 0; i < n; i++) {
      const t = i / (n - 1), q = k * (1 + split * (t - 0.5) * 2 * r2), R = Math.max(0, 1 - Math.abs(t - 0) * 2), G = Math.max(0, 1 - Math.abs(t - 0.5) * 2), B = Math.max(0, 1 - Math.abs(t - 1) * 2)
      readAt(a, cx + dx * q - 0.5, cy + dy * q - 0.5, c, true)
      r += c[0] * R; g += c[1] * G; l += c[2] * B; s += c[3]
    }
    b.d[o] = r / RED; b.d[o + 1] = g / GREEN; b.d[o + 2] = l / RED; b.d[o + 3] = s / n
  }
}
const RED = [0, 1, 2, 3, 4, 5, 6].reduce((s, i) => s + Math.max(0, 1 - (i / 6) * 2), 0), GREEN = [0, 1, 2, 3, 4, 5, 6].reduce((s, i) => s + Math.max(0, 1 - Math.abs(i / 6 - 0.5) * 2), 0)

/** Cómo se junta una imagen con lo que hay. En luz, las de siempre; `screen`, `overlay` y `softlight` cuentan de 0 a 1. */
export const BLENDS = ["over", "under", "add", "subtract", "multiply", "screen", "overlay", "softlight", "difference", "lighten", "darken", "replace"] as const
export type Blend = (typeof BLENDS)[number]
export type Join = { out: Pic; b: Pic; how: Blend; amount: number; mask: Float32Array | null }
export function joinRows({ out, b, how, amount, mask }: Join, from: number, to: number): void {
  const D = out.d, S = b.d
  for (let i = from * out.w, o = i * 4, end = to * out.w; i < end; i++, o += 4) {
    const k = mask ? mask[i] * amount : amount
    if (!(k > 0)) continue
    const a = S[o + 3], u = D[o + 3]
    if (how === "over") { const left = 1 - a * k; for (let c = 0; c < 4; c++) D[o + c] = S[o + c] * k + D[o + c] * left; continue }
    if (how === "under") { const left = (1 - u) * k; for (let c = 0; c < 4; c++) D[o + c] += S[o + c] * left; continue }
    if (how === "replace") { for (let c = 0; c < 4; c++) D[o + c] = D[o + c] * (1 - k) + S[o + c] * k; continue }
    // Lo demás se hace color a color, sin lo que tapa cada una, y donde la de encima tapa
    const pa = a > 1e-6 ? 1 / a : 0, pu = u > 1e-6 ? 1 / u : 0, w = a * k
    for (let c = 0; c < 3; c++) {
      const s = S[o + c] * pa, d = D[o + c] * pu
      const v = how === "add" ? d + s : how === "subtract" ? Math.max(0, d - s) : how === "multiply" ? d * s : how === "difference" ? Math.abs(d - s) : how === "lighten" ? Math.max(d, s) : how === "darken" ? Math.min(d, s)
        : how === "screen" ? (d > 1 || s > 1 ? Math.max(d, s) : 1 - (1 - d) * (1 - s)) : how === "overlay" ? (d < 0.5 ? 2 * d * s : 1 - 2 * (1 - Math.min(1, d)) * (1 - clamp01(s))) : (1 - 2 * clamp01(s)) * d * d + 2 * clamp01(s) * d
      D[o + c] = (d * (1 - w) + v * w) * u + (how === "add" && u < 1 ? S[o + c] * k * (1 - u) : 0)
    }
    if (how === "add") D[o + 3] = u + a * k * (1 - u)
  }
}
