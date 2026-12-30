// Que una cosa mande sobre otra, sin claves: cuentas («la rueda gira lo que anda el coche»), reglas («no se aleja más de un metro», «se estira hasta el
// techo») y temblores. Todo es función del instante: se ve igual en look, en un vídeo y en lo que se exporta, y si aquello de lo que depende cambia, cambia
// con ello. Las cuentas están en src/core/formula.ts y las reglas en src/core/rules.ts.

import { type Vec3, boxValid, m4, r3, rv, sig, v3 } from "../math/vec.ts"
import { defineOp, type Kind, type Tx } from "../core/ops.ts"
import { S } from "../core/schema.ts"
import { type Obj, type State, descendants, evaluatedMesh, relativeMatrix, worldMatrix } from "../core/doc.ts"
import { KultureError, suggest } from "../core/errors.ts"
import { FORMULA_HELP, type Ref, formulaOf, renamed } from "../core/formula.ts"
import { type Animated, type Drive, type Motion, FOREVER, isRiding, placing, valueOf } from "../core/motion.ts"
import { isObject, nameOf, wayTo } from "../core/naming.ts"
import { type Rule, type RuleType, ruleTexts, spotsOf } from "../core/rules.ts"
import { partOf, reckoned, spaceIn, stateAtTime, timeLength } from "../core/time.ts"
import { evalPose } from "../rig/rig.ts"
import { type Owner, calledOf, flatSet, isWhole, placeFor, putMotion, thingOf, wantedBy } from "./animate.ts"
import { FRONTS, LONGEST, follows, ownerIn, spotOf, tell, withMove, wholeBox } from "./motion.ts"
import { curveObj } from "./path.ts"
import { rigObject } from "./rig.ts"
import { SIDE_NAMES } from "./util.ts"

const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v)
const isPoint = (v: unknown): v is Vec3 => Array.isArray(v) && v.length === 3 && v.every(num)
const bad = (path: string, message: string, more: Record<string, unknown> = {}): never => { throw new KultureError("bad_params", message, { path, ...more }) }

// ------------------------------------------------------------------ quién depende de quién

/** Una cosa que se calcula: el sitio de un objeto, su pose, lo que ocupa o uno de sus valores. */
type Node = { on: Ref["on"]; of: Ref["of"]; id: string; what?: string }
const keyOf = (n: Node): string => `${n.of}|${n.id}|${n.on}|${n.on === "value" ? (n.what ?? "*") : ""}`
/** De qué depende. */
function needs(state: State, n: Node): Node[] {
  const o: Animated | undefined = n.of === "scene" ? state.scene : n.of === "material" ? state.materials.get(n.id) : state.objects.get(n.id)
  if (!o) return []
  const { moves = [], drives = {}, rules = [] } = o.motion ?? {}, out: Node[] = [], me = isObject(o) ? o : null
  const read = (text: string): void => { for (const r of formulaOf(text).refs) out.push(aimed(state, r.id === "" && r.of === "object" ? { ...r, id: n.id } : r)) }
  const ride = (s: unknown): void => { const q = s as { on: string; bone?: string }; if (isRiding(s as never)) out.push({ on: q.bone === undefined ? "place" : "pose", of: "object", id: q.on }) }
  const obeys = (r: Rule): void => { spotsOf(r).forEach(ride); if (r.type === "path") out.push({ on: "place", of: "object", id: r.along }, { on: "value", of: "object", id: r.along, what: "*" }); if (r.type === "surface") out.push({ on: "body", of: "object", id: r.on }); ruleTexts(r).forEach(read) }
  if (n.on === "place") {
    if (me?.parent) out.push({ on: "place", of: "object", id: me.parent })
    for (const m of moves) if (m.bone === undefined) { ride(m.look); if (m.held) out.push({ on: m.held.bone === undefined ? "place" : "pose", of: "object", id: m.held.on }) }
    for (const [k, d] of Object.entries(drives)) if (placing(k)) read(d.text)
    for (const r of rules) if (r.bone === undefined) obeys(r)
  } else if (n.on === "pose") {
    out.push({ on: "place", of: "object", id: n.id })
    for (const m of moves) if (m.bone !== undefined) { ride(m.goal); ride(m.look); ride(m.aim) }
    for (const [k, d] of Object.entries(drives)) if (k.startsWith("pose.")) read(d.text)
    for (const r of rules) if (r.bone !== undefined) obeys(r)
  } else if (n.on === "body") {
    out.push({ on: "place", of: "object", id: n.id })
    for (const [k, d] of Object.entries(drives)) if (/^(modifiers|morphs|component|source|curve)\./.test(k)) read(d.text)
    for (const c of state.objects.values()) if (c.parent === n.id) out.push({ on: "body", of: "object", id: c.id })
    if (me?.skin) out.push({ on: "pose", of: "object", id: me.skin.rig })
  } else for (const [k, d] of Object.entries(drives)) if (!placing(k) && !k.startsWith("pose.") && (n.what === "*" || n.what === undefined || k === n.what || k.startsWith(`${n.what}.`) || n.what.startsWith(`${k}.`))) read(d.text)
  return out
}
/** Lo que pregunta una cuenta, como cosa que se calcula: `get('a', 'position')` es su sitio. */
function aimed(state: State, r: Ref): Node {
  if (r.on !== "value" || r.what === undefined || r.what === "*") return r
  const o: Animated | undefined = r.of === "scene" ? state.scene : r.of === "material" ? state.materials.get(r.id) : state.objects.get(r.id), way = o && wayTo(o, r.what)
  return !way ? r : placing(way) ? { on: "place", of: r.of, id: r.id } : { ...r, what: way }
}
const told = (n: Node): string => `${n.of === "scene" ? "la escena" : `"${n.id}"`} (${n.on === "place" ? "dónde está" : n.on === "pose" ? "su postura" : n.on === "body" ? "lo que ocupa" : n.what === "*" ? "sus valores" : nameOf(n.what ?? "")})`
/** El corro que se forma si algo acaba dependiendo de sí mismo, contado; null si no se forma ninguno. */
export function loopFrom(state: State, start: Node): string | null {
  const seen = new Set<string>(), home = keyOf(start), trail: Node[] = []
  const go = (n: Node): Node[] | null => {
    for (const x of needs(state, n)) {
      if (keyOf(x) === home || (x.on === "value" && start.on === "value" && x.of === start.of && x.id === start.id && x.what === "*")) return [...trail, n]
      if (seen.has(keyOf(x))) continue
      seen.add(keyOf(x))
      trail.push(n)
      const hit = go(x)
      trail.pop()
      if (hit) return hit
    }
    return null
  }
  const loop = go(start)
  return loop && [...loop, start].map(told).join(" → ")
}
const chased = (loop: string, path: string): never => bad(path, `Se perseguirían sin fin: ${loop}.`, { hint: "Una cuenta puede mirar lo que vale lo suyo sin ella con `value`. Rompe la cadena por una de las cosas: que dependa de otra que no dependa de ella." })

// ------------------------------------------------------------------ cuentas

/** Las cuentas de unos parámetros, con los ids de verdad de lo que nombran. Se queja de lo que no exista. */
function resolved(tx: Tx, text: unknown, path: string): string {
  if (typeof text !== "string") return bad(path, "Una cuenta es un texto.", { received: text, example: { set: { "turn.z": "travel('coche') / 0.3 * 57.3" } } })
  formulaOf(text, path)
  const real = renamed(text, (id, of) => { if (of === "material") return tx.material(tx.named(id, "material")).id; return tx.obj(tx.named(id)).id })
  for (const r of formulaOf(real, path).refs) {
    if (r.on !== "value" || r.what === undefined || r.what === "*" || !r.what) continue
    const o: Animated | undefined = r.of === "scene" ? tx.scene : r.of === "material" ? tx.materials.get(r.id) : r.id ? tx.objects.get(r.id) : undefined
    if (o && wayTo(o, r.what) === null) bad(path, `${r.of === "scene" ? "La escena" : `"${r.id}"`} no tiene ningún valor «${r.what}».`, { received: text, hint: "ask { what: \"animatable\", id } dice cuáles tiene." })
  }
  return real
}
/** Echa una cuenta en unos cuantos momentos: si en alguno no se puede, lo dice. */
function tried(tx: Tx, w: Owner, ways: ReadonlyMap<string, string>): Record<string, unknown> {
  const all = tx.state, long = timeLength(all) || 2, state = w.of === "object" ? partOf(all, [w.id]) : all, times = [0, 0.25, 0.5, 0.75, 1].map((u) => u * long), out: Record<string, unknown[]> = {}
  for (const t of times) {
    const said = reckoned(state, w.of, w.id, t)
    for (const [path, name] of ways) {
      const r = said.get(path), { was } = r ?? {}
      if (!r) continue
      if ("why" in r) return bad(`set.${name}`, `En el segundo ${r3(t)} la cuenta de «${name}» falla: ${r.why}`, r.hint ? { hint: r.hint } : {})
      const { v } = r, kind = (x: unknown): string => (Array.isArray(x) ? `una lista de ${x.length} números` : typeof x === "number" ? "un número" : typeof x === "boolean" ? "true o false" : typeof x === "string" ? (/^#[0-9a-f]{6}$/i.test(x) ? "un color" : "un texto") : String(x))
      const fits = was === undefined || was === null || typeof was === "boolean" || kind(v) === kind(was) || (typeof was === "string" && Array.isArray(v) && v.length === 3) || (path === "s" && typeof v === "number")
      if (!fits) return bad(`set.${name}`, `«${name}» es ${kind(was)} y la cuenta da ${kind(v)}.`, { received: v, hint: Array.isArray(was) ? `Para uno solo de sus números: "${name}.x". Para los tres, una lista: "[a, b, c]".` : "De un punto, un solo número: pos('a').x." })
      ;(out[name] ??= []).push(typeof v === "number" ? sig(v) : Array.isArray(v) ? v.map((x) => (typeof x === "number" ? sig(x) : x)) : v)
    }
  }
  return { times: times.map(r3), gives: out }
}

defineOp({
  name: "anim.drive",
  label: "Que mande una cuenta",
  summary:
    "Un valor sale de una cuenta en vez de claves: la rueda gira lo que anda el coche, la luz sube cuando alguien se acerca, el bisel depende del tamaño de otro, el gesto de lo que se dobla un hueso. Vale para el sitio, el giro, cualquier valor de un objeto, un material o la escena (los nombres de anim.tween { set }) y para su propio reloj (`time`: a cámara lenta, a saltos, del revés). Se escribe como en los guiones y puede mirar otras cosas, también hace un rato. `value` es lo que valdría sin ella. Si dos cosas se persiguen, se dice. help { topic: 'formulas' } trae todo lo que se puede preguntar.",
  params: {
    target: S.ref('Objeto o esqueleto, o "scene".', { optional: true }),
    material: S.mat("En vez de `target`: un material.", { optional: true }),
    set: S.any("{ nombre del valor: \"cuenta\" }; null la quita. position va en metros del mundo; con .x, .y o .z, un solo número. \"turn.z\": grados que gira sobre su propio eje, además de como ya esté (una rueda, unas aspas). De un hueso, su nombre: { \"antebrazo.r.x\": \"…\" }, en grados desde su reposo."),
  },
  examples: [
    { target: "rueda", set: { "turn.z": "travel('coche') / 0.3 * 57.3" } },
    { target: "lampara", set: { power: "remap(dist('lampara', 'ana'), 1, 4, 200, 0)" } },
    { target: "perro", set: { position: "pos('ana', time - 0.4) + [0.6, 0, 0]" } },
    { target: "pajaro", set: { time: "floor(time * 12) / 12", "position.z": "value + 0.1 * sin(time * 5)" } },
  ],
  run(tx, p) {
    const w = ownerIn(tx, p), thing = thingOf(tx, w), entries = flatSet(p.set), drives: { [what: string]: Drive } = { ...thing.motion?.drives }, ways = new Map<string, string>(), gone: string[] = []
    for (const [name, text] of entries) {
      if (text === null) {
        const way = wayTo(thing, name), hit = Object.keys(drives).find((k) => k === way || k === name || nameOf(k) === name)
        if (!hit) throw new KultureError("not_found", `En ${calledOf(w)} ninguna cuenta manda en «${name}».`, { path: `set.${name}`, hint: `Mandan en: ${Object.keys(drives).map(nameOf).join(", ") || "nada"}.` })
        delete drives[hit]
        gone.push(name)
        continue
      }
      const { path, spec } = placeFor(tx, w, name), known = valueOf(thingOf(tx, w), path)
      if (path !== "time" && !path.startsWith("pose.") && !placing(path) && known !== undefined && typeof known !== "number" && typeof known !== "boolean" && typeof known !== "string" && !Array.isArray(known)) bad(`set.${name}`, `«${name}» no es un valor suelto.`)
      drives[path] = { text: resolved(tx, text, `set.${name}`), ...(isWhole(path, spec) ? { whole: true as const } : {}), ...(spec && (spec.min !== undefined || spec.max !== undefined) ? { within: [spec.min ?? null, spec.max ?? null] as const } : {}) }
      ways.set(path, name)
      // Entero y por partes a la vez no se sabe cuál manda
      const twin = Object.keys(drives).find((k) => k !== path && (k.startsWith(`${path}.`) || path.startsWith(`${k}.`)))
      if (twin) bad(`set.${name}`, `Ya manda una cuenta en «${nameOf(twin)}», que es lo mismo.`, { hint: `Quítala antes: anim.drive { ${w.of === "material" ? `material: "${w.id}"` : `target: "${w.of === "scene" ? "scene" : w.id}"`}, set: { ${JSON.stringify(nameOf(twin))}: null } }.` })
    }
    // Los nombres que se han puesto por el camino a sus modificadores ya están en él
    putMotion(tx, w, trimmedDrives({ ...thingOf(tx, w).motion, drives }))
    for (const [path, name] of ways) {
      const on = placing(path) ? "place" : path.startsWith("pose.") ? "pose" : "value", loop = loopFrom(tx.state, { on, of: w.of, id: w.id, ...(on === "value" ? { what: path } : {}) })
      if (loop) chased(loop, `set.${name}`)
    }
    if (w.of === "object") { follows(tx, tx.obj(w.id)); tx.focus(w.id) }
    const seen = ways.size ? tried(tx, w, ways) : {}
    for (const [path, name] of ways) lands(tx, w, path, name, (seen as { gives?: Record<string, unknown[]> }).gives?.[name]?.at(-1))
    return { ...tell(w), drives: Object.fromEntries(Object.entries(drives).map(([k, d]) => [nameOf(k), d.text])), ...(gone.length ? { removed: gone } : {}), ...seen, sceneLength: r3(timeLength(tx.state)) }
  },
})
/**
 * Un parámetro que la orden reparte en otros (lo que ocupa una fila son sus copias y su paso) no está en ningún sitio al que se le pueda mandar un valor:
 * se dice, en vez de mandar en algo que nadie mira.
 */
function lands(tx: Tx, w: Owner, path: string, name: string, v: unknown): void {
  if (path === "time" || placing(path) || path.startsWith("pose.") || path.startsWith("motion.") || v === undefined || valueOf(thingOf(tx, w), path) !== undefined) return
  let set: Record<string, unknown>
  try { ;({ set } = wantedBy(tx, w, [[name, v]], tx.state)) } catch { return }
  if (Object.keys(set).length && !(path in set)) bad(`set.${name}`, `«${name}» no es un valor suelto: al ponerlo cambian ${Object.keys(set).map((k) => `«${nameOf(k)}»`).join(", ")}.`, { hint: "Manda en esos, o anima «" + name + "» con anim.tween, que sí los lleva todos a la vez." })
}
function trimmedDrives(m: Motion): Motion | undefined {
  const { drives, ...rest } = m, out: Motion = Object.keys(drives ?? {}).length ? m : rest
  return Object.keys(out).length ? out : undefined
}
/** Lo que se cuenta en help { topic: "formulas" }. */
export const FORMULAS = {
  "qué es": "Una cuenta de anim.drive (o de un número de anim.rule): una expresión como las de los guiones, que se echa en cada instante. También valen varias líneas con const, if y return.",
  "qué se puede preguntar": FORMULA_HELP,
  "y además": "Todo lo de los guiones que no guarda nada: sin, cos, abs, min, max, clamp, lerp, smoothstep, round, floor, hypot, len, norm, dot, cross, rotate, rad, deg… Las listas de números se suman y se escalan como vectores: pos('a') + [0, 0, 1]. random no está: cambiaría según se pidiera; usa noise.",
  ejemplos: {
    "una rueda de 30 cm que rueda sin patinar": "anim.drive { target: 'rueda', set: { 'turn.z': \"travel('coche') / 0.3 * 57.3\" } } (turn.z: sobre su propio eje, el del cilindro)",
    "va detrás, con dos décimas de retraso": "anim.drive { target: 'cola', set: { position: \"pos('cuerpo', time - 0.2) + [0, 0.5, 0]\" } }",
    "una luz que respira": "anim.drive { target: 'faro', set: { power: 'value * (0.8 + 0.2 * sin(time * 4))' } }",
    "un parpadeo de fluorescente": "anim.drive { target: 'tubo', set: { power: 'noise(time * 9) > 0.35 ? 0 : value' } }",
    "a cámara lenta entre 2 y 3 s": "anim.drive { target: 'copa', set: { time: 'time < 2 ? time : 2 + (time - 2) / 4' } }",
    "animado a doses, como un dibujo": "anim.drive { target: 'muñeco', set: { time: 'floor(time * 12) / 12' } }",
    "al compás de la música": "anim.drive { target: 'altavoz', set: { scale: \"1 + 0.15 * sound('musica', 'low')\" } }; y un bote en cada golpe: { target: 'pelota', set: { position: \"value + [0, 0, 0.4 * beat('musica', 'low')]\" } }",
    "una luz que cambia de color en cada golpe": "anim.drive { target: 'foco', set: { color: \"['#ff3355', '#33aaff', '#ffcc33'][beats('musica') % 3]\" } }",
    "el gesto, según se dobla el codo": "anim.drive { target: 'brazo', set: { 'gesture.biceps': \"remap(bend('esqueleto', 'antebrazo.r'), 10, 90, 0, 1)\" } }",
  },
}

// ------------------------------------------------------------------ reglas

const SPOT = "un objeto, { object, bone, at } (at: un ancla suya, \"top\", o un punto del mundo) o un punto fijo [x, y, z]"
const NUMBER = " Un número, o una cuenta como las de anim.drive."
export const RULE_KINDS: Record<RuleType | "floor", Kind> = {
  copy: {
    does: "Hace lo que haga otro: su sitio, su giro o su tamaño. Con `keep`, sin ponérsele encima: se mueve lo mismo que él desde donde está (y con el giro, va como pegado). De varios a la vez, la media.",
    params: {
      of: S.any(`A quién: ${SPOT}, o una lista de { object, bone, at, weight }.`, { names: "object" }), copy: S.words("Qué: position, rotation, scale.", { default: ["position", "rotation"] }), axes: S.words("Solo en estos ejes del mundo: [\"x\", \"y\"].", { optional: true }),
      keep: S.bool("Guardando la distancia que hay ahora entre los dos.", { default: false }), offset: S.vec3("Metros que se queda aparte, en ejes del mundo.", { optional: true }), flip: S.bool("Al revés: hace lo contrario.", { default: false }), lag: S.any(`Con cuántos segundos de retraso.${NUMBER}`, { optional: true }),
    },
    examples: [{ target: "sombrero", type: "copy", of: { object: "ana", bone: "cabeza", at: "top" } }, { target: "vagon", type: "copy", of: "maquina", keep: true }, { target: "aguja", type: "copy", of: "volante", copy: "rotation", axes: ["z"], influence: 0.5 }],
  },
  distance: { does: "No se acerca más de `min` ni se aleja más de `max` de algo: una correa, un perro que ronda, un grupo que no se dispersa.", params: { to: S.any(`De qué: ${SPOT}.`, { names: "object" }), min: S.any(`Metros, como poco.${NUMBER}`, { optional: true }), max: S.any(`Metros, como mucho.${NUMBER}`, { optional: true }) }, examples: [{ target: "perro", type: "distance", to: "ana", max: 1.5 }] },
  limit: { does: "No se sale de ahí: su sitio en metros, su giro en grados, su tamaño. Un cajón que solo corre lo suyo, una puerta que no pasa de 90°.", params: { position: S.any("Por eje, [de, a]; null, sin tope: { x: [0, 0.4], z: [0, null] }. Un número solo lo deja fijo ahí.", { optional: true }), rotation: S.any("Lo mismo, en grados.", { optional: true }), scale: S.any("Lo mismo, en veces.", { optional: true }), space: S.enum(["parent", "world"], "En los ejes de aquello de lo que cuelga (el cajón, los de su mueble) o en los del mundo.", { default: "parent" }) }, examples: [{ target: "cajon", type: "limit", position: { y: [-0.4, 0] } }] },
  floor: { does: "No se hunde: su punto más bajo se queda encima de algo (o del suelo), aunque eso se mueva.", params: { on: S.ref("Encima de qué; sin decirlo, del suelo.", { optional: true }), gap: S.any(`Metros que se queda por encima.${NUMBER}`, { optional: true }) }, examples: [{ target: "pelota", type: "floor", on: "mesa" }, { target: "barco", type: "floor" }] },
  plane: { does: "Se queda en un plano: solo se mueve por él.", params: { at: S.any(`Un punto del plano: ${SPOT}.`, { names: "object", default: [0, 0, 0] }), normal: S.any("Hacia dónde mira el plano: \"x\", \"y\", \"z\" o una dirección.", { default: "z" }), above: S.bool("Puede apartarse por delante, pero no pasar detrás.", { default: false }) }, examples: [{ target: "ficha", type: "plane", at: [0, 0, 0.8], normal: "z" }] },
  aim: { does: "Mira siempre a algo.", params: { at: S.any(`A qué: ${SPOT}.`, { names: "object" }), front: S.enum(SIDE_NAMES, "Qué lado suyo mira: el frente (−Y) si no se dice; una cámara o una luz, por donde apuntan; un hueso, su punta.", { optional: true }), about: S.enum(["x", "y", "z"], "Solo girando sobre este eje suyo: una veleta, una torreta.", { optional: true }), roll: S.bool("Puede tumbarse para mirar; si no, se queda de pie.", { default: false }), lag: S.any(`Con cuántos segundos de retraso.${NUMBER}`, { optional: true }) }, examples: [{ target: "girasol", type: "aim", at: "sol" }, { target: "torreta", type: "aim", at: "avion", about: "z" }] },
  stretch: { does: "Va de un punto a otro: gira y se estira hasta llegar. Un muelle, un cable tirante, un pistón, un brazo de goma.", params: { to: S.any(`Hasta dónde: ${SPOT}.`, { names: "object" }), from: S.any(`Desde dónde: ${SPOT}. Sin decirlo, desde donde esté.`, { names: "object", optional: true }), axis: S.axis("A lo largo de qué eje suyo se estira.", { default: 2 }), volume: S.num("Al estirarse adelgaza: 1 conserva lo que ocupa, 0 no cambia de grueso.", { default: 0, min: 0, max: 2 }) }, examples: [{ target: "muelle", type: "stretch", from: { object: "techo", at: "bottom" }, to: { object: "pesa", at: "top" }, volume: 1 }] },
  path: { does: "Va por una curva de la escena, la siga ella o no: `at` dice en qué parte (se anima); sin él, por donde le pille más cerca. Con `chain`, una fila de huesos se tiende por ella: una cola, un tentáculo, una serpiente.", params: { along: S.ref("La curva."), at: S.any(`En qué parte, de 0 (el principio) a 1.${NUMBER}`, { optional: true }), turn: S.bool("Gira para ir con el frente por delante.", { default: true }), front: S.enum(SIDE_NAMES, "Qué lado va por delante.", { optional: true }), offset: S.vec3("Lo que se aparta: [adelante, izquierda, arriba].", { optional: true }), chain: S.int("Con `bone`, el último de la fila: cuántos huesos se tienden.", { optional: true, min: 2, max: 500 }), fit: S.bool("Con `chain`: se estiran hasta ocupar la curva entera.", { default: false }) }, examples: [{ target: "vagoneta", type: "path", along: "via", at: "time / 8" }, { target: "esqueleto", type: "path", bone: "cola.6", chain: 6, along: "onda" }] },
  surface: { does: "Pegado a la superficie de una malla: el punto más cercano, o hacia donde se diga. Un caracol por una roca, un coche por un terreno.", params: { on: S.ref("La malla."), gap: S.any(`Metros que se queda aparte.${NUMBER}`, { optional: true }), align: S.enum(SIDE_NAMES, "Qué lado suyo se pega: gira para apoyarlo.", { optional: true }), direction: S.any("Hacia dónde la busca: \"-z\" (dejarlo caer en ella), o una dirección. Sin él, el punto más cercano.", { optional: true }) }, examples: [{ target: "caracol", type: "surface", on: "roca", align: "bottom" }, { target: "coche", type: "surface", on: "terreno", direction: "-z", align: "bottom" }] },
}
const TYPES = Object.keys(RULE_KINDS)

/** Una dirección, por la letra de un eje o como vector. */
function wayOf(v: unknown, path: string): Vec3 {
  const m = typeof v === "string" ? /^([+-]?)([xyz])$/i.exec(v.trim()) : null
  if (m) return [0, 1, 2].map((k) => (k === "xyz".indexOf(m[2].toLowerCase()) ? (m[1] === "-" ? -1 : 1) : 0)) as Vec3
  if (isPoint(v) && v3.len(v) > 1e-9) return v3.norm(v)
  return bad(path, `\`${path}\` es una dirección: "z", "-x" o [x, y, z].`, { received: v })
}
/** Lo que ocupa algo en su propio espacio. */
function ownBox(state: State, o: Obj): { min: Vec3; max: Vec3 } | null {
  const lo: Vec3 = [Infinity, Infinity, Infinity], hi: Vec3 = [-Infinity, -Infinity, -Infinity]
  for (const x of [o, ...descendants(state, o.id)]) if (x.mesh) { const { min, max } = evaluatedMesh(x).bbox(), M = x === o ? m4.identity() : relativeMatrix(state, x, o); for (let i = 0; i < 8; i++) { const p = m4.point(M, [i & 1 ? max[0] : min[0], i & 2 ? max[1] : min[1], i & 4 ? max[2] : min[2]]); for (let k = 0; k < 3; k++) (lo[k] = Math.min(lo[k], p[k])), (hi[k] = Math.max(hi[k], p[k])) } }
  return Number.isFinite(lo[0]) ? { min: lo, max: hi } : null
}

/** Los objetos que se nombran en unos parámetros, estén donde estén. */
function namedIn(tx: Tx, v: unknown): string[] {
  if (typeof v === "string") { const id = tx.named(v); return tx.objects.has(id) ? [id] : [] }
  return v && typeof v === "object" ? Object.values(v).flatMap((x) => namedIn(tx, x)) : []
}
/** Lo que se guarda de una regla, con lo que se ha pedido ya mirado en la escena de cuando empieza. */
function ruleOf(tx: Tx, o: Obj, p: Record<string, any>, name: string): Rule {
  const type = p.type as RuleType | "floor", start = p.start ?? 0, others: State = { ...tx.state, objects: new Map(tx.objects).set(o.id, { ...o, motion: { ...o.motion, rules: (o.motion?.rules ?? []).filter((r) => r.name !== name) } }) }, now = stateAtTime(partOf(others, [o.id, ...namedIn(tx, p)]), start), eye = !!(o.camera || o.light)
  const spot = (v: unknown, path: string) => spotOf(tx, now, v, path, p.bone === undefined ? o : null), value = (k: string): number | string | undefined => (p[k] === undefined || p[k] === null ? undefined : num(p[k]) ? p[k] : typeof p[k] === "string" ? resolved(tx, p[k], k) : bad(k, `\`${k}\` es un número o una cuenta.`, { received: p[k] }))
  if (p.fade !== undefined && p.fade < 0) bad("fade", "`fade` son segundos.")
  if (p.end !== undefined && p.end < start) bad("end", `Acabaría (${r3(p.end)} s) antes de empezar (${r3(start)} s).`)
  const influence = value("influence"), shared = { name, ...(influence !== undefined && influence !== 1 ? { influence } : {}), ...(p.start ? { start } : {}), ...(p.end !== undefined ? { end: p.end } : {}), ...(p.fade ? { fade: p.fade } : {}), ...(p.bone !== undefined ? { bone: p.bone } : {}) }
  const bone = p.bone === undefined ? null : o.rig!.bones.find((b) => b.name === p.bone)!, long = bone && v3.sub(bone.tail, bone.head), front = (side: string | undefined): Vec3 => (side ? FRONTS[side] : bone ? v3.norm(long!) : eye ? [0, 0, -1] : [0, -1, 0])
  const opt = <K extends string>(k: K, v: unknown): Record<K, any> | object => (v === undefined ? {} : { [k]: v })
  switch (type) {
    case "copy": {
      const what = (p.copy as string[]).map((x) => ({ location: "position", translation: "position", orientation: "rotation", size: "scale" } as Record<string, string>)[x] ?? x), odd = what.find((x) => !["position", "rotation", "scale"].includes(x)), axes = (p.axes as string[] | undefined)?.map((a) => "xyz".indexOf(a.toLowerCase()))
      if (odd) bad("copy", `\`copy\` es position, rotation o scale, y llegó "${odd}".`)
      if (axes?.some((a) => a < 0)) bad("axes", "`axes` son \"x\", \"y\" y \"z\".", { received: p.axes })
      const list = (Array.isArray(p.of) && !isPoint(p.of) ? p.of : [p.of]) as unknown[], of = list.map((q, i) => {
        const { weight = 1, ...rest } = q && typeof q === "object" && !Array.isArray(q) ? (q as Record<string, unknown>) : { weight: 1 }, path = list.length > 1 ? `of[${i}]` : "of"
        if (!num(weight) || weight < 0) bad(`${path}.weight`, "`weight` es cuánto cuenta ese: un número desde 0.")
        // Su sitio es su origen, salvo que se diga un punto suyo; el de un hueso, su cabeza
        const plain = typeof q === "string" ? { object: q } : Array.isArray(q) ? null : (rest as Record<string, unknown>), s = spot(plain ?? q, path)
        const at = isRiding(s) && plain!.at === undefined ? { ...s, at: s.bone === undefined ? ([0, 0, 0] as Vec3) : rigObject(tx, s.on).rig.bones.find((b) => b.name === s.bone)!.head } : s
        return { spot: at, weight: weight as number, ...(p.keep ? { rel: spaceIn(now, at) ?? m4.identity() } : {}) }
      })
      return { ...shared, type, of, what: what as ("position" | "rotation" | "scale")[], ...(axes ? { axes: axes as (0 | 1 | 2)[] } : {}), ...(p.offset ? { offset: p.offset } : {}), ...(p.flip ? { flip: true as const } : {}), ...opt("lag", value("lag")) } as Rule
    }
    case "distance":
      if (p.min === undefined && p.max === undefined) bad("max", "Di cuánto: `min`, `max` o los dos.", { example: { type, to: "ana", max: 1.5 } })
      if (num(p.min) && num(p.max) && p.min > p.max) bad("min", "`min` no puede ser más que `max`.")
      return { ...shared, type, to: spot(p.to, "to"), ...opt("min", value("min")), ...opt("max", value("max")) } as Rule
    case "limit": {
      const range = (k: string): (readonly [number | null, number | null])[] | undefined => {
        const v = p[k]
        if (v === undefined) return undefined
        if (!v || typeof v !== "object" || Array.isArray(v) || !Object.keys(v).length || Object.keys(v).some((a) => !"xyz".includes(a) || a.length !== 1)) return bad(k, `\`${k}\` va por ejes: { x: [0, 0.4], z: [0, null] }.`, { received: v })
        return [..."xyz"].map((a) => { const r = v[a]; if (r === undefined) return [null, null] as const; if (num(r)) return [r, r] as const; return Array.isArray(r) && r.length === 2 && r.every((x: unknown) => x === null || num(x)) && !(num(r[0]) && num(r[1]) && r[0] > r[1]) ? ([r[0], r[1]] as const) : bad(`${k}.${a}`, "Es [de, a], de menos a más; null, sin tope.", { received: r }) })
      }
      const position = range("position"), rotation = range("rotation"), scale = range("scale")
      if (!position && !rotation && !scale) bad("position", "Di de qué no se sale: `position`, `rotation` o `scale`.", { example: { type, position: { z: [0, null] } } })
      return { ...shared, type, ...opt("position", position), ...opt("rotation", rotation), ...opt("scale", scale), ...(p.space === "parent" ? { local: true as const } : {}) } as Rule
    }
    case "floor": {
      const on = p.on === undefined ? null : tx.obj(p.on), box = on && wholeBox(now, now.objects.get(on.id)!)
      if (box && !boxValid(box)) bad("on", `"${on!.id}" no tiene geometría en la que apoyarse.`)
      const at = on ? spot({ object: on.id, at: "top" }, "on") : ([0, 0, tx.scene.floorHeight ?? 0] as Vec3)
      // «Arriba» de lo que hay debajo es el suyo: si se inclina, el suelo se inclina con él
      const W = on && worldMatrix(now, now.objects.get(on.id)!), n = W ? v3.norm(m4.dir(m4.invert(m4.normalMatrix(W)), [0, 0, 1])) : ([0, 0, 1] as Vec3)
      return { ...shared, type: "plane", at, normal: n, above: true, foot: true, ...opt("gap", value("gap")) } as Rule
    }
    case "plane": {
      const at = spot(p.at, "at"), W = isRiding(at) ? spaceIn(now, at) : null, n = wayOf(p.normal, "normal")
      return { ...shared, type, at, normal: W ? v3.norm(m4.dir(m4.invert(m4.normalMatrix(W)), n)) : n, ...(p.above ? { above: true as const } : {}) } as Rule
    }
    case "aim": return { ...shared, type, at: spot(p.at, "at"), front: front(p.front), ...(p.about ? { about: wayOf(p.about, "about") } : {}), ...(p.roll || p.about || bone ? {} : { up: true as const }), ...opt("lag", value("lag")) } as Rule
    case "stretch": {
      const box = bone ? null : ownBox(now, now.objects.get(o.id)!), k = p.axis as number
      if (!bone && (!box || !(box.max[k] - box.min[k] > 1e-9))) bad("axis", box ? `"${o.id}" no mide nada a lo largo de su eje ${"xyz"[k]}: no se puede estirar por ahí.` : `"${o.id}" no tiene geometría que estirar.`)
      const mid = box && (v3.scale(v3.add(box.min, box.max), 0.5)), near = bone ? ([0, 0, 0] as Vec3) : (mid!.map((v, i) => (i === k ? box!.min[k] : v)) as Vec3), far = bone ? long! : (mid!.map((v, i) => (i === k ? box!.max[k] : v)) as Vec3)
      return { ...shared, type, to: spot(p.to, "to"), ...(p.from !== undefined ? { from: spot(p.from, "from") } : {}), near, far, volume: p.volume } as Rule
    }
    case "path": {
      const c = curveObj(tx, { curve: p.along }, "along")
      if (p.chain !== undefined && !bone) bad("chain", "`chain` es de huesos: di cuál es el último con `bone`.")
      if (p.fit && p.chain === undefined) bad("fit", "`fit` va con `chain`.")
      return { ...shared, type, along: c.id, ...opt("at", value("at")), front: front(p.front), ...(p.turn ? { turn: true as const } : {}), ...(p.offset ? { offset: p.offset } : {}), ...(p.chain ? { chain: p.chain } : {}), ...(p.fit ? { fit: true as const } : {}) } as Rule
    }
    case "surface": {
      const on = tx.meshObj(p.on)
      if (on.id === o.id) bad("on", `"${o.id}" no puede pegarse a sí mismo.`)
      return { ...shared, type, on: on.id, ...opt("gap", value("gap")), ...(p.align ? { turn: v3.neg(FRONTS[p.align]), foot: true as const } : {}), ...(p.direction !== undefined ? { way: wayOf(p.direction, "direction") } : {}) } as Rule
    }
  }
}

defineOp({
  name: "anim.rule",
  label: "Seguir una regla",
  kinds: { by: "type", of: RULE_KINDS },
  summary:
    "Algo sigue siempre a otra cosa, sin claves: le copia el sitio, el giro o el tamaño, no se aleja, no se hunde, la mira, se estira hasta ella, va por una curva, se pega a una superficie, no se sale de un plano. Vale para un objeto o para un hueso (`bone`). Van en orden, después de lo que se mueva por su cuenta, y se gradúan con `influence`, que también se anima: anim.tween { target, set: { \"copy.influence\": 0 } }. Si aquello de lo que depende cambia, cambia con ello.",
  params: {
    target: S.ref("Quién sigue la regla: un objeto, una cámara, una luz, un esqueleto."),
    type: S.enum(TYPES, "Cuál. Cada una lleva sus propios parámetros."),
    name: S.str("Nombre de la regla (por defecto, su tipo). Si ya tiene una así, la sustituye en su sitio.", { optional: true }),
    bone: S.str("Es cosa de este hueso, y no del esqueleto entero.", { optional: true }),
    influence: S.any("Cuánto manda, de 0 a 1. Un número, o una cuenta como las de anim.drive.", { optional: true }),
    start: S.num("Segundo en que empieza a mandar. Sin él, siempre.", { optional: true, min: 0 }),
    end: S.num("Segundo en que deja de mandar.", { optional: true, min: 0 }),
    fade: S.num("Segundos que tarda en entrar y en irse.", { optional: true, min: 0 }),
    index: S.int("En qué puesto va, si ya tiene otras: 0, la primera.", { optional: true, min: 0 }),
  },
  examples: Object.entries(RULE_KINDS).flatMap(([, k]) => k.examples?.slice(0, 1) ?? []),
  run(tx, p) {
    const o = tx.obj(p.target), had = o.motion?.rules ?? []
    if (p.bone !== undefined) { const names = rigObject(tx, o.id).rig.bones.map((b) => b.name); if (!names.includes(p.bone)) throw new KultureError("not_found", `"${o.id}" no tiene ningún hueso "${p.bone}".`, { path: "bone", hint: `Huesos: ${names.join(", ")}.${suggest(p.bone, names)}` }) }
    let name: string = p.name ?? p.type
    if (p.name === undefined && had.some((r) => r.name === name)) for (let n = 2; had.some((r) => r.name === name); n++) name = `${p.type}-${n}`
    const rule = ruleOf(tx, o, p, name), at = had.findIndex((r) => r.name === name), rest = had.filter((r) => r.name !== name), rules = [...rest]
    if (p.index !== undefined && p.index > rest.length) bad("index", `\`index\` va de 0 a ${rest.length}: "${o.id}" tiene ${rest.length} reglas más.`)
    rules.splice(p.index ?? (at >= 0 ? at : rest.length), 0, rule)
    tx.update(o.id, { motion: { ...o.motion, rules } })
    const loop = loopFrom(tx.state, { on: rule.bone === undefined ? "place" : "pose", of: "object", id: o.id })
    if (loop) chased(loop, Object.keys(p).find((k) => ["of", "to", "on", "at", "along"].includes(k)) ?? "target")
    follows(tx, o)
    tx.focus(o.id)
    // Lo que hace de verdad: dónde lo deja al empezar, a la mitad y al final
    const all = tx.state, long = timeLength(all), part = partOf(all, [o.id]), from = rule.start ?? 0, times = [...new Set([from + (rule.fade ?? 0), (from + Math.max(from, long)) / 2, Math.max(from, long)])], off = (t: number): Record<string, unknown> => {
      const a = stateAtTime(part, t), x = a.objects.get(o.id)!
      if (rule.bone !== undefined) { const q = evalPose(x.rig!.bones, x.rig!.pose), i = q.index.get(rule.bone)!, W = worldMatrix(a, x); return { t: r3(t), head: rv(m4.point(W, q.head[i])), tail: rv(m4.point(W, q.tail[i])) } }
      const d = m4.decompose(worldMatrix(a, x)); return { t: r3(t), position: rv(d.t), rotation: rv(d.r), ...(rule.type === "stretch" || (rule.type === "copy" && rule.what.includes("scale")) ? { scale: rv(d.s) } : {}) }
    }
    return { id: o.id, name, type: p.type, ...(rules.length > 1 ? { rules: rules.map((r) => r.name) } : {}), does: times.map(off), sceneLength: r3(long) }
  },
})

// ------------------------------------------------------------------ temblar

/** Temblores hechos: cuánto se aparta (metros), cuánto gira (grados), cuántas veces por segundo y lo menudo que va encima. */
const SHAKES: Record<string, { does: string; move: number; turn: number; rate: number; rough: number }> = {
  handheld: { does: "cámara en la mano: respira y cabecea un poco", move: 0.012, turn: 0.35, rate: 0.9, rough: 0.45 },
  walking: { does: "cámara al hombro de quien anda", move: 0.035, turn: 0.9, rate: 1.9, rough: 0.35 },
  quake: { does: "terremoto, explosión cerca", move: 0.07, turn: 1.6, rate: 9, rough: 0.6 },
  engine: { does: "motor en marcha: vibra deprisa y muy poco", move: 0.0025, turn: 0.12, rate: 22, rough: 0.5 },
  nervous: { does: "tiritar, un cristal que está a punto de romperse", move: 0.006, turn: 0.8, rate: 13, rough: 0.3 },
  breeze: { does: "algo ligero al viento", move: 0.02, turn: 4, rate: 0.7, rough: 0.5 },
}
defineOp({
  name: "anim.shake",
  label: "Temblar",
  summary: `Un temblor que no se repite, encima de lo que ya haga: cámara en mano, un golpe, un motor, algo al viento, una luz que titila. Con \`like\`, uno hecho: ${Object.entries(SHAKES).map(([k, v]) => `${k} (${v.does})`).join(", ")}. O a medida: cuánto se mueve, cuánto gira, y con \`set\`, cuánto se aparta cualquier otro valor. Entra y se va poco a poco con \`fade\`.`,
  params: {
    target: S.ref('Objeto, cámara o luz, o "scene".', { optional: true }),
    material: S.mat("En vez de `target`: un material.", { optional: true }),
    name: S.str("Nombre. Si ya tiene un movimiento así, lo sustituye.", { default: "temblor" }),
    like: S.enum(Object.keys(SHAKES), "Uno hecho.", { optional: true }),
    amount: S.num("Con `like`: cuántas veces más (2) o menos (0.5).", { default: 1, min: 0, max: 100 }),
    move: S.vec3("Metros que se aparta como mucho, por eje (o un número).", { optional: true }),
    turn: S.vec3("Grados que gira como mucho, sobre cada eje suyo (o un número).", { optional: true }),
    set: S.any("Otros valores, cuánto se apartan de lo suyo: { power: 40, \"bevel.width\": 0.01 }.", { optional: true }),
    rate: S.num("Cuántas veces por segundo va y viene.", { optional: true, min: 0.01, max: 200 }),
    rough: S.num("Cuánto temblor menudo lleva encima del gordo: 0 suave, 1 áspero.", { optional: true, min: 0, max: 1 }),
    seed: S.int("Otro temblor igual de fuerte.", { default: 1, min: 0, max: 1_000_000 }),
    start: S.num("Segundo en que empieza.", { default: 0, min: 0 }),
    end: S.num("Segundo en que para. Sin él, no para.", { optional: true, min: 0 }),
    duration: S.num("Cuánto dura, en vez de `end`.", { optional: true, min: 0 }),
    fade: S.any("Segundos que tarda en entrar y en irse: un número, o [al entrar, al irse].", { optional: true }),
  },
  examples: [{ target: "camara", like: "handheld" }, { target: "camara", like: "quake", start: 2, duration: 1.2, fade: [0.02, 1] }, { target: "bombilla", set: { power: 30 }, rate: 6 }],
  run(tx, p, given) {
    const w = ownerIn(tx, p), like = p.like ? SHAKES[p.like] : null, by: { [what: string]: number | readonly number[] } = {}, whole: string[] = [], was: { [what: string]: number } = {}
    if (p.end !== undefined && p.duration !== undefined) bad("duration", "Usa `end` o `duration`, no los dos.")
    if (w.of !== "object") for (const k of ["like", "move", "turn"]) if (given.has(k)) bad(k, `${w.of === "scene" ? "La escena" : "Un material"} no está en ningún sitio: tiemblan sus valores.`, { example: { set: w.of === "scene" ? { exposure: 0.3 } : { emissiveStrength: 2 } } })
    if (like || p.move) by.t = p.move ?? [1, 1, 1].map(() => like!.move * p.amount)
    if (like || p.turn) by.r = p.turn ?? [1, 1, 1].map(() => like!.turn * p.amount)
    if (p.set !== undefined) for (const [name, v] of flatSet(p.set)) {
      const { path, spec } = placeFor(tx, w, name), now = valueOf(thingOf(tx, w), path)
      if (placing(path)) bad(`set.${name}`, "El sitio y el giro van con `move` y `turn`.")
      if (!num(v) && !(Array.isArray(v) && v.every(num))) bad(`set.${name}`, "Es cuánto se aparta: un número.", { received: v })
      lands(tx, w, path, name, num(spec?.default) && num(v) ? spec!.default + v : v)
      if (now === undefined && num(spec?.default)) was[path] = spec!.default as number
      else if (typeof now !== "number" && !Array.isArray(now) && !(typeof now === "string" && now[0] === "#")) bad(`set.${name}`, `«${name}» no es un número: no puede temblar.`)
      by[path] = v as number
      if (isWhole(path, spec)) whole.push(path)
    }
    if (!Object.keys(by).length) bad("like", "Di cómo tiembla: `like`, o `move`, `turn` o `set`.", { hint: `Hechos: ${Object.keys(SHAKES).join(", ")}.` })
    const end = p.end ?? (p.duration !== undefined ? p.start + p.duration : LONGEST), f = p.fade ?? (end < LONGEST ? Math.min(0.3, (end - p.start) / 3) : 0), fade = num(f) ? [f, f] : f
    if (!(end > p.start) || end > LONGEST) bad("end", `Va del segundo ${r3(p.start)} al ${r3(end)}: tiene que acabar después de empezar.`)
    if (!Array.isArray(fade) || fade.length !== 2 || !fade.every((x) => num(x) && x >= 0)) bad("fade", "`fade` son segundos: un número, o [al entrar, al irse].", { received: p.fade })
    const shake = { by, rate: p.rate ?? like?.rate ?? 3, rough: p.rough ?? like?.rough ?? 0.4, seed: p.seed, fade: fade as [number, number] }
    putMotion(tx, w, withMove(thingOf(tx, w).motion, { name: p.name, start: p.start, end, ease: "linear", shake, ...(whole.length ? { whole } : {}), ...(Object.keys(was).length ? { was } : {}) }))
    if (w.of === "object") { follows(tx, tx.obj(w.id)); tx.focus(w.id) }
    return { ...tell(w), name: p.name, start: r3(p.start), ...(end < FOREVER ? { end: r3(end) } : { forever: true }), shakes: Object.fromEntries(Object.entries(by).map(([k, v]) => [nameOf(k), Array.isArray(v) ? v.map(sig) : sig(v as number)])), rate: shake.rate, sceneLength: r3(timeLength(tx.state)) }
  },
})
