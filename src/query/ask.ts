// Consultas: lo que una IA necesita saber de la escena sin tener que mirarla. Respuestas cortas y en números.

import { aspectOf, eyeOf } from "../core/eye.ts"
import { describeSeers, onCamera } from "../core/seers.ts"
import { type Mat4, type Vec3, v3, m4, rv, r3, sig, boxValid, boxCenter, boxSize, emptyBox, boxGrow, type Box, fine } from "../math/vec.ts"
import { askReference } from "../ref/ruler.ts"
import { askRig, askSkin } from "./rig.ts"
import { againstEdges } from "../mesh/sides.ts"
import { pixel, seen } from "./sight.ts"
import { bondsOf } from "./bonds.ts"
import { describeCurve, stepOf } from "./curve.ts"
import { PolyMesh, foldedFace } from "../mesh/mesh.ts"
import { POINT_FORMS, type PointSel, selectPoints } from "../mesh/points.ts"
import { selectFaces, selectEdges, describeRegions, describeSelection, type FaceSel, type EdgeSel } from "../mesh/select.ts"
import { type FaceMask, countMask } from "../mesh/edit.ts"
import { type State, type Obj, Document, getObject, getMeshObject, idOf, worldBox, worldMatrix, evaluatedMesh, gazing, restMesh, isShown, sceneBox, children, descendants, worldCurve } from "../core/doc.ts"
import { derived } from "../core/attic.ts"
import { describeComponent, siblings } from "../core/component.ts"
import { addedRegions, describeModifiers, selecting } from "../core/live.ts"
import { type Spec, S, mapNames, validate } from "../core/schema.ts"
import { summarize, summarizeAll } from "../core/ops.ts"
import { collectionsOf } from "../core/collections.ts"
import { MANY, expandIds, families, idRanges, whichOf } from "../core/families.ts"
import { KultureError, suggest } from "../core/errors.ts"
import { outside } from "../core/outside.ts"
import { anchorPoint } from "../core/anchor.ts"
import { Solids, mayOverlap } from "../mesh/boolean.ts"
import { textureSummary, isTextured } from "../tex/prepare.ts"
import { EXTRA_KEYS } from "../tex/types.ts"
import { irradianceOnAxis, LEVEL_IRRADIANCE } from "../core/scene.ts"
import { holding, stateAtTime } from "../core/time.ts"
import { animatable } from "../ops/animate.ts"
import { withMoments } from "../core/marks.ts"
import { askCurves } from "./curves.ts"
import { lazily } from "../core/lazy.ts"

const motesLater = lazily(import.meta.url)<typeof import("../motes/motes.ts")>("../motes/motes.ts")
const track = lazily(import.meta.url)<typeof import("../sound/track.ts")>("../sound/track.ts")
const report = lazily(import.meta.url)<typeof import("../ref/report.ts")>("../ref/report.ts")
const critiqueLater = lazily(import.meta.url)<typeof import("./critique.ts")>("./critique.ts")
const motionLater = lazily(import.meta.url)<typeof import("./motion.ts")>("./motion.ts")
const contact = lazily(import.meta.url)<typeof import("./contact.ts")>("./contact.ts")
const graft = lazily(import.meta.url)<typeof import("../mesh/graft.ts")>("../mesh/graft.ts")
const tangle = lazily(import.meta.url)<typeof import("../mesh/tangle.ts")>("../mesh/tangle.ts")
const sky = lazily(import.meta.url)<typeof import("../render/sky.ts")>("../render/sky.ts")

/** Metros con décimas de milímetro: los huecos pequeños son justo los que importan. */
/** Metros cúbicos a centímetros cúbicos, con dos decimales. */
const cm3 = (v: number) => Math.round(v * 1e8) / 100

/** La malla que se ve, a su tamaño de verdad: si el objeto está escalado, escalada. */
function sized(m: PolyMesh, w: Mat4): PolyMesh {
  const plain = [0, 4, 8].every((k) => Math.abs(Math.hypot(w[k], w[k + 1], w[k + 2]) - 1) < 1e-9) && Math.abs(Math.abs(m4.det3(w)) - 1) < 1e-9
  return plain ? m : m.transformed(w)
}
type Health = ReturnType<typeof meshHealth>
const healthCache = derived<PolyMesh, { key: string; health: Health; deep: boolean }>()
/** `deep`: también si se atraviesa a sí misma. En una malla grande cuesta más que todo lo demás: donde no se ha pedido la salud, solo en las pequeñas. */
function healthOf(state: State, o: Obj, deep: boolean): Health {
  const m = evaluatedMesh(o), w = worldMatrix(state, o), key = [0, 1, 2, 4, 5, 6, 8, 9, 10].map((k) => w[k]).join()
  // Las copias comparten la revisión: se hace sin contar dónde está cada una
  const turn = [...w.slice(0, 12), 0, 0, 0, 1] as Mat4, real = sized(m, turn)
  let hit = healthCache.get(m)
  if (hit?.key !== key || (deep && !hit.deep)) {
    healthCache.set(m, (hit = { key, deep: deep || m.nf <= SMALL, health: meshHealth(real, deep || m.nf <= SMALL) }))
  }
  const { problems, crossings, doubled, ...rest } = hit!.health
  // Los sitios, donde quedan en el mundo
  const back = real === m ? w : m4.translation([w[12], w[13], w[14]])
  // Las órdenes mesh.* tocan la malla de debajo de los modificadores: lo que ponen ellos no lo encuentran
  const live = problems?.some((p) => p.includes("mesh.")) && o.mesh !== m && o.modifiers.length ? [`"${o.id}" tiene modificadores vivos (${o.modifiers.map((x) => x.type).join(", ")}): si esto lo ponen ellos, aplícalos con modifier.apply antes de arreglarlo con mesh.*`] : []
  return { ...rest, ...(crossings ? { crossings: { ...crossings, at: crossings.at.map((p) => rv(m4.point(back, p))) } } : {}), ...(doubled ? { doubled: { ...doubled, at: rv(m4.point(back, doubled.at)) } } : {}), ...(problems ? { problems: [...problems, ...live] } : {}) }
}
const SMALL = 20_000

/** Estado de salud de una malla: lo que suele romper un modelo. `deep`: también si se atraviesa a sí misma. */
export function meshHealth(m: PolyMesh, deep = true) {
  let open = 0, nonManifold = 0
  for (const n of m.edges().flat().many) {
    if (n === 1) open++
    else if (n > 2) nonManifold++
  }
  let tris = 0, quads = 0, ngons = 0, degenerate = 0, crossed = 0
  for (let f = 0; f < m.nf; f++) {
    const n = m.faceSize(f)
    if (n === 3) tris++
    else if (n === 4) quads++
    else ngons++
    const area = m.faceArea(f)
    if (n > 3 && foldedFace(m, f, area)) crossed++
    else if (area < 1e-12) degenerate++
  }
  const closed = open === 0 && nonManifold === 0 && m.nf > 0
  let volume = closed ? m.volume() : null
  const problems: string[] = []
  /** Cuántos de ellos no se ven en una imagen. */
  let harmless = 0
  if (nonManifold) problems.push(`${nonManifold} aristas compartidas por más de dos caras (geometría no válida para imprimir ni para booleanas)`)
  if (degenerate) problems.push(`${degenerate} caras sin área`)
  if (crossed) problems.push(`${crossed} caras cruzadas o dobladas sobre sí mismas (se ven mal y estropean biseles y booleanas)`)
  const against = againstEdges(m)
  if (against) problems.push(`en ${against} aristas, una cara mira al revés que su vecina (mesh.repair las pone de acuerdo)`)
  if (volume !== null && volume < 0 && !against) problems.push("las normales miran hacia dentro (arréglalo con mesh.flip)")
  // Lo que está bien arista a arista y cara a cara, y aun así se atraviesa
  const t = deep ? tangle().tangleOf(m) : null
  let crossings: { between: "pieces" | "itself" | "both"; sites: number; length: number; faces: number; at: Vec3[]; pieces?: number; sharedVolume?: number } | undefined
  if (t?.pairs) {
    const own = t.spots.filter((s) => s.pieces[0] === s.pieces[1]), apart = t.spots.length - own.length, met = new Set(t.spots.flatMap((s) => (s.pieces[0] === s.pieces[1] ? [] : s.pieces))), many = t.capped ? "más de " : ""
    crossings = { between: own.length ? (apart ? "both" : "itself") : "pieces", sites: t.spots.length, length: sig(t.length), faces: t.faces.size, at: t.spots.slice(0, 6).map((s) => v3.lerp(s.min, s.max, 0.5)), ...(met.size ? { pieces: met.size } : {}) }
    if (apart) {
      const whole = volume === null ? null : graft().volumeOnce(m)
      if (whole !== null && volume !== null) { const twice = Math.abs(volume) - whole; if (twice > 1e-9 * whole) crossings.sharedVolume = sig(twice); volume = whole }
      harmless++
      problems.push(`${met.size} piezas sueltas se atraviesan entre sí en ${many}${apart} sitio${apart > 1 ? "s" : ""}${crossings.sharedVolume ? "; el volumen ya va sin contar dos veces lo que comparten" : ""} (para verse da igual; para imprimir, vaciar o biselar, ${open ? "ciérralas antes (mesh.solidify, mesh.fill) y " : ""}fúndelas con mesh.repair { fuse: true })`)
    }
    if (own.length) problems.push(`la superficie se atraviesa a sí misma en ${many}${own.length} sitio${own.length > 1 ? "s" : ""}, a lo largo de ${sig(own.reduce((s, x) => s + x.length, 0))} m (sepárala ahí con mesh.transform { points: { near }, soft } o sculpt.grab, o rehazla con mesh.remesh, que funde lo que se cruza)`)
  }
  // Encajadas con las paredes a ras, o una entera dentro de otra: no se cruzan en ninguna línea, y aun así ocupan el mismo sitio
  const twice = t?.doubled
  if (twice) problems.push(`${twice.faces.size} caras están pegadas unas encima de otras: hay ${sig(twice.area)} m² de superficie dos veces en el mismo sitio, y se ven a rayas (mesh.repair las quita)`)
  if (t && !t.pairs && volume !== null && volume > 0 && m.nf <= 60_000 && mayOverlap(m)) {
    const whole = graft().volumeOnce(m)
    if (whole !== null && volume - whole > 1e-6 * whole) {
      crossings = { between: "pieces", sites: 0, length: 0, faces: 0, at: [], sharedVolume: sig(volume - whole) }
      harmless++
      problems.push(`hay piezas sueltas que ocupan el mismo sitio (una dentro de otra, o encajadas a ras): el volumen ya va sin contarlo dos veces; para imprimir o biselar, fúndelas con mesh.repair { fuse: true }`)
      volume = whole
    }
  }
  return {
    verts: m.nv,
    faces: m.nf,
    tris,
    quads,
    ngons,
    closed,
    openEdges: open,
    nonManifoldEdges: nonManifold,
    degenerateFaces: degenerate,
    ...(crossed ? { crossedFaces: crossed } : {}),
    ...(crossings ? { crossings } : {}),
    ...(twice ? { doubled: { faces: twice.faces.size, area: sig(twice.area), at: twice.at } } : {}),
    // Lo que no se ha mirado se dice: que falte `crossings` no puede leerse como que no hay
    ...(!deep ? { unchecked: 'si la malla se atraviesa (es grande): pregúntalo con ask { what: "health", object }' } : t && !t.pairs && m.nf > 60_000 && volume !== null && volume > 0 && mayOverlap(m) ? { unchecked: "si hay una pieza entera dentro de otra (más de 60 000 caras); cruces no tiene" } : {}),
    ...(volume !== null ? { volume: sig(Math.abs(volume)) } : {}),
    area: sig(m.area()),
    ok: problems.length === 0,
    // Piezas unidas que se cruzan: el aviso es para imprimir o biselar. Que nadie se ponga a arreglar una cuchara que en la imagen está bien
    ...(problems.length && problems.length === harmless ? { looks: "bien: en la imagen no se nota, no hace falta arreglarlo para un render" } : {}),
    ...(problems.length ? { problems } : {}),
  }
}

function resolvePoint(state: State, ref: unknown, path: string): { point: Vec3; box: Box | null; label: string } {
  if (Array.isArray(ref) && ref.length === 3 && ref.every((n) => typeof n === "number")) return { point: ref as Vec3, box: null, label: JSON.stringify(ref) }
  if (typeof ref === "string") {
    const o = getObject(state, ref)
    const box = worldBox(state, o)
    return { point: boxValid(box) ? boxCenter(box) : m4.point(worldMatrix(state, o), [0, 0, 0]), box: boxValid(box) ? box : null, label: o.id }
  }
  if (ref && typeof ref === "object" && typeof (ref as any).object === "string") {
    const o = getObject(state, (ref as any).object)
    const box = worldBox(state, o)
    if (!boxValid(box)) throw new KultureError("bad_params", `"${o.id}" no tiene geometría para tomar un ancla.`, { path })
    return { point: anchorPoint(box, (ref as any).anchor ?? "center"), box, label: `${o.id}:${(ref as any).anchor ?? "center"}` }
  }
  throw new KultureError("bad_params", `"${path}" debe ser un id de objeto, { object, anchor } o un punto [x, y, z].`, { path, received: ref })
}

type Pair = { a: string; b: string; state: string; volumeCm3?: number; gap?: number; zone?: unknown; at?: unknown }
/** De cuánto a cuánto. */
const range = (list: number[]): { min: number; max: number } => ({ min: Math.min(...list), max: Math.max(...list) })

/** Los contactos, con los de las copias juntos: trescientas piedras hundidas en el suelo son una línea, con cuánto la que menos y la que más. */
function contactLines(state: State, objs: Obj[], pairs: Pair[]): Record<string, unknown> {
  const group = new Map<string, number>(), all = families(state, objs.map((o) => ({ o }))).map((g) => g.map((x) => x.o.id))
  all.forEach((g, i) => g.forEach((id) => group.set(id, i)))
  const sets = new Map<string, Pair[]>()
  for (const p of pairs) {
    const key = `${group.get(p.a)}|${group.get(p.b)}|${p.state}`, list = sets.get(key)
    if (list) list.push(p)
    else sets.set(key, [p])
  }
  const lines: Record<string, unknown>[] = []
  for (const list of sets.values()) {
    if (list.length < MANY) lines.push(...list)
    else {
      const deepest = list.reduce((m, p) => ((p.volumeCm3 ?? p.gap ?? 0) > (m.volumeCm3 ?? m.gap ?? 0) ? p : m)), side = (k: "a" | "b") => whichOf(new Set(list.map((p) => p[k])), all[group.get(list[0][k])!])
      const gaps = list.map((p) => p.gap ?? 0)
      lines.push({ a: side("a"), b: side("b"), state: list[0].state, pairs: list.length, ...(deepest.volumeCm3 !== undefined ? { volumeCm3: range(list.map((p) => p.volumeCm3!)), most: { a: deepest.a, b: deepest.b } } : gaps.some(Boolean) ? { gap: range(gaps) } : {}) })
    }
  }
  return { pairs: lines.slice(0, 120), ...(lines.length > 120 ? { morePairs: lines.length - 120 } : {}) }
}

/** Las colecciones que se han hecho a propósito o que tienen algo dentro y nombre propio, no las señales que pone el motor. */
const madeOnes = (state: State): [string, { objects: string[]; off: boolean }][] => { const made = state.scene.collections ?? {}; return [...collectionsOf(state)].filter(([k]) => k in made) }
const ref = { object: S.ref("El objeto.", { optional: true }), id: S.ref("Lo mismo que `object`.", { optional: true }) }
const bones = S.words("Solo estos huesos.", { optional: true })
const photo = { id: S.ref("La cámara de la foto. Si solo hay una, sobra.", { optional: true }), camera: S.ref("Lo mismo que `id`.", { optional: true }) }
/** Con lo que se mueve: preguntar por la escena tal como está en ese segundo. */
const time = { time: S.num("Cómo está la escena en ese segundo de la animación, y no como punto de partida.", { optional: true, min: 0 }) }
const lens = { id: S.ref("Cámara por la que se mira. Por defecto, la activa.", { optional: true }), camera: S.ref("Lo mismo que `id`.", { optional: true }) }
const shape = S.any('La proporción de la imagen, si no es la de la escena: la que se le dio a render, "1:1".', { optional: true })
/** Lo que admite cada consulta. */
const PARAMS: Record<string, Record<string, Spec>> = {
  scene: { ...time, each: S.bool("Una línea por objeto, también de lo que está copiado muchas veces.", { optional: true }), only: S.refs('Solo estos: un grupo con lo que lleva, "silla.*" o una colección, "#muebles".', { optional: true }) },
  collections: {},
  object: { ...ref, ...time },
  component: ref,
  curve: { ...ref, ...time, at: S.any("A cuántos metros del principio: un número o una lista. Uno negativo cuenta desde el final.", { optional: true }), count: S.int("En vez de `at`: tantos sitios repartidos por igual, con los dos extremos.", { optional: true, min: 1, max: 200 }) },
  measure: { ...time, a: S.any("Un objeto, { object, anchor } o un punto [x, y, z].", { optional: true }), b: S.any("Lo mismo.", { optional: true }), ...ref },
  select: { ...ref, faces: S.faces("Selección de caras."), edges: S.edges("Selección de aristas."), points: S.points("Selección de puntos.") },
  health: { object: S.refs("Una malla, un grupo o varios.", { optional: true }), id: S.refs("Lo mismo que `object`.", { optional: true }) },
  contacts: { ...ref, ...time, tolerance: S.num("A cuántos metros se considera que dos cosas se tocan.", { optional: true, min: 0 }) },
  materials: { ...time, id: S.mat("Un material.", { optional: true }), material: S.mat("Lo mismo que `id`.", { optional: true }) },
  texture: { ...ref, samples: S.num("Cuántos puntos se miran.", { optional: true }) },
  lights: time,
  animatable: { id: S.str('Un objeto, o "scene": la escena.', { optional: true }), material: S.mat("O un material.", { optional: true }) },
  curves: { id: S.any('De qué objeto, o varios; "scene", la escena. Sin decirlo, de todo lo que se mueve.', { optional: true, names: "object" }), material: S.mat("O de qué material.", { optional: true }), values: S.words("Solo estos valores, por su nombre: \"position\", \"bevel.width\".", { optional: true }), from: S.num("Desde qué segundo.", { optional: true, min: 0 }), to: S.num("Hasta qué segundo.", { optional: true, min: 0 }), count: S.int("En cuántos instantes se dice lo que vale (9).", { optional: true, min: 0, max: 200 }) },
  motion: { ...ref, from: S.num("Desde qué segundo se mira.", { optional: true, min: 0 }), to: S.num("Hasta qué segundo.", { optional: true, min: 0 }), camera: S.ref("Cámara para saber qué se sale de la imagen. Por defecto, la activa.", { optional: true }) },
  rig: { ...ref, ...time, rig: S.ref("Lo mismo que `id`.", { optional: true }), bones },
  skin: { ...ref, bones },
  history: { last: S.int("Cuántas entradas.", { optional: true, min: 1 }) },
  reference: { ...photo, at: S.any("Puntos de la foto, [[x, y], …], de 0 a 1 o en píxeles: de qué color son y dónde caen en la escena. Con dos, también lo que hay entre ellos.", { optional: true }), rows: S.int("El ancho del sujeto a tantas alturas.", { optional: true, min: 1, max: 60 }) },
  compare: photo,
  sound: { id: S.str("Uno: lo que oiría una persona (grave o agudo, si canta, si suena a tarro) y qué lo delata.", { optional: true }), from: S.num("Desde qué segundo.", { optional: true, min: 0 }), to: S.num("Hasta qué segundo.", { optional: true, min: 0 }) },
  critique: { ...time, ...lens },
  pixel: { ...time, ...lens, at: S.any("El punto de la imagen, [x, y], o una lista: de 0 a 1 desde arriba a la izquierda, o en píxeles si dices `width`."), width: S.num("De cuántos píxeles de ancho es la imagen en la que has mirado.", { optional: true, min: 1 }), aspect: shape },
  seen: { ...time, ...lens, aspect: shape },
}
const WHATS = Object.keys(PARAMS)
const EXAMPLES: Record<string, Record<string, unknown>> = { animatable: { id: "caja" }, curves: { id: "pelota", values: ["position"] }, object: { id: "torso" }, component: { id: "silla" }, curve: { id: "via", at: [0, 2.5] }, measure: { a: "taza", b: "mesa" }, select: { object: "torso", faces: "top" }, contacts: { object: "taza" }, texture: { object: "torso" }, skin: { object: "torso" }, reference: { at: [[0.4, 0.2], [0.6, 0.2]] }, compare: {}, pixel: { at: [0.5, 0.4] } }

/** Todo lo que se le puede animar a algo, con su nombre y lo que vale. */
function askAnimatable(state: State, q: Record<string, any>): Record<string, unknown> {
  if ((q.id === undefined) === (q.material === undefined)) throw new KultureError("bad_params", 'Di de qué: `id` (un objeto, o "scene") o `material`.', { path: "id", example: { what: "animatable", id: "scene" } })
  const scene = q.id === "scene" && !state.objects.has("scene"), all = animatable(state, q.material !== undefined ? { of: "material", id: state.materials.has(q.material) ? q.material : missing(q.material, [...state.materials.keys()], "material") } : scene ? { of: "scene", id: "" } : { of: "object", id: getObject(state, q.id).id })
  return { ...(scene ? { scene: true } : q.material !== undefined ? { material: q.material } : { id: getObject(state, q.id).id }), values: Object.fromEntries(all.map((x) => [x.name, Array.isArray(x.value) ? x.value.map((v) => (typeof v === "number" ? r3(v) : v)) : typeof x.value === "number" ? Number(x.value.toPrecision(5)) : x.value])), note: "Se animan por ese nombre: anim.tween { target, set: { nombre: valor }, start, end }, o anim.keys. Y de una cuenta: anim.drive { target, set: { nombre: \"…\" } }." }
}
const missing = (id: string, all: string[], path: string): never => { throw new KultureError("not_found", `No existe el material "${id}".`, { path, hint: `Materiales: ${all.join(", ")}.${suggest(id, all)}` }) }

/** El objeto por el que se pregunta, por `object` o por `id`. */
function asked(state: State, q: Record<string, any>): string {
  const id = q.object ?? q.id, ids = [...state.objects.keys()]
  if (id === undefined) throw new KultureError("bad_params", "Falta `object`: por qué objeto preguntas.", { path: "object", hint: `Objetos de la escena: ${ids.slice(0, 40).join(", ") || "(vacía)"}.`, example: { what: q.what, ...(EXAMPLES[q.what] ?? {}), object: ids[0] ?? "torso" } })
  return id
}

/** Una lista larga, en corto: las primeras y cuántas más. */
function aFew(ids: string[]): { ids: string[]; more?: number } {
  const all = idRanges(ids)
  return all.length > 6 ? { ids: all.slice(0, 5), more: all.length - 5 } : { ids: all }
}

/** La cámara por la que se critica: la que se dice, la activa o la única que hay. */
function lookingThrough(state: State, id: string | undefined, what = "critique"): Obj {
  const all = [...state.objects.values()].filter((o) => o.kind === "camera"), o = id === undefined ? state.objects.get(state.scene.camera ?? "") ?? (all.length === 1 ? all[0] : undefined) : state.objects.get(id)
  if (o?.kind === "camera") return o
  throw new KultureError("not_found", o ? `"${o.id}" no es una cámara.` : id === undefined ? "Eso se pregunta de una imagen: hace falta una cámara." : `No existe la cámara "${id}".`, {
    path: "id", hint: all.length ? `Cámaras: ${all.map((x) => x.id).join(", ")}.` : "camera.frame pone una que encuadra lo que hay.", example: all.length ? { what, ...(EXAMPLES[what] ?? {}), id: all[0].id } : { op: "camera.frame", name: "ojo" },
  })
}

/** `compare`: cómo se compara con la foto de una cámara, si quien pregunta recuerda la nota de la vez anterior. */
export const ask = (doc: Document, q: Record<string, any>, compare?: (camera: Obj) => Record<string, unknown>): Record<string, unknown> => gazing(doc.state, () => told(doc, q, compare))
/** Cómo está repartida la imagen: las capas guardadas, y lo que no ve todo el mundo, solo recoge sombras o deja un hueco. Nada, si todo es como siempre. */
function parted(state: State): Record<string, unknown> {
  const all = [...state.objects.values()], few = <T>(list: readonly T[], most: number, rest: (n: number) => unknown): unknown[] => (list.length > most ? [...list.slice(0, most), rest(list.length - most)] : [...list])
  const odd = all.some((o) => o.visibleTo || o.role) ? all.filter((o) => (o.kind === "mesh" || o.kind === "volume" || o.kind === "light") && isShown(state, o)).flatMap((o) => { const d = describeSeers(state, o); return Object.keys(d).length ? [{ id: o.id, ...d }] : [] }) : []
  return { ...(state.scene.layers ? { layers: state.scene.layers.map((l) => ({ ...l, show: few(l.show, 12, (n) => `y ${n} más`) })) } : {}), ...(odd.length ? { seenBy: few(odd, 40, (more) => ({ more })) } : {}) }
}
function told(doc: Document, q: Record<string, any>, compare?: (camera: Obj) => Record<string, unknown>): Record<string, unknown> {
  let state = doc.state
  const what = q?.what
  if (typeof what !== "string" || !WHATS.includes(what))
    throw new KultureError("bad_params", `\`what\` debe ser una de: ${WHATS.join(", ")}.`, {
      path: "what",
      received: what,
      hint: typeof what === "string" ? suggest(what, WHATS).trim() : undefined,
      example: { what: "object", id: "torso" },
    })

  const { what: _w, ...rest } = q
  try {
    q = { what, ...(mapNames(validate(withMoments(rest, PARAMS[what], state.scene.marks), PARAMS[what]), { type: "object", props: PARAMS[what] }, (name, kind) => idOf(kind === "object" ? state.objects : state.materials, name), (name) => expandIds(name, state.objects)) as Record<string, unknown>) }
  } catch (e) {
    if (e instanceof KultureError) e.details.example ??= { what, ...(EXAMPLES[what] ?? {}) }
    throw e
  }
  if (q.time !== undefined) state = stateAtTime(state, motionLater().timeOf(state, q.time))
  if (what === "motion") return holding(state, () => motionLater().askMotion(state, q))
  if (what === "curves") return askCurves(state, { ...q, ...(q.id === undefined ? {} : { id: [q.id].flat() }) })
  if (what === "animatable") return askAnimatable(state, q)
  if (what === "sound") {
    const { camera } = state.scene
    return track().askSound(state, q, camera ? (t) => { const s = stateAtTime(state, t), o = s.objects.get(camera); return o?.camera ? eyeOf(s, o, aspectOf(s, o)) : null } : undefined)
  }
  if (what === "rig") return askRig(state, q)
  if (what === "reference") return askReference(state, report().photoCamera(state, q.id ?? q.camera, "id"), q)
  if (what === "compare") {
    const one = compare ?? ((camera: Obj) => report().compareTo(state, camera).info), all = report().withPhoto(state)
    if ((q.id ?? q.camera) !== undefined || all.length < 2) return one(report().photoCamera(state, q.id ?? q.camera, "id"))
    return { photos: all.map(one) }
  }
  if (what === "critique") return critiqueLater().critique(onCamera(state).state, lookingThrough(state, q.id ?? q.camera))
  if (what === "pixel") return pixel(onCamera(state).state, lookingThrough(state, q.id ?? q.camera, what), q.at, q.width, q.aspect)
  if (what === "seen") {
    const shown = onCamera(state)
    return { ...seen(shown.state, lookingThrough(state, q.id ?? q.camera, what), q.aspect), ...(shown.unseen.length ? { hiddenFromCamera: idRanges(shown.unseen) } : {}) }
  }
  if (what === "skin") return askSkin(state, { ...q, object: asked(state, q) })

  if (what === "scene") {
    outside()
    const chosen = q.only === undefined ? null : new Set(([q.only].flat() as string[]).flatMap((id) => [getObject(state, id).id, ...descendants(state, getObject(state, id).id).map((d) => d.id)]))
    const objs = [...state.objects.values()].filter((o) => !chosen || chosen.has(o.id)), sets = chosen ? [] : madeOnes(state)
    const box = sceneBox(state, chosen ? [...chosen] : undefined)
    return {
      document: doc.name,
      conventions: "metros; Z arriba; -Y es el frente; +X es la derecha de la vista frontal (la izquierda del personaje)",
      objects: q.each ? objs.map((o) => summarize(state, o)) : summarizeAll(state, objs).objects,
      ...(boxValid(box) ? { bounds: { min: rv(box.min), max: rv(box.max), size: rv(boxSize(box)) } } : {}),
      materials: chosen ? [...new Set(objs.flatMap((o) => o.materials))] : [...state.materials.keys()],
      ...(sets.length ? { collections: Object.fromEntries(sets.map(([k, c]) => [k, `${c.objects.length}${c.off ? ", apagada" : ""}`])) } : {}),
      ...(state.scene.library ? { library: Object.keys(state.scene.library) } : {}),
      ...parted(state),
      totals: {
        objects: objs.length,
        faces: objs.reduce((a, o) => a + (o.mesh ? restMesh(o).nf : 0), 0),
      },
      history: { seq: doc.history[doc.cursor].seq, canUndo: doc.canUndo(), canRedo: doc.canRedo() },
    }
  }

  if (what === "collections") {
    const all = [...collectionsOf(state)].sort(([a], [b]) => a.localeCompare(b)), loose = [...state.objects.values()].filter((o) => !o.tags.length && !o.parent)
    return {
      collections: Object.fromEntries(all.map(([k, c]) => [k, { objects: c.objects.length, ids: idRanges(c.objects).slice(0, 30), ...(c.off ? { off: true } : {}), ...(c.unshot ? { render: false } : {}), ...(c.color ? { color: c.color } : {}) }])),
      ...(state.scene.only?.length ? { only: state.scene.only } : {}), ...(loose.length ? { loose: idRanges(loose.map((o) => o.id)).slice(0, 30) } : {}),
      use: 'Se eligen en cualquier orden: target: "#muebles", "#muebles & #madera", "#muebles & !#viejo". object.collect las hace, las enciende y las apaga.',
    }
  }

  if (what === "object") {
    const o = getObject(state, asked(state, q))
    const base: Record<string, unknown> = {
      ...summarize(state, o),
      ...describeSeers(state, o),
      transform: { position: rv(o.t), rotation: rv(o.r), scale: rv(o.s) },
      children: idRanges(children(state, o.id).map((c) => c.id)),
      by: o.by,
    }
    if (o.kind === "mesh" && o.mesh) {
      const m = o.mesh
      const lb = m.bbox()
      const regions: Record<string, unknown> = {}
      const names = Object.keys(m.regionCounts())
      const describe = (mesh: PolyMesh, name: string) => {
        const d = describeRegions(mesh).get(name) ?? describeSelection(mesh, selectFaces(mesh, { region: name }))
        return { faces: d.count, normal: rv(d.normal), min: rv(d.min), max: rv(d.max) }
      }
      for (const name of names.slice(0, 60)) regions[name] = describe(m, name)
      // Las que hacen los modificadores (las paredes de un corte vivo) se ven, pero no se pueden elegir para editar
      const added = [...addedRegions(o).keys()].slice(0, 40), seen = added.length ? restMesh(o) : m
      Object.assign(base, {
        local: { min: rv(lb.min), max: rv(lb.max) },
        baseMesh: { verts: m.nv, faces: m.nf },
        regions,
        ...(names.length > 60 ? { moreRegions: names.length - 60 } : {}),
        ...(added.length ? { modifierRegions: Object.fromEntries(added.map((name) => [name, describe(seen, name)])) } : {}),
        ...(o.clay ? { clay: { resolution: o.clay.resolution, blend: o.clay.blend, mirror: o.clay.mirror === null ? null : "xyz"[o.clay.mirror], parts: o.clay.parts } } : {}),
        materials: o.materials.length ? o.materials : ["default"],
        ...(o.source ? { made: { op: o.source.op, ...o.source.params, ...(o.source.edited ? { edited: "se ha editado a mano después" } : {}) } } : {}),
        modifiers: describeModifiers(o),
        smooth: o.smooth,
        health: healthOf(state, o, false),
      })
    }
    if (o.kind === "particles" && o.flow && "motes" in o.flow) Object.assign(base, { emitter: motesLater().emitterOf(o.flow.motes), materials: o.materials })
    if (o.curve) Object.assign(base, { curve: describeCurve(state, o) })
    // Qué hace en el tiempo y de quién depende, con los nombres con los que se cambia
    if (o.motion) Object.assign(base, { motion: { ...(o.motion.moves?.length ? { moves: motionLater().movesOf(o) } : {}), ...(o.motion.clips ? { clips: Object.keys(o.motion.clips) } : {}), ...bondsOf(o) } })
    if (o.component) Object.assign(base, { component: describeComponent(state, o), args: undefined, pieces: undefined })
    return base
  }

  if (what === "component") {
    const o = getObject(state, asked(state, q))
    if (!o.component) throw new KultureError("wrong_kind", `"${o.id}" no es un componente.`, { path: "id", hint: `Componentes: ${[...state.objects.values()].filter((x) => x.component).map((x) => x.id).slice(0, 40).join(", ") || "(ninguno; se hacen con component.create)"}.` })
    return { id: o.id, ...describeComponent(state, o), copies: siblings(state, o.component.recipe).map((x) => x.id), script: o.component.recipe.script }
  }

  if (what === "curve") {
    const o = getObject(state, asked(state, q)), w = worldCurve(state, o), given = q.at === undefined ? [] : Array.isArray(q.at) ? q.at : [q.at]
    if (q.at !== undefined && (q.count !== undefined || !given.length || given.length > 200 || !given.every((s: unknown) => typeof s === "number" && Number.isFinite(s))))
      throw new KultureError("bad_params", q.count !== undefined ? "`at` y `count`, uno de los dos." : "`at` es a cuántos metros del principio: un número o una lista de hasta 200.", { path: "at", received: q.at, example: { what, id: o.id, at: [0, r3(w.length / 2)] } })
    const n = q.count ?? 0, spots = n ? Array.from({ length: n }, (_, i) => (w.length * i) / (w.closed ? n : Math.max(1, n - 1))) : given.map((s: number) => (s < 0 && !w.closed ? w.length + s : s))
    return { id: o.id, ...describeCurve(state, o), ...(spots.length ? { steps: spots.map((s) => stepOf(w, s)), note: "rotate.x pone un objeto con su X hacia delante; rotate.front, con su frente (−Y)." } : {}) }
  }

  if (what === "measure") {
    // Con una sola cosa, sus medidas
    const one = q.b === undefined ? (q.a ?? q.object ?? q.id) : undefined
    if (typeof one === "string") {
      const o = getObject(state, one), box = worldBox(state, o)
      if (!boxValid(box)) throw new KultureError("bad_params", `"${o.id}" no tiene geometría que medir.`, { path: "object" })
      return { id: o.id, size: rv(boxSize(box)), center: rv(boxCenter(box)), min: rv(box.min), max: rv(box.max) }
    }
    const a = resolvePoint(state, q.a, "a"), b = resolvePoint(state, q.b, "b")
    const out: Record<string, unknown> = { from: a.label, to: b.label, distance: r3(v3.dist(a.point, b.point)), delta: rv(v3.sub(b.point, a.point)) }
    if (a.box && b.box) {
      // Separación entre cajas por eje: positiva = hueco, negativa = se solapan esa cantidad
      const gap: Vec3 = [0, 0, 0]
      for (let k = 0; k < 3; k++) gap[k] = Math.max(a.box.min[k] - b.box.max[k], b.box.min[k] - a.box.max[k])
      const overlapping = gap.every((g) => g < 0)
      out.boxGap = rv(gap)
      out.boxes = overlapping ? "se solapan" : gap.some((g) => Math.abs(g) < 1e-6) && gap.every((g) => g <= 1e-6) ? "se tocan" : "separadas"
    }
    // Entre dos objetos con malla: lo que de verdad importa, la distancia entre sus superficies
    if (typeof q.a === "string" && typeof q.b === "string") {
      const oa = getObject(state, q.a), ob = getObject(state, q.b)
      if (oa.kind === "mesh" && oa.mesh && ob.kind === "mesh" && ob.mesh) {
        const gap = contact().surfaceDistance(state, oa, ob)
        if (gap) {
          const shared = gap.distance === 0 ? contact().sharedVolume(state, oa, ob) : null
          out.surface = {
            distance: fine(gap.distance),
            nearest: { [oa.id]: rv(gap.a), [ob.id]: rv(gap.b) },
            ...(shared && shared.volume > 1e-9 ? { state: "se atraviesan", volumeCm3: cm3(shared.volume), zone: { min: rv(shared.min), max: rv(shared.max) } } : { state: gap.distance > 0 ? "separadas" : "se tocan" }),
          }
        }
      }
    }
    return out
  }

  if (what === "select") {
    const o = getMeshObject(state, asked(state, q))
    const asks = ["faces", "edges", "points"].filter((k) => q[k] !== undefined).length
    if (asks !== 1)
      throw new KultureError("bad_params", asks ? "Una selección cada vez: `faces`, `edges` o `points`." : "Falta la selección: `faces`, `edges` o `points`.", { path: "faces", hint: "Las formas de elegir están en help { topic: 'faces' }, help { topic: 'edges' } y help { topic: 'points' }.", example: { what, object: o.id, faces: "top" } })
    // Lo que miden de verdad caras y aristas cuando el objeto está escalado
    const w = worldMatrix(state, o)
    if (q.points !== undefined) {
      const set = selecting(o, () => selectPoints(o.mesh, q.points as PointSel)), box = emptyBox()
      if (!set.size) return { object: o.id, points: 0, of: o.mesh.nv, note: `Ningún punto casa. Formas: ${POINT_FORMS}` }
      for (const v of set) boxGrow(box, o.mesh.vert(v))
      // Pocos, uno a uno: con su número y dónde están
      return { object: o.id, points: set.size, of: o.mesh.nv, local: { min: rv(box.min), max: rv(box.max) }, worldCenter: rv(m4.point(w, boxCenter(box))), ...(set.size <= 24 ? { each: Object.fromEntries([...set].map((v) => [v, rv(o.mesh.vert(v))])) } : {}) }
    }
    if (q.edges !== undefined) {
      const keys = selecting(o, () => selectEdges(o.mesh, q.edges as EdgeSel))
      const total = o.mesh.edges().size
      if (!keys.size) return { object: o.id, edges: 0, of: total, note: `Ninguna arista casa. Vivas (más de 30°): ${selectEdges(o.mesh, "sharp").size}. Regiones: ${Object.keys(o.mesh.regionCounts()).join(", ") || "(ninguna)"}.` }
      const box = emptyBox()
      let length = 0, shortest = Infinity
      for (const k of keys) {
        const [a, b] = o.mesh.edgeFromKey(k)
        const pa = o.mesh.vert(a), pb = o.mesh.vert(b)
        boxGrow(box, pa)
        boxGrow(box, pb)
        const l = v3.len(m4.dir(w, v3.sub(pb, pa)))
        length += l
        shortest = Math.min(shortest, l)
      }
      return {
        object: o.id,
        edges: keys.size,
        of: total,
        length: r3(length),
        shortest: r3(shortest),
        local: { min: rv(box.min), max: rv(box.max) },
        worldCenter: rv(m4.point(w, boxCenter(box))),
      }
    }
    let mesh = o.mesh, note: string | undefined, mask: FaceMask
    try {
      mask = selecting(o, () => selectFaces(o.mesh, q.faces as FaceSel))
    } catch (e) {
      // Preguntar por las paredes de un corte vivo sí se puede: están en la malla que se ve
      if (!(e instanceof KultureError) || !addedRegions(o).size) throw e
      mesh = restMesh(o)
      mask = selectFaces(mesh, q.faces as FaceSel)
      note = `${e.message} ${e.details.hint ?? ""}`
    }
    const d = describeSelection(mesh, mask)
    if (!d.count) return { object: o.id, count: 0, note: `Ninguna cara casa. Regiones: ${Object.keys(o.mesh.regionCounts()).join(", ") || "(ninguna)"}.` }
    const real = mesh.transformed(w)
    let area = 0
    for (let f = 0; f < mask.length; f++) if (mask[f]) area += real.faceArea(f)
    return {
      object: o.id,
      count: countMask(mask),
      of: mesh.nf,
      area: sig(area),
      normal: rv(d.normal),
      local: { min: rv(d.min), max: rv(d.max) },
      worldCenter: rv(m4.point(w, v3.scale(v3.add(d.min, d.max), 0.5))),
      regions: d.regions,
      ...(note ? { note } : {}),
    }
  }

  if (what === "health") {
    const out: Record<string, unknown> = {}, given = (q.object ?? q.id) as string[] | undefined
    let spent = 0
    const skipped: string[] = [], list = given ? given.flatMap((id) => (getObject(state, id).kind === "empty" ? descendants(state, id).filter((o) => o.kind === "mesh") : [getMeshObject(state, id)])) : [...state.objects.values()].filter((o) => o.kind === "mesh")
    for (const g of families(state, [...new Set(list)].map((o) => ({ o })))) {
      // Buscar cruces es lo caro: en una escena entera, hasta dos millones de caras. De ahí en adelante se dice que no se ha mirado
      spent += evaluatedMesh(g[0].o).nf
      const deep = !!given || spent <= 2e6
      if (!deep) skipped.push(...g.map(({ o }) => o.id))
      if (g.length === 1) out[g[0].o.id] = healthOf(state, g[0].o, deep)
      else {
        // Muchas copias son la misma malla a otro tamaño: basta con mirar la más pequeña (donde antes se pierden caras) y la más grande
        const size = (o: Obj): number => Math.abs(m4.det3(worldMatrix(state, o))), at = g.reduce((m, { o }) => (size(o) < size(m) ? o : m), g[0].o), top = g.reduce((m, { o }) => (size(o) > size(m) ? o : m), g[0].o)
        const small = healthOf(state, at, deep), large = size(at) === size(top) ? small : healthOf(state, top, deep), from = (a: number, b: number) => (a === b ? a : { min: Math.min(a, b), max: Math.max(a, b) })
        out[[whichOf(g.map(({ o }) => o.id), g.map(({ o }) => o.id))].flat().join(", ")] = { copies: g.length, ...small, ...(small.volume !== undefined && large.volume !== undefined ? { volume: from(small.volume, large.volume) } : {}), area: from(small.area, large.area) }
      }
    }
    return { health: out, ...(skipped.length ? { note: `En ${idRanges(skipped).map((id) => `"${id}"`).join(", ")} no se ha mirado si la superficie se atraviesa: son muchas caras de una vez. Pregúntalo por su nombre: ask { what: "health", object }.` } : {}) }
  }

  if (what === "contacts") {
    const objs = [...state.objects.values()].filter((o) => o.kind === "mesh" && o.mesh && isShown(state, o))
    const boxes = new Map(objs.map((o) => [o.id, worldBox(state, o)]))
    const only: string | undefined = q.object ?? q.id
    if (only) getObject(state, only)
    // De un grupo, todo lo que lleva dentro: entre ello y con lo de fuera
    const mine = only ? new Set([only, ...descendants(state, only).map((o) => o.id)]) : null
    const tol = q.tolerance ?? 0.002
    const ground = state.scene.floorHeight ?? 0
    const boxGap = (a: Obj, b: Obj) => {
      const ba = boxes.get(a.id)!, bb = boxes.get(b.id)!
      let worst = -Infinity
      for (let k = 0; k < 3; k++) worst = Math.max(worst, ba.min[k] - bb.max[k], bb.min[k] - ba.max[k])
      return worst
    }
    const pairs: Pair[] = []
    const touched = new Set<string>(), joined = new Set<string>(), solids = new Solids()
    try {
      for (let i = 0; i < objs.length; i++) for (let j = i + 1; j < objs.length; j++) {
        const a = objs[i], b = objs[j]
        if (mine && !mine.has(a.id) && !mine.has(b.id)) continue
        // Las cajas solo sirven de filtro rápido: si ni siquiera ellas se acercan, las superficies tampoco
        if (boxGap(a, b) > tol) continue
        const gap = contact().surfaceDistance(state, a, b, tol)
        if (!gap) continue
        touched.add(a.id)
        touched.add(b.id)
        joined.add(`${a.id}|${b.id}`)
        const shared = gap.distance === 0 ? contact().sharedVolume(state, a, b, solids) : null
        if (shared && shared.volume > 1e-9)
          pairs.push({ a: a.id, b: b.id, state: "se atraviesan", volumeCm3: cm3(shared.volume), zone: { min: rv(shared.min), max: rv(shared.max) } })
        else pairs.push({ a: a.id, b: b.id, state: "tocan", ...(gap.distance > 0 ? { gap: fine(gap.distance) } : {}), at: rv(contact().midpoint(gap.a, gap.b)) })
      }
    } finally {
      solids.close()
    }
    const considered = objs.filter((o) => !mine || mine.has(o.id))
    const floating = considered.filter((o) => !touched.has(o.id) && boxes.get(o.id)!.min[2] > ground + tol)
    // Para lo que flota: qué tiene más cerca debajo o al lado (el suelo cuenta), para saber cuánto moverlo
    const nearest: Record<string, unknown> = {}
    for (const o of floating.slice(0, 12)) {
      let best = { to: "suelo", gap: boxes.get(o.id)!.min[2] - ground }
      const others = objs.filter((x) => x !== o).map((x) => ({ x, g: boxGap(o, x) })).filter((c) => c.g < best.gap).sort((p, q2) => p.g - q2.g).slice(0, 8)
      for (const { x } of others) {
        const d = contact().surfaceDistance(state, o, x, best.gap)
        if (d && d.distance < best.gap) best = { to: x.id, gap: d.distance }
      }
      nearest[o.id] = { to: best.to, gap: fine(best.gap) }
    }
    // Lo que flota en grupo: se tocan entre sí (una lámpara y su bombilla), pero nada llega a lo que se apoya
    const drifting = only ? [] : contact().adrift(state, objs, ground, tol, (a, b) => joined.has(`${a.id}|${b.id}`) || joined.has(`${b.id}|${a.id}`)).filter((g) => g.ids.length > 1)
    // Lo que asoma por debajo del suelo siendo casi todo él de encima suele ser un error (una pieza mal colocada)
    const belowGround = considered
      .map((o) => ({ o, b: boxes.get(o.id)! }))
      .filter(({ b }) => b.min[2] < ground - tol && b.max[2] > ground && ground - b.min[2] < 0.5 * (b.max[2] - b.min[2]))
      .map(({ o, b }) => ({ id: o.id, depth: fine(ground - b.min[2]) }))
    return {
      note: `Distancia real entre superficies. «tocan»: a menos de ${tol} m (tolerance). «se atraviesan»: comparten volumen (solo se mide entre sólidos cerrados). El suelo está en z = ${ground}.`,
      ...contactLines(state, objs, pairs),
      floating: idRanges(floating.map((o) => o.id)),
      ...(drifting.length ? { floatingTogether: drifting.slice(0, 12).map((g) => ({ ...aFew(g.ids), closest: g.lead, to: g.to, gap: fine(g.gap.distance) })) } : {}),
      ...(Object.keys(nearest).length ? { nearest } : {}),
      ...(belowGround.length ? { belowGround: families(state, belowGround.map((x) => ({ ...x, o: state.objects.get(x.id)! }))).map((g) => (g.length > 1 ? { ids: idRanges(g.map((x) => x.id)), depth: range(g.map((x) => x.depth)) } : { id: g[0].id, depth: g[0].depth })) } : {}),
    }
  }

  if (what === "materials") {
    const users = (id: string) => [...state.objects.values()].filter((o) => o.materials.includes(id)).map((o) => o.id)
    const id = q.id ?? q.material
    if (id !== undefined) {
      // Detalle de uno: la receta entera, con sus capas
      const m = state.materials.get(String(id))
      if (!m) {
        const ids = [...state.materials.keys()]
        throw new KultureError("not_found", `No existe el material "${id}".`, { hint: `Materiales: ${ids.join(", ")}.${suggest(String(id), ids)}` })
      }
      return { material: m, usedBy: idRanges(users(m.id)) }
    }
    // Lista corta: las capas solo por nombre (el detalle se pide con `id`)
    return {
      materials: [...state.materials.values()].map((m) => ({
        id: m.id, color: m.color, metallic: r3(m.metallic), roughness: r3(m.roughness),
        ...(m.emissiveStrength > 0 ? { emissive: m.emissive, emissiveStrength: m.emissiveStrength } : {}),
        ...(m.opacity < 1 ? { opacity: m.opacity } : {}),
        ...(m.transmission ? { transmission: m.transmission, ior: m.ior ?? 1.5 } : {}),
        ...Object.fromEntries(EXTRA_KEYS.filter((k) => m[k] !== undefined).map((k) => [k, m[k]])),
        ...(m.pieces ? { pieces: m.pieces.by } : {}),
        ...(m.drawn ? { drawn: m.drawn } : {}),
        ...(m.preset ? { preset: m.preset } : {}),
        ...(m.layers?.length ? { layers: m.layers.map((l) => l.name) } : {}),
        usedBy: users(m.id).length,
      })),
      note: "Con `id` se ve un material entero, con sus capas.",
    }
  }

  if (what === "texture") {
    // Las texturas en números: qué color y rugosidad medios tiene cada ranura y cuánta superficie cubre cada capa
    const o = getMeshObject(state, asked(state, q))
    const t = textureSummary(state, o, typeof q.samples === "number" ? Math.min(20000, Math.max(200, Math.round(q.samples))) : 3000)
    const pct = (v: number) => Math.round(v * 1000) / 10
    return {
      object: o.id,
      textured: isTextured(state, o),
      slots: t.slots.map((s) => ({
        material: s.material,
        surface: `${pct(s.share)} %`,
        color: s.color,
        metallic: r3(s.metallic),
        roughness: { mean: r3(s.roughness), min: r3(s.roughnessRange[0]), max: r3(s.roughnessRange[1]) },
        ...(s.heightRange[0] !== 0 || s.heightRange[1] !== 0 ? { reliefMm: { min: r3(s.heightRange[0] * 1000), max: r3(s.heightRange[1] * 1000) } } : {}),
        ...(s.layers.length ? { layers: s.layers.map((l) => ({ name: l.name, coverage: `${pct(l.coverage)} %` })) } : {}),
      })),
      ...(t.warnings.length ? { warnings: t.warnings } : {}),
      note: "El relieve es de sombreado: la silueta no cambia. `coverage` es la superficie media que cubre cada capa.",
    }
  }

  if (what === "lights") {
    const lights = families(state, [...state.objects.values()].filter((o) => o.kind === "light" && o.light).map((o) => ({ o }))).map((g) => {
      const { o } = g[0], places = g.map((x) => m4.point(worldMatrix(state, x.o), [0, 0, 0])), side = (f: typeof Math.min) => rv([0, 1, 2].map((k) => places.reduce((v, p) => f(v, p[k]), places[0][k])) as Vec3)
      const l = o.light!
      const at = m4.point(worldMatrix(state, o), [0, 0, 0])
      const d = l.aim ? v3.dist(at, l.aim) : 1
      const E = irradianceOnAxis(l, d)
      return {
        // Las luces repetidas (una guirnalda, un pasillo de lámparas), juntas: cuántas y entre qué dos puntos
        ...(g.length > 1 ? { ids: idRanges(g.map((x) => x.o.id)), copies: g.length } : { id: o.id }),
        type: l.type, color: l.color, power: r3(l.power), ...(g.length > 1 ? { from: side(Math.min), to: side(Math.max) } : { position: rv(at) }),
        ...(l.aim ? { aimsAt: rv(l.aim), distance: r3(d) } : {}),
        irradiance: r3(E), level: r3(E / LEVEL_IRRADIANCE),
        ...(l.type === "area" ? { size: [r3(l.size[0]), r3(l.size[1])] } : {}),
        ...(l.type === "spot" ? { angle: l.angle, blend: l.blend } : {}),
        ...(l.type !== "area" && l.type !== "sun" && l.radius ? { radius: r3(l.radius) } : {}),
        ...(l.shadow ? {} : { shadow: false }),
        ...(isShown(state, o) ? {} : { visible: false }),
      }
    })
    const cameras = [...state.objects.values()].filter((o) => o.kind === "camera" && o.camera).map((o) => {
      const c = o.camera!
      return {
        id: o.id, position: rv(m4.point(worldMatrix(state, o), [0, 0, 0])), ...(c.ortho ? { ortho: r3(c.ortho) } : { lens: c.lens }), ...(c.aim ? { aimsAt: rv(c.aim) } : {}),
        ...(c.fstop ? { fstop: c.fstop, focus: c.focus ?? "a donde mira", ...(c.blades ? { blades: c.blades } : {}) } : {}),
        ...(state.scene.camera === o.id ? { active: true } : {}),
      }
    })
    const fires = [...state.objects.values()].filter((o) => o.volume?.glow && isShown(state, o)).map((o) => ({ id: o.id, strength: o.volume!.glow!.strength, reach: o.volume!.glow!.reach }))
    const s = state.scene, env = s.environment
    let sun: Record<string, unknown> | null = null
    if (env.preset === "sky" && env.sun) {
      // El sol del cielo solo alumbra si no hay otro puesto a mano
      const own = lights.some((l) => l.type === "sun" && l.visible !== false)
      const E = sky().makeSky(env.sun).sun.irradiance.map((v) => v * env.strength), level = (0.2126 * E[0] + 0.7152 * E[1] + 0.0722 * E[2]) / LEVEL_IRRADIANCE
      sun = own ? { note: "hay una luz de tipo sun en la escena: manda ella y el cielo no añade la suya" } : { level: r3(level), comesFrom: rv(sky().sunDirection(env.sun.azimuth + env.rotation, env.sun.elevation)) }
    }
    return {
      lights, cameras, environment: env, ...(sun ? { sun } : {}), ...parted(state),
      scene: { exposure: s.exposure, tone: s.tone, contrast: s.contrast, saturation: s.saturation, warmth: s.warmth, ...(s.tint ? { tint: s.tint } : {}), ...(s.faded ? { faded: s.faded } : {}), ...(s.lift ? { lift: s.lift } : {}), ...(s.vivid ? { vivid: s.vivid } : {}), bloom: s.bloom, vignette: s.vignette, background: s.background, floor: s.floor, aspect: r3(s.aspect), ...(s.fog ? { fog: s.fog } : {}), ...(s.aerial ? { aerial: s.aerial } : {}), ...(s.drift ? { drift: s.drift } : {}) },
      ...(fires.length ? { fires } : {}),
      note: "`level` es la luz que llega al punto al que apunta cada luz: 1 = bien iluminado. Sin luces, ilumina solo el entorno.",
    }
  }

  // history
  outside()
  const from = Math.max(0, doc.history.length - (typeof q.last === "number" ? q.last : 20))
  return {
    current: doc.history[doc.cursor].seq,
    ...(doc.forgotten ? { forgotten: doc.forgotten, note: "Los pasos más viejos ocupaban demasiada memoria y ya no se pueden deshacer. Un punto de control (history checkpoint) no se olvida." } : {}),
    entries: doc.history.slice(from).map((h) => ({ seq: h.seq, label: h.label, agent: h.agent, ops: h.ops.length, ...(h.seq === doc.history[doc.cursor].seq ? { current: true } : {}) })),
    checkpoints: Object.fromEntries([...doc.checkpoints].map(([name, h]) => [name, h.seq])),
  }
}
