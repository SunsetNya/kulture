// Descansar donde no hay silla: sentarse en el suelo y acostarse en una cama o en un sofá. Como en acts.ts, cada cosa es una función del tiempo que da una
// postura. A la cama se sube como sube cualquiera: sentado en el borde, se deja caer de lado mientras gira y levanta las piernas.

import { type Vec3, v3 } from "../math/vec.ts"
import { evalPose } from "./rig.ts"
import { type Build, type Foot, type Hand, type Stance, leanOver, poseOf } from "./stance.ts"
import type { Act, Girth, Held } from "./acts.ts"
import { lazily } from "../core/lazy.ts"

const acts = lazily(import.meta.url)<typeof import("./acts.ts")>("./acts.ts")

const hands2 = (l: readonly Hand[]): readonly [Hand, Hand] => l as unknown as readonly [Hand, Hand]

/** Se sienta en el suelo, con las rodillas en alto y los antebrazos en ellas: se agacha, apoya las manos detrás y se deja caer lo que falta. */
export function sitDown(b: Build, was: Held, g: Girth): Act {
  const T = 1.9 * acts().pulse(b), z0 = b.floor, feet = was.feet, y0 = (feet[0].at[1] + feet[1].at[1]) / 2, low: Vec3 = [0, y0 + 0.5 * b.leg - b.mid[1], z0 + g.thigh + 0.012 * b.size - b.mid[2]], palm = z0 + g.palm, sat = 0.62 * T
  return {
    long: T, touch: sat, marks: [sat],
    at: (t) => {
      const u = acts().seg(t, 0.03 * T, sat), rests = acts().seg(t, 0.55 * T, T), hips: Vec3 = [acts().mix(was.hips[0], 0, u), acts().mix(was.hips[1], low[1], u ** 0.9), acts().mix(was.hips[2], low[2], u)]
      const legs = acts().pair(feet.map((f, k): Foot => ({ ...f, pitch: (f.pitch ?? 0) * (1 - u), knee: v3.norm([0.24 * b.legs[k].side, -1, 0.5]) }))), make = (deg: number): Stance => ({ hips, ...acts().lean(deg), feet: legs, hands: hands2([{ forward: 40 * u }, { forward: 40 * u }]) }), fold = u < 1 ? leanOver(b, make, y0 - 0.02 * b.size, 0, 60) : 46, deg = acts().mix(acts().mix(was.lean, fold, acts().seg(t, 0, 0.22 * T)), 0, rests)
      const s: Stance = { hips, tilt: acts().mix(0.5 * deg, -16, rests), bend: acts().mix(0.5 * deg, 26, rests), down: acts().mix(12 * acts().hump(u), 6, rests), feet: legs, hands: hands2([{}, {}]) }, at = evalPose(b.rig.bones, poseOf(b, s)), x = acts().seg(t, 0.68 * T, 0.98 * T)
      return {
        ...s, hands: hands2(b.legs.map((l, k): Hand => {
          const side = l.side, behind: Vec3 = [0.16 * b.size * side, b.mid[1] + low[1] + 0.2 * b.trunk, palm], n = at.head[at.index.get(b.limbs[k].low)!], knee: Vec3 = [n[0] - 0.02 * b.size * side, n[1] - 0.05 * b.size, n[2] + g.knee + 0.01 * b.size]
          return { forward: 30 * acts().hump(t / sat), elbow: 11 + 30 * acts().hump(t / sat), to: v3.add(v3.lerp(behind, knee, x), [0.06 * b.size * side * acts().hump(x), 0, 0.05 * b.size * acts().hump(x)]), palm: [0, 0, -1], fingers: v3.norm([side * Math.sin(1.9 + 1.24 * x), Math.cos(1.9 + 1.24 * x), -0.2 * x]), much: acts().seg(t, 0.06 * T, 0.96 * sat), pole: v3.lerp([0.6 * side, 0.8, 0.3], [0.9 * side, 0.4, -0.3], x) }
        })),
      }
    },
  }
}

/**
 * Sentado en el borde, se acuesta: la cabeza hacia `head` (1, a su izquierda; −1, a su derecha). `z`: a qué altura está el colchón; `deep`, lo que se
 * echa hacia dentro la cadera para quedar en medio.
 */
export function recline(b: Build, was: Held, g: Girth, z: number, head: 1 | -1, deep: number): Act {
  const T = 2.7 * acts().pulse(b), flat: Vec3 = [was.hips[0], was.hips[1] + deep, z + g.back - b.mid[2]], ankle = z + g.heel, palm = z + g.palm + 0.006 * b.size, H: Vec3 = v3.add(b.mid, flat), a = 0.14 * T, up = 0.62 * T
  return {
    long: T, marks: [a, up, T],
    at: (t) => {
      // Primero el cuerpo se inclina hacia la almohada y se apoya en una mano; a la vez suben las piernas, y al final se estiran y queda boca arriba
      const lay = acts().seg(t, 0.06 * T, 0.8 * T), swing = acts().seg(t, 0.12 * T, 0.78 * T), flatOut = acts().seg(t, 0.55 * T, T), hips: Vec3 = [flat[0], acts().mix(was.hips[1], flat[1], lay), acts().mix(was.hips[2], flat[2], lay) + 0.015 * b.size * acts().hump(lay)]
      const legs = acts().pair(b.legs.map((l, k): Foot => {
        const x = acts().seg(t, 0.12 * T + (l.side * head > 0 ? 0.05 * T : 0), 0.74 * T + (l.side * head > 0 ? 0.06 * T : 0)), f = was.feet[k], end: Vec3 = [H[0] - head * 0.985 * b.leg, H[1] - l.ankle[0] * 1.05 * head, ankle]
        if (x <= 0) return f
        // Las rodillas dobladas mientras sube: el pie gira alrededor de la cadera, no en línea recta por dentro del colchón, y se posa desde arriba
        const from = v3.sub(f.at, H), to = v3.sub(end, H), ang0 = Math.atan2(from[1], from[0]), ang1 = Math.atan2(to[1], to[0]), turn = Math.atan2(Math.sin(ang1 - ang0), Math.cos(ang1 - ang0)), go = acts().seg(x, 0, 0.86), r = acts().mix(Math.hypot(from[0], from[1]), Math.hypot(to[0], to[1]), go) - 0.22 * b.leg * acts().hump(go), q = ang0 + turn * go, high = acts().mix(f.at[2], ankle + 0.03 * b.size, acts().seg(x, 0, 0.55)) + 0.1 * b.size * acts().hump(x) - 0.03 * b.size * acts().seg(x, 0.78, 1)
        return { at: [H[0] + r * Math.cos(q), H[1] + r * Math.sin(q), high], flex: 14 * x, knee: v3.norm(v3.lerp([0.12 * l.side, -1, 0.3], [-0.2 * head, -0.1 * l.side * head, 1], acts().seg(x, 0, 0.6))) }
      }))
      return {
        hips, yaw: -90 * head * swing, tilt: acts().mix(acts().mix(0.55 * was.lean, -52, lay), -90, flatOut), bend: acts().mix(0.45 * was.lean, 12 * acts().hump(flatOut), lay), roll: -14 * head * acts().hump(lay), down: acts().mix(acts().mix(4, -36, lay), -90, flatOut), feet: legs,
        hands: hands2(b.legs.map((l): Hand => {
          // Las dos en el colchón, a los lados de la cadera, y giran con ella; la del lado de la almohada se abre para aguantar el peso
          const near = l.side === head, deg = (-90 * head * swing * Math.PI) / 180, c = Math.cos(deg), q = Math.sin(deg), x = (0.17 + (near ? 0.13 * acts().hump(Math.min(1, t / (0.8 * T))) : 0)) * b.size * l.side, y = acts().mix(0.03 * b.size, 0.05 * b.size, acts().seg(t, 0.45 * T, T)) + 0.16 * b.size * acts().hump(lay), way: Vec3 = v3.lerp([0.5 * l.side, near ? 0.2 : -0.8, 0], [0.1 * l.side, -1, 0], acts().seg(t, 0.4 * T, 0.9 * T))
          const turn = (v: Vec3): Vec3 => [v[0] * c - v[1] * q, v[0] * q + v[1] * c, v[2]]
          return { forward: 90 * lay, turn: -90 * head * swing, to: v3.add([b.mid[0] + hips[0], b.mid[1] + hips[1], palm], turn([x, y, 0])), palm: [0, 0, -1], fingers: v3.norm(turn(way)), much: acts().seg(t, 0.02 * T, 0.22 * T), pole: v3.norm(turn([0.7 * l.side, 0.7 * (1 - flatOut), 0.4])) }
        })),
      }
    },
  }
}
