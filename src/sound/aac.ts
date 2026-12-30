// AAC-LC a 48 kHz: lo que suena, en el formato que entiende cualquier reproductor dentro de un MP4. Cada 1024 muestras se miran sus
// frecuencias (una MDCT de 2048), se decide cuánto ruido tapa el oído en cada banda, se redondea hasta ahí y se escribe con los códigos del
// estándar. Sin ventanas cortas: con los bits que se le dan, un golpe seco apenas se adelanta. Son cuentas sueltas: no sabe de escenas.

import { BANDS, CODES } from "./tables.ts"

export const RATE = 48000, FRAME = 1024
const N = 2 * FRAME, BN = BANDS.length - 1

/** Escribe bits sueltos, de más a menos. */
class Writer {
  private out: number[] = []
  private held = 0
  private n = 0
  put(v: number, bits: number): void {
    for (let left = bits; left > 0; ) {
      const take = Math.min(left, 8 - this.n)
      this.held = (this.held << take) | (Math.floor(v / 2 ** (left - take)) & ((1 << take) - 1))
      this.n += take
      left -= take
      if (this.n === 8) this.out.push(this.held), (this.held = 0), (this.n = 0)
    }
  }
  done(): Uint8Array {
    if (this.n) this.put(0, 8 - this.n)
    return Uint8Array.from(this.out)
  }
}

// ------------------------------------------------------------------ las frecuencias

const WINDOW = Float64Array.from({ length: N }, (_, i) => Math.sin((Math.PI * (i + 0.5)) / N))
const Q = N / 4, COS = new Float64Array(Q), SIN = new Float64Array(Q), RE = new Float64Array(Q), IM = new Float64Array(Q)
for (let i = 0; i < Q; i++) (COS[i] = Math.cos((2 * Math.PI * (i + 0.125)) / N)), (SIN[i] = Math.sin((2 * Math.PI * (i + 0.125)) / N))
const TC = Float64Array.from({ length: Q / 2 }, (_, i) => Math.cos((-2 * Math.PI * i) / Q)), TS = Float64Array.from({ length: Q / 2 }, (_, i) => Math.sin((-2 * Math.PI * i) / Q))
/** FFT compleja de N/4 puntos, en su sitio. */
function fft(re: Float64Array, im: Float64Array): void {
  const n = re.length
  for (let i = 1, j = 0; i < n; i++) {
    let b = n >> 1
    for (; j & b; b >>= 1) j ^= b
    j ^= b
    if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t }
  }
  for (let size = 2; size <= n; size <<= 1) for (let half = size >> 1, step = n / size, i = 0; i < n; i += size) for (let k = 0; k < half; k++) {
    const c = TC[k * step], s = TS[k * step], a = i + k, b = a + half, x = re[b] * c - im[b] * s, y = re[b] * s + im[b] * c
    ;(re[b] = re[a] - x), (im[b] = im[a] - y), (re[a] += x), (im[a] += y)
  }
}
const ROT = new Float64Array(N)
/** Las 1024 frecuencias de 2048 muestras ya enventanadas: 2 · Σ x·cos(2π/N·(n + n0)·(k + ½)). */
function mdct(x: Float64Array, out: Float64Array): void {
  // Media vuelta de N/4, y de ahí a una FFT de N/4
  for (let i = 0; i < N; i++) ROT[i] = i < N / 4 ? -x[i + (3 * N) / 4] : x[i - N / 4]
  for (let i = 0; i < Q; i++) {
    const a = ROT[2 * i] - ROT[N - 1 - 2 * i], b = -(ROT[N / 2 + 2 * i] - ROT[N / 2 - 1 - 2 * i])
    RE[i] = a * COS[i] + b * SIN[i]
    IM[i] = b * COS[i] - a * SIN[i]
  }
  fft(RE, IM)
  for (let i = 0; i < Q; i++) {
    const a = RE[i] * COS[i] + IM[i] * SIN[i], b = IM[i] * COS[i] - RE[i] * SIN[i]
    out[2 * i] = 2 * a
    out[N / 2 - 1 - 2 * i] = -2 * b
  }
}

// ------------------------------------------------------------------ cuánto ruido se puede dejar

/** Lo que hay entre el sonido y el ruido que lo acompaña sin oírse, en decibelios: más en los graves. */
const HUSH = Float64Array.from({ length: BN }, (_, b) => { const hz = ((BANDS[b] + BANDS[b + 1]) / 2 / FRAME) * (RATE / 2); return hz < 3000 ? 23 : hz < 9000 ? 23 - (8 * (hz - 3000)) / 6000 : 13 })
/** Por debajo de esto no se oye nada ni en silencio (energía por línea, con las muestras en ±32768). */
const QUIET = Float64Array.from({ length: BN }, (_, b) => { const k = Math.max(0.05, (((BANDS[b] + BANDS[b + 1]) / 2 / FRAME) * (RATE / 2)) / 1000), db = 3.64 * k ** -0.8 - 6.5 * Math.exp(-0.6 * (k - 3.3) ** 2) + 1e-3 * k ** 4; return 10 ** (Math.min(db, 70) / 10) * 40 })
/** Hasta qué frecuencia se guarda: más arriba casi nadie oye. */
const TOP = BANDS.findIndex((x) => x >= (17500 / (RATE / 2)) * FRAME)

const LAV = [0, 1, 1, 2, 2, 4, 4, 7, 7, 12, 12, 8191], POW = Float64Array.from({ length: 8192 }, (_, i) => i ** (4 / 3))
const scaleOf = (sf: number): number => 2 ** (0.25 * (sf - 100))
type Channel = { gain: Int32Array; book: Uint8Array; q: Int32Array }

/** Los bits que ocupa una banda con cada juego de códigos; Infinity si no caben sus números. */
function bandBits(q: Int32Array, from: number, to: number, book: number): number {
  let max = 0
  for (let i = from; i < to; i++) max = Math.max(max, Math.abs(q[i]))
  if (book === 0) return max ? Infinity : 0
  if (max > LAV[book]) return Infinity
  let n = 0
  spell(q, from, to, book, (_v, bits) => (n += bits))
  return n
}
/** Escribe una banda con un juego de códigos. */
function spell(q: Int32Array, from: number, to: number, book: number, put: (v: number, bits: number) => void): void {
  const { code, bits } = CODES[book], signed = book === 1 || book === 2 || book === 5 || book === 6
  const word = (i: number): void => put(code[i], bits[i]), sign = (v: number): void => { if (v) put(v < 0 ? 1 : 0, 1) }
  if (book <= 4) for (let i = from; i < to; i += 4) {
    const a = q[i], b = q[i + 1], c = q[i + 2], d = q[i + 3]
    if (signed) word(27 * (a + 1) + 9 * (b + 1) + 3 * (c + 1) + d + 1)
    else word(27 * Math.abs(a) + 9 * Math.abs(b) + 3 * Math.abs(c) + Math.abs(d)), sign(a), sign(b), sign(c), sign(d)
  }
  else for (let i = from; i < to; i += 2) {
    const a = q[i], b = q[i + 1], x = Math.abs(a), y = Math.abs(b)
    if (signed) { word(9 * (a + 4) + b + 4); continue }
    const wide = book <= 8 ? 8 : book <= 10 ? 13 : 17
    word(wide * Math.min(x, wide - 1) + Math.min(y, wide - 1))
    sign(a), sign(b)
    if (book === 11) for (const v of [x, y]) if (v >= 16) { const e = Math.floor(Math.log2(v)); put(2 ** (e - 4 + 1) - 2, e - 4 + 1), put(v - 2 ** e, e) }
  }
}

/** Decide cuánto se redondea cada banda y con qué códigos se escribe. */
function quantised(X: Float64Array): Channel {
  const energy = new Float64Array(BN), limit = new Float64Array(BN), gain = new Int32Array(BN).fill(-1), q = new Int32Array(FRAME)
  for (let b = 0; b < TOP; b++) for (let i = BANDS[b]; i < BANDS[b + 1]; i++) energy[b] += X[i] * X[i]
  // Lo fuerte tapa a sus vecinos: más hacia los agudos
  for (let b = 0; b < TOP; b++) {
    const wide = BANDS[b + 1] - BANDS[b]
    let most = 0
    for (let j = Math.max(0, b - 5); j <= Math.min(TOP - 1, b + 2); j++) most = Math.max(most, (energy[j] / (BANDS[j + 1] - BANDS[j])) * 10 ** (-(HUSH[b] + (j < b ? 9 * (b - j) : 22 * (j - b))) / 10))
    limit[b] = Math.max(most, QUIET[b]) * wide
  }
  for (let b = 0; b < TOP; b++) {
    const from = BANDS[b], to = BANDS[b + 1]
    if (energy[b] <= limit[b]) continue
    let max = 0
    for (let i = from; i < to; i++) max = Math.max(max, Math.abs(X[i]))
    /** El ruido que deja redondear con ese factor. */
    const noise = (sf: number, keep: boolean): number => {
      const s = scaleOf(sf), k = s ** -0.75
      let sum = 0
      for (let i = from; i < to; i++) { const a = Math.abs(X[i]), n = Math.min(8191, Math.floor(a ** 0.75 * k + 0.4054)), e = a - POW[n] * s; sum += e * e; if (keep) q[i] = X[i] < 0 ? -n : n }
      return sum
    }
    // El mayor escalón que no pasa del límite, con todos los números en su sitio
    let lo = Math.max(0, Math.ceil(100 + (16 / 3) * Math.log2(max ** 0.75 / 8191))), hi = 255
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (noise(mid, false) <= limit[b]) lo = mid; else hi = mid }
    gain[b] = lo
    noise(lo, true)
  }
  // De una banda a la siguiente no puede saltar más de 60
  let last = -1
  for (let b = 0; b < TOP; b++) {
    if (gain[b] < 0) continue
    if (last >= 0 && Math.abs(gain[b] - last) > 60) {
      gain[b] = last + Math.sign(gain[b] - last) * 60
      const k = scaleOf(gain[b]) ** -0.75
      for (let i = BANDS[b]; i < BANDS[b + 1]; i++) q[i] = Math.sign(X[i]) * Math.min(8191, Math.floor(Math.abs(X[i]) ** 0.75 * k + 0.4054))
    }
    last = gain[b]
  }
  // Con qué códigos cada banda: cambiar de uno a otro cuesta 9 bits
  const cost = new Float64Array(12), from: Uint8Array[] = []
  for (let b = 0; b < BN; b++) {
    const best = b ? cost.indexOf(Math.min(...cost)) : 0, base = b ? cost[best] : 0, next = new Float64Array(12), back = new Uint8Array(12)
    for (let k = 0; k < 12; k++) {
      const stay = b ? cost[k] : Infinity, jump = base + 9, bits = bandBits(q, BANDS[b], BANDS[b + 1], k)
      back[k] = stay <= jump ? k : best
      next[k] = Math.min(stay, jump) + bits
    }
    cost.set(next)
    from.push(back)
  }
  const book = new Uint8Array(BN)
  let k = cost.indexOf(Math.min(...cost))
  for (let b = BN - 1; b >= 0; b--) (book[b] = k), (k = from[b][k])
  return { gain, book, q }
}

/** Escribe un canal. `info`: con su propia ficha de ventana. */
function writeChannel(w: Writer, { gain, book, q }: Channel, info: boolean): void {
  const first = gain.find((g, b) => book[b] > 0 && g >= 0) ?? 100
  w.put(first, 8)
  if (info) windowInfo(w)
  for (let b = 0; b < BN; ) {
    let e = b
    while (e < BN && book[e] === book[b]) e++
    w.put(book[b], 4)
    let n = e - b
    for (; n >= 31; n -= 31) w.put(31, 5)
    w.put(n, 5)
    b = e
  }
  let last = first
  for (let b = 0; b < BN; b++) if (book[b]) {
    // Una banda que se ha quedado a cero pero va con las demás repite el factor de antes
    const g = gain[b] < 0 ? last : gain[b], i = g - last + 60
    w.put(CODES[0].code[i], CODES[0].bits[i])
    last = g
  }
  w.put(0, 3) // sin pulsos, sin TNS y sin control de ganancia
  for (let b = 0; b < BN; b++) if (book[b]) spell(q, BANDS[b], BANDS[b + 1], book[b], (v, n) => w.put(v, n))
}
const windowInfo = (w: Writer): void => { w.put(0, 1), w.put(0, 2), w.put(0, 1), w.put(BN, 6), w.put(0, 1) }

/** Lo que dice cómo se lee: AAC-LC, 48 kHz y los canales. */
export const configOf = (channels: number): Uint8Array => Uint8Array.from([0x11, 0x80 | (channels << 3)])

/** Cuántos trozos hacen falta para tantas muestras. */
export const framesFor = (samples: number): number => Math.ceil(samples / FRAME) + 1
const X2 = [new Float64Array(FRAME), new Float64Array(FRAME)], cut = new Float64Array(N)
/** El trozo `f` de uno o dos canales (de −1 a 1). Al descomprimirlos sobran las primeras 1024 muestras: son el arranque. */
export function encodeFrame(channels: readonly Float32Array[], f: number): Uint8Array {
  const X = X2.slice(0, channels.length)
  channels.forEach((c, k) => {
    for (let i = 0, at = (f - 1) * FRAME; i < N; i++) cut[i] = (c[at + i] ?? 0) * 32767 * WINDOW[i]
    mdct(cut, X[k])
  })
  // Lo que suena casi igual a los dos lados se guarda como lo de en medio y la diferencia
  let ms = false
  if (X.length === 2) {
    let mid = 0, side = 0
    for (let i = 0; i < FRAME; i++) (mid += (X[0][i] + X[1][i]) ** 2), (side += (X[0][i] - X[1][i]) ** 2)
    if ((ms = side < 0.35 * mid)) for (let i = 0; i < FRAME; i++) { const l = X[0][i], r = X[1][i]; (X[0][i] = (l + r) / 2), (X[1][i] = (l - r) / 2) }
  }
  // Con el ruido que se deja, un trozo no llega nunca a los 6144 bits por canal que admite el formato
  const w = new Writer(), made = X.map(quantised)
  if (made.length === 1) w.put(0, 3), w.put(0, 4), writeChannel(w, made[0], true)
  else w.put(1, 3), w.put(0, 4), w.put(1, 1), windowInfo(w), w.put(ms ? 2 : 0, 2), writeChannel(w, made[0], false), writeChannel(w, made[1], false)
  w.put(7, 3)
  return w.done()
}
export const encodeAAC = (channels: readonly Float32Array[]): Uint8Array[] => Array.from({ length: framesFor(channels[0].length) }, (_, f) => encodeFrame(channels, f))
/** Los mismos trozos sueltos, con una cabecera cada uno: un archivo .aac que se puede oír. */
export const asADTS = (frames: readonly Uint8Array[], channels: number): Uint8Array => Buffer.concat(frames.map((f) => { const n = f.length + 7; return Buffer.concat([Uint8Array.from([0xff, 0xf1, 0x4c | (channels >> 2), ((channels & 3) << 6) | (n >> 11), (n >> 3) & 255, ((n & 7) << 5) | 31, 0xfc]), f]) }))
