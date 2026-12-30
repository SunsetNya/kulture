// Capas: la misma imagen, repartida en varias que puestas una encima de otra la vuelven a dar. Cada una lleva a los suyos con su luz, sus sombras y sus
// reflejos de siempre, y lo que tapan los de otra capa, cortado; así se retoca el personaje sin tocar el fondo. Van de atrás adelante.

import { type Material, type Obj, type State, descendants, isShown } from "./doc.ts"
import { KultureError, suggest } from "./errors.ts"
import { families } from "./families.ts"
import { shines, unlit } from "./motion.ts"
import { roleOf } from "./seers.ts"

export type LayerDef = {
  readonly name: string
  /** Quién sale: objetos (con lo que cuelga de ellos), "rest", los que no están en otra, y "shadow", la sombra del suelo invisible. */
  readonly show: readonly string[]
  /** Sin nada de lo demás: ni sus sombras ni sus reflejos. */
  readonly alone?: boolean
  /** Todos de este material. */
  readonly material?: string
  /** Solo la luz de estas luces, o de lo que brilla ("environment", el entorno). */
  readonly lights?: readonly string[]
  /** Una versión más, que no se junta con las otras: puede repetir objetos. Lo que no sale en ella no la recorta. */
  readonly apart?: boolean
}
/** Los nombres que no son de ningún objeto. */
export const REST = "rest", SHADOW = "shadow", ENVIRONMENT = "environment"
/** En un render, en vez de una lista: la imagen y, aparte, una versión por cada luz. */
export const LIGHTS = "lights"

const EXAMPLE = { layers: [{ name: "fondo", show: "rest" }, { name: "personaje", show: ["ana"] }] }
const KEYS = ["name", "show", "alone", "material", "lights", "apart"]
const words = (v: unknown, path: string): string[] => {
  const list = typeof v === "string" ? [v] : v
  if (!Array.isArray(list) || !list.length || list.some((x) => typeof x !== "string" || !x)) throw new KultureError("bad_params", `\`${path}\` es un id o una lista de ids.`, { path, received: v, example: EXAMPLE })
  return list
}
const known = (state: State, id: string, path: string): string => {
  if (state.objects.has(id)) return id
  const named = [...state.objects.values()].filter((o) => o.name === id)
  if (named.length === 1) return named[0].id
  throw new KultureError("not_found", `No existe el objeto "${id}".`, { path, hint: `Vale un id, "${REST}" (los que no están en otra capa) o "${SHADOW}" (la sombra del suelo invisible).${suggest(id, [...state.objects.keys()])}` })
}
/** Lee una capa. */
export function readLayer(v: unknown, state: State, path: string): LayerDef {
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new KultureError("bad_params", "Una capa es { name, show }.", { path, received: v, example: EXAMPLE })
  const q = v as Record<string, unknown>, odd = Object.keys(q).find((k) => !KEYS.includes(k)), name = typeof q.name === "string" ? q.name.trim() : ""
  if (odd) throw new KultureError("bad_params", `Una capa no lleva \`${odd}\`.`, { path: `${path}.${odd}`, hint: `Lleva ${KEYS.join(", ")}.${suggest(odd, KEYS)}`, example: EXAMPLE })
  // El nombre acaba en el de los archivos y en el de los canales de un EXR, que se parten por los puntos
  if (!name || /[.\\/:*?"<>|]/.test(name)) throw new KultureError("bad_params", "Una capa necesita un nombre, sin puntos ni barras.", { path: `${path}.name`, received: q.name, example: EXAMPLE })
  for (const k of ["alone", "apart"] as const) if (q[k] !== undefined && typeof q[k] !== "boolean") throw new KultureError("bad_params", `\`${k}\` es true o false.`, { path: `${path}.${k}`, received: q[k] })
  const show = words(q.show ?? REST, `${path}.show`).map((id) => (id === REST || id === SHADOW ? id : known(state, id, `${path}.show`)))
  if (q.material !== undefined && (typeof q.material !== "string" || !state.materials.has(q.material))) throw new KultureError("not_found", `No existe el material ${JSON.stringify(q.material)}.`, { path: `${path}.material`, hint: `Hay: ${[...state.materials.keys()].slice(0, 12).join(", ") || "ninguno"}.` })
  const lights = q.lights === undefined ? undefined : words(q.lights, `${path}.lights`).map((id) => {
    if (id === ENVIRONMENT) return id
    const o = state.objects.get(known(state, id, `${path}.lights`))!
    if ([o, ...descendants(state, o.id)].some((x) => x.light || bright(state, x))) return o.id
    throw new KultureError("bad_params", `"${o.id}" no da luz.`, { path: `${path}.lights`, hint: `Una luz, algo que brille, un grupo con luces o "${ENVIRONMENT}". Hay: ${[...state.objects.values()].filter((x) => x.light).map((x) => x.id).join(", ") || "ninguna"}.` })
  })
  return { name, show, ...(q.alone ? { alone: true } : {}), ...(q.apart ? { apart: true } : {}), ...(q.material !== undefined ? { material: q.material as string } : {}), ...(lights ? { lights } : {}) }
}
/** ¿Da luz sin ser una luz? Un material que brilla, o una llama. */
const bright = (state: State, o: Obj): boolean => (o.kind === "mesh" || o.kind === "particles" ? o.materials.some((id) => { const m = state.materials.get(id); return !!m && shines(m) }) : (o.volume?.glow?.strength ?? 0) > 0)
/** Más versiones que estas no se hacen sin decirlas: cada una es una imagen entera. */
const MOST = 24
/** La imagen y, aparte, lo que pone cada luz, el entorno y lo que brilla: sumadas (en luz) la vuelven a dar, y así se cambia una luz sin volver a trazar. */
export function byLight(state: State): LayerDef[] {
  const shown = [...state.objects.values()].filter((o) => isShown(state, o)), lamps = families(state, shown.filter((o) => o.light && o.light.power > 0).map((o) => ({ o }))).map((g) => g.map(({ o }) => o.id)), glow = new Map<string, string[]>()
  // Lo que brilla, por su material: todas las ventanas encendidas son una luz
  for (const o of shown) if (drawn(o) && bright(state, o)) { const key = o.kind !== "volume" ? o.materials.filter((id) => { const m = state.materials.get(id); return !!m && shines(m) }).join(" y ") : o.id; glow.set(key, [...(glow.get(key) ?? []), o.id]) }
  const sets: [string, string[]][] = [...lamps.map((ids): [string, string[]] => [ids.length > 1 ? ids[0].replace(/[\s_-]*\d+$/, "") || ids[0] : ids[0], ids]), ...[...glow].map(([of, ids]): [string, string[]] => [ids.length > 1 ? of : ids[0], ids]), ...(state.scene.environment.strength > 0 ? [["entorno", [ENVIRONMENT]] as [string, string[]]] : [])]
  if (!sets.length) throw new KultureError("no_effect", "No hay nada que dé luz en la escena.", { path: "layers", hint: "light.create pone una luz; scene.studio, el juego entero." })
  if (sets.length > MOST) throw new KultureError("too_big", `Hay ${sets.length} luces distintas: sería hacer la imagen ${sets.length + 1} veces.`, { path: "layers", hint: "Júntalas en unas pocas versiones, diciendo de quién es la luz de cada una.", example: { layers: [{ name: "entera", show: REST }, { name: "techo", show: REST, lights: [sets[0][0], sets[1][0]], apart: true }] } })
  const used = new Set<string>(), named = (id: string): string => {
    const base = id.replace(/[.\\/:*?"<>|]/g, "-").trim() || "luz"
    let name = base
    for (let n = 2; used.has(name.toLowerCase()); n++) name = `${base} ${n}`
    used.add(name.toLowerCase())
    return name
  }
  return [{ name: named("entera"), show: [REST] }, ...sets.map(([id, lights]) => ({ name: named(id), show: [REST], lights, apart: true }))]
}
/** Lee las que se piden en un render: true, las guardadas; "lights", una por luz; un nombre o varios, esas; o capas nuevas. Devuelve todas las que hay, y cuáles se quieren. */
export function readLayers(v: unknown, state: State): { all: LayerDef[]; wanted: Set<string> } {
  const kept = state.scene.layers ?? [], list = v === true ? [] : Array.isArray(v) ? v : [v]
  if (list.length === 1 && list[0] === LIGHTS && !kept.some((l) => l.name === LIGHTS)) {
    const all = byLight(state)
    return { all, wanted: new Set(all.map((l) => l.name)) }
  }
  if (v === true || list.every((x) => typeof x === "string")) {
    if (!kept.length) throw new KultureError("no_effect", "La escena no tiene capas guardadas.", { path: "layers", hint: "scene.layers las guarda; o dilas aquí mismo.", example: EXAMPLE })
    for (const n of list as string[]) if (!kept.some((l) => l.name === n)) throw new KultureError("not_found", `No hay ninguna capa "${n}".`, { path: "layers", hint: `Hay: ${kept.map((l) => l.name).join(", ")}.${suggest(n, kept.map((l) => l.name))}` })
    return { all: [...kept], wanted: new Set(list.length ? (list as string[]) : kept.map((l) => l.name)) }
  }
  const all = layersOf(list, state)
  return { all, wanted: new Set(all.map((l) => l.name)) }
}
/** Una lista de capas nuevas. */
export function layersOf(list: readonly unknown[], state: State): LayerDef[] {
  const all = list.map((x, i) => readLayer(x, state, `layers[${i}]`)), twice = all.find((l, i) => all.findIndex((m) => m.name.toLowerCase() === l.name.toLowerCase()) !== i)
  if (twice) throw new KultureError("bad_params", `Hay dos capas que se llaman "${twice.name}".`, { path: "layers" })
  return all
}

/** Lo que sale en una imagen por sí mismo. */
const drawn = (o: Obj): boolean => o.kind === "mesh" || o.kind === "particles" || o.kind === "volume"
export type Sorted = { layers: LayerDef[]; /** De cada objeto que se ve, en qué capa sale. */ of: Map<string, number>; /** En cuál va la sombra del suelo invisible, y cuál lleva el fondo. */ shadow: number; back: number; notes: string[] }
/** Lo más cercano a un objeto, él incluido, que está en la lista. */
function nearest(state: State, o: Obj, list: { has(id: string): boolean }): string | null {
  for (let x: Obj | undefined = o, n = 0; x && n < 256; x = x.parent ? state.objects.get(x.parent) : undefined, n++) if (list.has(x.id)) return x.id
  return null
}
/** Reparte los objetos. Lo que nadie nombra va a la capa que pide "rest" o, si no la hay, a una nueva detrás de todas: juntas tienen que dar la imagen. */
export function sortLayers(state: State, defs: readonly LayerDef[]): Sorted {
  const layers = [...defs], of = new Map<string, number>(), notes: string[] = [], claims = new Map<string, number>()
  const one = (what: string): number => {
    const all = layers.filter((l) => !l.apart && l.show.includes(what))
    if (all.length > 1) throw new KultureError("bad_params", `"${all[0].name}" y "${all[1].name}" piden las dos "${what}".`, { path: "layers", hint: "Solo puede ir en una: si no, al juntarlas saldría dos veces. La que no se junte con las demás, con apart: true." })
    return layers.indexOf(all[0])
  }
  // Cada uno, donde diga lo más cercano: el grupo en una capa y una pieza suya en otra
  layers.forEach((l, i) => {
    if (!l.apart) for (const id of l.show) {
      if (id === REST || id === SHADOW || !state.objects.has(id)) continue
      const was = claims.get(id)
      if (was !== undefined && was !== i) throw new KultureError("bad_params", `"${id}" está en la capa "${layers[was].name}" y en "${l.name}".`, { path: `layers[${i}].show`, hint: "Cada objeto, en una: si no, al juntarlas saldría dos veces. Una versión más (de otro material, con otra luz), con apart: true." })
      claims.set(id, i)
    }
  })
  const rest = one(REST), loose: string[] = []
  for (const o of state.objects.values()) {
    if (!drawn(o)) continue
    const own = nearest(state, o, claims)
    if (own !== null) of.set(o.id, claims.get(own)!)
    else if (rest >= 0) of.set(o.id, rest)
    else loose.push(o.id)
  }
  let shadow = one(SHADOW)
  if (loose.length || !layers.some((l) => !l.apart)) {
    let name = "resto"
    for (let n = 2; layers.some((l) => l.name === name); n++) name = `resto ${n}`
    layers.unshift({ name, show: [REST] })
    for (const [k, i] of of) of.set(k, i + 1)
    for (const id of loose) of.set(id, 0)
    if (shadow >= 0) shadow++
    notes.push(`Lo que no está en ninguna capa va en otra, "${name}", detrás de todas: juntas dan la imagen entera.`)
  }
  const back = layers.findIndex((l) => !l.apart)
  return { layers, of, shadow: shadow < 0 ? back : shadow, back, notes }
}

const NOBODY = { camera: false, diffuse: false, reflections: false, glass: false, shadows: false, air: false }
/** La escena como se ve en la capa `k`: los de detrás recortan, los de delante no salen, y todos siguen dándose sombra, luz y reflejo. */
export function inLayer(state: State, { layers, of, shadow, back }: Sorted, k: number): State {
  let materials: Map<string, Material> | null = null
  const own = layers[k], objects = new Map(state.objects), names = new Set(own.show), all = names.has(REST), lights = own.lights && new Set(own.lights)
  /** Lo que brilla y no es de las luces pedidas se queda como está, pero sin dar luz. */
  const dim = (o: Obj): void => {
    if (!bright(state, o)) return
    if (o.volume) return void objects.set(o.id, { ...o, volume: { ...o.volume, glow: null } })
    materials ??= new Map(state.materials)
    const all = materials
    objects.set(o.id, { ...o, materials: o.materials.map((id) => { const m = all.get(id), dark = `${id} sin luz`; if (!m || !shines(m)) return id; if (!all.has(dark)) all.set(dark, unlit(m, dark)); return dark }) })
  }
  for (const o of state.objects.values()) {
    if (o.light && lights && nearest(state, o, lights) === null) objects.set(o.id, { ...o, visibleTo: NOBODY })
    if (!drawn(o)) continue
    const i = own.apart ? (all || nearest(state, o, names) !== null ? k : layers.length) : of.get(o.id)!
    if (i === k) {
      if (own.material && (o.kind === "mesh" || o.kind === "particles")) objects.set(o.id, { ...o, materials: [own.material] })
    } else if (own.alone) objects.set(o.id, { ...o, visibleTo: NOBODY })
    // El humo de otra capa solo sale en la suya
    else if (o.kind === "volume") objects.set(o.id, { ...o, visible: false })
    else if (i < k) objects.set(o.id, { ...o, role: "holdout" })
    // Un hueco lo es en todas
    else if (roleOf(state, o) !== "holdout") objects.set(o.id, { ...o, visibleTo: { ...o.visibleTo, camera: false } })
    if (lights && nearest(state, o, lights) === null) dim(objects.get(o.id)!)
  }
  // El suelo invisible, en todas: las demás lo ven en un reflejo y por un vidrio, y les devuelve luz; pero su sombra sale solo en una. Si algo recoge sombras en
  // su lugar, no está en ninguna
  const { scene } = state, floor = own.apart ? names.has(SHADOW) : k === shadow, none = own.alone || [...state.objects.values()].some((o) => drawn(o) && isShown(state, o) && roleOf(state, o) === "catcher")
  return { ...state, objects, ...(materials ? { materials } : {}), scene: { ...scene, ...(none && !(own.alone && floor) ? { floor: "none" as const } : floor || scene.floor === "none" ? {} : { floor: "elsewhere" as const }), ...(k === back ? {} : { background: "transparent" as const }), ...(lights && !lights.has(ENVIRONMENT) ? { environment: { ...scene.environment, strength: 0 } } : {}) } }
}

/** De quién es cada luz, si las versiones por luces se pueden sacar todas de los mismos caminos: en qué versión va (su puesto en `versions`), y la última, lo que no va en ninguna. */
export type Groups = { /** Qué capas son, por su puesto en `layers`. */ versions: number[]; count: number; of: (id: string) => number }
/** ¿Son una imagen entera y, aparte, versiones suyas que solo cambian qué luces dan? Entonces basta una pasada, apuntando de quién es cada luz. null: hay que hacerlas de una en una. */
export function groupsOf(state: State, { layers }: Sorted): Groups | null {
  const versions = layers.flatMap((l, i) => (l.apart ? [i] : [])), whole = layers.filter((l) => !l.apart), plain = (l: LayerDef): boolean => l.show.length === 1 && l.show[0] === REST && !l.alone && !l.material
  if (!versions.length || versions.length > 62 || whole.length !== 1 || !plain(whole[0]) || whole[0].lights || versions.some((i) => !plain(layers[i]) || !layers[i].lights)) return null
  const sets = versions.map((i) => new Set(layers[i].lights)), of = new Map<string, number>(), own = (at: (s: Set<string>) => boolean): number | null => { const k = sets.flatMap((s, i) => (at(s) ? [i] : [])); return k.length > 1 ? null : (k[0] ?? versions.length) }
  let sun: number | null = null
  for (const o of state.objects.values()) {
    if (!isShown(state, o) || !(o.light || (drawn(o) && bright(state, o)))) continue
    // Una llama no sabe apuntarse por su lado
    if (o.kind === "volume") return null
    const g = own((s) => nearest(state, o, s) !== null)
    if (g === null) return null
    of.set(o.id, g)
    if (o.light?.type === "sun") { if (sun !== null && sun !== g) return null; sun = g }
  }
  const sky = own((s) => s.has(ENVIRONMENT))
  if (sky === null) return null
  of.set(ENVIRONMENT, sky)
  return { versions, count: versions.length + 1, of: (id) => of.get(id) ?? versions.length }
}

/** Las capas cuando un objeto cambia de nombre (`to`) o se borra (null). La que se queda sin nadie, se va. */
export function layersAfter(layers: readonly LayerDef[], id: string, to: string | null): readonly LayerDef[] {
  const has = (l: LayerDef): boolean => l.show.includes(id) || !!l.lights?.includes(id)
  if (!layers.some(has)) return layers
  const swap = (list: readonly string[]): string[] => list.flatMap((x) => (x !== id ? [x] : to === null ? [] : [to]))
  return layers.flatMap((l) => { if (!has(l)) return [l]; const show = swap(l.show), lights = l.lights && swap(l.lights); return show.length ? [{ ...l, show, ...(lights ? { lights } : {}) }] : [] })
}
