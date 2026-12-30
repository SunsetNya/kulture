// Hilo de trabajo del render. Recibe la escena y la película (compartida) al nacer; en cada pasada va cogiendo
// teselas de un contador compartido hasta que no quedan, y avisa. No depende de que el hilo principal esté libre.

import "../mesh/manifold.ts"
import { parentPort } from "node:worker_threads"
import { attend, given } from "../core/threads.ts"
import { makeContext, traceTile } from "./integrator.ts"
import type { PackedScene, Film } from "./types.ts"

const { scene, film, ctrl, tile } = given<{ scene: PackedScene; film: Film; ctrl: Int32Array; tile: number }>()
const ctx = makeContext(scene)
const cols = Math.ceil(scene.width / tile), rows = Math.ceil(scene.height / tile)

attend((m: { s0: number; s1: number }) => {
  for (;;) {
    // ctrl[1] = 1 pide parar (cancelación)
    if (Atomics.load(ctrl, 1)) break
    const t = Atomics.add(ctrl, 0, 1)
    if (t >= cols * rows) break
    const x0 = (t % cols) * tile, y0 = Math.floor(t / cols) * tile
    traceTile(ctx, film, x0, y0, Math.min(scene.width, x0 + tile), Math.min(scene.height, y0 + tile), m.s0, m.s1)
  }
  parentPort!.postMessage("done")
})
parentPort!.postMessage("ready")
