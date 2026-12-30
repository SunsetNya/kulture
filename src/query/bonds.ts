// Por qué se mueve algo que no tiene movimiento: las cuentas que mandan en sus valores y las reglas que sigue, contadas. Quien abre una escena que hizo otro
// (o que hizo ella hace un rato) lo ve aquí, con el nombre con el que se cambia o se quita.

import { r3, rv } from "../math/vec.ts"
import { type Animated, type Spot, isRiding } from "../core/motion.ts"
import { nameOf } from "../core/naming.ts"
import type { Num, Rule } from "../core/rules.ts"

export const spotName = (s: Spot | null): string => (s === null ? "nada" : isRiding(s) ? `"${s.on}"${s.bone ? ` (${s.bone})` : ""}` : JSON.stringify(rv(s)))
const amount = (v: Num): string => (typeof v === "number" ? String(r3(v)) : `(${v})`)
const PARTS = { position: "el sitio", rotation: "el giro", scale: "el tamaño" }
const all = (l: readonly string[]): string => (l.length > 1 ? `${l.slice(0, -1).join(", ")} y ${l[l.length - 1]}` : l[0])
const span = (what: string, range: readonly (readonly [number | null, number | null])[] | undefined): string[] => (range ?? []).flatMap(([a, b], i) => (a === null && b === null ? [] : [`${what} ${"xyz"[i]} ${a === null ? `hasta ${r3(b!)}` : b === null ? `desde ${r3(a)}` : a === b ? `fijo en ${r3(a)}` : `de ${r3(a)} a ${r3(b)}`}`]))
const AXIS = ["x", "y", "z"]

/** Lo que hace una regla, en pocas palabras. */
export function obeying(r: Rule): string {
  switch (r.type) {
    case "copy": return `copia ${all(r.what.map((w) => PARTS[w]))} de ${all(r.of.map((x) => spotName(x.spot)))}${r.of.length > 1 ? ", de media" : ""}${r.axes ? `, solo en ${all(r.axes.map((a) => AXIS[a]))}` : ""}${r.of.some((x) => x.rel) ? ", guardando la distancia" : ""}${r.flip ? ", al revés" : ""}${r.offset ? `, apartado ${JSON.stringify(rv(r.offset))}` : ""}${r.lag ? `, con ${amount(r.lag)} s de retraso` : ""}`
    case "distance": return `${[...(r.min !== undefined ? [`no se acerca a menos de ${amount(r.min)} m`] : []), ...(r.max !== undefined ? [`no se aleja más de ${amount(r.max)} m`] : [])].join(" ni ")} de ${spotName(r.to)}`
    case "limit": return `no se sale de ahí: ${[...span("sitio", r.position), ...span("giro", r.rotation), ...span("tamaño", r.scale)].join(", ")}${r.local ? ", en los ejes de su padre" : ""}`
    case "plane": return r.foot ? `no se hunde por debajo de ${isRiding(r.at) ? spotName(r.at) : `z = ${r3(r.at[2])}`}${r.gap ? `, a ${amount(r.gap)} m` : ""}` : `${r.above ? "no pasa detrás" : "no se sale"} del plano que pasa por ${spotName(r.at)} y mira hacia ${JSON.stringify(rv(r.normal))}`
    case "aim": return `mira a ${spotName(r.at)}${r.about ? ", girando solo sobre un eje suyo" : ""}${r.lag ? `, con ${amount(r.lag)} s de retraso` : ""}`
    case "stretch": return `va ${r.from ? `de ${spotName(r.from)} ` : ""}a ${spotName(r.to)}, estirándose${r.volume ? " y adelgazando" : ""}`
    case "path": return `${r.chain ? `tiende ${r.chain} huesos` : "va"} por la curva "${r.along}"${r.at !== undefined ? `, en la parte ${amount(r.at)}` : r.chain ? "" : ", donde le pille más cerca"}`
    default: return `pegado a la superficie de "${r.on}"${r.gap ? `, a ${amount(r.gap)} m` : ""}`
  }
}
/** Las reglas y las cuentas de algo, para contarlas. Nada si no lleva. */
export function bondsOf(o: Animated): { rules?: Record<string, unknown>[]; drives?: Record<string, string> } {
  const { rules = [], drives = {} } = o.motion ?? {}
  return {
    ...(rules.length ? { rules: rules.map((r) => ({ name: r.name, type: r.type === "plane" && r.foot ? "floor" : r.type, does: obeying(r), ...(r.bone !== undefined ? { bone: r.bone } : {}), ...(r.influence !== undefined ? { influence: typeof r.influence === "number" ? r3(r.influence) : r.influence } : {}), ...(r.start !== undefined ? { start: r3(r.start) } : {}), ...(r.end !== undefined ? { end: r3(r.end) } : {}), ...(r.fade ? { fade: r3(r.fade) } : {}) })) } : {}),
    ...(Object.keys(drives).length ? { drives: Object.fromEntries(Object.entries(drives).map(([k, d]) => [nameOf(k), d.text])) } : {}),
  }
}
