// Resolver A·x = b muchas veces con la misma A, grande, casi vacía, simétrica y positiva: la de una malla, donde cada vértice solo sabe de sus vecinos.
// Se descompone una vez (Cholesky, A = L·Lᵀ) y cada solución sale de dos pasadas. Lo que cuesta depende del orden: numerando primero las dos mitades de la malla y
// al final la línea que las separa, y cada mitad igual, L se llena muy poco.

/** Una matriz simétrica por filas: las columnas y los valores de la fila `i`, de `at[i]` a `at[i + 1]`. Van las dos mitades y la diagonal. */
export type Rows = { readonly n: number; readonly at: Int32Array; readonly col: Int32Array; readonly val: Float64Array }

/** Junta sumandos sueltos (fila, columna, valor): los que caen en el mismo sitio se suman. */
export function rowsOf(n: number, I: ArrayLike<number>, J: ArrayLike<number>, V: ArrayLike<number>): Rows {
  const many = I.length, count = new Int32Array(n + 1)
  for (let k = 0; k < many; k++) count[I[k] + 1]++
  for (let i = 0; i < n; i++) count[i + 1] += count[i]
  const fill = count.slice(), col = new Int32Array(many), val = new Float64Array(many), seen = new Int32Array(n).fill(-1), at = new Int32Array(n + 1)
  for (let k = 0; k < many; k++) { const o = fill[I[k]]++; col[o] = J[k]; val[o] = V[k] }
  let o = 0
  for (let i = 0; i < n; i++) {
    const from = o
    for (let k = count[i]; k < count[i + 1]; k++) { const j = col[k], s = seen[j]; if (s >= from) val[s] += val[k]; else (seen[j] = o), (col[o] = j), (val[o++] = val[k]) }
    at[i + 1] = o
  }
  return { n, at, col: col.slice(0, o), val: val.slice(0, o) }
}

/** Por debajo de esto no se parte más. */
const LEAF = 48
/** En qué orden conviene numerarlos: las mitades y, detrás, lo que las separa. Se parte por distancias, andando de vecino en vecino desde una punta. */
function dissect({ n, at, col }: Rows): Int32Array {
  const order = new Int32Array(n), whose = new Int32Array(n), far = new Int32Array(n), queue = new Int32Array(n)
  let end = n, next = 0
  /** De vecino en vecino desde `s`, sin salir del grupo `g`: deja en `queue` a los que llega, por orden, y dice cuántos. */
  const walk = (s: number, g: number, mark: number): number => {
    let many = 0
    queue[many++] = s; far[s] = 0; whose[s] = mark
    for (let i = 0; i < many; i++) { const v = queue[i]; for (let k = at[v]; k < at[v + 1]; k++) { const w = col[k]; if (whose[w] === g) (whose[w] = mark), (far[w] = far[v] + 1), (queue[many++] = w) } }
    return many
  }
  const todo: Int32Array[] = [Int32Array.from({ length: n }, (_, i) => i)]
  for (const all of todo) for (const v of all) whose[v] = 0
  while (todo.length) {
    const list = todo.pop()!, g = whose[list[0]]
    if (list.length <= LEAF) { for (const v of list) order[--end] = v; continue }
    // Desde una punta: la más lejana de la más lejana
    let a = ++next, many = walk(list[0], g, a)
    if (many < list.length) {
      // Trozos sueltos: cada uno por su lado
      todo.push(queue.slice(0, many), list.filter((v) => whose[v] === g))
      continue
    }
    for (let k = 0; k < 2; k++) { const b = ++next; many = walk(queue[many - 1], a, b); a = b }
    const deep = far[queue[many - 1]], mid = far[queue[many >> 1]]
    if (deep < 2) { for (const v of list) order[--end] = v; continue }
    const cut = Math.max(1, Math.min(deep - 1, mid))
    let lo = 0
    while (far[queue[lo]] < cut) lo++
    let hi = lo
    while (hi < many && far[queue[hi]] === cut) order[--end] = queue[hi++]
    const left = queue.slice(0, lo), right = queue.slice(hi, many), l = ++next, r = ++next
    for (const v of left) whose[v] = l
    for (const v of right) whose[v] = r
    if (left.length) todo.push(left)
    if (right.length) todo.push(right)
  }
  return order
}

/** Una matriz ya descompuesta. */
export class Solver {
  private n: number
  private order: Int32Array
  private at: Int32Array
  private row: Int32Array
  private val: Float64Array
  private work: Float64Array

  private constructor(n: number, order: Int32Array, at: Int32Array, row: Int32Array, val: Float64Array) {
    this.n = n
    this.order = order
    this.at = at
    this.row = row
    this.val = val
    this.work = new Float64Array(n)
  }
  /** null si no es positiva, o si L se llenaría de más de `most` números. */
  static of(A: Rows, most = 6e7): Solver | null {
    const { n } = A, order = dissect(A), now = new Int32Array(n), up = new Int32Array(n).fill(-1), root = new Int32Array(n).fill(-1), size = new Int32Array(n).fill(1), mark = new Int32Array(n).fill(-1)
    for (let i = 0; i < n; i++) now[order[i]] = i
    // De quién cuelga cada columna, y cuántos números tendrá
    for (let i = 0; i < n; i++) {
      const v = order[i]
      for (let k = A.at[v]; k < A.at[v + 1]; k++) for (let j = now[A.col[k]]; j < i && j !== -1; ) { const next = root[j]; root[j] = i; if (next === -1) up[j] = i; j = next }
    }
    for (let i = 0; i < n; i++) {
      const v = order[i]
      mark[i] = i
      for (let k = A.at[v]; k < A.at[v + 1]; k++) for (let j = now[A.col[k]]; j < i && mark[j] !== i; j = up[j]) (mark[j] = i), size[j]++
    }
    const at = new Int32Array(n + 1)
    let all = 0
    for (let j = 0; j < n; j++) { all += size[j]; if (all > most) return null; at[j + 1] = all }
    const row = new Int32Array(all), val = new Float64Array(all), fill = at.slice(0, n), x = new Float64Array(n), path = new Int32Array(n), heap = new Int32Array(n)
    mark.fill(-1)
    for (let i = 0; i < n; i++) {
      const v = order[i]
      let d = 0, top = n
      mark[i] = i
      for (let k = A.at[v]; k < A.at[v + 1]; k++) {
        let j = now[A.col[k]]
        if (j > i) continue
        if (j === i) { d += A.val[k]; continue }
        x[j] += A.val[k]
        // Las columnas que tocan esta fila, de abajo arriba
        let len = 0
        for (; mark[j] !== i; j = up[j]) (path[len++] = j), (mark[j] = i)
        while (len) heap[--top] = path[--len]
      }
      for (; top < n; top++) {
        const j = heap[top], from = at[j], to = fill[j], l = x[j] / val[from]
        x[j] = 0
        for (let k = from + 1; k < to; k++) x[row[k]] -= val[k] * l
        d -= l * l
        fill[j]++
        row[to] = i
        val[to] = l
      }
      if (!(d > 0) || !Number.isFinite(d)) return null
      row[at[i]] = i
      val[at[i]] = Math.sqrt(d)
      fill[i]++
    }
    return new Solver(n, order, at, row, val)
  }
  /** Resuelve: `b` y `x` llevan los números de `step` en `step` desde `from`. Pueden ser la misma lista. */
  solve(b: ArrayLike<number>, x: Float64Array, from = 0, step = 1): void {
    const { n, order, at, row, val, work } = this
    for (let i = 0; i < n; i++) work[i] = b[from + order[i] * step]
    for (let j = 0; j < n; j++) { const v = (work[j] /= val[at[j]]); if (v !== 0) for (let k = at[j] + 1; k < at[j + 1]; k++) work[row[k]] -= val[k] * v }
    for (let j = n - 1; j >= 0; j--) { let v = work[j]; for (let k = at[j] + 1; k < at[j + 1]; k++) v -= val[k] * work[row[k]]; work[j] = v / val[at[j]] }
    for (let i = 0; i < n; i++) x[from + order[i] * step] = work[i]
  }
  get filled(): number {
    return this.val.length
  }
}
