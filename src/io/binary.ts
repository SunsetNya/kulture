// Un proyecto grande, a granel: lo que tiene nombre (objetos, materiales, movimientos) va en JSON, y las listas largas de números, tal como están en la
// memoria. Escribirlas en letras y volver a leerlas era casi todo lo que tardaban guardar y abrir.
//
// El archivo:
//  · Un gzip diminuto que dice { kulture: 3 }, y ceros. Un Kulture que no conoce este formato lee solo eso, y contesta que el archivo es de uno más nuevo.
//  · Cuánto ocupa el texto, comprimido y sin comprimir, y el texto: una línea con la cabecera, y detrás las demás. Donde había una lista larga pone
//    { "#list": n }; { "#plain": n } si era una lista corriente, y { "#points": n, of: 3 } si era una de puntos.
//  · Las listas, por trozos: unas pocas pequeñas del mismo tipo o una grande. La cabecera dice de cada trozo su tipo, cómo está escrito, cuántos bytes
//    ocupa y cuántos números tiene cada lista. Las medidas casi nunca se dejan comprimir: van tal cual. De los índices va lo que hay de cada uno al
//    siguiente, y se quedan en una décima parte.
//
// Al leer no se cree nada: todo lo que ocupa algo se compara antes con lo que hay en el archivo y con lo que cabe en este PC.

import { closeSync, fstatSync, openSync, readSync, rmSync, writeSync } from "node:fs"
import { totalmem } from "node:os"
import { constants, zstdCompress, zstdCompressSync, zstdDecompress, zstdDecompressSync } from "../core/zip.ts"
import { list } from "../core/shared.ts"
import { besides, swap } from "./safe.ts"

const FRONT = Buffer.from("H4sIAAAAAAAC/6tWyi7NKSktSlWyMtZRysnMSy1WsjKo5QIApoRyRRgAAAAAAAAA", "base64")
export const TYPES = { d: Float64Array, f: Float32Array, i: Int32Array, u: Uint32Array, s: Uint16Array, b: Uint8Array } as const
export type Type = keyof typeof TYPES
export type Typed = InstanceType<(typeof TYPES)[Type]>
/** El número del archivo: 4, con lo que se hizo cada malla apretado (core/tight.ts); 3, sin apretar. Uno mayor es de un Kulture más nuevo. */
export const NEWEST = 4
/** Cómo está escrito un trozo: tal cual, comprimido, comprimido con sus bytes por orden (ya no se escribe) o comprimido lo que va de un número a otro. */
type How = 0 | 1 | 2 | 3
type Chunk = [type: Type, how: How, bytes: number, lengths: number[]]

/** Las listas de hasta estos números van en el texto. */
const SHORT = 64
/** Las listas pequeñas se juntan en trozos de este tamaño: comprimir una a una cuesta más que lo que se gana. */
const CHUNK = 1 << 18
/** Cuánto se abre de una vez, como mucho: lo que hay en danza además del propio documento. */
const BATCH = 64e6

// ------------------------------------------------------------------ comprimir, aquí mismo o en otros hilos

/** Unos bytes por comprimir o, con `raw`, por abrir: tienen que medir eso. */
type Job = { bytes: Uint8Array; raw?: number }
/** Un trabajo que de vez en cuando pide comprimir o abrir unos cuantos trozos, y sigue cuando los tiene. */
export type Steps<T> = Generator<Job[], T, Buffer[]>

/** Con el resultado en una sola pieza: de fábrica lo hace a trocitos de 16 KB y luego los junta. */
const press = (b: Uint8Array) => ({ chunkSize: b.length + (b.length >> 7) + 1024, params: { [constants.ZSTD_c_compressionLevel]: 1 } })
/** Si dice que va a crecer muchísimo, a trozos: la memoria se pide según va saliendo, no porque lo diga el archivo. */
const unpress = (b: Uint8Array, raw: number) => ({ chunkSize: Math.max(64, Math.min(raw, 1e6 + 200 * b.length)), maxOutputLength: Math.max(1, raw) })

/** Hace el trabajo de un tirón. */
export function atOnce<T>(steps: Steps<T>): T {
  for (let s = steps.next(); ; ) {
    if (s.done) return s.value as T
    let out: Buffer[]
    try {
      out = (s.value as Job[]).map(({ bytes, raw }) => (raw === undefined ? zstdCompressSync(bytes, press(bytes)) : zstdDecompressSync(bytes, unpress(bytes, raw))))
    } catch (e) {
      s = steps.throw(e)
      continue
    }
    s = steps.next(out)
  }
}
/** Lo mismo, con los trozos repartidos entre los hilos de Node: tarda la mitad. */
export async function inThreads<T>(steps: Steps<T>): Promise<T> {
  for (let s = steps.next(); ; ) {
    if (s.done) return s.value as T
    let out: Buffer[]
    try {
      out = await Promise.all((s.value as Job[]).map(({ bytes, raw }) => (raw === undefined ? zstdCompress(bytes, press(bytes)) : zstdDecompress(bytes, unpress(bytes, raw)))))
    } catch (e) {
      s = steps.throw(e)
      continue
    }
    s = steps.next(out)
  }
}

// ------------------------------------------------------------------ los bytes, por orden

/** De unos índices, lo que va de cada uno al siguiente: casi siempre muy poco, y se queda en la décima parte. */
function steps(l: Typed): Typed {
  const out = new (l.constructor as new (n: number) => Typed)(l.length)
  let was = 0
  for (let i = 0; i < l.length; i++) {
    const v = l[i]
    out[i] = v - was
    was = v
  }
  return out
}
const tops = new WeakMap<object, number>()
/** El mayor de unos índices, si se supo al leerlos (uno negativo cuenta como enorme): así comprobarlos no es otra vuelta. */
export const topOf = (l: object): number | undefined => tops.get(l)
/** Y al revés, en el sitio. `was`: por dónde iba la lista de antes del mismo trozo. Devuelve por dónde se queda. */
function summed(l: Typed, was: number): number {
  if (l instanceof Int32Array) return summed32(l, was)
  let most = 0
  for (let i = 0; i < l.length; i++) {
    l[i] += was
    was = l[i]
    if (was > most) most = was
  }
  if (l.length) tops.set(l, most)
  return was
}
/** Aparte, y sin más que enteros de los que caben en un registro: son casi todas las caras de una escena, y así va cuatro veces más rápido. */
function summed32(l: Int32Array, was: number): number {
  let most = 0, signs = 0
  for (let i = 0; i < l.length; i++) {
    was = (was + l[i]) | 0
    l[i] = was
    signs |= was
    if (was > most) most = was
  }
  if (l.length) tops.set(l, signs < 0 ? Infinity : most)
  return was
}
/** Como iban al principio: los bytes por orden, primero el primero de cada número, después el segundo… Los números que hay desde `at` en un trozo de `n`. */
function unsorted(from: Uint8Array, n: number, at: number, to: Typed): void {
  const size = to.BYTES_PER_ELEMENT, m = to.length, a = at + n
  if (size === 4) {
    const w = new Uint32Array(to.buffer, to.byteOffset, m), b = a + n, c = b + n
    for (let i = 0; i < m; i++) w[i] = from[at + i] | (from[a + i] << 8) | (from[b + i] << 16) | (from[c + i] << 24)
  } else {
    const w = new Uint16Array(to.buffer, to.byteOffset, m)
    for (let i = 0; i < m; i++) w[i] = from[at + i] | (from[a + i] << 8)
  }
}
const bytesOf = (l: ArrayBufferView): Uint8Array<ArrayBuffer> => new Uint8Array(l.buffer as ArrayBuffer, l.byteOffset, l.byteLength)

/** ¿Se deja comprimir? Se prueba con un trozo del medio. */
function shrinks(b: Uint8Array): boolean {
  if (b.length < 1 << 16) return true
  const from = (b.length >> 1) & ~7, some = b.subarray(from, from + (1 << 15))
  return zstdCompressSync(some, press(some)).length < 0.7 * some.length
}

// ------------------------------------------------------------------ guardar

/** De una lista de puntos, cuántos números lleva cada uno; 0 si no son todos iguales. */
function width(v: unknown[]): number {
  const n = v.length < 8 || !Array.isArray(v[0]) ? 0 : v[0].length
  if (n < 2 || n > 16) return 0
  for (const row of v) {
    if (!Array.isArray(row) || row.length !== n) return 0
    for (let k = 0; k < n; k++) if (typeof row[k] !== "number") return 0
  }
  return n
}

/** Recoge las listas largas de lo que se va a guardar. */
export class Bulk {
  private at = new Map<object, number>()
  private lists: { list: Typed; type: Type }[] = []

  /** Lo mismo, con cada lista larga cambiada por su número. Lo que no lleva ninguna se devuelve tal cual. */
  lean(v: unknown): unknown {
    if (v === null || typeof v !== "object") return v
    if (ArrayBuffer.isView(v)) return { "#list": this.put(v, () => v as Typed) }
    if (Array.isArray(v)) {
      if (typeof v[0] === "number") return v.length <= SHORT || !v.every((x) => typeof x === "number") ? v : { "#plain": this.put(v, () => (v.every((x) => (x | 0) === x && !Object.is(x, -0)) ? Int32Array.from(v) : Float64Array.from(v))) }
      const w = width(v)
      if (w) return { "#points": this.put(v, () => Float64Array.from({ length: v.length * w }, (_, i) => v[(i / w) | 0][i % w])), of: w }
      let out: unknown[] | undefined
      for (let i = 0; i < v.length; i++) {
        const x = this.lean(v[i])
        if (x !== v[i]) (out ??= v.slice())[i] = x
      }
      return out ?? v
    }
    let out: Record<string, unknown> | undefined
    for (const k of Object.keys(v)) {
      const was = (v as Record<string, unknown>)[k], x = this.lean(was)
      if (x !== was) (out ??= { ...v })[k] = x
    }
    return out ?? v
  }
  protected put(key: object, make: () => Typed): number {
    let n = this.at.get(key)
    if (n === undefined) {
      const list = make(), type = (Object.keys(TYPES) as Type[]).find((k) => list instanceof TYPES[k])
      if (!type) throw new TypeError(`No se sabe guardar una lista de tipo ${list.constructor.name}.`)
      this.at.set(key, (n = this.lists.length))
      this.lists.push({ list, type })
    }
    return n
  }

  /** Escribe el archivo. Va a uno aparte y se cambia de golpe, para no dejar a medias el que hubiera. Devuelve lo que ocupa. */
  *write(file: string, head: object, lines: unknown[]): Steps<number> {
    const { lists } = this, groups: { type: Type; ids: number[]; bytes: number }[] = [], filling = new Map<Type, (typeof groups)[number]>()
    lists.forEach(({ list, type }, id) => {
      if (list.byteLength >= CHUNK) return void groups.push({ type, ids: [id], bytes: list.byteLength })
      let g = filling.get(type)
      if (!g || g.bytes >= CHUNK) (groups.push((g = { type, ids: [], bytes: 0 })), filling.set(type, g))
      g.ids.push(id)
      g.bytes += list.byteLength
    })
    const jobs: Job[] = [], chunks = groups.map(({ type, ids, bytes }) => {
      let all = lists[ids[0]].list
      if (ids.length > 1) {
        all = new TYPES[type](bytes / TYPES[type].BYTES_PER_ELEMENT)
        let to = 0
        for (const id of ids) (all.set(lists[id].list as never, to), (to += lists[id].list.length))
      }
      const by = type === "i" || type === "u" || type === "s", raw = bytesOf(by ? steps(all) : all), job = shrinks(raw) ? jobs.push({ bytes: raw }) - 1 : -1
      return { type, all, by, job, lengths: ids.map((id) => lists[id].list.length) }
    })
    const small = yield jobs, table: Chunk[] = [], out = chunks.map(({ type, all, by, job, lengths }) => {
      const raw = bytesOf(all), best = job >= 0 && small[job].length < raw.length ? small[job] : raw
      table.push([type, best === raw ? 0 : by ? 3 : 1, best.length, lengths])
      return best
    })
    const text = Buffer.from([{ ...head, order: groups.flatMap((g) => g.ids), chunks: table }, ...lines].map((l) => JSON.stringify(l)).join("\n")), [body] = yield [{ bytes: text }], sizes = Buffer.alloc(16)
    sizes.writeDoubleLE(body.length, 0)
    sizes.writeDoubleLE(text.length, 8)
    const temp = besides(file), fd = openSync(temp, "w")
    let at = 0
    try {
      for (const b of [FRONT, sizes, body, ...out]) for (let done = 0; done < b.length; ) {
        const n = writeSync(fd, b, done, b.length - done, at)
        done += n
        at += n
      }
      closeSync(fd)
      swap(temp, file)
    } catch (e) {
      try { closeSync(fd) } catch {}
      rmSync(temp, { force: true })
      throw e
    }
    return at
  }
}

// ------------------------------------------------------------------ abrir

/** ¿Empieza un archivo como los de este formato? */
export const isBulk = (start: Uint8Array): boolean => start.length >= FRONT.length && FRONT.equals(start.subarray(0, FRONT.length))

/** Lo más que se acepta sacar de un archivo: más no cabría en este PC. */
const limit = (): number => Math.min(16e9, totalmem() / 2)

/** Lee un archivo de estos: su cabecera y sus líneas, con cada lista en su sitio. Lanza un error corriente si algo no cuadra. */
export function* readBulk(file: string): Steps<{ head: any; lines: any[] }> {
  const fd = openSync(file, "r")
  try {
    const size = fstatSync(fd).size, broken = (what: string): never => { throw new Error(what) }
    let at = FRONT.length
    const read = <T extends Uint8Array>(to: T): T => {
      for (let done = 0; done < to.length; ) {
        const n = readSync(fd, to, done, to.length - done, at + done)
        if (!n) broken("está incompleto")
        done += n
      }
      at += to.length
      return to
    }
    const count = (n: unknown): n is number => Number.isSafeInteger(n) && (n as number) >= 0
    /** Lo que se ha abierto tiene que medir lo que decía. */
    const right = (b: Buffer, raw: number): Buffer => (b.length === raw ? b : broken("uno de sus trozos no mide lo que dice"))
    if (size < at + 16) broken("está incompleto")
    const sizes = read(Buffer.alloc(16)), packed = sizes.readDoubleLE(0), raw = sizes.readDoubleLE(8)
    if (!count(packed) || !count(raw) || raw > limit()) broken("su cabecera no se entiende")
    if (at + packed > size) broken("está incompleto")
    const text = right((yield [{ bytes: read(Buffer.allocUnsafe(packed)), raw }])[0], raw), rows: any[] = []
    for (let from = 0; from <= text.length; ) {
      const to = text.indexOf(10, from), end = to < 0 ? text.length : to
      rows.push(JSON.parse(text.toString("utf8", from, end)))
      from = end + 1
    }
    const { order, chunks, ...head } = rows[0] ?? {}
    if (head.kulture > NEWEST) return { head, lines: [] }
    if (!Array.isArray(order) || !Array.isArray(chunks)) broken("su cabecera no se entiende")
    // Antes de reservar nada: que lo que dice que lleva quepa en el archivo y en el PC
    let stored = at, total = 0, n = 0
    for (const c of chunks as Chunk[]) {
      if (!Array.isArray(c) || !Object.hasOwn(TYPES, c[0]) || ![0, 1, 2, 3].includes(c[1]) || !count(c[2]) || !Array.isArray(c[3]) || !c[3].every(count)) broken("no se entiende cómo van sus listas")
      const each = TYPES[c[0]].BYTES_PER_ELEMENT, own = c[3].reduce((s, l) => s + l * each, 0)
      if ((c[1] === 0 && own !== c[2]) || (c[1] >= 2 && (c[0] === "f" || (each !== 2 && each !== 4)))) broken("una de sus listas no mide lo que dice")
      stored += c[2]
      total += own
      n += c[3].length
    }
    if (stored !== size) broken(stored > size ? "está incompleto" : "le sobra algo al final")
    if (total > limit()) broken(`sus listas ocupan ${Math.round(total / 1e9)} GB, y en este PC no caben`)
    if (n !== order.length || new Set(order).size !== n || !order.every((i: unknown) => count(i) && i < n)) broken("la cuenta de sus listas no sale")

    const lists: Typed[] = new Array(n), later: { bytes: Buffer; raw: number; how: How; make: () => Typed[] }[] = []
    let heavy = 0
    n = 0
    const open = function* (): Steps<void> {
      const out = yield later
      later.forEach(({ raw, how, make }, i) => {
        // Sus listas se reservan cuando ya se sabe que está todo
        const b = right(out[i], raw), made = make(), each = made[0]?.BYTES_PER_ELEMENT, m = raw / each
        let from = 0, was = 0
        for (const l of made) {
          if (how === 2) unsorted(b, m, from, l)
          else bytesOf(l).set(b.subarray(from * each, from * each + l.byteLength))
          if (how === 3) was = summed(l, was)
          from += l.length
        }
      })
      later.length = heavy = 0
    }
    for (const [type, how, bytes, lengths] of chunks as Chunk[]) {
      const Kind = TYPES[type], each = Kind.BYTES_PER_ELEMENT, first = n, make = (): Typed[] => lengths.map((l, i) => (lists[order[first + i]] = list<Typed>(Kind, l)))
      n += lengths.length
      if (how === 0) for (const l of make()) read(bytesOf(l))
      else {
        const raw = lengths.reduce((s, l) => s + l, 0) * each
        later.push({ bytes: read(Buffer.allocUnsafe(bytes)), raw, how, make })
        if ((heavy += raw) > BATCH) yield* open()
      }
    }
    yield* open()

    const fill = filler((i) => (count(i) && i < n ? lists[i] : broken("le falta una lista")))
    return { head: fill(head), lines: rows.slice(1).map(fill) }
  } finally {
    closeSync(fd)
  }
}

/** Pone cada lista donde estaba, en lo que se ha leído. `list`: la de ese número. */
export function filler(list: (n: number) => Typed): (v: any) => any {
  const plain = new Map<number, unknown>(), once = (n: number, make: () => unknown): unknown => { let l = plain.get(n); if (l === undefined) plain.set(n, (l = make())); return l }
  const fill = (v: any): any => {
    if (v === null || typeof v !== "object" || ArrayBuffer.isView(v)) return v
    if (Array.isArray(v)) {
      if (typeof v[0] !== "number") for (let i = 0; i < v.length; i++) if (typeof v[i] === "object") v[i] = fill(v[i])
      return v
    }
    if (v["#list"] !== undefined) return list(v["#list"])
    if (v["#plain"] !== undefined) return once(v["#plain"], () => Array.from(list(v["#plain"])))
    if (v["#points"] !== undefined) {
      const l = list(v["#points"]), w = v.of
      if (!Number.isSafeInteger(w) || w < 2 || w > 16 || l.length % w) throw new Error("una de sus listas de puntos no cuadra")
      return once(v["#points"], () => Array.from({ length: l.length / w }, (_, i) => { const row = new Array<number>(w); for (let k = 0; k < w; k++) row[k] = l[i * w + k]; return row }))
    }
    for (const k of Object.keys(v)) if (typeof v[k] === "object") v[k] = fill(v[k])
    return v
  }
  return fill
}
