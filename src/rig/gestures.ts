// Lo que se dice con los brazos y con la cabeza, encima de lo que haga el resto del cuerpo: saludar, aplaudir, hablar con las manos, encogerse de
// hombros, vitorear, asentir, negar, mirar alrededor. Se hacen como si estuviera de pie y solo mandan en esos huesos, así que valen andando o sentado.

import { type Vec3, v3 } from "../math/vec.ts"
import { type Clip, type Key, type Pose, QI, evalPose, qaxis, rotateWorld } from "./rig.ts"
import { branchOf } from "./blend.ts"
import { posedOf } from "./play.ts"
import { type Shape, SHAPES, blendCurl, flattened, handOf, restsOf, shaped, withCurl } from "./fingers.ts"
import { type Build, type Hand, type Stance } from "./stance.ts"
import type { Act } from "./acts.ts"
import { lazily } from "../core/lazy.ts"

const acts = lazily(import.meta.url)<typeof import("./acts.ts")>("./acts.ts")

/** Un gesto. `hands`: qué hacen los brazos (0, el izquierdo). `head`: la cabeza, encima de lo que haga: hacia abajo, a su izquierda y ladeada. `beats`: los golpes (una palmada, una palabra). */
export type Gesture = { readonly long: number; readonly arms: readonly number[]; readonly hands?: (t: number) => readonly Hand[]; readonly head?: (t: number) => readonly [number, number, number]; readonly marks?: readonly number[]; readonly beats?: readonly number[]; /** Cómo lleva los dedos. */ readonly fingers?: Shape }

const TAU = 2 * Math.PI
/** La mano abierta, con los dedos algo separados; y la de quien habla, suelta y medio abierta. */
const OPEN: Shape = { bend: [0.02, 0.04, 0.03, 0.05, 0.08], fan: 6 }, LOOSE: Shape = { bend: [0.12, 0.16, 0.18, 0.22, 0.26] }
/** Números que parecen al azar y son siempre los mismos, de 0 a 1. */
const roll = (n: number, seed: number): number => { const x = Math.sin(n * 127.1 + seed * 311.7) * 43758.5453; return x - Math.floor(x) }
const shoulders = (b: Build): readonly Vec3[] => { const at = posedOf(b.rig.bones, {}); return b.arms.map((a) => at.head[at.index.get(a.top)!]) }

/** Saluda con una mano en alto. */
export function wave(b: Build, k: number, times: number): Gesture {
  const per = 0.5, a = 0.5, T = a + times * per + 0.5
  return { long: T, arms: [k], fingers: OPEN, marks: [a, T - 0.5], head: (t) => [-2 * acts().hump(t / T), 0, 5 * acts().hump(t / T) * (k ? 1 : -1)], hands: (t) => {
    const u = acts().seg(t, 0, a) * (1 - acts().seg(t, T - 0.5, T)), on = acts().seg(t, 0.7 * a, a + 0.1) * (1 - acts().seg(t, T - 0.62, T - 0.4)), x = Math.sin((TAU * (t - a)) / per) * on, lag = Math.sin((TAU * (t - a)) / per - 0.7) * on, side = b.legs[k].side
    const h: Hand = { forward: acts().mix(0, 30, u), out: acts().mix(b.out, 52, u), elbow: acts().mix(11, 138, u), inward: acts().mix(-(b.out - Math.min(0.6 * b.out, 4)), 6 - 21 * x, u), palm: [0, -1, 0.08], fingers: v3.norm([side * Math.tan(((9 + 26 * lag) * Math.PI) / 180), -0.12, 1]), much: acts().seg(t, 0.35 * a, a) * (1 - acts().seg(t, T - 0.5, T - 0.18)) }
    return k ? [{}, h] : [h, {}]
  } }
}
/** Aplaude: las palmas se juntan justo, y se separan. `thick`: lo gordo de media mano. */
export function clap(b: Build, times: number, per: number, thick: number): Gesture {
  const S = shoulders(b), mid = v3.lerp(S[0], S[1], 0.5), a = 0.45, T = a + times * per + 0.35, at: Vec3 = [mid[0], mid[1] - 0.66 * b.arm, mid[2] - 0.42 * b.arm], beats = Array.from({ length: times }, (_, i) => a + i * per)
  return { long: T, arms: [0, 1], fingers: SHAPES.flat, marks: beats, beats, head: (t) => [3 * acts().hump(t / T) + 1.5 * Math.abs(Math.sin((Math.PI * (t - a)) / per)) * acts().seg(t, 0, a), 0, 0], hands: (t) => {
    const u = acts().seg(t, 0, 0.9 * a) * (1 - acts().seg(t, T - 0.4, T)), x = t < a ? 1 : t > beats[times - 1] ? Math.min(1, (t - beats[times - 1]) / (0.5 * per)) : Math.abs(Math.sin((Math.PI * (t - a)) / per)), open = thick + 0.075 * b.size * (t < a ? 1 - acts().mj((t - 0.55 * a) / (0.45 * a)) : x ** 0.8)
    return b.legs.map((l): Hand => ({ to: [at[0] + l.side * open, at[1], at[2] + 0.012 * b.size * x * l.side], palm: [-l.side, 0, 0], fingers: v3.norm([-0.12 * l.side, -0.72, 0.68]), pole: [0.75 * l.side, 0.35, -0.75], much: u }))
  } }
}
/** Habla con las manos. `words`: cuándo empieza cada palabra, si se sabe; si no, a su aire. */
export function talk(b: Build, long: number, words: readonly number[] | null, seed: number): Gesture {
  const S = shoulders(b), H = b.size, beats: number[] = []
  // Un golpe cada poco: en una palabra, si las hay
  for (let t = 0.35, n = 0; t < long - 0.7; n++) { const next = words?.find((w) => w >= t - 0.12); if (words && next === undefined) break; const at = words ? next! : t; if (at > long - 0.6) break; beats.push(at); t = at + 0.42 + 0.45 * roll(n, seed) }
  /** De cada mano, a dónde va en cada golpe: delante del cuerpo, más abierta o más alta según lo que diga. */
  const paths = [0, 1].map((k) => { const side = b.legs[k].side; let last: Vec3 = [S[k][0] + 0.02 * H * side, S[k][1] - 0.2 * H, S[k][2] - 0.17 * H]; return [{ t: 0.05, p: last, up: 0.4 }, ...beats.flatMap((t, n) => { if (roll(n * 2 + k, seed + 3) > 0.78) return []; const big = roll(n, seed + 7), p: Vec3 = [S[k][0] + side * (0.1 * big - 0.02) * H, S[k][1] - (0.19 + 0.07 * roll(n + 9, seed + k)) * H, S[k][2] - (0.18 - 0.115 * roll(n + 5, seed + 2 * k)) * H]; last = p; return [{ t, p, up: 0.2 + 0.8 * roll(n + 3, seed + k) }] })] })
  return { long, arms: [0, 1], fingers: LOOSE, marks: beats, beats, head: (t) => [beats.reduce((s, x, n) => s + (2 + 3 * roll(n, seed + 1)) * acts().hump((t - x + 0.16) / 0.5), 0), acts().along(t, beats.map((x, n) => [x, n ? 14 * (roll(n, seed + 4) - 0.5) : 0] as const).concat([[long - 0.3, 0]]).toSpliced(0, 0, [0, 0])), 5 * Math.sin((TAU * t) / 3.7) * acts().seg(t, 0, 0.6) * (1 - acts().seg(t, long - 0.6, long))], hands: (t) => {
    const u = acts().seg(t, 0, 0.5) * (1 - acts().seg(t, long - 0.55, long))
    return paths.map((list, k): Hand => {
      let p = list[0].p, up = list[0].up
      for (let i = 1; i < list.length; i++) { const x = acts().seg(t, list[i].t - 0.34, list[i].t); p = v3.lerp(p, list[i].p, x); up = acts().mix(up, list[i].up, x); p = v3.add(p, [0, 0, 0.018 * H * acts().hump((t - list[i].t + 0.1) / 0.34) - 0.012 * H * acts().hump((t - list[i].t) / 0.3)]) }
      const side = b.legs[k].side
      return { to: v3.add(p, [0.004 * H * Math.sin(2.1 * t + k), 0, 0.005 * H * Math.sin(2.9 * t + 2 * k)]), palm: v3.norm([-side * (1 - 0.7 * up), -0.15, 0.9 * up - 0.1]), fingers: v3.norm([-0.35 * side, -1, 0.28]), pole: [0.45 * side, 0.45, -0.9], much: u }
    })
  } }
}
/** Se encoge de hombros, con las palmas hacia arriba. */
export function shrug(b: Build): Gesture {
  const T = 1.5, S = shoulders(b)
  return { long: T, arms: [0, 1], fingers: OPEN, head: (t) => { const u = acts().seg(t, 0, 0.35) * (1 - acts().seg(t, 0.95, T)); return [2 * u, 0, 11 * u] }, hands: (t) => { const u = acts().seg(t, 0, 0.42) * (1 - acts().seg(t, 0.9, T)); return b.legs.map((l, k): Hand => ({ to: [S[k][0] + 0.105 * b.size * l.side, S[k][1] - 0.15 * b.size, S[k][2] - 0.17 * b.size], palm: [0.1 * l.side, -0.25, 1], fingers: v3.norm([0.75 * l.side, -0.8, 0.05]), pole: [0.25 * l.side, 0.5, -0.9], much: u })) } }
}
/** Los dos brazos en alto, con botes de los puños. */
export function cheer(b: Build, times: number): Gesture {
  const per = 0.42, a = 0.4, T = a + times * per + 0.5
  return { long: T, arms: [0, 1], fingers: SHAPES.fist, head: (t) => [-12 * acts().hump(t / T), 0, 0], hands: (t) => { const u = acts().seg(t, 0, a) * (1 - acts().seg(t, T - 0.5, T)), x = 0.5 + 0.5 * Math.cos((TAU * (t - a)) / per); return b.legs.map((): Hand => ({ forward: acts().mix(0, 96 + 10 * x, u), out: acts().mix(b.out, 38, u), elbow: acts().mix(11, 48 - 26 * x, u), inward: acts().mix(-(b.out - Math.min(0.6 * b.out, 4)), -14, u) })) } }
}
/** Que sí con la cabeza. */
export const nod = (times: number): Gesture => { const per = 0.44, T = times * per + 0.2; return { long: T, arms: [], head: (t) => { const x = t / per, n = Math.floor(x); return [n < times ? (n ? 11 : 15) * Math.sin(Math.PI * Math.min(1, x - n)) ** 2 : 0, 0, 0] } } }
/** Que no. */
export const shake = (times: number): Gesture => { const per = 0.5, T = times * per + 0.25; return { long: T, arms: [], head: (t) => [2 * acts().hump(t / T), 19 * Math.sin((TAU * t) / per) * acts().seg(t, 0, 0.18) * (1 - acts().seg(t, T - 0.4, T)), 0] } }
/** Mira alrededor: a un lado, al otro y vuelve. El pecho acompaña a la cabeza. */
export const around = (): Gesture => ({ long: 4.2, arms: [], head: (t) => [2 * acts().hump(t / 4.2), acts().along(t, [[0, 0], [0.75, 48], [1.45, 48], [2.55, -52], [3.3, -52], [4.2, 0]]), acts().along(t, [[0, 0], [0.75, 3], [1.45, 3], [2.55, -3], [3.3, -3], [4.2, 0]])] })

/**
 * Lo que hacen los brazos en un gesto, como animación de todo el cuerpo de la que solo valen sus huesos. `rest`: cómo tiene los brazos quien no está de pie
 * (en el regazo, a los lados de la cama): salen de ahí y ahí vuelven, sin pasar por como colgarían.
 */
export function armsClip(b: Build, g: Gesture, rest?: Pose): Clip {
  const home = acts().homeOf(b), soft = Math.min(0.55, 0.3 * g.long), act: Act = { long: g.long, marks: g.marks, at: (t): Stance => ({ hips: [0, 0, 0], feet: home, hands: g.hands!(t) as unknown as readonly [Hand, Hand] }) }, clip = acts().filmed(b, act, rest ? { from: rest, into: soft, to: rest, out: soft } : {}), own = branchOf(b.rig.bones, g.arms.map((k) => b.arms[k].top))
  // Los dedos, con la mano: quien saluda la abre, y al aplaudir van juntos y estirados
  const curls = g.fingers ? g.arms.flatMap((k) => { const a = b.arms[k], hand = a.end ? handOf(b.rig, a.end, b.palms[k]) : null; if (!hand) return []; const rests = restsOf(b.rig), own = shaped(b.rig, rests, hand, g.fingers!); return [g.fingers === SHAPES.flat ? flattened(b.rig, rests, hand, b.palms[k]) : g.fingers === OPEN ? blendCurl(flattened(b.rig, rests, hand, b.palms[k]), own, 0.3) : own] }) : [], much = (t: number): number => acts().seg(t, 0, Math.min(0.35, 0.3 * g.long)) * (1 - acts().seg(t, g.long - Math.min(0.35, 0.3 * g.long), g.long))
  return { ...clip, keys: clip.keys.map(({ pins: _p, ...k }) => ({ ...k, pose: Object.fromEntries(Object.entries(curls.reduce((p: Pose, c) => withCurl(p, c, much(k.t)), k.pose)).filter(([n]) => own.has(n))) })) }
}
/** Lo que hace la cabeza, para sumarlo a lo que ya haga: el cuello la mitad, y a los lados el pecho un poco. */
export function headClip(b: Build, g: Gesture): Clip {
  const { bones } = b.rig, neck = b.body.neck, chest = b.body.spine.at(-1), n = Math.max(3, Math.ceil(g.long * 14)), keys = Array.from({ length: n + 1 }, (_, i): Key => {
    const t = (g.long * i) / n, [down, left, cock] = g.head!(t)
    let pose: Pose = {}
    const turn = (names: readonly string[], axis: Vec3, deg: number): void => { for (const name of names) pose = rotateWorld(evalPose(bones, pose), pose, name, qaxis(axis, deg / names.length)) }
    if (chest) turn([chest], [0, 0, 1], 0.16 * left)
    turn(neck, [0, 0, 1], 0.84 * left)
    turn(neck, [1, 0, 0], down)
    turn(neck, [0, 1, 0], -cock)
    return { t, ease: "flow", pose: Object.fromEntries([...(chest ? [chest] : []), ...neck].map((x) => [x, { q: pose[x]?.q ?? QI }])) }
  })
  return { duration: g.long, loop: false, keys, spare: true }
}
/** Quien espera sentado (o tumbado) tampoco está tieso: respira y mira un poco alrededor. Se suma a la postura que tenga, y se repite. */
export function restClip(b: Build): Clip {
  const { bones } = b.rig, { neck } = b.body, chest = b.body.spine.at(-1), T = 9.2, n = 40, keys = Array.from({ length: n }, (_, i): Key => {
    const t = (T * i) / n, air = Math.sin((3 * TAU * t) / T), look = acts().along(t, [[0, 0], [1.6, 0], [2.6, 13], [4.3, 13], [5.4, -10], [7, -10], [8.2, 0]])
    let pose: Pose = {}
    const turn = (names: readonly string[], axis: Vec3, deg: number): void => { for (const name of names) pose = rotateWorld(evalPose(bones, pose), pose, name, qaxis(axis, deg / names.length)) }
    if (chest) turn([chest], [1, 0, 0], -1.1 * air)
    turn(neck, [0, 0, 1], look)
    turn(neck, [1, 0, 0], 0.8 * air + Math.abs(look) / 7)
    return { t, ease: "flow", pose: Object.fromEntries([...(chest ? [chest] : []), ...neck].map((x) => [x, { q: pose[x]?.q ?? QI }])) }
  })
  return { duration: T, loop: true, keys, spare: true }
}
