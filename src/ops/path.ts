// Los caminos que admiten las operaciones: una lista de puntos o una curva de la escena, por su nombre.

import { type Vec3, m4, v3 } from "../math/vec.ts"
import { type Walk, walkCurve } from "../mesh/curve.ts"
import { type Obj, worldCurve, worldMatrix } from "../core/doc.ts"
import type { Tx } from "../core/ops.ts"
import { S, validate } from "../core/schema.ts"
import { KultureError } from "../core/errors.ts"

export const pathSpec = S.any('Puntos del camino [[x, y, z], …], en el espacio del objeto. O una curva de la escena, { curve: "riel" }: sale encima de ella, con sus esquinas y su «arriba».', { names: "object" })
const POINTS = { path: S.arr(S.vec3("Punto [x, y, z]."), "Puntos del camino.", { min: 2 }) }

/** Una curva de la escena, por su nombre o como { curve: nombre }. */
export function curveObj(tx: Tx, v: unknown, path: string): Obj & { curve: NonNullable<Obj["curve"]> } {
  const name = typeof v === "string" ? v : v && typeof v === "object" && !Array.isArray(v) && Object.keys(v).length === 1 && "curve" in v ? (v as { curve: unknown }).curve : undefined
  if (typeof name !== "string" || !name) throw new KultureError("bad_params", `\`${path}\` es una curva de la escena: su nombre, o { curve: "su nombre" }.`, { path, received: v, hint: "Se crean con curve.create." })
  const o = tx.obj(name)
  worldCurve(tx.state, o)
  return o as Obj & { curve: NonNullable<Obj["curve"]> }
}

/** El camino de una operación. Los puntos quedan comprobados en `p.path` y devuelve null; si es una curva, dónde está y su recorrido alrededor de ese sitio. */
export function guide(tx: Tx, p: Record<string, any>, given: ReadonlySet<string>): { id: string; home: Vec3; walk: Walk } | null {
  if (Array.isArray(p.path)) {
    p.path = validate({ path: p.path }, POINTS).path
    return null
  }
  const o = curveObj(tx, p.path, "path"), own = ["bend", "curve", "closed"].find((k) => given.has(k))
  if (own) throw new KultureError("bad_params", `\`${own}\` es cosa de la curva "${o.id}": cámbialo en ella.`, { path: own, example: { op: "curve.update", target: o.id, [own]: p[own] } })
  const world = worldMatrix(tx.state, o), home: Vec3 = [world[12], world[13], world[14]]
  return { id: o.id, home, walk: walkCurve(o.curve, m4.mul(m4.translation(v3.neg(home)), world)) }
}

/** Los puntos de un recorrido y el «arriba» de cada tramo. Con `n`, los tramos largos se parten para que haya al menos esos. */
export function trackOf(w: Walk, n = 0): { path: Vec3[]; ups: Vec3[]; at: number[] } {
  const P = w.route.points, path: Vec3[] = [], ups: Vec3[] = [], at: number[] = []
  for (let i = 0; i + 1 < w.along.length; i++) {
    const s = w.along[i], l = w.along[i + 1] - s, k = Math.max(1, Math.round((l / w.length) * n))
    for (let j = 0; j < k; j++) {
      path.push(v3.lerp(P[i], P[(i + 1) % P.length], j / k))
      at.push(s + (l * j) / k)
      ups.push(w.at(s + (l * (j + 0.5)) / k).up)
    }
  }
  if (!w.closed) {
    path.push(P[P.length - 1])
    at.push(w.length)
  }
  return { path, ups, at }
}
