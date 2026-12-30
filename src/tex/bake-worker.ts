// Hilo de horneado: recibe encargos (un objeto y un tamaño de imagen) y devuelve sus mapas. Trabaja de uno en
// uno, en el orden en que llegan, y así el motor sigue atendiendo a los agentes mientras se hornea.

import { parentPort } from "node:worker_threads"
import { tidySoon } from "../core/manners.ts"
import { metIn } from "../core/shared.ts"
import { attend } from "../core/threads.ts"
import type { BakeInput } from "./bake.ts"
import { lazily } from "../core/lazy.ts"

const bake = lazily(import.meta.url)<typeof import("./bake.ts")>("./bake.ts")

attend((m: { id: number; input: BakeInput }) => {
  metIn(m.input)
  // Tiene poco suyo, y limpiarlo es un momento: lo que sujeta es de todos
  tidySoon(30e6)
  try {
    const result = bake().bakeTexture(m.input)
    const transfer = Object.values(result.maps).map((a) => a!.buffer as ArrayBuffer)
    parentPort!.postMessage({ id: m.id, result }, transfer)
  } catch (e) {
    parentPort!.postMessage({ id: m.id, error: (e as Error).message })
  }
})
