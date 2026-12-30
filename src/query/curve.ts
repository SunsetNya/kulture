// Lo que se cuenta de una curva: lo que mide, por dónde pasa y qué hay a tantos metros de su principio.

import { type Vec3, m4, r3, rv, boxCenter, boxSize, v3 } from "../math/vec.ts"
import type { Walk } from "../mesh/curve.ts"
import { type Obj, type State, worldBox, worldCurve } from "../core/doc.ts"

/** Lo que mide, en el mundo. */
export function measureCurve(state: State, o: Obj): Record<string, unknown> {
  const w = worldCurve(state, o), box = worldBox(state, o), c = o.curve!
  return { length: r3(w.length), points: c.points.length, closed: c.closed, start: rv(w.at(0).p), ...(c.closed ? {} : { end: rv(w.at(w.length).p) }), size: rv(boxSize(box)), center: rv(boxCenter(box)) }
}

/** Cómo está hecha: sus puntos (en su espacio, los que cambia curve.update) y a qué longitud queda cada uno. */
export function describeCurve(state: State, o: Obj): Record<string, unknown> {
  const c = o.curve!, w = worldCurve(state, o), few = c.points.length <= 100
  return {
    ...measureCurve(state, o),
    ...(few ? { at: Object.fromEntries(c.points.map((p, i) => [i, { point: rv(p), s: r3(w.marks[i]) }])) } : { note: `${c.points.length} puntos: demasiados para escribirlos.` }),
    ...(c.bend ? { bend: r3(c.bend) } : {}), ...(c.curve ? { curve: c.curve } : {}),
    ...(c.up ? { up: Array.isArray(c.up[0]) ? (few ? (c.up as readonly Vec3[]).map(rv) : "una por punto") : rv(c.up as Vec3) } : {}), ...(c.tilt !== undefined ? { tilt: c.tilt } : {}),
    ...(w.corners.length ? { corners: w.corners.length } : {}),
  }
}

/** Un sitio del recorrido, con los giros que ponen un objeto mirando hacia donde se avanza. */
export function stepOf(w: Walk, s: number): Record<string, unknown> {
  const { p, dir, up, right } = w.at(s), left = v3.neg(right), turn = (x: Vec3, y: Vec3): Vec3 => rv(m4.decompose([...x, 0, ...y, 0, ...up, 0, 0, 0, 0, 1]).r)
  return { s: r3(s), point: rv(p), dir: rv(dir), up: rv(up), rotate: { x: turn(dir, left), front: turn(left, v3.neg(dir)) } }
}
