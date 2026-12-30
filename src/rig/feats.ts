// Más cosas que sabe hacer un cuerpo: tumbarse, caerse, gatear, trepar a algo alto, bailar y esperar. Como en acts.ts, cada una es una función
// del tiempo que da una postura. Lo que avanza el cuerpo entero (`go`) se le quita a la postura: así lo que apoya en el suelo no se mueve.

import { type Vec3, v3 } from "../math/vec.ts"
import { covered } from "../core/motion.ts"
import { evalPose } from "./rig.ts"
import { posedOf } from "./play.ts"
import { DANCES } from "./does.ts"
import { type Build, type Foot, type Hand, type Stance, balanced, leanOver, poseOf } from "./stance.ts"
import type { Act, Girth, Go, Held } from "./acts.ts"
import { lazily } from "../core/lazy.ts"

const acts = lazily(import.meta.url)<typeof import("./acts.ts")>("./acts.ts")

const both = (h: Hand): readonly [Hand, Hand] => [h, h], hands2 = (l: readonly Hand[]): readonly [Hand, Hand] => l as unknown as readonly [Hand, Hand]
/** Una postura vista desde un cuerpo que ya ha avanzado `d`. */
function less(s: Stance, d: Vec3): Stance {
  const off = (p: Vec3): Vec3 => v3.sub(p, d)
  return { ...s, hips: off(s.hips), feet: acts().pair(s.feet.map((f) => ({ ...f, at: off(f.at) }))), hands: hands2(s.hands.map((h) => (h.to ? { ...h, to: off(h.to) } : h))) }
}
/** Lo que lleva avanzado a los `t` segundos quien va a esas velocidades. */
const gone = (go: Go, t: number): Vec3 => (t <= go.from ? [0, 0, 0] : t >= go.to ? go.by : v3.scale(go.by, covered(go.speeds, ((t - go.from) / (go.to - go.from)) * go.speeds.at(-1)![0]) / covered(go.speeds, Infinity)))
/** Arranca y frena en esos segundos y en medio va siempre igual. */
const cruise = (long: number, soft: number): Go["speeds"] => [[0, 0], [soft, 1], [long - soft, 1], [long, 0]]
/** El codo, hacia atrás y afuera, apoyado en el suelo. */
const elbowOut = (side: number): Vec3 => [0.7 * side, 0.7, 0.2]

// ------------------------------------------------------------------ al suelo

/** Tumbado boca arriba: se agacha, se sienta en el suelo con una mano detrás, se deja caer hacia atrás y estira las piernas. `z`: a qué altura está lo que lo sostiene. */
export function lie(b: Build, was: Held, g: Girth): Act {
  const T = 3.5 * acts().pulse(b), z0 = b.floor, feet = was.feet, y0 = (feet[0].at[1] + feet[1].at[1]) / 2, low: Vec3 = [0, 0.62 * b.leg, z0 + g.thigh + 0.015 * b.size - b.mid[2]], flat: Vec3 = [0, low[1], z0 + g.back - b.mid[2]], sat = 0.42 * T, back = 0.8 * T, ankle = z0 + g.heel, palm = z0 + g.palm
  const long = (k: number): Vec3 => [b.legs[k].ankle[0] * 1.15, b.mid[1] + flat[1] - 0.985 * b.leg, ankle], shoulder = b.mid[1] + flat[1] + 0.9 * b.trunk
  return {
    long: T, touch: sat, marks: [sat, 0.5 * T, 0.6 * T, 0.88 * T, T],
    at: (t) => {
      const u = acts().seg(t, 0.03 * T, sat), v = acts().seg(t, 0.38 * T, back), down = acts().seg(t, 0.36 * T, back), out = [acts().seg(t, 0.5 * T, 0.88 * T), acts().seg(t, 0.6 * T, 0.98 * T)]
      const hips: Vec3 = [0, acts().mix(was.hips[1], low[1], u ** 0.9), acts().mix(acts().mix(was.hips[2], low[2], u), flat[2], v)], legs = acts().pair(feet.map((f, k): Foot => (out[k] <= 0 ? { ...f, knee: [0.2 * b.legs[k].side, -1, 0.5] } : { at: v3.add(v3.lerp(f.at, long(k), out[k]), [0, 0, 0.05 * b.size * acts().hump(out[k])]), flex: 14 * out[k], knee: v3.norm([0.15 * b.legs[k].side, -0.5, 1]) })))
      const make = (deg: number): Stance => ({ hips, ...acts().lean(deg), feet: legs, hands: both({ forward: 40 * u }) }), fold = u < 1 ? leanOver(b, make, y0 - 0.02 * b.size, 0, 62) : 48, deg = acts().mix(acts().mix(0, fold, acts().seg(t, 0, 0.2 * T)), -90, down)
      return {
        hips, tilt: acts().mix(0.5 * deg, -90, down), bend: acts().mix(0.5 * deg, 14 * acts().hump(down), down > 0 ? 1 : 0) * (down >= 1 ? 0 : 1), down: acts().mix(12 * acts().hump(u), -90, acts().seg(t, 0.46 * T, back)), feet: legs,
        hands: hands2(b.legs.map((l, k): Hand => {
          // Una mano por delante mientras baja; las dos detrás para dejarse caer; y al final, a los lados
          const side = l.side, behind: Vec3 = [0.17 * b.size * side, b.mid[1] + low[1] + 0.3 * b.trunk, palm], beside: Vec3 = [0.17 * b.size * side, shoulder - 0.95 * b.arm, palm], x = acts().seg(t, 0.55 * T, 0.95 * T)
          return { forward: 58 * acts().hump(t / (0.66 * T)), elbow: 11 + 46 * acts().hump(t / (0.66 * T)), to: v3.add(v3.lerp(behind, beside, x), [0.03 * b.size * side * acts().hump(x), 0, 0.075 * b.size * acts().hump(x)]), palm: [0, 0, -1], fingers: [side * Math.sin(1.9 + 1.15 * x), Math.cos(1.9 + 1.15 * x), 0], much: acts().seg(t, 0.17 * T, 0.42 * T), pole: v3.lerp([0.6 * side, 0.8, 0.3], [0.8 * side, 0, 0.4], x) }
        })),
      }
    },
  }
}
/** A cuatro patas, en el sitio: las manos y las rodillas donde quedan, vistas desde los pies. */
function fours(b: Build, g: Girth): { pose: (d: number) => Stance; hands: readonly Vec3[]; knees: number; hips: Vec3; tilt: number } {
  const z0 = b.floor, toes = acts().toeHigh(b, 40, g), home = acts().homeOf(b), knees = home[0].at[1] - Math.sqrt(b.shin * b.shin - (toes - z0 - g.knee) ** 2), hips: Vec3 = [0, knees - b.mid[1] + 0.02 * b.leg, z0 + g.knee + 0.99 * b.thigh - b.mid[2]], palm = z0 + g.palm + 0.004 * b.size
  const base = (tilt: number): Stance => ({ hips, tilt, bend: 4, down: 40, feet: acts().pair(home.map((f, k): Foot => ({ at: [f.at[0], f.at[1], toes], flex: 40, knee: [0.05 * b.legs[k].side, -0.35, -1] }))), hands: both({}) })
  // El tronco, lo que haga falta para que a los brazos casi estirados les toque el suelo
  const shoulder = (tilt: number): Vec3 => { const at = evalPose(b.rig.bones, poseOf(b, base(tilt))); return at.head[at.index.get(b.arms[0]?.top ?? b.body.neck[0])!] }, wants = palm + 0.93 * b.arm + 0.03 * b.size
  let lo = 40, hi = 100
  for (let n = 0; n < 9; n++) { const m = (lo + hi) / 2; if (shoulder(m)[2] > wants) lo = m; else hi = m }
  const tilt = (lo + hi) / 2, S = shoulder(tilt), hands = b.legs.map((l): Vec3 => [1.05 * Math.abs(S[0]) * l.side, S[1] - 0.035 * b.size, palm])
  return { pose: () => ({ ...base(tilt), hands: hands2(hands.map((to, k): Hand => ({ to, palm: [0, 0, -1], fingers: [0.1 * b.legs[k].side, -1, 0], pole: elbowOut(b.legs[k].side), down: true }))) }), hands, knees, hips, tilt }
}
/** Se pone a cuatro patas: se agacha, apoya las manos delante y baja las rodillas, con las punteras donde estaban. */
export function getDown(b: Build, was: Held, g: Girth): Act {
  const T = 1.75 * acts().pulse(b), f = fours(b, g), end = f.pose(0), low: Vec3 = [0, 0.12 * b.leg, -0.5 * b.leg], y0 = was.feet[0].at[1], a = 0.44 * T
  return {
    long: T, touch: a, marks: [a, 0.9 * T],
    at: (t) => {
      const u = acts().seg(t, 0.02 * T, 0.5 * T), v = acts().seg(t, 0.4 * T, 0.95 * T), hips = v3.lerp(v3.lerp(was.hips, low, u), f.hips, v), heel = acts().seg(t, 0.25 * T, 0.62 * T)
      const feet = acts().pair(was.feet.map((p, k): Foot => (v <= 0 ? { ...p, pitch: -38 * heel, knee: v3.norm([0.3 * b.legs[k].side, -1, 0.1]) } : { at: v3.lerp([p.at[0], p.at[1], p.at[2] + (end.feet[k].at[2] - p.at[2]) * heel], end.feet[k].at, v), flex: acts().mix(18, 40, v), knee: v3.norm(v3.lerp([0.3 * b.legs[k].side, -1, 0.1], end.feet[k].knee!, v)) })))
      const make = (deg: number): Stance => ({ hips, ...acts().lean(deg), feet, hands: both({ forward: 60 * u }) }), deg = acts().mix(v < 1 ? leanOver(b, make, y0 - 0.05 * b.size, 0, 70) : 0, f.tilt, acts().seg(t, 0.2 * T, 0.6 * T))
      return { hips, tilt: acts().mix(0.6 * deg, f.tilt, v), bend: acts().mix(0.4 * deg, 4, v), down: acts().mix(25 * u, 40, v), feet, hands: hands2(end.hands.map((h) => ({ ...h, forward: 60 * u, much: acts().seg(t, 0.1 * T, a), down: t >= a - 1e-6 }))) }
    },
  }
}
/** Gatea `far` metros hacia delante: la mano y la rodilla de lados contrarios, a la vez; las otras dos no se mueven mientras. */
export function crawl(b: Build, far: number, g: Girth): Act {
  const f = fours(b, g), end = f.pose(0), stride = 0.42 * b.thigh, beat = 0.46 * acts().pulse(b), n = Math.max(2, Math.ceil(far / stride)), T = (n + 1) * beat, go: Go = { from: 0, to: n * beat, by: [0, -far, 0], speeds: cruise(n * beat, Math.min(beat, (n * beat) / 3)) }, d = (t: number): number => -gone(go, t)[1]
  // Cada pareja, por dónde va apoyando: siempre medio paso por delante del cuerpo
  const spots = [0, 1].map((q) => { const l: { t: number; to: number }[] = []; let at = 0; for (let i = q; i <= n; i += 2) { const to = Math.min(far, d((i + 1) * beat) + stride / 2); if (to > at + 1e-6) l.push({ t: i * beat, to }), (at = to) } return l }), where = (q: number, t: number): { at: number; up: number; down: boolean } => { let from = 0; for (const s of spots[q]) { if (t < s.t) break; const x = (t - s.t) / beat; if (x < 1) return { at: acts().mix(from, s.to, acts().mj(x)), up: acts().hump(x), down: x <= 0 }; from = s.to } return { at: from, up: 0, down: true } }
  return {
    long: T, go: [go], paws: true, marks: Array.from({ length: n + 1 }, (_, i) => i * beat),
    at: (t) => {
      const on = [where(0, t), where(1, t)], sway = Math.sin((Math.PI * t) / beat) * Math.min(1, t / beat, (T - t) / beat), body = d(t)
      // La pareja 0: la mano derecha y la rodilla izquierda
      return {
        ...end, hips: v3.add(end.hips, [0.012 * b.size * sway, 0, 0.006 * b.size * Math.abs(sway)]), yaw: 5 * sway, roll: 3 * sway, twist: -7 * sway, turn: 3 * sway,
        feet: acts().pair(end.feet.map((p, k): Foot => { const w = on[k === 0 ? 0 : 1]; return { ...p, at: [p.at[0], p.at[1] - w.at + body, p.at[2] + 0.012 * b.size * w.up], down: w.down } })),
        hands: hands2(end.hands.map((h, k): Hand => { const w = on[k === 1 ? 0 : 1]; return { ...h, to: [h.to![0], h.to![1] - w.at + body, h.to![2] + 0.045 * b.size * w.up], down: w.down } })),
      }
    },
  }
}
/** Boca abajo en el suelo. */
function prone(b: Build, g: Girth): Stance {
  // Con las rodillas donde las tendría a cuatro patas: así de una cosa a la otra no se arrastra
  const z0 = b.floor, knees = fours(b, g).knees, y = knees - Math.sqrt(b.thigh ** 2 - (g.belly - g.knee) ** 2) - b.mid[1], hips: Vec3 = [0, y, z0 + g.belly - b.mid[2]], S = b.mid[1] + y - 0.86 * b.trunk, toes = acts().toeHigh(b, 72, g)
  return { hips, tilt: 88, bend: 0, down: 88, turn: 62, feet: acts().pair(b.legs.map((l): Foot => ({ at: [l.ankle[0] * 1.2, knees + Math.sqrt(b.shin ** 2 - (toes - z0 - g.knee) ** 2), toes], flex: 72, knee: [0.05 * l.side, 0, -1] }))), hands: hands2(b.legs.map((l): Hand => ({ to: [0.19 * b.size * l.side, S - 0.02 * b.size, z0 + g.palm], palm: [0, 0, -1], fingers: [-0.1 * l.side, -1, 0], pole: [0.9 * l.side, 0.5, 0.15] }))) }
}
/** Se cae hacia delante: tropieza, el cuerpo gira sobre las punteras cada vez más deprisa, para el golpe con las manos y acaba boca abajo. `g`: la gravedad, en su espacio. */
export function fallAhead(b: Build, was: Held, girth: Girth, g: number): Act {
  // Una vara que se cae alrededor de su pie: θ'' = 3g/2L · sen θ
  const angles: number[] = [0.03], dt = 1 / 240
  for (let w = 0.55, a = 0.03; a < 1.36 && angles.length < 2000; ) { w += ((1.5 * g) / (1.05 * b.size)) * Math.sin(a) * dt; a += w * dt; angles.push(a) }
  const start = 0.24 * acts().pulse(b), air = angles.length * dt, hit = start + air, T = hit + 0.75, end = prone(b, girth), toe = b.legs[0].ankle[1] - 0.7 * v3.dist(b.legs[0].ankle, posedOf(b.rig.bones, {}).tail[b.legs[0].i])
  return {
    long: T, touch: hit, marks: [start, hit],
    at: (t) => {
      const a = t <= start ? 0.03 * acts().mj(t / start) : angles[Math.min(angles.length - 1, Math.floor((t - start) / dt))], deg = (a * 180) / Math.PI, lands = acts().seg(t, hit - 0.1, hit + 0.42), buckle = 0.05 * b.leg * acts().hump(Math.min(1, (t - start) / air)), up = Math.min(1, deg / 62)
      const r = b.mid[2] - b.floor - buckle, hips: Vec3 = [0, toe - b.mid[1] + (b.mid[1] - toe) * Math.cos(a) - r * Math.sin(a), b.floor + r * Math.cos(a) + (b.mid[1] - toe) * Math.sin(a) - b.mid[2]], bounce = -0.012 * b.size * Math.exp(-9 * Math.max(0, t - hit)) * Math.sin(22 * Math.max(0, t - hit))
      const at = evalPose(b.rig.bones, poseOf(b, { hips, tilt: 0.85 * deg, bend: 0.15 * deg, feet: was.feet, hands: both({}) })), S = at.head[at.index.get(b.arms[0]?.top ?? b.body.neck[0])!]
      // Las manos salen por delante, hacia donde va a dar el suelo
      return {
        hips: v3.add(v3.lerp(hips, end.hips, lands), [0, 0, bounce]), tilt: acts().mix(0.85 * deg, 88, lands), bend: acts().mix(0.15 * deg + 10 * acts().hump(up), 0, lands), down: acts().mix(-12 * up, 88, acts().seg(t, hit, hit + 0.5)), turn: 62 * acts().seg(t, hit, hit + 0.5),
        feet: acts().pair(was.feet.map((f, k): Foot => { const roll: Foot = { ...f, pitch: -Math.min(66, 0.95 * deg) }; if (lands <= 0) return roll; const e = end.feet[k]; return { at: v3.lerp([f.at[0], f.at[1] - 0.04 * b.size, f.at[2] + 0.06 * b.size], e.at, lands), flex: acts().mix(24, e.flex!, lands), knee: v3.norm(v3.lerp([0, -0.4, -1], e.knee!, lands)) } })),
        hands: hands2(b.legs.map((l, k): Hand => ({ forward: 70 * up, to: v3.lerp([0.16 * b.size * l.side, S[1] - 0.32 * b.arm, Math.max(b.floor + girth.palm + 0.015 * b.size, S[2] - 0.93 * b.arm)], end.hands[k].to!, lands), palm: v3.norm([0, -0.3 * (1 - lands), -1]), fingers: v3.norm([-0.1 * l.side, -1, 0.35 * (1 - lands)]), pole: v3.lerp([0.7 * l.side, 0.5, 0.2], end.hands[k].pole!, lands), much: acts().seg(t, start * 0.6, start + 0.6 * air) }))),
      }
    },
  }
}
/** De pie desde boca abajo: empuja con las manos, se pone a cuatro patas, lleva los pies debajo y sube. */
export function pushUp(b: Build, was: Held, g: Girth): Act {
  const T = 1.05 * acts().pulse(b), lay = prone(b, g), f = fours(b, g), end = f.pose(0)
  return {
    long: T, marks: [0.3 * T],
    at: (t) => {
      const u = acts().seg(t, 0.12 * T, T), w = acts().seg(t, 0, 0.3 * T)
      // Sube girando sobre las rodillas, que no se mueven
      const a = acts().mix(Math.asin(Math.min(1, (f.knees - b.mid[1] - lay.hips[1]) / b.thigh)), Math.asin(Math.max(-1, (f.knees - b.mid[1] - end.hips[1]) / b.thigh)), u), hips: Vec3 = [0, f.knees - b.mid[1] - b.thigh * Math.sin(a), acts().mix(lay.hips[2] + b.mid[2] - b.floor - g.knee - b.thigh * Math.cos(Math.asin(Math.min(1, (f.knees - b.mid[1] - lay.hips[1]) / b.thigh))), 0, acts().seg(u, 0, 0.3)) + b.floor + g.knee + 0.995 * b.thigh * Math.cos(a) - b.mid[2]]
      return { hips, tilt: acts().mix(88, f.tilt, u), bend: acts().mix(-12 * acts().hump(u), 4, u), down: acts().mix(88, 40, w), turn: acts().mix(62, 0, w), feet: acts().pair(lay.feet.map((p, k): Foot => ({ at: [acts().mix(p.at[0], end.feet[k].at[0], u), acts().mix(p.at[1], end.feet[k].at[1], u), acts().toeHigh(b, acts().mix(p.flex!, 40, u), g)], flex: acts().mix(p.flex!, 40, u), knee: v3.norm(v3.lerp(p.knee!, end.feet[k].knee!, u)) }))), hands: hands2(lay.hands.map((h, k): Hand => ({ ...h, to: v3.add(v3.lerp(h.to!, end.hands[k].to!, acts().seg(t, 0.25 * T, 0.9 * T)), [0, 0, 0.012 * b.size * acts().hump((t - 0.25 * T) / (0.65 * T))]), pole: v3.lerp(h.pole!, end.hands[k].pole!, u) }))) }
    },
  }
}
/** Lo mismo al revés: quien sabe tumbarse sabe levantarse. */
export const backwards = (a: Act, fast = 1): Act => ({ long: a.long / fast, marks: (a.marks ?? []).map((t) => (a.long - t) / fast), at: (t) => a.at(a.long - t * fast) })

// ------------------------------------------------------------------ trepar

/** Sube a algo alto que tiene delante: `high`, su altura; `edge`, lo que hay de los pies al borde. Hasta la cadera, de un paso grande; más alto, con las manos, un impulso y una rodilla arriba. */
export function climb(b: Build, was: Held, high: number, edge: number, g: Girth): Act {
  const p = acts().pulse(b), top = b.floor + high, foot = 0.1 * b.size, by: Vec3 = [0, -(edge + 0.15 * b.size), high], land = acts().pair(b.legs.map((l): Foot => ({ at: v3.add(l.ankle, by), down: true }))), arms = b.arms.length === 2
  if (high < 0.34 * b.size) {
    const T = 2 * p, go: Go = { from: 0.2 * T, to: 0.92 * T, by, speeds: cruise(1, 0.4) }
    return {
      long: T, go: [go], marks: [0.05 * T, 0.42 * T, 0.44 * T, 0.84 * T],
      at: (t) => {
        // El pie de delante arriba, el peso encima, y el otro detrás
        const a = acts().steps(b, was.feet[0], land[0], t, 0.05 * T, 0.42 * T), c = acts().steps(b, was.feet[1], land[1], t, 0.44 * T, 0.84 * T), over = (f: Foot, x: number): Foot => (x > 0 && x < 1 ? { ...f, at: [f.at[0], acts().mix(was.feet[0].at[1], land[0].at[1], acts().seg(x, 0.4, 1)) + 0.03 * b.size * acts().hump(x / 0.7), acts().mix(was.feet[0].at[2], land[0].at[2], acts().seg(x, 0, 0.6))] } : f), feet = acts().pair([over(a, (t / T - 0.05) / 0.37), over(c, (t / T - 0.44) / 0.4)])
        const u = acts().seg(t, 0.24 * T, 0.78 * T), y = acts().mix((was.feet[1].at[1]) - 0.03 * b.size, land[0].at[1] - 0.03 * b.size, acts().seg(t, 0.28 * T, 0.7 * T)), hips: Vec3 = [0, acts().mix(0, by[1], acts().seg(t, 0.12 * T, 0.8 * T)), acts().mix(0, by[2], u) - 0.03 * b.size * acts().hump(t / (0.35 * T))], deg = 34 * acts().hump((t / T - 0.1) / 0.75)
        return less({ ...balanced(b, { hips, ...acts().lean(deg), down: 18 * acts().hump(t / T), feet, hands: both({ forward: 34 * acts().hump(t / T), elbow: 16 + 30 * acts().hump(t / T) }) }, [null, y]) }, gone(go, t))
      },
    }
  }
  const T = 3.3 * p, go: Go = { from: 0.24 * T, to: 0.95 * T, by, speeds: cruise(1, 0.4) }, grip = b.legs.map((l): Vec3 => [0.15 * b.size * l.side, was.feet[0].at[1] - edge - 0.05 * b.size, top + g.palm]), knee: Vec3 = [0, by[1] + 0.02 * b.size, high - b.leg + b.thigh + g.knee + 0.09 * b.size]
  const mid = Math.max(-0.1 * b.leg, high - 0.5 * b.leg)
  return {
    long: T, go: [go], marks: [0.18 * T, 0.24 * T, 0.34 * T, 0.66 * T, 0.68 * T, 0.9 * T],
    at: (t) => {
      const x = t / T, dip = 0.2 * b.leg * acts().hump((x - 0.08) / 0.24), press = acts().seg(x, 0.24, 0.46), over = acts().seg(x, 0.42, 0.64), up = acts().seg(x, 0.62, 0.97)
      // La cadera sube pegada al borde, pasa por encima y se pone de pie
      const hips: Vec3 = [0, acts().along(x, [[0, 0], [0.2, 0.06 * b.size], [0.4, 0.03 * b.size], [0.6, by[1] + 0.17 * b.size], [0.76, by[1] + 0.06 * b.size], [0.97, by[1]]]), acts().mix(acts().mix(-dip, mid, press), knee[2], over) + (by[2] - knee[2]) * up], deg = acts().along(x, [[0, 0], [0.2, 26], [0.42, 68], [0.62, 64], [0.97, 0]])
      // Mientras se apoya en las manos, los hombros no suben más de lo que dan los brazos
      const at = evalPose(b.rig.bones, poseOf(b, { hips, ...acts().lean(deg), feet: was.feet.map((f) => ({ ...f, at: v3.add(f.at, [0, 0, Math.max(0, hips[2])]), loose: true })) as unknown as [Foot, Foot], hands: both({}) })), S = arms ? at.head[at.index.get(b.arms[0].top)!] : null, over2 = S ? S[2] - top - g.palm - 0.03 * b.size - Math.sqrt(Math.max(0, (0.97 * b.arm) ** 2 - (S[1] - grip[0][1]) ** 2)) : 0
      if (over2 > 0) hips[2] -= over2 * acts().seg(x, 0.2, 0.34) * (1 - acts().seg(x, 0.62, 0.84))
      // Una pierna colgando no se estira del todo: va detrás del cuerpo con la rodilla algo doblada
      const near = (k: number, p: Vec3): Vec3 => { const H: Vec3 = [b.legs[k].ankle[0], b.mid[1] + hips[1], b.mid[2] + hips[2]], d = v3.dist(H, p), free = 0.82 * b.leg, more = 0.13 * b.leg; return d <= free ? p : v3.add(H, v3.scale(v3.sub(p, H), (free + more * (1 - Math.exp((free - d) / more))) / d)) }
      const swing = (k: number, a: number, c: number): Foot => { const y = (x - a) / (c - a), f = was.feet[k], off = Math.max(0, hips[2] - 0.02 * b.leg), wide = 1.5 * acts().seg(x, a - 0.09, a + 0.45 * (c - a)) * (1 - acts().seg(x, c - 0.06, c + 0.14)), knee = v3.norm([wide * b.legs[k].side, -1, 0.1]); if (y >= 1) return { ...land[k], knee }; if (y <= 0) { const h = acts().seg(x, 0.22, 0.32); return h <= 0 ? { ...f, pitch: -40 * acts().seg(x, 0.2, 0.25) } : { at: v3.lerp(f.at, near(k, [f.at[0], f.at[1] + 0.07 * b.size, f.at[2] + 0.05 * b.size + off]), h), pitch: -48, loose: true, limp: acts().seg(x, 0.26, 0.34), knee } } const z = acts().seg(y, 0, 0.5), w = acts().seg(y, 0.3, 1), z0 = f.at[2] + 0.05 * b.size + off; return { at: near(k, [f.at[0], acts().mix(f.at[1] + 0.07 * b.size, land[k].at[1], w), acts().mix(z0, land[k].at[2] + 0.05 * b.size, z) - 0.05 * b.size * acts().seg(y, 0.75, 1)]), pitch: acts().mix(-48, 0, w), loose: true, limp: 1 - acts().seg(y, 0.62, 1), knee } }
      const feet = acts().pair([swing(0, 0.33, 0.66), swing(1, 0.58, 0.9)]), hold = acts().seg(x, 0.02, 0.18) * (1 - acts().seg(x, 0.66, 0.84)), above = (0.13 + Math.max(0, high / b.size - 0.5)) * b.size * acts().hump(hold)
      return less({ hips, ...acts().lean(deg), down: acts().along(x, [[0, 0], [0.1, 24], [0.5, 34], [0.97, 0]]), feet, hands: arms ? hands2(grip.map((to, k): Hand => ({ forward: 30 * acts().hump(x), elbow: 11 + 60 * acts().hump(x / 0.3), to: v3.add(to, [0, 0.7 * above, above]), palm: [0, 0, -1], fingers: [-0.25 * b.legs[k].side, -1, 0], pole: [0.8 * b.legs[k].side, 0.7, 0.5], much: hold, down: x >= 0.18 && x <= 0.66 }))) : both({}) }, gone(go, t))
    },
  }
}

// ------------------------------------------------------------------ bailar y esperar

/** Ocho tiempos de baile que se repiten. `step`: a un lado y al otro, con los brazos; `twist`: gira la cadera y las rodillas sobre las puntas; `bounce`: botes con los brazos arriba. */
export function dance(b: Build, style: (typeof DANCES)[number], bpm: number): Act {
  const B = 60 / bpm, T = 8 * B, home = acts().homeOf(b), tau = 2 * Math.PI, dips = (t: number): number => 0.5 + 0.5 * Math.cos((tau * t) / B)
  if (style === "twist") return {
    long: T, loop: true,
    at: (t) => {
      const s = Math.sin((Math.PI * t) / B), low = 0.16 + 0.07 * Math.sin((tau * t) / T), side = 0.35 * Math.sin((tau * t) / (4 * B))
      return balanced(b, { hips: [0, 0, -low * b.leg - 0.012 * b.size * dips(t)], yaw: 24 * s, ...acts().lean(16), side: 6 * side, twist: -40 * s, down: 4, turn: 12 * s, feet: acts().pair(home.map((f, k): Foot => ({ at: f.at, yaw: 24 * s, pitch: -14, knee: v3.norm([0.12 * b.legs[k].side, -1, 0.1]), down: false }))), hands: hands2(b.legs.map((l): Hand => ({ forward: 24 + 26 * s * l.side, out: 20, elbow: 78, inward: 8 }))) }, [0.02 * b.size * side, home[0].at[1] - 0.06 * b.size])
    },
  }
  if (style === "bounce") return {
    long: T, loop: true,
    at: (t) => {
      const d = dips(t), half = t < 4 * B ? 1 : 0, s = Math.sin((tau * t) / (2 * B)), arms = 0.5 + 0.5 * Math.sin((tau * (t - 0.12 * B)) / B)
      return balanced(b, { hips: [0, 0, -(0.02 + 0.1 * d) * b.leg], ...acts().lean(6 + 7 * d), side: 7 * s, twist: 5 * s, down: 8 * d, cock: -5 * s, feet: acts().pair(home.map((f): Foot => ({ ...f, pitch: 0 }))), hands: hands2(b.legs.map((l): Hand => ({ forward: 82 + 24 * arms + 6 * half, out: 26, elbow: 72 - 30 * arms, inward: -10 + 12 * l.side * s * half }))) }, [0.03 * b.size * s, home[0].at[1] - 0.05 * b.size])
    },
  }
  const a = 0.09 * b.size, beat = (n: number): number => n * B
  /** De un lado a otro: el derecho abre en los tiempos 0 y 3 de cada cuatro; el izquierdo, en el 1 y el 2. */
  const foot = (k: number, t: number): Foot => {
    const l = k ? [[0, -1], [3, 1]] : [[1, -1], [2, 1]], u = t % beat(4), from = (n: number): number => (n <= 0 ? l[1][1] : l[0][1])
    for (const [n, [when, to]] of l.entries()) { const x = (u - beat(when)) / (0.62 * B); if (x > 0 && x < 1) return { at: [home[k].at[0] + a * acts().mix(from(n), to, acts().mj(x)), home[k].at[1], home[k].at[2]], lift: 0.022 * b.size * acts().hump(x), pitch: -12 * acts().hump(x) } }
    const now = u >= beat(l[1][0] + 0.62) - 1e-9 ? l[1][1] : u >= beat(l[0][0] + 0.62) - 1e-9 ? l[0][1] : l[1][1]
    return { ...home[k], at: [home[k].at[0] + a * now, home[k].at[1], home[k].at[2]] }
  }
  return {
    long: T, loop: true, marks: [0, 1, 2, 3].flatMap((n) => [beat(n), beat(n) + 0.62 * B, beat(n + 4), beat(n + 4) + 0.62 * B]),
    at: (t) => {
      const u = (t % beat(4)) / beat(4), x = -Math.cos(tau * (u - 0.44)), s = Math.sin(tau * (u - 0.19)), up = acts().seg(t, 3.5 * B, 4.5 * B) - acts().seg(t, 7 * B, 8 * B), alt = Math.sin((Math.PI * t) / B)
      return balanced(b, { hips: [0, 0, -(0.035 + 0.055 * dips(t)) * b.leg], roll: -4 * s, yaw: 7 * x, ...acts().lean(7), side: 5 * s, twist: -12 * x, turn: 4 * x, down: 3 + 4 * dips(t), cock: 4 * s, feet: acts().pair([foot(0, t), foot(1, t)]), hands: hands2(b.legs.map((l): Hand => ({ forward: acts().mix(18 + 24 * alt * l.side, 92 + 14 * alt * l.side, up), out: acts().mix(16, 24, up), elbow: acts().mix(82, 58 - 18 * alt * l.side, up), inward: acts().mix(12, -4, up) }))) }, [0.82 * a * x, home[0].at[1] - 0.05 * b.size])
    },
  }
}
/** Espera de pie: pasa el peso de una pierna a otra, respira y mira un poco alrededor. Se repite. */
export function waiting(b: Build): Act {
  const T = 9.2, home = acts().homeOf(b), tau = 2 * Math.PI, wide = Math.abs(home[0].at[0] - home[1].at[0]) / 2
  return {
    long: T, loop: true,
    at: (t) => {
      const w = acts().along(t % T, [[0, -1], [0.6, -1], [2.1, 1], [5.2, 1], [6.8, -1]]), air = Math.sin((tau * 3 * t) / T), look = acts().along(t % T, [[0, 0], [1.2, 0], [2.2, 14], [3.9, 14], [4.9, -11], [6.6, -11], [7.8, 0]])
      return balanced(b, { hips: [0, 0, -0.006 * b.leg - 0.004 * b.leg * Math.abs(w)], roll: -2.6 * w, yaw: 2.5 * w, tilt: -1, bend: 1.5 - 1.1 * air, side: 3.4 * w, twist: -1.5 * w, down: 3 + 1.2 * air + 2 * Math.abs(look) / 14, turn: look, cock: -1.5 * w, feet: home, hands: hands2(b.legs.map((l): Hand => ({ forward: 2 + 1.5 * w * l.side, out: b.out + 0.8 * air, elbow: 13 + 3 * w * l.side }))) }, [0.55 * wide * w, home[0].at[1] - 0.045 * b.size])
    },
  }
}
