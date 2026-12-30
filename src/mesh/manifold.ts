// Carga Manifold, la librería de los sólidos, y se la da a boolean.ts. Es el único módulo del motor que espera a algo al cargarse, y por eso solo lo importan
// las entradas (el motor y los programas de los hilos que hacen booleanas): lo que dependiera de él no se podría cargar al usarlo.

import { wholeTurn } from "../core/threads.ts"
import { useManifold } from "./boolean.ts"

try {
  const { default: load }: any = await import("manifold-3d"), lib = await load()
  lib.setup()
  useManifold(lib)
} catch (e) {
  useManifold(null, (e as Error).message)
}
// De aquí a que acaben de ejecutarse los que esperaban a este módulo, a un hilo no lo pueden cortar
wholeTurn()
