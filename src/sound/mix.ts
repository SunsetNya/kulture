// La mezcla: junta todo lo que suena en dos canales. Lo que tiene sitio en la escena se oye desde la cámara (más flojo lejos, y hacia el
// lado en que está), con un poco de sala si se quiere. Al final se pone al volumen de siempre, medido como lo mide la tele (ITU-R
// BS.1770), y sin que nada pase del tope: quien lo pide no lo puede oír, así que tiene que salir bien solo.

import { RATE } from "./aac.ts"
import { between } from "./dsp.ts"

/** Algo que suena. `hits`: en qué segundos empieza, y cuántos decibelios más o menos cada vez. */
export type Track = {
  readonly sound: readonly Float32Array[]
  readonly hits: readonly (readonly [number, number])[]
  /** Desde qué segundo suyo y cuánto dura; sin fin, se repite. */
  readonly from?: number
  readonly long?: number
  readonly loop?: boolean
  readonly gain: number
  /** Lo que tarda en entrar y en irse. */
  readonly fade?: number
  readonly leave?: number
  /** Desde dónde se oye en cada segundo: cuánto llega (0 a 1) y hacia qué lado (−1, izquierda). */
  readonly heard?: (t: number) => { readonly near: number; readonly side: number }
  /** A qué velocidad pasa el tiempo en cada segundo, si en algún momento se frena. */
  readonly pace?: { readonly at: (t: number) => number; readonly touches: (from: number, to: number) => boolean }
}
export const linear = (db: number): number => 10 ** (db / 20), decibels = (v: number): number => 20 * Math.log10(Math.max(1e-9, v))
/** Cada cuánto se mira dónde está lo que suena. */
const BLOCK = RATE / 50

/** Junta las pistas en `seconds` segundos, desde el segundo `since`. `room`: cuánta sala, de 0 a 1; la música y lo que no tiene sitio no la lleva. */
export function mixed(tracks: readonly Track[], seconds: number, room = 0, since = 0): [Float32Array, Float32Array] {
  const n = Math.max(1, Math.round(seconds * RATE)), L = new Float32Array(n), R = new Float32Array(n), send = room > 0 ? new Float32Array(n) : null, zero = Math.round(since * RATE)
  for (const { sound, hits, from = 0, long, loop, gain, fade = 0, leave = 0, heard, pace } of tracks) {
    const skip = Math.round(from * RATE), whole = sound[0].length, span = long !== undefined ? Math.round(long * RATE) : loop ? Infinity : whole - skip, k0 = linear(gain)
    // Con sitio, un solo canal que se reparte; sin él, tal cual
    const mono = heard && sound.length > 1 ? sound[0].map((v, i) => sound.reduce((s, c) => s + c[i], v - sound[0][i]) / sound.length) : sound[0], other = heard ? mono : (sound[1] ?? sound[0])
    for (const [start, more] of hits) {
      const first = Math.round(start * RATE) - zero, most = Math.min(span, loop ? Infinity : whole - skip), k = k0 * linear(more), ins = fade * RATE, outs = leave * RATE
      // Con el tiempo frenado, lo que se lleva leído no es lo que ha pasado
      const slow = pace?.touches(start, start + Math.min(most, n) / RATE + 1e-3) ? pace : null, end = slow ? n : Math.min(n, first + most), total = slow ? most : end - first
      let gl = k, gr = k, sl = 0, sr = 0, read = 0, rate = 1, drift = 0
      for (let i = slow ? first : Math.max(0, first); i < end; i++) {
        const at = i - first
        if (slow) {
          if (at % 64 === 0) { const t = (i + zero) / RATE, a = slow.at(t); rate = a; drift = (slow.at(t + 64 / RATE) - a) / 64 }
          read += at ? rate : 0
          rate += drift
          if (read >= most) break
          if (i < 0) continue
        }
        if (heard && (at % BLOCK === 0 || i === 0)) {
          const lr = (t: number): [number, number] => { const { near, side } = heard(t), a = ((Math.max(-1, Math.min(1, side)) + 1) * Math.PI) / 4; return [k * near * Math.cos(a) * Math.SQRT2, k * near * Math.sin(a) * Math.SQRT2] }, a = lr((i + zero) / RATE), b = lr((i + zero + BLOCK) / RATE)
          ;[gl, gr] = a
          ;[sl, sr] = [(b[0] - a[0]) / BLOCK, (b[1] - a[1]) / BLOCK]
        }
        const done = slow ? read : at, left = slow ? Math.min(total - done, n - i) : total - at, e = (done < ins ? done / ins : 1) * (Number.isFinite(total) && left < outs ? left / outs : 1)
        let a: number, b: number
        if (slow) { const p = skip + read; a = between(mono, loop ? p % whole : p, loop ? whole : 0); b = other === mono ? a : between(other, loop ? p % whole : p, loop ? whole : 0) } else { const p = skip + at, j = loop ? p % whole : p; a = mono[j]; b = other[j] }
        L[i] += a * e * gl
        R[i] += b * e * gr
        if (heard) {
          if (send) send[i] += a * e * 0.5 * (gl + gr)
          gl += sl
          gr += sr
        }
      }
    }
  }
  if (send) echo(send, L, R, room)
  return [L, R]
}

/** Una sala: ocho ecos que se van apagando y perdiendo agudos, y cuatro que los emborronan, algo distintos a cada lado (Schroeder y Moorer). */
export function echo(x: Float32Array, L: Float32Array, R: Float32Array, room: number): void {
  const COMB = [1116, 1188, 1277, 1356, 1422, 1491, 1557, 1617], PASS = [556, 441, 341, 225], k = RATE / 44100, back = 0.7 + 0.25 * room, wet = 0.022 + 0.05 * room, damp = 0.35
  for (const [out, spread] of [[L, 0], [R, 23]] as const) {
    const y = new Float32Array(x.length)
    for (const c of COMB) {
      const line = new Float32Array(Math.round((c + spread) * k))
      for (let i = 0, p = 0, low = 0; i < x.length; i++) { const v = line[p]; y[i] += v; low = v * (1 - damp) + low * damp; line[p] = x[i] + low * back; if (++p === line.length) p = 0 }
    }
    for (const c of PASS) {
      const line = new Float32Array(Math.round((c + spread) * k))
      for (let i = 0, p = 0; i < y.length; i++) { const v = line[p], w = y[i]; y[i] = v - w; line[p] = w + 0.5 * v; if (++p === line.length) p = 0 }
    }
    for (let i = 0; i < y.length; i++) out[i] += wet * y[i]
  }
}

/** Lo fuerte que se oye, en LUFS: −14 es lo de YouTube, −23 lo de la tele. −Infinity si no suena nada. Y el nivel cada décima de segundo, en decibelios. */
export function loudness(channels: readonly Float32Array[]): { lufs: number; levels: Float32Array } {
  const n = channels[0].length, step = RATE / 10, parts = Math.max(1, Math.floor(n / step)), power = new Float64Array(parts + 1)
  for (const c of channels) {
    // El oído: menos graves y algo más de agudos
    let a1 = 0, a2 = 0, b1 = 0, b2 = 0, c1 = 0, c2 = 0
    for (let i = 0; i < n; i++) {
      const x = c[i], y = 1.53512485958697 * x - 2.69169618940638 * a1 + 1.19839281085285 * a2 + 1.69065929318241 * b1 - 0.73248077421585 * b2, z = y - 2 * b1 + b2 + 1.99004745483398 * c1 - 0.99007225036621 * c2
      ;(a2 = a1), (a1 = x), (b2 = b1), (b1 = y), (c2 = c1), (c1 = z)
      power[Math.min(parts, Math.floor(i / step))] += (z * z) / step
    }
  }
  const lufs = (p: number): number => (p > 0 ? -0.691 + 10 * Math.log10(p) : -Infinity), levels = Float32Array.from({ length: parts }, (_, i) => Math.max(-120, lufs(power[i])))
  // De cuatro en cuatro décimas; lo que está en silencio, y lo mucho más flojo que la media, no cuenta
  const blocks = Array.from({ length: Math.max(1, parts - 3) }, (_, i) => (power[i] + (power[i + 1] ?? 0) + (power[i + 2] ?? 0) + (power[i + 3] ?? 0)) / Math.min(4, parts)), mean = (l: number[]): number => l.reduce((s, x) => s + x, 0) / (l.length || 1)
  const loud = blocks.filter((p) => lufs(p) > -70), gate = lufs(mean(loud)) - 10
  return { lufs: loud.length ? lufs(mean(loud.filter((p) => lufs(p) > gate))) : -Infinity, levels }
}

/** Lo que puede subir como mucho lo flojo: más, y saldría el ruido de fondo. */
const LIFT = 24
/** Pone la mezcla a `target` LUFS y sujeta los picos en −1 dB. Dice cuánto la ha subido y cuánto ha llegado a sujetar. */
export function mastered([L, R]: readonly [Float32Array, Float32Array], target: number | null, volume = 0): { lufs: number; gain: number; held: number } {
  const was = loudness([L, R]).lufs, gain = volume + (target === null || was === -Infinity ? 0 : Math.min(LIFT, target - was)), k = linear(gain), n = L.length, top = linear(-1), wide = Math.round(0.004 * RATE)
  let held = 1
  const need = new Float32Array(n + 2 * wide + 1).fill(1)
  for (let i = 0; i < n; i++) { L[i] *= k; R[i] *= k; const m = Math.max(Math.abs(L[i]), Math.abs(R[i])); if (m > top) (need[i + wide] = top / m), (held = Math.min(held, top / m)) }
  if (held < 1) {
    // Se aparta un poco antes del pico y vuelve un poco después: la menor de una ventana, y suavizada con otra igual
    const low = new Float32Array(need.length), queue = new Int32Array(need.length)
    for (let i = 0, a = 0, b = 0; i < need.length; i++) {
      while (b > a && need[queue[b - 1]] >= need[i]) b--
      queue[b++] = i
      if (queue[a] <= i - 2 * wide) a++
      low[i] = need[queue[a]]
    }
    // `low[i]` mira hacia atrás; la media, hacia delante: entre las dos quedan centradas
    let sum = 0
    for (let i = 0; i < 2 * wide; i++) sum += low[i]
    for (let i = 0; i < n; i++) { const g = Math.min(sum / (2 * wide), need[i + wide]); L[i] *= g; R[i] *= g; sum += (low[i + 2 * wide] ?? 1) - low[i] }
  }
  return { lufs: was + gain, gain, held: decibels(held) }
}
