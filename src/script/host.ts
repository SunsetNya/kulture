// Lo que un guion ve de Kulture: cada familia de operaciones es un grupo de funciones (mesh.box, object.transform…),
// más ask, bounds, find, group, check y log. Todo ocurre dentro de la transacción del lote: si algo falla, no se
// aplica nada.

import { isTime } from "../core/marks.ts"
import { KultureError, suggest } from "../core/errors.ts"
import { type Body, type OpDef, type Tx, allOps, habitual, kindParams } from "../core/ops.ts"
import { type Document, type Obj, descendants, evaluatedMesh, isShown, plainName, sceneBox, shownTriangles, textureMatrix, textureTriangles, worldBox, worldMatrix } from "../core/doc.ts"
import { type Spec, validate } from "../core/schema.ts"
import { boxCenter, boxSize, boxValid, m4, precisely, r3, v3, type Vec3 } from "../math/vec.ts"
import { Probe } from "../query/probe.ts"
import { vertexNormals } from "../mesh/edit.ts"
import { noise3 } from "../tex/noise.ts"
import { isLate } from "../side/ahead.ts"
import type { Expr, Stmt, ScriptError } from "./parse.ts"
import type { Fn, Problem, Meter } from "./run.ts"
import { lazily } from "../core/lazy.ts"

const askLater = lazily(import.meta.url)<typeof import("../query/ask.ts")>("../query/ask.ts")
const parseLater = lazily(import.meta.url)<typeof import("./parse.ts")>("./parse.ts")
const runLater = lazily(import.meta.url)<typeof import("./run.ts")>("./run.ts")
const std = lazily(import.meta.url)<typeof import("./std.ts")>("./std.ts")

export type ScriptOptions = { args?: unknown; seconds?: number; steps?: number; /** Cambios en la biblioteca, antes de empezar. */ library?: unknown }

const MAX_SOURCE = 200_000, MAX_OPS = 20_000, MAX_LOG = 200
/** Lo que un objeto sabe decir de sí mismo en cada momento del guion. */
const LIVE = ["size", "center", "min", "max", "kind", "parent", "visible", "verts", "faces", "materials", "children"]

/** El parámetro que se puede dar suelto, el primero: mesh.box("pata", {…}), object.transform(mesa, {…}). */
function mainParam(def: OpDef): string | null {
  // Lo que se cambia: `target`, o `id` en las que además tienen un `target` opcional (light.update). Lo que se copia: `source`. Lo que se llena: `in`
  for (const k of ["target", "id", "source", "in"]) if (def.params[k] && !def.params[k].optional) return k
  if (def.params.name && def.name.endsWith(".create")) return "name"
  // Lo que se trae de fuera se llama por su archivo: object.import("ArmChair_01", {…})
  if (def.params.file && !def.params.file.optional) return "file"
  for (const k of ["target", "id"]) if (def.params[k]) return k
  if (def.params.material && !def.params.material.optional) return "material"
  for (const k of ["name", "preset"]) if (k in def.params) return k
  return null
}

/**
 * Los parámetros que se pueden dar sueltos, en orden: el principal y los demás obligatorios. Si el principal ya va entre
 * llaves, lo suelto es el nombre: object.pile(frutas, { into }) o object.pile("fruta", { source: frutas, into }).
 */
function looseParams(def: OpDef, given: (key: string) => boolean): string[] {
  let main = mainParam(def)
  if (main && given(main) && def.params.name && !given("name")) main = "name"
  return main ? [main, ...Object.keys(def.params).filter((k) => k !== main && (!def.params[k].optional || def.loose?.includes(k)))] : []
}

/** Lo que ha contestado ask dentro de un guion. */
const asked = new WeakSet<object>()
const mark = (v: unknown): unknown => {
  if (v && typeof v === "object") {
    asked.add(v)
    for (const x of Object.values(v)) mark(x)
  }
  return v
}
/** Si un guion devuelve tal cual lo que le ha dicho ask, lo lee una IA: con milímetros basta. */
const legible = (v: unknown, inside = false): unknown => {
  if (typeof v === "number") return inside ? r3(v) : v
  if (!v || typeof v !== "object" || runLater().isRef(v)) return v
  const own = inside || asked.has(v)
  return Array.isArray(v) ? v.map((x) => legible(x, own)) : Object.fromEntries(Object.entries(v).map(([k, x]) => [k, legible(x, own)]))
}

/** Copia un valor del guion para una operación: ids en vez de objetos y ningún NaN. */
function plain(v: unknown, path: string, refs: string[], depth = 0): unknown {
  if (typeof v === "number") {
    if (!Number.isFinite(v)) throw new (parseLater().ScriptError)(`${path} vale ${v}: revisa la cuenta.`, -1)
    return v
  }
  if (runLater().isRef(v)) {
    refs.push(v.id)
    return v.id
  }
  if (typeof v === "function" || v instanceof runLater().Names) throw new (parseLater().ScriptError)(`${path} es una función y aquí hace falta un dato.`, -1)
  if (v === null || typeof v !== "object") return v
  if (depth > 20) throw new (parseLater().ScriptError)(`${path} tiene demasiados niveles.`, -1)
  if (Array.isArray(v)) return v.map((x, i) => plain(x, `${path}[${i}]`, refs, depth + 1))
  const out: Record<string, unknown> = {}
  for (const k of Object.keys(v)) if ((v as Record<string, unknown>)[k] !== undefined && !parseLater().FORBIDDEN.has(k)) out[k] = plain((v as Record<string, unknown>)[k], path ? `${path}.${k}` : k, refs, depth + 1)
  return out
}

/** El valor de una expresión que solo tiene datos escritos, para revisarla antes de ejecutar nada. */
export function literal(e: Expr): { v: unknown } | null {
  if (e.k === "lit") return { v: e.v }
  if (e.k === "un" && e.op === "-") {
    const a = literal(e.e)
    return a && typeof a.v === "number" ? { v: -a.v } : null
  }
  if (e.k === "arr") {
    const items = e.items.map(literal)
    return items.every((x) => x) ? { v: items.map((x) => x!.v) } : null
  }
  if (e.k === "obj") {
    const out: Record<string, unknown> = {}
    for (const p of e.props) {
      const v = typeof p.key === "string" && p.key !== "..." ? literal(p.v) : null
      if (!v) return null
      out[p.key as string] = v.v
    }
    return { v: out }
  }
  return null
}

/** Revisa la llamada a una operación sin ejecutarla: nombres de parámetros, los que faltan y los valores escritos. */
function checkCall(def: OpDef, args: Expr[]): Problem[] {
  const last = args.at(-1), o = last?.k === "obj" ? last : undefined, loose = o ? args.length - 1 : args.length
  const out: Problem[] = [], order = looseParams(def, (k) => !!o?.props.some((p) => p.key === k))
  // De qué clase es, si está escrita; si no, vale cualquier parámetro de cualquiera y su valor se mira al ejecutar
  const written = def.kinds && (o?.props.find((p) => p.key === def.kinds!.by)?.v ?? args.slice(0, loose)[order.indexOf(def.kinds.by)]), said = written && literal(written)?.v
  const specs: Record<string, Spec | null> = { ...def.params, ...(def.kinds && (typeof said === "string" && Object.hasOwn(def.kinds.of, said) ? kindParams(def.kinds, said) : Object.fromEntries(Object.values(def.kinds.of).flatMap((k) => Object.keys(k.params)).map((k) => [k, null])))) }, names = Object.keys(specs)
  if (loose && !order.length) return [{ message: `${def.name} recibe un solo argumento: { ${names.join(", ")} }.`, at: args[0].at }]
  if (loose > order.length + 1) return [{ message: `${def.name} se llama así: ${def.name}(${[...order, "{ parámetros }"].join(", ")}).`, at: args[order.length].at }]
  const given = new Set<string>(order.slice(0, loose))
  // Lo último puede ser un objeto con parámetros hecho aparte: eso se revisa al ejecutar
  let open = !o && loose > 0
  for (const p of o?.props ?? []) {
    if (typeof p.key !== "string" || p.key === "...") {
      open = true
      continue
    }
    given.add(p.key)
    const spec = specs[p.key]
    // Los que salen de lo que ya hay (las medidas de una figura, los valores de un bisel) se miran al ejecutar
    if (spec === null || (!spec && def.more)) continue
    if (!spec) {
      out.push({ message: `${def.name} no tiene el parámetro "${p.key}".`, at: p.at, hint: `Tiene: ${names.join(", ")}.${suggest(p.key, names)}` })
      continue
    }
    const v = literal(p.v)
    // El nombre de una marca vale como segundo: cuál es, se sabe al ejecutar
    if (v && v.v !== undefined && v.v !== null && !(typeof v.v === "string" && isTime(p.key, spec)))
      try {
        validate({ [p.key]: v.v }, { [p.key]: { ...spec, optional: true } as Spec })
      } catch (e) {
        if (e instanceof KultureError) out.push({ message: `${def.name}: ${e.message}`, at: p.at, hint: e.details.hint })
      }
  }
  const missing = names.filter((k) => specs[k] && !specs[k].optional && !given.has(k))
  if (missing.length && !open) out.push({ message: `${def.name}: falta ${missing.map((k) => `"${k}"`).join(" y ")}.`, at: args[0]?.at ?? -1, hint: missing.map((k) => specs[k]!.desc).join(" ") })
  return out
}

/** El texto de un guion y, detrás, el de su biblioteca: la posición de cada cosa dice de quién es. */
type Text = { source: string; books: { name: string; text: string; from: number }[] }
type Place = { line: number; column: number; source: string; library?: string }
function whereIn({ source, books }: Text, at: number): Place {
  const book = books.findLast((b) => at >= b.from)
  return book ? { ...parseLater().locate(book.text, at - book.from), library: book.name } : parseLater().locate(source, Math.max(0, at))
}
const lineOf = (p: Place): string => (p.library ? `Biblioteca "${p.library}", línea ${p.line}` : `Línea ${p.line}`)

/** Corre las posiciones de un trozo de programa. */
function shift<T>(node: T, by: number): T {
  if (Array.isArray(node)) for (const x of node) shift(x, by)
  else if (node && typeof node === "object") for (const k in node) {
    const v = node[k]
    if (k === "at" && typeof v === "number") (node as unknown as { at: number }).at = v + by
    else if (v && typeof v === "object") shift(v, by)
  }
  return node
}

/** Lo que lleva en la biblioteca un trozo, ya leído y con sus posiciones corridas. La de un proyecto son miles de líneas, y se leía entera en cada guion. */
const read = new Map<string, Stmt[]>()
function chapter(code: string, from: number): Stmt[] {
  const key = `${from} ${code}`
  let body = read.get(key)
  if (body) read.delete(key)
  else {
    body = shift(parseLater().parse(code), from)
    const odd = body.find((s) => s.k !== "func" && s.k !== "let")
    if (odd) throw new (parseLater().ScriptError)("En la biblioteca solo caben funciones y constantes.", odd.at - from, "Lo que hace cosas va en el guion.")
  }
  read.set(key, body)
  if (read.size > 64) read.delete(read.keys().next().value!)
  return body
}

/** Junta un guion con su biblioteca: lo de ella va primero y él, en un bloque dentro, así que puede llamar a algo suyo con el mismo nombre. */
function bind(source: string, library: Readonly<Record<string, string>> = {}): { program: Stmt[]; text: Text } {
  const text: Text = { source, books: [] }, shared: Stmt[] = []
  // Detrás del guion más largo que cabe, siempre en el mismo sitio: así lo leído vale para el siguiente
  let from = MAX_SOURCE + 1
  for (const [name, code] of Object.entries(library)) {
    text.books.push({ name, text: code, from })
    try {
      shared.push(...chapter(code, from))
    } catch (e) {
      if (e instanceof parseLater().ScriptError) throw explain(Object.assign(e, { at: Math.max(0, e.at) + from }), text)
      throw e
    }
    from += code.length + 1
  }
  try {
    const own = parseLater().parse(source)
    return { program: shared.length ? [...shared, { k: "block", body: own, at: 0 }] : own, text }
  } catch (e) {
    if (e instanceof parseLater().ScriptError) throw explain(e, text)
    throw e
  }
}

/** La biblioteca que queda al cambiarla con lo que llega en `do { library }`: { nombre: "código" }, o null para quitar una. */
function shelved(was: Readonly<Record<string, string>> | undefined, given: unknown): Readonly<Record<string, string>> | undefined {
  const example = { library: { medidas: "const cm = (n) => n / 100" } }
  if (typeof given !== "object" || given === null || Array.isArray(given)) throw new KultureError("bad_params", '`library` es { nombre: "código" }: funciones y constantes que tendrán todos los guiones de este proyecto.', { path: "library", example })
  const out: Record<string, string> = { ...was }
  for (const [name, code] of Object.entries(given)) {
    if (code === null) delete out[name]
    else if (typeof code !== "string" || !code.trim()) throw new KultureError("bad_params", `\`library.${name}\` es el texto de unas funciones, o null para quitarla.`, { path: `library.${name}`, example })
    else out[name] = code.replaceAll("\r\n", "\n")
  }
  const size = Object.values(out).reduce((s, x) => s + x.length, 0)
  if (size > MAX_SOURCE) throw new KultureError("bad_params", `La biblioteca es demasiado larga (${size} caracteres; máximo ${MAX_SOURCE}).`, { path: "library" })
  const same = Object.keys(out).length === Object.keys(was ?? {}).length && Object.entries(out).every(([k, v]) => was?.[k] === v)
  return same ? was : Object.keys(out).length ? out : undefined
}

/** Un fallo del guion como error de Kulture: con su línea, lo que valían las variables y por dónde se llegó. */
function explain(e: ScriptError, text: Text): KultureError {
  const inner = e.cause instanceof KultureError ? e.cause : null
  const where = whereIn(text, Math.max(0, e.at))
  const calls = e.calls.filter((c) => c !== e.at).slice(0, 5).map((c) => whereIn(text, c)).map((l) => `${l.library ? `biblioteca "${l.library}", ` : ""}línea ${l.line}: ${l.source.slice(0, 80)}`)
  const err = new KultureError(inner?.code ?? "script", `${lineOf(where)}: ${e.message}`, { ...inner?.details, ...(e.hint ? { hint: e.hint } : {}) })
  Object.assign(err.details, { line: where.line, ...(where.library ? { library: where.library } : {}), source: where.source, ...(calls.length ? { calledFrom: calls } : {}), ...(e.vars && Object.keys(e.vars).length ? { vars: e.vars } : {}) })
  return err
}

/** Prepara un guion para ejecutarlo como lote (ver `Body` en core/ops.ts). */
export function scriptBody(doc: Document, source: unknown, opts: ScriptOptions = {}): Body {
  const given = source, body: Body = (tx, run) => {
    if (opts.library !== undefined) {
      const library = shelved(tx.scene.library, opts.library)
      if (library !== tx.scene.library) tx.setScene({ library })
      if (source === undefined) source = "0" // solo se guarda la biblioteca: se revisa igual que con un guion
    }
    if (typeof source !== "string" || !source.trim()) throw new KultureError("bad_params", "`script` es el texto del guion.", { example: { script: 'for (const p of grid(2, 2, 0.8, 0.6)) mesh.cylinder("pata", { radius: 0.03, height: 0.7, at: p + [0, 0, 0.35] })' } })
    if (source.length > MAX_SOURCE) throw new KultureError("bad_params", `El guion es demasiado largo (${source.length} caracteres; máximo ${MAX_SOURCE}).`)
    const args = opts.args ?? {}
    if (typeof args !== "object" || args === null || Array.isArray(args)) throw new KultureError("bad_params", "`args` es un objeto: { ancho: 1.2, patas: 4 }.")
    let text: Text = { source, books: [] }
    try {
      const bound = bind(source, tx.scene.library), { program } = bound
      text = bound.text
      const s = new Session(doc, tx, run, new (runLater().Meter)(opts.steps ?? 20_000_000, Math.min(600, Math.max(1, opts.seconds ?? 120))))
      // Una copia: el guion puede escribir en ellos, y puede que haya que repetirlo (side/ahead.ts) o acordarse de con cuáles se pidió (core/redo.ts)
      const { problems, exec } = runLater().compile(program, { globals: s.globals(structuredClone(args) as Record<string, unknown>), meter: s.meter, live: (id, key) => s.live(id, key), liveKeys: LIVE })
      if (problems.length) {
        problems.sort((a, b) => a.at - b.at)
        const all = problems.slice(0, 20).map((p) => ({ ...whereIn(text, Math.max(0, p.at)), message: p.message, ...(p.hint ? { hint: p.hint } : {}) }))
        const err = new KultureError("script", `El guion tiene ${problems.length === 1 ? "un fallo" : `${problems.length} fallos`} y no se ha ejecutado. ${lineOf(all[0])}: ${all[0].message}`, { hint: all[0].hint })
        Object.assign(err.details, { line: all[0].line, ...(all[0].library ? { library: all[0].library } : {}), problems: all.map(({ column: _, ...p }) => p) })
        throw err
      }
      const value = exec()
      const out: Record<string, unknown> = {}
      if (value !== undefined) out.value = plain(legible(value), "El valor devuelto", [])
      if (s.lines.length) out.log = s.lines
      return out
    } catch (e) {
      if (e instanceof parseLater().ScriptError) throw explain(e, text)
      if (e instanceof RangeError && /call stack/i.test(e.message)) throw new KultureError("script", "El guion tiene demasiados niveles uno dentro de otro.", { hint: "Divide las expresiones largas en variables." })
      throw e
    }
  }
  return Object.assign(body, { asks: { script: given, ...opts } })
}

/** La página de ayuda del lenguaje: todo lo que hay, en una sola lectura. */
export const scriptHelp = () => ({
  summary: "do { script, args?, label?, look? } ejecuta un guion: JavaScript recortado donde cada operación es una función. Se revisa entero antes de empezar (los fallos de escritura salen todos juntos), se aplica entero o nada y es un solo paso del historial.",
  example: EXAMPLE,
  operations: {
    call: "familia.operación({ parámetros }): los mismos de help { topic: 'mesh.box' }. El objeto o el nombre se puede poner delante: mesh.box(\"tapa\", { size: [1, 1, 0.04] }), object.transform(mesa, { move: [2, 0, 0] })",
    result: "devuelve el objeto creado. Úsalo donde vaya un id. Sus medidas se leen al momento: x.size, x.center, x.min, x.max, x.faces, x.children, x.parent. Un nombre repetido crea pata, pata.2, pata.3…: guarda lo que devuelve la operación y no te equivocas",
    group: "group(\"silla\", { at, rotate, scale }, () => { … }) mete en un grupo lo que se cree dentro. Constrúyelo en el origen y colócalo con at y rotate. Lo que devuelva la función queda como campos: silla.asiento",
  },
  scene: {
    "ask(q)": "la acción ask: ask({ what: 'contacts' }), ask({ what: 'measure', a, b }), ask({ what: 'compare' }).score, ask({ what: 'critique' }).notes",
    "bounds(x)": "{ size, center, min, max } de un objeto, una lista o \"pata*\"",
    "onto(x, puntos, { from?, lift?, normals?, local? })": "los puntos, pegados a la superficie de x: venas, arrugas, costuras, cables o manchas que siguen la piel sin calcular nada. onto(\"brazo\", curve(pts, 6)) antes de dárselos a sculpt.stroke o mesh.tube; y con { local: true } para la máscara `spot`, que lee los puntos en los metros del objeto y no del mundo. from: [0, -1, 0], lo primero que se ve desde ese lado; lift, metros por fuera; normals: true devuelve { at, normal }",
    "shape(x, { modifiers? })": "la malla de x, punto a punto y en metros del mundo: { points, normals, faces: [[0, 1, 2, 3], …], regions: { tapa: [números de cara] } }. Para echar una cuenta en cada punto: mesh.reshape(x, { points: shape(x).points.map((p, i) => …) }), poner algo en cada cara, o hacer otra con mesh.build. En un componente, si x cambia (o se anima), se rehace",
    "find(\"pata*\"), exists(id)": "objetos por nombre",
    "check(condición, mensaje)": "si no se cumple, el guion falla y no se aplica nada: comprueba medidas y contactos sin mirar",
    "log(…), return valor": "llegan en la respuesta",
    args: "lo que se pasa en do { args }: const { ancho = 1.2, patas = 4 } = args",
  },
  math: {
    vectors: "las listas de números se operan: p + [0, 0, 1], dir * 0.5, -p. p.x p.y p.z. dot cross len norm dist lerp(a, b, t) rotate(p, grados, eje = \"z\", centro)",
    points: "ring(n, radio, z), grid(nx, ny, dx, dy): puntos centrados. curve(puntos, n, cerrada): curva suave por ellos. along(puntos, n, cerrada): n puestos a la misma distancia, { at, dir, t }",
    numbers: "range(n) range(a, b, paso) sum(lista) clamp lerp smoothstep rad deg PI TAU y las de Math, sueltas o con Math.",
    chance: "random() random(a, b) random(lista) noise(x, y, z) de −1 a 1: siempre iguales; seed(n) los cambia",
  },
  library: "do { library: { mano: \"function dedo(p, r) { … }\" } } guarda funciones y constantes en el proyecto, y desde entonces las tienen todos los guiones: no hace falta volver a mandarlas. Con el mismo nombre se cambia; con null se quita. En la consola: kulture run mano.js guion.js '{ args }'",
  language: "const let, function y =>, if for while do switch, for…of, desestructurar, ...resto, `plantillas ${x}`, ?. ??, y los métodos habituales de listas, textos, Object, Array y JSON. No hay class, new, this, import, async, try ni expresiones regulares.",
  tips: ["Una función por tipo de pieza y un group por objeto: se repite, se coloca y se cambia de una vez.", "Las piezas que se tocan se solapan 1–2 mm para que no quede rendija.", "Con dryRun: true se prueba sin tocar el documento."],
})
const EXAMPLE = `// Mesa con sillas alrededor
const { ancho = 1.8, fondo = 0.9, alto = 0.74, sillas = 6 } = args
const roble = material.create("roble", { preset: "wood" })
const pata = (p, h, r) => mesh.cylinder("pata", { radius: r, height: h, at: p + [0, 0, h / 2], material: roble })

const mesa = group("mesa", () => {
  const tapa = mesh.box("tapa", { size: [ancho, fondo, 0.04], at: [0, 0, alto - 0.02], material: roble })
  mesh.bevel(tapa, { width: 0.006, segments: 2 })
  for (const p of grid(2, 2, ancho - 0.16, fondo - 0.16)) pata(p, alto - 0.038, 0.03)
  return { tapa }
})
for (const p of ring(sillas, 1)) {
  const sitio = [p.x * (ancho / 2 + 0.3), p.y * (fondo / 2 + 0.3), 0]
  group("silla", { at: sitio, rotate: [0, 0, deg(atan2(-sitio.y, -sitio.x)) - 90] }, () => {
    mesh.box("asiento", { size: [0.42, 0.42, 0.03], at: [0, 0, 0.45], material: roble })
    mesh.box("respaldo", { size: [0.42, 0.03, 0.4], at: [0, -0.195, 0.66], material: roble })
    for (const q of grid(2, 2, 0.36)) pata(q, 0.436, 0.014)
  })
}
check(abs(mesa.max.z - alto) < 0.001, "la mesa no llega a su altura")
return { piezas: find("pata*").length }`

class Session {
  doc: Document
  tx: Tx
  run: Parameters<Body>[1]
  meter: Meter
  lines: string[] = []
  ops = 0
  /** Los grupos abiertos, con lo que se ha creado dentro de cada uno. */
  open: { id: string; made: string[] }[] = []

  constructor(doc: Document, tx: Tx, run: Parameters<Body>[1], meter: Meter) {
    this.doc = doc
    this.tx = tx
    this.run = run
    this.meter = meter
  }

  /** Llama a una operación. Devuelve su resultado, que vale como id de lo que creó o cambió. */
  op(def: OpDef, args: unknown[]): unknown {
    // Primero los sueltos (qué objeto, qué material) y al final, si hace falta, { parámetros }
    const last = args.at(-1), bag = typeof last === "object" && last !== null && !Array.isArray(last) && !runLater().isRef(last) ? (last as Record<string, unknown>) : null
    const order = looseParams(def, (k) => bag?.[k] !== undefined), n = bag ? args.length - 1 : args.length
    if (n && !order.length) throw new (parseLater().ScriptError)(`${def.name} recibe un solo argumento: { parámetros }.`, -1)
    if (n > order.length) throw new (parseLater().ScriptError)(`${def.name} se llama así: ${def.name}(${[...order, "{ parámetros }"].join(", ")}).`, -1, `Lo que sobra va por su nombre: ${Object.keys(def.params).filter((k) => !order.includes(k)).join(", ")}.`)
    if (++this.ops > MAX_OPS) throw new (parseLater().ScriptError)(`El guion hace más de ${MAX_OPS} operaciones y se ha parado.`, -1, "Divídelo en varios, o usa menos piezas con más detalle cada una.")
    const refs: string[] = []
    const p = plain(bag ?? {}, "", refs) as Record<string, unknown>
    for (let i = 0; i < n; i++) p[order[i]] = plain(args[i], order[i], refs)
    // Un objeto devuelto por una operación es ESE, aunque después se haya creado otro con el mismo nombre
    const done = this.run({ op: def.name, ...p }, new Set(refs))
    // Si cambió de nombre, quien lo tenga guardado lo sigue teniendo
    const subject = n ? args[0] : (args[0] as Record<string, unknown>)?.target
    if (runLater().isRef(subject) && typeof done.out.id === "string" && !this.tx.objects.has(subject.id) && this.tx.objects.has(done.out.id)) subject.id = done.out.id
    this.open.at(-1)?.made.push(...done.created)
    // Lo que aún no ha llegado de otro hilo se lee cuando alguien lo mire
    const out = isLate(done.out) ? done.out : (plain(done.out, "", []) as Record<string, unknown>)
    return typeof out.id === "string" ? runLater().markRef(out) : out
  }

  /** Un campo de un objeto, medido ahora mismo. */
  live(id: string, key: string): unknown {
    const o = this.tx.obj(id)
    this.tx.trial?.saw(o.id)
    if (key === "kind") return o.kind
    if (key === "visible") return isShown(this.tx.state, o)
    if (key === "materials") return [...o.materials]
    if (key === "parent") return o.parent ? runLater().markRef({ id: o.parent }) : null
    if (key === "children") return descendants(this.tx.state, o.id).filter((c) => c.parent === o.id).map((c) => runLater().markRef({ id: c.id }))
    if (key === "verts" || key === "faces") return o.mesh ? evaluatedMesh(o)[key === "verts" ? "nv" : "nf"] : 0
    return this.measure(worldBox(this.tx.state, o), id)[key as "size"]
  }
  measure(box: ReturnType<typeof worldBox>, what: string): { size: Vec3; center: Vec3; min: Vec3; max: Vec3 } {
    if (!boxValid(box)) throw new (parseLater().ScriptError)(`"${what}" no tiene geometría que medir.`, -1)
    return { size: boxSize(box), center: boxCenter(box), min: [...box.min], max: [...box.max] }
  }
  /** Ids de lo que se pida: un objeto, un texto (vale *), o una lista. */
  /** Con qué tocar la superficie de un objeto tal como está ahora. */
  private probes = new Map<string, { of: Obj; where: string; probe: Probe }>()
  private probe(o: Obj): Probe {
    const world = worldMatrix(this.tx.state, o), where = world.join(), known = this.probes.get(o.id)
    if (known?.of === o && known.where === where) return known.probe
    const t = shownTriangles(o), probe = new Probe(t.positions, t.normals, world)
    // Solo la última de cada objeto: guardar una por cada sitio donde ha estado se come la memoria
    this.probes.set(o.id, { of: o, where, probe })
    return probe
  }

  ids(v: unknown): string[] {
    const seen = (id: string): string => (this.tx.trial?.saw(id), id)
    if (runLater().isRef(v)) return [seen(v.id)]
    if (Array.isArray(v)) return v.flatMap((x) => this.ids(x))
    if (typeof v !== "string") throw new (parseLater().ScriptError)("Hace falta un objeto, su id o una lista.", -1)
    if (!v.includes("*")) return [seen(this.tx.obj(this.tx.named(v)).id)]
    const re = new RegExp(`^${v.split("*").map((x) => plainName(x).replace(/[.-]/g, "\\$&")).join(".*")}$`)
    // En un componente, solo entre lo suyo: las patas de las demás sillas no cuentan
    return [...this.tx.objects.keys()].filter((id) => re.test(id) && (!this.tx.trial || this.tx.trial.own(id))).map(seen)
  }

  globals(args: Record<string, unknown>): Map<string, unknown> {
    const { tx, meter } = this
    const g = new Map<string, unknown>()
    const { functions, math } = std().library(meter)
    for (const [k, v] of Object.entries(functions)) g.set(k, v)
    g.set("Math", new (runLater().Names)("Math", math))
    // Cada familia de operaciones
    const families = new Map<string, Record<string, unknown>>()
    for (const def of allOps()) {
      const [family, name] = def.name.split(".")
      if (!families.has(family)) families.set(family, {})
      families.get(family)![name] = (...a: unknown[]) => this.op(def, a)
    }
    const defs = new Map(allOps().map((d) => [d.name, d]))
    // curve.create es una operación y curve(puntos, n), la función de siempre: las dos conviven
    for (const [family, members] of families) g.set(family, new (runLater().Names)(family, members, { call: functions[family as keyof typeof functions] as Fn | undefined, check: (m, a) => checkCall(defs.get(`${family}.${m}`)!, a), instead: (m) => {
      if (m === "group") return 'Se hace con la función group: const mesa = group("mesa", () => { … }).'
      const other = habitual(m)
      return other && `Eso lo hace ${other.name}: ${other.summary}`
    } }))

    const log = (...a: unknown[]) => {
      if (this.lines.length < MAX_LOG) this.lines.push(a.map((v) => (typeof v === "number" ? String(Math.round(v * 1e6) / 1e6) : runLater().str(v))).join(" ").slice(0, 500))
      else if (this.lines.length === MAX_LOG) this.lines.push("… (no se guardan más líneas)")
    }
    g.set("log", log)
    g.set("print", log)
    g.set("console", new (runLater().Names)("console", { log, warn: log, error: log, info: log }))
    g.set("args", args)
    g.set("check", (ok: unknown, message?: unknown) => {
      if (!ok) throw new (parseLater().ScriptError)(`No se cumple: ${message === undefined ? "la comprobación" : runLater().str(message)}`, -1)
    })
    g.set("noise", (x: unknown, y: unknown = 0, z: unknown = 0) => {
      const p = Array.isArray(x) ? x : [x, y, z]
      if (!p.every((v) => typeof v === "number")) throw new (parseLater().ScriptError)("noise necesita números o un punto.", -1)
      return noise3(p[0], p[1] ?? 0, p[2] ?? 0, 1)
    })
    g.set("ask", (q: unknown) => {
      const refs: string[] = [], query = plain(typeof q === "string" ? { what: q } : q, "", refs) as Record<string, any>
      const name = (v: unknown) => (typeof v === "string" && !refs.includes(v) ? this.tx.named(v) : v)
      for (const k of ["id", "object", "a", "b"]) query[k] = typeof query[k]?.object === "string" ? { ...query[k], object: name(query[k].object) } : name(query[k])
      for (const k of Object.keys(query)) if (query[k] === undefined) delete query[k]
      for (const v of [query.id, query.object, query.object?.object, query.a, query.a?.object, query.b, query.b?.object]) if (typeof v === "string" && tx.objects.has(v)) tx.trial?.saw(v)
      return mark(plain(precisely(() => askLater().ask(Object.create(this.doc, { state: { value: tx.state } }), query)), "", []))
    })
    g.set("bounds", (v: unknown) => {
      const ids = this.ids(v)
      if (ids.length === 1) return this.measure(worldBox(tx.state, tx.obj(ids[0])), ids[0])
      return this.measure(sceneBox(tx.state, ids.flatMap((id) => [id, ...descendants(tx.state, id).map((o) => o.id)])), ids.join(", "))
    })
    g.set("shape", (v: unknown, how?: unknown) => {
      const ids = this.ids(v), set = plain(how ?? {}, "", []) as { modifiers?: boolean }, bad = Object.keys(set).find((k) => k !== "modifiers")
      if (ids.length !== 1) throw new (parseLater().ScriptError)('shape se usa así: const m = shape("roca"). De un solo objeto de malla.', -1)
      if (bad) throw new (parseLater().ScriptError)(`shape no tiene "${bad}".`, -1, "Tiene: modifiers (false, su malla sin ellos).")
      const o = tx.meshObj(ids[0]), m = set.modifiers === false ? o.mesh : evaluatedMesh(o), W = worldMatrix(tx.state, o), back = m4.normalMatrix(W), N = vertexNormals(m)
      meter.size(m.nv, -1)
      meter.size(m.nf, -1)
      meter.tick((m.nv + m.nf) * 2, -1)
      tx.trial?.saw(o.id)
      const point = (i: number): number[] => m4.point(W, [m.P[i * 3], m.P[i * 3 + 1], m.P[i * 3 + 2]]), regions: Record<string, number[]> = {}, faces = Array.from({ length: m.nf }, (_, f) => { const r = m.regions[m.FR[f]]; if (r) (regions[r] ??= []).push(f); return Array.from(m.FV.subarray(m.FO[f], m.FO[f + 1])) })
      return { points: Array.from({ length: m.nv }, (_, i) => point(i)), normals: Array.from({ length: m.nv }, (_, i) => v3.norm(m4.dir(back, [N[i * 3], N[i * 3 + 1], N[i * 3 + 2]]))), faces, regions }
    })
    g.set("onto", (v: unknown, points: unknown, how?: unknown) => {
      const ids = this.ids(v), isPoint = (p: unknown): p is Vec3 => Array.isArray(p) && p.length === 3 && p.every((x) => typeof x === "number"), one = isPoint(points), list = (one ? [points] : points) as Vec3[], known = ["from", "lift", "normals", "local"]
      if (ids.length !== 1 || !Array.isArray(list) || !list.length || !list.every(isPoint)) throw new (parseLater().ScriptError)('onto se usa así: onto("mano", [[x, y, z], …]) o con un solo punto.', -1, "Primero, un objeto de malla; después, los puntos del mundo que hay que pegar a su piel.")
      const lost = list.findIndex((p) => !p.every(Number.isFinite))
      if (lost >= 0) throw new (parseLater().ScriptError)(`En onto, el punto ${one ? "" : `${lost} `}sale [${list[lost].join(", ")}]: alguna cuenta no da un número.`, -1)
      if (how !== undefined && how !== null && (typeof how !== "object" || Array.isArray(how))) throw new (parseLater().ScriptError)("Lo tercero de onto va entre llaves: { from: [0, -1, 0], lift: 0.001 }.", -1)
      const set = plain(how ?? {}, "", []) as { from?: Vec3; lift?: number; normals?: boolean; local?: boolean }, bad = Object.keys(set).find((k) => !known.includes(k))
      if (bad) throw new (parseLater().ScriptError)(`onto no tiene "${bad}".`, -1, `Tiene: ${known.join(", ")}.${suggest(bad, known)}`)
      if ((set.from !== undefined && (!isPoint(set.from) || v3.len(set.from) < 1e-12)) || (set.lift !== undefined && typeof set.lift !== "number")) throw new (parseLater().ScriptError)("En onto, `from` es una dirección [x, y, z] y `lift`, metros.", -1)
      if (set.local && (set.lift || set.normals)) throw new (parseLater().ScriptError)("En onto, `local` da los puntos para una máscara: no va con `lift` ni `normals`.", -1)
      meter.tick(list.length * 20, -1)
      const o = tx.meshObj(ids[0]), probe = this.probe(o), box = worldBox(tx.state, o), from = set.from ? v3.norm(set.from) : null, lift = set.lift ?? 0, texture = set.local ? { P: textureTriangles(o).positions, to: textureMatrix(tx.state, o) } : null
      tx.trial?.saw(o.id)
      if (!from && list.length > 8) probe.many()
      const done = list.map((p) => {
        // Visto desde un lado, lo primero que se encuentra viniendo de fuera de su caja; si por ahí no pasa, o sin lado, lo más cercano
        const far = from ? Math.max(0, ...[0, 1, 2, 3, 4, 5, 6, 7].map((c) => v3.dot(v3.sub([c & 1 ? box.max[0] : box.min[0], c & 2 ? box.max[1] : box.min[1], c & 4 ? box.max[2] : box.min[2]], p), from))) + 1e-3 : 0, hit = (from && probe.cast(v3.add(p, v3.scale(from, far)), v3.neg(from))) || probe.nearest(p)
        if (!hit) throw new (parseLater().ScriptError)(`"${o.id}" no tiene superficie donde pegar nada.`, -1)
        // Las máscaras leen la forma en reposo, sin mover, girar ni posar: el mismo punto del mismo triángulo, allí
        if (texture) { const w = [1 - hit.u - hit.v, hit.u, hit.v], t = hit.tri * 9; return m4.point(texture.to, [0, 1, 2].map((a) => w[0] * texture.P[t + a] + w[1] * texture.P[t + 3 + a] + w[2] * texture.P[t + 6 + a]) as Vec3) }
        const at = v3.add(hit.point, v3.scale(hit.normal, lift))
        return set.normals ? { at, normal: hit.normal } : at
      })
      return one ? done[0] : done
    })
    g.set("find", (v: unknown) => (v === undefined ? [...tx.objects.keys()].filter((id) => !tx.trial || tx.trial.own(id)) : this.ids(v)).map((id) => runLater().markRef({ id })))
    g.set("exists", (v: unknown) => tx.objects.has(runLater().isRef(v) ? v.id : tx.named(runLater().str(v))))
    g.set("group", (name: unknown, a: unknown, b?: unknown) => {
      const fn = (typeof a === "function" ? a : b) as Fn, set = typeof a === "function" ? {} : (plain(a ?? {}, "", []) as Record<string, unknown>)
      if (typeof name !== "string" || typeof fn !== "function") throw new (parseLater().ScriptError)('group se usa así: const mesa = group("mesa", () => { … }), o group("mesa", { at: [1, 0, 0], rotate: [0, 0, 90] }, () => { … }).', -1)
      const known = ["at", "rotate", "scale"]
      for (const k of Object.keys(set)) if (!known.includes(k)) throw new (parseLater().ScriptError)(`group no tiene "${k}".`, -1, `Tiene: ${known.join(", ")}.${suggest(k, known)}`)
      const ref = this.op(defs.get("object.empty")!, [name, {}]) as { id: string } & Record<string, unknown>
      delete ref.children
      this.open.push({ id: ref.id, made: [] })
      const value = fn(ref)
      // Si lo que se ha hecho dentro se ha quedado con el grupo, cada uno colgaría del otro y no se acabaría nunca de subir. Y puede que el grupo ya no esté
      const above = new Set<string>(), { made } = this.open.pop()!
      for (let up = tx.objects.get(ref.id)?.parent; up; up = tx.objects.get(up)?.parent) above.add(up)
      if (tx.objects.has(ref.id)) for (const id of made) if (tx.objects.get(id)?.parent === null) {
        if (above.has(id)) throw new (parseLater().ScriptError)(`"${id}" se ha hecho dentro del grupo "${ref.id}" y a la vez lo lleva dentro.`, -1, "Haz uno de los dos fuera del otro, o dale otro nombre: el grupo ya existe mientras se hace lo de dentro.")
        tx.update(id, { parent: ref.id })
        tx.adopted.add(id)
      }
      if (Object.keys(set).length) this.op(defs.get("object.transform")!, [ref, { set: { position: set.at, rotation: set.rotate, scale: set.scale } }])
      // Lo que devuelva la función queda a mano: mesa.tapa
      if (value && typeof value === "object" && !Array.isArray(value) && !runLater().isRef(value)) for (const [k, v] of Object.entries(value)) if (k !== "id" && !LIVE.includes(k)) ref[k] = v
      return ref
    })

    // Lo imprescindible de JavaScript
    const own = (v: unknown, f: string) => (v && typeof v === "object" && !(v instanceof runLater().Names) ? (v as Record<string, unknown>) : (() => { throw new (parseLater().ScriptError)(`${f} necesita un objeto.`, -1) })())
    g.set("Object", new (runLater().Names)("Object", {
      keys: (o: unknown) => Object.keys(own(o, "Object.keys")),
      values: (o: unknown) => Object.values(own(o, "Object.values")),
      entries: (o: unknown) => Object.entries(own(o, "Object.entries")),
      assign: (o: unknown, ...more: unknown[]) => {
        const out = own(o, "Object.assign")
        if (runLater().isRef(out)) throw new (parseLater().ScriptError)("Los objetos de la escena no se cambian así.", -1)
        for (const m of more) for (const [k, v] of Object.entries(own(m ?? {}, "Object.assign"))) if (!parseLater().FORBIDDEN.has(k)) out[k] = v
        return out
      },
      fromEntries: (l: unknown) => Object.fromEntries((Array.isArray(l) ? l : []).filter((e) => Array.isArray(e) && !parseLater().FORBIDDEN.has(runLater().str(e[0]))).map(([k, v]) => [runLater().str(k), v])),
    }))
    const array = (n: unknown, f?: unknown) => {
      const len = typeof n === "number" ? n : Array.isArray(n) || typeof n === "string" ? n.length : (n as { length?: number })?.length
      if (typeof len !== "number" || len < 0 || !Number.isInteger(len)) throw new (parseLater().ScriptError)("Una lista necesita una longitud entera: Array.from({ length: 5 }, (_, i) => i).", -1)
      meter.size(len, -1)
      const from = typeof n === "object" || typeof n === "string" ? (n as ArrayLike<unknown>) : []
      return Array.from({ length: len }, (_, i) => (typeof f === "function" ? (f as Fn)(from[i], i) : from[i]))
    }
    g.set("Array", new (runLater().Names)("Array", { from: array, isArray: (v: unknown) => Array.isArray(v), of: (...a: unknown[]) => a }, { call: (...a: unknown[]) => (a.length === 1 ? array(a[0]) : a) }))
    g.set("Number", new (runLater().Names)("Number", { isFinite: (v: unknown) => Number.isFinite(v), isInteger: (v: unknown) => Number.isInteger(v), isNaN: (v: unknown) => Number.isNaN(v), parseFloat: (s: unknown) => parseFloat(runLater().str(s)), EPSILON: Number.EPSILON, MAX_SAFE_INTEGER: Number.MAX_SAFE_INTEGER }, { call: (v: unknown) => (typeof v === "string" || typeof v === "boolean" ? Number(v) : v) }))
    g.set("String", new (runLater().Names)("String", {}, { call: (v: unknown) => runLater().str(v) }))
    g.set("Boolean", new (runLater().Names)("Boolean", {}, { call: (v: unknown) => !!v }))
    g.set("JSON", new (runLater().Names)("JSON", { stringify: (v: unknown) => JSON.stringify(plain(v, "", [])), parse: (s: unknown) => JSON.parse(runLater().str(s)) }))
    g.set("Infinity", Infinity)
    g.set("NaN", NaN)
    return g
  }
}
