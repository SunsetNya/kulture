// Ejecuta guiones: compila el árbol de parse.ts a funciones y las corre. No usa eval ni new Function: solo existe lo
// que hay en los `globals` que recibe y los métodos de las listas de std.ts, así que un guion no puede salir de aquí.
//
// Diferencias con JavaScript, todas para que un fallo se vea donde está:
//   · operar con undefined o null es un error (no NaN); == es ===;
//   · las listas de números se suman, restan y escalan como vectores: p + [0, 0, 1], dir * 0.5;
//   · antes de empezar se revisa todo el guion: nombres, operaciones y parámetros mal escritos salen juntos;
//   · hay un tope de pasos, de profundidad y de tiempo.

import { suggest } from "../core/errors.ts"
import type { Expr, Param, Pattern, Stmt, ScriptError } from "./parse.ts"
import { lazily } from "../core/lazy.ts"

const parse = lazily(import.meta.url)<typeof import("./parse.ts")>("./parse.ts")
const std = lazily(import.meta.url)<typeof import("./std.ts")>("./std.ts")

export type Fn = (...args: any[]) => unknown
export type Problem = { message: string; at: number; hint?: string }

/** Un grupo de funciones con nombre: Math, mesh, object… */
export class Names {
  name: string
  members: Map<string, unknown>
  /** Si además se puede llamar: Array(3), String(x). */
  call?: Fn
  /** Revisa sin ejecutar la llamada a uno de sus miembros. */
  check?: (member: string, args: Expr[]) => Problem[]
  /** Qué decir de un nombre que no está, si se sabe lo que se buscaba. */
  instead?: (member: string) => string | undefined
  constructor(name: string, members: Record<string, unknown>, extra: Partial<Pick<Names, "call" | "check" | "instead">> = {}) {
    this.name = name
    this.members = new Map(Object.entries(members))
    this.call = extra.call
    this.check = extra.check
    this.instead = extra.instead
  }
}

/** Lo que devuelve una operación que crea o cambia algo: vale como su id en cualquier parámetro. */
const refs = new WeakSet<object>()
export const markRef = <T extends object>(o: T): T => (refs.add(o), o)
export const isRef = (v: unknown): v is { id: string } => typeof v === "object" && v !== null && refs.has(v)

/** Longitud máxima de una lista y de un texto. */
export const MAX_LENGTH = 1_000_000
const MAX_DEPTH = 400

/** Lo que va gastando un guion. */
export class Meter {
  left: number
  seconds: number
  deadline: number
  private since = 0
  constructor(steps: number, seconds: number) {
    this.left = steps
    this.seconds = seconds
    this.deadline = performance.now() + seconds * 1000
  }
  tick(n: number, at: number): void {
    this.left -= n
    if (this.left < 0) throw new (parse().ScriptError)("El guion da demasiadas vueltas y se ha parado.", at, "Mira si un bucle no termina nunca, o divide el trabajo en varios guiones.")
    if ((this.since += n) > 20000) {
      this.since = 0
      if (performance.now() > this.deadline) throw new (parse().ScriptError)(`El guion lleva más de ${this.seconds} s y se ha parado.`, at, "Divide el trabajo en varios guiones.")
    }
  }
  /** Una lista o un texto recién hecho: cuesta según su tamaño y no puede pasar del tope. */
  size(n: number, at: number): void {
    if (n > MAX_LENGTH) throw new (parse().ScriptError)(`Lista o texto demasiado largo (${n}; máximo ${MAX_LENGTH}).`, at)
    this.tick(n >> 2, at)
  }
}

export type Runtime = {
  globals: Map<string, unknown>
  meter: Meter
  /** Campos que un objeto de la escena sabe responder en cada momento: size, center, min, max… */
  live?: (id: string, key: string) => unknown
  liveKeys?: string[]
}

type Env = { v: unknown[]; up: Env | null }
type Ev = (e: Env) => unknown
/** Cómo acaba una sentencia: 0 sigue, 1 break, 2 continue, 3 return. */
type Run = (e: Env) => number

const UNSET = Symbol("sin valor")
/** Una cadena con «?.» que se ha cortado. */
const CUT = Symbol("cortado")

class Scope {
  slots = new Map<string, { i: number; const: boolean }>()
  /** Sus nombres, aún sin valor. */
  blank: unknown[] | null = null
  up: Scope | null
  constructor(up: Scope | null) {
    this.up = up
  }
  find(name: string): { depth: number; i: number; const: boolean } | null {
    let depth = 0
    for (let s: Scope | null = this; s; s = s.up, depth++) {
      const x = s.slots.get(name)
      if (x) return { depth, ...x }
    }
    return null
  }
}

// ------------------------------------------------------------------ valores

const kindOf = (v: unknown): string =>
  v === null ? "null" : v === undefined ? "undefined" : Array.isArray(v) ? "una lista" : typeof v === "function" ? "una función" : v instanceof Names ? `la familia ${v.name}` : typeof v === "string" ? `el texto "${v.slice(0, 30)}"` : typeof v === "object" ? (isRef(v) ? `el objeto "${v.id}"` : "un objeto { }") : String(v)

/** Un valor como texto, para plantillas y log. */
export function str(v: unknown): string {
  if (typeof v === "string") return v
  if (typeof v === "number") return Object.is(v, -0) ? "0" : String(v)
  if (isRef(v)) return v.id
  if (typeof v === "function") return "función"
  if (v instanceof Names) return v.name
  if (Array.isArray(v)) return `[${v.map((x) => (typeof x === "string" ? JSON.stringify(x) : str(x))).join(", ")}]`
  if (v && typeof v === "object") return `{ ${Object.keys(v).map((k) => `${k}: ${str((v as Record<string, unknown>)[k])}`).join(", ")} }`
  return String(v)
}

function isVector(v: unknown): v is number[] {
  if (!Array.isArray(v) || !v.length) return false
  // Un hueco no es un número, pero tampoco estorba
  for (let i = 0; i < v.length; i++) if (typeof v[i] !== "number" && i in v) return false
  return true
}

const OPS: Record<string, (a: number, b: number) => number> = {
  "+": (a, b) => a + b, "-": (a, b) => a - b, "*": (a, b) => a * b, "/": (a, b) => a / b, "%": (a, b) => a % b, "**": (a, b) => a ** b,
  "|": (a, b) => a | b, "&": (a, b) => a & b, "^": (a, b) => a ^ b, "<<": (a, b) => a << b, ">>": (a, b) => a >> b, ">>>": (a, b) => a >>> b,
}

/** Dos vectores, o un vector y un número por cualquiera de los lados, número a número. */
function eachOf(op: string, a: number[] | number, b: number[] | number): number[] {
  const n = typeof a === "number" ? (b as number[]).length : a.length, out: number[] = [], f = OPS[op]
  for (let i = 0; i < n; i++) {
    const x = typeof a === "number" ? a : a[i], y = typeof b === "number" ? b : b[i]
    if ((typeof a === "number" ? y : x) === undefined) out.length++
    else out.push(op === "+" ? x + y : op === "-" ? x - y : op === "*" ? x * y : f(x, y))
  }
  return out
}
function arith(op: string, a: unknown, b: unknown, at: number, names: () => [string, string]): unknown {
  const f = OPS[op]
  if (typeof a === "number" && typeof b === "number") return f(a, b)
  if (op === "+" && (typeof a === "string" || typeof b === "string")) return str(a) + str(b)
  const va = isVector(a), vb = isVector(b)
  if (va && vb) {
    if (a.length !== b.length) throw new (parse().ScriptError)(`No se puede hacer ${op} entre listas de ${a.length} y ${b.length} números.`, at)
    return eachOf(op, a, b)
  }
  if ((va && typeof b === "number") || (vb && typeof a === "number")) return eachOf(op, a as number[] | number, b as number[] | number)
  if ((typeof a === "number" || typeof a === "boolean") && (typeof b === "number" || typeof b === "boolean")) return f(Number(a), Number(b))
  const left = typeof a === "number" || va, [na, nb] = names()
  throw new (parse().ScriptError)(`No se puede hacer ${op}: ${left ? nb : na} vale ${kindOf(left ? b : a)}.`, at, Array.isArray(left ? b : a) ? "Las listas de números se operan como vectores; para juntar listas usa [...a, ...b]." : undefined)
}

function compare(op: string, a: unknown, b: unknown, at: number, names: () => [string, string]): boolean {
  if (!((typeof a === "number" && typeof b === "number") || (typeof a === "string" && typeof b === "string"))) {
    const [na, nb] = names(), bad = typeof a !== "number" && typeof a !== "string"
    throw new (parse().ScriptError)(`No se puede comparar con ${op}: ${bad ? na : nb} vale ${kindOf(bad ? a : b)}.`, at)
  }
  return op === "<" ? a < b : op === ">" ? a > b : op === "<=" ? a <= b : a >= b
}
const same = (a: unknown, b: unknown) => a === b || ((a === null || a === undefined) && (b === null || b === undefined))

/** Cómo se escribe una expresión corta, para los mensajes. */
export function show(e: Expr): string {
  if (e.k === "id") return e.name
  if (e.k === "lit") return typeof e.v === "string" ? JSON.stringify(e.v.slice(0, 20)) : String(e.v)
  if (e.k === "mem") return `${show(e.o)}${typeof e.key === "string" ? `.${e.key}` : `[${show(e.key)}]`}`
  if (e.k === "call") return `${show(e.f)}(…)`
  if (e.k === "chain") return show(e.e)
  return "ese valor"
}

// ------------------------------------------------------------------ compilar

/** Compila un guion. Con problemas no se ejecuta nada: `problems` los trae todos. */
export function compile(program: Stmt[], rt: Runtime): { problems: Problem[]; exec: () => unknown } {
  const { globals, meter } = rt
  const problems: Problem[] = []
  /** Funciones del guion (para apuntar desde dónde se llamaron si algo falla). */
  const own = new WeakSet<Fn>()
  let functions = 0, depth = 0, ret: unknown

  const names = (s: Scope | null): string[] => {
    const out: string[] = []
    for (; s; s = s.up) out.push(...s.slots.keys())
    return out
  }
  const declare = (s: Scope, name: string, isConst: boolean, at: number): number => {
    if (s.slots.has(name)) problems.push({ message: `"${name}" ya está declarado en este bloque.`, at, hint: "Cámbiale el nombre o quita el segundo let/const." })
    const i = s.slots.size
    s.slots.set(name, { i, const: isConst })
    return i
  }
  const declarePattern = (s: Scope, p: Pattern, isConst: boolean): void => {
    if (p.k === "id") declare(s, p.name, isConst, p.at)
    else if (p.k === "arr") {
      for (const x of p.items) if (x) declarePattern(s, x.to, isConst)
      if (p.rest) declarePattern(s, p.rest, isConst)
    } else if (p.k === "obj") {
      for (const x of p.props) declarePattern(s, x.to, isConst)
      if (p.rest) declarePattern(s, p.rest, isConst)
    }
  }
  /** Los nombres que un bloque declara, antes de compilarlo (las funciones se pueden usar antes de escribirlas). */
  const hoist = (body: Stmt[], up: Scope): Scope | null => {
    if (!body.some((b) => b.k === "let" || b.k === "func")) return null
    const s = new Scope(up)
    hoistInto(body, s)
    return s
  }
  const hoistInto = (body: Stmt[], s: Scope) => {
    for (const b of body)
      if (b.k === "let") for (const d of b.decls) declarePattern(s, d.to, b.const)
      else if (b.k === "func") declare(s, b.fn.name, false, b.at)
  }
  const fresh = (s: Scope, up: Env | null): Env => ({ v: (s.blank ??= Array.from({ length: s.slots.size }, () => UNSET)).slice(), up })

  /** Lo que valen los nombres a la vista (los sencillos), para explicar un fallo. */
  const snapshot = (s: Scope | null, e: Env | null): Record<string, unknown> => {
    const out: Record<string, unknown> = {}
    for (let n = 0; s && e && n < 14; s = s.up, e = e.up)
      for (const [name, { i }] of s.slots) {
        const v = e.v[i]
        if (name in out || n >= 14) continue
        if (typeof v === "number") out[name] = Math.round(v * 1e4) / 1e4
        else if (typeof v === "string") out[name] = v.slice(0, 60)
        else if (typeof v === "boolean" || v === null) out[name] = v
        else if (isRef(v)) out[name] = v.id
        else if (isVector(v) && v.length <= 4) out[name] = v.map((x) => Math.round(x * 1e4) / 1e4)
        else continue
        n++
      }
    return out
  }
  /** Convierte cualquier fallo en un error del guion con su sitio. */
  const wrap = (x: unknown, at: number): ScriptError => {
    if (x instanceof parse().ScriptError) {
      if (x.at < 0) x.at = at // viene de la biblioteca, que no sabe dónde la llamaron
      return x
    }
    if (x instanceof RangeError && /call stack/i.test(x.message)) return new (parse().ScriptError)("Hay demasiadas llamadas unas dentro de otras.", at, "Mira si una función se llama a sí misma sin parar.")
    const err = new (parse().ScriptError)((x as Error)?.message ?? String(x), at)
    err.cause = x
    return err
  }
  const guard = (run: Run, s: Scope, at: number): Run => (e) => {
    try {
      return run(e)
    } catch (x) {
      const err = wrap(x, at)
      err.vars ??= snapshot(s, e)
      throw err
    }
  }

  // ---------------------------------------------------------------- leer un campo y llamar a un método

  function member(o: unknown, key: unknown, at: number, from: Expr): unknown {
    if (o === null || o === undefined) throw new (parse().ScriptError)(`No se puede leer ${typeof key === "string" ? `.${key}` : `[${str(key)}]`}: ${show(from)} vale ${kindOf(o)}.`, at)
    if (typeof key === "number") {
      if (Array.isArray(o) || typeof o === "string") return o[key]
      key = String(key)
    }
    if (typeof key !== "string") throw new (parse().ScriptError)(`Un campo se pide con un texto o un número, no con ${kindOf(key)}.`, at)
    if (Array.isArray(o)) {
      if (key === "length") return o.length
      const axis = key === "x" ? 0 : key === "y" ? 1 : key === "z" ? 2 : -1
      if (axis >= 0) return o[axis]
      if (Object.hasOwn(std().ARRAY, key)) return (...a: unknown[]) => method(o, key as string, a, at, from)
      throw new (parse().ScriptError)(`Una lista no tiene ".${key}".`, at, suggest(key, [...Object.keys(std().ARRAY), "length"]).trim() || `Tiene length, x, y, z y: ${Object.keys(std().ARRAY).join(", ")}.`)
    }
    if (typeof o === "string") {
      if (key === "length") return o.length
      if (Object.hasOwn(std().STRING, key)) return (...a: unknown[]) => method(o, key as string, a, at, from)
      throw new (parse().ScriptError)(`Un texto no tiene ".${key}".`, at, suggest(key, [...Object.keys(std().STRING), "length"]).trim() || undefined)
    }
    if (o instanceof Names) {
      if (o.members.has(key)) return o.members.get(key)
      throw new (parse().ScriptError)(`${o.name}.${key} no existe.`, at, o.instead?.(key) || suggest(key, [...o.members.keys()]).trim() || `${o.name} tiene: ${[...o.members.keys()].join(", ")}.`)
    }
    if (typeof o === "object") {
      if (isRef(o) && rt.liveKeys?.includes(key)) return rt.live!(o.id, key)
      if (Object.hasOwn(o, key)) return (o as Record<string, unknown>)[key]
      if (isRef(o)) throw new (parse().ScriptError)(`"${o.id}" no tiene ".${key}".`, at, `${suggest(key, [...Object.keys(o), ...(rt.liveKeys ?? [])]).trim()} Tiene: ${[...new Set([...Object.keys(o), ...(rt.liveKeys ?? [])])].join(", ")}.`.trim())
      return undefined
    }
    if (typeof o === "number" && Object.hasOwn(std().NUMBER, key)) return (...a: unknown[]) => method(o, key as string, a, at, from)
    throw new (parse().ScriptError)(`${show(from)} vale ${kindOf(o)} y no tiene ".${key}".`, at)
  }
  function method(o: unknown, key: string, args: unknown[], at: number, from: Expr, about = { at, meter, str }): unknown {
    const table: Record<string, any> | null = Array.isArray(o) ? std().ARRAY : typeof o === "string" ? std().STRING : typeof o === "number" ? std().NUMBER : null
    if (table && Object.hasOwn(table, key)) {
      const out = table[key](o, args, about)
      if (Array.isArray(out) || typeof out === "string") meter.size(out.length, at)
      else if (Array.isArray(o) && o.length > MAX_LENGTH) meter.size(o.length, at)
      return out
    }
    const f = member(o, key, at, from)
    if (f instanceof Names && f.call) return f.call(...args)
    if (typeof f !== "function") throw new (parse().ScriptError)(`${show(from)}.${key} no es una función: vale ${kindOf(f)}.`, at)
    return (f as Fn)(...args)
  }

  // ---------------------------------------------------------------- expresiones

  function list(items: Expr[], s: Scope): (e: Env) => unknown[] {
    const evs = items.map((x) => ({ spread: x.k === "spread", ev: ex(x.k === "spread" ? x.e : x, s), at: x.at, from: x }))
    if (!evs.some((x) => x.spread)) {
      const plain = evs.map((x) => x.ev), n = plain.length, [p, q, r] = plain
      if (n === 1) return (e) => [p(e)]
      if (n === 2) return (e) => [p(e), q(e)]
      if (n === 3) return (e) => [p(e), q(e), r(e)]
      return (e) => {
        const out = new Array(n)
        for (let i = 0; i < n; i++) out[i] = plain[i](e)
        return out
      }
    }
    return (e) => {
      const out: unknown[] = []
      for (const x of evs) {
        const v = x.ev(e)
        if (!x.spread) out.push(v)
        else if (Array.isArray(v) || typeof v === "string") {
          meter.size(out.length + v.length, x.at)
          for (const y of v) out.push(y)
        } else throw new (parse().ScriptError)(`"..." necesita una lista y ${show((x.from as { e: Expr }).e)} vale ${kindOf(v)}.`, x.at)
      }
      return out
    }
  }

  function ex(x: Expr, s: Scope): Ev {
    switch (x.k) {
      case "lit": {
        const v = x.v
        return () => v
      }
      case "tpl": {
        const parts = x.exprs.map((p) => ex(p, s)), { strs, at } = x
        return (e) => {
          let out = strs[0]
          for (let i = 0; i < parts.length; i++) out += str(parts[i](e)) + strs[i + 1]
          if (out.length > 1000) meter.size(out.length, at)
          return out
        }
      }
      case "id":
        return variable(x.name, x.at, s)
      case "arr":
        return list(x.items, s)
      case "obj": {
        const props = x.props.map((p) => {
          if (typeof p.key === "string" && parse().FORBIDDEN.has(p.key)) problems.push({ message: `"${p.key}" no puede ser un campo.`, at: p.at })
          return { key: typeof p.key === "string" ? p.key : ex(p.key, s), spread: p.v.k === "spread", v: ex(p.v.k === "spread" ? p.v.e : p.v, s), at: p.at }
        })
        return (e) => {
          const out: Record<string, unknown> = {}
          for (const p of props) {
            const v = p.v(e)
            if (p.spread) {
              if (v && typeof v === "object" && !(v instanceof Names)) for (const k of Object.keys(v)) if (!parse().FORBIDDEN.has(k)) out[k] = (v as Record<string, unknown>)[k]
              continue
            }
            const k = typeof p.key === "string" ? p.key : str(p.key(e))
            if (parse().FORBIDDEN.has(k)) throw new (parse().ScriptError)(`"${k}" no puede ser un campo.`, p.at)
            out[k] = v
          }
          return out
        }
      }
      case "spread":
        problems.push({ message: '"..." solo vale dentro de una lista, un objeto o los argumentos de una llamada.', at: x.at })
        return () => undefined
      case "fn":
        return fn(x, s)
      case "un": {
        const v = ex(x.e, s), { op, at, e: from } = x
        if (op === "!") return (e) => !v(e)
        if (op === "typeof")
          return (e) => {
            const r = v(e)
            return r instanceof Names ? "object" : typeof r
          }
        return (e) => {
          const r = v(e)
          if (typeof r === "number") return op === "-" ? -r : op === "+" ? r : ~r
          if (isVector(r) && op !== "~") return op === "-" ? r.map((n) => -n) : r
          if (op === "+" && typeof r === "string") return Number(r)
          if (typeof r === "boolean") return op === "-" ? -Number(r) : Number(r)
          throw new (parse().ScriptError)(`No se puede cambiar de signo: ${show(from)} vale ${kindOf(r)}.`, at)
        }
      }
      case "upd": {
        const { get, set } = place(x.to, s), { op, at, prefix } = x
        return (e) => {
          const old = get(e)
          if (typeof old !== "number") throw new (parse().ScriptError)(`${op} necesita un número y llegó ${kindOf(old)}.`, at)
          const now = op === "++" ? old + 1 : old - 1
          set(e, now)
          return prefix ? now : old
        }
      }
      case "bin":
        return bin(x, s)
      case "cond": {
        const c = ex(x.c, s), a = ex(x.a, s), b = ex(x.b, s)
        return (e) => (c(e) ? a(e) : b(e))
      }
      case "set": {
        const v = ex(x.v, s)
        if (x.op === "=") {
          const put = bind(x.to, s, false)
          return (e) => {
            const r = v(e)
            put(e, r)
            return r
          }
        }
        const { get, set } = place(x.to, s), op = x.op.slice(0, -1), at = x.at
        const label = () => ["el valor de la izquierda", show(x.v)] as [string, string]
        return (e) => {
          const old = get(e)
          if (op === "&&" ? !old : op === "||" ? old : op === "??" && old !== null && old !== undefined) return old
          const r = op === "&&" || op === "||" || op === "??" ? v(e) : arith(op, old, v(e), at, label)
          if (typeof r === "string") meter.size(r.length, at)
          set(e, r)
          return r
        }
      }
      case "mem": {
        checkMember(x, s)
        const o = ex(x.o, s), { at, opt, o: from } = x
        const key = typeof x.key === "string" ? null : ex(x.key, s), name = x.key as string
        return (e) => {
          const v = o(e)
          if (v === CUT || (opt && (v === null || v === undefined))) return CUT
          return member(v, key ? key(e) : name, at, from)
        }
      }
      case "call":
        return call(x, s)
      case "chain": {
        const v = ex(x.e, s)
        return (e) => {
          const r = v(e)
          return r === CUT ? undefined : r
        }
      }
    }
  }

  function variable(name: string, at: number, s: Scope): Ev {
    const f = s.find(name)
    if (!f) {
      if (globals.has(name)) {
        const v = globals.get(name)
        return () => v
      }
      problems.push({ message: `"${name}" no existe.`, at, hint: suggest(name, [...names(s), ...globals.keys()]).trim() || "Decláralo antes con const o let." })
      return () => undefined
    }
    const { depth: d, i } = f, early = (): never => { throw new (parse().ScriptError)(`"${name}" se usa antes de tener valor.`, at, "Pon su const o let más arriba.") }
    if (d === 0) return (e) => { const v = e.v[i]; return v === UNSET ? early() : v }
    if (d === 1) return (e) => { const v = e.up!.v[i]; return v === UNSET ? early() : v }
    if (d === 2) return (e) => { const v = e.up!.up!.v[i]; return v === UNSET ? early() : v }
    return (e) => {
      for (let k = d; k > 0; k--) e = e.up!
      const v = e.v[i]
      return v === UNSET ? early() : v
    }
  }

  /** Avisa sin ejecutar de los nombres que no existen dentro de Math, mesh, object… */
  function checkMember(x: Extract<Expr, { k: "mem" }>, s: Scope): Names | null {
    if (x.o.k !== "id" || typeof x.key !== "string") return null
    const g = globals.get(x.o.name)
    if (!(g instanceof Names)) return null
    if (s.find(x.o.name)) {
      if (g.members.has(x.key)) problems.push({ message: `Tu variable "${x.o.name}" tapa la familia ${x.o.name}.*, y ${x.o.name}.${x.key} ya no se puede usar.`, at: x.o.at, hint: "Ponle otro nombre a la variable." })
      return null
    }
    if (!g.members.has(x.key)) {
      problems.push({ message: `${g.name}.${x.key} no existe.`, at: x.at, hint: g.instead?.(x.key) || suggest(x.key, [...g.members.keys()]).trim() || `${g.name} tiene: ${[...g.members.keys()].join(", ")}.` })
      return null
    }
    return g
  }

  function call(x: Extract<Expr, { k: "call" }>, s: Scope): Ev {
    const args = list(x.args, s), { at, f: from, opt } = x
    /** Pasa un fallo hacia fuera apuntando por dónde se entró. */
    const fail = (e: unknown, f: unknown) => {
      const err = wrap(e, at)
      if (typeof f === "function" && own.has(f as Fn)) err.calls.push(at)
      return err
    }
    if (from.k === "mem") {
      const g = checkMember(from, s)
      if (g?.check) problems.push(...g.check(from.key as string, x.args))
      const o = ex(from.o, s), key = typeof from.key === "string" ? null : ex(from.key, s), name = from.key as string, about = { at, meter, str }
      return (e) => {
        const v = o(e)
        if (v === CUT || (from.opt && (v === null || v === undefined))) return CUT
        const k = key ? key(e) : name
        meter.tick(1, at)
        let f: unknown
        if (opt || typeof k !== "string") {
          f = member(v, k, from.at, from.o)
          if (opt && (f === null || f === undefined)) return CUT
          if (typeof f !== "function") throw new (parse().ScriptError)(`${show(from)} no es una función: vale ${kindOf(f)}.`, at)
          const a = args(e)
          try {
            return (f as Fn)(...a)
          } catch (err) {
            throw fail(err, f)
          }
        }
        const a = args(e)
        try {
          // Math.sin, mesh.box…: casi todas las llamadas
          const known = v instanceof Names && v.members.get(k)
          if (typeof known === "function") return (known as Fn)(...a)
          if (v && typeof v === "object" && Object.hasOwn(v, k)) f = (v as Record<string, unknown>)[k]
          return method(v, k, a, at, from.o, about)
        } catch (err) {
          throw fail(err, f)
        }
      }
    }
    const callee = ex(from, s)
    return (e) => {
      const f = callee(e)
      if (f === CUT || (opt && (f === null || f === undefined))) return CUT
      meter.tick(1, at)
      const fnc = f instanceof Names ? f.call : f
      if (typeof fnc !== "function") throw new (parse().ScriptError)(`${show(from)} no es una función: vale ${kindOf(f)}.`, at)
      const a = args(e)
      try {
        return (fnc as Fn)(...a)
      } catch (err) {
        throw fail(err, f)
      }
    }
  }

  function bin(x: Extract<Expr, { k: "bin" }>, s: Scope): Ev {
    const a = ex(x.a, s), b = ex(x.b, s), { op, at } = x
    const label = () => [show(x.a), show(x.b)] as [string, string]
    switch (op) {
      case "&&":
        return (e) => {
          const v = a(e)
          return v ? b(e) : v
        }
      case "||":
        return (e) => {
          const v = a(e)
          return v ? v : b(e)
        }
      case "??":
        return (e) => {
          const v = a(e)
          return v === null || v === undefined ? b(e) : v
        }
      case "==":
      case "===":
        return (e) => same(a(e), b(e))
      case "!=":
      case "!==":
        return (e) => !same(a(e), b(e))
      case "<":
      case ">":
      case "<=":
      case ">=":
        return (e) => {
          const p = a(e), q = b(e)
          if (typeof p !== "number" || typeof q !== "number") return compare(op, p, q, at, label)
          return op === "<" ? p < q : op === ">" ? p > q : op === "<=" ? p <= q : p >= q
        }
      case "in":
        return (e) => {
          const o = b(e)
          if (!o || typeof o !== "object") throw new (parse().ScriptError)(`"in" necesita un objeto y ${show(x.b)} vale ${kindOf(o)}.`, at)
          return Object.hasOwn(o, str(a(e)))
        }
      case "+":
        return (e) => {
          const p = a(e), q = b(e)
          if (typeof p === "number" && typeof q === "number") return p + q
          const r = arith("+", p, q, at, label)
          if (typeof r === "string") meter.size(r.length, at)
          return r
        }
      case "-":
        return (e) => {
          const p = a(e), q = b(e)
          return typeof p === "number" && typeof q === "number" ? p - q : arith("-", p, q, at, label)
        }
      case "*":
        return (e) => {
          const p = a(e), q = b(e)
          return typeof p === "number" && typeof q === "number" ? p * q : arith("*", p, q, at, label)
        }
      default:
        return (e) => arith(op, a(e), b(e), at, label)
    }
  }

  /** Lee y escribe un destino de asignación (una variable o un campo). */
  function place(p: Pattern, s: Scope): { get: Ev; set: (e: Env, v: unknown) => void } {
    if (p.k === "id") return { get: variable(p.name, p.at, s), set: bind(p, s, false) }
    if (p.k === "mem") return { get: ex(p.e, s), set: bind(p, s, false) }
    problems.push({ message: "Aquí hace falta una variable o un campo.", at: p.at })
    return { get: () => undefined, set: () => {} }
  }

  /** Reparte un valor en un patrón. `fresh`: son nombres recién declarados en este mismo bloque. */
  function bind(p: Pattern, s: Scope, fresh: boolean): (e: Env, v: unknown) => void {
    switch (p.k) {
      case "id": {
        const f = s.find(p.name)
        if (!f) {
          problems.push({ message: globals.has(p.name) ? `"${p.name}" es de Kulture y no se puede cambiar.` : `"${p.name}" no existe.`, at: p.at, hint: globals.has(p.name) ? "Usa otro nombre." : `Decláralo con let ${p.name} = …` })
          return () => {}
        }
        if (!fresh && f.const) problems.push({ message: `"${p.name}" es const: no se puede cambiar.`, at: p.at, hint: `Decláralo con let.` })
        const { depth: d, i } = f, { name, at } = p
        if (d === 0 && fresh)
          return (e, v) => {
            e.v[i] = v
          }
        return (e, v) => {
          for (let k = d; k > 0; k--) e = e.up!
          if (!fresh && e.v[i] === UNSET) throw new (parse().ScriptError)(`"${name}" se usa antes de tener valor.`, at)
          e.v[i] = v
        }
      }
      case "mem": {
        const o = ex(p.e.o, s), key = typeof p.e.key === "string" ? null : ex(p.e.key, s), name = p.e.key as string, at = p.at, from = p.e
        return (e, v) => {
          const t = o(e), k = key ? key(e) : name
          if (Array.isArray(t)) {
            const i = k === "x" ? 0 : k === "y" ? 1 : k === "z" ? 2 : k
            if (typeof i !== "number" || !Number.isInteger(i) || i < 0) throw new (parse().ScriptError)(`Índice de lista no válido: ${str(k)}.`, at)
            if (i > t.length + 10000) meter.size(i, at)
            meter.size(i > t.length ? i - t.length : 0, at)
            while (t.length < i) t.push(undefined)
            t[i] = v
            return
          }
          if (!t || typeof t !== "object" || t instanceof Names || isRef(t))
            throw new (parse().ScriptError)(isRef(t) ? `Los campos de "${t.id}" no se cambian así.` : `No se puede escribir ${show(from)}: ${show(from.o)} vale ${kindOf(t)}.`, at, isRef(t) ? "Usa object.transform, object.set… o guarda tus datos en otra variable." : undefined)
          const w = str(k)
          if (parse().FORBIDDEN.has(w)) throw new (parse().ScriptError)(`"${w}" no puede ser un campo.`, at)
          ;(t as Record<string, unknown>)[w] = v
        }
      }
      case "arr": {
        const items = p.items.map((q) => q && one(q, s, fresh)), rest = p.rest && bind(p.rest, s, fresh), at = p.at
        return (e, v) => {
          if (!Array.isArray(v)) throw new (parse().ScriptError)(`Se esperaba una lista para repartirla en [ ] y llegó ${kindOf(v)}.`, at)
          items.forEach((q, i) => q?.(e, v[i]))
          rest?.(e, v.slice(items.length))
        }
      }
      case "obj": {
        const props = p.props.map((q) => ({ key: q.key, put: one(q, s, fresh) })), rest = p.rest && bind(p.rest, s, fresh), at = p.at
        return (e, v) => {
          if (!v || typeof v !== "object") throw new (parse().ScriptError)(`Se esperaba un objeto para sacar { ${props.map((q) => q.key).join(", ")} } y llegó ${kindOf(v)}.`, at)
          for (const q of props) q.put(e, member(v, q.key, at, { k: "id", name: "ese valor", at }))
          if (rest) rest(e, Object.fromEntries(Object.entries(v).filter(([k]) => !props.some((q) => q.key === k))))
        }
      }
    }
  }
  /** Un elemento de un patrón, con su valor por defecto. */
  function one(q: Param, s: Scope, fresh: boolean): (e: Env, v: unknown) => void {
    const put = bind(q.to, s, fresh)
    if (!q.def) return put
    const def = ex(q.def, s)
    return (e, v) => put(e, v === undefined ? def(e) : v)
  }

  function fn(x: Extract<Expr, { k: "fn" }>, up: Scope): Ev {
    functions++
    const s = new Scope(up)
    for (const p of x.params) declarePattern(s, p.to, false)
    if (x.rest) declarePattern(s, x.rest, false)
    const body = x.body, at = x.at
    if (Array.isArray(body)) hoistInto(body, s)
    const params = x.params.map((p) => one(p, s, true)), rest = x.rest && bind(x.rest, s, true)
    const run = Array.isArray(body) ? sequence(body, s) : null, value = Array.isArray(body) ? null : ex(body, s)
    const missing = x.params.map((p) => !p.def && p.to.k !== "id")
    return (e) => {
      const f: Fn = (...args) => {
        if (++depth > MAX_DEPTH) {
          depth = 0
          throw new (parse().ScriptError)("Hay demasiadas llamadas unas dentro de otras.", at, "Mira si una función se llama a sí misma sin parar.")
        }
        meter.tick(1, at)
        const env = fresh(s, e)
        for (let i = 0; i < params.length; i++) {
          if (missing[i] && args[i] === undefined) throw new (parse().ScriptError)(`Falta el argumento ${i + 1}${x.name ? ` de ${x.name}(…)` : ""}.`, at)
          params[i](env, args[i])
        }
        if (rest) rest(env, args.slice(params.length))
        const r = value ? value(env) : run!(env) === 3 ? ret : undefined
        depth--
        return r
      }
      own.add(f)
      return f
    }
  }

  // ---------------------------------------------------------------- sentencias

  /** Las sentencias de un bloque cuyo ámbito ya existe. */
  function sequence(body: Stmt[], s: Scope): Run {
    // Las funciones primero: se pueden llamar desde arriba
    const funcs = body.filter((b) => b.k === "func").map((b) => {
      const f = (b as Extract<Stmt, { k: "func" }>).fn
      return { make: fn(f, s), i: s.slots.get(f.name)!.i }
    })
    const runs = body.filter((b) => b.k !== "func").map((b) => st(b, s)), n = runs.length
    return (e) => {
      for (const f of funcs) e.v[f.i] = f.make(e)
      for (let i = 0; i < n; i++) {
        const c = runs[i](e)
        if (c) return c
      }
      return 0
    }
  }
  function block(body: Stmt[], up: Scope): Run {
    const s = hoist(body, up)
    if (!s) return sequence(body, up)
    const run = sequence(body, s)
    return (e) => run(fresh(s, e))
  }

  function st(x: Stmt, s: Scope): Run {
    switch (x.k) {
      case "let": {
        const decls = x.decls.map((d) => ({ put: bind(d.to, s, true), v: d.v ? ex(d.v, s) : null }))
        return guard((e) => {
          for (const d of decls) d.put(e, d.v ? d.v(e) : undefined)
          return 0
        }, s, x.at)
      }
      case "func":
        return () => 0
      case "expr": {
        const v = ex(x.e, s)
        return guard((e) => (v(e), 0), s, x.at)
      }
      case "if": {
        const c = ex(x.c, s), a = st(x.a, s), b = x.b ? st(x.b, s) : null
        const test = guard((e) => (c(e) ? 1 : 0), s, x.at)
        return (e) => (test(e) ? a(e) : b ? b(e) : 0)
      }
      case "block":
        return block(x.body, s)
      case "return": {
        const v = x.e ? ex(x.e, s) : null
        return guard((e) => {
          ret = v ? v(e) : undefined
          return 3
        }, s, x.at)
      }
      case "throw": {
        const v = ex(x.e, s), at = x.at
        return guard((e) => {
          throw new (parse().ScriptError)(str(v(e)), at)
        }, s, at)
      }
      case "break":
        return () => 1
      case "continue":
        return () => 2
      case "while": {
        const c = ex(x.c, s), body = st(x.body, s), at = x.at
        const test = guard((e) => (meter.tick(1, at), c(e) ? 1 : 0), s, at)
        return (e) => {
          for (let first = !x.first; first || test(e); first = false) {
            const r = body(e)
            if (r === 1) break
            if (r === 3) return 3
          }
          return 0
        }
      }
      case "for": {
        const own = x.init?.k === "let" ? new Scope(s) : null, inner = own ?? s, before = functions
        if (own) hoistInto([x.init!], own)
        const init = x.init ? st(x.init, inner) : null, c = x.c ? ex(x.c, inner) : null
        const step = (x.step ?? []).map((q) => ex(q, inner)), body = st(x.body, inner), at = x.at
        const test = guard((e) => (meter.tick(1, at), !c || c(e) ? 1 : 0), inner, at)
        // Cada vuelta tiene sus propias variables si alguna función se las puede quedar
        const copy = !!own && functions > before
        return (e) => {
          let env = own ? fresh(own, e) : e
          init?.(env)
          while (test(env)) {
            const r = body(env)
            if (r === 1) break
            if (r === 3) return 3
            if (copy) env = { v: env.v.slice(), up: e }
            for (const q of step) q(env)
          }
          return 0
        }
      }
      case "each": {
        const own = new Scope(s)
        declarePattern(own, x.to, false)
        const over = ex(x.e, s), put = bind(x.to, own, true), body = st(x.body, own), at = x.at, keys = x.keys
        const values = (e: Env): unknown[] | string => {
          const v = over(e)
          if (keys) {
            if (!v || typeof v !== "object") throw new (parse().ScriptError)(`for…in necesita un objeto y ${show(x.e)} vale ${kindOf(v)}.`, at)
            return Object.keys(v)
          }
          if (Array.isArray(v) || typeof v === "string") return v
          throw new (parse().ScriptError)(`for…of necesita una lista y ${show(x.e)} vale ${kindOf(v)}.`, at, typeof v === "number" ? `Para contar: for (const i of range(${v})).` : v && typeof v === "object" ? "Para un objeto: for (const [clave, valor] of Object.entries(o))." : undefined)
        }
        let items: unknown[] | string
        const start = guard((e) => ((items = values(e)), 0), s, at)
        return (e) => {
          start(e)
          const list = items
          for (let i = 0; i < list.length; i++) {
            meter.tick(1, at)
            const env = fresh(own, e)
            put(env, list[i])
            const r = body(env)
            if (r === 1) break
            if (r === 3) return 3
          }
          return 0
        }
      }
      case "switch": {
        const v = ex(x.e, s), all = x.cases.flatMap((c) => c.body), own = hoist(all, s), inner = own ?? s
        const cases = x.cases.map((c) => ({ v: c.v ? ex(c.v, inner) : null, run: sequence(c.body, inner) }))
        return guard((e0) => {
          const e = own ? fresh(own, e0) : e0, value = v(e0)
          let i = cases.findIndex((c) => c.v && same(c.v(e), value))
          if (i < 0) i = cases.findIndex((c) => !c.v)
          for (; i >= 0 && i < cases.length; i++) {
            const r = cases[i].run(e)
            if (r === 1) return 0
            if (r) return r
          }
          return 0
        }, s, x.at)
      }
    }
  }

  const root = new Scope(null)
  hoistInto(program, root)
  const main = sequence(program, root)
  return {
    problems,
    exec: () => {
      depth = 0
      return main(fresh(root, null)) === 3 ? ret : undefined
    },
  }
}
