// Cómo se llama cada hueso. En Kulture todos los cuerpos usan los mismos nombres (los de las plantillas), con «.l» y «.r» al final: así
// sirven para cualquiera las mismas órdenes, los límites, reflejar una pose. A un esqueleto de otro programa se le ponen mirando cómo
// está hecho; el nombre que traía se guarda, y con él se exporta.

import type { Bone, RigDef } from "./rig.ts"
import { bodyOf } from "./gait.ts"

/** Con número a partir del segundo: columna, columna.2; clavicula.l, clavicula2.l. */
const nth = (word: string, i: number, side = ""): string => `${word}${i ? `${side ? "" : "."}${i + 1}` : ""}${side}`

/** Lo que es cada hueso de un cuerpo de dos o de cuatro patas, con el nombre que tendría en las plantillas. Vacío si no se reconoce. */
export function rolesOf(rig: Pick<RigDef, "bones">): Map<string, string> {
  const out = new Map<string, string>(), body = bodyOf({ ...rig, pose: {}, poses: {}, clips: {} })
  if (!body) return out
  const by = new Map(rig.bones.map((b) => [b.name, b])), trunk = new Set([body.root, ...body.spine, ...body.neck]), four = body.legs.length === 4, put = (bone: string, role: string): void => void (out.has(bone) || out.set(bone, role))
  put(body.root, "cadera")
  body.spine.forEach((b, i) => put(b, i === body.spine.length - 1 ? "pecho" : nth("columna", i)))
  body.neck.forEach((b, i) => put(b, i === body.neck.length - 1 ? "cabeza" : nth("cuello", i)))
  body.tail.forEach((b, i) => put(b, nth("cola", i)))
  const mid = body.legs.reduce((s, l) => s + by.get(l.top)!.head[1], 0) / (body.legs.length || 1)
  for (const [limbs, arm] of [[body.legs, false], [body.arms, true]] as const) for (const l of limbs) {
    const side = l.side > 0 ? ".l" : l.side < 0 ? ".r" : "", front = arm || (four && by.get(l.top)!.head[1] < mid)
    put(l.top, `${front ? "brazo" : "muslo"}${side}`)
    put(l.low, `${front ? "antebrazo" : "pierna"}${side}`)
    if (l.end) put(l.end, `${front ? "mano" : "pie"}${side}`)
    // Lo que hay entre el tronco y el brazo, y los dedos del pie si van todos en un hueso
    const before: string[] = []
    for (let b = by.get(l.top)!.parent; b !== null && !trunk.has(b); b = by.get(b)!.parent) before.unshift(b)
    before.forEach((b, i) => put(b, nth(front ? "clavicula" : "ingle", i, side)))
    const toes = l.end && !front ? rig.bones.filter((b) => b.parent === l.end) : []
    if (toes.length === 1) put(toes[0].name, `dedos${side}`)
  }
  return new Set(out.values()).size === out.size ? out : new Map()
}

const SIDE = /(^|[_.\-: ])([Ll]eft|[Rr]ight|LEFT|RIGHT|[LlRr])(?=$|[_.\-: ])|(Left|Right)(?=[A-Z\d_.\-: ]|$)|^(left|right)(?=[A-Z])/
/** Un nombre de otro programa con su lado al final: LeftHandThumb1 → HandThumb1.l. El mismo si no dice de qué lado es. */
export function sided(name: string): string {
  const m = SIDE.exec(name)
  if (!m) return name
  const word = (m[2] ?? m[3] ?? m[4]).toLowerCase(), rest = `${name.slice(0, m.index)}${name.slice(m.index + m[0].length)}`.replace(/^[_.\-: ]+|[_.\-: ]+$/g, "").replace(/([_.\-: ])[_.\-: ]+/g, "$1")
  return rest ? `${rest}.${word[0]}` : name
}

/** Los huesos con los nombres de aquí, y cada uno con el que traía. */
export function christened(bones: readonly Bone[]): Bone[] {
  const roles = rolesOf({ bones })
  if (!roles.size) return [...bones]
  const taken = new Set(roles.values()), to = new Map<string, string>()
  for (const b of bones) {
    let name = roles.get(b.name) ?? sided(b.name)
    if (!roles.has(b.name)) { if (taken.has(name)) name = b.name; for (let n = 2; taken.has(name); n++) name = `${b.name}.${n}`; taken.add(name) }
    to.set(b.name, name)
  }
  return bones.map((b) => ({ ...b, name: to.get(b.name)!, parent: b.parent === null ? null : to.get(b.parent)!, ...(to.get(b.name) !== b.name ? { source: b.name } : {}) }))
}
