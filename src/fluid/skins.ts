// Las pieles de todos los fotogramas de un líquido, entre varios hilos. Cada fotograma es independiente, así que se reparten sin más; quien lo
// pide espera parado, porque una operación del documento se hace entera antes de la siguiente.

import { availableParallelism } from "node:os"
import { MessageChannel, type Worker, receiveMessageOnPort } from "node:worker_threads"
import { dismiss, hire } from "../core/threads.ts"
import type { Mould, Skin, skinner } from "./skin.ts"
import { lazily } from "../core/lazy.ts"

const skinLater = lazily(import.meta.url)<typeof import("./skin.ts")>("./skin.ts")

/** Fotogramas por debajo de los que no compensa arrancar otro hilo. */
const FEW = 10
export function skinsOf(mould: Mould, frames: readonly Float32Array[]): Skin[] {
  const crew = Math.min(8, availableParallelism() - 2, Math.floor(frames.length / FEW)), out = new Array<Skin | undefined>(frames.length)
  if (crew > 1) shared(mould, frames, crew, out)
  // Lo que no haya llegado (un hilo que no arranca), aquí
  let skin: ReturnType<typeof skinner> | null = null
  return Array.from(out, (s, i) => s ?? (skin ??= skinLater().skinner(mould))(frames[i]))
}
function shared(mould: Mould, frames: readonly Float32Array[], crew: number, out: (Skin | undefined)[]): void {
  const bell = new Int32Array(new SharedArrayBuffer(8)), workers: Worker[] = [], ports: MessageChannel[] = []
  try {
    for (let k = 0; k < crew; k++) {
      const line = new MessageChannel()
      ports.push(line)
      const w = hire(new URL("./skin-worker.ts", import.meta.url), { mould, frames: frames.map((f, i) => (i % crew === k ? f : null)), port: line.port2, bell }, [line.port2])
      w.on("error", () => {})
      workers.push(w)
    }
    let left = frames.length, heard = 0
    while (left > 0) {
      if (Atomics.wait(bell, 0, heard, 30_000) === "timed-out") return
      heard = Atomics.load(bell, 0)
      for (const { port1 } of ports) for (let m = receiveMessageOnPort(port1); m; m = receiveMessageOnPort(port1)) { const { i, skin } = m.message as { i: number; skin: Skin }; if (!out[i]) left--; out[i] = skin }
      // Un hilo ha fallado: lo suyo se hace aquí
      if (Atomics.load(bell, 1) > 0) return
    }
  } catch {
    // Sin hilos, se hace aquí
  } finally {
    for (const { port1 } of ports) port1.close()
    for (const w of workers) void dismiss(w)
  }
}
