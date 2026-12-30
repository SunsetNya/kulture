// Los pesos, a mano y por zonas: de una malla ya vinculada, qué hueso manda en cada sitio. Para lo que la forma no dice: una mandíbula que se abre
// en una cara de una pieza, una tela que no debe seguir a la pierna que tiene al lado, unos dientes que van cada uno entero.

import { type Vec3, v3 } from "../math/vec.ts"
import type { PolyMesh } from "../mesh/mesh.ts"
import type { Bone } from "./rig.ts"
import type { Weights } from "./weights.ts"

const ease = (t: number): number => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t))

/** Cuánto le toca a cada vértice, de 0 a 1: todo a los elegidos y, alrededor, cada vez menos hasta `soft` metros, andando por la superficie: lo del otro lado de una raja no se entera. */
export function fading(m: PolyMesh, chosen: ReadonlySet<number>, soft: number): Float32Array {
  const out = new Float32Array(m.nv)
  for (const v of chosen) out[v] = 1
  if (!(soft > 0)) return out
  const next: number[][] = Array.from({ length: m.nv }, () => [])
  for (const [key] of m.edges()) { const [a, b] = m.edgeFromKey(key); next[a].push(b); next[b].push(a) }
  const far = new Float64Array(m.nv).fill(Infinity), heap: [number, number][] = [], less = (i: number, j: number): boolean => heap[i][0] < heap[j][0], swap = (i: number, j: number): void => { [heap[i], heap[j]] = [heap[j], heap[i]] }
  const push = (d: number, v: number): void => { let i = heap.push([d, v]) - 1; while (i > 0 && less(i, (i - 1) >> 1)) { swap(i, (i - 1) >> 1); i = (i - 1) >> 1 } }
  const pop = (): [number, number] => { swap(0, heap.length - 1); const top = heap.pop()!; for (let i = 0; ; ) { let k = i; for (const c of [2 * i + 1, 2 * i + 2]) if (c < heap.length && less(c, k)) k = c; if (k === i) return top; swap(i, k); i = k } }
  for (const v of chosen) { far[v] = 0; if (next[v].some((n) => !chosen.has(n))) push(0, v) }
  while (heap.length) {
    const [d, v] = pop()
    if (d > far[v]) continue
    for (const n of next[v]) { const to = d + v3.dist(m.vert(v), m.vert(n)); if (to < far[n] && to < soft) { far[n] = to; push(to, n) } }
  }
  for (let v = 0; v < m.nv; v++) if (far[v] < Infinity) out[v] = ease(1 - far[v] / soft)
  return out
}

/** Reparte entre unos huesos en fila (brazo, antebrazo, mano): cada tramo es de uno, y en cada articulación pasa al siguiente a lo largo de `blend` metros. El punto, en el espacio del esqueleto. */
export function alongRow(bones: readonly Bone[], row: readonly number[], blend: number): (p: Vec3) => [bone: number, share: number][] {
  const joints = row.slice(1).map((b, i) => {
    const was = bones[row[i]], now = bones[b], on = v3.norm(v3.sub(now.tail, now.head)), before = v3.norm(v3.sub(now.head, was.head)), way = v3.add(before, on)
    return { at: now.head, way: v3.len(way) > 1e-6 ? v3.norm(way) : on }
  })
  return (p) => {
    const out: [number, number][] = []
    let rest = 1
    for (let i = joints.length - 1; i >= 0; i--) { const d = v3.dot(v3.sub(p, joints[i].at), joints[i].way), k = blend > 0 ? ease(0.5 + d / blend) : d > 0 ? 1 : 0; if (k > 0) out.push([row[i + 1], rest * k]); rest *= 1 - k }
    if (rest > 0) out.push([row[0], rest])
    return out
  }
}

/** Pone los pesos de una suma de huesos: los cuatro que más tiran, y entre todos, 1. */
function settle(sum: Map<number, number>, v: number, idx: Uint16Array, w: Float32Array): void {
  const best = [...sum].filter(([, x]) => x > 1e-5).sort((a, b) => b[1] - a[1] || a[0] - b[0]).slice(0, 4), all = best.reduce((s, [, x]) => s + x, 0)
  for (let k = 0; k < 4; k++) { idx[v * 4 + k] = best[k]?.[0] ?? 0; w[v * 4 + k] = best[k] ? best[k][1] / all : 0 }
}
const read = ({ idx, w }: Weights, v: number): Map<number, number> => { const sum = new Map<number, number>(); for (let k = v * 4; k < v * 4 + 4; k++) if (w[k] > 0) sum.set(idx[k], (sum.get(idx[k]) ?? 0) + w[k]); return sum }

/** Donde `share` manda, los pesos de `to`; lo demás se queda con los que tenía, en proporción. */
export function handOver(own: Weights, share: ArrayLike<number>, to: (v: number) => readonly (readonly [number, number])[]): Weights {
  const idx = own.idx.slice(), w = own.w.slice()
  for (let v = 0; v < share.length; v++) {
    const s = Math.min(1, share[v])
    if (!(s > 0)) continue
    const sum = read(own, v)
    for (const [b, x] of sum) sum.set(b, x * (1 - s))
    for (const [b, x] of to(v)) sum.set(b, (sum.get(b) ?? 0) + x * s)
    settle(sum, v, idx, w)
  }
  return { idx, w }
}
/** Le quita a un hueso lo que lleva donde `share` manda, y lo reparte entre los demás. Si no hay más, pasa al que lo sujeta. */
export function takeAway(own: Weights, share: ArrayLike<number>, bone: number, up: number): Weights {
  const idx = own.idx.slice(), w = own.w.slice()
  for (let v = 0; v < share.length; v++) {
    const sum = read(own, v), had = sum.get(bone), s = Math.min(1, share[v])
    if (!had || !(s > 0)) continue
    if (sum.size === 1) { if (up === bone) continue; sum.set(up, had * s) }
    sum.set(bone, had * (1 - s))
    settle(sum, v, idx, w)
  }
  return { idx, w }
}

/** Cada pieza suelta de la malla que tenga algún vértice en la zona, entera con unos mismos pesos: la media de los suyos. */
export function wholePieces(m: PolyMesh, own: Weights, share: ArrayLike<number>): { weights: Weights; pieces: number } {
  const up = Int32Array.from({ length: m.nv }, (_, i) => i), find = (i: number): number => { while (up[i] !== i) i = up[i] = up[up[i]]; return i }
  for (let f = 0; f < m.nf; f++) for (let c = m.FO[f] + 1; c < m.FO[f + 1]; c++) up[find(m.FV[c])] = find(m.FV[m.FO[f]])
  const sums = new Map<number, Map<number, number>>(), touched = new Set<number>()
  for (let v = 0; v < m.nv; v++) { const r = find(v); if (share[v] > 0) touched.add(r); const sum = sums.get(r) ?? new Map<number, number>(); for (const [b, x] of read(own, v)) sum.set(b, (sum.get(b) ?? 0) + x); sums.set(r, sum) }
  const idx = own.idx.slice(), w = own.w.slice()
  for (let v = 0; v < m.nv; v++) { const r = find(v); if (touched.has(r)) settle(sums.get(r)!, v, idx, w) }
  return { weights: { idx, w }, pieces: touched.size }
}
