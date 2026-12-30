// Selección de caras por descripción. Una persona hace clic; una IA describe qué quiere:
//   "top"                         región con ese nombre (admite comodín: "*.side")
//   "+z"                          caras que miran hacia +Z (45° de margen)
//   { facing: [0,0,1], within: 20 }
//   { box: { min: [..], max: [..] } }     centro de la cara dentro de la caja
//   { near: [x,y,z], radius: 0.5 }
//   { where: "c.z > 0.5 && n.z > 0.7" }   c = centro, n = normal, area, sides, i, region
//   { near: [x,y,z], facing: "+z" }       varias a la vez: lo que las cumpla todas (la más cercana de las que miran arriba)
//   { and: [...] } { or: [...] } { not: ... } { grow: <selección>, steps: 1 }
//   [0, 4, 7]                     índices, como último recurso
// Todo en el espacio local del objeto.

import { type Vec3, v3 } from "../math/vec.ts"
import { derived } from "../core/attic.ts"
import { KultureError, suggest } from "../core/errors.ts"
import { chains, loops, nearest, neighbours, patch, rings, route, starOf } from "./around.ts"
import { ANGLE_SLACK, PolyMesh, triangulateFace } from "./mesh.ts"
import type { FaceMask } from "./edit.ts"
import { EDGE_KEYS, FACE_KEYS, formsIn } from "./forms.ts"
import { loose } from "./pieces.ts"
import { compileWhere as compileExpr } from "./where.ts"

export type FaceSel =
  | string
  | number[]
  | { region: string | string[] }
  | { facing: Vec3 | string; within?: number }
  | { box: { min: Vec3; max: Vec3 } }
  | { near: Vec3; radius?: number; count?: number }
  | { where: string }
  | { patch: FaceSel; angle?: number }
  | { piece: FaceSel }
  | { ring: EdgeSel }
  | { touching: EdgeSel }
  | { material: number }
  | { sides: number }
  | { and: FaceSel[] }
  | { or: FaceSel[] }
  | { not: FaceSel }
  | { grow: FaceSel; steps?: number }

export const DIRECTIONS: Record<string, Vec3> = {
  "+x": [1, 0, 0], "-x": [-1, 0, 0], "+y": [0, 1, 0], "-y": [0, -1, 0], "+z": [0, 0, 1], "-z": [0, 0, -1],
}

// Las expresiones `where` las lee un intérprete propio (where.ts), no JavaScript: no pueden ejecutar nada más.
function compileWhere(expr: string, args: string[], help: string, example: unknown): (...a: unknown[]) => unknown {
  return compileExpr(expr, { args, help, example })
}

const FACE_WHERE_HELP = "Solo comparaciones y aritmética con c.x c.y c.z (centro), n.x n.y n.z (normal), area, sides, i y region (texto: region == \"top\", region.startsWith(\"cuerno\")). Funciones: abs, min, max, sqrt, hypot... (también como Math.abs)."
const EDGE_WHERE_HELP = "Solo comparaciones y aritmética con m.x m.y m.z (punto medio), d.x d.y d.z (dirección), length (metros) y angle (grados entre las dos caras). Funciones: abs, min, max... (también como Math.abs)."

export function globToRegExp(glob: string): RegExp {
  return new RegExp("^" + glob.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*") + "$")
}

const FACE_HINT = 'Formas válidas: "top" (región), "+z" (dirección), {facing}, {box}, {near} (la más cercana; con count o radius, más), {where}, {patch} (la superficie seguida), {piece}, {ring}, {touching}, {and}, {or}, {not}, {grow}, varias a la vez en el mismo objeto (las que cumplan todas), o una lista de índices.'

/** Evalúa una selección sobre una malla y devuelve la máscara de caras. `among`: la más cercana, de entre estas. */
export function selectFaces(m: PolyMesh, sel: FaceSel | undefined, among?: FaceMask): FaceMask {
  const mask = new Uint8Array(m.nf)
  if (sel === undefined || sel === "all") return mask.fill(1)
  if (sel === "none") return mask

  if (typeof sel === "string") {
    const dir = DIRECTIONS[sel]
    if (dir) return selectFaces(m, { facing: dir })
    return selectFaces(m, { region: sel })
  }
  if (Array.isArray(sel)) {
    for (const i of sel as (number | FaceSel)[]) {
      // Una lista también une regiones y otras selecciones: ["left", "right"]
      if (typeof i !== "number") {
        selectFaces(m, i).forEach((v, f) => v && (mask[f] = 1))
        continue
      }
      if (!Number.isInteger(i) || i < 0 || i >= m.nf)
        throw new KultureError("bad_selection", `Índice de cara fuera de rango: ${i} (la malla tiene ${m.nf} caras, de 0 a ${m.nf - 1}).`)
      mask[i] = 1
    }
    return mask
  }
  const forms = formsIn(sel, FACE_KEYS, "faces", FACE_HINT)
  if (forms.length > 1) return forms.reduce<FaceMask>((left, one) => { const own = selectFaces(m, one as FaceSel, left); return left.map((x, f) => x & own[f]) }, mask.fill(1))
  if ("region" in sel) {
    const names = Array.isArray(sel.region) ? sel.region : [sel.region]
    const existing = m.regions.filter(Boolean)
    for (const name of names) {
      const re = name.includes("*") ? globToRegExp(name) : null
      let hit = false
      for (let f = 0; f < m.nf; f++) {
        const r = m.regionOf(f)
        if (re ? re.test(r) : r === name) {
          mask[f] = 1
          hit = true
        }
      }
      if (!hit)
        throw new KultureError("bad_selection", `No hay ninguna cara en la región "${name}".`, {
          received: name,
          hint: `Regiones de esta malla: ${existing.length ? existing.join(", ") : "(ninguna)"}.${suggest(name, existing)}`,
        })
    }
    return mask
  }
  if ("facing" in sel) {
    const dir = typeof sel.facing === "string" ? DIRECTIONS[sel.facing] : sel.facing
    if (!dir) throw new KultureError("bad_selection", `Dirección desconocida: "${sel.facing}". Usa +x, -x, +y, -y, +z, -z o un vector [x,y,z].`)
    const d = v3.norm(dir)
    const cos = Math.cos(((sel.within ?? 45) * Math.PI) / 180)
    const N = m.faceNormals()
    for (let f = 0; f < m.nf; f++) if (N[f * 3] * d[0] + N[f * 3 + 1] * d[1] + N[f * 3 + 2] * d[2] >= cos - 1e-9) mask[f] = 1
    return mask
  }
  if ("box" in sel) {
    const { min, max } = sel.box
    for (let f = 0; f < m.nf; f++) {
      const c = m.faceCenter(f)
      if (c[0] >= min[0] && c[0] <= max[0] && c[1] >= min[1] && c[1] <= max[1] && c[2] >= min[2] && c[2] <= max[2]) mask[f] = 1
    }
    return mask
  }
  if ("near" in sel) {
    if (!Array.isArray(sel.near) || sel.near.length !== 3) throw new KultureError("bad_selection", "`near` es un punto [x, y, z], en coordenadas del objeto.", { path: "near", received: sel.near })
    const { radius } = sel
    if (radius !== undefined && sel.count === undefined) {
      for (let f = 0; f < m.nf; f++) if (v3.dist(m.faceCenter(f), sel.near) <= radius) mask[f] = 1
      return mask
    }
    // Las que tienen más cerca su superficie, no su centro: en una cara grande el centro queda lejos de todo
    const d = Array.from({ length: m.nf }, (_, f) => fromFace(m, f, sel.near)), list = Array.from(d.keys()).filter((f) => (!among || among[f]) && (radius === undefined || d[f] <= radius)).sort((a, b) => d[a] - d[b] || a - b)
    for (const f of list.slice(0, sel.count ?? 1)) mask[f] = 1
    return mask
  }
  if ("patch" in sel) return patch(m, selectFaces(m, sel.patch), sel.angle ?? 30)
  if ("piece" in sel) {
    const own = selectFaces(m, sel.piece), { of, count } = loose(m), hit = new Uint8Array(count)
    for (let f = 0; f < m.nf; f++) if (own[f]) hit[of[f]] = 1
    return mask.map((_, f) => hit[of[f]])
  }
  if ("ring" in sel) {
    for (const f of rings(m, selectEdges(m, sel.ring)).faces) mask[f] = 1
    return mask
  }
  if ("touching" in sel) {
    for (const k of selectEdges(m, sel.touching)) for (const f of m.edges().get(k)!) mask[f] = 1
    return mask
  }
  if ("where" in sel) {
    const fn = compileWhere(sel.where, ["c", "n", "area", "sides", "i", "region"], FACE_WHERE_HELP, { where: "c.z > 0.5 && n.z > 0.7" })
    const N = m.faceNormals()
    for (let f = 0; f < m.nf; f++) {
      const c = m.faceCenter(f)
      try {
        if (fn({ x: c[0], y: c[1], z: c[2] }, { x: N[f * 3], y: N[f * 3 + 1], z: N[f * 3 + 2] }, m.faceArea(f), m.faceSize(f), f, m.regionOf(f)))
          mask[f] = 1
      } catch (e) {
        throw new KultureError("bad_selection", `La expresión \`where\` falló en la cara ${f}: ${(e as Error).message}`)
      }
    }
    return mask
  }
  if ("material" in sel) {
    for (let f = 0; f < m.nf; f++) if (m.FM[f] === sel.material) mask[f] = 1
    return mask
  }
  if ("sides" in sel) {
    for (let f = 0; f < m.nf; f++) if (m.faceSize(f) === sel.sides) mask[f] = 1
    return mask
  }
  if ("and" in sel) {
    mask.fill(1)
    for (const s of sel.and) {
      const other = selectFaces(m, s)
      for (let f = 0; f < m.nf; f++) mask[f] &= other[f]
    }
    return mask
  }
  if ("or" in sel) {
    for (const s of sel.or) {
      const other = selectFaces(m, s)
      for (let f = 0; f < m.nf; f++) mask[f] |= other[f]
    }
    return mask
  }
  if ("not" in sel) {
    const other = selectFaces(m, sel.not)
    for (let f = 0; f < m.nf; f++) mask[f] = other[f] ? 0 : 1
    return mask
  }
  if ("grow" in sel) {
    let cur = selectFaces(m, sel.grow)
    const edges = m.edges()
    for (let s = 0; s < (sel.steps ?? 1); s++) {
      const next = cur.slice()
      for (const [, faces] of edges) if (faces.some((f) => cur[f])) for (const f of faces) next[f] = 1
      cur = next
    }
    return cur
  }
  throw new KultureError("bad_selection", `Selección no reconocida: ${JSON.stringify(sel).slice(0, 120)}`, { hint: FACE_HINT })
}

/** A cuánto está un punto de una cara. */
function fromFace(m: PolyMesh, f: number, p: Vec3): number {
  const tris: number[] = []
  triangulateFace(m, f, tris)
  let least = Infinity
  for (let i = 0; i < tris.length; i += 3) {
    const a = m.vert(tris[i]), b = m.vert(tris[i + 1]), c = m.vert(tris[i + 2]), n = v3.cross(v3.sub(b, a), v3.sub(c, a)), l = v3.dot(n, n)
    const inside = l > 0 && [[a, b], [b, c], [c, a]].every(([u, v]) => v3.dot(v3.cross(v3.sub(v, u), v3.sub(p, u)), n) >= 0)
    if (inside) least = Math.min(least, Math.abs(v3.dot(v3.sub(p, a), n)) / Math.sqrt(l))
    else for (const [u, v] of [[a, b], [b, c], [c, a]]) { const d = v3.sub(v, u), q = v3.dot(d, d); least = Math.min(least, v3.dist(p, v3.add(u, v3.scale(d, q > 0 ? Math.min(1, Math.max(0, v3.dot(v3.sub(p, u), d) / q)) : 0)))) }
  }
  return least
}

/** Resumen de una selección para contestar a la IA: cuántas caras, dónde están y hacia dónde miran. */
export function describeSelection(m: PolyMesh, mask: FaceMask) {
  const { P, FO, FV, FR } = m, N = m.faceNormals(), all = new Tally(), per = new Uint32Array(m.regions.length), order: number[] = []
  for (let f = 0, nf = m.nf; f < nf; f++) {
    if (!mask[f]) continue
    all.add(P, FO, FV, N, f, m.faceArea(f))
    if (!per[FR[f]]++) order.push(FR[f])
  }
  const regions: Record<string, number> = {}
  for (const r of order) if (m.regions[r]) regions[m.regions[r]] = (regions[m.regions[r]] ?? 0) + per[r]
  return { ...all.result(), regions }
}

/** Lo que se va sumando de unas caras. */
class Tally {
  count = 0
  area = 0
  private box = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity]
  private n: Vec3 = [0, 0, 0]
  add(P: ArrayLike<number>, FO: ArrayLike<number>, FV: ArrayLike<number>, N: Float64Array, f: number, area: number): void {
    const { box, n } = this
    this.count++
    this.area += area
    n[0] += N[f * 3] * area
    n[1] += N[f * 3 + 1] * area
    n[2] += N[f * 3 + 2] * area
    for (let k = FO[f], end = FO[f + 1]; k < end; k++) {
      const o = FV[k] * 3, x = P[o], y = P[o + 1], z = P[o + 2]
      if (x < box[0]) box[0] = x
      if (y < box[1]) box[1] = y
      if (z < box[2]) box[2] = z
      if (x > box[3]) box[3] = x
      if (y > box[4]) box[4] = y
      if (z > box[5]) box[5] = z
    }
  }
  result(): { count: number; area: number; min: Vec3; max: Vec3; normal: Vec3 } {
    const b = this.box
    return { count: this.count, area: this.area, min: [b[0], b[1], b[2]], max: [b[3], b[4], b[5]], normal: v3.norm(this.n) }
  }
}
const regionCache = derived<PolyMesh, Map<string, ReturnType<Tally["result"]>>>()
/** Lo mismo de cada región, todas en una pasada. Se guarda: una malla no cambia. */
export function describeRegions(m: PolyMesh): ReadonlyMap<string, ReturnType<Tally["result"]>> {
  let out = regionCache.get(m)
  if (out) return out
  const { P, FO, FV, FR } = m, N = m.faceNormals(), byName = new Map<string, Tally>(), tallies = m.regions.map((name) => { let t = byName.get(name); if (!t) byName.set(name, (t = new Tally())); return t })
  for (let f = 0, nf = m.nf; f < nf; f++) if (m.regions[FR[f]]) tallies[FR[f]].add(P, FO, FV, N, f, m.faceArea(f))
  regionCache.set(m, (out = new Map([...byName].filter(([name, t]) => name && t.count).map(([name, t]) => [name, t.result()]))))
  return out
}

// ------------------------------------------------------------------ aristas

export type EdgeSel =
  | string
  | { sharp: number }
  | { between: [string, string] }
  | { boundaryOf: FaceSel }
  | { of: FaceSel }
  | { near: Vec3; radius?: number; count?: number }
  | { where: string }
  | { box: { min: Vec3; max: Vec3 } }
  | { along: Vec3 | string; within?: number }
  | { loop: EdgeSel }
  | { ring: EdgeSel }
  | { chain: EdgeSel; angle?: number }
  | { path: Vec3[]; closed?: boolean }
  | { grow: EdgeSel; steps?: number }
  | EdgeSel[]
  | { and: EdgeSel[] }
  | { or: EdgeSel[] }
  | { not: EdgeSel }

export const EDGE_FORMS = 'Formas: "sharp", "all", "boundary", { sharp: grados }, { between: [regiónA, regiónB] }, { boundaryOf: caras }, { of: caras }, { near: [x, y, z] }, { along: "+z" }, { box }, { where: "..." }, { loop }, { ring }, { chain }, { path: [puntos] }, { grow }, { and }, { or }, { not }, varias a la vez en el mismo objeto (las que cumplan todas: { along: "z", near: [x, y, z] }, la vertical más cercana), o una lista.'

/**
 * La línea que pasa por un sitio, { loop: { near } }. Si ahí se cruzan varias (cae en un punto de la malla), la que da la vuelta: por un punto de un cilindro o
 * de una esfera, el anillo y no la vertical. Entre varias que la dan, la más corta. null si la selección no es esa, o no hay empate.
 */
function lineBy(m: PolyMesh, sel: EdgeSel): Set<number> | null {
  if (!sel || typeof sel !== "object" || Array.isArray(sel) || !("near" in sel) || sel.radius !== undefined || sel.count !== undefined) return null
  const { min, max } = m.bbox(), best = [...selectEdges(m, sel)][0]
  if (best === undefined) return null
  const away = (k: number): number => { const [a, b] = m.edgeFromKey(k), pa = m.vert(a), ab = v3.sub(m.vert(b), pa), l = v3.dot(ab, ab); return v3.dist(sel.near, v3.add(pa, v3.scale(ab, l > 0 ? Math.min(1, Math.max(0, v3.dot(v3.sub(sel.near, pa), ab) / l)) : 0))) }
  // Empatan las que salen del punto en el que está el sitio: las que lo tienen a la misma distancia
  const least = away(best), star = starOf(m), { near: _, ...rest } = sel, ties = new Set([best]), fits = Object.keys(rest).length ? selectEdges(m, rest as EdgeSel) : null
  for (const v of m.edgeFromKey(best)) for (const u of neighbours(star, v)) { const k = m.edgeKey(v, u); if ((!fits || fits.has(k)) && away(k) <= least + 1e-6 * v3.dist(min, max)) ties.add(k) }
  if (ties.size < 2) return null
  let out: Set<number> | null = null, closed = false, long = 0
  for (const k of ties) {
    if (out?.has(k)) continue
    const line = loops(m, [k]), ends = new Map<number, number>()
    let l = 0
    for (const e of line) { const [a, b] = m.edgeFromKey(e); l += v3.dist(m.vert(a), m.vert(b)); for (const v of [a, b]) ends.set(v, (ends.get(v) ?? 0) + 1) }
    const round = [...ends.values()].every((n) => n === 2)
    if (!out || (round && !closed) || (round === closed && (round ? l < long * (1 - 1e-9) : l > long * (1 + 1e-9)))) { out = line; closed = round; long = l }
  }
  return out
}

/** Ángulo en grados entre las dos caras de una arista (0 = plana). Las aristas de borde o no válidas dan 180. */
function edgeAngle(m: PolyMesh, faces: number[]): number {
  if (faces.length !== 2) return 180
  const N = m.faceNormals()
  const [f, g] = faces
  const d = N[f * 3] * N[g * 3] + N[f * 3 + 1] * N[g * 3 + 1] + N[f * 3 + 2] * N[g * 3 + 2]
  return (Math.acos(Math.min(1, Math.max(-1, d))) * 180) / Math.PI
}

/**
 * Selección de aristas por descripción (devuelve sus claves):
 *   "sharp"                         aristas vivas (más de 30° entre sus caras); { sharp: 60 } cambia el umbral
 *   "all" · "boundary"              todas · las de borde abierto
 *   { between: ["top", "front"] }   las que separan dos regiones (admite comodín)
 *   { boundaryOf: <caras> }         el contorno de una selección de caras
 *   { of: <caras> }                 todas las aristas de esas caras
 *   { near: [x, y, z] }             la más cercana a un punto; con radius, todas las que estén a esa distancia
 *   { where: "m.z > 0.5 && angle > 80" }   m punto medio, d dirección, length, angle
 *   { box } { along: "+z" }         las que caen enteras en una caja · las que van en una dirección
 *   { loop } { ring } { chain }     la línea que sigue a una arista · las de enfrente, de cuadro en cuadro · la línea que sigue sin torcer
 *   { path: [[x, y, z], …] }        el camino más corto por la malla entre dos o más sitios
 *   [ … ]                           todas las de una lista de selecciones
 *   { along: "z", near: [x, y, z] } varias a la vez: las que las cumplan todas (la vertical más cercana)
 *   { and } { or } { not }
 * `among`: la más cercana, de entre estas.
 */
export function selectEdges(m: PolyMesh, sel: EdgeSel | undefined, among?: ReadonlySet<number>): Set<number> {
  const edges = m.edges()
  const out = new Set<number>()
  if (sel === undefined || sel === "sharp") return selectEdges(m, { sharp: 30 })
  if (sel === "all") {
    for (const k of edges.keys()) out.add(k)
    return out
  }
  if (sel === "boundary") {
    for (const [k, f] of edges) if (f.length === 1) out.add(k)
    return out
  }
  if (typeof sel === "string")
    throw new KultureError("bad_selection", `Selección de aristas desconocida: "${sel}".`, {
      hint: EDGE_FORMS,
    })
  if (Array.isArray(sel)) {
    for (const s of sel) for (const k of selectEdges(m, s)) out.add(k)
    return out
  }
  const forms = formsIn(sel, EDGE_KEYS, "edges", EDGE_FORMS)
  if (forms.length > 1) return forms.reduce<Set<number> | undefined>((left, one) => { const own = selectEdges(m, one as EdgeSel, left); return left ? new Set([...own].filter((k) => left.has(k))) : own }, undefined)!
  if ("loop" in sel) return lineBy(m, sel.loop) ?? loops(m, selectEdges(m, sel.loop))
  if ("ring" in sel) return rings(m, selectEdges(m, sel.ring)).edges
  if ("chain" in sel) return chains(m, selectEdges(m, sel.chain), sel.angle ?? 40)
  if ("grow" in sel) {
    let now = selectEdges(m, sel.grow)
    const star = starOf(m)
    for (let i = 0; i < (sel.steps ?? 1); i++) { const next = new Set(now); for (const k of now) for (const v of m.edgeFromKey(k)) for (const u of neighbours(star, v)) next.add(m.edgeKey(v, u)); now = next }
    return now
  }
  if ("path" in sel) {
    const { path } = sel
    if (!Array.isArray(path) || path.length < 2 || path.some((p) => !Array.isArray(p) || p.length !== 3)) throw new KultureError("bad_selection", "`path` son dos puntos o más, [[x, y, z], …], en coordenadas del objeto.", { path: "path", received: path })
    const stops = path.map((p) => nearest(m, p)), line = route(m, sel.closed ? [...stops, stops[0]] : stops)
    if (!line) throw new KultureError("bad_selection", "No hay camino por las aristas entre esos puntos: están en piezas sueltas.", { path: "path", received: path })
    for (let i = 0; i + 1 < line.length; i++) out.add(m.edgeKey(line[i], line[i + 1]))
    return out
  }
  if ("box" in sel) {
    const { min, max } = sel.box, inside = (v: number): boolean => [0, 1, 2].every((k) => m.P[v * 3 + k] >= min[k] && m.P[v * 3 + k] <= max[k])
    for (const k of edges.keys()) if (m.edgeFromKey(k).every(inside)) out.add(k)
    return out
  }
  if ("along" in sel) {
    const d = typeof sel.along === "string" ? DIRECTIONS[/^[xyz]$/.test(sel.along) ? `+${sel.along}` : sel.along] : v3.norm(sel.along), least = Math.cos(((sel.within ?? 10) * Math.PI) / 180) - 1e-12
    if (!d) throw new KultureError("bad_selection", `Dirección desconocida: "${sel.along}". Usa "x", "y", "z" o un vector [x, y, z].`)
    for (const k of edges.keys()) { const [a, b] = m.edgeFromKey(k); if (Math.abs(v3.dot(v3.norm(v3.sub(m.vert(b), m.vert(a))), d)) >= least) out.add(k) }
    return out
  }
  if ("sharp" in sel) {
    for (const [k, f] of edges) if (f.length === 2 && edgeAngle(m, f) > sel.sharp + ANGLE_SLACK) out.add(k)
    return out
  }
  if ("between" in sel) {
    if (!Array.isArray(sel.between) || sel.between.length !== 2) throw new KultureError("bad_selection", "`between` necesita dos regiones: { between: [\"top\", \"front\"] }.")
    const a = selectFaces(m, { region: sel.between[0] }), b = selectFaces(m, { region: sel.between[1] })
    for (const [k, f] of edges) if (f.length === 2 && ((a[f[0]] && b[f[1]]) || (a[f[1]] && b[f[0]]))) out.add(k)
    return out
  }
  if ("boundaryOf" in sel) {
    const mask = selectFaces(m, sel.boundaryOf)
    for (const [k, f] of edges) if (f.length === 2 && mask[f[0]] !== mask[f[1]]) out.add(k)
    return out
  }
  if ("of" in sel) {
    const mask = selectFaces(m, sel.of)
    for (const [k, f] of edges) if (f.some((x) => mask[x])) out.add(k)
    return out
  }
  if ("near" in sel) {
    const p = sel.near
    if (!Array.isArray(p) || p.length !== 3 || p.some((x) => typeof x !== "number")) throw new KultureError("bad_selection", "`near` es un punto [x, y, z], en coordenadas del objeto.", { path: "near", received: p })
    let least = Infinity, best = -1
    const all: [number, number][] = []
    for (const k of among ?? edges.keys()) {
      const [a, b] = m.edgeFromKey(k), pa = m.vert(a), ab = v3.sub(m.vert(b), pa), l = v3.dot(ab, ab)
      const d = v3.dist(p, v3.add(pa, v3.scale(ab, l > 0 ? Math.min(1, Math.max(0, v3.dot(v3.sub(p, pa), ab) / l)) : 0)))
      if (sel.count !== undefined) (sel.radius === undefined || d <= sel.radius) && all.push([d, k])
      else if (sel.radius !== undefined) d <= sel.radius && out.add(k)
      else if (d < least - 1e-12) {
        least = d
        best = k
      }
    }
    if (best >= 0) out.add(best)
    for (const [, k] of all.sort((a, b) => a[0] - b[0]).slice(0, sel.count ?? 0)) out.add(k)
    return out
  }
  if ("where" in sel) {
    const fn = compileWhere(sel.where, ["m", "d", "length", "angle"], EDGE_WHERE_HELP, { where: "m.z > 0.5 && angle > 80" })
    for (const [k, f] of edges) {
      const [a, b] = m.edgeFromKey(k)
      const pa = m.vert(a), pb = m.vert(b)
      const len = v3.dist(pa, pb)
      let d = len > 1e-12 ? v3.scale(v3.sub(pb, pa), 1 / len) : ([0, 0, 0] as Vec3)
      // La dirección no tiene sentido propio: se orienta para que su componente mayor sea positiva
      const big = Math.abs(d[0]) >= Math.abs(d[1]) && Math.abs(d[0]) >= Math.abs(d[2]) ? 0 : Math.abs(d[1]) >= Math.abs(d[2]) ? 1 : 2
      if (d[big] < 0) d = v3.neg(d)
      try {
        if (fn({ x: (pa[0] + pb[0]) / 2, y: (pa[1] + pb[1]) / 2, z: (pa[2] + pb[2]) / 2 }, { x: d[0], y: d[1], z: d[2] }, len, edgeAngle(m, f))) out.add(k)
      } catch (e) {
        throw new KultureError("bad_selection", `La expresión \`where\` falló en una arista: ${(e as Error).message}`)
      }
    }
    return out
  }
  if ("and" in sel) {
    const sets = sel.and.map((s2) => selectEdges(m, s2))
    for (const k of sets[0] ?? []) if (sets.every((s2) => s2.has(k))) out.add(k)
    return out
  }
  if ("or" in sel) {
    for (const s2 of sel.or) for (const k of selectEdges(m, s2)) out.add(k)
    return out
  }
  if ("not" in sel) {
    const other = selectEdges(m, sel.not)
    for (const k of edges.keys()) if (!other.has(k)) out.add(k)
    return out
  }
  throw new KultureError("bad_selection", `Selección de aristas no reconocida: ${JSON.stringify(sel).slice(0, 120)}`, {
    hint: EDGE_FORMS,
  })
}
