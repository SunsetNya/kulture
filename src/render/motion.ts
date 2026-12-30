// Lo que se mueve con el obturador abierto. Cada camino lleva su instante, de 0 (se abre) a 1 (se cierra), y ve la escena
// tal como está en él: el rastro sale solo al sumar caminos. Aquí está lo del camino caliente (el reloj, las posturas y el
// recorrido del árbol); de dónde sale cada cosa, en shutter.ts. Una escena quieta no pasa por aquí.
//
// Lo que se mueve entero es una copia con otra matriz en cada instante. Entre dos momentos el sitio va en línea recta y el
// giro gira (postura = sitio · giro · estirón, y los tres se mezclan por separado): una rueda a media vuelta por foto no se
// encoge. Lo que se deforma guarda sus triángulos en varios momentos y va recto de uno a otro.

import { LIGHT_STRIDE } from "./lights.ts"
import { type BVH, type Motion, type PackedObject, type PackedScene, CAMERA_STRIDE, COPY_STRIDE, HIT, POSE_STRIDE } from "./types.ts"

let T = 0.5
/** El instante del camino que se va a seguir. */
export const setShutter = (t: number): void => void (T = t)

// Las posturas en el instante T, con la forma de Copies.m (mundo → forma y forma → mundo). Se calculan al tocarlas
type Frame = Pick<PackedObject, "worldToTex" | "normalToTex" | "gradToWorld">
let owner: Motion | null = null, now = new Float64Array(0), when = new Float64Array(0), frames: (Frame | undefined)[] = [], framed = new Float64Array(0)
function adopt(M: Motion): void {
  const n = M.poses.length / (POSE_STRIDE * M.keys)
  owner = M
  now = new Float64Array(n * COPY_STRIDE)
  when = new Float64Array(n).fill(NaN)
  framed = new Float64Array(n).fill(NaN)
  frames = new Array(n).fill(undefined)
}

/** Las matrices de todas las posturas; la `p`, puesta al instante de ahora. */
export function poseNow(M: Motion, p: number): Float64Array {
  if (owner !== M) adopt(M)
  if (when[p] !== T) {
    when[p] = T
    turn(M, p, now, p * COPY_STRIDE)
  }
  return now
}

function turn(M: Motion, p: number, out: Float64Array, e: number): void {
  const P = M.poses, x = T * (M.keys - 1), k = x < M.keys - 2 ? Math.floor(x) : M.keys - 2, s = x - k
  const a = (p * M.keys + k) * POSE_STRIDE, b = a + POSE_STRIDE
  // El giro: el del momento anterior y, detrás, la parte que toca del que lleva al siguiente
  const h = s * P[a + 3], sn = Math.sin(h), cs = Math.cos(h)
  const ax = P[a + 4], ay = P[a + 5], az = P[a + 6], aw = P[a + 7], bx = P[a + 8] * sn, by = P[a + 9] * sn, bz = P[a + 10] * sn
  const qx = aw * bx + ax * cs + ay * bz - az * by, qy = aw * by - ax * bz + ay * cs + az * bx, qz = aw * bz + ax * by - ay * bx + az * cs, qw = aw * cs - ax * bx - ay * by - az * bz
  const r00 = 1 - 2 * (qy * qy + qz * qz), r01 = 2 * (qx * qy - qz * qw), r02 = 2 * (qx * qz + qy * qw)
  const r10 = 2 * (qx * qy + qz * qw), r11 = 1 - 2 * (qx * qx + qz * qz), r12 = 2 * (qy * qz - qx * qw)
  const r20 = 2 * (qx * qz - qy * qw), r21 = 2 * (qy * qz + qx * qw), r22 = 1 - 2 * (qx * qx + qy * qy)
  const cx = P[a] + s * (P[b] - P[a]), cy = P[a + 1] + s * (P[b + 1] - P[a + 1]), cz = P[a + 2] + s * (P[b + 2] - P[a + 2])
  // El estirón, triangular: t22, t00, t01, t02, t11, t12
  const t22 = P[a + 11] + s * (P[b + 11] - P[a + 11]), t00 = P[a + 12] + s * (P[b + 12] - P[a + 12]), t01 = P[a + 13] + s * (P[b + 13] - P[a + 13])
  const t02 = P[a + 14] + s * (P[b + 14] - P[a + 14]), t11 = P[a + 15] + s * (P[b + 15] - P[a + 15]), t12 = P[a + 16] + s * (P[b + 16] - P[a + 16])
  const i00 = 1 / t00, i11 = 1 / t11, i22 = 1 / t22, i01 = -t01 * i00 * i11, i12 = -t12 * i11 * i22, i02 = (t01 * t12 - t02 * t11) * i00 * i11 * i22
  // Del mundo a la forma: deshacer el estirón de lo ya girado hacia atrás
  const m00 = i00 * r00 + i01 * r01 + i02 * r02, m01 = i00 * r10 + i01 * r11 + i02 * r12, m02 = i00 * r20 + i01 * r21 + i02 * r22
  const m10 = i11 * r01 + i12 * r02, m11 = i11 * r11 + i12 * r12, m12 = i11 * r21 + i12 * r22
  const m20 = i22 * r02, m21 = i22 * r12, m22 = i22 * r22
  out[e] = m00
  out[e + 1] = m01
  out[e + 2] = m02
  out[e + 3] = -(m00 * cx + m01 * cy + m02 * cz)
  out[e + 4] = m10
  out[e + 5] = m11
  out[e + 6] = m12
  out[e + 7] = -(m10 * cx + m11 * cy + m12 * cz)
  out[e + 8] = m20
  out[e + 9] = m21
  out[e + 10] = m22
  out[e + 11] = -(m20 * cx + m21 * cy + m22 * cz)
  out[e + 12] = r00 * t00
  out[e + 13] = r00 * t01 + r01 * t11
  out[e + 14] = r00 * t02 + r01 * t12 + r02 * t22
  out[e + 15] = cx
  out[e + 16] = r10 * t00
  out[e + 17] = r10 * t01 + r11 * t11
  out[e + 18] = r10 * t02 + r11 * t12 + r12 * t22
  out[e + 19] = cy
  out[e + 20] = r20 * t00
  out[e + 21] = r20 * t01 + r21 * t11
  out[e + 22] = r20 * t02 + r21 * t12 + r22 * t22
  out[e + 23] = cz
}

/** Las matrices de textura de un objeto que se mueve, en el instante de ahora: su dibujo va con él. */
export function frameNow(M: Motion, p: number, o: PackedObject): Frame {
  const m = poseNow(M, p)
  let f = frames[p]
  if (!f) f = frames[p] = { worldToTex: new Array(16).fill(0.5), normalToTex: new Array(16).fill(0.5), gradToWorld: new Array(16).fill(0.5) }
  if (framed[p] !== T) {
    framed[p] = T
    const e = p * COPY_STRIDE, W = f.worldToTex, N = f.normalToTex, G = f.gradToWorld, t = o.prep.toTex
    for (let c = 0; c < 4; c++) for (let r = 0; r < 3; r++) W[c * 4 + r] = t[r] * m[e + c] + t[4 + r] * m[e + 4 + c] + t[8 + r] * m[e + 8 + c] + (c === 3 ? t[12 + r] : 0)
    for (let c = 0; c < 3; c++) for (let r = 0; r < 3; r++) G[c * 4 + r] = W[r * 4 + c]
    // Para normales, los cofactores (el tamaño se quita después) y el signo de la matriz
    const s = W[0] * (W[5] * W[10] - W[6] * W[9]) - W[4] * (W[1] * W[10] - W[2] * W[9]) + W[8] * (W[1] * W[6] - W[2] * W[5]) < 0 ? -1 : 1
    for (let c = 0; c < 3; c++) {
      const a = ((c + 1) % 3) * 4, b = ((c + 2) % 3) * 4
      N[c * 4] = s * (W[a + 1] * W[b + 2] - W[a + 2] * W[b + 1])
      N[c * 4 + 1] = s * (W[a + 2] * W[b] - W[a] * W[b + 2])
      N[c * 4 + 2] = s * (W[a] * W[b + 1] - W[a + 1] * W[b])
    }
  }
  return f
}

const ends = new Float64Array(6)
/** Una normal guardada en 32 bits (octEncode en src/gpu/encode.ts). */
function octDecode(w: number, out: Float64Array, at: number): void {
  let x = ((w << 16) >> 16) / 32767, y = (w >> 16) / 32767
  const z = 1 - Math.abs(x) - Math.abs(y), t = z < 0 ? -z : 0
  x += x >= 0 ? -t : t
  y += y >= 0 ? -t : t
  const l = 1 / (Math.sqrt(x * x + y * y + z * z) || 1)
  out[at] = x * l
  out[at + 1] = y * l
  out[at + 2] = z * l
}
/** Un triángulo que se deforma, ahora: en `out`, su primera esquina, sus dos aristas y (sin longitud 1) las normales de sus esquinas. */
export function bentFace(M: Motion, leaf: number, src: number, out: Float64Array): void {
  const x = T * (M.frames - 1), k = x < M.frames - 2 ? Math.floor(x) : M.frames - 2, s = x - k, size = (M.tri.length / M.frames) | 0
  if (M.card) {
    // Tal como los lee la tarjeta: cuatro números por esquina, y las normales en 32 bits
    const p = k * size + (leaf - M.from) * 12, q = (k * size) / 4 + (leaf - M.from) * 3
    for (let c = 0; c < 3; c++) {
      octDecode(M.card[q + c], ends, 0)
      octDecode(M.card[q + size / 4 + c], ends, 3)
      for (let i = 0; i < 3; i++) {
        const u = p + c * 4 + i
        out[c * 3 + i] = M.tri[u] + s * (M.tri[u + size] - M.tri[u])
        out[9 + c * 3 + i] = ends[i] + s * (ends[3 + i] - ends[i])
      }
    }
  } else {
    const a = k * size + (leaf - M.from) * 9, n = k * size + (src - M.from) * 9
    for (let i = 0; i < 9; i++) {
      out[i] = M.tri[a + i] + s * (M.tri[a + size + i] - M.tri[a + i])
      out[9 + i] = M.normals[n + i] + s * (M.normals[n + size + i] - M.normals[n + i])
    }
  }
  for (let i = 9; i < 18; i += 3) {
    const l = 1 / (Math.sqrt(out[i] * out[i] + out[i + 1] * out[i + 1] + out[i + 2] * out[i + 2]) || 1)
    out[i] *= l
    out[i + 1] *= l
    out[i + 2] *= l
  }
}

/** Pone el reloj en `t` y, en la escena de este hilo, la cámara y las luces donde están en ese instante. */
export function openAt(scene: PackedScene, t: number): void {
  const M = scene.motion!, x = t * (M.keys - 1), k = x < M.keys - 2 ? Math.floor(x) : M.keys - 2, s = x - k
  T = t
  if (M.camera) {
    const C = M.camera, a = k * CAMERA_STRIDE, cam = scene.camera
    mix(C, a, s, cam.eye, 0)
    mix(C, a + 4, s, cam.right, 1)
    mix(C, a + 8, s, cam.up, 1)
    mix(C, a + 12, s, cam.forward, 1)
    cam.tanX = C[a + 3] + s * (C[a + CAMERA_STRIDE + 3] - C[a + 3])
    cam.tanY = C[a + 7] + s * (C[a + CAMERA_STRIDE + 7] - C[a + 7])
  }
  for (let i = 0; i < M.lit.length; i++) {
    const a = (i * M.keys + k) * LIGHT_STRIDE, o = M.lit[i] * LIGHT_STRIDE, L = scene.lights, K = M.lights
    for (let c = 1; c < LIGHT_STRIDE - 1; c++) L[o + c] = K[a + c] + s * (K[a + LIGHT_STRIDE + c] - K[a + c])
    for (let c = 4; c < 13; c += 3) {
      const l = 1 / (Math.sqrt(L[o + c] * L[o + c] + L[o + c + 1] * L[o + c + 1] + L[o + c + 2] * L[o + c + 2]) || 1)
      L[o + c] *= l
      L[o + c + 1] *= l
      L[o + c + 2] *= l
    }
  }
}
function mix(C: Float64Array, a: number, s: number, out: number[], unit: number): void {
  const b = a + CAMERA_STRIDE
  out[0] = C[a] + s * (C[b] - C[a])
  out[1] = C[a + 1] + s * (C[b + 1] - C[a + 1])
  out[2] = C[a + 2] + s * (C[b + 2] - C[a + 2])
  if (!unit) return
  const l = 1 / Math.sqrt(out[0] * out[0] + out[1] * out[1] + out[2] * out[2])
  out[0] *= l
  out[1] *= l
  out[2] *= l
}

const STACK = new Int32Array(256)
/**
 * El recorrido del árbol con cosas en movimiento (los de una escena quieta están en bvh.ts): cada caja va de la de abrir a
 * la de cerrar. Con `any` basta con que algo tape: sale a la primera y no escribe en `hit`.
 */
/** Lo que un rayo no ve: se pregunta por cada triángulo que se acepta (o por cada copia, con −1 en el triángulo). null, que lo ve todo. */
export type Sieve = (tri: number, copy: number) => boolean
export const sieve: { now: Sieve | null } = { now: null }
export function crossMoving(bvh: BVH, root: number, base: number, ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, tMin: number, tMax: number, hit: Float64Array, any: boolean): boolean {
  const nf = bvh.nodesF, ni = bvh.nodesI, M = bvh.motion!, C = M.close, time = T
  const zx = dx > -1e-300 && dx < 1e-300, zy = dy > -1e-300 && dy < 1e-300, zz = dz > -1e-300 && dz < 1e-300
  const ix = zx ? 0 : 1 / dx, iy = zy ? 0 : 1 / dy, iz = zz ? 0 : 1 / dz
  let best = tMax, found = false, sp = base
  STACK[sp++] = root
  while (sp > base) {
    const n = STACK[--sp], o = n * 8, c = n * 6
    const x0 = nf[o] + time * (C[c] - nf[o]), y0 = nf[o + 1] + time * (C[c + 1] - nf[o + 1]), z0 = nf[o + 2] + time * (C[c + 2] - nf[o + 2])
    const x1 = nf[o + 3] + time * (C[c + 3] - nf[o + 3]), y1 = nf[o + 4] + time * (C[c + 4] - nf[o + 4]), z1 = nf[o + 5] + time * (C[c + 5] - nf[o + 5])
    let lo = -Infinity, hi = Infinity, t0: number, t1: number, a: number, b: number
    if (zx) {
      if (ox < x0 || ox > x1) continue
    } else {
      t0 = (x0 - ox) * ix
      t1 = (x1 - ox) * ix
      lo = t0 < t1 ? t0 : t1
      hi = t0 < t1 ? t1 : t0
    }
    if (zy) {
      if (oy < y0 || oy > y1) continue
    } else {
      t0 = (y0 - oy) * iy
      t1 = (y1 - oy) * iy
      a = t0 < t1 ? t0 : t1
      b = t0 < t1 ? t1 : t0
      if (a > lo) lo = a
      if (b < hi) hi = b
    }
    if (zz) {
      if (oz < z0 || oz > z1) continue
    } else {
      t0 = (z0 - oz) * iz
      t1 = (z1 - oz) * iz
      a = t0 < t1 ? t0 : t1
      b = t0 < t1 ? t1 : t0
      if (a > lo) lo = a
      if (b < hi) hi = b
    }
    if (!(lo <= hi) || hi < tMin || lo >= best) continue
    const cnt = ni[o + 7]
    if (cnt > 0) {
      const first = ni[o + 6], bent = first >= M.from
      // Lo que se deforma está entre dos momentos; lo demás, donde siempre (s = 0)
      const x = time * (M.frames - 1), k = x < M.frames - 2 ? Math.floor(x) : M.frames - 2, s = bent ? x - k : 0, size = bent ? (M.tri.length / M.frames) | 0 : 0, wide = bent && M.card ? 12 : 9, f1 = wide === 12 ? 4 : 3, f2 = f1 * 2
      const A = bent ? M.tri : bvh.tri, shift = bent ? k * size - M.from * wide : 0
      for (let i = first, e = first + cnt; i < e; i++) {
        const p = i * wide + shift, q = p + size
        const e1x = A[p + f1] + s * (A[q + f1] - A[p + f1]), e1y = A[p + f1 + 1] + s * (A[q + f1 + 1] - A[p + f1 + 1]), e1z = A[p + f1 + 2] + s * (A[q + f1 + 2] - A[p + f1 + 2])
        const e2x = A[p + f2] + s * (A[q + f2] - A[p + f2]), e2y = A[p + f2 + 1] + s * (A[q + f2 + 1] - A[p + f2 + 1]), e2z = A[p + f2 + 2] + s * (A[q + f2 + 2] - A[p + f2 + 2])
        const px = dy * e2z - dz * e2y, py = dz * e2x - dx * e2z, pz = dx * e2y - dy * e2x
        const det = e1x * px + e1y * py + e1z * pz
        if (det > -1e-300 && det < 1e-300) continue
        const inv = 1 / det
        const tx = ox - (A[p] + s * (A[q] - A[p])), ty = oy - (A[p + 1] + s * (A[q + 1] - A[p + 1])), tz = oz - (A[p + 2] + s * (A[q + 2] - A[p + 2]))
        const u = (tx * px + ty * py + tz * pz) * inv
        if (!(u >= -1e-6 && u <= 1 + 1e-6)) continue
        const qx = ty * e1z - tz * e1y, qy = tz * e1x - tx * e1z, qz = tx * e1y - ty * e1x
        const v = (dx * qx + dy * qy + dz * qz) * inv
        if (!(v >= -1e-6 && u + v <= 1 + 1e-6)) continue
        const t = (e2x * qx + e2y * qy + e2z * qz) * inv
        if (t > tMin && t < best && !sieve.now?.(i, -1)) {
          if (any) return true
          best = t
          found = true
          hit[HIT.T] = t
          hit[HIT.U] = u
          hit[HIT.V] = v
          hit[HIT.TRI] = i
          hit[HIT.COPY] = -1
        }
      }
    } else if (cnt < 0) {
      const own = sieve.now
      if (own?.(-1, ni[o + 6])) continue
      sieve.now = null
      const g = ni[o + 6], p = M.poseOf[g], m = p < 0 ? bvh.copies!.m : poseNow(M, p), e = (p < 0 ? g : p) * COPY_STRIDE
      const got = crossMoving(
        bvh, bvh.copies!.at[g * 3], sp,
        m[e] * ox + m[e + 1] * oy + m[e + 2] * oz + m[e + 3], m[e + 4] * ox + m[e + 5] * oy + m[e + 6] * oz + m[e + 7], m[e + 8] * ox + m[e + 9] * oy + m[e + 10] * oz + m[e + 11],
        m[e] * dx + m[e + 1] * dy + m[e + 2] * dz, m[e + 4] * dx + m[e + 5] * dy + m[e + 6] * dz, m[e + 8] * dx + m[e + 9] * dy + m[e + 10] * dz,
        tMin, best, hit, any,
      )
      sieve.now = own
      if (got) {
        if (any) return true
        best = hit[HIT.T]
        hit[HIT.COPY] = g
        found = true
      }
    } else if (ni[o + 6] > 0 && sp < 254) {
      // Primero el hijo del lado por el que entra el rayo en el eje más largo de la caja
      const l = ni[o + 6], sx = x1 - x0, sy = y1 - y0, sz = z1 - z0
      const neg = sx > sy ? (sx > sz ? dx < 0 : dz < 0) : sy > sz ? dy < 0 : dz < 0
      STACK[sp++] = neg ? l : l + 1
      STACK[sp++] = neg ? l + 1 : l
    }
  }
  return found
}
