// Estar de pie, andar, correr y trotar sin que nadie ponga una clave: salen de las medidas del esqueleto. La velocidad cómoda y la
// zancada, de lo largas que son las piernas (dos cuerpos de distinto tamaño andan igual cuando v²/(g·pierna) es el mismo); los
// pies, de su suela: pisa el talón, rueda y se levanta por la punta; la cadera sube y baja lo que las piernas le dejan. Encima, lo
// que hace un cuerpo para no caerse: la cadera gira con la pierna que avanza, el pecho al revés, y los brazos van con el pecho.
//
// Qué es cada hueso se mira en cómo está hecho, no en cómo se llama: sirve con esqueletos de otros programas.

import { type Mat4, type Vec3, m4, v3 } from "../math/vec.ts"
import { type Obj, type State, neutralMesh } from "../core/doc.ts"
import { skinnedBy } from "./bind.ts"
import { type Bone, type Clip, type Key, type Pose, type Quat, type RigDef, aim, evalPose, moveWorld, qaxis, qmul, qrot, rotateWorld, tall } from "./rig.ts"
import { type Plant, natural, posedOf, settle, solesOf } from "./play.ts"
import { enforce } from "./limits.ts"
import { feetOf } from "./plant.ts"
import { pawGait } from "./paws.ts"
import { type Body, type Leg, type Limb, legsOf, perched, rolled } from "./legs.ts"
import { SHAPES, handOf, palmAt, restsOf, shaped, withCurl } from "./fingers.ts"

export type { Body, Limb } from "./legs.ts"

/** Las partes de un esqueleto de dos o de cuatro patas; null si no es ninguna de las dos cosas. */
export function bodyOf(rig: RigDef): Body | null {
  const bones = rig.bones.filter((b) => !b.apart), by = new Map(bones.map((b) => [b.name, b])), feet = feetOf(rig), size = tall(rig), long = (b: Bone): number => v3.dist(b.head, b.tail)
  if (feet.length !== 2 && feet.length !== 4) return null
  const up = (name: string): string[] => {
    const out: string[] = []
    for (let b = by.get(name); b; b = b.parent === null ? undefined : by.get(b.parent)) out.push(b.name)
    return out
  }
  const shared = (names: string[]): string | undefined => up(names[0]).find((x) => names.every((n) => up(n).includes(x)))
  const mid = feet.reduce((n, f) => n + by.get(f)!.head[0], 0) / feet.length, side = (x: number): number => (Math.abs(x - mid) < 0.02 * size ? 0 : Math.sign(x - mid))
  const legs = feet.map((end): Limb => {
    const low = by.get(end)!.parent!
    return { top: by.get(low)!.parent!, low, end, side: side(by.get(end)!.head[0]) }
  })
  const tops = legs.map((l) => l.top), limbs = new Set(bones.filter((b) => up(b.name).some((x) => tops.includes(x))).map((b) => b.name))
  // La cabeza: la punta más alta (o la más adelantada, con cuatro patas) de las que van por el medio
  // Si hay un hueso que se llama así, es ese: de la cabeza también cuelgan coletas, orejas y pendientes, que no son la punta de nada
  const middle = bones.filter((b) => !limbs.has(b.name) && side(b.tail[0]) === 0), named = middle.find((b) => /^(cabeza|head)$/i.test(b.name)), tips = named ? [named] : middle.filter((b) => !middle.some((c) => c.parent === b.name))
  if (!tips.length) return null
  const head = tips.reduce((a, b) => ((feet.length === 2 ? b.tail[2] > a.tail[2] : b.tail[1] < a.tail[1]) ? b : a)).name, root = shared([...tops, head])
  if (!root) return null
  const trunk = up(head).slice(0, up(head).indexOf(root)).reverse(), onTrunk = new Set([root, ...trunk])
  // Lo que sale del tronco a un lado son brazos: la pareja de huesos seguidos más larga es brazo y antebrazo
  const arms: Limb[] = [], tail: string[] = []
  let chest = legs.length === 4 ? Math.max(...tops.map((t) => trunk.indexOf(by.get(t)!.parent!))) : -1
  for (const b of bones) {
    if (limbs.has(b.name) || onTrunk.has(b.name) || b.parent === null || !onTrunk.has(b.parent) || b.parent === head) continue
    const line = [b]
    for (;;) {
      const kids = bones.filter((c) => c.parent === line[line.length - 1].name)
      if (!kids.length) break
      line.push(kids.reduce((x, y) => (reachOf(bones, y) > reachOf(bones, x) ? y : x)))
    }
    if (side(line[line.length - 1].tail[0]) === 0) {
      if (line.length > tail.length && line[line.length - 1].tail[1] > line[0].head[1]) tail.splice(0, tail.length, ...line.map((x) => x.name))
      continue
    }
    if (legs.length === 4 || line.length < 2) continue
    // Lo que sale de junto a la columna es clavícula, por larga que sea: el brazo empieza en el hombro
    const out = line.findIndex((x) => Math.abs(x.head[0] - mid) > 0.05 * size)
    let best = out > 0 && out + 1 < line.length ? out : 0
    for (let k = best + 1; k + 1 < line.length; k++) if (long(line[k]) + long(line[k + 1]) > long(line[best]) + long(line[best + 1]) + 1e-6) best = k
    if (long(line[best]) + long(line[best + 1]) < 0.12 * size) continue
    arms.push({ top: line[best].name, low: line[best + 1].name, end: line[best + 2]?.name ?? null, side: side(line[best + 1].tail[0]) || 1 })
    chest = Math.max(chest, trunk.indexOf(b.parent))
  }
  // Con dos piernas y brazos más arriba, lo que cuelga de la cadera a los lados son faldones o fundas
  if (legs.length === 2 && arms.some((a) => !up(a.top).slice(1).every((n) => n === root || !onTrunk.has(n)))) for (let i = arms.length - 1; i >= 0; i--) if (up(arms[i].top).slice(1).find((n) => onTrunk.has(n)) === root) arms.splice(i, 1)
  if (chest < 0) chest = Math.max(0, trunk.length - 3)
  return { root, spine: trunk.slice(0, chest + 1), neck: trunk.slice(chest + 1), legs, arms, tail }
}
/** Lo que mide un hueso con lo más largo que cuelga de él. */
const reachOf = (bones: readonly Bone[], b: Bone): number => v3.dist(b.head, b.tail) + Math.max(0, ...bones.filter((c) => c.parent === b.name).map((c) => reachOf(bones, c)))

/** Cuántos grados tiene que separar los brazos quien los lleva caídos para no atravesarse: lo que mida su cuerpo a los lados, de medio brazo para abajo. */
export function armsOut(state: State, rigObj: Obj & { rig: RigDef }, body: Body): number {
  const { bones } = rigObj.rig, size = tall(rigObj.rig), by = new Map(bones.map((b) => [b.name, b])), under = (name: string, top: string): boolean => {
    for (let b = by.get(name); b; b = b.parent === null ? undefined : by.get(b.parent)) if (b.name === top) return true
    return false
  }
  if (!body.arms.length) return 6
  // De qué es cada hueso: de un brazo, del cuerpo (con los muslos) o de lo que no estorba
  const kind = bones.map((b) => (body.arms.some((a) => under(b.name, a.top)) ? "arm" : body.legs.some((l) => under(b.name, l.low)) || body.neck.includes(b.name) ? "" : "trunk"))
  const arms = body.arms.map((a) => {
    const top = by.get(a.top)!, low = by.get(a.low)!, end = a.end === null ? null : by.get(a.end)!, line = [low, ...(end ? [end] : [])]
    return { side: a.side, at: top.head, upper: v3.dist(top.head, top.tail), long: v3.dist(top.head, top.tail) + line.reduce((n, b) => n + v3.dist(b.head, b.tail), 0), line, thick: 0, out: 0 }
  }), trunk: Vec3[] = []
  // La ropa cede: la manga y el costado se aprietan, no apartan el brazo
  for (const o of skinnedBy(state, rigObj.id)) {
    const m = neutralMesh(o), sk = o.skin!
    if (sk.n !== m.nv || o.tags.includes("clothes")) continue
    for (let v = 0; v < m.nv; v++) {
      let most = v * 4
      for (let j = most + 1; j < v * 4 + 4; j++) if (sk.w[j] > sk.w[most]) most = j
      const b = sk.idx[most]
      if (!kind[b]) continue
      const p = m4.point(sk.bind as unknown as Mat4, m.vert(v))
      if (kind[b] === "trunk") trunk.push(p)
      else for (const a of arms) for (const l of a.line) if (l === bones[b]) {
        const u = v3.norm(v3.sub(l.tail, l.head)), d = v3.sub(p, l.head)
        a.thick = Math.min(0.07 * size, Math.max(a.thick, v3.len(v3.sub(d, v3.scale(u, v3.dot(d, u))))))
      }
    }
  }
  for (const p of trunk) for (const a of arms) {
    const down = a.at[2] - p[2]
    if (down > 0.5 * a.upper && down < a.long && Math.abs(p[1] - a.at[1]) < 0.15 * size) a.out = Math.max(a.out, (Math.atan2(a.side * (p[0] - a.at[0]) + a.thick + 0.005 * size, down) * 180) / Math.PI)
  }
  return Math.min(45, Math.max(6, ...arms.map((a) => a.out)))
}

export type Kind = "stand" | "walk" | "run" | "trot" | "turn"
/**
 * Cómo se anda. `speed` y `step` van en el espacio del esqueleto, `lean` son los grados que se echa hacia delante, y lo demás, 1 es
 * lo normal. `out`: grados que se separan los brazos del cuerpo. `metre`: lo que mide en el mundo un metro del esqueleto.
 */
export type Manner = { readonly speed?: number; readonly step?: number; readonly bounce?: number; readonly sway?: number; readonly arms?: number; readonly lift?: number; readonly lean?: number; readonly out?: number; readonly metre?: number; /** Por escalones: más agachado y levantando antes el talón, que la pierna de atrás queda más abajo. */ readonly climbs?: boolean }

const RAD = Math.PI / 180, X: Vec3 = [1, 0, 0], Y: Vec3 = [0, 1, 0], Z: Vec3 = [0, 0, 1]
const wave = (x: number): number => Math.cos(2 * Math.PI * x)
type Table = readonly (readonly [number, number])[]
/** Entre los puntos de una tabla, en línea recta. */
const read = (table: Table, x: number): number => {
  const i = table.findIndex(([t]) => t >= x)
  if (i <= 0) return table[i < 0 ? table.length - 1 : 0][1]
  const [a, v] = table[i - 1], [b, w] = table[i]
  return v + ((w - v) * (x - a)) / (b - a)
}

/**
 * Una manera de andar. Los momentos van en partes de la vuelta de cada pie, que empieza cuando pisa; valen los mismos para todos
 * los pies (al que va media vuelta detrás le tocan los mismos instantes), y así hay pocas claves y ninguna a medias.
 */
type Style = {
  /** Hasta cuándo pisa, y qué parte de lo que recorre pisando queda por delante de la cadera al pisar. */
  readonly duty: number
  readonly lead: number
  /** Grados que levanta la punta del pie (o el talón, si son negativos), y cuánto se estira la pierna mientras pisa. */
  readonly pitch: Table
  readonly stretch: Table
  /** Por el aire: cuándo hay clave, a qué altura va el tobillo (en piernas) y dónde (0 donde se levantó, 1 donde va a pisar). */
  readonly swing: readonly { readonly at: number; readonly up: number; readonly along: number }[]
  /** Pisando: cuándo hay clave. */
  readonly keys: readonly number[]
  /** A cuánto va si no se dice (v² entre la gravedad y la pierna), y cuánto mide el paso: tantas piernas, y tantas más por la raíz de eso. */
  readonly pace: number
  readonly step: readonly [number, number]
  /** Lo que se juntan los pies hacia el medio. */
  readonly narrow: number
  readonly lean: number
  /** Corriendo: lo que sube y baja la cadera desde el medio (en piernas), y cuánto después de la mitad de la pisada está abajo del todo. */
  readonly heave?: number
  readonly late?: number
}
// La de una persona: estos números son los que dejan la cadera, la rodilla y el tobillo más cerca de las curvas que dan los manuales de la marcha, buscados con un pie
// sin dedos que se doblen. Pisa con la rodilla casi recta, cede un poco al cargar, vuelve a
// estirarse, y el pie que se va empuja con la punta y se queda atrás antes de pasar deprisa, con el talón alto
const WALK: Style = {
  duty: 0.6, lead: 0.375, pitch: [[0, 16], [0.1, 0], [0.3, 0], [0.4, -2.4], [0.5, -15], [0.6, -47], [0.7, -57], [0.8, -17], [0.9, 19.5], [1, 16]],
  stretch: [[0, 0.9975], [0.08, 0.992], [0.14, 0.987], [0.25, 0.992], [0.4, 0.9975], [0.5, 0.993], [0.6, 0.952]],
  swing: [{ at: 0.7, up: 0.151, along: 0.153 }, { at: 0.8, up: 0.056, along: 0.512 }, { at: 0.9, up: 0.016, along: 1.02 }], keys: [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6], pace: 0.2, step: [0.36, 0.78], narrow: 0.7, lean: 2,
}
/** Por escaleras: las rodillas no llegan a estirarse, y el talón de atrás se levanta en cuanto el otro pie pisa. */
const CLIMB: Style = {
  duty: 0.6, lead: 0.42, pitch: [[0, 18], [0.1, 0], [0.25, 0], [0.4, -8], [0.5, -26], [0.6, -40], [0.75, -22], [0.9, 9], [1, 18]],
  stretch: [[0, 0.998], [0.1, 0.985], [0.25, 0.995], [0.4, 0.998], [0.5, 0.99], [0.6, 0.96]],
  swing: [{ at: 0.75, up: 0.1, along: 0.46 }, { at: 0.9, up: 0.035, along: 0.9 }], keys: [0, 0.1, 0.25, 0.4, 0.5, 0.6], pace: 0.2, step: [0.36, 0.78], narrow: 0.7, lean: 3,
}
/**
 * La carrera, a cinco velocidades (`v`, entre la raíz de la gravedad por la pierna; en alguien de 1,72, de 2,5 a 7 m/s): cuanto más deprisa, menos rato pisa y más sube
 * la rodilla. También ajustada a la de una persona: hasta dónde llegan la cadera, la rodilla y el tobillo y lo que mide la zancada son de un estudio con 28 corredores
 * (Fukuchi, 2017), menos la última, que es de velocistas. Pisa con la rodilla casi recta, la dobla al cargar, empuja con la punta y se lleva el talón atrás.
 * `n`: lo que queda delante al pisar; la punta del pie al pisar, después, al empujar, al irse y cinco veces por el aire; la pierna en las cinco de pisar; y, por el aire,
 * altura y sitio en cada una; lo que sube la cadera y cuándo.
 */
const PACES: readonly { readonly v: number; readonly duty: number; readonly n: readonly number[] }[] = [
  { v: 0.832, duty: 0.4, n: [0.246, 18.4, 3.2, -9.3, -51, -70.4, -58.3, -64.5, -36.2, 11.1, 0.994, 0.963, 0.948, 0.978, 0.988, 0.258, -0.115, 0.258, 0.092, 0.284, 0.265, 0.13, 0.52, 0.02, 1.117, 0.044, 0.055] },
  { v: 0.965, duty: 0.37, n: [0.24, 18.8, 3.3, -11.5, -53.1, -60.6, -66.4, -66, -45.7, 6.5, 0.996, 0.958, 0.945, 0.97, 0.992, 0.249, 0, 0.313, 0.121, 0.314, 0.314, 0.185, 0.494, 0.016, 1.046, 0.047, 0.065] },
  { v: 1.165, duty: 0.345, n: [0.259, 20.5, 3.4, -11.6, -54, -70, -72.2, -71.5, -52.7, 1.6, 0.994, 0.956, 0.936, 0.967, 0.993, 0.303, -0.014, 0.364, 0.154, 0.366, 0.336, 0.248, 0.487, 0.036, 0.988, 0.045, 0.073] },
  { v: 1.498, duty: 0.3, n: [0.285, 22, 3.4, -10.7, -55.1, -80.7, -78.7, -75.9, -61.8, -8, 0.992, 0.94, 0.952, 0.987, 0.988, 0.385, 0.012, 0.426, 0.221, 0.419, 0.371, 0.34, 0.48, 0.089, 0.877, 0.04, 0.078] },
  { v: 2.33, duty: 0.23, n: [0.317, 25.1, 2.5, -13.6, -62.7, -92, -85.6, -82.1, -75.4, -27.6, 0.991, 0.967, 0.947, 0.973, 0.993, 0.483, 0.117, 0.483, 0.32, 0.491, 0.41, 0.459, 0.469, 0.223, 0.737, 0.03, 0.097] },
]
/** Con las claves a la par: cuando un pie está en una de pisar, al otro le toca una de las del aire. */
const RUNS: readonly { readonly v: number; readonly style: Style }[] = PACES.map(({ v, duty, n }) => {
  const down = [0, 0.243, 0.486, 0.73, 1].map((x) => x * duty), air = down.map((x) => 0.5 + x)
  return { v, style: {
    duty, lead: n[0], pitch: [[0, n[1]], [down[1], n[2]], [down[2], 0], [down[3], n[3]], [duty, n[4]], ...air.map((x, i) => [x, n[5 + i]] as const), [1, n[1]]], stretch: down.map((x, i) => [x, n[10 + i]] as const),
    swing: air.map((at, i) => ({ at, up: n[15 + 2 * i], along: n[16 + 2 * i] })), keys: down, pace: 1, step: [0.27, 0.91], narrow: 0.5, lean: 7, heave: n[25], late: n[26],
  } }
})
const blend = <T>(a: T, b: T, u: number): T => (typeof a === "number" ? a + ((b as number) - a) * u : Array.isArray(a) ? a.map((x, i) => blend(x, (b as unknown[])[i], u)) : Object.fromEntries(Object.entries(a as object).map(([k, x]) => [k, blend(x, (b as { [k: string]: unknown })[k], u)]))) as T
/** Cómo se corre a una velocidad: entre las dos que la rodean. */
function running(v: number): Style {
  const i = RUNS.findIndex((r) => r.v >= v)
  if (i <= 0) return RUNS[i < 0 ? RUNS.length - 1 : 0].style
  const a = RUNS[i - 1], b = RUNS[i]
  return blend(a.style, b.style, (v - a.v) / (b.v - a.v))
}

/** El cuerpo quieto y natural: erguido, con los brazos caídos, los codos un poco doblados y los dedos sueltos. */
export function relaxed(rig: RigDef, body: Body, out: number): Pose {
  let pose: Pose = {}
  for (const a of body.arms) {
    pose = hang(rig, pose, a, 0, out, 11, out - Math.min(0.6 * out, 4))
    const end = rig.bones.find((b) => b.name === a.end), hand = end && handOf(rig, end.name, palmAt(end, a.side))
    if (hand) pose = withCurl(pose, shaped(rig, restsOf(rig), hand, SHAPES.relaxed), 1)
  }
  return pose
}
/** Un brazo que cae: grados hacia delante, grados que se separa del cuerpo, y lo mismo del antebrazo (lo que se dobla el codo). `turn`: lo que ha girado el cuerpo entero, si va con él. */
export function hang(rig: RigDef, pose: Pose, a: Limb, forward: number, out: number, elbow: number, low: number, turn = 0): Pose {
  const c = Math.cos(turn * RAD), s = Math.sin(turn * RAD), fall = (f: number, o: number): Vec3 => { const v = v3.norm([a.side * Math.tan(o * RAD), -Math.sin(f * RAD), -Math.cos(f * RAD)]); return turn ? [v[0] * c - v[1] * s, v[0] * s + v[1] * c, v[2]] : v }
  return enforce(rig.bones, rig.limits, aim(rig.bones, aim(rig.bones, pose, a.top, fall(forward, out)), a.low, fall(forward + elbow, low)), [a.top, a.low]).pose
}

/** Una animación entera, en el sitio y con los pies clavados. `speed`: a cuánto anda, y `step` lo que avanza en cada paso, en el espacio del esqueleto. */
export function makeGait(rig: RigDef, body: Body, kind: Kind, manner: Manner = {}): { clip: Clip; speed: number; step: number; gallops?: boolean } {
  if (kind === "stand") return { clip: standing(rig, body, manner), speed: 0, step: 0 }
  const { bones } = rig, legs = legsOf(rig, body), n = legs.length, runs = kind === "run" || kind === "trot", slow = !runs, plain = manner.climbs ? CLIMB : WALK
  if (n === 4) { const { keys, lap, ...how } = pawGait(rig, body, legs, runs ? "run" : (kind as "walk" | "turn"), manner); return { clip: { duration: lap, loop: true, keys }, ...how } }
  const floor = Math.min(...legs.flatMap((l) => l.sole.map((p) => p[2]))), leg = Math.min(...legs.map((l) => l.top[2])) - floor, G = 9.81 / (manner.metre ?? 1), middle = legs.reduce((s, l) => s + l.ankle[0], 0) / n
  // Lo que se anda por segundo, por paso y por vuelta; en el sitio, el mismo ritmo sin avanzar
  const pace = manner.speed ?? Math.sqrt((runs ? 1 : plain.pace) * G * leg), quick = pace / Math.sqrt(G * leg), style = runs ? running(quick) : plain, { duty } = style, stride = manner.step ?? leg * (style.step[0] + style.step[1] * quick), lap = (2 * stride) / pace, speed = kind === "turn" ? 0 : pace, step = kind === "turn" ? 0 : stride, travel = speed * lap * duty
  const calm = Math.min(1, step / (0.7 * leg)), lift = (manner.lift ?? 1) * (0.35 + 0.65 * calm), sway = (manner.sway ?? 1) * calm, swing = (manner.arms ?? 1) * calm, lean = manner.lean ?? style.lean * calm, out = manner.out ?? 6
  // Quién pisa primero: una y otra
  const from = legs.map((l) => (l.side < 0 ? 0.5 : 0))
  const own = (k: number, t: number): number => { const f = (((t - from[k]) % 1) + 1) % 1; return f > 1 - 1e-6 ? 0 : f }
  // Los pies, algo más juntos que de pie, sin que uno pise al otro
  const wide = legs.map((l) => {
    const apart = Math.abs(l.ankle[0] - middle), half = Math.max(...l.sole.map((p) => l.side * (l.ankle[0] - p[0]))) + 0.008 * tall(rig)
    return middle + l.side * (kind === "turn" ? apart : Math.min(apart, Math.max(half, apart * style.narrow)))
  })
  const stands = (k: number, f: number): Vec3 => {
    const l = legs[k], deg = read(style.pitch, f) * calm
    return [wide[k], l.ankle[1] + (f / duty - style.lead) * travel + rolled(l, deg), floor + perched(l, deg)]
  }
  const foot = (k: number, f: number): Vec3 => {
    if (f <= duty + 1e-6) return stands(k, f)
    const s = style.swing.find((x) => Math.abs(x.at - f) < 1e-6)!, a = stands(k, duty)[1]
    return [wide[k], a + (stands(k, 0)[1] - a) * s.along, legs[k].ankle[2] + s.up * leg * lift]
  }
  const times = [...style.keys, ...style.swing.map((s) => s.at)]
  // La cadera sube y baja una vez por pisada, en una curva suave, y va lo más alta que dejan las piernas que pisan
  const room = times.map((t) => Math.min(...legs.map((l, k) => {
    const f = own(k, t), at = stands(k, Math.min(f, duty))
    return f > duty + 1e-6 ? Infinity : Math.sqrt(Math.max(0, (read(style.stretch, f) * l.reach) ** 2 - (at[1] - l.top[1]) ** 2 - (at[0] - l.top[0]) ** 2)) + at[2] - l.top[2]
  }))), known = room.filter(Number.isFinite)
  const beats = slow ? n : 2, swell = (manner.bounce ?? 1) * calm * leg * (slow ? Math.min(0.03, (Math.max(...known) - Math.min(...known)) / 2 / leg) : (style.heave ?? 0.035)), heave = (t: number): number => -swell * wave(beats * (t - (slow ? 0.05 : duty / 2 + (style.late ?? 0)))), sink = Math.min(0, ...known.map((r) => r - heave(times[room.indexOf(r)])))
  const first = legs[from.indexOf(0)].side || 1, hips = runs ? 7 : 5.5, chest = runs ? 9 : 5, drop = runs ? 3 : 4.4
  // Hacia dónde gira la cadera (con la pierna que avanza) y sobre qué lado carga
  const turnAt = (t: number): number => wave(t) * first, tipAt = (t: number): number => Math.sin(2 * Math.PI * (t - 0.03)) * first, shift = (runs ? 0.008 : 0.024) * leg, hub = bones.find((b) => b.name === body.root)!.head
  // De pie sobre una pierna la rodilla va casi recta, y la cadera sube y baja con ella: la onda que más se parece a lo que piden las piernas que pisan. Al girar y ladearse la pelvis, cada cadera cambia de sitio
  const upright = slow && !manner.climbs ? ride(legs, (k, t) => { const v = qrot(qmul(qaxis(Y, -drop * sway * tipAt(t)), qaxis(Z, -hips * sway * turnAt(t))), v3.sub(legs[k].top, hub)); return [hub[0] + v[0] + tipAt(t) * sway * shift, hub[1] + v[1], hub[2] + v[2]] }, stands, own, style, calm) : null
  // Las clavículas, si las tiene: el hombro va y viene con el brazo
  const collar = body.arms.map((a) => { const up = bones.find((b) => b.name === a.top)?.parent; return up && !body.spine.includes(up) && up !== body.root ? up : null })
  const keys = times.map((t): Key => {
    const turn = turnAt(t), tip = tipAt(t)
    let pose = relaxed(rig, body, out)
    const turnBy = (names: readonly string[], axis: Vec3, deg: number): void => {
      for (const name of names) pose = rotateWorld(evalPose(bones, pose), pose, name, qaxis(axis, deg / names.length))
    }
    pose = moveWorld(evalPose(bones, pose), pose, body.root, [tip * sway * shift, 0, upright ? upright(t, manner.bounce ?? 1) : sink + heave(t)])
    turnBy([body.root], Z, -hips * sway * turn)
    turnBy([body.root], Y, -drop * sway * tip)
    // El pecho, al revés que la cadera; la cabeza, siempre al frente
    // Nada llega a la vez: la espalda se tuerce de abajo arriba, cada trozo un poco después, y al pisar el tronco cabecea lo justo
    body.spine.forEach((name, j) => {
      const late = 0.035 * (j + 1), n = body.spine.length, part = (1 - 0.15 * (n - 1 - 2 * j)) / n || 1, back = wave(t - late) * first, side = Math.sin(2 * Math.PI * (t - 0.03 - 0.5 * late)) * first
      turnBy([name], Y, 1.06 * part * drop * sway * side)
      turnBy([name], Z, part * (hips + chest) * sway * back)
      turnBy([name], X, (lean + 1.1 * calm * wave(2 * t - 0.16)) / n)
    })
    turnBy(body.neck, Z, -0.8 * chest * sway * wave(t - 0.07) * first)
    turnBy(body.neck, X, -lean * 0.75 - 1.9 * calm * wave(2 * t - 0.24))
    turnBy(body.tail, Z, 9 * calm * turn)
    for (const [j, a] of body.arms.entries()) {
      // Cada brazo va al revés que la pierna de su lado, y el codo se dobla más al ir hacia delante. El hombro tira, y el codo y la mano llegan después. Y nadie mueve los dos igual
      const own = runs ? 1 : a.side < 0 ? 1.05 : 0.93, c = wave(t - (runs ? 0 : 0.015)) * first * a.side * own, late = wave(t - (runs ? 0.04 : 0.065)) * first * a.side * own, wrist = wave(t - 0.11) * first * a.side * own
      if (collar[j]) turnBy([collar[j]!], Z, -a.side * 3.2 * swing * c)
      pose = runs ? hang(rig, pose, a, 2 + lean - 34 * c * swing, out + 3, 88 - 12 * c * swing, -7) : hang(rig, pose, a, 1 - 17 * c * swing, out, 15 - 11 * late * swing, out - Math.min(0.6 * out, 4))
      if (a.end && !runs) turnBy([a.end], X, 5 * wrist * swing)
    }
    const feet = legs.map((l, k): Plant => ({ i: l.i, at: foot(k, own(k, t)), q: qmul(qaxis(X, -read(style.pitch, own(k, t)) * calm), l.q), side: l.knee })), pins = legs.filter((_, k) => own(k, t) < duty - 1e-6).map((l) => l.bone)
    return { t: t * lap, ease: "flow", pose: settle(rig, pose, feet).pose, ...(pins.length ? { pins } : {}) }
  })
  return { clip: { duration: lap, loop: true, keys }, speed, step }
}

/** A qué altura va la cadera andando: la onda (dos subidas por vuelta) que deja las rodillas que pisan como las lleva una persona, sin que ninguna pierna tenga que estirarse más de lo que da. */
function ride(legs: readonly Leg[], hip: (k: number, t: number) => Vec3, stands: (k: number, f: number) => Vec3, own: (k: number, t: number) => number, style: Style, calm: number): (t: number, bounce: number) => number {
  const N = 48, want: [number, number][] = [], most: [number, number][] = []
  for (let i = 0; i < N; i++) for (let k = 0; k < legs.length; k++) {
    const t = i / N, f = own(k, t), l = legs[k]
    if (f > style.duty) continue
    const at = stands(k, f), top = hip(k, t), flat = (at[1] - top[1]) ** 2 + (at[0] - top[0]) ** 2, high = (s: number): number => Math.sqrt(Math.max(0, (s * l.reach) ** 2 - flat)) + at[2] - top[2]
    // Al que está a punto de irse no se le hace caso: dobla lo que haga falta
    if (f < 0.52) want.push([t, high(1 - (1 - read(style.stretch, f)) * calm)])
    if (f < 0.55) most.push([t, high(0.9975)])
  }
  const c = (t: number): number => Math.cos(4 * Math.PI * t), s = (t: number): number => Math.sin(4 * Math.PI * t), n = want.length
  // Una media, un coseno y un seno, por mínimos cuadrados
  const M = [0, 1, 2].map((a) => [0, 1, 2].map((b) => want.reduce((x, [t]) => x + [1, c(t), s(t)][a] * [1, c(t), s(t)][b], 0))), v = [0, 1, 2].map((a) => want.reduce((x, [t, h]) => x + h * [1, c(t), s(t)][a], 0)), det = (m: number[][]): number => m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0])
  const d = det(M), [a, b, e] = Math.abs(d) > 1e-9 ? [0, 1, 2].map((j) => det(M.map((r, i) => r.map((x, k) => (k === j ? v[i] : x)))) / d) : [v[0] / n, 0, 0], wave2 = (t: number, k: number): number => a + k * (b * c(t) + e * s(t))
  return (t, bounce) => wave2(t, bounce) + Math.min(0, ...most.map(([x, h]) => h - wave2(x, bounce)))
}

/** De pie, respirando. */
function standing(rig: RigDef, body: Body, manner: Manner): Clip {
  const { bones } = rig, legs = legsOf(rig, body), sway = manner.sway ?? 1, bounce = manner.bounce ?? 1, lean = manner.lean ?? 0, out = manner.out ?? 6, long = 4, leg = Math.min(...legs.map((l) => l.top[2] - l.ankle[2]))
  const feet = legs.map((l): Plant => ({ i: l.i, at: l.ankle, q: l.q, side: l.knee })), keys = [0, 1].map((air): Key => {
    let pose = relaxed(rig, body, out + air * bounce)
    const turnBy = (names: readonly string[], deg: number): void => {
      for (const name of names) pose = rotateWorld(evalPose(bones, pose), pose, name, qaxis(X, deg / names.length))
    }
    // Las rodillas, sin bloquear; al coger aire el pecho sube y los hombros se abren un poco
    pose = moveWorld(evalPose(bones, pose), pose, body.root, [(air ? 1 : -1) * 0.004 * leg * sway, 0, -(0.004 + (air ? 0 : 0.002 * bounce)) * leg])
    turnBy(body.spine, lean + (air ? -1.1 : 0.4) * bounce)
    turnBy(body.neck, -lean * 0.75 + (air ? 0.8 : -0.3) * bounce)
    return { t: air * 0.4 * long, ease: "flow", pose: settle(rig, pose, feet).pose, pins: legs.map((l) => l.bone) }
  })
  return { duration: long, loop: true, keys }
}
