// Contra qué choca una tela: los triángulos de los demás objetos, con normales que dicen sin dudas qué lado es fuera
// (también junto a cantos y esquinas) y un árbol para encontrar los cercanos.

import { type Mat4, m4, hypot } from "../math/vec.ts"
import { list, shared } from "../core/shared.ts"
import { KultureError } from "../core/errors.ts"
import { EdgeTable } from "../mesh/edges.ts"
import { type PolyMesh, cutUp } from "../mesh/mesh.ts"
import { soupTree } from "../query/split.ts"
import type { Tree } from "../render/bvh.ts"

export { CONTACTS, DEPTH, WHICH, contactsOf, nearestOf } from "./contacts.ts"
export type Collider = {
  tree: Tree
  /** 9 números por triángulo, en el orden del árbol. */
  tri: Float64Array
  /** 21 números por triángulo: normal de la cara, de sus tres aristas (ab, bc, ca) y de sus tres vértices. */
  nrm: Float64Array
}

/** Una pieza en el mundo, con las normales de sus caras, sus vértices y sus aristas, y qué arista es cada lado de cada triángulo. */
type Part = { T: Int32Array; V: Float64Array; FN: Float64Array; VN: Float64Array; EN: Float64Array; edge: Int32Array }
function partOf(mesh: PolyMesh, world: Mat4): Part {
  const T = Int32Array.from(cutUp(mesh)), { nv, P } = mesh, nt = T.length / 3, V = new Float64Array(nv * 3), FN = new Float64Array(nt * 3), VN = new Float64Array(nv * 3), edge = new Int32Array(nt * 3)
  for (let i = 0; i < nv; i++) {
    const x = P[i * 3], y = P[i * 3 + 1], z = P[i * 3 + 2]
    for (let k = 0; k < 3; k++) V[i * 3 + k] = world[k] * x + world[k + 4] * y + world[k + 8] * z + world[k + 12]
  }
  if (m4.det3(world) < 0) for (let t = 0; t < T.length; t += 3) [T[t + 1], T[t + 2]] = [T[t + 2], T[t + 1]]
  const edges = new EdgeTable(Int32Array.from({ length: nt + 1 }, (_, i) => i * 3), T, nv), EN = new Float64Array(edges.size * 3)
  for (let t = 0; t < nt; t++) {
    const i0 = T[t * 3] * 3, i1 = T[t * 3 + 1] * 3, i2 = T[t * 3 + 2] * 3
    const ux = V[i1] - V[i0], uy = V[i1 + 1] - V[i0 + 1], uz = V[i1 + 2] - V[i0 + 2], wx = V[i2] - V[i0], wy = V[i2 + 1] - V[i0 + 1], wz = V[i2 + 2] - V[i0 + 2]
    const nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx, l = hypot(nx, ny, nz) || 1, fx = nx / l, fy = ny / l, fz = nz / l
    FN[t * 3] = fx
    FN[t * 3 + 1] = fy
    FN[t * 3 + 2] = fz
    for (let c = 0; c < 3; c++) {
      const va = T[t * 3 + c], vb = T[t * 3 + (c === 2 ? 0 : c + 1)], a = va * 3, b = vb * 3, d = T[t * 3 + (c === 0 ? 2 : c - 1)] * 3
      const ex = V[b] - V[a], ey = V[b + 1] - V[a + 1], ez = V[b + 2] - V[a + 2], gx = V[d] - V[a], gy = V[d + 1] - V[a + 1], gz = V[d + 2] - V[a + 2]
      const angle = Math.acos(Math.min(1, Math.max(-1, (ex * gx + ey * gy + ez * gz) / (hypot(ex, ey, ez) * hypot(gx, gy, gz) || 1)))), e = va < vb ? edges.between(va, vb) : edges.between(vb, va)
      edge[t * 3 + c] = e
      VN[a] += fx * angle
      VN[a + 1] += fy * angle
      VN[a + 2] += fz * angle
      EN[e * 3] += fx
      EN[e * 3 + 1] += fy
      EN[e * 3 + 2] += fz
    }
  }
  return { T, V, FN, VN, EN, edge }
}
/** Junta las piezas en un solo colisionador. Las posiciones quedan en el mundo, y las listas, en memoria compartida: las leen los hilos del corro. */
export function buildCollider(parts: Placed[]): Collider | null {
  const all = parts.map(({ mesh, world }) => partOf(mesh, world)), n = all.reduce((k, p) => k + p.T.length / 3, 0)
  if (!n) return null
  const soup = new Float32Array(n * 9)
  let o = 0
  for (const { T, V } of all) for (let c = 0; c < T.length; c++) for (let k = T[c] * 3, e = k + 3; k < e; k++) soup[o++] = V[k]
  const tree = soupTree(soup), tri = list(Float64Array, n * 9), nrm = list(Float64Array, n * 21)
  laid(all, tree.order, tri, nrm)
  // Los nodos son la misma memoria vista de dos maneras: se comparte una vez
  const nodesF = shared(tree.nodesF)
  return { tree: { nodesF, nodesI: new Int32Array(nodesF.buffer, nodesF.byteOffset, nodesF.length), order: tree.order }, tri, nrm }
}
type Placed = { mesh: PolyMesh; world: Mat4 }
/** Los triángulos de unas piezas y sus normales, en el orden de las hojas del árbol. */
function laid(all: readonly Part[], order: ArrayLike<number>, tri: Float64Array, nrm: Float64Array): void {
  const from = [0]
  for (const p of all) from.push(from[from.length - 1] + p.T.length / 3)
  for (let i = 0; i < order.length; i++) {
    let w = 0
    while (order[i] >= from[w + 1]) w++
    const { T, V, FN, VN, EN, edge } = all[w], t = (order[i] - from[w]) * 3, p = i * 9, q = i * 21
    for (let k = 0; k < 3; k++) {
      nrm[q + k] = FN[t + k]
      for (let c = 0; c < 3; c++) {
        const v = T[t + c] * 3 + k
        tri[p + c * 3 + k] = V[v]
        nrm[q + 3 + c * 3 + k] = EN[edge[t + c] * 3 + k]
        nrm[q + 12 + c * 3 + k] = VN[v]
      }
    }
  }
}

/** Aquello con lo que choca una tela cuando se mueve: dónde está ahora (`now`, que se va cambiando por dentro) y dónde estará en el fotograma siguiente. */
export type MovingWalls = {
  readonly now: Collider
  /** Los triángulos de `now` en el fotograma siguiente, en el mismo orden. */
  readonly next: Float64Array
  /** Lo más que se mueve un punto suyo de este fotograma al siguiente. */
  readonly reach: number
  /** Pasa al fotograma siguiente. */
  step(): void
}
/** `at`: las piezas en cada fotograma. Son siempre las mismas mallas, o las mismas caras con los puntos en otro sitio. */
export function movingCollider(at: (frame: number) => Placed[]): MovingWalls | null {
  const now = buildCollider(at(0))
  if (!now) return null
  const { tri, nrm, tree } = now, n = tri.length / 9, next = new Float64Array(n * 9), turn = new Float64Array(n * 21), { nodesF: F, nodesI: I, order } = tree
  let frame = 0, reach = 0
  const look = (): void => {
    const all = at(frame + 1).map(({ mesh, world }) => partOf(mesh, world))
    if (all.reduce((k, p) => k + p.T.length / 3, 0) !== n) throw new KultureError("unsupported", "Algo de lo que toca la tela cambia de caras mientras se mueve.", { hint: "Con `against`, di solo lo que no cambie de caras." })
    laid(all, order, next, turn)
    reach = 0
    for (let i = 0; i < next.length; i += 3) reach = Math.max(reach, (next[i] - tri[i]) ** 2 + (next[i + 1] - tri[i + 1]) ** 2 + (next[i + 2] - tri[i + 2]) ** 2)
    reach = Math.sqrt(reach)
  }
  look()
  return {
    now, next, get reach() { return reach },
    step() {
      tri.set(next)
      nrm.set(turn)
      // Las cajas del árbol, de las hojas a la raíz: los hijos van siempre detrás de su padre
      for (let j = I.length / 8 - 1; j >= 0; j--) {
        const o = j * 8, a = I[o + 6], c = I[o + 7]
        for (let k = 0; k < 3; k++) {
          let lo = Infinity, hi = -Infinity
          if (c) for (let q = a * 9 + k; q < (a + c) * 9; q += 3) { if (tri[q] < lo) lo = tri[q]; if (tri[q] > hi) hi = tri[q] }
          else (lo = Math.min(F[a * 8 + k], F[a * 8 + 8 + k])), (hi = Math.max(F[a * 8 + 3 + k], F[a * 8 + 11 + k]))
          // En simple precisión, un pelo más grande
          F[o + k] = lo - 1e-6 * (1 + Math.abs(lo))
          F[o + 3 + k] = hi + 1e-6 * (1 + Math.abs(hi))
        }
      }
      frame++
      look()
    },
  }
}
/** Lo que se mueve hasta el fotograma siguiente el punto (x, y, z) del triángulo `t`: tres números en `out`, desde `at`. */
export function drift({ now: { tri: A }, next: B }: MovingWalls, t: number, x: number, y: number, z: number, out: Float32Array, at: number, k: number): void {
  const o = t * 9, ux = A[o + 3] - A[o], uy = A[o + 4] - A[o + 1], uz = A[o + 5] - A[o + 2], vx = A[o + 6] - A[o], vy = A[o + 7] - A[o + 1], vz = A[o + 8] - A[o + 2], px = x - A[o], py = y - A[o + 1], pz = z - A[o + 2]
  const uu = ux * ux + uy * uy + uz * uz, uv = ux * vx + uy * vy + uz * vz, vv = vx * vx + vy * vy + vz * vz, pu = px * ux + py * uy + pz * uz, pv = px * vx + py * vy + pz * vz, d = uu * vv - uv * uv, b = d > 1e-30 ? (vv * pu - uv * pv) / d : 0, c = d > 1e-30 ? (uu * pv - uv * pu) / d : 0, a = 1 - b - c
  for (let i = 0; i < 3; i++) out[at + i] = k * (a * (B[o + i] - A[o + i]) + b * (B[o + 3 + i] - A[o + 3 + i]) + c * (B[o + 6 + i] - A[o + 6 + i]))
}
