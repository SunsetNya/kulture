// Cargar un módulo la primera vez que hace falta, y no al arrancar: lo que se usa de vez en cuando (leer un FBX, escribir un USDZ) no lo paga quien no lo usa.
// Es el mismo módulo que daría un `import`, y se carga sin esperar: vale en mitad de una operación. Node no carga así nada
// que, por el camino, espere a algo al cargarse: aquí solo lo hace mesh/manifold.ts, y no lo importa nadie más que las entradas.

import { createRequire } from "node:module"

/** `const fbx = lazily(import.meta.url)<typeof import("./fbx-in.ts")>("./fbx-in.ts")`, y después `fbx().fbxToGLB(…)`. */
export const lazily = (from: string) => <T>(path: string): (() => T) => {
  let known: T | undefined
  return () => (known ??= createRequire(from)(path) as T)
}
