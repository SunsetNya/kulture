// Una partitura escrita como texto: "p d4 f4 a4:2 < (g4 a4)x2 | f Dm:4". Aquí se lee, se comprueba que los compases cuadren y se convierte en
// notas con su segundo, su duración y su fuerza. Cómo suena cada una lo dice voices.ts; juntarlas, music.ts.

import { KultureError, suggest } from "../core/errors.ts"
import { VOICES } from "./voices.ts"

export type Part = {
  readonly play: string
  readonly notes: string
  readonly name?: string
  readonly gain?: number
  readonly pan?: number
  /** En qué compás entra (el primero es el 1). */
  readonly bar?: number
  /** Lo que dura una nota sin `:`, en tiempos. */
  readonly step?: number
  readonly transpose?: number
  /** Cuánto más o menos sala que de costumbre. */
  readonly wet?: number
  readonly sing?: string
  /** Con el pedal puesto: las notas no se apagan al soltarlas. */
  readonly ring?: boolean
}
export type Tempo = number | readonly { readonly bar: number; readonly bpm: number; readonly ramp?: boolean }[]
export type Score = { readonly tempo: Tempo; readonly meter: string; readonly scale?: string; readonly human: number; readonly room: number; readonly parts: readonly Part[] }
/** Una nota de un instrumento: cuándo empieza y cuánto dura (en tiempos), qué teclas a la vez (vacío: el tono de la percusión) y cómo. */
export type Mark = { readonly at: number; readonly beats: number; readonly keys: readonly number[]; readonly v0: number; readonly v1: number; readonly short: boolean; readonly slide: boolean; readonly shake: boolean; readonly rim: boolean }

export const DYNAMICS: { readonly [mark: string]: number } = { ppp: 0.16, pp: 0.25, p: 0.36, mp: 0.48, mf: 0.61, f: 0.75, ff: 0.89, fff: 1 }
const LADDER = Object.values(DYNAMICS)
const CHORDS: { readonly [kind: string]: readonly number[] } = {
  "": [0, 4, 7], M: [0, 4, 7], maj: [0, 4, 7], m: [0, 3, 7], min: [0, 3, 7], "5": [0, 7, 12], "6": [0, 4, 7, 9], m6: [0, 3, 7, 9], "7": [0, 4, 7, 10], maj7: [0, 4, 7, 11], m7: [0, 3, 7, 10], dim: [0, 3, 6], dim7: [0, 3, 6, 9], aug: [0, 4, 8], "+": [0, 4, 8],
  sus2: [0, 2, 7], sus4: [0, 5, 7], sus: [0, 5, 7], "7sus4": [0, 5, 7, 10], add9: [0, 4, 7, 14], madd9: [0, 3, 7, 14], "9": [0, 4, 7, 10, 14], m9: [0, 3, 7, 10, 14], maj9: [0, 4, 7, 11, 14], m7b5: [0, 3, 6, 10],
}
export const SCALES: { readonly [name: string]: readonly number[] } = {
  major: [0, 2, 4, 5, 7, 9, 11], minor: [0, 2, 3, 5, 7, 8, 10], harmonic: [0, 2, 3, 5, 7, 8, 11], dorian: [0, 2, 3, 5, 7, 9, 10], phrygian: [0, 1, 3, 5, 7, 8, 10], pentatonic: [0, 2, 4, 7, 9], minorpentatonic: [0, 3, 5, 7, 10], hirajoshi: [0, 2, 3, 7, 8], insen: [0, 1, 5, 7, 10], chromatic: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
}
const STEPS: { readonly [letter: string]: number } = { c: 0, d: 2, e: 4, f: 5, g: 7, a: 9, b: 11 }
const tone = (letter: string, sharp: string): number => STEPS[letter.toLowerCase()] + (sharp === "#" ? 1 : sharp === "b" ? -1 : 0)
export const nameOf = (key: number): string => ["c", "c#", "d", "eb", "e", "f", "f#", "g", "ab", "a", "bb", "b"][((key % 12) + 12) % 12] + (Math.floor(key / 12) - 1)
export const herz = (key: number): number => 440 * 2 ** ((key - 69) / 12)
export const HOW = "Una nota es letra y octava (d4, f#3, bb2); un acorde, con mayúscula (Dm, Bb, A7@3, C/E) o sus notas juntas (d3+a3+f4); - es silencio; _ alarga la anterior; x y k, golpes. Detrás, `:` y los tiempos que dura (d4:2, d4:1/2)."

const bad = (path: string, message: string, hint?: string, example?: unknown): never => { throw new KultureError("bad_params", message, { path, ...(hint ? { hint } : {}), ...(example !== undefined ? { example } : {}) }) }
/** "3/4" → tres tiempos (de negra) por compás. */
export function beatsIn(meter: string): number {
  const m = /^(\d{1,2})\/(1|2|4|8|16)$/.exec(meter.trim())
  if (!m || !Number(m[1])) return bad("meter", `"${meter}" no es un compás.`, "Se escribe \"4/4\", \"3/4\", \"6/8\"… La unidad del tempo es siempre la negra: un 6/8 son 3 tiempos.", { meter: "4/4" })
  return (Number(m[1]) * 4) / Number(m[2])
}
/** "d minor" → las notas de la escala. */
function scaleOf(text: string | undefined): readonly number[] | null {
  if (!text) return null
  const m = /^([a-g])([#b]?)\s*(.*)$/i.exec(text.trim()), kind = (m?.[3] || "major").toLowerCase().replace(/[^a-z]/g, "").replace("pentatonicminor", "minorpentatonic").replace("pentatonicmajor", "pentatonic").replace("majorpentatonic", "pentatonic")
  if (!m || !Object.hasOwn(SCALES, kind)) return bad("scale", `No conozco la escala "${text}".`, `Una nota y un nombre: ${Object.keys(SCALES).join(", ").replace("minorpentatonic", "minor pentatonic")}.${m ? suggest(kind, Object.keys(SCALES)) : ""}`, { scale: "d minor pentatonic" })
  return SCALES[kind].map((s) => (s + tone(m[1], m[2]) + 12) % 12)
}

/** Las palabras de una parte, con las repeticiones ya desplegadas: "(a b)x3". */
function words(text: string, path: string): string[] {
  const list = text.replace(/\[([^\]]*)\]/g, (_, x: string) => x.trim().split(/\s+/).join("+")).replace(/\)\s*[x*×]\s*(\d+)/g, " )x$1 ").replace(/\)(?!x\d)/g, " ) ").replace(/\(/g, " ( ").replace(/\|+:?|:\|/g, " | ").split(/\s+/).filter(Boolean)
  const stack: string[][] = [[]]
  let size = 0
  for (const w of list) {
    if (w === "(") { stack.push([]); continue }
    const end = /^\)(?:x(\d+))?$/.exec(w)
    if (!end) { stack.at(-1)!.push(w); continue }
    const inside = stack.pop()!, n = Number(end[1] ?? 1)
    if (!stack.length) bad(path, "Hay un \")\" de más.", "Lo que se repite va entre paréntesis: (d4 e4)x4.")
    if (!n || (size += inside.length * n) > 60_000) bad(path, `Se repite ${n} veces: son demasiadas notas, o ninguna.`)
    for (let i = 0; i < n; i++) stack.at(-1)!.push(...inside)
  }
  if (stack.length > 1) bad(path, "Falta cerrar un \"(\".", "Lo que se repite va entre paréntesis: (d4 e4)x4.")
  return stack[0]
}
const NOTE = /^([a-gA-G])([#b]?)(-?\d)$/
const keyOf = (w: string): number | null => { const m = NOTE.exec(w); return m && Number(m[3]) >= 0 && Number(m[3]) <= 8 ? 12 * (Number(m[3]) + 1) + tone(m[1], m[2]) : null }
function chordOf(w: string): number[] | null {
  const m = /^([A-G])([#b]?)([a-zA-Z0-9+]*)(?:\/([A-Ga-g])([#b]?))?(?:@(\d))?$/.exec(w)
  if (!m || !Object.hasOwn(CHORDS, m[3])) return null
  const base = 12 * (Number(m[6] ?? 3) + 1) + tone(m[1], m[2]), keys = CHORDS[m[3]].map((s) => base + s)
  if (!m[4]) return keys
  let low = 12 * (Number(m[6] ?? 3) + 1) + tone(m[4], m[5])
  while (low >= base) low -= 12
  return [low, ...keys.filter((k) => (k - low) % 12)]
}

/** Lee una parte: sus notas en tiempos desde el principio de la pieza, dónde acaba, y lo que huele raro. */
export function readPart(p: Part, index: number, score: Score): { marks: Mark[]; end: number; warnings: string[] } {
  const path = `parts[${index}].notes`, bar = beatsIn(score.meter), step = p.step ?? 1, scale = scaleOf(score.scale), voice = VOICES[p.play], origin = ((p.bar ?? 1) - 1) * bar, warnings: string[] = []
  type Loose = { at: number; beats: number; keys: number[]; accent: boolean; v0: number; v1: number; short: boolean; slide: boolean; shake: boolean; rim: boolean; run?: boolean }
  const out: Loose[] = [], all = words(p.notes, path)
  let at = 0, v = DYNAMICS.mf, last: Loose[] = [], swell: { from: number; first: number; v: number; up: boolean } | null = null, count = 0
  const settle = (to: number): void => { if (!swell) return; const { from, first, v: a } = swell, long = Math.max(1e-9, at - from); for (const m of out.slice(first)) { const light = m.run ? 0.78 : 1; m.v0 = light * (a + (to - a) * ((m.at - from) / long)); m.v1 = light * (a + (to - a) * Math.min(1, (m.at + m.beats - from) / long)) } swell = null }
  for (const w of all) {
    if (w === "|") {
      const over = at - count * bar
      if (Math.abs(over - bar) > 1e-6) bad(path, `El compás ${(p.bar ?? 1) + count} de ${p.play} suma ${Math.round(over * 1000) / 1000} tiempos y en ${score.meter} caben ${bar}.`, `Acaba en "…${all.slice(0, all.indexOf(w)).slice(-6).join(" ")}". Rellena con silencios (-:1) o quita los \`|\`, que solo sirven para comprobar. Una nota sin \`:\` dura ${step}.`)
      count++
      continue
    }
    if (Object.hasOwn(DYNAMICS, w)) { settle(DYNAMICS[w]); v = DYNAMICS[w]; continue }
    if (w === "<" || w === ">") { settle(v); swell = { from: at, first: out.length, v, up: w === "<" }; continue }
    const m = /^(.+?)([!'~^]*)(?::(\d*\.?\d+)(?:\/(\d+))?)?([!'~^]*)$/.exec(w), beats = m?.[3] ? Number(m[3]) / Number(m[4] ?? 1) : step, head = m?.[1] ?? w, marks = (m?.[2] ?? "") + (m?.[5] ?? "")
    if (!(beats > 0) || beats > 400) bad(path, `"${w}": eso no es una duración.`, "Detrás de `:` van los tiempos: d4:2, d4:1/2, d4:0.75.")
    if (head === "-" || head === "r") { at += beats; last = []; continue }
    if (head === "_") { if (!last.length) bad(path, "Un \"_\" alarga la nota de delante, y ahí no hay ninguna.", HOW); for (const x of last) x.beats += beats; at += beats; continue }
    const flags = { accent: marks.includes("!"), v0: v, v1: v, short: marks.includes("'"), slide: marks.includes("^"), shake: marks.includes("~"), rim: head === "k" }, first = out.length
    const run = /^([a-gA-G][#b]?\d)\.\.([a-gA-G][#b]?\d)$/.exec(head)
    if (run) {
      // Un barrido: todas las cuerdas de la escala, de una punta a la otra
      const a = keyOf(run[1]), b = keyOf(run[2])
      if (a === null || b === null) return bad(path, `No entiendo "${w}".`, HOW)
      const steps = scale ?? SCALES.minorpentatonic.map((s) => (s + a) % 12), keys: number[] = []
      for (let k = a; a <= b ? k <= b : k >= b; k += a <= b ? 1 : -1) if (k === a || k === b || steps.includes(k % 12)) keys.push(k)
      // Al pasar la uña de corrido ninguna cuerda se lleva un golpe entero
      const light = 0.78 * v
      keys.forEach((k, i) => out.push({ ...flags, run: true, v0: light, v1: light, at: at + (beats * i) / keys.length, beats: beats / keys.length, keys: [k] }))
    } else if (head === "x" || head === "k") {
      if (voice.hz === undefined) bad(path, `"${head}" es un golpe de percusión, y ${p.play} necesita notas.`, HOW)
      out.push({ ...flags, at, beats, keys: [] })
    } else {
      const single = keyOf(head), group = single !== null ? [single] : head.includes("+") && !/\+$/.test(head) ? head.split("+").map(keyOf) : chordOf(head)
      if (!group || group.some((k) => k === null)) return bad(path, `No entiendo "${w}" en la parte de ${p.play}.`, /^[a-g][#b]?$/.test(head) ? `Falta la octava: ${head}4. ${HOW}` : HOW, { notes: "p d4 f4 a4:2 | < Dm:4 | ff d4+a4+d5:4" })
      if (single !== null && /^[A-G][#b]?7$/.test(head)) warnings.push(`"${head}" en ${p.play} es la nota ${nameOf(single)}, muy aguda. El acorde de séptima se escribe ${head}@3.`)
      out.push({ ...flags, at, beats, keys: group as number[] })
    }
    last = out.slice(first)
    at += beats
  }
  if (swell) settle(LADDER[Math.max(0, Math.min(LADDER.length - 1, LADDER.indexOf(swell.v) + (swell.up ? 1 : -1)))] ?? v)
  if (!out.length) bad(path, `La parte de ${p.play} no tiene ninguna nota.`, HOW)
  const shift = p.transpose ?? 0, [low, high] = voice.range ?? [0, 127], off = [...new Set(out.flatMap((m) => m.keys).map((k) => k + shift).filter((k) => k < low || k > high))].sort((a, b) => a - b)
  if (off.length) warnings.push(`${p.play} da de ${nameOf(low)} a ${nameOf(high)}: ${off.slice(0, 6).map(nameOf).join(", ")} se sale${off.length > 1 ? "n" : ""} de lo que toca uno de verdad.`)
  return { marks: out.map(({ accent, run: _r, ...m }) => ({ ...m, at: m.at + origin, keys: m.keys.map((k) => k + shift), v0: Math.min(1, m.v0 + (accent ? 0.15 : 0)), v1: Math.min(1, m.v1 + (accent ? 0.08 : 0)) })), end: origin + at, warnings }
}

/** En qué segundo cae cada tiempo. */
export function clockOf({ tempo, meter }: Pick<Score, "tempo" | "meter">): (beat: number) => number {
  const bar = beatsIn(meter), marks = (typeof tempo === "number" ? [{ bar: 1, bpm: tempo }] : [...tempo].sort((a, b) => a.bar - b.bar)).map((m, i): { at: number; bpm: number; ramp: boolean } => ({ at: i ? (m.bar - 1) * bar : 0, bpm: m.bpm, ramp: !!(m as { ramp?: boolean }).ramp }))
  let t = 0
  const legs = marks.map((m, i) => {
    const next = marks[i + 1], to = next?.ramp ? next.bpm : m.bpm, long = next ? next.at - m.at : Infinity, slope = Number.isFinite(long) && long > 0 ? (to - m.bpm) / long : 0, start = t
    const f = (b: number): number => (Math.abs(slope) < 1e-9 ? (60 * b) / m.bpm : (60 / slope) * Math.log((m.bpm + slope * b) / m.bpm))
    if (next) t += f(long)
    return { at: m.at, start, f }
  })
  return (beat) => { const leg = legs.findLast((l) => beat >= l.at) ?? legs[0]; return leg.start + leg.f(beat - leg.at) }
}
export type Read = { readonly parts: { readonly part: Part; readonly marks: Mark[]; readonly end: number }[]; /** Tiempos y segundos hasta el final de la última nota. */ readonly beats: number; readonly seconds: number; readonly bars: number; readonly clock: (beat: number) => number; readonly warnings: string[] }
/** Lee la partitura entera. Lo que no cuadre es un error que dice dónde. */
export function readScore(score: Score): Read {
  const clock = clockOf(score), parts = score.parts.map((part, i) => ({ part, ...readPart(part, i, score) })), beats = Math.max(...parts.map((p) => p.end)), seconds = clock(beats)
  if (seconds > 900) bad("parts", `Son ${Math.round(seconds)} segundos de música: el tope es 900.`)
  return { parts: parts.map(({ part, marks, end }) => ({ part, marks, end })), beats, seconds, bars: Math.ceil(beats / beatsIn(score.meter) - 1e-6), clock, warnings: parts.flatMap((p) => p.warnings) }
}
