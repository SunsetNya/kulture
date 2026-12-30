// Los triángulos de una malla con un gesto puesto, a partir de los que tiene sin él. Un parpadeo mueve unos cientos de vértices de una cara de
// noventa mil: solo cambian los que se mueven y hacia dónde mira la superficie alrededor. Sale lo mismo, número a número, que rehaciéndolos.

import { derived } from "../core/attic.ts"
import { hypot } from "../math/vec.ts"
import { type PolyMesh, smoothLimit, smoothShare, toTriangles, LEVEL, flatPull } from "./mesh.ts"
import type { TriBuffers } from "./triangles.ts"

/** Qué caras rodean cada vértice (entre `off[v]` y `off[v + 1]`), y cuál de las esquinas distintas le toca a cada una. */
type Ring = { off: Uint32Array; face: Uint32Array; corner: Uint32Array }
const rings = derived<TriBuffers, Ring>()
function ringOf(base: PolyMesh, flat: TriBuffers): Ring {
  let r = rings.get(flat)
  if (!r) {
    const [off, face] = base.vertexFaces(), corner = new Uint32Array(face.length), { corner: C, vert, triFace } = flat
    for (let c = 0; c < C.length; c++) {
      const u = C[c], f = triFace[(c / 3) | 0]
      let j = off[vert[u]]
      while (face[j] !== f) j++
      corner[j] = u
    }
    rings.set(flat, (r = { off, face, corner }))
  }
  return r
}

/** Los triángulos de `mesh`, que es `base` con otros sitios para sus vértices. `flat`: los de `base` con ese mismo ángulo, para cortar cada cara igual. */
export function gestured(mesh: PolyMesh, base: PolyMesh, flat: TriBuffers, smoothAngle: number): TriBuffers {
  if (mesh.FV !== base.FV || mesh.FO !== base.FO || mesh.soft || smoothAngle <= 0.5) return toTriangles(mesh, smoothAngle, flat)
  const { FO, FV, nf, nv, P } = mesh, B = base.P, { off, face, corner } = ringOf(base, flat), Q = flat.P.slice(), N = flat.N.slice()
  // Las caras que se mueven y los vértices que tocan: a esos les cambia hacia dónde miran
  const touched = new Uint8Array(nf), near = new Uint8Array(nv), faces: number[] = [], verts: number[] = []
  for (let v = 0; v < nv; v++) if (P[v * 3] !== B[v * 3] || P[v * 3 + 1] !== B[v * 3 + 1] || P[v * 3 + 2] !== B[v * 3 + 2]) for (let j = off[v]; j < off[v + 1]; j++) {
    const o = corner[j] * 3
    Q[o] = P[v * 3]
    Q[o + 1] = P[v * 3 + 1]
    Q[o + 2] = P[v * 3 + 2]
    if (touched[face[j]]) continue
    touched[face[j]] = 1
    faces.push(face[j])
  }
  const FN = base.faceNormals().slice(), W = base.faceAreas().slice()
  for (const f of faces) {
    let nx = 0, ny = 0, nz = 0
    const a = FO[f], b = FO[f + 1]
    for (let k = a; k < b; k++) {
      const v = FV[k], i = v * 3, j = FV[k + 1 < b ? k + 1 : a] * 3
      nx += (P[i + 1] - P[j + 1]) * (P[i + 2] + P[j + 2])
      ny += (P[i + 2] - P[j + 2]) * (P[i] + P[j])
      nz += (P[i] - P[j]) * (P[i + 1] + P[j + 1])
      if (near[v]) continue
      near[v] = 1
      verts.push(v)
    }
    const l = hypot(nx, ny, nz), d = l || 1
    W[f] = l / 2
    FN[f * 3] = nx / d
    FN[f * 3 + 1] = ny / d
    FN[f * 3 + 2] = nz / d
  }
  // Como en cornersOf (mesh.ts): la media, según su área, de las caras de alrededor que no forman canto con la suya
  const limit = smoothLimit(smoothAngle), out = new Float32Array(3), done = new Uint8Array(N.length / 3)
  for (const v of verts) {
    const a = off[v], b = off[v + 1]
    let even = true
    for (let i = a; even && i < b; i++) {
      const g = face[i] * 3
      for (let j = i + 1; j < b; j++) {
        const h = face[j] * 3
        if (!(FN[g] * FN[h] + FN[g + 1] * FN[h + 1] + FN[g + 2] * FN[h + 2] >= limit)) {
          even = false
          break
        }
      }
    }
    for (let i = a; i < b; i++) {
      const f = face[i] * 3, fx = FN[f], fy = FN[f + 1], fz = FN[f + 2], o = corner[i] * 3
      if (!even || i === a) {
        let x = 0, y = 0, z = 0, sum = 0, big = 0, most = i
        for (let j = a; j < b; j++) {
          const h = face[j] * 3, gx = FN[h], gy = FN[h + 1], gz = FN[h + 2]
          const share = even || j === i ? 1 : smoothShare(fx * gx + fy * gy + fz * gz, smoothAngle, limit)
          if (!share) continue
          const w = W[face[j]] * share
          x += gx * w
          y += gy * w
          z += gz * w
          sum += w
          if (w > big) (big = w), (most = j)
        }
        if (big > 0.3 * sum && big < sum) {
          const q = face[most] * 3, bx = FN[q], by = FN[q + 1], bz = FN[q + 2]
          let flat = 0
          for (let j = a; j < b; j++) { const h = face[j] * 3; if (FN[h] * bx + FN[h + 1] * by + FN[h + 2] * bz > LEVEL) flat += W[face[j]] * (even || j === i ? 1 : smoothShare(fx * FN[h] + fy * FN[h + 1] + fz * FN[h + 2], smoothAngle, limit)) }
          const p = flatPull(flat, sum - flat)
          x += bx * p
          y += by * p
          z += bz * p
        }
        const l = Math.sqrt(x * x + y * y + z * z)
        if (l > 1e-12) {
          out[0] = x / l
          out[1] = y / l
          out[2] = z / l
        } else {
          // Sin área alrededor, cada esquina mira a donde su cara
          even = false
          out[0] = fx
          out[1] = fy
          out[2] = fz
        }
      }
      // Dos caras que compartían esquina y ya no miran al mismo lado: hacen falta más esquinas, y se rehace entera
      if (done[corner[i]] && (N[o] !== out[0] || N[o + 1] !== out[1] || N[o + 2] !== out[2])) return toTriangles(mesh, smoothAngle, flat)
      done[corner[i]] = 1
      N[o] = out[0]
      N[o + 1] = out[1]
      N[o + 2] = out[2]
    }
  }
  return flat.moved(Q, N)
}
