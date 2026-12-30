// Letras encima de la imagen: rótulos, créditos y subtítulos de lo que dicen los personajes. Salen en el vídeo y, si se pide, en la foto.

import { defineOp, type Tx } from "../core/ops.ts"
import { type Spec, S } from "../core/schema.ts"
import { KultureError, suggest } from "../core/errors.ts"
import type { Look, Title } from "../core/title.ts"
import { timeLength } from "../core/time.ts"
import { r3 } from "../math/vec.ts"
import { MOVES } from "../video/moves.ts"
import { lazily } from "../core/lazy.ts"

const titlesLater = lazily(import.meta.url)<typeof import("../video/titles.ts")>("../video/titles.ts")

const PLACES: { readonly [name: string]: readonly [number, number] } = { bottom: [0.5, 0.9], top: [0.5, 0.1], center: [0.5, 0.5], "bottom-left": [0.06, 0.9], "bottom-right": [0.94, 0.9], "top-left": [0.06, 0.1], "top-right": [0.94, 0.1], lower: [0.5, 0.72] }
const moves = `${Object.entries(MOVES).map(([k, v]) => `${k}: ${v}`).join("; ")}.`
const STYLE: Record<string, Spec> = {
  at: S.any(`Dónde: ${Object.keys(PLACES).join(", ")}, o [x, y] de 0 a 1 desde arriba a la izquierda.`, { optional: true }),
  size: S.num("Alto de una mayúscula, en partes del alto de la imagen (en vertical, de su ancho): 0.04, subtítulo; 0.09, título.", { optional: true, min: 0.005, max: 0.5 }),
  color: S.color("Color de las letras.", { optional: true }), font: S.str('Fuente por su nombre: "arial black", "georgia bold", "impact"…', { optional: true }), upper: S.bool("Todo en mayúsculas.", { optional: true }),
  stroke: S.any("Borde de las letras: un color, { color, width } (en partes de lo que mide una mayúscula) o null, sin borde.", { optional: true, nullable: true }), shadow: S.bool("Sombra suave detrás.", { optional: true }),
  box: S.any("Fondo detrás del texto: un color, { color, opacity } o null.", { optional: true, nullable: true }),
  enter: S.enum(Object.keys(MOVES), `Cómo entra. ${moves}`, { optional: true }), leave: S.enum(["none", "fade", "rise", "pop"], "Cómo se va.", { optional: true }),
}
const TITLE: Look = { size: 0.09, color: "#ffffff", font: null, at: PLACES.center, align: "center", upper: false, stroke: null, shadow: true, box: null, enter: "fade", leave: "fade" }
const SUBTITLE: Look = { ...TITLE, size: 0.038, at: PLACES.bottom, stroke: { color: "#000000", width: 0.16 }, shadow: false, enter: "none", leave: "none" }
/** De una en una palabra: grandes, en medio y a saltos, como en los vídeos cortos. */
const PUNCH: Partial<Look> = { size: 0.08, at: PLACES.lower, upper: true, stroke: { color: "#000000", width: 0.2 }, enter: "pop" }

const HEX = /^#[0-9a-f]{6}$/i
function colorOf(v: unknown, path: string): string {
  const s = typeof v === "string" ? v : ""
  if (HEX.test(s)) return s.toLowerCase()
  const named = { black: "#000000", white: "#ffffff" }[s]
  if (named) return named
  throw new KultureError("bad_params", `\`${path}\` lleva un color "#rrggbb".`, { path, received: v, example: { [path]: "#000000" } })
}
function part(v: unknown, path: string, key: "width" | "opacity", usual: number, most: number): { color: string } & { [k: string]: number | string } {
  const q = v && typeof v === "object" ? (v as Record<string, unknown>) : { color: v }, n = q[key] ?? usual
  for (const k of Object.keys(q)) if (k !== "color" && k !== key) throw new KultureError("bad_params", `Parámetro desconocido "${path}.${k}".`, { path: `${path}.${k}`, hint: `Lleva color y ${key}.` })
  if (typeof n !== "number" || !(n >= 0 && n <= most)) throw new KultureError("bad_params", `\`${path}.${key}\` va de 0 a ${most}.`, { path: `${path}.${key}`, received: n })
  return { color: colorOf(q.color ?? "#000000", path), [key]: n }
}
/** Lo que se dice del aspecto, encima de lo que ya tenía. */
function dressed(base: Look, p: Record<string, any>): Look {
  if (p.font) titlesLater().checkFont(p.font)
  let at = base.at, align = base.align
  if (p.at !== undefined) {
    const spot = typeof p.at === "string" ? PLACES[p.at] : p.at
    if (!Array.isArray(spot) || spot.length !== 2 || !spot.every((x) => typeof x === "number" && x >= 0 && x <= 1)) throw new KultureError("bad_params", `\`at\` es ${Object.keys(PLACES).join(", ")} o [x, y] de 0 a 1.`, { path: "at", received: p.at, hint: typeof p.at === "string" ? suggest(p.at, Object.keys(PLACES)).trim() || undefined : undefined })
    at = [spot[0], spot[1]]
    align = spot[0] < 0.25 ? "left" : spot[0] > 0.75 ? "right" : "center"
  }
  return {
    size: p.size ?? base.size, color: p.color ?? base.color, font: p.font ?? base.font, at, align, upper: p.upper ?? base.upper, shadow: p.shadow ?? base.shadow, enter: p.enter ?? base.enter, leave: p.leave ?? base.leave,
    stroke: p.stroke === undefined ? base.stroke : p.stroke === null ? null : (part(p.stroke, "stroke", "width", 0.16, 1) as unknown as Look["stroke"]), box: p.box === undefined ? base.box : p.box === null ? null : (part(p.box, "box", "opacity", 0.6, 1) as unknown as Look["box"]),
  }
}
function put(tx: Tx, t: Title): void {
  const all = tx.scene.titles, i = all.findIndex((x) => x.id === t.id)
  tx.setScene({ titles: i < 0 ? [...all, t] : all.map((x, k) => (k === i ? t : x)) })
}
function named(tx: Tx, id: string): Title {
  const all = tx.scene.titles, t = all.find((x) => x.id === id)
  if (!t) throw new KultureError("not_found", `No hay ningún rótulo "${id}".`, { path: "id", hint: all.length ? `Hay: ${all.map((x) => x.id).join(", ")}.${suggest(id, all.map((x) => x.id))}` : "title.add pone uno." })
  return t
}
const span = (p: Record<string, any>, was: { start: number; end: number }): { start: number; end: number } => {
  if (p.duration !== undefined && p.end !== undefined) throw new KultureError("bad_params", "`end` y `duration` dicen lo mismo: pon uno.", { path: "duration" })
  const start = p.start ?? was.start, end = p.end ?? (p.duration !== undefined ? start + p.duration : p.start !== undefined ? start + was.end - was.start : was.end)
  if (!(end > start)) throw new KultureError("bad_params", `Acaba (${r3(end)} s) antes de empezar (${r3(start)} s).`, { path: "end", received: end })
  return { start, end }
}
const WHEN = { start: S.num("Segundo de la escena en que aparece.", { optional: true, min: 0 }), end: S.num("Segundo en que se va.", { optional: true, min: 0 }), duration: S.num("En vez de `end`: cuánto está.", { optional: true, min: 0.05 }) }
/** Lo que se tarda en leerlo con calma. */
const reading = (text: string): number => Math.min(8, Math.max(1.5, 0.8 + text.replace(/\s/g, "").length / 14))

defineOp({
  name: "title.add",
  label: "Poner rótulo",
  summary: "Escribe un texto encima de la imagen: el título, un crédito, un cartel. Se reparte solo en líneas y va del segundo que se diga al que se diga; sin decirlo, lo que se tarda en leerlo. Sale en el vídeo; en una foto, con render { titles: true }.",
  params: { text: S.str("El texto. \\n cambia de línea."), ...WHEN, ...STYLE, name: S.str("Nombre, para cambiarlo luego. Si ya hay uno así, lo sustituye.", { optional: true }) },
  examples: [{ text: "El último tren", start: 0.5, duration: 2.5, font: "georgia bold" }, { text: "Una historia de Ana", at: "bottom-left", size: 0.04, box: "#000000", start: 3 }],
  run(tx, p) {
    if (!p.text.trim()) throw new KultureError("bad_params", "`text` está vacío.", { path: "text" })
    const base = p.name ?? p.text.trim().split(/\s+/).slice(0, 3).join(" "), slug = base.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "rotulo"
    let id = tx.scene.titles.some((t) => t.id === p.name) ? p.name : slug
    if (id !== p.name) for (let n = 2; tx.scene.titles.some((t) => t.id === id); n++) id = `${slug}-${n}`
    const t: Title = { ...dressed(TITLE, p), id, text: p.text.trim(), ...span(p, { start: 0, end: reading(p.text) }) }
    put(tx, t)
    return { id, start: r3(t.start!), end: r3(t.end!) }
  },
})

defineOp({
  name: "title.subtitles",
  label: "Poner subtítulos",
  summary: "Subtítulos de lo que dicen los personajes con anim.say, cada palabra a su hora. Salen solos: si cambias lo que dicen, cambian. Por frases o, como en los vídeos cortos, de una en una o de pocas en pocas palabras (`words`), con la que suena de otro color (`lit`).",
  params: { of: S.refs("De quién. Sin decirlo, de todos.", { optional: true }), words: S.int("De cuántas en cuántas palabras. 0, por frases.", { default: 0, min: 0, max: 8 }), lit: S.color("Color de la palabra que suena.", { optional: true }), ...STYLE, name: S.str("Nombre.", { default: "subtitulos" }) },
  examples: [{}, { words: 3, lit: "#ffd23f", font: "arial black" }],
  run(tx, p) {
    const of = p.of ? p.of.map((x: string) => tx.obj(x).id) : null, was = tx.scene.titles.find((t) => t.id === p.name), t: Title = { ...dressed(was?.live && !!was.live.words === !!p.words ? was : p.words ? { ...SUBTITLE, ...PUNCH } : SUBTITLE, p), id: p.name, live: { of, words: p.words, lit: p.lit ?? null } }
    put(tx, t)
    const cards = titlesLater().cardsOf(tx.state, t)
    if (!cards.length) tx.warnings.push("Todavía no dice nadie nada: saldrán cuando haya un anim.say.")
    return { id: t.id, count: cards.length, first: cards.slice(0, 8).map((c) => ({ from: r3(c.from), to: r3(c.to), text: c.text })), ...(cards.length > 8 ? { more: cards.length - 8 } : {}) }
  },
})

defineOp({
  name: "title.update",
  label: "Cambiar rótulo",
  summary: "Cambia un rótulo o los subtítulos: el texto, cuándo sale o su aspecto. Solo cambia lo que se dice.",
  params: { id: S.str("El rótulo."), text: S.str("Texto nuevo.", { optional: true }), ...WHEN, ...STYLE },
  examples: [{ id: "el-ultimo-tren", size: 0.12, color: "#ffd23f" }],
  run(tx, p) {
    const t = named(tx, p.id), { id: _i, ...rest } = p
    if (!Object.values(rest).some((v) => v !== undefined)) throw new KultureError("bad_params", "Di qué cambia: text, start, size, color…", { path: "text" })
    if (t.live) for (const k of ["text", "start", "end", "duration"]) if (p[k] !== undefined) throw new KultureError("bad_params", `"${t.id}" son subtítulos: lo que dicen y cuándo sale de anim.say.`, { path: k })
    const next: Title = { ...t, ...dressed(t, p), ...(t.live ? {} : { text: p.text?.trim() || t.text!, ...span(p, { start: t.start!, end: t.end! }) }) }
    put(tx, next)
    return { id: t.id, ...(t.live ? {} : { text: next.text, start: r3(next.start!), end: r3(next.end!) }) }
  },
})

defineOp({
  name: "title.delete",
  label: "Quitar rótulo",
  summary: "Quita un rótulo, varios o todos.",
  params: { id: S.words('El rótulo, una lista, o "*" para todos.') },
  examples: [{ id: "subtitulos" }],
  run(tx, p) {
    const ids: string[] = p.id.includes("*") ? tx.scene.titles.map((x) => x.id) : p.id.map((x: string) => named(tx, x).id)
    tx.setScene({ titles: tx.scene.titles.filter((x) => !ids.includes(x.id)) })
    return { deleted: ids, left: tx.scene.titles.map((x) => x.id), sceneLength: r3(timeLength(tx.state)) }
  },
})
