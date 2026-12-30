// Las comprobaciones de siempre (node:assert/strict), con freno. Aquellas, al fallar, escriben los dos valores enteros y sin límite, calculando de paso todo lo
// que cada malla deja para cuando se mire: con un documento dentro, una sola prueba que falla llegó a pedir 36 GB. Aquí, si lo comparado es grande, se dice
// dónde está la primera diferencia y nada más. Con lo pequeño contesta node, como siempre.

//
// Y recoge: cada prueba trabaja en carpetas temporales que nadie borraba, y en diez días de pruebas eran 263.000, unos 50 GB. Lo que un archivo de pruebas pida
// a `tmpdir()` va dentro de una carpeta suya, que se borra cuando acaba.

import "../src/mesh/manifold.ts"
import strict from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { isDeepStrictEqual } from "node:util"
import { isMainThread } from "node:worker_threads"

if (isMainThread) {
  const own = mkdtempSync(join(tmpdir(), "kulture-pruebas-"))
  process.env.TEMP = process.env.TMP = process.env.TMPDIR = own
  process.on("exit", () => {
    try {
      rmSync(own, { recursive: true, force: true, maxRetries: 2 })
    } catch {
      // Algún programa que se está cerrando aún tiene un archivo abierto
    }
  })
}

/** Desde cuántos valores no se escribe entero. */
const BIG = 5000
const lazy = (v: object, k: string): boolean => !!Object.getOwnPropertyDescriptor(v, k)?.get
/** ¿Lleva más de BIG valores, o algo que se calcula al mirarlo? No mira eso último: solo cuenta. */
export function isBig(root: unknown): boolean {
  const seen = new Set<object>(), todo: unknown[] = [root]
  for (let n = 0; todo.length; n++) {
    const v = todo.pop()
    if (typeof v === "string") n += v.length >> 4
    else if (typeof v === "object" && v !== null && !seen.has(v)) {
      seen.add(v)
      if (ArrayBuffer.isView(v)) n += (v as Uint8Array).length ?? v.byteLength
      else if (Array.isArray(v) && v.length > BIG) return true
      else if (v instanceof Map) for (const [k, x] of v) todo.push(k, x)
      else if (v instanceof Set) todo.push(...v)
      else for (const k of Object.keys(v)) if (lazy(v, k)) return true
      else todo.push((v as Record<string, unknown>)[k])
    }
    if (n > BIG) return true
  }
  return false
}

/** Un valor en pocas palabras. */
const brief = (v: unknown): string => {
  if (typeof v !== "object" || v === null) return typeof v === "string" ? JSON.stringify(v.length > 80 ? `${v.slice(0, 80)}…` : v) : Object.is(v, -0) ? "-0" : String(v)
  const name = v.constructor?.name ?? "objeto", size = v instanceof Map || v instanceof Set ? v.size : ((v as { length?: unknown }).length ?? Object.keys(v).length)
  return `${name} (${size})`
}
/** Dónde está lo primero que no es igual, o null. */
function differs(a: unknown, b: unknown, path: string, seen: Set<object>): string | null {
  if (Object.is(a, b)) return null
  const here = `${path || "el valor"}: ${brief(a)} y ${brief(b)}`
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null || Object.getPrototypeOf(a) !== Object.getPrototypeOf(b)) return here
  if (seen.has(a)) return null
  seen.add(a)
  if (a instanceof Map && b instanceof Map) {
    for (const [k, x] of a) {
      const d = b.has(k) ? differs(x, b.get(k), `${path}.get(${brief(k)})`, seen) : `${path}: falta ${brief(k)} en el segundo`
      if (d) return d
    }
    return a.size === b.size ? null : here
  }
  if (a instanceof Set || ArrayBuffer.isView(a) || Array.isArray(a)) {
    const x = [...(a as Iterable<unknown>)], y = [...(b as Iterable<unknown>)], i = x.findIndex((v, i) => !isDeepStrictEqual(v, y[i]))
    return i >= 0 && i < y.length ? differs(x[i], y[i], `${path}[${i}]`, seen) : x.length === y.length ? null : here
  }
  const x = a as Record<string, unknown>, y = b as Record<string, unknown>
  for (const k of Object.keys(x)) {
    const d = k in y ? differs(x[k], y[k], `${path}.${k}`, seen) : `${path}: falta «${k}» en el segundo`
    if (d) return d
  }
  const more = Object.keys(y).find((k) => !(k in x))
  return more === undefined ? null : `${path}: falta «${more}» en el primero`
}

type Compare = (a: unknown, b: unknown, message?: string | Error) => void
/** La comprobación de node, salvo que falle con algo grande dentro. `same`: si lo que se pide es que sean iguales. */
const held = (name: "equal" | "notEqual" | "deepEqual" | "notDeepEqual", same: boolean, alike: (a: unknown, b: unknown) => boolean): Compare => (a, b, message) => {
  if (alike(a, b) === same) return
  if (message instanceof Error || !(isBig(a) || isBig(b))) return (strict[name] as Compare)(a, b, message)
  const why = !same ? `son iguales: ${brief(a)}` : `${(name === "deepEqual" && differs(a, b, "", new Set())) || `no es el mismo: ${brief(a)} y ${brief(b)}`}`
  throw new strict.AssertionError({ message: `${message ? `${message} · ` : ""}${why}`, actual: brief(a), expected: brief(b), operator: name })
}
const equal = held("equal", true, Object.is), notEqual = held("notEqual", false, Object.is), deepEqual = held("deepEqual", true, isDeepStrictEqual), notDeepEqual = held("notDeepEqual", false, isDeepStrictEqual)

const assert: typeof strict = Object.assign(((v: unknown, message?: string | Error) => strict(v, message)) as typeof strict, strict, { equal, notEqual, deepEqual, notDeepEqual, strictEqual: equal, notStrictEqual: notEqual, deepStrictEqual: deepEqual, notDeepStrictEqual: notDeepEqual })
export default assert
