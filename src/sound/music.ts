// Toca una partitura: cada nota la hace su instrumento (voices.ts), cada parte se sienta en su sitio, y todas comparten sala. Sale lo mismo
// siempre: las pequeñas faltas de quien toca (un pelo antes, un pelo más fuerte) son azar que se repite.

import { RATE } from "./aac.ts"
import { type Stereo, clamp, dice, eqBoth, hall, secs } from "./dsp.ts"
import { linear, loudness } from "./mix.ts"
import { type Mark, type Score, beatsIn, herz, readScore } from "./score.ts"
import { type Note, VOICES, type Voice, force } from "./voices.ts"

export type Played = {
  readonly channels: Stereo
  /** Hasta el final de la última nota; lo que queda después es la cola. */
  readonly seconds: number
  /** Los compases enteros que ocupa, en segundos: cada cuánto se puede repetir. */
  readonly lap: number
  /** Cómo de fuerte suena cada parte por su cuenta, en LUFS. */
  readonly parts: readonly { readonly name: string; readonly lufs: number }[]
}
const kept = new Map<string, Played>()
/** Las tomas ya hechas de lo que se golpea o se pulsa: el mismo plato vale para todas las piezas. Lo más viejo se olvida. */
const takes = new Map<string, Stereo>()
const MOST = 16_000_000
let stored = 0
function take(name: string, make: () => Stereo): Stereo {
  const known = takes.get(name)
  if (known) return known
  const made = make()
  takes.set(name, made)
  stored += 2 * made[0].length
  for (const [k, x] of takes) { if (stored <= MOST || k === name) break; takes.delete(k); stored -= 2 * x[0].length }
  return made
}
/** Con todos a la vez y a pleno pulmón, la pieza queda donde el resto de los sonidos. */
const TRIM = -4
/** Lo que se tarda en apagar una cuerda que se vuelve a tocar. */
const CUT = 0.018

/** Un golpe o una nota ya con su segundo. */
type Stroke = { t: number; note: Note; key: number; seed: number; gain: number }

function strokesOf(marks: readonly Mark[], voice: Voice, clock: (b: number) => number, seed: number, human: number, vowel?: string): Stroke[] {
  const out: Stroke[] = [], chance = dice(seed * 101 + 7)
  marks.forEach((m, i) => {
    const t = clock(m.at), long = clock(m.at + m.beats) - t, keys = m.keys.length ? [...m.keys].sort((a, b) => a - b) : [-1], strikes = !!voice.rings || voice.damp !== undefined
    // Una sección que toca un acorde se reparte las notas: no crece por ser más
    const share = -(strikes ? 4 : 7) * Math.log10(keys.length)
    keys.forEach((key, k) => {
      const hz = key < 0 ? voice.hz! : herz(key), late = (voice.strum ?? 0) * k * (long < 0.2 ? 0.4 : 1)
      // La falta de cada uno: hasta unos 10 ms y un decibelio y pico con `human: 1`. Nunca antes de empezar
      const lag = human * 0.011 * (chance() + chance() - 1), more = share + human * 2.6 * (chance() - 0.5), base = { hz, ...(m.short ? { short: true } : {}), ...(m.slide ? { slide: true } : {}), ...(m.rim ? { rim: true } : {}), ...(vowel ? { vowel } : {}) }
      if (m.shake && strikes) {
        const gap = voice.every ?? 0.09, n = Math.max(2, Math.round(long / gap))
        for (let j = 0; j < n; j++) { const u = j / n, v = m.v0 + (m.v1 - m.v0) * u; out.push({ t: Math.max(0, t + u * long + human * 0.006 * (chance() - 0.5)), key, seed: j, gain: more + 1.6 * (chance() - 0.5) - (j % 2 ? 0.8 : 0), note: { ...base, long: long / n, v0: 0.86 * v, v1: 0.86 * v } }) }
      } else out.push({ t: Math.max(0, t + late + lag), key, seed: i + k, gain: more, note: { ...base, long: Math.max(0.03, long - late), v0: m.v0, v1: m.v1, ...(m.shake ? { shake: true } : {}) } })
    })
  })
  return out.sort((a, b) => a.t - b.t)
}
/** Suma una nota en la mezcla; `end`: a los cuántas muestras se apaga, y `out`, en cuántas. */
function lay([L, R]: Stereo, [a, b]: Stereo, at: number, kl: number, kr: number, end: number, out: number): void {
  const n = Math.min(a.length, L.length - at, end + out), m = Math.min(n, end)
  for (let i = 0; i < m; i++) { L[at + i] += kl * a[i]; R[at + i] += kr * b[i] }
  for (let i = Math.max(0, m); i < n; i++) { const e = 1 - (i - end) / out; L[at + i] += kl * e * a[i]; R[at + i] += kr * e * b[i] }
}
/** Las cuerdas de una orquesta no se sientan juntas: violines a la izquierda, chelos a la derecha. */
const seat = (play: string, voice: Voice, key: number): number => (play === "strings" ? (key > 66 ? -0.34 : key > 56 ? -0.08 : key > 42 ? 0.24 : 0.1) : voice.pan)

/** La partitura, tocada. La misma se toca una sola vez. */
export function playScore(score: Score): Played {
  const id = JSON.stringify(score), known = kept.get(id)
  if (known) return known
  const { parts, seconds, clock, bars } = readScore(score), lap = clock(bars * beatsIn(score.meter)), time = 0.5 + 3.1 * score.room, dry: Stereo = [new Float32Array(secs(seconds + 9 + time)), new Float32Array(secs(seconds + 9 + time))], wet: Stereo = [new Float32Array(dry[0].length), new Float32Array(dry[0].length)]
  const levels = parts.map(({ part, marks }, p) => {
    const voice = VOICES[part.play], bus: Stereo = [new Float32Array(dry[0].length), new Float32Array(dry[0].length)], strokes = strokesOf(marks, voice, clock, p, score.human, part.sing), again = new Map<number, number>(), k0 = linear((part.gain ?? 0) + voice.level + TRIM)
    let last = 0
    // De atrás adelante: así se sabe cuándo se vuelve a tocar cada cuerda
    for (let i = strokes.length - 1; i >= 0; i--) {
      const { t, note, key, seed, gain } = strokes[i], at = Math.round(t * RATE), tidy = (v: number): number => (voice.few ? Math.max(0.2, Math.round(v * 5) / 5) : Math.max(0.1, Math.round(v * 20) / 20))
      // Tres tomas de cada nota, para que dos seguidas no sean calcadas. Lo que dura solo cuenta en las que se mantienen
      const asked: Note = { ...note, v0: tidy(note.v0), v1: tidy(note.v1), long: voice.rings ? (note.long > 0.55 ? 1 : 0.3) : part.ring && voice.damp !== undefined ? 6 : Math.max(0.03, Math.round(note.long * 100) / 100) }
      const other = voice.rings ? 0 : 31 * p, turn = seed % (voice.few ? 2 : 3), sound = take(JSON.stringify([part.play, asked, turn, other]), () => voice.play(asked, dice(Math.round(asked.hz * 7) + 977 * turn + other)))
      last = Math.max(last, at + sound[0].length)
      const k = k0 * linear(gain) * (force(note.v0) / force(asked.v0)), side = clamp(part.pan ?? seat(part.play, voice, key), -1, 1), next = again.get(key), stop = voice.rings && key >= 0 && next !== undefined ? Math.max(1, next - at) : voice.damp !== undefined && !part.ring ? secs(note.long) : Infinity
      // Lo que ya es ancho se inclina sin perder un lado: a la izquierda baja la derecha, y al revés
      const kl = k * Math.min(1, 1 - 0.75 * side) * (1 + 0.25 * Math.max(0, -side)), kr = k * Math.min(1, 1 + 0.75 * side) * (1 + 0.25 * Math.max(0, side))
      lay(bus, sound, at, kl, kr, stop, secs(voice.damp !== undefined && !voice.rings ? voice.damp : CUT))
      if (key >= 0) again.set(key, at)
    }
    // Hasta donde llega lo suyo, y un poco: lo demás es silencio
    const own = bus.map((x) => x.subarray(0, Math.min(x.length, last + RATE / 4))) as Stereo
    eqBoth(own, "high", voice.cut)
    for (const [shape, hz, q, db] of voice.tone ?? []) eqBoth(own, shape, hz, q, db)
    const send = 1.5 * voice.send * (part.wet ?? 1)
    for (let c = 0; c < 2; c++) for (let i = 0; i < own[c].length; i++) { dry[c][i] += own[c][i]; wet[c][i] += send * own[c][i] }
    return { name: part.name ?? part.play, lufs: loudness(own).lufs }
  })
  if (score.room > 0) {
    const h = hall(wet, { time, size: 0.4 + 0.75 * score.room, before: 0.006 + 0.03 * score.room, damp: 0.6 })
    // La sala no lleva barro ni silbidos: lo grave y lo muy agudo se quedan en los instrumentos
    eqBoth(eqBoth(h, "high", 170), "low", 9000)
    for (let c = 0; c < 2; c++) for (let i = 0; i < dry[c].length; i++) dry[c][i] += h[c][i]
  }
  // Lo que no se oye fuera, y un poco de aire arriba, que las cuentas salen más mates que una grabación
  eqBoth(eqBoth(dry, "high", 22), "highshelf", 4500, 0.7, 2.5)
  let end = dry[0].length
  while (end > secs(seconds) && Math.abs(dry[0][end - 1]) < 2e-4 && Math.abs(dry[1][end - 1]) < 2e-4) end--
  const out: Played = { channels: [dry[0].slice(0, end), dry[1].slice(0, end)], seconds, lap, parts: levels }
  if (kept.size > 11) kept.delete(kept.keys().next().value!)
  kept.set(id, out)
  return out
}
const laps = new WeakMap<Played, Stereo>()
/** Para repetirla sin fin: los compases justos, con la cola del final sonando ya sobre el principio. */
export function looped(p: Played): Stereo {
  const known = laps.get(p)
  if (known) return known
  const n = secs(p.lap), out = p.channels.map((x) => { const y = new Float32Array(n); for (let i = 0; i < x.length; i++) y[i % n] += x[i]; return y }) as Stereo
  laps.set(p, out)
  return out
}
