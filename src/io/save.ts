// Guardar una imagen acabada, en el formato que diga su terminación: lo que se ve (8 o 16 bits) o la luz entera (reales, y con capas en un EXR). Va por
// franjas, de arriba abajo, para que una imagen enorme no tenga que caber en memoria, y de golpe: hasta que no está entera no aparece con su nombre.

import { closeSync, mkdirSync, openSync, renameSync, rmSync, writeSync } from "node:fs"
import { dirname } from "node:path"
import { KultureError } from "../core/errors.ts"
import { crc32 } from "../core/zip.ts"
import { joined, pressBand } from "../look/press.ts"
import { headHDR, rowsHDR } from "../render/hdr.ts"
import type { Codec, ExrChannel, Attribute } from "./exr.ts"
import type { Packing } from "./tiff.ts"

export const KINDS = ["png", "jpg", "webp", "tif", "exr", "hdr", "bmp", "tga", "dpx", "cin", "sgi"] as const
export type Kind = (typeof KINDS)[number]
export type Spec = { kind: Kind; bits: 8 | 10 | 12 | 16 | 32; /** En un .exr, cómo se comprime, y cuánto pierde si es DWA (45, lo corriente). */ codec: Codec; loss?: number; /** En un .tif. */ packing?: Packing; /** En un .jpg y en un .webp, de 1 a 100; en un .webp, 100 no pierde nada. */ quality: number }
/** Las terminaciones que valen para cada uno. */
const ENDS: Record<string, Kind> = { png: "png", jpg: "jpg", jpeg: "jpg", webp: "webp", bmp: "bmp", tga: "tga", tif: "tif", tiff: "tif", exr: "exr", hdr: "hdr", dpx: "dpx", cin: "cin", sgi: "sgi", rgb: "sgi" }
export const kindOf = (file: string): Kind | null => ENDS[/\.([a-z0-9]+)$/i.exec(file)?.[1].toLowerCase() ?? ""] ?? null
/** ¿Guarda la luz sin curva? Los demás, lo que se ve. */
export const isLight = (s: Spec): boolean => s.bits === 32 || s.kind === "exr" || s.kind === "hdr" || s.kind === "cin"
/** ¿Hace falta lo que se ve en más de 8 bits? */
export const isDeep = (s: Spec): boolean => s.bits > 8 && !isLight(s)
/** ¿Cabe en él la opacidad? */
export const isClear = (s: Spec): boolean => s.kind !== "jpg" && s.kind !== "hdr" && s.kind !== "cin"
/** En qué se guarda una imagen, para decirlo. */
export const KEPT = ".png, .jpg, .webp, .tif, .exr (toda la luz, con capas), .hdr, .dpx, .cin, .bmp, .tga o .sgi"

const DEPTHS: Record<Kind, readonly number[]> = { png: [8, 16], jpg: [8], webp: [8], bmp: [8], tga: [8], tif: [8, 16, 32], exr: [16, 32], hdr: [32], dpx: [10, 8, 12, 16], cin: [10], sgi: [8, 16] }
const CODECS_OUT = ["none", "rle", "zips", "zip", "piz", "pxr24", "dwaa", "dwab"] as const
/** Lo que se pide para guardar, ya entendido. `file`: con su terminación. */
export function specOf(file: string, bits: unknown, compress: unknown): Spec {
  const kind = kindOf(file)
  if (!kind) throw new KultureError("bad_params", `No se sabe guardar en "${/\.[^.\\/]*$/.exec(file)?.[0] ?? file}".`, { path: "file", hint: `Una imagen se guarda en ${KEPT}.`, example: { file: "foto.exr" } })
  const depth = bits ?? DEPTHS[kind][0]
  if (!DEPTHS[kind].includes(depth as number)) throw new KultureError("bad_params", `Un .${kind} no guarda ${JSON.stringify(bits)} bits por color.`, { path: "bits", hint: `En .${kind}: ${DEPTHS[kind].join(", ")}.${DEPTHS[kind].length === 1 && kind !== "hdr" ? " Con más, .png o .tif (16), .dpx (10, 12 y 16) y .exr." : ""}`, example: { file: file.replace(/\.[^.]+$/, ".exr"), bits: 32 } })
  const spec: Spec = { kind, bits: depth as Spec["bits"], codec: "zip", quality: kind === "webp" ? 90 : 92 }
  if (compress === undefined) return spec
  if (kind === "exr") {
    const lossy = typeof compress === "string" ? /^(dwa[ab]):(\d+(?:\.\d+)?)$/.exec(compress) : null
    if (lossy) {
      spec.loss = Number(lossy[2])
      if (spec.loss > 1000) throw new KultureError("bad_params", "Lo que pierde DWA va de 0 (casi nada) a 1000.", { path: "compress", received: compress, hint: "45 es lo corriente, y no se nota; 200 ocupa la mitad y se nota poco.", example: { file: "foto.exr", compress: "dwaa:45" } })
      spec.codec = lossy[1] as Codec
      return spec
    }
    if (!CODECS_OUT.includes(compress as (typeof CODECS_OUT)[number])) throw new KultureError("bad_params", `Compresión desconocida para un EXR: ${JSON.stringify(compress)}.`, { path: "compress", hint: "zip (la de siempre), piz (la que menos ocupa con grano), zips (rápida de leer por líneas), rle, pxr24 (reales de 24 bits), dwaa (pierde un poco y ocupa diez veces menos; dwaa:90, el doble de lo corriente), dwab o none.", example: { file: "foto.exr", compress: "piz" } })
    spec.codec = compress as Codec
  } else if (kind === "jpg") {
    if (typeof compress !== "number" || !(compress >= 1 && compress <= 100)) throw new KultureError("bad_params", "En un .jpg, `compress` es la calidad, de 1 a 100.", { path: "compress", received: compress, hint: "92 si no se dice; desde 90 el color va a tamaño entero.", example: { file: "foto.jpg", compress: 85 } })
    spec.quality = Math.round(compress)
  } else if (kind === "webp") {
    if (typeof compress !== "number" || !(compress >= 1 && compress <= 100)) throw new KultureError("bad_params", "En un .webp, `compress` es la calidad, de 1 a 100.", { path: "compress", received: compress, hint: "90 si no se dice; con 100 no se pierde nada.", example: { file: "foto.webp", compress: 100 } })
    spec.quality = Math.round(compress)
  } else if (kind === "tif") {
    const how = String(compress).toLowerCase().replace(/^zip$/, "deflate")
    if (!["deflate", "lzw", "packbits", "none"].includes(how)) throw new KultureError("bad_params", `Compresión desconocida para un TIFF: ${JSON.stringify(compress)}.`, { path: "compress", hint: "deflate (la de siempre, la que menos ocupa), lzw (la que entienden todos), packbits o none. Ninguna pierde nada.", example: { file: "foto.tif", compress: "lzw" } })
    spec.packing = how as Packing
  } else throw new KultureError("bad_params", `\`compress\` no cambia nada en un .${kind}.`, { path: "compress", hint: "Vale en un .exr (\"zip\", \"piz\"…), en un .tif (\"lzw\"…) y en un .jpg o un .webp (la calidad, de 1 a 100)." })
  return spec
}

/** Una franja: lo que haga falta para el formato. `eight` y `sixteen`, RGBA de pantalla sin premultiplicar; `light`, RGBA lineal y premultiplicada; `layers`, los canales de más de un EXR. */
export type Band = { rows: number; eight?: Uint8Array; sixteen?: Uint16Array; light?: Float32Array; layers?: readonly ExrChannel[] }
export type Shape = { width: number; height: number; /** Lleva opacidad. */ alpha: boolean; /** Los datos XMP de un PNG o un JPEG (los de una foto de 360°). */ xmp?: string; /** Lo que va apuntado en un EXR. */ notes?: Record<string, Attribute>; /** Cómo se llaman los canales de más de un EXR, y cómo se guardan: hay que saberlo antes de empezar. */ layers?: readonly { name: string; as?: "half" | "float" | "uint" }[]; /** Cómo se llama en él la imagen: "ViewLayer.Combined.", si va con otras capas. */ main?: string }

const chunk = (type: string, ...data: Uint8Array[]): Buffer => {
  const body = Buffer.concat([Buffer.from(type, "latin1"), ...data]), out = Buffer.alloc(8 + body.length)
  out.writeUInt32BE(body.length - 4, 0)
  body.copy(out, 4)
  out.writeUInt32BE(crc32(body), 4 + body.length)
  return out
}
/** RGBA a tres canales, si no lleva opacidad; los de 16 bits, con el byte de más peso delante, como los quiere un PNG. */
function packed(px: Uint8Array | Uint16Array, n: number, k: 3 | 4, swap: boolean): Uint8Array {
  if (px instanceof Uint8Array) {
    if (k === 4) return px.subarray(0, n * 4)
    const out = new Uint8Array(n * 3)
    for (let i = 0, a = 0, b = 0; i < n; i++, a += 4, b += 3) (out[b] = px[a]), (out[b + 1] = px[a + 1]), (out[b + 2] = px[a + 2])
    return out
  }
  const out = new Uint16Array(n * k)
  for (let i = 0, a = 0, b = 0; i < n; i++, a += 4) for (let c = 0; c < k; c++) { const v = px[a + c]; out[b++] = swap ? ((v & 255) << 8) | (v >> 8) : v }
  return new Uint8Array(out.buffer)
}

/** Un archivo de imagen abierto. Las franjas, seguidas (`rows` múltiplo de `step`, menos la última); `close` lo termina y `drop` lo deja como si nada. */
/** Cada uno con el suyo: dos imágenes que van al mismo archivo no se pisan, y se queda la última en acabar. */
let opened = 0
export class PictureFile {
  /** De cuántas en cuántas filas hay que darle las franjas. */
  step = 1
  private readonly file: string
  private readonly half: string
  private readonly fd: number
  private readonly spec: Spec
  private readonly shape: Shape
  private at = 0
  private y = 0
  private end: () => void = () => {}
  private take: (b: Band) => void = () => {}
  private open = true
  private constructor(file: string, spec: Spec, shape: Shape) {
    mkdirSync(dirname(file), { recursive: true })
    this.file = file
    this.spec = spec
    this.shape = shape
    this.half = `${file}.${process.pid}-${++opened}.tmp`
    this.fd = openSync(this.half, "w")
  }
  static async open(file: string, spec: Spec, shape: Shape): Promise<PictureFile> {
    const f = new PictureFile(file, spec, shape)
    try {
      await f[spec.kind]()
    } catch (e) {
      f.drop()
      throw e
    }
    return f
  }
  /** Lo que ocupa. */
  get bytes(): number {
    return this.at
  }
  private put = (b: Uint8Array): void => {
    for (let o = 0; o < b.length; ) o += writeSync(this.fd, b, o, b.length - o, this.at + o)
    this.at += b.length
  }
  private patch(at: number, b: Uint8Array): void {
    writeSync(this.fd, b, 0, b.length, at)
  }
  add(b: Band): void {
    this.take(b)
    this.y += b.rows
  }
  close(): number {
    if (this.y !== this.shape.height) throw new KultureError("internal", `A la imagen le faltan filas: ${this.y} de ${this.shape.height}.`)
    this.end()
    closeSync(this.fd)
    this.open = false
    renameSync(this.half, this.file)
    return this.at
  }
  drop(): void {
    if (!this.open) return
    this.open = false
    closeSync(this.fd)
    rmSync(this.half, { force: true })
  }

  private png(): void {
    const { width, height, alpha } = this.shape, { bits } = this.spec, k = alpha ? 4 : 3, bytes = (k * bits) / 8, head = Buffer.alloc(13)
    head.writeUInt32BE(width, 0)
    head.writeUInt32BE(height, 4)
    head[8] = bits
    head[9] = alpha ? 6 : 2
    this.put(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
    this.put(chunk("IHDR", head))
    if (this.shape.xmp) this.put(chunk("iTXt", Buffer.from("XML:com.adobe.xmp\0\0\0\0\0", "latin1"), Buffer.from(this.shape.xmp, "utf8")))
    let sum = 1, last: Uint8Array | null = null, first = true
    const stride = width * bytes
    this.take = ({ rows, eight, sixteen }) => {
      const own = packed(bits === 16 ? sixteen! : eight!, width * rows, k, true), lead = last ? 1 : 0, more = this.y + rows < height
      let data = own
      if (last) (data = new Uint8Array(stride * (rows + 1))).set(last), data.set(own, stride)
      const { parts, sum: s } = pressBand(data, stride, rows, bytes, true, lead, more)
      sum = joined(sum, s, (stride + 1) * rows)
      const tail = Buffer.alloc(4)
      tail.writeUInt32BE(sum)
      this.put(chunk("IDAT", ...(first ? [Uint8Array.of(0x78, 0x01)] : []), ...parts, ...(more ? [] : [tail])))
      first = false
      if (more) last = own.slice(stride * (rows - 1))
    }
    this.end = () => this.put(chunk("IEND"))
  }
  private async jpg(): Promise<void> {
    const { width, height } = this.shape
    if (Math.max(width, height) > 65535) throw new KultureError("unsupported", `Un JPEG no pasa de 65535 puntos de lado, y esta mide ${width} × ${height}.`, { path: "file", hint: "Guárdala en .png, .tif o .exr." })
    const { encodeJPEG } = await import("./jpeg.ts"), all = new Uint8Array(width * height * 3)
    this.take = ({ rows, eight }) => all.set(packed(eight!, width * rows, 3, false), this.y * width * 3)
    this.end = () => {
      const made = encodeJPEG(width, height, all, 3, this.spec.quality), { xmp } = this.shape
      if (!xmp) return this.put(made)
      // Detrás de la marca del principio, como todos
      const data = Buffer.concat([Buffer.from("http://ns.adobe.com/xap/1.0/\0", "latin1"), Buffer.from(xmp, "utf8")]), head = Buffer.from([0xff, 0xe1, (data.length + 2) >> 8, (data.length + 2) & 255])
      for (const part of [made.subarray(0, 2), head, data, made.subarray(2)]) this.put(part)
    }
  }
  private async webp(): Promise<void> {
    const { width, height, alpha } = this.shape, { quality } = this.spec
    if (Math.max(width, height) > 16383) throw new KultureError("unsupported", `Un WebP no pasa de 16383 puntos de lado, y esta mide ${width} × ${height}.`, { path: "file", hint: "Guárdala en .png, .tif o .exr." })
    const k = alpha ? 4 : 3, all = new Uint8Array(width * height * k), [{ encodeWebP }, { encodeLossyWebP }] = await Promise.all([import("./webp-write.ts"), import("./vp8-write.ts")])
    this.take = ({ rows, eight }) => all.set(packed(eight!, width * rows, k, false), this.y * width * k)
    this.end = () => this.put(quality === 100 ? encodeWebP(all, k, width, height) : encodeLossyWebP(all, k, width, height, quality))
  }
  private bmp(): void {
    // Las filas van de abajo arriba; con opacidad hace falta la cabecera larga, que es la que dice dónde está cada color
    const { width, height, alpha } = this.shape, k = alpha ? 4 : 3, stride = Math.ceil((width * k) / 4) * 4, start = 14 + (alpha ? 108 : 40), size = start + stride * height, head = Buffer.alloc(start)
    if (size > 0xffffffff) throw new KultureError("unsupported", "Un BMP no pasa de 4 GB.", { path: "file", hint: "Guárdala en .png, .tif o .exr." })
    head.write("BM", 0, "latin1")
    head.writeUInt32LE(size, 2)
    head.writeUInt32LE(start, 10)
    head.writeUInt32LE(start - 14, 14)
    head.writeInt32LE(width, 18)
    head.writeInt32LE(height, 22)
    head.writeUInt16LE(1, 26)
    head.writeUInt16LE(k * 8, 28)
    head.writeUInt32LE(stride * height, 34)
    head.writeInt32LE(2835, 38)
    head.writeInt32LE(2835, 42)
    if (alpha) {
      head.writeUInt32LE(3, 30)
      ;[0xff0000, 0xff00, 0xff, 0xff000000].forEach((v, i) => head.writeUInt32LE(v, 54 + i * 4))
      head.write("BGRs", 70, "latin1")
    }
    this.put(head)
    const at = this.at
    this.take = ({ rows, eight }) => {
      const out = Buffer.alloc(stride * rows)
      for (let y = 0; y < rows; y++) for (let x = 0, a = y * width * 4, o = (rows - 1 - y) * stride; x < width; x++, a += 4, o += k) { (out[o] = eight![a + 2]), (out[o + 1] = eight![a + 1]), (out[o + 2] = eight![a]); if (alpha) out[o + 3] = eight![a + 3] }
      this.patch(at + (height - this.y - rows) * stride, out)
      this.at += out.length
    }
  }
  private tga(): void {
    const { width, height, alpha } = this.shape, k = alpha ? 4 : 3, head = Buffer.alloc(18)
    if (Math.max(width, height) > 65535) throw new KultureError("unsupported", "Un TGA no pasa de 65535 puntos de lado.", { path: "file", hint: "Guárdala en .png, .tif o .exr." })
    head[2] = 10
    head.writeUInt16LE(width, 12)
    head.writeUInt16LE(height, 14)
    head[16] = k * 8
    head[17] = (alpha ? 8 : 0) | 32
    this.put(head)
    this.take = ({ rows, eight }) => {
      const px = eight!, out = Buffer.alloc(rows * (width * k + Math.ceil(width / 128) + width))
      let o = 0
      const same = (a: number, b: number): boolean => px[a] === px[b] && px[a + 1] === px[b + 1] && px[a + 2] === px[b + 2] && (!alpha || px[a + 3] === px[b + 3]), color = (a: number): void => { (out[o++] = px[a + 2]), (out[o++] = px[a + 1]), (out[o++] = px[a]); if (alpha) out[o++] = px[a + 3] }
      for (let y = 0; y < rows; y++) for (let x = 0, r = y * width * 4; x < width; ) {
        let n = 1
        while (n < 128 && x + n < width && same(r + x * 4, r + (x + n) * 4)) n++
        if (n > 1) { out[o++] = 127 + n; color(r + x * 4); x += n; continue }
        while (n < 128 && x + n < width && !(x + n + 1 < width && same(r + (x + n) * 4, r + (x + n + 1) * 4))) n++
        out[o++] = n - 1
        for (let i = 0; i < n; i++) color(r + (x + i) * 4)
        x += n
      }
      this.put(out.subarray(0, o))
    }
    this.end = () => this.put(Buffer.concat([Buffer.alloc(8), Buffer.from("TRUEVISION-XFILE.\0", "latin1")]))
  }
  private async tif(): Promise<void> {
    const { TiffWriter } = await import("./tiff.ts"), { width, height, alpha } = this.shape, bits = this.spec.bits as 8 | 16 | 32, k = alpha ? 4 : 3, w = new TiffWriter({ width, height, channels: k, bits, ...(this.spec.packing ? { packing: this.spec.packing } : {}), alpha: bits === 32 ? "tied" : "loose", ...(this.shape.notes ? { note: JSON.stringify(this.shape.notes) } : {}) }, this.put)
    this.step = w.lines
    this.take = ({ rows, eight, sixteen, light }) => {
      if (bits === 32) {
        const out = new Float32Array(width * rows * k)
        for (let i = 0, a = 0, b = 0; i < width * rows; i++, a += 4) for (let c = 0; c < k; c++) out[b++] = light![a + c]
        return w.add(out, rows)
      }
      const p = packed(bits === 16 ? sixteen! : eight!, width * rows, k, false)
      w.add(bits === 16 ? new Uint16Array(p.buffer, p.byteOffset, p.length / 2) : p, rows)
    }
    this.end = () => this.patch(0, w.end())
  }
  private async exr(): Promise<void> {
    const { ExrWriter } = await import("./exr.ts"), { width, height, alpha, notes, layers = [], main: under = "" } = this.shape, as = this.spec.bits === 32 ? "float" as const : "half" as const
    const main = (light: Float32Array): ExrChannel[] => ["R", "G", "B", ...(alpha ? ["A"] : [])].map((l, at) => ({ name: `${under}${l}`, data: light, at, step: 4, as })), none = new Float32Array(0)
    const w = new ExrWriter({ width, height, channels: [...main(none), ...layers.map((l) => ({ name: l.name, data: l.as === "uint" ? new Uint32Array(0) : none, as: l.as ?? as }))], ...(notes ? { attributes: notes } : {}) }, this.spec.codec, this.put, this.spec.loss)
    this.step = w.lines
    this.take = ({ rows, light, layers: more = [] }) => w.add([...main(light!), ...more.map((l) => ({ ...l, as: l.as ?? as }))], rows)
    this.end = () => this.patch(w.head.length, w.table())
  }
  private async dpx(): Promise<void> {
    const { headDPX, rowsDPX } = await import("./cine.ts"), { width, height, alpha } = this.shape, bits = this.spec.bits as 8 | 10 | 12 | 16, k = alpha ? 4 : 3
    if (2048 + width * height * k * 2 > 0xffffffff) throw new KultureError("unsupported", "Un DPX no pasa de 4 GB.", { path: "file", hint: "Guárdala en .tif o .exr." })
    this.put(headDPX(width, height, k, bits, "Kulture"))
    this.take = ({ rows, eight, sixteen }) => this.put(rowsDPX(bits === 8 ? eight! : sixteen!, width, rows, k, bits))
  }
  private async cin(): Promise<void> {
    const { headCineon, rowsCineon } = await import("./cine.ts"), { width, height } = this.shape
    if (2048 + width * height * 4 > 0xffffffff) throw new KultureError("unsupported", "Un Cineon no pasa de 4 GB.", { path: "file", hint: "Guárdala en .exr." })
    this.put(headCineon(width, height))
    this.take = ({ rows, light }) => this.put(rowsCineon(light!, width, rows))
  }
  private sgi(): void {
    // Un canal detrás de otro y de abajo arriba: cada fila va a su sitio
    const { width, height, alpha } = this.shape, { bits } = this.spec, k = alpha ? 4 : 3, each = bits / 8, head = Buffer.alloc(512)
    if (Math.max(width, height) > 65535) throw new KultureError("unsupported", "Un SGI no pasa de 65535 puntos de lado.", { path: "file", hint: "Guárdala en .png, .tif o .exr." })
    head.writeUInt16BE(474, 0)
    head[3] = each
    head.writeUInt16BE(3, 4)
    head.writeUInt16BE(width, 6)
    head.writeUInt16BE(height, 8)
    head.writeUInt16BE(k, 10)
    head.writeUInt32BE(bits === 8 ? 255 : 65535, 16)
    this.put(head)
    this.take = ({ rows, eight, sixteen }) => {
      const px = bits === 8 ? eight! : sixteen!
      for (let c = 0; c < k; c++) {
        const out = Buffer.alloc(width * rows * each)
        for (let y = 0; y < rows; y++) for (let x = 0, i = (y * width) * 4 + c, o = (rows - 1 - y) * width * each; x < width; x++, i += 4, o += each) each === 1 ? (out[o] = px[i]) : out.writeUInt16BE(px[i], o)
        this.patch(512 + (c * height + (height - this.y - rows)) * width * each, out)
      }
      this.at += width * rows * k * each
    }
  }
  private hdr(): void {
    const { width, height } = this.shape
    this.put(headHDR(width, height))
    this.take = ({ rows, light }) => this.put(rowsHDR(width, rows, light!, 4))
  }
}

/** Una imagen entera de una vez. Devuelve lo que ocupa. */
export async function savePicture(file: string, spec: Spec, shape: Shape, band: Omit<Band, "rows">): Promise<number> {
  const f = await PictureFile.open(file, spec, shape)
  try {
    f.add({ ...band, rows: shape.height })
    return f.close()
  } catch (e) {
    f.drop()
    throw e
  }
}
