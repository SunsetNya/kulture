// Expresiones `where` (selección de caras y de aristas): un intérprete pequeño y cerrado.
//
// Antes se compilaban con `new Function` tras un filtro de palabras, y un filtro así siempre se puede burlar
// (bastaba una comilla escapada para colar código). Aquí no se ejecuta JavaScript: se lee la expresión con una
// gramática propia y solo existen los nombres, propiedades y funciones de esta lista. Lo que no está, no se puede
// alcanzar. De paso, una expresión compilada es un árbol de funciones normales que sirve en cualquier hilo.
//
// Gramática (la de JavaScript, recortada):
//   literales      1  0.5  1e-3  "texto"  'texto'  true  false  PI
//   variables      las que pasa quien compila (c, n, area, sides, i, region / m, d, length, angle)
//   propiedades    v.x  v.y  v.z  (vectores) · texto.length · texto.startsWith(…) .endsWith(…) .includes(…)
//   funciones      abs min max sqrt hypot sin cos tan asin acos atan atan2 floor ceil round sign pow,
//                  sueltas o como Math.abs(…); Math.PI
//   operadores     ?:  ||  &&  == != === !==  < <= > >=  + -  * / %  **  !  - (unario)  ( )

import { KultureError, suggest } from "../core/errors.ts"

type Fn = { readonly fn: (args: Value[]) => Value }
type Vec = { readonly x: number; readonly y: number; readonly z: number }
type Value = number | string | boolean | Vec | Fn | typeof MATH
/** `direct`: es el nombre de una función, y no hay que averiguarlo en cada punto. */
type Node = ((env: readonly unknown[]) => Value) & { direct?: (...a: number[]) => number; called?: string }

const MATH = Object.freeze({ math: true })

const FUNCTIONS: Record<string, (...a: number[]) => number> = {
  abs: Math.abs, min: Math.min, max: Math.max, sqrt: Math.sqrt, hypot: Math.hypot,
  sin: Math.sin, cos: Math.cos, tan: Math.tan, asin: Math.asin, acos: Math.acos, atan: Math.atan, atan2: Math.atan2,
  floor: Math.floor, ceil: Math.ceil, round: Math.round, sign: Math.sign, pow: Math.pow, exp: Math.exp, log: Math.log,
  clamp: (v, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, v)), lerp: (a, b, t) => a + (b - a) * t,
  smoothstep: (a, b, v) => { const t = Math.min(1, Math.max(0, (v - a) / (b - a || 1))); return t * t * (3 - 2 * t) },
}
const STRING_METHODS = ["startsWith", "endsWith", "includes"]
const VECTOR_KEYS = ["x", "y", "z"]

type Token = { kind: "num" | "str" | "id" | "op"; text: string; value?: number | string; pos: number }

const OPERATORS = ["===", "!==", "**", "==", "!=", "<=", ">=", "&&", "||", "<", ">", "+", "-", "*", "/", "%", "!", "(", ")", ",", ".", "?", ":"]

export type WhereOptions = {
  /** Nombres de las variables, en el orden en que llegan a la función compilada. */
  args: string[]
  /** Qué se puede escribir (va en la pista de los errores). */
  help: string
  example: unknown
  /** Cómo se llama el parámetro donde va escrita. */
  name?: string
  /** Más funciones que las de siempre, por su nombre. */
  functions?: Readonly<Record<string, (v: number) => number>>
}
/** Una expresión compilada. `on`: lo mismo con las variables ya en una lista, para llamarla en muchos puntos. */
export type Compiled = ((...a: unknown[]) => Value) & { readonly on: (env: readonly unknown[]) => Value }
/** Lo más larga que puede ser una expresión. */
const LONGEST = 4000

/** Compila una expresión `where`. La función devuelta recibe las variables en el orden de `args`. */
export function compileWhere(expr: string, opts: WhereOptions): Compiled {
  const fail = (message: string, pos?: number): never => {
    throw new KultureError("bad_selection", pos === undefined ? message : `${message} (posición ${pos + 1} de "${expr}").`, { hint: opts.help, example: opts.example })
  }
  const what = `\`${opts.name ?? "where"}\``
  if (typeof expr !== "string" || !expr.trim()) fail(`La expresión ${what} está vacía.`)
  if (expr.length > LONGEST) fail(`La expresión ${what} es demasiado larga (${expr.length} caracteres; máximo ${LONGEST}).`)

  // ---------------------------------------------------------------- piezas
  const tokens: Token[] = []
  for (let i = 0; i < expr.length; ) {
    const ch = expr[i]
    if (/\s/.test(ch)) {
      i++
      continue
    }
    const num = /^(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/.exec(expr.slice(i))
    if (num) {
      tokens.push({ kind: "num", text: num[0], value: Number(num[0]), pos: i })
      i += num[0].length
      continue
    }
    if (ch === '"' || ch === "'") {
      const end = expr.indexOf(ch, i + 1)
      if (end < 0) fail("Falta cerrar un texto entre comillas", i)
      const body = expr.slice(i + 1, end)
      if (body.includes("\\")) fail(`Los textos de ${what} no admiten la barra invertida`, i)
      tokens.push({ kind: "str", text: expr.slice(i, end + 1), value: body, pos: i })
      i = end + 1
      continue
    }
    const id = /^[A-Za-z_][A-Za-z0-9_]*/.exec(expr.slice(i))
    if (id) {
      tokens.push({ kind: "id", text: id[0], pos: i })
      i += id[0].length
      continue
    }
    const op = OPERATORS.find((o) => expr.startsWith(o, i))
    if (!op) fail(`Carácter no permitido en ${what}: "${ch}"`, i)
    tokens.push({ kind: "op", text: op!, pos: i })
    i += op!.length
  }

  // ---------------------------------------------------------------- lectura (descenso recursivo)
  let at = 0
  const peek = () => tokens[at]
  const isOp = (...ops: string[]) => peek()?.kind === "op" && ops.includes(peek()!.text)
  const expect = (op: string) => {
    if (!isOp(op)) fail(peek() ? `Se esperaba "${op}" y llegó "${peek()!.text}"` : `Se esperaba "${op}" y la expresión se acabó`, peek()?.pos ?? expr.length - 1)
    at++
  }

  const num = (v: Value, what: string): number => {
    if (typeof v === "number") return v
    if (typeof v === "boolean") return v ? 1 : 0
    throw new Error(`${what} necesita un número`)
  }
  const truthy = (v: Value): boolean => (typeof v === "number" ? v !== 0 && !Number.isNaN(v) : typeof v === "string" ? v.length > 0 : !!v)
  const same = (a: Value, b: Value): boolean => a === b

  const binary: Record<string, (a: Value, b: Value) => Value> = {
    "==": same, "===": same,
    "!=": (a, b) => !same(a, b), "!==": (a, b) => !same(a, b),
    "<": (a, b) => compare(a, b) < 0, "<=": (a, b) => compare(a, b) <= 0,
    ">": (a, b) => compare(a, b) > 0, ">=": (a, b) => compare(a, b) >= 0,
    "+": (a, b) => (typeof a === "string" && typeof b === "string" ? a + b : num(a, "+") + num(b, "+")),
    "-": (a, b) => num(a, "-") - num(b, "-"),
    "*": (a, b) => num(a, "*") * num(b, "*"),
    "/": (a, b) => num(a, "/") / num(b, "/"),
    "%": (a, b) => num(a, "%") % num(b, "%"),
    "**": (a, b) => num(a, "**") ** num(b, "**"),
  }
  function compare(a: Value, b: Value): number {
    if (typeof a === "string" && typeof b === "string") return a < b ? -1 : a > b ? 1 : 0
    return num(a, "una comparación") - num(b, "una comparación")
  }

  const level = (ops: string[], next: () => Node): (() => Node) => () => {
    let left = next()
    while (isOp(...ops)) {
      const f = binary[tokens[at++].text]
      const l = left, r = next()
      left = (env) => f(l(env), r(env))
    }
    return left
  }

  function ternary(): Node {
    const cond = or()
    if (!isOp("?")) return cond
    at++
    const yes = ternary()
    expect(":")
    const no = ternary()
    return (env) => (truthy(cond(env)) ? yes(env) : no(env))
  }
  function or(): Node {
    let left = and()
    while (isOp("||")) {
      at++
      const l = left, r = and()
      left = (env) => {
        const v = l(env)
        return truthy(v) ? v : r(env)
      }
    }
    return left
  }
  function and(): Node {
    let left = equality()
    while (isOp("&&")) {
      at++
      const l = left, r = equality()
      left = (env) => {
        const v = l(env)
        return truthy(v) ? r(env) : v
      }
    }
    return left
  }
  const multiplicative = level(["*", "/", "%"], unary)
  const additive = level(["+", "-"], multiplicative)
  const comparison = level(["<", "<=", ">", ">="], additive)
  const equality = level(["==", "!=", "===", "!=="], comparison)

  function unary(): Node {
    if (isOp("!")) {
      at++
      const v = unary()
      return (env) => !truthy(v(env))
    }
    if (isOp("-", "+")) {
      const neg = tokens[at++].text === "-"
      const v = unary()
      return (env) => (neg ? -num(v(env), "-") : num(v(env), "+"))
    }
    const base = postfix()
    if (isOp("**")) {
      at++
      const exp = unary()
      return (env) => binary["**"](base(env), exp(env))
    }
    return base
  }

  function postfix(): Node {
    let node = primary()
    for (;;) {
      if (isOp(".")) {
        at++
        const t = peek()
        if (!t || t.kind !== "id") fail("Después de un punto va el nombre de una propiedad", t?.pos ?? expr.length - 1)
        at++
        node = member(node, t!.text, t!.pos)
      } else if (isOp("(")) {
        const pos = tokens[at].pos
        at++
        const args: Node[] = []
        if (!isOp(")")) {
          args.push(ternary())
          while (isOp(",")) {
            at++
            args.push(ternary())
          }
        }
        expect(")")
        const callee = node, f = callee.direct, called = `${callee.called}()`
        if (f && args.length && args.length < 4) {
          const [a, b, c] = args
          node = args.length === 1 ? (env) => f(num(a(env), called)) : args.length === 2 ? (env) => f(num(a(env), called), num(b(env), called)) : (env) => f(num(a(env), called), num(b(env), called), num(c(env), called))
        } else node = (env) => {
          const f = callee(env)
          if (!f || typeof f !== "object" || !("fn" in f)) throw new Error(`lo que hay antes del paréntesis en la posición ${pos + 1} no es una función`)
          return f.fn(args.map((a) => a(env)))
        }
      } else return node
    }
  }

  function member(obj: Node, key: string, pos: number): Node {
    const known = [...VECTOR_KEYS, ...STRING_METHODS, "length", ...Object.keys(FUNCTIONS), "PI"]
    if (!known.includes(key)) fail(`Propiedad no permitida en ${what}: ".${key}".${suggest(key, known)}`, pos)
    return (env) => {
      const o = obj(env)
      if (o === MATH) {
        if (key === "PI") return Math.PI
        if (FUNCTIONS[key]) return mathFn(key)
      } else if (typeof o === "string") {
        if (key === "length") return o.length
        if (STRING_METHODS.includes(key))
          return {
            fn: (a: Value[]) => {
              if (typeof a[0] !== "string") throw new Error(`.${key}() necesita un texto entre comillas`)
              return key === "startsWith" ? o.startsWith(a[0]) : key === "endsWith" ? o.endsWith(a[0]) : o.includes(a[0])
            },
          }
      } else if (o && typeof o === "object" && !("fn" in o) && VECTOR_KEYS.includes(key)) return (o as Vec)[key as "x" | "y" | "z"]
      throw new Error(`".${key}" no existe ahí`)
    }
  }

  function mathFn(name: string): Fn {
    const f = FUNCTIONS[name]
    return { fn: (a) => f(...a.map((v) => num(v, `${name}()`))) }
  }

  function primary(): Node {
    const t = peek()
    if (!t) fail("La expresión se acaba antes de tiempo", expr.length - 1)
    at++
    if (t!.kind === "num" || t!.kind === "str") {
      const v = t!.value as Value
      return () => v
    }
    if (t!.kind === "op" && t!.text === "(") {
      const inner = ternary()
      expect(")")
      return inner
    }
    if (t!.kind === "id") {
      const name = t!.text
      const index = opts.args.indexOf(name)
      if (index >= 0) return (env) => env[index] as Value
      if (name === "true" || name === "false") {
        const v = name === "true"
        return () => v
      }
      if (name === "PI") return () => Math.PI
      if (name === "Math") return () => MATH
      const own = opts.functions && Object.hasOwn(opts.functions, name) ? opts.functions[name] : Object.hasOwn(FUNCTIONS, name) ? FUNCTIONS[name] : null
      if (own) {
        const f: Fn = { fn: (a) => own(...(a.map((v) => num(v, `${name}()`)) as [number])) }
        return Object.assign(() => f, { direct: own, called: name })
      }
      fail(`Nombre no permitido en ${what}: "${name}".${suggest(name, [...opts.args, ...Object.keys(opts.functions ?? {}), ...Object.keys(FUNCTIONS)])}`, t!.pos)
    }
    return fail(`No se esperaba "${t!.text}"`, t!.pos)
  }

  const root = ternary()
  if (at < tokens.length) fail(`Sobra "${tokens[at].text}"`, tokens[at].pos)
  return Object.assign((...a: unknown[]) => root(a), { on: root })
}
