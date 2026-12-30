// Lo sólido visto por el aire: de unas mallas, qué caras de la rejilla están cerradas, qué celdas quedan dentro, a qué velocidad se mueve cada cara y dónde
// está la piel de lo que echa humo o fuego. Se lanzan rayos por los centros de las celdas en los tres ejes: entre dos centros con una superficie por medio no
// pasa el aire, por fina que sea.

import type { Mat4, Vec3 } from "../math/vec.ts"

/** Una malla en triángulos. Si se mueve entera, sus sitios (`poses`); si cambia de forma, sus vértices en cada fotograma (`shapes`). Quieta, ninguno. */
export type Body = {
  readonly P: Float32Array
  readonly tris: Uint32Array
  readonly poses?: readonly Mat4[]
  readonly shapes?: readonly Float32Array[]
  /** false: el aire la atraviesa (solo echa algo). */
  readonly blocks: boolean
  /** Qué fuente es (1 a 63), si echa algo. */
  readonly emits?: number
}
type Grid = { readonly n: Vec3; readonly h: number; readonly lo: Vec3 }

/** Cruces de los rayos de un eje con las superficies: en qué columna, a qué altura (en celdas), hacia dónde mira la cara y a qué velocidad va. */
class Crossings {
  n = 0
  col = new Int32Array(4096)
  at = new Float32Array(4096)
  way = new Int8Array(4096)
  v = new Float32Array(4096)
  put(col: number, at: number, way: number, v: number): void {
    if (this.n === this.col.length) for (const k of ["col", "at", "way", "v"] as const) { const old = this[k], more = new (old.constructor as any)(old.length * 2); more.set(old); (this as any)[k] = more }
    this.col[this.n] = col
    this.at[this.n] = at
    this.way[this.n] = way
    this.v[this.n++] = v
  }
  /** Los cruces por columnas, y dentro de cada una de abajo arriba. */
  sorted(columns: number): { order: Uint32Array; starts: Uint32Array } {
    const starts = new Uint32Array(columns + 1), order = new Uint32Array(this.n), fill = new Uint32Array(columns), { at, col } = this
    for (let i = 0; i < this.n; i++) starts[col[i] + 1]++
    for (let i = 0; i < columns; i++) starts[i + 1] += starts[i]
    for (let i = 0; i < this.n; i++) {
      const c = col[i]
      let k = starts[c] + fill[c]++
      for (; k > starts[c] && at[order[k - 1]] > at[i]; k--) order[k] = order[k - 1]
      order[k] = i
    }
    return { order, starts }
  }
}

const SHUT = 7, INSIDE = 8
export class Solids {
  private readonly bodies: readonly Body[]
  private readonly grid: Grid
  private readonly moves: boolean
  /** Segundos entre un fotograma y otro, para las velocidades. */
  private readonly dt: number
  private last = -1
  private readonly cells: Uint32Array<ArrayBuffer>
  private readonly speed: Float32Array

  constructor(bodies: readonly Body[], grid: Grid, dt = 1) {
    this.bodies = bodies
    this.grid = grid
    this.moves = bodies.some((b) => b.poses || b.shapes)
    this.dt = dt
    this.cells = new Uint32Array(grid.n[0] * grid.n[1] * grid.n[2] * 4)
    this.speed = new Float32Array(this.cells.buffer)
  }
  /** Los vértices de un cuerpo en un fotograma, en celdas. */
  private points(b: Body, frame: number): Float32Array {
    const { lo, h } = this.grid, P = b.shapes?.[Math.min(frame, b.shapes.length - 1)] ?? b.P, w = b.poses?.[Math.min(frame, b.poses.length - 1)], out = new Float32Array(P.length)
    for (let i = 0; i < P.length; i += 3) {
      const x = P[i], y = P[i + 1], z = P[i + 2]
      for (let c = 0; c < 3; c++) out[i + c] = ((w ? w[c] * x + w[4 + c] * y + w[8 + c] * z + w[12 + c] : P[i + c]) - lo[c]) / h
    }
    return out
  }
  /**
   * Cómo está todo en un fotograma, cuatro números por celda (ver `B` en gas.wgsl), o null si sigue como en el que se pidió antes. La lista es siempre la misma:
   * vale hasta que se pida otro.
   */
  at(frame: number): Uint32Array<ArrayBuffer> | null {
    if (this.last === frame || (this.last >= 0 && !this.moves)) return null
    this.last = frame
    const { cells, speed } = this, { n, h } = this.grid, [nx, ny] = n, step: Vec3 = [1, nx, nx * ny], total = nx * ny * n[2], pace = h / this.dt
    cells.fill(0)
    /** Las láminas: columna, eje y altura de cada cruce. */
    const sheets: number[] = [], skins: { list: Crossings; k: number; who: number }[] = []
    for (const b of this.bodies) {
      const P = this.points(b, frame), Q = (b.poses || b.shapes) && frame > 0 ? this.points(b, frame - 1) : null, who = b.emits ?? 0
      for (let k = 0; k < 3; k++) {
        const list = new Crossings(), u = (k + 1) % 3, w = (k + 2) % 3
        cross(P, Q, b.tris, k, n, list, pace)
        if (who) skins.push({ list, k, who })
        const { order, starts } = list.sorted(n[u] * n[w]), { at, way, v } = list
        for (let col = 0; col < starts.length - 1; col++) {
          const from = starts[col], to = starts[col + 1]
          if (from === to) continue
          const base = (col % n[u]) * step[u] + Math.floor(col / n[u]) * step[w]
          let sum = 0, deep = 0
          for (let i = from; i < to; i++) sum += way[order[i]]
          for (let i = from; i < to; i++) {
            const c = order[i], a = at[c], next = Math.floor(a - 0.5) + 1, was = deep
            deep += way[c]
            if (b.blocks) {
              sheets.push(base, k, a)
              if (next >= 0 && next < n[k]) speed[(base + next * step[k]) * 4 + k] = v[c]
            }
            // Entre el cruce de antes y este se está dentro. Una malla abierta no tiene dentro: solo su lámina
            if (sum || !was) continue
            const p = order[i - 1], a0 = at[p]
            for (let q = Math.max(0, Math.ceil(a0 - 0.5)), end = Math.min(n[k] - 1, Math.floor(a - 0.5)); q <= end; q++) {
              const j = (base + q * step[k]) * 4
              if (!b.blocks) { if (k === 2 && !(cells[j + 3] & INSIDE)) cells[j + 3] = (cells[j + 3] & 15) | (who << 4) | (255 << 16); continue }
              if (k === 2) cells[j + 3] |= INSIDE
              speed[j + k] = v[p] + ((v[c] - v[p]) * (q - a0)) / Math.max(1e-6, a - a0)
            }
          }
        }
      }
    }
    // Una lámina entre dos centros que están fuera: la celda más cercana hace de pared, y sus dos caras van a su paso
    for (let i = 0; i < sheets.length; i += 3) {
      const k = sheets[i + 1], a = sheets[i + 2] - 0.5, cell = Math.floor(a), low = sheets[i] + cell * step[k], high = low + step[k], under = cell >= 0 && cell < n[k], over = cell + 1 >= 0 && cell + 1 < n[k]
      // Más allá de la última celda no hay nada que tapar; antes de la primera (el suelo donde se apoya la caja), basta con cerrar su cara
      if (!over) continue
      if (!under) { cells[high * 4 + 3] |= 1 << k; continue }
      if (cells[low * 4 + 3] & INSIDE || cells[high * 4 + 3] & INSIDE) continue
      const near = a - cell >= 0.5, pick = near ? high : low, v = speed[high * 4 + k], beyond = near ? cell + 2 : cell + 1
      cells[pick * 4 + 3] |= INSIDE
      speed[pick * 4 + k] = v
      if (beyond < n[k]) speed[(pick + step[k]) * 4 + k] = v
    }
    // Las caras de lo que está dentro, cerradas
    for (let i = 0; i < total; i++) {
      if (!(cells[i * 4 + 3] & INSIDE)) continue
      cells[i * 4 + 3] |= SHUT
      if ((i % nx) + 1 < nx) cells[(i + 1) * 4 + 3] |= 1
      if ((Math.floor(i / nx) % ny) + 1 < ny) cells[(i + nx) * 4 + 3] |= 2
      if (i + nx * ny < total) cells[(i + nx * ny) * 4 + 3] |= 4
    }
    // La piel de lo que echa algo: el aire a menos de un par de celdas de su superficie
    for (const { list, k, who } of skins) {
      const u = (k + 1) % 3, w = (k + 2) % 3
      for (let i = 0; i < list.n; i++) {
        const base = (list.col[i] % n[u]) * step[u] + Math.floor(list.col[i] / n[u]) * step[w], a = list.at[i] - 0.5, mid = Math.round(a)
        for (let q = Math.max(0, mid - 2); q <= Math.min(n[k] - 1, mid + 2); q++) {
          const near = Math.round(255 * Math.min(1, 2 - Math.abs(q - a))), j = (base + q * step[k]) * 4 + 3
          if (near > (cells[j] >>> 16) && !(cells[j] & INSIDE)) cells[j] = (cells[j] & 15) | (who << 4) | (near << 16)
        }
      }
    }
    return cells
  }
}

/** Los cruces de una malla con los rayos que van por los centros de las celdas a lo largo de un eje. `Q`: dónde estaba un fotograma antes. */
function cross(P: Float32Array, Q: Float32Array | null, tris: Uint32Array, k: number, n: Vec3, out: Crossings, pace: number): void {
  // Un pelo fuera del centro: así ningún rayo pasa justo por una arista de algo hecho con números redondos
  const u = (k + 1) % 3, w = (k + 2) % 3, nu = n[u], nw = n[w], du = 0.5 + 1.37e-4, dw = 0.5 + 2.71e-4
  for (let t = 0; t < tris.length; t += 3) {
    const a = tris[t] * 3, b = tris[t + 1] * 3, c = tris[t + 2] * 3
    const au = P[a + u], aw = P[a + w], bu = P[b + u], bw = P[b + w], cu = P[c + u], cw = P[c + w], area = (bu - au) * (cw - aw) - (bw - aw) * (cu - au)
    if (!(area > 1e-12 || area < -1e-12)) continue
    const u0 = Math.max(0, Math.ceil(Math.min(au, bu, cu) - du)), u1 = Math.min(nu - 1, Math.floor(Math.max(au, bu, cu) - du)), w0 = Math.max(0, Math.ceil(Math.min(aw, bw, cw) - dw)), w1 = Math.min(nw - 1, Math.floor(Math.max(aw, bw, cw) - dw)), inv = 1 / area
    for (let y = w0; y <= w1; y++) for (let x = u0; x <= u1; x++) {
      const pu = x + du, pw = y + dw, eb = ((pu - au) * (cw - aw) - (pw - aw) * (cu - au)) * inv, ec = ((bu - au) * (pw - aw) - (bw - aw) * (pu - au)) * inv, ea = 1 - eb - ec
      if (ea < 0 || eb < 0 || ec < 0) continue
      const at = ea * P[a + k] + eb * P[b + k] + ec * P[c + k]
      out.put(x + nu * y, at, area > 0 ? 1 : -1, Q ? (at - ea * Q[a + k] - eb * Q[b + k] - ec * Q[c + k]) * pace : 0)
    }
  }
}
