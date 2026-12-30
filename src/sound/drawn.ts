// Un sonido, dibujado: de izquierda a derecha, el tiempo; de abajo arriba, de grave a agudo; cuanto más claro, más fuerte. Debajo, su onda.
// Una raya horizontal es una nota que se queda; una columna, un golpe; una mancha, ruido.

import { Canvas } from "../look/png.ts"
import { RATE } from "./aac.ts"
import { clamp, loudest } from "./dsp.ts"
import { spectrum } from "./ear.ts"

type Ink = [number, number, number]
const heat = (v: number): Ink => [clamp(v * 2.2 - 0.7, 0, 1) * 255, clamp(v * 1.7 - 0.25, 0, 1) * 217, (clamp(Math.sin(3 * v), 0, 1) * 0.75 + 0.1 * v) * 255]
const LOW = 50, HIGH = 18000
/** Uno o varios, uno debajo de otro y todos con el mismo tiempo, que es como se comparan. */
export function drawSounds(all: readonly { readonly name: string; readonly channels: readonly Float32Array[] }[], width = 960): Canvas {
  const left = 46, tall = all.length > 2 ? 190 : 260, wave = 54, head = 22, foot = 18, each = head + tall + wave + foot, out = new Canvas(width, each * all.length, [24, 24, 30]), w = width - left - 10, seconds = Math.max(0.05, ...all.map((s) => s.channels[0].length / RATE)), N = 2048
  all.forEach(({ name, channels }, k) => {
    const y0 = k * each + head, hop = (seconds * RATE) / w, top = loudest(channels as [Float32Array, Float32Array]) || 1, cols: Float32Array[] = [], n = channels[0].length
    let most = 1e-20
    for (let x = 0; x < w; x++) { const at = Math.round(x * hop) - (N >> 1); if (at >= n) break; const p = spectrum(channels, at, N); cols.push(p); for (let i = 2; i < p.length; i++) if (p[i] > most) most = p[i] }
    cols.forEach((p, x) => { for (let y = 0; y < tall; y++) { const hz = LOW * (HIGH / LOW) ** (1 - y / tall), i = (hz * N) / RATE, a = Math.floor(i), v = p[a] + (p[a + 1] - p[a]) * (i - a); out.blend(left + x, y0 + y, heat(clamp((10 * Math.log10(v / most + 1e-12) + 62) / 62, 0, 1)), 1) } })
    const mid = y0 + tall + (wave >> 1)
    for (let x = 0; x < cols.length; x++) { let a = 0; for (let i = Math.floor(x * hop), z = Math.min(n, Math.floor((x + 1) * hop)); i < z; i++) for (const c of channels) a = Math.max(a, Math.abs(c[i])); const h = Math.round((wave / 2 - 2) * (a / top)); out.rect(left + x, mid - h, 1, 2 * h + 1, [120, 200, 255]) }
    for (const hz of [100, 300, 1000, 3000, 10000]) { const y = y0 + Math.round(tall * (1 - Math.log(hz / LOW) / Math.log(HIGH / LOW))); out.rect(left - 5, y, 5, 1, [200, 200, 200]); out.text(hz >= 1000 ? `${hz / 1000}k` : String(hz), 6, y - 4, [200, 200, 200]) }
    const step = [0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 20].find((s) => seconds / s <= 9) ?? 30
    for (let t = 0; t <= seconds; t += step) { const x = left + Math.round((t * RATE) / hop); out.rect(x, y0 + tall + wave, 1, 4, [200, 200, 200]); out.text(String(Math.round(t * 100) / 100), x + 3, y0 + tall + wave + 4, [200, 200, 200]) }
    out.text(name, left, y0 - 14, [255, 255, 255])
  })
  return out
}
