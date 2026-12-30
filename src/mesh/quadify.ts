// De una malla casi toda de cuadros a una solo de cuadros, sin partirla más. Las caras de lados impares van por parejas (en una malla cerrada siempre son un
// número par): una se corre hacia la otra, cara a cara por el camino más corto, y al encontrarse salen cuadros. Luego se giran aristas donde un vértice tiene
// demasiadas y otro pocas, y se quitan los que solo separan dos caras.

/** `fixed`: vértices que no se quitan. `wall`: ¿es esta arista un canto que no se puede cruzar? */
export type Rules = { fixed: (v: number) => boolean; wall: (a: number, b: number) => boolean }

export class Quads {
  readonly P: number[]
  readonly N: number[]
  /** null: la cara ya no está. */
  readonly faces: (number[] | null)[]
  /** Las caras de cada vértice. */
  readonly of: Set<number>[]
  private readonly rules: Rules

  constructor(P: number[], N: number[], faces: number[][], rules: Rules) {
    this.P = P
    this.N = N
    this.faces = faces.map((f) => [...f])
    this.of = Array.from({ length: P.length / 3 }, () => new Set<number>())
    this.faces.forEach((f, i) => f!.forEach((v) => this.of[v].add(i)))
    this.rules = rules
  }

  private put(i: number, f: number[]): void {
    for (const v of this.faces[i] ?? []) this.of[v].delete(i)
    this.faces[i] = f
    for (const v of f) this.of[v].add(i)
  }
  private drop(i: number): void {
    for (const v of this.faces[i]!) this.of[v].delete(i)
    this.faces[i] = null
  }
  private add(f: number[]): number {
    this.faces.push(null)
    this.put(this.faces.length - 1, f)
    return this.faces.length - 1
  }
  /** La cara del otro lado de la arista a→b de `i`; -1 si no hay. */
  across(i: number, a: number, b: number): number {
    for (const j of this.of[a]) if (j !== i && this.of[b].has(j)) { const f = this.faces[j]!, k = f.indexOf(b); if (f[(k + 1) % f.length] === a) return j }
    return -1
  }
  /** Lo mal hecho que está un cuadro: ángulos lejos de 90°, y mucho si se pliega. */
  bad(q: readonly number[]): number {
    const { P, N } = this
    let s = 0
    for (let k = 0; k < q.length; k++) {
      const a = q[(k + q.length - 1) % q.length] * 3, b = q[k] * 3, c = q[(k + 1) % q.length] * 3, ux = P[a] - P[b], uy = P[a + 1] - P[b + 1], uz = P[a + 2] - P[b + 2], vx = P[c] - P[b], vy = P[c + 1] - P[b + 1], vz = P[c + 2] - P[b + 2]
      const l = Math.hypot(ux, uy, uz) * Math.hypot(vx, vy, vz)
      if (!(l > 0)) return 100
      const turn = ((vy * uz - vz * uy) * N[b] + (vz * ux - vx * uz) * N[b + 1] + (vx * uy - vy * ux) * N[b + 2]) / l, off = Math.atan2(turn, (ux * vx + uy * vy + uz * vz) / l) - Math.PI / 2
      s += off * off + (turn < 0.05 ? 6 : 0)
    }
    return s
  }
  /** Lo que mide el contorno de dos caras juntas, sin las aristas que comparten; null si se tocan en más de un sitio. */
  private joined(i: number, j: number): number[] | null {
    const f = this.faces[i]!, g = this.faces[j]!, k = f.findIndex((a, q) => { const b = f[(q + 1) % f.length], r = g.indexOf(b); return r >= 0 && g[(r + 1) % g.length] === a })
    if (k < 0) return null
    const a = f[k], b = f[(k + 1) % f.length], loop: number[] = []
    for (let q = 1; q < f.length; q++) loop.push(f[(k + q) % f.length])
    // De b a a por f; ahora de a a b por g
    for (let q = g.indexOf(a); g[q] !== b; q = (q + 1) % g.length) loop.push(g[q])
    void b
    return new Set(loop).size === loop.length ? loop : null
  }

  /** Empareja las caras de lados impares. Devuelve cuántas han quedado. */
  pair(): number {
    const odd = new Set<number>()
    this.faces.forEach((f, i) => f && f.length % 2 && odd.add(i))
    for (let reach = 2; odd.size && reach <= 64; reach *= 2) for (const i of [...odd]) {
      if (!odd.has(i)) continue
      const way = this.route(i, odd, reach)
      if (way && this.walk(way)) { odd.delete(i); odd.delete(way[way.length - 1]) }
      // Al andar se rehacen caras: las impares de ahora
      odd.clear()
      this.faces.forEach((f, q) => f && f.length % 2 && odd.add(q))
      void i
    }
    // Las de seis o más lados que hayan quedado
    this.faces.forEach((f, i) => { if (f && f.length > 5) { const cut = this.split(f); if (cut) { this.put(i, cut[0]); for (const q of cut.slice(1)) this.add(q) } } })
    return odd.size
  }
  /** De una cara impar a la más cercana, sin cruzar cantos. */
  private route(from: number, goals: Set<number>, reach: number): number[] | null {
    const before = new Map<number, number>([[from, -1]])
    let edge = [from]
    for (let far = 0; far < reach && edge.length; far++) {
      const next: number[] = []
      for (const i of edge) {
        const f = this.faces[i]!
        for (let k = 0; k < f.length; k++) {
          const a = f[k], b = f[(k + 1) % f.length]
          if (this.rules.wall(a, b)) continue
          const j = this.across(i, a, b)
          if (j < 0 || before.has(j)) continue
          before.set(j, i)
          if (goals.has(j)) { const way = [j]; for (let q = i; q >= 0; q = before.get(q)!) way.push(q); return way.reverse() }
          next.push(j)
        }
      }
      edge = next
    }
    return null
  }
  /** Corre la primera cara del camino hasta la última. */
  private walk(way: number[]): boolean {
    let at = way[0]
    for (let s = 1; s < way.length; s++) {
      const j = way[s], loop = this.joined(at, j)
      if (!loop) return false
      if (s === way.length - 1) {
        const cut = loop.length === 4 ? [loop] : this.split(loop)
        if (!cut || cut.some((q) => q.length !== 4)) return false
        this.drop(at)
        this.put(j, cut[0])
        for (const q of cut.slice(1)) this.add(q)
        return true
      }
      // Un cuadro se queda aquí y lo que sobra, impar, tiene que tocar a la siguiente
      const then = this.faces[way[s + 1]]!, sides = new Set(then.map((b, q) => `${then[(q + 1) % then.length]},${b}`))
      let best: { quad: number[]; rest: number[] } | null = null, low = Infinity
      for (let k = 0; k < loop.length; k++) {
        const quad = [0, 1, 2, 3].map((q) => loop[(k + q) % loop.length]), rest = loop.filter((v) => v !== quad[1] && v !== quad[2])
        if (rest.length < 3 || !rest.some((a, q) => sides.has(`${a},${rest[(q + 1) % rest.length]}`))) continue
        if (this.of[quad[0]].size && this.linked(quad[0], quad[3], [at, j])) continue
        const cost = this.bad(quad) + 0.7 * this.bad(rest)
        if (cost < low) (low = cost), (best = { quad, rest })
      }
      if (!best) return false
      this.put(at, best.quad)
      this.put(j, best.rest)
      at = j
    }
    return false
  }
  /** ¿Hay ya una arista entre estos dos, sin contar esas caras? Otra igual sería una cara doble. */
  private linked(a: number, b: number, but: number[]): boolean {
    for (const i of this.of[a]) if (!but.includes(i)) { const f = this.faces[i]!, k = f.indexOf(a); if (f[(k + 1) % f.length] === b || f[(k + f.length - 1) % f.length] === b) return true }
    return false
  }
  /** Parte un contorno de lados pares en cuadros, por donde queden mejor. */
  private split(loop: number[]): number[][] | null {
    if (loop.length === 4) return [loop]
    if (loop.length < 4 || loop.length > 12) return null
    let best: number[][] | null = null, low = Infinity
    for (let k = 0; k < loop.length; k++) {
      const quad = [0, 1, 2, 3].map((q) => loop[(k + q) % loop.length]), rest = loop.filter((v) => v !== quad[1] && v !== quad[2])
      if (this.linked(quad[0], quad[3], [])) continue
      const more = rest.length === 4 ? [rest] : rest.length === 3 || rest.length === 5 ? [rest] : loop.length > 8 ? this.split(rest) : this.split(rest)
      if (!more) continue
      const cost = this.bad(quad) + more.reduce((s, q) => s + this.bad(q), 0)
      if (cost < low) (low = cost), (best = [quad, ...more])
    }
    return best
  }

  /** ¿Está en un borde? */
  private rim(v: number): boolean {
    for (const i of this.of[v]) { const f = this.faces[i]!, k = f.indexOf(v), n = f.length; if (this.across(i, v, f[(k + 1) % n]) < 0 || this.across(i, f[(k + n - 1) % n], v) < 0) return true }
    return false
  }
  /** Vértices que solo separan dos caras: las dos son una. */
  private doublets(): number {
    let gone = 0
    for (let v = 0; v < this.of.length; v++) {
      if (this.of[v].size !== 2 || this.rules.fixed(v) || this.rim(v)) continue
      const [i, j] = [...this.of[v]], f = this.faces[i]!, g = this.faces[j]!
      if (f.length !== 4 || g.length !== 4) continue
      const a = f[(f.indexOf(v) + 2) % 4], b = g[(g.indexOf(v) + 2) % 4], k = f.indexOf(v), l = f[(k + 3) % 4], r = f[(k + 1) % 4]
      if (a === b) continue
      this.drop(j)
      this.put(i, [r, a, l, b])
      gone++
    }
    return gone
  }
  /** Cuántas aristas debería tener y no tiene: cuatro, o tres en un borde. */
  private want(v: number): number {
    return this.of[v].size - (this.rim(v) ? 2 : 4)
  }
  /** Los vértices unidos a uno por una arista. */
  private round(v: number): Set<number> {
    const out = new Set<number>()
    for (const i of this.of[v]) { const f = this.faces[i]!, k = f.indexOf(v), n = f.length; out.add(f[(k + 1) % n]); out.add(f[(k + n - 1) % n]) }
    return out
  }
  /** Cierra un cuadro juntando dos esquinas opuestas, donde así desaparecen nudos: a esas les faltaban aristas y a las otras dos les sobraban. */
  private close(): number {
    let gone = 0
    for (let i = 0; i < this.faces.length; i++) {
      const f = this.faces[i]
      if (!f || f.length !== 4) continue
      for (const s of [0, 1]) {
        const a = f[s], b = f[s + 1], c = f[s + 2], d = f[(s + 3) % 4]
        if ([a, c].some((v) => this.rules.fixed(v) || this.rim(v)) || this.rim(b) || this.rim(d)) continue
        const [wa, wb, wc, wd] = [a, b, c, d].map((v) => this.want(v))
        if (wa * wa + wb * wb + wc * wc + wd * wd <= (wa + wc + 2) ** 2 + (wb - 1) ** 2 + (wd - 1) ** 2 || wb < 0 || wd < 0) continue
        const A = this.round(a), shared = [...this.round(c)].filter((v) => A.has(v))
        if (shared.length !== 2) continue
        for (let k = 0; k < 3; k++) { this.P[a * 3 + k] = (this.P[a * 3 + k] + this.P[c * 3 + k]) / 2; this.N[a * 3 + k] = (this.N[a * 3 + k] + this.N[c * 3 + k]) / 2 }
        this.drop(i)
        for (const j of [...this.of[c]]) this.put(j, this.faces[j]!.map((v) => (v === c ? a : v)))
        gone++
        break
      }
    }
    return gone
  }
  /** Gira aristas dentro de sus dos caras mientras los vértices queden más parejos. */
  turn(rounds = 10): number {
    let turned = 0
    for (let r = 0; r < rounds; r++) {
      let now = this.doublets() + this.close()
      for (let i = 0; i < this.faces.length; i++) {
        const f = this.faces[i]
        if (!f || f.length !== 4) continue
        for (let k = 0; k < 4; k++) {
          const a = f[k], b = f[(k + 1) % 4]
          if (a > b || this.rules.wall(a, b)) continue
          const j = this.across(i, a, b)
          if (j < 0 || this.faces[j]!.length !== 4) continue
          const loop = this.joined(i, j)
          if (!loop || loop.length !== 6) continue
          // b está en loop[0]; a, enfrente. Las otras dos maneras de partir el hexágono
          const A = loop.indexOf(a), B = loop.indexOf(b)
          if ((A + 3) % 6 !== B) continue
          const was = this.bad(f) + this.bad(this.faces[j]!), da = this.want(a), db = this.want(b)
          let best: [number, number] | null = null, low = 0
          for (const s of [1, 2]) {
            const c = (A + s) % 6, d = (B + s) % 6, vc = loop[c], vd = loop[d], dc = this.want(vc), dd = this.want(vd)
            if (this.linked(vc, vd, [])) continue
            const gain = da * da + db * db + dc * dc + dd * dd - ((da - 1) ** 2 + (db - 1) ** 2 + (dc + 1) ** 2 + (dd + 1) ** 2)
            const q = [0, 1, 2, 3].map((x) => loop[(c + x) % 6]), p = [0, 1, 2, 3].map((x) => loop[(d + x) % 6]), worse = this.bad(q) + this.bad(p) - was
            const score = gain * 0.6 - worse
            if (gain >= 0 && score > low + 0.05) (low = score), (best = [c, d])
          }
          if (!best) continue
          const [c, d] = best
          this.put(i, [0, 1, 2, 3].map((x) => loop[(c + x) % 6]))
          this.put(j, [0, 1, 2, 3].map((x) => loop[(d + x) % 6]))
          now++
          break
        }
      }
      turned += now
      if (!now) break
    }
    return turned
  }
}
