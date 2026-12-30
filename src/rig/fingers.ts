// Los dedos. Qué huesos lo son se mira en cómo está hecha la mano, no en cómo se llaman; cada uno se dobla hacia la palma, y el pulgar,
// hacia el hueco que queda delante de ella. Con eso hay gestos con nombre (puño, señalar, el pulgar arriba) para cualquier esqueleto, y
// una mano que coge algo cierra cada falange hasta que toca, como quien agarra sin mirar: una taza, una pelota y un libro salen distintos.

import { type Vec3, v3 } from "../math/vec.ts"
import { type Bone, type Pose, type Quat, type RigDef, QI, evalPose, qaxis, qbetween, qconj, qmul, qnorm, qrot, qslerp } from "./rig.ts"

/** Un dedo: sus huesos desde la mano, los ejes por los que se dobla cada uno (en reposo) y el lado hacia el que se separa de los demás. */
export type Finger = { readonly bones: readonly string[]; readonly axes: readonly Vec3[]; readonly thumb: boolean; /** De −1 (junto al pulgar) a 1. */ readonly at: number }
/** Una mano con dedos. `palm`: hacia dónde mira la palma en reposo. El pulgar va el primero, y los demás, del índice al meñique. */
export type Hand = { readonly bone: string; readonly palm: Vec3; readonly fingers: readonly Finger[] }

const RAD = Math.PI / 180
const across = (v: Vec3, u: Vec3): Vec3 => v3.sub(v, v3.scale(u, v3.dot(v, u)))
const dirOf = (b: Bone): Vec3 => v3.norm(v3.sub(b.tail, b.head))
const mean = (list: readonly Vec3[]): Vec3 => v3.scale(list.reduce((a, b) => v3.add(a, b), [0, 0, 0] as Vec3), 1 / (list.length || 1))

/** Hacia dónde mira la palma en reposo: con el brazo caído, hacia el cuerpo; en cruz, hacia abajo. `side`: de qué lado es (1, el izquierdo). */
export function palmAt({ head, tail }: Bone, side: number): Vec3 {
  const along = v3.norm(v3.sub(tail, head))
  return v3.norm(across(qrot(qbetween([0, 0, -1], along), [-(side || 1), 0, 0]), along))
}
/** Lo que mide una mano de la muñeca a la punta del dedo más largo, en reposo. */
export function handLong(rig: Pick<RigDef, "bones">, bone: string): number {
  const own = rig.bones.find((b) => b.name === bone)!, mine = new Set([bone])
  for (const b of rig.bones) if (b.parent !== null && mine.has(b.parent)) mine.add(b.name)
  return Math.max(...rig.bones.filter((b) => mine.has(b.name)).map((b) => v3.dist(own.head, b.tail)))
}
/** Los dedos de una mano, o null si no los tiene. `palm`: hacia dónde mira la palma, más o menos. */
export function handOf(rig: Pick<RigDef, "bones">, bone: string, palm: Vec3): Hand | null {
  const by = new Map(rig.bones.map((b) => [b.name, b])), hand = by.get(bone)
  if (!hand) return null
  const kids = (name: string): Bone[] => rig.bones.filter((b) => b.parent === name), chains = kids(bone).map((b) => {
    const line = [b]
    for (let next = kids(b.name); next.length === 1 && line.length < 4; next = kids(next[0].name)) line.push(next[0])
    return line
  }).filter((l) => l.length >= 2 || kids(bone).length >= 3)
  if (chains.length < 2) return null
  // El pulgar: el que lo diga su nombre o, si no, el de un extremo que sale más cerca de la muñeca y menos hacia donde los demás
  const long = v3.norm(v3.sub(mean(chains.map((c) => c[c.length - 1].tail)), hand.head)), side = v3.norm(v3.cross(palm, long)), out = (c: Bone[]): number => v3.dot(v3.sub(c[0].head, hand.head), side), far = (c: Bone[]): number => v3.dot(v3.sub(c[0].head, hand.head), long), sorted = chains.toSorted((a, b) => out(a) - out(b))
  const named = chains.find((c) => /thumb|pulgar|pouce|daumen/i.test(c[0].name)), ends = [sorted[0], sorted[sorted.length - 1]], span = Math.max(1e-9, ...chains.map((c) => v3.dist(c[0].head, c[c.length - 1].tail)))
  const odd = (c: Bone[]): number => { const rest = chains.filter((x) => x !== c), way = v3.norm(mean(rest.map((x) => dirOf(x[0])))); return (far(rest.reduce((a, b) => (far(b) < far(a) ? b : a))) - far(c)) / span + 1 - v3.dot(way, dirOf(c[0])) }
  const thumb = named ?? (ends[0] === ends[1] ? undefined : ends.reduce((a, b) => (odd(b) > odd(a) ? b : a))), sure = named || (thumb && odd(thumb) > 0.12) ? thumb : undefined
  const flip = sure && out(sure) > 0 ? -1 : 1, rest = (flip > 0 ? sorted : sorted.toReversed()).filter((c) => c !== sure)
  // La palma de verdad: perpendicular al abanico que forman los dedos, hacia el lado que se ha dicho
  const spread = rest.length > 1 ? v3.sub(rest[0][0].head, rest[rest.length - 1][0].head) : side, normal = across(across(palm, v3.norm(mean(rest.map((c) => dirOf(c[0]))))), v3.norm(spread)), n = v3.len(normal) > 1e-6 ? v3.norm(normal) : palm
  const fingers = rest.map((c, k): Finger => ({ bones: c.map((b) => b.name), axes: c.map((b) => { const a = v3.cross(dirOf(b), n); return v3.len(a) > 1e-3 ? v3.norm(a) : v3.norm(v3.cross(dirOf(c[0]), n)) }), thumb: false, at: rest.length > 1 ? (2 * k) / (rest.length - 1) - 1 : 0 }))
  if (sure) {
    // El pulgar va hacia delante de la palma, a la altura de donde salen el índice y el corazón
    const base = mean(rest.slice(0, 2).map((c) => c[0].head)), goal = v3.add(base, v3.scale(n, 0.45 * span)), axes = sure.map((b): Vec3 => { const d = dirOf(b), way = across(v3.sub(goal, b.head), d); return v3.len(way) > 1e-6 ? v3.norm(v3.cross(d, v3.norm(way))) : v3.norm(v3.cross(d, n)) })
    fingers.unshift({ bones: sure.map((b) => b.name), axes, thumb: true, at: -1 })
  }
  return { bone, palm: n, fingers }
}

/** Lo que da de sí cada articulación, en grados: de la mano a la punta. */
const FULL = { finger: [85, 100, 65, 40], thumb: [38, 50, 65, 40] } as const
/** Cuánto está doblado cada dedo, de 0 (recto) a 1 (cerrado), del pulgar al meñique, y cuánto se abren en abanico (grados). */
export type Shape = { readonly bend: readonly number[]; readonly fan?: number }
export const SHAPES: { readonly [name: string]: Shape } = {
  open: { bend: [0, 0, 0, 0, 0], fan: 9 }, relaxed: { bend: [0.2, 0.22, 0.27, 0.31, 0.35] }, fist: { bend: [0.85, 1, 1, 1, 1] }, point: { bend: [0.75, 0.02, 0.95, 1, 1] }, thumb: { bend: [-0.25, 1, 1, 1, 1] },
  victory: { bend: [0.85, 0, 0, 1, 1], fan: 12 }, pinch: { bend: [0.62, 0.5, 0.3, 0.32, 0.36] }, horns: { bend: [0.85, 0, 1, 1, 0] }, one: { bend: [0.8, 0, 1, 1, 1] }, two: { bend: [0.85, 0, 0, 1, 1], fan: 6 }, three: { bend: [0.85, 0, 0, 0, 1], fan: 5 }, four: { bend: [0.85, 0, 0, 0, 0], fan: 5 },
  claw: { bend: [0.35, 0.5, 0.5, 0.5, 0.5], fan: 12 }, flat: { bend: [0.05, 0.02, 0.02, 0.02, 0.02] },
}
/** Cómo está cada hueso en reposo. */
export const restsOf = ({ bones }: Pick<RigDef, "bones">): Map<string, Quat> => { const { rest } = evalPose(bones, {}); return new Map(bones.map((b, i) => [b.name, rest[i]])) }
/** Lo que gira cada hueso de los dedos sobre su reposo. */
export type Curl = { readonly [bone: string]: Quat }

/** El giro de un hueso, como va en una pose: visto desde él mismo. */
const local = (rest: Quat, turn: Quat): Quat => qnorm(qmul(qconj(rest), qmul(turn, rest)))
/** Un dedo doblado esos grados en cada articulación, y abierto `fan` hacia su lado. */
function bentBy(hand: Hand, f: Finger, rests: ReadonlyMap<string, Quat>, degrees: readonly number[], fan: number, side: number): [string, Quat][] {
  return f.bones.map((name, k) => {
    const flex = qaxis(f.axes[k], degrees[k] ?? 0), open = k === 0 && fan ? qmul(qaxis(hand.palm, fan * side), flex) : flex
    return [name, local(rests.get(name)!, open)]
  })
}
/** Hacia qué lado (con el signo del giro alrededor de la palma) se abre el abanico en esta mano. */
function fanning(rig: Pick<RigDef, "bones">, hand: Hand): number {
  const by = new Map(rig.bones.map((b) => [b.name, b])), long = hand.fingers.filter((f) => !f.thumb)
  if (long.length < 2) return 1
  const a = by.get(long[0].bones[0])!, z = by.get(long[long.length - 1].bones[0])!
  return Math.sign(v3.dot(v3.cross(hand.palm, dirOf(a)), v3.sub(z.head, a.head))) || 1
}
/** Los grados de cada articulación de un dedo doblado así. Los dedos se cierran antes por la segunda articulación que por la punta. */
const degreesOf = (f: Finger, bend: number): number[] => f.bones.map((_, k) => (f.thumb ? FULL.thumb : FULL.finger)[Math.min(k, 3)] * (bend < 0 ? bend : Math.min(1, bend * [0.95, 1.08, 1][Math.min(k, 2)])))

/** Qué dedo es, de 0 (pulgar) a 4 (meñique). Con menos de cinco, cada uno hace lo del que tiene su sitio. */
export function slotOf(hand: Hand, f: Finger): number {
  const long = hand.fingers.filter((x) => !x.thumb)
  return f.thumb ? 0 : 1 + Math.round(long.length > 1 ? (long.indexOf(f) * 3) / (long.length - 1) : 1)
}
/** Un gesto en una mano: por su nombre, con lo doblado que va cada dedo o igual para todos. */
export function shaped(rig: Pick<RigDef, "bones">, rests: ReadonlyMap<string, Quat>, hand: Hand, { bend, fan = 0 }: Shape): Curl {
  const way = fanning(rig, hand), out: [string, Quat][] = []
  hand.fingers.forEach((f) => {
    const k = slotOf(hand, f), much = bend[Math.min(k, bend.length - 1)] ?? 0
    out.push(...bentBy(hand, f, rests, degreesOf(f, much), fan * (f.thumb ? 1.6 : 1), way * f.at))
  })
  return Object.fromEntries(out)
}

/**
 * Los dedos estirados en el plano de la palma (`palm`, hacia donde mira), estén como estén en reposo: muchas manos se modelan con ellos algo encogidos o
 * echados hacia atrás, y al juntar las palmas las yemas quedarían separadas. El pulgar, como en `thumb`.
 */
export function flattened(rig: Pick<RigDef, "bones">, rests: ReadonlyMap<string, Quat>, hand: Hand, palm: Vec3, thumb = 0.05): Curl {
  const by = new Map(rig.bones.map((b) => [b.name, b])), out: { [bone: string]: Quat } = {}
  for (const f of hand.fingers) {
    if (f.thumb) { Object.assign(out, Object.fromEntries(bentBy(hand, f, rests, degreesOf(f, thumb), 0, 1))); continue }
    let was: Quat = QI
    for (const name of f.bones) {
      const d = dirOf(by.get(name)!), flat = across(d, palm), turn = v3.len(flat) > 0.3 ? qbetween(d, v3.norm(flat)) : QI
      out[name] = local(rests.get(name)!, qmul(qconj(was), turn))
      was = turn
    }
  }
  return out
}
/** De una manera de tener los dedos a otra. Lo que falte en una, en reposo. */
export const blendCurl = (a: Curl, b: Curl, u: number): Curl => Object.fromEntries([...new Set([...Object.keys(a), ...Object.keys(b)])].map((k) => [k, qslerp(a[k] ?? QI, b[k] ?? QI, u)]))
/** Una pose con los dedos puestos así, en la medida en que mande. */
export const withCurl = (pose: Pose, curl: Curl, much: number): Pose => (much <= 0 ? pose : { ...pose, ...Object.fromEntries(Object.entries(curl).map(([bone, q]) => [bone, { ...pose[bone], q: much >= 1 ? q : qslerp(pose[bone]?.q ?? QI, q, much) }])) })

/** Qué tan metido en la cosa está un punto: metros hasta su superficie, negativos por dentro. */
export type Depth = (p: Vec3) => number
/** Cada cuánto se prueba un dedo al cerrarse, en grados. */
const STEP = 5
/** Un dedo que se está cerrando. `first`: lo que se ha girado el primer hueso antes de doblarse; `axes`: por dónde se dobla cada uno, con el dedo ya girado así. */
type Closing = { readonly bones: readonly Bone[]; readonly axes: readonly Vec3[]; readonly first: Quat; readonly most: readonly number[] }

/** Lo que mide de grueso un hueso de un dedo. */
const girth = (b: Bone, thick: ReadonlyMap<string, number>): number => thick.get(b.name) ?? 0.18 * v3.dist(b.head, b.tail)
/** Dobla un dedo, de la mano a la punta, hasta que toca. Devuelve los grados de cada articulación, si ha tocado y por dónde quedan sus nudillos y su punta. */
function shut({ bones, axes, first, most }: Closing, base: Vec3, turn: Quat, thick: ReadonlyMap<string, number>, depth: Depth): { deg: number[]; hit: boolean; stuck: boolean; joints: Vec3[]; tip: Vec3 } {
  const deg = bones.map(() => 0)
  let hit = false, stuck = false, joints: Vec3[] = []
  /** Lo que le falta para tocar, del hueso `from` a la punta. */
  const gap = (from: number): number => {
    let p = base, q = turn, least = Infinity
    joints = [base]
    bones.forEach((b, k) => {
      q = qmul(q, k ? qaxis(axes[k], deg[k]) : qmul(qaxis(axes[0], deg[0]), first))
      const line = qrot(q, v3.sub(b.tail, b.head)), r = girth(b, thick)
      // La punta del dedo es redonda: su último trozo se mira un poco antes del final
      if (k >= from) for (const u of k === bones.length - 1 ? [0.3, 0.6, 0.85] : [0.4, 0.75, 1]) least = Math.min(least, depth(v3.add(p, v3.scale(line, u))) - r)
      const next = bones[k + 1]
      joints.push((p = v3.add(p, next ? qrot(q, v3.sub(next.head, b.head)) : line)))
    })
    return least
  }
  bones.forEach((_, k) => {
    // Si ya empieza metido, se abre un poco hacia atrás
    for (let back = 0; k === 0 && gap(k) < 0 && back < 20; back += STEP) deg[k] = -back - STEP
    if (gap(k) < 0) { hit = true; if (k === 0) stuck = true; return }
    while (deg[k] < most[Math.min(k, 3)]) {
      const was = deg[k]
      deg[k] = Math.min(most[Math.min(k, 3)], was + STEP)
      if (gap(k) > 0) continue
      let lo = was, hi = deg[k]
      for (let n = 0; n < 7; n++) { deg[k] = (lo + hi) / 2; if (gap(k) > 0) lo = deg[k]; else hi = deg[k] }
      deg[k] = lo
      hit = true
      break
    }
  })
  gap(0)
  return { deg, hit, stuck, joints, tip: joints[joints.length - 1] }
}

/** Hacia dónde se prueba a poner el pulgar antes de cerrarlo: grados hacia delante de la palma y grados hacia los demás dedos. */
const OUT = [0, 15, 30, 45, 60], OVER = [-15, 0, 15, 30, 45, 60], ROLL = 50
/**
 * Cierra una mano sobre algo: cada articulación, de la mano a la punta, hasta que el dedo toca, y el pulgar enfrente de los demás. `at` y `turn`:
 * dónde está la muñeca y lo que ha girado la mano desde el reposo. `thick`: el grueso de cada hueso. Los que no encuentran nada se quedan a medio cerrar.
 */
export function closeOn(rig: Pick<RigDef, "bones">, rests: ReadonlyMap<string, Quat>, hand: Hand, at: Vec3, turn: Quat, thick: ReadonlyMap<string, number>, depth: Depth): { curl: Curl; touching: number } {
  const by = new Map(rig.bones.map((b) => [b.name, b])), wrist = by.get(hand.bone)!.head, out: [string, Quat][] = [], put = (p: Vec3): Vec3 => v3.add(at, qrot(turn, v3.sub(p, wrist))), tips: Vec3[] = [], rods: { a: Vec3; b: Vec3; r: number }[] = []
  let touching = 0
  const long = hand.fingers.filter((f) => !f.thumb), thumb = hand.fingers.find((f) => f.thumb), bonesOf = (f: Finger): Bone[] => f.bones.map((n) => by.get(n)!)
  for (const f of long) {
    const bones = bonesOf(f), s = shut({ bones, axes: f.axes, first: QI, most: FULL.finger }, put(bones[0].head), turn, thick, depth)
    if (s.hit) touching++, tips.push(s.tip), bones.forEach((b, k) => rods.push({ a: s.joints[k], b: s.joints[k + 1], r: girth(b, thick) }))
    out.push(...bentBy(hand, f, rests, s.hit ? s.deg : degreesOf(f, 0.6), 0, 0))
  }
  if (thumb) {
    const bones = bonesOf(thumb), d = dirOf(bones[0]), base = put(bones[0].head), size = v3.dist(bones[0].head, bones[bones.length - 1].tail), knuckles = mean(long.map((f) => bonesOf(f)[0].head)), last = bonesOf(long[long.length - 1])[0].head
    // Hacia los demás dedos: del índice al meñique; con uno solo, de donde sale el pulgar a donde sale él
    const row = long.length > 1 ? v3.sub(last, bonesOf(long[0])[0].head) : v3.sub(last, bones[0].head), over = v3.norm(across(row, hand.palm))
    // Ni la cosa ni los otros dedos se atraviesan: se pone encima de ellos
    // El hueso de la base va dentro de la palma: lo que cuenta es lo gordo que es el dedo
    const slim = new Map(thick).set(bones[0].name, Math.min(girth(bones[0], thick), 1.15 * girth(bones[1] ?? bones[0], thick)))
    const solid: Depth = (p) => Math.min(depth(p), ...rods.map(({ a, b, r }) => { const d = v3.sub(b, a), u = Math.max(0, Math.min(1, v3.dot(v3.sub(p, a), d) / (v3.dot(d, d) || 1))); return v3.dist(p, v3.add(a, v3.scale(d, u))) - r }))
    // El medio de lo que tiene delante la palma: de donde empieza a donde acaba, en línea recta
    const from = v3.lerp(wrist, knuckles, 0.9), inside: number[] = []
    for (let n = 0; n <= 40; n++) { const t = (n / 40) * 1.6 * size; if (depth(put(v3.add(from, v3.scale(hand.palm, t)))) < 0.01 * size) inside.push(t) }
    const middle = v3.add(from, v3.scale(hand.palm, inside.length ? (inside[0] + inside[inside.length - 1]) / 2 : 0.4 * size)), center = put(middle), reach = tips.length ? v3.sub(mean(tips), center) : null, wide = reach ? v3.len(reach) || 1 : 1
    // Algo tan fino que los dedos le dan la vuelta: el pulgar se cierra encima de los dos primeros
    const over2 = rods.filter((_, k) => k % 3 === 1).slice(0, 2).map(({ a, b }) => v3.lerp(a, b, 0.5)), lid = reach && wide < 0.42 * size && over2.length ? mean(over2) : null
    let best: { price: number; turns: Quat[]; hit: boolean } | null = null
    for (const a of OUT) for (const b of OVER) {
      const way = qrot(qaxis(v3.norm(v3.cross(d, hand.palm)), a), d), side = v3.cross(way, over), first = v3.len(side) > 1e-6 ? qaxis(v3.norm(side), b) : QI, dir = qrot(first, way), swing = qbetween(d, dir)
      // Que se doble hacia la cosa: gira sobre sí mismo lo que da un pulgar
      const curl = qrot(swing, v3.cross(thumb.axes[0], d)), want = across(v3.sub(middle, v3.add(bones[0].head, v3.scale(dir, 0.6 * size))), dir)
      let roll = 0
      if (v3.len(want) > 1e-6) roll = Math.max(-ROLL, Math.min(ROLL, Math.atan2(v3.dot(v3.cross(curl, want), dir), v3.dot(curl, want)) / RAD))
      const set = qmul(qaxis(dir, roll), swing), bend = qrot(set, thumb.axes[0]), s = shut({ bones, axes: [bend, ...thumb.axes.slice(1)], first: set, most: FULL.thumb }, base, turn, slim, solid)
      // Enfrente de las otras puntas y tan lejos del medio como ellas: ni encima ni metido en una taza
      const facing = lid ? Math.min(2, v3.dist(s.tip, lid) / (0.45 * size)) : reach ? Math.max(0, Math.min(2, v3.dot(v3.sub(s.tip, center), reach) / wide / wide + 1)) : 0, price = (s.stuck ? 3 : s.hit ? 0 : 1) + 0.7 * facing + (0.15 * a) / 60 + (0.2 * Math.abs(b)) / 60 + (0.15 * Math.abs(roll)) / ROLL + 0.1 * Math.max(0, -s.deg[0] / 20)
      if (!best || price < best.price - 1e-9) best = { price, hit: s.hit && !s.stuck, turns: s.deg.map((x, k) => (k ? qaxis(thumb.axes[k], x) : qmul(qaxis(bend, x), set))) }
    }
    if (best!.hit) touching++, thumb.bones.forEach((name, k) => out.push([name, local(rests.get(name)!, best!.turns[k])]))
    else out.push(...bentBy(hand, thumb, rests, degreesOf(thumb, 0.6), 0, 0))
  }
  return { curl: Object.fromEntries(out), touching }
}
