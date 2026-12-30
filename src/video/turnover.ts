// El paso de un plano a otro cuando no es un corte: cómo se ve cada instante, entre lo que se va (`a`) y lo que llega (`b`). `u` va de 0 a 1 y ya viene con su ritmo.

import { blend } from "./blend.ts"
import { resize } from "./fit.ts"

export const WAYS: { readonly [name: string]: string } = {
  fade: "se funden (lo de siempre)", dip: "se va a un color y vuelve de él (`color`, negro si no se dice)", wipe: "una raya que cruza la imagen y va dejando ver el otro, con el borde blando",
  slide: "el que llega entra deslizándose por encima", push: "el que llega empuja al otro", circle: "se abre un círculo", zoom: "la cámara se mete en el que se va y sale en el que llega", whip: "un latigazo: los dos pasan corridos, como al girar la cámara de golpe",
}
export const TOWARD: { readonly [name: string]: readonly [number, number] } = { left: [-1, 0], right: [1, 0], up: [0, -1], down: [0, 1] }
export type Way = { way: string; toward: readonly [number, number]; color: string }

const smooth = (t: number): number => { const x = Math.min(1, Math.max(0, t)); return x * x * (3 - 2 * x) }
/** Un punto de una imagen, entre los cuatro de alrededor; fuera, el del borde. */
function sample(px: Uint8Array, W: number, H: number, x: number, y: number, out: Float64Array): void {
  const a = Math.min(W - 1, Math.max(0, x)), b = Math.min(H - 1, Math.max(0, y)), x0 = Math.floor(a), y0 = Math.floor(b), x1 = Math.min(W - 1, x0 + 1), y1 = Math.min(H - 1, y0 + 1), u = a - x0, v = b - y0
  for (let c = 0; c < 3; c++) { const p = px[(y0 * W + x0) * 3 + c], q = px[(y0 * W + x1) * 3 + c], r = px[(y1 * W + x0) * 3 + c], s = px[(y1 * W + x1) * 3 + c]; out[c] = (p + (q - p) * u) * (1 - v) + (r + (s - r) * u) * v }
}
/** Deja en `b` lo que se ve en ese momento. */
export function turnover(a: Uint8Array, b: Uint8Array, W: number, H: number, { way, toward: [dx, dy], color }: Way, u: number): void {
  if (way === "fade") return blend(b, 3, a, 1 - u)
  if (way === "dip") {
    if (u < 0.5) b.set(a)
    return blend(b, 3, color, 1 - Math.abs(2 * u - 1))
  }
  const one = b.slice()
  if (way === "wipe" || way === "circle") {
    const soft = 0.08 * Math.max(W, H), far = Math.hypot(W, H) / 2
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      // Cuánto le falta a la raya para llegar hasta aquí
      const along = way === "circle" ? Math.hypot(x + 0.5 - W / 2, y + 0.5 - H / 2) : dx ? (dx > 0 ? x : W - 1 - x) : dy > 0 ? y : H - 1 - y, long = way === "circle" ? far : dx ? W : H, k = smooth((along - u * (long + soft) + soft) / soft), o = (y * W + x) * 3
      if (k > 0) for (let c = 0; c < 3; c++) b[o + c] += (a[o + c] - b[o + c]) * k
    }
    return
  }
  if (way === "slide" || way === "push") {
    // Lo que falta por entrar, en puntos enteros: así no se emborrona
    const gone = Math.round((1 - u) * (dx ? W : H)), sx = -dx * gone, sy = -dy * gone, back = way === "push" ? (dx ? W : H) : 0
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const o = (y * W + x) * 3, bx = x - sx, by = y - sy
      if (bx >= 0 && by >= 0 && bx < W && by < H) { const i = (by * W + bx) * 3; b[o] = one[i]; b[o + 1] = one[i + 1]; b[o + 2] = one[i + 2]; continue }
      const i = ((y - sy - dy * back) * W + x - sx - dx * back) * 3, j = back ? i : o
      // Al deslizarse por encima, junto a su canto hace sombra
      const near = back ? 1 : 1 - 0.45 * Math.exp(-(dx ? (dx < 0 ? sx - x : x - (sx + W - 1)) : dy < 0 ? sy - y : y - (sy + H - 1)) / (0.02 * W)) * Math.min(1, 6 * u * (1 - u))
      for (let c = 0; c < 3; c++) b[o + c] = a[j + c] * near
    }
    return
  }
  // Zum y latigazo: se mueve deprisa, así que cada punto es la media de por donde pasa. En medio, los dos corren tanto que uno se cambia por otro sin que se note
  const mix = smooth((u - 0.42) / 0.16), v = 2 * Math.min(u, 1 - u)
  const draw = way === "whip" ? (px: Uint8Array, first: boolean): Uint8Array => whipped(px, W, H, dx, dy, first ? -1.1 * (2 * u) ** 2 : 1.1 * (2 - 2 * u) ** 2) : (px: Uint8Array, first: boolean): Uint8Array => zoomed(px, W, H, (first ? 0.9 : 0.4) * Math.min(1.2, first ? 2 * u : 2 - 2 * u) ** 2, first)
  if (v <= 0) return void (u < 0.5 && b.set(a))
  if (mix < 1) b.set(draw(a, true))
  if (mix > 0) { const late = draw(one, false); if (mix >= 1) b.set(late); else blend(b, 3, late, mix) }
}
/** Corrida de lado: cada punto, la media exacta de lo que pasa por él (con sumas acumuladas, cuesta lo mismo sea larga o corta). Al pasarse del borde se repite en espejo. */
function whipped(px: Uint8Array, W: number, H: number, dx: number, dy: number, run: number): Uint8Array {
  const out = new Uint8Array(W * H * 3), n = dx ? W : H, lines = dx ? H : W, step = dx ? 3 : W * 3, jump = dx ? W * 3 : 3, way = dx || dy, from = Math.min(0.55 * run, 1.45 * run) * n, long = Math.max(1, Math.abs(0.9 * run * n)), sums = new Float64Array(2 * n + 1)
  // La suma desde el principio hasta `q` de la línea y su espejo, repetidas sin fin
  const upTo = (q: number): number => { const laps = Math.floor(q / (2 * n)), r = q - laps * 2 * n, k = Math.floor(r); return laps * sums[2 * n] + sums[k] + (r - k) * ((sums[k + 1] ?? sums[2 * n]) - sums[k]) }
  for (let l = 0; l < lines; l++) for (let c = 0; c < 3; c++) {
    const o = l * jump + c
    for (let i = 0; i < 2 * n; i++) sums[i + 1] = sums[i] + px[o + (i < n ? i : 2 * n - 1 - i) * step]
    for (let i = 0; i < n; i++) { const start = way > 0 ? i + from : i - from - long; out[o + i * step] = (upTo(start + long) - upTo(start)) / long + 0.5 }
  }
  return out
}
/** Metida (o saliendo) en su centro. Lo que corre no tiene detalle fino: se hace a la mitad y se agranda. */
function zoomed(px: Uint8Array, W: number, H: number, run: number, inward: boolean): Uint8Array {
  const half = run > 0.08, w = half ? W >> 1 : W, h = half ? H >> 1 : H, k = half ? 2 : 1, small = new Uint8Array(w * h * 3), got = new Float64Array(3), TAPS = Math.min(28, 4 + Math.ceil(run * 70))
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let r = 0, g = 0, l = 0
    for (let j = 0; j < TAPS; j++) {
      const s = run * (0.6 + (0.8 * (j + 0.5)) / TAPS), z = inward ? 1 / (1 + s) : 1 + s
      sample(px, W, H, ((x + 0.5) * k - W / 2) * z + W / 2 - 0.5, ((y + 0.5) * k - H / 2) * z + H / 2 - 0.5, got)
      r += got[0]
      g += got[1]
      l += got[2]
    }
    const o = (y * w + x) * 3
    small[o] = r / TAPS + 0.5
    small[o + 1] = g / TAPS + 0.5
    small[o + 2] = l / TAPS + 0.5
  }
  return half ? resize(small, w, h, 3, W, H) : small
}
