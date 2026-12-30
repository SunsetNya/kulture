// Desde dentro de una cabeza de arcilla, por dónde sale cada rayo: donde toca va un vértice (head.ts). Cada columna de la malla es cosa suya, así que
// se reparten entre los hilos del corro (side/pool.ts).

import { type Vec3, v3 } from "../math/vec.ts"
import { type ClayDef, type Compiled, compileClay, evalClay, nearby } from "../clay/sdf.ts"

/** Lo que mide la arcilla en un punto, mirando solo las piezas que llegan a su rincón (cubos de 8 mm, que se apuntan). */
function local(clay: Compiled[]): (p: Vec3) => number {
  const SIDE = 0.008, half = (SIDE * Math.sqrt(3)) / 2 + 1e-9, cells = new Map<number, Compiled[]>()
  // Un rayo pregunta muchas veces seguidas en el mismo rincón
  let last = NaN, near: Compiled[] | undefined
  return (p) => {
    const i = Math.floor(p[0] / SIDE), j = Math.floor(p[1] / SIDE), k = Math.floor(p[2] / SIDE), id = ((i + 512) * 1024 + j + 512) * 1024 + k + 512
    if (id === last) return evalClay(near!, p[0], p[1], p[2])
    last = id
    near = cells.get(id)
    if (!near) { const got = nearby(clay, (i + 0.5) * SIDE, (j + 0.5) * SIDE, (k + 0.5) * SIDE, half); cells.set(id, (near = got.hasAdd ? got.near : clay)) }
    return evalClay(near, p[0], p[1], p[2])
  }
}
/** Una arcilla y su nombre: el que dan sus piezas. */
export type Lump = { def: ClayDef; key: string }
let made: { key: string; sdf: (p: Vec3) => number } | null = null
/** Lo que mide esa arcilla. Cada hilo guarda la última, con los rincones ya mirados. */
export function lumpAt({ def, key }: Lump): (p: Vec3) => number {
  if (made?.key !== key) made = { key, sdf: local(compileClay(def)) }
  return made.sdf
}

const clamp = (x: number, a: number, b: number): number => (x < a ? a : x > b ? b : x), smooth = (x: number): number => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x)), mix = (a: number, b: number, t: number): number => a + (b - a) * t
const mixed = (a: Vec3, b: Vec3, t: number): Vec3 => [mix(a[0], b[0], t), mix(a[1], b[1], t), mix(a[2], b[2], t)]
/** Hacia dónde mira una columna (ángulo `a`) a una altura (ángulo `e`). */
export const dirOf = (a: number, e: number): Vec3 => [Math.sin(a) * Math.cos(e), -Math.cos(a) * Math.cos(e), Math.sin(e)]
/** Desde dentro hacia fuera, dónde se sale de la arcilla. `near`: por dónde se espera. */
export function cast(sdf: (p: Vec3) => number, o: Vec3, d: Vec3, near = 0.09): Vec3 {
  const at = (t: number): Vec3 => [o[0] + d[0] * t, o[1] + d[1] * t, o[2] + d[2] * t]
  let a = Math.max(0, near - 0.006), b = near + 0.006
  let fa = sdf(at(a)), fb = fa > 0 ? 0 : sdf(at(b))
  if (fa > 0 || fb < 0) { a = 0; b = 0.004; while (b < 0.4 && sdf(at(b)) < 0) (a = b), (b += 0.004); fa = sdf(at(a)); fb = sdf(at(b)) }
  for (let i = 0; i < 24 && b - a > 1e-7; i++) {
    const m = i % 3 === 2 ? (a + b) / 2 : clamp(a + ((b - a) * fa) / (fa - fb || 1), a + (b - a) * 0.05, b - (b - a) * 0.05), q = sdf(at(m))
    if (q < 0) (a = m), (fa = q)
    else (b = m), (fb = q)
  }
  return at((a + b) / 2)
}

export type ColumnsTask = {
  lump: Lump
  /** El centro de la cabeza, de donde salen los rayos. */
  C: Vec3
  /** Las columnas que se hacen, el ángulo de cada una de las que hay, y el de cada guía en cada columna, guía a guía. */
  which: Int32Array
  cols: Float64Array
  guides: Float64Array
  /** De cada fila que se hace: qué es (0, piel; 1, cuello; 2, nada), entre qué guías va y a cuánto de la primera. */
  kind: Uint8Array
  seg: Int32Array
  t: Float64Array
  /** Hasta qué altura baja el cuello, cuánto mide (en milímetros), y qué fila es la primera de sus anillos. */
  low: { z: number; long: number; row: number }
  /** Tres números por punto, columna a columna. */
  out: Float64Array
}
/** Los puntos de las columnas `from` a `to`. */
export function castColumns({ lump, C, which, cols, guides, kind, seg, t, low, out }: ColumnsTask, from: number, to: number): void {
  const sdf = lumpAt(lump), N = cols.length, M = kind.length, axis = (z: number): Vec3 => [0, mix(0.020, 0.036, clamp((-0.046 - z) / low.long / 0.001, 0, 1.2)), z]
  for (let i = from; i < to; i++) {
    const c = which[i], a = cols[c]
    let last = 0.1, up: Vec3 = [0, 0, 0], under = 0
    for (let r = 0; r < M; r++) {
      if (kind[r] === 2) continue
      if (kind[r] === 0) {
        const g = seg[r] * N + c
        up = cast(sdf, C, dirOf(a, t[r] === 0 ? guides[g] : mix(guides[g], guides[g + N], t[r])), last)
        last = v3.dist(up, C)
      } else {
        // Anillos del cuello: cada columna baja recta desde donde la deja la mandíbula, y el rayo sale de plano desde su eje
        const z = mix(under, low.z, t[r] ** 1.15), k = smooth(t[r] / 0.12), o = mixed(C, axis(z), k), goal = v3.norm(mixed(dirOf(a, guides[12 * N + c]), dirOf(a, 0), k)), near = v3.dist(up, o)
        up = cast(sdf, o, k < 1 ? v3.norm([goal[0], goal[1], (z - o[2]) / Math.max(0.02, near)]) : dirOf(a, 0), Math.max(0.02, near))
      }
      if (r === low.row) under = up[2]
      out.set(up, (i * M + r) * 3)
    }
  }
}
