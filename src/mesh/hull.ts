// Cáscaras convexas: lo que usa un juego para los choques, que sale barato de calcular. Una sola envuelve la pieza entera, y una taza deja de tener hueco; repartida
// en varias, cada una con su trozo, el hueco vuelve. Se parte la que más hueco tenga, por el corte cuyas dos mitades envueltas ocupan menos, hasta tener muchas
// más de las pedidas (una taza no ahorra nada hasta que los trozos son pequeños); y luego se juntan las que casi no pierden al hacerlo.

import { PolyMesh } from "./mesh.ts"

export type Hull = { P: number[]; T: number[]; volume: number }

/**
 * La envoltura de unos puntos (tres números cada uno). Se empieza por cuatro y cada cara va a por el más lejano que tenga delante, hasta que no queda ninguno
 * fuera o se llega a `most` vértices: entonces se agranda lo justo para que dentro quepan todos. null si están todos en un plano.
 */
export function hullOf(Q: ArrayLike<number>, most = Infinity): Hull | null {
  const n = Q.length / 3
  if (n < 4) return null
  let lo = 0, hi = 0, size = 0
  for (let c = 0; c < 3; c++) {
    let a = 0, b = 0
    for (let i = 1; i < n; i++) { if (Q[i * 3 + c] < Q[a * 3 + c]) a = i; if (Q[i * 3 + c] > Q[b * 3 + c]) b = i }
    const d = Q[b * 3 + c] - Q[a * 3 + c]
    if (d > size) (size = d), (lo = a), (hi = b)
  }
  if (!(size > 0)) return null
  const eps = size * 1e-9, X = (i: number): number => Q[i * 3], Y = (i: number): number => Q[i * 3 + 1], Z = (i: number): number => Q[i * 3 + 2]
  // El tercero, el más lejos de la recta; el cuarto, del plano
  let third = -1, best = eps * size
  const ux = X(hi) - X(lo), uy = Y(hi) - Y(lo), uz = Z(hi) - Z(lo)
  for (let i = 0; i < n; i++) { const x = X(i) - X(lo), y = Y(i) - Y(lo), z = Z(i) - Z(lo), d = Math.hypot(uy * z - uz * y, uz * x - ux * z, ux * y - uy * x); if (d > best) (best = d), (third = i) }
  if (third < 0) return null
  type Face = { v: [number, number, number]; nx: number; ny: number; nz: number; d: number; out: number[]; far: number; next: (Face | null)[]; dead: boolean }
  const make = (a: number, b: number, c: number): Face => {
    const x1 = X(b) - X(a), y1 = Y(b) - Y(a), z1 = Z(b) - Z(a), x2 = X(c) - X(a), y2 = Y(c) - Y(a), z2 = Z(c) - Z(a)
    let nx = y1 * z2 - z1 * y2, ny = z1 * x2 - x1 * z2, nz = x1 * y2 - y1 * x2
    const l = Math.hypot(nx, ny, nz) || 1
    nx /= l; ny /= l; nz /= l
    return { v: [a, b, c], nx, ny, nz, d: nx * X(a) + ny * Y(a) + nz * Z(a), out: [], far: eps * 10, next: [null, null, null], dead: false }
  }
  const above = (f: Face, i: number): number => f.nx * X(i) + f.ny * Y(i) + f.nz * Z(i) - f.d
  const base = make(lo, hi, third)
  let fourth = -1, high = eps * 100
  for (let i = 0; i < n; i++) { const d = Math.abs(above(base, i)); if (d > high) (high = d), (fourth = i) }
  if (fourth < 0) return null
  const [a, b, c, e] = above(base, fourth) > 0 ? [lo, third, hi, fourth] : [lo, hi, third, fourth], faces: Face[] = [make(a, b, c), make(a, e, b), make(b, e, c), make(c, e, a)]
  const join = (list: Face[]): void => { const by = new Map<string, [Face, number]>(); for (const f of list) for (let k = 0; k < 3; k++) by.set(`${f.v[k]},${f.v[(k + 1) % 3]}`, [f, k]); for (const f of list) for (let k = 0; k < 3; k++) { const o = by.get(`${f.v[(k + 1) % 3]},${f.v[k]}`); if (o) f.next[k] = o[0] } }
  join(faces)
  /** Cada punto, con la primera cara que lo tenga delante. */
  const share = (points: number[], to: Face[]): void => {
    for (const i of points) for (const f of to) { const d = above(f, i); if (d > eps * 10) { if (d > f.far) { f.far = d; f.out.push(i); const l = f.out.length - 1; [f.out[0], f.out[l]] = [f.out[l], f.out[0]] } else f.out.push(i); break } }
  }
  share(Array.from({ length: n }, (_, i) => i).filter((i) => i !== a && i !== b && i !== c && i !== e), faces)
  let count = 4
  for (let guard = 0; count < most && guard < 200_000; guard++) {
    // El más lejano de todos: así, con tope de vértices, quedan los que más dicen
    let f: Face | null = null
    for (const g of faces) if (!g.dead && g.out.length && (!f || g.far > f.far)) f = g
    if (!f) break
    const eye = f.out[0], seen: Face[] = [f], rim: [number, number, Face][] = []
    f.dead = true
    for (let q = 0; q < seen.length; q++) for (let k = 0; k < 3; k++) { const g = seen[q].next[k]!; if (g.dead) continue; if (above(g, eye) > eps) (g.dead = true), seen.push(g); else rim.push([seen[q].v[k], seen[q].v[(k + 1) % 3], g]) }
    const fresh = rim.map(([p, q]) => make(p, q, eye)), starts = new Map(fresh.map((g) => [g.v[0], g]))
    fresh.forEach((g, i) => {
      const [p, q, o] = rim[i]
      g.next[0] = o
      o.next[[0, 1, 2].find((k) => o.v[k] === q && o.v[(k + 1) % 3] === p)!] = g
      const after = starts.get(q)
      if (after) (g.next[1] = after), (after.next[2] = g)
    })
    share(seen.flatMap((g) => g.out).filter((i) => i !== eye), fresh)
    for (let k = faces.length - 1; k >= 0; k--) if (faces[k].dead) (faces[k] = faces[faces.length - 1]), faces.pop()
    faces.push(...fresh)
    count++
  }
  const id = new Map<number, number>(), P: number[] = [], T: number[] = []
  for (const f of faces) for (const v of f.v) { let k = id.get(v); if (k === undefined) { k = id.size; id.set(v, k); P.push(X(v), Y(v), Z(v)) } T.push(k) }
  // Con tope, lo que ha quedado fuera: se agranda desde el centro hasta que quepa
  const outside = faces.flatMap((f) => f.out)
  if (outside.length) {
    const m = [0, 1, 2].map((k) => mid(P, k))
    let grow = 1
    for (const f of faces) { const inside = f.d - (f.nx * m[0] + f.ny * m[1] + f.nz * m[2]); for (const i of outside) grow = Math.max(grow, (f.nx * (X(i) - m[0]) + f.ny * (Y(i) - m[1]) + f.nz * (Z(i) - m[2])) / inside) }
    for (let i = 0; i < P.length; i++) P[i] = m[i % 3] + (P[i] - m[i % 3]) * (grow + 1e-9)
  }
  return { P, T, volume: volumeOf(P, T) }
}
const mid = (P: number[], c: number): number => { let s = 0; for (let i = c; i < P.length; i += 3) s += P[i]; return (s * 3) / P.length }
const volumeOf = (P: number[], T: number[]): number => {
  let s = 0
  for (let t = 0; t < T.length; t += 3) { const [a, b, c] = [T[t] * 3, T[t + 1] * 3, T[t + 2] * 3]; s += P[a] * (P[b + 1] * P[c + 2] - P[b + 2] * P[c + 1]) + P[a + 1] * (P[b + 2] * P[c] - P[b] * P[c + 2]) + P[a + 2] * (P[b] * P[c + 1] - P[b + 1] * P[c]) }
  return s / 6
}

/** Lo que encierran unos triángulos (nueve números cada uno). */
export function insideOf(S: Float64Array): number {
  let v = 0
  for (let t = 0; t < S.length; t += 9) v += S[t] * (S[t + 4] * S[t + 8] - S[t + 5] * S[t + 7]) + S[t + 1] * (S[t + 5] * S[t + 6] - S[t + 3] * S[t + 8]) + S[t + 2] * (S[t + 3] * S[t + 7] - S[t + 4] * S[t + 6])
  return v / 6
}

/** `S`: sus triángulos. `C`: las tapas de los cortes, que cierran la cuenta de lo que encierra pero no son superficie. `hollow`: lo que envuelve de más. */
type Part = { S: Float64Array; C: Float64Array; hull: Hull; hollow: number }
/** Los triángulos (nueve números cada uno) a cada lado de un plano, cortados por él. En `rims`, los lados que quedan en el plano. */
function slice(S: Float64Array, n: readonly number[], d: number, rims: number[][][]): number[][] {
  const sides: number[][] = [[], []]
  for (let t = 0; t < S.length; t += 9) {
    const h = [0, 3, 6].map((o) => S[t + o] * n[0] + S[t + o + 1] * n[1] + S[t + o + 2] * n[2] - d)
    if (h[0] >= 0 && h[1] >= 0 && h[2] >= 0) { for (let k = 0; k < 9; k++) sides[0].push(S[t + k]); if (h.filter((x) => x === 0).length < 2) continue }
    else if (h[0] <= 0 && h[1] <= 0 && h[2] <= 0) { for (let k = 0; k < 9; k++) sides[1].push(S[t + k]); if (h.filter((x) => x === 0).length < 2) continue }
    for (const s of [0, 1]) {
      const poly: { p: number[]; on: boolean }[] = [], whole = h.every((x) => (s ? x <= 0 : x >= 0))
      for (let k = 0; k < 3; k++) {
        const p = [S[t + k * 3], S[t + k * 3 + 1], S[t + k * 3 + 2]], q = [0, 1, 2].map((c) => S[t + ((k + 1) % 3) * 3 + c]), a = h[k], b = h[(k + 1) % 3]
        if (s ? a <= 0 : a >= 0) poly.push({ p, on: a === 0 })
        if (a * b < 0) { const u = a / (a - b); poly.push({ p: p.map((x, c) => x + (q[c] - x) * u), on: true }) }
      }
      if (poly.length < 3) continue
      if (!whole) for (let k = 2; k < poly.length; k++) sides[s].push(...poly[0].p, ...poly[k - 1].p, ...poly[k].p)
      // El lado que ha quedado en el plano es borde de la tapa
      if (poly.some((q) => !q.on)) poly.forEach((q, k) => { const r = poly[(k + 1) % poly.length]; if (q.on && r.on) rims[s].push([...q.p, ...r.p]) })
    }
  }
  return sides
}
/** Puntos repartidos por la superficie, más donde más hay: con los vértices solos, una pared lisa no tiene nada en medio y cortarla parecería gratis. */
function dotted(S: Float64Array, most: number): Float64Array {
  const n = S.length / 9, sum = new Float64Array(n + 1), out = new Float64Array(most * 3)
  for (let t = 0; t < n; t++) { const o = t * 9, ux = S[o + 3] - S[o], uy = S[o + 4] - S[o + 1], uz = S[o + 5] - S[o + 2], vx = S[o + 6] - S[o], vy = S[o + 7] - S[o + 1], vz = S[o + 8] - S[o + 2]; sum[t + 1] = sum[t] + Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) }
  for (let i = 0, t = 0; i < most; i++) {
    const at = (sum[n] * (i + 0.5)) / most
    while (t < n - 1 && sum[t + 1] < at) t++
    let u = (i * 0.7548776662466927) % 1, v = (i * 0.5698402909980532) % 1
    // Uno de cada tres, en un canto del triángulo: los extremos son los que dan la forma
    if (i % 3 === 0) v = 0
    if (u + v > 1) (u = 1 - u), (v = 1 - v)
    for (let c = 0; c < 3; c++) { const a = S[t * 9 + c]; out[i * 3 + c] = a + (S[t * 9 + 3 + c] - a) * u + (S[t * 9 + 6 + c] - a) * v }
  }
  return out
}

const AXES = [[1, 0, 0], [0, 1, 0], [0, 0, 1], [Math.SQRT1_2, Math.SQRT1_2, 0], [Math.SQRT1_2, -Math.SQRT1_2, 0], [Math.SQRT1_2, 0, Math.SQRT1_2], [Math.SQRT1_2, 0, -Math.SQRT1_2], [0, Math.SQRT1_2, Math.SQRT1_2], [0, Math.SQRT1_2, -Math.SQRT1_2]]
/** Una pieza partida en dos por donde menos ocupan las dos mitades envueltas; si da igual, por el medio. */
function halve(p: Part): [Part, Part] | null {
  let low = Infinity, plane: { n: number[]; d: number } | null = null
  const H = p.hull.P, rough = dotted(p.S, 700)
  for (const n of AXES) {
    let a = Infinity, b = -Infinity
    for (let i = 0; i < H.length; i += 3) { const h = H[i] * n[0] + H[i + 1] * n[1] + H[i + 2] * n[2]; a = Math.min(a, h); b = Math.max(b, h) }
    for (let k = 1; k < 8; k++) {
      const d = a + ((b - a) * k) / 8, over: number[] = [], under: number[] = []
      for (let i = 0; i < rough.length; i += 3) (rough[i] * n[0] + rough[i + 1] * n[1] + rough[i + 2] * n[2] > d ? over : under).push(rough[i], rough[i + 1], rough[i + 2])
      const v = (hullOf(over)?.volume ?? 0) + (hullOf(under)?.volume ?? 0) + 0.04 * p.hull.volume * Math.abs(k / 4 - 1)
      if (v < low) (low = v), (plane = { n, d })
    }
  }
  if (!plane) return null
  const rims: number[][][] = [[], []], real = slice(p.S, plane.n, plane.d, rims), caps = slice(p.C, plane.n, plane.d, rims)
  const made = [0, 1].map((s): Part | null => {
    const hull = hullOf(real[s])
    if (!hull) return null
    // La tapa, en abanico desde el medio: aunque se pise a sí misma, lo que encierra sale bien
    const m = [0, 1, 2].map((c) => rims[s].reduce((x, e) => x + e[c] + e[c + 3], 0) / (2 * rims[s].length || 1))
    for (const e of rims[s]) caps[s].push(...m, e[3], e[4], e[5], e[0], e[1], e[2])
    const S = Float64Array.from(real[s]), C = Float64Array.from(caps[s])
    return { S, C, hull, hollow: hull.volume - insideOf(S) - insideOf(C) }
  })
  return made[0] && made[1] ? [made[0], made[1]] : null
}
/**
 * Una pieza en `parts` cáscaras como mucho, de `corners` vértices cada una; menos, si no hacen falta. `S`: sus triángulos, nueve números cada uno.
 */
export function shells(S: Float64Array, parts: number, corners: number): Hull[] {
  const whole = hullOf(S)
  if (!whole) return []
  let list: Part[] = [{ S, C: new Float64Array(0), hull: whole, hollow: whole.volume - insideOf(S) }], hulls: Hull[] = [whole]
  if (parts > 1) {
    for (let made = 1; made < Math.max(48, 6 * parts); made++) {
      const p = list.reduce((a, b) => (b.hollow > a.hollow ? b : a))
      if (p.hollow < 0.002 * whole.volume) break
      const two = halve(p)
      if (!two) { p.hollow = 0; continue }
      list = list.filter((q) => q !== p).concat(two)
    }
    hulls = list.map((p) => p.hull)
    // De dos en dos, las que menos aire cogen al juntarse
    const with2 = (a: Hull, b: Hull): Hull => hullOf([...a.P, ...b.P])!, table = new Map<string, Hull>(), ids = new Map(hulls.map((h, i) => [h, i]))
    let next = hulls.length
    while (hulls.length > 1) {
      let best: [Hull, Hull, Hull] | null = null, loss = Infinity
      for (let i = 0; i < hulls.length; i++) for (let j = i + 1; j < hulls.length; j++) {
        const key = `${ids.get(hulls[i])},${ids.get(hulls[j])}`, m = table.get(key) ?? with2(hulls[i], hulls[j]), l = m.volume - hulls[i].volume - hulls[j].volume
        table.set(key, m)
        if (l < loss) (loss = l), (best = [hulls[i], hulls[j], m])
      }
      if (!best || (hulls.length <= parts && loss > 0.003 * whole.volume)) break
      const [a, b, m] = best
      hulls = hulls.filter((h) => h !== a && h !== b).concat(m)
      ids.set(m, next++)
    }
  }
  return hulls.map((h) => (h.P.length / 3 > corners ? hullOf(h.P, corners) ?? h : h))
}

/** Una cáscara como malla, con las caras planas enteras. */
export const hullMesh = ({ P, T }: Hull): PolyMesh => new PolyMesh(P, Array.from({ length: T.length / 3 + 1 }, (_, i) => i * 3), T, new Uint16Array(T.length / 3), new Uint16Array(T.length / 3), ["cáscara"])
