// Ruidos hechos con cuentas: un golpe según de qué es y lo que mide, un paso según el suelo, el viento, la lluvia, un pitido. No hace falta
// buscar grabaciones, y el mismo encargo suena siempre igual. Los golpes, los pasos y lo que se rompe salen de cómo son las cosas (basics.ts); lo
// que se monta por capas, de design.ts; aquí, lo sencillo y lo que dura.

import type { Recipe } from "../core/sound.ts"
import { RATE } from "./aac.ts"
import { BASIC, STUFF, basic } from "./basics.ts"
import { CLOSE } from "./close.ts"
import { type Made, designed } from "./design.ts"
import { Band, dice, loudest } from "./dsp.ts"
import { loadSound } from "./files.ts"

export { STUFF }
/** Lo que se sabe hacer, y qué es. */
export const KINDS: { readonly [name: string]: string } = {
  hit: "un golpe; con `stuff` y `size` (metros), una moneda o un armario", step: "una pisada; `stuff` es el suelo", click: "un botón", pop: "un tapón, algo que aparece", whoosh: "algo que pasa rápido", beep: "un pitido; `pitch` en hercios", chime: "una campanilla",
  tick: "el tictac de un reloj", wind: "viento", rain: "lluvia", fire: "una hoguera", water: "un arroyo", hum: "un motor o una nevera", crowd: "murmullo de gente lejos",
  ...Object.fromEntries(Object.entries(CLOSE).map(([k, c]) => [k, c.does])),
}
/** Los que tienen que cantar: que en ellos mande una nota no es un fallo. */
export const SINGS = new Set(["beep", "chime", "pop", "tick", "hum", "buzz", "jingle", "ice", "fall", "impact", "braam", "heart", "riser", "reverse"])
/** Los que duran lo que se les pida; los demás acaban solos. */
export const LASTING = new Set(["wind", "rain", "fire", "water", "hum", "crowd", ...Object.keys(CLOSE).filter((k) => CLOSE[k].lasts)])
/** Los que acaban solos, pero duran lo que se les diga. */
export const STRETCHY = new Set(["whoosh", "beep", ...Object.keys(CLOSE).filter((k) => CLOSE[k].takes?.includes("duration"))])
/** Cada cuánto se repite uno de los que no acaban, y lo que dura cada uno de los demás si no se dice. */
export const lapOf = (kind: string): number => CLOSE[kind]?.lasts ?? 12
export const lengthOf = ({ kind, seconds }: Recipe): number => (CLOSE[kind] ? (seconds && STRETCHY.has(kind) ? seconds + 0.5 : CLOSE[kind].seconds) : (seconds ?? 1))

const secs = (s: number): number => Math.max(1, Math.round(s * RATE))
/** Suma en `out`, desde `at`, un tono que se apaga: `ring`, lo que tarda en quedarse en un tercio. */
function tone(out: Float32Array, at: number, hz: number, ring: number, amp: number, phase = 0, bend = 0): void {
  if (hz > 0.45 * RATE) return
  for (let i = Math.max(0, at), n = Math.min(out.length, at + secs(ring * 7)), p = phase; i < n; i++) {
    const t = (i - at) / RATE
    out[i] += amp * Math.exp(-t / ring) * Math.min(1, t * 2500) * Math.sin(p)
    p += (2 * Math.PI * hz * (1 + bend * Math.exp(-t / (0.4 * ring)))) / RATE
  }
}
/** Un chasquido de ruido alrededor de `hz`. */
function burst(out: Float32Array, at: number, hz: number, long: number, amp: number, rnd: () => number, q = 0.8): void {
  const f = new Band()
  for (let i = Math.max(0, at), n = Math.min(out.length, at + secs(long * 7)); i < n; i++) { const t = (i - at) / RATE; out[i] += amp * Math.exp(-t / long) * Math.min(1, t * 3000) * f.pass(2 * rnd() - 1, hz, q) }
}
/** Granos sueltos: lo que cruje, salpica o chisporrotea. */
function grains(out: Float32Array, from: number, to: number, perSecond: number, rnd: () => number, grain: (at: number) => void): void {
  for (let t = from; ; ) { t += (-Math.log(1 - rnd()) / perSecond) * RATE; if (t >= to) return; grain(Math.floor(t)) }
}

/** Los de primer plano salen en dos canales; los sencillos, en uno. Los dos, con el pico cerca de 0,7 o, si duran, a la misma altura todos. */
export function madeSounds(recipe: Recipe): Float32Array[] {
  const { kind, size = 0.5, pitch, ground, seconds, seed = 0, design } = recipe, close = CLOSE[kind]
  if (!close && !design && !BASIC[kind]) return [madeSound(recipe)]
  const s = design ? designed({ ...design, seed: (design.seed ?? 0) + seed }, MADE) : BASIC[kind] ? basic(kind, { ...recipe, seed }) : close.play!({ size, rnd: dice(seed * 7919 + [...kind].reduce((a, c) => a * 31 + c.charCodeAt(0), 7) % 100003), ...(pitch ? { pitch } : {}), ...(ground ? { ground } : {}), ...(seconds ? { seconds } : {}) }), top = loudest(s) || 1
  let k = 0.7 / top
  if (close?.lasts) { let sum = 0; for (const x of s) for (const v of x) sum += v * v; k = Math.min(0.14 / Math.sqrt(sum / (2 * s[0].length) + 1e-18), 0.8 / top) }
  for (const x of s) { for (let i = 0; i < x.length; i++) x[i] *= k; if (!design?.lap) for (let i = 0, m = Math.min(x.length, 480); i < m; i++) x[x.length - 1 - i] *= i / m }
  return s
}
/** Los ruidos ya hechos, para las capas `make` de un sonido montado. */
const MADE: Made = { file: (path) => loadSound(path).channels, names: Object.keys(KINDS), play: (l, long, seed) => madeSounds({ kind: l.make, ...(l.stuff ? { stuff: l.stuff } : {}), ...(l.size ? { size: l.size } : {}), ...(l.pitch ? { pitch: l.pitch } : {}), ...(l.ground ? { ground: l.ground } : {}), ...(LASTING.has(l.make) || (l.long && STRETCHY.has(l.make)) ? { seconds: long } : {}), seed }) }
/** Lo mismo, listo para mezclar: de lo que no se acaba, una vuelta con el final fundido con el principio, que al repetirse no se nota. */
export function lapped(recipe: Recipe): Float32Array[] {
  if (!LASTING.has(recipe.kind)) return madeSounds(recipe)
  const lap = lapOf(recipe.kind), n = lap * RATE
  return madeSounds({ ...recipe, seconds: lap + 1 }).map((x) => { const y = x.slice(0, n); for (let i = 0; i < RATE; i++) { const a = (i / RATE) * (Math.PI / 2); y[i] = x[i] * Math.sin(a) + x[n + i] * Math.cos(a) } return y })
}
const heard = new Map<string, Float32Array[]>()
/** Lo que se guarda, en muestras: unos dos minutos en estéreo. Lo más viejo se olvida. */
const ROOM = 12_000_000
/** Lo mismo que `lapped`, y el mismo ruido se hace una vez. */
export function played(recipe: Recipe): Float32Array[] {
  const { kind, design, seed = 0 } = recipe, key = JSON.stringify(design ? { kind, seed, design } : recipe), known = heard.get(key)
  if (known) return known
  const out = lapped(recipe)
  heard.set(key, out)
  let all = 0
  for (const x of heard.values()) all += x.length * x[0].length
  for (const [k, x] of heard) { if (all <= ROOM || k === key) break; heard.delete(k); all -= x.length * x[0].length }
  return out
}
/** El ruido pedido, en un canal y con su pico cerca de 0,7. */
export function madeSound(recipe: Recipe): Float32Array {
  const { kind, pitch, seconds, seed = 0 } = recipe
  if (CLOSE[kind] || BASIC[kind] || recipe.design) { const [a, b] = madeSounds(recipe); return a.map((v, i) => 0.5 * (v + b[i])) }
  const rnd = dice(seed * 7919 + kind.length * 31), long = seconds ?? 5
  const make = (s: number, f: (out: Float32Array, n: number) => void): Float32Array => { const out = new Float32Array(secs(s)); f(out, out.length); return out }
  /** Ruido que dura, con lo que va cambiando despacio: `f` da cada muestra. */
  const lasting = (f: (i: number, white: number) => number): Float32Array => make(long, (out, n) => { for (let i = 0; i < n; i++) out[i] = f(i, 2 * rnd() - 1) })
  /** Una curva lenta que no se repite, de 0 a 1. */
  const drift = (hz: number): ((i: number) => number) => { const p = [rnd() * 9, rnd() * 9, rnd() * 9]; return (i) => { const t = (i / RATE) * hz * 2 * Math.PI; return 0.5 + 0.5 * ((Math.sin(t + p[0]) + 0.6 * Math.sin(1.73 * t + p[1]) + 0.4 * Math.sin(3.11 * t + p[2])) / 2) } }
  const all: { [kind: string]: () => Float32Array } = {
    click: () => make(0.09, (o) => (burst(o, 0, 3200, 0.0022, 1, rnd, 1.6), tone(o, 0, 1900, 0.004, 0.5), burst(o, secs(0.045), 2500, 0.002, 0.45, rnd, 1.6))),
    pop: () => make(0.16, (o) => (tone(o, 0, pitch ?? 520, 0.028, 1, 0, -0.55), burst(o, 0, 1800, 0.002, 0.3, rnd))),
    tick: () => make(0.08, (o) => (tone(o, 0, 2700, 0.006, 0.7), tone(o, 0, 4300, 0.004, 0.5), burst(o, 0, 5200, 0.0015, 0.5, rnd))),
    beep: () => make(seconds ?? 0.25, (o, n) => { const hz = pitch ?? 880; for (let i = 0; i < n; i++) { const t = i / RATE, e = Math.min(1, t / 0.006, (n - i) / RATE / 0.02); o[i] = e * (Math.sin(2 * Math.PI * hz * t) + 0.18 * Math.sin(4 * Math.PI * hz * t)) } }),
    wind: () => { const f = new Band(), g = new Band(), a = drift(0.13), b = drift(0.31); return lasting((i, w) => { const k = 0.25 + 0.75 * a(i) * (0.6 + 0.4 * b(i)); return k * (f.pass(w, 180 + 420 * k, 0.9) + 0.35 * g.pass(w, 500 + 700 * b(i), 5)) }) },
    rain: () => { const f = new Band(), g = new Band(), a = drift(0.08), out = lasting((i, w) => (0.8 + 0.2 * a(i)) * (0.5 * f.pass(w, 5200, 0.5) + 0.2 * g.pass(w, 1300, 0.5))); grains(out, 0, out.length, 70, rnd, (at) => tone(out, at, 1500 + 3500 * rnd(), 0.004 + 0.006 * rnd(), 0.35 * rnd() ** 2, 0, -0.2)); return out },
    fire: () => { const f = new Band(), a = drift(0.7), out = lasting((i, w) => (f.pass(w, 140, 0.5), (0.7 + 0.6 * a(i)) * 2.2 * f.low)); grains(out, 0, out.length, 16, rnd, (at) => burst(out, at, 1200 + 4200 * rnd(), 0.0015 + 0.004 * rnd(), 1.6 * rnd() ** 3, rnd, 1.2)); return out },
    water: () => { const f = new Band(), a = drift(0.5), out = lasting((i, w) => (0.6 + 0.4 * a(i)) * 0.5 * f.pass(w, 900, 0.45)); grains(out, 0, out.length, 90, rnd, (at) => tone(out, at, 350 + 1500 * rnd() ** 2, 0.008 + 0.02 * rnd(), 0.4 * rnd() ** 2, 0, -0.35)); return out },
    hum: () => { const f = new Band(), hz = pitch ?? 100; return lasting((i, w) => { const t = (2 * Math.PI * i) / RATE; return 0.6 * Math.sin(hz * t) + 0.3 * Math.sin(2 * hz * t + 1) + 0.12 * Math.sin(3 * hz * t + 2) + 0.35 * f.pass(w, 4 * hz, 0.6) }) },
    crowd: () => { const voices = Array.from({ length: 9 }, () => ({ f: new Band(), a: drift(1.7 + 2 * rnd()), b: drift(0.8), hz: 280 + 520 * rnd() })); return lasting((i, w) => voices.reduce((s, v) => s + v.a(i) ** 2 * v.f.pass(w, v.hz * (0.8 + 0.5 * v.b(i)), 3.5), 0)) },
  }
  const out = all[kind](), n = out.length
  let peak = 0
  if (LASTING.has(kind)) { // Un rato de ruido se mide por lo que suena de media, no por su mayor pico
    let sum = 0
    for (const v of out) sum += v * v
    peak = Math.max(1e-9, Math.sqrt(sum / n)) / 0.14
  } else for (const v of out) peak = Math.max(peak, Math.abs(v) / 0.7)
  for (let i = 0; i < n; i++) out[i] = Math.max(-0.95, Math.min(0.95, out[i] / (peak || 1)))
  // Sin chasquido al acabar
  for (let i = 0, m = Math.min(n, secs(0.01)); i < m; i++) out[n - 1 - i] *= i / m
  return out
}
