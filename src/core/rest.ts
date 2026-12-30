// Lo que solo sirve mientras se trabaja: el tocador de una superficie, la memoria que se prestan los hilos, unas listas desplegadas. Volver a hacerlo cuesta
// poco al lado de lo que ocupa, así que se suelta en cuanto este hilo se para, y también a medio trabajo si se está juntando demasiado.
//
// Lo que tarda en hacerse y se va a volver a pedir (las aristas de una malla, su pose) no va aquí: va con `derived` (attic.ts).

import type { Derived } from "./attic.ts"

const rests: { drop: () => void; busy: boolean }[] = []
/** Apunta qué soltar cuando este hilo se quede sin nada que hacer. Con `busy: false`, solo entonces: a mitad de un trabajo podría estar usándose. */
export const onRest = (drop: () => void, busy = true): void => void rests.push({ drop, busy })
/** Fuera lo que solo sirve mientras se trabaja: no hay nada que hacer o, con `busy`, se está juntando demasiado y se rehará lo que haga falta. */
export function rest(busy = false): void {
  for (const r of rests) if (!busy || r.busy) r.drop()
}

/** Un sitio donde guardar, de una malla o de cualquier objeto, algo que solo sirve mientras se trabaja. */
export function brief<K extends object, V>(): Derived<K, V> {
  let map = new WeakMap<K, V>()
  onRest(() => void (map = new WeakMap()))
  return { get: (key) => map.get(key), has: (key) => map.has(key), set: (key, value) => map.set(key, value), delete: (key) => map.delete(key) }
}
