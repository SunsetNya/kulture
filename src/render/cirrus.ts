// Nubes altas: cirros de hielo peinados por el viento. Un mechón es un haz de fibras finas que van juntas de la cabeza a la
// cola; se dibujan una a una, como pelos, en una carta de lo que tapa el cielo por encima del horizonte. Se hace una vez por
// cielo (unas décimas) y al rodar es leer un número: ni pasos ni ruido por rayo.

import type { Clouds, Wisp } from "../core/scene.ts"
import { noise3 } from "../tex/noise.ts"

const RAD = Math.PI / 180
/** La carta: todo el horizonte a lo ancho y de 0 a 90° de altura, con cuadros de 0,044°: los de una foto de 1920 con gran angular. */
export const VEIL_W = 8192, VEIL_H = 2048
const CELL = 360 / VEIL_W

/** Azar con semilla (mulberry32). */
function dice(seed: number): () => number {
  let a = seed | 0
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
type V = [number, number, number]
const point = (az: number, el: number): V => [Math.sin(az * RAD) * Math.cos(el * RAD), -Math.cos(az * RAD) * Math.cos(el * RAD), Math.sin(el * RAD)]
const unit = (x: number, y: number, z: number): V => {
  const l = Math.sqrt(x * x + y * y + z * z) || 1
  return [x / l, y / l, z / l]
}
const smooth = (t: number): number => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t))

/** Los que salen solos: repartidos por una capa plana a 9 km, en grupos y con el viento, así que la perspectiva los abre en abanico. */
export function scattered(c: Clouds): Wisp[] {
  const R = dice(c.seed * 7919 + 13), out: Wisp[] = []
  if (!(c.amount > 0)) return out
  const groups = Math.max(1, Math.round((9 * c.amount) / Math.sqrt(c.size))), hx = Math.sin(c.heading * RAD), hy = -Math.cos(c.heading * RAD)
  const far = 5
  for (let g = 0; g < groups; g++) {
    // En alturas de capa: la vertical es 1 y a 5 se ven a unos 11° del horizonte
    const r = far * Math.sqrt(0.02 + 0.98 * R()), a = 2 * Math.PI * R(), gx = r * Math.cos(a), gy = r * Math.sin(a), turn = (R() - 0.5) * 0.5
    const kind = R(), n = 2 + Math.floor(R() * 5), veil = kind < 0.25, hooked = kind > 0.6
    for (let i = 0; i < n; i++) {
      const t = turn + (R() - 0.5) * 0.22, ux = hx * Math.cos(t) - hy * Math.sin(t), uy = hx * Math.sin(t) + hy * Math.cos(t)
      const side = (R() - 0.5) * 1.1 * c.size, along = (R() - 0.5) * 0.9 * c.size, L = c.size * (0.22 + 0.55 * R() * R()) * (hooked ? 0.6 : 1)
      const x = gx + ux * along - uy * side, y = gy + uy * along + ux * side, d = Math.sqrt(1 + x * x + y * y)
      const p = unit(x - (ux * L) / 2, y - (uy * L) / 2, 1), q = unit(x + (ux * L) / 2, y + (uy * L) / 2, 1)
      const deg = (v: V): [number, number] => [Math.atan2(v[0], -v[1]) / RAD, Math.asin(v[2]) / RAD]
      out.push({
        from: deg(q), to: deg(p), width: (c.size * (veil ? 0.22 : 0.09) * (0.6 + 0.9 * R())) / d / RAD,
        opacity: Math.min(0.95, c.opacity * (veil ? 0.45 : 0.6 + 0.8 * R())), bend: (R() - 0.5) * 0.22, hook: hooked ? 0.6 + 0.4 * R() : 0.25 * R(), soft: veil ? 0.75 : 0.1 + 0.3 * R(),
      })
    }
  }
  return out
}

/** Por dónde se ha pintado: filas y columnas (sin plegar). */
const used = { y0: VEIL_H, y1: -1, x0: Infinity, x1: -Infinity }
/** Una pincelada redonda en la carta: `r` en cuadros, `kx` cuánto se ensancha por la altura. */
function dab(M: Float32Array, x: number, y: number, r: number, kx: number, v: number): void {
  const rx = r * kx, y0 = Math.max(0, Math.ceil(y - r)), y1 = Math.min(VEIL_H - 1, Math.floor(y + r)), i = 1 / (r * r)
  if (y0 < used.y0) used.y0 = y0
  if (y1 > used.y1) used.y1 = y1
  if (x - rx < used.x0) used.x0 = x - rx
  if (x + rx > used.x1) used.x1 = x + rx
  for (let j = y0; j <= y1; j++) {
    const dy = (j - y) * (j - y) * i, w = rx * Math.sqrt(1 - dy > 0 ? 1 - dy : 0), x0 = Math.ceil(x - w), x1 = Math.floor(x + w), o = j * VEIL_W, ix = 1 / (rx * rx)
    for (let k = x0; k <= x1; k++) {
      const d = 1 - dy - (k - x) * (k - x) * ix
      M[o + (k & (VEIL_W - 1))] += v * d * d
    }
  }
}

/** Dibuja un mechón, fibra a fibra. */
function comb(M: Float32Array, w: Wisp, seed: number): void {
  const R = dice(seed), a = point(w.from[0], w.from[1]), b = point(w.to[0], w.to[1])
  const cos = a[0] * b[0] + a[1] * b[1] + a[2] * b[2], L = Math.acos(Math.min(1, Math.max(-1, cos))) / RAD
  if (!(L > 1e-3) || !(w.width > 0)) return
  // Ejes del mechón: a lo largo (a → v) y a lo ancho (n, hacia arriba)
  const v = unit(b[0] - a[0] * cos, b[1] - a[1] * cos, b[2] - a[2] * cos)
  let n: V = [a[1] * v[2] - a[2] * v[1], a[2] * v[0] - a[0] * v[2], a[0] * v[1] - a[1] * v[0]]
  if (n[2] < 0) n = [-n[0], -n[1], -n[2]]
  const W = w.width / 2, ks = seed & 1023, { hook } = w
  const X: number[] = [], Y: number[] = [], K: number[] = [], A: number[] = []
  /** Una fibra: de dónde a dónde va (0..1), a qué altura del haz, su grueso y su fuerza. */
  const hair = (s0: number, s1: number, t0: number, r: number, power: number, wild: number) => {
    const len = (s1 - s0) * L, m = Math.max(5, Math.min(90, Math.ceil(len / Math.max(0.12, r * 1.5)))), own = R() * 50, kink = (R() - 0.5) * wild
    X.length = Y.length = K.length = A.length = 0
    for (let i = 0; i <= m; i++) {
      const e = i / m, s = s0 + (s1 - s0) * e, at = s * L
      // Un gancho nace estrecho y se abre; lo demás va casi parejo
      const open = (1 - hook) * (0.7 + 0.3 * Math.sqrt(Math.max(0, 4 * s * (1 - s)))) + hook * (0.2 + 1.05 * Math.pow(Math.max(0, s), 0.7))
      // Las fibras ondulan juntas, porque las lleva el mismo aire, y cada una se aparta un poco
      const wave = 0.38 * noise3(at / (5 * W + 1.2), t0 * 0.35, 1.7, ks) + 0.16 * noise3(at / (1.8 * W + 0.7), t0 * 0.9, 5.1, ks)
      const t = W * (t0 * open + wave + 0.09 * noise3(at / (0.9 * W + 0.5), own, 9.3, ks) + kink * (e - 0.5)) + w.bend * L * 4 * s * (1 - s) - hook * W * 0.7 * Math.exp(-s / 0.06)
      // A trozos: hay ratos en que el hielo se espesa y ratos en que casi no está
      const lump = noise3(at / (2.6 * W + 0.5) + own * 0.02, t0 * 1.7, 3.3, ks + 77) + 0.6 * noise3(at / (0.8 * W + 0.2) + own * 0.03, t0 * 3.2, 8.1, ks + 78), fleck = noise3(at / (0.22 + 0.16 * W), (t0 * W) / (0.1 + 0.09 * W), 12.4, ks + 79), body = (0.06 + 0.94 * smooth(0.36 + 1.15 * lump)) * Math.max(0.15, 0.75 + 1.1 * fleck)
      const ends = (1 - hook) * smooth(5 * s) * smooth(5 * (1 - s)) + hook * (0.1 + 0.9 * Math.exp(-Math.max(0, s) * 3.4)) * smooth((1 - s) * 2.5)
      const ca = Math.cos(at * RAD), sa = Math.sin(at * RAD), ct = Math.cos(t * RAD), st = Math.sin(t * RAD)
      const x = ct * (ca * a[0] + sa * v[0]) + st * n[0], y = ct * (ca * a[1] + sa * v[1]) + st * n[1], z = ct * (ca * a[2] + sa * v[2]) + st * n[2]
      const el = Math.asin(Math.min(1, Math.max(-1, z))) / RAD
      let col = Math.atan2(y, x) / (2 * Math.PI) * VEIL_W - 0.5
      if (i && col - X[i - 1] > VEIL_W / 2) col -= VEIL_W
      else if (i && X[i - 1] - col > VEIL_W / 2) col += VEIL_W
      X.push(col), Y.push(el / CELL - 0.5), K.push(1 / Math.max(0.06, Math.sqrt(1 - z * z)))
      // Cerca del horizonte hay tanto aire por medio que ya no se ven
      A.push(power * body * ends * smooth(e * 2.6) * smooth((1 - e) * 2.2) * smooth((el - 0.5) / 3))
    }
    const rc = Math.max(1.05, r / CELL), step = Math.max(0.8, rc * 0.45)
    for (let i = 0; i < m; i++) {
      if (A[i] < 1e-5 && A[i + 1] < 1e-5) continue
      const dx = (X[i + 1] - X[i]) / K[i], dy = Y[i + 1] - Y[i], q = Math.max(1, Math.ceil(Math.sqrt(dx * dx + dy * dy) / step)), k = Math.min(1, Math.sqrt(dx * dx + dy * dy) / q / rc)
      for (let j = 0; j < q; j++) {
        const f = j / q
        dab(M, X[i] + (X[i + 1] - X[i]) * f, Y[i] + dy * f, rc, K[i], (A[i] + (A[i + 1] - A[i]) * f) * k)
      }
    }
  }
  // Casi todas van por el centro del haz y alguna se escapa por fuera
  const bell = (): number => {
    const u = Math.max(1e-6, R())
    return 0.44 * Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * R())
  }
  // Tres capas: el cuerpo, difuso; hebras a medio peinar; y encima las fibras, de uno a tres cuadros de grueso. De cada capa unas pocas mandan y muchas
  // apenas se ven
  const thin = Math.min(2 * CELL, Math.max(1.1 * CELL, W * 0.03)), { soft } = w
  const many = (18 + (15 * W) / thin) * Math.max(1, Math.min(3, L / (12 * W)))
  const layer = (n: number, thick: () => number, power: number, rare: number, short: number) => {
    for (let i = 0; i < n; i++) {
      const r = R(), l = Math.min(1, short + 0.5 * R() * R() + 0.15 * hook), s0 = (hook > R() ? 0.6 * r * r : r * (1 - l * 0.7)) - 0.02, strong = Math.pow(R(), rare)
      hair(Math.max(0, s0), Math.min(1, s0 + l), bell(), thick(), power * (0.04 + 0.96 * strong), 0.4)
    }
  }
  layer(Math.round(16 + 30 * soft), () => W * (0.16 + 0.34 * R()) * (0.7 + 0.8 * soft), 0.12 + 0.2 * soft, 1, 0.25)
  layer(Math.min(320, Math.round(many * 0.5)), () => thin * (2.2 + 3.2 * R() + 3 * soft), 0.3 - 0.1 * soft, 3, 0.05)
  layer(Math.min(900, Math.round(many * (1 - 0.6 * soft))), () => thin * (0.8 + 1.1 * R() * R() + 1.8 * soft), 1 - 0.8 * soft, 6, 0.06)
}

/** Pasa un mechón del borrador a la carta, con su parte densa (lo que solo supera un 2 % de lo pintado) tapando lo pedido, y deja el borrador limpio. */
function settle(from: Float32Array, to: Float32Array, opacity: number): void {
  const x0 = Math.floor(used.x0), n = Math.min(VEIL_W, Math.ceil(used.x1) - x0 + 1), some: number[] = []
  for (let j = used.y0; j <= used.y1; j++) for (let i = (j * 7) % 5; i < n; i += 5) {
    const v = from[j * VEIL_W + ((x0 + i) & (VEIL_W - 1))]
    if (v > 1e-4) some.push(v)
  }
  if (some.length) {
    const top = Float32Array.from(some).sort()[Math.floor(some.length * 0.98)], k = -Math.log(1 - Math.min(0.98, opacity)) / Math.max(1e-6, top)
    for (let j = used.y0; j <= used.y1; j++) for (let i = 0; i < n; i++) {
      const o = j * VEIL_W + ((x0 + i) & (VEIL_W - 1))
      if (from[o]) (to[o] += from[o] * k), (from[o] = 0)
    }
  }
  used.y0 = VEIL_H
  used.y1 = -1
  used.x0 = Infinity
  used.x1 = -Infinity
}

const kept = new Map<string, Uint8Array>()
/** La carta de las nubes: la raíz de lo que tapan, de 0 a 255, por filas desde el horizonte. Columnas como las del cielo: el ángulo desde +X. */
export function veilOf(c: Clouds): Uint8Array {
  const key = JSON.stringify(c), old = kept.get(key)
  if (old) return old
  const M = new Float32Array(VEIL_W * VEIL_H), draft = new Float32Array(M.length), add = (w: Wisp, seed: number): void => {
    comb(draft, w, seed)
    settle(draft, M, w.opacity)
  }
  scattered(c).forEach((w, i) => add(w, c.seed * 131 + i * 977 + 5))
  c.wisps.forEach((w, i) => add(w, c.seed * 131 + i * 1361 + 50021))
  const out = new Uint8Array(new SharedArrayBuffer(M.length))
  for (let i = 0; i < M.length; i++) if (M[i] > 0) out[i] = Math.round(255 * Math.sqrt(1 - Math.exp(-M[i])))
  kept.set(key, out)
  if (kept.size > 3) kept.delete(kept.keys().next().value!)
  return out
}
