// Una jaula de pocos puntos con nombre que deforma lo que tiene dentro: se mueve «top» o «right-front-top» y la malla la sigue, suave.

import { type Vec3, v3 } from "../math/vec.ts"
import { KultureError, suggest } from "../core/errors.ts"
import { type Cuts, evenCuts, sliceAll } from "./along.ts"
import type { PolyMesh } from "./mesh.ts"

/** Puntos por eje; qué se mueven (metros) y cuánto se estiran respecto a su centro los que diga cada nombre. */
export type Cage = { points: Vec3; move?: Readonly<Record<string, Vec3>>; scale?: Readonly<Record<string, Vec3>> }

const ENDS: Record<string, [axis: number, last: boolean]> = { left: [0, false], right: [0, true], front: [1, false], back: [1, true], bottom: [2, false], top: [2, true] }

/** Qué puntos de la jaula nombra un texto: de cada eje, uno (o todos, si no se dice). «center»: el de en medio de los ejes que no se nombran. */
export function cagePoints(name: string, points: Vec3, path: string): (number | null)[] {
  const at: (number | null)[] = [null, null, null], words = name.trim().toLowerCase().split(/[-_ ]+/), fail = (why: string): never => {
    throw new KultureError("bad_params", `«${name}» no nombra puntos de la jaula: ${why}.`, { path, hint: `Se combinan con guiones: ${Object.keys(ENDS).join(", ")}, center (el de en medio) y el número de una fila: x1, y0, z2 (de 0 a ${points.map((n) => n - 1).join(", ")}).${suggest(name, Object.keys(ENDS))}`, example: { move: { top: [0, 0, 0.1], "right-front": [0.05, 0, 0] } } })
  }
  const put = (axis: number, i: number): void => { if (at[axis] !== null) fail("dice dos veces el mismo eje"); at[axis] = i }
  let middle = false
  for (const w of words) {
    const end = Object.hasOwn(ENDS, w) ? ENDS[w] : undefined, row = /^([xyz])(\d+)$/.exec(w)
    if (end) put(end[0], end[1] ? points[end[0]] - 1 : 0)
    else if (row) {
      const axis = "xyz".indexOf(row[1]), i = Number(row[2])
      if (i >= points[axis]) fail(`en ${row[1]} hay ${points[axis]} filas`)
      put(axis, i)
    } else if (w === "center" || w === "middle") middle = true
    else fail(`«${w}» no es un lado`)
  }
  if (middle) for (let k = 0; k < 3; k++) if (at[k] === null) {
    if (points[k] % 2 === 0) fail(`en ${"xyz"[k]} hay ${points[k]} filas y ninguna está en medio`)
    at[k] = (points[k] - 1) / 2
  }
  return at
}

/** Los pesos de los puntos de un eje en `t` (0 a 1): pasa por todos ellos, sin quiebros. */
function weights(n: number, t: number, out: Float64Array): void {
  out.fill(0, 0, n)
  if (n === 1) return void (out[0] = 1)
  const x = Math.max(0, Math.min(1, t)) * (n - 1), i = Math.min(n - 2, Math.floor(x)), f = x - i, f2 = f * f, f3 = f2 * f
  if (n === 2) return void ((out[0] = 1 - f), (out[1] = f))
  out[i] += 2 * f3 - 3 * f2 + 1
  out[i + 1] += 3 * f2 - 2 * f3
  // La pendiente en cada punto, la de sus dos vecinos; en los extremos, la que llega recta
  const slope = (j: number, k: number): void => {
    const a = Math.max(0, j - 1), b = Math.min(n - 1, j + 1), s = k / (b - a)
    out[b] += s
    out[a] -= s
  }
  slope(i, f3 - 2 * f2 + f)
  slope(i + 1, f3 - f2)
}

/** Deforma una malla con la jaula que la envuelve. Se corta sola si no tiene con qué doblarse, y devuelve también esos cortes. */
export function lattice(m: PolyMesh, { points, move = {}, scale = {} }: Cage): { mesh: PolyMesh; cuts: Cuts[] } {
  const { min, max } = m.bbox(), size = v3.sub(max, min), [nx, ny, nz] = points
  /** Dónde está cada punto de la jaula en reposo y cuánto se aparta. */
  const rest = (i: number, j: number, k: number): Vec3 => [i, j, k].map((v, c) => min[c] + (points[c] > 1 ? (size[c] * v) / (points[c] - 1) : size[c] / 2)) as Vec3
  const D = new Float64Array(nx * ny * nz * 3), each = (name: string, path: string, fn: (o: number, p: Vec3) => void): void => {
    const at = cagePoints(name, points, path)
    for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) if ([i, j, k].every((v, c) => at[c] === null || at[c] === v)) fn(((k * ny + j) * nx + i) * 3, rest(i, j, k))
  }
  for (const [name, by] of Object.entries(move)) each(name, `move.${name}`, (o) => { for (let c = 0; c < 3; c++) D[o + c] += by[c] })
  for (const [name, by] of Object.entries(scale)) {
    const all: Vec3[] = []
    each(name, `scale.${name}`, (_, p) => void all.push(p))
    const mid = v3.scale(all.reduce(v3.add, [0, 0, 0] as Vec3), 1 / all.length)
    each(name, `scale.${name}`, (o, p) => { for (let c = 0; c < 3; c++) D[o + c] += (p[c] - mid[c]) * (by[c] - 1) })
  }
  // Con dos filas todo va recto; con más, hace falta tener vértices por medio
  let flat = m
  const cuts: Cuts[] = []
  for (let c = 0; c < 3; c++) if (points[c] > 2) {
    const more = evenCuts(flat, c, 4 * (points[c] - 1))
    flat = sliceAll(flat, more)
    cuts.push(...more)
  }
  const P = [...flat.P], W = points.map((n) => new Float64Array(n))
  for (let v = 0; v < flat.nv; v++) {
    for (let c = 0; c < 3; c++) weights(points[c], size[c] > 0 ? (P[v * 3 + c] - min[c]) / size[c] : 0, W[c])
    for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const w = W[0][i] * W[1][j] * W[2][k], o = ((k * ny + j) * nx + i) * 3
      if (w) for (let c = 0; c < 3; c++) P[v * 3 + c] += w * D[o + c]
    }
  }
  return { mesh: flat.withPositions(P), cuts }
}
