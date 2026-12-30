// Lo que brilla un fuego simulado: de su calor a su luz, y de ahí a los puntos con los que alumbra lo de alrededor.

import type { Vec3 } from "../math/vec.ts"
import type { VolumeDef } from "../core/scene.ts"
import { hexToLinear } from "../tex/color.ts"
import type { Baked } from "../volume/recipe.ts"
import { type GasFilm, type GasNow, frameOf, gasAt } from "./film.ts"

/** Escalones de la tabla de colores, y qué calor es el último. */
export const STOPS = 64, HOTTEST = 2.55
/** Cuánto brilla según el calor: apenas donde empieza a arder, lo pedido en la llama y cada vez más blanco en el corazón. */
const CURVE: readonly (readonly [heat: number, light: number, core: number, white: number])[] = [[0.18, 0, 0, 0], [0.34, 0.05, 0, 0], [0.55, 0.3, 0.25, 0], [0.8, 0.8, 0.8, 0], [1.2, 1.7, 1, 0.1], [2, 3.2, 1, 0.4]]

const ramps = new WeakMap<object, Float32Array>()
/** La luz que da por metro para cada calor, en STOPS colores. */
export function rampOf(v: VolumeDef): Float32Array {
  const g = v.glow!
  let r = ramps.get(g)
  if (r) return r
  const hot = new Float64Array(3), edge = new Float64Array(3), whole = v.film!.span
  r = new Float32Array(STOPS * 3)
  hexToLinear(g.color, hot, 0)
  hexToLinear(g.edge, edge, 0)
  // Blanco con la misma fuerza que el color
  const top = Math.max(...hot)
  for (let i = 0; i < STOPS; i++) {
    const t = (i / (STOPS - 1)) * HOTTEST, k = CURVE.findIndex(([h]) => t < h), b = CURVE[k < 0 ? CURVE.length - 1 : k], a = CURVE[k < 0 ? CURVE.length - 1 : Math.max(0, k - 1)], w = b === a ? 0 : (t - a[0]) / (b[0] - a[0]), at = (c: 1 | 2 | 3): number => a[c] + (b[c] - a[c]) * w
    for (let c = 0; c < 3; c++) { const own = edge[c] + (hot[c] - edge[c]) * at(2); r[i * 3 + c] = ((own + (top - own) * at(3)) * at(1) * g.strength) / whole }
  }
  ramps.set(g, r)
  return r
}

const EMPTY = { cells: [1, 1, 1] as Vec3, grid: new Uint8Array(1), sigma: 0, mean: 0 }
/** La rejilla de lo simulado en su momento; sin momento, el que mejor lo enseña. */
export function bakeGas(def: VolumeDef, film: GasFilm): Baked {
  const g: GasNow = def.now === undefined ? frameOf(film, film.best) : gasAt(film, def.now)
  if (!g.smoke.length) return EMPTY
  let sum = 0
  for (let i = 0; i < g.smoke.length; i++) sum += g.smoke[i] * g.smoke[i]
  return { cells: g.n, grid: g.smoke, heat: g.heat, sigma: sigmaOf(def, film), mean: sum / 65025 / g.smoke.length, part: { lo: g.lo.map((v, c) => v / film.cells[c]) as Vec3, size: g.n.map((v, c) => v / film.cells[c]) as Vec3 } }
}
/** Un velo de nada vale por nada: lo que solo brilla también se cruza. */
const sigmaOf = (def: VolumeDef, film: GasFilm): number => (film.deep > 0 && def.opacity > 0 ? -Math.log(1 - Math.min(0.99999, def.opacity)) / film.deep : 1e-9)

/** De dónde sale su luz y cuánta es (glowOf, en volume/recipe.ts): `n` puntos repartidos según lo que da cada sitio. */
export function gasGlow(def: VolumeDef, n: number): { points: Vec3[]; intensity: Vec3; spread?: number } {
  const film = def.film!, g = def.now === undefined ? frameOf(film, film.best) : gasAt(film, def.now), total: Vec3 = [0, 0, 0], points: Vec3[] = []
  if (!g.heat) return { points, intensity: total }
  const ramp = rampOf(def), light = new Float32Array(256), [nx, ny, nz] = g.n, cell = def.size.map((s, c) => s / film.cells[c]) as Vec3, room = cell[0] * cell[1] * cell[2], count = new Float64Array(256)
  for (let h = 0; h < 256; h++) { const s = stop(h); for (let c = 0; c < 3; c++) light[h] += ramp[s * 3 + c] }
  // Por capas: cuánto da cada una, y dónde está el centro de lo que da
  const layers = new Float64Array(nz * 3)
  let sum = 0, far = 0
  for (let z = 0, i = 0; z < nz; z++) { let w = 0, wx = 0, wy = 0; const was = far; for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++, i++) { const h = g.heat[i], e = light[h]; if (!e) continue; count[h]++; w += e; wx += e * x; wy += e * y; far += e * (x * x + y * y) } layers.set([w, wx, wy], z * 3); sum += w; far = w ? was + Math.max(0, far - was - (wx * wx + wy * wy) / w) : was }
  if (!sum) return { points, intensity: total }
  for (let h = 0; h < 256; h++) if (count[h]) for (let c = 0; c < 3; c++) total[c] += count[h] * ramp[stop(h) * 3 + c] * room
  for (let k = 0, z = 0, seen = 0; k < n; k++) {
    let w = 0, wx = 0, wy = 0, wz = 0
    for (const end = (sum * (k + 1)) / n; z < nz && (seen < end * (1 - 1e-9) || !w); z++) { const e = layers[z * 3]; seen += e; w += e; wx += layers[z * 3 + 1]; wy += layers[z * 3 + 2]; wz += e * z }
    if (w) points.push([(g.lo[0] + wx / w + 0.5) * cell[0] - def.size[0] / 2, (g.lo[1] + wy / w + 0.5) * cell[1] - def.size[1] / 2, (g.lo[2] + wz / w + 0.5) * cell[2]])
  }
  return { points, intensity: total, spread: Math.max(0.5, Math.sqrt(far / sum)) * cell[0] }
}
const stop = (heat: number): number => Math.min(STOPS - 1, Math.round((heat / 100 / HOTTEST) * (STOPS - 1)))

const levels = new WeakMap<object, number>()
/** Lo viva que se ve su parte más clara, mirada de frente: siempre la del fotograma que mejor lo enseña, para que la exposición no baile. */
export function gasLevel(def: VolumeDef): number {
  const known = levels.get(def.glow!)
  if (known !== undefined) return known
  const film = def.film!, g = frameOf(film, film.best), ramp = rampOf(def), [nx, ny, nz] = g.n, dy = def.size[1] / film.cells[1], sums = new Float64Array(nx * nz)
  if (g.heat) for (let z = 0, i = 0; z < nz; z++) for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++, i++) { const s = stop(g.heat[i]) * 3; sums[x + nx * z] += Math.max(ramp[s], ramp[s + 1], ramp[s + 2]) * dy }
  const lit = [...sums].filter((v) => v > 0).sort((a, b) => a - b), level = lit.length ? lit[Math.floor(0.8 * (lit.length - 1))] : 0
  levels.set(def.glow!, level)
  return level
}
