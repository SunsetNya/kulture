// Los instrumentos de sound.music. Cada uno recibe una nota y devuelve cómo suena, en seco y en estéreo; la sala, el sitio de cada uno y la
// mezcla los pone music.ts. Ninguno es una grabación: son cuerdas, tubos, parches y voces calculados.

import { RATE } from "./aac.ts"
import { type Shape, type Stereo, Sweep, TAU, bent, clamp, crew, drifting, drop, edges, eq, eqBoth, formants, grains, held, mix, opening, place, plucked, puff, ring, secs, silent, smooth } from "./dsp.ts"

export type Note = {
  readonly hz: number
  /** Lo que se mantiene, en segundos. */
  readonly long: number
  /** Lo fuerte, de 0 a 1, al empezar y al acabar. */
  readonly v0: number
  readonly v1: number
  /** Picada: corta y seca. */
  readonly short?: boolean
  /** Llega resbalando desde un tono más abajo. */
  readonly slide?: boolean
  /** Temblando: arco rápido. A lo que se golpea o se pulsa le llega ya en golpes sueltos. */
  readonly shake?: boolean
  /** En el aro, o tapado: el otro golpe de una percusión. */
  readonly rim?: boolean
  /** Con qué vocal canta el coro. */
  readonly vowel?: string
}
export type Voice = {
  readonly family: "cuerda pulsada" | "teclas y láminas" | "arco" | "voz" | "viento" | "bajo" | "percusión" | "sintetizado" | "efectos de tráiler"
  readonly does: string
  readonly play: (n: Note, rnd: () => number) => Stereo
  /** Lo que llega a dar uno de verdad, de nota a nota (número MIDI). */
  readonly range?: readonly [number, number]
  /** El tono de una percusión con `x`: hercios. */
  readonly hz?: number
  /** Decibelios que lo ponen a la altura de los demás. */
  readonly level: number
  /** Dónde se sienta (−1, izquierda), y cuánto de él va a la sala. */
  readonly pan: number
  readonly send: number
  /** Por debajo de estos hercios no aporta nada: se quita. */
  readonly cut: number
  /** Lo que su caja sube o baja, por si la cuenta sale mate: [clase, hercios, ancho, decibelios]. */
  readonly tone?: readonly (readonly [Shape, number, number, number])[]
  /** No le importa lo que dure la nota: suena hasta que se apaga solo, o hasta que la misma cuerda se vuelve a tocar. */
  readonly rings?: true
  /** Al soltarla se apaga en estos segundos. */
  readonly damp?: number
  /** En un temblor, lo que hay de un golpe al siguiente. */
  readonly every?: number
  /** Su timbre cambia poco con la fuerza y cuesta hacerlo: con pocas tomas distintas basta. */
  readonly few?: true
  /** En un acorde, lo que tarda en pasar de una cuerda a otra. */
  readonly strum?: number
}
/** De la fuerza con que se toca a lo que suena: pp queda unos 23 dB por debajo de fff. */
export const force = (v: number): number => v ** 1.7
const DRUMS = "percusión", FX = "efectos de tráiler"
const both = (x: Float32Array): Stereo => [x, x.slice()]
/** Lo que suena una cuerda, por los dos lados: dos tomas de la misma, casi iguales. */
const pair = (make: (side: number) => Float32Array): Stereo => [make(0), make(1)]

// ------------------------------------------------------------------ cuerda pulsada

function guzheng({ hz, long, v0: v, slide }: Note, rnd: () => number): Stereo {
  const t60 = clamp(5.2 * (220 / hz) ** 0.55, 1.1, 8), seconds = Math.min(5.5, t60 * 0.95), width = mix(0.0004, 0.00012, v), where = 0.11 + 0.05 * rnd(), out = silent(seconds)
  const one = (cents: number, slow: number): Float32Array => plucked({ hz: hz * 2 ** (cents / 1200), seconds, t60: t60 * slow, high: clamp(t60 * 0.26 * slow, 0.3, 1.7), where, width, grit: 0.05 }, rnd)
  // La cuerda vibra en dos planos que no van a la par: de ahí el latido y la cola larga
  const a = one(0, 0.8), b = one(1.4 + rnd(), 1.35)
  for (let i = 0; i < a.length; i++) { out[0][i] = 0.72 * a[i] + 0.4 * b[i]; out[1][i] = 0.72 * a[i] + 0.4 * (b[i - 31] ?? 0) }
  // La mano izquierda: empuja la cuerda para subir a la nota, o la hace temblar si se queda un rato
  const deep = slide || long > 0.55 ? 0.13 : 0, from = slide ? -2 : 0
  const s = deep || from ? (out.map((x) => bent(x, (t) => 2 ** ((from * (1 - smooth((t - 0.07) / 0.13)) + deep * smooth((t - 0.22) / 0.3) * Math.exp(-t / 1.6) * Math.sin(TAU * 5.3 * t)) / 12))) as Stereo) : out
  for (const x of s) { puff(x, 0, 3800, 0.0016, 0.5 * v, rnd, 1.2); puff(x, 0, 420, 0.012, 0.14, rnd, 1.5) }
  return scaled(edges(s, 0.0004, 0.25), force(v))
}
function shamisen({ hz, v0: v, slide }: Note, rnd: () => number): Stereo {
  const t60 = clamp(1.25 * (220 / hz) ** 0.35, 0.5, 2), seconds = t60 * 1.05, low = Math.min(1, (220 / hz) ** 0.6)
  const s = pair((side) => {
    let x: Float32Array = plucked({ hz: hz * (1 + 0.0006 * side), seconds, t60, high: 0.24, where: 0.09, width: mix(0.0002, 0.00006, v), grit: 0.1 }, rnd)
    if (slide) x = bent(x, (t) => 2 ** ((-2 * (1 - smooth((t - 0.04) / 0.09))) / 12))
    // El sawari: la cuerda roza el mástil y zumba mientras le queda fuerza
    const buzz = x.map((w) => Math.abs(Math.tanh(5 * w)))
    eq(buzz, "high", 1900, 0.8)
    for (let i = 0; i < x.length; i++) x[i] += 0.16 * buzz[i]
    // La púa da en la cuerda y en la piel a la vez
    drop(x, 0, 285, 0.1, 0.5 * v * low, 0.25, 0.015)
    drop(x, 0, 610, 0.06, 0.28 * v * low, 0.1, 0.01)
    puff(x, 0, 2300, 0.0035, 1.1 * v, rnd, 0.9)
    return x
  })
  return scaled(edges(s, 0.0003, 0.1), force(v))
}
function harp({ hz, v0: v }: Note, rnd: () => number): Stereo {
  const t60 = clamp(4 * (262 / hz) ** 0.6, 0.7, 7), s = pair((side) => { const x = plucked({ hz: hz * (1 + 0.0004 * side), seconds: Math.min(5, t60), t60, high: clamp(0.4 * (262 / hz) ** 0.3, 0.16, 0.7), where: 0.36, width: mix(0.0014, 0.0005, v), grit: 0.012 }, rnd); puff(x, 0, 240, 0.014, 0.12, rnd, 2); return x })
  return scaled(edges(s, 0.0012, 0.3), force(v))
}
function pizzicato({ hz, v0: v }: Note, rnd: () => number): Stereo {
  const t60 = clamp(0.75 * (262 / hz) ** 0.55, 0.22, 1.6), out = silent(t60 + 0.05), players = 4
  for (let p = 0; p < players; p++) {
    const x = plucked({ hz: hz * 2 ** ((9 * (rnd() - 0.5)) / 1200), seconds: t60, t60, high: clamp(t60 * 0.2, 0.06, 0.2), where: 0.2 + 0.08 * rnd(), width: mix(0.0009, 0.00035, v), grit: 0.02 }, rnd)
    puff(x, 0, 330, 0.01, 0.16, rnd, 1.2)
    place(out, [x], p ? secs(0.011 * rnd()) : 0, p ? 0.25 : 0.72, [0, -0.7, 0.7, 0.1][p])
  }
  return scaled(edges(wooden(out, hz), 0.0008, 0.05), force(v))
}
function upright({ hz, v0: v }: Note, rnd: () => number): Stereo {
  const x = plucked({ hz, seconds: 2.6, t60: clamp(3 * (82 / hz) ** 0.5, 1, 4), high: 0.2, where: 0.2, width: mix(0.0013, 0.0006, v), grit: 0.02 }, rnd)
  puff(x, 0, 700, 0.006, 0.16 * v, rnd, 1)
  drop(x, 0, 95, 0.12, 0.22, 0.1)
  for (const [hz, db] of [[100, 3], [220, 2], [900, 3]] as const) eq(x, "peak", hz, 1.2, db)
  return scaled(both(edges([x], 0.001, 0.1)[0]), force(v))
}

// ------------------------------------------------------------------ teclas, láminas y campanas

function piano({ hz, long, v0: v }: Note, rnd: () => number): Stereo {
  const key = 69 + 12 * Math.log2(hz / 440), T = clamp(15 * 2 ** (-(key - 36) / 17), 0.5, 20), seconds = Math.min(T, long + 0.5, 9), B = Math.max(7e-5, 3.6e-4 * 2 ** ((key - 60) / 9)), out = silent(seconds)
  const bright = mix(700, 3900, v ** 1.2) * (hz / 262) ** 0.18, many = key < 33 ? 1 : 2, soft = clamp(0.0022 * (262 / hz) ** 0.4, 0.0006, 0.004)
  for (let k = 1; k < 90; k++) {
    const f = k * hz * Math.sqrt(1 + B * k * k)
    if (f > 11000) break
    // El martillo da a un octavo de la cuerda y es de fieltro: cuanto más fuerte, más duro. La tabla no mueve los graves
    const amp = ((0.06 + Math.abs(Math.sin((Math.PI * k) / 8.3))) * k ** -0.35 * (f * f)) / (f * f + 95 * 95) / (1 + (f / bright) ** 2.1), t = T / (1 + (f / 2300) ** 1.15)
    if (amp < 4e-5) continue
    for (let c = 0; c < 2; c++) for (let s = 0; s < many; s++) {
      const off = 1 + ((s ? 0.55 : -0.3) + 0.35 * (rnd() - 0.5)) * 0.00058 * (1 + 30 / k ** 2 / 100), a = amp * (0.86 + 0.28 * rnd())
      ring(out[c], 0, f * off, t * (s ? 1.35 : 0.42), a * (s ? 0.34 : 0.8), 0, soft)
    }
  }
  for (const x of out) { puff(x, 0, 210, 0.016, 0.16 * v, rnd, 1.1); puff(x, 0, 1500, 0.004, 0.1 * v * v, rnd, 0.8) }
  return scaled(edges(out, 0.0002, 0.15), 0.62 * force(v))
}
/** Una barra, una campana, un trozo de metal: sus tonos [razón, t60, cuánto], y con qué se le da. */
function struck(hz: number, v: number, seconds: number, modes: readonly (readonly [number, number, number])[], mallet: readonly [number, number, number], rnd: () => number, beat = 0.0006): Stereo {
  const out = silent(seconds)
  for (const [r, t, a] of modes) {
    const gone = 1 / (1 + ((hz * r) / mix(2600, 9000, v)) ** 2)
    out.forEach((x, c) => { ring(x, 0, hz * r * (1 - beat * rnd()), t, 0.62 * a * gone, 0, 0.0004); ring(x, 0, hz * r * (1 + beat * (1 + rnd())), t * 0.9, 0.38 * a * gone, c * 0.7, 0.0004) })
  }
  for (const x of out) puff(x, 0, mallet[0], mallet[1], mallet[2] * v, rnd, 1)
  return scaled(edges(out, 0.0002, Math.min(0.4, seconds / 4)), force(v))
}
const bell = ({ hz, v0 }: Note, rnd: () => number): Stereo => struck(hz, v0, 6.5, [[0.5, 6, 0.25], [1.21, 5, 0.3], [2, 6.5, 1], [2.99, 5, 0.75], [4.17, 3.6, 0.55], [5.56, 2.4, 0.3], [7.1, 1.6, 0.2], [8.8, 1, 0.12]].map(([r, t, a]) => [r, t, a]), [2400, 0.003, 0.4], rnd)
const temple = ({ hz, v0 }: Note, rnd: () => number): Stereo => struck(hz, v0, 9, [[0.5, 9, 0.7], [1, 8, 1], [1.19, 6.5, 0.6], [1.56, 5, 0.45], [2, 5, 0.6], [2.51, 3.5, 0.3], [2.66, 3, 0.28], [3.01, 2.6, 0.3], [4.1, 1.6, 0.2], [5.4, 0.9, 0.12]].map(([r, t, a]) => [r, t, a]), [500, 0.012, 0.8], rnd, 0.0022)
const glock = ({ hz, v0 }: Note, rnd: () => number): Stereo => struck(hz, v0, 3, [[1, 3, 1], [2.756, 1.5, 0.35], [5.404, 0.7, 0.22], [8.93, 0.3, 0.1]], [6500, 0.0012, 0.35], rnd)
const xylophone = ({ hz, v0 }: Note, rnd: () => number): Stereo => struck(hz, v0, 0.7, [[1, 0.45, 1], [3, 0.2, 0.4], [6.1, 0.1, 0.22], [9.9, 0.05, 0.1]], [2600, 0.002, 0.7], rnd)
const marimba = ({ hz, v0 }: Note, rnd: () => number): Stereo => struck(hz, 0.7 * v0, 1.8, [[1, clamp(1.7 * (262 / hz) ** 0.7, 0.4, 2.2), 1], [3.93, 0.28, 0.24], [9.4, 0.09, 0.09]], [700, 0.004, 0.3], rnd)
const triangle = ({ v0 }: Note, rnd: () => number): Stereo => struck(1250, v0, 3, [[1, 1.6, 0.18], [2.41, 2.4, 0.5], [3.67, 2.8, 0.8], [5.1, 2.4, 0.9], [6.63, 2, 0.8], [8.2, 1.4, 0.6], [9.9, 1, 0.4]], [9000, 0.001, 0.5], rnd)

// ------------------------------------------------------------------ arco y voz

/** La caja: lo que resuena un violín, una viola, un chelo o un contrabajo según lo grave que se le pida. */
function wooden(s: Stereo, hz: number): Stereo {
  const k = clamp(Math.log2(hz / 65) / 3, 0, 1), size = 2.6 ** (1 - k), at = (f: number): number => f / size
  eqBoth(s, "peak", at(275), 3.5, 3.5)
  eqBoth(s, "peak", at(470), 3.5, 3.5)
  eqBoth(s, "peak", at(1150), 1.4, -2.5)
  return eqBoth(s, "peak", at(2700) + 500 * (1 - k), 1.3, 4)
}
function strings({ hz, long, v0, v1, short, slide, shake }: Note, rnd: () => number): Stereo {
  const v = Math.max(v0, v1), spic = !!short || long < 0.24, attack = spic ? mix(0.03, 0.013, v) : mix(0.32, 0.085, v) * clamp(long / 0.7, 0.35, 1), out = spic ? 0.22 : mix(0.42, 0.26, v), on = spic ? Math.min(long * 0.6, 0.1) : long
  const env = held(attack, on, out, force(v0), force(v1)), seconds = on + out * 1.35 + 0.05
  const s = crew({ hz, players: 7, detune: 9, wide: 0.75, seconds, env, late: spic ? 0.012 : 0.045, vibrato: [5.6, spic ? 0 : 17, 0.16], ...(slide ? { scoop: [2, 0.22] as const } : {}), ...(shake ? { tremolo: 12.5 } : {}) }, rnd)
  // El roce del arco: ruido que va con la fuerza, y más al morder la cuerda
  for (const x of s) { const f = new Sweep().set(2300, 0.6); for (let i = 0; i < x.length; i++) { const t = i / RATE; f.tick(2 * rnd() - 1); x[i] += f.band * env(t) * (0.045 + (spic ? 0.3 : 0.1) * Math.exp(-t / 0.02)) } }
  const top = (t: number): number => hz * 1.3 + (1100 + 5200 * mix(v0, v1, clamp(t / long, 0, 1)) ** 1.5) * (0.45 + 0.55 * smooth(t / (attack * 1.4)))
  return edges(eqBoth(wooden(opening(s, top, 2, 0.6), hz), "low", 8500), 0.001, 0.02)
}
function erhu({ hz, long, v0, v1, slide }: Note, rnd: () => number): Stereo {
  const env = held(0.07, long, 0.14, force(v0), force(v1)), s = crew({ hz, players: 1, detune: 0, wide: 0, seconds: long + 0.24, env, late: 0, vibrato: [5.9, 34, 0.14], scoop: slide ? [2, 0.2] : [0.5, 0.09] }, rnd)
  for (const x of s) { const f = new Sweep().set(2800, 0.7); for (let i = 0; i < x.length; i++) { f.tick(2 * rnd() - 1); x[i] += 0.07 * f.band * env(i / RATE) } }
  // La caja es pequeña y lleva piel de serpiente: nasal, sin graves
  return edges(eqBoth(formants(s, [[520, 160, 1.1], [980, 220, 1.3], [1850, 420, 1.1], [3100, 700, 1.4]], 0.16), "low", 7000), 0.001, 0.02)
}
/** Dónde resuena la boca con cada vocal, [hz, cuánto (dB)], de voz grave a voz aguda. */
const VOWELS: { readonly [name: string]: readonly [readonly (readonly [number, number])[], readonly (readonly [number, number])[]] } = {
  ah: [[[620, 0], [1050, -6], [2350, -9], [2550, -10], [2850, -16]], [[850, 0], [1220, -4], [2850, -17], [3600, -22], [4900, -34]]],
  oh: [[[400, 0], [760, -9], [2400, -18], [2620, -19], [2900, -30]], [[470, 0], [820, -8], [2750, -22], [3500, -26], [4900, -40]]],
  oo: [[[330, 0], [610, -16], [2400, -30], [2650, -30], [2900, -36]], [[360, 0], [720, -14], [2700, -32], [3500, -36], [4900, -50]]],
  mm: [[[250, 0], [1000, -26], [2200, -34], [2600, -38], [3000, -46]], [[280, 0], [1100, -26], [2500, -36], [3400, -42], [4500, -54]]],
}
export const SUNG = Object.keys(VOWELS)
/** Una boca: filtros en paralelo sobre la voz. `k`: 0, de hombre; 1, de mujer. */
export function mouth(s: Stereo, vowel: string, k: number, through = 0): Stereo {
  const [low, high] = VOWELS[vowel] ?? VOWELS.ah, F = low.map(([hz, db], i) => [mix(hz, high[i][0], k), mix(db, high[i][1], k)] as const)
  // La voz ya cae 6 dB por octava: se le devuelve a cada formante para que quede a la altura de la tabla
  return formants(s, F.map(([hz, db], i) => [hz, [85, 100, 130, 150, 220][i] * (1 + 0.3 * k), 10 ** (db / 20) * (hz / F[0][0])]), through)
}
function choir({ hz, long, v0, v1, short, slide, shake, vowel = "ah" }: Note, rnd: () => number): Stereo {
  const v = Math.max(v0, v1), attack = short ? 0.035 : mix(0.3, 0.11, v), on = short ? Math.min(long, 0.16) : long, out = short ? 0.28 : 0.42, env = held(attack, on, out, force(v0), force(v1)), k = clamp(Math.log2(hz / 165) / 1.4, 0, 1)
  const s = crew({ hz, players: 9, detune: 17, wide: 0.9, seconds: on + out * 1.35 + 0.08, env, late: 0.05, vibrato: [5.4, short ? 0 : 30, 0.2], scoop: slide ? [2, 0.25] : [0.35, 0.12], ...(shake ? { tremolo: 6 } : {}) }, rnd)
  for (const x of s) { eq(x, "highshelf", mix(700, 2200, v), 0.6, -7); const f = new Sweep().set(3200, 0.5); for (let i = 0; i < x.length; i++) { f.tick(2 * rnd() - 1); x[i] += 0.05 * f.band * env(i / RATE) } }
  return edges(mouth(s, vowel, k, 0.02), 0.001, 0.02)
}

// ------------------------------------------------------------------ viento

/** Metal: el timbre se abre con la fuerza, que es lo que hace que un trombón a pleno pulmón queme. */
function metal(n: Note, rnd: () => number, { players, bell, open, attack, wide, late }: { players: number; bell: readonly [number, number, number][]; open: number; attack: number; wide: number; late: number }): Stereo {
  const { hz, long, v0, v1, short, slide } = n, v = Math.max(v0, v1), a = mix(attack * 1.8, attack, v), on = short ? Math.min(long, 0.14) : long, env = held(a, on, short ? 0.12 : 0.2, force(v0), force(v1))
  const s = crew({ hz, players, detune: 9, wide, seconds: on + 0.32, env, late, vibrato: [5, short ? 0 : 6, 0.5], scoop: slide ? [2, 0.2] : [0.6, 0.05] }, rnd)
  const top = (t: number): number => { const e = smooth(t / (a * 1.5)) * (t > on ? Math.exp(-(t - on) / 0.05) : 1), w = mix(v0, v1, clamp(t / long, 0, 1)); return hz * 1.1 + open * (0.08 + w ** 1.9) * (0.25 + 0.75 * e) * (1 + 0.3 * Math.exp(-((t - a) ** 2) / 0.002)) }
  opening(s, top, 4, 0.75)
  for (const [f, q, db] of bell) eqBoth(s, "peak", f, q, db)
  return edges(s, 0.001, 0.02)
}
const brass = (n: Note, rnd: () => number): Stereo => metal(n, rnd, { players: 4, bell: [[230, 1, 2.5], [560, 1.2, 4], [1500, 1, 1.5]], open: 5200, attack: 0.05, wide: 0.55, late: 0.02 })
const horns = (n: Note, rnd: () => number): Stereo => metal(n, rnd, { players: 4, bell: [[340, 1, 5], [700, 1.2, 2], [2400, 0.8, -4]], open: 2700, attack: 0.075, wide: 0.6, late: 0.03 })
const trumpet = (n: Note, rnd: () => number): Stereo => metal(n, rnd, { players: 2, bell: [[1200, 1, 4], [2600, 1.2, 2.5]], open: 8200, attack: 0.03, wide: 0.3, late: 0.012 })
function flute({ hz, long, v0, v1, short, slide }: Note, rnd: () => number): Stereo {
  const on = short ? Math.min(long, 0.12) : long, env = held(short ? 0.03 : 0.075, on, 0.16, force(v0), force(v1)), n = secs(on + 0.26), x = new Float32Array(n), F = [new Sweep().set(hz, 16), new Sweep().set(2 * hz, 18), new Sweep().set(clamp(3.1 * hz, 2500, 7000), 0.8)], late = 0.3 + 0.15 * rnd(), a = rnd() * TAU, wander = drifting(1.3, rnd), breath = drifting(3.7, rnd)
  const from = slide ? 2 : 0.45, over = slide ? 0.07 : 0.03
  for (let i = 0, p = 0, dt = 0, amp = 0, vib = 0; i < n; i++) {
    const t = i / RATE
    if (i % 16 === 0) {
      // Un soplo que empieza por debajo de la nota, se asienta y, si dura, tiembla: en la altura y en la fuerza
      const w = short ? 0 : smooth((t - late) / 0.7)
      vib = w * Math.sin(TAU * (4.6 + 0.5 * w) * t + a)
      dt = (TAU * hz * 2 ** ((0.3 * vib + 0.12 * (wander(t) - 0.5) - from * Math.exp(-t / over)) / 12)) / RATE
      amp = env(t) * (1 + 0.16 * vib) * (0.9 + 0.2 * breath(t))
    }
    const v = amp ** 0.55, noise = 2 * rnd() - 1
    x[i] = amp * (Math.sin(p) + (0.1 + 0.3 * v) * Math.sin(2 * p + 0.6) + (0.04 + 0.2 * v) * Math.sin(3 * p + 1.1) + 0.09 * v * v * Math.sin(4 * p) + 0.05 * v * v * Math.sin(5 * p + 0.4))
    for (const f of F) f.tick(noise)
    x[i] += amp * (0.8 + 0.5 * breath(t) + 3.4 * Math.exp(-t / 0.028)) * (0.75 * F[0].band + 0.4 * F[1].band + 0.24 * F[2].band)
    p += dt
    if (p > TAU * 1e4) p -= TAU * 1e4
  }
  return edges(both(x), 0.001, 0.02)
}
/** Lengüeta: dos resonancias fijas que dicen si es fagot o clarinete. */
function reed({ hz, long, v0, v1, short }: Note, rnd: () => number, square: number, top: number, list: readonly (readonly [number, number, number])[]): Stereo {
  const on = short ? Math.min(long * 0.5, 0.11) : long, env = held(short ? 0.012 : 0.03, on, short ? 0.07 : 0.1, force(v0), force(v1)), s = crew({ hz, players: 1, detune: 0, wide: 0, seconds: on + 0.16, env, late: 0, vibrato: [5, short ? 0 : 7, 0.3], scoop: [0.3, 0.025], square }, rnd)
  for (const x of s) puff(x, 0, 900, 0.004, 0.12 * force(v0), rnd)
  opening(s, () => hz + top * (0.35 + 0.65 * Math.max(v0, v1)), 2)
  for (const [f, q, db] of list) eqBoth(s, "peak", f, q, db)
  return edges(s, 0.001, 0.015)
}
const bassoon = (n: Note, rnd: () => number): Stereo => reed(n, rnd, 0, 2600, [[470, 2, 8], [1180, 2.2, 5], [120, 0.8, -4]])
const clarinet = (n: Note, rnd: () => number): Stereo => reed(n, rnd, 0.92, 3000, [[1500, 1.2, 2]])

// ------------------------------------------------------------------ percusión

/** Un parche: sus tonos no casan, el primero baja al aflojarse la piel, y se oye el palo. */
function skin(x: Float32Array, at: number, hz: number, t60: number, amp: number, v: number, rnd: () => number, stick: readonly [number, number, number], bend = 0.12): void {
  for (const [r, a] of [[1, 1], [1.59, 0.5], [2.14, 0.32], [2.3, 0.4], [2.65, 0.2], [2.92, 0.2], [3.6, 0.17], [4.2, 0.1]]) drop(x, at, hz * r * (1 + 0.02 * (rnd() - 0.5)), t60 / (1 + 1.25 * (r - 1)), amp * a * (r === 1 ? 1 : 0.35 + 0.65 * v) * (0.8 + 0.4 * rnd()), bend * v, 0.035, 0.0012)
  puff(x, at, stick[0], stick[1], amp * stick[2] * v, rnd, 0.9)
  puff(x, at, hz * 3.4, 0.014, amp * 0.5, rnd, 0.8)
}
/** Tres personas a la vez en tres tambores casi iguales: nunca caen a la par, y eso es lo que lo hace grande. */
function taiko({ hz, v0: v, rim }: Note, rnd: () => number): Stereo {
  const out = silent(rim ? 0.5 : 1.9)
  for (let p = 0; p < 3; p++) {
    const x = new Float32Array(out[0].length), at = p ? secs(0.004 + 0.013 * rnd()) : 0, f = hz * [1, 1.031, 0.976][p]
    if (rim) { for (const [h, t, a] of [[820, 0.09, 1], [1430, 0.07, 0.8], [2350, 0.05, 0.6], [3900, 0.03, 0.35]]) ring(x, at, h * (0.95 + 0.1 * rnd()), t, 0.6 * a); puff(x, at, 3000, 0.003, 1.2, rnd, 0.8) } else skin(x, at, f, 1.25, 1, v, rnd, [2100, 0.0045, 1.1])
    place(out, [x], 0, p ? 0.55 : 0.8, [0, -0.6, 0.6][p])
  }
  return scaled(edges(out, 0.0002, 0.1), force(v))
}
function odaiko({ hz, v0: v, rim }: Note, rnd: () => number): Stereo {
  if (rim) return taiko({ hz: 110, v0: v, v1: v, long: 0, rim }, rnd)
  const out = pair(() => { const x = new Float32Array(secs(3.2)); skin(x, 0, hz, 2.6, 1, v, rnd, [900, 0.007, 0.9], 0.16); drop(x, 0, hz * 0.98, 1.4, 0.5, 0.5 * v, 0.05); return x })
  return scaled(edges(out, 0.0004, 0.3), force(v))
}
const shime = ({ hz, v0: v, rim }: Note, rnd: () => number): Stereo => scaled(edges(pair(() => { const x = new Float32Array(secs(0.55)); if (rim) puff(x, 0, 2600, 0.004, 1.4, rnd); else skin(x, 0, hz, 0.34, 0.8, v, rnd, [3600, 0.0028, 1.5], 0.05); return x }), 0.0002, 0.05), force(v))
const timpani = ({ hz, v0: v }: Note, rnd: () => number): Stereo => scaled(edges(pair(() => {
  const x = new Float32Array(secs(3))
  for (const [r, t, a] of [[1, 2.8, 1], [1.504, 2.1, 0.62], [1.742, 0.5, 0.2], [2, 1.6, 0.42], [2.494, 1.1, 0.26], [2.98, 0.8, 0.16], [3.46, 0.5, 0.1]]) drop(x, 0, hz * r, t, a * (r > 1 ? 0.45 + 0.55 * v : 1) * (0.85 + 0.3 * rnd()), 0.012 * v, 0.05, 0.003)
  puff(x, 0, 180, 0.02, 0.7, rnd, 0.8)
  puff(x, 0, 900, 0.005, 0.4 * v, rnd, 0.8)
  return x
}), 0.0005, 0.3), force(v))
const drum = ({ hz, v0: v }: Note, rnd: () => number): Stereo => scaled(edges(pair(() => { const x = new Float32Array(secs(2.6)); skin(x, 0, hz, 2, 1, v, rnd, [420, 0.012, 0.5], 0.35); return x }), 0.0006, 0.3), force(v))
const snare = ({ v0: v, rim }: Note, rnd: () => number): Stereo => scaled(edges(pair(() => {
  const x = new Float32Array(secs(0.45)), wires = new Float32Array(x.length)
  if (rim) { for (const [h, t] of [[480, 0.08], [1650, 0.06], [2900, 0.04]]) ring(x, 0, h, t, 0.6); puff(x, 0, 3500, 0.003, 1, rnd); return x }
  drop(x, 0, 186, 0.16, 0.6, 0.12, 0.02)
  drop(x, 0, 334, 0.1, 0.35, 0.08, 0.02)
  puff(wires, 0, 4600, 0.045 + 0.03 * v, 1.5, rnd, 0.45)
  puff(wires, 0, 2200, 0.03, 0.6, rnd, 0.6)
  for (let i = 0; i < x.length; i++) x[i] += wires[i]
  return x
}), 0.0002, 0.05), force(v))
const kick = ({ v0: v }: Note, rnd: () => number): Stereo => { const x = new Float32Array(secs(0.5)); drop(x, 0, 52, 0.36, 1, 1.8, 0.022); puff(x, 0, 2600, 0.003, 0.35 * v, rnd); return scaled(both(edges([x], 0.0004, 0.05)[0]), force(v)) }
const hat = ({ v0: v, rim }: Note, rnd: () => number): Stereo => scaled(edges(pair(() => { const x = new Float32Array(secs(rim ? 0.5 : 0.12)); for (const h of [3150, 4270, 5410, 6230, 7990, 9450]) ring(x, 0, h * (1 + 0.02 * rnd()), rim ? 0.4 : 0.07, 0.12); puff(x, 0, 9000, rim ? 0.09 : 0.016, 1, rnd, 0.6); return eq(x, "high", 3000) }), 0.0002, 0.03), force(v))
const clap = ({ v0: v }: Note, rnd: () => number): Stereo => scaled(edges(pair(() => { const x = new Float32Array(secs(0.35)); for (const [at, k] of [[0, 0.6], [0.011, 0.7], [0.021, 0.8], [0.031, 1]]) puff(x, secs(at + 0.002 * rnd()), 1300, at > 0.03 ? 0.035 : 0.004, k, rnd, 1.1); return x }), 0.0002, 0.05), force(v))
const shaker = ({ v0: v }: Note, rnd: () => number): Stereo => scaled(edges(pair(() => { const x = new Float32Array(secs(0.14)); grains(0, secs(0.09), 900, rnd, (at) => puff(x, at, 5500 + 3000 * rnd(), 0.0012, Math.sin((Math.PI * at) / secs(0.09)) * rnd(), rnd, 1.5)); return x }), 0.001, 0.02), force(v))
const block = ({ hz, v0: v }: Note, rnd: () => number): Stereo => struck(hz, v, 0.3, [[1, 0.12, 1], [1.62, 0.08, 0.5], [2.9, 0.05, 0.3]], [2400, 0.002, 0.6], rnd)
/** Metal plano: cientos de tonos sin relación, más juntos cuanto más agudos. Los agudos brotan un poco después del golpe, y se van antes. */
function sheet(x: Float32Array, seed: () => number, side: () => number, { many, low, high, t60, bloom, tilt, amp, pack = 1.6 }: { many: number; low: number; high: number; t60: (hz: number) => number; bloom: number; tilt: number; amp: number; /** 1, tantos tonos por hercio abajo como arriba; más, apretados abajo. */ pack?: number }): void {
  const k = (amp * 2.2) / Math.sqrt(many)
  for (let i = 0; i < many; i++) { const hz = low + (high - low) * ((i + seed()) / many) ** pack, t = t60(hz) * (0.7 + 0.6 * seed()), a = k * (0.4 + 1.2 * seed()) * ((hz / 3000) ** tilt * hz * hz) / (hz * hz + low * low * 1.4); ring(x, 0, hz, t, a, side() * TAU, 0.001 + bloom * smooth(Math.log2(hz / 700) / 4)) }
}
function cymbal({ v0: v, rim }: Note, rnd: () => number): Stereo {
  const s = pair(() => { const same = seeded(77), x = new Float32Array(secs(rim ? 0.35 : 4.2)); sheet(x, same, rnd, { many: 340, low: 310, high: 15500, t60: (hz) => (rim ? 0.22 : 5 / (1 + (hz / 5200) ** 1.1)), bloom: mix(0.05, 0.016, v), tilt: mix(-0.75, -0.3, v), amp: 1, pack: 1.12 })
    // Por arriba son tantos tonos que ya es un siseo
    if (!rim) for (const [hz, long, k] of [[4200, 0.34, 0.7], [7400, 0.28, 1.15], [11500, 0.2, 1]]) puff(x, 0, hz, long, k * v, rnd, 0.9, 0.012)
    puff(x, 0, 5200, 0.012, 0.7 * v, rnd, 0.5)
    return x
  })
  return scaled(edges(s, 0.0004, rim ? 0.1 : 1), force(v))
}
const gong = ({ hz, v0: v }: Note, rnd: () => number): Stereo => scaled(edges(pair(() => {
  const same = seeded(31), x = new Float32Array(secs(7))
  sheet(x, same, rnd, { many: 150, low: hz, high: 5200, t60: (h) => 9 / (1 + h / 900), bloom: mix(0.35, 0.12, v), tilt: -0.55, amp: 0.55 })
  for (const [r, a] of [[1, 0.6], [1.41, 0.35], [2.08, 0.4], [2.93, 0.25]]) ring(x, 0, hz * r, 8 / r ** 0.6, a, 0, 0.008)
  puff(x, 0, 160, 0.03, 0.8, rnd)
  return x
}), 0.001, 1.5), force(v))
const seeded = (n: number): (() => number) => { let s = n; return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296 } }

// ------------------------------------------------------------------ sintetizado

function pad({ hz, long, v0, v1 }: Note, rnd: () => number): Stereo {
  const env = held(Math.min(1.1, long * 0.5), long, 1.6, force(v0), force(v1)), s = crew({ hz, players: 6, detune: 14, wide: 1, seconds: long + 2.1, env, late: 0.2, vibrato: [0.35, 5, 0] }, rnd), a = rnd() * TAU
  const low = crew({ hz: hz / 2, players: 2, detune: 5, wide: 0.4, seconds: long + 2.1, env, late: 0, vibrato: [0.2, 3, 0] }, rnd)
  for (let c = 0; c < 2; c++) for (let i = 0; i < s[c].length; i++) s[c][i] += 0.4 * low[c][i]
  return edges(opening(s, (t) => hz + (650 + 1300 * Math.max(v0, v1)) * (0.7 + 0.3 * Math.sin(TAU * 0.11 * t + a)), 4, 0.6), 0.002, 0.1)
}
function sub({ hz, long, v0, v1 }: Note): Stereo {
  const env = held(0.02, long, 0.35, force(v0), force(v1)), x = new Float32Array(secs(long + 0.5))
  for (let i = 0; i < x.length; i++) { const p = (TAU * hz * i) / RATE; x[i] = env(i / RATE) * Math.tanh(1.3 * (Math.sin(p) + 0.12 * Math.sin(2 * p) + 0.06 * Math.sin(3 * p))) }
  return both(x)
}
function organ({ hz, long, v0, v1, short }: Note, rnd: () => number): Stereo {
  const on = short ? Math.min(long, 0.11) : long, env = held(0.006, on, 0.05, force(v0), force(v1)), s = silent(on + 0.08), a = rnd() * TAU
  s.forEach((x, c) => { for (let i = 0; i < x.length; i++) { const t = i / RATE, w = TAU * hz * t + 0.09 * Math.sin(TAU * 6.3 * t + a + c * 1.4); x[i] = 0.3 * env(t) * (0.8 * Math.sin(w / 2) + Math.sin(w) + 0.75 * Math.sin(1.4983 * w) + 0.65 * Math.sin(2 * w) + 0.45 * Math.sin(3 * w) + 0.5 * Math.sin(4 * w) + 0.3 * Math.sin(6 * w)) }; puff(x, 0, 2600, 0.0015, 0.1 * force(v0), rnd) })
  return edges(s, 0.001, 0.01)
}
function lead({ hz, long, v0, v1, short, slide }: Note, rnd: () => number): Stereo {
  const on = short ? Math.min(long, 0.12) : long, env = held(0.008, on, 0.09, force(v0), force(v1)), s = crew({ hz, players: 2, detune: 9, wide: 0.5, seconds: on + 0.14, env, late: 0, vibrato: [6, short ? 0 : 16, 0.18], ...(slide ? { scoop: [2, 0.12] as const } : {}), square: 0.6 }, rnd)
  return edges(opening(s, (t) => hz + 1800 + 3200 * Math.exp(-t / 0.12), 2, 1.1), 0.001, 0.01)
}

// ------------------------------------------------------------------ efectos de tráiler

/** Una subida: ruido y tonos que trepan durante lo que dure la nota y se cortan en seco justo al acabar, donde va el golpe. */
function riser({ hz, long, v1: v }: Note, rnd: () => number): Stereo {
  const s = silent(long), saws = crew({ hz, players: 7, detune: 26, wide: 1, seconds: long * 4, env: () => 1, late: 0, vibrato: [0.3, 4, 0] }, rnd)
  s.forEach((x, c) => {
    // Leído cada vez más deprisa: sube dos octavas
    const y = bent(saws[c], (t) => 2 ** (2 * (t / long) ** 1.4), x.length), f = new Sweep(), g = new Sweep()
    for (let i = 0; i < x.length; i++) {
      const u = i / x.length, t = i / RATE
      if (i % HOP === 0) { f.set(280 * 32 ** u, 1.6); g.set(400 + 4200 * u * u, 0.7) }
      f.tick(2 * rnd() - 1)
      g.tick(y[i])
      const beat = 1 - 0.55 * smooth((u - 0.35) / 0.4) * (0.5 + 0.5 * Math.cos(TAU * (3 * t + (5 * t * t) / long)))
      x[i] = u ** 2.3 * beat * (0.85 * f.band + 0.5 * g.low)
    }
  })
  return scaled(edges(s, 0.01, 0.012), force(v))
}
const HOP = 48
const reverse = ({ hz, long, v1: v }: Note, rnd: () => number): Stereo => scaled(edges(pair(() => { const x = new Float32Array(secs(long)); sheet(x, seeded(19), rnd, { many: 200, low: 240, high: 13000, t60: (h) => (long * 2.4) / (1 + (h / 5200) ** 1.1), bloom: 0.004, tilt: 0, amp: 1 }); return x.reverse() }), Math.min(0.2, long / 3), 0.008), hz ? force(v) : 0)
/** Lo contrario: el suelo se abre. Un tono que se hunde y el aire que se va con él. */
function fall({ hz, long, v0: v }: Note, rnd: () => number): Stereo {
  const s = silent(long)
  s.forEach((x, c) => { const f = new Sweep(); for (let i = 0, p = c * 0.3; i < x.length; i++) { const u = i / x.length, h = hz * 2 ** (-2.6 * u ** 0.7); if (i % HOP === 0) f.set(3000 * 2 ** (-5 * u), 0.8); f.tick(2 * rnd() - 1); x[i] = (1 - u) ** 1.2 * (Math.tanh(1.6 * Math.sin(p)) + 0.35 * Math.sin(2 * p) + 0.3 * f.low); p += (TAU * h) / RATE } })
  return scaled(edges(s, 0.012, 0.1), force(v))
}
/** El golpe de tráiler: un grave que se hunde, un tambor enorme, una puerta de hierro lejos y aire. */
function impact({ hz, v0: v }: Note, rnd: () => number): Stereo {
  const s = pair(() => {
    const x = new Float32Array(secs(4.5)), air = new Float32Array(x.length)
    drop(x, 0, hz, 2.6, 1, 1.4, 0.05, 0.001)
    drop(x, 0, hz * 1.5, 1.1, 0.5, 0.8, 0.03)
    skin(x, 0, hz * 1.7, 1.3, 0.65, 1, rnd, [1600, 0.008, 1.3], 0.3)
    puff(air, 0, 700, 0.16, 1.1, rnd, 0.4)
    puff(air, 0, 3400, 0.03, 0.5, rnd, 0.5)
    sheet(air, seeded(53), rnd, { many: 60, low: 170, high: 2600, t60: (h) => 3.4 / (1 + h / 900), bloom: 0.004, tilt: -0.4, amp: 0.3 })
    for (let i = 0; i < x.length; i++) x[i] = Math.tanh(1.5 * (x[i] + 0.8 * air[i])) / 1.1
    return x
  })
  return scaled(edges(s, 0.0003, 1), force(v))
}
/** El «BRAAAM»: metales graves a octavas y quinta, apretados hasta que rugen, que se abren de golpe y se van cerrando. */
function braam({ hz, long, v0: v }: Note, rnd: () => number): Stereo {
  const s = silent(long + 1.7), env = held(0.045, long, 1.2)
  for (const [r, k, d] of [[1, 1, 13], [2, 0.85, 11], [3, 0.35, 9], [4, 0.4, 12]]) { const c = crew({ hz: hz * r, players: 5, detune: d, wide: 0.9, seconds: long + 1.7, env, late: 0.02, vibrato: [4, 4, 0.4], scoop: [0.8, 0.08] }, rnd); for (let a = 0; a < 2; a++) for (let i = 0; i < s[a].length; i++) s[a][i] += k * c[a][i] }
  opening(s, (t) => 160 + 3600 * v ** 1.5 * smooth(t / 0.09) * (0.28 + 0.72 * Math.exp(-t / (0.5 * long + 0.1))), 4, 0.9)
  for (const x of s) { for (let i = 0; i < x.length; i++) x[i] = Math.tanh(1.7 * x[i]); drop(x, 0, hz, long + 0.6, 0.5, 0.6, 0.05) }
  return scaled(edges(s, 0.001, 0.2), force(v))
}

function scaled(s: Stereo, k: number): Stereo {
  for (const x of s) for (let i = 0; i < x.length; i++) x[i] *= k
  return s
}

export const VOICES: { readonly [name: string]: Voice } = {
  guzheng: { family: "cuerda pulsada", does: "cítara china de cuerdas de acero: brilla y se queda sonando", play: guzheng, range: [38, 91], level: -4.5, pan: -0.15, send: 0.35, cut: 60, tone: [["highshelf", 1500, 0.7, 7], ["peak", 380, 1, 2]], rings: true, every: 0.085, strum: 0.028 },
  shamisen: { family: "cuerda pulsada", does: "laúd japonés: seco, con golpe de púa y zumbido", play: shamisen, range: [45, 88], level: -2, pan: 0.15, send: 0.25, cut: 90, tone: [["peak", 1300, 1, 5], ["highshelf", 3000, 0.7, 3]], rings: true, every: 0.09, strum: 0.014 },
  harp: { family: "cuerda pulsada", does: "arpa", play: harp, range: [24, 103], level: -9.5, pan: -0.3, send: 0.4, cut: 40, tone: [["highshelf", 1800, 0.7, 4]], rings: true, every: 0.09, strum: 0.03 },
  pizzicato: { family: "cuerda pulsada", does: "las cuerdas de la orquesta pellizcadas: de puntillas, cómico", play: pizzicato, range: [28, 88], level: -4.5, pan: 0, send: 0.3, cut: 45, rings: true, every: 0.1 },
  piano: { family: "teclas y láminas", does: "piano de cola", play: piano, range: [21, 108], level: -6.5, pan: 0, send: 0.25, cut: 28, damp: 0.16, every: 0.085, strum: 0.004 },
  xylophone: { family: "teclas y láminas", does: "xilófono: huesos, dibujos animados", play: xylophone, range: [65, 108], level: -6.5, pan: 0.25, send: 0.25, cut: 200, rings: true, every: 0.075 },
  marimba: { family: "teclas y láminas", does: "marimba: madera cálida", play: marimba, range: [45, 96], level: -2, pan: 0.2, send: 0.25, cut: 80, rings: true, every: 0.08 },
  glock: { family: "teclas y láminas", does: "campanitas (lira): brillo", play: glock, range: [79, 108], level: -13.5, pan: 0.25, send: 0.4, cut: 400, rings: true, every: 0.08 },
  bell: { family: "teclas y láminas", does: "campanas tubulares de orquesta", play: bell, range: [53, 79], level: -12, pan: 0.2, send: 0.5, cut: 80, rings: true, every: 0.2 },
  temple: { family: "teclas y láminas", does: "campana de bronce de un templo: grave y muy larga", play: temple, range: [33, 67], level: -11.5, pan: 0, send: 0.45, cut: 35, rings: true, every: 0.4 },
  strings: { family: "arco", does: "sección de cuerda, de contrabajos a violines según la nota; picada (') es el motor de un tráiler", play: strings, range: [28, 100], level: -13.5, pan: 0, send: 0.4, cut: 32 },
  erhu: { family: "arco", does: "violín chino de dos cuerdas, solo: llora", play: erhu, range: [57, 93], level: -13, pan: 0.1, send: 0.4, cut: 180 },
  choir: { family: "voz", does: "coro; `sing` es la vocal: ah, oh, oo, mm", play: choir, range: [38, 84], level: 0, pan: 0, send: 0.55, cut: 80 },
  brass: { family: "viento", does: "trombones y tuba: lo épico, arde cuando va fuerte", play: brass, range: [26, 70], level: -10.5, pan: 0.2, send: 0.35, cut: 30 },
  horns: { family: "viento", does: "trompas: nobles, redondas", play: horns, range: [35, 77], level: -14, pan: -0.2, send: 0.45, cut: 50 },
  trumpet: { family: "viento", does: "trompetas", play: trumpet, range: [52, 86], level: -14, pan: 0.15, send: 0.3, cut: 140 },
  flute: { family: "viento", does: "flauta de bambú, con su soplo", play: flute, range: [55, 96], level: -15.5, pan: 0.05, send: 0.5, cut: 180 },
  bassoon: { family: "viento", does: "fagot: el gracioso de la orquesta", play: bassoon, range: [34, 72], level: -15, pan: 0.1, send: 0.25, cut: 50 },
  clarinet: { family: "viento", does: "clarinete", play: clarinet, range: [50, 91], level: -18.5, pan: -0.1, send: 0.25, cut: 120 },
  bass: { family: "bajo", does: "bajo pulsado, de cuerda gorda", play: upright, range: [28, 60], level: -7.5, pan: 0, send: 0.08, cut: 30, damp: 0.09 },
  sub: { family: "bajo", does: "grave puro que se nota más que se oye", play: sub, range: [21, 48], level: -13, pan: 0, send: 0, cut: 18 },
  taiko: { family: DRUMS, does: "tres taikos a la vez; k, en el aro", play: taiko, hz: 92, level: -5.5, pan: 0, send: 0.3, cut: 35, rings: true, every: 0.095 },
  odaiko: { family: DRUMS, does: "el taiko gigante", play: odaiko, hz: 56, level: -3, pan: 0, send: 0.35, cut: 26, rings: true, every: 0.16 },
  shime: { family: DRUMS, does: "taiko pequeño y tenso: ritmos rápidos y redobles", play: shime, hz: 395, level: -5.5, pan: 0.3, send: 0.25, cut: 150, rings: true, every: 0.075 },
  timpani: { family: DRUMS, does: "timbales de orquesta; con nota o con x", play: timpani, range: [36, 60], hz: 73.4, level: -8.5, pan: -0.1, send: 0.35, cut: 35, rings: true, every: 0.075 },
  drum: { family: DRUMS, does: "bombo de orquesta: ancho y profundo", play: drum, hz: 42, level: -3.5, pan: 0, send: 0.3, cut: 24, rings: true, every: 0.11 },
  snare: { family: DRUMS, does: "caja; ~, redoble; k, en el aro", play: snare, hz: 186, level: -7, pan: -0.1, send: 0.2, cut: 110, rings: true, every: 0.052 },
  kick: { family: DRUMS, does: "bombo de batería", play: kick, hz: 52, level: -1.5, pan: 0, send: 0.05, cut: 30, rings: true, every: 0.12 },
  hat: { family: DRUMS, does: "charles; k, abierto", play: hat, hz: 6000, level: -7.5, pan: 0.25, send: 0.08, cut: 2000, rings: true, every: 0.06 },
  clap: { family: DRUMS, does: "palmas", play: clap, hz: 1300, level: 5, pan: 0, send: 0.2, cut: 350, rings: true, every: 0.12 },
  shaker: { family: DRUMS, does: "maracas", play: shaker, hz: 6000, level: -1, pan: -0.3, send: 0.12, cut: 1500, rings: true, every: 0.08 },
  block: { family: DRUMS, does: "caja china: toc, toc", play: block, hz: 940, level: -3.5, pan: 0.3, send: 0.2, cut: 300, rings: true, every: 0.08 },
  triangle: { family: DRUMS, does: "triángulo", play: triangle, hz: 1250, level: -20.5, pan: 0.35, send: 0.35, cut: 900, rings: true, every: 0.07 },
  cymbal: { family: DRUMS, does: "platos: x, choque; k, apagado; ~, redoble que crece", play: cymbal, hz: 400, level: -19, pan: 0.1, send: 0.3, cut: 180, rings: true, few: true, every: 0.07 },
  gong: { family: DRUMS, does: "gong grande", play: gong, hz: 78, level: -19.5, pan: 0, send: 0.4, cut: 40, rings: true, few: true, every: 0.18 },
  pad: { family: "sintetizado", does: "colchón de ambiente, cálido y lento", play: pad, range: [28, 84], level: -17, pan: 0, send: 0.4, cut: 40 },
  organ: { family: "sintetizado", does: "organillo barato: concurso, feria", play: organ, range: [36, 96], level: -11.5, pan: -0.1, send: 0.1, cut: 60 },
  lead: { family: "sintetizado", does: "melodía de sintetizador barato", play: lead, range: [48, 96], level: -18, pan: 0, send: 0.12, cut: 120 },
  riser: { family: FX, does: "subida que se corta justo al acabar la nota: x:8", play: riser, hz: 110, level: -2.5, pan: 0, send: 0.25, cut: 60 },
  reverse: { family: FX, does: "plato al revés: crece hasta el final de la nota", play: reverse, hz: 400, level: -17.5, pan: 0, send: 0.15, cut: 150 },
  fall: { family: FX, does: "caída: un tono que se hunde durante la nota", play: fall, hz: 150, level: -9, pan: 0, send: 0.2, cut: 18 },
  impact: { family: FX, does: "golpe de tráiler", play: impact, hz: 41, level: 0, pan: 0, send: 0.35, cut: 20, rings: true, every: 0.3 },
  braam: { family: FX, does: "el rugido grave de los tráileres; con nota (d1, d2) o con x", play: braam, range: [21, 50], hz: 36.7, level: -9.5, pan: 0, send: 0.35, cut: 24 },
}
