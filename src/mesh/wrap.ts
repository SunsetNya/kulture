// Pegar una malla a la superficie de otra: ropa, correas, parches, rótulos sobre algo curvo. Lo que tiene grosor lo conserva.

import { type Mat4, type Vec3, v3 } from "../math/vec.ts"
import { Probe } from "../query/probe.ts"
import { type FaceMask, maskVertices } from "./edit.ts"
import { type PolyMesh, trianglesOf } from "./mesh.ts"
import { brief } from "../core/rest.ts"

const probes = brief<PolyMesh, { key: string; probe: Probe }>()
/** Una superficie lista para buscar en ella, llevada por `matrix`. */
function surface(mesh: PolyMesh, matrix: Mat4): Probe {
  const key = matrix.join(), hit = probes.get(mesh)
  if (hit?.key === key) return hit.probe
  const { positions, normals } = trianglesOf(mesh, 60), probe = new Probe(positions, normals, matrix)
  probes.set(mesh, { key, probe })
  return probe
}

export type Wrap = {
  /** Lo que queda entre las dos. */
  gap: number
  /** De 0 (nada) a 1 (pegada del todo). */
  amount: number
  /** Hacia dónde se empuja, en vez de al punto más cercano. Donde no haya superficie, no se mueve. */
  direction?: Vec3
  mask?: FaceMask
}
/** Lleva cada vértice a la superficie de `onto`. Devuelve cuántos han llegado. */
export function wrapOnto(m: PolyMesh, onto: PolyMesh, matrix: Mat4, o: Wrap): { mesh: PolyMesh; reached: number } {
  const target = surface(onto, matrix), active = o.mask ? maskVertices(m, o.mask) : null, P = [...m.P], N = m.faceNormals(), [off, faces] = m.vertexFaces(), way = o.direction && v3.norm(o.direction)
  // Una pieza maciza tiene una cara por dentro y otra por fuera: la de fuera se queda a su grosor de la otra
  const solid = [...m.edges().values()].every((f) => f.length === 2)
  let own: Probe | null = null, reached = 0
  for (let v = 0; v < m.nv; v++) {
    if (active && !active[v]) continue
    const p = m.vert(v), hit = way ? target.cast(p, way) ?? target.cast(p, v3.neg(way)) : target.nearest(p)
    if (!hit) continue
    reached++
    const n = hit.normal
    let thick = 0
    if (solid) {
      // Las caras del vértice que dan la espalda a la superficie; desde un poco dentro de ellas, hasta dónde llega la pieza
      let away: Vec3 = [0, 0, 0], count = 0
      for (let k = off[v]; k < off[v + 1]; k++) { const f = faces[k]; if (N[f * 3] * n[0] + N[f * 3 + 1] * n[1] + N[f * 3 + 2] * n[2] > 0.3) (away = v3.add(away, m.faceCenter(f))), count++ }
      if (count) {
        if (!own) { const t = trianglesOf(m, 0); own = new Probe(t.positions, t.normals) }
        const from = v3.lerp(p, v3.scale(away, 1 / count), 0.02), back = own.cast(v3.sub(from, v3.scale(n, 1e-6)), v3.neg(n))
        if (back) thick = back.t
      }
    }
    const q = v3.lerp(p, v3.add(hit.point, v3.scale(n, o.gap + thick)), o.amount)
    P[v * 3] = q[0]
    P[v * 3 + 1] = q[1]
    P[v * 3 + 2] = q[2]
  }
  return { mesh: m.withPositions(P), reached }
}
