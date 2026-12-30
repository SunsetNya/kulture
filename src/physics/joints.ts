// Articulaciones entre cuerpos rígidos: bisagras, rótulas, soldaduras y cuerdas. Cada una son unas filas, y cada fila dice a qué velocidad
// pueden moverse los dos cuerpos en una dirección o alrededor de un eje. Se resuelven a la vez que los contactos (world.ts): una puerta que se
// apoya en el tope o una cadena que se enrolla en un poste no son casos aparte. Pero las que siempre tiran (todo menos topes y cuerdas) se
// resuelven juntas y de una vez, con su matriz: pasada a pasada, una bola pesada al final de una cadena fina la estiraría como un chicle.

import { hypot } from "../math/vec.ts"
import type { Vec3 } from "../math/vec.ts"
import type { World } from "./world.ts"

export type JointKind = "hinge" | "ball" | "weld" | "rope"
export type JointInit = {
  a: number
  /** El otro cuerpo; -1, un sitio del mundo. */
  b: number
  kind: JointKind
  /** Dónde se unen, en el mundo y tal como están ahora. Una cuerda va de `at`, en `a`, a `to`, en `b`. */
  at: Vec3
  to?: Vec3
  /** El eje de una bisagra. */
  axis?: Vec3
  /** Bisagra: entre qué giros se mueve `a`, en radianes desde ahora. Rótula: lo que se puede doblar. */
  limits?: readonly [number, number]
  /** Lo que mide una cuerda. */
  length?: number
  /** Con qué fuerza se rompe, en veces lo que pesa el menor de los dos. */
  breaks?: number
  /** Lo que se frena sola, por segundo. */
  damp?: number
}
type Joint = JointInit & {
  /** Los puntos en los ejes de cada cuerpo, el eje en los de cada uno, y una dirección que dice el cero del giro. */
  pa: Vec3; pb: Vec3; ua: Vec3; ub: Vec3; za: Vec3; zb: Vec3; q0: number[]
  turn: number; first: number; rows: number; broken: boolean; strength: number
  /** Los impulsos del paso anterior, por fila. */
  was: Float64Array
}

/** Números por fila: dirección (0), brazo × dirección de un cuerpo (3) y del otro (6), los dos por la inercia (9, 12), masa (15), error (16), de qué clase es (17) e impulso (18). */
const RT = 19
/** Clases de fila: igualdad; solo tira hacia aquí cuando se acaba el margen. */
const EQUAL = 0, LEAST = 1
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]

export class Joints {
  readonly list: Joint[] = []
  /** Las que se han roto, y cuándo. */
  readonly snapped: { joint: number; time: number }[] = []
  private R = new Float64Array(0)
  private B = new Int32Array(0)
  private old = new Float64Array(0)
  private dir = new Float64Array(0)
  private n = 0
  /** Las filas que siempre tiran, y su matriz partida en L·Lᵀ: de cada una, desde qué columna tiene algo, y dónde empieza en la lista. */
  private equal: number[] = []
  private low = new Int32Array(0)
  private head = new Int32Array(1)
  private L = new Float64Array(0)
  private x = new Float64Array(0)
  private apart = new Set<number>()
  private readonly w: World
  constructor(w: World) { this.w = w }

  /** ¿Hay que saltarse el choque de esta pareja? */
  joined(a: number, b: number): boolean { return this.apart.has(a < b ? a * 65536 + b : b * 65536 + a) }

  /** Suelta todo lo que lleve un cuerpo que ya no está. */
  forget(i: number): void { for (const j of this.list) if (j.a === i || j.b === i) j.broken = true }
  /** Que estos dos no choquen. */
  ignore(a: number, b: number): void { this.apart.add(a < b ? a * 65536 + b : b * 65536 + a) }

  add(j: JointInit): number {
    const { w } = this, b = j.b < 0 || (w.fixed[j.b] && !w.driven(j.b)) ? w.world : j.b, inA = (v: Vec3): Vec3 => this.local(j.a, v), inB = (v: Vec3): Vec3 => this.local(b, v), from = (i: number, p: Vec3): Vec3 => [p[0] - w.X[i * 3], p[1] - w.X[i * 3 + 1], p[2] - w.X[i * 3 + 2]]
    const u = j.axis ?? [0, 0, 1], z: Vec3 = Math.abs(u[0]) < 0.6 ? cross(u, [1, 0, 0]) : cross(u, [0, 1, 0]), l = Math.hypot(...z)
    for (let k = 0; k < 3; k++) z[k] /= l
    const light = Math.max(w.lightness(j.a), w.lightness(b))
    if (j.b >= 0 && j.kind !== "rope") this.ignore(j.a, j.b)
    return this.list.push({ ...j, b, pa: inA(from(j.a, j.at)), pb: inB(from(b, j.to ?? j.at)), ua: inA(u), ub: inB(u), za: inA(z), zb: inB(z), q0: this.relative(j.a, b), turn: 0, first: 0, rows: 0, broken: false, strength: j.breaks === undefined ? Infinity : (j.breaks * w.gravity) / light, was: new Float64Array(8) }) - 1
  }
  private local(i: number, v: Vec3): Vec3 { const R = this.w.R, r = i * 9; return [0, 1, 2].map((k) => R[r + k * 3] * v[0] + R[r + k * 3 + 1] * v[1] + R[r + k * 3 + 2] * v[2]) as Vec3 }
  /** Un vector de los ejes de un cuerpo, en el mundo, contando lo que ha girado ya en este paso. */
  private world(i: number, v: Vec3): Vec3 {
    const { R, turned: T } = this.w, r = i * 9, o = i * 3, u = [0, 1, 2].map((k) => R[r + k] * v[0] + R[r + 3 + k] * v[1] + R[r + 6 + k] * v[2]) as Vec3, a = hypot(T[o], T[o + 1], T[o + 2])
    if (a < 1e-12) return u
    const e: Vec3 = [T[o] / a, T[o + 1] / a, T[o + 2] / a], c = Math.cos(a), s = Math.sin(a), x = cross(e, u), d = dot(e, u) * (1 - c)
    return [0, 1, 2].map((k) => u[k] * c + x[k] * s + e[k] * d) as Vec3
  }
  private facing(i: number): number[] {
    const { Q, turned: T } = this.w, o = i * 3, q = i * 4, a = hypot(T[o], T[o + 1], T[o + 2]), s = a > 1e-12 ? Math.sin(a / 2) / a : 0.5, c = Math.cos(a / 2), x = T[o] * s, y = T[o + 1] * s, z = T[o + 2] * s
    return [c * Q[q] + x * Q[q + 3] + y * Q[q + 2] - z * Q[q + 1], c * Q[q + 1] - x * Q[q + 2] + y * Q[q + 3] + z * Q[q], c * Q[q + 2] + x * Q[q + 1] - y * Q[q] + z * Q[q + 3], c * Q[q + 3] - x * Q[q] - y * Q[q + 1] - z * Q[q + 2]]
  }
  /** El giro de `a` visto desde `b`. */
  private relative(a: number, b: number): number[] {
    const [bx, by, bz, w] = this.facing(b), x = -bx, y = -by, z = -bz, [X, Y, Z, W] = this.facing(a)
    return [w * X + x * W + y * Z - z * Y, w * Y - x * Z + y * W + z * X, w * Z + x * Y - y * X + z * W, w * W - x * X - y * Y - z * Z]
  }

  /**
   * Prepara las filas para donde están los cuerpos ahora mismo, también a mitad de un paso: lo que tira una cadena cambia de dirección con cada
   * eslabón, y tirar un rato hacia donde estaba la haría vibrar hasta saltar. `warm`: qué parte de los impulsos de antes vale.
   */
  prepare(warm: number): void {
    const { w } = this
    if (this.R.length < this.list.length * 8 * RT) { this.R = new Float64Array(this.list.length * 8 * RT); this.B = new Int32Array(this.list.length * 16); this.old = new Float64Array(this.list.length * 8); this.dir = new Float64Array(this.list.length * 8) }
    this.n = 0
    for (const j of this.list) {
      if (j.broken) continue
      const { a, b } = j, ra = this.world(a, j.pa), rb = this.world(b, j.pb), gap = [0, 1, 2].map((k) => w.X[a * 3 + k] + w.moved[a * 3 + k] + ra[k] - w.X[b * 3 + k] - w.moved[b * 3 + k] - rb[k]) as Vec3
      j.first = this.n
      if (j.kind === "rope") {
        const l = Math.hypot(...gap), d: Vec3 = l > 1e-9 ? [-gap[0] / l, -gap[1] / l, -gap[2] / l] : [0, 0, 1]
        this.row(a, b, d, cross(ra, d), cross(rb, d), j.length! - l, LEAST)
      } else {
        for (let k = 0; k < 3; k++) { const d: Vec3 = [+(k === 0), +(k === 1), +(k === 2)]; this.row(a, b, d, cross(ra, d), cross(rb, d), gap[k], EQUAL) }
        const ua = this.world(a, j.ua), ub = this.world(b, j.ub)
        if (j.kind === "hinge") {
          const z = this.world(b, j.zb), t = cross(ub, z), off = cross(ub, ua), za = this.world(a, j.za), now = Math.atan2(dot(ub, cross(z, za)), dot(z, za))
          for (const e of [z, t]) this.row(a, b, [0, 0, 0], e, e, dot(e, off), EQUAL)
          j.turn += now - j.turn - 2 * Math.PI * Math.round((now - j.turn) / (2 * Math.PI))
          if (j.limits) { this.row(a, b, [0, 0, 0], ub, ub, j.turn - j.limits[0], LEAST); const back = ub.map((v) => -v) as Vec3; this.row(a, b, [0, 0, 0], back, back, j.limits[1] - j.turn, LEAST) }
        } else if (j.kind === "weld") {
          // Lo que ha girado una respecto a otra desde que se unieron, como un vector
          const [x, y, z, s] = this.relative(a, b), [p, q, r, c] = j.q0, k = s * c + x * p + y * q + z * r < 0 ? -2 : 2, turn = this.world(b, [k * (-s * p + x * c - y * r + z * q), k * (-s * q + x * r + y * c - z * p), k * (-s * r - x * q + y * p + z * c)])
          for (let e = 0; e < 3; e++) { const d: Vec3 = [+(e === 0), +(e === 1), +(e === 2)]; this.row(a, b, [0, 0, 0], d, d, turn[e], EQUAL) }
        } else if (j.limits) {
          const bend = cross(ub, ua), s = Math.hypot(...bend)
          if (s > 1e-6) { const d = bend.map((v) => -v / s) as Vec3; this.row(a, b, [0, 0, 0], d, d, j.limits[1] - Math.atan2(s, dot(ua, ub)), LEAST) }
        }
      }
      j.rows = this.n - j.first
      for (let k = 0; k < j.rows; k++) this.R[(j.first + k) * RT + 18] = j.was[k] * warm
    }
    this.factor()
  }
  /** Monta y parte la matriz de las filas que siempre tiran. Cada una solo se cruza con las de las uniones que comparten un cuerpo. */
  private factor(): void {
    const { R, B } = this, eq = (this.equal = []) as number[], last = new Map<number, number>()
    for (let i = 0; i < this.n; i++) if (R[i * RT + 17] === EQUAL) eq.push(i)
    const n = eq.length
    if (this.low.length < n) { this.low = new Int32Array(n); this.head = new Int32Array(n + 1); this.x = new Float64Array(n) }
    for (let r = 0; r < n; r++) {
      let from = r
      for (const b of [B[eq[r] * 2], B[eq[r] * 2 + 1]]) { if (b === this.w.world) continue; const f = last.get(b); if (f === undefined) last.set(b, r); else from = Math.min(from, f) }
      this.low[r] = from
      this.head[r + 1] = this.head[r] + r - from + 1
    }
    if (this.L.length < this.head[n]) this.L = new Float64Array(this.head[n] * 2)
    const { L, low, head } = this
    for (let r = 0; r < n; r++) {
      const base = head[r] - low[r]
      for (let c = low[r]; c <= r; c++) {
        let v = this.meet(eq[r], eq[c])
        // Un pelo de holgura: en un corro cerrado hay uniones que sobran y la matriz no tendría vuelta
        if (c === r) v = v * (1 + 1e-7) + 1e-12
        const other = head[c] - low[c]
        for (let k = Math.max(low[r], low[c]); k < c; k++) v -= L[base + k] * L[other + k]
        L[base + c] = c === r ? Math.sqrt(Math.max(v, 1e-9 * this.meet(eq[r], eq[r]) + 1e-300)) : v / L[head[c + 1] - 1]
      }
    }
  }
  /** Cuánto se nota en una fila un impulso dado por otra. */
  private meet(i: number, j: number): number {
    const { R, B } = this, p = i * RT, q = j * RT
    let v = 0
    for (let s = 0; s < 2; s++) for (let t = 0; t < 2; t++) {
      const b = B[i * 2 + s]
      if (b !== B[j * 2 + t] || b === this.w.world) continue
      let m = 0
      for (let c = 0; c < 3; c++) m += this.w.lightness(b) * R[p + c] * R[q + c] + R[p + 3 + s * 3 + c] * R[q + 9 + t * 3 + c]
      v += s === t ? m : -m
    }
    return v
  }
  /** Resuelve todas a la vez: `x` entra con lo que falta en cada una y sale con el impulso que lo arregla. */
  private solve(): void {
    const { L, low, head, x } = this, n = this.equal.length
    for (let r = 0; r < n; r++) { const base = head[r] - low[r]; let v = x[r]; for (let k = low[r]; k < r; k++) v -= L[base + k] * x[k]; x[r] = v / L[base + r] }
    for (let r = n - 1; r >= 0; r--) { const base = head[r] - low[r], v = (x[r] /= L[base + r]); for (let k = low[r]; k < r; k++) x[k] -= L[base + k] * v }
  }
  private row(a: number, b: number, d: Vec3, ea: Vec3, eb: Vec3, error: number, kind: number): void {
    const { R, B } = this, o = this.n * RT, I = this.w.inertia
    B[this.n * 2] = a
    B[this.n * 2 + 1] = b
    this.n++
    let k = (this.w.lightness(a) + this.w.lightness(b)) * dot(d, d)
    for (let c = 0; c < 3; c++) { R[o + c] = d[c]; R[o + 3 + c] = ea[c]; R[o + 6 + c] = eb[c] }
    for (const [i, e, at] of [[a, ea, 9], [b, eb, 12]] as const) {
      const g = i * 6
      R[o + at] = I[g] * e[0] + I[g + 3] * e[1] + I[g + 4] * e[2]
      R[o + at + 1] = I[g + 3] * e[0] + I[g + 1] * e[1] + I[g + 5] * e[2]
      R[o + at + 2] = I[g + 4] * e[0] + I[g + 5] * e[1] + I[g + 2] * e[2]
      k += e[0] * R[o + at] + e[1] * R[o + at + 1] + e[2] * R[o + at + 2]
    }
    R[o + 15] = k > 1e-12 ? 1 / k : 0
    // Lo que falta se cuenta desde el principio del paso
    R[o + 16] = error - this.along(this.n - 1, this.w.moved, this.w.turned)
    R[o + 17] = kind
  }
  /** Da un impulso por una fila a lo que diga `L` (velocidades o desplazamientos) y `A` (giros). */
  private push(i: number, j: number, L: Float64Array, A: Float64Array): void {
    const { R, B } = this, o = i * RT, a = B[i * 2], b = B[i * 2 + 1], ma = this.w.lightness(a) * j, mb = this.w.lightness(b) * j
    for (let c = 0; c < 3; c++) { L[a * 3 + c] += R[o + c] * ma; L[b * 3 + c] -= R[o + c] * mb; A[a * 3 + c] += R[o + 9 + c] * j; A[b * 3 + c] -= R[o + 12 + c] * j }
  }
  private along(i: number, L: Float64Array, A: Float64Array): number {
    const { R, B } = this, o = i * RT, a = B[i * 2] * 3, b = B[i * 2 + 1] * 3
    let v = 0
    for (let c = 0; c < 3; c++) v += R[o + c] * (L[a + c] - L[b + c]) + R[o + 3 + c] * A[a + c] - R[o + 6 + c] * A[b + c]
    return v
  }
  /** Los impulsos con los que se empieza. */
  start(V: Float64Array, W: Float64Array): void { for (let i = 0; i < this.n; i++) this.push(i, this.R[i * RT + 18], V, W) }
  /** Una pasada por todas. Devuelve la velocidad que más ha cambiado. */
  sweep(inv: number, back: boolean, V: Float64Array, W: Float64Array, D: Float64Array, T: Float64Array): number {
    const { R, equal, x } = this
    let most = 0
    const all = (): void => {
      equal.forEach((i, r) => { x[r] = -this.along(i, V, W); most = Math.max(most, Math.abs(x[r])) })
      if (equal.length) this.solve()
      equal.forEach((i, r) => { R[i * RT + 18] += x[r]; this.push(i, x[r], V, W) })
    }
    if (!back) all()
    if (equal.length < this.n) for (let e = 0; e < this.n; e++) {
      const i = back ? this.n - 1 - e : e, o = i * RT
      if (R[o + 17] !== LEAST || !R[o + 15]) continue
      const s = R[o + 16] + this.along(i, D, T), was = R[o + 18], j = Math.max(0, was - R[o + 15] * (this.along(i, V, W) + (s > 0 ? s * inv : 0))) - was
      if (!j) continue
      R[o + 18] += j
      this.push(i, j, V, W)
      most = Math.max(most, Math.abs(j) / R[o + 15])
    }
    if (back) all()
    return most
  }
  /** Para acelerar: guarda cómo están los impulsos; luego, cuánto han cambiado; y los lleva más allá. */
  keep(): void { for (let i = 0; i < this.n; i++) this.old[i] = this.R[i * RT + 18] }
  change(): number { let s = 0; for (let i = 0; i < this.n; i++) { const d = (this.old[i] = this.R[i * RT + 18] - this.old[i]); if (this.R[i * RT + 15]) s += (d * d) / this.R[i * RT + 15] } return s }
  carry(go: number): void { for (let i = 0; i < this.n; i++) { const p = go * this.dir[i]; this.R[i * RT + 18] += p; this.dir[i] = p + this.old[i] } }

  /** Junta lo que se haya separado, moviendo los cuerpos sin darles velocidad. */
  mend(back: boolean, D: Float64Array, T: Float64Array): void {
    const { equal, x } = this
    if (equal.length < this.n) for (let e = 0; e < this.n; e++) { const i = back ? this.n - 1 - e : e, o = i * RT, s = this.R[o + 16] + this.along(i, D, T); if (this.R[o + 17] === LEAST && s < 0) this.push(i, -0.9 * s * this.R[o + 15], D, T) }
    if (!equal.length) return
    equal.forEach((i, r) => (x[r] = -(this.R[i * RT + 16] + this.along(i, D, T))))
    this.solve()
    equal.forEach((i, r) => this.push(i, x[r], D, T))
  }
  /** Guarda los impulsos de esta parte del paso para empezar con ellos la siguiente. */
  hold(): void { for (const j of this.list) if (!j.broken) for (let k = 0; k < j.rows; k++) j.was[k] = this.R[(j.first + k) * RT + 18] }
  /** Lo deprisa que puede vibrar lo que está tenso, en radianes por segundo: cuanto más, más cortos los pasos. */
  get hum(): number {
    if (!this.list.length || !this.lastH) return 0
    const pull = new Map<number, number>()
    for (const j of this.list) {
      if (j.broken || !j.rows) continue
      const f = hypot(j.was[0], j.kind === "rope" ? 0 : j.was[1], j.kind === "rope" ? 0 : j.was[2]) / this.lastH
      for (const [i, p] of [[j.a, j.pa], [j.b, j.pb]] as const) if (i !== this.w.world && !this.w.fixed[i]) { const g = i * 6, I = this.w.inertia; pull.set(i, (pull.get(i) ?? 0) + f * (Math.hypot(...p) * Math.max(I[g], I[g + 1], I[g + 2]) + (j.kind === "rope" ? this.w.lightness(i) / Math.max(1e-6, j.length!) : 0))) }
    }
    return Math.sqrt(Math.max(0, ...pull.values()))
  }
  private lastH = 0
  /** Lo que tira cada una, por si se rompe; y frena las que se frenan solas. `h`: lo que dura una parte del paso; `dt`, el paso. */
  end(h: number, dt: number, V: Float64Array, W: Float64Array): void {
    this.lastH = h
    this.list.forEach((j, n) => {
      if (j.broken) return
      let pull = 0
      const lines = j.kind === "rope" ? 1 : 3
      for (let k = 0; k < j.rows; k++) { const v = (j.was[k] = this.R[(j.first + k) * RT + 18]); if (k < lines) pull += v * v }
      if (Math.sqrt(pull) / h > j.strength) { j.broken = true; this.snapped.push({ joint: n, time: this.w.time }); if (j.b !== this.w.world) this.apart.delete(j.a < j.b ? j.a * 65536 + j.b : j.b * 65536 + j.a); return }
      if (!j.damp || j.kind === "weld" || j.kind === "rope") return
      const k = 1 - Math.exp(-j.damp * dt), I = this.w.inertia, off = [0, 1, 2].map((c) => W[j.a * 3 + c] - W[j.b * 3 + c]) as Vec3, u = this.world(j.b, j.ub), e: Vec3 = j.kind === "hinge" ? (u.map((x) => x * dot(u, off)) as Vec3) : off, l = Math.hypot(...e)
      if (l < 1e-9) return
      const d = e.map((x) => x / l) as Vec3, by = (i: number): Vec3 => { const g = i * 6; return [I[g] * d[0] + I[g + 3] * d[1] + I[g + 4] * d[2], I[g + 3] * d[0] + I[g + 1] * d[1] + I[g + 5] * d[2], I[g + 4] * d[0] + I[g + 5] * d[1] + I[g + 2] * d[2]] }, A = by(j.a), B = by(j.b), t = (l * k) / (dot(d, A) + dot(d, B))
      for (let c = 0; c < 3; c++) { W[j.a * 3 + c] -= A[c] * t; W[j.b * 3 + c] += B[c] * t }
    })
  }
  /** Lo que se ha separado de más la que peor está, en metros, y lo girada que está cada bisagra. */
  error(): number { let most = 0; for (const j of this.list) { if (j.broken) continue; const ra = this.world(j.a, j.pa), rb = this.world(j.b, j.pb), l = Math.hypot(...[0, 1, 2].map((k) => this.w.X[j.a * 3 + k] + ra[k] - this.w.X[j.b * 3 + k] - rb[k])); most = Math.max(most, j.kind === "rope" ? l - j.length! : l) } return most }
}
