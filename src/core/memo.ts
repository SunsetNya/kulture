// Lo que ya se ha calculado con unos datos no se vuelve a calcular con los mismos: quien corrige un guion y lo repite solo espera por lo que cambia.
//
// Cada resultado se guarda con la huella de TODO de lo que sale: los datos, uno a uno (sus números bit a bit, su orden, su tipo), y el código entero del
// motor. No hay versiones que subir a mano ni nada que avisar: si cambia algo, es otra huella. Lo que no se puede escribir así (una función, un objeto de
// una clase cualquiera, algo que mira fuera del documento) no se recuerda, y se calcula siempre.
//
// Está en memoria mientras se trabaja y en disco después (core/made.ts). Las listas grandes van sueltas, con su contenido por nombre: la misma malla en
// diez resultados ocupa una vez. En disco se escribe cuando el hilo descansa.

import { createHash } from "node:crypto"
import { existsSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { join } from "node:path"
import { PolyMesh } from "../mesh/mesh.ts"
import { type Made, madeIn, recall, store, sweep } from "./made.ts"
import { watching } from "./outside.ts"
import { onRest } from "./rest.ts"
import { isShared, list, shared } from "./shared.ts"
import { type Tight, putTight, tightOf } from "./tight.ts"

export type List = Float64Array | Float32Array | Int32Array | Uint32Array | Uint16Array | Uint8Array
const KINDS = [Float64Array, Float32Array, Int32Array, Uint32Array, Uint16Array, Uint8Array] as const
const kindOf = (v: unknown): number => (ArrayBuffer.isView(v) ? KINDS.findIndex((K) => v instanceof K) : -1)

/** Esto no se puede recordar: no hay manera de decir con una huella si es lo mismo. */
export class Unfit extends Error {}
const DEEP = 64

// ------------------------------------------------------------------ la huella del código

let engine: string | null | undefined
/**
 * La huella de todo el motor. Es de más para casi cualquier cuenta, pero no se puede quedar corta: qué archivos usa una operación no siempre se ve en los
 * `import`. Null si algún archivo ha cambiado con el motor ya en marcha: lo cargado podría ser lo de antes, y no se recuerda nada.
 */
export function engineMark(): string | null {
  if (engine !== undefined) return engine
  const h = createHash("sha256").update(`${process.version} ${process.arch};`), root = fileURLToPath(new URL("../", import.meta.url))
  let late = false
  const read = (dir: string): void => {
    for (const e of readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const at = join(dir, e.name)
      if (e.isDirectory()) read(at)
      else {
        late ||= statSync(at).mtimeMs > performance.timeOrigin
        const code = readFileSync(at)
        h.update(`${at.slice(root.length)} ${code.length};`).update(code)
      }
    }
  }
  try {
    read(root)
  } catch {
    late = true
  }
  return (engine = late ? null : h.digest("hex"))
}

// ------------------------------------------------------------------ la huella de los datos

/** Escribe unos datos en una huella sin que dos distintos se puedan confundir: cada cosa, con lo que es y lo que mide delante. */
export class Ink {
  private h = createHash("sha256")
  private b = Buffer.allocUnsafe(32_768)
  private n = 0
  private flush(): void {
    this.h.update(this.b.subarray(0, this.n))
    this.n = 0
  }
  tag(c: string): void {
    if (this.n >= this.b.length) this.flush()
    this.b[this.n++] = c.charCodeAt(0)
  }
  num(x: number): void {
    if (this.n + 8 > this.b.length) this.flush()
    this.n = this.b.writeDoubleLE(x, this.n)
  }
  text(s: string): void {
    const size = Buffer.byteLength(s)
    this.num(size)
    if (size > this.b.length - this.n) {
      this.flush()
      if (size > this.b.length) return void this.h.update(s)
    }
    this.n += this.b.write(s, this.n)
  }
  /** Lo mismo que los bytes de una lista de 64 bits. Muchas listas cortas, cada una por su lado, tardarían más que lo que se calcula con ellas. */
  numbers(l: readonly number[]): void {
    this.num(l.length * 8)
    for (let i = 0; i < l.length; i++) this.num(l[i])
  }
  bytes(l: ArrayBufferView): void {
    this.num(l.byteLength)
    if (this.n) this.flush()
    this.h.update(new Uint8Array(l.buffer, l.byteOffset, l.byteLength))
  }
  end(): string {
    this.flush()
    return this.h.digest("hex")
  }
}

const prints = new WeakMap<object, string>()
export const digest = (write: (ink: Ink) => void): string => {
  const ink = new Ink()
  write(ink)
  return ink.end()
}
/** La huella de una lista que no va a cambiar: las de una malla, las de un objeto del documento. */
export function printOfList(l: List): string {
  let p = prints.get(l)
  if (!p) prints.set(l, (p = digest((ink) => (ink.num(kindOf(l)), ink.bytes(l)))))
  return p
}
/** La de una malla, que tampoco cambia. */
export function printOfMesh(m: PolyMesh): string {
  let p = prints.get(m)
  if (!p) prints.set(m, (p = digest((ink) => { for (const l of m.lists()) ink.text(printOfList(l)); ink.num(m.regions.length); for (const r of m.regions) ink.text(r) })))
  return p
}

// Lo que se calcula al mirarlo (los pesos de una piel que se vuelve a vincular) vale por su receta: los datos de los que sale. Así se sabe si es lo mismo sin
// calcularlo, y se guarda y se saca igual de pendiente que estaba.
/** `make`: con la receta, cada campo. `ready`: lo que ya se haya calculado con ella. */
type Later = { make: (from: any, ready?: Record<string, unknown>) => Record<string, () => unknown>; ready: (from: any) => Record<string, unknown> | undefined }
const laters = new Map<string, Later>(), promises = new WeakMap<() => unknown, { kind: string; from: object; part: string }>()
export const laterWith = (kind: string, later: Later): void => void laters.set(kind, later)
/** Pone en `o` unos campos que se calculan al mirarlos. */
export function promise(o: object, kind: string, from: object, ready?: Record<string, unknown>): void {
  for (const [part, get] of Object.entries(laters.get(kind)!.make(from, ready))) {
    promises.set(get, { kind, from, part })
    Object.defineProperty(o, part, { get, enumerable: true, configurable: true })
  }
}

/** De qué sale un campo que está por calcular; si no lo está, nada. */
export function recipeOf(o: object, part: string): object | undefined {
  const get = Object.getOwnPropertyDescriptor(o, part)?.get
  return get && promises.get(get)?.from
}

const plain = (v: object): boolean => { const p = Object.getPrototypeOf(v); return p === Object.prototype || p === null }
/** Algo pendiente de calcular, en vez de su valor. */
class Pending {
  readonly kind: string
  readonly from: object
  readonly part: string
  constructor(p: { kind: string; from: object; part: string }) {
    this.kind = p.kind
    this.from = p.from
    this.part = p.part
  }
}
/** Las medidas con las que se hizo una malla, apretadas (core/tight.ts). Se escriben así tanto si alguien las ha deshecho ya como si no. */
class Snug {
  readonly tight: Tight
  constructor(tight: Tight) {
    this.tight = tight
  }
}
/** Las propiedades de un objeto sin más. Una que se calcula al mirarla no es un dato, salvo si se sabe de qué sale. */
export function fieldsOf(v: object): [string, unknown][] {
  if (!plain(v) || Object.getOwnPropertySymbols(v).length) throw new Unfit(`un ${v.constructor?.name ?? "objeto"}`)
  const tight = "op" in v && "hold" in v && "params" in v ? tightOf(v as { params: unknown }) : null
  if (tight) {
    // Al cruzar de un hilo a otro cambian de orden: aquí van siempre en el mismo
    const { params: _, ...rest } = Object.getOwnPropertyDescriptors(v) as Record<string, PropertyDescriptor>
    return [...Object.entries(rest).filter(([, d]) => d.value !== undefined).map(([k, d]): [string, unknown] => [k, d.value]).sort(([a], [b]) => (a < b ? -1 : 1)), ["params", new Snug(tight)]]
  }
  const all = Object.getOwnPropertyDescriptors(v), out: [string, unknown][] = []
  for (const k of Object.keys(all)) {
    const d = (all as Record<string, PropertyDescriptor>)[k], later = d.get && promises.get(d.get)
    if ((d.get || d.set) && !later) throw new Unfit(`${k} se calcula al mirarlo`)
    out.push([k, later ? new Pending(later) : d.value])
  }
  return out
}
const numeric = (l: readonly unknown[]): boolean => { for (let i = 0; i < l.length; i++) if (typeof l[i] !== "number") return false; return true }

/** `seen`: las mallas y listas que ya han salido, por su orden. Que dos sean la misma cuenta: hay quien lo mira. `still`: las listas son de las que no cambian. */
export function write(ink: Ink, v: unknown, still = false, seen = new Map<object, number>(), skip?: (o: object, key: string) => boolean, deep = 0): void {
  if (deep > DEEP) throw new Unfit("demasiado hondo")
  if (v === undefined) return ink.tag("u")
  if (v === null) return ink.tag("0")
  if (typeof v === "boolean") return ink.tag(v ? "t" : "f")
  if (typeof v === "number") return ink.tag("d"), ink.num(v)
  if (typeof v === "string") return ink.tag("s"), ink.text(v)
  if (typeof v !== "object") throw new Unfit(`un ${typeof v}`)
  const again = seen.get(v)
  if (again !== undefined) return ink.tag("r"), ink.num(again)
  if (v instanceof PolyMesh) {
    seen.set(v, seen.size)
    for (const l of v.lists()) if (!seen.has(l)) seen.set(l, seen.size)
    return ink.tag("m"), ink.text(printOfMesh(v))
  }
  if (v instanceof Pending) {
    ink.tag("p")
    ink.text(v.part)
    const done = seen.get(v.from)
    if (done !== undefined) return ink.num(done)
    seen.set(v.from, seen.size)
    ink.text(v.kind)
    return write(ink, { ...v.from }, still, seen, skip, deep + 1)
  }
  if (v instanceof Snug) return ink.tag("T"), ink.text(v.tight.text), ink.bytes(v.tight.points)
  const kind = kindOf(v)
  if (kind >= 0) {
    seen.set(v, seen.size)
    ink.tag("a")
    ink.num(kind)
    return still ? ink.text(printOfList(v as List)) : ink.bytes(v as List)
  }
  if (Array.isArray(v)) {
    if (numeric(v)) return ink.tag("n"), v.length < 64 ? ink.numbers(v as number[]) : ink.bytes(Float64Array.from(v as number[]))
    ink.tag("l")
    ink.num(v.length)
    for (let i = 0; i < v.length; i++) write(ink, v[i], still, seen, skip, deep + 1)
    return
  }
  if (v instanceof Map || v instanceof Set) {
    ink.tag(v instanceof Map ? "M" : "S")
    ink.num(v.size)
    for (const x of v) write(ink, x, still, seen, skip, deep + 1)
    return
  }
  const all = fieldsOf(v)
  ink.tag("o")
  ink.num(all.length)
  for (const [k, x] of all) {
    ink.text(k)
    if (skip?.(v, k)) ink.tag("-")
    else write(ink, x, still, seen, skip, deep + 1)
  }
}

// ------------------------------------------------------------------ guardar y sacar

/** Desde estos bytes, una lista se guarda suelta. */
const BIG = 65_536
/** Una lista de una malla: su puesto en la tabla o, si la tiene quien la va a leer, dónde. */
type Entry = number | { k: unknown }
/** Un resultado como datos sueltos: lo pequeño, junto; lo grande, por su huella. */
export type Packed = { info: { value: unknown; meshes: [Entry[], string[]][]; big: string[]; /** Lo pendiente: de qué es, su receta y lo que ya se sepa. */ later: [string, unknown, unknown][] }; pools: { [name: string]: List }; bigs: List[]; meshes: (PolyMesh | undefined)[]; bytes: number }
/** Cómo encontrar algo en lo que ya tiene quien lo va a leer, o undefined si no lo tiene. */
export type Ref = (v: object, key?: string) => unknown

/** Deja un valor como datos sueltos. `still`: las listas no van a cambiar (las de una malla nunca cambian). `field`: qué escribir en vez de un campo que cambia de una vez a otra. */
export function pack(value: unknown, { still = false, ref, field }: { still?: boolean; ref?: Ref; field?: (o: object, key: string, v: unknown) => unknown } = {}): Packed {
  const parts: List[][] = KINDS.map(() => []), used = KINDS.map(() => 0), table: number[] = [], where = new Map<object, number>(), bigs: List[] = [], big: string[] = [], meshes: (PolyMesh | undefined)[] = [], meshAt = new Map<PolyMesh, number>(), shapes: [Entry[], string[]][] = [], later: [string, unknown, unknown][] = [], laterAt = new Map<object, number>()
  let bytes = 0
  const put = (l: List, safe: boolean): number => {
    let at = where.get(l)
    if (at !== undefined) return at
    where.set(l, (at = table.length / 3))
    const kind = kindOf(l)
    if (l.byteLength >= BIG) {
      // Quien la hizo podría seguir escribiendo en ella: se guarda una copia, salvo si es de las que no cambian. De esas, la que comparten los hilos: es la
      // que acaba en el documento, y así no hay dos
      const own = safe ? shared(l) : (l.slice() as List)
      table.push(kind + 16, bigs.length, l.length)
      bigs.push(own)
      big.push(printOfList(own))
    } else {
      table.push(kind, used[kind], l.length)
      parts[kind].push(l)
      used[kind] += l.length
    }
    bytes += l.byteLength
    return at
  }
  const go = (v: unknown, deep: number): unknown => {
    if (deep > DEEP) throw new Unfit("demasiado hondo")
    if (v === undefined) return { $: "u" }
    if (typeof v === "number") return Number.isFinite(v) && !Object.is(v, -0) ? v : { $: "x", v: Object.is(v, -0) ? "-0" : String(v) }
    if (v === null || typeof v === "boolean" || typeof v === "string") return v
    if (typeof v !== "object") throw new Unfit(`un ${typeof v}`)
    if (v instanceof Pending) {
      let at = laterAt.get(v.from)
      if (at === undefined) {
        laterAt.set(v.from, (at = later.length))
        later.push([v.kind, null, null])
        later[at] = [v.kind, go({ ...v.from }, deep + 1), go(laters.get(v.kind)!.ready(v.from), deep + 1)]
      }
      return { $: "p", v: at }
    }
    if (v instanceof Snug) return { $: "t", v: v.tight.text, p: put(v.tight.points, true) }
    const known = ref?.(v)
    if (known !== undefined) return { $: "k", v: known }
    if (v instanceof PolyMesh) {
      let at = meshAt.get(v)
      if (at === undefined) {
        meshAt.set(v, (at = meshes.length))
        // Si ya va con sus listas de siempre, ella misma: quien la conozca la conocerá al sacarla
        meshes.push(v.lists().every((l) => l.byteLength < BIG || isShared(l)) ? v : undefined)
        shapes.push([v.lists().map((l) => { const k = ref?.(l); return k === undefined ? put(l, true) : { k } }), v.regions])
      }
      return { $: "m", v: at }
    }
    if (kindOf(v) >= 0) return { $: "a", v: put(v as List, still) }
    if (Array.isArray(v)) {
      if (v.length > 12 && numeric(v)) return { $: "n", v: put(Float64Array.from(v as number[]), true) }
      return Array.from(v, (x) => go(x, deep + 1))
    }
    const all = fieldsOf(v), out = all.map(([k, x]): [string, unknown] => { const own = field?.(v, k, x); return [k, own === undefined ? go(x, deep + 1) : own] })
    return all.some(([k]) => k === "$" || k === "__proto__") ? { $: "o", v: out } : Object.fromEntries(out)
  }
  const written = go(value, 0), pools: { [name: string]: List } = { table: Int32Array.from(table) }
  KINDS.forEach((K, i) => {
    if (!used[i]) return
    const all = new K(used[i])
    let at = 0
    for (const l of parts[i]) {
      all.set(l as never, at)
      at += l.length
    }
    pools[`p${i}`] = all
  })
  return { info: { value: written, meshes: shapes, big, later }, pools, bigs, meshes, bytes }
}
/** Lo que se guardó, otra vez hecho. Sin `still`, las listas sueltas son copias: quien las recibe puede escribir en ellas. `known`: lo que `ref` dejó dicho dónde estaba. `field`: los campos que se escribieron aparte. */
export function unpack({ info, pools, bigs, meshes }: Packed, { still = false, known = () => undefined, field = () => undefined }: { still?: boolean; known?: (k: any) => unknown; field?: (v: any) => unknown } = {}): unknown {
  const table = pools.table, made: (List | undefined)[] = []
  const get = (i: number, share: boolean): List => {
    if (made[i]) return made[i]
    const kind = table[i * 3], at = table[i * 3 + 1], n = table[i * 3 + 2]
    if (kind >= 16) return (made[i] = share ? bigs[at] : (bigs[at].slice() as List))
    const l = list(KINDS[kind] as Float64ArrayConstructor, n)
    // De un tipo del que solo hay listas vacías no se guarda nada
    if (n) l.set((pools[`p${kind}`] as Float64Array).subarray(at, at + n))
    return (made[i] = l)
  }
  const mesh = (i: number): PolyMesh => {
    const here = meshes[i]
    if (here) return here
    const [entries, regions] = info.meshes[i], [P, FO, FV, FR, FM, soft] = entries.map((e) => (typeof e === "number" ? get(e, true) : (known(e.k) as List)))
    return (meshes[i] = new PolyMesh(P, FO, FV, FR, FM, [...regions], soft as Float32Array | undefined))
  }
  const recipes: object[] = [], go = (v: any): unknown => {
    if (typeof v !== "object" || v === null) return v
    if (Array.isArray(v)) return v.map(go)
    switch (v.$) {
      case undefined: {
        const out: Record<string, unknown> = {}
        if (v.params?.$ === "t") {
          for (const k in v) out[k] = k === "params" ? null : go(v[k])
          return putTight(out, { text: v.params.v, points: get(v.params.p, true) as Float64Array })
        }
        // Los campos pendientes de una misma receta se ponen juntos, y cada uno en su sitio: el orden también es parte de la huella
        for (const k in v) {
          if (v[k]?.$ !== "p") out[k] = go(v[k])
          else if (!(k in out)) {
            const at = v[k].v as number, [kind, from, ready] = info.later[at], recipe = (recipes[at] ??= go(from) as object)
            promise(out, kind, recipe, go(ready) as Record<string, unknown> | undefined)
          }
        }
        return out
      }
      case "u": return undefined
      case "x": return v.v === "-0" ? -0 : Number(v.v)
      case "k": return known(v.v)
      case "m": return mesh(v.v)
      case "a": return get(v.v, still)
      case "n": return Array.from(get(v.v, true))
      case "o": return Object.fromEntries(v.v.map(([k, x]: [string, unknown]) => [k, go(x)]))
      default: return field(v)
    }
  }
  return go(info.value)
}

// ------------------------------------------------------------------ en memoria y en disco

/** Lo que pueden ocupar en memoria los resultados de los que no se sabe si alguien los tiene ya. */
const ROOM = 96e6, ROOM_DISK = 3e7
const kept = new Map<string, Packed>()
let held = 0
/** Lo que falta por escribir en disco, de archivo en archivo. */
let queue: (() => void)[] = [], turn: ReturnType<typeof setTimeout> | undefined, written = Infinity, waiting = 0
/** Con más de esto esperando a escribirse, se escribe ya. */
const PILE = 3e7

function hold(name: string, p: Packed): void {
  const old = kept.get(name)
  if (old) held -= old.bytes
  kept.delete(name)
  kept.set(name, p)
  held += p.bytes
  for (const [k, x] of kept) {
    if (held <= (madeIn() ? ROOM_DISK : ROOM) || k === name) break
    kept.delete(k)
    held -= x.bytes
  }
}
/** Escribe lo pendiente. Con `all`, entero; si no, de archivo en archivo, dejando sitio a lo que llegue por medio. */
export function writeKept(all = false): void {
  clearTimeout(turn)
  turn = undefined
  while (queue.length) {
    queue.shift()!()
    if (!all) break
  }
  if (!queue.length) waiting = 0
  if (queue.length) turn = setTimeout(writeKept, 2).unref()
  else if (written > 5e8) {
    written = 0
    sweep()
  }
}
const fileOf = (name: string): string => join(madeIn()!, `${name}.hecho`), hasMade = (name: string): boolean => !!madeIn() && existsSync(fileOf(name))
/** Guarda un resultado: ya, en memoria; en disco, cuando el hilo descanse. */
export function keep(name: string, p: Packed): void {
  hold(name, p)
  if (!madeIn()) return
  p.bigs.forEach((l, i) => queue.push(() => {
    const own = `lista-${p.info.big[i].slice(0, 40)}`
    if (hasMade(own)) return
    store(own, { info: {}, lists: { l } })
    written += l.byteLength
  }))
  later(() => store(name, { info: { ...p.info, seal: sealOf(p.info, p.pools) }, lists: p.pools }))
  // Un guion largo no descansa: lo que espera sigue en memoria, así que no puede ser cualquier cosa
  if ((waiting += p.bytes) > PILE) writeKept(true)
}
/** El sello de un archivo: de lo que dice y de lo que lleva. Si no casa, el archivo está roto y no se mira nada más de él: dentro hay medidas, y con una rota se reservaría cualquier cosa. */
const sealOf = (info: object, pools: Packed["pools"]): string => digest((ink) => {
  ink.text(JSON.stringify(info))
  for (const [k, l] of Object.entries(pools)) (ink.text(k), ink.text(printOfList(l)))
})
/** Lo que hay en disco con ese nombre, si está entero. */
function whole(name: string): Made | null {
  const m = recall(name)
  if (!m) return null
  const { seal, ...info } = m.info
  return seal === sealOf(info, m.lists) ? { info, lists: m.lists } : null
}
/** Una lista suelta, si es la que dice su nombre. Si no, se quita: al guardarla solo se mira si ya está. */
function loose(print: string): List | null {
  const name = `lista-${print.slice(0, 40)}`, l = recall(name)?.lists.l
  if (l && printOfList(l) === print) return l
  if (hasMade(name)) rmSync(fileOf(name), { force: true })
  return null
}
/** Deja un trabajo para cuando el hilo descanse. */
export function later(job: () => void): void {
  queue.push(job)
  turn ??= setTimeout(writeKept, 50).unref()
}
/** Lo guardado con ese nombre, o null. `alive`: listas que ya tiene quien pregunta, por su huella: no se leen otra vez. */
export function find(name: string, alive?: (print: string) => List | undefined): Packed | null {
  const here = kept.get(name)
  if (here) return hold(name, here), here
  const m = whole(name)
  if (!m) return null
  const info = m.info as Packed["info"], bigs: List[] = []
  let bytes = 0
  for (const print of info.big) {
    const l = alive?.(print) ?? loose(print)
    if (!l) return null
    bigs.push(l)
    bytes += l.byteLength
  }
  const p: Packed = { info, pools: m.lists, bigs, meshes: [], bytes }
  hold(name, p)
  return p
}
/** ¿Se guardó algo con ese nombre? */
export const isKept = (name: string): boolean => kept.has(name) || hasMade(name)
/** Olvida lo que hay en memoria. Lo de disco sigue. */
export function forgetKept(): void {
  kept.clear()
  held = 0
}
onRest(() => {
  // Al descansar no hace falta tenerlo aquí si está en disco: se lee en un momento
  if (madeIn() && !queue.length) forgetKept()
})

/** El nombre de una cuenta con unos datos, o null si no se puede recordar. */
export function nameFor(kind: string, tell: (ink: Ink) => void): string | null {
  const code = engineMark()
  if (!code) return null
  try {
    return `${kind}-${digest((ink) => (ink.text(kind), ink.text(code), tell(ink))).slice(0, 40)}`
  } catch (e) {
    if (e instanceof Unfit) return null
    throw e
  }
}

/** `least`: por debajo de estos milisegundos se calcula otra vez, que buscarlo cuesta parecido. `used`: cuántas veces se ha aprovechado cada clase en este hilo (para las pruebas). */
export const gauge = { least: 12, used: new Map<string, number>() }
/**
 * Una cuenta larga que sale solo de `args`: si ya se hizo con los mismos, lo que dio. `args` tiene que llevar TODO lo que `make` mira. Lo que devuelve son
 * datos (listas, mallas, objetos sin más), y suyos: quien los recibe puede cambiarlos.
 */
export function memo<T>(kind: string, args: unknown, make: () => T): T {
  const name = nameFor(kind, (ink) => write(ink, args))
  if (!name) return make()
  const hit = find(name)
  if (hit) {
    gauge.used.set(kind, (gauge.used.get(kind) ?? 0) + 1)
    return unpack(hit) as T
  }
  const t = performance.now(), { out, looks } = watching(make)
  if (performance.now() - t < gauge.least || looks()?.length !== 0) return out
  try {
    keep(name, pack(out))
  } catch (e) {
    if (!(e instanceof Unfit)) throw e
  }
  return out
}
