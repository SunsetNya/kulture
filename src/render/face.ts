// De un impacto a su cara: dónde está el triángulo en el mundo, aunque sea de una copia, se mueva o se deforme. Lo usan los rayos del
// trazador (integrator.ts) y quien apunta a lo que brilla (aim.ts).

import { bentFace, poseNow } from "./motion.ts"
import { type PackedScene, COPY_STRIDE, HIT } from "./types.ts"

/**
 * La cara que ha tocado un rayo, en el mundo: [0..8] primera esquina y las dos aristas, [9..17] normales de las tres
 * esquinas, y luego objeto, triángulo original, las baricéntricas u y v y, si se mueve entero, su postura (si no, −1).
 */
export const FACE = { OBJ: 18, SRC: 19, U: 20, V: 21, POSE: 22 } as const, FACE_SIZE = 23
export function faceAt(scene: PackedScene, h: Float64Array, out: Float64Array): void {
  const bvh = scene.bvh, tri = bvh.tri, N = scene.normals, li = h[HIT.TRI], o = li * 9, src = bvh.triSrc[li], n = src * 9, c = h[HIT.COPY]
  const M = bvh.motion, pose = M && c >= 0 ? M.poseOf[c] : -1
  out[FACE.SRC] = src
  out[FACE.POSE] = pose
  if (c < 0) {
    if (M && li >= M.from) bentFace(M, li, src, out)
    else for (let i = 0; i < 9; i++) {
      out[i] = tri[o + i]
      out[9 + i] = N[n + i]
    }
    out[FACE.OBJ] = scene.triObj[src]
    out[FACE.U] = h[HIT.U]
    out[FACE.V] = h[HIT.V]
    return
  }
  // De una copia: se coloca ahora. Reflejada, la segunda esquina y la tercera cambian de sitio
  const m = pose < 0 ? bvh.copies!.m : poseNow(M!, pose), e = (pose < 0 ? c : pose) * COPY_STRIDE, w = e + 12, flip = bvh.copies!.at[c * 3 + 2]
  out[FACE.OBJ] = bvh.copies!.at[c * 3 + 1]
  out[FACE.U] = flip ? h[HIT.V] : h[HIT.U]
  out[FACE.V] = flip ? h[HIT.U] : h[HIT.V]
  for (let k = 0; k < 3; k++) {
    const x = tri[o + k * 3], y = tri[o + k * 3 + 1], z = tri[o + k * 3 + 2], d = (k && flip ? 3 - k : k) * 3
    out[d] = m[w] * x + m[w + 1] * y + m[w + 2] * z + (k ? 0 : m[w + 3])
    out[d + 1] = m[w + 4] * x + m[w + 5] * y + m[w + 6] * z + (k ? 0 : m[w + 7])
    out[d + 2] = m[w + 8] * x + m[w + 9] * y + m[w + 10] * z + (k ? 0 : m[w + 11])
    // Las normales, con la traspuesta de la inversa
    const a = N[n + k * 3], b = N[n + k * 3 + 1], g = N[n + k * 3 + 2]
    const nx = m[e] * a + m[e + 4] * b + m[e + 8] * g, ny = m[e + 1] * a + m[e + 5] * b + m[e + 9] * g, nz = m[e + 2] * a + m[e + 6] * b + m[e + 10] * g
    const l = 1 / (Math.sqrt(nx * nx + ny * ny + nz * nz) || 1)
    out[9 + d] = nx * l
    out[10 + d] = ny * l
    out[11 + d] = nz * l
  }
}
