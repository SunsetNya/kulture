// Cosas que caen: apoyar de verdad lo que ya está en la escena, y montones o pilas de copias. El resultado es una postura
// quieta en la que nada flota ni se mete en nada. Con `record` queda además la caída, como un movimiento más de la escena.

import { type Box, type Mat4, type Vec3, boxCenter, boxSize, boxUnion, boxValid, emptyBox, m4, r3, rv, v3 } from "../math/vec.ts"
import { type Tx, defineOp, runOp } from "../core/ops.ts"
import { S, validate } from "../core/schema.ts"
import { KultureError } from "../core/errors.ts"
import { type Obj, type State, descendants, evaluatedMesh, isShown, worldBox, worldMatrix } from "../core/doc.ts"
import { FOREVER, type Move, isRiding, rigid as turnOnly } from "../core/motion.ts"
import { memo } from "../core/memo.ts"
import { Field, type Placeds, forcesFor } from "../core/force.ts"
import { stateAtTime, timeLength } from "../core/time.ts"
import { liveTools } from "../core/live.ts"
import type { PolyMesh } from "../mesh/mesh.ts"
import { box as boxMesh } from "../mesh/primitives.ts"
import { rnd } from "../mesh/scatter.ts"
import type { Body, Shape } from "../physics/shape.ts"
import { type Path, Recorder } from "../physics/record.ts"
import type { World } from "../physics/world.ts"
import { type Mouth, mouthOf } from "../physics/mouth.ts"
import { type Quat, qaxis, qbetween, qconj, qfromAxes, qmul, qnorm, qrot } from "../rig/rig.ts"
import { copyTree } from "./object.ts"
import { goers, jointParams, link } from "./linked.ts"
import { BREAKS, type Breaking, breakParams, breakable, putShards, shardsOf } from "./shatter.ts"
import { lazily } from "../core/lazy.ts"

const shapeLater = lazily(import.meta.url)<typeof import("../physics/shape.ts")>("../physics/shape.ts")
const worldLater = lazily(import.meta.url)<typeof import("../physics/world.ts")>("../physics/world.ts")

/** Cómo se llama en las respuestas el suelo que no es de ningún objeto. */
const GROUND = "(suelo)"

const motionParams = {
  friction: S.num("Rozamiento: 0.05 hielo, 0.3 metal pulido o fruta, 0.5 madera, 0.9 goma.", { default: 0.5, min: 0, max: 3 }),
  bounce: S.num("Rebote, de 0 a 0.9. Más rebote, más desorden.", { default: 0, min: 0, max: 0.9 }),
  seconds: S.num("Segundos de caída como mucho. Acaba antes si todo se para.", { default: 8, min: 0.2, max: 60 }),
}

const filmParams = {
  record: S.bool("Guarda la caída como animación: se ve caer en la escena desde el segundo `start`, y en el documento sigue donde estaba. Sin él, solo queda cómo acaba.", { default: false }),
  start: S.num("Con record: en qué segundo empieza. Por defecto, cuando acabe lo que ya se moviera. Si alguien lo lleva en la mano, ahí lo suelta, y sale con la velocidad que tuviera.", { optional: true, min: 0, max: 3600 }),
}

/** Una escena a la que preguntar: la del lote, o cómo está en un segundo de la animación. */
export type View = { readonly state: State; readonly objects: ReadonlyMap<string, Obj>; readonly scene: State["scene"]; obj(id: string): Obj }
export const viewAt = (tx: Tx, t: number): View => {
  const state = stateAtTime(tx.state, t)
  return { state, objects: state.objects, scene: state.scene, obj: (id) => state.objects.get(tx.obj(id).id)! }
}

// ------------------------------------------------------------------ de objetos a cuerpos

/** Las mallas de una pieza que chocan. Las fibras (pelo, césped) van con ella, pero no paran nada. */
function solids(tx: View, root: Obj): Obj[] {
  const all = [root, ...descendants(tx.state, root.id)].filter((o) => o.kind === "mesh" && o.mesh?.nf), seen = all.filter((o) => isShown(tx.state, o, root.id))
  // La herramienta de una booleana viva cuelga oculta de su objeto y no es parte de él
  const tools = new Set(seen.length ? [] : [...liveTools(tx.objects).values()].flat()), list = seen.length ? seen : all.filter((o) => !tools.has(o.id))
  const hard = list.filter((o) => !o.tags.includes("strands"))
  return hard.length ? hard : list
}

const meshIds = new WeakMap<PolyMesh, number>()
let meshCount = 0
const idOf = (m: PolyMesh): number => {
  let id = meshIds.get(m)
  if (id === undefined) meshIds.set(m, (id = ++meshCount))
  return id
}

/** Un objeto con todo lo que cuelga de él, como una sola pieza rígida. */
type Rigid = {
  root: Obj
  shape: Shape
  /** Su postura de partida, sin escala: la forma está medida en estos ejes. */
  frame: Mat4
  q: Quat
  scale: number
}

/** Las mallas de una pieza, medidas en sus ejes, y su postura. */
type Solid = { list: { mesh: PolyMesh; world: Mat4 }[]; frame: Mat4 }
function solid(tx: View, root: Obj, scale = 1): Solid {
  const parts = solids(tx, root)
  if (!parts.length) throw new KultureError("wrong_kind", `"${root.id}" no tiene geometría que pueda caer.`, { path: "target", hint: "Hace falta una malla, o un grupo con mallas dentro." })
  const { t, r } = m4.decompose(worldMatrix(tx.state, root)), frame = m4.compose(t, r, [1, 1, 1]), into = m4.mul(m4.scaling([scale, scale, scale]), m4.invert(frame))
  return { list: parts.map((o) => ({ mesh: evaluatedMesh(o), world: m4.mul(into, worldMatrix(tx.state, o)) })), frame }
}
/** Saca la forma de una pieza. Las que son iguales (copias, aunque estén giradas) la comparten: calcularla es lo caro. */
function shaped({ list }: Solid, id: string, cache: Map<string, Shape>): Shape {
  const key = list.map((p) => `${idOf(p.mesh)}:${p.world.map((v) => Math.round(v * 1e6)).join()}`).join("|")
  let shape = cache.get(key) ?? null
  if (!shape) shape = shapeLater().shapeOf(list)
  if (!shape) throw new KultureError("bad_params", `"${id}" no tiene ninguna cara con superficie.`, { path: "target" })
  cache.set(key, shape)
  return shape
}
const turnOf = (frame: Mat4): Quat => qfromAxes([frame[0], frame[1], frame[2]], [frame[4], frame[5], frame[6]], [frame[8], frame[9], frame[10]])
function rigid(tx: View, root: Obj, cache: Map<string, Shape>, scale = 1): Rigid {
  const s = solid(tx, root, scale)
  return { root, shape: shaped(s, root.id, cache), frame: s.frame, q: turnOf(s.frame), scale }
}

/** Matriz que lleva los ejes de una forma a donde está ahora su cuerpo. */
function poseOf(w: World, i: number, shape: Shape): Mat4 {
  const R = w.R, q = i * 9, X = w.X, o = i * 3
  if (!Number.isFinite(X[o] + X[o + 1] + X[o + 2] + R[q])) throw new KultureError("internal", "La simulación se ha desbocado y no se ha guardado nada.", { hint: "Prueba con menos piezas, o separándolas antes de soltarlas." })
  return m4.mul([R[q], R[q + 1], R[q + 2], 0, R[q + 3], R[q + 4], R[q + 5], 0, R[q + 6], R[q + 7], R[q + 8], 0, X[o], X[o + 1], X[o + 2], 1], m4.translation(v3.scale(shape.center, -1)))
}

const tidy = (v: Vec3, k: number): Vec3 => v.map((x) => Math.round(x * k) / k || 0) as Vec3

/** Girar algo dentro de un grupo estirado en un solo eje lo deformaría: se avisa antes de empezar. */
export function needsRigidParent(tx: View, o: Obj): void {
  if (!o.parent) return
  const P = worldMatrix(tx.state, tx.obj(o.parent)), x: Vec3 = [P[0], P[1], P[2]], y: Vec3 = [P[4], P[5], P[6]], z: Vec3 = [P[8], P[9], P[10]], l = [x, y, z].map(v3.len), big = Math.max(...l), skew = Math.max(Math.abs(v3.dot(x, y)), Math.abs(v3.dot(y, z)), Math.abs(v3.dot(x, z)))
  if (big - Math.min(...l) > 1e-4 * big || skew > 1e-4 * big * big) throw new KultureError("unsupported", `"${o.id}" cuelga de "${o.parent}", que está estirado más en un eje que en otro: al girar se deformaría.`, { hint: "Suéltalo antes con object.parent sin `parent`.", example: { op: "object.parent", target: o.id, parent: null } })
}

/** Aplica a un objeto un movimiento dado en el mundo. Su escala no cambia. */
export function carry(tx: Tx, o: Obj, M: Mat4): void {
  const P = o.parent ? worldMatrix(tx.state, tx.obj(o.parent)) : null, L = P ? m4.mul(m4.invert(P), m4.mul(M, P)) : M
  tx.update(o.id, { t: tidy(m4.point(L, o.t), 1e7), r: tidy(m4.toEuler(m4.mul(L, m4.rotationEuler(o.r))), 1e6) })
}

/** Los objetos de una lista, sin los que ya cuelgan de otro de ella. */
export function topmost(tx: View, ids: string[]): Obj[] {
  const list = [...new Set(ids)].map((id) => tx.obj(id)), under = (o: Obj): boolean => {
    for (let p = o.parent; p; p = tx.objects.get(p)?.parent ?? null) if (ids.includes(p)) return true
    return false
  }
  return list.filter((o) => !under(o))
}
export const family = (tx: View, roots: Obj[]): Set<string> => new Set(roots.flatMap((o) => [o.id, ...descendants(tx.state, o.id).map((d) => d.id)]))

// ------------------------------------------------------------------ lo que no se mueve

type Stage = { w: World; names: string[]; ground: number; floor: number; reach: Box }
/** Lo quieto que hay alrededor de una caída, sin más que datos. */
type Around = { near: { id: string; mesh: PolyMesh; world: Mat4; box: Box }[]; ground: number; reach: Box; side: number; zone: Box }

/** Lo que hay quieto alrededor de `zone`, que es por donde va a caer algo. */
function surroundings(tx: View, o: { moving: Set<string>; against?: string[]; zone: Box }): Around {
  const chosen = o.against && family(tx, o.against.map((id) => tx.obj(id)))
  const still = [...tx.objects.values()].filter((x) => x.kind === "mesh" && x.mesh?.nf && !o.moving.has(x.id) && (chosen ? chosen.has(x.id) : isShown(tx.state, x) && !x.tags.includes("strands"))).map((x) => ({ x, box: worldBox(tx.state, x) })).filter((s) => boxValid(s.box))
  const ground = tx.scene.floorHeight ?? still.reduce((z, s) => Math.min(z, s.box.min[2]), 0)
  const { min, max } = o.zone, side = Math.max(1, 2 * Math.max(...boxSize(o.zone)), 1.5 * (max[2] - ground)), reach: Box = { min: [min[0] - side, min[1] - side, Math.min(ground, min[2]) - 1], max: [max[0] + side, max[1] + side, max[2] + side] }
  const near = still.filter(({ box }) => [0, 1, 2].every((k) => box.min[k] <= reach.max[k] && box.max[k] >= reach.min[k]))
  return { near: near.map(({ x, box }) => ({ id: x.id, mesh: evaluatedMesh(x), world: worldMatrix(tx.state, x), box })), ground, reach, side, zone: o.zone }
}
/** Monta el mundo con lo quieto y un suelo que no se acaba. */
function stage({ near, ground, reach, side, zone }: Around, o: { room: number; friction: number; bounce: number; film: boolean }): Stage {
  const w = new (worldLater().World)({ capacity: near.length + 1 + o.room, friction: o.friction, bounce: o.bounce, film: o.film }), names: string[] = []
  w.reach = reach
  for (const { id, box, ...part } of near) {
    let body: Body | undefined
    names[w.addStill({ box, build: (around, step, samples) => shapeLater().shapeOf((body ??= shapeLater().bodyOf([part])), { region: around, step, samples }) })] = id
  }
  const [cx, cy] = boxCenter(zone), far = side * 100, slab = { mesh: boxMesh([2 * far, 2 * far, 1]), world: m4.translation([cx, cy, ground - 0.5]) }
  const floor = w.addStill({ box: { min: [cx - far, cy - far, ground - 1], max: [cx + far, cy + far, ground] }, build: (around, step, samples) => shapeLater().shapeOf([slab], { region: around, step, samples }) })
  names[floor] = GROUND
  return { w, names, ground, floor, reach }
}

/** Las fuerzas de la escena que nota cada cosa, cada lista hecha una vez. */
function fieldsOf(state: State, start: number, seconds: number): (id: string) => Field | null {
  const known = new Map<string, Field | null>()
  return (id) => {
    const of = forcesFor(state, id, start, seconds), key = of ? JSON.stringify(of) : ""
    let f = known.get(key)
    if (f === undefined) known.set(key, (f = of && new Field(of)))
    return f
  }
}

/** En qué se apoya un cuerpo. El suelo sin objeto solo se nombra si no hay nada más. */
function restsOn(st: Stage, i: number): string[] {
  const list = [...new Set(st.w.supports(i))].map((j) => st.names[j]).filter((n) => n !== undefined)
  return list.length > 1 ? list.filter((n) => n !== GROUND) : list
}

/** Unas piezas que se dejan caer hasta que se apoyan, sin empujarlas ni grabarlas. Todo de lo que depende, y nada más. */
type Fall = { around: Around; bodies: (Solid & { id: string; density: number; forces: Placeds | null })[]; seconds: number; friction: number; bounce: number }
type Landed = {
  /** Por cada pieza: el movimiento que la lleva a su sitio, en qué se apoya, y si ha acabado más abajo de donde cayó. */
  moves: Mat4[]
  on: string[][]
  low: boolean[]
  still: boolean
  depth: number
  /** Lo más pequeño que cae, y lo que ha tardado. */
  small: number
  time: number
  restless: string[]
}
/** La caída de `object.drop` cuando solo importa cómo queda. La misma no se calcula dos veces (core/memo.ts). */
const land = (fall: Fall): Landed => memo("caida", fall, () => {
  const { bodies, seconds } = fall, cache = new Map<string, Shape>(), shapes = bodies.map((b) => shaped(b, b.id, cache)), st = stage(fall.around, { room: bodies.length, friction: fall.friction, bounce: fall.bounce, film: false }), { w } = st, first = w.n
  bodies.forEach((b, k) => { st.names[w.add({ shape: shapes[k], at: m4.point(b.frame, shapes[k].center), q: turnOf(b.frame), v: [0, 0, 0], w: [0, 0, 0], density: b.density, field: b.forces && new Field(b.forces) })] = b.id })
  // Lo que asoma por debajo del suelo de la escena, sube
  const all = bodies.map((_, k) => first + k)
  for (const i of all) w.X[i * 3 + 2] += Math.max(0, st.ground - w.boxOf(i)[2])
  // Una caída larga solo añade desorden: cada pieza empieza justo encima de lo que le espera
  for (const i of [...all].sort((a, b) => w.boxOf(a)[2] - w.boxOf(b)[2])) w.lower(i)
  const heights = all.map((i) => w.boxOf(i)[2])
  w.settle(seconds, 0)
  const { still, depth } = w.finish(seconds - w.time)
  return {
    moves: all.map((i, k) => m4.mul(poseOf(w, i, shapes[k]), m4.invert(bodies[k].frame))), on: all.map((i) => restsOn(st, i)), low: all.map((i, k) => w.boxOf(i)[2] < heights[k] - Math.max(0.02, 0.4 * shapes[k].radius)),
    still, depth, small: w.small, time: w.time, restless: w.restless().map((i) => st.names[i] ?? "algún trozo"),
  }
})

/** Los grados que ha volcado algo desde como estaba de pie. */
const tiltOf = (M: Mat4): number => Math.round((Math.acos(Math.min(1, Math.max(-1, M[10]))) * 180) / Math.PI)
/** Lo que hay que saber de cómo ha acabado una caída. `fell`: lo que no se aguanta donde cayó. */
function told(tx: Tx, { still, depth, small, restless }: Pick<Landed, "still" | "depth" | "small" | "restless">, fell: string[]): void {
  if (!still) tx.warnings.push(`${quote([...new Set(restless)])}: aún se movía al acabar. Sube \`seconds\`, o más rozamiento.`)
  if (fell.length) tx.warnings.push(`${quote(fell)}: no se aguanta donde ha caído y ha acabado más abajo.`)
  if (depth > Math.max(5e-4, 0.03 * small)) tx.warnings.push(`Alguna pieza queda metida ${r3(depth * 1000)} mm en otra: no había sitio para todas.`)
}

// ------------------------------------------------------------------ la caída, como movimiento

/** Cómo se llama una caída si no se dice. */
export const FALL = "caer"
/** Lo que se mira hacia atrás para saber a qué velocidad iba algo cuando se suelta. */
const JUST = 1 / 120

/** El movimiento de un objeto que cae desde donde está en `view`. `center`: su centro de masas ahí, en el mundo. */
export function falling(view: View, o: Obj, center: Vec3, { from, to, path }: { from: number; to: number; path: Path }, name: string, start: number): Move {
  const back = o.parent ? m4.invert(worldMatrix(view.state, view.obj(o.parent))) : m4.identity(), turn = turnOnly(back), flip = m4.det3(back) < 0 ? -1 : 1, q0 = qconj(path.turn[0])
  const dir = (v: Vec3): Vec3 => tidy(m4.dir(back, v), 1e7)
  return {
    name, start: start + from, end: start + to, ease: "linear",
    fall: {
      about: tidy(m4.point(m4.invert(worldMatrix(view.state, o)), center), 1e7), t: path.t.map((t) => Math.round(t * 1e6) / 1e6), at: path.at.map((p) => dir(v3.sub(p, center))), go: path.go.map(([a, b]) => [dir(a), dir(b)] as const),
      turn: path.turn.map((q) => { const d = qnorm(qmul(q, q0)), a = v3.scale(m4.dir(turn, [d[0], d[1], d[2]]), flip); return [...a, d[3]].map((v) => Math.round(v * 1e7) / 1e7 || 0) as Quat }),
    },
  }
}

/** Hasta cuándo se mueve algo por lo que ya se le ha mandado. Lo que va en una mano y no se suelta no acaba. */
export function busyUntil(o: Obj): number {
  const moves = (o.motion?.moves ?? []).filter((m) => m.bone === undefined), held = moves.find((m) => m.held && !moves.some((x) => x.start > m.start) && m.end >= FOREVER)
  if (held) throw new KultureError("bad_params", `"${o.id}" va cogido de "${held.held!.on}" y nadie lo suelta: di en qué segundo cae.`, { path: "start", example: { op: "object.drop", target: o.id, record: true, start: r3(held.start + 1) } })
  return Math.max(0, ...moves.map((m) => m.end))
}
/**
 * Deja libre algo que va a caer en el segundo `t`: quien lo lleve lo suelta, y lo que ya se estuviera moviendo tiene que haber acabado.
 * Devuelve quién lo llevaba.
 */
export function release(tx: Tx, o: Obj, t: number): string[] {
  const moves = o.motion?.moves ?? [], going = moves.find((m) => m.bone === undefined && !m.held && m.start < t - 1e-6 && m.end > t + 1e-6)
  if (going) throw new KultureError("bad_params", `"${o.id}" aún se está moviendo en el segundo ${r3(t)}: «${going.name}» dura hasta el ${r3(going.end)}.`, { path: "start", hint: "Que caiga cuando acabe, o acorta ese movimiento.", example: { op: "object.drop", target: o.id, record: true, start: r3(going.end) } })
  const by = moves.filter((m) => m.held && m.start < t && m.end >= t).map((m) => m.held!.on)
  if (moves.some((m) => m.held && m.start < t && m.end > t)) tx.update(o.id, { motion: { ...o.motion, moves: moves.map((m) => (m.held && m.start < t && m.end > t ? { ...m, end: t } : m)) } })
  // Las manos que lo seguían vuelven a lo suyo
  const all = family(tx, [o])
  for (const x of [...tx.objects.values()]) {
    if (!x.rig) continue
    const hands = new Set((x.motion?.moves ?? []).filter((m) => m.bone !== undefined && isRiding(m.goal) && all.has(m.goal.on) && m.start < t).map((m) => m.bone!)), loose = [...hands].filter((b) => isRiding((x.motion!.moves ?? []).filter((m) => m.bone === b && m.goal !== undefined && m.start < t).sort((a, c) => a.start - c.start).at(-1)?.goal))
    if (loose.length) by.push(x.id)
    if (loose.length) runOp(tx, tx.state, { op: "anim.pose", target: x.id, name: `soltar ${o.id}`, start: t, duration: 0.4, bones: Object.fromEntries(loose.map((b) => [b, { reach: null }])) }, `Soltar "${o.id}"`, new Set([x.id, o.id]))
  }
  return [...new Set(by)].filter((id) => tx.objects.has(id))
}
const originOf = (view: View, o: Obj): Vec3 => m4.point(worldMatrix(view.state, o), [0, 0, 0])
/** Lo que se mueve entre esos segundos sin ser de lo que cae: solo lo que tiene cuerpo, y como mucho unos pocos. */
export function movingBy(tx: Tx, falls: Set<string>, from: number, to: number): string[] {
  const a = stateAtTime(tx.state, from), b = stateAtTime(tx.state, to)
  return [...a.objects.values()].filter((o) => o.kind === "mesh" && o.mesh && !falls.has(o.id) && isShown(a, o) && b.objects.get(o.id) !== o && worldMatrix(a, o).some((v, i) => Math.abs(v - worldMatrix(b, b.objects.get(o.id)!)[i]) > 1e-4)).slice(0, 4).map((o) => o.id)
}
/** A qué velocidad va un cuerpo en el segundo `t`, por lo que se movía hasta entonces. */
function speedAt(tx: Tx, b: Rigid, t: number): { v: Vec3; w: Vec3 } | null {
  if (t < JUST) return null
  const s = stateAtTime(tx.state, t - JUST), d = m4.decompose(worldMatrix(s, s.objects.get(b.root.id)!)), was = m4.compose(d.t, d.r, [1, 1, 1]), v = v3.scale(v3.sub(m4.point(b.frame, b.shape.center), m4.point(was, b.shape.center)), 1 / JUST)
  const q = qnorm(qmul(b.q, qconj(qfromAxes([was[0], was[1], was[2]], [was[4], was[5], was[6]], [was[8], was[9], was[10]])))), sin = Math.hypot(q[0], q[1], q[2]), w = v3.scale([q[0], q[1], q[2]], sin > 1e-9 ? ((q[3] < 0 ? -2 : 2) * Math.atan2(sin, Math.abs(q[3]))) / sin / JUST : 0)
  return v3.len(v) > 1e-3 || v3.len(w) > 1e-2 ? { v, w } : null
}

/** Lo que ha quedado de algo que se ha roto. */
type Wreck = { time: number; speed: number; bits: { body: number; mesh: PolyMesh; shape: Shape }[] }
/** Cómo y a qué velocidad se rompe lo que cae, y cuáles. */
function breaking(tx: Tx, asked: unknown, roots: readonly Obj[]): { p: Breaking; speed: number; ids: string[] } | null {
  if (asked === undefined || asked === false) return null
  if (asked !== true && (typeof asked !== "object" || asked === null || Array.isArray(asked))) throw new KultureError("bad_params", "`shatters` es true o { like, pieces, speed… }.", { path: "shatters", received: asked, example: { shatters: { like: "glass" } } })
  const p = validate(asked === true ? {} : (asked as Record<string, unknown>), { ...breakParams, speed: S.num("A qué velocidad de choque se rompe, en m/s.", { optional: true, min: 0.01 }), only: S.refs("Cuáles se rompen.", { optional: true }) }) as Breaking & { speed?: number; only?: string[] }, ids = p.only ? p.only.map((id) => tx.obj(id).id) : roots.map((o) => o.id), odd = ids.find((id) => !roots.some((o) => o.id === id))
  if (odd !== undefined) throw new KultureError("bad_params", `"${odd}" no es de lo que cae.`, { path: "shatters.only", hint: `Caen: ${roots.map((o) => o.id).slice(0, 12).join(", ")}.` })
  for (const id of ids) breakable(tx, tx.obj(id))
  return { p, speed: p.speed ?? BREAKS[p.like].speed, ids }
}

/** Un vector para todas las piezas, o el de cada una por su nombre. */
export function each(v: unknown, path: string): (id: string, all: readonly string[]) => Vec3 {
  const vec = (x: unknown): x is Vec3 => Array.isArray(x) && x.length === 3 && x.every((n) => typeof n === "number" && Number.isFinite(n)), example = { [path]: [1, 0, 0] }
  if (v === undefined) return () => [0, 0, 0]
  if (vec(v)) return () => v
  if (typeof v !== "object" || v === null || Array.isArray(v) || !Object.values(v).every(vec)) throw new KultureError("bad_params", `\`${path}\` es [x, y, z], o { pieza: [x, y, z] }.`, { path, received: v, example })
  return (id, all) => {
    const odd = Object.keys(v).find((k) => !all.includes(k))
    if (odd !== undefined) throw new KultureError("bad_params", `En \`${path}\`, "${odd}" no es de lo que cae.`, { path, hint: `Caen: ${all.slice(0, 12).join(", ")}.` })
    return (v as Record<string, Vec3>)[id] ?? [0, 0, 0]
  }
}

export function densities(v: unknown): (id: string, all: readonly string[]) => number {
  if (v === undefined || typeof v === "number") return () => 1
  if (typeof v !== "object" || v === null || Array.isArray(v) || !Object.values(v).every((x) => typeof x === "number" && x >= 1e-3 && x <= 1e3)) throw new KultureError("bad_params", "`density` es { pieza: número }, de 0.001 a 1000.", { path: "density", received: v, example: { density: { bola: 8 } } })
  return (id, all) => {
    const odd = Object.keys(v).find((k) => !all.includes(k))
    if (odd !== undefined) throw new KultureError("bad_params", `En \`density\`, "${odd}" no es de lo que cae.`, { path: "density", hint: `Caen: ${all.slice(0, 12).join(", ")}.` })
    return (v as Record<string, number>)[id] ?? 1
  }
}

const quote = (ids: string[], most = 6): string => ids.slice(0, most).map((id) => `"${id}"`).join(", ") + (ids.length > most ? ` y ${ids.length - most} más` : "")

defineOp({
  name: "object.drop",
  label: "Dejar caer",
  summary: "Deja caer objetos con su peso hasta que se quedan quietos, apoyados de verdad en lo que tengan debajo y entre ellos: un libro inclinado sobre otros, una silla volcada, fruta en un cuenco, una taza en su plato. Un grupo (o un objeto con hijos) cae entero, como una sola pieza. Choca con su forma exacta: lo hueco es hueco. Sin nada debajo, cae al suelo de la escena.",
  params: {
    target: S.refs("Qué cae: objetos o grupos. Con varios, caen a la vez y chocan entre sí."),
    against: S.refs("Con qué choca, además del suelo. Por defecto, con todo lo visible.", { optional: true }),
    push: S.any("Empujón de salida en m/s: [1.5, 0, 0] lo lanza hacia +X. Con varias piezas, a cada una el suyo: { bola: [2, 0, 0] }.", { optional: true }),
    spin: S.any("Giro de salida en grados por segundo alrededor de [x, y, z]: [0, 200, 0] lo vuelca hacia +X. También { pieza: [x, y, z] }.", { optional: true }),
    density: S.any("Lo que pesa cada una para su tamaño, comparado con las demás: { bola: 8 } si es de hierro entre cajas de madera, { globo: 0.1 }.", { optional: true }),
    ...jointParams,
    shatters: S.any(`Se rompe al chocar: true, o { like, pieces, speed, rough, inside, only }. like: ${Object.keys(BREAKS).join(", ")}. speed: a qué velocidad de choque (m/s). only: cuáles, si no son todas. Al golpe desaparece entera y saltan sus trozos, menudos donde ha dado.`, { optional: true }),
    ...motionParams,
    ...filmParams,
    name: S.str("Con record: nombre de la caída. Repetirlo la cambia; anim.delete { move } la quita.", { optional: true }),
  },
  ahead: { home: import.meta.url, leaves: "place", worth: (p) => !p.record && p.start === undefined && !p.shatters },
  examples: [{ target: ["manzana", "pera", "naranja"], friction: 0.3 }, { target: "silla", push: [0.6, 0, 0], spin: [0, 160, 0] }, { target: "pelota", bounce: 0.7, record: true, start: 1 },
    { target: "puerta", joints: [{ between: ["puerta", "marco"], type: "hinge", at: "left", axis: "z", limits: [0, 110] }], spin: [0, 0, 90], record: true },
    { target: "jarron", shatters: { like: "ceramic", inside: "barro" }, record: true, start: 1 },
    { target: ["eslabon", "eslabon.2", "bola"], joints: ["chain", { between: ["eslabon", null], type: "ball", at: "top" }], record: true }],
  run(tx, p) {
    const film = p.record || p.start !== undefined, name = p.name ?? FALL, pushOf = each(p.push, "push"), spinOf = each(p.spin, "spin"), heavy = densities(p.density)
    // La de antes con ese nombre se rehace
    const smash = breaking(tx, p.shatters, topmost(tx, p.target))
    if (film) for (const id of p.target as string[]) for (const x of [...tx.objects.values()]) if (x.tags.includes(`trozos de ${tx.obj(id).id}`)) tx.remove(x.id)
    if (film) for (const o of topmost(tx, p.target)) if (o.motion?.moves?.some((m) => m.name === name && m.fall)) tx.update(o.id, { motion: { ...o.motion, moves: o.motion.moves.filter((m) => m.name !== name || !m.fall) } })
    const start = film ? (p.start ?? Math.max(0, ...topmost(tx, p.target).map(busyUntil))) : 0
    const hands = film ? topmost(tx, p.target).flatMap((o) => release(tx, o, start)) : []
    const at: View = film ? viewAt(tx, start) : tx, roots = topmost(at, p.target)
    if (roots.length > 400) throw new KultureError("bad_params", `Son ${roots.length} piezas (máximo 400).`, { path: "target", hint: "Lo que deba caer junto, en un grupo: cuenta como una pieza." })
    for (const o of roots) needsRigidParent(at, o)
    const moving = family(at, roots), ways = roots.map((o) => o.id)
    let zone = emptyBox()
    for (const o of roots) for (const x of solids(at, o)) zone = boxUnion(zone, worldBox(at.state, x))
    // Lo de casi siempre: solo importa cómo queda
    if (!film && !p.push && !p.spin && !p.bounce && !p.joints?.length && !smash) {
      const bodies = roots.map((o) => ({ ...solid(at, o), id: o.id, density: heavy(o.id, ways), forces: forcesFor(at.state, o.id, start, p.seconds) })), end = land({ around: surroundings(at, { moving, against: p.against, zone }), bodies, seconds: p.seconds, friction: p.friction, bounce: p.bounce })
      const pieces = roots.map((o, k) => {
        carry(tx, o, end.moves[k])
        return { id: o.id, on: end.on[k], tilt: tiltOf(m4.mul(end.moves[k], bodies[k].frame)) }
      })
      const fell = roots.filter((_, k) => end.low[k]).map((o) => o.id)
      told(tx, end, fell)
      tx.focus(roots[roots.length - 1].id)
      return { still: end.still, seconds: r3(end.time), pieces: pieces.slice(0, 40), ...(pieces.length > 40 ? { more: pieces.length - 40 } : {}), ...(fell.length ? { fell } : {}) }
    }
    const cache = new Map<string, Shape>(), bodies = roots.map((o) => rigid(at, o, cache))
    // La mano que lo suelta sigue su camino: no lo para
    const apart = new Set([...moving, ...family(at, hands.map((id) => at.obj(id)))]), side = Math.max(2, 3 * Math.max(...boxSize(zone))), around: Box = { min: [zone.min[0] - side, zone.min[1] - side, -Infinity], max: [zone.max[0] + side, zone.max[1] + side, zone.max[2] + side] }
    // Lo que se mueve por su cuenta mientras cae lo demás, también empuja
    const going = film ? goers(tx.state, apart, start, p.seconds, around).filter((g) => !p.against || family(at, p.against.map((id: string) => at.obj(id))).has(g.id)) : [], bones = new Map<number, string>()
    const st = stage(surroundings(at, { moving: new Set([...apart, ...going.map((g) => g.id)]), against: p.against, zone }), { room: bodies.length + going.length + (smash ? smash.ids.length * Math.ceil(2.5 * (smash.p.pieces ?? BREAKS[smash.p.like].pieces) + 20) : 0), friction: p.friction, bounce: p.bounce, film }), { w } = st
    for (const g of going) { const i = w.addDriven(g.shape, g.path); st.names[i] = g.id; if (g.bone !== undefined) bones.set(i, g.bone) }
    const first = w.n, felt = fieldsOf(tx.state, start, p.seconds)
    for (const b of bodies) {
      const had = film ? speedAt(tx, b, start) : null, push = pushOf(b.root.id, ways), spin = v3.scale(spinOf(b.root.id, ways), Math.PI / 180)
      st.names[w.add({ shape: b.shape, at: m4.point(b.frame, b.shape.center), q: b.q, v: had ? v3.add(had.v, push) : push, w: had ? v3.add(had.w, spin) : spin, density: heavy(b.root.id, ways), field: felt(b.root.id) })] = b.root.id
    }
    // Lo que asoma por debajo del suelo de la escena, sube
    const all = bodies.map((_, k) => first + k), ties = link(w, at.state, p.joints, bodies.map((b, k) => ({ root: b.root, body: first + k })), st.names, bones)
    if (!ties.length) for (const i of all) w.X[i * 3 + 2] += Math.max(0, st.ground - w.boxOf(i)[2])
    const rec = film ? new Recorder(w) : null
    for (const i of all) rec?.begin(i)
    // Al romperse, el entero deja de estar y en su sitio salen sus trozos, con la velocidad que llevaba cada parte
    const wrecks = new Map<number, Wreck>()
    if (smash) {
      for (const k of bodies.keys()) if (smash.ids.includes(bodies[k].root.id)) w.fragile.set(first + k, smash.speed)
      w.shatter = (i, speed, blow) => {
        const k = i - first, b = bodies[k], M = m4.mul(poseOf(w, i, b.shape), m4.invert(b.frame)), W0 = worldMatrix(at.state, b.root), W = m4.mul(M, W0), made = shardsOf(tx, b.root, { ...smash.p, seed: smash.p.seed + k }, m4.point(m4.invert(W), blow))
        if (made.shards.length < 2 || w.n + made.shards.length > w.world) return
        const o = i * 3, V: Vec3 = [w.V[o], w.V[o + 1], w.V[o + 2]], spin: Vec3 = [w.W[o], w.W[o + 1], w.W[o + 2]], X: Vec3 = [w.X[o], w.X[o + 1], w.X[o + 2]], Q = [...w.Q.subarray(i * 4, i * 4 + 4)] as unknown as Quat, bits: Wreck["bits"] = []
        w.remove(i)
        w.fragile.delete(i)
        for (const s of made.shards) {
          const shape = shapeLater().shapeOf([{ mesh: s.mesh, world: m4.mul(m4.invert(b.frame), W0) }])
          if (!shape) continue
          // El golpe los abre: más a los que están cerca
          const c = m4.point(m4.mul(M, b.frame), shape.center), away = v3.sub(c, blow), l = v3.len(away), burst = (0.35 * speed) / (1 + (3 * l) / b.shape.radius), body = w.add({ shape, at: c, q: Q, v: v3.add(v3.add(V, v3.cross(spin, v3.sub(c, X))), l > 1e-9 ? v3.scale(away, burst / l) : [0, 0, 0]), w: spin, density: heavy(b.root.id, ways), field: felt(b.root.id) })
          bits.push({ body, mesh: s.mesh, shape })
          rec?.begin(body)
        }
        wrecks.set(k, { time: w.time, speed, bits })
      }
    }
    w.settle(p.seconds, Math.min(p.seconds, Math.max(0, ...going.map((g) => g.until))))
    const { still, depth } = w.finish(p.seconds - w.time)
    let end = start
    const pieces = bodies.map((b, k) => {
      const i = first + k, wreck = wrecks.get(k)
      if (wreck) {
        const { group, ids } = putShards(tx, b.root, wreck.bits, `${b.root.id}.trozos`, [`trozos de ${b.root.id}`]), info = { id: b.root.id, broke: { at: r3(start + wreck.time), speed: r3(wreck.speed), shards: ids.length, group: group.id } }
        wreck.bits.forEach((s, n) => {
          const o = tx.obj(ids[n]), whole = worldMatrix(at.state, b.root), place = (M: Mat4): void => { const d = m4.decompose(m4.mul(M, m4.mul(m4.invert(b.frame), whole))); tx.update(o.id, { t: tidy(d.t, 1e7), r: tidy(d.r, 1e6), s: d.s }) }
          if (!rec) { place(poseOf(w, s.body, s.shape)); return }
          const way = rec.path(s.body), axes = ([[1, 0, 0], [0, 1, 0], [0, 0, 1]] as Vec3[]).flatMap((v) => [...qrot(way.path.turn[0], v), 0])
          place(m4.mul([...axes, ...way.path.at[0], 1], m4.translation(v3.scale(s.shape.center, -1))))
          const move = falling(tx, tx.obj(o.id), way.path.at[0], way, name, start)
          tx.update(o.id, { visible: false, motion: { moves: [{ ...move, end: Math.max(move.end, move.start + 1e-3), set: { visible: true } }] } })
          end = Math.max(end, move.end)
        })
        if (!rec) { tx.remove(b.root.id); return info }
        const move = falling(at, b.root, m4.point(b.frame, b.shape.center), rec.path(i), name, start), own = tx.obj(b.root.id)
        tx.update(own.id, { motion: { ...own.motion, moves: [...(own.motion?.moves ?? []), { ...move, end: Math.max(start + wreck.time, move.start + 1e-3), set: { visible: false } }] } })
        return info
      }
      const M = m4.mul(poseOf(w, i, b.shape), m4.invert(b.frame)), on = restsOn(st, i)
      const tilt = tiltOf(m4.mul(M, b.frame))
      if (rec) {
        const move = falling(at, b.root, m4.point(b.frame, b.shape.center), rec.path(i), name, start), own = tx.obj(b.root.id)
        end = Math.max(end, move.end)
        // Lo que ya estaba apoyado no cae
        if (move.end > move.start) tx.update(own.id, { motion: { ...own.motion, moves: [...(own.motion?.moves ?? []), move] } })
        return { id: own.id, on, tilt, ...(move.end > move.start ? { stops: r3(move.end), ends: rv(m4.point(M, originOf(at, b.root))) } : { still: true }) }
      }
      carry(tx, b.root, M)
      return { id: b.root.id, on, tilt }
    })
    const loose = [...new Set(w.restless().map((i) => st.names[i] ?? "algún trozo"))]
    told(tx, { still, depth, small: w.small, restless: loose }, [])
    const pushed = [...new Set(going.map((_, k) => first - going.length + k).filter((i) => w.met[i]).map((i) => st.names[i]))], broken = w.joints.snapped.map((s) => ({ joint: ties[s.joint], at: r3(start + s.time) }))
    if (smash && !wrecks.size) tx.warnings.push(`No se ha roto nada: nada ha chocado a más de ${smash.speed} m/s. Que caiga de más alto, con \`push\`, o baja \`shatters.speed\`.`)
    if (tx.objects.has(bodies[bodies.length - 1].root.id)) tx.focus(bodies[bodies.length - 1].root.id)
    return { still, ...(film ? { name, start: r3(start), end: r3(end), sceneLength: r3(timeLength(tx.state)) } : { seconds: r3(w.time) }), ...(pushed.length ? { pushedBy: pushed } : {}), ...(ties.length ? { joints: ties.length } : {}), ...(broken.length ? { broken } : {}), pieces: pieces.slice(0, 40), ...(pieces.length > 40 ? { more: pieces.length - 40 } : {}) }
  },
})

// ------------------------------------------------------------------ montones y pilas

/** Por dónde se echan las piezas de un montón. */
type Zone = {
  area: number
  wide: number
  /** Un sitio al azar con al menos `r` de holgura (o la mayor que haya). */
  pick: (r: number, a: number, b: number) => [number, number]
  /** ¿Se ha salido una pieza que está aquí? */
  out: (x: number, y: number, bottom: number) => boolean
}

function mouthZone(m: Mouth, bottom: number): Zone {
  const order = Int32Array.from({ length: m.x.length }, (_, i) => i).sort((a, b) => m.clear[b] - m.clear[a] || a - b)
  return {
    area: m.area, wide: m.wide,
    pick: (r, a) => {
      let n = 0
      const least = Math.min(r, m.wide * 0.92)
      while (n < order.length && m.clear[order[n]] >= least) n++
      const c = order[Math.floor(a * Math.max(1, n))]
      return [m.x[c], m.y[c]]
    },
    out: (x, y, z) => z < bottom - 0.01 || !m.inside(x, y),
  }
}
const disc = (x: number, y: number, radius: number, low: number): Zone => ({
  area: Math.PI * radius * radius, wide: radius,
  pick: (_, a, b) => {
    const d = radius * Math.sqrt(a), t = b * 2 * Math.PI
    return [x + d * Math.cos(t), y + d * Math.sin(t)]
  },
  out: (_x, _y, z) => z < low,
})

/** Un giro cualquiera, con el mismo reparto en todas direcciones (Shoemake). */
function anyTurn(a: number, b: number, c: number): Quat {
  const s = Math.sqrt(1 - a), t = Math.sqrt(a), u = 2 * Math.PI * b, v = 2 * Math.PI * c
  return qnorm([s * Math.sin(u), s * Math.cos(u), t * Math.sin(v), t * Math.cos(v)])
}

/** Lo que sobresale una forma, girada, a los lados de su centro, y hacia abajo y hacia arriba. */
function extent(s: Shape, q: Quat): { side: number; down: number; up: number } {
  let side = 0, down = 0, up = 0
  for (let i = 0; i < s.count * 3; i += 3) {
    const v = qrot(q, [s.at[i], s.at[i + 1], s.at[i + 2]])
    side = Math.max(side, Math.hypot(v[0], v[1]))
    down = Math.max(down, -v[2])
    up = Math.max(up, v[2])
  }
  return { side, down, up }
}

defineOp({
  name: "object.pile",
  label: "Amontonar copias",
  summary: 'Echa copias de uno o varios objetos y las deja caer unas sobre otras hasta que se quedan quietas: fruta en un frutero, lápices en un bote, monedas en un cofre, leña, escombros, juguetes en una caja. Con arrange: "stack", una encima de otra: libros, platos, monedas, cajas. Ninguna flota ni se mete en otra. Quedan dentro de un grupo, cada una como un objeto; el original se oculta.',
  params: {
    source: S.refs("Qué se copia: objetos o grupos. Con varios, en un montón toca uno al azar cada vez; en una pila, por orden, de abajo arriba."),
    count: S.int("Cuántas copias. Por defecto, 12 en un montón; en una pila, una de cada (o 5 si solo hay un original).", { optional: true, min: 1, max: 400 }),
    into: S.ref("Recipiente (objeto o grupo): se echan por su boca y se quedan dentro. Si no caben todas, lo dice.", { optional: true }),
    on: S.ref("Encima de qué, centradas. Sin `into`, `on` ni `at`, en el suelo donde esté el original.", { optional: true }),
    at: S.vec2("Dónde, en el mundo [x, y], en vez de en el centro. Caen sobre lo que haya ahí debajo.", { optional: true }),
    arrange: S.enum(["heap", "stack"], "heap: montón, cada una como caiga. stack: pila, una sobre otra.", { default: "heap" }),
    radius: S.num("Radio de la zona por la que se echan en un montón, en metros. Pequeño: más alto; grande: más esparcido.", { optional: true, min: 1e-4 }),
    turn: S.enum(["any", "flat", "none"], "Giro de cada copia: any, en cualquier dirección (en una pila, sobre la vertical); flat, solo sobre la vertical; none, como el original. Por defecto, any en un montón y none en una pila.", { optional: true }),
    mess: S.num("Desorden de una pila: 0 perfecta, 0.3 puesta a mano, 1 a punto de caerse.", { default: 0.3, min: 0, max: 1 }),
    scale: S.vec2("Tamaño mínimo y máximo de cada copia: [0.9, 1.1] en fruta o piedras.", { default: [1, 1] }),
    ...motionParams,
    ...filmParams,
    seed: S.int("Otra semilla da otro montón.", { default: 1 }),
    name: S.str("Nombre del grupo.", { optional: true }),
    keep: S.bool("Dejar visible el original.", { default: false }),
  },
  examples: [{ source: ["manzana", "pera"], count: 14, into: "frutero", scale: [0.9, 1.1], friction: 0.3, name: "fruta" }, { source: ["libro1", "libro2", "libro3"], on: "mesita", arrange: "stack", name: "libros" }, { source: "moneda", count: 30, into: "cofre", record: true, start: 2 }, { source: "tronco", count: 40, at: [2, 1], turn: "flat", radius: 0.3 }],
  run(tx, p) {
    const film = p.record || p.start !== undefined, start = p.start ?? 0, view: View = film ? viewAt(tx, start) : tx, stack = p.arrange === "stack", roots = topmost(tx, p.source), turn = p.turn ?? (stack ? "none" : "any"), random = (i: number, k: number) => rnd(i, k, p.seed + 100)
    if (!(p.scale[0] > 0 && p.scale[1] >= p.scale[0])) throw new KultureError("bad_params", "`scale` son dos factores: el menor y el mayor.", { path: "scale", example: { scale: [0.9, 1.1] } })
    if (stack && p.into) throw new KultureError("bad_params", "Una pila va sobre algo (`on` o `at`), no dentro de un recipiente.", { path: "into", hint: 'Para echarlas dentro, quita arrange: "stack".' })
    if (p.into && (p.on || p.at || p.radius)) throw new KultureError("bad_params", "Con `into`, la boca del recipiente ya dice dónde: quita `on`, `at` y `radius`.", { path: "into" })
    for (const o of roots) needsRigidParent(tx, o)
    const count = p.count ?? (stack ? (roots.length > 1 ? roots.length : 5) : 12), cache = new Map<string, Shape>(), sizes = Math.min(count, 8)
    const kits = roots.map((o) => Array.from({ length: p.scale[1] > p.scale[0] ? sizes : 1 }, (_, i) => rigid(tx, o, cache, p.scale[0] + ((p.scale[1] - p.scale[0]) * (i + 0.5)) / (p.scale[1] > p.scale[0] ? sizes : 1))))
    const pieces = Array.from({ length: count }, (_, i) => {
      const list = kits[stack ? i % kits.length : Math.floor(random(i, 1) * kits.length)]
      return list[Math.floor(random(i, 2) * list.length)]
    })
    // Lo que abultan, contando el aire que queda entre ellas
    const bulk = pieces.reduce((s, { shape: f }) => s + Math.max(f.mass / 1000, 0.35 * f.max.reduce((a, v, k) => a * (v - f.min[k]), 1)), 0) / 0.6, tallest = Math.max(...pieces.map((b) => b.shape.radius)) * 2

    // Dónde: la boca de un recipiente, encima de algo o el suelo
    const holder = p.into ?? p.on, hbox = holder ? worldBox(view.state, view.obj(holder)) : null
    if (hbox && !boxValid(hbox)) throw new KultureError("bad_params", `"${holder}" no tiene geometría en la que echar nada.`, { path: p.into ? "into" : "on" })
    if (holder && roots.some((o) => family(tx, [o]).has(holder))) throw new KultureError("bad_params", `"${holder}" no puede ser también lo que se copia.`, { path: "source" })
    let zone: Zone | null = null, center: Vec3, height: number
    if (p.into) {
      const parts = solids(view, view.obj(p.into)).map((o) => ({ mesh: evaluatedMesh(o), world: worldMatrix(view.state, o) })), shape = shapeLater().shapeOf(parts, { samples: 1 }), mouth = shape && mouthOf(shape)
      if (!mouth) throw new KultureError("bad_params", `"${p.into}" no tiene hueco por arriba: ¿está tapado, boca abajo o es macizo?`, { path: "into", hint: "Para dejar cosas encima, usa `on`." })
      zone = mouthZone(mouth, hbox!.min[2])
      center = [boxCenter(hbox!)[0], boxCenter(hbox!)[1], hbox!.min[2]]
      height = mouth.rim + Math.max(0, bulk - mouth.volume) / Math.max(mouth.area, 1e-9)
      const small = Math.min(...pieces.map(({ shape: f }) => [0, 1, 2].map((k) => f.max[k] - f.min[k]).sort((a, b) => a - b)[1] / 2))
      if (small > mouth.wide * 1.05) throw new KultureError("bad_params", `No caben por la boca de "${p.into}": tiene ${r3(mouth.wide * 2)} m en lo más ancho y la pieza menor, ${r3(small * 2)} m.`, { path: "into", hint: `Con \`scale\` por debajo de ${r3((mouth.wide / small) * p.scale[0] * 0.9)} entran.` })
    } else {
      const c = hbox ? boxCenter(hbox) : boxCenter(worldBox(tx.state, roots[0]))
      center = [p.at?.[0] ?? c[0], p.at?.[1] ?? c[1], hbox ? hbox.max[2] : 0]
      height = center[2]
    }
    const spread = Math.cbrt((3 * bulk) / (Math.PI * 0.6)), wide = Math.max(spread, tallest)
    const area: Box = p.into ? { min: [...hbox!.min], max: [hbox!.max[0], hbox!.max[1], height + tallest] } : { min: [center[0] - wide, center[1] - wide, center[2]], max: [center[0] + wide, center[1] + wide, center[2] + (stack ? pieces.reduce((s, b) => s + b.shape.radius * 2, 0) : spread + tallest)] }
    const st = stage(surroundings(view, { moving: p.keep ? new Set() : family(tx, roots), zone: area }), { room: count, friction: p.friction, bounce: p.bounce, film }), { w } = st, first = w.n
    const felt = fieldsOf(tx.state, start, p.seconds + 2 * count)
    for (const b of pieces) w.remove(w.add({ shape: b.shape, at: [center[0], center[1], area.max[2]], q: b.q, field: felt(b.root.id) }))
    // Para verlas caer se echan de una en una y desde más arriba, como de una mano
    const rec = film ? new Recorder(w) : null, above = film ? Math.max(1.5 * tallest, 0.12) : 0, since = new Map<number, number>()
    const throwIn = (i: number, at: Vec3, q: Quat): void => {
      w.place(i, at, q)
      since.set(i, w.time)
      if (rec) rec.begin(i)
      else w.lower(i)
    }

    // La altura de donde caen, mirando solo lo quieto: lo que hay justo debajo del centro
    let peak = p.into ? hbox!.max[2] : 0
    if (!p.into) {
      const from = hbox ? hbox.max[2] + 1e-4 : 1e6
      peak = center[2] = Math.max(w.top(center[0], center[1], from, true).z, st.ground)
      let r = p.radius ?? Math.max(0.5 * spread, 0.3 * tallest)
      // Sin salirse de aquello sobre lo que se echan
      if (p.radius === undefined && hbox) r = Math.min(r, 0.35 * Math.min(hbox.max[0] - hbox.min[0], hbox.max[1] - hbox.min[1]))
      zone = disc(center[0], center[1], r, hbox ? center[2] - Math.max(0.01, 0.25 * tallest) : -Infinity)
      // En una ladera, por encima de lo más alto de la zona
      for (let k = 0; k < 60 && !stack; k++) {
        const a = k * 2.399963, d = (r + 0.5 * tallest) * Math.sqrt((k + 0.5) / 60)
        peak = Math.max(peak, w.top(center[0] + d * Math.cos(a), center[1] + d * Math.sin(a), from, true).z)
      }
    }
    const landing = zone!
    const gone = (i: number): boolean => landing.out(w.X[i * 3], w.X[i * 3 + 1], w.boxOf(i)[2])
    /** Quita lo que se haya salido. */
    const sweep = (list: number[]): number[] => list.filter((i) => {
      if (!gone(i)) return true
      w.remove(i)
      return false
    })
    /** Lo más alto de lo ya puesto. */
    const summit = (list: number[]): number => list.reduce((z, i) => Math.max(z, w.boxOf(i)[5]), peak)

    let inside: number[] = []
    if (stack) {
      let top = center[2]
      for (let k = 0; k < count; k++) {
        const { shape, q } = pieces[k], i = first + k, half = Math.min(shape.max[0] - shape.min[0], shape.max[1] - shape.min[1]) / 2, a = 2 * Math.PI * random(k, 3), off = k ? p.mess * 0.35 * half * Math.sqrt(random(k, 4)) : 0
        const yaw = turn === "none" ? p.mess * 30 * (random(k, 5) + random(k, 6) - 1) : 360 * random(k, 5), pose = qmul(qaxis([0, 0, 1], yaw), q), e = extent(shape, pose)
        throwIn(i, [center[0] + off * Math.cos(a), center[1] + off * Math.sin(a), top + e.down + (film ? Math.min(above, 0.05 + 0.3 * tallest) : 0.02 * tallest)], pose)
        // Cada una se asienta con las de abajo sujetas; al final se sueltan todas
        w.settle(1)
        w.pin(i, true)
        top = Math.max(top, w.boxOf(i)[5])
      }
      for (let k = 0; k < count; k++) w.pin(first + k, false)
      inside = pieces.map((_, k) => first + k)
      w.settle(p.seconds)
      const { still, depth } = w.finish(p.seconds - w.time)
      return write(still, depth)
    }

    // Tandas: tantas como caben sueltas en la zona. Cada una busca, entre unos cuantos sitios, el más bajo
    let left = pieces.map((_, k) => first + k), tries = count + Math.max(8, Math.ceil(count / 2)), n = 0
    const pause = film ? Math.max(0.05, 1.3 * Math.sqrt((2 * tallest) / w.gravity)) : Math.min(1, Math.max(0.12, 3 * Math.sqrt(tallest / 2 / w.gravity)))
    /** ¿Hay algo aún en el aire donde va a salir esta? */
    const blocked = (i: number, at: Vec3): boolean => inside.some((j) => Math.hypot(w.X[j * 3] - at[0], w.X[j * 3 + 1] - at[1], w.X[j * 3 + 2] - at[2]) < w.size[i] + w.size[j])
    while (left.length && tries > 0) {
      const now: number[] = []
      let used = 0
      // Lo que aún va por el aire no cuenta para saber lo alto que está ya el montón
      const peakNow = (): number => summit(film ? inside.filter((i) => w.time - since.get(i)! > 0.7) : inside), high = peakNow(), from = high + 1.5 * tallest
      while (left.length && tries > 0 && (film ? now.length < 1 : now.length < 3 || used < 0.45 * landing.area)) {
        const i = left.shift()!, { shape, q } = pieces[i - first], id = n++
        tries--
        let pose = turn === "none" ? q : turn === "flat" ? qmul(qaxis([0, 0, 1], 360 * random(id, 11)), q) : anyTurn(random(id, 12), random(id, 13), random(id, 14)), e = extent(shape, pose)
        if (p.into && e.side > landing.wide) {
          // Más larga que la boca (un lápiz en un bote): entra de punta, algo inclinada
          pose = upright(shape, q, random(id, 15) * 360, 3 + 6 * random(id, 16), random(id, 17) * 360)
          e = extent(shape, pose)
        }
        let best = Infinity, at: [number, number] = [center[0], center[1]]
        for (let t = 0; t < 12; t++) {
          const c = landing.pick(e.side, random(id, 20 + t * 2), random(id, 21 + t * 2))
          let z = w.top(c[0], c[1], from).z
          for (let a = 0; a < 6 && z < best; a++) z = Math.max(z, w.top(c[0] + 0.7 * e.side * Math.cos(a * 1.0472), c[1] + 0.7 * e.side * Math.sin(a * 1.0472), from).z)
          if (z < best) {
            best = z
            at = c
          }
        }
        const spot: Vec3 = [at[0], at[1], high + e.down + 0.05 * tallest + above]
        // Si donde va a salir hay algo, espera; mientras, el montón puede haber crecido
        for (let k = 0; film && k < 80 && blocked(i, spot); k++) {
          w.run(0.03, false)
          spot[2] = Math.max(spot[2], peakNow() + e.down + 0.05 * tallest + above)
        }
        throwIn(i, spot, pose)
        used += Math.PI * e.side * e.side
        now.push(i)
      }
      w.run(pause, !film)
      const kept = sweep([...inside, ...now]), back = [...inside, ...now].filter((i) => !kept.includes(i))
      inside = kept
      left.push(...back)
      // Ya no cabe más: casi todo lo que se echa se sale
      if (back.length > 0.7 * now.length && now.length > 2) tries -= now.length
    }
    w.settle(p.seconds)
    inside = sweep(inside)
    const end = w.finish(p.seconds)
    inside = sweep(inside)
    return write(end.still, end.depth)

    /** Hace las copias, cada una donde ha quedado su pieza. */
    function write(still: boolean, depth: number) {
      let end = start
      if (!inside.length) throw new KultureError("unsupported", p.into ? `Ninguna pieza se ha quedado dentro de "${p.into}".` : `Todas las piezas se han caído de "${p.on}".`, { path: p.into ? "into" : "on", hint: "Prueba con piezas más pequeñas (`scale`) o menos copias." })
      const group = tx.add({ name: p.name ?? `${roots[0].name}.${stack ? "pila" : "monton"}`, kind: "empty", t: tidy(center, 1e6) }), back = m4.translation(v3.scale(group.t, -1))
      for (const i of inside) {
        const b = pieces[i - first], W = m4.mul(back, m4.mul(poseOf(w, i, b.shape), m4.mul(m4.scaling([b.scale, b.scale, b.scale]), m4.mul(m4.invert(b.frame), worldMatrix(tx.state, tx.obj(b.root.id)))))), { t, r, s } = m4.decompose(W)
        const id = copyTree(tx, tx.obj(b.root.id), group.id, (o) => o.name).get(b.root.id)!
        tx.update(id, { t: tidy(t, 1e7), r: tidy(r, 1e6), s: tidy(s, 1e9) })
        if (!rec) continue
        // Sale de donde se echó, y hasta entonces no se ve
        const way = rec.path(i), axes = ([[1, 0, 0], [0, 1, 0], [0, 0, 1]] as Vec3[]).flatMap((v) => [...qrot(way.path.turn[0], v), 0]), born = m4.mul([...axes, ...way.path.at[0], 1], m4.translation(v3.scale(b.shape.center, -1)))
        const d = m4.decompose(m4.mul(back, m4.mul(born, m4.mul(m4.scaling([b.scale, b.scale, b.scale]), m4.mul(m4.invert(b.frame), worldMatrix(tx.state, tx.obj(b.root.id)))))))
        tx.update(id, { t: tidy(d.t, 1e7), r: tidy(d.r, 1e6), visible: false })
        const move = falling(tx, tx.obj(id), way.path.at[0], way, FALL, start)
        tx.update(id, { motion: { moves: [{ ...move, end: Math.max(move.end, move.start + 1e-3), set: { visible: true } }] } })
        end = Math.max(end, move.end)
      }
      if (!p.keep) for (const id of family(tx, roots)) tx.update(id, roots.some((r) => r.id === id) ? { visible: false } : {})
      const then = film ? stateAtTime(tx.state, end + 1e-3) : tx.state, box = worldBox(then, then.objects.get(group.id)!), slack = Math.max(5e-4, 0.03 * w.small)
      if (inside.length < count) tx.warnings.push(p.into ? `En "${p.into}" solo se quedan ${inside.length} de ${count}: el resto se salía.` : `${count - inside.length} de ${count} se han caído de "${p.on}" y no se han puesto.`)
      if (!still) tx.warnings.push("Al acabar aún se movía alguna pieza: sube `seconds`, o más rozamiento.")
      if (depth > slack) tx.warnings.push(`Alguna pieza queda metida ${r3(depth * 1000)} mm en otra.`)
      if (stack && inside.some((i, k) => k && w.X[i * 3 + 2] <= w.X[inside[k - 1] * 3 + 2])) tx.warnings.push("La pila se ha caído: menos `mess`, menos copias o las más grandes abajo.")
      tx.focus(group.id)
      return { id: group.id, copies: inside.length, still, ...(film ? { name: FALL, start: r3(start), end: r3(end), sceneLength: r3(timeLength(tx.state)), note: `Cada una aparece al echarla: para verlas ya en su sitio, look { time: ${r3(end)} }.` } : { seconds: r3(w.time) }), min: rv(box.min), max: rv(box.max) }
    }
  },
})

/** De punta: su lado más largo en vertical (con el extremo de arriba arriba), girado e inclinado un poco. */
function upright(s: Shape, q: Quat, yaw: number, tilt: number, toward: number): Quat {
  const size = [0, 1, 2].map((k) => s.max[k] - s.min[k]), k = size.indexOf(Math.max(...size)), axis: Vec3 = [0, 0, 0]
  axis[k] = 1
  const now = qrot(q, axis), up = qbetween(now, [0, 0, now[2] < -1e-6 ? -1 : 1]), a = (toward * Math.PI) / 180
  return qmul(qaxis([Math.cos(a), Math.sin(a), 0], tilt), qmul(qaxis([0, 0, 1], yaw), qmul(up, q)))
}
