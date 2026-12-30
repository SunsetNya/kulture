// De una postura de un brazo (o de una pierna) a otra, como lo hace un cuerpo: girando cada articulación, no llevando la punta en línea
// recta y viendo por dónde cae el codo. En línea recta, la mano que va del muslo a la cabeza roza el hombro, y ahí el codo no sabe por
// qué lado ir: daba saltos de medio metro.
//
// Cada articulación se mira desde una dirección suya que queda en medio de todo lo que puede hacer (el brazo, adelante, abajo y afuera;
// el antebrazo, a medio doblar): lo que se aparta de ella y lo que gira sobre sí misma son números que no dan la vuelta en ninguna
// postura posible, así que lo que hay entre dos se mezcla sin tener que elegir lado.

import { type Vec3, v3 } from "../math/vec.ts"
import { type Pose, type Quat, type RigDef, QI, evalPose, qaxis, qbetween, qconj, qmul, qnorm, qrot } from "./rig.ts"

const DEG = 180 / Math.PI, MIDFOLD = (70 * Math.PI) / 180
/** Lo que se sabe de una articulación: su giro en reposo y el que lleva el hueso, de como apunta en reposo, a su dirección de en medio. */
type Middle = { readonly rest: Quat; readonly to: Quat; readonly way: Vec3 }
/** Un giro visto desde ahí: hacia dónde y cuánto se aparta (el eje por los radianes) y cuánto gira sobre sí. */
type Seen = { readonly off: Vec3; readonly spin: number }

const middles = new WeakMap<RigDef["bones"], { limits: RigDef["limits"]; of: Map<string, Middle> }>()
function middleOf(rig: RigDef, name: string): Middle {
  let mine = middles.get(rig.bones)
  if (!mine || mine.limits !== rig.limits) middles.set(rig.bones, (mine = { limits: rig.limits, of: new Map() }))
  let hit = mine.of.get(name)
  if (!hit) {
    const at = evalPose(rig.bones, REST), i = at.index.get(name)!, own = v3.norm(v3.sub(at.tail[i], at.head[i])), limit = rig.limits?.[name], up = rig.bones[i].parent
    let way = limit?.around ? v3.norm(limit.around) : own
    if (limit?.hinge && up !== null) {
      const u = at.index.get(up)!, along = v3.norm(v3.sub(at.tail[u], at.head[u])), out = v3.sub(limit.hinge, v3.scale(along, v3.dot(limit.hinge, along)))
      if (v3.len(out) > 1e-6) way = v3.add(v3.scale(along, Math.cos(MIDFOLD)), v3.scale(v3.norm(out), Math.sin(MIDFOLD)))
    }
    mine.of.set(name, (hit = { rest: at.rest[i], to: qbetween(own, way), way }))
  }
  return hit
}
const REST: Pose = {}

function seen({ rest, to, way }: Middle, q: Quat): Seen {
  const turn = qmul(qmul(qmul(rest, q), qconj(rest)), qconj(to)), now = qrot(turn, way), axis = v3.cross(way, now), sin = v3.len(axis), far = Math.atan2(sin, v3.dot(way, now))
  const own = qmul(qconj(qbetween(way, now)), turn), spin = 2 * Math.atan2(own[0] * way[0] + own[1] * way[1] + own[2] * way[2], own[3])
  return { off: sin > 1e-12 ? v3.scale(axis, far / sin) : [0, 0, 0], spin: spin - 2 * Math.PI * Math.round(spin / (2 * Math.PI)) }
}
function unseen({ rest, to, way }: Middle, { off, spin }: Seen): Quat {
  const far = v3.len(off), turn = qmul(qmul(far > 1e-12 ? qaxis(v3.scale(off, 1 / far), far * DEG) : QI, qaxis(way, spin * DEG)), to)
  return qnorm(qmul(qmul(qconj(rest), turn), rest))
}

/** De los giros de unos huesos en una pose a los de otra. En `u` = 0 y 1, exactamente esas. */
export function between(rig: RigDef, a: Pose, b: Pose, names: readonly string[], u: number): Pose {
  if (u <= 0 || a === b) return a
  const out: { [bone: string]: Pose[string] } = { ...a }
  for (const name of names) {
    const p = a[name]?.q ?? QI, q = b[name]?.q ?? QI
    if (u >= 1 || p.every((v, i) => v === q[i])) {
      out[name] = { ...a[name], q }
      continue
    }
    const m = middleOf(rig, name), A = seen(m, p), B = seen(m, q)
    out[name] = { ...a[name], q: unseen(m, { off: v3.lerp(A.off, B.off, u), spin: A.spin + (B.spin - A.spin) * u }) }
  }
  return out
}
/** Una pose con esos huesos en su dirección de en medio, sin girar sobre sí: desde ahí todo lo que puede hacer una articulación queda a menos de media vuelta. */
export function midway(rig: RigDef, pose: Pose, names: readonly string[]): Pose {
  return { ...pose, ...Object.fromEntries(names.map((name) => [name, { ...pose[name], q: unseen(middleOf(rig, name), { off: [0, 0, 0], spin: 0 }) }])) }
}
