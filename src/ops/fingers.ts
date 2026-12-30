// Ponerle dedos a un esqueleto que no los tiene: se buscan en la malla de la mano o, si es una manopla, se ponen por proporciones.

import { type Vec3, m4, r3, v3 } from "../math/vec.ts"
import { defineOp, runOp } from "../core/ops.ts"
import { memo } from "../core/memo.ts"
import { S } from "../core/schema.ts"
import { type Obj, neutralMesh, worldMatrix } from "../core/doc.ts"
import { KultureError } from "../core/errors.ts"
import type { RigDef } from "../rig/rig.ts"
import { neverPulls, skinnedBy } from "../rig/bind.ts"
import { bodyOf } from "../rig/gait.ts"
import { handLong, handOf, palmAt } from "../rig/fingers.ts"
import { type Found, findFingers, guessFingers } from "../rig/handshape.ts"
import { otherSide, rigObject } from "./rig.ts"

/** Cómo se llaman, según cuántos sean. */
const NAMES: { readonly [count: number]: readonly string[] } = { 1: ["indice"], 2: ["indice", "corazon"], 3: ["indice", "corazon", "menique"], 4: ["indice", "corazon", "anular", "menique"] }

defineOp({
  name: "rig.fingers",
  label: "Poner dedos",
  summary:
    "Le pone huesos en los dedos a un esqueleto: los busca en la malla de cada mano (cuántos hay, dónde están sus nudillos y cuál es el pulgar) y recalcula los pesos. Con dedos, la mano se cierra sola sobre lo que coge (anim.pose con reach, anim.carry), va suelta al andar y hace gestos (anim.pose { bones: { \"mano.r\": { hand: \"fist\" } } }).",
  params: {
    target: S.ref("Esqueleto, con su malla ya vinculada."),
    hands: S.arr(S.str("Hueso de la mano."), "Qué manos. Sin decirlo, las dos.", { optional: true }),
    count: S.int("Cuántos dedos, con el pulgar, si la malla es una manopla y no se distinguen.", { optional: true, min: 2, max: 5 }),
  },
  examples: [{ target: "esqueleto" }, { target: "esqueleto", hands: ["mano.r"], count: 4 }],
  run(tx, p) {
    const o = rigObject(tx, p.target) as Obj & { rig: RigDef }, body = bodyOf(o.rig), W = worldMatrix(tx.state, o), hands: string[] = p.hands ?? (body?.arms ?? []).flatMap((a) => a.end ?? [])
    if (!hands.length) throw new KultureError("not_found", `No sé cuáles son las manos de "${o.id}".`, { path: "hands", hint: `Di sus huesos: hands: ["mano.l", "mano.r"]. Huesos: ${o.rig.bones.map((b) => b.name).slice(0, 40).join(", ")}.` })
    const add: Record<string, unknown>[] = [], set: Record<string, unknown>[] = [], out: Record<string, unknown> = {}
    const worn = skinnedBy(tx.state, o.id).map((m) => ({ mesh: neutralMesh(m), skin: m.skin! })).filter((m) => m.skin.n === m.mesh.nv)
    /** La piel que lleva sobre todo ese hueso, en el espacio del esqueleto. */
    const skinOf = (bone: number): { P: number[]; edges: [number, number][] } => {
      const P: number[] = [], edges: [number, number][] = []
      for (const { mesh, skin } of worn) {
        // Las botas no pueden llevar la mano: no hay que calcularles los pesos para saberlo
        if (neverPulls(skin, bone)) continue
        // De una vez: los pesos de una malla pueden estar aún por calcular, y cada lectura lo comprueba
        const id = new Int32Array(mesh.nv).fill(-1), { idx, w } = skin
        let any = false
        for (let v = 0; v < mesh.nv; v++) {
          let much = 0
          for (let j = v * 4; j < v * 4 + 4; j++) if (idx[j] === bone) much += w[j]
          if (much < 0.5) continue
          id[v] = P.length / 3
          const q = m4.point(skin.bind as number[], mesh.vert(v))
          P.push(q[0], q[1], q[2])
          any = true
        }
        if (any) for (const k of mesh.edges().keys()) { const [a, b] = mesh.edgeFromKey(k); if (id[a] >= 0 && id[b] >= 0) edges.push([id[a], id[b]]) }
      }
      return { P, edges }
    }
    for (const [k, name] of hands.entries()) {
      const bone = o.rig.bones.find((b) => b.name === name)
      if (!bone) throw new KultureError("not_found", `El esqueleto no tiene ningún hueso "${name}".`, { path: `hands[${k}]`, hint: `Huesos: ${o.rig.bones.map((b) => b.name).join(", ")}.` })
      const side = body?.arms.find((a) => a.end === name)?.side ?? (Math.sign(bone.head[0]) || 1), palm = palmAt(bone, side)
      if (handOf(o.rig, name, palm)) { out[name] = "ya tenía dedos"; continue }
      const { P, edges } = skinOf(o.rig.bones.indexOf(bone))
      let found = memo("dedos", { P, edges, head: bone.head, tail: bone.tail }, () => findFingers(P, edges, bone.head, bone.tail)), guessed = false
      if (found.length < 2 || (p.count && found.length !== p.count)) {
        if (!p.count) throw new KultureError("not_found", `En la malla no se distinguen los dedos de «${name}»${found.length === 1 ? ": solo asoma uno" : ""}.`, { path: "hands", hint: "Si es una manopla, di cuántos quieres (count: 4) y los pongo por proporciones. Si tiene dedos, que el hueso de la mano vaya de la muñeca a la punta (rig.edit { set })." })
        // Hacia el pulgar: con el brazo caído, hacia delante; en cruz, también
        const d = v3.norm(v3.sub(bone.tail, bone.head)), toward = v3.norm(v3.sub([0, -1, 0], v3.scale(d, v3.dot([0, -1, 0], d)))), long = v3.dist(bone.head, bone.tail)
        let half = 0
        for (let i = 0; i < P.length; i += 3) { const q = v3.sub([P[i], P[i + 1], P[i + 2]], bone.head), t = v3.dot(q, d); if (t > 0.35 * long && t < 0.7 * long && v3.len(v3.sub(q, v3.scale(d, t))) < 0.8 * long) half = Math.max(half, Math.abs(v3.dot(q, toward))) }
        found = guessFingers(bone.head, bone.tail, toward, half || 0.22 * long, p.count)
        guessed = true
      }
      const suffix = /[._-][lLrR]$/.exec(name)?.[0] ?? "", long = found.filter((f) => !f.thumb), names = NAMES[Math.min(4, long.length)], put = (f: Found, base: string): void => {
        for (let j = 0; j < 3; j++) add.push({ name: `${base}.${j + 1}${suffix}`, parent: j ? `${base}.${j}${suffix}` : name, head: m4.point(W, f.joints[j]), tail: m4.point(W, f.joints[j + 1]) })
      }
      for (const f of found.filter((f) => f.thumb)) put(f, "pulgar")
      long.forEach((f, i) => put(f, names[i] ?? `dedo${i + 1}`))
      // La mano acaba en los nudillos
      const knuckles = v3.scale(long.reduce((a, f) => v3.add(a, f.joints[0]), [0, 0, 0] as Vec3), 1 / long.length)
      set.push({ bone: name, tail: m4.point(W, knuckles) })
      out[name] = { fingers: found.length, ...(found.some((f) => f.thumb) ? {} : { thumb: false }), ...(guessed ? { guessed: true } : {}) }
    }
    if (!add.length) throw new KultureError("no_effect", "Esas manos ya tienen dedos.", { path: "hands" })
    const taken = add.find((b) => o.rig.bones.some((x) => x.name === b.name))
    if (taken) throw new KultureError("bad_params", `Ya hay un hueso "${taken.name}".`, { path: "hands", hint: "Quítalo o cámbiale el nombre antes: rig.edit { remove }." })
    runOp(tx, tx.state, { op: "rig.edit", target: o.id, add, set }, `los dedos de "${o.id}"`, new Set([o.id]))
    const now = rigObject(tx, o.id)
    for (const name of hands) if (typeof out[name] === "object") (out[name] as Record<string, unknown>).long = r3(handLong(now.rig, name) * v3.len(m4.dir(W, [0, 0, 1])))
    tx.focus(o.id)
    return { id: o.id, hands: out, bones: add.map((b) => b.name), pairs: hands.every((h) => otherSide(h) && hands.includes(otherSide(h)!)) }
  },
})
