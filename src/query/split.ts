// Partir unas cajas en un árbol, por superficie: el mismo de render/bvh.ts, nodo a nodo, para lo que choca (telas y caídas), que rehace árboles grandes a
// menudo. Aquí se reparte entre los hilos del corro (side/pool.ts): los primeros cortes los hace quien lo pide, y cada trozo que queda es un árbol por su cuenta.

import type { Tree } from "../render/bvh.ts"
import { own, room, scratch, share } from "../side/pool.ts"

const BINS = 16, LEAF = 4
/** Con menos cajas no compensa repartir; y en cuántos trozos se queda más o menos lo que se reparte. */
const MANY = 24_000, PARTS = 48

const binCount = new Uint32Array(BINS * 3), binBox = new Float32Array(BINS * 18), right = new Float32Array(BINS)
/** Cuánto cuesta (superficie · elementos) partir por cada cubeta de un eje. Deja en `cut` la mejor. */
const cut = { cost: Infinity, axis: -1, bin: 0 }
function sweep(axis: number, bins: number, count: number): void {
  let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity, n = 0
  // De derecha a izquierda se apunta el coste del lado derecho; al volver, se suma el izquierdo
  for (let b = bins - 1; b > 0; b--) {
    const c = binCount[axis * BINS + b]
    if (c) {
      const o = (axis * BINS + b) * 6
      if (binBox[o] < x0) x0 = binBox[o]
      if (binBox[o + 1] < y0) y0 = binBox[o + 1]
      if (binBox[o + 2] < z0) z0 = binBox[o + 2]
      if (binBox[o + 3] > x1) x1 = binBox[o + 3]
      if (binBox[o + 4] > y1) y1 = binBox[o + 4]
      if (binBox[o + 5] > z1) z1 = binBox[o + 5]
      n += c
    }
    const x = x1 - x0, y = y1 - y0, z = z1 - z0
    right[b] = n ? n * (x * y + y * z + z * x) : 0
  }
  x0 = y0 = z0 = Infinity
  x1 = y1 = z1 = -Infinity
  n = 0
  for (let b = 0; b < bins - 1; b++) {
    const c = binCount[axis * BINS + b]
    if (!c) continue
    const o = (axis * BINS + b) * 6
    if (binBox[o] < x0) x0 = binBox[o]
    if (binBox[o + 1] < y0) y0 = binBox[o + 1]
    if (binBox[o + 2] < z0) z0 = binBox[o + 2]
    if (binBox[o + 3] > x1) x1 = binBox[o + 3]
    if (binBox[o + 4] > y1) y1 = binBox[o + 4]
    if (binBox[o + 5] > z1) z1 = binBox[o + 5]
    n += c
    if (n === count) break
    const x = x1 - x0, y = y1 - y0, z = z1 - z0
    const cost = n * (x * y + y * z + z * x) + right[b + 1]
    if (cost < cut.cost) {
      cut.cost = cost
      cut.axis = axis
      cut.bin = b
    }
  }
}

/**
 * Lo que se parte. `W`: nueve números por caja (mínimo, máximo y centro), que se mueven con su número `idx`: los que van juntos quedan seguidos en la memoria,
 * y en un árbol grande eso es la mitad del tiempo. `nf`/`ni`: los nodos, la misma memoria como BVH. De los trozos, `spans` dice de qué caja a qué caja: el
 * suyo empieza en el nodo dos veces su primera caja, que nunca necesita más.
 */
export type SplitTask = { W: Float32Array; idx: Uint32Array; nf: Float32Array; ni: Int32Array; leaf: number; spans: Int32Array }
const STACK = new Int32Array(4096)
/** Parte las cajas de `from` a `to` en nodos a partir de `base`, y devuelve el siguiente libre. Con `parts`, los trozos de menos de `small` cajas se apuntan ahí y no se parten. */
function split({ W, idx, nf, ni, leaf }: SplitTask, from: number, to: number, base: number, small = 0, parts?: number[]): number {
  let nodes = base + 1, sp = 3
  STACK[0] = base
  STACK[1] = from
  STACK[2] = to
  while (sp) {
    const end = STACK[--sp], start = STACK[--sp], node = STACK[--sp], count = end - start, o = node * 8
    if (parts && count < small && count > leaf) {
      ni[o + 7] = -1 - parts.length / 2
      parts.push(start, end)
      continue
    }
    let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity
    let cx0 = Infinity, cy0 = Infinity, cz0 = Infinity, cx1 = -Infinity, cy1 = -Infinity, cz1 = -Infinity
    for (let t = start * 9, e = end * 9; t < e; t += 9) {
      if (W[t] < x0) x0 = W[t]
      if (W[t + 1] < y0) y0 = W[t + 1]
      if (W[t + 2] < z0) z0 = W[t + 2]
      if (W[t + 3] > x1) x1 = W[t + 3]
      if (W[t + 4] > y1) y1 = W[t + 4]
      if (W[t + 5] > z1) z1 = W[t + 5]
      const x = W[t + 6], y = W[t + 7], z = W[t + 8]
      if (x < cx0) cx0 = x
      if (x > cx1) cx1 = x
      if (y < cy0) cy0 = y
      if (y > cy1) cy1 = y
      if (z < cz0) cz0 = z
      if (z > cz1) cz1 = z
    }
    nf[o] = x0
    nf[o + 1] = y0
    nf[o + 2] = z0
    nf[o + 3] = x1
    nf[o + 4] = y1
    nf[o + 5] = z1
    if (count <= leaf) {
      ni[o + 6] = start
      ni[o + 7] = count
      continue
    }
    // Mejor corte entre los tres ejes, con las cubetas de los tres llenas en una sola pasada
    const bins = count > 96 ? BINS : 8
    const sx = cx1 - cx0 > 1e-12 ? bins / (cx1 - cx0) : 0, sy = cy1 - cy0 > 1e-12 ? bins / (cy1 - cy0) : 0, sz = cz1 - cz0 > 1e-12 ? bins / (cz1 - cz0) : 0
    binCount.fill(0)
    for (let b = 0; b < BINS * 18; b += 6) {
      binBox[b] = binBox[b + 1] = binBox[b + 2] = Infinity
      binBox[b + 3] = binBox[b + 4] = binBox[b + 5] = -Infinity
    }
    for (let t = start * 9, e = end * 9; t < e; t += 9) {
      const a0 = W[t], a1 = W[t + 1], a2 = W[t + 2], b0 = W[t + 3], b1 = W[t + 4], b2 = W[t + 5]
      for (let axis = 0; axis < 3; axis++) {
        const s = axis === 0 ? sx : axis === 1 ? sy : sz
        if (s === 0) continue
        let b = ((W[t + 6 + axis] - (axis === 0 ? cx0 : axis === 1 ? cy0 : cz0)) * s) | 0
        if (b >= bins) b = bins - 1
        b += axis * BINS
        binCount[b]++
        b *= 6
        if (a0 < binBox[b]) binBox[b] = a0
        if (a1 < binBox[b + 1]) binBox[b + 1] = a1
        if (a2 < binBox[b + 2]) binBox[b + 2] = a2
        if (b0 > binBox[b + 3]) binBox[b + 3] = b0
        if (b1 > binBox[b + 4]) binBox[b + 4] = b1
        if (b2 > binBox[b + 5]) binBox[b + 5] = b2
      }
    }
    cut.cost = Infinity
    cut.axis = -1
    if (sx) sweep(0, bins, count)
    if (sy) sweep(1, bins, count)
    if (sz) sweep(2, bins, count)
    let mid = (start + end) >> 1 // si todos los centros coinciden, se parte por la mitad
    if (cut.axis >= 0) {
      const axis = cut.axis, bin = cut.bin, s = axis === 0 ? sx : axis === 1 ? sy : sz, c0 = axis === 0 ? cx0 : axis === 1 ? cy0 : cz0
      let i = start, j = end - 1
      while (i <= j) {
        let b = ((W[i * 9 + 6 + axis] - c0) * s) | 0
        if (b >= bins) b = bins - 1
        if (b <= bin) i++
        else {
          const t = idx[i]
          idx[i] = idx[j]
          idx[j] = t
          for (let p = i * 9, q = j * 9, e = p + 9; p < e; p++, q++) {
            const w = W[p]
            W[p] = W[q]
            W[q] = w
          }
          j--
        }
      }
      if (i !== start && i !== end) mid = i
    }
    const left = nodes
    nodes += 2
    ni[o + 6] = left
    ni[o + 7] = 0
    STACK[sp++] = left
    STACK[sp++] = start
    STACK[sp++] = mid
    STACK[sp++] = left + 1
    STACK[sp++] = mid
    STACK[sp++] = end
  }
  return nodes
}
/** Los trozos de `from` a `to`, cada uno en sus nodos. */
export function splitParts(task: SplitTask, from: number, to: number): void {
  for (let p = from; p < to; p++) split(task, task.spans[p * 2], task.spans[p * 2 + 1], task.spans[p * 2] * 2)
}

/** Reparte `n` cajas (mínimo y máximo, 6 números cada una) en un árbol. */
export function boxTree(boxes: Float32Array, n: number, leaf = LEAF): Tree {
  // Vacío: una hoja sin nada y con caja imposible
  if (!n) { const nf = Float32Array.of(1, 1, 1, -1, -1, -1, 0, 0); return { nodesF: nf, nodesI: new Int32Array(nf.buffer), order: new Uint32Array(0) } }
  return scratch(() => {
    const wide = n > MANY, W = wide ? room(Float32Array, n * 9) : new Float32Array(n * 9), idx = wide ? room(Uint32Array, n) : new Uint32Array(n)
    for (let i = 0; i < n; i++) {
      const o = i * 9, b = i * 6
      idx[i] = i
      for (let k = 0; k < 6; k++) W[o + k] = boxes[b + k]
      for (let k = 0; k < 3; k++) W[o + 6 + k] = (boxes[b + k] + boxes[b + 3 + k]) * 0.5
    }
    // Los nodos de los trozos, cada uno en su sitio, y detrás los de los primeros cortes
    const nf = wide ? room(Float32Array, (2 * n + 4 * PARTS + 64 * 64) * 8) : new Float32Array(Math.max(1, 2 * n) * 8), ni = new Int32Array(nf.buffer, 0, nf.length), task: SplitTask = { W, idx, nf, ni, leaf, spans: new Int32Array(0) }
    if (!wide) {
      const F = nf.slice(0, split(task, 0, n, 0) * 8)
      return { nodesF: F, nodesI: new Int32Array(F.buffer), order: idx }
    }
    const spans: number[] = [], top = 2 * n
    split(task, 0, n, top, Math.ceil(n / PARTS), spans)
    task.spans = Int32Array.from(spans)
    share("splitParts", splitParts, task, spans.length / 2, 1)
    // A la lista de siempre: los nodos se numeran según se habrían ido partiendo
    const F = new Float32Array(2 * n * 8), I = new Int32Array(F.buffer), from: number[] = [top], to: number[] = [0]
    let nodes = 1
    while (from.length) {
      let s = from.pop()!
      const d = to.pop()! * 8
      if (ni[s * 8 + 7] < 0) s = spans[(-1 - ni[s * 8 + 7]) * 2] * 2
      for (let k = 0; k < 8; k++) I[d + k] = ni[s * 8 + k]
      if (I[d + 7]) continue
      const left = I[d + 6]
      I[d + 6] = nodes
      from.push(left, left + 1)
      to.push(nodes, nodes + 1)
      nodes += 2
    }
    const tight = F.slice(0, nodes * 8)
    return { nodesF: tight, nodesI: new Int32Array(tight.buffer), order: own(idx) }
  })
}

/** El árbol de una sopa de triángulos (9 números por triángulo). */
export function soupTree(positions: Float32Array): Tree {
  const n = Math.floor(positions.length / 9), boxes = new Float32Array(n * 6)
  for (let t = 0; t < n; t++) {
    const o = t * 9, d = t * 6
    for (let k = 0; k < 3; k++) {
      const a = positions[o + k], b = positions[o + 3 + k], c = positions[o + 6 + k]
      boxes[d + k] = a < b ? (a < c ? a : c) : b < c ? b : c
      boxes[d + 3 + k] = a > b ? (a > c ? a : c) : b > c ? b : c
    }
  }
  return boxTree(boxes, n)
}
