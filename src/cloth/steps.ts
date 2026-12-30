// Los pasos de una tela, en WebAssembly (math/wasm.ts): miles de dobleces e hilos que se resuelven uno detrás de otro, cien o mil veces. Cada vértice va en
// cuatro números de 32 bits (x, y, z y lo ligero que es: 0, no se mueve), alrededor del centro de la tela para no perder precisión. Lo que hay que hacer va en
// listas seguidas, en el orden en que se hace, con la dirección de cada vértice ya puesta.
//
// Aquí solo están las cuentas. Qué se calcula y por qué, en solver.ts.

import { onRest } from "../core/rest.ts"
import { type Code, type Def, type Local, assemble, each, f32, get, i32, set, v4, when } from "../math/wasm.ts"

/** Bytes de cada cosa en su lista: un vértice, un doblez, un hilo, una pareja de capas, la mitad de una arista que toca, un punto que toca, una correa, un triángulo y algo sujeto. */
export const VERT = 16, BEND = 64, EDGE = 24, PAIR = 8, MID = 24, TOUCH = 20, TETHER = 12, FACE = 12, PIN = 36
const XYZ = v4.bits(-1, -1, -1, 0)

/** x·x + y·y + z·z de un vector ya multiplicado. */
const sum3 = (v: Local): Code => f32.add(f32.add(v4.lane(get(v), 0), v4.lane(get(v), 1)), v4.lane(get(v), 2))
/** a × b. */
const cross = (a: Local, b: Local): Code => v4.sub(v4.mul(v4.turn(a, 1, 2, 0, 3), v4.turn(b, 2, 0, 1, 3)), v4.mul(v4.turn(a, 2, 0, 1, 3), v4.turn(b, 1, 2, 0, 3)))

const DEFS: Def[] = [
  { // Lo sujeto, a su sitio: de dónde sale y cuánto se mueve
    name: "pins", takes: ["i32", "i32", "f32"],
    body: ([at, end, ease]) => each(at, end, PIN, v4.store(i32.load(get(at)), v4.add(v4.load(get(at), 4), v4.mul(v4.load(get(at), 20), v4.splat(get(ease)))))),
  },
  { // Seis veces el volumen que encierran los triángulos
    name: "volume", takes: ["i32", "i32"], gives: "f32",
    body: ([at, end], local) => {
      const b = local("v128"), c = local("v128"), t = local("v128"), all = local("f32")
      return [each(at, end, FACE, [set(b, v4.load(i32.load(get(at), 4))), set(c, v4.load(i32.load(get(at), 8))), set(t, v4.mul(v4.load(i32.load(get(at))), cross(b, c))), set(all, f32.add(get(all), sum3(t)))]), get(all)]
    },
  },
  { // La presión de dentro, sobre la velocidad (que está `toV` bytes más allá)
    name: "inflate", takes: ["i32", "i32", "i32", "f32"],
    body: ([at, end, toV, push], local) => {
      const a = local("v128"), b = local("v128"), c = local("v128"), n = local("v128"), p = local("i32")
      const give = (k: number): Code => [set(p, i32.load(get(at), k * 4)), v4.store(i32.add(get(p), get(toV)), v4.add(v4.load(i32.add(get(p), get(toV))), v4.mul(get(n), v4.spread(get(p), 12))))]
      return each(at, end, FACE, [set(a, v4.load(i32.load(get(at)))), set(b, v4.sub(v4.load(i32.load(get(at), 4)), get(a))), set(c, v4.sub(v4.load(i32.load(get(at), 8)), get(a))), set(n, v4.and(v4.mul(cross(b, c), v4.splat(get(push))), XYZ)), give(0), give(1), give(2)])
    },
  },
  { // Un paso de caída: apunta dónde estaba y lo mueve lo que lleva, con tope
    name: "advance", takes: ["i32", "i32", "i32", "i32", "f32", "f32", "f32", "f32", "f32", "f32"],
    body: ([at, end, toV, toQ, gx, gy, gz, dt, drag, most], local) => {
      const g = local("v128"), x = local("v128"), v = local("v128"), t = local("v128"), l2 = local("f32"), m2 = local("f32")
      return [
        set(g, v4.put(v4.put(v4.put(v4(0, 0, 0, 0), 0, get(gx)), 1, get(gy)), 2, get(gz))), set(m2, f32.mul(get(most), get(most))),
        each(at, end, VERT, [
          set(x, v4.load(get(at))), v4.store(i32.add(get(at), get(toQ)), get(x)),
          set(v, v4.mul(v4.add(v4.load(i32.add(get(at), get(toV))), get(g)), v4.splat(get(drag)))), set(t, v4.mul(get(v), get(v))), set(l2, sum3(t)),
          when(f32.gt(get(l2), get(m2)), set(v, v4.mul(get(v), v4.splat(f32.div(get(most), f32.sqrt(get(l2))))))),
          v4.store(get(at), v4.add(get(x), v4.and(v4.and(v4.mul(get(v), v4.splat(get(dt))), XYZ), v4.gt(v4.splat(v4.lane(get(x), 3)), v4(0, 0, 0, 0))))),
        ]),
      ]
    },
  },
  { // Dobleces: cuatro vértices, lo que cuenta cada uno, lo que se mueve y hacia dónde se curva por sí misma (nada, si no recuerda sus pliegues)
    name: "bends", takes: ["i32", "i32"],
    body: ([at, end], local) => {
      const p = [0, 1, 2, 3].map(() => local("i32")), x = [0, 1, 2, 3].map(() => local("v128")), v = local("v128"), part = (k: number): Code => v4.mul(get(x[k]), v4.spread(get(at), 16 + k * 4))
      return each(at, end, BEND, [
        ...p.flatMap((q, k) => [set(q, i32.load(get(at), k * 4)), set(x[k], v4.load(get(q)))]),
        set(v, v4.and(v4.sub(v4.add(v4.add(part(0), part(1)), v4.add(part(2), part(3))), v4.load(get(at), 48)), XYZ)),
        ...p.map((q, k) => v4.store(get(q), v4.add(get(x[k]), v4.mul(get(v), v4.spread(get(at), 32 + k * 4))))),
      ])
    },
  },
  { // Hilos: cada uno tira de sus dos extremos hasta lo que mide
    name: "threads", takes: ["i32", "i32"],
    body: ([at, end], local) => {
      const a = local("i32"), b = local("i32"), x = local("v128"), y = local("v128"), d = local("v128"), t = local("v128"), l = local("f32"), k = local("f32")
      return each(at, end, EDGE, [
        set(a, i32.load(get(at))), set(b, i32.load(get(at), 4)), set(x, v4.load(get(a))), set(y, v4.load(get(b))), set(d, v4.and(v4.sub(get(x), get(y)), XYZ)), set(t, v4.mul(get(d), get(d))),
        set(l, f32.max(f32.sqrt(sum3(t)), f32(1e-9))), set(k, f32.div(f32.sub(f32.load(get(at), 8), get(l)), f32.mul(f32.load(get(at), 12), get(l)))),
        v4.store(get(a), v4.add(get(x), v4.mul(get(d), v4.splat(f32.mul(get(k), f32.load(get(at), 16)))))),
        v4.store(get(b), v4.sub(get(y), v4.mul(get(d), v4.splat(f32.mul(get(k), f32.load(get(at), 20)))))),
      ])
    },
  },
  { // Correas: nada se aleja de donde cuelga más de lo que mide la tela hasta allí
    name: "tethers", takes: ["i32", "i32"],
    body: ([at, end], local) => {
      const a = local("i32"), h = local("v128"), d = local("v128"), t = local("v128"), l2 = local("f32"), most = local("f32")
      return each(at, end, TETHER, [
        set(a, i32.load(get(at))), set(h, v4.load(i32.load(get(at), 4))), set(d, v4.and(v4.sub(v4.load(get(a)), get(h)), XYZ)), set(t, v4.mul(get(d), get(d))), set(l2, sum3(t)), set(most, f32.load(get(at), 8)),
        when(f32.gt(get(l2), f32.mul(get(most), get(most))), v4.store(get(a), v4.put(v4.add(get(h), v4.mul(get(d), v4.splat(f32.div(get(most), f32.sqrt(get(l2)))))), 3, f32.load(get(a), 12)))),
      ])
    },
  },
  { // Dos capas de la misma tela no se acercan a menos de `far`
    name: "layers", takes: ["i32", "i32", "f32"],
    body: ([at, end, far], local) => {
      const a = local("i32"), b = local("i32"), x = local("v128"), y = local("v128"), d = local("v128"), t = local("v128"), l2 = local("f32"), k = local("f32"), w = local("f32")
      return each(at, end, PAIR, [
        set(a, i32.load(get(at))), set(b, i32.load(get(at), 4)), set(x, v4.load(get(a))), set(y, v4.load(get(b))), set(d, v4.and(v4.sub(get(x), get(y)), XYZ)), set(t, v4.mul(get(d), get(d))), set(l2, sum3(t)), set(w, f32.add(f32.load(get(a), 12), f32.load(get(b), 12))),
        when(f32.lt(get(l2), f32.mul(get(far), get(far))), when(f32.gt(f32.mul(get(l2), get(w)), f32(1e-14)), [
          set(l2, f32.sqrt(get(l2))), set(k, f32.div(f32.mul(f32.sub(get(far), get(l2)), f32(0.5)), f32.mul(get(l2), get(w)))),
          v4.store(get(a), v4.add(get(x), v4.mul(get(d), v4.splat(f32.mul(get(k), f32.load(get(a), 12)))))),
          v4.store(get(b), v4.sub(get(y), v4.mul(get(d), v4.splat(f32.mul(get(k), f32.load(get(b), 12)))))),
        ])),
      ])
    },
  },
  { // La mitad de una arista contra el plano de lo que toca (hacia dónde mira y dónde está, ya separado)
    name: "mids", takes: ["i32", "i32"],
    body: ([at, end], local) => {
      const a = local("i32"), b = local("i32"), n = local("v128"), t = local("v128"), deep = local("f32"), w = local("f32")
      return each(at, end, MID, [
        set(a, i32.load(get(at))), set(b, i32.load(get(at), 4)), set(n, v4.load(get(at), 8)), set(t, v4.mul(v4.add(v4.load(get(a)), v4.load(get(b))), get(n))), set(deep, f32.sub(v4.lane(get(n), 3), f32.mul(sum3(t), f32(0.5)))), set(w, f32.add(f32.load(get(a), 12), f32.load(get(b), 12))),
        when(f32.gt(get(deep), f32(0)), when(f32.gt(get(w), f32(0)), [
          set(n, v4.and(get(n), XYZ)), set(deep, f32.div(f32.add(get(deep), get(deep)), get(w))),
          v4.store(get(a), v4.add(v4.load(get(a)), v4.mul(get(n), v4.splat(f32.mul(get(deep), f32.load(get(a), 12)))))),
          v4.store(get(b), v4.add(v4.load(get(b)), v4.mul(get(n), v4.splat(f32.mul(get(deep), f32.load(get(b), 12)))))),
        ])),
      ])
    },
  },
  { // Lo que toca algo sale, y roza: si resbala poco, se queda clavado
    name: "touches", takes: ["i32", "i32", "i32", "f32"],
    body: ([at, end, toQ, friction], local) => {
      const a = local("i32"), n = local("v128"), x = local("v128"), m = local("v128"), t = local("v128"), deep = local("f32"), l = local("f32")
      return each(at, end, TOUCH, [
        set(a, i32.load(get(at))), set(n, v4.load(get(at), 4)), set(x, v4.load(get(a))), set(t, v4.mul(get(x), get(n))), set(deep, f32.sub(v4.lane(get(n), 3), sum3(t))),
        when(f32.gt(get(deep), f32(0)), [
          set(n, v4.and(get(n), XYZ)), set(x, v4.add(get(x), v4.mul(get(n), v4.splat(get(deep))))),
          set(m, v4.and(v4.sub(get(x), v4.load(i32.add(get(a), get(toQ)))), XYZ)), set(t, v4.mul(get(m), get(n))), set(m, v4.sub(get(m), v4.mul(get(n), v4.splat(sum3(t))))), set(t, v4.mul(get(m), get(m))), set(l, f32.sqrt(sum3(t))),
          when(f32.gt(get(l), f32(1e-10)), set(x, v4.sub(get(x), v4.mul(get(m), v4.splat(f32.min(f32(1), f32.div(f32.mul(get(friction), get(deep)), get(l)))))))),
          v4.store(get(a), get(x)),
        ]),
      ])
    },
  },
  { // La velocidad que ha llevado de verdad
    name: "settle", takes: ["i32", "i32", "i32", "i32", "f32"],
    body: ([at, end, toV, toQ, per]) => each(at, end, VERT, v4.store(i32.add(get(at), get(toV)), v4.mul(v4.sub(v4.load(get(at)), v4.load(i32.add(get(at), get(toQ)))), v4.splat(get(per))))),
  },
]

type Range = [at: number, end: number]
export type Steps = {
  pins: (...r: [...Range, ease: number]) => void
  volume: (...r: Range) => number
  inflate: (...r: [...Range, toV: number, push: number]) => void
  advance: (...r: [...Range, toV: number, toQ: number, gx: number, gy: number, gz: number, dt: number, drag: number, most: number]) => void
  bends: (...r: Range) => void
  threads: (...r: Range) => void
  tethers: (...r: Range) => void
  layers: (...r: [...Range, far: number]) => void
  mids: (...r: Range) => void
  touches: (...r: [...Range, toQ: number, friction: number]) => void
  settle: (...r: [...Range, toV: number, toQ: number, per: number]) => void
}

const PAGE = 65536, MOST = 32768, KEEP = 96e6
let ready: { memory: WebAssembly.Memory; steps: Steps } | null = null
onRest(() => void (ready = null), false)

/** La memoria de una simulación y sus pasos. `bytes`: cuánta hace falta. Se aprovecha la de la anterior: las dos a la vez no pueden estar. */
export function machine(bytes: number): { buffer: SharedArrayBuffer; steps: Steps } {
  const pages = Math.ceil(bytes / PAGE) + 1
  if (ready && ready.memory.buffer.byteLength > Math.max(KEEP, pages * PAGE * 4)) ready = null
  if (!ready) {
    const memory = new WebAssembly.Memory({ initial: Math.max(1, pages), maximum: MOST, shared: true })
    ready = { memory, steps: new WebAssembly.Instance(assemble(DEFS, MOST), { m: { m: memory } }).exports as unknown as Steps }
  }
  const short = pages - ready.memory.buffer.byteLength / PAGE
  if (short > 0) ready.memory.grow(short)
  return { buffer: ready.memory.buffer as unknown as SharedArrayBuffer, steps: ready.steps }
}
