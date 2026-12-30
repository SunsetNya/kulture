// Lo que la luz fuerte hace en una lente: niebla alrededor, estrellas, estrías y reflejos sueltos. Siempre en luz, antes de la curva.

import { room, share } from "../side/pool.ts"
import { lumOf, readAt } from "./image.ts"
import { soften } from "./spread.ts"

type Pic = { w: number; h: number; d: Float32Array }
const pic = (w: number, h: number, clean = false): Pic => ({ w, h, d: room(Float32Array, w * h * 4, clean) })

export type Bright = { a: Pic; b: Pic; from: number; k: number; mask: Float32Array | null }
/** Lo que pasa de esa luz, sin salto al llegar, y encogido `k` veces. Un punto rarísimo no puede él solo encender media pantalla. */
export function brightRows({ a, b, from: least, k, mask }: Bright, from: number, to: number): void {
  for (let y = from; y < to; y++) for (let x = 0; x < b.w; x++) {
    let r = 0, g = 0, l = 0, n = 0
    for (let j = 0; j < k; j++) for (let i = 0; i < k; i++) {
      const xx = x * k + i, yy = y * k + j
      if (xx >= a.w || yy >= a.h) continue
      const q = yy * a.w + xx, o = q * 4, L = lumOf(a.d[o], a.d[o + 1], a.d[o + 2]), over = L - least, m = (over > 0 ? (over * over) / (over + 0.25 * least + 1e-6) / L : 0) * (mask ? mask[q] : 1), top = 1 / Math.max(1, (L * m) / 60)
      r += a.d[o] * m * top; g += a.d[o + 1] * m * top; l += a.d[o + 2] * m * top; n++
    }
    const o = (y * b.w + x) * 4
    b.d[o] = r / n; b.d[o + 1] = g / n; b.d[o + 2] = l / n; b.d[o + 3] = 1
  }
}
export type Tail = { a: Pic; b: Pic; dx: number; dy: number; keep: number }
/** Un paso de una estría: cada punto, él y tres más de la cola, cada vez más lejos y más débiles. */
export function tailRows({ a, b, dx, dy, keep }: Tail, from: number, to: number): void {
  const c = new Float64Array(4)
  for (let y = from; y < to; y++) for (let x = 0; x < a.w; x++) {
    const o = (y * a.w + x) * 4
    let r = 0, g = 0, l = 0, w = 1, s = 0
    for (let i = 0; i < 4; i++) {
      readAt(a, x + dx * i, y + dy * i, c, false)
      r += c[0] * w; g += c[1] * w; l += c[2] * w
      s += w
      w *= keep
    }
    b.d[o] = r / s; b.d[o + 1] = g / s; b.d[o + 2] = l / s; b.d[o + 3] = 1
  }
}
/** Suma en `out` un color por otra imagen, agrandada a su tamaño. */
export type Sum = { out: Pic; a: Pic; by: readonly number[]; keep: number }
export function sumRows({ out, a, by, keep }: Sum, from: number, to: number): void {
  const c = new Float64Array(4), kx = a.w / out.w, ky = a.h / out.h, same = a.w === out.w && a.h === out.h
  for (let y = from; y < to; y++) for (let x = 0; x < out.w; x++) {
    const o = (y * out.w + x) * 4
    if (same) { c[0] = a.d[o]; c[1] = a.d[o + 1]; c[2] = a.d[o + 2] } else readAt(a, (x + 0.5) * kx - 0.5, (y + 0.5) * ky - 0.5, c, true)
    for (let k = 0; k < 3; k++) out.d[o + k] = out.d[o + k] * keep + c[k] * by[k]
  }
}
/** Una copia dada la vuelta alrededor del centro y a otro tamaño: el reflejo de una luz entre los cristales de la lente. */
export type Ghost = { a: Pic; out: Pic; scale: number; by: readonly number[]; ring: number }
export function ghostRows({ a, out, scale, by, ring }: Ghost, from: number, to: number): void {
  const c = new Float64Array(4), cx = a.w / 2, cy = a.h / 2, far = Math.hypot(cx, cy)
  for (let y = from; y < to; y++) for (let x = 0; x < out.w; x++) {
    const dx = x + 0.5 - cx, dy = y + 0.5 - cy, r = Math.hypot(dx, dy) || 1, o = (y * out.w + x) * 4
    for (let k = 0; k < 3; k++) {
      // Cada color se dobla un poco distinto, como en un cristal
      const s = scale * (1 + (k - 1) * 0.02)
      let sx = cx + dx * s, sy = cy + dy * s, fade = 1
      if (ring) { const q = r - ring * a.h * (1 + (k - 1) * 0.03); sx = cx - (dx / r) * q; sy = cy - (dy / r) * q }
      const e = Math.hypot(sx - cx, sy - cy) / far
      fade = e < 1 ? (1 - e) * (1 - e) : 0
      if (!fade) continue
      readAt(a, sx - 0.5, sy - 0.5, c, false)
      out.d[o + k] += c[k] * by[k] * fade
    }
  }
}

export type Shine = { kind: "fog" | "stars" | "streaks" | "ghosts"; amount: number; from: number; size: number; color: readonly number[]; rays: number; angle: number; mask: Float32Array | null }
/** El resplandor de una imagen de luz, sumado sobre ella. `unit`: los puntos que mide uno de los de 1080 de alto. */
export function shining(p: Pic, s: Shine, unit: number): Pic {
  const k = Math.min(p.w, p.h) > 700 ? 2 : 1, w = Math.ceil(p.w / k), h = Math.ceil(p.h / k), bright = pic(w, h), out = pic(p.w, p.h)
  share("brightRows", brightRows, { a: p, b: bright, from: s.from, k, mask: s.mask }, h)
  out.d.set(p.d)
  const add = (a: Pic, by: number): void => share("sumRows", sumRows, { out, a, by: s.color.map((c) => c * by), keep: 1 }, out.h)
  if (s.kind === "fog") {
    // Varias anchuras a la vez: un corazón y un velo ancho, como la luz que se derrama de verdad
    const wide = (s.size * unit) / k
    ;[[0.12, 0.45], [0.35, 0.3], [1, 0.25]].forEach(([f, q]) => add(soften(bright, Math.max(0.5, wide * f)), s.amount * q))
  } else if (s.kind === "ghosts") {
    const small = soften(bright, Math.max(1, (4 * unit) / k)), sum = pic(w, h, true)
    ;([[-0.9, [1, 0.75, 0.5]], [-1.7, [0.6, 0.9, 1]], [-3.2, [0.5, 1, 0.7]], [2.4, [1, 0.6, 0.9]], [5, [0.7, 0.8, 1]]] as const).forEach(([scale, by]) => share("ghostRows", ghostRows, { a: small, out: sum, scale, by: by.map((v) => v * 0.35), ring: 0 }, h))
    share("ghostRows", ghostRows, { a: soften(bright, Math.max(1, (9 * unit) / k)), out: sum, scale: 1, by: [0.5, 0.42, 0.6], ring: Math.max(0.05, s.size / 1080) }, h)
    add(soften(sum, Math.max(0.5, (2 * unit) / k)), s.amount)
  } else {
    // Cada rayo se alarga cuatro veces en cada paso: con cuatro pasos llega a 256 puntos
    const rays = s.kind === "streaks" ? 2 : s.rays, long = (s.size * unit) / k, passes = Math.max(1, Math.min(5, Math.ceil(Math.log(Math.max(4, long)) / Math.log(4)))), keep = Math.pow(0.02, 1 / Math.max(1, long))
    for (let r = 0; r < rays; r++) {
      const a = ((s.angle + (360 * r) / rays) * Math.PI) / 180, dx = -Math.cos(a), dy = Math.sin(a)
      let one = bright
      for (let i = 0, step = 1; i < passes; i++, step *= 4) { const b = pic(w, h); share("tailRows", tailRows, { a: one, b, dx: dx * step, dy: dy * step, keep: Math.pow(keep, step) }, h); one = b }
      add(one, (s.amount * 1.6) / Math.sqrt(rays / 2))
    }
  }
  return out
}
