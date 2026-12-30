// Cortar una cara en triángulos por donde se pueda volver a juntar: seguidos y desde una misma esquina, que es como glTF dice que varios son una sola.

import { type Vec3, v3 } from "../math/vec.ts"

const spot = (V: ArrayLike<number>, corner: readonly number[], i: number): Vec3 => [V[corner[i] * 3], V[corner[i] * 3 + 1], V[corner[i] * 3 + 2]]
/** Un cuadro en dos triángulos, por la diagonal que queda dentro: siempre desde una misma esquina. */
export function quadFan(V: ArrayLike<number>, corner: readonly number[], start: number, count: number): number[] {
  if (count === 3) return [0, 1, 2]
  const p = [0, 1, 2, 3].map((i) => spot(V, corner, start + i)), n = (a: Vec3, b: Vec3, c: Vec3): Vec3 => v3.cross(v3.sub(b, a), v3.sub(c, a))
  return v3.dot(n(p[0], p[1], p[2]), n(p[0], p[2], p[3])) >= 0 ? [0, 1, 2, 0, 2, 3] : [1, 2, 3, 1, 3, 0]
}
/** `cut`: quien sabe partir un contorno cualquiera (mesh/boolean.ts, que tarda en cargar y aquí solo hace falta si la cara es rara). */
export type Cut = (loops: [number, number][][]) => number[] | null
export function concave(V: ArrayLike<number>, corner: readonly number[], start: number, count: number, cut: Cut): number[] {
  const p = Array.from({ length: count }, (_, i) => spot(V, corner, start + i)), N = p.reduce((s, a, i) => v3.add(s, v3.cross(a, p[(i + 1) % count])), [0, 0, 0] as Vec3), fan = Array.from({ length: count - 2 }, (_, i) => [0, i + 1, i + 2])
  // Desde alguna esquina se ven todas las demás
  for (let k = 0; k < count; k++) if (fan.every((t) => { const [a, b, c] = t.map((i) => p[(i + k) % count]); return v3.dot(v3.cross(v3.sub(b, a), v3.sub(c, a)), N) > 0 })) return fan.flat().map((i) => (i + k) % count)
  const n = v3.norm(N), u = v3.norm(v3.cross(Math.abs(n[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0], n)), w = v3.cross(n, u)
  return Array.from(cut([p.map((q) => [v3.dot(q, u), v3.dot(q, w)] as [number, number])]) ?? fan.flat())
}
