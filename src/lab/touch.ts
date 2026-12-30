// Lo que se le hace a una imagen por dentro: afilar, grano, viñeta, píxeles, bordes, quitar motas y el aspecto de pintura.

import { room, share } from "../side/pool.ts"
import { clamp01, easeIn, lumOf } from "./image.ts"

type Pic = { w: number; h: number; d: Float32Array }
const like = (p: Pic): Pic => ({ w: p.w, h: p.h, d: room(Float32Array, p.w * p.h * 4, false) })

/** Un número al azar de −1 a 1 que solo depende de dónde y de la semilla. */
function dice(x: number, y: number, seed: number): number {
  let h = Math.imul(x + 1, 0x9e3779b1) ^ Math.imul(y + 1, 0x85ebca6b) ^ Math.imul(seed + 11, 0xc2b2ae35)
  h ^= h >>> 15
  h = Math.imul(h, 0x2c1b3c6d)
  h ^= h >>> 12
  h = Math.imul(h, 0x297a2d39)
  return ((h ^ (h >>> 15)) >>> 0) / 2147483648 - 1
}

/** Lo que se aparta de su versión borrosa, más fuerte. `least`: por debajo de esa diferencia no se toca (ruido, piel). */
export type Sharp = { a: Pic; soft: Pic; b: Pic; amount: number; least: number }
export function sharpRows({ a, soft, b, amount, least }: Sharp, from: number, to: number): void {
  for (let i = from * a.w * 4, end = to * a.w * 4; i < end; i += 4) {
    const L = lumOf(a.d[i], a.d[i + 1], a.d[i + 2]), S = lumOf(soft.d[i], soft.d[i + 1], soft.d[i + 2]), d = L - S, k = amount * d * (least ? easeIn(least * 0.5, least * 1.5, Math.abs(d)) : 1), q = L > 1e-6 ? Math.max(0, L + k) / L : 1
    b.d[i] = a.d[i] * q; b.d[i + 1] = a.d[i + 1] * q; b.d[i + 2] = a.d[i + 2] * q; b.d[i + 3] = a.d[i + 3]
  }
}

/** Grano de película: manchas de `size` puntos, más fuertes en los medios, con algo de color. Va sobre la imagen como se ve. */
export type Grain = { p: Pic; amount: number; size: number; color: number; seed: number; mask: Float32Array | null }
export function grainRows({ p, amount, size, color, seed, mask }: Grain, from: number, to: number): void {
  const { w, d } = p, s = Math.max(1, size), at = (x: number, y: number, k: number): number => {
    if (s <= 1.01) return dice(x, y, k)
    // Entre los cuatro de una rejilla de ese tamaño, con la fuerza que se pierde al mezclar devuelta
    const fx = x / s, fy = y / s, X = Math.floor(fx), Y = Math.floor(fy), u = fx - X, v = fy - Y, a = (1 - u) * (1 - v), b = u * (1 - v), c = (1 - u) * v, e = u * v
    return (dice(X, Y, k) * a + dice(X + 1, Y, k) * b + dice(X, Y + 1, k) * c + dice(X + 1, Y + 1, k) * e) / Math.sqrt(a * a + b * b + c * c + e * e)
  }
  for (let y = from; y < to; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x, o = i * 4, a = d[o + 3], k = (mask ? mask[i] : 1) * amount
    if (!(a > 0) || !(k > 0)) continue
    const L = clamp01(lumOf(d[o], d[o + 1], d[o + 2]) / a), q = k * 0.16 * Math.sqrt(4 * L * (1 - L) + 0.06) * a, g = (at(x, y, seed) + 0.5 * at(x, y, seed + 101)) * 0.8
    for (let c = 0; c < 3; c++) d[o + c] = Math.max(0, d[o + c] + q * (color ? g * (1 - color) + color * at(x, y, seed + 7 + c * 31) : g))
  }
}

export type Shade = { p: Pic; amount: number; at: readonly [number, number]; size: number; soft: number; round: number; color: readonly number[]; mask: Float32Array | null }
/** Las esquinas se van hacia un color (negro, si no se dice otro). `size`: dónde empieza, en medias diagonales. */
export function vignetteRows({ p, amount, at, size, soft, round, color, mask }: Shade, from: number, to: number): void {
  const { w, h, d } = p, cx = at[0] * w, cy = at[1] * h, R = Math.hypot(w, h) / 2, kx = R * (1 - round) + (w / Math.SQRT2) * round, ky = R * (1 - round) + (h / Math.SQRT2) * round
  for (let y = from; y < to; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x, o = i * 4, k = easeIn(size - soft, size + soft, Math.hypot((x + 0.5 - cx) / kx, (y + 0.5 - cy) / ky)) * amount * (mask ? mask[i] : 1), a = d[o + 3]
    for (let c = 0; c < 3; c++) d[o + c] = d[o + c] * (1 - k) + color[c] * a * k
  }
}

export type Blocks = { a: Pic; b: Pic; size: number; dots: boolean; back: readonly number[] }
/** Cuadros de un color, o puntos redondos cuyo tamaño dice lo claros que son. `from` y `to` son filas de cuadros. */
export function blockRows({ a, b, size, dots, back }: Blocks, from: number, to: number): void {
  const { w, h } = a
  for (let j = from; j < to; j++) {
    const y0 = Math.round(j * size), y1 = Math.min(h, Math.round((j + 1) * size))
    for (let i = 0; Math.round(i * size) < w; i++) {
      const x0 = Math.round(i * size), x1 = Math.min(w, Math.round((i + 1) * size)), s = [0, 0, 0, 0]
      for (let y = y0; y < y1; y++) for (let x = x0, o = (y * w + x0) * 4; x < x1; x++, o += 4) for (let c = 0; c < 4; c++) s[c] += a.d[o + c]
      const n = Math.max(1, (y1 - y0) * (x1 - x0)), R = (size / 2) * Math.sqrt(1.27 * clamp01(lumOf(s[0], s[1], s[2]) / n))
      const top = Math.max(1e-6, Math.max(s[0], s[1], s[2]) / n), cx = (i + 0.5) * size, cy = (j + 0.5) * size
      for (let y = y0; y < y1; y++) for (let x = x0, o = (y * w + x0) * 4; x < x1; x++, o += 4) {
        const k = dots ? clamp01(R + 0.5 - Math.hypot(x + 0.5 - cx, y + 0.5 - cy)) : 1, q = dots ? 1 / top : 1
        for (let c = 0; c < 3; c++) b.d[o + c] = dots ? (s[c] / n) * q * k + back[c] * (1 - k) : s[c] / n
        b.d[o + 3] = dots ? 1 : s[3] / n
      }
    }
  }
}

/** Las motas sueltas fuera: cada punto que se sale de lo que hay alrededor se queda en el de en medio de los nueve. */
export function specksRows({ a, b }: { a: Pic; b: Pic }, from: number, to: number): void {
  const { w, h, d } = a, v = new Float64Array(9), at = new Int32Array(9)
  for (let y = from; y < to; y++) for (let x = 0; x < w; x++) {
    let n = 0
    for (let j = -1; j < 2; j++) for (let i = -1; i < 2; i++) { const o = (Math.min(h - 1, Math.max(0, y + j)) * w + Math.min(w - 1, Math.max(0, x + i))) * 4; at[n] = o; v[n++] = lumOf(d[o], d[o + 1], d[o + 2]) }
    const own = v[4]
    let less = 0, more = 0
    for (let k = 0; k < 9; k++) if (k !== 4) { if (v[k] < own) less++; else if (v[k] > own) more++ }
    let q = at[4]
    // Solo si es el más claro o el más oscuro de los nueve
    if (less === 8 || more === 8) { const order = [...v.keys()].sort((i, j) => v[i] - v[j]); q = at[order[4]] }
    b.d.set(d.subarray(q, q + 4), (y * w + x) * 4)
  }
}

export type Edges = { a: Pic; b: Pic; depth: Float32Array | null; color: readonly number[]; amount: number; least: number; wide: number; only: boolean }
/** Una línea donde la imagen cambia de golpe, o donde una cosa tapa a otra si se sabe la distancia. */
export function edgeRows({ a, b, depth, color, amount, least, wide, only }: Edges, from: number, to: number): void {
  const { w, h, d } = a, r = Math.max(1, Math.round(wide)), at = (x: number, y: number): number => (y < 0 ? 0 : y >= h ? h - 1 : y) * w + (x < 0 ? 0 : x >= w ? w - 1 : x), L = (i: number): number => { const o = i * 4, q = d[o + 3]; return clamp01(lumOf(d[o], d[o + 1], d[o + 2])) + (1 - q) * 0.5 }
  for (let y = from; y < to; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x, o = i * 4, n = L(at(x, y - r)), s = L(at(x, y + r)), e = L(at(x + r, y)), v = L(at(x - r, y)), nw = L(at(x - r, y - r)), ne = L(at(x + r, y - r)), sw = L(at(x - r, y + r)), se = L(at(x + r, y + r))
    let g = Math.hypot(ne + 2 * e + se - nw - 2 * v - sw, sw + 2 * s + se - nw - 2 * n - ne) / 4
    if (depth) { const z = depth[i], far = (j: number): number => { const q = depth[j]; return q === z ? 0 : !Number.isFinite(q) || !Number.isFinite(z) ? 1 : Math.abs(q - z) / Math.max(1e-6, Math.min(q, z)) }; g = Math.max(g, Math.min(1, 6 * Math.max(far(at(x + r, y)), far(at(x - r, y)), far(at(x, y + r)), far(at(x, y - r))) - 0.3)) }
    const k = easeIn(least * 0.6, least * 1.6, g) * amount, u = d[o + 3]
    for (let c = 0; c < 3; c++) b.d[o + c] = only ? color[c] * k : d[o + c] * (1 - k) + color[c] * k * u
    b.d[o + 3] = only ? k : u
  }
}

// ------------------------------------------------------------------ pintura

export type Flow = { a: Pic; b: Pic }
/** Hacia dónde cambia más la imagen en cada punto: tres números (el tensor de sus pendientes). */
export function flowRows({ a, b }: Flow, from: number, to: number): void {
  const { w, h, d } = a, at = (x: number, y: number): number => ((y < 0 ? 0 : y >= h ? h - 1 : y) * w + (x < 0 ? 0 : x >= w ? w - 1 : x)) * 4
  for (let y = from; y < to; y++) for (let x = 0; x < w; x++) {
    const o = (y * w + x) * 4, q = [at(x - 1, y - 1), at(x, y - 1), at(x + 1, y - 1), at(x - 1, y), at(x + 1, y), at(x - 1, y + 1), at(x, y + 1), at(x + 1, y + 1)]
    let xx = 0, yy = 0, xy = 0
    for (let c = 0; c < 3; c++) {
      const gx = (d[q[2] + c] + 2 * d[q[4] + c] + d[q[7] + c] - d[q[0] + c] - 2 * d[q[3] + c] - d[q[5] + c]) / 4, gy = (d[q[5] + c] + 2 * d[q[6] + c] + d[q[7] + c] - d[q[0] + c] - 2 * d[q[1] + c] - d[q[2] + c]) / 4
      xx += gx * gx; yy += gy * gy; xy += gx * gy
    }
    b.d[o] = xx; b.d[o + 1] = yy; b.d[o + 2] = xy; b.d[o + 3] = 1
  }
}
export type Paint = { a: Pic; flow: Pic; b: Pic; r: number; crisp: number }
/**
 * Pinceladas: alrededor de cada punto se miran ocho porciones de una elipse tendida a lo largo de la forma, y manda la más pareja. Los planos se alisan y los bordes
 * quedan limpios, como en una pintura (Kuwahara con dirección, de Kyprianidis).
 */
export function strokeRows({ a, flow, b, r, crisp }: Paint, from: number, to: number): void {
  const { w, h, d } = a, F = flow.d, m = new Float64Array(8 * 4), s = new Float64Array(8 * 3), step = r > 5 ? 2 : 1
  for (let y = from; y < to; y++) for (let x = 0; x < w; x++) {
    const o = (y * w + x) * 4, E = F[o], G = F[o + 1], H = F[o + 2], q = Math.sqrt((E - G) * (E - G) + 4 * H * H), l1 = (E + G + q) / 2, l2 = (E + G - q) / 2, tx = l1 - E, ty = -H, tl = Math.hypot(tx, ty)
    const cos = tl > 1e-9 ? tx / tl : 0, sin = tl > 1e-9 ? ty / tl : 1, A = l1 + l2 > 1e-9 ? (l1 - l2) / (l1 + l2) : 0, long = r * Math.min(2, 1 + A), short = r / Math.min(2, 1 + A), X = Math.ceil(Math.sqrt(long * long * cos * cos + short * short * sin * sin)), Y = Math.ceil(Math.sqrt(long * long * sin * sin + short * short * cos * cos))
    m.fill(0)
    s.fill(0)
    for (let j = -Y; j <= Y; j += step) for (let i = -X; i <= X; i += step) {
      const u = (i * cos + j * sin) / long, v = (-i * sin + j * cos) / short, r2 = u * u + v * v
      if (r2 > 1) continue
      const p = ((y + j < 0 ? 0 : y + j >= h ? h - 1 : y + j) * w + (x + i < 0 ? 0 : x + i >= w ? w - 1 : x + i)) * 4, g = Math.exp(-2 * r2), R = d[p], V = d[p + 1], B = d[p + 2]
      // En qué porciones cae, con un poco de las de al lado
      const t = ((Math.atan2(v, u) / Math.PI) * 4 + 8) % 8, k = Math.floor(t), f = t - k
      for (let e = 0; e < 2; e++) {
        const n = (k + e) % 8, z = g * (r2 < 1e-9 ? 0.125 : e ? f : 1 - f), M = n * 4, S = n * 3
        m[M] += R * z; m[M + 1] += V * z; m[M + 2] += B * z; m[M + 3] += z
        s[S] += R * R * z; s[S + 1] += V * V * z; s[S + 2] += B * B * z
      }
    }
    let R = 0, V = 0, B = 0, W = 0
    for (let n = 0; n < 8; n++) {
      const M = n * 4, z = m[M + 3]
      if (!(z > 0)) continue
      const p = m[M] / z, v = m[M + 1] / z, l = m[M + 2] / z, dev = Math.sqrt(Math.max(0, s[n * 3] / z - p * p) + Math.max(0, s[n * 3 + 1] / z - v * v) + Math.max(0, s[n * 3 + 2] / z - l * l)), k = 1 / (1 + Math.pow(255 * dev, crisp))
      R += p * k; V += v * k; B += l * k; W += k
    }
    b.d[o] = R / W; b.d[o + 1] = V / W; b.d[o + 2] = B / W; b.d[o + 3] = d[o + 3]
  }
}
export const run = { sharpened: (a: Pic, soft: Pic, amount: number, least: number): Pic => { const b = like(a); share("sharpRows", sharpRows, { a, soft, b, amount, least }, a.h); return b }, specks: (a: Pic): Pic => { const b = like(a); share("specksRows", specksRows, { a, b }, a.h); return b } }
