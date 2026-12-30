// Los hilos del motor: una sola manera de arrancarlos (`hire`), de que atiendan (`attend`) y de soltarlos (`dismiss`).
//
// Node 24 aborta EL PROGRAMA ENTERO («close before init») si a un hilo lo cortan justo cuando empieza a comprimir o a descomprimir algo. Da igual que se le
// corte con terminate(), con process.exit() o porque el programa acaba solo mientras él trabaja. Y V8 hace lo mismo («Check failed: (location_) != nullptr») si
// lo cortan justo cuando acaba de cargarse un módulo con `await` en la raíz y está ejecutando de un tirón todos los que lo esperaban: mesh/boolean.ts espera a su
// WebAssembly, y de él cuelga casi todo el motor. Por eso hay una compuerta, común a todos los hilos: quien usa zlib (core/zip.ts) o está en esa vuelta (`wholeTurn`)
// pasa por ella, y quien va a cortar a alguien la cierra y espera a que no quede nadie dentro.
//
// Aun así, cortar es lo último. A un hilo se le dice que ya está: acaba lo que tiene entre manos (no deja un archivo a medias), no empieza nada más y se va.
//
// Y todos nacen en el mismo sitio (`born`, cradle.ts), que los libra de otro fallo de Node al desmontarlos.

import { setFlagsFromString } from "node:v8"
import { saveCompiled } from "./compiled.ts"
import { Worker, getEnvironmentData, isMainThread, parentPort, setEnvironmentData, workerData, type WorkerOptions } from "node:worker_threads"

const PLACE = "kulture:compuerta"
// Los hilos que se crean desde este heredan el mismo sitio
let gate = getEnvironmentData(PLACE) as Int32Array | undefined
if (!gate) setEnvironmentData(PLACE, (gate = new Int32Array(new SharedArrayBuffer(4))))
const G: Int32Array = gate
/** Lo que suma a la compuerta cada uno que la tiene cerrada; por debajo va cuántos hay dentro. */
const SHUT = 1 << 16
/** Milésimas que se le dan a un hilo para irse solo. */
const PATIENCE = 2000
/** Milésimas que se espera a que salgan los que haya dentro, y a partir de las que se da por abandonada: quien la cerró se ha ido sin abrirla. */
const DRAIN = 10_000, FORSAKEN = 30_000
/** Cuántas veces la tiene cerrada este hilo: a sí mismo no se espera. Y cuántas ha entrado: quien ya está dentro no se queda a la puerta, que lo están esperando. */
let mine = 0, within = 0

function enter(): void {
  for (let since = 0; ; ) {
    const v = Atomics.load(G, 0)
    if (v >> 16 <= mine || within) {
      if (Atomics.compareExchange(G, 0, v, v + 1) === v) break
      continue
    }
    // Cerrada por otro: si a este hilo lo van a cortar, de aquí no pasa
    since ||= Date.now()
    Atomics.wait(G, 0, v, 1000)
    if (Date.now() - since > FORSAKEN && Atomics.compareExchange(G, 0, v, v - SHUT) === v) since = 0
  }
  within++
}
function leave(): void {
  within--
  Atomics.sub(G, 0, 1)
  Atomics.notify(G, 0)
}
/** Hace algo que no se puede cortar por la mitad. */
export function uncut<T>(work: () => T): T {
  enter()
  try {
    return work()
  } finally {
    leave()
  }
}
/** Lo que queda de esta vuelta no se puede cortar. Lo llama un módulo con `await` en la raíz al acabar de esperar: detrás, y sin parar, van los que dependen de él. */
export function wholeTurn(): void {
  if (isMainThread) return
  enter()
  setImmediate(leave)
}
// Quien se va a media vuelta no deja su hueco ocupado
if (!isMainThread) process.on("exit", () => { while (within) leave() })
const shut = (): void => (mine++, void Atomics.add(G, 0, SHUT))
function open(): void {
  mine--
  for (let v = Atomics.load(G, 0); v >= SHUT && Atomics.compareExchange(G, 0, v, v - SHUT) !== v; ) v = Atomics.load(G, 0)
  Atomics.notify(G, 0)
}
const inside = (): number => Atomics.load(G, 0) & (SHUT - 1)

/** Los hilos de este que siguen vivos. */
const alive = new Set<Worker>()
/** De cada uno de los que se sueltan: la señal de que ya está, y cuándo se habrá ido. */
const hired = new WeakMap<Worker, { off: Int32Array; gone: Promise<void>; leaving?: Promise<void> }>()
let watched = false

/** Arranca un hilo: no hay otra manera. No impide que Kulture termine. Los que se vayan solos (side/pool.ts) nacen así; los demás, con `hire`. */
export function born(program: URL, options: WorkerOptions = {}): Worker {
  if (!watched) {
    watched = true
    // Antes de que nazca ninguno: así todos traen `gc`, sin hacerse con ella por node:vm (cradle.ts)
    setFlagsFromString("--expose-gc")
    // Al acabar el programa (o este hilo) Node corta a los que queden: que no pille a nadie dentro
    process.on("exit", () => {
      if (!alive.size) return
      shut()
      for (const until = Date.now() + DRAIN; inside() && Date.now() < until; ) Atomics.wait(G, 0, Atomics.load(G, 0), 50)
      if (isMainThread) return
      // Los demás siguen, y necesitan la compuerta: a los suyos los corta ya, y con la orden dada no llegan a entrar en nada
      for (const w of alive) void w.terminate()
      open()
    })
  }
  // execArgv propio: si no, hereda las opciones de Node con las que se lanzó el programa, y con «-e» no arranca
  const w = new Worker(new URL("./cradle.ts", import.meta.url), { ...options, workerData: { ...options.workerData, program: program.href }, execArgv: ["--disable-warning=ExperimentalWarning"] })
  alive.add(w)
  w.once("exit", () => alive.delete(w))
  w.unref()
  return w
}
/** Arranca un hilo que luego se suelta (`dismiss`). `data`: lo que recibe al nacer (`given`). Quien le encargue algo lo sujeta mientras tanto con `ref`. */
export function hire(program: URL, data: object = {}, transferList: NonNullable<WorkerOptions["transferList"]> = [], resourceLimits: NonNullable<WorkerOptions["resourceLimits"]> = {}): Worker {
  const off = new Int32Array(new SharedArrayBuffer(4)), w = born(program, { workerData: { ...data, off }, transferList, resourceLimits })
  hired.set(w, { off, gone: new Promise((ok) => w.once("exit", () => (hired.delete(w), ok()))) })
  return w
}

/** Suelta un hilo de los de `hire`. Se cumple cuando ya se ha ido: enseguida si no hacía nada, y en un par de segundos como mucho si estaba con algo largo. */
export function dismiss(w: Worker): Promise<void> {
  const known = hired.get(w)
  if (!known) return Promise.resolve()
  return (known.leaving ??= (async () => {
    const { off, gone } = known
    Atomics.store(off, 0, 1)
    w.ref()
    w.postMessage(null)
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = await Promise.race([gone.then(() => false), new Promise<boolean>((ok) => (timer = setTimeout(ok, PATIENCE, true)))])
    clearTimeout(timer)
    if (!late) return
    shut()
    try {
      // Con un tope: si a alguien lo cortaron de otra manera, su hueco no se vacía nunca
      for (const until = Date.now() + DRAIN; inside() && Date.now() < until; ) await new Promise((ok) => setTimeout(ok, 5))
      // También con tope: V8 no sabe interrumpir algunos bucles, y ese hilo no se iría hasta acabar el suyo. Con la orden dada ya no entra en nada
      await Promise.race([w.terminate(), new Promise((ok) => (timer = setTimeout(ok, DRAIN)))])
      clearTimeout(timer)
      if (alive.has(w)) w.unref()
    } finally {
      open()
    }
  })())
}

// ------------------------------------------------------------------ desde dentro

/** Lo que se le dio al nacer. */
export const given = <T>(): T => workerData as T
/** ¿Le han dicho que ya está? Quien vaya de una cosa a otra, que lo mire antes de cada una. */
export const over = (): boolean => !isMainThread && Atomics.load((workerData as { off: Int32Array }).off, 0) > 0
/** Atiende lo que le manden, hasta que lo suelten. */
export function attend<T>(work: (m: T) => unknown): void {
  let going = 0, told = false
  const go = (): void => void (told && !going && process.exit(0))
  parentPort!.on("message", async (m: T | null) => {
    if (m === null) return (told = true), go()
    if (over()) return
    going++
    try {
      await work(m)
    } finally {
      if (!--going) saveCompiled()
      go()
    }
  })
}
