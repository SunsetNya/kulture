// Listas de números en memoria que ven todos los hilos del motor: cruzan de uno a otro sin copiarse, y de cada forma hay una sola en todo el programa.
//
// El motor de JavaScript no cuenta esta memoria cuando decide si toca limpiar: sin avisarle, un hilo podía dejar gigas de versiones viejas sin soltar.
// Por eso cada bloque nuevo (`block`) y cada uno que llega de otro hilo (`met`) se apunta, y al pasar de cierto peso se limpia.

import { rest } from "./rest.ts"
import { owe, tidy } from "./manners.ts"

type Typed = Float64Array | Float32Array | Int32Array | Uint32Array | Uint16Array | Uint8Array

/** Cuántos bytes nuevos piden una limpieza. */
let PLENTY = 200e6
/** Un hilo que ayuda a otro se contenta con menos: son varios, y cada uno junta lo suyo. */
export const frugal = (): void => void (PLENTY = 25e6)
/** Ha llegado memoria compartida a este hilo. */
export const met = (bytes: number): void => void owe(bytes)
/** Un bloque de memoria compartida, a cero. */
export function block(bytes: number): SharedArrayBuffer {
  if (owe(bytes) > PLENTY) {
    rest(true)
    tidy(false)
    owe(bytes)
  }
  return new SharedArrayBuffer(bytes)
}
/** Unos bloques que llevaban su propia cuenta acaban de quedarse sin dueño. */
export function adrift(bytes: number): void {
  if (owe(bytes) <= PLENTY) return
  rest(true)
  tidy()
}

/** Desde estos bytes, una lista va en memoria compartida. Las menores se copian al cruzar: cuesta lo mismo que decir dónde están. */
export const SHARED = 2048
/** Una lista a cero, compartida si es grande. */
export const list = <T extends Typed>(Kind: { new (b: ArrayBufferLike): T; readonly BYTES_PER_ELEMENT: number }, n: number): T => new Kind(n * Kind.BYTES_PER_ELEMENT < SHARED ? new ArrayBuffer(n * Kind.BYTES_PER_ELEMENT) : block(n * Kind.BYTES_PER_ELEMENT))

/** Una lista a cero en memoria compartida, por pequeña que sea: donde van a escribir varios hilos. */
export const jointList = <T extends Typed>(Kind: { new (b: SharedArrayBuffer): T; readonly BYTES_PER_ELEMENT: number }, n: number): T => new Kind(block(n * Kind.BYTES_PER_ELEMENT))

/** Ha llegado algo suelto de otro hilo, con sus listas dentro. */
export function metIn(v: unknown, depth = 3): void {
  if (ArrayBuffer.isView(v)) return void (isShared(v) && met(v.byteLength))
  if (depth && v && typeof v === "object") for (const x of Object.values(v)) if (typeof x === "object") metIn(x, depth - 1)
}

export const isShared = (l: ArrayBufferView): boolean => l.buffer instanceof SharedArrayBuffer

// Sin WeakRef: lo que mira uno no se suelta hasta que acaba la tarea, y un guion entero es una sola
const twins = new WeakMap<object, Typed>()
/** La misma lista en memoria compartida: ella misma si ya lo está y, si no, una copia, siempre la misma mientras alguien la use. */
export function shared<T extends Typed>(l: T): T {
  if (isShared(l)) return l
  const known = twins.get(l)
  if (known) return known as T
  const out = new (l.constructor as new (b: SharedArrayBuffer) => T)(block(l.byteLength))
  out.set(l as never)
  twins.set(l, out)
  return out
}
