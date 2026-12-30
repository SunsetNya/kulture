// El oído: qué se oye en un sonido, para quien lo hace y no puede oírlo. Lo parte en las franjas en que lo parte el oído, le da a cada altura el
// peso que tiene para una persona, y mira qué notas sueltas mandan y cuánto se quedan. De ahí salen unas palabras y, si algo delata que está
// hecho con cuentas (cuatro notas limpias que se apagan: un tarro), un aviso y cómo arreglarlo.

import { RATE } from "./aac.ts"
import { TAU, clamp } from "./dsp.ts"

type Sides = readonly Float32Array[]
/** Lo que una persona oye de cada altura, en veces de energía (la curva A). */
const weight = (f: number): number => { const q = f * f, a = (12194 ** 2 * q * q) / ((q + 20.6 ** 2) * Math.sqrt((q + 107.7 ** 2) * (q + 737.9 ** 2)) * (q + 12194 ** 2)); return (1.2589 * a) ** 2 }
/** En qué franja del oído cae una altura: hay unas cuarenta. */
const lane = (f: number): number => 21.4 * Math.log10(1 + 0.00437 * f)
const HANN = new Map<number, Float32Array>()
const hann = (n: number): Float32Array => { let w = HANN.get(n); if (!w) HANN.set(n, (w = Float32Array.from({ length: n }, (_, i) => 0.5 - 0.5 * Math.cos((TAU * i) / n)))); return w }
/** La energía de cada altura en `n` muestras desde `at`, sumando los canales. */
export function spectrum(s: Sides, at: number, n: number): Float32Array {
  const out = new Float32Array(n / 2 + 1), w = hann(n), re = new Float64Array(n), im = new Float64Array(n), bits = Math.log2(n), b = s[1] ?? null
  // Los dos canales van en una sola vuelta: uno, la parte real; el otro, la imaginaria
  for (let i = 0; i < n; i++) { let r = 0; for (let k = 0, v = i; k < bits; k++, v >>= 1) r = (r << 1) | (v & 1); re[r] = (s[0][at + i] ?? 0) * w[i]; im[r] = b ? (b[at + i] ?? 0) * w[i] : 0 }
  for (let size = 2; size <= n; size <<= 1) {
    const half = size >> 1, wr = Math.cos(TAU / size), wi = -Math.sin(TAU / size)
    for (let j = 0; j < n; j += size) for (let k = 0, cr = 1, ci = 0; k < half; k++) { const a = j + k, c = a + half, tr = re[c] * cr - im[c] * ci, ti = re[c] * ci + im[c] * cr; re[c] = re[a] - tr; im[c] = im[a] - ti; re[a] += tr; im[a] += ti; const t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t }
  }
  for (let k = 0; k <= n / 2; k++) { const m = (n - k) % n; out[k] = 0.5 * (re[k] ** 2 + im[k] ** 2 + re[m] ** 2 + im[m] ** 2) }
  return out
}
const BANDS = [["sub", 20, 80], ["bass", 80, 250], ["low", 250, 800], ["mid", 800, 2500], ["high", 2500, 6000], ["air", 6000, 18000]] as const
export type Report = {
  /** Lo que se oye, en palabras. */ readonly says: string
  /** Hasta que ha bajado 30 dB, y lo que tarda en llegar arriba, en milisegundos. */ readonly seconds: number; readonly attack: number
  /** Dónde está el centro de lo que se oye, en hercios, y cuánto hay de cada franja, en decibelios bajo la más fuerte. */ readonly centre: number; readonly bands: { readonly [band: string]: number }
  /** Cuánto de lo que se oye son notas sueltas (0 a 1), cuántas hacen falta para casi todo, y las que mandan y se quedan. */ readonly tonal: number; /** Lo que ponen las cinco que más se oyen. */ readonly five: number; readonly notes: number; readonly holds: readonly number[]
  readonly warnings: readonly string[]
}
const r2 = (v: number): number => Math.round(v * 100) / 100
/** Si las notas son una sola con sus armónicos (el doble, el triple…): eso es una voz o un instrumento. Las de un tarro no casan. */
function harmonic(peaks: readonly (readonly [number, number])[]): boolean {
  if (peaks.length < 3) return false
  const all = peaks.reduce((a, p) => a + p[1], 0), low = Math.min(...peaks.map((p) => p[0]))
  return [1, 2, 3].some((k) => { const f = low / k, fits = peaks.filter(([hz]) => Math.abs(hz / f - Math.round(hz / f)) < 0.05 * Math.max(1, Math.min(2.4, hz / f / 3))); return new Set(fits.map(([hz]) => Math.round(hz / f))).size >= 3 && fits.reduce((a, p) => a + p[1], 0) > 0.85 * all })
}
/** Escucha un sonido. `sung`: tiene que cantar (una campana, un tono), y que mande una nota no es un fallo. `loop`: se repite, y acaba donde empieza. */
export function hear(s: Sides, { sung = false, loop = false }: { sung?: boolean; loop?: boolean } = {}): Report {
  const n = s[0].length, hop = 96, m = Math.max(1, Math.floor(n / hop)), env = new Float32Array(m)
  let top = 0, first = 0
  for (let i = 0; i < m; i++) { let e = 0; for (const x of s) for (let j = i * hop, z = j + hop; j < z; j++) e += x[j] * x[j]; env[i] = Math.sqrt(e / (hop * s.length)); if (env[i] > top) { top = env[i]; first = i } }
  if (top < 1e-6) return { says: "silencio", seconds: 0, attack: 0, centre: 0, bands: {}, tonal: 0, five: 0, notes: 0, holds: [], warnings: ["No suena nada: todas las capas han salido en silencio."] }
  let from = first, end = m - 1
  while (from > 0 && env[from - 1] > 0.1 * top) from--
  while (end > first && env[end] < 0.0316 * top) end--
  const span = ((end + 1) * hop) / RATE, attack = ((first - from) * hop * 1000) / RATE, long = Math.max(0.001, span - (from * hop) / RATE)
  // Se mira lo que queda tras el golpe, que es donde canta, y a lo largo, si dura
  const N = 8192, spots: number[] = [], start = from * hop + Math.round(0.012 * RATE), last = Math.max(start, (end + 1) * hop - N)
  const count = clamp(Math.ceil((last - start) / N), 1, 24)
  for (let i = 0; i < count; i++) spots.push(Math.round(start + ((last - start) * i) / Math.max(1, count - 1)))
  const sum = new Float64Array(N / 2 + 1), df = RATE / N, W = Float64Array.from({ length: N / 2 + 1 }, (_, k) => weight(k * df))
  let pure = 0, all = 0, n80 = 0, five = 0, voiced = 0
  const held = new Map<number, number>()
  for (const at of spots) {
    const P = spectrum(s, at, N)
    let total = 0
    for (let k = 3; k <= N / 2; k++) { P[k] *= W[k]; total += P[k]; sum[k] += P[k] }
    if (total <= 0) continue
    // Una nota suelta: un pico que saca más de doce veces lo de alrededor
    const peaks: { hz: number; e: number }[] = []
    for (let k = 4; k < N / 2 - 3; k++) {
      if (P[k] < P[k - 1] || P[k] <= P[k + 1] || P[k] < 1e-4 * total) continue
      const wide = Math.max(6, Math.round((0.6 * 24.7 * (1 + 0.00437 * k * df)) / df)), near: number[] = []
      for (let j = Math.max(3, k - wide); j <= Math.min(N / 2, k + wide); j++) if (Math.abs(j - k) > 2) near.push(P[j])
      near.sort((a, b) => a - b)
      if (P[k] > 12 * near[near.length >> 1]) peaks.push({ hz: k * df, e: P[k - 2] + P[k - 1] + P[k] + P[k + 1] + P[k + 2] })
    }
    peaks.sort((a, b) => b.e - a.e)
    let e = 0, c = 0
    for (const p of peaks) { if (e > 0.8 * total) break; e += p.e; c++ }
    const loud = total ** 0.35
    pure += loud * Math.min(1, peaks.reduce((a, p) => a + p.e, 0) / total); five += loud * Math.min(1, peaks.slice(0, 5).reduce((a, p) => a + p.e, 0) / total); all += loud; n80 += loud * (e > 0.8 * total ? c : Math.max(c, 40))
    if (harmonic(peaks.slice(0, 8).map((p) => [p.hz, p.e] as const))) voiced += loud
    for (const p of peaks.slice(0, 8)) if (p.e > 0.06 * total) held.set(p.hz, Math.max(held.get(p.hz) ?? 0, p.e / total))
  }
  // Las que siguen ahí un rato después
  const later = spectrum(s, Math.min(Math.max(0, n - N), spots[0] + Math.round(0.14 * RATE)), N), now = spectrum(s, spots[0], N), holds: number[] = []
  for (const [hz] of [...held].sort((a, b) => b[1] - a[1])) { const k = Math.round(hz / df), was = now[k - 1] + now[k] + now[k + 1], is = later[k - 1] + later[k] + later[k + 1]; if (is > 0.01 * was && !holds.some((h) => Math.abs(lane(h) - lane(hz)) < 0.4)) holds.push(Math.round(hz)) }
  let c0 = 0, c1 = 0
  const share = BANDS.map(([, lo, hi]) => { let e = 0; for (let k = Math.ceil(lo / df); k <= Math.min(N / 2, hi / df); k++) e += sum[k]; return e })
  for (let k = 3; k <= N / 2; k++) { c0 += sum[k]; c1 += sum[k] * lane(k * df) }
  const centre = (10 ** (c1 / Math.max(1e-30, c0) / 21.4) - 1) / 0.00437, most = Math.max(...share), bands = Object.fromEntries(BANDS.map(([k], i) => [k, Math.max(-60, Math.round(10 * Math.log10(share[i] / most + 1e-9)))])), tonal = pure / all, notes = Math.round(n80 / all), few = five / all
  // Una espada o una cadena de verdad también son tres o cuatro notas, pero altísimas: el tarro es grave y limpio
  const warnings: string[] = [], voice = voiced > 0.5 * all, jar = !sung && !voice && centre < 2400 && few > 0.55 && holds.length > 0 && long > 0.12
  if (jar) warnings.push(`Suena a tarro o a cristal: el ${Math.round(100 * few)} % de lo que se oye son ${Math.min(5, notes)} notas limpias (${holds.slice(0, 4).join(", ")} Hz) que se quedan sonando. Más \`held\` en lo que se golpea, otra cosa que lo golpee, una capa de ruido o de piezas (noise, pile, rub), o un sitio (\`space\`).`)
  else if (!sung && !voice && centre < 2200 && tonal > 0.72 && notes < 32 && holds.length > 1 && long > 0.3) warnings.push(`Canta demasiado limpio: casi todo son ${notes} notas que se apagan solas. Una cosa de verdad está agarrada, roza y tiembla: más \`held\`, \`loose\`, y una capa de ruido, de roce o de piezas.`)
  if (!loop && n > RATE / 20 && s.some((x) => Math.abs(x[x.length - 1]) > 0.05 * top) && env[m - 1] > 0.12 * top) warnings.push("Se corta de golpe al acabar: dale `leave` a la última capa o quita `seconds`.")
  if (!sung && bands.sub > -3 && bands.mid < -25) warnings.push("Es casi todo grave: en el altavoz de un móvil o de un portátil no se va a oír. Añade algo entre 300 y 3000 Hz.")
  if ((first * hop) / RATE > 0.06 && attack < 20 && env.subarray(0, from).every((v) => v < 0.02 * top)) warnings.push(`Tarda ${r2((from * hop) / RATE)} s en empezar: dentro del vídeo llegará tarde.`)
  const says = [centre < 260 ? "muy grave" : centre < 650 ? "grave" : centre < 1800 ? "de altura media" : centre < 4200 ? "agudo" : "muy agudo y afilado", attack < 8 ? "de golpe" : attack < 60 ? "entra rápido" : attack < 400 ? "va creciendo" : "llega despacio", long < 0.12 ? "seco y muy corto" : long < 0.45 ? "corto" : long < 1.6 ? "dura" : "largo", few > 0.55 ? (sung || voice ? "canta una nota" : "con notas sueltas que mandan") : tonal > 0.45 ? `resuena con muchas notas (${notes >= 40 ? "decenas" : notes})` : "sin nota: ruido, roce o aire"].join(", ")
  return { says, seconds: r2(long), attack: Math.round(attack), centre: Math.round(centre), bands, tonal: r2(tonal), five: r2(few), notes, holds: holds.slice(0, 5), warnings }
}
