// Gramática de capas y máscaras: comprueba y normaliza lo que escribe la IA al crear o cambiar un material.
// Solo se usa al ejecutar operaciones. Cada error dice la RUTA exacta y propone el nombre
// correcto: primero con la tabla de sinónimos (lo que una IA trae de otros programas) y después por parecido.
// La misma tabla FIELDS valida y genera la ayuda, así que no se pueden desincronizar.

import { DEEP, RECKON_HELP, Unread, readReckoning } from "./reckon.ts"
import { KultureError, suggest } from "../core/errors.ts"
import { normalizeColor } from "../core/schema.ts"
import { FORMATS, READABLE } from "../io/image.ts"
import { CHANNELS } from "./photo.ts"
import { footageEnd, frameFile } from "./footage.ts"
import { findPhoto, mapFile, sewnTiles } from "./photos.ts"
import { UDIM } from "./udim.ts"
import { REEL_FPS, findReel, isVideo, loadShown } from "./reel.ts"
import { masksIn, type Layer, type LayerSet, type Mask, type Footage, type Photo, type PhotoMaps, type Pieces, MASK_WORDS, MASK_KEYS, MASK_MOD_KEYS, SYNONYMS, AUTO_SIZES, LAYER_EXTRAS } from "./types.ts"

/** Lo más que lleva un trazo de `spot`: cada punto de la superficie los mira todos. */
const MOST_POINTS = 64
type P = { type: "size" | "num" | "int" | "vec3" | "stretch" | "axis" | "axisVec" | "axisAuto" | "enum" | "sizeVec" | "pos" | "points"; min?: number; max?: number; def: unknown; values?: string[]; desc: string }

const size = (field: string): P => ({ type: "size", def: "auto", desc: `Tamaño del rasgo en metros ("auto" = tamaño del objeto / ${AUTO_SIZES[field]}). No es la escala de Blender: 0.02 = rasgos de 2 cm.` })
const seed: P = { type: "int", min: 0, max: 99999, def: 0, desc: "Semilla: otro número, otro dibujo con el mismo aspecto." }

/** Campos de máscara: qué hacen y qué parámetros admiten. */
export const FIELDS: Record<string, { desc: string; params: Record<string, P> }> = {
  noise: {
    desc: "Ruido de nubes: manchas irregulares. Con `coverage` decides cuánta superficie cubre.",
    params: {
      size: size("noise"),
      octaves: { type: "int", min: 1, max: 8, def: 4, desc: "Detalle: más octavas, bordes más rotos." },
      gain: { type: "num", min: 0, max: 1, def: 0.5, desc: "Peso de cada octava respecto a la anterior." },
      lacunarity: { type: "num", min: 1, max: 4, def: 2, desc: "Cuánto más pequeña es cada octava." },
      warp: { type: "num", min: 0, max: 4, def: 0, desc: "Retuerce el dibujo (vetas, mármol)." },
      type: { type: "enum", values: ["fbm", "ridged", "billow"], def: "fbm", desc: "fbm: nubes; ridged: líneas finas y continuas (vetas de mármol, arrugas, grietas); billow: bultos redondos." },
      stretch: { type: "stretch", def: 1, desc: "Alarga los rasgos. Un número, a lo largo de la veta (el lado más largo del objeto o de su pieza): 30 = fibra de madera, cepillado. Un vector, por eje." },
      along: { type: "axisVec", def: null, desc: "Hacia dónde se alarga, con `stretch` en un número: una dirección [x, y, z] cualquiera. Arrugas que cruzan un dedo, arañazos en diagonal, fibras de un músculo." },
      seed,
    },
  },
  cells: {
    desc: "Celdas (Voronoi): piedras, escamas, grietas. Con mode dots, puntos redondos sueltos: lunares, poros, remaches pintados.",
    params: {
      size: size("cells"),
      jitter: { type: "num", min: 0, max: 1, def: 1, desc: "0 = rejilla regular, 1 = celdas irregulares." },
      mode: { type: "enum", values: ["fill", "border", "random", "dots"], def: "fill", desc: "fill: 1 en el centro de la celda y 0 en la junta; border: 1 en la junta; random: un valor por celda; dots: un punto redondo por celda, sin tocarse, en cualquier superficie (jitter 0, en filas)." },
      border: { type: "num", min: 0.005, max: 0.5, def: 0.08, desc: "Anchura de la junta como fracción de la celda (mode border)." },
      radius: { type: "num", min: 0.02, max: 0.5, def: 0.25, desc: "Radio del punto como fracción de la celda (mode dots)." },
      vary: { type: "num", min: 0, max: 1, def: 0, desc: "Cuánto más pequeños pueden ser unos puntos que otros (mode dots): 0.7 para lunares y pecas." },
      soft: { type: "num", min: 0, max: 1, def: 0.2, desc: "Parte del radio que ocupa el borde (mode dots): 1 para un poro o un bulto con `height`." },
      seed,
    },
  },
  stripes: {
    desc: "Rayas paralelas.",
    params: {
      size: size("stripes"),
      axis: { type: "axisVec", def: "z", desc: 'Dirección en la que se repiten: "x", "y", "z" o un vector.' },
      duty: { type: "num", min: 0.01, max: 0.99, def: 0.5, desc: "Fracción del periodo que ocupa la raya." },
      soft: { type: "num", min: 0, max: 1, def: 0.1, desc: "Borde difuminado, como fracción del periodo." },
    },
  },
  rings: {
    desc: "Anillos alrededor de un eje: madera.",
    params: {
      size: size("rings"),
      axis: { type: "axisAuto", def: "auto", desc: 'Eje del tronco: "x", "y", "z" o "auto" (el más largo del objeto).' },
      center: { type: "vec3", def: null, desc: "Punto por donde pasa el eje (por defecto, desplazado para que no salga una diana)." },
      wobble: { type: "num", min: 0, max: 2, def: 0.25, desc: "Irregularidad de los anillos." },
      profile: { type: "enum", values: ["wave", "wood"], def: "wave", desc: "wave: sube y baja suave; wood: oscurece poco a poco y corta de golpe, como un anillo de crecimiento." },
      seed,
    },
  },
  checker: { desc: "Damero 3D.", params: { size: size("checker") } },
  dots: {
    desc: "Puntos en rejilla. Sueltos, o en filas que no dependan de por dónde corta la cara: cells con mode dots.",
    params: { size: size("dots"), radius: { type: "num", min: 0.02, max: 0.5, def: 0.3, desc: "Radio del punto como fracción de la celda." } },
  },
  bricks: {
    desc: "Ladrillos: 1 en el ladrillo, 0 en la junta. Hiladas apiladas en Z.",
    params: {
      size: { type: "sizeVec", def: "auto", desc: `Tamaño [largo, fondo, alto] en metros, un número o "auto".` },
      gap: { type: "num", min: 0, def: null, desc: "Ancho de la junta en metros (0.01 en una pared)." },
      mortar: { type: "num", min: 0, max: 0.5, def: 0.08, desc: "Junta como fracción del alto, si no se da `gap`." },
      offset: { type: "num", min: 0, max: 1, def: 0.5, desc: "Desfase entre hiladas." },
      mode: { type: "enum", values: ["fill", "random"], def: "fill", desc: "fill: 1 en el ladrillo y 0 en la junta; random: un valor por ladrillo (para variar su color con una rampa)." },
      seed,
    },
  },
  weave: {
    desc: "Tejido: 1 en lo alto de cada hilo, 0 en los huecos. Úsalo con `height` y con una rampa de color.",
    params: {
      size: { type: "size", def: "auto", desc: `De hilo a hilo, en metros ("auto" = tamaño del objeto / ${AUTO_SIZES.weave}). Lino 0.0008, vaquero 0.0006, arpillera 0.003, punto gordo 0.008.` },
      mode: { type: "enum", values: ["plain", "twill", "basket", "knit", "slub"], def: "plain", desc: "plain: uno por encima y uno por debajo (lino, lona); twill: en diagonal (vaquero, traje); basket: de dos en dos; knit: punto (jersey); slub: solo hebras gruesas y finas en las dos direcciones, para que la tela se note de lejos." },
    },
  },
  gradient: {
    desc: "Rampa por posición: 0 en `from`, 1 en `to`.",
    params: {
      axis: { type: "axis", def: "z", desc: "Eje local." },
      from: { type: "pos", def: "0%", desc: 'Metros locales o porcentaje de la caja del objeto en ese eje ("0%" = abajo).' },
      to: { type: "pos", def: "100%", desc: "Igual que from." },
    },
  },
  spot: {
    desc: "Una mancha suave en un sitio: 1 en un punto o a lo largo de un trazo, y 0 a `radius` de él. Colorete, una nariz roja, una quemadura, un cerco, una cicatriz.",
    params: {
      at: { type: "points", def: null, desc: "El punto [x, y, z], o hasta 64 puntos del trazo, en metros del objeto." },
      radius: { type: "num", min: 1e-5, def: 0.02, desc: "Hasta dónde llega, en metros." },
      soft: { type: "num", min: 0, max: 1, def: 1, desc: "Qué parte del radio es borde: 1 se apaga desde el centro; 0.1, borde casi duro." },
      mirror: { type: "axis", def: null, desc: "La repite al otro lado de ese eje: \"x\" en una cara." },
    },
  },
  edges: { desc: "Cantos que sobresalen: desgaste, pintura saltada. Sale de la geometría.", params: { width: { type: "size", def: "auto", desc: `Anchura de la franja en metros ("auto" = tamaño del objeto / ${AUTO_SIZES.edges}).` } } },
  cavity: { desc: "Huecos y rincones: suciedad, óxido acumulado. Sale de la geometría.", params: { width: { type: "size", def: "auto", desc: `Anchura en metros ("auto" = tamaño del objeto / ${AUTO_SIZES.cavity}).` } } },
}

const MODS_HELP: Record<string, string> = {
  coverage: "0..1: fracción de la superficie que cubre (0.3 = el 30 %). La forma fácil de decidir «cuánto».",
  sharp: "0..1: dureza del borde de coverage (por defecto 0.7).",
  levels: "[lo, hi]: ajuste fino a mano con smoothstep (no se puede usar con coverage).",
  breakup: "0..2: rompe el borde con ruido (edges y cavity traen 0.6; 0 lo quita).",
  breakupSize: "tamaño en metros del ruido de breakup.",
  power: "exponente: > 1 adelgaza, < 1 engorda.",
  invert: "true: 1 − máscara.",
}

/** Descripción de la gramática para la ayuda (`help { topic: "masks" }`). */
export function maskGrammar() {
  return {
    summary: "Una máscara es un campo de 0 a 1 sobre la superficie: dice DÓNDE actúa una capa. Se evalúa en 3D, en metros del objeto; no hay UV.",
    forms: [
      "0.5 — constante",
      `"edges" — un campo con sus valores por defecto. Cadenas válidas: ${MASK_WORDS.join(", ")}`,
      '{ noise: { size: 0.02 }, coverage: 0.3 } — un campo con parámetros, más ajustes como claves hermanas',
      '{ facing: "+z", within: 45, soft: 15 } — caras que miran hacia una dirección, con caída suave',
      '{ image: "manchas.png", coverage: 0.3 } — una imagen o un canal de una foto (help { topic: "photos" })',
      '{ region: "cuerno*" } — caras de una región (si el objeto no la tiene, vale 0 y se avisa)',
      '{ faces: { where: "c.z > 0.5" } } — cualquier selección de caras',
      '{ mark: "nieve", breakup: 0.4 } — una marca que trae la malla, con un valor en cada vértice (la nieve de mesh.terrain, el hielo de mesh.ground, o la que haga mesh.mark)',
      '{ formula: "smoothstep(0.02, 0.01, abs(length(x, y) - 0.1 - 0.01 * a))", with: { a: { noise: { size: 0.03 } } } } — una cuenta: lo que en otro programa serían nodos de matemáticas',
      "{ and: [m1, m2] } = producto · { or: [m1, m2] } = unión · { not: m } = inverso",
    ],
    fields: Object.fromEntries(
      Object.entries(FIELDS).map(([k, f]) => [k, { does: f.desc, params: Object.fromEntries(Object.entries(f.params).map(([n, p]) => [n, `${p.desc}${p.def !== null ? ` Por defecto ${JSON.stringify(p.def)}.` : ""}`])) }]),
    ),
    formula: RECKON_HELP,
    modifiers: MODS_HELP,
    order: "campo → breakup → coverage o levels → power → invert",
    tip: "Comprueba una máscara en números con ask { what: 'texture', object }: da la cobertura de cada capa.",
  }
}

const fail = (code: string, path: string, message: string, hint?: string, example?: unknown): never => {
  throw new KultureError(code, `${path}: ${message}`, { path, ...(hint ? { hint } : {}), ...(example !== undefined ? { example } : {}) })
}

/** «¿Quisiste decir…?»: primero sinónimos conocidos, después parecido. */
function didYouMean(word: string, options: readonly string[]): string {
  const syn = SYNONYMS[word.toLowerCase()]
  if (syn && options.includes(syn)) return ` ¿Quisiste decir "${syn}"?`
  return suggest(word, [...options])
}

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v)
const isVec3 = (v: unknown): v is [number, number, number] => Array.isArray(v) && v.length === 3 && v.every(isNum)
const AX = ["x", "y", "z"]
const DIRS: Record<string, [number, number, number]> = { "+x": [1, 0, 0], "-x": [-1, 0, 0], "+y": [0, 1, 0], "-y": [0, -1, 0], "+z": [0, 0, 1], "-z": [0, 0, -1] }

function checkParam(v: unknown, p: P, path: string): unknown {
  const range = (n: number) => {
    if (p.min !== undefined && n < p.min) fail("bad_mask", path, `debe ser ≥ ${p.min} (llegó ${n}).`, p.desc)
    if (p.max !== undefined && n > p.max) fail("bad_mask", path, `debe ser ≤ ${p.max} (llegó ${n}).`, p.desc)
    return n
  }
  switch (p.type) {
    case "size":
      if (v === "auto") return v
      if (!isNum(v) || v <= 0) fail("bad_mask", path, `se esperaba un tamaño en metros (> 0) o "auto" y llegó ${JSON.stringify(v)}.`, p.desc)
      return v
    case "sizeVec":
      if (v === "auto") return v
      if (isNum(v) && v > 0) return v
      if (isVec3(v) && v.every((n) => n > 0)) return [...v]
      return fail("bad_mask", path, `se esperaba [largo, fondo, alto] en metros, un número o "auto".`, p.desc)
    case "num":
      if (!isNum(v)) fail("bad_mask", path, `se esperaba un número y llegó ${JSON.stringify(v)}.`, p.desc)
      return range(v as number)
    case "int":
      if (!isNum(v) || !Number.isInteger(v)) fail("bad_mask", path, `se esperaba un número entero y llegó ${JSON.stringify(v)}.`, p.desc)
      return range(v as number)
    case "vec3":
      if (!isVec3(v)) fail("bad_mask", path, `se esperaba un vector [x, y, z] y llegó ${JSON.stringify(v)}.`, p.desc)
      return [...(v as number[])]
    case "stretch": {
      const list = isNum(v) ? [v] : isVec3(v) ? v : fail("bad_mask", path, `se esperaba un número o un vector [x, y, z] y llegó ${JSON.stringify(v)}.`, p.desc)
      if (!(list as number[]).every((n) => n >= 0.01 && n <= 1000)) fail("bad_mask", path, "va de 0.01 a 1000.", p.desc)
      return isNum(v) ? v : [...(v as number[])]
    }
    case "axis":
      if (typeof v !== "string" || !AX.includes(v.toLowerCase())) fail("bad_mask", path, `se esperaba un eje "x", "y" o "z" y llegó ${JSON.stringify(v)}.`, p.desc)
      return (v as string).toLowerCase()
    case "axisAuto":
      if (typeof v !== "string" || ![...AX, "auto"].includes(v.toLowerCase())) fail("bad_mask", path, `se esperaba "x", "y", "z" o "auto" y llegó ${JSON.stringify(v)}.`, p.desc)
      return (v as string).toLowerCase()
    case "axisVec":
      if (typeof v === "string" && AX.includes(v.toLowerCase())) return v.toLowerCase()
      if (isVec3(v) && Math.hypot(v[0], v[1], v[2]) > 1e-9) return [...v]
      return fail("bad_mask", path, `se esperaba un eje "x", "y", "z" o un vector [x, y, z].`, p.desc)
    case "enum":
      if (typeof v !== "string" || !p.values!.includes(v)) fail("bad_mask", path, `se esperaba uno de: ${p.values!.join(", ")}.`, `${p.desc}${typeof v === "string" ? suggest(v, p.values!) : ""}`)
      return v
    case "points": {
      const list = isVec3(v) ? [v] : v
      if (!Array.isArray(list) || !list.length || list.length > MOST_POINTS || !list.every(isVec3)) return fail("bad_mask", path, `se esperaba un punto [x, y, z] o una lista de 1 a ${MOST_POINTS}${Array.isArray(list) && list.length > MOST_POINTS ? `, y hay ${list.length}` : ` y llegó ${JSON.stringify(v)?.slice(0, 80)}`}.`, Array.isArray(list) && list.length > MOST_POINTS ? "Con uno cada par de radios basta: along(puntos, 40).map((s) => s.at) los reparte." : p.desc, [[0, 0, 0.1], [0.02, 0, 0.1]])
      return list.map((q) => [...q])
    }
    case "pos":
      if (isNum(v)) return v
      if (typeof v === "string" && /^-?\d+(\.\d+)?%$/.test(v.trim())) return v.trim()
      return fail("bad_mask", path, `se esperaba una posición en metros o un porcentaje como "45%".`, p.desc)
  }
}

function checkMods(o: Record<string, unknown>, path: string, out: Record<string, unknown>): void {
  const num01 = (k: string, max = 1) => {
    if (o[k] === undefined) return
    if (!isNum(o[k]) || (o[k] as number) < 0 || (o[k] as number) > max) fail("bad_mask", `${path}.${k}`, `debe ser un número de 0 a ${max} (llegó ${JSON.stringify(o[k])}).`, MODS_HELP[k])
    out[k] = o[k]
  }
  num01("coverage")
  num01("sharp")
  num01("breakup", 2)
  if (o.coverage !== undefined && o.levels !== undefined) fail("bad_mask", path, "`coverage` y `levels` no se pueden usar a la vez.", "Usa coverage (fracción de superficie) o levels (umbral a mano), no los dos.")
  if (o.levels !== undefined) {
    const l = o.levels
    if (!Array.isArray(l) || l.length !== 2 || !l.every(isNum) || l[0] === l[1]) fail("bad_mask", `${path}.levels`, "debe ser [lo, hi] con dos números distintos.", MODS_HELP.levels)
    out.levels = [...(l as number[])]
  }
  if (o.breakupSize !== undefined) {
    if (o.breakupSize !== "auto" && (!isNum(o.breakupSize) || o.breakupSize <= 0)) fail("bad_mask", `${path}.breakupSize`, 'debe ser un tamaño en metros o "auto".', MODS_HELP.breakupSize)
    out.breakupSize = o.breakupSize
  }
  if (o.power !== undefined) {
    if (!isNum(o.power) || o.power <= 0 || o.power > 16) fail("bad_mask", `${path}.power`, "debe ser un número mayor que 0 (hasta 16).", MODS_HELP.power)
    out.power = o.power
  }
  if (o.invert !== undefined) {
    if (typeof o.invert !== "boolean") fail("bad_mask", `${path}.invert`, "debe ser true o false.")
    if (o.invert) out.invert = true
  }
}

/** Los huecos de la pila de la tarjeta que pide una máscara, y los sitios donde guarda. */
function roomOf(m: Mask): number {
  if (typeof m !== "object") return 1
  const o = m as Record<string, any>
  if ("formula" in o) { const w = (o.with ?? {}) as Record<string, Mask>, r = readReckoning(o.formula, Object.keys(w)); return Math.max(r.deep, ...r.fields.map((k, i) => r.under[i] + roomOf(w[k]))) }
  return Math.max(1, ...masksIn(m).map((x, i) => roomOf(x) + (i ? 1 : 0)))
}
const slotsOf = (m: Mask): number => { const o = m as Record<string, any>, own = typeof m === "object" && "formula" in o ? readReckoning(o.formula, Object.keys(o.with ?? {})).slots : 0; return own + Math.max(0, ...masksIn(m).map(slotsOf)) }

const MASK_EXAMPLE = { edges: { width: 0.004 }, breakup: 0.6 }

/** Comprueba y normaliza una máscara. */
export function normalizeMask(v: unknown, path: string): Mask {
  if (isNum(v)) {
    if (v < 0 || v > 1) fail("bad_mask", path, `una máscara constante va de 0 a 1 (llegó ${v}).`)
    return v
  }
  if (typeof v === "string") {
    const w = v.trim().toLowerCase()
    if ((MASK_WORDS as readonly string[]).includes(w)) return w
    return fail("bad_mask", path, `"${v}" no es una máscara.`, `Cadenas válidas: ${MASK_WORDS.join(", ")}.${didYouMean(w, MASK_WORDS)} Las regiones van como { region: "${v}" }.`, { region: v })
  }
  if (!v || typeof v !== "object" || Array.isArray(v)) return fail("bad_mask", path, `una máscara es un número, una cadena o un objeto y llegó ${JSON.stringify(v)?.slice(0, 60)}.`, undefined, MASK_EXAMPLE)
  const o = v as Record<string, unknown>
  const kinds = Object.keys(o).filter((k) => (MASK_KEYS as readonly string[]).includes(k))
  for (const k of Object.keys(o)) {
    if ((MASK_KEYS as readonly string[]).includes(k) || (MASK_MOD_KEYS as readonly string[]).includes(k)) continue
    const all = [...MASK_KEYS, ...MASK_MOD_KEYS]
    fail("bad_mask", `${path}.${k}`, `"${k}" no es un campo ni un ajuste de máscara.`, `Campos: ${MASK_KEYS.join(", ")}. Ajustes: ${Object.keys(MODS_HELP).join(", ")}.${didYouMean(k, all)}`, MASK_EXAMPLE)
  }
  if (kinds.length !== 1) fail("bad_mask", path, kinds.length ? `una máscara lleva un solo campo y aquí hay ${kinds.length} (${kinds.join(", ")}).` : "falta el campo de la máscara.", `Para combinar usa { and: [...] } u { or: [...] }. Campos: ${MASK_KEYS.join(", ")}.`, { and: [{ edges: {} }, { noise: {} }] })
  const kind = kinds[0]
  const out: Record<string, unknown> = {}
  const val = o[kind]
  if (FIELDS[kind]) {
    const spec = FIELDS[kind].params
    const inp = val === true || val === undefined || val === null ? {} : val
    if (typeof inp !== "object" || Array.isArray(inp)) fail("bad_mask", `${path}.${kind}`, `los parámetros de ${kind} van en un objeto: { ${kind}: { ${Object.keys(spec)[0]}: … } }.`)
    const params: Record<string, unknown> = {}
    for (const [k, pv] of Object.entries(inp as Record<string, unknown>)) {
      if (!(k in spec)) {
        const sizeWord = ["scale", "frequency", "spacing", "period", "width"].includes(k) && "size" in spec
        fail(
          "bad_mask",
          `${path}.${kind}.${k}`,
          `"${k}" no es un parámetro de ${kind}.`,
          sizeWord
            ? "El tamaño del rasgo es `size`, en metros: 0.02 = rasgos de 2 cm (no es la escala de Blender)."
            : `Parámetros de ${kind}: ${Object.keys(spec).join(", ")}.${didYouMean(k, Object.keys(spec))}`,
        )
      }
      if (pv === undefined || pv === null) continue
      params[k] = checkParam(pv, spec[k], `${path}.${kind}.${k}`)
    }
    if (kind === "noise" && params.along !== undefined && typeof params.stretch !== "number") fail("bad_mask", `${path}.noise.along`, "dice hacia dónde se alarga, y falta cuánto.", "Va con `stretch` en un número: 6 = rasgos seis veces más largos en esa dirección.", { noise: { size: 0.001, type: "ridged", stretch: 6, along: [0.7, 0.7, 0] } })
    const lost = kind === "cells" && params.mode !== "dots" && ["radius", "vary", "soft"].find((k) => k in params)
    if (lost) fail("bad_mask", `${path}.cells.${lost}`, "es de los puntos redondos.", 'Van con mode: "dots".', { cells: { mode: "dots", size: 0.02, [lost]: params[lost] } })
    if (kind === "spot" && !params.at) fail("bad_mask", `${path}.spot.at`, "falta dónde.", FIELDS.spot.params.at.desc, { spot: { at: [0.03, -0.05, 0.1], radius: 0.02 } })
    out[kind] = params
  } else if (kind === "facing") {
    if (typeof val === "string" && DIRS[val.toLowerCase()]) out.facing = val.toLowerCase()
    else if (isVec3(val) && Math.hypot(val[0], val[1], val[2]) > 1e-9) out.facing = [...val]
    else fail("bad_mask", `${path}.facing`, `se esperaba una dirección ("+z", "-x"…) o un vector [x, y, z].`)
    for (const k of ["within", "soft"]) {
      if (o[k] === undefined) continue
      if (!isNum(o[k]) || (o[k] as number) < 0 || (o[k] as number) > 180) fail("bad_mask", `${path}.${k}`, "debe ser un ángulo en grados de 0 a 180.")
      out[k] = o[k]
    }
  } else if (kind === "image") out.image = normalizePhoto(val, `${path}.image`, true)
  else if (kind === "region") {
    const list = Array.isArray(val) ? val : [val]
    if (!list.length || !list.every((s) => typeof s === "string" && s.length)) fail("bad_mask", `${path}.region`, 'se esperaba el nombre de una región o una lista de nombres (admiten comodín: "cuerno*").')
    out.region = Array.isArray(val) ? [...list] : list[0]
  } else if (kind === "faces") {
    if (Array.isArray(val)) fail("bad_mask", `${path}.faces`, "una máscara no admite listas de índices de cara (cambian al editar la malla).", 'Usa una región, una dirección ("+z") o { where: "c.z > 0.5" }.')
    if (typeof val !== "string" && (!val || typeof val !== "object")) fail("bad_mask", `${path}.faces`, 'se esperaba una selección de caras: "top", "+z", { where: "…" }…')
    out.faces = val
  } else if (kind === "mark") {
    if (typeof val !== "string" || !val) fail("bad_mask", `${path}.mark`, 'se esperaba el nombre de una marca de la malla: "nieve".', "Las pone la operación que hizo la malla (mesh.terrain, mesh.ground) o mesh.mark.")
    out.mark = val
  } else if (kind === "and" || kind === "or") {
    if (!Array.isArray(val) || val.length < 1) fail("bad_mask", `${path}.${kind}`, "se esperaba una lista de máscaras.")
    out[kind] = (val as unknown[]).map((m, i) => normalizeMask(m, `${path}.${kind}[${i}]`))
  } else if (kind === "not") out.not = normalizeMask(val, `${path}.not`)
  else if (kind === "formula") {
    const given = o.with ?? {}, example = { formula: "r = length(x, y); smoothstep(0.05, 0.04, r + 0.02 * a)", with: { a: { noise: { size: 0.02 } } } }
    if (typeof val !== "string") fail("bad_mask", `${path}.formula`, "una cuenta es un texto.", RECKON_HELP.how, example)
    if (typeof given !== "object" || given === null || Array.isArray(given)) fail("bad_mask", `${path}.with`, "se esperaba { nombre: máscara }.", RECKON_HELP.how, example)
    const inside = Object.fromEntries(Object.entries(given as Record<string, unknown>).map(([k, m]) => { if (!/^[A-Za-zÀ-ÿ_][\wÀ-ÿ]*$/.test(k)) fail("bad_mask", `${path}.with.${k}`, "ese nombre no se puede usar en una cuenta: letras y números, sin espacios."); return [k, normalizeMask(m, `${path}.with.${k}`)] }))
    try {
      const got = readReckoning(val as string, Object.keys(inside)), lost = Object.keys(inside).filter((k) => !got.fields.includes(k))
      if (lost.length) fail("bad_mask", `${path}.with.${lost[0]}`, "la cuenta no lo usa.")
      if (roomOf({ formula: val as string, with: inside } as Mask) > DEEP || slotsOf({ formula: val as string, with: inside } as Mask) > 16) fail("bad_mask", `${path}.formula`, "es demasiado larga para hacerla de una vez.", "Pon los campos de `with` al principio de la cuenta (a = campo; …), y las partes de dentro de los paréntesis en líneas suyas.")
    } catch (e) {
      if (!(e instanceof Unread)) throw e
      const text = val as string, from = Math.max(0, e.at - 24)
      fail("bad_mask", `${path}.formula`, `${e.message}${e.at < text.length ? ` Aquí: «${from ? "…" : ""}${text.slice(from, e.at)}⟨${text.slice(e.at, e.at + 1)}⟩${text.slice(e.at + 1, e.at + 20)}».` : ""}`, e.hint ?? RECKON_HELP.calls, example)
    }
    out.formula = val
    if (Object.keys(inside).length) out.with = inside
  }
  if (kind !== "formula" && o.with !== undefined) fail("bad_mask", `${path}.with`, "`with` va con `formula`.", RECKON_HELP.how)
  if (kind !== "facing") for (const k of ["within", "soft"]) if (o[k] !== undefined) fail("bad_mask", `${path}.${k}`, `"${k}" solo vale con facing.`)
  checkMods(o, path, out)
  return out as Mask
}

const PHOTO_MAPS: Record<string, keyof PhotoMaps> = {
  color: "color", albedo: "color", diffuse: "color", basecolor: "color", base: "color", normal: "normal", normals: "normal", roughness: "roughness", rough: "roughness", gloss: "gloss", glossiness: "gloss",
  metallic: "metallic", metal: "metallic", metalness: "metallic", height: "height", displacement: "height", disp: "height", bump: "height", ao: "ao", occlusion: "ao", opacity: "opacity", arm: "arm", orm: "arm",
}
/** Otras formas de decir de dónde sale la foto. */
/** Solo de un vídeo. */
const REEL_KEYS = ["fps", "start", "from", "seconds", "loop"]
const PHOTO_FROM = ["file", "image", "photo", "id", "path", "src", "folder", "texture"]
const PHOTO_HELP: Record<string, string> = {
  file: `de dónde sale: un nombre de la biblioteca ("oak_wood_planks"), una imagen de proyectos/ ("fotos/pared.jpg"; vale ${FORMATS}) o una carpeta con sus mapas. Si la superficie va en losetas UDIM (piel.1001.png, piel.1002.png…), "piel.<UDIM>.png". En vez de file, los mapas uno a uno: color, normal, roughness (o gloss), metallic, height, ao, opacity, arm`,
  size: "metros que mide la foto entera: el ancho, o [ancho, alto]. La biblioteca ya trae el suyo. Con project: \"uv\" no hace falta: sin decirla, la imagen llena el cuadrado de las UV de borde a borde, sea apaisada o no; un número la dejaría con su proporción",
  turn: "grados que se gira",
  offset: "[u, v] metros que se corre",
  project: '"box" (por defecto): cada cara la ve de frente, sin UV · "x", "y", "z": desde un solo eje · "uv": como la has puesto con uv.unwrap o uv.project, o como la trae una malla importada',
  sheet: 'con project: "uv", otro juego de UV de los que trajo la malla, por su nombre (los dice ask object, en `painted`)',
  repeat: '"tile": seguida · "mirror": en espejo, para fotos que no casan (se elige sola) · "random": trozos al azar mezclados; quita la repetición en suelos, hierba, tierra y estuco (no sirve para baldosas ni tablas) · "clamp": una sola vez, y alrededor el color de su borde',
  relief: "fuerza del relieve: 1 = el de la foto, 0 lo quita, -1 lo invierte",
  depth: "metros entre lo más hondo y lo más alto, si el relieve sale de un mapa de altura (o de lo claro y lo oscuro, con bump: true)",
  bump: "true: sin mapas de relieve, lo saca de lo claro y lo oscuro del color",
  alpha: '"cut": lo transparente agujerea el objeto (hojas, encaje, rejas) · "blend": deja ver lo de debajo · "ignore"',
  glow: "la foto o el vídeo da luz con sus colores (pantalla 2, letrero 5). Se anima: anim.tween { material, glow }",
  video: 'en vez de una foto, un vídeo que corre con la escena (una tele, un móvil, un cartel): un MP4 de proyectos/ ("tele/programa.mp4"; se reparte en fotogramas una vez, con ffmpeg) o una carpeta con los fotogramas numerados, que vale siempre',
  fps: `del vídeo: a cuántos fotogramas por segundo se ve. Un MP4 trae los suyos; una carpeta, ${REEL_FPS}`,
  start: "del vídeo: segundo de la escena en que echa a andar (0). Hasta entonces se ve quieto en el primer fotograma",
  from: "del vídeo: desde qué segundo suyo se ve (0)",
  seconds: "del vídeo: cuánto se ve, en segundos suyos (todo)",
  loop: "del vídeo: true, vuelve a empezar al acabar. Si no, se queda en el último fotograma",
  dx: "true: el mapa de normales es de tipo DirectX (verde hacia abajo)",
}
/** Para la ayuda: cómo se pone una foto. */
export const photoHelp = () => ({
  summary: "Una foto (con sus mapas de relieve, rugosidad y metal si los hay) puesta sobre la superficie en metros reales. No hacen falta UV.",
  params: PHOTO_HELP,
  examples: [
    { op: "material.create", name: "suelo", photo: "oak_wood_planks" },
    { op: "material.create", name: "pared", photo: { file: "ladrillo_viejo", size: 3, turn: 90 }, color: "#a86a52" },
    { op: "layer.add", material: "acero", name: "oxido", set: { photo: "rust_coarse" }, mask: { cavity: {} } },
    { op: "material.decal", target: "botella", image: "logos/etiqueta.png", facing: "-y", size: 0.08 },
    { op: "material.decal", target: "tele", image: { video: "tele/programa.mp4", start: 1.5, loop: true }, facing: "-y", size: "fit", glow: 3 },
  ],
  notes: [
    "Una pantalla con vídeo: material.decal { target, image: { video, start, loop }, facing: '-y', size: 'fit', glow: 3 }, y encima layer.add { material, name: 'cristal', set: { color: '#050506', roughness: 0.12 } }: el cristal apagado es negro y la imagen es solo luz, que alumbra la habitación. look { time }, render { time } y el vídeo enseñan el fotograma de ese segundo; el visor y lo que se exporta, el primero.",
    "`color` junto a `photo` es el color MEDIO que debe quedar: la foto pone las diferencias. `roughness` y `metallic`, igual.",
    "Con `pieces`, cada tabla o cada parte sale de otro trozo de la foto, con el alto de la foto a lo largo de la veta.",
    "Encima se pueden poner más capas: suciedad en los huecos, desgaste en los cantos, otra foto con su máscara.",
  ],
})

/** Lo que se ha dicho de un vídeo: qué fotogramas son, a qué ritmo van y desde qué segundo. */
function reelOf(o: Record<string, unknown>, path: string): { video: Footage; name: string } {
  const example = { video: "tele/programa.mp4", start: 2, loop: true, glow: 3 }
  if (typeof o.video !== "string" || !o.video.trim()) return fail("bad_params", `${path}.video`, "se esperaba la ruta de un vídeo o de una carpeta de fotogramas.", PHOTO_HELP.video, example)
  const num = (k: string, lo: number, hi: number, def: number): number => {
    const n = o[k] ?? def
    return isNum(n) && n >= lo && n <= hi ? n : fail("bad_params", `${path}.${k}`, `debe ser un número de ${lo} a ${hi} (llegó ${JSON.stringify(n)}).`, PHOTO_HELP[k], example)
  }
  if (o.loop !== undefined && typeof o.loop !== "boolean") fail("bad_params", `${path}.loop`, "es true o false.", PHOTO_HELP.loop, example)
  const reel = findReel(o.video.trim(), `${path}.video`), fps = num("fps", 0.1, 240, reel.fps ?? REEL_FPS), start = num("start", 0, 3600, 0), all = reel.count / fps
  const skip = Math.round(num("from", 0, 1e5, 0) * fps)
  if (skip >= reel.count) fail("bad_params", `${path}.from`, `el vídeo dura ${Number(all.toFixed(2))} s: en el ${o.from} ya ha acabado.`, PHOTO_HELP.from, example)
  const count = Math.max(1, Math.min(reel.count - skip, Math.round(num("seconds", 0, 1e5, all) * fps)))
  return { name: reel.name, video: { frames: reel.frames, first: reel.first + skip, count, fps, ...(start ? { start } : {}), ...(o.loop ? { loop: true } : {}), ...(reel.file ? { file: reel.file } : {}) } }
}
/** Lo que se cuenta de un vídeo ya puesto. */
export const footageInfo = (v: Footage) => ({ frames: v.count, fps: Number(v.fps.toFixed(3)), start: v.start ?? 0, end: Number(footageEnd(v).toFixed(3)), ...(v.loop ? { loop: true } : {}) })

/** Comprueba y normaliza una foto: encuentra sus imágenes, las lee y pone su medida en metros. */
export function normalizePhoto(v: unknown, path: string, mask = false): Photo & { channel?: (typeof CHANNELS)[number] } {
  const example = { file: "fotos/pared.jpg", size: 2 }
  if (typeof v === "string") v = { file: v }
  if (!v || typeof v !== "object" || Array.isArray(v)) return fail("bad_params", path, `una foto es un nombre, una ruta o { file, size, … } y llegó ${JSON.stringify(v)?.slice(0, 60)}.`, PHOTO_HELP.file, example)
  const o = { ...(v as Record<string, unknown>) }
  // Lo que ya está normalizado (al cambiar una capa) vuelve a pasar por aquí
  const done = o.maps && typeof o.maps === "object" ? (o.maps as PhotoMaps) : null
  let maps: PhotoMaps = done ? { ...done } : {}, name = typeof o.name === "string" ? o.name : undefined, known: [number, number] | undefined, patch: { size: [number, number]; offset: [number, number] } | undefined
  const place = o.place as Photo["place"], kept = done && o.video && typeof o.video === "object" ? (o.video as Footage) : undefined
  for (const k of ["maps", "name", "place", ...(kept ? ["video"] : [])]) delete o[k]
  // Un vídeo se puede dar también como si fuera una foto: { file: "tele/programa.mp4" }
  const said = PHOTO_FROM.find((k) => typeof o[k] === "string" && isVideo((o[k] as string).trim()))
  if (said && o.video === undefined) {
    o.video = o[said]
    delete o[said]
  }
  let video = kept
  if (o.video !== undefined) {
    const reel = reelOf(o, path)
    maps = { color: frameFile(reel.video, 0) }
    ;({ video, name } = reel)
    for (const k of ["video", ...REEL_KEYS]) delete o[k]
    if (o.color !== undefined) fail("bad_params", `${path}.color`, "con un vídeo, el color sale de él.")
  } else {
    const stray = REEL_KEYS.find((k) => o[k] !== undefined)
    if (stray) fail("bad_params", `${path}.${stray}`, `"${stray}" es de un vídeo, y aquí hay una foto.`, `Para cambiar cómo se ve un vídeo ya puesto, dilo entero. ${PHOTO_HELP.video}.`, { video: "tele/programa.mp4", [stray]: o[stray] })
  }
  for (const k of PHOTO_FROM) {
    if (o[k] === undefined) continue
    if (video) fail("bad_params", `${path}.${k}`, "o una foto o un vídeo, no los dos.", PHOTO_HELP.video)
    if (typeof o[k] !== "string" || !(o[k] as string).trim()) fail("bad_params", `${path}.${k}`, "se esperaba el nombre de una foto o su ruta.", PHOTO_HELP.file, example)
    const f = findPhoto((o[k] as string).trim(), `${path}.${k}`)
    maps = { ...f.maps }
    known = f.size
    name = f.name
    patch = f.patch
    delete o[k]
    break
  }
  if (typeof o.alpha === "string" && READABLE.test(o.alpha)) {
    o.opacity = o.alpha
    delete o.alpha
  }
  for (const [k, val] of Object.entries(o)) {
    const map = PHOTO_MAPS[k.toLowerCase()]
    if (!map || typeof val !== "string") continue
    if (UDIM.test(val)) { const { ref, ...own } = sewnTiles(val, `${path}.${k}`, map === "color" ? "color" : "data"); if (patch && JSON.stringify(patch) !== JSON.stringify(own)) fail("bad_params", `${path}.${k}`, "sus losetas no son las mismas que las de los otros mapas.", "Han de llevar los mismos números."); (maps as Record<string, unknown>)[map] = ref; patch = own } else (maps as Record<string, unknown>)[map] = mapFile(val, `${path}.${k}`)
    delete o[k]
  }
  if (!Object.keys(maps).length) fail("bad_params", path, "falta decir qué foto es.", PHOTO_HELP.file, example)
  if (o.bump === true && !maps.normal && !maps.height) maps.bump = true
  if (o.dx === true && maps.normal) maps.normalDown = true
  let data
  try {
    data = loadShown({ maps, size: [1, 1], ...(video ? { video } : {}) })
  } catch (e) {
    if (e instanceof KultureError && e.code !== "not_found") throw new KultureError(e.code, `${path}: ${e.message}`, { path, ...(e.details.hint ? { hint: e.details.hint } : {}) })
    return fail("bad_params", path, `no se puede leer: ${(e as Error).message}`)
  }
  for (const k of ["bump", "dx"]) delete o[k]
  // Unas losetas van en sus cuadrados de las UV
  if (patch) { o.project ??= "uv"; o.size ??= patch.size; o.offset ??= patch.offset; o.repeat ??= "clamp" }
  const ratio = data.height / data.width
  // Con UV, sin decir medida, la imagen entera en el cuadrado de 0 a 1: es como se reparte una cara, sea apaisada o no
  let size: [number, number] = o.project === "uv" && o.size === undefined ? [1, 1] : (known ?? [1, ratio])
  if (o.size !== undefined) {
    const s = o.size
    if (isNum(s) && s > 0) size = [s, s * (known ? known[1] / known[0] : ratio)]
    else if (Array.isArray(s) && s.length === 2 && s.every((n) => isNum(n) && n > 0)) size = [s[0], s[1]]
    else fail("bad_params", `${path}.size`, `se esperaba el ancho en metros o [ancho, alto] y llegó ${JSON.stringify(s)}.`, PHOTO_HELP.size)
  }
  const out: Photo & { channel?: (typeof CHANNELS)[number] } = { maps, ...(video ? { video } : {}), ...(name ? { name } : {}), size: [Number(size[0].toPrecision(6)), Number(size[1].toPrecision(6))] }
  delete o.size
  const num = (k: "turn" | "relief" | "depth" | "glow", lo: number, hi: number, def: number) => {
    const n = o[k]
    if (n === undefined) return
    if (!isNum(n) || n < lo || n > hi) fail("bad_params", `${path}.${k}`, `debe ser un número de ${lo} a ${hi} (llegó ${JSON.stringify(n)}).`, PHOTO_HELP[k])
    if (n !== def) out[k] = n as number
    delete o[k]
  }
  num("turn", -360, 360, 0)
  num("relief", -10, 10, 1)
  num("depth", 0, 1, -1)
  // El 0 se guarda: una pantalla apagada se puede encender
  num("glow", 0, 1000, -1)
  if (o.offset !== undefined) {
    const s = o.offset
    if (!Array.isArray(s) || s.length !== 2 || !s.every(isNum)) fail("bad_params", `${path}.offset`, "se esperaba [u, v] en metros.")
    if ((s as number[]).some((n) => n)) out.offset = [(s as number[])[0], (s as number[])[1]]
    delete o.offset
  }
  const pickOne = (k: "project" | "repeat" | "alpha", values: string[], def?: string) => {
    const s = o[k]
    if (s === undefined) return
    if (typeof s !== "string" || !values.includes(s)) fail("bad_params", `${path}.${k}`, `se esperaba uno de: ${values.join(", ")}.`, PHOTO_HELP[k])
    if (s !== def) (out as Record<string, unknown>)[k] = s
    delete o[k]
  }
  pickOne("project", ["box", "x", "y", "z", "uv"], "box")
  if (o.sheet !== undefined) {
    if (typeof o.sheet !== "string" || !o.sheet || out.project !== "uv") fail("bad_params", `${path}.sheet`, "es el nombre de otro juego de UV de la malla, y va con project: \"uv\".", PHOTO_HELP.sheet)
    out.sheet = o.sheet as string
    delete o.sheet
  }
  pickOne("repeat", ["tile", "mirror", "random", "clamp"])
  pickOne("alpha", ["cut", "blend", "ignore"])
  if (out.alpha === "ignore" && !mask) maps.solid = true
  else delete maps.solid
  if (mask && o.channel !== undefined) {
    if (typeof o.channel !== "string" || !(CHANNELS as readonly string[]).includes(o.channel)) fail("bad_params", `${path}.channel`, `se esperaba uno de: ${CHANNELS.join(", ")}.`)
    if (o.channel !== "luminance") out.channel = o.channel as (typeof CHANNELS)[number]
    delete o.channel
  }
  if (place) out.place = place
  const left = Object.keys(o).find((k) => o[k] !== undefined && o[k] !== null)
  if (left) {
    const all = [...Object.keys(PHOTO_HELP), ...new Set(Object.values(PHOTO_MAPS)), ...(mask ? ["channel"] : [])], scale = ["scale", "tiling", "tile", "width"].includes(left.toLowerCase())
    fail("bad_params", `${path}.${left}`, `"${left}" no es un parámetro de una foto.`, scale ? `La medida es \`size\`: ${PHOTO_HELP.size}.` : `Parámetros: ${all.join(", ")}.${didYouMean(left, all)}`, example)
  }
  return out
}

const SET_KEYS = ["color", "metallic", "roughness", "emissive", "emissiveStrength", "opacity", "transmission", "height", "fill", "photo", ...LAYER_EXTRAS]

/** Comprueba y normaliza lo que una capa cambia. */
export function normalizeLayerSet(v: unknown, path: string, tallest = 0.05): LayerSet {
  if (!v || typeof v !== "object" || Array.isArray(v)) return fail("bad_params", path, "`set` es un objeto con lo que la capa cambia.", `Propiedades: ${SET_KEYS.join(", ")}.`, { color: "#8a3b1c", roughness: 0.9 })
  const o = v as Record<string, unknown>
  const out: LayerSet = {}
  for (const [k, val] of Object.entries(o)) {
    if (val === undefined || val === null) continue
    const p = `${path}.${k}`
    if (!SET_KEYS.includes(k)) {
      const relief = ["bump", "normal", "displacement", "relief"].includes(k.toLowerCase())
      fail("bad_params", p, `"${k}" no es una propiedad de capa.`, relief ? "El relieve se da con `height`, en metros: 0.0005 = medio milímetro (negativo hunde)." : `Propiedades: ${SET_KEYS.join(", ")}.${didYouMean(k, SET_KEYS)}`)
    }
    if (k === "color" && val && typeof val === "object" && !Array.isArray(val)) {
      // Lo pintado en los vértices
      const { vertex, alpha, ...more } = val as Record<string, unknown>, odd = Object.keys(more)[0]
      if (odd !== undefined || typeof vertex !== "string" || !vertex || (alpha !== undefined && typeof alpha !== "boolean")) fail("bad_params", p, odd !== undefined ? `"${odd}" no va aquí.` : "el color que la malla lleva pintado se pide por su nombre.", "{ vertex: \"color\" }, con el nombre que le dio mesh.paint o el archivo del que vino; con alpha: true cuenta también su opacidad.", { vertex: "color" })
      out.color = { vertex: vertex as string, ...(alpha ? { alpha: true as const } : {}) }
    } else if ((k === "color" || k === "emissive") && Array.isArray(val) && val.length && !val.every(isNum)) {
      // Rampa de colores
      if (val.length < 2 || val.length > 8) fail("bad_params", p, `una rampa lleva de 2 a 8 colores (llegaron ${val.length}).`)
      out[k] = val.map((c, i) => normalizeColor(c) ?? (fail("bad_params", `${p}[${i}]`, `no es un color: ${JSON.stringify(c)}.`) as never))
    } else if (k === "color" || k === "emissive") {
      const c = normalizeColor(val)
      if (!c) fail("bad_params", p, `no es un color: ${JSON.stringify(val)}.`, 'Un color es "#rrggbb", un nombre (rust, steel, gold…) o [r, g, b] de 0 a 1.')
      out[k] = c!
    } else if (k === "photo") out.photo = normalizePhoto(val, p)
    else if (k === "height") {
      if (!isNum(val)) fail("bad_params", p, "debe ser un número en metros.")
      if (Math.abs(val as number) > tallest) fail("bad_params", p, `${val} m es demasiado relieve.`, "`height` va en metros y solo cambia el sombreado (la silueta no): 0.0005 = medio milímetro; lo normal es entre 0.0001 y 0.005. Más de 0.05, solo con un dibujo grande: hasta la cuarta parte de su `size` (una montaña).")
      out.height = val as number
    } else {
      const max = k === "emissiveStrength" || k === "film" ? 1000 : 1
      if (!isNum(val) || val < 0 || val > max) fail("bad_params", p, `debe ser un número de 0 a ${max} (llegó ${JSON.stringify(val)}).`)
      ;(out as Record<string, unknown>)[k] = val
    }
  }
  if (out.photo?.video && out.color !== undefined) fail("bad_params", `${path}.color`, "un vídeo ya trae los colores de cada fotograma.", 'Para teñirlo u oscurecerlo, otra capa encima con { color }, blend: "multiply"; para que brille más o menos, glow.', { name: "tinte", set: { color: "#8899ff" }, blend: "multiply" })
  if (out.photo && out.color && typeof out.color === "object" && !Array.isArray(out.color)) fail("bad_params", `${path}.color`, "con `photo`, el color es uno solo: el medio que debe quedar.", "Lo pintado en los vértices, en otra capa encima, con blend: \"multiply\".")
  if (out.photo && Array.isArray(out.color)) fail("bad_params", `${path}.color`, "con `photo`, el color es uno solo: el medio que debe quedar.", "Para teñir por zonas, pon la rampa en otra capa, encima, con blend: \"multiply\".")
  if (!Object.keys(out).length) fail("bad_params", path, "la capa no cambia nada: `set` está vacío.", `Propiedades: ${SET_KEYS.join(", ")}.`, { color: "#8a3b1c" })
  return out
}

/** El rasgo más grande que se pide en una máscara, en metros (0 si no se dice): el relieve va en proporción. */
function largest(m: unknown): number {
  if (!m || typeof m !== "object") return 0
  return Math.max(0, ...Object.entries(m).map(([k, v]) => (k === "size" && isNum(v) ? v : largest(v))))
}

/** Lo más que puede sobresalir una capa con esa máscara. */
export const tallestOn = (mask: unknown): number => Math.max(0.05, largest(mask) / 4)

const LAYER_KEYS = ["name", "set", "mask", "amount", "blend"]

/** Comprueba y normaliza una capa. `fallbackName` se usa si no trae nombre. */
export function normalizeLayer(v: unknown, path: string, fallbackName?: string): Layer {
  if (!v || typeof v !== "object" || Array.isArray(v)) return fail("bad_params", path, "una capa es un objeto { name, set, mask?, amount?, blend? }.", undefined, { name: "oxido", set: { color: "rust", roughness: 0.9 }, mask: { cavity: {} } })
  const o = v as Record<string, unknown>
  for (const k of Object.keys(o)) if (!LAYER_KEYS.includes(k)) fail("bad_params", `${path}.${k}`, `"${k}" no es un campo de capa.`, `Campos: ${LAYER_KEYS.join(", ")}.${didYouMean(k === "opacity" || k === "strength" ? "strength" : k, LAYER_KEYS)}`)
  const name = o.name === undefined ? fallbackName : o.name
  if (typeof name !== "string" || !name.trim()) fail("bad_params", `${path}.name`, "la capa necesita un nombre (texto).")
  const out: Layer = { name: (name as string).trim(), set: normalizeLayerSet(o.set, `${path}.set`, tallestOn(o.mask)) }
  if (o.mask !== undefined && o.mask !== null) out.mask = normalizeMask(o.mask, `${path}.mask`)
  if (o.amount !== undefined) {
    if (!isNum(o.amount) || o.amount < 0 || o.amount > 1) fail("bad_params", `${path}.amount`, `va de 0 a 1 (llegó ${JSON.stringify(o.amount)}).`)
    if (o.amount !== 1) out.amount = o.amount as number
  }
  if (o.blend !== undefined) {
    if (o.blend !== "mix" && o.blend !== "multiply" && o.blend !== "add") fail("bad_params", `${path}.blend`, `mezcla desconocida: ${JSON.stringify(o.blend)}.`, 'Mezclas: "mix" (sustituye), "multiply" (oscurece), "add" (aclara).')
    if (o.blend !== "mix") out.blend = o.blend as Layer["blend"]
  }
  return out
}

const PIECES_HELP: Record<string, string> = {
  by: '"object": el objeto entero es una pieza · "parts": cada parte suelta de la malla (patas y travesaños de una silla) · "tiles": tablas, losas o ladrillos de `size`',
  size: "[largo, ancho] en metros (solo tiles)",
  along: 'hacia dónde va el largo: "auto", "x", "y" o "z" (tiles; en las paredes, "z" = tablas de pie)',
  offset: "cuánto se corre cada hilada, en fracciones del largo: 0.5 ladrillo, 0.37 tarima, 0 cuadrícula (tiles)",
  gap: "anchura de la junta en metros; 0 = sin junta (tiles)",
  gapColor: "color de la junta (tiles)",
  vary: "0..1: cuánto cambia el tono de una pieza a otra",
  colors: 'una paleta de 2 a 24 colores: cada pieza sale de uno de ellos, al azar (libros, caramelos, coches, mosaico): ["#8c2f2b", "#2f4a6d", "#d9b45b"]',
  tilt: "inclinación al azar de cada losa: rompe el reflejo como en un suelo de verdad (tiles; 0.004)",
  seed: "otro número, otro reparto",
}
/** Para la ayuda: cómo se corta un material en piezas. */
export const piecesHelp = () => ({
  summary: "De qué piezas está hecho el material: cada una sale de otro sitio del bloque y lleva la veta a lo largo de su lado más largo. Sin `pieces`, un solo dibujo para todo el objeto.",
  params: PIECES_HELP,
  examples: [{ by: "parts" }, { by: "object", vary: 0.25 }, { by: "object", colors: ["#8c2f2b", "#2f4a6d", "#d9b45b", "#3f6b4a"] }, { by: "tiles", size: [1.4, 0.14], gap: 0.0015 }, { by: "tiles", size: [0.24, 0.07], offset: 0.5, gap: 0.01, gapColor: "#b8b0a4" }],
})

/** Comprueba y normaliza `pieces`. null = quitarlo. */
export function normalizePieces(v: unknown, path = "pieces"): Pieces | null {
  if (v === null || v === false || v === "none") return null
  const o: Record<string, unknown> = typeof v === "string" ? { by: v } : v && typeof v === "object" && !Array.isArray(v) ? { ...(v as object) } : fail("bad_params", path, `se esperaba "object", "parts" o { by, … } y llegó ${JSON.stringify(v)}.`, PIECES_HELP.by, { by: "parts" })
  for (const k of Object.keys(o)) if (!(k in PIECES_HELP)) fail("bad_params", `${path}.${k}`, `"${k}" no es un campo de pieces.`, `Campos: ${Object.keys(PIECES_HELP).join(", ")}.${didYouMean(k, Object.keys(PIECES_HELP))}`)
  if (o.by === undefined && o.size !== undefined) o.by = "tiles"
  const kinds = ["object", "parts", "tiles"]
  if (typeof o.by !== "string" || !kinds.includes(o.by)) fail("bad_params", `${path}.by`, `se esperaba uno de: ${kinds.join(", ")}.`, `${PIECES_HELP.by}.${typeof o.by === "string" ? suggest(o.by, kinds) : ""}`, { by: "tiles", size: [1.4, 0.14] })
  const out: Pieces = { by: o.by as Pieces["by"] }
  const num = (k: "offset" | "gap" | "vary" | "tilt" | "seed", max: number) => {
    if (o[k] === undefined) return
    if (!isNum(o[k]) || (o[k] as number) < 0 || (o[k] as number) > max) fail("bad_params", `${path}.${k}`, `debe ser un número de 0 a ${max} (llegó ${JSON.stringify(o[k])}).`, PIECES_HELP[k])
    out[k] = o[k] as number
  }
  if (o.colors !== undefined) {
    if (!Array.isArray(o.colors) || o.colors.length < 2 || o.colors.length > 24) fail("bad_params", `${path}.colors`, "es una lista de 2 a 24 colores.", PIECES_HELP.colors)
    out.colors = (o.colors as unknown[]).map((c, i) => normalizeColor(c) ?? (fail("bad_params", `${path}.colors[${i}]`, `no es un color: ${JSON.stringify(c)}.`) as never))
  }
  num("offset", 1)
  num("gap", 1)
  num("vary", 1)
  num("tilt", 0.3)
  num("seed", 99999)
  if (o.by === "tiles") {
    const s = isNum(o.size) ? [o.size, o.size] : o.size
    if (!Array.isArray(s) || s.length !== 2 || !s.every((n) => isNum(n) && n > 0)) fail("bad_params", `${path}.size`, "las losas o tablas necesitan `size`: [largo, ancho] en metros.", undefined, { by: "tiles", size: [1.4, 0.14] })
    out.size = [(s as number[])[0], (s as number[])[1]]
  } else if (o.size !== undefined) fail("bad_params", `${path}.size`, `\`size\` solo vale con by: "tiles".`)
  if (o.along !== undefined) {
    if (typeof o.along !== "string" || ![...AX, "auto"].includes(o.along)) fail("bad_params", `${path}.along`, 'se esperaba "auto", "x", "y" o "z".', PIECES_HELP.along)
    if (o.along !== "auto") out.along = o.along as Pieces["along"]
  }
  if (o.gapColor !== undefined) out.gapColor = normalizeColor(o.gapColor) ?? (fail("bad_params", `${path}.gapColor`, `no es un color: ${JSON.stringify(o.gapColor)}.`) as never)
  return out
}

/** Comprueba y normaliza la pila de capas de un material (de abajo arriba). */
export function normalizeLayers(input: unknown, path = "layers"): Layer[] {
  if (!Array.isArray(input)) return fail("bad_params", path, "`layers` es una lista de capas, de abajo arriba.", undefined, [{ name: "oxido", set: { color: "rust" }, mask: "cavity" }])
  if (input.length > 32) fail("bad_params", path, `demasiadas capas (${input.length}; máximo 32).`)
  const out = input.map((l, i) => normalizeLayer(l, `${path}[${i}]`, `capa-${i + 1}`))
  const seen = new Set<string>()
  out.forEach((l, i) => {
    if (seen.has(l.name)) fail("bad_params", `${path}[${i}].name`, `hay dos capas llamadas "${l.name}".`, "Cada capa necesita un nombre único dentro del material.")
    seen.add(l.name)
  })
  return out
}
