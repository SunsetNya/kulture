// Los dedos de una mano: un gesto con nombre, dedo a dedo, o cerrados sobre algo hasta tocarlo. Lo usan rig.pose y anim.pose.

import { type Vec3, m4, v3 } from "../math/vec.ts"
import type { Tx } from "../core/ops.ts"
import { S, validate } from "../core/schema.ts"
import { type Obj, type State, descendants, isShown, neutralMesh, shownTriangles, worldMatrix } from "../core/doc.ts"
import { KultureError } from "../core/errors.ts"
import { Probe } from "../query/probe.ts"
import { type RigDef, evalPose, qconj, qmul } from "../rig/rig.ts"
import { skinnedBy } from "../rig/bind.ts"
import { type Arm, palmOf } from "../rig/tasks.ts"
import { bodyOf } from "../rig/gait.ts"
import { type Curl, type Hand, SHAPES, type Shape, closeOn, handOf, restsOf, shaped, slotOf } from "../rig/fingers.ts"

type Rig = Obj & { rig: RigDef }
type Holder = Pick<Arm, "bone" | "side">

/** Lo que se le puede decir a una mano: vale para rig.pose y para anim.pose. */
export const HAND = `En una mano con dedos, cómo los pone: ${Object.keys(SHAPES).map((x) => `"${x}"`).join(", ")}; { thumb, index, middle, ring, little, fan }: de 0 (recto) a 1 (cerrado), y los grados que se abren; o { on: "pomelo" }: se cierran hasta tocarlo, sin mover la mano (con \`on\`, los dedos que se digan van como se diga). null los suelta.`
const NAMES = ["thumb", "index", "middle", "ring", "little"] as const
const FINGERS = { ...Object.fromEntries(NAMES.map((n) => [n, S.num("De 0, recto, a 1, cerrado.", { optional: true, min: -0.5, max: 1 })])), fan: S.num("Grados que se abren.", { optional: true, min: -10, max: 30 }), on: S.any("El id de lo que coge, o varios: [\"copa\", \"pie\"].", { optional: true, names: "object" }) }

/** Lo pedido a unos dedos: un gesto, o cerrarse sobre algo (`on`) con los que se digan de otra manera (`own`: qué dedos). */
export type HandWish = { readonly shape: Shape; readonly on: readonly string[] | null; readonly own: readonly number[] }
export function handWish(v: unknown, path: string): HandWish {
  if (typeof v === "string") {
    const s = SHAPES[v]
    if (!s) throw new KultureError("bad_params", `No conozco el gesto "${v}".`, { path, hint: `Gestos: ${Object.keys(SHAPES).join(", ")}. Dedo a dedo: { index: 0, middle: 1, … }. Para cerrarla sobre un objeto: { on: "${v}" }.`, received: v })
    return { shape: s, on: null, own: [] }
  }
  const q = validate((v && typeof v === "object" && !Array.isArray(v) ? v : { v }) as Record<string, unknown>, FINGERS, path) as Record<string, any>
  const on = q.on === undefined ? null : [q.on].flat()
  if (on && (!on.length || on.some((x) => typeof x !== "string"))) throw new KultureError("bad_params", "`on` es el id de un objeto, o varios.", { path: `${path}.on`, received: q.on, example: { on: "pomelo" } })
  return { shape: { bend: NAMES.map((n, i) => q[n] ?? SHAPES.relaxed.bend[i]), ...(q.fan !== undefined ? { fan: q.fan } : {}) }, on, own: NAMES.flatMap((n, i) => (q[n] === undefined ? [] : [i])) }
}

/** El lado de una mano en su cuerpo. */
const holderOf = (rig: RigDef, bone: string): Holder => ({ bone, side: bodyOf(rig)?.arms.find((a) => a.end === bone)?.side ?? 1 })
/** Los dedos de una mano, o el error que dice que no los tiene. */
export function handHere(rig: RigDef, bone: string, path: string): Hand {
  const hand = handOf(rig, bone, palmOf(rig, holderOf(rig, bone)))
  if (!hand) throw new KultureError("bad_params", `«${bone}» no tiene dedos que mover.`, { path, hint: "Van en el hueso de la mano, con dos dedos o más colgando de él. rig.fingers se los pone a un esqueleto que no los tenga." })
  return hand
}

/** El grueso de cada hueso de los dedos, en el espacio del esqueleto: lo que hay hasta la piel. */
function thinness(state: State, o: Rig, bones: readonly string[]): Map<string, number> {
  const at = new Map(bones.map((n) => [o.rig.bones.findIndex((b) => b.name === n), [] as number[]]))
  for (const m of skinnedBy(state, o.id)) {
    const mesh = neutralMesh(m), sk = m.skin!
    if (sk.n !== mesh.nv) continue
    for (let v = 0; v < mesh.nv; v++) {
      let most = v * 4
      for (let j = most + 1; j < v * 4 + 4; j++) if (sk.w[j] > sk.w[most]) most = j
      const list = at.get(sk.idx[most])
      if (!list) continue
      const b = o.rig.bones[sk.idx[most]], d = v3.sub(m4.point(sk.bind as number[], mesh.vert(v)), b.head), u = v3.norm(v3.sub(b.tail, b.head))
      list.push(v3.len(v3.sub(d, v3.scale(u, v3.dot(d, u)))))
    }
  }
  return new Map([...at].flatMap(([i, list]) => (list.length > 3 ? [[o.rig.bones[i].name, list.sort((a, b) => a - b)[Math.floor(0.6 * list.length)]] as const] : [])))
}
/** Cómo se cierran los dedos de una mano sobre algo, desde donde está. `then`: la escena con la mano ya en su sitio. null si no tiene dedos. */
export function closing(then: State, id: string, arm: Holder, things: readonly string[]): { curl: Curl; touching: number } | null {
  const o = then.objects.get(id)! as Rig, hand = handOf(o.rig, arm.bone, palmOf(o.rig, arm)), others = things.flatMap((t) => then.objects.get(t) ?? [])
  if (!hand || !others.length) return null
  const back = m4.invert(worldMatrix(then, o)), probes = others.flatMap((other) => [other, ...descendants(then, other.id)].flatMap((x) => { if (x.kind !== "mesh" || !x.mesh || !isShown(then, x, other.id)) return []; const tri = shownTriangles(x); return [new Probe(tri.positions, tri.normals, m4.mul(back, worldMatrix(then, x)))] }))
  const at = evalPose(o.rig.bones, o.rig.pose), k = at.index.get(arm.bone)!
  return closeOn(o.rig, restsOf(o.rig), hand, at.head[k], qmul(at.q[k], qconj(at.rest[k])), thinness(then, o, hand.fingers.flatMap((f) => f.bones)), (p: Vec3) => Math.min(...probes.map((x) => { const n = x.nearest(p); return n ? Math.sign(v3.dot(v3.sub(p, n.point), n.normal) || 1) * n.t : Infinity })))
}

/** Los ids de lo que coge, comprobados: están en la escena, tienen algo que tocar y no son el propio esqueleto. */
export const holdOf = (tx: Tx, id: string, on: readonly string[], path: string): string[] =>
  on.map((ref) => {
    const o = tx.obj(ref)
    if (o.id === id || skinnedBy(tx.state, id).some((m) => m.id === o.id)) throw new KultureError("bad_params", `"${o.id}" es el propio personaje.`, { path })
    if (![o, ...descendants(tx.state, o.id)].some((x) => x.kind === "mesh" && x.mesh)) throw new KultureError("bad_params", `"${o.id}" no tiene malla que coger.`, { path })
    return o.id
  })

/** Los dedos de una mano, como se piden. `then`: la escena con la mano ya donde va. `touching`: cuántos dedos tocan lo que coge. */
export function fingersFor(then: State, id: string, bone: string, wish: HandWish, things: readonly string[], path: string): { curl: Curl; touching?: number } {
  const rig = (then.objects.get(id)! as Rig).rig, hand = handHere(rig, bone, path), asked = shaped(rig, restsOf(rig), hand, wish.shape)
  if (!wish.on) return { curl: asked }
  const shut = closing(then, id, holderOf(rig, bone), things)!, said = hand.fingers.filter((f) => wish.own.includes(slotOf(hand, f))).flatMap((f) => f.bones)
  return { curl: { ...shut.curl, ...Object.fromEntries(said.map((b) => [b, asked[b]])) }, touching: shut.touching }
}
/** El aviso de unos dedos que se cierran en el aire. */
export const missed = (bone: string, things: readonly string[]): string => `Ningún dedo de «${bone}» llega a tocar ${things.map((t) => `"${t}"`).join(" ni ")}: se han quedado a medio cerrar. Acerca la mano (la palma, a un par de centímetros y mirándolo) o la cosa.`
