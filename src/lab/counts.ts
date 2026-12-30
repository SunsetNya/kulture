// La imagen en números, para que quien la retoca sepa qué ha hecho sin mirarla.

import { type Plate, clamp01, lumOf, toScreen } from "./image.ts"

const r3 = (v: number): number => Math.round(v * 1000) / 1000
/** Lo clara que es (la media y los cortes del 5, 50 y 95 %), lo quemado, lo negro, la viveza y hacia dónde tira: rojo menos azul en las sombras y en las luces. */
export function countsOf(p: Plate): Record<string, unknown> {
  const { d } = p, n = p.w * p.h, step = Math.max(1, Math.floor(n / 400_000)), hist = new Uint32Array(1024)
  let count = 0, sum = 0, white = 0, black = 0, vivid = 0, clear = 0
  const warm = [0, 0], of = [0, 0]
  for (let i = 0; i < n; i += step) {
    const o = i * 4, a = d[o + 3]
    if (a < 0.999) clear++
    if (!(a > 0.02)) continue
    const c = [0, 1, 2].map((k) => { const v = d[o + k] / a; return clamp01(p.screen ? v : toScreen(v)) }), l = lumOf(c[0], c[1], c[2]), hi = Math.max(...c), lo = Math.min(...c)
    count++
    sum += l
    hist[Math.min(1023, Math.floor(l * 1023))]++
    if (hi >= 0.995) white++
    if (hi <= 0.02) black++
    vivid += hi > 1e-3 ? (hi - lo) / hi : 0
    const k = l < 0.3 ? 0 : l > 0.6 ? 1 : -1
    if (k >= 0) { warm[k] += c[0] - c[2]; of[k]++ }
  }
  const cut = (q: number): number => { let s = 0; for (let i = 0; i < 1024; i++) { s += hist[i]; if (s >= q * count) return r3(i / 1023) } return 1 }
  if (!count) return { transparent: "100 %" }
  return { luminance: { mean: r3(sum / count), p5: cut(0.05), p50: cut(0.5), p95: cut(0.95) }, clipped: `${r3((100 * white) / count)} %`, black: `${r3((100 * black) / count)} %`, saturation: r3(vivid / count), warmth: { shadows: r3(warm[0] / Math.max(1, of[0])), lights: r3(warm[1] / Math.max(1, of[1])) }, ...(clear ? { transparent: `${r3((100 * clear * step) / n)} %` } : {}) }
}
