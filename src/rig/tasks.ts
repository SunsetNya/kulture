// Lo que hacen unos huesos encima de su animación: una mano que llega a un sitio y se queda en él aunque se mueva, una cabeza que
// mira a algo, un hueso que apunta o que gira. El cuerpo ayuda: si al brazo no le llega, el tronco se echa hacia allí y, si está
// abajo, se agacha, con los pies donde estaban.
//
// Es función del tiempo, como lo demás: cada encargo entra y se va poco a poco desde donde la animación lleve el hueso en ese mismo
// instante, y nada mira el fotograma de antes. Con el encargo a cero, la pose es justo la de la animación.

import { type Mat4, type Vec3, m4, v3, hypot2 } from "../math/vec.ts"
import { type Move, type Spot, isRiding, pace, progress } from "../core/motion.ts"
import { type Pose, type Posed, type Quat, type RigDef, QI, evalPose, kept, moveWorld, qaxis, qbetween, qconj, qfromAxes, qmul, qnorm, qrot, qslerp, rotateWorld, tall } from "./rig.ts"
import { type Body, bodyOf } from "./gait.ts"
import { enforce, fallsTo } from "./limits.ts"
import { feetOf } from "./plant.ts"
import { type Plant, folds, natural, settle, tautness } from "./play.ts"
import { type Curl, blendCurl, handOf, palmAt, withCurl } from "./fingers.ts"
import { between, midway } from "./limb.ts"

/** Lo que unos encargos preguntan a la escena. */
export type TaskStage = {
  /**
   * El espacio de un sitio, visto desde el esqueleto, en un instante; null si ya no existe aquello a lo que va pegado. `mine`: los
   * huesos que lo buscan. Si son ellos los que lo llevan cogido, donde estaba al cogerlo: si no, se perseguirían. `plain`: para lo
   * que va pegado a este mismo cuerpo, la pose que hay que mirar, en vez de volver a preguntar por la de ese instante.
   */
  frame(s: Spot, t: number, mine: ReadonlySet<string>, plain?: Pose): Mat4 | null
  /** El hueso de este mismo esqueleto del que depende un sitio en ese instante, o null. */
  rides(s: Spot, t: number): string | null
  /** Hacia dónde es arriba, en el espacio del esqueleto. */
  up(t: number): Vec3
  /** La pose de un instante sin ningún encargo. */
  before(t: number): Pose
}

/** Una extremidad que llega a sitios. `bone`: el hueso cuya punta llega; `low`: el de la bisagra; `leans`: el tronco la ayuda; `own`: todos sus huesos. */
export type Arm = { readonly bone: string; readonly top: string; readonly low: string; readonly side: number; readonly leans: boolean; readonly own: ReadonlySet<string> }

const RAD = Math.PI / 180, FRONT: Vec3 = [0, -1, 0], UP: Vec3 = [0, 0, 1]
const clamp = (x: number, a: number, b: number): number => Math.min(b, Math.max(a, x))
const smooth = (x: number): number => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x))
const wrap = (d: number): number => d - 360 * Math.round(d / 360)
/** De `from` en adelante, cada vez menos: no pasa de `from + room`. */
const softly = (x: number, from: number, room: number): number => (x <= from ? x : from + room * (1 - Math.exp((from - x) / room)))
const across = (v: Vec3, u: Vec3): Vec3 => v3.sub(v, v3.scale(u, v3.dot(v, u)))
/** Lo que ha girado un hueso desde el reposo. */
const turnOf = (at: Posed, i: number): Quat => qmul(at.q[i], qconj(at.rest[i]))
const same = (a: Vec3, b: Vec3): boolean => a[0] === b[0] && a[1] === b[1] && a[2] === b[2]

/** Los huesos que cuelgan de uno, con él. */
function under({ bones }: RigDef, top: string): Set<string> {
  const out = new Set([top])
  for (const b of bones) if (b.parent !== null && out.has(b.parent)) out.add(b.name)
  return out
}
/** Con qué extremidad llega un hueso a un sitio: su brazo o su pierna enteros o, si no es de ninguno, él y su padre. null si no tiene padre. */
export function armOf(rig: RigDef, bone: string, body = bodyOf(rig)): Arm | null {
  for (const [limbs, leans] of [[body?.arms ?? [], true], [body?.legs ?? [], false]] as const) for (const l of limbs)
    if (under(rig, l.low).has(bone)) return { bone, top: l.top, low: l.low, side: l.side, leans, own: under(rig, l.top) }
  const top = rig.bones.find((b) => b.name === bone)?.parent
  return top ? { bone, top, low: bone, side: 0, leans: false, own: under(rig, top) } : null
}
/** Hacia dónde mira la palma en reposo. Con dedos se ve en ellos: es la cara hacia la que se cierran. */
export function palmOf(rig: Pick<RigDef, "bones">, { bone, side }: Pick<Arm, "bone" | "side">): Vec3 {
  const own = rig.bones.find((x) => x.name === bone)!, near = palmAt(own, side), hand = handOf(rig, bone, near)
  return hand ? v3.norm(across(hand.palm, v3.norm(v3.sub(own.tail, own.head)))) : near
}

/** Hasta dónde se estira un brazo sin frenar, y cuánto más como mucho. Quedarse recto de golpe da un tirón en el codo. */
const TAUT = 0.985, LAST = 0.0145
/** Con la palma hacia `N`, hacia dónde van los dedos: hacia donde vaya el antebrazo (`free`) sin salirse de su plano. */
export function fingersBy(N: Vec3, free: Vec3, up: Vec3): Vec3 {
  // Con el brazo hacia donde mira la palma no hay antebrazo que seguir: hacia arriba, como al decir «alto», o hacia delante si la palma va plana
  const way = across(free, N), n = v3.dot(N, up) ** 2, spare = v3.norm(v3.add(v3.scale(across(up, N), 1 - n), v3.scale(across(FRONT, N), n)))
  return v3.norm(v3.lerp(spare, way, smooth(v3.len(way) / 0.6)))
}
/** Lo forzado que puede ir un brazo (ver `swivel`) antes de empezar a soltarse, y cuándo se ha soltado del todo. */
const LETS = 0.4, GONE = 2
/** Lo que cuesta apartar el codo de donde cae solo: para que entre dos sitios igual de buenos no cambie de uno a otro. */
const WHIM = 0.05
/** Cuánto cuesta que el codo se vaya al lado contrario de aquel por el que llegó la mano. */
const STICK = 0.35
/** Cada cuánto se mira si un brazo da para lo que se le pide, y cuánto tarda en soltarse o en volver a cogerse, en segundos. */
const LOOKS = 0.1, SOON = 0.42
/** Los grados que le quedan a un codo doblado del todo. */
const FOLD = 30
/** A cuántos brazos del hombro está lo más lejano que se puede alcanzar agachándose y echándose del todo. */
const HOPE = 2.4
/**
 * Gira los dos huesos de una extremidad para que un punto que va con el segundo quede en `to`, con la articulación hacia `side`. Si
 * no le llega, se estira hacia allí, cada vez menos. `own`: lo estirada que ya está, si es para corregirla un poco: hasta ahí no se frena.
 */
function bent(rig: RigDef, pose: Pose, { top, low }: Arm, point: (at: Posed) => Vec3, to: Vec3, side: Vec3, own = 0): Pose {
  const { bones } = rig, at = evalPose(bones, pose), i = at.index.get(top)!, j = at.index.get(low)!, S = at.head[i], E = at.head[j], a = v3.dist(S, E), b = v3.dist(E, point(at)), far = v3.dist(S, to), r = far / (a + b), taut = Math.max(TAUT, Math.min(own, 1 - 1e-6))
  const u = far > 1e-9 ? v3.scale(v3.sub(to, S), 1 / far) : v3.norm(v3.sub(point(at), S)), close = Math.sqrt(a * a + b * b - 2 * a * b * Math.cos(FOLD * RAD)), d = clamp(Math.max(softly(r, taut, Math.max(1e-6, TAUT + LAST - taut)) * (a + b), own ? Math.min(close, own * (a + b)) : close), Math.abs(a - b) + 1e-7 * a, (a + b) * (1 - 1e-7)), off = across(side, u)
  const n = v3.len(off) > 1e-9 ? v3.norm(off) : v3.norm(across(Math.abs(u[2]) < 0.9 ? [0, 0, -1] : [0, 1, 0], u)), cos = clamp((a * a + d * d - b * b) / (2 * a * d), -1, 1)
  const joint = v3.add(S, v3.add(v3.scale(u, a * cos), v3.scale(n, a * Math.sqrt(1 - cos * cos))))
  const up = rotateWorld(at, pose, top, qbetween(v3.sub(E, S), v3.sub(joint, S))), now = evalPose(bones, up)
  return rotateWorld(now, up, low, qbetween(v3.sub(point(now), now.head[j]), v3.sub(v3.add(S, v3.scale(u, d)), now.head[j])))
}

/** El tronco de quien mueve la mano: por dónde pasa su eje, qué es arriba y qué es delante, y hasta dónde ocupa. */
type Trunk = { readonly at: Vec3; readonly up: Vec3; readonly front: Vec3; readonly wide: number }
/**
 * El camino de la mano: sube antes de avanzar y, a la vuelta, retrocede antes de bajar, para no llevarse por delante el canto de la
 * mesa; y si en línea recta atravesaría el cuerpo, lo rodea: por delante o, si va a la espalda, por su lado.
 */
function travel(a: Vec3, b: Vec3, m: Move, t: number, u: number, trunk: Trunk, size: number, side: number): Vec3 {
  const { up } = trunk, d = v3.sub(b, a), high = v3.dot(d, up), long = m.end - m.start, x = long > 0 ? clamp((t - m.start) / long, 0, 1) : 1
  if (m.repeat || m.back || m.loop || x >= 1) return v3.add(a, v3.scale(d, u))
  const k = (0.4 * high) / hypot2(high, 0.08 * size), lead = (k: number): number => pace(m.ease, k > 0 ? Math.min(1, x * (1 + k)) : Math.max(0, 1 - (1 - x) * (1 - k)))
  const v = pace(m.ease, x), rise = high * lead(k) + (m.lift ?? 0) * 4 * v * (1 - v), go = lead(-k), straight = v3.add(a, v3.add(v3.scale(across(d, up), go), v3.scale(up, rise)))
  if (!(trunk.wide > 0)) return straight
  // Visto desde arriba, con el eje del cuerpo en el centro: lo cerca que pasa la recta
  const right = v3.cross(trunk.front, up), flat = (p: Vec3): [number, number] => { const q = v3.sub(p, trunk.at); return [v3.dot(q, right), v3.dot(q, trunk.front)] }, A = flat(a), B = flat(b), D = [B[0] - A[0], B[1] - A[1]], s = clamp(-(A[0] * D[0] + A[1] * D[1]) / (D[0] * D[0] + D[1] * D[1] || 1), 0, 1)
  const round = smooth((trunk.wide - hypot2(A[0] + s * D[0], A[1] + s * D[1])) / (0.5 * trunk.wide))
  if (!round) return straight
  // Los ángulos, desde delante hacia el lado del brazo: la vuelta entera se corta en el hombro contrario, por detrás, a donde nadie llega
  const way = side > 0 ? -1 : 1, angle = (p: [number, number]): number => { const x = Math.atan2(way * p[0], p[1]); return x < -0.75 * Math.PI ? x + 2 * Math.PI : x }, turn = way * (angle(A) + (angle(B) - angle(A)) * go), far = Math.hypot(...A) + (Math.hypot(...B) - Math.hypot(...A)) * go, now = flat(straight)
  return v3.add(straight, v3.scale(v3.add(v3.scale(right, far * Math.sin(turn) - now[0]), v3.scale(trunk.front, far * Math.cos(turn) - now[1])), round))
}

/** ¿Queda algo que hacer en ese instante? No, si aún no ha empezado o si ya se ha soltado del todo. */
function live(moves: readonly Move[], t: number, of: (m: Move) => unknown): boolean {
  let k = moves.length - 1
  while (k >= 0 && moves[k].start > t) k--
  return k >= 0 && !(of(moves[k]) === null && progress(moves[k], t)!.u >= 1)
}

type Errand = { readonly arm: Arm; readonly moves: readonly Move[] }
type Gaze = { readonly bone: string; readonly chain: readonly string[]; readonly own: ReadonlySet<string>; readonly moves: readonly Move[] }
/** Lo que da un brazo de sí en un instante: cuánto se queda agarrado, por qué lado va el codo y lo que se fuerza. */
type Hold = { readonly free: number; readonly side: Vec3; readonly strain: number }
/** El sitio al que va una mano que busca al otro brazo mientras ese la busca a ella, y por qué lado va su codo. Vistos desde el pecho. */
type Crossed = { readonly F: Mat4; readonly side: Vec3 | null }
/** Lo que se echa el cuerpo hacia donde va un brazo: hacia dónde, de largo lo que se echa (1, del todo), y lo que se gira. */
type Lean = { readonly way: Vec3; readonly twist: number; /** Cuánto ponen las rodillas: 1, lo que haga falta; menos, si lo que busca no está bajo. */ readonly sink: number }

/** Lo estirada que lleva la pierna quien se echa hacia algo. */
const STANDS = 0.983
/** Lo que cuesta echarse, frente a no llegar: así no se pasa de golpe de no agacharse a agacharse del todo. */
const EFFORT = 0.012
/** Lo más que se echa: 1, agachado con el tronco plano; de ahí en adelante, en cuclillas del todo y girando el hombro. Para el suelo y lo que queda al otro lado. */
const DEEP = 1.4
/** De lo que mide el brazo, hasta dónde llega sin que ayude el cuerpo y hasta dónde se estira como mucho. */
const EASY = 0.9, FULL = 0.975
/** Lo que gira la cabeza sin esfuerzo y como mucho, y a partir de dónde ya no mira porque está detrás. */
const GAZE = { yaw: 55, more: 20, behind: 125, gone: 45, pitch: 35 }

export class Tasks {
  private readonly rig: RigDef
  private readonly stage: TaskStage
  private readonly body: Body | null
  private readonly size: number
  /** Lo que cada brazo puede con cada encargo, y hacia dónde lleva el codo (visto desde el pecho), por instante mirado. */
  private readonly grasps = new Map<string, Hold>()
  /** De cada encargo, por qué lado gira la mano. */
  private readonly senses = new Map<Move, Vec3 | null>()
  /** De cada par de encargos que se buscan uno a otro, dónde acaban. */
  private readonly meets = new Map<Move, Map<Move, Crossed | null>>()
  /** Los huesos de las piernas. */
  private readonly legs: ReadonlySet<string>
  private readonly reaches: readonly Errand[]
  private readonly gazes: readonly Gaze[]
  private readonly turns: readonly { readonly bone: string; readonly moves: readonly Move[] }[]
  /** Lo que hacen los dedos de cada mano. */
  private readonly curls: readonly { readonly bone: string; readonly moves: readonly Move[] }[]

  constructor(rig: RigDef, moves: readonly Move[], stage: TaskStage) {
    this.rig = rig
    this.stage = stage
    this.body = bodyOf(rig)
    this.size = tall(rig)
    this.legs = new Set((this.body?.legs ?? []).flatMap((l) => [...under(rig, l.top)]))
    // Por hueso, los padres antes que sus hijos, y lo de cada uno en el orden en que empieza
    const of = (is: (m: Move) => boolean) => rig.bones.flatMap(({ name }) => {
      const list = moves.filter((m) => m.bone === name && is(m)).toSorted((a, b) => a.start - b.start)
      return list.length ? [{ bone: name, moves: list }] : []
    })
    this.reaches = of((m) => m.goal !== undefined).flatMap(({ bone, moves }) => { const arm = armOf(rig, bone, this.body); return arm ? [{ arm, moves }] : [] })
    this.turns = of((m) => m.aim !== undefined || m.turn !== undefined)
    this.curls = of((m) => m.curl !== undefined)
    this.gazes = of((m) => m.look !== undefined).map(({ bone, moves }) => {
      const neck = this.body?.neck ?? [], k = neck.indexOf(bone), chain = k < 0 ? [bone] : neck.slice(0, k + 1)
      return { bone, chain, own: under(rig, chain[0]), moves }
    })
  }

  /** La pose de un instante. `pose`: la que da la animación. `half`: se le va diciendo la que hay a medias, para lo que dependa de otra parte del cuerpo. */
  at(t: number, pose: Pose, half: (pose: Pose) => void): Pose {
    const { bones } = this.rig, up = this.stage.up(t)
    for (const x of this.curls) if (x.moves[0].start <= t) pose = this.fingered(pose, x.moves, t)
    for (const x of this.turns) if (x.moves[0].start <= t) pose = this.turned(pose, x, t)
    const reaches = this.reaches.filter((e) => live(e.moves, t, (m) => m.goal)), jobs: (Errand | Gaze)[] = [...this.gazes.filter((g) => live(g.moves, t, (m) => m.look)), ...reaches]
    if (!jobs.length) return pose
    half(pose)
    const start = evalPose(bones, pose)
    // El cuerpo se echa hacia donde van los brazos. Lo que depende de otra mano o del tronco aún no está en su sitio: a eso no se ayuda; a la rodilla o al pie de uno, sí
    pose = this.bowed(pose, start, reaches.filter((e) => e.arm.leans), t, up)
    half(pose)
    const base = pose, knot = new Set<Errand>()
    while (jobs.length) {
      const k = jobs.findIndex((j) => !this.riding(j, t).some((b) => jobs.some((o) => o !== j && this.owns(o).has(b))))
      // Cada brazo busca al otro (cruzarse de brazos): ninguno puede ir primero
      if (k < 0) for (const j of jobs) if ("arm" in j) knot.add(j)
      const [job] = jobs.splice(Math.max(0, k), 1)
      pose = "arm" in job ? this.reached(pose, job, t, up, knot.has(job) ? { base, others: [...knot].filter((o) => o !== job) } : null) : this.gazed(pose, job, t)
      half(pose)
    }
    return pose
  }

  /** Pone los dedos. Quien va a coger algo los abre por el camino y los cierra al llegar; quien suelta, los abre antes de irse. */
  private fingered(pose: Pose, moves: readonly Move[], t: number): Pose {
    let much = 0, curl: Curl = {}
    for (const m of moves) {
      const p = progress(m, t)
      if (!p) break
      const long = m.end - m.start, x = long > 0 ? clamp((t - m.start) / long, 0, 1) : 1
      if (m.curl) {
        const grabs = m.goal && !m.repeat && !m.back, open = grabs ? smooth(x / 0.55) : clamp(p.u, 0, 1), shut = grabs ? smooth((x - 0.7) / 0.3) : 1, goal = blendCurl({}, m.curl, 0.35 + 0.65 * shut)
        curl = much > 0 ? blendCurl(curl, goal, open) : goal
        much += (1 - much) * open
      } else if (m.goal === null && !m.repeat && !m.back) {
        curl = blendCurl(curl, blendCurl({}, curl, 0.25), smooth(x / 0.35))
        much *= 1 - smooth((x - 0.25) / 0.75)
      } else much *= 1 - clamp(p.u, 0, 1)
    }
    return withCurl(pose, curl, much)
  }

  /** El espacio del sitio al que va un encargo. Si ya ha empezado el siguiente, casi donde estaba entonces: una mano que suelta una puerta que se va no corre detrás de ella. */
  private where(e: Errand, m: Move, t: number, plain?: Pose): Mat4 | null {
    const next = e.moves[e.moves.indexOf(m) + 1], F = this.stage.frame(m.goal!, t, e.arm.own, plain)
    if (!F || !next || !(next.start < t) || !isRiding(m.goal) || this.stage.rides(m.goal, t) !== null) return F
    // Lo que se ha movido el cuerpo entre los dos instantes se ve en cómo cambia un punto quieto
    const was = next.start + 0.1 * (1 - Math.exp((next.start - t) / 0.1)), then = this.stage.frame(m.goal, was, e.arm.own, plain), here = (x: number): Mat4 => this.stage.frame([0, 0, 0], x, e.arm.own)!
    return then && m4.mul(m4.mul(here(t), m4.invert(here(was))), then)
  }
  /** El hueso de este mismo cuerpo, que no sea del brazo que lo busca, al que va pegado el sitio de un encargo en un instante. */
  private onBody({ arm }: Errand, m: Move, t: number): string | null {
    const bone = m.goal ? this.stage.rides(m.goal, t) : null
    return bone === null || arm.own.has(bone) ? null : bone
  }
  /** ¿Se echa el cuerpo hacia ese sitio? Si va pegado al tronco o al otro brazo, se movería con él; a una pierna, sí. */
  private leansTo(e: Errand, m: Move, t: number): boolean {
    const bone = this.onBody(e, m, t)
    return bone === null || this.legs.has(bone)
  }
  /** ¿Va detrás del antebrazo o la mano del otro brazo mientras ese también hace algo? Entonces no se sabe de antemano dónde estará; lo de más arriba casi no se mueve de su sitio. */
  private chases(e: Errand, m: Move, t: number): boolean {
    const bone = this.onBody(e, m, t)
    return bone !== null && this.reaches.some((o) => o !== e && o.moves[0].start <= t && bone !== o.arm.top && o.arm.own.has(bone))
  }
  /**
   * Dos brazos que se buscan el uno al otro: dónde queda el sitio de uno cuando los dos han llegado, y por qué lado va su codo, vistos desde el pecho. Se
   * busca una vez, colocándolos por turnos; así ninguno corre detrás del otro mientras llegan, que era lo que hacía saltar el codo de un lado al otro.
   */
  private crossed(e: Errand, m: Move, o: Errand, n: Move): Crossed | null {
    const own = this.meets.get(m) ?? new Map<Move, Crossed | null>(), had = own.get(n)
    if (had !== undefined) return had
    this.meets.set(m, own.set(n, null))
    const { bones } = this.rig, t = Math.max(m.end, n.end), base = this.stage.before(t), up = this.stage.up(t), pair = [{ e, m, side: null as Vec3 | null }, { e: o, m: n, side: null as Vec3 | null }].toSorted((a, b) => this.reaches.indexOf(a.e) - this.reaches.indexOf(b.e))
    let pose = base
    const chest = (at: Posed): Mat4 => this.chest(at), look = (x: (typeof pair)[number], sticks: boolean): Mat4 | null => {
      const rest: { [bone: string]: Pose[string] } = { ...pose }
      for (const b of x.e.arm.own) if (base[b]) rest[b] = base[b]; else delete rest[b]
      const at = evalPose(bones, rest), F = this.stage.frame(x.m.goal!, t, x.e.arm.own, pose)
      if (!F) return null
      const over = bones[at.index.get(x.e.arm.top)!].parent, body = over === null ? QI : turnOf(at, at.index.get(over)!)
      pose = this.placed(rest, at, x.e.arm, F, x.m, up, 1, sticks ? x.side : null, true, (side) => { x.side = qrot(qconj(body), side) })
      return F
    }
    for (let k = 0; k < 16; k++) if (!look(pair[k % 2], k > 1)) return null
    const back = m4.invert(chest(evalPose(bones, pose)))
    for (const x of pair) { const F = this.stage.frame(x.m.goal!, t, x.e.arm.own, pose), y = x === pair[0] ? pair[1] : pair[0]; if (!F) return null; const list = this.meets.get(x.m) ?? new Map<Move, Crossed | null>(); this.meets.set(x.m, list.set(y.m, { F: m4.mul(back, F), side: x.side })) }
    return this.meets.get(m)!.get(n)!
  }
  /** El espacio del pecho en una pose. */
  private chest(at: Posed): Mat4 {
    const i = at.index.get(this.body?.spine.at(-1) ?? this.rig.bones[0].name)!, q = turnOf(at, i), [x, y, z] = [qrot(q, [1, 0, 0]), qrot(q, [0, 1, 0]), qrot(q, [0, 0, 1])], p = at.head[i]
    return [...x, 0, ...y, 0, ...z, 0, ...p, 1]
  }
  private owns(job: Errand | Gaze): ReadonlySet<string> {
    return "arm" in job ? job.arm.own : job.own
  }
  /** Los huesos de este mismo cuerpo de los que depende lo que hace una parte en ese instante. */
  private riding(job: Errand | Gaze, t: number): string[] {
    // Lo anterior al último que ya ha llegado no cuenta
    const last = job.moves.findLastIndex((m) => (progress(m, t)?.u ?? 0) >= 1)
    return job.moves.slice(Math.max(0, last)).flatMap((m) => {
      const s = "arm" in job ? m.goal : m.look, bone = s && m.start <= t ? this.stage.rides(s, t) : null
      return bone === null ? [] : [bone]
    })
  }

  private trunk(at: Posed, up: Vec3): Trunk {
    return { at: this.body ? at.head[at.index.get(this.body.root)!] : [0, 0, 0], up, front: v3.norm(across(FRONT, up)), wide: this.body ? 0.15 * this.size : 0 }
  }

  /** El cuerpo en un instante: echado hacia donde van los brazos, y agachado si hace falta, con los pies donde estaban. `sure`: sin mirar si el brazo lo va soltando. */
  private bowed(pose: Pose, at: Posed, reaches: readonly Errand[], t: number, up: Vec3, sure = false): Pose {
    const { rig, body } = this
    if (!body || !reaches.length) return pose
    // Cada brazo pide lo suyo para el sitio al que va, no para cada punto del camino: el cuerpo acompaña a la mano de principio a fin
    const root = at.head[at.index.get(body.root)!], drawn = reaches.map((e) => e.moves.reduce((w, m) => {
      const p = progress(m, t), F = p && m.goal && this.leansTo(e, m, t) ? this.where(e, m, t, pose) : null
      return p ? { much: w.much + ((F ? 1 : 0) - w.much) * clamp(p.u, 0, 1), way: v3.lerp(w.way, F ? this.toward(v3.sub(m4.point(F, isRiding(m.goal) ? m.goal.at : (m.goal as Vec3)), root), up) : [0, 0, 0], clamp(p.u, 0, 1)) } : w
    }, { much: 0, way: [0, 0, 0] as Vec3 })), common = drawn.reduce((s, d) => v3.add(s, d.way), [0, 0, 0] as Vec3)
    const leans = reaches.map((e, k): Lean => {
      // Con los dos brazos a la vez el hombro de ninguno se adelanta, y el cuerpo va hacia en medio de los dos
      const alone = 1 - Math.max(0, ...drawn.filter((_, j) => j !== k).map((d) => d.much))
      let way: Vec3 = [0, 0, 0], twist = 0, sink = 1
      for (const [n, m] of e.moves.entries()) {
        const p = progress(m, t)
        if (!p) break
        const F = m.goal && this.leansTo(e, m, t) ? this.where(e, m, t, pose) : null, u = clamp(p.u, 0, 1), hold = !F ? 0 : sure ? 1 : this.holds(e, n, t), own = hold > 0 ? this.needed(pose, at, e.arm, F!, m, alone, common, up) : { way: [0, 0, 0] as Vec3, twist: 0, sink }
        way = v3.lerp(way, v3.scale(own.way, hold), u)
        twist += (own.twist * hold - twist) * u
        sink = n ? sink + (own.sink - sink) * u : own.sink
      }
      return { way, twist, sink }
    }), all = leans.reduce((s, l) => s + v3.len(l.way), 0)
    if (all < 1e-9) return pose
    const sum = leans.reduce((s, l) => v3.add(s, v3.scale(l.way, v3.len(l.way))), [0, 0, 0] as Vec3), way = v3.len(sum) < 1e-12 ? sum : v3.scale(v3.norm(sum), leans.reduce((s, l) => s + v3.dot(l.way, l.way), 0) / all), loose = smooth(v3.len(way) / 0.2)
    // Quien estaba con las piernas rectas las afloja según se echa: si no, la rodilla sale de golpe
    const feet = feetOf(rig).map((name): Plant => { const i = at.index.get(name)!, r = tautness(at, i); return { i, at: at.head[i], q: at.q[i], side: folds(rig, at, i), taut: r - Math.max(0, r - STANDS) * loose } })
    return settle(rig, this.leant(pose, at, { way, twist: leans.reduce((s, l) => s + l.twist, 0), sink: leans.reduce((s, l) => s + l.sink * v3.len(l.way), 0) / all }, up, this.busy(t)), feet).pose
  }
  /** Lo que manda un encargo en cada brazo en un instante, de 0 a 1. */
  private busy(t: number): ReadonlyMap<string, number> {
    return new Map(this.reaches.map((e) => [e.arm.top, e.moves.reduce((w, m) => { const p = progress(m, t); return p ? w + ((m.goal ? 1 : 0) - w) * clamp(p.u, 0, 1) : w }, 0)]))
  }
  /** Hacia dónde queda algo visto desde arriba; justo encima o debajo, hacia delante. De largo 1, o menos entre una cosa y la otra. */
  private toward(d: Vec3, up: Vec3): Vec3 {
    const off = across(d, up), far = v3.len(off), sure = smooth(far / (0.12 * this.size))
    return v3.lerp(FRONT, far > 1e-9 ? v3.scale(off, 1 / far) : FRONT, sure)
  }
  /** Una pose echada hacia un lado, sin poner los pies todavía. `busy`: cuánto manda un encargo en cada brazo; sin él, solo el tronco. */
  private leant(pose: Pose, at: Posed, { way, twist, sink }: Lean, up: Vec3, busy: ReadonlyMap<string, number> | null): Pose {
    const { bones } = this.rig, body = this.body!, s = Math.min(1, v3.len(way)), deep = clamp((v3.len(way) - 1) / (DEEP - 1), 0, 1) ** 1.2
    if (s < 1e-9) return pose
    const h = v3.norm(way), axis = v3.cross(up, h), spine = body.spine, chest = spine.at(-1) ?? body.root, trunk = v3.dist(at.head[at.index.get(body.root)!], at.tail[at.index.get(chest)!])
    const leg = Math.max(...body.legs.map((l) => { const [a, b, c] = [l.top, l.low, l.end!].map((n) => at.head[at.index.get(n)!]); return v3.dist(a, b) + v3.dist(b, c) }))
    // Hacia delante se dobla mucho; de lado, menos; hacia atrás, casi nada
    const cos = v3.dot(h, FRONT), deg = (35 + (cos >= 0 ? 50 : 25) * cos) * s + 8 * deep
    // La cadera se va hacia el otro lado lo que haga falta para que el peso siga encima de los pies
    let p = moveWorld(at, pose, body.root, v3.add(v3.scale(h, -0.36 * trunk * Math.sin(deg * RAD)), v3.scale(up, -leg * sink * (0.5 * smooth((s - 0.3) / 0.7) + 0.17 * deep))))
    const spin = (name: string, about: Vec3, by: number): void => void (p = rotateWorld(evalPose(bones, p), p, name, qaxis(about, by)))
    spin(body.root, axis, spine.length ? 0.6 * deg : deg)
    for (const name of spine) spin(name, axis, (0.4 * deg) / spine.length)
    // El hombro del brazo que va se adelanta, y la cabeza se queda mirando al frente
    if (twist) spin(chest, up, twist)
    if (!busy) return p
    for (const name of body.neck) spin(name, axis, (-0.6 * deg) / body.neck.length)
    // Los brazos cuelgan a medias: ni pegados al tronco como si fueran de una pieza ni a plomo, que el que no hace nada se metería en la mesa
    for (const { top } of body.arms) {
      const now = evalPose(bones, p), i = now.index.get(top)!
      p = { ...p, [top]: { ...p[top], q: qnorm(qmul(qconj(now.frame[i]), qslerp(now.q[i], at.q[i], 0.45 + 0.35 * (busy.get(top) ?? 0)))) } }
    }
    return p
  }
  /** Lo justo que hay que echarse para que un brazo llegue a un sitio sin estirarse del todo. Si ni así llega y está lejos de verdad, nada: solo señala. */
  private needed(pose: Pose, at: Posed, arm: Arm, F: Mat4, m: Move, alone: number, common: Vec3, up: Vec3): Lean {
    const { bones } = this.rig, i = at.index.get(arm.top)!, j = at.index.get(arm.low)!, k = at.index.get(arm.bone)!, part = m.grip?.at ?? 1, hand = k === j ? 0 : v3.dist(at.head[k], at.tail[k]) * part, spot = m4.point(F, isRiding(m.goal) ? m.goal.at : (m.goal as Vec3))
    // Con la mano puesta de una manera, a donde hay que llegar es a la muñeca
    const set = bones[k].parent === arm.low && (m.grip?.palm || m.grip?.fingers), to = set ? v3.sub(spot, v3.scale(this.fingers(F, m.grip!, v3.norm(v3.sub(spot, at.head[i])), up), hand)) : spot
    const long = v3.dist(at.head[i], at.head[j]) + (set ? v3.dist(at.head[j], at.head[k]) : v3.dist(at.head[j], at.tail[j]) + hand)
    const want = softly(v3.dist(at.head[i], to) / long, EASY, FULL - EASY), h = v3.add(v3.scale(this.toward(v3.sub(to, at.head[at.index.get(this.body!.root)!]), up), alone), v3.scale(v3.len(common) > 1e-6 ? v3.norm(common) : FRONT, 1 - alone))
    // Lo que está a la altura de la cadera o más arriba se alcanza doblándose por ella, con las piernas casi rectas: las rodillas no se meten en la mesa
    const hip = at.head[at.index.get(this.body!.root)!], leg = this.body!.legs[0], tall = v3.dot(v3.sub(hip, at.tail[at.index.get(leg.low)!]), up), sink = 0.25 + 0.75 * smooth(v3.dot(v3.sub(hip, to), up) / (0.62 * tall))
    const lean = (s: number): Lean => ({ sink, way: v3.scale(h, s), twist: -arm.side * alone * (20 * Math.min(1, s) + 50 * Math.max(0, s - 1)) }), lacks = (s: number): number => v3.dist(evalPose(bones, this.leant(pose, at, lean(s), up, null)).head[i], to) / long - want
    if (lacks(0) < 1e-7) return lean(0)
    // Entre no llegar y echarse de más: el punto en que las dos cosas juntas cuestan menos
    const cost = (s: number): number => Math.max(0, lacks(s)) ** 2 + EFFORT * s * s, gold = (Math.sqrt(5) - 1) / 2
    let a = 0, b = DEEP, c = DEEP * (1 - gold), d = DEEP * gold, x = cost(c), y = cost(d)
    for (let n = 0; n < 18; n++) {
      if (x < y) (b = d), (d = c), (y = x), (x = cost((c = b - gold * (b - a))))
      else (a = c), (c = d), (x = y), (y = cost((d = a + gold * (b - a))))
    }
    const s = (a + b) / 2
    return lean(s * (1 - smooth(lacks(s) - 0.05)))
  }

  /** Hacia dónde va el codo (o la rodilla) yendo al sitio de un encargo: hacia donde cae solo, o como lo lleve la animación si el esqueleto no lo dice. Y lo que se fuerza. */
  private elbow(at: Posed, arm: Arm, to: Vec3, liked: Vec3 | null = null): { side: Vec3; strain: number } {
    const { rig } = this, i = at.index.get(arm.top)!, j = at.index.get(arm.low)!, k = at.index.get(arm.bone)!, S = at.head[i], u = v3.norm(v3.sub(to, S)), fall = fallsTo(rig.limits, at, arm.low, to)
    let by = across(fall ? v3.sub(fall, S) : kept(v3.sub(at.head[j], S), v3.sub(at.tail[k], S), u), u)
    // Recto y sin nada que lo diga: como esté hecho en reposo o, si también está recto, el codo atrás y abajo
    if (v3.len(by) < 1e-6) by = across((k !== j && natural(rig, k)) || [0, 1, -0.5], u)
    by = v3.norm(by)
    if (!fall) return { side: by, strain: 0 }
    const { deg, strain } = this.swivel(at, arm, to, by, liked)
    return { side: qrot(qaxis(u, deg), by), strain }
  }
  /**
   * Los grados que se aparta el codo de donde cae solo (`by`, visto desde el hombro) para no atravesar el cuerpo ni pasarse de lo que da el hombro: donde
   * menos cueste todo junto. Es una cuenta sin escalones: si el sitio se mueve poco, el codo también. `strain`: lo que aun así se fuerza (1, unos diez grados).
   */
  private swivel(at: Posed, { top, low, bone, leans }: Arm, to: Vec3, by: Vec3, liked: Vec3 | null): { deg: number; strain: number } {
    const { bones, limits } = this.rig, i = at.index.get(top)!, j = at.index.get(low)!, S = at.head[i], over = bones[i].parent, hinge = limits?.[low]?.hinge, limit = limits?.[top], clear = at.index.get(limits?.[low]?.clear ?? "")
    const a = v3.dist(S, at.head[j]), b = v3.dist(at.head[j], at.tail[at.index.get(bone)!]), d = v3.sub(to, S), far = v3.len(d), long = clamp(far, Math.abs(a - b) * 1.001, (a + b) * 0.999), u = v3.scale(d, 1 / (far || 1))
    const cos = clamp((a * a + long * long - b * b) / (2 * a * long), -1, 1), sin = Math.sqrt(1 - cos * cos), tip = v3.scale(u, long), body = over === null ? QI : turnOf(at, at.index.get(over)!), back = qconj(body), out = v3.cross(u, by)
    const along = v3.norm(v3.sub(bones[i].tail, bones[i].head)), fold = hinge && v3.norm(across(hinge, along)), middle = limit?.around ? v3.norm(limit.around) : along
    // El tronco, visto desde el hombro: más ancho que hondo y, por encima de los hombros, el cuello y la cabeza. `off`: lo que se aparta un punto de su eje, contado en lo que mide por ahí
    const A = clear === undefined ? null : v3.sub(at.head[clear], S), up = clear === undefined ? along : v3.norm(v3.sub(at.tail[clear], at.head[clear])), lat = v3.norm(across(qrot(body, [1, 0, 0]), up)), half = A ? Math.abs(v3.dot(A, lat)) : 1
    const off = (q: Vec3): number => {
      const v = v3.sub(q, A!), z = v3.dot(v, up), x = v3.dot(v, lat), y = v3.len(v3.sub(v3.sub(v, v3.scale(up, z)), v3.scale(lat, x)))
      return hypot2(hypot2(x / (half * (0.9 - 0.3 * smooth((z + v3.dot(A!, up)) / half))), y / (0.75 * half)), Math.max(0, Math.abs(z) - this.size) / half)
    }
    const hand = A ? Math.min(1, 0.6 * off(tip)) : 0, short = (q: Vec3, least: number): number => Math.max(0, 1 - off(q) / least) ** 2
    // El lado por el que llegó: entre dos que dan casi igual, no cambia porque el cuerpo se balancee
    const L = liked && across(qrot(body, liked), u), was = L && v3.len(L) > 1e-6 ? Math.atan2(v3.dot(out, L), v3.dot(by, L)) / RAD : null, keeps = (deg: number): number => (was === null ? 0 : STICK * 0.5 * (1 - Math.cos((deg - was) * RAD)))
    const cost = (deg: number): number => {
      const c = Math.cos(deg * RAD), z = Math.sin(deg * RAD), E = v3.add(v3.scale(u, a * cos), v3.scale(v3.add(v3.scale(by, c), v3.scale(out, z)), a * sin)), arm = qrot(back, v3.scale(E, 1 / a)), fore = qrot(back, v3.scale(v3.sub(tip, E), 1 / b))
      let sum = WHIM * (deg / 90) ** 2 + keeps(deg)
      if (limit?.cone !== undefined) sum += (Math.max(0, Math.acos(clamp(v3.dot(arm, middle), -1, 1)) / RAD - limit.cone) / 10) ** 2
      // Un brazo caído va bastante hacia atrás; a la altura del hombro, menos; en alto, casi nada
      if (leans) sum += (Math.max(0, arm[1] - 0.77 + 0.55 * clamp((arm[2] + 0.9) / 1.4, 0, 1)) * 5.7) ** 2
      if (fold && limit?.twist) {
        const bent = across(fore, arm), flex = v3.len(bent), was = qrot(qbetween(along, arm), fold), spin = Math.atan2(v3.dot(v3.cross(was, bent), arm), v3.dot(was, bent)) / RAD
        sum += (Math.max(0, spin - limit.twist[1], limit.twist[0] - spin) / 10) ** 2 * smooth(flex / 0.3)
      }
      if (A) for (const x of [0.25, 0.5, 0.75, 1]) sum += 8 * ((x > 0.25 ? short(v3.scale(E, x), 1) : 0) + (x < 1 ? short(v3.lerp(E, tip, x), 1 - x + hand * x + 1e-9) : 0))
      return sum
    }
    const none = cost(0)
    if (none < 1e-9) return { deg: 0, strain: 0 }
    let best = 0, price = none
    for (let deg = -170; deg <= 180; deg += 10) { const c = cost(deg); if (c < price) (price = c), (best = deg) }
    // Y ahí, el sitio justo
    const gold = (Math.sqrt(5) - 1) / 2
    let lo = best - 10, hi = best + 10, x = hi - gold * (hi - lo), y = lo + gold * (hi - lo), p = cost(x), q = cost(y)
    for (let n = 0; n < 14; n++) if (p < q) (hi = y), (y = x), (q = p), (p = cost((x = hi - gold * (hi - lo)))); else (lo = x), (x = y), (p = q), (q = cost((y = lo + gold * (hi - lo))))
    const deg = (lo + hi) / 2
    return { deg, strain: cost(deg) - WHIM * (deg / 90) ** 2 - keeps(deg) }
  }

  /** Gira el brazo sobre sí mismo para que el codo se doble por su bisagra. No se mueven ni el codo ni la mano. */
  private hinged(pose: Pose, arm: Arm, much: number): Pose {
    const { bones, limits } = this.rig, hinge = limits?.[arm.low]?.hinge
    if (!hinge) return pose
    const at = evalPose(bones, pose), i = at.index.get(arm.top)!, j = at.index.get(arm.low)!, along = v3.norm(v3.sub(at.head[j], at.head[i])), out = across(v3.sub(at.tail[j], at.head[j]), along), f = across(qrot(turnOf(at, i), hinge), along)
    // Casi recto no hay pliegue que alinear: entra poco a poco
    const bend = Math.asin(clamp(v3.len(out) / v3.dist(at.tail[j], at.head[j]), 0, 1)) / RAD, off = Math.atan2(v3.dot(v3.cross(f, out), along), v3.dot(f, out)) / RAD, by = off * smooth((bend - 4) / 16) * smooth(much / 0.3)
    if (Math.abs(by) < 1e-9) return pose
    const turned = rotateWorld(at, pose, arm.top, qaxis(along, by)), now = evalPose(bones, turned)
    return { ...turned, [arm.low]: { ...turned[arm.low], q: qnorm(qmul(qconj(now.frame[j]), at.q[j])) } }
  }

  /** De una pose a la misma dentro de lo que dan sus articulaciones, en la medida en que mande el encargo: al empezar es la de la animación, aunque se pase. */
  private within(pose: Pose, names: readonly string[], much: number): Pose {
    const { bones, limits } = this.rig
    if (!limits || much <= 0) return pose
    const held = enforce(bones, limits, pose, names).pose
    if (much >= 1 || held === pose) return held
    const a = evalPose(bones, pose), b = evalPose(bones, held)
    for (const name of names) {
      const i = a.index.get(name)!, at = evalPose(bones, pose)
      pose = { ...pose, [name]: { ...pose[name], q: qnorm(qmul(qconj(at.frame[i]), qslerp(a.q[i], b.q[i], much))) } }
    }
    return pose
  }

  /** Hacia dónde van los dedos: hacia donde se diga o, si solo se dice la palma, como salga. `free`: hacia dónde irían sueltos. */
  private fingers(F: Mat4, { palm, fingers }: NonNullable<Move["grip"]>, free: Vec3, up: Vec3): Vec3 {
    return fingers ? v3.norm(m4.dir(F, fingers)) : fingersBy(v3.norm(m4.dir(F, palm!)), free, up)
  }

  /** El sitio de una mano que busca al otro brazo mientras ese la busca a ella: según va llegando, del que tenía con la animación al que tendrá. */
  private meeting(e: Errand, m: Move, t: number, { base, others }: { readonly base: Pose; readonly others: readonly Errand[] }, at: Posed): Crossed | null {
    const bone = this.stage.rides(m.goal!, t), o = bone === null ? undefined : others.find((x) => x.arm.own.has(bone)), n = o?.moves.findLast((x) => x.start <= t && x.goal), hit = o && n ? this.crossed(e, m, o, n) : null, was = hit && this.where(e, m, t, base)
    if (!hit || !was) return null
    const F = m4.mul(this.chest(at), hit.F), u = smooth(this.busy(t).get(o!.arm.top) ?? 0)
    return { F: F.map((v, i) => was[i] + (v - was[i]) * u) as unknown as Mat4, side: hit.side }
  }
  /**
   * Lleva una punta a su sitio. Cada articulación gira de como la lleve la animación a como quedará al llegar, y así el codo no tiene que
   * elegir lado por el camino; encima, la mano se aparta lo que haga falta para no llevarse por delante el canto de la mesa.
   */
  private reached(pose: Pose, e: Errand, t: number, up: Vec3, knot: { readonly base: Pose; readonly others: readonly Errand[] } | null = null): Pose {
    const { rig } = this, { bones } = rig, { arm } = e, own = evalPose(bones, pose), [i, j, k] = [arm.top, arm.low, arm.bone].map((n) => own.index.get(n)!), S = own.head[i], long = v3.dist(S, own.head[j]) + v3.dist(own.head[j], own.tail[k])
    const names = [...new Set([arm.top, arm.low, ...(bones[k].parent === arm.low ? [arm.bone] : [])])], trunk = arm.leans ? this.trunk(own, up) : { ...this.trunk(own, up), wide: 0 }, point = (at: Posed, part: number): Vec3 => v3.lerp(at.head[k], at.tail[k], part)
    let now = pose, to = point(own, 1), much = 0, part = 1
    // Lo anterior al último que ya ha llegado no cuenta
    let first = 0
    for (const [n, m] of e.moves.entries()) if ((progress(m, t)?.u ?? 0) >= 1) first = n
    for (const [n, m] of e.moves.entries()) {
      const p = n < first ? null : progress(m, t)
      if (!p) { if (n < first) continue; else break }
      const met = m.goal && knot ? this.meeting(e, m, t, knot, own) : null, F = met?.F ?? (m.goal ? this.where(e, m, t) : null), u = clamp(p.u, 0, 1), follows = !!met || (!!F && this.chases(e, m, t)), next = F ? this.placed(pose, own, arm, F, m, up, follows ? 1 : this.holds(e, n, t), met ? met.side : this.liked(e, n), follows) : pose, grip = F ? (m.grip?.at ?? 1) : 1
      const was = to, late = v3.sub(was, point(evalPose(bones, now), part)), goal = point(evalPose(bones, next), grip)
      now = between(rig, now, next, names, u)
      part += (grip - part) * u
      much += ((F ? 1 : 0) - much) * u
      // Por donde lleva el brazo, si la recta pasa cerca del hombro; si no, por la recta, subiendo antes de avanzar
      const d = v3.sub(goal, was), near = v3.dist(S, v3.add(was, v3.scale(d, clamp(v3.dot(v3.sub(S, was), d) / (v3.dot(d, d) || 1), 0, 1)))) / long
      to = v3.lerp(v3.add(point(evalPose(bones, now), part), v3.scale(late, 1 - u)), travel(was, goal, m, t, p.u, trunk, this.size, arm.side), smooth((near - 0.4) / 0.35))
    }
    if (much <= 0) return pose
    const at = evalPose(bones, now), tip = point(at, part)
    if (v3.dist(tip, to) < 1e-9) return now
    // El codo sigue en su plano; si está casi recto, hacia donde se dobla de suyo
    const u = v3.norm(v3.sub(to, S)), hinge = rig.limits?.[arm.low]?.hinge, fold = hinge ? v3.scale(across(qrot(turnOf(at, i), hinge), u), -0.06 * v3.dist(S, at.head[j])) : ([0, 0, 0] as Vec3)
    const line = [v3.dist(S, at.head[j]), v3.dist(at.head[j], tip)]
    return this.hinged(bent(rig, now, arm, (p) => point(p, part), to, v3.add(across(kept(v3.sub(at.head[j], S), v3.sub(tip, S), u), u), fold), v3.dist(S, tip) / (line[0] + line[1])), arm, much)
  }
  /** Cómo quedará el brazo al cumplir un encargo, sin mirar por dónde va. Sale del reposo y no de la animación: así no depende de cómo lleve ella el brazo. */
  private placed(pose: Pose, own: Posed, arm: Arm, F: Mat4, m: Move, up: Vec3, much: number, liked: Vec3 | null, follows: boolean, told?: (side: Vec3) => void): Pose {
    const { rig } = this, { bones } = rig, [i, j, k] = [arm.top, arm.low, arm.bone].map((x) => own.index.get(x)!), S = own.head[i], spot = this.near(m4.point(F, isRiding(m.goal) ? m.goal.at : (m.goal as Vec3)), S, v3.dist(S, own.head[j]) + v3.dist(own.head[j], own.tail[k]))
    const { side, strain } = this.elbow(own, arm, spot, liked)
    told?.(side)
    const direct = bones[k].parent === arm.low, names = [arm.top, ...(arm.low === arm.bone ? [] : [arm.low]), ...(direct || arm.low === arm.bone ? [arm.bone] : [])]
    // Lo que va pegado al otro brazo se mueve con él, y no se sabía de antemano cuánto habría que forzarse
    if (follows) much *= 1 - smooth((strain - LETS) / (GONE - LETS))
    if (much <= 0) return pose
    const rest = midway(rig, pose, names), kept = (p: Pose): Pose => between(rig, pose, p, names, much)
    const free = bent(rig, rest, arm, (p) => p.tail[k], spot, side), part = m.grip?.at ?? 1, set = m.grip?.palm || m.grip?.fingers
    if (!direct || (Math.abs(part - 1) < 1e-9 && !set)) return kept(this.hinged(free, arm, 1))
    const go = evalPose(bones, free)
    return kept(this.touching(rest, go, arm, spot, set ? this.gripped(rest, go, arm, F, m, spot, side, up) : QI, part, side))
  }
  /**
   * Cuánto se queda un brazo con un encargo en un instante, de 0 a 1. A donde no llega por mucho que se tuerza (lo que queda detrás al pasar de
   * largo), o donde el codo tendría que saltar al otro lado para seguir, no se queda agarrado: lo suelta poco a poco, y antes de tener que
   * forzarse, porque se mira un poco antes y un poco después.
   */
  private holds(e: Errand, n: number, t: number): number {
    const wide = Math.ceil(SOON / LOOKS / 2), from = Math.ceil((t - SOON) / LOOKS), to = Math.floor((t + SOON) / LOOKS)
    // Lo corriente: en todo ese rato llega sin forzarse nada y el codo casi no se mueve. Con mirar cuatro veces basta; lo que va pegado al otro brazo, no
    const first = Math.max(0, from - wide - 1), last = to + wide + 1, few = [0, 1, 2, 3].map((i) => this.grasp(e, n, Math.max(0, Math.round(first + ((last - first) * i) / 3))))
    if (this.leansTo(e, e.moves[n], t) && few.every((g, i) => g.strain < 0.1 * LETS && (!i || swung(g, few[i - 1]) < 14))) return 1
    let sum = 0, all = 0
    for (let k = from; k <= to; k++) {
      const w = 1 - Math.abs(t - k * LOOKS) / SOON
      let least = 1
      for (let j = k - wide; j <= k + wide + 1 && least > 0; j++) {
        const now = this.grasp(e, n, Math.max(0, j)), was = this.grasp(e, n, Math.max(0, j - 1))
        least = Math.min(least, now.free, 1 - smooth((swung(now, was) - 50) / 40))
      }
      sum += w * least
      all += w
    }
    return all > 0 ? sum / all : 1
  }
  /** Por qué lado va el codo cuando llega, visto desde el hueso del que sale el brazo. */
  private liked(e: Errand, n: number): Vec3 | null {
    // Lo que va pegado a la otra mano no tiene un sitio: se mueve con ella. Al resto del cuerpo, sí
    if (this.chases(e, e.moves[n], e.moves[n].end)) return null
    const { side } = this.grasp(e, n, 0, true)
    return side === UP ? null : side
  }
  /** Lo que da un brazo de sí para un encargo, solo con cómo está el cuerpo en ese instante. `first`: en el que llega. */
  private grasp(e: Errand, n: number, k: number, first = false): Hold {
    const key = `${e.arm.bone} ${n} ${first ? "al llegar" : k}`, had = this.grasps.get(key), none: Hold = { free: 1, side: UP, strain: 0 }
    if (had !== undefined) return had
    // Mientras se calcula, nada: si algo vuelve a preguntar por este mismo instante, no se queda dando vueltas
    this.grasps.set(key, none)
    const { bones } = this.rig, { arm } = e, m = e.moves[n], t = first ? m.end : k * LOOKS, liked = first ? null : this.liked(e, n), base = this.stage.before(t), F = this.where(e, m, t, base)
    if (!F) return none
    const spot = m4.point(F, isRiding(m.goal) ? m.goal.at : (m.goal as Vec3)), look = (at: Posed): ReturnType<Tasks["elbow"]> => { const S = at.head[at.index.get(arm.top)!], E = at.head[at.index.get(arm.low)!]; return this.elbow(at, arm, this.near(spot, S, v3.dist(S, E) + v3.dist(E, at.tail[at.index.get(arm.bone)!])), liked) }
    let at = evalPose(bones, base), { side, strain } = look(at)
    // Lo que de pie quedaría forzado, echándose hacia ello puede no estarlo
    if (strain > LETS && arm.leans && this.leansTo(e, m, t)) (at = evalPose(bones, this.bowed(base, at, [{ arm, moves: [{ ...m, start: t - 1, end: t - 1 }] }], t, this.stage.up(t), true))), ({ side, strain } = look(at))
    const over = bones[at.index.get(arm.top)!].parent
    const out: Hold = { strain, free: 1 - smooth((strain - LETS) / (GONE - LETS)), side: over === null ? side : qrot(qconj(turnOf(at, at.index.get(over)!)), side) }
    this.grasps.set(key, out)
    return out
  }
  /** Lo que está lejos de verdad se señala: la mano va hacia allí sin salir disparada. */
  private near(p: Vec3, shoulder: Vec3, long: number): Vec3 {
    const d = v3.sub(p, shoulder), far = v3.len(d) / long
    return far <= HOPE ? p : v3.add(shoulder, v3.scale(d, softly(far, HOPE, 0.2) / far))
  }
  /** Una pose con la mano girada `bend` respecto a como iría suelta (`go`), y la muñeca donde haga falta para que esa parte de la mano quede en `to`. */
  private touching(pose: Pose, go: Posed, arm: Arm, to: Vec3, bend: Quat, part: number, side: Vec3): Pose {
    const { bones } = this.rig, i = go.index.get(arm.top)!, j = go.index.get(arm.low)!, k = go.index.get(arm.bone)!, turn = qmul(turnOf(go, k), bend), wrist = v3.sub(to, v3.scale(qrot(turn, v3.norm(v3.sub(bones[k].tail, bones[k].head))), v3.dist(go.head[k], go.tail[k]) * part))
    // Visto hacia la muñeca, el codo sigue donde quedaría yendo con la punta; si casi no se aparta de la recta, hacia donde caiga
    const by = v3.add(v3.sub(go.head[j], go.head[i]), v3.scale(side, 0.15 * v3.dist(go.head[i], go.head[j])))
    return this.handed(this.hinged(bent(this.rig, pose, arm, (p) => p.head[k], wrist, by), arm, 1), arm, turn)
  }
  /** Lo que se gira la mano, respecto a como iría suelta (`go`), para coger algo así: hasta donde dé la muñeca, sin dejar de tocar. */
  private gripped(pose: Pose, go: Posed, arm: Arm, F: Mat4, m: Move, spot: Vec3, side: Vec3, up: Vec3): Quat {
    const { rig } = this, { bend, deg, part } = this.bending(go, arm, F, m, up), k = go.index.get(arm.bone)!, bones = rig.bones, some = (f: number): Quat => (f >= 1 ? bend : qaxis(deg > 1e-9 ? v3.norm([bend[0], bend[1], bend[2]]) : UP, deg * f))
    // Lo que se deja de girar, lo que se pasa la muñeca y lo que se despega la mano: donde menos cueste todo junto, y despegarse es lo que más
    const cost = (f: number): number => {
      const p = this.touching(pose, go, arm, spot, some(f), part, side), at = evalPose(bones, p)
      return (((1 - f) * deg) / 25) ** 2 + (Math.max(0, this.strain(at, arm)) / 2.5) ** 2 + (v3.dist(v3.lerp(at.head[k], at.tail[k], part), spot) / (0.002 * this.size)) ** 2
    }
    if (cost(1) < 0.01) return bend
    // La media de todas, según lo poco que cuesten: con la más barata sola, entre dos iguales la mano saltaría de una a otra
    const all = Array.from({ length: 11 }, (_, n) => cost(n / 10)), least = Math.min(...all), pull = all.map((c) => Math.exp(-10 * (c - least)))
    return some(pull.reduce((sum, w, n) => sum + (w * n) / 10, 0) / pull.reduce((sum, w) => sum + w, 0))
  }
  /** El giro que pondría la mano como se pide, y en grados. Cerca de media vuelta se puede dar por los dos lados: por el que se daría al llegar, siempre. */
  private bending(go: Posed, arm: Arm, F: Mat4, m: Move, up: Vec3, plain = false): { bend: Quat; deg: number; part: number } {
    const { rig } = this, { bones } = rig, k = go.index.get(arm.bone)!, loose = turnOf(go, k), rest = v3.norm(v3.sub(bones[k].tail, bones[k].head)), free = qrot(loose, rest), y = this.fingers(F, m.grip!, free, up)
    let want = qmul(qbetween(free, y), loose)
    if (m.grip!.palm) {
      const n = v3.norm(across(m4.dir(F, m.grip!.palm), y)), was = palmOf(rig, arm)
      want = qmul(qfromAxes(v3.cross(y, n), y, n), qconj(qfromAxes(v3.cross(rest, was), rest, was)))
    }
    let bend = qmul(qconj(loose), want)
    if (bend[3] < 0) bend = bend.map((v) => -v) as unknown as Quat
    if (!plain && bend[3] < 0.42) { const way = this.sense(arm, m); if (way && bend[0] * way[0] + bend[1] * way[1] + bend[2] * way[2] < 0) bend = bend.map((v) => -v) as unknown as Quat }
    return { bend, deg: (2 * Math.acos(clamp(bend[3], -1, 1))) / RAD, part: m.grip!.at ?? 1 }
  }
  /** Por qué lado gira la mano al llegar a un encargo. */
  private sense(arm: Arm, m: Move): Vec3 | null {
    let hit = this.senses.get(m)
    if (hit !== undefined) return hit
    this.senses.set(m, null)
    const { rig } = this, base = this.stage.before(m.end), own = evalPose(rig.bones, base), F = this.stage.frame(m.goal!, m.end, arm.own, base)
    if (!F) return null
    const S = own.head[own.index.get(arm.top)!], j = own.index.get(arm.low)!, k = own.index.get(arm.bone)!, spot = this.near(m4.point(F, isRiding(m.goal) ? m.goal.at : (m.goal as Vec3)), S, v3.dist(S, own.head[j]) + v3.dist(own.head[j], own.tail[k])), go = evalPose(rig.bones, bent(rig, midway(rig, base, [arm.top, arm.low, arm.bone]), arm, (p) => p.tail[k], spot, this.elbow(own, arm, spot).side)), { bend } = this.bending(go, arm, F, m, this.stage.up(m.end), true)
    hit = [bend[0], bend[1], bend[2]]
    this.senses.set(m, hit)
    return hit
  }
  /** Los grados que se pasa la muñeca de lo que da. */
  private strain(at: Posed, arm: Arm): number {
    const { bones, limits } = this.rig, j = at.index.get(arm.low)!, k = at.index.get(arm.bone)!, limit = limits?.[arm.bone], rest = v3.norm(v3.sub(bones[k].tail, bones[k].head)), now = qrot(qconj(turnOf(at, j)), v3.norm(v3.sub(at.tail[k], at.head[k])))
    const from = v3.norm(limit?.around ?? rest)
    return Math.acos(clamp(v3.dot(now, from), -1, 1)) / RAD - (limit?.cone ?? 85)
  }
  /** Gira la mano: casi todo lo que va sobre su eje lo pone el antebrazo, como al dar la vuelta a una llave; la muñeca, lo demás. */
  private handed(pose: Pose, arm: Arm, turn: Quat): Pose {
    const { bones } = this.rig, at = evalPose(bones, pose), j = at.index.get(arm.low)!, k = at.index.get(arm.bone)!, d = v3.norm(v3.sub(at.tail[j], at.head[j])), D = qmul(turn, qconj(turnOf(at, k)))
    const roll = wrap((2 * Math.atan2(v3.dot([D[0], D[1], D[2]], d), D[3])) / RAD)
    pose = rotateWorld(at, pose, arm.low, qaxis(d, clamp(roll - clamp(0.35 * roll, -30, 30), -100, 100)))
    const now = evalPose(bones, pose)
    return { ...pose, [arm.bone]: { ...pose[arm.bone], q: qnorm(qmul(qconj(now.frame[k]), qmul(turn, now.rest[k]))) } }
  }

  /** Gira la cabeza (y el cuello, una parte) hacia lo que mira. Lo que queda detrás no se mira: nadie da la vuelta entera al cuello. */
  private gazed(pose: Pose, g: Gaze, t: number): Pose {
    const { bones } = this.rig, at = evalPose(bones, pose), last = at.index.get(g.bone)!, up = bones[at.index.get(g.chain[0])!].parent, chest = up === null ? QI : turnOf(at, at.index.get(up)!), sure = this.body?.neck.includes(g.bone)
    const eye = v3.lerp(at.head[last], at.tail[last], sure ? 0.5 : 0), angles = (v: Vec3): readonly [number, number] => { const q = v3.norm(qrot(qconj(chest), v)); return [Math.atan2(q[0], -q[1]) / RAD, Math.asin(clamp(q[2], -1, 1)) / RAD] }
    const own = angles(qrot(turnOf(at, last), FRONT))
    let now = own, much = 0
    for (const m of g.moves) {
      const p = progress(m, t)
      if (!p) break
      const F = m.look ? this.stage.frame(m.look, t, g.own) : null, to = F ? angles(v3.sub(m4.point(F, isRiding(m.look) ? m.look.at : (m.look as Vec3)), eye)) : own, goal = F && sure ? gentle(to) : to
      now = [now[0] + (goal[0] - now[0]) * p.u, now[1] + (goal[1] - now[1]) * p.u]
      much += ((F ? 1 : 0) - much) * clamp(p.u, 0, 1)
    }
    if (now[0] === own[0] && now[1] === own[1]) return pose
    const facing = ([yaw, pitch]: readonly [number, number]): Quat => qmul(qaxis([0, 0, 1], yaw), qaxis([1, 0, 0], -pitch)), add = qmul(chest, qmul(qmul(facing(now), qconj(facing(own))), qconj(chest))), want = qmul(add, at.q[last])
    for (const name of g.chain.slice(0, -1)) pose = rotateWorld(evalPose(bones, pose), pose, name, qslerp(QI, add, 0.4 / (g.chain.length - 1)))
    const set = evalPose(bones, pose)
    return this.eyed(this.within({ ...pose, [g.bone]: { ...pose[g.bone], q: qnorm(qmul(qconj(set.frame[last]), want)) } }, g.chain, much), g, t)
  }
  /** Los ojos acaban de llegar a lo que mira la cabeza: ella gira una parte, y ellos el resto, hasta donde dan. */
  private eyed(pose: Pose, g: Gaze, t: number): Pose {
    const { bones } = this.rig, eyes = bones.filter((b) => b.apart && b.parent === g.bone && /^ojo(-\d+)?(\.|$)/.test(b.name))
    if (!eyes.length) return pose
    const at = evalPose(bones, pose), head = turnOf(at, at.index.get(g.bone)!), out: { [bone: string]: Pose[string] } = { ...pose }
    for (const { name } of eyes) {
      const i = at.index.get(name)!, away = (F: Mat4, m: Move): [number, number] => {
        const q = v3.norm(qrot(qconj(head), v3.sub(m4.point(F, isRiding(m.look) ? m.look.at : (m.look as Vec3)), at.head[i]))), yaw = Math.atan2(q[0], -q[1]) / RAD, gone = 1 - smooth((Math.abs(yaw) - 60) / 40)
        return [clamp(yaw, -32, 32) * gone, clamp(Math.asin(clamp(q[2], -1, 1)) / RAD, -24, 24) * gone]
      }
      let yaw = 0, pitch = 0
      for (const m of g.moves) {
        const p = progress(m, t)
        if (!p) break
        // Los ojos llegan antes que la cabeza
        const F = m.look ? this.stage.frame(m.look, t, g.own) : null, u = clamp(1.6 * p.u, 0, 1), to = F ? away(F, m) : [0, 0]
        yaw += (to[0] - yaw) * u
        pitch += (to[1] - pitch) * u
      }
      if (yaw || pitch) out[name] = { ...out[name], q: qnorm(qmul(qconj(at.rest[i]), qmul(qmul(qaxis([0, 0, 1], yaw), qaxis([1, 0, 0], -pitch)), qmul(at.rest[i], pose[name]?.q ?? QI)))) }
    }
    return out
  }

  /** Lo que un hueso gira o apunta por su cuenta. */
  private turned(pose: Pose, { bone, moves }: { readonly bone: string; readonly moves: readonly Move[] }, t: number): Pose {
    const { bones } = this.rig, mine = new Set([bone])
    let much = 0
    for (const m of moves) {
      const p = m.turn ? progress(m, t) : null
      if (!p) continue
      pose = rotateWorld(evalPose(bones, pose), pose, bone, qaxis(m.turn!.axis, m.turn!.deg * (p.n + p.u)))
      much = Math.max(much, clamp(p.u, 0, 1))
    }
    const at = evalPose(bones, pose), i = at.index.get(bone)!, own = v3.norm(v3.sub(at.tail[i], at.head[i]))
    let to = own
    for (const m of moves) {
      const p = m.aim === undefined ? null : progress(m, t)
      if (!p) continue
      const F = m.aim ? this.stage.frame(m.aim, t, mine) : null, goal = F ? v3.norm(v3.sub(m4.point(F, isRiding(m.aim) ? m.aim.at : (m.aim as Vec3)), at.head[i])) : own
      to = v3.norm(qrot(qslerp(QI, qbetween(to, goal), p.u), to))
      much = Math.max(much, clamp(p.u, 0, 1))
    }
    if (!same(to, own)) pose = rotateWorld(at, pose, bone, qbetween(own, to))
    return this.within(pose, [bone], much)
  }
}

/** Los grados que cambia de lado un codo de un momento a otro. De lo que va pegado al propio cuerpo no se sabe de antemano: nada. */
const swung = (a: Hold, b: Hold): number => (a.side === UP || b.side === UP ? 0 : Math.acos(clamp(v3.dot(a.side, b.side), -1, 1)) / RAD)
/** Hasta dónde se gira una cabeza para mirar hacia ahí: cada vez menos y, si está detrás, nada. */
function gentle([yaw, pitch]: readonly [number, number]): readonly [number, number] {
  const far = Math.abs(yaw), left = 1 - smooth((far - GAZE.behind) / GAZE.gone)
  return [Math.sign(yaw) * softly(far, GAZE.yaw, GAZE.more) * left, Math.sign(pitch) * softly(Math.abs(pitch), GAZE.pitch, GAZE.more) * left]
}
