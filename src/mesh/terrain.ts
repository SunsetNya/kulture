// La malla de un terreno: cuadros más pequeños cuanto más cerca de donde se mira. El sitio de cada punto lo calcula crag.ts; aquí se decide dónde hacen falta.
//
// La superficie se parte en losetas de N × N cuadros, y cada una en cuatro mientras sus cuadros se vean mayores de lo pedido (un árbol de cuatro ramas).
// Dos vecinas se llevan como mucho una división, y en el borde común la fina se salta uno de cada dos puntos: no quedan rendijas.

import { type Vec3, hypot } from "../math/vec.ts"
import { room, scratch, share } from "../side/pool.ts"
import type { Crags, CragWork } from "./crag.ts"
import { PolyMesh } from "./mesh.ts"
import { lazily } from "../core/lazy.ts"

const crag = lazily(import.meta.url)<typeof import("./crag.ts")>("./crag.ts")

/** Cuadros por lado de una loseta. */
const N = 16

export type Look = {
  /** El trozo de suelo: desde dónde y hasta dónde. */
  readonly min: readonly [number, number]
  readonly max: readonly [number, number]
  /** El contorno del trozo, si no es un rectángulo: x e y de cada esquina, seguidas. */
  readonly outline?: Float64Array
  /** Desde dónde se mira. Sin él, cuadros iguales en todas partes. */
  readonly near?: Vec3
  /** Cuántos triángulos, más o menos. */
  readonly faces: number
  /** El cuadro más pequeño que se hace, en metros. */
  readonly finest: number
  /** Lo que queda por debajo no se hace. */
  readonly floor?: number
  /** Cuánto más basto va lo que no se ve desde `near`. */
  readonly hidden: number
}
export type Terrain = { mesh: PolyMesh; snow: Float32Array; crack: Float32Array | null; /** Lo que mide un cuadro visto desde `near`, en metros por metro de distancia (sin `near`, en metros). */ grain: number; /** Lo que se aparta de su altura la cresta que más. */ off: number }

/** Calcula unos puntos sueltos. */
function pointsOf(s: Crags, xy: Float64Array, cell: number | Float32Array, plain: boolean): Float64Array {
  return scratch(() => {
    const n = xy.length / 2, d: CragWork = { s, xy, cell: typeof cell === "number" ? new Float32Array(n).fill(cell) : cell, P: room(Float64Array, n * 3), snow: null, crack: null, N: null, plain }
    share("terrainPoints", crag().terrainPoints, d, n)
    return Float64Array.from(d.P)
  })
}

/**
 * Las crestas, corregidas para que la superficie terminada pase por sus puntos: el ruido y los barrancos las mueven, y una cumbre tiene que quedar donde se
 * ha dicho. Primero se deshace lo que las tuerce y después, unas cuantas veces, se les suma lo que les falte de altura.
 */
export function pinned(s: Crags, cell: number): { s: Crags; off: number } {
  const n = s.spans.length / crag().SPAN, want = new Float64Array(n * 6)
  if (!n) return { s, off: 0 }
  for (let q = 0; q < n; q++) want.set(s.spans.subarray(q * crag().SPAN, q * crag().SPAN + 6), q * 6)
  const spans = s.spans.slice(), at = new Float64Array(n * 4)
  for (let e = 0; e < n * 2; e++) at.set([want[e * 3], want[e * 3 + 1]], e * 2)
  for (let e = 0; e < n * 2; e++) spans.set(crag().twisted(s, at[e * 2], at[e * 2 + 1]), (e >> 1) * crag().SPAN + (e & 1) * 3)
  let off = 0
  for (let turn = 0; turn < 7; turn++) {
    // Con la roca y la nieve puestas: también suben la cresta
    const now = { ...s, spans }, P = pointsOf(now, at, cell, false)
    off = 0
    // Los que comparten sitio se corrigen igual, así que siguen juntos
    for (let e = 0; e < n * 2; e++) {
      const miss = want[e * 3 + 2] - P[e * 3 + 2]
      off = Math.max(off, Math.abs(miss))
      spans[(e >> 1) * crag().SPAN + (e & 1) * 3 + 2] += 0.85 * miss
    }
    if (off < 0.5) break
  }
  return { s: { ...s, spans }, off }
}
/** Una muestra gruesa de todo el trozo: su altura, lo empinado y si se ve. Con ella se reparte la malla. */
function survey(s: Crags, look: Look) {
  const w = look.max[0] - look.min[0], d = look.max[1] - look.min[1], step = Math.max(w, d) / 384, nx = Math.max(2, Math.ceil(w / step) + 1), ny = Math.max(2, Math.ceil(d / step) + 1), xy = new Float64Array(nx * ny * 2)
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) xy.set([look.min[0] + (w * i) / (nx - 1), look.min[1] + (d * j) / (ny - 1)], (j * nx + i) * 2)
  const P = pointsOf(s, xy, step, true), H = Float64Array.from({ length: nx * ny }, (_, i) => P[i * 3 + 2]), sx = w / (nx - 1), sy = d / (ny - 1)
  const at = (x: number, y: number): number => {
    const u = Math.max(0, Math.min(nx - 1.001, (x - look.min[0]) / sx)), v = Math.max(0, Math.min(ny - 1.001, (y - look.min[1]) / sy)), i = Math.floor(u), j = Math.floor(v), k = j * nx + i, fu = u - i, fv = v - j
    return (H[k] * (1 - fu) + H[k + 1] * fu) * (1 - fv) + (H[k + nx] * (1 - fu) + H[k + nx + 1] * fu) * fv
  }
  const steep = new Float32Array(nx * ny), seen = new Uint8Array(nx * ny).fill(1)
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const a = H[j * nx + Math.min(nx - 1, i + 1)] - H[j * nx + Math.max(0, i - 1)], b = H[Math.min(ny - 1, j + 1) * nx + i] - H[Math.max(0, j - 1) * nx + i]
    steep[j * nx + i] = hypot(1, a / (2 * sx), b / (2 * sy))
  }
  if (look.near) {
    const [ex, ey, ez] = look.near, dark = new Uint8Array(nx * ny)
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const x = look.min[0] + i * sx, y = look.min[1] + j * sy, z = H[j * nx + i], far = Math.hypot(x - ex, y - ey), n = Math.min(600, Math.ceil(far / step))
      let hid = false
      for (let k = 1; k < n - 1 && !hid; k++) {
        const t = k / n, qx = ex + (x - ex) * t, qy = ey + (y - ey) * t
        if (qx < look.min[0] || qx > look.max[0] || qy < look.min[1] || qy > look.max[1]) continue
        // Holgura: lo que el detalle puede asomar por encima de lo que se ve aquí
        hid = at(qx, qy) - 0.012 * far - 0.5 * s.rock > ez + (z - ez) * t
      }
      dark[j * nx + i] = hid ? 1 : 0
    }
    // Lo que toca a algo que se ve, se ve
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      let some = false
      for (let b = Math.max(0, j - 1); b <= Math.min(ny - 1, j + 1); b++) for (let a = Math.max(0, i - 1); a <= Math.min(nx - 1, i + 1); a++) some ||= !dark[b * nx + a]
      seen[j * nx + i] = some ? 1 : 0
    }
  }
  return { nx, ny, sx, sy, H, steep, seen }
}
type Survey = ReturnType<typeof survey>

/** Las losetas: por filas de cuatro números (nivel, columna, fila y 0). `grain`: lo que puede medir un cuadro por cada metro que lo separa de quien mira. */
function tilesOf(look: Look, v: Survey, side: number, cols: number, rows: number, deep: number, grain: number, most: number): Map<number, number> | null {
  const { nx, ny, sx, sy, H, steep, seen } = v, out = new Map<number, number>(), near = look.near, floor = look.floor ?? -Infinity
  // Cada loseta, por su nivel y su sitio en la rejilla de ese nivel
  const key = (l: number, i: number, j: number): number => (j * 2 ** 21 + i) * 32 + l
  let count = 0
  const wants = (l: number, i: number, j: number): 0 | 1 | 2 => {
    const s = side / 2 ** l, x0 = look.min[0] + i * s, y0 = look.min[1] + j * s, a0 = Math.max(0, Math.floor((x0 - look.min[0]) / sx)), a1 = Math.min(nx - 1, Math.ceil((x0 + s - look.min[0]) / sx)), b0 = Math.max(0, Math.floor((y0 - look.min[1]) / sy)), b1 = Math.min(ny - 1, Math.ceil((y0 + s - look.min[1]) / sy))
    if (a0 >= nx - 1 && x0 >= look.max[0] - 1e-6) return 0
    if (b0 >= ny - 1 && y0 >= look.max[1] - 1e-6) return 0
    let high = -Infinity, least = Infinity
    const q = s / N
    const jumpA = Math.max(1, (a1 - a0) >> 3), jumpB = Math.max(1, (b1 - b0) >> 3)
    for (let b = b0; b <= b1; b += jumpB) for (let a = a0; a <= a1; a += jumpA) {
      const k = b * nx + a, z = H[k]
      if (z > high) high = z
      if (near) {
        const far = hypot(look.min[0] + a * sx - near[0], look.min[1] + b * sy - near[1], z - near[2]), fair = (Math.max(far - 0.7 * Math.max(sx, sy), 0.3 * far) * grain * (seen[k] ? 1 : look.hidden)) / Math.sqrt(steep[k])
        if (fair < least) least = fair
      } else least = Math.min(least, grain / Math.sqrt(steep[k]))
    }
    if (high < floor) return 0
    return q > Math.max(least, look.finest) && l < deep ? 2 : 1
  }
  const grow = (l: number, i: number, j: number): boolean => {
    const w = wants(l, i, j)
    if (w === 1) {
      out.set(key(l, i, j), 1)
      return (count += 2 * N * N) <= most
    }
    if (w === 2) for (let c = 0; c < 4; c++) if (!grow(l + 1, i * 2 + (c & 1), j * 2 + (c >> 1))) return false
    return true
  }
  for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) if (!grow(0, i, j)) return null
  // Que dos vecinas no se lleven más de una división
  const queue = [...out.keys()]
  while (queue.length) {
    const k = queue.pop()!
    if (!out.has(k)) continue
    const l = k % 32, i = Math.floor(k / 32) % 2 ** 21, j = Math.floor(k / 32 / 2 ** 21)
    for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const a = i + di, b = j + dj
      if (a < 0 || b < 0) continue
      for (let up = l - 2; up >= 0; up--) {
        const big = key(up, a >> (l - up), b >> (l - up))
        if (!out.has(big)) continue
        out.delete(big)
        count += 6 * N * N
        for (let c = 0; c < 4; c++) {
          const kid = key(up + 1, (a >> (l - up)) * 2 + (c & 1), (b >> (l - up)) * 2 + (c >> 1))
          out.set(kid, 1)
          queue.push(kid)
        }
        queue.push(k)
        break
      }
    }
  }
  return count <= most * 1.15 ? out : null
}

export type SnowWork = { readonly P: Float64Array; readonly N: Float32Array; readonly FV: Int32Array; readonly normal: Float32Array; readonly snow: Float32Array; readonly dust: number }

/** Hace la malla. */
export function buildTerrain(wanted: Crags, look: Look, dust: number): Terrain {
  const w = look.max[0] - look.min[0], d = look.max[1] - look.min[1], { s, off } = pinned(wanted, look.finest), v = survey(s, look)
  // Unas pocas losetas de partida, cuadradas, y las divisiones que hagan falta para llegar al cuadro más fino
  const side = Math.max(w, d) / Math.max(1, Math.round(Math.max(w, d) / Math.min(w, d)) > 4 ? 8 : 4), cols = Math.ceil(w / side - 1e-9), rows = Math.ceil(d / side - 1e-9), deep = Math.max(0, Math.min(14, Math.ceil(Math.log2(side / N / look.finest))))
  // Cuánto se puede afinar con esos triángulos
  let lo = 1e-5, hi = look.near ? 0.3 : side, tiles: Map<number, number> | null = null, grain = hi
  for (let turn = 0; turn < 22 && hi / lo > 1.02; turn++) {
    const mid = Math.sqrt(lo * hi), got = tilesOf(look, v, side, cols, rows, deep, mid, look.faces)
    if (got) (tiles = got), (grain = mid), (hi = mid)
    else lo = mid
  }
  tiles ??= tilesOf(look, v, side, cols, rows, 0, hi, Infinity)!
  return scratch(() => meshOf(s, look, tiles!, side, deep, grain, off, dust))
}

function meshOf(s: Crags, look: Look, tiles: Map<number, number>, side: number, deep: number, grain: number, off: number, dust: number): Terrain {
  const list = [...tiles.keys()].sort((a, b) => a - b), M = N + 1, most = list.length * M * M, xy = room(Float64Array, most * 2, false), cell = room(Float32Array, most, false)
  const has = (l: number, i: number, j: number): boolean => i >= 0 && j >= 0 && l >= 0 && tiles.has((j * 2 ** 21 + i) * 32 + l)
  // Los del borde se comparten: por su sitio en la rejilla más fina posible
  const shared = new Map<number, number>(), unit = 2 ** deep
  let nv = 0
  const FV = new Int32Array(list.length * N * N * 4), FO = new Int32Array(list.length * N * N + 1), own = new Int32Array(M * M)
  let nf = 0, nc = 0
  const near = look.near, inside = (x: number, y: number): boolean => {
    const o = look.outline!; let on = false
    for (let i = 0, j = o.length - 2; i < o.length; j = i, i += 2) if (o[i + 1] > y !== o[j + 1] > y && x < ((o[j] - o[i]) * (y - o[i + 1])) / (o[j + 1] - o[i + 1]) + o[i]) on = !on
    return on
  }
  for (const k of list) {
    const l = k % 32, i = Math.floor(k / 32) % 2 ** 21, j = Math.floor(k / 32 / 2 ** 21), size = side / 2 ** l, x0 = look.min[0] + i * size, y0 = look.min[1] + j * size, q = size / N, fine = unit / 2 ** l
    // ¿Es mayor la de cada lado?
    const big = (a: number, b: number): boolean => !has(l, a, b) && has(l - 1, a >> 1, b >> 1), left = big(i - 1, j), right = big(i + 1, j), front = big(i, j - 1), back = big(i, j + 1)
    for (let b = 0; b < M; b++) for (let a = 0; a < M; a++) {
      let u = a, t = b
      if ((left && !a) || (right && a === N)) t &= ~1
      if ((front && !b) || (back && b === N)) u &= ~1
      const edge = !u || !t || u === N || t === N
      let id = -1, spot = 0
      if (edge) {
        spot = (j * N + t) * fine * 2 ** 26 + (i * N + u) * fine
        id = shared.get(spot) ?? -1
      }
      if (id < 0) {
        id = nv++
        xy[id * 2] = x0 + u * q
        xy[id * 2 + 1] = y0 + t * q
        if (edge) shared.set(spot, id)
      }
      own[b * M + a] = id
    }
    for (let b = 0; b < N; b++) for (let a = 0; a < N; a++) {
      if (look.outline && !inside(x0 + (a + 0.5) * q, y0 + (b + 0.5) * q)) continue
      const p = own[b * M + a], r = own[b * M + a + 1], c = own[(b + 1) * M + a + 1], e = own[(b + 1) * M + a]
      const from = nc
      FV[nc++] = p
      if (r !== p) FV[nc++] = r
      if (c !== r) FV[nc++] = c
      if (e !== c && e !== p) FV[nc++] = e
      if (nc - from < 3) nc = from
      else FO[++nf] = nc
    }
  }
  // Fuera del contorno quedan puntos que ya no usa nadie
  if (look.outline) {
    const now = new Int32Array(nv).fill(-1)
    for (let i = 0; i < nc; i++) now[FV[i]] = 0
    let n = 0
    for (let v = 0; v < nv; v++) if (!now[v]) (now[v] = n), (xy[n * 2] = xy[v * 2]), (xy[n * 2 + 1] = xy[v * 2 + 1]), n++
    for (let i = 0; i < nc; i++) FV[i] = now[FV[i]]
    nv = n
  }
  // Lo fino que se hace el detalle va con la distancia, sin saltos de una loseta a otra
  const flat = look.near ? 0 : grain
  const P = room(Float64Array, nv * 3), snow = room(Float32Array, nv), crack = s.crack > 0 ? room(Float32Array, nv) : null, normal = room(Float32Array, nv * 3)
  for (let i = 0; i < nv; i++) cell[i] = near ? Math.max(look.finest, grain * Math.hypot(xy[i * 2] - near[0], xy[i * 2 + 1] - near[1])) : Math.max(look.finest, flat)
  const work: CragWork = { s, xy: xy.subarray(0, nv * 2), cell: cell.subarray(0, nv), P, snow, crack, N: normal, plain: false }
  share("terrainPoints", crag().terrainPoints, work, nv)
  const faces = FV.slice(0, nc), offs = FO.slice(0, nf + 1)
  if (dust > 0) powder(P, offs, faces, normal, snow, dust)
  const mesh = new PolyMesh(Float64Array.from(P), offs, faces, new Uint16Array(nf), new Uint16Array(nf), [""])
  return { mesh, snow: Float32Array.from(snow), crack: crack && Float32Array.from(crack), grain, off }
}

/** La nieve que se posa en las repisas: donde la superficie terminada queda más tumbada que la ladera en la que está. */
function powder(P: Float64Array, FO: Int32Array, FV: Int32Array, slope: Float32Array, snow: Float32Array, dust: number): void {
  const nv = snow.length, X = new Float32Array(nv * 3)
  for (let f = 0; f + 1 < FO.length; f++) {
    const k = FO[f], a = FV[k] * 3, b = FV[k + 1] * 3, c = FV[k + 2] * 3, d = (FO[f + 1] - k > 3 ? FV[k + 3] : FV[k]) * 3
    const ux = P[c] - P[a], uy = P[c + 1] - P[a + 1], uz = P[c + 2] - P[a + 2], wx = P[d] - P[b], wy = P[d + 1] - P[b + 1], wz = P[d + 2] - P[b + 2]
    const x = uy * wz - uz * wy, y = uz * wx - ux * wz, z = ux * wy - uy * wx
    for (let q = k; q < FO[f + 1]; q++) {
      const v = FV[q] * 3
      X[v] += x
      X[v + 1] += y
      X[v + 2] += z
    }
  }
  for (let i = 0; i < nv; i++) {
    const l = hypot(X[i * 3], X[i * 3 + 1], X[i * 3 + 2]) || 1, up = X[i * 3 + 2] / l, was = slope[i * 3 + 2]
    if (was > 0.93) continue
    // Lo que se tumba respecto a la ladera, y que de verdad se aguante ahí
    const t = Math.min(1, Math.max(0, (up - was - 0.1) / 0.3)) * Math.min(1, Math.max(0, (up - 0.55) / 0.2))
    snow[i] = Math.min(1, snow[i] + dust * t)
  }
}
