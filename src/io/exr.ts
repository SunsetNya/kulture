// OpenEXR: imágenes con toda la luz, y con las capas que hagan falta. Escribe por líneas, en mitades (16 bits) o reales, con las compresiones sin pérdida y
// PXR24; lee también las de cuadros (tiles), las de varias partes y B44. Los bloques se reparten entre los hilos del corro.

import { KultureError } from "../core/errors.ts"
import { still, room, scratch, share } from "../side/pool.ts"
import { CODECS, type Codec, FLOAT, HALF, type Plane, UINT, openBlocks, LOSS, pressBlocks } from "./exr-codec.ts"

export type { Codec } from "./exr-codec.ts"
export { CODECS } from "./exr-codec.ts"

/** Un canal que se escribe. Los números pueden ir salteados en una lista: el primero en `at` y los demás cada `step`. */
export type ExrChannel = { name: string; data: Float32Array | Float16Array | Uint32Array; at?: number; step?: number; as?: "half" | "float" | "uint"; /** Por cuánto se multiplican los reales al escribirlos. */ times?: number }
export type Attribute = string | number | readonly number[]
export type ExrFile = { width: number; height: number; channels: readonly ExrChannel[]; attributes?: Record<string, Attribute> }

const LEVEL = 4
const typeOf = (c: ExrChannel): 0 | 1 | 2 => (c.as === "uint" || c.data instanceof Uint32Array ? UINT : c.as === "float" ? FLOAT : HALF)

class Head {
  private parts: Buffer[] = []
  length = 0
  raw(b: Uint8Array): this {
    this.parts.push(Buffer.from(b.buffer, b.byteOffset, b.byteLength))
    this.length += b.byteLength
    return this
  }
  text(s: string): this {
    return this.raw(Buffer.from(`${s}\0`, "utf8"))
  }
  int(...v: number[]): this {
    const b = Buffer.alloc(v.length * 4)
    v.forEach((x, i) => b.writeInt32LE(x | 0, i * 4))
    return this.raw(b)
  }
  real(...v: number[]): this {
    const b = Buffer.alloc(v.length * 4)
    v.forEach((x, i) => b.writeFloatLE(x, i * 4))
    return this.raw(b)
  }
  attribute(name: string, type: string, fill: (h: Head) => void): this {
    const h = new Head()
    fill(h)
    return this.text(name).text(type).int(h.length).raw(h.all())
  }
  all(): Buffer {
    return Buffer.concat(this.parts)
  }
}

/** Lo que va delante de los datos, y cuántos bytes mide la tabla que dice dónde está cada bloque. */
function headOf({ width, height, attributes = {} }: ExrFile, sorted: readonly ExrChannel[], codec: Codec): Buffer {
  const h = new Head(), long = sorted.some((c) => c.name.length > 31) || Object.keys(attributes).some((k) => k.length > 31)
  h.int(20000630, 2 | (long ? 0x400 : 0))
  h.attribute("channels", "chlist", (a) => {
    for (const c of sorted) a.text(c.name).int(typeOf(c), 0, 1, 1)
    a.raw(Buffer.alloc(1))
  })
  h.attribute("compression", "compression", (a) => a.raw(Buffer.from([CODECS[codec][0]])))
  for (const k of ["dataWindow", "displayWindow"]) h.attribute(k, "box2i", (a) => a.int(0, 0, width - 1, height - 1))
  h.attribute("lineOrder", "lineOrder", (a) => a.raw(Buffer.alloc(1)))
  h.attribute("pixelAspectRatio", "float", (a) => a.real(1))
  h.attribute("screenWindowCenter", "v2f", (a) => a.real(0, 0))
  h.attribute("screenWindowWidth", "float", (a) => a.real(1))
  for (const [k, v] of Object.entries(attributes)) {
    if (typeof v === "string") h.attribute(k, "string", (a) => a.raw(Buffer.from(v, "utf8")))
    else if (typeof v === "number") h.attribute(k, Number.isInteger(v) && Math.abs(v) < 2 ** 31 ? "int" : "float", (a) => (Number.isInteger(v) && Math.abs(v) < 2 ** 31 ? a.int(v) : a.real(v)))
    else if (v.length === 16) h.attribute(k, "m44f", (a) => a.real(...v))
    else if (v.length === 8) h.attribute(k, "chromaticities", (a) => a.real(...v))
    else h.attribute(k, v.length === 2 ? "v2f" : "v3f", (a) => a.real(...v))
  }
  return h.raw(Buffer.alloc(1)).all()
}

/** Los canales en el orden del archivo, por nombre, y dónde está cada número. */
const planesOf = (sorted: readonly ExrChannel[], from = 0): Plane[] => sorted.map((c) => ({ data: c.data, at: (c.at ?? 0) + from * (c.step ?? 1), step: c.step ?? 1, type: typeOf(c), times: c.times ?? 1, name: c.name }))
const inOrder = (list: readonly ExrChannel[]): ExrChannel[] => [...list].sort((a, b) => (a.name < b.name ? -1 : 1))

function pressAll(planes: Plane[], width: number, height: number, codec: Codec, loss = LOSS): Buffer[] {
  return scratch(() => {
    const lines = CODECS[codec][1], n = Math.ceil(height / lines), size = planes.reduce((s, p) => s + width * (p.type === HALF ? 2 : 4), 0) * lines, cap = size + 64
    const out = room(Uint8Array, n * cap, false), sizes = room(Uint32Array, n, false)
    share("pressBlocks", pressBlocks, { planes, width, height, lines, codec, level: LEVEL, loss, out, cap, sizes }, n, 1)
    return Array.from({ length: n }, (_, k) => Buffer.from(out.subarray(k * cap, k * cap + sizes[k])))
  })
}
/** Un encargo entero de golpe no pasa de tantos bytes: los hilos trabajan sobre memoria compartida. */
const BITE = 256e6

export function checkChannels(channels: readonly ExrChannel[]): void {
  const names = new Set(channels.map((c) => c.name))
  if (!channels.length || names.size < channels.length) throw new KultureError("internal", "Un EXR necesita canales, y cada uno con su nombre.")
}
/** Un EXR que se escribe por franjas, de arriba abajo, para imágenes que no caben enteras en memoria. */
export class ExrWriter {
  readonly head: Buffer
  readonly lines: number
  private readonly offsets: number[] = []
  private readonly codec: Codec
  private readonly loss: number
  private readonly width: number
  private readonly height: number
  private at: number
  private y = 0
  private readonly put: (b: Buffer) => void
  /** `put`: se llama con cada trozo, seguidos. Al acabar hay que poner la tabla (`table`) detrás de la cabecera. */
  constructor(file: ExrFile, codec: Codec, put: (b: Buffer) => void, /** Cuánto pierde DWA. */ loss = LOSS) {
    checkChannels(file.channels)
    this.codec = codec
    this.loss = loss
    this.width = file.width
    this.height = file.height
    this.lines = CODECS[codec][1]
    this.head = headOf(file, inOrder(file.channels), codec)
    this.put = put
    this.at = this.head.length + Math.ceil(file.height / this.lines) * 8
    put(this.head)
    put(Buffer.alloc(Math.ceil(file.height / this.lines) * 8))
  }
  /** Las líneas siguientes: `rows` filas, que empiezan en la `from` de las listas. Bloques enteros, menos al final. */
  add(channels: readonly ExrChannel[], rows: number, from = 0): void {
    const { width, height, codec, lines } = this, sorted = inOrder(channels), line = sorted.reduce((s, c) => s + width * (typeOf(c) === HALF ? 2 : 4), 0), most = Math.max(1, Math.floor(BITE / line / lines)) * lines
    if (rows % lines && this.y + rows !== height) throw new KultureError("internal", "Las franjas de un EXR van por bloques enteros.")
    for (let y = 0; y < rows; y += most) {
      const n = Math.min(most, rows - y)
      for (const [k, b] of pressAll(planesOf(sorted, (from + y) * width), width, n, codec, this.loss).entries()) {
        const head = Buffer.alloc(8)
        head.writeInt32LE(this.y + y + k * lines, 0)
        head.writeInt32LE(b.length, 4)
        this.offsets.push(this.at)
        this.put(head)
        this.put(b)
        this.at += 8 + b.length
      }
    }
    this.y += rows
  }
  /** Dónde está cada bloque: va en el archivo justo detrás de la cabecera. */
  table(): Buffer {
    const t = Buffer.alloc(this.offsets.length * 8)
    this.offsets.forEach((o, i) => t.writeBigUInt64LE(BigInt(o), i * 8))
    return t
  }
}
export function writeEXR(file: ExrFile, codec: Codec = "zip"): Buffer {
  const parts: Buffer[] = [], w = new ExrWriter(file, codec, (b) => parts.push(b))
  w.add(file.channels, file.height)
  parts[1] = w.table()
  return Buffer.concat(parts)
}

// ------------------------------------------------------------------ leer

export type ExrRead = { width: number; height: number; channels: { name: string; as: "half" | "float" | "uint"; data: Float32Array | Uint32Array }[]; attributes: Record<string, Attribute> }
const NAMES = Object.fromEntries(Object.entries(CODECS).map(([k, [n]]) => [n, k])) as Record<number, Codec>
const MOST = 1 << 29
const bad = (file: string, why: string, hint = "Se leen los EXR de líneas o de cuadros, de una o varias partes, sin comprimir o con RLE, ZIP, PIZ, PXR24, B44, DWAA o DWAB."): never => {
  throw new KultureError("bad_image", `No se puede leer "${file}": ${why}.`, { hint })
}
type Part = { channels: { name: string; type: 0 | 1 | 2; linear: boolean; sx: number; sy: number }[]; attributes: Record<string, Attribute>; codec: Codec; window: number[]; display: number[]; tiles: [number, number] | null; count: number; deep: boolean }

export const isEXR = (b: Uint8Array): boolean => b.length > 8 && b[0] === 0x76 && b[1] === 0x2f && b[2] === 0x31 && b[3] === 0x01

function headers(b: Buffer, file: string): { parts: Part[]; at: number; multi: boolean } {
  const flags = b.readInt32LE(4), multi = !!(flags & 0x1000), parts: Part[] = []
  if ((flags & 255) !== 2) bad(file, `es de la versión ${flags & 255} del formato`)
  let at = 8
  const text = (): string => {
    const end = b.indexOf(0, at)
    if (end < 0 || end - at > 255) return bad(file, "está dañado")
    const s = b.toString("utf8", at, end)
    at = end + 1
    return s
  }
  for (;;) {
    if (multi && b[at] === 0 && parts.length) {
      at++
      break
    }
    const p: Part = { channels: [], attributes: {}, codec: "none", window: [], display: [], tiles: null, count: 0, deep: false }
    for (let name = text(); name; name = text()) {
      const type = text(), size = b.readInt32LE(at), from = at + 4, end = from + size
      if (size < 0 || end > b.length) return bad(file, "está cortado")
      if (name === "channels") {
        at = from
        for (let c = text(); c; c = text()) {
          const t = b.readInt32LE(at)
          if (t < 0 || t > 2) bad(file, "está dañado")
          p.channels.push({ name: c, type: t as 0 | 1 | 2, linear: !!b[at + 4], sx: b.readInt32LE(at + 8), sy: b.readInt32LE(at + 12) })
          at += 16
          if (at > end) bad(file, "está dañado")
        }
      } else if (name === "compression") p.codec = NAMES[b[from]] ?? bad(file, `usa una compresión que aquí no se conoce (la ${b[from]})`)
      else if (name === "dataWindow" || name === "displayWindow") p[name === "dataWindow" ? "window" : "display"] = [0, 4, 8, 12].map((k) => b.readInt32LE(from + k))
      else if (name === "tiles") p.tiles = [b.readUInt32LE(from), b.readUInt32LE(from + 4)]
      else if (name === "chunkCount") p.count = b.readInt32LE(from)
      else if (name === "type" && /deep/.test(b.toString("latin1", from, end))) p.deep = true
      if (type === "string") p.attributes[name] = b.toString("utf8", from, end)
      else if (type === "int") p.attributes[name] = b.readInt32LE(from)
      else if (type === "float") p.attributes[name] = b.readFloatLE(from)
      else if (/^(v2f|v3f|m44f|m33f|chromaticities)$/.test(type)) p.attributes[name] = Array.from({ length: size >> 2 }, (_, k) => b.readFloatLE(from + k * 4))
      at = end
    }
    if (p.window.length < 4 || !p.channels.length) return bad(file, "le falta la cabecera")
    parts.push(p)
    if (!multi) break
  }
  if ((flags & 0x200 && !parts[0].tiles) || flags & 0x800 || parts.some((p) => p.deep)) bad(file, "guarda varios puntos por píxel (deep)")
  if (!(flags & 0x200) && !multi) parts[0].tiles = null
  return { parts, at, multi }
}

/** Los nombres de los canales de un EXR, sin leer la imagen. */
export const exrChannels = (bytes: Uint8Array, file = "imagen.exr"): string[] => headers(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength), file).parts.flatMap((p, _, all) => p.channels.map((c) => named(p, c.name, all.length)))
const named = (p: Part, channel: string, parts: number): string => (parts > 1 && typeof p.attributes.name === "string" && !channel.startsWith(`${p.attributes.name}.`) ? `${p.attributes.name}.${channel}` : channel)

/** Lee un EXR. `want`: qué canales; los demás ni se guardan. El tamaño es el de la imagen entera: lo que quede fuera de lo guardado, a cero. */
export function readEXR(bytes: Uint8Array, file = "imagen.exr", want: (name: string) => boolean = () => true): ExrRead {
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength), { parts, at, multi } = headers(b, file), out: ExrRead = { width: 0, height: 0, channels: [], attributes: parts[0].attributes }
  const [dx0, dy0, dx1, dy1] = parts[0].display.length ? parts[0].display : parts[0].window
  out.width = dx1 - dx0 + 1
  out.height = dy1 - dy0 + 1
  if (!(out.width > 0 && out.height > 0 && out.width * out.height <= MOST)) bad(file, `mide ${out.width} × ${out.height}`)
  let table = at
  for (const [number, p] of parts.entries()) {
    const [x0, y0, x1, y1] = p.window, width = x1 - x0 + 1, height = y1 - y0 + 1, lines = CODECS[p.codec][1]
    if (!(width > 0 && height > 0 && width * height <= MOST)) bad(file, `mide ${width} × ${height}`)
    const across = p.tiles ? Math.ceil(width / p.tiles[0]) : 1, down = p.tiles ? Math.ceil(height / p.tiles[1]) : Math.ceil(height / lines), n = across * down
    if (table + n * 8 > b.length) bad(file, "está cortado")
    const chosen = p.channels.map((c) => want(named(p, c.name, parts.length)))
    if (chosen.includes(true)) {
      if (p.channels.some((c) => c.sx !== 1 || c.sy !== 1)) bad(file, "trae canales a menos tamaño que los demás")
      const blocks = new Float64Array(n * 6)
      for (let k = 0; k < n; k++) {
        let o = Number(b.readBigUInt64LE(table + k * 8))
        if (multi) o += 4
        if (!(o > 0) || o + (p.tiles ? 20 : 8) > b.length) bad(file, "está cortado")
        if (p.tiles) {
          const tx = b.readInt32LE(o), ty = b.readInt32LE(o + 4), size = b.readInt32LE(o + 16), x = tx * p.tiles[0], y = ty * p.tiles[1]
          if (tx < 0 || ty < 0 || x >= width || y >= height || size < 0 || o + 20 + size > b.length) bad(file, "está dañado")
          blocks.set([o + 20, size, x, y, Math.min(p.tiles[0], width - x), Math.min(p.tiles[1], height - y)], k * 6)
        } else {
          const y = b.readInt32LE(o) - y0, size = b.readInt32LE(o + 4)
          if (y < 0 || y >= height || size < 0 || o + 8 + size > b.length) bad(file, "está cortado")
          blocks.set([o + 8, size, 0, y, width, Math.min(lines, height - y)], k * 6)
        }
      }
      const whole = x0 === dx0 && y0 === dy0 && width === out.width && height === out.height
      scratch(() => {
        const into = p.channels.map((c, i) => (chosen[i] ? (c.type === UINT ? room(Uint32Array, width * height) : room(Float32Array, width * height)) : null)), failed = room(Int32Array, 1)
        share("openBlocks", openBlocks, { bytes: still(new Uint8Array(b.buffer, b.byteOffset, b.byteLength)), blocks, codec: p.codec, types: p.channels.map((c) => c.type), linear: p.channels.map((c) => c.linear), names: p.channels.map((c) => c.name), width, want: into, failed }, n, 1)
        if (failed[0]) bad(file, "está dañado")
        for (const [i, c] of p.channels.entries()) {
          const got = into[i]
          if (!got) continue
          const data = c.type === UINT ? new Uint32Array(out.width * out.height) : new Float32Array(out.width * out.height)
          if (whole) data.set(got)
          else for (let y = 0; y < height; y++) {
            const to = y + y0 - dy0, from = Math.max(0, dx0 - x0), end = Math.min(width, dx1 - x0 + 1)
            if (to >= 0 && to < out.height && end > from) data.set(got.subarray(y * width + from, y * width + end), to * out.width + from + x0 - dx0)
          }
          out.channels.push({ name: named(p, c.name, parts.length), as: c.type === HALF ? "half" : c.type === FLOAT ? "float" : "uint", data })
        }
      })
    }
    // Con varias partes, o niveles más pequeños detrás, la tabla lo dice
    table += (multi && p.count ? p.count : n) * 8
    void number
  }
  if (!out.channels.length) bad(file, "no trae lo que se le pide")
  return out
}
