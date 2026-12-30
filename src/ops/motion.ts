// La línea de tiempo. «De tal segundo a tal otro, esto hace aquello»: se mueve, gira sobre su bisagra, sigue un camino, mira a
// algo, va en la mano de alguien, se enciende. Nadie pone claves a mano si no quiere. Lo que hay en la escena no cambia: es de
// donde parte todo, y cada movimiento guarda lo que cambia desde ahí (src/core/motion.ts).

import { withoutFilm } from "./soft.ts"
import { shapedBy } from "../core/live.ts"
import { type Box, type Mat4, type Vec3, boxCenter, boxSize, boxUnion, boxValid, m4, r3, rv, sig, v3 } from "../math/vec.ts"
import { type CurveDef, bakeCurve, checkCurve, walkCurve } from "../mesh/curve.ts"
import { defineOp, getOp, type Tx } from "../core/ops.ts"
import { S, type Spec, alsoCalled, validate } from "../core/schema.ts"
import { type Material, type Obj, type State, descendants, isShown, neutralMesh, shownTriangles, worldBox, worldMatrix } from "../core/doc.ts"
import { KultureError, suggest } from "../core/errors.ts"
import { idRanges } from "../core/families.ts"
import { type Animated, type Arms, type Motion, type Move, type Play, type Spot, type Take, type Track, type Value, FOREVER, covered, glowsOf, isSeat, leads, lengthOf, motionRefs, pace, playsOf, rigid, valueOf, walkOf, withKey, withoutKey, byAxis, easeAt } from "../core/motion.ts"
import { nameOf, wayTo } from "../core/naming.ts"
import { PACE_HELP, climbs, readPace } from "../core/pace.ts"
import { type Owner, type Wanted, calledOf, checkWay, flatSet, isSceneName, putMotion, sceneAs, thingOf, wantedBy, wantedFrom, wantedKeys } from "./animate.ts"
import { partAt, spaceIn, stateAtTime, timeLength } from "../core/time.ts"
import { LEVEL_IRRADIANCE, powerForIrradiance } from "../core/scene.ts"
import { type Quat, type RigDef, evalPose, qconj, qeuler, qmul, qrot, tall } from "../rig/rig.ts"
import { skinnedBy } from "../rig/bind.ts"
import { footingOf, inStep } from "../rig/plant.ts"
import { SIDE_NAMES, anchorPoint, placementDelta, placementParams } from "./util.ts"
import { curveObj } from "./path.ts"
import { clipSummary, rigObject } from "./rig.ts"
import { Probe } from "../query/probe.ts"
import { lazily } from "../core/lazy.ts"

const contact = lazily(import.meta.url)<typeof import("../query/contact.ts")>("../query/contact.ts")

/** Una hora: más es casi siempre un error de unidades (milisegundos, fotogramas). */
export const LONGEST = FOREVER

const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v)
const isPoint = (v: unknown): v is Vec3 => Array.isArray(v) && v.length === 3 && v.every(num)

// ------------------------------------------------------------------ cuándo

const when = {
  start: S.num("Segundo en que empieza.", { default: 0, min: 0 }),
  end: S.num("Segundo en que acaba.", { optional: true, min: 0 }),
  duration: S.num("Cuánto dura, en vez de `end` (1 si no se dice).", { optional: true, min: 0 }),
}
const rhythm = {
  ease: S.any(PACE_HELP, { default: "smooth" }),
  repeat: S.int("Cuántas veces lo hace en ese tramo. Lo que gira o se desplaza sigue sumando.", { default: 1, min: 1, max: 10000 }),
  back: S.bool("Cada vez, ida y vuelta: acaba como empezó.", { default: false }),
  loop: S.bool("El tramo se repite sin fin: un ventilador, un péndulo.", { default: false }),
  arrive: S.bool("Al revés: viene de ahí y acaba como está en la escena. Hasta que empieza, espera allí.", { default: false }),
  stagger: S.num("Con varios objetos: cuántos segundos después empieza cada uno.", { default: 0, min: 0 }),
}

/** De cuándo a cuándo, comprobado. `long`: lo que dura si no se dice. */
export function spanOf(p: Record<string, any>, long = 1): { start: number; end: number } {
  if (p.end !== undefined && p.duration !== undefined) throw new KultureError("bad_params", "Usa `end` (el segundo en que acaba) o `duration` (lo que dura), no los dos.", { path: "duration", example: { start: 1, end: 2.5 } })
  const end = p.end ?? p.start + (p.duration ?? long)
  if (end < p.start) throw new KultureError("bad_params", `Acabaría (${r3(end)} s) antes de empezar (${r3(p.start)} s).`, { path: "end", hint: "`start` y `end` son segundos de la escena; `duration` es lo que dura." })
  if (end > LONGEST) throw new KultureError("bad_params", `Acabaría en el segundo ${r3(end)}: el tiempo va en segundos, hasta ${LONGEST}.`, { path: p.end !== undefined ? "end" : "duration", hint: "No son milisegundos ni fotogramas: 2.5 son dos segundos y medio." })
  return { start: p.start, end }
}
const paceOf = (p: Record<string, any>): Pick<Move, "ease" | "repeat" | "back" | "loop" | "arrive"> => ({ ease: p.ease, ...(p.repeat > 1 ? { repeat: p.repeat } : {}), ...(p.back ? { back: true } : {}), ...(p.loop ? { loop: true } : {}), ...(p.arrive ? { arrive: true } : {}) })

// ------------------------------------------------------------------ guardar movimientos

/** Un movimiento más o, si ya hay uno con ese nombre, en su lugar. */
export function withMove(motion: Motion | undefined, m: Move): Motion {
  if (motion?.moves?.some((x) => x.part === m.name)) motion = withoutPart(motion, m.name)
  const moves = motion?.moves ?? [], at = moves.findIndex((x) => x.name === m.name)
  return { ...motion, moves: at < 0 ? [...moves, m] : moves.with(at, m) }
}
/** Sin lo que puso una orden que hace varias cosas (andar hasta un sitio), por su nombre; undefined si no queda nada. */
export function withoutPart(motion: Motion | undefined, name: string): Motion | undefined {
  if (!motion) return undefined
  const { moves, plays, ...rest } = motion, mine = (x: { readonly name?: string; readonly part?: string }): boolean => x.part === name || x.name === name
  return trimmed({ ...rest, ...(moves ? { moves: moves.filter((x) => !mine(x)) } : {}), ...(plays ? { plays: plays.filter((x) => x.part !== name) } : {}) })
}
/** El movimiento sin lo que se quite; undefined si no queda nada. */
export function trimmed(motion: Motion): Motion | undefined {
  const { moves, clips, plays, drives, rules } = motion, out: Motion = { ...(moves?.length ? { moves } : {}), ...(clips && Object.keys(clips).length ? { clips } : {}), ...(plays ? { plays } : {}), ...(drives && Object.keys(drives).length ? { drives } : {}), ...(rules?.length ? { rules } : {}) }
  return Object.keys(out).length ? out : undefined
}

/** El nombre de un movimiento: el que se diga o, si no, por lo que hace. Avisa si ya hacía eso mismo a la vez. */
function nameFor(tx: Tx, o: Animated, asked: string | undefined, does: string, time: { start: number; end: number }): string {
  const moves = o.motion?.moves ?? []
  if (asked) return asked
  const twin = moves.find((m) => m.name.replace(/\.\d+$/, "") === does && m.start < Math.max(time.end, time.start + 1e-6) && time.start < Math.max(m.end, m.start + 1e-6))
  let name = does
  for (let n = 2; moves.some((m) => m.name === name); n++) name = `${does}.${n}`
  if (twin) tx.warnings.push(`${"id" in o ? `"${o.id}"` : "La escena"} ya tenía «${twin.name}» de ${r3(twin.start)} a ${r3(twin.end)} s: los dos se suman. Para cambiar aquel en vez de añadir otro, repite su nombre (name: "${twin.name}").`)
  return name
}

/** La escena en un instante, como si ese objeto se moviera así. */
export function sceneWith(tx: Tx, o: Obj, motion: Motion | undefined, t: number): State {
  const objects = new Map(tx.objects)
  objects.set(o.id, { ...o, motion })
  return stateAtTime({ objects, materials: tx.materials, scene: tx.scene }, t)
}
/** El instante en que un movimiento está hecho del todo, y la escena entonces; `alone`, solo con esa cosa y aquello de lo que depende. */
function whenDone(tx: Tx, o: Obj, m: Move, alone = false): { t: number; state: State } {
  const t = m.arrive ? m.start : m.end, { back, loop: _l, arrive: _a, ...rest } = m, motion = withMove(o.motion, { ...rest, end: t, ...(back ? { repeat: 1 } : {}) })
  return { t, state: alone ? partWith(tx, o, motion, t) : sceneWith(tx, o, motion, t) }
}
/** Lo mismo que `sceneWith`, solo con esa cosa y aquello de lo que depende. */
function partWith(tx: Tx, o: Obj, motion: Motion | undefined, t: number): State {
  const objects = new Map(tx.objects)
  objects.set(o.id, { ...o, motion })
  return partAt({ objects, materials: tx.materials, scene: tx.scene }, o.id, t)
}

// ------------------------------------------------------------------ dónde

/** Lo que ocupa algo con lo que cuelga de él y se ve. */
export function wholeBox(state: State, o: Obj): Box {
  let box = worldBox(state, o)
  if (o.kind !== "empty") for (const c of descendants(state, o.id)) if (c.kind !== "empty" && isShown(state, c, o.id)) box = boxUnion(box, worldBox(state, c))
  return box
}
const originOf = (state: State, o: Obj): Vec3 => m4.point(worldMatrix(state, o), [0, 0, 0])
export const middleOf = (state: State, o: Obj): Vec3 => {
  const box = o.camera || o.light ? null : wholeBox(state, o)
  return box && boxValid(box) ? boxCenter(box) : originOf(state, o)
}
export const parentOf = (state: State, o: Obj): Mat4 | null => (o.parent ? worldMatrix(state, state.objects.get(o.parent)!) : null)
/** Un punto del mundo en la malla de un objeto. Encogido a nada no hay malla que medir: su origen. */
export const inside = (state: State, o: Obj, p: Vec3): Vec3 => {
  const W = worldMatrix(state, o)
  return Math.abs(m4.det3(W)) < 1e-18 ? [0, 0, 0] : m4.point(m4.invert(W), p)
}
/** ¿No tienen medidas propias? Una cámara, una luz, un esqueleto. */
const bodiless = (o: Obj): boolean => !!(o.camera || o.light || o.rig)
/** Por dónde se apoya un objeto, en el mundo: su base, los pies de un esqueleto; una cámara o una luz, su origen. */
export function footing(state: State, o: Obj): Vec3 {
  if (o.rig) return m4.point(worldMatrix(state, o), footingOf(state, o as Obj & { rig: RigDef }))
  const box = o.camera || o.light ? null : wholeBox(state, o)
  return box && boxValid(box) ? anchorPoint(box, "bottom") : originOf(state, o)
}

/** El punto de un objeto que se dice con un ancla («bottom», «left-back»), en el mundo. */
function anchorOf(state: State, o: Obj, anchor: string, path: string): Vec3 {
  if (anchor === "origin") return originOf(state, o)
  const box = wholeBox(state, o)
  if (!boxValid(box)) throw new KultureError("bad_params", `"${o.id}" no tiene geometría: no hay ningún «${anchor}» que buscar.`, { path, hint: "Usa un punto del mundo [x, y, z], o su origen (sin decir nada)." })
  return anchorPoint(box, anchor)
}
const isAnchor = (v: string): boolean => v === "origin" || v.split(/[-_ ]+/).every((s) => s === "center" || SIDE_NAMES.includes(s))

/** De quién depende el sitio de un objeto: de quien cuelga, de a quien mira, de quien lo lleva. */
export function leansOn(objects: ReadonlyMap<string, Obj>, id: string, on: string, seen = new Set<string>()): boolean {
  if (id === on) return true
  if (seen.has(id)) return false
  seen.add(id)
  // Lo que hacen sus huesos no lo mueve a él: una mano puede ir a por lo que después va a llevar
  const o = objects.get(id), body = o?.motion?.moves?.some((m) => m.bone !== undefined) ? { ...o.motion, moves: o.motion.moves.filter((m) => m.bone === undefined) } : o?.motion
  return !!o && [...(o.parent ? [o.parent] : []), ...motionRefs(body, true)].some((x) => leansOn(objects, x, on, seen))
}

/** La dirección de un lado o de una esquina, con el frente en -Y. */
const sideWay = (name: string): Vec3 => v3.norm(name.split(/[-_ ]+/).reduce((d, s) => v3.add(d, FRONTS[s] ?? [0, 0, 0]), [0, 0, 0] as Vec3))
/** Dónde está la piel de un personaje alrededor de un hueso, por un lado (en el mundo). Sin malla, el propio hueso. */
export function skinAt(state: State, o: Obj, bone: string, way: Vec3): Vec3 {
  const at = evalPose(o.rig!.bones, o.rig!.pose), i = at.index.get(bone)!, W = worldMatrix(state, o), middle = m4.point(W, v3.lerp(at.head[i], at.tail[i], 0.5)), dir = v3.norm(way), long = 2 * v3.len(boxSize(skinnedBy(state, o.id).reduce((b, m) => boxUnion(b, worldBox(state, m)), worldBox(state, o))))
  // Solo los triángulos de ese hueso y de sus vecinos: al buscar la cabeza de frente, que no se ponga por medio una mano
  const near = new Set(o.rig!.bones.flatMap((b, k) => (k === i || b.parent === bone || b.name === o.rig!.bones[i].parent ? [k] : [])))
  let best: { t: number; point: Vec3 } | null = null
  for (const m of skinnedBy(state, o.id)) {
    const tri = shownTriangles(m), sk = m.skin!, mine: number[] = []
    if (sk.n !== neutralMesh(m).nv) continue
    for (let t = 0; t < tri.triVert.length; t += 3) {
      const v = tri.triVert[t] * 4
      let most = v
      for (let j = v + 1; j < v + 4; j++) if (sk.w[j] > sk.w[most]) most = j
      if (near.has(sk.idx[most])) mine.push(t)
    }
    if (!mine.length) continue
    const pick = (a: ArrayLike<number>): Float32Array => Float32Array.from(mine.flatMap((t) => Array.from({ length: 9 }, (_, k) => a[t * 3 + k])))
    const hit = new Probe(pick(tri.positions), pick(tri.normals), worldMatrix(state, m)).cast(v3.add(middle, v3.scale(dir, long)), v3.scale(dir, -1))
    if (hit && (!best || hit.t < best.t)) best = hit
  }
  return best ? best.point : middle
}

const SPOT = { object: S.ref("Objeto."), bone: S.str("Uno de sus huesos, si es un esqueleto.", { optional: true }), at: S.any("Un punto suyo: un ancla (\"top\"; con bone, de qué lado: \"front\", \"top-left\") o un punto del mundo en ese instante. Por defecto, su centro.", { optional: true }) }
/** A qué se mira o a dónde se va: un punto fijo, o un objeto (o uno de sus huesos) aunque se mueva. `who`: quién, si no puede depender de él; null si lo busca un hueso, que sí puede. */
export function spotOf(tx: Tx, state: State, v: unknown, path: string, who: Obj | null): Spot {
  if (isPoint(v)) return [...v] as Vec3
  const q = typeof v === "string" ? { object: v } : v && typeof v === "object" && !Array.isArray(v) ? validate(v as Record<string, unknown>, SPOT, path) : null
  if (!q) throw new KultureError("bad_params", `\`${path}\` es un punto [x, y, z], el id de un objeto (lo sigue si se mueve) o { object, bone, at }.`, { path, received: v, example: { [path]: "pieza" } })
  const other = tx.obj(tx.named(q.object as string)), now = state.objects.get(other.id)!
  if (who && leansOn(tx.objects, other.id, who.id)) throw new KultureError("bad_params", other.id === who.id ? `"${who.id}" no puede seguirse a sí mismo.` : `"${other.id}" depende de "${who.id}": se perseguirían el uno al otro.`, { path })
  if (q.bone !== undefined) {
    const bones = rigObject(tx, other.id).rig.bones, b = bones.find((x) => x.name === q.bone)
    if (!b) throw new KultureError("not_found", `"${other.id}" no tiene ningún hueso "${q.bone}".`, { path: `${path}.bone`, hint: `Huesos: ${bones.map((x) => x.name).join(", ")}.${suggest(String(q.bone), bones.map((x) => x.name))}` })
    const middle = v3.lerp(b.head, b.tail, 0.5)
    if (q.at === undefined) return { on: other.id, bone: b.name, at: middle }
    // En su piel, por ese lado, o en un punto del mundo que va con el hueso. De un cuerpo, la derecha es la suya: la de mano.r
    const space = spaceIn(state, { on: other.id, bone: b.name, at: middle })!, at = isPoint(q.at) ? q.at : typeof q.at === "string" && isAnchor(q.at) && !/^(origin|center)$/.test(q.at) ? skinAt(state, now, b.name, m4.dir(worldMatrix(state, now), v3.mul([-1, 1, 1], sideWay(q.at)))) : null
    if (!at) throw new KultureError("bad_params", `Con \`bone\`, \`${path}.at\` es un lado suyo ("front", "top", "left"…) o un punto del mundo.`, { path: `${path}.at`, received: q.at })
    return { on: other.id, bone: b.name, at: m4.point(m4.invert(space), at) }
  }
  const at = q.at === undefined ? middleOf(state, now) : isPoint(q.at) ? q.at : typeof q.at === "string" ? anchorOf(state, now, q.at, `${path}.at`) : null
  if (!at) throw new KultureError("bad_params", `\`${path}.at\` es un ancla ("top", "bottom-front") o un punto del mundo.`, { path: `${path}.at`, received: q.at })
  return { on: other.id, at: inside(state, now, at) }
}

export const FRONTS: { readonly [side: string]: Vec3 } = { front: [0, -1, 0], back: [0, 1, 0], right: [1, 0, 0], left: [-1, 0, 0], top: [0, 0, 1], bottom: [0, 0, -1] }
const frontOf = (o: Obj, side: string | null | undefined): Vec3 => (o.camera || o.light ? [0, 0, -1] : FRONTS[side ?? "front"])

/** Un eje del mundo: por su letra o como dirección. */
function axisOf(v: unknown): Vec3 {
  const name = typeof v === "string" ? /^([+-]?)([xyz])$/i.exec(v.trim()) : null
  if (name) {
    const a: Vec3 = [0, 0, 0]
    a["xyz".indexOf(name[2].toLowerCase())] = name[1] === "-" ? -1 : 1
    return a
  }
  if (isPoint(v) && v3.len(v) > 1e-9) return v3.norm(v)
  throw new KultureError("bad_params", '`axis` es un eje del mundo: "x", "y", "z", o una dirección [x, y, z].', { path: "axis", received: v, example: { turn: 90, axis: "z", pivot: "left" } })
}

/** Un giro por su eje y sus grados. */
function axisAngle(q: Quat): { axis: Vec3; deg: number } {
  const s = Math.hypot(q[0], q[1], q[2]), k = q[3] < 0 ? -1 : 1
  return s < 1e-12 ? { axis: [0, 0, 1], deg: 0 } : { axis: [(q[0] * k) / s, (q[1] * k) / s, (q[2] * k) / s], deg: (Math.atan2(s, Math.abs(q[3])) * 360) / Math.PI }
}

// ------------------------------------------------------------------ qué cambia

const valueParams = {
  visible: S.bool("Aparece al empezar (true) o desaparece al acabar (false), con lo que cuelga de él.", { optional: true }),
  power: S.num("Luz: vatios a los que llega (0 la apaga).", { optional: true, min: 0 }),
  level: S.num("Luz: cuánta llega a lo que apunta (1 = bien iluminado), en vez de `power`.", { optional: true, min: 0 }),
  color: S.color("Luz, humo o material: color al que llega.", { optional: true }),
  angle: S.num("Foco: abertura del cono, en grados.", { optional: true, min: 0, max: 179 }),
  lens: S.num("Cámara: focal en mm (un zoom).", { optional: true, min: 8, max: 600 }),
  fstop: S.any("Cámara: apertura (1.4 desenfoca mucho, 16 casi nada, null todo nítido).", { optional: true, nullable: true }),
  focus: S.any("Cámara: qué pasa a estar nítido, un objeto o un punto (cambio de foco). null = a donde mira.", { optional: true, nullable: true, names: "object" }),
  exposure: S.num("Cámara: compensación de exposición en pasos, que se suma a la de la escena.", { optional: true, min: -10, max: 10 }),
  roll: S.num("Cámara: inclinación sobre su eje, en grados.", { optional: true, min: -3600, max: 3600 }),
  ortho: S.num("Cámara sin perspectiva: metros que abarca el lado mayor.", { optional: true, min: 1e-4 }),
  opacity: S.num("Humo o material: cuánto tapa, de 0 a 1.", { optional: true, min: 0, max: 1 }),
  glow: S.num("Humo, fuego, o las capas de un material que dan luz (una pantalla, un dibujo que brilla): su fuerza. Con varias, la de la más fuerte; las demás la siguen.", { optional: true, min: 0, max: 10000 }),
  emissive: S.color("Material: color de la luz que emite.", { optional: true }),
  emissiveStrength: S.num("Material: cuánto brilla (una pantalla que se enciende).", { optional: true, min: 0 }),
  roughness: S.num("Material: 0 espejo, 1 mate.", { optional: true, min: 0, max: 1 }),
  metallic: S.num("Material: 0 no metal, 1 metal.", { optional: true, min: 0, max: 1 }),
  transmission: S.num("Material: 0 opaco, 1 vidrio.", { optional: true, min: 0, max: 1 }),
  morph: S.any("Malla con formas clave: { forma: peso }.", { optional: true }),
}
type ValueParam = keyof typeof valueParams
const VALUE_PARAMS = Object.keys(valueParams) as ValueParam[]
const MATERIAL: ValueParam[] = ["color", "opacity", "emissive", "emissiveStrength", "roughness", "metallic", "transmission", "glow"]
/** Lo que se puede cambiar de cada clase de cosa, y cómo se llama en ella. */
const CHANGES: { readonly [kind: string]: { readonly [param: string]: string } } = {
  light: { power: "light.power", level: "light.power", color: "light.color", angle: "light.angle" },
  camera: { lens: "camera.lens", fstop: "camera.fstop", focus: "camera.focus", roll: "camera.roll", exposure: "camera.exposure", ortho: "camera.ortho" },
  volume: { opacity: "volume.opacity", color: "volume.color", glow: "volume.glow.strength" },
}
const WHAT_IS: { readonly [kind: string]: string } = { mesh: "una malla", empty: "un grupo", light: "una luz", camera: "una cámara", rig: "un esqueleto", volume: "humo o fuego" }

/** Los valores que se piden para un objeto, por su nombre de dentro. `at`: la escena con el objeto ya en su sitio (para saber cuánta luz llega). */
function valuesFor(tx: Tx, o: Obj, p: Record<string, any>, at: () => State): { [what: string]: Value } {
  const out: { [what: string]: Value } = {}, names = CHANGES[o.kind] ?? {}
  for (const k of VALUE_PARAMS) {
    if (p[k] === undefined) continue
    if (k === "visible") out.visible = p.visible
    else if (k === "morph") Object.assign(out, morphsFor(o, p.morph))
    else if (!names[k]) {
      const mats = o.kind === "mesh" && MATERIAL.includes(k) ? o.materials : []
      throw new KultureError("bad_params", `\`${k}\` no es algo de "${o.id}", que es ${WHAT_IS[o.kind]}.`, {
        path: k, hint: o.kind === "mesh" && MATERIAL.includes(k) ? (mats.length ? `Eso es de su material: cambia con todos los objetos que lo lleven.` : "Eso es de un material y no tiene ninguno: créalo con material.create y asígnalo.") : `De ${WHAT_IS[o.kind]} cambian: ${["visible", ...Object.keys(names), ...(o.morphs ? ["morph"] : [])].join(", ")}, y su sitio, giro y tamaño.`,
        ...(mats.length ? { example: { op: "anim.tween", material: mats[0], [k]: p[k] } } : {}),
      })
    } else if (k === "level") {
      if (p.power !== undefined) throw new KultureError("bad_params", "Usa `power` o `level`, no los dos.", { path: "level" })
      const st = at(), now = st.objects.get(o.id)!, l = now.light!, d = l.aim ? v3.dist(originOf(st, now), l.aim) : 1
      out["light.power"] = powerForIrradiance(l.type, l.size, Math.max(d, 1e-6), LEVEL_IRRADIANCE * p.level)
    } else if (k === "fstop") {
      if (p.fstop !== null && !(num(p.fstop) && p.fstop >= 0.5 && p.fstop <= 64)) throw new KultureError("bad_params", "`fstop` va de 0.5 a 64, o null para que todo salga nítido.", { path: "fstop", received: p.fstop })
      out["camera.fstop"] = p.fstop
    } else if (k === "focus") {
      if (p.focus !== null && typeof p.focus !== "string" && !isPoint(p.focus)) throw new KultureError("bad_params", "`focus` es el id de un objeto, un punto [x, y, z] o null.", { path: "focus", received: p.focus })
      out["camera.focus"] = typeof p.focus === "string" ? tx.obj(p.focus).id : p.focus
      if (!o.camera!.fstop && !p.fstop && !(o.motion?.moves ?? []).some((m) => m.set?.["camera.fstop"])) tx.warnings.push(`"${o.id}" lo ve todo nítido: el cambio de foco no se notará hasta que le pongas una apertura (camera.update { id: "${o.id}", fstop: 2.8 }).`)
    } else if (k === "ortho") {
      if (!o.camera!.ortho) throw new KultureError("bad_params", `"${o.id}" tiene perspectiva: no puede pasar poco a poco a no tenerla.`, { path: "ortho", hint: "Para acercarla, cambia `lens` o muévela." })
      out["camera.ortho"] = p.ortho
    } else if (k === "glow" && !o.volume!.glow) throw new KultureError("bad_params", `"${o.id}" no tiene luz propia que cambiar.`, { path: "glow", hint: "Dásela antes, aunque sea poca, con volume.update { glow }." })
    else out[names[k]] = p[k]
  }
  if (p.lens !== undefined && o.camera?.ortho) throw new KultureError("bad_params", `"${o.id}" no tiene perspectiva: no hay focal que cambiar.`, { path: "lens", hint: "Para acercarte, cambia `ortho`." })
  return out
}

function morphsFor(o: Obj, v: unknown): { [what: string]: Value } {
  const keys = o.morphs?.keys ?? {}, names = Object.keys(keys)
  if (!names.length) throw new KultureError("bad_params", `"${o.id}" no tiene formas clave.`, { path: "morph", hint: "Créalas con morph.make. Las tiene la malla, no su esqueleto." })
  if (!v || typeof v !== "object" || Array.isArray(v) || !Object.keys(v).length) throw new KultureError("bad_params", "`morph` es { forma: peso }.", { path: "morph", received: v, example: { morph: { [names[0]]: 1 } } })
  return Object.fromEntries(Object.entries(v).map(([k, w]) => {
    if (!keys[k]) throw new KultureError("not_found", `"${o.id}" no tiene ninguna forma clave "${k}".`, { path: `morph.${k}`, hint: `Tiene: ${names.join(", ")}.${suggest(k, names)}` })
    if (!num(w) || w < -1 || w > 2) throw new KultureError("bad_params", `morph.${k} va de -1 a 2 (1 = entera).`, { path: `morph.${k}`, received: w })
    if (keys[k].drive) throw new KultureError("bad_params", `«${k}» la mueve el hueso «${keys[k].drive!.bone}» al doblarse: no se anima a mano.`, { path: `morph.${k}`, hint: "Anima el hueso, o suéltala con morph.edit { drive: false }." })
    return [`morphs.${k}`, w]
  }))
}

// ------------------------------------------------------------------ la respuesta

/** Cómo está un objeto en un instante, en pocas palabras. */
export function whereIs(state: State, id: string, turned: boolean): Record<string, unknown> {
  const o = state.objects.get(id)!, box = bodiless(o) ? null : wholeBox(state, o), aim = o.camera?.aim ?? o.light?.aim
  return { ...(o.rig ? { stands: rv(footing(state, o)) } : { position: rv(originOf(state, o)) }), ...(turned && !aim ? { rotation: rv(o.r) } : {}), ...(box && boxValid(box) ? { min: rv(box.min), max: rv(box.max) } : {}), ...(aim ? { aimsAt: rv(aim) } : {}) }
}
/** Avisa si acaba medio enterrado algo que no lo estaba. */
function sinks(tx: Tx, o: Obj, then: State, t: number): void {
  const a = wholeBox(tx.state, o), b = wholeBox(then, then.objects.get(o.id)!)
  if (boxValid(a) && boxValid(b) && b.min[2] < -0.005 && a.min[2] >= -0.005) tx.warnings.push(`En el segundo ${r3(t)}, "${o.id}" queda ${r3(-b.min[2])} m por debajo de z = 0.${b.min[2] > -boxSize(b)[2] ? ' Si `to` es un punto del suelo, di que lo que se apoya ahí es su base: anchor: "bottom".' : ""}`)
}
/** Lo que se calla de una malla que sigue a otra cosa: moverla a ella sola no es lo que se quiere. */
export function follows(tx: Tx, o: Obj): void {
  if (o.skin) tx.warnings.push(`"${o.id}" sigue a su esqueleto "${o.skin.rig}": para mover al personaje entero, mueve el esqueleto.`)
  const user = [...tx.objects.values()].find((x) => shapedBy(x).includes(o.id))
  if (user) tx.warnings.push(`La forma de "${user.id}" depende de "${o.id}" y cambiará con él.`)
}

/** Los objetos de una lista menos los que cuelgan de otro de la lista, que ya van con él. */
function heads(tx: Tx, ids: string[]): Obj[] {
  const all = new Set(ids.map((id) => tx.obj(id).id)), carried: string[] = [], out: Obj[] = []
  for (const id of all) {
    let up = tx.objects.get(id)!.parent
    for (let n = 0; up && !all.has(up) && n < 256; n++) up = tx.objects.get(up)?.parent ?? null
    up ? carried.push(id) : out.push(tx.obj(id))
  }
  if (carried.length) tx.warnings.push(`${idRanges(carried).map((id) => `"${id}"`).join(", ")} ${carried.length > 1 ? "cuelgan" : "cuelga"} de otro objeto de la lista y ya ${carried.length > 1 ? "van" : "va"} con él.`)
  return out
}

/** La respuesta de una orden sobre varios objetos: uno a uno, o los primeros si son muchos. */
const answer = (tx: Tx, list: Record<string, unknown>[]): Record<string, unknown> => ({ ...(list.length === 1 ? list[0] : { objects: list.slice(0, 12), ...(list.length > 12 ? { more: list.length - 12 } : {}) }), sceneLength: r3(timeLength(tx.state)) })

// ------------------------------------------------------------------ de aquí a allí

const PLACES = ["move", "to", "on", "turn", "rotate", "scale", "lookAt"]

defineOp({
  name: "anim.tween",
  label: "Animar",
  summary:
    'De un segundo a otro, algo cambia: un objeto se mueve (`move`, `to`, `on`), gira los grados que sean (`turn`, sobre una bisagra con `pivot`), crece, mira a algo, se enciende, aparece o desaparece. Y con `set`, cualquier otro valor del documento, con el nombre que tiene en la orden que lo cambia: el ancho de un bisel, las copias de una fila, la capa de óxido de un material, la medida de una figura o de un componente, la altura del sol, la niebla, la exposición (target: "scene"). O con `change`, una orden de las que cambian algo, entera, hecha poco a poco. La escena no cambia: es de donde parte, y si recolocas el objeto se mueve igual. Varios movimientos se suman; repetir un `name` sustituye a aquel. Míralo con look { times: 6 } y compruébalo con ask { what: "motion" }; ask { what: "animatable", id } dice qué se le puede animar a algo.',
  params: {
    target: S.refs('Objeto u objetos: mallas, grupos, luces, cámaras, humo, curvas, componentes, esqueletos (el personaje entero). "scene": la escena (cielo, sol, niebla, fondo, exposición, dibujo).', { optional: true }),
    material: S.mat("En vez de `target`: un material, para cambiar su color, brillo, opacidad o sus capas.", { optional: true }),
    set: S.any('Cualquier valor suyo, por su nombre: { "bevel.width": 0.03 }, { "array.count": 12 }, { "oxido.amount": 1 }, { height: 1.2 } en un componente o una figura, { sunElevation: 4, "fog.visibility": 20 } en la escena.', { optional: true }),
    change: S.any('En vez de `target`: una orden de las que cambian algo, o varias, y se hace poco a poco: { op: "scene.environment", sunElevation: 5 }, { op: "material.update", id: "piel", roughness: 0.2 }.', { optional: true }),
    name: S.str("Nombre del movimiento. Si el objeto ya tiene uno así, lo sustituye.", { optional: true }),
    ...when,
    move: S.vec3("Cuánto se desplaza [x, y, z], en los ejes de su padre si cuelga de algo girado (`to` va siempre en los del mundo).", { optional: true }),
    to: S.any("A qué punto del mundo llega (o al sitio de un objeto, por su id).", { optional: true, names: "object" }),
    on: { ...placementParams.on, desc: 'Llega pegado a un lado de otro, centrado: { object: "mesa", side: "left" }. Solo el nombre: encima.' },
    anchor: S.str('Con `to`: qué punto suyo llega ahí: "center" (por defecto), "bottom", "top"… Una cámara o una luz llegan con su origen; un personaje, con los pies.', { optional: true }),
    lift: S.num("Con `move`, `to` u `on`: cuántos metros se levanta a mitad de camino, en arco (un salto con ease: linear, pasar por encima de algo). Con `on` se calcula solo si en línea recta lo atravesaría; 0 va recto.", { optional: true, min: -1000, max: 1000 }),
    turn: S.num("Grados que gira, los que sean (720 son dos vueltas). Positivo: al contrario de las agujas del reloj mirando desde la punta del eje.", { optional: true }),
    axis: S.any('Con `turn`: eje del mundo sobre el que gira: "x", "y", "z" (por defecto, de pie) o una dirección.', { optional: true }),
    pivot: S.any('Qué punto no se mueve al girar o crecer: un lado suyo ("left" es una bisagra, "bottom" crece desde el suelo), un punto del mundo, o el id de otro objeto (dar vueltas a su alrededor). Por defecto, su origen; un personaje, donde pisa.', { optional: true, names: "object" }),
    rotate: S.vec3("Giro como el de object.transform: se suma a su rotación, en grados.", { optional: true }),
    scale: S.vec3("Por cuánto se multiplica su tamaño (un número o [x, y, z]).", { optional: true }),
    lookAt: S.any("A qué acaba mirando: un punto, un objeto (lo sigue si se mueve) o { object, bone }. Una cámara o una luz que solo se mueve sigue mirando a lo que miraba; con null, no gira.", { optional: true, nullable: true, names: "object" }),
    front: S.enum(SIDE_NAMES, "Con `lookAt`: qué lado suyo mira (el frente, −Y, si no se dice).", { optional: true }),
    ...valueParams,
    ...rhythm,
  },
  examples: [
    { target: "puerta", turn: 100, pivot: "left", start: 0.5, end: 1.6 },
    { target: "camara", to: [1.5, -2, 1.4], lookAt: "taza", duration: 3 },
    { target: "caja", on: { object: "mesa", side: "top" }, start: 1, end: 2, ease: "bounce" },
    { target: "lampara", power: 0, start: 2, duration: 0.2 },
    { material: "pantalla", emissiveStrength: 6, start: 1, duration: 0.3 },
    { target: "aspas", turn: 360, loop: true, ease: "linear", duration: 0.8 },
    { target: "caja", set: { "bevel.width": 0.05 }, start: 1, end: 2, ease: { overshoot: 0.2 } },
    { target: "scene", set: { sunElevation: 4, haze: 3 }, duration: 6 },
    { material: "acero", set: { "oxido.amount": 1 }, duration: 5 },
  ],
  more: loose,
  run(tx, p, given) {
    const time = spanOf(p), own = getOp("anim.tween").params
    p.ease = readPace(p.ease)
    // Lo que se ha escrito suelto, sin meterlo en `set`: width: 0.03, sunElevation: 5
    const entries: [string, unknown][] = [...(p.set === undefined ? [] : flatSet(p.set)), ...[...given].filter((k) => !Object.hasOwn(own, k) && p[k] !== undefined).map((k): [string, unknown] => [k, p[k]])]
    if ([p.target, p.material, p.change].filter((x) => x !== undefined).length !== 1) throw new KultureError("bad_params", 'Di qué se anima: `target` (objetos, o "scene"), `material` o `change` (una orden entera), uno de los tres.', { path: "target" })
    if (p.change !== undefined) return tweenChange(tx, p, given, time)
    if (p.material !== undefined) return tweenMaterial(tx, p, given, time, entries)
    if ((p.target as string[]).some((id) => isSceneName(tx, id))) return tweenScene(tx, p, given, time, entries)
    const places = PLACES.filter((k) => p[k] !== undefined), values = [...VALUE_PARAMS.filter((k) => p[k] !== undefined), ...entries.map(([k]) => k)]
    if (!places.length && !values.length) throw new KultureError("bad_params", "Di qué hace: moverse (move, to, on), girar (turn, rotate), crecer (scale), mirar (lookAt) o cambiar algo (visible, power, lens, color…; cualquier otro valor, con `set`).", { path: "move" })
    for (const [a, b] of [["to", "on"], ["to", "move"], ["on", "move"], ["turn", "rotate"], ["rotate", "lookAt"], ["turn", "lookAt"]]) if (p[a] !== undefined && p[b] !== undefined && p[b] !== null) throw new KultureError("bad_params", `\`${a}\` y \`${b}\` no van juntos.`, { path: b, hint: a === "to" || a === "on" ? "Uno dice dónde acaba y el otro cuánto se desplaza." : "Pide uno de los dos; para hacer las dos cosas, usa dos anim.tween." })
    for (const [k, needs] of [["anchor", ["to"]], ["lift", ["move", "to", "on"]], ["axis", ["turn"]], ["pivot", ["turn", "rotate", "scale"]], ["front", ["lookAt"]]] as const) if (p[k] !== undefined && !needs.some((n) => p[n] !== undefined && p[n] !== null)) throw new KultureError("bad_params", `\`${k}\` va con ${needs.map((n) => `\`${n}\``).join(" o ")}.`, { path: k })
    const list = places.length ? heads(tx, p.target) : [...new Set((p.target as string[]).map((id) => tx.obj(id)))]
    const out = list.map((o, i) => {
      const late = i * p.stagger, m = tweenOf(tx, o, p, { start: time.start + late, end: time.end + late }, entries), values = entries.length ? changed(tx, { of: "object", id: o.id }, m) : null
      tx.update(o.id, { motion: withMove(tx.obj(o.id).motion, m) })
      follows(tx, o)
      if (values) checkWay(tx, o.id, m.start, m.end, Object.keys(m.set ?? {}))
      const done = whenDone(tx, tx.obj(o.id), m, true)
      if (places.length) sinks(tx, o, done.state, done.t)
      return { id: o.id, name: m.name, start: r3(m.start), end: r3(m.end), ...(places.length || (entries.length && (m.by || m.turn || m.scale)) ? { [m.arrive ? "comesFrom" : m.back ? "reaches" : "ends"]: whereIs(done.state, o.id, !!(m.turn || m.look)) } : {}), ...(m.arc && p.lift === undefined ? { lift: r3(v3.len(m4.dir(parentOf(done.state, tx.obj(o.id)) ?? m4.identity(), m.arc))) } : {}), ...(m.set?.["light.power"] !== undefined ? { power: r3(m.set["light.power"] as number) } : {}), ...(values ? { changes: values } : {}) }
    })
    tx.focus(list[0].id)
    return answer(tx, out)
  },
})

/** Lo que se puede escribir suelto en anim.tween además de lo suyo: los valores de aquello que se anima, con su nombre. */
function loose(tx: Tx, raw: Record<string, unknown>): Record<string, Spec> {
  const own = getOp("anim.tween").params, more = Object.keys(raw).filter((k) => !Object.hasOwn(own, k))
  if (!more.length) return {}
  const id = [raw.target].flat()[0], thing: Animated | undefined = raw.material !== undefined ? tx.materials.get(tx.named(String(raw.material), "material")) : isSceneName(tx, id) ? tx.scene : typeof id === "string" ? tx.objects.get(tx.named(id)) : undefined
  return Object.fromEntries(more.filter((k) => thing && !alsoCalled(k, Object.keys(own), raw) && wayTo(thing, k) !== null).map((k) => [k, S.any("Un valor suyo.", { optional: true })]))
}
/** De qué a qué va cada valor, para la respuesta. */
function changed(tx: Tx, w: Owner, m: Move): Record<string, unknown> {
  const others = { ...thingOf(tx, w).motion, moves: (thingOf(tx, w).motion?.moves ?? []).filter((x) => x.name !== m.name) }, was = thingOf(sceneAs(tx, w, others, m.arrive ? m.end : m.start), w), brief = (v: unknown): unknown => (typeof v === "number" ? sig(v) : Array.isArray(v) ? v.map(brief) : v)
  return Object.fromEntries(Object.entries(m.set ?? {}).slice(0, 12).map(([k, v]) => { const from = brief(valueOf(was, k) ?? m.was?.[k]); return [nameOf(k), m.arrive ? [brief(v), from] : [from, brief(v)]] }))
}
/** Un movimiento con esos valores. */
const withWanted = (m: Move, x: Wanted): Move => ({ ...m, ...(Object.keys({ ...m.set, ...x.set }).length ? { set: { ...m.set, ...x.set } } : {}), ...(Object.keys({ ...m.was, ...x.was }).length ? { was: { ...m.was, ...x.was } } : {}), ...(x.whole.length ? { whole: [...new Set([...(m.whole ?? []), ...x.whole])] } : {}) })

/** El movimiento que pide un anim.tween para un objeto. */
function tweenOf(tx: Tx, o: Obj, p: Record<string, any>, time: { start: number; end: number }, entries: readonly (readonly [string, unknown])[] = []): Move {
  const does = p.turn !== undefined || p.rotate ? "girar" : p.move || p.to !== undefined || p.on ? "mover" : p.scale ? "escalar" : p.lookAt != null ? "mirar" : p.visible === true ? "aparecer" : p.visible === false ? "desaparecer" : "cambiar"
  const name = nameFor(tx, o, p.name, does, time), others = { ...o.motion, moves: (o.motion?.moves ?? []).filter((m) => m.name !== name) }
  // Desde dónde se miden los ejes y las bisagras: como esté justo cuando empieza (o cuando acaba, si viene de otro sitio)
  let here: State | null = null
  const from = (): State => (here ??= (entries.length || p.pivot !== undefined ? sceneWith : partWith)(tx, o, others, p.arrive ? time.end : time.start)), self = (): Obj => from().objects.get(o.id)!
  const about = (): Vec3 => (p.pivot === undefined ? (o.rig ? footingOf(tx.state, o as Obj & { rig: RigDef }) : [0, 0, 0]) : inside(from(), self(), pivotOf(tx, from(), self(), p.pivot)))
  let m: Move = { name, ...time, ...paceOf(p) }
  if (p.scale) m = { ...m, scale: { by: p.scale, about: about() } }
  if (p.turn !== undefined) {
    const P = parentOf(from(), self()), up = P && rigid(P), axis = axisOf(p.axis ?? "z")
    m = { ...m, turn: { axis: qrot(qconj(qeuler(self().r)), up ? m4.dir(m4.invert(up), axis) : axis), deg: p.turn * (P && m4.det3(P) < 0 ? -1 : 1), about: about() } }
  }
  if (p.rotate) m = { ...m, turn: { ...turnAs(self().r, p.rotate), about: about() } }
  if (p.move) m = { ...m, by: p.move }
  if (p.to !== undefined || p.on) {
    const { state } = whenDone(tx, { ...o, motion: others }, m), now = state.objects.get(o.id)!
    let goal: Vec3, held: Vec3
    if (p.on) {
      const box = wholeBox(state, now)
      if (!boxValid(box)) throw new KultureError("bad_params", `"${o.id}" no tiene geometría que apoyar.`, { path: "on", hint: "Usa `to` con un punto." })
      if (leansOn(tx.objects, p.on.object, o.id)) throw new KultureError("bad_params", `"${p.on.object}" depende de "${o.id}": no puede ir a donde esté.`, { path: "on.object" })
      held = originOf(state, now)
      goal = v3.add(held, placementDelta({ state, obj: (id: string) => state.objects.get(tx.obj(id).id)! } as Tx, box, { on: p.on })!)
    } else {
      const spot = typeof p.to === "string" ? middleOf(state, state.objects.get(tx.obj(p.to).id)!) : p.to
      if (!isPoint(spot)) throw new KultureError("bad_params", "`to` es un punto del mundo [x, y, z] o el id de un objeto.", { path: "to", received: p.to, hint: "Para dejarlo encima de algo, usa `on`." })
      goal = spot
      held = p.anchor !== undefined ? anchorOf(state, now, p.anchor, "anchor") : o.rig ? footing(state, now) : bodiless(o) ? originOf(state, now) : middleOf(state, now)
    }
    const P = parentOf(state, now), of = inside(state, now, held)
    m = { ...m, to: P ? m4.point(m4.invert(P), goal) : goal, ...(v3.len(of) > 1e-9 ? { of } : {}) }
  }
  if (p.lift) m = { ...m, arc: upwards(parentOf(from(), self()), p.lift) }
  else if (p.on && p.lift === undefined) m = clearing(tx, o, others, m, p.on.object, parentOf(from(), self()))
  if (p.lookAt === null) m = { ...m, look: null }
  else if (p.lookAt !== undefined) {
    const { state } = whenDone(tx, { ...o, motion: others }, m)
    m = { ...m, look: spotOf(tx, state, p.lookAt, "lookAt", o), ...(o.camera || o.light ? {} : { front: frontOf(o, p.front), ...(o.rig ? { eye: footingOf(tx.state, o as Obj & { rig: RigDef }) } : { climb: true }) }) }
  }
  const set = valuesFor(tx, o, p, () => whenDone(tx, { ...o, motion: others }, m).state)
  if (Object.keys(set).length) m = { ...m, set }
  if (entries.length) {
    const want = wantedBy(tx, { of: "object", id: o.id }, entries, from()), was = self(), clash = (["t", "r", "s"] as const).find((k) => want.place[k] && (k === "t" ? m.by || m.to : k === "r" ? m.turn || m.look : m.scale))
    if (clash) throw new KultureError("bad_params", `Ya se dice por otro lado ${clash === "t" ? "a dónde va" : clash === "r" ? "cuánto gira" : "cuánto crece"}.`, { path: "set", hint: "Pide una de las dos cosas." })
    m = withWanted(seated(m, was, want), want)
  }
  if (!m.set && !m.to && !m.look && !(m.by && v3.len(m.by) > 0) && !m.turn?.deg && !(m.scale && m.scale.by.some((k) => k !== 1))) throw new KultureError("no_effect", `Eso deja a "${o.id}" como está.`)
  return m
}

/** Tantos metros hacia arriba del mundo, en el espacio de un padre. */
export const upwards = (P: Mat4 | null, h: number): Vec3 => (P ? m4.dir(m4.invert(P), [0, 0, h]) : [0, 0, h])

/** Si en línea recta se metería en aquello a lo que va o en lo que tenga encima, el arco más bajo que lo pasa por encima. */
function clearing(tx: Tx, o: Obj, others: Motion, m: Move, onto: string, P: Mat4 | null): Move {
  const bodies = (id: string): string[] => [tx.obj(id), ...descendants(tx.state, tx.obj(id).id)].filter((x) => x.kind === "mesh" && x.mesh && isShown(tx.state, x, tx.obj(id).id)).map((x) => x.id), mine = bodies(o.id), end = whenDone(tx, { ...o, motion: others }, m), begin = sceneWith(tx, o, others, m.start), boxAt = (s: State): Box => wholeBox(s, s.objects.get(o.id)!), A0 = boxAt(begin), B0 = boxAt(end.state), way = boxUnion(A0, B0)
  // Lo que hay por el camino, sin quien lo lleva ni lo que ya tocaba al salir o toca al llegar
  const bearers = new Set((others.moves ?? []).flatMap((x) => (x.held ? [x.held.on] : []))), hits = (a: Box, b: Box): boolean => [0, 1, 2].every((k) => a.min[k] < b.max[k] - 1e-3 && b.min[k] < a.max[k] - 1e-3)
  const near = [...begin.objects.values()].filter((x) => x.kind === "mesh" && x.mesh && !mine.includes(x.id) && !(x.skin && bearers.has(x.skin.rig)) && isShown(begin, x)).filter((x) => { const b = worldBox(begin, x); return hits(way, b) && !hits(A0, b) && !hits(B0, b) }).map((x) => x.id)
  const its = [...new Set([...bodies(onto), ...near])].filter((id) => !mine.includes(id))
  if (!mine.length || !its.length) return m
  const STEPS = 20, pierces = (x: Move): boolean => {
    const objects = new Map(tx.objects)
    objects.set(o.id, { ...o, motion: withMove(others, x) })
    const all: State = { objects, materials: tx.materials, scene: tx.scene }
    for (let i = 1; i < STEPS; i++) {
      const now = stateAtTime(all, x.start + ((x.end - x.start) * i) / STEPS)
      for (const a of mine) for (const b of its) {
        const A = now.objects.get(a)!, B = now.objects.get(b)!, p = worldBox(now, A), q = worldBox(now, B)
        // Un milímetro de roce no es atravesarlo: deslizarse por encima de la mesa
        if ([0, 1, 2].every((k) => Math.min(p.max[k], q.max[k]) - Math.max(p.min[k], q.min[k]) > 1e-3) && contact().surfaceDistance(now, A, B, 1e-6)?.distance === 0) return true
      }
    }
    return false
  }
  if (!pierces(m)) return m
  const { state } = end, far = Math.max(v3.dist(originOf(tx.state, o), originOf(state, state.objects.get(o.id)!)), ...boxSize(wholeBox(tx.state, tx.obj(onto)))), arched = (h: number): Move => ({ ...m, arc: upwards(P, h) })
  let lo = 0, hi = far / 8
  while (hi < far * 2.1 && pierces(arched(hi))) (lo = hi), (hi *= 2)
  if (hi >= far * 2.1) return tx.warnings.push(`Para llegar, "${o.id}" atraviesa "${onto}" y levantarlo no basta: llévalo por fuera con anim.path.`), m
  for (let n = 0; n < 4; n++) pierces(arched((lo + hi) / 2)) ? (lo = (lo + hi) / 2) : (hi = (lo + hi) / 2)
  return arched(hi * 1.08)
}

/** Qué punto del mundo no se mueve: un lado del objeto, un punto, o el centro de otro. */
function pivotOf(tx: Tx, state: State, o: Obj, v: unknown): Vec3 {
  if (isPoint(v)) return v
  if (typeof v === "string") return isAnchor(v) ? anchorOf(state, o, v, "pivot") : middleOf(state, state.objects.get(tx.obj(v).id)!)
  throw new KultureError("bad_params", '`pivot` es un lado suyo ("left", "bottom-back"), un punto del mundo [x, y, z] o el id de otro objeto.', { path: "pivot", received: v, example: { turn: 90, pivot: "left" } })
}

/** Sumar unos grados a la rotación de un objeto, como un giro suyo: con uno solo de los tres, los grados que sean; con varios, por el camino más corto. */
function turnAs(r: Vec3, add: Vec3): { axis: Vec3; deg: number } {
  const which = [0, 1, 2].filter((k) => add[k])
  if (which.length === 1) {
    const k = which[0], unit: Vec3 = [0, 0, 0]
    unit[k] = 1
    return { axis: k === 0 ? unit : qrot(qconj(k === 1 ? qeuler([r[0], 0, 0]) : qeuler(r)), unit), deg: add[k] }
  }
  if (add.some((d) => Math.abs(d) > 180)) throw new KultureError("bad_params", "Más de media vuelta en varios ejes a la vez no se sabe por dónde va.", { path: "rotate", received: add, hint: "Usa `turn` con `axis`: gira los grados que sean sobre un eje.", example: { turn: 360, axis: "z" } })
  return axisAngle(qmul(qconj(qeuler(r)), qeuler(v3.add(r, add))))
}

/** El sitio, el giro o el tamaño a los que se quiere llegar, como lo que cambian desde donde está. */
function seated(m: Move, was: Pick<Obj, "t" | "r" | "s">, { place }: Wanted): Move {
  if (place.t) m = { ...m, by: v3.sub(place.t, was.t) }
  if (place.r) m = { ...m, turn: { ...turnAs(was.r, v3.sub(place.r, was.r)), about: [0, 0, 0] } }
  if (place.s) {
    if (was.s.some((v, i) => !v && place.s![i])) throw new KultureError("bad_params", "Desde un tamaño cero no se sabe cuánto crece.", { path: "set.scale", hint: "Que en la escena tenga su tamaño, y que llegue a él: scale: 0 con arrive: true." })
    m = { ...m, scale: { by: place.s.map((v, i) => (was.s[i] ? v / was.s[i] : 1)) as Vec3, about: [0, 0, 0] } }
  }
  return m
}

/** Se queja de lo que no va con algo que no está en ningún sitio: un material, la escena. */
function onlyWhen(given: ReadonlySet<string>, own: readonly string[], who: string, hint: string): void {
  const all = getOp("anim.tween").params, wrong = [...given].find((k) => Object.hasOwn(all, k) && !own.includes(k) && !["name", "set", ...Object.keys(when), ...Object.keys(rhythm)].includes(k))
  if (wrong) throw new KultureError("bad_params", `\`${wrong}\` no es algo de ${who}.`, { path: wrong, hint })
}
/** Un movimiento para algo que solo tiene valores, puesto. */
function settle(tx: Tx, w: Owner, p: Record<string, any>, time: { start: number; end: number }, want: Wanted, more: { [what: string]: Value } = {}): { name: string; start: number; end: number; changes: Record<string, unknown> } {
  const thing = thingOf(tx, w)
  let m = withWanted({ name: nameFor(tx, thing, p.name, "cambiar", time), ...time, ...paceOf(p) }, want)
  if (Object.keys(more).length) m = { ...m, set: { ...more, ...m.set } }
  const values = changed(tx, w, m)
  putMotion(tx, w, withMove(thing.motion, m))
  return { name: m.name, start: r3(m.start), end: r3(m.end), changes: values }
}
/** Desde qué escena se cuenta lo que cambia: la de justo cuando empieza, o la de cuando acaba si viene de ahí. */
function startOf(tx: Tx, w: Owner, p: Record<string, any>, time: { start: number; end: number }): State {
  const { motion } = thingOf(tx, w)
  return sceneAs(tx, w, motion && { ...motion, moves: (motion.moves ?? []).filter((m) => m.name !== p.name) }, p.arrive ? time.end : time.start)
}

/** La escena entera: su cielo, su niebla, su revelado. */
function tweenScene(tx: Tx, p: Record<string, any>, given: ReadonlySet<string>, time: { start: number; end: number }, entries: [string, unknown][]): Record<string, unknown> {
  if (p.target.length > 1) throw new KultureError("bad_params", "La escena se anima aparte de los objetos: usa dos anim.tween.", { path: "target" })
  onlyWhen(given, ["target", "exposure"], "la escena", "De la escena cambian su cielo (sunElevation, hour, haze, strength…), fog, aerial, drift, background, exposure, contrast, warmth, bloom, drawn…")
  // La exposición, que también es de una cámara, aquí es la de la escena
  const w: Owner = { of: "scene", id: "" }, all: [string, unknown][] = [...entries, ...(given.has("exposure") ? [["exposure", p.exposure] as [string, unknown]] : [])]
  if (!all.length) throw new KultureError("bad_params", "Di qué cambia de la escena.", { path: "set", example: { op: "anim.tween", target: "scene", set: { sunElevation: 4 }, duration: 6 } })
  if (all.some(([k]) => k === "exposure") && tx.scene.exposure === "auto") throw new KultureError("bad_params", "La exposición de la escena es automática: no hay un número desde el que ir.", { path: "set.exposure", hint: 'Pon antes uno (scene.set { exposure: 0 }), o anima la de la cámara, que se suma a la que haya: anim.tween { target: "camara", exposure: 1 }.', example: { op: "scene.set", exposure: 0 } })
  return { scene: true, ...settle(tx, w, p, time, wantedBy(tx, w, all, startOf(tx, w, p, time))), sceneLength: r3(timeLength(tx.state)) }
}

/** Una orden entera, hecha poco a poco: a cada cosa que cambia, su movimiento. */
function tweenChange(tx: Tx, p: Record<string, any>, given: ReadonlySet<string>, time: { start: number; end: number }): Record<string, unknown> {
  const wrong = [...given].find((k) => !["change", "name", ...Object.keys(when), ...Object.keys(rhythm)].includes(k)), from = (): State => stateAtTime(tx.state, p.arrive ? time.end : time.start)
  if (wrong) throw new KultureError("bad_params", `Con \`change\` no va \`${wrong}\`: la orden ya dice de quién es y qué cambia.`, { path: wrong })
  const out = [...wantedFrom(tx, p.change, from()).values()].map(({ owner: w, wanted }) => {
    if (w.of !== "object") return { ...(w.of === "scene" ? { scene: true } : { material: w.id }), ...settle(tx, w, p, time, wanted) }
    const o = tx.obj(w.id), eye = o.camera ?? o.light
    let m = withWanted(seated({ name: nameFor(tx, o, p.name, "cambiar", time), ...time, ...paceOf(p) }, from().objects.get(o.id)!, wanted), wanted)
    // Una cámara o una luz que se recoloca acaba mirando a donde diga la orden, y no gira por su cuenta
    if (eye && wanted.aim && (m.by || m.turn)) { const { turn: _turn, ...rest } = m; m = { ...rest, look: wanted.aim } }
    const values = changed(tx, w, m)
    tx.update(o.id, { motion: withMove(o.motion, m) })
    checkWay(tx, o.id, m.start, m.end, Object.keys(m.set ?? {}))
    return { id: w.id, name: m.name, start: r3(m.start), end: r3(m.end), ...(m.by || m.turn || m.scale || m.look ? { ends: whereIs(whenDone(tx, tx.obj(o.id), m, true).state, o.id, true) } : {}), ...(Object.keys(values).length ? { changes: values } : {}) }
  })
  return { ...(out.length === 1 ? out[0] : { changed: out.slice(0, 12), ...(out.length > 12 ? { more: out.length - 12 } : {}) }), sceneLength: r3(timeLength(tx.state)) }
}

function tweenMaterial(tx: Tx, p: Record<string, any>, given: ReadonlySet<string>, time: { start: number; end: number }, entries: [string, unknown][] = []): Record<string, unknown> {
  const own = getOp("anim.tween").params, old = tx.material(p.material), wrong = [...given].filter((k) => Object.hasOwn(own, k) && !MATERIAL.includes(k as ValueParam) && !["material", "name", "set", ...Object.keys(when), ...Object.keys(rhythm)].includes(k))
  if (wrong.length) throw new KultureError("bad_params", `\`${wrong[0]}\` no es algo de un material.`, { path: wrong[0], hint: `De un material cambian: ${MATERIAL.join(", ")}.` })
  const set = Object.fromEntries(MATERIAL.filter((k) => p[k] !== undefined).map((k) => [k, p[k]])) as { [what: string]: Value }
  if (!Object.keys(set).length && !entries.length) throw new KultureError("bad_params", `Di qué cambia del material: ${MATERIAL.join(", ")}, o cualquier valor suyo con \`set\`.`, { path: "emissiveStrength", example: { op: "anim.tween", material: old.id, emissiveStrength: 5 } })
  if (set.glow !== undefined && !glowsOf(old).length) throw new KultureError("bad_params", `«${old.id}» no lleva ninguna foto, vídeo ni capa que dé luz.`, { path: "glow", hint: "Dásela al ponerla, aunque sea 0: photo { file o video, glow: 0 }, o en una capa, set { emissive }. La luz lisa de un material es emissiveStrength." })
  const covered = Object.keys(set).filter((k) => old.layers?.some((l) => l.amount !== 0 && ((l.set as Record<string, unknown>)[k] !== undefined || (l.set.photo && ["color", "roughness", "metallic"].includes(k)))))
  if (covered.length) tx.warnings.push(`«${old.id}» lleva capas que deciden su ${covered.join(", ")}: puede que el cambio no se vea.${covered.includes("emissiveStrength") ? " Para subir o bajar la luz de sus capas: `glow`." : ""}`)
  if (set.emissiveStrength && !set.emissive && valueOf(old, "emissive") === "#000000") tx.warnings.push(`«${old.id}» emite en negro: dile también de qué color (emissive).`)
  const w: Owner = { of: "material", id: old.id }, m = settle(tx, w, p, time, entries.length ? wantedBy(tx, w, entries, startOf(tx, w, p, time)) : { place: {}, set: {}, was: {}, whole: [], within: {} }, set)
  const users = [...tx.objects.values()].filter((o) => o.materials.includes(old.id)).map((o) => o.id)
  if (!users.length) tx.warnings.push(`Ningún objeto lleva el material «${old.id}».`)
  return { material: old.id, ...m, usedBy: idRanges(users), sceneLength: r3(timeLength(tx.state)) }
}

// ------------------------------------------------------------------ por un camino

/** En qué parte del tramo va por esa parte del recorrido (de 0 a 1), para saber cuándo pasa por un sitio. null si va y viene. */
function timeOf(ease: Move["ease"], far: number): number | null {
  if (!climbs(ease)) return null
  let lo = 0, hi = 1
  for (let n = 0; n < 40; n++) pace(ease, (lo + hi) / 2) < far ? (lo = (lo + hi) / 2) : (hi = (lo + hi) / 2)
  return (lo + hi) / 2
}

defineOp({
  name: "anim.path",
  label: "Seguir un camino",
  summary:
    "Un objeto recorre un camino de puntos a velocidad constante y con el frente por delante: un coche, un pez, una cámara en una grúa, un tren (varios objetos con `gap`). Sale de donde esté. Con `speed` dura lo que haga falta; devuelve lo que mide y cuándo pasa por cada punto, para casar otras cosas con él. Un personaje que anda va mejor con anim.walk, que casa el paso con el camino.",
  params: {
    target: S.refs("Objeto u objetos."),
    path: S.any('Por dónde pasa: puntos del mundo [[x, y, z], …] (el sitio donde está no hace falta ponerlo), o una curva de la escena, { curve: "via" }: va por ella de principio a fin, con sus cuestas y su peralte, y si la curva cambia la sigue.', { names: "object" }),
    name: S.str("Nombre del movimiento. Si el objeto ya tiene uno así, lo sustituye.", { optional: true }),
    ...when,
    speed: S.num("Metros por segundo, en vez de `end` o `duration`.", { optional: true, min: 1e-6 }),
    soft: S.any("Segundos que tarda en coger velocidad y en frenar: un número, o [al salir, al llegar]. En medio va siempre igual; así un coche o una cámara no arrancan de golpe.", { optional: true }),
    closed: S.bool("Da la vuelta y vuelve al primer punto (con `loop` o `repeat`, varias vueltas). Va por el camino desde antes de empezar, aunque el objeto esté en otra parte.", { default: false }),
    curve: S.int("Curva suave que pasa por los puntos: en cuántos tramos se parte cada hueco (0 = en línea recta, con esquinas).", { optional: true, min: 0, max: 64 }),
    bend: S.num("Tramos rectos con las esquinas en arco de este radio.", { optional: true, min: 0 }),
    anchor: S.str('Qué punto suyo va por el camino: "bottom" (por defecto: lo que rueda o se apoya), "center"… Una cámara o una luz van por su origen; un personaje, por donde pisa.', { optional: true }),
    front: S.any('Qué lado va por delante: "front" (−Y, por defecto), "back", "left", "right"… Una cámara o una luz siguen mirando a lo que miraban si no se dice; con "front" miran hacia donde van. null: no gira.', { optional: true, nullable: true }),
    climb: S.bool("Se inclina también en las cuestas (un avión, un pez). Si no, solo gira de pie.", { default: false }),
    lookAt: S.any("A qué mira mientras va, en vez de hacia delante: un punto, un objeto (aunque se mueva) o { object, bone }.", { optional: true, names: "object" }),
    gap: S.num("Con varios: van en fila por el camino, a estos metros uno de otro, todos a la vez (los vagones de un tren).", { optional: true, min: 0 }),
    ...rhythm,
    ease: { ...rhythm.ease, default: "linear" },
  },
  examples: [
    { target: "coche", path: [[4, 0, 0], [6, 3, 0], [6, 8, 0]], speed: 4 },
    { target: "camara", path: [[2, -2, 1.2], [2.5, 0, 1.5], [1, 2, 1.8]], lookAt: "estatua", duration: 6, ease: "smooth" },
    { target: ["locomotora", "vagon", "vagon.2"], path: { curve: "via" }, loop: true, gap: 1.8, speed: 2 },
  ],
  run(tx, p, given) {
    if (p.speed !== undefined && (p.end !== undefined || p.duration !== undefined)) throw new KultureError("bad_params", "Usa `speed` o lo que dura (`end`, `duration`), no los dos.", { path: "speed" })
    const rail = Array.isArray(p.path) ? undefined : railOf(tx, p, given)
    if (rail) Object.assign(p, { rail, closed: rail.curve.closed, climb: given.has("climb") ? p.climb : true })
    else p.path = validate({ path: p.path }, { path: S.arr(S.vec3("Punto [x, y, z]."), "Puntos del mundo.", { min: 1 }) }).path
    if (p.bend && p.curve) throw new KultureError("bad_params", "Usa `bend` (esquinas en arco) o `curve` (curva por los puntos), no los dos.", { path: "bend" })
    p.ease = readPace(p.ease)
    if (p.repeat > 1 && !p.closed && !p.back) throw new KultureError("bad_params", "Un camino abierto no se puede repetir seguido: acaba lejos de donde empieza.", { path: "repeat", hint: "Ciérralo (closed: true), haz que vuelva (back: true), o usa loop: true para que salte al principio." })
    const soft = p.soft === undefined ? null : softOf(p, given)
    if (p.front !== undefined && p.front !== null && !SIDE_NAMES.includes(p.front)) throw new KultureError("bad_params", `\`front\` es un lado (${SIDE_NAMES.join(", ")}) o null.`, { path: "front", received: p.front })
    const list = heads(tx, p.target), row = p.gap !== undefined, out = list.map((o, i) => {
      const late = row ? 0 : i * p.stagger, m = pathOf(tx, o, p, p.start + late, row ? i * p.gap : 0, soft), w = walkOf(m), long = m.end - m.start, laps = m.repeat ?? 1
      tx.update(o.id, { motion: withMove(o.motion, m) })
      follows(tx, o)
      const done = whenDone(tx, tx.obj(o.id), m), marks = w.marks.map((s) => (m.speeds ? (timeAlong(m.speeds, s / w.length / laps) * laps) / long : timeOf(m.ease, s / w.length)))
      sinks(tx, o, done.state, done.t)
      return {
        id: o.id, name: m.name, start: r3(m.start), end: r3(m.end), length: r3(w.length), ...(long > 0 ? { speed: r3(m.speeds ? Math.max(...m.speeds.map(([, v]) => v)) : (w.length * laps * (m.back ? 2 : 1)) / long) } : {}),
        ...(marks.every(num) && !m.back ? { passes: marks.map((u) => r3(m.start + ((u as number) * long) / laps)) } : {}),
        ends: whereIs(done.state, o.id, !!m.front),
      }
    })
    tx.focus(list[0].id)
    return answer(tx, out)
  },
})

/** En qué segundo desde que empieza se lleva andada esa parte del camino. */
export function timeAlong(speeds: NonNullable<Move["speeds"]>, part: number): number {
  const all = covered(speeds, Infinity)
  let lo = 0, hi = speeds[speeds.length - 1][0]
  for (let n = 0; n < 40; n++) covered(speeds, (lo + hi) / 2) < part * all ? (lo = (lo + hi) / 2) : (hi = (lo + hi) / 2)
  return (lo + hi) / 2
}
/** Lo que tarda en arrancar y en frenar, comprobado. */
function softOf(p: Record<string, any>, given: ReadonlySet<string>): readonly [number, number] {
  const v = num(p.soft) ? [p.soft, p.soft] : p.soft
  if (!Array.isArray(v) || v.length !== 2 || !v.every((x) => num(x) && x >= 0 && x <= LONGEST)) throw new KultureError("bad_params", "`soft` son los segundos que tarda en coger velocidad y en frenar: un número, o [al salir, al llegar].", { path: "soft", received: p.soft, example: { speed: 2, soft: [1, 0.5] } })
  for (const k of ["loop", "back", "arrive"]) if (p[k]) throw new KultureError("bad_params", `\`soft\` y \`${k}\` no van juntos.`, { path: "soft", hint: "Para ir y venir suave, usa ease: smooth." })
  if (given.has("ease")) throw new KultureError("bad_params", "Usa `soft` o `ease`, no los dos.", { path: "ease", hint: "`soft` va a velocidad constante y solo arranca y frena; `ease` cambia de velocidad por todo el camino." })
  return v as [number, number]
}
/** A qué velocidad va en cada momento quien tarda `soft` en arrancar y en frenar: a una fija, o la que haga falta para llegar en `time` segundos. */
function soften(length: number, [out, into]: readonly [number, number], speed: number | undefined, time: number): NonNullable<Move["speeds"]> {
  // Mientras arranca (y mientras frena) anda la mitad de lo que andaría
  const ramps = (out + into) / 2, room = speed !== undefined ? length / speed : time, k = ramps > 0 ? Math.min(1, speed !== undefined ? room / ramps : room / (2 * ramps)) : 1
  const a = out * k, b = into * k, v = speed ?? length / (time - (a + b) / 2), all = speed !== undefined ? length / speed + (a + b) / 2 : time
  return ([[0, a > 0 ? 0 : v], [a, v], [all - b, v], [all, b > 0 ? 0 : v]] as [number, number][]).filter(([t], i, x) => !i || t > x[i - 1][0] + 1e-9 || (i === 3 && b > 0))
}

/** La curva de la escena por la que se pide ir. */
function railOf(tx: Tx, p: Record<string, any>, given: ReadonlySet<string>): ReturnType<typeof curveObj> {
  const c = curveObj(tx, p.path, "path"), own = ["bend", "curve", "closed"].find((k) => given.has(k))
  if (own) throw new KultureError("bad_params", `\`${own}\` es cosa de la curva "${c.id}": cámbialo en ella.`, { path: own, example: { op: "curve.update", target: c.id, [own]: p[own] } })
  return c
}

/** El movimiento que pide un anim.path para un objeto. `behind`: a cuántos metros del primero de la fila va. */
function pathOf(tx: Tx, o: Obj, p: Record<string, any>, start: number, behind: number, soft: readonly [number, number] | null): Move {
  const eye = !!(o.camera || o.light), name = nameFor(tx, o, p.name, "camino", { start, end: start + 1e-3 }), others = { ...o.motion, moves: (o.motion?.moves ?? []).filter((m) => m.name !== name) }
  const state = sceneWith(tx, o, others, start), now = state.objects.get(o.id)!, box = wholeBox(state, now), at = p.anchor === undefined ? footing(state, now) : anchorOf(state, now, p.anchor, "anchor"), of = inside(state, now, at)
  const rail = p.rail as ReturnType<typeof railOf> | undefined, given = rail ? [at] : (p.path as Vec3[]), snap = !!rail || p.closed || behind > 0 || p.gap !== undefined, points = snap || v3.dist(given[0], at) < 1e-3 ? given : [at, ...given]
  const curve = p.curve ?? (p.bend === undefined && points.length > 2 ? 12 : 0), P = parentOf(state, now)
  if (!rail && points.length < 2) throw new KultureError("no_effect", `"${o.id}" ya está en ese punto: no hay camino que recorrer.`, { path: "path" })
  // Por una curva de la escena, el camino es ella misma y la matriz que la trae hasta aquí
  const frame = rail && (P ? m4.mul(m4.invert(P), worldMatrix(state, rail)) : worldMatrix(state, rail)), metre = rail ? walkCurve(rail.curve, frame).length / walkCurve(rail.curve).length : 1
  let def: CurveDef = rail ? rail.curve : checkCurve({ points, closed: p.closed, ...(curve > 1 && points.length > 2 ? { curve } : {}), ...(p.bend ? { bend: p.bend } : {}) }, "path")
  if (P && !rail) def = bakeCurve(def, m4.invert(P))
  const look = p.lookAt === undefined ? undefined : spotOf(tx, state, p.lookAt, "lookAt", o), goes = p.front !== null && !look && (!eye || p.front !== undefined)
  const wide = o.rig ? 0.24 * tall(o.rig) * v3.len(m4.dir(worldMatrix(state, now), [0, 0, 1])) : boxValid(box) ? Math.min(boxSize(box)[0], boxSize(box)[1]) : 0, grow = P ? Math.cbrt(Math.abs(m4.det3(P))) : 1
  let m: Move = { name, start, end: start, ...paceOf(p), path: def, ...(rail ? { rail: rail.id, frame } : {}), ...(v3.len(of) > 1e-9 ? { of } : {}), ...(snap ? { snap: true } : {}), ...(behind ? { behind: behind / grow / metre } : {}) }
  const long = walkOf(m).length
  if (goes) m = { ...m, front: frontOf(o, p.front), ...(p.climb ? { climb: true } : {}), ahead: Math.min(wide / 2 / grow || long / 40, long / 6) / metre }
  if (look) m = { ...m, look, ...(eye ? {} : { front: frontOf(o, p.front), ...(p.climb ? { climb: true } : {}) }) }
  if (soft) {
    const { end } = p.speed !== undefined ? { end: start } : spanOf({ ...p, start, ...(p.end !== undefined ? { end: p.end + start - p.start } : {}) }), speeds = soften(long * grow * (p.repeat ?? 1), soft, p.speed, end - start)
    m = { ...m, speeds, end: start + speeds[speeds.length - 1][0] }
    if (m.end > LONGEST) throw new KultureError("bad_params", `A ${p.speed} m/s tardaría ${r3(m.end - start)} s.`, { path: "speed" })
    return m
  }
  const laps = (p.repeat ?? 1) * (p.back ? 2 : 1), time = p.speed !== undefined ? { start, end: start + (long * grow * laps) / p.speed } : spanOf({ ...p, start, ...(p.end !== undefined ? { end: p.end + start - p.start } : {}) })
  if (time.end > LONGEST) throw new KultureError("bad_params", `A ${p.speed} m/s tardaría ${r3(time.end - start)} s.`, { path: "speed" })
  return { ...m, ...time }
}

// ------------------------------------------------------------------ en la mano de alguien

defineOp({
  name: "anim.hold",
  label: "Llevar cogido",
  summary:
    "De un segundo a otro, un objeto va cogido de otro (o de un hueso: la mano de un personaje): se mueve y gira con él sin despegarse, y se queda donde lo suelte. Ni salta al cogerlo ni al soltarlo. Para que la mano llegue antes hasta él, anim.pose; para cogerlo, llevarlo y dejarlo en una sola orden, anim.carry.",
  params: {
    target: S.refs("Lo que va cogido."),
    by: S.ref("Quién lo lleva: un esqueleto, una bandeja, un coche."),
    bone: S.str("Con qué hueso, si es un esqueleto (mano.r).", { optional: true }),
    name: S.str("Nombre. Si el objeto ya tiene un movimiento así, lo sustituye.", { optional: true }),
    start: S.num("Segundo en que lo coge.", { default: 0, min: 0 }),
    end: S.num("Segundo en que lo suelta. Sin él, no lo suelta.", { optional: true, min: 0 }),
  },
  examples: [{ target: "taza", by: "esqueleto", bone: "mano.r", start: 1.2, end: 3 }, { target: ["vaso", "plato"], by: "bandeja" }],
  run(tx, p) {
    const by = tx.obj(p.by), time = spanOf({ ...p, end: p.end ?? LONGEST })
    if (by.rig && p.bone === undefined && by.rig.bones.length > 1) tx.warnings.push(`Va cogido del esqueleto "${by.id}" entero, no de una mano: para eso, di bone.`)
    if (p.bone !== undefined && !rigObject(tx, by.id).rig.bones.some((b) => b.name === p.bone)) {
      const names = by.rig!.bones.map((b) => b.name)
      throw new KultureError("not_found", `"${by.id}" no tiene ningún hueso "${p.bone}".`, { path: "bone", hint: `Huesos: ${names.join(", ")}.${suggest(p.bone, names)}` })
    }
    const list = heads(tx, p.target), out = list.map((o) => {
      if (leansOn(tx.objects, by.id, o.id)) throw new KultureError("bad_params", by.id === o.id ? `"${o.id}" no puede llevarse a sí mismo.` : `"${by.id}" depende de "${o.id}": no se pueden llevar el uno al otro.`, { path: "by" })
      const clash = (o.motion?.moves ?? []).find((m) => m.held && m.name !== p.name && m.start < time.end && time.start < m.end)
      if (clash) throw new KultureError("bad_params", `"${o.id}" ya va cogido de "${clash.held!.on}" («${clash.name}», de ${r3(clash.start)} a ${clash.end >= LONGEST ? "el final" : `${r3(clash.end)} s`}).`, { path: "start", hint: `Suéltalo antes: anim.hold { target: "${o.id}", by: "${clash.held!.on}"${clash.held!.bone ? `, bone: "${clash.held!.bone}"` : ""}, name: "${clash.name}", start: ${r3(clash.start)}, end: ${r3(time.start)} }.` })
      const m: Move = { name: nameFor(tx, o, p.name, "cogido", time), ...time, ease: "linear", held: { on: by.id, ...(p.bone ? { bone: p.bone } : {}) } }
      tx.update(o.id, { motion: withMove(o.motion, m) })
      follows(tx, o)
      return { id: o.id, name: m.name, start: r3(m.start), ...(p.end !== undefined ? { end: r3(m.end), left: whereIs(stateAtTime(tx.state, m.end), o.id, true) } : {}), ...reachGap(tx, o, by, p.bone, m.start) }
    })
    tx.focus(list[0].id)
    return answer(tx, out)
  },
})

/** A qué distancia está quien lo coge en el momento de cogerlo. Desde lejos, iría flotando. */
function reachGap(tx: Tx, o: Obj, by: Obj, bone: string | undefined, t: number): Record<string, unknown> {
  const state = stateAtTime(tx.state, t), box = wholeBox(state, state.objects.get(o.id)!), who = state.objects.get(by.id)!
  if (!boxValid(box)) return {}
  const away = (p: Vec3): number => Math.hypot(...[0, 1, 2].map((k) => Math.max(0, box.min[k] - p[k], p[k] - box.max[k])))
  let gap: number
  if (bone) {
    const W = worldMatrix(state, who), at = evalPose(who.rig!.bones, who.rig!.pose), i = at.index.get(bone)!
    gap = Math.min(...[0, 0.25, 0.5, 0.75, 1].map((u) => away(m4.point(W, v3.lerp(at.head[i], at.tail[i], u)))))
  } else {
    const b = wholeBox(state, who)
    if (!boxValid(b)) return {}
    gap = Math.hypot(...[0, 1, 2].map((k) => Math.max(0, box.min[k] - b.max[k], b.min[k] - box.max[k])))
  }
  const big = Math.max(...boxSize(box))
  if (gap > 0.02 + big * 0.1) tx.warnings.push(`Cuando ${bone ? `«${bone}»` : `"${by.id}"`} coge "${o.id}" (segundo ${r3(t)}) está a ${r3(gap)} m de él: irá flotando a esa distancia.${bone ? ` Llévala antes: anim.pose { target: "${by.id}", bones: { "${bone}": { reach: "${o.id}" } }, end: ${r3(t)} }.` : ""}`)
  return { gap: r3(gap) }
}

// ------------------------------------------------------------------ claves y línea de tiempo

/** Lo que suena de un objeto, en claro. */
export const timelineOf = (o: Animated): Record<string, unknown>[] =>
  playsOf(o).map((p) => {
    const { long, loop } = lengthOf(o, p), end = p.end ?? (loop ? undefined : p.start + long)
    return { clip: p.clip, start: r3(p.start), ...(end === undefined ? { loop: true, lap: r3(long) } : { end: r3(end) }), ...(p.speed !== undefined ? { speed: r3(p.speed) } : {}), ...(p.from ? { from: r3(p.from) } : {}), ...(p.fade ? { fade: r3(p.fade) } : {}), ...(p.weight !== undefined ? { weight: p.weight } : {}), ...(p.bones ? { bones: p.bones } : {}), ...(p.adds ? { adds: true } : {}), ...(p.hold !== undefined ? { hold: p.hold } : {}), ...(p.step ? { inStepWith: p.step.on } : {}), ...(p.part ? { of: p.part } : {}) }
  })
export const clipNames = (o: Animated): string[] => [...new Set([...Object.keys((o as Obj).rig?.clips ?? {}), ...Object.keys(o.motion?.clips ?? {})])]
export const noClip = (o: Obj, name: string, path = "clip"): never => {
  const names = clipNames(o)
  throw new KultureError("not_found", `${o.id === undefined ? "La escena" : `"${o.id}"`} no tiene ninguna animación «${name}».`, { path, hint: `${names.length ? `Tiene: ${names.join(", ")}.` : o.rig ? "No tiene ninguna: créala con anim.create y ponle poses con anim.key." : "No tiene ninguna: hazla con anim.keys, o usa anim.tween."}${suggest(name, names)}` })
}

const { level: _level, ...keyValues } = valueParams

/** De quién son unas claves (o la línea de tiempo): un objeto, un material o la escena. */
export function ownerIn(tx: Tx, p: Record<string, any>): Owner {
  if ((p.target === undefined) === (p.material === undefined)) throw new KultureError("bad_params", 'Di de quién: `target` (un objeto, o "scene") o `material`, uno de los dos.', { path: "target" })
  return p.material !== undefined ? { of: "material", id: tx.material(p.material).id } : isSceneName(tx, p.target) ? { of: "scene", id: "" } : { of: "object", id: tx.obj(p.target).id }
}
export const tell = (w: Owner): Record<string, unknown> => (w.of === "scene" ? { scene: true } : w.of === "material" ? { material: w.id } : { id: w.id })
/** Los mandos de una clave, comprobados. `v`: lo que vale ahí. */
function armsOf(k: Record<string, any>, said: readonly Value[], path: string): Arms | null {
  if (k.in === undefined && k.out === undefined) return null
  const size = (v: Value): number => (Array.isArray(v) ? v.flat(9).length : typeof v === "number" ? 1 : 0)
  if (new Set(said.map(size)).size !== 1 || !size(said[0])) throw new KultureError("bad_params", "Los mandos van con números, y con una sola cosa por clave (o varias del mismo tamaño).", { path, hint: "Pon en claves aparte lo que no los lleve: anim.keys con `add: true`." })
  const n = size(said[0]), read = (v: unknown, key: "in" | "out"): number[] | undefined => {
    if (v === undefined) return undefined
    const l = Array.isArray(v) ? v.flat(9) : [], sign = key === "in" ? -1 : 1
    if (l.length !== n + 1 || !l.every(num) || l[0] * sign < 0) throw new KultureError("bad_params", `\`${key}\` es el mando ${key === "in" ? "con el que llega (hacia atrás en el tiempo)" : "con el que sale"}: [segundos, cuánto], contando desde la clave.`, { path: `${path}.${key}`, received: v, example: { [key]: [0.2 * sign, n > 1 ? Array.from({ length: n }, () => 0) : 0] } })
    return l as number[]
  }
  const a = read(k.in, "in"), b = read(k.out, "out")
  return { ...(a ? { in: a } : {}), ...(b ? { out: b } : {}) }
}

const axisArms = (a: Arms, i: number): Arms => ({ ...(a.in ? { in: [a.in[0], a.in[i + 1]] } : {}), ...(a.out ? { out: [a.out[0], a.out[i + 1]] } : {}) })
/**
 * Un sitio con claves enteras y otras de un solo eje: cada eje pasa a llevar las suyas, y una clave entera va a los tres. Así las de un eje no tapan lo que
 * dicen las otras. Devuelve de cuáles (t, r, s) es.
 */
function byAxes(o: Obj, tracks: { [what: string]: Track }, said: { [what: string]: Value }, path: string, tx: Tx): Set<string> {
  const out = new Set<string>()
  for (const what of ["t", "r", "s"]) {
    const axes = [0, 1, 2].map((i) => `${what}.${i}`), k = tracks[what], v = said[what] as readonly number[] | undefined
    if ((!k && !v) || !axes.some((a) => tracks[a] || said[a] !== undefined)) continue
    if (k) {
      const l = byAxis(k)
      if (!l) throw new KultureError("unsupported", `El giro de "${o.id}" va como un giro entero: no se le puede poner una clave de un solo eje.`, { path, hint: "Dale la clave con rotation: [x, y, z], los tres a la vez." })
      if (what === "r" && l.filter((x) => new Set(x.v).size > 1).length > 1) tx.warnings.push(`Con claves de un solo eje, el giro de "${o.id}" va ángulo a ángulo y no por el camino más corto: entre clave y clave puede pasar por otro sitio.`)
      l.forEach((x, i) => { const had = tracks[axes[i]]; tracks[axes[i]] = had ? had.t.reduce((a, t, n) => withKey(a, t, had.v[n], easeAt(had, n), had.arms?.[n] ?? null), x) : x })
      delete tracks[what]
    }
    if (v) { axes.forEach((a, i) => (said[a] ??= v[i])); delete said[what] }
    out.add(what)
  }
  return out
}

/** Un sitio, un giro o un tamaño dichos por su nombre en una clave: enteros o por un solo eje («position.z»), que así lleva sus propias claves y su propio ritmo. */
function seatKey(o: Obj, name: string, v: unknown, out: { [what: string]: Value }, path: string): boolean {
  const way = wayTo(o, name)
  if (way === null || !isSeat(way)) return false
  const good = way.length > 1 ? typeof v === "number" && Number.isFinite(v) : Array.isArray(v) && v.length === 3 && v.every((x) => typeof x === "number" && Number.isFinite(x))
  if (!good) throw new KultureError("bad_params", `«${name}» es ${way.length > 1 ? "un número" : "[x, y, z]"}.`, { path: `${path}.${name}`, received: v, example: { set: way.length > 1 ? { "position.z": 1.2 } : { position: [0, 0, 1.2] } } })
  out[way] = way.length > 1 ? (v as number) : (v as readonly number[])
  return true
}

defineOp({
  name: "anim.keys",
  label: "Poner claves",
  summary:
    "Una animación con nombre hecha de claves, para lo que no cabe en un anim.tween: en cada instante, dónde está el objeto, cómo está girado o cuánto vale algo, sea lo que sea (`set`, como en anim.tween). Aquí los valores son los que tiene en ese momento, no lo que cambia. Las del medio las pasa sin pararse (ease flow); con `ease` o con mandos (`in`, `out`) se le da el ritmo que se quiera. look { curves: true } la dibuja. Las poses de un esqueleto van con anim.key; aquí, el sitio del personaje entero.",
  params: {
    target: S.ref('Objeto, o "scene": la escena (su cielo, su niebla, su exposición…).', { optional: true }),
    material: S.mat("En vez de `target`: un material.", { optional: true }),
    clip: S.str("Nombre de la animación. Si ya la tiene, la sustituye (o le añade claves, con `add`).", { default: "movimiento" }),
    keys: S.arr(
      S.obj(
        {
          time: S.num("Segundo dentro de la animación.", { min: 0 }),
          position: S.vec3("Dónde está (como object.transform set.position).", { optional: true }),
          rotation: S.vec3("Rotación en grados [x, y, z]. Si solo cambia uno, gira todos los grados que diga; si no, por el camino más corto.", { optional: true }),
          scale: S.vec3("Tamaño (un número o [x, y, z]).", { optional: true }),
          ...keyValues,
          set: S.any('Cualquier otro valor suyo, por su nombre: { "bevel.width": 0.03 }.', { optional: true }),
          ease: S.any("Cómo se llega a esta clave desde la anterior: flow pasa sin pararse, smooth se para, linear a velocidad constante, step salta, o cualquiera de los de anim.tween (cubic-out, [x1, y1, x2, y2], { bounce: 2 }…).", { default: "flow" }),
          in: S.any("Mando con el que llega, como el de una curva de Bézier: [segundos (negativos), cuánto], desde la clave. Con un punto, [segundos, [x, y, z]].", { optional: true }),
          out: S.any("Mando con el que sale: [segundos, cuánto].", { optional: true }),
        },
        "Una clave.",
      ),
      "Las claves.",
      { min: 1 },
    ),
    duration: S.num("Cuánto dura (por defecto, hasta la última clave).", { optional: true, min: 0.001, max: LONGEST }),
    loop: S.any('Se repite: true, de la última clave vuelve a la primera; "offset", cada vuelta sigue desde donde acabó la anterior (algo que avanza a saltos); "mirror", va y vuelve.', { default: false }),
    add: S.bool("Añade estas claves a las que ya tenía.", { default: false }),
  },
  examples: [
    { target: "pelota", clip: "botar", keys: [{ time: 0, position: [0, 0, 1] }, { time: 0.4, position: [0, 0, 0.1], ease: "linear" }, { time: 0.8, position: [0, 0, 1] }], loop: true },
    { target: "faro", clip: "destellos", keys: [{ time: 0, power: 0, ease: "step" }, { time: 1, power: 800, ease: "step" }, { time: 1.2, power: 0, ease: "step" }], duration: 3, loop: true },
    { target: "scene", clip: "dia", keys: [{ time: 0, set: { sunElevation: 2 } }, { time: 4, set: { sunElevation: 60 } }, { time: 8, set: { sunElevation: 2 } }] },
    { target: "caja", clip: "latido", keys: [{ time: 0, scale: 1 }, { time: 0.15, scale: 1.2, ease: "cubic-out" }, { time: 1, scale: 1 }], loop: true },
  ],
  run(tx, p) {
    const w = ownerIn(tx, p), whole = w.of === "object", o = thingOf(tx, w) as Obj, old = o.motion?.clips?.[p.clip], tracks: { [what: string]: Track } = p.add ? { ...old?.tracks } : {}
    if (![true, false, "offset", "mirror"].includes(p.loop)) throw new KultureError("bad_params", '`loop` es true, false, "offset" o "mirror".', { path: "loop", received: p.loop })
    if (p.add && (old?.frame || old?.post)) throw new KultureError("unsupported", `"${o.id}" se ha colgado de otro sitio después de hacer «${p.clip}»: sus claves viejas están en el espacio de antes.`, { path: "add", hint: "Escribe la animación entera, sin add." })
    const keys = (p.keys as Record<string, any>[]).toSorted((a, b) => a.time - b.time), last = Math.max(keys[keys.length - 1].time, p.add ? (old?.duration ?? 0) : 0)
    if (last > LONGEST) throw new KultureError("bad_params", `Hay una clave en el segundo ${r3(last)}: el tiempo va en segundos, hasta ${LONGEST}.`, { path: "keys" })
    // De un material o de la escena, los valores de siempre van con su nombre, como los de `set`
    const plain = [...VALUE_PARAMS.filter((v) => v !== "level"), "position", "rotation", "scale"], seats = keys.map(() => ({}) as { [what: string]: Value }), extra = wantedKeys(tx, w, keys.map((k, i): [string, unknown][] => [...(k.set === undefined ? [] : flatSet(k.set).filter(([name, v]) => !(whole && seatKey(o, name, v, seats[i], `keys[${i}].set`)))), ...(whole ? [] : plain.filter((v) => k[v] !== undefined).map((v): [string, unknown] => [v, k[v]]))]), tx.state)
    keys.forEach((k, i) => {
      const x = extra[i], ease = readPace(k.ease, `keys[${i}].ease`), said: { [what: string]: Value } = { ...(whole ? { ...(k.position ? { t: k.position } : {}), ...(k.rotation ? { r: k.rotation } : {}), ...(k.scale ? { s: k.scale } : {}), ...valuesFor(tx, o, k, () => tx.state) } : {}), ...x.place, ...seats[i], ...x.set } as { [what: string]: Value }
      if (!Object.keys(said).length) throw new KultureError("bad_params", `La clave del segundo ${r3(k.time)} no dice nada.`, { path: `keys[${i}]`, hint: "Ponle position, rotation, scale o un valor (visible, power, lens…)." })
      if (i && keys[i - 1].time === k.time && !Object.keys(said).every((w) => tracks[w]?.t.at(-1) !== k.time)) throw new KultureError("bad_params", `Hay dos claves en el segundo ${r3(k.time)} para lo mismo.`, { path: `keys[${i}].time` })
      const arms = armsOf(k, Object.values(said), `keys[${i}]`), split = byAxes(o, tracks, said, `keys[${i}]`, tx)
      for (const [what, v] of Object.entries(said)) { const own = arms && split.has(what[0]) && (arms.in ?? arms.out)!.length === 4 ? axisArms(arms, Number(what[2])) : arms; tracks[what] = withKey(tracks[what], k.time, v, ease, own, x.whole.includes(what)) }
    })
    const duration = p.duration ?? Math.max(last, 0.001)
    if (duration < last - 1e-9) throw new KultureError("bad_params", `Hay claves hasta el segundo ${r3(last)} y dices que dura ${r3(duration)}.`, { path: "duration" })
    const take: Take = { duration, loop: !!p.loop, ...(typeof p.loop === "string" ? { lap: p.loop as Take["lap"] } : {}), tracks }
    putMotion(tx, w, { ...o.motion, clips: { ...o.motion?.clips, [p.clip]: take } })
    const next = thingOf(tx, w), who = w.of === "scene" ? 'target: "scene"' : w.of === "material" ? `material: "${w.id}"` : `target: "${w.id}"`
    if (whole) follows(tx, o)
    if (!playsOf(next).some((x) => x.clip === p.clip)) tx.warnings.push(`«${p.clip}» está hecha pero no suena: en ${calledOf(w)} suena ${playsOf(next).map((x) => `«${x.clip}»`).join(", ") || "nada"}. Ponla con anim.play { ${who}, clip: "${p.clip}", start: 0 }.`)
    if (whole) { tx.focus(o.id); checkWay(tx, o.id, 0, duration, Object.keys(tracks)) }
    return { ...tell(w), clip: p.clip, duration: r3(duration), loop: p.loop, keys: Object.fromEntries(Object.entries(tracks).map(([k, t]) => [nameOf(k), t.t.length])), timeline: timelineOf(next), sceneLength: r3(timeLength(tx.state)) }
  },
})

defineOp({
  name: "anim.play",
  label: "Línea de tiempo",
  summary:
    "Cuándo suena una animación con nombre (de un esqueleto, o hecha con anim.keys): desde qué segundo, a qué velocidad, cuántas veces y fundida con qué. Si no se dice nada, suena la primera desde el segundo 0. Van una encima de otra: la que empieza se funde (`fade`) sobre lo que sonara y, cuando se va, vuelve lo de debajo. Entre dos que andan, los pasos se acompasan. Con `bones` solo manda en esos huesos: saludar mientras anda.",
  params: {
    target: S.ref('Esqueleto u objeto con animaciones, o "scene".', { optional: true }),
    material: S.mat("En vez de `target`: un material.", { optional: true }),
    clip: S.str("Qué animación."),
    start: S.num("Segundo en que empieza a sonar.", { default: 0, min: 0 }),
    end: S.num("Segundo en que deja de sonar. Sin él, cuando acabe; si es de las que se repiten, nunca.", { optional: true, min: 0 }),
    times: S.num("Cuántas vueltas da, en vez de `end`.", { optional: true, min: 0.01, max: 10000 }),
    speed: S.num("Más deprisa (2) o más despacio (0.5).", { default: 1, min: 0.01, max: 100 }),
    from: S.num("Por qué segundo suyo empieza.", { default: 0, min: 0 }),
    fade: S.num("Segundos que tarda en entrar, y en irse. Por defecto, 0.25 si ya sonaba algo.", { optional: true, min: 0, max: 60 }),
    weight: S.num("Cuánto manda sobre lo de debajo: 0.5, a medias.", { default: 1, min: 0, max: 1 }),
    bones: S.words("Esqueleto: solo estos huesos y lo que cuelga de ellos.", { optional: true }),
    add: S.bool("Se suma a lo que ya haga en vez de taparlo: un temblor, hablar mientras sonríe.", { default: false }),
    hold: S.bool("Al acabar se queda en su última postura. Por defecto sí, salvo las que se repiten y las de unos huesos.", { optional: true }),
  },
  examples: [{ target: "esqueleto", clip: "correr", start: 3, fade: 0.4 }, { target: "esqueleto", clip: "saludo", start: 1, bones: ["brazo.r"] }, { target: "faro", clip: "destellos", start: 2, times: 3 }],
  run(tx, p, given) {
    const w = ownerIn(tx, p), o = thingOf(tx, w) as Obj
    if (!clipNames(o).includes(p.clip)) noClip(o, p.clip)
    if (o.rig?.clips[p.clip] && !o.rig.clips[p.clip].keys.length && !o.motion?.clips?.[p.clip]) throw new KultureError("no_effect", `«${p.clip}» no tiene claves todavía.`, { hint: "Posa el esqueleto con rig.pose y ponlas con anim.key." })
    if (p.end !== undefined && p.times !== undefined) throw new KultureError("bad_params", "Usa `end` o `times`, no los dos.", { path: "times" })
    if (p.bones) {
      const all = rigObject(tx, o.id).rig.bones.map((b) => b.name), lost = (p.bones as string[]).find((b) => !all.includes(b))
      if (lost) throw new KultureError("not_found", `"${o.id}" no tiene ningún hueso "${lost}".`, { path: "bones", hint: `Huesos: ${all.join(", ")}.${suggest(lost, all)}` })
    }
    const { long, loop } = lengthOf(o, { clip: p.clip, start: 0, speed: p.speed, from: p.from }), duration = lengthOf(o, { clip: p.clip, start: 0 }).long
    if (p.from >= duration) throw new KultureError("bad_params", `«${p.clip}» dura ${r3(duration)} s: no puede empezar por el ${r3(p.from)}.`, { path: "from" })
    if (p.times !== undefined && !loop && p.times > 1) throw new KultureError("bad_params", `«${p.clip}» no es de las que se repiten.`, { path: "times", hint: o.rig?.clips[p.clip] ? `Hazla en bucle: anim.create { target: "${o.id}", name: "${p.clip}", duration: ${r3(duration)}, loop: true }.` : "Vuelve a hacerla con loop: true." })
    const end = p.end ?? (p.times !== undefined ? p.start + long * p.times : undefined)
    if (end !== undefined) spanOf({ start: p.start, end })
    // Lo que sonaba sin que nadie lo dijera sigue debajo, salvo que esta empiece donde él y lo tape entero: la que solo cambia la exposición no para el paseo de la cámara
    const mine = o.motion?.clips?.[p.clip]?.tracks, covers = (x: Play): boolean => !!o.rig?.clips[p.clip] || Object.keys(o.motion?.clips?.[x.clip]?.tracks ?? {}).every((k) => mine && k in mine)
    const before = o.motion?.plays ?? playsOf(o).filter((x) => x.clip !== p.clip && (p.start > x.start || p.bones || p.add || p.weight < 1 || !covers(x)))
    const under = before.filter((x) => x.start < p.start && (x.end === undefined || x.end > p.start - 1e-6)), fade = p.fade ?? (under.length || p.bones ? 0.25 : 0)
    const play: Play = {
      clip: p.clip, start: p.start, ...(end !== undefined ? { end } : {}), ...(p.speed !== 1 ? { speed: p.speed } : {}), ...(p.from ? { from: p.from } : {}), ...(fade ? { fade } : {}),
      ...(p.weight !== 1 ? { weight: p.weight } : {}), ...(p.bones ? { bones: p.bones } : {}), ...(p.add ? { adds: true } : {}), ...(p.hold !== undefined ? { hold: p.hold } : {}),
    }
    const plays = [...before.filter((x) => x.clip !== p.clip || Math.abs(x.start - p.start) > 1e-6), play].sort((a, b) => a.start - b.start), at = plays.indexOf(play)
    // Entre dos que andan, la que entra va al paso de la que sonaba: si no, a mitad del cambio un pie iría a dos sitios
    if (!given.has("from") && fade && loop && !p.bones) plays[at] = paired(tx.state, o, plays, at)
    putMotion(tx, w, { ...o.motion, plays })
    if (w.of === "object") tx.focus(o.id)
    return { ...tell(w), timeline: timelineOf(thingOf(tx, w)), sceneLength: r3(timeLength(tx.state)) }
  },
})

/** Una animación de andar que entra mientras suena otra: al paso de ella. La misma si alguna no anda. */
function paired(state: State, o: Obj, plays: readonly Play[], i: number): Play {
  const { step: _, ...play } = plays[i], under = leads(o, plays, i), below = plays[under], clips = o.rig?.clips
  if (!below || !clips?.[play.clip] || !clips[below.clip] || (below.end !== undefined && below.end < play.start)) return play
  const by = inStep(state, o as Obj & { rig: RigDef }, clips[below.clip], clips[play.clip])
  return by === null ? play : { ...play, step: { on: below.clip, by } }
}

/** Lo que tiene animado algo, para saber qué se puede quitar. */
const owned = (o: Animated): string => {
  const moves = [...new Set((o.motion?.moves ?? []).map((m) => m.part ?? m.name))], clips = clipNames(o), rules = (o.motion?.rules ?? []).map((r) => r.name), drives = Object.keys(o.motion?.drives ?? {}).map(nameOf)
  return `${moves.length ? `Movimientos (move): ${moves.join(", ")}. ` : ""}${clips.length ? `Animaciones (clip): ${clips.join(", ")}. ` : ""}${rules.length ? `Reglas (rule): ${rules.join(", ")}. ` : ""}${drives.length ? `Cuentas (drive): ${drives.join(", ")}.` : ""}`.trim() || "No se mueve: no hay nada que quitar."
}

defineOp({
  name: "anim.delete",
  label: "Borrar animación",
  summary: "Quita de algo un movimiento por su nombre (`move`), una animación entera (`clip`), una sola de sus claves (`clip` y `time`), una entrada de la línea de tiempo (`play`), una regla (`rule`), una cuenta (`drive`) o todo (`all`).",
  params: {
    target: S.ref('Objeto o esqueleto, o "scene".', { optional: true }),
    material: S.mat("En vez de `target`: un material.", { optional: true }),
    move: S.words("Movimiento o movimientos, por su nombre (los de anim.tween, anim.path, anim.hold…).", { optional: true }),
    clip: S.words("Animación o animaciones con nombre (de anim.create, anim.gait o anim.keys).", { optional: true }),
    time: S.num("Con `clip`: solo la clave de ese instante.", { optional: true, min: 0 }),
    play: S.str("Deja de sonar esa animación, sin borrarla.", { optional: true }),
    start: S.num("Con `play`: solo la que empieza en ese segundo.", { optional: true, min: 0 }),
    rule: S.words("Regla o reglas, por su nombre (las de anim.rule).", { optional: true }),
    drive: S.words("La cuenta que manda en ese valor, o en esos (los de anim.drive).", { optional: true }),
    all: S.bool("Todos sus movimientos, claves y línea de tiempo. Las animaciones de un esqueleto se quedan.", { default: false }),
  },
  examples: [{ target: "puerta", move: "girar" }, { target: "esqueleto", clip: "andar", time: 0.25 }, { target: "esqueleto", play: "saludo" }, { target: "coche", all: true }],
  run(tx, p) {
    const w = ownerIn(tx, p), asked = ["move", "clip", "play", "rule", "drive", "all"].filter((k) => p[k]), o = thingOf(tx, w) as Obj | Material, name = calledOf(w)
    if (asked.length !== 1) throw new KultureError("bad_params", asked.length ? "Una cosa cada vez: `move`, `clip`, `play`, `rule`, `drive` o `all`." : "Di qué se quita: `move`, `clip` (y `time`), `play`, `rule`, `drive` o `all: true`.", { path: asked[1] ?? "move", hint: owned(o) })
    if (p.time !== undefined && !p.clip) throw new KultureError("bad_params", "`time` va con `clip`: la clave de esa animación.", { path: "time" })
    if (p.start !== undefined && !p.play) throw new KultureError("bad_params", "`start` va con `play`.", { path: "start" })
    const put = (motion: Motion | undefined): void => putMotion(tx, w, motion && trimmed(motion))
    const left = () => ({ ...tell(w), sceneLength: r3(timeLength(tx.state)) })
    if ("kind" in o) tx.focus(o.id)
    if (p.rule) {
      const names = (o.motion?.rules ?? []).map((r) => r.name), lost = (p.rule as string[]).find((n) => !names.includes(n))
      if (lost) throw new KultureError("not_found", `${name} no tiene ninguna regla «${lost}».`, { path: "rule", hint: `${owned(o)}${suggest(lost, names)}` })
      put({ ...o.motion, rules: o.motion!.rules!.filter((r) => !p.rule.includes(r.name)) })
      return { deleted: p.rule, ...left() }
    }
    if (p.drive) {
      const drives = o.motion?.drives ?? {}, ways = (p.drive as string[]).map((n) => { const way = wayTo(o, n), hit = Object.keys(drives).find((k) => k === way || k === n || nameOf(k) === n); if (!hit) throw new KultureError("not_found", `En ${name} ninguna cuenta manda en «${n}».`, { path: "drive", hint: owned(o) }); return hit })
      put({ ...o.motion, drives: Object.fromEntries(Object.entries(drives).filter(([k]) => !ways.includes(k))) })
      return { deleted: p.drive, ...left() }
    }
    if (p.move) {
      const names = [...new Set((o.motion?.moves ?? []).flatMap((m) => (m.part ? [m.part, m.name] : [m.name])))], lost = (p.move as string[]).find((n) => !names.includes(n))
      if (lost) throw new KultureError("not_found", `${name} no tiene ningún movimiento «${lost}».`, { path: "move", hint: `${owned(o)}${suggest(lost, names)}` })
      const also = "kind" in o ? partners(tx, o, p.move as string[]) : []
      put((p.move as string[]).reduce((motion: Motion | undefined, n) => withoutPart("kind" in o ? withoutFilm({ ...o, motion }, n).motion : motion, n), o.motion))
      // Las formas de una caída blanda se van con ella
      if ("kind" in o && o.morphs) { const now = tx.obj(o.id), film = (p.move as string[]).reduce((x, n) => ({ ...x, ...withoutFilm(x, n), motion: x.motion }), now); if (film.morphs !== now.morphs) tx.update(o.id, { morphs: film.morphs }) }
      // Coger y llevar es una orden sobre dos cosas: quien lleva y lo que lleva
      for (const x of also) tx.update(x.id, { motion: (p.move as string[]).reduce((motion: Motion | undefined, n) => withoutPart(motion, n), x.motion) })
      return { deleted: p.move, ...(also.length ? { alsoIn: also.map((x) => x.id) } : {}), ...left() }
    }
    if (p.all) {
      if (!o.motion) throw new KultureError("no_effect", `${name} no tiene movimientos, claves ni línea de tiempo.`, { hint: owned(o) })
      put(undefined)
      return { deleted: "todo", ...left() }
    }
    if (p.play) {
      const plays = playsOf(o), keep = plays.filter((x) => x.clip !== p.play || (p.start !== undefined && Math.abs(x.start - p.start) > 1e-4))
      if (keep.length === plays.length) throw new KultureError("not_found", `En ${name} no suena «${p.play}»${p.start !== undefined ? ` desde el segundo ${r3(p.start)}` : ""}.`, { path: "play", hint: `Suena: ${JSON.stringify(timelineOf(o))}` })
      put({ ...o.motion, plays: keep })
      return { stopped: p.play, timeline: timelineOf(thingOf(tx, w)), ...left() }
    }
    const clips = p.clip as string[], lost = clips.find((c) => !clipNames(o).includes(c))
    if (lost !== undefined) noClip(o as Obj, lost)
    if (p.time !== undefined) {
      if (clips.length > 1) throw new KultureError("bad_params", "Con `time` se quita una clave de una sola animación.", { path: "clip" })
      return { ...deleteKey(tx, w, clips[0], p.time), ...left() }
    }
    const kept = <T>(all: { readonly [name: string]: T } = {}): { [name: string]: T } => Object.fromEntries(Object.entries(all).filter(([k]) => !clips.includes(k))), plays = o.motion?.plays?.filter((x) => !clips.includes(x.clip))
    if ("rig" in o && o.rig) tx.update(o.id, { rig: { ...o.rig, clips: kept(o.rig.clips) } })
    if (o.motion) put({ ...o.motion, clips: kept(o.motion.clips), ...(plays ? { plays } : {}) })
    return { deleted: clips.length > 1 ? clips : clips[0], clips: clipNames(thingOf(tx, w)), ...left() }
  },
})

/** Los otros objetos en los que esas órdenes de uno han puesto algo: lo que coge y lleva un personaje, o quien lo lleva. */
function partners(tx: Tx, o: Obj, names: readonly string[]): Obj[] {
  const mine = (o.motion?.moves ?? []).filter((m) => m.part !== undefined && names.includes(m.part)), tied = new Set(mine.flatMap((m) => [...(m.held ? [m.held.on] : []), ...(m.goal && !Array.isArray(m.goal) && "on" in m.goal ? [m.goal.on] : [])]))
  return [...tx.objects.values()].filter((x) => x.id !== o.id && x.motion?.moves?.some((m) => m.part !== undefined && names.includes(m.part) && mine.some((a) => a.part === m.part) && (tied.has(x.id) || m.held?.on === o.id)))
}

/** Quita la clave de un instante: la pose de un esqueleto, o lo que diga de un objeto. */
function deleteKey(tx: Tx, w: Owner, clip: string, time: number): Record<string, unknown> {
  const o = thingOf(tx, w) as Obj, c = o.rig?.clips[clip], k = o.motion?.clips?.[clip], times = [...new Set([...(c?.keys.map((x) => x.t) ?? []), ...Object.values(k?.tracks ?? {}).flatMap((x) => [...x.t])])].sort((a, b) => a - b)
  if (!times.some((t) => Math.abs(t - time) <= 1e-4)) throw new KultureError("not_found", `«${clip}» no tiene ninguna clave en ${time} s.`, { path: "time", hint: `Claves en: ${times.map((t) => `${r3(t)} s`).join(", ") || "(ninguna)"}.` })
  if (c) tx.update(o.id, { rig: { ...o.rig!, clips: { ...o.rig!.clips, [clip]: { ...c, keys: c.keys.filter((x) => Math.abs(x.t - time) > 1e-4) } } } })
  if (k) {
    const tracks = Object.fromEntries(Object.entries(k.tracks).flatMap(([what, x]) => {
      const left = withoutKey(x, time)
      return left ? [[what, left]] : []
    }))
    putMotion(tx, w, { ...o.motion, clips: { ...o.motion!.clips, [clip]: { ...k, tracks } } })
  }
  const now = thingOf(tx, w) as Obj
  return { ...(c ? clipSummary(clip, now.rig!.clips[clip]) : { clip, duration: k!.duration, loop: k!.loop, keys: times.filter((t) => Math.abs(t - time) > 1e-4).map((t) => ({ t: r3(t) })) }) }
}
