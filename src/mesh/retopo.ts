// Una malla nueva, limpia y toda de cuadros, sobre la forma de otra: la que se anima, se subdivide y se edita. Se prepara la de partida (triángulos pequeños, cantos
// y bordes marcados), se le buscan las líneas (flow.ts), se cierra la cuenta (knit.ts), se deja solo con cuadros (quadify.ts) y se asienta sobre la original.

import { type Vec3, v3 } from "../math/vec.ts"
import { Probe } from "../query/probe.ts"
import { type Edges, edgesOf, fieldsOf, neighbours } from "./flow.ts"
import { knit } from "./knit.ts"
import { PolyMesh, cutUp as triangulated } from "./mesh.ts"
import { Quads } from "./quadify.ts"
import { type Gone, deviation, reduce } from "./reduce.ts"
import { refine } from "./refine.ts"

export type RetopoOptions = {
  /** Lado de los cuadros. */
  size: number
  /** Los cantos de más grados que esto se conservan. */
  sharp: number
  /** Caminos por la superficie que las líneas tienen que seguir. */
  guides?: readonly (readonly Vec3[])[]
  /** Simétrica a los dos lados de este eje, por aquí. */
  mirror?: { axis: 0 | 1 | 2; at: number }
}
export type Retopo = { mesh: PolyMesh; /** Vértices de dentro sin cuatro aristas. */ knots: number; /** Caras que no son cuadros. */ odd: number; /** Cuánto se aparta de la de partida. */ gone: Pick<Gone, "max" | "mean"> }

type Soup = { P: Float64Array; T: Int32Array; /** De qué cara de la malla de partida viene cada triángulo. */ of: Int32Array }

/** Los triángulos de un lado del plano. Los que lo cruzan se cortan por él. */
function half({ P, T, of }: Soup, axis: number, at: number, eps: number): Soup {
  const Q = [...P], side = (i: number): number => { const d = Q[i * 3 + axis] - at; return Math.abs(d) < eps ? 0 : d > 0 ? 1 : -1 }, cut = new Map<string, number>(), out: number[] = [], from: number[] = []
  for (let i = 0; i < Q.length / 3; i++) if (!side(i)) Q[i * 3 + axis] = at
  const cross = (a: number, b: number): number => {
    const key = a < b ? `${a},${b}` : `${b},${a}`, had = cut.get(key)
    if (had !== undefined) return had
    const u = (at - Q[a * 3 + axis]) / (Q[b * 3 + axis] - Q[a * 3 + axis]), id = Q.length / 3
    for (let k = 0; k < 3; k++) Q.push(k === axis ? at : Q[a * 3 + k] + (Q[b * 3 + k] - Q[a * 3 + k]) * u)
    cut.set(key, id)
    return id
  }
  for (let t = 0; t < T.length; t += 3) {
    const v = [T[t], T[t + 1], T[t + 2]], s = v.map(side)
    if (s.every((x) => x <= 0)) continue
    const poly: number[] = []
    for (let k = 0; k < 3; k++) {
      const a = v[k], b = v[(k + 1) % 3], sa = s[k], sb = s[(k + 1) % 3]
      if (sa >= 0) poly.push(a)
      if (sa * sb < 0) poly.push(cross(a, b))
    }
    for (let k = 2; k < poly.length; k++) { out.push(poly[0], poly[k - 1], poly[k]); from.push(of[t / 3]) }
  }
  // Solo los vértices que se usan
  const id = new Map<number, number>(), R: number[] = [], U = out.map((v) => { let n = id.get(v); if (n === undefined) { n = id.size; id.set(v, n); R.push(Q[v * 3], Q[v * 3 + 1], Q[v * 3 + 2]) } return n })
  return { P: Float64Array.from(R), T: Int32Array.from(U), of: Int32Array.from(from) }
}

type Marks = { hold: Uint8Array; D: Float64Array; wall: Uint8Array; lines: [number, number][]; open: boolean; edges: Edges }
/** Cantos vivos, bordes y límites entre materiales, y lo que se decide en sus vértices. */
function marks({ P, T, of }: Soup, m: PolyMesh, sharp: number, size: number, flat: { axis: number; at: number } | null): Marks {
  const n = P.length / 3, nt = T.length / 3, F = new Float64Array(nt * 3), edges = edgesOf(n, T), limit = Math.cos((sharp * Math.PI) / 180), lines: [number, number][] = []
  for (let t = 0; t < nt; t++) {
    const a = T[t * 3] * 3, b = T[t * 3 + 1] * 3, c = T[t * 3 + 2] * 3, u = [P[b] - P[a], P[b + 1] - P[a + 1], P[b + 2] - P[a + 2]], v = [P[c] - P[a], P[c + 1] - P[a + 1], P[c + 2] - P[a + 2]], x = u[1] * v[2] - u[2] * v[1], y = u[2] * v[0] - u[0] * v[2], z = u[0] * v[1] - u[1] * v[0], l = Math.hypot(x, y, z) || 1
    F[t * 3] = x / l; F[t * 3 + 1] = y / l; F[t * 3 + 2] = z / l
  }
  let open = false
  for (let e = 0; e < edges.n; e++) {
    const a = edges.a[e], b = edges.b[e], t = (edges.left[e] / 3) | 0, o = edges.right[e] < 0 ? -1 : (edges.right[e] / 3) | 0
    if (o < 0) {
      lines.push([a, b])
      if (!flat || Math.abs(P[a * 3 + flat.axis] - flat.at) + Math.abs(P[b * 3 + flat.axis] - flat.at) > 1e-9) open = true
    } else if (F[t * 3] * F[o * 3] + F[t * 3 + 1] * F[o * 3 + 1] + F[t * 3 + 2] * F[o * 3 + 2] < limit || m.FM[of[t]] !== m.FM[of[o]]) lines.push([a, b])
  }
  // Un canto de cuatro cuadros o menos, suelto, es ruido de la superficie y no un canto
  let next = new Map<number, number[]>()
  const link = (): void => { next = new Map(); for (const [a, b] of lines) (next.set(a, [...(next.get(a) ?? []), b]), next.set(b, [...(next.get(b) ?? []), a])) }
  link()
  const part = new Map<number, number>(), long: number[] = [], len = (a: number, b: number): number => Math.hypot(P[a * 3] - P[b * 3], P[a * 3 + 1] - P[b * 3 + 1], P[a * 3 + 2] - P[b * 3 + 2])
  for (const s of next.keys()) if (!part.has(s)) { const stack = [s], id = long.length; long.push(0); part.set(s, id); while (stack.length) { const v = stack.pop()!; for (const w of next.get(v)!) { long[id] += len(v, w) / 2; if (!part.has(w)) (part.set(w, id), stack.push(w)) } } }
  // Y el que se ramifica o se quiebra a cada paso, también: una rotura, una corteza
  const bends = new Float64Array(long.length)
  for (const [v, to] of next) {
    const [p, q] = to, sharpTurn = to.length !== 2 || ((P[p * 3] - P[v * 3]) * (P[q * 3] - P[v * 3]) + (P[p * 3 + 1] - P[v * 3 + 1]) * (P[q * 3 + 1] - P[v * 3 + 1]) + (P[p * 3 + 2] - P[v * 3 + 2]) * (P[q * 3 + 2] - P[v * 3 + 2])) / (len(v, p) * len(v, q) || 1) > -0.7
    if (sharpTurn) bends[part.get(v)!]++
  }
  const keep = lines.filter(([a]) => { const id = part.get(a)!; return long[id] > 4 * size && bends[id] < 6 + (0.25 * long[id]) / size })
  lines.length = 0
  lines.push(...keep)
  link()
  const hold = new Uint8Array(n), D = new Float64Array(n * 3), wall = new Uint8Array(edges.n), real = new Set(lines.map(([a, b]) => a * n + b))
  for (let e = 0; e < edges.n; e++) if (real.has(edges.a[e] * n + edges.b[e])) wall[e] = 1
  for (const [v, to] of next) {
    const dir = to.map((w) => { const l = len(v, w) || 1; return [0, 1, 2].map((k) => (P[w * 3 + k] - P[v * 3 + k]) / l) })
    const plane = flat && Math.abs(P[v * 3 + flat.axis] - flat.at) < 1e-9 && to.every((w) => Math.abs(P[w * 3 + flat.axis] - flat.at) < 1e-9)
    const straight = to.length === 2 && (plane || dir[0][0] * dir[1][0] + dir[0][1] * dir[1][1] + dir[0][2] * dir[1][2] < -0.8)
    hold[v] = straight ? 1 : 2
    const d = straight ? [0, 1, 2].map((k) => dir[0][k] - dir[1][k]) : dir[0], l = Math.hypot(...d) || 1
    for (let k = 0; k < 3; k++) D[v * 3 + k] = d[k] / l
  }
  return { hold, D, wall, lines, open, edges }
}

/** Los puntos, más lisos: cada uno hacia el medio de sus vecinos unas cuantas veces. Los cantos y los bordes no se mueven. */
function eased({ P, T }: Soup, k: Marks): Float64Array {
  const n = P.length / 3, { at, to } = neighbours(n, T)
  let from = Float64Array.from(P), into = new Float64Array(from.length)
  for (let r = 0; r < 6; r++) {
    for (let i = 0; i < n; i++) {
      const a = at[i], b = at[i + 1], q = i * 3
      if ((k.hold[i] && k.hold[i] !== 3) || a === b) { into[q] = from[q]; into[q + 1] = from[q + 1]; into[q + 2] = from[q + 2]; continue }
      let x = 0, y = 0, z = 0
      for (let e = a; e < b; e++) { const j = to[e] * 3; x += from[j]; y += from[j + 1]; z += from[j + 2] }
      const w = 0.6 / (b - a)
      into[q] = from[q] * 0.4 + x * w; into[q + 1] = from[q + 1] * 0.4 + y * w; into[q + 2] = from[q + 2] * 0.4 + z * w
    }
    ;[from, into] = [into, from]
  }
  return from
}

/** Segmentos en casillas: el punto de ellos más cercano a otro. */
class Lines {
  private readonly cells = new Map<string, number[]>()
  private readonly S: Float64Array
  private readonly side: number
  constructor(S: Float64Array, side: number) {
    this.S = S
    this.side = side
    for (let i = 0; i < S.length; i += 6) {
      const steps = Math.max(1, Math.ceil(Math.hypot(S[i + 3] - S[i], S[i + 4] - S[i + 1], S[i + 5] - S[i + 2]) / side)), had = new Set<string>()
      for (let k = 0; k <= steps; k++) { const u = k / steps, key = [0, 1, 2].map((c) => Math.floor((S[i + c] + (S[i + 3 + c] - S[i + c]) * u) / side)).join(); if (!had.has(key)) { had.add(key); const l = this.cells.get(key); if (l) l.push(i); else this.cells.set(key, [i]) } }
    }
  }
  nearest(x: number, y: number, z: number): Vec3 | null {
    const { S, side } = this, i = Math.floor(x / side), j = Math.floor(y / side), k = Math.floor(z / side)
    let best = Infinity, at: Vec3 | null = null
    for (let r = 1; r <= 3 && !at; r++) for (let a = -r; a <= r; a++) for (let b = -r; b <= r; b++) for (let c = -r; c <= r; c++) for (const s of this.cells.get(`${i + a},${j + b},${k + c}`) ?? []) {
      const dx = S[s + 3] - S[s], dy = S[s + 4] - S[s + 1], dz = S[s + 5] - S[s + 2], u = Math.min(1, Math.max(0, ((x - S[s]) * dx + (y - S[s + 1]) * dy + (z - S[s + 2]) * dz) / (dx * dx + dy * dy + dz * dz || 1)))
      const p: Vec3 = [S[s] + dx * u, S[s + 1] + dy * u, S[s + 2] + dz * u], d = (p[0] - x) ** 2 + (p[1] - y) ** 2 + (p[2] - z) ** 2
      if (d < best) (best = d), (at = p)
    }
    return at
  }
}

const ROUNDS = 18
const thinned = new WeakMap<PolyMesh, PolyMesh>(), probes = new WeakMap<PolyMesh, { probe: Probe; at: Float32Array }>()
export function retopo(m: PolyMesh, o: RetopoOptions): Retopo {
  const { size, mirror } = o, expected = m.area() / (size * size)
  // Con muchos más triángulos de los que hacen falta para leer la forma a ese tamaño, sobran: lo fino se recupera al asentarla sobre la original
  let base = m
  const plenty = Math.max(30_000, 26 * expected)
  if (m.nf > 1.5 * plenty) {
    const had = thinned.get(m)
    // Al repetir con otro lado parecido, la de antes vale
    base = had && had.nf > 0.6 * plenty && had.nf < 2.5 * plenty ? had : reduce([{ mesh: m }], Math.round(plenty))[0].mesh
    thinned.set(m, base)
  }
  const fine = refine(base, size * 0.5, { maxFaces: 4_000_000 }).mesh
  let soup: Soup = { P: Float64Array.from(fine.P), T: Int32Array.from(fine.FV), of: Int32Array.from({ length: fine.nf }, (_, i) => i) }
  if (mirror) soup = half(soup, mirror.axis, mirror.at, size * 0.04)
  const flat = mirror ? { axis: mirror.axis, at: mirror.at } : null, k = marks(soup, fine, o.sharp, size, flat), n = soup.P.length / 3
  if (o.guides?.length) {
    const S: number[] = []
    for (const g of o.guides) for (let i = 1; i < g.length; i++) S.push(...g[i - 1], ...g[i])
    const lines = new Lines(Float64Array.from(S), size)
    for (let v = 0; v < n; v++) if (!k.hold[v]) {
      const x = soup.P[v * 3], y = soup.P[v * 3 + 1], z = soup.P[v * 3 + 2], p = lines.nearest(x, y, z)
      if (!p || Math.hypot(p[0] - x, p[1] - y, p[2] - z) > 0.8 * size) continue
      const q = lines.nearest(p[0] + 1e-3 * size, p[1] + 1e-3 * size, p[2] + 1e-3 * size)!, w = lines.nearest(p[0] - 1e-3 * size, p[1] - 1e-3 * size, p[2] - 1e-3 * size)!, d = v3.sub(q, w), l = Math.hypot(...d)
      if (l > 1e-12) { k.hold[v] = 3; for (let c = 0; c < 3; c++) k.D[v * 3 + c] = d[c] / l }
    }
  }
  // Las líneas se buscan sobre la forma sin su rugosidad: una arruga más fina que un cuadro solo las enreda
  const calm = eased(soup, k), open = k.open || !!mirror
  // Tres maneras de buscar las líneas, y ninguna gana siempre: se hacen todas y vale la que deja menos nudos siguiendo la forma, sin apartarse de ella ni perder cuadros
  const tries = (["form", "calm", "near"] as const).map((how) => {
    const fields = Object.assign(fieldsOf(calm, soup.T, size, k.hold, k.D, how), { wall: k.wall, edges: k.edges }), w = knit(fields, soup.T, size, open), corner = new Uint8Array(w.P.length / 3), rim = new Uint8Array(w.P.length / 3)
    w.from.forEach((list, v) => { for (const i of list) { if (k.hold[i] === 2) { corner[v] = 1; for (let c = 0; c < 3; c++) w.P[v * 3 + c] = soup.P[i * 3 + c] } else if (k.hold[i] === 1) rim[v] = 1 } })
    const line = (v: number): boolean => corner[v] === 1 || rim[v] === 1, quads = new Quads(w.P, w.N, w.faces, { fixed: line, wall: (a, b) => line(a) && line(b) })
    quads.pair()
    quads.turn()
    settleDown(quads, m, soup, k.lines, corner, rim, size, flat)
    const made = finish(quads, m, corner, rim, mirror ?? null), gone = made.mesh.nf ? deviation(made.mesh, m, undefined, 3000) : { max: Infinity, mean: Infinity }
    return { ...made, gone, score: made.knots + 4 * made.odd + expected * (0.03 * (1 - (fields.along ?? 1)) + 4 * Math.max(0, Math.abs(Math.log(Math.max(1, made.mesh.nf) / expected)) - 0.25) + 0.5 * Math.max(0, gone.max / size - 0.4) + 2 * (gone.mean / size)) }
  })
  return tries.reduce((a, b) => (b.score < a.score ? b : a))
}

/** Los vértices se reparten por la superficie, y los de los cantos por su canto. */
function settleDown(q: Quads, m: PolyMesh, soup: Soup, lines: [number, number][], corner: Uint8Array, rim: Uint8Array, size: number, flat: { axis: number; at: number } | null): void {
  const { P, N } = q, near: number[][] = q.of.map(() => []), nv = q.of.length
  for (const f of q.faces) if (f) f.forEach((a, i) => { const b = f[(i + 1) % f.length]; near[a].push(b); near[b].push(a) })
  near.forEach((l, i) => (near[i] = [...new Set(l)]))
  const S = new Float64Array(lines.length * 6)
  lines.forEach(([a, b], i) => { for (let c = 0; c < 3; c++) (S[i * 6 + c] = soup.P[a * 3 + c]), (S[i * 6 + 3 + c] = soup.P[b * 3 + c]) })
  const rail = new Lines(S, size)
  let on = probes.get(m)
  if (!on) {
    const tri = triangulated(m), at = new Float32Array(tri.length * 3)
    for (let i = 0; i < tri.length; i++) for (let c = 0; c < 3; c++) at[i * 3 + c] = m.P[tri[i] * 3 + c]
    probes.set(m, (on = { at, probe: new Probe(at, new Float32Array(at.length)) }))
  }
  const { at, probe } = on, used: number[] = []
  for (let v = 0; v < nv; v++) if (near[v].length) used.push(v)
  const loose = used.filter((v) => !corner[v] && !rim[v]), Q = new Float64Array(loose.length * 3)
  const land = (): void => {
    loose.forEach((v, i) => { for (let c = 0; c < 3; c++) Q[i * 3 + c] = P[v * 3 + c] })
    const got = probe.nearestMany(Q)
    loose.forEach((v, i) => {
      const t = got.tri[i] * 9, u = got.at[i * 3], w = got.at[i * 3 + 1]
      if (t < 0) return
      const e = [0, 1, 2].map((c) => at[t + 3 + c] - at[t + c]), g = [0, 1, 2].map((c) => at[t + 6 + c] - at[t + c]), x = e[1] * g[2] - e[2] * g[1], y = e[2] * g[0] - e[0] * g[2], z = e[0] * g[1] - e[1] * g[0], l = Math.hypot(x, y, z)
      for (let c = 0; c < 3; c++) P[v * 3 + c] = at[t + c] + e[c] * u + g[c] * w
      if (l > 0 && x * N[v * 3] + y * N[v * 3 + 1] + z * N[v * 3 + 2] > 0) { const a = 0.5; let s = 0; const d = [x / l, y / l, z / l]; for (let c = 0; c < 3; c++) s += (N[v * 3 + c] = N[v * 3 + c] * (1 - a) + d[c] * a) ** 2; s = Math.sqrt(s) || 1; for (let c = 0; c < 3; c++) N[v * 3 + c] /= s }
    })
  }
  land()
  for (let r = 0; r < ROUNDS; r++) {
    for (const v of used) {
      if (corner[v]) continue
      const k = v * 3, friends = rim[v] ? near[v].filter((b) => corner[b] || rim[b]) : near[v]
      if (rim[v] && friends.length !== 2) { if (r === 0) { const p = rail.nearest(P[k], P[k + 1], P[k + 2]); if (p) for (let c = 0; c < 3; c++) P[k + c] = p[c] } continue }
      let x = 0, y = 0, z = 0
      for (const b of friends) (x += P[b * 3]), (y += P[b * 3 + 1]), (z += P[b * 3 + 2])
      x = (x / friends.length - P[k]) * 0.6; y = (y / friends.length - P[k + 1]) * 0.6; z = (z / friends.length - P[k + 2]) * 0.6
      if (rim[v]) { const p = rail.nearest(P[k] + x, P[k + 1] + y, P[k + 2] + z); if (p) for (let c = 0; c < 3; c++) P[k + c] = p[c]; continue }
      const h = x * N[k] + y * N[k + 1] + z * N[k + 2]
      P[k] += x - N[k] * h; P[k + 1] += y - N[k + 1] * h; P[k + 2] += z - N[k + 2] * h
    }
    if (r % 4 === 3 || r === ROUNDS - 1) land()
  }
  if (flat) for (const v of used) if (Math.abs(P[v * 3 + flat.axis] - flat.at) < 1e-7) P[v * 3 + flat.axis] = flat.at
}

/** De los cuadros a una malla, con la región y el material de lo que tenga debajo cada cara. */
function finish(q: Quads, m: PolyMesh, corner: Uint8Array, rim: Uint8Array, mirror: { axis: 0 | 1 | 2; at: number } | null): Omit<Retopo, "gone"> {
  const { P } = q, id = new Int32Array(P.length / 3).fill(-1), twin = new Int32Array(P.length / 3).fill(-1), out: number[] = [], FO = [0], FV: number[] = [], put = (v: number): number => { if (id[v] < 0) { id[v] = out.length / 3; out.push(P[v * 3], P[v * 3 + 1], P[v * 3 + 2]) } return id[v] }
  const faces = q.faces.filter((f): f is number[] => !!f)
  for (const f of faces) { for (const v of f) FV.push(put(v)); FO.push(FV.length) }
  if (mirror) for (const f of faces) {
    const other = f.map((v) => {
      if (P[v * 3 + mirror.axis] === mirror.at) return put(v)
      if (twin[v] < 0) { twin[v] = out.length / 3; for (let c = 0; c < 3; c++) out.push(c === mirror.axis ? 2 * mirror.at - P[v * 3 + c] : P[v * 3 + c]) }
      return twin[v]
    })
    FV.push(...other.reverse())
    FO.push(FV.length)
  }
  const nf = FO.length - 1, FR = new Uint16Array(nf), FM = new Uint16Array(nf)
  if (m.regions.length > 1 || m.FM.some((x) => x !== m.FM[0])) {
    const tri: number[] = [], of: number[] = [], cut = triangulated(m)
    let t = 0
    for (let f = 0; f < m.nf; f++) for (let k = 2; k < m.FO[f + 1] - m.FO[f]; k++, t++) { of.push(f); for (let c = 0; c < 3; c++) tri.push(m.P[cut[t * 3] * 3 + c]); for (const e of [1, 2]) for (let c = 0; c < 3; c++) tri.push(m.P[cut[t * 3 + e] * 3 + c]) }
    const at = Float32Array.from(tri), probe = new Probe(at, new Float32Array(at.length)), C = new Float64Array(nf * 3)
    for (let f = 0; f < nf; f++) { const s = FO[f + 1] - FO[f]; for (let k = FO[f]; k < FO[f + 1]; k++) for (let c = 0; c < 3; c++) C[f * 3 + c] += out[FV[k] * 3 + c] / s }
    const got = probe.nearestMany(C)
    for (let f = 0; f < nf; f++) if (got.tri[f] >= 0) { FR[f] = m.FR[of[got.tri[f]]]; FM[f] = m.FM[of[got.tri[f]]] }
  } else if (m.nf) FM.fill(m.FM[0])
  const mesh = new PolyMesh(out, FO, FV, FR, FM, m.regions), degree = new Int32Array(mesh.nv), line = new Uint8Array(mesh.nv)
  for (const v of FV) degree[v]++
  for (let v = 0; v < id.length; v++) if (corner[v] || rim[v]) { if (id[v] >= 0) line[id[v]] = 1; if (twin[v] >= 0) line[twin[v]] = 1 }
  let knots = 0, odd = 0
  for (let v = 0; v < mesh.nv; v++) if (!line[v] && degree[v] !== 4) knots++
  for (let f = 0; f < nf; f++) if (FO[f + 1] - FO[f] !== 4) odd++
  return { mesh, knots, odd }
}
