// Kulture trabaja de fondo: mientras calcula, quien está delante del PC sigue con sus programas, y los suyos van primero.

import { constants, cpus, getPriority, setPriority } from "node:os"
import { getHeapStatistics, setFlagsFromString } from "node:v8"
import { runInNewContext } from "node:vm"
import { rest } from "./rest.ts"

/** Con KULTURE_PRIORITY=normal, Kulture va a la par de los programas del usuario, también en la cola de la tarjeta: para un rodaje largo con el PC desatendido. */
export const goesFirst = (): boolean => process.env.KULTURE_PRIORITY === "normal"
/** Pone este proceso (y los que lance) por debajo de los programas del usuario. Con el PC libre va igual de rápido. */
export function stepAside(): void {
  if (goesFirst()) return
  try {
    if (getPriority() < constants.priority.PRIORITY_BELOW_NORMAL) setPriority(constants.priority.PRIORITY_BELOW_NORMAL)
  } catch {
    // Hay sistemas que no lo dejan: se trabaja como siempre
  }
}

let seen: { at: number; busy: number; all: number; mine: number } | null = null, taken = 0
/** Qué parte del PC están usando los demás programas, de 0 a 1, desde la última vez que se preguntó. */
export function crowd(): number {
  const now = performance.now()
  // Las cuentas del sistema van de quince en quince milésimas: en menos rato no dicen nada
  if (seen && now - seen.at < 200) return taken
  let busy = 0, all = 0
  for (const { times } of cpus()) (busy += times.user + times.sys + times.irq), (all += times.user + times.sys + times.irq + times.idle + times.nice)
  const { user, system } = process.cpuUsage(), mine = (user + system) / 1000
  if (seen && all > seen.all) taken = Math.min(1, Math.max(0, (busy - seen.busy - (mine - seen.mine)) / (all - seen.all)))
  seen = { at: now, busy, all, mine }
  return taken
}

let collect: ((how: object) => void) | null = null, waiting: ReturnType<typeof setTimeout> | undefined, clean = 0, common = 0
/** Lo que ocupa este hilo, con sus listas. */
const held = (): number => {
  const h = getHeapStatistics()
  return h.used_heap_size + h.external_memory
}
/** Apunta memoria compartida que se ha pedido o que ha llegado (shared.ts), que el motor de JavaScript no cuenta. Devuelve cuánta va desde la última limpieza. */
export const owe = (bytes: number): number => (common += bytes)
/**
 * Devuelve al sistema lo que ya no se usa. El motor de JavaScript solo limpia cuando necesita sitio: después de abrir un proyecto o de un guion
 * largo, un hilo parado podía quedarse con cientos de megas de restos. `deep`: a fondo. La corriente es más corta, pero deja las listas para la próxima
 * vez y el montón tan grande como llegó a ser.
 */
export function tidy(deep = true): void {
  if (!collect) {
    // Los hilos la traen de nacimiento, y no deben usar node:vm (cradle.ts)
    setFlagsFromString("--expose-gc")
    collect = (globalThis as { gc?: (how: object) => void }).gc ?? (runInNewContext("gc") as (how: object) => void)
  }
  collect({ type: "major", execution: "sync", flavor: deep ? "last-resort" : "regular" })
  clean = held()
  common = 0
  for (const tell of others) tell()
}
const others: (() => void)[] = []
/** Quien deje memoria de este hilo en manos de otros los avisa aquí: limpiar solo uno no la suelta. */
export const onTidy = (tell: () => void): void => void others.push(tell)
/** Con esto de más no se espera a tener un rato: un hilo que no para (el que hornea, el que atiende al visor) no lo tendría nunca. */
const TOO_MUCH = 100e6
/**
 * Con menos, se espera a que este hilo lleve esto parado, en milésimas. Una limpieza se lleva también las formas de los objetos con los que contaba el código ya
 * compilado, y hay que compilarlo otra vez: si se limpiara en cuanto una IA se para a pensar, cada vista de una escena pequeña costaría cuatro veces más.
 */
const PAUSE = 30_000
/** Lo mismo, cuando este hilo lleve un rato sin nada que hacer y solo si ha crecido: cada llamada lo aplaza. */
export function tidySoon(most = TOO_MUCH): void {
  clearTimeout(waiting)
  if (held() + common > clean + most) tidy()
  waiting = setTimeout(() => {
    rest()
    if (held() + common > clean + 24e6) tidy()
  }, PAUSE).unref()
}
/** Un buen momento para recoger, si este hilo ha juntado bastante: va a esperar a otros, o acaba de terminar algo. */
export function tidyMeanwhile(most = 60e6): void {
  if (held() + common > clean + most) tidy(false)
}
/** Hay trabajo: que no se limpie ahora. */
export const stayBusy = (): void => clearTimeout(waiting)
