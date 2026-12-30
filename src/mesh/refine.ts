// Más densidad sin cambiar la forma: parte en dos toda arista más larga que un tamaño dado, hasta que no quede ninguna.
// Lo usan el relieve de verdad (mesh.displace) y las telas, que necesitan triángulos parecidos y pequeños.

import { hypot } from "../math/vec.ts"
import { PolyMesh, triangulateFace } from "./mesh.ts"
import type { FaceMask } from "./edit.ts"
import { EdgeTable } from "./edges.ts"

export type Refined = {
  mesh: PolyMesh
  /** Los dos vértices de cuya mitad salió cada vértice nuevo, en orden: [a, b] del vértice `base`, `base + 1`… */
  parents: Int32Array
  base: number
  /** Se paró por el límite de caras, no por haber llegado al tamaño pedido. */
  stopped: boolean
}

/** Tamaño de arista con el que la superficie elegida queda en unos `count` triángulos. */
export function autoDetail(m: PolyMesh, count: number, mask?: FaceMask): number {
  let area = 0
  for (let f = 0; f < m.nf; f++) if (!mask || mask[f]) area += m.faceArea(f)
  return Math.sqrt((area * 4) / count)
}
/** Las caras que se han afinado, en la malla nueva: las que no se tocan van primero. */
export const refinedFaces = (r: Refined, mask: FaceMask): FaceMask => new Uint8Array(r.mesh.nf).fill(1, mask.reduce((n, on) => n + (on ? 0 : 1), 0))
/** La malla afinada con los vértices de otra igual que la de partida: los nuevos, a medio camino de los suyos. */
export function refinedLike(r: Refined, P0: ArrayLike<number>): PolyMesh {
  const P = Array.from(P0)
  for (let i = 0; i < r.parents.length; i += 2) for (let k = 0; k < 3; k++) P.push((P[r.parents[i] * 3 + k] + P[r.parents[i + 1] * 3 + k]) / 2)
  return r.mesh.withPositions(P)
}

/**
 * Una malla afinada, con los vértices nuevos sobre la curva que sugieren las normales y no en la recta entre los suyos: al partir una esfera de
 * pocas caras sale más redonda, no la misma con más triángulos. `sharp`: las aristas más cerradas que esos grados siguen rectas.
 */
export function rounded(m: PolyMesh, r: Refined, sharp: number): PolyMesh {
  const { nv, nf, FO, FV } = m, many = r.parents.length / 2, all = nv + many, P = new Float64Array(all * 3), N = new Float64Array(all * 3), flat = new Uint8Array(all), F = m.faceNormals(), least = Math.cos((Math.min(180, sharp) * Math.PI) / 180)
  P.set(m.P)
  // Solo cuentan los vértices entre los que sale alguno nuevo y las caras que los tocan: el resto de la malla no se mira
  const asked = new Uint8Array(nv), some: number[] = []
  for (const v of r.parents) if (v < nv) asked[v] = 1
  for (let f = 0; f < nf; f++) for (let k = FO[f]; k < FO[f + 1]; k++) if (asked[FV[k]]) { some.push(f); break }
  for (const f of some) {
    const area = m.faceArea(f)
    for (let k = FO[f]; k < FO[f + 1]; k++) for (let v = FV[k] * 3, c = 0; c < 3; c++) N[v + c] += F[f * 3 + c] * area
  }
  for (let v = 0; v < nv; v++) if (asked[v]) {
    const o = v * 3, l = hypot(N[o], N[o + 1], N[o + 2])
    if (l > 1e-12) for (let c = o; c < o + 3; c++) N[c] /= l
  }
  // Los del canto de algo vivo no se redondean. De una arista con uno de esos vértices están aquí todas sus caras
  const at = new Int32Array(some.length + 1)
  some.forEach((f, i) => (at[i + 1] = at[i] + FO[f + 1] - FO[f]))
  const corners = new Int32Array(at[some.length])
  some.forEach((f, i) => { for (let k = FO[f], o = at[i]; k < FO[f + 1]; k++, o++) corners[o] = FV[k] })
  const { a: A, b: B, one, two, many: uses } = new EdgeTable(at, corners, nv).flat()
  for (let e = 0; e < A.length; e++) {
    if (!asked[A[e]] && !asked[B[e]]) continue
    const f = some[one[e]] * 3, g = two[e] < 0 ? 0 : some[two[e]] * 3
    if (uses[e] !== 2 || F[f] * F[g] + F[f + 1] * F[g + 1] + F[f + 2] * F[g + 2] < least) flat[A[e]] = flat[B[e]] = 1
  }
  for (let i = 0; i < many; i++) {
    const u = r.parents[i * 2], v = r.parents[i * 2 + 1], a = u * 3, b = v * 3, o = (nv + i) * 3
    let ab = 0, ba = 0
    for (let k = 0; k < 3; k++) {
      ab += (P[b + k] - P[a + k]) * N[a + k]
      ba += (P[a + k] - P[b + k]) * N[b + k]
    }
    if (flat[u]) ab = 0
    if (flat[v]) ba = 0
    const nx = N[a] + N[b], ny = N[a + 1] + N[b + 1], nz = N[a + 2] + N[b + 2], l = hypot(nx, ny, nz) || 1
    for (let k = 0; k < 3; k++) P[o + k] = (P[a + k] + P[b + k]) / 2 - (ab * N[a + k] + ba * N[b + k]) / 8
    N[o] = nx / l
    N[o + 1] = ny / l
    N[o + 2] = nz / l
    flat[nv + i] = flat[u] && flat[v] ? 1 : 0
  }
  return r.mesh.withPositions(P)
}

/** Una lista que crece. */
class Growing<T extends Float64Array | Int32Array> {
  n = 0
  a: T
  constructor(a: T) {
    this.a = a
  }
  /** Que quepan `more` más. */
  room(more: number): T {
    if (this.n + more > this.a.length) {
      const next = new (this.a.constructor as { new (n: number): T })(Math.max(this.a.length * 2, this.n + more))
      next.set(this.a.subarray(0, this.n) as never)
      this.a = next
    }
    return this.a
  }
}
/** Parejas de vértices con un número cada una. */
class Pairs {
  n = 0
  private A = new Int32Array(1024)
  private B = new Int32Array(1024)
  private value = new Int32Array(1024).fill(-1)
  private spot(a: number, b: number): number {
    const { A, B, value } = this, mask = value.length - 1
    let h = (Math.imul(a, 73856093) ^ Math.imul(b, 19349663)) >>> 0
    for (h = (h ^ (h >>> 15)) & mask; value[h] >= 0 && (A[h] !== a || B[h] !== b); ) h = (h + 1) & mask
    return h
  }
  /** El suyo, o −1. */
  get(a: number, b: number): number {
    return this.value[a < b ? this.spot(a, b) : this.spot(b, a)]
  }
  set(a: number, b: number, v: number): void {
    if (this.n * 2 >= this.value.length) {
      const { A, B, value } = this
      this.A = new Int32Array(value.length * 2)
      this.B = new Int32Array(value.length * 2)
      this.value = new Int32Array(value.length * 2).fill(-1)
      this.n = 0
      for (let i = 0; i < value.length; i++) if (value[i] >= 0) this.set(A[i], B[i], value[i])
    }
    const h = a < b ? this.spot(a, b) : this.spot(b, a)
    if (this.value[h] < 0) this.n++
    this.A[h] = Math.min(a, b)
    this.B[h] = Math.max(a, b)
    this.value[h] = v
  }
}

/**
 * Las caras elegidas se pasan a triángulos y se parten hasta que sus aristas midan como mucho `size`. Las vecinas
 * reciben los vértices nuevos de su borde, así que la malla sigue cerrada. Regiones y materiales se conservan.
 */
export function refine(m: PolyMesh, size: number, opts: { mask?: FaceMask; maxFaces?: number } = {}): Refined {
  const limit = opts.maxFaces ?? 400_000, { FO, FV, nf } = m, base = m.nv, points = new Growing(Float64Array.from(m.P)), parents = new Growing(new Int32Array(64)), s2 = size * size * 1.0000001, { mask } = opts, start: number[] = []
  let from: Int32Array = new Int32Array(0), stopped = false, nt = 0
  points.n = base * 3
  const origin: number[] = [], used = new Uint8Array(mask ? base : 0)
  for (let f = 0; f < nf; f++) {
    if (mask && !mask[f]) continue
    const before = start.length
    if (FO[f + 1] - FO[f] === 3) start.push(FV[FO[f]], FV[FO[f] + 1], FV[FO[f] + 2])
    else triangulateFace(m, f, start)
    for (let k = before; k < start.length; k += 3) origin.push(f)
    if (mask) for (let k = FO[f]; k < FO[f + 1]; k++) used[FV[k]] = 1
  }
  let tris: Int32Array = Int32Array.from(start)
  from = Int32Array.from(origin)
  nt = from.length
  // De las que no se tocan, solo pueden recibir vértices las que comparten una arista con las elegidas
  const beside = new Map<number, number[]>()
  if (mask) for (let f = 0; f < nf; f++) if (!mask[f]) for (let k = FO[f], end = FO[f + 1]; k < end; k++) if (used[FV[k]] && used[FV[k + 1 < end ? k + 1 : FO[f]]]) { beside.set(f, Array.from(FV.subarray(FO[f], end))); break }
  const len2 = (P: Float64Array, a: number, b: number): number => (P[a * 3] - P[b * 3]) ** 2 + (P[a * 3 + 1] - P[b * 3 + 1]) ** 2 + (P[a * 3 + 2] - P[b * 3 + 2]) ** 2
  for (;;) {
    const mid = new Pairs()
    let P = points.a, longest = 0
    // Primero las más largas: así una pieza alargada acaba en triángulos parecidos y no en astillas
    for (let t = 0; t < nt * 3; t += 3) for (let e = 0; e < 3; e++) { const l = len2(P, tris[t + e], tris[t + (e === 2 ? 0 : e + 1)]); if (l > longest) longest = l }
    const over = Math.max(s2, longest * 0.49)
    for (let t = 0; t < nt * 3; t += 3)
      for (let e = 0; e < 3; e++) {
        const a = tris[t + e], b = tris[t + (e === 2 ? 0 : e + 1)]
        if (len2(P, a, b) <= over || mid.get(a, b) >= 0) continue
        mid.set(a, b, points.n / 3)
        const q = parents.room(2)
        q[parents.n++] = a
        q[parents.n++] = b
        P = points.room(3)
        for (let k = 0; k < 3; k++) P[points.n++] = (P[a * 3 + k] + P[b * 3 + k]) / 2
      }
    if (!mid.n) break
    // La mitad de cada lado, si se ha partido; cada una es un triángulo más
    const half = new Int32Array(nt * 3)
    let more = 0
    for (let t = 0; t < nt * 3; t += 3) for (let e = 0; e < 3; e++) if ((half[t + e] = mid.get(tris[t + e], tris[t + (e === 2 ? 0 : e + 1)])) >= 0) more++
    const next = new Int32Array((nt + more) * 3), whose = new Int32Array(nt + more)
    let n = 0
    const put = (f: number, a: number, b: number, c: number): void => {
      whose[n] = f
      next[n * 3] = a
      next[n * 3 + 1] = b
      next[n * 3 + 2] = c
      n++
    }
    for (let i = 0; i < nt; i++) {
      const a = tris[i * 3], b = tris[i * 3 + 1], c = tris[i * 3 + 2], f = from[i], ab = half[i * 3], bc = half[i * 3 + 1], ca = half[i * 3 + 2]
      // Con dos aristas partidas queda un cuadrilátero: se corta por su diagonal corta
      const two = (tip: number, l: number, r: number, m1: number, m2: number): void => {
        put(f, tip, m1, m2)
        if (len2(P, m1, r) <= len2(P, l, m2)) put(f, m1, l, r), put(f, m1, r, m2)
        else put(f, m1, l, m2), put(f, l, r, m2)
      }
      if (ab >= 0 && bc >= 0 && ca >= 0) put(f, a, ab, ca), put(f, ab, b, bc), put(f, ca, bc, c), put(f, ab, bc, ca)
      else if (ab >= 0 && ca >= 0) two(a, b, c, ab, ca)
      else if (ab >= 0 && bc >= 0) two(b, c, a, bc, ab)
      else if (bc >= 0 && ca >= 0) two(c, a, b, ca, bc)
      else if (ab >= 0) put(f, a, ab, c), put(f, ab, b, c)
      else if (bc >= 0) put(f, a, b, bc), put(f, a, bc, c)
      else if (ca >= 0) put(f, a, b, ca), put(f, ca, b, c)
      else put(f, a, b, c)
    }
    tris = next
    from = whose
    nt = n
    for (const [f, v] of beside) {
      if (!v.some((a, i) => mid.get(a, v[(i + 1) % v.length]) >= 0)) continue
      beside.set(f, v.flatMap((a, i) => { const k = mid.get(a, v[(i + 1) % v.length]); return k < 0 ? [a] : [a, k] }))
    }
    if (nt >= limit) {
      stopped = true
      break
    }
  }
  // Las que no se tocan, primero
  let faces = nt, corners = nt * 3
  if (mask) for (let f = 0; f < nf; f++) if (!mask[f]) (faces++, (corners += beside.get(f)?.length ?? FO[f + 1] - FO[f]))
  const O = new Int32Array(faces + 1), V = new Int32Array(corners), FR = new Int32Array(faces), FM = new Int32Array(faces)
  let at = 0, k = 0
  const close = (f: number): void => {
    FR[at] = m.FR[f]
    FM[at] = m.FM[f]
    O[++at] = k
  }
  if (mask) for (let f = 0; f < nf; f++) {
    if (mask[f]) continue
    const v = beside.get(f)
    if (v) for (const i of v) V[k++] = i
    else for (let c = FO[f]; c < FO[f + 1]; c++) V[k++] = FV[c]
    close(f)
  }
  for (let i = 0; i < nt; i++) {
    V[k++] = tris[i * 3]
    V[k++] = tris[i * 3 + 1]
    V[k++] = tris[i * 3 + 2]
    close(from[i])
  }
  return { mesh: new PolyMesh(points.a.slice(0, points.n), O, V, FR, FM, [...m.regions]), parents: parents.a.slice(0, parents.n), base, stopped }
}
