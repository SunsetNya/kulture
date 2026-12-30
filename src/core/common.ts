// Lo que cuesta calcular (los triángulos de una malla, dónde están sus cantos, su pose de ahora), una sola vez para todos los hilos del motor. El que lo
// calcula lo deja en memoria compartida y con su respuesta va dónde está: el siguiente ayudante no tarda lo que el primero, ni ocupa lo suyo.
//
// Cada cosa se llama por el número de aquello de lo que sale (core/ident.ts), que es el mismo en todos los hilos. Vale para lo que ya ha cruzado de uno a
// otro: lo que un guion hace y deshace por el camino no se apunta, y se va con él. Cuando algo del documento deja de usarse, lo suyo se suelta en todos.

import { totalmem } from "node:os"
import { BroadcastChannel, receiveMessageOnPort } from "node:worker_threads"
import { TriBuffers } from "../mesh/triangles.ts"
import { clear } from "./attic.ts"
import { adopt, gid, isCommon } from "./ident.ts"
import { SHARED, isShared, met, shared } from "./shared.ts"

type Thing = { of: number; value: unknown; bytes: number; n: number; /** Lo contó otro directamente: ya se encarga él de contárselo a los demás. */ heard: boolean }
const things = new Map<string, Thing>()
/** Cómo se llaman las que salen de cada cosa. */
const from = new Map<number, Set<string>>()
/** Lo que se ha soltado, por orden: para decírselo a los demás. */
let gone: { id: number; n: number }[] = []
/** Cuántas cosas han pasado por este hilo, hechas o soltadas. */
let count = 0, bytes = 0, open = false

/** Lo que puede ocupar todo: la octava parte de la memoria del PC, y nunca más de giga y medio. */
const room = Math.min(1.5e9, totalmem() / 8)

/** Lo que ocupa menos que esto se calcula otra vez: cuesta menos que contarlo. */
const SMALL = 16_384

/** Hay más hilos: a partir de ahora se comparte. */
export const openCommon = (): void => void (open = true)

const isList = (v: unknown): v is Float32Array => ArrayBuffer.isView(v)
/** Las listas de una cosa: las suyas, o las de un objeto suelto que las lleva. */
const listsIn = (v: any): Float32Array[] => (isList(v) ? [v] : Object.values(v).filter(isList))
/** La misma cosa con sus listas en memoria compartida. */
function placed(v: any): unknown {
  if (isList(v)) return shared(v)
  if (v instanceof TriBuffers) {
    const { corner, vert, P, N, triFace, triMaterial } = v
    return listsIn(v).every(isShared) ? v : new TriBuffers(shared(corner), shared(vert), shared(P), shared(N), shared(triFace), shared(triMaterial))
  }
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, isList(x) ? shared(x) : x]))
}

function drop(key: string, t: Thing): void {
  things.delete(key)
  bytes -= t.bytes
  const own = from.get(t.of)
  if (own?.delete(key) && !own.size) from.delete(t.of)
}
function keep(key: string, of: number, value: unknown, heard = false): void {
  const old = things.get(key), size = listsIn(value).reduce((n, l) => n + l.byteLength, 0)
  if (old) drop(key, old)
  if (!from.has(of)) from.set(of, new Set())
  from.get(of)!.add(key)
  things.set(key, { of, value, bytes: size, n: ++count, heard })
  bytes += size
  for (const [k, t] of things) {
    if (bytes <= room || k === key) break
    drop(k, t)
  }
}

/** Una cosa que sale de `of`: la que ya hizo cualquiera o, si nadie la ha hecho, la que haga `make`. `what` dice cuál es de las que salen de ahí. */
export function common<T extends object>(of: object, what: string, make: () => T): T {
  if (!open || !isCommon(of)) return visited(of, make())
  const key = `${gid(of)} ${what}`, known = things.get(key)
  if (known) return known.value as T
  const [other, leave] = takeTurn(key)
  if (other) return other as T
  try {
    const made = visited(of, make())
    if (listsIn(made).reduce((n, l) => n + l.byteLength, 0) < SMALL) return made
    const own = placed(made) as T
    keep(key, gid(of), own)
    // Lo que se va a soltar enseguida no se cuenta
    if (!visitors) table?.line.postMessage(parcelOf(key, things.get(key)!))
    return own
  } finally {
    leave()
  }
}

// ------------------------------------------------------------------ que dos hilos no hagan lo mismo a la vez

/** `turns`: qué hilo está haciendo cada cosa (por la huella de su nombre), a la vista de todos. `line`: donde cada uno deja lo hecho sin pasar por el hilo principal. */
type Table = { turns: Int32Array; me: number; line: BroadcastChannel }
let table: Table | null = null, taken = 0
/** Lo que se espera a otro como mucho, en milésimas. */
const PATIENCE = 30_000
export const newTurns = (): Int32Array => new Int32Array(new SharedArrayBuffer(4 * 4096))

/** Este hilo es uno de varios que hacen cosas para todos. `me`: su número, del 1 en adelante. */
export function sitDown(turns: Int32Array, me: number, room: string): void {
  const line = new BroadcastChannel(room)
  line.onmessage = (m) => overhear((m as { data: Parcel | "hola" }).data)
  line.unref()
  table = { turns, me, line }
  line.postMessage("hola")
}
/**
 * El hilo principal no se sienta, pero escucha: se queda con lo que cuentan y, a quien llega (`hola`), le dice lo que ya hay. Él siempre está libre; quien lo
 * hizo puede llevar un rato trabajando sin mirar. Devuelve cómo dejar de escuchar.
 */
export function listenIn(room: string): () => void {
  const line = new BroadcastChannel(room)
  line.unref()
  line.onmessage = (m) => {
    const said = (m as { data: Parcel | "hola" }).data
    if (said !== "hola") return hear(said, adopt, true)
    for (const [key, t] of things) line.postMessage(parcelOf(key, t))
  }
  return () => line.close()
}
/** Lo que se cuenta en la mesa: algo que está hecho. */
const overhear = (m: Parcel | "hola"): void => void (m !== "hola" && hear(m, adopt, true))
/** Mientras un hilo trabaja no le llega nada: tiene que mirar él. */
export function catchUp(): void {
  for (let m; table && (m = receiveMessageOnPort(table.line as never)); ) overhear(m.message)
}
/** Un hilo se ha ido: lo que tuviera a medias queda libre. */
export function standUp(turns: Int32Array, who: number): void {
  for (let i = 0; i < turns.length; i++) if (Atomics.compareExchange(turns, i, who, 0) === who) Atomics.notify(turns, i)
}
/** El puesto de una cosa en la tabla de turnos. */
function seatOf(key: string): number {
  let h = 0
  for (let i = 0; i < key.length; i++) h = (Math.imul(h, 31) + key.charCodeAt(i)) | 0
  return (h >>> 0) % table!.turns.length
}
/** Coge el turno para hacer una cosa. Si ya la ha hecho otro, la devuelve; si la está haciendo, la espera. */
function takeTurn(key: string): [made: unknown, leave: () => void] {
  const free = (): void => {}
  if (!table) return [null, free]
  catchUp()
  const told = things.get(key)
  if (told) return [told.value, free]
  const { turns, me } = table, at = seatOf(key)
  for (const until = Date.now() + PATIENCE; ; ) {
    const who = Atomics.compareExchange(turns, at, 0, me)
    if (who === 0) break
    // Quien ya tiene un turno no espera a nadie: dos podrían esperarse el uno al otro
    if (taken || Date.now() > until) return [null, free]
    Atomics.wait(turns, at, who, 1000)
    catchUp()
    const known = things.get(key)
    if (known) return [known.value, free]
  }
  taken++
  return [null, () => {
    taken--
    Atomics.store(turns, at, 0)
    Atomics.notify(turns, at)
  }]
}

/**
 * De unas cosas que se van a preparar sin parar este hilo (con la cuadrilla), cuáles le tocan: las que ya esté haciendo alguien, no. `done(i)`: esa está hecha y
 * contada. `others`: espera a que acaben los demás; lo suyo se encuentra entonces como cualquier otra cosa en común.
 */
export function splitWork(keys: readonly string[]): { mine: boolean[]; done: (i: number) => void; others: () => Promise<void> } {
  if (!table) return { mine: keys.map(() => true), done() {}, others: async () => {} }
  catchUp()
  const { turns, me } = table, held = new Map<number, number>(), busy = new Map<number, number>(), seats = keys.map(seatOf)
  const mine = seats.map((at) => {
    const own = held.get(at), who = own ? 0 : Atomics.compareExchange(turns, at, 0, me)
    if (who) return void busy.set(at, who), false
    if (!own) taken++
    held.set(at, (own ?? 0) + 1)
    return true
  })
  return {
    mine,
    done(i) {
      const at = seats[i], left = held.get(at)! - 1
      held.set(at, left)
      if (left) return
      taken--
      Atomics.store(turns, at, 0)
      Atomics.notify(turns, at)
    },
    async others() {
      const until = Date.now() + PATIENCE
      for (const [at, who] of busy) {
        const wait = Atomics.waitAsync(turns, at, who, Math.max(1, until - Date.now()))
        if (wait.async) await wait.value
      }
      catchUp()
    },
  }
}

let visitors: Set<object> | null = null
/** De `of` se ha calculado algo nuevo. */
const visited = <T>(of: object, value: T): T => (visitors?.add(of), value)
/** Hace algo que calcula cosas de paso. Devuelve lo hecho y cómo soltar lo que no estaba ya: el visor pide las texturas de todo una vez, y no vuelve. */
export function passing<T>(job: () => T): [T, leave: () => void] {
  const mine = (visitors = new Set<object>())
  try {
    return [job(), () => {
      mine.forEach(clear)
      forgetOf([...mine].filter(isCommon).map(gid))
    }]
  } finally {
    visitors = null
  }
}

const offered = new WeakSet<object>()
/** Una que se hizo aquí antes de que `of` cruzara a otro hilo (un guion crea la malla y la mira), o con ayuda: ahora les vale a todos. Lo grande tiene que estar ya en memoria compartida. `least`: con menos bytes no se cuenta. */
export function offer(of: object, what: string, value: object, least = SMALL): void {
  if (!open || offered.has(value) || !isCommon(of)) return
  offered.add(value)
  const key = `${gid(of)} ${what}`, lists = listsIn(value)
  if (!things.has(key) && lists.reduce((n, l) => n + l.byteLength, 0) >= least && lists.every((l) => isShared(l) || l.byteLength < SHARED)) {
    keep(key, gid(of), value)
    if (!visitors) table?.line.postMessage(parcelOf(key, things.get(key)!))
  }
}
/** Todas las que ya hay de un tipo: `what` es como empiezan. */
export const commons = <T>(of: object, what: string): T[] => {
  if (!open || !isCommon(of)) return []
  const id = gid(of), start = `${id} ${what}`
  return [...(from.get(id) ?? [])].filter((k) => k.startsWith(start)).map((k) => things.get(k)!.value as T)
}
/** La que se llama justo así, si ya está hecha. */
export const madeOf = <T>(of: object, what: string): T | undefined => (open && isCommon(of) ? (things.get(`${gid(of)} ${what}`)?.value as T | undefined) : undefined)

/** Suelta lo que salía de unas cosas que ya no se usan. */
export function forgetOf(ids: Iterable<number>): void {
  const out = new Set(ids)
  if (!open || !out.size) return
  for (const id of out) for (const k of [...(from.get(id) ?? [])]) drop(k, things.get(k)!)
  for (const id of out) gone.push({ id, n: ++count })
  if (gone.length > 20_000) gone = gone.slice(-10_000)
}
/** Lo suelta todo: no queda nadie trabajando. */
export function forgetCommon(): void {
  things.clear()
  from.clear()
  bytes = 0
  gone = []
}
/** Lo que ocupa. */
export const commonSize = (): { things: number; bytes: number } => ({ things: things.size, bytes })

// ------------------------------------------------------------------ de un hilo a otro

type Wrapped = [id: number, list: ArrayBufferView]
type Parcel = { key: string; of: number; tri?: Wrapped[]; list?: Wrapped; plain?: Record<string, unknown>; lists?: Record<string, Wrapped> }
/** Lo que un hilo cuenta a otro: lo que hay hecho y lo que se ha soltado. */
export type News = { made: Parcel[]; gone: number[] }

const wrap = (l: ArrayBufferView): Wrapped => [gid(l), l]
const views = new Map<number, WeakRef<ArrayBufferView>>()
/** Una lista que llega. Si ya estaba aquí, la de aquí: hay quien mira si dos son la misma. */
function unwrap([id, l]: Wrapped, adopt: (l: object, id: number) => void): any {
  const known = views.get(id)?.deref()
  if (known) return known
  if (isShared(l)) met(l.byteLength)
  adopt(l, id)
  views.set(id, new WeakRef(l))
  if (views.size > 50_000) for (const [k, ref] of views) if (!ref.deref()) views.delete(k)
  return l
}

export const newsHere = (): number => count
function parcelOf(key: string, { value: v, of }: Thing): Parcel {
  for (const l of listsIn(v)) if (!views.has(gid(l))) views.set(gid(l), new WeakRef(l))
  if (isList(v)) return { key, of, list: wrap(v) }
  if (v instanceof TriBuffers) return { key, of, tri: [v.corner, v.vert, v.P, v.N, v.triFace, v.triMaterial].map(wrap) }
  const all = Object.entries(v as object)
  return { key, of, plain: Object.fromEntries(all.filter(([, x]) => !isList(x))), lists: Object.fromEntries(all.filter(([, x]) => isList(x)).map(([k, x]) => [k, wrap(x)])) }
}
/** Lo que ha pasado aquí después de la número `n`. */
export function newsAfter(n: number): News {
  const made: Parcel[] = []
  for (const [key, t] of things) if (t.n > n && !t.heard) made.push(parcelOf(key, t))
  return { made, gone: gone.filter((g) => g.n > n).map((g) => g.id) }
}
/** Lo que cuenta otro. */
export function hearNews({ made, gone: left }: News, adopt: (l: object, id: number) => void): void {
  open = true
  forgetOf(left)
  for (const parcel of made) hear(parcel, adopt)
}
function hear({ key, of, tri, list, plain, lists }: Parcel, adopt: (l: object, id: number) => void, heard = false): void {
  if (things.has(key)) return
  const get = (w: Wrapped): any => unwrap(w, adopt)
  keep(key, of, tri ? new TriBuffers(...(tri.map(get) as ConstructorParameters<typeof TriBuffers>)) : list ? get(list) : { ...plain, ...Object.fromEntries(Object.entries(lists!).map(([k, w]) => [k, get(w)])) }, heard)
}
