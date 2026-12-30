// Booleanas de mallas pesadas, solo por donde se cruzan. De dos esferas de cien mil caras que se unen, las que se cortan son unas pocas de miles: las demás se
// quedan enteras o se van enteras. Manifold (boolean.ts) lo rehace todo cada vez; aquí se busca qué caras se cortan, se parten solo esas (con la cuchilla) y a
// cada trozo se le mira si queda dentro o fuera de los demás.
//
// Vale cuando las superficies se cruzan limpiamente. Si en algún punto se rozan (un vértice justo en una cara, dos aristas que se tocan: pasa siempre que dos
// piezas comparten un plano de simetría), se corren una pizca para decidir por dónde va el corte. Si van a ras, o si algo no casa al final, devuelve null y lo
// hace Manifold, que para eso está.

import { type Vec3, boxCenter, v3 } from "../math/vec.ts"
import { type BoolMode, type BoolPart, type BoolResult, type OpenAs, booleanMeshes, mayOverlap, solidVolume } from "./boolean.ts"
import { straight } from "./melt.ts"
import { mergeFaces } from "./cleanup.ts"
import type { Knot, Leg } from "./knife.ts"
import { PolyMesh, triangulateFace } from "./mesh.ts"
import { part as someOf, shells, solids as solidsOf } from "./pieces.ts"
import { softened } from "./soft.ts"
import { warped } from "./warp.ts"
import { lazily } from "../core/lazy.ts"

const knife = lazily(import.meta.url)<typeof import("./knife.ts")>("./knife.ts")

/** Desde cuántas caras compensa mirar primero por dónde se cruzan. */
const HEAVY = 20_000
/** La booleana de siempre (booleanMeshes), y con mallas pesadas que se cruzan limpiamente, solo por donde se cortan. */
export function combine(mode: BoolMode, parts: BoolPart[], open: OpenAs = "sheet"): BoolResult {
  return local(mode, parts) ?? booleanMeshes(mode, parts, open)
}
function local(mode: BoolMode, parts: readonly BoolPart[]): BoolResult | null {
  if (parts.reduce((n, p) => n + p.mesh.nf, 0) < HEAVY) return null
  const solids: Solid[] = [], volumes: number[] = []
  for (const p of parts) {
    const { open, crowded } = p.mesh.edges().tally
    if (!p.mesh.nf || open || crowded || mayOverlap(p.mesh)) return null
    const placed = p.matrix ? p.mesh.transformed(p.matrix) : p.mesh, v = placed.volume()
    if (!(v > 0)) return null
    volumes.push(v)
    solids.push({ mesh: p.mesh, placed, smooth: p.smooth, region: p.region, material: p.material })
  }
  const r = graft(mode, solids, parts[0].smooth ?? 30)
  return r && { mesh: r.mesh, facesFrom: r.facesFrom, volume: r.mesh.volume(), volumes, open: [], turned: [] }
}

/** Lo que ocupa de verdad una malla cerrada hecha de piezas que se pisan, sin contar dos veces lo que comparten. null si no se puede saber. */
export function volumeOnce(m: PolyMesh): number | null {
  const s = m.nf < HEAVY ? null : shells(m), list = s ? solidsOf(m, s) : []
  return (list.length > 1 ? local("union", list.map((faces, i) => ({ name: `pieza ${i + 1}`, mesh: someOf(m, faces) })))?.volume : undefined) ?? solidVolume(m)
}

export type Solid = { /** Su malla, cerrada y con las caras hacia fuera. */ mesh: PolyMesh; /** La misma, en el sitio en el que se opera. */ placed: PolyMesh; /** Dónde está de verdad, si `placed` se ha corrido una pizca. */ exact?: PolyMesh; smooth?: number; region?: (name: string) => string; material?: (slot: number) => number }
export type Grafted = { mesh: PolyMesh; /** Cuántas caras han quedado de cada pieza. */ facesFrom: number[] }

/** Con más parte de las caras cortadas que esta, no compensa. */
const SHARE = 0.15
/** Casillas por lado para descartar lo que queda lejos de otra pieza. */
const CELLS = 96

export function graft(mode: BoolMode, solids: readonly Solid[], smooth: number, share = SHARE): Grafted | null {
  const near = candidates(solids.map((s) => s.placed)), box = solids.map((s) => s.placed.bbox()), size = Math.max(...box.map((b) => v3.dist(b.min, b.max)))
  // Dos piezas centradas en el mismo plano casi seguro que se rozan en él: con esas no se prueba antes tal cual
  const level = (a: Vec3, b: Vec3): boolean => a.some((x, k) => Math.abs(x - b[k]) <= 1e-9 * size), mid = box.map((b) => boxCenter(b)), first = mid.some((m, i) => i > 0 && level(m, mid[0])) ? "grazes" : attempt(mode, solids, near, smooth, share)
  if (first !== "grazes") return first
  // Cada pieza, treinta millonésimas de milímetro por metro en una dirección que no sea la de ningún eje; los vértices que ya había no se mueven en el resultado
  for (const by of [3e-8, 1.1e-7]) {
    const r = attempt(mode, solids.map((s, i) => {
      if (!i) return s
      const a = i * 2.399963 + by * 1e8, z = 1 - (2 * ((i * 0.618034 + 0.137) % 1)), w = Math.sqrt(1 - z * z), P = s.placed.P.slice(), d = [w * Math.cos(a), w * Math.sin(a), z].map((x) => x * by * size)
      for (let k = 0; k < P.length; k++) P[k] += d[k % 3]
      return { ...s, exact: s.placed, placed: s.placed.withPositions(P) }
    }), near, smooth, share)
    if (r !== "grazes") return r
  }
  return null
}
function attempt(mode: BoolMode, solids: readonly Solid[], near: readonly number[][], smooth: number, share: number): Grafted | null | "grazes" {
  const n = solids.length, boxes = solids.map((s) => s.placed.bbox()), lo: Vec3 = [Infinity, Infinity, Infinity], hi: Vec3 = [-Infinity, -Infinity, -Infinity]
  for (const b of boxes) for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], b.min[k]); hi[k] = Math.max(hi[k], b.max[k]) }
  const size = v3.dist(lo, hi), eps = 1e-10 * size
  let total = 0, many = 0
  for (let i = 0; i < n; i++) { total += solids[i].placed.nf; many += near[i].length }
  if (many > total * 2 * share) return null
  // Las caras que pueden cortarse, juntas en una malla. Las alabeadas, en sus triángulos: ellas mismas no son una cara plana que cortar
  const S = gathered(solids.map((s) => s.placed), near), legs = crossings(S, lo, hi, eps)
  if (typeof legs === "string") return legs === "flush" ? null : "grazes"
  const hit = new Uint8Array(S.mesh.nf)
  for (const l of legs) hit[l.f] = 1
  // Una cara alabeada entra entera, aunque solo se corte uno de sus triángulos
  const units = new Set<string>()
  for (let f = 0; f < S.mesh.nf; f++) if (hit[f]) units.add(`${S.part[f]}:${S.face[f]}`)
  const keep: number[] = []
  let cutFaces = 0
  for (let f = 0; f < S.mesh.nf; f++) if (hit[f] || (S.bent[f] && units.has(`${S.part[f]}:${S.face[f]}`))) { hit[f] = 1; keep.push(f); cutFaces++ }
  if (cutFaces > total * share) return null
  const own = new Int32Array(S.mesh.nf).fill(-1)
  keep.forEach((f, i) => (own[f] = i))
  // Solo ellas, con sus vértices: `home`, de qué pieza y de qué vértice suyo sale cada uno
  const local = new Map<number, number>(), home: number[] = [], P: number[] = [], FO = [0], FV: number[] = []
  for (const f of keep) { for (let k = S.mesh.FO[f]; k < S.mesh.FO[f + 1]; k++) { const v = S.mesh.FV[k]; let q = local.get(v); if (q === undefined) { local.set(v, (q = home.length)); home.push(v); P.push(S.mesh.P[v * 3], S.mesh.P[v * 3 + 1], S.mesh.P[v * 3 + 2]) } FV.push(q) } FO.push(FV.length) }
  const zeros = new Uint16Array(keep.length), band = new PolyMesh(P, FO, FV, zeros, zeros, [""]), moved = new Map<Knot, Knot>()
  const shifted = (k: Knot): Knot => { let q = moved.get(k); if (!q) moved.set(k, (q = k.edge ? { p: k.p, edge: [local.get(k.edge[0])!, local.get(k.edge[1])!] } : k)); return q }
  const cut = legs.length ? knife().slit(band, legs.map((l) => ({ a: shifted(l.a), b: shifted(l.b), f: own[l.f] })), 1e-3 * eps) : { mesh: band, line: new Set<number>(), from: keep.map((_, i) => i) }
  if (!cut) return null
  const { mesh: C } = cut, piece = (c: number): number => S.part[keep[cut.from[c]]], source = (c: number): number => S.face[keep[cut.from[c]]]

  // ---- qué va unido: lo que no se ha tocado de cada pieza, y los trozos, sin pasar por las líneas de corte
  const first = new Int32Array(n + 1)
  for (let i = 0; i < n; i++) first[i + 1] = first[i] + solids[i].placed.nf
  const up = new Int32Array(first[n] + C.nf)
  for (let i = 0; i < up.length; i++) up[i] = i
  const root = (x: number): number => { while (up[x] !== x) x = up[x] = up[up[x]]; return x }, join = (a: number, b: number): void => { const x = root(a), y = root(b); if (x !== y) up[x > y ? x : y] = x > y ? y : x }
  const taken = new Uint8Array(first[n])
  for (const f of keep) taken[first[S.part[f]] + S.face[f]] = 1
  const rims = solids.map(() => new Map<number, number>())
  for (let i = 0; i < n; i++) {
    const { a, b, one, two } = solids[i].mesh.edges().flat(), base = first[i]
    for (let e = 0; e < a.length; e++) {
      const f = base + one[e], g = base + two[e]
      if (!taken[f] && !taken[g]) join(f, g)
      else if (taken[f] !== taken[g]) rims[i].set(a[e] * solids[i].placed.nv + b[e], taken[f] ? g : f)
    }
  }
  const E = C.edges().flat(), links: { x: number; y: number; e: number }[] = [], beyond = (e: number): number | undefined => {
    const u = E.a[e], v = E.b[e]
    if (u >= home.length || v >= home.length) return undefined
    const [i, p] = S.vertex(home[u]), [, q] = S.vertex(home[v])
    return rims[i].get(Math.min(p, q) * solids[i].placed.nv + Math.max(p, q))
  }
  const outer = new Map<number, number>()
  for (let e = 0; e < E.a.length; e++) {
    if (E.many[e] === 1) {
      const g = beyond(e)
      if (g === undefined) return null
      join(first[n] + E.one[e], g)
      outer.set(e, g)
      continue
    }
    if (E.many[e] !== 2) return null
    if (cut.line.has(C.edgeKey(E.a[e], E.b[e]))) links.push({ x: E.one[e], y: E.two[e], e })
    else join(first[n] + E.one[e], first[n] + E.two[e])
  }

  // ---- dentro o fuera: a un lado y a otro de cada línea solo cambia una cosa, estar dentro de la pieza que la ha cortado
  const legsOf = new Map<number, Mark[]>()
  legs.forEach((l) => { const f = own[l.f], list = legsOf.get(f); if (list) list.push(l); else legsOf.set(f, [l]) })
  const flips = new Map<number, { to: number; by: number; into: boolean }[]>(), FN = S.mesh.faceNormals(), passes = new Map<number, number>()
  for (const { x, y, e } of links) {
    const list = legsOf.get(cut.from[x]), a = E.a[e] * 3, b = E.b[e] * 3, Q = C.P
    if (!list) return null
    let best = list[0]
    if (list.length > 1) {
      const mx = (Q[a] + Q[b]) / 2, my = (Q[a + 1] + Q[b + 1]) / 2, mz = (Q[a + 2] + Q[b + 2]) / 2
      let least = Infinity
      for (const l of list) {
        const p = l.a.p, q = l.b.p, dx = q[0] - p[0], dy = q[1] - p[1], dz = q[2] - p[2], t = Math.min(1, Math.max(0, ((mx - p[0]) * dx + (my - p[1]) * dy + (mz - p[2]) * dz) / (dx * dx + dy * dy + dz * dz || 1))), off = Math.hypot(p[0] + dx * t - mx, p[1] + dy * t - my, p[2] + dz * t - mz)
        if (off < least) { least = off; best = l }
      }
      if (least > 100 * eps) return null
    }
    // Hacia dónde queda cada trozo mirado desde la línea, contra hacia dónde mira la cara que lo corta
    let ahead = false
    for (let k = C.FO[x], end = C.FO[x + 1], k0 = k; k < end; k++) if (C.FV[k] * 3 === a) ahead = C.FV[k + 1 < end ? k + 1 : k0] * 3 === b
    const sign = ahead ? 1 : -1, dx = Q[b] - Q[a], dy = Q[b + 1] - Q[a + 1], dz = Q[b + 2] - Q[a + 2], g = best.f * 3, NX = FN[g], NY = FN[g + 1], NZ = FN[g + 2], into = sign * ((NY * dz - NZ * dy) * best.n[0] + (NZ * dx - NX * dz) * best.n[1] + (NX * dy - NY * dx) * best.n[2]) < 0
    const rx = root(first[n] + x), ry = root(first[n] + y), by = best.by
    if (rx === ry) return null
    // Una línea son muchos tramos entre los mismos dos lados: con uno basta, si los demás dicen lo mismo
    const pass = (rx < ry ? rx : ry) * up.length + (rx < ry ? ry : rx), way = (by + 1) * (rx < ry === into ? 1 : -1), old = passes.get(pass)
    if (old === way) continue
    if (old !== undefined) return null
    passes.set(pass, way)
    for (const [from, to, enters] of [[rx, ry, !into], [ry, rx, into]] as const) { const l = flips.get(from); if (l) l.push({ to, by, into: enters }); else flips.set(from, [{ to, by, into: enters }]) }
  }
  const within = new Map<number, Set<number>>(), whose = new Map<number, number>()
  const place = (r: number, i: number, p: Vec3): boolean => {
    const set = new Set<number>(), told = new Set<number>(), seen = new Set([r]), walk = [r]
    // De las piezas que cortan esta superficie lo dice la primera línea suya que se encuentra; solo hay que preguntar por las demás
    for (let q = 0; q < walk.length; q++) for (const { to, by, into } of flips.get(walk[q]) ?? []) { if (!told.has(by)) { told.add(by); if (!into) set.add(by) } if (!seen.has(to)) { seen.add(to); walk.push(to) } }
    for (let j = 0; j < n; j++) if (j !== i && !told.has(j)) {
      const { min, max } = boxes[j]
      if (p[0] < min[0] || p[0] > max[0] || p[1] < min[1] || p[1] > max[1] || p[2] < min[2] || p[2] > max[2]) continue
      const is = holds(solids[j].placed, p, eps)
      if (is === null) return false
      if (is) set.add(j)
    }
    within.set(r, set)
    const queue = [r]
    while (queue.length) {
      const x = queue.pop()!, mine = within.get(x)!
      for (const { to, by, into } of flips.get(x) ?? []) {
        if (mine.has(by) === into) return false
        const next = new Set(mine), known = within.get(to)
        if (into) next.add(by)
        else next.delete(by)
        if (known) { if (known.size !== next.size || [...next].some((q) => !known.has(q))) return false; continue }
        within.set(to, next)
        queue.push(to)
      }
    }
    return true
  }
  // De cada trozo, un punto suyo que no esté en una línea: se mira una vez y lo demás se deduce
  for (let i = 0; i < n; i++) for (let f = first[i]; f < first[i + 1]; f++) {
    if (taken[f]) continue
    const r = root(f)
    if (whose.has(r)) continue
    whose.set(r, i)
    if (!within.has(r) && !place(r, i, solids[i].placed.faceCenter(f - first[i]))) return null
  }
  for (let c = 0; c < C.nf; c++) {
    const r = root(first[n] + c)
    if (whose.has(r)) continue
    whose.set(r, piece(c))
    if (!within.has(r)) { const p = middleOf(C, c); if (!place(r, piece(c), p)) return null }
  }
  const stays = new Map<number, boolean>()
  for (const [r, set] of within) { const i = whose.get(r)!; stays.set(r, mode === "union" ? set.size === 0 : mode === "intersect" ? set.size === n - 1 : i === 0 ? set.size === 0 : set.size === 1 && set.has(0)) }
  const flipped = (i: number): boolean => mode === "difference" && i > 0

  // ---- los trozos que se quedan, cosidos entre sí: lo que era un punto de cada superficie pasa a ser uno
  const whole = home.length, weld = new Int32Array(C.nv), used = new Uint8Array(C.nv)
  for (const { e } of links) used[E.a[e]] = used[E.b[e]] = 1
  for (let v = 0; v < whole; v++) if (used[v]) return null
  // Los dos de cada sitio salen de la misma cuenta; donde se cruzan tres piezas, de tres, que redondean distinto
  const line = Array.from(used.keys()).filter((v) => used[v]).sort((a, b) => C.P[a * 3] - C.P[b * 3])
  for (let v = 0; v < C.nv; v++) weld[v] = v
  for (let i = 0; i < line.length; i++) {
    const v = line[i], x = C.P[v * 3], y = C.P[v * 3 + 1], z = C.P[v * 3 + 2]
    if (weld[v] !== v) continue
    for (let j = i + 1; j < line.length && C.P[line[j] * 3] - x <= 50 * eps; j++) { const u = line[j]; if (weld[u] === u && Math.abs(C.P[u * 3 + 1] - y) <= 50 * eps && Math.abs(C.P[u * 3 + 2] - z) <= 50 * eps) weld[u] = v }
  }
  const kept: number[] = [], sFO = [0], sFV: number[] = [], sides = new Map<number, number>()
  for (let c = 0; c < C.nf; c++) {
    if (!stays.get(root(first[n] + c))) continue
    let l = C.face(c).map((v) => weld[v])
    l = l.filter((v, i) => v !== l[(i + 1) % l.length])
    if (l.length < 3) continue
    if (flipped(piece(c))) l.reverse()
    l.forEach((v, i) => { const w = l[(i + 1) % l.length], back = w * C.nv + v; if (sides.has(back)) { const k = sides.get(back)! - 1; if (k) sides.set(back, k); else sides.delete(back) } else sides.set(v * C.nv + w, (sides.get(v * C.nv + w) ?? 0) + 1) })
    kept.push(c)
    sFV.push(...l)
    sFO.push(sFV.length)
  }
  // Lo que queda sin pareja tiene que ser justo el borde con lo que no se ha tocado
  for (const [k, times] of sides) { const u = Math.floor(k / C.nv), v = k % C.nv, e = C.edges().between(Math.min(u, v), Math.max(u, v)), g = e < 0 ? undefined : outer.get(e); if (times !== 1 || g === undefined || !stays.get(root(g))) return null }
  const slots = kept.map((c) => S.mesh.FM[keep[cut.from[c]]]), groups = intact(S, kept.map((c) => keep[cut.from[c]]), kept.map((c) => C.faceSize(c)), solids)
  const tidy = tidied(new PolyMesh(C.P, sFO, sFV, Int32Array.from(kept.keys(), (i) => i + 1), slots, ["", ...kept.map(String)]), groups, whole)
  return assemble(solids, { mode, first, taken, stays, root, S, home, whole, C, keep, cut, tidy, flipped, smooth })
}

/** Las alabeadas de las que están todos los triángulos, sin cortar, vuelven a ser una cara: el mismo número para los suyos. */
function intact(S: Gathered, faces: readonly number[], sizes: readonly number[], solids: readonly Solid[]): Int32Array {
  const seen = new Map<number, number>(), name = (f: number): number => f - S.nth[f]
  faces.forEach((f, i) => { if (S.bent[f]) seen.set(name(f), (seen.get(name(f)) ?? 0) + (sizes[i] === 3 ? 1 : 1e6)) })
  return Int32Array.from(faces, (f) => (S.bent[f] && seen.get(name(f)) === solids[S.part[f]].placed.faceSize(S.face[f]) - 2 ? name(f) : -1))
}

/** Un punto de dentro de una cara. */
function middleOf(m: PolyMesh, f: number): Vec3 {
  const t: number[] = []
  triangulateFace(m, f, t)
  let best = 0, big = -1
  for (let i = 0; i < t.length; i += 3) { const s = v3.len(v3.cross(v3.sub(m.vert(t[i + 1]), m.vert(t[i])), v3.sub(m.vert(t[i + 2]), m.vert(t[i])))); if (s > big) { big = s; best = i } }
  return v3.scale(v3.add(v3.add(m.vert(t[best]), m.vert(t[best + 1])), m.vert(t[best + 2])), 1 / 3)
}

/** Las caras de cada pieza que comparten casilla con las de otra: las demás no pueden cortar nada. */
function candidates(meshes: readonly PolyMesh[]): number[][] {
  const boxes = meshes.map((m) => m.bbox()), lo = [0, 1, 2].map((k) => Math.min(...boxes.map((b) => b.min[k]))), hi = [0, 1, 2].map((k) => Math.max(...boxes.map((b) => b.max[k])))
  const h = Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) / CELLS || 1, dim = [0, 1, 2].map((k) => Math.floor((hi[k] - lo[k]) / h) + 1), grid = new Int32Array(dim[0] * dim[1] * dim[2])
  const meets = meshes.map((_, i) => boxes.filter((b, j) => j !== i && [0, 1, 2].every((k) => b.min[k] <= boxes[i].max[k] && b.max[k] >= boxes[i].min[k]))), R = new Int32Array(6), pad = 1e-3
  const cellsOf = (m: PolyMesh, f: number): boolean => {
    const { P, FO, FV } = m
    for (let k = 0; k < 3; k++) {
      let a = Infinity, b = -Infinity
      for (let c = FO[f]; c < FO[f + 1]; c++) { const x = P[FV[c] * 3 + k]; if (x < a) a = x; if (x > b) b = x }
      R[k] = Math.max(0, Math.floor((a - lo[k]) / h - pad))
      R[k + 3] = Math.min(dim[k] - 1, Math.floor((b - lo[k]) / h + pad))
    }
    return true
  }
  /** ¿Toca la caja de alguna otra pieza? */
  const apart = (m: PolyMesh, f: number, others: typeof boxes): boolean => {
    const { P, FO, FV } = m
    let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity
    for (let c = FO[f]; c < FO[f + 1]; c++) { const p = FV[c] * 3, x = P[p], y = P[p + 1], z = P[p + 2]; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; if (z < z0) z0 = z; if (z > z1) z1 = z }
    for (const b of others) if (x0 <= b.max[0] && x1 >= b.min[0] && y0 <= b.max[1] && y1 >= b.min[1] && z0 <= b.max[2] && z1 >= b.min[2]) return false
    return true
  }
  // Contra muchas cajas se tarda más en mirarlas que en ir derecho a las casillas
  const some = meshes.map((m, i) => { const out: number[] = [], few = meets[i].length < 6; if (meets[i].length) for (let f = 0; f < m.nf; f++) if (!few || !apart(m, f, meets[i])) out.push(f); return out })
  some.forEach((list, i) => { for (const f of list) { cellsOf(meshes[i], f); for (let z = R[2]; z <= R[5]; z++) for (let y = R[1]; y <= R[4]; y++) for (let x = R[0], c = (z * dim[1] + y) * dim[0] + x; x <= R[3]; x++, c++) grid[c] = grid[c] === 0 || grid[c] === i + 1 ? i + 1 : -1 } })
  return some.map((list, i) => list.filter((f) => { cellsOf(meshes[i], f); for (let z = R[2]; z <= R[5]; z++) for (let y = R[1]; y <= R[4]; y++) for (let x = R[0], c = (z * dim[1] + y) * dim[0] + x; x <= R[3]; x++, c++) if (grid[c] < 0) return true; return false }))
}

/** Unas caras de varias piezas en una sola malla. `part` y `face`: de dónde sale cada una; `bent`: es un triángulo de una alabeada, el `nth`. */
type Gathered = { mesh: PolyMesh; part: number[]; face: number[]; bent: Uint8Array; nth: Int32Array; /** De qué pieza y de qué vértice suyo sale cada uno. */ vertex: (v: number) => [number, number] }
function gathered(meshes: readonly PolyMesh[], near: readonly number[][]): Gathered {
  const P: number[] = [], FO = [0], FV: number[] = [], FM: number[] = [], part: number[] = [], face: number[] = [], nth: number[] = [], bent: number[] = [], who: number[] = [], id: number[] = []
  meshes.forEach((m, i) => {
    const at = new Map<number, number>(), use = (v: number): number => { let q = at.get(v); if (q === undefined) { at.set(v, (q = who.length)); who.push(i); id.push(v); P.push(m.P[v * 3], m.P[v * 3 + 1], m.P[v * 3 + 2]) } return q }
    for (const f of near[i]) {
      const loops: number[][] = [], bends = warped(m, f)
      if (bends) { const t: number[] = []; triangulateFace(m, f, t); for (let k = 0; k < t.length; k += 3) loops.push([t[k], t[k + 1], t[k + 2]]) } else loops.push(m.face(f))
      loops.forEach((l, k) => { for (const v of l) FV.push(use(v)); FO.push(FV.length); FM.push(m.FM[f]); part.push(i); face.push(f); nth.push(k); bent.push(+bends) })
    }
  })
  return { mesh: new PolyMesh(P, FO, FV, new Uint16Array(FM.length), FM, [""]), part, face, bent: Uint8Array.from(bent), nth: Int32Array.from(nth), vertex: (v) => [who[v], id[v]] }
}

/** Un tramo de corte: además, qué pieza lo hace y hacia dónde mira la cara suya que corta. */
type Mark = Leg & { by: number; n: Vec3 }
/** Por dónde se cortan las caras de piezas distintas; o por qué no se puede decir: van a ras, o se rozan en algún punto. */
function crossings(S: Gathered, lo: Vec3, hi: Vec3, eps: number): Mark[] | "flush" | "grazes" {
  const m = S.mesh, { P } = m, T: number[] = [], F: number[] = [], some: number[] = []
  for (let f = 0; f < m.nf; f++) { some.length = 0; triangulateFace(m, f, some); for (let k = 0; k < some.length; k += 3) { T.push(some[k] * 3, some[k + 1] * 3, some[k + 2] * 3); F.push(f) } }
  const nt = F.length, N = new Float64Array(nt * 4), box = new Float64Array(nt * 6), ras = 5e3 * eps
  let wide = 0
  for (let t = 0; t < nt; t++) {
    const a = T[t * 3], b = T[t * 3 + 1], c = T[t * 3 + 2], x1 = P[b] - P[a], y1 = P[b + 1] - P[a + 1], z1 = P[b + 2] - P[a + 2], x2 = P[c] - P[a], y2 = P[c + 1] - P[a + 1], z2 = P[c + 2] - P[a + 2], x = y1 * z2 - z1 * y2, y = z1 * x2 - x1 * z2, z = x1 * y2 - y1 * x2, l = Math.hypot(x, y, z)
    // Una aguja sin área no tiene plano con el que cortar
    if (!(l > eps * eps)) return "flush"
    N[t * 4] = x / l; N[t * 4 + 1] = y / l; N[t * 4 + 2] = z / l
    N[t * 4 + 3] = (x * P[a] + y * P[a + 1] + z * P[a + 2]) / l
    // Con holgura, para que dos caras a ras se encuentren aunque queden a una pizca
    for (let k = 0; k < 3; k++) { box[t * 6 + k] = Math.min(P[a + k], P[b + k], P[c + k]) - ras; box[t * 6 + 3 + k] = Math.max(P[a + k], P[b + k], P[c + k]) + ras; wide += box[t * 6 + 3 + k] - box[t * 6 + k] }
  }
  // Casillas del tamaño de un triángulo. Primero se mira en cuáles hay de más de una pieza; solo esas hacen lista, y cada pareja se mira en la primera que comparte
  const h = Math.max((wide / (3 * nt || 1)) * 1.5, Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) / 1000) || 1, C = new Int32Array(nt * 6)
  let fill = 0
  for (let t = 0; t < nt; t++) {
    for (let k = 0; k < 6; k++) C[t * 6 + k] = Math.floor((box[t * 6 + k] - lo[k % 3]) / h)
    fill += (C[t * 6 + 3] - C[t * 6] + 1) * (C[t * 6 + 4] - C[t * 6 + 1] + 1) * (C[t * 6 + 5] - C[t * 6 + 2] + 1)
    if (fill > 4e6) return "flush"
  }
  let bits = 1024
  while (bits < fill * 2) bits *= 2
  const key = new Float64Array(bits).fill(-1), who = new Int32Array(bits), slot = (x: number, y: number, z: number): number => { const k = (z * 4096 + y) * 4096 + x; let q = (Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791)) & (bits - 1); while (key[q] !== k && key[q] >= 0) q = (q + 1) & (bits - 1); if (key[q] < 0) key[q] = k; return q }
  for (let t = 0; t < nt; t++) { const p = S.part[F[t]] + 1, o = t * 6; for (let z = C[o + 2]; z <= C[o + 5]; z++) for (let y = C[o + 1]; y <= C[o + 4]; y++) for (let x = C[o]; x <= C[o + 3]; x++) { const q = slot(x, y, z); who[q] = who[q] === 0 || who[q] === p ? p : -1 } }
  const cells = new Map<number, number[]>()
  for (let t = 0; t < nt; t++) { const o = t * 6; for (let z = C[o + 2]; z <= C[o + 5]; z++) for (let y = C[o + 1]; y <= C[o + 4]; y++) for (let x = C[o]; x <= C[o + 3]; x++) { const q = slot(x, y, z); if (who[q] < 0) { const l = cells.get(q); if (l) l.push(t); else cells.set(q, [t]) } } }
  const out: Mark[] = [], edges = m.edges(), knots = new Map<number, { u: number; loose?: Knot; own?: Knot }[]>()
  let grazes = "" as "" | "flush" | "grazes"
  /** Donde la arista (a, b) atraviesa el triángulo `u`: un punto suelto dentro de la cara de `u`, y en la suya, uno de su borde (o de dentro, si es una diagonal). Cada superficie lleva el suyo: se cosen al final. */
  const pierce = (a: number, b: number, u: number): { p: Vec3; key: number; u: number; edge: readonly [number, number] | null } => {
    const x = Math.min(a, b), y = Math.max(a, b), n = u * 4, da = N[n] * P[x] + N[n + 1] * P[x + 1] + N[n + 2] * P[x + 2] - N[n + 3], db = N[n] * P[y] + N[n + 1] * P[y + 1] + N[n + 2] * P[y + 2] - N[n + 3], t = da / (da - db)
    return { p: [P[x] + (P[y] - P[x]) * t, P[x + 1] + (P[y + 1] - P[x + 1]) * t, P[x + 2] + (P[y + 2] - P[x + 2]) * t], key: (x / 3) * m.nv + y / 3, u, edge: edges.has(m.edgeKey(x / 3, y / 3)) ? [x / 3, y / 3] : null }
  }
  type End = ReturnType<typeof pierce>
  const known = (e: End): { loose?: Knot; own?: Knot } => { let l = knots.get(e.key); if (!l) knots.set(e.key, (l = [])); let x = l.find((q) => q.u === e.u); if (!x) l.push((x = { u: e.u })); return x }
  const loose = (e: End): Knot => (known(e).loose ??= { p: e.p }), onRim = (e: End): Knot => (known(e).own ??= e.edge ? { p: e.p, edge: e.edge } : { p: e.p })
  const d = new Float64Array(6)
  /** Las dos aristas de un triángulo que cruzan el plano del otro, ordenadas a lo largo de la recta en que se cortan. */
  const ends = (t: number, u: number, o: number, L: Vec3): [End, number, End, number] => {
    const v = [T[t * 3], T[t * 3 + 1], T[t * 3 + 2]], alone = d[o] > 0 === d[o + 1] > 0 ? 2 : d[o] > 0 === d[o + 2] > 0 ? 1 : 0, a = pierce(v[alone], v[(alone + 1) % 3], u), b = pierce(v[alone], v[(alone + 2) % 3], u), sa = v3.dot(a.p, L), sb = v3.dot(b.p, L)
    return sa < sb ? [a, sa, b, sb] : [b, sb, a, sa]
  }
  const pair = (t: number, u: number): void => {
    let zero = false
    const side = (s: number, o: number, e: number): number => {
      let plus = 0, minus = 0
      for (let k = 0; k < 3; k++) { const p = T[e * 3 + k], x = N[s * 4] * P[p] + N[s * 4 + 1] * P[p + 1] + N[s * 4 + 2] * P[p + 2] - N[s * 4 + 3]; d[o + k] = x; if (x > eps) plus++; else if (x < -eps) minus++; else zero = true }
      return plus === 3 || minus === 3 ? 0 : 1
    }
    const across = side(u, 0, t), cos = N[t * 4] * N[u * 4] + N[t * 4 + 1] * N[u * 4 + 1] + N[t * 4 + 2] * N[u * 4 + 2]
    // A ras: los dos en el mismo plano, o tan cerca que es lo mismo, aunque no lleguen a cruzarse
    if (Math.abs(cos) > 1 - 1e-9 && Math.max(Math.abs(d[0]), Math.abs(d[1]), Math.abs(d[2])) < ras && close(P, T, t, u, ras)) { grazes = "flush"; return }
    if (!across || !side(t, 3, u)) return
    // Un vértice en el plano del otro: si además está cerca de él, se rozan
    if (zero) { if (close(P, T, t, u, eps)) grazes ||= "grazes"; return }
    const L = v3.norm(v3.cross([N[t * 4], N[t * 4 + 1], N[t * 4 + 2]], [N[u * 4], N[u * 4 + 1], N[u * 4 + 2]])), [a0, s0, a1, s1] = ends(t, u, 0, L), [b0, r0, b1, r1] = ends(u, t, 3, L)
    if (s1 < r0 - eps || r1 < s0 - eps) return
    if (Math.abs(s0 - r0) <= eps || Math.abs(s1 - r1) <= eps || s1 - r0 <= eps || r1 - s0 <= eps) { grazes ||= "grazes"; return }
    // Cada punta es donde una arista de uno atraviesa el otro
    const from = s0 > r0 ? { e: a0, of: t } : { e: b0, of: u }, to = s1 < r1 ? { e: a1, of: t } : { e: b1, of: u }, knot = (x: { e: End; of: number }, me: number): Knot => (x.of === me ? onRim(x.e) : loose(x.e))
    for (const [me, other] of [[t, u], [u, t]] as const) out.push({ a: knot(from, me), b: knot(to, me), f: F[me], by: S.part[F[other]], n: [N[other * 4], N[other * 4 + 1], N[other * 4 + 2]] })
  }
  for (const [q, l] of cells) {
    const x = key[q] % 4096, y = Math.floor(key[q] / 4096) % 4096, z = Math.floor(key[q] / 16777216)
    for (let i = 0; i < l.length; i++) for (let j = i + 1; j < l.length; j++) {
      const t = l[i], u = l[j]
      if (S.part[F[t]] === S.part[F[u]] || box[t * 6] > box[u * 6 + 3] || box[t * 6 + 3] < box[u * 6] || box[t * 6 + 1] > box[u * 6 + 4] || box[t * 6 + 4] < box[u * 6 + 1] || box[t * 6 + 2] > box[u * 6 + 5] || box[t * 6 + 5] < box[u * 6 + 2]) continue
      if (Math.max(C[t * 6], C[u * 6]) !== x || Math.max(C[t * 6 + 1], C[u * 6 + 1]) !== y || Math.max(C[t * 6 + 2], C[u * 6 + 2]) !== z) continue
      pair(t, u)
      if (grazes === "flush") return grazes
    }
  }
  return grazes || out
}
/** ¿Están a menos de `eps` dos triángulos con algún vértice en el plano del otro? Ante la duda, sí. */
function close(P: Float64Array, T: readonly number[], t: number, u: number, eps: number): boolean {
  const v = (s: number): Vec3[] => [0, 1, 2].map((k) => [P[T[s * 3 + k]], P[T[s * 3 + k] + 1], P[T[s * 3 + k] + 2]] as Vec3), A = v(t), B = v(u), axes: Vec3[] = []
  const ea = [0, 1, 2].map((k) => v3.sub(A[(k + 1) % 3], A[k])), eb = [0, 1, 2].map((k) => v3.sub(B[(k + 1) % 3], B[k])), na = v3.cross(ea[0], ea[1]), nb = v3.cross(eb[0], eb[1])
  axes.push(na, nb, ...ea.flatMap((x) => eb.map((y) => v3.cross(x, y))), ...ea.map((x) => v3.cross(x, na)), ...eb.map((x) => v3.cross(x, nb)))
  for (const x of axes) {
    const l = v3.len(x)
    if (l < 1e-300) continue
    const a = A.map((p) => v3.dot(p, x) / l), b = B.map((p) => v3.dot(p, x) / l)
    if (Math.min(...a) > Math.max(...b) + 2 * eps || Math.min(...b) > Math.max(...a) + 2 * eps) return false
  }
  return true
}

/** ¿Está un punto dentro de una malla cerrada? Se cuentan las caras que cruza al irse por +X. null si pasa rozando una arista. */
function holds(m: PolyMesh, p: Vec3, eps: number): boolean | null {
  const { P, FO, FV, nf } = m, t: number[] = [], [px, py, pz] = p
  let inside = false
  const against = (a: number, b: number, c: number): boolean => {
    const ay = P[a + 1] - py, az = P[a + 2] - pz, by = P[b + 1] - py, bz = P[b + 2] - pz, cy = P[c + 1] - py, cz = P[c + 2] - pz, u = by * cz - bz * cy, v = cy * az - cz * ay, w = ay * bz - az * by
    if (!((u > 0 && v > 0 && w > 0) || (u < 0 && v < 0 && w < 0))) return Math.min(Math.abs(u), Math.abs(v), Math.abs(w)) > 1e-3 * eps * eps || !((u >= 0 && v >= 0 && w >= 0) || (u <= 0 && v <= 0 && w <= 0))
    const x = (P[a] * u + P[b] * v + P[c] * w) / (u + v + w) - px
    if (Math.abs(x) <= eps) return false
    if (x > 0) inside = !inside
    return true
  }
  for (let f = 0; f < nf; f++) {
    let y0 = Infinity, y1 = -Infinity, z0 = Infinity, z1 = -Infinity, x1 = -Infinity
    for (let k = FO[f]; k < FO[f + 1]; k++) { const q = FV[k] * 3, x = P[q], y = P[q + 1], z = P[q + 2]; if (y < y0) y0 = y; if (y > y1) y1 = y; if (z < z0) z0 = z; if (z > z1) z1 = z; if (x > x1) x1 = x }
    if (y0 > py || y1 < py || z0 > pz || z1 < pz || x1 < px) continue
    t.length = 0
    triangulateFace(m, f, t)
    for (let i = 0; i < t.length; i += 3) if (!against(t[i] * 3, t[i + 1] * 3, t[i + 2] * 3)) return null
  }
  return inside
}

/** Los trozos, sin los puntos de más: los que solo están en mitad de una recta del corte, y las alabeadas otra vez de una pieza. `whole`: desde qué vértice son nuevos. */
function tidied(m: PolyMesh, group: Int32Array, whole: number): { mesh: PolyMesh; of: Int32Array } {
  // Los vértices de antes pueden tener caras que aquí no están: esos no se tocan. Los números de los demás tienen que seguir valiendo
  const r = straight(m.P, m.FO, m.FV, m.nv, Math.sin((0.5 * Math.PI) / 180)), FO = [0], FV: number[] = [], drop = (v: number): boolean => v >= whole && !!r?.drop[v]
  for (let f = 0; f < m.nf; f++) { const l = m.face(f), left = l.filter((v) => !drop(v)); FV.push(...(left.length > 2 ? left : l)); FO.push(FV.length) }
  return { mesh: new PolyMesh(m.P, FO, FV, m.FR, m.FM, m.regions), of: group }
}

type Work = { mode: string; first: Int32Array; taken: Uint8Array; stays: Map<number, boolean>; root: (x: number) => number; S: Gathered; home: number[]; whole: number; C: PolyMesh; keep: number[]; cut: { from: number[] }; tidy: { mesh: PolyMesh; of: Int32Array }; flipped: (i: number) => boolean; smooth: number }
/** La malla entera: lo que no se ha tocado, tal cual, y detrás los trozos. */
function assemble(solids: readonly Solid[], { first, taken, stays, root, S, home, whole, C, keep, cut, tidy, flipped, smooth }: Work): Grafted | null {
  const n = solids.length, facesFrom = solids.map(() => 0), T = tidy.mesh, regions = [""], named = new Map([["", 0]]), region = (name: string): number => { let i = named.get(name); if (i === undefined) named.set(name, (i = regions.push(name) - 1)); return i }
  let faces = T.nf, corners = T.FV.length
  const rest: number[][] = solids.map((s, i) => { const out: number[] = [], { FO, nf } = s.placed; for (let f = 0; f < nf; f++) if (!taken[first[i] + f] && stays.get(root(first[i] + f))) { out.push(f); corners += FO[f + 1] - FO[f] } faces += out.length; return out })
  if (!faces) return null
  const FO = new Int32Array(faces + 1), FV = new Int32Array(corners), FR = new Int32Array(faces), FM = new Int32Array(faces), at = solids.map((s) => new Int32Array(s.placed.nv).fill(-1)), P: Float64Array = new Float64Array((solids.reduce((k, s) => k + s.placed.nv, 0) + C.nv) * 3)
  let nv = 0, c = 0, f = 0
  // Los vértices, en su orden: así lo que sigue igual se parece a lo que había
  const mark = solids.map((s) => new Uint8Array(s.placed.nv))
  rest.forEach((list, i) => { const m = solids[i].placed; for (const g of list) for (let k = m.FO[g]; k < m.FO[g + 1]; k++) mark[i][m.FV[k]] = 1 })
  for (const v of T.FV) if (v < whole) { const [i, q] = S.vertex(home[v]); mark[i][q] = 1 }
  for (let i = 0; i < n; i++) { const Q = (solids[i].exact ?? solids[i].placed).P, own = at[i], on = mark[i]; for (let v = 0; v < own.length; v++) if (on[v]) { own[v] = nv; P[nv * 3] = Q[v * 3]; P[nv * 3 + 1] = Q[v * 3 + 1]; P[nv * 3 + 2] = Q[v * 3 + 2]; nv++ } }
  const fresh = new Map<number, number>(), spot = (v: number): number => {
    if (v < whole) { const [i, q] = S.vertex(home[v]); return at[i][q] }
    let q = fresh.get(v)
    if (q === undefined) { fresh.set(v, (q = nv)); P[nv * 3] = C.P[v * 3]; P[nv * 3 + 1] = C.P[v * 3 + 1]; P[nv * 3 + 2] = C.P[v * 3 + 2]; nv++ }
    return q
  }
  const names = solids.map((s) => s.mesh.regions.map((r) => region(s.region ? s.region(r) : r))), slotOf = solids.map((s) => { const known = new Map<number, number>(); return (x: number): number => { let q = known.get(x); if (q === undefined) known.set(x, (q = s.material ? s.material(x) : x)); return q } }), origin: [number, number][] = []
  rest.forEach((list, i) => {
    const m = solids[i].placed, own = at[i], turn = flipped(i)
    for (const g of list) {
      const a = m.FO[g], b = m.FO[g + 1]
      for (let k = a; k < b; k++) FV[c++] = own[m.FV[turn ? a + b - 1 - k : k]]
      FR[f] = names[i][m.FR[g]]
      FM[f] = slotOf[i](m.FM[g])
      FO[++f] = c
    }
    facesFrom[i] += list.length
  })
  const cutFrom = f
  for (let q = 0; q < T.nf; q++) {
    const s = keep[cut.from[+T.regions[T.FR[q]]]], i = S.part[s], g = S.face[s]
    for (let k = T.FO[q]; k < T.FO[q + 1]; k++) FV[c++] = spot(T.FV[k])
    FR[f] = names[i][solids[i].placed.FR[g]]
    FM[f] = slotOf[i](solids[i].placed.FM[g])
    origin.push([i, g])
    facesFrom[i]++
    FO[++f] = c
  }
  const small = (l: Int32Array): Uint16Array | Int32Array => (l.some((v) => v > 65535) ? l : Uint16Array.from(l))
  let made = new PolyMesh(P.slice(0, nv * 3), FO, FV, small(FR), small(FM), regions), from: ((g: number) => [number, number]) = (g) => { if (g >= cutFrom) return origin[g - cutFrom]; let i = 0, k = g; while (k >= rest[i].length) k -= rest[i++].length; return [i, rest[i][k]] }
  if (tidy.of.some((g) => g >= 0)) {
    const group = new Int32Array(made.nf).fill(-1)
    for (let q = 0; q < T.nf; q++) group[cutFrom + q] = tidy.of[q]
    const r = mergeFaces(made, group), was = from
    if (r.from) { made = r.mesh; const back = r.from; from = (g) => was(back[g]) }
  }
  // Alrededor del corte, lo redondo sigue viéndose redondo
  return { mesh: softened(made, (g) => { const [i, face] = from(g); return { mesh: solids[i].exact ?? solids[i].placed, face, smooth: solids[i].smooth } }, smooth), facesFrom }
}
