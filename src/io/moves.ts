// El movimiento de un esqueleto, solo, para los programas de captura y de animación: un BVH por cada animación.

import { basename, dirname, extname, join } from "node:path"
import { KultureError, suggest } from "../core/errors.ts"
import { type Obj, type State, descendants, getObject, worldMatrix } from "../core/doc.ts"
import { type Vec3, m4, v3 } from "../math/vec.ts"
import { stateAtTime, timeLength } from "../core/time.ts"
import { playPose } from "../rig/play.ts"
import { type Clip, type Pose, type Quat, evalPose, qconj, qeuler, qmul, qnorm, qrot, restQuat } from "../rig/rig.ts"
import type { Limb, bvhText } from "./bvh.ts"
import { writeSafe } from "./safe.ts"

/** La animación que es toda la escena: se llama como en un GLB. */
const SCENE = "escena"
/** Con la Y arriba y en centímetros, que es lo que esperan casi todos. */
const CM = 100, up = ([x, y, z]: Vec3, k = 1): Vec3 => [x * k, z * k, -y * k], turned = ([x, y, z, w]: Quat): Quat => [x, z, -y, w]

export function exportBVH(state: State, file: string, ids: string[] | undefined, { clip, fps = 30 }: { clip?: unknown; fps?: unknown }, write: typeof bvhText): { file: string; bytes: number; files?: string[]; skeleton: string; bones: number; clips: { clip: string; frames: number; seconds: number; file: string }[]; note: string } {
  const example = { action: "export", format: "bvh", objects: ["ana"], clip: "walk" }, all = ids ? [...new Set(ids.flatMap((id) => { const o = getObject(state, id); return [o, ...descendants(state, o.id)] }))] : [...state.objects.values()], rigs = all.filter((o): o is Obj & { rig: NonNullable<Obj["rig"]> } => !!o.rig)
  if (!rigs.length) throw new KultureError("no_effect", "No hay ningún esqueleto que exportar.", { path: "objects", hint: "Un BVH lleva el movimiento de un esqueleto, no mallas. rig.create hace uno.", example })
  if (rigs.length > 1) throw new KultureError("bad_params", `Hay ${rigs.length} esqueletos: ${rigs.slice(0, 20).map((o) => `"${o.id}"`).join(", ")}.`, { path: "objects", hint: "Un BVH es de uno solo: di cuál en `objects`.", example: { ...example, objects: [rigs[0].id] } })
  if (typeof fps !== "number" || !(fps >= 1 && fps <= 240)) throw new KultureError("bad_params", "`fps` son los fotogramas por segundo del archivo: de 1 a 240 (30 si no se dice).", { path: "fps", received: fps, example: { ...example, fps: 60 } })
  const o = rigs[0], { rig } = o, bones = rig.bones, names = Object.keys(rig.clips).filter((k) => rig.clips[k].keys.length), asked = clip === undefined ? names.filter((k) => !rig.clips[k].spare) : ([clip].flat() as unknown[])
  for (const c of asked) if (typeof c !== "string" || !(names.includes(c) || c === SCENE)) throw new KultureError("not_found", `"${o.id}" no tiene la animación ${JSON.stringify(c)}.`, { path: "clip", hint: names.length ? `Tiene: ${names.join(", ")}.${suggest(String(c), names)}` : "No tiene ninguna: anim.gait le da una de andar.", example: { ...example, objects: [o.id], ...(names.length ? { clip: names[0] } : {}) } })
  // Sin animación, su pose de ahora, en un fotograma
  const list: (readonly [string, Clip | null])[] = asked.length ? (asked as string[]).map((n) => [n, rig.clips[n] ?? null] as const) : [["pose", null]]
  // El tamaño que tiene en la escena va en los huesos
  const W = worldMatrix(state, o), k = Math.cbrt(Math.abs(m4.det3(W))) * CM, slot = new Map(bones.map((b, i) => [b.name, i])), above = bones.map((b) => (b.parent === null ? -1 : slot.get(b.parent)!)), Q = bones.map((b) => qconj(restQuat(b)))
  const limbs = bones.map((b, i): Limb => ({ name: b.source ?? b.name, parent: above[i], offset: up(above[i] < 0 ? b.head : v3.sub(b.head, bones[above[i]].head), k), tail: up(v3.sub(b.tail, b.head), k) })), size = Math.max(1e-9, ...limbs.map((l) => v3.len(l.offset)))
  const own = extname(file), stem = join(dirname(file), basename(file, own)), clips: { clip: string; frames: number; seconds: number; file: string }[] = []
  let bytes = 0
  for (const [name, c] of list) {
    // «escena»: lo que hace en ella, con lo que anda y donde está
    const whole = !c && name === SCENE, seconds = whole ? timeLength(state) : (c?.duration ?? 0), frames = Math.max(1, Math.round(seconds * fps) + 1), turns = bones.map((): Quat[] => []), places = bones.map((): Vec3[] => [])
    for (let f = 0; f < frames; f++) {
      const then = whole ? stateAtTime(state, Math.min(seconds, f / fps)) : null, now = then?.objects.get(o.id), pose: Pose = now ? now.rig!.pose : c ? playPose(rig, c, Math.min(c.duration, f / fps)) : rig.pose, p = evalPose(bones, pose)
      const at = now ? m4.decompose(worldMatrix(then!, now)) : null, spin: Quat | null = at && qeuler(at.r), D = bones.map((_, i) => { const d = qmul(p.q[i], Q[i]); return qnorm(spin ? qmul(spin, d) : d) }), H = at ? p.head.map((h) => v3.add(v3.scale(at.t, CM / k), qrot(spin!, h))) : p.head
      bones.forEach((_, i) => {
        const a = above[i]
        turns[i].push(turned(a < 0 ? D[i] : qmul(qconj(D[a]), D[i])))
        places[i].push(up(a < 0 ? H[i] : qrot(qconj(D[a]), v3.sub(H[i], H[a])), k))
      })
    }
    const go = new Map(bones.flatMap((_, i) => (above[i] < 0 || places[i].some((v) => v3.dist(v, limbs[i].offset) > 1e-4 * size) ? [[i, places[i]] as const] : []))), to = list.length > 1 ? `${stem}-${name.replace(/[^\p{L}\p{N}._-]+/gu, "_")}${own}` : file
    bytes += writeSafe(to, write(limbs, frames, fps, turns, go))
    clips.push({ clip: name, frames, seconds: Math.round(seconds * 1000) / 1000, file: basename(to) })
  }
  return { file: join(dirname(file), clips[0].file), bytes, ...(clips.length > 1 ? { files: clips.map((c) => c.file) } : {}), skeleton: o.id, bones: bones.length, clips, note: "En centímetros y con la Y arriba. Lleva los huesos y su movimiento; la malla, en un glb o un fbx." }
}
