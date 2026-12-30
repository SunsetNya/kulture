// De una malla a una curva: aristas sueltas (un canto, el contorno de una región) encadenadas en líneas, con la superficie de
// la que salen para que lo que las siga (un ribete, un cable) quede bien apoyado.

import { type Vec3, v3 } from "../math/vec.ts"
import type { CurveDef } from "./curve.ts"
import { type FaceMask, selectionBoundary } from "./edit.ts"
import type { PolyMesh } from "./mesh.ts"

type Chain = { verts: number[]; closed: boolean }

/** Aristas (por sus claves) encadenadas. Una línea acaba donde se juntan tres o más, o donde no sigue. */
function chain(m: PolyMesh, keys: Iterable<number>): Chain[] {
  const near = new Map<number, number[]>(), used = new Set<number>(), out: Chain[] = []
  for (const k of keys) {
    const [a, b] = m.edgeFromKey(k)
    for (const [x, y] of [[a, b], [b, a]]) near.has(x) ? near.get(x)!.push(y) : near.set(x, [y])
  }
  const follow = (a: number, b: number): Chain => {
    const verts = [a]
    let from = a, to = b
    for (;;) {
      used.add(m.edgeKey(from, to))
      verts.push(to)
      const on = near.get(to)!, then = on.find((v) => v !== from)
      if (on.length !== 2 || then === undefined || used.has(m.edgeKey(to, then))) break
      from = to
      to = then
    }
    const closed = verts.length > 3 && verts[0] === verts.at(-1)
    return { verts: closed ? verts.slice(0, -1) : verts, closed }
  }
  // Primero lo que sale de un extremo o de un cruce; lo que queda después son vueltas enteras
  for (const ends of [true, false])
    for (const [v, on] of near) if (!ends || on.length !== 2) for (const u of on) if (!used.has(m.edgeKey(v, u))) out.push(follow(v, u))
  return out
}

/**
 * Curvas a partir de unas aristas de una malla. Con `mask` son el contorno de esas caras: avanzan dejándolas a la izquierda y se
 * apoyan en ellas; sin él, en las dos caras de cada arista. `offset` las separa hacia fuera. Los puntos en línea recta se quitan.
 */
export function curvesFromEdges(m: PolyMesh, keys: Iterable<number>, o: { offset?: number; mask?: FaceMask } = {}): CurveDef[] {
  const edges = m.edges(), { mask, offset = 0 } = o, ahead = new Set(mask ? selectionBoundary(m, mask).map(([a, b]) => `${a} ${b}`) : [])
  const out: CurveDef[] = []
  for (const { verts, closed } of chain(m, keys)) {
    const n = verts.length, segs = closed ? n : n - 1, P = verts.map((v) => m.vert(v))
    // Hacia dónde mira la superficie en cada arista, y de ahí en cada punto
    const face = Array.from({ length: segs }, (_, i) => {
      const on = edges.get(m.edgeKey(verts[i], verts[(i + 1) % n]))!, sel = mask ? on.filter((f) => mask[f]) : on
      return v3.norm((sel.length ? sel : on).map((f) => m.faceNormal(f)).reduce(v3.add, [0, 0, 0]))
    })
    const N = P.map((_, i) => v3.norm(v3.add(face[closed ? (i + segs - 1) % segs : Math.max(0, i - 1)], face[Math.min(i, segs - 1)])))
    let list = P.map((p, i) => ({ p: v3.add(p, v3.scale(N[i], offset)), up: N[i] }))
    // Un sentido que no dependa de cómo estén guardadas las aristas: con las caras a la izquierda; si no, una vuelta como el
    // contrario de las agujas del reloj vista desde arriba, el frente o la derecha, y un trozo suelto, hacia +X, +Y o +Z
    const big = (d: Vec3) => [0, 1, 2].reduce((a, k) => (Math.abs(d[k]) > Math.abs(d[a]) + 1e-9 ? k : a), 0)
    const sweep = closed ? P.reduce((s, p, i) => v3.add(s, v3.cross(p, P[(i + 1) % n])), [0, 0, 0] as Vec3) : v3.sub(P[n - 1], P[0]), k = big(sweep)
    if (mask ? !ahead.has(`${verts[0]} ${verts[1]}`) : closed && k === 1 ? sweep[1] > 0 : sweep[k] < 0) list.reverse()
    if (closed) {
      // Empieza por delante, y de ahí por lo más alto
      const first = list.reduce((a, q, i) => {
        const b = list[a].p, d = q.p[1] - b[1]
        return d < -1e-6 || (d < 1e-6 && (q.p[2] > b[2] + 1e-6 || (q.p[2] > b[2] - 1e-6 && Math.abs(q.p[0]) < Math.abs(b[0]) - 1e-6))) ? i : a
      }, 0)
      list = [...list.slice(first), ...list.slice(0, first)]
    }
    const kept = list.filter((q, i) => {
      if (!closed && (i === 0 || i === n - 1)) return true
      const a = list[(i + n - 1) % n], c = list[(i + 1) % n]
      return v3.dot(v3.norm(v3.sub(q.p, a.p)), v3.norm(v3.sub(c.p, q.p))) < 1 - 1e-7 || v3.dot(a.up, q.up) < 1 - 1e-5 || v3.dot(c.up, q.up) < 1 - 1e-5
    })
    const same = kept.every((q) => v3.dot(q.up, kept[0].up) > 1 - 1e-7)
    out.push({ points: kept.map((q) => q.p), closed, up: same ? kept[0].up : kept.map((q) => q.up) })
  }
  // Las largas, primero
  const size = (c: CurveDef) => c.points.reduce((s, p, i) => s + (i || c.closed ? v3.dist(p, c.points[(i + c.points.length - 1) % c.points.length]) : 0), 0)
  return out.map((c) => ({ c, l: size(c) })).sort((a, b) => b.l - a.l).map((x) => x.c)
}
