// Dónde tiene los dedos una mano, mirando su malla. Las puntas son lo que queda más lejos de la muñeca andando por la piel; bajando desde
// ellas, donde se juntan dos está el pliegue entre dedos. De lo que asoma cada uno salen sus nudillos, con las proporciones de una mano.

import { type Vec3, v3 } from "../math/vec.ts"

/** Un dedo encontrado: su nudillo, sus dos articulaciones y la punta. */
export type Found = { readonly joints: readonly [Vec3, Vec3, Vec3, Vec3]; readonly thumb: boolean }

/** De lo que asoma un dedo (del pliegue a la punta), dónde caen el nudillo y las articulaciones. Del pulgar, el primer hueso va por dentro de la palma. */
const JOINTS = { finger: [-0.27, 0.34, 0.7, 0.97], thumb: [-0.8, 0.04, 0.52, 0.96] } as const
/** Lo que tiene que sobresalir algo para ser un dedo y no un bulto, en manos. */
const STICKS = 0.16

/** Los dedos de una mano, del pulgar al meñique. `P`: solo los vértices que lleva la mano; `edges`: parejas de ellos unidas; `wrist` y `tip`: del hueso de la mano. */
export function findFingers(P: ArrayLike<number>, edges: Iterable<readonly [number, number]>, wrist: Vec3, tip: Vec3): Found[] {
  const long = v3.dist(wrist, tip), d = v3.norm(v3.sub(tip, wrist)), n = P.length / 3, at = (i: number): Vec3 => [P[i * 3], P[i * 3 + 1], P[i * 3 + 2]], along = new Float64Array(n).fill(NaN)
  // Los vértices de la mano. Los que están en el mismo sitio son el mismo
  const same = new Map<string, number>(), id = new Int32Array(n).fill(-1), near: number[][] = []
  for (let i = 0; i < n; i++) {
    const p = v3.sub(at(i), wrist), t = v3.dot(p, d)
    const key = p.map((x) => Math.round((x / long) * 1e5)).join(), had = same.get(key)
    if (had === undefined) same.set(key, i)
    id[i] = had ?? i
    along[i] = t
    near[i] ??= []
  }
  for (const [a, b] of edges) { const i = id[a], j = id[b]; if (i >= 0 && j >= 0 && i !== j) near[i].push(j), near[j].push(i) }
  const own = [...same.values()]
  if (own.length < 12) return []
  // Lo que hay de la muñeca a cada uno, por la piel; solo lo que esté unido a ella
  const far = new Float64Array(n).fill(Infinity), heap: [number, number][] = [], push = (x: number, i: number): void => { heap.push([x, i]); for (let k = heap.length - 1; k > 0; ) { const u = (k - 1) >> 1; if (heap[u][0] <= heap[k][0]) break; [heap[u], heap[k]] = [heap[k], heap[u]]; k = u } }
  const pop = (): [number, number] => { const top = heap[0], end = heap.pop()!; if (heap.length) { heap[0] = end; for (let k = 0; ; ) { const l = 2 * k + 1, r = l + 1; let m = k; if (l < heap.length && heap[l][0] < heap[m][0]) m = l; if (r < heap.length && heap[r][0] < heap[m][0]) m = r; if (m === k) break; [heap[m], heap[k]] = [heap[k], heap[m]]; k = m } } return top }
  const low = Math.max(-0.15 * long, own.reduce((m, i) => Math.min(m, along[i]), Infinity))
  for (const i of own) if (along[i] < low + 0.06 * long) (far[i] = 0), push(0, i)
  while (heap.length) { const [x, i] = pop(); if (x > far[i]) continue; for (const j of near[i]) { const y = x + v3.dist(at(i), at(j)); if (y < far[j]) (far[j] = y), push(y, j) } }
  // De lo más lejano a lo más cercano: cada punta empieza un dedo, y acaba donde se junta con otro
  type Part = { top: number; tip: number; list: number[]; web: number; whole: number[] | null }
  const root = new Map<number, number>(), part = new Map<number, Part>(), top = (i: number): number => { while (root.get(i) !== i) { root.set(i, root.get(root.get(i)!)!); i = root.get(i)! } return i }, done: Part[] = []
  for (const i of own.filter((i) => far[i] < Infinity).sort((a, b) => far[b] - far[a])) {
    const set = [...new Set(near[i].filter((j) => root.has(j)).map(top))].sort((a, b) => part.get(b)!.top - part.get(a)!.top)
    root.set(i, i)
    if (!set.length) { part.set(i, { top: far[i], tip: i, list: [i], web: -1, whole: null }); continue }
    const [main, ...others] = set, m = part.get(main)!
    for (const o of others) {
      const x = part.get(o)!
      if (x.top - far[i] > STICKS * long) {
        if (x.web < 0) (x.web = far[i]), (x.whole = x.list.slice())
        if (m.web < 0) (m.web = far[i]), (m.whole = m.list.slice())
        done.push(x)
      }
      m.list.push(...x.list)
      root.set(o, main)
      part.delete(o)
    }
    m.list.push(i)
    root.set(i, main)
  }
  for (const x of part.values()) if (x.web >= 0 && x.top - x.web > STICKS * long) done.push(x)
  if (done.length < 2) return []
  // El eje de cada uno, por el medio de sus rodajas
  const lines = done.map((x) => {
    const N = 8, sum = Array.from({ length: N }, () => ({ p: [0, 0, 0] as Vec3, n: 0 })), span = x.top - x.web
    for (const i of x.whole!) { const s = sum[Math.min(N - 1, Math.max(0, Math.floor(((far[i] - x.web) / span) * N)))]; s.p = v3.add(s.p, at(i)); s.n++ }
    const mids = sum.flatMap(({ p, n }, k) => (n > 2 ? [{ u: (k + 0.5) / N, p: v3.scale(p, 1 / n) }] : []))
    // La punta, en el eje: lo más lejano suele caer en un borde de la yema
    const a = mids[Math.min(1, mids.length - 1)]?.p, z = mids[mids.length - 1]?.p, axis = a && z && v3.dist(a, z) > 1e-6 * long ? v3.norm(v3.sub(z, a)) : null, end = axis ? v3.add(z, v3.scale(axis, x.whole!.reduce((m, i) => Math.max(m, v3.dot(v3.sub(at(i), z), axis)), -Infinity))) : at(x.tip)
    // En la primera rodaja entra algo de palma: la dirección sale de las siguientes
    const line = [...mids.slice(mids.length > 4 ? 1 : 0), { u: 1, p: end }], spot = (u: number): Vec3 => {
      let k = line.findIndex((m) => m.u >= u)
      if (k <= 0) k = k < 0 ? line.length - 1 : 1
      const p = line[Math.max(0, k - 1)], q = line[k] ?? line[line.length - 1], v = q.u > p.u ? (u - p.u) / (q.u - p.u) : 0
      return v3.lerp(p.p, q.p, v)
    }
    return { x, spot, base: spot(0), dir: v3.norm(v3.sub(end, spot(0.1))), tip: end }
  })
  // El pulgar: el de un extremo cuyo pliegue queda claramente más cerca de la muñeca, o que sale hacia otro lado
  const way = v3.norm(lines.reduce((a, l) => v3.add(a, l.dir), [0, 0, 0] as Vec3)), wide = lines.flatMap((a) => lines.map((b) => v3.sub(a.base, b.base))).reduce((a, b) => (v3.len(b) > v3.len(a) ? b : a), [0, 0, 0] as Vec3), side = v3.norm(v3.sub(wide, v3.scale(way, v3.dot(wide, way))))
  const row = lines.toSorted((a, b) => v3.dot(a.base, side) - v3.dot(b.base, side)), odd = (l: (typeof lines)[number]): number => { const rest = lines.filter((x) => x !== l), mean = v3.norm(rest.reduce((a, x) => v3.add(a, x.dir), [0, 0, 0] as Vec3)); return (Math.min(...rest.map((x) => x.x.web)) - l.x.web) / long + 1 - v3.dot(mean, l.dir) }
  const ends = [row[0], row[row.length - 1]], thumb = lines.length > 2 ? ends.reduce((a, b) => (odd(b) > odd(a) ? b : a)) : odd(ends[0]) > odd(ends[1]) ? ends[0] : ends[1], is = odd(thumb) > 0.1 ? thumb : null, order = is === ends[1] ? row.toReversed() : row
  return order.map((l): Found => { const J = l === is ? JOINTS.thumb : JOINTS.finger, vis = v3.dist(l.base, l.tip), [a, b, c, e] = J, spot = (u: number): Vec3 => (u < 0 ? v3.add(l.base, v3.scale(l === is ? v3.norm(v3.add(l.dir, v3.scale(v3.norm(v3.sub(l.base, wrist)), 0.8))) : l.dir, u * vis)) : l.spot(u)); return { joints: [spot(a), spot(b), spot(c), spot(e)], thumb: l === is } })
}

/** Los dedos que tendría una mano que no los tiene separados (una manopla), por proporciones. `palm`: hacia dónde mira; `side`: hacia el pulgar; `half`: media mano de ancha. */
export function guessFingers(wrist: Vec3, tip: Vec3, side: Vec3, half: number, count: number): Found[] {
  const long = v3.dist(wrist, tip), d = v3.norm(v3.sub(tip, wrist)), many = count - 1, put = (u: number, out: number): Vec3 => v3.add(v3.add(wrist, v3.scale(d, u * long)), v3.scale(side, out * half)), size = many === 1 ? [0.5] : Array.from({ length: many }, (_, k) => 0.5 - 0.13 * (1.3 * (k / (many - 1)) - 0.3) ** 2 * (k ? 1 : 1.6))
  return [
    { joints: [put(0.14, 0.45), put(0.36, 1), put(0.52, 1.25), put(0.66, 1.4)], thumb: true },
    ...size.map((s, k): Found => { const out = many === 1 ? 0 : 0.72 * (1 - (2 * k) / (many - 1)); return { joints: [put(0.48, out), put(0.48 + 0.46 * s, out), put(0.48 + 0.76 * s, out), put(0.48 + s, out)], thumb: false } }),
  ]
}
