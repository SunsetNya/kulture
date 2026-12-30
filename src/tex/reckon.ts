// Las cuentas de una máscara: lo que no hace ningún dibujo de serie se escribe. «r = length(x, y); smoothstep(0.02, 0.01, abs(r - 0.1 - 0.02 * sin(9 * atan2(y, x))))» es una
// flor. Es un lenguaje pequeño a propósito, solo números: así la misma cuenta la hacen el motor (eval.ts) y la tarjeta (texture.wgsl), instrucción a instrucción.
// Viaja a los hilos con las texturas: solo importa de src/tex.

import { hashU32, noise3 } from "./noise.ts"

/** Lo que hace cada instrucción, por su número: el mismo en texture.wgsl. Las primeras gastan un número, y luego dos y tres. */
export const DEEDS = [
  "neg", "not", "abs", "sin", "cos", "tan", "asin", "acos", "atan", "sqrt", "exp", "log", "floor", "ceil", "round", "fract", "sign",
  "add", "sub", "mul", "div", "mod", "pow", "min", "max", "atan2", "less", "most", "same", "step",
  "clamp", "mix", "smoothstep", "pick", "noise", "random",
] as const
type Deed = (typeof DEEDS)[number]
const NUMBER = new Map(DEEDS.map((d, i) => [d, i]))
/** Cuántos números gasta. */
export const spends = (deed: number): number => (deed < 17 ? 1 : deed < 30 ? 2 : 3)
/** Sitios en los que se guarda un resultado para usarlo varias veces, y huecos de la pila de la tarjeta. */
export const SLOTS = 12, DEEP = 8

/** Un paso: un número, una coordenada (0 a 2 el punto, 3 a 5 hacia dónde mira, 6 a 8 el punto en partes de su caja), un campo por su nombre, una instrucción, o guardar (dejándolo en la pila, `keep`, o quitándolo, `stash`) y sacar. */
export type Step = { readonly put: number } | { readonly at: number } | { readonly field: number } | { readonly deed: number } | { readonly keep: number } | { readonly stash: number } | { readonly take: number }
export type Reckoning = { readonly steps: readonly Step[]; /** Los campos que usa, en el orden de sus números. */ readonly fields: readonly string[]; readonly slots: number; /** Huecos de pila, sin contar los de sus campos. */ readonly deep: number; /** Lo más hondo que está la pila al calcular cada campo. */ readonly under: readonly number[] }

/** Una cuenta mal escrita: qué, dónde y cómo se arregla. */
export class Unread extends Error {
  readonly at: number
  readonly hint: string | undefined
  constructor(message: string, at: number, hint?: string) { super(message); this.at = at; this.hint = hint }
}

const PLACES: Record<string, number> = { x: 0, y: 1, z: 2, nx: 3, ny: 4, nz: 5, bx: 6, by: 7, bz: 8 }
const CALLS: Record<string, { deed: Deed; n: number }> = {
  ...Object.fromEntries((["abs", "sin", "cos", "tan", "asin", "acos", "atan", "sqrt", "exp", "log", "floor", "ceil", "round", "fract", "sign"] as const).map((d) => [d, { deed: d, n: 1 }])),
  ...Object.fromEntries((["mod", "pow", "atan2", "step"] as const).map((d) => [d, { deed: d, n: 2 }])),
  ...Object.fromEntries((["clamp", "mix", "smoothstep"] as const).map((d) => [d, { deed: d, n: 3 }])), lerp: { deed: "mix", n: 3 },
}
/** Lo que se puede escribir, para la ayuda. */
export const RECKON_HELP = {
  how: "{ formula: 'texto', with: { nombre: máscara } }: el número que da la cuenta en cada punto, de 0 a 1. Varias líneas: `a = …; b = …;` y al final lo que vale. Los campos de `with` se usan por su nombre.",
  places: "x, y, z: metros del objeto · nx, ny, nz: hacia dónde mira · bx, by, bz: de 0 a 1 dentro de su caja · pi",
  signs: "+ − * / % ** · < <= > >= == != · && || ! · a ? b : c",
  calls: `${Object.keys(CALLS).join(", ")}, min, max, length(a, b, c), noise(x, y, z) de −1 a 1, random(i, j, k) de 0 a 1`,
}
/** El menor cambio de precedencia primero. */
const LEVELS: readonly (readonly string[])[] = [["||"], ["&&"], ["==", "!="], ["<", "<=", ">", ">="], ["+", "-"], ["*", "/", "%"]]
type Node = { k: "put"; v: number } | { k: "at"; i: number } | { k: "name"; name: string; at: number } | { k: "deed"; d: Deed; a: Node[] }

const read = new Map<string, Reckoning>()
/** Lee una cuenta. `names`: los campos que se le dan. */
export function readReckoning(text: string, names: readonly string[]): Reckoning {
  const key = `${names.join()}|${text}`, had = read.get(key)
  if (had) return had
  const words: { t: string; at: number; num?: number }[] = [], re = /\s+|\/\/[^\n]*|(\d+\.?\d*(?:e[+-]?\d+)?|\.\d+(?:e[+-]?\d+)?)|([A-Za-zÀ-ÿ_][\wÀ-ÿ]*)|(\*\*|<=|>=|==|!=|&&|\|\||[-+*/%<>!?:(),;=])/gy
  for (let at = 0; at < text.length; ) {
    re.lastIndex = at
    const m = re.exec(text)
    if (!m) throw new Unread(`no sé leer «${text[at]}».`, at)
    if (m[1] !== undefined) words.push({ t: "#", at, num: Number(m[1]) })
    else if (m[2] !== undefined || m[3] !== undefined) words.push({ t: (m[2] ?? m[3])!, at })
    at += m[0].length
  }
  let p = 0
  const here = (): number => words[p]?.at ?? text.length, is = (t: string): boolean => words[p]?.t === t, eat = (t: string): boolean => is(t) && !!++p, need = (t: string): void => { if (!eat(t)) throw new Unread(words[p] ? `esperaba «${t}» y hay «${words[p].num ?? words[p].t}».` : `falta «${t}» al final.`, here()) }
  const own = new Map<string, Node>(), make = (d: Deed, ...a: Node[]): Node => {
    // Lo que ya se sabe se cuenta aquí
    if (a.every((x) => x.k === "put")) return { k: "put", v: done(NUMBER.get(d)!, ...(a.map((x) => (x as { v: number }).v) as [number, number, number])) }
    return { k: "deed", d, a }
  }
  const choice = (): Node => {
    const c = level(0)
    if (!eat("?")) return c
    const a = choice()
    need(":")
    return make("pick", c, a, choice())
  }
  const level = (n: number): Node => {
    if (n === LEVELS.length) return sign()
    let a = level(n + 1)
    while (words[p] && LEVELS[n].includes(words[p].t)) {
      const t = words[p++].t, b = level(n + 1)
      a = t === "+" ? make("add", a, b) : t === "-" ? make("sub", a, b) : t === "*" ? make("mul", a, b) : t === "/" ? make("div", a, b) : t === "%" ? make("mod", a, b) : t === "<" ? make("less", a, b) : t === ">" ? make("less", b, a) : t === "<=" ? make("most", a, b) : t === ">=" ? make("most", b, a)
        : t === "==" ? make("same", a, b) : t === "!=" ? make("not", make("same", a, b)) : t === "&&" ? make("min", truth(a), truth(b)) : make("max", truth(a), truth(b))
    }
    return a
  }
  const truth = (a: Node): Node => (a.k === "deed" && ["less", "most", "same", "not", "min", "max", "step"].includes(a.d) ? a : make("not", make("not", a)))
  const sign = (): Node => (eat("-") ? make("neg", sign()) : eat("!") ? make("not", sign()) : eat("+") ? sign() : power())
  const power = (): Node => { const a = unit(); return eat("**") ? make("pow", a, sign()) : a }
  const unit = (): Node => {
    const w = words[p]
    if (!w) throw new Unread("está sin acabar.", text.length)
    p++
    if (w.num !== undefined) return { k: "put", v: w.num }
    if (w.t === "(") { const a = choice(); need(")"); return a }
    if (!/^[A-Za-zÀ-ÿ_]/.test(w.t)) throw new Unread(`no esperaba «${w.t}».`, w.at)
    if (!is("(")) {
      if (own.has(w.t)) return own.get(w.t)!
      if (names.includes(w.t)) return { k: "name", name: w.t, at: w.at }
      if (w.t in PLACES) return { k: "at", i: PLACES[w.t] }
      if (w.t === "pi" || w.t === "PI") return { k: "put", v: Math.PI }
      throw new Unread(`«${w.t}» no es nada.`, w.at, w.t in CALLS ? `Es una función: ${w.t}(…).` : `Hay x, y, z, nx, ny, nz, bx, by, bz y pi${names.length ? `, y tus campos: ${names.join(", ")}` : "; un campo se le da con `with`: { formula: 'a * x', with: { a: { noise: {} } } }"}.`)
    }
    p++
    const a: Node[] = []
    if (!is(")")) do a.push(choice()); while (eat(","))
    need(")")
    const count = (lo: number, hi = lo): void => { if (a.length < lo || a.length > hi) throw new Unread(`${w.t} lleva ${lo === hi ? lo : `de ${lo} a ${hi}`} ${hi === 1 ? "número" : "números"}, y hay ${a.length}.`, w.at) }
    if (w.t === "min" || w.t === "max") { count(2, 8); return a.reduce((x, y) => make(w.t as "min" | "max", x, y)) }
    if (w.t === "length" || w.t === "hypot") { count(2, 3); return make("sqrt", a.map((x) => make("mul", x, x)).reduce((x, y) => make("add", x, y))) }
    if (w.t === "noise" || w.t === "random") { count(1, 3); while (a.length < 3) a.push({ k: "put", v: 0 }); return make(w.t, ...a) }
    const c = Object.hasOwn(CALLS, w.t) ? CALLS[w.t] : undefined
    if (!c) throw new Unread(`no hay ninguna función «${w.t}».`, w.at, `Hay: ${RECKON_HELP.calls}.`)
    count(c.n)
    return make(c.deed, ...a)
  }
  let last: Node | null = null
  while (p < words.length) {
    if (eat(";")) continue
    if ((is("let") || is("const")) && words[p + 1]?.t !== "=") p++
    if (words[p + 1]?.t === "=" && /^[A-Za-zÀ-ÿ_]/.test(words[p].t)) {
      const w = words[p]
      if (w.t in PLACES || w.t in CALLS || names.includes(w.t) || w.t === "pi") throw new Unread(`«${w.t}» ya es otra cosa: ponle otro nombre.`, w.at)
      p += 2
      own.set(w.t, choice())
      last = null
    } else last = choice()
    if (p < words.length && !is(";") && text.slice(words[p - 1].at, here()).includes("\n")) continue
    if (p < words.length) need(";")
  }
  if (!last) throw new Unread(words.length ? "falta la última línea: lo que vale la cuenta." : "está vacía.", text.length)

  // Lo que se usa varias veces se calcula una: se guarda en cuanto sale
  const uses = new Map<Node | string, number>(), who = (n: Node): Node | string => (n.k === "name" ? `:${n.name}` : n), seen = (n: Node): void => {
    const had = uses.get(who(n)) ?? 0
    uses.set(who(n), had + 1)
    if (!had && n.k === "deed") n.a.forEach(seen)
  }
  seen(last)
  const steps: Step[] = [], fields: string[] = [], under: number[] = [], kept = new Map<Node | string, number>()
  let deep = 0, slots = 0
  /** Los huecos que pide una parte: en una suma o un producto se empieza por la que más. */
  const tall = new Map<Node, number>(), heightOf = (n: Node): number => {
    if (n.k !== "deed") return 1
    let h = tall.get(n)
    if (h === undefined) tall.set(n, (h = Math.max(...n.a.map((x, i) => i + heightOf(x)))))
    return h
  }
  const write = (n: Node, sp: number): void => {
    deep = Math.max(deep, sp + 1)
    if (n.k === "put") return void steps.push({ put: n.v })
    if (n.k === "at") return void steps.push({ at: n.i })
    const at = kept.get(who(n))
    if (at !== undefined) return void steps.push({ take: at })
    if (n.k === "name") { fields.push(n.name); under.push(sp); steps.push({ field: fields.length - 1 }) } else {
      const a = ["add", "mul", "min", "max"].includes(n.d) && heightOf(n.a[1]) > heightOf(n.a[0]) ? [n.a[1], n.a[0]] : n.a
      a.forEach((x, i) => write(x, sp + i))
      steps.push({ deed: NUMBER.get(n.d)! })
    }
    if (uses.get(who(n))! > 1) { kept.set(who(n), slots); steps.push({ keep: slots++ }) }
  }
  // Las líneas con nombre, si se usan varias veces, se hacen antes y en su orden: así no se apilan dentro de los paréntesis de las demás
  for (const n of own.values()) if (n.k === "deed" && (uses.get(n) ?? 0) > 1 && !kept.has(n)) { write(n, 0); steps[steps.length - 1] = { stash: kept.get(n)! } }
  write(last, 0)
  if (slots > SLOTS) throw new Unread(`usa ${slots} resultados varias veces, y caben ${SLOTS}.`, 0, "Pártela en dos: una parte puede ir en `with`, como otra { formula }.")
  if (deep > DEEP) throw new Unread(`tiene demasiados paréntesis unos dentro de otros (${deep}, y caben ${DEEP}).`, 0, "Pon las partes de dentro en líneas suyas, antes: a = …; b = …; a * b. O cambia de lado los sumandos: lo más largo, primero.")
  const out: Reckoning = { steps, fields, slots, deep, under }
  if (read.size > 2000) read.clear()
  read.set(key, out)
  return out
}

const safePow = (a: number, b: number): number => (a < 0 ? (b === Math.round(b) ? (b % 2 ? -1 : 1) * Math.pow(-a, b) : 0) : a === 0 && b <= 0 ? 1 : Math.pow(a, b))
/** Lo que da una instrucción. Nunca se sale de los números: dividir por cero da cero, y la raíz de un negativo, también. */
export function done(deed: number, a: number, b: number, c: number): number {
  switch (DEEDS[deed]) {
    case "neg": return -a
    case "not": return a === 0 ? 1 : 0
    case "abs": return Math.abs(a)
    case "sin": return Math.sin(a)
    case "cos": return Math.cos(a)
    case "tan": return Math.max(-1e6, Math.min(1e6, Math.tan(a)))
    case "asin": return Math.asin(Math.max(-1, Math.min(1, a)))
    case "acos": return Math.acos(Math.max(-1, Math.min(1, a)))
    case "atan": return Math.atan(a)
    case "sqrt": return Math.sqrt(Math.max(0, a))
    case "exp": return Math.exp(Math.min(60, a))
    case "log": return Math.log(Math.max(1e-20, a))
    case "floor": return Math.floor(a)
    case "ceil": return Math.ceil(a)
    case "round": return Math.floor(a + 0.5)
    case "fract": return a - Math.floor(a)
    case "sign": return a > 0 ? 1 : a < 0 ? -1 : 0
    case "add": return a + b
    case "sub": return a - b
    case "mul": return a * b
    case "div": return b === 0 ? 0 : a / b
    case "mod": return b === 0 ? 0 : a - b * Math.floor(a / b)
    case "pow": return Math.max(-1e30, Math.min(1e30, safePow(a, b)))
    case "min": return Math.min(a, b)
    case "max": return Math.max(a, b)
    case "atan2": return a === 0 && b === 0 ? 0 : Math.atan2(a, b)
    case "less": return a < b ? 1 : 0
    case "most": return a <= b ? 1 : 0
    case "same": return a === b ? 1 : 0
    case "step": return b < a ? 0 : 1
    case "clamp": return Math.max(b, Math.min(c, a))
    case "mix": return a + (b - a) * c
    case "smoothstep": { if (a === b) return c < a ? 0 : 1; const t = Math.max(0, Math.min(1, (c - a) / (b - a))); return t * t * (3 - 2 * t) }
    case "pick": return a !== 0 ? b : c
    case "noise": return noise3(a, b, c, 1)
    default: return (hashU32(Math.floor(a), Math.floor(b), Math.floor(c)) >>> 8) / 16777216
  }
}
