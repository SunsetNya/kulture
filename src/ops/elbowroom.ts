// Si cabe lo que va a hacer. Tumbarse pide dos metros de suelo libre; saltar, que no haya un techo ni una pared por el medio; agacharse, sitio para las
// rodillas. Aquí se mira la escena de verdad, triángulo a triángulo, dentro de la caja que ocupa cada cosa, y se dice qué estorba.

import { type Mat4, type Vec3, m4, v3 } from "../math/vec.ts"
import { type Obj, type State, isShown, shownTriangles, worldBox, worldMatrix } from "../core/doc.ts"
import { Probe } from "../query/probe.ts"

/** Un trozo de espacio visto desde alguien: desde dónde y hasta dónde a su izquierda (x), hacia su espalda (y) y hacia arriba. */
export type Region = { readonly min: Vec3; readonly max: Vec3 }
/** El espacio de quien está en un sitio mirando a otro lado: hacia delante es −Y. */
export function frameAt(at: Vec3, ahead: Vec3): Mat4 {
  const y = v3.norm([-ahead[0], -ahead[1], 0] as Vec3), x: Vec3 = [y[1], -y[0], 0]
  return [x[0], x[1], x[2], 0, y[0], y[1], y[2], 0, 0, 0, 1, 0, at[0], at[1], at[2], 1]
}
/** ¿Queda algo de un triángulo dentro de una caja? Se le van cortando los lados. */
function cuts(tri: number[], { min, max }: Region): boolean {
  let poly = tri
  for (let k = 0; k < 3; k++) for (const [edge, sign] of [[min[k], 1], [max[k], -1]] as const) {
    const out: number[] = [], n = poly.length / 3
    for (let i = 0; i < n; i++) {
      const a = i * 3, b = ((i + 1) % n) * 3, da = sign * (poly[a + k] - edge), db = sign * (poly[b + k] - edge)
      if (da >= 0) out.push(poly[a], poly[a + 1], poly[a + 2])
      if ((da > 0 && db < 0) || (da < 0 && db > 0)) { const u = da / (da - db); for (let c = 0; c < 3; c++) out.push(poly[a + c] + (poly[b + c] - poly[a + c]) * u) }
    }
    if (out.length < 9) return false
    poly = out
  }
  return true
}
/** Lo primero que se encuentra dentro de alguna de esas cajas, o null si están libres. */
export function inTheWay(state: State, frame: Mat4, regions: readonly Region[], skip: (o: Obj) => boolean): string | null {
  const back = m4.invert(frame), corners = regions.flatMap(({ min, max }) => [0, 1, 2, 3, 4, 5, 6, 7].map((i) => m4.point(frame, [i & 1 ? max[0] : min[0], i & 2 ? max[1] : min[1], i & 4 ? max[2] : min[2]]))), lo = [0, 1, 2].map((k) => Math.min(...corners.map((c) => c[k]))), hi = [0, 1, 2].map((k) => Math.max(...corners.map((c) => c[k])))
  for (const o of state.objects.values()) {
    if (o.kind !== "mesh" || !o.mesh || skip(o) || !isShown(state, o)) continue
    const b = worldBox(state, o)
    if ([0, 1, 2].some((k) => b.max[k] < lo[k] || b.min[k] > hi[k])) continue
    const { positions: T } = shownTriangles(o), M = m4.mul(back, worldMatrix(state, o)), t = new Array<number>(9)
    for (let i = 0; i + 8 < T.length; i += 9) {
      for (let c = 0; c < 9; c += 3) { const p = m4.point(M, [T[i + c], T[i + c + 1], T[i + c + 2]]); (t[c] = p[0]), (t[c + 1] = p[1]), (t[c + 2] = p[2]) }
      if (regions.some((r) => [0, 1, 2].every((k) => Math.min(t[k], t[k + 3], t[k + 6]) <= r.max[k] && Math.max(t[k], t[k + 3], t[k + 6]) >= r.min[k]) && cuts([...t], r))) return o.id
    }
  }
  return null
}

/** Lo que se mete un cuerpo en lo que tiene alrededor: `points`, los de su piel en el mundo. Lo peor, o null si solo roza; `lets`: lo que se deja pasar con cada cosa. */
export function sunkIn(state: State, points: Float64Array, skip: (o: Obj) => boolean, lets: (o: Obj) => number): { by: string; deep: number } | null {
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity], axes: readonly Vec3[] = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]
  for (let i = 0; i < points.length; i++) { const k = i % 3; if (points[i] < lo[k]) lo[k] = points[i]; if (points[i] > hi[k]) hi[k] = points[i] }
  let worst: { by: string; deep: number } | null = null
  for (const o of state.objects.values()) {
    if (o.kind !== "mesh" || !o.mesh || o.skin || skip(o) || !isShown(state, o)) continue
    const b = worldBox(state, o), least = lets(o)
    if ([0, 1, 2].some((k) => b.max[k] < lo[k] + least || b.min[k] > hi[k] - least)) continue
    let probe: Probe | null = null
    for (let i = 0, seen = 0; i < points.length && seen < 400; i += 3) {
      const p: Vec3 = [points[i], points[i + 1], points[i + 2]]
      if ([0, 1, 2].some((k) => p[k] < b.min[k] + least || p[k] > b.max[k] - least)) continue
      seen++
      if (!probe) { const t = shownTriangles(o); probe = new Probe(t.positions, t.normals, worldMatrix(state, o)).many() }
      const hits = axes.map((d) => ({ d, hit: probe!.cast(p, d) })), out = hits.filter((x) => x.hit && v3.dot(x.hit.normal, x.d) > 0)
      if (out.length < 5) continue
      const deep = Math.min(...out.map((x) => x.hit!.t))
      if (deep > least && (!worst || deep > worst.deep)) worst = { by: o.id, deep }
    }
  }
  return worst
}
/** Lo que pisa quien está en un sitio, si es una malla. */
export function floorOf(s: State, p: Vec3, slack: number, skip: (o: Obj) => boolean): string | null {
  let best: { id: string; z: number } | null = null
  for (const o of s.objects.values()) {
    if (o.kind !== "mesh" || !o.mesh || o.skin || skip(o) || !isShown(s, o)) continue
    const b = worldBox(s, o)
    if ([0, 1].some((k) => p[k] < b.min[k] || p[k] > b.max[k]) || b.min[2] > p[2] + slack || b.max[2] < p[2] - slack) continue
    const q = shownTriangles(o), hit = new Probe(q.positions, q.normals, worldMatrix(s, o)).cast([p[0], p[1], p[2] + slack], [0, 0, -1], 2 * slack)
    if (hit && (!best || hit.point[2] > best.z)) best = { id: o.id, z: hit.point[2] }
  }
  return best?.id ?? null
}
/** La altura de lo que hay debajo de un sitio; si nada, la del suelo de la escena. */
export function groundAt(s: State, p: Vec3, from: number, skip: (o: Obj) => boolean): number {
  let best = s.scene.floorHeight ?? -Infinity
  if (best > from) best = -Infinity
  for (const o of s.objects.values()) {
    if (o.kind !== "mesh" || !o.mesh || o.skin || skip(o) || !isShown(s, o)) continue
    const b = worldBox(s, o)
    if (p[0] < b.min[0] || p[0] > b.max[0] || p[1] < b.min[1] || p[1] > b.max[1] || b.min[2] > from || b.max[2] <= best) continue
    const t = shownTriangles(o), hit = new Probe(t.positions, t.normals, worldMatrix(s, o)).cast([p[0], p[1], from], [0, 0, -1])
    if (hit && hit.point[2] > best) best = hit.point[2]
  }
  return best > -Infinity ? best : Math.min(p[2], 0)
}
