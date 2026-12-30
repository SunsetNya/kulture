// Caer como un cuerpo de verdad. Desde el instante que se diga nadie lo sujeta: sigue con la velocidad que llevara, cada hueso con su peso, doblándose por sus
// articulaciones y sin pasarse de sus topes, y choca con el suelo, con lo que haya en la escena y consigo mismo (rig/heft.ts). Queda como una animación, así que luego
// se puede levantar con anim.act.

import { Field, forcesFor } from "../core/force.ts"
import { type Mat4, type Vec3, boxGrow, emptyBox, m4, r3, v3 } from "../math/vec.ts"
import { rigObject } from "./rig.ts"
import { defineOp } from "../core/ops.ts"
import { S } from "../core/schema.ts"
import { KultureError } from "../core/errors.ts"
import { type Obj, type State, evaluatedMesh, isShown, meshed, worldBox, worldMatrix } from "../core/doc.ts"
import { trianglesOf } from "../mesh/mesh.ts"
import { stateAtTime, timeLength } from "../core/time.ts"
import { type Clip, type Pose, type RigDef, evalPose } from "../rig/rig.ts"
import { type Around, type Moment, Weighty } from "../rig/heft.ts"
import { lumpsOf, muscleOf } from "../rig/lumps.ts"
import { probeOf } from "../query/probe.ts"

type Rig = Obj & { rig: RigDef }
const FPS = 60

defineOp({
  name: "anim.ragdoll",
  label: "Caer sin fuerzas",
  summary: "Un personaje se desploma de verdad: desde un instante deja de sujetarse y cae con la velocidad que llevara, doblando rodillas, cintura, codos y cuello hasta sus topes, y se golpea con el suelo, con los escalones o la mesa que haya y consigo mismo. `push` lo lanza (un disparo, un atropello, una explosión). Queda tendido y como animación; para que se levante, anim.act { do: 'stand' }. Para un tropezón sin caerse, anim.inertia { hits }.",
  params: {
    target: S.ref("Personaje (su esqueleto)."), start: S.num("Desde qué segundo cae. Sin decirlo, al acabar lo que haga.", { optional: true, min: 0 }), push: S.vec3("Hacia dónde sale lanzado, en m/s: a lo que iría su cuerpo entero. Sin decirlo, cae por su peso.", { optional: true }),
    bone: S.str("Dónde recibe el empujón: no es lo mismo en la cabeza que en una pierna. Sin decirlo, en el pecho.", { optional: true }), tone: S.num("Las fuerzas que le quedan: 0, desmayado; 0.5, aturdido, intenta mantener la postura; 1, tieso.", { default: 0.12, min: 0, max: 1 }),
    against: S.refs("Con qué choca, además del suelo. Por defecto, con todo lo que se ve.", { optional: true }), seconds: S.num("Cuánto se calcula como mucho. Acaba antes si se queda quieto.", { default: 6, min: 0.2, max: 60 }), name: S.str("Nombre. Repetirlo lo cambia; anim.delete { clip } lo quita.", { default: "caída" }),
  },
  examples: [{ target: "ana", start: 2 }, { target: "guardia", start: 1.4, push: [0, 3, 1], bone: "pecho" }, { target: "ana", start: 3, tone: 0.5, against: ["escalera"] }],
  run(tx, p) {
    const first = rigObject(tx, p.target) as Rig, id = first.id, { bones, limits } = first.rig, names = bones.map((b) => b.name), plays = (first.motion?.plays ?? []).filter((x) => x.part !== p.name)
    if (first.motion?.plays && plays.length !== first.motion.plays.length) tx.update(id, { motion: { ...first.motion, plays }, rig: { ...first.rig, clips: Object.fromEntries(Object.entries(first.rig.clips).filter(([k]) => k !== p.name)) } })
    const state = tx.state, start: number = p.start ?? Math.max(0, ...plays.filter((x) => !x.adds && x.end !== undefined).map((x) => x.end!)), W = worldMatrix(state, tx.obj(id)), metre = Math.hypot(W[0], W[1], W[2]), bulk = lumpsOf(first.rig, metre)
    if (!bulk) throw new KultureError("bad_params", `No sé qué es cada hueso de "${id}": anim.ragdoll pide un cuerpo de dos o de cuatro patas.`, { path: "target", hint: "Para una cosa suelta está physics.drop." })
    const chest = bulk.body.spine.at(-1) ?? bulk.body.root, bone: string = p.bone ?? chest
    if (!names.includes(bone)) throw new KultureError("not_found", `"${id}" no tiene ningún hueso "${bone}".`, { path: "bone", hint: `Huesos: ${names.join(", ")}.` })
    // Se queda con la postura del instante en que cae; su objeto puede seguir moviéndose (iba andando), y la raíz lo descuenta
    const at = (t: number): Moment => { const s = stateAtTime(state, t), o = s.objects.get(id) as Rig; return { pose: o.rig.pose, world: worldMatrix(s, o) } }, from = at(start), frozen = (t: number): Moment => ({ pose: from.pose, world: at(t).world }), metres = bulk.size * metre
    const reach = Math.max(6, (v3.len(p.push ?? [0, 0, 0]) + 3) * p.seconds), { around, ground, hit } = surroundings(state, id, start, m4.point(from.world, evalPose(bones, from.pose).head[names.indexOf(bulk.body.root)]), reach, p.against as string[] | undefined)
    const mass = bulk.lumps.reduce((s, l) => s + l.mass, 0), before = start > 1 / FPS ? at(start - 1 / FPS) : from
    const forces = forcesFor(state, id, start, p.seconds)
    const body = new Weighty({
      bones, lumps: bulk.lumps, held: new Set(), limits, gravity: 9.81, around, field: forces && new Field(forces), rub: 0.75, solid: true, blows: p.push ? [{ bone, t: 0, push: v3.scale(p.push, mass) }] : [],
      // Nadie se queda sin fuerzas de golpe: se le van en una décima
      muscle: (n, t) => { const m = muscleOf(bulk.part.get(n)!, metres, 1), k = p.tone + (1 - p.tone) * Math.max(0, 1 - t / 0.12); return { rate: Math.max(0.35, m.rate * k), damp: 0.2 + 0.3 * k } },
    }, from, before, 1 / FPS), poses: Pose[] = [from.pose]
    // Quieto: en medio segundo ninguna punta se ha movido más de una centésima de lo que mide
    const seen: Vec3[][] = [], HALF = FPS / 2
    let calm = false
    for (let k = 1; k <= p.seconds * FPS && !calm; k++) {
      poses.push(body.step(frozen(start + k / FPS), 1 / FPS).pose)
      seen.push(body.spots())
      calm = k > HALF && seen[k - 1].every((x, i) => v3.dist(x, seen[k - 1 - HALF][i]) < 0.01 * metres)
    }
    if (!calm) tx.warnings.push(`A los ${r3(p.seconds)} s todavía se movía: con más \`seconds\` acabaría de asentarse.`)
    const round = (q: readonly number[], n: number): any => q.map((v) => Math.round(v * n) / n || 0), tidy = (o: Pose): Pose => Object.fromEntries(Object.entries(o).map(([k, b]) => [k, { ...b, ...(b.q ? { q: round(b.q, 1e5) } : {}), ...(b.t ? { t: round(b.t, 1e5) } : {}) }]))
    const keys = poses.flatMap((pose, k) => (k % 2 && k !== poses.length - 1 ? [] : [{ t: r3(k / FPS), ease: "linear" as const, pose: tidy(pose) }])), clip: Clip = { duration: r3((poses.length - 1) / FPS), loop: false, keys }
    const o = tx.obj(id) as Rig, end = r3(start + clip.duration)
    // Lo que sonara se corta aquí: si no, al fundirse tiraría de él
    const cut = (o.motion?.plays ?? []).map((x) => (!x.adds && (x.end ?? Infinity) > start && x.start < start ? { ...x, end: r3(start), leave: 0, hold: true } : x))
    tx.update(id, { rig: { ...o.rig, clips: { ...o.rig.clips, [p.name]: clip } }, motion: { ...o.motion, plays: [...cut, { clip: p.name, part: p.name, start: r3(start), end, fade: 0, hold: true }].sort((a, b) => a.start - b.start) } })
    tx.focus(id)
    const last = evalPose(bones, poses.at(-1)!), world = at(end).world, where = (n: string): Vec3 => m4.point(world, last.head[names.indexOf(n)]).map(r3) as Vec3, loose = (o.motion?.moves ?? []).filter((x) => x.bone !== undefined && ((x as { end?: number }).end ?? Infinity) > start)
    if (loose.length) tx.warnings.push("Tenía una mano o la mirada puesta en algo: mientras dure, tirará de él. Quítaselo con anim.delete si no debe.")
    return { id, name: p.name, start: r3(start), end, seconds: clip.duration, hips: where(bulk.body.root), head: where(bulk.body.neck.at(-1) ?? chest), ground: r3(ground), ...(hit.length ? { near: hit } : {}), sceneLength: r3(Math.max(timeLength(state), end)) }
  },
})

/** Lo que hay cerca de alguien que cae, para no atravesarlo. */
function surroundings(state: State, id: string, t: number, center: Vec3, reach: number, only: readonly string[] | undefined): { around: Around; ground: number; hit: string[] } {
  const now = stateAtTime(state, t), under = (o: Obj, ids: readonly string[]): boolean => { for (let x: Obj | undefined = o; x; x = x.parent === null ? undefined : now.objects.get(x.parent)) if (ids.includes(x.id)) return true; return false }
  const all = [...now.objects.values()].filter((o) => meshed(o) && o.mesh.nf > 0 && o.skin?.rig !== id && !under(o, [id]) && (only ? under(o, only) : isShown(now, o)))
  const near = all.map((o) => ({ o, box: worldBox(now, o) })), ground = now.scene.floorHeight ?? near.reduce((z, { box }) => Math.min(z, box.min[2]), 0)
  const list = near.filter(({ box }) => [0, 1, 2].every((k) => box.min[k] < center[k] + reach && box.max[k] > center[k] - reach)).map(({ o, box }) => ({ id: o.id, box, probe: probeOf(trianglesOf(evaluatedMesh(o), 180), worldMatrix(now, o) as Mat4).many() }))
  const whole = emptyBox()
  for (const { box } of list) (boxGrow(whole, box.min), boxGrow(whole, box.max))
  const around: Around = (p, r) => {
    let deep = r - (p[2] - ground), n: Vec3 = [0, 0, 1]
    for (const { box, probe } of list) {
      if ([0, 1, 2].some((k) => p[k] < box.min[k] - r || p[k] > box.max[k] + r)) continue
      const h = probe.nearest(p, r + 0.2)
      if (!h) continue
      const d = v3.sub(p, h.point), l = v3.len(d), inside = v3.dot(d, h.normal) < 0, into = inside ? r + l : r - l
      if (into > deep) (deep = into), (n = l < 1e-6 ? h.normal : v3.scale(d, (inside ? -1 : 1) / l))
    }
    return deep > 0 ? { deep: Math.min(deep, 0.5 * r + 0.02), n } : null
  }
  return { around, ground, hit: list.map((x) => x.id).slice(0, 12) }
}
