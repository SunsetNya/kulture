// Los componentes ya hechos (src/parts/*.js): guiones normales, con sus parámetros contados en los comentarios del principio.

import { readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { type Recipe, valuesOf } from "../core/component.ts"
import { aboutIn, readKnobs } from "./recipe.ts"

const HERE = join(import.meta.dirname, "..", "parts")
/** Los que hay. */
export const KINDS: readonly string[] = readdirSync(HERE).filter((f) => f.endsWith(".js")).map((f) => f.slice(0, -3)).sort()

const read = new Map<string, Recipe>()
/** La receta de uno. */
export function recipeOf(kind: string): Recipe {
  let r = read.get(kind)
  if (!r) {
    const script = readFileSync(join(HERE, `${kind}.js`), "utf8").replaceAll("\r\n", "\n"), params = readKnobs(script, undefined), about = aboutIn(script, params)
    read.set(kind, (r = { id: kind, script, params, ...(about ? { about } : {}) }))
  }
  return r
}

/** Lo que se cuenta de todos: para qué sirve cada uno y qué parámetros tiene, con lo que valen si no se dicen. */
export const catalogue = (): Record<string, unknown> => Object.fromEntries(KINDS.map((k) => { const r = recipeOf(k); return [k, { does: r.about, args: valuesOf({ recipe: r, args: {} }) }] }))
