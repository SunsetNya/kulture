// Un cuerpo que pesa. Cada hueso es un sólido con su masa y lo que le cuesta girar, cogido al de encima por su articulación, con un músculo que tira de él
// hacia donde lo pone la animación. Lo que se mueve de golpe se queda atrás, se pasa y se asienta, y lo que hace un brazo lo nota el pecho: no hay
// que decir cuánto se retrasa cada cosa, sale de lo que pesa. Con los músculos flojos y el suelo debajo, es un cuerpo que cae.
//
// Cada paso se corrigen las posiciones y de ellas salen las velocidades (Müller y otros, «Detailed Rigid Body Simulation with Extended Position Based
// Dynamics», 2020): aguanta músculos muy tiesos sin explotar, y un cuerpo entero son microsegundos.

import { AIR_WEIGHT, type Field } from "../core/force.ts"
import { type Mat4, type Vec3, m4, v3 } from "../math/vec.ts"
import { type Bone, type Pose, type Quat, QI, evalPose, qbetween, qconj, qfromAxes, qmul, qnorm, qrot } from "./rig.ts"
import type { Limits } from "./limits.ts"

/** Un hueso que pesa. `at`: dónde tiene el peso, de su cabeza (0) a su punta (1). `thick`: su grueso, de su eje a la piel. */
export type Lump = { readonly bone: string; readonly mass: number; readonly at: number; readonly thick: number }
/** Cómo tira el músculo de un hueso: cuántas veces por segundo iría y vendría suelto, y lo que se frena (1, sin pasarse). */
export type Muscle = { readonly rate: number; readonly damp: number }
/** Cómo está el esqueleto en un instante: su pose y su sitio en el mundo. */
export type Moment = { readonly pose: Pose; readonly world: Mat4 }
/** Un golpe: en qué hueso, cuándo, y el empujón (masa por velocidad, en kg·m/s). */
export type Blow = { readonly bone: string; readonly t: number; readonly push: Vec3; readonly at?: Vec3 }
/** Lo que hay alrededor: de un punto, lo que está metido (positivo) y hacia dónde se sale. */
export type Around = (p: Vec3, r: number) => { readonly deep: number; readonly n: Vec3 } | null
export type Heft = {
  readonly bones: readonly Bone[]
  readonly lumps: readonly Lump[]
  readonly limits?: Limits | undefined
  /** Los que van clavados a la animación (la cadera y las piernas de quien pisa). */
  readonly held: ReadonlySet<string>
  /** El músculo de un hueso en un instante; con 0 no tira. */
  readonly muscle: (bone: string, t: number) => Muscle
  /** m/s²; cero si la animación ya cuenta con el peso. */
  readonly gravity?: number
  readonly around?: Around | undefined
  /** Las fuerzas de la escena que nota (core/force.ts). */
  readonly field?: Field | null
  readonly rub?: number
  /** Que un brazo no atraviese el pecho ni una pierna la otra. */
  readonly solid?: boolean
  readonly blows?: readonly Blow[]
}
export type Frame = { readonly pose: Pose; readonly deltas: Map<string, Quat> }

const SUB = 12, Y: Vec3 = [0, 1, 0], RAD = Math.PI / 180
const spin = (q: Quat, w: Vec3, k: number): Quat => { const [x, y, z] = [w[0] * k * 0.5, w[1] * k * 0.5, w[2] * k * 0.5], d = qmul([x, y, z, 0], q); return qnorm([q[0] + d[0], q[1] + d[1], q[2] + d[2], q[3] + d[3]]) }
/** El giro como vector: su eje por lo que gira, por el camino corto. */
const turnOf = (q: Quat): Vec3 => { const s = q[3] < 0 ? -1 : 1, l = Math.hypot(q[0], q[1], q[2]); if (l < 1e-9) return [2 * s * q[0], 2 * s * q[1], 2 * s * q[2]]; const a = (2 * Math.atan2(l, s * q[3]) * s) / l; return [q[0] * a, q[1] * a, q[2] * a] }
/** El giro de una matriz de sitio, sin su tamaño. */
const turnIn = (m: Mat4): Quat => { const c = (k: number): Vec3 => v3.norm([m[k], m[k + 1], m[k + 2]]); return qfromAxes(c(0), c(4), c(8)) }

/** Un cuerpo en marcha. `step` lo lleva al fotograma siguiente. */
export class Weighty {
  private readonly how: Heft
  private readonly index: Map<string, number>
  private readonly part: { i: number; up: number; w: number; I: Vec3; long: number; at: number; thick: number; held: boolean; near: number[] }[] = []
  /** De cada hueso, qué parte lo lleva: él mismo o el primero de encima que pese. */
  private readonly owner: number[]
  X: Vec3[] = []
  Q: Quat[] = []
  V: Vec3[] = []
  W: Vec3[] = []
  t = 0
  private last: Moment
  private goal: ReturnType<Weighty["placed"]>
  /** Lo más que se ha apartado un hueso de la animación, en grados. */
  most = 0

  constructor(how: Heft, start: Moment, before: Moment = start, dt = 1 / 30) {
    this.how = how
    const { bones, lumps } = how, index = (this.index = new Map(bones.map((b, i) => [b.name, i]))), size = v3.len([start.world[0], start.world[1], start.world[2]]) || 1
    const owner = (this.owner = new Array<number>(bones.length).fill(-1)), heavy = new Map(lumps.map((l) => [l.bone, l]))
    bones.forEach((b, i) => {
      const up = b.parent === null ? -1 : owner[index.get(b.parent)!], l = heavy.get(b.name)
      if (!l) return void (owner[i] = up)
      // Un rodillo macizo de ese largo y ese grueso
      const long = v3.dist(b.head, b.tail) * size, thick = l.thick * size, held = how.held.has(b.name), across = (l.mass * (3 * thick * thick + long * long)) / 12, along = (l.mass * thick * thick) / 2
      owner[i] = this.part.push({ i, up, w: held ? 0 : 1 / l.mass, I: held ? [0, 0, 0] : [1 / across, 1 / along, 1 / across], long, at: l.at, thick, held, near: [] }) - 1
    })
    this.last = start
    this.goal = this.placed(start)
    const was = before === start ? this.goal : this.placed(before)
    if (how.solid) this.pairUp()
    this.X = this.goal.com.slice()
    this.Q = this.goal.q.slice()
    this.V = this.X.map((x, k) => v3.scale(v3.sub(x, was.com[k]), 1 / dt))
    this.W = this.Q.map((q, k) => v3.scale(turnOf(qmul(q, qconj(was.q[k]))), 1 / dt))
  }

  /** Las parejas que pueden chocar entre sí, y lo cerca que pueden estar: lo que se tocan de suyo al empezar no cuenta. */
  private readonly pairs: [number, number, number][] = []
  private pairUp(): void {
    const { part, goal } = this, kin = (a: number, b: number): boolean => part[b].up === a || part[a].up === b || (part[a].up === part[b].up && part[a].up >= 0)
    for (let a = 0; a < part.length; a++) for (let b = a + 1; b < part.length; b++) {
      if (kin(a, b) || (part[a].held && part[b].held)) continue
      const ends = (k: number): [Vec3, Vec3] => { const y = qrot(goal.q[k], Y); return [goal.head[k], v3.add(goal.head[k], v3.scale(y, part[k].long))] }, [a0, a1] = ends(a), [b0, b1] = ends(b), [u, v] = nearestOn(a0, a1, b0, b1), now = v3.dist(v3.lerp(a0, a1, u), v3.lerp(b0, b1, v))
      this.pairs.push([a, b, Math.min(0.92 * (part[a].thick + part[b].thick), now)])
    }
  }
  /** Lo más que se ha movido una punta de un hueso desde que estaban así (lo que dio `spots` entonces). */
  spots(): Vec3[] { return this.part.flatMap((p, k) => [0, 1].map((e) => v3.add(this.X[k], qrot(this.Q[k], [0, (e - p.at) * p.long, 0])))) }
  /** Dónde pone la animación cada parte, en el mundo. */
  private placed({ pose, world }: Moment): { q: Quat[]; com: Vec3[]; head: Vec3[] } {
    const p = evalPose(this.how.bones, pose), turn = turnIn(world), q = this.part.map(({ i }) => qmul(turn, p.q[i])), head = this.part.map(({ i }) => m4.point(world, p.head[i]))
    return { q, head, com: this.part.map(({ i, at }) => m4.point(world, v3.lerp(p.head[i], p.tail[i], at))) }
  }

  /** Lo que cuesta girar todo lo que cuelga de una articulación: de ahí sale lo fuerte que es su músculo. */
  private burden(k: number): number {
    const pivot = this.goal.head[k]
    let sum = 0
    for (let j = k; j < this.part.length; j++) {
      let u = j
      while (u > k) u = this.part[u].up
      if (u !== k || !this.part[j].w) continue
      const d = v3.dist(this.goal.com[j], pivot)
      sum += 1 / this.part[j].I[0] + (d * d) / this.part[j].w
    }
    return sum
  }

  /** Aprieta o gira dos partes para que se cumpla algo. `n`: hacia dónde; `c`: cuánto falta. */
  private shove(a: number, b: number, ra: Vec3, rb: Vec3, n: Vec3, c: number, soft: number): number {
    const wa = a < 0 ? 0 : this.weigh(a, ra, n), wb = b < 0 ? 0 : this.weigh(b, rb, n)
    if (wa + wb + soft <= 0) return 0
    const l = c / (wa + wb + soft)
    if (a >= 0) this.nudge(a, ra, v3.scale(n, l))
    if (b >= 0) this.nudge(b, rb, v3.scale(n, -l))
    return l
  }
  private weigh(k: number, r: Vec3, n: Vec3): number { const c = v3.cross(r, n); return this.part[k].w + v3.dot(c, this.light(k, c)) }
  /** Lo que gira una parte por cada empujón de giro. */
  private light(k: number, v: Vec3): Vec3 { const { I, held } = this.part[k]; if (held) return [0, 0, 0]; const l = qrot(qconj(this.Q[k]), v); return qrot(this.Q[k], [l[0] * I[0], l[1] * I[1], l[2] * I[2]]) }
  private nudge(k: number, r: Vec3, p: Vec3): void {
    if (this.part[k].held) return
    this.X[k] = v3.add(this.X[k], v3.scale(p, this.part[k].w))
    this.Q[k] = spin(this.Q[k], this.light(k, v3.cross(r, p)), 1)
  }
  private twirl(a: number, b: number, d: Vec3, soft: number): void {
    const l = v3.len(d)
    if (l < 1e-9) return
    const n = v3.scale(d, 1 / l), wa = a < 0 ? 0 : v3.dot(n, this.light(a, n)), wb = v3.dot(n, this.light(b, n))
    if (wa + wb <= 0) return
    const p = v3.scale(n, l / (wa + wb + soft))
    if (a >= 0 && !this.part[a].held) this.Q[a] = spin(this.Q[a], this.light(a, p), 1)
    if (!this.part[b].held) this.Q[b] = spin(this.Q[b], this.light(b, p), -1)
  }

  /** Avanza `dt` segundos, hasta donde la animación está así. */
  step(now: Moment, dt: number): Frame {
    const { how, part } = this, h = dt / SUB, { limits, around, blows = [] } = how, g = how.gravity ?? 0, rub = how.rub ?? 0.7, joints = part.flatMap((p, k) => (p.up >= 0 && !p.held ? [k] : [])), burden = joints.map((k) => this.burden(k)), frozen = this.last.pose === now.pose && same(this.last.world, now.world)
    // Las parejas que en este fotograma podrían llegar a tocarse
    const { field } = how
    if (field) {
      field.at(this.t)
      part.forEach((p, k) => {
        if (p.held) return
        const [x, y, z] = this.X[k], a = [0, 0, 0], u = [0, 0, 0]
        if (field.pulls) field.pull(x, y, z, a)
        // El aire da en lo que asoma: su largo por su grueso
        if (field.airy) { field.air(x, y, z, u); for (let e = 0; e < 3; e++) u[e] -= this.V[k][e]; const q = 0.5 * AIR_WEIGHT * 1.1 * p.long * 2 * p.thick * p.w * Math.hypot(u[0], u[1], u[2]), s = q / (1 + q * dt); for (let e = 0; e < 3; e++) a[e] += u[e] * s }
        const thick = field.thicks ? Math.exp(-field.thick(x, y, z) * dt) : 1
        this.V[k] = v3.scale(v3.add(this.V[k], v3.scale(a as unknown as Vec3, dt)), thick)
        if (thick < 1) this.W[k] = v3.scale(this.W[k], thick)
      })
    }
    const close = how.solid ? this.pairs.filter(([a, b, room]) => v3.dist(this.X[a], this.X[b]) < 0.5 * (part[a].long + part[b].long) * 1.3 + room + 1.5 * dt * v3.dist(this.V[a], this.V[b])) : []
    for (let s = 1; s <= SUB; s++) {
      const u = s / SUB, t = this.t + h, to = frozen ? this.goal : this.placed({ pose: between(this.last.pose, now.pose, u), world: mixed(this.last.world, now.world, u) }), goal = this.goal, x0 = this.X.slice(), q0 = this.Q.slice()
      for (const b of blows) if (b.t >= this.t - 1e-9 && b.t < t - 1e-9) {
        const k = this.owner[this.index.get(b.bone)!]
        if (k >= 0 && !part[k].held) { const r = b.at ? v3.sub(b.at, this.X[k]) : ([0, 0, 0] as Vec3); this.V[k] = v3.add(this.V[k], v3.scale(b.push, part[k].w)); this.W[k] = v3.add(this.W[k], this.light(k, v3.cross(r, b.push))) }
      }
      part.forEach((p, k) => {
        if (p.held) { this.X[k] = to.com[k]; this.Q[k] = to.q[k]; return }
        this.V[k] = [this.V[k][0], this.V[k][1], this.V[k][2] - g * h]
        this.X[k] = v3.add(this.X[k], v3.scale(this.V[k], h))
        this.Q[k] = spin(this.Q[k], this.W[k], h)
      })
      const had = around ? this.stir() : null
      joints.forEach((k, n) => {
        const p = part[k], a = p.up, m = how.muscle(how.bones[p.i].name, t)
        // El músculo: hacia el giro que tiene respecto al de encima en la animación
        if (m.rate > 0) {
          const want = qmul(this.Q[a], qmul(qconj(to.q[a]), to.q[k])), w = 2 * Math.PI * m.rate
          this.twirl(a, k, turnOf(qmul(this.Q[k], qconj(want))), 1 / (burden[n] * w * w * h * h))
        }
        if (limits) this.bound(k, limits, 1 / (burden[n] * 400 * h * h))
      })
      // Las articulaciones, dos veces: de abajo arriba y de arriba abajo, que un tirón en la mano llegue al hombro
      for (const order of [joints.slice().reverse(), joints]) for (const k of order) {
        const p = part[k], a = p.up, ra = qrot(this.Q[a], qrot(qconj(to.q[a]), v3.sub(to.head[k], to.com[a]))), rb = qrot(this.Q[k], [0, -p.at * p.long, 0]), d = v3.sub(v3.add(this.X[k], rb), v3.add(this.X[a], ra)), l = v3.len(d)
        if (l > 1e-9) this.shove(a, k, ra, rb, v3.scale(d, 1 / l), l, 0)
      }
      const touch: { k: number; r: Vec3; n: Vec3; f: number }[] = []
      for (const [a, b, room] of close) {
        // Dos rodillos: lo más cerca que están sus ejes
        const [pa, pb] = [part[a], part[b]], end = (k: number, e: number): Vec3 => v3.add(this.X[k], qrot(this.Q[k], [0, (e - part[k].at) * part[k].long, 0])), a0 = end(a, 0), a1 = end(a, 1), b0 = end(b, 0), b1 = end(b, 1), [ua, ub] = nearestOn(a0, a1, b0, b1), qa = v3.lerp(a0, a1, ua), qb = v3.lerp(b0, b1, ub), d = v3.sub(qa, qb), l = v3.len(d), deep = room - l
        if (deep <= 0 || l < 1e-6 || (pa.held && pb.held)) continue
        this.shove(a, b, v3.sub(qa, this.X[a]), v3.sub(qb, this.X[b]), v3.scale(d, 1 / l), deep, 0)
      }
      if (around) part.forEach((p, k) => {
        if (p.held) return
        for (const e of p.long > 1.2 * p.thick ? [0, 0.5, 1] : [0.5]) {
          const r = qrot(this.Q[k], [0, (e - p.at) * p.long, 0]), hit = around(v3.add(this.X[k], r), p.thick)
          if (!hit || hit.deep <= 0) continue
          const rim = v3.add(r, v3.scale(hit.n, -p.thick)), f = this.shove(k, -1, rim, [0, 0, 0], hit.n, hit.deep, 0)
          touch.push({ k, r: rim, n: hit.n, f })
          // Lo que pisa no resbala mientras el roce dé de sí
          const from = v3.add(x0[k], qrot(q0[k], qrot(qconj(this.Q[k]), rim))), slid = v3.sub(v3.add(this.X[k], rim), from), side = v3.sub(slid, v3.scale(hit.n, v3.dot(slid, hit.n))), l = v3.len(side)
          if (l > 1e-9) { const n = v3.scale(side, -1 / l), wn = this.weigh(k, rim, n), full = l / wn; this.nudge(k, rim, v3.scale(n, Math.min(full, rub * f))) }
        }
      })
      part.forEach((_, k) => {
        this.V[k] = v3.scale(v3.sub(this.X[k], x0[k]), 1 / h)
        this.W[k] = v3.scale(turnOf(qmul(this.Q[k], qconj(q0[k]))), 1 / h)
      })
      // El freno: hacia lo que gira la articulación en la animación
      joints.forEach((k, n) => {
        const p = part[k], a = p.up, m = how.muscle(how.bones[p.i].name, t), rel = (q: Quat[], j: number): Quat => qmul(qconj(q[a]), q[j]), own = v3.scale(turnOf(qmul(rel(to.q, k), qconj(rel(goal.q, k)))), 1 / h), want = v3.add(this.W[a], qrot(this.Q[a], own)), d = v3.sub(want, this.W[k]), l = v3.len(d), c = 2 * Math.max(m.damp * 2 * Math.PI * m.rate, 0.2) * burden[n] * h
        if (l < 1e-9 || !(c > 0)) return
        const e = v3.scale(d, 1 / l), wa = v3.dot(e, this.light(a, e)), wb = v3.dot(e, this.light(k, e)), f = Math.min(c * l, l / (wa + wb || 1))
        this.W[k] = v3.add(this.W[k], this.light(k, v3.scale(e, f)))
        if (!part[a].held) this.W[a] = v3.sub(this.W[a], this.light(a, v3.scale(e, f)))
      })
      // Lo que choca no bota: se queda sin la velocidad con la que entraba
      for (const { k, r, n } of touch) { const v = v3.dot(v3.add(this.V[k], v3.cross(this.W[k], r)), n); if (v > 0) { const f = -v / this.weigh(k, r, n); this.V[k] = v3.add(this.V[k], v3.scale(n, f * part[k].w)); this.W[k] = v3.add(this.W[k], this.light(k, v3.cross(r, v3.scale(n, f)))) } }
      // Ni una articulación ni un golpe dan energía: solo la quitan o la pasan de un hueso a otro. Los topes, corregidos uno tras otro, sí la daban, y un cuerpo tendido no paraba.
      // En el aire se le quita a lo que se mueven las partes entre sí; el conjunto sigue su parábola
      if (had) {
        const now = this.stir(), free = !touch.length, most = free ? had.own : had.own + had.whole, got = free ? now.own : now.own + now.whole
        if (got > most * (1 + 1e-6) && got > 1e-9) { const f = Math.sqrt(most / got), base = free ? now.v : ([0, 0, 0] as Vec3); part.forEach((_, k) => { this.V[k] = v3.add(base, v3.scale(v3.sub(this.V[k], base), f)); this.W[k] = v3.scale(this.W[k], f) }) }
      }
      // La carne no es una bola de billar: lo que ya casi no se mueve y toca algo, se para
      if (around && touch.length) part.forEach((p, k) => {
        const slow = v3.len(this.V[k]) + v3.len(this.W[k]) * 0.5 * p.long
        if (slow < 0.35) { const f = Math.max(0, 1 - 14 * h * (1 - slow / 0.35)); this.V[k] = v3.scale(this.V[k], f); this.W[k] = v3.scale(this.W[k], f) }
      })
      this.goal = to
      this.t = t
    }
    this.last = now
    return this.read(now)
  }

  /** La energía que lleva: la del conjunto, la de sus partes entre sí, y a qué velocidad va el conjunto. */
  private stir(): { whole: number; own: number; v: Vec3 } {
    let v: Vec3 = [0, 0, 0], m = 0, own = 0
    this.part.forEach((p, k) => { if (p.w) (v = v3.add(v, v3.scale(this.V[k], 1 / p.w))), (m += 1 / p.w) })
    v = v3.scale(v, 1 / (m || 1))
    this.part.forEach((p, k) => {
      if (!p.w) return
      const d = v3.sub(this.V[k], v), l = qrot(qconj(this.Q[k]), this.W[k])
      own += v3.dot(d, d) / p.w + (l[0] * l[0]) / p.I[0] + (l[1] * l[1]) / p.I[1] + (l[2] * l[2]) / p.I[2]
    })
    return { whole: m * v3.dot(v, v), own, v }
  }

  /** Lo que no pasa del tope de su articulación. */
  private bound(k: number, limits: Limits, stiff: number): void {
    const p = this.part[k], a = p.up, b = this.how.bones[p.i], limit = limits[b.name]
    if (!limit) return
    const rest = restTurns(this.how.bones), qa = this.Q[a], ra = rest[this.part[a].i], frame = qmul(qa, qconj(ra)), d = qrot(this.Q[k], Y)
    if (limit.hinge) {
      const along = qrot(qa, Y), f = v3.norm(v3.sub(qrot(frame, limit.hinge), v3.scale(along, v3.dot(qrot(frame, limit.hinge), along)))), axis = v3.cross(along, f), [lo, hi] = limit.range ?? [0, 150], off = v3.dot(d, axis)
      // Solo se dobla en su plano…
      if (Math.abs(off) > 0.02) this.twirl(a, k, turnOf(qbetween(v3.norm(v3.sub(d, v3.scale(axis, off))), d)), 0)
      const e = qrot(this.Q[k], Y), bend = Math.atan2(v3.dot(e, f), v3.dot(e, along)) / RAD, over = bend < lo ? bend - lo : bend > hi ? bend - hi : 0
      if (over) this.twirl(a, k, v3.scale(axis, over * RAD), 0)
      return
    }
    if (limit.cone === undefined) return
    const c = qrot(frame, v3.norm(limit.around ?? qrot(rest[p.i], Y))), ang = Math.acos(Math.min(1, Math.max(-1, v3.dot(c, d)))) / RAD
    if (ang > limit.cone) { const n = v3.cross(c, d), l = v3.len(n); if (l > 1e-6) this.twirl(a, k, v3.scale(n, ((ang - limit.cone) * RAD) / l), 0) }
    // Con el hueso vuelto casi del revés no se sabe cuánto ha girado sobre sí mismo: ahí no se mira. Y es un muelle, no un tope: el plano en que se dobla la rodilla puede pedir lo contrario, y dos topes que se pelean se dan energía
    if (limit.twist && v3.dot(qrot(qmul(frame, rest[p.i]), Y), d) > -0.8) {
      const swing = qbetween(qrot(qmul(frame, rest[p.i]), Y), qrot(this.Q[k], Y)), t = turnOf(qmul(qconj(qmul(swing, qmul(frame, rest[p.i]))), this.Q[k]))[1] / RAD, over = t < limit.twist[0] ? t - limit.twist[0] : t > limit.twist[1] ? t - limit.twist[1] : 0
      if (over) this.twirl(a, k, v3.scale(qrot(this.Q[k], Y), over * RAD), stiff)
    }
  }

  /** La pose de ahora, y lo que se aparta cada hueso de la animación. */
  private read({ pose, world }: Moment): Frame {
    const { bones } = this.how, back = qconj(turnIn(world)), away = m4.invert(world), deltas = new Map<string, Quat>()
    let out: Pose = pose
    this.part.forEach((p, k) => {
      if (p.held) return
      const b = bones[p.i], at = evalPose(bones, out), q = qnorm(qmul(qconj(at.frame[p.i]), qmul(back, this.Q[k]))), was = pose[b.name]?.q ?? QI, d = qnorm(qmul(qconj(was), q))
      deltas.set(b.name, d)
      this.most = Math.max(this.most, (2 * Math.acos(Math.min(1, Math.abs(d[3])))) / RAD)
      let own = { ...out[b.name], q }
      if (p.up < 0) {
        // La raíz va suelta: también cambia de sitio
        const head = m4.point(away, v3.add(this.X[k], qrot(this.Q[k], [0, -p.at * p.long, 0]))), off = qrot(qconj(at.frame[p.i]), v3.sub(head, at.head[p.i])), t = out[b.name]?.t ?? ([0, 0, 0] as Vec3), f = at.frameScale[p.i] || 1
        own = { ...own, t: v3.add(t, v3.scale(off, 1 / f)) }
      }
      out = { ...out, [b.name]: own }
    })
    return { pose: out, deltas }
  }
}

/** En qué parte de cada segmento (0 a 1) están los dos puntos más cercanos entre sí. */
function nearestOn(a0: Vec3, a1: Vec3, b0: Vec3, b1: Vec3): [number, number] {
  const d1 = v3.sub(a1, a0), d2 = v3.sub(b1, b0), r = v3.sub(a0, b0), a = v3.dot(d1, d1) || 1e-12, e = v3.dot(d2, d2) || 1e-12, f = v3.dot(d2, r), c = v3.dot(d1, r), b = v3.dot(d1, d2), den = a * e - b * b, cl = (x: number): number => Math.min(1, Math.max(0, x))
  let s = den > 1e-12 ? cl((b * f - c * e) / den) : 0
  const t = cl((b * s + f) / e)
  s = cl((b * t - c) / a)
  return [s, t]
}
const turns = new WeakMap<readonly Bone[], Quat[]>()
const restTurns = (bones: readonly Bone[]): Quat[] => { let r = turns.get(bones); if (!r) turns.set(bones, (r = evalPose(bones, {}).q)); return r }
/** A medio camino entre dos poses y entre dos sitios muy cercanos. */
function between(a: Pose, b: Pose, u: number): Pose {
  if (a === b || u >= 1) return b
  const out: { [k: string]: Pose[string] } = {}
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const p = a[k], q = b[k], A = p?.q ?? QI, B = q?.q ?? QI, s = A[0] * B[0] + A[1] * B[1] + A[2] * B[2] + A[3] * B[3] < 0 ? -1 : 1, t = p?.t || q?.t ? v3.lerp(p?.t ?? [0, 0, 0], q?.t ?? [0, 0, 0], u) : undefined
    out[k] = { ...(q ?? p), q: qnorm([0, 1, 2, 3].map((i) => A[i] + (s * B[i] - A[i]) * u) as unknown as Quat), ...(t ? { t } : {}) }
  }
  return out
}
const same = (a: Mat4, b: Mat4): boolean => a === b || a.every((x, i) => x === b[i])
const mixed = (a: Mat4, b: Mat4, u: number): Mat4 => (a === b ? b : (a.map((x, i) => x + (b[i] - x) * u) as unknown as Mat4))
