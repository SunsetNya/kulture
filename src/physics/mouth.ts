// Por dónde se entra en un recipiente. Se mira desde arriba y se llena de agua: donde el agua se quedaría, hay hueco. Vale
// igual para un cuenco, una caja, un cesto con asa, un corral o un cajón abierto, sin que nadie diga dónde está la boca.

import type { Shape } from "./shape.ts"
import { lazily } from "../core/lazy.ts"

const shape = lazily(import.meta.url)<typeof import("./shape.ts")>("./shape.ts")

export type Mouth = {
  /** Celdas por las que se puede echar algo: su centro y lo lejos que está de la pared. */
  x: Float64Array
  y: Float64Array
  clear: Float64Array
  /** Superficie, en m²; lo más lejos de la pared que se puede estar; altura del borde y volumen que cabe hasta él. */
  area: number
  wide: number
  rim: number
  volume: number
  /** ¿Está este punto del plano dentro del recipiente (también bajo un asa)? */
  inside: (x: number, y: number) => boolean
}

const N = 80

export function mouthOf(s: Shape): Mouth | null {
  const [cx, cy, cz] = s.center, w = s.max[0] - s.min[0], h = s.max[1] - s.min[1], tall = s.max[2] - s.min[2]
  if (!(w > 0 && h > 0 && tall > 0)) return null
  // Con una celda de sobra por cada lado, para que el agua tenga por dónde irse
  const cell = Math.max(w, h) / N, nx = Math.ceil(w / cell) + 2, ny = Math.ceil(h / cell) + 2, n = nx * ny, x0 = s.min[0] - cell * 0.5, y0 = s.min[1] - cell * 0.5
  const floor = new Float64Array(n).fill(s.min[2]), solid = new Uint8Array(n)
  for (let j = 1; j < ny - 1; j++)
    for (let i = 1; i < nx - 1; i++) {
      const from = s.max[2] + tall * 0.01, d = shape().behind(s, x0 + i * cell, y0 + j * cell, from, 0, 0, -1)
      if (!d || (!s.open[shape().SEEN[0]] && s.face[shape().SEEN[0] * 3 + 2] < 0)) continue
      floor[j * nx + i] = from - d
      solid[j * nx + i] = 1
    }
  // Nivel al que quedaría el agua: el paso más bajo que hay desde cada celda hasta fuera
  const level = new Float64Array(n).fill(Infinity)
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) if (i === 0 || j === 0 || i === nx - 1 || j === ny - 1) level[j * nx + i] = s.min[2]
  for (let round = 0, any = true; any && round < 400; round++) {
    any = false
    for (let q = 0; q < n; q++) {
      const c = round & 1 ? n - 1 - q : q, i = c % nx, j = (c / nx) | 0
      if (i === 0 || j === 0 || i === nx - 1 || j === ny - 1) continue
      const v = Math.max(floor[c], Math.min(level[c - 1], level[c + 1], level[c - nx], level[c + nx]))
      if (v < level[c]) {
        level[c] = v
        any = true
      }
    }
  }
  // Charcos separados: se queda el mayor y los que se le parecen (los dos lados de un asa)
  const wet = new Int32Array(n), pools: { volume: number; rim: number }[] = []
  for (let c = 0; c < n; c++) {
    if (wet[c] || level[c] - floor[c] < tall * 0.04) continue
    const id = pools.push({ volume: 0, rim: -Infinity }), stack = [c]
    wet[c] = id
    while (stack.length) {
      const q = stack.pop()!
      pools[id - 1].volume += (level[q] - floor[q]) * cell * cell
      pools[id - 1].rim = Math.max(pools[id - 1].rim, level[q])
      for (const e of [q - 1, q + 1, q - nx, q + nx])
        if (!wet[e] && level[e] - floor[e] >= tall * 0.04) {
          wet[e] = id
          stack.push(e)
        }
    }
  }
  if (!pools.length) return null
  const best = Math.max(...pools.map((p) => p.volume)), mine = Uint8Array.from(wet, (id) => (id && pools[id - 1].volume > best * 0.25 ? 1 : 0))

  // Distancia de cada celda a la pared, en dos pasadas
  const D = Float64Array.from(mine, (v) => (v ? 1e9 : 0)), S2 = Math.SQRT2
  for (let j = 1; j < ny - 1; j++) for (let i = 1; i < nx - 1; i++) {
    const c = j * nx + i
    if (D[c]) D[c] = Math.min(D[c], D[c - 1] + 1, D[c - nx] + 1, D[c - nx - 1] + S2, D[c - nx + 1] + S2)
  }
  for (let j = ny - 2; j > 0; j--) for (let i = nx - 2; i > 0; i--) {
    const c = j * nx + i
    if (D[c]) D[c] = Math.min(D[c], D[c + 1] + 1, D[c + nx] + 1, D[c + nx + 1] + S2, D[c + nx - 1] + S2)
  }
  const cells: number[] = []
  for (let c = 0; c < n; c++) if (mine[c]) cells.push(c)

  // Lo que queda entre dos celdas de la boca, en su fila y en su columna, también está dentro
  const row = new Uint8Array(n), all = new Uint8Array(n), span = (from: number, step: number, count: number, mark: (c: number) => void) => {
    let a = -1, b = -1
    for (let k = 0; k < count; k++) if (mine[from + k * step]) {
      if (a < 0) a = k
      b = k
    }
    if (a >= 0) for (let k = a; k <= b; k++) mark(from + k * step)
  }
  for (let j = 0; j < ny; j++) span(j * nx, 1, nx, (c) => (row[c] = 1))
  for (let i = 0; i < nx; i++) span(i, nx, ny, (c) => (all[c] = row[c]))

  const pool = pools.filter((p) => p.volume > best * 0.25)
  return {
    x: Float64Array.from(cells, (c) => cx + x0 + (c % nx) * cell),
    y: Float64Array.from(cells, (c) => cy + y0 + ((c / nx) | 0) * cell),
    clear: Float64Array.from(cells, (c) => (D[c] - 0.5) * cell),
    area: cells.length * cell * cell,
    wide: Math.max(...cells.map((c) => D[c] - 0.5)) * cell,
    rim: cz + Math.max(...pool.map((p) => p.rim)),
    volume: pool.reduce((a, p) => a + p.volume, 0),
    inside: (x, y) => {
      const i = Math.round((x - cx - x0) / cell), j = Math.round((y - cy - y0) / cell)
      return i >= 0 && j >= 0 && i < nx && j < ny && all[j * nx + i] === 1
    },
  }
}
