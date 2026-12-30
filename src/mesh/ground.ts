// Un suelo natural que se ve de cerca y de lejos: de un relieve general (un mapa de alturas, a unos centímetros) saca una malla con triángulos pequeños cerca de una
// línea, la de quien anda o la de la cámara, y cada vez mayores al alejarse. El tamaño se mide sobre la superficie y no en planta: una pared vertical lleva
// tantos como un llano. Encima, lo que un mapa no tiene: ondas de viento, costras, estrías de pared, terrones pegados, cantos rotos.
//
// CÓMO SE CORTA. El suelo es una cuadrícula de parches. A cada lado de un parche le tocan tantos tramos como mida, y se ponen donde la superficie se alarga;
// dos parches vecinos leen el mismo lado, así que casan. Por dentro, una rejilla que va de un lado al de enfrente, y una franja de triángulos la cose al borde.
//
// Todo sale de (x, y) y de nada más: cada punto se calcula solo, en cualquier orden y en cualquier hilo (los `ground*` son cuentas del corro, side/kernels.ts).

import { cells, hashU32, noise3 } from "../tex/noise.ts"
import { list } from "../core/shared.ts"
import { room, scratch, share } from "../side/pool.ts"
import { PolyMesh } from "./mesh.ts"
import { KINDS } from "./ground-kinds.ts"

export { KINDS }

/** Un mapa: `H[j * nx + i]` en x0 + i · cell, y0 + j · cell. */
export type Field = { H: Float32Array; nx: number; ny: number; x0: number; y0: number; cell: number }
/** Dónde actúa algo: entre el primer número y el segundo pasa de nada a del todo (al revés, si el primero es mayor). */
export type Where = {
  /** Grados de cuesta: 0 llano, 90 pared. */
  slope?: [number, number]
  /** Grados respecto a lo de alrededor: en una ladera de 30, 0 es la propia ladera, y 90, un escalón a escuadra en ella. */
  tilt?: [number, number]
  /** Metros por debajo de lo de alrededor (medio metro a la redonda). */
  hollow?: [number, number]
  /** Metros por encima de lo de al lado (unos centímetros a la redonda): un canto; negativo, un rincón. */
  crest?: [number, number]
  /** Metros a la línea. */
  near?: [number, number]
  /** Lo que ha subido el relieve ahí, en metros: los altos y los huecos de lo que se le ha puesto. */
  relief?: [number, number]
  /** En unos sitios: [x, y, radio] cada uno; en el centro del todo, y nada en el borde. */
  at?: [number, number, number][]
  /** Entre qué sitios del mapa, en cada eje; z es la altura. Nieve por encima de una cota, hierba por debajo. */
  x?: [number, number]
  y?: [number, number]
  z?: [number, number]
  /** Solo a corros: cuánto miden y qué parte cubren. */
  patches?: { size: number; cover: number; soft?: number }
}
export type Grain = { kind: (typeof KINDS)[number]; size: number; height: number; seed: number; octaves: number; gain: number; stretch: number; along: [number, number, number]; warp: number; cover: number; where: Where }
/** Una marca para los materiales: lo que suma cada parte, donde le toca. */
export type Coat = { name: string; base: number; parts: (Omit<Grain, "height" | "kind"> & { kind: Grain["kind"] | "flat" | "map"; weight: number; map?: Field })[] }
/** Una pisada: dónde cae el centro de la suela, hacia dónde apunta (grados desde +y, contra las agujas del reloj), lo que mide y lo que se hunde. */
export type Print = { x: number; y: number; turn: number; length: number; width: number; depth: number; spikes: boolean }
export type GroundSpec = {
  heights: Field
  /** Mapas más finos que el general, cada uno en su trozo, que se suman encima: lo que se dibuja a mano donde se mira de cerca. */
  finer?: Field[]
  /** La línea, en planta: x e y seguidos. */
  line: Float64Array
  finest: number; coarsest: number
  /** Otros caminos que también piden detalle, cada uno con el lado de sus triángulos. Para `near` no cuentan. */
  detail: { line: Float64Array; size: number }[]
  /** Hasta dónde llega lo más fino, y cuántos metros más allá mide el doble. */
  near: number; spread: number
  /** Lo ancho que sale en el mapa un canto que debería ser vivo: con él se avivan (0, como venga). */
  crisp: number
  fray: { size: number; by: number; seed: number }[]
  relief: Grain[]
  coats: Coat[]
  prints: Print[]
  /** Si se cierra por debajo, cuánto. */
  depth?: number
}

const STRIDE = 40, SAMPLES = 16, EDGE = SAMPLES + 1
type Data = {
  H: Float32Array; S: Float32Array; C: Float32Array; D: Float32Array
  nx: number; ny: number; x0: number; y0: number; cell: number
  /** Lo lejos que queda cada sitio a la hora de elegir el tamaño: a la línea o, si le toca más fino, a otro de los caminos. */
  G: Float32Array
  dx: number; dw: number; dcell: number
  /** Parches a lo ancho y a lo largo, y lo que mide cada uno: el mapa entero, justo. */
  px: number; py: number; wide: number; long: number
  finest: number; coarsest: number; near: number; spread: number
  /** Los sitios de todos los `at`, seguidos. */
  A: Float64Array
  /** Los mapas añadidos, seguidos en `M`, y de cada uno, en `N`: columnas, filas, esquina, celda y dónde empieza. Los `fine` primeros son alturas; los demás, dibujos de marcas. */
  M: Float32Array; N: Float64Array; fine: number
  F: Float64Array; R: Float64Array; K: Float64Array; Q: Float64Array; coats: number
  /** De cada lado: cuántos tramos y dónde caen. */
  E: Int32Array; T: Float32Array
  /** Dónde empiezan los vértices de cada lado, y los vértices y triángulos de cada parche. */
  EV: Int32Array; PV: Int32Array; PT: Int32Array
  P: Float64Array; FV: Int32Array; W: Uint16Array
}

const smooth = (lo: number, hi: number, v: number): number => {
  const t = lo === hi ? (v < lo ? 0 : 1) : (v - lo) / (hi - lo)
  return t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t)
}
/** Una muestra de un mapa, por cúbicas (Catmull-Rom): altura y pendiente en x y en y. */
const cub = new Float64Array(3), wa = new Float64Array(4), wb = new Float64Array(4), da = new Float64Array(4), db = new Float64Array(4)
function weights(t: number, w: Float64Array, d: Float64Array): void {
  const t2 = t * t, t3 = t2 * t
  w[0] = 0.5 * (-t3 + 2 * t2 - t)
  w[1] = 0.5 * (3 * t3 - 5 * t2 + 2)
  w[2] = 0.5 * (-3 * t3 + 4 * t2 + t)
  w[3] = 0.5 * (t3 - t2)
  d[0] = 0.5 * (-3 * t2 + 4 * t - 1)
  d[1] = 0.5 * (9 * t2 - 10 * t)
  d[2] = 0.5 * (-9 * t2 + 8 * t + 1)
  d[3] = 0.5 * (3 * t2 - 2 * t)
}
function cubic(d: Data, x: number, y: number): void {
  cub[0] = cub[1] = cub[2] = 0
  sample(d.H, 0, d.nx, d.ny, (x - d.x0) / d.cell, (y - d.y0) / d.cell, d.cell)
}
/** Suma a la muestra lo que ponen ahí los mapas más finos. */
function finer(d: Data, x: number, y: number): void {
  const { N } = d
  for (let o = 0; o < d.fine * 6; o += 6) {
    const u = (x - N[o + 2]) / N[o + 4], v = (y - N[o + 3]) / N[o + 4]
    if (u >= 0 && v >= 0 && u <= N[o] - 1 && v <= N[o + 1] - 1) sample(d.M, N[o + 5], N[o], N[o + 1], u, v, N[o + 4])
  }
}
/** Cuánto se deshacen los contornos ahí: dentro de un mapa más fino, nada, que ya vienen dibujados y lo suyo se suma justo encima. */
function frayed(d: Data, x: number, y: number): number {
  const { N } = d
  let w = 1
  for (let o = 0; o < d.fine * 6; o += 6) {
    const u = x - N[o + 2], v = y - N[o + 3], c = N[o + 4]
    w = Math.min(w, 1 - smooth(0, 0.1, Math.min(u, v, (N[o] - 1) * c - u, (N[o + 1] - 1) * c - v)))
  }
  return w
}
/** Lo que vale en un sitio el dibujo de una marca, el mapa `k`; fuera de él, nada. */
function drawn(d: Data, k: number, x: number, y: number): number {
  const { N, M } = d, o = k * 6, nx = N[o], ny = N[o + 1], u = (x - N[o + 2]) / N[o + 4], v = (y - N[o + 3]) / N[o + 4]
  if (!(u >= 0 && v >= 0 && u <= nx - 1 && v <= ny - 1)) return 0
  const i = Math.min(nx - 2, Math.floor(u)), j = Math.min(ny - 2, Math.floor(v)), a = u - i, b = v - j, q = N[o + 5] + j * nx + i
  return (M[q] * (1 - a) + M[q + 1] * a) * (1 - b) + (M[q + nx] * (1 - a) + M[q + nx + 1] * a) * b
}
function sample(H: Float32Array, at: number, nx: number, ny: number, u: number, v: number, cell: number): void {
  u = u < 0 ? 0 : u > nx - 1 ? nx - 1 : u
  v = v < 0 ? 0 : v > ny - 1 ? ny - 1 : v
  const i = Math.min(nx - 2, Math.floor(u)), j = Math.min(ny - 2, Math.floor(v))
  weights(u - i, wa, da)
  weights(v - j, wb, db)
  let h = 0, hx = 0, hy = 0
  for (let b = 0; b < 4; b++) {
    const r = at + Math.max(0, Math.min(ny - 1, j + b - 1)) * nx
    let s = 0, sx = 0
    for (let a = 0; a < 4; a++) {
      const k = i + a - 1, q = H[r + (k < 0 ? 0 : k > nx - 1 ? nx - 1 : k)]
      s += wa[a] * q
      sx += da[a] * q
    }
    h += wb[b] * s
    hx += wb[b] * sx
    hy += db[b] * s
  }
  cub[0] += h
  cub[1] += hx / cell
  cub[2] += hy / cell
}
function bilinear(G: Float32Array, nx: number, ny: number, u: number, v: number): number {
  u = u < 0 ? 0 : u > nx - 1 ? nx - 1 : u
  v = v < 0 ? 0 : v > ny - 1 ? ny - 1 : v
  const i = Math.min(nx - 2, Math.floor(u)), j = Math.min(ny - 2, Math.floor(v)), a = u - i, b = v - j, k = j * nx + i
  return (G[k] * (1 - a) + G[k + 1] * a) * (1 - b) + (G[k + nx] * (1 - a) + G[k + nx + 1] * a) * b
}
/** Lado de los triángulos a esa distancia de la línea. */
const sizeAt = (d: Data, x: number, y: number): number => {
  const far = bilinear(d.G, d.dx, d.dw, (x - d.x0) / d.dcell, (y - d.y0) / d.dcell)
  return Math.min(d.coarsest, d.finest * (1 + Math.max(0, far - d.near) / d.spread))
}

const cell3 = new Float64Array(3)
/** Lascas: trozos de cara plana, cada uno a su altura e inclinado a su manera, con una grieta entre uno y otro. De −1 a 1. */
function shard(x: number, y: number, z: number, seed: number): number {
  const cx = Math.floor(x), cy = Math.floor(y), cz = Math.floor(z)
  let f1 = Infinity, f2 = Infinity, id = 0, ox = 0, oy = 0, oz = 0
  for (let k = -1; k <= 1; k++) for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
    const h = hashU32(cx + i + seed, cy + j, cz + k), dx = x - (cx + i + 0.5 + 0.9 * ((h & 1023) / 1023 - 0.5)), dy = y - (cy + j + 0.5 + 0.9 * (((h >>> 10) & 1023) / 1023 - 0.5)), dz = z - (cz + k + 0.5 + 0.9 * (((h >>> 20) & 1023) / 1023 - 0.5)), q = dx * dx + dy * dy + dz * dz
    if (q < f1) (f2 = f1), (f1 = q), (id = h), (ox = dx), (oy = dy), (oz = dz)
    else if (q < f2) f2 = q
  }
  const g = hashU32(id, 0x51ed, seed), high = (g & 1023) / 1023 - 0.5, a = (((g >>> 10) & 1023) / 1023) * 6.2832, lean = ((g >>> 20) & 1023) / 1023, tilt = 1.5 * lean * (Math.cos(a) * ox + Math.sin(a) * oy + 0.6 * Math.sin(2.1 * a) * oz)
  const v = high * 1.1 + tilt - 0.35 * (1 - smooth(0, 0.12, Math.sqrt(f2) - Math.sqrt(f1)))
  return v < -1 ? -1 : v > 1 ? 1 : v
}
/** Un dibujo en un punto, de −1 a 1 o de 0 a 1 según cuál. Desde `o`, sus números (ver `pack`). */
function pattern(R: Float64Array, o: number, x: number, y: number, z: number): number {
  const kind = R[o], inv = 1 / R[o + 1], seed = R[o + 3], stretch = R[o + 4]
  let px = x * inv, py = y * inv, pz = z * inv
  if (stretch !== 1) {
    const ax = R[o + 7], ay = R[o + 8], az = R[o + 9], k = (px * ax + py * ay + pz * az) * (1 - 1 / stretch)
    px -= ax * k
    py -= ay * k
    pz -= az * k
  }
  const warp = R[o + 10]
  if (warp > 0) {
    const a = noise3(px * 0.5 + 5.2, py * 0.5 + 1.3, pz * 0.5 + 7.1, seed + 17), b = noise3(px * 0.5 + 9.4, py * 0.5 + 3.7, pz * 0.5 + 2.8, seed + 29)
    px += warp * a
    py += warp * b
    pz += warp * (a - b) * 0.7
  }
  if (kind < 2.5) {
    // Nubes, bultos con surcos entre ellos y crestas
    let amp = 1, sum = 0, norm = 0
    const oct = R[o + 5], gain = R[o + 6], thin = R[o + 11]
    for (let k = 0; k < oct; k++) {
      const n = noise3(px, py, pz, seed + k * 131), a = n < 0 ? -n : n
      sum += amp * (kind === 0 ? n * 1.5 : kind === 1 ? Math.sqrt(a * 1.6 + 0.0025) - 0.05 : a < thin ? (1 - a / thin) * (1 - a / thin) : 0)
      norm += amp
      amp *= gain
      px = px * 2.03 + 3.7
      py = py * 2.03 + 1.9
      pz = pz * 2.03 + 5.3
    }
    return sum / norm
  }
  if (kind === 3) {
    // Escamas de viento: sube poco a poco y cae de golpe, en filas rotas
    const ax = R[o + 7], ay = R[o + 8], az = R[o + 9], u = (x * ax + y * ay + z * az) * inv, n = noise3(px * 0.6, py * 0.6, pz * 0.6, seed), f = u + 1.7 * n + 0.35 * noise3(px * 2.1, py * 2.1, pz * 2.1, seed + 7)
    const s = f - Math.floor(f), gone = smooth(-0.25, 0.3, noise3(px * 0.9 + 3, py * 0.9 + 8, pz * 0.9, seed + 3))
    return gone * (0.55 + 0.9 * (n + 0.5)) * (s < 0.93 ? (s / 0.93) * (s / 0.93) : 1 - smooth(0.93, 1, s))
  }
  if (kind === 4) return shard(px, py, pz, seed)
  cells(px, py, pz, 1, seed, cell3)
  const f1 = cell3[0], id = cell3[2]
  const own = id * 7.31 - Math.floor(id * 7.31)
  if (own > R[o + 11]) return 0
  const r = (0.22 + 0.24 * (id * 3.17 - Math.floor(id * 3.17))) * (1 + 0.35 * noise3(px * 2.7, py * 2.7, pz * 2.7, seed + 5)), t = 1 - f1 / r
  // Terrones medio hundidos, u hoyos
  return t <= 0 ? 0 : kind === 5 ? Math.sqrt(t * (2 - t)) : smooth(0, 0.6, t)
}
const S0 = 12, TO = 36, FLAT = -1, MAP = -2
/** Cuánto actúa algo ahí, de 0 a 1. */
function amount(A: Float64Array, R: Float64Array, o: number, x: number, y: number, z: number, slope: number, tilt: number, hollow: number, crest: number, near: number, raised: number): number {
  let w = 1, a = R[o + S0]
  if (a === a) w *= smooth(a, R[o + S0 + 1], slope)
  if (w > 0 && (a = R[o + S0 + 2]) === a) w *= smooth(a, R[o + S0 + 3], hollow)
  if (w > 0 && (a = R[o + S0 + 4]) === a) w *= smooth(a, R[o + S0 + 5], crest)
  if (w > 0 && (a = R[o + S0 + 6]) === a) w *= smooth(a, R[o + S0 + 7], near)
  if (w > 0 && (a = R[o + S0 + 8]) === a) w *= smooth(a, R[o + S0 + 9], raised)
  if (w > 0 && (a = R[o + 32]) === a) w *= smooth(a, R[o + 33], tilt)
  if (w > 0 && (a = R[o + 26]) === a) w *= smooth(a, R[o + 27], x)
  if (w > 0 && (a = R[o + 28]) === a) w *= smooth(a, R[o + 29], y)
  if (w > 0 && (a = R[o + 30]) === a) w *= smooth(a, R[o + 31], z)
  if (w > 0 && (a = R[o + 34]) === a) {
    let most = 0
    for (let k = a; k < R[o + 35]; k += 3) {
      const dx = x - A[k], dy = y - A[k + 1], r = A[k + 2], q = 1 - (dx * dx + dy * dy) / (r * r)
      if (q > most) most = q
    }
    w *= most * most * (3 - 2 * most)
  }
  if (w > 0 && (a = R[o + S0 + 10]) === a) {
    const i = 1 / a, n = noise3(x * i, y * i, z * i, R[o + 3] + 977) + 0.45 * noise3(x * i * 2.3, y * i * 2.3, z * i * 2.3, R[o + 3] + 313), cut = R[o + S0 + 11], soft = R[o + S0 + 12]
    w *= smooth(cut - soft, cut + soft, n)
  }
  return w
}

/** Los pinchos de un crampón, a los lados, en mitades de suela, y a lo largo, en largos. */
const SPIKES = [-0.13, 0.42, 0.13, 0.42, -0.17, 0.2, 0.17, 0.2, -0.13, 0.02, 0.13, 0.02, -0.12, -0.24, 0.12, -0.24, -0.1, -0.42, 0.1, -0.42]
/** Lo que baja el suelo por las pisadas en (x, y). Alrededor de cada una, lo que ha echado fuera: ahí sale negativo. */
function trodden(Q: Float64Array, x: number, y: number): number {
  let down = 0
  for (let o = 0; o < Q.length; o += 7) {
    const dx = x - Q[o], dy = y - Q[o + 1], L = Q[o + 4], W = Q[o + 5]
    if (dx * dx + dy * dy > L * L) continue
    const c = Q[o + 2], s = Q[o + 3], u = dx * c + dy * s, v = dy * c - dx * s, n = noise3(x * 28, y * 28, o, 61) * 0.007 + noise3(x * 9, y * 9, o, 67) * 0.01
    // La suela: de la puntera al tacón, más estrecha en medio
    const top = 0.5 * L - 0.5 * W, low = -0.5 * L + 0.42 * W, t = Math.max(0, Math.min(1, (v - low) / (top - low))), waist = 0.5 - 0.09 * Math.sin(Math.PI * Math.min(1, t * 1.25)) - 0.08 * (1 - t)
    const far = Math.hypot(u - 0.03 * W * (t - 0.5), v - low - t * (top - low)) - waist * W + n, deep = Q[o + 6] < 0 ? -Q[o + 6] : Q[o + 6]
    let d = deep * smooth(0.008, -0.022, far) * (0.9 + 0.2 * t) - 0.3 * deep * smooth(0.055, 0.012, far) * smooth(-0.004, 0.012, far) * (0.7 + 60 * n)
    if (Q[o + 6] < 0 && far < 0.03) for (let k = 0; k < SPIKES.length; k += 2) {
      const a = u - SPIKES[k] * W * 2.1, b = v - SPIKES[k + 1] * L * 0.94, r = Math.sqrt(a * a + b * b)
      if (r < 0.012) d += 0.022 * smooth(0.012, 0.004, r)
    }
    if (d > down || (down <= 0 && d < 0)) down = d
  }
  return down
}

const spot = new Float64Array(3)
/** El punto del suelo que cae en (x, y), con todo su relieve, en `spot`; y lo pintado ahí, en el vértice `v`. */
function groundAt(d: Data, x: number, y: number, v: number): void {
  const { F, R, K } = d
  let qx = x, qy = y
  const loose = F.length && d.fine ? frayed(d, x, y) : 1
  for (let o = 0; o < F.length; o += 3) {
    const i = 1 / F[o]
    qx += loose * F[o + 1] * 1.5 * (noise3(x * i, y * i, 0.37, F[o + 2]) + 0.5 * noise3(x * i * 2.1, y * i * 2.1, 4.1, F[o + 2] + 5))
    qy += loose * F[o + 1] * 1.5 * (noise3(x * i, y * i, 9.71, F[o + 2] + 11) + 0.5 * noise3(x * i * 2.1, y * i * 2.1, 7.7, F[o + 2] + 23))
  }
  cubic(d, qx, qy)
  if (d.fine) finer(d, x, y)
  const u = (qx - d.x0) / d.cell, w = (qy - d.y0) / d.cell
  // Se mueven los contornos, no la ladera: en una cuesta, ir a buscar la altura a un lado la llenaría de bultos
  const slid = F.length ? bilinear(d.S, d.nx, d.ny, (x - d.x0) / d.cell, (y - d.y0) / d.cell) - bilinear(d.S, d.nx, d.ny, u, w) : 0
  const h = cub[0] + slid, hx = cub[1], hy = cub[2], inv = 1 / Math.sqrt(1 + hx * hx + hy * hy), nx = -hx * inv, ny = -hy * inv
  const slope = (Math.acos(inv) * 180) / Math.PI
  // La cuesta de lo de alrededor, con diez centímetros a cada lado
  const e = 0.1 / d.cell, broad = bilinear(d.S, d.nx, d.ny, u, w) + slid, sx = (bilinear(d.S, d.nx, d.ny, u + e, w) - bilinear(d.S, d.nx, d.ny, u - e, w)) / 0.2, sy = (bilinear(d.S, d.nx, d.ny, u, w + e) - bilinear(d.S, d.nx, d.ny, u, w - e)) / 0.2
  const tilt = (Math.acos(Math.min(1, ((hx * sx + hy * sy + 1) * inv) / Math.sqrt(1 + sx * sx + sy * sy))) * 180) / Math.PI
  const hollow = broad - h, crest = h - slid - bilinear(d.C, d.nx, d.ny, u, w), near = bilinear(d.D, d.dx, d.dw, (x - d.x0) / d.dcell, (y - d.y0) / d.dcell)
  let up = 0
  for (let o = 0; o < R.length; o += STRIDE) {
    const a = amount(d.A, R, o, x, y, h, slope, tilt, hollow, crest, near, up)
    if (a > 0) up += a * R[o + 2] * pattern(R, o, x, y, h)
  }
  const down = d.Q.length ? trodden(d.Q, x, y) : 0
  spot[0] = x + nx * up
  spot[1] = y + ny * up
  spot[2] = h + inv * up - down
  up -= down
  const n = d.coats
  if (!n || v < 0) return
  const at = v * n
  for (let c = 0; c < n; c++) mix[c] = 0
  for (let o = 0; o < K.length; o += STRIDE) {
    const c = K[o + TO], a = amount(d.A, K, o, x, y, h, slope, tilt, hollow, crest, near, up)
    if (a > 0) mix[c] += a * K[o + 2] * (K[o] === FLAT ? 1 : K[o] === MAP ? drawn(d, K[o + 1], x, y) : pattern(K, o, x, y, h))
  }
  for (let c = 0; c < n; c++) d.W[at + c] = mix[c] <= 0 ? 0 : mix[c] >= 1 ? 65535 : Math.round(mix[c] * 65535)
}
const mix = new Float64Array(16)

// ------------------------------------------------------------------ las cuentas

/** Los lados: primero los que van en x (px por cada una de las py + 1 filas), después los que van en y. */
export function groundEdges(d: Data, from: number, to: number): void {
  const flat = d.px * (d.py + 1), L = new Float64Array(EDGE)
  for (let e = from; e < to; e++) {
    const along = e < flat, k = along ? e : e - flat, i = along ? k % d.px : k % (d.px + 1), j = along ? Math.floor(k / d.px) : Math.floor(k / (d.px + 1))
    const x = d.x0 + i * d.wide, y = d.y0 + j * d.long, sx = along ? d.wide / SAMPLES : 0, sy = along ? 0 : d.long / SAMPLES, flatStep = sx + sy
    let last = 0
    for (let s = 0; s <= SAMPLES; s++) {
      cubic(d, x + s * sx, y + s * sy)
      if (d.fine) finer(d, x + s * sx, y + s * sy)
      if (s) L[s] = L[s - 1] + Math.hypot(flatStep, cub[0] - last)
      last = cub[0]
    }
    const n = Math.max(1, Math.min(400, Math.ceil(L[SAMPLES] / sizeAt(d, x + 8 * sx, y + 8 * sy))))
    d.E[e] = n
    // Dónde caen los tramos: la vuelta de lo que se alarga. Algo hacia lo parejo, para que una pared no deje sin nada a su pie
    const T = d.T, o = e * EDGE
    for (let s = 0; s <= SAMPLES; s++) L[s] = 0.8 * (L[s] / L[SAMPLES]) + (0.2 * s) / SAMPLES
    for (let s = 1, k = 0; s < SAMPLES; s++) {
      const want = s / SAMPLES
      while (L[k + 1] < want) k++
      T[o + s] = (k + (want - L[k]) / (L[k + 1] - L[k])) / SAMPLES
    }
    T[o] = 0
    T[o + SAMPLES] = 1
  }
}
/** Dónde cae, a lo largo de un lado, la parte `t` de su recorrido. */
function along(d: Data, e: number, t: number): number {
  const s = t * SAMPLES, k = s >= SAMPLES ? SAMPLES - 1 : Math.floor(s), o = e * EDGE + k
  return d.T[o] + (d.T[o + 1] - d.T[o]) * (s - k)
}
const put = (d: Data, v: number, x: number, y: number): void => {
  groundAt(d, x, y, v)
  d.P[v * 3] = spot[0]
  d.P[v * 3 + 1] = spot[1]
  d.P[v * 3 + 2] = spot[2]
}
/** Los vértices de las esquinas (los primeros) y los de los lados. */
export function groundRims(d: Data, from: number, to: number): void {
  const nc = (d.px + 1) * (d.py + 1), flat = d.px * (d.py + 1)
  for (let q = from; q < to; q++) {
    if (q < nc) {
      put(d, q, d.x0 + (q % (d.px + 1)) * d.wide, d.y0 + Math.floor(q / (d.px + 1)) * d.long)
      continue
    }
    const e = q - nc, flatwise = e < flat, k = flatwise ? e : e - flat, i = flatwise ? k % d.px : k % (d.px + 1), j = flatwise ? Math.floor(k / d.px) : Math.floor(k / (d.px + 1)), n = d.E[e]
    for (let s = 1; s < n; s++) {
      const t = along(d, e, s / n)
      put(d, d.EV[e] + s - 1, d.x0 + (i + (flatwise ? t : 0)) * d.wide, d.y0 + (j + (flatwise ? 0 : t)) * d.long)
    }
  }
}
/** Los parches: lo de dentro, y sus triángulos. */
export function groundPatches(d: Data, from: number, to: number): void {
  const flat = d.px * (d.py + 1), out = new Int32Array(1602), inn = new Int32Array(802)
  for (let p = from; p < to; p++) {
    const i = p % d.px, j = Math.floor(p / d.px), B = j * d.px + i, U = B + d.px, L = flat + j * (d.px + 1) + i, Q = L + 1
    const nb = d.E[B], nt = d.E[U], nl = d.E[L], nr = d.E[Q], nu = Math.max(2, nb, nt), nv = Math.max(2, nl, nr), x = d.x0 + i * d.wide, y = d.y0 + j * d.long, v0 = d.PV[p], w = nu - 1
    for (let b = 1; b < nv; b++) for (let a = 1; a < nu; a++) {
      const s = a / nu, t = b / nv, tl = along(d, L, t), tr = along(d, Q, t), sb = along(d, B, s), st = along(d, U, s)
      put(d, v0 + (b - 1) * w + a - 1, x + (sb + (st - sb) * t) * d.wide, y + (tl + (tr - tl) * s) * d.long)
    }
    const { FV } = d
    let o = d.PT[p] * 3
    for (let b = 0; b < nv - 2; b++) for (let a = 0; a < nu - 2; a++) {
      const k = v0 + b * w + a
      // La diagonal, a un lado y a otro: en una sola dirección se vería un peinado
      if ((a + b) & 1) FV[o] = k, FV[o + 1] = k + 1, FV[o + 2] = k + w, FV[o + 3] = k + 1, FV[o + 4] = k + w + 1, FV[o + 5] = k + w
      else FV[o] = k, FV[o + 1] = k + 1, FV[o + 2] = k + w + 1, FV[o + 3] = k, FV[o + 4] = k + w + 1, FV[o + 5] = k + w
      o += 6
    }
    // Las franjas: el lado, de n tramos, con la fila de dentro, de m
    const c00 = j * (d.px + 1) + i, c10 = c00 + 1, c01 = c00 + d.px + 1, c11 = c01 + 1
    for (let f = 0; f < 4; f++) {
      const e = f === 0 ? B : f === 1 ? Q : f === 2 ? U : L, n = d.E[e], m = (f & 1 ? nv : nu) - 2, first = f === 0 ? c00 : f === 1 ? c10 : f === 2 ? c11 : c01, last = f === 0 ? c10 : f === 1 ? c11 : f === 2 ? c01 : c00
      out[0] = first
      out[n] = last
      for (let s = 1; s < n; s++) out[s] = d.EV[e] + (f < 2 ? s : n - s) - 1
      for (let s = 0; s <= m; s++) inn[s] = v0 + (f === 0 ? s : f === 1 ? s * w + w - 1 : f === 2 ? (nv - 2) * w + w - 1 - s : (nv - 2 - s) * w)
      for (let a = 0, b = 0; a < n || b < m; ) {
        // El que vaya más atrasado, contando que la fila de dentro empieza un tramo más tarde
        const go = b >= m || (a < n && (a + 0.5) / n <= (b + 1) / (m + 2) + 0.5 / (m + 2))
        FV[o] = out[a]
        if (go) FV[o + 1] = out[++a]
        else FV[o + 1] = inn[b + 1]
        FV[o + 2] = inn[b]
        if (!go) b++
        o += 3
      }
    }
  }
}

// ------------------------------------------------------------------ el encargo

/** Un mapa pasado por la media de alrededor: tres pasadas de caja, a lo ancho y a lo largo. */
function blurred(f: Field, radius: number): Float32Array {
  const { nx, ny } = f, r = Math.max(1, Math.round(radius / f.cell / 1.7))
  let A = Float32Array.from(f.H), B = new Float32Array(A.length)
  const pass = (n: number, m: number, at: (i: number, k: number) => number): void => {
    for (let k = 0; k < m; k++) {
      let s = 0
      for (let i = -r; i <= r; i++) s += A[at(Math.max(0, Math.min(n - 1, i)), k)]
      for (let i = 0; i < n; i++) {
        B[at(i, k)] = s / (2 * r + 1)
        s += A[at(Math.min(n - 1, i + r + 1), k)] - A[at(Math.max(0, i - r), k)]
      }
    }
    ;[A, B] = [B, A]
  }
  for (let q = 0; q < 3; q++) {
    pass(nx, ny, (i, k) => k * nx + i)
    pass(ny, nx, (i, k) => i * nx + k)
  }
  return A
}
/**
 * Aviva los cantos de un mapa que viene blando (medido, o pasado por una media): cada ladera empinada se encoge hacia su mitad, sin cambiar lo que sube, y el resto no
 * se toca (un filtro de choque, Osher y Rudin 1990). `width`: lo que ocupan los cantos en el mapa.
 */
function crisped(f: Field, broad: Float32Array, width: number): Float32Array {
  const { nx, ny, cell } = f, soft = blurred(f, 1.6 * cell), step = 0.4, n = Math.min(40, Math.round(width / 2 / (step * cell)))
  let A = Float32Array.from(f.H), B = Float32Array.from(f.H)
  for (let q = 0; q < n; q++) {
    for (let j = 1; j < ny - 1; j++) for (let i = 1, k = j * nx + 1; i < nx - 1; i++, k++) {
      // La cuesta respecto a lo de alrededor: por debajo de 30 grados es una loma, no un canto
      const gx = (soft[k + 1] - soft[k - 1]) / 2, gy = (soft[k + nx] - soft[k - nx]) / 2, rx = gx - (broad[k + 1] - broad[k - 1]) / 2, ry = gy - (broad[k + nx] - broad[k - nx]) / 2, steep = Math.sqrt(rx * rx + ry * ry) / cell
      if (steep < 0.58) { B[k] = A[k]; continue }
      const xx = soft[k + 1] + soft[k - 1] - 2 * soft[k], yy = soft[k + nx] + soft[k - nx] - 2 * soft[k], xy = (soft[k + nx + 1] - soft[k + nx - 1] - soft[k - nx + 1] + soft[k - nx - 1]) / 4
      const bend = xx * rx * rx + 2 * xy * rx * ry + yy * ry * ry, c = A[k], e = A[k + 1] - c, w = c - A[k - 1], u = A[k + nx] - c, v = c - A[k - nx]
      // Arriba de la ladera se toma lo más alto de al lado y abajo lo más bajo
      const up = bend < 0, dx = up ? Math.max(e, -w, 0) : Math.max(w, -e, 0), dy = up ? Math.max(u, -v, 0) : Math.max(v, -u, 0), g = step * Math.sqrt(dx * dx + dy * dy) * smooth(0.58, 1.05, steep)
      B[k] = up ? c + g : c - g
    }
    ;[A, B] = [B, A]
  }
  return A
}
/** Lo lejos que queda la línea, en una rejilla. */
function reach(line: Float64Array, nx: number, ny: number, x0: number, y0: number, cell: number): Float32Array {
  const out = new Float32Array(nx * ny)
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const x = x0 + i * cell, y = y0 + j * cell
    let best = Infinity
    for (let k = 0; k + 1 < Math.max(3, line.length); k += 2) {
      const last = k + 3 >= line.length, ax = line[k], ay = line[k + 1], ux = last ? 0 : line[k + 2] - ax, uy = last ? 0 : line[k + 3] - ay, l = ux * ux + uy * uy, t = l > 0 ? Math.max(0, Math.min(1, ((x - ax) * ux + (y - ay) * uy) / l)) : 0
      best = Math.min(best, (x - ax - ux * t) ** 2 + (y - ay - uy * t) ** 2)
    }
    out[j * nx + i] = Math.sqrt(best)
  }
  return out
}
/** Los números de cada dibujo, seguidos: 0 cuál · 1 tamaño · 2 altura o peso · 3 semilla · 4 lo alargado · 5 octavas · 6 lo que pesa cada una · 7..9 hacia dónde · 10 lo torcido · 11 cuántos hay o, en una cresta, lo ancha que es · 12.. dónde (Where) · 26.. entre qué sitios · 32 y 33 cuesta respecto a lo de alrededor · 34 y 35 qué sitios de la lista · 36 canal. */
function pack(A: number[], list: readonly (Omit<Grain, "height" | "kind"> & { kind: string; out: number; to?: number })[]): Float64Array {
  const R = new Float64Array(list.length * STRIDE).fill(NaN)
  list.forEach((g, k) => {
    const o = k * STRIDE, w = g.where, l = Math.hypot(...g.along) || 1
    R.set([g.kind === "map" ? MAP : g.kind === "flat" ? FLAT : (KINDS as readonly string[]).indexOf(g.kind), g.size, g.out, g.seed * 1000 + 7 * k, g.stretch, g.octaves, g.gain, g.along[0] / l, g.along[1] / l, g.along[2] / l, g.warp, g.cover], o)
    ;[w.slope, w.hollow, w.crest, w.near, w.relief].forEach((r, i) => r && R.set(r, o + S0 + i * 2))
    // Qué valor del ruido deja por encima la parte pedida: sale de una campana de 0.30 de ancho
    if (w.patches) R.set([w.patches.size, 0.3 * probit(1 - Math.max(0.001, Math.min(0.999, w.patches.cover))), Math.max(0.01, w.patches.soft ?? 0.12)], o + S0 + 10)
    ;[w.x, w.y, w.z, w.tilt].forEach((r, i) => r && R.set(r, o + 26 + i * 2))
    if (w.at) (R[o + 34] = A.length), A.push(...w.at.flat()), (R[o + 35] = A.length)
    R[o + TO] = g.to ?? 0
  })
  return R
}
/** Por debajo de qué valor cae esa parte de una campana de ancho 1 (Tukey). */
const probit = (p: number): number => 4.91 * (p ** 0.14 - (1 - p) ** 0.14)

/** La malla y, por nombre, lo que vale cada marca en sus vértices, de 0 a 1. */
export function groundMesh(s: GroundSpec): { mesh: PolyMesh; marks: Record<string, Float32Array> } {
  const { heights: h, coats } = s, side = Math.max(s.coarsest * 2, s.finest * 8), wide = (h.nx - 1) * h.cell, long = (h.ny - 1) * h.cell
  const px = Math.max(1, Math.round(wide / side)), py = Math.max(1, Math.round(long / side)), dcell = 0.1, dx = Math.ceil(wide / dcell) + 2, dw = Math.ceil(long / dcell) + 2
  const edges = px * (py + 1) + (px + 1) * py, nc = (px + 1) * (py + 1)
  return scratch(() => {
    // Los mapas añadidos: primero las alturas, y detrás los dibujos de las marcas, que `size` señala por su número
    const fine = s.finer ?? [], maps = [...fine]
    const parts = coats.flatMap((c, i) => [{ kind: "flat", size: 1, out: c.base, seed: 0, octaves: 1, gain: 0.5, stretch: 1, along: [0, 0, 1] as [number, number, number], warp: 0, cover: 1, where: {}, to: i }, ...c.parts.map(({ map, ...g }) => ({ ...g, ...(map ? { size: maps.push(map) - 1 } : {}), out: g.weight, to: i }))])
    const far = reach(s.line, dx, dw, h.x0, h.y0, dcell), size = far.slice()
    for (const { line, size: want } of s.detail) {
      // Un camino con triángulos el doble de grandes es como la línea, visto desde donde ya miden el doble
      const more = Math.max(0, want / s.finest - 1) * s.spread, own = reach(line, dx, dw, h.x0, h.y0, dcell)
      for (let k = 0; k < size.length; k++) size[k] = Math.min(size[k], Math.max(own[k], s.near) + more)
    }
    const A: number[] = [], S = blurred(h, 0.5), live = s.crisp > 0 ? { ...h, H: crisped(h, S, s.crisp) } : h
    const d: Data = {
      H: live.H, S, C: blurred(live, 0.06), D: far, G: size, nx: h.nx, ny: h.ny, x0: h.x0, y0: h.y0, cell: h.cell, dx, dw, dcell,
      px, py, wide: wide / px, long: long / py, finest: s.finest, coarsest: s.coarsest, near: s.near, spread: s.spread,
      M: list(Float32Array, maps.reduce((n, m) => n + m.H.length, 0)), N: new Float64Array(maps.length * 6), fine: fine.length,
      F: Float64Array.from(s.fray.flatMap((f) => [f.size, f.by, f.seed * 1000 + 3])), A: new Float64Array(0), R: pack(A, s.relief.map((g) => ({ ...g, out: g.height }))), K: pack(A, parts), Q: Float64Array.from(s.prints.flatMap((q) => [q.x, q.y, Math.cos((q.turn * Math.PI) / 180), Math.sin((q.turn * Math.PI) / 180), q.length, q.width, q.spikes ? -q.depth : q.depth])), coats: coats.length,
      E: room(Int32Array, edges), T: room(Float32Array, edges * EDGE), EV: room(Int32Array, edges), PV: room(Int32Array, px * py), PT: room(Int32Array, px * py), P: new Float64Array(0), FV: new Int32Array(0), W: new Uint16Array(0),
    }
    d.A = Float64Array.from(A)
    let start = 0
    maps.forEach((m, k) => { d.M.set(m.H, start); d.N.set([m.nx, m.ny, m.x0, m.y0, m.cell, start], k * 6); start += m.H.length })
    share("groundEdges", groundEdges, d, edges)
    let nv = nc, nt = 0
    for (let e = 0; e < edges; e++) {
      d.EV[e] = nv
      nv += d.E[e] - 1
    }
    const flat = px * (py + 1)
    for (let p = 0; p < px * py; p++) {
      const i = p % px, j = Math.floor(p / px), B = j * px + i, L = flat + j * (px + 1) + i, nb = d.E[B], nu = Math.max(2, nb, d.E[B + px]), nw = Math.max(2, d.E[L], d.E[L + 1])
      d.PV[p] = nv
      d.PT[p] = nt
      nv += (nu - 1) * (nw - 1)
      nt += 2 * (nu - 2) * (nw - 2) + nb + d.E[B + px] + d.E[L] + d.E[L + 1] + 2 * (nu - 2) + 2 * (nw - 2)
    }
    // El borde, dando la vuelta contra las agujas del reloj, por si hay que cerrarlo por debajo
    const rim: number[] = []
    if (s.depth) {
      const walk = (e: number, a: number, back: boolean): void => { rim.push(a); for (let k = 1; k < d.E[e]; k++) rim.push(d.EV[e] + (back ? d.E[e] - k : k) - 1) }
      for (let i = 0; i < px; i++) walk(i, i, false)
      for (let j = 0; j < py; j++) walk(flat + j * (px + 1) + px, j * (px + 1) + px, false)
      for (let i = px - 1; i >= 0; i--) walk(py * px + i, py * (px + 1) + i + 1, true)
      for (let j = py - 1; j >= 0; j--) walk(flat + j * (px + 1), (j + 1) * (px + 1), true)
    }
    const m = rim.length, all = nv + (m ? m + 1 : 0), tris = nt + 3 * m, n = coats.length
    d.P = list(Float64Array, all * 3)
    d.FV = list(Int32Array, tris * 3)
    d.W = room(Uint16Array, all * n)
    share("groundRims", groundRims, d, nc + edges)
    share("groundPatches", groundPatches, d, px * py)
    if (m) {
      const { P, FV } = d
      let low = Infinity
      for (const v of rim) low = Math.min(low, P[v * 3 + 2])
      low -= s.depth!
      rim.forEach((v, k) => {
        const u = nv + k, w = nv + ((k + 1) % m), o = (nt + k * 3) * 3
        P.set([P[v * 3], P[v * 3 + 1], low], u * 3)
        FV.set([v, u, w, v, w, rim[(k + 1) % m], u, all - 1, w], o)
      })
      P.set([h.x0 + wide / 2, h.y0 + long / 2, low], (all - 1) * 3)
    }
    const FO = list(Int32Array, tris + 1)
    for (let f = 0; f <= tris; f++) FO[f] = f * 3
    const FR = list(Uint16Array, tris)
    if (m) FR.fill(2, nt)
    FR.fill(1, 0, nt)
    const marks = Object.fromEntries(coats.map((c, i) => {
      const own = list(Float32Array, all), { W } = d
      for (let v = 0, o = i; v < all; v++, o += n) own[v] = W[o] / 65535
      return [c.name, own]
    }))
    return { mesh: new PolyMesh(d.P, FO, d.FV, FR, list(Uint16Array, tris), ["", "ground", "under"]), marks }
  })
}
