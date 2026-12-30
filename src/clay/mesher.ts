// Convierte la arcilla en malla con «surface nets»: se evalúa la distancia en una rejilla, se pone un vértice en
// cada celda que la superficie atraviesa y se une con quads. Sale una malla de quads, limpia y suave, que es la
// mejor base para subdividir y esculpir. Solo se evalúan los bloques cercanos a la superficie, así que subir la
// resolución cuesta poco más que el área, no el volumen.
// Cada cara recibe como región el nombre de la pieza de arcilla que la forma.

import { type Vec3 } from "../math/vec.ts"
import { MeshBuilder, PolyMesh } from "../mesh/mesh.ts"
import { KultureError } from "../core/errors.ts"
import { memo } from "../core/memo.ts"
import { type ClayDef, type Compiled, compileClay, evalClay } from "./sdf.ts"
import { BLOCK, type Grid, HALF, POINTS, type RegionTask, SIDE, type SampleTask, octant, partsAt, regionsOf, sampleBlocks, scout, seams } from "./blocks.ts"
import { splitNonManifold } from "../mesh/edit.ts"
import { room as space, scratch, share } from "../side/pool.ts"

/** Lo más que se evalúa, y lo más que mide la rejilla en bloques: fuera de los que tocan la superficie no se guarda nada. */
const MAX_POINTS = 60_000_000, MAX_BLOCKS = 6_000_000
/** Lo que se escribe donde solo importa el signo. */
const FAR = 1e9

/** La malla de unas piezas, sin rehacer la de unas que ya se hizo. */
export const clayMesh = (def: ClayDef): PolyMesh => memo("arcilla", def, () => meshClay(def))
export function meshClay(def: ClayDef): PolyMesh {
  const parts = compileClay(def)
  // Muchas piezas fundidas en el mismo sitio engordan más de lo previsto: si se salen de la caja, se repite con más sitio
  for (let room = 1; ; room *= 2) { const m = scratch(() => meshIn(def, parts, room)); if (m) return m }
}

/** `room`: cuántas veces el margen de siempre se deja alrededor. `null`: el barro llega al borde de la caja, y saldría abierto. */
function meshIn(def: ClayDef, parts: Compiled[], room: number): PolyMesh | null {
  const adds = parts.filter((p) => p.mode === "add")
  if (!adds.length) return PolyMesh.empty()

  // Caja que contiene el barro: las piezas que suman la agrandan y las que recortan la encogen, así el detalle se gasta en lo que queda
  const lo: Vec3 = [Infinity, Infinity, Infinity], hi: Vec3 = [-Infinity, -Infinity, -Infinity]
  for (const p of parts) {
    const c = [p.cx, p.cy, p.cz]
    if (p.mode === "subtract") continue
    for (let a = 0; a < 3; a++) {
      lo[a] = p.mode === "add" ? Math.min(lo[a], c[a] - p.bound) : Math.max(lo[a], c[a] - p.bound)
      hi[a] = p.mode === "add" ? Math.max(hi[a], c[a] + p.bound) : Math.min(hi[a], c[a] + p.bound)
    }
    if (p.mode === "intersect" && lo.some((v, a) => v >= hi[a])) lo.fill(Infinity), hi.fill(-Infinity)
  }
  if (lo[0] === Infinity) return PolyMesh.empty()
  const longest = Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2])
  const h = Math.max(longest / Math.max(8, def.resolution), 1e-5)
  const maxK = Math.max(def.blend, ...parts.map((p) => p.k))
  const pad = (h * 2 + maxK * 0.3) * room
  for (let a = 0; a < 3; a++) {
    lo[a] -= pad
    hi[a] += pad
  }
  const round = (n: number) => Math.ceil(n / BLOCK) * BLOCK
  const nx = round(Math.ceil((hi[0] - lo[0]) / h)), ny = round(Math.ceil((hi[1] - lo[1]) / h)), nz = round(Math.ceil((hi[2] - lo[2]) / h))
  const heavy = (): never => {
    throw new KultureError("too_heavy", `La arcilla a resolución ${def.resolution} necesita una rejilla de ${nx}×${ny}×${nz}: demasiado.`, {
      hint: "Baja `resolution` (96 suele bastar; 160 para detalle fino) o separa el modelo en varias arcillas.",
    })
  }

  // 1. Bloques activos: los que pueden contener superficie. De cada uno se calculan solo los octavos que la superficie puede tocar; de los demás basta el signo
  const bx = nx / BLOCK, by = ny / BLOCK, bz = nz / BLOCK, all = bx * by * bz
  if (all > MAX_BLOCKS) heavy()
  const grid: Grid = { def, lo, h, bx, by, bz }, hot = space(Uint8Array, all)
  share("scout", scout, { ...grid, hot }, all)
  const first = hot.reduce((n, on) => n + on, 0), list = space(Int32Array, first), at = space(Int32Array, all).fill(-1)
  if (first * POINTS > MAX_POINTS) heavy()
  for (let id = 0, n = 0; id < all; id++) if (hot[id]) (at[id] = n), (list[n++] = id)
  const task: SampleTask = { ...grid, list, at, own: space(Float32Array, first * POINTS), done: space(Uint8Array, first), inner: space(Uint8Array, first) }
  share("sampleBlocks", sampleBlocks, task, first, Math.max(1, Math.min(64, Math.ceil(first / 32))))
  share("seams", seams, task, first)
  type Block = { ib: number; jb: number; kb: number; own: Float32Array; done: number; inner: number; near?: Compiled[] }
  const blocks: Block[] = Array.from(list, (id, n) => { const ib = id % bx, r = (id - ib) / bx, jb = r % by; return { ib, jb, kb: (r - jb) / by, own: task.own.subarray(n * POINTS, (n + 1) * POINTS), done: task.done[n], inner: task.inner[n] } })
  const mid = new Float64Array(parts.length), pIndex = (i: number, j: number, k: number) => (k * SIDE + j) * SIDE + i, nearOf = (b: Block): Compiled[] => (b.near ??= partsAt(grid, b.ib, b.jb, b.kb).near)
  /** Un punto del borde de un bloque, si ya lo ha calculado alguno de los que lo comparten: el mismo punto tiene que valer lo mismo en todos. */
  const shared = (b: Block, i: number, j: number, k: number): number => {
    const di = i === 0 ? -1 : i === BLOCK ? 1 : 0, dj = j === 0 ? -1 : j === BLOCK ? 1 : 0, dk = k === 0 ? -1 : k === BLOCK ? 1 : 0
    for (let c = 1; c < 8; c++) {
      const x = c & 1 ? di : 0, y = c & 2 ? dj : 0, z = c & 4 ? dk : 0
      if ((c & 1 && !di) || (c & 2 && !dj) || (c & 4 && !dk) || b.ib + x < 0 || b.ib + x >= bx || b.jb + y < 0 || b.jb + y >= by || b.kb + z < 0 || b.kb + z >= bz) continue
      const v = blocks[at[((b.kb + z) * by + b.jb + y) * bx + b.ib + x]]?.own[pIndex(i - x * BLOCK, j - y * BLOCK, k - z * BLOCK)]
      if (v) return v
    }
    return 0
  }
  const sample = (b: Block, q: number): void => {
    b.done |= 1 << q
    octant(grid, nearOf(b), mid, b.ib, b.jb, b.kb, q, b.own, 0, (i, j, k) => shared(b, i, j, k))
  }
  const middle = (ib: number, jb: number, kb: number, q: number): Vec3 => [lo[0] + (ib * BLOCK + ((q & 1) + 0.5) * HALF) * h, lo[1] + (jb * BLOCK + (((q >> 1) & 1) + 0.5) * HALF) * h, lo[2] + (kb * BLOCK + ((q >> 2) + 0.5) * HALF) * h]
  // La distancia de algunas formas es aproximada (un elipsoide, un miembro gordo que se dobla): si la superficie se sale de lo calculado, se la sigue. Un
  // octavo sin calcular tiene que ser entero de su signo, también en la cara que comparte con el de al lado
  const todo = blocks.slice(), empty = new Map<number, number>(), size = [bx, by, bz], to = [0, 0, 0], from = [0, 0, 0], spot = [0, 0, 0]
  while (todo.length) {
    const b = todo.pop()!
    for (let q = 0; q < 8; q++)
      for (let f = 0; f < 6; f++) {
        const a = f >> 1, bit = 1 << a, out = !!(q & bit) === (f % 2 === 1), q2 = q ^ bit
        to[0] = b.ib
        to[1] = b.jb
        to[2] = b.kb
        if (out) to[a] += f % 2 ? 1 : -1
        if (to[a] < 0 || to[a] >= size[a]) continue
        const id = (to[2] * by + to[1]) * bx + to[0], n: Block | undefined = out ? blocks[at[id]] : b
        if (n && n.done & (1 << q2)) continue
        let inner = n ? !!(n.inner & (1 << q2)) : false
        if (!n) {
          let signs = empty.get(id)
          if (signs === undefined) { const { near, hasAdd } = partsAt(grid, to[0], to[1], to[2]); signs = 0; if (hasAdd) for (let c = 0; c < 8; c++) if (evalClay(near, ...middle(to[0], to[1], to[2], c)) < 0) signs |= 1 << c; empty.set(id, signs) }
          inner = !!(signs & (1 << q2))
        }
        let crosses = false
        if (b.done & (1 << q)) {
          const u = (a + 1) % 3, v = (a + 2) % 3
          from[0] = (q & 1) * HALF
          from[1] = ((q >> 1) & 1) * HALF
          from[2] = (q >> 2) * HALF
          spot[a] = from[a] + (f % 2 ? HALF : 0)
          for (let s = 0; s <= HALF && !crosses; s++) for (let t = 0; t <= HALF && !crosses; t++) { spot[u] = from[u] + s; spot[v] = from[v] + t; crosses = b.own[pIndex(spot[0], spot[1], spot[2])] < 0 !== inner }
        } else crosses = !!(b.inner & (1 << q)) !== inner
        if (!crosses) continue
        let next = n
        if (!next) {
          next = { ib: to[0], jb: to[1], kb: to[2], own: new Float32Array(POINTS), done: 0, inner: empty.get(id)! }
          at[id] = blocks.push(next) - 1
          if (blocks.length * POINTS > MAX_POINTS) heavy()
        }
        if (!(b.done & (1 << q))) sample(b, q), todo.push(b)
        sample(next, q2); todo.push(next)
      }
  }
  for (const b of blocks)
    for (let q = 0; q < 8; q++) {
      if (b.done & (1 << q)) continue
      const v = b.inner & (1 << q) ? -FAR : FAR, i0 = (q & 1) * HALF, j0 = ((q >> 1) & 1) * HALF, k0 = (q >> 2) * HALF
      for (let k = k0; k <= k0 + HALF; k++) for (let j = j0; j <= j0 + HALF; j++) for (let i = i0, at = pIndex(i0, j, k); i <= i0 + HALF; i++, at++) if (!b.own[at]) b.own[at] = v
    }
  if (room < 64)
    for (const { ib, jb, kb, own } of blocks) {
      if (ib && jb && kb && ib < bx - 1 && jb < by - 1 && kb < bz - 1) continue
      for (let k = 0, at = 0; k < SIDE; k++) for (let j = 0; j < SIDE; j++) for (let i = 0; i < SIDE; i++, at++) if (own[at] < 0 && ((!ib && !i) || (!jb && !j) || (!kb && !k) || (ib === bx - 1 && i === BLOCK) || (jb === by - 1 && j === BLOCK) || (kb === bz - 1 && k === BLOCK))) return null
    }

  // 2. Un vértice por celda atravesada por la superficie
  const b = new MeshBuilder(), CELLS = BLOCK ** 3, cellVert = new Int32Array(blocks.length * CELLS).fill(-1)
  const corner = new Float64Array(8), CORNERS = Int32Array.from({ length: 8 }, (_, c) => pIndex(c & 1, (c >> 1) & 1, c >> 2))
  const EDGES = [0, 1, 2, 3, 4, 5, 6, 7, 0, 2, 1, 3, 4, 6, 5, 7, 0, 4, 1, 5, 2, 6, 3, 7] // pares de esquinas de las 12 aristas
  blocks.forEach(({ ib, jb, kb, own }, n) => {
    for (let k = 0, cell = n * CELLS; k < BLOCK; k++)
      for (let j = 0; j < BLOCK; j++)
        for (let i = 0, o = pIndex(0, j, k); i < BLOCK; i++, o++, cell++) {
          let inside = 0
          for (let c = 0; c < 8; c++) if (own[o + CORNERS[c]] < 0) inside++
          if (inside === 0 || inside === 8) continue
          for (let c = 0; c < 8; c++) corner[c] = own[o + CORNERS[c]]
          // Media de los puntos donde la superficie corta las aristas de la celda
          let sx = 0, sy = 0, sz = 0, n = 0
          for (let e = 0; e < 24; e += 2) {
            const a = EDGES[e], c2 = EDGES[e + 1]
            const va = corner[a], vb = corner[c2]
            if (va < 0 === vb < 0) continue
            const t = va / (va - vb)
            sx += (a & 1) + ((c2 & 1) - (a & 1)) * t
            sy += ((a >> 1) & 1) + (((c2 >> 1) & 1) - ((a >> 1) & 1)) * t
            sz += ((a >> 2) & 1) + (((c2 >> 2) & 1) - ((a >> 2) & 1)) * t
            n++
          }
          cellVert[cell] = b.vertex([lo[0] + (ib * BLOCK + i + sx / n) * h, lo[1] + (jb * BLOCK + j + sy / n) * h, lo[2] + (kb * BLOCK + k + sz / n) * h])
        }
  })

  // 3. Un quad por cada arista de la rejilla que cruza la superficie
  const vertAt = (i: number, j: number, k: number): number => { const n = at[((k >> 3) * by + (j >> 3)) * bx + (i >> 3)]; return n < 0 ? -1 : cellVert[n * CELLS + ((k & 7) * BLOCK + (j & 7)) * BLOCK + (i & 7)] }
  const quads: number[] = [], where: number[] = [], centers: number[] = []
  const quad = (v0: number, v1: number, v2: number, v3: number, flip: boolean, id: number) => {
    if (v0 < 0 || v1 < 0 || v2 < 0 || v3 < 0) return
    centers.push((b.P[v0 * 3] + b.P[v1 * 3] + b.P[v2 * 3] + b.P[v3 * 3]) / 4, (b.P[v0 * 3 + 1] + b.P[v1 * 3 + 1] + b.P[v2 * 3 + 1] + b.P[v3 * 3 + 1]) / 4, (b.P[v0 * 3 + 2] + b.P[v1 * 3 + 2] + b.P[v2 * 3 + 2] + b.P[v3 * 3 + 2]) / 4)
    if (flip) quads.push(v3, v2, v1, v0)
    else quads.push(v0, v1, v2, v3)
    where.push(id)
  }
  for (const { ib, jb, kb, own } of blocks) {
    const id = (kb * by + jb) * bx + ib, i0 = ib * BLOCK, j0 = jb * BLOCK, k0 = kb * BLOCK
    for (let k = k0; k < k0 + BLOCK; k++)
      for (let j = j0; j < j0 + BLOCK; j++)
        for (let i = i0, o = pIndex(0, j - j0, k - k0); i < i0 + BLOCK; i++, o++) {
          const v0 = own[o]
          // Arista +X: la rodean las celdas (j-1,k-1), (j,k-1), (j,k), (j-1,k)
          if (j > 0 && k > 0 && v0 < 0 !== own[o + 1] < 0) quad(vertAt(i, j - 1, k - 1), vertAt(i, j, k - 1), vertAt(i, j, k), vertAt(i, j - 1, k), v0 > 0, id)
          // Arista +Y: (k-1,i-1), (k,i-1), (k,i), (k-1,i)
          if (i > 0 && k > 0 && v0 < 0 !== own[o + SIDE] < 0) quad(vertAt(i - 1, j, k - 1), vertAt(i - 1, j, k), vertAt(i, j, k), vertAt(i, j, k - 1), v0 > 0, id)
          // Arista +Z: (i-1,j-1), (i,j-1), (i,j), (i-1,j)
          if (i > 0 && j > 0 && v0 < 0 !== own[o + SIDE * SIDE] < 0) quad(vertAt(i - 1, j - 1, k), vertAt(i, j - 1, k), vertAt(i, j, k), vertAt(i - 1, j, k), v0 > 0, id)
        }
  }
  // De qué pieza es cada una
  const names = [...new Set(parts.map((p) => p.name))], region = space(Int32Array, where.length), look: RegionTask = { ...grid, names, block: Int32Array.from(where), center: Float64Array.from(centers), region }
  share("regionsOf", regionsOf, look, where.length)
  for (let f = 0; f < where.length; f++) b.face([quads[f * 4], quads[f * 4 + 1], quads[f * 4 + 2], quads[f * 4 + 3]], names[region[f]] ?? "")
  // Donde dos superficies casi se tocan dentro de una celda (una ranura fina, dos bultos tangentes) pueden
  // salir aristas compartidas por cuatro caras: se separan para que la malla quede cerrada y válida
  return splitNonManifold(b.build()).mesh
}
