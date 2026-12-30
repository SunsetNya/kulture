// Los pasos del laboratorio: qué se puede pedir y cómo se entiende. La tabla es también la ayuda. Un acabado es una lista de pasos, y cada uno, un verbo con sus
// ajustes: [{ exposure: 0.3 }, { glow: { amount: 0.4 } }, { curves: { all: [[0, 0], [0.25, 0.2], [1, 1]] } }].

import { KultureError, suggest } from "../core/errors.ts"
import { CHOICE, COLOR, GROUP, NUMBER, PLACE, type Rule, YES, read } from "../draw/read.ts"
import { BLENDS } from "./bend.ts"

const n = (lo: number, hi: number, what: string): Rule => ({ kind: NUMBER, lo, hi, what }), color = (what: string): Rule => ({ kind: COLOR, what }), yes = (what: string): Rule => ({ kind: YES, what }), one = (among: readonly string[], what: string): Rule => ({ kind: CHOICE, among, what })
/** Lo que no cabe en la tabla de siempre: listas, puntos, imágenes. Lo lee quien lo usa. */
const ANY = "libre"
const free = (what: string): Rule => ({ kind: ANY, what })
const wheel = (what: string): Rule => ({ kind: GROUP, what, inside: { color: color("hacia qué color, tanto más cuanto más vivo"), light: n(-1, 1, "más claras o más oscuras (0)") } })
const PLACED: Record<string, Rule> = {
  image: free("qué imagen: el nombre que le diste con `as`, o un archivo de proyectos/"), how: one(BLENDS, "cómo se junta: over (encima), under (detrás), add, subtract, multiply, screen, overlay, softlight, difference, lighten, darken, replace (over)"),
  at: free("dónde queda su centro, [x, y] de 0 a 1 ([0.5, 0.5])"), scale: n(0.001, 100, "su tamaño (1)"), rotate: n(-3600, 3600, "grados (0)"), flip: one(["x", "y", "xy"], "del revés a lo ancho, a lo alto o las dos"),
  fit: one(["cover", "contain", "stretch", "none"], "de qué tamaño parte: cover llena el cuadro, contain cabe entera, stretch se deforma, none va a sus puntos (cover)"), amount: n(0, 1, "cuánto (1)"),
}
/** `main`: el ajuste que se entiende si en vez de llaves llega un valor suelto. `space`: si va en luz, antes de la curva, o en la imagen como se ve. */
export type Step = { readonly what: string; readonly main?: string; readonly space: "light" | "screen" | "any"; readonly inside: Readonly<Record<string, Rule>> }
export const STEPS: Readonly<Record<string, Step>> = {
  exposure: { what: "más o menos luz", main: "by", space: "light", inside: { by: n(-12, 12, "pasos de cámara: 1 es el doble de luz") } },
  balance: { what: "balance de blancos", main: "warmth", space: "light", inside: { warmth: n(-1, 1, "−1 azulado, 1 cálido (0)"), tint: n(-1, 1, "−1 verde, 1 magenta (0)"), white: color("o qué color de la imagen tendría que ser gris: se quita su tinte") } },
  contrast: { what: "contraste alrededor de un gris", main: "amount", space: "screen", inside: { amount: n(0, 5, "1, como está; 1.2 ya se nota"), pivot: n(0.01, 1, "el gris que no cambia (0.435, el medio)") } },
  saturation: { what: "viveza", main: "amount", space: "screen", inside: { amount: n(0, 5, "1, como está; 0, en gris"), dull: n(-1, 5, "de más a lo apagado que a lo que ya es vivo: 0.5 aviva sin quemar pieles (0)") } },
  curves: { what: "curvas", space: "screen", inside: { all: free("los tres canales: puntos [entra, sale] de 0 a 1, [[0, 0], [0.25, 0.2], [0.75, 0.82], [1, 1]]"), r: free("rojo"), g: free("verde"), b: free("azul"), light: free("solo lo claro que es, sin mover el color") } },
  wheels: { what: "sombras, medios y luces por separado", space: "screen", inside: { shadows: wheel("las sombras"), mids: wheel("los medios"), lights: wheel("las luces") } },
  tint: { what: "hacia qué color van las sombras y las luces, sin cambiar lo claras que son (sombras frías y luces cálidas)", space: "screen", inside: { shadows: color("las sombras"), lights: color("las luces"), middle: n(0, 1, "dónde se cruzan (0.5)"), amount: n(0, 3, "cuánto (1)") } },
  hue: { what: "un tono concreto: girarlo, avivarlo o aclararlo", space: "screen", inside: { from: free('qué tono: un color ("#3a8f3a") o grados de 0 a 360 (0 rojo, 120 verde, 240 azul)'), width: n(1, 180, "cuántos grados a cada lado (30)"), turn: n(-180, 180, "grados que gira (0)"), saturation: n(0, 5, "su viveza (1)"), light: n(0, 3, "lo claro que es (1)") } },
  lut: { what: "una tabla de color .cube", main: "file", space: "screen", inside: { file: free("el archivo, dentro de proyectos/"), amount: n(0, 1, "cuánto (1)") } },
  mono: { what: "un solo color", main: "color", space: "screen", inside: { color: color("de qué color (gris)"), r: n(-2, 3, "lo que pesa el rojo (0.21)"), g: n(-2, 3, "el verde (0.72)"), b: n(-2, 3, "el azul (0.07)") } },
  posterize: { what: "pocos tonos", main: "levels", space: "screen", inside: { levels: n(2, 256, "cuántos por canal"), soft: n(0, 1, "0, corte limpio; 1, casi un degradado (0)") } },
  invert: { what: "en negativo", main: "on", space: "screen", inside: { on: yes("true") } },
  blur: { what: "desenfoque", main: "size", space: "light", inside: { size: n(0, 1000, "cuánto, en puntos"), x: n(0, 1000, "solo a lo ancho"), y: n(0, 1000, "solo a lo alto"), kind: one(["soft", "lens"], "soft, suave; lens, de objetivo: las luces se hacen bolas (soft)"), sides: n(0, 12, "con lens, las hojas del diafragma: 0, redondo; 6, hexágonos (0)"), turn: n(-360, 360, "su giro (0)") } },
  streak: { what: "desenfoque de movimiento", space: "light", inside: { kind: one(["line", "zoom", "spin"], "line, de lado; zoom, hacia un punto; spin, girando a su alrededor (line)"), length: n(0, 2000, "con line, cuánto, en puntos; con zoom, en partes (0.1); con spin, en grados (5)"), angle: n(-360, 360, "con line, hacia dónde: 0, a la derecha; 90, arriba (0)"), at: free("con zoom y spin, el punto ([0.5, 0.5])") } },
  focus: { what: "desenfoque por distancia, como el de un objetivo", main: "at", space: "light", inside: { at: { kind: PLACE, what: "lo que sale nítido: metros desde la cámara, o el id de un objeto" }, sharp: n(0, 1e6, "metros que siguen nítidos por delante y por detrás (0)"), blur: n(0, 200, "el radio en que se convierte una luz muy lejana, en puntos (12)"), sides: n(0, 12, "hojas del diafragma (0, redondo)"), turn: n(-360, 360, "su giro (0)") } },
  sharpen: { what: "nitidez", main: "amount", space: "any", inside: { amount: n(0, 10, "0.5 es discreta"), size: n(0.2, 200, "de qué tamaño es el detalle, en puntos (1.2); 40 o más da volumen"), least: n(0, 1, "por debajo de esa diferencia no se toca: 0.02 deja quieta la piel (0)") } },
  specks: { what: "quita motas y puntos sueltos", main: "on", space: "any", inside: { on: yes("true") } },
  glow: { what: "resplandor de lo que más brilla", main: "amount", space: "light", inside: { amount: n(0, 10, "cuánto (0.5)"), kind: one(["fog", "stars", "streaks", "ghosts"], "fog, un velo; stars, estrellas; streaks, una estría de lado a lado; ghosts, reflejos de la lente (fog)"), from: n(0, 1000, "a partir de qué luz: 1 es el blanco (1)"), size: n(1, 2000, "cuánto se extiende, en puntos (60; 200 las estrellas, 600 las estrías)"), rays: n(2, 16, "puntas de la estrella (6)"), angle: n(-360, 360, "su giro (15 las estrellas, 0 las estrías)"), color: color("de qué color (el de cada luz)") } },
  vignette: { what: "esquinas más oscuras", main: "amount", space: "any", inside: { amount: n(0, 1, "0.3 es discreta"), size: n(0, 3, "dónde empieza, en medias diagonales (0.75)"), soft: n(0.01, 3, "lo que tarda en llegar (0.5)"), round: n(0, 1, "0, redonda; 1, con la forma de la imagen (0)"), at: free("el centro ([0.5, 0.5])"), color: color("hacia qué color (negro)") } },
  grain: { what: "grano de película", main: "amount", space: "screen", inside: { amount: n(0, 3, "0.2 a 0.5 es de cine"), size: n(0.5, 20, "de cada mota, en puntos (1.3)"), color: n(0, 1, "0, gris; 1, de colores (0.2)"), seed: n(0, 1e6, "otro número, otro grano (0)") } },
  lens: { what: "lo que hace una lente barata", space: "light", inside: { bend: n(-1, 1, "curva las líneas: más de 0, barril; menos, cojín (0)"), split: n(0, 60, "separa los colores hacia las esquinas, en puntos: 1 ya se nota (0)") } },
  pixelate: { what: "cuadros grandes", main: "size", space: "any", inside: { size: n(1, 1000, "lado de cada uno, en puntos"), dots: yes("puntos de imprenta en vez de cuadros (false)"), back: color("con dots, el papel (#ffffff)") } },
  edges: { what: "líneas en los bordes", main: "amount", space: "screen", inside: { amount: n(0, 1, "cuánto (1)"), color: color("la línea (#000000)"), width: n(0.3, 20, "su grosor, en puntos (1)"), least: n(0.005, 1, "a partir de qué cambio (0.12)"), only: yes("solo las líneas, sin la imagen (false)") } },
  paint: { what: "aspecto de pintura: pinceladas que siguen la forma", main: "size", space: "screen", inside: { size: n(1, 30, "el tamaño de la pincelada, en puntos (5)"), crisp: n(0.5, 16, "bordes más secos cuanto más alto (8)") } },
  key: { what: "quita un fondo verde o azul", main: "color", space: "light", inside: { color: color("el del fondo (se busca solo)"), low: n(0, 1, "lo que tape menos que esto, fuera: sube si queda velo (0.02)"), high: n(0, 1, "lo que tape más que esto, entero: baja si lo macizo se transparenta (0.95)"), spill: n(0, 1, "cuánto se limpia el tinte que deja en los bordes (1)") } },
  matte: { what: "retoca lo que tapa la imagen", space: "any", inside: { grow: n(-50, 50, "más grande o más pequeña, en puntos (0)"), soft: n(0, 200, "borde más suave, en puntos (0)"), low: n(0, 1, "por debajo, nada (0)"), high: n(0, 1, "por encima, entero (1)") } },
  join: { what: "junta otra imagen con esta", main: "image", space: "light", inside: PLACED },
  fill: { what: "un color liso detrás de lo transparente", main: "color", space: "any", inside: { color: color("cuál"), how: one(BLENDS, "o de otra manera: over, multiply, add… (under)"), amount: n(0, 1, "cuánto (1)") } },
  move: { what: "mueve, gira o agranda la imagen dentro de su cuadro", space: "light", inside: { at: PLACED.at, scale: PLACED.scale, rotate: PLACED.rotate, flip: PLACED.flip, edge: yes("repite el borde en vez de dejar hueco (false)") } },
  crop: { what: "recorta: [x0, y0, x1, y1] de 0 a 1", main: "to", space: "any", inside: { to: free("la parte que se queda") } },
  size: { what: "otro tamaño, en puntos de verdad: un ancho, o [ancho, alto]", main: "to", space: "light", inside: { to: free("ancho, o [ancho, alto]"), fit: PLACED.fit } },
  tone: { what: "de la luz a la pantalla. Sin él, va justo antes del primer paso que lo necesita", main: "curve", space: "light", inside: { curve: free("agx, neutral, filmic, aces, pbr, exact (la de la escena)"), contrast: n(0, 4, "(1)"), saturation: n(0, 4, "(1)") } },
}
/** Lo que admite cualquier paso además de su verbo. */
export const COMMON = {
  mask: "dónde: una zona o varias (se cruzan)", amount: "cuánto se nota el paso, de 0 a 1", on: "sobre qué imagen, si no es la que se va haciendo", as: "guarda el resultado con ese nombre en vez de seguir con él",
} as const
export const AREAS: Readonly<Record<string, string>> = {
  circle: "{ at: [x, y], size: 0.3 (radio, en altos de imagen), wide?: 1.5 (más ancho que alto), turn? }", box: "[x0, y0, x1, y1] de 0 a 1, o { from, to, round?, turn? }", shape: "[[x, y], …] de 0 a 1, una silueta, o { points, smooth: true }",
  ramp: "{ from: [x, y], to: [x, y] }: nada en el primero, todo en el segundo", depth: "[de, a] en metros desde la cámara", object: "el id de un objeto, o varios", light: "[de, a]: lo claro que es, de 0 a 1", color: '"#3a8f3a", o { color, range: 25 (grados de tono) }',
  image: "otra imagen: vale lo clara que es", alpha: "true: lo que tapa la imagen", soft: "borde suave, en puntos (en depth, metros)", grow: "más grande o más pequeña, en puntos", invert: "true: lo de fuera",
}

export type Asked = { verb: string; with: Record<string, any>; mask?: unknown; amount: number; on?: string; as?: string; path: string }
/** Lo que cambia con el tiempo: en cualquier sitio donde vaya un número, un punto o un color, { keys: [[segundo, valor], …] }. */
export function atTime(v: any, t: number, path = "finish"): any {
  if (Array.isArray(v)) return v.map((x, i) => atTime(x, t, `${path}[${i}]`))
  if (!v || typeof v !== "object") return v
  const k = Object.keys(v)
  if (k.length === 1 && k[0] === "keys") {
    const list = v.keys
    if (!Array.isArray(list) || !list.length || !list.every((e: any) => Array.isArray(e) && e.length === 2 && Number.isFinite(e[0]))) throw new KultureError("bad_params", `\`${path}.keys\` son pares [segundo, valor].`, { path: `${path}.keys`, received: list, example: { keys: [[0, 0], [2, 1]] } })
    const s = [...list].sort((a, b) => a[0] - b[0]), i = s.findIndex((e) => e[0] > t)
    if (i <= 0) return i ? s.at(-1)![1] : s[0][1]
    const [t0, a] = s[i - 1], [t1, b] = s[i], u0 = (t - t0) / (t1 - t0), u = u0 * u0 * (3 - 2 * u0), mix = (x: any, y: any): any => (typeof x === "number" && typeof y === "number" ? x + (y - x) * u : Array.isArray(x) && Array.isArray(y) && x.length === y.length ? x.map((q, j) => mix(q, y[j])) : hexed(x) && hexed(y) ? `#${[1, 3, 5].map((c) => Math.round(mix(parseInt(x.slice(c, c + 2), 16), parseInt(y.slice(c, c + 2), 16))).toString(16).padStart(2, "0")).join("")}` : u < 0.5 ? x : y)
    return mix(a, b)
  }
  return Object.fromEntries(Object.entries(v).map(([q, x]) => [q, atTime(x, t, `${path}.${q}`)]))
}
const hexed = (x: unknown): x is string => typeof x === "string" && /^#[0-9a-f]{6}$/i.test(x)
/** ¿Cambia algo con el tiempo? */
export const moves = (v: unknown): boolean => JSON.stringify(v).includes('"keys":')

const EXAMPLE = [{ exposure: 0.3 }, { glow: { amount: 0.4 } }, { tint: { shadows: "#2a4a6a", lights: "#ffd9a8" } }]
/** La lista de pasos, comprobada. */
export function readSteps(v: unknown, path = "finish"): Asked[] {
  const list = Array.isArray(v) ? v : v && typeof v === "object" ? [v] : null
  if (!list || !list.length) throw new KultureError("bad_params", `\`${path}\` es una lista de pasos, y cada uno un verbo con sus ajustes.`, { path, received: v, hint: `Verbos: ${Object.keys(STEPS).join(", ")}.`, example: EXAMPLE })
  if (list.length > 200) throw new KultureError("bad_params", `Son ${list.length} pasos: como mucho, 200.`, { path })
  return list.flatMap((s: any, i): Asked[] => {
    const at = `${path}[${i}]`, keys = s && typeof s === "object" && !Array.isArray(s) ? Object.keys(s) : [], verbs = keys.filter((k) => !(k in COMMON)), known = Object.keys(STEPS)
    if (typeof s === "string" && STEPS[s]) return [{ verb: s, with: {}, amount: 1, path: at }]
    if (!verbs.length) throw new KultureError("bad_params", `\`${at}\` no dice qué hacer.`, { path: at, received: s, hint: `Verbos: ${known.join(", ")}.`, example: EXAMPLE[0] })
    const lost = verbs.find((k) => !STEPS[k])
    if (lost) throw new KultureError("bad_params", `No hay ningún paso "${lost}".`, { path: `${at}.${lost}`, hint: `Hay: ${known.join(", ")}.${suggest(lost, known)}` })
    if (s.amount !== undefined && !(typeof s.amount === "number" && s.amount >= 0 && s.amount <= 1)) throw new KultureError("bad_params", `\`${at}.amount\` va de 0 a 1: cuánto se nota el paso.`, { path: `${at}.amount`, received: s.amount })
    for (const k of ["on", "as"]) if (s[k] !== undefined && !(typeof s[k] === "string" && s[k])) throw new KultureError("bad_params", `\`${at}.${k}\` es el nombre de una imagen.`, { path: `${at}.${k}`, received: s[k] })
    // Varios verbos en uno: seguidos, en el orden en que vienen, con la misma máscara
    return verbs.map((verb, j) => ({ verb, with: settings(verb, s[verb], `${at}.${verb}`), ...(s.mask !== undefined ? { mask: s.mask } : {}), amount: s.amount ?? 1, ...(s.on ? { on: s.on } : {}), ...(s.as && j === verbs.length - 1 ? { as: s.as } : {}), path: `${at}.${verb}` }))
  })
}
function settings(verb: string, v: any, path: string): Record<string, any> {
  const step = STEPS[verb], loose = v !== null && typeof v === "object" && !Array.isArray(v) ? v : step.main ? { [step.main]: v } : null
  if (!loose) throw new KultureError("bad_params", `\`${path}\` son sus ajustes entre llaves.`, { path, received: v, hint: `Tiene: ${Object.entries(step.inside).map(([k, r]) => `${k} (${r.what})`).join("; ")}.` })
  // Lo libre se aparta: lo comprueba quien lo usa
  const kept = Object.entries(loose).filter(([k]) => step.inside[k]?.kind === ANY), rest = Object.fromEntries(Object.entries(loose).filter(([k]) => step.inside[k]?.kind !== ANY))
  return { ...read(rest, Object.fromEntries(Object.entries(step.inside)), path, { [verb]: EXAMPLE }), ...Object.fromEntries(kept) }
}
