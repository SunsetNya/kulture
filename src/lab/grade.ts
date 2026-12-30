// El color, punto a punto: curvas, ruedas, tonos, tablas. Todo lo que aquí se hace depende solo del color de cada punto, así que una lista entera de retoques
// cabe en una tabla (.cube) y se puede llevar a otro programa.

import { type Plate, clamp01, easeIn, lumOf } from "./image.ts"
import type { Table } from "./cube.ts"

/** Un retoque de color ya preparado, en números que se pueden mandar a otro hilo. */
export type Tint =
  /** Cada canal por su número y más otro: exposición, balance de blancos. */
  | { readonly kind: "gain"; readonly by: readonly number[]; readonly plus: readonly number[] }
  /** Contraste alrededor de un gris, en potencias: el negro y el blanco siguen en su sitio, así que ni se queman las luces ni se hunden las sombras. */
  | { readonly kind: "contrast"; readonly by: number; readonly pivot: number }
  /** Viveza: `all`, a todo por igual; `dull`, más a lo apagado que a lo que ya es vivo. */
  | { readonly kind: "vivid"; readonly all: number; readonly dull: number }
  /** Cuatro curvas (todo, rojo, verde y azul), a 4096 pasos de 0 a 1, y una de la claridad sola. */
  | { readonly kind: "curves"; readonly at: Float32Array; readonly light: Float32Array | null }
  /** Sombras, medios y luces: suma, potencia y producto de cada canal. */
  | { readonly kind: "wheels"; readonly lift: readonly number[]; readonly gamma: readonly number[]; readonly gain: readonly number[] }
  /** Hacia qué color van las sombras y las luces, sin cambiar lo claras que son. */
  | { readonly kind: "split"; readonly shadows: readonly number[]; readonly lights: readonly number[]; readonly middle: number }
  /** Por tono, 360 pasos de tres números: grados que gira, viveza y claridad. */
  | { readonly kind: "hue"; readonly at: Float32Array }
  | { readonly kind: "table"; readonly table: Table; readonly light: boolean }
  | { readonly kind: "steps"; readonly n: number; readonly soft: number }
  | { readonly kind: "invert" }
  | { readonly kind: "mono"; readonly by: readonly number[]; readonly color: readonly number[] | null }

/** Tono (0 a 360), viveza y claridad de un color, en el orden en que se retocan. */
export function hueOf(r: number, g: number, b: number): number {
  const hi = Math.max(r, g, b), d = hi - Math.min(r, g, b)
  if (d < 1e-9) return 0
  const h = hi === r ? (g - b) / d : hi === g ? 2 + (b - r) / d : 4 + (r - g) / d
  return ((h * 60) % 360 + 360) % 360
}
const STEPS = 4096
/** Lo que vale una curva en un punto; fuera de 0 a 1 sigue recta con la pendiente que traía. */
function onCurve(t: Float32Array, from: number, v: number): number {
  if (v <= 0) return t[from] + (t[from + 1] - t[from]) * (STEPS - 1) * Math.max(v, -1)
  if (v >= 1) return t[from + STEPS - 1] + (t[from + STEPS - 1] - t[from + STEPS - 2]) * (STEPS - 1) * (v - 1)
  const x = v * (STEPS - 1), i = Math.floor(x), u = x - i
  return t[from + i] * (1 - u) + t[from + Math.min(STEPS - 1, i + 1)] * u
}
/** Una curva por puntos que ni se pasa ni ondula entre ellos (Fritsch y Carlson), en 4096 pasos. */
export function curveThrough(points: readonly (readonly [number, number])[]): Float32Array {
  const p = points.toSorted((a, b) => a[0] - b[0]), n = p.length, out = new Float32Array(STEPS)
  if (n < 2) return out.fill(p[0]?.[1] ?? 0)
  const d = p.slice(1).map((q, i) => (q[1] - p[i][1]) / Math.max(1e-9, q[0] - p[i][0])), m = p.map((_, i) => (i === 0 ? d[0] : i === n - 1 ? d[n - 2] : d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2))
  for (let i = 0; i < n - 1; i++) {
    if (d[i] === 0) { m[i] = m[i + 1] = 0; continue }
    const a = m[i] / d[i], b = m[i + 1] / d[i], s = a * a + b * b
    if (s > 9) { const t = 3 / Math.sqrt(s); m[i] = t * a * d[i]; m[i + 1] = t * b * d[i] }
  }
  for (let k = 0, i = 0; k < STEPS; k++) {
    const x = k / (STEPS - 1)
    while (i < n - 2 && x > p[i + 1][0]) i++
    if (x <= p[0][0]) { out[k] = p[0][1] + m[0] * (x - p[0][0]); continue }
    if (x >= p[n - 1][0]) { out[k] = p[n - 1][1] + m[n - 1] * (x - p[n - 1][0]); continue }
    const h = p[i + 1][0] - p[i][0], t = (x - p[i][0]) / h, t2 = t * t, t3 = t2 * t
    out[k] = (2 * t3 - 3 * t2 + 1) * p[i][1] + (t3 - 2 * t2 + t) * h * m[i] + (3 * t2 - 2 * t3) * p[i + 1][1] + (t3 - t2) * h * m[i + 1]
  }
  return out
}

/** Un color por un retoque. `c`: tres números, se cambian. */
export function tint(t: Tint, c: Float64Array): void {
  const r = c[0], g = c[1], b = c[2]
  switch (t.kind) {
    case "gain": for (let k = 0; k < 3; k++) c[k] = c[k] * t.by[k] + t.plus[k]; return
    case "contrast": for (let k = 0; k < 3; k++) { const v = c[k], p = t.pivot; c[k] = v <= 0 ? v : v < p ? p * Math.pow(v / p, t.by) : v < 1 ? 1 - (1 - p) * Math.pow((1 - v) / (1 - p), t.by) : v } return
    case "vivid": {
      const l = lumOf(r, g, b), hi = Math.max(r, g, b), lo = Math.min(r, g, b), s = hi > 1e-6 ? (hi - lo) / hi : 0, k = t.all * (1 + t.dull * (1 - clamp01(s)))
      for (let i = 0; i < 3; i++) c[i] = l + (c[i] - l) * k
      return within(c, l)
    }
    case "curves": {
      for (let k = 0; k < 3; k++) c[k] = onCurve(t.at, STEPS * (k + 1), onCurve(t.at, 0, c[k]))
      if (t.light) { const l = lumOf(c[0], c[1], c[2]), to = onCurve(t.light, 0, l), q = l > 1e-6 ? to / l : 1, over = Math.max(c[0], c[1], c[2]) * q
        // Lo que se saldría se acerca al blanco en vez de cambiar de color
        for (let k = 0; k < 3; k++) { const v = c[k] * q; c[k] = over > 1 && to < 1 ? to + ((v - to) * (1 - to)) / Math.max(1e-6, over - to) : v } }
      return
    }
    case "wheels": for (let k = 0; k < 3; k++) { const v = (c[k] + t.lift[k] * (1 - c[k])) * t.gain[k]; c[k] = v > 0 ? Math.pow(v, t.gamma[k]) : v } return
    case "split": {
      const l = clamp01(lumOf(r, g, b)), up = easeIn(t.middle - 0.5, t.middle + 0.5, l)
      for (let k = 0; k < 3; k++) c[k] *= t.shadows[k] * (1 - up) + t.lights[k] * up
      const L = lumOf(r, g, b), now = lumOf(c[0], c[1], c[2]), q = now > 1e-9 ? L / now : 1
      for (let k = 0; k < 3; k++) c[k] *= q
      return within(c, L)
    }
    case "hue": {
      const hi = Math.max(r, g, b), lo = Math.min(r, g, b)
      if (hi - lo < 1e-7) return
      const h = hueOf(r, g, b), i = Math.floor(h), u = h - i, a = (i % 360) * 3, z = ((i + 1) % 360) * 3, turn = t.at[a] * (1 - u) + t.at[z] * u, vivid = t.at[a + 1] * (1 - u) + t.at[z + 1] * u, light = t.at[a + 2] * (1 - u) + t.at[z + 2] * u
      const L = lumOf(r, g, b), s = clamp01((hi - lo) / Math.max(1e-6, hi))
      if (turn) turned(c, turn)
      const now = lumOf(c[0], c[1], c[2]), q = (now > 1e-9 ? L / now : 1) * (1 + (light - 1) * s)
      for (let k = 0; k < 3; k++) c[k] = L * (1 + (light - 1) * s) + (c[k] * q - L * (1 + (light - 1) * s)) * vivid
      return within(c, lumOf(c[0], c[1], c[2]))
    }
    case "table": return t.table.size ? cubed(t.table, c) : undefined
    case "steps": for (let k = 0; k < 3; k++) { const x = clamp01(c[k]) * (t.n - 1), i = Math.floor(x), u = x - i, e = t.soft * 0.5; c[k] = (i + (e > 0 ? easeIn(0.5 - e, 0.5 + e, u) : u < 0.5 ? 0 : 1)) / (t.n - 1) } return
    case "invert": for (let k = 0; k < 3; k++) c[k] = 1 - c[k]; return
    case "mono": { const l = r * t.by[0] + g * t.by[1] + b * t.by[2]; for (let k = 0; k < 3; k++) c[k] = l * (t.color ? t.color[k] : 1); return }
  }
}
/** Un color más vivo de lo que cabe se acerca a su gris lo justo: cortar el canal que se sale cambiaría el tono y dejaría una mancha lisa. */
function within(c: Float64Array, L: number): void {
  const hi = Math.max(c[0], c[1], c[2]), lo = Math.min(c[0], c[1], c[2])
  if (hi <= 1 && lo >= 0) return
  if (L >= 1 || L <= 0) return void c.fill(L)
  const k = Math.min(hi > 1 ? (1 - L) / (hi - L) : 1, lo < 0 ? L / (L - lo) : 1)
  for (let i = 0; i < 3; i++) c[i] = L + (c[i] - L) * k
}
/** Gira el tono sin tocar la suma: una vuelta alrededor del eje de los grises. */
function turned(c: Float64Array, deg: number): void {
  const a = (deg * Math.PI) / 180, k = Math.cos(a), s = Math.sin(a) / Math.sqrt(3), m = (1 - k) / 3, [r, g, b] = c
  c[0] = r * (k + m) + g * (m - s) + b * (m + s)
  c[1] = r * (m + s) + g * (k + m) + b * (m - s)
  c[2] = r * (m - s) + g * (m + s) + b * (k + m)
}
/** Un color en una tabla: por tetraedros, que en los grises no tiñe. */
export function cubed({ size, flat, data, min, max }: Table, c: Float64Array): void {
  const n = size - 1
  if (flat) {
    for (let k = 0; k < 3; k++) { const x = clamp01((c[k] - min[k]) / (max[k] - min[k])) * n, i = Math.min(n - 1, Math.floor(x)), u = x - i; c[k] = data[i * 3 + k] * (1 - u) + data[(i + 1) * 3 + k] * u }
    return
  }
  const x = clamp01((c[0] - min[0]) / (max[0] - min[0])) * n, y = clamp01((c[1] - min[1]) / (max[1] - min[1])) * n, z = clamp01((c[2] - min[2]) / (max[2] - min[2])) * n
  const i = Math.min(n - 1, Math.floor(x)), j = Math.min(n - 1, Math.floor(y)), k = Math.min(n - 1, Math.floor(z)), u = x - i, v = y - j, w = z - k
  const at = (a: number, b: number, q: number): number => ((k + q) * size * size + (j + b) * size + i + a) * 3, o = at(0, 0, 0), e = at(1, 1, 1)
  // El camino de la esquina de abajo a la de arriba pasa por dos más, según cuál de los tres ejes va por delante
  const [p, q, a, b, d] = u >= v ? (v >= w ? [at(1, 0, 0), at(1, 1, 0), u, v, w] : u >= w ? [at(1, 0, 0), at(1, 0, 1), u, w, v] : [at(0, 0, 1), at(1, 0, 1), w, u, v]) : u >= w ? [at(0, 1, 0), at(1, 1, 0), v, u, w] : v >= w ? [at(0, 1, 0), at(0, 1, 1), v, w, u] : [at(0, 0, 1), at(0, 1, 1), w, v, u]
  for (let m = 0; m < 3; m++) c[m] = data[o + m] * (1 - a) + data[p + m] * (a - b) + data[q + m] * (b - d) + data[e + m] * d
}

/** Una lista de retoques sobre unas filas, con lo que deje pasar la máscara. El color se retoca sin lo que tapa. */
export function tintRows({ p, list, mask, amount }: { p: { w: number; d: Float32Array }; list: readonly Tint[]; mask: Float32Array | null; amount: number }, from: number, to: number): void {
  const { w, d } = p, c = new Float64Array(3)
  for (let i = from * w, o = i * 4, end = to * w; i < end; i++, o += 4) {
    const a = d[o + 3], k = mask ? mask[i] * amount : amount
    if (!(a > 0) || !(k > 0)) continue
    const q = a < 1 ? 1 / a : 1
    c[0] = d[o] * q; c[1] = d[o + 1] * q; c[2] = d[o + 2] * q
    for (const t of list) tint(t, c)
    for (let m = 0; m < 3; m++) { const v = c[m] * a; d[o + m] = k < 1 ? d[o + m] * (1 - k) + v * k : v }
  }
}
export type { Plate }
