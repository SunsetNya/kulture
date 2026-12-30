// Campo de aristas: de dónde salen el desgaste en los cantos (máscara `edges`) y la suciedad en los huecos
// (`cavity`). Para un punto p y una anchura w se suma, sobre las aristas cercanas, su ángulo diedro por la parte
// de arista que cae dentro de la bola de radio w (ver la fórmula en EdgeFieldData, src/tex/types.ts).
// La integral a lo largo de cada segmento tiene forma cerrada, así que el resultado no depende de cómo esté
// partida la malla: un canto de 90° da π/2 tenga un segmento o cien.
// Las aristas que se sombrean lisas (un cilindro de pocos lados) usan un radio propio igual a la anchura de sus
// caras: así representan la curva que aproximan y no salen rayas en cada faceta.

import type { Mat4 } from "../math/vec.ts"
import type { PolyMesh } from "../mesh/mesh.ts"
import type { EdgeFieldData } from "./types.ts"

const MAX_ENTRIES = 4_000_000
const MAX_CELLS_PER_AXIS = 1023
/** Cuántas aristas se miran de media en una consulta sin que compense partir más las celdas. */
const CROWD = 12
/** Cuántos apuntes por arista se admiten, como mucho, por partirlas más. */
const THRIFT = 40

const EMPTY: EdgeFieldData = { cell: 1, maxWidth: 0, seg: new Float32Array(0), keys: new Int32Array(1).fill(-1), start: new Uint32Array(2), list: new Uint32Array(0), origin: [0, 0, 0] }

/** Construye el campo de aristas de una malla. `smooth` en grados; `maxWidth` es la mayor anchura que se consultará. */
export function buildEdgeField(mesh: PolyMesh, opts: { toTex?: Mat4 | null; smooth: number; maxWidth: number; /** Sin juntar aristas, por muchas que haya (para las pruebas). */ exact?: boolean }): EdgeFieldData {
  const nf = mesh.nf, nv = mesh.nv
  if (!nf || !(opts.maxWidth > 0)) return { ...EMPTY, maxWidth: opts.maxWidth > 0 ? opts.maxWidth : 0 }
  // Posiciones en espacio de patrón
  const P = new Float64Array(nv * 3)
  const m = opts.toTex
  for (let i = 0; i < nv * 3; i += 3) {
    const x = mesh.P[i], y = mesh.P[i + 1], z = mesh.P[i + 2]
    if (m) {
      P[i] = m[0] * x + m[4] * y + m[8] * z + m[12]
      P[i + 1] = m[1] * x + m[5] * y + m[9] * z + m[13]
      P[i + 2] = m[2] * x + m[6] * y + m[10] * z + m[14]
    } else {
      P[i] = x
      P[i + 1] = y
      P[i + 2] = z
    }
  }
  const FO = mesh.FO, FV = mesh.FV
  // Una copia en espejo lleva el dibujo del original, también reflejado: en ese espacio sus caras miran al revés, y un canto parecería un hueco
  const side = m && m[0] * (m[5] * m[10] - m[6] * m[9]) - m[4] * (m[1] * m[10] - m[2] * m[9]) + m[8] * (m[1] * m[6] - m[2] * m[5]) < 0 ? -1 : 1
  // Normal (Newell), área y centro de cada cara
  const N = new Float64Array(nf * 3), area = new Float64Array(nf), C = new Float64Array(nf * 3)
  for (let f = 0; f < nf; f++) {
    let nx = 0, ny = 0, nz = 0, cx = 0, cy = 0, cz = 0
    const a = FO[f], b = FO[f + 1]
    for (let k = a; k < b; k++) {
      const i = FV[k] * 3, j = FV[k + 1 < b ? k + 1 : a] * 3
      nx += (P[i + 1] - P[j + 1]) * (P[i + 2] + P[j + 2])
      ny += (P[i + 2] - P[j + 2]) * (P[i] + P[j])
      nz += (P[i] - P[j]) * (P[i + 1] + P[j + 1])
      cx += P[i]
      cy += P[i + 1]
      cz += P[i + 2]
    }
    const l = Math.hypot(nx, ny, nz)
    area[f] = l / 2
    const inv = l > 1e-300 ? side / l : 0
    N[f * 3] = nx * inv
    N[f * 3 + 1] = ny * inv
    N[f * 3 + 2] = nz * inv
    const n = b - a
    C[f * 3] = cx / n
    C[f * 3 + 1] = cy / n
    C[f * 3 + 2] = cz / n
  }
  // Emparejar medias aristas con una tabla hash de direccionamiento abierto (sin crear un Map por arista)
  const nHalf = FV.length
  let cap = 16
  while (cap < nHalf * 2) cap <<= 1
  const hk = new Float64Array(cap).fill(-1), hf0 = new Int32Array(cap), hf1 = new Int32Array(cap).fill(-1), hcount = new Uint8Array(cap)
  const mask = cap - 1
  for (let f = 0; f < nf; f++) {
    const a = FO[f], b = FO[f + 1]
    for (let k = a; k < b; k++) {
      const v0 = FV[k], v1 = FV[k + 1 < b ? k + 1 : a]
      const key = v0 < v1 ? v0 * nv + v1 : v1 * nv + v0
      let s = (Math.imul(v0 < v1 ? v0 : v1, 0x9e3779b1) ^ Math.imul(v0 < v1 ? v1 : v0, 0x85ebca6b)) & mask
      while (hk[s] !== -1 && hk[s] !== key) s = (s + 1) & mask
      if (hk[s] === -1) {
        hk[s] = key
        hf0[s] = f
        hcount[s] = 1
      } else {
        if (hcount[s] === 1) hf1[s] = f
        if (hcount[s] < 3) hcount[s]++
      }
    }
  }
  // La misma holgura que al calcular las normales (ANGLE_SLACK en src/mesh/mesh.ts): un límite justo no lo decide el redondeo
  const smoothRad = ((opts.smooth + 1e-3) * Math.PI) / 180
  const minAngle = (0.5 * Math.PI) / 180
  let ne = 0
  for (let s = 0; s < cap; s++) if (hcount[s] === 2) ne++
  let seg = new Float32Array(ne * 8)
  ne = 0
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity]
  for (let s = 0; s < cap; s++) {
    if (hcount[s] !== 2) continue
    const f = hf0[s], g = hf1[s]
    let d = N[f * 3] * N[g * 3] + N[f * 3 + 1] * N[g * 3 + 1] + N[f * 3 + 2] * N[g * 3 + 2]
    d = d > 1 ? 1 : d < -1 ? -1 : d
    const theta = Math.acos(d)
    if (!(theta >= minAngle)) continue
    const key = hk[s]
    const va = Math.floor(key / nv), vb = key - va * nv
    const ax = P[va * 3], ay = P[va * 3 + 1], az = P[va * 3 + 2]
    const bx = P[vb * 3], by = P[vb * 3 + 1], bz = P[vb * 3 + 2]
    const len = Math.hypot(bx - ax, by - ay, bz - az)
    // Ni las que se quedan en nada al guardarlas con menos decimales, ni las de una cara sin área, que no mira a ningún lado
    if (!(len > 1e-12) || (Math.fround(ax) === Math.fround(bx) && Math.fround(ay) === Math.fround(by) && Math.fround(az) === Math.fround(bz)) || Math.min(area[f], area[g]) <= 1e-12 * len * len) continue
    // Convexa si la otra cara queda por debajo del plano de la primera
    const side = (C[g * 3] - ax) * N[f * 3] + (C[g * 3 + 1] - ay) * N[f * 3 + 1] + (C[g * 3 + 2] - az) * N[f * 3 + 2]
    const o = ne * 8
    seg[o] = ax
    seg[o + 1] = ay
    seg[o + 2] = az
    seg[o + 3] = bx
    seg[o + 4] = by
    seg[o + 5] = bz
    seg[o + 6] = side <= 0 ? theta : -theta
    // La anchura de sus caras; pero junto a una cara grande y plana (la tapa de una mesa biselada) la curva es solo la tira, y no toda la tapa
    seg[o + 7] = theta <= smoothRad ? Math.min((area[f] + area[g]) / 2, 2 * Math.min(area[f], area[g])) / len : 0
    ne++
    for (let k = 0; k < 3; k++) {
      const p0 = seg[o + k], p1 = seg[o + 3 + k]
      if (p0 < lo[k]) lo[k] = p0
      if (p1 < lo[k]) lo[k] = p1
      if (p0 > hi[k]) hi[k] = p0
      if (p1 > hi[k]) hi[k] = p1
    }
  }
  seg = seg.subarray(0, ne * 8)
  if (!ne) return { ...EMPTY, maxWidth: opts.maxWidth }
  const W = opts.maxWidth, few = opts.exact ? null : gather(seg, ne, W, lo, Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]))
  if (few) {
    seg = few
    ne = few.length / 8
  }
  // Tamaño de celda: por lo menos la anchura, y que no salgan demasiadas por eje
  const origin: [number, number, number] = [lo[0] - W, lo[1] - W, lo[2] - W]
  const extent = Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) + 2 * W, least = Math.max(W, extent / MAX_CELLS_PER_AXIS)
  let cell = least
  const range = (o: number, k: number, r: number, out: Int32Array) => {
    const a = seg[o + k], b = seg[o + 3 + k]
    // Fuera de la caja de la malla no hay superficie que consultar: el rango se recorta a ella
    const last = Math.floor(extent / cell)
    out[0] = Math.max(0, Math.floor(((a < b ? a : b) - r - origin[k]) / cell))
    out[1] = Math.min(last, Math.floor(((a > b ? a : b) + r - origin[k]) / cell))
  }
  const rx = new Int32Array(2), ry = new Int32Array(2), rz = new Int32Array(2)
  const radius = (o: number) => (seg[o + 7] > W ? seg[o + 7] : W)
  /**
   * Las celdas a las que llega cada arista. Una larga y atravesada se recorre a rodajas de su eje mayor, mirando solo alrededor del trozo que cae en cada
   * una: la caja entera de un mástil inclinado son millones de celdas que le quedan lejos. Con `false` se deja de mirar.
   */
  const each = (fn: (key: number, e: number) => boolean | void): void => {
    const box = [rx, ry, rz], from = [0, 0, 0], to = [0, 0, 0], c = [0, 0, 0]
    for (let e = 0; e < ne; e++) {
      const o = e * 8, r = radius(o)
      range(o, 0, r, rx)
      range(o, 1, r, ry)
      range(o, 2, r, rz)
      const many = (rx[1] - rx[0] + 1) * (ry[1] - ry[0] + 1) * (rz[1] - rz[0] + 1) > 27, reach = ((r + 0.8661 * cell) * (1 + 1e-6)) ** 2
      // Casi todas ocupan unas pocas celdas: sin más cuentas
      if (!many) {
        const x0 = rx[0], x1 = rx[1], y0 = ry[0], y1 = ry[1], z0 = rz[0], z1 = rz[1]
        for (let z = z0; z <= z1; z++) for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) if (fn(x | (y << 10) | (z << 20), e) === false) return
        continue
      }
      const ux = seg[o + 3] - seg[o], uy = seg[o + 4] - seg[o + 1], uz = seg[o + 5] - seg[o + 2], l2 = ux * ux + uy * uy + uz * uz
      const main = Math.abs(ux) >= Math.abs(uy) && Math.abs(ux) >= Math.abs(uz) ? 0 : Math.abs(uy) >= Math.abs(uz) ? 1 : 2, a = (main + 1) % 3, b = (main + 2) % 3, along = seg[o + 3 + main] - seg[o + main], wide = r * (1 + 1e-6) + 1e-6 * cell
      from[a] = box[a][0]
      to[a] = box[a][1]
      from[b] = box[b][0]
      to[b] = box[b][1]
      for (c[main] = box[main][0]; c[main] <= box[main][1]; c[main]++) {
        if (many && along) {
          // El trozo de arista que puede tocar esta rodaja, y lo que ocupa en los otros dos ejes
          const lo = origin[main] + c[main] * cell - wide - seg[o + main], t0 = lo / along, t1 = (lo + cell + 2 * wide) / along, s0 = Math.max(0, Math.min(t0, t1)), s1 = Math.min(1, Math.max(t0, t1))
          if (s0 > s1) continue
          for (const k of [a, b]) {
            const p = seg[o + k] + (seg[o + 3 + k] - seg[o + k]) * s0 - origin[k], q = seg[o + k] + (seg[o + 3 + k] - seg[o + k]) * s1 - origin[k]
            from[k] = Math.max(box[k][0], Math.floor((Math.min(p, q) - wide) / cell))
            to[k] = Math.min(box[k][1], Math.floor((Math.max(p, q) + wide) / cell))
          }
        }
        for (c[a] = from[a]; c[a] <= to[a]; c[a]++) for (c[b] = from[b]; c[b] <= to[b]; c[b]++) {
          if (many) {
            const qx = origin[0] + (c[0] + 0.5) * cell - seg[o], qy = origin[1] + (c[1] + 0.5) * cell - seg[o + 1], qz = origin[2] + (c[2] + 0.5) * cell - seg[o + 2]
            const t = Math.min(1, Math.max(0, (qx * ux + qy * uy + qz * uz) / l2)), dx = qx - t * ux, dy = qy - t * uy, dz = qz - t * uz
            if (dx * dx + dy * dy + dz * dz > reach) continue
          }
          if (fn(c[0] | (c[1] << 10) | (c[2] << 20), e) === false) return
        }
      }
    }
  }
  const slotOf = (keys: Int32Array, key: number): number => {
    const mask = keys.length - 1
    let s = (Math.imul(key, 0x9e3779b1) >>> 0) & mask
    while (keys[s] !== -1 && keys[s] !== key) s = (s + 1) & mask
    return s
  }
  /** Reparte las aristas en celdas de `cell`: una tabla con cuántas le tocan a cada una, y cuántas hay que sumar de media en una consulta. Null si son más de `most`. */
  const share = (most: number): { keys: Int32Array<ArrayBuffer>; counts: Uint32Array; crowd: number; total: number } | null => {
    let keys = new Int32Array(1024).fill(-1), counts = new Uint32Array(1024), cells = 0, total = 0, squares = 0
    each((key) => {
      let s = slotOf(keys, key)
      if (keys[s] === -1) {
        if (++cells * 2 > keys.length) {
          const more = new Int32Array(keys.length * 2).fill(-1), sums = new Uint32Array(keys.length * 2)
          for (let i = 0; i < keys.length; i++) if (keys[i] !== -1) { const t = slotOf(more, keys[i]); more[t] = keys[i]; sums[t] = counts[i] }
          keys = more
          counts = sums
          s = slotOf(keys, key)
        }
        keys[s] = key
      }
      squares += 2 * counts[s]++ + 1
      return ++total <= most
    })
    return total > most ? null : { keys, counts, crowd: squares / Math.max(1, total), total }
  }
  /** Cuántos apuntes saldrían, poco más o menos, sin repartirlas: lo que ocupa cada arista con su radio, y como mucho su caja. */
  const guess = (most: number): number => {
    let n = 0
    for (let o = 0; o < ne * 8 && n <= most; o += 8) {
      const r = radius(o), R = (r + 0.62 * cell) / cell, L = Math.hypot(seg[o + 3] - seg[o], seg[o + 4] - seg[o + 1], seg[o + 5] - seg[o + 2]) / cell
      range(o, 0, r, rx)
      range(o, 1, r, ry)
      range(o, 2, r, rz)
      n += Math.min((rx[1] - rx[0] + 1) * (ry[1] - ry[0] + 1) * (rz[1] - rz[0] + 1), Math.PI * R * R * (L + (4 / 3) * R))
    }
    return n
  }
  // Pocas aristas y largas (una mesa, una estantería) en celdas de un milímetro son cientos de miles de celdas para nada: se empieza por celdas grandes y
  // se parten mientras en alguna haya que mirar demasiadas. El resultado es el mismo con cualquier tamaño: una celda guarda todas las que le llegan
  let long = 0, wide = 0
  for (let o = 0; o < ne * 8; o += 8) { long += Math.hypot(seg[o + 3] - seg[o], seg[o + 4] - seg[o + 1], seg[o + 5] - seg[o + 2]) / ne; wide += radius(o) / ne }
  cell = Math.max(least, long / 4, wide)
  while (guess(MAX_ENTRIES) > MAX_ENTRIES && cell < extent) cell *= 1.3
  let made = share(Infinity)!
  const most = Math.min(MAX_ENTRIES, Math.max(20_000, THRIFT * ne))
  while (made.crowd > CROWD && cell > least * 1.001) {
    const was = cell
    cell = Math.max(least, cell / 2)
    const finer = guess(1.5 * most) > 1.5 * most ? null : share(most)
    if (!finer) { cell = was; break }
    made = finer
  }
  // Y en cada celda, sus aristas: las que salen desde el principio, y las que entran desde el final hacia atrás. Cada máscara mira solo las suyas
  const { keys, counts } = made, start = new Uint32Array(keys.length + 1), list = new Uint32Array(made.total)
  for (let i = 0; i < keys.length; i++) start[i + 1] = start[i] + counts[i]
  const fill = start.slice(0, keys.length), back = start.slice(1)
  each((key, e) => {
    const s = slotOf(keys, key)
    if (seg[e * 8 + 6] < 0) list[--back[s]] = e
    else list[fill[s]++] = e
  })
  return { cell, maxWidth: W, seg, keys, start, list, origin, ...(few ? { gathered: true } : {}) }
}

/** ¿Vale este campo para esa anchura? Uno mucho más ancho daría más cuentas en cada punto. */
export const fieldFits = (f: EdgeFieldData, w: number): boolean => f.maxWidth >= w * (1 - 1e-9) && f.maxWidth <= w * (f.gathered ? 1.2 : 2.5)
/** Con qué anchura se hace uno nuevo. Si ya hay otra copia de la malla a otro tamaño, algo más ancho: así sirve para las que vengan. */
export const fieldWidth = (twins: readonly EdgeFieldData[], w: number): number => (twins.length ? w * 1.3 : w)

/** En cuántas partes de la anchura se reparten las aristas que se juntan. */
const PARTS = 3
/**
 * En una malla muy densa (un helado esculpido, una cara) hay miles de aristas dentro de la anchura, y sumarlas una a una en cada punto era la mitad del
 * render. Como lo que pesa cada trocito cambia despacio con la distancia, las de un mismo rincón se cambian por una sola con el mismo ángulo total por
 * metro, en su centro: una para las que sobresalen y otra para las que se hunden. Devuelve null si así no se ahorra nada.
 */
function gather(seg: Float32Array, ne: number, W: number, lo: readonly number[], extent: number): Float32Array<ArrayBuffer> | null {
  const h = W / PARTS, side = Math.floor(extent / h) + 1, small = (o: number, len: number): boolean => len < h && seg[o + 7] < W / 2, at = new Map<number, number>()
  // Por rincón y signo: ángulo × largo, su centro, y hacia dónde van (con el signo que haga falta para que no se anulen)
  if (side > 100_000) return null
  let sum = new Float64Array(8 * 1024), n = 0, kept = 0, joined = 0
  const into = new Int32Array(ne).fill(-1)
  for (let e = 0; e < ne; e++) {
    const o = e * 8, dx = seg[o + 3] - seg[o], dy = seg[o + 4] - seg[o + 1], dz = seg[o + 5] - seg[o + 2], len = Math.hypot(dx, dy, dz)
    if (!small(o, len)) { kept++; continue }
    const x = (seg[o] + seg[o + 3]) / 2, y = (seg[o + 1] + seg[o + 4]) / 2, z = (seg[o + 2] + seg[o + 5]) / 2, theta = seg[o + 6]
    const key = ((Math.floor((x - lo[0]) / h) * side + Math.floor((y - lo[1]) / h)) * side + Math.floor((z - lo[2]) / h)) * 2 + (theta > 0 ? 1 : 0)
    let c = at.get(key)
    if (c === undefined) {
      at.set(key, (c = n++))
      if (n * 8 > sum.length) { const more = new Float64Array(sum.length * 2); more.set(sum); sum = more }
    }
    into[e] = c
    joined++
    const mass = theta * len, w = Math.abs(mass), q = c * 8, turn = dx * sum[q + 4] + dy * sum[q + 5] + dz * sum[q + 6] < 0 ? -1 : 1
    sum[q] += mass
    sum[q + 1] += w * x
    sum[q + 2] += w * y
    sum[q + 3] += w * z
    sum[q + 4] += turn * dx
    sum[q + 5] += turn * dy
    sum[q + 6] += turn * dz
  }
  if (joined < 20_000 || joined < 4 * n) return null
  const out = new Float32Array((kept + n) * 8)
  let k = 0
  for (let e = 0; e < ne; e++) if (into[e] < 0) out.set(seg.subarray(e * 8, e * 8 + 8), k++ * 8)
  for (let c = 0; c < n; c++) {
    const q = c * 8, mass = sum[q], w = Math.abs(mass) || 1e-30, x = sum[q + 1] / w, y = sum[q + 2] / w, z = sum[q + 3] / w, l = Math.hypot(sum[q + 4], sum[q + 5], sum[q + 6]), L = Math.min(h, Math.max(l, h * 0.1)), s = l > 1e-30 ? L / 2 / l : 0
    const ux = s ? sum[q + 4] * s : L / 2, uy = sum[q + 5] * s, uz = sum[q + 6] * s
    out.set([x - ux, y - uy, z - uz, x + ux, y + uy, z + uz, mass / L, 0], k++ * 8)
  }
  return out
}

/** Con esta suma de ángulos (o más) la máscara vale 1. */
const FULL = (Math.PI / 3) * (1 + 1e-9)
/**
 * Suma de ángulos de arista cerca de p (en radianes): de las convexas o, con `ch` a 1, de las cóncavas. `width` es el radio de influencia en metros
 * (≤ f.maxWidth). Al pasar de `most` lo deja: no hace falta saber cuánto más.
 */
export function edgeSum(f: EdgeFieldData, px: number, py: number, pz: number, width: number, ch: number, most = Infinity): number {
  const seg = f.seg
  if (!seg.length || !(width > 0)) return 0
  const cx = Math.floor((px - f.origin[0]) / f.cell), cy = Math.floor((py - f.origin[1]) / f.cell), cz = Math.floor((pz - f.origin[2]) / f.cell)
  if (cx < 0 || cy < 0 || cz < 0 || cx > 1023 || cy > 1023 || cz > 1023) return 0
  const key = cx | (cy << 10) | (cz << 20), keys = f.keys, tmask = keys.length - 1
  let s = (Math.imul(key, 0x9e3779b1) >>> 0) & tmask
  while (keys[s] !== -1 && keys[s] !== key) s = (s + 1) & tmask
  if (keys[s] === -1) return 0
  // Las que salen van delante y las que entran, detrás y del revés: al llegar a las otras se ha acabado
  const list = f.list, step = ch ? -1 : 1
  let sum = 0
  for (let i = ch ? f.start[s + 1] - 1 : f.start[s], n = f.start[s + 1] - f.start[s]; n > 0; n--, i += step) {
    const o = list[i] * 8, theta = ch ? -seg[o + 6] : seg[o + 6]
    if (theta < 0) break
    if (theta === 0) continue
    const he = seg[o + 7], we = he > width ? he : width, w2 = we * we
    const ax = seg[o], ay = seg[o + 1], az = seg[o + 2], ux = seg[o + 3] - ax, uy = seg[o + 4] - ay, uz = seg[o + 5] - az, qx = px - ax, qy = py - ay, qz = pz - az
    const l2 = ux * ux + uy * uy + uz * uz, dot = qx * ux + qy * uy + qz * uz, q2 = qx * qx + qy * qy + qz * qz
    // Más lejos de su recta que el radio, con holgura y sin hacer raíces: lo que esté justo en el borde lo decide la cuenta de abajo
    if ((q2 - w2) * l2 > dot * dot * (1 + 1e-9)) continue
    const len = Math.sqrt(l2), t0 = dot / len, a2 = q2 - t0 * t0
    if (a2 >= w2) continue
    const c = Math.sqrt(w2 - a2)
    // Tramo de la recta dentro de la bola y dentro del segmento, medido desde el pie de la perpendicular
    let s0 = -t0, s1 = len - t0
    if (s0 < -c) s0 = -c
    if (s1 > c) s1 = c
    if (s1 <= s0) continue
    const A = 1 - a2 / w2, k3 = (2 * A) / (3 * w2), k5 = 1 / (5 * w2 * w2)
    const i1 = A * A * s1 - k3 * s1 * s1 * s1 + k5 * s1 * s1 * s1 * s1 * s1
    const i0 = A * A * s0 - k3 * s0 * s0 * s0 + k5 * s0 * s0 * s0 * s0 * s0
    sum += theta * (((i1 - i0) / ((16 * we) / 15)) * (he > 0 ? width / we : 1))
    if (sum > most) break
  }
  return sum
}
/** Máscara de cantos en un punto: de los que salen o, con `ch` a 1, de los que entran. */
export const edgesAt = (f: EdgeFieldData, px: number, py: number, pz: number, width: number, ch: number): number => edgeMask(edgeSum(f, px, py, pz, width, ch, FULL))

/** De suma de ángulos a máscara 0..1: nada por debajo de 12° acumulados, todo a partir de 60°. */
export function edgeMask(S: number): number {
  const t = (S / (Math.PI / 3) - 0.2) / 0.8
  if (t <= 0) return 0
  if (t >= 1) return 1
  return t * t * (3 - 2 * t)
}
