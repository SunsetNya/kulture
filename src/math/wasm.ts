// Ensamblador mínimo de WebAssembly, para los bucles donde JavaScript se queda corto: las mismas cuentas de cuatro en cuatro. Se escriben aquí, en TypeScript,
// y se ensamblan al usarlas (menos de un milisegundo): no hay binarios en el repositorio ni hace falta ninguna herramienta. No es un lenguaje: cada función de
// abajo es una instrucción, y lo que recibe, el código que deja sus operandos. Si algo no cuadra, WebAssembly lo dice al compilar.
//
// Solo instrucciones de resultado fijo (nada de «relaxed»): sale lo mismo, bit a bit, en cualquier procesador.

/** Trozos de código, uno dentro de otro. */
export type Code = readonly (number | Code)[]
export type Kind = "i32" | "f32" | "f64" | "v128"
const KIND = { i32: 0x7f, f32: 0x7d, f64: 0x7c, v128: 0x7b } as const
/** Un parámetro o una variable de una función. */
export type Local = { readonly at: number; readonly kind: Kind }

const uleb = (n: number): number[] => { const out: number[] = []; do { const b = n & 127; n >>>= 7; out.push(n ? b | 128 : b) } while (n); return out }
const sleb = (n: number): number[] => { const out: number[] = []; for (;;) { const b = n & 127; n >>= 7; if ((n === 0 && !(b & 64)) || (n === -1 && b & 64)) return [...out, b]; out.push(b | 128) } }
const f32bytes = (x: number): number[] => [...new Uint8Array(Float32Array.of(x).buffer)], f64bytes = (x: number): number[] => [...new Uint8Array(Float64Array.of(x).buffer)]
const plain = (code: Code): number[] => (code as readonly unknown[]).flat(Infinity) as number[]
/** Una instrucción cuyos operandos van delante. */
const does = (...bytes: number[]) => (...from: Code[]): Code => [...from, ...bytes]
const simd = (n: number) => does(0xfd, ...uleb(n))
/** Lectura de memoria: `at`, bytes de más. */
const reads = (align: number, ...bytes: number[]) => (from: Code, at = 0): Code => [from, ...bytes, align, uleb(at)]
const writes = (align: number, ...bytes: number[]) => (to: Code, value: Code, at = 0): Code => [to, value, ...bytes, align, uleb(at)]

export const get = (l: Local): Code => [0x20, uleb(l.at)]
export const set = (l: Local, v: Code): Code => [v, 0x21, uleb(l.at)]
export const i32 = Object.assign((n: number): Code => [0x41, sleb(n)], { load: reads(2, 0x28), store: writes(2, 0x36), add: does(0x6a), sub: does(0x6b), lt: does(0x49), ge: does(0x4f), mul: does(0x6c), and: does(0x71), or: does(0x72), shl: does(0x74), not: does(0x45), ne: does(0x47), /** Una cosa u otra. */ if: (test: Code, then: Code, or: Code): Code => [test, 0x04, 0x40, then, 0x05, or, 0x0b], /** Un entero u otro. */ if1: (test: Code, then: Code, or: Code): Code => [test, 0x04, 0x7f, then, 0x05, or, 0x0b], above: /** Con signo. */ does(0x4a) })
export const f32 = Object.assign((x: number): Code => [0x43, f32bytes(x)], {
  load: reads(2, 0x2a), store: writes(2, 0x38), add: does(0x92), sub: does(0x93), mul: does(0x94), div: does(0x95), min: does(0x96), max: does(0x97), sqrt: does(0x91), neg: does(0x8c), lt: does(0x5d), gt: does(0x5e), /** De uno de 64. */ from: does(0xb6),
})
/** Números de 64 bits, los de JavaScript. `load32`: uno de 32 leído de memoria. */
export const f64 = Object.assign((x: number): Code => [0x44, f64bytes(x)], {
  load: reads(3, 0x2b), store: writes(3, 0x39), load32: (from: Code, at = 0): Code => [f32.load(from, at), 0xbb],
  add: does(0xa0), sub: does(0xa1), mul: does(0xa2), div: does(0xa3), sqrt: does(0x9f), lt: does(0x63), gt: does(0x64), le: does(0x65), ge: does(0x66), eq: does(0x61), /** De un entero sin signo. */ from: does(0xb8), /** De uno de 32. */ of: does(0xbb),
})
/** Dos números de 64 bits a la vez. `load32`: dos seguidos de 32 leídos de memoria. `mask`: un bit por cada uno que se cumple. */
export const v2 = {
  load32: (from: Code, at = 0): Code => simd(95)([from, 0xfd, 93, 3, uleb(at)]), splat: simd(20),
  add: simd(240), sub: simd(241), mul: simd(242), min: simd(244), max: simd(245), lt: simd(73), le: simd(75), ge: simd(76), and: simd(78), mask: simd(196),
}
/** Cuatro números de 32 bits a la vez. */
export const v4 = Object.assign((x: number, y: number, z: number, w: number): Code => [0xfd, 12, ...[x, y, z, w].flatMap(f32bytes)], {
  /** Cuatro enteros, para hacer de máscara. */
  bits: (x: number, y: number, z: number, w: number): Code => [0xfd, 12, ...new Uint8Array(Int32Array.of(x, y, z, w).buffer)],
  load: reads(2, 0xfd, 0), store: writes(2, 0xfd, 11), /** El mismo número, leído de memoria, en los cuatro. */ spread: reads(2, 0xfd, 9), splat: simd(19),
  add: simd(228), sub: simd(229), mul: simd(230), div: simd(231), min: simd(232), max: simd(233), gt: simd(68), and: simd(78),
  lane: (v: Code, k: number): Code => [v, 0xfd, 31, k], put: (v: Code, k: number, x: Code): Code => [v, x, 0xfd, 32, k],
  /** Reordena: cada uno, de qué puesto sale. */
  turn: (v: Local, ...k: [number, number, number, number]): Code => [get(v), get(v), 0xfd, 13, ...k.flatMap((x) => [x * 4, x * 4 + 1, x * 4 + 2, x * 4 + 3])],
})
export const when = (test: Code, then: Code): Code => [test, 0x04, 0x40, then, 0x0b]
/** Mientras `test`, repite. */
export const loop = (test: Code, body: Code): Code => [0x02, 0x40, 0x03, 0x40, test, 0x45, 0x0d, 1, body, 0x0c, 0, 0x0b, 0x0b]
/** Acaba la función con ese resultado. */
export const leave = (v: Code): Code => [v, 0x0f]
/** De `at` a `end`, de `step` en `step` bytes. */
export const each = (at: Local, end: Local, step: number, body: Code): Code => loop(i32.lt(get(at), get(end)), [body, set(at, i32.add(get(at), i32(step)))])

export type Def = { readonly name: string; readonly takes: readonly Kind[]; readonly gives?: Kind; /** El código, con sus parámetros y con de dónde sacar variables. Lo último que deja es lo que devuelve. */ readonly body: (args: readonly Local[], local: (kind: Kind) => Local) => Code }

const section = (id: number, items: readonly Code[]): Code => { const body = plain([uleb(items.length), ...items]); return [id, uleb(body.length), body] }
const text = (s: string): Code => { const b = [...new TextEncoder().encode(s)]; return [uleb(b.length), b] }
/** Ensambla unas funciones que trabajan sobre una memoria compartida de hasta `most` páginas de 64 KB. */
export function assemble(defs: readonly Def[], most: number): WebAssembly.Module {
  const bodies = defs.map((d) => {
    const extra: Kind[] = [], code = plain(d.body(d.takes.map((kind, at) => ({ at, kind })), (kind) => ({ at: d.takes.length + extra.push(kind) - 1, kind }))), full = plain([uleb(extra.length), extra.map((k) => [1, KIND[k]]), code, 0x0b])
    return [uleb(full.length), full]
  })
  return new WebAssembly.Module(Uint8Array.from(plain([
    0, 0x61, 0x73, 0x6d, 1, 0, 0, 0,
    section(1, defs.map((d) => [0x60, uleb(d.takes.length), d.takes.map((k) => KIND[k]), d.gives ? [1, KIND[d.gives]] : [0]])),
    section(2, [[text("m"), text("m"), 2, 3, uleb(1), uleb(most)]]),
    section(3, defs.map((_, i) => uleb(i))),
    section(7, defs.map((d, i) => [text(d.name), 0, uleb(i)])),
    section(10, bodies),
  ])))
}
