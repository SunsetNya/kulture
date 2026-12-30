// Las curvas de lo que se anima, dibujadas: una gráfica por valor, con su escala, sus claves y los tramos de cada movimiento. Con un punto o un color, sus tres
// números juntos, cada uno de su color.

import { sig } from "../math/vec.ts"
import type { Graph } from "../query/curves.ts"
import { FONT_HEIGHT } from "./font-data.ts"
import { Canvas, textWidth } from "./png.ts"

type Rgb = [number, number, number]
const BACK: Rgb = [24, 27, 33], PANEL: Rgb = [33, 37, 45], GRID: Rgb = [58, 64, 76], TEXT: Rgb = [205, 211, 222], DIM: Rgb = [134, 142, 156], SPAN: Rgb = [70, 92, 128]
const INK: Readonly<Record<string, Rgb>> = { "": [255, 196, 84], x: [240, 98, 98], y: [120, 210, 110], z: [96, 158, 255], r: [240, 98, 98], g: [120, 210, 110], b: [96, 158, 255] }

const MARK: Rgb = [190, 140, 235]
/** El color de un número: por su letra, también en una lista («2.x»). */
const inkOf = (part: string): Rgb => INK[part] ?? INK[part.slice(part.lastIndexOf(".") + 1)] ?? INK[""]

/** Pasos redondos para rotular un tramo: 0, 0.5, 1… Los más que quepan, y dos por lo menos. */
function ticks(lo: number, hi: number, most: number): number[] {
  const ten = 10 ** Math.floor(Math.log10(hi - lo))
  let out: number[] = []
  for (const k of [5, 2, 1, 0.5, 0.2, 0.1, 0.05]) {
    const step = k * ten, now: number[] = []
    for (let i = Math.ceil(lo / step - 1e-9); i * step <= hi + step * 1e-6; i++) now.push(i * step)
    if (now.length > most && out.length > 1) break
    out = now
  }
  return out
}
/** Un trazo de dos píxeles con los bordes suaves. */
function stroke(c: Canvas, x0: number, y0: number, x1: number, y1: number, ink: Rgb): void {
  const n = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0) * 2))
  for (let i = 0; i <= n; i++) {
    const x = x0 + ((x1 - x0) * i) / n, y = y0 + ((y1 - y0) * i) / n
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const px = Math.round(x) + dx, py = Math.round(y) + dy, d = Math.hypot(px - x, py - y); if (d < 1.4) c.blend(px, py, ink, Math.min(1, 1.4 - d) * 0.55) }
  }
}

/** Las gráficas, una debajo de otra (en dos columnas si son muchas). */
export function drawCurves(graphs: readonly Graph[], times: readonly number[], width: number, marks: readonly { readonly name: string; readonly time: number }[] = []): Canvas {
  const cols = graphs.length > 4 ? 2 : 1, rows = Math.ceil(graphs.length / cols), H = Math.max(120, Math.min(260, Math.round(width / cols / 3.4))), gap = 10, W = Math.floor((width - gap * (cols + 1)) / cols), c = new Canvas(width, rows * (H + gap) + gap, BACK), from = times[0], to = times[times.length - 1]
  graphs.forEach((g, k) => {
    const left = gap + (k % cols) * (W + gap), top = gap + Math.floor(k / cols) * (H + gap), X0 = left + 62, X1 = left + W - 14, Y0 = top + FONT_HEIGHT + 12, Y1 = top + H - FONT_HEIGHT - 10
    c.rect(left, top, W, H, PANEL)
    const all = g.lines.flatMap((l) => l.v), lo0 = Math.min(...all), hi0 = Math.max(...all), flat = !(hi0 - lo0 > 1e-9 * (1 + Math.abs(hi0))), room = flat ? Math.max(0.5, Math.abs(hi0) * 0.2) : (hi0 - lo0) * 0.08, lo = lo0 - room, hi = hi0 + room
    const x = (t: number): number => X0 + ((t - from) / (to - from)) * (X1 - X0), y = (v: number): number => Y1 - ((v - lo) / (hi - lo)) * (Y1 - Y0)
    for (const [a, b] of g.spans) { const p = Math.max(X0, x(a)), q = Math.min(X1, x(b)); if (q >= p) c.rect(Math.round(p), Y1 + 1, Math.max(2, Math.round(q - p)), 3, SPAN) }
    for (const t of ticks(from, to, Math.max(2, Math.floor((X1 - X0) / 60)))) { const px = Math.round(x(t)); c.line(px, Y0, px, Y1, GRID, 0.6); const s = `${sig(t)}`; c.text(s, Math.min(X1 - textWidth(s), px - (textWidth(s) >> 1)), Y1 + 6, DIM) }
    if (g.lines.length) for (const v of ticks(lo, hi, Math.max(2, Math.floor((Y1 - Y0) / 24)))) { const py = Math.round(y(v)); c.line(X0, py, X1, py, GRID, v === 0 ? 1 : 0.6); const s = `${sig(v)}`; c.text(s, X0 - 6 - textWidth(s), py - (FONT_HEIGHT >> 1), DIM) }
    // Las marcas, de arriba abajo y a rayas, con su nombre
    for (const m of marks) if (m.time >= from - 1e-9 && m.time <= to + 1e-9) { const px = Math.round(x(m.time)); for (let py = Y0; py < Y1; py += 6) c.line(px, py, px, Math.min(Y1, py + 3), MARK, 0.9); c.text(m.name, Math.min(X1 - textWidth(m.name), px + 4), Y1 - FONT_HEIGHT - 2, MARK) }
    for (const l of g.lines) {
      const ink = inkOf(l.part)
      for (let i = 1; i < l.v.length; i++) stroke(c, x(times[i - 1]), y(l.v[i - 1]), x(times[i]), y(l.v[i]), ink)
      // Las claves, donde la curva pasa por ellas
      for (const t of g.keys) if (t >= from - 1e-9 && t <= to + 1e-9) { const f = ((t - from) / (to - from)) * (times.length - 1), i = Math.min(times.length - 2, Math.max(0, Math.floor(f))), v = l.v[i] + (l.v[i + 1] - l.v[i]) * (f - i), px = Math.round(x(t)), py = Math.round(y(v)); for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) if (Math.abs(dx) + Math.abs(dy) <= 4) c.blend(px + dx, py + dy, Math.abs(dx) + Math.abs(dy) > 2 ? ink : [255, 255, 255], 1) }
    }
    // Lo que no es un número (un nombre, un sí o no) se escribe donde cambia
    g.steps?.forEach((v, i) => { if (i && v === g.steps![i - 1]) return; const px = Math.round(x(times[i])); c.line(px, Y0, px, Y1, INK[""], 0.8); c.text(String(v), Math.min(X1 - textWidth(String(v)), px + 5), Y0 + 6 + ((i * 7) % Math.max(1, Y1 - Y0 - 30)), TEXT) })
    let at = c.text(`${g.who} · ${g.name}`, left + 10, top + 6, TEXT) + left + 10
    for (const l of g.lines) if (l.part) at += c.text(l.part, at + 10, top + 6, inkOf(l.part)) + 10
  })
  return c
}
