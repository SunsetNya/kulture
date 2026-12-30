// El viento de una escena pintada: cada cosa con `sway` se inclina por su altura, con las rachas que recorren el campo. No toca el documento: cambia dónde está cada
// cosa al ir a dibujarla, y por eso vale para miles de copias.

import type { Obj, State } from "../core/doc.ts"
import type { Mat4 } from "../math/vec.ts"

/** Cómo sopla: hacia dónde y a cuánto (m/s), y cuántos metros mide una racha. */
export type WindSpec = { to?: readonly number[]; gust?: number }
export type Lean = (o: Obj, world: Mat4) => Mat4

const hash = (x: number, y: number): number => { const v = Math.sin(x * 127.1 + y * 311.7) * 43758.5453; return v - Math.floor(v) }
const swell = (x: number, y: number): number => {
  const i = Math.floor(x), j = Math.floor(y), f = x - i, g = y - j, u = f * f * (3 - 2 * f), v = g * g * (3 - 2 * g)
  return (hash(i, j) * (1 - u) + hash(i + 1, j) * u) * (1 - v) + (hash(i, j + 1) * (1 - u) + hash(i + 1, j + 1) * u) * v
}
/** Lo que se inclina un sitio, en la dirección del viento, de 0 a 1 y algo más; y lo que se menea de lado. */
export function gustAt(x: number, y: number, time: number, to: readonly number[], size: number): [number, number] {
  const speed = Math.hypot(to[0], to[1]), a = to[0] / (speed || 1), b = to[1] / (speed || 1), along = (x * a + y * b - time * speed) / size, across = (y * a - x * b) / size / 1.6
  const big = swell(along, across), small = swell(along * 2.7 + 9, across * 2.7 - time * 0.3), own = hash(x * 3.1, y * 2.3) * 6.283
  return [0.28 + 0.62 * big * big * (3 - 2 * big) + 0.22 * (small - 0.5) + 0.07 * Math.sin(time * 7.3 + own), 0.1 * Math.sin(time * 4.1 + own * 1.7) + 0.12 * (small - 0.5)]
}
/** Quién se inclina y cuánto, a los `time` segundos. Nada, si no hay viento o nada lo nota. */
export function leaning(state: State, wind: WindSpec | undefined, time: number): Lean | null {
  if (!wind) return null
  const sways = new Map<string, number>()
  for (const [id, m] of state.materials) if (m.drawn?.sway) sways.set(id, m.drawn.sway)
  const to = wind.to ?? [3, 0], size = wind.gust ?? 6, speed = Math.hypot(to[0], to[1])
  if (!sways.size || !speed) return null
  const a = to[0] / speed, b = to[1] / speed
  return (o, w) => {
    let k = 0
    for (const m of o.materials) k = Math.max(k, sways.get(m) ?? 0)
    if (!k) return w
    const [f, s] = gustAt(w[12], w[13], time, to, size), x = k * (a * f - b * s), y = k * (b * f + a * s), out = [...w] as unknown as number[]
    // Lo alto se va con el viento; el pie no se mueve. Y baja un poco, que un tallo no se estira
    const drop = 1 / Math.sqrt(1 + x * x + y * y)
    for (let c = 0; c < 12; c += 4) (out[c] += x * w[c + 2] * drop), (out[c + 1] += y * w[c + 2] * drop), (out[c + 2] = w[c + 2] * drop)
    return out as unknown as Mat4
  }
}
