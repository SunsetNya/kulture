// Hasta dónde gira cada articulación. Una IA que pide «la mano en la cadera» no ve si el codo se ha doblado al revés: el
// límite lo sabe. Hay dos clases: la bisagra (codo, rodilla), que solo se dobla hacia un lado, y el cono (hombro, cadera,
// cuello), que deja apuntar hasta cierto ángulo de una dirección. Los dos limitan además el giro sobre el propio hueso.
//
// Una bisagra manda sobre su padre: doblar el codo en un plano cualquiera es girar el húmero sobre sí mismo hasta que el
// codo quede en ese plano. Eso no mueve ni el codo ni la mano, y es lo que hace un brazo de verdad.

import { hypot } from "../math/vec.ts"
import type { Vec3 } from "../math/vec.ts"
import { type Bone, type Pose, type Posed, type Quat, evalPose, qaxis, qbetween, qconj, qmul, qnorm, qrot, reach } from "./rig.ts"

export type Limit = {
  /** Bisagra: hacia dónde se dobla (espacio del esqueleto, en reposo). */
  readonly hinge?: Vec3
  /** Bisagra: grados que se dobla, contados desde estirado (0 = en línea con su padre). */
  readonly range?: readonly [number, number]
  /**
   * Bisagra: hacia dónde cae la articulación si nadie lo dice. Dos direcciones en reposo: con la extremidad apuntando a la primera
   * (el brazo, adelante y abajo), la articulación queda hacia la segunda (el codo, atrás y afuera). En otra dirección, gira con ella.
   */
  readonly easy?: readonly [Vec3, Vec3]
  /** Bisagra: el hueso del tronco que el brazo no atraviesa (el pecho, con el cuello). */
  readonly clear?: string
  /** Cono: cuánto se puede apartar el hueso de `around`, en grados. */
  readonly cone?: number
  /** Centro del cono (en reposo). Sin él, la dirección del hueso en reposo. */
  readonly around?: Vec3
  /** Giro sobre su propio eje, en grados respecto al reposo. */
  readonly twist?: readonly [number, number]
}
export type Limits = { readonly [bone: string]: Limit }
/** Algo que se pasaba de un límite y se ha dejado en el tope. `over`: por cuántos grados. */
export type Over = { bone: string; what: "bend" | "side" | "swing" | "twist"; over: number; limit: number }

const RAD = Math.PI / 180, Y: Vec3 = [0, 1, 0]
const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
const unit = (a: Vec3): Vec3 => { const l = hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l] }
const mix = (a: Vec3, s: number, b: Vec3, t: number): Vec3 => [a[0] * s + b[0] * t, a[1] * s + b[1] * t, a[2] * s + b[2] * t]
const dist = (a: Vec3, b: Vec3): number => hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
const between = (a: Vec3, b: Vec3): number => Math.atan2(Math.hypot(...cross(a, b)), dot(a, b)) / RAD
const wrap = (d: number): number => ((((d + 180) % 360) + 360) % 360) - 180
const clamp = (v: number, [a, b]: readonly [number, number]): number => Math.min(b, Math.max(a, v))

/** Lo que gira un hueso respecto a su padre, visto con el padre en reposo: hacia dónde apunta y cuánto ha girado sobre sí mismo. */
function readBone(posed: Posed, i: number): { d: Vec3; twist: number } {
  const local = qmul(qconj(posed.frame[i]), posed.q[i]), rel = qmul(posed.rest[i], local), d0 = qrot(posed.rest[i], Y), d = qrot(rel, Y)
  // rel = arco más corto de d0 a d · giro sobre d0 · reposo
  const spin = qmul(qmul(qconj(qbetween(d0, d)), rel), qconj(posed.rest[i]))
  return { d, twist: wrap((2 * Math.atan2(dot([spin[0], spin[1], spin[2]], d0), spin[3])) / RAD) }
}
/** El giro local que lleva un hueso a esa dirección con ese giro sobre sí mismo. */
function writeBone(rest: Quat, d: Vec3, twist: number): Quat {
  const d0 = qrot(rest, Y)
  return qnorm(qmul(qconj(rest), qmul(qbetween(d0, d), qmul(qaxis(d0, twist), rest))))
}

/** Hacia dónde cae sola la articulación de una extremidad que va a `target`: un punto por ese lado, o undefined si sus límites no lo dicen. `low`: el hueso de la bisagra. */
export function fallsTo(limits: Limits | undefined, at: Posed, low: string, target: Vec3): Vec3 | undefined {
  const easy = limits?.[low]?.easy, up = at.bones[at.index.get(low)!].parent
  if (!easy || up === null) return undefined
  // Con el tronco girado o echado, «abajo y atrás» es respecto a él
  const top = at.index.get(up)!, over = at.bones[top].parent, body = over === null ? null : at.index.get(over)!
  const carry = (v: Vec3): Vec3 => unit(body === null ? v : qrot(qmul(at.q[body], qconj(at.rest[body])), v)), limb = carry(easy[0]), to = mix(target, 1, at.head[top], -1)
  return mix(at.head[top], 1, qrot(qbetween(limb, unit(to)), carry(easy[1])), 1)
}

/** Un codo casi estirado puede desviarse un poco: a menos de esto no se le busca plano. */
const STRAIGHT = 8

/** Deja dentro de sus límites los huesos que se digan. Devuelve la pose y lo que se pasaba. */
export function enforce(bones: readonly Bone[], limits: Limits | undefined, pose: Pose, names: Iterable<string>): { pose: Pose; over: Over[] } {
  const over: Over[] = []
  if (!limits) return { pose, over }
  const index = new Map(bones.map((b, i) => [b.name, i])), list = [...new Set(names)].filter((n) => limits[n]).sort((a, b) => index.get(a)! - index.get(b)!)
  const note = (bone: string, what: Over["what"], by: number, limit: number) => { if (by > 0.5) over.push({ bone, what, over: by, limit }) }
  const turn = (name: string, q: Quat) => { pose = { ...pose, [name]: { ...pose[name], q } } }
  for (const name of list) {
    const i = index.get(name)!, bone = bones[i], limit = limits[name], up = bone.parent
    let posed = evalPose(bones, pose), { d, twist } = readBone(posed, i), changed = false
    if (limit.hinge && up !== null) {
      const pi = index.get(up)!, along = qrot(posed.rest[pi], Y), side = mix(limit.hinge, 1, along, -dot(limit.hinge, along)), range = limit.range ?? [0, 150]
      if (Math.hypot(...side) > 1e-6) {
        const f = unit(side), bend = between(along, d)
        let aside = false
        if (bend > STRAIGHT) {
          const out = unit(mix(d, 1, along, -dot(d, along))), off = Math.atan2(dot(cross(f, out), along), dot(f, out)) / RAD
          // El padre gira sobre sí mismo lo que haga falta (y pueda) para que el pliegue caiga en su plano. Una raíz (la caja de una
          // tapa) no gira; y si ni girando se arregla, tampoco: un codo hacia atrás se queda estirado, no doblado hacia otro lado
          const was = readBone(posed, pi), may = limits[up]?.twist ?? (bones[pi].parent === null ? [was.twist, was.twist] : [-180, 180])
          let spin = nearest(was.twist + off, may), rest = wrap(off - (spin - was.twist))
          if (Math.abs(rest) > 30) (spin = was.twist), (rest = off)
          if (Math.abs(spin - was.twist) > 1e-6) {
            const world = posed.q[i]
            turn(up, writeBone(posed.rest[pi], was.d, spin))
            posed = evalPose(bones, pose)
            turn(name, qnorm(qmul(qconj(posed.frame[i]), world)))
            posed = evalPose(bones, pose)
            ;({ d, twist } = readBone(posed, i))
          }
          if (Math.abs(rest) > 0.5) (aside = true), note(name, "side", Math.abs(rest), 0)
        }
        const raw = Math.atan2(dot(d, f), dot(d, along)) / RAD, flat = clamp(raw, range)
        if (bend > STRAIGHT || flat !== raw) {
          if (!aside) note(name, "bend", Math.abs(raw - flat), raw > flat ? range[1] : range[0])
          const next = mix(along, Math.cos(flat * RAD), f, Math.sin(flat * RAD))
          if (between(next, d) > 0.01) (d = next), (changed = true)
        }
      }
    }
    if (limit.cone !== undefined) {
      const c = unit(limit.around ?? qrot(posed.rest[i], Y)), a = between(c, d)
      if (a > limit.cone + 1e-6) {
        note(name, "swing", a - limit.cone, limit.cone)
        const out = mix(d, 1, c, -dot(d, c)), o = Math.hypot(...out) > 1e-6 ? unit(out) : unit(cross(c, Math.abs(c[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0]))
        d = mix(c, Math.cos(limit.cone * RAD), o, Math.sin(limit.cone * RAD))
        changed = true
      }
    }
    if (limit.twist) {
      const t = nearest(twist, limit.twist)
      if (Math.abs(wrap(t - twist)) > 1e-6) {
        note(name, "twist", Math.abs(wrap(t - twist)), t)
        twist = t
        changed = true
      }
    }
    if (changed) turn(name, writeBone(posed.rest[i], d, twist))
  }
  return { pose, over }
}
/** El ángulo permitido más cercano, dando la vuelta si por ahí queda más cerca. */
function nearest(a: number, range: readonly [number, number]): number {
  const w = wrap(a), t = clamp(w, range)
  if (t === w) return w
  return Math.abs(wrap(range[0] - w)) < Math.abs(wrap(range[1] - w)) ? range[0] : range[1]
}

/**
 * Cinemática inversa dentro de los límites. La mano llega al mismo punto con el codo en cualquier sitio de un círculo: va hacia
 * `pole` o, sin él, hacia donde cae sola esa articulación; y si ahí no es una postura posible, a la más cercana que lo sea.
 * `swivel`: cuántos grados se ha apartado de donde se pedía. El hueso de la punta no gira sobre sí mismo por el camino.
 */
export function reachWithin(bones: readonly Bone[], limits: Limits | undefined, pose: Pose, bone: string, target: Vec3, chain: number, pole?: Vec3, end = bone): { pose: Pose; distance: number; swivel: number; over: Over[]; crosses: boolean } {
  const names: string[] = [], index = new Map(bones.map((b, i) => [b.name, i])), tip = index.get(bone)!, tail = index.get(end)!
  for (let at: string | null = bone; at !== null && names.length < chain; at = bones[index.get(at)!].parent) names.push(at)
  const start = evalPose(bones, pose), before = readBone(start, tip).twist, given = !!pole
  if (!pole && names.length === 2) pole = fallsTo(limits, start, bone, target)
  const solve = (p?: Vec3) => {
    let at = pose, free = Infinity, distance = Infinity, over: Over[] = []
    // Quitarle al antebrazo el giro que no se ha pedido mueve un poco la punta de la mano: se vuelve a llegar desde ahí
    for (let n = 0; n < 6; n++) {
      const r = reach(bones, at, bone, target, chain, p, end)
      if (!limits) return { pose: r.pose, over, free: r.distance, distance: r.distance }
      const e = enforce(bones, limits, r.pose, names), posed = evalPose(bones, e.pose), now = readBone(posed, tip)
      const next = { ...e.pose, [bone]: { ...e.pose[bone], q: writeBone(posed.rest[tip], now.d, before) } }, far = dist(evalPose(bones, next).tail[tail], target)
      free = Math.min(free, r.distance)
      if (far > distance - 1e-6) break
      ;(at = next), (distance = far), (over = e.over.filter((o) => o.what !== "twist"))
      if (far <= r.distance + 1e-6) break
    }
    return { pose: at, over, free, distance }
  }
  // Lejos de la recta del tronco, contando algo menos de lo que lo está el hombro. Si se dice `pole`, se respeta y solo se avisa
  const trunk = index.get(limits?.[bone]?.clear ?? ""), size = Math.max(...bones.map((b) => dist(b.head, b.tail)))
  /** Lo que se separa del tronco, contado en lo que debería: 1 o más, no lo toca. */
  const room = (p: Pose): number => {
    if (trunk === undefined || names.length < 2) return Infinity
    const at = evalPose(bones, p), a = at.head[trunk], u = unit(mix(at.tail[trunk], 1, a, -1)), from = (q: Vec3) => { const v = mix(q, 1, a, -1), k = Math.min(2 * size, Math.max(-size, dot(v, u))); return dist(v, mix(u, k, u, 0)) }
    // Ni el brazo ni el antebrazo atraviesan el cuerpo o el cuello; la mano sí puede acabar tocándolo
    const top = at.head[index.get(names.at(-1)!)!], wide = 0.6 * from(top) || 1e-9, hand = Math.min(wide, 0.6 * from(at.tail[tail])), part = [0.25, 0.5, 0.75]
    return Math.min(from(at.head[tip]) / wide, ...part.map((t) => from(mix(top, 1 - t, at.head[tip], t)) / wide), ...part.map((t) => from(mix(at.head[tip], 1 - t, at.tail[tail], t)) / (wide * (1 - t) + hand * t))) + 1e-9
  }
  /** 2: llega y es una postura posible; 1: llega; 0: ni eso. */
  const rank = (r: { pose: Pose; distance: number; free: number }): number => (r.distance > r.free + 1e-3 * size ? 0 : !given && room(r.pose) < 1 ? 1 : 2), first = solve(pole)
  // Rozarlo no es atravesarlo; y si no llega, lo que hay que decir es eso
  const crosses = (r: { pose: Pose; distance: number; free: number }): boolean => !!limits && rank(r) > 0 && r.distance < 0.02 * size && room(r.pose) < 0.8
  if (!limits || rank(first) === 2) return { ...first, swivel: 0, crosses: crosses(first) }
  let best = first, level = rank(first), swivel = 0
  if (names.length >= 2) {
    const base = evalPose(bones, reach(bones, pose, bone, target, chain, pole, end).pose), top = base.head[index.get(names.at(-1)!)!], mid = base.head[index.get(names.at(-2)!)!]
    const axis = unit(mix(target, 1, top, -1)), arm = mix(mid, 1, top, -1), at = (deg: number): Vec3 => mix(top, 1, qrot(qaxis(axis, deg), arm), 1)
    const attempt = (deg: number): boolean => {
      const r = solve(at(deg)), k = rank(r)
      if (k > level || (k === level && (k === 2 ? Math.abs(deg) < Math.abs(swivel) : k ? room(r.pose) > room(best.pose) + 1e-3 : r.distance < best.distance - 1e-5))) (best = r), (swivel = deg), (level = k)
      return k === 2
    }
    for (let deg = 10; deg <= 180; deg += 10) {
      const a = attempt(deg), b = attempt(-deg)
      if (!a && !b) continue
      // Entre el último que no y el primero que sí, el más cercano a lo pedido
      const sign = a ? 1 : -1
      for (let lo = deg - 10, hi = deg, n = 0; n < 5; n++) { const m = (lo + hi) / 2; if (attempt(sign * m)) hi = m; else lo = m }
      break
    }
  }
  return { ...best, swivel: Math.abs(swivel), crosses: crosses(best) }
}

/** Los límites de una persona o de un animal, por el nombre de los huesos de las plantillas. En grados, con algo de margen. */
export function templateLimits(kind: "biped" | "quadruped", bones: readonly Bone[]): Limits {
  const out: { [bone: string]: Limit } = {}, center = bones.find((b) => b.name === "cadera")?.head[0] ?? 0
  const both = (a: number): readonly [number, number] => [-a, a], front: Vec3 = [0, -1, 0], back: Vec3 = [0, 1, 0]
  const table = (s: number): Record<string, Limit> => kind === "biped"
    ? {
        columna: { cone: 50, twist: both(45) }, pecho: { cone: 45, twist: both(45) }, cuello: { cone: 50, twist: both(50) }, cabeza: { cone: 45, twist: both(50) },
        clavicula: { cone: 35, twist: both(20) }, brazo: { cone: 122, around: [0.5 * s, -0.7, -0.5], twist: both(130) },
        antebrazo: { hinge: front, range: [-5, 152], easy: [[0.35 * s, -0.6, -0.72], [0.4 * s, 0.6, -0.8]], clear: "pecho", twist: both(110) }, mano: { cone: 85, twist: both(40) },
        muslo: { cone: 85, around: [0.25 * s, -0.7, -0.7], twist: both(90) }, pierna: { hinge: back, range: [-4, 158], easy: [[0.1 * s, -0.5, -0.86], [0.1 * s, -1, 0.4]], twist: both(40) }, pie: { cone: 60, twist: both(35) },
      }
    : {
        columna: { cone: 45, twist: both(35) }, pecho: { cone: 45, twist: both(35) }, cuello: { cone: 80, twist: both(60) }, cabeza: { cone: 70, twist: both(60) },
        brazo: { cone: 75, twist: both(40) }, antebrazo: { hinge: front, range: [-15, 140], easy: [[0, 0, -1], back], twist: both(30) }, mano: { cone: 100, twist: both(30) },
        muslo: { cone: 75, twist: both(40) }, pierna: { hinge: back, range: [-10, 140], easy: [[0, 0, -1], front], twist: both(30) }, pie: { cone: 100, twist: both(30) },
      }
  for (const b of bones) {
    const l = table(Math.sign((b.head[0] + b.tail[0]) / 2 - center) || 1)[b.name.replace(/[._-][lr]$/i, "").replace(/\.?\d+$/, "")]
    if (l) out[b.name] = l
  }
  return out
}

/** El límite de un hueso visto en el espejo (para su pareja del otro lado). */
export const mirrorLimit = (l: Limit): Limit => ({
  ...l,
  ...(l.hinge ? { hinge: [-l.hinge[0], l.hinge[1], l.hinge[2]] as Vec3 } : {}),
  ...(l.easy ? { easy: l.easy.map((v) => [-v[0], v[1], v[2]] as Vec3) as unknown as readonly [Vec3, Vec3] } : {}),
  ...(l.around ? { around: [-l.around[0], l.around[1], l.around[2]] as Vec3 } : {}),
  ...(l.twist ? { twist: [-l.twist[1], -l.twist[0]] as const } : {}),
})
