// Lo que no cabe en memoria de una capa enorme, en el disco mientras se hacen las demás: se escribe por franjas según sale y se lee igual al juntarlas.
// El archivo se borra solo en cuanto se cierra, también si el programa se cae.

import { closeSync, constants, mkdirSync, openSync, readSync, rmSync, writeSync } from "node:fs"
import { dirname } from "node:path"
import type { ExrChannel } from "../io/exr.ts"
import type { Band } from "../io/save.ts"

/** En Windows, un archivo que se va al cerrarlo (`_O_TEMPORARY`). */
const TEMPORARY = 0x40
type Kind = "eight" | "sixteen" | "light" | "half" | "float" | "uint"
const BYTES: Record<Kind, number> = { eight: 4, sixteen: 8, light: 16, half: 2, float: 4, uint: 4 }
const make = (kind: Kind, n: number): ExrChannel["data"] | Uint8Array | Uint16Array => {
  switch (kind) {
    case "eight": return new Uint8Array(n * 4)
    case "sixteen": return new Uint16Array(n * 4)
    case "light": return new Float32Array(n * 4)
    case "half": return new Float16Array(n)
    case "float": return new Float32Array(n)
    case "uint": return new Uint32Array(n)
  }
}

export class Spool {
  private readonly fd: number
  private readonly file: string
  private readonly width: number
  private readonly sheets: { kind: Kind; at: number }[] = []
  private readonly more: readonly { name: string; as?: "half" | "float" | "uint" }[]
  private open = true
  /** `more`: los canales de más. */
  constructor(file: string, width: number, height: number, what: { sixteen: boolean; light: boolean; more?: readonly { name: string; as?: "half" | "float" | "uint" }[] }) {
    mkdirSync(dirname(file), { recursive: true })
    this.file = file
    this.width = width
    this.more = what.more ?? []
    this.fd = openSync(file, process.platform === "win32" ? constants.O_RDWR | constants.O_CREAT | constants.O_TRUNC | TEMPORARY : "w+")
    if (process.platform !== "win32") rmSync(file, { force: true })
    let at = 0
    for (const kind of ["eight", ...(what.sixteen ? ["sixteen"] : []), ...(what.light ? ["light"] : []), ...this.more.map((m) => m.as ?? "half")] as Kind[]) {
      this.sheets.push({ kind, at })
      at += width * height * BYTES[kind]
    }
  }
  /** Una franja que empieza en la fila `y`. */
  add(b: Band, y: number): void {
    const n = b.rows * this.width, all = [b.eight, ...(this.has("sixteen") ? [b.sixteen] : []), ...(this.has("light") ? [b.light] : []), ...(b.layers ?? []).map((l) => l.data)] as ArrayLike<number>[]
    this.sheets.forEach(({ kind, at }, k) => {
      const own = make(kind, 0).constructor as { new (n: number): { set(a: ArrayLike<number>): void; buffer: ArrayBuffer }; BYTES_PER_ELEMENT: number }, src = all[k] as unknown as { constructor: unknown; buffer: ArrayBuffer; byteOffset: number; subarray(a: number, b: number): ArrayLike<number> }, count = (n * BYTES[kind]) / own.BYTES_PER_ELEMENT
      let bytes: Uint8Array
      if (src.constructor === own) bytes = new Uint8Array(src.buffer, src.byteOffset, n * BYTES[kind])
      else {
        const to = new own(count)
        to.set(src.subarray(0, count))
        bytes = new Uint8Array(to.buffer)
      }
      const from = at + y * this.width * BYTES[kind]
      for (let o = 0; o < bytes.length; ) o += writeSync(this.fd, bytes, o, Math.min(1 << 30, bytes.length - o), from + o)
    })
  }
  private has(kind: Kind): boolean {
    return this.sheets.some((s) => s.kind === kind)
  }
  /** Las filas [y, y + rows). `skip`: lo que no hace falta esta vez. */
  read(y: number, rows: number, skip: readonly ("eight" | "sixteen" | "light" | "more")[] = []): Band {
    const n = rows * this.width, first = this.sheets.length - this.more.length, got = this.sheets.map(({ kind, at }, i) => {
      if (skip.includes((i < first ? kind : "more") as (typeof skip)[number])) return null
      const a = make(kind, n), bytes = new Uint8Array(a.buffer), from = at + y * this.width * BYTES[kind]
      for (let o = 0; o < bytes.length; ) { const k = readSync(this.fd, bytes, o, Math.min(1 << 30, bytes.length - o), from + o); if (!k) throw new Error("falta un trozo de una capa"); o += k }
      return a
    }), of = (kind: Kind): unknown => { const i = this.sheets.findIndex((s, i) => i < first && s.kind === kind); return i < 0 ? null : got[i] }, eight = of("eight"), sixteen = of("sixteen"), light = of("light")
    return { rows, ...(eight ? { eight: eight as Uint8Array } : {}), ...(sixteen ? { sixteen: sixteen as Uint16Array } : {}), ...(light ? { light: light as Float32Array } : {}), ...(this.more.length && !skip.includes("more") ? { layers: this.more.map((m, i): ExrChannel => ({ ...m, data: got[first + i] as ExrChannel["data"] })) } : {}) }
  }
  close(): void {
    if (!this.open) return
    this.open = false
    closeSync(this.fd)
    rmSync(this.file, { force: true })
  }
}
