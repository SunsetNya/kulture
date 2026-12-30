// ¿Hay algo entre un punto y otro? Para preguntarlo millones de veces: el árbol de una superficie (como en BVH) con los nodos de cuatro en cuatro, y el rayo en
// WebAssembly (math/wasm.ts). Hace las mismas cuentas que se harían aquí, en 64 bits, y con las mismas cajas: contesta lo mismo, unas cinco veces más deprisa.
//
// El árbol va en una memoria que comparten los hilos del corro (side/pool.ts): se hace una vez y cada uno trae solo su pila. La memoria se aprovecha de una
// superficie para la siguiente.

import { onRest } from "../core/rest.ts"
import { gid } from "../core/ident.ts"
import { owe } from "../core/manners.ts"
import { type Code, type Def, type Local, assemble, f64, get, i32, leave, loop, set, v2, when } from "../math/wasm.ts"

/** Bytes de un nodo: las cajas de sus cuatro hijos (el menor y el mayor de cada eje, cuatro a cuatro), dónde empieza cada uno y cuántos triángulos tiene (0, es otro nodo; −1, no hay). */
const NODE = 128, KID = 96, MANY = 112
/** Bytes de un triángulo: su primera esquina y los dos lados. */
const TRI = 36
/** Lo primero de la memoria: qué pilas están cogidas (un bit cada una), y las pilas. */
const STACK = 4096, THREADS = 32, HEAD = STACK * (THREADS + 1)
const PAGE = 65536, MOST = 32768, EDGE = 1e-6

/** Un árbol en su memoria: cuál es, dónde empieza y dónde están sus triángulos. */
export type Wide = { readonly memory: WebAssembly.Memory; readonly id: number; readonly root: number; readonly tris: number }
type Ray = (stack: number, root: number, first: number, tris: number, ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, ix: number, iy: number, iz: number, max: number) => number

const DEFS: Def[] = [{
  name: "blocked", takes: ["i32", "i32", "i32", "i32", "f64", "f64", "f64", "f64", "f64", "f64", "f64", "f64", "f64", "f64"], gives: "i32",
  body: ([stack, root, first, tris, ox, oy, oz, dx, dy, dz, ix, iy, iz, max], local) => {
    const sp = local("i32"), o = local("i32"), hit = local("i32"), t = local("i32"), end = local("i32"), many = local("i32"), O = [ox, oy, oz], D = [dx, dy, dz], INV = [ix, iy, iz]
    const vo = O.map(() => local("v128")), vi = O.map(() => local("v128")), vm = local("v128"), a = local("v128"), b = local("v128"), lo = local("v128"), hi = local("v128")
    /** Por cuáles de los hijos `k` y `k + 1` pasa el rayo, en dos bits. */
    const pair = (k: number): Code => [
      ...[0, 1, 2].map((c): Code => [
        set(a, v2.mul(v2.sub(v2.load32(get(o), c * 32 + k * 4), get(vo[c])), get(vi[c]))), set(b, v2.mul(v2.sub(v2.load32(get(o), c * 32 + 16 + k * 4), get(vo[c])), get(vi[c]))),
        c ? [set(lo, v2.max(get(lo), v2.min(get(a), get(b)))), set(hi, v2.min(get(hi), v2.max(get(a), get(b))))] : [set(lo, v2.min(get(a), get(b))), set(hi, v2.max(get(a), get(b)))],
      ]),
      v2.mask(v2.and(v2.and(v2.le(get(lo), get(hi)), v2.ge(get(hi), v2.splat(f64(0)))), v2.lt(get(lo), get(vm)))),
    ]
    // Möller–Trumbore: si corta el triángulo entre 0 y `max`
    const E1 = D.map(() => local("f64")), E2 = D.map(() => local("f64")), P = D.map(() => local("f64")), T = D.map(() => local("f64")), Q = D.map(() => local("f64")), inv = local("f64"), u = local("f64"), v = local("f64"), at = local("f64")
    const g = (l: Local[], k: number): Code => get(l[k]), dot = (p: Local[], q: Local[]): Code => f64.add(f64.add(f64.mul(g(p, 0), g(q, 0)), f64.mul(g(p, 1), g(q, 1))), f64.mul(g(p, 2), g(q, 2)))
    const cross = (to: Local[], p: Local[], q: Local[]): Code => [0, 1, 2].map((k) => set(to[k], f64.sub(f64.mul(g(p, (k + 1) % 3), g(q, (k + 2) % 3)), f64.mul(g(p, (k + 2) % 3), g(q, (k + 1) % 3)))))
    const triangle: Code = [
      ...[0, 1, 2].map((k) => [set(E1[k], f64.load32(get(t), 12 + k * 4)), set(E2[k], f64.load32(get(t), 24 + k * 4))]),
      cross(P, D, E2), set(inv, dot(E1, P)),
      when(i32.or(f64.le(get(inv), f64(-1e-300)), f64.ge(get(inv), f64(1e-300))), [
        set(inv, f64.div(f64(1), get(inv))), ...[0, 1, 2].map((k) => set(T[k], f64.sub(get(O[k]), f64.load32(get(t), k * 4)))), set(u, f64.mul(dot(T, P), get(inv))),
        when(i32.and(f64.ge(get(u), f64(-EDGE)), f64.le(get(u), f64(1 + EDGE))), [
          cross(Q, T, E1), set(v, f64.mul(dot(D, Q), get(inv))),
          when(i32.and(f64.ge(get(v), f64(-EDGE)), f64.le(f64.add(get(u), get(v)), f64(1 + EDGE))), [
            set(at, f64.mul(dot(E2, Q), get(inv))), when(i32.and(f64.gt(get(at), f64(0)), f64.lt(get(at), get(max))), leave(get(o))),
          ]),
        ]),
      ]),
    ]
    const kid = (k: number): Code => when(i32.and(get(hit), i32(1 << k)), [
      set(many, i32.load(get(o), MANY + k * 4)),
      when(i32.not(get(many)), [i32.store(get(sp), i32.load(get(o), KID + k * 4)), set(sp, i32.add(get(sp), i32(4)))]),
      when(i32.above(get(many), i32(0)), [
        set(t, i32.add(get(tris), i32.mul(i32.load(get(o), KID + k * 4), i32(TRI)))), set(end, i32.add(get(t), i32.mul(get(many), i32(TRI)))),
        loop(i32.lt(get(t), get(end)), [triangle, set(t, i32.add(get(t), i32(TRI)))]),
      ]),
    ])
    return [
      ...[0, 1, 2].map((c) => [set(vo[c], v2.splat(get(O[c]))), set(vi[c], v2.splat(get(INV[c])))]), set(vm, v2.splat(get(max))),
      i32.store(get(stack), get(root)), i32.store(get(stack), get(first), 4), set(sp, i32.add(get(stack), i32(8))), when(i32.not(get(first)), set(sp, i32.sub(get(sp), i32(4)))),
      loop(i32.lt(get(stack), get(sp)), [
        set(sp, i32.sub(get(sp), i32(4))), set(o, i32.load(get(sp))), set(hit, i32.or(pair(0), i32.shl(pair(2), i32(2)))),
        kid(0), kid(1), kid(2), kid(3),
      ]),
      i32(0),
    ]
  },
}]

let arena: { memory: WebAssembly.Memory; id: number } | null = null
onRest(() => void (arena = null), false)
/** Lo que ocupa una memoria que se quede de una vez para otra. */
const KEEP = 64e6

/** Desde dónde se puede escribir en ella. */
export const FIELD = HEAD
/** La memoria de los rayos, con sitio hasta `bytes`: quien la pide escribe encima del árbol que hubiera. */
export function fieldOf(bytes: number): WebAssembly.Memory {
  const pages = Math.ceil(bytes / PAGE)
  if (arena && arena.memory.buffer.byteLength > Math.max(KEEP, pages * PAGE * 4)) arena = null
  if (!arena) {
    const memory = new WebAssembly.Memory({ initial: pages, maximum: MOST, shared: true })
    arena = { memory, id: gid(memory) }
    owe(pages * PAGE)
  }
  const short = pages - arena.memory.buffer.byteLength / PAGE
  if (short > 0) (arena.memory.grow(short), owe(short * PAGE))
  return arena.memory
}

/** Pone un árbol (los nodos y los triángulos de un BVH) de cuatro en cuatro en la memoria de los rayos. Vale hasta que se ponga el siguiente. */
export function widen(F: Float32Array, I: Int32Array, T: Float32Array): Wide {
  // De cada nodo, sus hijos y, si aún caben, los hijos del mayor de ellos
  const kids: number[] = [], line = [0], size = (k: number): number => { const o = k * 8, x = F[o + 3] - F[o], y = F[o + 4] - F[o + 1], z = F[o + 5] - F[o + 2]; return x * y + y * z + z * x }
  for (let i = 0; i < line.length; i++) {
    const four = I[line[i] * 8 + 7] > 0 || !(I[line[i] * 8 + 6] > 0) ? [line[i]] : [I[line[i] * 8 + 6], I[line[i] * 8 + 6] + 1]
    while (four.length < 4) {
      let at = -1, most = -1
      for (let k = 0; k < four.length; k++) if (!I[four[k] * 8 + 7] && I[four[k] * 8 + 6] > 0) { const s = size(four[k]); if (s > most) (most = s), (at = k) }
      if (at < 0) break
      const l = I[four[at] * 8 + 6]
      four.splice(at, 1, l, l + 1)
    }
    for (let k = 0; k < 4; k++) {
      kids.push(k < four.length ? four[k] : -1)
      if (k < four.length && !I[four[k] * 8 + 7]) line.push(four[k])
    }
  }
  const nodes = kids.length / 4, tris = HEAD + nodes * NODE, memory = fieldOf(tris + T.byteLength), { buffer } = memory, W = new Float32Array(buffer, HEAD, (nodes * NODE) / 4), J = new Int32Array(buffer, HEAD, (nodes * NODE) / 4)
  new Float32Array(buffer, tris, T.length).set(T)
  for (let n = 0, next = 1; n < nodes; n++) for (let k = 0; k < 4; k++) {
    const at = (n * NODE) / 4 + k, i = kids[n * 4 + k], o = i * 8
    if (i < 0) {
      J[at + MANY / 4] = -1
      continue
    }
    for (let c = 0; c < 3; c++) {
      W[at + c * 8] = F[o + c]
      W[at + c * 8 + 4] = F[o + c + 3]
    }
    const many = I[o + 7]
    J[at + MANY / 4] = many > 0 ? many : 0
    J[at + KID / 4] = many > 0 ? I[o + 6] : HEAD + next++ * NODE
  }
  return { memory, id: arena!.id, root: HEAD, tris }
}

type Engine = { id: number; memory: WebAssembly.Memory; stack: number; blocked: Ray }
/** Los de las memorias con las que ha trabajado este hilo hace menos. Con dos bastan: rara vez hay más de uno llamando al corro. */
let engines: Engine[] = []
const drop = (e: Engine): void => void Atomics.and(new Int32Array(e.memory.buffer, 0, 1), 0, ~(1 << (e.stack / STACK - 1)))
onRest(() => { engines.forEach(drop); engines = [] })
function engineOf({ memory, id }: Wide): Engine {
  const known = engines.find((e) => e.id === id)
  if (known) return known
  // Una pila que no tenga nadie
  const taken = new Int32Array(memory.buffer, 0, 1)
  let here = 0
  while (here < THREADS && Atomics.or(taken, 0, 1 << here) & (1 << here)) here++
  if (here === THREADS) throw new Error("demasiados hilos para un árbol")
  if (engines.length > 1) drop(engines.shift()!)
  const e = { id, memory, stack: STACK * (here + 1), blocked: new WebAssembly.Instance(assemble(DEFS, MOST), { m: { m: memory } }).exports.blocked as unknown as Ray }
  engines.push(e)
  return e
}
/**
 * Con qué preguntar en este hilo si hay algo entre un punto y lo que tiene a `max` hacia una dirección. Devuelve en qué nodo lo hay, o 0. `first`: por qué nodo
 * empezar: el que contestó a una pregunta parecida, que suele volver a servir, él o los triángulos de al lado. Da lo mismo por dónde se empiece.
 */
export function rays(w: Wide): (first: number, ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, max: number) => number {
  const { stack, blocked } = engineOf(w), { root, tris } = w, over = (d: number): number => (Math.abs(d) < 1e-300 ? 1e300 : 1 / d)
  return (first, ox, oy, oz, dx, dy, dz, max) => blocked(stack, root, first, tris, ox, oy, oz, dx, dy, dz, over(dx), over(dy), over(dz), max)
}
