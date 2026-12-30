// Cuerpos rígidos que caen, chocan, ruedan y se apilan hasta quedarse quietos. Lo que importa aquí no es la película,
// sino la postura final: que nada flote, que nada se meta en nada y que la pila aguante.
//
// Quien quiera la película también (record.ts) la va apuntando con `watch`.
//
// En cada paso se buscan los contactos una vez y se resuelven en varias partes cortas, empezando por los impulsos de la
// parte anterior. Dos cosas hacen que una pila de veinte cajas se quede quieta en vez de temblar:
//   · Se resuelve hasta que de verdad deja de cambiar, no un número fijo de pasadas. Se barre de ida y vuelta (solo de ida,
//     los impulsos heredados pueden crecer) y se acelera como un gradiente conjugado (NNCG, Silcowitz y otros, 2010).
//   · Lo hundido se saca moviendo la postura, nunca dando velocidad: empujar es lo que hace botar a las pilas.
// Al final, un pulido separa lo poco que quede. Todo es determinista: mismos datos, misma pila.

import { AIR_WEIGHT, type Field } from "../core/force.ts"
import { hypot } from "../math/vec.ts"
import type { Box, Vec3 } from "../math/vec.ts"
import type { Joints } from "./joints.ts"
import type { Shape } from "./shape.ts"
import { lazily } from "../core/lazy.ts"

const jointsLater = lazily(import.meta.url)<typeof import("./joints.ts")>("./joints.ts")
const shapeLater = lazily(import.meta.url)<typeof import("./shape.ts")>("./shape.ts")

export type BodyInit = {
  shape: Shape
  /** Dónde está su centro de masas y cómo está girado (cuaternión x, y, z, w). */
  at: Vec3
  q?: ArrayLike<number>
  v?: Vec3
  w?: Vec3
  /** No se mueve: suelo, mesa, estantería. */
  fixed?: boolean
  /** Cuántas veces más denso que lo demás. */
  density?: number
  /** Las fuerzas de la escena que nota (core/force.ts). */
  field?: Field | null
}
/**
 * Algo que no se mueve: qué ocupa, y cómo sacar su forma alrededor de una caja con puntos cada `step` (null si ahí no
 * tiene nada). Una habitación amueblada son cientos de mallas: solo se calculan las que alguien va a tocar.
 */
export type Still = { box: Box; build: (around: Box, step: number, samples: number) => Shape | null }
/** Dónde está el centro de algo que va por su cuenta, y cómo está girado, en un segundo; null si entonces no está. */
export type Drive = (time: number) => { readonly at: ArrayLike<number>; readonly q: ArrayLike<number> } | null
export type WorldOptions = {
  friction?: number; bounce?: number; gravity?: number; capacity: number
  /** Se va a ver caer: pasos más cortos, sin frenar lo que viene de muy alto ni lo que gira por el aire. */
  film?: boolean
}

/** Contactos que guarda como mucho una pareja de cuerpos. */
const MAX = 8
/** Partes en que se resuelve cada paso. */
const SUB = 4
/**
 * Números por contacto mientras se resuelve: normal (0) y dos tangentes (3, 6); por cada una, brazo × dirección y lo mismo
 * por la inercia, de un cuerpo y del otro (9, 21, 33); masa de la normal (45), inversa de la de las dos tangentes (46 a
 * 48), distancia (49), impulsos (50 a 52), velocidad de llegada (53), mayor impulso (54) y el radio con el que rueda cada
 * cuerpo (55 y 56).
 */
const ST = 57
/** Las masas van a mil kilos por metro cúbico, y casi nada pesa eso: para saber cuánto lo mueve el aire, un mueble o una caja, con sus huecos, un cuarto. */
const PLAIN = 0.25
/** Resistencia a rodar, por cada unidad de rozamiento: una fruta o un tronco no ruedan como una bola de billar. */
const ROLL = 0.15

type Pair = {
  a: number
  b: number
  n: number
  /** De quién es el punto (0 = de a, tocando a b; 1 = al revés; con 2 más, es un cruce de cantos) y cuál es. */
  side: Uint8Array
  id: Int32Array
  /** El punto en los ejes de su dueño; el de la superficie y su normal, en los del otro. */
  p: Float64Array
  c: Float64Array
  m: Float64Array
  /** Con qué radio rueda ahí uno sobre otro: 0 si se tocan por un canto vivo o de plano. */
  r: Float64Array
  /** Impulso acumulado que recibe `a`, en el mundo. */
  j: Float64Array
  /** Postura de `a` vista desde `b` cuando se buscaron los contactos, y con qué margen. */
  ref: Float64Array
  margin: number
  seen: number
  /** Cuánto duraba cada parte cuando se resolvió por última vez: los impulsos que se heredan van en proporción. */
  h: number
  fresh: boolean
  /** Lo más hundidos que estaban la última vez que se miró. */
  deep: number
}

// Candidatos a contacto de una pareja: dueño, punto, sitio en el mundo, normal hacia `a`, distancia, y datos locales
const CAP = 6000
const kSide = new Uint8Array(CAP), kId = new Int32Array(CAP), kP = new Float64Array(CAP * 3), kN = new Float64Array(CAP * 3), kS = new Float64Array(CAP), kC = new Float64Array(CAP * 3), kM = new Float64Array(CAP * 3), kOld = new Uint8Array(CAP), kD = new Float64Array(CAP), kL = new Float64Array(CAP * 3), kR = new Float64Array(CAP)

export class World {
  n = 0
  shapes: Shape[] = []
  private stills: Still[] = []
  /** Hasta dónde puede llegar algo de lo que cae. */
  reach: Box = { min: [-1e3, -1e3, -1e3], max: [1e3, 1e3, 1e3] }
  private fine = false
  /** Centro de masas, giro, velocidades y matriz de giro (por columnas). */
  X: Float64Array
  Q: Float64Array
  V: Float64Array
  W: Float64Array
  R: Float64Array
  fixed: Uint8Array
  /** Quitado del mundo: no choca con nada. */
  gone: Uint8Array
  /** Radio y grosor de cada cuerpo, y el grosor menor de todos los que se mueven. */
  size: Float64Array
  thin: Float64Array
  small = Infinity
  /** Lo que llega cada cuerpo en sus tres ejes, y a qué velocidad va su punto más rápido al empezar el paso. */
  private half: Float64Array
  private pace: Float64Array
  time = 0
  readonly film: boolean
  /** A quién se avisa después de cada paso. */
  watch: (() => void) | null = null
  steps = 0
  friction: number
  bounce: number
  gravity: number
  private IM: Float64Array
  private IL: Float64Array
  private IW: Float64Array
  private D: Float64Array
  private TH: Float64Array
  private box: Float64Array
  private pairs = new Map<number, Pair>()
  private cap: number
  private C = new Float64Array(ST * 256)
  private CB = new Int32Array(512)
  /** Impulsos antes de la última pasada y dirección de avance; y lo mismo para las velocidades. */
  private oldL = new Float64Array(768)
  private dirL = new Float64Array(768)
  private oldV: Float64Array
  private dirV: Float64Array
  private back = false
  private from: { pair: Pair; k: number }[] = []
  /** Postura en la última comprobación, y cuántas seguidas lleva quieto. */
  private mark: Float64Array
  private calm: Int32Array
  private marked = 0
  private lastH = 0
  private dense: Float64Array
  /** Las velocidades con las que empezó el paso, si algo se puede romper: primero las de avance y luego las de giro. */
  private was: Float64Array
  touching: Uint8Array
  /** A qué velocidad de choque se rompe cada cuerpo que se rompe, y a quién se avisa: el cuerpo, con qué velocidad lo han golpeado y dónde. */
  readonly fragile = new Map<number, number>()
  shatter: ((body: number, speed: number, at: Vec3) => void) | null = null
  /** Los que han tocado algo en algún momento. */
  met: Uint8Array
  private asleep: Uint8Array
  /** Los que van por donde se les dice, empujen a quien empujen. */
  private drives: (Drive | undefined)[] = []
  /** Un sitio de más en las listas: el mundo, que no se mueve. */
  readonly world: number
  readonly joints: Joints
  /** Cuánto aprieta cada cuerpo contra lo que toca, por el radio con el que rodaría. */
  private roll: Float64Array
  /** De cada cuerpo, las fuerzas que nota; y lo que le hacen en este paso: aceleración, giro y cuánto lo frenan. */
  private readonly fields: (Field | null)[] = []
  private feels = false
  private readonly gusts: Float64Array

  constructor(o: WorldOptions) {
    const n = (this.cap = Math.max(1, o.capacity)) + 1
    this.world = n - 1
    this.friction = o.friction ?? 0.5
    this.bounce = o.bounce ?? 0
    this.gravity = o.gravity ?? 9.81
    this.film = o.film ?? false
    this.X = new Float64Array(n * 3)
    this.Q = new Float64Array(n * 4)
    this.V = new Float64Array(n * 3)
    this.W = new Float64Array(n * 3)
    this.R = new Float64Array(n * 9)
    this.fixed = new Uint8Array(n)
    this.gone = new Uint8Array(n)
    this.size = new Float64Array(n)
    this.thin = new Float64Array(n)
    this.half = new Float64Array(n * 3)
    this.pace = new Float64Array(n)
    this.IM = new Float64Array(n)
    this.IL = new Float64Array(n * 6)
    this.IW = new Float64Array(n * 6)
    this.D = new Float64Array(n * 3)
    this.TH = new Float64Array(n * 3)
    this.box = new Float64Array(n * 6)
    this.mark = new Float64Array(n * 7)
    this.calm = new Int32Array(n)
    this.dense = new Float64Array(n).fill(1)
    this.was = new Float64Array(n * 6)
    this.touching = new Uint8Array(n)
    this.met = new Uint8Array(n)
    this.asleep = new Uint8Array(n)
    this.roll = new Float64Array(n)
    this.oldV = new Float64Array(n * 6)
    this.dirV = new Float64Array(n * 6)
    this.gusts = new Float64Array(n * 7)
    this.fixed[this.world] = 1
    this.Q[this.world * 4 + 3] = 1
    this.turn(this.world)
    this.joints = new (jointsLater().Joints)(this)
  }

  add(b: BodyInit): number {
    if (this.n >= this.cap) throw new Error("no caben más cuerpos")
    const i = this.n++
    this.dress(i, b.shape)
    this.fixed[i] = b.fixed ? 1 : 0
    this.dense[i] = b.density ?? 1
    if (b.field) (this.fields[i] = b.field), (this.feels = true)
    this.X.set(b.at, i * 3)
    this.Q.set(b.q ?? [0, 0, 0, 1], i * 4)
    this.V.set(b.v ?? [0, 0, 0], i * 3)
    this.W.set(b.w ?? [0, 0, 0], i * 3)
    if (!b.fixed) this.small = Math.min(this.small, this.thin[i])
    this.weigh(i)
    this.turn(i)
    this.remember(i)
    return i
  }
  /** Añade algo que se mueve por su cuenta: empuja y no lo empujan. */
  addDriven(shape: Shape, path: Drive): number {
    const now = path(this.time), i = this.add({ shape, at: (now?.at ?? [0, 0, 0]) as Vec3, q: now?.q ?? [0, 0, 0, 1], fixed: true })
    this.drives[i] = path
    this.gone[i] = now ? 0 : 1
    return i
  }
  driven(i: number): boolean { return this.drives[i] !== undefined }
  /** Una partido por su masa, y su inercia al revés, en el mundo. */
  lightness(i: number): number { return this.IM[i] }
  get inertia(): Float64Array { return this.IW }
  /** Lo que se ha movido y girado cada cuerpo en este paso, aún sin apuntar en su postura. */
  get moved(): Float64Array { return this.D }
  get turned(): Float64Array { return this.TH }
  /** Lo que se va a mover lo que va por su cuenta en los próximos `dt` segundos, como velocidad. */
  private steer(dt: number): void {
    this.drives.forEach((path, i) => {
      if (!path) return
      const to = path(this.time + dt), o = i * 3, q = i * 4, { X, Q, V, W } = this
      if (!to || this.gone[i]) { V.fill(0, o, o + 3); W.fill(0, o, o + 3); return }
      for (let k = 0; k < 3; k++) V[o + k] = (to.at[k] - X[o + k]) / dt
      const x = -Q[q], y = -Q[q + 1], z = -Q[q + 2], w = Q[q + 3], [a, b, c, d] = to.q as number[], e = [d * x + a * w + b * z - c * y, d * y - a * z + b * w + c * x, d * z + a * y - b * x + c * w], s = hypot(e[0], e[1], e[2]), u = d * w - a * x - b * y - c * z, turn = s > 1e-9 ? ((u < 0 ? -2 : 2) * Math.atan2(s, Math.abs(u))) / s / dt : 0
      for (let k = 0; k < 3; k++) W[o + k] = e[k] * turn
    })
  }
  /**
   * Despierta a lo que duerme donde está llegando algo: dormido no cedería, y el golpe se perdería como contra una pared. Si se va a ver, también
   * a lo que toque aquello, tantos más allá cuanto más fuerte venga.
   */
  private rouse(dt: number): void {
    if (this.feels) for (let i = 0; i < this.n; i++) if (this.asleep[i] && this.stirred(i)) this.pin(i, false)
    if (!this.asleep.includes(1)) return
    const B = this.box, stir = 0.1 * Math.sqrt(this.gravity * this.small), list: [number, number][] = []
    for (let j = 0; j < this.n; j++) {
      const own = !!this.drives[j]
      if (this.gone[j] || (this.fixed[j] && !own) || !(this.pace[j] > (own ? 0 : stir)) || (!own && !this.film)) continue
      this.bounds(j, this.pace[j] * dt * 2)
      for (let i = 0; i < this.n; i++) {
        if (!this.asleep[i]) continue
        this.bounds(i, 0.03 * this.size[i])
        if ([0, 1, 2].every((k) => B[i * 6 + k] <= B[j * 6 + 3 + k] && B[i * 6 + 3 + k] >= B[j * 6 + k])) list.push([i, Math.floor(this.pace[j] / (2 * stir))])
      }
    }
    for (const [i, far] of list) {
      if (!this.asleep[i]) continue
      this.pin(i, false)
      if (far > 0) for (const p of this.pairs.values()) if (p.n && (p.a === i || p.b === i)) list.push([p.a === i ? p.b : p.a, far - 1])
    }
  }
  /** ¿Lo mueve ahora alguna fuerza de la escena? Con una que apenas se nota, algo quieto sigue dormido. */
  private stirred(i: number): boolean {
    const f = this.fields[i]
    if (!f) return false
    const o = i * 7, G = this.gusts
    return hypot(G[o], G[o + 1], G[o + 2]) > 0.02 * this.gravity
  }
  /** Lo que hacen las fuerzas de la escena en este paso: tirar del centro, frenar, y el aire dando en las seis caras de su caja, que además lo hace girar. */
  private feel(dt: number): void {
    const { X, V, W, R, half, IM, IW, gusts: G } = this
    let was: Field | null = null
    for (let i = 0; i < this.n; i++) {
      const f = this.fields[i], o = i * 3, g = i * 7
      if (!f || this.gone[i]) continue
      if (f !== was) (was = f).at(this.time)
      G.fill(0, g, g + 7)
      if (f.pulls) f.pull(X[o], X[o + 1], X[o + 2], G, g)
      if (f.thicks) G[g + 6] = f.thick(X[o], X[o + 1], X[o + 2])
      if (!f.airy) continue
      const light = IM[i] ? IM[i] / PLAIN : 1 / (this.shapes[i].mass * this.dense[i] * PLAIN), T = this.torque
      T[0] = T[1] = T[2] = 0
      for (let k = 0; k < 3; k++) {
        const r = i * 9 + k * 3, nx = R[r], ny = R[r + 1], nz = R[r + 2], h = half[o + k], area = 3.3 * half[o + ((k + 1) % 3)] * half[o + ((k + 2) % 3)]
        for (const side of [h, -h]) {
          const ax = nx * side, ay = ny * side, az = nz * side, A = this.gale
          A[0] = A[1] = A[2] = 0
          f.air(X[o] + ax, X[o + 1] + ay, X[o + 2] + az, A)
          const u = (A[0] - V[o] - W[o + 1] * az + W[o + 2] * ay) * nx + (A[1] - V[o + 1] - W[o + 2] * ax + W[o] * az) * ny + (A[2] - V[o + 2] - W[o] * ay + W[o + 1] * ax) * nz
          // Con algo muy ligero, un paso no puede pasarse de la velocidad del aire
          const push = 0.5 * 0.5 * AIR_WEIGHT * 1.1 * area * Math.abs(u), give = (push * u) / (1 + 2 * push * light * dt)
          G[g] += give * nx * light; G[g + 1] += give * ny * light; G[g + 2] += give * nz * light
          T[0] += (ay * nz - az * ny) * give; T[1] += (az * nx - ax * nz) * give; T[2] += (ax * ny - ay * nx) * give
        }
      }
      // Las caras no están justo enfrente del centro cuando el aire no es parejo: eso es lo que lo hace dar vueltas
      const q = i * 6, k = 1 / PLAIN
      G[g + 3] = (IW[q] * T[0] + IW[q + 3] * T[1] + IW[q + 4] * T[2]) * k
      G[g + 4] = (IW[q + 3] * T[0] + IW[q + 1] * T[1] + IW[q + 5] * T[2]) * k
      G[g + 5] = (IW[q + 4] * T[0] + IW[q + 5] * T[1] + IW[q + 2] * T[2]) * k
    }
  }
  private readonly torque = new Float64Array(3)
  private readonly gale = new Float64Array(3)
  /** Y lo deja justo donde dice. */
  private arrive(): void {
    this.drives.forEach((path, i) => {
      if (!path) return
      const to = path(this.time)
      this.gone[i] = to ? 0 : 1
      if (!to) return
      this.X.set(to.at, i * 3)
      this.Q.set(to.q, i * 4)
      this.turn(i)
    })
  }
  /** Añade algo quieto sin calcular aún su forma. */
  addStill(s: Still): number {
    if (this.n >= this.cap) throw new Error("no caben más cuerpos")
    const i = this.n++
    this.stills[i] = s
    this.fixed[i] = 1
    this.Q[i * 4 + 3] = 1
    this.turn(i)
    return i
  }
  /** Da su forma a un cuerpo y apunta sus medidas. */
  private dress(i: number, s: Shape): void {
    this.shapes[i] = s
    this.size[i] = s.radius
    this.thin[i] = Math.max(s.chord, s.radius * 0.1)
    for (let k = 0; k < 3; k++) this.half[i * 3 + k] = Math.max(-s.min[k], s.max[k])
  }
  /** Saca la forma de algo quieto alrededor de una caja. Si ahí no tiene nada, lo quita. */
  private reveal(i: number, around: Box): boolean {
    let step = Infinity
    for (let j = 0; j < this.n; j++) if (!this.fixed[j]) step = Math.min(step, this.shapes[j].step)
    const s = this.stills[i].build(around, step, this.fine ? 5400 : 900)
    this.gone[i] = s ? 0 : 1
    if (!s) return false
    // Su centro puede ser otro: los contactos que ya tenía se pasan a los ejes nuevos
    const old = this.shapes[i]?.center
    if (old) for (const p of this.pairs.values()) for (let k = 0; k < p.n && (p.a === i || p.b === i); k++) {
      const A = (p.side[k] & 1 ? p.b : p.a) === i ? p.p : p.c
      for (let e = 0; e < 3; e++) A[k * 3 + e] += old[e] - s.center[e]
    }
    this.X.set(s.center, i * 3)
    this.dress(i, s)
    return true
  }
  /** Masa e inercia (al revés, que es como se usan); lo que no se mueve, infinitas. */
  private weigh(i: number): void {
    const s = this.shapes[i], still = this.fixed[i]
    this.IM[i] = still ? 0 : 1 / (s.mass * this.dense[i])
    if (still) {
      this.IL.fill(0, i * 6, i * 6 + 6)
      this.IW.fill(0, i * 6, i * 6 + 6)
      return
    }
    const [xx, yy, zz, xy, xz, yz] = s.inertia, c0 = yy * zz - yz * yz, c1 = xz * yz - xy * zz, c2 = xy * yz - xz * yy, k = 1 / (xx * c0 + xy * c1 + xz * c2) / this.dense[i]
    this.IL.set([c0 * k, (xx * zz - xz * xz) * k, (xx * yy - xy * xy) * k, c1 * k, c2 * k, (xy * xz - xx * yz) * k], i * 6)
  }

  /** Sujeta un cuerpo donde está, o lo suelta. Sujeto, los demás chocan con él sin moverlo. */
  pin(i: number, still: boolean): void {
    this.fixed[i] = still ? 1 : 0
    this.asleep[i] = 0
    this.V.fill(0, i * 3, i * 3 + 3)
    this.W.fill(0, i * 3, i * 3 + 3)
    this.weigh(i)
    this.turn(i)
    this.remember(i)
  }
  /** Lo quita del mundo. */
  remove(i: number): void {
    this.pin(i, true)
    this.gone[i] = 1
    this.joints.forget(i)
    this.wakeAll()
  }
  /**
   * Duerme lo que lleva `checks` comprobaciones quieto y apoyado: hasta que algo lo mueva, cuenta como fijo. Resolver una
   * y otra vez lo que ya no se mueve es casi todo el trabajo de un montón.
   */
  private doze(checks: number): void {
    for (let i = 0; i < this.n; i++) {
      if (this.fixed[i] || (this.feels && this.stirred(i)) || this.calm[i] < checks || !this.touching[i] || this.joints.list.some((j) => !j.broken && (j.a === i || j.b === i))) continue
      this.pin(i, true)
      this.asleep[i] = 1
    }
  }
  /** Despierta a todos. Devuelve si había alguien dormido. */
  private wakeAll(): boolean {
    let any = false
    for (let i = 0; i < this.n; i++) if (this.asleep[i]) {
      this.pin(i, false)
      any = true
    }
    return any
  }
  /** Su caja en el mundo, ceñida a sus puntos: mínimos y máximos. */
  boxOf(i: number): Float64Array {
    const { at, count } = this.shapes[i], R = this.R, r = i * 9, out = Float64Array.of(Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity)
    for (let j = 0; j < count * 3; j += 3) for (let k = 0; k < 3; k++) {
      const v = R[r + k] * at[j] + R[r + 3 + k] * at[j + 1] + R[r + 6 + k] * at[j + 2] + this.X[i * 3 + k]
      if (v < out[k]) out[k] = v
      if (v > out[k + 3]) out[k + 3] = v
    }
    return out
  }

  /** Pone un cuerpo en otra postura y lo deja quieto (y si se había quitado, vuelve). */
  place(i: number, at: ArrayLike<number>, q: ArrayLike<number>): void {
    if (this.gone[i]) {
      this.gone[i] = 0
      this.pin(i, false)
    }
    for (let k = 0; k < 3; k++) {
      this.X[i * 3 + k] = at[k]
      this.V[i * 3 + k] = this.W[i * 3 + k] = 0
    }
    for (let k = 0; k < 4; k++) this.Q[i * 4 + k] = q[k]
    this.turn(i)
    this.remember(i)
  }

  /** El paso más largo que admite lo más pequeño. */
  get longest(): number {
    return Math.min(1 / 90, Math.max(1 / 400, Math.sqrt(this.small / this.gravity) / 4)) * (this.film ? 0.5 : 1)
  }
  /** El paso de ahora: más corto si algo avanza deprisa para lo fino que es. */
  get dt(): number {
    let quick = 0
    if (this.drives.length) this.steer(this.longest)
    for (let i = 0; i < this.n; i++) {
      const goes = !this.fixed[i] || !!this.drives[i]
      this.pace[i] = goes ? this.speed(i) : 0
      if (goes) quick = Math.max(quick, this.pace[i] / this.thin[i])
    }
    const long = this.longest, hum = this.joints.hum
    // Lo que está muy tenso (una bola enorme colgando de un hilo) vibra deprisa, y ahí sí hace falta afinar más
    return Math.min(Math.max(long / 5, Math.min(long, 0.5 / quick)), Math.max(long / 25, hum > 0 ? (0.6 * SUB) / hum : Infinity))
  }

  /** Matriz de giro e inercia en el mundo a partir del cuaternión. */
  private turn(i: number): void {
    const q = i * 4, r = i * 9, Q = this.Q, R = this.R, x = Q[q], y = Q[q + 1], z = Q[q + 2], w = Q[q + 3]
    const a = (R[r] = 1 - 2 * (y * y + z * z)), b = (R[r + 1] = 2 * (x * y + z * w)), c = (R[r + 2] = 2 * (x * z - y * w))
    const d = (R[r + 3] = 2 * (x * y - z * w)), e = (R[r + 4] = 1 - 2 * (x * x + z * z)), f = (R[r + 5] = 2 * (y * z + x * w))
    const g = (R[r + 6] = 2 * (x * z + y * w)), h = (R[r + 7] = 2 * (y * z - x * w)), j = (R[r + 8] = 1 - 2 * (x * x + y * y))
    if (this.fixed[i]) return
    const L = this.IL, I = this.IW, o = i * 6, xx = L[o], yy = L[o + 1], zz = L[o + 2], xy = L[o + 3], xz = L[o + 4], yz = L[o + 5]
    // R · I · Rᵀ, por columnas de R · I
    const m0 = a * xx + d * xy + g * xz, m1 = b * xx + e * xy + h * xz, m2 = c * xx + f * xy + j * xz
    const m3 = a * xy + d * yy + g * yz, m4 = b * xy + e * yy + h * yz, m5 = c * xy + f * yy + j * yz
    const m6 = a * xz + d * yz + g * zz, m7 = b * xz + e * yz + h * zz, m8 = c * xz + f * yz + j * zz
    I[o] = m0 * a + m3 * d + m6 * g
    I[o + 1] = m1 * b + m4 * e + m7 * h
    I[o + 2] = m2 * c + m5 * f + m8 * j
    I[o + 3] = m0 * b + m3 * e + m6 * h
    I[o + 4] = m0 * c + m3 * f + m6 * j
    I[o + 5] = m1 * c + m4 * f + m7 * j
  }

  private bounds(i: number, margin: number): void {
    const s = this.shapes[i], R = this.R, r = i * 9, B = this.box, o = i * 6
    if (!s) {
      const { min, max } = this.stills[i].box
      for (let k = 0; k < 3; k++) {
        B[o + k] = min[k] - margin
        B[o + 3 + k] = max[k] + margin
      }
      return
    }
    for (let k = 0; k < 3; k++) {
      let c = this.X[i * 3 + k], e = margin
      for (let j = 0; j < 3; j++) {
        c += R[r + j * 3 + k] * (s.min[j] + s.max[j]) * 0.5
        e += Math.abs(R[r + j * 3 + k]) * (s.max[j] - s.min[j]) * 0.5
      }
      B[o + k] = c - e
      B[o + 3 + k] = c + e
    }
  }

  private speed(i: number): number {
    const V = this.V, W = this.W, R = this.R, o = i * 3, q = i * 9, x = W[o], y = W[o + 1], z = W[o + 2]
    return Math.sqrt(V[o] * V[o] + V[o + 1] * V[o + 1] + V[o + 2] * V[o + 2]) + this.sway(i, R[q] * x + R[q + 1] * y + R[q + 2] * z, R[q + 3] * x + R[q + 4] * y + R[q + 5] * z, R[q + 6] * x + R[q + 7] * y + R[q + 8] * z)
  }
  /**
   * Lo que más se mueve un punto de un cuerpo al girar un poco alrededor de (x, y, z), en sus propios ejes. Un lápiz que
   * rueda apenas se mueve, por largo que sea.
   */
  private sway(i: number, x: number, y: number, z: number): number {
    const H = this.half, o = i * 3, a = H[o], b = H[o + 1], c = H[o + 2], ax = Math.abs(x), ay = Math.abs(y), az = Math.abs(z), u = ay * c + az * b, v = az * a + ax * c, w = ax * b + ay * a
    return Math.min(Math.sqrt(u * u + v * v + w * w), Math.sqrt(x * x + y * y + z * z) * this.size[i])
  }
  /** Lo mismo entre dos posturas de un cuerpo, dadas por sus cuaterniones (desde `p` y `q`). */
  private swung(i: number, P: Float64Array, p: number, Q: Float64Array, q: number): number {
    const a = P[p], b = P[p + 1], c = P[p + 2], d = P[p + 3], x = Q[q], y = Q[q + 1], z = Q[q + 2], w = Q[q + 3]
    return 2 * this.sway(i, d * x - a * w - b * z + c * y, d * y + a * z - b * w - c * x, d * z - a * y + b * x - c * w)
  }

  /** Con qué tamaño se miden las tolerancias de una pareja: el del menor de los dos, sin contar lo que no se mueve nunca. */
  private span(a: number, b: number): number {
    const p = this.fixed[a] && !this.asleep[a], q = this.fixed[b] && !this.asleep[b]
    return p ? this.size[b] : q ? this.size[a] : Math.min(this.size[a], this.size[b])
  }

  /** Parejas cuyas cajas se tocan. Las que tocan lo quieto van al final: es lo último que se resuelve y lo que mejor queda. */
  private near(margin: (i: number) => number): [number, number][] {
    const n = this.n, B = this.box, out: [number, number][] = [], still: [number, number][] = []
    for (let i = 0; i < n; i++) this.bounds(i, margin(i))
    for (let i = 0; i < n; i++) {
      if (this.fixed[i]) continue
      const o = i * 6
      for (let j = 0; j < n; j++) {
        if (j === i || (!this.fixed[j] && j < i) || this.gone[j]) continue
        const p = j * 6
        if (B[o] > B[p + 3] || B[o + 3] < B[p] || B[o + 1] > B[p + 4] || B[o + 4] < B[p + 1] || B[o + 2] > B[p + 5] || B[o + 5] < B[p + 2]) continue
        if (this.joints.joined(i, j)) continue
        if (!this.shapes[j] && !this.reveal(j, this.reach)) continue
        // Una pareja se llama siempre igual, duerma quien duerma: así conserva sus impulsos
        if (this.asleep[j]) out.push(i < j ? [i, j] : [j, i])
        else (this.fixed[j] ? still : out).push([i, j])
      }
    }
    return [...out, ...still]
  }

  /**
   * Baja un cuerpo en vertical, sin girarlo, hasta que casi toca algo. Devuelve cuánto ha bajado: 0 si ya tocaba, si
   * estaba metido en algo o si no tiene nada debajo.
   */
  lower(i: number): number {
    const B = this.box, o = i * 6
    let fall = Infinity, step = this.shapes[i].step
    this.bounds(i, 0)
    for (let j = 0; j < this.n; j++) {
      if (j === i || this.gone[j]) continue
      this.bounds(j, 0)
      const p = j * 6
      if (B[o] > B[p + 3] || B[o + 3] < B[p] || B[o + 1] > B[p + 4] || B[o + 4] < B[p + 1] || B[p + 2] > B[o + 5] || B[o + 2] - B[p + 5] >= fall) continue
      if (!this.shapes[j] && !this.reveal(j, this.reach)) continue
      fall = this.cast(j, i, 1, this.cast(i, j, -1, fall))
      if (!(fall > 0)) return 0
      step = Math.min(step, this.shapes[j].step)
    }
    // Se queda un poco antes: dos cantos que se cruzan pueden caer entre dos rayos
    const down = fall === Infinity ? 0 : Math.max(0, fall - Math.min(0.3 * step, 0.05 * this.size[i]))
    this.X[i * 3 + 2] -= down
    this.remember(i)
    return down
  }
  /** Cuánto puede moverse P en vertical (`up`: 1 o -1) sin chocar con S, mirando desde sus puntos; como mucho, `most`. */
  private cast(P: number, S: number, up: number, most: number): number {
    const s = this.shapes[P], t = this.shapes[S], R = this.R, X = this.X, B = this.box, p = P * 9, q = S * 9, b = S * 6, { at } = s, F = t.face
    const dx = R[q + 2] * up, dy = R[q + 5] * up, dz = R[q + 8] * up
    for (let i = 0; i < s.count * 3 && most > 0; i += 3) {
      const x = R[p] * at[i] + R[p + 3] * at[i + 1] + R[p + 6] * at[i + 2] + X[P * 3], y = R[p + 1] * at[i] + R[p + 4] * at[i + 1] + R[p + 7] * at[i + 2] + X[P * 3 + 1]
      if (x < B[b] || x > B[b + 3] || y < B[b + 1] || y > B[b + 4]) continue
      const z = R[p + 2] * at[i] + R[p + 5] * at[i + 1] + R[p + 8] * at[i + 2] + X[P * 3 + 2]
      if (up > 0 ? z > B[b + 5] || B[b + 2] - z >= most : z < B[b + 2] || z - B[b + 5] >= most) continue
      const ex = x - X[S * 3], ey = y - X[S * 3 + 1], ez = z - X[S * 3 + 2]
      const d = shapeLater().behind(t, R[q] * ex + R[q + 1] * ey + R[q + 2] * ez, R[q + 3] * ex + R[q + 4] * ey + R[q + 5] * ez, R[q + 6] * ex + R[q + 7] * ey + R[q + 8] * ez, dx, dy, dz)
      if (!d) continue
      // Si lo primero que encuentra es una cara por detrás, el punto ya estaba dentro
      const f = shapeLater().SEEN[0]
      if (!t.open[f] && F[f * 3] * dx + F[f * 3 + 1] * dy + F[f * 3 + 2] * dz > 0) return 0
      if (d < most) most = d
    }
    return most
  }

  /**
   * Lo más alto que hay en un punto del plano por debajo de `from`: su altura (-Infinity si nada, `from` si ese punto ya
   * está dentro de algo) y de qué cuerpo es. `still`: solo lo que no se mueve.
   */
  top(x: number, y: number, from: number, still = false): { z: number; body: number } {
    let z = -Infinity, body = -1
    const B = this.box, R = this.R, X = this.X
    for (let j = 0; j < this.n; j++) {
      if (this.gone[j] || (still && !this.stills[j])) continue
      this.bounds(j, 0)
      const p = j * 6
      if (x < B[p] || x > B[p + 3] || y < B[p + 1] || y > B[p + 4] || B[p + 5] <= z || B[p + 2] >= from) continue
      if (!this.shapes[j] && !this.reveal(j, this.reach)) continue
      const start = Math.min(from, B[p + 5] + 1e-3), q = j * 9, ex = x - X[j * 3], ey = y - X[j * 3 + 1], ez = start - X[j * 3 + 2]
      const d = shapeLater().behind(this.shapes[j], R[q] * ex + R[q + 1] * ey + R[q + 2] * ez, R[q + 3] * ex + R[q + 4] * ey + R[q + 5] * ez, R[q + 6] * ex + R[q + 7] * ey + R[q + 8] * ez, -R[q + 2], -R[q + 5], -R[q + 8])
      if (!d) continue
      const f = shapeLater().SEEN[0], { face, open } = this.shapes[j], inside = !open[f] && face[f * 3] * R[q + 2] + face[f * 3 + 1] * R[q + 5] + face[f * 3 + 2] * R[q + 8] < 0, h = inside ? start : start - d
      if (h > z) {
        z = h
        body = j
      }
    }
    return { z, body }
  }

  /** Mira qué puntos de P tocan la superficie de S y los apunta como candidatos. */
  private gather(P: number, S: number, side: number, margin: number, pen: number, grace: number, count: number): number {
    const s = this.shapes[P], t = this.shapes[S], X = this.X, R = this.R, p = P * 9, q = S * 9
    // Ejes de P vistos desde S
    const M = MAT
    for (let c = 0; c < 3; c++) for (let r = 0; r < 3; r++) M[c * 3 + r] = R[q + r * 3] * R[p + c * 3] + R[q + r * 3 + 1] * R[p + c * 3 + 1] + R[q + r * 3 + 2] * R[p + c * 3 + 2]
    const dx = X[P * 3] - X[S * 3], dy = X[P * 3 + 1] - X[S * 3 + 1], dz = X[P * 3 + 2] - X[S * 3 + 2]
    const tx = R[q] * dx + R[q + 1] * dy + R[q + 2] * dz, ty = R[q + 3] * dx + R[q + 4] * dy + R[q + 5] * dz, tz = R[q + 6] * dx + R[q + 7] * dy + R[q + 8] * dz
    const reach = Math.max(margin, pen), bold = 0.02 * Math.min(s.chord || s.radius, this.size[P]), { balls, skip, range, at, out, cone, hard, leaf, bow } = s, lo = t.min, hi = t.max
    for (let g = 0; g < skip.length; ) {
      const bx = balls[g * 4], by = balls[g * 4 + 1], bz = balls[g * 4 + 2], br = balls[g * 4 + 3] + reach
      const cx = M[0] * bx + M[3] * by + M[6] * bz + tx, cy = M[1] * bx + M[4] * by + M[7] * bz + ty, cz = M[2] * bx + M[5] * by + M[8] * bz + tz
      if (cx < lo[0] - br || cx > hi[0] + br || cy < lo[1] - br || cy > hi[1] + br || cz < lo[2] - br || cz > hi[2] + br || !shapeLater().near(t, cx, cy, cz, br)) {
        g = skip[g]
        continue
      }
      const from = range[g * 2], to = range[g * 2 + 1]
      g++
      if (from < 0) continue
      for (let i = from; i < to; i++) {
        const o = i * 3, ax = at[o], ay = at[o + 1], az = at[o + 2]
        const x = M[0] * ax + M[3] * ay + M[6] * az + tx, y = M[1] * ax + M[4] * ay + M[7] * az + ty, z = M[2] * ax + M[5] * ay + M[8] * az + tz
        if (x < lo[0] - reach || x > hi[0] + reach || y < lo[1] - reach || y > hi[1] + reach || z < lo[2] - reach || z > hi[2] + reach) continue
        const nx = out[o], ny = out[o + 1], nz = out[o + 2]
        if (!shapeLater().touch(t, x, y, z, M[0] * nx + M[3] * ny + M[6] * nz, M[1] * nx + M[4] * ny + M[7] * nz, M[2] * nx + M[5] * ny + M[8] * nz, cone[i], reach, pen, grace, hard[i] === 1) || shapeLater().HIT[6] > margin || count >= CAP) continue
        const mx = shapeLater().HIT[3], my = shapeLater().HIT[4], mz = shapeLater().HIT[5]
        // Hundido de verdad solo está lo que tiene por ahí la salida más corta: a través de los dos gruesos hay otra. Y si
        // ni siquiera está dentro, es que se tocan por otro lado
        if (shapeLater().HIT[6] < -bold) {
          const ux = M[0] * mx + M[1] * my + M[2] * mz, uy = M[3] * mx + M[4] * my + M[5] * mz, uz = M[6] * mx + M[7] * my + M[8] * mz, e = bold * 0.01, thin = t.open[shapeLater().HITS[0]] === 1
          const own = shapeLater().matter(s, ax + ux * e, ay + uy * e, az + uz * e, ux, uy, uz), other = thin ? 0 : shapeLater().matter(t, x, y, z, -mx, -my, -mz)
          if ((!own && !leaf[i]) || (!other && !thin) || -shapeLater().HIT[6] > 0.55 * (own + (thin ? 0 : other - shapeLater().HIT[6]))) continue
        }
        const k = count++, w = k * 3
        kSide[k] = side
        kId[k] = i
        kS[k] = shapeLater().HIT[6]
        kR[k] = rolls(bow[i], t.faceBow[shapeLater().HITS[0]])
        kOld[k] = 0
        kL[w] = ax
        kL[w + 1] = ay
        kL[w + 2] = az
        const sign = side ? -1 : 1
        kC[w] = shapeLater().HIT[0]
        kC[w + 1] = shapeLater().HIT[1]
        kC[w + 2] = shapeLater().HIT[2]
        kM[w] = mx
        kM[w + 1] = my
        kM[w + 2] = mz
        for (let e = 0; e < 3; e++) {
          kP[w + e] = R[p + e] * ax + R[p + 3 + e] * ay + R[p + 6 + e] * az + X[P * 3 + e]
          kN[w + e] = (R[q + e] * mx + R[q + 3 + e] * my + R[q + 6 + e] * mz) * sign
        }
      }
    }
    return count
  }

  /** Cruces de un canto vivo de un cuerpo con otro del otro: el punto de cada uno más cercano al otro y la normal común. */
  private cross(P: number, S: number, side: number, margin: number, pen: number, count: number): number {
    const s = this.shapes[P], t = this.shapes[S], L = s.links, K = t.links, X = this.X, R = this.R, p = P * 9, q = S * 9, F = t.linkTree.nodesF, I = t.linkTree.nodesI
    if (!L.length || !K.length) return count
    const M = MAT, sign = side & 1 ? -1 : 1
    for (let c = 0; c < 3; c++) for (let r = 0; r < 3; r++) M[c * 3 + r] = R[q + r * 3] * R[p + c * 3] + R[q + r * 3 + 1] * R[p + c * 3 + 1] + R[q + r * 3 + 2] * R[p + c * 3 + 2]
    const dx = X[P * 3] - X[S * 3], dy = X[P * 3 + 1] - X[S * 3 + 1], dz = X[P * 3 + 2] - X[S * 3 + 2]
    const tx = R[q] * dx + R[q + 1] * dy + R[q + 2] * dz, ty = R[q + 3] * dx + R[q + 4] * dy + R[q + 5] * dz, tz = R[q + 6] * dx + R[q + 7] * dy + R[q + 8] * dz
    const lo = t.min, hi = t.max, sure = 1e-3 * Math.min(s.chord || s.radius, t.chord || t.radius)
    for (let i = 0; i < L.length; i += shapeLater().LINK) {
      const ax = M[0] * L[i] + M[3] * L[i + 1] + M[6] * L[i + 2] + tx, ay = M[1] * L[i] + M[4] * L[i + 1] + M[7] * L[i + 2] + ty, az = M[2] * L[i] + M[5] * L[i + 1] + M[8] * L[i + 2] + tz
      const bx = M[0] * L[i + 3] + M[3] * L[i + 4] + M[6] * L[i + 5] + tx, by = M[1] * L[i + 3] + M[4] * L[i + 4] + M[7] * L[i + 5] + ty, bz = M[2] * L[i + 3] + M[5] * L[i + 4] + M[8] * L[i + 5] + tz
      const x0 = Math.min(ax, bx) - margin, x1 = Math.max(ax, bx) + margin, y0 = Math.min(ay, by) - margin, y1 = Math.max(ay, by) + margin, z0 = Math.min(az, bz) - margin, z1 = Math.max(az, bz) + margin
      if (x0 > hi[0] || x1 < lo[0] || y0 > hi[1] || y1 < lo[1] || z0 > hi[2] || z1 < lo[2]) continue
      const ox = M[0] * L[i + 6] + M[3] * L[i + 7] + M[6] * L[i + 8], oy = M[1] * L[i + 6] + M[4] * L[i + 7] + M[7] * L[i + 8], oz = M[2] * L[i + 6] + M[5] * L[i + 7] + M[8] * L[i + 8]
      const ux = M[0] * L[i + 10] + M[3] * L[i + 11] + M[6] * L[i + 12], uy = M[1] * L[i + 10] + M[4] * L[i + 11] + M[7] * L[i + 12], uz = M[2] * L[i + 10] + M[5] * L[i + 11] + M[8] * L[i + 12]
      let sp = 1
      STACK[0] = 0
      while (sp) {
        const o = STACK[--sp] * 8
        if (x0 > F[o + 3] || x1 < F[o] || y0 > F[o + 4] || y1 < F[o + 1] || z0 > F[o + 5] || z1 < F[o + 2]) continue
        const first = I[o + 6], n = I[o + 7]
        if (!n) {
          STACK[sp++] = first
          STACK[sp++] = first + 1
          continue
        }
        for (let j = first * shapeLater().LINK; j < (first + n) * shapeLater().LINK; j += shapeLater().LINK) {
          const vx = K[j + 10], vy = K[j + 11], vz = K[j + 12]
          let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx
          const l = Math.sqrt(nx * nx + ny * ny + nz * nz)
          // Casi paralelos: de eso ya se encargan las esquinas
          if (l < 0.05) continue
          // Los dos puntos más cercanos de las dos rectas; tienen que caer dentro de los dos cantos
          const rx = ax - K[j], ry = ay - K[j + 1], rz = az - K[j + 2], uv = ux * vx + uy * vy + uz * vz, ur = ux * rx + uy * ry + uz * rz, vr = vx * rx + vy * ry + vz * rz, k = 1 / (1 - uv * uv)
          const a = (uv * vr - ur) * k, b = (vr - uv * ur) * k
          if (a <= 0 || b <= 0 || a * a >= (bx - ax) ** 2 + (by - ay) ** 2 + (bz - az) ** 2 || b * b >= (K[j + 3] - K[j]) ** 2 + (K[j + 4] - K[j + 1]) ** 2 + (K[j + 5] - K[j + 2]) ** 2) continue
          nx /= l
          ny /= l
          nz /= l
          let on = nx * K[j + 6] + ny * K[j + 7] + nz * K[j + 8], of = -(nx * ox + ny * oy + nz * oz)
          if (on + of < 0) {
            nx = -nx
            ny = -ny
            nz = -nz
            on = -on
            of = -of
          }
          // La normal tiene que estar en el abanico de los dos cantos
          if (on < K[j + 9] || of < L[i + 9]) continue
          const cx = K[j] + vx * b, cy = K[j + 1] + vy * b, cz = K[j + 2] + vz * b, gap = (ax + ux * a - cx) * nx + (ay + uy * a - cy) * ny + (az + uz * a - cz) * nz
          if (gap > margin || gap < -pen || count >= CAP) continue
          // Hundidos, solo vale si cada canto entra de verdad en el otro cuerpo y sale por el otro lado: si acaba dentro,
          // se tocan por su punta y no por aquí; si ni siquiera entra, es que se cruzan de lejos
          if (gap < -sure) {
            const x = ax + ux * a, y = ay + uy * a, z = az + uz * a, la = Math.sqrt((bx - ax) ** 2 + (by - ay) ** 2 + (bz - az) ** 2), lb = Math.sqrt((K[j + 3] - K[j]) ** 2 + (K[j + 4] - K[j + 1]) ** 2 + (K[j + 5] - K[j + 2]) ** 2)
            if (!through(t, x, y, z, ux, uy, uz, la - a) || !through(t, x, y, z, -ux, -uy, -uz, a)) continue
            const ex = cx - tx, ey = cy - ty, ez = cz - tz, X0 = M[0] * ex + M[1] * ey + M[2] * ez, Y0 = M[3] * ex + M[4] * ey + M[5] * ez, Z0 = M[6] * ex + M[7] * ey + M[8] * ez
            const wx = M[0] * vx + M[1] * vy + M[2] * vz, wy = M[3] * vx + M[4] * vy + M[5] * vz, wz = M[6] * vx + M[7] * vy + M[8] * vz
            if (!through(s, X0, Y0, Z0, wx, wy, wz, lb - b) || !through(s, X0, Y0, Z0, -wx, -wy, -wz, b)) continue
          }
          const e = count++, w = e * 3
          kSide[e] = side
          kId[e] = (i / shapeLater().LINK) * 32768 + j / shapeLater().LINK
          kS[e] = gap
          kR[e] = rolls(L[i + 13], K[j + 13])
          kOld[e] = 0
          kC[w] = cx
          kC[w + 1] = cy
          kC[w + 2] = cz
          kM[w] = nx
          kM[w + 1] = ny
          kM[w + 2] = nz
          for (let c = 0; c < 3; c++) {
            const y = (kL[w + c] = L[i + c] + L[i + 10 + c] * a)
            if (c === 0) kP[w] = kP[w + 1] = kP[w + 2] = 0
            for (let d = 0; d < 3; d++) kP[w + d] += R[p + c * 3 + d] * y
            kN[w + c] = (R[q + c] * nx + R[q + 3 + c] * ny + R[q + 6 + c] * nz) * sign
          }
          for (let d = 0; d < 3; d++) kP[w + d] += X[P * 3 + d]
        }
      }
    }
    return count
  }

  /** Busca los contactos de una pareja y se queda con los que hacen falta: el más hondo y los más separados entre sí. */
  private collide(pair: Pair, margin: number, pen: number): void {
    const { a, b } = pair, size = this.span(a, b)
    const grace = 0.006 * size
    let count = this.gather(a, b, 0, margin, pen, grace, 0)
    count = this.gather(b, a, 1, margin, pen, grace, count)
    count = this.shapes[a].links.length <= this.shapes[b].links.length ? this.cross(a, b, 2, margin, pen, count) : this.cross(b, a, 3, margin, pen, count)
    // Los impulsos del paso anterior pasan al contacto nuevo que ocupa su sitio
    const old = pair.n, oP = OLD, X = this.X, R = this.R
    for (let i = 0; i < old; i++) {
      const own = pair.side[i] & 1 ? b : a, r = own * 9
      for (let e = 0; e < 3; e++) {
        oP[i * 6 + e] = R[r + e] * pair.p[i * 3] + R[r + 3 + e] * pair.p[i * 3 + 1] + R[r + 6 + e] * pair.p[i * 3 + 2] + X[own * 3 + e]
        oP[i * 6 + 3 + e] = pair.j[i * 3 + e]
      }
      for (let k = 0; k < count; k++) if (kSide[k] === pair.side[i] && kId[k] === pair.id[i]) kOld[k] = 1
    }
    const lean = 0.35 * size, soft = 0.004 * size
    let n = 0, next = -1, best = Infinity, low = 0
    for (let k = 0; k < count; k++) {
      kD[k] = Infinity
      if (kS[k] < low) low = kS[k]
      const s = kS[k] - (kOld[k] ? soft : 0)
      if (s < best) {
        best = s
        next = k
      }
    }
    while (next >= 0) {
      const k = next, w = k * 3
      pair.side[n] = kSide[k]
      pair.id[n] = kId[k]
      pair.r[n] = kR[k]
      for (let e = 0; e < 3; e++) {
        pair.p[n * 3 + e] = kL[w + e]
        pair.c[n * 3 + e] = kC[w + e]
        pair.m[n * 3 + e] = kM[w + e]
        pair.j[n * 3 + e] = 0
        PICK[n * 6 + e] = kP[w + e]
        PICK[n * 6 + 3 + e] = kN[w + e]
      }
      n++
      if (n >= MAX) break
      next = -1
      best = (0.07 * size) ** 2
      for (let i = 0; i < count; i++) {
        const o = i * 3, x = kP[o] - kP[w], y = kP[o + 1] - kP[w + 1], z = kP[o + 2] - kP[w + 2], p = (kN[o] - kN[w]) * lean, q = (kN[o + 1] - kN[w + 1]) * lean, r = (kN[o + 2] - kN[w + 2]) * lean
        const d = x * x + y * y + z * z + p * p + q * q + r * r
        if (d < kD[i]) kD[i] = d
        // Lo que ya toca vale más que lo que solo está cerca, y lo más hondo más que lo que roza; y lo que ya estaba, más que lo nuevo
        const s = kS[i] - soft, f = (s <= 0 ? 1 : Math.max(0.02, 1 - s / (margin * 0.6))) / (1 + (kS[i] - low) / (0.2 * soft))
        const score = kD[i] * f * (kOld[i] ? 1.6 : 1)
        if (score > best) {
          best = score
          next = i
        }
      }
    }
    pair.n = n
    for (let i = 0; i < old; i++) {
      let to = -1, near = (0.5 * size) ** 2
      const jx = oP[i * 6 + 3], jy = oP[i * 6 + 4], jz = oP[i * 6 + 5]
      if (jx === 0 && jy === 0 && jz === 0) continue
      for (let k = 0; k < n; k++) {
        const o = k * 6
        if (jx * PICK[o + 3] + jy * PICK[o + 4] + jz * PICK[o + 5] <= 0) continue
        const d = (PICK[o] - oP[i * 6]) ** 2 + (PICK[o + 1] - oP[i * 6 + 1]) ** 2 + (PICK[o + 2] - oP[i * 6 + 2]) ** 2
        if (d < near) {
          near = d
          to = k
        }
      }
      if (to >= 0) {
        pair.j[to * 3] += jx
        pair.j[to * 3 + 1] += jy
        pair.j[to * 3 + 2] += jz
      }
    }
    pair.margin = margin
    pair.deep = 0
    for (let k = 0; k < count; k++) if (kD[k] === 0 && -kS[k] > pair.deep) pair.deep = -kS[k]
    this.relative(a, b, pair.ref)
    pair.fresh = false
  }

  /** Postura de `a` vista desde `b`: posición y cuaternión. */
  private relative(a: number, b: number, out: Float64Array): void {
    const X = this.X, R = this.R, Q = this.Q, q = b * 9, dx = X[a * 3] - X[b * 3], dy = X[a * 3 + 1] - X[b * 3 + 1], dz = X[a * 3 + 2] - X[b * 3 + 2]
    for (let k = 0; k < 3; k++) out[k] = R[q + k * 3] * dx + R[q + k * 3 + 1] * dy + R[q + k * 3 + 2] * dz
    const x = -Q[b * 4], y = -Q[b * 4 + 1], z = -Q[b * 4 + 2], w = Q[b * 4 + 3], X2 = Q[a * 4], Y2 = Q[a * 4 + 1], Z2 = Q[a * 4 + 2], W2 = Q[a * 4 + 3]
    out[3] = w * X2 + x * W2 + y * Z2 - z * Y2
    out[4] = w * Y2 - x * Z2 + y * W2 + z * X2
    out[5] = w * Z2 + x * Y2 - y * X2 + z * W2
    out[6] = w * W2 - x * X2 - y * Y2 - z * Z2
  }
  /** Cuánto se ha movido `a` respecto a `b` desde que se buscaron los contactos (como mucho, en cualquiera de sus puntos). */
  private drift(pair: Pair): number {
    this.relative(pair.a, pair.b, REL)
    const f = pair.ref
    return Math.sqrt((f[0] - REL[0]) ** 2 + (f[1] - REL[1]) ** 2 + (f[2] - REL[2]) ** 2) + this.swung(pair.a, f, 3, REL, 3)
  }

  private pairOf(a: number, b: number): Pair {
    const key = a * this.cap + b
    let p = this.pairs.get(key)
    if (!p) this.pairs.set(key, (p = { a, b, n: 0, side: new Uint8Array(MAX), id: new Int32Array(MAX), p: new Float64Array(MAX * 3), c: new Float64Array(MAX * 3), m: new Float64Array(MAX * 3), r: new Float64Array(MAX), j: new Float64Array(MAX * 3), ref: new Float64Array(7), margin: 0, seen: 0, h: 1, fresh: true, deep: 0 }))
    return p
  }

  /** Prepara un contacto para resolverlo: normal, dos tangentes, brazos, masas, distancia y los impulsos heredados por `warm`. */
  private prepare(pair: Pair, k: number, i: number, warm: number): void {
    const C = this.C, o = i * ST, P = pair.side[k] & 1 ? pair.b : pair.a, S = pair.side[k] & 1 ? pair.a : pair.b, R = this.R, X = this.X, p = P * 9, q = S * 9, w = k * 3
    this.CB[i * 2] = P
    this.CB[i * 2 + 1] = S
    const lx = pair.p[w], ly = pair.p[w + 1], lz = pair.p[w + 2], cx = pair.c[w], cy = pair.c[w + 1], cz = pair.c[w + 2], mx = pair.m[w], my = pair.m[w + 1], mz = pair.m[w + 2]
    const ax = R[p] * lx + R[p + 3] * ly + R[p + 6] * lz, ay = R[p + 1] * lx + R[p + 4] * ly + R[p + 7] * lz, az = R[p + 2] * lx + R[p + 5] * ly + R[p + 8] * lz
    const bx = R[q] * cx + R[q + 3] * cy + R[q + 6] * cz, by = R[q + 1] * cx + R[q + 4] * cy + R[q + 7] * cz, bz = R[q + 2] * cx + R[q + 5] * cy + R[q + 8] * cz
    const nx = R[q] * mx + R[q + 3] * my + R[q + 6] * mz, ny = R[q + 1] * mx + R[q + 4] * my + R[q + 7] * mz, nz = R[q + 2] * mx + R[q + 5] * my + R[q + 8] * mz
    C[o + 49] = nx * (X[P * 3] + ax - X[S * 3] - bx) + ny * (X[P * 3 + 1] + ay - X[S * 3 + 1] - by) + nz * (X[P * 3 + 2] + az - X[S * 3 + 2] - bz)
    // Dos direcciones cualesquiera perpendiculares a la normal
    let ux: number, uy: number, uz: number
    if (Math.abs(nx) < 0.6) {
      const l = 1 / Math.sqrt(ny * ny + nz * nz)
      ux = 0
      uy = nz * l
      uz = -ny * l
    } else {
      const l = 1 / Math.sqrt(nx * nx + nz * nz)
      ux = -nz * l
      uy = 0
      uz = nx * l
    }
    const row = (at: number, dir: number, x: number, y: number, z: number): number => {
      C[dir] = x
      C[dir + 1] = y
      C[dir + 2] = z
      const e0 = ay * z - az * y, e1 = az * x - ax * z, e2 = ax * y - ay * x, f0 = by * z - bz * y, f1 = bz * x - bx * z, f2 = bx * y - by * x
      const I = this.IW, g = P * 6, h = S * 6
      const g0 = I[g] * e0 + I[g + 3] * e1 + I[g + 4] * e2, g1 = I[g + 3] * e0 + I[g + 1] * e1 + I[g + 5] * e2, g2 = I[g + 4] * e0 + I[g + 5] * e1 + I[g + 2] * e2
      const h0 = I[h] * f0 + I[h + 3] * f1 + I[h + 4] * f2, h1 = I[h + 3] * f0 + I[h + 1] * f1 + I[h + 5] * f2, h2 = I[h + 4] * f0 + I[h + 5] * f1 + I[h + 2] * f2
      C[at] = e0
      C[at + 1] = e1
      C[at + 2] = e2
      C[at + 3] = g0
      C[at + 4] = g1
      C[at + 5] = g2
      C[at + 6] = f0
      C[at + 7] = f1
      C[at + 8] = f2
      C[at + 9] = h0
      C[at + 10] = h1
      C[at + 11] = h2
      return this.IM[P] + this.IM[S] + e0 * g0 + e1 * g1 + e2 * g2 + f0 * h0 + f1 * h1 + f2 * h2
    }
    const vx = ny * uz - nz * uy, vy = nz * ux - nx * uz, vz = nx * uy - ny * ux
    C[o + 45] = 1 / row(o + 9, o, nx, ny, nz)
    // Las dos tangentes se resuelven juntas: por separado, en la esquina de una caja se estorban
    const k11 = row(o + 21, o + 3, ux, uy, uz), k22 = row(o + 33, o + 6, vx, vy, vz)
    const k12 = C[o + 21] * C[o + 36] + C[o + 22] * C[o + 37] + C[o + 23] * C[o + 38] + C[o + 27] * C[o + 42] + C[o + 28] * C[o + 43] + C[o + 29] * C[o + 44], det = k11 * k22 - k12 * k12
    C[o + 46] = k22 / det
    C[o + 47] = -k12 / det
    C[o + 48] = k11 / det
    const sign = pair.side[k] & 1 ? -warm : warm, jx = pair.j[w] * sign, jy = pair.j[w + 1] * sign, jz = pair.j[w + 2] * sign
    C[o + 50] = Math.max(0, jx * nx + jy * ny + jz * nz)
    C[o + 51] = jx * ux + jy * uy + jz * uz
    C[o + 52] = jx * vx + jy * vy + jz * vz
    C[o + 53] = this.closing(i)
    C[o + 54] = C[o + 50]
    C[o + 55] = Math.min(pair.r[k], Math.abs(ax * nx + ay * ny + az * nz))
    C[o + 56] = Math.min(pair.r[k], Math.abs(bx * nx + by * ny + bz * nz))
  }

  /** A qué velocidad se separan los dos puntos de un contacto. */
  private closing(i: number): number {
    const C = this.C, V = this.V, W = this.W, o = i * ST, a = this.CB[i * 2] * 3, b = this.CB[i * 2 + 1] * 3
    return C[o] * (V[a] - V[b]) + C[o + 1] * (V[a + 1] - V[b + 1]) + C[o + 2] * (V[a + 2] - V[b + 2]) + C[o + 9] * W[a] + C[o + 10] * W[a + 1] + C[o + 11] * W[a + 2] - C[o + 15] * W[b] - C[o + 16] * W[b + 1] - C[o + 17] * W[b + 2]
  }
  /** Distancia de un contacto tras lo que se han movido los cuerpos en este paso. */
  private gap(i: number): number {
    const C = this.C, D = this.D, T = this.TH, o = i * ST, a = this.CB[i * 2] * 3, b = this.CB[i * 2 + 1] * 3
    return C[o + 49] + C[o] * (D[a] - D[b]) + C[o + 1] * (D[a + 1] - D[b + 1]) + C[o + 2] * (D[a + 2] - D[b + 2]) + C[o + 9] * T[a] + C[o + 10] * T[a + 1] + C[o + 11] * T[a + 2] - C[o + 15] * T[b] - C[o + 16] * T[b + 1] - C[o + 17] * T[b + 2]
  }

  /** Impulso por la normal de un contacto. */
  private press(i: number, j: number): void {
    const C = this.C, V = this.V, W = this.W, o = i * ST, P = this.CB[i * 2], S = this.CB[i * 2 + 1], a = P * 3, b = S * 3, ma = this.IM[P] * j, mb = this.IM[S] * j
    V[a] += C[o] * ma
    V[a + 1] += C[o + 1] * ma
    V[a + 2] += C[o + 2] * ma
    W[a] += C[o + 12] * j
    W[a + 1] += C[o + 13] * j
    W[a + 2] += C[o + 14] * j
    if (mb === 0) return
    V[b] -= C[o] * mb
    V[b + 1] -= C[o + 1] * mb
    V[b + 2] -= C[o + 2] * mb
    W[b] -= C[o + 18] * j
    W[b + 1] -= C[o + 19] * j
    W[b + 2] -= C[o + 20] * j
  }
  /** Y por sus dos tangentes. */
  private rub(i: number, j: number, k: number): void {
    const C = this.C, V = this.V, W = this.W, o = i * ST, P = this.CB[i * 2], S = this.CB[i * 2 + 1], a = P * 3, b = S * 3, ma = this.IM[P], mb = this.IM[S]
    const x = C[o + 3] * j + C[o + 6] * k, y = C[o + 4] * j + C[o + 7] * k, z = C[o + 5] * j + C[o + 8] * k
    V[a] += x * ma
    V[a + 1] += y * ma
    V[a + 2] += z * ma
    W[a] += C[o + 24] * j + C[o + 36] * k
    W[a + 1] += C[o + 25] * j + C[o + 37] * k
    W[a + 2] += C[o + 26] * j + C[o + 38] * k
    if (mb === 0) return
    V[b] -= x * mb
    V[b + 1] -= y * mb
    V[b + 2] -= z * mb
    W[b] -= C[o + 30] * j + C[o + 42] * k
    W[b + 1] -= C[o + 31] * j + C[o + 43] * k
    W[b + 2] -= C[o + 32] * j + C[o + 44] * k
  }

  /** El rozamiento de un contacto, dentro del cono que permite su impulso normal. Devuelve cuánto cambia. */
  private slide(i: number): number {
    const C = this.C, V = this.V, W = this.W, o = i * ST, a = this.CB[i * 2] * 3, b = this.CB[i * 2 + 1] * 3
    const x = V[a] - V[b], y = V[a + 1] - V[b + 1], z = V[a + 2] - V[b + 2], wx = W[a], wy = W[a + 1], wz = W[a + 2], ux = W[b], uy = W[b + 1], uz = W[b + 2]
    const v1 = C[o + 3] * x + C[o + 4] * y + C[o + 5] * z + C[o + 21] * wx + C[o + 22] * wy + C[o + 23] * wz - C[o + 27] * ux - C[o + 28] * uy - C[o + 29] * uz
    const v2 = C[o + 6] * x + C[o + 7] * y + C[o + 8] * z + C[o + 33] * wx + C[o + 34] * wy + C[o + 35] * wz - C[o + 39] * ux - C[o + 40] * uy - C[o + 41] * uz
    let j = C[o + 51] - C[o + 46] * v1 - C[o + 47] * v2, k = C[o + 52] - C[o + 47] * v1 - C[o + 48] * v2
    const top = C[o + 50] > 0 ? this.friction * C[o + 50] : 0, len = Math.sqrt(j * j + k * k)
    if (len > top) {
      j *= top / len
      k *= top / len
    }
    const dj = j - C[o + 51], dk = k - C[o + 52]
    if (dj === 0 && dk === 0) return 0
    C[o + 51] = j
    C[o + 52] = k
    this.rub(i, dj, dk)
    return Math.abs(dj) + Math.abs(dk)
  }
  /** La normal: que los dos puntos no se acerquen más de lo que los separa. Devuelve cuánto cambia. */
  private hold(i: number, inv: number): number {
    const C = this.C, o = i * ST, s = this.gap(i), was = C[o + 50], now = Math.max(0, was - C[o + 45] * (this.closing(i) + (s > 0 ? s * inv : 0)))
    if (now === was) return 0
    C[o + 50] = now
    if (now > C[o + 54]) C[o + 54] = now
    this.press(i, now - was)
    return Math.abs(now - was)
  }

  /** Una pasada por todos los contactos, de ida o de vuelta. Devuelve la velocidad que más ha cambiado. */
  private sweep(count: number, inv: number): number {
    const C = this.C, back = (this.back = !this.back)
    let most = back ? 0 : this.joints.sweep(inv, back, this.V, this.W, this.D, this.TH)
    if (back)
      for (let i = count - 1; i >= 0; i--) {
        const e = (this.hold(i, inv) + this.slide(i)) / C[i * ST + 45]
        if (e > most) most = e
      }
    else
      for (let i = 0; i < count; i++) {
        const e = (this.slide(i) + this.hold(i, inv)) / C[i * ST + 45]
        if (e > most) most = e
      }
    if (back) most = Math.max(most, this.joints.sweep(inv, back, this.V, this.W, this.D, this.TH))
    return most
  }

  /** Pasadas hasta que nada cambia más de `tol`. Entre una y otra se sigue en la dirección en la que se iba mejorando. */
  private solve(count: number, inv: number, tol: number, limit: number): void {
    const C = this.C, V = this.V, W = this.W, L = this.oldL, P = this.dirL, U = this.oldV, Q = this.dirV, n = this.n * 3
    let last = 0
    for (let round = 0; round < limit; round++) {
      for (let i = 0, k = 0; i < count; i++, k += 3) {
        const o = i * ST
        L[k] = C[o + 50]
        L[k + 1] = C[o + 51]
        L[k + 2] = C[o + 52]
      }
      this.joints.keep()
      for (let i = 0; i < n; i++) {
        U[i] = V[i]
        U[n + i] = W[i]
      }
      if (this.sweep(count, inv) < tol || round === limit - 1) return
      let sum = this.joints.change()
      for (let i = 0, k = 0; i < count; i++, k += 3) {
        const o = i * ST, a = (L[k] = C[o + 50] - L[k]), b = (L[k + 1] = C[o + 51] - L[k + 1]), c = (L[k + 2] = C[o + 52] - L[k + 2])
        sum += (a * a + b * b + c * c) / C[o + 45]
      }
      // Si la última pasada cambió más que la anterior, la dirección ya no sirve y se empieza otra
      const go = round && last > 0 && sum <= last ? sum / last : 0
      last = sum
      this.joints.carry(go)
      for (let i = 0, k = 0; i < count; i++) {
        const o = i * ST + 50
        for (let e = 0; e < 3; e++, k++) {
          const p = go * P[k]
          C[o + e] += p
          P[k] = p + L[k]
        }
      }
      for (let i = 0; i < n; i++) {
        const p = go * Q[i], q = go * Q[n + i], dv = V[i] - U[i], dw = W[i] - U[n + i]
        V[i] += p
        W[i] += q
        Q[i] = p + dv
        Q[n + i] = q + dw
      }
    }
  }

  /** Mueve los cuerpos lo que pide un contacto, sin tocar sus velocidades. */
  private shift(i: number, j: number): void {
    const C = this.C, D = this.D, T = this.TH, o = i * ST, P = this.CB[i * 2], S = this.CB[i * 2 + 1], a = P * 3, b = S * 3, ma = this.IM[P] * j, mb = this.IM[S] * j
    for (let k = 0; k < 3; k++) {
      D[a + k] += C[o + k] * ma
      D[b + k] -= C[o + k] * mb
      T[a + k] += C[o + 12 + k] * j
      T[b + k] -= C[o + 18 + k] * j
    }
  }

  /** Sitio para un contacto más. */
  private room(count: number): void {
    if ((count + MAX) * ST <= this.C.length) return
    const C = new Float64Array(this.C.length * 2), CB = new Int32Array(this.CB.length * 2)
    C.set(this.C)
    CB.set(this.CB)
    this.C = C
    this.CB = CB
    this.oldL = new Float64Array((C.length / ST) * 3 + 3)
    this.dirL = new Float64Array((C.length / ST) * 3 + 3)
  }

  /**
   * Avanza un paso. `calm`: de 0 a 1, cuánto se frena de más lo que gira (para que lo que no acaba de pararse se pare).
   * `rough`: sin afinar tanto, para cuando aún están cayendo cosas.
   */
  step(calm = 0, rough = false): void {
    const dt = this.dt, h = dt / SUB, long = this.longest, n = this.n, g = this.gravity, V = this.V, W = this.W, D = this.D, TH = this.TH
    this.steps++
    // Hay una velocidad máxima según el tamaño: lo que cae de muy alto llega frenado
    for (let i = 0; i < n; i++) {
      if (this.fixed[i]) continue
      const o = i * 3, top = Math.max((0.6 * this.size[i]) / long, this.film ? (3 * this.thin[i]) / long : 0), v = hypot(V[o], V[o + 1], V[o + 2]), w = hypot(W[o], W[o + 1], W[o + 2])
      if (v > top) for (let k = 0; k < 3; k++) V[o + k] *= top / v
      if (w > 0.7 / long) for (let k = 0; k < 3; k++) W[o + k] *= 0.7 / long / w
    }
    if (this.drives.length) this.steer(dt)
    if (this.feels) this.feel(dt)
    this.rouse(dt)
    if (this.fragile.size) (this.was.set(V), this.was.set(W, V.length))
    let count = 0
    this.from.length = 0
    this.touching.fill(0)
    this.roll.fill(0)
    for (const [a, b] of this.near((i) => (this.drives[i] ? this.pace[i] * dt : this.fixed[i] ? 0 : this.size[i] * 0.03 + (this.pace[i] + g * dt) * dt))) {
      const pair = this.pairOf(a, b), size = this.span(a, b)
      const ahead = (this.pace[a] + this.pace[b] + g * dt) * dt * 1.2, slack = size * 0.03, moved = pair.fresh ? Infinity : this.drift(pair)
      // Una pareja que apenas se ha movido una respecto a otra conserva sus contactos
      if (moved > slack * 0.3 || pair.margin - moved < ahead) this.collide(pair, slack + ahead, Math.min(size, this.steps === 1 ? size : Math.max(slack + ahead, pair.deep * 1.5)))
      pair.seen = this.steps
      this.room(count)
      for (let k = 0; k < pair.n; k++) {
        this.prepare(pair, k, count++, h / pair.h)
        this.from.push({ pair, k })
      }
      pair.h = h
    }
    for (const [key, p] of this.pairs) if (p.seen !== this.steps && !this.asleep[p.a] && !this.asleep[p.b]) this.pairs.delete(key)

    const { joints } = this, tied = joints.list.length > 0
    D.fill(0)
    TH.fill(0)
    const slowV = Math.exp(-h * (this.film ? 0.01 : 0.1)), slowW = Math.exp(-h * ((this.film ? 0.15 : 0.6) + 4 * calm)), limit = rough ? 8 : Math.round(Math.min(40, Math.max(10, 8000 / Math.max(1, count))))
    for (let s = 0; s < SUB; s++) {
      for (let i = 0; i < n; i++) {
        if (this.fixed[i]) continue
        const o = i * 3
        V[o] *= slowV
        V[o + 1] *= slowV
        V[o + 2] = V[o + 2] * slowV - g * h
        W[o] *= slowW
        W[o + 1] *= slowW
        W[o + 2] *= slowW
        if (this.feels && this.fields[i]) {
          const G = this.gusts, q = i * 7, k = G[q + 6] ? Math.exp(-G[q + 6] * h) : 1
          for (let e = 0; e < 3; e++) (V[o + e] = (V[o + e] + G[q + e] * h) * k), (W[o + e] = (W[o + e] + G[q + 3 + e] * h) * k)
        }
      }
      for (let i = 0; i < count; i++) {
        const o = i * ST
        this.press(i, this.C[o + 50])
        this.rub(i, this.C[o + 51], this.C[o + 52])
      }
      if (tied) {
        joints.prepare(s ? 1 : this.lastH ? h / this.lastH : 0)
        joints.start(V, W)
      }
      if (count || tied) this.solve(count, 1 / h, (rough ? 0.01 : 0.001) * g * h, limit)
      for (let i = 0; i < n * 3; i++) {
        D[i] += V[i] * h
        TH[i] += W[i] * h
      }
      if (tied) joints.hold()
    }
    this.lastH = h
    if (tied) joints.prepare(1)
    const C = this.C
    // Lo hundido sale poco a poco, y nunca más deprisa de lo que caería
    const slop = 0.003 * this.small, most = Math.sqrt(g * this.small) * dt
    for (let round = 0, any = true; round < (tied ? 6 : 4) && any; round++) {
      any = tied
      if (tied) joints.mend(!!(round & 1), D, TH)
      for (let e = 0; e < count; e++) {
        const i = round & 1 ? count - 1 - e : e, s = this.gap(i) + slop
        if (s >= 0) continue
        any = true
        this.shift(i, C[i * ST + 45] * Math.min(most, -0.3 * s))
      }
    }
    // Rebote
    if (this.bounce > 0) {
      const least = Math.sqrt(g * this.small)
      for (let i = 0; i < count; i++) {
        const o = i * ST
        if (C[o + 53] > -least || C[o + 54] <= 0) continue
        const now = Math.max(0, C[o + 50] - C[o + 45] * (this.closing(i) + this.bounce * C[o + 53])), j = now - C[o + 50]
        C[o + 50] = now
        this.press(i, j)
      }
    }
    for (let i = 0; i < count; i++) {
      const { pair, k } = this.from[i], o = i * ST, sign = pair.side[k] & 1 ? -1 : 1
      for (let e = 0; e < 3; e++) pair.j[k * 3 + e] = (C[o + e] * C[o + 50] + C[o + 3 + e] * C[o + 51] + C[o + 6 + e] * C[o + 52]) * sign
      if (C[o + 54] > 0) this.touching[pair.a] = this.touching[pair.b] = this.met[pair.a] = this.met[pair.b] = 1
      this.roll[this.CB[i * 2]] += C[o + 50] * C[o + 55]
      this.roll[this.CB[i * 2 + 1]] += C[o + 50] * C[o + 56]
    }
    joints.end(h, dt, V, W)
    const blows = new Map<number, { speed: number; at: Vec3; by: number }>()
    if (this.fragile.size) for (let i = 0; i < count; i++) {
      const o = i * ST, speed = -C[o + 53], { pair, k } = this.from[i], own = pair.side[k] & 1 ? pair.b : pair.a, r = own * 9
      if (C[o + 54] <= 0) continue
      for (const b of [pair.a, pair.b]) if (speed > (this.fragile.get(b) ?? Infinity) && speed > (blows.get(b)?.speed ?? 0)) blows.set(b, { speed, by: b === pair.a ? pair.b : pair.a, at: [0, 1, 2].map((e) => this.X[own * 3 + e] + D[own * 3 + e] + this.R[r + e] * pair.p[k * 3] + this.R[r + 3 + e] * pair.p[k * 3 + 1] + this.R[r + 6 + e] * pair.p[k * 3 + 2]) as Vec3 })
    }
    const rolling = SUB * (0.005 + ROLL * Math.min(1, this.friction) + 0.1 * calm)
    // Lo dormido se despierta si lo toca algo que se mueve
    const stir = 0.1 * Math.sqrt(g * this.small)
    for (let i = 0; i < count; i++) {
      const b = this.CB[i * 2], a = this.CB[i * 2 + 1], s = this.asleep[a] ? a : this.asleep[b] ? b : -1
      if (s >= 0 && C[i * ST + 54] > 0 && this.speed(s === a ? b : a) > stir) this.pin(s, false)
    }
    for (let i = 0; i < n; i++) {
      if (this.fixed[i]) continue
      const o = i * 3, x = W[o], y = W[o + 1], z = W[o + 2], w2 = x * x + y * y + z * z
      this.advance(i)
      if (!this.roll[i] || !w2) continue
      // Al rodar se pierde fuerza en proporción a lo que aprieta: sin esto, una bola sobre una mesa no acabaría nunca
      const I = this.IW, q = i * 6, a = (I[q] * x * x + I[q + 1] * y * y + I[q + 2] * z * z + 2 * (I[q + 3] * x * y + I[q + 4] * x * z + I[q + 5] * y * z)) / w2, k = Math.max(0, 1 - (rolling * this.roll[i] * a) / Math.sqrt(w2))
      for (let e = 0; e < 3; e++) W[o + e] *= k
    }
    // Ya está en su postura
    D.fill(0)
    TH.fill(0)
    this.time += dt
    if (this.drives.length) this.arrive()
    this.watch?.()
    for (const [i, b] of blows) {
      if (this.gone[i]) continue
      // Algo que se rompe no aguanta el golpe: lo que le ha dado sigue casi como venía
      for (const j of [i, b.by]) if (!this.fixed[j]) for (let e = j * 3; e < j * 3 + 3; e++) (V[e] += 0.85 * (this.was[e] - V[e])), (W[e] += 0.85 * (this.was[this.world * 3 + 3 + e] - W[e]))
      this.shatter?.(i, b.speed, b.at)
    }
  }

  /** Lleva un cuerpo a donde dicen su desplazamiento y su giro acumulados. */
  private advance(i: number): void {
    const o = i * 3
    for (let k = 0; k < 3; k++) this.X[o + k] += this.D[o + k]
    this.rotate(i, this.TH[o], this.TH[o + 1], this.TH[o + 2])
    this.turn(i)
  }

  /** Gira un cuerpo según un vector de rotación en el mundo (radianes). */
  private rotate(i: number, x: number, y: number, z: number): void {
    const a = Math.sqrt(x * x + y * y + z * z), s = a > 1e-8 ? Math.sin(a / 2) / a : 0.5, c = Math.cos(a / 2), Q = this.Q, q = i * 4
    const px = x * s, py = y * s, pz = z * s, qx = Q[q], qy = Q[q + 1], qz = Q[q + 2], qw = Q[q + 3]
    const nx = c * qx + px * qw + py * qz - pz * qy, ny = c * qy - px * qz + py * qw + pz * qx, nz = c * qz + px * qy - py * qx + pz * qw, nw = c * qw - px * qx - py * qy - pz * qz
    const l = 1 / Math.sqrt(nx * nx + ny * ny + nz * nz + nw * nw)
    Q[q] = nx * l
    Q[q + 1] = ny * l
    Q[q + 2] = nz * l
    Q[q + 3] = nw * l
  }

  private remember(i: number): void {
    this.mark.set(this.X.subarray(i * 3, i * 3 + 3), i * 7)
    this.mark.set(this.Q.subarray(i * 4, i * 4 + 4), i * 7 + 3)
    this.calm[i] = 0
  }
  /** Cada cuarto de segundo mira quién se ha movido. Devuelve cuántos siguen en movimiento. */
  moving(): number {
    if (this.time - this.marked >= 0.25) {
      this.marked = this.time
      for (let i = 0; i < this.n; i++) {
        if (this.fixed[i]) continue
        const o = i * 7, m = this.mark, X = this.X, d = hypot(X[i * 3] - m[o], X[i * 3 + 1] - m[o + 1], X[i * 3 + 2] - m[o + 2]) + this.swung(i, m, o + 3, this.Q, i * 4), calm = this.calm[i]
        this.remember(i)
        this.calm[i] = d < 0.003 * this.size[i] ? calm + 1 : 0
      }
    }
    let k = 0
    for (let i = 0; i < this.n; i++) if (!this.fixed[i] && this.calm[i] < 2) k++
    return k
  }

  /** Los que aún no se han quedado quietos. */
  restless(): number[] {
    return Array.from({ length: this.n }, (_, i) => i).filter((i) => !this.fixed[i] && this.calm[i] < 2)
  }

  /** Deja pasar un rato, sin esperar a que nada se pare: para ir echando cosas. `rough`: por encima, si no se va a ver. */
  run(seconds: number, rough = true): void {
    for (const start = this.time; this.time - start < seconds; ) {
      this.step(0, rough)
      this.moving()
      this.doze(1)
    }
  }

  /** Deja caer hasta que todo se para (no antes de `atLeast`, por si algo viene de camino) o pasan `seconds`. Devuelve si se paró; `finish` comprueba si de verdad aguanta. */
  settle(seconds: number, atLeast = 0): boolean {
    const start = this.time
    this.calm.fill(0)
    while (this.time - start < seconds) {
      this.step(Math.min(1, Math.max(0, (this.time - start - 3) / 4)))
      if (!this.moving() && this.time >= atLeast) return true
      this.doze(2)
    }
    return false
  }

  /** Con todo casi quieto: afina los puntos de choque, deja que se asiente y separa lo que quede hundido. */
  finish(seconds = 4): { still: boolean; depth: number } {
    this.wakeAll()
    this.sharpen()
    // Los puntos son otros, pero los impulsos valen: se buscan de nuevo los contactos y cada uno hereda el de su sitio
    for (const p of this.pairs.values()) {
      p.fresh = true
      p.id.fill(-1)
    }
    this.calm.fill(0)
    this.marked = this.time
    const start = this.time
    let still = false, awake = this.time
    while (!still && this.time - start < Math.max(3, seconds)) {
      this.step()
      if (this.moving()) {
        // Si algo se ha desmoronado, mientras termina duerme lo que ya no se mueve
        if (this.time - awake > 1) this.doze(2)
        continue
      }
      // Quieto de verdad es que aguanta con todos despiertos
      still = !this.wakeAll()
      awake = this.time
    }
    this.wakeAll()
    return { still, depth: this.polish() }
  }

  /** Pone más juntos los puntos de choque: los de lo que cae, y los de lo quieto justo donde haya algo encima. */
  private sharpen(): void {
    this.fine = true
    for (let i = 0; i < this.n; i++) if (!this.stills[i] && !this.gone[i]) this.shapes[i] = this.shapes[i].finer()
    const B = this.box
    for (let i = 0; i < this.n; i++) this.bounds(i, 0)
    for (let i = 0; i < this.n; i++) {
      if (!this.stills[i] || !this.shapes[i]) continue
      const min: Vec3 = [Infinity, Infinity, Infinity], max: Vec3 = [-Infinity, -Infinity, -Infinity]
      for (let j = 0; j < this.n; j++) {
        if (this.stills[j] || this.gone[j]) continue
        const m = this.size[j] * 0.5
        if ([0, 1, 2].some((k) => B[j * 6 + k] - m > B[i * 6 + 3 + k] || B[j * 6 + 3 + k] + m < B[i * 6 + k])) continue
        for (let k = 0; k < 3; k++) {
          min[k] = Math.min(min[k], B[j * 6 + k] - m)
          max[k] = Math.max(max[k], B[j * 6 + 3 + k] + m)
        }
      }
      if (min[0] <= max[0]) this.reveal(i, { min, max })
    }
  }

  /** Separa lo que haya quedado hundido, moviendo lo justo. Devuelve lo más hondo que queda, en metros. */
  polish(): number {
    const tol = 2e-4 * this.small
    let worst = 0
    for (let round = 0; round < 12; round++) {
      let count = 0
      for (const [a, b] of this.near((i) => (this.fixed[i] ? 0 : this.size[i] * 0.02))) {
        const pair = this.pairOf(a, b), size = this.span(a, b)
        this.collide(pair, size * 0.02, Math.max(size * 0.02, pair.deep * 1.5))
        this.room(count)
        for (let k = 0; k < pair.n; k++) this.prepare(pair, k, count++, 1)
      }
      worst = 0
      for (let i = 0; i < count; i++) worst = Math.max(worst, -this.C[i * ST + 49])
      if (worst < tol * 1.5) break
      this.D.fill(0)
      this.TH.fill(0)
      for (let it = 0; it < 12; it++)
        for (let i = 0; i < count; i++) {
          const s = this.gap(i)
          if (s < -tol) this.shift(i, -this.C[i * ST + 45] * (s + tol * 0.5))
        }
      if (this.joints.list.length) { this.joints.prepare(0); for (let it = 0; it < 4; it++) this.joints.mend(!!(it & 1), this.D, this.TH) }
      for (let i = 0; i < this.n; i++) if (!this.fixed[i]) this.advance(i)
    }
    return Math.max(0, worst)
  }

  /** Sobre qué se apoya cada cuerpo: los que lo empujan hacia arriba ahora mismo. */
  supports(i: number): number[] {
    const out: number[] = []
    for (const p of this.pairs.values()) {
      if ((p.a !== i && p.b !== i) || !p.n) continue
      let up = 0
      for (let k = 0; k < p.n; k++) up += p.j[k * 3 + 2]
      if ((p.a === i ? up : -up) > 0) out.push(p.a === i ? p.b : p.a)
    }
    return out
  }
}

/** Radio con el que rueda una superficie sobre otra. Dos planos no ruedan. */
const rolls = (a: number, b: number): number => (a === Infinity ? (b === Infinity ? 0 : b) : b === Infinity ? a : a && b ? (a * b) / (a + b) : 0)

/** ¿Está el punto dentro de una forma y sale de ella, en esa dirección, antes de `most`? En una lámina no hay dentro: vale si no la encuentra más lejos. */
function through(s: Shape, x: number, y: number, z: number, dx: number, dy: number, dz: number, most: number): boolean {
  const out = shapeLater().matter(s, x, y, z, dx, dy, dz)
  if (out || !s.sheets) return out > 0 && out <= most
  const d = shapeLater().behind(s, x, y, z, dx, dy, dz)
  return !d || (d <= most && s.open[shapeLater().SEEN[0]] === 1)
}

const STACK = new Int32Array(256), MAT = new Float64Array(9), REL = new Float64Array(7), OLD = new Float64Array(MAX * 6), PICK = new Float64Array(MAX * 6)
