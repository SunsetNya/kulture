// Las medidas con las que se hizo cada malla, apretadas mientras nadie las mire. Una escena con mil piezas barridas lleva doscientos mil puntos de silueta
// que solo le importan a quien rehaga una de ellas: pasarlos uno a uno de un hilo a otro era casi todo lo que tardaba en abrirse un proyecto grande.

/** Los puntos de todas las listas, seguidos, y lo demás en un texto que dice dónde iban: { "#": [desde, cuántos, números de cada uno] }. */
export type Tight = { text: string; points: Float64Array }
const tights = new WeakMap<object, Tight>()

/** ¿Tiene ya sus medidas apretadas? Entonces por dentro de ellas no hay nada que buscar. */
export const isTight = (source: object): boolean => tights.has(source)

/** ¿Sale igual de un JSON? */
function survives(v: unknown): boolean {
  if (typeof v === "number") return Number.isFinite(v) && !Object.is(v, -0)
  if (v === null || typeof v === "string" || typeof v === "boolean") return true
  if (typeof v !== "object") return false
  if (Array.isArray(v)) return v.every(survives)
  if (Object.getPrototypeOf(v) !== Object.prototype || "#" in v) return false
  for (const k in v) if (!survives((v as Record<string, unknown>)[k])) return false
  return true
}
const widthOf = (v: unknown[]): number => {
  const w = v.length > 3 && Array.isArray(v[0]) ? v[0].length : 0
  if (w < 2 || w > 4) return 0
  for (const p of v) {
    if (!Array.isArray(p) || p.length !== w) return 0
    for (let k = 0; k < w; k++) if (typeof p[k] !== "number") return 0
  }
  return w
}

/** Las medidas de `source`, apretadas; null si llevan algo que no se puede escribir. */
export function tightOf(source: { readonly params: unknown }): Tight | null {
  const known = tights.get(source)
  if (known) return known
  const { params } = source, all: number[][] = []
  let n = 0
  const pull = (v: unknown): unknown => {
    if (v === null || typeof v !== "object") return v
    if (Array.isArray(v)) {
      const w = widthOf(v)
      if (!w) return v.map(pull)
      const at = n
      for (const p of v) all.push(p)
      n += v.length * w
      return { "#": [at, v.length, w] }
    }
    const out: Record<string, unknown> = {}
    for (const k in v) out[k] = pull((v as Record<string, unknown>)[k])
    return out
  }
  if (!survives(params)) return null
  const text = JSON.stringify(pull(params)), points = new Float64Array(n)
  let i = 0
  for (const p of all) for (const x of p) points[i++] = x
  const made = { text, points }
  tights.set(source, made)
  return made
}

const loosened = ({ text, points }: Tight): unknown => {
  const put = (v: any): any => {
    if (v === null || typeof v !== "object") return v
    if (Array.isArray(v)) return v.map(put)
    if (v["#"]) {
      const [at, n, w] = v["#"] as number[]
      if (!(at >= 0 && n >= 0 && w > 0 && w <= 4 && at + n * w <= points.length)) throw new Error("esos puntos no están")
      const out = new Array<number[]>(n)
      for (let i = 0; i < n; i++) {
        const p = new Array<number>(w)
        for (let k = 0; k < w; k++) p[k] = points[at + i * w + k]
        out[i] = p
      }
      return out
    }
    for (const k in v) v[k] = put(v[k])
    return v
  }
  try {
    return put(JSON.parse(text))
  } catch {
    // De un archivo tocado: su forma ya está hecha, y sin medidas solo deja de poder rehacerse
    return {}
  }
}

/** `source` con unos campos cambiados, sin deshacer sus medidas. */
export function patched<T extends { readonly params: unknown }>(source: T, change: Partial<T>): T {
  const { params, ...rest } = Object.getOwnPropertyDescriptors(source) as unknown as Record<string, PropertyDescriptor>, out = { ...Object.fromEntries(Object.entries(rest).map(([k, d]) => [k, d.value])), params: params.value ?? null, ...change } as T
  for (const k in change) if (change[k] === undefined) delete out[k]
  return params.get ? putTight(out, tights.get(source)!) : out
}

/** Le pone a `source` sus medidas sin deshacerlas: se deshacen la primera vez que alguien las lea. */
export function putTight<T extends object>(source: T, tight: Tight): T {
  tights.set(source, tight)
  return Object.defineProperty(source, "params", {
    enumerable: true, configurable: true,
    get(this: T) {
      const value = loosened(tight)
      Object.defineProperty(this, "params", { value, enumerable: true, configurable: true, writable: true })
      return value
    },
  })
}
