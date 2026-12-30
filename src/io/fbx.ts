// El formato FBX por dentro: un árbol de nodos con nombre, propiedades e hijos. Hay dos escrituras, la binaria (la de casi todos los
// programas) y la de texto. Aquí solo se leen y se escriben los nodos; lo que significan es cosa de fbx-in.ts y fbx-out.ts.

import { opened, squeezed } from "./squeeze.ts"

export type Value = number | bigint | boolean | string | Uint8Array | Float64Array | Float32Array | Int32Array | BigInt64Array | Later
/** Una lista del archivo sin abrir: hay muchas que no hacen falta (los cantos, las tangentes), y las que sí se abren todas a la vez (`openLists`). */
export class Later {
  readonly kind: string
  readonly count: number
  readonly bytes: Uint8Array
  readonly packed: boolean
  got: Float32Array | Float64Array | Int32Array | BigInt64Array | Uint8Array | null = null
  constructor(kind: string, count: number, bytes: Uint8Array, packed: boolean) { this.kind = kind; this.count = count; this.bytes = bytes; this.packed = packed }
  get raw(): number { return this.count * WIDTHS[this.kind] }
  /** Sus números. */
  get list(): NonNullable<Later["got"]> { if (!this.got) openLists([this]); return this.got! }
}
const WIDTHS: Readonly<Record<string, number>> = { f: 4, d: 8, i: 4, l: 8, b: 1 }
export function openLists(lists: Iterable<Later>): void {
  const todo = [...new Set(lists)].filter((l) => !l.got), raw = opened(todo.filter((l) => l.packed).map((l) => ({ bytes: l.bytes, raw: l.raw })))
  let k = 0
  for (const l of todo) {
    // Copia: los números tienen que empezar en múltiplo de su tamaño
    const b = l.packed ? raw[k++] : (Uint8Array.prototype.slice.call(l.bytes, 0, l.raw).buffer as ArrayBuffer)
    if (!b || b.byteLength < l.raw) throw new BadFBX("una lista está a medias")
    l.got = l.kind === "f" ? new Float32Array(b) : l.kind === "d" ? new Float64Array(b) : l.kind === "i" ? new Int32Array(b) : l.kind === "l" ? new BigInt64Array(b) : new Uint8Array(b)
  }
}
export type Node = { readonly name: string; readonly props: Value[]; readonly kids: Node[] }

const MAGIC = "Kaydara FBX Binary  \0"
/** Lo más que se admite de un tirón: un archivo estropeado puede decir que una lista mide cualquier cosa. */
const MOST = 400e6
export class BadFBX extends Error {}

/** Lee un archivo. Los nodos de arriba cuelgan de uno sin nombre. `version`: 7400, 7500… `later`: las listas, sin abrir. */
export function parseFBX(bytes: Buffer, later = false): { root: Node; version: number } {
  if (bytes.toString("latin1", 0, MAGIC.length) === MAGIC) return binary(bytes, later)
  const head = bytes.toString("utf8", 0, 400)
  if (/FBX/i.test(head) || /FBXHeaderExtension/.test(bytes.toString("utf8", 0, 4000))) return text(bytes.toString("utf8"))
  throw new BadFBX("no es un FBX")
}

function binary(b: Buffer, later: boolean): { root: Node; version: number } {
  const version = b.readUInt32LE(23), wide = version >= 7500, head = wide ? 25 : 13
  const long = (o: number): number => Number(b.readBigUInt64LE(o))
  const node = (o: number, depth: number): { node: Node | null; end: number } => {
    if (o + head > b.length || depth > 64) throw new BadFBX("un nodo se sale del archivo")
    const end = wide ? long(o) : b.readUInt32LE(o), count = wide ? long(o + 8) : b.readUInt32LE(o + 4), size = b[o + head - 1]
    if (!end) return { node: null, end: o + head }
    if (end > b.length || end <= o) throw new BadFBX("un nodo se sale del archivo")
    const name = b.toString("utf8", o + head, o + head + size), props: Value[] = [], kids: Node[] = []
    let at = o + head + size
    for (let i = 0; i < count; i++) {
      const kind = String.fromCharCode(b[at++])
      if (kind === "Y") (props.push(b.readInt16LE(at)), (at += 2))
      else if (kind === "C" || kind === "B") (props.push(b[at] !== 0), (at += 1))
      else if (kind === "I") (props.push(b.readInt32LE(at)), (at += 4))
      else if (kind === "F") (props.push(b.readFloatLE(at)), (at += 4))
      else if (kind === "D") (props.push(b.readDoubleLE(at)), (at += 8))
      else if (kind === "L") (props.push(b.readBigInt64LE(at)), (at += 8))
      else if (kind === "S" || kind === "R") {
        const n = b.readUInt32LE(at)
        if (at + 4 + n > b.length) throw new BadFBX("un texto se sale del archivo")
        props.push(kind === "S" ? b.toString("utf8", at + 4, at + 4 + n) : b.subarray(at + 4, at + 4 + n))
        at += 4 + n
      } else if (kind === "f" || kind === "d" || kind === "i" || kind === "l" || kind === "b") {
        const count = b.readUInt32LE(at), length = b.readUInt32LE(at + 8), from = at + 12, packed = b.readUInt32LE(at + 4) !== 0, l = new Later(kind, count, b.subarray(from, from + length), packed)
        if (l.raw > MOST || from + length > b.length) throw new BadFBX("una lista se sale del archivo")
        if (!packed && length < l.raw) throw new BadFBX("una lista está a medias")
        props.push(later ? l : l.list)
        at = from + length
      } else throw new BadFBX(`una propiedad de tipo «${kind}»`)
    }
    while (at < end) {
      const r = node(at, depth + 1)
      at = r.end
      if (!r.node) break
      kids.push(r.node)
    }
    return { node: { name, props, kids }, end }
  }
  const kids: Node[] = []
  for (let at = 27; at + head <= b.length; ) {
    const r = node(at, 0)
    if (!r.node) break
    kids.push(r.node)
    at = r.end
  }
  return { root: { name: "", props: [], kids }, version }
}

/** La de texto: `Nombre: valores { hijos }`, y las listas como `*N { a: 1,2,3 }`. */
function text(s: string): { root: Node; version: number } {
  let at = 0
  const skip = (): void => { for (;;) { while (at < s.length && /[\s,]/.test(s[at])) at++; if (s[at] !== ";") return; while (at < s.length && s[at] !== "\n") at++ } }
  const nodes = (depth: number): Node[] => {
    const out: Node[] = []
    if (depth > 64) throw new BadFBX("demasiados niveles")
    for (;;) {
      skip()
      if (at >= s.length || s[at] === "}") { at++; return out }
      const colon = /[^\s:{}",]+\s*:/y
      colon.lastIndex = at
      const m = colon.exec(s)
      if (!m) throw new BadFBX(`no se entiende «${s.slice(at, at + 20)}»`)
      at = colon.lastIndex
      const props: Value[] = []
      let kids: Node[] = []
      // Los valores van en la misma línea, salvo tras una coma
      for (let comma = true; ; ) {
        while (at < s.length && (s[at] === " " || s[at] === "\t" || s[at] === "\r" || (comma && s[at] === "\n"))) at++
        const c = s[at]
        if (c === ",") { at++; comma = true; continue }
        if (c === undefined || c === "\n" || c === "}" || c === ";") break
        comma = false
        if (c === "{") { at++; kids = nodes(depth + 1); break }
        if (c === '"') { const end = s.indexOf('"', at + 1); if (end < 0) throw new BadFBX("un texto sin cerrar"); props.push(s.slice(at + 1, end).replace(/&quot;/g, '"')); at = end + 1; continue }
        const word = /[^\s,{}]+/y
        word.lastIndex = at
        const w = word.exec(s)![0]
        at = word.lastIndex
        if (w[0] === "*") {
          const open = s.indexOf("{", at), close = s.indexOf("}", open), from = s.indexOf(":", open)
          if (open < 0 || close < 0 || from < 0) throw new BadFBX("una lista a medias")
          props.push(Float64Array.from(s.slice(from + 1, close).split(",").map((x) => x.trim()).filter(Boolean).map(Number)))
          at = close + 1
          break
        }
        const n = Number(w)
        props.push(/^[+-]?\d+$/.test(w) && Math.abs(n) > Number.MAX_SAFE_INTEGER ? BigInt(w) : Number.isFinite(n) ? n : w === "Y" || w === "T" ? true : w === "N" || w === "F" ? false : w)
      }
      // Los antiguos escriben la lista suelta: Vertices: 1,2,3
const numbers = props.length > 24 && props.every((v) => typeof v === "number") ? Float64Array.from(props as number[]) : null
      out.push({ name: m[0].slice(0, -1).trim(), props: numbers ? [numbers] : props, kids })
    }
  }
  const kids = nodes(0), version = Number(kids.find((k) => k.name === "FBXHeaderExtension")?.kids.find((k) => k.name === "FBXVersion")?.props[0] ?? 7000) || 7000
  return { root: { name: "", props: [], kids }, version }
}

/** Un nodo para escribir. */
export const n = (name: string, props: Value[] = [], kids: Node[] = []): Node => ({ name, props, kids })
/** Un entero de 32 bits: los demás números sueltos van con decimales. */
export class Int { readonly v: number; constructor(v: number) { this.v = v } }

/** Estos, aunque lleven valores y no tengan hijos, acaban en un hueco vacío: sin él, la biblioteca de Autodesk da el archivo por estropeado. */
const HOLLOW = new Set(["AnimationStack", "AnimationLayer"])
/** Un nodo ya en bytes, con lo que mide todo él. */
type Laid = { name: Buffer; props: Uint8Array[]; count: number; listed: number; kids: Laid[]; hollow: boolean; size: number }

/** Escribe un FBX binario 7.4, que lo abren todos. Los enteros sueltos se marcan con `Int`; los identificadores, con BigInt. */
export function writeFBX(top: readonly Node[]): Buffer {
  // Las listas largas, comprimidas todas de una vez: así se reparten entre los hilos
  const lists = new Set<ArrayBufferView>(), gather = (x: Node): void => { for (const v of x.props) if (ArrayBuffer.isView(v) && !(v instanceof Uint8Array) && v.byteLength > 128) lists.add(v); x.kids.forEach(gather) }
  top.forEach(gather)
  const all = [...lists], tight = new Map(squeezed(all).map((b, i) => [all[i], b])), one = (kind: string, bytes: number, fill: (b: Buffer) => void): Buffer => { const b = Buffer.allocUnsafe(1 + bytes); b[0] = kind.charCodeAt(0); fill(b); return b }
  const prop = (v: Value | Int, out: Uint8Array[]): void => {
    if (v instanceof Int) return void out.push(one("I", 4, (b) => b.writeInt32LE(v.v, 1)))
    if (typeof v === "number") return void out.push(one("D", 8, (b) => b.writeDoubleLE(v, 1)))
    if (typeof v === "bigint") return void out.push(one("L", 8, (b) => b.writeBigInt64LE(v, 1)))
    if (typeof v === "boolean") return void out.push(one("C", 1, (b) => (b[1] = v ? 1 : 0)))
    if (typeof v === "string" || v instanceof Uint8Array) {
      const t = typeof v === "string" ? Buffer.from(v, "utf8") : v
      return void out.push(one(typeof v === "string" ? "S" : "R", 4, (b) => b.writeUInt32LE(t.length, 1)), t)
    }
    if (v instanceof Later) return prop(v.list, out)
    const kind = v instanceof Float64Array ? "d" : v instanceof Float32Array ? "f" : v instanceof Int32Array ? "i" : "l", raw = new Uint8Array(v.buffer, v.byteOffset, v.byteLength), small = tight.get(v) ?? raw
    out.push(one(kind, 12, (b) => { b.writeUInt32LE(v.length, 1); b.writeUInt32LE(small === raw ? 0 : 1, 5); b.writeUInt32LE(small.length, 9) }), small)
  }
  // Primero, lo que mide cada nodo; después, dónde acaba, que es lo que lleva escrito delante
  const lay = (x: Node, last: boolean): Laid => {
    const name = Buffer.from(x.name, "utf8"), props: Uint8Array[] = []
    for (const v of x.props) prop(v as Value | Int, props)
    const listed = props.reduce((s, b) => s + b.length, 0), kids = x.kids.map((k, i) => lay(k, i === x.kids.length - 1)), hollow = kids.length > 0 || (!x.props.length && !last) || HOLLOW.has(x.name)
    return { name, props, count: x.props.length, listed, kids, hollow, size: 13 + name.length + listed + kids.reduce((s, k) => s + k.size, 0) + (hollow ? 13 : 0) }
  }
  const parts: Uint8Array[] = [], put = (x: Laid, at: number): number => {
    const h = Buffer.allocUnsafe(13), end = at + x.size
    if (end > 0xffffffff) throw new BadFBX("pasa de 4 GB, que es lo que cabe en un FBX de este tipo")
    h.writeUInt32LE(end, 0)
    h.writeUInt32LE(x.count, 4)
    h.writeUInt32LE(x.listed, 8)
    h[12] = x.name.length
    parts.push(h, x.name, ...x.props)
    let from = at + 13 + x.name.length + x.listed
    for (const k of x.kids) from = put(k, from)
    if (x.hollow) parts.push(Buffer.alloc(13))
    return end
  }
  const head = Buffer.alloc(27)
  head.write(MAGIC, 0, "latin1")
  head[21] = 0x1a
  head.writeUInt32LE(7400, 23)
  parts.push(head)
  let size = 27
  for (const x of top) size = put(lay(x, false), size)
  // El pie: un hueco vacío, una marca fija, relleno hasta 16, la versión y otra marca
  const tail = Buffer.alloc(4)
  tail.writeUInt32LE(7400, 0)
  parts.push(Buffer.alloc(13), Buffer.from([0xfa, 0xbc, 0xab, 0x09, 0xd0, 0xc8, 0xd4, 0x66, 0xb1, 0x76, 0xfb, 0x83, 0x1c, 0xf7, 0x26, 0x7e]), Buffer.alloc(4))
  size += 33
  parts.push(Buffer.alloc((16 - (size % 16)) % 16 || 16), tail, Buffer.alloc(120), Buffer.from([0xf8, 0x5a, 0x8c, 0x6a, 0xde, 0xf5, 0xd9, 0x7e, 0xec, 0xe9, 0x0c, 0xe3, 0x75, 0x8f, 0x29, 0x0b]))
  return Buffer.concat(parts)
}
