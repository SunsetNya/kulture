// Componentes: un guion con parámetros que se queda en la escena. Lo que hace cuelga de un grupo que recuerda la receta, así que se cambia un número y
// se rehace; sus copias la comparten. El guion se ejecuta aparte, alrededor del origen y con lo de fuera visto desde el componente: hasta que no
// acaba bien, en la escena no cambia nada. Lo que se haya tocado a mano en sus piezas se vuelve a poner.

import { type Mat4, type Vec3, boxCenter, boxSize, boxValid, m4, rv, v3 } from "../math/vec.ts"
import { type Component, type Recipe, describeComponent, handmade, samePaint, sameShape, siblings, valuesOf } from "../core/component.ts"
import { Document, type Material, type Obj, type State, descendants, nextRev, sceneBox, slug, worldMatrix } from "../core/doc.ts"
import { KultureError } from "../core/errors.ts"
import { linkedTo } from "../core/live.ts"
import { motionRefs, railsOf } from "../core/motion.ts"
import { makers } from "../core/time.ts"
import { Tx, afterEach, defineOp, runOp } from "../core/ops.ts"
import { S } from "../core/schema.ts"
import { reparent } from "../core/tree.ts"
import { KINDS, recipeOf } from "../script/library.ts"
import { aboutIn, checkArgs, readKnobs } from "../script/recipe.ts"
import { isPromised } from "../side/ahead.ts"
import { lazily } from "../core/lazy.ts"

const host = lazily(import.meta.url)<typeof import("../script/host.ts")>("../script/host.ts")

/** De lo que cuelga lo de fuera mientras se ejecuta un guion: pone la escena como se ve desde el componente. */
const WORLD = "\u0000fuera"
const near = (a: Mat4, b: Mat4): boolean => a.every((v, i) => Math.abs(v - b[i]) <= 1e-9 * (1 + Math.abs(v)))

/** Todo lo que necesita, de una manera o de otra, algo de `inside`: no puede servir para hacerlo. */
function leaning(state: State, inside: ReadonlySet<string>): Set<string> {
  const out = new Set<string>(), on = (id: string | null | undefined): boolean => !!id && (inside.has(id) || out.has(id))
  for (let more = true; more; ) {
    more = false
    for (const o of state.objects.values()) if (!inside.has(o.id) && !out.has(o.id) && [o.parent, o.skin?.rig, isPromised(o, "source") ? null : o.source?.guide?.id, ...linkedTo(o.modifiers), ...motionRefs(o.motion), ...railsOf(o.motion), ...(o.component?.reads.map((r) => r.id) ?? [])].some(on)) {
      out.add(o.id)
      more = true
    }
  }
  return out
}

type Built = { pieces: Obj[]; paints: Material[]; reads: string[]; warnings: string[]; value?: unknown; log?: unknown }
/** Ejecuta la receta en una escena aparte, con el componente en el origen y vacío. `seen`: con lo de fuera donde queda visto desde él. */
function make(tx: Tx, me: Obj, recipe: Recipe, args: Record<string, unknown>, inside: ReadonlySet<string>, seen: boolean): Built {
  const old = me.component, hidden = leaning(tx.state, inside), objects = new Map<string, Obj>(), mine = new Set(old?.paints)
  if (seen) {
    const { t, r, s } = m4.decompose(m4.invert(worldMatrix(tx.state, me)))
    objects.set(WORLD, { id: WORLD, name: WORLD, kind: "empty", parent: null, t, r, s, visible: true, modifiers: [], materials: [], smooth: 30, tags: [], by: tx.agent, rev: 0, meshRev: 0 })
  }
  for (const o of tx.objects.values()) {
    if (o.id === me.id || inside.has(o.id) || hidden.has(o.id)) continue
    objects.set(o.id, seen && !o.parent ? (tx.ahead?.amend(o, { parent: WORLD }) ?? { ...o, parent: WORLD }) : o)
    if (mine.size) for (const m of o.materials) mine.delete(m)
  }
  objects.set(me.id, { ...me, parent: null, t: [0, 0, 0], r: [0, 0, 0], s: [1, 1, 1], visible: true, component: undefined, motion: undefined })
  // Los materiales que solo usa él se vuelven a hacer, con el mismo nombre
  const materials = new Map([...tx.materials].filter(([id]) => !mine.has(id))), base: State = { objects, materials, scene: tx.scene }, trial = new Tx(base, tx.agent), reads = new Set<string>(), ids = new Map<string, string[]>()
  for (const [id, was] of Object.entries(old?.made ?? {})) ids.set(slug(was.name), [...(ids.get(slug(was.name)) ?? []), id])
  trial.trial = { ids, taken: new Set([...tx.objects.keys()].filter((id) => !objects.has(id))), looking: false, own: (id) => !objects.has(id), saw: (id) => { if (id !== me.id && id !== WORLD && objects.has(id)) reads.add(id) } }
  const doc = new Document(), out = host().scriptBody(doc, recipe.script, { args, seconds: 60 })(trial, (raw, exact) => runOp(trial, base, raw, "La operación", exact))

  const no = (what: string, hint?: string): never => { throw new KultureError("outside", `El guion de "${me.id}" ${what}: un componente solo hace y cambia lo suyo.`, { path: "script", hint: hint ?? "Haz eso fuera, con otra operación, o copia dentro lo que necesites (object.duplicate)." }) }
  if (trial.sceneTouched) no("cambia los ajustes de la escena (fondo, cámara activa…)")
  for (const [id, was] of objects) {
    if (id === me.id || id === WORLD) continue
    const is = trial.objects.get(id)
    if (!is) no(`borra "${id}"`)
    else if (is !== was && !(sameShape(is, was) && [is.parent, is.t, is.r, is.s, is.visible, is.materials].every((v, i) => JSON.stringify(v) === JSON.stringify([was.parent, was.t, was.r, was.s, was.visible, was.materials][i])))) no(`cambia "${id}"`)
  }
  for (const [id, was] of materials) if (trial.materials.get(id) !== was) no(`cambia el material "${id}"`, "Dale otro nombre al suyo: material.create.")
  const pieces = [...trial.objects.values()].filter((o) => !objects.has(o.id)).map((o) => (o.parent ? o : { ...o, parent: me.id })), own = new Set(pieces.map((o) => o.id))
  for (const o of pieces) if (o.parent !== me.id && !own.has(o.parent!)) no(`cuelga "${o.id}" de "${o.parent}"`)
  return { pieces, paints: [...trial.materials.values()].filter((m) => !materials.has(m.id)), reads: [...reads].filter((id) => tx.objects.has(id)), warnings: trial.warnings, ...out }
}

export type Rebuilt = { pieces: number; kept: string[]; value?: unknown; log?: unknown }
/** Hace (o rehace) lo que lleva dentro un componente. Lo cambiado a mano que se puede volver a poner, se vuelve a poner. */
export function rebuild(tx: Tx, id: string, recipe: Recipe, args: Record<string, unknown>, force = false): Rebuilt {
  const me = tx.obj(id), old = me.component, all = descendants(tx.state, id), hand = old ? handmade(me, all) : null, inside = new Set(all.map((o) => o.id)), values = valuesOf({ recipe, args })
  if (hand?.shapes.length && !force) throw new KultureError("edited", `${hand.shapes.slice(0, 6).map((x) => `"${x}"`).join(", ")} de "${id}" ${hand.shapes.length > 1 ? "se han editado" : "se ha editado"} a mano: al rehacerlo se perdería.`, { path: "target", hint: "Con force: true se rehace igual. Para que dure, haz ese cambio en el guion (component.update { script }), o suéltalo de él: component.detach." })
  const placed = !near(worldMatrix(tx.state, me), m4.identity())
  let b = make(tx, me, recipe, values, inside, placed && !!old?.reads.length)
  if (placed && b.reads.length && !old?.reads.length) b = make(tx, me, recipe, values, inside, true)
  for (const r of b.reads) tx.trial?.saw(r)
  for (const w of b.warnings) if (!tx.warnings.includes(w)) tx.warnings.push(w)

  // Los materiales: si otro ya tenía uno igual (sus hermanos), el mismo
  const paint = new Map<string, string>()
  for (const m of b.paints) {
    const like = [...tx.materials.values()].find((x) => samePaint(x, m) && slug(x.name) === slug(m.name))
    if (!like) {
      tx.materials.set(m.id, m)
      tx.materialsTouched.add(m.id)
    }
    paint.set(m.id, like?.id ?? m.id)
  }

  // Lo que se le ha colgado sin ser suyo se queda, en su sitio respecto a lo que lo lleva
  const extra = new Map<string, Obj>()
  for (const o of hand?.extra ?? []) for (const x of [o, ...descendants(tx.state, o.id)]) extra.set(x.id, x)
  const next = new Set(b.pieces.map((o) => o.id)), made: Record<string, Obj> = {}
  for (const o of all) if (!next.has(o.id) && !extra.has(o.id) && tx.objects.has(o.id)) {
    tx.forget(o.id)
    tx.touched.delete(o.id)
    tx.removed.add(o.id)
  }
  for (const p of b.pieces) {
    const was = tx.objects.get(p.id), now: Obj = { ...p, materials: p.materials.map((m) => paint.get(m) ?? m), by: was?.by ?? tx.agent }, rev = nextRev()
    // Si no ha cambiado de forma sigue siendo la misma malla: quien la mira no la vuelve a pedir
    const same = was && was.smooth === now.smooth && sameShape(was, now), o: Obj = same ? { ...was, parent: now.parent, t: now.t, r: now.r, s: now.s, visible: now.visible, materials: now.materials, tags: now.tags, motion: now.motion, light: now.light, camera: now.camera, component: now.component, source: now.source, rev } : { ...now, rev, meshRev: rev }
    // Quien le haya puesto otro nombre se lo encuentra; por el del guion se sabe cuál es
    made[p.id] = { ...o, name: p.name }
    tx.objects.set(p.id, was ? { ...o, name: was.name } : o)
    tx.touched.add(p.id)
    tx.removed.delete(p.id)
  }

  const kept: string[] = []
  for (const x of extra.values()) {
    // Colgaba de una pieza que ya no está: del componente
    const home = x.parent && (tx.objects.has(x.parent) || extra.has(x.parent)) ? x.parent : id
    if (home !== x.parent) tx.warnings.push(`"${x.id}" colgaba de "${x.parent}", que ya no está: ahora cuelga de "${id}".`)
    tx.objects.set(x.id, home === x.parent ? x : { ...x, parent: home, rev: nextRev() })
    tx.removed.delete(x.id)
  }
  for (const [piece, patch] of hand?.patches ?? []) {
    const o = made[piece], was = old!.made[piece]
    if (!o) continue
    // Lo movido, lo mismo que se movió: la lámpara apartada diez centímetros sigue apartada diez aunque la mesa sea más alta
    const { t, r, s, ...rest } = patch
    tx.update(piece, { ...rest, ...(t ? { t: v3.add(o.t, v3.sub(t as Vec3, was.t)) } : {}), ...(r ? { r: v3.add(o.r, v3.sub(r as Vec3, was.r)) } : {}), ...(s ? { s: o.s.map((v, i) => (v * s[i]) / (was.s[i] || 1)) as Vec3 } : {}) })
    kept.push(piece)
  }
  for (const piece of hand?.gone ?? []) if (made[piece]) {
    tx.remove(piece)
    kept.push(piece)
  }

  const inv = m4.invert(worldMatrix(tx.state, me)), used = new Set(old?.paints.length ? [...tx.objects.values()].flatMap((o) => o.materials) : []), paints = [...new Set(paint.values())]
  for (const m of old?.paints ?? []) if (!used.has(m) && !paints.includes(m)) tx.materials.delete(m)
  tx.update(id, { component: { recipe, args, made, paints, reads: b.reads.map((r) => ({ id: r, rev: tx.obj(r).rev, matrix: m4.mul(inv, worldMatrix(tx.state, tx.obj(r))) })) } })
  return { pieces: b.pieces.length, kept, ...(b.value !== undefined ? { value: b.value } : {}), ...(b.log !== undefined ? { log: b.log } : {}) }
}

// Con sus parámetros animados se rehace en cada instante, aparte: el documento no se toca
makers.component = (state, id, args, why) => {
  const tx = new Tx(state, "kulture"), c = tx.obj(id).component!
  try {
    rebuild(tx, id, c.recipe, { ...args }, true)
  } catch (e) {
    // Un guion que no admite un valor de en medio: quien lo pide decide qué se ve ahí
    if (e instanceof KultureError) return why?.(e.message), state
    throw e
  }
  return { objects: new Map(tx.objects), materials: tx.materials, scene: state.scene }
}

// Lo que mira algo de fuera se rehace si eso cambia. Lo que no se pueda rehacer se queda como está, y se dice una vez
afterEach.push((tx) => {
  let any = false
  for (let round = 0, more = true; more && round < 4; round++) {
    more = false
    for (const o of [...tx.objects.values()]) {
      const c = tx.objects.get(o.id)?.component
      if (!c?.reads.length) continue
      const inv = m4.invert(worldMatrix(tx.state, o)), where = (id: string): { id: string; rev: number; matrix: Mat4 } => ({ id, rev: tx.obj(id).rev, matrix: m4.mul(inv, worldMatrix(tx.state, tx.obj(id))) })
      if (c.reads.every((r) => { const x = tx.objects.get(r.id); return x?.rev === r.rev && near(r.matrix, where(r.id).matrix) })) continue
      more = any = true
      try {
        rebuild(tx, o.id, c.recipe, { ...c.args })
      } catch (e) {
        if (!(e instanceof KultureError)) throw e
        tx.warnings.push(`"${o.id}" no se ha podido rehacer y sigue como estaba. ${e.message}`)
        tx.update(o.id, { component: { ...c, stale: e.message, reads: c.reads.flatMap((r) => (tx.objects.has(r.id) ? [where(r.id)] : [])) } })
      }
    }
  }
  return any
})

// ------------------------------------------------------------------ operaciones

const scriptSpec = S.str("Guion que lo hace, como en do { script }, construido alrededor del origen y apoyado en z = 0. Sus parámetros son lo que coge de args: const { alto = 0.9, patas = 4 } = args. Lo que convenga saber de ellos, en comentarios al principio: // alto: 0.4..2 altura del respaldo.")
const paramsSpec = S.any("Lo mismo que esos comentarios, aparte: { alto: { min: 0.4, max: 2, about: \"altura del respaldo\" }, color: { options: [\"rojo\", \"azul\"] } }.", { optional: true })
const argsSpec = S.any("Valores de sus parámetros: { alto: 1.1 }. Los que no se digan, los del guion.", { optional: true })

function answer(tx: Tx, id: string, r: Rebuilt): Record<string, unknown> {
  const o = tx.obj(id), box = sceneBox(tx.state, [id, ...descendants(tx.state, id).map((d) => d.id)])
  return { id, ...describeComponent(tx.state, o), ...(boxValid(box) ? { size: rv(boxSize(box)), center: rv(boxCenter(box)) } : {}), ...(r.kept.length ? { kept: r.kept } : {}), ...(r.value !== undefined ? { value: r.value } : {}), ...(r.log !== undefined ? { log: r.log } : {}) }
}
const instance = (tx: Tx, name: string, path: string): Obj & { component: Component } => {
  const o = tx.obj(name)
  if (!o.component) throw new KultureError("wrong_kind", `"${o.id}" no es un componente.`, { path, hint: "Se hacen con component.create { name, script }. ask { what: 'scene' } dice cuáles hay." })
  return o as Obj & { component: Component }
}

defineOp({
  name: "component.create",
  label: "Crear componente",
  summary:
    "Un objeto hecho por un guion con parámetros que se queda en la escena: cambias `alto` y se rehace, y sus copias (object.duplicate, o `like`) lo comparten. Para lo que se repite con otras medidas o quieras poder retocar: sillas, ventanas, estanterías, escaleras, vallas. Si el guion mira algo de fuera (una curva, una mesa) y eso cambia, se rehace solo.",
  params: {
    name: S.str("Nombre; su id sale de aquí.", { optional: true }),
    script: { ...scriptSpec, optional: true },
    kind: S.enum([...KINDS], "En vez de `script`, uno ya hecho: help { topic: 'component' } dice qué parámetros tiene cada uno.", { optional: true }),
    like: S.ref("En vez de `script`: otro como este componente, con los mismos valores salvo los que digas.", { optional: true }),
    args: argsSpec,
    params: paramsSpec,
    about: S.str("Para qué sirve, en una frase.", { optional: true }),
    at: S.vec3("Punto del mundo donde va su [0, 0, 0].", { default: [0, 0, 0] }),
    rotate: S.vec3("Rotación en grados [x, y, z].", { default: [0, 0, 0] }),
    parent: S.ref("Objeto del que cuelga.", { optional: true }),
  },
  examples: [
    { kind: "chair", name: "silla", args: { height: 0.95, slats: 5, wood: "walnut" }, at: [1, 0, 0] },
    { name: "taburete", script: "const { alto = 0.6, patas = 4 } = args\nmesh.cylinder('asiento', { radius: 0.17, height: 0.03, at: [0, 0, alto - 0.015] })\nfor (const p of ring(patas, 0.12)) mesh.cylinder('pata', { radius: 0.014, height: alto - 0.02, at: p + [0, 0, alto / 2 - 0.01] })", params: { alto: { min: 0.3, max: 1.2 }, patas: { min: 3, max: 8 } } },
    { like: "taburete", args: { alto: 0.75 }, at: [0.6, 0, 0] },
  ],
  run(tx, p) {
    if ([p.script, p.like, p.kind].filter((x) => x !== undefined).length !== 1) throw new KultureError("bad_params", "Di cómo se hace, de una sola manera: `kind` (uno ya hecho), `script`, o `like` con otro componente igual.", { path: "script", hint: `Ya hechos: ${KINDS.join(", ")}.` })
    if (p.like && (p.params || p.about)) throw new KultureError("bad_params", "Con `like`, la receta es la del otro: cámbiala con component.update.", { path: p.params ? "params" : "about" })
    const model = p.like && instance(tx, p.like, "like"), parent = p.parent ? tx.obj(p.parent).id : null
    const o = tx.add({ name: p.name ?? p.kind ?? model?.name ?? "componente", kind: "empty", t: p.at, r: p.rotate })
    if (parent) reparent(tx, o.id, parent)
    let recipe: Recipe = model?.component.recipe
    if (p.kind) {
      // Todos los hechos igual son de la misma familia; si a la que hay le han cambiado el guion, esta es otra
      const own = recipeOf(p.kind), all = [...tx.objects.values()].flatMap((x) => x.component?.recipe ?? [])
      recipe = all.find((x) => x.script === own.script && x.id.replace(/\.\d+$/, "") === own.id)!
      for (let n = 1; !recipe; n++) { const id = n > 1 ? `${own.id}.${n}` : own.id; if (!all.some((x) => x.id === id)) recipe = n > 1 ? { ...own, id } : own }
      if (p.params || p.about) recipe = { ...recipe, params: readKnobs(recipe.script, p.params), about: p.about ?? recipe.about }
    }
    if (!recipe) {
      const taken = new Set([...tx.objects.values()].map((x) => x.component?.recipe.id))
      let id = o.id
      for (let n = 2; taken.has(id); n++) id = `${o.id}.${n}`
      const params = readKnobs(p.script, p.params), about = p.about ?? aboutIn(p.script, params)
      recipe = { id, script: p.script, params, ...(about ? { about } : {}) }
    }
    const r = rebuild(tx, o.id, recipe, { ...model?.component.args, ...checkArgs(recipe.params, p.args) })
    tx.focus(o.id)
    return answer(tx, o.id, r)
  },
})

defineOp({
  name: "component.update",
  label: "Cambiar componente",
  summary:
    "Cambia los parámetros de un componente y lo rehace en su sitio. Con `script` o `params` cambia la receta, y con ella todos los hechos igual (salvo con `only`). Lo que hayas movido, pintado, ocultado o colgado de sus piezas se conserva.",
  params: {
    target: S.ref("Componente. Con varios (una lista, un rango o un comodín), a cada uno."),
    args: argsSpec,
    script: { ...scriptSpec, optional: true },
    params: paramsSpec,
    about: S.str("Para qué sirve.", { optional: true }),
    only: S.bool("Cambiar la receta solo en este: deja de compartirla.", { default: false }),
    reset: S.bool("Olvidar los valores que se le dieron y volver a los del guion, salvo los de `args`.", { default: false }),
    force: S.bool("Rehacerlo aunque haya piezas con la forma editada a mano: eso se pierde.", { default: false }),
  },
  examples: [{ target: "silla", args: { alto: 1.1 } }, { target: "silla*", args: { color: "#7a2e2e" } }],
  run(tx, p) {
    const o = instance(tx, p.target, "target"), c = o.component, recast = p.script !== undefined || p.params !== undefined || p.about !== undefined
    if (!recast && p.args === undefined && !p.reset && !p.force && !p.only) throw new KultureError("bad_params", "Di qué cambia: `args`, `script` o `params`.", { hint: `"${o.id}" tiene: ${JSON.stringify(valuesOf(c))}.` })
    let recipe = c.recipe
    if (recast || p.only) {
      const script = p.script ?? recipe.script
      // Lo que ya se sabía de cada parámetro sigue valiendo, si el guion lo sigue usando
      const found = readKnobs(script, undefined), known = Object.fromEntries(Object.entries(recipe.params).filter(([k]) => found[k]).map(([k, v]) => { const { default: was, ...rest } = v; return [k, { ...rest, ...(p.script === undefined && was !== undefined ? { default: was } : {}) }] }))
      const said = Object.fromEntries(Object.entries(p.params ?? {}).map(([k, v]) => [k, v !== null && typeof v === "object" && !Array.isArray(v) ? { ...known[k], ...v } : { ...known[k], default: v }]))
      const params = readKnobs(script, { ...known, ...said }), about = p.about ?? (p.script && aboutIn(p.script, params)) ?? recipe.about
      recipe = { id: recipe.id, script, params, ...(about ? { about } : {}) }
      if (p.only) { const taken = new Set([...tx.objects.values()].map((x) => x.component?.recipe.id)); for (let n = 2; taken.has(recipe.id); n++) recipe = { ...recipe, id: `${c.recipe.id}.${n}` } }
    }
    /** Sus valores, sin los de parámetros que ya no existen. */
    const carry = (x: Component): Record<string, unknown> => {
      const gone = Object.keys(x.args).filter((k) => !recipe.params[k])
      if (gone.length) tx.warnings.push(`El guion ya no usa ${gone.map((k) => `\`${k}\``).join(", ")}: "${o.id}" lo olvida.`)
      return Object.fromEntries(Object.entries(x.args).filter(([k]) => recipe.params[k]))
    }
    const r = rebuild(tx, o.id, recipe, { ...(p.reset ? {} : carry(c)), ...checkArgs(recipe.params, p.args) }, p.force)
    const others = recast && !p.only ? siblings(tx.state, recipe).filter((x) => x.id !== o.id) : []
    for (const x of others) rebuild(tx, x.id, recipe, carry(x.component!), p.force)
    tx.focus(o.id)
    return { ...answer(tx, o.id, r), ...(others.length ? { also: others.map((x) => x.id) } : {}) }
  },
})

defineOp({
  name: "component.detach",
  label: "Soltar componente",
  summary: "Deja un componente como un grupo normal con sus piezas: ya no se rehace. Para retocar a mano la forma de lo que hizo el guion.",
  params: { target: S.ref("Componente. Con varios, a cada uno.") },
  examples: [{ target: "silla" }],
  run(tx, p) {
    const o = instance(tx, p.target, "target")
    tx.update(o.id, { component: undefined })
    tx.focus(o.id)
    return { id: o.id, pieces: Object.keys(o.component.made).length }
  },
})
