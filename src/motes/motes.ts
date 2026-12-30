// Lo que vuela a miles: chispas, brasas, polvo, nieve, lluvia, hojas. No se guarda fotograma a fotograma: de cada una se sabe cuándo nace, cuánto dura y
// sus vuelos (de dónde sale y a qué velocidad, y otro más por cada bote o al posarse), y dónde está en cualquier instante sale de una cuenta. Por eso
// sirve igual a cámara lenta y con el obturador abierto, y cien mil ocupan unos megas.
//
// Las caras son siempre las mismas: hay tantos huecos como partículas llega a haber a la vez, y cuando una muere otra ocupa su hueco. Mientras está vacío se
// cierra en un punto, y se queda quieto un rato en cada extremo: así, con el obturador abierto, nada cruza la imagen de la que muere a la que nace.

import { PolyMesh, adoptTriangles } from "../mesh/mesh.ts"
import { TriBuffers } from "../mesh/triangles.ts"
import { type Grain, type Kind, grainOf, isKind } from "./grains.ts"

export type Motes = {
  readonly kind: Kind | "own"
  /** Si la forma es la de un objeto, la suya, y cuántos materiales lleva. */
  readonly own?: Grain
  readonly slots: number
  /** Lo que mide una de las normales. */
  readonly size: number
  /** Es una lámina: al posarse se tumba. */
  readonly flat: boolean
  /** Lo que frena el aire, 1/s, y hacia dónde acaba yendo por su peso, en m/s (hacia arriba si es aire caliente). */
  readonly drag: number
  readonly fall: number
  readonly wind: readonly [number, number, number]
  /** Rachas: cuánto sube y baja el viento, de 0 a 1. */
  readonly gust: number
  /** Remolinos: a qué velocidad, y lo que miden. */
  readonly swirl: number
  readonly eddy: number
  /** Cuánto se balancea al caer, en metros, y cuántas veces por segundo. */
  readonly sway: number
  readonly beat: number
  /** Vueltas por segundo. */
  readonly spin: number
  /** Las que van deprisa se ven como un trazo: lo que recorren en estos segundos. 0: no se estiran. */
  readonly streak: number
  /** Qué parte de su vida tarda en salir y en irse. */
  readonly fade: readonly [number, number]
  /** Cuántos tonos hay de lo más vivo a lo apagado, y cómo pasa por ellos: enfriándose, latiendo o a destellos. */
  readonly tones: number
  readonly shade: "cool" | "ember" | "blink"
  readonly seed: number
  /** Si no para nunca, cada cuántos segundos se repite; 0 si pasa una vez. */
  readonly loop: number
  /** Cuántas salen de su sitio, las primeras. Las demás nacen de ellas: una gota que salta, una chispa que revienta. */
  readonly main: number
  /** De cada una: cuándo nace, lo que dura, cuánto mide respecto a las demás y cuál es su primer vuelo. Una de más, para saber dónde acaban los de la última. */
  readonly born: Float32Array
  /** De cada vuelo: a cuánto de nacer empieza, dónde, a qué velocidad (o, si ya está posada, hacia dónde mira el suelo), y si está posada. */
  readonly legs: Float32Array
}
export const LEG = 8

/** Un número de 0 a 1 que es siempre el mismo para la misma partícula. */
export function luck(seed: number, i: number, k: number): number {
  let h = Math.imul(i + 1, 0x9e3779b1) ^ Math.imul(k + 1, 0x85ebca6b) ^ Math.imul(seed + 1, 0xc2b2ae35)
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d)
  h = Math.imul(h ^ (h >>> 12), 0x297a2d39)
  return ((h ^ (h >>> 15)) >>> 0) / 4294967296
}
/** Para qué es cada uno de los de una partícula. Los que pasan de 20 son de quien las echa a volar (ops/particles.ts). */
const K = { drag: 0, weight: 1, sway: 2, way: 3, beat: 4, yaw: 5, turn: 6, axisZ: 7, axisA: 8, phase: 9, tone: 10, curl: 11, wide: 12, pace: 13, roll: 14, lean: 15 }

const TAU = 2 * Math.PI, WAVES = 5
type Wave = { readonly k: readonly [number, number, number]; readonly e: readonly [number, number, number]; readonly w: number; readonly at: number }
export type Air = { readonly waves: readonly Wave[]; readonly high: number; readonly gusts: readonly { readonly w: number; readonly at: number; readonly high: number }[] }
/** El aire por el que van: unas ondas que empujan de lado, sin juntar ni separar, y las rachas. Las que están cerca se mueven a la vez. */
export function airOf(m: Pick<Motes, "seed" | "swirl" | "eddy" | "gust">): Air {
  const waves: Wave[] = []
  for (let j = 0; j < WAVES; j++) {
    const z = 2 * luck(m.seed, j, 100) - 1, a = TAU * luck(m.seed, j, 101), r = Math.sqrt(1 - z * z), d = [r * Math.cos(a), r * Math.sin(a), z], b = TAU * luck(m.seed, j, 102)
    // Dos a escuadra con ella, y una mezcla de las dos
    const u = Math.abs(d[2]) < 0.9 ? [d[1], -d[0], 0] : [0, d[2], -d[1]], l = Math.hypot(u[0], u[1], u[2]), p = u.map((v) => v / l), q = [d[1] * p[2] - d[2] * p[1], d[2] * p[0] - d[0] * p[2], d[0] * p[1] - d[1] * p[0]]
    const long = m.eddy * (0.6 + 1.1 * luck(m.seed, j, 103)), k = TAU / long
    waves.push({ k: [d[0] * k, d[1] * k, d[2] * k], e: [0, 1, 2].map((c) => p[c] * Math.cos(b) + q[c] * Math.sin(b)) as unknown as Wave["e"], w: Math.max(0.2, 0.55 * m.swirl * k), at: TAU * luck(m.seed, j, 104) })
  }
  const gusts = [0.9, 2.1, 4.3].map((w, j) => ({ w: w * (0.8 + 0.4 * luck(m.seed, j, 105)), at: TAU * luck(m.seed, j, 106), high: m.gust * [0.6, 0.35, 0.2][j] }))
  return { waves, high: m.swirl / Math.sqrt(WAVES / 2), gusts }
}

/** Dónde está la partícula `i` a los `s` segundos de empezar el vuelo `leg`, y en `out` a partir de 3, a qué velocidad va. `t0`: cuándo empezó ese vuelo. */
export function flight(m: Motes, air: Air, i: number, legs: ArrayLike<number>, leg: number, t0: number, s: number, out: Float64Array): void {
  const o = leg * LEG, x = legs[o + 1], y = legs[o + 2], z = legs[o + 3]
  if (legs[o + 7]) { out[0] = x; out[1] = y; out[2] = z; out[3] = out[4] = out[5] = 0; return }
  const k = m.drag * (0.8 + 0.4 * luck(m.seed, i, K.drag)), fall = m.fall * (0.75 + 0.5 * luck(m.seed, i, K.weight)), [wx, wy, wz] = m.wind, uz = wz - fall
  const gone = Math.exp(-k * s), g = (1 - gone) / k, ax = legs[o + 4] - wx, ay = legs[o + 5] - wy, az = legs[o + 6] - uz
  let px = x + wx * s + ax * g, py = y + wy * s + ay * g, pz = z + uz * s + az * g, vx = wx + ax * gone, vy = wy + ay * gone, vz = uz + az * gone
  // Lo que pesa se nota menos en el aire: hasta que no va a su paso, los remolinos no lo llevan
  if (m.swirl > 0) for (const w of air.waves) {
    const at = w.k[0] * x + w.k[1] * y + w.k[2] * z + w.w * t0 + w.at, d = (air.high / w.w) * (Math.sin(at + w.w * s) - Math.sin(at)), v = air.high * Math.cos(at + w.w * s)
    px += w.e[0] * d; py += w.e[1] * d; pz += w.e[2] * d
    vx += w.e[0] * v; vy += w.e[1] * v; vz += w.e[2] * v
  }
  if (m.gust > 0) for (const u of air.gusts) {
    const d = (u.high / u.w) * (Math.sin(u.w * (t0 + s) + u.at) - Math.sin(u.w * t0 + u.at)), v = u.high * Math.cos(u.w * (t0 + s) + u.at)
    px += wx * d; py += wy * d; vx += wx * v; vy += wy * v
  }
  if (m.sway > 0) {
    // De lado a lado, y en cada extremo se frena y sube un poco: así cae una hoja
    const w = TAU * m.beat * (0.75 + 0.5 * luck(m.seed, i, K.beat)), a = m.sway * (0.6 + 0.8 * luck(m.seed, i, K.sway)), at = TAU * luck(m.seed, i, K.phase), dir = TAU * luck(m.seed, i, K.way), d = a * (Math.sin(at + w * s) - Math.sin(at)), v = a * w * Math.cos(at + w * s), lift = 0.22 * a
    px += Math.cos(dir) * d; py += Math.sin(dir) * d; pz += lift * (Math.cos(2 * at) - Math.cos(2 * (at + w * s)))
    vx += Math.cos(dir) * v; vy += Math.sin(dir) * v; vz += 2 * lift * w * Math.sin(2 * (at + w * s))
  }
  out[0] = px; out[1] = py; out[2] = pz; out[3] = vx; out[4] = vy; out[5] = vz
}

/** Lo que está cerrado un hueco entre la que muere y la que nace, como poco. Más de lo que dura abierto un obturador, dos veces. */
export const GAP = 0.09
export type Plan = {
  readonly m: Motes
  readonly air: Air
  readonly grain: Grain
  /** Cuántos huecos, y las de cada uno, por orden: de `first[h]` a `first[h + 1]` en `order`. */
  readonly holes: number
  readonly first: Uint32Array
  readonly order: Uint32Array
  readonly nv: number
  readonly FO: Int32Array
  readonly FV: Int32Array
  readonly FR: Uint16Array
  readonly FM: Uint16Array
  readonly corner: Uint32Array
  readonly vert: Uint32Array
  readonly triFace: Uint32Array
  /** Cuándo hay más a la vez, y cuándo ha acabado todo: en segundos desde que empieza. */
  readonly best: number
  /** Lo que baja y lo que sube de su centro la forma, para que se pose sobre lo que toca. */
  readonly low: number
  readonly high: number
  readonly over: number
  readonly most: number
}

/** Un montón que da siempre el menor. */
class Soonest {
  private a: { at: number; hole: number }[] = []
  get top(): { at: number; hole: number } | undefined { return this.a[0] }
  push(x: { at: number; hole: number }): void {
    const { a } = this
    let i = a.push(x) - 1
    for (let p = (i - 1) >> 1; i > 0 && a[p].at > x.at; p = (i - 1) >> 1) (a[i] = a[p]), (i = p)
    a[i] = x
  }
  pop(): void {
    const { a } = this, x = a.pop()!
    if (!a.length) return
    let i = 0
    for (;;) { let c = 2 * i + 1; if (c >= a.length) break; if (c + 1 < a.length && a[c + 1].at < a[c].at) c++; if (a[c].at >= x.at) break; a[i] = a[c]; i = c }
    a[i] = x
  }
}

const plans = new WeakMap<Motes, Plan>()
/** Quién ocupa cada hueco, y las caras. */
export function planOf(m: Motes): Plan {
  let p = plans.get(m)
  if (p) return p
  const n = m.born.length / 4 - 1, B = m.born, by = Uint32Array.from({ length: n }, (_, i) => i).sort((a, b) => B[a * 4] - B[b * 4] || a - b)
  const holes: number[][] = [], free = new Soonest()
  for (const i of by) {
    const from = B[i * 4], to = from + B[i * 4 + 1], h = free.top
    // Al dar la vuelta, la última de un hueco tiene que haberse ido antes de que vuelva la primera
    if (h && h.at + GAP <= from && (!m.loop || to + GAP <= B[holes[h.hole][0] * 4] + m.loop)) { free.pop(); holes[h.hole].push(i); free.push({ at: to, hole: h.hole }) }
    else { holes.push([i]); free.push({ at: to, hole: holes.length - 1 }) }
  }
  const first = new Uint32Array(holes.length + 1), order = new Uint32Array(n)
  let at = 0
  holes.forEach((l, h) => { first[h] = at; for (const i of l) order[at++] = i })
  first[holes.length] = at
  // Cuándo hay más: al nacer cada una, cuántas quedan
  const ends = Float64Array.from({ length: n }, (_, i) => B[i * 4] + B[i * 4 + 1]).sort()
  let best = 0, most = 0, dead = 0
  by.forEach((i, born) => { const t = B[i * 4]; while (dead < n && ends[dead] <= t) dead++; if (born + 1 - dead > most) (most = born + 1 - dead), (best = t) })
  const lives = by.reduce((s, i) => s + Math.min(3, B[i * 4 + 1]), 0) / Math.max(1, n), grain = m.kind === "own" ? m.own! : grainOf(m.kind), over = ends.reduce((a, e) => (e < FOREVER / 2 ? Math.max(a, e) : a), 0)
  const each = grain.P.length / 3, tris = grain.T.length / 3, all = holes.length * m.tones, nv = all * each, nf = all * tris
  const FO = new Int32Array(nf + 1), FV = new Int32Array(nf * 3), FM = new Uint16Array(nf), vert = new Uint32Array(nv), triFace = new Uint32Array(nf)
  for (let a = 0; a < all; a++) {
    const v = a * each, f = a * tris * 3, tone = a % m.tones
    for (let k = 0; k < grain.T.length; k++) FV[f + k] = v + grain.T[k]
    for (let k = 0; k < tris; k++) FM[a * tris + k] = tone * m.slots + grain.S[k]
  }
  for (let f = 0; f <= nf; f++) FO[f] = f * 3
  for (let v = 0; v < nv; v++) vert[v] = v
  for (let f = 0; f < nf; f++) triFace[f] = f
  let last = over
  for (let i = 0; i < n; i++) if (B[i * 4 + 1] > FOREVER / 2) last = Math.max(last, B[i * 4] + m.legs[(B[i * 4 + 7] - 1) * LEG] + 0.2)
  let low = 0, high = 0
  for (let k = 2; k < grain.P.length; k += 3) (low = Math.min(low, grain.P[k])), (high = Math.max(high, grain.P[k]))
  p = { m, air: airOf(m), grain, low, high, holes: holes.length, first, order, nv, FO, FV, FR: new Uint16Array(nf).fill(1), FM, corner: Uint32Array.from(FV), vert, triFace, best: m.loop ? 0 : best + 0.3 * lives, over: last, most }
  plans.set(m, p)
  return p
}
/** Las mismas con menos huecos, para quien no puede con todas: como mucho `nv` puntos. */
export function fewer(plan: Plan, nv: number): Plan {
  const each = plan.nv / plan.holes, holes = Math.max(1, Math.min(plan.holes, Math.floor(nv / each))), faces = (plan.FM.length / plan.holes) * holes
  if (holes === plan.holes) return plan
  const { FO, FV, FR, FM, corner, vert, triFace, first } = plan
  return { ...plan, holes, nv: holes * each, first: first.slice(0, holes + 1), FO: FO.slice(0, faces + 1), FV: FV.slice(0, faces * 3), FR: FR.slice(0, faces), FM: FM.slice(0, faces), corner: corner.slice(0, faces * 3), vert: vert.slice(0, holes * each), triFace: triFace.slice(0, faces) }
}
/** Lo que dura la que se queda donde ha caído. */
export const FOREVER = 1e6

const smooth = (a: number, b: number, x: number): number => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t) }
/** Los tonos de una en un instante: en cuál va, de 0 (lo más vivo) al último. */
function toneAt(m: Motes, i: number, s: number, life: number): number {
  const u = s / life, own = luck(m.seed, i, K.tone)
  if (m.shade === "blink") {
    // Un destello que sube deprisa y se va despacio, y luego nada
    const long = 1.6 + 1.6 * luck(m.seed, i, K.pace), p = (s / long + own) % 1
    return (m.tones - 1) * (1 - smooth(0, 0.12, p) * (1 - smooth(0.16, 0.62, p)))
  }
  if (m.shade === "ember") return (m.tones - 1) * Math.min(1, 0.75 * u ** 1.6 + 0.16 * (1 + Math.sin((7 + 9 * own) * s + 40 * own)) + 0.1 * own)
  return (m.tones - 1) * Math.min(1, u ** (0.7 + 0.7 * own) * (0.85 + 0.3 * own))
}

/** Lo que se comba cada una, para que no haya dos iguales; una piedra, lo alta que es. */
const curl = (m: Motes, i: number): number => (m.kind === "own" ? 1 : m.kind === "chip" ? 0.7 + 0.5 * luck(m.seed, i, K.curl) : 0.35 + 1.5 * luck(m.seed, i, K.curl))
/** Los tres ejes de una partícula suelta, dando vueltas. */
function turned(m: Motes, i: number, s: number, vx: number, vy: number, R: Float64Array): void {
  if (m.sway > 0) {
    // La que se balancea se inclina hacia donde va, y gira despacio sobre sí misma. Una de cada tres no se balancea: baja dando volteretas
    const w = TAU * m.beat * (0.75 + 0.5 * luck(m.seed, i, K.beat)), at = TAU * luck(m.seed, i, K.phase), dir = TAU * luck(m.seed, i, K.way), tip = luck(m.seed, i, K.roll) < 0.34 ? at + 1.7 * w * s : 0.95 * Math.cos(at + w * s) + 0.25 * Math.sin(1.7 * w * s + at) + 1.3 * (luck(m.seed, i, K.lean) - 0.5), yaw = TAU * (luck(m.seed, i, K.yaw) + m.spin * (luck(m.seed, i, K.turn) - 0.5) * 2 * s)
    const cd = Math.cos(dir), sd = Math.sin(dir), nx = Math.sin(tip) * cd, ny = Math.sin(tip) * sd, nz = Math.cos(tip), a = Math.cos(yaw), b = Math.sin(yaw)
    // Lo ancho y lo largo, tumbados en el plano que mira hacia n
    const ex = Math.cos(tip) * cd, ey = Math.cos(tip) * sd, ez = -Math.sin(tip), fx = -sd, fy = cd
    R[0] = a * ex + b * fx; R[1] = a * ey + b * fy; R[2] = a * ez
    R[3] = -b * ex + a * fx; R[4] = -b * ey + a * fy; R[5] = -b * ez
    R[6] = nx; R[7] = ny; R[8] = nz
    return
  }
  const z = 2 * luck(m.seed, i, K.axisZ) - 1, q = TAU * luck(m.seed, i, K.axisA), r = Math.sqrt(1 - z * z), x = r * Math.cos(q), y = r * Math.sin(q), a = TAU * (luck(m.seed, i, K.yaw) + m.spin * (0.4 + 1.2 * luck(m.seed, i, K.turn)) * s), c = Math.cos(a), d = Math.sin(a), e = 1 - c
  R[0] = c + x * x * e; R[1] = y * x * e + z * d; R[2] = z * x * e - y * d
  R[3] = x * y * e - z * d; R[4] = c + y * y * e; R[5] = z * y * e + x * d
  R[6] = x * z * e + y * d; R[7] = y * z * e - x * d; R[8] = c + z * z * e
}
/** Los tres ejes, a escuadra otra vez, con el tercero como mande. */
function squared(R: Float64Array): void {
  const l = Math.hypot(R[6], R[7], R[8]) || 1
  R[6] /= l; R[7] /= l; R[8] /= l
  let d = R[3] * R[6] + R[4] * R[7] + R[5] * R[8]
  R[3] -= d * R[6]; R[4] -= d * R[7]; R[5] -= d * R[8]
  d = Math.hypot(R[3], R[4], R[5])
  if (d < 1e-6) { const flat = Math.abs(R[8]) < 0.9; R[3] = flat ? R[7] : 0; R[4] = flat ? -R[6] : R[8]; R[5] = flat ? 0 : -R[7]; d = Math.hypot(R[3], R[4], R[5]) }
  R[3] /= d; R[4] /= d; R[5] /= d
  R[0] = R[4] * R[8] - R[5] * R[7]; R[1] = R[5] * R[6] - R[3] * R[8]; R[2] = R[3] * R[7] - R[4] * R[6]
}

const REGIONS = ["", "surface"]
/**
 * La malla en un instante: `t`, segundos de verdad desde que empieza. `held`: con las que hay en cada hueco en ese otro instante, y con el tono que llevan. Es lo
 * que pide un obturador abierto, de principio a fin las de la mitad: si en medio un hueco pasara de una a otra, sus triángulos irían del suelo al cielo; no se
 * verían, pero la tarjeta tendría que mirarlos a cada rayo, y la foto tardaba el triple.
 */
export function meshAt(plan: Plan, t: number, held = t): PolyMesh {
  const { m, air, grain, first, order, nv } = plan, B = m.born, legs = m.legs, each = grain.P.length / 3, P = new Float64Array(nv * 3), Q = new Float32Array(nv * 3), N = new Float32Array(nv * 3), X = new Float64Array(6), Y = new Float64Array(6), R = new Float64Array(9), F = new Float64Array(9), G = grain.P, H = grain.N, { flat } = m
  let v = 0
  for (let h = 0; h < plan.holes; h++) {
    // Cuál de las suyas toca: la última que ya ha nacido
    const a = first[h], b = first[h + 1]
    let now = held
    if (m.loop) { now = held - Math.floor(held / m.loop) * m.loop; if (now < B[order[a] * 4]) now += m.loop }
    let lo = a, hi = b - 1
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (B[order[mid] * 4] <= now) lo = mid; else hi = mid - 1 }
    let i = order[lo], s = now - B[i * 4], life = B[i * 4 + 1]
    let alive = s >= 0 && s < life
    if (!alive) {
      // Vacío: donde murió la última hasta la mitad del rato, y luego donde va a nacer la siguiente
      const next = lo + 1 < b ? order[lo + 1] : m.loop ? order[a] : i, until = lo + 1 < b ? B[next * 4] : m.loop ? B[next * 4] + m.loop : Infinity
      if (s >= life && now > (B[i * 4] + life + until) / 2) (i = next), (s = 0)
      else s = Math.max(0, Math.min(s, life))
      life = B[i * 4 + 1]
    }
    const tone = alive && m.tones > 1 ? Math.round(toneAt(m, i, s, life)) : 0
    if (alive && t !== held) { s += t - held; if (s < 0 || s >= life) (alive = false), (s = Math.max(0, Math.min(s, life))) }
    // En cuál de sus vuelos va
    const from = B[i * 4 + 3], to = B[i * 4 + 7]
    let leg = from
    while (leg + 1 < to && legs[(leg + 1) * LEG] <= s) leg++
    const since = s - legs[leg * LEG], t0 = B[i * 4] + legs[leg * LEG], rests = legs[leg * LEG + 7] > 0
    flight(m, air, i, legs, leg, t0, since, X)
    if (!alive) {
      for (let e = each * m.tones; e > 0; e--, v += 3) { P[v] = Q[v] = X[0]; P[v + 1] = Q[v + 1] = X[1]; P[v + 2] = Q[v + 2] = X[2]; N[v + 2] = 1 }
      continue
    }
    const u = s / life, forever = life > FOREVER / 2, shown = (m.fade[0] > 0 ? smooth(0, forever ? 0.12 : m.fade[0], forever ? s : u) : 1) * (m.fade[1] > 0 && !forever ? 1 - smooth(1 - m.fade[1], 1, u) : 1), size = m.size * B[i * 4 + 2] * shown
    let sx = size, sy = size, sz = size
    if (m.streak > 0 && !rests) {
      // El trazo: la cabeza donde va, y la cola por donde ha venido, sin pasar de donde salió
      const back = Math.min(m.streak, since)
      flight(m, air, i, legs, leg, t0, since - back, Y)
      const dx = X[0] - Y[0], dy = X[1] - Y[1], dz = X[2] - Y[2], long = Math.hypot(dx, dy, dz)
      if (long > 1e-9) (R[6] = dx), (R[7] = dy), (R[8] = dz)
      else (R[6] = X[3]), (R[7] = X[4]), (R[8] = X[5] || 1e-9)
      R[3] = 0; R[4] = 1; R[5] = 0
      squared(R)
      for (let c = 0; c < 3; c++) X[c] -= 0.5 * long * R[6 + c]
      sz = size + long
    } else if (rests) {
      const o = leg * LEG
      if (flat && leg > from) {
        // Al llegar al suelo se tumba, sin dar un salto
        const was = legs[o] - legs[o - LEG]
        flight(m, air, i, legs, leg - 1, B[i * 4] + legs[o - LEG], was, Y)
        turned(m, i, was, Y[3], Y[4], R)
        const w = smooth(0, 0.16, since), thick = sz * curl(m, i), up = R[8] * legs[o + 6] + R[7] * legs[o + 5] + R[6] * legs[o + 4] < 0 ? -1 : 1
        // Encima de lo que toca, caiga de cara o boca abajo
        const lift = w * thick * (up > 0 ? -plan.low : plan.high)
        for (let c = 0; c < 3; c++) (R[6 + c] = R[6 + c] * (1 - w) + up * legs[o + 4 + c] * w), (X[c] += lift * legs[o + 4 + c])
        squared(R)
      } else if (leg > from) turned(m, i, legs[o] - legs[o - LEG], 0, 0, R)
      else (R[6] = legs[o + 4]), (R[7] = legs[o + 5]), (R[8] = legs[o + 6]), (R[3] = 0), (R[4] = 1), (R[5] = 0), squared(R)
    } else {
      // Los botes no le cambian las vueltas de golpe: siguen por donde iban
      turned(m, i, m.sway > 0 ? since : s, X[3], X[4], R)
    }
    if (m.kind !== "own" && flat) (sx *= 0.82 + 0.36 * luck(m.seed, i, K.wide)), (sz *= curl(m, i))
    for (let c = 0; c < 3; c++) (F[c] = R[c] / (sx || 1)), (F[3 + c] = R[3 + c] / (sy || 1)), (F[6 + c] = R[6 + c] / (sz || 1))
    for (let k = 0; k < m.tones; k++) {
      if (k !== tone) { for (let e = each; e > 0; e--, v += 3) { P[v] = Q[v] = X[0]; P[v + 1] = Q[v + 1] = X[1]; P[v + 2] = Q[v + 2] = X[2]; N[v + 2] = 1 } continue }
      for (let e = 0; e < G.length; e += 3, v += 3) {
        const x = G[e] * sx, y = G[e + 1] * sy, z = G[e + 2] * sz, a = H[e], b = H[e + 1], c = H[e + 2], nx = F[0] * a + F[3] * b + F[6] * c, ny = F[1] * a + F[4] * b + F[7] * c, nz = F[2] * a + F[5] * b + F[8] * c, l = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1
        Q[v] = P[v] = X[0] + R[0] * x + R[3] * y + R[6] * z
        Q[v + 1] = P[v + 1] = X[1] + R[1] * x + R[4] * y + R[7] * z
        Q[v + 2] = P[v + 2] = X[2] + R[2] * x + R[5] * y + R[8] * z
        N[v] = nx / l; N[v + 1] = ny / l; N[v + 2] = nz / l
      }
    }
  }
  const mesh = new PolyMesh(P, plan.FO, plan.FV, plan.FR, plan.FM, REGIONS)
  adoptTriangles(mesh, 180, new TriBuffers(plan.corner, plan.vert, Q, N, plan.triFace, plan.FM))
  return mesh
}

/** Cuántas hay vivas en un instante. */
export function aliveAt(m: Motes, t: number): number {
  let n = 0
  for (let o = 0; o < m.born.length - 4; o += 4) { const s = m.loop ? (((t - m.born[o]) % m.loop) + m.loop) % m.loop : t - m.born[o]; if (s >= 0 && s < m.born[o + 1]) n++ }
  return n
}

/** Un metro en la unidad de Roblox, y lo que va de frenar a base de e a frenar a base de mitades, que es como lo cuenta su `Drag`. */
const STUD = 1 / 0.28, HALF = Math.LN2
/** Lo mismo dicho como lo pide el emisor de un motor de juegos: cuántas por segundo, cuánto viven, a qué velocidad y hacia dónde salen, y qué las frena y las lleva. */
export function emitterOf(m: Motes): Record<string, unknown> {
  const n = m.main, sg = (v: number): number => Number(v.toPrecision(3)), part = (l: number[], u: number): number => sg(l[Math.min(l.length - 1, Math.floor(u * l.length))] ?? 0), V: number[][] = [], lives: number[] = [], sizes: number[] = []
  let last = 0
  for (let i = 0; i < n; i++) {
    const o = m.born[i * 4 + 3] * LEG, landed = m.born[i * 4 + 7] - m.born[i * 4 + 3] > 1 ? m.legs[o + LEG] : Infinity
    last = Math.max(last, m.born[i * 4])
    lives.push(Math.min(m.born[i * 4 + 1], landed))
    sizes.push(m.size * m.born[i * 4 + 2])
    V.push([m.legs[o + 4], m.legs[o + 5], m.legs[o + 6]])
  }
  const speeds = V.map((v) => Math.hypot(v[0], v[1], v[2])).sort((a, b) => a - b), sum = V.reduce((s, v) => [s[0] + v[0], s[1] + v[1], s[2] + v[2]], [0, 0, 0]), l = Math.hypot(sum[0], sum[1], sum[2]) || 1, way = sum.map((v) => v / l)
  const open = V.map((v, i) => { const q = Math.hypot(v[0], v[1], v[2]); return q > 1e-6 ? (Math.acos(Math.max(-1, Math.min(1, (v[0] * way[0] + v[1] * way[1] + v[2] * way[2]) / q))) * 180) / Math.PI : 0 }).sort((a, b) => a - b)
  for (const x of [lives, sizes]) x.sort((a, b) => a - b)
  const rate = sg(n / (m.loop || Math.max(1 / 60, last))), life = [part(lives, 0.05), part(lives, 0.95)], speed = [part(speeds, 0.05), part(speeds, 0.95)], spread = part(open, 0.95), pull = [m.drag * m.wind[0], m.drag * m.wind[1], m.drag * (m.wind[2] - m.fall)], size = [part(sizes, 0.05), part(sizes, 0.95)]
  return {
    rate, life, speed, toward: way.map((v) => sg(v)), spread, drag: sg(m.drag), acceleration: pull.map(sg), size, ...(m.swirl ? { swirl: m.swirl } : {}), ...(m.sway ? { sway: sg(m.sway), beat: sg(m.beat) } : {}), ...(m.spin ? { spin: m.spin } : {}),
    // En Roblox, Y es arriba y el frente −Z
    roblox: { Rate: rate, Lifetime: life, Speed: speed.map((v) => sg(v * STUD)), SpreadAngle: [spread, spread], Drag: sg(m.drag / HALF), Acceleration: [pull[0], pull[2], -pull[1]].map((v) => sg(v * STUD)), Size: size.map((v) => sg(v * STUD)), ...(m.spin ? { RotSpeed: [-Math.round(360 * m.spin), Math.round(360 * m.spin)] } : {}) },
  }
}

/** Como va en un archivo de texto, y de vuelta. null si no está bien. */
const text = (a: Float32Array | Uint32Array | Uint16Array): string => Buffer.from(a.buffer, a.byteOffset, a.byteLength).toString("base64")
export const packedMotes = (m: Motes): unknown => ({ ...m, born: text(m.born), legs: text(m.legs), ...(m.own ? { own: { P: text(m.own.P), N: text(m.own.N), T: text(m.own.T), S: text(m.own.S) } } : {}) })
export function unpackedMotes(raw: any): Motes | null {
  const n = (v: unknown, a: number, b: number): boolean => typeof v === "number" && v >= a && v <= b
  const list = <T extends Float32Array | Uint32Array | Uint16Array>(v: unknown, as: { new (b: ArrayBuffer): T; BYTES_PER_ELEMENT: number }): T | null => {
    if (v instanceof (as as unknown as Function)) return v as T
    if (typeof v !== "string") return null
    const b = Uint8Array.from(Buffer.from(v, "base64"))
    return b.length % as.BYTES_PER_ELEMENT ? null : new as(b.buffer)
  }
  if (!raw || !(raw.kind === "own" || isKind(raw.kind)) || !["cool", "ember", "blink"].includes(raw.shade)) return null
  const { kind, slots, size, flat, drag, fall, wind, gust, swirl, eddy, sway, beat, spin, streak, fade, tones, shade, seed, loop, main } = raw
  const ok = Number.isInteger(slots) && n(slots, 1, 64) && n(size, 1e-6, 1e3) && typeof flat === "boolean" && n(drag, 1e-3, 1e3) && n(fall, -1e3, 1e3) && Array.isArray(wind) && wind.length === 3 && wind.every((x: unknown) => n(x, -1e3, 1e3)) && n(gust, 0, 1) && n(swirl, 0, 100) && n(eddy, 1e-3, 1e4) && n(sway, 0, 100) && n(beat, 0, 100) && n(spin, 0, 100) && n(streak, 0, 1) && Array.isArray(fade) && fade.length === 2 && fade.every((x: unknown) => n(x, 0, 1)) && Number.isInteger(tones) && n(tones, 1, 16) && Number.isInteger(seed) && n(loop, 0, 1e4) && Number.isInteger(main)
  if (!ok) return null
  const born = list(raw.born, Float32Array), legs = list(raw.legs, Float32Array)
  if (!born || !legs || born.length < 8 || born.length % 4 || legs.length % LEG || !born.every(Number.isFinite) || !legs.every(Number.isFinite)) return null
  for (let i = 0; i < born.length - 4; i += 4) if (!Number.isInteger(born[i + 3]) || !(born[i + 7] > born[i + 3]) || !(born[i + 1] > 0)) return null
  if (born[3] !== 0 || born[born.length - 1] * LEG !== legs.length || main < 1 || main > born.length / 4 - 1) return null
  let own: Grain | undefined
  if (kind === "own") {
    const P = list(raw.own?.P, Float32Array), N = list(raw.own?.N, Float32Array), T = list(raw.own?.T, Uint32Array), S = list(raw.own?.S, Uint16Array)
    if (!P || !N || !T || !S || P.length % 3 || P.length !== N.length || !T.length || T.length !== S.length * 3 || !T.every((v) => v < P.length / 3) || !S.every((v) => v < slots)) return null
    own = { P, N, T, S }
  }
  return { kind, ...(own ? { own } : {}), slots, size, flat, drag, fall, wind: wind as unknown as Motes["wind"], gust, swirl, eddy, sway, beat, spin, streak, fade: fade as unknown as Motes["fade"], tones, shade, seed, loop, main, born, legs }
}
