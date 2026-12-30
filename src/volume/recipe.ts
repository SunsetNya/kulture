// Humo, vapor, nubes, polvo y fuego: de una receta corta (qué forma, de qué tamaño, cuánto tapa, cómo se deshilacha) a
// una rejilla de densidad que el render cruza rayo a rayo. En el documento solo va la receta; la rejilla se calcula la
// primera vez que hace falta y se recuerda mientras la receta no cambie.

import type { Vec3 } from "../math/vec.ts"
import type { VolumeDef, VolumeShape } from "../core/scene.ts"
import { fbm, noise3 } from "../tex/noise.ts"
import { gridAt } from "../render/haze.ts"
import { bakeGas, gasGlow } from "../gas/glow.ts"

/** Una receta ya convertida en rejilla. `grid`: (v / 255)² de la densidad máxima, por capas y con x más rápido. */
export type Baked = {
  cells: Vec3
  grid: Uint8Array
  /** Extinción por metro (del objeto) donde es más denso, y densidad media de la caja. */
  sigma: number
  mean: number
  /** Solo lo simulado: qué trozo de la caja ocupa la rejilla (de 0 a 1) y cuánto calor hay en cada celda, en centésimas. */
  part?: { readonly lo: Vec3; readonly size: Vec3 }
  heat?: Uint8Array | null
}

/** `curl`: lo que miden sus remolinos grandes, en partes de su lado menor. */
type Preset = { does: string; curl?: number } & Pick<VolumeDef, "shape" | "size" | "opacity" | "color" | "forward" | "billow" | "soft" | "glow"> & { /** Lo que sube por segundo con la altura de fábrica. */ readonly speed: number; /** Hacia dónde se va, y en cuántas celdas, si no son las de siempre. */ readonly wind?: readonly [number, number]; readonly cells?: number }
/** Aspectos ya resueltos. Todo se puede cambiar después. */
export const LOOKS: Record<string, Preset> = {
  smoke: { does: "columna de humo que sube, se ladea y se abre", shape: "plume", size: [1.8, 1.8, 2], opacity: 0.8, color: "#9a9da3", forward: 0.3, billow: 0.6, soft: 0.45, curl: 0.17, glow: null, speed: 0.7 },
  steam: { does: "vapor fino y blanco: una taza, una olla", shape: "plume", size: [0.2, 0.2, 0.25], opacity: 0.4, color: "#ffffff", forward: 0.45, billow: 0.62, soft: 0.8, curl: 0.2, glow: null, speed: 0.12 },
  cloud: { does: "nube de algodón con la base plana", shape: "cloud", size: [10, 6, 4], opacity: 0.9999, color: "#ffffff", forward: 0.55, billow: 0.7, soft: 0.12, curl: 0.15, glow: null, speed: 0.12 },
  mist: { does: "bruma pareja que llena una caja", shape: "box", size: [4, 4, 1], opacity: 0.4, color: "#ffffff", forward: 0.4, billow: 0.4, soft: 1, glow: null, speed: 0.06 },
  groundfog: { does: "niebla baja: jirones que corren a ras de suelo y tapan los pies", shape: "bank", size: [14, 14, 0.9], opacity: 0.88, color: "#ffffff", forward: 0.4, billow: 0.85, soft: 1, curl: 1.8, glow: null, speed: 0.01, wind: [0.22, 0.08], cells: 160 },
  dust: { does: "nube de polvo", shape: "ball", size: [2, 2, 1.2], opacity: 0.6, color: "#c7a983", forward: 0.35, billow: 0.7, soft: 0.7, glow: null, speed: 0.15 },
  fire: { does: "llama: da luz de verdad", shape: "flame", size: [0.5, 0.5, 0.9], opacity: 0.45, color: "#000000", forward: 0, billow: 0.65, soft: 0.6, glow: { color: "#ffa336", edge: "#ff3000", strength: 12, reach: 25 }, speed: 1.5 },
}
export const SHAPES: readonly VolumeShape[] = ["plume", "flame", "cloud", "ball", "box", "cylinder", "bank"]

const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v)
const step = (a: number, b: number, v: number): number => {
  const t = clamp01((v - a) / (b - a))
  return t * t * (3 - 2 * t)
}
/** Ruido de bollos (0..1): redondeado por arriba y con surcos, como el humo denso o una coliflor. */
function puffs(x: number, y: number, z: number, octaves: number, seed: number): number {
  let sum = 0, amp = 1, norm = 0
  for (let o = 0; o < octaves; o++) {
    const n = noise3(x, y, z, seed + o * 131)
    sum += amp * (n < 0 ? -n : n)
    norm += amp
    amp *= 0.5
    x *= 2.03
    y *= 2.03
    z *= 2.03
  }
  const v = (sum / norm) * 2.2
  return v > 1 ? 1 : v
}
/** Números al azar repetibles. */
function dice(seed: number): () => number {
  let a = (seed * 0x9e3779b1) | 0
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** Cuánto se está dentro de la forma en un punto de la caja (x, y de −1 a 1; h, la altura, de 0 a 1): 1 en el corazón, 0 en el borde. */
type Inside = (x: number, y: number, h: number) => number
/** `up`: cuántas veces su altura ha subido ya lo que sale; `t`, los segundos que lleva. */
function insideOf(def: VolumeDef, up = 0, t = 0): Inside {
  const s = def.seed
  switch (def.shape) {
    case "ball":
      return (x, y, h) => 1 - Math.hypot(x, y, 2 * h - 1)
    case "box":
      return (x, y, h) => Math.min(1 - Math.abs(x), 1 - Math.abs(y), 1 - Math.abs(2 * h - 1))
    case "bank":
      // Un manto: espeso en el suelo, y por los lados se acaba poco a poco
      return (x, y, h) => Math.min(1.5 * Math.min(1 - Math.abs(x), 1 - Math.abs(y)), 1 - h)
    case "cylinder":
      return (x, y, h) => Math.min(1 - Math.hypot(x, y), 1 - Math.abs(2 * h - 1))
    case "plume":
      // Sube, se ladea y se abre; arriba se deshace
      return (x, y, h) => {
        const wave = (h - up) * 1.7, cx = 0.75 * h * noise3(wave, 3.1, 0.5, s), cy = 0.75 * h * noise3(wave, 9.7, 4.5, s), r = 0.13 + 0.55 * Math.pow(h, 0.85)
        return 1 - Math.hypot(x - cx, y - cy) / r - 0.9 * step(0.6, 1, h)
      }
    case "flame": {
      // Varias lenguas que salen de la misma base, cada una con su altura y su balanceo, y todas acabadas en punta
      const roll = dice(s + 3), tongues: number[] = []
      for (let i = 0; i < 7; i++) {
        const a = i * 2.4 + roll(), d = i ? 0.2 + 0.28 * roll() : 0.05
        // Cada una crece y se encoge por su cuenta, a varios golpes por segundo
        const beat = t ? 1 + (i ? 0.75 : 0.45) * noise3(up * 2.2, i * 5.3, 1.5, s + 9) : 1
        tongues.push(Math.cos(a) * d, Math.sin(a) * d, Math.min(i ? 1 : 0.97, (i ? 0.42 + 0.42 * roll() : 0.95) * beat), i ? 0.24 + 0.14 * roll() : 0.42)
      }
      return (x, y, h) => {
        let best = 0
        for (let i = 0; i < tongues.length; i += 4) {
          const part = h / tongues[i + 2]
          if (part >= 1) continue
          // Se juntan al subir, porque el aire entra por los lados, y se retuercen más cuanto más arriba
          const near = 1 - 0.55 * part, sway = 0.3 * part, r = tongues[i + 3] * 1.75 * Math.sqrt(part + 0.05) * Math.pow(1 - part, 0.8)
          const wave = part * 1.8 - up * 1.8, dx = x - tongues[i] * near - sway * noise3(wave, i * 1.3, 0.5, s), dy = y - tongues[i + 1] * near - sway * noise3(wave, i * 1.3, 7.5, s), v = 1 - Math.sqrt(dx * dx + dy * dy) / r
          if (v > best) best = v
        }
        return best
      }
    }
    case "cloud": {
      const roll = dice(s + 11), balls: number[] = []
      for (let i = 0; i < 16; i++) {
        const a = roll() * 2 * Math.PI, d = Math.sqrt(roll()) * 0.62, r = 0.26 + 0.24 * roll() * (1 - d)
        balls.push(Math.cos(a) * d, Math.sin(a) * d, Math.min(1 - r * 0.8, r * 0.5 + roll() * 0.55 * (1 - d)), r)
      }
      return (x, y, h) => {
        let best = 0
        for (let i = 0; i < balls.length; i += 4) {
          // La altura cuenta el doble: la caja va de 0 a 1 hacia arriba y de −1 a 1 a los lados
          const dx = x - balls[i], dy = y - balls[i + 1], dz = (h - balls[i + 2]) * 1.3, v = 1 - Math.sqrt(dx * dx + dy * dy + dz * dz) / balls[i + 3]
          if (v > best) best = v
        }
        return Math.min(best * 1.6, h / 0.12)
      }
    }
    case "gas":
      return () => 0
    case "body": {
      const b = def.body!, [nx, ny, nz] = b.cells, g = Buffer.from(b.data, "base64")
      return (x, y, h) => Math.sqrt(gridAt(g, nx, ny, nz, (x + 1) / 2, (y + 1) / 2, h))
    }
  }
}

const baked = new WeakMap<VolumeDef, Baked>()
/** La rejilla de una receta. */
export function bakeVolume(def: VolumeDef): Baked {
  let b = baked.get(def)
  if (!b) baked.set(def, (b = def.film ? bakeGas(def, def.film) : def.flow && def.now !== undefined ? bakeNow(def, def.flow, def.now) : bake(calm(def)).made))
  return b
}
/** La misma receta sin moverse: con todo su humo, aunque en el segundo 0 aún no haya salido. */
const calm = ({ now: _n, flow: _f, ...rest }: VolumeDef): VolumeDef => rest
/** Lo mismo sin el momento: de ahí sale cuánto tapa, que no puede ir y venir de un fotograma a otro. */
const stills = new WeakMap<object, { def: VolumeDef; made: ReturnType<typeof bake> }>()
function bakeNow(def: VolumeDef, flow: NonNullable<VolumeDef["flow"]>, now: number): Baked {
  // La receta es la misma en todos los instantes: su `size` y su `flow` son los mismos objetos
  let still = stills.get(flow)
  const rest = calm(def), key = JSON.stringify(rest)
  if (!still || JSON.stringify(still.def) !== key) stills.set(flow, (still = { def: rest, made: bake(rest) }))
  const { made } = bake(def, now, still.made.top)
  return { ...made, sigma: still.made.made.sigma }
}

/** Celdas de la rejilla por lado: `cells` en el lado mayor y las que tocan en los demás. */
export function cellsOf(def: Pick<VolumeDef, "size" | "cells">): Vec3 {
  const side = Math.max(...def.size) / def.cells
  return def.size.map((s) => Math.max(4, Math.ceil(s / side - 1e-9))) as Vec3
}

/** `now`: en qué segundo. `full`: lo más denso que tiene la receta, si ya se sabe. */
function bake(def: VolumeDef, now = 0, full = 0): { made: Baked; top: number } {
  const cells = cellsOf(def), [nx, ny, nz] = cells, [sx, sy, sz] = def.size, { speed, wind: [gustX, gustY], start, end } = def.flow ?? { speed: 0, wind: [0, 0], start: null, end: null }
  // Lo que ha subido lo que sale, y por dónde van el primer humo y el último: de ahí para arriba y para abajo no hay nada
  const rose = speed * now, first = start === null ? Infinity : (speed * (now - start)) / sz, last = end === null ? -Infinity : (speed * (now - end)) / sz, flame = def.shape === "flame", dying = flame ? Math.min(1, Math.max(0, first * 2)) * Math.min(1, Math.max(0, 1 - 1.5 * last)) : 1
  const inside = insideOf(def, rose / sz, now), grid = new Uint8Array(nx * ny * nz), columns = new Float64Array(nx * nz)
  // Lo que miden los remolinos, y cuánto se estiran hacia arriba en lo que sube
  const k = 1 / def.grain, rise = def.shape === "plume" ? 0.65 : def.shape === "flame" ? 0.4 : 1, soft = 0.04 + 0.96 * def.soft, rough = def.billow
  let sum = 0
  for (let z = 0; z < nz; z++) {
    const h = (z + 0.5) / nz, tall = flame && dying < 1 ? h / Math.max(1e-6, dying) : h, gate = flame ? (dying > 0 ? 1 : 0) : (first === Infinity ? 1 : 1 - step(first - 0.18, first, h)) * (last === -Infinity ? 1 : step(last, last + 0.22, h))
    if (!(gate > 0) || tall >= 1) continue
    // Arriba el humo se reparte en más sitio; la llama se consume
    const thin = def.shape === "plume" ? 1 - 0.7 * h : def.shape === "flame" ? 1 - 0.35 * h : 1
    for (let y = 0; y < ny; y++) {
      const v = ((y + 0.5) / ny) * 2 - 1
      for (let x = 0; x < nx; x++) {
        const u = ((x + 0.5) / nx) * 2 - 1, s = inside(u, v, tall)
        if (!(s > 0)) continue
        let e = s, d = 1
        if (rough > 0) {
          const px = (u * sx * 0.5 - gustX * now) * k, py = (v * sy * 0.5 - gustY * now) * k, pz = (h * sz - rose) * k * rise, qx = px + 0.35 * rose * k, qz = pz + 0.45 * rose * k * rise
          // Un ruido ancho retuerce a los demás: así se enrosca en vez de parecer grano. Al subir va más despacio que ellos, y se van deshaciendo
          const wx = 0.7 * noise3(qx * 0.6, py * 0.6, qz * 0.6, def.seed + 5), wy = 0.7 * noise3(qx * 0.6 + 31, py * 0.6, qz * 0.6, def.seed + 6), wz = 0.7 * noise3(qx * 0.6, py * 0.6 + 17, qz * 0.6, def.seed + 7)
          const n = puffs(px + wx, py + wy, pz + wz, 5, def.seed)
          e = s - rough * 0.85 * (1 - n)
          if (!(e > 0)) continue
          d = 1 - rough * 0.6 * fbm(px * 1.7 + wy, py * 1.7 + wz, pz * 1.7 + wx, 3, 0.5, 2, def.seed + 40)
        }
        // Junto a las paredes de la caja no queda nada: nunca se ve cortado
        const wall = Math.min(1 - Math.abs(u), 1 - Math.abs(v), def.shape === "bank" ? 1 - h : 2 * Math.min(h, 1 - h))
        d *= step(0, soft, e) * thin * gate * (def.shape === "flame" ? step(0, 0.05, wall) : step(0, 0.08, wall))
        grid[x + nx * (y + ny * z)] = Math.round(Math.sqrt(clamp01(d)) * 255)
      }
    }
  }
  // Lo más denso, al máximo de la escala
  let top = full
  if (!full) for (let i = 0; i < grid.length; i++) if (grid[i] > top) top = grid[i]
  if (top && top < 255) for (let i = 0; i < grid.length; i++) grid[i] = Math.min(255, Math.round((grid[i] * 255) / top))
  for (let z = 0, i = 0; z < nz; z++) for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++, i++) {
    const d = (grid[i] / 255) ** 2
    sum += d
    columns[x + nx * z] += (d * sy) / ny
  }
  // Un manto tapa lo mismo ocupe un patio o un valle: cuenta lo que se cruza de él mirando a lo largo de dieciséis veces su alto
  if (def.shape === "bank") for (let i = 0; i < columns.length; i++) columns[i] *= (16 * sz) / sy
  return { made: { cells, grid, sigma: full ? 0 : sigmaFor(columns, def.opacity), mean: sum / grid.length }, top }
}

/** La extinción con la que, mirado de frente, tapa lo pedido en su parte espesa (las columnas que llegan a la mitad de la más densa). */
function sigmaFor(columns: Float64Array, opacity: number): number {
  let top = 0
  for (const c of columns) if (c > top) top = c
  if (!(top > 0) || !(opacity > 0)) return 0
  const thick = columns.filter((c) => c >= top / 2), covers = (s: number): number => thick.reduce((n, c) => n + 1 - Math.exp(-s * c), 0) / thick.length
  let lo = 0, hi = 1 / top
  while (covers(hi) < opacity) hi *= 2
  for (let i = 0; i < 50; i++) {
    const m = (lo + hi) / 2
    if (covers(m) < opacity) lo = m
    else hi = m
  }
  return (lo + hi) / 2
}

/**
 * De dónde sale la luz de un volumen que brilla: `n` puntos de su caja (en sus metros) repartidos según lo que da cada
 * sitio, y la intensidad total por color (W/sr) sin contar lo que se tapa a sí mismo.
 */
export function glowOf(def: VolumeDef, n: number, hot: ArrayLike<number>, edge: ArrayLike<number>): { points: Vec3[]; intensity: Vec3; /** Metros por los que se reparte alrededor de cada punto. */ spread?: number } {
  if (def.film) return gasGlow(def, n)
  const b = bakeVolume(def), [nx, ny, nz] = b.cells, [sx, sy, sz] = def.size, cell = (sx / nx) * (sy / ny) * (sz / nz)
  const total: Vec3 = [0, 0, 0], sums = new Float64Array(b.grid.length)
  let sum = 0
  for (let i = 0; i < b.grid.length; i++) {
    const d = (b.grid[i] / 255) ** 2
    if (d) for (let c = 0; c < 3; c++) {
      const e = b.sigma * d * (edge[c] + (hot[c] - edge[c]) * d) * cell
      total[c] += e
      sum += e
    }
    sums[i] = sum
  }
  const points: Vec3[] = []
  // Uno en medio de cada n-ésima parte de la luz, de abajo arriba, y dentro de esa altura el centro de lo que brilla
  for (let k = 0, i = 0; k < n && sum > 0; k++) {
    let wx = 0, wy = 0, wz = 0, w = 0
    for (const end = (sum * (k + 1)) / n; i < sums.length && (sums[i] < end || !w); i++) {
      const e = sums[i] - (i ? sums[i - 1] : 0)
      if (!e) continue
      wx += e * (((i % nx) + 0.5) / nx - 0.5) * sx
      wy += e * (((Math.floor(i / nx) % ny) + 0.5) / ny - 0.5) * sy
      wz += e * ((Math.floor(i / (nx * ny)) + 0.5) / nz) * sz
      w += e
    }
    if (w) points.push([wx / w, wy / w, wz / w])
  }
  return { points, intensity: total }
}
