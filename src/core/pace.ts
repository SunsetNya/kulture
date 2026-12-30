// El ritmo: cómo se va de un valor a otro. Es una función de 0 a 1 que da cuánto se lleva hecho; puede pasarse de 1 (y volver) o tomar impulso por
// debajo de 0. Se pide por su nombre, con los mandos de una curva de Bézier, por los puntos por los que pasa o por lo que se quiere ver: que bote
// tres veces, que se pase un poco, que vaya a saltos.

import { KultureError, suggest } from "./errors.ts"
import type { Ease } from "../rig/rig.ts"

/** Las curvas de siempre, cada una con su manera de coger velocidad. */
const FAMILY: { readonly [name: string]: (x: number) => number } = {
  sine: (x) => 1 - Math.cos((x * Math.PI) / 2), quad: (x) => x * x, cubic: (x) => x ** 3, quart: (x) => x ** 4, quint: (x) => x ** 5,
  expo: (x) => (x <= 0 ? 0 : 2 ** (10 * x - 10)), circ: (x) => 1 - Math.sqrt(1 - x * x),
  back: (x) => 2.70158 * x ** 3 - 1.70158 * x * x, elastic: (x) => (x <= 0 || x >= 1 ? x : -(2 ** (10 * x - 10)) * Math.sin(((10 * x - 10.75) * 2 * Math.PI) / 3)),
  bounce: (x) => 1 - dropped(1 - x, 3, 0.5),
}
const SIDES = ["in", "out", "in-out"] as const
type Side = (typeof SIDES)[number]

/** Un ritmo a medida. */
export type Shape =
  /** Los dos mandos de una curva de Bézier, como en CSS: [x1, y1, x2, y2]. */
  | { readonly bezier: readonly [number, number, number, number] }
  /** Por dónde pasa: [cuándo, cuánto] y, si los lleva, los mandos con los que llega y sale de ahí ([x, y] de cada uno, desde el punto). `sharp`: en línea recta de uno a otro. */
  | { readonly points: readonly (readonly number[])[]; readonly sharp?: true }
  /** A saltos iguales. `start`: el primero se da nada más empezar, y no al final de su parte. */
  | { readonly steps: number; readonly start?: true }
  /** Cae y bota tantas veces; de una a otra guarda esa parte de la velocidad. */
  | { readonly bounce: number; readonly keep: number; readonly flip?: true }
  /** Se pasa y vuelve tantas veces; `damp`: lo deprisa que se calma. */
  | { readonly spring: number; readonly damp: number; readonly flip?: true }
  /** Toma impulso hacia atrás y se pasa al llegar: qué parte del camino, cada cosa. */
  | { readonly anticipate: number; readonly overshoot: number }
/** Cómo va de un valor a otro: además de las de las claves de un esqueleto, coger velocidad, frenar, botar al llegar, pasarse como un muelle, las de siempre («cubic-out») o una a medida. */
  /** Un trozo de otro ritmo, de una parte a otra de su tiempo: lo que queda a cada lado al poner una clave en medio. */
  | { readonly of: Pace; readonly from: number; readonly to: number }
export type Pace = Ease | "in" | "out" | "bounce" | "spring" | `${string}-${Side}` | Shape
export const PACES: readonly string[] = ["smooth", "linear", "in", "out", "bounce", "spring", "step"]
/** Los que, al ir a los dos lados, se marcan un poco más para que se note en medio tiempo: como en CSS y en Blender. */
const BOTH: { readonly [name: string]: (x: number) => number } = {
  back: (x) => x * x * (3.5949095 * x - 2.5949095), elastic: (x) => (x <= 0 || x >= 1 ? x : -(2 ** (10 * x - 10)) * Math.sin(((10 * x - 11.125) * 2 * Math.PI) / 4.5)),
}
export const FAMILIES: readonly string[] = Object.keys(FAMILY)

/** Cae desde 0 hasta 1 y bota `n` veces, cada una con `keep` de la velocidad de la anterior. */
function dropped(x: number, n: number, keep: number): number {
  let all = 1
  for (let i = 1; i <= n; i++) all += 2 * keep ** i
  let s = x * all
  if (s < 1) return s * s
  s -= 1
  for (let i = 1; i <= n; i++) {
    const long = 2 * keep ** i
    if (s < long || i === n) { const u = Math.min(1, s / long); return 1 - keep ** (2 * i) * 4 * u * (1 - u) }
    s -= long
  }
  return 1
}

/** A qué altura va una curva de Bézier de (0, a) a (h, b) en el instante `x`, con los mandos en (x1, y1) y (x2, y2). */
export function bezierAt(x: number, h: number, a: number, x1: number, y1: number, x2: number, y2: number, b: number): number {
  const at = (u: number, p: number, q: number, end: number): number => { const v = 1 - u; return 3 * v * v * u * p + 3 * v * u * u * q + u * u * u * end }
  // El instante no va parejo por la curva: se busca. Con los dos mandos dentro del tramo solo hay un sitio
  let lo = 0, hi = 1, u = x / h
  for (let n = 0; n < 60; n++) {
    const d = at(u, x1, x2, h) - x
    if (Math.abs(d) < 1e-12 * h) break
    if (d > 0) hi = u
    else lo = u
    const v = 1 - u, slope = 3 * v * v * x1 + 6 * v * u * (x2 - x1) + 3 * u * u * (h - x2), next = slope > 1e-9 * h ? u - d / slope : NaN
    u = next > lo && next < hi ? next : (lo + hi) / 2
  }
  const v = 1 - u
  return v * v * v * a + 3 * v * v * u * y1 + 3 * v * u * u * y2 + u * u * u * b
}

/** Un mando que se sale de su tramo se acorta hasta el borde, sin cambiar hacia dónde apunta: así la curva no vuelve atrás en el tiempo. Lo mismo que Blender. */
export const inside = (h: number, arm: readonly number[]): readonly number[] => (Math.abs(arm[0]) > h ? arm.map((x) => (x * h) / Math.abs(arm[0])) : arm)
/** A qué velocidad se pasa por un punto entre otros dos: nula si ahí se da la vuelta, para no pasarse. */
export function through(d0: number, d1: number, h0: number, h1: number): number {
  if (d0 * d1 <= 0) return 0
  const w0 = 2 * h1 + h0, w1 = h1 + 2 * h0
  return (w0 + w1) / (w0 / d0 + w1 / d1)
}
/** Una curva por puntos, en `x`. */
function along(points: readonly (readonly number[])[], sharp: boolean, x: number): number {
  const n = points.length
  let i = 0
  while (i < n - 2 && x >= points[i + 1][0]) i++
  const a = points[i], b = points[i + 1], h = b[0] - a[0], s = x - a[0], slope = (b[1] - a[1]) / h
  if (sharp) return a[1] + s * slope
  const at = (k: number): number => {
    const p = points[k - 1], q = points[k], r = points[k + 1]
    return p && r ? through((q[1] - p[1]) / (q[0] - p[0]), (r[1] - q[1]) / (r[0] - q[0]), q[0] - p[0], r[0] - q[0]) : 0
  }
  // Sin mandos, los que dan una curva que pasa sin pararse y sin pasarse de ningún punto
  const [ox, oy] = a.length > 4 ? inside(h, [a[4], a[5]]) : [h / 3, (h / 3) * at(i)], [ix, iy] = b.length > 4 ? inside(h, [b[2], b[3]]) : [-h / 3, (-h / 3) * at(i + 1)]
  return bezierAt(s, h, a[1], ox, a[1] + oy, h + ix, b[1] + iy, b[1])
}

const drawn = new WeakMap<object, (x: number) => number>()
function shaped(s: Shape): (x: number) => number {
  if ("bezier" in s) { const [x1, y1, x2, y2] = s.bezier; return (x) => bezierAt(x, 1, 0, x1, y1, x2, y2, 1) }
  if ("points" in s) { const { points, sharp } = s; return (x) => along(points, !!sharp, x) }
  if ("of" in s) {
    // Contado desde donde sale hasta donde llega ese trozo
    const { of, from, to } = s, a = pace(of, from), k = pace(of, to) - a
    return (x) => (Math.abs(k) > 1e-12 ? (pace(of, from + (to - from) * x) - a) / k : x)
  }
  if ("steps" in s) return s.start ? (x) => Math.ceil(x * s.steps - 1e-9) / s.steps : (x) => Math.floor(x * s.steps + 1e-9) / s.steps
  const flip = (f: (x: number) => number, on: boolean | undefined): ((x: number) => number) => (on ? (x) => 1 - f(1 - x) : f)
  if ("bounce" in s) return flip((x) => dropped(x, s.bounce, s.keep), s.flip)
  if ("spring" in s) return flip((x) => 1 - Math.exp(-s.damp * x) * Math.cos(2 * Math.PI * s.spring * x) * (1 - x), s.flip)
  const { anticipate: a, overshoot: o } = s, points = [[0, 0], ...(a ? [[o ? 0.22 : 0.3, -a]] : []), ...(o ? [[a ? 0.78 : 0.7, 1 + o]] : []), [1, 1]]
  return (x) => along(points, false, x)
}

/** Cuánto lleva hecho en esa parte del tiempo, de 0 a 1. */
export function pace(ease: Pace, x: number): number {
  if (typeof ease === "object") {
    if (x >= 1 || x <= 0) { const p = "points" in ease ? ease.points : null; return p ? p[x >= 1 ? p.length - 1 : 0][1] : x >= 1 ? 1 : 0 }
    let f = drawn.get(ease)
    if (!f) drawn.set(ease, (f = shaped(ease)))
    return f(x)
  }
  if (x <= 0) return 0
  if (x >= 1) return 1
  switch (ease) {
    case "linear": return x
    case "step": return 0
    case "in": return x * x
    case "out": return x * (2 - x)
    case "spring": return 1 - Math.exp(-5 * x) * Math.cos(4 * Math.PI * x) * (1 - x)
    case "bounce": return dropped(x, 3, 0.5)
    case "smooth": case "flow": return x * x * (3 - 2 * x)
  }
  const cut = ease.indexOf("-"), f = FAMILY[ease.slice(0, cut)], side = ease.slice(cut + 1)
  if (!f) return x * x * (3 - 2 * x)
  if (side !== "in-out") return side === "in" ? f(x) : 1 - f(1 - x)
  const g = BOTH[ease.slice(0, cut)] ?? f
  return x < 0.5 ? g(2 * x) / 2 : 1 - g(2 - 2 * x) / 2
}
/** El mismo ritmo con la película al revés: si a la ida coge velocidad, a la vuelta frena. */
export function flipped(p: Pace): Pace {
  if (typeof p === "string") {
    if (p === "in" || p === "out") return p === "in" ? "out" : "in"
    if (p === "bounce") return "bounce-in"
    if (p === "step") return { steps: 1, start: true }
    if (p === "spring") return { spring: 2, damp: 5, flip: true }
    if (p === "linear" || p === "smooth" || p === "flow" || p.endsWith("-in-out")) return p
    return (p.endsWith("-in") ? `${p.slice(0, -3)}-out` : `${p.slice(0, -4)}-in`) as Pace
  }
  if ("bezier" in p) { const [x1, y1, x2, y2] = p.bezier; return { bezier: [1 - x2, 1 - y2, 1 - x1, 1 - y1] } }
  if ("points" in p) return { ...p, points: p.points.map((q) => [1 - q[0], 1 - q[1], ...(q.length > 4 ? [-q[4], -q[5], -q[2], -q[3]] : [])]).reverse() }
  if ("steps" in p) return p.start ? { steps: p.steps } : { ...p, start: true }
  if ("bounce" in p) { const { flip, ...q } = p; return flip ? q : { ...q, flip: true } }
  if ("spring" in p) { const { flip, ...q } = p; return flip ? q : { ...q, flip: true } }
  if ("of" in p) return { of: flipped(p.of), from: 1 - p.to, to: 1 - p.from }
  return { anticipate: p.overshoot, overshoot: p.anticipate }
}
/** Un trozo de un ritmo. */
export function sliceOf(p: Pace, from: number, to: number): Pace {
  if (p === "linear") return p
  return typeof p === "object" && "of" in p ? { of: p.of, from: p.from + (p.to - p.from) * from, to: p.from + (p.to - p.from) * to } : { of: p, from, to }
}
/** ¿Va siempre hacia delante, sin pasarse, pararse ni volver? */
export function climbs(ease: Pace): boolean {
  for (let i = 1, was = 0; i <= 64; i++) { const y = pace(ease, i / 64); if (y <= was || y > 1 + 1e-9) return false; was = y }
  return true
}

// ------------------------------------------------------------------ cómo se pide

const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v)
const EXAMPLES = { ease: { points: [[0, 0], [0.4, 1.1], [1, 1]] } }
export const PACE_HELP = `Cómo va: smooth arranca y frena suave, linear a velocidad constante, in coge velocidad, out frena, bounce bota al llegar, spring se pasa y vuelve, step salta al final. Las de siempre: ${FAMILIES.join(", ")}, con -in, -out o -in-out ("cubic-out"). A mano: [x1, y1, x2, y2], los dos mandos de una curva de Bézier como en CSS; { points: [[0, 0], [0.4, 1.1], [1, 1]] }, por dónde pasa ([cuándo, cuánto] de 0 a 1; sharp: true, en línea recta); { steps: 6 } (start: true, el primer salto al empezar); { bounce: 2, keep: 0.4 }; { spring: 3, damp: 4 }; { anticipate: 0.1, overshoot: 0.15 }, toma impulso y se pasa.`

/** El nombre de un ritmo, lo escriba como lo escriba quien viene de otro programa: easeOutCubic, ease-in-out, power2.out, BACK. */
function namedPace(v: string): Pace | null {
  const css = /^cubic-bezier\(([^)]*)\)$/i.exec(v.trim()), stairs = /^steps\(\s*(\d+)\s*(?:,\s*([a-z-]+)\s*)?\)$/i.exec(v.trim())
  if (css) return readPace(css[1].split(",").map(Number))
  if (stairs) {
    const jump = stairs[2]?.toLowerCase()
    if (jump === undefined || jump === "end" || jump === "jump-end") return readPace({ steps: Number(stairs[1]) })
    return jump === "start" || jump === "jump-start" ? readPace({ steps: Number(stairs[1]), start: true }) : null
  }
  if (PACES.includes(v) || v === "flow") return v as Pace
  const parts = v.trim().replace(/\([^)]*\)$/, "").replace(/([a-z])([A-Z])/g, "$1-$2").toLowerCase().split(/[\s._-]+/).filter((x) => x && x !== "ease")
  const ALSO: Record<string, string> = { power1: "quad", power2: "cubic", power3: "quart", power4: "quint", exponential: "expo", circular: "circ", quadratic: "quad", sinusoidal: "sine", constant: "step", hold: "step", bezier: "smooth", inout: "in-out" }
  const words = parts.map((x) => ALSO[x] ?? x).join("-").split("-").filter(Boolean), side = words.includes("in") && words.includes("out") ? "in-out" : words.includes("in") ? "in" : words.includes("out") ? "out" : null, rest = words.filter((x) => x !== "in" && x !== "out")
  if (!rest.length) return side === "in-out" || side === null ? (parts.length || /^ease$/i.test(v.trim()) ? "smooth" : null) : side
  if (rest.length > 1) return null
  if (FAMILY[rest[0]]) return `${rest[0]}-${side ?? (["back", "elastic", "bounce"].includes(rest[0]) ? "out" : "in-out")}`
  return PACES.includes(rest[0]) && !side ? (rest[0] as Pace) : null
}

/** Lee un ritmo tal como se pide. */
export function readPace(v: unknown, path = "ease"): Pace {
  const bad = (message: string, more: Record<string, unknown> = {}): never => { throw new KultureError("bad_params", message, { path, received: v, example: EXAMPLES, ...more }) }
  if (typeof v === "string") {
    const all = [...PACES, ...FAMILIES.flatMap((f) => SIDES.map((s) => `${f}-${s}`))]
    return namedPace(v) ?? bad(`No hay ningún ritmo «${v}».`, { hint: `Hay: ${PACES.join(", ")}; ${FAMILIES.join(", ")} (con -in, -out o -in-out); o uno a mano: [x1, y1, x2, y2], { points }, { steps }, { bounce }, { spring }, { anticipate, overshoot }.${suggest(v, all)}` })
  }
  if (Array.isArray(v)) {
    if (v.length !== 4 || !v.every(num)) return bad("Una curva de Bézier son cuatro números, los de sus dos mandos: [x1, y1, x2, y2].", { example: { ease: [0.3, 0, 0.2, 1] } })
    if (v[0] < 0 || v[0] > 1 || v[2] < 0 || v[2] > 1) return bad("Los mandos van dentro del tramo: x1 y x2, de 0 a 1 (y1 y y2 sí pueden salirse, y entonces se pasa).", { example: { ease: [0.3, 0, 0.2, 1] } })
    return { bezier: [v[0], v[1], v[2], v[3]] }
  }
  if (!v || typeof v !== "object") return bad("`ease` es el nombre de un ritmo, los cuatro números de una curva de Bézier o { points }.")
  const q = v as Record<string, unknown>, KINDS: Record<string, string[]> = { bezier: ["bezier"], points: ["points", "sharp"], steps: ["steps", "start"], bounce: ["bounce", "keep", "flip"], spring: ["spring", "damp", "flip"], of: ["of", "from", "to"], anticipate: ["anticipate", "overshoot"], overshoot: ["anticipate", "overshoot"] }
  const kind = Object.keys(KINDS).find((k) => q[k] !== undefined), alien = kind && Object.keys(q).find((k) => !KINDS[kind].includes(k) && q[k] !== undefined)
  if (!kind) return bad("Un ritmo a mano es { points }, { steps }, { bounce }, { spring } o { anticipate, overshoot }.")
  if (alien) return bad(`Con \`${kind}\` no va \`${alien}\`.`, { hint: `Lleva ${KINDS[kind].join(" y ")}.` })
  const n = (k: string, usual: number, lo: number, hi: number): number => { const x = q[k] ?? usual; return num(x) && x >= lo && x <= hi ? x : bad(`\`${path}.${k}\` va de ${lo} a ${hi}.`, { path: `${path}.${k}`, received: x }) }
  if (kind === "bezier") return readPace(q.bezier, `${path}.bezier`)
  if (kind === "steps") return { steps: Math.round(n("steps", 1, 1, 10000)), ...(q.start ? { start: true as const } : {}) }
  if (kind === "bounce") return { bounce: Math.round(n("bounce", 3, 1, 20)), keep: n("keep", 0.5, 0.05, 0.95), ...(q.flip ? { flip: true as const } : {}) }
  if (kind === "spring") return { spring: n("spring", 2, 0.25, 50), damp: n("damp", 5, 0, 50), ...(q.flip ? { flip: true as const } : {}) }
  if (kind === "of") { const from = n("from", 0, 0, 1), to = n("to", 1, 0, 1); return to > from ? { of: readPace(q.of, `${path}.of`), from, to } : bad("De un ritmo se coge un trozo de menos a más: { of: \"bounce\", from: 0.2, to: 1 }.") }
  if (kind !== "points") return { anticipate: n("anticipate", 0, 0, 5), overshoot: n("overshoot", 0, 0, 5) }
  const list = q.points
  if (!Array.isArray(list) || list.length < 2) return bad("`points` son al menos dos: [cuándo, cuánto], de [0, 0] a [1, 1].")
  const points = list.map((p, i): number[] => {
    const pair = (x: unknown, what: string): [number, number] => (Array.isArray(x) && x.length === 2 && x.every(num) ? (x as [number, number]) : bad(`${path}.points[${i}]${what} son dos números: [cuándo, cuánto].`, { path: `${path}.points[${i}]`, received: p }))
    if (Array.isArray(p)) return pair(p, "")
    if (!p || typeof p !== "object") return pair(p, "")
    const { at, in: a, out: b, ...rest } = p as Record<string, unknown>
    if (Object.keys(rest).length) return bad(`Un punto con mandos es { at, in, out }: sobra \`${Object.keys(rest)[0]}\`.`, { path: `${path}.points[${i}]`, received: p })
    const [x, y] = pair(at, ".at"), [ix, iy] = a === undefined ? [b === undefined ? 0 : -(b as number[])[0], b === undefined ? 0 : -(b as number[])[1]] : pair(a, ".in"), [ox, oy] = b === undefined ? [-ix, -iy] : pair(b, ".out")
    if (ix > 0 || ox < 0) return bad(`El mando de llegada (in) va hacia atrás en el tiempo, y el de salida (out), hacia delante.`, { path: `${path}.points[${i}]`, received: p, example: { ease: { points: [[0, 0], { at: [0.5, 1.2], in: [-0.2, 0], out: [0.2, 0] }, [1, 1]] } } })
    return [x, y, ix, iy, ox, oy]
  })
  if (points[0][0] !== 0 || points[points.length - 1][0] !== 1 || points.some((p, i) => i > 0 && p[0] <= points[i - 1][0])) return bad("Los puntos van de menos a más: el primero en 0 y el último en 1.", { hint: "Lo de delante es cuándo, de 0 (empieza) a 1 (acaba); lo de detrás, cuánto lleva hecho." })
  if (points[0][1] !== 0) return bad("El primer punto es [0, 0]: al empezar no se ha hecho nada todavía.")
  return { points, ...(q.sharp ? { sharp: true as const } : {}) }
}
/** ¿Es un ritmo de los que se guardan? Para lo que se lee de un archivo. */
export function isPace(v: unknown): v is Pace {
  if (v === "flow") return true
  if (typeof v === "string") return PACES.includes(v) || (v.includes("-") && !!FAMILY[v.slice(0, v.indexOf("-"))] && (SIDES as readonly string[]).includes(v.slice(v.indexOf("-") + 1)))
  if (!v || typeof v !== "object") return false
  if ("points" in v) return Array.isArray(v.points) && v.points.length > 1 && v.points.every((p: unknown, i: number, l: any[]) => Array.isArray(p) && (p.length === 2 || p.length === 6) && p.every(num) && (i === 0 || p[0] > l[i - 1][0]))
  try { return !!readPace("bezier" in v ? v.bezier : v) } catch { return false }
}
/** Un ritmo en pocas letras, para contarlo. */
export const paceName = (p: Pace): unknown => (typeof p === "string" ? p : "bezier" in p ? p.bezier : "points" in p ? { points: p.points.length > 8 ? `${p.points.length} puntos` : p.points.map((x) => x.slice(0, 2)) } : p)
