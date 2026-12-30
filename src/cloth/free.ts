// Sacar una pieza rellena de lo que tenga metido antes de soltarla. A una tela que empieza dentro de algo cada punto la empuja hacia la cara que tiene más cerca:
// a unos, por donde vino; a otros, por detrás. El cojín se desgarraba y cruzaba el respaldo.

import type { Vec3 } from "../math/vec.ts"
import { type Collider, DEPTH, nearestOf } from "./collider.ts"

/** Los puntos con los que se busca la salida, por fuera y por dentro. Encontrada, se comprueba con todos. */
const SPOTS = 300
/**
 * Cuánto hay que moverla, entera, para que no empiece dentro de nada: el camino más corto de los que marcan las caras que la tocan, de un tirón o en dos (de un
 * asiento y de su respaldo se sale hacia arriba y hacia delante). null si no hay ninguno más corto que `most`. `x`: sus vértices; `twins`: parejas de uno y otro
 * lado, entre las que se mira también por dentro (una tabla fina no pilla ningún vértice).
 */
export function wayOut(c: Collider, x: ArrayLike<number>, twins: readonly (readonly [number, number])[], gap: number, most: number): Vec3 | null {
  const all = Array.from(x), few: number[] = [], out = new Float64Array(6), nv = x.length / 3, skip = Math.max(1, Math.floor(nv / SPOTS)), hop = Math.max(1, Math.floor((3 * twins.length) / SPOTS))
  for (let i = 0; i < nv; i += skip) few.push(x[i * 3], x[i * 3 + 1], x[i * 3 + 2])
  for (let i = 0; i < twins.length; i += hop) {
    const [a, b] = twins[i]
    for (const t of [0.25, 0.5, 0.75]) for (let k = 0; k < 3; k++) few.push(x[a * 3 + k] * (1 - t) + x[b * 3 + k] * t)
  }
  /** Lo que le falta por salir yendo hacia `d` desde `at`. `only`: contando solo las caras que miran más o menos hacia ahí. `seen`: apunta hacia dónde miran. */
  const left = (spots: readonly number[], at: Vec3, d: Vec3, only: boolean, seen?: Vec3[]): number => {
    let need = 0
    for (let i = 0; i < spots.length; i += 3) {
      if (!nearestOf(c, spots[i] + at[0], spots[i + 1] + at[1], spots[i + 2] + at[2], most, out, 0) || DEPTH[0] >= 0) continue
      const n: Vec3 = [out[3], out[4], out[5]], along = n[0] * d[0] + n[1] * d[1] + n[2] * d[2]
      if (seen && seen.length < 8 && !seen.some((q) => q[0] * n[0] + q[1] * n[1] + q[2] * n[2] > 0.97)) seen.push(n)
      if (!only || along > 0.5) need = Math.max(need, (gap - DEPTH[0]) / Math.max(0.3, along))
    }
    return need
  }
  /** Va hacia `d` hasta estar fuera. De una vez no basta: al salir de una cosa puede entrar en otra. */
  const go = (spots: readonly number[], from: Vec3, d: Vec3, only: boolean, room: number): Vec3 | null => {
    let at = from
    for (let k = 0, s = 0; k < 24; k++) {
      const more = left(spots, at, d, only)
      if (!more) return at
      if ((s += more) > room) return null
      at = [at[0] + d[0] * more, at[1] + d[1] * more, at[2] + d[2] * more]
    }
    return null
  }
  const zero: Vec3 = [0, 0, 0], ways: Vec3[] = [[0, 0, 1]], long = (v: Vec3): number => Math.sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2])
  // Con las dos listas, aunque ya se sepa que está metida: hacen falta todas las caras que la tocan
  const inner = left(few, zero, ways[0], false, ways), outer = left(all, zero, ways[0], false, ways)
  if (!inner && !outer) return zero
  let best: Vec3 | null = null
  const check = (at: Vec3 | null, d: Vec3): void => {
    if (!at || (best && long(at) >= long(best))) return
    const end = go(all, at, d, false, most)
    if (end && (!best || long(end) < long(best))) best = end
  }
  for (const d of ways) check(go(few, zero, d, false, most), d)
  if (!best || long(best) > most / 2) for (const a of ways) {
    const half = go(all, zero, a, true, most)
    if (half) for (const d of ways) if (d !== a) check(go(few, half, d, false, most), d)
  }
  return best
}
