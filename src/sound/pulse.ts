// Lo que suena, en números, para lo que se mueve a su ritmo: cuánto se oye en cada instante (entero, o solo los graves o los agudos) y sus golpes. Se mira el
// sonido tal como se hizo, sin la sala ni lo lejos que esté: lo que bota al compás no bota menos porque la cámara se aleje.

import type { SceneSettings } from "../core/scene.ts"
import { RATE } from "./aac.ts"
import { type Pace, type Slow, paceOf } from "./bend.ts"
import { eq } from "./dsp.ts"
import { loadSound } from "./files.ts"
import { LASTING, lengthOf, played } from "./make.ts"
import { linear } from "./mix.ts"
import { looped, playScore } from "./music.ts"
import { readScore } from "./score.ts"
import { type Noise, heardThrough } from "./through.ts"

/** Los trozos del sonido con nombre, en hercios. */
export const BANDS: { readonly [name: string]: readonly [number, number] } = { low: [20, 150], mid: [300, 2500], high: [4000, 16000], all: [20, 20000] }
export type Reach = string | readonly [number, number]

/** Cuántas veces por segundo se apunta lo que suena, y lo que tarda en subir y en apagarse un golpe a la vista. */
const TICKS = 200, RISE = 0.012, FADE = 0.07
type Pulse = { /** De 0 a 1 en cada marca: 1, lo más fuerte que llega a sonar. */ readonly level: Float32Array; /** Los segundos en los que da un golpe. */ readonly hits: Float64Array; readonly seconds: number }
const known = new WeakMap<object, Map<string, Pulse>>()

/** Lo que suena en un trozo, sin compases: la fuerza de cada marca, y dónde sube de golpe. */
function pulseOf(channels: readonly Float32Array[], [low, high]: readonly [number, number], loop: boolean): Pulse {
  const n = channels[0].length, x = new Float32Array(n)
  for (const c of channels) for (let i = 0; i < n; i++) x[i] += c[i] / channels.length
  for (let k = 0; k < 2; k++) { if (low > 25) eq(x, "high", low); if (high < 18000) eq(x, "low", high) }
  const step = RATE / TICKS, m = Math.max(1, Math.ceil(n / step)), raw = new Float32Array(m)
  // La fuerza en una ventana de media onda de lo más grave que entra: más corta, temblaría con cada vaivén. Solo hacia atrás, que un golpe no se note antes de darlo
  const wide = Math.max(1, Math.round(TICKS / Math.max(30, low) / 2 + 0.5)), sum = new Float64Array(m + 1)
  for (let k = 0; k < m; k++) { let s = 0; for (let i = Math.floor(k * step), end = Math.min(n, Math.floor((k + 1) * step)); i < end; i++) s += x[i] * x[i]; sum[k + 1] = sum[k] + s / step }
  for (let k = 0; k < m; k++) { const a = Math.max(0, k - wide), b = k + 1; raw[k] = Math.sqrt((sum[b] - sum[a]) / (b - a)) }
  const top = Float32Array.from(raw).sort()[Math.min(m - 1, Math.floor(0.995 * m))] || 1, level = new Float32Array(m), climb = 1 - Math.exp(-1 / (TICKS * RISE)), fall = Math.exp(-1 / (TICKS * FADE))
  // Sube muy deprisa y baja poco a poco: de golpe, la estela de lo que se mueve saldría a escalones. En un bucle, lo que queda del final sigue al principio
  let v = loop ? Math.min(1, raw[m - 1] / top) : 0
  for (let k = 0; k < m; k++) { const x = Math.min(1, raw[k] / top); level[k] = v = x > v ? v + (x - v) * climb : Math.max(x, v * fall) }
  // Un golpe: lo que sube en cincuenta milésimas, si es de lo que más sube en medio segundo y bastante más de lo corriente
  const back = Math.round(0.05 * TICKS), rise = Float32Array.from(raw, (r, k) => Math.max(0, r - (k >= back ? raw[k - back] : loop ? raw[(k - back + m) % m] : 0)) / top), sorted = Float32Array.from(rise).sort(), usual = sorted[Math.floor(0.6 * m)], hits: number[] = []
  const room = Math.round(0.09 * TICKS), least = Math.max(0.12, 3 * usual)
  for (let k = 0; k < m; k++) {
    if (rise[k] < least) continue
    let best = true
    for (let j = Math.max(0, k - room); j <= Math.min(m - 1, k + room) && best; j++) if (rise[j] > rise[k] || (rise[j] === rise[k] && j < k)) best = false
    if (!best) continue
    // Donde empieza a subir, y no donde acaba
    let from = k
    while (from > Math.max(0, k - back) && raw[from - 1] < raw[from] && raw[from] > raw[k] * 0.35) from--
    hits.push(from / TICKS)
  }
  return { level, hits: Float64Array.from(hits), seconds: n / RATE }
}

/** Las veces que ha pasado el tiempo suyo entre dos segundos de la escena, con los frenazos que haya. */
function gone(pace: Pace | undefined, from: number, to: number): number {
  if (!pace || !pace.touches(from, to)) return to - from
  let s = 0
  for (let t = from; t < to; t += 0.01) { const d = Math.min(0.01, to - t); s += d * pace.at(t + d / 2) }
  return s
}

type Turn = { readonly p: Pulse; readonly gain: number; /** El segundo suyo que suena. */ readonly at: number; /** Las vueltas enteras que lleva, si se repite. */ readonly laps: number; readonly loop: boolean; readonly first: number }
/** Lo que suena de `s` en ese segundo de la escena: cada vez que se ha tocado y aún dura. `past`: también lo que ya acabó. */
function turnsOf(scene: SceneSettings, s: Noise, reach: readonly [number, number], t: number, past = false): Turn[] {
  const endless = !!s.make && LASTING.has(s.make.kind), loop = s.loop || endless, song = s.score ? playScore(s.score) : null
  const plain = s.file ? loadSound(s.file.path).channels : song ? (loop ? looped(song) : song.channels) : played(s.make!), channels = heardThrough(plain, s, loop)
  const all = known.get(channels[0]) ?? new Map<string, Pulse>(), key = `${reach.join()}|${loop}`, p = all.get(key) ?? pulseOf(channels, reach, loop)
  all.set(key, p)
  known.set(channels[0], all)
  const pace = paceOf((scene.mix as { slow?: readonly Slow[] }).slow, s.id), first = s.from / (s.speed ?? 1), out: Turn[] = []
  for (const start of s.times.length ? s.times : [0]) {
    if (t < start) continue
    const own = gone(pace, start, t), long = s.long ?? (loop ? Infinity : p.seconds - first)
    if (own >= long && !past) continue
    const x = first + Math.min(own, long)
    out.push({ p, gain: linear(s.gain), at: loop ? x % p.seconds : x, laps: loop ? Math.floor(x / p.seconds) : 0, loop, first })
  }
  return out
}

/** Los sonidos de los que se habla: uno por su nombre o, sin él, todos los que no sean pasos ni golpes de la escena. null: no hay ninguno que se llame así. */
export function chosen(scene: SceneSettings, id?: string): readonly Noise[] | null {
  const all = (scene.sounds as readonly Noise[]).filter((s) => !s.live)
  if (id === undefined) return all
  const one = all.find((s) => s.id === id)
  return one ? [one] : null
}
const between = (l: Float32Array, x: number): number => { const k = Math.max(0, Math.min(l.length - 1, Math.floor(x))), u = Math.min(1, Math.max(0, x - k)); return l[k] + ((l[k + 1] ?? l[k]) - l[k]) * u }

/** Cuánto suena, de 0 a 1. De varios, según el volumen de cada uno. */
export function levelAt(scene: SceneSettings, sounds: readonly Noise[], reach: readonly [number, number], t: number): number {
  const top = Math.max(1e-9, ...sounds.map((s) => linear(s.gain)))
  let sum = 0
  for (const s of sounds) for (const { p, at, gain } of turnsOf(scene, s, reach, t)) sum += (between(p.level, at * TICKS) * (gain / top)) ** 2
  return Math.min(1, Math.sqrt(sum))
}
/** Los golpes que han sonado hasta ese segundo, y cuánto hace del último (Infinity, ninguno). */
export function hitsBy(scene: SceneSettings, sounds: readonly Noise[], reach: readonly [number, number], t: number): { count: number; ago: number } {
  let count = 0, ago = Infinity
  for (const s of sounds) for (const { p, at, laps, loop, first } of turnsOf(scene, s, reach, t, true)) {
    const upTo = (x: number): number => { let a = 0, b = p.hits.length; while (a < b) { const c = (a + b) >> 1; if (p.hits[c] <= x + 1e-6) a = c + 1; else b = c } return a }, n = upTo(at), skipped = upTo(first - 1e-3)
    count += n + laps * p.hits.length - skipped
    if (n > (laps ? 0 : skipped)) ago = Math.min(ago, at - p.hits[n - 1])
    else if (loop && laps && p.hits.length) ago = Math.min(ago, at + p.seconds - p.hits[p.hits.length - 1])
  }
  return { count, ago }
}
/** El segundo en que deja de sonar lo que acaba por su cuenta. */
export const silentFrom = (scene: SceneSettings): number =>
  Math.max(0, ...(scene.sounds as readonly Noise[]).map((s) => (s.live || s.loop || (LASTING.has(s.make?.kind ?? "") && s.long === undefined) ? 0 : Math.max(0, ...s.times) + (s.long ?? (s.file ? s.file.seconds - s.from : s.score ? readScore(s.score).seconds + 1 : s.make ? lengthOf(s.make) : 1)) / (s.speed ?? 1))))
