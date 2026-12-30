// Ruidos para un primer plano, hechos como lo haría quien los graba: por capas (lo que toca, lo que resuena, lo que queda) y en estéreo. Los
// sencillos están en make.ts; estos se piden igual, con sound.add { make }.

import { RATE } from "./aac.ts"
import { type Stereo, Sweep, TAU, clamp, crew, drifting, drop, edges, eq, eqBoth, grains, hall, mix, place, puff, resonate, ring, secs, silent, smooth } from "./dsp.ts"
import { playScore } from "./music.ts"
import { axe, crampon, outdoors } from "./snow.ts"
import { VOICES, mouth } from "./voices.ts"

type Ask = { readonly seconds?: number; readonly size: number; readonly pitch?: number; readonly ground?: string; readonly rnd: () => number }
type Close = {
  readonly does: string
  /** Sin ella, lo toca basics.ts: es de los que salen de cómo son las cosas. */
  readonly play?: (a: Ask) => Stereo
  /** Lo que dura si no se dice nada. Con `lasts`, no acaba solo: se repite cada tantos segundos sin que se note. */
  readonly seconds: number
  readonly lasts?: number
  /** Lo que se le puede pedir además. */
  readonly takes?: readonly ("duration" | "pitch" | "size" | "ground")[]
}
const noise = (rnd: () => number): number => 2 * rnd() - 1
/** Ruido que pasa por un filtro que se mueve: `at(t)` da [hercios, estrecho, fuerza]. */
function swept(out: Float32Array, rnd: () => number, at: (t: number) => readonly [number, number, number], low = false): void {
  const f = new Sweep()
  for (let i = 0, a = 0, step = 0; i < out.length; i++) { if (i % 32 === 0) { const [hz, q, v] = at(i / RATE); f.set(hz, q); step = (v - a) / 32 } f.tick(noise(rnd)); out[i] += a * (low ? f.low : f.band); a += step }
}
const wide = (seconds: number, make: (x: Float32Array, side: number) => void): Stereo => { const s = silent(seconds); s.forEach((x, c) => make(x, c)); return s }
const add = (a: Stereo, b: readonly Float32Array[], at = 0, k = 1, side = 0): Stereo => (place(a, b, Math.round(at * RATE), k, side), a)
/** Un tono que se apaga, por un lado. */
const chime = (s: Stereo, at: number, hz: number, t60: number, amp: number, side: number, beat = 0.0008, soft = 0.0003): void => { const a = ((side + 1) * Math.PI) / 4; ring(s[0], at * RATE, hz, t60, amp * Math.cos(a) * 1.3, 0, soft); ring(s[1], at * RATE, hz * (1 + beat), t60 * 0.97, amp * Math.sin(a) * 1.3, 0, soft) }
/** El sitio, sin que se note como eco: un cuarto pequeño. */
const inRoom = (s: Stereo, time: number, k: number, size = 0.35): Stereo => add(s, eqBoth(hall(s, { time, size, before: 0.004, damp: 0.6 }), "high", 150), 0, k)

// ------------------------------------------------------------------ líquido y hielo

/** Los tonos de un vaso respecto al primero. */
const TUMBLER = [1, 2.28, 4.12, 6.4]
/** Una burbuja: un tono que sube un poco mientras se apaga; la altura es su tamaño (Minnaert). */
const bubble = (s: Stereo, at: number, hz: number, amp: number, side: number, rnd: () => number, slow = 1): void => { const x = new Float32Array(secs(slow * Math.min(0.5, 50 / hz) + 0.02)); drop(x, 0, hz * 1.28, slow * Math.min(0.42, 42 / hz), amp, -0.22, slow * 9 / hz, slow * 0.9 / hz); place(s, [x], at, 0.7 + 0.3 * rnd(), side) }
/** Líquido que salta. Con más `duration` el tiempo se estira: las gotas suenan más grandes y más lentas, pero el aire sigue siendo fino. */
function splash({ seconds = 0.9, rnd }: Ask): Stereo {
  const k = Math.max(1, seconds / 0.9), s = silent(seconds + 0.5), breath = drifting(9 / k, rnd)
  s.forEach((x, c) => {
    swept(x, rnd, (t) => { const u = t / k; return [2600 * Math.exp(-u / 0.35) + 900, 0.6, 0.75 * smooth(u / 0.012) * Math.exp(-u / 0.17) * (0.6 + 0.8 * breath(t))] })
    swept(x, rnd, (t) => { const u = t / k; return [6800 - 2500 * smooth(u / 0.6), 0.7, 0.32 * smooth(u / 0.05) * Math.exp(-u / 0.3) * (0.5 + breath(t + c))] })
    drop(x, 0, 150 / k ** 0.4, 0.12 * k ** 0.7, 0.55, 1.2, 0.03 * k ** 0.5, 0.003)
  })
  for (let i = 0; i < 150; i++) { const u = rnd() ** 1.7, at = secs(0.015 * k + u * seconds * 0.95), hz = (260 + 2600 * rnd() ** 1.8) / k ** 0.5; bubble(s, at, hz, 0.34 * (1 - 0.8 * u) * (0.25 + 0.75 * rnd()) * (600 / (600 + hz)) ** 0.4, 1.5 * (rnd() - 0.5), rnd, k ** 0.6) }
  return edges(inRoom(s, 0.4, 0.12), 0.001, 0.25)
}
function ice({ seconds = 1.5, rnd }: Ask): Stereo {
  const s = silent(seconds + 0.5), at = [0]
  while (at.at(-1)! < seconds * 0.8) at.push(at.at(-1)! + (rnd() < 0.45 ? 0.03 + 0.05 * rnd() : 0.12 + 0.2 * rnd()))
  at.forEach((t, i) => {
    const amp = (0.45 + 0.55 * rnd()) * (1 - 0.55 * (t / seconds)), side = 0.7 * (rnd() - 0.5), hz = 1650 * (0.9 + 0.35 * rnd()), cube = 620 + 500 * rnd()
    // El cubo da en el vaso lleno: el vidrio canta, pero la cerveza lo calla pronto; el cubo es un toc sordo
    TUMBLER.forEach((r, j) => chime(s, t, hz * r, (0.3 + 0.16 * rnd()) / (1 + 0.6 * j), (0.4 * amp) / (1 + 0.75 * j), side))
    for (const r of [1, 2.7, 4.4]) chime(s, t, cube * r, 0.028, (0.4 * amp) / r, side)
    for (const x of s) puff(x, t * RATE, 6200, 0.0014, 0.35 * amp, rnd, 0.8, 0.0001)
    if (i % 2) bubble(s, secs(t + 0.02), 420 + 500 * rnd(), 0.12, side, rnd)
  })
  return edges(inRoom(eqBoth(s, "high", 220), 0.35, 0.12), 0.0002, 0.3)
}
/** Un trago como los de los anuncios: sorbo, dos «glup» y el suspiro. */
function gulp({ rnd }: Ask): Stereo {
  const s = silent(2.5), x = new Float32Array(s[0].length), flap = drifting(34, rnd)
  swept(x, rnd, (t) => [1500 + 900 * smooth(t / 0.3), 1.6, 0.5 * smooth(t / 0.04) * (1 - smooth((t - 0.3) / 0.08)) * (0.15 + 1.5 * flap(t) ** 2)])
  for (let i = 0; i < 16; i++) bubble(s, secs(0.03 + 0.32 * rnd()), 600 + 1300 * rnd(), 0.13 * rnd(), 0.3 * (rnd() - 0.5), rnd)
  // La garganta: se cierra (toc), y el trago baja: un tono hueco que cae y vuelve a subir
  for (const at of [0.5, 0.92]) {
    const v = at > 0.8 ? 0.85 : 1, from = secs(at)
    puff(x, from, 850, 0.004, 0.6 * v, rnd, 1.4)
    for (let i = 0, p = 0, q = 0, n = secs(0.17); i < n; i++) { const u = i / n, hz = 185 + 330 * Math.exp(-((u / 0.2) ** 2)) + 150 * u ** 3, e = Math.sin(Math.PI * u ** 0.6) ** 1.5; x[from + i] += v * e * (0.75 * Math.sin(p) + 0.25 * Math.sin(2 * p + 0.5) + 0.12 * Math.sin(q)); p += (TAU * hz) / RATE; q += (TAU * 2.9 * hz) / RATE }
    drop(x, from + secs(0.05), 88, 0.1, 0.45 * v, 0.5, 0.02, 0.004)
    puff(x, from + secs(0.15), 1900, 0.007, 0.2 * v, rnd, 1.2)
  }
  // «Aaah»: aire con la boca abierta, casi sin voz
  const air = silent(0.95), e = (t: number): number => smooth(t / 0.09) * Math.exp(-Math.max(0, t - 0.15) / 0.24)
  for (const y of air) for (let i = 0; i < y.length; i++) y[i] = 0.24 * e(i / RATE) * noise(rnd)
  const voice = crew({ hz: 205, players: 1, detune: 0, wide: 0, seconds: 0.95, env: (t) => 0.12 * e(t), late: 0, vibrato: [4, 10, 0.2], scoop: [-3, 0.5] }, rnd)
  add(air, voice)
  add(s, eqBoth(mouth(air, "ah", 0.9), "low", 6500), 1.42, 2.6)
  return edges(inRoom(add(s, [x]), 0.3, 0.1), 0.001, 0.15)
}
const fizz = ({ seconds = 5, rnd }: Ask): Stereo => {
  const s = wide(seconds, (x) => { const a = drifting(0.4, rnd); swept(x, rnd, (t) => [8200, 0.5, 0.1 + 0.05 * a(t)]); grains(0, x.length, 420, rnd, (at) => puff(x, at, 5000 + 8000 * rnd(), 0.0006, 0.5 * rnd() ** 3, rnd, 1.4, 0.0001)) })
  grains(0, s[0].length, 22, rnd, (at) => bubble(s, at, 1400 + 2600 * rnd(), 0.05 * rnd(), rnd() - 0.5, rnd))
  return eqBoth(s, "high", 900)
}
/** La fruta: la piel cede, la carne cruje mojada y salta el zumo. */
function squish({ rnd }: Ask): Stereo {
  const s = wide(0.9, (x) => { puff(x, 0, 2700, 0.003, 0.9, rnd, 0.9); swept(x, rnd, (t) => [650 + 2400 * Math.exp(-t / 0.05), 1.3, 0.8 * smooth(t / 0.006) * Math.exp(-t / 0.06)]); grains(0, secs(0.12), 260, rnd, (at) => puff(x, at, 1100 + 2600 * rnd(), 0.0022, 0.7 * rnd() * (1 - at / secs(0.14)), rnd, 1.8)); drop(x, 0, 120, 0.09, 0.6, 1, 0.02, 0.002) })
  for (let i = 0; i < 34; i++) { const u = rnd() ** 1.6; bubble(s, secs(0.03 + 0.5 * u), 500 + 1900 * rnd(), 0.22 * (1 - u) * rnd(), 1.2 * (rnd() - 0.5), rnd) }
  return edges(inRoom(s, 0.35, 0.1), 0.0002, 0.15)
}

// ------------------------------------------------------------------ tela y sofá

function rustle({ seconds = 0.8, rnd }: Ask): Stereo {
  const many = Math.max(2, Math.round(seconds / 0.24)), strokes = Array.from({ length: many }, (_, i) => [(seconds * (i + 0.15 + 0.5 * rnd())) / many, 0.05 + 0.08 * rnd(), 0.5 + 0.5 * rnd()]), move = (t: number): number => strokes.reduce((m, [at, w, k]) => m + k * Math.exp(-(((t - at) / w) ** 2)), 0)
  return edges(wide(seconds, (x) => {
    const weave = drifting(47, rnd), fold = drifting(13, rnd)
    // Fibras que se enganchan y se sueltan: mil roces pequeños, más agudos cuanto más deprisa se mueve
    swept(x, rnd, (t) => { const v = move(t); return [900 + 2300 * v, 0.55, 0.42 * v * (0.35 + 1.1 * weave(t) * fold(t))] })
    swept(x, rnd, (t) => { const v = move(t); return [5200, 0.6, 0.14 * v ** 1.6 * (0.3 + weave(t))] })
    swept(x, rnd, (t) => [230, 0.7, 0.3 * move(t) * fold(t)])
    grains(0, x.length, 150, rnd, (at) => puff(x, at, 1500 + 3500 * rnd(), 0.0018, 0.3 * rnd() * move(at / RATE), rnd, 1.6))
  }), 0.01, 0.06)
}
/** Cuero que se tensa: se pega y se suelta, deprisa y a trompicones. */
function creak(s: Stereo, at: number, long: number, hz: number, amp: number, side: number, rnd: () => number): void {
  const x = new Float32Array(secs(long + 0.12)), y = new Float32Array(x.length), rate = drifting(3.1, rnd)
  for (let t = 0; t < long; ) { const u = t / long, e = Math.sin(Math.PI * u ** 0.7); puff(x, t * RATE, 1300, 0.0011, e * (0.5 + 0.5 * rnd()), rnd, 0.7, 0.0001); t += (1 / (hz * (0.65 + 0.8 * rate(t)))) * (0.86 + 0.28 * rnd()) }
  resonate(y, x, [[430, 0.03, 0.9], [880, 0.025, 1.1], [1650, 0.018, 0.9], [2700, 0.012, 0.5]])
  place(s, [y], secs(at), amp, side)
}
function sofa({ rnd }: Ask): Stereo {
  const s = wide(2, (x, c) => {
    // El cuerpo cae, el cojín suelta el aire por las costuras y el armazón lo nota
    drop(x, 0.012 * RATE, 58, 0.24, 1, 0.7, 0.03, 0.006)
    drop(x, 0.02 * RATE, 104, 0.12, 0.4, 0.4, 0.03, 0.004)
    puff(x, 0, 300, 0.035, 0.9, rnd, 0.6, 0.003)
    swept(x, rnd, (t) => [1500 * Math.exp(-t / 0.3) + 420, 0.6, 0.42 * smooth((t - 0.03) / 0.05) * Math.exp(-Math.max(0, t - 0.06) / 0.2)])
    swept(x, rnd, (t) => [4200, 0.6, 0.06 * smooth((t - 0.05) / 0.05) * Math.exp(-Math.max(0, t - 0.1) / 0.26)])
    for (const [hz, a] of [[172, 0.07], [263, 0.05], [391, 0.035]]) ring(x, 0.05 * RATE, hz * (1 + 0.004 * c), 0.45, a, 0, 0.01)
  })
  creak(s, 0.02, 0.34, 95, 1.3, -0.3, rnd)
  creak(s, 0.5, 0.42, 62, 0.75, 0.35, rnd)
  creak(s, 1.15, 0.3, 48, 0.4, -0.15, rnd)
  return edges(inRoom(s, 0.35, 0.1), 0.001, 0.3)
}

// ------------------------------------------------------------------ la tele y la electricidad

/** La red eléctrica: 50 hercios que se oyen como 100 y todos sus múltiplos. */
const mains = (t: number, bite: number): number => { const p = TAU * 50 * t; return 0.35 * Math.sin(p) + 0.8 * Math.sin(2 * p) + 0.45 * Math.sin(4 * p + 0.7) + bite * (0.5 * Math.sin(6 * p + 1.1) + 0.4 * Math.sin(8 * p + 2) + 0.35 * Math.sin(12 * p) + 0.3 * Math.sin(16 * p + 0.3) + 0.22 * Math.sin(24 * p + 1.4)) }
const buzz = ({ seconds = 5, rnd }: Ask): Stereo => wide(seconds, (x) => {
  const a = drifting(0.5, rnd), b = drifting(4.3, rnd), f = new Sweep().set(5200, 0.7)
  for (let i = 0; i < x.length; i++) { const t = i / RATE, w = i % 16 ? 0 : 1, gate = Math.max(0, Math.sin(TAU * 100 * t)) ** 6; if (w) f.set(4200 + 2600 * b(t), 0.7); f.tick(noise(rnd)); x[i] = 0.5 * mains(t, 0.35 + 0.5 * a(t)) + 0.5 * f.band * gate * (0.3 + b(t)) }
})
/** Un chispazo: descargas pegadas unas a otras, al compás de la red, y el siseo que dejan. */
function spark(s: Stereo, at: number, long: number, amp: number, side: number, rnd: () => number): void {
  const x = new Float32Array(secs(long + 0.25))
  for (let t = 0; t < long; t += rnd() < 0.7 ? 0.01 * (0.9 + 0.2 * rnd()) : 0.002 + 0.004 * rnd()) { const k = (1 - (0.7 * t) / long) * (0.3 + 0.7 * rnd()); puff(x, t * RATE, 3000 + 6000 * rnd(), 0.0009 + 0.0016 * rnd(), k, rnd, 0.6, 0.00005); puff(x, t * RATE, 1100, 0.002, 0.5 * k, rnd, 0.8, 0.0001) }
  puff(x, 0, 420, 0.006, 0.5, rnd)
  puff(x, long * RATE * 0.4, 7600, 0.05, 0.13, rnd, 0.6, 0.02)
  place(s, [x], at, amp, side)
}
const sparks = ({ seconds = 5, rnd }: Ask): Stereo => {
  const s = silent(seconds)
  for (let t = 0.05; t < seconds; ) { const big = rnd() < 0.35; spark(s, secs(t), big ? 0.12 + 0.2 * rnd() : 0.015 + 0.05 * rnd(), big ? 1 : 0.3 + 0.4 * rnd(), 1.3 * (rnd() - 0.5), rnd); t += rnd() < 0.55 ? 0.05 + 0.14 * rnd() : 0.35 + 0.8 * rnd() }
  return inRoom(s, 0.4, 0.14)
}
/** Un tubo que se apaga: el relé, la imagen que se encoge en un punto, el silbido de la línea que cae y la estática del cristal. */
function tvoff({ rnd }: Ask): Stereo {
  const s = wide(1.5, (x) => {
    puff(x, 0, 2100, 0.003, 0.9, rnd, 1); puff(x, 0.012 * RATE, 1400, 0.003, 0.5, rnd, 1.1)
    drop(x, 0.01 * RATE, 66, 0.3, 0.9, 1.1, 0.035, 0.003)
    for (let i = 0, p = 0, q = 0; i < x.length; i++) { const t = i / RATE - 0.015; if (t < 0) continue; x[i] += 0.34 * Math.exp(-t / 0.055) * Math.sin(p) + 0.03 * Math.exp(-t / 0.2) * Math.sin(q); p += (TAU * (90 + 2600 * Math.exp(-t / 0.035))) / RATE; q += (TAU * 15625 * 2 ** (-2.4 * smooth(t / 0.6))) / RATE }
    grains(secs(0.05), secs(1.2), 90, rnd, (at) => puff(x, at, 5500 + 6500 * rnd(), 0.0007, 0.3 * rnd() ** 2 * Math.exp(-at / RATE / 0.35), rnd, 1.2, 0.00005))
    swept(x, rnd, (t) => [7000, 0.5, 0.06 * smooth(t / 0.03) * Math.exp(-t / 0.28)])
  })
  return edges(inRoom(s, 0.35, 0.12), 0.0001, 0.3)
}
const statics = ({ seconds = 5, rnd }: Ask): Stereo => { const s = wide(seconds, (x) => { const a = drifting(6, rnd); for (let i = 0; i < x.length; i++) x[i] = noise(rnd) * (0.9 + 0.2 * a(i / RATE)) + 0.12 * mains(i / RATE, 0.6) }); return eqBoth(eqBoth(eqBoth(s, "high", 180), "low", 9000), "peak", 2600, 0.8, 4) }

// ------------------------------------------------------------------ el sitio

/** Una gaviota: «kiau», varias veces y cada vez con menos ganas. */
function gull(s: Stereo, at: number, amp: number, side: number, rnd: () => number): void {
  const many = 2 + Math.floor(4 * rnd()), base = 880 * (0.85 + 0.35 * rnd()), x = new Float32Array(secs(many * 0.5 + 0.6))
  for (let c = 0, t = 0; c < many; c++) {
    const long = (c ? 0.24 : 0.42) * (0.85 + 0.3 * rnd()), n = secs(long), from = secs(t), tired = 1 - 0.09 * c, rough = drifting(70, rnd)
    for (let i = 0, p = 0; i < n; i++) { const u = i / n, hz = base * tired * (0.78 + 0.62 * Math.sin(Math.PI * Math.min(1, u * 1.15) ** 0.55) ** 1.4), e = Math.sin(Math.PI * u ** 0.6) ** 0.9 * tired; let v = 0; for (let h = 1; h < 9 && h * hz < 9000; h++) v += Math.sin(h * p) / (1 + ((h * hz - 2700) / 1300) ** 2); x[from + i] += e * v * (0.72 + 0.5 * rough(i / RATE)); p += (TAU * hz) / RATE }
    t += long + 0.05 + 0.09 * rnd()
  }
  eq(eq(x, "high", 700), "low", 5200)
  place(s, [x], at, amp, side)
}
const gulls = ({ seconds = 14, rnd }: Ask): Stereo => {
  const s = silent(seconds)
  let t = 0.1
  do gull(s, secs(t), 0.25 + 0.75 * rnd() ** 2, 1.8 * (rnd() - 0.5), rnd)
  while ((t += 1.6 + 4.2 * rnd()) < seconds - 1.5)
  // Lejos y al aire libre: poco eco, largo y sordo
  const far = hall(s, { time: 2.2, size: 1.2, before: 0.06, damp: 0.9 })
  for (let c = 0; c < 2; c++) for (let i = 0; i < s[c].length; i++) s[c][i] = 0.8 * s[c][i] + 0.5 * far[c][i]
  return s
}
/** El puerto de noche: agua que lame el muelle, algún cabo que cruje y una driza que tintinea en un mástil. */
const harbor = ({ seconds = 5, rnd }: Ask): Stereo => {
  const s = wide(seconds, (x, c) => { const swell = drifting(0.21, rnd), lap = drifting(0.9, rnd); swept(x, rnd, (t) => { const v = swell(t) ** 1.5; return [240 + 460 * v, 0.5, 0.5 * (0.18 + v) * (0.4 + 0.9 * lap(t + c))] }); swept(x, rnd, (t) => [1900 + 900 * lap(t), 0.5, 0.08 * swell(t) ** 2 * (0.3 + lap(t))]) })
  for (let t = 0.3; t < seconds; t += 0.9 + 1.7 * rnd()) { const n = 5 + Math.floor(9 * rnd()), side = 1.5 * (rnd() - 0.5); for (let i = 0; i < n; i++) bubble(s, secs(t + 0.55 * rnd()), 180 + 520 * rnd() ** 1.6, 0.36 * rnd(), clamp(side + 0.4 * (rnd() - 0.5), -1, 1), rnd, 1.6) }
  for (let t = 2 + 2 * rnd(); t < seconds - 1; t += 5 + 5 * rnd()) creak(s, t, 0.6 + 0.4 * rnd(), 24, 0.25, 1.4 * (rnd() - 0.5), rnd)
  for (let t = 1 + 3 * rnd(); t < seconds - 0.5; t += 2.5 + 5 * rnd()) { const side = 0.7, hz = 2280; for (const d of [0, 0.19 + 0.05 * rnd()]) for (const [r, a] of [[1, 1], [2.71, 0.4], [5.1, 0.15]]) chime(s, t + d, hz * r, 0.6 / r, 0.028 * a * (d ? 0.6 : 1), side) }
  return s
}
/** Lluvia fina en un cristal: la de fuera, lejos, y las gotas que dan en el vidrio, una a una. */
const drizzle = ({ seconds = 5, rnd }: Ask): Stereo => {
  const s = wide(seconds, (x) => { const a = drifting(0.17, rnd); swept(x, rnd, (t) => [6200, 0.45, 0.062 + 0.025 * a(t)]); swept(x, rnd, (t) => [1500, 0.4, 0.028 + 0.012 * a(t)]); swept(x, rnd, () => [320, 0.5, 0.03]) })
  grains(0, s[0].length, 58, rnd, (at) => {
    const v = 0.1 + 0.9 * rnd() ** 3, side = 1.8 * (rnd() - 0.5), x = new Float32Array(secs(0.05)), pane = 640 + 900 * rnd()
    puff(x, 0, 2600 + 5200 * rnd(), 0.001, 0.75 * v, rnd, 0.9, 0.0001)
    ring(x, 0, pane, 0.012, 0.1 * v, 0, 0.0006)
    ring(x, 0, pane * 2.6, 0.009, 0.07 * v, 0, 0.0003)
    place(s, [x], at, 1, side)
  })
  return s
}

// ------------------------------------------------------------------ gente

/** La garganta: el aire sale poco a poco y se cierra de golpe (Rosenberg). De ese portazo salen los armónicos. */
const glottis = (p: number): number => { if (p >= 0.6) return 0; const x = p / 0.6; return 1.6 * (2 * x - 3 * x * x) }
/** Alguien que habla sin decir nada: sílabas con su entonación. `join`: lo que tarda en volver a hablar. */
function babble(out: Stereo, rnd: () => number, amp: number): void {
  const man = rnd() < 0.5, base = man ? 95 + 50 * rnd() : 175 + 70 * rnd(), side = 1.8 * (rnd() - 0.5), n = out[0].length, x = new Float32Array(n), f = [new Sweep(), new Sweep(), new Sweep()], rate = 4 + 1.8 * rnd(), k = man ? 1 : 1.17
  let phase = rnd(), hz = base, goal = base, e = 0, want = 0, F1 = 500, F2 = 1500, g1 = 500, g2 = 1500, next = 0, phrase = rnd() * 2, talk = rnd() < 0.6
  for (let i = 0; i < n; i++) {
    const t = i / RATE
    if (t > phrase) { talk = !talk; phrase = t + (talk ? 1 + 2.4 * rnd() : 0.5 + 1.8 * rnd()) }
    if (t > next) { const open = rnd() < 0.62; want = talk && open ? 0.5 + 0.5 * rnd() : 0; if (open) { g1 = k * (300 + 480 * rnd()); g2 = k * (850 + 1300 * rnd()); goal = base * (0.85 + 0.45 * rnd()) } next = t + (open ? 0.6 : 0.35) / rate * (0.7 + 0.6 * rnd()) }
    if (i % 32 === 0) { e += (want - e) * 0.045; hz += (goal - hz) * 0.02; F1 += (g1 - F1) * 0.04; F2 += (g2 - F2) * 0.04; f[0].set(F1, 6); f[1].set(F2, 9); f[2].set(k * 2600, 8) }
    phase += hz / RATE
    if (phase >= 1) phase -= 1
    const y = e * (glottis(phase) + 0.1 * noise(rnd))
    for (const q of f) q.tick(y)
    x[i] = f[0].band + 1.1 * f[1].band + 0.7 * f[2].band
  }
  place(out, [x], 0, amp, side)
}
const audience = ({ seconds = 5, rnd }: Ask): Stereo => {
  const s = silent(seconds)
  for (let i = 0; i < 26; i++) babble(s, rnd, 0.3 + 0.7 * rnd() ** 2)
  s.forEach((x) => { const a = drifting(0.2, rnd); swept(x, rnd, (t) => [480, 0.5, 0.06 + 0.04 * a(t)]) })
  return inRoom(s, 1.1, 0.75, 0.8)
}
function applause({ seconds = 3.5, rnd }: Ask): Stereo {
  const s = silent(seconds + 0.4)
  for (let p = 0; p < 75; p++) {
    // Cada uno con sus manos, su ritmo, su sitio y su momento de empezar y de cansarse
    const hz = 850 + 1500 * rnd(), rate = 3.3 + 1.9 * rnd(), side = 1.9 * (rnd() - 0.5), near = 0.15 + 0.85 * rnd() ** 3, on = 0.05 + 0.5 * rnd() ** 1.6, off = seconds * (0.62 + 0.4 * rnd()), long = 0.0028 + 0.004 * rnd()
    for (let t = on; t < off; t += (1 / rate) * (0.93 + 0.14 * rnd())) { const x = new Float32Array(secs(long * 7)); puff(x, 0, hz * (0.95 + 0.1 * rnd()), long, near * (0.7 + 0.3 * rnd()) * Math.min(1, (off - t) / (0.25 * seconds) + 0.25), rnd, 1.3, 0.0002); place(s, [x], secs(t), 1, side) }
  }
  return edges(inRoom(eqBoth(s, "high", 260), 1, 0.4, 0.8), 0.01, 0.35)
}
/** Todos a la vez con la misma vocal, cada uno a su altura: `tune(t)` son los semitonos que sube o baja la entonación. */
function shout(rnd: () => number, many: number, seconds: number, vowel: string, env: (t: number) => number, tune: (t: number) => number, ragged = 0.17, room = 0.45): Stereo {
  // Todos dicen lo mismo: basta una boca para ellos y otra para ellas
  const men = silent(seconds + 0.3), women = silent(seconds + 0.3)
  for (let p = 0; p < many; p++) {
    const man = rnd() < 0.55, hz = man ? 125 + 75 * rnd() : 230 + 130 * rnd(), x = new Float32Array(men[0].length), late = 0.02 + ragged * rnd() ** 1.5, own = 0.7 + 0.6 * rnd(), stay = 0.85 + 0.25 * rnd(), shake = drifting(5, rnd)
    for (let i = 0, ph = rnd(), e = 0, rise = 0, dt = 0; i < x.length; i++) { if (i % 32 === 0) { const t = i / RATE - late; rise = ((t < 0 ? 0 : env(t / stay)) - e) / 32; dt = (hz * 2 ** ((own * tune(Math.max(0, t) / stay) + 0.7 * (shake(t) - 0.5)) / 12)) / RATE } e += rise; ph += dt; if (ph >= 1) ph -= 1; if (e > 1e-6) x[i] = e * (glottis(ph) + 0.09 * noise(rnd)) }
    place(man ? men : women, [x], 0, 0.4 + 0.6 * rnd(), 1.8 * (rnd() - 0.5))
  }
  const s = add(mouth(men, vowel, 0.1), mouth(women, vowel, 0.95))
  return edges(room ? inRoom(s, 1, room, 0.8) : s, 0.005, 0.3)
}
const ohh = ({ seconds = 1.7, rnd }: Ask): Stereo => shout(rnd, 34, seconds, "oh", (t) => smooth(t / 0.13) * (1 - smooth((t - 0.5 * seconds) / (0.5 * seconds))), (t) => 5 * smooth(t / (0.28 * seconds)) - 9 * smooth((t - 0.3 * seconds) / (0.7 * seconds)))
const cheer = ({ seconds = 2.4, rnd }: Ask): Stereo => { const s = shout(rnd, 34, seconds, "ah", (t) => smooth(t / 0.09) * (1 - smooth((t - 0.45 * seconds) / (0.55 * seconds))), (t) => 8 * smooth(t / 0.25) - 4 * smooth((t - 0.5 * seconds) / (0.5 * seconds))); return add(s, applause({ seconds: seconds - 0.2, size: 1, rnd }), 0.15, 0.35) }
/** Risas enlatadas: cada uno con su ja, ja, ja. */
function laugh({ seconds = 2.4, rnd }: Ask): Stereo {
  const s = silent(seconds + 0.3)
  for (let k = 0; k < 6; k++) {
    const rate = 4.2 + 1.7 * rnd(), a = rnd(), u = (t: number): number => (t * rate + a) % 1, vowel = rnd() < 0.7 ? "ah" : "oh"
    add(s, shout(rnd, 4, seconds, vowel, (t) => smooth(t / 0.12) * (1 - smooth((t - 0.35 * seconds) / (0.65 * seconds))) * Math.max(0, Math.sin(Math.PI * Math.min(1, u(t) / 0.55))) ** 1.4, (t) => 7 - 8 * (t / seconds) - 4 * u(t), 0.02, 0), 0, 0.6)
  }
  return inRoom(s, 0.8, 0.25, 0.7)
}
/** La sintonía de un concurso de los baratos: organillo, trompetas de plástico, bajo que camina y un «chan, chan» al final. */
export const JINGLE = {
  tempo: 152, meter: "4/4", human: 0.15, room: 0.12, parts: [
    { play: "trumpet", step: 0.5, gain: 1, notes: "f g4' c5' e5' g5:1 e5' g5:1 | a5' g5' f5' a5:1.5 -:1 | g5' e5' c5' e5:1 d5' b4:1 | c5' -  g4' b4' ff c5:1! c6:1!'" },
    { play: "organ", step: 0.5, notes: "mf (- C@4')x4 | (- F@4')x4 | (- C@4')x2 (- G@4')x2 | C@4' - G7@4' - f C@4:1! C@5:1!'" },
    { play: "bass", notes: "f c2 g2 e2 g2 | f2 c3 a2 f2 | c2 e2 g2 g1 | c2 g2 c2 c2'" },
    { play: "kick", notes: "mf x - x - | x - x - | x - x - | x - f x x" }, { play: "snare", notes: "mf - x - x | - x - x | - x - x:1/2 x:1/2 | x:1~ - f x! x!" }, { play: "hat", step: 0.5, notes: "mp x x x x x x x x | x x x x x x x x | x x x x x x x x | x x x x k:1 k:1" },
    { play: "glock", step: 0.5, gain: 2, notes: "mf -:4 | - c7 a6 f6 -:2 | -:4 | -:2 f c7:1 c7:1" }, { play: "cymbal", bar: 4, gain: -4, notes: "-:2 f x k" },
  ],
}
const jingle = (): Stereo => { const s = playScore(JINGLE).channels; return [s[0].slice(), s[1].slice()] }

// ------------------------------------------------------------------ montaña

/** Viento de arista: aire a chorros, sin silbar. Cada franja lleva su propio temblor, y los agudos entran con cada racha. Lo grave empuja a los dos oídos a la vez; el siseo se hace en cada oreja, y no se parecen. */
function gale({ seconds = 5, rnd }: Ask): Stereo {
  const n = secs(seconds), common = new Float32Array(n), gust = drifting(0.11, rnd), burst = drifting(0.37, rnd), force = (t: number): number => 0.35 + 0.65 * gust(t) * (0.55 + 0.45 * burst(t))
  const blow = (x: Float32Array, [a, b, c, d, e]: readonly number[]): void => {
    const shake = drifting(3.7, rnd), roll = drifting(1.3, rnd), fine = drifting(8.3, rnd)
    swept(x, rnd, (t) => { const f = force(t); return [70 + 90 * f, 0.6, 1.7 * a * f * (0.45 + 1.1 * shake(t))] })
    swept(x, rnd, (t) => { const f = force(t); return [190 + 220 * f, 0.7, 1.1 * b * f * (0.5 + 0.9 * roll(t) * (0.6 + 0.8 * fine(t)))] })
    swept(x, rnd, (t) => { const f = force(t); return [480 + 620 * f, 0.6, 0.75 * c * f ** 1.2 * (0.6 + 0.7 * roll(t + 3))] })
    swept(x, rnd, (t) => { const f = force(t); return [1900 + 1500 * f, 0.5, 0.36 * d * f ** 1.6 * (0.7 + 0.5 * roll(t + 7))] })
    swept(x, rnd, (t) => { const f = force(t - 0.15); return [7000, 0.45, 0.2 * e * f ** 2 * (0.75 + 0.4 * shake(t + 5))] })
  }
  blow(common, [0.67, 0.67, 0.62, 0.36, 0.15])
  return eqBoth(wide(seconds, (x) => { blow(x, [0.74, 0.74, 0.78, 0.93, 0.99]); for (let i = 0; i < n; i++) x[i] += common[i] }), "high", 28)
}
/** El aire por la garganta y la boca: un soplo que arranca, titubea y se va, sin llegar a silbar. `tubes`: por dónde pasa, [veces `pitch`, estrecho, cuánto]. */
function breath(seconds: number, pitch: number, tubes: readonly (readonly [number, number, number])[], top: number, rise: number, shape: (u: number) => number, rnd: () => number): Stereo {
  const x = new Float32Array(secs(seconds)), rough = drifting(13, rnd), flow = drifting(4.3, rnd), own = 0.95 + 0.1 * rnd()
  for (const [k, q, a] of tubes) { const f = k * own * (0.95 + 0.1 * rnd()), part = drifting(9, rnd), b = a * (0.75 + 0.5 * rnd()); swept(x, rnd, (t) => { const u = clamp(t / seconds, 0, 1); return [pitch * f * (1 + rise * (u - 0.5) + 0.05 * (flow(t) - 0.5)), q, b * shape(u) * (0.75 + 0.2 * rough(t) + 0.2 * part(t))] }) }
  for (const q of [0.55, 1.3]) eq(x, "low", pitch * top, q)
  // Por encima queda solo el siseo del aire en los dientes, muy por debajo
  swept(x, rnd, (t) => [4300, 0.5, 0.045 * shape(clamp(t / seconds, 0, 1)) * (0.7 + 0.5 * flow(t))])
  return edges([x, x.slice()], 0.015, 0.04)
}
/** Coger aire por la boca, con esfuerzo: el hueco estrecho de los labios y, debajo, la garganta. */
const inhale = ({ seconds = 0.6, pitch = 1650, rnd }: Ask): Stereo => { const peak = 0.3 + 0.2 * rnd(); return breath(seconds, pitch, [[1, 7.5, 0.85], [0.88, 2, 0.4], [0.36, 1.3, 0.55], [1.8, 1.2, 0.1]], 1.16, 0.06, (u) => smooth(u / peak) * smooth((1 - u) / 0.45), rnd) }
/** Y soltarlo: más ancho, más grave y con la garganta abierta; sale de golpe y se va quedando. */
const exhale = ({ seconds = 0.5, pitch = 1050, rnd }: Ask): Stereo => { const peak = 0.16 + 0.16 * rnd(); return breath(seconds + 0.1, pitch, [[0.5, 1.2, 0.6], [0.95, 1.3, 0.7], [1.4, 2.6, 0.55], [2.4, 1, 0.12]], 1.6, -0.12, (u) => (u < peak ? smooth(u / peak) : Math.exp((-1.3 * (u - peak)) / (1 - peak)) * smooth((1 - u) / 0.4)), rnd) }
/** Una chaqueta de montaña que roza: tela dura, fina y encerada. Un siseo que va y viene, blando, con el gránulo del tejido pero sin nada que salte. */
function nylon({ seconds = 0.5, rnd }: Ask): Stereo {
  const many = Math.max(1, Math.round(seconds / 0.26)), strokes = Array.from({ length: many }, (_, i) => [(seconds * (i + 0.35 + 0.3 * rnd())) / many, 0.09 + 0.05 * rnd(), 0.6 + 0.4 * rnd()]), move = (t: number): number => strokes.reduce((m, [at, w, k]) => m + k * Math.exp(-(((t - at) / w) ** 2)), 0) * smooth(t / 0.05) * smooth((seconds - t) / 0.08)
  const x = new Float32Array(secs(seconds + 0.25)), weave = drifting(47, rnd), fold = drifting(11, rnd)
  swept(x, rnd, (t) => { const v = move(t); return [2100 + 1700 * v, 0.6, 0.4 * v * (0.6 + 0.35 * weave(t) + 0.4 * fold(t))] })
  swept(x, rnd, (t) => [900, 0.7, 0.16 * move(t) * (0.6 + 0.5 * fold(t))])
  grains(0, secs(seconds), 2600, rnd, (at) => puff(x, at, 1500 + 2600 * rnd(), 0.0009, 0.09 * (0.4 + 0.6 * rnd()) * move(at / RATE), rnd, 1.2, 0.0002))
  const s: Stereo = [x, eq(x.slice(), "highshelf", 3000, 0.7, -2)]
  return edges(outdoors(eqBoth(eqBoth(s, "low", 6500, 0.6), "high", 350)), 0.01, 0.06)
}

// ------------------------------------------------------------------ los de tráiler, sueltos

const trailer = (name: string, long: number) => ({ seconds = long, pitch, rnd }: Ask): Stereo => VOICES[name].play({ hz: pitch ?? VOICES[name].hz!, long: seconds, v0: 0.95, v1: 0.95 }, rnd)
/** Un corazón: dos golpes sordos, el segundo más corto. */
const heart = ({ rnd }: Ask): Stereo => wide(0.62, (x) => { for (const [at, v, hz] of [[0, 1, 47], [0.27, 0.7, 56]]) { drop(x, at * RATE, hz, 0.2, v, 0.7, 0.025, 0.006); puff(x, at * RATE, 190, 0.012, 0.35 * v, rnd, 0.8, 0.003) } })

export const CLOSE: { readonly [name: string]: Close } = {
  unsheathe: { does: "una espada que sale de su vaina y queda cantando", seconds: 1, takes: ["duration"] },
  slash: { does: "un tajo: el aire, el silbido del filo y el acero; `duration`, lo que tarda en pasar", seconds: 0.6, takes: ["duration"] },
  glass: { does: "un vaso que se parte limpio, y las esquirlas que tintinean", seconds: 2, takes: ["pitch"] },
  splash: { does: "líquido que salta; con `duration` de 2 o 3, a cámara lenta", play: splash, seconds: 0.9, takes: ["duration"] },
  ice: { does: "cubitos de hielo en un vaso lleno", play: ice, seconds: 1.5, takes: ["duration"] },
  gulp: { does: "un trago: sorbo, glup, glup y suspiro", play: gulp, seconds: 2.4 },
  fizz: { does: "la espuma de una cerveza", play: fizz, seconds: 5, lasts: 12 },
  squish: { does: "una fruta que se abre, jugosa", play: squish, seconds: 0.9 },
  rustle: { does: "ropa que se mueve", play: rustle, seconds: 0.8, takes: ["duration"] },
  sofa: { does: "alguien que se deja caer en un sofá de cuero", play: sofa, seconds: 2 },
  buzz: { does: "zumbido eléctrico", play: buzz, seconds: 5, lasts: 12 },
  sparks: { does: "chisporroteo eléctrico", play: sparks, seconds: 5, lasts: 14 },
  tvoff: { does: "una tele de tubo que se apaga", play: tvoff, seconds: 1.5 },
  static: { does: "una tele sin señal", play: statics, seconds: 5, lasts: 12 },
  slide: { does: "algo pesado que se desliza, cada vez más deprisa; `size` en metros", seconds: 1.8, takes: ["duration", "size"] },
  crash: { does: "algo pesado que cae y se rompe; `size` en metros", seconds: 2.8, takes: ["size"] },
  gulls: { does: "gaviotas", play: gulls, seconds: 14, lasts: 26 },
  harbor: { does: "agua de puerto de noche, con algún cabo que cruje", play: harbor, seconds: 5, lasts: 22 },
  drizzle: { does: "lluvia fina en un cristal", play: drizzle, seconds: 5, lasts: 14 },
  audience: { does: "murmullo de público, cerca", play: audience, seconds: 5, lasts: 14 },
  applause: { does: "aplausos", play: applause, seconds: 3.5, takes: ["duration"] },
  ohh: { does: "un «ohhh» del público", play: ohh, seconds: 1.7, takes: ["duration"] },
  cheer: { does: "un público que grita y aplaude", play: cheer, seconds: 2.4, takes: ["duration"] },
  laugh: { does: "risas enlatadas", play: laugh, seconds: 2.4, takes: ["duration"] },
  jingle: { does: "la sintonía de un concurso barato", play: jingle, seconds: 6.3 },
  gale: { does: "viento de alta montaña, a rachas y sin silbar", play: gale, seconds: 5, lasts: 31 },
  crampon: { does: "una pisada con crampones que rompe la nieve; `ground`, qué nieve; `size`, lo que pesa (0.5 una persona); `pitch`, a qué altura cruje (1200 a 1500)", play: crampon, seconds: 0.3, takes: ["duration", "size", "pitch", "ground"] },
  axe: { does: "un piolet que se clava en nieve helada; con `duration`, a esos segundos se saca y roza al salir; `pitch`, a qué altura salta el hielo (1000)", play: axe, seconds: 0.6, takes: ["duration", "size", "pitch"] },
  inhale: { does: "coger aire por la boca, cansado", play: inhale, seconds: 0.6, takes: ["duration", "pitch"] },
  exhale: { does: "soltar el aire", play: exhale, seconds: 0.5, takes: ["duration", "pitch"] },
  nylon: { does: "una chaqueta de montaña que roza", play: nylon, seconds: 0.5, takes: ["duration"] },
  heart: { does: "un latido", play: heart, seconds: 0.62 },
  riser: { does: "una subida de tráiler, que se corta donde va el golpe", play: trailer("riser", 3), seconds: 3, takes: ["duration", "pitch"] },
  reverse: { does: "un plato al revés, que crece y se corta", play: trailer("reverse", 2), seconds: 2, takes: ["duration"] },
  fall: { does: "una caída de tensión", play: trailer("fall", 2), seconds: 2, takes: ["duration", "pitch"] },
  impact: { does: "el golpe de tráiler", play: trailer("impact", 1), seconds: 4.5, takes: ["pitch"] },
  braam: { does: "el rugido grave de los tráileres", play: trailer("braam", 2), seconds: 3.7, takes: ["duration", "pitch"] },
}
