// Alisar pesos por la malla: cada vértice toma la media de los de sus vecinos y se queda con los huesos que más pesan. Son decenas de vueltas sobre cientos de
// miles de vértices: se hace en WebAssembly (math/wasm.ts), con las mismas cuentas y en el mismo orden que `blender` (pulls.ts), y sale lo mismo hasta el último bit.
//
// Las listas viven en la memoria de los rayos (query/wide.ts), que para entonces ya han acabado: los hilos del corro las ven y no ocupan más.

import { type Code, type Def, type Local, assemble, f32, f64, get, i32, loop, set, when } from "../math/wasm.ts"
import { FIELD, fieldOf } from "../query/wide.ts"
import { NEAR } from "./pulls.ts"

/** Cuántos pueden trabajar a la vez. */
const HANDS = 32
const PAGES = 32768, OUT = 4 * NEAR
type Ease = (line: number, at: number, end: number, step: number, deg: number, adj: number, cb: number, cw: number, cs: number, B: number, W: number, S: number, acc: number, seen: number, share: number) => void

const DEFS: Def[] = [{
  // De los vértices `at` a `end` (de `step` en `step`; los que diga `line`, o ellos mismos), lo suyo por `share` y el resto a partes iguales de sus vecinos
  name: "ease", takes: [...Array<"i32">(14).fill("i32"), "f64"],
  body: ([line, at, end, step, deg, adj, cb, cw, cs, B, W, S, acc, seen, share], local) => {
    const v = local("i32"), j = local("i32"), last = local("i32"), who = local("i32"), k = local("i32"), stop = local("i32"), b = local("i32"), many = local("i32"), q = local("i32"), t = local("i32")
    const part = local("f64"), tot = local("f64"), x = local("f64"), w = local("f64"), all = local("f64"), small = local("f32")
    const plus = (p: Local, n: Code): Code => i32.add(get(p), n), step4 = (l: Local, n = 4): Code => set(l, i32.add(get(l), i32(n))), times = (l: Local, n: number): Code => i32.mul(get(l), i32(n)), accAt = (bone: Code): Code => i32.add(get(acc), i32.mul(bone, i32(8)))
    /** Suma lo de un vértice (`who`) por `part`. Van seguidos y de más a menos: detrás de un hueco no hay nada. */
    const take: Code = [
      set(tot, f64.load(plus(cs, times(who, 8)))),
      when(f64.gt(get(tot), f64(0)), [
        set(k, times(who, OUT)), set(stop, plus(k, i32(OUT))),
        loop(i32.lt(get(k), get(stop)), [
          set(b, i32.load(plus(cb, get(k)))), set(w, f64.div(f64.mul(get(part), f64.load32(plus(cw, get(k)))), get(tot))),
          i32.if(i32.above(i32(0), get(b)), set(k, get(stop)), [
            when(f64.gt(get(w), f64(0)), [
              set(q, accAt(get(b))), set(x, f64.load(get(q))),
              when(f64.eq(get(x), f64(0)), [i32.store(plus(seen, times(many, 4)), get(b)), set(many, plus(many, i32(1)))]),
              f64.store(get(q), f64.add(get(x), get(w))),
            ]),
            step4(k),
          ]),
        ]),
      ]),
    ]
    return loop(i32.ne(get(at), get(end)), [
      set(v, get(at)), when(get(line), set(v, i32.load(plus(line, times(at, 4))))), set(many, i32(0)),
      set(j, i32.load(plus(deg, times(v, 4)))), set(last, i32.load(plus(deg, times(v, 4)), 4)),
      when(f64.gt(get(share), f64(0)), [set(part, get(share)), set(who, get(v)), take]),
      set(part, f64.div(f64.sub(f64(1), get(share)), f64.from(i32.sub(get(last), get(j))))),
      set(j, plus(adj, times(j, 4))), set(last, plus(adj, times(last, 4))),
      loop(i32.lt(get(j), get(last)), [set(who, i32.load(get(j))), take, step4(j)]),
      when(get(many), [
        // De más a menos, y a igualdad en el orden en que han salido
        set(last, plus(seen, times(many, 4))), set(j, plus(seen, i32(4))),
        loop(i32.lt(get(j), get(last)), [
          set(t, i32.load(get(j))), set(x, f64.load(accAt(get(t)))), set(k, get(j)),
          loop(i32.if1(i32.lt(get(seen), get(k)), f64.lt(f64.load(accAt(i32.load(i32.sub(get(k), i32(4))))), get(x)), i32(0)), [i32.store(get(k), i32.load(i32.sub(get(k), i32(4)))), set(k, i32.sub(get(k), i32(4)))]),
          i32.store(get(k), get(t)), step4(j),
        ]),
        set(all, f64(0)), set(k, times(v, OUT)), set(stop, plus(k, i32(OUT))), set(j, get(seen)),
        loop(i32.lt(get(k), get(stop)), [
          set(b, i32(-1)), set(small, f32(0)),
          when(i32.lt(get(j), get(last)), [set(b, i32.load(get(j))), set(small, f32.from(f64.load(accAt(get(b)))))]),
          i32.store(plus(B, get(k)), get(b)), f32.store(plus(W, get(k)), get(small)), set(all, f64.add(get(all), f64.of(get(small)))), step4(k), step4(j),
        ]),
        f64.store(plus(S, times(v, 8)), get(all)),
        set(j, get(seen)), loop(i32.lt(get(j), get(last)), [f64.store(accAt(i32.load(get(j))), f64(0)), step4(j)]),
      ]),
      set(at, plus(at, get(step))),
    ])
  },
}]

/** Dónde está cada lista en la memoria. */
type Spots = { readonly [name in "hands" | "acc" | "deg" | "adj" | "bone" | "pull" | "bone2" | "pull2" | "sum" | "sum2" | "line"]: number }
/** Las listas de un alisado. `sum`: lo que suman los pesos de cada vértice, que lo leen todos sus vecinos. */
export type Bench = {
  readonly memory: WebAssembly.Memory; readonly spots: Spots; readonly bones: number; readonly nv: number
  readonly deg: Uint32Array; readonly adj: Uint32Array; readonly bone: Int32Array; readonly pull: Float32Array; readonly bone2: Int32Array; readonly pull2: Float32Array; readonly sum: Float64Array; readonly line: Uint32Array
}
/** Sitio para alisar `nv` vértices con `links` vecinos entre todos. Vale hasta que se ponga otro árbol o se alise otra malla. */
export function benchFor(nv: number, links: number, bones: number): Bench {
  let end = FIELD
  const put = (bytes: number): number => { const at = end; end += Math.ceil(bytes / 8) * 8; return at }
  const spots: Spots = { hands: put(4), acc: put(HANDS * bones * 16), deg: put((nv + 1) * 4), adj: put(links * 4), bone: put(nv * OUT), pull: put(nv * OUT), bone2: put(nv * OUT), pull2: put(nv * OUT), sum: put(nv * 8), sum2: put(nv * 8), line: put(nv * 4) }
  const memory = fieldOf(end), { buffer } = memory
  new Uint8Array(buffer, FIELD, spots.bone - FIELD).fill(0)
  return {
    memory, spots, bones, nv, deg: new Uint32Array(buffer, spots.deg, nv + 1), adj: new Uint32Array(buffer, spots.adj, links), bone: new Int32Array(buffer, spots.bone, nv * NEAR), pull: new Float32Array(buffer, spots.pull, nv * NEAR),
    bone2: new Int32Array(buffer, spots.bone2, nv * NEAR), pull2: new Float32Array(buffer, spots.pull2, nv * NEAR), sum: new Float64Array(buffer, spots.sum, nv), line: new Uint32Array(buffer, spots.line, nv),
  }
}

let code: WebAssembly.Module | null = null
const known = new WeakMap<WebAssembly.Memory, Ease>()
function easeIn(memory: WebAssembly.Memory): Ease {
  let ease = known.get(memory)
  if (!ease) known.set(memory, (ease = new WebAssembly.Instance((code ??= assemble(DEFS, PAGES)), { m: { m: memory } }).exports.ease as unknown as Ease))
  return ease
}
/** Con un sitio para sus sumas que no use nadie más. */
function withRoom({ memory, spots, bones }: Pick<Bench, "memory" | "spots" | "bones">, work: (ease: Ease, acc: number, seen: number) => void): void {
  const taken = new Int32Array(memory.buffer, spots.hands, 1)
  let hand = 0
  while (Atomics.or(taken, 0, 1 << hand) & (1 << hand)) hand = (hand + 1) % HANDS
  try {
    const acc = spots.acc + hand * bones * 16
    work(easeIn(memory), acc, acc + bones * 8)
  } finally {
    Atomics.and(taken, 0, ~(1 << hand))
  }
}

/** Alisa los primeros `count` vértices de `line` entre ellos y con sus vecinos, `turns` vueltas: una hacia un lado y otra hacia el otro. */
export function settleLine(b: Bench, count: number, turns: number): void {
  const { line, deg, adj, bone, pull, sum } = b.spots
  withRoom(b, (ease, acc, seen) => {
    for (let k = 0; k < turns; k++) ease(line, k % 2 ? count - 1 : 0, k % 2 ? -1 : count, k % 2 ? -1 : 1, deg, adj, bone, pull, sum, bone, pull, sum, acc, seen, 0)
  })
}

export type SoftTask = Pick<Bench, "memory" | "spots" | "bones"> & { /** Qué vuelta es: en las impares se lee de donde se escribía. */ turn: Int32Array }
/** Una vuelta de suavizado sobre la malla: cada vértice se acerca a la media de sus vecinos. */
export function soften(t: SoftTask, start: number, end: number): void {
  const { deg, adj, bone, pull, sum, bone2, pull2, sum2 } = t.spots, { buffer } = t.memory, odd = t.turn[0] & 1, [cb, cw, cs, B, W, S] = odd ? [bone2, pull2, sum2, bone, pull, sum] : [bone, pull, sum, bone2, pull2, sum2]
  new Int32Array(buffer, B, end * NEAR).fill(-1, start * NEAR)
  new Float32Array(buffer, W, end * NEAR).fill(0, start * NEAR)
  new Float64Array(buffer, S, end).fill(0, start)
  withRoom(t, (ease, acc, seen) => ease(0, start, end, 1, deg, adj, cb, cw, cs, B, W, S, acc, seen, 0.5))
}
