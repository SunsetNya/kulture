// Por dónde se puede andar. Los triángulos de la escena se echan en una cuadrícula vista desde arriba, y de cada celda se sabe qué hay
// a cada altura: de ahí salen los sitios donde se puede poner un pie (el suelo, una alfombra, el escalón de arriba) y a cuáles se
// pasa desde cada uno. Lo que queda cerca de algo cuesta más, así que el camino se aparta de las esquinas si hay sitio y se arrima si
// no lo hay. Después se tensa como una cuerda: quedan los pocos puntos que hacen falta para rodear las cosas.

import { type Box, type Vec3, boxValid, v3, hypot, hypot2 } from "../math/vec.ts"
import { type Obj, type State, isShown, shownTriangles, worldBox, worldMatrix } from "../core/doc.ts"

/** El cuerpo de quien anda, en metros: lo que ocupa a los lados, lo que mide de alto, lo que sube de un paso y lo que pisa sin enterarse. */
export type Walker = { readonly wide: number; readonly tall: number; readonly step: number; readonly thin: number }
export const walkerOf = (size: number): Walker => ({ wide: 0.135 * size, tall: 0.95 * size, step: 0.13 * size, thin: 0.03 * size })

/** Como mucho tantas celdas por lado. */
const MOST = 420
/** Lo empinado que se sube andando: el coseno de unos 42 grados. */
const STEEP = 0.74
/** De lo que ocupa el cuerpo, lo mínimo por lo que pasa (de lado) y desde dónde ya va holgado. */
const TIGHT = 0.6, EASY = 1.9
/** Una rendija por la que se pasa por encima sin enterarse, en lo que ocupa el cuerpo: entre el último peldaño y el piso, unos 18 cm. */
const CRACK = 0.8
const SIDES = [[1, 0], [0, 1], [-1, 0], [0, -1], [1, 1], [-1, 1], [-1, -1], [1, -1]] as const, SQRT2 = Math.SQRT2

/** Un camino: por dónde, cuánto mide y lo más justo que pasa (metros a cada lado) y entre qué. */
export type Route = { readonly points: Vec3[]; readonly length: number; readonly room: number; readonly beside: readonly string[] }

export class Ground {
  readonly cell: number
  private readonly x0: number
  private readonly y0: number
  private readonly nx: number
  private readonly ny: number
  private readonly walker: Walker
  /** De cada celda, la primera de sus superficies; de cada superficie, su altura, su celda, a cuál se pasa por cada lado (-1, a ninguna), a cuántos metros está lo que estorba y qué es. */
  private readonly first: Int32Array
  private readonly z: Float32Array
  private readonly at: Int32Array
  private readonly link: Int32Array
  private readonly room: Float32Array
  private readonly near: Int32Array
  private readonly names: string[] = []
  /** Lo que hay en cada celda: de dónde a dónde de alto, de quién es, si se puede pisar encima y lo llano que es por arriba. */
  private readonly cells: readonly (readonly number[] | undefined)[]

  /** `area`: hasta dónde se mira. `level`: a qué altura hay suelo aunque no haya ninguna malla. `skip`: lo que no estorba. `loose`: nadie ha dicho que ahí haya suelo: donde una malla baja de esa altura (un foso, la ladera), el suelo es ella. */
  constructor(state: State, area: Box, level: number, walker: Walker, skip: (o: Obj) => boolean, loose = false) {
    const span = Math.max(area.max[0] - area.min[0], area.max[1] - area.min[1])
    this.walker = walker
    this.cell = Math.max(walker.wide / 3, span / MOST)
    ;(this.x0 = area.min[0]), (this.y0 = area.min[1])
    this.nx = Math.max(1, Math.ceil((area.max[0] - this.x0) / this.cell))
    this.ny = Math.max(1, Math.ceil((area.max[1] - this.y0) / this.cell))
    // De cada celda: lo que hay de dónde a dónde de alto, de quién es, si se puede pisar encima y lo llano que es por arriba
    const cells: (number[] | undefined)[] = new Array(this.nx * this.ny), things: { o: Obj; b: Box }[] = []
    for (const o of state.objects.values()) {
      if (o.kind !== "mesh" || !o.mesh || skip(o) || !isShown(state, o)) continue
      const b = worldBox(state, o)
      if (boxValid(b) && b.max[0] >= area.min[0] && b.min[0] <= area.max[0] && b.max[1] >= area.min[1] && b.min[1] <= area.max[1]) things.push({ o, b })
    }
    // Una cosa pequeña no es suelo, ni otra persona: se rodea, no se sube uno encima. Salvo los peldaños de una escalera hecha a trozos
    const big = (b: Box): boolean => Math.max(b.max[0] - b.min[0], b.max[1] - b.min[1]) > 4 * walker.wide, treads = treadsOf(things.filter((x) => !big(x.b)).map((x) => x.b), walker)
    for (const { o, b } of things) this.pour(cells, shownTriangles(o).positions, worldMatrix(state, o), this.names.push(o.id) - 1, !o.skin && (big(b) || treads.has(b)))
    const { nx, ny } = this, n = nx * ny, found: { z: number; steep: boolean }[][] = [], blocked = new Int32Array(n).fill(-1)
    for (let c = 0; c < n; c++) {
      const list = cells[c] ?? [], tops: { z: number; steep: boolean }[] = [], here: { z: number; steep: boolean }[] = []
      let below = false
      if (loose) for (let k = 0; k < list.length; k += 5) if (list[k + 3] && list[k + 1] < level - walker.thin) below = true
      if (!below) tops.push({ z: level, steep: false })
      for (let k = 0; k < list.length; k += 5) if (list[k + 3]) tops.push({ z: list[k + 1], steep: list[k + 4] < STEEP })
      tops.sort((a, b) => a.z - b.z)
      for (const t of tops) {
        let free = true
        for (let k = 0; k < list.length && free; k += 5) if (list[k + 1] > t.z + walker.thin && list[k] < t.z + walker.tall) (free = false), (blocked[c] = list[k + 2])
        if (!free) continue
        // Una alfombra encima del suelo: se pisa la alfombra
        if (here.length && t.z - here[here.length - 1].z < 1.01 * walker.thin) here[here.length - 1] = t
        else here.push(t)
      }
      found.push(here)
    }
    // Por lo empinado no se anda; el canto redondeado de un peldaño, que tiene al lado suelo llano a su altura, no es una cuesta
    const edge = (c: number, h: number): boolean => SIDES.some(([a, b]) => { const i = (c % nx) + a, j = ((c / nx) | 0) + b; return i >= 0 && j >= 0 && i < nx && j < ny && found[j * nx + i].some((x) => !x.steep && Math.abs(x.z - h) < walker.thin) })
    const first = new Int32Array(n + 1), z: number[] = [], at: number[] = []
    for (let c = 0; c < n; c++) {
      first[c] = z.length
      for (const t of found[c]) if (!t.steep || edge(c, t.z)) z.push(t.z), at.push(c)
    }
    first[n] = z.length
    this.first = first
    this.z = Float32Array.from(z)
    this.at = Int32Array.from(at)
    this.cells = cells
    this.link = this.links()
    this.near = new Int32Array(z.length).fill(-1)
    this.room = this.rooms(blocked)
  }

  /** Echa los triángulos de una malla en las celdas. */
  private pour(cells: (number[] | undefined)[], P: ArrayLike<number>, W: ArrayLike<number>, who: number, floor: boolean): void {
    const { nx, ny, cell, x0, y0 } = this, put = (i: number, j: number, lo: number, hi: number): void => {
      const c = j * nx + i, list = (cells[c] ??= [])
      // Lo de la misma cosa que se toca es una sola pieza; por arriba es tan llana como lo más llano que llega a lo más alto (la huella de un peldaño, no su frente)
      for (let k = 0; k < list.length; k += 5) if (list[k + 2] === who && lo <= list[k + 1] + 1e-3 && hi >= list[k] - 1e-3) {
        if (lo < list[k]) list[k] = lo
        if (hi > list[k + 1] + 2e-3) list[k + 4] = level
        else if (hi > list[k + 1] - 2e-3) list[k + 4] = Math.max(list[k + 4], level)
        if (hi > list[k + 1]) list[k + 1] = hi
        return
      }
      list.push(lo, hi, who, floor ? 1 : 0, level)
    }
    let level = 1
    const T = new Float64Array(48), row = new Float64Array(48), part = new Float64Array(48)
    for (let v = 0; v + 8 < P.length; v += 9) {
      let a = Infinity, b = -Infinity, c = Infinity, d = -Infinity, lo = Infinity, hi = -Infinity
      for (let k = 0; k < 9; k += 3) {
        const x = P[v + k], y = P[v + k + 1], z = P[v + k + 2], X = (W[0] * x + W[4] * y + W[8] * z + W[12] - x0) / cell, Y = (W[1] * x + W[5] * y + W[9] * z + W[13] - y0) / cell, Z = W[2] * x + W[6] * y + W[10] * z + W[14]
        ;(T[k] = X), (T[k + 1] = Y), (T[k + 2] = Z)
        if (X < a) a = X
        if (X > b) b = X
        if (Y < c) c = Y
        if (Y > d) d = Y
        if (Z < lo) lo = Z
        if (Z > hi) hi = Z
      }
      if (b < 0 || d < 0 || a >= nx || c >= ny || !(b >= a)) continue
      // Lo que mira hacia arriba la cara; los dos primeros ejes van en celdas
      const px = (T[3] - T[0]) * cell, py = (T[4] - T[1]) * cell, pz = T[5] - T[2], qx = (T[6] - T[0]) * cell, qy = (T[7] - T[1]) * cell, qz = T[8] - T[2], ux = py * qz - pz * qy, uy = pz * qx - px * qz, uz = px * qy - py * qx
      level = Math.abs(uz) / (Math.sqrt(ux * ux + uy * uy + uz * uz) || 1)
      const i0 = Math.max(0, Math.floor(a)), i1 = Math.min(nx - 1, Math.floor(b)), j0 = Math.max(0, Math.floor(c)), j1 = Math.min(ny - 1, Math.floor(d))
      if (i0 === i1 && j0 === j1) {
        put(i0, j0, lo, hi)
        continue
      }
      for (let j = j0; j <= j1; j++) {
        const m = strip(T, 3, 1, j, row)
        for (let i = i0; i <= i1 && m; i++) {
          const q = strip(row, m, 0, i, part)
          if (!q) continue
          let l = Infinity, h = -Infinity
          for (let k = 0; k < q; k++) (l = Math.min(l, part[k * 3 + 2])), (h = Math.max(h, part[k * 3 + 2]))
          put(i, j, l, h)
        }
      }
    }
  }

  /** ¿Cabe el cuerpo por encima de lo que haya en una celda, pasando a esa altura? Lo que asoma menos de un paso, se pasa por encima. */
  private open(c: number, z: number): boolean {
    const list = this.cells[c]
    if (list) for (let k = 0; k < list.length; k += 5) if (list[k + 1] > z + this.walker.step + 1e-6 && list[k] < z + this.walker.tall) return false
    return true
  }
  /** A qué superficie se pasa desde cada una por cada lado: la de altura más parecida, si se sube de un paso. */
  private links(): Int32Array {
    const { nx, ny, z, at, first, walker } = this, out = new Int32Array(z.length * 8).fill(-1), over = Math.floor((CRACK * walker.wide) / this.cell)
    for (let s = 0; s < z.length; s++) {
      const i = at[s] % nx, j = (at[s] / nx) | 0
      for (let k = 0; k < 8; k++) {
        const a = i + SIDES[k][0], b = j + SIDES[k][1]
        if (a < 0 || b < 0 || a >= nx || b >= ny) continue
        let best = walker.step + 1e-6
        for (let t = first[b * nx + a], e = first[b * nx + a + 1]; t < e; t++) if (Math.abs(z[t] - z[s]) < best) (best = Math.abs(z[t] - z[s])), (out[s * 8 + k] = t)
        // Al otro lado de una rendija en la que no hay nada
        for (let n = 2, g = b * nx + a; k < 4 && n <= over + 1 && out[s * 8 + k] < 0 && this.open(g, z[s]); n++) {
          const c = i + n * SIDES[k][0], d = j + n * SIDES[k][1]
          if (c < 0 || d < 0 || c >= nx || d >= ny) break
          g = d * nx + c
          for (let t = first[g], e = first[g + 1]; t < e; t++) if (Math.abs(z[t] - z[s]) < best) (best = Math.abs(z[t] - z[s])), (out[s * 8 + k] = t)
        }
      }
    }
    return out
  }

  /** A cuántos metros está lo que no se puede pisar. */
  private rooms(blocked: Int32Array): Float32Array {
    const { nx, ny, z, at, link, cell, near } = this, far = new Float32Array(z.length).fill(Infinity), heap = new Heap()
    for (let s = 0; s < z.length; s++) {
      const i = at[s] % nx, j = (at[s] / nx) | 0
      for (let k = 0; k < 4; k++) {
        const a = i + SIDES[k][0], b = j + SIDES[k][1]
        if (link[s * 8 + k] >= 0 || a < 0 || b < 0 || a >= nx || b >= ny) continue
        far[s] = cell / 2
        near[s] = blocked[b * nx + a]
        heap.push(s, cell / 2)
        break
      }
    }
    const done = new Uint8Array(z.length)
    for (let s = heap.pop(); s >= 0; s = heap.pop()) if (!done[s]) for (let k = ((done[s] = 1), 0); k < 8; k++) {
      const t = link[s * 8 + k], d = far[s] + cell * (k < 4 ? 1 : SQRT2)
      if (t < 0 || d >= far[t] || d > 3 * this.walker.wide) continue
      far[t] = d
      near[t] = near[s]
      heap.push(t, d)
    }
    return far
  }

  /** La superficie que hay en un sitio, a la altura más parecida, si está a un paso de esa; -1 si no se puede estar ahí. `any`: a la altura que sea. */
  private spot(p: Vec3, any = false): number {
    const { nx, ny, cell, x0, y0, first, z } = this, i = Math.floor((p[0] - x0) / cell), j = Math.floor((p[1] - y0) / cell)
    if (i < 0 || j < 0 || i >= nx || j >= ny) return -1
    let best = any ? Infinity : this.walker.step + 1e-6, s = -1
    for (let t = first[j * nx + i], e = first[j * nx + i + 1]; t < e; t++) if (Math.abs(z[t] - p[2]) < best) (best = Math.abs(z[t] - p[2])), (s = t)
    return s
  }
  private place(s: number): Vec3 {
    return [this.x0 + ((this.at[s] % this.nx) + 0.5) * this.cell, this.y0 + (((this.at[s] / this.nx) | 0) + 0.5) * this.cell, this.z[s]]
  }
  /** La altura del suelo en un sitio, o la que se dé si ahí no hay dónde pisar. */
  height(p: Vec3): number {
    const s = this.spot(p, true)
    return s < 0 ? p[2] : this.z[s]
  }
  /** La altura del suelo que hay debajo de algo: lo más alto que se pisa sin pasar de `p`; o la que se dé. */
  under(p: Vec3): number {
    const i = Math.floor((p[0] - this.x0) / this.cell), j = Math.floor((p[1] - this.y0) / this.cell)
    let best = -Infinity
    if (i >= 0 && j >= 0 && i < this.nx && j < this.ny) for (let t = this.first[j * this.nx + i], e = this.first[j * this.nx + i + 1]; t < e; t++) if (this.z[t] <= p[2] + this.walker.thin) best = Math.max(best, this.z[t])
    return best > -Infinity ? best : p[2]
  }
  /** Si en un sitio lo que hay es una cuesta demasiado empinada: qué es y de cuántos grados. */
  steep(p: Vec3): { by: string; degrees: number } | null {
    const i = Math.floor((p[0] - this.x0) / this.cell), j = Math.floor((p[1] - this.y0) / this.cell), list = i >= 0 && j >= 0 && i < this.nx && j < this.ny ? this.cells[j * this.nx + i] : undefined
    let best = this.walker.step + this.cell, out: { by: string; degrees: number } | null = null
    for (let k = 0; list && k < list.length; k += 5) if (list[k + 3] && list[k + 4] < STEEP && list[k + 4] > 0.2 && Math.abs(list[k + 1] - p[2]) < best) (best = Math.abs(list[k + 1] - p[2])), (out = { by: this.names[list[k + 2]], degrees: (Math.acos(list[k + 4]) * 180) / Math.PI })
    return out
  }
  /** Lo que queda libre alrededor de un sitio; 0 si no se puede estar ahí. */
  free(p: Vec3): number {
    const s = this.spot(p)
    return s < 0 ? 0 : this.room[s]
  }
  /** Lo que tiene más cerca. */
  beside(p: Vec3): string | null {
    const s = this.spot(p)
    return s < 0 || this.near[s] < 0 ? null : this.names[this.near[s]]
  }

  /** Lo que cuesta ir desde un sitio a todos los demás. Se sale de su altura: a quien está metido debajo de una mesa no se le sube encima de ella. */
  flood(from: Vec3): Flood {
    const { z, link, room, cell, walker } = this, cost = new Float32Array(z.length).fill(Infinity), back = new Int32Array(z.length).fill(-1), heap = new Heap(), own = this.spot(from), level = own >= 0 ? own : this.nearest(from, (s) => Math.abs(z[s] - from[2]) <= walker.step), start = level >= 0 ? level : this.nearest(from), R = walker.wide
    if (start >= 0) (cost[start] = 0), heap.push(start, 0)
    const home = start < 0 ? from : this.place(start), done = new Uint8Array(z.length)
    for (let s = heap.pop(); s >= 0; s = heap.pop()) if (!done[s]) for (let k = ((done[s] = 1), 0); k < 8; k++) {
      const t = link[s * 8 + k]
      if (t < 0) continue
      const r = room[t]
      // Muy justo solo se está al salir: entre dos cosas pegadas no se pasa
      if (r < TIGHT * R && v3.dist(this.place(t), home) > 2 * R) continue
      const close = Math.max(0, 1 - r / (EASY * R)), squeezed = Math.max(0, 1 - r / R), d = cost[s] + (k < 4 ? cell : cell * SQRT2) * (1 + 8 * close * close + 12 * squeezed * squeezed) + 8 * Math.abs(z[t] - z[s])
      if (d >= cost[t]) continue
      cost[t] = d
      back[t] = s
      heap.push(t, d)
    }
    return { cost, back, start }
  }
  /** La superficie más cercana a un sitio en la que se puede estar. */
  private nearest(p: Vec3, ok: (s: number) => boolean = () => true, most = 6 * this.walker.wide): number {
    const s = this.spot(p, true)
    if (s >= 0 && ok(s)) return s
    let best = most, out = -1
    const { nx, ny, cell, x0, y0, first } = this, see = (from: number, to: number): void => {
      for (let t = from; t < to; t++) {
        if (!ok(t)) continue
        const q = this.place(t), d = hypot(q[0] - p[0], q[1] - p[1], 2 * (q[2] - p[2]))
        if (d < best) (best = d), (out = t)
      }
    }
    // Cerca, solo las celdas de alrededor
    if (!(most < Infinity)) return see(0, this.z.length), out
    const r = Math.ceil(most / cell), i = Math.floor((p[0] - x0) / cell), j = Math.floor((p[1] - y0) / cell)
    for (let b = Math.max(0, j - r); b <= Math.min(ny - 1, j + r); b++) if (i + r >= 0 && i - r < nx) see(first[b * nx + Math.max(0, i - r)], first[b * nx + Math.min(nx - 1, i + r) + 1])
    return out
  }

  /** Lo que se anda hasta un sitio, contando los rodeos; Infinity si no se llega o si ahí no se puede estar. */
  walk({ cost }: Flood, to: Vec3): number {
    const s = this.spot(to, true)
    return s < 0 ? Infinity : cost[s]
  }
  /** A qué altura está el suelo del que se sale. */
  base({ start }: Flood, spare: number): number {
    return start < 0 ? spare : this.z[start]
  }
  /** Lo más cerca de un sitio que se llega; a igual distancia, por el lado por el que se viene. */
  closest({ cost }: Flood, to: Vec3): Vec3 | null {
    const s = this.nearest(to, (t) => cost[t] < Infinity, Infinity)
    if (s < 0) return null
    // Y, si cuesta poco, donde quepan las punteras sin meterse en lo que tiene delante
    const { wide } = this.walker, d = (t: number): number => { const q = this.place(t); return hypot(q[0] - to[0], q[1] - to[1], 2 * (q[2] - to[2])) }, most = d(s) + 1.6 * wide, r = Math.ceil(most / this.cell), i = Math.floor((to[0] - this.x0) / this.cell), j = Math.floor((to[1] - this.y0) / this.cell)
    let best = Infinity, out = s
    for (let b = Math.max(0, j - r); b <= Math.min(this.ny - 1, j + r); b++) for (let a = Math.max(0, i - r); a <= Math.min(this.nx - 1, i + r); a++) for (let t = this.first[b * this.nx + a], e = this.first[b * this.nx + a + 1]; t < e; t++) if (cost[t] < Infinity && this.room[t] > 1.2 * wide) {
      const far = d(t), price = far + 0.12 * cost[t]
      if (far <= most && price < best) (best = price), (out = t)
    }
    return this.place(out)
  }

  /** ¿Se puede ir recto de un sitio a otro sin pasar a menos de `least` de nada? Cerca de los extremos, lo que tengan ellos: uno puede estar arrimado a una mesa. Llegar debajo no es llegar. */
  clear(a: Vec3, b: Vec3, least: number): boolean {
    const long = hypot2(b[0] - a[0], b[1] - a[1]), n = Math.max(1, Math.ceil(long / (this.cell / 2))), R = this.walker.wide, [A, B] = [this.free(a), this.free(b)]
    let z = a[2], air = 0
    for (let k = 0; k <= n; k++) {
      const p = v3.lerp(a, b, k / n), da = (k * long) / n, db = long - da, s = this.spot([p[0], p[1], z])
      if (s < 0) {
        air += long / n
        if (Math.min(da, db) > 1.2 * R && (air > CRACK * R || !this.open(Math.floor((p[1] - this.y0) / this.cell) * this.nx + Math.floor((p[0] - this.x0) / this.cell), z))) return false
        continue
      }
      air = 0
      if (this.room[s] < Math.min(least, da < 2 * R ? 0.95 * A : Infinity, db < 2 * R ? 0.95 * B : Infinity)) return false
      z = this.z[s]
    }
    return Math.abs(z - b[2]) < this.walker.step + 1e-6
  }

  /** Lo más justo que pasa un camino por entre las cosas, a más de `ends` metros de donde sale y de donde llega. */
  tightest(path: readonly Vec3[], ends: number): number {
    const a = path[0], b = path[path.length - 1]
    let z = a[2], least = Infinity
    for (const p of path) {
      const s = this.spot([p[0], p[1], z])
      if (s >= 0) z = this.z[s]
      if (Math.min(hypot2(p[0] - a[0], p[1] - a[1]), hypot2(p[0] - b[0], p[1] - b[1])) > ends) least = Math.min(least, s < 0 ? 0 : this.room[s])
    }
    return least
  }

  /** El camino a un sitio, con los puntos justos. null si no se llega. */
  route(flood: Flood, from: Vec3, to: Vec3): Route | null {
    const { cost, back } = flood, end = this.nearest(to, (t) => cost[t] < Infinity, 1.5 * this.walker.wide)
    if (end < 0) return null
    const line: number[] = []
    for (let s = end; s >= 0; s = back[s]) line.push(s)
    line.reverse()
    const spots = [from, ...line.slice(1, -1).map((s) => this.place(s)), to], rooms = [Infinity, ...line.slice(1, -1).map((s) => this.room[s]), Infinity], R = this.walker.wide
    const points: Vec3[] = [from]
    // La cuerda se tensa mientras no pase más cerca de las cosas que el camino que ya se tiene
    const pull = (first: number, last: number): void => {
      for (let i = first; i < last; ) {
        let k = i + 1
        for (let step = last - i; step > 1; step = Math.floor(step * 0.8)) {
          const j = i + step, least = Math.min(EASY * R, ...rooms.slice(i + 1, j))
          if (this.clear(spots[i], spots[j], Math.max(TIGHT * R, 0.92 * least))) {
            k = j
            break
          }
        }
        points.push(spots[k])
        i = k
      }
    }
    // Una escalera se toma de frente y por su medio, no en diagonal rozando el pilar
    let done = 0
    const ends: number[] = []
    for (const f of this.flights(line, spots)) {
      if (f.first <= done) continue
      const was = spots[f.first]
      spots[f.first] = f.enter
      pull(done, f.first)
      spots[f.first] = was
      // Si llega de lado, da la vuelta fuera para entrar ya derecho; y al salir, igual
      const n = points.length
      if (n > 1) points.splice(n - 1, 1, ...this.curl(points[n - 2], f.enter, v3.sub(f.leave, f.enter)))
      const out = points.length
      points.push(f.leave)
      spots[(done = f.last)] = f.leave
      ends.push(out)
    }
    pull(done, spots.length - 1)
    for (const k of ends.reverse()) if (points[k + 1]) points.splice(k, 1, ...this.curl(points[k + 1], points[k], v3.sub(points[k - 1], points[k])).reverse())
    let room = Infinity, where = -1, length = 0
    for (const s of line) { const p = this.place(s); if (this.room[s] < room && v3.dist(p, from) > 2 * R && v3.dist(p, to) > 2 * R) (room = this.room[s]), (where = s) }
    for (let i = 1; i < points.length; i++) length += v3.dist(points[i - 1], points[i])
    return { points, length, room, beside: where < 0 ? [] : this.around(where) }
  }
  /** Los tramos rectos de escalera de un camino: de qué punto a cuál de él van, y por dónde se entra y se sale para ir de frente y por el medio. */
  private flights(line: readonly number[], spots: readonly Vec3[]): { first: number; last: number; enter: Vec3; leave: Vec3 }[] {
    const { z, link, walker, cell } = this, size = walker.wide / 0.135, risers: { i: number; up: number }[] = [], out: { first: number; last: number; enter: Vec3; leave: Vec3 }[] = []
    for (let i = 0; i + 1 < line.length; i++) if (Math.abs(z[line[i + 1]] - z[line[i]]) > walker.thin) risers.push({ i, up: Math.sign(z[line[i + 1]] - z[line[i]]) })
    for (let a = 0, b = 0; a < risers.length; a = ++b) {
      while (b + 1 < risers.length && risers[b + 1].up === risers[a].up && (risers[b + 1].i - risers[b].i) * cell < 0.4 * size) b++
      if (b === a) continue
      // Hacia dónde sube: por dónde quedan los cantos de los peldaños que pisa
      const i0 = risers[a].i, i1 = risers[b].i + 1
      let gx = 0, gy = 0, all = 0
      for (let i = i0; i <= i1; i++) for (let k = 0; k < 4; k++) { const t = link[line[i] * 8 + k], up = t < 0 ? 0 : z[t] - z[line[i]]; if (Math.abs(up) > walker.thin) (gx += up * SIDES[k][0]), (gy += up * SIDES[k][1]), (all += Math.abs(up)) }
      const long = hypot2(gx, gy)
      if (!(long > 0.6 * all)) continue
      const way: Vec3 = [(risers[a].up * gx) / long, (risers[a].up * gy) / long, 0], side: Vec3 = [-way[1], way[0], 0], A = this.place(line[i0]), along = (p: Vec3): number => (p[0] - A[0]) * way[0] + (p[1] - A[1]) * way[1], far = along(this.place(line[i1]))
      if (far < 0.3 * hypot2(this.place(line[i1])[0] - A[0], this.place(line[i1])[1] - A[1])) continue
      // Lo que hay libre a cada lado, a un tercio, a la mitad y a dos tercios
      let lo = -Infinity, hi = Infinity, off = 0
      for (const u of [1 / 3, 1 / 2, 2 / 3]) {
        const i = Math.round(i0 + (i1 - i0) * u), p = this.place(line[i]), here = (p[0] - A[0]) * side[0] + (p[1] - A[1]) * side[1]
        const free = (sign: number): number => { let d = 0; while (d < 2 * size) { const s = this.spot([p[0] + sign * (d + cell / 2) * side[0], p[1] + sign * (d + cell / 2) * side[1], p[2]]); if (s < 0 || Math.abs(this.z[s] - p[2]) > walker.step) break; d += cell / 2 } return d }
        lo = Math.max(lo, here - free(-1))
        hi = Math.min(hi, here + free(1))
        off += here / 3
      }
      // Por donde ya fuera, si es ancha; si no, por el medio
      const least = Math.min((hi - lo) / 2, 1.5 * walker.wide), at = Math.min(hi - least, Math.max(lo + least, off)), spot = (d: number, high: number): Vec3 => { const p: Vec3 = [A[0] + way[0] * d + side[0] * at, A[1] + way[1] * d + side[1] * at, high], s = this.spot(p); return [p[0], p[1], s < 0 ? high : z[s]] }
      // Un poco antes y un poco después, lo que quepa hasta el tramo de al lado
      const gap = (end: number, sign: 1 | -1): Vec3 => {
        const other = sign < 0 ? (a ? risers[a - 1].i : -1) : (risers[b + 1]?.i ?? -1), room = Math.min(0.5 * size, other < 0 ? Infinity : 0.45 * Math.abs(risers[sign < 0 ? a : b].i - other) * cell), high = this.z[line[sign < 0 ? i0 : i1]]
        for (let d = room; d > cell; d -= cell) { const p = spot(end + sign * d, high), s = this.spot(p); if (s >= 0 && this.room[s] > TIGHT * walker.wide && Math.abs(z[s] - high) < walker.thin) return p }
        return spot(end, high)
      }
      const enter = gap(0, -1), leave = gap(far, 1), near = (p: Vec3, from: number, step: number): number => {
        // Lo más cerca que pasa de ahí, sin irse lejos: si viene pegado a la escalera desde su otra punta, lo de antes no se quita
        const far = 1.5 * v3.dist(spots[from], p) + 2 * cell
        let k = from, best = from
        while (k > 0 && k < spots.length - 1 && v3.dist(spots[k], spots[from]) <= far) { if (v3.dist(spots[k], p) < v3.dist(spots[best], p)) best = k; k += step }
        return best
      }
      out.push({ first: Math.max(1, near(enter, i0, -1)), last: Math.min(spots.length - 2, near(leave, i1, 1)), enter, leave })
    }
    return out.filter((f) => f.first < f.last)
  }

  /** De un punto a otro (sin el primero) llegando a él hacia `way`: derecho si ya va casi así y, si no, por el arco más abierto que quepa, de los radios que se digan (en alturas del cuerpo). */
  curl(a: Vec3, to: Vec3, way: Vec3, wide: readonly number[] = [0.35, 0.28, 0.21, 0.15]): Vec3[] {
    const hw = Math.atan2(way[1], way[0]), go = Math.atan2(to[1] - a[1], to[0] - a[0]), off = Math.atan2(Math.sin(hw - go), Math.cos(hw - go)), size = this.walker.wide / 0.135
    if (Math.abs(off) < 0.2) return [to]
    const turn = Math.sign(off)
    for (const r of wide.map((k) => k * size)) {
      // El centro queda del lado hacia el que gira; se sale hacia él de refilón
      const C = [to[0] - turn * r * Math.sin(hw), to[1] + turn * r * Math.cos(hw)], d = hypot2(C[0] - a[0], C[1] - a[1])
      if (d < 1.05 * r) continue
      const h = Math.atan2(C[1] - a[1], C[0] - a[0]) - turn * Math.asin(r / d), arc = (((turn * (hw - h)) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI), n = Math.max(2, Math.ceil(arc / 0.45))
      if (arc > 1.6 * Math.PI) continue
      const line = Array.from({ length: n + 1 }, (_, i): Vec3 => { const k = h + (turn * arc * i) / n; return [C[0] + turn * r * Math.sin(k), C[1] - turn * r * Math.cos(k), to[2]] })
      line[n] = to
      if (line.slice(0, -1).every((p) => this.free(p) > 0.9 * this.walker.wide) && this.clear(a, line[0], TIGHT * this.walker.wide)) return line
    }
    return [to]
  }

  /**
   * Por qué no se llega: lo más cerca que quedan los sitios a los que sí se llega de los que rodean a donde se quería ir. `by`: lo que hay en medio;
   * `up`: lo que sube (o baja) de unos a otros.
   */
  gap(flood: Flood, to: Vec3): { from: Vec3; to: Vec3; by: string[]; up: number } | null {
    const { nx, ny, at, cell } = this, there = this.flood(to), n = nx * ny, mine = new Int32Array(n).fill(-1), its = new Int32Array(n).fill(-1)
    if (there.start < 0) return null
    for (let s = 0; s < at.length; s++) { if (flood.cost[s] < Infinity) mine[at[s]] = s; if (there.cost[s] < Infinity) its[at[s]] = s }
    // Si están casi al lado y a una altura parecida (el último peldaño y el piso), es ahí
    let best = Infinity, pair: [number, number] | null = null
    const r = Math.ceil((0.6 * this.walker.wide) / 0.135 / cell)
    for (let s = 0; s < at.length; s++) if (there.cost[s] < Infinity && [0, 1, 2, 3].some((k) => { const t = this.link[s * 8 + k]; return t < 0 || there.cost[t] === Infinity })) {
      const i = at[s] % nx, j = (at[s] / nx) | 0
      for (let b = Math.max(0, j - r); b <= Math.min(ny - 1, j + r); b++) for (let a = Math.max(0, i - r); a <= Math.min(nx - 1, i + r); a++) for (let t = this.first[b * nx + a], e = this.first[b * nx + a + 1]; t < e; t++) if (flood.cost[t] < Infinity) {
        const d = cell * hypot2(a - i, b - j) + 2 * Math.abs(this.z[t] - this.z[s])
        if (d < best) (best = d), (pair = [t, s])
      }
    }
    if (pair && best < (0.9 * this.walker.wide) / 0.135) {
      const [a, b] = pair.map((s) => this.place(s))
      return { from: a, to: b, by: [...new Set(pair.flatMap((s) => (this.near[s] < 0 ? [] : [this.names[this.near[s]]])))], up: b[2] - a[2] }
    }
    // De lo mío se va hacia fuera, por encima de lo que sea, hasta tocar lo suyo
    const far = new Float32Array(n).fill(Infinity), back = new Int32Array(n).fill(-1), done = new Uint8Array(n), heap = new Heap()
    for (let c = 0; c < n; c++) if (mine[c] >= 0) (far[c] = 0), heap.push(c, 0)
    for (let c = heap.pop(); c >= 0; c = heap.pop()) {
      if (done[c]) continue
      done[c] = 1
      if (its[c] >= 0) {
        const by = new Set<string>()
        let from = c
        // Lo que estorba a la altura de quien va
        for (let d = c; d >= 0; d = back[d]) from = d
        const z = this.z[mine[from]]
        for (let d = c; d >= 0; d = back[d]) if (!this.open(d, z)) { const list = this.cells[d]!; for (let k = 0; k < list.length; k += 5) if (list[k + 1] > z + this.walker.step && list[k] < z + this.walker.tall) by.add(this.names[list[k + 2]]) }
        return { from: this.place(mine[from]), to: this.place(its[c]), by: [...by].slice(0, 4), up: this.z[its[c]] - z }
      }
      for (let k = 0; k < 8; k++) {
        const i = (c % nx) + SIDES[k][0], j = ((c / nx) | 0) + SIDES[k][1], e = j * nx + i, d = far[c] + cell * (k < 4 ? 1 : SQRT2)
        if (i < 0 || j < 0 || i >= nx || j >= ny || d >= far[e]) continue
        far[e] = d
        back[e] = c
        heap.push(e, d)
      }
    }
    return null
  }
  /** Entre qué cosas está un sitio estrecho. */
  private around(s: number): string[] {
    const out = new Set<string>(), p = this.place(s)
    for (let deg = 0; deg < 360; deg += 30) for (let d = this.cell; d < 1.5 * this.walker.wide; d += this.cell) {
      const who = this.beside([p[0] + d * Math.cos((deg * Math.PI) / 180), p[1] + d * Math.sin((deg * Math.PI) / 180), p[2]])
      if (who) out.add(who)
    }
    return [...out]
  }
}
/** Los peldaños de una escalera hecha de cosas pequeñas: tres o más del tamaño de un pie, cada una pegada a otra algo más alta o más baja. */
function treadsOf(boxes: readonly Box[], { wide, step }: Walker): Set<Box> {
  const size = wide / 0.135, wideOf = (b: Box): [number, number] => { const x = b.max[0] - b.min[0], y = b.max[1] - b.min[1]; return x > y ? [x, y] : [y, x] }
  const some = boxes.filter((b) => { const [long, short] = wideOf(b); return long > 0.22 * size && short > 0.07 * size }), root = some.map((_, i) => i), top = (i: number): number => { while (root[i] !== i) i = root[i]; return i }, near = 0.03 * size
  for (let i = 0; i < some.length; i++) for (let j = 0; j < i; j++) {
    const a = some[i], b = some[j], up = Math.abs(a.max[2] - b.max[2])
    if (up > 0.02 * size && up <= step && [0, 1].every((k) => a.min[k] < b.max[k] + near && b.min[k] < a.max[k] + near)) root[top(i)] = top(j)
  }
  const count = new Map<number, number>()
  some.forEach((_, i) => count.set(top(i), (count.get(top(i)) ?? 0) + 1))
  return new Set(some.filter((_, i) => count.get(top(i))! >= 3))
}
export type Flood = { readonly cost: Float32Array; readonly back: Int32Array; readonly start: number }

const spare = new Float64Array(48)
/** Deja en `out` lo que queda de un polígono entre `at` y `at + 1` en un eje, y dice cuántos puntos tiene. */
const strip = (poly: Float64Array, n: number, axis: 0 | 1, at: number, out: Float64Array): number => clip(spare, clip(poly, n, axis, at, 1, spare), axis, at + 1, -1, out)
function clip(poly: Float64Array, n: number, axis: 0 | 1, at: number, sign: 1 | -1, out: Float64Array): number {
  let m = 0
  for (let i = 0; i < n; i++) {
    const a = i * 3, b = ((i + 1) % n) * 3, da = sign * (poly[a + axis] - at), db = sign * (poly[b + axis] - at)
    if (da >= 0) {
      for (let k = 0; k < 3; k++) out[m * 3 + k] = poly[a + k]
      m++
    }
    if ((da > 0 && db < 0) || (da < 0 && db > 0)) {
      const u = da / (da - db)
      for (let k = 0; k < 3; k++) out[m * 3 + k] = poly[a + k] + (poly[b + k] - poly[a + k]) * u
      m++
    }
  }
  return m
}

/** Lo siguiente que cueste menos. */
class Heap {
  private readonly ids: number[] = []
  private readonly keys: number[] = []
  push(id: number, key: number): void {
    const { ids, keys } = this
    let i = ids.length
    ids.push(id)
    keys.push(key)
    while (i > 0) {
      const p = (i - 1) >> 1
      if (keys[p] <= key) break
      ;(ids[i] = ids[p]), (keys[i] = keys[p]), (i = p)
    }
    ;(ids[i] = id), (keys[i] = key)
  }
  /** -1 si no queda nada. */
  pop(): number {
    const { ids, keys } = this
    if (!ids.length) return -1
    const out = ids[0], id = ids.pop()!, key = keys.pop()!, n = ids.length
    if (!n) return out
    let i = 0
    for (;;) {
      let c = 2 * i + 1
      if (c >= n) break
      if (c + 1 < n && keys[c + 1] < keys[c]) c++
      if (keys[c] >= key) break
      ;(ids[i] = ids[c]), (keys[i] = keys[c]), (i = c)
    }
    ;(ids[i] = id), (keys[i] = key)
    return out
  }
}
