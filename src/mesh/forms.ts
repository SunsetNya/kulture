// Leer una selección: qué se pide en ella y con qué ajustes. Lo que no se entiende se dice, porque una clave que se pasa por alto elige otra cosa sin avisar
// ({ near, cunt: 3 } cogería una sola cara). Varias a la vez en el mismo objeto es que se cumplan todas: { along: "z", near: [x, y, z] }.

import type { Vec3 } from "../math/vec.ts"
import { KultureError, suggest } from "../core/errors.ts"

/** Cada forma de elegir y las claves que la ajustan. */
export type Forms = Readonly<Record<string, readonly string[]>>
export const FACE_KEYS: Forms = { region: [], facing: ["within"], box: [], near: ["radius", "count"], where: [], patch: ["angle"], piece: [], ring: [], touching: [], material: [], sides: [], and: [], or: [], not: [], grow: ["steps"] }
export const EDGE_KEYS: Forms = { sharp: [], between: [], boundaryOf: [], of: [], near: ["radius", "count"], where: [], box: [], along: ["within"], loop: [], ring: [], chain: ["angle"], path: ["closed"], grow: ["steps"], and: [], or: [], not: [] }
export const POINT_KEYS: Forms = { near: ["radius", "count"], box: [], where: [], of: [], edges: [], farthest: ["count", "within"], sharp: [], and: [], or: [], not: [], grow: ["steps", "distance"] }
export const CORNER_KEYS: Forms = { sharp: [], where: [], near: ["radius"], of: [] }

/**
 * Las formas que lleva una selección, cada una con lo suyo, y al final las que eligen entre lo que dejen las demás (el más cercano, el más lejano).
 * `path`: el parámetro del que es (faces, edges, points…), para decir dónde está el error.
 */
export function formsIn(sel: object, forms: Forms, path: string, hint: string): Record<string, any>[] {
  const s = sel as Record<string, unknown>, keys = Object.keys(s).filter((k) => s[k] !== undefined), main = keys.filter((k) => forms[k]), all = [...new Set([...Object.keys(forms), ...Object.values(forms).flat()])]
  const bad = (message: string, more: string): never => { throw new KultureError("bad_selection", message, { path, received: undefined, hint: more }) }
  for (const k of keys) if (!forms[k]) {
    const of = Object.keys(forms).filter((f) => forms[f].includes(k))
    if (!of.length) bad(`En \`${path}\`, "${k}" no es ninguna manera de elegir ni un ajuste de ninguna: ${short(sel)}.`, `${suggest(k, all).trim()} ${hint}`.trim())
    if (!of.some((f) => main.includes(f))) bad(`En \`${path}\`, \`${k}\` es un ajuste de ${of.map((f) => `\`${f}\``).join(" o ")}, que no está: ${short(sel)}.`, hint)
    if (k === "closed" ? typeof s[k] !== "boolean" : typeof s[k] !== "number" || !Number.isFinite(s[k])) bad(`En \`${path}\`, \`${k}\` es ${k === "closed" ? "true o false" : "un número"}: ${short(sel)}.`, hint)
  }
  if (!main.length) bad(`Selección no reconocida en \`${path}\`: ${short(sel)}.`, hint)
  if (main.includes("box")) { const b = s.box as { min?: unknown; max?: unknown } | null; if (!b || !isSpot(b.min) || !isSpot(b.max)) bad(`En \`${path}\`, \`box\` lleva dos puntos, { min: [x, y, z], max: [x, y, z] }: ${short(sel)}.`, hint) }
  const last = (k: string): number => +(k === "farthest" || (k === "near" && (s.radius === undefined || s.count !== undefined)))
  return main.sort((a, b) => last(a) - last(b)).map((k) => ({ [k]: s[k], ...Object.fromEntries(forms[k].filter((x) => s[x] !== undefined).map((x) => [x, s[x]])) }))
}
const short = (x: unknown): string => JSON.stringify(x).slice(0, 120)
export const isSpot = (v: unknown): v is Vec3 => Array.isArray(v) && v.length === 3 && v.every((x) => typeof x === "number" && Number.isFinite(x))
