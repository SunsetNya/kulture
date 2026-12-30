// Casar un texto con su voz grabada: qué sonido se oye en cada momento. Se sabe qué se dice y, más o menos, lo que dura cada sonido; se
// oye cuándo hay voz, cuándo es fuerte (una vocal) y cuándo silba (una s). Se estira y se encoge lo primero hasta que encaja con lo
// segundo, parándose donde quien habla se para.

import { RATE } from "./aac.ts"
import type { Beat, Speech } from "../rig/speech.ts"

/** Lo que dura cada trozo que se mira. */
const TICK = 0.01
type Heard = { readonly loud: Float32Array; readonly hiss: Float32Array }

/** De una voz, cada centésima: lo fuerte que está entre el silencio (0) y lo más alto (1), y cuánto tiene de silbido. */
export function listened(voice: Float32Array): Heard {
  const step = RATE * TICK, n = Math.max(1, Math.floor(voice.length / step)), power = new Float32Array(n), hiss = new Float32Array(n)
  let last = 0, low = 0
  for (let k = 0; k < n; k++) {
    let sum = 0, high = 0
    for (let i = k * step; i < (k + 1) * step; i++) { const x = voice[i]; low += 0.33 * (x - low); const h = x - low; sum += x * x; high += h * h; last = x }
    power[k] = 10 * Math.log10(sum / step + 1e-10)
    hiss[k] = high / (sum + 1e-9)
  }
  const sorted = [...power].sort((a, b) => a - b), top = sorted[Math.floor(0.95 * (n - 1))], floor = Math.max(sorted[Math.floor(0.03 * (n - 1))] + 6, top - 40)
  // Se suaviza un pelo: el temblor de cada vibración de la garganta no dice nada
  const soft = (x: Float32Array): Float32Array => x.map((v, i) => 0.25 * (x[i - 1] ?? v) + 0.5 * v + 0.25 * (x[i + 1] ?? v))
  return { loud: soft(power).map((p) => Math.max(0, Math.min(1, (p - floor) / Math.max(6, top - floor)))), hiss: soft(hiss) }
}
/** Lo que se espera oír en una postura de la boca. */
const loudOf = ({ mouth: m }: Beat): number => (m.shut ? 0.35 : m.bite ? 0.35 : m.open > 0.34 ? 0.95 : m.open > 0 || m.round > 0.3 || m.wide > 0.3 ? 0.55 : 0)

/** El texto, corrido para que cada sonido caiga donde se oye. `plain` es el texto a su aire. `off`: lo mal que ha casado, de 0 (clavado) a 1. */
export function matched(plain: Speech, voice: Float32Array): Speech & { readonly off: number } {
  const { loud, hiss } = listened(voice), M = loud.length, voiced = loud.reduce((s, v) => s + (v > 0.12 ? 1 : 0), 0) * TICK
  // Al ritmo de la voz: lo que se tarda en decirlo todo, sin contar los silencios
  const saying = plain.words.reduce((s, w) => s + w.end - w.start, 0), k = Math.min(3, Math.max(0.33, voiced / saying)), N = Math.max(2, Math.ceil((plain.length * k) / TICK) + 1)
  const want = new Float32Array(N), hisses = new Uint8Array(N), quiet = new Uint8Array(N), seam = new Uint8Array(N)
  for (let i = 0; i < N; i++) {
    const t = (i * TICK) / k, b = plain.beats.findIndex((x) => x.t >= t), B = plain.beats[b < 0 ? plain.beats.length - 1 : b], A = plain.beats[Math.max(0, (b < 0 ? plain.beats.length : b) - 1)], u = B.t > A.t ? Math.max(0, Math.min(1, (t - A.t) / (B.t - A.t))) : 1
    const inWord = plain.words.some((w) => t >= w.start - 1e-6 && t <= w.end + 1e-6), near = u < 0.5 ? A : B
    quiet[i] = inWord ? 0 : 1
    want[i] = inWord ? loudOf(A) * (1 - u) + loudOf(B) * u : 0
    hisses[i] = inWord && near.hiss ? 1 : 0
  }
  for (const w of plain.words) seam[Math.min(N - 1, Math.round((w.end * k) / TICK))] = 1
  // El camino más barato que recorre los dos a la vez
  const cost = (i: number, j: number): number => { const d = want[i] - loud[j], h = quiet[i] ? 0 : hisses[i] ? 0.5 * (1 - hiss[j]) : 0.5 * hiss[j] * loud[j]; return (quiet[i] && loud[j] > 0.12 ? 1.5 : 1) * d * d + (!quiet[i] && loud[j] < 0.04 ? 0.6 : 0) + h }
  const back = new Uint8Array(N * M), before = new Float32Array(M)
  // Lo que haya antes de empezar a hablar, si es silencio, no cuesta nada
  for (let j = 1; j < M; j++) before[j] = before[j - 1] + (loud[j - 1] > 0.12 ? 0.8 : 0)
  let row = new Float32Array(M).fill(Infinity), was = new Float32Array(M).fill(Infinity), older = new Float32Array(M).fill(Infinity)
  for (let i = 0; i < N; i++) {
    ;[older, was, row] = [was, row, older]
    for (let j = 0; j < M; j++) {
      const c = cost(i, j)
      let best = i === 0 ? before[j] : Infinity, way = 0
      const take = (v: number, w: number): void => { if (v < best) (best = v), (way = w) }
      if (i && j) take(was[j - 1], 1)
      // Más deprisa o más despacio de lo que se esperaba: hasta el doble y la mitad
      if (i > 1 && j) take(older[j - 1] + cost(i - 1, j) + 0.06, 2)
      if (i && j > 1) take(was[j - 2] + cost(i, j - 1) + 0.06, 3)
      if (i && quiet[i]) take(was[j] + 0.01, 5)
      best += c
      // Una pausa dura lo que quiera, y entre dos palabras puede haber otra
      if (j && (quiet[i] || seam[i])) take(row[j - 1] + (loud[j] > 0.12 ? 1 : 0.002), 4)
      row[j] = best
      back[i * M + j] = way
    }
  }
  // Y se vuelve por él: a qué centésima de la voz va cada una del texto
  const at = new Float32Array(N).fill(-1)
  let i = N - 1, j = M - 1, off = 0, count = 0
  while (true) {
    at[i] = j
    const way = back[i * M + j]
    // Lo que se calla entre palabras no cuenta
    if (!quiet[i] && way !== 4) (off += Math.min(1, cost(i, j))), count++
    if (way === 1) i--, j--
    else if (way === 2) (at[i - 1] = j), (i -= 2), j--
    else if (way === 3) i--, (j -= 2)
    else if (way === 4) j--
    else if (way === 5) i--
    else break
  }
  /** A qué segundo va. Si cae justo donde quien habla se para, antes o después de la pausa (`side`). */
  const moved = (t: number, side = 0): number => { const x = Math.min(N - 1, (t * k) / TICK), a = Math.floor(x), b = Math.min(N - 1, a + 1); return (at[b] - at[a] > 4 ? at[side < 0 ? a : side > 0 ? b : Math.round(x)] : at[a] + (at[b] - at[a]) * (x - a)) * TICK }
  let last = -1
  const beats = plain.beats.map((b) => { last = Math.max(last + 0.012, moved(b.t)); return { ...b, t: last } }), words = plain.words.map((w) => ({ ...w, start: moved(w.start + 0.004, 1), end: moved(Math.max(w.start, w.end - 0.004), -1) }))
  return { beats, words, length: Math.max(voice.length / RATE, last), off: count ? off / count : 1 }
}
