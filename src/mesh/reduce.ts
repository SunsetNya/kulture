// Menos caras con la misma forma (Garland y Heckbert, 1997): se contraen aristas, siempre la que menos mueve la
// superficie. Los bordes abiertos, las costuras de las UV y los límites entre regiones o materiales solo se acortan a
// lo largo de su propia línea, así que nada se abre, se mezcla ni se corre de sitio.

import { type Mat4, type Vec3, m4 } from "../math/vec.ts"
import { type Bids, Contraction, FIXED, FLESH, type Flesh, LINE, NOBODY, Q, STRETCH, TALLY, type ZonesTask, contractZones, priceEdges } from "./contract.ts"
import { PolyMesh, cutUp } from "./mesh.ts"
import type { FaceMask } from "./edit.ts"
import { farFrom, ordered } from "../query/probe.ts"
import type { Ordered } from "../query/near.ts"
import { list } from "../core/shared.ts"
import { room, scratch, share } from "../side/pool.ts"

export type ReduceInput = {
  mesh: PolyMesh
  /** Local → mundo: los errores se miden en metros de verdad, también con escalas distintas por eje. */
  matrix?: Mat4
  /** UV por esquina de cara, en el orden de `FV`. */
  uv?: ArrayLike<number> | null
  /** Otra posición por vértice que viaja con la malla: el patrón plano de una tela. */
  pattern?: ArrayLike<number> | null
  /** Caras que no se tocan. */
  keep?: FaceMask
  /** Lo más que se puede apartar la superficie, en metros. */
  limit?: number
}
export type Reduced = { mesh: PolyMesh; uv?: Float32Array; pattern?: number[] }

/** Desde cuántos triángulos compensa contraer por franjas a la vez, y cuántas se hacen. */
const WIDE = 20_000, STRIPS = 6

/** Una malla que se va quedando sin caras, de una en una. `peek` da lo que costaría la siguiente. */
export class Reducer extends Contraction {
  private m: PolyMesh
  private input: ReduceInput
  private others: number[] = []
  private from: Int32Array
  private center: [number, number, number] = [0, 0, 0]
  /** Lo que cuesta al principio cada arista (y lo que aparta): no cambia de un intento a otro. */
  private start: (Bids & { best: Float64Array }) | null = null
  /** Piezas sueltas, de menor a mayor: una entera desaparece cuando el error ya es como ella (la tierra de una maceta). */
  private pieces: { cost: number; verts: Int32Array }[] = []
  private piece = 0
  private drop = false

  /** Las aristas que se pueden contraer, mientras no están en el montículo: es de las que se contraen por franjas (`rush`). */
  private stock: { bids: Bids; ids: Int32Array } | null = null
  private other: Bids | null = null
  private wait: Int32Array | null = null
  /** Las que van por franjas llevan los vértices y los triángulos en otro orden, a lo largo de un eje: qué vértice era cada uno, y cuáles son ahora vértices y triángulos. */
  private order: { axis: number; was: Int32Array; vert: Int32Array; tri: Int32Array } | null = null

  /** `wait`: solo prepararla, para sacar de ella las que hagan falta con `again`. */
  constructor(input: ReduceInput, wait = false, like?: Reducer) {
    super()
    this.input = input
    if (like) {
      // Por aquí y no con Object.create: hecha de otra manera, V8 la trata como a otra clase y todo va tres veces más lento
      this.m = like.m
      this.from = like.from
      return
    }
    const m = (this.m = input.mesh), nv = m.nv, all = cutUp(m), some = new Int32Array(all.length), whose = new Int32Array(all.length / 3)
    this.limit2 = (input.limit ?? Infinity) ** 2
    let nt = 0
    for (let f = 0, k = 0; f < m.nf; f++) {
      const n = m.faceSize(f) - 2
      if (input.keep?.[f]) this.others.push(f)
      else for (let i = 0; i < n; i++, nt++) {
        whose[nt] = f
        for (let c = 0; c < 3; c++) some[nt * 3 + c] = all[(k + i) * 3 + c]
      }
      k += n
    }
    const T = (this.T = some.slice(0, nt * 3)), from = (this.from = whose.slice(0, nt))
    this.region = from.map((f) => m.FR[f])
    this.paint = from.map((f) => m.FM[f])
    this.count = nt
    this.perRegion = new Int32Array(m.regions.length)
    for (const list of [from, this.others]) for (let i = 0; i < list.length; i++) this.perRegion[m.FR[list[i]]]++
    // Al mundo, alrededor de su centro: los números pequeños no pierden precisión
    const X = (this.X = new Float64Array(nv * 3)), M = input.matrix ?? m4.identity()
    for (let i = 0; i < nv * 3; i += 3) {
      const x = m.P[i], y = m.P[i + 1], z = m.P[i + 2]
      for (let k = 0; k < 3; k++) X[i + k] = M[k] * x + M[k + 4] * y + M[k + 8] * z + M[k + 12]
    }
    for (let k = 0; k < 3; k++) {
      let lo = Infinity, hi = -Infinity
      for (let i = k; i < X.length; i += 3) {
        lo = Math.min(lo, X[i])
        hi = Math.max(hi, X[i])
      }
      const c = (this.center[k] = nv ? (lo + hi) / 2 : 0)
      for (let i = k; i < X.length; i += 3) X[i] -= c
    }
    if (input.pattern) this.S = Float64Array.from(input.pattern)
    if (input.uv) {
      const C = (this.C = new Float32Array(nt * 6))
      for (let c = 0; c < nt * 3; c++) {
        let i = m.FO[from[(c / 3) | 0]]
        while (m.FV[i] !== T[c]) i++
        C[c * 2] = input.uv[i * 2]
        C[c * 2 + 1] = input.uv[i * 2 + 1]
      }
    }
    this.moved = new Uint8Array(nv)
    this.kind = new Uint8Array(nv)
    this.stamp = new Int32Array(nv)
    this.mark = new Int32Array(nv)
    this.head = new Int32Array(nv).fill(-1)
    this.next = new Int32Array(nt * 3)
    for (let c = nt * 3 - 1; c >= 0; c--) {
      this.next[c] = this.head[T[c]]
      this.head[T[c]] = c
    }
    this.q = new Float64Array(nv * Q)
    this.quadrics()
    this.split()
    for (const f of this.others) for (let k = m.FO[f]; k < m.FO[f + 1]; k++) this.kind[m.FV[k]] = FIXED
    if (!wait) this.ready()
  }
  /** ¿Es bastante grande para contraerla por franjas, sin regiones que se puedan quedar sin caras? */
  private many(): boolean {
    return this.count >= WIDE && this.whole()
  }
  private whole(): boolean {
    return this.perRegion.every((k) => !k || k > 2)
  }
  /** ¿Está para contraerla por franjas? */
  get waits(): boolean {
    return !!this.stock
  }
  /** Los costes de unas cuantas de sus aristas, y cuántas hay por cada una. */
  sample(): { cost: Float64Array; each: number } {
    const { stock } = this, n = stock ? stock.ids.length : this.size, each = Math.ceil(n / 8192)
    return { cost: Float64Array.from({ length: Math.floor(n / each) }, (_, i) => (stock ? stock.bids.cost[stock.ids[i * each]] : this.cost[i * each])), each }
  }
  /** Al montículo lo que quede a la espera: desde aquí, de una en una. */
  gather(): void {
    if (!this.stock) return
    const { bids, ids } = this.stock
    this.empty(Math.max(64, ids.length + 1024))
    for (const i of ids) this.take(bids, i)
    this.stock = this.other = this.wait = null
  }
  /**
   * Contrae todo lo que cueste hasta `until`, por franjas a la vez, dos veces: la segunda, con las franjas corridas media anchura, para lo que quedó
   * esperando entre dos. Falso si no vale y hay que empezar de una en una: una región se quedaba sin caras.
   */
  rush(until: number): boolean {
    if (!this.stock) {
      while (until < Infinity && this.peek() <= until) this.step()
      return true
    }
    const most = Math.min(until, this.pieces[this.piece]?.cost ?? Infinity)
    return this.strips(most, 0) && this.strips(most, 0.5)
  }
  private strips(until: number, shift: number): boolean {
    const { X, T, head } = this, { axis } = this.order!, { bids, ids } = this.stock!, nv = head.length, zones = STRIPS, seen: number[] = []
    let ready = 0
    for (let k = 0, { cost } = bids; k < ids.length; k++) if (cost[ids[k]] <= until) ready++
    if (ready < 2000) return true
    // Con los mismos vértices cada una
    for (let v = 0; v < nv; v += 1 + (nv >> 13)) if (head[v] >= 0) seen.push(X[v * 3 + axis])
    const sorted = Float64Array.from(seen).sort(), cuts = Array.from({ length: zones }, (_, i) => sorted[Math.floor(((i + shift) / zones) * sorted.length)]).slice(shift ? 0 : 1), Z = cuts.length + 1
    const own = new Uint8Array(nv), zone = room(Uint8Array, nv)
    for (let v = 0; v < nv; v++) {
      const x = X[v * 3 + axis]
      let z = 0
      while (z < cuts.length && x >= cuts[z]) z++
      own[v] = zone[v] = z
    }
    // Lo que toca a dos es de nadie. Una arista entre lo de nadie y lo de una franja va en su lista: cuando le toque, sabrá que ahí tiene que esperar
    for (let t = 0; t < T.length; t += 3) if (T[t] >= 0 && (own[T[t]] !== own[T[t + 1]] || own[T[t]] !== own[T[t + 2]])) zone[T[t]] = zone[T[t + 1]] = zone[T[t + 2]] = NOBODY
    const from = new Int32Array(Z + 1), { u, v: w } = bids, at = (i: number): number => { const a = zone[u[i]], b = zone[w[i]]; return a === b || b === NOBODY ? a : a === NOBODY ? b : NOBODY }
    let rest = 0
    for (let k = 0; k < ids.length; k++) { const z = at(ids[k]); if (z === NOBODY) rest++; else from[z + 1]++ }
    // A cada una, algo más del sitio de las que ya tiene: alguna que no se podía contraer podrá después
    const base = new Int32Array(Z + 1)
    for (let z = 0; z < Z; z++) (base[z + 1] = base[z] + Math.ceil(from[z + 1] * 1.25) + 256), (from[z + 1] += from[z])
    const list = new Int32Array(ids.length - rest), fill = from.slice(), size = base[Z] + rest, old = this.other
    const out: Bids = old && old.u.length >= size ? old : { u: room(Int32Array, size), v: room(Int32Array, size), su: room(Int32Array, size), sv: room(Int32Array, size), goes: room(Int32Array, size), cost: room(Float64Array, size), to: room(Float64Array, size * 3) }
    let n = base[Z]
    for (let j = 0; j < ids.length; j++) {
      const i = ids[j], z = at(i)
      if (z !== NOBODY) { list[fill[z]++] = i; continue }
      for (const k of ["u", "v", "su", "sv", "goes", "cost"] as const) out[k][n] = bids[k][i]
      for (let k = 0; k < 3; k++) out.to[n * 3 + k] = bids.to[i * 3 + k]
      n++
    }
    const flesh = Object.fromEntries(FLESH.map((k) => [k, this[k]])) as Flesh, regions = this.perRegion.length
    const task: ZonesTask = { ...flesh, zone, bids, list, from, until, limit2: this.limit2, regions, tick: this.tick, base, out, late: (this.wait = this.wait && this.wait.length >= base[Z] * 4 ? this.wait : room(Int32Array, base[Z] * 4)), tally: room(Int32Array, Z * TALLY), lost: room(Int32Array, Z * regions) }
    share("contractZones", contractZones, task, Z, 1)
    const left: number[] = []
    let good = true
    for (let z = 0; z < Z; z++) {
      const [gone, kept, late, progress, tick, full, times] = task.tally.subarray(z * TALLY, (z + 1) * TALLY)
      this.count -= gone
      this.progress += progress
      this.tick = Math.max(this.tick, tick)
      if (full || times !== 1) good = false
      for (let k = 0; k < kept; k++) left.push(base[z] + k)
      for (let k = base[z] * 4; k < (base[z] + late) * 4; k++) this.late.push(task.late[k])
      for (let k = 0; k < regions; k++) this.perRegion[k] -= task.lost[z * regions + k]
    }
    for (let i = base[Z]; i < size; i++) left.push(i)
    this.other = bids.cost !== this.start!.cost && bids.u.length >= size ? bids : null
    this.stock = { bids: out, ids: Int32Array.from(left) }
    return good && this.whole()
  }
  /**
   * Uno nuevo, sin haber quitado nada todavía, con otro límite: los planos y los costes del principio ya están hechos. Solo vale antes del primer paso.
   * `wide`: si es grande, para contraerlo por franjas (`rush`), con sus listas en memoria prestada (`scratch`).
   */
  again(limit = this.input.limit, wide = false): Reducer {
    const start = (this.start ??= this.price0()), r: Reducer = Object.assign(new Reducer(this.input, true, this), this), apart = wide && this.many() && !alike(start.cost)
    r.input = { ...this.input, limit }
    r.limit2 = (limit ?? Infinity) ** 2
    r.perRegion = this.perRegion.slice()
    if (!apart) for (const k of FLESH) if (this[k]) (r as any)[k] = this[k]!.slice()
    r.late = []
    r.held = []
    r.p = new Float64Array(3)
    r.et = new Int32Array(2)
    if (apart) r.lay()
    else r.ready()
    return r
  }
  /**
   * Pone sus listas en memoria que ven todos los hilos, con los vértices y los triángulos ordenados a lo largo: así cada franja es un trozo seguido. Con
   * los de unas y otras mezclados, cada cosa que un hilo escribe se la quita de la caché a los demás, y entre cuatro tardan lo mismo que uno.
   */
  private lay(): void {
    const { T, X, start, head, next, limit2 } = this, nv = head.length, nt = T.length / 3, many = 512
    const span = [0, 1, 2].map((k) => { let lo = Infinity, hi = -Infinity; for (let v = 0; v < nv; v++) if (head[v] >= 0) (lo = Math.min(lo, X[v * 3 + k])), (hi = Math.max(hi, X[v * 3 + k])); return { lo, long: hi - lo } }), axis = span.reduce((a, s, k) => (s.long > span[a].long ? k : a), 0), { lo, long } = span[axis]
    const place = (which: Int32Array | null, n: number): { was: Int32Array; now: Int32Array } => {
      const at = new Int32Array(many + 1), slot = new Uint16Array(n), was = new Int32Array(n), now = new Int32Array(n), k = many / long
      for (let i = 0; i < n; i++) at[(slot[i] = Math.max(0, Math.min(many - 1, ((X[(which ? which[i * 3] : i) * 3 + axis] - lo) * k) | 0))) + 1]++
      for (let i = 0; i < many; i++) at[i + 1] += at[i]
      for (let i = 0; i < n; i++) was[(now[i] = at[slot[i]]++)] = i
      return { was, now }
    }
    const v = place(null, nv), f = place(T, nt), moved = <A extends Float64Array | Float32Array | Int32Array | Uint8Array>(from: A, was: Int32Array, each: number): A => {
      const to = room(from.constructor as Float64ArrayConstructor, from.length) as unknown as A
      if (from instanceof Float64Array) sorted(to as Float64Array, from, was, each)
      else for (let i = 0, o = 0; i < was.length; i++) for (let a = was[i] * each, e = a + each; a < e; a++) to[o++] = from[a]
      return to
    }
    const tri = f.now, corner = (l: Int32Array): void => { for (let i = 0; i < l.length; i++) { const c = l[i]; if (c >= 0) { const t = (c / 3) | 0; l[i] = tri[t] * 3 + c - t * 3 } } }
    this.T = moved(T, f.was, 3)
    const mine = this.T, vert = v.now
    for (let c = 0; c < mine.length; c++) mine[c] = vert[mine[c]]
    this.next = moved(next, f.was, 3)
    this.head = moved(head, v.was, 1)
    corner(this.next)
    corner(this.head)
    this.region = moved(this.region, f.was, 1)
    this.paint = moved(this.paint, f.was, 1)
    if (this.C) this.C = moved(this.C, f.was, 6)
    this.X = moved(X, v.was, 3)
    if (this.S) this.S = moved(this.S, v.was, 3)
    this.q = moved(this.q, v.was, Q)
    this.kind = moved(this.kind, v.was, 1)
    for (const k of ["moved", "stamp", "mark"] as const) (this as any)[k] = room(this[k].constructor as Float64ArrayConstructor, nv)
    this.order = { axis, was: v.was, vert: v.now, tri: f.now }
    this.pieces = this.pieces.map((p) => ({ ...p, verts: p.verts.map((i) => v.now[i]) }))
    // Sus aristas, con los números nuevos
    const { u, best } = start!, bids: Bids = { ...start!, u: room(Int32Array, u.length), v: room(Int32Array, u.length), goes: room(Int32Array, u.length) }
    for (const k of ["u", "v", "goes"] as const) {
      const from = start![k], to = bids[k]
      for (let i = 0; i < to.length; i++) to[i] = from[i] < 0 ? -1 : vert[from[i]]
    }
    const ids = new Int32Array(u.length)
    let n = 0
    for (let i = 0; i < ids.length; i++) if (best[i] <= limit2) ids[n++] = i
    this.stock = { bids, ids: ids.subarray(0, n) }
  }
  private ready(): void {
    this.empty(Math.max(64, this.T.length))
    if (!this.start) return this.seed()
    for (let i = 0; i < this.start.u.length; i++) if (this.start.best[i] <= this.limit2) this.take(this.start, i)
  }

  private split(): void {
    const { T, X } = this, nv = X.length / 3, up = Int32Array.from({ length: nv }, (_, i) => i), locked = new Set<number>()
    const root = (v: number): number => {
      while (up[v] !== v) v = up[v] = up[up[v]]
      return v
    }
    for (let t = 0; t < T.length; t += 3) {
      const a = root(T[t])
      up[root(T[t + 1])] = a
      up[root(T[t + 2])] = a
    }
    for (const f of this.others) for (let k = this.m.FO[f]; k < this.m.FO[f + 1]; k++) locked.add(root(this.m.FV[k]))
    const lists = new Map<number, number[]>()
    for (let v = 0; v < nv; v++) {
      if (this.head[v] < 0) continue
      const r = root(v), l = lists.get(r)
      if (l) l.push(v)
      else lists.set(r, [v])
    }
    if (lists.size < 2) return
    for (const [r, verts] of lists) {
      if (locked.has(r)) continue
      const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity]
      for (const v of verts) for (let k = 0; k < 3; k++) {
        lo[k] = Math.min(lo[k], X[v * 3 + k])
        hi[k] = Math.max(hi[k], X[v * 3 + k])
      }
      this.pieces.push({ cost: (hi[0] - lo[0]) ** 2 + (hi[1] - lo[1]) ** 2 + (hi[2] - lo[2]) ** 2, verts: Int32Array.from(verts) })
    }
    this.pieces.sort((a, b) => a.cost - b.cost)
  }
  /** ¿Puede irse entera la siguiente pieza suelta? Ninguna región se queda sin caras, ni la malla vacía. */
  private spares(verts: Int32Array): boolean {
    const { T, head, next } = this, lost = new Map<number, number>()
    let n = 0
    for (const v of verts)
      for (let c = head[v]; c >= 0; c = next[c]) {
        if (c % 3 || T[c] < 0) continue
        const r = this.region[c / 3]
        lost.set(r, (lost.get(r) ?? 0) + 1)
        n++
      }
    return n > 0 && n < this.count + this.others.length && [...lost].every(([r, k]) => k < this.perRegion[r])
  }

  /** Planos de las caras y, en cada línea que hay que respetar, uno perpendicular que la sujeta. */
  private quadrics(): void {
    const { T, X, q, kind } = this, nt = T.length / 3, N = new Float64Array(nt * 3), lines = new Uint16Array(kind.length)
    for (let t = 0; t < nt; t++) {
      const a = T[t * 3] * 3, b = T[t * 3 + 1] * 3, c = T[t * 3 + 2] * 3
      const ux = X[b] - X[a], uy = X[b + 1] - X[a + 1], uz = X[b + 2] - X[a + 2], vx = X[c] - X[a], vy = X[c + 1] - X[a + 1], vz = X[c + 2] - X[a + 2]
      let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx
      const l = Math.sqrt(nx * nx + ny * ny + nz * nz)
      if (!(l > 0)) continue
      nx /= l
      ny /= l
      nz /= l
      N[t * 3] = nx
      N[t * 3 + 1] = ny
      N[t * 3 + 2] = nz
      const d = -(nx * X[a] + ny * X[a + 1] + nz * X[a + 2]), w = l / 2
      for (const i of [a, b, c]) {
        this.plane(i / 3, nx, ny, nz, d, w)
        const o = (i / 3) * Q
        q[o + 11] += w
        q[o + 12] += w * X[i]
        q[o + 13] += w * X[i + 1]
        q[o + 14] += w * X[i + 2]
        q[o + 15] += w * (X[i] * X[i] + X[i + 1] * X[i + 1] + X[i + 2] * X[i + 2])
      }
    }
    for (let c = 0; c < nt * 3; c++) {
      const t = (c / 3) | 0, a = T[c], b = T[t * 3 + ((c + 1) % 3)], n = this.edge(a, b)
      if (n === 2 && !this.feature(a, b)) continue
      // Una arista con más de dos caras no se toca; las demás líneas, una vez por cara
      if (n > 2) kind[a] = kind[b] = FIXED
      if (n === 1 || t < this.et[0] + this.et[1] - t) {
        lines[a]++
        lines[b]++
      }
      const ex = X[b * 3] - X[a * 3], ey = X[b * 3 + 1] - X[a * 3 + 1], ez = X[b * 3 + 2] - X[a * 3 + 2], w = ex * ex + ey * ey + ez * ez
      let nx = ey * N[t * 3 + 2] - ez * N[t * 3 + 1], ny = ez * N[t * 3] - ex * N[t * 3 + 2], nz = ex * N[t * 3 + 1] - ey * N[t * 3]
      const l = Math.sqrt(nx * nx + ny * ny + nz * nz)
      if (!(l > 0)) continue
      nx /= l
      ny /= l
      nz /= l
      const d = -(nx * X[a * 3] + ny * X[a * 3 + 1] + nz * X[a * 3 + 2])
      this.plane(a, nx, ny, nz, d, w)
      this.plane(b, nx, ny, nz, d, w)
    }
    for (let v = 0; v < kind.length; v++) if (kind[v] !== FIXED && lines[v]) kind[v] = lines[v] === 2 ? LINE : FIXED
  }

  private plane(v: number, x: number, y: number, z: number, d: number, w: number): void {
    const q = this.q, o = v * Q
    q[o] += w * x * x
    q[o + 1] += w * x * y
    q[o + 2] += w * x * z
    q[o + 3] += w * y * y
    q[o + 4] += w * y * z
    q[o + 5] += w * z * z
    q[o + 6] += w * d * x
    q[o + 7] += w * d * y
    q[o + 8] += w * d * z
    q[o + 9] += w * d * d
    q[o + 10] += w
  }

  /** Mide lo que cuestan sus aristas, si no se ha hecho ya. */
  measure(): void {
    this.start ??= this.price0()
  }
  /** Lo que mediría `seed` sin límite, para repetirlo con cualquiera. */
  private price0(): NonNullable<Reducer["start"]> {
    return scratch(() => {
      const n = this.T.length, parts = Math.ceil(n / STRETCH), few = { u: room(Int32Array, n), v: room(Int32Array, n), goes: room(Int32Array, n), cost: room(Float64Array, n), to: room(Float64Array, n * 3) }, best = room(Float64Array, n), tally = room(Int32Array, parts), no = new Int32Array(0)
      // La marca de cada vértice no se usa para medir: no hace falta copiarla
      const flesh = Object.fromEntries(FLESH.map((k) => [k, k === "mark" ? no : this[k]])) as Flesh
      share("priceEdges", priceEdges, { ...flesh, bids: { ...few, su: no, sv: no }, best, tally }, parts)
      const all = tally.reduce((a, b) => a + b, 0), out = { u: list(Int32Array, all), v: list(Int32Array, all), su: list(Int32Array, all), sv: list(Int32Array, all), goes: list(Int32Array, all), cost: list(Float64Array, all), to: list(Float64Array, all * 3), best: list(Float64Array, all) }
      for (let s = 0, k = 0; s < parts; k += tally[s++]) {
        const a = s * STRETCH, b = a + tally[s]
        for (const f of ["u", "v", "goes", "cost"] as const) out[f].set(few[f].subarray(a, b), k)
        out.to.set(few.to.subarray(a * 3, b * 3), k * 3)
        out.best.set(best.subarray(a, b), k)
      }
      return out
    })
  }
  private seed(): void {
    const T = this.T
    for (let c = 0; c < T.length; c++) {
      const t = c - (c % 3), a = T[c]
      if (T[t] < 0) continue
      const b = T[t + ((c + 1) % 3)]
      // Cada arista, una vez: la de dentro la ven sus dos caras en sentidos contrarios
      if (a < b || this.edge(a, b) !== 2) this.offer(a, b)
    }
  }
  /** Lo que se aparta la superficie con el siguiente paso (al cuadrado). Infinity = no queda nada que quitar. */
  peek(): number {
    const c = this.collapse(), { pieces } = this
    while (this.piece < pieces.length && pieces[this.piece].cost < c && pieces[this.piece].cost <= this.limit2) {
      if (this.spares(pieces[this.piece].verts)) {
        this.drop = true
        return pieces[this.piece].cost
      }
      this.piece++
    }
    this.drop = false
    return c
  }
  /** Quita lo que `peek` acaba de mirar: una arista o una pieza suelta. */
  step(): void {
    if (this.drop) {
      const { verts } = this.pieces[this.piece++]
      for (const v of verts) {
        for (let c = this.head[v]; c >= 0; c = this.next[c]) {
          const t = c - (c % 3)
          if (this.T[t] < 0) continue
          this.perRegion[this.region[t / 3]]--
          this.T[t] = -1 - this.T[t]
          this.count--
        }
      }
      for (const v of verts) this.head[v] = -1
      this.progress++
      return
    }
    this.contract()
  }

  finish(): Reduced {
    const { m, T, X, C, S } = this, back = this.input.matrix ? m4.invert(this.input.matrix) : m4.identity(), id = new Int32Array(m.nv).fill(-1)
    const P: number[] = [], pattern: number[] = [], uv: number[] = [], FO = [0], FV: number[] = [], FR: number[] = [], FM: number[] = []
    const { order } = this, vert = (v: number): number => {
      if (id[v] >= 0) return id[v]
      id[v] = P.length / 3
      if (this.moved[v]) {
        const x = X[v * 3] + this.center[0], y = X[v * 3 + 1] + this.center[1], z = X[v * 3 + 2] + this.center[2]
        P.push(back[0] * x + back[4] * y + back[8] * z + back[12], back[1] * x + back[5] * y + back[9] * z + back[13], back[2] * x + back[6] * y + back[10] * z + back[14])
      } else for (let k = (order ? order.was[v] : v) * 3, e = k + 3; k < e; k++) P.push(m.P[k])
      if (S) pattern.push(S[v * 3], S[v * 3 + 1], S[v * 3 + 2])
      return id[v]
    }
    for (const f of this.others) {
      for (let k = m.FO[f]; k < m.FO[f + 1]; k++) {
        FV.push(vert(order ? order.vert[m.FV[k]] : m.FV[k]))
        if (C) uv.push(this.input.uv![k * 2], this.input.uv![k * 2 + 1])
      }
      FO.push(FV.length)
      FR.push(m.FR[f])
      FM.push(m.FM[f])
    }
    for (let i = 0; i < this.from.length; i++) {
      const t = (order ? order.tri[i] : i) * 3
      if (T[t] < 0) continue
      for (let k = 0; k < 3; k++) {
        FV.push(vert(T[t + k]))
        if (C) uv.push(C[(t + k) * 2], C[(t + k) * 2 + 1])
      }
      FO.push(FV.length)
      FR.push(m.FR[this.from[i]])
      FM.push(m.FM[this.from[i]])
    }
    return { mesh: new PolyMesh(P, FO, FV, FR, FM, [...m.regions]), ...(C ? { uv: Float32Array.from(uv) } : {}), ...(S ? { pattern } : {}) }
  }
}

/** Las de `from`, de `each` en `each` números, en el orden que dice `was`. */
function sorted(to: Float64Array, from: Float64Array, was: Int32Array, each: number): void {
  for (let i = 0, o = 0; i < was.length; i++) for (let a = was[i] * each, e = a + each; a < e; a++) to[o++] = from[a]
}

/**
 * ¿Hay muchas aristas que cuestan lo mismo, salvo el redondeo? En una malla simétrica cuál va antes es a suertes, y todas a la vez no se pueden contraer: las de al lado
 * esperan unas por otras. Esas, de una en una.
 */
function alike(cost: Float64Array): boolean {
  // Se miran las de una de cada dieciséis cantidades, no una de cada dieciséis aristas: así, de las que son iguales, están todas o ninguna
  const f = new Float32Array(1), bits = new Uint32Array(f.buffer), seen = new Set<number>()
  let n = 0
  for (const c of cost) {
    f[0] = c
    if (Math.imul(bits[0], 0x9e3779b1) >>> 28) continue
    n++
    seen.add(bits[0])
  }
  return n - seen.size > n * 0.05
}

/**
 * Reduce varias mallas a la vez hasta que entre todas no pasen de `faces` triángulos, quitando siempre donde menos se
 * nota. `copies` dice cuántas veces está cada una en la escena.
 */
export const reduce = (inputs: (ReduceInput & { copies?: number })[], faces: number): Reduced[] => {
  return lower(inputs.map((i) => new Reducer(i, true)), undefined, inputs.map((i) => i.copies ?? 1), faces)
}
/** Lo mismo con las mallas ya preparadas, que se quedan como están. */
function lower(from: Reducer[], limit: number | undefined, times: number[], faces: number): Reduced[] {
  // Fuera del encargo: lo que se presta para medir sirve luego para lo demás
  for (const r of from) r.measure()
  const make = (wide: boolean): Reducer[] => from.map((r) => r.again(limit, wide))
  return scratch(() => {
    const all = make(true), until = rush(all, times, faces)
    // Muy raro: se ha quitado de más, o una región se quedaba sin caras
    return (until < 0 ? null : pick(all, times, faces, until)) ?? pick(make(false), times, faces, 0)!
  })
}
const total = (all: Reducer[], times: number[]): number => all.reduce((a, r, i) => a + r.count * times[i], 0)
/** Casi todo lo que hay que quitar, por franjas a la vez, sin llegar al final. Devuelve hasta qué coste ha llegado, o −1 si se ha pasado. */
function rush(all: Reducer[], times: number[], faces: number): number {
  if (!all.some((r) => r.waits)) return 0
  const first = total(all, times) - faces
  let reached = 0
  for (let round = 0; round < 4; round++) {
    const need = total(all, times) - faces
    // Muy cerca del final, no: si se acaba antes de contraer lo que quedó esperando, hay que empezar otra vez
    if (faces > 0 && need < Math.max(4000, first * 0.16)) break
    // Hasta qué coste se puede llegar: de cada tres aristas que cuestan menos que eso se contrae más o menos una, y cada una quita dos triángulos
    const cost: [number, number][] = []
    if (faces > 0) all.forEach((r, i) => { const s = r.sample(); for (const c of s.cost) cost.push([c, s.each * 2 * times[i]]) })
    cost.sort((a, b) => a[0] - b[0])
    let until = Infinity
    for (let i = 0, sum = 0; i < cost.length; i++) if ((sum += cost[i][1]) > need * 2.4) { until = cost[i][0]; break }
    for (const r of all) if (!r.rush(until)) return -1
    if (total(all, times) < faces) return -1
    reached = until
    if (until === Infinity) break
  }
  return reached
}
/** Lo que falta, de una en una. `until`: hasta qué coste se ha llegado por franjas; si se acaba antes de contraer todo lo que costaba menos, no vale (null). */
function pick(all: Reducer[], times: number[], faces: number, until: number): Reduced[] | null {
  for (const r of all) r.gather()
  const next = Float64Array.from(all, (r) => r.peek()), n = all.length
  let left = total(all, times)
  // A cuál le toca: un torneo por parejas, que tras cada paso solo repite los partidos del que se ha movido. En un empate gana la primera
  let size = 1
  while (size < n) size *= 2
  const won = new Int32Array(size * 2).fill(-1), better = (a: number, b: number): number => (b < 0 || (a >= 0 && !(next[b] < next[a])) ? a : b)
  for (let i = 0; i < n; i++) won[size + i] = i
  for (let i = size - 1; i > 0; i--) won[i] = better(won[i * 2], won[i * 2 + 1])
  let through = until === 0
  while (left > faces) {
    const k = won[1]
    if (next[k] > until) through = true
    if (!(next[k] < Infinity)) break
    const before = all[k].count
    all[k].step()
    left -= (before - all[k].count) * times[k]
    next[k] = left > faces ? all[k].peek() : 0
    for (let i = (size + k) >> 1; i > 0; i >>= 1) won[i] = better(won[i * 2], won[i * 2 + 1])
  }
  return through || until === Infinity ? all.map((r) => r.finish()) : null
}

type Skin = { tree: Ordered; /** Los nueve números de cada triángulo. */ at: Float32Array }
/** Los triángulos de una malla en el mundo, en árbol, para medir a qué distancia queda su superficie. */
function treeOn(m: PolyMesh, M: Mat4): Skin {
  const { P } = m, tris = cutUp(m), at = new Float32Array(tris.length * 3)
  for (let c = 0; c < tris.length; c++) for (let k = 0, i = tris[c] * 3; k < 3; k++) at[c * 3 + k] = M[k] * P[i] + M[k + 4] * P[i + 1] + M[k + 8] * P[i + 2] + M[k + 12]
  return { tree: ordered(at), at }
}
/** Hacia dónde mira un triángulo: lo que mide es el doble de su área. */
const across = (at: Float32Array, t: number): Vec3 => {
  const o = t * 9, ux = at[o + 3] - at[o], uy = at[o + 4] - at[o + 1], uz = at[o + 5] - at[o + 2], vx = at[o + 6] - at[o], vy = at[o + 7] - at[o + 1], vz = at[o + 8] - at[o + 2]
  return [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx]
}
/**
 * Lo que se aparta una superficie de otra, y cuánta (`area`) mira al revés que la de debajo (`back`): donde se ha cruzado consigo misma o se ha quedado del
 * revés, que desde fuera se ve como un agujero.
 */
export type Gone = { max: number; mean: number; back: number; area: number }
/** Cuánto se separan dos superficies, en metros del mundo: de los vértices de `a` a `b` y de las caras de `b` a `a`. */
export function deviation(a: PolyMesh, b: PolyMesh, matrix: Mat4 = m4.identity(), samples = 6000, onA = treeOn(a, matrix)): Gone {
  if (!a.nf || !b.nf) return { max: 0, mean: 0, back: 0, area: 0 }
  let max = 0, sum = 0, n = 0, back = 0, area = 0
  const onB = treeOn(b, matrix), many = onB.at.length / 9, from: number[] = [], to: number[] = [], which: number[] = []
  for (let i = 0, s = Math.max(1, a.nv / samples); i < a.nv; i += s) from.push(...m4.point(matrix, a.vert(i | 0)))
  for (let i = 0, s = Math.max(1, many / samples); i < many; i += s) {
    const o = (i | 0) * 9
    which.push(i | 0)
    for (let k = 0; k < 3; k++) to.push((onB.at[o + k] + onB.at[o + 3 + k] + onB.at[o + 6 + k]) / 3)
  }
  const there = farFrom(onB.tree, from).far, { far: here, tri } = farFrom(onA.tree, to)
  for (const list of [there, here]) for (const d of list) {
    max = Math.max(max, d)
    sum += d
    n++
  }
  which.forEach((t, i) => {
    const p = across(onB.at, t), q = across(onA.at, tri[i]), l = Math.hypot(...p), k = Math.hypot(...q)
    area += l
    if (p[0] * q[0] + p[1] * q[1] + p[2] * q[2] < -0.2 * l * k) back += l
  })
  return { max, mean: sum / n, back, area }
}

/** Qué parte de la superficie puede mirar al revés sin que se vea rota: en el fondo de los pliegues siempre hay alguna cara dudosa. */
const TORN = 0.005
/**
 * Reduce sin que la superficie se aparte más de `limit` metros. El freno se mide de media en cada zona y lo que se promete es el máximo: si se
 * pasa, se repite con menos cuerda. Devuelve también cuánto se ha apartado cada malla.
 *
 * Sin `limit` llega a las caras que se piden, salvo que se rompa por el camino: entonces se queda en las menos con las que sigue entera, y lo dice (`torn`).
 */
export function reduceWithin(inputs: (ReduceInput & { copies?: number })[], faces: number, limit?: number): { out: Reduced[]; gone: Gone[]; torn: boolean } {
  const first = inputs.map((i) => new Reducer(i, true)), times = inputs.map((i) => i.copies ?? 1), trees: Skin[] = [], on = (i: number): Skin => (trees[i] ??= treeOn(inputs[i].mesh, inputs[i].matrix ?? m4.identity()))
  const once = (faces: number, limit?: number): { out: Reduced[]; gone: Gone[] } => {
    const out = lower(first, limit, times, faces)
    return { out, gone: out.map((r, i) => deviation(inputs[i].mesh, r.mesh, inputs[i].matrix, undefined, on(i))) }
  }
  if (limit !== undefined) for (let rope = 0.45, k = 0; ; k++) {
    const r = once(faces, limit * rope), worst = Math.max(...r.gone.map((g) => g.max))
    if (worst <= limit * 1.02 || k === 3) return { ...r, torn: false }
    rope *= Math.max(0.2, (0.9 * limit) / worst)
  }
  const part = (gone: Gone[]): number => gone.reduce((s, g, i) => s + g.back * times[i], 0) / (gone.reduce((s, g, i) => s + g.area * times[i], 0) || 1), asked = once(faces)
  if (part(asked.gone) <= TORN) return { ...asked, torn: false }
  // Hay mallas que ya son así: una hoja con sus dos caras en el mismo sitio. Lo que cuenta es lo que ha empeorado
  const least = part(inputs.map((n, i) => deviation(n.mesh, n.mesh, n.matrix, undefined, on(i)))) + TORN
  if (part(asked.gone) <= least) return { ...asked, torn: false }
  // Con la mitad de caras se aparta más o menos el doble. Si de pronto es mucho más, no se cruza con nada, pero la forma se ha perdido
  let bad = faces, good = first.reduce((s, r, i) => s + r.count * times[i], 0), best: typeof asked | null = null, slope = Infinity
  for (let k = 0; k < 5 && good > bad * 1.15; k++) {
    const n = Math.round(Math.sqrt(bad * good)), r = once(n), far = Math.max(...r.gone.map((g) => g.max))
    if (part(r.gone) <= least && far * n < slope * 6) (best = r), (good = n), (slope = Math.min(slope, far * n))
    else bad = n
  }
  return best ? { ...best, torn: true } : { ...asked, torn: false }
}

/** El ángulo (en grados) que no pasa el 98 % de las aristas: con un suavizado algo mayor, la malla se ve redonda. */
export function commonAngle(m: PolyMesh): number {
  const N = m.faceNormals(), angles: number[] = []
  for (const faces of m.edges().values()) {
    if (faces.length !== 2) continue
    const [f, g] = faces, d = N[f * 3] * N[g * 3] + N[f * 3 + 1] * N[g * 3 + 1] + N[f * 3 + 2] * N[g * 3 + 2]
    angles.push((Math.acos(Math.max(-1, Math.min(1, d))) * 180) / Math.PI)
  }
  return angles.length ? angles.sort((x, y) => x - y)[Math.floor((angles.length - 1) * 0.98)] : 0
}
