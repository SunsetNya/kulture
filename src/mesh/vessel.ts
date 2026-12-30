// Lo que cabe en un recipiente: de sus paredes por dentro, las que quedan por debajo de un nivel, y la superficie que las tapa. Sale con
// la forma exacta del vaso, sin simular nada. Todo en el mundo, con Z hacia arriba.

import { hypot, hypot2 } from "../math/vec.ts"
import type { Vec3 } from "../math/vec.ts"
import { triangulateLoops } from "./boolean.ts"
import { MeshBuilder, type PolyMesh } from "./mesh.ts"

/** Los triángulos de un recipiente: posiciones por vértice y tres vértices por cara. */
export type Shell = { readonly P: Float64Array; readonly T: Int32Array; /** Aristas de una sola cara: por ahí se saldría. */ readonly open: ReadonlySet<number>; readonly closed: boolean }

const key = (a: number, b: number, n: number): number => (a < b ? a * n + b : b * n + a)
/** Junta los vértices que están en el mismo sitio: por una costura abierta no se sale nada. */
export function shellOf(positions: ArrayLike<number>): Shell {
  let size = 0
  for (let i = 0; i < positions.length; i++) size = Math.max(size, Math.abs(positions[i]))
  const q = 1e6 / Math.max(1e-9, size), ids = new Map<string, number>(), P: number[] = [], T: number[] = []
  for (let i = 0; i < positions.length; i += 9) {
    const t: number[] = []
    for (let c = 0; c < 9; c += 3) {
      const p = [positions[i + c], positions[i + c + 1], positions[i + c + 2]], k = p.map((v) => Math.round(v * q)).join()
      let id = ids.get(k)
      if (id === undefined) ids.set(k, (id = P.length / 3)), P.push(...p)
      t.push(id)
    }
    if (t[0] !== t[1] && t[1] !== t[2] && t[2] !== t[0]) T.push(...t)
  }
  const n = P.length / 3, count = new Map<number, number>()
  for (let i = 0; i < T.length; i += 3) for (let c = 0; c < 3; c++) { const k = key(T[i + c], T[i + ((c + 1) % 3)], n); count.set(k, (count.get(k) ?? 0) + 1) }
  const open = new Set([...count].filter(([, c]) => c === 1).map(([k]) => k))
  return { P: Float64Array.from(P), T: Int32Array.from(T), open, closed: !open.size }
}

export type Pool = {
  /** Vértices y triángulos de las paredes mojadas, como están en el recipiente. */
  readonly P: number[]
  readonly T: number[]
  /** Los contornos de la superficie, por sus vértices, con el líquido a la izquierda. */
  readonly loops: number[][]
  /** m³. */
  readonly volume: number
}
/**
 * Lo que hay por debajo de `level` unido por dentro al triángulo `seed`. null: no lo encierra nada (se saldría) o no hay nada mojado.
 */
export function poolAt({ P, T, open, closed }: Shell, seed: number, level: number): Pool | null {
  const n = P.length / 3, nt = T.length / 3
  // Un vértice justo en el nivel se aparta un pelo: así ningún corte pasa por un vértice
  const z = (v: number): number => { const d = P[v * 3 + 2] - level; return Math.abs(d) < 1e-9 ? 1e-9 : d }, wet = (t: number): boolean => z(T[t * 3]) < 0 || z(T[t * 3 + 1]) < 0 || z(T[t * 3 + 2]) < 0
  if (!wet(seed)) return null
  const next = new Map<number, number[]>()
  for (let t = 0; t < nt; t++) for (let c = 0; c < 3; c++) { const a = T[t * 3 + c], b = T[t * 3 + ((c + 1) % 3)]; if (z(a) >= 0 && z(b) >= 0) continue; const k = key(a, b, n), l = next.get(k); if (l) l.push(t); else next.set(k, [t]) }
  const seen = new Uint8Array(nt), queue = [seed], out: Pool = { P: [], T: [], loops: [], volume: 0 }, ids = new Map<number, number>(), cuts = new Map<number, number>(), follow = new Map<number, number>()
  seen[seed] = 1
  const vertex = (v: number): number => { let id = ids.get(v); if (id === undefined) ids.set(v, (id = out.P.length / 3)), out.P.push(P[v * 3], P[v * 3 + 1], P[v * 3 + 2]); return id }
  const cross = (a: number, b: number): number => {
    const k = key(a, b, n)
    let id = cuts.get(k)
    if (id === undefined) { const [p, q] = a < b ? [a, b] : [b, a], u = z(p) / (z(p) - z(q)); cuts.set(k, (id = out.P.length / 3)); out.P.push(P[p * 3] + (P[q * 3] - P[p * 3]) * u, P[p * 3 + 1] + (P[q * 3 + 1] - P[p * 3 + 1]) * u, level) }
    return id
  }
  for (let h = 0; h < queue.length; h++) {
    const t = queue[h], v = [T[t * 3], T[t * 3 + 1], T[t * 3 + 2]], poly: number[] = [], cut: number[] = []
    for (let c = 0; c < 3; c++) {
      const a = v[c], b = v[(c + 1) % 3]
      if (z(a) < 0) poly.push(vertex(a))
      if (z(a) < 0 !== z(b) < 0) { const id = cross(a, b); poly.push(id); cut.push(z(a) < 0 ? id : -id - 1) }
      if (z(a) >= 0 && z(b) >= 0) continue
      const k = key(a, b, n)
      if (open.has(k)) return null
      for (const o of next.get(k)!) if (!seen[o]) (seen[o] = 1), queue.push(o)
    }
    for (let i = 1; i + 1 < poly.length; i++) out.T.push(poly[0], poly[i], poly[i + 1])
    // Por donde se sale del agua y por donde se vuelve a entrar: el borde de la superficie
    if (cut.length === 2) { const leave = cut.find((x) => x >= 0)!, back = -cut.find((x) => x < 0)! - 1; follow.set(back, leave) }
  }
  const left = new Set(follow.keys())
  for (const s of follow.keys()) {
    if (!left.has(s)) continue
    const loop: number[] = []
    for (let a = s; left.has(a); a = follow.get(a)!) left.delete(a), loop.push(a)
    if (loop.length > 2) out.loops.push(loop)
  }
  if (!out.loops.length) return null
  // El volumen, con signo: las paredes de dentro miran hacia el líquido
  let V = 0
  const at = (i: number): Vec3 => [out.P[i * 3], out.P[i * 3 + 1], out.P[i * 3 + 2] - level]
  for (let i = 0; i < out.T.length; i += 3) { const [a, b, c] = [at(out.T[i]), at(out.T[i + 1]), at(out.T[i + 2])]; V += (a[0] * (b[1] * c[2] - b[2] * c[1]) + a[1] * (b[2] * c[0] - b[0] * c[2]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6 }
  // Si miran hacia fuera, es la pared de fuera: el agua se habría salido por el borde
  if (closed && V > 0) return null
  return { ...out, volume: Math.abs(V) }
}

/** El nivel más alto que aguanta sin salirse. */
export function brim(shell: Shell, seed: number, low: number, high: number): number {
  let lo = low, hi = high
  for (let i = 0; i < 44; i++) { const mid = (lo + hi) / 2; if (poolAt(shell, seed, mid)) lo = mid; else hi = mid }
  return lo
}
/** El nivel al que cabe ese volumen; el borde, si no cabe. */
export function levelFor(shell: Shell, seed: number, low: number, top: number, volume: number): number {
  let lo = low, hi = top
  for (let i = 0; i < 44; i++) { const mid = (lo + hi) / 2, p = poolAt(shell, seed, mid); if (p && p.volume > volume) hi = mid; else lo = mid }
  return (lo + hi) / 2
}

/**
 * El líquido como un sólido cerrado: regiones `surface` y `wall`. `into`: cuánto se mete en la pared, para que no quede aire entre los dos.
 * `climb`: lo que sube por la pared el borde de la superficie (el menisco).
 */
export function liquidOf(pool: Pool, level: number, into: number, climb: number): PolyMesh {
  const { P, T } = pool, wide = (l: readonly number[]): number => l.reduce((s, i, k) => { const j = l[(k + 1) % l.length]; return s + (P[i * 3] * P[j * 3 + 1] - P[i * 3 + 1] * P[j * 3]) / 2 }, 0), most = pool.loops.map(wide).reduce((a, x) => (Math.abs(x) > Math.abs(a) ? x : a), 0)
  // El de fuera, antihorario visto desde arriba; los huecos, al revés
  const loops = most < 0 ? pool.loops.map((l) => l.toReversed()) : pool.loops, n = P.length / 3, N = new Float64Array(n * 3), b = new MeshBuilder()
  for (let i = 0; i < T.length; i += 3) {
    const [a, c, d] = [T[i] * 3, T[i + 1] * 3, T[i + 2] * 3], u = [0, 1, 2].map((k) => P[c + k] - P[a + k]), v = [0, 1, 2].map((k) => P[d + k] - P[a + k]), m = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]]
    for (const o of [a, c, d]) for (let k = 0; k < 3; k++) N[o + k] += m[k]
  }
  const rim = new Set(loops.flat())
  for (let i = 0; i < n; i++) {
    // Las paredes miran al líquido: hacia dentro de la pared es al revés. El borde solo se mueve de lado, y sube
    const o = i * 3, edge = rim.has(i), x = N[o], y = N[o + 1], z = edge ? 0 : N[o + 2], l = hypot(x, y, z) || 1
    b.vertex([P[o] - (x / l) * into, P[o + 1] - (y / l) * into, P[o + 2] - (z / l) * into + (edge ? climb : 0)])
  }
  for (let i = 0; i < T.length; i += 3) b.face([T[i], T[i + 2], T[i + 1]], "wall")
  // La superficie: unos anillos junto a la pared, que bajan hasta el nivel, y lo de en medio, liso
  const rings = climb > 0 ? [0.35, 1, 2.2] : [], inner = loops.map((loop) => {
    let last = loop
    const flat = loop.map((i): [number, number] => [P[i * 3] - (N[i * 3] / (hypot2(N[i * 3], N[i * 3 + 1]) || 1)) * into, P[i * 3 + 1] - (N[i * 3 + 1] / (hypot2(N[i * 3], N[i * 3 + 1]) || 1)) * into]), m = loop.length
    const side = flat.map((_, i): [number, number] => { const a = flat[(i + m - 1) % m], c = flat[(i + 1) % m], dx = c[0] - a[0], dy = c[1] - a[1], l = hypot2(dx, dy) || 1; return [-dy / l, dx / l] })
    const area = (q: readonly [number, number][]): number => q.reduce((s, p, i) => { const r = q[(i + 1) % q.length]; return s + (p[0] * r[1] - p[1] * r[0]) / 2 }, 0), full = area(flat)
    for (const r of rings) {
      const d = r * 1.6 * climb, q = flat.map((p, i): [number, number] => [p[0] + side[i][0] * d, p[1] + side[i][1] * d])
      // En un sitio estrecho los anillos se cruzarían: se deja como esté
      if (Math.sign(area(q)) !== Math.sign(full) || (full > 0 ? area(q) < 0.25 * full : false) || q.some((p, i) => { const c = q[(i + 1) % m], e = flat[i], f = flat[(i + 1) % m]; return (c[0] - p[0]) * (f[0] - e[0]) + (c[1] - p[1]) * (f[1] - e[1]) < 0 })) break
      const ring = q.map((p) => b.vertex([p[0], p[1], level + climb * Math.exp(-1.5 * r) * (r === rings[rings.length - 1] ? 0 : 1)]))
      for (let i = 0; i < m; i++) b.face([last[i], last[(i + 1) % m], ring[(i + 1) % m], ring[i]], "surface")
      last = ring
    }
    return last
  })
  const flat = inner.map((l) => l.map((i): [number, number] => { return [b.P[i * 3], b.P[i * 3 + 1]] })), ids = inner.flat(), tri = triangulateLoops(flat)
  if (tri) for (let i = 0; i < tri.length; i += 3) { const [a, c, d] = [ids[tri[i]], ids[tri[i + 1]], ids[tri[i + 2]]], [p, q, r] = [a, c, d].map((i) => [b.P[i * 3], b.P[i * 3 + 1]]), up = (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]); b.face(up > 0 ? [a, c, d] : [a, d, c], "surface") }
  return b.build()
}
