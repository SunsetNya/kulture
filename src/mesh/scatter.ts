// Repartir cosas por una superficie: puntos con separación mínima (para copias de objetos) y fibras (césped, pelo,
// alfombra). Todo sale de una semilla: el mismo lote da siempre el mismo reparto.

import { type Mat4, type Vec3, v3 } from "../math/vec.ts"
import { MeshBuilder, type PolyMesh, triangulateFace } from "./mesh.ts"
import { type FaceMask, vertexNormals } from "./edit.ts"
import { hashU32, noise3 } from "../tex/noise.ts"

export type Spot = { p: Vec3; n: Vec3; /** Cuánto pide la máscara en ese punto, de 0 a 1. */ k: number }

/** Número al azar de 0 a 1 que solo depende de sus tres enteros. */
export const rnd = (a: number, b: number, c: number): number => (hashU32(a, b, c) >>> 8) / 16777216

/**
 * Hasta `count` puntos sobre las caras elegidas, repartidos por superficie. `m` va en metros del mundo.
 * `value` (de 0 a 1; recibe el triángulo y el peso de sus tres esquinas) hace que salgan más donde vale más. Con
 * `spacing`, ninguno queda más cerca de otro.
 */
export function spread(m: PolyMesh, opts: { count: number; spacing?: number; seed: number; mask?: FaceMask; value?: (tri: number, a: number, b: number, c: number) => number }): Spot[] {
  const tris: number[] = [], cum: number[] = [], ids: number[] = [], N = vertexNormals(m), P = m.P
  let area = 0
  for (let f = 0, first = 0; f < m.nf; f++) {
    const from = tris.length, n = m.faceSize(f) - 2
    first += n
    if (opts.mask && !opts.mask[f]) continue
    triangulateFace(m, f, tris)
    for (let t = from; t < tris.length; t += 3) {
      ids.push(first - n + (t - from) / 3)
      const a = m.vert(tris[t]), b = m.vert(tris[t + 1]), c = m.vert(tris[t + 2])
      area += v3.len(v3.cross(v3.sub(b, a), v3.sub(c, a))) / 2
      cum.push(area)
    }
  }
  if (!(area > 0)) return []
  const out: Spot[] = [], gap = opts.spacing ?? 0, cell = gap || 1, grid = new Map<string, Vec3[]>(), tries = Math.min(4_000_000, gap || opts.value ? opts.count * 12 : opts.count)
  const at = new Float64Array(3), all = ids.length
  // Si la máscara pide poco sitio de una malla enorme (el pie de unas rocas en toda una ladera), al azar no se da con él: en la segunda pasada cada triángulo
  // cuenta por lo que pide en su centro
  let rich: Float64Array | null = null
  const sieve = (): boolean => {
    if (!opts.value || all < 20_000 || out.length >= opts.count) return false
    const sum = new Float64Array(all)
    let s = 0
    for (let t = 0; t < all; t++) sum[t] = s += (cum[t] - (t ? cum[t - 1] : 0)) * Math.max(0, opts.value(ids[t], 1 / 3, 1 / 3, 1 / 3))
    rich = sum
    return s > 0
  }
  for (let i = 0; out.length < opts.count && (i < tries || (rich ? i < 2 * tries : sieve())); i++) {
    // Reparto parejo: la superficie se recorre a saltos de la razón áurea
    const u = ((i + rnd(i, 1, opts.seed) * 0.8) * 0.6180339887498949) % 1, from: ArrayLike<number> = rich ?? cum, x = u * from[all - 1]
    let lo = 0, hi = cum.length - 1
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (from[mid] < x) lo = mid + 1
      else hi = mid
    }
    let r = rnd(i, 2, opts.seed), s = rnd(i, 3, opts.seed)
    if (r + s > 1) {
      r = 1 - r
      s = 1 - s
    }
    const a = tris[lo * 3] * 3, b = tris[lo * 3 + 1] * 3, c = tris[lo * 3 + 2] * 3, q = 1 - r - s
    for (let k = 0; k < 3; k++) at[k] = P[a + k] * q + P[b + k] * r + P[c + k] * s
    let k = 1
    if (opts.value) {
      k = Math.min(1, opts.value(ids[lo], q, r, s))
      if (rich ? k <= 0 : rnd(i, 4, opts.seed) >= k) continue
    }
    const p: Vec3 = [at[0], at[1], at[2]]
    if (gap) {
      const g = p.map((v) => Math.floor(v / cell))
      let clear = true
      for (let dx = -1; dx <= 1 && clear; dx++) for (let dy = -1; dy <= 1 && clear; dy++) for (let dz = -1; dz <= 1 && clear; dz++) for (const o of grid.get(`${g[0] + dx},${g[1] + dy},${g[2] + dz}`) ?? []) if (v3.dist(o, p) < gap) clear = false
      if (!clear) continue
      const key = g.join(",")
      grid.set(key, [...(grid.get(key) ?? []), p])
    }
    out.push({ p, n: v3.norm([N[a] * q + N[b] * r + N[c] * s, N[a + 1] * q + N[b + 1] * r + N[c + 1] * s, N[a + 2] * q + N[b + 2] * r + N[c + 2] * s]), k })
  }
  return out
}

export type Strands = {
  length: number
  /** Ancho en la base; la punta acaba en `tip` veces ese ancho. */
  width: number
  tip: number
  segments: number
  /** Cuánto varía el largo de una a otra, de 0 a 1. */
  vary: number
  /** Inclinación al azar en grados, y hacia dónde se peinan (0 = nada; 1 = tumbadas). */
  lean: number
  comb: Vec3
  /** Cuánto se doblan hacia abajo de la base a la punta, en grados. */
  bend: number
  /** Fibras que se juntan por la punta: tamaño del mechón en metros. */
  clump: number
  /** ribbon: cinta plana (hierba); round: tres caras (lana, pelo). */
  shape: "ribbon" | "round"
  seed: number
}

/** Una fibra en cada punto. */
export function strands(spots: Spot[], o: Strands): PolyMesh {
  const b = new MeshBuilder(), S = Math.max(1, o.segments), RAD = Math.PI / 180
  spots.forEach((s, i) => {
    const any: Vec3 = Math.abs(s.n[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0], u = v3.norm(v3.cross(any, s.n)), w = v3.cross(s.n, u)
    const a = rnd(i, 11, o.seed) * 2 * Math.PI, tilt = Math.tan(Math.min(80, o.lean * Math.sqrt(rnd(i, 12, o.seed))) * RAD)
    const side = v3.add(v3.scale(u, Math.cos(a)), v3.scale(w, Math.sin(a)))
    let dir = v3.add(v3.add(s.n, v3.scale(side, tilt)), o.comb)
    if (o.clump > 0) {
      // Cada mechón tira hacia un punto propio
      const c = 1 / o.clump, k = 0.55
      dir = v3.add(dir, v3.add(v3.scale(u, k * noise3(s.p[0] * c, s.p[1] * c, s.p[2] * c, o.seed + 1)), v3.scale(w, k * noise3(s.p[0] * c, s.p[1] * c, s.p[2] * c, o.seed + 2))))
    }
    dir = v3.norm(dir)
    // Se dobla en el plano que forman su dirección y la vertical
    const L = o.length * (1 - o.vary * rnd(i, 13, o.seed)) * (0.4 + 0.6 * s.k), out = v3.norm(v3.sub(dir, v3.scale(s.n, v3.dot(dir, s.n) * 0.999)))
    const across = o.shape === "ribbon" ? v3.norm(v3.cross(dir, side)) : side, bend = (o.bend * RAD * (0.6 + 0.8 * rnd(i, 14, o.seed))) / S
    let p = s.p, d = dir, prev: number[] = []
    for (let k = 0; k <= S; k++) {
      const t = k / S, r = (o.width / 2) * (1 + (o.tip - 1) * t), ring: number[] = []
      if (r < o.width * 0.02) ring.push(b.vertex(p))
      else if (o.shape === "ribbon") ring.push(b.vertex(v3.sub(p, v3.scale(across, r))), b.vertex(v3.add(p, v3.scale(across, r))))
      else {
        const e = v3.norm(v3.sub(across, v3.scale(d, v3.dot(across, d)))), f = v3.cross(d, e)
        for (let q = 0; q < 3; q++) ring.push(b.vertex(v3.add(p, v3.add(v3.scale(e, r * Math.cos(q * 2.0943951)), v3.scale(f, r * Math.sin(q * 2.0943951))))))
      }
      if (prev.length) {
        const n = Math.max(prev.length, ring.length), get = (l: number[], j: number) => l[l.length === 1 ? 0 : j % l.length]
        for (let j = 0; j < (o.shape === "ribbon" ? 1 : n); j++) b.face([get(prev, j), get(prev, j + 1), get(ring, j + 1), get(ring, j)], "strand")
      }
      prev = ring
      if (k === S) break
      p = v3.add(p, v3.scale(d, L / S))
      d = v3.norm(v3.add(v3.scale(d, Math.cos(bend)), v3.scale(out, Math.sin(bend))))
    }
    // Punta roma: se tapa
    if (o.shape === "round" && prev.length > 2) b.face(prev, "strand")
  })
  return b.build()
}

/** Matriz que apoya un objeto en un punto: su Z hacia la normal (`align` = 1) o hacia arriba (0), girado y escalado. */
export function standOn(s: Spot, align: number, turn: number, scale: number, sink: number): Mat4 {
  const z = v3.norm(v3.lerp([0, 0, 1], s.n, align)), any: Vec3 = Math.abs(z[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]
  const y0 = v3.norm(v3.cross(z, any)), x0 = v3.cross(y0, z), c = Math.cos(turn), n = Math.sin(turn)
  const x = v3.add(v3.scale(x0, c), v3.scale(y0, n)), y = v3.cross(z, x), p = v3.sub(s.p, v3.scale(z, sink))
  return [...v3.scale(x, scale), 0, ...v3.scale(y, scale), 0, ...v3.scale(z, scale), 0, ...p, 1]
}
