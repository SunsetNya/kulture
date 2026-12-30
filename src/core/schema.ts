// Validación de parámetros. Cada operación declara qué recibe; aquí se comprueba, se normaliza
// (un número suelto vale como vector uniforme, "z" vale como eje 2...) y, si algo no encaja,
// se devuelve un error que dice exactamente qué corregir. El mismo esquema genera la ayuda.

import { KultureError, suggest } from "./errors.ts"
import { blackbody } from "../render/tone.ts"
import { linearToSrgb } from "../tex/color.ts"

export type Spec = {
  type: "number" | "int" | "bool" | "string" | "vec3" | "vec2" | "axis" | "color" | "enum" | "ref" | "refs" | "faces" | "edges" | "points" | "array" | "object" | "any"
  desc?: string
  optional?: boolean
  default?: unknown
  min?: number
  max?: number
  values?: string[]
  of?: Spec
  props?: Record<string, Spec>
  /** De un objeto { … }: a cuál de sus campos va un texto suelto. */
  short?: string
  /** El texto es el nombre de un objeto o de un material: dentro de un lote vale el que se acaba de crear con él. */
  names?: "object" | "material"
  /** Admite null con un significado propio (soltar, quitar). En los demás, null es como no ponerlo. */
  nullable?: boolean
}

type Opt = Partial<Pick<Spec, "desc" | "optional" | "default" | "min" | "max" | "names" | "nullable">>
const mk = (type: Spec["type"], desc: string, o: Opt = {}, extra: Partial<Spec> = {}): Spec => ({
  type,
  desc,
  ...o,
  ...extra,
  optional: o.optional ?? o.default !== undefined,
})

/** Constructores de esquema. Un parámetro con `default` es opcional. */
export const S = {
  num: (desc: string, o: Opt = {}) => mk("number", desc, o),
  int: (desc: string, o: Opt = {}) => mk("int", desc, o),
  bool: (desc: string, o: Opt = {}) => mk("bool", desc, o),
  str: (desc: string, o: Opt = {}) => mk("string", desc, o),
  vec3: (desc: string, o: Opt = {}) => mk("vec3", desc, o),
  vec2: (desc: string, o: Opt = {}) => mk("vec2", desc, o),
  axis: (desc: string, o: Opt = {}) => mk("axis", desc, o),
  color: (desc: string, o: Opt = {}) => mk("color", desc, o),
  enum: (values: string[], desc: string, o: Opt = {}) => mk("enum", desc, o, { values }),
  /** Un objeto, varios, o un material, por su id. */
  ref: (desc: string, o: Opt = {}) => mk("ref", desc, { names: "object", ...o }),
  refs: (desc: string, o: Opt = {}) => mk("refs", desc, { names: "object", ...o }),
  mat: (desc: string, o: Opt = {}) => mk("ref", desc, { names: "material", ...o }),
  /** Un texto o una lista de textos que no son objetos (nombres de piezas). */
  words: (desc: string, o: Opt = {}) => mk("refs", desc, o),
  faces: (desc = "Selección de caras (por defecto, todas).", o: Opt = {}) => mk("faces", desc, { optional: true, ...o }),
  edges: (desc = "Selección de aristas (por defecto, las vivas).", o: Opt = {}) => mk("edges", desc, { optional: true, ...o }),
  arr: (of: Spec, desc: string, o: Opt = {}) => mk("array", desc, o, { of }),
  obj: (props: Record<string, Spec>, desc: string, o: Opt & Pick<Spec, "short"> = {}) => mk("object", desc, o, { props }),
  points: (desc: string, o: Opt = {}) => mk("points", desc, { optional: true, ...o }),
  any: (desc: string, o: Opt = {}) => mk("any", desc, o),
}

/** Colores con nombre: los básicos de CSS y los de materiales que una IA suele pedir. */
export const NAMED_COLORS: Record<string, string> = {
  white: "#ffffff", black: "#000000", red: "#d0312d", green: "#3a9d4b", blue: "#2f6fde", yellow: "#f2c230",
  orange: "#e8852b", purple: "#7b4bc4", pink: "#e86a9a", brown: "#7a4a2a", gray: "#808080", grey: "#808080",
  silver: "#c0c4c8", gold: "#d4a537", steel: "#8a9199", skin: "#d9a98a", bone: "#e6dfcf",
  cyan: "#22b8cf", magenta: "#c2368c", teal: "#1f8a85", navy: "#1c2f5e", olive: "#74772f", maroon: "#6e1f26",
  lime: "#9bd13a", indigo: "#4b3fa8", violet: "#8b5fd6", turquoise: "#35c4b5", crimson: "#b3202c", coral: "#f0785a",
  salmon: "#f28b7c", beige: "#e3d6bd", ivory: "#f4efe1", cream: "#f3e9cf", tan: "#c9a77a", khaki: "#bfae7a",
  lightgray: "#c8c8c8", lightgrey: "#c8c8c8", darkgray: "#3c3c3c", darkgrey: "#3c3c3c", charcoal: "#2b2d30",
  rust: "#8a3b1c", copper: "#b8693d", bronze: "#8c6239", brass: "#b5952f", iron: "#5a5d61", chrome: "#d7dade",
  aluminum: "#b9bdc2", aluminium: "#b9bdc2", titanium: "#8d8a85", lead: "#5f6468", wood: "#8a5a2e", oak: "#a37a47",
  walnut: "#5a3a22", leather: "#6b4226", rubber: "#1f1f21", concrete: "#9a9892", stone: "#8b877f", sand: "#d2bd8a",
  clay: "#b56a4a", terracotta: "#b5553a", ice: "#cfe8f2", sky: "#7fb4e6", grass: "#4f8a3a", blood: "#6e0f14",
}

const AXES: Record<string, number> = { x: 0, y: 1, z: 2 }

function typeName(v: unknown): string {
  if (v === null) return "null"
  if (Array.isArray(v)) return `lista de ${v.length}`
  return typeof v
}

function bad(path: string, spec: Spec, received: unknown, expected: string, hint?: string): never {
  throw new KultureError("bad_params", `Parámetro "${path}": se esperaba ${expected} y llegó ${typeName(received)} (${JSON.stringify(received)?.slice(0, 80)}).`, {
    path,
    expected,
    received,
    hint: hint ?? spec.desc,
  })
}

/** Color de la luz a una temperatura: "2700K" bombilla cálida, "4000K" oficina, "6500K" día nublado, "9000K" sombra. */
function kelvinColor(k: number): string {
  const c = blackbody(k), m = Math.max(...c)
  return "#" + c.map((v) => Math.round(linearToSrgb(v / m) * 255).toString(16).padStart(2, "0")).join("")
}

/** Normaliza un color a "#rrggbb". Acepta hex, nombre, temperatura ("2700K") o [r,g,b] de 0 a 1. */
export function normalizeColor(v: unknown): string | null {
  if (typeof v === "string") {
    const s = v.trim().toLowerCase()
    if (NAMED_COLORS[s]) return NAMED_COLORS[s]
    const kelvin = /^(\d{4,5})\s*k$/.exec(s)
    if (kelvin && Number(kelvin[1]) >= 1000 && Number(kelvin[1]) <= 15000) return kelvinColor(Number(kelvin[1]))
    if (/^#?[0-9a-f]{6}$/.test(s)) return s.startsWith("#") ? s : `#${s}`
    if (/^#?[0-9a-f]{3}$/.test(s)) {
      const h = s.replace("#", "")
      return `#${h[0]}${h[0]}${h[1]}${h[1]}${h[2]}${h[2]}`
    }
    return null
  }
  if (Array.isArray(v) && v.length === 3 && v.every((n) => typeof n === "number" && n >= 0 && n <= 1)) {
    return "#" + v.map((n) => Math.round(n * 255).toString(16).padStart(2, "0")).join("")
  }
  return null
}

export function hexToRgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16)
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255]
}

function checkValue(v: unknown, spec: Spec, path: string): unknown {
  switch (spec.type) {
    case "number":
    case "int": {
      if (typeof v !== "number" || !Number.isFinite(v)) bad(path, spec, v, "un número")
      if (spec.type === "int" && !Number.isInteger(v)) bad(path, spec, v, "un número entero")
      const n = v as number
      if (spec.min !== undefined && n < spec.min) bad(path, spec, v, `un número ≥ ${spec.min}`)
      if (spec.max !== undefined && n > spec.max) bad(path, spec, v, `un número ≤ ${spec.max}`)
      return n
    }
    case "bool":
      if (typeof v !== "boolean") bad(path, spec, v, "true o false")
      return v
    case "string":
      if (typeof v !== "string" || !v.length) bad(path, spec, v, "un texto")
      return v
    case "vec3": {
      if (typeof v === "number" && Number.isFinite(v)) return [v, v, v]
      if (Array.isArray(v) && v.length === 3 && v.every((n) => typeof n === "number" && Number.isFinite(n))) return [...v]
      if (v && typeof v === "object" && !Array.isArray(v)) {
        const o = v as Record<string, unknown>
        if (["x", "y", "z"].some((k) => k in o) && Object.keys(o).every((k) => k in AXES))
          return [Number(o.x ?? 0), Number(o.y ?? 0), Number(o.z ?? 0)]
      }
      return bad(path, spec, v, "un vector [x, y, z] (o un solo número para los tres ejes)")
    }
    case "vec2": {
      if (typeof v === "number" && Number.isFinite(v)) return [v, v]
      if (Array.isArray(v) && v.length === 2 && v.every((n) => typeof n === "number" && Number.isFinite(n))) return [...v]
      return bad(path, spec, v, "un par [a, b] (o un solo número para los dos)")
    }
    case "axis": {
      if (typeof v === "string" && v.toLowerCase() in AXES) return AXES[v.toLowerCase()]
      if (v === 0 || v === 1 || v === 2) return v
      return bad(path, spec, v, 'un eje: "x", "y" o "z"')
    }
    case "color": {
      const c = normalizeColor(v)
      if (!c) bad(path, spec, v, 'un color: "#rrggbb", un nombre (red, steel, gold...), una temperatura ("2700K") o [r, g, b] de 0 a 1', typeof v === "string" ? `Colores con nombre: ${Object.keys(NAMED_COLORS).join(", ")}.${suggest(v, Object.keys(NAMED_COLORS))}` : undefined)
      return c
    }
    case "enum": {
      if (typeof v !== "string" || !spec.values!.includes(v))
        bad(path, spec, v, `uno de: ${spec.values!.join(", ")}`, typeof v === "string" ? `Valores válidos: ${spec.values!.join(", ")}.${suggest(v, spec.values!)}` : undefined)
      return v
    }
    case "ref":
      if (typeof v !== "string" || !v.length) bad(path, spec, v, "el id de un objeto (texto)")
      return v
    case "refs": {
      if (typeof v === "string" && v.length) return [v]
      if (Array.isArray(v) && v.length && v.every((s) => typeof s === "string" && s.length)) return [...v]
      return bad(path, spec, v, "el id de un objeto o una lista de ids")
    }
    case "faces":
      if (typeof v === "string" || Array.isArray(v) || (v && typeof v === "object")) return v
      return bad(path, spec, v, 'una selección de caras: "top", "+z", {where: "..."}, {facing: [...]}, etc.')
    case "edges":
      if (typeof v === "string" || (v && typeof v === "object")) return v
      return bad(path, spec, v, 'una selección de aristas: "sharp", {sharp: 40}, {between: ["top", "front"]}, {boundaryOf: "top"}, {where: "..."}, etc.')
    case "points":
      if (typeof v === "string" || (v && typeof v === "object")) return v
      return bad(path, spec, v, 'una selección de puntos: { near: [x, y, z] }, { where: "z > 0.4" }, { farthest: "+z" }, "top", "sharp", etc.')
    case "array": {
      if (!Array.isArray(v)) bad(path, spec, v, "una lista")
      const arr = v as unknown[]
      if (spec.min !== undefined && arr.length < spec.min) bad(path, spec, v, `una lista de al menos ${spec.min} elementos`)
      return arr.map((item, i) => checkValue(item, spec.of!, `${path}[${i}]`))
    }
    case "object":
      if (typeof v === "string" && v && spec.short) v = { [spec.short]: v }
      if (!v || typeof v !== "object" || Array.isArray(v)) bad(path, spec, v, "un objeto { ... }")
      return validate(v as Record<string, unknown>, spec.props!, path)
    case "any":
      return v
  }
}

/**
 * Cambia los nombres de objetos y materiales de unos parámetros ya comprobados por lo que diga `find`. En una lista de
 * objetos, `many` puede cambiar uno por varios («piedra.2..300», «piedra.*»).
 */
export function mapNames(v: unknown, spec: Spec, find: (name: string, kind: "object" | "material") => string, many: (name: string) => string[] | null = () => null): unknown {
  if (spec.type === "object" && v && typeof v === "object") {
    const o = v as Record<string, unknown>
    return Object.fromEntries(Object.entries(o).map(([k, x]) => [k, mapNames(x, spec.props![k], find, many)]))
  }
  if (spec.type === "array" && Array.isArray(v)) return v.map((x) => mapNames(x, spec.of!, find, many))
  if (!spec.names) return v
  const one = (x: unknown): unknown => {
    // En un valor libre, { curve: "riel" } también nombra un objeto
    if (spec.type === "any" && x && typeof x === "object" && typeof (x as { curve?: unknown }).curve === "string") return { ...x, curve: one((x as { curve: string }).curve) }
    if (typeof x !== "string") return x
    // Donde cabe uno solo, un rango o un comodín valen si dan uno; si dan más, se dice en vez de elegir por su cuenta
    const set = spec.names === "object" ? many(x) : null
    if (set && set.length > 1) throw new KultureError("bad_params", `Aquí cabe un solo objeto y "${x}" son ${set.length}: ${set.slice(0, 12).join(", ")}${set.length > 12 ? "…" : ""}.`, { received: x, hint: "Di cuál por su id o repite la petición para cada uno." })
    return set ? set[0] : find(x, spec.names!)
  }
  if (spec.type !== "refs" || !Array.isArray(v)) return one(v)
  const sets = v.map((x) => (spec.names === "object" && typeof x === "string" ? many(x) : null))
  // Quien nombra también a la copia («x» y «x.2») sabe cuál es cuál: ahí «x» es x, y no la última que se llamó así
  const said = new Set(v), each = (x: unknown): unknown => { const y = one(x); return y !== x && said.has(y) ? x : y }
  return sets.some(Boolean) ? [...new Set(v.flatMap((x, i) => sets[i] ?? [each(x)]))] : v.map(each)
}

/** Cómo se llama en otros programas lo que aquí tiene otro nombre. Vale el primero que lleve la operación y no se haya escrito ya. */
const ALSO: Record<string, string[]> = {
  visible_camera: ["visibleTo"], visible_diffuse: ["visibleTo"], visible_glossy: ["visibleTo"], visible_transmission: ["visibleTo"], visible_shadow: ["visibleTo"], visible_volume_scatter: ["visibleTo"], visibility: ["visibleTo", "visible"], seen_by: ["visibleTo"], cast_shadow: ["visibleTo"], is_shadow_catcher: ["catcher"], shadow_catcher: ["catcher"], shadowcatcher: ["catcher"], is_holdout: ["holdout"], cutout: ["holdout"], matte: ["holdout"],
  position: ["at", "set", "to"], location: ["at", "set", "to", "position"], pos: ["at", "to", "position"], origin: ["at", "pivot"], center: ["at", "pivot"], centre: ["at"], translate: ["move", "at"], translation: ["move", "at"], coordinates: ["at"],
  rotation: ["rotate"], euler: ["rotate", "rotation"], angles: ["rotate"], degrees: ["turn", "angle"], angle: ["turn"], deg: ["turn", "angle"], dimensions: ["size"], dims: ["size"], extents: ["size"],
  depth: ["height", "distance", "thickness"], length: ["height", "distance", "size"], h: ["height"], r: ["radius"], diameter: ["radius"], radius1: ["radius"], radius2: ["topRadius", "radiusTop"], radius: ["width"],
  object: ["tool", "target", "source", "on", "id"], objects: ["target", "tool", "object"], obj: ["target", "object"], id: ["target", "object"], ids: ["target", "objects"], mesh: ["target", "object"], name: ["target", "file", "clip"], target: ["object", "source", "id", "material"], targets: ["target"], operand: ["tool"], cutter: ["tool"], with: ["tool"], other: ["tool"], tools: ["tool"],
  operation: ["mode"], op: ["mode"], method: ["mode"], kind: ["type"], preset: ["type", "template"], amount: ["width", "distance", "ratio", "thickness", "count"], thickness: ["amount", "width", "depth"], offset: ["distance", "width", "at"], strength: ["amount", "power"], factor: ["amount", "ratio", "scale"], value: ["amount", "distance"], width: ["amount", "size", "thickness"], height: ["size", "depth", "distance"],
  copies: ["count"], number: ["count"], n: ["count"], times: ["count", "repeat"], num: ["count"], repeats: ["repeat"], cycles: ["repeat", "times"], count: ["repeat", "times"], delay: ["start"], begin: ["start"], at_time: ["start", "time"], start_time: ["start"], end_time: ["end"], until: ["end"], seconds: ["duration", "time"], length_seconds: ["duration"], easing: ["ease"], interpolation: ["ease"], curve_type: ["ease"], yoyo: ["back"], pingpong: ["back"], ping_pong: ["back"], alternate: ["back"], reverse: ["back", "arrive"], cyclic: ["closed", "loop"], infinite: ["loop"], forever: ["loop"], hinge: ["pivot"], around: ["pivot"], blend: ["fade"], transition: ["fade"], animation: ["clip"], action: ["clip"], keyframes: ["keys"], frames: ["keys"], points: ["path"], velocity: ["speed"], spacing: ["gap", "stagger"], arc: ["lift"], hop: ["lift"], jump: ["lift"], destination: ["to"], holder: ["by"], parent: ["by"], shape: ["morph"], shapes: ["morph"], weights: ["morph"], iterations: ["levels", "steps", "segments"], level: ["levels"], subdivisions: ["levels", "segments"], divisions: ["segments", "levels"], vertices: ["segments", "points"], sides: ["segments"], resolution: ["segments", "size"], steps: ["segments"],
  selection: ["faces", "edges", "points"], face: ["faces"], edge: ["edges"], vertex: ["points"], verts: ["points"], region: ["faces", "tag"], group: ["parent"], label: ["name", "tag"], filename: ["file"], path: ["file", "points"], output: ["file"],
  colour: ["color"], albedo: ["color"], basecolor: ["color"], diffuse: ["color"], metalness: ["metallic"], metal: ["metallic"], rough: ["roughness"], gloss: ["roughness"], mat: ["material"], materials: ["material"], direction: ["along", "axis"], normal: ["along", "axis"], visible: ["hidden"], intensity: ["level", "power"], energy: ["level", "power"], look_at: ["lookAt"], fov: ["lens"], focal: ["lens"], duration: ["time"], frame: ["time"], bone: ["bones"],
}

/** El parámetro de `names` al que se refiere alguien que escribe `key`, si se sabe. */
export function alsoCalled(key: string, names: string[], given: Record<string, unknown> = {}): string | undefined {
  const k = key.toLowerCase().replace(/[\s-]+/g, "_"), list = Object.hasOwn(ALSO, k) ? ALSO[k] : Object.hasOwn(ALSO, k.replaceAll("_", "")) ? ALSO[k.replaceAll("_", "")] : []
  return list.find((n) => names.includes(n) && given[n] === undefined)
}

/** Comprueba y normaliza un objeto de parámetros contra su esquema. Rechaza los nombres desconocidos. */
export function validate(input: Record<string, unknown>, shape: Record<string, Spec>, path = ""): Record<string, any> {
  const out: Record<string, unknown> = {}
  const names = Object.keys(shape)
  for (const key of Object.keys(input ?? {})) {
    if (!(key in shape)) {
      const same = alsoCalled(key, names, input)
      throw new KultureError("bad_params", `Parámetro desconocido "${path ? path + "." : ""}${key}".${same ? ` Aquí se llama \`${same}\`.` : ""}`, {
        path: `${path ? path + "." : ""}${key}`,
        hint: `${same ? `\`${same}\`: ${shape[same].desc} ` : ""}Parámetros válidos: ${names.join(", ") || "(ninguno)"}.${same ? "" : suggest(key, names)}`,
      })
    }
  }
  for (const key of names) {
    const spec = shape[key]
    const p = path ? `${path}.${key}` : key
    const v = input?.[key]
    if (v === null && spec.nullable) {
      out[key] = null
      continue
    }
    if (v === undefined || v === null) {
      if (spec.default !== undefined) out[key] = structuredClone(spec.default)
      else if (!spec.optional)
        throw new KultureError("bad_params", `Falta el parámetro obligatorio "${p}".`, { path: p, expected: describeType(spec), hint: spec.desc })
      continue
    }
    out[key] = checkValue(v, spec, p)
  }
  return out
}

function describeType(spec: Spec): string {
  switch (spec.type) {
    case "enum":
      return spec.values!.map((v) => `"${v}"`).join(" | ")
    case "array":
      return `${describeType(spec.of!)}[]`
    case "object":
      return `{ ${Object.entries(spec.props!).map(([k, s]) => `${k}${s.optional ? "?" : ""}: ${describeType(s)}`).join(", ")} }`
    case "ref":
      return "id"
    case "refs":
      return "id | id[]"
    case "faces":
      return "selección"
    case "edges":
      return "selección de aristas"
    case "points":
      return "selección de puntos"
    case "number":
    case "int":
      return `${spec.type}${rangeOf(spec)}`
    default:
      return spec.type
  }
}
/** Entre qué valores va un número: sin esto se descubre fallando. Un mínimo diminuto es la manera de pedir que no sea cero. */
function rangeOf({ min, max }: Spec): string {
  if (min === undefined && max === undefined) return ""
  if (min === undefined) return ` hasta ${max}`
  const low = min > 0 && min < 1e-3
  return max === undefined ? (low ? " > 0" : ` ≥ ${min}`) : low ? ` > 0, hasta ${max}` : ` de ${min} a ${max}`
}

/** Texto compacto de los parámetros de una operación, para la ayuda. */
export function describeParams(shape: Record<string, Spec>): { name: string; type: string; required: boolean; default?: unknown; desc: string }[] {
  return Object.entries(shape).map(([name, spec]) => ({
    name,
    type: describeType(spec),
    required: !spec.optional,
    ...(spec.default !== undefined ? { default: spec.default } : {}),
    desc: spec.desc ?? "",
  }))
}
