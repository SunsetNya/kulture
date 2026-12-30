// Lo que se deforma en un vídeo, de los huesos a la forma en que lo lee la tarjeta en una sola pasada, sin listas intermedias: con un
// personaje de cuatro millones de triángulos, hacerlas y recorrerlas era casi todo lo que costaba preparar un fotograma.
import { type Mat4, m4, v3 } from "../math/vec.ts"
import { type TriBuffers, trianglesOf } from "../mesh/mesh.ts"
import type { Tree } from "./bvh.ts"
import { type Obj, flexed, isMorphed, neutralMesh, restTriangles, restMesh, tiltOf } from "../core/doc.ts"
import { NO_BONE, type Slopes, readTilt } from "../rig/slopes.ts"

type Prep = { nu: number; pos: Float32Array; nor: Float32Array; idx: Uint16Array; w: Float32Array; corner: Uint32Array; nt: number; slopes: Slopes | null }
const preps = new WeakMap<TriBuffers, { w: Float32Array | null; idx: Uint16Array | null; tree: Tree; prep: Prep }[]>()
export const skinOf = (o: Obj) => (o.skin && o.skin.n === restMesh(o).nv ? flexed(o)! : null)

/** Los triángulos sin gesto de una malla que lo lleva, si son los mismos con los vértices en otro sitio. Dicen cuántos hay y de qué vértice sale cada esquina sin tener que hacer los otros. */
export function plainTriangles(o: Obj): TriBuffers {
  const mesh = neutralMesh(o)
  return restMesh(o).FV === mesh.FV ? trianglesOf(mesh, o.smooth) : restTriangles(o)
}

/**
 * De qué triángulos sale su árbol. Los de reposo valen para cualquier postura, y los de sin gesto, para un gesto pequeño: así una cara no lo rehace
 * nunca. Pero una forma clave también puede ser otra cosa (una salpicadura que nace de un punto): repartida como estaba en el punto, los rayos
 * tardarían el doble.
 */
export function treeTriangles(o: Obj): TriBuffers {
  if (!isMorphed(o) || restMesh(o).FV !== neutralMesh(o).FV) return restTriangles(o)
  const { P } = restMesh(o), base = neutralMesh(o), B = base.P, b = base.bbox(), most = 0.08 * v3.len(v3.sub(b.max, b.min))
  for (let i = 0; i < P.length; i += 3) if (Math.abs(P[i] - B[i]) > most || Math.abs(P[i + 1] - B[i + 1]) > most || Math.abs(P[i + 2] - B[i + 2]) > most) return restTriangles(o)
  return trianglesOf(base, o.smooth)
}

function prepOf(o: Obj, rest: TriBuffers, tree: Tree, sk: Obj["skin"] | null, plain = rest): Prep {
  // Los dos ojos son la misma malla, cada uno con su hueso
  const known = preps.get(rest) ?? [], hit = known.find((h) => h.w === (sk?.w ?? null) && h.idx === (sk?.idx ?? null) && h.tree === tree)
  if (hit) return hit.prep
  const keep = (prep: Prep): Prep => {
    preps.set(rest, [...known.slice(-7), { w: sk?.w ?? null, idx: sk?.idx ?? null, tree, prep }])
    return prep
  }
  const { corner: C, vert, P: pos, N: nor } = rest, nu = vert.length
  // Con un gesto son las mismas esquinas que sin él, en otro sitio
  if (plain !== rest && plain.corner === C) return keep({ ...prepOf(o, plain, tree, sk), pos, nor })
  const idx = new Uint16Array(nu * 4), w = new Float32Array(nu * 4)
  for (let u = 0; u < nu; u++) {
    const v = vert[u] * 4
    let n = 0
    if (sk) for (let j = 0; j < 4; j++) if (sk.w[v + j] > 0) (idx[u * 4 + n] = sk.idx[v + j]), (w[u * 4 + n++] = sk.w[v + j])
    if (!n) (idx[u * 4] = 65535), (w[u * 4] = 1)
  }
  const nt = C.length / 3, corner = new Uint32Array(C.length)
  for (let i = 0; i < nt; i++) {
    const t = tree.order[i] * 3
    corner[i * 3] = C[t]
    corner[i * 3 + 1] = C[t + 1]
    corner[i * 3 + 2] = C[t + 2]
  }
  return keep({ nu, pos, nor, idx, w, corner, nt, slopes: sk ? tiltOf(o, rest) : null })
}

let mats = new Float64Array(0), wp = new Float32Array(0), wn = new Uint32Array(0)
/** Una matriz por hueso, ya con el vínculo y el sitio de la malla (W · B⁻¹ · M · B). La última, sin hueso. */
export function boneMats(o: Obj, W: Mat4): number {
  const sk = skinOf(o), nb = sk?.mats ? sk.mats.length / 16 : 0, B = sk?.bind as Mat4 | undefined, WB = nb ? m4.mul(W, m4.invert(B!)) : W
  if (mats.length < (nb + 1) * 12) mats = new Float64Array((nb + 1) * 12)
  for (let b = 0; b <= nb; b++) {
    const X = b === nb ? W : m4.mul(m4.mul(WB, sk!.mats!.subarray(b * 16, b * 16 + 16) as unknown as Mat4), B!)
    for (let c = 0; c < 4; c++) for (let r = 0; r < 3; r++) mats[b * 12 + c * 3 + r] = X[c * 4 + r]
  }
  return nb
}
const T = new Float64Array(9)

/** Coloca los triángulos de una malla en un instante: 12 números por triángulo y sus tres normales, en orden de hoja. */
export function pose(o: Obj, W: Mat4, tree: Tree, tris: Float32Array, norms: Uint32Array, at: number): void {
  const sk = skinOf(o), q = prepOf(o, restTriangles(o), tree, sk, plainTriangles(o)), nb = boneMats(o, W), { nu, pos, nor, idx, w, corner, slopes } = q, A = mats, still = !nb, flip = m4.det3(W) < 0 ? 1 : 0, out = flip ? -1 : 1
  if (wp.length < nu * 3) (wp = new Float32Array(nu * 3)), (wn = new Uint32Array(nu))
  const P = wp, Q = wn
  for (let u = 0; u < nu; u++) {
    const i = u * 4, a = still ? 65535 : idx[i]
    let e = (a === 65535 ? nb : a) * 12, k = still ? 1 : w[i]
    let m0 = A[e] * k, m1 = A[e + 1] * k, m2 = A[e + 2] * k, m3 = A[e + 3] * k, m4_ = A[e + 4] * k, m5 = A[e + 5] * k, m6 = A[e + 6] * k, m7 = A[e + 7] * k, m8 = A[e + 8] * k, m9 = A[e + 9] * k, m10 = A[e + 10] * k, m11 = A[e + 11] * k
    if (!still) for (let j = i + 1; j < i + 4; j++) {
      k = w[j]
      if (k === 0) break
      e = idx[j] * 12
      m0 += A[e] * k; m1 += A[e + 1] * k; m2 += A[e + 2] * k; m3 += A[e + 3] * k; m4_ += A[e + 4] * k; m5 += A[e + 5] * k
      m6 += A[e + 6] * k; m7 += A[e + 7] * k; m8 += A[e + 8] * k; m9 += A[e + 9] * k; m10 += A[e + 10] * k; m11 += A[e + 11] * k
    }
    const s = u * 3, x = pos[s], y = pos[s + 1], z = pos[s + 2], nx = nor[s], ny = nor[s + 1], nz = nor[s + 2]
    P[s] = m0 * x + m3 * y + m6 * z + m9
    P[s + 1] = m1 * x + m4_ * y + m7 * z + m10
    P[s + 2] = m2 * x + m5 * y + m8 * z + m11
    // La normal es la que corta a dos pasos por la superficie, llevados a donde van a parar (rig/slopes.ts)
    const f = nz > -0.99999 ? 1 / (1 + nz) : 0, ex = f ? 1 - nx * nx * f : 0, ey = f ? -nx * ny * f : -1, ez = f ? -nx : 0, fx = ny * ez - nz * ey, fy = nz * ex - nx * ez, fz = nx * ey - ny * ex
    let ux = m0 * ex + m3 * ey + m6 * ez, uy = m1 * ex + m4_ * ey + m7 * ez, uz = m2 * ex + m5 * ey + m8 * ez, vx = m0 * fx + m3 * fy + m6 * fz, vy = m1 * fx + m4_ * fy + m7 * fz, vz = m2 * fx + m5 * fy + m8 * fz
    const r = still || !slopes ? -1 : slopes.at[u]
    if (r >= 0) {
      const { bone } = slopes!, a0 = bone[r * 4] * 12
      readTilt(slopes!.tilt, r, T)
      for (let j = 1; j < 4 && bone[r * 4 + j] !== NO_BONE; j++) {
        const b = bone[r * 4 + j] * 12, h = j * 3 - 3, g1 = T[h] * ex + T[h + 1] * ey + T[h + 2] * ez, g2 = T[h] * fx + T[h + 1] * fy + T[h + 2] * fz
        const dx = (A[b] - A[a0]) * x + (A[b + 3] - A[a0 + 3]) * y + (A[b + 6] - A[a0 + 6]) * z + A[b + 9] - A[a0 + 9]
        const dy = (A[b + 1] - A[a0 + 1]) * x + (A[b + 4] - A[a0 + 4]) * y + (A[b + 7] - A[a0 + 7]) * z + A[b + 10] - A[a0 + 10]
        const dz = (A[b + 2] - A[a0 + 2]) * x + (A[b + 5] - A[a0 + 5]) * y + (A[b + 8] - A[a0 + 8]) * z + A[b + 11] - A[a0 + 11]
        ux += dx * g1; uy += dy * g1; uz += dz * g1
        vx += dx * g2; vy += dy * g2; vz += dz * g2
      }
    }
    let ax = (uy * vz - uz * vy) * out, ay = (uz * vx - ux * vz) * out, az = (ux * vy - uy * vx) * out
    const l = 1 / (Math.abs(ax) + Math.abs(ay) + Math.abs(az) || 1)
    ax *= l
    ay *= l
    if (az < 0) {
      const t = ax
      ax = (1 - Math.abs(ay)) * (t < 0 ? -1 : 1)
      ay = (1 - Math.abs(t)) * (ay < 0 ? -1 : 1)
    }
    Q[u] = (Math.round(ax * 32767) & 0xffff) | ((Math.round(ay * 32767) & 0xffff) << 16)
  }
  for (let t = 0, c = 0, d = at * 12, f = at * 3; t < q.nt; t++, c += 3, d += 12, f += 3) {
    const a = corner[c], b = corner[c + 1 + flip], g = corner[c + 2 - flip], i = a * 3, j = b * 3, h = g * 3, x = P[i], y = P[i + 1], z = P[i + 2]
    tris[d] = x
    tris[d + 1] = y
    tris[d + 2] = z
    tris[d + 4] = P[j] - x
    tris[d + 5] = P[j + 1] - y
    tris[d + 6] = P[j + 2] - z
    tris[d + 8] = P[h] - x
    tris[d + 9] = P[h + 1] - y
    tris[d + 10] = P[h + 2] - z
    norms[f] = Q[a]
    norms[f + 1] = Q[b]
    norms[f + 2] = Q[g]
  }
}

/** Unos cuantos puntos de una malla en un instante. */
export function some(o: Obj, W: Mat4, step: number): Float64Array {
  const { vert } = plainTriangles(o), { P } = restMesh(o), sk = skinOf(o), nb = boneMats(o, W), n = Math.ceil(vert.length / step), out = new Float64Array(n * 3)
  for (let i = 0; i < n; i++) {
    const p = vert[i * step], v = p * 4, x = P[p * 3], y = P[p * 3 + 1], z = P[p * 3 + 2]
    let any = false
    if (nb) for (let j = v; j < v + 4; j++) if (sk!.w[j] > 0) {
      any = true
      const e = sk!.idx[j] * 12, k = sk!.w[j]
      for (let r = 0; r < 3; r++) out[i * 3 + r] += k * (mats[e + r] * x + mats[e + 3 + r] * y + mats[e + 6 + r] * z + mats[e + 9 + r])
    }
    if (!any) for (let r = 0, e = nb * 12; r < 3; r++) out[i * 3 + r] = mats[e + r] * x + mats[e + 3 + r] * y + mats[e + 6 + r] * z + mats[e + 9 + r]
  }
  return out
}
