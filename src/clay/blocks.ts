// Las cuentas de la malla de arcilla (mesher.ts), por bloques: qué bloques toca la superficie, cuánto mide el barro en sus puntos y qué pieza forma cada cara.
// Las hace un hilo o se reparten entre los del corro (side/pool.ts), y salen igual.

import { type ClayDef, type Compiled, atLeast, compileClay, evalClay, evalNear, nearby, within } from "./sdf.ts"

/** Celdas por lado de un bloque, puntos por lado y celdas de medio lado. */
export const BLOCK = 8, SIDE = BLOCK + 1, HALF = BLOCK / 2, POINTS = SIDE ** 3
/** Cuánto margen se deja, en partes de la fusión, para darlo por lejos; y lo que se escribe donde sale 0, que es «sin calcular»: lo que caiga justo en la superficie cuenta como fuera. */
export const SLACK = 0.15, TINY = 1e-30
/** Aún no se sabe, pero lo está calculando un bloque de antes que comparte ese punto. */
const HOLD = 3e38
/** Bloques por lado de un grupo de bloques: lo que no llega al grupo no se mira bloque a bloque. */
const GROUP = 4

export type Grid = { def: ClayDef; lo: readonly number[]; h: number; bx: number; by: number; bz: number }
export type ScoutTask = Grid & { hot: Uint8Array }
export type SampleTask = Grid & {
  /** Los bloques con superficie, en su orden, y qué puesto tiene cada uno (−1, ninguno). */
  list: Int32Array
  at: Int32Array
  own: Float32Array
  /** Un bit por octavo calculado, y otro por octavo que queda dentro. */
  done: Uint8Array
  inner: Uint8Array
}
export type RegionTask = Grid & { names: readonly string[]; /** De cada cara, su bloque y su centro. */ block: Int32Array; center: Float64Array; region: Int32Array }

const compiled = new WeakMap<object, { parts: Compiled[]; groups: Map<number, Compiled[]> }>()
/** Las piezas preparadas para esta rejilla (`lo` es suyo y de nadie más): cada hilo las prepara una vez. */
function ready(task: Grid): { parts: Compiled[]; groups: Map<number, Compiled[]> } {
  let hit = compiled.get(task.lo)
  if (!hit) compiled.set(task.lo, (hit = { parts: compileClay(task.def), groups: new Map() }))
  return hit
}
/** Las piezas que pueden contar en un bloque. */
export function partsAt(task: Grid, ib: number, jb: number, kb: number): { near: Compiled[]; hasAdd: boolean } {
  const { parts, groups } = ready(task), { lo, h, bx, by } = task, side = BLOCK * h, half = (side * Math.sqrt(3)) / 2
  let some = parts
  if (parts.length > 3) {
    const gi = (ib / GROUP) | 0, gj = (jb / GROUP) | 0, gk = (kb / GROUP) | 0, id = (gk * by + gj) * bx + gi, wide = side * GROUP
    const known = groups.get(id)
    if (known) some = known
    else groups.set(id, (some = within(parts, lo[0] + (gi + 0.5) * wide, lo[1] + (gj + 0.5) * wide, lo[2] + (gk + 0.5) * wide, half * GROUP * (1 + 1e-9))))
  }
  return nearby(some, lo[0] + (ib + 0.5) * BLOCK * h, lo[1] + (jb + 0.5) * BLOCK * h, lo[2] + (kb + 0.5) * BLOCK * h, half)
}
/** De los bloques `from` a `to` de la rejilla, los que pueden contener superficie. */
export function scout(task: ScoutTask, from: number, to: number): void {
  const { lo, h, bx, by, hot } = task, half = (BLOCK * h * Math.sqrt(3)) / 2
  for (let n = from; n < to; n++) {
    const ib = n % bx, r = (n - ib) / bx, jb = r % by, kb = (r - jb) / by, { near, hasAdd } = partsAt(task, ib, jb, kb)
    if (!hasAdd) continue
    const d0 = evalClay(near, lo[0] + (ib + 0.5) * BLOCK * h, lo[1] + (jb + 0.5) * BLOCK * h, lo[2] + (kb + 0.5) * BLOCK * h)
    if (Math.abs(d0) <= half * 1.35 + near.reduce((k, p) => Math.max(k, p.k), 0) * SLACK) hot[n] = 1
  }
}

const pointAt = (i: number, j: number, k: number): number => (k * SIDE + j) * SIDE + i
/** Un puesto por delante de `most` que ya tenga ese punto de su borde, entre los bloques que lo comparten con este: el primero de todos. `most`, y desde cuál (`least`). */
function sharer({ at, own, bx, by, bz }: SampleTask, ib: number, jb: number, kb: number, i: number, j: number, k: number, least: number, most: number): number {
  const di = i === 0 ? -1 : i === BLOCK ? 1 : 0, dj = j === 0 ? -1 : j === BLOCK ? 1 : 0, dk = k === 0 ? -1 : k === BLOCK ? 1 : 0
  let first = most
  for (let c = 1; c < 8; c++) {
    if ((c & 1 && !di) || (c & 2 && !dj) || (c & 4 && !dk)) continue
    const x = ib + (c & 1 ? di : 0), y = jb + (c & 2 ? dj : 0), z = kb + (c & 4 ? dk : 0)
    if (x < 0 || x >= bx || y < 0 || y >= by || z < 0 || z >= bz) continue
    const n = at[(z * by + y) * bx + x]
    if (n < least || n >= first) continue
    if (own[n * POINTS + pointAt(i - (c & 1 ? di : 0) * BLOCK, j - (c & 2 ? dj : 0) * BLOCK, k - (c & 4 ? dk : 0) * BLOCK)]) first = n
  }
  return first === most ? -1 : first
}
/** Cuánto mide el barro en un punto del bloque `n` según otro que lo comparte. */
function lent({ own, list, bx, by }: SampleTask, n: number, ib: number, jb: number, kb: number, i: number, j: number, k: number): number {
  const id = list[n], x = id % bx, r = (id - x) / bx, y = r % by, z = (r - y) / by
  return own[n * POINTS + pointAt(i + (ib - x) * BLOCK, j + (jb - y) * BLOCK, k + (kb - z) * BLOCK)]
}

/** Calcula los puntos de un octavo de un bloque. `borrow`: lo que ya sabe otro de un punto del borde (0, nadie). */
export function octant(grid: Grid, near: Compiled[], mid: Float64Array, ib: number, jb: number, kb: number, q: number, own: Float32Array, base: number, borrow: (i: number, j: number, k: number) => number): void {
  const { lo, h } = grid, i0 = (q & 1) * HALF, j0 = ((q >> 1) & 1) * HALF, k0 = (q >> 2) * HALF, r = ((BLOCK * h * Math.sqrt(3)) / 2) * 0.55
  const mx = lo[0] + (ib * BLOCK + ((q & 1) + 0.5) * HALF) * h, my = lo[1] + (jb * BLOCK + (((q >> 1) & 1) + 0.5) * HALF) * h, mz = lo[2] + (kb * BLOCK + ((q >> 2) + 0.5) * HALF) * h
  const few = near.map((p) => (p.corner ? p.corner(mx, my, mz, r) : p))
  for (let p = 0; p < few.length; p++) mid[p] = atLeast(few[p], mx, my, mz, r)
  for (let k = k0; k <= k0 + HALF; k++)
    for (let j = j0; j <= j0 + HALF; j++)
      for (let i = i0, at = base + pointAt(i0, j, k); i <= i0 + HALF; i++, at++) {
        if (own[at]) continue
        const rim = i === 0 || i === BLOCK || j === 0 || j === BLOCK || k === 0 || k === BLOCK
        own[at] = (rim && borrow(i, j, k)) || evalNear(few, mid, r, lo[0] + (ib * BLOCK + i) * h, lo[1] + (jb * BLOCK + j) * h, lo[2] + (kb * BLOCK + k) * h) || TINY
      }
}
/** De los bloques con superficie, calcula los octavos que ella puede tocar; de los demás basta el signo. */
export function sampleBlocks(task: SampleTask, from: number, to: number): void {
  const { lo, h, bx, by, list, own, done, inner } = task, half = (BLOCK * h * Math.sqrt(3)) / 2, mid = new Float64Array(ready(task).parts.length)
  for (let n = from; n < to; n++) {
    const id = list[n], ib = id % bx, r = (id - ib) / bx, jb = r % by, kb = (r - jb) / by, { near } = partsAt(task, ib, jb, kb), slack = half * 0.675 + near.reduce((k, p) => Math.max(k, p.k), 0) * SLACK
    // Un punto del borde que tenga uno de esta misma tanda se copia luego (`seams`)
    const borrow = (i: number, j: number, k: number): number => (sharer(task, ib, jb, kb, i, j, k, from, n) >= 0 ? HOLD : 0)
    for (let q = 0; q < 8; q++) {
      const d = evalClay(near, lo[0] + (ib * BLOCK + ((q & 1) + 0.5) * HALF) * h, lo[1] + (jb * BLOCK + (((q >> 1) & 1) + 0.5) * HALF) * h, lo[2] + (kb * BLOCK + ((q >> 2) + 0.5) * HALF) * h)
      if (d < 0) inner[n] |= 1 << q
      if (Math.abs(d) > slack) continue
      done[n] |= 1 << q
      octant(task, near, mid, ib, jb, kb, q, own, n * POINTS, borrow)
    }
  }
}
/** El mismo punto tiene que valer lo mismo en todos los bloques que lo comparten: lo que diga el primero que lo haya calculado. */
export function seams(task: SampleTask, from: number, to: number): void {
  const { list, own, bx, by } = task
  for (let n = from; n < to; n++) {
    const id = list[n], ib = id % bx, r = (id - ib) / bx, jb = r % by, kb = (r - jb) / by
    for (let k = 0, at = n * POINTS; k < SIDE; k++) for (let j = 0; j < SIDE; j++) {
      const edge = k === 0 || k === BLOCK || j === 0 || j === BLOCK
      for (let i = 0; i < SIDE; i += edge ? 1 : BLOCK) {
        if (!own[at + i]) continue
        const first = sharer(task, ib, jb, kb, i, j, k, 0, n)
        if (first >= 0) own[at + i] = lent(task, first, ib, jb, kb, i, j, k)
      }
      at += SIDE
    }
  }
}
/** Qué pieza forma cada cara: la que tiene la piel más cerca de su centro. */
export function regionsOf(task: RegionTask, from: number, to: number): void {
  const { names, block, center, region, bx, by } = task, number = new Map(names.map((x, i) => [x, i]))
  for (let f = from, last = -1, near: Compiled[] = [], one = false; f < to; f++) {
    if (block[f] !== last) {
      last = block[f]
      const ib = last % bx, r = (last - ib) / bx, jb = r % by
      near = partsAt(task, ib, jb, (r - jb) / by).near
      one = near.every((p) => p.name === near[0].name)
    }
    let best = near.length && one ? near[0].name : "", bd = Infinity
    if (!one) for (const p of near) {
      const d = Math.abs(p.eval(center[f * 3], center[f * 3 + 1], center[f * 3 + 2]))
      if (d < bd) {
        bd = d
        best = p.name
      }
    }
    region[f] = number.get(best) ?? -1
  }
}
