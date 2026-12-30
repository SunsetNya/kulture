// Marcar un dibujo en una superficie: el contorno se proyecta sobre ella y corta sus caras por ahí, así que lo de dentro queda como una región
// que se puede hundir, sacar o pintar. Es la cuchilla de quien no tiene ratón. Vale en superficies curvas y con dibujos con agujeros, de frente o
// enrollados en algo redondo.
//
// Todo se decide en el plano del dibujo. Cada cruce del contorno con una arista se calcula una vez y lo comparten sus dos caras; dentro de una
// cara, el contorno que la cruza y el trozo de borde que queda a cada lado cierran los polígonos nuevos. Nada se abre.

import { type Mat4, type Vec3, m4, hypot, hypot2 } from "../math/vec.ts"
import { collapse } from "./cleanup.ts"
import { type FaceMask, evenNormals } from "./edit.ts"
import { MeshBuilder, type PolyMesh, triangulateFace } from "./mesh.ts"
import { type P2, type Region, area2 } from "./outline.ts"
import { fillRim } from "./planar.ts"
import { creased, uncreased, warped } from "./warp.ts"
import { lazily } from "../core/lazy.ts"

const fine = lazily(import.meta.url)<typeof import("./fine.ts")>("./fine.ts")

/** Dónde va un dibujo. */
export type Stamp = {
  /** Del espacio de la malla al del dibujo: X a la derecha, Y arriba y Z hacia quien lo mira. */
  readonly to: Mat4
  /** Si se enrolla: el radio, alrededor de un eje paralelo a su Y que pasa a esa distancia por detrás. */
  readonly radius?: number
}
export type Imprinted = {
  mesh: PolyMesh
  /** Qué caras quedan dentro del dibujo. */
  inside: FaceMask
  /** De qué cara sale cada una. */
  from: number[]
  /** Qué parte del dibujo ha caído en la superficie, de 0 a 1 (si la atraviesa, la suma de las dos caras). */
  covered: number
  /** Caras por las que pasa y que no se han podido partir. */
  failed: number
  /** Otra malla con las mismas caras que la de partida, cortada por los mismos sitios. */
  like(other: PolyMesh): PolyMesh
  /**
   * Hacia dónde sale o se hunde cada vértice (un metro, medido desde su cara). Dentro de una faceta cambia poco a poco, de lo que diga una de sus esquinas a
   * lo que diga otra: así su fondo queda plano y paralelo, y por muy pegado que pase el dibujo a la línea entre dos facetas, nada se cruza.
   */
  ways(): Float64Array
}

/** Los tramos del contorno, por casillas, para encontrar rápido los que pasan cerca de una arista. */
class Lines {
  readonly loops: readonly P2[][]
  /** Tramo i: de qué contorno y qué lado suyo es. */
  readonly of: { loop: number; k: number; a: P2; b: P2 }[] = []
  readonly min: P2 = [Infinity, Infinity]
  readonly max: P2 = [-Infinity, -Infinity]
  private readonly cells = new Map<number, number[]>()
  private readonly n: number
  private readonly step: P2
  constructor(loops: readonly P2[][]) {
    this.loops = loops
    loops.forEach((l, loop) => l.forEach((a, k) => {
      this.of.push({ loop, k, a, b: l[(k + 1) % l.length] })
      for (const i of [0, 1]) {
        this.min[i] = Math.min(this.min[i], a[i])
        this.max[i] = Math.max(this.max[i], a[i])
      }
    }))
    this.n = Math.max(1, Math.min(256, Math.ceil(Math.sqrt(this.of.length))))
    this.step = [(this.max[0] - this.min[0]) / this.n || 1, (this.max[1] - this.min[1]) / this.n || 1]
    this.of.forEach(({ a, b }, i) => this.each(a, b, (c) => {
      const at = this.cells.get(c)
      if (at) at.push(i)
      else this.cells.set(c, [i])
    }))
  }
  private each(a: P2, b: P2, fn: (cell: number) => void): void {
    const cell = (v: number, k: 0 | 1): number => Math.max(0, Math.min(this.n - 1, Math.floor((v - this.min[k]) / this.step[k])))
    const x0 = cell(Math.min(a[0], b[0]), 0), x1 = cell(Math.max(a[0], b[0]), 0), y0 = cell(Math.min(a[1], b[1]), 1), y1 = cell(Math.max(a[1], b[1]), 1)
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) fn(y * this.n + x)
  }
  /** Los tramos que pueden tocar lo que va de `a` a `b`. */
  near(a: P2, b: P2): Set<number> {
    const out = new Set<number>()
    if (Math.max(a[0], b[0]) >= this.min[0] && Math.min(a[0], b[0]) <= this.max[0] && Math.max(a[1], b[1]) >= this.min[1] && Math.min(a[1], b[1]) <= this.max[1]) this.each(a, b, (c) => { for (const i of this.cells.get(c) ?? []) out.add(i) })
    return out
  }
  /** Qué casillas de un cuadro de n × n que lo abarca toca el dibujo: su interior y su borde. */
  cover(n: number): Uint8Array {
    const out = new Uint8Array(n * n), kx = n / (this.max[0] - this.min[0] || 1), ky = n / (this.max[1] - this.min[1] || 1), put = (x: number, y: number): void => { out[Math.min(n - 1, Math.max(0, Math.floor(y))) * n + Math.min(n - 1, Math.max(0, Math.floor(x)))] = 1 }
    const rows: number[][] = Array.from({ length: n }, () => [])
    for (const { a, b } of this.of) {
      const x0 = (a[0] - this.min[0]) * kx, y0 = (a[1] - this.min[1]) * ky, x1 = (b[0] - this.min[0]) * kx, y1 = (b[1] - this.min[1]) * ky, steps = Math.ceil(2 * Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0))) + 1
      for (let i = 0; i <= steps; i++) put(x0 + ((x1 - x0) * i) / steps, y0 + ((y1 - y0) * i) / steps)
      for (let y = Math.max(0, Math.ceil(Math.min(y0, y1) - 0.5)); y < n && y + 0.5 < Math.max(y0, y1); y++) rows[y].push(x0 + ((x1 - x0) * (y + 0.5 - y0)) / (y1 - y0))
    }
    rows.forEach((xs, y) => {
      xs.sort((p, q) => p - q)
      for (let i = 0; i + 1 < xs.length; i += 2) for (let x = Math.max(0, Math.ceil(xs[i] - 0.5)); x < n && x + 0.5 <= xs[i + 1]; x++) out[y * n + x] = 1
    })
    return out
  }
  /** ¿Está dentro del dibujo? */
  has(p: P2): boolean {
    if (p[0] < this.min[0] || p[0] > this.max[0] || p[1] < this.min[1] || p[1] > this.max[1]) return false
    let k = false
    for (const i of this.near(p, [this.max[0], p[1]])) if (beyond(p, this.of[i].a, this.of[i].b)) k = !k
    return k
  }
}
/** ¿Corta el lado a-b lo que sale de `p` hacia la derecha? */
const beyond = (p: P2, a: P2, b: P2): boolean => a[1] > p[1] !== b[1] > p[1] && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]
const within = (p: P2, r: readonly P2[]): boolean => {
  let k = false
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) if (beyond(p, r[i], r[j])) k = !k
  return k
}
const cross = (a: P2, b: P2, c: P2): number => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])

/**
 * Marca un dibujo en una malla; lo de dentro queda en la región `tag`. Donde hay varias caras una detrás de otra, en la más cercana al plano del
 * dibujo. `through`: en todas, también en las que miran hacia el otro lado. `only`: solo en estas caras.
 */
export function imprint(m: PolyMesh, regions: readonly Region[], stamp: Stamp, o: Asked): Imprinted {
  // Una cara alabeada son en realidad dos triángulos que doblan: el dibujo se corta en cada uno, y así todo queda en la superficie que se ve
  const bent: number[] = []
  const flat = marked(m, regions, stamp, o, (f) => (warped(m, f) ? (bent.push(f), true) : false))
  if (!bent.length) return flat
  const turn = new Set(bent), { mesh, home } = creased(m, turn), r = marked(mesh, regions, stamp, { ...o, only: o.only && Uint8Array.from(home, (f) => o.only![f]) }), back = r.from.map((f) => home[f])
  const { mesh: joined, of } = uncreased(m, r.mesh, back, turn, (f, g) => r.inside[f] === r.inside[g])
  if (!of) return { ...r, from: back }
  return { ...r, mesh: joined, from: Array.from(of, (f) => back[f]), inside: Uint8Array.from(of, (f) => r.inside[f]), like: (other) => joined.withPositions(r.like(other).P) }
}

type Asked = { tag: string; through?: boolean; only?: FaceMask }
/** Lo mismo, dando por buenas las caras como están. `ask`: se le pregunta por cada cara que se va a cortar; si dice que sí a alguna, no se corta nada. */
function marked(m: PolyMesh, regions: readonly Region[], stamp: Stamp, o: Asked, ask?: (f: number) => boolean): Imprinted {
  const R = stamp.radius ?? 0, over = m4.det3(stamp.to) < 0, size = Math.max(...regions.flatMap((r) => r.outer).map(([x, y]) => Math.max(Math.abs(x), Math.abs(y))))
  // Un pelo girado y movido: así ningún punto del dibujo cae justo en una arista, ni un lado encima de otro. Las astillas que salen de ahí se
  // cierran al final
  const c = Math.cos(1.3e-7), s = Math.sin(1.3e-7), nudge = ([x, y]: P2): P2 => [x * c - y * s + size * 0.7e-7, x * s + y * c + size * 1.1e-7]
  const lines = new Lines(regions.flatMap((r) => [r.outer, ...r.holes]).map((l) => l.map(nudge)))
  /** La malla vista desde el dibujo; enrollado, desplegada. */
  const Q = new Float64Array(m.nv * 3), M = stamp.to
  for (let i = 0; i < Q.length; i += 3) {
    const a = m.P[i], b = m.P[i + 1], c = m.P[i + 2], x = M[0] * a + M[4] * b + M[8] * c + M[12], z = M[2] * a + M[6] * b + M[10] * c + M[14]
    Q[i] = R ? R * Math.atan2(x, z + R) : x
    Q[i + 1] = M[1] * a + M[5] * b + M[9] * c + M[13]
    Q[i + 2] = R ? hypot2(x, z + R) - R : z
  }

  // Qué caras se cortan: las que miran al dibujo (o le dan la espalda, si lo atraviesa) y le caen debajo. `turn`: cómo se recorren vistas desde él
  const turn = new Int8Array(m.nf)
  for (let f = 0; f < m.nf; f++) {
    if (o.only && !o.only[f]) continue
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, nx = 0, ny = 0, nz = 0
    for (let k = m.FO[f]; k < m.FO[f + 1]; k++) {
      const a = m.FV[k] * 3, b = m.FV[k + 1 < m.FO[f + 1] ? k + 1 : m.FO[f]] * 3, ax = Q[a], ay = Q[a + 1], az = Q[a + 2], bx = Q[b], by = Q[b + 1], bz = Q[b + 2]
      x0 = Math.min(x0, ax)
      x1 = Math.max(x1, ax)
      y0 = Math.min(y0, ay)
      y1 = Math.max(y1, ay)
      nx += (ay - by) * (az + bz)
      ny += (az - bz) * (ax + bx)
      nz += (ax - bx) * (ay + by)
    }
    // Enrollado, lo de detrás se despliega partido por la mitad: por ahí no pasa ningún dibujo
    if (R && x1 - x0 > Math.PI * R) continue
    const tilt = nz / (hypot(nx, ny, nz) || 1)
    if (Math.abs(tilt) < 0.02 || (tilt < 0 !== over && !o.through)) continue
    if (x1 >= lines.min[0] && x0 <= lines.max[0] && y1 >= lines.min[1] && y0 <= lines.max[1]) turn[f] = tilt > 0 ? 1 : -1
  }
  if (!o.through) layer(m, Q, turn, lines)
  if (ask) {
    let any = false
    for (let f = 0; f < m.nf; f++) if (turn[f] && ask(f)) any = true
    if (any) return null as never
  }

  // Cada vértice nuevo es una mezcla de los de antes: con ella se corta igual cualquier otra malla con las mismas caras
  type Mix = { of: readonly number[]; w: readonly number[] }
  const mixes: Mix[] = [], owner: number[] = [], at: P2[] = [], out = new MeshBuilder()
  for (let v = 0; v < m.nv; v++) at.push([Q[v * 3], Q[v * 3 + 1]])
  const mixed = (P: ArrayLike<number>, { of, w }: Mix): Vec3 => [0, 1, 2].map((k) => of.reduce((sum, v, i) => sum + P[v * 3 + k] * w[i], 0)) as Vec3
  const add = (mix: Mix, q: P2, f: number): number => {
    mixes.push(mix)
    owner.push(f)
    at.push(q)
    return out.vertex(mixed(m.P, mix))
  }
  out.appendVertices(m)

  type Hit = { t: number; id: number; line: number; u: number }
  const cuts = new Map<number, Hit[]>(), none: Hit[] = [], crossed = new Uint8Array(m.nv)
  /** Los cruces de una arista con el contorno, de su vértice menor al mayor. */
  const cut = (a: number, b: number, f: number): void => {
    const key = m.edgeKey(a, b)
    if (cuts.has(key)) return
    const [i, j] = a < b ? [a, b] : [b, a], p = at[i], q = at[j], found: Hit[] = []
    for (const line of lines.near(p, q)) {
      const { a: x, b: y } = lines.of[line], d1 = cross(x, y, p), d2 = cross(x, y, q), d3 = cross(p, q, x), d4 = cross(p, q, y)
      if (d1 > 0 !== d2 > 0 && d3 > 0 !== d4 > 0) found.push({ t: d1 / (d1 - d2), id: -1, line, u: d3 / (d3 - d4) })
    }
    found.sort((x, y) => x.t - y.t)
    for (const h of found) h.id = add({ of: [i, j], w: [1 - h.t, h.t] }, [p[0] + (q[0] - p[0]) * h.t, p[1] + (q[1] - p[1]) * h.t], f)
    cuts.set(key, found)
    if (found.length) crossed[a] = crossed[b] = 1
  }
  for (let f = 0; f < m.nf; f++) if (turn[f]) for (let k = m.FO[f]; k < m.FO[f + 1]; k++) cut(m.FV[k], m.FV[k + 1 < m.FO[f + 1] ? k + 1 : m.FO[f]], f)

  /** Qué vértices caen dentro del dibujo: se mira uno y, de una punta de arista a la otra, cambia si la cruza un número impar de veces. */
  const inside = new Int8Array(m.nv).fill(-1), tag: boolean[] = [], from: number[] = []
  let area = 0, failed = 0
  const face = (loop: readonly number[], f: number, marked: boolean): void => {
    out.face([...loop], marked ? o.tag : m.regionOf(f), m.FM[f])
    tag.push(marked)
    from.push(f)
    if (marked) area += Math.abs(area2(loop.map((v) => at[v])))
  }
  /** ¿Puede tener una arista cortada, aunque el dibujo no la pise? */
  const beside = (f: number): boolean => { for (let k = m.FO[f]; k < m.FO[f + 1]; k++) if (crossed[m.FV[k]]) return true; return false }
  for (let f = 0; f < m.nf; f++) {
    // Casi todas: ni las pisa el dibujo ni las corta por un lado
    if (!turn[f] && !beside(f)) {
      out.keepFace(m, f)
      tag.push(false)
      from.push(f)
      continue
    }
    const verts = m.face(f), n = verts.length, on = verts.map((a, i) => cuts.get(m.edgeKey(a, verts[(i + 1) % n])) ?? none)
    if (turn[f]) {
      let first = verts.findIndex((v) => inside[v] >= 0)
      if (first < 0) inside[verts[(first = 0)]] = +lines.has(at[verts[0]])
      for (let c = 0, i = first; c < n - 1; c++, i = (i + 1) % n) if (inside[verts[(i + 1) % n]] < 0) inside[verts[(i + 1) % n]] = inside[verts[i]] ^ (on[i].length & 1)
    }
    // El borde con los cruces puestos (también los de una vecina que sí se corta), y de cada trozo, si va por dentro del dibujo
    const loop: number[] = [], within1: boolean[] = [], mine: Hit[] = []
    verts.forEach((a, i) => {
      const hits = a < verts[(i + 1) % n] ? on[i] : on[i].toReversed()
      let now = inside[a] === 1
      loop.push(a)
      within1.push(now)
      for (const h of hits) {
        loop.push(h.id)
        within1.push((now = !now))
        mine.push(h)
      }
    })
    if (!turn[f]) {
      face(loop, f, false)
      continue
    }
    const poly = verts.map((v) => at[v]), pieces: number[][] = [], spots = new Map<string, number>(), tris: number[] = []
    triangulateFace(m, f, tris)
    /** Un punto del dibujo, puesto en la cara, en el triángulo suyo en el que cae: en una alabeada, justo en la superficie que se ve. */
    const spot = (l: number, k: number): number => {
      const key = `${l},${k}`
      let id = spots.get(key)
      if (id === undefined) spots.set(key, (id = add(within3(tris, at, lines.loops[l][k]), lines.loops[l][k], f)))
      return id
    }
    // Los trozos del contorno que quedan dentro de esta cara, en el sentido en que se dibujó
    const byLoop = new Map<number, { s: number; id: number }[]>()
    for (const h of mine) {
      const { loop: l, k } = lines.of[h.line], list = byLoop.get(l)
      if (list) list.push({ s: k + h.u, id: h.id })
      else byLoop.set(l, [{ s: k + h.u, id: h.id }])
    }
    lines.loops.forEach((l, i) => {
      const hits = byLoop.get(i)?.sort((a, b) => a.s - b.s)
      if (!hits) {
        // Sin cruces, o está entero dentro de la cara o no la toca
        if (within(l[0], poly)) pieces.push([...l.map((_, k) => spot(i, k)), spot(i, 0)])
        return
      }
      hits.forEach((h, j) => {
        const next = hits[(j + 1) % hits.length], stop = next.s > h.s ? next.s : next.s + l.length, half = (h.s + stop) / 2, k = Math.floor(half) % l.length, t = half - Math.floor(half), a = l[k], b = l[(k + 1) % l.length]
        if (!within([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t], poly)) return
        const ids = [h.id]
        for (let q = Math.floor(h.s) + 1; q < stop; q++) ids.push(spot(i, q % l.length))
        pieces.push([...ids, next.id])
      })
    })
    if (!pieces.length) {
      face(loop, f, within1[0])
      continue
    }
    // Lo de dentro y lo de fuera: cada uno, su parte del borde y el contorno, que uno recorre al derecho y otro al revés
    type Sides = (readonly [number, number])[]
    const flip = (e: Sides): Sides => e.map(([a, b]) => [b, a]), back = turn[f] < 0
    const edge: Sides = loop.map((a, i) => [a, loop[(i + 1) % loop.length]]), rim = back ? flip(edge) : edge, line: Sides = pieces.flatMap((p) => p.slice(1).map((b, i) => [p[i], b] as const))
    const made = [true, false].map((want) => fillRim([...rim.filter((_, i) => within1[i] === want), ...(want ? line : flip(line))], (id) => at[id]))
    if (made.some((p) => !p)) {
      failed++
      face(loop, f, false)
      continue
    }
    made.forEach((polys, i) => { for (const p of polys!) face(back ? p.toReversed() : p, f, !i) })
  }
  // Las astillas miden, en la cara más inclinada que se corta, unas cincuenta veces lo que se ha movido el dibujo
  const raw = out.build(), shut = collapse(raw, size * 2e-5, m.nv), mesh = shut?.mesh ?? raw, marks = new Uint8Array(mesh.nf)
  for (let f = 0; f < marks.length; f++) if (tag[shut ? shut.faces[f] : f]) marks[f] = 1
  const origin = shut ? shut.faces.map((f) => from[f]) : from
  return {
    mesh, failed, from: origin, inside: marks,
    ways: () => outward(m, mesh, marks, origin, (v) => { const w = shut ? shut.verts[v] : v; return w < m.nv ? { of: [w], w: [1] } : { ...mixes[w - m.nv], f: owner[w - m.nv] } }),
    covered: area / regions.reduce((sum, r) => sum + area2(r.outer) + r.holes.reduce((a, h) => a + area2(h), 0), 0),
    like(other) {
      const P = [...other.P, ...mixes.flatMap((x) => mixed(other.P, x))]
      return mesh.withPositions(shut ? shut.verts.flatMap((v) => [P[v * 3], P[v * 3 + 1], P[v * 3 + 2]]) : P)
    },
  }
}

/** Con qué parte de cada esquina de un triángulo se llega a un punto: del triángulo que lo tiene dentro o, por un pelo, del que menos se aparta. */
function within3(tris: readonly number[], at: readonly P2[], p: P2): { of: number[]; w: number[] } {
  let best = -Infinity, of = [tris[0], tris[1], tris[2]], w = [1, 0, 0]
  for (let i = 0; i < tris.length && best < 0; i += 3) {
    const a = at[tris[i]], b = at[tris[i + 1]], c = at[tris[i + 2]], area = cross(a, b, c)
    if (!area) continue
    const u = cross(b, c, p) / area, v = cross(c, a, p) / area, least = Math.min(u, v, 1 - u - v)
    if (least > best) { best = least; of = [tris[i], tris[i + 1], tris[i + 2]]; w = [u, v, 1 - u - v] }
  }
  return { of, w }
}

/** Las aristas más dobladas que esto son un canto: a cada lado, la superficie sale por su cuenta. */
const CREASE = Math.cos((40 * Math.PI) / 180)
/** Hacia dónde sale cada vértice de lo marcado, sacado de las esquinas de la cara en la que cayó. */
function outward(m: PolyMesh, mesh: PolyMesh, inside: FaceMask, from: readonly number[], source: (v: number) => { of: readonly number[]; w: readonly number[]; f?: number }): Float64Array {
  const near = new Uint8Array(m.nf), touched = new Uint8Array(m.nv), out = new Float64Array(mesh.nv * 3), home = new Int32Array(mesh.nv).fill(-1), many = new Uint8Array(mesh.nv)
  for (let f = 0; f < mesh.nf; f++) if (inside[f]) for (let k = m.FO[from[f]]; k < m.FO[from[f] + 1]; k++) touched[m.FV[k]] = 1
  for (let f = 0; f < m.nf; f++) for (let k = m.FO[f]; !near[f] && k < m.FO[f + 1]; k++) if (touched[m.FV[k]]) near[f] = 1
  // Separadas por los cantos, las caras de un vértice que miran hacia sitios muy distintos no se mezclan
  const edges = m.edges(), N = m.faceNormals(), keen = new Set<number>()
  for (let f = 0; f < m.nf; f++) if (near[f]) for (let k = m.FO[f]; k < m.FO[f + 1]; k++) { const key = m.edgeKey(m.FV[k], m.FV[k + 1 < m.FO[f + 1] ? k + 1 : m.FO[f]]), g = edges.get(key)!; if (g.length !== 2 || N[g[0] * 3] * N[g[1] * 3] + N[g[0] * 3 + 1] * N[g[1] * 3 + 1] + N[g[0] * 3 + 2] * N[g[1] * 3 + 2] < CREASE) keen.add(key) }
  const apart = fine().rip(m, keen).mesh, E = evenNormals(apart, near), own = (f: number, v: number): number => { for (let k = m.FO[f]; k < m.FO[f + 1]; k++) if (m.FV[k] === v) return apart.FV[k] * 3; return stray(v) }
  // Donde el dibujo pasa de una cara a otra, un punto puede salir de una que no es la suya: vale la esquina de cualquiera de las de cerca
  let corner: Map<number, number> | null = null
  const stray = (v: number): number => {
    if (!corner) { corner = new Map(); for (let f = 0; f < m.nf; f++) if (near[f]) for (let k = m.FO[f]; k < m.FO[f + 1]; k++) if (!corner.has(m.FV[k])) corner.set(m.FV[k], apart.FV[k] * 3) }
    return corner.get(v) ?? apart.FV[m.FO[home[0] < 0 ? 0 : home[0]]] * 3
  }
  for (let f = 0; f < mesh.nf; f++) if (inside[f]) for (let k = mesh.FO[f]; k < mesh.FO[f + 1]; k++) {
    const v = mesh.FV[k], g = from[f]
    if (home[v] >= 0 && home[v] !== g) many[v] = 1
    home[v] = g
  }
  // Donde el dibujo pasa por encima de un canto, lo que valga para las dos caras a la vez
  let bent: Float64Array | null = null
  for (let v = 0; v < mesh.nv; v++) {
    if (home[v] < 0) continue
    const { of, w } = source(v), D = (f: number): Vec3 => of.reduce((s, u, i) => { const o = own(f, u); return [s[0] + E[o] * w[i], s[1] + E[o + 1] * w[i], s[2] + E[o + 2] * w[i]] as Vec3 }, [0, 0, 0] as Vec3), d = D(home[v])
    if (many[v] && of.length < 3) {
      const all = new Set<number>()
      for (const u of of) for (let k = 0, l = around(mesh, inside, from, v); k < l.length; k++) if (m.face(l[k]).includes(u)) all.add(own(l[k], u))
      if (all.size > of.length) { bent ??= evenNormals(mesh, inside); d[0] = bent[v * 3]; d[1] = bent[v * 3 + 1]; d[2] = bent[v * 3 + 2] }
    }
    out.set(d, v * 3)
  }
  return out
}
/** De qué caras de antes salen las marcadas de un vértice. */
const fans = new WeakMap<PolyMesh, [Uint32Array, Uint32Array]>()
function around(mesh: PolyMesh, inside: FaceMask, from: readonly number[], v: number): number[] {
  let t = fans.get(mesh)
  if (!t) fans.set(mesh, (t = mesh.vertexFaces()))
  return [...new Set([...t[1].subarray(t[0][v], t[0][v + 1])].filter((f) => inside[f]).map((f) => from[f]))]
}

/** Quita de las caras que se van a cortar las que, donde cae el dibujo, tienen otra más cerca de su plano: la fachada, al marcar la pared del fondo. */
function layer(m: PolyMesh, Q: Float64Array, turn: Int8Array, lines: Lines): void {
  const all: number[] = [], spot = (v: number): Vec3 => [Q[v * 3], Q[v * 3 + 1], Q[v * 3 + 2]]
  for (let f = 0; f < turn.length; f++) if (turn[f]) all.push(f)
  if (all.length < 2) return
  // Un mapa de lo que hay bajo el dibujo: en cada casilla, a cuánto queda de su plano lo más cercano
  const n = 192, { min, max } = lines, kx = n / (max[0] - min[0] || 1), ky = n / (max[1] - min[1] || 1), near = new Float64Array(n * n).fill(Infinity), mine = lines.cover(n)
  const at = (x: number, y: number): number => Math.min(n - 1, Math.max(0, Math.floor((y - min[1]) * ky))) * n + Math.min(n - 1, Math.max(0, Math.floor((x - min[0]) * kx)))
  let low = Infinity, top = -Infinity
  for (const f of all) for (const v of m.face(f)) {
    low = Math.min(low, Q[v * 3 + 2])
    top = Math.max(top, Q[v * 3 + 2])
  }
  const tol = Math.max(1e-6, (top - low) * 0.01), tris: number[] = []
  /** Las casillas del dibujo cuyo centro tapa una cara, con su distancia al plano. */
  const cells = (f: number, fn: (cell: number, z: number) => void): void => {
    tris.length = 0
    triangulateFace(m, f, tris)
    for (let i = 0; i < tris.length; i += 3) {
      const a = spot(tris[i]), b = spot(tris[i + 1]), c = spot(tris[i + 2]), area = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
      if (Math.abs(area) < 1e-18) continue
      const from = (k: 0 | 1, s: number) => Math.max(0, Math.floor((Math.min(a[k], b[k], c[k]) - min[k]) * s - 0.5)), to = (k: 0 | 1, s: number) => Math.min(n - 1, Math.ceil((Math.max(a[k], b[k], c[k]) - min[k]) * s - 0.5))
      const x0 = from(0, kx), x1 = to(0, kx), y0 = from(1, ky), y1 = to(1, ky)
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
        if (!mine[y * n + x]) continue
        const px = min[0] + (x + 0.5) / kx, py = min[1] + (y + 0.5) / ky, u = ((px - a[0]) * (c[1] - a[1]) - (py - a[1]) * (c[0] - a[0])) / area, w = ((b[0] - a[0]) * (py - a[1]) - (b[1] - a[1]) * (px - a[0])) / area
        if (u >= 0 && w >= 0 && u + w <= 1) fn(y * n + x, a[2] + u * (b[2] - a[2]) + w * (c[2] - a[2]))
      }
    }
  }
  for (const f of all) cells(f, (c, z) => { if (Math.abs(z) < near[c]) near[c] = Math.abs(z) })
  for (const f of all) {
    let hit = 0, seen = 0
    cells(f, (c, z) => {
      hit++
      if (Math.abs(z) <= near[c] + tol) seen++
    })
    if (!hit) {
      // Más pequeña que las casillas: por la que tiene su centro
      const v = m.face(f), p = [0, 1, 2].map((k) => v.reduce((s, i) => s + Q[i * 3 + k], 0) / v.length)
      hit = 1
      seen = +(Math.abs(p[2]) <= near[at(p[0], p[1])] + tol * 4)
    }
    if (seen < hit * 0.05) turn[f] = 0
  }
}
