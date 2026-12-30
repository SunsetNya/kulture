// El corro: unos hilos que se reparten una cuenta larga («para cada vértice, …») mientras quien la pide espera. Es síncrono: un guion sigue siendo una línea
// detrás de otra, y el que llama trabaja como uno más. Hay UN corro para todo el proceso, lo pida el hilo que lo pida; si otro lo está usando, cada uno
// hace lo suyo solo. Arranca cuando hay bastante que hacer, duerme sin gastar y se deshace al rato.
//
// Lo que se reparte es una función suelta (`Kernel`, en kernels.ts) sobre listas tipadas: recibe los datos y de qué número a qué número le toca, y escribe en
// listas de `data`. Cada número tiene que salir igual lo haga quien lo haga y en el orden que sea: así el resultado es el mismo, bit a bit, con un hilo que
// con cuatro. Donde se escribe, y lo que cambie de una vuelta a otra, va en memoria compartida (`room`); lo que solo se lee puede ser una lista cualquiera:
// si hace falta avisar a los hilos, se les manda una copia.
//
// LA MEMORIA COMPARTIDA NO LA CUENTA V8. Un SharedArrayBuffer que ya no usa nadie no mete prisa a la recogida de basura: pidiendo uno para cada cuenta se
// llegan a juntar gigas. Por eso se reparte prestada (`scratch`): al acabar el encargo vuelve al montón y sirve para el siguiente, y cuando el hilo se queda
// sin nada que hacer se suelta toda.

import { availableParallelism } from "node:os"
import { BroadcastChannel, type MessagePort, getEnvironmentData, isMainThread, receiveMessageOnPort, setEnvironmentData } from "node:worker_threads"
import { onRest } from "../core/rest.ts"
import { onTidy, owe, stepAside } from "../core/manners.ts"
import { adrift, block } from "../core/shared.ts"
import { born } from "../core/threads.ts"
import type { KernelName } from "./kernels.ts"

export type Kernel<D> = (data: D, from: number, to: number) => void

export const CHANNEL = "kulture:corro"
/** Lo común a todo el proceso: el timbre, si alguien lo tiene cogido, qué cuenta se está haciendo, cuántos han llegado hasta ahora, cuántos quedan, el número de la siguiente cuenta, qué corro es (al dar uno por perdido se llama a otro), desde qué segundo está cogido, cuántas veces se ha pedido que vengan, si hay quien los llame para todos y cuántas veces se ha pedido que limpien. */
export const RING = 0, TAKEN = 1, CALL = 2, CAME = 3, HERE = 4, SERIAL = 5, CREW = 6, SINCE = 7, WANTED = 8, HOST = 9, SWEEP = 10
/** De cada cuenta: el siguiente número por hacer, los hechos, cuántos son, de cuántos en cuántos se cogen y si alguno ha fallado. */
export const NEXT = 0, DONE = 1, COUNT = 2, GRAIN = 3, FAILED = 4
/** «No queda nada»: con esto en NEXT, quien llegue tarde no coge trabajo de otra vuelta. */
export const OVER = 0x40000000
export type Notice = { id: number; J: Int32Array; kernel: KernelName; data: unknown; once: boolean } | { drop: number }

const CORES = availableParallelism()
/** Los hilos, contando el que llama: como mucho cuatro, y nunca más de la mitad de los que tiene el PC; con dieciséis o más, seis. */
const MOST = process.env.KULTURE_THREADS === "off" ? 1 : Math.max(1, Math.min(4, CORES >> 1), Math.min(6, (CORES * 3) >> 3))
/** Milisegundos de cuenta por debajo de los que no compensa avisar a nadie, y por debajo de los que no compensa arrancar los hilos. */
const WORTH = 0.4, WORTH_START = 60
/** Sin que avance nada en este tiempo, es que un hilo se ha muerto con trabajo en la mano: se hace todo otra vez, solo. */
const LOST = 20_000

// Los hilos que se crean desde este heredan el mismo sitio
let shared = getEnvironmentData(CHANNEL) as Int32Array | undefined
if (!shared) setEnvironmentData(CHANNEL, (shared = new Int32Array(new SharedArrayBuffer(64))))
export const W: Int32Array = shared
let most = MOST, inside = false, alone = 0, last = -Infinity, deserted = 0, used = false

/** Cuántos trabajan, contando el que llama. Para las pruebas. */
export function crewOf(n: number): void {
  most = Math.max(1, Math.min(16, n))
}
let solo = (): boolean => false
/** Este hilo no llama al corro mientras se cumpla eso. */
export const soloWhile = (when: () => boolean): void => void (solo = when)
/** Un hilo del corro no llama al corro. */
export function joinCrew(): void {
  inside = true
}

function hire(): void {
  last = performance.now()
  if (!isMainThread && Atomics.load(W, HOST) > 0) {
    Atomics.add(W, WANTED, 1)
    Atomics.notify(W, WANTED)
    return
  }
  stepAside()
  for (let i = Atomics.load(W, HERE); i < most - 1; i++) {
    // Casi todo lo suyo es memoria compartida: con poco sitio para lo pasajero van igual de rápido y ocupan diez megas menos cada uno
    const w = born(new URL("./pool-worker.ts", import.meta.url), { stdout: false, stderr: false, resourceLimits: { maxYoungGenerationSizeMb: 4 } })
    w.on("error", () => {})
  }
}

/**
 * El hilo principal llama al corro para todos. Los que llamara un ayudante se irían con él cuando descansa, y a quien los estuviera usando le faltarían a mitad de
 * una cuenta. Devuelve cómo dejar de hacerlo.
 */
export function hostCrew(): () => void {
  let on = true, seen = Atomics.load(W, WANTED)
  const listen = async (): Promise<void> => {
    while (on) {
      const wait = Atomics.waitAsync(W, WANTED, seen)
      if (wait.async) await wait.value
      seen = Atomics.load(W, WANTED)
      if (on) gatherSoon()
    }
  }
  Atomics.add(W, HOST, 1)
  void listen()
  return () => {
    on = false
    Atomics.sub(W, HOST, 1)
    Atomics.notify(W, WANTED)
  }
}

/** Va a hacer falta enseguida: que vayan arrancando los hilos. */
export function gatherSoon(): void {
  if (most > 1 && !inside && !Atomics.load(W, HERE) && performance.now() - last > 5000) hire()
}
/** Coge el corro, si está libre. Quien lo tenga desde hace dos minutos es un hilo que se ha ido sin soltarlo. */
function take(): boolean {
  const now = Math.floor(Date.now() / 1000) | 0, was = Atomics.load(W, SINCE), free = Atomics.compareExchange(W, TAKEN, 0, 1) === 0
  if (!free && (now - was < 120 || Atomics.compareExchange(W, SINCE, was, now) !== was)) return false
  Atomics.store(W, SINCE, now)
  return true
}
/** Estos ya no cuentan. */
function lose(): void {
  Atomics.add(W, CREW, 1)
  Atomics.store(W, HERE, 0)
  last = -Infinity
  deserted = 0
  tainted = true
}

/** Una cuenta que se reparte. Con `once` se hace una vez; sin él se puede repetir con lo que haya en las listas en ese momento, y al acabar hay que soltarla (`end`). */
export class Share<D> {
  private J = new Int32Array(new SharedArrayBuffer(20))
  private id = Atomics.add(W, SERIAL, 1) + 1
  private name: KernelName
  private kernel: Kernel<D>
  private data: D
  private once: boolean
  /** Cuántos hilos habían llegado al mandarla: los de después no la conocen. Y lo que se les manda. */
  private told = -1
  private lent: unknown = null
  /** Milisegundos que cuesta copiar lo que no está compartido. */
  private toll = -1
  /** Milisegundos por número, de la vuelta anterior. */
  private pace = -1

  constructor(name: KernelName, kernel: Kernel<D>, data: D, once = false) {
    this.name = name
    this.kernel = kernel
    this.data = data
    this.once = once
    this.J[NEXT] = OVER
  }

  /** La vuelta que viene hace otra cosa con los mismos datos: lo que costaba la anterior no dice nada. */
  anew(): this {
    this.pace = -1
    return this
  }
  /** Hace los números de 0 a `count`. `grain`: de cuántos en cuántos se reparten; sin decirlo, en unos ocho puñados por hilo. */
  run(count: number, grain = Math.max(1, Math.ceil(count / (most * 8)))): void {
    // Sin nadie que preste la memoria de las copias, se presta aquí; lo que se repite tiene que ir ya dentro de un `scratch`
    if (!depth && this.once) return scratch(() => this.run(count, grain))
    const { kernel, data, J } = this
    if (count <= 0) return
    if (most < 2 || inside || solo()) return kernel(data, 0, count)
    let from = 0, t = performance.now()
    if (this.pace < 0) {
      // Los primeros, solo, para saber lo que cuesta cada uno
      from = Math.min(count, grain)
      kernel(data, 0, from)
      this.pace = (performance.now() - t) / from
      t = performance.now()
    }
    if (this.toll < 0) this.toll = apart(data) / 4e6
    const left = (count - from) * this.pace - (this.lent ? 0 : 1.5 * this.toll), up = Atomics.load(W, HERE) > 0
    if (left > 0 && !up && (left > WORTH_START || alone > 2 * WORTH_START) && t - last > 5000) hire()
    // Arrancar tarda unas decenas de milisegundos: mientras, se empieza solo y ellos se suman
    if (left < WORTH || count - from <= grain || (!up && left < WORTH_START / 2) || !take()) {
      if (from < count) kernel(data, from, count)
      if (!up) alone += performance.now() - t
      this.pace = Math.max(1e-7, from < count ? (performance.now() - t) / (count - from) : this.pace)
      return
    }
    let whole = false
    try {
      J[COUNT] = count
      J[GRAIN] = grain
      J[FAILED] = 0
      Atomics.store(J, DONE, from)
      Atomics.store(J, NEXT, from)
      this.tell()
      Atomics.store(W, CALL, this.id)
      Atomics.add(W, RING, 1)
      Atomics.notify(W, RING)
      let mine = 0
      for (let i = Atomics.add(J, NEXT, grain); i < count; i = Atomics.add(J, NEXT, grain)) {
        const end = Math.min(count, i + grain)
        kernel(data, i, end)
        mine += end - i
        Atomics.add(J, DONE, end - i)
        // Han llegado hilos nuevos: que se sumen
        if (this.told !== Atomics.load(W, CAME) && i + grain < count) this.tell(), Atomics.add(W, RING, 1), Atomics.notify(W, RING)
      }
      const ms = performance.now() - t
      if (mine) this.pace = Math.max(1e-7, ms / mine)
      // El hilo que los creó puede haberse ido, y ellos con él: si no viene nadie a algo largo, se cuentan de nuevo
      if (up && mine === count - from && ms > 80 && mine > 8 * grain) {
        if (++deserted > 1) lose()
      } else deserted = 0
      whole = this.settled(count) && !J[FAILED]
    } catch (e) {
      // Los demás pueden estar aún escribiendo en lo prestado
      tainted = true
      throw e
    } finally {
      Atomics.store(J, NEXT, OVER)
      Atomics.store(W, TAKEN, 0)
    }
    // Un hilo se ha perdido o ha fallado: aquí sale lo mismo, o el error
    if (!whole) kernel(data, 0, count)
  }
  private settled(count: number): boolean {
    for (let done = Atomics.load(this.J, DONE), since = performance.now(); done < count; ) {
      Atomics.wait(this.J, DONE, done, 500)
      const now = Atomics.load(this.J, DONE)
      if (now !== done) (done = now), (since = performance.now())
      else if (performance.now() - since > LOST) {
        lose()
        return false
      }
    }
    return true
  }
  private tell(): void {
    const came = Atomics.load(W, CAME)
    if (this.told === came) return
    this.told = came
    this.lent ??= lend(this.data)
    post({ id: this.id, J: this.J, kernel: this.name, data: this.lent, once: this.once })
  }
  /** Ya no se va a repetir: los hilos la olvidan. */
  end(): void {
    if (this.told >= 0) post({ drop: this.id })
    this.told = -1
    this.lent = null
  }
}
let line: (BroadcastChannel & MessagePort) | null = null
/**
 * Un canal abierto guarda los avisos de los demás, con las listas que llevan: se vacía cada vez que se usa y se cierra al acabar la tarea. Uno para cada
 * aviso no sirve: no se cierran hasta que el hilo descansa, y en un guion largo se quedaban abiertos cientos, cada uno con todos los avisos siguientes.
 */
function post(m: Notice): void {
  used = true
  if (!line) {
    line = new BroadcastChannel(CHANNEL) as BroadcastChannel & MessagePort
    line.unref()
    setImmediate(hangUp)
  }
  while (receiveMessageOnPort(line));
  line.postMessage(m)
}

/** Cierra el canal. Quien se vaya a quedar parado esperando a otros, que lo haga antes: mientras no lo use se le juntan los avisos de los demás, con sus listas. */
export function hangUp(): void {
  line?.close()
  line = null
}

/** Reparte una cuenta que se hace una sola vez. */
export function share<D>(name: KernelName, kernel: Kernel<D>, data: D, count: number, grain?: number): void {
  new Share(name, kernel, data, true).run(count, grain)
}

type Typed = Float64Array | Float32Array | Int32Array | Uint32Array | Uint16Array | Int16Array | Uint8Array
type Maker<T extends Typed> = { new (b: SharedArrayBuffer, from: number, n: number): T; BYTES_PER_ELEMENT: number }
/** Lo que se guarda de un encargo para otro: lo del último y, si cabe, lo de antes. */
let KEEP = 128e6
/** Un hilo que ayuda a otro se queda con menos: son varios, y cada uno guarda lo suyo. */
export const keepLess = (): void => void (KEEP = 16e6)
/** Un trozo de memoria compartida, y de qué lista es copia lo que lleva (su número; 0, de ninguna), si es de una que no cambia. */
type Slab = { readonly b: SharedArrayBuffer; of: number }
/** Las listas que ocupan menos que esto se copian con el aviso: lo que se escriba en la copia se pierde, y por eso los resultados van siempre en memoria compartida (`room`, `jointList`). */
const SMALL = 4096
/** Lo que no usa nadie, de lo que hace más que no se usa a lo último, y lo prestado. */
const spare: Slab[] = []
let out: Slab[] = [], depth = 0, tainted = false
onRest(() => {
  // Que se cuente: si no, nadie limpia y se queda pedida
  owe(sizeOf(spare))
  spare.length = 0
})
// Y los hilos sueltan lo que les había mandado este, cuando no tengan nada que hacer
onTidy(() => {
  if (!used) return
  used = false
  Atomics.add(W, SWEEP, 1)
  Atomics.add(W, RING, 1)
  Atomics.notify(W, RING)
})
const sizeOf = (l: readonly Slab[]): number => l.reduce((n, s) => n + s.b.byteLength, 0)
// Con un número y no con un WeakRef: lo que mira uno no se suelta hasta que acaba la tarea, y un guion entero es una sola
const fixed = new WeakMap<object, number>()
let numbered = 0
/** Apunta que lo que hay en esta lista no va a cambiar nunca: su copia para los hilos sirve de un encargo para otro. */
export function still<T extends Typed>(a: T): T {
  if (!(a.buffer instanceof SharedArrayBuffer) && !fixed.has(a.buffer)) fixed.set(a.buffer, ++numbered)
  return a
}

/** Un trabajo que usa listas de `room`: al acabar se recogen todas. Lo que devuelva no puede llevar ninguna: se copia antes (`own`). */
export function scratch<T>(work: () => T): T {
  depth++
  try {
    return work()
  } finally {
    if (--depth === 0) {
      // Un hilo dado por perdido podría seguir escribiendo en lo suyo
      let lost = tainted ? sizeOf(out) : 0
      if (!tainted) spare.push(...out)
      out = []
      // De lo que sobra, primero lo más viejo; de un encargo enorme no se queda todo
      for (let all = sizeOf(spare); all > KEEP; ) {
        const bytes = spare.shift()!.b.byteLength
        all -= bytes
        lost += bytes
      }
      if (lost) adrift(lost)
      tainted = false
    }
  }
}
/** Una lista en memoria compartida, a ceros (o, con `clean` en false, con lo que hubiera: para lo que se va a escribir entero). Dentro de `scratch`, prestada. */
export function room<T extends Typed>(Type: Maker<T>, n: number, clean = true): T {
  const need = n * Type.BYTES_PER_ELEMENT
  if (!depth) return new Type(block(need), 0, n)
  // Tamaños de 4 KB en adelante, de medio en medio doble: así casi siempre hay uno que sirva
  let size = 4096
  while (size < need) size = size & (size - 1) ? (size / 3) * 4 : size * 1.5
  // La más justa de las que hay, sin gastar una enorme en algo pequeño. La copia de una lista que no cambia, si se puede, se respeta
  const fits = (s: Slab): boolean => s.b.byteLength >= size && s.b.byteLength <= size * 4
  let pick = -1
  for (let i = 0; i < spare.length; i++) if (!spare[i].of && fits(spare[i]) && (pick < 0 || spare[i].b.byteLength < spare[pick].b.byteLength)) pick = i
  if (pick < 0 && sizeOf(spare) > KEEP / 2) pick = spare.findIndex(fits)
  const s: Slab = pick < 0 ? { b: new SharedArrayBuffer(size), of: 0 } : spare.splice(pick, 1)[0]
  if (pick >= 0 && clean) new Uint8Array(s.b, 0, need).fill(0)
  s.of = 0
  out.push(s)
  return new Type(s.b, 0, n)
}
/** Unos bytes copiados en memoria compartida: los de antes, si son de una lista que no cambia y siguen ahí. */
function copied(from: ArrayBufferLike): SharedArrayBuffer {
  const id = fixed.get(from) ?? 0, same = (s: Slab): boolean => s.of === id, busy = id && out.find(same)
  if (busy) return busy.b
  const at = id ? spare.findIndex(same) : -1
  if (at >= 0) {
    out.push(...spare.splice(at, 1))
    return out[out.length - 1].b
  }
  room(Uint8Array, from.byteLength, false).set(new Uint8Array(from))
  const s = out[out.length - 1]
  s.of = id
  return s.b
}
/** Una lista de `room`, en memoria propia: para quedársela. */
export const own = <T extends Typed>(a: T): T => new (a.constructor as unknown as { new (a: T): T })(a)

/** Bytes a los que hay que buscar sitio para mandar unos datos. */
function apart(v: unknown): number {
  if (ArrayBuffer.isView(v)) return v.byteLength < SMALL || v.buffer instanceof SharedArrayBuffer || (fixed.has(v.buffer) && spare.some((s) => s.of === fixed.get(v.buffer))) ? 0 : v.byteLength
  if (!v || typeof v !== "object") return 0
  let sum = 0
  for (const x of Array.isArray(v) && typeof v[0] !== "object" ? [] : Object.values(v)) sum += apart(x)
  return sum
}
/** Los mismos datos, con sus listas tipadas donde las puedan leer los demás hilos. `seen`: lo ya copiado, por si dos listas miran lo mismo. */
function lend(v: unknown, seen = new Map<ArrayBufferLike, SharedArrayBuffer>()): unknown {
  if (ArrayBuffer.isView(v)) {
    if (v.buffer instanceof SharedArrayBuffer) return v
    const a = v as Typed, Type = a.constructor as unknown as Maker<Typed>
    // Una pequeña se copia con el aviso: buscarle sitio a cada una costaría más
    if (a.byteLength < SMALL) return a.byteLength === a.buffer.byteLength ? a : a.slice()
    if (a.byteLength === a.buffer.byteLength) {
      let b = seen.get(a.buffer)
      if (!b) seen.set(a.buffer, (b = copied(a.buffer)))
      return new Type(b, 0, a.length)
    }
    const copy = room(Type, a.length, false)
    copy.set(a)
    return copy
  }
  if (!v || typeof v !== "object") return v
  if (Array.isArray(v)) {
    if (typeof v[0] !== "object") return v
    const all = v.map((x) => lend(x, seen))
    return all.every((x, i) => x === v[i]) ? v : all
  }
  // Casi siempre está ya todo compartido: solo se rehace lo que lleve algo prestado
  let out: Record<string, unknown> | null = null
  for (const k in v) {
    const x = (v as Record<string, unknown>)[k], y = lend(x, seen)
    if (x !== y) (out ??= { ...v })[k] = y
  }
  return out ?? v
}
