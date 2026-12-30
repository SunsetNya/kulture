// De la luz a la pantalla: las curvas de la escena (AgX, exacta y de cine, tone.ts), las de otros programas (ACES, Khronos PBR neutral) y ninguna.

import { KultureError, suggest } from "../core/errors.ts"
import type { Tone } from "../core/scene.ts"
import { type Look, makeToner } from "../render/tone.ts"
import { clamp01, toLight, toScreen } from "./image.ts"

export type Curve = { readonly name: Tone | "aces" | "pbr" | "exact"; readonly look: Look }
type Pic = { w: number; h: number; d: Float32Array }
const OWN: readonly string[] = ["agx", "neutral", "filmic"], NAMES = [...OWN, "aces", "pbr", "exact"]

export function curveNamed(name: unknown, own: Curve, w: { contrast?: number; saturation?: number }, path: string): Curve {
  if (name !== undefined && !NAMES.includes(name as string)) throw new KultureError("bad_params", `No hay ninguna curva "${String(name)}".`, { path: `${path}.curve`, received: name, hint: `Hay: ${NAMES.join(", ")}.${suggest(String(name), NAMES)}` })
  const kept = name === undefined || name === own.name ? own : { name: name as Curve["name"], look: { contrast: 1, saturation: 1, warmth: 0 } }
  return { name: kept.name, look: { ...kept.look, ...(w.contrast !== undefined ? { contrast: w.contrast } : {}), ...(w.saturation !== undefined ? { saturation: w.saturation } : {}) } }
}

/** ACES 1.x, el ajuste de Stephen Hill a la salida de sRGB: lo que da un motor de juegos cuando dice «ACES». */
function aces(c: Float64Array): void {
  const [r, g, b] = c, k = 1.0 / 0.6, a0 = (0.59719 * r + 0.35458 * g + 0.04823 * b) * k, a1 = (0.076 * r + 0.90834 * g + 0.01566 * b) * k, a2 = (0.0284 * r + 0.13383 * g + 0.83777 * b) * k
  const f = (v: number): number => (v * (v + 0.0245786) - 0.000090537) / (v * (0.983729 * v + 0.432951) + 0.238081), x = f(a0), y = f(a1), z = f(a2)
  c[0] = clamp01(1.60475 * x - 0.53108 * y - 0.07367 * z)
  c[1] = clamp01(-0.10208 * x + 1.10813 * y - 0.00605 * z)
  c[2] = clamp01(-0.00327 * x - 0.07276 * y + 1.07602 * z)
}
/** Khronos PBR neutral: los colores de un material salen como son, y solo se comprime lo que más brilla. */
function pbr(c: Float64Array): void {
  const start = 0.8 - 0.04, x = Math.min(c[0], c[1], c[2]), off = x < 0.08 ? x - 6.25 * x * x : 0.04
  for (let i = 0; i < 3; i++) c[i] -= off
  const peak = Math.max(c[0], c[1], c[2])
  if (peak < start) return
  const d = 1 - start, top = 1 - (d * d) / (peak + d - start), g = 1 - 1 / (0.15 * (peak - top) + 1)
  for (let i = 0; i < 3; i++) c[i] = c[i] * (top / peak) * (1 - g) + top * g
}

let last: { key: string; f: (c: Float64Array) => void } | null = null
/** La curva, como función de un color de luz a uno de pantalla (lineal, de 0 a 1). */
export function toned(curve: Curve): (c: Float64Array) => void {
  const key = JSON.stringify(curve)
  if (last?.key === key) return last.f
  let f: (c: Float64Array) => void
  if (OWN.includes(curve.name)) { const t = makeToner(curve.name as Tone, 1, curve.look, true); f = (c) => t(c[0], c[1], c[2], c) }
  else {
    const { contrast, saturation } = curve.look, map = curve.name === "aces" ? aces : curve.name === "pbr" ? pbr : (c: Float64Array) => void c.forEach((v, i) => (c[i] = clamp01(v)))
    f = (c) => {
      if (contrast !== 1) for (let i = 0; i < 3; i++) c[i] = 0.18 * Math.pow(Math.max(0, c[i]) / 0.18, contrast)
      map(c)
      if (saturation !== 1) { const l = 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]; for (let i = 0; i < 3; i++) c[i] = clamp01(l + (c[i] - l) * saturation) }
    }
  }
  last = { key, f }
  return f
}
export type Toning = { a: Pic; b: Pic; curve: Curve; rest: Float32Array | null }
export function toneRows({ a, b, curve, rest }: Toning, from: number, to: number): void {
  const f = toned(curve), c = new Float64Array(3)
  for (let i = from * a.w * 4, end = to * a.w * 4; i < end; i += 4) {
    const u = a.d[i + 3], q = u > 0 ? (u < 1 ? 1 / u : 1) : 0
    b.d[i + 3] = u
    // Lo que brilla sin tapar nada (una llama) también se ve
    if (!q) { c[0] = a.d[i]; c[1] = a.d[i + 1]; c[2] = a.d[i + 2]; if (c[0] + c[1] + c[2] > 0) { f(c); for (let k = 0; k < 3; k++) b.d[i + k] = toScreen(c[k]) } else b.d[i] = b.d[i + 1] = b.d[i + 2] = 0; continue }
    c[0] = a.d[i] * q; c[1] = a.d[i + 1] * q; c[2] = a.d[i + 2] * q
    f(c)
    if (rest) for (let k = 0; k < 3; k++) c[k] = clamp01(c[k] + rest[i + k])
    for (let k = 0; k < 3; k++) b.d[i + k] = toScreen(c[k]) * u
  }
}
/** Solo la gamma, para ir y volver de una imagen que ya lleva la curva. */
export function wireRows({ a, b, up }: { a: Pic; b: Pic; up: boolean }, from: number, to: number): void {
  const f = up ? toScreen : toLight
  for (let i = from * a.w * 4, end = to * a.w * 4; i < end; i += 4) {
    const u = a.d[i + 3], q = u > 0 && u < 1 ? 1 / u : 1, k = u > 0 && u < 1 ? u : 1
    b.d[i] = f(a.d[i] * q) * k; b.d[i + 1] = f(a.d[i + 1] * q) * k; b.d[i + 2] = f(a.d[i + 2] * q) * k; b.d[i + 3] = u
  }
}
