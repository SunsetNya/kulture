// Cuentas que mandan en la escena: «la rueda gira lo que anda el coche». Se escriben en el lenguaje de los guiones, con lo mismo que hay en ellos
// (sin, clamp, lerp, listas que se suman como vectores…) y unas pocas preguntas más: dónde está algo, cuánto está doblado un hueso, qué segundo es.
// Una cuenta es función del instante: no guarda nada, así que se puede pedir cualquier fotograma en cualquier orden.

import { type Mat4, type Vec3, m4, v3 } from "../math/vec.ts"
import type { Expr, Stmt, ScriptError } from "../script/parse.ts"
import { type Problem, Meter, Names, compile } from "../script/run.ts"
import { noise3 } from "../tex/noise.ts"
import { KultureError } from "./errors.ts"
import type { Value } from "./motion.ts"
import { pace, readPace } from "./pace.ts"
import { lazily } from "./lazy.ts"

const parseLater = lazily(import.meta.url)<typeof import("../script/parse.ts")>("../script/parse.ts")
const stdLater = lazily(import.meta.url)<typeof import("../script/std.ts")>("../script/std.ts")

/** Lo que una cuenta puede preguntar de la escena en un instante. `t`: el segundo; en las preguntas, otro instante si se dice. */
export type Eyes = {
  readonly t: number
  /** De quién es la cuenta, y lo que valdría sin ella. */
  readonly me: string
  readonly value: Value | undefined
  /** De qué escena es: lo que ya se ha sumado de ella (travel) se guarda. */
  readonly of: object
  /** El espacio de un objeto en el mundo; null si no existe. */
  world(id: string, t: number): Mat4 | null
  /** El centro de lo que ocupa. */
  center(id: string, t: number): Vec3 | null
  /** Un punto de un hueso: 0 su cabeza, 1 su punta. */
  bone(id: string, bone: string, u: number, t: number): Vec3 | null
  /** Los grados que está doblado un hueso, o los que gira sobre uno de sus ejes. */
  bend(id: string, bone: string, axis: string | undefined, t: number): number | null
  /** Un valor suyo, por su nombre. `of`: de un objeto, de un material o de la escena. */
  get(of: "object" | "material" | "scene", id: string, what: string, t: number): Value | undefined
  mark(name: string): number | null
  /** Lo que suena en la escena en ese segundo: cuánto, o los golpes que lleva y lo que hace del último. `id`: un sonido; sin él, todos. null: no hay ninguno que se llame así. */
  hear(what: "level" | "hits", id: string | undefined, band: string | readonly [number, number], t: number): number | { count: number; ago: number } | null
}

/** De quién depende una cuenta: de dónde está algo, de su pose, de lo que ocupa o de uno de sus valores. */
export type Ref = { readonly on: "place" | "pose" | "body" | "value"; readonly of: "object" | "material" | "scene"; readonly id: string; readonly what?: string }
export type Formula = {
  readonly refs: readonly Ref[]
  /** ¿Entra en la cuenta el segundo que es? */
  readonly timed: boolean
  exec(eyes: Eyes): unknown
}

/** Las preguntas, qué dicen de quién depende y para qué son. */
const ASKS: { readonly [name: string]: { readonly on: Ref["on"]; readonly does: string } } = {
  pos: { on: "place", does: "pos('caja'): dónde está su origen, [x, y, z] del mundo; pos('caja').z; pos('caja', time - 0.2), dónde estaba hace dos décimas" },
  rot: { on: "place", does: "rot('puerta'): su giro en el mundo, en grados [x, y, z]" },
  scale: { on: "place", does: "scale('globo'): su tamaño en el mundo, [x, y, z]" },
  center: { on: "body", does: "center('caja'): el centro de lo que ocupa" },
  dist: { on: "place", does: "dist('a', 'b'): metros entre dos objetos, o entre un objeto y un punto" },
  speed: { on: "place", does: "speed('coche'): metros por segundo a los que va" },
  travel: { on: "place", does: "travel('coche'): metros que lleva andados desde el segundo 0 (una rueda gira travel / radio)" },
  bone: { on: "pose", does: "bone('ana', 'mano.r'): dónde está un hueso; con un número más, por dónde: 0 su cabeza, 1 su punta" },
  bend: { on: "pose", does: "bend('ana', 'antebrazo.r'): grados que está doblado; con un eje, 'x', los que gira sobre él" },
  gesture: { on: "value", does: "gesture('cara', 'sonrisa'): cuánto está puesta una forma clave, de 0 a 1" },
  get: { on: "value", does: "get('lampara', 'power'), get('caja', 'bevel.width'): cualquier valor de otro objeto, con el nombre con el que se anima" },
  mat: { on: "value", does: "mat('pantalla', 'emissiveStrength'): un valor de un material" },
}
/** Las que preguntan por lo que suena. */
const HEARS: { readonly [name: string]: string } = {
  sound: "sound('musica'): cuánto suena en ese instante, de 0 a 1; sound('musica', 'low'), solo los graves (low, mid, high, o [desde, hasta] en hercios); sound(), todo lo que haya",
  beat: "beat('musica', 'low'): 1 justo en cada golpe, y se apaga en un cuarto de segundo",
  beats: "beats('musica', 'low'): cuántos golpes van: beats('musica') % 2 va alternando",
}
/** ¿Hay en ese texto una cuenta que escucha? Entonces, lo que suena también cambia lo que se ve. */
export const LISTENS = /\b(sound|beats?)\s*\(/
/** Lo que se puede usar en una cuenta además de lo de los guiones, para la ayuda. */
export const FORMULA_HELP: Readonly<Record<string, string>> = {
  value: "lo que valdría sin la cuenta (en position, su sitio en el mundo): value + 0.1", time: "el segundo de la escena", self: "él mismo: pos(self) en un valor que no sea su sitio",
  ...Object.fromEntries(Object.entries(ASKS).map(([k, v]) => [k, v.does])), ...HEARS, "scene": "scene('sunElevation'): un valor de la escena",
  mark: "mark('golpe'): el segundo de una marca", remap: "remap(x, a, b, c, d): lleva x de [a, b] a [c, d], sin salirse", ease: "ease(x, 'cubic-out'): el ritmo de anim.tween, de 0 a 1", noise: "noise(time * 2): va y viene sin repetirse, de −1 a 1",
}

let now: Eyes
const meter = new Meter(1, 1), num = (v: unknown): v is number => typeof v === "number"
const point = (v: unknown): v is number[] => Array.isArray(v) && v.length === 3 && v.every(num)
const fail = (message: string, hint?: string): never => { throw new (parseLater().ScriptError)(message, -1, hint) }
const when = (t: unknown): number => (t === undefined ? now.t : num(t) ? Math.max(0, t) : fail("El instante es un número: los segundos de la escena."))
const there = <T>(v: T | null | undefined, id: unknown): T => v ?? fail(`"${String(id)}" ya no existe.`)
const placeOf = (id: unknown, t: number): Vec3 => { if (point(id)) return id as unknown as Vec3; const w = there(typeof id === "string" ? now.world(id, t) : null, id); return [w[12], w[13], w[14]] }

const heard = <W extends "level" | "hits">(what: W, id: unknown, band: unknown, t: unknown): W extends "level" ? number : { count: number; ago: number } => {
  if (id !== undefined && id !== null && typeof id !== "string") return fail("Di el sonido por su nombre: sound('musica'). Sin nombre, todos.")
  if (band !== undefined && typeof band !== "string" && !(Array.isArray(band) && band.length === 2 && band.every(num))) return fail("El trozo es 'low', 'mid', 'high' o [desde, hasta], en hercios.")
  return (now.hear(what, (id as string | null) ?? undefined, (band as string | [number, number] | undefined) ?? "all", when(t)) ?? fail(`No hay ningún sonido «${String(id)}».`)) as ReturnType<typeof heard<W>>
}

/** Los nombres que ve una cuenta: los de los guiones que no guardan nada (sin azar, que cambiaría según se pidiera) y las preguntas. */
const globals: Map<string, unknown> = (() => {
  const { functions, math } = stdLater().library(meter), { random: _r, seed: _s, ...plain } = functions, { random: _q, ...sums } = math, std = plain.dist as (a: unknown, b: unknown) => number
  const g = new Map<string, unknown>(Object.entries(plain))
  g.set("Math", new Names("Math", sums))
  const add = (o: Record<string, unknown>): void => { for (const [k, v] of Object.entries(o)) g.set(k, v) }
  add({
    pos: (id: unknown, t?: unknown) => [...placeOf(id, when(t))],
    rot: (id: string, t?: unknown) => [...m4.decompose(there(now.world(id, when(t)), id)).r],
    scale: (id: string, t?: unknown) => { const w = there(now.world(id, when(t)), id); return [0, 4, 8].map((k) => Math.hypot(w[k], w[k + 1], w[k + 2])) },
    center: (id: string, t?: unknown) => [...there(now.center(id, when(t)), id)],
    dist: (a: unknown, b: unknown, t?: unknown) => (typeof a === "string" || typeof b === "string" ? v3.dist(placeOf(a, when(t)), placeOf(b, when(t))) : std(a, b)),
    speed: (id: string, t?: unknown) => { const at = when(t), h = 1 / 240, a = Math.max(0, at - h); return v3.dist(placeOf(id, a), placeOf(id, at + h)) / (at + h - a) },
    travel: (id: string, t?: unknown) => trodden(id, when(t)),
    bone: (id: string, name: string, u: unknown = 0, t?: unknown) => [...(now.bone(id, name, num(u) ? u : 0, when(t)) ?? fail(`"${id}" no tiene ningún hueso «${name}».`))],
    bend: (id: string, name: string, axis?: string, t?: unknown) => now.bend(id, name, axis, when(t)) ?? fail(`"${id}" no tiene ningún hueso «${name}».`),
    gesture: (id: string, name: string, t?: unknown) => now.get("object", id, `morphs.${name}`, when(t)) ?? fail(`"${id}" no tiene ninguna forma clave «${name}».`),
    get: (id: string, what: string, t?: unknown) => copied(now.get("object", id, what, when(t)) ?? fail(`"${id}" no tiene ningún «${what}».`)),
    mat: (id: string, what: string, t?: unknown) => copied(now.get("material", id, what, when(t)) ?? fail(`El material "${id}" no tiene ningún «${what}».`)),
    scene: (what: string, t?: unknown) => copied(now.get("scene", "", what, when(t)) ?? fail(`La escena no tiene ningún «${what}».`)),
    sound: (id?: unknown, band?: unknown, t?: unknown) => heard("level", id, band, t),
    beat: (id?: unknown, band?: unknown, t?: unknown) => { const { ago } = heard("hits", id, band, t); return ago < 1 ? Math.exp(-ago / 0.09) : 0 },
    beats: (id?: unknown, band?: unknown, t?: unknown) => heard("hits", id, band, t).count,
    mark: (name: string) => now.mark(name) ?? fail(`No hay ninguna marca «${name}».`),
    remap: (x: unknown, a: unknown, b: unknown, c: unknown = 0, d: unknown = 1) => { if (![x, a, b, c, d].every(num)) return fail("remap necesita cinco números: remap(x, a, b, c, d)."); const u = b === a ? ((x as number) >= (b as number) ? 1 : 0) : Math.min(1, Math.max(0, ((x as number) - (a as number)) / ((b as number) - (a as number)))); return (c as number) + ((d as number) - (c as number)) * u },
    ease: (x: unknown, how: unknown = "smooth") => (num(x) ? pace(eases.get(how) ?? remember(how), x) : fail("ease necesita un número de 0 a 1.")),
    noise: (x: unknown, y: unknown = 0, z: unknown = 0) => { const p = point(x) ? x : [x, y, z]; return p.every(num) ? noise3(p[0] as number, p[1] as number, p[2] as number, 1) : fail("noise necesita números o un punto.") },
  })
  return g
})()
const eases = new Map<unknown, ReturnType<typeof readPace>>()
const remember = (how: unknown): ReturnType<typeof readPace> => { const p = readPace(how); if (eases.size > 200) eases.clear(); eases.set(how, p); return p }
const copied = (v: Value): unknown => (Array.isArray(v) ? [...v] : v)

/** Lo que lleva andado algo, a pasos de 1/60 s. Lo ya sumado de una escena se guarda: el fotograma siguiente solo añade el suyo. */
const paths = new WeakMap<object, Map<string, { sums: number[]; last: Vec3 }>>()
function trodden(id: string, t: number): number {
  const key = now.of, all = paths.get(key) ?? new Map<string, { sums: number[]; last: Vec3 }>(), STEP = 1 / 60
  paths.set(key, all)
  let p = all.get(id)
  if (!p) all.set(id, (p = { sums: [0], last: placeOf(id, 0) }))
  const n = Math.floor(t / STEP + 1e-9)
  while (p.sums.length <= n) { const next = placeOf(id, p.sums.length * STEP); p.sums.push(p.sums[p.sums.length - 1] + v3.dist(p.last, next)); p.last = next }
  const at = n * STEP
  return p.sums[n] + (t - at > 1e-9 ? v3.dist(placeOf(id, at), placeOf(id, t)) : 0)
}

/** Recorre un programa. */
function walk(node: unknown, visit: (n: any) => void): void {
  if (!node || typeof node !== "object") return
  if (Array.isArray(node)) { for (const x of node) walk(x, visit); return }
  if ("k" in node) visit(node)
  for (const v of Object.values(node)) if (v && typeof v === "object") walk(v, visit)
}
/** Los sitios del texto donde se nombra un objeto o un material. */
function namesIn(program: Stmt[]): { id: string; at: number; of: "object" | "material"; on: Ref["on"]; what?: string }[] {
  const out: ReturnType<typeof namesIn> = []
  walk(program, (n: Expr) => {
    if (n.k !== "call" || n.f.k !== "id" || !Object.hasOwn(ASKS, n.f.name)) return
    const name = n.f.name, { on } = ASKS[name], both = name === "dist" ? n.args.slice(0, 2) : n.args.slice(0, 1), second = n.args[1]
    const what = on === "value" ? (second?.k === "lit" && typeof second.v === "string" ? (name === "gesture" ? `morphs.${second.v}` : second.v) : "*") : undefined
    for (const a of both) if (a.k === "lit" && typeof a.v === "string") out.push({ id: a.v, at: a.at, of: name === "mat" ? "material" : "object", on, ...(what !== undefined ? { what } : {}) })
      else if (a.k === "id" && a.name === "self") out.push({ id: "", at: -1, of: "object", on, ...(what !== undefined ? { what } : {}) })
  })
  return out
}

const made = new Map<string, Formula>()
/** Una cuenta lista para echarla. Si está mal escrita, se queja diciendo dónde. */
export function formulaOf(text: string, path = "formula"): Formula {
  const had = made.get(text)
  if (had) return had
  const example = { formula: "dist('coche', [0, 0, 0]) / 0.3 * 57.3" }, bad = (p: Problem): never => { throw new KultureError("bad_params", `La cuenta «${text.length > 90 ? `${text.slice(0, 90)}…` : text}» no se entiende: ${p.message}`, { path, received: text, hint: p.hint ?? `Lo que hay, además de lo de los guiones: ${Object.keys(FORMULA_HELP).join(", ")}.`, example }) }
  if (typeof text !== "string" || !text.trim()) throw new KultureError("bad_params", "Una cuenta es un texto: \"pos('coche').x * 2\".", { path, received: text, example })
  if (text.length > 20_000) throw new KultureError("bad_params", "Esa cuenta es demasiado larga: hasta 20 000 letras.", { path })
  let program: Stmt[]
  try { program = parseLater().parse(text) } catch (e) { if (e instanceof parseLater().ScriptError) return bad({ message: e.message, at: e.at, hint: e.hint }); throw e }
  const last = program.at(-1)
  if (!last) return bad({ message: "está vacía.", at: 0 })
  if (last.k === "expr") program[program.length - 1] = { k: "return", e: last.e, at: last.at }
  const names = namesIn(program)
  const listens = LISTENS.test(text)
  let timed = listens, loose: string | null = null
  walk(program, (n: Expr) => {
    if (n.k === "id" && n.name === "time") timed = true
    // A quién se pregunta se tiene que saber sin echar la cuenta: así se puede decir si dos cosas se persiguen
    if (n.k === "call" && n.f.k === "id" && Object.hasOwn(ASKS, n.f.name)) for (const a of n.f.name === "dist" ? n.args.slice(0, 2) : n.args.slice(0, 1)) if (!(a.k === "lit" || a.k === "arr" || (a.k === "id" && a.name === "self") || (n.f.name === "dist" && a.k === "call"))) loose ??= n.f.name
  })
  if (loose) return bad({ message: `en ${loose}(…), di el objeto por su id, entre comillas.`, at: 0 })
  const live = new Map(globals), clock = { time: 0 as unknown, value: undefined as unknown, self: "" as unknown }
  // Las tres palabras que cambian en cada fotograma se leen de una variable suya, no de la lista de nombres
  const wrapped: Stmt[] = [{ k: "let", const: false, at: 0, decls: ["time", "value", "self"].map((name) => ({ to: { k: "id" as const, name, at: 0 }, v: { k: "call" as const, f: { k: "id" as const, name: `~${name}`, at: 0 }, args: [], opt: false, at: 0 } })) }, { k: "block", body: program, at: 0 }]
  for (const k of ["time", "value", "self"] as const) live.set(`~${k}`, () => clock[k])
  const { problems, exec } = compile(wrapped, { globals: live, meter })
  if (problems.length) return bad(problems[0])
  // `scene('…')` no nombra a nadie, pero depende de un valor suyo
  const refs: Ref[] = names.map(({ id, of, on, what }) => ({ on, of, id, ...(what !== undefined ? { what } : {}) }))
  walk(program, (n: Expr) => { if (n.k === "call" && n.f.k === "id" && n.f.name === "scene") refs.push({ on: "value", of: "scene", id: "", what: n.args[0]?.k === "lit" ? String(n.args[0].v) : "*" }) })
  if (listens) refs.push({ on: "value", of: "scene", id: "", what: "sounds" })
  const formula: Formula = {
    refs, timed: timed || names.some((x) => x.on === "place" && /\btravel\b/.test(text)),
    exec(eyes) {
      const was = now, had = { ...clock }
      now = eyes
      clock.time = eyes.t; clock.value = eyes.value !== undefined && Array.isArray(eyes.value) ? [...eyes.value] : eyes.value; clock.self = eyes.me
      meter.left = 2_000_000
      meter.deadline = Infinity
      try { return exec() } finally { now = was; Object.assign(clock, had) }
    },
  }
  if (made.size > 5000) made.clear()
  made.set(text, formula)
  return formula
}

/** La misma cuenta con otros nombres de objetos o de materiales. */
export function renamed(text: string, to: (id: string, of: "object" | "material") => string): string {
  let program: Stmt[]
  try { program = parseLater().parse(text) } catch { return text }
  let out = text
  for (const { id, at, of } of namesIn(program).sort((a, b) => b.at - a.at)) {
    const next = at < 0 ? id : to(id, of), quote = text[at]
    if (next === id) continue
    // Entre sus comillas, tal como se escribió
    let end = at + 1
    while (end < text.length && text[end] !== quote) end += text[end] === "\\" ? 2 : 1
    out = `${out.slice(0, at)}${JSON.stringify(next)}${out.slice(end + 1)}`
  }
  return out
}

/** La misma cuenta con otra marca, o con su segundo en vez de ella (un número). La misma si no la nombra. */
export function remarked(text: string, name: string, to: string | number): string {
  let program: Stmt[]
  if (!text.includes(name)) return text
  try { program = parseLater().parse(text) } catch { return text }
  const at: { from: number; end: number }[] = []
  walk(program, (n: Expr) => {
    if (n.k !== "call" || n.f.k !== "id" || n.f.name !== "mark") return
    const a = n.args[0]
    if (a?.k !== "lit" || a.v !== name) return
    let end = a.at + 1
    while (end < text.length && text[end] !== text[a.at]) end += text[end] === "\\" ? 2 : 1
    // Un número ocupa el sitio de la llamada entera
    at.push(typeof to === "string" ? { from: a.at, end: end + 1 } : { from: n.f.at, end: text.indexOf(")", end) + 1 })
  })
  return at.sort((a, b) => b.from - a.from).reduce((out, { from, end }) => `${out.slice(0, from)}${JSON.stringify(to)}${out.slice(end)}`, text)
}

/** Lo que da una cuenta, o por qué no se puede echar en ese instante. */
export function reckon(text: string, eyes: Eyes): { v: unknown } | { why: string; hint?: string } {
  try {
    const v = formulaOf(text).exec(eyes)
    return v === undefined || (typeof v === "number" && !Number.isFinite(v)) || (Array.isArray(v) && v.some((x) => typeof x === "number" && !Number.isFinite(x))) ? { why: `da ${v === undefined ? "nada" : String(v)}` } : { v }
  } catch (e) {
    if (e instanceof parseLater().ScriptError || e instanceof KultureError) return { why: e.message, ...((e as ScriptError).hint ? { hint: (e as ScriptError).hint } : {}) }
    throw e
  }
}
