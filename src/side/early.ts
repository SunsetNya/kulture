// Los primeros ayudantes del servidor, arrancados antes que nada: cada uno carga el motor entero, y así lo hacen a la vez que el hilo principal y no
// después. Va aparte porque cargar helpers.ts ya es cargar el motor.

import type { Worker } from "node:worker_threads"
import { newTurns } from "../core/common.ts"
import { BOOT } from "../core/ident.ts"
import { hire } from "../core/threads.ts"
// Un hilo hereda lo que haya cuando nace: sin esto, el que se adelanta no sabría del corro de todos y montaría otro para él
import "./pool.ts"

/** Dónde se cuentan unos a otros lo que van haciendo. */
export const ROOM = `kulture-${BOOT}`
/** Quién está calculando qué: el de los que se adelantaron, que se queda el primero que llegue. */
let turns: Int32Array | null = null
const waiting = new Map<string, Worker>()

/** Arranca el hilo de un ayudante, o da el que se adelantó. `slot`: su número. */
export function helperThread(root: string, slot: number, table: Int32Array): Worker {
  const known = waiting.get(`${root} ${slot}`)
  waiting.delete(`${root} ${slot}`)
  // Uno que ya no esté (threadId −1) no vale
  return known && known.threadId > 0 ? known : hire(new URL("./worker.ts", import.meta.url), { root, slot, boot: BOOT, turns: table, room: ROOM })
}
export function takeTurns(): Int32Array {
  const known = turns ?? newTurns()
  turns = null
  return known
}
/** Adelanta los primeros `count`. */
export function headStart(root: string, count: number): void {
  if (process.env.KULTURE_THREADS === "off") return
  turns = newTurns()
  for (let slot = 1; slot <= count; slot++) {
    const w = helperThread(root, slot, turns)
    // Si no puede arrancar, ya se verá al pedirle algo: mientras no es de nadie, que no tire el programa
    w.on("error", () => {})
    waiting.set(`${root} ${slot}`, w)
  }
}
