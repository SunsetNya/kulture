// Dónde está un valor dentro de algo: «light.power», «modifiers.bevel.width», «layers.oxido.mask.noise.size», «environment.sun.elevation». En una lista
// se va por el nombre de cada cosa (así vale aunque cambien de orden) o, si no tienen, por su número. Con esto se anima cualquier número, color o
// interruptor del documento sin que nadie tenga que saber de cada uno.

const cuts = new Map<string, readonly string[]>()
/** Los pasos de un camino. Un punto que es parte de un nombre va con una barra delante: «layers.capa\.1.amount». */
export function stepsOf(path: string): readonly string[] {
  let steps = cuts.get(path)
  if (steps) return steps
  if (path.includes("\\")) {
    const out = [""]
    for (let i = 0; i < path.length; i++) {
      if (path[i] === "\\") out[out.length - 1] += path[++i] ?? ""
      else if (path[i] === ".") out.push("")
      else out[out.length - 1] += path[i]
    }
    steps = out
  } else steps = path.split(".")
  if (cuts.size > 5000) cuts.clear()
  cuts.set(path, steps)
  return steps
}
/** Un nombre, para ponerlo en un camino. */
export const stepOf = (name: string): string => name.replace(/[\\.]/g, "\\$&")

const named = (x: unknown, name: string): boolean => (x as { name?: unknown } | null)?.name === name
/** Qué sitio de una lista es ese paso, o -1. Un nombre que son cifras («2») gana al número. */
function placeIn(list: readonly unknown[], step: string): number {
  const i = list.findIndex((x) => named(x, step))
  return i >= 0 ? i : /^\d+$/.test(step) && Number(step) < list.length ? Number(step) : -1
}

/** Lo que hay al final de un camino; undefined si no lleva a ninguna parte. */
export function readAt(from: unknown, path: string): unknown {
  let v = from
  for (const step of stepsOf(path)) {
    if (v === null || typeof v !== "object") return undefined
    if (Array.isArray(v)) {
      const i = placeIn(v, step)
      if (i < 0) return undefined
      v = v[i]
    } else v = Object.hasOwn(v, step) ? (v as Record<string, unknown>)[step] : undefined
  }
  return v
}

/** Lo mismo con otro valor ahí. Lo que no está en el camino es lo de antes, sin copiar; si el camino pasa por algo de una lista que ya no está, no cambia nada. */
export function putAt<T>(from: T, path: string, value: unknown): T {
  const steps = stepsOf(path)
  const put = (at: unknown, n: number): unknown => {
    if (n === steps.length) return value
    if (Array.isArray(at)) {
      const i = placeIn(at, steps[n])
      if (i < 0) return at
      const was = at[i], now = put(was, n + 1)
      return now === was ? at : at.with(i, now)
    }
    // No se inventa lo que no está: cambiar la bruma de un aire limpio no lo llena de niebla. El último paso sí puede faltar
    if (at === null || typeof at !== "object") return at
    const was = (at as Record<string, unknown>)[steps[n]], now = n + 1 < steps.length && (was === null || typeof was !== "object") ? was : put(was, n + 1)
    return now === was ? at : { ...at, [steps[n]]: now }
  }
  return put(from, 0) as T
}

const isColor = (v: unknown): boolean => typeof v === "string" && /^#[0-9a-f]{6}$/i.test(v)
const isNumbers = (v: unknown): v is number[] => Array.isArray(v) && v.length > 0 && v.every((x) => typeof x === "number")
/** Un valor que ha cambiado: dónde está, lo que valía (undefined, nada) y lo que vale. */
export type Change = { readonly path: string; readonly was: unknown; readonly is: unknown }

/**
 * Lo que va de una cosa a otra, valor a valor. `skip`: lo de arriba del todo que no cuenta. Lo que no se puede repartir en el tiempo (una malla nueva, una
 * capa de más) va en `lost`, por su camino.
 */
export function changesIn(was: object, is: object, skip: ReadonlySet<string> = new Set()): { changes: Change[]; lost: string[] } {
  const changes: Change[] = [], lost: string[] = []
  const see = (a: unknown, b: unknown, path: string): void => {
    if (a === b) return
    if (isNumbers(a) && isNumbers(b)) {
      if (a.length !== b.length) return void lost.push(path)
      if (a.some((x, i) => x !== b[i])) changes.push({ path, was: a, is: b })
      return
    }
    if (ArrayBuffer.isView(a) || ArrayBuffer.isView(b)) return void lost.push(path)
    if (Array.isArray(a) && Array.isArray(b)) {
      const byName = b.every((x) => typeof (x as { name?: unknown } | null)?.name === "string")
      if (a.length !== b.length || (byName && !a.every((x, i) => named(x, (b[i] as { name: string }).name)))) return void lost.push(path)
      return b.forEach((x, i) => see(a[i], x, `${path}.${byName ? stepOf((x as { name: string }).name) : i}`))
    }
    const plain = (x: unknown): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x) && (Object.getPrototypeOf(x) === Object.prototype || Object.getPrototypeOf(x) === null)
    if (plain(a) && plain(b)) {
      for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) see(a[k], b[k], `${path}.${stepOf(k)}`)
      return
    }
    // De un valor a otro: números, colores, sí o no, un nombre. De nada a un grupo entero, no
    if ([a, b].some((x) => x !== null && typeof x === "object" && !isNumbers(x))) return void lost.push(path)
    changes.push({ path, was: a, is: b })
  }
  for (const k of new Set([...Object.keys(was), ...Object.keys(is)])) if (!skip.has(k)) see((was as Record<string, unknown>)[k], (is as Record<string, unknown>)[k], stepOf(k))
  return { changes, lost }
}

/** Los valores que se pueden animar dentro de algo, por su camino: números, puntos, colores e interruptores. */
export function valuesIn(of: object, skip: ReadonlySet<string> = new Set(), most = 400): { path: string; value: unknown }[] {
  const out: { path: string; value: unknown }[] = []
  const see = (v: unknown, path: string, deep: number): void => {
    if (out.length >= most || v === undefined || v === null || deep > 8) return
    if (typeof v === "number" || typeof v === "boolean" || isColor(v) || (isNumbers(v) && v.length <= 4)) return void out.push({ path, value: v })
    if (ArrayBuffer.isView(v) || typeof v !== "object") return
    if (Array.isArray(v)) return v.length > 64 ? undefined : v.forEach((x, i) => see(x, `${path}.${typeof (x as { name?: unknown } | null)?.name === "string" ? stepOf((x as { name: string }).name) : i}`, deep + 1))
    if (Object.getPrototypeOf(v) !== Object.prototype) return
    for (const [k, x] of Object.entries(v)) see(x, `${path}.${stepOf(k)}`, deep + 1)
  }
  for (const [k, v] of Object.entries(of)) if (!skip.has(k)) see(v, stepOf(k), 0)
  return out
}
