// Lo que hace anim.act: mira la escena, camina hasta el sitio si hace falta, prueba cada postura con la carne del personaje y la pone en su línea de
// tiempo, encadenada con lo que hiciera antes. La orden y su ayuda están en src/ops/act.ts.

import { type Mat4, type Vec3, boxValid, m4, r3, rv, v3 } from "../math/vec.ts"
import { type Tx, runOp } from "../core/ops.ts"
import { type Obj, type State, descendants, isShown, shownTriangles, worldBox, worldMatrix } from "../core/doc.ts"
import { KultureError } from "../core/errors.ts"
import { type Motion, type Move, type Play } from "../core/motion.ts"
import { spotIn, stateAtTime, timeLength } from "../core/time.ts"
import { Probe } from "../query/probe.ts"
import { type Clip, type Pose, type RigDef, evalPose, tall } from "../rig/rig.ts"
import { cleanPose, isRestPose } from "../rig/bind.ts"
import { type Bulk, bulkAt, bulkOf, girthIn } from "../rig/bulk.ts"
import { armsOut, bodyOf } from "../rig/gait.ts"
import { feetOf, measureSoles } from "../rig/plant.ts"
import { type Build, type Stance, buildOf, poseOf } from "../rig/stance.ts"
import { recline, sitDown } from "../rig/rests.ts"
import type { Act, Bind, Girth, Held } from "../rig/acts.ts"
import { type Does, NAMES, OF, OVER, STAYS } from "../rig/does.ts"
import { type Gesture, armsClip, around, cheer, clap, headClip, nod, restClip, shake, shrug, talk, wave } from "../rig/gestures.ts"
import { playPose, posedOf } from "../rig/play.ts"
import type { Kept } from "../rig/cut.ts"
import { handOf } from "../rig/fingers.ts"
import { busyUntil, groundWork, leftover, loadOf, outings, postureAt, storeyOf } from "./acting.ts"
import { type Region, floorOf, frameAt, groundAt, inTheWay, sunkIn } from "./elbowroom.ts"
import { busyHands, carryAlong, unladen } from "./laden.ts"
import { footing, sceneWith, spotOf, wholeBox } from "./motion.ts"
import { withoutPart } from "./parts.ts"
import { type Bed, type Bench, bedsOf, benchOf } from "./seats.ts"
import { stands, takesOff } from "./standing.ts"
import { rigObject } from "./rig.ts"
import { lazily } from "../core/lazy.ts"

const acts = lazily(import.meta.url)<typeof import("../rig/acts.ts")>("../rig/acts.ts")
const feats = lazily(import.meta.url)<typeof import("../rig/feats.ts")>("../rig/feats.ts")

type Rig = Obj & { rig: RigDef }
const flat = (a: Vec3): Vec3 => [a[0], a[1], 0]

// ------------------------------------------------------------------ quién

type Who = { readonly id: string; readonly o: Rig; readonly b: Build; /** Lo que mide en el mundo un metro del esqueleto. */ readonly metre: number; /** Los puntos de su piel. */ readonly bulk: Bulk }
function whoOf(tx: Tx, id: string): Who {
  const o = rigObject(tx, id) as Rig, body = bodyOf(o.rig), feet = feetOf(o.rig), rig: RigDef = { ...o.rig, soles: { ...measureSoles(tx.state, o, feet.filter((f) => !o.rig.soles?.[f])), ...o.rig.soles } }, b = body && buildOf(rig, armsOut(tx.state, o, body))
  if (!b) throw new KultureError("unsupported", `"${o.id}" no tiene un cuerpo de dos piernas: estas cosas son de personas.`, { path: "target", hint: feet.length === 4 ? "A cuatro patas: anim.walk y anim.gait." : `Hacen falta dos piernas de dos huesos con su pie, un tronco y una cabeza. Pies que encuentro: ${feet.join(", ") || "ninguno"}. rig.create { template: "biped" } hace uno.` })
  return { id: o.id, o: { ...o, rig }, b, metre: v3.len(m4.dir(worldMatrix(tx.state, o), [0, 0, 1])), get bulk() { return bulkOf(tx.state, o, body) } }
}
/** La pose que lleva en un instante. */
const poseAt = (state: State, id: string): Pose => (state.objects.get(id)! as Rig).rig.pose

/** Los puntos de un cuerpo en una pose, en su espacio, sin lo que le cuelga. null si solo son huesos. */
const flesh = ({ o, bulk }: Who, pose: Pose): Float64Array | null => (bulk.n ? bulkAt(bulk, o.rig, pose) : null)
/**
 * El mismo movimiento sin meterse en lo que tiene debajo, que está a la altura `z`: donde su carne bajaría de ahí, la cadera sube lo que falte, y lo hace poco a poco. `over`:
 * qué puntos están encima de ello (sin decirlo, todos). Los pies y las manos siguen donde estaban.
 */
function above(w: Who, act: Act, z: number, over?: (p: Vec3) => boolean): Act {
  if (!w.bulk.n) return act
  const N = Math.max(8, Math.ceil(act.long * 14)), short = Array.from({ length: N + 1 }, (_, k) => { const P = flesh(w, poseOf(w.b, act.at((act.long * k) / N)))!; let low = Infinity; for (let i = 0; i < P.length; i += 3) if (P[i + 2] < low && (!over || over([P[i], P[i + 1], P[i + 2]]))) low = P[i + 2]; return Math.max(0, Math.min(0.06 * w.b.size, z - low)) })
  if (short.every((d) => d < 1e-3 * w.b.size)) return act
  // Lo más que falta alrededor de cada instante, y suavizado: nunca menos de lo que hace falta
  const most = short.map((_, k) => Math.max(...short.slice(Math.max(0, k - 2), k + 3))), lift = most.map((_, k) => { let s = 0, n = 0; for (let q = -2; q <= 2; q++) { const g = 3 - Math.abs(q), v = most[Math.min(N, Math.max(0, k + q))]; s += g * v; n += g } return s / n })
  lift[0] = short[0]
  lift[N] = short[N]
  return { ...act, at: (t) => { const x = Math.min(N, Math.max(0, (t / act.long) * N)), k = Math.min(N - 1, Math.floor(x)), u = x - k, up = lift[k] + (lift[k + 1] - lift[k]) * u * u * (3 - 2 * u), s = act.at(t); return up > 0 ? { ...s, hips: [s.hips[0], s.hips[1], s.hips[2] + up] } : s } }
}
/** Lo gordo que es un hueso suyo: lo que hay de su eje a la piel. `toward`: solo hacia ese lado, y lo más que hay. */
const girth = ({ o, bulk }: Who, bone: string, toward?: Vec3): number => girthIn(bulk, o.rig, bone, toward)

// ------------------------------------------------------------------ la orden

/** Hace lo que pide un anim.act. */
export function perform(tx: Tx, p: Record<string, any>): Record<string, unknown> {
  const first = rigObject(tx, p.target) as Rig, id = first.id, does = p.do as Does
  for (const [k, list] of Object.entries(OF)) if (p[k] !== undefined && !list.includes(does)) throw new KultureError("bad_params", `\`${k}\` no es de ${does}: es de ${list.join(", ")}.`, { path: k })
  let name: string = p.name ?? NAMES[does]
  if (p.name === undefined) for (let n = 2; first.motion?.moves?.some((m) => m.name === name || m.part === name) || first.motion?.plays?.some((x) => x.part === name); n++) name = `${NAMES[does]}.${n}`
  const old = (first.motion?.plays ?? []).filter((x) => x.part === name), when = old.length ? Math.min(...old.map((x) => x.start)) : undefined
  if (old.length || first.motion?.moves?.some((m) => m.part === name)) tx.update(id, { motion: withoutPart(first.motion, name) })
  unladen(tx, id, name)
  let t: number = p.start ?? when ?? busyUntil(rigObject(tx, id) as Rig)
  const begin = t, out: Record<string, unknown> = {}, made: string[] = [], walks: Record<string, unknown>[] = []
  const nested = (op: Record<string, unknown> & { op: string }): Record<string, any> => runOp(tx, tx.state, op, `${op.op} de «${name}»`, new Set([id, ...(p.on ? [p.on] : [])])).out as Record<string, any>
  const now = (): Rig => rigObject(tx, id) as Rig, full = (does: Does, make: Making, speed = p.speed as number): number => act(tx, id, name, t, does, make, speed, made).end
  if (OVER.has(does)) {
    const r = gesture(tx, id, name, t, does, p, nested, made)
    tx.focus(id)
    return { id, name, does, start: r3(t), end: r3(r.end), ...r.out, ...(made.length ? { made: [...new Set(made)] } : {}), sceneLength: r3(timeLength(tx.state)) }
  }
  // Lo que hace quien está de pie: antes, se levanta
  const was = postureAt(now(), t)
  if (does === "stand" && !was) throw new KultureError("no_effect", `"${id}" ya está de pie en el segundo ${r3(t)}.`, { path: "do" })
  /** Dónde está ahora, y a qué altura se pisa junto a una cosa. */
  const near = (thing: string): { s: State; thing: Obj; who: Who; size: number; foot: Vec3; here: Vec3 } => {
    const s = stateAtTime(tx.state, t), who = whoOf(tx, id), o = s.objects.get(tx.obj(thing).id)!, foot = footing(s, s.objects.get(id)!)
    return { s, thing: o, who, size: who.b.size * who.metre, foot, here: [foot[0], foot[1], storeyOf(tx, s, id, t, wholeBox(s, o), new Set([o.id, ...descendants(s, o.id).map((d) => d.id)]))] }
  }
  // Esperar sentado es esperar sentado: nadie se levanta para eso
  if (does === "wait" && was) {
    const w = whoOf(tx, id), clip = clipName(w.o, does), end = p.seconds === undefined ? undefined : t + p.seconds, plays = rigObject(tx, id).motion?.plays ?? []
    put(tx, w.o, clip, restClip(w.b), [...plays, { clip, part: name, start: t, adds: true, fade: 0.4, ...(end !== undefined ? { end: end - 0.4, leave: 0.4 } : {}), ...(p.speed !== 1 ? { speed: p.speed } : {}) }], [])
    tx.focus(id)
    return { id, name, does, start: r3(t), end: r3(end ?? t + 9.2 / p.speed), stays: true, ...(end === undefined ? { loops: r3(9.2 / p.speed) } : {}), sceneLength: r3(timeLength(tx.state)) }
  }
  /** Se sienta en un asiento ya medido. */
  const sitOn = (seat: Obj, bench: Bench, foot: Vec3, here: Vec3, size: number, metre: number): void => {
    // Si ya está puesto delante, desde ahí; si no, se gira un poco apartado para no tropezar con las patas, y se arrima al sentarse
    const off = v3.sub(flat(here), flat(bench.edge)), out0 = v3.dot(off, bench.facing) / size, ready = Math.abs(foot[2] - here[2]) < 0.03 * size && out0 > 0.03 && out0 < 0.24 && v3.len(v3.sub(off, v3.scale(bench.facing, out0 * size))) < 0.04 * size, spot = ready ? flat(here) : v3.add(flat(bench.edge), v3.scale(bench.facing, 0.2 * size)), stand: Vec3 = [spot[0], spot[1], here[2]]
    const told = tx.warnings.length
    try {
      t = goTo(tx, id, name, stand, v3.add(stand, bench.facing), t, size, nested, walks)
    } catch (e) {
      // Con la mesa delante no se cabe de frente: se pone al lado y entra de costado
      if (!(e instanceof KultureError) || e.code !== "blocked") throw e
      tx.warnings.length = told
      const beside = [1, -1].map((k) => v3.add(v3.add([bench.edge[0], bench.edge[1], here[2]], v3.scale(bench.facing, 0.07 * size)), v3.scale(v3.cross([0, 0, 1], bench.facing), k * (bench.wide / 2 + 0.14 * size)))).sort((a, b) => v3.dist(a, here) - v3.dist(b, here))
      let there: number | null = null
      for (const spot of beside) if (there === null) try { there = goTo(tx, id, name, spot, v3.add(spot, bench.facing), t, size, nested, walks) } catch (x) { if (!(x instanceof KultureError) || x.code !== "blocked") throw x }
      if (there === null) throw e
      t = there
    }
    t = full(does, (w, held, W) => {
      const back = m4.invert(W), edge = m4.point(back, bench.edge), z = edge[2], front = edge[1], half = 0.12 * w.b.size, thigh = girth(w, w.b.limbs[0].top), make = (thick: number, far: number): Act => acts().sit(w.b, held, { z, front, back: far, x: edge[0] }, thick, thigh), rear = front + bench.deep / w.metre
      let thick = Math.max(thigh, 0.05 * w.b.size), far = rear - (bench.back ? 0.06 : 0) * w.b.size
      // Se prueba y se corrige con su propia carne: que toque el asiento sin hundirse y la espalda no se meta en el respaldo
      const low = (P: Float64Array | null): number => { let z = Infinity; for (let i = 0; P && i < P.length; i += 3) if (Math.abs(P[i] - edge[0]) < half && P[i + 1] > front + 0.02 * w.b.size && P[i + 1] < rear && P[i + 2] < z) z = P[i + 2]; return z }
      for (let n = 0; n < 4; n++) {
        const P = flesh(w, poseOf(w.b, last(make(thick, far)))), under = low(P)
        let back = -Infinity
        for (let i = 0; P && i < P.length; i += 3) if (Math.abs(P[i] - edge[0]) < half && P[i + 2] > z + 0.03 * w.b.size && P[i + 1] > back) back = P[i + 1]
        const deep = bench.back && back > rear ? back - rear : 0
        if (!(under < Infinity) || (Math.abs(under - z) < 1e-3 * w.b.size && deep < 1e-3 * w.b.size)) break
        thick += z - under
        if (deep) far = w.b.mid[1] + last(make(thick, far)).hips[1] - deep
      }
      const one = make(thick, far), tipped = low(flesh(w, poseOf(w.b, one.at(one.touch!))))
      return acts().sit(w.b, held, { z, front, back: far, x: edge[0] }, thick, thigh, tipped < z ? z - tipped : 0)
    })
    Object.assign(out, { on: seat.id, seat: r3(bench.z), faces: rv(bench.facing) })
  }
  const bed = does === "lie" ? (p.on ? tx.obj(p.on).id : was === "sit" ? bedUnder(tx, id, t) : null) : null
  // Quien ya está sentado en el borde de la cama se acuesta desde ahí
  if (was && !(bed && was === "sit" && lyingFrom(tx, id, t, bed))) t = standUp(tx, id, name, t, was, p.speed, made)
  // Pegado a la silla de la que se acaba de levantar no caben las rodillas: un paso más allá
  if (NEEDS[does] && !p.on) t = roomFor(tx, id, name, NEEDS[does]!, t, nested, walks)
  // Lo que se hace sin moverse del sitio, con los pies en lo que haya debajo: una cuesta, un escalón
  if (does === "crouch" || does === "kneel" || does === "dance" || does === "wait" || does === "jump") stands(tx, id, name, t)
  if (does === "sit") {
    const at = p.on ? near(p.on) : null, bench = at && benchOf(at.s, at.thing, at.size, at.here, p.side)
    if (at && bench) sitOn(at.thing, bench, at.foot, at.here, at.size, at.who.metre)
    // Sin silla, o en algo que es suelo: una alfombra, el césped
    else if (!at || Math.abs(wholeBox(at.s, at.thing).max[2] - at.here[2]) < 0.08 * at.size) {
      t = full(does, (w, held) => ({ ...above(w, sitDown(w.b, held, girthOf(w)), w.b.floor), as: "sentarse en el suelo" }))
      Object.assign(out, { on: at?.thing.id ?? "suelo", seat: 0 })
    } else throw new KultureError("bad_params", `No encuentro dónde sentarse en "${at.thing.id}": hace falta algo plano de ${r3(0.12 * at.size)} m de lado, entre ${r3(0.1 * at.size)} y ${r3(0.62 * at.size)} m por encima del suelo.`, { path: "on", hint: "Sin `on`, se sienta en el suelo." })
  } else if (does === "crouch") t = full(does, (w, held) => acts().crouch(w.b, held, Math.min(0.78, p.height !== undefined ? p.height / w.metre / w.b.leg : 0.55)))
  else if (does === "kneel") t = full(does, (w, held) => {
    // La rodilla y la puntera, justo en el suelo: se mira con su propia carne
    const g = girthOf(w)
    let pad = g.knee
    for (let n = 0; n < 6; n++) { const low = lowest(flesh(w, poseOf(w.b, last(acts().kneel(w.b, held, -1, g, pad))))); if (low === null || Math.abs(low - w.b.floor) < 1e-3 * w.b.size) break; pad += w.b.floor - low }
    return acts().kneel(w.b, held, -1, g, pad)
  })
  else if (does === "lie" && bed) {
    const at = near(bed), { beds, why } = bedsOf(at.s, at.thing, at.size, at.here)
    if (why) throw new KultureError("bad_params", `En "${bed}" no se puede acostar: ${why}.`, { path: "on", hint: "Vale una cama, un sofá o cualquier cosa llana y larga. En el suelo: lie sin `on`." })
    let side = beds.find((x) => was === "sit" && lyingFrom(tx, id, t, bed, x)), failed: unknown = null
    if (!side) for (const x of beds) {
      const { rig, motion } = now(), told = tx.warnings.length
      try { sitOn(at.thing, { ...x, back: false, wide: 0 }, at.foot, at.here, at.size, at.who.metre); side = x; break } catch (e) { if (!(e instanceof KultureError) || e.code !== "blocked") throw e; failed ??= e; tx.update(id, { rig, motion }); tx.warnings.length = told }
    }
    if (!side) throw failed
    const { edge, head, deep } = side
    t = full(does, (w, held, W) => {
      const back = m4.invert(W), e = m4.point(back, edge), in0 = Math.min(0.5 * deep, Math.max(0.19 * at.size, 0.2 * deep + 0.1 * at.size)) / w.metre
      return { ...above(w, recline(w.b, held, girthOf(w), e[2], m4.dir(back, head)[0] > 0 ? 1 : -1, e[1] + in0 - w.b.mid[1] - held.hips[1]), e[2], (p) => p[1] > e[1] + 0.03 * w.b.size && p[2] > e[2] - 0.08 * w.b.size), as: "acostarse" }
    })
    Object.assign(out, { on: bed, seat: r3(side.z), head: rv(head) })
  } else if (does === "lie") {
    t = roomToLie(tx, id, name, t, nested, walks)
    t = full(does, (w, held) => above(w, feats().lie(w.b, held, girthOf(w)), w.b.floor))
  }
  else if (does === "fall") t = full(does, (w, held) => feats().fallAhead(w.b, held, girthOf(w), 9.81 / w.metre), 1)
  else if (does === "dance" || does === "wait") {
    const bpm = p.bpm ?? 116, seconds: number | undefined = p.seconds ?? (does === "dance" ? (16 * 60) / bpm : undefined), before = now(), posed = !isRestPose(before.rig.pose) && !leftover(before), base = groundWork(tx, id, before.motion, t, posed, made), w = whoOf(tx, id), clip = clipName(w.o, does), one = does === "dance" ? feats().dance(w.b, p.style ?? "step", bpm) : feats().waiting(w.b), end = seconds === undefined ? undefined : t + (does === "dance" ? Math.max(2, Math.round((seconds * bpm) / 60)) * (60 / bpm) : seconds)
    const play: Play = { clip, part: name, start: t, fade: 0.4, ...(end !== undefined ? { end: end - 0.4, leave: 0.4 } : {}), ...(does === "wait" && p.speed !== 1 ? { speed: p.speed } : {}) }
    const film = acts().filmed(w.b, one), from = t
    put(tx, w.o, clip, film, [...base, play], [])
    carryAlong(tx, id, name, t, end ?? t + one.long, end === undefined, (x) => playPose(w.o.rig, film, (x - from) % one.long))
    t = end ?? t + one.long
    Object.assign(out, does === "dance" ? { style: p.style ?? "step", bpm } : end === undefined ? { loops: r3(one.long) } : {})
  } else if (does === "crawl") {
    const s = stateAtTime(tx.state, t), here = footing(s, s.objects.get(id)!)
    if (p.to) t = turnTo(tx, id, name, p.to, t, nested, walks)
    const far = p.to ? v3.len(flat(v3.sub(p.to as Vec3, here))) : (p.distance ?? 2), one = girthOf(whoOf(tx, id))
    roomToCrawl(tx, id, t, far)
    sloped(tx, id, t, far, "Gatea")
    t = full(does, (w, held) => feats().getDown(w.b, held, one))
    t = full(does, (w) => feats().crawl(w.b, far / w.metre, one))
    Object.assign(out, { length: r3(far) })
  } else if (does === "climb") {
    if (!p.on) throw new KultureError("bad_params", "Di a qué se sube: `on`.", { path: "on", example: { op: "anim.act", target: id, do: "climb", on: "caja" } })
    const s = stateAtTime(tx.state, t), who = whoOf(tx, id), size = who.b.size * who.metre, thing = s.objects.get(tx.obj(p.on).id)!, box = wholeBox(s, thing), foot = footing(s, s.objects.get(id)!), here: Vec3 = [foot[0], foot[1], storeyOf(tx, s, id, t, box, new Set([thing.id, ...descendants(s, thing.id).map((d) => d.id)]))], high = box.max[2] - here[2]
    if (!boxValid(box)) throw new KultureError("bad_params", `"${thing.id}" no tiene geometría a la que subirse.`, { path: "on" })
    if (high > 0.66 * size || high < 0.02 * size) throw new KultureError("bad_params", high < 0.02 * size ? `"${thing.id}" no está más alto que donde pisa: ${r3(high)} m.` : `"${thing.id}" mide ${r3(high)} m de alto y, a pulso, ${r3(0.66 * size)} es lo más que sube.`, { path: "on", hint: high < 0.02 * size ? "Para ir hasta ahí: anim.walk." : "Pon algo en medio (una caja, una escalera) y súbelo en dos veces." })
    // Por el lado que le quede más cerca, a un palmo del borde
    const c = [(box.min[0] + box.max[0]) / 2, (box.min[1] + box.max[1]) / 2], gap = 0.19 * size, inner = (k: 0 | 1, v: number): number => Math.min(box.max[k] - 0.14 * size, Math.max(box.min[k] + 0.14 * size, v)), sides: { stand: Vec3; face: Vec3; room: number }[] = ([0, 1] as const).flatMap((k) => ([-1, 1] as const).map((d) => { const stand: Vec3 = [0, 0, here[2]], face: Vec3 = [0, 0, 0], j = k ? 0 : 1; stand[k] = (d > 0 ? box.max : box.min)[k] + d * gap; stand[j] = box.max[j] - box.min[j] > 0.3 * size ? inner(j, here[j]) : c[j]; face[k] = -d; return { stand, face, room: box.max[k] - box.min[k] } })), best = sides.reduce((a, b) => (v3.dist(b.stand, here) < v3.dist(a.stand, here) ? b : a))
    if (best.room < 0.24 * size) tx.warnings.push(`"${thing.id}" mide ${r3(best.room)} m de fondo por ahí: justo para los pies.`)
    t = goTo(tx, id, name, best.stand, v3.add(best.stand, best.face), t, size, nested, walks)
    t = full(does, (w, held) => feats().climb(w.b, held, high / w.metre, gap / w.metre, girthOf(w)))
    Object.assign(out, { on: thing.id, high: r3(high) })
  } else if (does === "jump") {
    if (p.to) t = turnTo(tx, id, name, p.to, t, nested, walks)
    const end = full(does, (w, held, W) => {
      const at = stateAtTime(tx.state, t), here = footing(at, at.objects.get(id)!), goal = landing(tx, at, t, w, here, W, p), by = m4.dir(m4.invert(W), v3.sub(goal, here)), far = Math.hypot(by[0], by[1])
      const high = p.height !== undefined ? p.height / w.metre : Math.max(0.16 * w.b.size, by[2] + 0.07 * w.b.size, 0.14 * far)
      if (far > 1.7 * w.b.size || by[2] > 0.45 * w.b.size) tx.warnings.push(`Un salto así (${r3(far * w.metre)} m${by[2] > 0 ? ` y ${r3(by[2] * w.metre)} m hacia arriba` : ""}) no lo da nadie desde parado: se verá de superhéroe.`)
      else if (high > 0.55 * w.b.size) tx.warnings.push(`Subir ${r3(high * w.metre)} m de un salto no lo hace nadie: se verá de superhéroe.`)
      roomToJump(at, t, w, here, W, by, high)
      const a = acts().jump(w.b, held, by, high, 9.81 / w.metre)
      Object.assign(out, { leaves: a.leaves, lands: a.lands, rises: r3(high * w.metre) })
      return a
    }, 1)
    out.leaves = r3(t + (out.leaves as number))
    out.lands = r3(t + (out.lands as number))
    // Donde cae puede ser cuesta, o dejar de serlo
    if (p.to || p.distance) {
      const flight = (rigObject(tx, id).motion?.moves ?? []).findLast((m) => m.part === name && m.by && m.start < (out.lands as number))
      if (flight) takesOff(tx, id, name, flight)
      stands(tx, id, name, flight?.end ?? (out.lands as number), true)
    }
    t = end
  }
  if (does === "sit" || does === "lie" || does === "kneel" || does === "crouch") {
    const { drapes } = whoOf(tx, id).bulk
    if (drapes.length) tx.warnings.push(`${drapes.map((x) => `"${x}"`).join(", ")} ${drapes.length > 1 ? "cuelgan" : "cuelga"} de la cadera sin doblarse con las piernas: se verá atravesar ${does === "sit" && out.on !== "suelo" ? "el asiento" : "el suelo"}. Para que caiga como tela, cloth.simulate { record: true, moving: true }; o vincúlala también a los muslos (rig.bind { mode: "auto" }).`)
  }
  if (does === "crouch" || does === "kneel" || does === "dance" || does === "fall" || does === "sit" || does === "jump") rubs(tx, id, does, t, out.on ? [out.on as string] : [])
  tx.focus(id)
  const done = stateAtTime(tx.state, t)
  return { id, name, does, start: r3(begin), end: r3(t), ...out, ...(walks.length ? { walks } : {}), ...(STAYS.has(does) ? { stays: true } : {}), stands: rv(footing(done, done.objects.get(id)!)), ...(made.length ? { made: [...new Set(made)] } : {}), sceneLength: r3(timeLength(tx.state)) }
}

/** Cómo queda al acabar. */
const last = (a: Act): Stance => a.at(a.long)
/** Lo más bajo de un cuerpo. */
const lowest = (P: Float64Array | null): number | null => { if (!P) return null; let z = Infinity; for (let i = 2; i < P.length; i += 3) if (P[i] < z) z = P[i]; return z }
/** Lo gordo que es por donde se apoya en el suelo. */
function girthOf(w: Who): Girth {
  const { b } = w, at = posedOf(b.rig.bones, {}), P = flesh(w, {}), i = (n: string): number => at.index.get(n)!, waist = b.mid[2], chest = at.tail[i(b.body.spine.at(-1) ?? b.body.root)][2]
  let back = -Infinity, front = Infinity
  for (let k = 0; P && k < P.length; k += 3) if (P[k + 2] > waist && P[k + 2] < chest && Math.abs(P[k]) < 0.09 * b.size) (back = Math.max(back, P[k + 1])), (front = Math.min(front, P[k + 1]))
  // La puntera: lo que sobresale la carne del pie por delante de su hueso
  const foot = at.tail[b.legs[0].i], thigh = girth(w, b.limbs[0].top), shin = girth(w, b.limbs[0].low)
  let toe = foot[1], heel = 0
  for (let k = 0; P && k < P.length; k += 3) if (P[k + 2] < b.floor + 0.07 * b.size) (toe = Math.min(toe, P[k + 1])), (heel = Math.max(heel, P[k + 1] - b.legs[0].ankle[1]))
  return {
    toe: Math.max(foot[2] - b.floor, foot[1] - toe) + 0.002 * b.size, heel: Math.max(shin, heel) + 0.004 * b.size, palm: (b.arms[0]?.end ? girth(w, b.arms[0].end, b.palms[0]) : 0.012 * b.size) + 0.004 * b.size, thigh, knee: 1.05 * shin + 0.004 * b.size, back: back > -Infinity ? back - b.mid[1] : 0.065 * b.size, belly: front < Infinity ? b.mid[1] - front : 0.07 * b.size }
}
/** Se levanta de como esté. Devuelve cuándo está de pie. */
function standUp(tx: Tx, id: string, name: string, t: number, was: NonNullable<ReturnType<typeof postureAt>>, speed: number, made: string[]): number {
  const go = (make: Making, fast = speed, more = false): number => (t = act(tx, id, name, t, "stand", make, fast, made, more).end)
  if (was === "prone") go((w, held) => feats().pushUp(w.b, held, girthOf(w)), speed, true), go((w) => feats().backwards(above(w, feats().getDown(w.b, plain(w.b), girthOf(w)), w.b.floor)))
  else if (was === "fours") go((w) => feats().backwards(above(w, feats().getDown(w.b, plain(w.b), girthOf(w)), w.b.floor)))
  else if (was === "back") go((w) => feats().backwards(above(w, feats().lie(w.b, plain(w.b), girthOf(w)), w.b.floor), 1.05))
  else if (was === "ground") go((w) => feats().backwards(above(w, sitDown(w.b, plain(w.b), girthOf(w)), w.b.floor), 1.05))
  // De la cama, por donde se acostó: lo mismo al revés, y ya sentado en el borde, de pie
  else if (was === "bed") {
    const o = rigObject(tx, id) as Rig, play = (o.motion?.plays ?? []).filter((x) => x.start <= t + 1e-6 && /^acostarse(\.\d+)?$/.test(x.clip)).at(-1)!, clip = o.rig.clips[play.clip], n = clip.keys.length
    go(() => ({ long: clip.duration, at: () => { throw new Error("ya está hecha") }, film: { ...clip, keys: clip.keys.map((k, i) => { const { pins: _p, ...key } = clip.keys[n - 1 - i], pins = clip.keys[n - 2 - i]?.pins; return { ...key, t: clip.duration - key.t, ...(pins ? { pins } : {}) } }) } }), speed, true)
    return standUp(tx, id, name, t, "sit", speed, made)
  }
  else go((w, held, _W, from) => {
    const one = acts().rise(w.b, held, was === "sit")
    if (was !== "sit") return one
    // Sentado, al echar el tronco se hundiría en el asiento: se mira cuánto y se corrige
    const y = w.b.mid[1] + held.hips[1], low = (P: Float64Array | null): number => { let z = Infinity; for (let i = 0; P && i < P.length; i += 3) if (Math.abs(P[i + 1] - y) < 0.09 * w.b.size && Math.abs(P[i] - held.hips[0]) < 0.12 * w.b.size && P[i + 2] < z) z = P[i + 2]; return z }, a = low(flesh(w, from)), c = low(flesh(w, poseOf(w.b, one.at(0.8 * one.touch!))))
    return c < a ? acts().rise(w.b, held, true, a - c) : one
  })
  return t
}
/** De pie, sin más. */
const plain = (b: Build): Held => ({ hips: [0, 0, 0], lean: 0, feet: acts().homeOf(b) })

/** Va andando a un sitio mirando a otro, si no está ya. Devuelve cuándo ha llegado. */
function goTo(tx: Tx, id: string, name: string, stand: Vec3, face: Vec3, t: number, size: number, nested: (op: Record<string, unknown> & { op: string }) => Record<string, any>, walks: Record<string, unknown>[]): number {
  const s = stateAtTime(tx.state, t), here = footing(s, s.objects.get(id)!), gone = v3.dist(flat(here), flat(stand)) > 0.015 * size
  const { rig, motion } = rigObject(tx, id) as Rig, told = tx.warnings.length
  try {
    const part = `${name}/ir${walks.length ? `.${walks.length + 1}` : ""}`, r = nested({ op: "anim.walk", target: id, ...(gone ? { to: stand } : {}), face, name: part, start: t })
    // Tiene que quedar justo ahí: si anim.walk lo ha dejado al lado porque no cabía, no vale
    if (gone && v3.dist(flat(r.stands), flat(stand)) > 0.06 * size) {
      tx.update(id, { rig, motion })
      tx.warnings.length = told
      throw new KultureError("blocked", `"${id}" no cabe de pie en ${JSON.stringify(rv(stand))}.`, { path: "on", hint: "Aparta lo que haya delante." })
    }
    walks.push({ start: r.start, end: r.end, ...(r.length ? { length: r.length } : {}) })
    const end = outings((rigObject(tx, id) as Rig).motion).find((x) => x.name === part)!.end, o = rigObject(tx, id) as Rig, own = <T extends { readonly part?: string; readonly name?: string }>(x: T): T => ((x.part ?? x.name)?.startsWith(part) ? { ...x, part: name } : x)
    tx.update(id, { motion: { ...o.motion, moves: o.motion?.moves?.map(own), plays: o.motion?.plays?.map(own) } })
    return end
  } catch (e) {
    if (e instanceof KultureError && e.code === "no_effect") return t
    throw e
  }
}
/** Se gira hacia un sitio. */
function turnTo(tx: Tx, id: string, name: string, to: Vec3, t: number, nested: (op: Record<string, unknown> & { op: string }) => Record<string, any>, walks: Record<string, unknown>[]): number {
  const s = stateAtTime(tx.state, t), who = s.objects.get(id)! as Rig, here = footing(s, who), size = tall(who.rig) * v3.len(m4.dir(worldMatrix(s, who), [0, 0, 1]))
  return v3.dist(flat(here), flat(to)) < 0.05 * size ? t : goTo(tx, id, name, here, to, t, size, nested, walks)
}

type Making = (w: Who, held: Held, W: Mat4, from: Pose) => Act
/** Un nombre libre para una animación. */
function clipName(o: Rig, does: Does, as = NAMES[does]): string {
  let name = as
  for (let n = 2; o.rig.clips[name]; n++) name = `${as}.${n}`
  return name
}
/** Guarda una animación y la pone a sonar, con lo que se mueve el personaje entero. */
function put(tx: Tx, o: Rig, name: string, clip: Clip, plays: readonly Play[], moves: readonly Move[]): void {
  const keep: Clip = { ...clip, keys: clip.keys.map((k) => ({ ...k, pose: cleanPose(k.pose) })) }, order = plays.map((x, i) => ({ x, i })).sort((a, b) => a.x.start - b.x.start || a.i - b.i).map((x) => x.x)
  tx.update(o.id, { rig: { ...o.rig, clips: { ...o.rig.clips, [name]: keep } }, motion: { ...o.motion, ...(o.motion?.moves || moves.length ? { moves: [...(o.motion?.moves ?? []), ...moves] } : {}), plays: order } })
}
/** La pose que lleva en un instante, como si pisara llano: lo que hace se cuenta así, y a la cuesta se le ajusta después, en cada instante. */
const level = (tx: Tx, o: Rig, motion: Motion, t: number): Pose => poseAt(sceneWith(tx, o, motion.moves?.some((m) => m.relief) ? { ...motion, moves: motion.moves.map(({ relief: _r, ...m }) => m) } : motion, t), o.id)
/** Hace una cosa a partir de un segundo y la pone en su línea de tiempo. `more`: no acaba aquí, sigue otra. */
function act(tx: Tx, id: string, name: string, t: number, does: Does, make: Making, speed: number, made: string[], more = false): { end: number; act: Act } {
  const before = rigObject(tx, id) as Rig, posed = !isRestPose(before.rig.pose) && !leftover(before), plays0 = groundWork(tx, id, before.motion, t, posed, made), w = whoOf(tx, id), o = w.o, motion: Motion = { ...o.motion, plays: plays0 }, at = sceneWith(tx, o, motion, t), from = level(tx, o, motion, t), W = worldMatrix(at, at.objects.get(id)!), held = acts().heldIn(w.b, from), one = make(w, held, W, from), stays = more || STAYS.has(does)
  const long = one.long / speed, end = t + long, base = plays0.filter((x) => !(x.hold && x.part)), to = stays ? undefined : level(tx, o, { ...o.motion, plays: base.length ? base : plays0 }, end)
  const bind: Bind = { from, into: Math.min(0.3, 0.3 * one.long), ...(to ? { to, out: Math.min(0.45, 0.3 * one.long) } : {}) }, clip = clipName(o, does, one.as)
  // Lo que se quedaba (sentado) se queda hasta que empieza esto, aunque su animación acabara mucho antes
  const plays: Kept[] = [...plays0.map((x): Kept => (x.hold && x.part && x.start < t + 1e-6 ? { ...x, end: t, hold: false, leave: 0, cut: { by: name, ...(x.end !== undefined ? { end: x.end } : {}) } } : x)), { clip, part: name, start: t, end, ...(speed !== 1 ? { speed } : {}), hold: stays, leave: 0 }]
  const up = o.parent ? m4.invert(worldMatrix(at, at.objects.get(o.parent)!)) : m4.identity(), moves = (one.go ?? []).map((g, i): Move => ({ name: `${name}.${i + 1}.${r3(t)}`, part: name, start: t + g.from / speed, end: t + g.to / speed, ease: "linear", by: m4.dir(up, m4.dir(W, g.by)), ...(g.speeds.length > 2 ? { speeds: g.speeds } : {}) }))
  const film = one.film ?? acts().filmed(w.b, one, bind)
  put(tx, o, clip, film, plays, moves)
  carryAlong(tx, id, name, t, end, stays, (x) => playPose(o.rig, film, Math.min(one.long, (x - t) * speed)))
  return { end, act: one }
}

/** Lo que se hace con los brazos o con la cabeza, encima de lo demás. */
function gesture(tx: Tx, id: string, name: string, t: number, does: Does, p: Record<string, any>, nested: (op: Record<string, unknown> & { op: string }) => Record<string, any>, made: string[]): { end: number; out: Record<string, unknown> } {
  const w0 = whoOf(tx, id), { b } = w0, head = b.body.neck.at(-1)
  if (!["look", "nod", "shake"].includes(does) && b.arms.length < 2) throw new KultureError("unsupported", `"${id}" no tiene dos brazos.`, { path: "do" })
  if (p.at === undefined && does === "point") throw new KultureError("bad_params", "Di a qué señala: `at`.", { path: "at", example: { op: "anim.act", target: id, do: "point", at: "puerta" } })
  // Con qué mano: la del lado en que quede
  let k = p.hand === "left" ? 0 : 1
  if (p.at !== undefined && p.hand === undefined) { const s = stateAtTime(tx.state, t), spot = spotIn(s, spotOf(tx, s, p.at, "at", null)); if (spot) { const q = m4.point(m4.invert(worldMatrix(s, s.objects.get(id)!)), spot); k = q[0] > b.mid[0] + 0.15 * b.size ? 0 : 1 } }
  // Con algo en una mano, con la otra; con las dos ocupadas, no se puede saludar
  const busy = busyHands(stateAtTime(tx.state, t), id, t), full = (k: number): string | undefined => busy.get(b.arms[k]?.end ?? "")
  if (does === "wave" || does === "point") {
    if (full(k) && p.hand === undefined && !full(1 - k)) k = 1 - k
    if (full(k)) throw new KultureError("no_effect", `"${id}" lleva "${full(k)}" en «${b.arms[k].end}»${full(1 - k) ? " y la otra también la tiene ocupada" : ""}.`, { path: "hand", hint: full(1 - k) ? `Que lo deje antes: anim.carry { target: "${full(k)}", by: "${id}", on: … }.` : `Con la otra: hand: "${k ? "left" : "right"}". O que lo deje antes, con anim.carry.` })
  }
  const taken = [...new Set(busy.values())]
  if ((does === "clap" && busy.size) || (does === "cheer" && busy.size > 1)) throw new KultureError("no_effect", `"${id}" no puede ${does === "clap" ? "aplaudir" : "levantar los brazos"}: lleva ${taken.map((x) => `"${x}"`).join(" y ")} en las manos.`, { path: "do", hint: `Que lo deje antes: anim.carry { target: "${taken[0]}", by: "${id}", on: … }.` })
  const seconds: number = p.seconds ?? (does === "talk" ? 4 : 2), out: Record<string, unknown> = {}, looks = (from: number, until: number): void => { if (p.at !== undefined && head) nested({ op: "anim.pose", target: id, name, start: from, until, bones: { [head]: { lookAt: p.at } } }) }
  if (does === "point" || (does === "look" && p.at !== undefined)) {
    const bones = { ...(head ? { [head]: { lookAt: p.at } } : {}), ...(does === "point" ? { [b.arms[k].end!]: { reach: p.at, ...(handOf(w0.o.rig, b.arms[k].end!, b.palms[k]) ? { hand: "point" } : {}) } } : {}) }, r = nested({ op: "anim.pose", target: id, name, start: t, until: t + 0.7 / p.speed + seconds, bones }), end = Math.max(...((rigObject(tx, id) as Rig).motion?.moves ?? []).filter((m) => m.part === name || m.name === name).map((m) => m.end))
    if (does === "point") Object.assign(out, { hand: b.arms[k].end, ...(r.bones?.[b.arms[k].end!]?.points ? { points: r.bones[b.arms[k].end!].points } : {}) })
    const o = rigObject(tx, id) as Rig, plays = groundWork(tx, id, o.motion, t, !isRestPose(o.rig.pose) && !leftover(o), made)
    if (plays.length) tx.update(id, { motion: { ...(rigObject(tx, id) as Rig).motion, plays } })
    return { end, out }
  }
  stands(tx, id, name, t)
  const says = (rigObject(tx, id).motion?.plays ?? []).flatMap((x) => (x.says ?? []).map((q) => x.start + q.start - t)).filter((q) => q > 0 && q < seconds), g: Gesture = does === "wave" ? wave(b, k, p.times ?? 3) : does === "clap" ? clap(b, p.times ?? 6, 60 / (p.bpm ?? 150), 0.35 * girth(w0, b.arms[0].end!) + 0.004 * b.size) : does === "talk" ? talk(b, seconds, says.length ? says : null, id.length + Math.round(10 * t)) : does === "shrug" ? shrug(b) : does === "cheer" ? cheer(b, p.times ?? 4) : does === "nod" ? nod(p.times ?? 2) : does === "shake" ? shake(p.times ?? 2) : around()
  const free = g.arms.filter((i) => !full(i))
  const o0 = rigObject(tx, id) as Rig, rest = postureAt(o0, t) ? level(tx, o0, o0.motion ?? {}, t) : undefined
  const end = t + g.long / p.speed, o1 = rigObject(tx, id) as Rig, base = groundWork(tx, id, o1.motion, t, !isRestPose(o1.rig.pose) && !leftover(o1), made)
  let plays: Play[] = [...base]
  const add = (clip: Clip, more: Partial<Play>): void => { const o = whoOf(tx, id).o, named = clipName(o, does), play: Play = { clip: named, part: name, start: t, end, ...(p.speed !== 1 ? { speed: p.speed } : {}), hold: false, leave: 0.05, ...more }; plays = [...plays, play]; put(tx, o, named, clip, plays, []) }
  if (g.hands && free.length) add(armsClip(b, { ...g, arms: free }, rest), { bones: free.map((i) => b.arms[i].top), fade: rest ? 0.05 : Math.min(0.3, 0.25 * g.long), leave: rest ? 0.05 : 0.3 })
  if (g.head && head) add(headClip(b, g), { adds: true })
  if (does === "wave") looks(t, end - 0.4), Object.assign(out, { hand: b.arms[k].end })
  if (g.beats) Object.assign(out, { beats: g.beats.map((x) => r3(t + x / p.speed)) })
  return { end: end + (g.hands && free.length ? (rest ? 0.05 : 0.3) : 0), out }
}

// ------------------------------------------------------------------ si cabe

/** Lo que no estorba a quien se mueve: él, lo que lleva y lo que se diga. */
function skipping(state: State, id: string, t: number, more: readonly string[] = []): (o: Obj) => boolean {
  const own = new Set([id, ...descendants(state, id).map((x) => x.id), ...loadOf(state, id, t), ...more.flatMap((x) => [x, ...descendants(state, x).map((d) => d.id)])])
  return (o) => o.skin?.rig === id || own.has(o.id)
}
const facing = (state: State, id: string): Vec3 => { const d = m4.dir(worldMatrix(state, state.objects.get(id)!), [0, -1, 0]); return v3.norm([d[0], d[1], 0]) }

/** El sitio que hace falta para lo que se hace sin moverse, en alturas del cuerpo: la pierna que va atrás al arrodillarse, las rodillas, las piernas estiradas. */
const NEEDS: { readonly [K in Does]?: Region } = { kneel: { min: [-0.18, -0.22, 0.03], max: [0.18, 0.62, 0.32] }, crouch: { min: [-0.18, -0.32, 0.06], max: [0.18, 0.14, 0.55] }, dance: { min: [-0.22, -0.3, 0.06], max: [0.22, 0.1, 0.9] }, sit: { min: [-0.2, -0.32, 0.04], max: [0.2, 0.38, 0.45] } }
/** Si donde está no cabe lo que va a hacer, se aparta lo justo, sin darse la vuelta. Lo que pisa no estorba, aunque sea una cuesta. Si no hay a dónde, lo hace ahí y ya se dirá qué roza. Devuelve cuándo está listo. */
function roomFor(tx: Tx, id: string, name: string, need: Region, t: number, nested: (op: Record<string, unknown> & { op: string }) => Record<string, any>, walks: Record<string, unknown>[]): number {
  const s = stateAtTime(tx.state, t), { b, metre } = whoOf(tx, id), size = b.size * metre, here = footing(s, s.objects.get(id)!), ahead = facing(s, id), mine = skipping(s, id, t), under = floorOf(s, here, 0.1 * size, mine), skip = (o: Obj): boolean => mine(o) || o.id === under, room: Region[] = [{ min: v3.scale(need.min, size), max: v3.scale(need.max, size) }], free = (p: Vec3): boolean => !inTheWay(s, frameAt(p, ahead), room, skip)
  if (free(here)) return t
  for (const far of [0.12, 0.2, 0.3, 0.42, 0.6]) for (const deg of [0, 45, -45, 90, -90, 135, -135, 180]) {
    const a = (deg * Math.PI) / 180, spot = v3.add(here, v3.scale([ahead[0] * Math.cos(a) - ahead[1] * Math.sin(a), ahead[0] * Math.sin(a) + ahead[1] * Math.cos(a), 0], far * size))
    if (!free(spot)) continue
    const { rig, motion } = rigObject(tx, id) as Rig, told = tx.warnings.length
    try { return goTo(tx, id, name, spot, v3.add(spot, ahead), t, size, nested, walks) } catch (e) { if (!(e instanceof KultureError)) throw e; tx.update(id, { rig, motion }); tx.warnings.length = told }
  }
  return t
}
/** Se gira hacia donde quepa tumbado, si como está no cabe. Devuelve cuándo está listo. */
function roomToLie(tx: Tx, id: string, name: string, t: number, nested: (op: Record<string, unknown> & { op: string }) => Record<string, any>, walks: Record<string, unknown>[]): number {
  const s = stateAtTime(tx.state, t), { b, metre } = whoOf(tx, id), size = b.size * metre, here = footing(s, s.objects.get(id)!), ahead = facing(s, id), skip = skipping(s, id, t), hip = (b.mid[1] + 0.62 * b.leg) * metre
  // Tumbado, de los pies a la cabeza; y mientras baja, donde se sienta y se deja caer
  const need: Region[] = [{ min: [-0.17 * size, hip - 1.06 * b.leg * metre, 0.03 * size], max: [0.17 * size, hip + 0.5 * size, 0.2 * size] }, { min: [-0.14 * size, -0.1 * size, 0.03 * size], max: [0.14 * size, hip + 0.1 * size, 0.5 * size] }]
  let by: string | null = null
  for (const deg of [0, 45, -45, 90, -90, 135, -135, 180]) {
    const a = (deg * Math.PI) / 180, way: Vec3 = [ahead[0] * Math.cos(a) - ahead[1] * Math.sin(a), ahead[0] * Math.sin(a) + ahead[1] * Math.cos(a), 0], hit = inTheWay(s, frameAt(here, way), need, skip)
    by ??= hit
    if (!hit) return deg ? goTo(tx, id, name, here, v3.add(here, way), t, size, nested, walks) : t
  }
  // Un par de pasos más allá, de espaldas a donde haya sitio
  for (const far of [0.4, 0.8]) for (const deg of [180, 135, -135, 90, -90, 45, -45, 0]) {
    const turned = (d: number): Vec3 => { const a = (d * Math.PI) / 180; return [ahead[0] * Math.cos(a) - ahead[1] * Math.sin(a), ahead[0] * Math.sin(a) + ahead[1] * Math.cos(a), 0] }, spot = v3.add(here, v3.scale(turned(deg), far * size))
    for (const face of [deg, deg + 90, deg - 90, deg + 180]) if (!inTheWay(s, frameAt(spot, turned(face)), need, skip)) {
      const { rig, motion } = rigObject(tx, id) as Rig, told = tx.warnings.length
      try { return goTo(tx, id, name, spot, v3.add(spot, turned(face)), t, size, nested, walks) } catch (e) { if (!(e instanceof KultureError)) throw e; tx.update(id, { rig, motion }); tx.warnings.length = told }
    }
  }
  throw new KultureError("blocked", `"${id}" no cabe tumbado donde está ni a dos pasos: estorba "${by}".`, { path: "do", hint: `Hacen falta ${r3(need[0].max[1] - need[0].min[1])} × ${r3(0.34 * size)} m de suelo libre. Que vaya antes a donde los haya: anim.walk { target: "${id}", to: … }; o que se tumbe en una cama: \`on\`.` })
}
/** Que no haya nada en medio de por donde va a gatear. */
function roomToCrawl(tx: Tx, id: string, t: number, far: number): void {
  const s = stateAtTime(tx.state, t), { b, metre } = whoOf(tx, id), size = b.size * metre, here = footing(s, s.objects.get(id)!), F = frameAt(here, facing(s, id)), skip = skipping(s, id, t), upTo = (d: number): string | null => inTheWay(s, F, [{ min: [-0.13 * size, -(d + 0.36 * size), 0.05 * size], max: [0.13 * size, 0.1 * size, 0.38 * size] }], skip), by = upTo(far)
  if (!by) return
  let lo = 0, hi = far
  if (upTo(0)) hi = 0
  else for (let n = 0; n < 7; n++) { const m = (lo + hi) / 2; if (upTo(m)) hi = m; else lo = m }
  throw new KultureError("blocked", `"${id}" no puede gatear ${r3(far)} m por ahí: estorba "${by}"${hi ? `. Hasta ${r3(lo)} m sí` : ", que tiene delante"}.`, { path: "do", hint: `${hi && lo > 0.1 ? `distance: ${r3(Math.floor(lo * 20) / 20)}. ` : ""}Con \`to\` gatea hacia otro lado; para rodearlo, anim.walk.` })
}
/** Dónde cae quien salta: donde se diga o, si solo se dice cuánto, en lo que haya ahí. */
function landing(tx: Tx, s: State, t: number, { o, b, metre }: Who, here: Vec3, W: Mat4, p: Record<string, any>): Vec3 {
  const size = b.size * metre, spot: Vec3 = p.to ? (p.to as Vec3) : v3.add(here, m4.dir(W, [0, -(p.distance ?? 0) / metre, 0]))
  if (!p.to && !p.distance) return here
  const skip = skipping(s, o.id, t), floor = groundAt(s, spot, (p.to ? spot[2] : here[2]) + 0.45 * size, skip)
  if (p.to && Math.abs(floor - spot[2]) > 0.05 * size) tx.warnings.push(`En ${JSON.stringify(rv(spot))} no hay nada que pisar a esa altura: lo que hay debajo está a z = ${r3(floor)}, y ahí cae.`)
  if (!p.to && Math.abs(floor - here[2]) > 0.05 * size) tx.warnings.push(`A ${r3(p.distance)} m el suelo está ${r3(Math.abs(floor - here[2]))} m más ${floor > here[2] ? "arriba" : "abajo"}: cae ahí.`)
  return [spot[0], spot[1], Math.abs(floor - (p.to ? spot[2] : here[2])) < 0.02 * size ? (p.to ? spot[2] : here[2]) : floor]
}
/** Manos, rodillas y espalda van como en llano: si el suelo no lo es, mejor decirlo. `far`: hasta dónde, hacia delante. */
function sloped(tx: Tx, id: string, t: number, far: number, what: string): void {
  const s = stateAtTime(tx.state, t), { b, metre } = whoOf(tx, id), size = b.size * metre, here = footing(s, s.objects.get(id)!), ahead = facing(s, id), side: Vec3 = [-ahead[1], ahead[0], 0], skip = skipping(s, id, t), at = (x: number, y: number): number => { const p = v3.add(here, v3.add(v3.scale(ahead, x), v3.scale(side, y))); return groundAt(s, p, here[2] + 0.2 * size + 0.6 * Math.abs(x), skip) - here[2] }
  const worst = [[far, 0], [0, 0.15 * size], [0, -0.15 * size]].map(([x, y]) => at(x, y)).filter(Number.isFinite).reduce((a, z) => (Math.abs(z) > Math.abs(a) ? z : a), 0)
  if (Math.abs(worst) > 0.03 * size) tx.warnings.push(`${what} como si el suelo fuera llano, y ahí ${worst > 0 ? "sube" : "baja"} ${r3(Math.abs(worst))} m: las manos y las rodillas no van a su altura. Los pies, andando o de pie, sí.`)
}
/** Que no haya un techo ni una pared por donde pasa quien salta. */
function roomToJump(s: State, t: number, { o, b, metre }: Who, here: Vec3, W: Mat4, by: Vec3, high: number): void {
  const size = b.size * metre, skip = skipping(s, o.id, t), F = frameAt(here, m4.dir(W, Math.hypot(by[0], by[1]) > 1e-6 ? [by[0], by[1], 0] : [0, -1, 0])), far = Math.hypot(by[0], by[1]) * metre, top = Math.max(high, by[2]) * metre, up = by[2] * metre, wide = 0.11 * size
  // Por trozos: a cada parte del camino, a la altura de la parábola
  const N = Math.max(1, Math.ceil(far / (0.25 * size))), v = Math.sqrt(2 * top), w = Math.sqrt(Math.max(0, 2 * (top - up))), lift = (u: number): number => { const t = u * (v + w); return v * t - (t * t) / 2 }
  for (let k = 0; k <= N; k++) {
    const u0 = Math.max(0, (k - 0.5) / N), u1 = Math.min(1, (k + 0.5) / N), low = Math.min(lift(u0), lift(u1)), tall1 = N === 1 && !far ? top : Math.max(lift(u0), lift(u1), u0 < 0.5 && u1 > 0.5 ? top : 0), hit = inTheWay(s, F, [{ min: [-wide, -u1 * far - 0.09 * size, low + 0.22 * size], max: [wide, -u0 * far + 0.07 * size, tall1 + 0.99 * size] }], skip)
    if (!hit) continue
    const lid = worldBox(s, s.objects.get(hit)!).min[2] - here[2]
    if (lid > 0.9 * size) throw new KultureError("blocked", `"${o.id}" se daría en la cabeza con "${hit}", que está a ${r3(lid)} m.`, { path: "height", hint: lid - size > 0.03 * size ? `Ahí puede subir hasta ${r3(Math.floor(100 * (lid - 1.01 * size)) / 100)} m: height.` : "Ahí no hay sitio para saltar: que vaya antes a otro." })
    throw new KultureError("blocked", `"${o.id}" no puede saltar por ahí: ${k === N && far ? `donde caería está "${hit}"` : `en medio está "${hit}"`}.`, { path: p0(far), hint: `Salta hacia otro lado (\`to\`)${up < 0.45 * size ? ", o más alto (`height`) si es para pasar por encima" : ""}.` })
  }
}
const p0 = (far: number): string => (far ? "to" : "height")
/** Si al hacer algo en el sitio se mete en lo que tiene al lado (las rodillas en la mesa), lo dice, y desde dónde no pasaría. */
function rubs(tx: Tx, id: string, does: Does, t: number, on: readonly string[]): void {
  const play = [...((rigObject(tx, id) as Rig).motion?.plays ?? [])].filter((x) => !x.bones && !x.adds && x.start < t).sort((a, b) => a.start - b.start).at(-1), s = stateAtTime(tx.state, t), who = whoOf(tx, id), { b, metre } = who, size = b.size * metre, here = footing(s, s.objects.get(id)!), mine = skipping(s, id, t, on), skip = (o: Obj): boolean => mine(o) || worldBox(s, o).max[2] < here[2] + 0.03 * size
  if (!play) return
  // Lo corriente: no hay nada cerca que levante del suelo
  if (![...s.objects.values()].some((o) => o.kind === "mesh" && o.mesh && !o.skin && !skip(o) && isShown(s, o) && (() => { const x = worldBox(s, o); return x.max[2] > here[2] + 0.06 * size && x.min[2] < here[2] + size && [0, 1].every((k) => x.max[k] > here[k] - 0.9 * size && x.min[k] < here[k] + 0.9 * size) })())) return
  // Lo que pisa, si es una cuesta, sube a su lado: solo estorba si se mete de verdad en ello
  const under = floorOf(s, here, 0.1 * size, skip)
  let worst: { by: string; deep: number; t: number } | null = null
  for (const u of [0.2, 0.4, 0.6, 0.8, 1]) {
    const at = Math.max(play.start, 0) + (t - Math.max(play.start, 0)) * u, now = stateAtTime(tx.state, at), o = now.objects.get(id)! as Rig, P = bulkAt(who.bulk, o.rig, o.rig.pose), W = worldMatrix(now, o), step = Math.max(1, Math.floor(who.bulk.n / 3000)), points = new Float64Array(Math.ceil(who.bulk.n / step) * 3)
    for (let i = 0, k = 0; i < who.bulk.n; i += step, k++) points.set(m4.point(W, [P[i * 3], P[i * 3 + 1], P[i * 3 + 2]]), k * 3)
    const hit = sunkIn(now, points, skip, (x) => (x.id === under ? 0.08 : 0.012) * size)
    if (hit && (!worst || hit.deep > worst.deep)) worst = { ...hit, t: at }
  }
  if (!worst) return
  const ahead = facing(s, id), room: Region[] = [{ min: [-0.14 * size, -0.36 * size, 0.05 * size], max: [0.14 * size, 0.24 * size, 0.62 * size] }], free = does === "sit" ? undefined : [0.12, 0.2, 0.3, 0.42, 0.6].map((d) => v3.sub(here, v3.scale(ahead, d * size))).find((p) => !inTheWay(s, frameAt(p, ahead), room, skip))
  tx.warnings.push(`"${worst.by}" le estorba: en el segundo ${r3(worst.t)} se mete ${r3(worst.deep)} m en ello.${free ? ` Desde ${JSON.stringify(rv([free[0], free[1], here[2]]))} cabría: que vaya antes con anim.walk.` : ""}`)
}

// ------------------------------------------------------------------ de la silla a la cama

/** En qué está sentado, si es algo donde también cabe tumbado: la cama entera, no el colchón suelto. */
function bedUnder(tx: Tx, id: string, t: number): string | null {
  const s = stateAtTime(tx.state, t), o = s.objects.get(id)! as Rig, { b, metre } = whoOf(tx, id), size = b.size * metre, e = evalPose(o.rig.bones, o.rig.pose), hip = m4.point(worldMatrix(s, o), v3.lerp(e.head[e.index.get(b.limbs[0].top)!], e.head[e.index.get(b.limbs[1].top)!], 0.5)), skip = skipping(s, id, t), here = footing(s, o)
  let best: { id: string; z: number } | null = null
  for (const x of s.objects.values()) {
    if (x.kind !== "mesh" || !x.mesh || x.skin || skip(x) || !isShown(s, x)) continue
    const box = worldBox(s, x)
    if ([0, 1].some((k) => hip[k] < box.min[k] || hip[k] > box.max[k]) || box.min[2] > hip[2] || box.max[2] < hip[2] - 0.3 * size) continue
    const q = shownTriangles(x), hit = new Probe(q.positions, q.normals, worldMatrix(s, x)).cast(hip, [0, 0, -1], 0.3 * size)
    if (hit && (!best || hit.point[2] > best.z)) best = { id: x.id, z: hit.point[2] }
  }
  let found: string | null = null
  for (let x = best ? s.objects.get(best.id) : undefined; x; x = x.parent ? s.objects.get(x.parent) : undefined) if (bedsOf(s, x, size, here).beds.length) found = x.id
  return found
}
/** ¿Está sentado donde hace falta para acostarse sin levantarse? De lado a la cabecera, y con sitio para la cabeza y los pies. */
function lyingFrom(tx: Tx, id: string, t: number, bed: string, side?: Bed): boolean {
  const s = stateAtTime(tx.state, t), { b, metre } = whoOf(tx, id), size = b.size * metre, here = footing(s, s.objects.get(id)!), ahead = facing(s, id)
  return (side ? [side] : bedsOf(s, s.objects.get(bed)!, size, here).beds).some((x) => v3.dot(x.facing, ahead) > 0.95 && Math.abs(v3.dot(v3.sub(flat(here), flat(x.edge)), x.head)) < Math.max(0.05 * size, 0.5 * (x.long - 1.12 * size)) && Math.abs(v3.dot(v3.sub(flat(here), flat(x.edge)), x.facing)) < 0.35 * size)
}
