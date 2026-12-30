// Andar, trotar y galopar a cuatro patas. Lo que mide la zancada a cada velocidad es la fórmula de Alexander, que vale igual para un perro que para un caballo; cuándo
// pisa cada pata es lo que distingue un paso de otro. El lomo se encoge y se estira al galopar, y la paletilla y el muslo van con la pata aunque los pies no los necesiten.

import { type Vec3, v3 } from "../math/vec.ts"
import { type Key, type Pose, type Quat, type RigDef, evalPose, moveWorld, qaxis, qmul, qrot, rotateWorld } from "./rig.ts"
import { type Plant, posedOf, settle } from "./play.ts"
import type { Manner } from "./gait.ts"
import { type Body, type Leg, legsOf, perched, rolled } from "./legs.ts"

const X: Vec3 = [1, 0, 0], Z: Vec3 = [0, 0, 1], RAD = Math.PI / 180
const wave = (x: number): number => Math.cos(2 * Math.PI * x)
/** Uno por las de detrás y otro por las de delante. */
type Pair<T> = readonly [hind: T, fore: T]
type Pace = {
  /** Cuándo pisa cada una, en partes de la vuelta: la del lado que va primero y la otra. */
  readonly from: Pair<readonly [first: number, other: number]>
  /** Hasta cuándo pisa, qué parte de lo que recorre pisando queda por delante, y lo que se levanta por el aire (en patas). */
  readonly duty: Pair<number>
  readonly lead: Pair<number>
  readonly up: Pair<number>
  /** Grados del pie: al pisar, al irse, y lo más que cuelga por el aire. */
  readonly toe: Pair<readonly [land: number, leave: number, hang: number]>
  /** Lo que se encoge y se estira el lomo, en grados (más encogido que estirado), y cuándo está más encogido. */
  readonly flex: number
  readonly tucked: number
  /** Lo que suben y bajan la cadera y los hombros (en patas), y cuántas veces por vuelta. */
  readonly heave: Pair<number>
  readonly beats: number
  readonly nod: number
}
const WALK: Pace = { from: [[0, 0.5], [0.25, 0.75]], duty: [0.64, 0.64], lead: [0.42, 0.52], up: [0.1, 0.11], toe: [[4, -38, -52], [6, -40, -72]], flex: 0, tucked: 0, heave: [0.008, 0.01], beats: 2, nod: 2.5 }
const TROT: Pace = { from: [[0, 0.5], [0.5, 0]], duty: [0.42, 0.44], lead: [0.42, 0.54], up: [0.16, 0.18], toe: [[6, -48, -66], [8, -48, -95]], flex: 0, tucked: 0, heave: [0.022, 0.022], beats: 2, nod: 1 }
/** Dos detrás, casi juntas, un vuelo estirado, dos delante, y otro vuelo con las cuatro debajo del cuerpo. */
const GALLOP: Pace = { from: [[0, 0.11], [0.45, 0.57]], duty: [0.24, 0.22], lead: [0.5, 0.52], up: [0.26, 0.24], toe: [[6, -60, -78], [10, -55, -110]], flex: 21, tucked: 0.93, heave: [0.05, 0.045], beats: 1, nod: 3 }
/** A partir de aquí (v entre la raíz de la gravedad por la pata) deja de trotar y galopa: v²/gh, de 2 a 3 en todos. */
const GALLOPS = 1.65

/** El hueso que hay por encima de los dos que doblan una pata, si no es del tronco. */
const above = (rig: RigDef, body: Body, top: string): string | null => { const up = rig.bones.find((b) => b.name === top)!.parent; return up && up !== body.root && !body.spine.includes(up) && !body.neck.includes(up) ? up : null }
/** A qué altura del suelo le nacen las patas, de media: con eso se mide todo. */
export function pawLong(rig: RigDef, body: Body, legs: readonly Leg[] = legsOf(rig, body)): number {
  const head = new Map(rig.bones.map((b) => [b.name, b.head]))
  return body.legs.reduce((s, l) => s + head.get(above(rig, body, l.top) ?? l.top)![2], 0) / body.legs.length - Math.min(...legs.flatMap((l) => l.sole.map((p) => p[2])))
}
/** Si a esa velocidad ya no trota: galopa. `metre`: lo que mide en el mundo un metro del esqueleto. */
export const gallopsAt = (rig: RigDef, body: Body, speed: number, metre: number): boolean => speed / metre >= GALLOPS * Math.sqrt((9.81 / metre) * pawLong(rig, body))

type Paw = Leg & { readonly fore: 0 | 1; /** El hueso que hay por encima de los dos que doblan la pata: la paletilla, o el muslo de quien anda de puntillas. */ readonly high: string | null; readonly pivot: Vec3; /** Lo que da de sí, estirada. */ readonly whole: number; readonly phase: number }

export function pawGait(rig: RigDef, body: Body, legs: readonly Leg[], kind: "walk" | "run" | "turn", manner: Manner): { keys: Key[]; lap: number; speed: number; step: number; gallops: boolean } {
  const { bones } = rig, rest = posedOf(bones, {}), spot = (n: string): number => rest.index.get(n)!, mid = legs.reduce((s, l) => s + l.ankle[1], 0) / 4, floor = Math.min(...legs.flatMap((l) => l.sole.map((p) => p[2])))
  const highs = body.legs.map((l) => above(rig, body, l.top)), hip = legs.map((l, k) => (highs[k] ? rest.head[spot(highs[k]!)] : l.top))
  const long = pawLong(rig, body, legs), G = 9.81 / (manner.metre ?? 1), usual = kind === "run" ? 0.95 : 0.2, pace = manner.speed ?? Math.sqrt(usual * G * long), quick = pace / Math.sqrt(G * long), gallops = kind === "run" && quick >= GALLOPS, P = gallops ? GALLOP : kind === "run" ? TROT : WALK
  // Alexander: lo que se avanza en una vuelta, en patas. Tiene una cuenta hasta el trote y otra para el galope: en medio, de una a la otra
  const froude = quick * quick, over = Math.min(1, Math.max(0, (froude - 2) / 2)), stride = manner.step ?? (long * (2.4 * froude ** 0.34 * (1 - over) + 1.9 * froude ** 0.4 * over)) / 2, lap = (2 * stride) / pace, still = kind === "turn", speed = still ? 0 : pace, step = still ? 0 : stride
  // Cuanto más deprisa, menos rato pisa
  const brief = gallops ? Math.min(1.25, Math.max(0.62, 2.2 / quick)) : kind === "run" ? Math.min(1.12, Math.max(0.85, 1 / quick)) : 1, duty = P.duty.map((d) => d * brief), calm = Math.min(1, step / (0.45 * long)), bounce = manner.bounce ?? 1, sway = (manner.sway ?? 1) * calm, lift = manner.lift ?? 1
  const first = legs[0].side || 1, paws = legs.map((l, k): Paw => {
    const fore = l.ankle[1] < mid ? 1 : 0, reach = highs[k] ? v3.dist(hip[k], l.top) : 0
    return { ...l, fore, high: highs[k], pivot: hip[k], whole: l.reach + reach, phase: P.from[fore][l.side === first ? 0 : 1] }
  })
  const own = (p: Paw, t: number): number => { const f = (((t - p.phase) % 1) + 1) % 1; return f > 1 - 1e-6 ? 0 : f }
  // Los pies: pisando van con el suelo; por el aire salen y llegan con la velocidad que ya traían, y por eso siguen un poco hacia atrás al irse y recogen antes de pisar
  const travel = (p: Paw): number => speed * lap * duty[p.fore], tilt = (p: Paw, f: number): number => {
    const [land, leave, hang] = P.toe[p.fore], d = duty[p.fore], s = (x: number): number => x * x * (3 - 2 * x)
    if (f <= d) { const u = f / d; return calm * (u < 0.25 ? land * (1 - u / 0.25) : u < 0.5 ? 0 : leave * ((u - 0.5) / 0.5) ** 2) }
    const w = (f - d) / (1 - d)
    return calm * (w < 0.35 ? leave + (hang - leave) * s(w / 0.35) : hang + (land - hang) * s(Math.min(1, (w - 0.35) / 0.6)))
  }
  const width = (p: Paw): number => p.ankle[0] * (still ? 1 : gallops ? 0.75 : 0.85), stands = (p: Paw, f: number): Vec3 => { const deg = tilt(p, f); return [width(p), p.ankle[1] + (f / duty[p.fore] - P.lead[p.fore]) * travel(p) + rolled(p, deg), floor + perched(p, deg)] }
  const foot = (p: Paw, f: number): Vec3 => {
    const d = duty[p.fore]
    if (f <= d + 1e-6) return stands(p, f)
    const w = (f - d) / (1 - d), a = stands(p, d), b = stands(p, 0), m = 0.42 * (travel(p) / d) * (1 - d), w2 = w * w, w3 = w2 * w
    return [width(p), (2 * w3 - 3 * w2 + 1) * a[1] + (w3 - 2 * w2 + w) * m + (3 * w2 - 2 * w3) * b[1] + (w3 - w2) * m, a[2] + (b[2] - a[2]) * w + P.up[p.fore] * long * lift * (0.35 + 0.65 * calm) * Math.sin(Math.PI * w ** 0.85)]
  }
  // Las claves: cuando pisa y se va cada una, y las que hagan falta en medio para que ninguna curva quede coja
  const marks = [...new Set(paws.flatMap((p) => [p.phase, (p.phase + duty[p.fore]) % 1]).map((x) => Math.round(x * 1e6) / 1e6))].sort((a, b) => a - b).filter((x, i, l) => !i || x - l[i - 1] > 1e-3), times = marks.flatMap((a, i) => { const b = marks[i + 1] ?? marks[0] + 1, n = Math.ceil((b - a) / 0.075 - 1e-6); return Array.from({ length: n }, (_, k) => (a + ((b - a) * k) / n) % 1) }).sort((a, b) => a - b)
  // A qué altura van la cadera y los hombros: abajo a mitad de lo que pisan las suyas, y nunca más arriba de lo que dan
  const low = ([0, 1] as const).map((e) => { const l = paws.filter((p) => p.fore === e), a = l.reduce((s, p) => s + Math.cos(2 * Math.PI * P.beats * (p.phase + duty[e] / 2)), 0), b = l.reduce((s, p) => s + Math.sin(2 * Math.PI * P.beats * (p.phase + duty[e] / 2)), 0); return Math.atan2(b, a) / (2 * Math.PI * P.beats) })
  const rise = (e: 0 | 1, t: number): number => -bounce * calm * P.heave[e] * long * wave(P.beats * (t - low[e])), sink = ([0, 1] as const).map((e) => {
    let most = 0
    for (const p of paws) if (p.fore === e) for (let i = 0; i <= 16; i++) { const f = (duty[e] * i) / 16, at = stands(p, f), flat = Math.hypot(at[1] - p.pivot[1], at[0] - p.pivot[0]); most = Math.min(most, Math.sqrt(Math.max(0, (0.965 * p.whole) ** 2 - flat * flat)) + at[2] - p.pivot[2] - rise(e, p.phase + f)) }
    return Math.max(-0.22 * long, most)
  })
  const pivots = (pose: Pose): { hind: Vec3; fore: Vec3 } => { const at = evalPose(bones, pose), of = (e: 0 | 1): Vec3 => { const l = paws.map((p, k) => [p, k] as const).filter(([p]) => p.fore === e), s = l.reduce((s, [p, k]) => v3.add(s, at.head[p.high ? spot(p.high) : spot(body.legs[k].top)]), [0, 0, 0] as Vec3); return v3.scale(s, 1 / l.length) }; return { hind: of(0), fore: of(1) } }
  const home = pivots({}), middle = (home.hind[1] + home.fore[1]) / 2, flexed = P.flex * bounce * calm * (gallops ? Math.min(1.25, 0.6 + 0.2 * quick) : 1)
  const keys = times.map((t): Key => {
    let pose: Pose = {}
    const turnBy = (names: readonly string[], axis: Vec3, deg: number): void => { if (deg) for (const name of names) pose = rotateWorld(evalPose(bones, pose), pose, name, qaxis(axis, deg / names.length)) }
    const flex = flexed * (wave(t - P.tucked) + 0.3), turn = P.beats === 2 ? wave(t) * first : 0
    turnBy([body.root], X, -flex / 2)
    turnBy([body.root], Z, -2.5 * sway * turn)
    turnBy(body.spine, X, flex)
    turnBy(body.spine, Z, 4 * sway * turn)
    // El cuerpo, a la altura que toca por detrás y por delante
    let nose = 0
    for (let n = 0; n < 4; n++) {
      const { hind, fore } = pivots(pose), wantH = home.hind[2] + sink[0] + rise(0, t), wantF = home.fore[2] + sink[1] + rise(1, t), now = Math.atan2(hind[2] - fore[2], hind[1] - fore[1]), want = Math.asin(Math.max(-0.9, Math.min(0.9, (wantH - wantF) / Math.hypot(hind[1] - fore[1], hind[2] - fore[2]))))
      if (Math.abs(want - now) > 1e-6) (nose += (want - now) / RAD), turnBy([body.root], X, (want - now) / RAD)
      const at = pivots(pose)
      pose = moveWorld(evalPose(bones, pose), pose, body.root, [0, middle - (at.hind[1] + at.fore[1]) / 2, wantH - at.hind[2]])
    }
    // La cabeza no cabecea con el cuerpo: mira al frente. La cola va detrás de la cadera, tarde
    turnBy(body.neck, X, -(nose + flex / 2) * 0.92 + P.nod * calm * wave(P.beats * (t - low[1] - 0.06)))
    turnBy(body.neck, Z, -1.5 * sway * turn)
    turnBy(body.tail, Z, 9 * calm * (P.beats === 2 ? wave(t - 0.08) * first : 0))
    if (gallops) turnBy(body.tail, X, 0.7 * flexed * wave(t - P.tucked - 0.14) - 14)
    const feet = paws.map((p, k): Plant => {
      const f = own(p, t), at = foot(p, f)
      if (p.high) {
        // La paletilla y el muslo giran con la pata, y al recogerla por el aire se adelantan
        const now = evalPose(bones, pose), H = now.head[spot(p.high)], lean = (a: Vec3, b: Vec3): number => Math.atan2(-(b[1] - a[1]), a[2] - b[2]) / RAD, w = f > duty[p.fore] ? (f - duty[p.fore]) / (1 - duty[p.fore]) : 0, more = (lean(H, at) - lean(p.pivot, p.ankle)) * (p.fore ? 0.5 : 0.75) + Math.sin(Math.PI * w) * (p.fore ? 6 : 14) * calm, had = -(nose + (p.fore ? flex / 2 : -flex / 2))
        turnBy([p.high], X, -(more - had))
        // Si ni así llega, que se incline lo que falte
        for (let n = 0; n < 12; n++) { const a = evalPose(bones, pose), top = a.head[spot(body.legs[k].top)], far = v3.dist(top, at); if (far < 0.99 * p.reach) break; const best = [2, -2].map((d) => { const q = qrot(qaxis(X, d), v3.sub(top, a.head[spot(p.high!)])); return [v3.dist(v3.add(a.head[spot(p.high!)], q), at), d] as const }).sort((x, y) => x[0] - y[0])[0]; if (best[0] >= far) break; turnBy([p.high], X, best[1]) }
      }
      return { i: p.i, at, q: qmul(qaxis(X, -tilt(p, f)), p.q) as Quat, side: p.knee }
    }), pins = paws.filter((p) => own(p, t) < duty[p.fore] - 1e-6).map((p) => p.bone)
    return { t: t * lap, ease: "flow", pose: settle(rig, pose, feet).pose, ...(pins.length ? { pins } : {}) }
  })
  return { keys, lap, speed, step, gallops }
}
