// Lo que en un modelo no son caras: líneas sueltas (un plano, un alambre, el recorrido de una fresa). Los tramos se juntan en rayas seguidas, que entran como
// curvas; si son demasiadas para llevarlas una a una, como varillas finas en una sola malla.

import type { Vec3 } from "../math/vec.ts"
import { type Block, NONE, weldPoints } from "./block.ts"

/** Una raya: sus puntos seguidos, y si acaba donde empieza. */
export type Strand = { readonly points: Vec3[]; readonly closed: boolean }

/** Junta tramos sueltos (parejas de puntos de `P`) en rayas: se sigue mientras de un punto salgan solo dos, y en los cruces se corta. */
export function chained(P: Float64Array, pairs: ArrayLike<number>): Strand[] {
  const { id, first } = weldPoints(P), n = first.length, ends: [number, number][] = [], seen = new Set<number>()
  for (let i = 0; i + 1 < pairs.length; i += 2) {
    const a = id[pairs[i]], b = id[pairs[i + 1]], key = Math.min(a, b) * n + Math.max(a, b)
    if (a === undefined || b === undefined || a === b || seen.has(key)) continue
    seen.add(key)
    ends.push([a, b])
  }
  const from: number[][] = Array.from({ length: n }, () => []), used = new Uint8Array(ends.length), out: (Strand & { first: number })[] = [], at = (v: number): Vec3 => [P[first[v] * 3], P[first[v] * 3 + 1], P[first[v] * 3 + 2]]
  ends.forEach(([a, b], e) => { from[a].push(e); from[b].push(e) })
  const follow = (start: number, e: number): void => {
    const points = [at(start)]
    let v = start, first = e
    for (let next: number | undefined = e; next !== undefined; next = from[v].length === 2 ? from[v].find((x) => !used[x]) : undefined) {
      used[next] = 1
      first = Math.min(first, next)
      v = ends[next][0] === v ? ends[next][1] : ends[next][0]
      if (v === start) return void out.push({ points, closed: points.length > 2, first })
      points.push(at(v))
    }
    out.push({ points, closed: false, first })
  }
  // Primero las que tienen punta o salen de un cruce; lo que quede son vueltas cerradas
  for (let v = 0; v < n; v++) if (from[v].length !== 2) for (const e of from[v]) if (!used[e]) follow(v, e)
  ends.forEach(([a], e) => { if (!used[e]) follow(a, e) })
  // En el orden del archivo
  return out.sort((a, b) => a.first - b.first).map(({ points, closed }) => ({ points, closed }))
}

/** Muchas rayas como una sola malla: una varilla de tres lados por tramo. */
export function rods(strands: readonly Strand[], thick: number): Block {
  const all = strands.flatMap(({ points, closed }) => points.flatMap((p, i) => (i + 1 < points.length ? [[p, points[i + 1]]] : closed ? [[p, points[0]]] : []))) as [Vec3, Vec3][], n = all.length, P = new Float64Array(n * 18), FO = new Int32Array(n * 5 + 1), FV = new Int32Array(n * 18), r = thick / Math.sqrt(3)
  all.forEach(([a, b], i) => {
    const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], l = Math.sqrt(d[0] ** 2 + d[1] ** 2 + d[2] ** 2) || 1, w = d.map((v) => v / l), k = Math.abs(w[2]) < 0.9 ? [w[1], -w[0], 0] : [0, w[2], -w[1]], m = Math.sqrt(k[0] ** 2 + k[1] ** 2 + k[2] ** 2), u = k.map((v) => v / m), v = [w[1] * u[2] - w[2] * u[1], w[2] * u[0] - w[0] * u[2], w[0] * u[1] - w[1] * u[0]]
    for (let q = 0; q < 3; q++) {
      const c = Math.cos((q * 2 * Math.PI) / 3) * r, s = Math.sin((q * 2 * Math.PI) / 3) * r
      for (let x = 0; x < 3; x++) { const o = u[x] * c + v[x] * s; P[i * 18 + q * 3 + x] = a[x] + o; P[i * 18 + 9 + q * 3 + x] = b[x] + o }
    }
    const o = i * 6
    FV.set([o + 2, o + 1, o, o + 3, o + 4, o + 5, o, o + 1, o + 4, o + 3, o + 1, o + 2, o + 5, o + 4, o + 2, o, o + 3, o + 5], i * 18)
    for (const [f, e] of [3, 6, 10, 14, 18].entries()) FO[i * 5 + f + 1] = i * 18 + e
  })
  return { P, FO, FV, FM: new Uint16Array(n * 5).fill(NONE), FR: new Uint16Array(n * 5), regions: [""], smooth: 0 }
}
