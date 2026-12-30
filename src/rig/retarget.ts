// Una animación de un cuerpo, hecha por otro. Los huesos se emparejan por lo que son, no por cómo miden: una pierna apunta a donde apunta la
// otra, aunque sea el doble de larga, y un brazo que en reposo está en cruz hace lo mismo que uno que cuelga. Pies, tronco y cabeza se
// giran lo que se giran los otros desde su reposo, que en los dos es estar de pie. La cadera se desplaza en proporción a las piernas, y sube
// o baja lo justo para que los pies queden sobre el suelo igual que en el original.

import { type Vec3, v3 } from "../math/vec.ts"
import { cleanPose } from "./bind.ts"
import { handOf, palmAt } from "./fingers.ts"
import { bodyOf } from "./gait.ts"
import { lowest } from "./plant.ts"
import { rolesOf } from "./roles.ts"
import { type BonePose, type Clip, type Key, type Pose, type Quat, type RigDef, evalPose, qbetween, qconj, qmul, qnorm, qrot, restQuat } from "./rig.ts"

/** Los huesos que cuentan por hacia dónde apuntan; los demás, por cuánto han girado. */
const POINTS = /^(clavicula|brazo|antebrazo|mano|muslo|pierna|cola|ingle)\d*(\.\d+)?(\.[lr])?$/

export type Pairs = { /** De cada hueso del que copia, el del otro. */ readonly of: ReadonlyMap<string, string>; readonly points: ReadonlySet<string>; /** Lo que se mueve en el otro y aquí no hay. */ readonly lacks: string[] }

/** Qué hueso de uno es cuál del otro: el que se llama igual o, si no, el que hace lo mismo en el cuerpo. */
export function pairs(to: RigDef, from: RigDef): Pairs {
  const mine = rolesOf(to), its = rolesOf(from), names = new Set(from.bones.map((b) => b.name)), byRole = new Map([...its].map(([bone, role]) => [role, bone])), of = new Map<string, string>(), points = new Set<string>()
  for (const b of to.bones) {
    const role = mine.get(b.name), twin = (role !== undefined ? byRole.get(role) : undefined) ?? (names.has(b.name) && !its.has(b.name) ? b.name : undefined) ?? (names.has(b.name) && !mine.size ? b.name : undefined)
    if (twin === undefined) continue
    of.set(b.name, twin)
    if (POINTS.test(role ?? b.name)) points.add(b.name)
  }
  // Los dedos: cada mano con la suya, el pulgar con el pulgar y los demás por orden, se llamen como se llamen
  for (const side of [".l", ".r"]) {
    const a = to.bones.find((b) => mine.get(b.name) === `mano${side}`), b = from.bones.find((b) => its.get(b.name) === `mano${side}`), s = side === ".l" ? 1 : -1, A = a && handOf(to, a.name, palmAt(a, s)), B = b && handOf(from, b.name, palmAt(b, s))
    if (!A || !B) continue
    const others = B.fingers.filter((f) => !f.thumb)
    for (const f of A.fingers) {
      const twin = f.thumb ? B.fingers.find((g) => g.thumb) : others.length === A.fingers.filter((g) => !g.thumb).length ? others[A.fingers.filter((g) => !g.thumb).indexOf(f)] : others.toSorted((x, y) => Math.abs(x.at - f.at) - Math.abs(y.at - f.at))[0]
      // Desde la punta: hay manos que llevan además el hueso de dentro de la palma
      if (twin && !f.bones.some((n) => of.has(n))) for (let i = 1; i <= Math.min(f.bones.length, twin.bones.length); i++) { const n = f.bones.at(-i)!; of.set(n, twin.bones.at(-i)!); points.add(n) }
    }
  }
  const used = new Set(of.values())
  return { of, points, lacks: from.bones.map((b) => b.name).filter((n) => !used.has(n)) }
}

const dirOf = (rig: RigDef, i: number): Vec3 => v3.sub(rig.bones[i].tail, rig.bones[i].head)

/** La misma animación para otro esqueleto. `ground`: el suelo de cada uno, en su espacio. */
export function retarget(to: RigDef, from: RigDef, clip: Clip, { of, points }: Pairs, ground: { to: number; from: number }): Clip {
  const its = new Map(from.bones.map((b, i) => [b.name, i])), A = bodyOf(to), B = bodyOf(from), restTo = to.bones.map(restQuat), restFrom = from.bones.map(restQuat)
  const hip = (rig: RigDef, root: string | undefined, floor: number): number => rig.bones.find((b) => b.name === (root ?? rig.bones[0].name))!.head[2] - floor
  const root = A?.root ?? to.bones.find((b) => of.has(b.name))?.name ?? to.bones[0].name, twin = of.get(root), a = hip(to, root, ground.to), b = hip(from, twin, ground.from), k = a > 1e-6 && b > 1e-6 ? a / b : 1
  const lean = to.bones.map((x, i): Quat => (points.has(x.name) ? qbetween(dirOf(to, i), dirOf(from, its.get(of.get(x.name)!)!)) : [0, 0, 0, 1])), up = to.bones.map((x) => (x.parent === null ? -1 : to.bones.findIndex((y) => y.name === x.parent)))
  const feet = (rig: RigDef, body: typeof A): number[] => (body?.legs ?? []).map((l) => rig.bones.findIndex((x) => x.name === l.end))
  const low = (rig: RigDef, list: number[], pose: Pose, floor: number): number => Math.min(...list.map((i) => lowest(rig, i, pose, floor))), mineFeet = feet(to, A), itsFeet = feet(from, B)

  const poseOf = (pose: Pose): Pose => {
    const p = evalPose(from.bones, pose), out: { [bone: string]: BonePose } = {}, q: Quat[] = []
    to.bones.forEach((bone, i) => {
      const f = up[i] < 0 ? restTo[i] : qmul(q[up[i]], qmul(qconj(restTo[up[i]]), restTo[i])), t = of.get(bone.name)
      if (t === undefined) return void (q[i] = f)
      const j = its.get(t)!, turned = qmul(p.q[j], qconj(restFrom[j]))
      q[i] = qnorm(qmul(qmul(turned, lean[i]), restTo[i]))
      out[bone.name] = { q: qnorm(qmul(qconj(f), q[i])) }
    })
    if (twin !== undefined) {
      const j = its.get(twin)!, i = to.bones.findIndex((x) => x.name === root), by = v3.scale(v3.sub(p.head[j], from.bones[j].head), k)
      const put = (d: Vec3): Pose => { const pi = up[i], f = pi < 0 ? restTo[i] : qmul(q[pi], qmul(qconj(restTo[pi]), restTo[i])); return { ...out, [root]: { ...out[root], t: qrot(qconj(f), d) } } }
      let made = put(by)
      // Con otras proporciones, los pies quedarían en el aire o hundidos: la altura la mandan ellos
      if (mineFeet.length && itsFeet.length) made = put(v3.add(by, [0, 0, low(from, itsFeet, pose, ground.from) * k - low(to, mineFeet, made, ground.to)]))
      return cleanPose(made)
    }
    return cleanPose(out)
  }
  const back = new Map([...of].map(([m, t]) => [t, m]))
  return {
    duration: clip.duration, loop: clip.loop,
    keys: clip.keys.map((key): Key => { const pins = key.pins?.flatMap((p) => back.get(p) ?? []); return { t: key.t, ease: key.ease, pose: poseOf(key.pose), ...(pins?.length ? { pins } : {}) } }),
  }
}
