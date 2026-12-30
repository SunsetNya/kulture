// El mar: miles de olas a la vez, con la fuerza que les da el viento a cada tamaño (espectro JONSWAP, medido en el mar del Norte, y su corrección para poco fondo).
// Se suman todas de golpe con una transformada rápida, como en el cine desde «Titanic» (Tessendorf, 2001). Además de subir y bajar, cada punto se echa hacia
// adelante: de ahí las crestas afiladas y los valles anchos; y donde la superficie llega a pisarse, rompe y sale espuma, que se queda un rato detrás.
// Va en tres tamaños de ola, cada uno con su baldosa: así no se ve repetirse. No guarda nada: con el segundo que sea, sale entero.

import type { PolyMesh } from "./mesh.ts"
import { brief } from "../core/rest.ts"

export type Sea = {
  /** Viento, en metros por segundo a diez metros de altura, y hacia dónde sopla, en grados (0, hacia +X; 90, hacia +Y). */
  readonly wind: number
  readonly toward: number
  /** Altura de las olas grandes (la media del tercio más alto), en metros; sin ella, la que levanta ese viento. */
  readonly height?: number
  /** De cresta a cresta en las grandes, en metros; sin ella, la que toca. */
  readonly length?: number
  /** Fondo, en metros: con poco, las olas van más despacio y se empinan. */
  readonly depth: number
  /** Lo afiladas que son las crestas: 0, redondas; 1, como en el mar abierto. */
  readonly chop: number
  /** Cuánta espuma: 0, nada; 1, la de un mar así. */
  readonly foam: number
  /** Cada cuántos segundos se repite sin que se note. */
  readonly loop: number
  readonly time: number
  readonly seed: number
}
const G = 9.81, N = 128, TAU = Math.PI * 2

/** Transformada de Fourier de una baldosa entera (N × N complejos), en el sitio. */
const TW = Float64Array.from({ length: N }, (_, i) => (i < N / 2 ? Math.cos((TAU * i) / N) : Math.sin((TAU * (i - N / 2)) / N))), REV = Uint16Array.from({ length: N }, (_, i) => { let r = 0; for (let b = 1, v = i; b < N; b <<= 1, v >>= 1) r = (r << 1) | (v & 1); return r })
const lineR = new Float64Array(N), lineI = new Float64Array(N)
function pass(R: Float64Array, I: Float64Array, start: number, step: number): void {
  for (let i = 0; i < N; i++) { const o = start + REV[i] * step; lineR[i] = R[o]; lineI[i] = I[o] }
  for (let half = 1; half < N; half <<= 1) for (let k = 0, jump = N / (2 * half); k < half; k++) {
    const c = TW[k * jump], s = TW[k * jump + N / 2]
    for (let i = k; i < N; i += 2 * half) { const j = i + half, x = lineR[j] * c - lineI[j] * s, y = lineR[j] * s + lineI[j] * c; lineR[j] = lineR[i] - x; lineI[j] = lineI[i] - y; lineR[i] += x; lineI[i] += y }
  }
  for (let i = 0; i < N; i++) { const o = start + i * step; R[o] = lineR[i]; I[o] = lineI[i] }
}
function transform(R: Float64Array, I: Float64Array): void {
  for (let y = 0; y < N; y++) pass(R, I, y * N, 1)
  for (let x = 0; x < N; x++) pass(R, I, x, N)
}

/** Un tamaño de olas: su baldosa, de `side` metros, y lo que lleva cada una. */
type Band = { side: number; low: number; high: number; kx: Float64Array; ky: Float64Array; w: Float64Array; hr: Float64Array; hi: Float64Array; mr: Float64Array; mi: Float64Array }
type Spectrum = { bands: Band[]; /** Altura de las grandes y lo que miden de cresta a cresta. */ tall: number; long: number }

/** Una pareja de números al azar en campana, siempre los mismos para el mismo sitio. */
function bell(a: number, b: number, seed: number, out: number[]): void {
  let h = Math.imul(a + 0x5bd1, 0x27d4eb2f) ^ Math.imul(b + 0x9e37, 0x165667b1) ^ Math.imul(seed + 1, 0x9e3779b1)
  const next = (): number => { h = Math.imul(h ^ (h >>> 15), 0x85ebca6b); h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35); h ^= h >>> 16; h = (h + 0x6d2b79f5) | 0; return ((h >>> 0) + 0.5) / 4294967296 }
  const r = Math.sqrt(-2 * Math.log(next())), t = TAU * next()
  out[0] = r * Math.cos(t); out[1] = r * Math.sin(t)
}

const spectra = new Map<string, Spectrum>()
export function spectrumOf(s: Sea): Spectrum {
  const key = [s.wind, s.toward, s.height, s.length, s.depth, s.loop, s.seed].join(), had = spectra.get(key)
  if (had) return had
  const U = Math.max(0.5, s.wind), deep = Math.max(0.05, s.depth)
  // Un mar hecho para ese viento: la ola que más pesa va algo más deprisa que él
  let peak = 0.877 * (G / U)
  if (s.length !== undefined) { const k = TAU / s.length; peak = Math.sqrt(G * k * Math.tanh(k * deep)) }
  const speed = (k: number): number => Math.sqrt(G * k * Math.tanh(Math.min(50, k * deep)) + 0.000074 * k ** 3)
  const waveOf = (w: number): number => { let k = (w * w) / G; for (let i = 0; i < 30; i++) k -= (G * k * Math.tanh(k * deep) - w * w) / (G * Math.tanh(k * deep) + (G * k * deep) / Math.cosh(Math.min(300, k * deep)) ** 2 || G); return Math.max(k, 1e-6) }
  const kp = waveOf(peak), long = TAU / kp, energy = (w: number): number => {
    if (!(w > 0)) return 0
    const q = w / peak, a = Math.exp(-((q - 1) ** 2) / (2 * (q <= 1 ? 0.07 : 0.09) ** 2)), wh = w * Math.sqrt(deep / G)
    return (0.0081 * G * G) / w ** 5 * Math.exp(-1.25 / q ** 4) * 3.3 ** a * (wh <= 1 ? 0.5 * wh * wh : wh < 2 ? 1 - 0.5 * (2 - wh) ** 2 : 1)
  }
  const angle = (s.toward * Math.PI) / 180, round = TAU / s.loop, sides = [long * 5.3, long * 0.83, long * 0.131], bands: Band[] = [], z = [0, 0]
  let total = 0
  sides.forEach((side, b) => {
    // Cada tamaño se queda con sus olas: de las que caben unas pocas en la baldosa a las que ya no se distinguen en ella
    const low = b ? (TAU / sides[b - 1]) * (N / 4) : 0, high = b < 2 ? (TAU / side) * (N / 4) : (TAU / side) * (N / 2.2), n = N * N, dk = TAU / side
    const band: Band = { side, low, high, kx: new Float64Array(n), ky: new Float64Array(n), w: new Float64Array(n), hr: new Float64Array(n), hi: new Float64Array(n), mr: new Float64Array(n), mi: new Float64Array(n) }
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
      const o = j * N + i, a = i < N / 2 ? i : i - N, c = j < N / 2 ? j : j - N, kx = a * dk, ky = c * dk, k = Math.hypot(kx, ky)
      band.kx[o] = kx; band.ky[o] = ky
      if (!(k > low && k <= high) || (!a && !c)) continue
      const w = speed(k), slope = (G * Math.tanh(k * deep) + (G * k * deep) / Math.cosh(Math.min(300, k * deep)) ** 2) / (2 * w), q = w / peak
      // Las grandes van casi todas con el viento; las pequeñas, más repartidas
      const tight = q < 1 ? 6.97 * q ** 4.06 : 9.77 * q ** -2.5, off = Math.atan2(ky, kx) - angle, spread = Math.abs(Math.cos(off / 2)) ** (2 * tight), norm = Math.sqrt(1 + tight * 1.27) / (2 * Math.sqrt(Math.PI) * 1.4)
      const amp = Math.sqrt(Math.max(0, energy(w) * spread * norm * (slope / k) * dk * dk) * 2) / 2
      bell(a, c, s.seed * 7 + b, z)
      band.hr[o] = z[0] * amp; band.hi[o] = z[1] * amp
      // Para que cierre el bucle, cada ola da un número entero de vueltas
      band.w[o] = Math.max(1, Math.round(w / round)) * round
      total += (z[0] * z[0] + z[1] * z[1]) * amp * amp * 2
    }
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) { const o = j * N + i, m = ((N - j) % N) * N + ((N - i) % N); band.mr[o] = band.hr[m]; band.mi[o] = -band.hi[m] }
    bands.push(band)
  })
  // Cuatro veces lo que se aparta de media es la altura de las grandes. Al ajustarla, las cortas se quedan casi como las hace el viento: son las que dan lo encrespado
  const natural = 4 * Math.sqrt(total), wanted = s.height ?? Math.min((0.22 * U * U) / G, 0.55 * deep), scale = natural > 0 ? wanted / natural : 1, fine = s.height === undefined ? Math.max(scale, 1.15) : scale * 1.3
  let sum = 0
  for (const b of bands) for (let i = 0; i < b.w.length; i++) {
    const t = Math.min(1, Math.max(0, (b.w[i] / peak - 1.4) / 1.8)), k = scale + (fine - scale) * t * t * (3 - 2 * t)
    b.hr[i] *= k; b.hi[i] *= k; b.mr[i] *= k; b.mi[i] *= k
    sum += (b.hr[i] ** 2 + b.hi[i] ** 2) * 2
  }
  const out = { bands, tall: 4 * Math.sqrt(sum), long }
  if (spectra.size > 6) spectra.delete(spectra.keys().next().value!)
  spectra.set(key, out)
  return out
}

/** Una baldosa en un instante: lo que sube, lo que se corre en X y en Y, y cuánto se aprieta la superficie (menos de cero, se pisa). */
type Tile = { h: Float64Array; x: Float64Array; y: Float64Array; j: Float64Array }
const tiles = brief<object, Map<string, Tile>>()
function tileOf(b: Band, time: number, chop: number): Tile {
  let own = tiles.get(b)
  if (!own) tiles.set(b, (own = new Map()))
  const key = `${time},${chop}`, had = own.get(key)
  if (had) return had
  const n = N * N, make = (): Float64Array => new Float64Array(n), [ar, ai, br, bi, cr, ci] = Array.from({ length: 6 }, make)
  for (let o = 0; o < n; o++) {
    const w = b.w[o] * time, kx = b.kx[o], ky = b.ky[o], k = Math.hypot(kx, ky)
    if (!k || (!b.hr[o] && !b.hi[o] && !b.mr[o] && !b.mi[o])) continue
    const c = Math.cos(w), s = -Math.sin(w), Hr = b.hr[o] * c - b.hi[o] * s + b.mr[o] * c + b.mi[o] * s, Hi = b.hr[o] * s + b.hi[o] * c - b.mr[o] * s + b.mi[o] * c, q = chop / k
    // De dos en dos, que cada transformada da dos resultados. Correrse hacia la cresta: i·k/|k|·h
    const xr = -Hi * kx * q, xi = Hr * kx * q, yr = -Hi * ky * q, yi = Hr * ky * q
    ar[o] = Hr - xi; ai[o] = Hi + xr
    // Lo que cambian de un punto al de al lado
    const xxr = -xi * kx, xxi = xr * kx, yyr = -yi * ky, yyi = yr * ky, xyr = -xi * ky, xyi = xr * ky
    br[o] = yr - xxi; bi[o] = yi + xxr
    cr[o] = yyr - xyi; ci[o] = yyi + xyr
  }
  transform(ar, ai); transform(br, bi); transform(cr, ci)
  const j = make()
  for (let o = 0; o < n; o++) j[o] = (1 + bi[o]) * (1 + cr[o]) - ci[o] * ci[o]
  const out = { h: ar, x: ai, y: br, j }
  if (own.size > 12) own.delete(own.keys().next().value!)
  own.set(key, out)
  return out
}

/** Un valor de una baldosa entre sus puntos, sin que se le noten las aristas. */
function read(T: Float64Array, u: number, v: number): number {
  const x = Math.floor(u), y = Math.floor(v), a = u - x, b = v - y
  let s = 0
  const w0 = ((1 - a) ** 3) / 6, w1 = (4 - 6 * a * a + 3 * a ** 3) / 6, w3 = a ** 3 / 6, w2 = 1 - w0 - w1 - w3
  const q0 = ((1 - b) ** 3) / 6, q1 = (4 - 6 * b * b + 3 * b ** 3) / 6, q3 = b ** 3 / 6, q2 = 1 - q0 - q1 - q3
  for (let j = 0; j < 4; j++) {
    const r = ((y + j - 1) & (N - 1)) * N, t = T[r + ((x - 1) & (N - 1))] * w0 + T[r + (x & (N - 1))] * w1 + T[r + ((x + 1) & (N - 1))] * w2 + T[r + ((x + 2) & (N - 1))] * w3
    s += t * (j === 0 ? q0 : j === 1 ? q1 : j === 2 ? q2 : q3)
  }
  return s
}

/** Lo mismo, deprisa: para la espuma basta. */
function near(T: Float64Array, u: number, v: number): number {
  const x = Math.floor(u), y = Math.floor(v), a = u - x, b = v - y, i = x & (N - 1), j = (y & (N - 1)) * N, i1 = (x + 1) & (N - 1), j1 = ((y + 1) & (N - 1)) * N
  return (T[j + i] * (1 - a) + T[j + i1] * a) * (1 - b) + (T[j1 + i] * (1 - a) + T[j1 + i1] * a) * b
}

/** Lo separados que están los puntos de una malla alrededor de cada uno: una ola más corta que eso no se puede dibujar. */
const gaps = brief<Int32Array, Float32Array>()
function gapOf(m: PolyMesh): Float32Array {
  const had = gaps.get(m.FV)
  if (had?.length === m.nv) return had
  const out = new Float32Array(m.nv)
  for (let f = 0; f < m.nf; f++) for (let k = m.FO[f]; k < m.FO[f + 1]; k++) { const a = m.FV[k], b = m.FV[k + 1 < m.FO[f + 1] ? k + 1 : m.FO[f]], l = Math.hypot(m.P[a * 3] - m.P[b * 3], m.P[a * 3 + 1] - m.P[b * 3 + 1]); if (l > out[a]) out[a] = l; if (l > out[b]) out[b] = l }
  gaps.set(m.FV, out)
  return out
}
/** Cuánto cuenta un tamaño de olas donde los puntos están a `gap` metros. */
const share = (b: Band, gap: number): number => { const small = TAU / Math.min(b.high, (TAU / b.side) * 24), t = (small / Math.max(gap, 1e-9) - 1.6) / 2.4; return t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t) }

/** El mar en un punto, sin malla: lo que sube y lo que se corre. */
export function seaAt(s: Sea, x: number, y: number, gap = 0, time = s.time): [number, number, number] {
  let dx = 0, dy = 0, h = 0
  for (const b of spectrumOf(s).bands) { const w = share(b, gap); if (!w) continue; const T = tileOf(b, time, s.chop), u = (x / b.side) * N, v = (y / b.side) * N; h += w * read(T.h, u, v); dx += w * read(T.x, u, v); dy += w * read(T.y, u, v) }
  return [dx, dy, h]
}
/** Una malla tumbada, hecha mar. */
export function seaOn(m: PolyMesh, s: Sea): PolyMesh {
  const P = new Float64Array(m.P), gap = gapOf(m)
  for (const b of spectrumOf(s).bands) {
    const T = tileOf(b, s.time, s.chop), q = N / b.side
    for (let i = 0; i < m.nv; i++) {
      const w = share(b, gap[i])
      if (!w) continue
      const o = i * 3, u = m.P[o] * q, v = m.P[o + 1] * q
      P[o] += w * read(T.x, u, v); P[o + 1] += w * read(T.y, u, v); P[o + 2] += w * read(T.h, u, v)
    }
  }
  return m.withPositions(P)
}

/** Las máscaras que lleva un mar: `espuma`, la que sale al romper y tarda en irse, y `cresta`, lo alto y fino de las olas, por donde pasa la luz. */
export const SEA_MARKS = ["espuma", "cresta"] as const
/** Desde cuánto se aprieta la superficie donde rompe: lo justo para que a la vez esté blanca la parte de mar que se mide desde los barcos con ese viento. */
const limits = new Map<string, { from: number; to: number }>()
function breaking(s: Sea): { from: number; to: number } {
  const key = [s.wind, s.toward, s.height, s.length, s.depth, s.loop, s.seed, s.chop, s.foam].join(), had = limits.get(key)
  if (had) return had
  const { bands } = spectrumOf(s), T = bands.map((b) => tileOf(b, 0, s.chop)), list = Float64Array.from({ length: 6000 }, (_, i) => T.reduce((j, t, b) => { const q = N / bands[b].side, x = (i * 0.7548776662) % 1, y = (i * 0.5698402909) % 1; return j + read(t.j, x * 97 * q * 7, y * 97 * q * 7) - 1 }, 1)).sort()
  const white = Math.min(0.5, 0.12 * (1 - Math.exp(-(3.84e-6 * s.wind ** 3.41 * 4) / 0.12)) * s.foam), from = list[Math.floor(list.length * white)] ?? 0, out = { from, to: Math.min(from - 0.02, from - 0.45 * (list[list.length >> 1] - from)) }
  if (limits.size > 20) limits.clear()
  limits.set(key, out)
  return out
}
const soft = (a: number, b: number, x: number): number => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t) }
/** Cuánto tarda en irse la espuma, y cada cuánto se mira hacia atrás, en segundos. */
const LAST = 4.2, BACK = 0.6
const masks = brief<Int32Array, Map<string, Float32Array>>()
export function seaMark(m: PolyMesh, s: Sea, name: string): Float32Array | null {
  if (!SEA_MARKS.includes(name as "espuma")) return null
  let own = masks.get(m.FV)
  if (!own) masks.set(m.FV, (own = new Map()))
  const key = `${name} ${JSON.stringify(s)}`, had = own.get(key)
  if (had) return had
  const out = new Float32Array(m.nv), { bands, tall } = spectrumOf(s), gap = gapOf(m)
  if (name === "cresta") {
    const [b] = bands, T = tileOf(b, s.time, s.chop), q = N / b.side
    for (let i = 0; i < m.nv; i++) out[i] = soft(0.1, 0.75, read(T.h, m.P[i * 3] * q, m.P[i * 3 + 1] * q) / Math.max(1e-6, tall))
  } else if (s.foam > 0) {
    // Rompe donde se aprieta; al rato, lo que dejó sigue ahí, cada vez más ralo
    const { from, to } = breaking(s), shares = bands.map((b) => gap.map((g) => share(b, g)))
    for (let k = 0; k * BACK < LAST; k++) {
      const age = k * BACK, keep = Math.exp(-age / (LAST * 0.38)), t = (((s.time - age) % s.loop) + s.loop) % s.loop, tiles = bands.map((b) => tileOf(b, t, s.chop))
      for (let i = 0; i < m.nv; i++) {
        const x = m.P[i * 3], y = m.P[i * 3 + 1]
        let j = 1
        for (let b = 0; b < 3; b++) { const w = shares[b][i]; if (w) { const q = N / bands[b].side; j += w * (near(tiles[b].j, x * q, y * q) - 1) } }
        const f = soft(from, to, j) * keep
        if (f > out[i]) out[i] = f
      }
    }
  }
  if (own.size > 8) own.delete(own.keys().next().value!)
  own.set(key, out)
  return out
}
