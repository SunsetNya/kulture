// Un personaje en un instante: lo que suena, fundido; y los pies que pisan, quietos en el suelo aunque el camino tuerza, cambie el
// paso o se pare. Un pie que pisa no se corrige mirando el fotograma de antes: se mira la pisada entera, cuánto resbala la parte de
// la suela que toca en cada momento, y se le quita. Así sigue siendo función del tiempo. Mientras va por el aire pasa poco a poco
// de lo que se corrigió en una pisada a lo de la siguiente.
//
// Donde el suelo sube y baja, cada pisada mira además en qué se posa: el peldaño (sin pisar el canto) o la cuesta (con el pie inclinado
// como ella). Lo que hacía el pie sobre un suelo llano lo hace igual sobre ese. Y el que avanza se levanta lo que haga falta para librar.

import { type Mat4, type Vec3, m4, v3, hypot, hypot2 } from "../math/vec.ts"
import type { Obj } from "../core/doc.ts"
import { type Layer, layersAt, lengthOf, playsOf } from "../core/motion.ts"
import { type Clip, type Pose, type Posed, type Quat, type RigDef, around, kept, qaxis, qmul, qrot, sampleMorphs, tall } from "./rig.ts"
import { type Faces, type Voice, branchOf, mixFaces, mixPoses, sharesOf } from "./blend.ts"
import { type Plant, deepOf, folds, lowOf, playPose, posedOf, reachOf, settle, solesOf, tautness } from "./play.ts"
import { feetOf, legLong, lowest, nearGround } from "./plant.ts"
import type { Arch, Relief, Stride, Sweep } from "./relief.ts"
import { type TaskStage, Tasks } from "./tasks.ts"
import { lazily } from "../core/lazy.ts"

const reliefLater = lazily(import.meta.url)<typeof import("./relief.ts")>("./relief.ts")

/** Cada cuánto se mira una pisada, en segundos, y cuántas veces como mucho. */
const STEP = 1 / 60, MOST = 20000
/** Lo que manda en un pie menos que esto no lo levanta del suelo. */
const FAINT = 0.02

/** Un instante de una animación dentro de su duración: 3.2 vueltas son 0.2. */
export const wrapped = ({ duration, loop }: Clip, t: number): number => (loop ? ((t % duration) + duration) % duration : Math.min(t, duration))

/** De quien pisa: el sitio del esqueleto en un instante, visto desde un suelo. */
export type Ground = (t: number) => Mat4
/** El suelo que sube y baja por donde anda alguien, en un instante. Los sitios, en el espacio del camino. */
export type Climb = {
  readonly relief: Relief
  /** Del esqueleto a ese espacio, y qué es arriba en él. */
  readonly place: Mat4
  readonly up: Vec3
  /** Lo que mide ahí un metro del relieve, y a qué altura está el 0 del relieve. */
  readonly metre: number
  readonly level: number
  /** A qué metros del camino queda un sitio, cuánto a su izquierda y hacia dónde va ahí. */
  readonly trace: (p: Vec3) => { readonly s: number; readonly left: number; readonly way: Vec3 }
}
/** Lo que un personaje pregunta a la escena. */
export type Stage = {
  /** Los suelos por los que puede andar: el mundo y, si va en algo que se mueve, eso. */
  readonly grounds: readonly Ground[]
  /** ¿Se mueve su cuerpo entero por la escena? Y hasta cuándo. */
  readonly travels: boolean
  readonly until: number
  /** Si anda por donde el suelo sube y baja. null: en ese instante va por llano. */
  readonly climb?: (t: number) => Climb | null
}
/** Los gestos de una malla en el documento. */
export type Rest = (mesh: string) => { readonly [name: string]: number }

/** Lo que hay que mover y girar un pie, en el espacio del esqueleto, para dejarlo quieto. `turn`, en radianes, de pie; `tilt`, lo que se inclina con el suelo: su eje, y en su largo los radianes. */
type Fix = { readonly by: Vec3; readonly turn: number; readonly tilt?: Vec3 }
/** Dónde se posa un pie, en el espacio del camino: el sitio del tobillo si el suelo fuera llano, el de verdad (los dos a la altura del suelo de verdad), hacia dónde mira ese suelo y qué perfil pisa. */
type Land = { readonly from: Vec3; readonly at: Vec3; readonly facing: Vec3; readonly left: boolean; /** A qué altura del relieve, y cuánto sube el suelo por metro hacia delante. */ readonly z: number; readonly ahead: number }
/** Lo que un pie que va por el aire se separa del suelo como poco a mitad de camino, en alturas del esqueleto. */
const CLEAR = 0.01
const NONE: Fix = { by: [0, 0, 0], turn: 0 }
/** Cómo resbala un pie en una pisada: por momentos, qué punto toca, dónde está y cuánto lleva resbalado. */
type Slide = { readonly ground: Ground; readonly step: number; readonly n: number; readonly touch: Int32Array; readonly spot: Float64Array; readonly yaw: Float64Array; readonly faced: Float64Array; readonly slip: Float64Array; readonly anchor: number; readonly spread: number; readonly travel: number; readonly worst: number }
/** Una pisada. `slide`: sin mirar todavía, undefined; null, no hay nada que corregir. `first` y `last`: lo que se corrige al empezar y al acabar. */
type Stand = { readonly from: number; to: number; slide?: Slide | null; first?: Fix; last?: Fix; land?: Land | null; /** Cómo pasa el pie a la siguiente. */ step?: { readonly arch: Arch; readonly stride: Stride; readonly toe: number; /** Dónde está la puntera al salir y al llegar. */ readonly ends: readonly [Vec3, Vec3]; /** El suelo con el que se mide, si empieza en el de un camino y acaba en el de otro. */ readonly through: Climb | null } }
type Foot = { readonly i: number; readonly name: string; readonly rests: boolean; readonly stands: Stand[]; on: boolean }
/** Un instante de lo que suena: la pose fundida y cada pie por donde lo lleva. `moved`: no es justo donde lo deja la pose. */
type Frame = { readonly voices: readonly Voice[]; readonly pose: Pose; readonly at: Posed; readonly feet: readonly (Plant & { readonly moved: boolean })[] }

const yawOf = (m: Mat4): number => Math.atan2(m[1], m[0])
/** El giro que lleva «arriba» a mirar hacia `n`, como eje y radianes; y ese giro. */
const tiltTo = (n: Vec3): Vec3 => { const x = v3.cross([0, 0, 1], n), sin = v3.len(x); return sin < 1e-9 ? [0, 0, 0] : v3.scale(x, Math.atan2(sin, n[2]) / sin) }
const tilting = (v: Vec3): Quat => { const a = v3.len(v); return a < 1e-9 ? [0, 0, 0, 1] : qaxis(v3.scale(v, 1 / a), (a * 180) / Math.PI) }
const wrap = (a: number): number => a - 2 * Math.PI * Math.round(a / (2 * Math.PI))
const smooth = (x: number): number => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x))

const stays = new WeakMap<Clip, Map<string, boolean>>()
/** ¿Está ese hueso en el mismo sitio en todas las claves? */
function still(rig: RigDef, clip: Clip, name: string): boolean {
  let mine = stays.get(clip)
  if (!mine) stays.set(clip, (mine = new Map()))
  let hit = mine.get(name)
  if (hit === undefined) {
    const tiny = 1e-3 * tall(rig), at = clip.keys.map((k) => posedOf(rig.bones, k.pose)), i = at[0].index.get(name)!
    mine.set(name, (hit = at.every((p) => v3.dist(p.head[i], at[0].head[i]) < tiny && v3.dist(p.tail[i], at[0].tail[i]) < tiny)))
  }
  return hit
}

/** Lo que dan las animaciones de un esqueleto, con los pies en el suelo. Mirar las pisadas cuesta: vale mientras no cambien él, lo que le suena ni por dónde va. */
export class Actor {
  private readonly o: Obj
  private readonly rig: RigDef
  private readonly stage: Stage
  private readonly feet: Foot[]
  /** Hasta dónde se ha mirado quién pisa; a partir de `calm` todo lo que queda se repite cada `cycle` segundos, o está quieto. */
  private seen = 0
  private readonly calm: number
  /** Cuándo suena lo que puso una orden de andar: ahí el cuerpo va con los pies, y se corrige lo que haga falta. */
  private readonly walks: readonly (readonly [number, number])[]
  private readonly cycle: number
  private readonly floor: number
  private deep = false

  constructor(o: Obj, stage: Stage) {
    const rig = o.rig!, plays = playsOf(o).filter((p) => rig.clips[p.clip]?.keys.length)
    this.o = o
    this.rig = rig
    this.stage = stage
    // Sin nada clavado no se sabe dónde se quería pisar; en el sitio y sin fundir nada, la animación ya es exacta
    const pins = new Set(plays.flatMap((p) => rig.clips[p.clip].keys.flatMap((k) => k.pins ?? []))), full = plays.filter((p) => !p.adds), mixes = full.length > 1 || full.some((p) => p.fade || (p.weight ?? 1) < 1)
    const names = pins.size && (stage.travels || mixes) ? feetOf(rig).filter((b) => pins.has(b)) : [], index = posedOf(rig.bones, rig.pose).index
    this.floor = Math.min(...names.flatMap((b) => solesOf(rig, index.get(b)!).map((p) => p[2])))
    this.feet = names.map((name) => ({ i: index.get(name)!, name, rests: this.near(index.get(name)!, rig.pose), stands: [], on: false }))
    this.walks = plays.filter((p) => p.part !== undefined).map((p) => [p.start, (p.end ?? Infinity) + (p.leave ?? p.fade ?? 0)])
    this.calm = Math.max(stage.until, ...plays.map((p) => (p.end ?? (lengthOf(o, p).loop ? p.start : p.start + lengthOf(o, p).long)) + Math.max(p.fade ?? 0, p.leave ?? 0)))
    this.cycle = Math.max(1, ...plays.map((p) => (lengthOf(o, p).loop ? lengthOf(o, p).long : 0)))
    for (const f of this.feet) if ((f.on = this.down(f, 0))) f.stands.push({ from: 0, to: Infinity })
  }

  private near(i: number, pose: Pose): boolean {
    return lowest(this.rig, i, pose, this.floor) <= nearGround(this.rig)
  }

  private layers(t: number): Layer[] {
    return layersAt(this.o, t).filter((l) => this.rig.clips[l.play.clip]?.keys.length)
  }
  private mask(l: Layer): ReadonlySet<string> | null {
    return l.play.bones ? branchOf(this.rig.bones, l.play.bones) : null
  }

  /** ¿Pisa ese pie en ese instante de una animación? Lo que está clavado y lo que no se mueve de su sitio, si está en el suelo. */
  private treads(f: Foot, clip: Clip, t: number): boolean {
    const x = around(clip, t)
    if (!x) return false
    if (x.a === x.b || x.b.ease === "step") return this.near(f.i, x.a.pose)
    return x.a.pins?.includes(f.name) || (!clip.keys.some((k) => k.pins?.includes(f.name)) && still(this.rig, clip, f.name) && this.near(f.i, x.a.pose))
  }

  /** ¿Está ese pie en el suelo? Lo está si lo tiene ahí todo lo que suena: con que una lo lleve por el aire, a medias también va por el aire. */
  private down(f: Foot, t: number): boolean {
    const layers = this.layers(t), { base, each } = sharesOf(layers.map((l) => ({ weight: l.weight, bones: this.mask(l), adds: l.play.adds })), f.name)
    return (f.rests || base < FAINT) && layers.every((l, k) => each[k] < FAINT || this.treads(f, this.rig.clips[l.play.clip], l.time))
  }

  /** Mira un poco más allá quién pisa. */
  private further(): void {
    const from = this.seen, to = from + STEP
    for (const f of this.feet) {
      const on = this.down(f, to)
      if (on === f.on) continue
      let a = from, b = to
      for (let n = 0; n < 30; n++) {
        const m = (a + b) / 2
        if (this.down(f, m) === on) b = m
        else a = m
      }
      if (on) f.stands.push({ from: b, to: Infinity })
      else f.stands[f.stands.length - 1].to = b
      f.on = on
    }
    this.seen = to
  }

  /** La pisada de un pie en un instante, o las dos entre las que va por el aire. */
  private around(f: Foot, t: number): { now?: Stand; before?: Stand; after?: Stand } {
    const last = Math.max(t, this.calm) + 3 * this.cycle
    for (;;) {
      let k = f.stands.length - 1
      while (k >= 0 && f.stands[k].from > t) k--
      const now = f.stands[k], after = f.stands[k + 1], on = now?.to > t
      // Hay que haber visto acabar la pisada: lo que se corrige depende de toda ella
      if (this.seen > last || (on ? now : after)?.to < Infinity) return on ? { now } : { before: now, after }
      this.further()
    }
  }

  /** Lo que suena en un instante, ya fundido, y por dónde lleva a cada pie. */
  private frame(t: number): Frame {
    const { rig } = this, voices = this.layers(t).map((l): Voice => {
      const clip = rig.clips[l.play.clip], at = wrapped(clip, l.time)
      return { pose: playPose(rig, clip, at), faces: sampleMorphs(clip, at), weight: l.weight, bones: this.mask(l), ...(l.play.adds ? { adds: true } : {}) }
    })
    const pose = mixPoses(rig.pose, voices), at = posedOf(rig.bones, pose)
    return { voices, pose, at, feet: this.feet.map((f) => {
      const plain = { i: f.i, at: at.head[f.i], q: at.q[f.i], side: folds(rig, at, f.i), taut: tautness(at, f.i), moved: false }, { base, each } = sharesOf(voices, f.name)
      if (base >= 1 || each.some((w) => w >= 1)) return plain
      // Entre varias, el pie va por en medio de por donde lo lleva cada una, y a esa altura: fundir los giros lo sacaría de ahí
      let go: Vec3 = [0, 0, 0], low = 0
      const add = (p: Pose, w: number): void => {
        if (!(w > 0)) return
        const one = posedOf(rig.bones, p)
        go = v3.add(go, v3.scale(one.head[f.i], w))
        low += w * lowOf(rig, one, f.i)
      }
      add(rig.pose, base)
      voices.forEach((v, k) => add(v.pose, each[k]))
      return { ...plain, at: [go[0], go[1], low - deepOf(rig, at, f.i, plain.q)], moved: true }
    }) }
  }

  /** Cómo resbala una pisada entera, vista desde un suelo. */
  private slide(f: number, s: Stand, ground: Ground): Slide {
    const { rig } = this, { i } = this.feet[f], sole = solesOf(rig, i), root = rig.bones[0].head
    const end = Math.min(s.to, Math.max(s.from, this.calm) + this.cycle), n = Math.max(1, Math.min(MOST, Math.ceil((end - s.from) / STEP))), step = (end - s.from) / n
    const touch = new Int32Array(n + 1), spot = new Float64Array((n + 1) * 2), yaw = new Float64Array(n + 1), faced = new Float64Array(n + 1), slip = new Float64Array((n + 1) * 2)
    // De cada momento: el tobillo, y lo que va de él al punto que toca y al que tocaba en el de antes
    const ankle: Vec3[] = [], here: Vec3[] = [], there: Vec3[] = []
    let travel = 0, was: Vec3 | null = null, size = 1
    for (let k = 0; k <= n; k++) {
      // Al final de la pisada ya manda lo siguiente: se mira justo antes
      const t = k === n ? end - 1e-9 : s.from + k * step, { at, feet } = this.frame(t), R = ground(t), foot = feet[f], off = sole.map((p) => m4.dir(R, reachOf(rig, at, i, foot.q, p)))
      touch[k] = off.reduce((best, p, j) => (p[2] < off[best][2] - 1e-9 ? j : best), 0)
      ankle.push(m4.point(R, foot.at))
      here.push(off[touch[k]])
      there.push(off[k ? touch[k - 1] : touch[k]])
      faced[k] = yawOf(R)
      yaw[k] = k ? yaw[k - 1] + wrap(faced[k] - faced[k - 1]) : 0
      // Lo que avanza el cuerpo, y lo que anda un pie cuando se gira en el sitio
      const body = m4.point(R, root)
      if (was) travel += hypot2(body[0] - was[0], body[1] - was[1]) + Math.abs(yaw[k] - yaw[k - 1]) * 0.25 * tall(rig) * size
      was = body
      if (!k) size = hypot(R[8], R[9], R[10])
    }
    const scale = tall(rig) * size, hop = (k: number): number => hypot2(ankle[k + 1][0] + there[k + 1][0] - ankle[k][0] - here[k][0], ankle[k + 1][1] + there[k + 1][1] - ankle[k][1] - here[k][1])
    // De qué momento es el sitio bueno: del rato en que no resbala (de pie, o la parte de la pisada que ya va sola) o, si no, de la mitad
    let anchor = n >> 1, most = 2, run = 0, sum = 0
    for (let k = 0; k < n; k++) {
      sum += hop(k)
      run = hop(k) < 1e-5 * scale && Math.abs(yaw[k + 1] - yaw[k]) < 1e-5 ? run + 1 : 0
      if (run > most) (most = run), (anchor = k + 1 - (run >> 1))
    }
    // Empieza a andar en el primer instante: hasta entonces estaba de pie
    if (most === 2 && s.from === 0 && hop(0) < (0.1 * sum) / n) anchor = 0
    const turned = (k: number, p: Vec3): Vec3 => {
      const a = yaw[anchor] - yaw[k], c = Math.cos(a), z = Math.sin(a)
      return [ankle[k][0] + c * p[0] - z * p[1], ankle[k][1] + z * p[0] + c * p[1], 0]
    }
    for (let k = 0; k <= n; k++) {
      const p = turned(k, here[k])
      ;(spot[k * 2] = p[0]), (spot[k * 2 + 1] = p[1])
      if (!k) continue
      const q = turned(k, there[k])
      slip[k * 2] = slip[k * 2 - 2] + q[0] - spot[k * 2 - 2]
      slip[k * 2 + 1] = slip[k * 2 - 1] + q[1] - spot[k * 2 - 1]
    }
    let worst = 0
    const lo = [Infinity, Infinity], hi = [-Infinity, -Infinity]
    for (let k = 0; k <= n; k++) {
      worst = Math.max(worst, hypot2(slip[k * 2] - slip[anchor * 2], slip[k * 2 + 1] - slip[anchor * 2 + 1]), Math.abs(yaw[k] - yaw[anchor]) * 0.1 * scale)
      for (const j of [0, 1]) (lo[j] = Math.min(lo[j], slip[k * 2 + j])), (hi[j] = Math.max(hi[j], slip[k * 2 + j]))
    }
    return { ground, step, n, touch, spot, yaw, faced, slip, anchor, spread: hypot2(hi[0] - lo[0], hi[1] - lo[1]) / scale, travel: travel / scale, worst: worst / scale }
  }

  /** Lo que se le quita a una pisada, o null si no hay nada que quitar: ya es exacta, o el cuerpo va a otra cosa (se desliza, anda en el sitio). */
  private slideOf(f: number, s: Stand): Slide | null {
    if (s.slide === undefined) {
      this.deep = true
      const all = this.stage.grounds.map((g) => this.slide(f, s, g)), best = all.reduce((a, b) => (b.spread < a.spread ? b : a))
      this.deep = false
      const most = this.walks.some(([from, to]) => s.from < to && from < s.to) ? (this.feet.length > 2 ? 0.44 : 0.3) : 0.4 * best.travel + 0.03
      s.slide = best.worst > 1e-4 && best.spread <= most ? best : null
    }
    return s.slide
  }

  /** Lo que hay que corregir un pie en un instante de una pisada: quieto y, si el suelo sube y baja, posado en él. */
  private fixed(f: number, s: Stand, t: number, frame: Frame): Fix {
    const flat = this.unslid(f, s, t, frame), land = this.stage.climb ? this.landOf(f, s) : null, c = land && this.stage.climb!(t)
    if (!c) return flat
    // Lo que hace el pie sobre el suelo llano del esqueleto, rodar del talón a la punta, lo hace sobre el de verdad
    const back = m4.invert(c.place), under = m4.point(back, land.from), tilt = tiltTo(v3.norm(m4.dir(back, land.facing))), foot = frame.feet[f]
    const put = v3.add(m4.point(back, land.at), qrot(tilting(tilt), v3.sub(v3.add(foot.at, flat.by), [under[0], under[1], this.floor])))
    return { by: v3.sub(put, foot.at), turn: flat.turn, tilt }
  }

  /** Dónde se posa un pie en una pisada. Se mira cuando está plano: en el momento bueno, si resbalaba, o a mitad. */
  private landOf(f: number, s: Stand): Land | null {
    if (s.land !== undefined) return s.land
    const w = this.slideOf(f, s), t = w ? s.from + w.anchor * w.step : s.to < Infinity ? (s.from + s.to) / 2 : Math.max(s.from, this.calm), c = this.stage.climb!(t)
    if (!c) return (s.land = null)
    const frame = this.frame(t), { i } = this.feet[f], foot = frame.feet[f], { by, turn } = this.unslid(f, s, t, frame), q = qmul(qaxis([0, 0, 1], (turn * 180) / Math.PI), foot.q)
    const ankle = v3.add(foot.at, by), spot = m4.point(c.place, [ankle[0], ankle[1], this.floor]), here = c.trace(spot), reach = solesOf(this.rig, i).map((p) => c.trace(m4.point(c.place, v3.add(ankle, reachOf(this.rig, frame.at, i, q, p)))).s - here.s)
    const { relief } = c, left = here.left >= 0, L = reliefLater().landingOn(left ? relief.left : relief.right, left ? relief.right : relief.left, reliefLater().acrossAt(relief, here.s) ? (left ? -2 : 2) * relief.side : 0, here.s, Math.min(...reach), Math.max(...reach))
    // El perfil es el de un pie a su distancia del camino; al girarse en una cuesta de lado, los pies quedan más cerca o más lejos
    const flat = v3.sub(spot, v3.scale(c.up, v3.dot(c.up, spot))), z = L.z + L.across * (here.left - (left ? 1 : -1) * relief.side), at = v3.add(flat, v3.scale(c.up, c.level + z * c.metre)), side = v3.cross(c.up, here.way)
    return (s.land = { from: at, at: v3.add(at, v3.scale(here.way, L.shift * c.metre)), facing: v3.norm(v3.sub(c.up, v3.add(v3.scale(here.way, L.ahead), v3.scale(side, L.across)))), left, z, ahead: L.ahead })
  }

  /** Lo que resbala un pie en un instante de una pisada, para quitárselo. `at`: por dónde lo lleva la animación en ese instante. */
  private unslid(f: number, s: Stand, t: number, frame: Frame): Fix {
    const w = this.slideOf(f, s)
    if (!w) return NONE
    const { i } = this.feet[f], x = Math.min((t - s.from) / w.step, w.n), k = Math.min(w.n - 1, Math.floor(x)), R = w.ground(t), foot = frame.feet[f]
    const yaw = w.yaw[k] + wrap(yawOf(R) - w.faced[k]), turn = w.yaw[w.anchor] - yaw, c = Math.cos(turn), z = Math.sin(turn)
    const A = m4.point(R, foot.at), p = m4.dir(R, reachOf(this.rig, frame.at, i, foot.q, solesOf(this.rig, i)[w.touch[k]]))
    const by = [0, 1].map((j) => w.slip[w.anchor * 2 + j] - w.slip[k * 2 + j] - (A[j] + (j ? z * p[0] + c * p[1] : c * p[0] - z * p[1]) - w.spot[k * 2 + j]))
    return { by: m4.dir(m4.invert(R), [by[0], by[1], 0]), turn: turn * (m4.det3(R) < 0 ? -1 : 1) }
  }

  /** Lo que hay que corregir un pie en un instante, pise o vaya por el aire. */
  private fix(f: number, t: number, frame: Frame): Fix {
    const { now, before, after } = this.around(this.feet[f], t)
    if (now) return this.fixed(f, now, t, frame)
    const edge = (s: Stand, at: number): Fix => (this.stage.climb || this.slideOf(f, s) ? this.fixed(f, s, at, this.frame(at)) : NONE)
    const a = before ? (before.last ??= edge(before, before.to - 1e-9)) : NONE, b = after ? (after.first ??= edge(after, after.from)) : this.hover(f, t, frame), from = before?.to ?? 0, long = (after?.from ?? from + 0.5) - from, u = before ? smooth((t - from) / long) : 1
    const by = v3.lerp(a.by, b.by, u)
    // Al arrancar y al parar, lo que se levanta el pie es casi nada: que no vaya rozando
    const over = before && after ? this.over(f, frame, (t - from) / long) : 0
    by[2] += over
    const turn = a.turn + (b.turn - a.turn) * u
    if (!a.tilt && !b.tilt) return { by, turn }
    const fix: Fix = { by, turn, tilt: v3.lerp(a.tilt ?? [0, 0, 0], b.tilt ?? [0, 0, 0], u) }
    if (!before?.land || !after?.land) return fix
    const { arch, stride, toe, ends, through } = (before.step ??= this.stepOver(f, before, after)), air = this.sweep(f, t, frame, fix, (t - from) / long, toe, before.land.ahead + (after.land.ahead - before.land.ahead) * u, over, through)
    if (!air) return fix
    // La puntera y el suelo que lleva debajo, donde dice el paso
    const { c, x, under } = air, go = reliefLater().archAt(arch, stride, x), way = c.trace(air.spot).way, back = m4.invert(c.place)
    // En una cuesta, al despegar la suela aún va girando y avanza antes de subir: que se separe de ella según se aleja de donde pisaba
    const most = (CLEAR * tall(this.rig) * v3.len(m4.dir(c.place, [0, 0, 1]))) / c.metre, gone = Math.min(...ends.map((p) => hypot2(go.s - x.toe + v3.dot(v3.sub(air.spot, p), way), v3.dot(v3.sub(air.spot, p), v3.cross(c.up, way))))) / c.metre, clear = most * (1 - Math.exp((-0.4 * gone) / most))
    const lift = x.points.reduce((m, p) => (reliefLater().steepAt(p.line, go.s + p.s) ? Math.max(m, reliefLater().heightAt(p.line, go.s + p.s) + clear - go.z - p.z) : m), 0)
    return { ...fix, by: v3.add(by, v3.scale(m4.dir(back, v3.add(v3.scale(way, go.s - x.toe), v3.scale(c.up, go.z - under + lift))), c.metre)) }
  }

  /** Un pie que no va a pisar, pero está donde el suelo sube y baja (la puntera del que se arrodilla): a la altura y con la inclinación de lo que tiene debajo. */
  private hover(f: number, t: number, frame: Frame): Fix {
    const c = this.stage.climb?.(t), foot = frame.feet[f]
    if (!c) return NONE
    const spot = m4.point(c.place, [foot.at[0], foot.at[1], this.floor]), { s, left, way } = c.trace(spot), { relief } = c, line = left >= 0 ? relief.left : relief.right, across = reliefLater().acrossAt(relief, s), ahead = reliefLater().steepAt(line, s) ? (reliefLater().heightAt(line, s + 0.05) - reliefLater().heightAt(line, s - 0.05)) / 0.1 : 0
    const z = c.level + (reliefLater().heightAt(line, s) + across * (left - (left >= 0 ? relief.side : -relief.side))) * c.metre, back = m4.invert(c.place), at = m4.point(back, v3.add(spot, v3.scale(c.up, z - v3.dot(c.up, spot)))), tilt = tiltTo(v3.norm(m4.dir(back, v3.sub(c.up, v3.add(v3.scale(way, ahead), v3.scale(v3.cross(c.up, way), across))))))
    return { by: v3.sub(v3.add(at, qrot(tilting(tilt), [0, 0, foot.at[2] - this.floor])), foot.at), turn: 0, tilt }
  }

  /** Dónde está la suela de un pie que va por el aire. `toe`: cuál de sus puntos es la puntera; `slope`: lo que sube por metro el suelo que lleva debajo; `over`: lo que ya se ha levantado de más; `through`: el suelo con el que se mide todo el paso, si por el camino cambia. */
  private sweep(f: number, t: number, frame: Frame, { by, turn, tilt }: Fix, u: number, toe: number, slope: number, over = 0, through: Climb | null = null): { c: Climb; x: Sweep; under: number; spot: Vec3 } | null {
    const here = this.stage.climb!(t), { i } = this.feet[f], foot = frame.feet[f], sole = solesOf(this.rig, i)
    if (!here) return null
    const c = through ? { ...through, place: here.place } : here
    const q = qmul(tilting(tilt ?? [0, 0, 0]), qmul(qaxis([0, 0, 1], (turn * 180) / Math.PI), foot.q)), at = v3.add(foot.at, by), k = v3.len(m4.dir(c.place, [0, 0, 1])) / c.metre
    const spots = sole.map((p) => m4.point(c.place, v3.add(at, reachOf(this.rig, frame.at, i, q, p)))), on = spots.map(c.trace), ankle = c.trace(m4.point(c.place, at)).s, high = spots.map((p, j) => (v3.dot(c.up, p) - c.level) / c.metre)
    // Lo que la animación separa el pie de su suelo llano dice a qué altura queda ese suelo. En una cuesta de lado, cada punto tiene el suelo a la altura de lo que se aparta
    const { left, right, side } = c.relief, over1 = c.trace(m4.point(c.place, at)).left, tip = reliefLater().acrossAt(c.relief, on[toe].s), aside = (p: { readonly left: number }): number => tip * (p.left - (p.left >= 0 ? side : -side))
    const lift = (Math.max(0, foot.at[2] + deepOf(this.rig, frame.at, i, foot.q) - this.floor) + over) * k, under = Math.min(...high.map((z, j) => z - slope * (on[j].s - ankle) - tip * (on[j].left - over1))) - lift
    return { c, under, spot: spots[toe], x: { u, toe: on[toe].s, ankle: ankle - on[toe].s, points: on.map((p, j) => ({ s: p.s - on[toe].s, z: high[j] - under - aside(p), line: p.left >= 0 ? left : right })) } }
  }
  /** Cómo pasa un pie de una pisada a la siguiente librando los cantos y los bultos que hay en medio. */
  private stepOver(f: number, before: Stand, after: Stand): NonNullable<Stand["step"]> {
    // Un paso que empieza en el suelo de un camino y acaba en el de otro: cada uno cuenta los metros desde su sitio, así que entero con el del que llega
    const leaves = this.stage.climb!(before.to - 1e-9), comes = this.stage.climb!(after.from), through = leaves && comes && leaves.relief !== comes.relief ? comes : null
    const A = before.land!, B = after.land!, a = before.last!, b = after.first!, long = after.from - before.to, N = 24, see = (u: number, toe: number) => {
      const t = u <= 0 ? before.to - 1e-9 : u >= 1 ? after.from : before.to + long * u, e = smooth(u)
      return this.sweep(f, t, this.frame(t), { by: v3.lerp(a.by, b.by, e), turn: a.turn + (b.turn - a.turn) * e, tilt: v3.lerp(a.tilt ?? [0, 0, 0], b.tilt ?? [0, 0, 0], e) }, u, toe, A.ahead + (B.ahead - A.ahead) * e, 0, through)
    }
    // La puntera: lo que va más adelante al salir. Y la altura del suelo, la de debajo del tobillo tal como queda: con el pie inclinado no es la de donde pisa, y el paso saldría con un escalón
    const out = see(0, 0)!, way = Math.sign(see(1, 0)!.x.toe - out.x.toe) || 1, toe = out.x.points.reduce((n, p, j) => (way * p.s > way * out.x.points[n].s ? j : n), 0), first = see(0, toe)!, last = see(1, toe)!, from = first.x, to = last.x
    const grow = v3.len(m4.dir(out.c.place, [0, 0, 1])) / out.c.metre, stride: Stride = { toe: [from.toe, to.toe], ankle: [from.toe + from.ankle, to.toe + to.ankle], z: [first.under, last.under], ground: out.c.relief.body }
    return { arch: reliefLater().archOver(Array.from({ length: N - 1 }, (_, k) => see((k + 1) / N, toe)?.x ?? []).flat(), stride, 2 * CLEAR * tall(this.rig) * grow, 0.5 * legLong(this.rig) * grow), stride, toe, ends: [first.spot, last.spot], through }
  }

  /** Lo que le falta a un pie que va por el aire para no rozar el suelo, a esa parte del camino. Entra poco a poco. */
  private over(f: number, { at, feet }: Frame, u: number): number {
    const foot = feet[f], want = 4 * CLEAR * tall(this.rig) * Math.max(0, u * (1 - u)), low = foot.at[2] + deepOf(this.rig, at, foot.i, foot.q) - this.floor
    return low >= 2 * want ? 0 : low <= 0 ? want - low : (2 * want - low) ** 2 / (4 * want)
  }

  /** La pose y los gestos en un instante. */
  at(t: number, rest: Rest): { pose: Pose; faces: Faces } {
    const frame = this.frame(t), faces = mixFaces(frame.voices, rest)
    if (!this.feet.length || this.deep) return { pose: frame.pose, faces }
    const fixes = this.feet.map((_, f) => this.fix(f, t, frame))
    if (!frame.feet.some((p) => p.moved) && !fixes.some((x) => x !== NONE && (v3.len(x.by) > 1e-9 || Math.abs(x.turn) > 1e-9 || !!x.tilt))) return { pose: frame.pose, faces }
    const up = v3.norm(m4.dir(m4.invert(this.stage.grounds[0](t)), [0, 0, 1]))
    // La rodilla se dobla en el mismo plano, girado con la pierna: corriendo cuesta arriba el pie pasa tan alto que lo de «hacia delante» queda en la propia línea de la pierna
    const { bones } = this.rig, turned = (p: Plant, to: Vec3): Vec3 => { const up = frame.at.index.get(bones[p.i].parent!)!, H = frame.at.head[frame.at.index.get(bones[up].parent!)!]; return kept(p.side, v3.sub(frame.at.head[p.i], H), v3.sub(to, H)) }
    return { pose: settle(this.rig, frame.pose, frame.feet.map((p, f): Plant => ({ i: p.i, side: turned(p, v3.add(p.at, fixes[f].by)), taut: p.taut, at: v3.add(p.at, fixes[f].by), q: qmul(tilting(fixes[f].tilt ?? [0, 0, 0]), qmul(qaxis(up, (fixes[f].turn * 180) / Math.PI), p.q)) }))).pose, faces }
  }
}

/** Un personaje en la escena: lo que dan sus animaciones y, encima, lo que hacen sus huesos por su cuenta (coger, mirar, señalar). */
export class Performer {
  private readonly base: Actor
  private readonly rest: Rest
  private readonly tasks: Tasks | null
  /** Las poses a medias de los instantes que se están calculando: lo que lleva una mano hace falta para saber a dónde mira la cabeza. */
  private readonly open = new Map<number, Pose>()

  constructor(base: Actor, o: Obj, rest: Rest, stage: Omit<TaskStage, "before">) {
    this.base = base
    this.rest = rest
    const names = new Set(o.rig!.bones.map((b) => b.name)), jobs = (o.motion?.moves ?? []).filter((m) => m.bone !== undefined && names.has(m.bone))
    this.tasks = jobs.length ? new Tasks(o.rig!, jobs, { ...stage, before: (t) => base.at(t, rest).pose }) : null
  }

  at(t: number): { pose: Pose; faces: Faces } {
    const half = this.open.get(t)
    if (half) return { pose: half, faces: {} }
    const { pose, faces } = this.base.at(t, this.rest)
    if (!this.tasks) return { pose, faces }
    this.open.set(t, pose)
    try {
      return { pose: this.tasks.at(t, pose, (p) => void this.open.set(t, p)), faces }
    } finally {
      this.open.delete(t)
    }
  }
}
