// Una cabellera que se mueve: cien mil pelos no se calculan uno a uno. Se juntan en mechones —los que nacen juntos y caen hacia el mismo sitio—, cada mechón es una cadena
// de huesos por su línea media, y cada pelo va con los dos mechones que le quedan más cerca, a la altura que le toca. Lo demás ya está hecho: anim.swing mueve las cadenas y
// un juego las entiende.

import type { Vec3 } from "../math/vec.ts"
import type { PolyMesh } from "../mesh/mesh.ts"

export type Tresses = {
  /** De cada mechón, los puntos de su cadena, de la raíz a la punta, en el espacio de la malla llevada por `at`. */
  readonly chains: readonly (readonly Vec3[])[]
  /** Cuatro huesos y cuatro pesos por vértice: 0, la cabeza; los demás, seguidos, mechón a mechón. */
  readonly idx: Uint16Array
  readonly w: Float32Array
  readonly hairs: number
  /** Los que se quedan pegados a la cabeza, por cortos. */
  readonly short: number
}
const LOOKS = 5
const hash = (a: number, b: number): number => { let h = Math.imul(a + 1, 0x9e3779b1) ^ Math.imul(b + 1, 0x85ebca6b); h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d); h = Math.imul(h ^ (h >>> 12), 0x297a2d39); return ((h ^ (h >>> 15)) >>> 0) / 4294967296 }

/**
 * Reparte una malla de pelo en `count` mechones de `joints` huesos. `at`: de la malla al espacio en el que se quieren. `skull`: el centro de la cabeza, ahí; la raíz de cada pelo
 * es la punta que le queda más cerca. `hold`: qué parte del pelo, desde la raíz, no se mueve.
 */
export function tressesOf(m: PolyMesh, at: ArrayLike<number>, skull: Vec3, count: number, joints: number, hold: number): Tresses | null {
  const nv = m.nv, P = new Float64Array(nv * 3)
  for (let v = 0; v < nv * 3; v += 3) for (let c = 0; c < 3; c++) P[v + c] = at[c] * m.P[v] + at[4 + c] * m.P[v + 1] + at[8 + c] * m.P[v + 2] + at[12 + c]
  // Los pelos: los trozos sueltos de la malla
  const up = Int32Array.from({ length: nv }, (_, i) => i), top = (i: number): number => { while (up[i] !== i) i = up[i] = up[up[i]]; return i }
  for (let f = 0; f < m.nf; f++) { const a = top(m.FV[m.FO[f]]); for (let i = m.FO[f] + 1; i < m.FO[f + 1]; i++) { const b = top(m.FV[i]); if (a !== b) up[b] = a } }
  const id = new Int32Array(nv).fill(-1), of = new Int32Array(nv)
  let n = 0
  for (let v = 0; v < nv; v++) { const r = top(v); if (id[r] < 0) id[r] = n++; of[v] = id[r] }
  // A qué altura de su pelo está cada punto: lo que hay desde su raíz andando por él, con el trazo que da la distancia a ella
  const root = new Int32Array(n).fill(-1), tip = new Int32Array(n).fill(-1), near = new Float64Array(n).fill(Infinity), far = new Float64Array(n), d2 = (a: number, x: number, y: number, z: number): number => (P[a * 3] - x) ** 2 + (P[a * 3 + 1] - y) ** 2 + (P[a * 3 + 2] - z) ** 2
  // La punta más lejos de la cabeza y, de esa, el punto más lejano: los dos extremos
  for (let v = 0; v < nv; v++) { const s = of[v], d = d2(v, ...skull); if (d > far[s] || tip[s] < 0) (far[s] = d), (tip[s] = v) }
  far.fill(-1)
  for (let v = 0; v < nv; v++) { const s = of[v], t = tip[s] * 3, d = d2(v, P[t], P[t + 1], P[t + 2]); if (d > far[s]) (far[s] = d), (root[s] = v) }
  for (let s = 0; s < n; s++) if (d2(root[s], ...skull) > d2(tip[s], ...skull)) { const a = root[s]; root[s] = tip[s]; tip[s] = a }
  near.fill(0)
  // Por dónde va: rodajas entre los dos extremos
  const u = new Float32Array(nv), long = new Float64Array(n)
  for (let v = 0; v < nv; v++) { const s = of[v], r = root[s] * 3, t = tip[s] * 3, a = Math.sqrt(d2(v, P[r], P[r + 1], P[r + 2])), b = Math.sqrt(d2(v, P[t], P[t + 1], P[t + 2])); u[v] = a + b > 0 ? a / (a + b) : 0 }
  const mean = new Float64Array(n * (LOOKS + 1) * 3), many = new Float64Array(n * (LOOKS + 1))
  for (let v = 0; v < nv; v++) {
    const s = of[v], x = u[v] * LOOKS, i = Math.min(LOOKS - 1, Math.floor(x)), t = x - i
    for (const [k, g] of [[i, 1 - t], [i + 1, t]] as const) { const o = s * (LOOKS + 1) + k; many[o] += g; for (let c = 0; c < 3; c++) mean[o * 3 + c] += g * P[v * 3 + c] }
  }
  for (let s = 0; s < n; s++) {
    for (let k = 0; k <= LOOKS; k++) { const o = s * (LOOKS + 1) + k, e = k === 0 ? root[s] : k === LOOKS ? tip[s] : -1; for (let c = 0; c < 3; c++) mean[o * 3 + c] = e >= 0 ? P[e * 3 + c] : many[o] > 0 ? mean[o * 3 + c] / many[o] : mean[(o - 1) * 3 + c] }
    for (let k = 1; k <= LOOKS; k++) { const a = (s * (LOOKS + 1) + k) * 3; long[s] += Math.hypot(mean[a] - mean[a - 3], mean[a + 1] - mean[a - 2], mean[a + 2] - mean[a - 1]) }
  }
  // Los cortos van con la cabeza; con los demás se hacen los mechones, por dónde nacen y a dónde van
  const sorted = [...long].sort((a, b) => a - b), least = 0.3 * sorted[Math.floor(0.9 * (n - 1))], free: number[] = []
  for (let s = 0; s < n; s++) if (long[s] > least) free.push(s)
  if (!free.length) return null
  const K = Math.min(count, free.length), F = 9, feat = new Float64Array(n * F), pick = [0, Math.round(LOOKS * 0.6), LOOKS]
  for (const s of free) pick.forEach((k, q) => { for (let c = 0; c < 3; c++) feat[s * F + q * 3 + c] = mean[(s * (LOOKS + 1) + k) * 3 + c] * (q === 0 ? 0.8 : 1) })
  const apart = (a: Float64Array, i: number, b: Float64Array, j: number): number => { let d = 0; for (let c = 0; c < F; c++) d += (a[i * F + c] - b[j * F + c]) ** 2; return d }
  // Se mira una parte de los pelos para poner los centros, repartidos de salida lo más lejos unos de otros
  const some = free.length > 4000 ? Array.from({ length: 4000 }, (_, i) => free[Math.floor(hash(i, 3) * free.length)]) : free, C = new Float64Array(K * F), least2 = new Float64Array(some.length).fill(Infinity)
  for (let k = 0, at0 = 0; k < K; k++) {
    C.set(feat.subarray(some[at0] * F, some[at0] * F + F), k * F)
    let best = -1
    some.forEach((s, i) => { least2[i] = Math.min(least2[i], apart(feat, s, C, k)); if (least2[i] > best) (best = least2[i]), (at0 = i) })
  }
  const nearest = (s: number): [number, number, number, number] => { let a = 0, b = -1, da = Infinity, db = Infinity; for (let k = 0; k < K; k++) { const d = apart(feat, s, C, k); if (d < da) { b = a; db = da; a = k; da = d } else if (d < db) (b = k), (db = d) } return [a, da, b, db] }
  for (let turn = 0; turn < 12; turn++) {
    const sum = new Float64Array(K * F), num = new Float64Array(K)
    for (const s of some) { const [k] = nearest(s); num[k]++; for (let c = 0; c < F; c++) sum[k * F + c] += feat[s * F + c] }
    for (let k = 0; k < K; k++) if (num[k]) for (let c = 0; c < F; c++) C[k * F + c] = sum[k * F + c] / num[k]
  }
  // La línea de cada mechón: la media de los suyos
  const line = new Float64Array(K * (LOOKS + 1) * 3), num = new Float64Array(K), mine = new Int32Array(n).fill(-1), next = new Int32Array(n).fill(-1), share = new Float32Array(n)
  for (const s of free) {
    const [a, da, b, db] = nearest(s)
    mine[s] = a; next[s] = b
    // Entre dos mechones, a medias; en el centro del suyo, casi todo suyo
    share[s] = b < 0 ? 1 : Math.min(1, Math.max(0.5, 0.5 + 1.1 * (Math.sqrt(db) - Math.sqrt(da)) / (Math.sqrt(da) + Math.sqrt(db) + 1e-12)))
    num[a]++
    for (let c = 0; c < (LOOKS + 1) * 3; c++) line[a * (LOOKS + 1) * 3 + c] += mean[s * (LOOKS + 1) * 3 + c]
  }
  const keep = Array.from({ length: K }, (_, k) => k).filter((k) => num[k] > 0), name = new Int32Array(K).fill(-1)
  keep.forEach((k, i) => (name[k] = i))
  const chains = keep.map((k): Vec3[] => {
    const at1 = (x: number): Vec3 => { const q = Math.min(LOOKS - 1e-9, Math.max(0, x * LOOKS)), i = Math.floor(q), t = q - i, o = (k * (LOOKS + 1) + i) * 3; return [0, 1, 2].map((c) => (line[o + c] * (1 - t) + line[o + 3 + c] * t) / num[k]) as Vec3 }
    return Array.from({ length: joints + 1 }, (_, j) => at1(hold + (1 - hold) * (j / joints)))
  })
  const idx = new Uint16Array(nv * 4), w = new Float32Array(nv * 4), put = (v: number, list: [number, number][]): void => {
    list.sort((a, b) => b[1] - a[1])
    const few = list.slice(0, 4), all = few.reduce((s, [, x]) => s + x, 0) || 1
    few.forEach(([b, x], j) => { if (x > 0) (idx[v * 4 + j] = b), (w[v * 4 + j] = x / all) })
  }
  for (let v = 0; v < nv; v++) {
    const s = of[v]
    if (mine[s] < 0) { w[v * 4] = 1; continue }
    // En qué hueso de la cadena está, a caballo de la articulación; antes del primero manda la cabeza
    const x = ((u[v] - hold) / (1 - hold)) * joints, list: [number, number][] = [], skin = Math.min(1, Math.max(0, x + 0.5)), i = Math.min(joints - 1, Math.max(0, Math.floor(x - 0.5))), t = Math.min(1, Math.max(0, x - 0.5 - i)), up1 = i + 1 < joints ? t * t * (3 - 2 * t) : 0
    if (skin < 1) list.push([0, 1 - skin])
    for (const [k, much] of [[mine[s], share[s]], [next[s], 1 - share[s]]] as const) {
      if (k < 0 || name[k] < 0 || !(much > 0)) continue
      const b = 1 + name[k] * joints + i
      list.push([b, skin * much * (1 - up1)])
      if (up1 > 0) list.push([b + 1, skin * much * up1])
    }
    put(v, list)
  }
  return { chains, idx, w, hairs: n, short: n - free.length }
}
