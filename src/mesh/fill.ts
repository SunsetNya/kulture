// Tapar huecos: con una cara, con una rejilla de cuadros, en abanico o con una superficie que sigue la curva de lo que hay alrededor, como si el agujero
// nunca hubiera estado. Cada remiendo se prueba antes de darlo por bueno: si alguna cara sale doblada, se intenta de otra manera.

import { type Vec3, v3 } from "../math/vec.ts"
import type { Rim } from "./bridge.ts"
import { MeshBuilder, PolyMesh, foldedFace } from "./mesh.ts"
import { type P2, area2 } from "./outline.ts"
import { pairUp } from "./pairs.ts"
import { fillRim, isSound } from "./planar.ts"
import { nested, ringed } from "./rings.ts"
import { lazily } from "../core/lazy.ts"

const bridge = lazily(import.meta.url)<typeof import("./bridge.ts")>("./bridge.ts")

export type FillStyle = "auto" | "flat" | "grid" | "smooth" | "fan"
export type Filling = { mesh: PolyMesh; /** Cuántos huecos se han tapado, y cómo. */ filled: { style: FillStyle; sides: number; /** Caras que han quedado dobladas: no ha habido manera mejor. */ bent: number }[]; /** Los que se han quedado como estaban. */ left: number; /** Cuántas caras nuevas hay: van al final. */ added: number }

/**
 * Qué es un borde abierto. `hole`: la superficie sigue más allá de él, así que ahí falta algo; `mouth`: se acaba (la boca de un vaso, la punta de un tubo);
 * `rim`: rodea por fuera una lámina, y lo que encierra ya está tapado por ella.
 */
export type Gap = Rim & { kind: "hole" | "mouth" | "rim" }
/** Los bordes que dan la vuelta entera, y qué es cada uno: hacia dónde sale la superficie en el borde, de media. */
export function gapsOf(m: PolyMesh): Gap[] {
  const edges = m.edges()
  return bridge().openRims(m).filter((r) => r.closed).map((r) => {
    const l = r.loops[0], pts = l.map((v) => m.vert(v)), n = v3.norm(pts.reduce((s, p, i) => v3.add(s, v3.cross(v3.sub(p, pts[0]), v3.sub(pts[(i + 1) % pts.length], pts[0]))), [0, 0, 0] as Vec3))
    let out = 0, long = 0
    pts.forEach((p, i) => {
      const e = v3.sub(pts[(i + 1) % pts.length], p), d = v3.len(e), f = edges.get(m.edgeKey(l[i], l[(i + 1) % l.length]))![0], way = v3.cross(v3.neg(e), m.faceNormal(f)), away = v3.cross(e, n)
      // `way`: hacia fuera de la cara que hay; al otro lado sigue ella. `away`: hacia fuera del hueco
      out -= d > 0 ? v3.dot(way, away) / d : 0
      long += d
    })
    // Un hueco sin anchura (dos lados sin coser) no tiene fuera ni dentro
    const slack = v3.len(n) < 0.5 ? 1 : out / (long || 1)
    return { ...r, kind: slack > 0.25 ? "hole" : slack < -0.25 ? "rim" : "mouth" }
  })
}

/** Tapa cada contorno (sus vértices, como los recorre la cara que lo tapa). */
export function fillLoops(m: PolyMesh, loops: readonly number[][], o: { style?: FillStyle; tag?: string; slot?: number }): Filling {
  const b = new MeshBuilder(), tag = o.tag ?? "fill", filled: Filling["filled"] = [], split = new Map<number, number>()
  b.appendVertices(m)
  let left = 0
  const caps: { faces: number[][]; slot: number }[] = [], edges = m.edges(), [off, list] = m.vertexFaces(), crowns = crownsOf(m, loops, o.style ?? "auto"), within = new Set([...crowns.values()].flat())
  for (const loop of loops) {
    if (within.has(loop)) continue
    const near = edges.get(m.edgeKey(loop[0], loop[1])), slot = o.slot ?? (near ? m.FM[near[0]] : 0), pts = loop.map((v) => m.vert(v)), flat = flatness(pts)
    let style = o.style ?? "auto"
    const holes = crowns.get(loop), crown = holes && ringed(loop, holes, (v) => flat.at(m.vert(v)))
    if (crown) {
      caps.push({ faces: crown, slot })
      filled.push({ style: "flat", sides: loop.length + holes.reduce((n, h) => n + h.length, 0), bent: 0 })
      continue
    }
    if (style === "auto") style = loop.length < 5 || flat.off < 1e-4 * flat.size ? "flat" : "smooth"
    // Un hueco de tres o cuatro lados es una cara; lo demás no tiene dónde ponerse
    if (style !== "fan" && loop.length < 5) style = "flat"
    let faces: number[][] | null = null, bent = 0
    if (style === "grid" || style === "smooth") {
      let ring = loop
      // Una rejilla tiene los lados de dos en dos: si sobra uno, se parte el más largo
      if (ring.length % 2) {
        let at = 0
        pts.forEach((p, i) => { if (v3.dist(p, pts[(i + 1) % pts.length]) > v3.dist(pts[at], pts[(at + 1) % pts.length])) at = i })
        const x = ring[at], y = ring[(at + 1) % ring.length], v = b.vertex(v3.lerp(m.vert(x), m.vert(y), 0.5))
        split.set(m.edgeKey(x, y), v)
        ring = [...ring.slice(0, at + 1), v, ...ring.slice(at + 1)]
      }
      const beside = [...new Set(loop.flatMap((v) => [...list.subarray(off[v], off[v + 1])]))].map((f) => m.face(f)), r = patched({ ring, pos: (v) => [b.P[v * 3], b.P[v * 3 + 1], b.P[v * 3 + 2]], beside }, style)
      const base = r.inner.map((p) => b.vertex(p))
      faces = r.faces.map((f) => f.map((i) => (i < ring.length ? ring[i] : base[i - ring.length])))
      bent = r.bent
    } else if (style === "fan") {
      const c = b.vertex(v3.scale(pts.reduce(v3.add, [0, 0, 0] as Vec3), 1 / pts.length))
      faces = loop.map((v, i) => [v, loop[(i + 1) % loop.length], c])
    } else faces = flat.off < 1e-4 * flat.size ? sheet(loop, flat, m) : thin(pts)?.map((t) => t.map((i) => loop[i])) ?? null
    if (!faces) { left++; continue }
    caps.push({ faces, slot })
    filled.push({ style, sides: loop.length, bent })
  }
  if (!filled.length) return { mesh: m, filled, left, added: 0 }
  for (let f = 0; f < m.nf; f++) {
    if (!split.size) { b.copyFace(m, f); continue }
    const v = m.face(f), more = v.some((a, i) => split.has(m.edgeKey(a, v[(i + 1) % v.length])))
    if (more) b.face(v.flatMap((a, i) => { const s = split.get(m.edgeKey(a, v[(i + 1) % v.length])); return s === undefined ? [a] : [a, s] }), m.regionOf(f), m.FM[f])
    else b.copyFace(m, f)
  }
  const kept = b.nf
  for (const { faces, slot } of caps) for (const f of faces) b.face(f, tag, slot)
  const mesh = b.build()
  return { mesh, filled, left, added: mesh.nf - kept }
}

// ------------------------------------------------------------------ remiendos

/** Un hueco: su contorno (de lados pares), dónde está cada vértice y las caras que lo tocan. */
type Hole = { ring: readonly number[]; pos: (v: number) => Vec3; beside: readonly number[][] }
/** Lo que lo tapa: los puntos nuevos, y las caras, que llaman 0, 1, 2… a los del contorno y siguen contando por los nuevos. */
type Patch = { inner: Vec3[]; faces: number[][] }

/** El primer remiendo sin ninguna cara doblada, de los más parejos a los que se amoldan a todo; si no hay ninguno, el que menos tenga. */
function patched(h: Hole, style: "grid" | "smooth"): Patch & { bent: number } {
  const ring = h.ring.map(h.pos), square = corners(ring)
  // En un contorno sin esquinas, las de la rejilla caerían en mitad de una línea lisa y harían una muesca: antes va una vuelta de cuadros
  const plain = (): Patch => grid(ring, square), ways: (() => Patch | null)[] = style === "grid" ? [plain, () => collar(ring)] : square.sharp ? [plain, () => collar(ring), () => mended(ring)] : [() => collar(ring), plain, () => mended(ring)]
  let best: (Patch & { bent: number }) | null = null, raw: Patch | null = null, round: Patch | null = null
  const better = (p: Patch): boolean => {
    const bent = bends(h, ring, p)
    if (!best || bent < best.bent) best = { ...p, bent }
    return !bent
  }
  for (const way of ways) if ((raw = way()) && better((round = style === "smooth" ? settled(h, ring, raw) : raw))) return best!
  // Un borde a dientes puede no dejarse seguir sin plegarse: cada vez menos curva, hasta la película de jabón, que no se pliega
  if (style === "smooth" && raw) for (const t of [0.6, 0.3, 0]) if (better({ faces: raw.faces, inner: raw.inner.map((p, i) => v3.lerp(p, round!.inner[i], t)) })) break
  return best!
}
/** Cuántas caras de un remiendo salen dobladas sobre sí mismas o plegadas sobre la de al lado. */
function bends(h: Hole, ring: readonly Vec3[], p: Patch): number {
  const at = new Map(h.ring.map((v, i) => [v, i])), P = [...ring, ...p.inner].flat(), faces = p.faces.map((f) => [...f])
  for (const f of h.beside) faces.push(f.map((v) => { let i = at.get(v); if (i === undefined) { i = P.length / 3; at.set(v, i); P.push(...h.pos(v)) } return i }))
  const FO = [0]
  for (const f of faces) FO.push(FO[FO.length - 1] + f.length)
  const m = new PolyMesh(P, FO, faces.flat(), faces.map(() => 0), faces.map(() => 0), [""]), N = m.faceNormals(), bad = new Set<number>(), n = p.faces.length
  for (let f = 0; f < n; f++) if (foldedFace(m, f)) bad.add(f)
  // Un pliegue se nota en que dos vecinas miran casi al revés. Con las de fuera se es más blando: el borde puede traer ya un pico
  for (const f of m.edges().values()) if (f.length === 2 && Math.min(f[0], f[1]) < n && N[f[0] * 3] * N[f[1] * 3] + N[f[0] * 3 + 1] * N[f[1] * 3 + 1] + N[f[0] * 3 + 2] * N[f[1] * 3 + 2] < (Math.max(f[0], f[1]) < n ? -0.4 : -0.9)) bad.add(Math.min(f[0], f[1]))
  return bad.size
}

type Flat = { n: Vec3; off: number; size: number; at: (p: Vec3) => P2 }
/** Cuánto se aparta un contorno de su plano. */
function flatness(pts: readonly Vec3[]): Flat {
  const c = v3.scale(pts.reduce(v3.add, [0, 0, 0] as Vec3), 1 / pts.length)
  let n: Vec3 = [0, 0, 0], off = 0, size = 0
  pts.forEach((p, i) => { n = v3.add(n, v3.cross(v3.sub(p, c), v3.sub(pts[(i + 1) % pts.length], c))) })
  n = v3.norm(n)
  for (const p of pts) { const d = v3.sub(p, c); off = Math.max(off, Math.abs(v3.dot(d, n))); size = Math.max(size, v3.len(d)) }
  const X = v3.norm(v3.cross(Math.abs(n[0]) < 0.8 ? [1, 0, 0] : [0, 1, 0], n)), Y = v3.cross(n, X)
  return { n, off, size, at: (p) => { const d = v3.sub(p, c); return [v3.dot(d, X), v3.dot(d, Y)] } }
}
/** Los contornos planos que rodean a otros de su mismo plano, recorridos al revés: a la boca de un tubo de pared gruesa le falta la corona, no dos discos. */
function crownsOf(m: PolyMesh, loops: readonly (readonly number[])[], style: FillStyle): Map<readonly number[], (readonly number[])[]> {
  const out = new Map<readonly number[], (readonly number[])[]>()
  if (loops.length < 2 || (style !== "auto" && style !== "flat")) return out
  const flat = loops.map((l) => flatness(l.map((v) => m.vert(v)))), level = (i: number, j: number): boolean => Math.abs(v3.dot(flat[i].n, flat[j].n)) > 1 - 1e-6 && flat[j].off < 1e-4 * flat[j].size && loops[j].every((v) => Math.abs(v3.dot(v3.sub(m.vert(v), m.vert(loops[i][0])), flat[i].n)) < 2e-4 * flat[i].size)
  const done = new Set<number>()
  loops.forEach((_, i) => {
    if (done.has(i) || !(flat[i].off < 1e-4 * flat[i].size)) return
    const mates = loops.map((_, j) => j).filter((j) => !done.has(j) && (j === i || level(i, j)))
    for (const j of mates) done.add(j)
    if (mates.length > 1) for (const [home, holes] of nested(mates.map((j) => loops[j].map((v) => flat[i].at(m.vert(v)))))) out.set(loops[mates[home]], holes.map((h) => loops[mates[h]]))
  })
  return out
}
/** Un contorno plano: una cara, o las que hagan falta si se toca a sí mismo. */
function sheet(loop: readonly number[], flat: Flat, m: PolyMesh): number[][] | null {
  const at = (v: number): P2 => flat.at(m.vert(v))
  return isSound(loop, at) ? [[...loop]] : fillRim(loop.map((v, i) => [v, loop[(i + 1) % loop.length]] as const), at)
}

/** Un contorno que no es plano, con los triángulos que menos superficie gasten: la película de jabón, sin puntos nuevos (Barequet y Sharir). */
function thin(pts: readonly Vec3[]): number[][] | null {
  const n = pts.length
  if (n > 400) return null
  const cost = new Float64Array(n * n), cut = new Int16Array(n * n), area = (i: number, j: number, k: number): number => v3.len(v3.cross(v3.sub(pts[j], pts[i]), v3.sub(pts[k], pts[i])))
  for (let gap = 2; gap < n; gap++) for (let i = 0; i + gap < n; i++) {
    const k = i + gap
    let best = Infinity
    for (let j = i + 1; j < k; j++) { const c = cost[i * n + j] + cost[j * n + k] + area(i, j, k); if (c < best) { best = c; cut[i * n + k] = j } }
    cost[i * n + k] = best
  }
  const out: number[][] = [], todo: [number, number][] = [[0, n - 1]]
  while (todo.length) { const [i, k] = todo.pop()!; if (k - i < 2) continue; const j = cut[i * n + k]; out.push([i, j, k]); todo.push([i, j], [j, k]) }
  return out
}

type Corners = { start: number; wide: number; /** Las cuatro doblan de verdad. */ sharp: boolean }
/** Dónde caen mejor las cuatro esquinas de una rejilla: donde el contorno dobla más, y con los lados de enfrente lo más parecidos que se pueda. */
function corners(p: readonly Vec3[]): Corners {
  const n = p.length, half = n / 2, sum = [0]
  for (let i = 0; i < 2 * n; i++) sum.push(sum[i] + v3.dist(p[i % n], p[(i + 1) % n]))
  const total = sum[n], bend = p.map((q, i) => { const a = v3.norm(v3.sub(q, p[(i + n - 1) % n])), c = v3.norm(v3.sub(p[(i + 1) % n], q)); return Math.acos(Math.min(1, Math.max(-1, v3.dot(a, c)))) })
  let best = -Infinity, start = 0, wide = Math.max(1, Math.round(half / 2))
  for (let a = 1; a < half; a++) for (let s = 0; s < half; s++) {
    const l1 = sum[s + a] - sum[s], l2 = sum[s + half] - sum[s + a], l3 = sum[s + half + a] - sum[s + half], l4 = sum[s + n] - sum[s + half + a]
    const score = Math.min(1.6, bend[s]) + Math.min(1.6, bend[(s + a) % n]) + Math.min(1.6, bend[(s + half) % n]) + Math.min(1.6, bend[(s + half + a) % n]) - (6 * (Math.abs(l1 - l3) + Math.abs(l2 - l4))) / total - 0.8 * Math.abs(Math.log(((l1 + l3) * (half - a)) / ((l2 + l4) * a)) )- 0.15 * Math.abs(Math.log((l1 + l3) / (l2 + l4)))
    if (score > best + 1e-9) { best = score; start = s; wide = a }
  }
  return { start, wide, sharp: [start, start + wide, start + half, start + half + wide].every((i) => bend[i % n] > 0.8) }
}

/** Una rejilla de cuadros dentro de un contorno de lados pares. Los puntos de dentro siguen a los cuatro lados (parche de Coons). */
function grid(p: readonly Vec3[], { start, wide }: Corners): Patch {
  const n = p.length, half = n / 2, W = wide, H = half - wide, at = (i: number): number => (start + i) % n, id: number[][] = Array.from({ length: H + 1 }, () => new Array<number>(W + 1)), inner: Vec3[] = [], pos = (i: number): Vec3 => p[i]
  // Abajo de izquierda a derecha, a la derecha hacia arriba, arriba de vuelta y a la izquierda hacia abajo
  for (let x = 0; x <= W; x++) { id[0][x] = at(x); id[H][x] = at(half + W - x) }
  for (let y = 0; y <= H; y++) { id[y][W] = at(W + y); id[y][0] = at((n - y) % n) }
  for (let y = 1; y < H; y++) for (let x = 1; x < W; x++) {
    const u = x / W, w = y / H, low = pos(id[0][x]), high = pos(id[H][x]), left = pos(id[y][0]), right = pos(id[y][W])
    const flat = v3.lerp(v3.lerp(pos(id[0][0]), pos(id[0][W]), u), v3.lerp(pos(id[H][0]), pos(id[H][W]), u), w)
    id[y][x] = n + inner.push(v3.sub(v3.add(v3.lerp(low, high, w), v3.lerp(left, right, u)), flat)) - 1
  }
  const faces: number[][] = []
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) faces.push([id[y][x], id[y][x + 1], id[y + 1][x + 1], id[y + 1][x]])
  return { inner, faces }
}

/** Una vuelta de cuadros por dentro del contorno, y en medio la rejilla: sus esquinas ya no tocan el borde y se pueden abrir. */
function collar(p: readonly Vec3[]): Patch | null {
  const n = p.length
  if (n < 8) return null
  let c: Vec3 = [0, 0, 0], long = 0
  p.forEach((q, i) => { const l = v3.dist(q, p[(i + 1) % n]); c = v3.add(c, v3.scale(v3.add(q, p[(i + 1) % n]), l / 2)); long += l })
  c = v3.scale(c, 1 / long)
  // Tan ancha como mida de media un lado
  const ring = p.map((q) => v3.lerp(q, c, Math.min(0.5, (2 * Math.PI) / n))), g = grid(ring, corners(ring)), faces = p.map((_, i) => [i, (i + 1) % n, n + ((i + 1) % n), n + i])
  return { inner: [...ring, ...g.inner], faces: [...faces, ...g.faces.map((f) => f.map((i) => i + n))] }
}

/**
 * Los triángulos que menos superficie gasten, con puntos nuevos donde quedan más grandes que los del borde y las diagonales giradas para que salgan parejos
 * (Liepa, 2003): se amolda a cualquier contorno. Después se juntan en cuadros los que se dejen.
 */
function mended(p: readonly Vec3[]): Patch | null {
  const first = thin(p)
  if (!first) return null
  const n = p.length, pos = p.map((q) => [...q] as Vec3), size = p.map((q, i) => (v3.dist(q, p[(i + 1) % n]) + v3.dist(q, p[(i + n - 1) % n])) / 2), tri = first.map((t) => [...t]), of = new Map<number, number[]>(), N = 1 << 20
  const key = (a: number, b: number): number => (a < b ? a * N + b : b * N + a), link = (t: number, add: boolean): void => { const v = tri[t]; for (let i = 0; i < 3; i++) { const k = key(v[i], v[(i + 1) % 3]), l = of.get(k) ?? []; of.set(k, add ? [...l, t] : l.filter((x) => x !== t)) } }
  tri.forEach((_, t) => link(t, true))
  /** Gira la arista si la otra diagonal da triángulos más parejos: el punto de enfrente cae dentro de la esfera que pasa por los otros tres. */
  const relax = (a: number, b: number): boolean => {
    const f = of.get(key(a, b))
    if (!f || f.length !== 2) return false
    const c = tri[f[0]].find((v) => v !== a && v !== b)!, d = tri[f[1]].find((v) => v !== a && v !== b)!, corner = (x: number): number => { const u = v3.sub(pos[a], pos[x]), w = v3.sub(pos[b], pos[x]); return Math.atan2(v3.len(v3.cross(u, w)), v3.dot(u, w)) }
    if (c === d || corner(c) + corner(d) <= Math.PI + 1e-6 || of.get(key(c, d))?.length) return false
    link(f[0], false)
    link(f[1], false)
    const [t] = [tri[f[0]]], i = t.indexOf(a), ahead = t[(i + 1) % 3] === b
    tri[f[0]] = ahead ? [c, a, d] : [c, d, a]
    tri[f[1]] = ahead ? [c, d, b] : [c, b, d]
    link(f[0], true)
    link(f[1], true)
    return true
  }
  const relaxAll = (): void => { for (let pass = 0, again = true; again && pass < 100; pass++) { again = false; for (const [k, f] of [...of]) if (f.length === 2 && relax(Math.floor(k / N), k % N)) again = true } }
  relaxAll()
  for (let pass = 0; pass < 12; pass++) {
    let any = false
    for (let t = 0, end = tri.length; t < end; t++) {
      const v = tri[t], c = v3.scale(v3.add(v3.add(pos[v[0]], pos[v[1]]), pos[v[2]]), 1 / 3), s = (size[v[0]] + size[v[1]] + size[v[2]]) / 3
      if (!v.every((x) => { const d = Math.SQRT2 * v3.dist(c, pos[x]); return d > s && d > size[x] })) continue
      const i = pos.push(c) - 1
      size.push(s)
      link(t, false)
      tri[t] = [v[0], v[1], i]
      tri.push([v[1], v[2], i], [v[2], v[0], i])
      link(t, true)
      link(tri.length - 2, true)
      link(tri.length - 1, true)
      for (let k = 0; k < 3; k++) relax(v[k], v[(k + 1) % 3])
      any = true
    }
    if (!any) break
    relaxAll()
  }
  const FO = Int32Array.from({ length: tri.length + 1 }, (_, i) => i * 3), none = new Uint16Array(tri.length), m = new PolyMesh(pos.flat(), FO, tri.flat(), none, none, [""]), q = pairUp(m, 25).mesh
  return { inner: pos.slice(n), faces: Array.from({ length: q.nf }, (_, f) => q.face(f)) }
}

/**
 * Coloca los puntos nuevos para que la superficie siga la curva de lo que la rodea: la que menos dobla de todas (mínima energía de placa). El borde cuenta
 * con sus vecinos de fuera, y por eso sale tangente a ellos. Lo que pesa cada vecino sale de lo lejos que esté, y eso cambia al colocarlos: tres vueltas.
 */
function settled(h: Hole, ring: readonly Vec3[], { inner, faces }: Patch): Patch {
  const at = new Map(h.ring.map((v, i) => [v, i])), n = ring.length, m = inner.length, all: Vec3[] = [...ring, ...inner], near: Set<number>[] = all.map(() => new Set())
  if (!m) return { inner, faces }
  for (const f of faces) f.forEach((a, i) => { const b = f[(i + 1) % f.length]; near[a].add(b); near[b].add(a) })
  // De las caras de alrededor, lo que toca al borde
  for (const f of h.beside) f.forEach((a, i) => {
    const b = f[(i + 1) % f.length]
    for (const [x, y] of [[a, b], [b, a]]) {
      const k = at.get(x)
      if (k === undefined || k >= n) continue
      let j = at.get(y)
      if (j === undefined) { j = all.push(h.pos(y)) - 1; at.set(y, j) }
      near[k].add(j)
    }
  })
  const rows = near.map((s) => [...s]), P = Float64Array.from(all.flat()), slot = ordered(near, n, m)
  // Cada ecuación junta los puntos que comparten vecino. Se guarda por filas, desde el primero que no es cero hasta la diagonal
  const lead = Int32Array.from({ length: m }, (_, i) => i)
  for (let v = 0; v < rows.length; v++) {
    const mine = [v, ...rows[v]].flatMap((u) => (u >= n && u < n + m ? [slot[u - n]] : [])), least = Math.min(...mine)
    for (const i of mine) if (least < lead[i]) lead[i] = least
  }
  const from = new Float64Array(m + 1)
  for (let i = 0; i < m; i++) from[i + 1] = from[i] + i - lead[i] + 1
  // En uno enorme la tercera ya no cambia nada que se vea, y es la que más cuesta
  for (let round = 0; round < (m > 3000 ? 2 : 3); round++) {
    const A = new Float64Array(from[m]), b = new Float64Array(m * 3)
    for (let v = 0; v < rows.length; v++) {
      const to = rows[v], w = to.map((u) => 1 / (Math.hypot(P[u * 3] - P[v * 3], P[u * 3 + 1] - P[v * 3 + 1], P[u * 3 + 2] - P[v * 3 + 2]) || 1)), s = w.reduce((x, y) => x + y, 0), size = to.length / s
      // Lo que se aparta el punto de la media de sus vecinos, más los que tenga más cerca: eso, al cuadrado, es lo que se hace mínimo
      const who = [v, ...to], how = [-1 / size, ...w.map((x) => x / s / size)], still = [0, 0, 0], live: [number, number][] = []
      who.forEach((u, i) => { if (u >= n && u < n + m) live.push([slot[u - n], how[i]]); else for (let d = 0; d < 3; d++) still[d] += how[i] * P[u * 3 + d] })
      for (const [i, x] of live) {
        for (let d = 0; d < 3; d++) b[i * 3 + d] -= x * still[d]
        for (const [j, y] of live) if (j <= i) A[from[i] + j - lead[i]] += x * y
      }
    }
    solve(A, from, lead, b, m)
    for (let i = 0; i < m; i++) for (let d = 0; d < 3; d++) P[(n + i) * 3 + d] = b[slot[i] * 3 + d]
  }
  return { inner: inner.map((_, i) => [P[(n + i) * 3], P[(n + i) * 3 + 1], P[(n + i) * 3 + 2]]), faces }
}
/** En qué orden van los puntos nuevos para que cada ecuación solo junte a los de cerca: por capas, desde una punta (Cuthill y McKee, al revés). */
function ordered(near: readonly Set<number>[], n: number, m: number): Int32Array {
  const slot = new Int32Array(m).fill(-1), layers = (seed: number): number[] => { const seen = new Uint8Array(m), out = [seed]; seen[seed] = 1; for (let i = 0; i < out.length; i++) for (const u of [...near[n + out[i]]].filter((u) => u >= n && u < n + m && !seen[u - n]).sort((a, b) => near[a].size - near[b].size)) { seen[u - n] = 1; out.push(u - n) } return out }
  let k = m
  for (let s = 0; s < m; s++) if (slot[s] < 0) for (const v of layers(layers(s).at(-1)!)) slot[v] = --k
  return slot
}
/** Resuelve A·x = b por Cholesky, con A guardada por filas (cada una desde `lead`), y tres columnas a la vez. Deja el resultado en `b`. */
function solve(A: Float64Array, from: Float64Array, lead: Int32Array, b: Float64Array, m: number): void {
  for (let i = 0; i < m; i++) {
    const a = from[i] - lead[i]
    let own = A[a + i]
    for (let j = lead[i]; j < i; j++) {
      const c = from[j] - lead[j]
      // De cuatro en cuatro, en cuatro sumas a la vez: aquí se va casi todo el tiempo
      let k = Math.max(lead[i], lead[j]), x = 0, y = 0, z = 0, w = 0
      for (; k + 3 < j; k += 4) { x += A[a + k] * A[c + k]; y += A[a + k + 1] * A[c + k + 1]; z += A[a + k + 2] * A[c + k + 2]; w += A[a + k + 3] * A[c + k + 3] }
      for (; k < j; k++) x += A[a + k] * A[c + k]
      A[a + j] = x = (A[a + j] - (x + y + (z + w))) / A[c + j]
      own -= x * x
    }
    A[a + i] = Math.sqrt(Math.max(own, 1e-300))
    for (let d = 0; d < 3; d++) { let x = b[i * 3 + d]; for (let k = lead[i]; k < i; k++) x -= A[a + k] * b[k * 3 + d]; b[i * 3 + d] = x / A[a + i] }
  }
  for (let i = m - 1; i >= 0; i--) for (let a = from[i] - lead[i], d = 0; d < 3; d++) { const x = (b[i * 3 + d] /= A[a + i]); for (let k = lead[i]; k < i; k++) b[k * 3 + d] -= A[a + k] * x }
}

/** Lo que encierra un contorno: para elegir el mayor, o dejar fuera los que pasan de un tamaño. */
export const spanOf = (m: PolyMesh, loop: readonly number[]): number => { const pts = loop.map((v) => m.vert(v)), f = flatness(pts); return Math.abs(area2(pts.map(f.at))) }
