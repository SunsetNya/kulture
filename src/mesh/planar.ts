// Contornos en un plano: saber si se cruzan y partir lo que encierran en polígonos sin agujeros. Lo usa el bisel para
// rehacer las caras planas cuyas costuras han dejado de valer al moverse el contorno.

import { hypot2 } from "../math/vec.ts"
import { MeshBuilder } from "./mesh.ts"
import { mergeFaces } from "./cleanup.ts"
import { type P2, area2, nest, triangulateRegion } from "./outline.ts"
import { triangulateLoops } from "./boolean.ts"

type At = (id: number) => P2

/** Parejas de lados que se cruzan de verdad (los que solo se tocan, no). Un lado son los números de sus dos puntas. */
export function crossings(sides: readonly (readonly [number, number])[], at: At): [number, number][] {
  const n = sides.length, A = new Float64Array(n * 4)
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
  sides.forEach(([a, b], i) => {
    const p = at(a), q = at(b)
    A[i * 4] = p[0]
    A[i * 4 + 1] = p[1]
    A[i * 4 + 2] = q[0]
    A[i * 4 + 3] = q[1]
    x0 = Math.min(x0, p[0], q[0])
    y0 = Math.min(y0, p[1], q[1])
    x1 = Math.max(x1, p[0], q[0])
    y1 = Math.max(y1, p[1], q[1])
  })
  const tol = Math.max(x1 - x0, y1 - y0) * 1e-9, out: [number, number][] = []
  /** Distancia con signo del punto (x, y) a la recta del lado i. */
  const off = (i: number, x: number, y: number): number => {
    const o = i * 4, dx = A[o + 2] - A[o], dy = A[o + 3] - A[o + 1], l = hypot2(dx, dy)
    return l > 0 ? (dx * (y - A[o + 1]) - dy * (x - A[o])) / l : 0
  }
  const split = (i: number, j: number): boolean => {
    const p = off(i, A[j * 4], A[j * 4 + 1]), q = off(i, A[j * 4 + 2], A[j * 4 + 3])
    return (p > tol && q < -tol) || (p < -tol && q > tol)
  }
  // Barrido: ordenados por donde empiezan en x, cada uno solo se compara con los que empiezan antes de que él acabe
  const lo = (i: number): number => Math.min(A[i * 4], A[i * 4 + 2]), hi = (i: number): number => Math.max(A[i * 4], A[i * 4 + 2])
  const order = Array.from({ length: n }, (_, i) => i).sort((a, b) => lo(a) - lo(b))
  for (let s = 0; s < n; s++) {
    const i = order[s], end = hi(i), a0 = Math.min(A[i * 4 + 1], A[i * 4 + 3]), a1 = Math.max(A[i * 4 + 1], A[i * 4 + 3])
    for (let t = s + 1; t < n && lo(order[t]) <= end; t++) {
      const j = order[t]
      if (Math.min(A[j * 4 + 1], A[j * 4 + 3]) > a1 || Math.max(A[j * 4 + 1], A[j * 4 + 3]) < a0) continue
      if (sides[i][0] === sides[j][0] || sides[i][0] === sides[j][1] || sides[i][1] === sides[j][0] || sides[i][1] === sides[j][1]) continue
      if (split(i, j) && split(j, i)) out.push([i, j])
    }
  }
  return out
}

const ring = (poly: readonly number[]): [number, number][] => poly.map((a, i) => [a, poly[(i + 1) % poly.length]] as [number, number])

/**
 * ¿Es un polígono sano: del derecho y sin cruzarse? El que se ha quedado en nada (todas sus puntas juntas de dos en dos)
 * también cuenta como sano: desaparece solo al cerrar las aristas sin longitud.
 */
export function isSound(poly: readonly number[], at: At): boolean {
  const all = poly.map(at)
  let size = 0
  for (const p of all) size = Math.max(size, Math.abs(p[0] - all[0][0]), Math.abs(p[1] - all[0][1]))
  const tol = size * 1e-7, same = (p: P2, q: P2): boolean => Math.abs(p[0] - q[0]) <= tol && Math.abs(p[1] - q[1]) <= tol
  const kept: number[] = []
  poly.forEach((_, i) => {
    if (kept.length && same(all[kept[kept.length - 1]], all[i])) return
    if (kept.length > 1 && same(all[kept[kept.length - 2]], all[i])) kept.pop()
    else kept.push(i)
  })
  while (kept.length > 1 && same(all[kept[0]], all[kept[kept.length - 1]])) kept.pop()
  if (kept.length < 3) return true
  if (area2(all) <= size * size * 1e-9) return false
  return kept.length === 3 || !crossings(ring(kept), (i) => all[i]).length
}

/**
 * Vuelve a partir la superficie que cubren unos polígonos vecinos de un plano (antihorarios), con los mismos vértices
 * de su borde. Devuelve los polígonos nuevos o null si el borde se cruza y no hay nada que partir.
 */
export function partition(polys: readonly number[][], at: At): number[][] | null {
  const seen = new Set<string>(), sides: [number, number][] = []
  for (const poly of polys) for (const [a, b] of ring(poly)) {
    if (a === b) continue
    if (seen.has(`${a},${b}`)) return null
    seen.add(`${a},${b}`)
    sides.push([a, b])
  }
  return fillRim(sides.filter(([a, b]) => !seen.has(`${b},${a}`)), at)
}

/**
 * Rellena de polígonos lo que encierran unos lados sueltos de un plano, con la superficie a su izquierda: uno o varios contornos, con agujeros o
 * sin ellos. Todos los lados quedan en el borde. Devuelve null si se cruzan o no encierran nada.
 */
export function fillRim(rim: readonly (readonly [number, number])[], at: At): number[][] | null {
  if (rim.length < 3 || crossings(rim, at).length) return null
  // Contornos: donde se juntan varios en un punto se sigue el de la misma esquina, así ninguno se toca a sí mismo
  const out = new Map<number, number[]>()
  for (const [a, b] of rim) out.set(a, [...(out.get(a) ?? []), b])
  const loops: number[][] = []
  for (const [start] of rim) while (out.get(start)?.length) {
    const loop = [start]
    let prev = -1, v = start
    for (;;) {
      const next = out.get(v)
      if (!next?.length) return null
      let k = 0
      if (next.length > 1 && prev >= 0) {
        const p = at(v), back = at(prev), from = Math.atan2(back[1] - p[1], back[0] - p[0])
        let least = Infinity
        next.forEach((id, i) => {
          const q = at(id), turn = from - Math.atan2(q[1] - p[1], q[0] - p[0]), a = turn <= 1e-12 ? turn + 2 * Math.PI : turn
          if (a < least) {
            least = a
            k = i
          }
        })
      }
      prev = v
      v = next.splice(k, 1)[0]
      if (v === start) break
      loop.push(v)
    }
    if (loop.length >= 3) loops.push(loop)
  }
  const ids = loops.flat(), flat = loops.map((l) => l.map(at)), total = flat.reduce((s, l) => s + area2(l), 0)
  if (!(total > 0)) return null
  let tris = triangulateLoops(flat)?.map((i) => ids[i]) ?? null
  if (!tris || !covers(tris, rim, at, total)) {
    // Sin la librería (o si no ha podido), el recorte de orejas propio
    tris = nest(flat).flatMap((r) => {
      const near = [...r.outer, ...r.holes.flat()].map((p) => ids.find((id) => at(id)[0] === p[0] && at(id)[1] === p[1])!)
      return triangulateRegion(r).map((i) => near[i])
    })
    if (!covers(tris, rim, at, total)) return null
  }
  const b = new MeshBuilder(), local = new Map<number, number>(), back: number[] = []
  const use = (id: number): number => {
    let i = local.get(id)
    if (i === undefined) {
      const p = at(id)
      i = b.vertex([p[0], p[1], 0])
      local.set(id, i)
      back[i] = id
    }
    return i
  }
  for (const id of ids) use(id)
  for (let t = 0; t < tris.length; t += 3) b.face([use(tris[t]), use(tris[t + 1]), use(tris[t + 2])])
  const small = b.build(), merged = mergeFaces(small, new Int32Array(small.nf)).mesh
  const made: number[][] = []
  for (let f = 0; f < merged.nf; f++) made.push(merged.face(f).map((i) => back[i]))
  if (made.every((p) => isSound(p, at))) return made
  const plain: number[][] = []
  for (let t = 0; t < tris.length; t += 3) plain.push([tris[t], tris[t + 1], tris[t + 2]])
  return plain
}

/** ¿Tapan estos triángulos justo lo que encierra el borde: cada lado una vez, lo de dentro casado y la misma área? */
function covers(tris: readonly number[], rim: readonly (readonly [number, number])[], at: At, total: number): boolean {
  const dir = new Set<string>()
  let area = 0
  for (let t = 0; t < tris.length; t += 3) {
    const v = [tris[t], tris[t + 1], tris[t + 2]]
    for (const [a, b] of ring(v)) {
      if (a === undefined || dir.has(`${a},${b}`)) return false
      dir.add(`${a},${b}`)
    }
    const s = area2(v.map(at))
    if (s < -total * 1e-9) return false
    area += s
  }
  if (Math.abs(area - total) > total * 1e-6) return false
  const edge = new Set(rim.map(([a, b]) => `${a},${b}`))
  for (const [a, b] of rim) if (!dir.has(`${a},${b}`)) return false
  for (const key of dir) {
    const [a, b] = key.split(",")
    if (!edge.has(key) && !dir.has(`${b},${a}`)) return false
  }
  return true
}
