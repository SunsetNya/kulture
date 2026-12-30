// Dónde se hace un retoque: por sitio (círculo, caja, silueta, degradado), por distancia, por objeto, por lo claro que es o por su color. Varias a la vez se
// cruzan: vale lo que dejan todas.

import { room, share } from "../side/pool.ts"
import { clamp01, easeIn, lumOf, readAt, toLight } from "./image.ts"
import { hueOf } from "./grade.ts"

type Pic = { w: number; h: number; d: Float32Array }
export type Area =
  | { readonly kind: "circle"; readonly at: readonly [number, number]; readonly rx: number; readonly ry: number; readonly turn: number; readonly soft: number }
  | { readonly kind: "box"; readonly x0: number; readonly y0: number; readonly x1: number; readonly y1: number; readonly turn: number; readonly soft: number; readonly round: number }
  /** Una silueta: puntos seguidos (x, y), en puntos de la imagen. */
  | { readonly kind: "shape"; readonly points: Float64Array; readonly soft: number }
  | { readonly kind: "ramp"; readonly from: readonly [number, number]; readonly to: readonly [number, number] }
  | { readonly kind: "depth"; readonly depth: Float32Array; readonly near: number; readonly far: number; readonly soft: number }
  | { readonly kind: "light"; readonly low: number; readonly high: number; readonly soft: number; readonly screen: boolean }
  | { readonly kind: "color"; readonly hue: number; readonly gray: boolean; readonly L: number; readonly range: number; readonly soft: number; readonly screen: boolean }
  | { readonly kind: "map"; readonly map: Float32Array }
  | { readonly kind: "picture"; readonly p: Pic; readonly alpha: boolean }
export type Masking = { p: Pic; out: Float32Array; list: readonly Area[]; invert: boolean }

/** A cuántos puntos está un sitio del borde de una silueta; negativo, por dentro. */
function toShape(q: Float64Array, x: number, y: number): number {
  let best = Infinity, inside = false
  const n = q.length / 2
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const ax = q[j * 2], ay = q[j * 2 + 1], bx = q[i * 2], by = q[i * 2 + 1], dx = bx - ax, dy = by - ay, t = clamp01(((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)), ex = x - ax - dx * t, ey = y - ay - dy * t, d = ex * ex + ey * ey
    if (d < best) best = d
    if (ay > y !== by > y && x < ax + ((y - ay) / (by - ay)) * dx) inside = !inside
  }
  return inside ? -Math.sqrt(best) : Math.sqrt(best)
}
/** De la distancia al borde, cuánto entra. Sin suavizar, un punto de transición: ni escalones ni niebla. */
const edge = (d: number, soft: number): number => (soft > 1 ? 1 - easeIn(-soft, soft, d) : clamp01(0.5 - d))

export function maskRows({ p, out, list, invert }: Masking, from: number, to: number): void {
  const { w, d } = p, c = new Float64Array(4)
  for (let y = from; y < to; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x, o = i * 4, px = x + 0.5, py = y + 0.5
    let k = 1
    for (const a of list) {
      if (k <= 0) break
      switch (a.kind) {
        case "circle": {
          const t = (-a.turn * Math.PI) / 180, dx = px - a.at[0], dy = py - a.at[1], u = (dx * Math.cos(t) - dy * Math.sin(t)) / a.rx, v = (dx * Math.sin(t) + dy * Math.cos(t)) / a.ry, r = Math.hypot(u, v), g = Math.hypot(u / a.rx, v / a.ry)
          k *= edge(r > 1e-9 ? ((r - 1) * r) / Math.max(1e-12, g) : -Math.min(a.rx, a.ry), a.soft)
          break
        }
        case "box": {
          const t = (-a.turn * Math.PI) / 180, cx = (a.x0 + a.x1) / 2, cy = (a.y0 + a.y1) / 2, dx = px - cx, dy = py - cy, u = Math.abs(dx * Math.cos(t) - dy * Math.sin(t)) - (a.x1 - a.x0) / 2 + a.round, v = Math.abs(dx * Math.sin(t) + dy * Math.cos(t)) - (a.y1 - a.y0) / 2 + a.round
          k *= edge(Math.hypot(Math.max(u, 0), Math.max(v, 0)) + Math.min(Math.max(u, v), 0) - a.round, a.soft)
          break
        }
        case "shape": k *= edge(toShape(a.points, px, py), a.soft); break
        case "ramp": { const dx = a.to[0] - a.from[0], dy = a.to[1] - a.from[1]; k *= easeIn(0, 1, ((px - a.from[0]) * dx + (py - a.from[1]) * dy) / (dx * dx + dy * dy || 1)); break }
        case "depth": { const z = a.depth[i], s = Math.max(1e-6, a.soft); k *= easeIn(a.near - s, a.near, z) * (a.far === Infinity ? 1 : 1 - easeIn(a.far, a.far + s, z)); break }
        case "map": k *= a.map[i]; break
        case "picture": { readAt(a.p, ((x + 0.5) * a.p.w) / w - 0.5, ((y + 0.5) * a.p.h) / p.h - 0.5, c, true); k *= clamp01(a.alpha ? c[3] : lumOf(c[0], c[1], c[2])); break }
        default: {
          const q = d[o + 3] > 1e-6 ? 1 / d[o + 3] : 0, r = d[o] * q, g = d[o + 1] * q, b = d[o + 2] * q
          if (a.kind === "light") { const l = lumOf(r, g, b), v = a.screen ? l : Math.pow(Math.max(0, l), 1 / 2.2), s = Math.max(1e-4, a.soft); k *= (a.low <= 0 ? 1 : easeIn(a.low - s, a.low + s, v)) * (a.high >= 1 ? 1 : 1 - easeIn(a.high - s, a.high + s, v)); break }
          // Por tono, sin contar lo gris: cuanto más apagado, menos entra
          const hi = Math.max(r, g, b), lo = Math.min(r, g, b), s = hi > 1e-6 ? (hi - lo) / hi : 0, L = a.screen ? hi : Math.pow(Math.max(0, hi), 1 / 2.2)
          if (a.gray) { k *= (1 - easeIn(0.08, 0.25, s)) * (1 - easeIn(a.range / 180, a.range / 180 + Math.max(0.02, a.soft / 180), Math.abs(L - a.L))); break }
          const off = Math.abs(((hueOf(r, g, b) - a.hue + 540) % 360) - 180)
          k *= (1 - easeIn(a.range, a.range + Math.max(0.5, a.soft), off)) * easeIn(0.04, 0.2, s) * easeIn(0.01, 0.06, L)
        }
      }
    }
    out[i] = invert ? 1 - k : k
  }
}
/** Una máscara más grande (`by` > 0) o más pequeña, en puntos, y luego suavizada; el borde sigue sin escalones. */
export type Grow = { a: Float32Array; b: Float32Array; w: number; h: number; by: number }
export function growRows({ a, b, w, h, by }: Grow, from: number, to: number): void {
  const R = Math.ceil(Math.abs(by)), up = by > 0
  for (let y = from; y < to; y++) for (let x = 0; x < w; x++) {
    let v = a[y * w + x]
    for (let j = -R; j <= R; j++) for (let i = -R; i <= R; i++) {
      const r = Math.hypot(i, j), f = clamp01(Math.abs(by) + 1 - r)
      if (!f || (!i && !j)) continue
      const q = a[Math.min(h - 1, Math.max(0, y + j)) * w + Math.min(w - 1, Math.max(0, x + i))]
      if (up ? q * f > v : 1 - (1 - q) * f < v) v = up ? q * f : 1 - (1 - q) * f
    }
    b[y * w + x] = v
  }
}
export function grown(a: Float32Array, w: number, h: number, by: number): Float32Array {
  let out = a
  // De a poco: el cuadrado de lo que mide es lo que cuesta
  for (let left = Math.abs(by); left > 0.01; left -= 3) { const b = room(Float32Array, w * h, false); share("growRows", growRows, { a: out, b, w, h, by: Math.min(3, left) * Math.sign(by) }, h); out = b }
  return out
}
export function masked(p: Pic, list: readonly Area[], invert: boolean): Float32Array {
  const out = room(Float32Array, p.w * p.h, false)
  share("maskRows", maskRows, { p, out, list, invert }, p.h)
  return out
}
/** Una curva cerrada y suave por unos puntos, en muchos más. */
export function smoothRing(points: readonly (readonly [number, number])[]): [number, number][] {
  const n = points.length
  return points.flatMap((_, i) => {
    const [a, b, c, d] = [-1, 0, 1, 2].map((k) => points[(i + k + n) % n])
    return Array.from({ length: 12 }, (_, s): [number, number] => { const t = s / 12, t2 = t * t, t3 = t2 * t; return [0, 1].map((k) => 0.5 * (2 * b[k] + (c[k] - a[k]) * t + (2 * a[k] - 5 * b[k] + 4 * c[k] - d[k]) * t2 + (3 * b[k] - a[k] - 3 * c[k] + d[k]) * t3)) as [number, number] })
  })
}
export { toLight }
