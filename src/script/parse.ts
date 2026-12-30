// Lector de guiones: de texto a árbol. La gramática es la de JavaScript recortada a lo que hace falta para modelar;
// la resume help { topic: "script" }. Aquí no se ejecuta nada: el árbol lo compila src/script/run.ts.

/** Un fallo del guion. `at` = posición en el texto (la línea se calcula al enseñarlo). */
export class ScriptError extends Error {
  at: number
  hint?: string
  /** Desde dónde se llamó a cada función, de dentro afuera. */
  calls: number[] = []
  /** Lo que valían las variables a la vista. */
  vars?: Record<string, unknown>
  constructor(message: string, at: number, hint?: string) {
    super(message)
    this.at = at
    this.hint = hint
  }
}

export type Pattern =
  | { k: "id"; name: string; at: number }
  | { k: "mem"; e: Extract<Expr, { k: "mem" }>; at: number }
  | { k: "arr"; items: ({ to: Pattern; def?: Expr } | null)[]; rest?: Pattern; at: number }
  | { k: "obj"; props: { key: string; to: Pattern; def?: Expr }[]; rest?: Pattern; at: number }

export type Param = { to: Pattern; def?: Expr }

export type Expr =
  | { k: "lit"; v: unknown; at: number }
  | { k: "tpl"; strs: string[]; exprs: Expr[]; at: number }
  | { k: "id"; name: string; at: number }
  | { k: "arr"; items: Expr[]; at: number }
  | { k: "obj"; props: { key: string | Expr; v: Expr; at: number }[]; at: number }
  | { k: "spread"; e: Expr; at: number }
  | { k: "fn"; name: string; params: Param[]; rest?: Pattern; body: Stmt[] | Expr; at: number }
  | { k: "un"; op: string; e: Expr; at: number }
  | { k: "upd"; op: string; prefix: boolean; to: Pattern; at: number }
  | { k: "bin"; op: string; a: Expr; b: Expr; at: number }
  | { k: "cond"; c: Expr; a: Expr; b: Expr; at: number }
  | { k: "set"; op: string; to: Pattern; v: Expr; at: number }
  | { k: "mem"; o: Expr; key: string | Expr; opt: boolean; at: number }
  | { k: "call"; f: Expr; args: Expr[]; opt: boolean; at: number }
  /** Envuelve una cadena con «?.»: si se corta, todo vale undefined. */
  | { k: "chain"; e: Expr; at: number }

export type Stmt =
  | { k: "let"; const: boolean; decls: { to: Pattern; v?: Expr }[]; at: number }
  | { k: "func"; fn: Extract<Expr, { k: "fn" }>; at: number }
  | { k: "expr"; e: Expr; at: number }
  | { k: "if"; c: Expr; a: Stmt; b?: Stmt; at: number }
  | { k: "for"; init?: Stmt; c?: Expr; step?: Expr[]; body: Stmt; at: number }
  | { k: "each"; keys: boolean; to: Pattern; e: Expr; body: Stmt; at: number }
  | { k: "while"; c: Expr; body: Stmt; first: boolean; at: number }
  | { k: "switch"; e: Expr; cases: { v?: Expr; body: Stmt[] }[]; at: number }
  | { k: "return"; e?: Expr; at: number }
  | { k: "throw"; e: Expr; at: number }
  | { k: "break" | "continue"; at: number }
  | { k: "block"; body: Stmt[]; at: number }

type Token = { k: "num" | "str" | "tpl" | "id" | "op" | "end"; s: string; v?: number | string; strs?: string[]; subs?: Token[][]; at: number; end: number; /** Hay un salto de línea antes. */ nl: boolean }

const OPS = [
  ">>>=", "...", "===", "!==", "**=", "<<=", ">>=", ">>>", "&&=", "||=", "??=",
  "=>", "==", "!=", "<=", ">=", "&&", "||", "??", "?.", "++", "--", "+=", "-=", "*=", "/=", "%=", "&=", "|=", "^=", "**", "<<", ">>",
  "{", "}", "(", ")", "[", "]", ";", ",", "<", ">", "+", "-", "*", "/", "%", "&", "|", "^", "!", "~", "?", ":", "=", ".",
]
/** Los que empiezan por cada carácter, los más largos delante. */
const OPS_BY = new Map([...new Set(OPS.map((o) => o[0]))].map((c) => [c, OPS.filter((o) => o[0] === c)]))
const ASSIGN = new Set(["=", "+=", "-=", "*=", "/=", "%=", "**=", "&=", "|=", "^=", "<<=", ">>=", ">>>=", "&&=", "||=", "??="])
const PRECEDENCE: Record<string, number> = {
  "??": 1, "||": 2, "&&": 3, "|": 4, "^": 5, "&": 6, "==": 7, "!=": 7, "===": 7, "!==": 7,
  "<": 8, ">": 8, "<=": 8, ">=": 8, in: 8, "<<": 9, ">>": 9, ">>>": 9, "+": 10, "-": 10, "*": 11, "/": 11, "%": 11, "**": 12,
}
/** Palabras de JavaScript que aquí no existen, y qué usar en su lugar. */
const MISSING: Record<string, string> = {
  class: "Usa funciones y objetos { }.", this: "Pasa los datos como parámetros.", new: "Usa [] y { }.", import: "Todo lo que hay ya está a mano: help { topic: 'script' }.", export: "Usa return para devolver un valor.",
  async: "Aquí todo ocurre en orden: quita async.", await: "Aquí todo ocurre en orden: quita await.", try: "No se atrapan errores: si algo falla, el lote entero se deshace.", yield: "Usa una función que devuelva una lista.",
  delete: "Para borrar objetos, object.delete(id); para quitar un campo, cópialo sin él: const { campo, ...resto } = o.", instanceof: "Compara valores.", void: "Quítalo.", with: "Usa variables.", debugger: "Usa log(…).", enum: "Usa un objeto.",
}
const KEYWORDS = new Set(["let", "const", "var", "function", "if", "else", "for", "while", "do", "switch", "case", "default", "return", "throw", "break", "continue", "of", "in", "typeof", "true", "false", "null", "undefined", ...Object.keys(MISSING)])
/** Nombres de propiedad que nunca se tocan. */
export const FORBIDDEN = new Set(["__proto__", "constructor", "prototype"])

const ESCAPES: Record<string, string> = { n: "\n", t: "\t", r: "\r", b: "\b", f: "\f", v: "\v", 0: "\0" }

const isDigit = (c: number): boolean => c >= 48 && c <= 57
/** ¿Es de las letras, cifras y signos corrientes de un nombre? Las demás letras (ñ, á) las mira la expresión regular. */
const isPlain = (c: number): boolean => (c >= 97 && c <= 122) || (c >= 65 && c <= 90) || isDigit(c) || c === 95 || c === 36
const NAME = /[\p{L}_$][\p{L}\p{N}_$]*/uy
/** Dónde acaba el nombre que empieza en `i`; `i`, si ahí no empieza ninguno. */
function nameEnd(src: string, i: number): number {
  let k = i
  if (!isDigit(src.charCodeAt(i))) while (isPlain(src.charCodeAt(k))) k++
  if (!(src.charCodeAt(k) > 127)) return k
  NAME.lastIndex = i
  return NAME.exec(src) ? NAME.lastIndex : k
}

/** Corta el texto en piezas desde `i`. Con `inner`, se para en la llave que cierra (dentro de `${…}`). */
function lex(src: string, i: number, inner: boolean): { tokens: Token[]; end: number } {
  const tokens: Token[] = []
  let nl = false, depth = 0
  const push = (t: Omit<Token, "nl" | "end">, end: number) => {
    tokens.push({ ...t, nl, end })
    nl = false
    i = end
  }
  /** Lee una barra invertida en `i`; devuelve el carácter y avanza. */
  const escape = (): string => {
    const c = src[i + 1]
    if (c === "u" || c === "x") {
      const m = (c === "x" ? /^\\x([0-9a-fA-F]{2})/ : /^\\u(?:\{([0-9a-fA-F]{1,6})\}|([0-9a-fA-F]{4}))/).exec(src.slice(i, i + 12))
      if (!m || parseInt(m[1] ?? m[2], 16) > 0x10ffff) throw new ScriptError("Código de carácter mal escrito", i)
      i += m[0].length
      return String.fromCodePoint(parseInt(m[1] ?? m[2], 16))
    }
    i += 2
    return c === "\n" ? "" : (ESCAPES[c] ?? c ?? "")
  }
  while (i < src.length) {
    const ch = src[i]
    if (ch === "\n") {
      nl = true
      i++
      continue
    }
    const code = src.charCodeAt(i)
    if (code === 32 || code === 9 || code === 13 || ((code < 32 || code > 127) && /\s/.test(ch))) {
      i++
      continue
    }
    if (ch === "/" && src[i + 1] === "/") {
      while (i < src.length && src[i] !== "\n") i++
      continue
    }
    if (ch === "/" && src[i + 1] === "*") {
      const end = src.indexOf("*/", i + 2)
      if (end < 0) throw new ScriptError("Falta cerrar el comentario con */", i)
      if (src.slice(i, end).includes("\n")) nl = true
      i = end + 2
      continue
    }
    const at = i
    const num = !isDigit(code) && !(code === 46 && isDigit(src.charCodeAt(i + 1))) ? null : /^(?:0[xX][0-9a-fA-F]+|(?:\d[\d_]*\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)/.exec(src.slice(i, i + 40))
    if (num) {
      const after = src[i + num[0].length] ?? ""
      if (/[A-Za-z_$]/.test(after)) throw new ScriptError(`Número mal escrito: "${num[0]}${after}"`, at, "Las medidas van en metros y sin unidad: 0.05 son 5 cm.")
      push({ k: "num", s: num[0], v: Number(num[0].replace(/_/g, "")), at }, i + num[0].length)
      continue
    }
    if (ch === '"' || ch === "'") {
      let v = ""
      i++
      while (src[i] !== ch) {
        if (i >= src.length || src[i] === "\n") throw new ScriptError("Falta cerrar un texto entre comillas", at)
        v += src[i] === "\\" ? escape() : src[i++]
      }
      push({ k: "str", s: src.slice(at, i + 1), v, at }, i + 1)
      continue
    }
    if (ch === "`") {
      const strs: string[] = [], subs: Token[][] = []
      let v = ""
      i++
      while (src[i] !== "`") {
        if (i >= src.length) throw new ScriptError("Falta cerrar un texto entre acentos graves (`)", at)
        if (src[i] === "$" && src[i + 1] === "{") {
          strs.push(v)
          v = ""
          const r = lex(src, i + 2, true)
          subs.push(r.tokens)
          i = r.end
        } else v += src[i] === "\\" ? escape() : src[i++]
      }
      strs.push(v)
      push({ k: "tpl", s: "`…`", strs, subs, at }, i + 1)
      continue
    }
    const end = nameEnd(src, i)
    if (end > i) {
      push({ k: "id", s: src.slice(i, end), at }, end)
      continue
    }
    const op = OPS_BY.get(ch)?.find((o) => src.startsWith(o, i))
    if (!op) throw new ScriptError(`Carácter que no se entiende: "${ch}"`, at)
    if (inner) {
      if (op === "{") depth++
      else if (op === "}" && depth-- === 0) {
        push({ k: "end", s: "}", at }, i + 1)
        return { tokens, end: i }
      }
    }
    push({ k: "op", s: op, at }, i + op.length)
  }
  if (inner) throw new ScriptError("Falta cerrar ${…} dentro de un texto", i - 1)
  push({ k: "end", s: "el final", at: Math.max(0, src.length - 1) }, i)
  return { tokens, end: i }
}

/** Lee un guion entero. */
export function parse(src: string): Stmt[] {
  let toks = lex(src, 0, false).tokens, p = 0

  const peek = () => toks[p]
  const is = (s: string) => toks[p].s === s && (toks[p].k === "op" || toks[p].k === "id")
  const eat = (s: string) => (is(s) ? toks[p++] : null)
  const need = (s: string, what = ""): Token => {
    const t = toks[p]
    if (is(s)) return toks[p++]
    throw new ScriptError(`Se esperaba "${s}"${what ? ` ${what}` : ""} y llegó ${t.k === "end" ? t.s : `"${t.s}"`}`, t.at)
  }
  const name = (what: string): Token => {
    const t = toks[p]
    if (t.k !== "id") throw new ScriptError(`Se esperaba ${what} y llegó "${t.s}"`, t.at)
    if (KEYWORDS.has(t.s) && t.s !== "of") throw new ScriptError(`"${t.s}" no puede ser un nombre`, t.at, MISSING[t.s])
    p++
    return t
  }
  /** Fin de una sentencia: punto y coma, salto de línea, llave o final. */
  const done = () => {
    if (eat(";") || is("}") || peek().k === "end" || peek().nl) return
    throw new ScriptError(`Sobra "${peek().s}": falta un salto de línea, un punto y coma o un operador antes`, peek().at)
  }

  // ---------------------------------------------------------------- patrones: a, [a, b = 1, ...c], { a, b: c = 2, ...d }

  function pattern(): Pattern {
    const at = peek().at
    if (eat("[")) {
      const items: ({ to: Pattern; def?: Expr } | null)[] = []
      let rest: Pattern | undefined
      while (!is("]")) {
        if (eat(",")) {
          items.push(null)
          continue
        }
        if (eat("...")) {
          rest = pattern()
          break
        }
        items.push(param())
        if (!is("]")) need(",")
      }
      need("]")
      return { k: "arr", items, rest, at }
    }
    if (eat("{")) {
      const props: { key: string; to: Pattern; def?: Expr }[] = []
      let rest: Pattern | undefined
      while (!is("}")) {
        if (eat("...")) {
          rest = pattern()
          break
        }
        const t = toks[p++]
        if (t.k !== "id" && t.k !== "str") throw new ScriptError(`Se esperaba el nombre de un campo y llegó "${t.s}"`, t.at)
        const key = t.k === "str" ? (t.v as string) : t.s
        const to: Pattern = eat(":") ? pattern() : { k: "id", name: key, at: t.at }
        props.push({ key, to, def: eat("=") ? expr() : undefined })
        if (!is("}")) need(",")
      }
      need("}")
      return { k: "obj", props, rest, at }
    }
    const t = name("un nombre")
    return { k: "id", name: t.s, at: t.at }
  }
  function param(): Param {
    const to = pattern()
    return { to, def: eat("=") ? expr() : undefined }
  }
  /** Lo que se escribió como valor resulta ser el destino de una asignación. */
  function target(e: Expr): Pattern {
    if (e.k === "id") return e
    if (e.k === "mem" && !e.opt) return { k: "mem", e, at: e.at }
    const part = (x: Expr): Param => (x.k === "set" && x.op === "=" ? { to: x.to, def: x.v } : { to: target(x) })
    if (e.k === "arr") {
      const last = e.items[e.items.length - 1]
      const rest = last?.k === "spread" ? target(last.e) : undefined
      return { k: "arr", items: (rest ? e.items.slice(0, -1) : e.items).map(part), rest, at: e.at }
    }
    if (e.k === "obj") {
      const last = e.props[e.props.length - 1]
      const rest = last?.v.k === "spread" ? target(last.v.e) : undefined
      return { k: "obj", props: (rest ? e.props.slice(0, -1) : e.props).map((q) => ({ key: q.key as string, ...part(q.v) })), rest, at: e.at }
    }
    throw new ScriptError("Aquí no se puede asignar", e.at)
  }

  // ---------------------------------------------------------------- valores

  function expr(): Expr {
    const start = peek()
    // Función flecha: x => …  o  (a, b) => …
    if (start.k === "id" && toks[p + 1].s === "=>" && toks[p + 1].k === "op") {
      const to = pattern()
      p++
      return arrow([{ to }], undefined, start.at)
    }
    if (is("(") && toks[closing(p) + 1]?.s === "=>") {
      const { params, rest } = parameters()
      need("=>")
      return arrow(params, rest, start.at)
    }
    const c = binary(0)
    if (eat("?")) {
      const a = expr()
      need(":")
      return { k: "cond", c, a, b: expr(), at: start.at }
    }
    const op = peek()
    if (op.k === "op" && ASSIGN.has(op.s)) {
      p++
      return { k: "set", op: op.s, to: target(c), v: expr(), at: op.at }
    }
    return c
  }
  /** Índice del paréntesis que cierra el que hay en `i`. */
  function closing(i: number): number {
    for (let d = 0; i < toks.length; i++) {
      const t = toks[i]
      if (t.k !== "op") continue
      if (t.s === "(" || t.s === "[" || t.s === "{") d++
      else if ((t.s === ")" || t.s === "]" || t.s === "}") && --d === 0) return i
    }
    return toks.length
  }
  function parameters(): { params: Param[]; rest?: Pattern } {
    need("(")
    const params: Param[] = []
    let rest: Pattern | undefined
    while (!is(")")) {
      if (eat("...")) {
        rest = pattern()
        break
      }
      params.push(param())
      if (!is(")")) need(",")
    }
    need(")")
    return { params, rest }
  }
  function arrow(params: Param[], rest: Pattern | undefined, at: number): Expr {
    return { k: "fn", name: "", params, rest, body: is("{") ? block() : expr(), at }
  }
  function func(at: number): Extract<Expr, { k: "fn" }> {
    const id = is("(") ? "" : name("el nombre de la función").s
    const { params, rest } = parameters()
    return { k: "fn", name: id, params, rest, body: block(), at }
  }

  function binary(min: number): Expr {
    let a = unary()
    for (;;) {
      const t = peek(), prec = t.k === "op" || t.s === "in" ? PRECEDENCE[t.s] : undefined
      if (!prec || prec <= min) return a
      p++
      // ** se agrupa por la derecha: 2 ** 3 ** 2 = 2 ** 9
      a = { k: "bin", op: t.s, a, b: binary(t.s === "**" ? prec - 1 : prec), at: t.at }
    }
  }
  function unary(): Expr {
    const t = peek()
    if (t.k === "op" && (t.s === "!" || t.s === "-" || t.s === "+" || t.s === "~")) {
      p++
      const e = unary()
      return is("**") ? { k: "un", op: t.s, e: binary2(e), at: t.at } : { k: "un", op: t.s, e, at: t.at }
    }
    if (t.k === "op" && (t.s === "++" || t.s === "--")) {
      p++
      return { k: "upd", op: t.s, prefix: true, to: target(unary()), at: t.at }
    }
    if (t.k === "id" && t.s === "typeof") {
      p++
      return { k: "un", op: "typeof", e: unary(), at: t.at }
    }
    const e = postfix()
    const u = peek()
    if (u.k === "op" && (u.s === "++" || u.s === "--") && !u.nl) {
      p++
      return { k: "upd", op: u.s, prefix: false, to: target(e), at: u.at }
    }
    return e
  }
  /** -a ** b: en JavaScript es un error; aquí vale lo que en matemáticas, −(a ** b). */
  function binary2(a: Expr): Expr {
    const t = need("**")
    return { k: "bin", op: "**", a, b: binary(11), at: t.at }
  }

  function args(): Expr[] {
    const out: Expr[] = []
    while (!is(")")) {
      const at = peek().at
      out.push(eat("...") ? { k: "spread", e: expr(), at } : expr())
      if (!is(")")) need(",", "entre los argumentos")
    }
    need(")")
    return out
  }
  function postfix(): Expr {
    let e = primary(), chain = false
    const start = e.at
    for (;;) {
      const t = peek()
      if (t.k === "op" && (t.s === "." || t.s === "?.")) {
        p++
        const opt = t.s === "?."
        chain ||= opt
        if (opt && eat("(")) e = { k: "call", f: e, args: args(), opt, at: t.at }
        else if (opt && eat("[")) {
          e = { k: "mem", o: e, key: expr(), opt, at: t.at }
          need("]")
        } else {
          const id = toks[p++]
          if (id.k !== "id") throw new ScriptError(`Después de un punto va el nombre de un campo y llegó "${id.s}"`, id.at)
          e = { k: "mem", o: e, key: id.s, opt, at: id.at }
        }
      } else if (t.k === "op" && t.s === "[" && !t.nl) {
        p++
        e = { k: "mem", o: e, key: expr(), opt: false, at: t.at }
        need("]")
      } else if (t.k === "op" && t.s === "(" && !t.nl) {
        p++
        e = { k: "call", f: e, args: args(), opt: false, at: e.k === "mem" || e.k === "id" ? e.at : t.at }
      } else return chain ? { k: "chain", e, at: start } : e
    }
  }

  function primary(): Expr {
    const t = toks[p++]
    if (t.k === "num" || t.k === "str") return { k: "lit", v: t.v, at: t.at }
    if (t.k === "tpl") {
      const outer = toks, back = p
      const exprs = t.subs!.map((sub) => {
        toks = sub
        p = 0
        const e = expr()
        if (peek().k !== "end") throw new ScriptError(`Sobra "${peek().s}" dentro de \${…}`, peek().at)
        return e
      })
      toks = outer
      p = back
      return { k: "tpl", strs: t.strs!, exprs, at: t.at }
    }
    if (t.k === "op" && t.s === "(") {
      const e = expr()
      need(")")
      return e
    }
    if (t.k === "op" && t.s === "[") {
      const items: Expr[] = []
      while (!is("]")) {
        const at = peek().at
        items.push(eat("...") ? { k: "spread", e: expr(), at } : expr())
        if (!is("]")) need(",", "entre los elementos de la lista")
      }
      need("]")
      return { k: "arr", items, at: t.at }
    }
    if (t.k === "op" && t.s === "{") return object(t.at)
    if (t.k === "op" && t.s === "/") throw new ScriptError("No hay expresiones regulares", t.at, "Usa includes, startsWith o split.")
    if (t.k === "id") {
      if (t.s === "true" || t.s === "false") return { k: "lit", v: t.s === "true", at: t.at }
      if (t.s === "null") return { k: "lit", v: null, at: t.at }
      if (t.s === "undefined") return { k: "lit", v: undefined, at: t.at }
      if (t.s === "function") return func(t.at)
      if (t.s === "new" && is("Array")) return primary() // new Array(n) es Array(n)
      if (KEYWORDS.has(t.s) && t.s !== "of") throw new ScriptError(`"${t.s}" no existe en los guiones`, t.at, MISSING[t.s])
      return { k: "id", name: t.s, at: t.at }
    }
    throw new ScriptError(t.k === "end" ? "El guion se acaba antes de tiempo: falta cerrar algo" : `No se esperaba "${t.s}"`, t.at)
  }
  function object(at: number): Expr {
    const props: { key: string | Expr; v: Expr; at: number }[] = []
    while (!is("}")) {
      const t = toks[p++]
      if (t.k === "op" && t.s === "...") props.push({ key: "...", v: { k: "spread", e: expr(), at: t.at }, at: t.at })
      else {
        let key: string | Expr
        if (t.k === "op" && t.s === "[") {
          key = expr()
          need("]")
        } else if (t.k === "id" || t.k === "str" || t.k === "num") key = t.k === "id" ? t.s : String(t.v)
        else throw new ScriptError(`Se esperaba el nombre de un campo y llegó "${t.s}"`, t.at)
        if (eat(":")) props.push({ key, v: expr(), at: t.at })
        else if (is("(") && t.k === "id") {
          // Función escrita como método: { pata(x) { … } }
          const { params, rest } = parameters()
          props.push({ key, v: { k: "fn", name: t.s, params, rest, body: block(), at: t.at }, at: t.at })
        } else if (t.k === "id") {
          const id: Expr = { k: "id", name: t.s, at: t.at }
          // { a = 1 } solo tiene sentido como destino de una asignación
          props.push({ key, v: eat("=") ? { k: "set", op: "=", to: id, v: expr(), at: t.at } : id, at: t.at })
        } else throw new ScriptError(`Falta ":" después de ${t.s}`, t.at)
      }
      if (!is("}")) need(",", "entre los campos")
    }
    need("}")
    return { k: "obj", props, at }
  }

  // ---------------------------------------------------------------- sentencias

  function block(): Stmt[] {
    const open = need("{"), body: Stmt[] = []
    while (!is("}")) {
      if (peek().k === "end") throw new ScriptError("Falta cerrar esta llave", open.at)
      body.push(statement())
    }
    p++
    return body
  }
  function declaration(): Extract<Stmt, { k: "let" }> {
    const t = toks[p++], decls: { to: Pattern; v?: Expr }[] = []
    do {
      const to = pattern()
      const v = eat("=") ? expr() : undefined
      if (!v && (t.s === "const" || to.k !== "id")) throw new ScriptError("Falta el valor: const nombre = …", to.at)
      decls.push({ to, v })
    } while (eat(","))
    return { k: "let", const: t.s === "const", decls, at: t.at }
  }
  const condition = () => {
    need("(")
    const e = expr()
    need(")")
    return e
  }
  function statement(): Stmt {
    const t = peek(), at = t.at
    if (is("{")) return { k: "block", body: block(), at }
    if (eat(";")) return { k: "block", body: [], at }
    if (t.k === "id")
      switch (t.s) {
        case "let":
        case "const":
        case "var": {
          const d = declaration()
          done()
          return d
        }
        case "function":
          p++
          return { k: "func", fn: func(at), at }
        case "if": {
          p++
          const c = condition(), a = statement()
          return { k: "if", c, a, b: eat("else") ? statement() : undefined, at }
        }
        case "while": {
          p++
          return { k: "while", c: condition(), body: statement(), first: true, at }
        }
        case "do": {
          p++
          const body = statement()
          need("while")
          const c = condition()
          done()
          return { k: "while", c, body, first: false, at }
        }
        case "for":
          p++
          return loop(at)
        case "switch": {
          p++
          const e = condition(), cases: { v?: Expr; body: Stmt[] }[] = []
          need("{")
          while (!eat("}")) {
            const v = eat("default") ? undefined : (need("case"), expr())
            need(":")
            const body: Stmt[] = []
            while (!is("case") && !is("default") && !is("}")) body.push(statement())
            cases.push({ v, body })
          }
          return { k: "switch", e, cases, at }
        }
        case "return": {
          p++
          const e = is(";") || is("}") || peek().k === "end" || peek().nl ? undefined : expr()
          done()
          return { k: "return", e, at }
        }
        case "throw": {
          p++
          const e = expr()
          done()
          return { k: "throw", e, at }
        }
        case "break":
        case "continue":
          p++
          done()
          return { k: t.s, at }
      }
    const e = expr()
    done()
    return { k: "expr", e, at }
  }
  function loop(at: number): Stmt {
    need("(")
    if (is("let") || is("const") || is("var")) {
      const back = p
      const isConst = is("const")
      p++
      const to = pattern()
      if (is("of") || is("in")) {
        const keys = toks[p++].s === "in", e = expr()
        need(")")
        return { k: "each", keys, to, e, body: statement(), at }
      }
      if (isConst) throw new ScriptError("El contador de un for cambia: usa let en vez de const", at)
      p = back
    }
    let init: Stmt | undefined
    if (!is(";")) init = is("let") || is("var") ? declaration() : { k: "expr", e: expr(), at: peek().at }
    need(";", "después del comienzo del for")
    const c = is(";") ? undefined : expr()
    need(";", "después de la condición del for")
    const step: Expr[] = []
    while (!is(")")) {
      step.push(expr())
      if (!is(")")) need(",")
    }
    need(")")
    return { k: "for", init, c, step, body: statement(), at }
  }

  const out: Stmt[] = []
  while (peek().k !== "end") out.push(statement())
  return out
}

/** Línea y columna (desde 1) de una posición, y el texto de esa línea. */
export function locate(src: string, at: number): { line: number; column: number; source: string } {
  const before = src.slice(0, at), line = before.split("\n").length, from = before.lastIndexOf("\n") + 1
  const end = src.indexOf("\n", from)
  return { line, column: at - from + 1, source: src.slice(from, end < 0 ? undefined : end).trim().slice(0, 160) }
}
