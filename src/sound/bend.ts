// Lo que le pasa a la mezcla con el tiempo: que se frene (todo baja de tono y va más despacio, como una cinta a la que se le pone el dedo) y
// que unos sonidos se aparten cuando entran otros. Son cuentas; cuándo y a quién, en la mezcla de la escena.

import type { Mixdown } from "../core/sound.ts"
import { RATE } from "./aac.ts"
import { smooth } from "./dsp.ts"
import { decibels, linear, loudness } from "./mix.ts"

/** El tiempo se frena de `start` a `end`: en `into` segundos baja hasta `rate` y en los últimos `back` vuelve. */
export type Slow = { readonly id: string; readonly start: number; readonly end: number; readonly rate: number; readonly into: number; readonly back: number; readonly only?: readonly string[]; readonly except?: readonly string[] }
/** `down` baja `by` decibelios mientras suena `under`. */
export type Duck = { readonly id: string; readonly down: readonly string[]; readonly under: readonly string[]; readonly by: number; readonly attack: number; readonly release: number }
/** La mezcla con lo que no nombra src/core/sound.ts. */
export type Mix = Mixdown & { readonly slow?: readonly Slow[]; readonly duck?: readonly Duck[] }

/** A qué velocidad pasa el tiempo en un segundo de la escena, con todos los frenazos que valen para un sonido. */
export type Pace = { readonly at: (t: number) => number; /** Si en ese rato hay algún frenazo. */ readonly touches: (from: number, to: number) => boolean }
export function paceOf(slows: readonly Slow[] | undefined, id: string): Pace | undefined {
  const mine = (slows ?? []).filter((s) => (!s.only || s.only.includes(id)) && !s.except?.includes(id))
  if (!mine.length) return undefined
  return {
    // Se baja y se sube por octavas: al oído, un frenazo parejo
    at: (t) => mine.reduce((v, s) => (t <= s.start || t >= s.end ? v : v * s.rate ** Math.min(smooth((t - s.start) / Math.max(0.01, s.into)), smooth((s.end - t) / Math.max(0.01, s.back)))), 1),
    touches: (from, to) => mine.some((s) => s.end > from && s.start < to),
  }
}
/** Cuántos segundos de escena ocupa algo que dura `long` y empieza en `start`. */
export function lasting(pace: Pace | undefined, start: number, long: number): number {
  if (!pace || !Number.isFinite(long)) return long
  let t = start
  for (let left = long; left > 0; t += 0.01) { if (!pace.touches(t, Infinity)) return t + left - start; left -= 0.01 * pace.at(t + 0.005) }
  return t - start
}

/** Cada cuánto se mira si suena lo que manda, en segundos. */
const LOOK = 0.01
/** Cuánto baja lo que se aparta, en veces, cada centésima de segundo: `loud`, lo que manda, desde la muestra `at` de `n`. */
export function ducked(loud: readonly { readonly channels: readonly Float32Array[]; readonly at: number }[], n: number, { by, attack, release }: Duck): Float32Array {
  const step = LOOK * RATE, parts = Math.ceil(n / step) + 1, on = new Float32Array(parts)
  for (const { channels, at } of loud) {
    // Suena si está a menos de 20 dB de lo que suele: el silencio entre dos palabras no cuenta como voz
    const floor = loudness(channels).lufs - 20
    if (!Number.isFinite(floor)) continue
    for (let i = 0; i < channels[0].length; i += step) { let s = 0; for (const c of channels) for (let j = i; j < Math.min(c.length, i + step); j++) s += c[j] * c[j]; const v = smooth((10 * Math.log10(s / step + 1e-12) - floor + 6) / 12), k = Math.round((at + i) / step); if (k >= 0 && k < parts && v > on[k]) on[k] = v }
  }
  // Se aparta antes de que entre (aquí se sabe lo que viene) y vuelve despacio
  const ahead = Math.max(1, Math.round(attack / LOOK)), out = new Float32Array(parts), fall = Math.exp(-LOOK / Math.max(0.01, release / 2.3))
  for (let i = parts - 1, v = 0; i >= 0; i--) { v = Math.max(on[i], v - 1 / ahead); out[i] = v }
  for (let i = 0, v = 0; i < parts; i++) { v = Math.max(out[i], v * fall); out[i] = v }
  for (let i = 0; i < parts; i++) out[i] = linear(by * out[i])
  return out
}
/** Multiplica un trozo de mezcla, que empieza en la muestra `at`, por esa curva. */
export function ride(channels: readonly Float32Array[], at: number, curve: Float32Array): void {
  const step = LOOK * RATE
  for (const c of channels) for (let i = 0; i < c.length; i++) { const p = Math.max(0, (at + i) / step), k = Math.min(curve.length - 1, Math.floor(p)); c[i] *= curve[k] + ((curve[k + 1] ?? curve[k]) - curve[k]) * (p - k) }
}
export const lowest = (curve: Float32Array): number => decibels(curve.reduce((a, b) => Math.min(a, b), 1))
