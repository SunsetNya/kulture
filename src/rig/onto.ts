// Una animación pensada para suelo llano, puesta sobre lo que haya de verdad: una cuesta, una escalera, unas piedras. Cada pie que pisa va a la
// altura y con la inclinación de lo que tiene debajo, la cadera baja lo que haga falta para que llegue el de más abajo, y el que va por el aire
// conserva lo que se levantaba.

import { type Vec3, v3 } from "../math/vec.ts"
import type { Obj } from "../core/doc.ts"
import type { Move } from "../core/motion.ts"
import { type Clip, type Posed, type RigDef, evalPose, moveWorld, qbetween, qmul, qrot } from "./rig.ts"
import { cleanPose } from "./bind.ts"
import { type Plant, folds, settle } from "./play.ts"

/** Lo alto que está el suelo bajo un punto, en el espacio del esqueleto, en el instante de una clave; null si ahí no hay. */
export type Under = (p: Vec3, key: number) => number | null
type Rest = { readonly at: Vec3; readonly up: Vec3 }

/** Los puntos de la suela de un pie en una pose. */
export function soleAt(rig: RigDef, at: Posed, i: number): Vec3[] {
  const b = rig.bones[i], q = at.q[i], own = rig.soles?.[b.name] ?? [b.head, b.tail]
  const turn = qmul(q, [-at.rest[i][0], -at.rest[i][1], -at.rest[i][2], at.rest[i][3]])
  return own.map((p) => v3.add(at.head[i], qrot(turn, v3.sub(p, b.head))))
}

/** El plano que mejor sigue el suelo bajo unos puntos. Si no son de un plano (el canto de un peldaño), plano y a la altura del más alto que los sostiene. */
function plane(points: readonly Vec3[], heights: readonly number[], rough: number): Rest {
  const n = points.length, c = points.reduce((s, p, k) => v3.add(s, [p[0] / n, p[1] / n, heights[k] / n]), [0, 0, 0] as Vec3)
  let xx = 0, xy = 0, yy = 0, xz = 0, yz = 0
  points.forEach((p, k) => { const x = p[0] - c[0], y = p[1] - c[1], z = heights[k] - c[2]; xx += x * x; xy += x * y; yy += y * y; xz += x * z; yz += y * z })
  // Con la suela casi sin ancho, solo lo que sube a lo largo
  const soft = 1e-4 * (xx + yy) + 1e-12, det = (xx + soft) * (yy + soft) - xy * xy, a = (xz * (yy + soft) - yz * xy) / det, b = (yz * (xx + soft) - xz * xy) / det
  const off = Math.max(...points.map((p, k) => Math.abs(c[2] + a * (p[0] - c[0]) + b * (p[1] - c[1]) - heights[k])))
  return off > rough || Math.hypot(a, b) > 1 ? { at: [c[0], c[1], Math.max(...heights)], up: [0, 0, 1] } : { at: c, up: v3.norm([-a, -b, 1]) }
}

/**
 * La animación, clave a clave, sobre ese suelo. `touch`: qué pies pisan en cada clave. `ground`: la altura del llano para el que estaba hecha.
 * Devuelve también lo que sube y baja el suelo bajo los pies, lo más que se inclina uno y lo que le falta a alguno para llegar.
 */
export function onto(rig: RigDef, clip: Clip, feet: readonly number[], touch: readonly ReadonlySet<string>[], ground: number, under: Under, size: number): { clip: Clip; low: number; high: number; tilt: number; missed: number; bare: number } {
  let low = Infinity, high = -Infinity, tilt = 0, missed = 0, bare = 0
  const keys = clip.keys.map((key, k) => {
    const at = evalPose(rig.bones, key.pose), goals = feet.map((i): { plant: Plant; rise: number; on: boolean } => {
      const sole = soleAt(rig, at, i), seen = sole.map((p) => under(p, k)), found = seen.filter((h) => h !== null), on = touch[k].has(rig.bones[i].name), side = folds(rig, at, i)
      if (!found.length) { if (on) bare++; return { plant: { i, at: at.head[i], q: at.q[i], side }, rise: 0, on } }
      const most = Math.max(...found), heights = seen.map((h) => h ?? most)
      if (!on) { const rise = most - ground; return { plant: { i, at: v3.add(at.head[i], [0, 0, rise]), q: at.q[i], side }, rise, on } }
      const { at: c, up } = plane(sole, heights, 0.004 * size), q = qbetween([0, 0, 1], up), centre = sole.reduce((s, p) => v3.add(s, v3.scale(p, 1 / sole.length)), [0, 0, 0] as Vec3), level: Vec3 = [centre[0], centre[1], ground]
      const drop: Vec3 = [centre[0], centre[1], c[2] - ((centre[0] - c[0]) * up[0] + (centre[1] - c[1]) * up[1]) / up[2]]
      low = Math.min(low, drop[2] - ground)
      high = Math.max(high, drop[2] - ground)
      tilt = Math.max(tilt, (Math.acos(Math.min(1, up[2])) * 180) / Math.PI)
      return { plant: { i, at: v3.add(drop, qrot(q, v3.sub(at.head[i], level))), q: qmul(q, at.q[i]), side }, rise: drop[2] - ground, on }
    })
    // La cadera va con el pie de más abajo de los que pisan; si no pisa ninguno, con los dos
    const down = goals.filter((g) => g.on), by = down.length ? Math.min(...down.map((g) => g.rise)) : goals.reduce((s, g) => s + g.rise / goals.length, 0), root = rig.bones.find((b) => b.parent === null)!.name
    const r = settle(rig, Math.abs(by) > 1e-9 ? moveWorld(at, key.pose, root, [0, 0, by]) : key.pose, goals.map((g) => g.plant))
    if (down.length) missed = Math.max(missed, r.missed)
    return { ...key, pose: cleanPose(r.pose) }
  })
  return { clip: { ...clip, keys }, low: low < Infinity ? low : 0, high: high > -Infinity ? high : 0, tilt, missed, bare }
}
/** El último camino que ha empezado alguien en un segundo: de él sale el suelo que pisa. */
export const lastWay = (o: Obj, t: number): Move | null => (o.motion?.moves ?? []).filter((m) => m.path && m.bone === undefined && m.start <= t + 1e-6).sort((a, b) => a.start - b.start).at(-1) ?? null
