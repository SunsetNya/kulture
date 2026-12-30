// Lo que hace un cuerpo cuando no hace nada. Nadie se queda como una foto: respira, se mece para no caerse, cada pocos segundos cambia el peso de pierna y mueve la
// cabeza porque ha mirado otra cosa. Todo sale de la hora y de quién es: siempre igual para el mismo personaje, y distinto entre dos. Lo que se añade es más cuanto más
// quieto está, y desaparece al echar a andar; los pies, donde estaban.

import { type Vec3, v3 } from "../math/vec.ts"
import { type Pose, evalPose, moveWorld, qaxis, qmul, qrot, rotateWorld } from "./rig.ts"
import { type Plant, folds, posedOf, settle } from "./play.ts"
import type { Build } from "./stance.ts"

const X: Vec3 = [1, 0, 0], Y: Vec3 = [0, 1, 0], Z: Vec3 = [0, 0, 1]
const mj = (x: number): number => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * x * (10 - 15 * x + 6 * x * x))
/** Al azar pero siempre lo mismo: de 0 a 1 para una vez de un personaje. */
export const dice = (who: number, n: number): number => { let h = Math.imul(who ^ Math.imul(n + 1, 0x9e3779b1), 0x85ebca6b); h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35); return ((h ^ (h >>> 16)) >>> 0) / 2 ** 32 }
/** Un vaivén que no se repite, de −1 a 1. `rate`: más o menos cuántas veces por segundo. */
const drift = (who: number, n: number, rate: number, t: number): number => { const a = 2 * Math.PI * dice(who, n), b = 2 * Math.PI * dice(who, n + 50), c = 2 * Math.PI * dice(who, n + 90), w = 2 * Math.PI * rate; return 0.5 * Math.sin(w * t + a) + 0.32 * Math.sin(w * 1.618 * t + b) + 0.18 * Math.sin(w * 2.7 * t + c) }
/** Una cosa y luego otra: cada tantos segundos (de `least` a `most`) un valor nuevo, y se va a él en `takes`. */
function turns(who: number, n: number, t: number, least: number, most: number, takes: number, value: (k: number) => number): number {
  let at = (0.3 + 0.7 * dice(who, n)) * least, k = 0, now = 0
  while (at < t && k < 4000) { const next = value(k), u = mj((t - at) / takes); now += (next - now) * u; at += least + (most - least) * dice(who, n + 7 * ++k + 3) }
  return now
}
/** Cuánto coge de aire, de 0 a 1: entra más deprisa de lo que sale, y para un poco antes de volver a entrar. */
export const breath = (who: number, t: number, every = 4.1): number => { const u = (((t / every + dice(who, 11) + 0.03 * drift(who, 12, 0.05, t)) % 1) + 1) % 1; return u < 0.38 ? mj(u / 0.38) : 1 - mj((u - 0.38) / 0.5) }

/** Lo que se nota cada cosa. `calm`: lo quieto que está el cuerpo entero, de 0 a 1; `stands`: lo de pie que está sobre los dos pies; `eyes`: lo libre que tiene la mirada. */
export type Ease = { readonly calm: number; readonly stands: number; readonly eyes: number; readonly much: number }
/** Una pose con vida. `who`: quién es; `t`: los segundos de la escena. */
export function alive(b: Build, pose: Pose, who: number, t: number, { calm, stands, eyes, much }: Ease): Pose {
  if (!(much > 0)) return pose
  const { rig, body } = b, { bones } = rig, was = posedOf(bones, pose), hip = was.q[was.index.get(body.root)!], back = qmul(hip, [-was.rest[was.index.get(body.root)!][0], -was.rest[was.index.get(body.root)!][1], -was.rest[was.index.get(body.root)!][2], was.rest[was.index.get(body.root)!][3]]), own = (v: Vec3): Vec3 => qrot(back, v)
  let p = pose
  const turnBy = (names: readonly string[], axis: Vec3, deg: number): void => { if (Math.abs(deg) > 1e-4) for (const n of names) p = rotateWorld(evalPose(bones, p), p, n, qaxis(axis, deg / names.length)) }
  const air = breath(who, t) - 0.4, soft = much * (0.35 + 0.65 * calm), rest = much * calm
  // El peso, sobre una pierna u otra: la cadera se corre y cae un poco del lado que descansa, y la espalda lo compensa
  const load = stands * rest, side = load > 0.001 ? turns(who, 200, t, 3.4, 7.5, 1.15, (k) => { const d = dice(who, 300 + k); return (k + (dice(who, 1) < 0.5 ? 1 : 0)) % 2 ? 0.55 + 0.45 * d : -0.55 - 0.45 * d }) : 0
  if (load > 0.001) {
    p = moveWorld(evalPose(bones, p), p, body.root, own([(0.021 * side + 0.004 * drift(who, 20, 0.21, t)) * b.size * load, 0.004 * drift(who, 21, 0.17, t) * b.size * load, -0.0035 * side * side * b.size * load]))
    turnBy([body.root], own(Y), -2.6 * side * load)
    turnBy([body.root], own(Z), 1.6 * side * load)
    turnBy(body.spine, own(Y), 3.1 * side * load)
    turnBy(body.spine, own(Z), -1.2 * side * load)
  }
  // Al coger aire, el pecho sube y se abre, los hombros suben y la cabeza se queda
  turnBy(body.spine, own(X), (-1.5 * air) * soft + 0.7 * drift(who, 30, 0.19, t) * rest)
  turnBy(body.spine, own(Y), 0.6 * drift(who, 31, 0.13, t) * rest)
  for (const [k, a] of body.arms.entries()) {
    const up = bones.find((x) => x.name === a.top)?.parent, collar = up && !body.spine.includes(up) && up !== body.root ? up : null
    if (collar) turnBy([collar], own(Y), -a.side * 1.5 * air * soft)
    turnBy([a.top], own(Y), -a.side * (0.8 * air * soft + 0.5 * drift(who, 40 + k, 0.16, t) * rest))
    turnBy([a.top], own(X), 0.9 * drift(who, 44 + k, 0.14, t) * rest)
    turnBy([a.low], own(X), -1.3 * drift(who, 48 + k, 0.12, t) * rest)
  }
  // Mira a un lado, a otro, vuelve al frente. La cabeza va deprisa y se queda
  const look = eyes * rest, yaw = turns(who, 500, t, 1.6, 4.6, 0.42, (k) => (dice(who, 600 + k) < 0.4 ? 0 : 26 * (dice(who, 700 + k) - 0.5))), pitch = turns(who, 500, t, 1.6, 4.6, 0.42, (k) => 8 * (dice(who, 800 + k) - 0.45))
  turnBy(body.neck, own(Z), yaw * look + 0.8 * drift(who, 60, 0.23, t) * rest - 0.4 * side * load)
  turnBy(body.neck, own(X), 1.1 * air * soft + (pitch * eyes + 0.7 * drift(who, 61, 0.2, t)) * rest)
  turnBy(body.neck, own(Y), -0.5 * side * load + 0.8 * drift(who, 62, 0.11, t) * rest)
  if (load <= 0.001) return p
  const feet = b.legs.map((l): Plant => ({ i: l.i, at: was.head[l.i], q: was.q[l.i], side: folds(rig, was, l.i) }))
  return settle(rig, p, feet).pose
}
/** Lo de pie que está alguien en una pose: la cadera alta y los dos pies en el suelo. */
export function standing(b: Build, pose: Pose): number {
  const at = posedOf(b.rig.bones, pose), rest = posedOf(b.rig.bones, {}), low = (k: 0 | 1): number => at.head[b.legs[k].i][2] - rest.head[b.legs[k].i][2], up = b.legs.reduce((s, l, k) => s + at.head[at.index.get(b.limbs[k].top)!][2] - l.top[2], 0) / 2, ground = Math.max(0, Math.abs(low(0) - low(1)))
  const apart = Math.abs(v3.dist(at.head[b.legs[0].i], at.head[b.legs[1].i]) - v3.dist(rest.head[b.legs[0].i], rest.head[b.legs[1].i]))
  return (1 - mj((-up / b.leg - 0.03) / 0.08)) * (1 - mj((ground / b.size - 0.006) / 0.01)) * (1 - mj((apart / b.size - 0.08) / 0.12))
}
