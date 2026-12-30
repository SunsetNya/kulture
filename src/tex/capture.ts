// Pasar a una malla ligera lo que se ve en otra fina (o en varias): su color, su relieve y su brillo, a imágenes sobre las UV de la ligera. De cada punto de la
// imagen sale un rayo por donde mira la ligera, y se copia lo que toca. Es lo que deja llevar una escultura de millones de caras a un juego.

import { type Mat4, type Vec3, m4 } from "../math/vec.ts"
import type { PolyMesh, TriBuffers } from "../mesh/mesh.ts"
import { triangleCorners } from "../mesh/uv.ts"
import { buildBVH, intersectBVH, occludedBVH } from "../render/bvh.ts"
import { type BVH, HIT, HIT_SIZE } from "../render/types.ts"
import { room, scratch, share } from "../side/pool.ts"
import { linearToSrgb } from "./color.ts"
import { compileTexture, setFootprint } from "./eval.ts"
import { SURF, SURF_SIZE, type TexEval, type TexPrep } from "./types.ts"

/** Una pieza fina: sus triángulos, dónde está y lo que hace falta para saber qué color tiene en cada punto. */
export type Fine = { readonly corner: Uint32Array; readonly P: Float32Array; readonly N: Float32Array; readonly slot: Uint16Array; readonly world: Mat4; readonly prep: TexPrep; /** Cuál es su primer triángulo en el árbol. */ readonly first: number; /** Cómo está de verdad, si su dibujo se lee en otra forma (una uña o una tela, en la lámina extendida): `P` y `N` son esa forma. */ readonly real?: Shape }
type Shape = { readonly corner: Uint32Array; readonly P: Float32Array; readonly N: Float32Array }
export type Captured = { size: number; /** Color y lo que tapa (sRGB), 4 bytes por punto. */ color: Uint8Array; normal: Uint8Array; /** Rugosidad y metal, 2 bytes. */ matter: Uint8Array; emissive: Uint8Array | null; /** Lo hundido: 255 abierto, 0 tapado. */ shade: Uint8Array | null; /** Qué parte de las cartas ha encontrado algo, y lo que mide un punto, en metros. */ found: number; texel: number }

type Job = {
  size: number; owner: Int32Array; uv: Float32Array; corner: Uint32Array; P: Float32Array; N: Float32Array; tangent: Float32Array
  bvh: BVH; fine: readonly Fine[]; reach: number; color: Uint8Array; normal: Uint8Array; matter: Uint8Array; emissive: Uint8Array | null; cover: Uint8Array; spot: Float32Array | null
}
const made = new WeakMap<TexPrep, TexEval>(), turned = new WeakMap<Fine, { flip: boolean; out: Mat4; tex: Mat4; texN: Mat4 }>()
const texOf = (p: TexPrep): TexEval => { let t = made.get(p); if (!t) made.set(p, (t = compileTexture(p))); return t }
const byte = (v: number): number => (v <= 0 ? 0 : v >= 1 ? 255 : Math.round(v * 255))

/** Las filas de la imagen de `from` a `to`. */
export function captureRows(j: Job, from: number, to: number): void {
  const { size, owner, uv, corner: C, P, N, tangent: T, bvh, fine, reach, color, normal, matter, emissive, cover, spot } = j, hit = new Float64Array(HIT_SIZE), out = new Float64Array(SURF_SIZE), g = new Float64Array(3)
  for (let y = from; y < to; y++) for (let x = 0; x < size; x++) {
    const i = y * size + x, t = owner[i]
    if (t < 0) continue
    const u0 = uv[t * 6] * size, v0 = uv[t * 6 + 1] * size, u1 = uv[t * 6 + 2] * size, v1 = uv[t * 6 + 3] * size, u2 = uv[t * 6 + 4] * size, v2 = uv[t * 6 + 5] * size, inv = 1 / ((u1 - u0) * (v2 - v0) - (u2 - u0) * (v1 - v0)), px = x + 0.5, py = y + 0.5
    const b0 = ((u1 - px) * (v2 - py) - (u2 - px) * (v1 - py)) * inv, b1 = ((u2 - px) * (v0 - py) - (u0 - px) * (v2 - py)) * inv, b2 = 1 - b0 - b1, p = C[t * 3] * 3, q = C[t * 3 + 1] * 3, r = C[t * 3 + 2] * 3
    const X = b0 * P[p] + b1 * P[q] + b2 * P[r], Y = b0 * P[p + 1] + b1 * P[q + 1] + b2 * P[r + 1], Z = b0 * P[p + 2] + b1 * P[q + 2] + b2 * P[r + 2]
    let nx = b0 * N[p] + b1 * N[q] + b2 * N[r], ny = b0 * N[p + 1] + b1 * N[q + 1] + b2 * N[r + 1], nz = b0 * N[p + 2] + b1 * N[q + 2] + b2 * N[r + 2], l = Math.hypot(nx, ny, nz)
    if (!(l > 1e-9)) continue
    nx /= l; ny /= l; nz /= l
    // De fuera hacia dentro, pasando por el sitio de la ligera: vale lo que mire hacia fuera y esté más cerca de ella
    let best = Infinity, tri = -1, bu = 0, bv = 0
    for (let at = 0, k = 0; k < 12 && intersectBVH(bvh, X + nx * reach, Y + ny * reach, Z + nz * reach, -nx, -ny, -nz, at, 2 * reach, hit); k++) {
      const far = Math.abs(hit[HIT.T] - reach), h = hit[HIT.TRI], S = bvh.tri, o = h * 9
      // `tri`: una esquina y dos lados
      const ax = S[o + 3], ay = S[o + 4], az = S[o + 5], cx = S[o + 6], cy = S[o + 7], cz = S[o + 8], face = (ay * cz - az * cy) * nx + (az * cx - ax * cz) * ny + (ax * cy - ay * cx) * nz
      if (face > 0 && far < best) (best = far), (tri = bvh.triSrc[h]), (bu = hit[HIT.U]), (bv = hit[HIT.V])
      if (hit[HIT.T] > reach && best < Infinity) break
      at = hit[HIT.T] + reach * 1e-5
    }
    if (tri < 0) continue
    let f = fine.length - 1
    while (f > 0 && fine[f].first > tri) f--
    const F = fine[f], s = tri - F.first, a = F.corner[s * 3] * 3, b = F.corner[s * 3 + 1] * 3, c = F.corner[s * 3 + 2] * 3, w0 = 1 - bu - bv
    let k = turned.get(F)
    if (!k) { const tex = F.prep.toTex; turned.set(F, (k = { flip: m4.det3(F.world) < 0, out: m4.normalMatrix(F.world), tex, texN: m4.normalMatrix(tex) })) }
    // De una pieza reflejada, sus esquinas van al revés en el árbol
    if (k.flip) [bu, bv] = [bv, bu]
    const lx = w0 * F.P[a] + bu * F.P[b] + bv * F.P[c], ly = w0 * F.P[a + 1] + bu * F.P[b + 1] + bv * F.P[c + 1], lz = w0 * F.P[a + 2] + bu * F.P[b + 2] + bv * F.P[c + 2]
    let mx = w0 * F.N[a] + bu * F.N[b] + bv * F.N[c], my = w0 * F.N[a + 1] + bu * F.N[b + 1] + bv * F.N[c + 1], mz = w0 * F.N[a + 2] + bu * F.N[b + 2] + bv * F.N[c + 2]
    l = Math.hypot(mx, my, mz) || 1
    mx /= l; my /= l; mz /= l
    // Dónde está y hacia dónde mira en la escena: lo mismo, salvo que su dibujo se lea en otra forma
    const S = F.real ?? F, sa = S.corner[s * 3] * 3, sb = S.corner[s * 3 + 1] * 3, sc = S.corner[s * 3 + 2] * 3
    const m = k.tex, nm = k.texN, qx = m[0] * lx + m[4] * ly + m[8] * lz + m[12], qy = m[1] * lx + m[5] * ly + m[9] * lz + m[13], qz = m[2] * lx + m[6] * ly + m[10] * lz + m[14]
    let tx = nm[0] * mx + nm[4] * my + nm[8] * mz, ty = nm[1] * mx + nm[5] * my + nm[9] * mz, tz = nm[2] * mx + nm[6] * my + nm[10] * mz
    l = Math.hypot(tx, ty, tz) || 1
    tx /= l; ty /= l; tz /= l
    const tex = texOf(F.prep), slot = F.slot[s] < F.prep.slots.length ? F.slot[s] : 0
    // Medio punto de la imagen, en metros: lo más fino que eso se funde en su media
    const eps = Math.max(1e-7, 0.5 * Math.sqrt(area(P, p, q, r) * Math.abs(inv)) * (Math.hypot(m[0], m[1], m[2]) || 1))
    setFootprint(eps * 2)
    tex.surface(slot, qx, qy, qz, tx, ty, tz, s, 0, out)
    cover[i] = 1
    color[i * 4] = byte(linearToSrgb(out[SURF.R])); color[i * 4 + 1] = byte(linearToSrgb(out[SURF.G])); color[i * 4 + 2] = byte(linearToSrgb(out[SURF.B])); color[i * 4 + 3] = byte(out[SURF.OPACITY])
    matter[i * 2] = byte(out[SURF.ROUGHNESS]); matter[i * 2 + 1] = byte(out[SURF.METALLIC])
    if (emissive) { emissive[i * 3] = byte(linearToSrgb(Math.min(1, out[SURF.ER]))); emissive[i * 3 + 1] = byte(linearToSrgb(Math.min(1, out[SURF.EG]))); emissive[i * 3 + 2] = byte(linearToSrgb(Math.min(1, out[SURF.EB]))) }
    if (tex.hasHeight(slot)) {
      if (tex.hasSlope(slot)) tex.heightGradient(slot, qx, qy, qz, tx, ty, tz, s, eps, g)
      else { const h0 = tex.height(slot, qx, qy, qz, tx, ty, tz, s); g[0] = (tex.height(slot, qx + eps, qy, qz, tx, ty, tz, s) - h0) / eps; g[1] = (tex.height(slot, qx, qy + eps, qz, tx, ty, tz, s) - h0) / eps; g[2] = (tex.height(slot, qx, qy, qz + eps, tx, ty, tz, s) - h0) / eps }
      let hx = m[0] * g[0] + m[1] * g[1] + m[2] * g[2], hy = m[4] * g[0] + m[5] * g[1] + m[6] * g[2], hz = m[8] * g[0] + m[9] * g[1] + m[10] * g[2]
      if (F.real) { mx = w0 * S.N[sa] + bu * S.N[sb] + bv * S.N[sc]; my = w0 * S.N[sa + 1] + bu * S.N[sb + 1] + bv * S.N[sc + 1]; mz = w0 * S.N[sa + 2] + bu * S.N[sb + 2] + bv * S.N[sc + 2]; l = Math.hypot(mx, my, mz) || 1; mx /= l; my /= l; mz /= l; [hx, hy, hz] = carried(F, a, b, c, S, sa, sb, sc, hx, hy, hz) }
      const d = hx * mx + hy * my + hz * mz
      hx -= d * mx; hy -= d * my; hz -= d * mz
      const hl = Math.hypot(hx, hy, hz), e = hl > 4 ? 4 / hl : 1
      mx -= hx * e; my -= hy * e; mz -= hz * e
    }
    else if (F.real) { mx = w0 * S.N[sa] + bu * S.N[sb] + bv * S.N[sc]; my = w0 * S.N[sa + 1] + bu * S.N[sb + 1] + bv * S.N[sc + 1]; mz = w0 * S.N[sa + 2] + bu * S.N[sb + 2] + bv * S.N[sc + 2] }
    // La normal de la fina, en el mundo, y de ahí al marco de la ligera (el de glTF: T, N × T, N)
    const M = k.out
    let gx = M[0] * mx + M[4] * my + M[8] * mz, gy = M[1] * mx + M[5] * my + M[9] * mz, gz = M[2] * mx + M[6] * my + M[10] * mz
    l = Math.hypot(gx, gy, gz) || 1
    gx /= l; gy /= l; gz /= l
    if (spot) { const W = F.world, X_ = w0 * S.P[sa] + bu * S.P[sb] + bv * S.P[sc], Y_ = w0 * S.P[sa + 1] + bu * S.P[sb + 1] + bv * S.P[sc + 1], Z_ = w0 * S.P[sa + 2] + bu * S.P[sb + 2] + bv * S.P[sc + 2]; spot.set([W[0] * X_ + W[4] * Y_ + W[8] * Z_ + W[12], W[1] * X_ + W[5] * Y_ + W[9] * Z_ + W[13], W[2] * X_ + W[6] * Y_ + W[10] * Z_ + W[14], gx, gy, gz], i * 6) }
    let Tx = b0 * T[p] + b1 * T[q] + b2 * T[r], Ty = b0 * T[p + 1] + b1 * T[q + 1] + b2 * T[r + 1], Tz = b0 * T[p + 2] + b1 * T[q + 2] + b2 * T[r + 2]
    const td = Tx * nx + Ty * ny + Tz * nz
    Tx -= td * nx; Ty -= td * ny; Tz -= td * nz
    l = Math.hypot(Tx, Ty, Tz) || 1
    Tx /= l; Ty /= l; Tz /= l
    // Un trozo de las UV puesto del revés lleva el otro lado cambiado
    const hand = inv > 0 ? -1 : 1, Bx = (ny * Tz - nz * Ty) * hand, By = (nz * Tx - nx * Tz) * hand, Bz = (nx * Ty - ny * Tx) * hand
    normal[i * 3] = byte((gx * Tx + gy * Ty + gz * Tz) * 0.5 + 0.5); normal[i * 3 + 1] = byte((gx * Bx + gy * By + gz * Bz) * 0.5 + 0.5); normal[i * 3 + 2] = byte(Math.max(0.05, gx * nx + gy * ny + gz * nz) * 0.5 + 0.5)
  }
  setFootprint(0)
}
/** Una pendiente medida en la lámina extendida, llevada a la pieza como está: sube lo mismo a lo largo de los mismos lados del triángulo. */
function carried(F: Shape, a: number, b: number, c: number, S: Shape, sa: number, sb: number, sc: number, gx: number, gy: number, gz: number): Vec3 {
  const up = (q: number): number => gx * (F.P[q] - F.P[a]) + gy * (F.P[q + 1] - F.P[a + 1]) + gz * (F.P[q + 2] - F.P[a + 2]), u = up(b), v = up(c), e: Vec3 = [S.P[sb] - S.P[sa], S.P[sb + 1] - S.P[sa + 1], S.P[sb + 2] - S.P[sa + 2]], f: Vec3 = [S.P[sc] - S.P[sa], S.P[sc + 1] - S.P[sa + 1], S.P[sc + 2] - S.P[sa + 2]]
  const n: Vec3 = [e[1] * f[2] - e[2] * f[1], e[2] * f[0] - e[0] * f[2], e[0] * f[1] - e[1] * f[0]], n2 = n[0] ** 2 + n[1] ** 2 + n[2] ** 2
  if (!(n2 > 0)) return [0, 0, 0]
  return [(u * (f[1] * n[2] - f[2] * n[1]) + v * (n[1] * e[2] - n[2] * e[1])) / n2, (u * (f[2] * n[0] - f[0] * n[2]) + v * (n[2] * e[0] - n[0] * e[2])) / n2, (u * (f[0] * n[1] - f[1] * n[0]) + v * (n[0] * e[1] - n[1] * e[0])) / n2]
}
const area = (P: Float32Array, p: number, q: number, r: number): number => { const ax = P[q] - P[p], ay = P[q + 1] - P[p + 1], az = P[q + 2] - P[p + 2], bx = P[r] - P[p], by = P[r + 1] - P[p + 1], bz = P[r + 2] - P[p + 2]; return Math.hypot(ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx) }

type Shading = { size: number; step: number; spot: Float32Array; cover: Uint8Array; bvh: BVH; far: number; out: Float32Array }
const RAYS = 40
/** Cuánto cielo ve cada punto: rayos repartidos por el lado de fuera, hasta `far` metros. Uno de cada `step` puntos por lado. */
export function shadeRows({ size, step, spot, cover, bvh, far, out }: Shading, from: number, to: number): void {
  const n = Math.ceil(size / step)
  for (let y = from; y < to; y++) for (let x = 0; x < n; x++) {
    // El primero del cuadro que tenga algo
    let i = -1
    for (let k = 0; k < step * step && i < 0; k++) { const X = x * step + (k % step), Y = y * step + Math.floor(k / step); if (X < size && Y < size && cover[Y * size + X] === 1) i = Y * size + X }
    if (i < 0) { out[y * n + x] = -1; continue }
    const px = spot[i * 6], py = spot[i * 6 + 1], pz = spot[i * 6 + 2], nx = spot[i * 6 + 3], ny = spot[i * 6 + 4], nz = spot[i * 6 + 5], sg = nz < 0 ? -1 : 1, a = -1 / (sg + nz), b = nx * ny * a, turn = ((x * 0.7548776662 + y * 0.5698402909) % 1) * 2 * Math.PI
    let open = 0
    for (let k = 0; k < RAYS; k++) {
      const u = (k + 0.5) / RAYS, r = Math.sqrt(u), h = Math.sqrt(1 - u), f = k * 2.399963 + turn, c = r * Math.cos(f), s = r * Math.sin(f)
      const dx = c * (1 + sg * nx * nx * a) + s * b + h * nx, dy = c * sg * b + s * (sg + ny * ny * a) + h * ny, dz = -c * sg * nx - s * ny + h * nz
      if (!occludedBVH(bvh, px + nx * far * 0.004, py + ny * far * 0.004, pz + nz * far * 0.004, dx, dy, dz, 0, far)) open++
    }
    out[y * n + x] = open / RAYS
  }
}

type Out = { size: number; step: number; m: number; raw: Float32Array; cover: Uint8Array; dark: Uint8Array }
/** De la rejilla ancha a cada punto: la media de los dieciséis de alrededor que tengan algo, más cuanto más cerca. Los pesos solo dependen de en qué parte del cuadro cae. */
export function shadeOut({ size, step, m, raw, cover, dark }: Out, from: number, to: number): void {
  const W = new Float64Array(step * step * 16), f0 = Array.from({ length: step }, (_, k) => { const f = (k + 0.5) / step - 0.5; return { f: f - Math.floor(f), down: Math.floor(f) } })
  for (let b = 0; b < step; b++) for (let a = 0; a < step; a++) for (let q = 0; q < 16; q++) W[(b * step + a) * 16 + q] = Math.exp(-(((q % 4) - 1 - f0[a].f) ** 2 + ((q >> 2) - 1 - f0[b].f) ** 2) / 1.6)
  for (let y = from; y < to; y++) {
    const b = y % step, y0 = (y - b) / step + f0[b].down - 1
    for (let x = 0; x < size; x++) {
      const i = y * size + x
      if (!cover[i]) continue
      const a = x % step, x0 = (x - a) / step + f0[a].down - 1, w = (b * step + a) * 16
      let s = 0, k = 0
      for (let q = 0; q < 16; q++) { const X = x0 + (q & 3), Y = y0 + (q >> 2); if (X < 0 || Y < 0 || X >= m || Y >= m) continue; const v = raw[Y * m + X]; if (v < 0) continue; s += v * W[w + q]; k += W[w + q] }
      dark[i] = k ? byte(s / k) : 255
    }
  }
}

/** Qué triángulo ocupa cada punto de la imagen (−1, ninguno), con un par de puntos más alrededor de cada carta. */
function owners(uv: Float32Array, nt: number, size: number): Int32Array {
  const owner = room(Int32Array, size * size, false), sure = new Uint8Array(size * size)
  owner.fill(-1)
  for (let t = 0; t < nt; t++) {
    const x0 = uv[t * 6] * size, y0 = uv[t * 6 + 1] * size, x1 = uv[t * 6 + 2] * size, y1 = uv[t * 6 + 3] * size, x2 = uv[t * 6 + 4] * size, y2 = uv[t * 6 + 5] * size, twice = (x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0)
    if (!(Math.abs(twice) > 1e-9)) continue
    const inv = 1 / twice, A = Math.abs(twice), d0 = A / (Math.hypot(x2 - x1, y2 - y1) || 1), d1 = A / (Math.hypot(x0 - x2, y0 - y2) || 1), d2 = A / (Math.hypot(x1 - x0, y1 - y0) || 1)
    for (let y = Math.max(0, Math.floor(Math.min(y0, y1, y2) - 1.5)), yb = Math.min(size - 1, Math.ceil(Math.max(y0, y1, y2) + 1.5)); y <= yb; y++) for (let x = Math.max(0, Math.floor(Math.min(x0, x1, x2) - 1.5)), xb = Math.min(size - 1, Math.ceil(Math.max(x0, x1, x2) + 1.5)); x <= xb; x++) {
      const i = y * size + x, px = x + 0.5, py = y + 0.5, b0 = ((x1 - px) * (y2 - py) - (x2 - px) * (y1 - py)) * inv, b1 = ((x2 - px) * (y0 - py) - (x0 - px) * (y2 - py)) * inv, b2 = 1 - b0 - b1
      if (b0 >= 0 && b1 >= 0 && b2 >= 0) { if (!sure[i]) (owner[i] = t), (sure[i] = 1) }
      else if (owner[i] < 0 && b0 * d0 > -1.5 && b1 * d1 > -1.5 && b2 * d2 > -1.5) owner[i] = t
    }
  }
  return owner
}
/** La tangente de cada esquina, de las UV, suave por las que comparten vértice: la que calcula un juego. */
function tangents({ corner: C, P, N }: Pick<TriBuffers, "corner" | "P" | "N">, uv: Float32Array): Float32Array {
  const T = new Float32Array(P.length)
  for (let t = 0; t < C.length / 3; t++) {
    const a = C[t * 3] * 3, b = C[t * 3 + 1] * 3, c = C[t * 3 + 2] * 3, du1 = uv[t * 6 + 2] - uv[t * 6], dv1 = uv[t * 6 + 3] - uv[t * 6 + 1], du2 = uv[t * 6 + 4] - uv[t * 6], dv2 = uv[t * 6 + 5] - uv[t * 6 + 1], d = du1 * dv2 - du2 * dv1
    if (!(Math.abs(d) > 1e-14)) continue
    for (let k = 0; k < 3; k++) { const v = ((P[b + k] - P[a + k]) * dv2 - (P[c + k] - P[a + k]) * dv1) / Math.abs(d) * Math.sign(d); T[a + k] += v; T[b + k] += v; T[c + k] += v }
  }
  for (let i = 0; i < T.length; i += 3) { const d = T[i] * N[i] + T[i + 1] * N[i + 1] + T[i + 2] * N[i + 2]; for (let k = 0; k < 3; k++) T[i + k] -= d * N[i + k]; const l = Math.hypot(T[i], T[i + 1], T[i + 2]) || 1; for (let k = 0; k < 3; k++) T[i + k] /= l }
  return T
}
/** Los vértices de la ligera, separados donde sus UV se separan: a cada lado de una costura la tangente es otra. */
function split({ corner: C, P, N }: Pick<TriBuffers, "corner" | "P" | "N">, uv: Float32Array): Pick<TriBuffers, "corner" | "P" | "N"> {
  const seen = new Map<string, number>(), corner = new Uint32Array(C.length), p: number[] = [], n: number[] = []
  for (let i = 0; i < C.length; i++) {
    const key = `${C[i]} ${uv[i * 2].toFixed(6)} ${uv[i * 2 + 1].toFixed(6)}`
    let k = seen.get(key)
    if (k === undefined) { seen.set(key, (k = p.length / 3)); for (let c = 0; c < 3; c++) p.push(P[C[i] * 3 + c]), n.push(N[C[i] * 3 + c]) }
    corner[i] = k
  }
  return { corner, P: Float32Array.from(p), N: Float32Array.from(n) }
}

/** Lo vacío toma lo de al lado, hasta `far` puntos: que al reducir la imagen no se cuele el negro por las costuras. */
function spread(cover: Uint8Array, size: number, layers: readonly { d: Uint8Array; n: number }[], far = 24): void {
  let edge: number[] = []
  for (let i = 0; i < cover.length; i++) if (cover[i] && (!cover[i - 1] || !cover[i + 1] || !cover[i - size] || !cover[i + size])) edge.push(i)
  for (let step = 0; step < far && edge.length; step++) {
    const next: number[] = []
    for (const i of edge) { const x = i % size; for (const k of [x > 0 ? i - 1 : -1, x < size - 1 ? i + 1 : -1, i - size, i + size]) if (k >= 0 && k < cover.length && !cover[k]) { cover[k] = 2; next.push(k); for (const { d, n } of layers) for (let c = 0; c < n; c++) d[k * n + c] = d[i * n + c] } }
    edge = next
  }
}

export type Low = { readonly mesh: PolyMesh; readonly tri: TriBuffers; readonly uv: Float32Array; readonly world: Mat4 }
/** `reach`: a cuántos metros de la ligera, por fuera y por dentro, se busca. `cut`: donde no hay nada, transparente. `shade`: hasta qué distancia se mira lo que tapa (0, no se calcula). */
export function capture(low: Low, high: readonly Omit<Fine, "first">[], { size, reach, cut, shade, emits }: { size: number; reach: number; cut: boolean; shade: number; emits: boolean }): Captured {
  return scratch(() => {
    // La V crece hacia arriba; las filas de una imagen, hacia abajo
    const at = triangleCorners(low.mesh, low.tri), flat = new Float32Array(at.length * 2)
    for (let i = 0; i < at.length; i++) { flat[i * 2] = low.uv[at[i] * 2]; flat[i * 2 + 1] = 1 - low.uv[at[i] * 2 + 1] }
    const w = low.world, wn = m4.normalMatrix(w), P = new Float32Array(low.tri.P.length), N = new Float32Array(P.length)
    for (let i = 0; i < P.length; i += 3) { const a = low.tri.P, b = low.tri.N, n: Vec3 = [0, 0, 0]; for (let c = 0; c < 3; c++) { P[i + c] = w[c] * a[i] + w[4 + c] * a[i + 1] + w[8 + c] * a[i + 2] + w[12 + c]; n[c] = wn[c] * b[i] + wn[4 + c] * b[i + 1] + wn[8 + c] * b[i + 2] } const l = Math.hypot(...n) || 1; for (let c = 0; c < 3; c++) N[i + c] = n[c] / l }
    const skin = split({ corner: low.tri.corner, P, N }, flat), T = tangents(skin, flat), nt = skin.corner.length / 3
    // Todo lo fino, en el mundo y en un solo árbol
    let count = 0
    const fine: Fine[] = high.map((h) => { const f = { ...h, first: count }; count += h.corner.length / 3; return f }), soup = new Float32Array(count * 9)
    for (const f of fine) { const W = f.world, flip = m4.det3(W) < 0, S = f.real ?? f; for (let i = 0; i < f.corner.length; i++) { const k = flip ? [0, 2, 1][i % 3] : i % 3, s = S.corner[i - (i % 3) + k] * 3, o = (f.first * 3 + i) * 3; for (let c = 0; c < 3; c++) soup[o + c] = W[c] * S.P[s] + W[4 + c] * S.P[s + 1] + W[8 + c] * S.P[s + 2] + W[12 + c] } }
    const bvh = buildBVH(soup, true), n = size * size, owner = owners(flat, nt, size), color = room(Uint8Array, n * 4), normal = room(Uint8Array, n * 3), matter = room(Uint8Array, n * 2), emissive = emits ? room(Uint8Array, n * 3) : null, cover = room(Uint8Array, n), spot = shade > 0 ? room(Float32Array, n * 6, false) : null
    share("captureRows", captureRows, { size, owner, uv: flat, corner: skin.corner, P: skin.P, N: skin.N, tangent: T, bvh, fine, reach, color, normal, matter, emissive, cover, spot } satisfies Job, size, 16)
    let asked = 0, found = 0, flatArea = 0, worldArea = 0
    for (let i = 0; i < n; i++) if (owner[i] >= 0) { asked++; found += cover[i] }
    for (let t = 0; t < nt; t++) { flatArea += Math.abs((flat[t * 6 + 2] - flat[t * 6]) * (flat[t * 6 + 5] - flat[t * 6 + 1]) - (flat[t * 6 + 4] - flat[t * 6]) * (flat[t * 6 + 3] - flat[t * 6 + 1])); worldArea += area(skin.P, skin.corner[t * 3] * 3, skin.corner[t * 3 + 1] * 3, skin.corner[t * 3 + 2] * 3) }
    let dark: Uint8Array | null = null
    if (spot) {
      const step = size >= 2048 ? 4 : size >= 1024 ? 2 : 1, m = Math.ceil(size / step), raw = room(Float32Array, m * m, false)
      share("shadeRows", shadeRows, { size, step, spot, cover, bvh, far: shade, out: raw } satisfies Shading, m, 4)
      dark = room(Uint8Array, n)
      share("shadeOut", shadeOut, { size, step, m, raw, cover, dark } satisfies Out, size, 32)
    }
    if (cut) for (let i = 0; i < n; i++) { if (owner[i] >= 0 && !cover[i]) color[i * 4 + 3] = 0 }
    const seen = Uint8Array.from(cover), layers = [{ d: color, n: 4 }, { d: normal, n: 3 }, { d: matter, n: 2 }, ...(emissive ? [{ d: emissive, n: 3 }] : []), ...(dark ? [{ d: dark, n: 1 }] : [])]
    const alpha = cut ? new Uint8Array(n) : null
    if (alpha) for (let i = 0; i < n; i++) alpha[i] = color[i * 4 + 3]
    spread(cover, size, layers)
    for (let i = 0; i < n; i++) { if (!cover[i]) { normal[i * 3] = normal[i * 3 + 1] = 128; normal[i * 3 + 2] = 255; matter[i * 2] = 255; if (!cut) color[i * 4 + 3] = 255; if (dark) dark[i] = 255 } if (alpha) color[i * 4 + 3] = seen[i] ? alpha[i] : 0 }
    return { size, color: color.slice(), normal: normal.slice(), matter: matter.slice(), emissive: emissive && emissive.slice(), shade: dark && dark.slice(), found: asked ? found / asked : 0, texel: Math.sqrt(worldArea / Math.max(1e-12, flatArea)) / size }
  })
}
