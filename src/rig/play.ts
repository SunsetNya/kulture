// La pose de una animación en un instante. Entre dos claves se mezclan los giros, y con eso solo los pies resbalan: la
// cadera va por un lado, la rodilla por otro, y el talón dibuja un arco. Un hueso clavado (`pins`) no se mezcla: su suela rueda
// sobre el suelo del talón a la punta sin resbalar ni despegarse, el suelo va recto y a velocidad constante de una clave a la
// otra (o no se mueve, si es el mismo sitio), y la pierna se dobla para llegar. El pie que avanza no roza el suelo aunque al
// mezclar los giros lo rozara. En las claves la pose es exactamente la que se guardó.

import { type Vec3, v3, hypot2 } from "../math/vec.ts"
import { type Bone, type Clip, type Pose, type Posed, type Quat, type RigDef, around, evalPose, type Key, type Span, mixTurn, within, moveWorld, qconj, qmul, qnorm, qrot, reach, sampleClip, tall } from "./rig.ts"
import { reachWithin } from "./limits.ts"

const cache = new WeakMap<Pose, { bones: readonly Bone[]; out: Posed }>()
/** `evalPose`, memorizado: las claves se miran en cada fotograma. */
export function posedOf(bones: readonly Bone[], pose: Pose): Posed {
  let hit = cache.get(pose)
  if (hit?.bones !== bones) cache.set(pose, (hit = { bones, out: evalPose(bones, pose) }))
  return hit!.out
}

/** Dónde está con la pose un punto que en reposo va pegado a un hueso. */
export const carried = (at: Posed, i: number, p: Vec3): Vec3 =>
  v3.add(at.head[i], v3.scale(qrot(qmul(at.q[i], qconj(at.rest[i])), v3.sub(p, at.bones[i].head)), at.scale[i]))

const lows = new WeakMap<Posed, { soles: RigDef["soles"]; of: Map<number, number> }>()
/** A qué altura queda lo más bajo de la suela de un hueso en una pose. Se guarda: las claves de unos pasos se miran en cada fotograma. */
export function lowOf(rig: RigDef, at: Posed, i: number): number {
  let mine = lows.get(at)
  if (!mine || mine.soles !== rig.soles) lows.set(at, (mine = { soles: rig.soles, of: new Map() }))
  let hit = mine.of.get(i)
  if (hit === undefined) mine.of.set(i, (hit = at.head[i][2] + deepOf(rig, at, i, at.q[i])))
  return hit
}

/** Los puntos en los que puede apoyar un hueso: su suela o, sin ella, su cabeza (la muñeca de una mano en la mesa). */
export const solesOf = (rig: RigDef, i: number): readonly Vec3[] => rig.soles?.[rig.bones[i].name] ?? [rig.bones[i].head]

/** Lo que va de la cabeza del hueso a un punto suyo con esa orientación. */
export const reachOf = (rig: RigDef, at: Posed, i: number, q: Quat, p: Vec3): Vec3 => v3.scale(qrot(qmul(q, qconj(at.rest[i])), v3.sub(p, at.bones[i].head)), at.scale[i])

/** Lo que baja, desde la cabeza del hueso, el punto más bajo de su suela con esa orientación. */
export function deepOf(rig: RigDef, at: Posed, i: number, q: Quat): number {
  const t = qmul(q, qconj(at.rest[i])), h = at.bones[i].head, k = at.scale[i]
  // Solo hace falta la altura: la tercera fila del giro
  const zx = 2 * (t[0] * t[2] - t[1] * t[3]), zy = 2 * (t[1] * t[2] + t[0] * t[3]), zz = 1 - 2 * (t[0] * t[0] + t[1] * t[1])
  let low = Infinity
  for (const p of solesOf(rig, i)) low = Math.min(low, (zx * (p[0] - h[0]) + zy * (p[1] - h[1]) + zz * (p[2] - h[2])) * k)
  return low
}

const ROLL = 24
const rolls = new WeakMap<Key, Map<string, { b: Key; before?: Key; after?: Key; soles: RigDef["soles"]; bones: RigDef["bones"]; at: Float64Array }>>()

/** Cuánto lleva avanzado el tobillo en cada momento de un tramo solo por rodar sobre la suela, sin resbalar (x, y; ROLL + 1 momentos). */
export function rolling(rig: RigDef, x: Span, i: number): Float64Array {
  const { bones } = rig, name = bones[i].name, mine = rolls.get(x.a) ?? new Map(), hit = mine.get(name)
  if (hit?.b === x.b && hit.before === x.before?.key && hit.after === x.after?.key && hit.soles === rig.soles && hit.bones === bones) return hit.at
  const a = posedOf(bones, x.a.pose), sole = solesOf(rig, i), at = new Float64Array(ROLL * 2 + 2)
  let q = a.q[i]
  for (let n = 1; n <= ROLL; n++) {
    const next = mixTurn(within(x, n / ROLL), (k) => posedOf(bones, k.pose).q[i])
    // Gira alrededor del punto que toca: lo más bajo de la suela a mitad del giro
    const p = sole.reduce((m, s) => (reachOf(rig, a, i, q, s)[2] + reachOf(rig, a, i, next, s)[2] < reachOf(rig, a, i, q, m)[2] + reachOf(rig, a, i, next, m)[2] - 1e-9 ? s : m))
    const from = reachOf(rig, a, i, q, p), to = reachOf(rig, a, i, next, p)
    at[n * 2] = at[n * 2 - 2] + from[0] - to[0]
    at[n * 2 + 1] = at[n * 2 - 1] + from[1] - to[1]
    q = next
  }
  rolls.set(x.a, mine.set(name, { b: x.b, before: x.before?.key, after: x.after?.key, soles: rig.soles, bones, at }))
  return at
}

/** Lo que se mueve el suelo bajo un pie apoyado, de una clave a la otra: nada si se anda de verdad, hacia atrás si se anda en el sitio. */
export function carriedBy(rig: RigDef, x: Span, i: number): Vec3 {
  const a = posedOf(rig.bones, x.a.pose).head[i], b = posedOf(rig.bones, x.b.pose).head[i], roll = rolling(rig, x, i)
  return [b[0] - a[0] - roll[ROLL * 2], b[1] - a[1] - roll[ROLL * 2 + 1], 0]
}

/**
 * Un pie (o una mano) que tiene que quedar en un sitio, con una orientación y la rodilla hacia un lado. `taut`: lo estirada que
 * lleva la pierna la animación (1, recta). Si se dice, no se estira mucho más que eso: antes de quedarse recta baja la cadera, poco
 * a poco, y la rodilla no da el tirón que da al llegar al final.
 */
export type Plant = { i: number; at: Vec3; q: Quat; side: Vec3; taut?: number }

/** Hacia dónde se dobla la articulación de en medio, y cuánto: lo que se aparta de la recta que une cadera y tobillo. */
export function bend(at: Posed, i: number): Vec3 {
  const up = at.index.get(at.bones[i].parent!)!, top = at.index.get(at.bones[up].parent!)!, line = v3.norm(v3.sub(at.head[i], at.head[top])), off = v3.sub(at.head[up], at.head[top])
  return v3.sub(off, v3.scale(line, v3.dot(off, line)))
}

const naturals = new WeakMap<readonly Bone[], { limits: RigDef["limits"]; of: Map<number, Vec3 | null> }>()
/** Hacia dónde se dobla de suyo la articulación de en medio, en reposo: como ya esté, como diga su bisagra, o null si está recta y no la tiene. */
export function natural(rig: RigDef, i: number): Vec3 | null {
  let mine = naturals.get(rig.bones)
  if (mine?.limits !== rig.limits || !mine) naturals.set(rig.bones, (mine = { limits: rig.limits, of: new Map() }))
  let hit = mine.of.get(i)
  if (hit === undefined) {
    const rest = posedOf(rig.bones, REST), up = rest.index.get(rig.bones[i].parent!)!, off = bend(rest, i), hinge = rig.limits?.[rig.bones[up].name]?.hinge
    mine.of.set(i, (hit = v3.len(off) > 0.01 * v3.dist(rest.head[up], rest.head[i]) ? v3.norm(off) : hinge ? v3.scale(hinge, -1) : null))
  }
  return hit
}
const REST: Pose = {}
/**
 * Hacia dónde tiene que doblarse en una pose. Con la pierna casi recta lo que se aparta es casi nada y puede salir de cualquier
 * lado: manda hacia dónde se dobla de suyo, llevado por el muslo. Así la rodilla no se da la vuelta al estirarse.
 */
export function folds(rig: RigDef, at: Posed, i: number): Vec3 {
  const off = bend(at, i), up = at.index.get(at.bones[i].parent!)!, top = at.index.get(at.bones[up].parent!)!, short = 0.04 * v3.dist(at.head[top], at.head[up]) - v3.len(off), own = short > 0 ? natural(rig, i) : null
  return own ? v3.add(off, v3.scale(qrot(qmul(at.q[top], qconj(at.rest[top])), own), short)) : off
}
/** Lo estirada que está una pierna: 1, recta. */
export function tautness(at: Posed, i: number): number {
  const up = at.index.get(at.bones[i].parent!)!, top = at.index.get(at.bones[up].parent!)!
  return v3.dist(at.head[top], at.head[i]) / (v3.dist(at.head[top], at.head[up]) + v3.dist(at.head[up], at.head[i]))
}
/** Hasta dónde se estira una pierna a la que se le pide `r`: desde EASY (o desde donde la lleve la animación) cada vez menos. */
const EASY = 0.983, FULL = 0.998
const stretched = (r: number, taut: number): number => {
  const from = Math.max(taut, EASY), room = Math.max(1e-3, FULL - from)
  return r <= from ? r : Math.min(1 - 1e-6, from + room * (1 - Math.exp((from - r) / room)))
}

/** Pone los pies en su sitio. Si a una pierna no le llega, baja el cuerpo lo justo. */
export function settle(rig: RigDef, pose: Pose, feet: readonly Plant[]): { pose: Pose; missed: number } {
  const { bones } = rig
  let at = evalPose(bones, pose), drop = 0, root = -1, missed = 0
  for (const f of feet) {
    const up = at.index.get(bones[f.i].parent!)!, top = at.index.get(bones[up].parent!)!, H = at.head[top]
    const whole = v3.dist(at.head[top], at.head[up]) + v3.dist(at.head[up], at.head[f.i]), long = f.taut === undefined ? whole : whole * stretched(v3.dist(H, f.at) / whole, f.taut), flat = hypot2(H[0] - f.at[0], H[1] - f.at[1])
    let above = top
    while (bones[above].parent !== null) above = at.index.get(bones[above].parent!)!
    if (above === top || flat >= long) continue
    const need = H[2] - f.at[2] - Math.sqrt(long * long - flat * flat)
    if (need > Math.max(drop, 1e-7)) (drop = need), (root = above)
  }
  if (root >= 0) pose = moveWorld(at, pose, bones[root].name, [0, 0, -drop])
  for (const f of feet) {
    const up = bones[f.i].parent!
    let goal = f.at
    // La punta de la pierna y la cabeza del pie suelen ser el mismo punto; si no, a la segunda se corrige
    for (let n = 0; n < 3; n++) {
      at = evalPose(bones, pose)
      const top = at.index.get(bones[at.index.get(up)!].parent!)!, bent = v3.len(f.side) > 1e-3 * v3.dist(at.head[top], goal)
      pose = bent ? reach(bones, pose, up, goal, 2, v3.add(at.head[top], f.side)).pose : reachWithin(bones, rig.limits, pose, up, goal, 2).pose
      at = evalPose(bones, pose)
      const off = v3.sub(f.at, at.head[f.i])
      if (n === 2) missed = Math.max(missed, v3.len(off))
      if (v3.len(off) < 1e-7) break
      goal = v3.add(goal, off)
    }
    pose = { ...pose, [bones[f.i].name]: { ...pose[bones[f.i].name], q: qnorm(qmul(qconj(at.frame[f.i]), f.q)) } }
  }
  return { pose, missed }
}

/** Lo que un pie que avanza se levanta como poco a mitad de camino, en alturas del esqueleto. */
const CLEAR = 0.01
type Swing = { b: Key; floor: readonly [number, number]; clear: readonly [number, number] }
const swings = new WeakMap<readonly Key[], { bones: RigDef["bones"]; soles: RigDef["soles"]; of: Map<string, Swing> }>()
/** Un pie por el aire entre dos claves: a qué altura está el suelo en cada una y cuánto se separa de él (o CLEAR, si es más). */
function swingOf(rig: RigDef, clip: Clip, x: Span, i: number): Swing {
  const { keys } = clip, n = keys.length, name = rig.bones[i].name, a = keys.indexOf(x.a), id = `${a} ${name}`
  let mine = swings.get(keys)
  if (mine?.bones !== rig.bones || mine.soles !== rig.soles) swings.set(keys, (mine = { bones: rig.bones, soles: rig.soles, of: new Map() }))
  let hit = mine!.of.get(id)
  if (hit) return hit
  const real = (k: number): boolean => clip.loop || (k >= 0 && k < n), key = (k: number): Key => keys[((k % n) + n) % n], when = (k: number): number => key(k).t + Math.floor(k / n) * clip.duration
  const low = (k: number): number => lowOf(rig, posedOf(rig.bones, key(k).pose), i)
  // La clave en que dejó el suelo y la clave en que lo vuelve a pisar
  let from = a, to = a + 1
  while (from > a - n && real(from - 1) && !key(from - 1).pins?.includes(name)) from--
  while (to < a + n && real(to) && !key(to).pins?.includes(name)) to++
  const left = real(from - 1), lands = real(to), f = low(left ? from : to), g = low(lands ? to : from), long = when(to) - when(from)
  const floor = (k: number): number => (left && lands && long > 0 ? f + ((g - f) * (when(k) - when(from))) / long : left ? f : g), clear = (k: number): number => Math.min(CLEAR * tall(rig), Math.max(0, low(k) - floor(k)))
  mine!.of.set(id, (hit = { b: x.b, floor: [floor(a), floor(a + 1)], clear: [clear(a), clear(a + 1)] }))
  return hit
}
const pinned = new WeakMap<readonly Key[], readonly string[]>()
/** Los huesos que una animación apoya en algún momento. */
const pinnedIn = (clip: Clip): readonly string[] => {
  let hit = pinned.get(clip.keys)
  if (!hit) pinned.set(clip.keys, (hit = [...new Set(clip.keys.flatMap((k) => k.pins ?? []))]))
  return hit
}

/** La pose de una animación en el instante t (segundos), con lo que tenga clavado en su sitio. */
export function playPose(rig: RigDef, clip: Clip, t: number): Pose {
  const base = sampleClip(clip, t), x = around(clip, t), names = pinnedIn(clip)
  if (!x || x.a === x.b || x.b.ease === "step" || !names.length) return base
  // En las propias claves, la pose guardada tal cual
  if (x.v <= 0) return x.a.pose
  return unscuffed(rig, clip, x, names, planted(rig, x, base))
}

/** Levanta lo justo los pies que avanzan y rozarían el suelo. */
function unscuffed(rig: RigDef, clip: Clip, x: Span, names: readonly string[], pose: Pose): Pose {
  const { bones } = rig, size = CLEAR * tall(rig), feet: Plant[] = []
  let at: Posed | undefined
  for (const name of names) {
    if (x.a.pins?.includes(name)) continue
    at ??= evalPose(bones, pose)
    const i = at.index.get(name), up = i === undefined ? undefined : bones[i].parent
    if (i === undefined || !up || bones[at.index.get(up)!].parent === null) continue
    const now = at, { floor, clear } = swingOf(rig, clip, x, i), bump = 2 * size * x.v * (1 - x.v), mix = (p: readonly [number, number]): number => p[0] + (p[1] - p[0]) * x.v
    const short = mix(floor) + mix(clear) + bump - now.head[i][2] - deepOf(rig, now, i, now.q[i])
    // Empieza a levantarse antes de rozar: sin escalón
    const lift = short <= -bump ? 0 : short >= bump ? short : (short + bump) ** 2 / (4 * bump)
    if (lift > 0) feet.push({ i, at: v3.add(at.head[i], [0, 0, lift]), q: at.q[i], side: folds(rig, at, i), taut: tautness(at, i) })
  }
  return feet.length ? settle(rig, pose, feet).pose : pose
}

/** Deja en su sitio los pies apoyados en ese tramo. */
function planted(rig: RigDef, x: Span, base: Pose): Pose {
  if (!x.a.pins?.length) return base
  const { bones } = rig, a = posedOf(bones, x.a.pose), b = posedOf(bones, x.b.pose), feet: Plant[] = []
  for (const name of x.a.pins) {
    const i = a.index.get(name), up = i === undefined ? undefined : bones[i].parent
    if (i === undefined || !up || bones[a.index.get(up)!].parent === null) continue
    const q = mixTurn(x, (k) => posedOf(bones, k.pose).q[i]), ground = carriedBy(rig, x, i), roll = rolling(rig, x, i), n = Math.min(ROLL - 1, Math.floor(x.v * ROLL)), part = x.v * ROLL - n
    const go = [0, 1].map((k) => a.head[i][k] + ground[k] * x.v + roll[n * 2 + k] * (1 - part) + roll[n * 2 + 2 + k] * part)
    const la = lowOf(rig, a, i), at: Vec3 = [go[0], go[1], la + (lowOf(rig, b, i) - la) * x.v - deepOf(rig, a, i, q)]
    feet.push({ i, at, q, side: v3.lerp(folds(rig, a, i), folds(rig, b, i), x.v), taut: tautness(a, i) + (tautness(b, i) - tautness(a, i)) * x.v })
  }
  return feet.length ? settle(rig, base, feet).pose : base
}
