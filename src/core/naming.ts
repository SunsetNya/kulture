// Cómo se llama lo que se anima. Quien lo pide usa el nombre que tiene en la orden que lo cambia («bevel.width», «sunElevation», «oxido.amount»); por dentro
// cada valor tiene su camino (paths.ts). Aquí se va de uno a otro, igual para una animación que para una cuenta que pregunta por otro objeto.

import type { Material, Obj } from "./doc.ts"
import type { Modifier } from "./modifiers.ts"
import type { Animated } from "./motion.ts"
import { readAt, stepOf, stepsOf } from "./paths.ts"
import type { SceneSettings } from "./scene.ts"

/** Lo que scene.environment llama de otra manera que el documento. */
const SKY: { readonly [name: string]: string } = {
  sunElevation: "sun.elevation", sunAzimuth: "sun.azimuth", sunSize: "sun.size", sunPattern: "sun.pattern", haze: "sun.haze", altitude: "sun.altitude", belt: "sun.belt", polarizer: "sun.polarizer", clouds: "sun.clouds",
  hour: "sun.when.hour", day: "sun.when.day", latitude: "sun.when.latitude", north: "sun.when.north", longitude: "sun.when.longitude", utc: "sun.when.utc", strength: "strength", rotation: "rotation", top: "top", horizon: "horizon", bottom: "bottom",
}
const PLACES: { readonly [name: string]: string } = { position: "t", rotation: "r", scale: "s" }
const AXES = "xyz"
export const isScene = (o: Animated): o is SceneSettings => "environment" in o
export const isObject = (o: Animated): o is Obj => "kind" in o

/** Cuál de los modificadores se nombra: por su nombre, por su tipo («bevel», «bevel.2» es el segundo) o por su sitio en la pila. Con cuántos pasos se dice. */
export function modifierNamed(mods: readonly Modifier[], steps: readonly string[]): { i: number; used: number } | null {
  if (steps[0] === "modifiers") { const r = modifierNamed(mods, steps.slice(1)); return r && { i: r.i, used: r.used + 1 } }
  const same = mods.flatMap((m, i) => (m.type === steps[0] ? [i] : [])), nth = /^\d+$/.test(steps[1] ?? "") && steps.length > 2 ? same[Number(steps[1]) - 1] : undefined, own = mods.findIndex((m) => m.name === steps[0])
  // «bevel.2.width» es el segundo, aunque al primero ya se le llame «bevel»
  if (nth !== undefined) return { i: nth, used: 2 }
  if (own >= 0) return { i: own, used: 1 }
  if (same.length) return /^\d+$/.test(steps[1] ?? "") && steps.length > 2 ? null : { i: same[0], used: 1 }
  return /^\d+$/.test(steps[0]) && mods[Number(steps[0])] && steps.length > 1 ? { i: Number(steps[0]), used: 1 } : null
}

/** Por cuál de esos nombres empieza (el más largo: «brazo.r» antes que «brazo») y lo que viene detrás. Los nombres pueden llevar puntos. */
function leadOf(names: readonly string[], name: string): { lead: string; rest: string } | null {
  let best: string | null = null
  for (const n of names) if ((name === n || name.startsWith(`${n}.`)) && (best === null || n.length > best.length)) best = n
  return best === null ? null : { lead: best, rest: name.slice(best.length + 1) }
}

/** El camino de un valor por el nombre con el que se pide, o null si no hay nada que se llame así. */
export function wayTo(o: Animated, name: string): string | null {
  const steps = stepsOf(name), rest = (from: number): string => steps.slice(from).map(stepOf).join(".")
  // «offset.z» de una lista de tres números es el tercero
  const own = (path: string): string => { const s = stepsOf(path), last = s[s.length - 1], k = last.length === 1 ? AXES.indexOf(last) : -1; return k >= 0 && Array.isArray(readAt(o, s.slice(0, -1).map(stepOf).join("."))) ? `${s.slice(0, -1).map(stepOf).join(".")}.${k}` : path }
  const has = (path: string): boolean => readAt(o, path) !== undefined
  if (isScene(o)) {
    if (SKY[steps[0]]) return own(`environment.${SKY[steps[0]]}${steps.length > 1 ? `.${rest(1)}` : ""}`)
    return Object.hasOwn(o, steps[0]) ? own(name) : null
  }
  if (!isObject(o)) {
    const layer = leadOf(((o as Material).layers ?? []).map((l) => l.name), steps[0] === "layers" ? name.slice(7) : name)
    if (layer?.rest) return own(`layers.${stepOf(layer.lead)}.${/^(amount|mask|blend|set)(\.|$)/.test(layer.rest) ? "" : "set."}${layer.rest}`)
    return ["layers", "motion", "id", "name", "rev"].includes(steps[0]) ? null : own(name)
  }
  if (PLACES[steps[0]]) { const k = steps[1] === undefined ? -1 : AXES.indexOf(steps[1]); return steps.length === 1 ? PLACES[steps[0]] : steps.length === 2 && k >= 0 && steps[1].length === 1 ? `${PLACES[steps[0]]}.${k}` : null }
  if (name === "visible" || name === "smooth" || name === "time") return name
  if (/^turn\.[xyz]$/.test(name)) return `turn.${AXES.indexOf(name[5])}`
  if (steps[0] === "gesture" || steps[0] === "morph" || steps[0] === "morphs") return steps.length > 1 ? `morphs.${name.slice(steps[0].length + 1)}` : null
  const bone = o.rig && leadOf(o.rig.bones.map((b) => b.name), steps[0] === "pose" ? name.slice(5) : name)
  if (bone) { const k = AXES.indexOf(bone.rest); return !bone.rest ? `pose.${stepOf(bone.lead)}` : bone.rest.length === 1 && k >= 0 ? `pose.${stepOf(bone.lead)}.${k}` : null }
  const rule = leadOf((o.motion?.rules ?? []).map((r) => r.name), name)
  if (rule?.rest) return own(`motion.rules.${stepOf(rule.lead)}.${rule.rest}`)
  const called = leadOf(o.modifiers.flatMap((m) => (m.name !== undefined ? [m.name] : [])), steps[0] === "modifiers" ? name.slice(10) : name)
  if (called?.rest && !/^\d+\./.test(called.rest)) return own(`modifiers.${stepOf(called.lead)}.${called.rest}`)
  const mod = o.modifiers.length ? modifierNamed(o.modifiers, steps) : null
  if (mod && steps.length > mod.used) { const m = o.modifiers[mod.i]; return own(`modifiers.${m.name !== undefined ? stepOf(m.name) : mod.i}.${rest(mod.used)}`) }
  // «width» a secas, si solo lo lleva uno
  const sole = o.modifiers.flatMap((m, i) => (Object.hasOwn(m, steps[0]) && !["type", "name"].includes(steps[0]) ? [i] : []))
  if (o.component) { const k = steps[0] === "args" ? 1 : 0; if (o.component.recipe.params[steps[k]]) return own(`component.args.${rest(k)}`) }
  const def = o.light ?? o.camera ?? o.volume ?? o.curve, kind = o.light ? "light" : o.camera ? "camera" : o.volume ? "volume" : "curve"
  if (def) {
    const at = steps[0] === kind ? rest(1) : name
    if (o.volume && at === "glow") return o.volume.glow ? "volume.glow.strength" : null
    if (at === "bend" && o.camera) return "camera.bend"
    if (has(`${kind}.${at}`) || o.camera) return own(`${kind}.${at}`)
    const w = own(`${kind}.${at}`)
    return has(w) ? w : null
  }
  if (sole.length === 1 && !(o.source && !o.source.edited && Object.hasOwn(o.source.params, steps[0]))) { const m = o.modifiers[sole[0]]; return own(`modifiers.${m.name !== undefined ? stepOf(m.name) : sole[0]}.${name}`) }
  if (o.source && !o.source.edited && steps[0] !== "modifiers") return own(steps[0] === "source" ? name : `source.params.${name}`)
  return has(name) ? own(name) : null
}

const SAID = Object.fromEntries(Object.entries(SKY).map(([k, v]) => [`environment.${v}`, k]))
/** El nombre con el que se pide lo que hay en un camino. */
export function nameOf(path: string): string {
  if (SAID[path]) return SAID[path]
  const steps = [...stepsOf(path)], axis = (k: number): void => { if (/^[012]$/.test(steps[k] ?? "")) steps[k] = AXES[Number(steps[k])] }
  const place = { t: "position", r: "rotation", s: "scale", turn: "turn" }[steps[0]]
  if (place && steps.length < 3) { axis(1); return [place, ...steps.slice(1)].join(".") }
  if (steps[0] === "morphs") return `gesto ${path.slice(7)}`
  if (path === "volume.glow.strength") return "glow"
  if (steps[0] === "environment" && steps.length > 1) { for (const [k, v] of Object.entries(SKY)) if (path.startsWith(`environment.${v}.`)) return `${k}.${path.slice(13 + v.length)}`; return path.slice(12) }
  if (steps[0] === "layers") return [steps[1], ...steps.slice(steps[2] === "set" ? 3 : 2)].join(".")
  if (steps[0] === "motion" && steps[1] === "rules") return steps.slice(2).join(".")
  // El último de tres números, por su eje: "size.z", "offset.x"
  if (steps.length > 2 && !/^\d+$/.test(steps[steps.length - 2]) && !["points", "stops", "keys", "with"].includes(steps[steps.length - 2])) axis(steps.length - 1)
  if (["modifiers", "light", "camera", "volume", "curve", "pose"].includes(steps[0])) return steps.slice(1).join(".")
  if (steps[0] === "component" || steps[0] === "source") return steps.slice(2).join(".")
  return path
}
