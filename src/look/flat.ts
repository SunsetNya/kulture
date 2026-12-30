// Las UV de un objeto, dibujadas: cada trozo con su color y sus aristas, sobre una cuadrícula de diez por diez. Lo que está del revés, en rojo.

import type { PolyMesh } from "../mesh/mesh.ts"
import { triangulateFace } from "../mesh/mesh.ts"
import { encodePNG } from "./png.ts"
import { lazily } from "../core/lazy.ts"

const render = lazily(import.meta.url)<typeof import("./render.ts")>("./render.ts")

export function drawUV(m: PolyMesh, uv: ArrayLike<number>, size: number, island?: ArrayLike<number>): Buffer {
  const S = size * 2, px = new Float32Array(S * S * 3), put = (x: number, y: number, c: readonly number[], a: number): void => { if (x < 0 || y < 0 || x >= S || y >= S) return; const o = (y * S + x) * 3; for (let k = 0; k < 3; k++) px[o + k] += (c[k] - px[o + k]) * a }
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) { const g = (Math.floor((x * 10) / S) + Math.floor((y * 10) / S)) % 2 ? 0.13 : 0.16; px.fill(g, (y * S + x) * 3, (y * S + x) * 3 + 3) }
  const at = (c: number): [number, number] => [uv[c * 2] * S, (1 - uv[c * 2 + 1]) * S]
  for (let f = 0; f < m.nf; f++) {
    const tris: number[] = [], own = island ? island[f] : m.FR[f]
    if (own < 0) continue
    const corner = (v: number): number => { for (let c = m.FO[f]; c < m.FO[f + 1]; c++) if (m.FV[c] === v) return c; return m.FO[f] }, tint = render().idColor(own + 1).map((v) => 0.25 + 0.6 * v)
    triangulateFace(m, f, tris)
    for (let t = 0; t < tris.length; t += 3) {
      const [a, b, c] = [tris[t], tris[t + 1], tris[t + 2]].map((v) => at(corner(v))), det = (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1])
      if (Math.abs(det) < 1e-9) continue
      // La y de la imagen va hacia abajo: del derecho, el giro sale negativo
      const paint = det > 0 ? [0.9, 0.1, 0.1] : tint
      for (let y = Math.max(0, Math.floor(Math.min(a[1], b[1], c[1]))); y <= Math.min(S - 1, Math.ceil(Math.max(a[1], b[1], c[1]))); y++) for (let x = Math.max(0, Math.floor(Math.min(a[0], b[0], c[0]))); x <= Math.min(S - 1, Math.ceil(Math.max(a[0], b[0], c[0]))); x++) {
        const px0 = x + 0.5 - a[0], py0 = y + 0.5 - a[1], u = (px0 * (c[1] - a[1]) - (c[0] - a[0]) * py0) / det, v = ((b[0] - a[0]) * py0 - px0 * (b[1] - a[1])) / det
        if (u >= 0 && v >= 0 && u + v <= 1) put(x, y, paint, 0.75)
      }
    }
    for (let c = m.FO[f]; c < m.FO[f + 1]; c++) {
      const [x0, y0] = at(c), [x1, y1] = at(c + 1 < m.FO[f + 1] ? c + 1 : m.FO[f]), n = Math.min(4 * S, Math.ceil(Math.hypot(x1 - x0, y1 - y0)))
      for (let i = 0; i <= n; i++) put(Math.round(x0 + ((x1 - x0) * i) / (n || 1)), Math.round(y0 + ((y1 - y0) * i) / (n || 1)), [1, 1, 1], 0.55)
    }
  }
  const out = new Uint8Array(size * size * 3)
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) for (let k = 0; k < 3; k++) { const o = (y * 2 * S + x * 2) * 3 + k; out[(y * size + x) * 3 + k] = Math.round((255 * (px[o] + px[o + 3] + px[o + S * 3] + px[o + S * 3 + 3])) / 4) }
  return encodePNG(size, size, out, 3)
}
