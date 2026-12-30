// La piel de un líquido: de sus partículas a una superficie cerrada y lisa, que llega hasta la pared del recipiente.
//
// Cada partícula no es una bola sino una lenteja: se mira cómo están repartidas las de alrededor y se aplasta igual (Yu y Turk). Así la
// superficie de un vaso sale plana, un chorro sale fino y redondo, y una gota suelta sigue siendo una gota.

import { type Vec3 } from "../math/vec.ts"
import { CONTACTS, type Collider, DEPTH, contactsOf } from "../cloth/collider.ts"
import { Probe } from "../query/probe.ts"
import { net, relaxed } from "../mesh/net.ts"

/** Lo que hace falta para hacer la piel de cualquier fotograma: la caja, la celda del cálculo (las partículas van separadas la mitad) y lo que se sabe de las paredes. */
export type Mould = { readonly lo: Vec3; readonly h: number; readonly n: readonly number[]; readonly walls: Collider | null; readonly shut: Uint8Array | null }
export function mouldOf(lo: Vec3, hi: Vec3, h: number, walls: Collider | null): Mould {
  const g = 0.5 * h, n = [0, 1, 2].map((c) => Math.ceil((hi[c] - lo[c]) / g) + 1)
  return { lo, h, n, walls, shut: walls && gates(lo, n, g, walls) }
}
/** La superficie de un fotograma, en cuadros. */
export type Skin = { readonly P: Float64Array; readonly Q: Uint32Array }
/** Hace pieles con un molde. */
export function skinner({ lo, h, n, walls, shut }: Mould): (P: ArrayLike<number>) => Skin {
  const probe = walls && new Probe(walls.tri, new Float32Array(walls.tri.length))
  // Solo el trozo de caja donde hay agua, en los mismos nudos
  return (P) => {
    const g = 0.5 * h, a = [0, 1, 2].map(() => Infinity), b = [0, 1, 2].map(() => -Infinity)
    for (let i = 0; i < P.length; i++) (a[i % 3] = Math.min(a[i % 3], P[i])), (b[i % 3] = Math.max(b[i % 3], P[i]))
    // De dos en dos nudos: las celdas del cálculo caen igual
    const i0 = a.map((v, c) => Math.max(0, 2 * Math.floor((v - lo[c]) / h) - 8)), m = b.map((v, c) => Math.min(n[c], Math.ceil((v - lo[c]) / g) + 9) - i0[c])
    if (!P.length || m.some((v) => v < 4)) return NONE
    const cut = shut && new Uint8Array(m[0] * m[1] * m[2])
    if (cut) for (let z = 0; z < m[2]; z++) for (let y = 0; y < m[1]; y++) { const o = i0[0] + n[0] * (i0[1] + y + n[1] * (i0[2] + z)); cut.set(shut.subarray(o, o + m[0]), m[0] * (y + m[1] * z)) }
    return skinOf(P, h, walls, i0.map((v, c) => lo[c] + v * g) as Vec3, m, cut, probe)
  }
}
const NONE: Skin = { P: new Float64Array(0), Q: new Uint32Array(0) }
/** Marcas de un nudo: está dentro de una pared; hay una a menos de dos celdas y media. */
const SOLID = 8, CLOSE = 16
/** Hasta cuántos nudos se tiene por un hueco falso, de los que deja el reparto de las partículas. */
const BUBBLE = 400
/** De cada nudo de la rejilla, por cuáles de sus tres lados siguientes hay una pared antes de llegar al otro (1, 2 y 4), y si está dentro de una. */
function gates(lo: Vec3, [nx, ny, nz]: readonly number[], g: number, walls: Collider): Uint8Array {
  const out = new Uint8Array(nx * ny * nz), tmp = new Float64Array(6 * CONTACTS), probe = new Probe(walls.tri, new Float32Array(walls.tri.length)), ways: Vec3[] = [[1, 0, 0], [0, 1, 0], [0, 0, 1]], inner: number[] = []
  for (let k = 0, o = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++, o++) {
    const p: Vec3 = [lo[0] + i * g, lo[1] + j * g, lo[2] + k * g]
    if (!contactsOf(walls, p[0], p[1], p[2], 5 * g, tmp, 0)) continue
    out[o] |= CLOSE
    if (DEPTH[0] < 0) { out[o] |= SOLID; inner.push(o) }
    if (Math.abs(DEPTH[0]) > 1.8 * g) continue
    ways.forEach((d, a) => { if (probe.cast(p, d, g)) out[o] |= 1 << a })
  }
  // Lo más hondo de una pared gruesa, desde lo que ya se sabe que es pared. Cerca de la superficie ya se sabe de cada uno
  const steps = [1, nx, nx * ny]
  for (let q = 0; q < inner.length; q++) for (const e of steps) for (const t of [inner[q] - e, inner[q] + e]) if (t >= 0 && t < out.length && !(out[t] & (SOLID | CLOSE))) { out[t] |= SOLID; inner.push(t) }
  return out
}
function skinOf(P: ArrayLike<number>, h: number, walls: Collider | null, lo: Vec3, [nx, ny, nz]: readonly number[], shut: Uint8Array | null, probe: Probe | null, into = 2e-4): Skin {
  const own = Math.floor(P.length / 3), N = nx * ny * nz
  if (!own) return NONE
  const close = (x: number, y: number, z: number): boolean => { const i = Math.floor((x - lo[0]) / (0.5 * h)), j = Math.floor((y - lo[1]) / (0.5 * h)), k = Math.floor((z - lo[2]) / (0.5 * h)); return i >= 0 && j >= 0 && k >= 0 && i < nx && j < ny && k < nz && !!(shut![i + nx * (j + ny * k)] & CLOSE) }, all = walls ? lined(P, h, walls, close) : P, g = 0.5 * h, F = new Float32Array(N).fill(LEVEL), n = all.length / 3
  // En medio del agua no hace falta mirar una a una: con las 26 celdas de alrededor llenas, es agua
  const cx = Math.ceil(nx / 2) + 1, cy = Math.ceil(ny / 2) + 1, cz = Math.ceil(nz / 2) + 1, full = new Uint16Array(cx * cy * cz), deep = new Uint8Array(cx * cy * cz), cellOf = (q: number): number => { const i = Math.floor((all[q * 3] - lo[0]) / h), j = Math.floor((all[q * 3 + 1] - lo[1]) / h), k = Math.floor((all[q * 3 + 2] - lo[2]) / h); return i < 0 || j < 0 || k < 0 || i >= cx || j >= cy || k >= cz ? -1 : i + cx * (j + cy * k) }
  for (let q = 0; q < n; q++) { const c = cellOf(q); if (c >= 0) full[c]++ }
  for (let k = 1; k < cz - 1; k++) for (let j = 1; j < cy - 1; j++) for (let i = 1; i < cx - 1; i++) {
    let all26 = true
    for (let c = -1; c <= 1 && all26; c++) for (let b = -1; b <= 1 && all26; b++) for (let a = -1; a <= 1; a++) if (full[i + a + cx * (j + b + cy * (k + c))] < 4) { all26 = false; break }
    if (!all26) continue
    deep[i + cx * (j + cy * k)] = 1
    for (let c = 0; c <= 2; c++) for (let b = 0; b <= 2; b++) for (let a = 0; a <= 2; a++) { const x = 2 * i + a, y = 2 * j + b, z = 2 * k + c; if (x < nx && y < ny && z < nz) F[x + nx * (y + ny * z)] = -1 }
  }
  const { X, G, size } = lentils(all, n, h, (q) => { const c = cellOf(q); return c >= 0 && !!deep[c] })
  for (let q = 0; q < n; q++) {
    if (!size[q * 4]) continue
    const x = X[q * 3], y = X[q * 3 + 1], z = X[q * 3 + 2], o = q * 6, a = G[o], b = G[o + 1], c = G[o + 2], d = G[o + 3], e = G[o + 4], f = G[o + 5], far = size[q * 4], w = size[q * 4 + 3]
    const i0 = Math.max(0, Math.ceil((x - far - lo[0]) / g)), i1 = Math.min(nx - 1, Math.floor((x + far - lo[0]) / g)), j0 = Math.max(0, Math.ceil((y - far - lo[1]) / g)), j1 = Math.min(ny - 1, Math.floor((y + far - lo[1]) / g)), k0 = Math.max(0, Math.ceil((z - far - lo[2]) / g)), k1 = Math.min(nz - 1, Math.floor((z + far - lo[2]) / g))
    for (let k = k0; k <= k1; k++) for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const dx = lo[0] + i * g - x, dy = lo[1] + j * g - y, dz = lo[2] + k * g - z
      // Distancia en la lenteja, al cuadrado: dᵀ·G·d
      const s = a * dx * dx + b * dy * dy + c * dz * dz + 2 * (d * dx * dy + e * dx * dz + f * dy * dz)
      if (s < 1) F[i + nx * (j + ny * k)] -= w * (1 - s) * (1 - s) * (1 - s)
    }
  }
  // El borde de la caja es siempre aire; y el hueco al que el aire no llega sin cruzar una pared o el agua, no es hueco
  const air = new Uint8Array(N), queue = new Int32Array(N), steps = [1, nx, nx * ny], dims = [nx, ny, nz]
  let from = 0, to = 0
  for (let k = 0, o = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++, o++) if (i === 0 || j === 0 || k === 0 || i === nx - 1 || j === ny - 1 || k === nz - 1) (F[o] = LEVEL), (air[o] = 1), (queue[to++] = o)
  while (from < to) {
    const o = queue[from++], at = [o % nx, Math.floor(o / nx) % ny, Math.floor(o / (nx * ny))]
    for (let a = 0; a < 3; a++) {
      const up = o + steps[a], down = o - steps[a]
      if (at[a] + 1 < dims[a] && !air[up] && F[up] > 0 && !(shut && (shut[up] & SOLID || shut[o] & (1 << a)))) (air[up] = 1), (queue[to++] = up)
      if (at[a] > 0 && !air[down] && F[down] > 0 && !(shut && shut[down] & (SOLID | (1 << a)))) (air[down] = 1), (queue[to++] = down)
    }
  }
  // Uno grande sí: el aire de una botella cerrada
  for (let s = 0; s < N; s++) {
    if (air[s] || !(F[s] > 0) || (shut && shut[s] & SOLID)) continue
    from = to = 0
    air[s] = 1
    queue[to++] = s
    while (from < to) {
      const o = queue[from++]
      for (let a = 0; a < 3; a++) for (const t of [o - steps[a], o + steps[a]]) if (!air[t] && F[t] > 0 && !(shut && (shut[t] & SOLID || shut[Math.min(o, t)] & (1 << a)))) (air[t] = 1), (queue[to++] = t)
    }
    if (to < BUBBLE) for (let q = 0; q < to; q++) F[queue[q]] = -0.5 * LEVEL
  }
  const raw = net(F, lo, dims, g)
  if (!raw) return NONE
  const { P: V, Q } = relaxed(raw, SMOOTH), tmp = new Float64Array(6 * CONTACTS), out = new Float64Array(V.length), near = walls && finder(P, own, h)
  for (let i = 0; i < V.length; i += 3) {
    let x = V[i], y = V[i + 1], z = V[i + 2]
    if (walls && close(x, y, z) && contactsOf(walls, x, y, z, 1.6 * h, tmp, 0)) {
      // Hasta la pared y un poco dentro. De qué lado de la pared es lo dice el agua: lo que tapa la pared desde la partícula más cercana está al otro
      const q = near!(x, y, z) * 3, d: Vec3 = [x - P[q], y - P[q + 1], z - P[q + 2]], l = Math.hypot(...d), hit = l > 1e-9 ? probe!.cast([P[q], P[q + 1], P[q + 2]], [d[0] / l, d[1] / l, d[2] / l], l) : null
      if (hit) contactsOf(walls, hit.point[0] - (d[0] / l) * 0.01 * h, hit.point[1] - (d[1] / l) * 0.01 * h, hit.point[2] - (d[2] / l) * 0.01 * h, 0.1 * h, tmp, 0)
      if (hit || DEPTH[0] < 0.3 * h) (x = tmp[0] - tmp[3] * into), (y = tmp[1] - tmp[4] * into), (z = tmp[2] - tmp[5] * into)
    }
    out[i] = x; out[i + 1] = y; out[i + 2] = z
  }
  return { P: out, Q: Uint32Array.from(Q.flat()) }
}
/** Las partículas y, detrás de las que están junto a una pared, una fila hasta pasarla: así el líquido llega a ella en vez de redondearse antes. */
function lined(P: ArrayLike<number>, h: number, walls: Collider, close: (x: number, y: number, z: number) => boolean): Float64Array {
  const out: number[] = Array.from(P), tmp = new Float64Array(6 * CONTACTS)
  for (let q = 0; q < P.length; q += 3) {
    if (!close(P[q], P[q + 1], P[q + 2])) continue
    const c = contactsOf(walls, P[q], P[q + 1], P[q + 2], 1.1 * h, tmp, 0)
    for (let i = 0; i < c; i++) {
      const o = i * 6, d = (P[q] - tmp[o]) * tmp[o + 3] + (P[q + 1] - tmp[o + 1]) * tmp[o + 4] + (P[q + 2] - tmp[o + 2]) * tmp[o + 5]
      for (let far = 0.5 * h; far < d + 0.8 * h; far += 0.5 * h) out.push(P[q] - tmp[o + 3] * far, P[q + 1] - tmp[o + 4] * far, P[q + 2] - tmp[o + 5] * far)
    }
  }
  return Float64Array.from(out)
}
/** Busca la partícula más cercana a un punto (o una cualquiera de las que tenga a dos celdas). */
function finder(P: ArrayLike<number>, n: number, h: number): (x: number, y: number, z: number) => number {
  const cells = new Map<number, number[]>(), key = (i: number, j: number, k: number): number => (i + 2048) * 4096 * 4096 + (j + 2048) * 4096 + (k + 2048), inv = 1 / h
  for (let q = 0; q < n; q++) { const k = key(Math.floor(P[q * 3] * inv), Math.floor(P[q * 3 + 1] * inv), Math.floor(P[q * 3 + 2] * inv)), l = cells.get(k); if (l) l.push(q); else cells.set(k, [q]) }
  return (x, y, z) => {
    const i0 = Math.floor(x * inv), j0 = Math.floor(y * inv), k0 = Math.floor(z * inv)
    let best = 0, far = Infinity
    for (let r = 1; r <= 3 && far === Infinity; r++) for (let i = i0 - r; i <= i0 + r; i++) for (let j = j0 - r; j <= j0 + r; j++) for (let k = k0 - r; k <= k0 + r; k++) for (const q of cells.get(key(i, j, k)) ?? []) { const d = (P[q * 3] - x) ** 2 + (P[q * 3 + 1] - y) ** 2 + (P[q * 3 + 2] - z) ** 2; if (d < far) (far = d), (best = q) }
    return best
  }
}
/** Lo que se alisa la malla: cada vuelta quita los escalones de la rejilla sin encogerla. */
const SMOOTH = 10
/** Lo que mide una lenteja en medio del líquido, en celdas. */
const WIDE = 1.35
/** Lo que tiene que sumar un punto para estar dentro, si en medio del líquido se suma 1. */
const LEVEL = 0.6

/** Las partículas, un poco más juntas con las suyas, y la forma de cada una: la matriz (xx, yy, zz, xy, xz, yz), hasta dónde llega y lo que pesa. */
function lentils(P: ArrayLike<number>, n: number, h: number, skip: (q: number) => boolean): { X: Float64Array; G: Float64Array; size: Float64Array } {
  const R = 1.1 * h, inv = 1 / R, X = new Float64Array(n * 3), G = new Float64Array(n * 6), size = new Float64Array(n * 4), lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity]
  for (let i = 0; i < n * 3; i++) (lo[i % 3] = Math.min(lo[i % 3], P[i])), (hi[i % 3] = Math.max(hi[i % 3], P[i]))
  const dims = [0, 1, 2].map((c) => Math.floor((hi[c] - lo[c]) * inv) + 1), cell = (q: number): number => Math.floor((P[q * 3] - lo[0]) * inv) + dims[0] * (Math.floor((P[q * 3 + 1] - lo[1]) * inv) + dims[1] * Math.floor((P[q * 3 + 2] - lo[2]) * inv))
  const start = new Int32Array(dims[0] * dims[1] * dims[2] + 1), list = new Int32Array(n)
  for (let q = 0; q < n; q++) start[cell(q) + 1]++
  for (let i = 1; i < start.length; i++) start[i] += start[i - 1]
  const at = start.slice()
  for (let q = 0; q < n; q++) list[at[cell(q)]++] = q
  const unit = (0.5 * h) ** 3, A = new Float64Array(9), E = new Float64Array(9)
  for (let q = 0; q < n; q++) {
    if (skip(q)) continue
    const x = P[q * 3], y = P[q * 3 + 1], z = P[q * 3 + 2], ci = Math.floor((x - lo[0]) * inv), cj = Math.floor((y - lo[1]) * inv), ck = Math.floor((z - lo[2]) * inv)
    let w = 0, mx = 0, my = 0, mz = 0, xx = 0, yy = 0, zz = 0, xy = 0, xz = 0, yz = 0, near = 0
    for (let k = Math.max(0, ck - 1); k <= Math.min(dims[2] - 1, ck + 1); k++) for (let j = Math.max(0, cj - 1); j <= Math.min(dims[1] - 1, cj + 1); j++) for (let i = Math.max(0, ci - 1); i <= Math.min(dims[0] - 1, ci + 1); i++) {
      const c = i + dims[0] * (j + dims[1] * k)
      for (let t = start[c]; t < start[c + 1]; t++) {
        const o = list[t] * 3, dx = P[o] - x, dy = P[o + 1] - y, dz = P[o + 2] - z, d2 = (dx * dx + dy * dy + dz * dz) * inv * inv
        if (d2 >= 1) continue
        const s = 1 - d2 * Math.sqrt(d2)
        near++; w += s; mx += s * dx; my += s * dy; mz += s * dz
        xx += s * dx * dx; yy += s * dy * dy; zz += s * dz * dz; xy += s * dx * dy; xz += s * dx * dz; yz += s * dy * dz
      }
    }
    mx /= w; my /= w; mz /= w
    X[q * 3] = x + 0.9 * mx; X[q * 3 + 1] = y + 0.9 * my; X[q * 3 + 2] = z + 0.9 * mz
    // Hacia dónde se reparten: los tres ejes y lo que se abren en cada uno. Una suelta es una bola
    let r0 = 0.5 * h, r1 = r0, r2 = r0
    if (near > 8) {
      A[0] = xx / w - mx * mx; A[4] = yy / w - my * my; A[8] = zz / w - mz * mz; A[1] = A[3] = xy / w - mx * my; A[2] = A[6] = xz / w - mx * mz; A[5] = A[7] = yz / w - my * mz
      eigen(A, E)
      const s0 = Math.sqrt(Math.max(0, A[0])), s1 = Math.sqrt(Math.max(0, A[4])), s2 = Math.sqrt(Math.max(0, A[8])), most = Math.max(s0, s1, s2), k = WIDE / SPREAD
      ;(r0 = Math.max(s0, most / 4) * k), (r1 = Math.max(s1, most / 4) * k), (r2 = Math.max(s2, most / 4) * k)
    } else { E.fill(0); E[0] = E[4] = E[8] = 1 }
    const a = 1 / (r0 * r0), b = 1 / (r1 * r1), c = 1 / (r2 * r2), o = q * 6
    G[o] = a * E[0] * E[0] + b * E[1] * E[1] + c * E[2] * E[2]
    G[o + 1] = a * E[3] * E[3] + b * E[4] * E[4] + c * E[5] * E[5]
    G[o + 2] = a * E[6] * E[6] + b * E[7] * E[7] + c * E[8] * E[8]
    G[o + 3] = a * E[0] * E[3] + b * E[1] * E[4] + c * E[2] * E[5]
    G[o + 4] = a * E[0] * E[6] + b * E[1] * E[7] + c * E[2] * E[8]
    G[o + 5] = a * E[3] * E[6] + b * E[4] * E[7] + c * E[5] * E[8]
    size[q * 4] = Math.max(r0, r1, r2)
    // Lo que suma una lenteja en todo el espacio es su volumen: el del agua que lleva (∫(1−s²)³ de la bola de radio 1 = 64π/315)
    size[q * 4 + 3] = unit / (0.6382 * r0 * r1 * r2)
  }
  return { X, G, size }
}
/** Lo que se abren las partículas en medio del líquido, en partes de `h`, por lo que debe medir ahí su lenteja (de radio `h`). */
const SPREAD = 0.45

/** Ejes de una matriz simétrica de 3×3 (Jacobi): los valores quedan en la diagonal de `A` y los ejes, en las columnas de `E`. */
function eigen(A: Float64Array, E: Float64Array): void {
  E.fill(0)
  E[0] = E[4] = E[8] = 1
  for (let sweep = 0; sweep < 6; sweep++) {
    if (A[1] * A[1] + A[2] * A[2] + A[5] * A[5] < 1e-20 * (A[0] + A[4] + A[8]) ** 2) return
    for (const [p, q] of PAIRS) {
      const pq = A[p * 3 + q]
      if (Math.abs(pq) < 1e-300) continue
      const t0 = (A[q * 4] - A[p * 4]) / (2 * pq), t = Math.sign(t0 || 1) / (Math.abs(t0) + Math.sqrt(t0 * t0 + 1)), c = 1 / Math.sqrt(t * t + 1), s = t * c
      for (let k = 0; k < 3; k++) { const a = A[k * 3 + p], b = A[k * 3 + q]; A[k * 3 + p] = c * a - s * b; A[k * 3 + q] = s * a + c * b }
      for (let k = 0; k < 3; k++) { const a = A[p * 3 + k], b = A[q * 3 + k]; A[p * 3 + k] = c * a - s * b; A[q * 3 + k] = s * a + c * b }
      for (let k = 0; k < 3; k++) { const a = E[k * 3 + p], b = E[k * 3 + q]; E[k * 3 + p] = c * a - s * b; E[k * 3 + q] = s * a + c * b }
    }
  }
}
const PAIRS = [[0, 1], [0, 2], [1, 2]] as const
