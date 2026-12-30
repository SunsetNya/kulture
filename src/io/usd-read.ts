// Una capa de USD, venga en texto (usda) o en binario (usdc), al mismo árbol: piezas (prims) con sus propiedades, sus variantes y lo que piden
// prestado a otras capas. Juntar las capas es cosa de `usd-stage.ts`. Los archivos vienen de fuera: cada sitio y cada tamaño se comprueba.

export type Value = number | string | boolean | null | ArrayLike<number> | string[] | { readonly [k: string]: Value }
export type Samples = { readonly times: ArrayLike<number>; readonly values: readonly Value[] }
/** `value` nulo: tapado adrede. `to`: a lo que apunta una relación, o de donde le llega el valor. Los giros, con la parte real al final. */
export type Prop = { type: string; value?: Value; samples?: Samples; to?: string[]; meta: Record<string, any> }
export type Arc = { readonly asset: string; readonly path: string; readonly offset: number; readonly scale: number }
export type Prim = { readonly name: string; how: "def" | "over" | "class"; type: string; meta: Record<string, any>; refs: Arc[]; loads: Arc[]; inherits: string[]; specializes: string[]; picks: Record<string, string>; props: Map<string, Prop>; kids: Map<string, Prim>; sets: Map<string, Map<string, Prim>> }
export type Layer = { meta: Record<string, any>; under: Arc[]; root: Prim }

export class BadUSD extends Error {}
const prim = (name: string, how: Prim["how"] = "over", type = ""): Prim => ({ name, how, type, meta: {}, refs: [], loads: [], inherits: [], specializes: [], picks: {}, props: new Map(), kids: new Map(), sets: new Map() })
export const isCrate = (b: Buffer): boolean => b.length > 88 && b.toString("latin1", 0, 8) === "PXR-USDC"
export function readLayer(b: Buffer): Layer {
  if (isCrate(b)) return new Crate(b).layer()
  if (!/^\s*#(usda|sdf) /.test(b.toString("latin1", 0, 64))) throw new BadUSD("no es un USD")
  return new Text(b.toString("utf8")).layer()
}

// ------------------------------------------------------------------ texto

const WORD = /[^\s=(){}[\],;"'<>@#]+/y, GAP = /(?:[\s;,]|#[^\n]*)+/y, OPS = new Set(["prepend", "append", "add", "delete", "reorder", "explicit"]), KINDS = new Set(["custom", "uniform", "varying", "config"])
class Text {
  private at = 0
  private readonly s: string
  constructor(s: string) { this.s = s }
  private bad(what: string): never { throw new BadUSD(`línea ${this.s.slice(0, this.at).split("\n").length}: ${what}`) }
  private gap(): void { GAP.lastIndex = this.at; if (GAP.test(this.s)) this.at = GAP.lastIndex }
  /** El siguiente signo, sin pasarlo. */
  private see(): string { this.gap(); return this.s[this.at] ?? "" }
  private take(c: string): boolean { if (this.see() !== c) return false; this.at++; return true }
  private need(c: string): void { if (!this.take(c)) this.bad(`falta «${c}» y hay «${this.s.slice(this.at, this.at + 12)}»`) }
  private word(): string { this.gap(); WORD.lastIndex = this.at; const m = WORD.exec(this.s); if (!m) this.bad(`no se entiende «${this.s.slice(this.at, this.at + 12)}»`); this.at = WORD.lastIndex; return m[0] }
  private upTo(end: string, skip = 0): string { const i = this.s.indexOf(end, this.at + skip); if (i < 0) this.bad(`falta «${end}»`); const t = this.s.slice(this.at + skip, i); this.at = i + end.length; return t }
  private text(): string {
    const q = this.see(), long = q.repeat(3)
    if (this.s.startsWith(long, this.at)) return this.upTo(long, 3)
    let i = this.at + 1
    while (i < this.s.length && this.s[i] !== q) i += this.s[i] === "\\" ? 2 : 1
    const t = this.s.slice(this.at + 1, i)
    this.at = i + 1
    return t.replace(/\\(.)/g, (_, c) => ({ n: "\n", t: "\t" })[c as "n"] ?? c)
  }
  private asset(): string { return this.s.startsWith("@@@", this.at) ? this.upTo("@@@", 3) : this.upTo("@", 1) }
  private path(): string { return this.upTo(">", 1).trim() }
  /** Una lista de números, con paréntesis o sin ellos, en fila. */
  private row(end: number): number[] {
    const s = this.s, out: number[] = []
    let i = this.at
    while (i < end) {
      const c = s.charCodeAt(i)
      if (c <= 32 || c === 44 || c === 40 || c === 41) { i++; continue }
      if (c === 35) { while (i < end && s.charCodeAt(i) !== 10) i++; continue }
      const from = i
      while (i < end) { const d = s.charCodeAt(i); if (d <= 32 || d === 44 || d === 41 || d === 40) break; i++ }
      const w = s.slice(from, i), v = +w
      out.push(v === v ? v : /^-?inf$/.test(w) ? (w[0] === "-" ? -Infinity : Infinity) : NaN)
    }
    this.at = end + 1
    return out
  }
  private value(): Value {
    const c = this.see()
    if (c === '"' || c === "'") return this.text()
    if (c === "@") return this.asset()
    if (c === "<") return this.path()
    if (c === "{") return this.dict()
    if (c === "(") { this.at++; const out: number[] = []; while (!this.take(")")) { const v = this.value(); if (typeof v === "number") out.push(v); else if (Array.isArray(v)) out.push(...(v as unknown as number[])); else this.bad("un paréntesis con algo que no es un número") } return out }
    if (c === "[") {
      this.at++
      const f = this.see()
      if (/[-+.\d(ni]/.test(f)) { const end = this.s.indexOf("]", this.at); if (end < 0) this.bad("una lista sin cerrar"); return this.row(end) }
      const out: Value[] = []
      while (!this.take("]")) out.push(this.value())
      return out as string[]
    }
    const w = this.word(), v = +w
    return v === v ? v : w === "None" ? null : w === "true" || w === "false" ? w === "true" : /^-?inf$/.test(w) ? (w[0] === "-" ? -Infinity : Infinity) : w
  }
  /** `tipo nombre = valor`, `"nombre" = valor` o `<camino>: <camino>`. */
  private dict(): Record<string, Value> {
    const out: Record<string, Value> = {}
    this.need("{")
    while (!this.take("}")) {
      let key = ""
      while (!/[=:]/.test(this.see())) { const c = this.see(); key = c === '"' || c === "'" ? this.text() : c === "<" ? this.path() : c === "[" ? (this.upTo("]"), key) : this.word().replace(/:$/, () => { this.at--; return "" }) }
      this.at++
      out[key] = this.value()
    }
    return out
  }
  private arcs(): Arc[] {
    const one = (): Arc => {
      const asset = this.see() === "@" ? this.asset() : "", path = this.see() === "<" ? this.path() : "", m = this.see() === "(" ? this.meta() : {}
      return { asset, path, offset: +(m.offset ?? 0), scale: +(m.scale ?? 1) || 1 }
    }
    if (this.see() === "[") { this.at++; const out: Arc[] = []; while (!this.take("]")) { if (!/[@<]/.test(this.see())) this.bad("una referencia que no dice a qué"); out.push(one()) } return out }
    if (/[@<]/.test(this.see())) return [one()]
    this.value()
    return []
  }
  private paths(): string[] { const v = this.value(); return Array.isArray(v) ? (v as string[]) : typeof v === "string" ? [v] : [] }
  /** Lo que va entre paréntesis detrás de un nombre. */
  private meta(): Record<string, any> {
    const out: Record<string, any> = {}
    this.need("(")
    while (!this.take(")")) {
      if (/["']/.test(this.see())) { out.doc = this.text(); continue }
      let name = this.word(), op = ""
      if (OPS.has(name) && this.see() !== "=") { op = name; name = this.word() }
      this.need("=")
      const v = /^(references|payload|subLayers)$/.test(name) ? this.arcs() : /^(inherits|specializes)$/.test(name) ? this.paths() : this.value()
      if (op === "delete" || op === "reorder") continue
      out[name] = op && Array.isArray(out[name]) && Array.isArray(v) ? (op === "append" ? [...out[name], ...v] : [...v, ...out[name]]) : v
    }
    return out
  }
  private told(p: Prim): void {
    if (this.see() !== "(") return
    const { references = [], payload = [], inherits = [], specializes = [], variants = {}, ...meta } = this.meta()
    Object.assign(p, { meta, refs: references, loads: payload, inherits, specializes, picks: variants })
  }
  private body(p: Prim, deep: number): void {
    if (deep > 200) this.bad("demasiados niveles")
    this.need("{")
    while (!this.take("}")) this.item(p, deep)
  }
  private item(p: Prim, deep: number): void {
    let w = this.word()
    if (w === "def" || w === "over" || w === "class") {
      const type = /["']/.test(this.see()) ? "" : this.word(), kid = prim(this.text(), w, type)
      this.told(kid)
      p.kids.set(kid.name, kid)
      return this.body(kid, deep + 1)
    }
    if (w === "variantSet") {
      const set = new Map<string, Prim>()
      p.sets.set(this.text(), set)
      this.need("="); this.need("{")
      while (!this.take("}")) { const v = prim(this.text()); this.told(v); set.set(v.name, v); this.body(v, deep + 1) }
      return
    }
    let gone = false
    for (; OPS.has(w) || KINDS.has(w); w = this.word()) if (w === "delete" || w === "reorder") gone = true
    if (gone && this.see() === "=") { this.at++; this.value(); return }
    if (this.s.startsWith("[]", this.at)) { this.at += 2; w += "[]" }
    const full = this.word(), [, name, tail = ""] = /^(.*?)(\.(?:timeSamples|connect|spline))?$/.exec(full)!, had = p.props.get(name), x: Prop = had ?? { type: w, meta: {} }
    if (this.take("=")) {
      const turn = /^quat/.test(w) ? real : (v: Value): Value => v
      if (tail === ".timeSamples") {
        const times: number[] = [], values: Value[] = []
        this.need("{")
        while (!this.take("}")) { times.push(+this.word().replace(/:$/, "")); this.take(":"); values.push(turn(this.value())) }
        x.samples = { times, values }
      } else if (tail === ".spline") this.dict()
      else if (tail === ".connect" || w === "rel") { const to = this.paths(); if (!gone) x.to = [...(x.to ?? []), ...to] }
      else x.value = turn(this.value())
    }
    if (this.see() === "(") Object.assign(x.meta, this.meta())
    if (!gone) p.props.set(name, x)
  }
  layer(): Layer {
    const root = prim("", "def")
    this.at = this.s.indexOf("\n")
    if (this.at < 0) this.at = this.s.length
    const { subLayers = [], ...meta } = this.see() === "(" ? this.meta() : {}
    while (this.see()) this.item(root, 0)
    return { meta, under: subLayers as Arc[], root }
  }
}
/** En el texto la parte real de un giro va la primera. */
function real(v: Value): Value {
  if (!v || typeof v !== "object" || !("length" in v)) return v
  const a = v as ArrayLike<number>, out = new Array<number>(a.length)
  for (let i = 0; i + 3 < a.length; i += 4) { out[i] = a[i + 1]; out[i + 1] = a[i + 2]; out[i + 2] = a[i + 3]; out[i + 3] = a[i] }
  return out
}

// ------------------------------------------------------------------ binario

/** Los tipos que son números seguidos: de qué, y cuántos. */
const PLAIN: { readonly [t: number]: readonly [kind: "b" | "i" | "u" | "I" | "U" | "h" | "f" | "d", n: number] } = {
  1: ["b", 1], 2: ["b", 1], 3: ["i", 1], 4: ["u", 1], 5: ["I", 1], 6: ["U", 1], 7: ["h", 1], 8: ["f", 1], 9: ["d", 1], 13: ["d", 4], 14: ["d", 9], 15: ["d", 16], 16: ["d", 4], 17: ["f", 4], 18: ["h", 4],
  19: ["d", 2], 20: ["f", 2], 21: ["h", 2], 22: ["i", 2], 23: ["d", 3], 24: ["f", 3], 25: ["h", 3], 26: ["i", 3], 27: ["d", 4], 28: ["f", 4], 29: ["h", 4], 30: ["i", 4], 56: ["d", 1],
}
const WIDE = { b: 1, i: 4, u: 4, I: 8, U: 8, h: 2, f: 4, d: 8 }, MOST = 1 << 28
const half = (h: number): number => { const e = (h >> 10) & 31, m = h & 1023, v = e === 0 ? m * 2 ** -24 : e === 31 ? (m ? NaN : Infinity) : (1 + m / 1024) * 2 ** (e - 15); return h & 0x8000 ? -v : v }
type Rep = { type: number; array: boolean; inside: boolean; packed: boolean; at: number; lo: number }

// Un archivo estropeado puede traer cualquier cosa donde tendría que ir una lista de nombres
const word = (v: unknown): string => (typeof v === "string" ? v : ""), names = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x) => typeof x === "string") : [])
const arcs = (v: unknown): Arc[] => (Array.isArray(v) ? v.filter((x) => typeof x?.asset === "string") : []), picked = (v: any): Record<string, string> => (v && typeof v === "object" ? Object.fromEntries(Object.entries(v).filter((x): x is [string, string] => typeof x[1] === "string")) : {})
const sampled = (v: any): v is Samples => !!v && typeof v === "object" && Array.isArray(v.values) && typeof v.times === "object" && v.times !== null && v.times.length === v.values.length

class Crate {
  private at = 0
  private readonly b: Buffer
  private readonly v: number
  private tokens: string[] = []
  private strings: number[] = []
  private paths: string[] = []
  constructor(b: Buffer) { this.b = b; this.v = b[8] * 1e4 + b[9] * 100 + b[10] }
  private room(n: number): number { const at = this.at; if (!(n >= 0) || at < 0 || at + n > this.b.length) throw new BadUSD("un dato se sale del archivo"); this.at = at + n; return at }
  private u8(): number { return this.b[this.room(1)] }
  private u32(): number { return this.b.readUInt32LE(this.room(4)) }
  private i64(): number { return Number(this.b.readBigInt64LE(this.room(8))) }
  private f64(): number { return this.b.readDoubleLE(this.room(8)) }
  /** Cuántos hay de algo. `each`: lo menos que ocupa cada uno; no puede haber más de los que caben en lo que queda de archivo. */
  private count(each = 0): number { const n = this.i64(); if (n < 0 || n > MOST || n * each > this.b.length - this.at) throw new BadUSD("una lista de un tamaño imposible"); return n }
  private spent = 0
  /** Lo que se lleva abierto en total: unos pocos bytes no pueden pedir la memoria entera. */
  private spend(n: number): void { if ((this.spent += n) > 1e9) throw new BadUSD("ocupa demasiado al abrirlo") }
  /** Bytes comprimidos (LZ4, en uno o en varios trozos) hasta `most` ya abiertos. */
  private unpack(size: number, most: number): Buffer {
    const end = this.at + size, chunks = (this.room(size), this.b[end - size]), out = Buffer.alloc(Math.min(most, size * 255 + 64))
    let n = 0
    const open = (i: number, to: number): void => {
      const { b } = this, from = n, more = (v: number): number => { let k = v; if (v === 15) for (let c = 255; c === 255 && i < to; ) k += c = b[i++]; return k }
      while (i < to) {
        const t = b[i++], lit = more(t >> 4)
        if (i + lit > to || n + lit > out.length) throw new BadUSD("un bloque comprimido está mal")
        b.copy(out, n, i, i + lit); n += lit; i += lit
        if (i >= to) break
        const back = b[i] | (b[i + 1] << 8)
        i += 2
        const len = more(t & 15) + 4
        if (!back || n - back < from || n + len > out.length) throw new BadUSD("un bloque comprimido está mal")
        for (let k = 0; k < len; k++, n++) out[n] = out[n - back]
      }
    }
    if (chunks === 0) open(end - size + 1, end)
    else for (let k = 0, i = end - size + 1; k < chunks; k++) { if (i + 4 > end) throw new BadUSD("un bloque comprimido está mal"); const s = this.b.readInt32LE(i); if (s < 0 || i + 4 + s > end) throw new BadUSD("un bloque comprimido está mal"); open(i + 4, i + 4 + s); i += 4 + s }
    return out.subarray(0, n)
  }
  /** Enteros comprimidos: lo que cambia cada uno respecto al anterior, en uno, dos o cuatro bytes (el doble, si son largos). */
  private ints(n: number, long = false): Float64Array {
    const w = long ? 8 : 4, size = this.i64()
    // Cada byte comprimido da como mucho 255, y en uno caben cuatro
    if (n > size * 1020 + 64) throw new BadUSD("una lista de un tamaño imposible")
    this.spend(n * 8)
    const out = new Float64Array(n)
    if (!n) { this.room(size); return out }
    const b = this.unpack(size, w + Math.ceil(n / 4) + n * w), usual = long ? Number(b.readBigInt64LE(0)) : b.readInt32LE(0)
    let i = w + Math.ceil(n / 4), last = 0
    for (let k = 0; k < n; k++) {
      const how = (b[w + (k >> 2)] >> ((k & 3) * 2)) & 3
      let d = usual
      if (how) { const s = long ? 1 << how : 1 << (how - 1); if (i + s > b.length) throw new BadUSD("unos enteros se salen de su bloque"); d = s === 1 ? b.readInt8(i) : s === 2 ? b.readInt16LE(i) : s === 4 ? b.readInt32LE(i) : Number(b.readBigInt64LE(i)); i += s }
      last += d
      out[k] = long ? last : (last |= 0)
    }
    return out
  }
  private rep(): Rep { const at = this.room(8), lo = this.b.readUInt32LE(at), hi = this.b.readUInt32LE(at + 4); return { type: (hi >>> 16) & 255, array: hi >>> 31 === 1, inside: ((hi >>> 30) & 1) === 1, packed: ((hi >>> 29) & 1) === 1, lo, at: lo + (hi & 0xffff) * 2 ** 32 } }
  private row(kind: keyof typeof WIDE, n: number): ArrayLike<number> {
    if (n > MOST) throw new BadUSD("una lista de un tamaño imposible")
    this.spend(n * 8)
    const at = this.room(n * WIDE[kind]), { b } = this, out = kind === "f" || kind === "h" ? new Float32Array(n) : kind === "i" ? new Int32Array(n) : new Float64Array(n)
    for (let i = 0, o = at; i < n; i++, o += WIDE[kind]) out[i] = kind === "f" ? b.readFloatLE(o) : kind === "i" ? b.readInt32LE(o) : kind === "d" ? b.readDoubleLE(o) : kind === "h" ? half(b.readUInt16LE(o)) : kind === "u" ? b.readUInt32LE(o) : kind === "b" ? b[o] : Number(kind === "I" ? b.readBigInt64LE(o) : b.readBigUInt64LE(o))
    return out
  }
  private text(i: number): string { return this.tokens[this.strings[i]] ?? "" }
  private many<T>(one: () => T): T[] { const n = this.count(4), out: T[] = []; this.spend(n * 16); for (let i = 0; i < n; i++) out.push(one()); return out }
  /** Una lista que se dice por partes: lo puesto, lo añadido delante y detrás. Lo que se quita no se tiene en cuenta. */
  private ops<T>(one: () => T): T[] {
    const h = this.u8(), part = (bit: number): T[] => (h & bit ? this.many(one) : []), [own, added, before, after] = [2, 4, 32, 64].map(part)
    part(8); part(16)
    return [...own, ...before, ...added, ...after]
  }
  private arc(load: boolean): Arc {
    const asset = this.text(this.u32()), path = this.paths[this.u32()] ?? "", timed = !load || this.v >= 800, offset = timed ? this.f64() : 0, scale = timed ? this.f64() : 1
    if (!load) this.dict()
    return { asset, path: path === "/" ? "" : path, offset, scale: scale || 1 }
  }
  private dict(): Record<string, Value> {
    const out: Record<string, Value> = {}
    for (let n = this.count(12); n > 0; n--) { const key = this.text(this.u32()), from = this.at, to = this.i64(), next = this.at; this.at = from + to; out[key] = this.value(this.rep()); this.at = next }
    return out
  }
  private deep = 0
  value(r: Rep): Value {
    const back = this.at
    if (++this.deep > 60) throw new BadUSD("demasiados niveles")
    try { return r.inside ? this.inside(r) : ((this.at = r.at), r.array ? this.list(r) : this.single(r)) } finally { this.at = back; this.deep-- }
  }
  private inside({ type, lo }: Rep): Value {
    const p = PLAIN[type], bits = Buffer.alloc(4)
    bits.writeUInt32LE(lo >>> 0)
    if (type === 11) return this.tokens[lo] ?? ""
    if (type === 12) return this.tokens[lo] ?? ""
    if (type === 10) return this.text(lo)
    if (type === 1) return lo !== 0
    if (type === 51 || type === 60) return null
    if (type === 31) return {}
    if (!p) return lo
    const [kind, n] = p
    if (type === 21) return [half(lo & 0xffff), half(lo >>> 16)]
    // Una matriz que solo tiene diagonal, y un vector de números pequeños: un byte cada uno
    if (type >= 13 && type <= 15) { const k = type - 11, out = new Array<number>(n).fill(0); for (let i = 0; i < k; i++) out[i * (k + 1)] = bits.readInt8(i); return out }
    if (n > 1) return Array.from({ length: n }, (_, i) => bits.readInt8(i))
    return kind === "f" || kind === "d" ? bits.readFloatLE(0) : kind === "h" ? half(lo & 0xffff) : kind === "u" || kind === "U" || kind === "b" ? lo : lo | 0
  }
  private list({ type, at, packed }: Rep): Value {
    if (at === 0) return []
    if (this.v < 500) this.u32()
    const n = this.v < 700 ? this.u32() : this.count(), p = PLAIN[type]
    if (n > MOST || (!p && n * 4 > this.b.length - this.at)) throw new BadUSD("una lista de un tamaño imposible")
    if (!p) return type === 11 ? Array.from({ length: n }, () => this.tokens[this.u32()] ?? "") : type === 10 || type === 12 ? Array.from({ length: n }, () => this.text(this.u32())) : []
    const [kind, per] = p
    if (!packed || n < 16) return this.row(kind, n * per)
    if (kind === "i" || kind === "u") { const v = this.ints(n); return kind === "u" ? v.map((x) => x >>> 0) : v }
    if (kind === "I" || kind === "U") return this.ints(n, true)
    const how = this.u8()
    if (how === 0x69) return this.ints(n)
    if (how !== 0x74) throw new BadUSD("unos números van comprimidos de una manera que no se conoce")
    const table = this.row(kind, this.u32()), which = this.ints(n)
    return which.map((i) => table[i >>> 0] ?? 0)
  }
  private single({ type }: Rep): Value {
    const p = PLAIN[type]
    if (p) { const v = this.row(p[0], p[1]); return p[1] === 1 ? (type === 1 ? v[0] !== 0 : v[0]) : Array.from(v) }
    const token = (): string => this.tokens[this.u32()] ?? "", string = (): string => this.text(this.u32()), path = (): string => this.paths[this.u32()] ?? ""
    switch (type) {
      case 10: case 12: return string()
      case 11: return token()
      case 31: return this.dict()
      case 32: return this.ops(token)
      case 33: return this.ops(string)
      case 34: return this.ops(path)
      case 35: return this.ops(() => this.arc(false)) as unknown as Value
      case 36: case 38: return this.ops(() => this.u32())
      case 37: case 39: return this.ops(() => this.i64())
      case 40: return this.many(path)
      case 41: return this.many(token)
      case 45: { const out: Record<string, string> = {}; for (let n = this.count(8); n > 0; n--) { const k = string(); out[k] = string() } return out }
      case 46: {
        // Los instantes y los valores están cada uno donde se dice, contando desde aquí
        const jump = (): void => { const from = this.at; this.at = from + this.i64() }
        jump()
        const times = this.value(this.rep())
        jump()
        const reps = this.many(() => this.rep())
        return { times, values: reps.map((x) => this.value(x)) } as unknown as Value
      }
      case 47: return [this.arc(true)] as unknown as Value
      case 48: return this.row("d", this.count())
      case 49: return this.many(() => [this.f64(), this.f64()]) as unknown as Value
      case 50: return this.many(string)
      case 55: return this.ops(() => this.arc(true)) as unknown as Value
      default: return null
    }
  }
  layer(): Layer {
    const { b } = this, places = new Map<string, number>()
    this.at = 16
    this.at = this.i64()
    for (let n = this.count(32); n > 0; n--) { const at = this.room(32), name = b.toString("latin1", at, at + 16).replace(/\0.*$/s, ""); places.set(name, Number(b.readBigInt64LE(at + 16))) }
    const go = (name: string): void => { const at = places.get(name); if (at === undefined) throw new BadUSD(`le falta la parte ${name}`); this.at = at }, old = this.v < 400
    go("TOKENS")
    { const n = this.count(), size = this.count(), raw = old ? b.subarray(this.room(size), this.at) : this.unpack(this.i64(), size); this.tokens = raw.toString("utf8").split("\0"); this.tokens.length = Math.min(this.tokens.length, n) }
    go("STRINGS")
    this.strings = this.many(() => this.u32())
    go("FIELDS")
    let fields: { name: number; rep: Rep }[]
    if (old) fields = this.many(() => { this.u32(); return { name: this.u32(), rep: this.rep() } })
    else { const n = this.count(), names = this.ints(n)
      this.spend(n * 60)
      const raw = this.unpack(this.i64(), n * 8), reps = new Crate(Buffer.concat([b.subarray(0, 16), raw])); reps.at = 16; fields = Array.from({ length: n }, (_, i) => ({ name: names[i], rep: reps.rep() })) }
    go("FIELDSETS")
    const sets = old ? Float64Array.from(this.many(() => this.u32())) : this.ints(this.count()).map((v) => v >>> 0)
    // ---- caminos: de quién cuelga cada uno
    go("PATHS")
    const total = this.count()
    this.spend(total * 16)
    const above = new Int32Array(total).fill(-1), own: string[] = new Array(total), kind = new Uint8Array(total), seen = new Uint8Array(total)
    const put = (i: number, up: number, token: number, prop: boolean): void => {
      if (!(i >= 0 && i < total) || seen[i]) throw new BadUSD("la lista de caminos está mal")
      seen[i] = 1
      const t = up < 0 ? "" : (this.tokens[token] ?? ""), p = up < 0 ? "" : this.paths[up]
      above[i] = up; own[i] = t; kind[i] = prop ? 1 : t[0] === "{" ? 2 : t[0] === "[" ? 3 : 0
      this.paths[i] = up < 0 ? "/" : prop ? `${p}.${t}` : kind[i] > 1 || p.endsWith("}") ? p + t : p === "/" ? `/${t}` : `${p}/${t}`
    }
    if (old) {
      const stack: [number, number][] = [[this.at, -1]]
      while (stack.length) {
        let [at, up] = stack.pop()!
        this.at = at
        for (;;) {
          // En la primera versión, con cuatro bytes de relleno delante
          if (this.v === 1) this.u32()
          const i = this.u32(), t = this.u32(), bits = this.u8()
          this.room(3)
          put(i, up, t, (bits & 4) !== 0)
          if (bits & 1) { if (bits & 2) stack.push([this.i64(), up]); up = i }
          else if (!(bits & 2)) break
        }
      }
    } else {
      const n = this.count(), I = this.ints(n), T = this.ints(n), J = this.ints(n), stack: [number, number][] = n ? [[0, -1]] : []
      while (stack.length) {
        let [k, up] = stack.pop()!
        for (; k < n; k++) {
          put(I[k] >>> 0, up, Math.abs(T[k]), T[k] < 0)
          const j = J[k]
          // −2, el último de los suyos; −1, tiene hijos y no hermanos; 0, al revés; si no, a cuánto está el hermano
          if (j > 0) stack.push([k + j, up])
          if (j > 0 || j === -1) up = I[k] >>> 0
          else if (j !== 0) break
        }
      }
    }
    // ---- qué hay en cada camino
    go("SPECS")
    const n = this.count(), specs = old ? Array.from({ length: n }, () => { if (this.v === 1) this.u32(); return [this.u32(), this.u32(), this.u32()] }) : (() => { const P = this.ints(n), F = this.ints(n), S = this.ints(n); return Array.from({ length: n }, (_, i) => [P[i] >>> 0, F[i] >>> 0, S[i]]) })()
    const said = (from: number): Record<string, any> => { const out: Record<string, any> = {}; for (let i = from; i < sets.length && sets[i] !== 0xffffffff; i++) { const f = fields[sets[i]]; if (f) out[this.tokens[f.name] ?? ""] = this.value(f.rep) } return out }
    const prims = new Map<number, Prim>(), order = new Map<Prim, string[]>(), top = prim("", "def"), of = (i: number): Prim => {
      const got = prims.get(i)
      if (got) return got
      const up = above[i]
      if (up < 0) { prims.set(i, top); return top }
      const p = of(up), pick = /^\{([^=]*)=(.*)\}$/.exec(own[i])
      let made: Prim
      if (!pick) p.kids.set(own[i], (made = p.kids.get(own[i]) ?? prim(own[i])))
      else { if (!p.sets.has(pick[1])) p.sets.set(pick[1], new Map()); const set = p.sets.get(pick[1])!; made = set.get(pick[2]) ?? prim(pick[2]); if (pick[2]) set.set(pick[2], made) }
      prims.set(i, made)
      return made
    }
    let meta: Record<string, any> = {}, under: Arc[] = []
    for (const [i, f, type] of specs) {
      if (!(i < total) || !seen[i]) throw new BadUSD("la lista de piezas está mal")
      if (type === 7) { const { subLayers = [], subLayerOffsets = [], primChildren, ...more } = said(f); meta = more; under = names(subLayers).map((asset, k) => ({ asset, path: "", offset: +(subLayerOffsets?.[k]?.[0] ?? 0) || 0, scale: +(subLayerOffsets?.[k]?.[1] ?? 1) || 1 })); order.set(of(i), names(primChildren)) }
      else if (type === 6 || type === 10) {
        const p = of(i), { specifier, typeName = "", references = [], payload = [], inheritPaths = [], specializes = [], variantSelection = {}, primChildren, properties: _, ...more } = said(f)
        p.how = type === 10 ? "over" : (["def", "over", "class"] as const)[specifier as number] ?? "over"
        Object.assign(p, { type: word(typeName), refs: arcs(references), loads: arcs(payload), inherits: names(inheritPaths), specializes: names(specializes), picks: picked(variantSelection), meta: more })
        order.set(p, names(primChildren))
      } else if ((type === 1 || type === 8) && kind[i] === 1) {
        const { typeName: named, default: value, timeSamples, connectionPaths, targetPaths, ...more } = said(f), to = names(type === 8 ? targetPaths : connectionPaths), typeName = word(named)
        of(above[i]).props.set(own[i], { type: type === 8 ? "rel" : typeName, meta: more, ...(value !== undefined ? { value } : {}), ...(sampled(timeSamples) ? { samples: timeSamples } : {}), ...(to.length ? { to } : {}) })
      }
    }
    // Los hijos, en el orden que se diga
    for (const [p, first] of order) if (first.length) p.kids = new Map([...first.flatMap((k) => (p.kids.has(k) ? [[k, p.kids.get(k)!] as const] : [])), ...[...p.kids].filter(([k]) => !first.includes(k))])
    return { meta, under, root: top }
  }
}
