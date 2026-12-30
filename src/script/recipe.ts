// Los parámetros de un guion que se va a quedar en la escena: salen de lo que él mismo coge de `args`, sin declararlos dos veces.

import { KultureError, suggest } from "../core/errors.ts"
import type { Knob } from "../core/component.ts"
import type { Expr, Stmt } from "./parse.ts"
import { lazily } from "../core/lazy.ts"

const parseLater = lazily(import.meta.url)<typeof import("./parse.ts")>("./parse.ts")
const host = lazily(import.meta.url)<typeof import("./host.ts")>("./host.ts")

/** Recorre todas las partes de un guion. */
function walk(node: unknown, visit: (n: any) => void): void {
  if (!node || typeof node !== "object") return
  if (Array.isArray(node)) {
    for (const x of node) walk(x, visit)
    return
  }
  if ("k" in node) visit(node)
  for (const v of Object.values(node)) if (v && typeof v === "object") walk(v, visit)
}
const isArgs = (e: Expr | undefined): boolean => e?.k === "id" && e.name === "args"

/** Lo que un guion coge de `args`: const { alto = 0.9 } = args, args.alto ?? 0.9 o args.alto a secas. */
export function knobsIn(program: Stmt[]): Record<string, Knob> {
  const out: Record<string, Knob> = {}, add = (name: string, def?: Expr): void => {
    const v = def && host().literal(def)
    if (!(name in out) || (v && out[name].default === undefined)) out[name] = v ? { default: v.v } : {}
  }
  walk(program, (n) => {
    if (n.k === "let") for (const d of n.decls) if (d.to.k === "obj" && isArgs(d.v)) for (const p of d.to.props) add(p.key, p.def)
    if (n.k === "bin" && (n.op === "??" || n.op === "||") && n.a.k === "mem" && isArgs(n.a.o) && typeof n.a.key === "string") add(n.a.key, n.b)
    if (n.k === "mem" && isArgs(n.o) && typeof n.key === "string") add(n.key)
  })
  return out
}

/**
 * Lo que un guion cuenta de sus parámetros en los comentarios del principio: «// alto: 0.4..2 altura del respaldo», «// madera: roble | nogal». Un número
 * a cada lado de los dos puntos, solo a uno, o ninguno: «// patas: 3.. cuántas».
 */
function notesIn(script: string, names: readonly string[]): Record<string, Knob> {
  const out: Record<string, Knob> = {}, num = "-?\\d+(?:\\.\\d+)?"
  for (const line of script.split("\n")) {
    const text = /^\s*\/\/\s?(.*)$/.exec(line)?.[1]
    if (text === undefined) { if (line.trim()) break; continue }
    const m = /^([\p{L}_$][\p{L}\d_$]*):\s*(.*)$/u.exec(text)
    if (!m || !names.includes(m[1])) continue
    const range = new RegExp(`^(${num})?\\.\\.(${num})?(?:\\s+|$)(.*)$`).exec(m[2]), list = !range && /^([^\s|]+(?:\s*\|\s*[^\s|]+)+)(?:\s+|$)(.*)$/.exec(m[2]), about = (range?.[3] ?? (list || undefined)?.[2] ?? m[2]).trim()
    out[m[1]] = {
      ...(range?.[1] ? { min: Number(range[1]) } : {}), ...(range?.[2] ? { max: Number(range[2]) } : {}),
      ...(list ? { options: list[1].split("|").map((x) => { const v = x.trim(); return v === "true" ? true : v === "false" ? false : v !== "" && Number.isFinite(Number(v)) ? Number(v) : v }) } : {}), ...(about ? { about } : {}),
    }
  }
  return out
}
/** La frase con la que empieza un guion, si no habla de uno de sus parámetros: para qué sirve. */
export function aboutIn(script: string, params: Readonly<Record<string, Knob>>): string | undefined {
  const first = /^\s*\/\/\s?(.*)$/.exec(script.trimStart().split("\n")[0])?.[1]?.trim()
  return first && !(first.split(":")[0].trim() in params) ? first : undefined
}

const KNOB = ["default", "min", "max", "options", "about"]
/** Los parámetros de un guion, con lo que se diga de ellos: { alto: { min: 0.4, max: 2, about: "…" } } o, solo para cambiar lo que vale si no se dice, { alto: 1 }. */
export function readKnobs(script: string, said: unknown): Record<string, Knob> {
  const found = knobsIn(parseLater().parse(script)), names = Object.keys(found)
  for (const [k, v] of Object.entries(notesIn(script, names))) found[k] = { ...found[k], ...v }
  if (said === undefined) return found
  if (!said || typeof said !== "object" || Array.isArray(said)) throw new KultureError("bad_params", "`params` va por nombres: { alto: { min: 0.4, max: 2, about: \"altura del respaldo\" } }.", { path: "params", received: said })
  const out = { ...found }
  for (const [k, v] of Object.entries(said)) {
    if (!found[k]) throw new KultureError("bad_params", `El guion no usa ningún parámetro "${k}".`, { path: `params.${k}`, hint: `${names.length ? `Coge de args: ${names.join(", ")}.` : "No coge ninguno: empieza con const { alto = 0.9 } = args."}${suggest(k, names)}` })
    const full = v !== null && typeof v === "object" && !Array.isArray(v), alien = full && Object.keys(v).find((x) => !KNOB.includes(x))
    if (alien) throw new KultureError("bad_params", `Un parámetro lleva ${KNOB.join(", ")}: sobra "${alien}".`, { path: `params.${k}.${alien}` })
    out[k] = { ...found[k], ...(full ? v : { default: v }) }
    checkValue(k, out[k], out[k].default, `params.${k}`)
  }
  return out
}

const typeOf = (v: unknown): string => (Array.isArray(v) ? "una lista" : v === null ? "nada" : ({ number: "un número", string: "un texto", boolean: "true o false" } as Record<string, string>)[typeof v] ?? "un objeto")
function checkValue(name: string, k: Knob, v: unknown, path: string): void {
  if (v === undefined) return
  const bad = (message: string): never => { throw new KultureError("bad_params", `\`${name}\` ${message} y llegó ${JSON.stringify(v)}.`, { path, received: v, ...(k.about ? { hint: `${name}: ${k.about}` } : {}) }) }
  if (typeof v === "number" && !Number.isFinite(v)) bad("es un número")
  if (k.default !== undefined && k.default !== null && typeOf(v) !== typeOf(k.default)) bad(`es ${typeOf(k.default)}`)
  if (k.options && !k.options.some((o) => JSON.stringify(o) === JSON.stringify(v))) bad(`es uno de estos: ${k.options.map((o) => JSON.stringify(o)).join(", ")}`)
  if (typeof v === "number" && ((k.min !== undefined && v < k.min) || (k.max !== undefined && v > k.max))) bad(k.min !== undefined && k.max !== undefined ? `va de ${k.min} a ${k.max}` : k.min !== undefined ? `es de ${k.min} en adelante` : `llega hasta ${k.max}`)
}
/** Comprueba los valores que se dan a un componente. */
export function checkArgs(params: Readonly<Record<string, Knob>>, args: unknown): Record<string, unknown> {
  if (args === undefined) return {}
  const names = Object.keys(params)
  if (!args || typeof args !== "object" || Array.isArray(args)) throw new KultureError("bad_params", `\`args\` va por nombres: ${names.length ? `{ ${names[0]}: … }` : "{ }"}.`, { path: "args", received: args, hint: `Tiene: ${names.join(", ") || "ninguno"}.` })
  for (const [k, v] of Object.entries(args)) {
    if (!params[k]) throw new KultureError("bad_params", `Ese componente no tiene el parámetro "${k}".`, { path: `args.${k}`, hint: `Tiene: ${names.join(", ") || "ninguno"}.${suggest(k, names)}` })
    checkValue(k, params[k], v, `args.${k}`)
  }
  return args as Record<string, unknown>
}
