// Un hilo del corro (pool.ts): espera dormido a que suene el timbre, coge puñados de la cuenta que toque hasta que no quedan y vuelve a dormir.

import { BroadcastChannel, type MessagePort, receiveMessageOnPort } from "node:worker_threads"
import { KERNELS } from "./kernels.ts"
import { CALL, CAME, CHANNEL, COUNT, CREW, DONE, FAILED, GRAIN, HERE, NEXT, type Notice, OVER, RING, SWEEP, W, joinCrew } from "./pool.ts"

/** Sin que nadie llame en este tiempo, el hilo se va: lo que ocupa vuelve al PC. Lo mismo que aguanta un ayudante (helpers.ts). */
const REST = 150_000
/** Los avisos traen listas de otros, y mientras aquí no se recoja la basura siguen pedidas aunque nadie las use. Con esto recibido se recoge, y como mucho cada tantas milésimas. */
const FULL = 40e6, OFTEN = 250
type Task = Exclude<Notice, { drop: number }>

joinCrew()
const sweep = (globalThis as { gc?: () => void }).gc ?? (() => {})
const line = new BroadcastChannel(CHANNEL) as BroadcastChannel & MessagePort, tasks = new Map<number, Task>()
const crew = Atomics.load(W, CREW)
let heard = Atomics.load(W, RING), swept = Atomics.load(W, SWEEP), last = performance.now(), taken = 0, clean = last
Atomics.add(W, HERE, 1)
Atomics.add(W, CAME, 1)

/** Espera y trabaja hasta que nadie llame en un buen rato. */
function serve(): void {
  for (;;) {
    // Quien mandaba las cuentas ha limpiado: aquí también, en cuanto haya un hueco. Un hilo dormido no recoge solo
    const late = Atomics.load(W, SWEEP) !== swept
    if (Atomics.wait(W, RING, heard, late ? 300 : Math.max(0, last + REST - performance.now())) === "timed-out") {
      if (!late) return
      swept = Atomics.load(W, SWEEP)
      tidy()
      continue
    }
    if (Atomics.load(W, CREW) !== crew) return
    heard = Atomics.load(W, RING)
    for (let m = receiveMessageOnPort(line); m; m = receiveMessageOnPort(line)) {
      const n = m.message as Notice
      if ("drop" in n) tasks.delete(n.drop)
      else (tasks.set(n.id, n), (taken += weigh(n.data)))
    }
    // Las de una sola vez que han acabado sin este ya no se van a llamar
    for (const [id, t] of tasks) if (t.once && Atomics.load(t.J, NEXT) >= OVER) tasks.delete(id)
    const task = tasks.get(Atomics.load(W, CALL))
    if (task) work(task)
    if (taken > FULL && performance.now() - clean > OFTEN) tidy()
  }
}
function tidy(): void {
  sweep()
  taken = 0
  clean = performance.now()
}
const weigh = (data: unknown): number => Object.values(data as object).reduce((n: number, l) => n + (ArrayBuffer.isView(l) ? l.byteLength : 0), 0)
function work({ id, J, kernel, data, once }: Task): void {
  const run = KERNELS[kernel] as (data: unknown, from: number, to: number) => void
  last = performance.now()
  for (let grain = Atomics.load(J, GRAIN), i = Atomics.add(J, NEXT, grain); i < Atomics.load(J, COUNT); i = Atomics.add(J, NEXT, grain)) {
    const end = Math.min(Atomics.load(J, COUNT), i + grain)
    try {
      run(data, i, end)
    } catch {
      Atomics.store(J, FAILED, 1)
    }
    Atomics.add(J, DONE, end - i)
    Atomics.notify(J, DONE)
  }
  if (once) tasks.delete(id)
}

// Con el archivo ya cargado: si el programa acaba mientras se carga, Node se cae al cerrar el hilo
setImmediate(() => {
  serve()
  if (Atomics.load(W, CREW) === crew) Atomics.sub(W, HERE, 1)
  line.close()
})
