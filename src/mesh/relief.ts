// Lo que se esculpe en un nivel fino, guardado aparte de la forma grande: cuánto se aparta cada vértice de donde lo deja la subdivisión, en los
// ejes de la propia superficie. Si después se estira la forma, se dobla o cambia de tamaño, los detalles van con ella.

import { type Vec3, v3 } from "../math/vec.ts"
import { KultureError } from "../core/errors.ts"
import { vertexNormals } from "./edit.ts"
import type { Numbers } from "../core/morph.ts"
import type { PolyMesh } from "./mesh.ts"

/** `level`: a cuántas divisiones está; `n`: los vértices que tenía esa malla; `at`, los que se mueven, y `d`, cuánto (a lo largo, de lado y hacia fuera). */
export type Relief = { readonly level: number; readonly n: number; readonly at: Numbers; readonly d: Numbers }

/** Un vecino fijo de cada vértice: con él y la normal salen sus ejes, los mismos por mucho que se mueva la malla. */
const fixed = new WeakMap<object, Int32Array>()
function besides(m: PolyMesh): Int32Array {
  let out = fixed.get(m.FV)
  if (out?.length === m.nv) return out
  out = new Int32Array(m.nv).fill(-1)
  for (let f = 0; f < m.nf; f++) for (let k = m.FO[f], e = m.FO[f + 1]; k < e; k++) if (out[m.FV[k]] < 0) out[m.FV[k]] = m.FV[k + 1 < e ? k + 1 : m.FO[f]]
  fixed.set(m.FV, out)
  return out
}
/** Los ejes de un vértice: a lo largo, de lado y hacia fuera. */
function axesAt(m: PolyMesh, N: ArrayLike<number>, next: Int32Array, v: number): [Vec3, Vec3, Vec3] {
  const n: Vec3 = [N[v * 3], N[v * 3 + 1], N[v * 3 + 2]], u = next[v] < 0 ? ([1, 0, 0] as Vec3) : v3.sub(m.vert(next[v]), m.vert(v)), flat = v3.sub(u, v3.scale(n, v3.dot(u, n))), l = v3.len(flat)
  const t = l > 1e-12 ? v3.scale(flat, 1 / l) : v3.norm(v3.cross(n, Math.abs(n[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0]))
  return [t, v3.cross(n, t), n]
}
/** Una malla con lo esculpido encima. */
export function sculpted(m: PolyMesh, r: Relief): PolyMesh {
  if (m.nv !== r.n) throw new KultureError("lost_detail", `Los detalles esculpidos en el nivel ${r.level} de "@" eran para otras caras.`, { hint: "Al cambiar las caras de la forma base dejan de casar. Deshaz ese cambio, o antes de hacerlo pasa los detalles a la malla con modifier.apply." })
  const N = vertexNormals(m), next = besides(m), P = Array.from(m.P)
  r.at.forEach((v, i) => { const [t, b, n] = axesAt(m, N, next, v); for (let c = 0; c < 3; c++) P[v * 3 + c] += t[c] * r.d[i * 3] + b[c] * r.d[i * 3 + 1] + n[c] * r.d[i * 3 + 2] })
  return m.withPositions(P)
}
/** Lo que hay que apartar una malla para que sea otra con las mismas caras. */
export function reliefOf(m: PolyMesh, wanted: PolyMesh, level: number): Relief {
  const N = vertexNormals(m), next = besides(m), at: number[] = [], d: number[] = [], b = m.bbox(), tiny = 1e-7 * Math.max(1e-9, ...[0, 1, 2].map((c) => b.max[c] - b.min[c])), round = (x: number): number => Math.round(x / tiny) * tiny
  for (let v = 0; v < m.nv; v++) {
    const off = v3.sub(wanted.vert(v), m.vert(v))
    if (v3.len(off) <= 2 * tiny) continue
    at.push(v)
    for (const axis of axesAt(m, N, next, v)) d.push(Number(round(v3.dot(off, axis)).toPrecision(9)))
  }
  return { level, n: m.nv, at, d }
}
