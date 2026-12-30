// Animar cualquier valor. Quien lo pide lo llama como en la orden que lo cambia («bevel.width», «sunElevation», «oxido.amount»), o da la orden entera
// (`change`). Aquí se hace esa orden de verdad sobre una copia y se mira qué valores han cambiado: así vale lo mismo que ella, con sus límites y sus
// quejas, y lo que se añada mañana al documento se podrá animar sin tocar nada de esto.

import { type Mat4, type Vec3, m4 } from "../math/vec.ts"
import { type Spec, validate } from "../core/schema.ts"
import { LOOK_RULES, SHEET_RULES } from "../draw/pens.ts"
import type { Rule } from "../draw/read.ts"
import { type Obj, type State, evaluatedMesh, modifierTrouble, nextRev } from "../core/doc.ts"
import { KultureError, suggest } from "../core/errors.ts"
import { liveTrouble } from "../core/live.ts"
import type { Modifier, ModifierType } from "../core/modifiers.ts"
import { type Animated, type Motion, type Value, blendable, valueOf } from "../core/motion.ts"
import { isObject, isScene, nameOf, wayTo } from "../core/naming.ts"
import { Tx, followSource, getOp, runOp } from "../core/ops.ts"
import { type Change, changesIn, readAt, stepOf, stepsOf, valuesIn } from "../core/paths.ts"
import { makers, partOf, stateAtTime, unfitIn } from "../core/time.ts"
import { KINDS } from "./modifier.ts"

/** De quién es lo que se anima. La escena no tiene id. */
export type Owner = { readonly of: "object" | "material" | "scene"; readonly id: string }
const SCENE = ["scene", "@scene", "escena", "world", "mundo", "sky", "cielo", "environment", "entorno"]
/** ¿Habla de la escena entera (su cielo, su niebla, su revelado) y no de un objeto que se llame así? */
export const isSceneName = (tx: Tx, id: unknown): boolean => typeof id === "string" && SCENE.includes(id.toLowerCase()) && !tx.objects.has(id)
export const thingOf = (tx: State, w: Owner): Animated => (w.of === "scene" ? tx.scene : w.of === "material" ? tx.materials.get(w.id)! : tx.objects.get(w.id)!)
export const calledOf = (w: Owner): string => (w.of === "scene" ? "la escena" : w.of === "material" ? `«${w.id}»` : `"${w.id}"`)
/** Le pone otro movimiento. */
export function putMotion(tx: Tx, w: Owner, motion: Motion | undefined): void {
  if (w.of === "object") tx.update(w.id, { motion })
  else if (w.of === "scene") tx.setScene({ motion })
  else { tx.materials.set(w.id, { ...tx.materials.get(w.id)!, motion, rev: nextRev() }); tx.materialsTouched.add(w.id) }
}
/** La escena en un instante, como si eso se moviera así. */
export function sceneAs(tx: Tx, w: Owner, motion: Motion | undefined, t: number): State {
  const state: State = { objects: tx.objects, materials: tx.materials, scene: tx.scene }
  if (w.of === "scene") return stateAtTime({ ...state, scene: { ...tx.scene, motion } }, t)
  if (w.of === "material") return stateAtTime({ ...state, materials: new Map(tx.materials).set(w.id, { ...tx.materials.get(w.id)!, motion }) }, t)
  return stateAtTime({ ...state, objects: new Map(tx.objects).set(w.id, { ...tx.obj(w.id), motion }) }, t)
}

/** Lo que se quiere que cambie de algo, ya comprobado: su sitio, y los demás valores por su camino. */
export type Wanted = {
  readonly place: { t?: Vec3; r?: Vec3; s?: Vec3 }
  readonly set: { [path: string]: Value }
  /** De dónde salen los que en el documento no están escritos. */
  readonly was: { [path: string]: Value }
  readonly whole: string[]
  /** Entre qué números tiene sentido cada uno, si se sabe. */
  readonly within: { [path: string]: readonly [number | null, number | null] }
  /** De una cámara o una luz: a dónde pasa a mirar. */
  aim?: Vec3
}
const nothing = (): Wanted => ({ place: {}, set: {}, was: {}, whole: [], within: {} })

/** Lo que solo vale entero, se llame como se llame aquello de lo que es. */
const WHOLE = new Set(["count", "segments", "levels", "sides", "iterations", "seed", "octaves", "blades", "hold", "fine", "rings"])
/** Lo que vale lo que no se dice, en lo que no lo escribe en el documento. */
const USUAL: { readonly [last: string]: Value } = { strength: 1, peak: 0, depth: 0, warp: 0, breakup: 0, power: 1, turn: 0, glow: 0, relief: 1, altitude: 0, polarizer: 0, exposure: 0, roll: 0, blades: 0, tilt: 0, fill: 0, height: 0 }
/** Lo mismo de un valor en concreto: el de un ajuste del dibujo sale de su propia ayuda, donde va entre paréntesis. */
function usualOf(path: string): Value | undefined {
  const s = stepsOf(path), last = s[s.length - 1]
  if (s[0] === "layers") return last === "amount" ? 1 : USUAL[last]
  if (s[0] !== "drawn") return USUAL[last]
  let rules: Readonly<Record<string, Rule>> | undefined = Object.hasOwn(SHEET_RULES, s[1]) ? SHEET_RULES : LOOK_RULES
  for (const k of s.slice(1, -1)) rules = rules?.[k]?.inside
  const said = /\(([−-]?\d+(?:\.\d+)?|#[0-9a-f]{6})(?=[);])/.exec(rules?.[last]?.what ?? "")?.[1]
  return said === undefined ? undefined : said[0] === "#" ? said : Number(said.replace("−", "-"))
}

/** Lo que de un objeto no son valores suyos que se puedan repartir en el tiempo. */
const ASIDE = new Set(["id", "name", "kind", "parent", "tags", "by", "rev", "meshRev", "motion", "mesh", "clay", "texFrame", "pattern", "uv", "marks", "rig", "skin", "flow", "component", "source", "morphs", "preset", "modifiers", "camera", "sounds", "titles", "mix", "library", "aspect", "marks"])

const isPlain = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v)
/** { bevel: { width: 0.03 } } y { "bevel.width": 0.03 } son lo mismo. */
export function flatSet(v: unknown, path = "set"): [string, unknown][] {
  if (!isPlain(v) || !Object.keys(v).length) throw new KultureError("bad_params", `\`${path}\` son valores por su nombre: { "bevel.width": 0.03 }.`, { path, received: v, example: { [path]: { "bevel.width": 0.03 } } })
  const out: [string, unknown][] = [], see = (at: Record<string, unknown>, before: string): void => { for (const [k, x] of Object.entries(at)) if (isPlain(x)) see(x, `${before}${k}.`); else if (x !== undefined) out.push([before + k, x]) }
  see(v, "")
  return out
}

/** Lo que se le puede animar, con lo que vale ahora: para saber qué pedir y para decirlo cuando se pide mal. */
export function animatable(tx: State, w: Owner): { name: string; value: unknown }[] {
  const thing = thingOf(tx, w), out = new Map<string, unknown>(), add = (name: string, value: unknown): void => { if (!out.has(name) && name) out.set(name, value) }
  if (isObject(thing)) {
    for (const [k, v] of [["position", thing.t], ["rotation", thing.r], ["scale", thing.s], ["visible", thing.visible]] as const) add(k, v)
    thing.modifiers.forEach((m, i) => {
      const same = thing.modifiers.filter((x) => x.type === m.type), own = m.name ?? (same.length > 1 ? `${m.type}.${same.indexOf(m) + 1}` : m.type)
      for (const [k, s] of Object.entries(KINDS[m.type].params)) if (["number", "int", "vec3", "vec2"].includes(s.type)) { const now = readAt(m, k); if (now !== undefined || (s.default !== undefined && takes(tx, thing.id, i, k, s))) add(`${own}.${k}`, now ?? s.default) }
      if (KINDS[m.type].params.strength) add(`${own}.strength`, readAt(m, "strength") ?? 1)
      for (const x of valuesIn(m, new Set(["type", "name", "frame", "tools", "along", "onto", "relief", "drawing", "stamp", "slot", ...Object.entries(KINDS[m.type].params).filter(([, s]) => ["axis", "enum", "string", "ref", "refs", "faces", "edges"].includes(s.type)).map(([k]) => k)]), 60)) add(`${own}.${nameOf(x.path)}`, x.value)
    })
    if (thing.component) for (const k of Object.keys(thing.component.recipe.params)) { const v = valueOf(thing, `component.args.${stepOf(k)}`); if (v !== undefined && typeof v !== "object" || Array.isArray(v)) add(k, v) }
    if (thing.source && !thing.source.edited && !thing.component) for (const [k, s] of Object.entries(getOp(thing.source.op).params)) { const v = thing.source.params[k] ?? s.default; if (["number", "int", "vec3", "vec2"].includes(s.type) && v !== undefined && !["at", "rotate", "smooth", "anchor"].includes(k)) add(k, v) }
    for (const kind of ["light", "camera", "volume", "curve"] as const) if (thing[kind]) for (const x of valuesIn(thing[kind]!, new Set(["type", "shape", "aim", "photo", "body", "cells", "only", "now"]), 60)) add(nameOf(`${kind}.${x.path}`), x.value)
    for (const k of Object.keys(thing.morphs?.keys ?? {})) if (!k.startsWith("~")) add(`gesture.${k}`, thing.morphs!.on[k] ?? 0)
    for (const r of thing.motion?.rules ?? []) add(`${r.name}.influence`, r.influence ?? 1)
  } else for (const x of valuesIn(thing, ASIDE, 120)) add(nameOf(x.path), x.value)
  return [...out].map(([name, value]) => ({ name, value }))
}
const listed = (tx: Tx, w: Owner): string => { const all = animatable(tx, w).map((x) => x.name); return `De ${calledOf(w)} se puede animar: ${all.slice(0, 40).join(", ") || "nada"}${all.length > 40 ? "…" : ""}.` }

/** Un modificador, con su nombre: se le pone el primero libre si no tenía. */
function named(tx: Tx, id: string, i: number): string {
  const o = tx.obj(id), m = o.modifiers[i]
  if (m.name !== undefined) return m.name
  const taken = new Set(o.modifiers.flatMap((x) => (x.name !== undefined ? [x.name] : [])))
  let name: string = m.type
  // El segundo bisel se llama «bevel.2» aunque el primero no tenga nombre: así se pide ya
  const nth = o.modifiers.slice(0, i).filter((x) => x.type === m.type).length + 1
  if (nth > 1) name = `${m.type}-${nth}`
  for (let n = nth + 1; taken.has(name); n++) name = `${m.type}-${n}`
  tx.update(id, { modifiers: o.modifiers.with(i, { ...m, name } as Modifier) })
  return name
}

/** Una orden que cambia algo, y qué parámetros suyos se piden. */
type Job = { key: string; raw: Record<string, unknown>; direct: { path: string; name: string; param: string; spec?: Spec }[] }
/** Lo mismo con un valor dentro, por donde diga el camino. Al contrario que putAt, hace los grupos que falten: es para pedir, no para cambiar. */
function build(at: unknown, path: string, v: unknown): unknown {
  const [step, ...rest] = stepsOf(path), next = rest.map(stepOf).join(".")
  if (Array.isArray(at)) { const i = at.findIndex((x) => (x as { name?: unknown } | null)?.name === step), k = i >= 0 ? i : Number(step); return at.map((x, n) => (n === k ? (rest.length ? build(x, next, v) : v) : x)) }
  const now = isPlain(at) ? at : {}
  return { ...now, [step]: rest.length ? build(now[step], next, v) : v }
}
/** Con qué orden se cambia un valor. */
function jobFor(tx: Tx, w: Owner, name: string, v: unknown, from: State): { key: string; op: Record<string, unknown>; param: string; path: string; put: (was: unknown) => unknown; spec?: Spec } {
  const thing = thingOf(from, w), way = wayTo(thing, name), no = (why: string, hint: string, example?: unknown): never => { throw new KultureError("bad_params", why, { path: `set.${name}`, received: v, hint, ...(example ? { example } : {}) }) }
  const unknown = (): never => { const all = animatable(tx, w).map((x) => x.name); return no(`${calledOf(w)} no tiene ningún valor «${name}».`, `${listed(tx, w)}${suggest(name, all)}`) }
  if (way === null) {
    if (w.of === "scene" && /^(fog|aerial|drift)\b/.test(name)) return no(`En la escena no hay ${name.startsWith("fog") ? "niebla" : name.startsWith("aerial") ? "aire a lo lejos" : "nada que arrastre el viento"} que cambiar.`, "Ponlo antes, aunque casi no se note.", { op: `scene.${name.split(".")[0]}`, ...(name.startsWith("fog") ? { visibility: 100000 } : name.startsWith("aerial") ? { visibility: 200000 } : { amount: 0 }) })
    return unknown()
  }
  const steps = stepsOf(way), [head] = steps, deep = (from: number): string => steps.slice(from).map(stepOf).join(".")
  /** Lo que hay que dar en el parámetro `param` para que cambie solo lo de dentro. */
  const inside = (from: number) => (was: unknown): unknown => (steps.length <= from ? v : build(was ?? {}, deep(from), v))
  if (w.of === "scene") {
    if (head === "environment") {
      const { sun } = tx.scene.environment
      if (sun?.when && /^environment\.sun\.(elevation|azimuth)$/.test(way)) return no("El sol de esta escena va por la hora: su altura y su rumbo salen de ella.", "Anima la hora: set: { hour: 20 }. Para llevarlo a mano, ponlo antes así: scene.environment { sunElevation, sunAzimuth }.", { op: "anim.tween", target: "scene", set: { hour: 20 }, duration: 6 })
      if (/^environment\.sun\.when/.test(way) && !sun?.when) return no("El sol de esta escena no va por la hora.", "Pónsela antes, y anímala desde ahí.", { op: "scene.environment", hour: 8, latitude: 40 })
      if (/^environment\.sun\./.test(way) && !sun) return no(`El entorno de la escena («${tx.scene.environment.preset}») no lleva sol.`, "Ponle antes un cielo.", { op: "scene.environment", preset: "sky", sunElevation: 30 })
      const said = nameOf(way), param = said.split(".")[0], sub = said.split(".").slice(1)
      return { key: "environment", op: { op: "scene.environment" }, param, path: way, put: (was) => (sub.length ? build((was ?? {}) as object, sub.map(stepOf).join("."), v) : v), spec: getOp("scene.environment").params[param] }
    }
    if (["fog", "aerial", "drift"].includes(head)) {
      if (!thing[head as "id"] ) return no(`En la escena no hay ${head === "fog" ? "niebla" : head === "aerial" ? "aire a lo lejos" : "nada que arrastre el viento"} que cambiar.`, "Ponlo antes, aunque casi no se note.", { op: `scene.${head}`, ...(head === "drift" ? { amount: 0 } : { visibility: 100000 }) })
      if (steps.length < 2) return no(`Di qué cambia: ${head}.${head === "drift" ? "amount" : "visibility"}, ${head}.color…`, listed(tx, w))
      return { key: head, op: { op: `scene.${head}` }, param: steps[1], path: way, put: (was) => (steps.length > 2 ? build(was ?? readAt(thing, `${head}.${steps[1]}`), deep(2), v) : v), spec: getOp(`scene.${head}`).params[steps[1]] }
    }
    if (head === "drawn") return { key: "set", op: { op: "scene.set" }, param: "drawn", path: way, put: inside(1) }
    const spec = getOp("scene.set").params[head]
    if (!spec || ["aspect", "camera", "drawn"].includes(head)) return no(head === "camera" ? "La cámara activa no se anima: se cambia con una marca." : head === "aspect" ? "La proporción de la imagen es la misma en todo el vídeo." : `\`${name}\` no se puede animar.`, head === "camera" ? "anim.mark { name: \"corte\", time: 3, camera: \"detalle\" }, o los cortes de render { video: { cuts } }." : ["sounds", "mix", "titles"].includes(head) ? "Los sonidos y los rótulos llevan su propia entrada y salida: sound.update { fade }, title.update { in, out }." : listed(tx, w))
    return { key: "set", op: { op: "scene.set" }, param: head, path: way, put: (was) => (steps.length > 1 ? build(was ?? thing[head as "id"], deep(1), v) : v), spec }
  }
  if (w.of === "material") {
    if (head === "layers") {
      const layer = steps[1], sub = steps[2] === "set" ? "set" : steps[2]
      return { key: `layer ${layer}`, op: { op: "layer.update", material: w.id, layer }, param: sub, path: way, put: (was) => (sub === "set" ? build(steps.length > 4 && !Object.hasOwn((was ?? {}) as object, steps[3]) ? { ...(was as object), [steps[3]]: readAt(thing, `layers.${stepOf(layer)}.set.${stepOf(steps[3])}`) } : ((was ?? {}) as object), deep(3), v) : steps.length > 3 ? build(was ?? readAt(thing, `layers.${stepOf(layer)}.${sub}`), deep(3), v) : v), spec: steps.length > 3 ? undefined : getOp("layer.update").params[sub] }
    }
    const spec = getOp("material.update").params[head]
    if (!spec || head === "preset") return unknown()
    return { key: "material", op: { op: "material.update", id: w.id }, param: head, path: way, put: (was) => (steps.length > 1 ? build((was ?? (head === "drawn" ? {} : thing[head as "id"])) as unknown as object, deep(1), v) : v), spec: steps.length > 1 ? undefined : spec }
  }
  const o = thing as Obj
  if (head === "t" || head === "r" || head === "s") return { key: "place", op: { op: "object.transform", target: w.id }, param: { t: "position", r: "rotation", s: "scale" }[head], path: way, put: (was) => (steps.length > 1 ? ((was ?? o[head]) as Vec3).map((x, i) => (i === Number(steps[1]) ? v : x)) : v) }
  if (head === "visible" || head === "smooth") return { key: "own", op: { op: "object.set", target: w.id }, param: head, path: way, put: () => v, spec: getOp("object.set").params[head] }
  if (head === "morphs") return { key: "gestures", op: { op: "morph.set", target: w.id }, param: "weights", path: way, put: (was) => ({ ...(was as object), [way.slice(7)]: v }) }
  if (head === "motion") return { key: "rule", op: {}, param: steps[3], path: way, put: () => v }
  if (head === "pose") return no("Los huesos se animan con sus propias órdenes.", "anim.pose para que una mano llegue o la cabeza mire; anim.key para una postura clave; anim.drive para que un giro dependa de otra cosa.", { op: "anim.pose", target: w.id, bones: { [steps[1]]: { turn: 30 } } })
  if (head === "turn") return no("Girar sobre un eje suyo va con `turn` y `axis`.", "anim.tween { target, turn: 90, axis: \"z\" }.", { op: "anim.tween", target: w.id, turn: 90, axis: steps[1] === "0" ? "x" : steps[1] === "1" ? "y" : "z" })
  if (head === "time") return no("El reloj de algo lo manda una cuenta, no una animación.", "anim.drive { target, set: { time: 'time / 2' } } lo pone a cámara lenta.", { op: "anim.drive", target: w.id, set: { time: "time / 2" } })
  if (head === "modifiers") {
    const i = /^\d+$/.test(steps[1]) && !o.modifiers.some((m) => m.name === steps[1]) ? Number(steps[1]) : o.modifiers.findIndex((m) => m.name === steps[1]), m = o.modifiers[i], { params } = KINDS[m.type as ModifierType], own = named(tx, w.id, i), path = `modifiers.${stepOf(own)}.${deep(2)}`
    if (!params[steps[2]]) return no(`Un ${m.type} no tiene «${deep(2)}».`, `Lleva: ${Object.entries(params).filter(([, s]) => ["number", "int", "vec3", "vec2", "any", "bool"].includes(s.type)).map(([k]) => k).join(", ")}.${suggest(steps[2], Object.keys(params))}`)
    if (["tool", "along", "onto", "material"].includes(steps[2])) return no(`\`${steps[2]}\` no va cambiando poco a poco.`, "Lo que se anima son sus números. Para mover lo que corta o la curva que sigue, anima ese objeto.")
    return { key: `modifier ${i}`, op: { op: "modifier.update", target: w.id, index: i }, param: steps[2], path, put: (was) => (steps.length > 3 ? build((was ?? readAt(m, steps[2]) ?? params[steps[2]].default ?? {}) as object, deep(3), v) : v), spec: steps.length > 3 ? undefined : params[steps[2]] }
  }
  if (head === "component") return { key: "component", op: { op: "component.update", target: w.id }, param: "args", path: way, put: (was) => build((was ?? {}) as object, deep(2), v) }
  if (head === "source") {
    const spec = getOp(o.source!.op).params[steps[2]]
    if (!spec || ["at", "rotate", "name", "parent", "material", "smooth", "anchor", "on"].includes(steps[2])) return unknown()
    return { key: "figure", op: { op: "mesh.remake", target: w.id }, param: steps[2], path: way, put: (was) => (steps.length > 3 ? build((was ?? o.source!.params[steps[2]] ?? spec.default) as object, deep(3), v) : v), spec: steps.length > 3 ? undefined : spec }
  }
  const def = o[head as "light"] as unknown as Record<string, unknown>, ops: { [k: string]: [string, string] } = { light: ["light.update", "id"], camera: ["camera.update", "id"], volume: ["volume.update", "id"], curve: ["curve.update", "target"] }
  if (!ops[head]) return unknown()
  const [op, who] = ops[head], spec = getOp(op).params[steps[1]]
  if (!spec || ["type", "target", "at", "lookAt", "view", "active", "shape", "name"].includes(steps[1])) return unknown()
  // Con `glow` y `flow` la orden ya junta lo que se diga con lo que había
  const joins = head === "volume" && ["glow", "flow"].includes(steps[1])
  if (way === "volume.glow.strength") return { key: head, op: { op, [who]: w.id }, param: "glow", path: way, put: (was) => (isPlain(was) ? { ...was, strength: v } : { strength: v }) }
  return { key: head, op: { op, [who]: w.id }, param: steps[1], path: way, put: (was) => (steps.length > 2 ? build((was ?? (joins || steps[1] === "pattern" ? {} : def[steps[1]])) as object, deep(2), v) : v), spec: steps.length > 2 ? undefined : spec }
}

/** ¿Le hace algo ese parámetro al modificador que tiene puesto? El extremo de «estrechar» no le hace nada a uno que retuerce. */
function takes(state: State, id: string, index: number, k: string, s: Spec): boolean {
  const was = s.default, up = (v: number): number => { const x = s.type === "int" ? v + 1 : v + Math.max(0.01, Math.abs(v) * 0.1); return s.max !== undefined && x > s.max ? v - (s.type === "int" ? 1 : Math.max(0.01, Math.abs(v) * 0.1)) : x }
  const tx = new Tx({ ...state, objects: new Map(state.objects) }, "kulture")
  try { runOp(tx, state, { op: "modifier.update", target: id, index, [k]: Array.isArray(was) ? was.map((v) => up(v as number)) : up(was as number) }, "Mirar", new Set([id])) } catch { return false }
  return readAt(tx.objects.get(id)!.modifiers[index], k) !== undefined
}

/** Dónde está un valor por el nombre con el que se pide, y qué números admite, sin cambiarlo. */
export function placeFor(tx: Tx, w: Owner, name: string): { path: string; spec?: Spec } {
  const way = wayTo(thingOf(tx.state, w), name)
  if (way === "time" || way?.startsWith("pose.") || way?.startsWith("turn.")) return { path: way }
  const { path, spec } = jobFor(tx, w, name, 0, tx.state)
  return { path, ...(spec ? { spec } : {}) }
}
/** ¿Solo vale entero? */
export const isWhole = (path: string, spec: Spec | undefined): boolean => (spec ? spec.type === "int" : WHOLE.has(stepsOf(path).at(-1)!))

/** Hace unas órdenes sobre una copia de la escena en un instante, y dice cómo queda. */
function trial(tx: Tx, from: State, raws: readonly Record<string, unknown>[], where: string): Tx {
  const scratch = new Tx(from, tx.agent)
  for (const raw of raws) runOp(scratch, from, raw, where)
  for (const x of scratch.warnings) if (!tx.warnings.includes(x)) tx.warnings.push(x)
  return scratch
}

/** Un modificador que ha cambiado, sin lo que cambia solo porque se mueve aquello a lo que mira: eso ya lo sigue en cada instante. */
function ownOnly(old: Modifier, now: Modifier): Modifier {
  if (old === now) return now
  const a = old as unknown as Record<string, any>, b = now as unknown as Record<string, any>, back: Record<string, unknown> = {}
  for (const k of ["along", "onto"]) if (a[k]?.id && a[k].id === b[k]?.id) back[k] = a[k]
  if (a.tools && b.tools && a.tools.length === b.tools.length && a.tools.every((t: any, i: number) => t.id && t.id === b.tools[i].id)) back.tools = a.tools
  // Dónde cae un dibujo girado sale de dónde estaba y de lo que se ha girado
  if (now.type === "imprint" && old.type === "imprint" && now.turn !== old.turn && old.stamp.turn !== undefined && sameSpot(old.stamp.to, now.stamp.to)) back.stamp = old.stamp
  if (!Object.keys(back).length) return now
  const out = { ...now, ...back } as Modifier
  return Object.keys({ ...a, ...b }).every((k) => a[k] === (out as unknown as Record<string, unknown>)[k]) ? old : out
}
/** ¿Están en el mismo sitio y miran hacia el mismo lado, aunque uno esté girado? */
const sameSpot = (a: Mat4, b: Mat4): boolean => { const A = m4.invert(a), B = m4.invert(b); return [8, 9, 10, 12, 13, 14].every((i) => Math.abs(A[i] - B[i]) < 1e-6) }
/** Lo que ha cambiado de algo entre dos escenas, repartido en su sitio y sus demás valores. `asked`: los que se han pedido por su nombre, aunque ya valieran eso. */
function gathered(tx: Tx, w: Owner, a: State, b: State, asked: readonly { path: string; name: string; spec?: Spec }[], out: Wanted): void {
  const was = thingOf(a, w), is = thingOf(b, w), changes: Change[] = [], lost: string[] = []
  const see = (x: object | undefined, y: object | undefined, before: string, skip?: ReadonlySet<string>): void => { if (x === y || !y) return; const d = changesIn(x ?? {}, y, skip); changes.push(...d.changes.map((c) => ({ ...c, path: before + c.path }))); lost.push(...d.lost.map((l) => before + l)) }
  if (isObject(was) && isObject(is)) {
    // Al cambiar de medidas, la figura se recoloca sola para que no se mueva el punto por el que se apoya: eso ya lo hace ella en cada instante
    const refit = is.source !== was.source && !asked.some((x) => /^[trs](\.|$)/.test(x.path))
    if (!refit) for (const k of ["t", "r", "s"] as const) if (is[k].some((v, i) => v !== was[k][i])) out.place[k] = is[k]
    const aim = is.camera?.aim ?? is.light?.aim
    if (aim && (out.place.r || out.place.t)) out.aim = aim
    if (is.visible !== was.visible) changes.push({ path: "visible", was: was.visible, is: is.visible })
    if (is.smooth !== was.smooth && !asked.some((x) => x.path.startsWith("modifiers."))) changes.push({ path: "smooth", was: was.smooth, is: is.smooth })
    for (const k of ["light", "camera", "volume", "curve"] as const) see(was[k], is[k], `${k}.`, new Set(["aim", "photo", "now"]))
    if (was.morphs?.on !== is.morphs?.on) for (const k of Object.keys(is.morphs?.keys ?? {})) { const p = was.morphs?.on[k] ?? 0, q = is.morphs!.on[k] ?? 0; if (p !== q) changes.push({ path: `morphs.${k}`, was: p, is: q }) }
    if (was.component && is.component) see(was.component.args, is.component.args, "component.args.")
    else if (was.source && is.source && !is.source.edited) see(was.source.params, is.source.params, "source.params.")
    if (was.modifiers !== is.modifiers) {
      if (was.modifiers.length !== is.modifiers.length || was.modifiers.some((m, i) => m.type !== is.modifiers[i].type)) lost.push("modifiers")
      else is.modifiers.forEach((x, i) => { const old = was.modifiers[i], m = ownOnly(old, x); if (m !== old) see(old, m, `modifiers.${stepOf(tx.obj(w.id).modifiers[i]?.name ?? named(tx, w.id, i))}.`, new Set(["name", "frame"])) })
    }
    if (was.mesh !== is.mesh && !(is.source && !is.source.edited && is.source !== was.source) && !is.component) lost.push("mesh")
    if (was.rig !== is.rig) lost.push("rig")
  } else if (isScene(was) && isScene(is) && is.environment.sun?.when) {
    // Por la hora, la altura y el rumbo del sol salen de ella en cada instante
    see(was, is, "", ASIDE)
    changes.splice(0, changes.length, ...changes.filter((c) => !/^environment\.sun\.(elevation|azimuth)$/.test(c.path)))
  } else see(was, is, "", new Set([...ASIDE, ...(isScene(was) ? [] : ["modifiers"])]))
  // Una lista pedida entera (los puntos de una curva, un degradado) va entera: punto a punto y a la vez toda, se pisarían
  for (const x of asked) {
    const p = valueOf(was, x.path) ?? defaultOf(is, x.path), q = valueOf(is, x.path)
    if (!Array.isArray(q) || typeof q[0] === "number" || !q.length) continue
    if (!blendable(p, q)) throw new KultureError("unsupported", Array.isArray(p) && p.length !== q.length ? `«${x.name}» de ${calledOf(w)} tiene ${p.length} y se piden ${q.length}: poco a poco no se puede ir de una lista a otra más ${q.length > p.length ? "larga" : "corta"}.` : `«${x.name}» de ${calledOf(w)} no va cambiando poco a poco: no son listas de lo mismo.`, { path: `set.${x.name}`, hint: Array.isArray(p) ? `Dale otra con ${p.length}, cada una donde deba acabar la suya. Para que salgan más, ponlas antes encima de las que hay (dos puntos juntos no se notan) y anímalas después.` : listed(tx, w) })
    for (const l of [changes, lost]) for (let i = l.length - 1; i >= 0; i--) { const c = l[i], path = typeof c === "string" ? c : c.path; if (path === x.path || path.startsWith(`${x.path}.`)) l.splice(i, 1) }
    changes.push({ path: x.path, was: p, is: q })
  }
  if (lost.length) throw new KultureError("unsupported", lost.includes("mesh") ? `Eso cambia la malla de ${calledOf(w)} de una vez: no hay valores que repartir en el tiempo.` : lost.includes("rig") ? "Las posturas de un esqueleto se animan con sus propias órdenes." : `Eso no va cambiando poco a poco: ${lost.map(nameOf).slice(0, 4).join(", ")} ${lost.length > 1 ? "no son números, colores ni interruptores" : "no es un número, un color ni un interruptor"}.`, { path: "change", hint: lost.includes("mesh") ? "Hazlo con un modificador, que sí se anima (modifier.add y luego set: { \"bevel.width\": … }), o con una forma clave (morph.make)." : lost.includes("rig") ? "anim.pose, o anim.key con rig.pose." : listed(tx, w) })
  // Lo que se ha pedido por su nombre cuenta aunque ya valiera eso: volver a como estaba también es animarlo
  for (const x of asked) if (!/^[trs](\.|$)/.test(x.path) && !changes.some((c) => c.path === x.path)) { const v = valueOf(is, x.path); if (v !== undefined && (v === null || typeof v !== "object" || Array.isArray(v))) changes.push({ path: x.path, was: valueOf(was, x.path), is: v }) }
  for (const c of changes) {
    // Nada y nada son lo mismo, se escriba o no
    if ((c.was ?? null) === null && (c.is ?? null) === null) continue
    // Hay órdenes que borran lo que vale lo de siempre (un grabado de fondo 0): se va hasta ahí igual
    const is2 = c.is === undefined ? ((valueOf(is, c.path) ?? defaultOf(is, c.path) ?? usualOf(c.path)) as Value | undefined) : (c.is as Value)
    if (is2 === undefined) throw new KultureError("bad_params", `Con eso «${nameOf(c.path)}» de ${calledOf(w)} se quita, y quitarlo no se puede hacer poco a poco.`, { path: "change", hint: "Llévalo a un valor que lo deje sin efecto." })
    const last = stepsOf(c.path).at(-1)!, mine = asked.find((x) => x.path === c.path), spec = mine?.spec, usual = c.was === undefined ? ((valueOf(was, c.path) ?? defaultOf(is, c.path) ?? usualOf(c.path)) as Value | undefined) : (c.was as Value)
    if (usual === undefined || (usual === null && typeof c.is === "number")) throw new KultureError("bad_params", `${calledOf(w)} no dice cuánto vale «${nameOf(c.path)}» ahora: no se sabe desde dónde ir.`, { path: mine ? `set.${mine.name}` : "change", hint: "Ponle antes un valor con su orden de siempre, y anímalo desde ahí." })
    if (c.was === undefined || c.was === null) out.was[c.path] = usual
    if (typeof c.is === "string" && c.is[0] !== "#" && c.path !== "camera.focus") { const said = `«${mine?.name ?? nameOf(c.path)}» de ${calledOf(w)} no tiene nada entre «${String(usual)}» y «${c.is}»: cambia de golpe al llegar.`; if (!tx.warnings.includes(said)) tx.warnings.push(said) }
    out.set[c.path] = is2
    const number = typeof is2 === "number" || Array.isArray(is2)
    if (number && (spec ? spec.type === "int" : WHOLE.has(last)) && !out.whole.includes(c.path)) out.whole.push(c.path)
    if (spec && (spec.min !== undefined || spec.max !== undefined)) out.within[c.path] = [spec.min ?? null, spec.max ?? null]
  }
}
/** Lo que vale un parámetro que nadie ha dicho: lo que diga su orden. */
function defaultOf(o: Animated, path: string): Value | undefined {
  if (!isObject(o)) return undefined
  const s = stepsOf(path), spec = s[0] === "source" ? getOp(o.source!.op).params[s[2]] : s[0] === "modifiers" ? KINDS[o.modifiers.find((m, i) => m.name === s[1] || String(i) === s[1])!.type].params[s[2]] : undefined
  return s.length === 3 ? (spec?.default as Value | undefined) : (readAt(spec?.default, s.slice(3).map(stepOf).join(".")) as Value | undefined)
}

/** Lo que piden unos valores por su nombre, comprobado con las órdenes que los cambian. `from`: la escena desde la que se parte. */
export function wantedBy(tx: Tx, w: Owner, entries: readonly (readonly [string, unknown])[], from: State): Wanted {
  const out = nothing(), jobs = new Map<string, Job>()
  for (const [name, v] of entries) {
    const j = jobFor(tx, w, name, v, from)
    if (j.key === "rule") {
      if (typeof v !== "number" && !Array.isArray(v)) throw new KultureError("bad_params", `«${name}» es un número.`, { path: `set.${name}`, received: v })
      out.set[j.path] = v as Value
      if (valueOf(thingOf(tx, w), j.path) === undefined) out.was[j.path] = j.param === "influence" ? 1 : 0
      if (j.param === "influence") out.within[j.path] = [0, 1]
      continue
    }
    let job = jobs.get(j.key)
    if (!job) jobs.set(j.key, (job = { key: j.key, raw: j.key === "place" ? { ...j.op, set: {} } : { ...j.op }, direct: [] }))
    const at = j.key === "place" ? (job.raw.set as Record<string, unknown>) : job.raw
    at[j.param] = j.put(at[j.param])
    job.direct.push({ path: j.path, name, param: j.param, ...(j.spec ? { spec: j.spec } : {}) })
  }
  if (!jobs.size) return out
  let b: Tx
  try {
    b = trial(tx, renamedIn(tx, w, from), [...jobs.values()].map((j) => j.raw), "El cambio")
  } catch (e) {
    // La queja es de la orden de siempre: se dice con el nombre que se ha usado aquí
    if (e instanceof KultureError) { const hit = [...jobs.values()].flatMap((j) => j.direct).find((d) => e.details.path === d.param || String(e.details.path ?? "").startsWith(`${d.param}.`)); delete e.details.example; e.details.path = hit ? `set.${hit.name}` : "set" }
    throw e
  }
  gathered(tx, w, renamedIn(tx, w, from), b, [...jobs.values()].flatMap((j) => j.direct), out)
  if (w.of === "object" && tx.obj(w.id).component) for (const path of Object.keys(out.set)) if (path.startsWith("component.args.") && counts(tx, w.id, path, out.set[path], from)) out.whole.push(path)
  return out
}
/**
 * Lo que piden muchas claves de lo mismo: por cada una, sus valores. Hacer la orden de verdad en cada clave saldría caro (un bisel de cien claves): si un número
 * no cambia nada más que a sí mismo, se hace en la más alta y en la más baja, y las demás se comprueban contra sus límites.
 */
export function wantedKeys(tx: Tx, w: Owner, keys: readonly (readonly (readonly [string, unknown])[])[], from: State): Wanted[] {
  const out = keys.map(() => nothing()), names = [...new Set(keys.flatMap((k) => k.map(([n]) => n)))], add = (i: number, x: Wanted): void => { Object.assign(out[i].place, x.place); Object.assign(out[i].set, x.set); Object.assign(out[i].was, x.was); Object.assign(out[i].within, x.within); out[i].whole.push(...x.whole.filter((p) => !out[i].whole.includes(p))) }
  for (const name of names) {
    const mine = keys.flatMap((k, i) => { const v = k.find(([n]) => n === name); return v ? [{ i, v: v[1] }] : [] }), plain = mine.length > 2 && mine.every((x) => typeof x.v === "number")
    const ends = plain ? [mine.reduce((a, b) => ((b.v as number) < (a.v as number) ? b : a)), mine.reduce((a, b) => ((b.v as number) > (a.v as number) ? b : a))] : mine, got = new Map(ends.map((x) => [x.i, wantedBy(tx, w, [[name, x.v]], from)])), first = got.get(ends[0].i)!, paths = [...new Set([...got.values()].flatMap((x) => Object.keys(x.set)))]
    if (plain && paths.length === 1 && !Object.keys(first.place).length) {
      const j = jobFor(tx, w, name, 0, from)
      for (const x of mine) add(x.i, got.get(x.i) ?? { ...first, set: { [paths[0]]: (j.spec ? validate({ [name]: x.v }, { [name]: { ...j.spec, optional: true } })[name] : x.v) as Value } })
      continue
    }
    for (const x of mine) if (!got.has(x.i)) got.set(x.i, wantedBy(tx, w, [[name, x.v]], from))
    // Lo que en una clave cambia de rebote y en otra no, en esa vale lo de siempre
    const all = [...new Set([...got.values()].flatMap((x) => Object.keys(x.set)))], thing = thingOf(renamedIn(tx, w, from), w)
    for (const x of mine) { const g = got.get(x.i)!; for (const p of all) if (!(p in g.set)) { const v = valueOf(thing, p) ?? [...got.values()].map((y) => y.was[p]).find((y) => y !== undefined); if (v !== undefined) g.set[p] = v } add(x.i, g) }
  }
  return out
}

/** La escena de la que se parte, con los nombres que se les acaba de poner a los modificadores. */
function renamedIn(tx: Tx, w: Owner, from: State): State {
  if (w.of !== "object") return from
  const o = from.objects.get(w.id)!, now = tx.obj(w.id)
  if (o.modifiers.every((m, i) => m.name === now.modifiers[i]?.name)) return from
  return { ...from, objects: new Map(from.objects).set(w.id, { ...o, modifiers: o.modifiers.map((m, i) => (m.name === now.modifiers[i]?.name ? m : ({ ...m, name: now.modifiers[i].name } as Modifier))) }) }
}

/** ¿Cuenta cosas ese parámetro de un componente? Lo sabe el guion: si con un valor de en medio falla, o al sumar uno salen más piezas, solo vale entero. */
function counts(tx: Tx, id: string, path: string, to: Value, from: State): boolean {
  const o = tx.obj(id), was = valueOf(from.objects.get(id)!, path), name = stepsOf(path)[2]
  if (typeof to !== "number" || typeof was !== "number" || !Number.isInteger(to) || !Number.isInteger(was)) return false
  const pieces = (v: number): number => { try { const s = makers.component!(from, id, { ...o.component!.args, [name]: v }); return Object.keys(s.objects.get(id)!.component!.made).length } catch { return -1 } }, lo = Math.min(was, to), mid = lo + 0.5, low = pieces(lo)
  const s = makers.component!(from, id, { ...o.component!.args, [name]: mid }), took = s.objects.get(id)!.component!.args[name] === mid
  return !took || pieces(lo + 1) !== low
}

/** Lo que cambian unas órdenes enteras, de quien sea. */
export function wantedFrom(tx: Tx, change: unknown, from: State): Map<string, { owner: Owner; wanted: Wanted }> {
  const list = Array.isArray(change) ? change : [change], example = { change: { op: "scene.environment", sunElevation: 5 } }
  if (!list.length || !list.every((r) => isPlain(r) && typeof r.op === "string")) throw new KultureError("bad_params", "`change` es una orden de las que cambian algo, con sus parámetros (o una lista de ellas): se hace poco a poco.", { path: "change", received: change, example })
  for (const r of list as { op: string }[]) if (/^(anim|sound|title|component\.create|object\.(duplicate|delete|join|parent|empty))/.test(r.op) || /\.(create|add|delete|remove|apply)$/.test(r.op)) throw new KultureError("bad_params", `"${r.op}" no se puede hacer poco a poco: hace o quita cosas, o ya va en el tiempo.`, { path: "change", hint: "Valen las que cambian algo que ya está: *.update, scene.*, object.transform, object.set, morph.set, mesh.remake.", example })
  const b = trial(tx, from, list as Record<string, unknown>[], "`change`"), out = new Map<string, { owner: Owner; wanted: Wanted }>()
  const fresh = [...b.objects.keys()].filter((id) => !from.objects.has(id)), gone = [...from.objects.keys()].filter((id) => !b.objects.has(id)), pieces = new Set([...b.objects.values(), ...from.objects.values()].flatMap((o) => Object.keys(o.component?.made ?? {})))
  const odd = [...fresh, ...gone].filter((id) => !pieces.has(id))
  if (odd.length) throw new KultureError("unsupported", `Eso crea o quita objetos (${odd.slice(0, 4).join(", ")}): no se puede repartir en el tiempo.`, { path: "change", hint: "Para que algo aparezca o se vaya, anim.tween { target, visible }." })
  const owners: Owner[] = [...[...b.objects.values()].filter((o) => o !== from.objects.get(o.id) && !pieces.has(o.id)).map((o): Owner => ({ of: "object", id: o.id })), ...[...b.materials.values()].filter((m) => from.materials.has(m.id) && m !== from.materials.get(m.id)).map((m): Owner => ({ of: "material", id: m.id })), ...(b.scene !== from.scene ? [{ of: "scene", id: "" } as Owner] : [])]
  for (const owner of owners) {
    const wanted = nothing()
    gathered(tx, owner, renamedIn(tx, owner, from), named2(tx, owner, b), [], wanted)
    if (owner.of === "object" && tx.obj(owner.id).component) for (const path of Object.keys(wanted.set)) if (path.startsWith("component.args.") && counts(tx, owner.id, path, wanted.set[path], from)) wanted.whole.push(path)
    if (Object.keys(wanted.set).length || Object.keys(wanted.place).length) out.set(`${owner.of} ${owner.id}`, { owner, wanted })
  }
  if (!out.size) throw new KultureError("no_effect", "Esa orden deja la escena como está en ese momento: no hay nada que animar.", { path: "change" })
  return out
}
const named2 = (tx: Tx, w: Owner, b: Tx): State => (w.of === "object" ? { objects: renamedIn(tx, w, b.state).objects as Tx["objects"], materials: b.materials, scene: b.scene } : b)

/** Mira por el camino lo que lleva modificadores o se rehace: si en algún momento no se puede hacer, o cambia de puntos una piel, se dice ahora. */
export function checkWay(tx: Tx, id: string, from: number, to: number, paths: readonly string[]): void {
  if (!paths.some((p) => /^(modifiers|component|source|curve)\./.test(p))) return
  const o = tx.obj(id), n = o.skin && evaluatedMesh(o).nv, bad: number[] = [], state = partOf(tx.state, [id])
  let why = ""
  for (const u of [0.02, 0.27, 0.5, 0.77, 0.98, 1]) {
    const t = from + (to - from) * u, s = stateAtTime(state, t), x = s.objects.get(id)!
    if (!x.mesh) continue
    if (n !== undefined && evaluatedMesh(x).nv !== n) throw new KultureError("unsupported", `Eso cambia cuántos puntos tiene "${id}", y la dobla un esqueleto: sus pesos dejarían de casar.`, { path: "set", hint: "Anima lo que no cambie de puntos (un ancho, una distancia), o aplica antes el modificador y vuelve a vincular con rig.bind." })
    if (modifierTrouble(x)?.error) (bad.push(Math.round(t * 100) / 100), (why ||= liveTrouble(s, x)?.error?.message ?? ""))
  }
  const unfit = [...(unfitIn(state).get(id) ?? [])].filter((x) => x.t >= from - 1e-9 && x.t <= to + 1e-9).sort((a, b) => a.t - b.t)
  if (unfit.length) tx.warnings.push(`"${id}" no sale con las medidas por las que pasa hacia el segundo ${[...new Set(unfit.map((x) => Math.round(x.t * 100) / 100))].join(", ")}: ahí se queda como la última vez que salía. ${unfit[0].why}`)
  if (bad.length) tx.warnings.push(`"${id}": hacia el segundo ${bad.join(", ")} un modificador no se puede hacer con ese valor, y ahí se ve sin él. ${why}`)
}

makers.rail = (state, id) => {
  const tx = new Tx(state, "kulture")
  try { followSource(tx, tx.obj(id)) } catch (e) { if (!(e instanceof KultureError)) throw e }
  return tx.obj(id)
}
// Una figura con otras medidas en un instante: la misma cuenta que mesh.remake, en una copia
makers.figure = (state, id, params, why) => {
  const tx = new Tx(state, "kulture"), { source } = tx.obj(id), changed = Object.fromEntries(Object.entries(params).filter(([k, v]) => v !== source!.params[k]))
  if (!Object.keys(changed).length) return state
  try {
    runOp(tx, state, { op: "mesh.remake", target: id, ...changed }, "Rehacer", new Set([id]))
  } catch (e) {
    if (e instanceof KultureError) return why?.(e.message), state
    throw e
  }
  return { objects: new Map(tx.objects), materials: tx.materials, scene: state.scene }
}
