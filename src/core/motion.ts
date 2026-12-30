// Lo que se mueve. Cada objeto (y cada material) lleva lo suyo: movimientos («de 1 a 2 s gira 90° sobre su bisagra»),
// animaciones con nombre hechas de claves, y cuándo suena cada una. De ahí sale cómo está en cualquier instante; lo que hay en
// el documento es el punto de partida y no se toca. Un movimiento dice lo que cambia y no dónde acaba: el objeto se puede
// recolocar, estirar o colgar de otro, y se sigue moviendo igual.
//
// Aquí solo hay datos y cuentas de un objeto suelto; lo que depende de otros (a quién mira, quién lo lleva) lo pregunta. La escena
// entera en un instante es src/core/time.ts.

import { type Mat4, type Vec3, DEG, aimEuler, m4, v3 } from "../math/vec.ts"
import { type CurveDef, type Walk, walkCurve } from "../mesh/curve.ts"
import { type Clip, type Ease, type Key, type Quat, type Span, around, mixNumbers, mixTurn, qaxis, qconj, qeuler, qmul, qnorm, qrot, qslerp } from "../rig/rig.ts"
import type { Relief } from "../rig/relief.ts"
import { hexToLinear, linearToHex } from "../tex/color.ts"
import { footageAt, footageEnd, footageOf, withPhotos } from "../tex/footage.ts"
import { cleanOn } from "./morph.ts"
import { type Pace, bezierAt, pace, through } from "./pace.ts"
import { putAt, readAt, stepOf, stepsOf } from "./paths.ts"
import { formulaOf, renamed } from "./formula.ts"
import { type Rule, remapRule, ruleRefs, ruleTexts } from "./rules.ts"
import type { SceneSettings } from "./scene.ts"
import type { Material, Obj } from "./doc.ts"
export { type Pace, pace }
export { PACES } from "./pace.ts"
import { lazily } from "./lazy.ts"

const reliefLater = lazily(import.meta.url)<typeof import("../rig/relief.ts")>("../rig/relief.ts")

/** Lo que se puede mover o cambiar en el tiempo. */
export type Animated = Obj | Material | SceneSettings
/** Un valor de algo que cambia: un número, un color, un punto, un sí o no, el nombre de un objeto. */
export type Value = number | string | boolean | null | readonly number[]
/** Un sitio: un punto del mundo, o uno pegado a un objeto (o a uno de sus huesos), que va con él. `at`: en el espacio de ese objeto. */
export type Spot = Vec3 | { readonly on: string; readonly bone?: string; readonly at: Vec3 }
export const isRiding = (s: Spot | undefined | null): s is Exclude<Spot, Vec3> => !!s && !Array.isArray(s)
/** El enfoque de camino de una cosa a otra: los dos sitios pueden estar moviéndose, así que se calcula al final. */
export type Pull = { readonly from: Value; readonly to: Value; readonly u: number }
export const isPull = (v: Value | Pull | undefined): v is Pull => typeof v === "object" && v !== null && !Array.isArray(v)

/**
 * Las claves de una sola cosa: `t` instantes y `v` valores, uno por instante. Los giros van en grados XYZ (y así pueden dar más
 * de media vuelta) o en cuaterniones de cuatro números. `tan`: con qué velocidad llega a cada clave y sale de ella; con eso, un
 * vuelo entero cabe en dos claves. `arms`: los dos mandos de cada clave, si los lleva: segundos y valor desde ella, al llegar y al salir. `whole`: solo
 * vale entero (cuántas copias).
 */
export type Track = { readonly t: readonly number[]; readonly v: readonly Value[]; readonly ease: Pace | readonly Pace[]; readonly tan?: readonly (readonly [readonly number[], readonly number[]])[]; readonly arms?: readonly (Arms | null)[]; readonly whole?: true }
/** Los mandos de una clave: [segundos, valor…] desde ella. El de llegada va hacia atrás. Sin decir uno, el que la pasa sin pararse. */
export type Arms = { readonly in?: readonly number[]; readonly out?: readonly number[] }
/**
 * Una animación con nombre de algo que no es un esqueleto: qué cambia («t», «r», «s», «visible», «light.power», «camera.lens»,
 * «volume.opacity», «morphs.sonrisa») y sus claves. Si después se ha colgado de otro o se le ha metido una matriz en la malla,
 * sus sitios están en el espacio de antes: el de ahora es `frame` · sitio · `post`. `lap`, si se repite: cada vuelta sigue desde donde
 * acabó la anterior (offset) o va del revés (mirror).
 */
export type Take = { readonly duration: number; readonly loop: boolean; readonly lap?: "offset" | "mirror"; readonly tracks: { readonly [what: string]: Track }; readonly frame?: Mat4; readonly post?: Mat4 }

/**
 * Una animación que suena: cuál, cuándo y mezclada con qué. Van una encima de otra: cada una se funde con lo que ya sonaba y,
 * cuando se va, vuelve lo de debajo.
 */
export type Play = {
  readonly clip: string
  readonly start: number
  /** Cuándo deja de sonar. Sin él, cuando acaba; si es de las que se repiten, nunca. */
  readonly end?: number
  readonly speed?: number
  /** Por qué instante suyo empieza. */
  readonly from?: number
  /** Cuánto tarda en entrar, y en irse, fundiéndose con lo que haya. */
  readonly fade?: number
  /** Cuánto tarda en irse, si no es lo mismo que en entrar. */
  readonly leave?: number
  /** Al acabar se queda en su último instante en vez de irse. */
  readonly hold?: boolean
  /** Solo mueve estos huesos y lo que cuelga de ellos: saludar mientras anda. */
  readonly bones?: readonly string[]
  readonly weight?: number
  /** Se suma a lo que haya debajo en vez de taparlo: hablar sin perder la sonrisa, parpadear mientras se duerme uno. */
  readonly adds?: boolean
  /** Lo que se dice en ella (anim.say), palabra a palabra, y cuándo desde que empieza: de aquí salen los subtítulos. */
  readonly says?: readonly { readonly text: string; readonly start: number; readonly end: number }[]
  /**
   * Entra andando al paso de la que sonaba debajo: cuál es y cuántas vueltas va por delante de ella. Mientras se funden, las dos
   * dan la vuelta a la vez y el ritmo pasa de uno a otro.
   */
  readonly step?: { readonly on: string; readonly by: number }
  /** De qué orden es, si la puso una que hace varias cosas (andar hasta un sitio): se cambian y se borran juntas. */
  readonly part?: string
}

/**
 * Una caída ya calculada: por dónde va el centro de masas de algo y cómo gira, desde donde estuviera. `about` es ese centro, en el espacio
 * de su malla; `t`, los segundos desde que empieza y, en cada uno, cuánto se ha apartado (`at`), con qué velocidad llega y sale (`go`) y
 * cuánto ha girado (`turn`), en el espacio de su padre.
 */
export type Fall = { readonly about: Vec3; readonly t: readonly number[]; readonly at: readonly Vec3[]; readonly go: readonly (readonly [Vec3, Vec3])[]; readonly turn: readonly Quat[] }

export type Move = {
  readonly name: string
  /** De qué orden es, si no es la que le da el nombre: girarse antes de echar a andar es parte de «andar». */
  readonly part?: string
  readonly start: number
  readonly end: number
  readonly ease: Pace
  /** Cuántas veces lo hace en ese tramo. */
  readonly repeat?: number
  /** Cada vez, ida y vuelta. */
  readonly back?: boolean
  /** El tramo se repite sin fin. */
  readonly loop?: boolean
  /** Al revés: viene de ahí y acaba como está en el documento. Hasta que empieza, espera allí. */
  readonly arrive?: boolean
  /** Cuánto se desplaza, en el espacio de su padre. */
  readonly by?: Vec3
  /** Dónde acaba su origen (o el punto `of` de su malla), en el espacio de su padre. También con `path`: qué punto va por él. */
  readonly to?: Vec3
  readonly of?: Vec3
  /** Con `by` o `to`: cuánto se aparta de la recta a mitad de camino, en el espacio de su padre. Es un arco: un salto, pasar por encima de algo. */
  readonly arc?: Vec3
  /** Gira `deg` grados (los que sean) alrededor de un eje suyo, sin contar la escala, que pasa por un punto de su malla. */
  readonly turn?: { readonly axis: Vec3; readonly deg: number; readonly about: Vec3 }
  /** Crece o encoge sin que se mueva ese punto de su malla. */
  readonly scale?: { readonly by: Vec3; readonly about: Vec3 }
  /** Va por un camino, en el espacio de su padre, a velocidad constante si `ease` es linear. Sale de donde esté (con `arrive`, llega a donde está). */
  readonly path?: CurveDef
  /** El camino es esta curva de la escena: `path` es la suya y `frame` la trae hasta aquí. Si ella cambia, src/core/live.ts los pone al día. */
  readonly rail?: string
  /** Con `path` o con `look`: qué eje suyo va por delante o mira. Sin él, por el camino no gira. */
  readonly front?: Vec3
  /** Con `path`: a cuántos metros mira para girar. En una esquina gira desde esa distancia antes hasta esa distancia después. */
  readonly ahead?: number
  /** Con `path`: va por él desde antes de empezar, en vez de salir de donde esté. */
  readonly snap?: boolean
  /**
   * Con `path`: no va siempre igual de rápido. A cuántos segundos de empezar va a qué velocidad (respecto a las demás); de una a
   * otra cambia poco a poco. Así arranca, cambia de paso y frena a la vez que se funden las animaciones de quien anda.
   */
  readonly speeds?: readonly (readonly [number, number])[]
  /** Con `path`: cuántos metros va por detrás de quien abre la fila. */
  readonly behind?: number
  /** Con `path`: el suelo sube y baja por donde anda. El camino va llano, a la altura del sitio del que sale; lo que sube el cuerpo y dónde pisa cada pie sale de aquí. */
  readonly relief?: Relief
  /** Con `path` o con `look`: se inclina también hacia arriba y hacia abajo; si no, solo gira de pie. */
  readonly climb?: boolean
  /**
   * A qué acaba mirando. Lo sigue con la mirada mientras se mueven los dos. Una cámara o una luz que solo cambia de sitio sigue
   * mirando al mismo punto, como con camera.update; con null no gira.
   */
  readonly look?: Spot | null
  /** Con `look`: desde qué punto de su malla mira, si no es su origen. */
  readonly eye?: Vec3
  /** Va cogido de otro objeto, o de uno de sus huesos: desde `start` hasta `end` se mueve con él, y se queda donde lo suelte. */
  readonly held?: { readonly on: string; readonly bone?: string }
  /** Cae, choca y rueda como se calculó. */
  readonly fall?: Fall
  /** Los demás valores a los que llega, cada uno por su camino (paths.ts). `was`: de dónde salen los que en el documento no están escritos; `whole`: cuáles solo valen enteros. */
  readonly set?: { readonly [what: string]: Value }
  readonly was?: { readonly [what: string]: Value }
  readonly whole?: readonly string[]
  /** Tiembla: cuánto se aparta cada cosa («t», «r» en grados, «s» o un valor), cuántas veces por segundo, y en cuántos segundos entra y se va. */
  readonly shake?: { readonly by: { readonly [what: string]: number | readonly number[] }; readonly rate: number; readonly rough: number; readonly seed: number; readonly fade: readonly [number, number] }
  /**
   * De un esqueleto: esto lo hace uno de sus huesos, encima de lo que digan sus animaciones. `goal`: a dónde llega su punta (null:
   * vuelve a lo que diga la animación); `look`: a qué mira su frente; `turn`: cuánto gira, con el eje en el espacio del esqueleto.
   */
  readonly bone?: string
  readonly goal?: Spot | null
  /** Con `goal`: cuántos metros se levanta por el camino. */
  readonly lift?: number
  /**
   * Con `goal`: cómo toca la mano. Hacia dónde mira la palma y hacia dónde van los dedos, en el espacio de aquello a lo que llega
   * (si se mueve o gira, la mano con él), y qué parte de ella queda en el sitio: 0, la muñeca; 1, la punta.
   */
  readonly grip?: { readonly palm?: Vec3; readonly fingers?: Vec3; readonly at?: number }
  /**
   * Cómo pone los dedos la mano `bone`: lo que gira cada hueso de los dedos desde su reposo. Con `goal` los abre por el camino y los cierra al
   * llegar; sin él, es un gesto. null: los suelta y vuelven a su animación.
   */
  readonly curl?: { readonly [bone: string]: Quat } | null
  /** De un hueso: a qué apunta, de su cabeza a su punta; null, vuelve a lo que diga la animación. */
  readonly aim?: Spot | null
  /** Lleva `by`, `to` y `path` al espacio del padre de ahora, si se ha colgado de otro después. */
  readonly frame?: Mat4
}

/** Un valor que sale de una cuenta escrita en el lenguaje de los guiones (formula.ts): lo que vale otra cosa, el segundo que es. */
export type Drive = { readonly text: string; readonly whole?: true; /** Entre qué números tiene sentido. */ readonly within?: readonly [number | null, number | null] }
export type Motion = {
  readonly moves?: readonly Move[]
  readonly clips?: { readonly [name: string]: Take }
  /** Qué suena y cuándo. Sin decir nada, la primera animación desde el principio. */
  readonly plays?: readonly Play[]
  /** Los valores que mandan otros, encima de lo de arriba. «time» es su propio reloj. */
  readonly drives?: { readonly [what: string]: Drive }
  /** Lo que hace por otro: copiarle el sitio, no alejarse de él, no hundirse en él. En orden, y al final de todo. */
  readonly rules?: readonly Rule[]
}

// ------------------------------------------------------------------ valores

const COLOR = /^#[0-9a-f]{6}$/i
/** Lo que vale lo que no se dice, en un material o en una cámara. */
const PLAIN: { readonly [what: string]: Value } = { transmission: 0, ior: 1.5, coat: 0, coatRoughness: 0.05, sheen: 0, sheenColor: "#ffffff", sheenRoughness: 0.4, translucency: 0, subsurface: 0, diffuseRoughness: 0, anisotropy: 0, specular: 1, "camera.exposure": 0 }

/** Un valor en números que se pueden mezclar (los colores, en luz; la apertura, por lo que se abre), o null si no se mezcla. */
export function numbersOf(what: string, v: Value | undefined): readonly number[] | null {
  if (what === "camera.fstop") return [typeof v === "number" ? 1 / v : 0]
  if (typeof v === "number") return [v]
  if (typeof v === "string" && COLOR.test(v)) {
    const c = [0, 0, 0]
    hexToLinear(v, c)
    return c
  }
  return !Array.isArray(v) ? null : typeof v[0] === "number" ? v : listed(v)
}
/** Una lista de puntos o de colores (los de una curva, los de un degradado), toda seguida. null si algo de dentro no se mezcla. */
function listed(v: readonly unknown[]): number[] | null {
  const out: number[] = []
  for (const x of v) { const n = numbersOf("", x as Value); if (!n) return null; for (const y of n) out.push(y) }
  return out
}
/** Unos números con la forma de otro valor: un color, un punto, una lista de ellos. */
export function valueFrom(what: string, n: readonly number[], like: Value): Value {
  if (what === "camera.fstop") return n[0] > 1 / 64 ? 1 / n[0] : null
  if (typeof like === "string") return linearToHex(n[0], n[1], n[2])
  if (!Array.isArray(like)) return n[0]
  if (typeof like[0] === "number") return n
  let at = 0
  const shape = (x: unknown): Value => (typeof x === "string" ? linearToHex(n[at++], n[at++], n[at++]) : Array.isArray(x) ? (x.map(shape) as unknown as Value) : n[at++])
  return like.map(shape) as unknown as Value
}
/** ¿Se puede ir poco a poco de uno a otro? Dos números, dos colores, dos listas con lo mismo dentro. */
export function blendable(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => blendable(x, b[i]))
  return (typeof a === "number" && typeof b === "number") || (typeof a === "string" && typeof b === "string" && COLOR.test(a) && COLOR.test(b))
}
/** Una matriz que lleva de la malla al sitio de algo puesto en ella: entre dos, ese sitio va de uno a otro y gira por lo más corto. Número a número se deformaría. */
const PLACED = /\.stamp\.to$/
function mixPlace(a: Mat4, b: Mat4, u: number): Mat4 {
  const A = m4.decompose(m4.invert(a)), B = m4.decompose(m4.invert(b))
  return m4.invert(m4.compose(v3.lerp(A.t, B.t, u), eulerOf(qslerp(qeuler(A.r), qeuler(B.r), u)), v3.lerp(A.s, B.s, u)))
}

/** Los que van de 0 a 1: lo que se pasa al llegar no se sale de ahí. */
const PARTS = /(^|\.)(opacity|roughness|metallic|transmission|amount|coat|coatRoughness|sheen|translucency|subsurface|blend|specular|saturate|coverage|sharp|bloom|vignette|faded|vivid|polarizer|duty|soft|billow|gust)$/
/** Los que tienen dos lados: tomar impulso desde el cero de un sitio o de un ángulo es ir hacia el otro. */
const SIGNED = /(^|\.)([tr]|offset|points|path|profile|angle|turn|rotation|azimuth|elevation|exposure|heading|roll|tilt|depth|gap|shift|bend|at|center|direction|toward|mid|hour|north|latitude|factor|roundness)(\.\d+)*$/
/** Unos números mezclados pasándose de uno de los dos (un muelle, tomar impulso): lo que nunca es negativo no lo es por el camino, y lo que va de 0 a 1, tampoco se pasa. */
function kept(what: string, n: number[], A: readonly number[], B: readonly number[], color: boolean): number[] {
  if (SIGNED.test(what)) return n
  const top = color || PARTS.test(what)
  return n.map((x, i) => (A[i] >= 0 && B[i] >= 0 ? (top && A[i] <= 1 && B[i] <= 1 ? Math.min(1, Math.max(0, x)) : Math.max(0, x)) : x))
}

/** De un valor a otro. Lo que no se mezcla cambia al llegar, salvo dejarse ver: lo que aparece se ve ya por el camino. */
export function mixValue(what: string, a: Value | Pull | undefined, b: Value, u: number): Value | Pull {
  if (u === 1) return b
  if (what === "visible") return u >= 1 ? b : u <= 0 ? a !== false : a !== false || b === true
  if (what === "camera.focus" && u > 0) return u >= 1 || a === b ? b : { from: isPull(a) ? a.to : (a ?? null), to: b, u }
  if (isPull(a)) return a
  if (Array.isArray(a) && a.length === 16 && Array.isArray(b) && PLACED.test(what)) return mixPlace(a as unknown as Mat4, b as unknown as Mat4, u)
  const A = numbersOf(what, a), B = numbersOf(what, b)
  if (!A || !B || A.length !== B.length) return u >= 1 ? b : (a ?? null)
  const n = A.map((x, i) => x + (B[i] - x) * u)
  return valueFrom(what, u < 0 || u > 1 ? kept(what, n, A, B, typeof b === "string") : n, b)
}
/** Un número que solo vale entero. */
export const wholeOf = (v: Value | Pull): Value | Pull => (typeof v === "number" ? Math.round(v) : Array.isArray(v) ? (v.map((x) => wholeOf(x)) as readonly number[]) : v)

/** Las capas de un material con la luz de cada una cambiada: la de sus fotos y vídeos (una pantalla) y la que va pintada (`emissive` en una capa). */
function withLights(m: Material, f: (strength: number) => number): Material["layers"] {
  return withPhotos(m.layers ?? [], (p) => (p.glow === undefined ? p : { ...p, glow: f(p.glow) })).map((l) => {
    const { emissive, emissiveStrength } = l.set
    return emissive === undefined && emissiveStrength === undefined ? l : { ...l, set: { ...l.set, emissiveStrength: f(emissiveStrength ?? (emissive ? 1 : m.emissiveStrength)) } }
  })
}
/** La luz que dan las capas de un material. */
export function glowsOf(m: Material): number[] {
  const out: number[] = []
  withLights(m, (x) => (out.push(x), x))
  return out
}

const LIT = ["emissive", "emissiveStrength"]
/** ¿Da luz ese material, ahora o en algún momento? */
export const shines = (m: Material): boolean => (m.emissiveStrength > 0 && !/^#0{3,6}$/.test(m.emissive)) || glowsOf(m).some((x) => x > 0) || !!m.motion?.moves?.some((x) => LIT.some((k) => x.set && k in x.set))
/** El mismo material sin dar luz, con otro nombre. */
export function unlit(m: Material, id: string): Material {
  const moves = m.motion?.moves?.map((x) => (x.set && LIT.some((k) => k in x.set!) ? { ...x, set: Object.fromEntries(Object.entries(x.set).filter(([k]) => !LIT.includes(k))) } : x))
  return { ...m, id, emissiveStrength: 0, ...(m.layers ? { layers: withLights(m, () => 0) } : {}), ...(moves ? { motion: { ...m.motion, moves } } : {}) }
}

/** Lo que vale algo de un objeto, de un material o de la escena, por su camino. */
export function valueOf(o: Animated, what: string): Value | undefined {
  if (what.startsWith("morphs.")) return (o as Obj).morphs?.on[what.slice(7)] ?? 0
  if (what === "glow") {
    const all = glowsOf(o as Material)
    return all.length ? Math.max(...all) : undefined
  }
  const v = readAt(o, what)
  if (v !== undefined) return v as Value
  // Un parámetro de un componente que nadie ha dicho vale lo que diga su guion
  return what.startsWith("component.args.") ? ((o as Obj).component?.recipe.params[what.slice(15)]?.default as Value | undefined) : PLAIN[what]
}

const equal = (a: unknown, b: unknown): boolean => a === b || (Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => equal(v, b[i])))
/** Lo mismo con un valor cambiado; él mismo si ya valía eso. */
export function withValue<T extends Animated>(o: T, what: string, v: Value): T {
  if (equal(valueOf(o, what), v)) return o
  if (what.startsWith("morphs.")) {
    const m = (o as Obj).morphs
    return m ? { ...o, morphs: { ...m, on: cleanOn(m.keys, { ...m.on, [what.slice(7)]: v as number }) } } : o
  }
  if (what === "glow") {
    // La más fuerte llega a ese valor y las demás la siguen; si estaban todas apagadas, todas a la vez
    const most = valueOf(o, what) as number
    return { ...o, layers: withLights(o as Material, (x) => (most > 0 ? (x / most) * (v as number) : (v as number))) }
  }
  return putAt(o, what, v)
}

// ------------------------------------------------------------------ claves

/** El giro de un cuaternión, en grados XYZ. */
export function eulerOf(q: Quat): Vec3 {
  const x = qrot(q, [1, 0, 0]), y = qrot(q, [0, 1, 0]), z = qrot(q, [0, 0, 1])
  return m4.toEuler([x[0], x[1], x[2], 0, y[0], y[1], y[2], 0, z[0], z[1], z[2], 0, 0, 0, 0, 1])
}
export const quatOf = (v: readonly number[]): Quat => (v.length === 4 ? qnorm(v as unknown as Quat) : qeuler(v as unknown as Vec3))

/** Las claves de una cosa como las de un esqueleto: se reparten el tiempo igual. `n`: cuál es. */
type Bead = Key & { readonly n: number }
const beads = new WeakMap<Track, Clip>()
/** Los que entiende un esqueleto. Los demás van a velocidad constante para él, y aquí se les da su forma. */
const PLAINEST: readonly unknown[] = ["flow", "smooth", "linear", "step"]
/** Cómo se llega a esa clave. */
export const easeAt = (k: Track, n: number): Pace => (Array.isArray(k.ease) ? (k.ease as readonly Pace[])[n] : (k.ease as Pace))
function spanAt(k: Track, { duration, loop }: Pick<Take, "duration" | "loop">, t: number): Span | null {
  let c = beads.get(k)
  if (c?.duration !== duration || c.loop !== loop) beads.set(k, (c = { duration, loop, keys: k.t.map((t, n): Bead => { const e = easeAt(k, n); return { t, n, ease: PLAINEST.includes(e) ? (e as Ease) : "linear", pose: {} } }) }))
  const x = around(c, t)
  if (!x || x.a === x.b) return x
  const e = easeAt(k, (x.b as Bead).n)
  return PLAINEST.includes(e) ? x : { ...x, u: pace(e, x.v) }
}

/** Lo que vale una cosa en un instante de su animación. Los giros, en grados XYZ. */
export function trackAt(what: string, k: Track, take: Pick<Take, "duration" | "loop" | "lap">, t: number): Value | Pull | undefined {
  if (take.lap && take.loop) {
    const lap = Math.floor(t / take.duration), rest = t - lap * take.duration, once = { duration: take.duration, loop: false }
    if (take.lap === "mirror") return trackAt(what, k, once, lap % 2 ? take.duration - rest : rest)
    // Cada vuelta empieza donde acabó la anterior: lo que avanza en una se suma
    const v = trackAt(what, k, once, rest), a = trackAt(what, k, once, 0), b = trackAt(what, k, once, take.duration), more = (x: number, i: number): number => x + lap * ((numbersOf(what, b as Value)![i] ?? 0) - (numbersOf(what, a as Value)![i] ?? 0))
    return typeof v === "number" ? more(v, 0) : Array.isArray(v) ? (v as readonly number[]).map(more) : v
  }
  const v = valueIn(what, k, take, t)
  return k.whole && v !== undefined ? wholeOf(v) : v
}
function valueIn(what: string, k: Track, take: Pick<Take, "duration" | "loop">, t: number): Value | Pull | undefined {
  const x = spanAt(k, take, t), at = (key: Key): Value => k.v[(key as Bead).n]
  if (!x) return undefined
  const turns = what === "r", done = (v: Value): Value => (turns && (v as readonly number[]).length === 4 ? eulerOf(quatOf(v as readonly number[])) : v)
  if (k.arms && x.a !== x.b && easeAt(k, (x.b as Bead).n) !== "step") {
    const v = armed(what, k, x, (x.a as Bead).n, (x.b as Bead).n)
    if (v !== undefined) return v
  }
  if (x.a === x.b || x.v <= 0) return done(at(x.a))
  if (x.v >= 1) return done(at(x.b))
  if (k.tan) {
    const { v, h } = x, a = at(x.a) as readonly number[], b = at(x.b) as readonly number[], out = k.tan[(x.a as Bead).n][1], into = k.tan[(x.b as Bead).n][0], v2 = v * v, v3_ = v2 * v
    const p = a.map((p0, i) => (2 * v3_ - 3 * v2 + 1) * p0 + (v3_ - 2 * v2 + v) * h * out[i] + (3 * v2 - 2 * v3_) * b[i] + (v3_ - v2) * h * into[i])
    return turns && p.length === 4 ? eulerOf(qnorm(p as unknown as Quat)) : p
  }
  const all = [x.a, x.b, ...(x.before ? [x.before.key] : []), ...(x.after ? [x.after.key] : [])]
  if (turns) {
    // Si solo cambia uno de los tres ángulos, gira sobre ese eje todos los grados que diga; si no, por el camino más corto
    const v = all.map((key) => at(key) as readonly number[])
    if (v.every((r) => r.length === 3) && [0, 1, 2].filter((i) => v.some((r) => r[i] !== v[0][i])).length <= 1) return mixNumbers(x, (key) => at(key) as readonly number[])
    return eulerOf(mixTurn(x, (key) => quatOf(at(key) as readonly number[])))
  }
  if (what === "camera.focus") return mixValue(what, at(x.a), at(x.b), x.u)
  const size = numbersOf(what, at(x.a))?.length
  // Lo que no se mezcla cambia al llegar; con un paso al empezar (el de siempre, visto del revés), nada más salir
  if (!size) { const e = easeAt(k, (x.b as Bead).n); return typeof e === "object" && "steps" in e && e.start ? at(x.b) : at(x.a) }
  if (size === 16 && PLACED.test(what)) return mixValue(what, at(x.a), at(x.b), x.u)
  if (!all.every((key) => numbersOf(what, at(key))?.length === size)) return at(x.a)
  const n = mixNumbers(x, (key) => numbersOf(what, at(key))!)
  return valueFrom(what, x.u < 0 || x.u > 1 ? kept(what, n, numbersOf(what, at(x.a))!, numbersOf(what, at(x.b))!, typeof at(x.a) === "string") : n, at(x.a))
}

/** Entre dos claves con mandos: la curva de Bézier que hacen, en segundos y en lo que valga. undefined si no los lleva ninguna de las dos, o no son números. */
function armed(what: string, k: Track, x: Span, i: number, j: number): Value | undefined {
  const from = k.arms![i]?.out, to = k.arms![j]?.in
  if (!from && !to) return undefined
  const A = numbersOf(what, k.v[i]), B = numbersOf(what, k.v[j])
  if (!A || !B || A.length !== B.length) return undefined
  const { h, v } = x, dx = from ? from[0] : h / 3, dy = to ? -to[0] : h / 3, r = Math.max(1, dx / h), s = Math.max(1, dy / h)
  /** Con qué velocidad pasa por una clave que no dice sus mandos. */
  const slope = (n: number, c: number): number => {
    const p = numbersOf(what, k.v[n - 1]), q = numbersOf(what, k.v[n])!, r = numbersOf(what, k.v[n + 1])
    return p && r ? through((q[c] - p[c]) / (k.t[n] - k.t[n - 1]), (r[c] - q[c]) / (k.t[n + 1] - k.t[n]), k.t[n] - k.t[n - 1], k.t[n + 1] - k.t[n]) : 0
  }
  return valueFrom(what, A.map((a, c) => bezierAt(v * h, h, a, dx / r, a + (from ? (from[c + 1] ?? 0) : slope(i, c) * dx) / r, h - dy / s, B[c] + (to ? (to[c + 1] ?? 0) : -slope(j, c) * dy) / s, B[c])), k.v[i])
}

/** Pone una clave en su sitio (o cambia la que hubiera en ese instante). */
export function withKey(k: Track | undefined, t: number, v: Value, ease: Pace, arms: Arms | null = null, whole = false): Track {
  const own = whole || k?.whole ? { whole: true as const } : {}
  if (!k) return { t: [t], v: [v], ease, ...(arms ? { arms: [arms] } : {}), ...own }
  const i = k.t.findIndex((x) => x > t - 1e-6), old = i >= 0 && Math.abs(k.t[i] - t) <= 1e-6 ? 1 : 0, at = i < 0 ? k.t.length : i
  const put = <T>(list: readonly T[], x: T): T[] => [...list.slice(0, at), x, ...list.slice(at + old)]
  const kept = !arms && (ease === "flow" || ease === "linear") ? keptPace(k, at, old, t, v, ease === "linear") : null
  if (kept) return { ...k, t: put(k.t, t), v: put(k.v, kept.v), tan: kept.tan, ...own }
  const next = put(k.t.map((_, n) => easeAt(k, n)), ease), all = k.arms || arms ? put(k.arms ?? k.t.map(() => null), arms) : null
  // Una clave puesta a mano entre las de un vuelo grabado: desde ahí ya no valen sus velocidades
  return { t: put(k.t, t), v: put(k.v, v), ease: next.every((e) => e === next[0]) ? next[0] : next, ...(all?.some(Boolean) ? { arms: all } : {}), ...own }
}
/**
 * Una clave más (o cambiada) en una curva que lleva escrita su velocidad en cada una, como las que dejan simplificar, insertar o un archivo: las demás siguen
 * pasando igual, y esta, como pasaría por ahí una curva suave, o recta desde la de antes. null si no lleva velocidades o no son de la misma clase.
 */
function keptPace(k: Track, at: number, old: number, t: number, v: Value, straight: boolean): { v: Value; tan: NonNullable<Track["tan"]> } | null {
  if (!k.tan || !Array.isArray(v) || !Array.isArray(k.v[0])) return null
  const size = (k.v[0] as readonly number[]).length, turn = size === 4 && v.length === 3, P = at ? (k.v[at - 1] as readonly number[]) : null, N = (k.v[at + old] as readonly number[] | undefined) ?? null, near = P ?? N
  let own = (turn ? [...quatOf(v as readonly number[])] : v) as number[]
  if (own.length !== size) return null
  // Un cuaternión y su opuesto son el mismo giro: por el lado de la de al lado
  if (turn && near && own.reduce((s, x, i) => s + x * near[i], 0) < 0) own = own.map((x) => -x)
  const h0 = P ? t - k.t[at - 1] : 0, h1 = N ? k.t[at + old] - t : 0, from = P && own.map((x, i) => (x - P[i]) / h0), to = N && own.map((x, i) => (N[i] - x) / h1), still = own.map(() => 0)
  const pass = from && to ? from.map((d, i) => through(d, to[i], h0, h1)) : still, before = k.tan.slice(0, at)
  if (straight && from) before[at - 1] = [before[at - 1][0], from]
  return { v: own, tan: [...before, [straight && from ? from : pass, pass], ...k.tan.slice(at + old)] }
}
/** El sitio, el giro o el tamaño, en sus tres ejes, cada uno con sus claves y con la misma curva. null si es un giro escrito como tal, que no se puede partir. */
export function byAxis(k: Track): [Track, Track, Track] | null {
  if (!k.v.every((v) => Array.isArray(v) && v.length === 3)) return null
  const { tan, arms, ...rest } = k, one = (a: readonly number[] | undefined, i: number) => (a ? [a[0], a[i + 1]] : undefined), n = k.t.length
  return [0, 1, 2].map((i): Track => {
    // Una velocidad es un mando a un tercio del camino
    const own = arms?.map((a) => a && { ...(a.in ? { in: one(a.in, i)! } : {}), ...(a.out ? { out: one(a.out, i)! } : {}) }) ?? tan?.map(([a, b], j) => { const h0 = j ? (k.t[j] - k.t[j - 1]) / 3 : 0, h1 = j < n - 1 ? (k.t[j + 1] - k.t[j]) / 3 : 0; return { ...(h0 ? { in: [-h0, -a[i] * h0] } : {}), ...(h1 ? { out: [h1, b[i] * h1] } : {}) } })
    return { ...rest, v: k.v.map((v) => (v as readonly number[])[i]), ...(own ? { arms: own } : {}) }
  }) as [Track, Track, Track]
}
/** Sin las claves de ese instante; undefined si no queda ninguna. */
export function withoutKey(k: Track, t: number): Track | undefined {
  const keep = k.t.map((x) => Math.abs(x - t) > 1e-4), pick = <T>(list: readonly T[]): T[] => list.filter((_, i) => keep[i])
  if (keep.every(Boolean)) return k
  return keep.some(Boolean) ? { ...k, t: pick(k.t), v: pick(k.v), ease: Array.isArray(k.ease) ? pick(k.ease as readonly Pace[]) : k.ease, ...(k.tan ? { tan: pick(k.tan) } : {}), ...(k.arms ? { arms: pick(k.arms) } : {}) } : undefined
}

// ------------------------------------------------------------------ movimientos

/** Lo que suma `smooth` desde 0: cuánto ha mandado en total algo que entra poco a poco. */
const summed = (x: number): number => (x <= 0 ? 0 : x >= 1 ? x - 0.5 : x * x * x * (1 - x / 2))
/** Lo recorrido a los `s` segundos de empezar, yendo a esas velocidades. */
export function covered(speeds: NonNullable<Move["speeds"]>, s: number): number {
  let far = 0
  for (let i = 1; i < speeds.length; i++) {
    const [a, v] = speeds[i - 1], [b, w] = speeds[i], long = b - a
    if (s <= a || !(long > 0)) continue
    const x = Math.min(1, (s - a) / long)
    far += long * (v * x + (w - v) * summed(x))
  }
  return far
}

/** Cuánto lleva hecho un movimiento: `n` veces enteras y `u` de la de ahora. null si no ha empezado. */
export function progress(m: Pick<Move, "start" | "end" | "ease" | "repeat" | "back" | "loop" | "arrive" | "snap" | "speeds">, t: number): { n: number; u: number } | null {
  if (t < m.start) return m.arrive ? { n: 0, u: 1 } : m.snap ? { n: 0, u: 0 } : null
  const long = m.end - m.start, times = m.repeat ?? 1, part = long > 0 ? (t - m.start) / long : 1, over = part >= 1 && (!m.loop || !(long > 0))
  // Con velocidades, lo que lleva hecho de todo el tramo es lo que lleva andado
  const x = (m.speeds && part < 1 ? covered(m.speeds, part * m.speeds.at(-1)![0]) / covered(m.speeds, Infinity) : part) * times
  const n = over ? times - 1 : m.loop ? Math.floor(x) : Math.min(times - 1, Math.floor(x)), f = over ? 1 : x - n, y = m.back ? (f < 0.5 ? 2 * f : 2 - 2 * f) : f, u = pace(m.ease, y)
  return m.arrive ? { n: 0, u: 1 - u } : { n: m.back ? 0 : n, u }
}

/**
 * Cómo está un objeto en un instante: su sitio, y lo que ha cambiado de lo demás por su nombre. `aim`: a dónde mira una cámara o
 * una luz, en el espacio de su padre; va con ella.
 */
export type Now = { t: Vec3; r: Vec3; s: Vec3; aim: Vec3 | null; set: { [what: string]: Value | Pull } }
export const startOf = (o: Obj, aim: Vec3 | null = null): Now => ({ t: o.t, r: o.r, s: o.s, aim, set: {} })

/** Hace un cambio de giro o de tamaño dejando donde estaba un punto de su malla. */
function pinned(now: Now, about: Vec3, change: () => void): void {
  if (!about[0] && !about[1] && !about[2]) return change()
  const spot = v3.add(now.t, qrot(qeuler(now.r), v3.mul(now.s, about)))
  change()
  now.t = v3.sub(spot, qrot(qeuler(now.r), v3.mul(now.s, about)))
}

/** De mirar a un punto a mirar a otro, desde donde esté: barre el ángulo que los separa. */
function swing(eye: Vec3, a: Vec3, b: Vec3, u: number): Vec3 {
  if (u >= 1) return b
  const p = v3.sub(a, eye), q = v3.sub(b, eye), far = v3.len(p) + (v3.len(q) - v3.len(p)) * u, d = v3.norm(p), e = v3.norm(q), cos = v3.dot(d, e)
  let axis = v3.cross(d, e)
  const sin = v3.len(axis)
  // Media vuelta justa: por el lado, no por encima
  if (sin < 1e-9) axis = cos > 0 || Math.hypot(d[0], d[1]) < 1e-9 ? [1, 0, 0] : [0, 0, 1]
  return v3.add(eye, v3.scale(qrot(qaxis(axis, (Math.atan2(sin, cos) / DEG) * u), d), far))
}

/** Una base con `d` por delante y Z (o `high`) lo más arriba posible. */
function ahead(d: Vec3, high?: Vec3): Mat4 {
  const f = v3.norm(d), x = v3.cross(f, high ?? (Math.abs(f[2]) > 0.999999 ? [0, 1, 0] : [0, 0, 1])), right = v3.norm(x), up = v3.cross(right, f)
  return [...right, 0, ...f, 0, ...up, 0, 0, 0, 0, 1]
}
const flip3 = (m: Mat4): Mat4 => [m[0], m[4], m[8], 0, m[1], m[5], m[9], 0, m[2], m[6], m[10], 0, 0, 0, 0, 1]
/**
 * El giro que lleva el eje suyo `front` a mirar hacia `d` (en el espacio de su padre) sin tumbarlo: lo que tuviera de inclinado
 * respecto a su frente lo conserva. De pie es de pie en el mundo (o hacia `high`, en una curva con su propio peralte): `up` es el espacio de su padre. Sin `climb`, no mira hacia arriba
 * ni hacia abajo. null si `d` no dice hacia dónde.
 */
function facing(r: Vec3, front: Vec3, d: Vec3, climb: boolean | undefined, up: Mat4 | null, high?: Vec3): Quat | null {
  const to = up ? m4.dir(up, d) : d, way: Vec3 = climb ? to : [to[0], to[1], 0]
  if (v3.len(way) < 1e-9) return null
  const P: Quat = up ? quatOf(m4.toEuler(rigid(up))) : [0, 0, 0, 1], now = qmul(P, qeuler(r)), turn = m4.mul(ahead(way, high && (up ? m4.dir(m4.normalMatrix(up), high) : high)), flip3(ahead(qrot(now, front))))
  return qnorm(qmul(qconj(P), qmul(quatOf(m4.toEuler(turn)), now)))
}

const walks = new WeakMap<Move, Walk>()
/** El camino de un movimiento, listo para recorrerlo por longitud en el espacio de su padre de ahora. */
export function walkOf(m: Move): Walk {
  let w = walks.get(m)
  if (!w) walks.set(m, (w = walkCurve(m.path!, m.frame)))
  return w
}

const stretches = new WeakMap<Move, number>()
/** Cuánto mide ahora, en el espacio de su padre, un metro del camino como se escribió: `ahead`, `behind` y el relieve van en aquellos. */
export function stretchOf(m: Move): number {
  if (!m.frame) return 1
  let k = stretches.get(m)
  if (k === undefined) stretches.set(m, (k = walkOf(m).length / walkCurve(m.path!).length))
  return k
}

/** Lo que sube el cuerpo por el relieve a los `s` metros. Si al salir no estaba justo a su altura, se le va poco a poco. */
const riseOf = (m: Move, s: number, gone: number): number => reliefLater().heightAt(m.relief!.body, s) - reliefLater().heightAt(m.relief!.body, 0) * (1 - gone)
/** Por dónde va de un camino con relieve en un instante, y a qué altura lleva el cuerpo; en metros del relieve. */
export function climbing(m: Move, t: number): { s: number; lift: number } {
  const x = progress(m, t), far = x ? x.n + x.u : 0, s = (far * walkOf(m).length) / stretchOf(m) - (m.behind ?? 0)
  return { s, lift: riseOf(m, s, Math.min(1, Math.max(0, far))) }
}
/** A qué metros de un camino queda un punto, cuánto a su izquierda y hacia dónde va ahí. `s`: por dónde empezar a buscar. */
export function besideWay(w: Walk, p: Vec3, up: Vec3, s: number): { s: number; left: number; way: Vec3 } {
  let q = w.at(s)
  for (let n = 0; n < 4; n++) {
    const d = v3.dot(v3.sub(p, q.p), q.dir)
    q = w.at((s += d))
    if (Math.abs(d) < 1e-6) break
  }
  return { s, left: v3.dot(v3.sub(p, q.p), v3.norm(v3.cross(up, q.dir))), way: q.dir }
}
/** De pie en el mundo, en el espacio de un padre. */
export const highIn = (P: Mat4 | null): Vec3 => (P ? m4.dir(m4.invert(rigid(P)), [0, 0, 1]) : [0, 0, 1])

/** Lleva un objeto por su camino. `far`: cuánto lleva andado, de 0 a 1 (más, si da varias vueltas). */
function along(now: Now, m: Move, far: number, up: () => Mat4 | null): void {
  const w = walkOf(m), metre = stretchOf(m), s = far * w.length - (m.behind ?? 0) * metre, gone = Math.min(1, Math.max(0, far)), left = m.snap ? 0 : m.arrive ? gone : 1 - gone, p = w.at(s).p
  // Lo que le faltaba para estar en el camino se pierde poco a poco por él
  const off = (): Vec3 => qrot(qeuler(now.r), v3.mul(now.s, m.of!)), here = m.of ? v3.add(now.t, off()) : now.t, put = left ? v3.add(p, v3.scale(v3.sub(here, w.at(m.arrive ? w.length : 0).p), left)) : p
  if (m.front && !m.look) heading(now, m, w, s, metre, far, up)
  if (m.relief?.long) pitched(now, m.relief.body, m.relief.long, s / metre, w.at(s).dir, highIn(up()))
  now.t = m.of ? v3.sub(put, off()) : put
  if (m.relief) now.t = v3.add(now.t, v3.scale(highIn(up()), riseOf(m, s / metre, gone) * metre))
}
/** Inclina un cuerpo de cuatro patas como el suelo que tiene debajo, contando algo más de lo que ocupa: en una escalera no cabecea en cada peldaño. */
function pitched(now: Now, body: Relief["body"], long: number, s: number, way: Vec3, high: Vec3): void {
  const wide = 0.75 * long, up = Math.atan2(reliefLater().heightAt(body, s + wide) - reliefLater().heightAt(body, s - wide), 2 * wide)
  if (Math.abs(up) > 1e-6) now.r = eulerOf(qnorm(qmul(qaxis(v3.norm(v3.cross(high, way)), -up / DEG), qeuler(now.r))))
}
/** Lo gira para que vaya con el frente por delante. */
function heading(now: Now, m: Move, w: Walk, s: number, metre: number, far: number, up: () => Mat4 | null): void {
  const a = (m.ahead ?? 0) * metre, q = facing(now.r, m.front!, a > 0 ? v3.sub(w.at(s + a).p, w.at(s - a).p) : w.at(s).dir, m.climb, up(), m.climb && m.rail ? w.at(s).up : undefined)
  if (!q) return
  // Al salir (o al llegar) pasa de como estaba a mirar hacia delante en el primer trecho
  const run = (m.arrive ? 1 - far : far) * w.length, k = m.snap ? 1 : a > 0 ? smooth(run / (2 * a)) : run > 0 ? 1 : 0
  now.r = eulerOf(k < 1 ? qslerp(qeuler(now.r), q, k) : q)
}

/** Gira una cámara o una luz para que mire a donde dice `aim`. `up`: el espacio de su padre en el mundo, si tiene. */
function face(o: Obj, now: Now, up: Mat4 | null): void {
  const roll = (now.set["camera.roll"] as number | undefined) ?? o.camera?.roll ?? 0
  now.r = up ? m4.toEuler(m4.mul(m4.invert(rigid(up)), m4.rotationEuler(aimEuler(m4.point(up, now.t), m4.point(up, now.aim!), roll)))) : aimEuler(now.t, now.aim!, roll)
}

/** Dónde va una caída a los `s` segundos. */
export function fallAt(f: Fall, s: number): { at: Vec3; turn: Quat } {
  const last = f.t.length - 1
  if (s <= f.t[0]) return { at: f.at[0], turn: f.turn[0] }
  if (s >= f.t[last]) return { at: f.at[last], turn: f.turn[last] }
  let lo = 0, hi = last
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (f.t[m] <= s) lo = m; else hi = m }
  const h = f.t[hi] - f.t[lo], u = (s - f.t[lo]) / h, v = 1 - u, a = f.at[lo], b = f.at[hi], out = f.go[lo][1], into = f.go[hi][0]
  return { at: a.map((x, i) => v * v * (1 + 2 * u) * x + u * v * v * h * out[i] + u * u * (3 - 2 * u) * b[i] - u * u * v * h * into[i]) as Vec3, turn: qslerp(f.turn[lo], f.turn[hi], u) }
}
/** Lo lleva por su caída. `u`: por qué parte de ella va. */
function tumble(now: Now, m: Move, u: number): void {
  const f = m.fall!, { at, turn } = fallAt(f, u * f.t[f.t.length - 1]), F = m.frame, mid = v3.mul(now.s, f.about), from = v3.add(now.t, qrot(qeuler(now.r), mid))
  let q = turn
  if (F) {
    // En otro espacio, el mismo giro visto desde él; en un espejo, al revés
    const k = m4.det3(F) < 0 ? -1 : 1, axis = m4.dir(rigid(F), [turn[0], turn[1], turn[2]])
    q = [axis[0] * k, axis[1] * k, axis[2] * k, turn[3]]
  }
  now.r = eulerOf(qnorm(qmul(q, qeuler(now.r))))
  now.t = v3.sub(v3.add(from, F ? m4.dir(F, at) : at), qrot(qeuler(now.r), mid))
}

/** Lo que hace un movimiento con lo que había. `up`: el espacio de su padre en el mundo. */
function applyMove(o: Obj, now: Now, m: Move, { n, u }: { n: number; u: number }, up: () => Mat4 | null): void {
  const { scale, turn } = m, total = n + u
  if (scale && u) pinned(now, scale.about, () => (now.s = now.s.map((s, i) => s * (1 + (scale.by[i] - 1) * u)) as Vec3))
  if (turn && total) pinned(now, turn.about, () => (now.r = eulerOf(qmul(qeuler(now.r), qaxis(turn.axis, turn.deg * total)))))
  if (m.path) along(now, m, m.arrive ? 1 - u : total, up)
  if (m.fall && u) tumble(now, m, u)
  if (m.by && total) now.t = v3.add(now.t, v3.scale(m.frame ? m4.dir(m.frame, m.by) : m.by, total))
  if (m.to && u) {
    const to = m.frame ? m4.point(m.frame, m.to) : m.to, off: Vec3 | null = m.of ? qrot(qeuler(now.r), v3.mul(now.s, m.of)) : null, end = off ? v3.sub(to, off) : to
    now.t = u === 1 ? end : v3.lerp(now.t, end, u)
  }
  if (m.arc && u > 0 && u < 1) now.t = v3.add(now.t, v3.scale(m.frame ? m4.dir(m.frame, m.arc) : m.arc, 4 * u * (1 - u)))
  if (u && m.set) mixIn(o, now.set, m, u)
}
/** Los valores a los que lleva un movimiento, encima de los que haya. */
function mixIn(o: Animated, set: Now["set"], m: Move, u: number): void {
  for (const what in m.set) {
    const v = mixValue(what, set[what] ?? valueOf(o, what) ?? m.was?.[what], m.set[what], u)
    set[what] = m.whole?.includes(what) ? wholeOf(v) : v
  }
}

/** Un número que va y viene sin repetirse, entre -1 y 1, suave: siempre el mismo para el mismo sitio. */
function waver(x: number, seed: number): number {
  const i = Math.floor(x), f = x - i, slope = (n: number): number => { let h = Math.imul(n ^ Math.imul(seed + 1, 0x27d4eb2f), 0x9e3779b1); h = Math.imul(h ^ (h >>> 15), 0x85ebca6b); h ^= h >>> 13; return ((h >>> 0) / 0xffffffff) * 2 - 1 }
  const u = f * f * f * (f * (f * 6 - 15) + 10), a = slope(i) * f, b = slope(i + 1) * (f - 1)
  return 2 * (a + (b - a) * u)
}
/** Cuánto manda un temblor en un instante. */
export function shaking(m: Move, t: number): number {
  const [a, b] = m.shake!.fade
  return t <= m.start || t >= m.end ? (t === m.start && !a ? 1 : 0) : Math.min(a > 0 ? smooth((t - m.start) / a) : 1, b > 0 && m.end < FOREVER ? smooth((m.end - t) / b) : 1)
}
/** Lo aparta de donde esté lo que toque en ese instante. */
function shaken(o: Animated, now: Pick<Now, "set"> & Partial<Now>, m: Move, t: number): void {
  const s = m.shake!, w = shaking(m, t)
  if (!w) return
  let line = s.seed * 31
  // Por debajo de lo gordo, lo menudo: cada capa, el doble de deprisa y `rough` de grande
  const n = (): number => { const own = line++; let v = 0, k = 1; for (let i = 0; i < (s.rough > 0 ? 3 : 1); i++, k *= s.rough) v += k * waver(t * s.rate * 2 ** i + 7.31 * i, own + 1009 * i); return v * w }
  for (const what of Object.keys(s.by).sort()) {
    const by = s.by[what], many = Array.isArray(by) ? numbersOf(what, by as Value) : null
    if (now.t && what === "t") now.t = v3.add(now.t, many!.map((k) => k * n()) as Vec3)
    else if (now.r && what === "r") now.r = eulerOf(qmul(qeuler(now.r), qeuler(many!.map((k) => k * n()) as Vec3)))
    else if (now.s && what === "s") now.s = now.s.map((x, i) => x * (1 + many![i] * n())) as Vec3
    else {
      const v = now.set[what] ?? valueOf(o, what) ?? m.was?.[what], A = isPull(v) ? null : numbersOf(what, v)
      if (!A) continue
      const out = valueFrom(what, A.map((x, i) => { const y = x + (many ? (many[i] ?? 0) : (by as number)) * n(); return x >= 0 && !SIGNED.test(what) ? Math.max(0, PARTS.test(what) && x <= 1 ? Math.min(1, y) : y) : y }), v as Value)
      now.set[what] = m.whole?.includes(what) ? wholeOf(out) : out
    }
  }
}

/** Cambia de sitio con ella el punto al que mira. */
export function carrying(now: Now, change: () => void): void {
  const { t, r, aim } = now
  change()
  if (aim && now.aim === aim && (now.t !== t || now.r !== r)) now.aim = v3.add(now.t, qrot(qeuler(now.r), qrot(qconj(qeuler(r)), v3.sub(aim, t))))
}

/** De unas claves, las que dicen dónde está algo por un solo eje («t.2», su altura) y las de los demás valores. De las mismas, una vez. */
const shares = new WeakMap<object, { axes: readonly string[]; rest: readonly string[] }>()
function shareOf(tracks: Take["tracks"]): { axes: readonly string[]; rest: readonly string[] } {
  let s = shares.get(tracks)
  if (!s) { const all = Object.keys(tracks).filter((k) => k !== "t" && k !== "r" && k !== "s"); shares.set(tracks, (s = { axes: all.filter(isSeat), rest: all.filter((k) => !isSeat(k)) })) }
  return s
}
/** ¿Dice dónde está, cómo está girado o cuánto mide, entero o por un eje? */
export const isSeat = (what: string): boolean => /^[trs](\.\d)?$/.test(what)
/** ¿Dice una animación algo de eso? */
const seats = (c: Take): boolean => Object.keys(c.tracks).some(isSeat)

/** Lo que dice una animación con nombre en un instante suyo, mezclado con lo que había (`w`: cuánto manda). */
export function applyTake(o: Obj, now: Now, take: Take, t: number, w = 1): void {
  const { tracks, frame, post } = take, { axes, rest } = shareOf(tracks), at = (what: string): Value | Pull | undefined => (tracks[what] ? trackAt(what, tracks[what], take, t) : undefined)
  let p = at("t") as Vec3 | undefined, r = at("r") as Vec3 | undefined, s = at("s") as Vec3 | undefined
  if (axes.length) {
    // Lo que no dice de los otros ejes, como esté ahora (visto desde el espacio en que se hizo)
    const was = frame || post ? m4.decompose(m4.mul(m4.invert(frame ?? m4.identity()), m4.mul(m4.compose(now.t, now.r, now.s), m4.invert(post ?? m4.identity())))) : now
    for (const what of axes) {
      const v = at(what) as number, i = Number(what[2]), put = (l: Vec3): Vec3 => l.with(i, v) as unknown as Vec3
      if (what[0] === "t") p = put(p ?? was.t)
      else if (what[0] === "r") r = put(r ?? was.r)
      else s = put(s ?? was.s)
    }
  }
  if ((frame || post) && (p || r || s)) {
    // Lo que no dice la animación, tal como está ahora pero visto desde el espacio de antes
    const A = frame ?? m4.identity(), B = post ?? m4.identity(), was = m4.decompose(m4.mul(m4.invert(A), m4.mul(m4.compose(now.t, now.r, now.s), m4.invert(B))))
    ;({ t: p, r, s } = m4.decompose(m4.mul(A, m4.mul(m4.compose(p ?? was.t, r ?? was.r, s ?? was.s), B))))
  }
  if (p) now.t = w < 1 ? v3.lerp(now.t, p, w) : p
  if (r) now.r = w < 1 ? eulerOf(qslerp(qeuler(now.r), qeuler(r), w)) : r
  if (s) now.s = w < 1 ? v3.lerp(now.s, s, w) : s
  for (const what of rest) blendIn(o, now.set, take, what, t, w)
}
/** Lo que dice de un valor una animación, mezclado con lo que había. */
function blendIn(o: Animated, set: Now["set"], take: Take, what: string, t: number, w: number): void {
  const v = trackAt(what, take.tracks[what], take, t)
  if (v !== undefined) set[what] = isPull(v) || w >= 1 ? v : mixValue(what, set[what] ?? valueOf(o, what), v, w)
}

const same3 = (a: Vec3, b: Vec3): boolean => a[0] === b[0] && a[1] === b[1] && a[2] === b[2]
/** El objeto (o la escena, con sus valores) tal como está en ese instante; él mismo si nada ha cambiado. */
export function dressed<T extends Animated>(o: T, now: T extends Obj ? Now : Now["set"]): T {
  let out: T = o, set = now as Now["set"]
  if ("kind" in o) {
    const x = now as Now, was = o as Obj
    if (!(same3(x.t, was.t) && same3(x.r, was.r) && same3(x.s, was.s))) out = { ...o, t: x.t, r: x.r, s: x.s }
    set = x.set
  }
  // Lo que se anima de una regla solo le importa a ella
  for (const what in set) { const v = set[what]; if (!isPull(v) && !what.startsWith("motion.")) out = withValue(out, what, v) }
  return out
}

/** Los valores de algo que no está en ningún sitio (un material, la escena) en un instante: lo que hacen sus movimientos y sus claves, por orden. */
export function valuesAt(o: Animated, t: number): Now["set"] {
  const { moves, clips } = o.motion ?? {}, now: Pick<Now, "set"> = { set: {} }, items: (Layer | Move)[] = clips ? layersAt(o, t).filter((l) => clips[l.play.clip]) : []
  if (moves) items.push(...moves)
  if (items.length > 1) items.sort((a, b) => ("play" in a ? a.play.start : a.start) - ("play" in b ? b.play.start : b.start))
  for (const x of items) {
    if ("play" in x) { for (const what in clips![x.play.clip].tracks) blendIn(o, now.set, clips![x.play.clip], what, x.time, x.weight); continue }
    if (x.shake) { shaken(o, now, x, t); continue }
    const at = progress(x, t)
    if (at?.u) mixIn(o, now.set, x, at.u)
  }
  return now.set
}
/** Un material con esos valores y el fotograma que toque de los vídeos que lleve. Su versión sale de lo que vale: dos instantes iguales comparten lo ya horneado, y dos distintos no. */
export function materialAt(m: Material, t: number, set = valuesAt(m, t)): Material {
  let out = footageAt(m, t)
  for (const [what, v] of Object.entries(set)) if (!isPull(v)) out = withValue(out, what, v)
  if (out === m) return m
  // Con lo que ha cambiado basta: lo demás es el material de esa versión. Un vídeo cambia su fotograma, y ahí se mira todo
  const text = JSON.stringify(footageOf(m).length ? [m.rev, out] : [m.rev, set])
  let a = 0x811c9dc5, b = 5381
  for (let i = 0; i < text.length; i++) {
    a = Math.imul(a ^ text.charCodeAt(i), 0x01000193)
    b = (Math.imul(b, 33) + text.charCodeAt(i)) | 0
  }
  return { ...out, rev: -((a >>> 0) * 0x200000 + ((b >>> 0) & 0x1fffff)) }
}

// ------------------------------------------------------------------ la línea de tiempo de un objeto

/** Lo que suena de un objeto: lo que se haya dicho o, si no, su primera animación desde el principio. */
export function playsOf(o: Animated): readonly Play[] {
  if (o.motion?.plays) return o.motion.plays
  const first = Object.entries((o as Obj).rig?.clips ?? {}).find(([, c]) => c.keys.length) ?? Object.entries(o.motion?.clips ?? {}).find(([, c]) => Object.keys(c.tracks).length)
  return first ? [{ clip: first[0], start: 0 }] : []
}

/** Cuánto dura una vuelta de una animación que suena, en segundos de la escena: la de un esqueleto, la de un objeto o las dos. */
export function lengthOf(o: Animated, p: Play): { long: number; loop: boolean } {
  const c = (o as Obj).rig?.clips[p.clip], k = o.motion?.clips?.[p.clip], duration = Math.max(c?.duration ?? 0, k?.duration ?? 0), loop = !!(c?.loop || k?.loop)
  return { long: (duration - (loop ? 0 : (p.from ?? 0))) / (p.speed ?? 1), loop }
}

const smooth = (x: number): number => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x))
/** La que suena debajo de una animación, con la que puede ir al paso, o -1. */
export function leads(o: Animated, plays: readonly Play[], i: number): number {
  for (let j = i - 1; j >= 0; j--) if (!plays[j].bones && plays[j].start < plays[i].start && lengthOf(o, plays[j]).loop) return j
  return -1
}
/** Con cuál va al paso una animación, o -1. */
function led(o: Animated, plays: readonly Play[], i: number): number {
  const { step } = plays[i], j = step ? leads(o, plays, i) : -1
  return j >= 0 && plays[j].clip === step!.on ? j : -1
}
/** Cuántas vueltas lleva dadas una animación que se repite (con decimales, contando por dónde empezó). */
export function lapsOf(o: Animated, plays: readonly Play[], i: number, t: number): number {
  const p = plays[i], { long } = lengthOf(o, p), over = plays.findIndex((q, j) => j > i && t > q.start && led(o, plays, j) === i)
  if (over >= 0) return lapsOf(o, plays, over, t) - plays[over].step!.by
  const under = led(o, plays, i), go = t - p.start
  if (under < 0) return ((p.from ?? 0) / (p.speed ?? 1) + go) / long
  // Cuánto ha mandado en total: lo que lleva sonando, menos lo que le faltó al entrar y, si al irse vuelve la de debajo, al irse
  const back = p.end !== undefined && (plays[under].end === undefined || plays[under].end! > p.end)
  const grown = (long: number, x: number): number => (long > 0 ? long * summed(x / long) : Math.max(0, x)), ruled = (p.weight ?? 1) * (grown(p.fade ?? 0, go) - (back ? grown(p.leave ?? p.fade ?? 0, t - p.end!) : 0))
  return lapsOf(o, plays, under, p.start) + p.step!.by + (go - ruled) / lengthOf(o, plays[under]).long + ruled / long
}

/** Una animación en un instante: por dónde va (sin dar la vuelta) y cuánto manda sobre lo de debajo. */
export type Layer = { readonly play: Play; readonly time: number; readonly weight: number }
/** Lo que suena de un objeto en un instante de la escena, de abajo arriba. */
export function layersAt(o: Animated, t: number): Layer[] {
  const plays = playsOf(o), out: Layer[] = [], steps = plays.some((p) => p.step)
  for (const [i, p] of plays.entries()) {
    if (t < p.start) continue
    const { long, loop } = lengthOf(o, p), fade = p.fade ?? 0, leave = p.leave ?? fade, stop = p.end ?? (loop ? Infinity : p.start + long), hold = p.hold ?? (!p.bones && !(loop && p.end !== undefined))
    let weight = (p.weight ?? 1) * (fade > 0 ? smooth((t - p.start) / fade) : 1), left = 0
    if (t > stop && !hold) {
      // Si otra la releva, sigue debajo hasta que la otra esté del todo: entre las dos no se asoma la pose de partida
      const next = plays.find((q) => q !== p && !q.bones && (q.weight ?? 1) >= 1 && q.start >= p.start && q.start <= stop + 1e-6 && t < q.start + (q.fade ?? 0))
      if (!next) weight *= leave > 0 ? 1 - smooth((t - stop) / leave) : 0
      left = t - stop
    }
    if (weight <= 0) continue
    // Lo que se repite sigue andando mientras se va; lo que no, se queda en su último instante
    out.push({ play: p, time: steps && loop ? lapsOf(o, plays, i, t) * long * (p.speed ?? 1) : (p.from ?? 0) + (Math.min(t, stop) - p.start + (loop ? left : 0)) * (p.speed ?? 1), weight })
  }
  return out
}

/** Por qué ya no lleva a ninguna parte un valor que se anima, o null si se anima de verdad. */
function gone(o: Animated, path: string): string | null {
  const steps = stepsOf(path), [head] = steps, x = o as Obj
  if (steps.length < 2 || /^([trs]|turn)$/.test(head)) return null
  if (head === "source") return !x.source ? "ya no se sabe con qué medidas se hizo" : x.source.edited ? "la malla se ha editado a mano y ya no sale de sus medidas" : null
  if (head === "component") return !x.component ? "ya no es un componente" : Object.hasOwn(x.component.recipe.params, steps[2]) ? null : "su guion ya no usa ese parámetro"
  if (head === "pose") return x.rig?.bones.some((b) => b.name === steps[1]) ? null : "ya no tiene ese hueso"
  if (head === "morphs") return x.morphs && Object.hasOwn(x.morphs.keys, path.slice(7)) ? null : "ya no tiene ese gesto"
  if (readAt(o, steps.slice(0, -1).map(stepOf).join("."))) return null
  return head === "modifiers" ? "ese modificador ya no está" : head === "layers" ? "esa capa ya no está" : head === "motion" ? "esa regla ya no está" : "ya no lo lleva"
}
/** Lo que se le anima a algo y no hace nada, porque aquello que cambiaba ya no está: quién lo hace, qué valores y por qué. */
export function idleIn(o: Animated): { kind: "move" | "clip" | "drive"; name: string; what: string[]; why: string }[] {
  const { moves = [], clips = {}, drives = {} } = o.motion ?? {}, out: { kind: "move" | "clip" | "drive"; name: string; what: string[]; why: string }[] = []
  const see = (kind: "move" | "clip" | "drive", name: string, paths: readonly string[]): void => { const lost = paths.flatMap((p) => { const why = gone(o, p); return why ? [{ p, why }] : [] }); if (lost.length) out.push({ kind, name, what: lost.map((l) => l.p), why: lost[0].why }) }
  for (const m of moves) if (m.set || m.shake) see("move", m.name, [...Object.keys(m.set ?? {}), ...Object.keys(m.shake?.by ?? {})])
  for (const [name, c] of Object.entries(clips)) see("clip", name, Object.keys(c.tracks))
  for (const what of Object.keys(drives)) see("drive", what, [what])
  return out
}

/** Hasta cuándo se mueve algo. Lo que se repite sin fin cuenta una vuelta. */
export function motionEnd(o: Animated): number {
  let end = 0
  // Lo que se coge y no se suelta no alarga la escena, ni lo que tiembla sin parar
  for (const m of o.motion?.moves ?? []) end = Math.max(end, (m.held || m.shake) && m.end >= FOREVER ? m.start : m.end)
  if ("roughness" in o) for (const v of footageOf(o)) end = Math.max(end, footageEnd(v))
  for (const p of playsOf(o)) end = Math.max(end, p.end ?? (p.adds && lengthOf(o, p).loop ? p.start : p.start + lengthOf(o, p).long))
  // Una regla que entra o se va a una hora
  for (const r of o.motion?.rules ?? []) end = Math.max(end, r.start ?? 0, r.end ?? 0)
  return clocked(o.motion?.drives?.time?.text, end)
}
/**
 * Cuándo se acaba lo que dura `end` segundos si su reloj lo lleva una cuenta: a cámara lenta tarda más, y a cámara rápida menos. Si la cuenta mira otra cosa
 * que el segundo que es, o da vueltas sin acabar nunca, se queda como está.
 */
function clocked(text: string | undefined, end: number): number {
  if (!text || !(end > 0) || end >= FOREVER) return end
  try {
    const f = formulaOf(text), none = (): null => null, at = (t: number): number => Number(f.exec({ t, me: "", value: t, of: f, world: none, center: none, bone: none, bend: none, get: () => undefined, mark: none, hear: none }))
    if (f.refs.length || !f.timed) return end
    const step = end / 240, most = Math.min(FOREVER, end * 100)
    let t = 0
    // A pasos cada vez más largos: lo que va cien veces más lento también se encuentra
    for (let h = step; at(t) < end - 1e-9; h *= 1.01) { if (!((t += h) < most)) return end }
    let lo = 0, hi = t
    for (let i = 0; i < 50; i++) { const mid = (lo + hi) / 2; if (at(mid) < end - 1e-9) lo = mid; else hi = mid }
    const done = Math.round(hi * 1e6) / 1e6
    return [0.05, 0.3, 0.8, 1.5].every((q) => at(done * (1 + q)) >= end - 1e-6) ? done : end
  } catch { return end }
}

/** ¿Hace algo en el tiempo? */
export const isMoving = (o: Animated): boolean => !!o.motion && !!(o.motion.moves?.length || o.motion.drives || o.motion.rules?.length) || playsOf(o).length > 0
/** ¿No para nunca, aunque nada suyo empiece ni acabe? Un temblor sin final, una cuenta en la que entra el segundo que es. */
export const isEndless = (o: Animated): boolean => !!o.motion?.moves?.some((m) => m.shake && m.end >= FOREVER) || Object.values(o.motion?.drives ?? {}).some((d) => /\btime\b/.test(d.text)) || !!o.motion?.rules?.some((r) => typeof r.influence === "string" && /\btime\b/.test(r.influence))

/** ¿Se esconde o aparece a mitad de la escena? */
export const blinks = (o: Obj): boolean => !!o.motion?.moves?.some((m) => m.set?.visible !== undefined) || Object.values(o.motion?.clips ?? {}).some((c) => !!c.tracks.visible) || !!o.motion?.drives?.visible

/** El segundo en que acaba lo que no acaba. */
export const FOREVER = 3600

/** Lo que un objeto necesita saber de los demás en ese instante. */
export type Around = {
  /** A dónde mira en el documento (una cámara o una luz), en el espacio de su padre. */
  readonly aim: Vec3 | null
  /** El espacio de su padre en el mundo. */
  up(): Mat4 | null
  /** Dónde cae un sitio, o null si ya no existe aquello a lo que iba pegado. */
  spot(s: Spot): Vec3 | null
  /** Lo que lo ha movido quien lo lleva cogido, en el espacio de su padre. */
  carried(m: Move): Mat4 | null
}
const ALONE: Around = { aim: null, up: () => null, spot: (s) => (isRiding(s) ? null : s), carried: () => null }

/** Un objeto en un instante: su sitio y sus valores. */
export function placeAt(o: Obj, t: number, around: Around = ALONE): Now {
  const now = startOf(o, around.aim), clips = o.motion?.clips, items: (Layer | Move)[] = clips ? layersAt(o, t).filter((l) => clips[l.play.clip]) : [], moves = o.motion?.moves
  if (moves) for (const m of moves) if (m.bone === undefined) items.push(m)
  const when = (x: Layer | Move): number => ("play" in x ? x.play.start : x.start)
  // Casi siempre vienen ya en su orden
  for (let i = 1; i < items.length; i++) if (when(items[i]) < when(items[i - 1])) { items.sort((a, b) => when(a) - when(b)); break }
  // Lo que aparece en un instante no estaba antes
  const first = items.find((x): x is Move => !("play" in x) && x.set?.visible !== undefined)
  if (first?.set!.visible === true && !progress(first, t)) now.set.visible = false
  for (const x of items) {
    if ("play" in x) {
      carrying(now, () => applyTake(o, now, clips![x.play.clip], x.time, x.weight))
      continue
    }
    if (x.held) {
      const by = t > x.start ? around.carried(x) : null
      if (by) carrying(now, () => {
        const { t, r } = m4.decompose(m4.mul(by, m4.compose(now.t, now.r, [1, 1, 1])))
        now.t = t
        now.r = r
      })
      continue
    }
    if (x.shake) {
      carrying(now, () => shaken(o, now, x, t))
      continue
    }
    const at = progress(x, t)
    if (!at) continue
    const eye = !!(o.camera || o.light), was = now.t
    if (eye && x.look !== null && !x.turn && !x.front) applyMove(o, now, x, at, around.up)
    else carrying(now, () => applyMove(o, now, x, at, around.up))
    // Por un camino, a lo que se mira se mira desde que empieza (o en medio segundo, si ya se estaba mirando otra cosa)
    const much = !x.path ? at.u : x.start > 0 && !x.arrive ? smooth((t - x.start) / Math.max(1e-9, Math.min(0.5, x.end - x.start))) : 1
    const seen = x.look && much ? around.spot(x.look) : null, look = seen && (around.up() ? m4.point(m4.invert(around.up()!), seen) : seen)
    if (eye) {
      if (look) now.aim = swing(now.t, now.aim ?? v3.sub(now.t, qrot(qeuler(now.r), [0, 0, 1])), look, much)
      if (now.aim && (look || (x.look !== null && now.t !== was && !x.turn) || x.set?.["camera.roll"] !== undefined)) face(o, now, around.up())
    } else if (look) {
      const from = x.eye ? v3.add(now.t, qrot(qeuler(now.r), v3.mul(now.s, x.eye))) : now.t, to = facing(now.r, x.front ?? [0, -1, 0], v3.sub(look, from), x.climb, around.up())
      if (to) pinned(now, x.eye ?? [0, 0, 0], () => (now.r = eulerOf(much < 1 ? qslerp(qeuler(now.r), to, much) : to)))
    }
  }
  return now
}

// ------------------------------------------------------------------ que el movimiento siga a su objeto

const isRest = (m: Mat4): boolean => m.every((v, i) => Math.abs(v - (i % 5 ? 0 : 1)) < 1e-12)

/** El movimiento de algo que se ha colgado de otro sitio sin moverse: `m` va del espacio de su padre de antes al del de ahora. */
export function rehung(motion: Motion, m: Mat4): Motion {
  if (isRest(m)) return motion
  const framed = <T extends { readonly frame?: Mat4 }>(x: T): T => ({ ...x, frame: x.frame ? m4.mul(m, x.frame) : m })
  return {
    ...motion,
    ...(motion.moves ? { moves: motion.moves.map((x) => (x.by || x.to || x.path || x.fall ? framed(x) : x)) } : {}),
    ...(motion.clips ? { clips: Object.fromEntries(Object.entries(motion.clips).map(([k, c]) => [k, seats(c) ? framed(c) : c])) } : {}),
  }
}

/** Solo lo que gira (o refleja) una matriz. */
export const rigid = (m: Mat4): Mat4 => [...[0, 4, 8].flatMap((k) => [...v3.norm([m[k], m[k + 1], m[k + 2]]), 0]), 0, 0, 0, 1]

/**
 * El movimiento de algo que ahora lleva dentro de su malla la matriz `baked` (y él queda sin girar ni escalar), en un padre cuyo
 * espacio sale del de antes por `left`: hace en el mundo lo mismo que hacía, o su reflejo (`world`: cuál). `lost`: lo que no se
 * puede pasar (estirar en diagonal).
 */
export function rebased(motion: Motion, left: Mat4, baked: Mat4, world?: Mat4): { motion: Motion | undefined; lost: string[] } {
  const lost: string[] = [], R = rigid(baked), flip = m4.det3(left) < 0 ? -1 : 1, hung = rehung(motion, left)
  // Qué eje de ahora era cada uno de los de antes, si siguen siendo los mismos tres
  const axes = [0, 1, 2].map((i) => [0, 1, 2].findIndex((j) => Math.abs(R[j * 4 + i]) > 1 - 1e-9))
  const moves = (hung.moves ?? []).flatMap((m): Move[] => {
    const by = m.scale?.by, even = !by || (by[0] === by[1] && by[1] === by[2])
    if (!even && axes.includes(-1)) return lost.push(m.name), []
    const origin = m4.point(baked, m.of ?? [0, 0, 0]), eye = m4.point(baked, m.eye ?? [0, 0, 0])
    return [{
      ...m,
      ...((m.to || m.path) && v3.len(origin) > 1e-12 ? { of: origin } : {}),
      ...(m.look && v3.len(eye) > 1e-12 ? { eye } : {}),
      ...(m.turn ? { turn: { axis: v3.norm(m4.dir(R, m.turn.axis)), deg: m.turn.deg * flip, about: m4.point(baked, m.turn.about) } } : {}),
      ...(m.scale ? { scale: { by: even ? m.scale.by : (axes.map((j) => m.scale!.by[j]) as Vec3), about: m4.point(baked, m.scale.about) } } : {}),
      ...(m.fall ? { fall: { ...m.fall, about: m4.point(baked, m.fall.about) } } : {}),
      ...(m.front ? { front: v3.norm(m4.dir(R, m.front)) } : {}),
      // En un espejo, lo que pisaba el pie izquierdo lo pisa el derecho
      ...(m.relief && flip < 0 ? { relief: { ...m.relief, left: m.relief.right, right: m.relief.left } } : {}),
      ...(m.look && world && !isRiding(m.look) ? { look: m4.point(world, m.look) } : {}),
    }]
  })
  const post = m4.invert(baked), clips = Object.entries(hung.clips ?? {}).map(([k, c]) => [k, seats(c) ? { ...c, post: c.post ? m4.mul(c.post, post) : post } : c] as const)
  const { moves: _m, clips: _c, ...rest } = hung
  // En un espejo, una cuenta o una regla que habla de sitios del mundo ya no diría lo mismo
  if (world) for (const x of rest.rules ?? []) lost.push(x.name)
  if (world && rest.drives) lost.push(...Object.keys(rest.drives).filter(placing))
  if (world) { delete (rest as { rules?: unknown }).rules; if (rest.drives) { const own = Object.fromEntries(Object.entries(rest.drives).filter(([k]) => !placing(k))); if (Object.keys(own).length) (rest as { drives?: unknown }).drives = own; else delete (rest as { drives?: unknown }).drives } }
  return { motion: moves.length || clips.length || rest.plays?.length || rest.rules?.length || rest.drives ? { ...rest, ...(moves.length ? { moves } : {}), ...(clips.length ? { clips: Object.fromEntries(clips) } : {}) } : undefined, lost }
}

/** Las curvas de la escena por las que va. Si dejan de existir, sigue yendo por donde iba. */
export const railsOf = (motion: Motion | undefined): string[] => (motion?.moves ?? []).flatMap((m) => m.rail ?? [])
/** ¿Es una cuenta del sitio (o del reloj) y no de otro de sus valores? */
export const placing = (what: string): boolean => what === "time" || /^([trs](\.\d)?|turn\.\d)$/.test(what)
/** Los objetos de los que depende un movimiento. `seat`: solo aquellos de los que depende dónde está, y no sus demás valores. */
export function motionRefs(motion: Motion | undefined, seat = false): string[] {
  const out: string[] = []
  const see = (v: Value | undefined) => {
    if (typeof v === "string") out.push(v)
  }
  for (const m of motion?.moves ?? []) {
    see(m.set?.["camera.focus"])
    see(m.held?.on)
    if (isRiding(m.look)) see(m.look.on)
    if (isRiding(m.goal)) see(m.goal.on)
    if (isRiding(m.aim)) see(m.aim.on)
  }
  for (const c of Object.values(motion?.clips ?? {})) for (const v of c.tracks["camera.focus"]?.v ?? []) see(v)
  const count = (text: string): void => { for (const x of formulaOf(text).refs) if (x.of === "object" && x.id) out.push(x.id) }
  for (const [what, d] of Object.entries(motion?.drives ?? {})) if (!seat || placing(what)) count(d.text)
  for (const x of motion?.rules ?? []) if (!seat || x.bone === undefined) out.push(...ruleRefs(x)), ruleTexts(x).forEach(count)
  return out
}
/** Lo que mira o va a un punto de la malla de `id`, que ahora lleva dentro la matriz `baked` (y es `to`, si se ha fundido con otro): el punto sigue siendo el mismo. */
export function respotted(motion: Motion, id: string, baked: Mat4, to = id): Motion {
  const put = (s: Spot | null | undefined): s is Exclude<Spot, Vec3> => isRiding(s) && s.on === id && s.bone === undefined, moved = (s: Exclude<Spot, Vec3>): Spot => ({ ...s, on: to, at: m4.point(baked, s.at) })
  if (!motion.moves?.some((m) => put(m.look) || put(m.goal) || put(m.aim))) return motion
  // La mano que lo coge sigue poniéndose igual: sus direcciones también van en el espacio de esa malla
  const dirs = m4.normalMatrix(baked), turned = (g: Move["grip"]): Move["grip"] => g && { ...g, ...(g.palm ? { palm: v3.norm(m4.dir(dirs, g.palm)) } : {}), ...(g.fingers ? { fingers: v3.norm(m4.dir(baked, g.fingers)) } : {}) }
  return { ...motion, moves: motion.moves.map((m) => ({ ...m, ...(put(m.look) ? { look: moved(m.look) } : {}), ...(put(m.aim) ? { aim: moved(m.aim) } : {}), ...(put(m.goal) ? { goal: moved(m.goal), ...(m.grip ? { grip: turned(m.grip) } : {}) } : {}) })) }
}
/** El mismo movimiento cuando a los huesos del esqueleto `rig` se les cambia el nombre o se quitan (`to` da null). `own`: es el del propio esqueleto. Con lo que se ha perdido. */
export function reboned(motion: Motion, rig: string, own: boolean, to: (bone: string) => string | null): { motion: Motion; lost: string[] } {
  const lost: string[] = [], spot = (s: Spot | null | undefined): Spot | null | undefined => {
    if (!isRiding(s) || s.on !== rig || s.bone === undefined) return s
    const bone = to(s.bone)
    return bone === null ? undefined : { ...s, bone }
  }
  const moves = motion.moves?.flatMap((m): Move[] => {
    const bone = own && m.bone !== undefined ? to(m.bone) : undefined, held = m.held?.on === rig && m.held.bone !== undefined ? to(m.held.bone) : undefined, goal = spot(m.goal), look = spot(m.look), aim = spot(m.aim)
    if (bone === null || held === null || (m.goal && !goal) || (m.look && !look) || (m.aim && !aim)) return lost.push(m.name), []
    // Los dedos que se quedan, con su nombre de ahora
    const curl = own && m.curl ? Object.fromEntries(Object.entries(m.curl).flatMap(([b, q]) => { const now = to(b); return now === null ? [] : [[now, q]] })) : m.curl
    return [{ ...m, ...(bone !== undefined ? { bone } : {}), ...(m.curl ? { curl } : {}), ...(held !== undefined ? { held: { on: rig, bone: held } } : {}), ...(m.goal ? { goal: goal! } : {}), ...(m.look ? { look: look! } : {}), ...(m.aim ? { aim: aim! } : {}) }]
  })
  const plays = own ? motion.plays?.flatMap((p): Play[] => {
    const bones = p.bones?.flatMap((b) => to(b) ?? [])
    return p.bones?.length && !bones!.length ? (lost.push(p.clip), []) : [{ ...p, ...(bones ? { bones } : {}) }]
  }) : motion.plays
  return { motion: { ...motion, ...(moves ? { moves } : {}), ...(plays ? { plays } : {}) }, lost }
}
/** El mismo movimiento con otros nombres de objetos: al copiar o al cambiar de nombre. El mismo si no nombra a ninguno. */
export function remapMotion(motion: Motion, to: (id: string) => string): Motion {
  if ([...motionRefs(motion), ...railsOf(motion)].every((id) => to(id) === id)) return motion
  const text = (t: string): string => renamed(t, (id, of) => (of === "object" ? to(id) : id))
  const name = <T extends Value>(v: T): T => (typeof v === "string" ? (to(v) as T) : v)
  return {
    ...motion,
    ...(motion.moves ? { moves: motion.moves.map((m) => ({
      ...m,
      ...(typeof m.set?.["camera.focus"] === "string" ? { set: { ...m.set, "camera.focus": name(m.set["camera.focus"]) } } : {}),
      ...(m.held ? { held: { ...m.held, on: to(m.held.on) } } : {}),
      ...(m.rail !== undefined ? { rail: to(m.rail) } : {}),
      ...(isRiding(m.look) ? { look: { ...m.look, on: to(m.look.on) } } : {}),
      ...(isRiding(m.goal) ? { goal: { ...m.goal, on: to(m.goal.on) } } : {}),
      ...(isRiding(m.aim) ? { aim: { ...m.aim, on: to(m.aim.on) } } : {}),
    })) } : {}),
    ...(motion.clips ? { clips: Object.fromEntries(Object.entries(motion.clips).map(([k, c]) => [k, c.tracks["camera.focus"] ? { ...c, tracks: { ...c.tracks, "camera.focus": { ...c.tracks["camera.focus"], v: c.tracks["camera.focus"].v.map(name) } } } : c])) } : {}),
    ...(motion.drives ? { drives: Object.fromEntries(Object.entries(motion.drives).map(([k, d]) => [k, { ...d, text: text(d.text) }])) } : {}),
    ...(motion.rules ? { rules: motion.rules.map((x) => remapRule(x, to, text)) } : {}),
  }
}
