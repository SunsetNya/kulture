// Un .blend por dentro. Es la memoria de Blender volcada tal cual, por bloques, y al final un plano (el DNA) que dice cómo se llama cada tipo, qué campos tiene y
// dónde cae cada uno. Con ese plano se lee cualquier versión sin saber nada de ella: los campos se piden por su nombre, y los que falten, faltan.

import { gunzipSync, zstdDecompressSync } from "../core/zip.ts"

type Field = { at: number; type: number; pointer: boolean; many: number; dims: readonly number[] }
type Struct = { name: string; size: number; fields: Map<string, Field> }
/** `group`: el número del bloque al que pertenece (un objeto, una malla…); el suyo, si es uno de esos. */
type Block = { code: string; struct: number; count: number; at: number; long: number; old: bigint; group: number }

/** Un trozo de memoria con su tipo. Lo que se pide y no está da 0, "" o null: cada versión guarda lo suyo. */
export class Thing {
  readonly file: BlendFile
  readonly struct: Struct
  readonly at: number
  /** De quién es: lo que apunta se busca antes entre lo suyo. Al guardar, Blender usa una y otra vez la misma memoria, y la misma dirección es otra cosa en cada malla. */
  readonly group: number
  constructor(file: BlendFile, struct: Struct, at: number, group: number) {
    this.file = file
    this.struct = struct
    this.at = at
    this.group = group
  }
  floats(address: bigint, n: number): Float32Array | null { const b = this.raw(address, 4 * n); return b && new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + 4 * n)) }
  ints(address: bigint, n: number): Int32Array | null { const b = this.raw(address, 4 * n); return b && new Int32Array(b.buffer.slice(b.byteOffset, b.byteOffset + 4 * n)) }
  /** Los bytes que hay en una dirección, sin mirar de qué tipo son. */
  raw(address: bigint, long: number): Buffer | null { return this.file.raw(address, long, this.group) }
  /** Un texto guardado aparte, al que se apunta. */
  told(name: string): string { const a = this.address(name), n = this.file.lengthAt(a, this.group), b = n ? this.raw(a, n) : null, e = b ? b.indexOf(0) : 0; return b ? b.toString("utf8", 0, e < 0 ? n : e) : "" }
  has(name: string): boolean { return this.struct.fields.has(name) }
  /** Los números de un campo: uno, o los de una lista o una matriz. */
  nums(name: string): number[] {
    const f = this.struct.fields.get(name)
    return !f || f.pointer ? [] : Array.from({ length: f.many }, (_, i) => this.file.number(this.at + f.at, f.type, i))
  }
  num(name: string, or = 0): number { return this.nums(name)[0] ?? or }
  text(name: string): string { const f = this.struct.fields.get(name); return f ? this.file.textAt(this.at + f.at, f.many) : "" }
  /** A dónde apunta un campo: su dirección en la memoria de quien lo guardó. */
  address(name: string, i = 0): bigint { const f = this.struct.fields.get(name); return f?.pointer && i < f.many ? this.file.view.getBigUint64(this.at + f.at + 8 * i, true) : 0n }
  /** Lo que hay donde apunta. */
  to(name: string, i = 0): Thing | null { return this.file.thingAt(this.address(name, i), this.group) }
  /** Los números que hay donde apunta, si son de un tipo suelto (una lista de enteros, de decimales…). */
  sub(name: string): Thing | null { const f = this.struct.fields.get(name), s = f && !f.pointer ? this.file.structOf(f.type) : undefined; return s ? new Thing(this.file, s, this.at + f!.at, this.group) : null }
  /** Una lista enlazada (`ListBase`): de la primera a la última. */
  list(name: string): Thing[] {
    const out: Thing[] = [], seen = new Set<number>()
    for (let t = this.sub(name)?.to("first") ?? null; t && !seen.has(t.at) && out.length < 1e6; t = t.to("next") ?? t.sub("id")?.to("next") ?? null) { seen.add(t.at); out.push(t) }
    return out
  }
  /** Las cosas seguidas que hay donde apunta: `count` del mismo tipo. */
  row(name: string, count: number): Thing[] { const first = this.to(name); return first ? Array.from({ length: Math.min(count, 1e6) }, (_, i) => new Thing(this.file, first.struct, first.at + i * first.struct.size, first.group)).filter((t) => t.at + t.struct.size <= this.file.bytes.length) : [] }
  /** Las cosas a las que apunta una lista de direcciones. */
  each(name: string, count: number): Thing[] { const n = Math.min(Math.max(0, count), 1e6), b = n ? this.raw(this.address(name), 8 * n) : null; return b ? Array.from({ length: n }, (_, i) => this.file.thingAt(b.readBigUInt64LE(8 * i), this.group)).filter((t) => t !== null) : [] }
  get type(): string { return this.struct.name }
}

/** Lo que hay en un .blend comprimido: trozos de Zstandard uno detrás de otro y, al final, una tabla con lo que mide cada uno. */
function unpacked(raw: Buffer): Buffer {
  const end = raw.length
  if (raw.readUInt32LE(end - 4) !== 0x8f92eab1) return zstdDecompressSync(raw, { maxOutputLength: 4e9 })
  const n = raw.readUInt32LE(end - 9), step = raw[end - 5] & 0x80 ? 12 : 8, table = end - 9 - n * step, out: Buffer[] = []
  if (table < 8 || n > 1e6) throw new Error("su tabla de trozos está dañada")
  for (let i = 0, at = 0; i < n; i++) { const long = raw.readUInt32LE(table + i * step); out.push(zstdDecompressSync(raw.subarray(at, at + long), { maxOutputLength: 2e9 })); at += long }
  return Buffer.concat(out)
}

export class BlendFile {
  readonly bytes: Buffer
  readonly view: DataView
  readonly version: number
  private readonly blocks: Block[] = []
  /** Los bloques con dueño, por su dirección; y los de cada dueño. */
  private owners: Block[] = []
  private readonly own = new Map<number, Block[]>()
  private readonly structs: Struct[] = []
  private readonly types: string[] = []
  private readonly byType = new Map<number, Struct>()

  constructor(raw: Buffer) {
    const b = raw.length > 16 && raw.readUInt32LE(0) === 0xfd2fb528 ? unpacked(raw) : raw[0] === 0x1f && raw[1] === 0x8b ? gunzipSync(raw, { maxOutputLength: 2e9 }) : raw, head = b.toString("latin1", 0, 17)
    if (!head.startsWith("BLENDER")) throw new Error("no es un archivo de Blender")
    this.bytes = b
    this.view = new DataView(b.buffer, b.byteOffset, b.byteLength)
    // Desde la 5.0, la cabecera dice cuánto mide, y los bloques pueden pasar de 2 GB
    const late = /^BLENDER(\d\d)-(\d\d)v(\d{4})/.exec(head), early = /^BLENDER([-_])([vV])(\d{3})/.exec(head)
    if (!late && (!early || early[1] === "_" || early[2] === "V")) throw new Error("está guardado por un Blender de 32 bits o de otra clase de procesador")
    this.version = late ? Number(late[3]) : Number(early![3])
    let at = late ? Number(late[1]) : 12, dna: Block | null = null
    const wide = !!late, step = wide ? 32 : 24
    while (at + step <= b.length) {
      const code = b.toString("latin1", at, at + 4).replace(/\0+$/, ""), v = this.view
      const block: Block = wide ? { group: -1, code, struct: v.getInt32(at + 4, true), old: v.getBigUint64(at + 8, true), long: Number(v.getBigInt64(at + 16, true)), count: Number(v.getBigInt64(at + 24, true)), at: at + step } : { group: -1, code, long: v.getInt32(at + 4, true), old: v.getBigUint64(at + 8, true), struct: v.getInt32(at + 16, true), count: v.getInt32(at + 20, true), at: at + step }
      if (code === "ENDB") break
      if (block.long < 0 || block.at + block.long > b.length) throw new Error("está cortado o dañado")
      if (code === "DNA1") dna = block
      else this.blocks.push(block)
      at = block.at + block.long
    }
    if (!dna) throw new Error("le falta el plano de sus datos (DNA)")
    this.plan(dna.at, dna.at + dna.long)
    // Detrás de cada cosa con nombre va lo suyo, hasta la siguiente
    const byAddress = (l: Block[]): Block[] => l.sort((x, y) => (x.old < y.old ? -1 : x.old > y.old ? 1 : 0))
    let group = -1
    this.blocks.forEach((x, i) => { if (x.code !== "DATA") group = i; x.group = group; const l = this.own.get(group); if (l) l.push(x); else this.own.set(group, [x]) })
    for (const l of this.own.values()) byAddress(l)
    this.owners = byAddress(this.blocks.filter((x) => x.code !== "DATA"))
  }
  /** Lee el plano. */
  private plan(at: number, end: number): void {
    const { bytes: b, view: v } = this, start = at, tag = (t: string): void => { at = start + Math.ceil((at - start) / 4) * 4; if (b.toString("latin1", at, at + 4) !== t) throw new Error(`el plano de sus datos no se entiende (${t})`); at += 4 }
    const words = (): string[] => { const n = v.getInt32(at, true); at += 4; return Array.from({ length: n }, () => { const e = b.indexOf(0, at); if (e < 0 || e > end) throw new Error("el plano de sus datos está cortado"); const s = b.toString("latin1", at, e); at = e + 1; return s }) }
    tag("SDNA")
    tag("NAME")
    const names = words()
    tag("TYPE")
    this.types.push(...words())
    tag("TLEN")
    const sizes = this.types.map((_, i) => v.getUint16(at + 2 * i, true))
    at += 2 * this.types.length
    tag("STRC")
    const n = v.getInt32(at, true)
    at += 4
    for (let i = 0; i < n; i++) {
      const type = v.getInt16(at, true), count = v.getInt16(at + 2, true), fields = new Map<string, Field>()
      at += 4
      let off = 0
      for (let k = 0; k < count; k++, at += 4) {
        const t = v.getInt16(at, true), raw = names[v.getInt16(at + 2, true)], dims = [...raw.matchAll(/\[(\d+)\]/g)].map((m) => Number(m[1])), many = dims.reduce((a, d) => a * d, 1), pointer = raw.startsWith("*") || raw.startsWith("(*")
        fields.set(raw.replace(/^\(?\*+/, "").replace(/\)?(\(.*\))?(\[\d+\])*$/, ""), { at: off, type: t, pointer, many, dims })
        off += (pointer ? 8 : sizes[t]) * many
      }
      const s: Struct = { name: this.types[type], size: sizes[type], fields }
      this.structs.push(s)
      this.byType.set(type, s)
    }
  }
  structOf(type: number): Struct | undefined { return this.byType.get(type) }
  number(at: number, type: number, i: number): number {
    const v = this.view, t = this.types[type]
    switch (t) {
      case "float": return v.getFloat32(at + 4 * i, true)
      case "double": return v.getFloat64(at + 8 * i, true)
      case "int": return v.getInt32(at + 4 * i, true)
      case "uint": case "uint32_t": return v.getUint32(at + 4 * i, true)
      case "short": return v.getInt16(at + 2 * i, true)
      case "ushort": return v.getUint16(at + 2 * i, true)
      case "char": case "int8_t": return v.getInt8(at + i)
      case "uchar": case "uint8_t": case "bool": return v.getUint8(at + i)
      case "int64_t": return Number(v.getBigInt64(at + 8 * i, true))
      case "uint64_t": return Number(v.getBigUint64(at + 8 * i, true))
      default: return 0
    }
  }
  textAt(at: number, most: number): string { const e = this.bytes.indexOf(0, at); return this.bytes.toString("utf8", at, e < 0 || e > at + most ? at + most : e) }
  /** El bloque que tiene esa dirección, y a cuánto de su principio cae: entre los de su dueño o, si no, entre los que tienen nombre. */
  private find(address: bigint, group: number): { block: Block; off: number } | null {
    if (!address) return null
    for (const list of [this.own.get(group) ?? [], this.owners]) {
      let lo = 0, hi = list.length - 1
      while (lo < hi) { const m = (lo + hi + 1) >> 1; if (list[m].old <= address) lo = m; else hi = m - 1 }
      const block = list[lo]
      if (block && block.old <= address && address - block.old < BigInt(block.long)) return { block, off: Number(address - block.old) }
    }
    return null
  }
  thingAt(address: bigint, group = -1): Thing | null {
    const f = this.find(address, group), s = f && this.structs[f.block.struct]
    // Dentro de una fila de cosas iguales, la que toque
    return f && s && s.size && f.off % s.size === 0 ? new Thing(this, s, f.block.at + f.off, f.block.group) : null
  }
  raw(address: bigint, long: number, group: number): Buffer | null { const f = this.find(address, group); return f && f.off + long <= f.block.long ? this.bytes.subarray(f.block.at + f.off, f.block.at + f.off + long) : null }
  /** Lo que mide el bloque que empieza ahí. */
  lengthAt(address: bigint, group: number): number { const f = this.find(address, group); return f ? f.block.long - f.off : 0 }
  /** Todas las cosas de una clase: "OB" los objetos, "ME" las mallas… */
  all(code: string): Thing[] { return this.blocks.filter((x) => x.code === code && this.structs[x.struct]?.size).map((x) => new Thing(this, this.structs[x.struct], x.at, x.group)) }
}
