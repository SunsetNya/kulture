// Números que valen en todos los hilos del motor. Uno por cosa: dos sitios con el mismo hablan de la misma (la misma malla, la
// misma lista), y de ahí salen las claves de lo que se calcula con ella. Lo que viaja a otro hilo viaja con su número
// (src/side/mirror.ts). Y las versiones: cada cambio lleva una mayor que las anteriores, lo haga el hilo que lo haga.

import { threadId, workerData } from "node:worker_threads"

const numbers = new WeakMap<object, number>()
// Cada hilo numera lo suyo en un tramo que no usa nadie más
let next = threadId * 2 ** 32
/** El número de una cosa: el mismo mientras sea la misma. */
export const gid = (a: object): number => {
  let n = numbers.get(a)
  if (n === undefined) numbers.set(a, (n = ++next))
  return n
}
const crossed = new WeakSet<object>()
/** Esto está en más de un hilo, con el mismo número en todos. */
export const crosses = (a: object): void => void crossed.add(a)
export const isCommon = (a: object): boolean => crossed.has(a)
/** Lo que llega de otro hilo conserva el número que tenía allí. */
export const adopt = (a: object, n: number): void => void numbers.set(a, n)

/** Distinto cada vez que arranca el motor, y el mismo en todos sus hilos. */
export const BOOT: string = workerData?.boot ?? Date.now().toString(36)
/** Un texto largo, en corto: para claves que viajan. Propia de esta ejecución. */
export function digest(text: string): string {
  let a = 0x811c9dc5, b = 0x9e3779b9
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i)
    a = Math.imul(a ^ c, 0x01000193)
    b = Math.imul(b ^ c, 0x5bd1e995)
    b ^= b >>> 15
  }
  return `${BOOT}${(a >>> 0).toString(36)}-${(b >>> 0).toString(36)}`
}

// Las versiones arrancan en un número distinto en cada ejecución: el visor guarda en la caché del navegador la geometría y las
// texturas por versión, y si tras reiniciar el motor se repitieran los números enseñaría lo viejo. Van de ocho en ocho, y cada
// hilo usa un resto distinto: dos a la vez no dan la misma.
const STEP = 8, mine = (workerData?.slot ?? 0) % STEP
let rev = Math.floor((Date.now() * 1000) / STEP) * STEP + mine
export const nextRev = (): number => (rev += STEP)
/** La última que ha dado este hilo. */
export const lastRev = (): number => rev
/** Sigue después de `n`: lo que se haga ahora es más nuevo que lo que hizo otro hilo. */
export const revsAfter = (n: number): void => {
  if (n > rev) rev += Math.ceil((n - rev) / STEP) * STEP
}
