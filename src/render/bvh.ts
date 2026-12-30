// BVH del trazador: una jerarquía de cajas sobre los triángulos de la escena para encontrar rápido qué toca un
// rayo. Todo en arrays planos que pueden vivir en un SharedArrayBuffer para que los hilos los compartan sin copiar.
// Formato: ver BVH en types.ts.
//
// Repartir los triángulos (buildTree) es lo caro y solo depende de la malla: se hace una vez y sirve para todas sus
// copias, colocaciones y poses. joinTrees ajusta las cajas a cada colocación y junta las piezas en un solo árbol.
//
// DOS PISOS. Lo que se usa una vez va colocado en el mundo y su árbol cuelga directamente del de la escena. Una forma
// que se repite mucho se guarda una sola vez, sin colocar, y de la escena cuelgan sus COPIAS: una matriz cada una. El
// rayo que entra en la caja de una copia pasa al espacio de la forma y sigue por su árbol.

import { type Mat4, m4 } from "../math/vec.ts"
import { refit } from "./refit.ts"
import { crossMoving, sieve } from "./motion.ts"
import { type BVH, type Copies, COPY_STRIDE, HIT, HIT_SIZE } from "./types.ts"

const BINS = 16
const LEAF = 4

function alloc<T extends Float32Array | Float64Array | Int32Array | Uint32Array>(Type: { new (b: ArrayBufferLike): T; BYTES_PER_ELEMENT: number }, n: number, shared: boolean): T {
  const bytes = Math.max(1, n) * Type.BYTES_PER_ELEMENT
  return new Type(shared ? new SharedArrayBuffer(bytes) : new ArrayBuffer(bytes)).subarray(0, n) as T
}

/** El árbol sin las cajas: qué cuelga de qué y en qué orden quedan los triángulos. Sirve para cualquier colocación. */
export type Tree = {
  /** Nodos con el formato de BVH (un float32 y un int32 sobre el mismo búfer). Los hijos van siempre detrás del padre. */
  nodesF: Float32Array
  nodesI: Int32Array
  /** order[i] = triángulo original que ocupa el puesto i. */
  order: Uint32Array
}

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

/** Reparte `n` cajas (mínimo y máximo, 6 números cada una) en un árbol, por superficie (SAH con cubetas). */
export function buildTree(boxes: Float32Array, n: number, leaf = LEAF): Tree {
  const tc = new Float32Array(n * 3), idx = new Uint32Array(n)
  for (let i = 0; i < n; i++) {
    idx[i] = i
    for (let k = 0; k < 3; k++) tc[i * 3 + k] = (boxes[i * 6 + k] + boxes[i * 6 + 3 + k]) * 0.5
  }
  const cap = Math.max(1, 2 * n), nf = new Float32Array(cap * 8), ni = new Int32Array(nf.buffer)
  if (!n) {
    // Vacío: una hoja sin nada y con caja imposible
    nf.fill(1, 0, 3)
    nf.fill(-1, 3, 6)
    return { nodesF: nf, nodesI: ni, order: idx }
  }
  let nodes = 1
  const stack: number[] = [0, 0, n]
  while (stack.length) {
    const end = stack.pop()!, start = stack.pop()!, node = stack.pop()!, count = end - start
    let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity
    let cx0 = Infinity, cy0 = Infinity, cz0 = Infinity, cx1 = -Infinity, cy1 = -Infinity, cz1 = -Infinity
    for (let i = start; i < end; i++) {
      const t = idx[i] * 6, c = idx[i] * 3
      if (boxes[t] < x0) x0 = boxes[t]
      if (boxes[t + 1] < y0) y0 = boxes[t + 1]
      if (boxes[t + 2] < z0) z0 = boxes[t + 2]
      if (boxes[t + 3] > x1) x1 = boxes[t + 3]
      if (boxes[t + 4] > y1) y1 = boxes[t + 4]
      if (boxes[t + 5] > z1) z1 = boxes[t + 5]
      const x = tc[c], y = tc[c + 1], z = tc[c + 2]
      if (x < cx0) cx0 = x
      if (x > cx1) cx1 = x
      if (y < cy0) cy0 = y
      if (y > cy1) cy1 = y
      if (z < cz0) cz0 = z
      if (z > cz1) cz1 = z
    }
    const o = node * 8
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
    for (let i = start; i < end; i++) {
      const p = idx[i], t = p * 6, c = p * 3
      const a0 = boxes[t], a1 = boxes[t + 1], a2 = boxes[t + 2], b0 = boxes[t + 3], b1 = boxes[t + 4], b2 = boxes[t + 5]
      for (let axis = 0; axis < 3; axis++) {
        const s = axis === 0 ? sx : axis === 1 ? sy : sz
        if (s === 0) continue
        let b = ((tc[c + axis] - (axis === 0 ? cx0 : axis === 1 ? cy0 : cz0)) * s) | 0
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
        const t = idx[i]
        let b = ((tc[t * 3 + axis] - c0) * s) | 0
        if (b >= bins) b = bins - 1
        if (b <= bin) i++
        else {
          idx[i] = idx[j]
          idx[j] = t
          j--
        }
      }
      if (i !== start && i !== end) mid = i
    }
    const left = nodes
    nodes += 2
    ni[o + 6] = left
    ni[o + 7] = 0
    stack.push(left, start, mid, left + 1, mid, end)
  }
  // Se reservó para el peor caso, y suele ocupar la tercera parte
  const tight = nf.slice(0, nodes * 8)
  return { nodesF: tight, nodesI: new Int32Array(tight.buffer), order: idx }
}
/** Lo justo para guardar un árbol: por nodo, sus dos números enteros. */
export function topology({ nodesI }: Tree): Int32Array {
  const out = new Int32Array(nodesI.length / 4)
  for (let i = 0, j = 6; i < out.length; i += 2, j += 8) (out[i] = nodesI[j]), (out[i + 1] = nodesI[j + 1])
  return out
}
/** Un árbol ya repartido, con las cajas de sus triángulos: sale igual que recién hecho. */
export function regrown(positions: Float32Array, topo: Int32Array, order: Uint32Array): Tree {
  const m = topo.length / 2, nf = new Float32Array(m * 8), ni = new Int32Array(nf.buffer)
  // De las hojas a la raíz: los hijos van siempre detrás del padre
  for (let j = m - 1; j >= 0; j--) {
    const a = topo[j * 2], c = topo[j * 2 + 1], o = j * 8
    let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity
    if (c > 0) for (let i = a; i < a + c; i++) for (let k = order[i] * 9, e = k + 9; k < e; k += 3) {
      const x = positions[k], y = positions[k + 1], z = positions[k + 2]
      if (x < x0) x0 = x
      if (x > x1) x1 = x
      if (y < y0) y0 = y
      if (y > y1) y1 = y
      if (z < z0) z0 = z
      if (z > z1) z1 = z
    } else for (let e = a * 8, w = 0; w < 2; w++, e += 8) {
      if (nf[e] < x0) x0 = nf[e]
      if (nf[e + 1] < y0) y0 = nf[e + 1]
      if (nf[e + 2] < z0) z0 = nf[e + 2]
      if (nf[e + 3] > x1) x1 = nf[e + 3]
      if (nf[e + 4] > y1) y1 = nf[e + 4]
      if (nf[e + 5] > z1) z1 = nf[e + 5]
    }
    nf[o] = x0
    nf[o + 1] = y0
    nf[o + 2] = z0
    nf[o + 3] = x1
    nf[o + 4] = y1
    nf[o + 5] = z1
    ni[o + 6] = a
    ni[o + 7] = c
  }
  return { nodesF: nf, nodesI: ni, order }
}

/** El árbol de una sopa de triángulos (9 números por triángulo). */
export function triangleTree(positions: Float32Array): Tree {
  const n = Math.floor(positions.length / 9), boxes = new Float32Array(n * 6)
  for (let t = 0; t < n; t++) {
    const o = t * 9, d = t * 6
    for (let k = 0; k < 3; k++) {
      const a = positions[o + k], b = positions[o + 3 + k], c = positions[o + 6 + k]
      boxes[d + k] = a < b ? (a < c ? a : c) : b < c ? b : c
      boxes[d + 3 + k] = a > b ? (a > c ? a : c) : b > c ? b : c
    }
  }
  return buildTree(boxes, n)
}

const trees = new WeakMap<object, Tree>()
/** El reparto en árbol de unos triángulos. Se guarda con ellos y se tira con ellos. */
export function treeOf(tri: { positions: Float32Array }): Tree {
  let t = trees.get(tri)
  if (!t) trees.set(tri, (t = triangleTree(tri.positions)))
  return t
}
/** ¿Está ya hecho? */
export const hasTree = (tri: object): boolean => trees.has(tri)
/** El de estos triángulos, hecho en otro sitio. */
export const adoptTree = (tri: object, tree: Tree): void => void trees.set(tri, tree)

/**
 * Una pieza de la escena: el árbol de su malla y sus triángulos, a partir de `start`: ya en el mundo o, si es una forma repetida, sin
 * colocar. `nodes`: los nodos que ocupa en el árbol de la escena (lo apunta Forest). `reach`: hasta dónde llega, si se deforma con el
 * obturador abierto.
 */
export type Placed = { tree: Tree; start: number; count: number; nodes?: readonly [from: number, to: number]; reach?: { min: readonly number[]; max: readonly number[] } | undefined; away?: boolean; /** Se deforma en un vídeo: sus triángulos van aparte (Motion.card) y sus cajas las pone `flesh`. */ soft?: boolean; /** En este fotograma ha cambiado de ranuras o de transparencia. */ signed?: boolean; /** Se deforma: su caja al abrir y al cerrar. */ ends?: Float64Array | undefined }
/** Una copia de una forma repetida (`form`, índice en la lista): dónde está, la caja que ocupa en el mundo y su objeto. */
export type Copy = { form: number; world: Mat4; box: { min: readonly number[]; max: readonly number[] }; object: number; away?: boolean }

/** Las matrices de las copias, listas para el recorrido. `roots`: dónde empieza el árbol de cada forma. */
function packCopies(copies: readonly Copy[], roots: readonly number[], shared: boolean): Copies {
  const m = alloc(Float64Array, copies.length * COPY_STRIDE, shared), at = alloc(Int32Array, copies.length * 3, shared)
  copies.forEach((c, i) => {
    [m4.invert(c.world), c.world].forEach((w, k) => {
      for (let r = 0; r < 3; r++) for (let q = 0; q < 4; q++) m[i * COPY_STRIDE + k * 12 + r * 4 + q] = w[q * 4 + r]
    })
    at.set([roots[c.form], c.object, m4.det3(c.world) < 0 ? 1 : 0], i * 3)
  })
  return { m, at }
}

/**
 * Los árboles de todas las piezas juntos en uno. `positions`: los triángulos de la escena (9 números). El reparto dentro de
 * cada malla ya está hecho (y guardado): aquí solo se ajustan las cajas a donde ha quedado cada triángulo y se levanta un
 * árbol pequeño por encima, la copa, con una pieza o una copia por hoja.
 *
 * De un fotograma de un vídeo al siguiente casi todo sigue donde estaba: se ajustan (`settle`) solo las piezas que se han
 * movido, en su sitio, y se rehace la copa (`crown`). Las listas son las mismas: lo que se sacó antes de aquí también cambia.
 */
export class Forest {
  private readonly positions: Float32Array
  private readonly shared: boolean
  private readonly live: Placed[]
  private readonly forms: Placed[]
  /** Primer nodo de cada pieza, sin su raíz, que ocupa una hoja de la copa; de cada forma, con ella: a ella llegan sus copias. */
  private readonly at: number[]
  private readonly formAt: number[]
  /** La caja de cada pieza y, detrás, la de cada copia. */
  private readonly roots: Float32Array
  private readonly copies: number
  private readonly tri: Float32Array
  private readonly triSrc: Uint32Array
  private readonly nf: Float32Array
  private readonly ni: Int32Array

  /** `n`: cuántos triángulos hay. Los de las piezas que se deforman van al final y no están en `positions`. */
  constructor(positions: Float32Array, n: number, parts: readonly Placed[], shared: boolean, forms: readonly Placed[], copies: number) {
    this.positions = positions
    this.shared = shared
    this.tri = alloc(Float32Array, positions.length, shared)
    this.triSrc = alloc(Uint32Array, n, shared)
    this.live = parts.filter((p) => p.count > 0)
    this.forms = [...forms]
    this.copies = copies
    const nTop = this.live.length + copies
    this.roots = new Float32Array(nTop * 6)
    let total = Math.max(1, 2 * nTop - 1)
    const room = (p: Placed, own: number): number => {
      const from = total
      total += p.tree.nodesI.length / 8 - own
      p.nodes = [from, total]
      return from
    }
    this.at = this.live.map((p) => room(p, 1))
    this.formAt = this.forms.map((p) => room(p, 0))
    const buf = shared ? new SharedArrayBuffer(total * 32) : new ArrayBuffer(total * 32)
    this.nf = new Float32Array(buf)
    this.ni = new Int32Array(buf)
    this.settle([...this.live.filter((p) => !p.soft), ...this.forms])
    this.live.forEach((p, q) => p.soft && this.seat(p, this.at[q] - 1))
  }
  /** El sitio de una pieza cuyas cajas pondrá otro: qué cuelga de qué y en qué orden van sus triángulos. */
  private seat(p: Placed, base: number): void {
    const { triSrc, ni } = this, { nodesI: ti, order } = p.tree, { start } = p
    for (let i = 0; i < p.count; i++) triSrc[start + i] = start + order[i]
    for (let j = 1, m = ti.length / 8; j < m; j++) {
      const a = ti[j * 8 + 6], c = ti[j * 8 + 7], o = (base + j) * 8
      ni[o + 6] = c > 0 ? start + a : base + a
      ni[o + 7] = c
    }
  }

  /** Ajusta unas piezas a donde están ahora sus triángulos. */
  settle(moved: Iterable<Placed>): void {
    for (const p of moved) {
      const q = this.live.indexOf(p)
      if (q >= 0) this.fit(p, q, this.at[q] - 1, false)
      else if (p.count > 0) this.fit(p, q, this.formAt[this.forms.indexOf(p)], true)
    }
  }

  private fit(p: Placed, q: number, base: number, form: boolean): void {
    const { positions, tri, triSrc, nf, ni, roots } = this, { nodesI: ti, order } = p.tree, start = p.start, m = ti.length / 8
    for (let i = 0; i < p.count; i++) {
      const s = (start + order[i]) * 9, d = (start + i) * 9
      triSrc[start + i] = start + order[i]
      const x = positions[s], y = positions[s + 1], z = positions[s + 2]
      tri[d] = x
      tri[d + 1] = y
      tri[d + 2] = z
      tri[d + 3] = positions[s + 3] - x
      tri[d + 4] = positions[s + 4] - y
      tri[d + 5] = positions[s + 5] - z
      tri[d + 6] = positions[s + 6] - x
      tri[d + 7] = positions[s + 7] - y
      tri[d + 8] = positions[s + 8] - z
    }
    // De las hojas a la raíz (los hijos van siempre detrás del padre)
    for (let j = m - 1; j >= 0; j--) {
      const a = ti[j * 8 + 6], c = ti[j * 8 + 7]
      let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity
      if (c > 0) {
        for (let i = a; i < a + c; i++) {
          const s = (start + order[i]) * 9
          for (let k = s; k < s + 9; k += 3) {
            const x = positions[k], y = positions[k + 1], z = positions[k + 2]
            if (x < x0) x0 = x
            if (x > x1) x1 = x
            if (y < y0) y0 = y
            if (y > y1) y1 = y
            if (z < z0) z0 = z
            if (z > z1) z1 = z
          }
        }
      } else
        for (let e = (base + a) * 8, w = 0; w < 2; w++, e += 8) {
          if (nf[e] < x0) x0 = nf[e]
          if (nf[e + 1] < y0) y0 = nf[e + 1]
          if (nf[e + 2] < z0) z0 = nf[e + 2]
          if (nf[e + 3] > x1) x1 = nf[e + 3]
          if (nf[e + 4] > y1) y1 = nf[e + 4]
          if (nf[e + 5] > z1) z1 = nf[e + 5]
        }
      if (j === 0 && !form) {
        roots[q * 6] = x0
        roots[q * 6 + 1] = y0
        roots[q * 6 + 2] = z0
        roots[q * 6 + 3] = x1
        roots[q * 6 + 4] = y1
        roots[q * 6 + 5] = z1
        continue
      }
      const o = (base + j) * 8
      nf[o] = x0
      nf[o + 1] = y0
      nf[o + 2] = z0
      nf[o + 3] = x1
      nf[o + 4] = y1
      nf[o + 5] = z1
      ni[o + 6] = c > 0 ? start + a : base + a
      ni[o + 7] = c
    }
  }

  /** Las cajas al cerrar, de un fotograma al siguiente. */
  close: Float32Array | null = null
  /** De qué pieza es cada hoja de la copa. */
  leafOf: (Placed | null)[] = []
  /** Las cajas al cerrar, puestas a las de abrir donde nada se mueve. */
  still(moved: Iterable<Placed>): Float32Array {
    const n = this.nf.length / 8, copy = (a: number, b: number): void => { const { nf } = this, c = this.close!; for (let j = a; j < b; j++) for (let k = 0; k < 6; k++) c[j * 6 + k] = nf[j * 8 + k] }
    if (!this.close) (this.close = new Float32Array(n * 6)), copy(0, n)
    else for (const p of moved) if (!p.ends) copy(p.nodes![0], p.nodes![1])
    return this.close
  }
  flesh(p: Placed, T: Float32Array, frames: number, each: number, at: number): void {
    const e = (p.ends = refit(p.tree, this.at[this.live.indexOf(p)] - 1, this.nf, this.close!, T, frames, each, at))
    p.reach = { min: [0, 1, 2].map((k) => Math.min(e[k], e[6 + k])), max: [3, 4, 5].map((k) => Math.max(e[k], e[6 + k])) }
  }

  /** Levanta la copa y devuelve el árbol entero. Las copias son siempre las mismas, aunque cambien de sitio. */
  crown(copies: readonly Copy[]): BVH {
    const { live, at, roots, nf, ni, tri, triSrc } = this, nTop = live.length + this.copies
    live.forEach((p, q) => p.reach && roots.set([...p.reach.min, ...p.reach.max], q * 6))
    copies.forEach((c, i) => {
      // Un pelo de más: la caja sale de cuentas con más decimales de los que caben aquí
      const o = (live.length + i) * 6
      for (let k = 0; k < 3; k++) {
        const a = c.box.min[k], b = c.box.max[k], e = (Math.abs(a) + Math.abs(b)) * 3e-7
        roots[o + k] = a - e
        roots[o + 3 + k] = b + e
      }
    })
    // Lo que ahora no se ve no cuelga de la copa
    const who: number[] = []
    for (let q = 0; q < nTop; q++) if (!(q < live.length ? live[q].away : copies[q - live.length].away)) who.push(q)
    const seen = who.length === nTop ? roots : new Float32Array(who.length * 6)
    if (seen !== roots) who.forEach((q, i) => seen.set(roots.subarray(q * 6, q * 6 + 6), i * 6))
    const top = buildTree(seen, who.length, 1)
    this.leafOf = new Array(top.nodesI.length / 8).fill(null)
    nf.set(top.nodesF)
    const room = Math.max(1, 2 * nTop - 1)
    ni.fill(0, top.nodesI.length, room * 8)
    for (let j = 0; j < top.nodesI.length / 8; j++) {
      if (!top.nodesI[j * 8 + 7]) continue
      // Una hoja de arriba es la raíz de su pieza, o una copia
      const q = who[top.order[top.nodesI[j * 8 + 6]]]
      if (q >= live.length) {
        ni[j * 8 + 6] = q - live.length
        ni[j * 8 + 7] = -1
        continue
      }
      this.leafOf[j] = live[q]
      const ti = live[q].tree.nodesI
      ni[j * 8 + 6] = ti[7] > 0 ? live[q].start + ti[6] : at[q] - 1 + ti[6]
      ni[j * 8 + 7] = ti[7]
    }
    return { nodesF: nf, nodesI: ni, tri, triSrc, crown: top.nodesI.length / 8, room, ...(copies.length ? { copies: packCopies(copies, this.formAt, this.shared) } : {}) }
  }
}

/** Los árboles de una escena que se mira una sola vez. */
export const joinTrees = (positions: Float32Array, parts: readonly Placed[], shared = false, forms: readonly Placed[] = [], copies: readonly Copy[] = []): BVH => new Forest(positions, Math.floor(positions.length / 9), parts, shared, forms, copies.length).crown(copies)

/** Construye el BVH de una sopa de triángulos (9 números por triángulo, en el mundo). */
export function buildBVH(positions: Float32Array, shared = false): BVH {
  return joinTrees(positions, [{ tree: triangleTree(positions), start: 0, count: Math.floor(positions.length / 9) }], shared)
}

const STACK = new Int32Array(256)

/** Lo que se pasa de su borde un triángulo, para que un rayo no se cuele justo por la arista de dos. Lo mismo que en la tarjeta gráfica. */
const EDGE = 1e-6
/** El impacto más cercano con tMin < t < tMax. Escribe en `hit` (HIT). */
export function intersectBVH(bvh: BVH, ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, tMin: number, tMax: number, hit: Float64Array): boolean {
  return bvh.motion ? crossMoving(bvh, 0, 0, ox, oy, oz, dx, dy, dz, tMin, tMax, hit, false) : nearest(bvh, 0, 0, ox, oy, oz, dx, dy, dz, tMin, tMax, hit)
}
/** Lo mismo desde el nodo `root`, con la pila ocupada hasta `base` (la usa el piso de arriba mientras se recorre una copia). */
function nearest(bvh: BVH, root: number, base: number, ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, tMin: number, tMax: number, hit: Float64Array): boolean {
  const nf = bvh.nodesF, ni = bvh.nodesI, tri = bvh.tri
  const zx = dx > -1e-300 && dx < 1e-300, zy = dy > -1e-300 && dy < 1e-300, zz = dz > -1e-300 && dz < 1e-300
  const ix = zx ? 0 : 1 / dx, iy = zy ? 0 : 1 / dy, iz = zz ? 0 : 1 / dz
  let best = tMax, found = false, sp = base
  STACK[sp++] = root
  while (sp > base) {
    const o = STACK[--sp] * 8
    // Prueba de losas con comparaciones (Math.min y Math.max propagarían un NaN)
    // Un rayo paralelo a un eje no corta nunca esas dos caras: o está entre ellas (incluido justo encima) o no
    let lo = -Infinity, hi = Infinity, t0: number, t1: number, a: number, b: number
    if (zx) {
      if (ox < nf[o] || ox > nf[o + 3]) continue
    } else {
      t0 = (nf[o] - ox) * ix
      t1 = (nf[o + 3] - ox) * ix
      lo = t0 < t1 ? t0 : t1
      hi = t0 < t1 ? t1 : t0
    }
    if (zy) {
      if (oy < nf[o + 1] || oy > nf[o + 4]) continue
    } else {
      t0 = (nf[o + 1] - oy) * iy
      t1 = (nf[o + 4] - oy) * iy
      a = t0 < t1 ? t0 : t1
      b = t0 < t1 ? t1 : t0
      if (a > lo) lo = a
      if (b < hi) hi = b
    }
    if (zz) {
      if (oz < nf[o + 2] || oz > nf[o + 5]) continue
    } else {
      t0 = (nf[o + 2] - oz) * iz
      t1 = (nf[o + 5] - oz) * iz
      a = t0 < t1 ? t0 : t1
      b = t0 < t1 ? t1 : t0
      if (a > lo) lo = a
      if (b < hi) hi = b
    }
    if (!(lo <= hi) || hi < tMin || lo >= best) continue
    const cnt = ni[o + 7]
    if (cnt > 0) {
      for (let i = ni[o + 6], e = i + cnt; i < e; i++) {
        const p = i * 9
        const e1x = tri[p + 3], e1y = tri[p + 4], e1z = tri[p + 5], e2x = tri[p + 6], e2y = tri[p + 7], e2z = tri[p + 8]
        const px = dy * e2z - dz * e2y, py = dz * e2x - dx * e2z, pz = dx * e2y - dy * e2x
        const det = e1x * px + e1y * py + e1z * pz
        if (det > -1e-300 && det < 1e-300) continue
        const inv = 1 / det
        const tx = ox - tri[p], ty = oy - tri[p + 1], tz = oz - tri[p + 2]
        const u = (tx * px + ty * py + tz * pz) * inv
        if (!(u >= -EDGE && u <= 1 + EDGE)) continue
        const qx = ty * e1z - tz * e1y, qy = tz * e1x - tx * e1z, qz = tx * e1y - ty * e1x
        const v = (dx * qx + dy * qy + dz * qz) * inv
        if (!(v >= -EDGE && u + v <= 1 + EDGE)) continue
        const t = (e2x * qx + e2y * qy + e2z * qz) * inv
        if (t > tMin && t < best && !sieve.now?.(i, -1)) {
          best = t
          found = true
          hit[HIT.T] = t
          hit[HIT.U] = u
          hit[HIT.V] = v
          hit[HIT.TRI] = i
          hit[HIT.COPY] = -1
        }
      }
    } else if (cnt < 0) {
      const c = ni[o + 6], m = bvh.copies!.m, e = c * COPY_STRIDE, own = sieve.now
      if (own) {
        // Dentro, los triángulos son de la forma y no de esta copia: se pregunta aquí
        if (own(-1, c)) continue
        sieve.now = null
      }
      const got = nearest(
        bvh, bvh.copies!.at[c * 3], sp,
        m[e] * ox + m[e + 1] * oy + m[e + 2] * oz + m[e + 3], m[e + 4] * ox + m[e + 5] * oy + m[e + 6] * oz + m[e + 7], m[e + 8] * ox + m[e + 9] * oy + m[e + 10] * oz + m[e + 11],
        m[e] * dx + m[e + 1] * dy + m[e + 2] * dz, m[e + 4] * dx + m[e + 5] * dy + m[e + 6] * dz, m[e + 8] * dx + m[e + 9] * dy + m[e + 10] * dz,
        tMin, best, hit,
      )
      sieve.now = own
      if (got) {
        best = hit[HIT.T]
        hit[HIT.COPY] = c
        found = true
      }
    } else if (ni[o + 6] > 0 && sp < 254) {
      // Primero el hijo del lado por el que entra el rayo en el eje más largo de la caja
      const l = ni[o + 6]
      const ex = nf[o + 3] - nf[o], ey = nf[o + 4] - nf[o + 1], ez = nf[o + 5] - nf[o + 2]
      const neg = ex > ey ? (ex > ez ? dx < 0 : dz < 0) : ey > ez ? dy < 0 : dz < 0
      if (neg) {
        STACK[sp++] = l
        STACK[sp++] = l + 1
      } else {
        STACK[sp++] = l + 1
        STACK[sp++] = l
      }
    }
  }
  return found
}

/** ¿Hay algo entre tMin y tMax? Sale en cuanto encuentra un impacto. */
export function occludedBVH(bvh: BVH, ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, tMin: number, tMax: number): boolean {
  return bvh.motion ? crossMoving(bvh, 0, 0, ox, oy, oz, dx, dy, dz, tMin, tMax, NONE, true) : blocked(bvh, 0, 0, ox, oy, oz, dx, dy, dz, tMin, tMax)
}
const NONE = new Float64Array(HIT_SIZE)
function blocked(bvh: BVH, root: number, base: number, ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, tMin: number, tMax: number): boolean {
  const nf = bvh.nodesF, ni = bvh.nodesI, tri = bvh.tri
  const zx = dx > -1e-300 && dx < 1e-300, zy = dy > -1e-300 && dy < 1e-300, zz = dz > -1e-300 && dz < 1e-300
  const ix = zx ? 0 : 1 / dx, iy = zy ? 0 : 1 / dy, iz = zz ? 0 : 1 / dz
  let sp = base
  STACK[sp++] = root
  while (sp > base) {
    const o = STACK[--sp] * 8
    // Un rayo paralelo a un eje no corta nunca esas dos caras: o está entre ellas (incluido justo encima) o no
    let lo = -Infinity, hi = Infinity, t0: number, t1: number, a: number, b: number
    if (zx) {
      if (ox < nf[o] || ox > nf[o + 3]) continue
    } else {
      t0 = (nf[o] - ox) * ix
      t1 = (nf[o + 3] - ox) * ix
      lo = t0 < t1 ? t0 : t1
      hi = t0 < t1 ? t1 : t0
    }
    if (zy) {
      if (oy < nf[o + 1] || oy > nf[o + 4]) continue
    } else {
      t0 = (nf[o + 1] - oy) * iy
      t1 = (nf[o + 4] - oy) * iy
      a = t0 < t1 ? t0 : t1
      b = t0 < t1 ? t1 : t0
      if (a > lo) lo = a
      if (b < hi) hi = b
    }
    if (zz) {
      if (oz < nf[o + 2] || oz > nf[o + 5]) continue
    } else {
      t0 = (nf[o + 2] - oz) * iz
      t1 = (nf[o + 5] - oz) * iz
      a = t0 < t1 ? t0 : t1
      b = t0 < t1 ? t1 : t0
      if (a > lo) lo = a
      if (b < hi) hi = b
    }
    if (!(lo <= hi) || hi < tMin || lo >= tMax) continue
    const cnt = ni[o + 7]
    if (cnt > 0) {
      for (let i = ni[o + 6], e = i + cnt; i < e; i++) {
        const p = i * 9
        const e1x = tri[p + 3], e1y = tri[p + 4], e1z = tri[p + 5], e2x = tri[p + 6], e2y = tri[p + 7], e2z = tri[p + 8]
        const px = dy * e2z - dz * e2y, py = dz * e2x - dx * e2z, pz = dx * e2y - dy * e2x
        const det = e1x * px + e1y * py + e1z * pz
        if (det > -1e-300 && det < 1e-300) continue
        const inv = 1 / det
        const tx = ox - tri[p], ty = oy - tri[p + 1], tz = oz - tri[p + 2]
        const u = (tx * px + ty * py + tz * pz) * inv
        if (!(u >= -EDGE && u <= 1 + EDGE)) continue
        const qx = ty * e1z - tz * e1y, qy = tz * e1x - tx * e1z, qz = tx * e1y - ty * e1x
        const v = (dx * qx + dy * qy + dz * qz) * inv
        if (!(v >= -EDGE && u + v <= 1 + EDGE)) continue
        const t = (e2x * qx + e2y * qy + e2z * qz) * inv
        if (t > tMin && t < tMax) return true
      }
    } else if (cnt < 0) {
      const c = ni[o + 6], m = bvh.copies!.m, e = c * COPY_STRIDE
      if (blocked(
        bvh, bvh.copies!.at[c * 3], sp,
        m[e] * ox + m[e + 1] * oy + m[e + 2] * oz + m[e + 3], m[e + 4] * ox + m[e + 5] * oy + m[e + 6] * oz + m[e + 7], m[e + 8] * ox + m[e + 9] * oy + m[e + 10] * oz + m[e + 11],
        m[e] * dx + m[e + 1] * dy + m[e + 2] * dz, m[e + 4] * dx + m[e + 5] * dy + m[e + 6] * dz, m[e + 8] * dx + m[e + 9] * dy + m[e + 10] * dz,
        tMin, tMax,
      )) return true
    } else if (ni[o + 6] > 0 && sp < 254) {
      const l = ni[o + 6]
      STACK[sp++] = l
      STACK[sp++] = l + 1
    }
  }
  return false
}
