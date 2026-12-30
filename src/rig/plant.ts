// Pies que pisan: qué huesos son pies y cómo es su suela, en qué tramos de una animación apoyan, y cuánto resbalan.

import { type Mat4, type Vec3, m4, v3, hypot, hypot2 } from "../math/vec.ts"
import { type Obj, type State, neutralMesh, worldMatrix } from "../core/doc.ts"
import { type Bone, type Clip, type Key, type Pose, type RigDef, around, tall } from "./rig.ts"
import { skinnedBy } from "./bind.ts"
import { type Plant, carried, carriedBy, folds, lowOf, playPose, posedOf, settle, solesOf } from "./play.ts"

/** Más despacio que esto (alturas del esqueleto por segundo) nadie anda: es un pie que tenía que estar quieto. */
export const SLOW = 0.05
/** Hacia dónde puede quedar el suelo vistas desde un pie que se inclina: recto abajo y hasta 75° a cada lado. */
const DOWN: readonly Vec3[] = [[0, 0, -1], ...[15, 30, 45, 60, 75].flatMap((tilt) => Array.from({ length: 8 }, (_, k): Vec3 => {
  const a = (tilt * Math.PI) / 180, b = (k * Math.PI) / 4
  return [Math.sin(a) * Math.cos(b), Math.sin(a) * Math.sin(b), -Math.cos(a)]
}))]
/** Lo que un pie puede ir hacia delante entre dos claves sin que se tome por el que avanza (de la altura del esqueleto). */
const FORWARD = 0.012

/**
 * Los pies: lo último que pisa de cada pata. De la punta de la cadena se sube hasta el tobillo, así los dedos son del pie. Una pata de
 * animal tiene el talón en alto y un hueso más: por encima del pie van los dos seguidos más largos, que son el muslo y la pierna.
 */
export function feetOf(rig: RigDef): string[] {
  const byName = new Map(rig.bones.map((b) => [b.name, b])), size = tall(rig), low = Math.min(...rig.bones.flatMap((b) => [b.head[2], b.tail[2]])), out = new Set<string>()
  const up = (b: Bone | undefined): Bone | undefined => (!b || b.parent === null ? undefined : byName.get(b.parent)), long = (b: Bone): number => v3.dist(b.head, b.tail)
  const leaves = rig.bones.filter((leaf) => !rig.bones.some((c) => c.parent === leaf.name) && Math.min(leaf.head[2], leaf.tail[2]) <= low + 0.05 * size)
  /** Las puntas que pisan de lo que cuelga de un hueso. */
  const under = (b: Bone): number => leaves.filter((l) => { for (let x: Bone | undefined = l; x; x = up(x)) if (x === b) return true; return false }).length
  for (const leaf of leaves) {
    let foot: Bone | undefined
    for (let b: Bone | undefined = leaf; b && b.head[2] < low + 0.2 * size; b = up(b)) if (canPin(rig, b.name)) foot = b
    if (!foot) continue
    for (let shin = up(foot)!, thigh = up(shin)!, more = up(thigh); more && under(more) === under(foot) && long(more) > long(shin) && shin.head[2] < low + 0.4 * size; more = up(more)) (foot = shin), (shin = thigh), (thigh = more)
    out.add(foot.name)
  }
  return [...out]
}

/** Lo que mide de alto una pierna en reposo, de la cadera al suelo: la más corta, si tiene cuatro. */
export function legLong(rig: RigDef): number {
  const by = new Map(rig.bones.map((b) => [b.name, b])), feet = feetOf(rig).map((f) => by.get(f)!), low = Math.min(...rig.bones.flatMap((b) => [b.head[2], b.tail[2]])), top = (b: Bone): Bone => by.get(by.get(b.parent ?? "")?.parent ?? "") ?? b
  return feet.length ? Math.min(...feet.map((b) => top(b).head[2])) - low : 0.5 * tall(rig)
}
/** ¿Hay por encima dos huesos que se doblen? Sin ellos no hay cómo dejarlo quieto. */
export const canPin = (rig: RigDef, name: string): boolean => {
  const up = rig.bones.find((b) => b.name === name)?.parent, top = rig.bones.find((b) => b.name === up)?.parent
  return !!up && !!top
}

/** Hacia dónde mira un pie, en el suelo. */
const heading = (head: Vec3, tail: Vec3): Vec3 => {
  const d: Vec3 = [tail[0] - head[0], tail[1] - head[1], 0], l = v3.len(d)
  return l > 1e-4 ? v3.scale(d, 1 / l) : [0, -1, 0]
}

/** Las suelas de unos huesos: los puntos por los que tocarían el suelo al inclinarse hacia cualquier lado, en reposo y en el espacio del esqueleto. Salen de sus mallas. */
export function measureSoles(state: State, rigObj: Obj & { rig: RigDef }, names: readonly string[]): { [bone: string]: Vec3[] } {
  const { bones } = rigObj.rig, index = new Map(bones.map((b, i) => [b.name, i])), points = new Map<string, Vec3[]>(names.map((n) => [n, []]))
  // De quién es cada hueso: los dedos son del pie
  const owner = bones.map((b) => {
    for (let at: string | null = b.name; at !== null; at = bones[index.get(at)!].parent) if (points.has(at)) return at
    return null
  })
  for (const o of skinnedBy(state, rigObj.id)) {
    const m = neutralMesh(o), sk = o.skin!
    if (sk.n !== m.nv) continue
    for (let v = 0; v < m.nv; v++) {
      let best: string | null = null, most = 0.5
      const mine: { [bone: string]: number } = {}
      for (let j = v * 4; j < v * 4 + 4; j++) {
        const who = sk.w[j] > 0 ? owner[sk.idx[j]] : null
        if (who !== null && (mine[who] = (mine[who] ?? 0) + sk.w[j]) >= most) (best = who), (most = mine[who])
      }
      if (best !== null) points.get(best)!.push(m4.point(sk.bind as unknown as Mat4, m.vert(v)))
    }
  }
  return Object.fromEntries(names.map((name) => {
    const b = bones[index.get(name)!], own = points.get(name)!, l = own.length < 3 ? [b.head, b.tail] : own
    const f = heading(b.head, b.tail), touch = new Set(DOWN.map(([x, y, z]) => {
      const d: Vec3 = [f[0] * x - f[1] * y, f[1] * x + f[0] * y, z]
      return l.reduce((best, p) => (v3.dot(p, d) > v3.dot(best, d) + 1e-9 ? p : best))
    }))
    return [name, [...touch]]
  }))
}

/** Dónde está de pie un esqueleto, en su espacio: entre sus pies y a la altura de sus suelas. Sin pies, bajo su primer hueso. */
export function footingOf(state: State, rigObj: Obj & { rig: RigDef }): Vec3 {
  const { rig } = rigObj, feet = feetOf(rig), bones = feet.length ? feet.map((name) => rig.bones.find((b) => b.name === name)!) : [rig.bones[0]]
  const missing = feet.filter((b) => !rig.soles?.[b]), soles = { ...rig.soles, ...(missing.length ? measureSoles(state, rigObj, missing) : {}) }
  const low = Math.min(...(feet.length ? feet.flatMap((b) => soles[b]) : rig.bones.flatMap((b) => [b.head, b.tail])).map((p) => p[2]))
  return [bones.reduce((n, b) => n + b.head[0], 0) / bones.length, bones.reduce((n, b) => n + b.head[1], 0) / bones.length, low]
}

/** La altura del suelo en el espacio del esqueleto: donde pisa en reposo, o la que se diga (del mundo). */
export function groundOf(state: State, rigObj: Obj, soles: { readonly [bone: string]: readonly Vec3[] }, world?: number): number {
  if (world === undefined) return Math.min(...Object.values(soles).flat().map((p) => p[2]))
  const W = worldMatrix(state, rigObj)
  return m4.point(m4.invert(W), [W[12], W[13], world])[2]
}

export type Step = { bone: string; key: number; from: number; to: number; moved: Vec3 }

/** Las parejas de claves seguidas (con la vuelta, si es en bucle): la clave de salida y la de llegada. */
export function spans(clip: Clip): { a: Key; b: Key; key: number; from: number; to: number }[] {
  const { keys } = clip, out = keys.slice(1).map((b, i) => ({ a: keys[i], b, key: i, from: keys[i].t, to: b.t }))
  const last = keys[keys.length - 1]
  if (clip.loop && keys.length > 1 && last.t < clip.duration - 1e-6 + keys[0].t) out.push({ a: last, b: keys[0], key: keys.length - 1, from: last.t, to: keys[0].t + clip.duration })
  return out
}

/** Lo bajo que queda un pie en una pose, sobre el suelo. */
export const lowest = (rig: RigDef, i: number, pose: Pose, ground: number): number => {
  return lowOf(rig, posedOf(rig.bones, pose), i) - ground
}

/**
 * Los tramos en los que un pie apoya: está en el suelo en las dos claves y no es el que avanza. Andando en el sitio, el pie que
 * pisa va hacia atrás con el suelo; andando de verdad, no se mueve.
 */
export function steps(rig: RigDef, clip: Clip, ground: number, within: number, names: readonly string[]): Step[] {
  const out: Step[] = [], back: number[] = [], ahead = FORWARD * tall(rig)
  for (const s of spans(clip)) {
    if (s.b.ease === "step") continue
    const a = posedOf(rig.bones, s.a.pose)
    for (const bone of names) {
      const i = a.index.get(bone)!
      if (lowest(rig, i, s.a.pose, ground) > within || lowest(rig, i, s.b.pose, ground) > within) continue
      const moved = carriedBy(rig, around(clip, (s.from + s.to) / 2)!, i), f = heading(a.head[i], a.tail[i])
      const go = v3.dot(moved, f)
      if (go <= ahead) (out.push({ bone, key: s.key, from: s.from, to: s.to, moved }), back.push(-go / (s.to - s.from)))
    }
  }
  // Andando en el sitio, lo que pisa va hacia atrás a la velocidad del suelo. Un pie que pasa rozándolo, casi parado, está a punto de pisar y todavía no pisa
  const most = Math.max(0, ...back)
  return most * clip.duration > 6 * ahead ? out.filter((_, n) => back[n] > 0.4 * most) : out
}

/**
 * Cuánto resbala un pie mientras pisa, en metros del esqueleto: lo que el punto que toca el suelo se mueve sobre él. El suelo va a
 * `speed` (el mismo para todos los pies: quieto, o hacia atrás si se anda en el sitio). Rodar del talón a la punta no es resbalar.
 */
export function drift(rig: RigDef, clip: Clip, s: Step, speed: Vec3 = v3.scale(s.moved, 1 / (s.to - s.from)), samples = 16): number {
  const i = rig.bones.findIndex((b) => b.name === s.bone), sole = solesOf(rig, i), ground = v3.scale(speed, (s.to - s.from) / samples), t = (n: number) => s.from + (s.to - s.from) * Math.min(n / samples, 1 - 1e-9)
  let at = posedOf(rig.bones, playPose(rig, clip, t(0))), slip: Vec3 = [0, 0, 0], worst = 0
  for (let n = 1; n <= samples; n++) {
    const next = posedOf(rig.bones, playPose(rig, clip, t(n))), p = sole.reduce((a, b) => (carried(at, i, b)[2] < carried(at, i, a)[2] - 1e-9 ? b : a))
    slip = v3.add(slip, v3.sub(v3.sub(carried(next, i, p), carried(at, i, p)), ground))
    worst = Math.max(worst, hypot2(slip[0], slip[1]))
    at = next
  }
  return worst
}

/** Los tramos en los que pisan unos pies: donde estén clavados o, si nadie lo ha dicho, donde lo parezca. */
export function stances(rig: RigDef, clip: Clip, ground: number, names: readonly string[]): Step[] {
  if (!clip.keys.some((k) => k.pins?.some((b) => names.includes(b)))) return steps(rig, clip, ground, nearGround(rig), names)
  return spans(clip).flatMap((s) => names.filter((bone) => s.a.pins?.includes(bone)).map((bone) => ({ bone, key: s.key, from: s.from, to: s.to, moved: carriedBy(rig, around(clip, (s.from + s.to) / 2)!, rig.bones.findIndex((b) => b.name === bone)) })))
}

/** Lo más que se hunde cada pie en el suelo a lo largo de la animación, y cuándo. */
export function sunk(rig: RigDef, clip: Clip, ground: number, names: readonly string[], samples = 48): { bone: string; t: number; by: number }[] {
  const worst = names.map((bone) => ({ bone, t: 0, by: 0 }))
  for (let n = 0; n < samples; n++) {
    const t = (n / samples) * clip.duration, pose = playPose(rig, clip, t)
    for (const w of worst) {
      const by = -lowest(rig, posedOf(rig.bones, pose).index.get(w.bone)!, pose, ground)
      if (by > w.by) (w.by = by), (w.t = t)
    }
  }
  return worst.filter((w) => w.by > 3e-3 * tall(rig))
}

/** Lo que se tiene por «en el suelo» si no se dice: un pie que en una clave queda a esta altura o menos. */
export const nearGround = (rig: RigDef): number => 0.03 * tall(rig)

/** Los pies de una animación, en números: dónde pisa cada uno, cuánto resbala ahí (en metros del mundo) y si está clavado. Nada si no hay pies o ninguno pisa. */
export function footwork(state: State, rigObj: Obj & { rig: RigDef }, clip: Clip): { foot: string; from: number; to: number; slides: number; pinned: boolean }[] {
  const feet = clip.keys.length > 1 ? feetOf(rigObj.rig) : []
  if (!feet.length) return []
  const rig: RigDef = { ...rigObj.rig, soles: { ...measureSoles(state, rigObj, feet), ...rigObj.rig.soles } }, W = worldMatrix(state, rigObj), size = hypot(W[8], W[9], W[10])
  // Quien ha dicho en varias claves cuándo pisa un pie lo ha dicho todo: que justo antes de pisar vaya rozando el suelo y ya hacia atrás no es otra pisada
  const told = new Set(feet.filter((b) => clip.keys.filter((k) => k.pins?.includes(b)).length > 2)), found = steps(rig, clip, groundOf(state, rigObj, Object.fromEntries(feet.map((b) => [b, rig.soles![b]]))), nearGround(rig), feet).filter((x) => !told.has(x.bone) || clip.keys[x.key].pins?.includes(x.bone)), { speed } = evenGround(rig, clip, found, 0)
  return found.map((s) => ({ foot: s.bone, from: s.from, to: s.to, slides: drift(rig, clip, s, speed) * size, pinned: !!clip.keys[s.key].pins?.includes(s.bone) }))
}

/** Una animación que anda: cuánto avanza por segundo y, de cada pie, en qué parte de la vuelta empieza a pisar y cuánta pisa. */
export type Gait = { readonly speed: Vec3; readonly treads: ReadonlyMap<string, { readonly from: number; readonly long: number }>; readonly pinned: boolean }
/** Cómo anda una animación, en el espacio del esqueleto; null si no es de las que se repiten o no da una pisada por pie y vuelta. */
export function gaitOf(state: State, rigObj: Obj & { rig: RigDef }, clip: Clip): Gait | null {
  const feet = clip.loop && clip.keys.length > 1 ? feetOf(rigObj.rig) : []
  if (!feet.length) return null
  const rig: RigDef = { ...rigObj.rig, soles: { ...measureSoles(state, rigObj, feet.filter((b) => !rigObj.rig.soles?.[b])), ...rigObj.rig.soles } }
  const found = stances(rig, clip, groundOf(state, rigObj, Object.fromEntries(feet.map((b) => [b, rig.soles![b]]))), feet), treads = new Map<string, { from: number; long: number }>(), at = (t: number): number => ((t % clip.duration) + clip.duration) % clip.duration
  const used: Step[] = [], lasts = (run: readonly Step[]): number => run.reduce((n, s) => n + s.to - s.from, 0)
  for (const foot of new Set(found.map((s) => s.bone))) {
    // Una pisada: los tramos seguidos de un pie, también si se levanta un instante entre dos
    const mine = found.filter((s) => s.bone === foot).sort((a, b) => a.from - b.from), runs: Step[][] = []
    for (const s of mine) { const last = runs.at(-1)?.at(-1); last && s.from - last.to < 0.06 * clip.duration ? runs.at(-1)!.push(s) : runs.push([s]) }
    if (runs.length > 1 && at(runs[0][0].from - runs.at(-1)!.at(-1)!.to) < 0.06 * clip.duration) runs[0].unshift(...runs.pop()!)
    // Rozar el suelo al pasar no es pisar; dos pisadas de verdad en una vuelta es que no anda así
    const [best, next] = runs.sort((a, b) => lasts(b) - lasts(a))
    if (next && lasts(next) > 0.4 * lasts(best)) return null
    treads.set(foot, { from: at(best[0].from) / clip.duration, long: Math.min(1, at(best.at(-1)!.to - best[0].from) / clip.duration || 1) })
    used.push(...best)
  }
  // El suelo va hacia atrás: el cuerpo, hacia delante
  return treads.size ? { speed: v3.scale(evenGround(rig, clip, used, 0).speed, -1), treads, pinned: used.every((s) => clip.keys[s.key].pins?.includes(s.bone)) } : null
}

/** Cuánto hay que adelantar `b`, en vueltas, para que pise a la vez que `a`; null si alguna no anda o no pisan los mismos pies. */
export function inStep(state: State, rigObj: Obj & { rig: RigDef }, a: Clip, b: Clip): number | null {
  const A = gaitOf(state, rigObj, a)?.treads, B = gaitOf(state, rigObj, b)?.treads
  if (!A || !B || A.size !== B.size || ![...A.keys()].every((f) => B.has(f))) return null
  // De cada pie, la mitad de su pisada en las dos
  const mid = (x: { from: number; long: number }): number => x.from + x.long / 2, off = [...A].map(([f, x]) => 2 * Math.PI * (mid(B.get(f)!) - mid(x))), x = off.reduce((n, o) => n + Math.cos(o), 0) / off.length, y = off.reduce((n, o) => n + Math.sin(o), 0) / off.length
  if (hypot2(x, y) < 0.8) return null
  return (((Math.atan2(y, x) / (2 * Math.PI)) % 1) + 1) % 1
}

/** Lleva al suelo los pies que en una pose tendrían que tocarlo (`touch`) o se hunden un poco, y corre los que haga falta (`shift`). Los demás no se mueven. */
export function toGround(rig: RigDef, pose: Pose, ground: number, within: number, names: readonly string[], touch: ReadonlySet<string>, shift: { readonly [bone: string]: Vec3 } = {}): { pose: Pose; moved: { bone: string; by: Vec3 }[]; missed: number } {
  const at = posedOf(rig.bones, pose), moved: { bone: string; by: Vec3 }[] = [], tiny = 3e-4 * tall(rig)
  const feet = names.map((bone): Plant => {
    const i = at.index.get(bone)!, h = lowest(rig, i, pose, ground), by = v3.add(shift[bone] ?? [0, 0, 0], [0, 0, (touch.has(bone) || h < 0) && Math.abs(h) <= within ? -h : 0])
    if (v3.len(by) > tiny) moved.push({ bone, by })
    return { i, at: v3.add(at.head[i], by), q: at.q[i], side: folds(rig, at, i) }
  })
  return moved.length ? { ...settle(rig, pose, feet), moved } : { pose, moved, missed: 0 }
}

/**
 * El suelo no puede ir a dos velocidades: cuánto hay que correr cada pie, en cada clave en la que pisa, para que todos vayan con el
 * mismo suelo (quieto si se anda de verdad). Nada si haría falta correr alguno más de `most`: el paso está pensado de otra manera.
 */
export function evenGround(rig: RigDef, clip: Clip, found: readonly Step[], most: number): { shift: { [bone: string]: Vec3 }[]; speed: Vec3 } {
  const n = clip.keys.length, shift: { [bone: string]: Vec3 }[] = clip.keys.map(() => ({})), all = found.reduce((a, s) => a + s.to - s.from, 0) || 1
  let speed = v3.scale(found.reduce((a, s) => v3.add(a, s.moved), [0, 0, 0] as Vec3), 1 / all)
  // Las pisadas: tramos seguidos del mismo pie. La que da la vuelta entera al bucle no puede ir a ningún sitio
  const runs: Step[][] = []
  for (const bone of new Set(found.map((s) => s.bone))) {
    const mine = found.filter((s) => s.bone === bone), has = new Map(mine.map((s) => [s.key, s]))
    if (clip.loop && mine.length === n) speed = [0, 0, 0]
    for (const s of mine) if (!has.has((s.key + n - 1) % n) || (mine.length === n && s === mine[0]) || (!clip.loop && s.key === 0)) {
      const run = [s]
      for (let k = (s.key + 1) % n; has.has(k) && k !== s.key; k = (k + 1) % n) run.push(has.get(k)!)
      runs.push(run)
    }
  }
  if (v3.len(speed) < SLOW * tall(rig)) speed = [0, 0, 0]
  for (const run of runs) {
    // Dónde queda cada clave respecto a ir justo con el suelo, y su media: se corre lo menos posible
    const off: Vec3[] = [[0, 0, 0]]
    for (const s of run) off.push(v3.add(off[off.length - 1], v3.sub(v3.scale(speed, s.to - s.from), s.moved)))
    if (run.length === n) off.pop()
    const mean = v3.scale(off.reduce((a, o) => v3.add(a, o), [0, 0, 0] as Vec3), 1 / off.length)
    off.forEach((o, k) => (shift[(run[0].key + k) % n][run[0].bone] = v3.sub(o, mean)))
  }
  return shift.some((k) => Object.values(k).some((v) => v3.len(v) > most)) ? { shift: clip.keys.map(() => ({})), speed } : { shift, speed }
}
