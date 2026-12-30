// Lo que hace un cuerpo de dos piernas sin que nadie le ponga una clave: sentarse, levantarse, saltar, agacharse, arrodillarse, gatear, trepar,
// tumbarse, caerse, bailar, y con los brazos saludar, aplaudir o hablar. Cada cosa es una función del tiempo que da una postura (stance.ts), a la
// medida de ese cuerpo; aquí se decide con qué ritmo. Los tiempos salen de la pierna, como al andar: un niño lo hace más deprisa que un gigante.
//
// Quien se sienta no se cae hacia atrás porque echa el tronco: cuánto, lo dice su centro de peso. Quien salta va por donde lo lleva la gravedad.

import { type Vec3, v3 } from "../math/vec.ts"
import { type Clip, type Key, type Pose, blendPoses, evalPose, qaxis, qconj, qmul, qnorm, rotateWorld } from "./rig.ts"
import { type Plant, folds, posedOf, settle } from "./play.ts"
import { perched } from "./legs.ts"
import { type Build, type Foot, type Hand, type Stance, balanced, leanOver, poseOf, sits, weightOf } from "./stance.ts"

/** Lo que hay que saber para poner a alguien en un sitio, visto desde su esqueleto: a qué altura está lo que pisa o lo que lo sostiene, y desde dónde hasta dónde. Hacia delante es −Y. */
export type Seat = { readonly z: number; /** El borde de delante y hasta dónde puede echarse hacia atrás. */ readonly front: number; readonly back: number; readonly x: number }
/** Cómo está quien empieza: la cadera respecto al reposo, lo que se echa el tronco, y dónde y hacia dónde tiene los pies. */
export type Held = { readonly hips: Vec3; readonly lean: number; readonly feet: readonly [Foot, Foot] }
/** Lo que avanza el cuerpo entero (en su espacio), de un segundo a otro, y a qué velocidades (como `speeds` en un movimiento). */
export type Go = { readonly from: number; readonly to: number; readonly by: Vec3; readonly speeds: readonly (readonly [number, number])[] }
/** Lo que mide un cuerpo de su eje a la piel: por la espalda, por la barriga, la rodilla, el muslo, la palma y el talón; y lo que asoma la puntera. */
export type Girth = { readonly back: number; readonly belly: number; readonly knee: number; readonly thigh: number; readonly palm: number; readonly heel: number; readonly toe: number }
/** A qué altura queda el tobillo con la espinilla tumbada hacia atrás y la puntera justo en el suelo, con el pie doblado así. */
export function toeHigh(b: Build, flex: number, g: Girth): number {
  const { i, ankle } = b.legs[0], long = v3.dist(ankle, posedOf(b.rig.bones, {}).tail[i])
  return b.floor + Math.max(g.heel, long * Math.cos((flex * Math.PI) / 180) + g.toe)
}
/** Una función del tiempo. `marks`: instantes en los que tiene que haber clave (un pie que se levanta). */
export type Act = { readonly long: number; /** Cuándo toca lo que lo sostiene, o deja de tocarlo. */ readonly touch?: number; readonly at: (t: number) => Stance; readonly marks?: readonly number[]; readonly loop?: boolean; readonly go?: readonly Go[]; /** Anda también con las manos: se clavan como los pies. */ readonly paws?: boolean; readonly beats?: readonly number[]; /** Cómo se llama su animación, si no es por lo que se ha pedido. */ readonly as?: string; /** La animación, si ya está hecha. */ readonly film?: Clip }

export const mj = (x: number): number => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * x * (10 - 15 * x + 6 * x * x))
/** De 0 a 1 entre dos instantes, como se mueve una persona: sin tirones al salir ni al llegar. */
export const seg = (t: number, a: number, b: number): number => mj((t - a) / (b - a))
export const mix = (a: number, b: number, u: number): number => a + (b - a) * u
/** De (0, `a`) a (`T`, `b`), saliendo y llegando a esas velocidades. */
const herm = (t: number, T: number, a: number, va: number, b: number, vb: number): number => { const u = Math.min(1, Math.max(0, t / T)), u2 = u * u, u3 = u2 * u; return a * (2 * u3 - 3 * u2 + 1) + va * T * (u3 - 2 * u2 + u) + b * (3 * u2 - 2 * u3) + vb * T * (u3 - u2) }
/** Entre varios puntos [instante, valor], con `mj` de uno a otro. */
export const along = (t: number, list: readonly (readonly [number, number])[]): number => { let v = list[0][1]; for (let i = 1; i < list.length; i++) v += (list[i][1] - list[i - 1][1]) * seg(t, list[i - 1][0], list[i][0]); return v }
export const hump = (x: number): number => (x <= 0 || x >= 1 ? 0 : 16 * x * x * (1 - x) * (1 - x))
/** Lo que tarda respecto a una pierna de 86 cm. */
export const pulse = (b: Build): number => Math.sqrt(b.leg / 0.8)

// ------------------------------------------------------------------ de una función a una animación

/** Cada cuánto hay una clave: entre ellas la curva pasa sin pararse. */
const STEP = 1 / 14
export type Bind = { /** La pose de la que sale y cuánto tarda en dejarla; y la pose en la que acaba. */ readonly from?: Pose; readonly into?: number; readonly to?: Pose; readonly out?: number }
/** Hace la animación, con lo que apoya clavado. */
export function filmed(b: Build, act: Act, { from, into = 0.3, to, out = 0.4 }: Bind = {}): Clip {
  const { rig } = b, { long } = act, marks = [0, long, ...(act.marks ?? [])].filter((t) => t >= 0 && t <= long + 1e-9).sort((a, c) => a - c), n = Math.max(2, Math.ceil(long / STEP))
  const times = [...marks, ...Array.from({ length: n - 1 }, (_, i) => ((i + 1) * long) / n).filter((t) => marks.every((m) => Math.abs(m - t) > 0.4 * STEP))].sort((a, c) => a - c).filter((t, i, l) => !i || t - l[i - 1] > 1e-4)
  const last = act.loop ? times.slice(0, -1) : times, stances = last.map(act.at), poses = stances.map((s, i): Pose => {
    const t = last[i], a = from ? 1 - mj(t / into) : 0, c = to && !act.loop ? mj((t - long + out) / out) : 0
    let pose = poseOf(b, s)
    if (a > 0) pose = blendPoses(pose, from!, a)
    if (c > 0) pose = blendPoses(pose, to!, c)
    if (!(a > 0 && a < 1) && !(c > 0 && c < 1)) return pose
    // A medias entre dos poses el pie se saldría de su sitio
    const at = evalPose(rig.bones, pose), own = evalPose(rig.bones, poseOf(b, s)), feet = s.feet.flatMap((f, k): Plant[] => (f.down ? [{ i: b.legs[k].i, at: own.head[b.legs[k].i], q: own.q[b.legs[k].i], side: folds(rig, at, b.legs[k].i) }] : []))
    return feet.length ? settle(rig, pose, feet).pose : pose
  })
  const same = (p: Vec3 | undefined, q: Vec3 | undefined): boolean => !!p && !!q && v3.dist(p, q) < 1e-4 * b.size
  const keys = last.map((t, i): Key => {
    const s = stances[i], next = stances[(i + 1) % stances.length], pins = i + 1 === last.length && !act.loop ? [] : [
      ...s.feet.flatMap((f, k) => (f.down && next.feet[k].down && same(f.at, next.feet[k].at) && (f.yaw ?? 0) === (next.feet[k].yaw ?? 0) ? [b.legs[k].bone] : [])),
      ...s.hands.flatMap((h, k) => (act.paws && h.down && next.hands[k].down && b.arms[k]?.end && same(h.to, next.hands[k].to) ? [b.arms[k].end!] : []))]
    return { t, ease: "flow", pose: poses[i], ...(pins.length ? { pins } : {}) }
  })
  return { duration: long, loop: !!act.loop, keys, spare: true }
}
/** Cómo está un cuerpo en una pose. */
export function heldIn(b: Build, pose: Pose): Held {
  const at = evalPose(b.rig.bones, pose), rest = posedOf(b.rig.bones, {}), hip = v3.lerp(...(b.limbs.map((l) => at.head[at.index.get(l.top)!]) as [Vec3, Vec3]), 0.5), chest = at.tail[at.index.get(b.body.spine.at(-1) ?? b.body.root)!], d = v3.sub(chest, hip), d0 = v3.sub(rest.tail[rest.index.get(b.body.spine.at(-1) ?? b.body.root)!], b.mid)
  return {
    hips: v3.sub(hip, b.mid), lean: ((Math.atan2(-d[1], d[2]) - Math.atan2(-d0[1], d0[2])) * 180) / Math.PI,
    feet: b.legs.map((l): Foot => {
      // Hacia dónde mira, cuánto está inclinado y, con eso, dónde estaría plano
      const t = v3.sub(at.tail[l.i], at.head[l.i]), t0 = v3.sub(rest.tail[l.i], rest.head[l.i]), flat = -t[1] > 0.25 * v3.len(t), yaw = flat ? ((Math.atan2(t[1], t[0]) - Math.atan2(t0[1], t0[0])) * 180) / Math.PI : 0, up = (v: Vec3): number => (Math.atan2(v[2], -v[1]) * 180) / Math.PI, tipped = up(t) - up(t0), pitch = tipped - 360 * Math.round(tipped / 360)
      const f: Foot = { at: [at.head[l.i][0], at.head[l.i][1], l.ankle[2]], ...(Math.abs(pitch) > 1 ? { pitch } : {}), yaw: yaw - 360 * Math.round(yaw / 360) }, now = sits(l, f).at, off = v3.sub(at.head[l.i], now)
      return { ...f, at: [f.at[0] + off[0], f.at[1] + off[1], f.at[2]], ...(Math.abs(off[2]) > 0.004 * b.size ? { lift: off[2] } : {}), down: true }
    }) as unknown as [Foot, Foot],
  }
}
/** Los pies donde están en reposo. */
export const homeOf = (b: Build): readonly [Foot, Foot] => b.legs.map((l): Foot => ({ at: l.ankle, down: true })) as [Foot, Foot]
/** El tronco echado esos grados: la cadera pone más de la mitad. */
export const lean = (deg: number): Pick<Stance, "tilt" | "bend"> => ({ tilt: 0.55 * deg, bend: 0.45 * deg })
const both = (h: Hand): readonly [Hand, Hand] => [h, h]

/** Los grados que hay que levantar el talón para que el tobillo quede tanto más alto con la punta en el suelo; null si no da. */
function heelUp(b: Build, high: number): number | null {
  if (high <= 0.004 * b.size) return 0
  const up = (deg: number): number => perched(b.legs[0], deg) - perched(b.legs[0], 0)
  if (up(-48) < high) return null
  let lo = -48, hi = 0
  for (let n = 0; n < 14; n++) { const m = (lo + hi) / 2; if (up(m) > high) lo = m; else hi = m }
  return (lo + hi) / 2
}

// ------------------------------------------------------------------ arriba y abajo

/**
 * Como lo hace una persona y no una máquina: la cabeza va delante, porque antes de moverse ya se ha mirado a dónde; el tronco se tuerce y carga un poco de un lado al bajar y
 * al subir; y una mano llega antes que la otra. `hands`: si las dos van a su sitio. Al empezar y al acabar no cambia nada.
 */
function lively(b: Build, act: Act): Act {
  const p = pulse(b), ahead = 0.11 * p, { long } = act
  return { ...act, at: (t) => {
    const s = act.at(t), eyes = act.at(Math.min(long, t + ahead)), late = act.at(Math.max(0, t - 0.09 * p)), x = hump(t / long), hands = s.hands.map((h, k) => (k === 1 && h.much !== undefined && late.hands[k].much !== undefined && h.to && late.hands[k].to ? { ...h, much: late.hands[k].much! } : h)) as unknown as readonly [Hand, Hand]
    return { ...s, down: eyes.down ?? 0, turn: (eyes.turn ?? 0) - 2.5 * x, twist: (s.twist ?? 0) + 3.4 * x, side: (s.side ?? 0) - 1.7 * x, roll: (s.roll ?? 0) + 0.9 * x, hands }
  } }
}

/** Un pie que va de un sitio a otro entre dos instantes, por el aire. */
export function steps(b: Build, a: Foot, c: Foot, t: number, t0: number, t1: number, high = 0.045): Foot {
  const x = seg(t, t0, t1)
  return x <= 0 ? a : x >= 1 ? c : { at: v3.lerp(a.at, c.at, x), yaw: mix(a.yaw ?? 0, c.yaw ?? 0, x), pitch: mix(a.pitch ?? 0, c.pitch ?? 0, x) - 16 * hump(x), lift: mix(a.lift ?? 0, c.lift ?? 0, x) + high * b.size * hump(x) }
}
export const pair = (l: readonly Foot[]): readonly [Foot, Foot] => l as unknown as readonly [Foot, Foot]
/**
 * Se sienta: la cadera va hacia atrás y el tronco hacia delante, con el peso sobre los pies hasta que la sostiene el asiento. Si está algo lejos, antes da
 * dos pasitos atrás. `thick`: lo que hay de la cadera a lo que se apoya; `thigh`, lo gordo del muslo; `sag`, lo que se hundiría al echarse, para que no pase.
 */
export const sit = (b: Build, was: Held, seat: Seat, thick: number, thigh: number, sag = 0): Act => lively(b, sitPlain(b, was, seat, thick, thigh, sag))
function sitPlain(b: Build, was: Held, seat: Seat, thick: number, thigh: number, sag = 0): Act {
  // Si está a un lado, entra de costado: primero el pie de ese lado
  const p = pulse(b), over = Math.abs(seat.x - b.mid[0]) > 0.05 * b.size ? seat.x - b.mid[0] : 0, near = seat.front - 0.07 * b.size, back = !!over || was.feet.some((f) => near - f.at[1] > 0.03 * b.size), feet = pair(back ? was.feet.map((f): Foot => ({ at: [f.at[0] + over, near, f.at[2]], down: true })) : was.feet), T0 = over ? 0.62 * p : back ? 0.42 * p : 0, starts = b.legs.map((l): number => (over ? (l.side * over > 0 ? 0.02 : 0.4) : l === b.legs[0] ? 0.02 : 0.3) * p), lasts = starts.map((x) => x + (over ? 0.42 : 0.34) * p), arrives = Math.max(...lasts), T = T0 + 1.75 * p, end: Vec3 = [seat.x - b.mid[0], Math.min(seat.front + b.thigh - 0.05 * b.size, seat.back) - b.mid[1], seat.z + thick - b.mid[2]], y0 = (feet[0].at[1] + feet[1].at[1]) / 2, y1 = (was.feet[0].at[1] + was.feet[1].at[1]) / 2
  // A un taburete alto se sube: primero arriba, con las piernas ya en el aire, y luego atrás. De 0, una silla, a 1
  const high1 = Math.min(1, Math.max(0, (end[2] + 0.2 * b.size) / (0.06 * b.size)))
  // Si el asiento es alto, apoya las puntas; y si ni así le llegan los pies al suelo, le cuelgan
  const knee = seat.z + thigh, high = knee - 0.97 * b.shin - feet[0].at[2], tips = heelUp(b, high), hangs = tips === null, down = (k: number): Foot => ({ at: [feet[k].at[0], Math.min(feet[k].at[1], end[1] + b.mid[1] - b.thigh + 0.03 * b.size), feet[k].at[2] + high], pitch: -20, yaw: feet[k].yaw })
  const last: Stance = { hips: end, tilt: -9, bend: 13, feet: hangs ? [down(0), down(1)] : [{ ...feet[0], pitch: tips }, { ...feet[1], pitch: tips }], hands: both({}) }, at = evalPose(b.rig.bones, poseOf(b, last)), laps = b.limbs.map((l, k): Vec3 => { const h = at.head[at.index.get(l.top)!], n = at.head[at.index.get(l.low)!]; return v3.add(v3.lerp(h, n, 0.66), [-0.01 * b.size * b.legs[k].side, 0, thigh + 0.012 * b.size]) }), touch = T0 + 0.68 * (T - T0), go = (t: number, a: number, c: number): number => seg(t, T0 + a * (T - T0), T0 + c * (T - T0))
  return {
    long: T, touch, marks: [touch, ...(back ? [...starts, ...lasts] : [])],
    at: (t) => {
      const u = seg(t, T0 + 0.06 * (T - T0), touch), lift = mix(u, seg(t, T0 + 0.02 * (T - T0), T0 + 0.6 * (touch - T0)), high1), into = mix(u ** 0.85, seg(t, T0 + 0.34 * (touch - T0), touch), high1), move = back ? seg(t, 0, arrives + 0.02 * p) : 1, hips: Vec3 = [mix(mix(was.hips[0], over, move), end[0], u), mix(mix(was.hips[1], y0 - y1, move), end[1], into), mix(was.hips[2], end[2] + 0.02 * b.size * high1 * (1 - seg(t, T0 + 0.8 * (touch - T0), touch)), lift) + sag * go(t, 0.5, 0.68) * (1 - go(t, 0.7, 1))], rests = go(t, 0.6, 1), h = hangs ? go(t, mix(0.62, 0.24, high1), mix(0.98, 0.7, high1)) : 0
      const walk = back ? pair(feet.map((f, k) => steps(b, was.feet[k], f, t, starts[k], lasts[k]))) : feet
      const make = (deg: number): Stance => ({ hips, ...lean(deg), feet: walk, hands: both({ forward: 30 * u }) }), deg = leanOver(b, make, mix(y1, y0, move) + mix(-0.045, 0.02, u) * b.size, 0, 60) * go(t, 0, 0.3)
      return {
        hips, tilt: mix(0.55 * deg, last.tilt!, rests), bend: mix(0.45 * deg, last.bend!, rests), down: 14 * hump(t / (0.95 * T)),
        feet: hangs ? (h <= 0 ? walk : pair(feet.map((f, k) => { const d = down(k); return { ...d, at: v3.lerp(f.at, d.at, h), pitch: -20 * h } }))) : tips ? pair(walk.map((f) => ({ ...f, pitch: (f.pitch ?? 0) + tips * go(t, 0.35, 0.68) }))) : walk,
        hands: laps.map((to, k) => ({ forward: 26 * hump(t / T), to, palm: [0, 0, -1] as Vec3, fingers: v3.norm([-0.25 * b.legs[k].side, -1, -0.12]), much: go(t, 0.42, 0.96), pole: [0.9 * b.legs[k].side, 0.5, -0.4] as Vec3 })) as unknown as [Hand, Hand],
      }
    },
  }
}
/** Se levanta de como esté: echa el tronco hasta tener el peso sobre los pies, y sube. `sag`: como al sentarse. */
export const rise = (b: Build, was: Held, seated: boolean, sag = 0): Act => lively(b, risePlain(b, was, seated, sag))
function risePlain(b: Build, was: Held, seated: boolean, sag = 0): Act {
  const home = homeOf(b), dangles = seated && was.feet.every((f, k) => f.at[2] + (f.lift ?? 0) > home[k].at[2] + 0.02 * b.size)
  if (dangles) return slideOff(b, was, sag)
  const one = was.feet.filter((f, k) => v3.dist(f.at, home[k].at) > 0.02 * b.size || Math.abs(f.pitch ?? 0) > 50).length === 1, T = (seated ? 1.65 : one ? 1.55 : 1.2) * pulse(b), off = seated ? 0.36 * T : 0.05 * T, y = (home[0].at[1] + home[1].at[1]) / 2, far = was.feet.map((f, k) => v3.dist(f.at, home[k].at) > 0.02 * b.size || Math.abs(f.pitch ?? 0) > 50), start = (far[0] && far[1] ? (seated ? [0.52, 0.72] : [0.1, 0.34]) : one ? [0.34, 0.34] : [0.14, 0.14]).map((u, k, l) => l[b.legs[0].side * -was.hips[0] < -0.05 * b.size ? 1 - k : k] * T), last = start.map((x) => x + (one ? 0.34 : 0.26) * T), y1 = one ? y : (was.feet[0].at[1] + was.feet[1].at[1]) / 2
  return {
    long: T, touch: off, marks: [off, ...far.flatMap((f, k) => (f ? [start[k], last[k]] : []))],
    at: (t) => {
      const u = seg(t, off - 0.04 * T, 0.96 * T), walks = far[0] || far[1] ? seg(t, Math.min(...start), Math.max(...last)) : 1, hips: Vec3 = [mix(was.hips[0], 0, u), mix(was.hips[1], mix(y1 - y, 0, walks), u ** 0.8), mix(was.hips[2], 0, u) + sag * seg(t, 0, 0.7 * off) * (1 - u)]
      const feet = pair(home.map((h, k): Foot => { const f = was.feet[k]; if (far[k]) return steps(b, f, h, t, start[k], last[k]); return f.pitch ? { ...h, pitch: f.pitch * (1 - seg(t, 0.3 * T, 0.75 * T)) } : h }))
      const make = (deg: number): Stance => ({ hips, ...lean(deg), feet, hands: both({ forward: 25 * (1 - u) }) }), deg = leanOver(b, make, mix(y1, y, walks) + mix(0.0, -0.045, u) * b.size, 0, 58)
      return { ...make(mix(was.lean, deg, seg(t, 0, Math.max(0.3 * T, off)))), down: 10 * hump(t / T), hands: both({ forward: 24 * hump((t - 0.25 * T) / (0.75 * T)), elbow: 11 + 25 * hump(t / T) }) }
    },
  }
}
/** Se baja de donde le cuelgan los pies: resbala hasta el borde, posa un pie y luego el otro, y solo entonces suelta el asiento. */
function slideOff(b: Build, was: Held, sag: number): Act {
  // De un taburete muy alto no hay pierna que llegue abajo hasta tener la cadera casi encima del pie
  const home = homeOf(b), T = 1.95 * pulse(b), tall = Math.min(1, Math.max(0, ((b.mid[2] + was.hips[2] - home[0].at[2]) / b.leg - 0.72) / 0.2)), start = [0.12 * T, 0.22 * T], last = [mix(0.4, 0.47, tall) * T, mix(0.5, 0.58, tall) * T], off = last[0], y = (home[0].at[1] + home[1].at[1]) / 2
  return {
    long: T, touch: off, marks: [off, ...last],
    at: (t) => {
      const u = seg(t, off - 0.02 * T, 0.96 * T), v = seg(t, 0.06 * T, mix(0.74, 0.5, tall) * T), hips: Vec3 = [mix(was.hips[0], 0, u), mix(was.hips[1], 0, v), mix(was.hips[2], 0, u) + sag * seg(t, 0, 0.3 * T) * (1 - u)], feet = pair(home.map((h, k) => steps(b, was.feet[k], h, t, start[k], last[k], 0)))
      const make = (deg: number): Stance => ({ hips, ...lean(deg), feet, hands: both({}) }), deg = leanOver(b, make, y + mix(0, -0.045, u) * b.size, 0, 40) * seg(t, 0.1 * T, off)
      return { ...make(mix(was.lean, deg, seg(t, 0, off))), down: 10 * hump(t / T), hands: both({ forward: 18 * hump((t - 0.25 * T) / (0.75 * T)), elbow: 11 + 20 * hump(t / T) }) }
    },
  }
}
/** En cuclillas: `deep`, lo que baja la cadera, en piernas. */
export const crouch = (b: Build, was: Held, deep: number): Act => lively(b, crouchPlain(b, was, deep))
function crouchPlain(b: Build, was: Held, deep: number): Act {
  const T = 1.05 * pulse(b), drop = -deep * b.leg, y = (was.feet[0].at[1] + was.feet[1].at[1]) / 2 - 0.045 * b.size, heel = -26 * mj((deep - 0.35) / 0.3)
  const make = (u: number, much: number): Stance => {
    const deg = mix(0, 30 + 25 * deep, u), s = balanced(b, { hips: [0, 0.35 * -drop * u, was.hips[2] + (drop - was.hips[2]) * u], ...lean(deg), down: 5 * u, feet: was.feet.map((f, k): Foot => ({ ...f, pitch: heel * u, knee: v3.norm([0.32 * b.legs[k].side, -1, 0.1]) })) as [Foot, Foot], hands: both({ forward: 40 * u }) }, [null, y])
    if (much <= 0) return s
    // Los antebrazos en las rodillas
    const at = evalPose(b.rig.bones, poseOf(b, s))
    return { ...s, hands: b.limbs.map((l, k): Hand => { const n = at.head[at.index.get(l.low)!]; return { forward: 40 * u, to: [n[0] - 0.045 * b.size * b.legs[k].side, n[1] - 0.07 * b.size, n[2] + 0.01 * b.size], palm: [-0.6 * b.legs[k].side, 0, -1], fingers: [-0.5 * b.legs[k].side, -1, -0.5], much, pole: [0.8 * b.legs[k].side, 0.6, -0.5] } }) as [Hand, Hand] }
  }
  return { long: T, at: (t) => make(seg(t, 0, 0.92 * T), seg(t, 0.45 * T, T)) }
}
/** Con una rodilla en el suelo. `side`: con cuál (1, la izquierda); `pad`: a qué altura queda su eje. */
export function kneel(b: Build, was: Held, side: 1 | -1, g: Girth, pad = g.knee): Act {
  const T = 1.5 * pulse(b), k0 = side > 0 ? 0 : 1, front = was.feet[1 - k0], back = was.feet[k0], hipZ = b.floor + pad + 0.985 * b.thigh, y = front.at[1] + 0.97 * b.thigh, hips: Vec3 = [0, y - b.mid[1], hipZ - b.mid[2]], toes = toeHigh(b, 38, g)
  const behind: Foot = { at: [back.at[0], y + 0.12 * b.thigh + 0.95 * b.shin, toes], flex: 38, knee: [0.1 * side, -0.3, -1] }, a = 0.08 * T, c = 0.5 * T
  return {
    long: T, marks: [a, c],
    at: (t) => {
      const x = seg(t, a, c), u = seg(t, 0.22 * T, 0.92 * T), far = v3.lerp(back.at, behind.at, x), step: Foot = x <= 0 ? back : { at: [far[0], far[1], mix(back.at[2], mix(back.at[2] + 0.02 * b.size, toes, u), x) + 0.05 * b.size * hump(x)], flex: mix(0, 38, x), knee: v3.norm(v3.lerp([0.12 * side, -1, 0.1], behind.knee!, x)) }
      const s: Stance = { hips: v3.lerp(was.hips, hips, u), ...lean(18 * hump(u)), down: 12 * hump(u), feet: (k0 ? [front, step] : [step, front]) as [Foot, Foot], hands: both({ forward: 14 * hump(u) }) }, much = seg(t, 0.5 * T, T)
      if (much <= 0) return s
      const at = evalPose(b.rig.bones, poseOf(b, s)), n = at.head[at.index.get(b.limbs[1 - k0].low)!]
      const on: Hand = { to: [n[0], n[1] + 0.05 * b.size, n[2] + pad + 0.012 * b.size], palm: [0, 0, -1], fingers: [-0.2 * -side, -1, -0.1], much, pole: [-0.8 * side, 0.6, -0.4] }
      return { ...s, hands: (k0 ? [on, {}] : [{}, on]) as [Hand, Hand] }
    },
  }
}

// ------------------------------------------------------------------ saltar

/** Salta: `by`, lo que avanza y sube; `high`, lo que se levanta el centro de peso por encima de donde sale. `g`: la gravedad, en su espacio. */
export function jump(b: Build, was: Held, by: Vec3, high: number, g: number): Act & { readonly leaves: number; readonly lands: number } {
  const p = pulse(b), feet = was.feet, y0 = (feet[0].at[1] + feet[1].at[1]) / 2, far = Math.hypot(by[0], by[1]), top = Math.max(high, by[2] + 0.06 * b.size), v0 = Math.sqrt(2 * g * top), bones = b.rig.bones, com = (s: Stance): number => weightOf(b, evalPose(bones, poseOf(b, s)))[2]
  const turn = far > 1e-6 ? ([by[0] / far, by[1] / far] as const) : ([0, -1] as const), back = (d: number): Vec3 => [turn[0] * d, turn[1] * d, 0], tip = 6 + 14 * Math.min(1, far / b.leg), ahead = Math.min(0.3 * b.leg, 0.16 * far), toe = sits(b.legs[0], { ...feet[0], pitch: -52 }).at, up = toe[2] + Math.sqrt((0.985 * b.leg) ** 2 - (toe[1] - b.mid[1] - turn[1] * ahead) ** 2) - b.mid[2]
  // Cómo sale (de puntas, estirado) y cómo cae (casi estirado, con los pies por delante): de ahí sale lo que está en el aire
  const leaves: Stance = { hips: v3.add([0, 0, up], back(ahead)), ...lean(tip), feet: pair(feet.map((f) => ({ ...f, pitch: -52 }))), hands: both({ forward: 118, out: 18, elbow: 14 }) }, heel = pair(feet.map((f) => ({ ...f, pitch: 6 }))), hz = b.legs[0].ankle[2] + Math.sqrt((0.965 * b.leg) ** 2 - ahead * ahead) - b.mid[2]
  const lands: Stance = { hips: v3.add([0, 0, hz], back(-ahead)), ...lean(20), feet: heel, hands: both({ forward: 60, out: 18, elbow: 18 }) }, c0 = com(leaves), c1 = com(lands) + by[2], fall = Math.sqrt(Math.max(0.05 * g * b.size, v0 * v0 - 2 * g * (c1 - c0))), air = (v0 + fall) / g
  const joints = (s: Stance): readonly Vec3[] => { const at = evalPose(bones, poseOf(b, s)); return b.legs.map((l) => v3.sub(at.head[l.i], v3.add(b.mid, s.hips))) }, d0 = joints(leaves), d1 = joints(lands)
  const deep = Math.min(0.42, 0.2 + 0.5 * (top / b.leg) + 0.05 * (far / b.leg)) * b.leg, vy = (far - 2 * ahead) / air, t1 = 0.46 * p, push = (2 * (deep + up)) / v0, t2 = t1 + push, t3 = t2 + air, soft = Math.min(0.34 * b.leg, 0.1 * b.leg + (0.1 * fall * fall) / g), brake = (2.1 * soft) / fall, t4 = t3 + brake, T = t4 + 0.62 * p
  /** En el aire el cuerpo entero va con su centro de peso, por una parábola; los pies, vistos desde la cadera, pasan de quedarse atrás a ir por delante. */
  const flying = (t: number): Stance => {
    const x = t / air, e = mj(x), tuck = hump(x) * Math.min(1, 0.3 + top / (0.5 * b.leg)), hips = v3.add([0, 0, mix(up, hz, x)], back(mix(ahead, -ahead, x))), at = (z: number): readonly [Foot, Foot] => pair(feet.map((f, k): Foot => ({ at: v3.add(v3.add(b.mid, v3.add(hips, [0, 0, z])), v3.add(v3.lerp(d0[k], d1[k], e), [0, -0.05 * b.leg * tuck, 0.22 * b.leg * tuck])), pitch: along(x, [[0, -52], [0.5, -36], [0.96, 6]]), yaw: f.yaw, loose: true })))
    const s: Stance = { hips, ...lean(mix(tip, 20, e) + 14 * tuck), down: 12 * e, feet: at(0), hands: both({ forward: along(x, [[0, 118], [0.5, 92], [1, 60]]), out: 18 + 8 * hump(x), elbow: 14 + 4 * e + 14 * hump(x) }) }, z = c0 + v0 * t - (g * t * t) / 2 - (by[2] * t) / air - com(s)
    return { ...s, hips: v3.add(hips, [0, 0, z]), feet: at(z) }
  }
  // En el aire, claves más seguidas: entre dos, el centro de peso se aparta de la parábola
  const parts = Math.ceil(air / 0.034), fine = Array.from({ length: parts - 1 }, (_, i) => t2 + (air * (i + 1)) / parts)
  return {
    long: T, marks: [t1, t2, ...fine, t3, t4], leaves: t2, lands: t3, go: [{ from: t2, to: t3, by, speeds: [[0, 1], [1, 1]] }],
    at: (t) => {
      if (t > t2 && t < t3) return flying(t - t2)
      if (t <= t2) {
        const d = seg(t, 0, t1), x = Math.max(0, (t - t1) / push), z = x > 0 ? herm(t - t1, push, -deep, 0, up, v0) : mix(was.hips[2], -deep, d), rel = x > 0 ? herm(t - t1, push, 0, 0, ahead, vy) : 0
        const s: Stance = { hips: [0, 0.4 * deep * d * (1 - mj(x)), z], ...lean(mix(46 * d, tip, mj(x * 1.05))), down: 12 * d * (1 - mj(x)), feet: pair(feet.map((f): Foot => ({ ...f, pitch: -52 * mj((x - 0.3) / 0.7) }))), hands: both({ forward: along(t, [[0, 0], [0.7 * t1, -42], [t2, 118]]), out: mix(b.out, 18, mj(x)), elbow: 11 + 3 * mj(x) + 40 * hump((t - 0.6 * t1) / (t2 - 0.6 * t1)) }) }
        const steady = x < 1 ? balanced(b, s, [null, y0 - 0.05 * b.size]) : s
        return { ...steady, hips: v3.add([0, mix(steady.hips[1], 0, mj(x)), z], back(rel)) }
      }
      // Al caer, los brazos no se paran con el cuerpo: siguen hacia atrás y vuelven
      const s = t - t3, u = seg(t, t4 - 0.1 * brake, T), z = s < brake ? herm(s, brake, hz, -fall, hz - soft, 0) : mix(hz - soft, 0, u), rel = herm(s, brake + 0.45 * p, -ahead, vy, 0, 0), k = mj(s / brake)
      const st: Stance = { hips: [0, 0, z], ...lean(mix(mix(20, 42, k), 0, u)), down: mix(12, 14, k) * (1 - u), feet: pair(feet.map((f): Foot => ({ ...f, pitch: 6 * (1 - mj(s / (0.4 * brake))) }))), hands: both({ forward: along(s, [[0, 60], [1.5 * brake, -16], [T - t3, 0]]), out: mix(18, b.out, u), elbow: mix(18, 26, k) - 15 * u }) }, even = mj(s / (1.3 * brake)), steady = even > 0 ? balanced(b, st, [null, y0 - 0.045 * b.size]) : st
      return { ...steady, hips: v3.add([0, even * steady.hips[1], z], back(rel * (1 - even))) }
    },
  }
}
