// Momentos con nombre: «golpe» vale donde se pide un segundo, y «golpe+0.5» medio después. El nombre se cambia por su segundo al leer la orden, así que quien
// la hace no se entera de que los hay.

import { r3 } from "../math/vec.ts"
import { KultureError, suggest } from "./errors.ts"
import type { Mark } from "./scene.ts"
import type { Spec } from "./schema.ts"

/** Los parámetros que son un segundo de la escena. */
const TIMES: ReadonlySet<string> = new Set(["start", "end", "time", "from", "to", "until", "at"])
export const isTime = (key: string, spec: Spec | undefined | null): boolean => spec?.type === "number" && TIMES.has(key)

/** El segundo de «golpe», «golpe + 0.5» o «golpe-0.2». Lo que no es un texto, tal cual. */
export function momentOf(marks: readonly Mark[] | undefined, v: unknown, path: string): unknown {
  if (typeof v !== "string" || !v.trim() || Number.isFinite(Number(v))) return v
  const text = v.trim(), whole = marks?.find((m) => m.name === text), parts = whole ? null : /^(.*?)\s*([+-])\s*(\d+(?:\.\d+)?|\.\d+)\s*(?:s|seg)?$/.exec(text), mark = whole ?? (parts && marks?.find((m) => m.name === parts[1])), names = (marks ?? []).map((m) => m.name)
  if (!mark) throw new KultureError("not_found", `No hay ninguna marca «${parts?.[1] ?? text}».`, { path, received: v, hint: `${names.length ? `Hay: ${names.join(", ")}.${suggest(parts?.[1] ?? text, names)}` : "No hay ninguna."} Se ponen con anim.mark { name, time }; o di el segundo.`, example: { op: "anim.mark", name: parts?.[1] ?? text, time: 1.5 } })
  const t = mark.time + (parts ? Number(parts[2] + parts[3]) : 0)
  if (t < 0) throw new KultureError("bad_params", `«${text}» cae ${r3(-t)} s antes de empezar.`, { path, received: v, hint: `«${mark.name}» está en el segundo ${r3(mark.time)}.` })
  return t
}

/** Los parámetros de una orden, con las marcas cambiadas por su segundo. Los mismos si no hay ninguna. */
export function withMoments<T extends Record<string, unknown>>(params: T, shape: Readonly<Record<string, Spec>>, marks: readonly Mark[] | undefined, path = ""): T {
  let out = params
  const put = (k: string, v: unknown): void => { if (v !== params[k]) (out === params ? (out = { ...params }) : out, ((out as Record<string, unknown>)[k] = v)) }
  for (const k in params) {
    const v = params[k], spec = shape[k]
    if (v === undefined || v === null || typeof v === "number" || !spec || (spec.type !== "array" && spec.type !== "object" && !isTime(k, spec))) continue
    const here = path ? `${path}.${k}` : k
    if (isTime(k, spec)) put(k, momentOf(marks, v, here))
    else if (spec.type === "array" && spec.of?.type === "object" && Array.isArray(v)) {
      const list = v.map((x, i) => (x && typeof x === "object" && !Array.isArray(x) ? withMoments(x as Record<string, unknown>, spec.of!.props!, marks, `${here}[${i}]`) : x))
      if (list.some((x, i) => x !== v[i])) put(k, list)
    } else if (spec.type === "object" && spec.props && v && typeof v === "object" && !Array.isArray(v)) put(k, withMoments(v as Record<string, unknown>, spec.props, marks, here))
  }
  return out
}

/** Las marcas cuando una cámara cambia de nombre o se borra (null). */
export function marksAfter(marks: readonly Mark[] | undefined, id: string, to: string | null): readonly Mark[] | undefined {
  if (!marks?.some((m) => m.camera === id)) return marks
  return marks.map((m) => { if (m.camera !== id) return m; const { camera: _, mix, ...rest } = m; return to === null ? rest : { ...rest, camera: to, ...(mix ? { mix } : {}) } })
}

/** Las cámaras que ponen las marcas entre dos segundos: por cuál se empieza, y los cortes que hay después. */
export function cutsOf(marks: readonly Mark[] | undefined, from: number, to: number): { first: string | null; cuts: { at: number; camera: string; mix?: number }[] } {
  const list = (marks ?? []).filter((m) => m.camera !== undefined).toSorted((a, b) => a.time - b.time)
  return { first: list.findLast((m) => m.time <= from + 1e-9)?.camera ?? null, cuts: list.filter((m) => m.time > from + 1e-9 && m.time < to - 1e-9).map((m) => ({ at: m.time, camera: m.camera!, ...(m.mix ? { mix: m.mix } : {}) })) }
}
