// Edición fina: mover puntos sueltos con caída suave, deslizarlos por sus aristas, sacar aristas y puntos, separar, girar y unir. Lo que una persona hace
// arrastrando con el ratón, dicho con números. Cada función recibe una malla y devuelve otra.

import { type Vec3, m4, v3 } from "../math/vec.ts"
import { KultureError } from "../core/errors.ts"
import { neighbours, spread, starOf } from "./around.ts"
import { cleanLoops } from "./cleanup.ts"
import { peel } from "./double.ts"
import { carried, crispWalls } from "./soft.ts"
import { type FaceMask, evenNormals, extrudeFaces, vertexNormals } from "./edit.ts"
import { melt } from "./melt.ts"
import { MeshBuilder, PolyMesh } from "./mesh.ts"
import { lazily } from "../core/lazy.ts"

const cornersLater = lazily(import.meta.url)<typeof import("./corners.ts")>("./corners.ts")

// ------------------------------------------------------------------ mover

export type Falloff = "smooth" | "linear" | "sphere" | "sharp" | "root" | "constant"
/** Cuánto se mueve un punto a `t` del borde de la caída (1, encima de lo elegido; 0, en el límite). */
const ease: Record<Falloff, (t: number) => number> = { smooth: (t) => t * t * (3 - 2 * t), linear: (t) => t, sphere: (t) => Math.sqrt(t * (2 - t)), sharp: (t) => t * t, root: (t) => Math.sqrt(t), constant: () => 1 }

/** Cuánto le toca a cada vértice: 1 a los elegidos y, hasta `radius` metros, cada vez menos. `through`: también lo que esté cerca sin estar unido por la superficie. */
export function weightsOf(m: PolyMesh, picked: Iterable<number>, radius = 0, falloff: Falloff = "smooth", through = false): Float64Array {
  const w = new Float64Array(m.nv), seeds = [...picked]
  for (const v of seeds) w[v] = 1
  if (!(radius > 0)) return w
  // Por las aristas el camino zigzaguea: se mira así qué está unido, y en línea recta a cuánto está
  const linked = through ? null : spread(m, seeds, radius * 1.6).d, P = m.P, cells = new Map<string, number[]>(), cell = (x: number): number => Math.floor(x / radius)
  for (const v of seeds) { const k = `${cell(P[v * 3])},${cell(P[v * 3 + 1])},${cell(P[v * 3 + 2])}`, l = cells.get(k); if (l) l.push(v); else cells.set(k, [v]) }
  for (let v = 0; v < m.nv; v++) {
    if (w[v] || (linked && linked[v] === Infinity)) continue
    const x = P[v * 3], y = P[v * 3 + 1], z = P[v * 3 + 2], i = cell(x), j = cell(y), k = cell(z)
    let least = radius * radius
    for (let a = i - 1; a <= i + 1; a++) for (let b = j - 1; b <= j + 1; b++) for (let c = k - 1; c <= k + 1; c++) for (const u of cells.get(`${a},${b},${c}`) ?? []) {
      const dx = P[u * 3] - x, dy = P[u * 3 + 1] - y, dz = P[u * 3 + 2] - z, d = dx * dx + dy * dy + dz * dz
      if (d < least) least = d
    }
    const t = 1 - Math.sqrt(least) / radius
    if (t > 0) w[v] = ease[falloff](t)
  }
  return w
}

export type Shift = { move?: Vec3; rotate?: Vec3; scale?: Vec3; /** Metros hacia fuera, por donde mira la superficie. */ push?: number; pivot: Vec3 }
/** Mueve, gira, escala y empuja cada vértice la parte que le toque: a medio peso, medio giro, no media cuerda. */
export function shift(m: PolyMesh, weights: Float64Array, s: Shift, mirror?: 0 | 1 | 2): PolyMesh {
  const P = m.P.slice(), N = s.push ? evenNormals(m) : null, known = new Map<number, ReturnType<typeof m4.identity>>(), flip = (v: Vec3): Vec3 => (mirror === undefined ? v : (v.map((x, k) => (k === mirror ? -x : x)) as Vec3))
  const matrix = (w: number): ReturnType<typeof m4.identity> => {
    let M = known.get(w)
    if (M) return M
    M = m4.translation(v3.neg(s.pivot))
    if (s.scale) M = m4.mul(m4.scaling(s.scale.map((k) => 1 + (k - 1) * w) as Vec3), M)
    if (s.rotate) M = m4.mul(w === 1 ? m4.rotationEuler(s.rotate) : part(s.rotate, w), M)
    M = m4.mul(m4.translation(v3.add(s.pivot, v3.scale(s.move ?? [0, 0, 0], w))), M)
    if (known.size < 4096) known.set(w, M)
    return M
  }
  for (let v = 0; v < m.nv; v++) {
    const w = weights[v]
    if (!w) continue
    let p = flip(m4.point(matrix(w), flip([P[v * 3], P[v * 3 + 1], P[v * 3 + 2]])))
    if (N) p = v3.add(p, v3.scale([N[v * 3], N[v * 3 + 1], N[v * 3 + 2]], s.push! * w))
    P.set(p, v * 3)
  }
  return m.withPositions(P)
}
/** Una parte de un giro, por el camino más corto. */
function part(rotate: Vec3, w: number): ReturnType<typeof m4.identity> {
  const R = m4.rotationEuler(rotate), cos = Math.min(1, Math.max(-1, (R[0] + R[5] + R[10] - 1) / 2)), angle = Math.acos(cos)
  if (angle < 1e-9) return m4.identity()
  let axis: Vec3 = [R[6] - R[9], R[8] - R[2], R[1] - R[4]]
  if (v3.len(axis) < 1e-6) axis = [0, 1, 2].map((k) => Math.sqrt(Math.max(0, (R[k * 5] + 1) / 2))) as Vec3
  return m4.rotationAxis(v3.norm(axis), (angle * w * 180) / Math.PI)
}

/**
 * Desliza cada vértice por la arista suya que mejor vaya hacia `toward`, sin salirse de la malla. `by`: qué parte de la arista; `distance`: cuántos metros.
 * Devuelve cuántos se han movido. Las aristas de `along` son lo que se desliza: por ellas no va nadie.
 */
export function slide(m: PolyMesh, picked: ReadonlySet<number>, toward: (p: Vec3) => Vec3, o: { by?: number; distance?: number; along?: ReadonlySet<number> }): { mesh: PolyMesh; moved: number; short: number } {
  const s = starOf(m), P = m.P.slice()
  let moved = 0, short = 0
  for (const v of picked) {
    const p = m.vert(v), d = v3.norm(toward(p))
    let best = 0.05, to = -1
    for (const u of neighbours(s, v)) {
      if (o.along ? o.along.has(m.edgeKey(u, v)) : picked.has(u)) continue
      const c = v3.dot(v3.norm(v3.sub(m.vert(u), p)), d)
      if (c > best) { best = c; to = u }
    }
    if (to < 0) continue
    const q = m.vert(to), long = v3.dist(p, q), t = o.distance !== undefined ? o.distance / long : o.by!
    if (t > 1) short++
    P.set(v3.lerp(p, q, Math.min(1, t)), v * 3)
    moved++
  }
  return { mesh: m.withPositions(P), moved, short }
}

// ------------------------------------------------------------------ sacar

/** Cómo sale lo que se extruye, de principio a fin. */
export type Pull = { distance: number; direction?: Vec3; scale?: number; rotate?: Vec3; steps?: number; tag: string; smooth?: number }

/** De qué trozo es cada cara elegida: las que se tocan, aunque sea en un punto, van juntas. */
function apiece(m: PolyMesh, mask: FaceMask): Int32Array {
  const { FO, FV } = m, up = Int32Array.from({ length: m.nv }, (_, v) => v), root = (v: number): number => { while (up[v] !== v) v = up[v] = up[up[v]]; return v }, ids = new Map<number, number>()
  for (let f = 0; f < m.nf; f++) if (mask[f]) for (let k = FO[f] + 1; k < FO[f + 1]; k++) up[root(FV[k])] = root(FV[FO[f]])
  return Int32Array.from({ length: m.nf }, (_, f) => { if (!mask[f]) return 0; const r = root(FV[FO[f]]); let i = ids.get(r); if (i === undefined) ids.set(r, (i = ids.size)); return i })
}
/**
 * Extruye caras en varios tramos, girando y estrechando por el camino: un cuerno, una pata, un tentáculo. `group`: de qué grupo es cada cara elegida (sin él, cada
 * trozo suelto es uno); cada uno va por su cuenta, hacia donde diga `way` (sin él, hacia donde miren sus caras).
 */
export function extrudeAlong(m: PolyMesh, mask: FaceMask, o: Pull, group: ArrayLike<number> = apiece(m, mask), way?: readonly Vec3[]): PolyMesh {
  const steps = Math.max(1, o.steps ?? 1), of = (f: number): number => group[f], sets: { c: Vec3; d: Vec3; n: Vec3; used: Set<number> }[] = []
  for (let f = 0; f < m.nf; f++) if (mask[f]) {
    const g = (sets[of(f)] ??= { c: [0, 0, 0], d: [0, 0, 0], n: [0, 0, 0], used: new Set() })
    g.n = v3.add(g.n, v3.scale(m.faceNormal(f), m.faceArea(f)))
    for (let k = m.FO[f]; k < m.FO[f + 1]; k++) g.used.add(m.FV[k])
  }
  sets.forEach((g, i) => { for (const v of g.used) g.c = v3.add(g.c, v3.scale(m.vert(v), 1 / g.used.size)); g.d = v3.norm(o.direction ?? way?.[i] ?? g.n) })
  const turn = o.rotate ? part(o.rotate, 1 / steps) : null, half = o.rotate ? part(o.rotate, 0.5 / steps) : null, shrink = (o.scale ?? 1) ** (1 / steps)
  const first = mask
  let mesh = m
  // Lo elegido sigue siendo la misma cara, en el mismo sitio de la lista: cada tramo sale de donde acabó el anterior, y va por la cuerda de su trozo de arco
  for (let i = 0; i < steps; i++) {
    const next = extrudeFaces(mesh, mask, { distance: 0, tag: o.tag }), at = new Map<number, number>(), P = next.P.slice()
    for (let f = 0; f < m.nf; f++) if (mask[f]) for (let k = next.FO[f]; k < next.FO[f + 1]; k++) at.set(next.FV[k], of(f))
    // Con `scale: 0` no hay tramos que valgan: el último acaba en punta
    const k = o.scale === 0 ? (steps - i - 1) / (steps - i) : shrink, moves = sets.map((g) => v3.scale(half ? m4.dir(half, g.d) : g.d, o.distance / steps))
    for (const [v, g] of at) {
      let p = v3.scale(v3.sub(next.vert(v), sets[g].c), k)
      if (turn) p = m4.dir(turn, p)
      P.set(v3.add(v3.add(sets[g].c, p), moves[g]), v * 3)
    }
    sets.forEach((g, j) => { g.c = v3.add(g.c, moves[j]); if (turn) g.d = m4.dir(turn, g.d) })
    const grown = new Uint8Array(next.nf)
    grown.set(mask)
    mask = grown
    mesh = next.withPositions(P)
  }
  mesh = crispWalls(mesh, m, first, o.smooth ?? 0, !!o.rotate)
  return o.scale === 0 ? tidy(mesh) : mesh
}
/** Lo que se saca, y cómo: caras (juntas o de una en una), aristas o puntos. */
export type PullOf = { faces?: FaceMask; edges?: ReadonlySet<number>; points?: ReadonlySet<number> }
export type PullAsk = { distance: number; direction?: Vec3; scale?: number; rotate?: Vec3; steps?: number; width?: number; mode?: "region" | "individual"; clean?: boolean; tag: string; /** Hasta cuántos grados se ven redondas las aristas de la pieza. */ smooth?: number }
/** Extruir, sea lo que sea. Lo llaman igual la orden y el modificador. `width`: el ancho de la base que ha cabido, si son puntos; `steps`: en cuántos tramos. */
export function extruded(m: PolyMesh, sel: PullOf, p: PullAsk): { mesh: PolyMesh; width?: number; steps: number } {
  const alien = (keys: (keyof PullAsk)[], what: string): void => { const k = keys.find((x) => p[x] !== undefined && p[x] !== false && !(x === "mode" && p[x] === "region")); if (k) throw new KultureError("bad_params", `\`${k}\` no va al extruir ${what}.`, { path: k }) }
  const steps = p.steps ?? (p.rotate ? Math.max(1, Math.ceil(v3.len(p.rotate) / 15)) : 1), pull = { distance: p.distance, direction: p.direction, scale: p.scale, rotate: p.rotate, steps, tag: p.tag, smooth: p.smooth }
  if (sel.edges) { alien(["mode", "clean", "width"], "aristas"); return { mesh: extrudeEdges(m, sel.edges, pull).mesh, steps } }
  if (sel.points) {
    alien(["mode", "clean"], "puntos")
    if (p.width === undefined) throw new KultureError("bad_params", "Al extruir puntos hace falta `width`: a cuánto de cada uno empieza su pico.", { path: "width", example: { points: { near: [0, 0, 0.5] }, distance: 0.1, width: 0.03 } })
    const r = extrudePoints(m, sel.points, { ...pull, width: p.width })
    return { mesh: r.mesh, width: r.width, steps }
  }
  alien(["width"], "caras")
  if ((steps > 1 || p.rotate) && p.mode === "individual") throw new KultureError("bad_params", "Con `steps` o `rotate`, las caras salen juntas: para sacar varias por separado, una orden para cada una.", { path: "mode" })
  const mesh = steps > 1 || p.rotate || (p.scale === 0 && p.mode !== "individual") ? extrudeAlong(m, sel.faces!, pull) : crispWalls(extrudeFaces(m, sel.faces!, p), m, sel.faces!, p.mode === "individual" ? 0 : (p.smooth ?? 0))
  // Hundida a ras de otra cara, la pared nueva queda encima de ella: se van las dos
  return { mesh: p.clean ? peel(flushWalls(mesh, `${p.tag}.side`)).mesh : mesh, steps }
}
/** Junta los puntos que han acabado en el mismo sitio y quita las caras que se quedan en nada. */
function tidy(m: PolyMesh): PolyMesh {
  const size = v3.dist(m.bbox().min, m.bbox().max) * 1e-9, to = Int32Array.from({ length: m.nv }, (_, v) => v), root = (v: number): number => { while (to[v] !== v) v = to[v]; return v }
  for (const k of m.edges().keys()) { const [a, b] = m.edgeFromKey(k); if (v3.dist(m.vert(a), m.vert(b)) <= size) { const x = root(a), y = root(b); to[Math.max(x, y)] = Math.min(x, y) } }
  for (let v = 0; v < to.length; v++) to[v] = root(v)
  return fuse(m, to)
}

/**
 * Extruye aristas: cada una deja detrás una cara, y las que se tocan siguen juntas. En un borde, siguen la superficie hacia fuera; por en medio, salen
 * de pie, como una aleta.
 */
export function extrudeEdges(m: PolyMesh, keys: Iterable<number>, o: Pull): { mesh: PolyMesh; faces: number } {
  const edges = m.edges(), sides: { a: number; b: number; f: number }[] = [], D = new Map<number, Vec3>(), first = new Map<number, Vec3>()
  let skipped = 0
  for (const k of keys) {
    const faces = edges.get(k)!, f = faces[0]
    if (faces.length > 2) { skipped++; continue }
    const [x, y] = m.edgeFromKey(k), v = m.face(f), way = v[(v.indexOf(x) + 1) % v.length] === y
    // La cara nueva recorre la arista al revés que la que ya la tiene
    const [a, b] = way ? [y, x] : [x, y], n = m.faceNormal(f)
    sides.push({ a, b, f })
    const out: Vec3 = o.direction ? v3.norm(o.direction) : faces.length === 1 ? v3.norm(v3.cross(n, v3.sub(m.vert(b), m.vert(a)))) : v3.norm(v3.add(n, m.faceNormal(faces[1])))
    for (const u of [a, b]) { D.set(u, v3.add(D.get(u) ?? [0, 0, 0], out)); if (!first.has(u)) first.set(u, out) }
  }
  if (!sides.length) throw new KultureError("no_effect", "Ninguna de esas aristas se puede extruir: las comparten más de dos caras.", { hint: "Arréglalo con mesh.repair." })
  const steps = Math.max(1, o.steps ?? 1), b = new MeshBuilder(), ids = [...D.keys()]
  b.append(m)
  let c: Vec3 = [0, 0, 0]
  for (const v of ids) c = v3.add(c, v3.scale(m.vert(v), 1 / ids.length))
  // En una esquina avanza más, para que cada tramo quede a la distancia pedida
  const way = new Map(ids.map((v) => { const u = v3.norm(D.get(v)!); return [v, v3.scale(u, 1 / Math.max(0.25, v3.dot(u, first.get(v)!)))] }))
  let last = new Map(ids.map((v) => [v, v]))
  for (let i = 1; i <= steps; i++) {
    const t = i / steps, R = o.rotate ? part(o.rotate, t) : null, k = 1 + ((o.scale ?? 1) - 1) * t
    const now = new Map(ids.map((v) => {
      let p = v3.scale(v3.sub(m.vert(v), c), k), d = v3.scale(way.get(v)!, o.distance * t)
      if (R) { p = m4.dir(R, p); d = m4.dir(R, d) }
      return [v, b.vertex(v3.add(v3.add(c, p), d))]
    }))
    for (const { a, b: e, f } of sides) b.face([last.get(a)!, last.get(e)!, now.get(e)!, now.get(a)!], `${o.tag}.side`, m.FM[f])
    last = now
  }
  return { mesh: b.build(), faces: sides.length * steps }
}

/** Extruye puntos: la esquina se abre en una cara de `width` de ancho, que sale por donde mira y acaba en punta (o con otra, si `scale` no es 0). */
export function extrudePoints(m: PolyMesh, points: ReadonlySet<number>, o: Pull & { width: number }): { mesh: PolyMesh; points: number; width: number } {
  // En el borde de una lámina la esquina no se abre en una cara, sino en un bocado: ahí no hay pico que sacar
  const rim = new Set<number>()
  for (const [k, f] of m.edges()) if (f.length === 1) (rim.add(Math.floor(k / m.nv)), rim.add(k % m.nv))
  const inner = new Set([...points].filter((v) => !rim.has(v)))
  if (!inner.size) throw new KultureError("no_effect", `${points.size > 1 ? "Esos puntos están" : "Ese punto está"} en el borde de la lámina, y ahí no hay cara de la que sacar un pico.`, { path: "points", hint: "Para levantar el borde, mesh.transform { points, move }; para alargarlo, mesh.extrude { edges: 'boundary' }; o dale antes grosor con mesh.solidify." })
  points = inner
  // Dos picos vecinos no pueden compartir su base: entre ellos queda siempre algo
  const star = starOf(m)
  let width = o.width
  for (const v of points) for (const u of neighbours(star, v)) if (u > v && points.has(u)) width = Math.min(width, 0.45 * v3.dist(m.vert(u), m.vert(v)))
  const N = vertexNormals(m), r = cornersLater().bevelCorners(m, points, { width, tag: `${o.tag}.base` })
  if (!r.corners) throw new KultureError("no_effect", "Ninguno de esos puntos se puede sacar: están en geometría no válida.", { hint: "Arréglala con mesh.repair, y comprueba con ask { what: 'health' }." })
  // Las caras de cada tapa son las que tienen más cerca su punto. En lo curvo son varias, en abanico: salen juntas
  const spots = [...points], mask = new Uint8Array(r.mesh.nf), group = new Int32Array(r.mesh.nf), name = `${o.tag}.base`
  for (let f = 0; f < r.mesh.nf; f++) if (r.mesh.regionOf(f) === name) {
    const c = r.mesh.faceCenter(f)
    let least = Infinity
    spots.forEach((v, i) => { const d = v3.dist(m.vert(v), c); if (d < least) { least = d; group[f] = i } })
    mask[f] = 1
  }
  return { mesh: extrudeAlong(r.mesh, mask, { ...o, scale: o.scale ?? 0 }, group, spots.map((v) => [N[v * 3], N[v * 3 + 1], N[v * 3 + 2]])), points: r.corners, width }
}

/**
 * Una extrusión sin paredes de sobra: donde la pared nueva está en el mismo plano que la cara de al lado, esa cara se alarga (o se encoge) y no queda
 * ninguna línea en medio. Si con eso la malla dejara de cerrar, se deja como estaba.
 */
export function flushWalls(m: PolyMesh, wall: string): PolyMesh {
  const { a, b, one, two, many } = m.edges().flat(), N = m.faceNormals(), up = Int32Array.from({ length: m.nf }, (_, f) => f), root = (f: number): number => { while (up[f] !== f) f = up[f] = up[up[f]]; return f }, isWall = (f: number): boolean => m.regionOf(f) === wall
  let any = false
  for (let e = 0; e < a.length; e++) {
    const f = one[e], g = two[e]
    if (many[e] !== 2 || isWall(f) === isWall(g)) continue
    const [w, o] = isWall(f) ? [f, g] : [g, f], cos = N[f * 3] * N[g * 3] + N[f * 3 + 1] * N[g * 3 + 1] + N[f * 3 + 2] * N[g * 3 + 2]
    if (Math.abs(cos) < 1 - 1e-9) continue
    // Hacia dentro, la pared queda del revés encima de la cara: las dos se restan
    up[root(w)] = root(o)
    any = true
  }
  if (!any) return m
  const sets = new Map<number, number[]>()
  for (let f = 0; f < m.nf; f++) { const r = root(f), l = sets.get(r); if (l) l.push(f); else sets.set(r, [f]) }
  const loops: { l: number[]; f: number }[] = []
  for (const list of sets.values()) {
    if (list.length === 1) { loops.push({ l: m.face(list[0]), f: list[0] }); continue }
    // El contorno de todas: los lados que no tienen su contrario
    const sides = new Set<number>(), next = new Map<number, number>()
    for (const f of list) m.face(f).forEach((x, i, v) => { const y = v[(i + 1) % v.length], back = y * m.nv + x; if (!sides.delete(back)) sides.add(x * m.nv + y) })
    for (const k of sides) { const x = Math.floor(k / m.nv); if (next.has(x)) return m; next.set(x, k % m.nv) }
    if (!next.size) continue
    const l: number[] = [], on = new Set<number>()
    for (let v = next.keys().next().value!; !on.has(v); v = next.get(v)!) { if (!next.has(v)) return m; on.add(v); l.push(v) }
    if (l.length !== next.size) return m
    loops.push({ l, f: list.find((f) => !isWall(f))! })
  }
  // Sobra el punto que en todas sus caras está en mitad de una recta, o es la punta de un ir y volver
  const uses = new Map<number, number[]>()
  loops.forEach(({ l }, i) => { for (const v of l) { const u = uses.get(v); if (u) u.push(i); else uses.set(v, [i]) } })
  /** 1, sigue recto; -1, da la vuelta; 0, dobla. */
  const bend = (l: readonly number[], v: number): number => { const i = l.indexOf(v), q = m.vert(v), d = v3.sub(q, m.vert(l[(i + l.length - 1) % l.length])), e = v3.sub(m.vert(l[(i + 1) % l.length]), q); return v3.len(v3.cross(d, e)) <= 1e-9 * v3.len(d) * v3.len(e) ? Math.sign(v3.dot(d, e)) || 1 : 0 }
  for (let again = true; again; ) {
    again = false
    for (const [v, of] of uses) if (of.every((i) => loops[i].l.length > 3 && bend(loops[i].l, v) !== 0)) { for (const i of of) loops[i].l.splice(loops[i].l.indexOf(v), 1); uses.delete(v); again = true }
  }
  if (loops.some(({ l }) => l.some((v) => bend(l, v) < 0))) return m
  const out = new MeshBuilder()
  out.appendVertices(m)
  for (const { l, f } of loops) out.face(l, m.regionOf(f), m.FM[f])
  const made = out.build(), was = m.edges().tally, now = made.edges().tally
  return now.open === was.open && now.crowded === was.crowded ? made : m
}

// ------------------------------------------------------------------ separar, girar, unir

/** Separa la malla por unas aristas: a cada lado queda su propio borde. Devuelve también qué vértices son de cada orilla. */
export function rip(m: PolyMesh, keys: ReadonlySet<number>): { mesh: PolyMesh; added: number } {
  const edges = m.edges(), [off, list] = m.vertexFaces(), P: number[] = [...m.P], FV = m.FV.slice()
  let added = 0
  const at = new Set<number>()
  for (const k of keys) for (const v of m.edgeFromKey(k)) at.add(v)
  for (const v of at) {
    const faces = [...list.subarray(off[v], off[v + 1])], up = new Map(faces.map((f) => [f, f])), root = (f: number): number => { while (up.get(f) !== f) f = up.get(f)!; return f }
    for (const f of faces) { const l = m.face(f), i = l.indexOf(v); for (const u of [l[(i + 1) % l.length], l[(i + l.length - 1) % l.length]]) { const k = m.edgeKey(v, u); if (!keys.has(k)) for (const g of edges.get(k)!) if (up.has(g)) up.set(root(g), root(f)) } }
    const own = new Map<number, number>()
    for (const f of faces) {
      const r = root(f)
      if (!own.has(r)) {
        own.set(r, own.size ? P.length / 3 : v)
        if (own.size > 1) { P.push(m.P[v * 3], m.P[v * 3 + 1], m.P[v * 3 + 2]); added++ }
      }
      for (let k = m.FO[f]; k < m.FO[f + 1]; k++) if (m.FV[k] === v) FV[k] = own.get(r)!
    }
  }
  return { mesh: new PolyMesh(P, m.FO, FV, m.FR, m.FM, m.regions, m.soft), added }
}

/** Gira aristas: la que parte dos caras por un sitio las parte por el siguiente. Devuelve cuántas se han podido. */
export function turnEdges(m: PolyMesh, keys: Iterable<number>, back = false): { mesh: PolyMesh; turned: number } {
  const edges = m.edges(), faces = new Map<number, number[]>(), touched = new Set<number>(), taken = new Set<number>(edges.keys())
  let turned = 0
  for (const k of keys) {
    const pair = edges.get(k)!
    // Una cara no entra en dos giros a la vez: el segundo la encontraría cambiada
    if (pair.length !== 2 || pair.some((f) => touched.has(f))) continue
    const [a, b] = m.edgeFromKey(k), v = m.face(pair[0]), [f, g] = v[(v.indexOf(a) + 1) % v.length] === b ? pair : [pair[1], pair[0]], F = m.face(f), G = m.face(g), i = F.indexOf(a), j = G.indexOf(b)
    // El contorno de las dos juntas, desde b: lo de f hasta a, y lo de g hasta b
    const left = Array.from({ length: F.length - 1 }, (_, n) => F[(i + 1 + n) % F.length]), right = Array.from({ length: G.length - 1 }, (_, n) => G[(j + 1 + n) % G.length]), all = [...left, ...right], step = back ? all.length - 1 : 1
    const x = all[step % all.length], y = all[(left.length + step) % all.length]
    if (x === y || taken.has(m.edgeKey(x, y))) continue
    const ix = all.indexOf(x), iy = all.indexOf(y), go = (from: number, to: number): number[] => { const out: number[] = []; for (let n = from; ; n = (n + 1) % all.length) { out.push(all[n]); if (n === to) return out } }
    const p = go(ix, iy), q = go(iy, ix)
    if (p.length < 3 || q.length < 3) continue
    taken.add(m.edgeKey(x, y))
    faces.set(f, p)
    faces.set(g, q)
    touched.add(f).add(g)
    turned++
  }
  if (!turned) return { mesh: m, turned }
  const b = new MeshBuilder()
  b.appendVertices(m)
  for (let f = 0; f < m.nf; f++) { const l = faces.get(f); if (l) b.face(l, m.regionOf(f), m.FM[f]); else b.copyFace(m, f) }
  return { mesh: b.build(), turned }
}

/** Funde vértices: cada uno pasa a ser el que diga `to`. Las caras que se quedan sin anchura y las que se quedan repetidas espalda con espalda, se van. */
export function fuse(m: PolyMesh, to: Int32Array, P?: ArrayLike<number>): PolyMesh {
  const b = new MeshBuilder(), back = new Map<string, number>(), loops: { l: number[]; f: number; same?: boolean }[] = [], hot = new Uint8Array(m.nv), still = new Uint8Array(m.nf), all = P ?? m.P
  for (let i = 0; i < m.nv * 3; i++) b.P.push(all[i])
  for (let v = 0; v < m.nv; v++) if (to[v] !== v) hot[v] = hot[to[v]] = 1
  // Solo cambian las que tocan algo que se junta: las demás pasan sin más
  for (let f = 0; f < m.nf; f++) {
    let near = false
    for (let k = m.FO[f]; k < m.FO[f + 1] && !near; k++) near = hot[m.FV[k]] === 1
    if (!near) { still[f] = 1; continue }
    const v = m.face(f)
    if (!v.some((x) => to[x] !== x)) { loops.push({ l: v, f, same: true }); continue }
    for (const l of cleanLoops(v.map((x) => to[x]))) loops.push({ l, f })
  }
  const turned = (l: number[]): number[] => { const low = l.indexOf(Math.min(...l)); return [...l.slice(low), ...l.slice(0, low)] }
  loops.forEach(({ l }, i) => {
    if (l.length > 4) return
    const t = turned(l), twin = [t[0], ...t.slice(1).reverse()].join(","), key = t.join(","), other = back.get(twin)
    if (other !== undefined && loops[other].l.length) { loops[other].l = []; loops[i].l = [] } else back.set(key, i)
  })
  for (let f = 0, i = 0; f < m.nf; f++) {
    if (still[f]) { b.copyFace(m, f); continue }
    for (; i < loops.length && loops[i].f === f; i++) if (loops[i].l.length) b.face(loops[i].l, m.regionOf(f), m.FM[f], loops[i].same ? m.softOf(f) : undefined)
  }
  return b.build()
}

/** Une grupos de vértices en uno: en medio de todos, o donde se diga. */
export function mergePoints(m: PolyMesh, groups: readonly (readonly number[])[], at?: Vec3): { mesh: PolyMesh; merged: number } {
  const to = Int32Array.from({ length: m.nv }, (_, v) => v), P = m.P.slice()
  let merged = 0
  for (const g of groups) {
    const c = at ?? v3.scale(g.reduce((s, v) => v3.add(s, m.vert(v)), [0, 0, 0] as Vec3), 1 / g.length)
    for (const v of g) to[v] = g[0]
    P.set(c, g[0] * 3)
    merged += g.length - 1
  }
  return { mesh: fuse(m, to, P), merged }
}
/** Grupos de vértices unidos entre sí por aristas: por las de `along`, o por cualquiera que vaya de uno a otro. */
export function clumps(m: PolyMesh, picked: ReadonlySet<number>, along?: ReadonlySet<number>): number[][] {
  const s = starOf(m), seen = new Set<number>(), out: number[][] = []
  for (const seed of picked) if (!seen.has(seed)) {
    const g = [seed]
    seen.add(seed)
    for (let i = 0; i < g.length; i++) for (const u of neighbours(s, g[i])) if (picked.has(u) && !seen.has(u) && (!along || along.has(m.edgeKey(g[i], u)))) { seen.add(u); g.push(u) }
    out.push(g)
  }
  return out
}

/** Quita aristas y puntos sin dejar hueco: las caras que separaban se funden en una. Los puntos que se quedan en mitad de una línea también se van. */
export function dissolve(m: PolyMesh, o: { edges?: ReadonlySet<number>; points?: ReadonlySet<number> }): { mesh: PolyMesh; removed: number } {
  const edges = m.edges(), up = Int32Array.from({ length: m.nf }, (_, f) => f), root = (f: number): number => { while (up[f] !== f) f = up[f] = up[up[f]]; return f }, near = new Set<number>(o.points ?? []), busy = new Uint8Array(m.nf)
  const join = (k: number): void => { const f = edges.get(k)!; if (f.length === 2) { up[root(f[1])] = root(f[0]); busy[f[0]] = busy[f[1]] = 1 } }
  for (const k of o.edges ?? []) { join(k); for (const v of m.edgeFromKey(k)) near.add(v) }
  if (o.points) { const s = starOf(m); for (const v of o.points) if (s.from[v + 1] - s.from[v] > 2) for (const u of neighbours(s, v)) join(m.edgeKey(v, u)) }
  const r = melt(m.P, m.FO, m.FV, m.nv, Int32Array.from({ length: m.nf }, (_, f) => (busy[f] ? root(f) : -1))), FO = r?.FO ?? m.FO, FV = r?.FV ?? m.FV, from = r?.from ?? Int32Array.from({ length: m.nf }, (_, f) => f)
  // Los que ya solo tocan dos aristas
  const seen = new Map<number, Set<number>>()
  for (let f = 0; f + 1 < FO.length; f++) for (let a = FO[f], b = FO[f + 1], k = a; k < b; k++) if (near.has(FV[k])) { const l = seen.get(FV[k]) ?? new Set<number>(); l.add(FV[k + 1 < b ? k + 1 : a]).add(FV[k > a ? k - 1 : b - 1]); seen.set(FV[k], l) }
  const drop = new Set([...seen].filter(([, l]) => l.size === 2).map(([v]) => v))
  for (let again = true; again; ) {
    again = false
    for (let f = 0; f + 1 < FO.length; f++) { const l = FV.subarray(FO[f], FO[f + 1]); if (l.reduce((n, v) => n + +!drop.has(v), 0) < 3) for (const v of l) if (drop.delete(v)) again = true }
  }
  if (!r && !drop.size) return { mesh: m, removed: 0 }
  const b = new MeshBuilder()
  b.appendVertices(m)
  const own: number[] = []
  for (let f = 0; f + 1 < FO.length; f++) if (b.face([...FV.subarray(FO[f], FO[f + 1])].filter((v) => !drop.has(v)), m.regionOf(from[f]), m.FM[from[f]]) >= 0) own.push(from[f])
  const mesh = carried(b.build(), m, (f) => own[f])
  return { mesh, removed: m.edges().size - mesh.edges().size }
}
