// Contactos de verdad: la distancia entre las SUPERFICIES de dos objetos, no entre sus cajas.
//
// Comparar cajas envolventes engaña justo donde una IA más lo necesita: una bola bajo un arco «solapa» con el
// arco aunque no lo toque, dos esferas en diagonal «solapan» a 21 cm de distancia, y una pieza que asoma un
// centímetro por debajo de otra no se ve. Aquí los triángulos de cada malla se ordenan en un
// árbol de cajas (BVH) y se busca el par de triángulos más cercano recorriendo los dos árboles a la vez; las
// ramas que ya están más lejos que lo mejor encontrado (o que el límite pedido) se descartan sin abrirlas.

import { type Box, type Vec3, type Mat4, m4, v3 } from "../math/vec.ts"
import { PolyMesh, cutUp } from "../mesh/mesh.ts"
import { type State, type Obj, evaluatedMesh, worldBox, worldMatrix } from "../core/doc.ts"
import { type Solids, overlapVolume } from "../mesh/boolean.ts"
import { derived } from "../core/attic.ts"

// ------------------------------------------------------------------ un árbol de cajas por malla
//
// El árbol se hace en el espacio de la malla y sirve para todas sus copias, y para la misma cosa cuando se mueve. Al mirar una
// pareja, cada caja que se visita se lleva al mundo: sale algo más holgada si la pieza está girada, pero no se rehace nada.

type Tree = {
  /** Tres vértices por triángulo, y sus posiciones. */
  V: Int32Array
  P: ArrayLike<number>
  n: number
  /** Centro y media anchura de cada nodo, hijos (-1 en las hojas) y el tramo de `order` que cubre. */
  mid: Float64Array
  half: Float64Array
  left: Int32Array
  right: Int32Array
  start: Int32Array
  count: Int32Array
  order: Int32Array
}
type Placed = { tree: Tree; w: Mat4 }

const LEAF = 4
const trees = derived<PolyMesh, Tree>()

function buildTree(mesh: PolyMesh): Tree {
  const V = cutUp(mesh), n = V.length / 3, P = mesh.P
  const order = new Int32Array(n), cen = new Float64Array(n * 3)
  for (let t = 0; t < n; t++) {
    order[t] = t
    for (let k = 0; k < 3; k++) cen[t * 3 + k] = (P[V[t * 3] * 3 + k] + P[V[t * 3 + 1] * 3 + k] + P[V[t * 3 + 2] * 3 + k]) / 3
  }
  const mids: number[] = [], halves: number[] = [], left: number[] = [], right: number[] = [], start: number[] = [], count: number[] = []
  const build = (s: number, e: number): number => {
    const id = left.length
    left.push(-1), right.push(-1), start.push(s), count.push(e - s)
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity]
    const clo = [Infinity, Infinity, Infinity], chi = [-Infinity, -Infinity, -Infinity]
    for (let i = s; i < e; i++) {
      const t = order[i]
      for (let v = 0; v < 3; v++)
        for (let k = 0; k < 3; k++) {
          const c = P[V[t * 3 + v] * 3 + k]
          if (c < lo[k]) lo[k] = c
          if (c > hi[k]) hi[k] = c
        }
      for (let k = 0; k < 3; k++) {
        const c = cen[t * 3 + k]
        if (c < clo[k]) clo[k] = c
        if (c > chi[k]) chi[k] = c
      }
    }
    for (let k = 0; k < 3; k++) mids.push((lo[k] + hi[k]) / 2), halves.push((hi[k] - lo[k]) / 2)
    if (e - s <= LEAF) return id
    const ext = [chi[0] - clo[0], chi[1] - clo[1], chi[2] - clo[2]]
    const axis = ext[0] >= ext[1] && ext[0] >= ext[2] ? 0 : ext[1] >= ext[2] ? 1 : 2
    if (ext[axis] <= 0) return id
    // Por la mitad del espacio, sin ordenar; si casi todo cae de un lado, por la mediana
    let mid = s
    const half = (clo[axis] + chi[axis]) / 2
    for (let i = s; i < e; i++) if (cen[order[i] * 3 + axis] < half) {
      const t = order[i]
      ;(order[i] = order[mid]), (order[mid++] = t)
    }
    if (Math.min(mid - s, e - mid) < (e - s) / 16) {
      mid = (s + e) >> 1
      order.set(Array.from(order.subarray(s, e)).sort((a, b) => cen[a * 3 + axis] - cen[b * 3 + axis]), s)
    }
    const l = build(s, mid)
    const r = build(mid, e)
    left[id] = l
    right[id] = r
    return id
  }
  if (n) build(0, n)
  return {
    V, P, n, order,
    mid: Float64Array.from(mids), half: Float64Array.from(halves),
    left: Int32Array.from(left), right: Int32Array.from(right), start: Int32Array.from(start), count: Int32Array.from(count),
  }
}

export function placed(state: State, o: Obj): Placed {
  const mesh = evaluatedMesh(o)
  let tree = trees.get(mesh)
  if (!tree) trees.set(mesh, (tree = buildTree(mesh)))
  return { tree, w: worldMatrix(state, o) }
}

/** La caja de un nodo en el mundo: centro y media anchura, en `out`. */
function nodeBox({ tree: { mid, half }, w }: Placed, i: number, out: Float64Array): Float64Array {
  const o = i * 3, x = mid[o], y = mid[o + 1], z = mid[o + 2], a = half[o], b = half[o + 1], c = half[o + 2]
  for (let k = 0; k < 3; k++) {
    out[k] = w[k] * x + w[k + 4] * y + w[k + 8] * z + w[k + 12]
    out[k + 3] = Math.abs(w[k]) * a + Math.abs(w[k + 4]) * b + Math.abs(w[k + 8]) * c
  }
  return out
}

// ------------------------------------------------------------------ geometría de triángulos (Ericson, «Real-Time Collision Detection»)

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
const lerp = (a: Vec3, b: Vec3, t: number): Vec3 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]
const dist2 = (a: Vec3, b: Vec3) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2
const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x)

/** Punto del triángulo abc más cercano a p. */
function closestOnTriangle(p: Vec3, a: Vec3, b: Vec3, c: Vec3): Vec3 {
  const ab = sub(b, a), ac = sub(c, a), ap = sub(p, a)
  const d1 = dot(ab, ap), d2 = dot(ac, ap)
  if (d1 <= 0 && d2 <= 0) return a
  const bp = sub(p, b), d3 = dot(ab, bp), d4 = dot(ac, bp)
  if (d3 >= 0 && d4 <= d3) return b
  const vc = d1 * d4 - d3 * d2
  if (vc <= 0 && d1 >= 0 && d3 <= 0) return lerp(a, b, d1 / (d1 - d3))
  const cp = sub(p, c), d5 = dot(ab, cp), d6 = dot(ac, cp)
  if (d6 >= 0 && d5 <= d6) return c
  const vb = d5 * d2 - d1 * d6
  if (vb <= 0 && d2 >= 0 && d6 <= 0) return lerp(a, c, d2 / (d2 - d6))
  const va = d3 * d6 - d5 * d4
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) return lerp(b, c, (d4 - d3) / (d4 - d3 + (d5 - d6)))
  const denom = 1 / (va + vb + vc)
  const v = vb * denom, w = vc * denom
  return [a[0] + ab[0] * v + ac[0] * w, a[1] + ab[1] * v + ac[1] * w, a[2] + ab[2] * v + ac[2] * w]
}

/** Puntos más cercanos entre los segmentos p1q1 y p2q2. */
function closestSegments(p1: Vec3, q1: Vec3, p2: Vec3, q2: Vec3): [Vec3, Vec3] {
  const d1 = sub(q1, p1), d2 = sub(q2, p2), r = sub(p1, p2)
  const a = dot(d1, d1), e = dot(d2, d2), f = dot(d2, r)
  let s: number, t: number
  if (a <= 1e-30 && e <= 1e-30) return [p1, p2]
  if (a <= 1e-30) {
    s = 0
    t = clamp01(f / e)
  } else {
    const c = dot(d1, r)
    if (e <= 1e-30) {
      t = 0
      s = clamp01(-c / a)
    } else {
      const b = dot(d1, d2), denom = a * e - b * b
      s = denom > 1e-30 ? clamp01((b * f - c * e) / denom) : 0
      t = (b * s + f) / e
      if (t < 0) {
        t = 0
        s = clamp01(-c / a)
      } else if (t > 1) {
        t = 1
        s = clamp01((b - c) / a)
      }
    }
  }
  return [lerp(p1, q1, s), lerp(p2, q2, t)]
}

/** Punto donde el segmento pq atraviesa el triángulo abc, o null. */
function segmentHitsTriangle(p: Vec3, q: Vec3, a: Vec3, b: Vec3, c: Vec3): Vec3 | null {
  const d = sub(q, p), e1 = sub(b, a), e2 = sub(c, a)
  const h = cross(d, e2), det = dot(e1, h)
  if (Math.abs(det) < 1e-18) return null
  const inv = 1 / det, s = sub(p, a)
  const u = dot(s, h) * inv
  if (u < 0 || u > 1) return null
  const qv = cross(s, e1)
  const v = dot(d, qv) * inv
  if (v < 0 || u + v > 1) return null
  const t = dot(e2, qv) * inv
  return t >= 0 && t <= 1 ? lerp(p, q, t) : null
}

/** Un triángulo de una pieza, en el mundo. */
const tri = ({ tree: { V, P }, w }: Placed, t: number): [Vec3, Vec3, Vec3] => {
  const at = (i: number): Vec3 => {
    const v = V[i] * 3, x = P[v], y = P[v + 1], z = P[v + 2]
    return [w[0] * x + w[4] * y + w[8] * z + w[12], w[1] * x + w[5] * y + w[9] * z + w[13], w[2] * x + w[6] * y + w[10] * z + w[14]]
  }
  return [at(t * 3), at(t * 3 + 1), at(t * 3 + 2)]
}

/** Distancia (al cuadrado) entre dos triángulos y sus puntos más cercanos. */
function triangleDistance(A: [Vec3, Vec3, Vec3], B: [Vec3, Vec3, Vec3]): { d2: number; a: Vec3; b: Vec3 } {
  for (let i = 0; i < 3; i++) {
    const hitA = segmentHitsTriangle(A[i], A[(i + 1) % 3], B[0], B[1], B[2])
    if (hitA) return { d2: 0, a: hitA, b: hitA }
    const hitB = segmentHitsTriangle(B[i], B[(i + 1) % 3], A[0], A[1], A[2])
    if (hitB) return { d2: 0, a: hitB, b: hitB }
  }
  let best = { d2: Infinity, a: A[0], b: B[0] }
  const offer = (a: Vec3, b: Vec3) => {
    const d = dist2(a, b)
    if (d < best.d2) best = { d2: d, a, b }
  }
  for (let i = 0; i < 3; i++) {
    offer(A[i], closestOnTriangle(A[i], B[0], B[1], B[2]))
    offer(closestOnTriangle(B[i], A[0], A[1], A[2]), B[i])
    for (let j = 0; j < 3; j++) {
      const [pa, pb] = closestSegments(A[i], A[(i + 1) % 3], B[j], B[(j + 1) % 3])
      offer(pa, pb)
    }
  }
  return best
}

// ------------------------------------------------------------------ consultas

export type SurfaceGap = {
  /** Distancia entre superficies en metros (0 = se tocan o se cruzan). */
  distance: number
  /** Punto más cercano de cada objeto, en el mundo. */
  a: Vec3
  b: Vec3
}

/** Distancia (al cuadrado) entre dos cajas dadas por su centro y su media anchura. */
function boxGap2(a: Float64Array, b: Float64Array): number {
  let d = 0
  for (let k = 0; k < 3; k++) {
    const g = Math.abs(a[k] - b[k]) - a[k + 3] - b[k + 3]
    if (g > 0) d += g * g
  }
  return d
}
const box0 = new Float64Array(6), box1 = new Float64Array(6), box2 = new Float64Array(6)

/**
 * Distancia entre las superficies de dos objetos. Con `limit` solo se busca hasta esa distancia: si las superficies
 * están más lejos devuelve null (es mucho más rápido cuando solo interesa saber si se tocan).
 */
export function surfaceDistance(state: State, oa: Obj, ob: Obj, limit = Infinity): SurfaceGap | null {
  const pa = placed(state, oa), pb = placed(state, ob), A = pa.tree, B = pb.tree
  if (!A.n || !B.n) return null
  // Las cajas llevan su redondeo: un pelo de margen, para no descartar lo que está justo en el límite
  const slack = 1e-12 * Math.max(...pa.w.slice(12, 15).map(Math.abs), ...pb.w.slice(12, 15).map(Math.abs), 1)
  let best2 = limit === Infinity ? Infinity : limit * limit
  let found: SurfaceGap | null = null
  const stack: number[] = [0, 0, 0]
  while (stack.length) {
    const gap = stack.pop()!, j = stack.pop()!, i = stack.pop()!
    if (gap > best2 + slack) continue
    const leafA = A.left[i] < 0, leafB = B.left[j] < 0
    if (leafA && leafB) {
      const near = Array.from({ length: B.count[j] }, (_, y) => tri(pb, B.order[B.start[j] + y]))
      for (let x = A.start[i]; x < A.start[i] + A.count[i]; x++) {
        const t = tri(pa, A.order[x])
        for (const u of near) {
          const r = triangleDistance(t, u)
          if (r.d2 <= best2) {
            best2 = r.d2
            found = { distance: Math.sqrt(r.d2), a: r.a, b: r.b }
            if (r.d2 === 0) return found
          }
        }
      }
      continue
    }
    // Se abre el nodo con más triángulos; el hijo más cercano se mira primero (va arriba de la pila)
    if (!leafA && (leafB || A.count[i] >= B.count[j])) {
      const l = A.left[i], r = A.right[i], other = nodeBox(pb, j, box0), gl = boxGap2(nodeBox(pa, l, box1), other), gr = boxGap2(nodeBox(pa, r, box2), other)
      if (gl <= gr) stack.push(r, j, gr, l, j, gl)
      else stack.push(l, j, gl, r, j, gr)
    } else {
      const l = B.left[j], r = B.right[j], other = nodeBox(pa, i, box0), gl = boxGap2(nodeBox(pb, l, box1), other), gr = boxGap2(nodeBox(pb, r, box2), other)
      if (gl <= gr) stack.push(i, r, gr, i, l, gl)
      else stack.push(i, l, gl, i, r, gr)
    }
  }
  return found
}

const closedCache = new WeakMap<PolyMesh, boolean>()
/** ¿Es un sólido cerrado (cada arista con dos caras)? Solo entonces tiene sentido hablar de volumen compartido. */
export function isClosed(mesh: PolyMesh): boolean {
  let c = closedCache.get(mesh)
  if (c === undefined) closedCache.set(mesh, (c = mesh.nf > 0 && mesh.edges().flat().many.every((n) => n === 2)))
  return c
}

const cut = new Float64Array(512), hitT = new Float64Array(256), hitWay = new Int8Array(256), todo = new Int32Array(256)
/** Dónde entra y sale de una pieza la recta p + t·d, en `cut`: parejas de t en orden. Devuelve cuántas t, o -1 si pasa por un canto. */
function crossings({ V, P, mid, half, left, right, start, count, order }: Tree, p: Vec3, d: Vec3, at: number): number {
  const px = p[0], py = p[1], pz = p[2], dx = d[0], dy = d[1], dz = d[2]
  // El árbol se recorre con la recta entera: contra una caja, basta con que pase a menos de lo que mide vista desde la recta
  const ax = Math.abs(dx), ay = Math.abs(dy), az = Math.abs(dz)
  let hits = 0, top = 1
  todo[0] = 0
  while (top) {
    const i = todo[--top], o = i * 3, x = mid[o] - px, y = mid[o + 1] - py, z = mid[o + 2] - pz, hx = half[o], hy = half[o + 1], hz = half[o + 2]
    if (Math.abs(x * dy - y * dx) > (hx * ay + hy * ax) * SLACK + TINY || Math.abs(y * dz - z * dy) > (hy * az + hz * ay) * SLACK + TINY || Math.abs(z * dx - x * dz) > (hz * ax + hx * az) * SLACK + TINY) continue
    if (left[i] >= 0) {
      if (top > 253) return -1
      todo[top++] = left[i]
      todo[top++] = right[i]
      continue
    }
    for (let q = start[i]; q < start[i] + count[i]; q++) {
      const t = order[q] * 3, a = V[t] * 3, b = V[t + 1] * 3, c = V[t + 2] * 3
      const e1x = P[b] - P[a], e1y = P[b + 1] - P[a + 1], e1z = P[b + 2] - P[a + 2], e2x = P[c] - P[a], e2y = P[c + 1] - P[a + 1], e2z = P[c + 2] - P[a + 2]
      const hx = dy * e2z - dz * e2y, hy = dz * e2x - dx * e2z, hz = dx * e2y - dy * e2x, det = e1x * hx + e1y * hy + e1z * hz
      if (det === 0) continue
      const sx = px - P[a], sy = py - P[a + 1], sz = pz - P[a + 2], u = (sx * hx + sy * hy + sz * hz) / det
      if (u < 0 || u > 1) continue
      const qx = sy * e1z - sz * e1y, qy = sz * e1x - sx * e1z, qz = sx * e1y - sy * e1x, v = (dx * qx + dy * qy + dz * qz) / det
      if (v < 0 || u + v > 1) continue
      if (hits > 255) return -1
      // De frente a la cara (det > 0) se entra; por detrás, se sale: también en un espejo, porque la recta va en el espacio de
      // la malla. Se guardan ya en orden
      const far = (e2x * qx + e2y * qy + e2z * qz) / det
      let k = hits++
      for (; k > 0 && hitT[k - 1] > far; k--) (hitT[k] = hitT[k - 1]), (hitWay[k] = hitWay[k - 1])
      hitT[k] = far
      hitWay[k] = det > 0 ? 1 : -1
    }
  }
  let depth = 0, m = at
  for (let k = 0; k < hits; k++) {
    const was = depth
    depth += hitWay[k]
    if ((was <= 0) !== (depth <= 0)) cut[m++] = hitT[k]
  }
  return depth === 0 ? m - at : -1
}
const SLACK = 1 + 1e-9, TINY = 1e-15

/** Más caras que estas entre las dos y el volumen se mide por columnas: exacto tardaría de 10 a 40 ms por pareja. */
const MANY_FACES = 6000
/**
 * Volumen compartido por columnas: rectas paralelas al lado más corto de la zona común, sumando el tramo que va por dentro de las
 * dos piezas. Primero unas pocas para encontrar la zona, y luego una rejilla fina dentro de ella. Suele apartarse menos del
 * 2 % del exacto. Null si no se puede fiar uno: casi ninguna columna toca la zona, o las dos pasadas no se parecen (láminas finas).
 */
export function columnVolume(pa: Placed, pb: Placed): { volume: number; min: Vec3; max: Vec3 } | null {
  const ia = m4.invert(pa.w), ib = m4.invert(pb.w)
  const a = nodeBox(pa, 0, new Float64Array(6)), b = nodeBox(pb, 0, new Float64Array(6))
  let lo = [0, 1, 2].map((k) => Math.max(a[k] - a[k + 3], b[k] - b[k + 3])) as Vec3, hi = [0, 1, 2].map((k) => Math.min(a[k] + a[k + 3], b[k] + b[k + 3])) as Vec3
  const size = v3.sub(hi, lo), axis = size[0] <= size[1] && size[0] <= size[2] ? 0 : size[1] <= size[2] ? 1 : 2, ku = (axis + 1) % 3, kv = (axis + 2) % 3
  const d: Vec3 = [0, 0, 0], p: Vec3 = [0, 0, 0]
  d[axis] = 1
  const da = m4.dir(ia, d), db = m4.dir(ib, d)
  let volume = 0, min: Vec3 = [Infinity, Infinity, Infinity], max: Vec3 = [-Infinity, -Infinity, -Infinity]
  for (const side of [14, 26]) {
    const du = (hi[ku] - lo[ku]) / side, dv = (hi[kv] - lo[kv]) / side
    let sum = 0, good = 0, seen = 0
    min = [Infinity, Infinity, Infinity]
    max = [-Infinity, -Infinity, -Infinity]
    for (let y = 0; y < side; y++) for (let x = 0; x < side; x++) {
      // Cada columna, algo movida dentro de su celda: así no cae justo por los cantos de las piezas rectas
      const i = y * side + x + 1
      p[ku] = lo[ku] + (x + 0.3 + 0.4 * ((i * 0.7548776662466927) % 1)) * du
      p[kv] = lo[kv] + (y + 0.3 + 0.4 * ((i * 0.5698402909980532) % 1)) * dv
      p[axis] = 0
      const na = crossings(pa.tree, m4.point(ia, p), da, 0)
      if (na === 0) { good++; continue }
      const nb = na < 0 ? -1 : crossings(pb.tree, m4.point(ib, p), db, 256)
      if (nb < 0) continue
      good++
      const had = sum
      for (let s = 0; s < na; s += 2) for (let t = 256; t < 256 + nb; t += 2) {
        const from = Math.max(cut[s], cut[t]), to = Math.min(cut[s + 1], cut[t + 1])
        if (to <= from) continue
        sum += to - from
        min[axis] = Math.min(min[axis], from)
        max[axis] = Math.max(max[axis], to)
        min[ku] = Math.min(min[ku], lo[ku] + x * du)
        max[ku] = Math.max(max[ku], lo[ku] + (x + 1) * du)
        min[kv] = Math.min(min[kv], lo[kv] + y * dv)
        max[kv] = Math.max(max[kv], lo[kv] + (y + 1) * dv)
      }
      if (sum > had) seen++
    }
    const now = good ? (sum / good) * side * side * du * dv : 0
    if (seen < (side < 26 ? 5 : 60) || good < 0.9 * side * side || (side === 26 && Math.abs(now - volume) > 0.35 * now)) return null
    volume = now
    if (side < 26) {
      // La zona puede asomar hasta una celda por cada lado de donde se ha visto
      const l = [...lo] as Vec3, h = [...hi] as Vec3
      for (const [k, step] of [[ku, du], [kv, dv]]) (l[k] = Math.max(lo[k], min[k] - step)), (h[k] = Math.min(hi[k], max[k] + step))
      lo = l
      hi = h
    }
  }
  return { volume, min, max }
}

/** Volumen que comparten dos objetos (solo si los dos son sólidos cerrados) y la caja de esa zona, en el mundo. */
export function sharedVolume(state: State, oa: Obj, ob: Obj, solids?: Solids): { volume: number; min: Vec3; max: Vec3 } | null {
  const ma = evaluatedMesh(oa), mb = evaluatedMesh(ob)
  if (!isClosed(ma) || !isClosed(mb)) return null
  const pa = placed(state, oa), pb = placed(state, ob)
  return (pa.tree.n + pb.tree.n > MANY_FACES ? columnVolume(pa, pb) : null) ?? overlapVolume({ name: oa.id, mesh: ma, matrix: pa.w }, { name: ob.id, mesh: mb, matrix: pb.w }, solids)
}

export const midpoint = (a: Vec3, b: Vec3): Vec3 => v3.scale(v3.add(a, b), 0.5)

/** `lead`: cuál del grupo es el que casi toca `to`. */
export type Adrift = { ids: string[]; lead: string; to: string; gap: SurfaceGap }

/**
 * Lo que no se apoya en nada, por grupos que se tocan entre sí (una lámpara y su bombilla flotan juntas), con lo más cercano
 * que sí está apoyado. Más corto que mirar todos los contactos: en cuanto dos cosas van unidas por otro camino no se miden, y
 * no hacen falta volúmenes. Con `touch`, quien llama ya sabe qué se toca. Si nada llega al suelo (`ground`), la base es el grupo mayor.
 */
export function adrift(state: State, objs: Obj[], ground: number, tol = 0.002, touch?: (a: Obj, b: Obj) => boolean): Adrift[] {
  const n = objs.length, box = objs.map((o) => worldBox(state, o)), root = objs.map((_, i) => i), FLOOR = n
  root.push(FLOOR)
  const top = (i: number): number => { while (root[i] !== i) i = root[i] = root[root[i]]; return i }
  const between = (a: Box, b: Box) => Math.hypot(...[0, 1, 2].map((k) => Math.max(a.min[k] - b.max[k], b.min[k] - a.max[k], 0)))
  box.forEach((b, i) => { if (b.min[2] <= ground + tol) root[i] = FLOOR })
  // De izquierda a derecha: solo se miran las parejas cuyas cajas se acercan
  const line = objs.map((_, i) => i).sort((a, b) => box[a].min[0] - box[b].min[0]), near: [number, number][] = []
  for (let x = 0; x < n; x++) for (let y = x + 1; y < n && box[line[y]].min[0] <= box[line[x]].max[0] + tol; y++) if (between(box[line[x]], box[line[y]]) <= tol) near.push([line[x], line[y]])
  for (const [a, b] of near) if (top(a) !== top(b) && (touch ? touch(objs[a], objs[b]) : surfaceDistance(state, objs[a], objs[b], tol))) root[top(a) === top(FLOOR) ? top(b) : top(a)] = top(a) === top(FLOOR) ? top(a) : top(b)
  const groups = new Map<number, number[]>()
  objs.forEach((_, i) => groups.set(top(i), [...(groups.get(top(i)) ?? []), i]))
  const base = groups.has(top(FLOOR)) ? top(FLOOR) : [...groups].reduce((a, b) => (b[1].length > a[1].length ? b : a), [-1, []] as [number, number[]])[0]
  const firm = groups.get(base) ?? []
  return [...groups].filter(([g]) => g !== base).map(([, list]) => {
    let to = "suelo", lead = list[0], gap: SurfaceGap = { distance: Infinity, a: [0, 0, 0], b: [0, 0, 0] }
    for (const i of list) {
      const low = box[i].min[2] - ground
      if (top(FLOOR) === base && low < gap.distance) (lead = i), (gap = { distance: low, a: [0, 0, box[i].min[2]], b: [0, 0, ground] })
    }
    const pairs = list.flatMap((i) => firm.map((j) => ({ i, j, d: between(box[i], box[j]) }))).sort((p, q) => p.d - q.d).slice(0, 12)
    for (const { i, j, d } of pairs) {
      if (d >= gap.distance) break
      const r = surfaceDistance(state, objs[i], objs[j], Math.min(gap.distance, 1e6))
      if (r && r.distance < gap.distance) (lead = i), (to = objs[j].id), (gap = r)
    }
    return { ids: list.map((i) => objs[i].id), lead: objs[lead].id, to, gap }
  })
}
