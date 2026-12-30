// El trazador de JavaScript repartido en hilos. Es el respaldo cuando no hay tarjeta gráfica (o cuando el trabajo es
// tan pequeño que no merece la pena encenderla) y la referencia con la que se comprueba el de src/gpu.

import type { Worker } from "node:worker_threads"
import { availableParallelism } from "node:os"
import { dismiss, hire } from "../core/threads.ts"
import { makeContext, traceTile } from "./integrator.ts"
import { PART_STRIDE, PART_SUMS } from "./parts.ts"
import { judge, stretch } from "./clean.ts"
import { autoExposure, denoise } from "./post.ts"
import type { Backend, Film, PackedScene } from "./types.ts"

const TILE = 32

/** `threads`: 0 = en el hilo principal. `stopped` dice si hay que parar ya. */
export async function cpuBackend(scene: PackedScene, film: Film, threads: number, stopped: () => boolean, warnings: string[]): Promise<Backend & { stop(): void }> {
  const cols = Math.ceil(scene.width / TILE), rows = Math.ceil(scene.height / TILE), tiles = cols * rows
  // ctrl[0] = siguiente tesela; ctrl[1] = 1 pide parar
  const ctrl = new Int32Array(new SharedArrayBuffer(8))
  let workers: Worker[] = []
  let n = Math.min(threads, tiles)
  const kill = () => {
    // Con la señal de parar, sueltan la tesela que tengan y se van
    Atomics.store(ctrl, 1, 1)
    for (const w of workers) void dismiss(w)
    workers = []
  }
  if (n > 0) {
    try {
      const url = new URL("./worker.ts", import.meta.url)
      // Lo que solo sirve en este hilo (el escenario del vídeo, las mallas del documento) no viaja
      const { stage: _, figures: _f, ...sent } = scene
      await Promise.all(
        Array.from({ length: n }, () =>
          new Promise<void>((ok, fail) => {
            const w = hire(url, { scene: sent, film, ctrl, tile: TILE })
            w.ref()
            workers.push(w)
            w.once("message", () => ok())
            w.once("error", fail)
          }),
        ),
      )
    } catch (e) {
      kill()
      n = 0
      warnings.push(`No se pudieron usar los hilos de trabajo (${(e as Error).message}): el render sigue en un solo hilo, más lento.`)
    }
  }
  const ctx = n === 0 ? makeContext(scene) : null
  const own: Backend & { stop(): void } = {
    device: "cpu",
    name: n > 0 ? `procesador, ${n} hilos` : "procesador",
    ...(film.ended ? { adapt: {
      split: 1,
      meter: async (samples, tone, glare) => autoExposure(film, samples, null, tone, glare),
      judge: async (samples, noise, gain, behind) => judge(film, samples, noise, gain, !!scene.floor || !!scene.catches, 1, behind),
      async more(s0, s1) {
        if (!(await own.pass(s0, s1))) return false
        stretch(film, s0, s1, PART_SUMS, PART_STRIDE)
        return true
      },
    } } : {}),
    async pass(s0, s1) {
      if (n > 0) {
        Atomics.store(ctrl, 0, 0)
        await Promise.all(
          workers.map(
            (w) =>
              new Promise<void>((ok, fail) => {
                const onErr = (e: Error) => fail(e)
                w.once("error", onErr)
                w.once("message", () => {
                  w.off("error", onErr)
                  ok()
                })
                w.postMessage({ s0, s1 })
              }),
          ),
        )
        return !stopped()
      }
      let last = performance.now()
      for (let t = 0; t < tiles; t++) {
        if (stopped()) return false
        const x0 = (t % cols) * TILE, y0 = Math.floor(t / cols) * TILE
        traceTile(ctx!, film, x0, y0, Math.min(scene.width, x0 + TILE), Math.min(scene.height, y0 + TILE), s0, s1)
        // Sin hilos, se cede el paso de vez en cuando para que el motor siga respondiendo
        if (performance.now() - last > 40) {
          await new Promise((r) => setImmediate(r))
          last = performance.now()
        }
      }
      return !stopped()
    },
    // 1, 2, 4, 8, 16 y después de 16 en 16
    nextTotal: (done, of) => Math.min(of, done < 16 ? Math.max(1, done * 2) : done + 16),
    async sync() {},
    async denoisePart(samples, at) {
      // El filtro mide el ruido por lo que se llevan las dos mitades de las muestras: a la parte se le supone el de la imagen
      const n = film.width * film.height, colorA = new Float32Array(n * 3), colorB = new Float32Array(n * 3), { parts } = film
      for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) {
        const k = i * 3 + c, all = film.colorA[k] + film.colorB[k], v = parts![i * PART_STRIDE + at + c], q = all > 0 ? film.colorA[k] / all : 0.5
        colorA[k] = v * q
        colorB[k] = v * (1 - q)
      }
      return denoise({ ...film, colorA, colorB }, samples)
    },
    stop: () => void Atomics.store(ctrl, 1, 1),
    close: kill,
  }
  return own
}

/** Hilos por defecto: deja dos núcleos libres para el motor y para quien esté usando el ordenador. */
export const defaultThreads = (): number => Math.max(1, availableParallelism() - 2)
