// Rehacer una malla entera con cuadros parecidos, conservando sus aristas vivas: funde lo que se cruza, tapa huecos y
// deja una piel pareja que se puede esculpir, alisar o deformar.
//
// Es un «dual contouring»: una rejilla dice qué está dentro y qué fuera; cada arista de rejilla que cambia de lado cruza
// la superficie en un punto conocido y con una normal conocida; con esos planos, el vértice de cada celda cae justo en
// la arista o la esquina que pase por ella. Una celda por la que pasan dos superficies pone dos vértices, y así nada
// queda pegado. Si la malla está abierta, dentro y fuera lo dice el número de vueltas (Barill y otros, 2018).

import { type Vec3, hypot } from "../math/vec.ts"
import { PolyMesh, triangulateFace, trianglesOf } from "./mesh.ts"
import { splitNonManifold } from "./edit.ts"
import { Probe } from "../query/probe.ts"
import { KultureError } from "../core/errors.ts"
import { lazily } from "../core/lazy.ts"

const bvhLater = lazily(import.meta.url)<typeof import("../render/bvh.ts")>("../render/bvh.ts")

export type Remeshed = {
  mesh: PolyMesh
  /** Caras nuevas que tapan un hueco. */
  filled: number
}

// ------------------------------------------------------------------ dentro o fuera de una malla abierta

/** Cuántas veces rodea la malla un punto: 1 dentro, 0 fuera, y algo intermedio junto a un hueco. */
class Winding {
  private I: Int32Array | Uint32Array
  private T: ArrayLike<number>
  private D: Float64Array
  constructor(tris: Float64Array) {
    const bvh = bvhLater().buildBVH(Float32Array.from(tris)), T = (this.T = bvh.tri), I = (this.I = bvh.nodesI as any), n = I.length / 8
    // Por nodo: suma de normales por área, su centro y lo lejos que llega
    const D = (this.D = new Float64Array(n * 8)), F = bvh.nodesF
    for (let k = n - 1; k >= 0; k--) {
      const o = k * 8, count = I[o + 7]
      let nx = 0, ny = 0, nz = 0, cx = 0, cy = 0, cz = 0, a = 0
      if (count > 0)
        for (let i = I[o + 6]; i < I[o + 6] + count; i++) {
          const t = i * 9, x = (T[t + 4] * T[t + 8] - T[t + 5] * T[t + 7]) / 2, y = (T[t + 5] * T[t + 6] - T[t + 3] * T[t + 8]) / 2, z = (T[t + 3] * T[t + 7] - T[t + 4] * T[t + 6]) / 2, w = hypot(x, y, z)
          nx += x
          ny += y
          nz += z
          a += w
          cx += w * (T[t] + (T[t + 3] + T[t + 6]) / 3)
          cy += w * (T[t + 1] + (T[t + 4] + T[t + 7]) / 3)
          cz += w * (T[t + 2] + (T[t + 5] + T[t + 8]) / 3)
        }
      else if (I[o + 6] > 0)
        for (const c of [I[o + 6] * 8, I[o + 6] * 8 + 8]) {
          nx += D[c]
          ny += D[c + 1]
          nz += D[c + 2]
          a += D[c + 7]
          cx += D[c + 3] * D[c + 7]
          cy += D[c + 4] * D[c + 7]
          cz += D[c + 5] * D[c + 7]
        }
      if (a > 0) {
        cx /= a
        cy /= a
        cz /= a
      }
      const far = (lo: number, hi: number, c: number) => Math.max(c - lo, hi - c) ** 2
      D.set([nx, ny, nz, cx, cy, cz, far(F[o], F[o + 3], cx) + far(F[o + 1], F[o + 4], cy) + far(F[o + 2], F[o + 5], cz), a], o)
    }
  }
  at(x: number, y: number, z: number): number {
    const { I, T, D } = this, stack = [0]
    let sum = 0
    while (stack.length) {
      const o = stack.pop()! * 8, dx = D[o + 3] - x, dy = D[o + 4] - y, dz = D[o + 5] - z, d2 = dx * dx + dy * dy + dz * dz
      if (d2 > 5.3 * D[o + 6]) {
        sum += (dx * D[o] + dy * D[o + 1] + dz * D[o + 2]) / (d2 * Math.sqrt(d2))
        continue
      }
      const count = I[o + 7]
      if (!(count > 0)) {
        if (I[o + 6] > 0) stack.push(I[o + 6], I[o + 6] + 1)
        continue
      }
      for (let i = I[o + 6]; i < I[o + 6] + count; i++) {
        const t = i * 9, ax = T[t] - x, ay = T[t + 1] - y, az = T[t + 2] - z, bx = ax + T[t + 3], by = ay + T[t + 4], bz = az + T[t + 5], cx = ax + T[t + 6], cy = ay + T[t + 7], cz = az + T[t + 8]
        const a = Math.sqrt(ax * ax + ay * ay + az * az), b = Math.sqrt(bx * bx + by * by + bz * bz), c = Math.sqrt(cx * cx + cy * cy + cz * cz)
        const det = ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx)
        sum += 2 * Math.atan2(det, a * b * c + (ax * bx + ay * by + az * bz) * c + (bx * cx + by * cy + bz * cz) * a + (cx * ax + cy * ay + cz * az) * b)
      }
    }
    return sum / (4 * Math.PI)
  }
}

// ------------------------------------------------------------------ por dónde cruza la superficie cada línea de la rejilla

/** Cruces de las líneas de un eje con los triángulos, por línea y ordenados. */
type Lines = { off: Int32Array; w: Float64Array; tri: Int32Array; sign: Int8Array; nu: number }

/** De qué lado de a→b queda p. La misma arista vista desde las dos caras da siempre lo contrario: ni huecos ni dobles. */
function side(ax: number, ay: number, bx: number, by: number, px: number, py: number): number {
  const swap = ax > bx || (ax === bx && ay > by)
  const v = swap ? (ax - bx) * (py - by) - (ay - by) * (px - bx) : (bx - ax) * (py - ay) - (by - ay) * (px - ax)
  return swap ? (v >= 0 ? -v - 1e-300 : -v) : v >= 0 ? v + 1e-300 : v
}

function crossings(T: Float64Array, axis: number, lo: Vec3, h: number, n: Vec3): Lines {
  const u = (axis + 1) % 3, v = (axis + 2) % 3, nu = n[u] + 1, nv = n[v] + 1, line: number[] = [], W: number[] = [], tri: number[] = [], sign: number[] = []
  for (let t = 0; t < T.length; t += 9) {
    const au = T[t + u], av = T[t + v], bu = T[t + 3 + u], bv = T[t + 3 + v], cu = T[t + 6 + u], cv = T[t + 6 + v]
    const u0 = Math.max(0, Math.ceil((Math.min(au, bu, cu) - lo[u]) / h - 1e-9)), u1 = Math.min(n[u], Math.floor((Math.max(au, bu, cu) - lo[u]) / h + 1e-9))
    const v0 = Math.max(0, Math.ceil((Math.min(av, bv, cv) - lo[v]) / h - 1e-9)), v1 = Math.min(n[v], Math.floor((Math.max(av, bv, cv) - lo[v]) / h + 1e-9))
    for (let j = v0; j <= v1; j++)
      for (let i = u0; i <= u1; i++) {
        const x = lo[u] + i * h, y = lo[v] + j * h, a = side(bu, bv, cu, cv, x, y), b = side(cu, cv, au, av, x, y), c = side(au, av, bu, bv, x, y)
        if (a > 0 !== b > 0 || b > 0 !== c > 0) continue
        const s = a + b + c
        line.push(j * nu + i)
        W.push(Math.abs(s) > 1e-290 ? (a * T[t + axis] + b * T[t + 3 + axis] + c * T[t + 6 + axis]) / s : (T[t + axis] + T[t + 3 + axis] + T[t + 6 + axis]) / 3)
        tri.push(t / 9)
        sign.push(a > 0 ? 1 : -1)
      }
  }
  const off = new Int32Array(nu * nv + 1), out: Lines = { off, w: new Float64Array(W.length), tri: new Int32Array(W.length), sign: new Int8Array(W.length), nu }
  for (const l of line) off[l + 1]++
  for (let i = 0; i < nu * nv; i++) off[i + 1] += off[i]
  const fill = off.slice(0, nu * nv)
  for (let k = 0; k < line.length; k++) {
    let i = fill[line[k]]++
    for (; i > off[line[k]] && out.w[i - 1] > W[k]; i--) {
      out.w[i] = out.w[i - 1]
      out.tri[i] = out.tri[i - 1]
      out.sign[i] = out.sign[i - 1]
    }
    out.w[i] = W[k]
    out.tri[i] = tri[k]
    out.sign[i] = sign[k]
  }
  return out
}

// ------------------------------------------------------------------ cuántas superficies pasan por una celda

/** Aristas de una celda: cuatro por eje. Esquinas: bit 0 = x, 1 = y, 2 = z. */
const EDGE = [0, 1, 2, 3, 4, 5, 6, 7, 0, 2, 1, 3, 4, 6, 5, 7, 0, 4, 1, 5, 2, 6, 3, 7]
const FACES = [[0, 1, 3, 2], [4, 5, 7, 6], [0, 1, 5, 4], [2, 3, 7, 6], [0, 2, 6, 4], [1, 3, 7, 5]]
const edgeBetween = (a: number, b: number): number => {
  for (let e = 0; e < 12; e++) if ((EDGE[e * 2] === a && EDGE[e * 2 + 1] === b) || (EDGE[e * 2] === b && EDGE[e * 2 + 1] === a)) return e
  return -1
}
const PATCHES: ({ count: number; of: Int8Array } | undefined)[] = []
/** Qué aristas de la celda son de la misma superficie. En una cara con las esquinas alternas, lo de dentro se separa. */
function patches(config: number): { count: number; of: Int8Array } {
  const known = PATCHES[config]
  if (known) return known
  const inside = (c: number) => (config >> c) & 1, up = Array.from({ length: 12 }, (_, i) => i), root = (e: number): number => (up[e] === e ? e : root(up[e]))
  for (const f of FACES) {
    const cut = f.map((c, i) => (inside(c) !== inside(f[(i + 1) % 4]) ? edgeBetween(c, f[(i + 1) % 4]) : -1)), hit = cut.filter((e) => e >= 0)
    if (hit.length === 2) up[root(hit[0])] = root(hit[1])
    else if (hit.length === 4) for (let i = 0; i < 4; i++) if (inside(f[i])) up[root(cut[(i + 3) % 4])] = root(cut[i])
  }
  const of = new Int8Array(12).fill(-1), ids = new Map<number, number>()
  for (let e = 0; e < 12; e++) {
    if (inside(EDGE[e * 2]) === inside(EDGE[e * 2 + 1])) continue
    const r = root(e)
    if (!ids.has(r)) ids.set(r, ids.size)
    of[e] = ids.get(r)!
  }
  return (PATCHES[config] = { count: ids.size, of })
}

/** Valores y vectores propios de una matriz simétrica de 3×3 (Jacobi). `V` por columnas. */
function eigen(m: Float64Array, V: Float64Array): void {
  V.set([1, 0, 0, 0, 1, 0, 0, 0, 1])
  for (let sweep = 0; sweep < 8; sweep++) {
    if (Math.abs(m[1]) + Math.abs(m[2]) + Math.abs(m[5]) < 1e-14 * (Math.abs(m[0]) + Math.abs(m[4]) + Math.abs(m[8]))) return
    for (const [p, q] of [[0, 1], [0, 2], [1, 2]]) {
      const apq = m[p * 3 + q]
      if (Math.abs(apq) < 1e-300) continue
      const th = (m[q * 4] - m[p * 4]) / (2 * apq), t = (th >= 0 ? 1 : -1) / (Math.abs(th) + Math.sqrt(th * th + 1)), c = 1 / Math.sqrt(t * t + 1), s = t * c
      for (let k = 0; k < 3; k++) {
        const a = m[k * 3 + p], b = m[k * 3 + q]
        m[k * 3 + p] = c * a - s * b
        m[k * 3 + q] = s * a + c * b
      }
      for (let k = 0; k < 3; k++) {
        const a = m[p * 3 + k], b = m[q * 3 + k]
        m[p * 3 + k] = c * a - s * b
        m[q * 3 + k] = s * a + c * b
      }
      for (let k = 0; k < 3; k++) {
        const a = V[k * 3 + p], b = V[k * 3 + q]
        V[k * 3 + p] = c * a - s * b
        V[k * 3 + q] = s * a + c * b
      }
    }
  }
}

/**
 * Rehace la malla con cuadros de lado `size`. Se conservan las aristas de más de `sharp` grados. `relax`: pasadas que
 * reparten los vértices por la superficie.
 */
export function remesh(m: PolyMesh, size: number, opts: { sharp?: number; relax?: number } = {}): Remeshed {
  const h = size, sharp = opts.sharp ?? 35, box = m.bbox(), tris: number[] = [], face: number[] = []
  for (let f = 0; f < m.nf; f++) {
    const before = tris.length
    triangulateFace(m, f, tris)
    for (let k = before; k < tris.length; k += 3) face.push(f)
  }
  const T = new Float64Array(tris.length * 3), nt = face.length, N = new Float64Array(nt * 3)
  for (let c = 0; c < tris.length; c++) for (let k = 0; k < 3; k++) T[c * 3 + k] = m.P[tris[c] * 3 + k]
  for (let t = 0; t < nt; t++) {
    const o = t * 9, ux = T[o + 3] - T[o], uy = T[o + 4] - T[o + 1], uz = T[o + 5] - T[o + 2], vx = T[o + 6] - T[o], vy = T[o + 7] - T[o + 1], vz = T[o + 8] - T[o + 2]
    const x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx, l = hypot(x, y, z) || 1
    N[t * 3] = x / l
    N[t * 3 + 1] = y / l
    N[t * 3 + 2] = z / l
  }
  // La rejilla se centra de modo que las caras de fuera no caigan justo en sus planos
  const lo: Vec3 = [0, 0, 0], n: Vec3 = [0, 0, 0]
  for (let k = 0; k < 3; k++) {
    const L = (box.max[k] - box.min[k]) / h, a = Math.ceil(L - 1e-6) + 2, gap = (c: number) => Math.abs((((c - L) / 2) % 1) - 0.5)
    n[k] = gap(a) <= gap(a + 1) ? a : a + 1
    lo[k] = (box.min[k] + box.max[k]) / 2 - (n[k] * h) / 2
  }
  if ((n[0] + 1) * (n[1] + 1) * (n[2] + 1) > 4e9) throw new KultureError("too_heavy", `Con cuadros de ${size} m la rejilla sería de ${n.join("×")}: demasiado.`, { path: "size", hint: "Sube `size`." })
  const lines = [0, 1, 2].map((a) => crossings(T, a, lo, h, n)), nx = n[0] + 1, ny = n[1] + 1
  let closed = true
  {
    // Cerrada = cada arista se recorre tantas veces en un sentido como en el otro
    const balance = new Map<number, number>()
    for (let c = 0; c < tris.length; c++) {
      const a = tris[c], b = tris[c - (c % 3) + ((c + 1) % 3)], k = m.edgeKey(a, b)
      balance.set(k, (balance.get(k) ?? 0) + (a < b ? 1 : -1))
    }
    for (const v of balance.values()) if (v) closed = false
  }
  const winding = closed ? null : new Winding(T), turns = new Map<number, number>(), C = new Float64Array(3)
  const corner = (i: number, j: number, k: number): number => (k * ny + j) * nx + i
  /** Vueltas en una esquina de la rejilla. */
  const around = (i: number, j: number, k: number): number => {
    if (winding) {
      const id = corner(i, j, k)
      let w = turns.get(id)
      if (w === undefined) turns.set(id, (w = Math.abs(winding.at(lo[0] + i * h, lo[1] + j * h, lo[2] + k * h))))
      return w
    }
    const L = lines[2], c = j * L.nu + i, z = lo[2] + k * h
    let s = 0
    for (let e = L.off[c]; e < L.off[c + 1] && L.w[e] < z; e++) s += L.sign[e]
    return Math.abs(s)
  }
  const inside = (i: number, j: number, k: number): boolean => i >= 0 && j >= 0 && k >= 0 && i <= n[0] && j <= n[1] && k <= n[2] && around(i, j, k) > 0.5

  // Celdas por las que pasa la superficie: las de los cruces y, desde ellas, todas las que tengan esquinas a los dos lados
  const cells = new Map<number, number>(), at: number[] = [], config: number[] = [], todo: number[] = [], cell = (i: number, j: number, k: number): number => (k * n[1] + j) * n[0] + i
  const visit = (i: number, j: number, k: number): void => {
    if (i < 0 || j < 0 || k < 0 || i >= n[0] || j >= n[1] || k >= n[2]) return
    const id = cell(i, j, k)
    if (cells.has(id)) return
    let c = 0
    for (let q = 0; q < 8; q++) if (inside(i + (q & 1), j + ((q >> 1) & 1), k + (q >> 2))) c |= 1 << q
    cells.set(id, c === 0 || c === 255 ? -1 : config.length)
    if (c === 0 || c === 255) return
    at.push(i, j, k)
    config.push(c)
    todo.push(config.length - 1)
  }
  for (let a = 0; a < 3; a++) {
    const L = lines[a], u = (a + 1) % 3, v = (a + 2) % 3, q: Vec3 = [0, 0, 0]
    for (let c = 0; c + 1 < L.off.length; c++)
      for (let e = L.off[c]; e < L.off[c + 1]; e++) {
        q[a] = Math.floor((L.w[e] - lo[a]) / h)
        q[u] = c % L.nu
        q[v] = (c / L.nu) | 0
        visit(q[0], q[1], q[2])
      }
  }
  while (todo.length) {
    const c = todo.pop()!, i = at[c * 3], j = at[c * 3 + 1], k = at[c * 3 + 2], g = config[c]
    const mixed = (mask: number) => (g & mask) !== 0 && (g & mask) !== mask
    if (mixed(0x55)) visit(i - 1, j, k)
    if (mixed(0xaa)) visit(i + 1, j, k)
    if (mixed(0x33)) visit(i, j - 1, k)
    if (mixed(0xcc)) visit(i, j + 1, k)
    if (mixed(0x0f)) visit(i, j, k - 1)
    if (mixed(0xf0)) visit(i, j, k + 1)
    if (config.length > 3_000_000) throw new KultureError("too_heavy", `Con cuadros de ${size} m saldrían más de tres millones de caras.`, { path: "size", hint: "Sube `size`." })
  }

  /** Dónde cruza la superficie la arista de rejilla que sale de (i, j, k) por el eje `a`: deja el punto en C y devuelve el triángulo, o −1. */
  const cross = (i: number, j: number, k: number, a: number): number => {
    const q = [i, j, k], L = lines[a], c = q[(a + 2) % 3] * L.nu + q[(a + 1) % 3], from = lo[a] + q[a] * h, to = from + h, was = inside(i, j, k)
    C[0] = lo[0] + i * h
    C[1] = lo[1] + j * h
    C[2] = lo[2] + k * h
    let best = -1, near = Infinity, s = 0
    for (let e = L.off[c]; e < L.off[c + 1]; e++) {
      const w = L.w[e]
      if (closed) {
        s += L.sign[e]
        // Entre los cruces del tramo, el que de verdad cambia de lado
        const d = w < from ? from - w : w > to ? w - to : 0, flips = Math.abs(s) > 0.5 !== was
        if (d < h * 0.01 && d + (flips ? 0 : h) < near) {
          near = d + (flips ? 0 : h)
          best = e
        }
      } else if (w >= from && w <= to && L.sign[e] > 0 === was && best < 0) best = e
    }
    if (best >= 0) {
      C[a] = Math.max(from, Math.min(to, L.w[best]))
      return L.tri[best]
    }
    const w0 = around(i, j, k), w1 = around(i + (a === 0 ? 1 : 0), j + (a === 1 ? 1 : 0), k + (a === 2 ? 1 : 0))
    C[a] = from + h * (closed || w0 === w1 ? 0.5 : Math.max(0.05, Math.min(0.95, (0.5 - w0) / (w1 - w0))))
    return -1
  }

  // Un vértice por celda y superficie
  const first = new Int32Array(config.length), P: number[] = [], M: number[] = [], kind: number[] = [], S = new Float64Array(9), V = new Float64Array(9), cosSharp = Math.cos((sharp * Math.PI) / 180)
  const hitP = new Float64Array(36), hitT = new Int32Array(12)
  for (let c = 0; c < config.length; c++) {
    const { count, of } = patches(config[c]), i = at[c * 3], j = at[c * 3 + 1], k = at[c * 3 + 2]
    first[c] = P.length / 3
    for (let e = 0; e < 12; e++) {
      if (of[e] < 0) continue
      const q = EDGE[e * 2]
      hitT[e] = cross(i + (q & 1), j + ((q >> 1) & 1), k + (q >> 2), e >> 2)
      hitP.set(C, e * 3)
    }
    for (let g = 0; g < count; g++) {
      let mx = 0, my = 0, mz = 0, num = 0, ax = 0, ay = 0, az = 0, least = 1
      for (let e = 0; e < 12; e++) {
        if (of[e] !== g) continue
        mx += hitP[e * 3]
        my += hitP[e * 3 + 1]
        mz += hitP[e * 3 + 2]
        num++
        const t = hitT[e] * 3
        if (t < 0) continue
        ax += N[t]
        ay += N[t + 1]
        az += N[t + 2]
        for (let d = 0; d < e; d++) if (of[d] === g && hitT[d] >= 0) least = Math.min(least, N[t] * N[hitT[d] * 3] + N[t + 1] * N[hitT[d] * 3 + 1] + N[t + 2] * N[hitT[d] * 3 + 2])
      }
      mx /= num
      my /= num
      mz /= num
      const l = hypot(ax, ay, az) || 1
      let rank = 1, x = mx, y = my, z = mz, nx2 = ax / l, ny2 = ay / l, nz2 = az / l
      if (least < cosSharp) {
        // Hay una arista viva dentro: el punto que mejor cumple todos los planos, sin moverse por donde no dicen nada
        S.fill(0)
        let b0 = 0, b1 = 0, b2 = 0
        for (let e = 0; e < 12; e++) {
          if (of[e] !== g || hitT[e] < 0) continue
          const t = hitT[e] * 3, a = N[t], b = N[t + 1], d = N[t + 2], r = a * (hitP[e * 3] - mx) + b * (hitP[e * 3 + 1] - my) + d * (hitP[e * 3 + 2] - mz)
          S[0] += a * a
          S[1] += a * b
          S[2] += a * d
          S[4] += b * b
          S[5] += b * d
          S[8] += d * d
          b0 += a * r
          b1 += b * r
          b2 += d * r
        }
        S[3] = S[1]
        S[6] = S[2]
        S[7] = S[5]
        eigen(S, V)
        const top = Math.max(S[0], S[4], S[8]), X0 = lo[0] + i * h, Y0 = lo[1] + j * h, Z0 = lo[2] + k * h
        const away = () => Math.max(X0 - x, x - X0 - h, Y0 - y, y - Y0 - h, Z0 - z, z - Z0 - h)
        // Los tres planos (una esquina) o, si esa esquina es de otra celda, los dos que más mandan (una arista)
        for (const cut of [0.08, 0]) {
          let low = 0
          for (let q = 1; q < 3; q++) if (S[q * 4] < S[low * 4]) low = q
          rank = 0
          x = mx
          y = my
          z = mz
          for (let q = 0; q < 3; q++) {
            const L = S[q * 4]
            if (L < top * 0.08 || (!cut && q === low)) {
              // Por aquí no manda ningún plano: es la dirección de la arista
              nx2 = V[q]
              ny2 = V[3 + q]
              nz2 = V[6 + q]
              continue
            }
            rank++
            const s = (V[q] * b0 + V[3 + q] * b1 + V[6 + q] * b2) / L
            x += V[q] * s
            y += V[3 + q] * s
            z += V[6 + q] * s
          }
          if (rank < 3 || away() <= h * 0.05) break
        }
        if (rank === 2 && away() > 0) {
          // Fuera de la celda: el trozo de esa arista que sí pasa por ella
          let t0 = -Infinity, t1 = Infinity
          for (const [p, d, from] of [[x, nx2, X0], [y, ny2, Y0], [z, nz2, Z0]]) {
            const a = (from - p) / d, b = (from + h - p) / d
            if (Math.abs(d) < 1e-12) {
              if (p < from || p > from + h) t0 = Infinity
              continue
            }
            t0 = Math.max(t0, Math.min(a, b))
            t1 = Math.min(t1, Math.max(a, b))
          }
          if (t0 < t1) {
            const m1 = (t1 - t0) * 0.1, t = Math.max(t0 + m1, Math.min(t1 - m1, 0))
            x += nx2 * t
            y += ny2 * t
            z += nz2 * t
          }
        }
        if (rank < 2 || away() > h * 0.75) {
          x = mx
          y = my
          z = mz
          rank = 1
          nx2 = ax / l
          ny2 = ay / l
          nz2 = az / l
        }
      }
      P.push(x, y, z)
      M.push(nx2, ny2, nz2)
      kind.push(rank)
    }
  }

  // Un cuadro por cada arista de rejilla que cambia de lado
  const FV: number[] = [], FO = [0], FR: number[] = [], FM: number[] = [], regions = [...m.regions]
  let filled = 0, fill = 0
  const vertexOf = (i: number, j: number, k: number, e: number): number => {
    const c = cells.get(cell(i, j, k))!
    return first[c] + patches(config[c]).of[e]
  }
  for (let c = 0; c < config.length; c++) {
    const i = at[c * 3], j = at[c * 3 + 1], k = at[c * 3 + 2], g = config[c], in0 = g & 1
    for (let a = 0; a < 3; a++) {
      if (in0 === ((g >> (1 << a)) & 1)) continue
      const q = a === 0 ? [vertexOf(i, j - 1, k - 1, 3), vertexOf(i, j, k - 1, 2), vertexOf(i, j, k, 0), vertexOf(i, j - 1, k, 1)]
        : a === 1 ? [vertexOf(i - 1, j, k - 1, 7), vertexOf(i - 1, j, k, 5), vertexOf(i, j, k, 4), vertexOf(i, j, k - 1, 6)]
        : [vertexOf(i - 1, j - 1, k, 11), vertexOf(i, j - 1, k, 10), vertexOf(i, j, k, 8), vertexOf(i - 1, j, k, 9)]
      if (!in0) q.reverse()
      const t = cross(i, j, k, a)
      FV.push(q[0], q[1], q[2], q[3])
      FO.push(FV.length)
      if (t < 0 && !closed) {
        if (!fill) fill = regions.includes("fill") ? regions.indexOf("fill") : regions.push("fill") - 1
        filled++
      }
      FR.push(t < 0 ? (closed ? 0 : fill) : m.FR[face[t]])
      FM.push(t < 0 ? 0 : m.FM[face[t]])
    }
  }
  if (!FR.length) return { mesh: PolyMesh.empty(), filled: 0 }
  const lines2 = featuresOf(m, sharp)
  const missing = snap(lines2.corners, P, kind, h)
  spread(P, FV, M, kind, opts.relax ?? 4, lines2.probe, h)
  const tri = trianglesOf(m, 180), probe = new Probe(tri.positions, tri.normals)
  land(probe, P, FV, FR, fill, kind, h)
  return { mesh: splitNonManifold(tips(crease(new PolyMesh(P, FO, FV, FR, FM, regions), probe), missing, h)).mesh, filled }
}

/** Las aristas vivas de la malla de partida y los puntos donde se juntan tres o tuercen. */
function featuresOf(m: PolyMesh, sharp: number): { probe: Probe | null; corners: Vec3[] } {
  const N = m.faceNormals(), cos = Math.cos((sharp * Math.PI) / 180), ends = new Map<number, number[]>(), pos: number[] = []
  for (const [key, faces] of m.edges()) {
    if (faces.length === 2 && N[faces[0] * 3] * N[faces[1] * 3] + N[faces[0] * 3 + 1] * N[faces[1] * 3 + 1] + N[faces[0] * 3 + 2] * N[faces[1] * 3 + 2] > cos) continue
    const [a, b] = m.edgeFromKey(key), p = m.vert(a), q = m.vert(b)
    pos.push(...p, ...q, ...q)
    for (const [v, w] of [[a, b], [b, a]]) {
      const l = ends.get(v)
      if (l) l.push(w)
      else ends.set(v, [w])
    }
  }
  const corners: Vec3[] = []
  for (const [v, l] of ends) {
    const p = m.vert(v), dir = l.map((w) => {
      const q = m.vert(w), d = hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]) || 1
      return [(q[0] - p[0]) / d, (q[1] - p[1]) / d, (q[2] - p[2]) / d]
    })
    if (l.length !== 2 || dir[0][0] * dir[1][0] + dir[0][1] * dir[1][1] + dir[0][2] * dir[1][2] > -cos) corners.push(p)
  }
  return { probe: pos.length ? new Probe(pos, new Float32Array(pos.length).fill(1)) : null, corners }
}

/** Cada esquina de verdad se queda con el vértice más cercano. Devuelve las que no tienen ninguno al lado. */
function snap(corners: Vec3[], P: number[], kind: number[], h: number): Vec3[] {
  const grid = new Map<string, number[]>(), key = (x: number, y: number, z: number) => `${Math.floor(x / h)},${Math.floor(y / h)},${Math.floor(z / h)}`
  for (let v = 0; v < kind.length; v++) {
    const k = key(P[v * 3], P[v * 3 + 1], P[v * 3 + 2]), l = grid.get(k)
    if (l) l.push(v)
    else grid.set(k, [v])
  }
  const pairs: [number, number, number][] = []
  corners.forEach((c, i) => {
    for (let x = -1; x < 2; x++) for (let y = -1; y < 2; y++) for (let z = -1; z < 2; z++)
      for (const v of grid.get(key(c[0] + x * h, c[1] + y * h, c[2] + z * h)) ?? []) {
        const d = hypot(P[v * 3] - c[0], P[v * 3 + 1] - c[1], P[v * 3 + 2] - c[2])
        if (d < h) pairs.push([d, i, v])
      }
  })
  const done = new Set<number>(), taken = new Set<number>()
  for (const [, i, v] of pairs.sort((a, b) => a[0] - b[0])) {
    if (done.has(i) || taken.has(v)) continue
    done.add(i)
    taken.add(v)
    for (let k = 0; k < 3; k++) P[v * 3 + k] = corners[i][k]
    kind[v] = 3
  }
  return corners.filter((_, i) => !done.has(i))
}

/** Las puntas que ninguna celda vio (caben enteras en una) salen de la cara que tienen debajo. */
function tips(m: PolyMesh, corners: Vec3[], h: number): PolyMesh {
  if (!corners.length || !m.nf) return m
  const tri = trianglesOf(m, 180), probe = new Probe(tri.positions, tri.normals), P = [...m.P], on = new Map<number, number>()
  for (const c of corners) {
    const hit = probe.nearest(c)!, f = tri.triFace[hit.tri]
    if (hit.t < h * 1e-6 || hit.t > h || on.has(f)) continue
    on.set(f, P.length / 3)
    P.push(...c)
  }
  if (!on.size) return m
  const FO = [0], FV: number[] = [], FR: number[] = [], FM: number[] = []
  for (let f = 0; f < m.nf; f++) {
    const v = m.face(f), tip = on.get(f)
    for (const t of tip === undefined ? [v] : v.map((a, i) => [a, v[(i + 1) % v.length], tip])) {
      FV.push(...t)
      FO.push(FV.length)
      FR.push(m.FR[f])
      FM.push(m.FM[f])
    }
  }
  return new PolyMesh(P, FO, FV, FR, FM, m.regions)
}

/** Reparte los vértices sin sacarlos de su sitio: los de superficie se mueven por ella; los de una arista, a lo largo. */
function spread(P: number[], FV: number[], M: number[], kind: number[], rounds: number, edges: Probe | null, h: number): void {
  const nv = kind.length, sum = new Float64Array(nv * 3), count = new Uint16Array(nv)
  // Vecinos de arista: por un lado del cuadro o, si la arista lo cruza, por su diagonal
  const chain = new Map<number, Set<number>>(), link = (a: number, b: number) => {
    for (const [v, w] of [[a, b], [b, a]]) {
      if (kind[v] !== 2) continue
      const s = chain.get(v)
      if (s) s.add(w)
      else chain.set(v, new Set([w]))
    }
  }
  for (let q = 0; q < FV.length; q += 4) {
    const v = [FV[q], FV[q + 1], FV[q + 2], FV[q + 3]], on = v.map((i) => kind[i] > 1)
    for (let i = 0; i < 4; i++) if (on[i] && on[(i + 1) % 4]) link(v[i], v[(i + 1) % 4])
    for (let i = 0; i < 2; i++) if (on[i] && on[i + 2] && !on[i + 1] && !on[(i + 3) % 4]) link(v[i], v[i + 2])
  }
  const toEdge = (v: number) => {
    const hit = edges?.nearest([P[v * 3], P[v * 3 + 1], P[v * 3 + 2]])
    if (hit && hit.t < h * 0.5) for (let k = 0; k < 3; k++) P[v * 3 + k] = hit.point[k]
  }
  for (const v of chain.keys()) toEdge(v)
  for (let r = 0; r < rounds; r++) {
    sum.fill(0)
    count.fill(0)
    for (let c = 0; c < FV.length; c++) {
      const a = FV[c], b = FV[c - (c % 4) + ((c + 1) % 4)]
      for (const [v, w] of [[a, b], [b, a]]) {
        for (let k = 0; k < 3; k++) sum[v * 3 + k] += P[w * 3 + k]
        count[v]++
      }
    }
    for (let v = 0; v < nv; v++) {
      const o = v * 3
      if (kind[v] === 1 && count[v]) {
        const dx = sum[o] / count[v] - P[o], dy = sum[o + 1] / count[v] - P[o + 1], dz = sum[o + 2] / count[v] - P[o + 2], s = dx * M[o] + dy * M[o + 1] + dz * M[o + 2]
        P[o] += (dx - M[o] * s) * 0.5
        P[o + 1] += (dy - M[o + 1] * s) * 0.5
        P[o + 2] += (dz - M[o + 2] * s) * 0.5
      } else if (kind[v] === 2 && chain.get(v)?.size === 2) {
        const [a, b] = chain.get(v)!
        let s = 0
        for (let k = 0; k < 3; k++) s += ((P[a * 3 + k] + P[b * 3 + k]) / 2 - P[o + k]) * M[o + k]
        for (let k = 0; k < 3; k++) P[o + k] += M[o + k] * s * 0.5
        toEdge(v)
      }
    }
  }
}

/** Lleva los vértices de superficie a la superficie de verdad (los de un hueco tapado se quedan donde están). */
function land(probe: Probe, P: number[], FV: number[], FR: number[], fill: number, kind: number[], h: number): void {
  const loose = new Uint8Array(kind.length)
  if (fill) for (let f = 0; f < FR.length; f++) if (FR[f] === fill) for (let k = 0; k < 4; k++) loose[FV[f * 4 + k]] = 1
  for (let v = 0; v < kind.length; v++) {
    if (kind[v] > 1 || loose[v]) continue
    const hit = probe.nearest([P[v * 3], P[v * 3 + 1], P[v * 3 + 2]])
    if (!hit || hit.t > h) continue
    P[v * 3] = hit.point[0]
    P[v * 3 + 1] = hit.point[1]
    P[v * 3 + 2] = hit.point[2]
  }
}

/** Un cuadro que una arista viva cruza en diagonal se parte por ella: si no, el canto saldría mellado. */
function crease(m: PolyMesh, probe: Probe): PolyMesh {
  const FO = [0], FV: number[] = [], FR: number[] = [], FM: number[] = [], P = m.P, p = (v: number) => [P[v * 3], P[v * 3 + 1], P[v * 3 + 2]] as Vec3
  const normal = (a: Vec3, b: Vec3, c: Vec3): Vec3 => {
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]], n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]], l = Math.hypot(...n) || 1
    return [n[0] / l, n[1] / l, n[2] / l]
  }
  for (let f = 0; f < m.nf; f++) {
    const v = m.face(f), q = v.map(p), a = normal(q[0], q[1], q[2]), b = normal(q[0], q[2], q[3]), c = normal(q[1], q[2], q[3]), d = normal(q[1], q[3], q[0])
    const flat = Math.min(a[0] * b[0] + a[1] * b[1] + a[2] * b[2], c[0] * d[0] + c[1] * d[1] + c[2] * d[2])
    let parts = [v]
    if (flat < 0.94) {
      // Por el centro de cada triángulo, no por la diagonal: junto a una esquina las dos diagonales tocan la superficie
      const off = (i: number, j: number, k: number) => probe.nearest([(q[i][0] + q[j][0] + q[k][0]) / 3, (q[i][1] + q[j][1] + q[k][1]) / 3, (q[i][2] + q[j][2] + q[k][2]) / 3])!.t
      parts = Math.max(off(0, 1, 2), off(0, 2, 3)) <= Math.max(off(1, 2, 3), off(1, 3, 0)) ? [[v[0], v[1], v[2]], [v[0], v[2], v[3]]] : [[v[1], v[2], v[3]], [v[1], v[3], v[0]]]
    }
    for (const t of parts) {
      FV.push(...t)
      FO.push(FV.length)
      FR.push(m.FR[f])
      FM.push(m.FM[f])
    }
  }
  return new PolyMesh(P, FO, FV, FR, FM, m.regions)
}
