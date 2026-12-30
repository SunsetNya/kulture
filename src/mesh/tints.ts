// Cuentas sobre los colores pintados en una malla: mezclar uno con lo que hay y retocar lo pintado. Los colores van en lineal, cuatro números (el cuarto,
// cuánto tapa); lo que en un programa de dibujo se hace sobre el color que se ve (tono, contraste, niveles) se hace aquí también sobre el que se ve.

import { linearToSrgb, srgbToLinear } from "../tex/color.ts"
import type { PolyMesh } from "./mesh.ts"
import type { Sheet } from "./sheets.ts"

/** Las dos curvas del color que se ve, en tablas: un millón de vértices son seis millones de potencias. */
const STEPS = 1 << 15
let curves: { seen: Float64Array; lit: Float64Array } | null = null
const table = (f: (v: number) => number): Float64Array => { const t = new Float64Array(STEPS + 2); for (let i = 0; i < t.length; i++) t[i] = f(i / STEPS); return t }
const tables = (): { seen: Float64Array; lit: Float64Array } => (curves ??= { seen: table((v) => (v >= 1 ? 1 : linearToSrgb(v))), lit: table((v) => srgbToLinear(v)) })
const read = (t: Float64Array, v: number): number => { const x = v * STEPS, i = x | 0; return t[i] + (t[i + 1] - t[i]) * (x - i) }
/** Un canal, de lineal a como se ve, y al revés. De 0 a 1. */
export const seenAs = (v: number): number => (v <= 0.004 ? linearToSrgb(v) : v >= 1 ? 1 : read(tables().seen, v))
export const litAs = (v: number): number => (v <= 0 ? 0 : v >= 1 ? 1 : read(tables().lit, v))

export const BLENDS = ["mix", "add", "subtract", "multiply", "screen", "overlay", "lighten", "darken", "erase"] as const
export type Blend = (typeof BLENDS)[number]
/** Mezcla (r, g, b, a) con lo que hay en `D[o…]`, tanto como diga `k`. `erase`: quita tapado y deja el color. */
export function blended(D: Float32Array, o: number, r: number, g: number, b: number, a: number, k: number, how: Blend): void {
  if (!(k > 0)) return
  if (how === "erase") {
    D[o + 3] *= 1 - Math.min(1, k)
    return
  }
  const was = D[o + 3], t = Math.min(1, k) * a
  for (let c = 0; c < 3; c++) {
    const x = D[o + c], y = c === 0 ? r : c === 1 ? g : b
    const v = how === "mix" ? y : how === "add" ? x + y : how === "subtract" ? Math.max(0, x - y) : how === "multiply" ? x * y : how === "screen" ? 1 - (1 - x) * (1 - y) : how === "overlay" ? (x < 0.5 ? 2 * x * y : 1 - 2 * (1 - x) * (1 - y)) : how === "lighten" ? Math.max(x, y) : Math.min(x, y)
    // Donde no había nada pintado, el color entra entero: si no, el borde se ensuciaría con el de debajo, que no se ve
    const w = how === "mix" ? (t > 0 ? t / (t + was * (1 - t)) : 0) : t
    D[o + c] = x + (v - x) * w
  }
  D[o + 3] = was + (1 - was) * t
}

export type Adjust = { hue?: number; saturation?: number; brightness?: number; contrast?: number; gamma?: number; levels?: readonly [number, number]; invert?: boolean; opacity?: number }
/** Retoca lo pintado, cada color en lo que diga `K`. */
export function retouch(D: Float32Array, K: ArrayLike<number>, { hue = 0, saturation = 1, brightness = 0, contrast = 1, gamma = 1, levels, invert, opacity }: Adjust): void {
  const n = K.length, low = levels?.[0] ?? 0, span = levels ? levels[1] - levels[0] : 1, turned = hue !== 0 || saturation !== 1, flat = !levels && brightness === 0 && contrast === 1 && gamma === 1 && !invert
  // De un canal como se ve a como queda, ya en lineal
  const one = (v: number): number => {
    v = ((v - low) / span - 0.5) * contrast + 0.5 + brightness
    if (gamma !== 1) v = Math.pow(v < 0 ? 0 : v, 1 / gamma)
    return srgbToLinear(Math.max(0, Math.min(1, invert ? 1 - v : v)))
  }
  if (!turned && !flat) {
    // Cada canal por su lado: la cuenta entera cabe en una tabla. Va por la raíz cuadrada, para que lo oscuro tenga tantos pasos como lo claro
    const T = new Float64Array(STEPS + 2)
    for (let i = 0; i < T.length; i++) T[i] = one(linearToSrgb(Math.min(1, (i / STEPS) ** 2)))
    for (let k = 0, o = 0; k < n; k++, o += 4) {
      const t = K[k] > 1 ? 1 : K[k]
      if (!(t > 0)) continue
      for (let c = o; c < o + 3; c++) {
        const v = D[c], x = (v <= 0 ? 0 : v >= 1 ? 1 : Math.sqrt(v)) * STEPS, i = x | 0, y = T[i] + (T[i + 1] - T[i]) * (x - i)
        D[c] = v + (y - v) * t
      }
    }
  } else if (turned) {
    const a = (hue * Math.PI) / 180, C = Math.cos(a) * saturation, S = Math.sin(a) * saturation, { seen, lit } = tables(), T = flat ? lit : table(one)
    for (let k = 0, o = 0; k < n; k++, o += 4) {
      const t = K[k] > 1 ? 1 : K[k]
      if (!(t > 0)) continue
      const R = D[o], G = D[o + 1], B = D[o + 2], r = R <= 0.004 ? linearToSrgb(R) : R >= 1 ? 1 : read(seen, R), g = G <= 0.004 ? linearToSrgb(G) : G >= 1 ? 1 : read(seen, G), b = B <= 0.004 ? linearToSrgb(B) : B >= 1 ? 1 : read(seen, B)
      // Tono y viveza alrededor del gris que tiene la misma luz: girar el tono no aclara ni oscurece. Dos ejes de color perpendiculares al del gris (los de YIQ, con las luces de hoy)
      const y = 0.2126 * r + 0.7152 * g + 0.0722 * b, u = r - y, v = b - y, r2 = y + u * C - v * S, b2 = y + u * S + v * C, g2 = (y - 0.2126 * r2 - 0.0722 * b2) / 0.7152
      D[o] = R + (read(T, r2 < 0 ? 0 : r2 > 1 ? 1 : r2) - R) * t
      D[o + 1] = G + (read(T, g2 < 0 ? 0 : g2 > 1 ? 1 : g2) - G) * t
      D[o + 2] = B + (read(T, b2 < 0 ? 0 : b2 > 1 ? 1 : b2) - B) * t
    }
  }
  if (opacity !== undefined) for (let k = 0, o = 3; k < n; k++, o += 4) if (K[k] > 0) D[o] += (opacity - D[o]) * Math.min(1, K[k])
}

/** Un color liso, mezclado sin más con lo que hay: lo mismo que `blended` con «mix», de una vez. */
export function washed(D: Float32Array, K: ArrayLike<number>, r: number, g: number, b: number): void {
  for (let k = 0, o = 0; k < K.length; k++, o += 4) {
    const t = K[k] > 1 ? 1 : K[k]
    if (!(t > 0)) continue
    const was = D[o + 3], all = t + was * (1 - t), w = t / all
    D[o] += (r - D[o]) * w
    D[o + 1] += (g - D[o + 1]) * w
    D[o + 2] += (b - D[o + 2]) * w
    D[o + 3] = all
  }
}

/** Difumina lo pintado: cada vértice se acerca a la media de los que tiene al lado, tantas veces como se diga. */
export function softened(D: Float32Array, mesh: PolyMesh, times: number, k: ArrayLike<number> | null): Float32Array {
  const { a, b } = mesh.edges().flat(), n = new Uint16Array(mesh.nv)
  for (let e = 0; e < a.length; e++) (n[a[e]]++, n[b[e]]++)
  let now = D
  for (let i = 0; i < times; i++) {
    const sum = new Float64Array(D.length), out = new Float32Array(D.length)
    for (let e = 0; e < a.length; e++) { const p = a[e] * 4, q = b[e] * 4; for (let c = 0; c < 4; c++) (sum[p + c] += now[q + c]), (sum[q + c] += now[p + c]) }
    for (let v = 0; v < mesh.nv; v++) { const t = n[v] ? 0.5 * (k ? k[v] : 1) : 0; for (let c = 0; c < 4; c++) out[v * 4 + c] = now[v * 4 + c] * (1 - t) + (n[v] ? (sum[v * 4 + c] / n[v]) * t : 0) }
    now = out
  }
  return now
}

/**
 * Donde no hay nada pintado (cero de opacidad), el color de al lado: entre un vértice pintado y otro sin pintar se mezclan los dos colores además de su
 * opacidad, y si el de este fuera otro se vería un cerco.
 */
export function bled(D: Float32Array, { FO, FV, nf, nv }: PolyMesh, sharp: boolean): void {
  const n = sharp ? FV.length : nv
  let bare = false
  for (let o = 3; o < n * 4 && !bare; o += 4) bare = !(D[o] > 0)
  if (!bare) return
  const sum = new Float32Array(n * 4), at = (k: number): number => (sharp ? k : FV[k]) * 4
  let any = false
  for (let f = 0; f < nf; f++) {
    let r = 0, g = 0, b = 0, a = 0, holes = false
    for (let k = FO[f]; k < FO[f + 1]; k++) { const o = at(k), w = D[o + 3]; if (w > 0) { r += D[o] * w; g += D[o + 1] * w; b += D[o + 2] * w; a += w } else holes = true }
    if (!holes || !(a > 0)) continue
    any = true
    for (let k = FO[f]; k < FO[f + 1]; k++) { const o = at(k); if (!(D[o + 3] > 0)) { sum[o] += r; sum[o + 1] += g; sum[o + 2] += b; sum[o + 3] += a } }
  }
  if (any) for (let o = 0; o < n * 4; o += 4) if (sum[o + 3] > 0) for (let c = 0; c < 3; c++) D[o + c] = sum[o + c] / sum[o + 3]
}

const shares = new WeakMap<PolyMesh, Float64Array>()
/** La superficie que le toca a cada vértice: de cada cara suya, su parte. */
function shareOf(mesh: PolyMesh): Float64Array {
  let S = shares.get(mesh)
  if (!S) {
    const { FO, FV, nf, nv } = mesh, W = mesh.faceAreas()
    shares.set(mesh, (S = new Float64Array(nv)))
    for (let f = 0; f < nf; f++) for (let k = FO[f], e = FO[f + 1], w = W[f] / (e - k); k < e; k++) S[FV[k]] += w
  }
  return S
}
/** El color medio de lo pintado, repartido por superficie, y qué parte tapa. */
export function meanOf({ data, by }: Sheet, mesh: PolyMesh): { color: [number, number, number]; covered: number } {
  let r = 0, g = 0, b = 0, a = 0, all = 0
  if (by === "vertex") {
    const S = shareOf(mesh)
    for (let v = 0, o = 0; v < S.length; v++, o += 4) { const w = S[v], t = w * data[o + 3]; r += data[o] * t; g += data[o + 1] * t; b += data[o + 2] * t; a += t; all += w }
  } else {
    const { FO, nf } = mesh, W = mesh.faceAreas()
    for (let f = 0; f < nf; f++) for (let k = FO[f], e = FO[f + 1], w = W[f] / (e - k); k < e; k++) { const o = k * 4, t = w * data[o + 3]; r += data[o] * t; g += data[o + 1] * t; b += data[o + 2] * t; a += t; all += w }
  }
  return { color: a > 0 ? [r / a, g / a, b / a] : [0, 0, 0], covered: all > 0 ? a / all : 0 }
}
