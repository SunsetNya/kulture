// Lo fina que es una pieza por la que pasea la luz: el trazador lo necesita para que devuelva el color pedido (`medium` en integrator.ts).
//
// Lo que cuenta es por dónde se puede escapar la luz. Un grano suelto de 3 mm es fino; un párpado de 1 mm metido en la cara, no: por detrás sigue la
// cara. Así que a lo que esté encajado en algo más grueso le vale el grueso de ese otro.

import { derived } from "../core/attic.ts"
import { type Obj, neutralMesh } from "../core/doc.ts"
import { type Mat4, m4 } from "../math/vec.ts"
import type { PolyMesh } from "../mesh/mesh.ts"

/** El área de un triángulo de una malla, por dos. Los tres, donde empiezan en `P`. */
function twice(P: ArrayLike<number>, o: number, p: number, q: number): number {
  const ux = P[p] - P[o], uy = P[p + 1] - P[o + 1], uz = P[p + 2] - P[o + 2], vx = P[q] - P[o], vy = P[q + 1] - P[o + 1], vz = P[q + 2] - P[o + 2], x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx
  return Math.sqrt(x * x + y * y + z * z)
}
const sizes = derived<PolyMesh, { area: number; across: number }>()
/** El área de una malla cerrada (por dos) y lo que mide de cara a cara, de media, por donde la cruce una recta cualquiera (Cauchy); 0 si está del revés. Sin pasar por `faceNormals`, que se guarda. */
function sizeOf(m: PolyMesh): { area: number; across: number } {
  let d = sizes.get(m)
  if (!d) {
    const { P, FO, FV } = m
    let area = 0
    for (let f = 0; f < m.nf; f++) for (let k = FO[f] + 1, o = FV[FO[f]] * 3; k + 1 < FO[f + 1]; k++) area += twice(P, o, FV[k] * 3, FV[k + 1] * 3)
    sizes.set(m, (d = { area, across: Math.max(0, (8 * m.volume()) / (area || 1)) }))
  }
  return d
}

/** Unos cuantos puntos repartidos por la superficie de una malla, según su área. */
function spots(m: PolyMesh, n: number): number[] {
  const { P, FO, FV } = m, step = sizeOf(m).area / n, out: number[] = []
  let sum = 0
  for (let f = 0; f < m.nf; f++) for (let k = FO[f] + 1, a = FV[FO[f]] * 3; k + 1 < FO[f + 1]; k++) {
    const b = FV[k] * 3, c = FV[k + 1] * 3
    // En un triángulo grande caen varios, cada uno en su sitio
    for (sum += twice(P, a, b, c); sum > (out.length / 3 + 0.5) * step && out.length < n * 3; ) {
      const i = out.length / 3, r = Math.sqrt((i * 0.7548776662466927 + 0.31) % 1), s = (i * 0.5698402909980532 + 0.17) % 1
      for (let x = 0; x < 3; x++) out.push(P[a + x] * (1 - r) + P[b + x] * r * (1 - s) + P[c + x] * r * s)
    }
  }
  return out
}

/** Cuántos puntos de una pieza se miran para saber si está metida en otra, y desde cuántos dentro (de uno) cuenta y con cuántos cuenta del todo: una nube de gotas que roza algo no está encajada, y no puede parpadear. */
const POINTS = 64, GRAZE = 0.08, SET_IN = 0.18
const dots = derived<PolyMesh, number[]>()
/** Los rayos con los que se mira van a lo largo de x, torcidos una pizca para no ir por ninguna arista. */
const TY = 0.01373, TZ = 0.00719, SIDE = 32
/**
 * Cuáles de unos puntos caen dentro de una malla (1). De cada punto: x, y su sitio visto a lo largo de esos rayos. Los puntos, que son pocos, van
 * repartidos en cuadros, y los triángulos se pasan una vez: casi ninguno tiene un punto en su cuadro.
 */
function within({ P, FO, FV, nf }: PolyMesh, Q: number[]): Uint8Array {
  const n = Q.length / 3, odd = new Uint8Array(n), head = new Int32Array(SIDE * SIDE).fill(-1), next = new Int32Array(n)
  let y0 = Infinity, y1 = -Infinity, z0 = Infinity, z1 = -Infinity
  for (let i = 0; i < Q.length; i += 3) (y0 = Math.min(y0, Q[i + 1])), (y1 = Math.max(y1, Q[i + 1])), (z0 = Math.min(z0, Q[i + 2])), (z1 = Math.max(z1, Q[i + 2]))
  const ky = (SIDE - 1e-6) / (y1 - y0 || 1), kz = (SIDE - 1e-6) / (z1 - z0 || 1)
  for (let i = 0; i < n; i++) {
    const c = Math.floor((Q[i * 3 + 2] - z0) * kz) * SIDE + Math.floor((Q[i * 3 + 1] - y0) * ky)
    next[i] = head[c]
    head[c] = i
  }
  for (let f = 0; f < nf; f++) for (let k = FO[f] + 1, o = FV[FO[f]] * 3; k + 1 < FO[f + 1]; k++) {
    const p = FV[k] * 3, q = FV[k + 1] * 3, ay = P[o + 1] - TY * P[o], by = P[p + 1] - TY * P[p], cy = P[q + 1] - TY * P[q]
    const lo = ay < by ? (ay < cy ? ay : cy) : by < cy ? by : cy, hi = ay > by ? (ay > cy ? ay : cy) : by > cy ? by : cy
    if (hi < y0 || lo > y1) continue
    const az = P[o + 2] - TZ * P[o], bz = P[p + 2] - TZ * P[p], cz = P[q + 2] - TZ * P[q]
    const low = az < bz ? (az < cz ? az : cz) : bz < cz ? bz : cz, high = az > bz ? (az > cz ? az : cz) : bz > cz ? bz : cz
    if (high < z0 || low > z1) continue
    const i1 = hi >= y1 ? SIDE - 1 : Math.floor((hi - y0) * ky), j1 = high >= z1 ? SIDE - 1 : Math.floor((high - z0) * kz), area = (by - ay) * (cz - az) - (bz - az) * (cy - ay)
    for (let j = low <= z0 ? 0 : Math.floor((low - z0) * kz); j <= j1; j++) for (let i = lo <= y0 ? 0 : Math.floor((lo - y0) * ky); i <= i1; i++) for (let t = head[j * SIDE + i]; t >= 0; t = next[t]) {
      const y = Q[t * 3 + 1] - ay, z = Q[t * 3 + 2] - az, u = (y * (cz - az) - z * (cy - ay)) / area, v = ((by - ay) * z - (bz - az) * y) / area
      // Cuántas veces cruza el rayo la malla: un número impar, está dentro
      if (u >= 0 && v >= 0 && u + v < 1 && P[o] + u * (P[p] - P[o]) + v * (P[q] - P[o]) > Q[t * 3]) odd[t] ^= 1
    }
  }
  return odd
}

type Lump = { i: number; mesh: PolyMesh; world: Mat4; back: Mat4 | null; thin: number; box: number[] }
/** Lo que puede haberse movido una respecto a la otra, en partes de lo que mide, sin volver a mirarlo. */
const BUDGE = 0.05
/** Las que se recuerdan de cada malla. Con menos de las que tenga alrededor (una bruma de zumo tocaba 17) se volvería a mirar todo en cada fotograma. */
const KEPT = 200
/** Dos piezas que se tocan: qué parte de la superficie de `a` cae dentro de `b`, con `at`, que lleva de una a la otra. */
type Pair = { b: PolyMesh; at: Mat4; part: number }
/** De cada malla, las últimas que se han mirado: las copias (los dos ojos) comparten la misma, cada una en su sitio. */
const known = derived<PolyMesh, Pair[]>()
/** Lo que se ha movido como mucho una esquina de la caja de una malla al cambiar de sitio, en partes de esa caja. */
function moved(m: PolyMesh, was: Mat4, is: Mat4): number {
  const { min, max } = m.bbox()
  let most = 0, size = 0
  for (let r = 0; r < 3; r++) {
    let step = Math.abs(is[12 + r] - was[12 + r] + [0, 1, 2].reduce((s, c) => s + ((is[c * 4 + r] - was[c * 4 + r]) * (min[c] + max[c])) / 2, 0)), wide = 0
    for (let c = 0; c < 3; c++) (step += (Math.abs(is[c * 4 + r] - was[c * 4 + r]) * (max[c] - min[c])) / 2), (wide += Math.abs(is[c * 4 + r]) * (max[c] - min[c]))
    most = Math.max(most, step)
    size = Math.max(size, wide)
  }
  return most / (size || 1)
}
/** De cada pieza por la que pasea la luz (cerrada, y con su sitio en el mundo), uno partido por lo que mide de cara a cara. */
export function thinness(solids: readonly { i: number; o: Obj; world: Mat4 }[]): Map<number, number> {
  const all = solids.flatMap(({ i, o, world }): Lump[] => {
    const mesh = neutralMesh(o), thin = 1 / (sizeOf(mesh).across * Math.cbrt(Math.abs(m4.det3(world))))
    // Encogida hasta no verse, da igual
    if (!(thin < 1e6)) return []
    const { min, max } = mesh.bbox(), box = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity]
    for (let c = 0; c < 8; c++) m4.point(world, [c & 1 ? max[0] : min[0], c & 2 ? max[1] : min[1], c & 4 ? max[2] : min[2]]).forEach((x, k) => { box[k] = Math.min(box[k], x); box[k + 3] = Math.max(box[k + 3], x) })
    return [{ i, mesh, world, back: null, thin, box }]
  })
  // De más gruesa a más fina: las que pueden abrazar a otra van delante
  all.sort((a, b) => a.thin - b.thin)
  const met: { a: Lump; b: Lump; pair: Pair }[] = [], asks = new Map<PolyMesh, { pairs: { pair: Pair; from: number }[]; Q: number[] }>()
  all.forEach((a, k) => {
    for (let j = 0; j < k && all[j].thin < a.thin / 1.5; j++) {
      const b = all[j]
      if (a.box[0] > b.box[3] || a.box[3] < b.box[0] || a.box[1] > b.box[4] || a.box[4] < b.box[1] || a.box[2] > b.box[5] || a.box[5] < b.box[2]) continue
      const at = m4.mul((b.back ??= m4.invert(b.world)), a.world), list = known.get(a.mesh) ?? [], old = list.find((h) => h.b === b.mesh && moved(a.mesh, h.at, at) < BUDGE)
      if (old) {
        met.push({ a, b, pair: old })
        continue
      }
      const pair: Pair = { b: b.mesh, at, part: 0 }, { min, max } = b.mesh.bbox()
      known.set(a.mesh, [...list.slice(1 - KEPT), pair])
      met.push({ a, b, pair })
      let S = dots.get(a.mesh), ask = asks.get(b.mesh)
      if (!S) dots.set(a.mesh, (S = spots(a.mesh, POINTS)))
      const from = ask?.Q.length ?? 0
      for (let i = 0; i < S.length; i += 3) {
        const u = S[i], v = S[i + 1], w = S[i + 2], x = at[0] * u + at[4] * v + at[8] * w + at[12], y = at[1] * u + at[5] * v + at[9] * w + at[13], z = at[2] * u + at[6] * v + at[10] * w + at[14]
        if (x < min[0] || y < min[1] || z < min[2] || x > max[0] || y > max[1] || z > max[2]) continue
        if (!ask) asks.set(b.mesh, (ask = { pairs: [], Q: [] }))
        ask.Q.push(x, y - TY * x, z - TZ * x)
      }
      if (ask && ask.Q.length > from) ask.pairs.push({ pair, from })
    }
  })
  for (const [mesh, { pairs, Q }] of asks) {
    const odd = within(mesh, Q)
    pairs.forEach(({ pair, from }, i) => { for (let t = from / 3, end = (pairs[i + 1]?.from ?? Q.length) / 3; t < end; t++) pair.part += odd[t] / POINTS })
  }
  const out = new Map(all.map((a) => [a.i, a.thin]))
  for (const { a, b, pair } of met) out.set(a.i, Math.min(out.get(a.i)!, a.thin + (b.thin - a.thin) * Math.max(0, Math.min(1, (pair.part - GRAZE) / (SET_IN - GRAZE)))))
  return out
}
