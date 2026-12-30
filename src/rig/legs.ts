// Las piernas de un cuerpo, tengan las que tengan: dónde están, hasta dónde llegan y cómo rueda el pie sobre su suela.

import { type Vec3, v3 } from "../math/vec.ts"
import type { Quat, RigDef } from "./rig.ts"
import { natural, posedOf, solesOf } from "./play.ts"

const RAD = Math.PI / 180
export type Limb = { readonly top: string; readonly low: string; readonly end: string | null; readonly side: number }
/** Las partes de un cuerpo. `root` lo lleva todo; `spine` va de la cadera al pecho y `neck` del cuello a la cabeza. */
export type Body = { readonly root: string; readonly spine: readonly string[]; readonly neck: readonly string[]; readonly legs: readonly Limb[]; readonly arms: readonly Limb[]; readonly tail: readonly string[] }
export type Leg = { readonly i: number; readonly bone: string; readonly side: number; readonly top: Vec3; readonly ankle: Vec3; readonly q: Quat; readonly sole: readonly Vec3[]; readonly reach: number; readonly knee: Vec3 }
/** Las piernas de un cuerpo, en reposo. */
export function legsOf(rig: RigDef, body: Body): Leg[] {
  const rest = posedOf(rig.bones, {})
  return body.legs.map((l) => {
    const top = rest.index.get(l.top)!, low = rest.index.get(l.low)!, i = rest.index.get(l.end!)!, reach = v3.dist(rest.head[top], rest.head[low]) + v3.dist(rest.head[low], rest.head[i])
    const knee = natural(rig, i) ?? ([0, -1, 0] as Vec3)
    return { i, bone: l.end!, side: l.side, top: rest.head[top], ankle: rest.head[i], q: rest.q[i], sole: solesOf(rig, i), reach, knee: v3.scale(knee, 0.2 * reach) }
  })
}
/** A qué altura del suelo queda el tobillo con el pie inclinado esos grados: lo más bajo de su suela lo toca. */
export const perched = ({ ankle, sole }: Leg, deg: number): number => {
  const s = Math.sin(-deg * RAD), c = Math.cos(deg * RAD)
  return -Math.min(...sole.map((p) => (p[1] - ankle[1]) * s + (p[2] - ankle[2]) * c))
}
/** Cuánto se va hacia atrás el tobillo al inclinar el pie desde plano, rodando sobre la suela sin resbalar: su altura por lo que gira. */
export function rolled(leg: Leg, deg: number): number {
  const n = Math.ceil(Math.abs(deg)), h = deg / (n || 1)
  let sum = 0
  for (let k = 0; k < n; k++) sum += (perched(leg, k * h) + perched(leg, (k + 1) * h)) / 2
  return sum * h * RAD
}
