// Las aristas de una malla y las caras que las usan. Se lee como un Map<arista, caras>, en el orden en que van saliendo al recorrer las caras, pero
// guardado en listas de números: una malla de un millón de caras tiene dos millones de aristas, y un Map de verdad con sus listas son 500 MB.

export class EdgeTable implements ReadonlyMap<number, number[]> {
  readonly size: number
  /** La clave de cada arista, en orden de aparición. */
  private readonly key: Float64Array
  /** Sus dos primeras caras (-1: no hay segunda). Las que tienen tres o más llevan la lista entera en `crowd`. */
  private readonly one: Int32Array
  private readonly two: Int32Array
  private readonly crowd = new Map<number, number[]>()
  /** Las aristas de cada vértice (el menor de los dos) van juntas, entre `from[v]` y `from[v + 1]`: su otro vértice y qué arista es (-1, hueco libre). */
  private readonly from: Int32Array
  private readonly to: Int32Array
  private readonly who: Int32Array
  private readonly nv: number

  /** `FO` y `FV` como en PolyMesh; `nv`, cuántos vértices hay. */
  constructor(FO: ArrayLike<number>, FV: ArrayLike<number>, nv: number) {
    const corners = FV.length, nf = FO.length - 1, from = (this.from = new Int32Array(nv + 1))
    for (let f = 0; f < nf; f++) {
      const a = FO[f], b = FO[f + 1]
      for (let k = a, u = FV[b - 1]; k < b; k++) {
        const v = FV[k]
        from[(u < v ? u : v) + 1]++
        u = v
      }
    }
    for (let v = 0; v < nv; v++) from[v + 1] += from[v]
    const to = (this.to = new Int32Array(corners)), who = (this.who = new Int32Array(corners).fill(-1)), key = new Float64Array(corners), one = new Int32Array(corners), two = new Int32Array(corners).fill(-1)
    this.nv = nv
    let n = 0
    for (let f = 0; f < nf; f++) {
      const a = FO[f], b = FO[f + 1]
      for (let k = a; k < b; k++) {
        const p = FV[k], q = FV[k + 1 < b ? k + 1 : a], u = p < q ? p : q, v = p < q ? q : p, start = from[u], end = from[u + 1]
        // En su sitio, el primer hueco desde donde le toca: siempre lo hay, porque cada vértice tiene tantos como lados salen de él
        let s = start + (v % (end - start))
        while (who[s] >= 0 && to[s] !== v) if (++s === end) s = start
        const e = who[s]
        if (e < 0) {
          key[n] = u * nv + v
          one[n] = f
          to[s] = v
          who[s] = n++
        } else if (two[e] < 0) two[e] = f
        else {
          const all = this.crowd.get(e)
          if (all) all.push(f)
          else this.crowd.set(e, [one[e], two[e], f])
        }
      }
    }
    this.size = n
    this.key = key.slice(0, n)
    this.one = one.slice(0, n)
    this.two = two.slice(0, n)
  }

  /** ¿Hay alguna arista con una sola cara? */
  get open(): boolean {
    return this.two.includes(-1)
  }
  /** Cuántas aristas tienen una sola cara, y cuántas más de dos. */
  get tally(): { open: number; crowded: number } {
    let open = 0
    for (let e = 0; e < this.size; e++) if (this.two[e] < 0) open++
    return { open, crowded: this.crowd.size }
  }
  /** Lo que ocupa. */
  get bytes(): number {
    return [this.key, this.one, this.two, this.from, this.to, this.who].reduce((n, l) => n + l.byteLength, 0)
  }

  private find(id: number): number {
    const u = Math.floor(id / this.nv)
    return this.between(u, id - u * this.nv)
  }
  /** Qué número de arista (como en `flat`) une dos vértices, el menor delante, o −1. */
  between(u: number, v: number): number {
    const { from, to, who } = this, start = from[u], end = from[u + 1]
    if (!(end > start)) return -1
    for (let s = start + (v % (end - start)), left = end - start; left > 0 && who[s] >= 0; left--) {
      if (to[s] === v) return who[s]
      if (++s === end) s = start
    }
    return -1
  }
  private faces(e: number): number[] {
    return this.two[e] < 0 ? [this.one[e]] : this.crowd.size && this.crowd.has(e) ? this.crowd.get(e)!.slice() : [this.one[e], this.two[e]]
  }

  /** Todas de golpe, para recorrerlas con números: sus dos vértices (el menor delante), sus dos primeras caras (−1, no hay segunda) y cuántas la usan. */
  flat(): { a: Int32Array; b: Int32Array; one: Int32Array; two: Int32Array; many: Uint8Array } {
    const { size, key, nv, one, two, crowd } = this, a = new Int32Array(size), b = new Int32Array(size), many = new Uint8Array(size)
    for (let e = 0; e < size; e++) {
      a[e] = Math.floor(key[e] / nv)
      b[e] = key[e] - a[e] * nv
      many[e] = two[e] < 0 ? 1 : 2
    }
    for (const [e, faces] of crowd) many[e] = Math.min(255, faces.length)
    return { a, b, one, two, many }
  }

  has(id: number): boolean {
    return this.find(id) >= 0
  }
  get(id: number): number[] | undefined {
    const e = this.find(id)
    return e < 0 ? undefined : this.faces(e)
  }
  forEach(f: (faces: number[], id: number, all: ReadonlyMap<number, number[]>) => void): void {
    for (let e = 0; e < this.size; e++) f(this.faces(e), this.key[e], this)
  }
  keys(): MapIterator<number> {
    return walk(this.size, (e) => this.key[e])
  }
  values(): MapIterator<number[]> {
    return walk(this.size, (e) => this.faces(e))
  }
  entries(): MapIterator<[number, number[]]> {
    return walk(this.size, (e) => [this.key[e], this.faces(e)])
  }
  [Symbol.iterator](): MapIterator<[number, number[]]> {
    return this.entries()
  }
}

/** Recorre una lista de `n` cosas. A mano y no con `function*`, que en estos bucles tarda el doble. */
function walk<T>(n: number, at: (e: number) => T): MapIterator<T> {
  let e = 0
  const it = { next: () => (e < n ? { done: false, value: at(e++) } : { done: true, value: undefined }), [Symbol.iterator]: () => it }
  return it as unknown as MapIterator<T>
}

/** ¿Tiene la malla bordes abiertos? Lo dicen sus caras: las posturas y los gestos de una misma malla contestan igual. */
const openness = new WeakMap<object, boolean>()
export function isOpen({ FO, FV, nv }: { FO: Int32Array; FV: Int32Array; nv: number }): boolean {
  let open = openness.get(FV)
  if (open === undefined) openness.set(FV, (open = new EdgeTable(FO, FV, nv).open))
  return open
}
/** Se queda con lo que ha mirado otro hilo. */
export const adoptOpen = (FV: Int32Array, open: boolean): void => void openness.set(FV, open)
