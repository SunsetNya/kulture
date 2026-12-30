// Un sonido que no se oye en directo: sale de un altavoz pequeño al otro lado del salón, de un teléfono, de detrás de una pared. Se le pasa
// por encima lo que ese camino le hace, y se deja igual de fuerte que antes: para bajarlo está `gain`.

import type { Sound } from "../core/sound.ts"
import { type Stereo, clamp, eq, eqBoth, hall } from "./dsp.ts"
import { linear, loudness } from "./mix.ts"
import { RATE } from "./aac.ts"
import type { Score } from "./score.ts"
import { resampled } from "./wav.ts"

/** Lo que un sonido puede llevar además de lo de src/core/sound.ts: una partitura en vez de un archivo, por dónde se oye, a qué velocidad y a qué lado. */
export type Noise = Sound & { readonly score?: Score; readonly through?: string; readonly speed?: number; readonly pan?: number }

export const THROUGH: { readonly [name: string]: string } = {
  tv: "el altavoz de una tele, al fondo del salón", phone: "un teléfono", radio: "una radio vieja", wall: "detrás de una pared", water: "debajo del agua",
}
/** Un altavoz: uno solo, sin graves ni aire, con su caja que resuena y su membrana que se aplasta cuando va fuerte. */
function speaker(s: readonly Float32Array[], low: number, high: number, peaks: readonly (readonly [number, number, number])[], push: number): Float32Array {
  const x = s.length > 1 ? s[0].map((v, i) => 0.5 * (v + s[1][i])) : s[0].slice(), k = push * linear(-20 - Math.max(-60, loudness([x]).lufs))
  eq(eq(x, "high", low, 0.8), "high", low, 0.7)
  for (let i = 0; i < x.length; i++) x[i] = Math.tanh(k * x[i] + 0.06)
  eq(x, "high", 0.7 * low)
  for (const [hz, q, db] of peaks) eq(x, "peak", hz, q, db)
  return eq(eq(x, "low", high, 0.8), "low", high * 1.1, 0.6)
}
function filtered(s: readonly Float32Array[], kind: string): Stereo {
  if (kind === "tv" || kind === "radio" || kind === "phone") {
    const x = kind === "tv" ? speaker(s, 190, 5200, [[420, 1.4, 4], [1150, 1, 2], [2700, 1.3, 5]], 1.6) : kind === "radio" ? speaker(s, 240, 3600, [[620, 1.6, 6], [1700, 1.4, 4]], 2.6) : speaker(s, 380, 3200, [[1100, 1.2, 4], [2100, 1.6, 5]], 3.2)
    if (kind === "phone") return [x, x.slice()]
    // El salón de por medio: el aparato está en un sitio, y sus ecos en todos
    const h = eqBoth(hall([x, x], { time: 0.45, size: 0.38, before: 0.003, damp: 0.75 }), "high", 200), far = 0.55
    return h.map((y) => { for (let i = 0; i < y.length; i++) y[i] = 0.8 * x[i] + far * y[i]; return y }) as Stereo
  }
  const both: Stereo = [s[0].slice(), (s[1] ?? s[0]).slice()]
  if (kind === "wall") return eqBoth(eqBoth(eqBoth(both, "low", 330, 0.7), "low", 420, 0.6), "peak", 95, 1.2, 4)
  // Bajo el agua: sin agudos, y con el poco que queda casi en el mismo sitio
  const [a, b] = eqBoth(eqBoth(both, "low", 520, 0.9), "low", 900, 0.6)
  for (let i = 0; i < a.length; i++) { const m = 0.5 * (a[i] + b[i]), d = 0.18 * (a[i] - b[i]); a[i] = m + d; b[i] = m - d }
  return [a, b]
}

/** Deja solo una franja, con pendientes de 24 dB por octava. Lo que se repite entra con el filtro ya en marcha, para que no se note la costura. */
function sliced(x: Float32Array, [low, high]: readonly [number | null, number | null], loops: boolean): Float32Array {
  const lead = loops ? Math.min(x.length, Math.round(0.4 * RATE)) : 0, y = new Float32Array(lead + x.length)
  y.set(x.subarray(x.length - lead)), y.set(x, lead)
  // Dos filtros seguidos con estos anchos son uno de Butterworth de cuarto orden
  for (const q of [0.5412, 1.3066]) { if (low) eq(y, "high", low, q); if (high) eq(y, "low", high, q) }
  return y.slice(lead)
}

/** Lo que tarda de más el sonido en llegar al oído de lejos cuando viene del todo de un lado. */
const EARS = 0.0003
/** A un lado: al otro oído llega un pelo después, más flojo y con menos agudos, que es como se sabe de dónde viene algo. */
function aside(s: readonly Float32Array[], pan: number): Stereo {
  const n = s[0].length, wait = Math.round(Math.abs(pan) * EARS * RATE), far = pan > 0 ? 0 : 1, out: Stereo = [new Float32Array(n + wait), new Float32Array(n + wait)]
  out.forEach((o, c) => { const x = s[c] ?? s[0], k = linear((c === far ? -4.5 : 1.5) * Math.abs(pan)), d = c === far ? wait : 0; for (let i = 0; i < n; i++) o[i + d] = k * x[i] })
  // Lo agudo no rodea la cabeza; y así, sumados los dos (un móvil), no se comen una franja
  eq(out[far], "highshelf", 1800, 0.6, -11 * Math.abs(pan))
  return out
}

const kept = new WeakMap<object, Map<string, readonly Float32Array[]>>()
/** El sonido, pasado por donde diga y a la velocidad que diga. El mismo se hace una vez. */
export function heardThrough(s: readonly Float32Array[], { through, speed = 1, band, pan }: Pick<Noise, "through" | "speed" | "band" | "pan">, loops = false): readonly Float32Array[] {
  if (!through && speed === 1 && !band && !pan) return s
  const known = kept.get(s[0]) ?? new Map<string, readonly Float32Array[]>(), key = `${through}|${speed}|${band ?? ""}|${loops}|${pan ?? 0}`, hit = known.get(key)
  if (hit) return hit
  let out: readonly Float32Array[] = speed === 1 ? s : s.map((x) => resampled(x, speed))
  if (through) {
    const was = loudness(out).lufs, y = filtered(out, through), now = loudness(y).lufs, k = Number.isFinite(was) && Number.isFinite(now) ? linear(clamp(was - now, -30, 30)) : 1
    for (const c of y) for (let i = 0; i < c.length; i++) c[i] *= k
    out = y
  }
  if (band) out = out.map((x) => sliced(x, band, loops))
  if (pan) out = aside(out, pan)
  known.set(key, out)
  kept.set(s[0], known)
  return out
}
