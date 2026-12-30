// Por dónde corre lo que arrastra el viento (drift.ts): el suelo visto desde arriba, en una rejilla. La capa pasa por encima de los hoyos, sigue recta al
// llegar a un canto y se queda a la sombra de lo que tenga delante del sol. Se hace una vez por escena: en un vídeo solo cambia el segundo.

import type { DriftDef } from "../core/scene.ts"
import { type Obj, type State, isShown, restMesh, restTriangles, worldMatrix } from "../core/doc.ts"
import { gid } from "../core/ident.ts"
import { hexToLinear } from "../tex/color.ts"
import { CELL, DRIFT } from "./drift.ts"
import { envOnGround } from "./env.ts"
import { LIGHT_STRIDE, lightCount, sampleLight } from "./lights.ts"
import { type EnvData, LS, LS_SIZE } from "./types.ts"

/** Casillas por el lado largo de la rejilla. */
const SIDE = 224
type Ground = { x0: number; y0: number; cell: number; nx: number; ny: number; /** Lo más alto por donde va. */ top: number; map: Float32Array }
const NOWHERE = -1e9

/** Lo alto del suelo visto desde arriba, en una rejilla: el punto más alto de cada casilla. */
function heights(state: State, on: readonly Obj[]): { x0: number; y0: number; cell: number; nx: number; ny: number; Z: Float32Array } | null {
  const lists = on.map((o) => {
    const { P, corner } = restTriangles(o), m = worldMatrix(state, o), Q = new Float32Array(P.length)
    for (let i = 0; i < P.length; i += 3) for (let c = 0; c < 3; c++) Q[i + c] = m[c] * P[i] + m[4 + c] * P[i + 1] + m[8 + c] * P[i + 2] + m[12 + c]
    return { Q, corner }
  })
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
  for (const { Q } of lists) for (let i = 0; i < Q.length; i += 3) (x0 = Math.min(x0, Q[i])), (x1 = Math.max(x1, Q[i])), (y0 = Math.min(y0, Q[i + 1])), (y1 = Math.max(y1, Q[i + 1]))
  if (!(x1 - x0 > 1e-6 && y1 - y0 > 1e-6)) return null
  const cell = Math.max(x1 - x0, y1 - y0) / SIDE, nx = Math.max(2, Math.ceil((x1 - x0) / cell)), ny = Math.max(2, Math.ceil((y1 - y0) / cell)), Z = new Float32Array(nx * ny).fill(NOWHERE)
  const put = (i: number, j: number, z: number): void => { if (i >= 0 && j >= 0 && i < nx && j < ny && z > Z[j * nx + i]) Z[j * nx + i] = z }
  for (const { Q, corner } of lists) {
    for (let i = 0; i < Q.length; i += 3) put(Math.floor((Q[i] - x0) / cell), Math.floor((Q[i + 1] - y0) / cell), Q[i + 2])
    // Los triángulos más grandes que una casilla dejan centros sin vértices cerca
    for (let t = 0; t < corner.length; t += 3) {
      const a = corner[t] * 3, b = corner[t + 1] * 3, c = corner[t + 2] * 3, ax = (Q[a] - x0) / cell - 0.5, ay = (Q[a + 1] - y0) / cell - 0.5, bx = (Q[b] - x0) / cell - 0.5, by = (Q[b + 1] - y0) / cell - 0.5, cx = (Q[c] - x0) / cell - 0.5, cy = (Q[c + 1] - y0) / cell - 0.5
      const i0 = Math.ceil(Math.min(ax, bx, cx)), i1 = Math.floor(Math.max(ax, bx, cx)), j0 = Math.ceil(Math.min(ay, by, cy)), j1 = Math.floor(Math.max(ay, by, cy))
      if (i0 > i1 || j0 > j1) continue
      const area = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay)
      if (Math.abs(area) < 1e-9) continue
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
        const u = ((bx - i) * (cy - j) - (cx - i) * (by - j)) / area, v = ((cx - i) * (ay - j) - (ax - i) * (cy - j)) / area, w = 1 - u - v
        if (u >= -1e-6 && v >= -1e-6 && w >= -1e-6) put(i, j, u * Q[a + 2] + v * Q[b + 2] + w * Q[c + 2])
      }
    }
  }
  return { x0: x0 + cell / 2, y0: y0 + cell / 2, cell, nx, ny, Z }
}

/** Lleva cada altura en una dirección, bajando `drop` por metro: lo que cae más deprisa que eso se queda debajo. `off`: cuántos metros hace que se separó del suelo. */
function carried(Z: Float32Array, nx: number, ny: number, cell: number, dx: number, dy: number, drop: number): { path: Float32Array; off: Float32Array } {
  const path = Z.slice(), off = new Float32Array(Z.length), wide = Math.abs(dx) >= Math.abs(dy), long = wide ? nx : ny, across = wide ? ny : nx, main = wide ? dx : dy, side = (wide ? dy : dx) / Math.abs(main), far = cell / Math.abs(main), fall = drop * far
  const at = (k: number, q: number): number => (wide ? q * nx + k : k * nx + q)
  for (let s = 1; s < long; s++) {
    const k = main > 0 ? s : long - 1 - s, before = main > 0 ? k - 1 : k + 1
    for (let q = 0; q < across; q++) {
      const from = q - side, f = Math.floor(from), w = from - f
      if (f < 0 || f + 1 >= across + (w > 0 ? 0 : 1)) continue
      const p = at(before, f), a = path[p], b = w > 0 ? path[at(before, f + 1)] : a, o = at(k, q)
      // Junto a donde no hay nada no se mezcla: vale el que haya
      const z = a <= NOWHERE / 2 ? b : b <= NOWHERE / 2 ? a : a + (b - a) * w
      if (z > NOWHERE / 2 && z - fall > path[o]) (path[o] = z - fall), (off[o] = off[p] + (w > 0 ? (off[at(before, f + 1)] - off[p]) * w : 0) + far)
    }
  }
  return { path, off }
}
/** La media de alrededor, sin contar donde no hay nada. */
function softened(Z: Float32Array, nx: number, ny: number, r: number): Float32Array {
  let from = Z
  for (const step of [1, nx]) {
    const to = new Float32Array(Z.length), last = step === 1 ? nx : ny
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const o = j * nx + i, k = step === 1 ? i : j
      let sum = 0, n = 0
      for (let q = Math.max(-r, -k); q <= Math.min(r, last - 1 - k); q++) { const z = from[o + q * step], w = r + 1 - Math.abs(q); if (z > NOWHERE / 2) (sum += z * w), (n += w) }
      to[o] = from[o] > NOWHERE / 2 && n ? sum / n : NOWHERE
    }
    from = to
  }
  return from
}

const known = new Map<string, Ground | null>()
/** El suelo por el que corre: por qué altura va la capa, cuánta queda y dónde le da el sol. Se guarda lo último: en un vídeo no cambia. */
function groundOf(state: State, on: readonly Obj[], d: DriftDef, dir: readonly number[], sun: readonly number[] | null): Ground | null {
  const key = JSON.stringify([on.map((o) => [gid(restMesh(o)), [...worldMatrix(state, o)]]), dir, sun, d.height])
  if (known.has(key)) return known.get(key)!
  const g = heights(state, on)
  let made: Ground | null = null
  if (g) {
    const { nx, ny, cell, Z } = g, n = nx * ny, map = new Float32Array(n * CELL)
    // La capa no baja a los hoyos: pasa por encima de lo que mide menos que ella. Y al acabarse el suelo sigue recta, cayendo poco a poco
    const soft = softened(Z, nx, ny, Math.max(1, Math.round((1.5 * d.height) / cell))), { path, off } = carried(soft, nx, ny, cell, dir[0], dir[1], 0.6)
    const flat = sun ? Math.hypot(sun[0], sun[1]) : 0, shade = sun && sun[2] > 0 && flat > 1e-6 ? carried(Z, nx, ny, cell, -sun[0] / flat, -sun[1] / flat, sun[2] / flat).path : null
    let low = Infinity, top = -Infinity
    for (let i = 0; i < n; i++) if (path[i] > NOWHERE / 2) (low = Math.min(low, path[i])), (top = Math.max(top, path[i]))
    for (let i = 0; i < n; i++) {
      const z = path[i], there = z > NOWHERE / 2
      map[i * CELL] = there ? z : low
      map[i * CELL + 1] = there ? Math.exp(-off[i] / (40 * d.height)) : 0
      map[i * CELL + 2] = sun ? (shade && shade[i] > NOWHERE / 2 ? shade[i] : low - 1) : 1e6
    }
    made = { x0: g.x0, y0: g.y0, cell, nx, ny, top, map }
  }
  known.set(key, made)
  if (known.size > 3) known.delete(known.keys().next().value!)
  return made
}

/** Cuánta hay en un segundo: un número, o entre los puntos de una lista. */
export function driftAt(amount: DriftDef["amount"], t: number): number {
  if (typeof amount === "number") return amount
  let i = amount.findIndex(([s]) => s > t)
  if (i < 0) return amount.at(-1)![1]
  if (!i) return amount[0][1]
  const [a, u] = amount[i - 1], [b, v] = amount[i]
  return u + ((v - u) * (t - a)) / (b - a)
}

/** Lo que necesita el revelado, o null si no hay. `L`: los soles de la escena (`packLights`); `floor`: la altura del suelo, si no se dice por dónde corre. */
export function packDrift(state: State, env: EnvData, L: Float64Array, floor: number): Float32Array | null {
  const d = state.scene.drift
  if (!d) return null
  const now = d.now ?? 0, amount = Math.min(0.99, Math.max(0, driftAt(d.amount, now))), speed = Math.hypot(d.wind[0], d.wind[1])
  const on = (d.on ?? []).flatMap((id) => state.objects.get(id) ?? []).filter((o) => o.kind === "mesh" && o.mesh && isShown(state, o))
  // Sin el suelo por el que corría no hay dónde
  if (!(amount > 0) || (d.on && !on.length)) return null
  const dir = speed > 1e-6 ? [d.wind[0] / speed, d.wind[1] / speed] : [1, 0], ls = new Float64Array(LS_SIZE), sky = envOnGround(env), tint = [0, 0, 0]
  // El sol que más alumbra: su luz de frente y hacia dónde está
  let sun: number[] | null = null, most = 0
  const E = [0, 0, 0]
  for (let i = 0; i < lightCount(L); i++) if (sampleLight(L, i, 0, 0, 0, 0.5, 0.5, ls)) {
    const k = 1 / (ls[LS.PDF] || 1), o = i * LIGHT_STRIDE + 4, l = (ls[LS.R] + ls[LS.G] + ls[LS.B]) * k
    if (l <= most) continue
    most = l
    sun = [-L[o], -L[o + 1], -L[o + 2]]
    for (let c = 0; c < 3; c++) E[c] = ls[LS.R + c] * k
  }
  const g = d.on ? groundOf(state, on, d, dir, sun) : null, A = new Float32Array(DRIFT + (g ? g.map.length : CELL * 4))
  hexToLinear(d.color, tint)
  // Sin decir por dónde corre, un suelo llano de cien metros a cada lado
  A.set(g ? [g.x0, g.y0, 1 / g.cell, g.nx, g.ny] : [-100, -100, 1 / 200, 2, 2])
  A.set([dir[0], dir[1], speed * now, now, d.height, -Math.log(1 - amount) / d.height, d.size, -0.45 + 0.7 * d.gust, d.seed, d.reach, (g ? g.top : floor) + 3 * d.height], 5)
  for (let c = 0; c < 3; c++) (A[16 + c] = (sky[c] / Math.PI) * tint[c]), (A[19 + c] = (E[c] / (4 * Math.PI)) * tint[c])
  A.set(sun ?? [0, 0, 1], 22)
  if (g) A.set(g.map, DRIFT)
  else for (let i = 0; i < 4; i++) A.set([floor, 1, sun ? floor - 1 : 1e6], DRIFT + i * CELL)
  return A
}
