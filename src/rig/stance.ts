// Una postura dicha por lo que importa: dónde está la cadera, cuánto se echa el tronco, a dónde mira la cabeza, dónde pisa cada pie y qué
// hace cada brazo. De ahí salen los giros de todos los huesos de un cuerpo de dos piernas, sea como sea de alto. Y su centro de peso, que es
// lo que decide si alguien puede estar así o se caería: al sentarse, la cabeza va hacia delante porque la cadera va hacia atrás.

import { type Vec3, v3 } from "../math/vec.ts"
import { type Pose, type Posed, type Quat, type RigDef, evalPose, moveWorld, qaxis, qconj, qfromAxes, qmul, qnorm, qrot, rotateWorld, tall } from "./rig.ts"
import { bodyOf, hang, relaxed } from "./gait.ts"
import { type Body, type Leg, type Limb, legsOf, perched, rolled } from "./legs.ts"
import { type Plant, posedOf, settle } from "./play.ts"
import { between } from "./limb.ts"
import { enforce, reachWithin } from "./limits.ts"
import { type Arm, armOf, palmOf } from "./tasks.ts"

const X: Vec3 = [1, 0, 0], Y: Vec3 = [0, 1, 0], Z: Vec3 = [0, 0, 1]
const clamp = (x: number, a: number, b: number): number => Math.min(b, Math.max(a, x)), mj = (x: number): number => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * x * (10 - 15 * x + 6 * x * x))

/** Un pie. `at`: el tobillo, si la suela estuviera plana en el suelo. `pitch`: grados que levanta la punta (negativos, el talón): rueda sobre la suela. `lift`: lo que va por encima. Con `flex` va suelto: esos grados respecto a la espinilla. */
export type Foot = { readonly at: Vec3; readonly pitch?: number; readonly yaw?: number; readonly lift?: number; readonly flex?: number; /** Hacia dónde va la rodilla. */ readonly knee?: Vec3; /** Apoya: no se mueve de ahí. */ readonly down?: boolean; /** Va por el aire: `at` es el tobillo tal cual. */ readonly loose?: boolean; /** Cuánto va suelto, siguiendo a la espinilla en vez de mirar a un sitio: de 0 a 1. */ readonly limp?: number }
/** Un brazo: suelto (grados hacia delante, hacia fuera y de codo) o con la mano en un sitio, la palma y los dedos hacia donde se diga. `much`: de suelto (0) a ahí (1). */
export type Hand = { readonly forward?: number; readonly out?: number; readonly elbow?: number; readonly inward?: number; /** Los grados que ha girado el cuerpo de lado, si el brazo suelto va con él. */ readonly turn?: number; readonly to?: Vec3; readonly palm?: Vec3; readonly fingers?: Vec3; readonly pole?: Vec3; readonly much?: number; /** Cuánto cuentan la palma y los dedos: 0, la mano va como salga. */ readonly aim?: number; readonly down?: boolean }
/** En metros y grados del esqueleto. `hips`: cuánto se aparta la mitad de las dos caderas de donde está en reposo. Hacia delante es −Y. */
export type Stance = {
  readonly hips: Vec3
  readonly tilt?: number; readonly roll?: number; readonly yaw?: number
  /** El tronco sobre la cadera: hacia delante, hacia su izquierda y girado. */
  readonly bend?: number; readonly side?: number; readonly twist?: number
  /** La cabeza: hacia abajo respecto al horizonte y hacia su izquierda respecto al pecho. */
  readonly down?: number; readonly turn?: number; readonly cock?: number
  readonly feet: readonly [Foot, Foot]
  readonly hands: readonly [Hand, Hand]
}

/** Un cuerpo de dos piernas, medido una vez. En `legs` y `arms`, primero lo de la izquierda. */
export type Build = {
  readonly rig: RigDef; readonly body: Body; readonly legs: readonly [Leg, Leg]; readonly limbs: readonly [Limb, Limb]; readonly arms: readonly Limb[]; readonly hold: readonly (Arm | null)[]; readonly palms: readonly Vec3[]
  readonly size: number; /** De la cadera al tobillo, y sus dos trozos. */ readonly leg: number; readonly thigh: number; readonly shin: number; readonly trunk: number; readonly arm: number; readonly floor: number; /** La mitad de las dos caderas, en reposo. */ readonly mid: Vec3
  readonly out: number; readonly mass: readonly { readonly i: number; readonly at: number; readonly m: number }[]
}
/** null si no es un cuerpo de dos piernas. `out`: lo que separa los brazos para no atravesarse. */
export function buildOf(rig: RigDef, out = 6): Build | null {
  const body = bodyOf(rig)
  if (!body || body.legs.length !== 2) return null
  const rest = posedOf(rig.bones, {}), at = (n: string): number => rest.index.get(n)!, limbs = [...body.legs].sort((a, b) => b.side - a.side) as [Limb, Limb], legs = legsOf(rig, { ...body, legs: limbs }) as [Leg, Leg], arms = [...body.arms].sort((a, b) => b.side - a.side)
  const long = (n: string): number => v3.dist(rest.head[at(n)], rest.tail[at(n)]), thigh = v3.dist(rest.head[at(limbs[0].top)], rest.head[at(limbs[0].low)]), shin = v3.dist(rest.head[at(limbs[0].low)], legs[0].ankle)
  // Lo que pesa cada parte y dónde tiene su centro (Winter, Biomechanics and Motor Control of Human Movement, tabla 4.1)
  const mass: { i: number; at: number; m: number }[] = [], put = (n: string | null | undefined, where: number, m: number): void => { if (n) mass.push({ i: at(n), at: where, m }) }, back = body.spine.reduce((s, n) => s + long(n), 0) || 1
  put(body.root, 0.5, body.spine.length ? 0.142 : 0.497)
  for (const n of body.spine) put(n, 0.5, (0.355 * long(n)) / back)
  put(body.neck.at(-1), 0.5, 0.081)
  for (const a of arms) put(a.top, 0.436, 0.028), put(a.low, 0.43, 0.016), put(a.end, 0.5, 0.006)
  for (const l of limbs) put(l.top, 0.433, 0.1), put(l.low, 0.433, 0.0465), put(l.end, 0.5, 0.0145)
  const chest = body.spine.at(-1) ?? body.root, mid = v3.lerp(rest.head[at(limbs[0].top)], rest.head[at(limbs[1].top)], 0.5)
  return {
    rig, body, legs, limbs, arms, hold: arms.map((a) => (a.end ? armOf(rig, a.end, body) : null)), palms: arms.map((a) => (a.end ? palmOf(rig, { bone: a.end, side: a.side }) : Z)), size: tall(rig), leg: thigh + shin, thigh, shin, trunk: v3.dist(mid, rest.tail[at(chest)]), arm: arms.length ? long(arms[0].top) + long(arms[0].low) : 0.35 * tall(rig),
    floor: Math.min(...legs.flatMap((l) => l.sole.map((p) => p[2]))), mid, out, mass,
  }
}

/** El centro de peso de un cuerpo en una pose. */
export function weightOf({ mass }: Build, at: Posed): Vec3 {
  let c: Vec3 = [0, 0, 0], all = 0
  for (const { i, at: u, m } of mass) (c = v3.add(c, v3.scale(v3.lerp(at.head[i], at.tail[i], u), m))), (all += m)
  return v3.scale(c, 1 / all)
}

/** Dónde queda el tobillo de un pie, y con qué giro. */
export function sits(leg: Leg, f: Foot): { at: Vec3; q: Quat } {
  const deg = f.pitch ?? 0, yaw = qaxis(Z, f.yaw ?? 0)
  if (f.loose) return { at: f.at, q: qmul(yaw, qmul(qaxis(X, -deg), leg.q)) }
  const roll = qrot(yaw, [0, rolled(leg, deg), 0])
  return { at: [f.at[0] + roll[0], f.at[1] + roll[1], f.at[2] + perched(leg, deg) - perched(leg, 0) + (f.lift ?? 0)], q: qmul(yaw, qmul(qaxis(X, -deg), leg.q)) }
}

/** La pose de una postura. */
export function poseOf(b: Build, s: Stance): Pose {
  const { rig, body } = b, { bones } = rig, tilt = s.tilt ?? 0, bend = s.bend ?? 0
  let pose = relaxed(rig, body, b.out)
  const turnBy = (names: readonly string[], axis: Vec3, deg: number): void => { if (deg) for (const name of names) pose = rotateWorld(evalPose(bones, pose), pose, name, qaxis(axis, deg / names.length)) }
  turnBy([body.root], X, tilt)
  turnBy([body.root], Y, -(s.roll ?? 0))
  turnBy([body.root], Z, s.yaw ?? 0)
  const now = evalPose(bones, pose), hip = v3.lerp(...(b.limbs.map((l) => now.head[now.index.get(l.top)!]) as [Vec3, Vec3]), 0.5)
  pose = moveWorld(now, pose, body.root, v3.sub(v3.add(b.mid, s.hips), hip))
  // El tronco se dobla por sus propios ejes, que ya van con la cadera
  const way = qmul(qaxis(Z, s.yaw ?? 0), qaxis(X, tilt)), own = (v: Vec3): Vec3 => qrot(way, v)
  turnBy(body.spine, own(X), bend)
  turnBy(body.spine, own(Y), -(s.side ?? 0))
  turnBy(body.spine, own(Z), s.twist ?? 0)
  // La cabeza compensa lo que se echa el tronco, hasta donde da el cuello
  const nod = clamp((s.down ?? 0) - tilt - bend, -75, 60), chest = qmul(way, qaxis(X, bend))
  turnBy(body.neck, qrot(chest, X), nod)
  turnBy(body.neck, qrot(chest, Z), s.turn ?? 0)
  turnBy(body.neck, qrot(chest, Y), -(s.cock ?? 0))
  // Las piernas: el pie manda, y la rodilla va hacia delante y un poco hacia fuera
  const feet = s.feet.map((f, k): Plant => { const leg = b.legs[k], on = f.flex === undefined ? sits(leg, f) : { at: f.at, q: leg.q }; return { i: leg.i, ...on, side: v3.scale(f.knee ?? qrot(qaxis(Z, ((s.yaw ?? 0) + (f.yaw ?? 0)) / 2), [0.12 * leg.side, -1, 0.15]), 0.3 * b.leg) } })
  pose = settle(rig, pose, feet).pose
  s.feet.forEach((f, k) => { if (f.flex !== undefined) { const { i, bone } = b.legs[k], rest = posedOf(bones, {}).rest[i]; pose = { ...pose, [bone]: { ...pose[bone], q: qnorm(qmul(qmul(qconj(rest), qaxis(X, f.flex)), rest)) } } } })
  s.feet.forEach((f, k) => { if (f.limp) { const { i, bone } = b.legs[k], rest = posedOf(bones, {}).rest[i], soft = qmul(qmul(qconj(rest), qaxis(X, 24)), rest); pose = { ...pose, [bone]: { ...pose[bone], q: f.limp >= 1 ? soft : qnorm(mixed(pose[bone]?.q ?? [0, 0, 0, 1], soft, f.limp)) } } } })
  s.hands.forEach((h, k) => { if (b.arms[k]) pose = handed(b, pose, k, h) })
  return pose
}
/** Pone un brazo. */
function handed(b: Build, pose: Pose, k: number, h: Hand, again = false): Pose {
  const { rig } = b, { bones, limits } = rig, a = b.arms[k], out = h.out ?? b.out, elbow = h.elbow ?? 11, free = hang(rig, pose, a, h.forward ?? 0, out, elbow, h.inward === undefined ? out - Math.min(0.6 * out, 4) : -h.inward, h.turn), set = h.palm || h.fingers, much = h.to || set ? (h.much ?? 1) : 0
  if (!(much > 0) || !a.end) return free
  // Sin sitio pero con la palma dicha: la mano se gira donde está
  const at = evalPose(bones, free), i = at.index.get(a.end)!, part = 0.6, own = v3.lerp(at.head[i], at.tail[i], part), to = h.to ? v3.lerp(own, h.to, much) : own
  const set1 = (h.aim ?? 1) * much
  // La muñeca, lo que haga falta detrás de la palma
  const fingers = h.fingers ? v3.norm(h.fingers) : v3.norm(v3.sub(at.tail[i], at.head[i])), hand = v3.dist(at.head[i], at.tail[i]), S = at.head[at.index.get(a.top)!], pole = h.to || h.pole ? v3.add(S, v3.scale(h.pole ?? [0.5 * a.side, 0.6, -0.7], b.arm)) : v3.add(at.head[at.index.get(a.low)!], v3.scale(v3.sub(at.head[at.index.get(a.low)!], v3.lerp(S, own, 0.5)), 4))
  let p = reachWithin(bones, limits, free, a.low, set ? v3.sub(to, v3.scale(v3.norm(v3.lerp(v3.norm(v3.sub(at.tail[i], at.head[i])), fingers, set1)), part * hand)) : to, 2, pole, set ? a.low : a.end).pose
  // Al empezar a mandar, el codo va de donde caía suelto a donde lo pide el sitio: sin eso, casi recto, saltaría de plano
  const names = [a.top, a.low, a.end], soft = (q: Pose): Pose => (much < 0.4 ? between(rig, free, q, names, mj(much / 0.4)) : q)
  if (!set || set1 <= 0) return soft(p)
  const now = evalPose(bones, p), was = v3.norm(v3.sub(bones[i].tail, bones[i].head)), palm0 = b.palms[k], y = fingers, palm = h.palm ? v3.norm(v3.sub(h.palm, v3.scale(y, v3.dot(h.palm, y)))) : qrot(qmul(now.q[i], qconj(now.rest[i])), palm0)
  const turn = qmul(qfromAxes(v3.cross(y, palm), y, palm), qconj(qfromAxes(v3.cross(was, palm0), was, palm0))), want = qnorm(qmul(qconj(now.frame[i]), qmul(turn, now.rest[i])))
  p = { ...p, [a.end]: { ...p[a.end], q: set1 >= 1 ? want : qnorm(mixed(p[a.end]?.q ?? [0, 0, 0, 1], want, set1)) } }
  // Lo que da vueltas sobre su eje lo pone el antebrazo, y lo que sobra de la muñeca se queda en su tope
  p = enforce(bones, limits, rolledFore(b, p, a, i, set1), [a.low, a.end]).pose
  // Apoyada en el suelo, si la muñeca no da para ponerla plana, sube lo que se meterían los dedos
  if (!again && h.to && h.palm && h.palm[2] < -0.9) { const dip = to[2] - evalPose(bones, p).tail[i][2]; if (dip > 0.002 * b.size) return handed(b, pose, k, { ...h, to: v3.add(h.to, [0, 0, dip]) }, true) }
  return soft(p)
}
/** Pasa al antebrazo la mayor parte de lo que gira la mano sobre su eje; `much`: en la medida en que se le pida. */
function rolledFore(b: Build, pose: Pose, a: Limb, i: number, much: number): Pose {
  const { bones } = b.rig, at = evalPose(bones, pose), j = at.index.get(a.low)!, d = v3.norm(v3.sub(at.tail[j], at.head[j])), D = qmul(qmul(at.q[i], qconj(at.rest[i])), qconj(qmul(at.q[j], qconj(at.rest[j])))), deg = (2 * Math.atan2(v3.dot([D[0], D[1], D[2]], d), D[3]) * 180) / Math.PI, roll = much * clamp(0.7 * (deg - 360 * Math.round(deg / 360)), -80, 80), hand = at.q[i], next = rotateWorld(at, pose, a.low, qaxis(d, roll)), now = evalPose(bones, next)
  return { ...next, [a.end!]: { ...next[a.end!], q: qnorm(qmul(qconj(now.frame[i]), hand)) } }
}
const mixed = (a: Quat, b: Quat, u: number): Quat => { const s = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3] < 0 ? -1 : 1; return [0, 1, 2, 3].map((k) => a[k] * (1 - u) + s * b[k] * u) as Quat }

/**
 * Cuánto tiene que echarse hacia delante el tronco para que el centro de peso quede sobre un sitio (`y`, en el suelo) con la cadera donde está.
 * `make`: la postura con esos grados. Entre `least` y `most`.
 */
export function leanOver(b: Build, make: (deg: number) => Stance, y: number, least = 0, most = 75): number {
  const off = (deg: number): number => weightOf(b, evalPose(b.rig.bones, poseOf(b, make(deg))))[1] - y
  let lo = least, hi = most, a = off(lo), c = off(hi)
  // Más echado, más adelante (hacia −Y)
  if (a <= 0) return lo
  if (c >= 0) return hi
  for (let n = 0; n < 6; n++) { const m = lo + ((hi - lo) * a) / (a - c), d = off(m); if (Math.abs(d) < 0.002 * b.size) return m; if (d > 0) (lo = m), (a = d); else (hi = m), (c = d) }
  return (lo + hi) / 2
}
/** La postura con la cadera corrida lo que haga falta para que el centro de peso quede sobre un sitio del suelo. */
export function balanced(b: Build, s: Stance, over: readonly [number | null, number | null]): Stance {
  for (let n = 0; n < 3; n++) {
    const c = weightOf(b, evalPose(b.rig.bones, poseOf(b, s))), d = over.map((o, k) => (o === null ? 0 : o - c[k]))
    if (Math.hypot(...d) < 0.002 * b.size) break
    s = { ...s, hips: v3.add(s.hips, [1.3 * d[0], 1.3 * d[1], 0]) }
  }
  return s
}
