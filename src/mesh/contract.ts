// Contraer las aristas de una malla de triángulos, siempre la que menos mueve la superficie. La malla va en listas que pueden ver varios hilos, y se
// contrae entera (reduce.ts) o por franjas a la vez (`contractZones`): mientras lo que rodea a una arista sea de su franja, da igual lo que hagan las demás,
// y lo que toque a otra se deja para después. El resultado es el mismo que de una en una.

/** Un vértice libre va donde mejor quede; el de una línea solo se mueve por ella; uno fijo no se mueve. */
export const FREE = 0, LINE = 1, FIXED = 2
/** Números por vértice: cuádrica (6 + 3 + 1), su peso, y el centro de lo ya fundido (peso, x, y, z, cuadrado). */
export const Q = 16
/** Lo que cuenta alargar un triángulo frente a mover la superficie: solo desempata donde todo es plano. */
const SHAPE = 1e-6
/** De ninguna franja. */
export const NOBODY = 255

/** La malla según se va quedando sin caras. */
export type Flesh = {
  /** Los vértices de cada triángulo (el primero negativo si ya no está), su región y su material. */
  T: Int32Array
  region: Int32Array
  paint: Int32Array
  /** Dónde está cada vértice, su sitio en el patrón, y la UV de cada esquina. */
  X: Float64Array
  S: Float64Array | null
  C: Float32Array | null
  kind: Uint8Array
  moved: Uint8Array
  /** Las esquinas de cada vértice, en cadena. Sin ninguna (−1), ya no está. */
  head: Int32Array
  next: Int32Array
  q: Float64Array
  /** Cuántas veces ha cambiado cada vértice, y una marca para no contarlos dos veces. */
  stamp: Int32Array
  mark: Int32Array
}
export const FLESH = ["T", "region", "paint", "X", "S", "C", "kind", "moved", "head", "next", "q", "stamp", "mark"] as const
/** Aristas que se pueden contraer: sus vértices y cómo estaban, cuál desaparece (−1, ninguno: los dos van a un sitio nuevo), lo que cuesta y dónde queda. */
export type Bids = { u: Int32Array; v: Int32Array; su: Int32Array; sv: Int32Array; goes: Int32Array; cost: Float64Array; to: Float64Array }

export class Contraction {
  /** Triángulos que quedan. */
  count = 0
  protected T!: Int32Array
  protected region!: Int32Array
  protected paint!: Int32Array
  protected X!: Float64Array
  protected S: Float64Array | null = null
  protected C: Float32Array | null = null
  protected kind!: Uint8Array
  protected moved!: Uint8Array
  protected head!: Int32Array
  protected next!: Int32Array
  protected q!: Float64Array
  protected stamp!: Int32Array
  protected mark!: Int32Array
  protected tick = 0
  protected perRegion!: Int32Array
  protected limit2 = Infinity
  /** No se contrae nada que cueste más. */
  protected until = Infinity
  /** De qué franja es cada vértice, cuál es la de aquí, y las aristas que se han quedado esperando. */
  protected zone: Uint8Array | null = null
  protected mine = 0
  protected held: number[] = []
  // Candidatos: montículo binario de índices, con sus costes al lado (buscándolos por índice, cada comparación iría a otra punta de la memoria), y sus datos
  protected heap = new Int32Array(0)
  protected cost = new Float64Array(0)
  protected size = 0
  protected cu = new Int32Array(0)
  protected cv = new Int32Array(0)
  protected su = new Int32Array(0)
  protected sv = new Int32Array(0)
  /** Dónde queda cada uno (tres números) y cuál de los dos desaparece. */
  protected to = new Float64Array(0)
  protected goes = new Int32Array(0)
  protected spare: number[] = []
  protected used = 0
  /** Las que no cabían: sus vértices y cómo estaban. */
  protected late: number[] = []
  protected progress = 0
  protected p = new Float64Array(3)
  protected best = Infinity
  protected et = new Int32Array(2)

  /** Sitio para `room` candidatos, y ninguno todavía. */
  protected empty(room: number): void {
    this.heap = new Int32Array(room)
    this.cost = new Float64Array(room)
    this.cu = new Int32Array(room)
    this.cv = new Int32Array(room)
    this.su = new Int32Array(room)
    this.sv = new Int32Array(room)
    this.to = new Float64Array(room * 3)
    this.goes = new Int32Array(room)
    this.size = this.used = 0
    this.spare = []
  }
  /** Apunta una arista ya medida, si no se aparta de más. */
  protected take(b: Bids, i: number): void {
    const { p } = this
    p[0] = b.to[i * 3]
    p[1] = b.to[i * 3 + 1]
    p[2] = b.to[i * 3 + 2]
    this.gone = b.goes[i]
    this.put(b.u[i], b.v[i], b.cost[i])
  }

  /** Cuántos triángulos comparten una arista; los dos primeros quedan en `et`. */
  protected edge(a: number, b: number): number {
    const T = this.T
    let n = 0
    for (let c = this.head[a]; c >= 0; c = this.next[c]) {
      const t = ((c / 3) | 0) * 3
      if (T[t] < 0 || (T[t] !== b && T[t + 1] !== b && T[t + 2] !== b)) continue
      if (n < 2) this.et[n] = t / 3
      n++
    }
    return n
  }
  protected corner(t: number, v: number): number {
    const T = this.T
    return T[t * 3] === v ? t * 3 : T[t * 3 + 1] === v ? t * 3 + 1 : t * 3 + 2
  }
  protected sameUV(c: number, d: number): boolean {
    const C = this.C!
    return Math.abs(C[c * 2] - C[d * 2]) < 1e-6 && Math.abs(C[c * 2 + 1] - C[d * 2 + 1]) < 1e-6
  }
  /** Con los dos triángulos de la arista en `et`: ¿separa regiones, materiales o trozos de textura? */
  protected feature(a: number, b: number): boolean {
    const [s, t] = this.et
    if (this.region[s] !== this.region[t] || this.paint[s] !== this.paint[t]) return true
    return !!this.C && (!this.sameUV(this.corner(s, a), this.corner(t, a)) || !this.sameUV(this.corner(s, b), this.corner(t, b)))
  }

  /** Lo que se aparta de las superficies ya fundidas en `v` un punto (al cuadrado, en metros). */
  protected off(v: number, x: number, y: number, z: number): number {
    const q = this.q, o = v * Q, w = q[o + 10]
    if (!(w > 0)) return 0
    const e = x * (q[o] * x + 2 * (q[o + 1] * y + q[o + 2] * z + q[o + 6])) + y * (q[o + 3] * y + 2 * (q[o + 4] * z + q[o + 7])) + z * (q[o + 5] * z + 2 * q[o + 8]) + q[o + 9]
    return e > 0 ? e / w : 0
  }
  /** Deja en `best` lo que se aparta la superficie si `u` y `v` acaban en ese punto, y devuelve el coste con el desempate. */
  protected price(u: number, v: number, x: number, y: number, z: number): number {
    const q = this.q, a = u * Q, b = v * Q, w = q[a + 11] + q[b + 11]
    this.best = Math.max(this.off(u, x, y, z), this.off(v, x, y, z))
    if (!(w > 0)) return this.best
    const r = (w * (x * x + y * y + z * z) - 2 * (x * (q[a + 12] + q[b + 12]) + y * (q[a + 13] + q[b + 13]) + z * (q[a + 14] + q[b + 14])) + q[a + 15] + q[b + 15]) / w
    return this.best + SHAPE * Math.max(0, r)
  }
  /** Dónde quedaría la arista contraída (en `p`) y cuánto cuesta. Infinity = no se puede. `gone` es el que desaparece. */
  protected gone = 0
  protected place(u: number, v: number): number {
    const { kind, X, p, q } = this, ku = kind[u], kv = kind[v]
    if (ku === FIXED && kv === FIXED) return Infinity
    if (ku !== FREE && kv !== FREE) {
      const n = this.edge(u, v)
      if (n > 2 || (n === 2 && !this.feature(u, v))) return Infinity
    }
    let stay = -1
    if (ku !== kv) stay = ku > kv ? u : v
    else if (ku === LINE) {
      const a = this.price(u, v, X[u * 3], X[u * 3 + 1], X[u * 3 + 2]), b = this.price(u, v, X[v * 3], X[v * 3 + 1], X[v * 3 + 2])
      stay = a <= b ? u : v
    }
    if (stay >= 0) {
      this.gone = stay === u ? v : u
      p[0] = X[stay * 3]
      p[1] = X[stay * 3 + 1]
      p[2] = X[stay * 3 + 2]
      return this.price(u, v, p[0], p[1], p[2])
    }
    this.gone = -1
    // El punto que menos se aparta de todos los planos
    const a = u * Q, b = v * Q, k = SHAPE * (q[a + 10] + q[b + 10]), w = q[a + 11] + q[b + 11], s = w > 0 ? k / w : 0
    const a00 = q[a] + q[b] + k, a01 = q[a + 1] + q[b + 1], a02 = q[a + 2] + q[b + 2], a11 = q[a + 3] + q[b + 3] + k, a12 = q[a + 4] + q[b + 4], a22 = q[a + 5] + q[b + 5] + k
    const r0 = s * (q[a + 12] + q[b + 12]) - q[a + 6] - q[b + 6], r1 = s * (q[a + 13] + q[b + 13]) - q[a + 7] - q[b + 7], r2 = s * (q[a + 14] + q[b + 14]) - q[a + 8] - q[b + 8]
    const c00 = a11 * a22 - a12 * a12, c01 = a02 * a12 - a01 * a22, c02 = a01 * a12 - a02 * a11, det = a00 * c00 + a01 * c01 + a02 * c02
    const mx = (X[u * 3] + X[v * 3]) / 2, my = (X[u * 3 + 1] + X[v * 3 + 1]) / 2, mz = (X[u * 3 + 2] + X[v * 3 + 2]) / 2
    if (det > 0) {
      p[0] = (c00 * r0 + c01 * r1 + c02 * r2) / det
      p[1] = (c01 * r0 + (a00 * a22 - a02 * a02) * r1 + (a01 * a02 - a00 * a12) * r2) / det
      p[2] = (c02 * r0 + (a01 * a02 - a00 * a12) * r1 + (a00 * a11 - a01 * a01) * r2) / det
      const l2 = (X[u * 3] - X[v * 3]) ** 2 + (X[u * 3 + 1] - X[v * 3 + 1]) ** 2 + (X[u * 3 + 2] - X[v * 3 + 2]) ** 2
      if ((p[0] - mx) ** 2 + (p[1] - my) ** 2 + (p[2] - mz) ** 2 <= l2 * 2.25) return this.price(u, v, p[0], p[1], p[2])
    }
    // Se iría lejos (caras casi paralelas): el mejor de los tres de siempre
    let least = Infinity, pick = 0
    for (let i = 0; i < 3; i++) {
      const c = i === 0 ? this.price(u, v, mx, my, mz) : this.price(u, v, X[(i === 1 ? u : v) * 3], X[(i === 1 ? u : v) * 3 + 1], X[(i === 1 ? u : v) * 3 + 2])
      if (c < least) {
        least = c
        pick = i
      }
    }
    const o = (pick === 1 ? u : v) * 3
    p[0] = pick ? X[o] : mx
    p[1] = pick ? X[o + 1] : my
    p[2] = pick ? X[o + 2] : mz
    return this.price(u, v, p[0], p[1], p[2])
  }

  protected offer(u: number, v: number): void {
    const c = this.place(u, v)
    if (!(c < Infinity) || this.best > this.limit2) return
    this.put(u, v, c)
  }
  protected put(u: number, v: number, c: number): void {
    let i = this.spare.pop() ?? this.used++
    if (i >= this.cu.length) {
      const grow = <A extends Int32Array | Float64Array>(a: A): A => {
        const b = new (a.constructor as any)(a.length * 2)
        b.set(a)
        return b
      }
      this.heap = grow(this.heap)
      this.cost = grow(this.cost)
      this.cu = grow(this.cu)
      this.cv = grow(this.cv)
      this.su = grow(this.su)
      this.sv = grow(this.sv)
      this.to = grow(this.to)
      this.goes = grow(this.goes)
    }
    this.to[i * 3] = this.p[0]
    this.to[i * 3 + 1] = this.p[1]
    this.to[i * 3 + 2] = this.p[2]
    this.goes[i] = this.gone
    this.cu[i] = u
    this.cv[i] = v
    this.su[i] = this.stamp[u]
    this.sv[i] = this.stamp[v]
    const { heap, cost } = this
    let k = this.size++
    while (k > 0) {
      const up = (k - 1) >> 1
      if (cost[up] <= c) break
      heap[k] = heap[up]
      cost[k] = cost[up]
      k = up
    }
    heap[k] = i
    cost[k] = c
  }
  protected pop(): void {
    const { heap, cost } = this, n = --this.size, last = heap[n], c = cost[n]
    let k = 0
    for (;;) {
      let l = k * 2 + 1
      if (l >= n) break
      let least = cost[l]
      if (l + 1 < n && cost[l + 1] < least) least = cost[++l]
      if (least >= c) break
      heap[k] = heap[l]
      cost[k] = least
      k = l
    }
    heap[k] = last
    cost[k] = c
  }

  /** ¿Siguen los dos como cuando se midió? */
  protected fresh(u: number, v: number, su: number, sv: number): boolean {
    return this.head[u] >= 0 && this.head[v] >= 0 && su === this.stamp[u] && sv === this.stamp[v]
  }
  /**
   * ¿Es de esta franja todo lo que rodea a los dos? Si no, lo de al lado puede haber cambiado antes que ellos, o hacerlo a la vez: se quedan quietos
   * desde ahora, y con ellos lo que los toque más tarde.
   */
  private clear(u: number, v: number): boolean {
    const { T, head, next, mine } = this, zone = this.zone!
    for (let o = u; ; o = v) {
      for (let c = head[o]; c >= 0; c = next[c]) {
        const t = c - (c % 3)
        if (T[t] >= 0 && (zone[T[t]] !== mine || zone[T[t + 1]] !== mine || zone[T[t + 2]] !== mine)) {
          zone[u] = zone[v] = NOBODY
          return false
        }
      }
      if (o === v) return true
    }
  }

  /** ¿Se puede contraer (`p` y `gone` ya puestos) sin dar la vuelta a ninguna cara ni pegar la malla consigo misma? */
  protected fits(u: number, v: number): boolean {
    const { T, X, p, mark, head, next } = this, n = this.edge(u, v)
    if (n < 1 || n > 2) return false
    const [e0, e1] = this.et, tick = ++this.tick
    // Una región no desaparece del todo
    const r0 = this.region[e0], r1 = n === 2 ? this.region[e1] : -1
    if (this.perRegion[r0] <= (r0 === r1 ? 2 : 1) || (r1 >= 0 && r1 !== r0 && this.perRegion[r1] <= 1)) return false
    // Vecinos en común: solo los de enfrente
    let shared = 0
    for (let c = head[u]; c >= 0; c = next[c]) {
      const t = c - (c % 3)
      if (T[t] >= 0) for (let k = 0; k < 3; k++) mark[T[t + k]] = tick
    }
    mark[u] = mark[v] = 0
    for (let c = head[v]; c >= 0; c = next[c]) {
      const t = c - (c % 3)
      if (T[t] < 0) continue
      for (let k = 0; k < 3; k++)
        if (mark[T[t + k]] === tick) {
          mark[T[t + k]] = 0
          shared++
        }
    }
    if (shared !== n) return false
    if (n === 2) {
      const a = T[e0 * 3] + T[e0 * 3 + 1] + T[e0 * 3 + 2] - u - v, b = T[e1 * 3] + T[e1 * 3 + 1] + T[e1 * 3 + 2] - u - v
      if (this.closes(u, a, b) && this.closes(v, a, b)) return false
    }
    if (this.C && this.gone >= 0 && !this.follows(this.gone, this.gone === u ? v : u, n)) return false
    // Ninguna cara se da la vuelta ni se queda en astilla
    for (let side = 0; side < 2; side++) {
      const w = side ? v : u, o = side ? u : v
      if (this.gone >= 0 && w !== this.gone) continue
      for (let c = head[w]; c >= 0; c = next[c]) {
        const t = c - (c % 3), k = c % 3
        if (T[t] < 0) continue
        const b = T[t + ((k + 1) % 3)], d = T[t + ((k + 2) % 3)]
        if (b === o || d === o) continue
        const bx = X[b * 3], by = X[b * 3 + 1], bz = X[b * 3 + 2], ex = X[d * 3] - bx, ey = X[d * 3 + 1] - by, ez = X[d * 3 + 2] - bz
        const ax = X[w * 3] - bx, ay = X[w * 3 + 1] - by, az = X[w * 3 + 2] - bz, qx = p[0] - bx, qy = p[1] - by, qz = p[2] - bz
        const nx = ey * az - ez * ay, ny = ez * ax - ex * az, nz = ex * ay - ey * ax, mx = ey * qz - ez * qy, my = ez * qx - ex * qz, mz = ex * qy - ey * qx
        const n2 = nx * nx + ny * ny + nz * nz, m2 = mx * mx + my * my + mz * mz, dot = nx * mx + ny * my + nz * mz
        if (!(m2 > 0)) return false
        if (n2 > 0 && (dot <= 0 || dot * dot < 0.09 * n2 * m2)) return false
        const e2 = ex * ex + ey * ey + ez * ez, was = Math.sqrt(n2) / (e2 + ax * ax + ay * ay + az * az + (ax - ex) ** 2 + (ay - ey) ** 2 + (az - ez) ** 2)
        const now = Math.sqrt(m2) / (e2 + qx * qx + qy * qy + qz * qz + (qx - ex) ** 2 + (qy - ey) ** 2 + (qz - ez) ** 2)
        if (now < 0.012 && now < was) return false
      }
    }
    return true
  }
  /** ¿Hay un triángulo de `v` con esos otros dos vértices? */
  protected closes(v: number, a: number, b: number): boolean {
    const T = this.T
    for (let c = this.head[v]; c >= 0; c = this.next[c]) {
      const t = c - (c % 3)
      if (T[t] >= 0 && T[t] + T[t + 1] + T[t + 2] - v === a + b && (T[t] === a || T[t + 1] === a || T[t + 2] === a)) return true
    }
    return false
  }
  /** Al llevar `v` hasta `u`, ¿sabe cada esquina de `v` qué UV le toca allí? */
  protected follows(v: number, u: number, n: number): boolean {
    const T = this.T, a = this.corner(this.et[0], v), b = n === 2 ? this.corner(this.et[1], v) : a, x = this.corner(this.et[0], u), y = n === 2 ? this.corner(this.et[1], u) : x
    if (this.sameUV(a, b) && !this.sameUV(x, y)) return false
    for (let c = this.head[v]; c >= 0; c = this.next[c]) if (T[c - (c % 3)] >= 0 && !this.sameUV(c, a) && !this.sameUV(c, b)) return false
    return true
  }

  /** Lo que costaría la siguiente arista. Infinity = no queda ninguna, o la siguiente cuesta más de `until`. */
  protected collapse(): number {
    for (;;) {
      while (this.size) {
        if (this.cost[0] > this.until) return Infinity
        const i = this.heap[0], u = this.cu[i], v = this.cv[i]
        if (this.fresh(u, v, this.su[i], this.sv[i])) {
          if (this.zone && !this.clear(u, v)) {
            this.held.push(i, this.cost[0])
            this.pop()
            continue
          }
          // Ninguno de los dos ha cambiado desde que se midió: queda donde se dijo
          this.p[0] = this.to[i * 3]
          this.p[1] = this.to[i * 3 + 1]
          this.p[2] = this.to[i * 3 + 2]
          this.gone = this.goes[i]
          if (this.fits(u, v)) return this.cost[0]
          this.late.push(u, v, this.su[i], this.sv[i])
        }
        this.pop()
        this.spare.push(i)
      }
      // Lo que no cabía puede caber ahora que lo de alrededor ha cambiado
      if (this.zone || !this.late.length || !this.progress) return Infinity
      const again = this.late
      this.late = []
      this.progress = 0
      for (let k = 0; k < again.length; k += 4) if (this.fresh(again[k], again[k + 1], again[k + 2], again[k + 3])) this.offer(again[k], again[k + 1])
    }
  }

  /** Quita la arista que `collapse` acaba de mirar. */
  protected contract(): void {
    const { T, X, q, p, head, next, C, S } = this, i = this.heap[0]
    let u = this.cu[i], v = this.cv[i]
    this.pop()
    this.spare.push(i)
    if (this.gone === u) [u, v] = [v, u]
    const n = this.edge(u, v), [e0, e1] = this.et
    if (this.gone >= 0) {
      if (C) {
        const a = this.corner(e0, v), x = this.corner(e0, u), b = n === 2 ? this.corner(e1, v) : a, y = n === 2 ? this.corner(e1, u) : x, vals = [C[x * 2], C[x * 2 + 1], C[y * 2], C[y * 2 + 1]]
        for (let c = head[v]; c >= 0; c = next[c]) {
          const t = (c / 3) | 0
          if (T[t * 3] < 0 || t === e0 || (n === 2 && t === e1)) continue
          const s = this.sameUV(c, a) ? 0 : this.sameUV(c, b) ? 2 : 0
          C[c * 2] = vals[s]
          C[c * 2 + 1] = vals[s + 1]
        }
      }
    } else if (C || S) {
      // Un sitio nuevo: lo suyo se lee en el triángulo de la arista que tiene debajo
      let t = e0, w = this.weights(e0, u, v)
      if (n === 2 && w[2] < 0) {
        const o = this.weights(e1, u, v)
        if (o[2] > w[2]) {
          t = e1
          w = o
        }
      }
      const z = T[t * 3] + T[t * 3 + 1] + T[t * 3 + 2] - u - v
      if (C) {
        const a = this.corner(t, u) * 2, b = this.corner(t, v) * 2, c = this.corner(t, z) * 2, s = w[0] * C[a] + w[1] * C[b] + w[2] * C[c], r = w[0] * C[a + 1] + w[1] * C[b + 1] + w[2] * C[c + 1]
        for (const o of [u, v])
          for (let c2 = head[o]; c2 >= 0; c2 = next[c2]) {
            C[c2 * 2] = s
            C[c2 * 2 + 1] = r
          }
      }
      if (S) for (let k = 0; k < 3; k++) S[u * 3 + k] = w[0] * S[u * 3 + k] + w[1] * S[v * 3 + k] + w[2] * S[z * 3 + k]
    }
    for (const t of n === 2 ? [e0, e1] : [e0]) {
      this.perRegion[this.region[t]]--
      T[t * 3] = -1 - T[t * 3]
      this.count--
    }
    if (this.gone < 0) {
      this.moved[u] = 1
      for (let k = 0; k < 3; k++) X[u * 3 + k] = p[k]
    }
    for (let k = 0; k < Q; k++) q[u * Q + k] += q[v * Q + k]
    this.kind[u] = Math.max(this.kind[u], this.kind[v])
    // Sus caras pasan a ser del que queda; de paso, fuera las muertas
    let list = -1
    for (const o of [u, v])
      for (let c = head[o], after = 0; c >= 0; c = after) {
        after = next[c]
        if (T[c - (c % 3)] < 0) continue
        T[c] = u
        next[c] = list
        list = c
      }
    head[u] = list
    head[v] = -1
    this.stamp[u]++
    this.progress++
    const tick = ++this.tick
    this.mark[u] = tick
    for (let c = list; c >= 0; c = next[c]) {
      const t = c - (c % 3)
      for (let k = 0; k < 3; k++) {
        const w = T[t + k]
        if (this.mark[w] === tick) continue
        this.mark[w] = tick
        this.offer(u, w)
      }
    }
  }
  /** Lo que pesa cada esquina (u, v y la de enfrente) en el punto `p`, dentro del plano de ese triángulo. */
  protected weights(t: number, u: number, v: number): [number, number, number] {
    const { T, X, p } = this, w = T[t * 3] + T[t * 3 + 1] + T[t * 3 + 2] - u - v
    const ax = X[v * 3] - X[u * 3], ay = X[v * 3 + 1] - X[u * 3 + 1], az = X[v * 3 + 2] - X[u * 3 + 2], bx = X[w * 3] - X[u * 3], by = X[w * 3 + 1] - X[u * 3 + 1], bz = X[w * 3 + 2] - X[u * 3 + 2]
    const x = p[0] - X[u * 3], y = p[1] - X[u * 3 + 1], z = p[2] - X[u * 3 + 2], aa = ax * ax + ay * ay + az * az, ab = ax * bx + ay * by + az * bz, bb = bx * bx + by * by + bz * bz
    const pa = x * ax + y * ay + z * az, pb = x * bx + y * by + z * bz, det = aa * bb - ab * ab
    if (!(det > aa * bb * 1e-9)) {
      const s = aa > 0 ? Math.max(0, Math.min(1, pa / aa)) : 0
      return [1 - s, s, 0]
    }
    const s = Math.max(-0.5, Math.min(1.5, (pa * bb - pb * ab) / det)), r = Math.max(-0.5, Math.min(1.5, (pb * aa - pa * ab) / det))
    return [1 - s - r, s, r]
  }

  /** Mide las aristas de un trozo de la malla. Cada una, una vez: la de dentro la ven sus dos caras en sentidos contrarios. */
  static price(task: PriceTask, s: number): void {
    const r = new Contraction(), { T, bids, best, tally } = task
    for (const k of FLESH) (r as any)[k] = task[k]
    let n = s * STRETCH
    for (let c = n, end = Math.min(T.length, c + STRETCH); c < end; c++) {
      const t = c - (c % 3), a = T[c], b = T[c - t === 2 ? t : c + 1]
      if (T[t] < 0 || !(a < b || r.edge(a, b) !== 2)) continue
      const cost = r.place(a, b)
      if (!(cost < Infinity)) continue
      bids.u[n] = a
      bids.v[n] = b
      bids.goes[n] = r.gone
      bids.cost[n] = cost
      for (let k = 0; k < 3; k++) bids.to[n * 3 + k] = r.p[k]
      best[n++] = r.best
    }
    tally[s] = n - s * STRETCH
  }
  /** Contrae la franja `z` hasta donde diga la tarea, y deja escrito lo que queda por contraer. */
  static strip(task: ZonesTask, z: number): void {
    const r = new Contraction(), { list, from, bids, base, out, late, tally, tick } = task
    // Lo hecho no se puede hacer otra vez: si el corro ha perdido a alguien y vuelve a empezar, que se sepa
    if (Atomics.add(tally, z * TALLY + 6, 1)) return
    for (const k of FLESH) (r as any)[k] = task[k]
    r.perRegion = new Int32Array(task.regions).fill(0x40000000)
    r.zone = task.zone
    r.mine = z
    r.limit2 = task.limit2
    r.until = task.until
    r.tick = tick
    r.empty(Math.max(64, (from[z + 1] - from[z]) * 1.5) | 0)
    for (let k = from[z]; k < from[z + 1]; k++) r.take(bids, list[k])
    while (r.collapse() < Infinity) r.contract()
    let n = base[z], m = base[z]
    const end = base[z + 1], { cu, cv, su, sv, goes, to } = r, leave = (i: number, cost: number): void => {
      if (n >= end || !r.fresh(cu[i], cv[i], su[i], sv[i])) return
      out.u[n] = cu[i]
      out.v[n] = cv[i]
      out.su[n] = su[i]
      out.sv[n] = sv[i]
      out.goes[n] = goes[i]
      out.cost[n] = cost
      for (let k = 0; k < 3; k++) out.to[n * 3 + k] = to[i * 3 + k]
      n++
    }
    for (let k = 0; k < r.size; k++) leave(r.heap[k], r.cost[k])
    for (let k = 0; k < r.held.length; k += 2) leave(r.held[k], r.held[k + 1])
    for (let k = 0; k < r.late.length; k += 4) if (r.fresh(r.late[k], r.late[k + 1], r.late[k + 2], r.late[k + 3]) && m < end) late.set(r.late.slice(k, k + 4), m++ * 4)
    tally.set([-r.count, n - base[z], m - base[z], r.progress, r.tick, n >= end || m >= end ? 1 : 0], z * TALLY)
    for (let k = 0; k < task.regions; k++) task.lost[z * task.regions + k] = 0x40000000 - r.perRegion[k]
  }
}

/** Números por franja en `tally`: triángulos quitados, aristas que quedan, las que no se podían contraer, cuántas se han contraído, por qué marca se va, si no le ha llegado el sitio y cuántas veces se ha pedido. */
export const TALLY = 7
export type ZonesTask = Flesh & {
  zone: Uint8Array
  /** Las aristas que se pueden contraer, y cuáles son de cada franja: las de `list` de `from[z]` a `from[z + 1]`. */
  bids: Bids
  list: Int32Array
  from: Int32Array
  until: number
  limit2: number
  regions: number
  tick: number
  /** Desde dónde escribe cada franja en `out` y en `late`; lo que ha hecho cada una; y cuántos triángulos pierde cada región. */
  base: Int32Array
  out: Bids
  late: Int32Array
  tally: Int32Array
  lost: Int32Array
}
/** Lo que cuesta cada arista, a trozos de `STRETCH` esquinas: cada uno escribe las suyas en `bids` desde su primera esquina, y en `tally` cuántas son. `best`: lo que aparta. */
export type PriceTask = Flesh & { bids: Bids; best: Float64Array; tally: Int32Array }
export const STRETCH = 6144
export function priceEdges(task: PriceTask, a: number, b: number): void {
  for (let s = a; s < b; s++) Contraction.price(task, s)
}
/** Contrae a la vez las franjas `a` a `b`. */
export function contractZones(task: ZonesTask, a: number, b: number): void {
  for (let z = a; z < b; z++) Contraction.strip(task, z)
}
