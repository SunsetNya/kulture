// Una cabellera pelo a pelo, desde unas guías peinadas. Cada pelo nace en su sitio de la piel y copia a las guías de alrededor; luego se junta con sus vecinos
// en mechones, y esos en otros mayores, que se cierran hacia la punta; ondula con su mechón y se encrespa por su cuenta; y unos pocos van sueltos. Cada pelo es
// una cinta más fina que un píxel, girada al azar: la luz no la trata como una superficie, sino como lo que es (src/render/strand.ts).

import { type Vec3, hypot } from "../math/vec.ts"
import { hexToLinear } from "../tex/color.ts"
import { PolyMesh } from "./mesh.ts"
import { evenCurve } from "./hair.ts"

export type Look = {
  /** Tramos de cada pelo, su radio en metros, y lo que queda de él en la punta (0..1). */
  segments: number; radius: number; tip: number
  /** Cuánto manda la guía más cercana: 1, se mezclan todas las de alrededor; 3, cada una hace su mechón. */
  follow: number
  /** Mechones: lo que mide cada uno en la raíz, en metros, y lo que se cierran hacia la punta (0..1). El segundo, los de dentro. */
  clump: number; tight: number; inner: number; innerTight: number
  /** Onda de cada mechón: lo que se aparta y lo que mide, en metros. Encrespado de cada pelo, en metros. */
  wave: number; waveLength: number; frizz: number
  /** Qué parte va suelta, y cuánto se aparta. */
  stray: number; strayFar: number
  /** Lo desigual del corte, de 0 a 1: por mechón y por pelo. */
  cut: number; cutHair: number
  /** Color en la raíz y en la punta, desde qué parte del largo cambia, y lo distinto que es de un mechón a otro. */
  root: string; end: string; from: number; vary: number
  seed: number
}
/** Cuánto queda un punto por fuera de lo de debajo (negativo, dentro), y hacia dónde se sale: escribe en `out`. */
export type Skull = (x: number, y: number, z: number, out: Float64Array) => number

/** Una suerte de 0 a 1 para dos enteros. */
function luck(a: number, b: number): number {
  let h = Math.imul(a ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(b + 0x7f4a7c15, 0xc2b2ae35)
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d); h = Math.imul(h ^ (h >>> 12), 0x297a2d39)
  return ((h ^ (h >>> 15)) >>> 0) / 4294967296
}
const smooth = (x: number): number => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x)), PI2 = 2 * Math.PI

/** Los puntos de `n` sitios más cercanos a cada uno, en una rejilla: el más cercano de `C` a cada raíz. */
function nearestOf(R: Float64Array, C: readonly number[], side: number): Int32Array {
  const cells = new Map<number, number[]>(), key = (x: number, y: number, z: number): number => ((Math.floor(x / side) + 512) * 1024 + Math.floor(y / side) + 512) * 1024 + Math.floor(z / side) + 512, out = new Int32Array(R.length / 3)
  for (const c of C) { const k = key(R[c * 3], R[c * 3 + 1], R[c * 3 + 2]), l = cells.get(k); if (l) l.push(c); else cells.set(k, [c]) }
  for (let s = 0; s < out.length; s++) {
    const x = R[s * 3], y = R[s * 3 + 1], z = R[s * 3 + 2]
    let best = -1, bd = Infinity
    for (let ring = 1; ring < 9 && best < 0; ring++) for (let i = -ring; i <= ring; i++) for (let j = -ring; j <= ring; j++) for (let k = -ring; k <= ring; k++) {
      const l = cells.get(key(x + i * side, y + j * side, z + k * side))
      if (l) for (const c of l) { const d = (R[c * 3] - x) ** 2 + (R[c * 3 + 1] - y) ** 2 + (R[c * 3 + 2] - z) ** 2; if (d < bd) (bd = d), (best = c) }
    }
    out[s] = best < 0 ? C[0] : best
  }
  return out
}

/**
 * La cabellera: `guides`, las curvas peinadas, de la raíz a la punta; `roots`, dónde nace cada pelo (tres números por pelo). `own`: de qué guía es cada uno,
 * si cada guía es un mechón y no se mezclan.
 */
export function groom(guides: readonly (readonly Vec3[])[], roots: Float64Array, o: Look, skull: Skull | null, own: Int32Array | null = null): { mesh: PolyMesh; colors: Float32Array } {
  const N = roots.length / 3, n = o.segments, row = n + 1, G = guides.length, GP = new Float64Array(G * row * 3), GL = new Float64Array(G)
  guides.forEach((g, i) => evenCurve(g, n).forEach((p, k) => { GP.set(p, (i * row + k) * 3); if (k) { const q = (i * row + k) * 3; GL[i] += hypot(GP[q] - GP[q - 3], GP[q + 1] - GP[q - 2], GP[q + 2] - GP[q - 1]) } }))
  // ---- cada pelo, como las guías de alrededor. Las que van a otro lado (al otro lado de una raya) no cuentan
  const H = new Float64Array(N * row * 3), long = new Float64Array(N), near = new Int32Array(4), dist = new Float64Array(4), w = new Float64Array(4), mid = Math.round(n * 0.4)
  for (let s = 0; s < N; s++) {
    const x = roots[s * 3], y = roots[s * 3 + 1], z = roots[s * 3 + 2]
    dist.fill(Infinity)
    if (own) { dist[0] = 0; near[0] = own[s] } else for (let g = 0; g < G; g++) {
      const q = g * row * 3, d = (GP[q] - x) ** 2 + (GP[q + 1] - y) ** 2 + (GP[q + 2] - z) ** 2
      if (d >= dist[3]) continue
      let k = 3
      while (k > 0 && dist[k - 1] > d) { dist[k] = dist[k - 1]; near[k] = near[k - 1]; k-- }
      dist[k] = d; near[k] = g
    }
    let sum = 0
    const a = near[0] * row * 3, am = a + mid * 3
    for (let k = 0; k < 4; k++) {
      if (!Number.isFinite(dist[k])) { w[k] = 0; continue }
      const b = near[k] * row * 3, bm = b + mid * 3, apart = hypot(GP[bm] - GP[am], GP[bm + 1] - GP[am + 1], GP[bm + 2] - GP[am + 2]), born = hypot(GP[b] - GP[a], GP[b + 1] - GP[a + 1], GP[b + 2] - GP[a + 2])
      sum += w[k] = (1 / (dist[k] + 4e-6)) ** o.follow * Math.exp(-((apart / (2.2 * born + 0.012)) ** 2))
    }
    for (let k = 0; k < 4; k++) { w[k] /= sum; long[s] += w[k] ? w[k] * GL[near[k]] : 0 }
    for (let i = 0; i < row; i++) for (let c = 0; c < 3; c++) {
      let v = roots[s * 3 + c]
      for (let k = 0; k < 4; k++) if (w[k] > 1e-4) { const q = near[k] * row * 3; v += w[k] * (GP[q + i * 3 + c] - GP[q + c]) }
      H[(s * row + i) * 3 + c] = v
    }
  }
  // ---- mechones: los de dentro y los mayores, cada uno alrededor de uno de sus pelos
  const area = (size: number): number[] => { const k = Math.max(1, Math.min(N, Math.round(N / Math.max(1, perClump(size))))); return Array.from({ length: k }, (_, i) => i) }
  // Las raíces salen al azar, así que los primeros pelos ya están repartidos. Cuántas caben en un mechón, por lo juntas que están
  let gap = 0
  const some = Math.min(N, 400)
  for (let i = 0; i < some; i++) { let d = Infinity; for (let j = 0; j < Math.min(N, 4000); j++) if (j !== i) d = Math.min(d, (roots[j * 3] - roots[i * 3]) ** 2 + (roots[j * 3 + 1] - roots[i * 3 + 1]) ** 2 + (roots[j * 3 + 2] - roots[i * 3 + 2]) ** 2); gap += Math.sqrt(d) / some }
  // En un plano, la media al más cercano es media raíz del sitio de cada uno
  const each = (2 * gap) ** 2 * (Math.min(N, 4000) / N), perClump = (size: number): number => (Math.PI * (size / 2) ** 2) / each
  const big = o.clump > 0 && !own ? nearestOf(roots, area(o.clump), o.clump) : null, small = o.inner > 0 ? nearestOf(roots, area(o.inner), o.inner) : null
  const nv = N * row * 2, P = new Float64Array(nv * 3), C = new Float32Array(nv * 4), nf = N * n * 2, FO = new Int32Array(nf + 1), FV = new Int32Array(nf * 3), line = new Float64Array(row * 3), cutLine = new Float64Array(row * 3), push = new Float64Array(3)
  const A = [0, 0, 0], B = [0, 0, 0]; hexToLinear(o.root, A); hexToLinear(o.end, B)
  for (let s = 0; s < N; s++) {
    const r = (k: number): number => luck(s + o.seed * 7919, k), wild = r(1) < o.stray, h0 = s * row * 3, mine = big ? big[s] : s, sub = small && (!own || own[small[s]] === own[s]) ? small[s] : s, guide = own ? own[s] : -1, m = (k: number): number => luck((own ? own[s] : mine) + o.seed * 104729, k + 50), K = own ? GP : H, K0 = (own ? guide : mine) * row * 3, e = (k: number): number => luck(sub + o.seed * 1299709, k + 90)
    const tight = wild ? 0.12 : o.tight * (0.55 + 0.45 * m(1)), tight2 = wild ? 0.1 : o.innerTight * (0.6 + 0.4 * e(1)), L = long[s] || 0.1
    // Dos ejes de través, los mismos para todo el mechón: así ondula entero
    const t0x = K[K0 + mid * 3] - K[K0], t0y = K[K0 + mid * 3 + 1] - K[K0 + 1], t0z = K[K0 + mid * 3 + 2] - K[K0 + 2], tl = hypot(t0x, t0y, t0z) || 1, ang = PI2 * m(2)
    let ux = Math.cos(ang), uy = Math.sin(ang), uz = 0.3 * Math.cos(3 * ang); const ud = (ux * t0x + uy * t0y + uz * t0z) / (tl * tl)
    ux -= ud * t0x; uy -= ud * t0y; uz -= ud * t0z; const ul = hypot(ux, uy, uz) || 1; ux /= ul; uy /= ul; uz /= ul
    const vx = (t0y * uz - t0z * uy) / tl, vy = (t0z * ux - t0x * uz) / tl, vz = (t0x * uy - t0y * ux) / tl
    const amp = o.wave * (0.35 + 0.95 * m(3)), turns = L / (o.waveLength * (0.75 + 0.6 * m(4))), ph = PI2 * m(5), amp2 = o.wave * 0.35 * (e(2) - 0.2), ph2 = PI2 * e(3)
    const f1 = PI2 * r(2), f2 = PI2 * r(3), f3 = PI2 * r(4), k1 = 1.2 + 2 * r(5), k2 = 3 + 4 * r(6), fr = o.frizz * (0.3 + 1.4 * r(7) ** 2), far = wild ? o.strayFar * (0.25 + r(8)) : 0, fa = PI2 * r(9), rise = r(10)
    for (let i = 0; i < row; i++) {
      const t = i / n, c2 = tight2 * smooth(t / 0.45), c1 = tight * smooth((t - 0.04) / 0.85) ** 0.8, q = h0 + i * 3, b2 = (sub * row + i) * 3, b1 = K0 + i * 3, ramp = smooth(t / 0.35)
      const a = Math.sin(PI2 * turns * t + ph) * amp * ramp, b = Math.sin(PI2 * turns * t * 0.83 + ph + 1.9) * amp * 0.6 * ramp + Math.sin(PI2 * turns * 1.7 * t + ph2) * amp2 * ramp
      const x1 = Math.sin(PI2 * k1 * t + f1) * fr * ramp + Math.sin(PI2 * k2 * t + f2) * fr * 0.35 * ramp, x2 = Math.sin(PI2 * k1 * t + f3) * fr * ramp + Math.cos(PI2 * k2 * t + f1) * fr * 0.35 * ramp, g = far * t ** 1.6
      for (let c = 0; c < 3; c++) {
        let v = H[q + c]
        v += (H[b2 + c] - v) * c2
        v += (K[b1 + c] + (H[b2 + c] - K[b1 + c]) * 0.25 - v) * c1
        const U = c === 0 ? ux : c === 1 ? uy : uz, W = c === 0 ? vx : c === 1 ? vy : vz
        line[i * 3 + c] = v + U * (a + x1 + g * Math.cos(fa + 2 * t)) + W * (b + x2 + g * Math.sin(fa + 2 * t)) + (c === 2 ? g * 0.5 * (rise - 0.3) : 0)
      }
      if (skull && i > 0) {
        const lift = Math.min(0.0025, 0.0006 + 0.012 * t) * (0.5 + r(11)), d = skull(line[i * 3], line[i * 3 + 1], line[i * 3 + 2], push)
        if (d < lift) for (let c = 0; c < 3; c++) line[i * 3 + c] += push[c] * (lift - d)
      }
    }
    // El corte: hasta dónde llega, y otra vez a tramos iguales
    const until = Math.max(0.25, 1 - o.cut * m(6) ** 1.4 - o.cutHair * r(12) ** 1.6)
    for (let i = 0; i < row; i++) { const x = Math.min(n - 1e-9, (i / n) * until * n), k = Math.floor(x), f = x - k; for (let c = 0; c < 3; c++) cutLine[i * 3 + c] = line[k * 3 + c] + (line[k * 3 + 3 + c] - line[k * 3 + c]) * f }
    // La cinta: dos hilos de puntos, a un lado y a otro de la curva
    const spin = PI2 * r(13); let sx = Math.cos(spin), sy = Math.sin(spin), sz = Math.sin(spin * 2.3)
    const tone = 1 + o.vary * (1.3 * (m(7) - 0.5) + 0.9 * (e(4) - 0.5) + 0.7 * (r(14) - 0.5)), warm = Math.min(1, Math.max(0, 0.5 + o.vary * (m(8) - 0.5) * 1.6)), v0 = s * row * 2
    for (let i = 0; i < row; i++) {
      const p = i * 3, a = Math.max(0, i - 1) * 3, b = Math.min(n, i + 1) * 3
      let tx = cutLine[b] - cutLine[a], ty = cutLine[b + 1] - cutLine[a + 1], tz = cutLine[b + 2] - cutLine[a + 2]
      const l = hypot(tx, ty, tz) || 1; tx /= l; ty /= l; tz /= l
      const d = sx * tx + sy * ty + sz * tz; sx -= d * tx; sy -= d * ty; sz -= d * tz
      const sl = hypot(sx, sy, sz) || 1; sx /= sl; sy /= sl; sz /= sl
      const t = i / n, R = o.radius * (0.8 + 0.4 * r(15)) * (1 - (1 - o.tip) * smooth((t - 0.45) / 0.55)), v = v0 + i * 2, mixin = smooth((t * until - o.from) / Math.max(0.05, 1 - o.from)) * (0.35 + 1.3 * warm)
      for (let k = 0; k < 2; k++) {
        const z = k ? 1 : -1, at = (v + k) * 3
        P[at] = cutLine[p] + sx * R * z; P[at + 1] = cutLine[p + 1] + sy * R * z; P[at + 2] = cutLine[p + 2] + sz * R * z
        for (let c = 0; c < 3; c++) C[(v + k) * 4 + c] = Math.max(0, (A[c] + (B[c] - A[c]) * Math.min(1, mixin)) * tone)
        C[(v + k) * 4 + 3] = 1
      }
      if (i < n) { const f = (s * n + i) * 6; FV[f] = v; FV[f + 1] = v + 2; FV[f + 2] = v + 3; FV[f + 3] = v; FV[f + 4] = v + 3; FV[f + 5] = v + 1 }
    }
  }
  for (let f = 0; f <= nf; f++) FO[f] = f * 3
  return { mesh: new PolyMesh(P, FO, FV, new Uint16Array(nf), new Uint16Array(nf), ["pelo"]), colors: C }
}
