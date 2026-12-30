// Esqueletos: huesos, poses y animación por poses clave. Todo son datos y funciones puras (sin estado).
//
// Un hueso se define en reposo por dos puntos, `head` (donde gira) y `tail` (hacia donde apunta), en el espacio del
// esqueleto. Una POSE guarda, por hueso, un giro local (cuaternión), un desplazamiento y una escala. Nadie escribe
// esos giros a mano: las operaciones los calculan desde intenciones que una IA sí sabe dar («que apunte hacia aquí»,
// «gíralo 30° alrededor del eje X del mundo», «que la mano llegue a este punto»).
//
// Marco de un hueso: su eje Y va de head a tail (como en Blender); X y Z, perpendiculares.
// Composición: mundo_i = mundo_padre · reposoLocal_i · poseLocal_i. La matriz de piel de un hueso lleva un punto
// del reposo a donde está con la pose: piel_i = mundo_i · reposo_i⁻¹.

import type { Midways } from "./midway.ts"
import { bentCorners, bentPoints, transformer } from "./skinning.ts"
import type { Slopes } from "./slopes.ts"
import { hypot } from "../math/vec.ts"
import type { Vec3 } from "../math/vec.ts"
import { list } from "../core/shared.ts"
import { room, scratch, share, still } from "../side/pool.ts"
import { type Bones, LOT, pulledReach } from "./pull.ts"

import type { Limits } from "./limits.ts"

export type Quat = [number, number, number, number] // x, y, z, w

export type Bone = {
  readonly name: string
  readonly parent: string | null
  /** Reposo, en el espacio del esqueleto. */
  readonly head: Vec3
  readonly tail: Vec3
  /** Cómo se llama en el archivo del que vino. Con ese nombre se vuelve a exportar. */
  readonly source?: string
  /** Lo que lleva no se dobla (un cráneo): al deducir los pesos, lo que no sea el grosor de sus vecinos es todo suyo. */
  readonly rigid?: boolean
  /** No tira de la piel que se vincula sola: solo lleva lo que se le ponga a él (un ojo, un párpado). */
  readonly apart?: boolean
}

/** Lo que una pose cambia de un hueso respecto al reposo. Lo que falta vale: sin giro, sin moverse, escala 1. */
export type BonePose = { readonly q?: Quat; readonly t?: Vec3; readonly s?: number }
export type Pose = { readonly [bone: string]: BonePose }

/** flow pasa por la clave sin pararse (y se para solo donde el movimiento da la vuelta); smooth se para en todas. */
export type Ease = "flow" | "smooth" | "linear" | "step"
/**
 * `morphs`: los pesos de las formas clave de cada malla en ese instante (lo que no se dice, a 0). `pins`: los huesos que se
 * quedan apoyados desde esta clave hasta la siguiente (el pie que pisa).
 */
export type Key = { readonly t: number; readonly ease: Ease; readonly pose: Pose; readonly pins?: readonly string[]; readonly morphs?: { readonly [mesh: string]: { readonly [name: string]: number } } }
export type Clip = {
  readonly duration: number
  readonly loop: boolean
  readonly keys: readonly Key[]
  /** La hizo una orden que la necesitaba (andar, girarse), no la ha pedido nadie. */
  readonly spare?: true
}

export type RigDef = {
  /** Huesos en orden: cada padre va antes que sus hijos. */
  readonly bones: readonly Bone[]
  /** Pose actual. */
  readonly pose: Pose
  /** Poses guardadas con nombre. */
  readonly poses: { readonly [name: string]: Pose }
  /** Hasta dónde gira cada hueso. Sin él, gira libre. */
  readonly limits?: Limits
  /** Por dónde apoya cada pie: los puntos más bajos de su suela, del talón a la punta, en reposo. Se miden solos al clavarlo. */
  readonly soles?: { readonly [bone: string]: readonly Vec3[] }
  /** Animaciones: poses clave en el tiempo. */
  readonly clips: { readonly [name: string]: Clip }
}

/** La altura del esqueleto en reposo: de ella salen las medidas que no se dan. */
export const tall = (rig: Pick<RigDef, "bones">): number => {
  const z = rig.bones.flatMap((b) => [b.head[2], b.tail[2]])
  return Math.max(...z) - Math.min(...z)
}

/** Vínculo de una malla con un esqueleto: qué huesos mueven cada vértice y cuánto. */
export type Skin = {
  readonly rig: string
  /** auto: pesos sacados de la forma; rigid: todo a un hueso; own: los que traía de otro programa, que se conservan. */
  readonly mode: "auto" | "rigid" | "own"
  /** Nº de vértices de la malla evaluada para la que se calcularon los pesos. */
  readonly n: number
  /** 4 huesos (índices) y 4 pesos por vértice. */
  readonly idx: Uint16Array
  readonly w: Float32Array
  /** Matriz local de la malla → espacio del esqueleto, tal como estaban al vincular. */
  readonly bind: readonly number[]
  /** Vínculo rígido: el hueso que mueve toda la malla. */
  readonly bone?: string
  /** Se dobla sin perder carne (rig/midway.ts): cuántos huesos tenía el esqueleto al vincular. Sin él, mezcla sencilla. */
  readonly full?: number
  /** Los centros de giro de la piel que lleva debajo: una prenda gira alrededor de los mismos. */
  readonly mid?: Midways
  /** Pasadas de suavizado de los pesos automáticos (2 si falta). */
  readonly smooth?: number
  /** Los huesos (con lo que cuelga de ellos) que no tiran de esta malla: la coleta, de la cabeza. */
  readonly without?: readonly string[]
  /** Firma de los huesos con los que se calcularon los pesos: si cambia, hay que volver a vincular. */
  readonly key?: string
  /** Firma de la forma con la que se calcularon: con un corte vivo, los mismos vértices en número pueden ser otros. No se guarda. */
  readonly shape?: string
  /** Matrices de piel de la pose actual (16 por hueso, espacio del esqueleto). Sin ellas, la malla está en reposo. */
  readonly mats?: Float32Array
}
/** ¿Tiene los pesos por calcular? Los de lo que se vuelve a vincular esperan a que alguien los mire (rig/bind.ts): copiar, contar o compartir la piel no es mirarlos. */
export const weightsWait = (sk: Skin): boolean => !!Object.getOwnPropertyDescriptor(sk, "w")?.get
/** El mismo vínculo con otras cosas cambiadas, sin despertar sus pesos si aún no se han calculado. */
export function reskin(sk: Skin, change: Partial<Skin>, drop?: "mats"): Skin {
  const all = Object.getOwnPropertyDescriptors(sk) as Record<string, PropertyDescriptor>
  if (drop) delete all[drop]
  return Object.assign(Object.defineProperties({}, all), change) as Skin
}

// ------------------------------------------------------------------ cuaterniones

export const QI: Quat = [0, 0, 0, 1]
export const qmul = (a: Quat, b: Quat): Quat => [
  a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
  a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
  a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
  a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
]
export const qconj = (q: Quat): Quat => [-q[0], -q[1], -q[2], q[3]]
export const qnorm = (q: Quat): Quat => {
  const l = Math.sqrt(q[0] * q[0] + q[1] * q[1] + q[2] * q[2] + q[3] * q[3]) || 1
  return [q[0] / l, q[1] / l, q[2] / l, q[3] / l]
}
/** Gira un vector con un cuaternión unitario. */
export function qrot(q: Quat, v: Vec3): Vec3 {
  const x = q[0], y = q[1], z = q[2], w = q[3]
  const tx = 2 * (y * v[2] - z * v[1]), ty = 2 * (z * v[0] - x * v[2]), tz = 2 * (x * v[1] - y * v[0])
  return [v[0] + w * tx + (y * tz - z * ty), v[1] + w * ty + (z * tx - x * tz), v[2] + w * tz + (x * ty - y * tx)]
}
export function qaxis(axis: Vec3, degrees: number): Quat {
  const l = hypot(axis[0], axis[1], axis[2]) || 1
  const h = (degrees * Math.PI) / 360, s = Math.sin(h) / l
  return [axis[0] * s, axis[1] * s, axis[2] * s, Math.cos(h)]
}
/** Giro de Euler XYZ en grados alrededor de los ejes FIJOS (X, luego Y, luego Z), como object.transform. */
export const qeuler = (r: Vec3): Quat => qmul(qaxis([0, 0, 1], r[2]), qmul(qaxis([0, 1, 0], r[1]), qaxis([1, 0, 0], r[0])))
/** El giro más corto que lleva la dirección a hasta la dirección b. */
export function qbetween(a: Vec3, b: Vec3): Quat {
  const la = hypot(a[0], a[1], a[2]) || 1, lb = hypot(b[0], b[1], b[2]) || 1
  const ax = a[0] / la, ay = a[1] / la, az = a[2] / la, bx = b[0] / lb, by = b[1] / lb, bz = b[2] / lb
  const d = ax * bx + ay * by + az * bz
  if (d < -0.999999) {
    // Opuestas: media vuelta alrededor de cualquier eje perpendicular
    const p: Vec3 = Math.abs(ax) < 0.9 ? [1, 0, 0] : [0, 1, 0]
    return qnorm([ay * p[2] - az * p[1], az * p[0] - ax * p[2], ax * p[1] - ay * p[0], 0])
  }
  return qnorm([ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx, 1 + d])
}
export function qslerp(a: Quat, b: Quat, u: number): Quat {
  let d = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3]
  let bb = b
  if (d < 0) {
    d = -d
    bb = [-b[0], -b[1], -b[2], -b[3]]
  }
  if (d > 0.9995) return qnorm([a[0] + (bb[0] - a[0]) * u, a[1] + (bb[1] - a[1]) * u, a[2] + (bb[2] - a[2]) * u, a[3] + (bb[3] - a[3]) * u])
  const th = Math.acos(d), s = Math.sin(th)
  const ka = Math.sin((1 - u) * th) / s, kb = Math.sin(u * th) / s
  return [a[0] * ka + bb[0] * kb, a[1] * ka + bb[1] * kb, a[2] * ka + bb[2] * kb, a[3] * ka + bb[3] * kb]
}
/** Cuaternión de una base ortonormal (ejes X, Y, Z como columnas). */
export function qfromAxes(x: Vec3, y: Vec3, z: Vec3): Quat {
  const m00 = x[0], m11 = y[1], m22 = z[2], tr = m00 + m11 + m22
  if (tr > 0) {
    const s = Math.sqrt(tr + 1) * 2
    return qnorm([(y[2] - z[1]) / s, (z[0] - x[2]) / s, (x[1] - y[0]) / s, s / 4])
  }
  if (m00 > m11 && m00 > m22) {
    const s = Math.sqrt(1 + m00 - m11 - m22) * 2
    return qnorm([s / 4, (y[0] + x[1]) / s, (z[0] + x[2]) / s, (y[2] - z[1]) / s])
  }
  if (m11 > m22) {
    const s = Math.sqrt(1 + m11 - m00 - m22) * 2
    return qnorm([(y[0] + x[1]) / s, s / 4, (z[1] + y[2]) / s, (z[0] - x[2]) / s])
  }
  const s = Math.sqrt(1 + m22 - m00 - m11) * 2
  return qnorm([(z[0] + x[2]) / s, (z[1] + y[2]) / s, s / 4, (x[1] - y[0]) / s])
}

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
const mul = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s]
const len = (a: Vec3): number => hypot(a[0], a[1], a[2])

// ------------------------------------------------------------------ reposo y pose

/** Marco de reposo de un hueso: su eje Y va de head a tail; Z queda lo más arriba posible. */
export function restQuat(b: Bone): Quat {
  let y = sub(b.tail, b.head)
  const l = len(y)
  y = l > 1e-12 ? mul(y, 1 / l) : [0, 1, 0]
  // Si el hueso es casi vertical, «arriba» no sirve de referencia: se usa el frente (−Y)
  const up: Vec3 = Math.abs(y[2]) > 0.999 ? [0, -1, 0] : [0, 0, 1]
  let x: Vec3 = [y[1] * up[2] - y[2] * up[1], y[2] * up[0] - y[0] * up[2], y[0] * up[1] - y[1] * up[0]]
  x = mul(x, 1 / (len(x) || 1))
  const z: Vec3 = [x[1] * y[2] - x[2] * y[1], x[2] * y[0] - x[0] * y[2], x[0] * y[1] - x[1] * y[0]]
  return qfromAxes(x, y, z)
}

/** Lo que se sabe de cada hueso una vez evaluada una pose (todo en el espacio del esqueleto). */
export type Posed = {
  bones: readonly Bone[]
  index: Map<string, number>
  rest: Quat[]
  /** Marco del hueso antes de su propio giro (lo que le da su padre): sirve para convertir giros del mundo a locales. */
  frame: Quat[]
  /** Escala que le llega del padre. */
  frameScale: number[]
  /** Orientación, origen (head) y escala con la pose. */
  q: Quat[]
  head: Vec3[]
  scale: number[]
  tail: Vec3[]
}

/** Lo de los huesos en reposo que hace falta para cualquier pose: se calcula una vez para cada lista de huesos. */
type Rest = { readonly index: Map<string, number>; readonly q: Quat[]; readonly up: readonly number[]; /** Del marco de su padre al suyo, y su cabeza vista desde el padre. */ readonly turn: readonly Quat[]; readonly at: readonly Vec3[]; readonly long: readonly Vec3[] }
const rests = new WeakMap<readonly Bone[], Rest>()
function restOf(bones: readonly Bone[]): Rest {
  let r = rests.get(bones)
  if (r) return r
  const index = new Map(bones.map((b, i) => [b.name, i])), q = bones.map(restQuat), up = bones.map((b) => (b.parent === null ? -1 : (index.get(b.parent) ?? -1)))
  rests.set(bones, (r = {
    index, q, up, turn: bones.map((_, i) => (up[i] < 0 ? q[i] : qmul(qconj(q[up[i]]), q[i]))),
    at: bones.map((b, i) => (up[i] < 0 ? b.head : qrot(qconj(q[up[i]]), sub(b.head, bones[up[i]].head)))), long: bones.map((b) => [0, len(sub(b.tail, b.head)), 0]),
  }))
  return r
}

export function evalPose(bones: readonly Bone[], pose: Pose): Posed {
  const n = bones.length, { index, q: rest, up, turn, at, long } = restOf(bones)
  const out: Posed = { bones, index, rest, frame: new Array(n), frameScale: new Array(n), q: new Array(n), head: new Array(n), scale: new Array(n), tail: new Array(n) }
  // Es la cuenta que más se repite al mover a alguien: va escrita entera (qmul, qrot, add y mul), sin crear nada por el camino
  for (let i = 0; i < n; i++) {
    const p = pose[bones[i].name], pi = up[i], fs = pi < 0 ? 1 : out.scale[pi], u = at[i]
    let fq = rest[i], ox = u[0], oy = u[1], oz = u[2]
    if (pi >= 0) {
      const q = out.q[pi], t = turn[i], x = q[0], y = q[1], z = q[2], w = q[3], h = out.head[pi], tx = 2 * (y * u[2] - z * u[1]), ty = 2 * (z * u[0] - x * u[2]), tz = 2 * (x * u[1] - y * u[0])
      fq = [w * t[0] + x * t[3] + y * t[2] - z * t[1], w * t[1] - x * t[2] + y * t[3] + z * t[0], w * t[2] + x * t[1] - y * t[0] + z * t[3], w * t[3] - x * t[0] - y * t[1] - z * t[2]]
      ox = h[0] + (u[0] + w * tx + (y * tz - z * ty)) * fs
      oy = h[1] + (u[1] + w * ty + (z * tx - x * tz)) * fs
      oz = h[2] + (u[2] + w * tz + (x * ty - y * tx)) * fs
    }
    const q = p?.q ? qnorm(qmul(fq, p.q)) : fq, s = fs * (p?.s ?? 1), l = long[i][1], x = q[0], y = q[1], z = q[2], w = q[3]
    if (p?.t) { const m = qrot(fq, p.t); (ox += m[0] * fs), (oy += m[1] * fs), (oz += m[2] * fs) }
    // El largo va por el eje Y del hueso
    const tx = 2 * -(z * l), tz = 2 * (x * l)
    out.frame[i] = fq
    out.frameScale[i] = fs
    out.q[i] = q
    out.head[i] = [ox, oy, oz]
    out.scale[i] = s
    out.tail[i] = [ox + (w * tx + y * tz) * s, oy + (l + (z * tx - x * tz)) * s, oz + (w * tz - y * tx) * s]
  }
  return out
}

/** Matrices de piel (16 números por hueso, por columnas): llevan un punto del reposo a su sitio con la pose. */
export function skinMatrices(bones: readonly Bone[], pose: Pose, posed = evalPose(bones, pose)): Float32Array {
  const out = new Float32Array(bones.length * 16)
  for (let i = 0; i < bones.length; i++) {
    const q = qmul(posed.q[i], qconj(posed.rest[i])), s = posed.scale[i]
    const x = mul(qrot(q, [1, 0, 0]), s), y = mul(qrot(q, [0, 1, 0]), s), z = mul(qrot(q, [0, 0, 1]), s)
    const h = bones[i].head
    const o = i * 16
    out.set([x[0], x[1], x[2], 0, y[0], y[1], y[2], 0, z[0], z[1], z[2], 0,
      posed.head[i][0] - (x[0] * h[0] + y[0] * h[1] + z[0] * h[2]),
      posed.head[i][1] - (x[1] * h[0] + y[1] * h[1] + z[1] * h[2]),
      posed.head[i][2] - (x[2] * h[0] + y[2] * h[1] + z[2] * h[2]), 1], o)
  }
  return out
}

/** Añade a la pose de un hueso un giro dado en ejes del MUNDO (del esqueleto), alrededor de su cabeza. */
export function rotateWorld(posed: Posed, pose: Pose, bone: string, d: Quat): Pose {
  const i = posed.index.get(bone)!
  const f = posed.frame[i]
  const cur = pose[bone]?.q ?? QI
  return { ...pose, [bone]: { ...pose[bone], q: qnorm(qmul(qconj(f), qmul(d, qmul(f, cur)))) } }
}

/** Desplaza un hueso (y lo que cuelga de él) en ejes del mundo. */
export function moveWorld(posed: Posed, pose: Pose, bone: string, delta: Vec3): Pose {
  const i = posed.index.get(bone)!
  const local = mul(qrot(qconj(posed.frame[i]), delta), 1 / (posed.frameScale[i] || 1))
  const cur = pose[bone]?.t ?? [0, 0, 0]
  return { ...pose, [bone]: { ...pose[bone], t: add(cur, local) } }
}

/** Gira un hueso sobre su propio eje. */
export function twist(pose: Pose, bone: string, degrees: number): Pose {
  return { ...pose, [bone]: { ...pose[bone], q: qnorm(qmul(pose[bone]?.q ?? QI, qaxis([0, 1, 0], degrees))) } }
}

/** Hace que un hueso apunte en una dirección del mundo, con el giro más corto desde donde está. */
export function aim(bones: readonly Bone[], pose: Pose, bone: string, direction: Vec3): Pose {
  const posed = evalPose(bones, pose)
  const i = posed.index.get(bone)!
  return rotateWorld(posed, pose, bone, qbetween(sub(posed.tail[i], posed.head[i]), direction))
}

/** Hacia dónde se dobla la articulación `b` de una cadena que iba hacia `c` y ahora va hacia `u`. Nada si estaba recta. */
export function kept(b: Vec3, c: Vec3, u: Vec3): Vec3 {
  const l = len(c), w = mul(c, 1 / (l || 1)), off = sub(b, mul(w, b[0] * w[0] + b[1] * w[1] + b[2] * w[2]))
  return l > 1e-9 && len(off) > 1e-3 * len(b) ? qrot(qbetween(w, u), off) : [0, 0, 0]
}

/**
 * Cinemática inversa: gira `chain` huesos (el indicado y sus antepasados) para que la punta del hueso llegue a
 * `target`. Con `pole`, la articulación intermedia (codo, rodilla) se orienta hacia ese punto.
 * `end`: la punta es la de otro hueso que va detrás, rígido con él (la mano, girando brazo y antebrazo).
 * Devuelve la pose y a qué distancia quedó la punta (0 si llega).
 */
export function reach(bones: readonly Bone[], pose: Pose, bone: string, target: Vec3, chain: number, pole?: Vec3, end = bone): { pose: Pose; distance: number } {
  const index = new Map(bones.map((b, i) => [b.name, i]))
  const names: string[] = []
  let cur: string | null = bone
  while (cur !== null && names.length < chain) {
    names.push(cur)
    cur = bones[index.get(cur)!].parent
  }
  const tip = index.get(bone)!, tail = index.get(end)!
  let p = pose
  let posed = evalPose(bones, p)
  if (names.length === 2) {
    // Dos huesos (brazo y antebrazo, muslo y pierna): solución exacta por el triángulo de lados a, b y d
    const base = index.get(names[1])!
    const A = posed.head[base], B = posed.head[tip], C = posed.tail[tail]
    const a = len(sub(B, A)), b = len(sub(C, B)), AT = sub(target, A), d = len(AT)
    if (a > 1e-9 && b > 1e-9 && d > 1e-9) {
      const u = mul(AT, 1 / d)
      const flat = (v: Vec3): Vec3 => {
        const k = v[0] * u[0] + v[1] * u[1] + v[2] * u[2]
        return [v[0] - u[0] * k, v[1] - u[1] * k, v[2] - u[2] * k]
      }
      // Hacia dónde se dobla: el polo o, sin él, hacia el mismo lado que ya se doblaba, visto desde el brazo (o la pierna) y no
      // desde el sitio al que va: una rodilla casi recta no se da la vuelta porque el pie se adelante
      let side = pole ? flat(sub(pole, A)) : kept(sub(B, A), sub(C, A), u)
      if (len(side) < 1e-6) side = flat(sub(B, A))
      if (len(side) < 1e-6) side = flat(Math.abs(u[2]) < 0.9 ? [0, 0, 1] : [0, -1, 0])
      side = mul(side, 1 / len(side))
      const dc = Math.min(a + b, Math.max(Math.abs(a - b), d))
      const cosA = Math.min(1, Math.max(-1, (a * a + dc * dc - b * b) / (2 * a * dc)))
      const sinA = Math.sqrt(Math.max(0, 1 - cosA * cosA))
      const joint = add(A, add(mul(u, a * cosA), mul(side, a * sinA)))
      p = rotateWorld(posed, p, names[1], qbetween(sub(B, A), sub(joint, A)))
      posed = evalPose(bones, p)
      p = rotateWorld(posed, p, names[0], qbetween(sub(posed.tail[tail], posed.head[tip]), sub(target, posed.head[tip])))
      posed = evalPose(bones, p)
      return { pose: p, distance: len(sub(posed.tail[tail], target)) }
    }
  }
  // Descenso cíclico: cada hueso, de la punta a la base, gira para acercar la punta al objetivo
  for (let it = 0; it < 400; it++) {
    for (const name of names) {
      const i = index.get(name)!
      const toTip = sub(posed.tail[tail], posed.head[i]), toTarget = sub(target, posed.head[i])
      if (len(toTip) < 1e-9 || len(toTarget) < 1e-9) continue
      p = rotateWorld(posed, p, name, qbetween(toTip, toTarget))
      posed = evalPose(bones, p)
    }
    if (len(sub(posed.tail[tail], target)) < 1e-6) break
  }
  if (pole && names.length >= 2) {
    // Giro alrededor del eje base → punta: no mueve la punta y lleva la articulación intermedia hacia el polo
    const base = index.get(names[names.length - 1])!, mid = index.get(names[names.length - 2])!
    const origin = posed.head[base]
    const axis = sub(posed.tail[tail], origin)
    const al = len(axis)
    if (al > 1e-9) {
      const a = mul(axis, 1 / al)
      const flat = (v: Vec3): Vec3 => {
        const d = v[0] * a[0] + v[1] * a[1] + v[2] * a[2]
        return [v[0] - a[0] * d, v[1] - a[1] * d, v[2] - a[2] * d]
      }
      const from = flat(sub(posed.head[mid], origin)), to = flat(sub(pole, origin))
      if (len(from) > 1e-6 && len(to) > 1e-6) {
        const cross: Vec3 = [from[1] * to[2] - from[2] * to[1], from[2] * to[0] - from[0] * to[2], from[0] * to[1] - from[1] * to[0]]
        const angle = Math.atan2(cross[0] * a[0] + cross[1] * a[1] + cross[2] * a[2], from[0] * to[0] + from[1] * to[1] + from[2] * to[2])
        p = rotateWorld(posed, p, names[names.length - 1], qaxis(a, (angle * 180) / Math.PI))
        posed = evalPose(bones, p)
      }
    }
  }
  const distance = len(sub(posed.tail[tail], target))
  if (names.length > 2 && distance > 1e-9) {
    // El descenso cíclico se acerca deprisa pero remata despacio: los dos últimos huesos cierran exacto
    const last = reach(bones, p, bone, target, 2, undefined, end)
    if (last.distance < distance) return last
  }
  return { pose: p, distance }
}

// ------------------------------------------------------------------ animación

export const blendBone = (a: BonePose | undefined, b: BonePose | undefined, u: number): BonePose => {
  const out: { q?: Quat; t?: Vec3; s?: number } = {}
  if (a?.q || b?.q) out.q = qslerp(a?.q ?? QI, b?.q ?? QI, u)
  if (a?.t || b?.t) {
    const ta = a?.t ?? [0, 0, 0], tb = b?.t ?? [0, 0, 0]
    out.t = [ta[0] + (tb[0] - ta[0]) * u, ta[1] + (tb[1] - ta[1]) * u, ta[2] + (tb[2] - ta[2]) * u]
  }
  if (a?.s !== undefined || b?.s !== undefined) out.s = (a?.s ?? 1) + ((b?.s ?? 1) - (a?.s ?? 1)) * u
  return out
}

/** Mezcla dos poses: 0 = la primera, 1 = la segunda. */
export function blendPoses(a: Pose, b: Pose, u: number): Pose {
  const out: { [bone: string]: BonePose } = {}
  for (const name of new Set([...Object.keys(a), ...Object.keys(b)])) out[name] = blendBone(a[name], b[name], u)
  return out
}

/**
 * Las dos claves entre las que cae un instante, a `h` segundos una de otra. `v`: cuánto se ha recorrido del tramo; `u`: cuánto
 * hay de la segunda. `before` y `after`: las claves de al lado, cuando el movimiento pasa por a y por b sin pararse.
 */
export type Span = { a: Key; b: Key; u: number; v: number; h: number; before?: { key: Key; h: number }; after?: { key: Key; h: number } }

/** Otro momento del mismo tramo. */
export const within = (x: Span, v: number): Span => ({ ...x, v, u: x.b.ease === "step" ? 0 : x.b.ease === "linear" ? v : v * v * (3 - 2 * v) })

/** La primera clave después de un instante, o -1. */
function nextKey(keys: readonly Key[], time: number): number {
  let lo = 0, hi = keys.length
  while (lo < hi) {
    const m = (lo + hi) >> 1
    if (keys[m].t > time) hi = m
    else lo = m + 1
  }
  return lo < keys.length ? lo : -1
}

export function around(clip: Clip, t: number): Span | null {
  const { keys } = clip, n = keys.length
  if (!n) return null
  const d = clip.duration > 0 ? clip.duration : 1, wraps = clip.loop && n > 1, time = clip.loop ? ((t % d) + d) % d : Math.min(Math.max(t, 0), d)
  const still = (k: Key): Span => ({ a: k, b: k, u: 0, v: 0, h: 0 }), i1 = nextKey(keys, time)
  if (!wraps && i1 <= 0) return still(i1 < 0 ? keys[n - 1] : keys[0])
  // En bucle, después de la última clave se vuelve hacia la primera
  const ib = i1 < 0 ? n : i1, at = (i: number): Key | undefined => (wraps ? keys[((i % n) + n) % n] : keys[i]), when = (i: number): number => at(i)!.t + (wraps ? Math.floor(i / n) * d : 0)
  const a = at(ib - 1)!, b = at(ib)!, t0 = when(ib - 1), h = when(ib) - t0, v = h > 0 ? (time - t0) / h : 1
  // La forma de llegar la decide la clave de destino
  if (b.ease !== "flow") return within({ a, b, u: 0, v: 0, h }, v)
  const before = at(ib - 2), after = at(ib + 1), h0 = before ? t0 - when(ib - 2) : 0, h1 = after ? when(ib + 1) - when(ib) : 0
  return {
    ...within({ a, b, u: 0, v: 0, h }, v),
    ...(before && a.ease === "flow" && h0 > 0 ? { before: { key: before, h: h0 } } : {}),
    ...(after?.ease === "flow" && h1 > 0 ? { after: { key: after, h: h1 } } : {}),
  }
}

/** A qué velocidad se pasa por una clave, sabiendo la de antes y la de después: nula si ahí se da la vuelta, para no pasarse. */
function through(d0: number, d1: number, h0: number, h1: number): number {
  if (d0 * d1 <= 0) return 0
  const w0 = 2 * h1 + h0, w1 = h1 + 2 * h0
  return (w0 + w1) / (w0 / d0 + w1 / d1)
}

/** El giro (en radianes, alrededor de un eje) que hay en un cuaternión, por el lado corto, y al revés. */
function turnOf(q: Quat): Vec3 {
  const s = hypot(q[0], q[1], q[2])
  if (s < 1e-12) return [0, 0, 0]
  const k = ((q[3] < 0 ? -1 : 1) * 2 * Math.atan2(s, Math.abs(q[3]))) / s
  return [q[0] * k, q[1] * k, q[2] * k]
}
const ofTurn = (v: Vec3): Quat => qaxis(len(v) > 1e-12 ? v : [1, 0, 0], (len(v) * 180) / Math.PI)

/** Unos números que cambian de clave en clave, en un instante. */
export function mixNumbers(x: Span, get: (k: Key) => readonly number[]): number[] {
  const A = get(x.a), B = get(x.b)
  if (!x.before && !x.after) return A.map((a, i) => a + (B[i] - a) * x.u)
  const P = x.before && get(x.before.key), N = x.after && get(x.after.key), { v, h } = x
  return A.map((a, i) => {
    const slope = (B[i] - a) / h, m0 = P ? through((a - P[i]) / x.before!.h, slope, x.before!.h, h) : 0, m1 = N ? through(slope, (N[i] - B[i]) / x.after!.h, h, x.after!.h) : 0
    return a + (B[i] - a) * x.u + v * (1 - v) * h * ((1 - v) * m0 - v * m1)
  })
}

/** Un giro que cambia de clave en clave, en un instante. */
export function mixTurn(x: Span, get: (k: Key) => Quat): Quat {
  const a = get(x.a), b = get(x.b)
  if (!x.before && !x.after) return qslerp(a, b, x.u)
  const { v, h } = x, go = turnOf(qmul(qconj(a), b))
  const speed = (d0: Vec3, d1: Vec3, h0: number, h1: number): Vec3 => [0, 1, 2].map((i) => through(d0[i] / h0, d1[i] / h1, h0, h1) * (h / 3)) as unknown as Vec3
  // Una curva de Bézier de giros: los dos puntos de en medio dicen por dónde sale de una clave y por dónde llega a la otra
  const c0 = x.before ? qmul(a, ofTurn(speed(turnOf(qmul(qconj(get(x.before.key)), a)), go, x.before.h, h))) : a
  const c1 = x.after ? qmul(b, qconj(ofTurn(speed(go, turnOf(qmul(qconj(b), get(x.after.key))), h, x.after.h)))) : b
  const p = qslerp(a, c0, v), q = qslerp(c0, c1, v), r = qslerp(c1, b, v)
  return qslerp(qslerp(p, q, v), qslerp(q, r, v), v)
}

/** La mezcla de las poses clave que rodean a t (segundos), hueso a hueso. Con pies clavados la pose es la de playPose. */
export function sampleClip(clip: Clip, t: number): Pose {
  const x = around(clip, t)
  if (!x) return {}
  if (x.a === x.b) return x.a.pose
  if (!x.before && !x.after) return blendPoses(x.a.pose, x.b.pose, x.u)
  const out: { [bone: string]: BonePose } = {}, all = [x.a, x.b, ...(x.before ? [x.before.key] : []), ...(x.after ? [x.after.key] : [])]
  for (const name of new Set([...Object.keys(x.a.pose), ...Object.keys(x.b.pose)])) {
    const has = (what: "q" | "t" | "s") => all.some((k) => k.pose[name]?.[what] !== undefined)
    out[name] = {
      ...(has("q") ? { q: mixTurn(x, (k) => k.pose[name]?.q ?? QI) } : {}),
      ...(has("t") ? { t: mixNumbers(x, (k) => k.pose[name]?.t ?? [0, 0, 0]) as unknown as Vec3 } : {}),
      ...(has("s") ? { s: mixNumbers(x, (k) => [k.pose[name]?.s ?? 1])[0] } : {}),
    }
  }
  return out
}

/** Los pesos de las formas clave en ese instante, de cada malla de la que la animación dice algo. */
export function sampleMorphs(clip: Clip, t: number): { [mesh: string]: { [name: string]: number } } {
  const x = around(clip, t), out: { [mesh: string]: { [name: string]: number } } = {}
  if (!x) return out
  for (const k of clip.keys) for (const [id, on] of Object.entries(k.morphs ?? {})) {
    const at = (out[id] ??= {})
    for (const name of Object.keys(on)) at[name] ??= mixNumbers(x, (key) => [key.morphs?.[id]?.[name] ?? 0])[0]
  }
  return out
}

/** Longitud de un hueso en reposo. */
export const boneLength = (b: Bone): number => len(sub(b.tail, b.head))

/** Ordena los huesos para que cada padre vaya antes que sus hijos. Lanza si hay un ciclo o un padre que no existe. */
export function sortBones(bones: Bone[]): Bone[] {
  const byName = new Map(bones.map((b) => [b.name, b]))
  const out: Bone[] = [], state = new Map<string, number>()
  const visit = (b: Bone): void => {
    const s = state.get(b.name)
    if (s === 2) return
    if (s === 1) throw new Error(`ciclo:${b.name}`)
    state.set(b.name, 1)
    if (b.parent !== null) {
      const p = byName.get(b.parent)
      if (!p) throw new Error(`padre:${b.name}:${b.parent}`)
      visit(p)
    }
    state.set(b.name, 2)
    out.push(b)
  }
  for (const b of bones) visit(b)
  return out
}

// ------------------------------------------------------------------ piel

/** Lo que decide cómo deforma un vínculo: la pose, los pesos, a qué huesos van y dónde estaba la malla al vincularla. */
export type Pull = Pick<Skin, "mats" | "w" | "idx" | "bind">
/**
 * ¿Deforman igual? Dos ojos son la misma esfera con los mismos pesos y el mismo hueso, pero en otro sitio; dos zapatos, la misma
 * caja en otro hueso. Los pesos solos no bastan para saberlo.
 */
export const samePull = (a: Pull, b: Pull): boolean => a.mats === b.mats && a.w === b.w && a.idx === b.idx && (a.bind === b.bind || a.bind.every((x, i) => x === b.bind[i]))

/** Las transformaciones de todos los vértices, seguidas: 12 números cada una (ver `transformer`, skinning.ts). Para medir; doblar una malla no las guarda. */
export function vertexMatrices(skin: Skin): Float64Array {
  const { L, at } = transformer({ mats: skin.mats!, bind: skin.bind, idx: skin.idx, w: skin.w }), out = new Float64Array(skin.n * 12)
  for (let v = 0; v < skin.n; v++) {
    at(v)
    out.set(L, v * 12)
  }
  return out
}

/** Lo que hace cada hueso solo, en los ejes de la malla: vínculo⁻¹ · piel · vínculo. */
function bonePulls({ mats, bind: B }: Skin): Bones {
  const M = mats!, bones = M.length / 16, a = B[0], b = B[1], c = B[2], d = B[4], e = B[5], f = B[6], g = B[8], h = B[9], i = B[10], det = a * (e * i - f * h) - d * (b * i - c * h) + g * (b * f - c * e), k = Math.abs(det) > 1e-300 ? 1 / det : 0
  const I = [(e * i - f * h) * k, (g * f - d * i) * k, (d * h - g * e) * k, (c * h - b * i) * k, (a * i - g * c) * k, (g * b - a * h) * k, (b * f - c * e) * k, (d * c - a * f) * k, (a * e - d * b) * k], A = new Float64Array(bones * 12)
  const back = (out: Float64Array, o: number, x: number, y: number, z: number): void => { for (let r = 0; r < 3; r++) out[o + r] = I[r * 3] * x + I[r * 3 + 1] * y + I[r * 3 + 2] * z }
  for (let n = 0; n < bones; n++) for (let col = 0; col < 4; col++) {
    const m = n * 16, x = B[col * 4], y = B[col * 4 + 1], z = B[col * 4 + 2], end = col === 3 ? 1 : 0
    back(A, n * 12 + col * 3, M[m] * x + M[m + 4] * y + M[m + 8] * z + end * (M[m + 12] - B[12]), M[m + 1] * x + M[m + 5] * y + M[m + 9] * z + end * (M[m + 13] - B[13]), M[m + 2] * x + M[m + 6] * y + M[m + 10] * z + end * (M[m + 14] - B[14]))
  }
  const c3 = new Float64Array(3)
  back(c3, 0, B[12], B[13], B[14])
  return { A, c: c3 }
}
const shareable = <T extends Float64Array | Float32Array | Uint32Array | Uint16Array>(l: ArrayLike<number>, Type: { new (l: ArrayLike<number>): T }): T => still(l instanceof Type ? l : new Type(l))

/** Deforma las posiciones de una malla con su vínculo. `P` y el resultado van en el espacio local de la malla. */
export const applySkin = (P: ArrayLike<number>, skin: Skin): Float64Array => bentPoints(P instanceof Float64Array ? P : Float64Array.from(P), skin.n, { ...skin, mats: skin.mats! })
/** Lo mismo con las esquinas de sus triángulos. `slopes`: cómo cambian los pesos alrededor de cada una (`tiltOf`, core/doc.ts), que es lo que dice hacia dónde mira la piel doblada. */
export const skinTriangles = (positions: Float32Array, normals: Float32Array, triVert: Uint32Array, skin: Skin, slopes: Slopes | null = null): { positions: Float32Array; normals: Float32Array } => bentCorners(positions, normals, triVert, { ...skin, mats: skin.mats! }, slopes)

/** La caja de una malla con su vínculo, llevada por `W`, sin hacer la malla: [mínimo, máximo]. */
export function skinReach(P: ArrayLike<number>, skin: Skin, W: ArrayLike<number>): [Vec3, Vec3] {
  return scratch(() => {
    const lots = Math.ceil(skin.n / LOT), out = room(Float64Array, lots * 6), lo: Vec3 = [Infinity, Infinity, Infinity], hi: Vec3 = [-Infinity, -Infinity, -Infinity]
    share("pulledReach", pulledReach, { ...bonePulls(skin), idx: still(skin.idx), w: still(skin.w), P: shareable(P, Float64Array), n: skin.n, W: Float64Array.from(W), out }, lots, 1)
    for (let l = 0; l < lots; l++) for (let k = 0; k < 3; k++) (lo[k] = Math.min(lo[k], out[l * 6 + k])), (hi[k] = Math.max(hi[k], out[l * 6 + 3 + k]))
    for (let k = 0; k < 3; k++) (lo[k] += W[12 + k]), (hi[k] += W[12 + k])
    return [lo, hi]
  })
}
