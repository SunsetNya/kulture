// Las piezas sueltas con las que se hace un sonido: azar que se repite, filtros, tonos que se apagan, una cuerda pulsada, un grupo de
// músicos tocando lo mismo, formantes, una sala. No sabe de notas ni de escenas: eso, en voices.ts, close.ts y music.ts.

import { RATE } from "./aac.ts"

export type Stereo = [Float32Array, Float32Array]
export const TAU = 2 * Math.PI
export const secs = (s: number): number => Math.max(1, Math.round(s * RATE))
export const silent = (s: number): Stereo => [new Float32Array(secs(s)), new Float32Array(secs(s))]
export const clamp = (x: number, a: number, b: number): number => (x < a ? a : x > b ? b : x)
export const mix = (a: number, b: number, t: number): number => a + (b - a) * t
/** De 0 a 1 sin esquinas. */
export const smooth = (t: number): number => { const x = clamp(t, 0, 1); return x * x * (3 - 2 * x) }

/** Azar que se repite: el mismo número de partida da siempre lo mismo. */
export function dice(seed: number): () => number {
  let s = (Math.imul(seed + 1, 0x9e3779b1) ^ 0x5bd1e995) >>> 0
  return () => { s = (s + 0x6d2b79f5) >>> 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
}
/** Una curva lenta que no se repite, de 0 a 1, en función de los segundos. */
export function drifting(hz: number, rnd: () => number): (t: number) => number {
  const p = [rnd() * 9, rnd() * 9, rnd() * 9], w = hz * TAU
  return (t) => 0.5 + 0.25 * (Math.sin(w * t + p[0]) + 0.6 * Math.sin(1.73 * w * t + p[1]) + 0.4 * Math.sin(3.11 * w * t + p[2]))
}

// ------------------------------------------------------------------ filtros

/** Un filtro de dos polos que deja pasar alrededor de `hz`; `q`, lo estrecho. Se puede ir moviendo. */
export class Band {
  private a = 0
  private b = 0
  low = 0
  /** Devuelve lo de alrededor de `hz`; en `low` queda lo de debajo. */
  pass(x: number, hz: number, q: number): number {
    const g = Math.tan((Math.PI * Math.min(hz, 0.45 * RATE)) / RATE), k = 1 / q, h = 1 / (1 + g * (g + k)), v = h * (g * (x - this.b) + this.a), w = this.b + g * v
    this.a = 2 * v - this.a
    this.b = 2 * w - this.b
    this.low = w
    return v * k
  }
}
/** El mismo, para cuando se mueve de vez en cuando: `set` hace las cuentas caras y `tick` es barato. */
export class Sweep {
  private g = 0
  private k = 1
  private h = 1
  private a = 0
  private b = 0
  low = 0
  band = 0
  high = 0
  set(hz: number, q = 0.707): this {
    this.g = Math.tan((Math.PI * clamp(hz, 8, 0.45 * RATE)) / RATE)
    this.k = 1 / q
    this.h = 1 / (1 + this.g * (this.g + this.k))
    return this
  }
  tick(x: number): void {
    const v = this.h * (this.g * (x - this.b) + this.a), w = this.b + this.g * v
    this.a = 2 * v - this.a
    this.b = 2 * w - this.b
    this.low = w
    this.band = v * this.k
    this.high = x - this.band - w
  }
}
export type Shape = "low" | "high" | "band" | "peak" | "lowshelf" | "highshelf"
/** Pasa el canal entero por un filtro, ahí mismo (fórmulas de Bristow-Johnson). `db`: lo que sube o baja un `peak` o un `shelf`. */
export function eq(x: Float32Array, shape: Shape, hz: number, q = 0.707, db = 0): Float32Array {
  const w = (TAU * clamp(hz, 5, 0.48 * RATE)) / RATE, c = Math.cos(w), s = Math.sin(w) / (2 * q), A = 10 ** (db / 40), r = 2 * Math.sqrt(A) * s
  const [b0, b1, b2, a0, a1, a2] =
    shape === "low" ? [(1 - c) / 2, 1 - c, (1 - c) / 2, 1 + s, -2 * c, 1 - s]
    : shape === "high" ? [(1 + c) / 2, -1 - c, (1 + c) / 2, 1 + s, -2 * c, 1 - s]
    : shape === "band" ? [s, 0, -s, 1 + s, -2 * c, 1 - s]
    : shape === "peak" ? [1 + s * A, -2 * c, 1 - s * A, 1 + s / A, -2 * c, 1 - s / A]
    : shape === "lowshelf" ? [A * (A + 1 - (A - 1) * c + r), 2 * A * (A - 1 - (A + 1) * c), A * (A + 1 - (A - 1) * c - r), A + 1 + (A - 1) * c + r, -2 * (A - 1 + (A + 1) * c), A + 1 + (A - 1) * c - r]
    : [A * (A + 1 + (A - 1) * c + r), -2 * A * (A - 1 + (A + 1) * c), A * (A + 1 + (A - 1) * c - r), A + 1 - (A - 1) * c + r, 2 * (A - 1 - (A + 1) * c), A + 1 - (A - 1) * c - r]
  const B0 = b0 / a0, B1 = b1 / a0, B2 = b2 / a0, A1 = a1 / a0, A2 = a2 / a0
  for (let i = 0, p = 0, z = 0; i < x.length; i++) { const v = x[i], y = B0 * v + p; p = B1 * v - A1 * y + z; z = B2 * v - A2 * y; x[i] = y }
  return x
}
export const eqBoth = (s: Stereo, shape: Shape, hz: number, q?: number, db?: number): Stereo => (eq(s[0], shape, hz, q, db), eq(s[1], shape, hz, q, db), s)

// ------------------------------------------------------------------ tonos que se apagan

/** Suma un tono puro que baja 60 dB en `t60` segundos. `soft`: lo que tarda en brotar. Dos multiplicaciones por muestra: caben a miles. */
export function ring(out: Float32Array, at: number, hz: number, t60: number, amp: number, phase = 0, soft = 0): void {
  if (hz > 0.46 * RATE || hz <= 0 || Math.abs(amp) < 1e-7) return
  const from = Math.max(0, Math.round(at)), w = (TAU * hz) / RATE, n = Math.min(out.length, from + Math.ceil((t60 * RATE * Math.log10(Math.abs(amp) / 1.2e-5)) / 3))
  const one = (r: number, k: number, end: number): void => {
    const a = 2 * r * Math.cos(w), b = r * r
    for (let i = from, y1 = (k * Math.sin(phase - w)) / r, y2 = (k * Math.sin(phase - 2 * w)) / b; i < end; i++) { const y = a * y1 - b * y2; out[i] += y; y2 = y1; y1 = y }
  }
  const r = 10 ** (-3 / (t60 * RATE))
  one(r, amp, n)
  if (soft > 0) one(r * Math.exp(-1 / (soft * RATE)), -amp, Math.min(n, from + secs(soft * 12)))
}
/** Un tono que se apaga y cambia de altura: empieza en `hz·(1 + bend)` y llega a `hz` en unos `over` segundos. Parches, gotas, burbujas. */
export function drop(out: Float32Array, at: number, hz: number, t60: number, amp: number, bend = 0, over = 0.03, soft = 0.0006): void {
  const from = Math.max(0, Math.round(at)), n = Math.min(out.length, from + Math.ceil((t60 * RATE * Math.log10(Math.max(1.3e-5, Math.abs(amp)) / 1.2e-5)) / 3)), r = 10 ** (-3 / (t60 * RATE)), q = Math.exp(-1 / (over * RATE)), s = Math.exp(-1 / (soft * RATE)), w = (TAU * hz) / RATE
  // Cuando ya no cambia de altura, sigue como un tono corriente, que cuesta diez veces menos
  const steady = Math.min(n, from + Math.ceil(RATE * Math.max(bend ? over * 9 : 0, soft * 12)))
  let p = 0, e = amp
  for (let i = from, b = bend, o = 1; i < steady; i++) { out[i] += e * (1 - o) * Math.sin(p); p += w * (1 + b); e *= r; b *= q; o *= s }
  const a = 2 * r * Math.cos(w), c = r * r
  for (let i = steady, y1 = (e * Math.sin(p - w)) / r, y2 = (e * Math.sin(p - 2 * w)) / c; i < n; i++) { const y = a * y1 - c * y2; out[i] += y; y2 = y1; y1 = y }
}
/** Un chasquido de ruido alrededor de `hz` que se va en `long` segundos (a un tercio). */
export function puff(out: Float32Array, at: number, hz: number, long: number, amp: number, rnd: () => number, q = 0.8, soft = 0.0004): void {
  const f = new Sweep().set(hz, q), from = Math.max(0, Math.round(at)), n = Math.min(out.length, from + secs(long * 8)), r = Math.exp(-1 / (long * RATE)), s = Math.exp(-1 / (soft * RATE))
  for (let i = from, e = amp, o = 1; i < n; i++) { f.tick(2 * rnd() - 1); out[i] += e * (1 - o) * f.band; e *= r; o *= s }
}
/** Un cuerpo que resuena con lo que le llega: cada modo [hz, t60, cuánto]. Suma en `out`. */
export function resonate(out: Float32Array, x: Float32Array, modes: readonly (readonly [number, number, number])[]): void {
  for (const [hz, t60, amp] of modes) {
    if (hz > 0.46 * RATE) continue
    // Con la ganancia de `1 - r`, el ruido sale igual de fuerte sea cual sea lo que dure el modo
    const w = (TAU * hz) / RATE, r = 10 ** (-3 / (t60 * RATE)), a = 2 * r * Math.cos(w), b = r * r, k = amp * 2 * Math.sqrt(1 - r) * Math.sin(w)
    for (let i = 0, y1 = 0, y2 = 0; i < x.length; i++) { const y = a * y1 - b * y2 + k * x[i]; out[i] += y; y2 = y1; y1 = y }
  }
}
/** Granos sueltos, al azar: lo que cruje, salpica o chisporrotea. */
export function grains(from: number, to: number, perSecond: number, rnd: () => number, grain: (at: number) => void): void {
  for (let t = from; ; ) { t += (-Math.log(1 - rnd()) / perSecond) * RATE; if (t >= to) return; grain(Math.floor(t)) }
}

// ------------------------------------------------------------------ leer entre muestra y muestra

const HALF = 8, FINE = 512
/** Un seno cardinal con ventana, tabulado: entre dos muestras se lee sin inventar agudos. */
const KERNEL = (() => {
  const t = new Float64Array((FINE + 1) * 2 * HALF)
  for (let f = 0; f <= FINE; f++) {
    let sum = 0
    for (let k = 0; k < 2 * HALF; k++) { const d = k - HALF + 1 - f / FINE, v = Math.abs(d) >= HALF ? 0 : (d ? Math.sin(Math.PI * d) / (Math.PI * d) : 1) * Math.cos((Math.PI * d) / (2 * HALF)) ** 2; t[f * 2 * HALF + k] = v; sum += v }
    for (let k = 0; k < 2 * HALF; k++) t[f * 2 * HALF + k] /= sum
  }
  return t
})()
/** Lo que vale `x` en una posición con decimales. `lap`: si se repite, cada cuántas muestras. */
export function between(x: Float32Array, at: number, lap = 0): number {
  const i = Math.floor(at), row = Math.round((at - i) * FINE) * 2 * HALF, first = i - HALF + 1
  let sum = 0
  if (first >= 0 && first + 2 * HALF <= (lap || x.length)) { for (let k = 0; k < 2 * HALF; k++) sum += x[first + k] * KERNEL[row + k]; return sum }
  for (let k = 0; k < 2 * HALF; k++) { const j = first + k; sum += (lap ? x[((j % lap) + lap) % lap] : (x[j] ?? 0)) * KERNEL[row + k] }
  return sum
}
/** Lo mismo con la altura cambiando: `ratio(t)`, cuántas veces más deprisa se lee en cada segundo de salida (1, tal cual). */
export function bent(x: Float32Array, ratio: (t: number) => number, length = x.length): Float32Array {
  const out = new Float32Array(length)
  for (let i = 0, p = 0, a = ratio(0), step = 0; i < length && p < x.length; i++) { if (i % 64 === 0) { const b = ratio((i + 64) / RATE); step = (b - (i ? a : (a = ratio(0)))) / 64 } out[i] = between(x, p); p += a; a += step }
  return out
}

// ------------------------------------------------------------------ una cuerda pulsada

export type Pluck = {
  readonly hz: number
  readonly seconds: number
  /** Lo que tarda en apagarse lo grave, y lo que tarda lo de 4 kHz: el metal guarda los agudos, la tripa no. */
  readonly t60: number
  readonly high: number
  /** En qué punto de la cuerda se pulsa (0,5, en medio: dulce; 0,1, junto al puente: metálico). */
  readonly where: number
  /** Lo ancho de lo que pulsa, en segundos: una uña, 0,0001; una yema, 0,001. */
  readonly width: number
  readonly grit?: number
}
/**
 * Una cuerda de verdad en miniatura: una onda que va y viene por una línea del largo exacto de la nota, y en cada vuelta pierde un poco,
 * más de lo agudo (Karplus-Strong con la pérdida y la afinación puestas a medida). Empieza con la forma de una cuerda estirada por un punto.
 */
export function plucked({ hz, seconds, t60, high, where, width, grit = 0.04 }: Pluck, rnd: () => number): Float32Array {
  const P = RATE / hz, w = (TAU * hz) / RATE, fh = Math.min(0.4 * RATE, Math.max(4000, 2.5 * hz)), slow = Math.max(t60, high)
  const g = 10 ** ((-3 * P) / (RATE * slow)), r = 10 ** (((-3 * P) / RATE) * (1 / Math.min(high, slow * 0.999) - 1 / slow)), c = Math.cos((TAU * fh) / RATE), r2 = r * r
  // El filtro de pérdida: un polo, el que deja en `high` lo agudo
  const A = r2 - 1, B = r2 * c - 1, a = (-B - Math.sqrt(Math.max(0, B * B - A * A))) / A, lag = -Math.atan2(a * Math.sin(w), 1 + a * Math.cos(w)) / w
  const n = Math.max(2, Math.floor(P - lag - 0.3)), d = P - lag - n, k = Math.sin(((1 - d) * w) / 2) / Math.sin(((1 + d) * w) / 2)
  const line = new Float64Array(n), start = new Float64Array(n), wide = Math.max(1, Math.round(Math.min(width, 0.24 / hz) * RATE)), p = clamp(where, 0.02, 0.5)
  let mean = 0
  for (let i = 0; i < n; i++) { start[i] = (i / n < p ? 1 / p : -1 / (1 - p)) * p + grit * 4 * (2 * rnd() - 1); mean += start[i] / n }
  // Lo que pulsa tiene su ancho: redondea la esquina. Dos medias seguidas, dando la vuelta
  for (let pass = 0; pass < 2; pass++) { let s = 0; for (let j = 0; j < wide; j++) s += start[(j - (wide >> 1) + n * 8) % n]; for (let i = 0; i < n; i++) { line[i] = s / wide; s += start[(i + wide - (wide >> 1)) % n] - start[(i - (wide >> 1) + n * 8) % n] } start.set(line) }
  for (let i = 0; i < n; i++) line[i] = start[i] - mean
  const out = new Float32Array(secs(seconds)), b = g * (1 + a)
  for (let i = 0, q = 0, low = 0, x1 = 0, y1 = 0; i < out.length; i++) { const v = line[q]; out[i] = v; low = b * v - a * low; const y = k * low + x1 - k * y1; x1 = low; y1 = y; line[q] = y; if (++q === n) q = 0 }
  return out
}

// ------------------------------------------------------------------ varios músicos con la misma nota

/** El escalón de una onda de sierra o cuadrada, redondeado para que no salgan agudos falsos. */
export const blep = (p: number, dt: number): number => { if (p < dt) { const t = p / dt; return t + t - t * t - 1 } if (p > 1 - dt) { const t = (p - 1) / dt; return t * t + t + t + 1 } return 0 }
export type Crew = {
  readonly hz: number
  /** Cuántos tocan, y lo que se separan en afinación (cientos de semitono) y a los lados (0 a 1). */
  readonly players: number
  readonly detune: number
  readonly wide: number
  /** Lo que dura con el arco o el aire puestos, y todo. */
  readonly seconds: number
  /** Lo fuerte en cada segundo, y cuánto llega tarde cada uno. */
  readonly env: (t: number) => number
  readonly late: number
  /** Temblor: veces por segundo, cientos de semitono y lo que tarda en empezar. */
  readonly vibrato: readonly [number, number, number]
  /** De dónde viene la nota: semitonos de menos al empezar, y en cuánto llega. */
  readonly scoop?: readonly [number, number]
  /** Arco rápido, cada uno a su aire: veces por segundo. */
  readonly tremolo?: number
  /** 0, sierra; 1, cuadrada. */
  readonly square?: number
}
const HOP = 48
/** Todos a la vez, cada uno con su afinación, su temblor y su momento: es lo que hace que suene a grupo y no a órgano. */
export function crew({ hz, players, detune, wide, seconds, env, late, vibrato: [rate, deep, after], scoop, tremolo, square = 0 }: Crew, rnd: () => number): Stereo {
  // Uno lleva la voz: si todos pesan igual, sus ondas se anulan a ratos y el grupo entero sube y baja
  const chief = players > 2 ? 0.45 * players : 1, out = silent(seconds), n = out[0].length, each = 1 / Math.sqrt(players - 1 + chief * chief)
  for (let p = 0; p < players; p++) {
    const leads = players > 2 && p === players - 1, k = leads ? each * chief : each, spread = leads || players < 2 ? 0 : (2 * p) / (players - 1) - 1
    // Los de un lado y los del otro, a pares: ni un lado pesa más ni queda el desafinado de grave a agudo
    const seat = !leads && players > 1 ? (2 * (p % 2 ? players - 1 - (p >> 1) : p >> 1)) / (players - 1) - 1 : 0, side = (wide * seat + 1) * (Math.PI / 4), l = k * Math.cos(side) * Math.SQRT2, r = k * Math.sin(side) * Math.SQRT2
    const off = detune * (0.7 * spread + 0.6 * (rnd() - 0.5)), delay = late * rnd(), own = rate * (0.92 + 0.16 * rnd()), deepest = deep * (0.75 + 0.5 * rnd()), at = rnd() * TAU, wander = drifting(0.35 + 0.4 * rnd(), rnd), shake = drifting(2.2, rnd), bow = tremolo ? tremolo * (0.88 + 0.24 * rnd()) : 0, half = square ? 0.5 : 0
    let phase = rnd(), dt = 0, slope = 0, amp = 0, rise = 0
    const tune = (t: number): number => (hz * 2 ** ((off + 7 * (wander(t) - 0.5) + deepest * smooth((t - delay - after) / 0.5) * Math.sin(own * TAU * t + at) - (scoop ? 100 * scoop[0] * Math.exp(-Math.max(0, t - delay) / (scoop[1] / 3)) : 0)) / 1200)) / RATE
    const loud = (t: number): number => (t < delay ? 0 : env(t - delay) * (0.88 + 0.24 * shake(t)) * (bow ? 0.3 + 0.7 * Math.abs(Math.sin(Math.PI * bow * t + at)) : 1))
    dt = tune(0)
    for (let i = 0; i < n; i++) {
      if (i % HOP === 0) { const t = (i + HOP) / RATE; slope = (tune(t) - dt) / HOP; rise = (loud(t) - amp) / HOP }
      let v = 2 * phase - 1 - blep(phase, dt)
      if (half) { const q = phase >= 0.5 ? phase - 0.5 : phase + 0.5; v = mix(v, v - (2 * q - 1 - blep(q, dt)), square) }
      out[0][i] += l * amp * v
      out[1][i] += r * amp * v
      dt += slope
      amp += rise
      phase += dt
      if (phase >= 1) phase -= 1
    }
  }
  return out
}
/** Una subida y una bajada con lo de en medio yendo de `v0` a `v1`: en `attack` segundos llega, y al soltar a los `held` se va en `release`. */
export const held = (attack: number, long: number, release: number, v0 = 1, v1 = v0): ((t: number) => number) => (t) => {
  if (t <= 0) return 0
  const up = smooth(t / attack) ** 0.8, v = mix(v0, v1, clamp(t / Math.max(0.01, long), 0, 1))
  return up * v * (t > long ? Math.exp((-6.9 * (t - long)) / release) * clamp((1.35 * release - (t - long)) / (0.35 * release), 0, 1) : 1)
}
/** El timbre que se abre con la fuerza: deja pasar hasta `hz(t)`, ahí mismo. `poles`: 2 o 4. */
export function opening(s: Stereo, hz: (t: number) => number, poles: 2 | 4 = 2, q = 0.6): Stereo {
  for (const x of s) {
    const f = new Sweep(), g = new Sweep()
    for (let i = 0; i < x.length; i++) { if (i % HOP === 0) { const h = hz(i / RATE); f.set(h, q); if (poles === 4) g.set(h, 0.8) } f.tick(x[i]); if (poles === 4) { g.tick(f.low); x[i] = g.low } else x[i] = f.low }
  }
  return s
}
/** Vocales y cajas: varios filtros a la vez, cada uno [hz, ancho en hz, cuánto]. */
export function formants(s: Stereo, list: readonly (readonly [number, number, number])[], through = 0): Stereo {
  return s.map((x) => { const out = through ? x.map((v) => v * through) : new Float32Array(x.length); for (const [hz, wide, amp] of list) { const f = new Sweep().set(hz, hz / wide); for (let i = 0; i < x.length; i++) { f.tick(x[i]); out[i] += amp * f.band } } return out }) as Stereo
}

// ------------------------------------------------------------------ en estéreo

/** Suma `x` en `out` desde la muestra `at`, a `k` de fuerte y por un lado (−1, izquierda). Un canal se reparte; dos se inclinan. */
export function place(out: Stereo, x: readonly Float32Array[], at: number, k = 1, side = 0): void {
  const [L, R] = out, a = x[0], b = x[1] ?? x[0], first = Math.max(0, -at), n = Math.min(a.length, L.length - at), th = ((clamp(side, -1, 1) + 1) * Math.PI) / 4, l = k * Math.cos(th) * Math.SQRT2, r = k * Math.sin(th) * Math.SQRT2
  if (x.length > 1 && side) {
    // Lo que se inclina no pierde un canal: lo que se quita de un lado pasa al otro
    const cross = Math.abs(side) * 0.6, toR = side > 0 ? cross : 0, toL = side < 0 ? cross : 0
    for (let i = first; i < n; i++) { L[at + i] += l * (a[i] + toL * b[i]); R[at + i] += r * (b[i] + toR * a[i]) }
  } else for (let i = first; i < n; i++) { L[at + i] += l * a[i]; R[at + i] += r * b[i] }
}
/** Entra en `into` segundos y se va en `out`, ahí mismo. */
export function edges<T extends readonly Float32Array[]>(s: T, into = 0.002, out = 0.01): T {
  for (const x of s) { const a = Math.min(x.length, secs(into)), b = Math.min(x.length, secs(out)); for (let i = 0; i < a; i++) x[i] *= i / a; for (let i = 0; i < b; i++) x[x.length - 1 - i] *= smooth(i / b) }
  return s
}
export const loudest = (s: readonly Float32Array[]): number => { let m = 0; for (const x of s) for (let i = 0; i < x.length; i++) { const v = Math.abs(x[i]); if (v > m) m = v } return m }

// ------------------------------------------------------------------ una sala

export type Hall = {
  /** Segundos que tarda en apagarse, y cuánto más deprisa se apaga lo agudo (0 a 1). */
  readonly time: number
  readonly damp?: number
  /** Lo grande, de 0,3 (un salón) a 1,2 (una catedral), y lo que tarda en llegar el primer eco. */
  readonly size?: number
  readonly before?: number
}
const LINES = [1031, 1171, 1327, 1481, 1627, 1789, 1949, 2131, 2293, 2467, 2657, 2843, 3041, 3259, 3469, 3701]
/**
 * El eco de una sala, solo el eco: dieciséis caminos de largos que no casan, mezclados todos con todos en cada vuelta (una red de Jot), con
 * los agudos muriendo antes y la mitad de los caminos respirando un poco para que no quede un tono metálico. Entra y sale en estéreo.
 */
export function hall([L, R]: readonly Float32Array[], { time, damp = 0.55, size = 1, before = 0.018 }: Hall): Stereo {
  const n = L.length, out: Stereo = [new Float32Array(n), new Float32Array(n)], N = LINES.length, long = LINES.map((l) => Math.round(l * size * 1.15)), lines = long.map((l) => new Float32Array(l + 24))
  // Cada vuelta pierde lo justo para que a los `time` segundos queden 60 dB menos
  const gain = long.map((l) => 10 ** ((-3 * l) / (time * RATE))), soft = long.map((l) => { const hi = 10 ** ((-3 * l) / (time * (1 - 0.8 * damp) * RATE)) / 10 ** ((-3 * l) / (time * RATE)); return clamp(1 - hi, 0, 0.95) })
  const low = new Float64Array(N), v = new Float64Array(N), at = new Int32Array(N), pre = secs(before), fog = [[142, 107, 379, 277], [151, 113, 367, 293]].map((s) => s.map((x) => new Float32Array(Math.round(x * 1.09)))), step = [new Int32Array(4), new Int32Array(4)]
  // Las primeras paredes: pocos ecos sueltos, distintos a cada lado
  const near = [[0.011, 0.5], [0.0197, -0.42], [0.0293, 0.36], [0.0411, -0.3], [0.0537, 0.24], [0.0709, 0.2]].map(([t, k]) => [secs(t * (0.5 + 0.5 * size)), secs(t * 1.13 * (0.5 + 0.5 * size)), k])
  const speed = Array.from({ length: 8 }, (_, i) => (TAU * (0.31 + 0.083 * i)) / RATE), sway = new Float64Array(8)
  for (let i = 0; i < n; i++) {
    if (i % 32 === 0) for (let j = 0; j < 8; j++) sway[j] = 9 * (1 + Math.sin(speed[j] * i))
    let a = i >= pre ? L[i - pre] : 0, b = i >= pre ? R[i - pre] : 0
    for (let c = 0; c < 2; c++) { let x = c ? b : a; for (let s = 0; s < 4; s++) { const line = fog[c][s], p = step[c][s], w = line[p], y = w - 0.62 * x; line[p] = x + 0.62 * y; x = y; step[c][s] = p + 1 === line.length ? 0 : p + 1 } if (c) b = x; else a = x }
    let sum = 0
    for (let j = 0; j < N; j++) {
      const line = lines[j], m = line.length
      let y: number
      if (j & 1) { const d = sway[j >> 1], f = Math.floor(d), q = d - f; let p = at[j] + 24 - 1 - f; if (p >= m) p -= m; let o = p - 1; if (o < 0) o += m; y = line[p] * (1 - q) + line[o] * q } else { let p = at[j] + 24; if (p >= m) p -= m; y = line[p] }
      low[j] += (y - low[j]) * (1 - soft[j])
      v[j] = low[j] * gain[j]
      sum += v[j]
    }
    sum *= 2 / N
    let l = 0, r = 0
    for (let j = 0; j < N; j++) {
      const w = v[j] - sum + (j & 1 ? b : a) * (j & 2 ? -0.35 : 0.35)
      lines[j][at[j]] = w
      if (++at[j] === lines[j].length) at[j] = 0
      if (j & 1) r += (j & 4 ? -1 : 1) * v[j]
      else l += (j & 4 ? -1 : 1) * v[j]
    }
    for (const [tl, tr, k] of near) { if (i >= pre + tl) l += 0.7 * k * L[i - pre - tl]; if (i >= pre + tr) r += 0.7 * k * R[i - pre - tr] }
    out[0][i] = 0.5 * l
    out[1][i] = 0.5 * r
  }
  return out
}
