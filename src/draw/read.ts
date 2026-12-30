// Leer lo que se pide para dibujar, con una tabla de reglas que es también la ayuda: qué vale en cada sitio y qué se dice cuando llega otra cosa.

import { KultureError, suggest } from "../core/errors.ts"
import { NAMED_COLORS, normalizeColor } from "../core/schema.ts"

export const COLOR = "color", NUMBER = "número", YES = "true o false", DIRECTION = "dirección", SPOT = "[x, y] o el id de un objeto", CHOICE = "a elegir", PLACE = "metros u objeto", GROUP = "ajustes", PAIR = "[x, y]", LIST = "lista"
export type Rule = { kind: string; lo?: number; hi?: number; what: string; /** Los suyos, si es un grupo de ajustes. */ inside?: Readonly<Record<string, Rule>>; /** De qué es cada cosa de una lista; `lo` y `hi`, cuántas. */ of?: Rule; among?: readonly string[]; /** Lo que se guarda cuando se quita con false (y con null, si es null). Sin él, no se puede quitar. */ off?: false | null }

/** La tabla contada para la ayuda: una línea por ajuste, y los de dentro de un grupo debajo. */
export const told = (rules: Readonly<Record<string, Rule>>): Record<string, unknown> => Object.fromEntries(Object.entries(rules).map(([k, r]) => [k, r.inside ?? r.of?.inside ? { "qué es": `${r.what}.`, ...told((r.inside ?? r.of?.inside)!) } : `${r.what}. ${r.among ? r.among.map((x) => `"${x}"`).join(" o ") : r.kind}`]))

const number = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n)
export function read<T extends object>(v: unknown, rules: Readonly<Record<string, Rule>>, path: string, example: unknown): T {
  if (typeof v !== "object" || v === null || Array.isArray(v)) throw new KultureError("bad_params", `\`${path}\` son sus ajustes entre llaves.`, { path, received: v, example })
  const out: Record<string, unknown> = {}, keys = Object.keys(rules)
  for (const [k, x] of Object.entries(v)) {
    const r = Object.hasOwn(rules, k) ? rules[k] : undefined, at = `${path}.${k}`
    if (!r) throw new KultureError("bad_params", `\`${path}\` no tiene "${k}".`, { path: at, hint: `Tiene: ${keys.join(", ")}.${suggest(k, keys)}` })
    if (x === undefined) continue
    if (r.off !== undefined && (x === false || (x === null && r.off === null))) { out[k] = r.off; continue }
    if (r.kind === COLOR) {
      out[k] = normalizeColor(x)
      if (!out[k]) throw new KultureError("bad_params", `\`${at}\` es un color: "#rrggbb", un nombre o [r, g, b] de 0 a 1.`, { path: at, received: x, ...(typeof x === "string" ? { hint: `Colores con nombre: ${Object.keys(NAMED_COLORS).join(", ")}.${suggest(x, Object.keys(NAMED_COLORS))}` } : {}) })
    }
    else if (r.kind === GROUP) out[k] = read(x, r.inside!, at, example)
    else if (r.kind === LIST) {
      if (!Array.isArray(x) || x.length < (r.lo ?? 0) || x.length > (r.hi ?? Infinity)) throw new KultureError("bad_params", `\`${at}\` es una lista${r.lo === r.hi ? ` de ${r.lo}` : ` de ${r.lo ?? 0} a ${r.hi}`}: ${r.what}.`, { path: at, received: x })
      out[k] = x.map((v, i) => (read<Record<string, unknown>>({ [i]: v }, { [i]: r.of! }, at, example))[i])
    } else if (r.kind === PAIR) {
      if (!Array.isArray(x) || x.length !== 2 || !x.every((n) => number(n) && n >= r.lo! && n <= r.hi!)) throw new KultureError("bad_params", `\`${at}\` son dos números de ${r.lo} a ${r.hi}: ${r.what}.`, { path: at, received: x })
      out[k] = x
    }
    else if (r.kind === YES) {
      if (typeof x !== "boolean") throw new KultureError("bad_params", `\`${at}\` es true o false.`, { path: at, received: x })
      out[k] = x
    } else if (r.kind === CHOICE) {
      if (!r.among!.includes(x as string)) throw new KultureError("bad_params", `\`${at}\` es ${r.among!.map((a) => `"${a}"`).join(" o ")}.`, { path: at, received: x, ...(typeof x === "string" && suggest(x, [...r.among!]) ? { hint: suggest(x, [...r.among!]).trim() } : {}) })
      out[k] = x
    } else if (r.kind === NUMBER) {
      if (typeof x !== "number" || !(x >= r.lo! && x <= r.hi!)) throw new KultureError("bad_params", `\`${at}\` va de ${r.lo} a ${r.hi}: ${r.what}.`, { path: at, received: x })
      out[k] = x
    } else if (r.kind === SPOT) {
      if (!(typeof x === "string" && x) && (!Array.isArray(x) || x.length !== 2 || !x.every((n) => number(n) && n >= r.lo! && n <= r.hi!))) throw new KultureError("bad_params", `\`${at}\` es un sitio de la imagen, [x, y], de [0, 0], arriba a la izquierda, a [1, 1], abajo a la derecha (puede caer algo fuera), o el id de un objeto.`, { path: at, received: x, example: { [k]: [0.55, 0.2] } })
      out[k] = x
    } else if (r.kind === PLACE) {
      const names = typeof x === "string" ? [x] : x
      if (!(number(x) && x > 0) && !(Array.isArray(names) && names.length && names.every((n) => typeof n === "string" && n))) throw new KultureError("bad_params", `\`${at}\` son metros desde la cámara, o el id de lo que tiene que salir nítido.`, { path: at, received: x, example: { [k]: 4.5 } })
      out[k] = x
    } else {
      if (!Array.isArray(x) || x.length !== 3 || !x.every(number) || Math.hypot(...(x as number[])) < 1e-9) throw new KultureError("bad_params", `\`${at}\` es una dirección [x, y, z].`, { path: at, received: x, example: { [k]: [-0.5, -0.6, 0.6] } })
      out[k] = x
    }
  }
  return out as T
}
