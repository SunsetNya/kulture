// Una simulación entera sin que quien la pide tenga que saber esperar: la hace un hilo aparte, con la tarjeta para él, y este se queda parado hasta que acaba.
// Una orden es una línea detrás de otra, y la siguiente ya puede mirar lo que ha salido.

import { MessageChannel, type MessagePort, receiveMessageOnPort } from "node:worker_threads"
import { KultureError } from "../core/errors.ts"
import { born } from "../core/threads.ts"
import type { GasJob } from "../gpu/gas.ts"
import type { GasFilm } from "./film.ts"

/** Lo que se le encarga: `blend`, los últimos fotogramas que se funden con lo que iba antes del primero, para que dé la vuelta sin que se note. */
export type GasOrder = { readonly job: GasJob; readonly blend: number; /** Si brilla: sin esto no se guarda el calor. */ readonly glows: boolean; /** Los últimos fotogramas en los que se va deshaciendo, para no irse de golpe. */ readonly fades?: number }
export type GasMade = Pick<GasFilm, "frames" | "data" | "deep" | "best" | "cells"> & {
  readonly steps: number
  /** Por fotograma: humo que hay, luz que da, hasta dónde llegan (en celdas) y cuánto humo hay pegado a los lados abiertos. */
  readonly tally: readonly GasTally[]
}
export type GasTally = { readonly smoke: number; readonly light: number; readonly top: number; readonly tip: number; readonly wide: number; readonly rim: number }
/** Las señales: quién ha acabado (0 nadie, 1 bien o mal) y cuántas veces ha dicho que sigue. */
export const DONE = 0, ALIVE = 1

let worker: { port: MessagePort; signal: Int32Array; gone: Int32Array } | null = null
/** Sin dar señales en este tiempo se da por perdido. */
const LOST = 90_000
export function simulateGas(order: GasOrder): GasMade {
  for (let turn = 0; ; turn++) {
    if (!worker || Atomics.load(worker.gone, 0)) {
      const { port1, port2 } = new MessageChannel(), signal = new Int32Array(new SharedArrayBuffer(8)), gone = new Int32Array(new SharedArrayBuffer(4))
      born(new URL("./simulate-worker.ts", import.meta.url), { workerData: { port: port2, signal, gone }, transferList: [port2] })
      port1.unref()
      worker = { port: port1, signal, gone }
    }
    const { port, signal, gone } = worker
    Atomics.store(signal, DONE, 0)
    port.postMessage(order)
    for (let seen = Atomics.load(signal, ALIVE), since = Date.now(); ; ) {
      Atomics.wait(signal, DONE, 0, 500)
      if (Atomics.load(signal, DONE)) break
      const now = Atomics.load(signal, ALIVE)
      if (now !== seen) (seen = now), (since = Date.now())
      // Justo se iba cuando se le ha llamado: que venga otro
      if (Atomics.load(gone, 0)) break
      if (Date.now() - since > LOST) { worker = null; throw new KultureError("internal", "La simulación no contesta.", { hint: "Vuelve a pedirla; con menos `detail` pesa menos." }) }
    }
    const got = receiveMessageOnPort(port)?.message as { made?: GasMade; error?: { code: string; message: string; extra?: object } } | undefined
    if (got?.made) return got.made
    if (got?.error) throw new KultureError(got.error.code as "internal", got.error.message, got.error.extra ?? {})
    worker = null
    if (turn) throw new KultureError("internal", "El hilo de la simulación se ha ido sin acabar.")
  }
}
