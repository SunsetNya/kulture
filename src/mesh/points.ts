// Elegir puntos (vértices) de una malla por lo que son y no por su número: el más cercano a un sitio, los de una región, los de más arriba, los que rodean
// a otros. Mismas formas que las de caras y aristas (select.ts), y devuelve sus números.

import { type Vec3, v3 } from "../math/vec.ts"
import { KultureError } from "../core/errors.ts"
import { neighbours, spread, starOf } from "./around.ts"
import { vertexNormals } from "./edit.ts"
import type { PolyMesh } from "./mesh.ts"
import { POINT_KEYS, formsIn } from "./forms.ts"
import { DIRECTIONS, type EdgeSel, type FaceSel, selectEdges, selectFaces } from "./select.ts"
import { compileWhere } from "./where.ts"
import { lazily } from "../core/lazy.ts"

const corners = lazily(import.meta.url)<typeof import("./corners.ts")>("./corners.ts")

export type PointSel =
  | string
  | readonly (number | PointSel)[]
  | { near: Vec3; radius?: number; count?: number }
  | { box: { min: Vec3; max: Vec3 } }
  | { where: string }
  | { of: FaceSel }
  | { edges: EdgeSel }
  | { farthest: Vec3 | string; count?: number; within?: number }
  | { sharp: number }
  | { and: PointSel[] }
  | { or: PointSel[] }
  | { not: PointSel }
  | { grow: PointSel; steps?: number; distance?: number }

const WHERE = "Con x y z (metros del objeto), u v w (de 0 a 1 en su caja), nx ny nz (hacia dónde mira la superficie), edges (cuántas aristas le llegan) e i. abs min max hypot sin cos…"
export const POINT_FORMS = '{ near: [x, y, z] } (el más cercano; con count, los n más cercanos; con radius, todos los que estén a esa distancia), { farthest: "+z" } (los de más arriba; con count o within), { where: "z > 0.4 && x > 0" }, { box: { min, max } }, { of: caras }, { edges: aristas }, "top" (los de esa región), "sharp" (esquinas vivas), "boundary", "all", { grow, steps | distance }, { and }, { or }, { not }, varias a la vez en el mismo objeto (los que cumplan todas) o una lista.'

const bad = (message: string, received: unknown): never => { throw new KultureError("bad_selection", message, { path: "points", received, hint: `Formas: ${POINT_FORMS}`, example: { points: { near: [0.1, 0, 0.5] } } }) }
const spot = (v: unknown, what: string): Vec3 => (Array.isArray(v) && v.length === 3 && v.every((x) => typeof x === "number" && Number.isFinite(x)) ? (v as unknown as Vec3) : bad(`\`${what}\` es un punto [x, y, z], en coordenadas del objeto.`, v))

/** Los puntos que se piden. `among`: el más cercano, o el de más arriba, de entre estos. */
export function selectPoints(m: PolyMesh, sel: PointSel | undefined, among?: ReadonlySet<number>): Set<number> {
  const out = new Set<number>(), { P, nv } = m, used = (): Uint8Array => { const on = new Uint8Array(nv); for (const v of among ?? m.FV) on[v] = 1; return on }
  if (sel === undefined || sel === "all") { used().forEach((x, v) => x && out.add(v)); return out }
  if (sel === "none") return out
  if (typeof sel === "string") {
    if (sel === "sharp" || sel === "boundary") return new Set(corners().selectCorners(m, sel === "sharp" ? true : sel))
    return selectPoints(m, { of: sel })
  }
  if (Array.isArray(sel)) {
    if (sel.length === 3 && sel.every((x) => typeof x === "number") && !sel.every((x) => Number.isInteger(x) && (x as number) >= 0)) bad(`Para elegir por el sitio, { near: ${JSON.stringify(sel)} }; una lista de números son los números de los puntos.`, sel)
    for (const x of sel as readonly (number | PointSel)[]) {
      if (typeof x !== "number") { for (const v of selectPoints(m, x)) out.add(v); continue }
      if (!Number.isInteger(x) || x < 0 || x >= nv) bad(`Número de punto fuera de rango: ${x} (la malla tiene ${nv}, de 0 a ${nv - 1}).`, x)
      out.add(x)
    }
    return out
  }
  const s = sel as Exclude<PointSel, string | readonly unknown[]>, forms = formsIn(s, POINT_KEYS, "points", `Formas: ${POINT_FORMS}`)
  if (forms.length > 1) return forms.reduce<Set<number> | undefined>((left, one) => { const own = selectPoints(m, one as PointSel, left); return left ? new Set([...own].filter((v) => left.has(v))) : own }, undefined)!
  if ("near" in s) {
    const p = spot(s.near, "near"), on = used(), d = new Float64Array(nv).fill(Infinity)
    for (let v = 0; v < nv; v++) if (on[v]) d[v] = Math.hypot(P[v * 3] - p[0], P[v * 3 + 1] - p[1], P[v * 3 + 2] - p[2])
    if (s.radius !== undefined) for (let v = 0; v < nv; v++) if (d[v] <= s.radius) out.add(v)
    if (s.radius !== undefined && s.count === undefined) return out
    const count = s.count ?? 1, list = Array.from(s.radius === undefined ? d.keys() : out).filter((v) => d[v] < Infinity)
    if (count === 1) return new Set(list.length ? [list.reduce((a, b) => (d[b] < d[a] ? b : a))] : [])
    return new Set(list.sort((a, b) => d[a] - d[b] || a - b).slice(0, count))
  }
  if ("box" in s) {
    const lo = spot(s.box?.min, "box.min"), hi = spot(s.box?.max, "box.max")
    for (let v = 0; v < nv; v++) if ([0, 1, 2].every((k) => P[v * 3 + k] >= lo[k] && P[v * 3 + k] <= hi[k])) out.add(v)
    return out
  }
  if ("where" in s) {
    const f = compileWhere(s.where, { args: ["x", "y", "z", "u", "v", "w", "nx", "ny", "nz", "edges", "i"], help: WHERE, example: { where: "z > 0.4 && x > 0" } }), { min, max } = m.bbox(), N = /\bn[xyz]\b/.test(s.where) ? vertexNormals(m) : null, star = /\bedges\b/.test(s.where) ? starOf(m) : null, size = [0, 1, 2].map((k) => max[k] - min[k] || 1), on = used()
    for (let v = 0; v < nv; v++) if (on[v]) {
      const x = P[v * 3], y = P[v * 3 + 1], z = P[v * 3 + 2]
      if (f(x, y, z, (x - min[0]) / size[0], (y - min[1]) / size[1], (z - min[2]) / size[2], N?.[v * 3] ?? 0, N?.[v * 3 + 1] ?? 0, N?.[v * 3 + 2] ?? 0, star ? star.from[v + 1] - star.from[v] : 0, v)) out.add(v)
    }
    return out
  }
  if ("of" in s) {
    const mask = selectFaces(m, s.of)
    for (let f = 0; f < m.nf; f++) if (mask[f]) for (let k = m.FO[f]; k < m.FO[f + 1]; k++) out.add(m.FV[k])
    return out
  }
  if ("edges" in s) { for (const k of selectEdges(m, s.edges)) for (const v of m.edgeFromKey(k)) out.add(v); return out }
  if ("farthest" in s) {
    const d = typeof s.farthest === "string" ? DIRECTIONS[s.farthest] : v3.norm(spot(s.farthest, "farthest")), on = used()
    if (!d) bad(`Dirección desconocida: "${s.farthest}". Usa +x, -x, +y, -y, +z, -z o un vector [x, y, z].`, s.farthest)
    const h = Float64Array.from({ length: nv }, (_, v) => (on[v] ? P[v * 3] * d[0] + P[v * 3 + 1] * d[1] + P[v * 3 + 2] * d[2] : -Infinity)), top = h.reduce((a, b) => Math.max(a, b), -Infinity)
    if (s.count !== undefined) return new Set(Array.from(h.keys()).filter((v) => on[v]).sort((a, b) => h[b] - h[a] || a - b).slice(0, s.count))
    const { min, max } = m.bbox(), slack = s.within ?? 1e-6 * v3.dist(min, max)
    for (let v = 0; v < nv; v++) if (h[v] >= top - slack) out.add(v)
    return out
  }
  if ("sharp" in s) return new Set(corners().selectCorners(m, { sharp: s.sharp }))
  if ("and" in s) { const sets = s.and.map((x) => selectPoints(m, x)); for (const v of sets[0] ?? []) if (sets.every((x) => x.has(v))) out.add(v); return out }
  if ("or" in s) { for (const x of s.or) for (const v of selectPoints(m, x)) out.add(v); return out }
  if ("not" in s) { const other = selectPoints(m, s.not); for (const v of selectPoints(m, "all")) if (!other.has(v)) out.add(v); return out }
  if ("grow" in s) {
    let now = selectPoints(m, s.grow)
    if (s.distance !== undefined) { spread(m, now, s.distance).d.forEach((d, v) => d < Infinity && out.add(v)); return out }
    const star = starOf(m)
    for (let i = 0; i < (s.steps ?? 1); i++) { const next = new Set(now); for (const v of now) for (const u of neighbours(star, v)) next.add(u); now = next }
    return now
  }
  return bad(`Selección de puntos no reconocida: ${JSON.stringify(sel).slice(0, 120)}.`, sel)
}
