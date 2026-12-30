// Un rayo suelto, sin árbol: a qué distancia está lo que se enfoca y si algo tapa una llama. Levantar el árbol de una escena para dos rayos sale caro, y quien
// traza con las unidades de la tarjeta no lo necesita para nada más. Se descartan los objetos por su caja y se mira triángulo a triángulo lo que queda.

import type { Obj, State } from "../core/doc.ts"
import { worldBox } from "../core/doc.ts"
import { type Mat4, type Vec3, m4 } from "../math/vec.ts"
import type { TriBuffers } from "../mesh/mesh.ts"
import { plainTriangles, skinOf, some } from "./flesh.ts"
import { flattened } from "./shutter.ts"

/** Una malla de la escena: sus triángulos en reposo, y dónde está. */
export type Seen = { o: Obj; form0: TriBuffers; world: Mat4; away: boolean }
/** De lo que se posa se miran antes unos pocos vértices, uno de cada tantos, para saber si el rayo pasa cerca. */
const SPARSE = 16

function crosses(min: ArrayLike<number>, max: ArrayLike<number>, o: Vec3, d: Vec3, far: number): boolean {
  let a = 0, b = far
  for (let k = 0; k < 3; k++) {
    const i = 1 / d[k], p = (min[k] - o[k]) * i, q = (max[k] - o[k]) * i
    // Con el rayo paralelo a dos caras y justo en una sale NaN: no descarta nada
    if (p < q) (p > a && (a = p), q < b && (b = q))
    else (q > a && (a = q), p < b && (b = p))
  }
  return a <= b * (1 + 1e-9) + 1e-9
}
/** Los puntos de una malla posada, en el mundo; null si el rayo no pasa ni cerca. */
function posed({ o, world }: Seen, at: Vec3, d: Vec3, far: number): Float64Array | null {
  const few = some(o, world, SPARSE), min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity]
  for (let i = 0; i < few.length; i++) (few[i] < min[i % 3] && (min[i % 3] = few[i]), few[i] > max[i % 3] && (max[i % 3] = few[i]))
  const spare = 0.15 * Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2])
  return crosses(min.map((v) => v - spare), max.map((v) => v + spare), at, d, far) ? some(o, world, 1) : null
}
/** A qué distancia da el rayo en alguna malla; Infinity si no da en ninguna antes de `far`. `d`: de largo uno. */
export function glance(state: State, all: readonly Seen[], o: Vec3, d: Vec3, far = Infinity): number {
  let near = far
  for (const s of all) {
    if (s.away) continue
    let P: ArrayLike<number>, C = s.form0.corner, p = o, q = d
    if (skinOf(s.o)?.mats || flattened(s.world)) {
      const points = posed(s, o, d, near)
      if (!points) continue
      P = points
      C = plainTriangles(s.o).corner
    } else {
      const b = worldBox(state, s.o)
      if (!crosses(b.min, b.max, o, d, near)) continue
      // El rayo, en el espacio de la malla y sin volver a medirlo: así la distancia sigue siendo la del mundo
      const back = m4.invert(s.world)
      P = s.form0.P
      p = m4.point(back, o)
      q = m4.dir(back, d)
    }
    for (let i = 0; i < C.length; i += 3) {
      const a = C[i] * 3, b = C[i + 1] * 3, c = C[i + 2] * 3, ax = P[a], ay = P[a + 1], az = P[a + 2], e0 = P[b] - ax, e1 = P[b + 1] - ay, e2 = P[b + 2] - az, f0 = P[c] - ax, f1 = P[c + 1] - ay, f2 = P[c + 2] - az
      const h0 = q[1] * f2 - q[2] * f1, h1 = q[2] * f0 - q[0] * f2, h2 = q[0] * f1 - q[1] * f0, det = e0 * h0 + e1 * h1 + e2 * h2
      if (det === 0) continue
      const s0 = p[0] - ax, s1 = p[1] - ay, s2 = p[2] - az, u = (s0 * h0 + s1 * h1 + s2 * h2) / det
      if (u < 0 || u > 1) continue
      const g0 = s1 * e2 - s2 * e1, g1 = s2 * e0 - s0 * e2, g2 = s0 * e1 - s1 * e0, v = (q[0] * g0 + q[1] * g1 + q[2] * g2) / det
      if (v < 0 || u + v > 1) continue
      const t = (f0 * g0 + f1 * g1 + f2 * g2) / det
      if (t > 0 && t < near) near = t
    }
  }
  return near < far ? near : Infinity
}
