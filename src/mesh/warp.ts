// Las caras alabeadas: un cuadro cuyas cuatro esquinas no están en un plano son en realidad dos triángulos que doblan por su diagonal. Para cortar una con
// exactitud hay que cortarlos a ellos; después, las que el corte no ha pisado vuelven a ser de una pieza.

import { mergeFaces } from "./cleanup.ts"
import { MeshBuilder, type PolyMesh, triangulateFace } from "./mesh.ts"

/** ¿Se aparta una cara de su plano lo bastante para que se note al cortarla? */
export function warped(m: PolyMesh, f: number): boolean {
  const n = m.faceSize(f)
  if (n < 4) return false
  const [nx, ny, nz] = m.faceNormal(f), { P, FV, FO } = m, a = FV[FO[f]] * 3
  let off = 0, size = 0
  for (let k = FO[f] + 1; k < FO[f + 1]; k++) { const p = FV[k] * 3, x = P[p] - P[a], y = P[p + 1] - P[a + 1], z = P[p + 2] - P[a + 2]; off = Math.max(off, Math.abs(x * nx + y * ny + z * nz)); size = Math.max(size, x * x + y * y + z * z) }
  return off > 1e-4 * Math.sqrt(size)
}

/** La misma malla con algunas caras en triángulos, y de cuál sale cada una. */
export function creased(m: PolyMesh, faces: ReadonlySet<number>): { mesh: PolyMesh; home: number[] } {
  const b = new MeshBuilder(), home: number[] = []
  b.appendVertices(m)
  for (let f = 0; f < m.nf; f++) {
    if (!faces.has(f)) { b.keepFace(m, f); home.push(f); continue }
    const t: number[] = []
    triangulateFace(m, f, t)
    for (let i = 0; i < t.length; i += 3) if (b.face([t[i], t[i + 1], t[i + 2]], m.regionOf(f), m.FM[f]) >= 0) home.push(f)
  }
  return { mesh: b.build(), home }
}

/** Vuelve a juntar las que siguen enteras. `from`: de qué cara de `m` sale cada una; `alike`: si dos trozos de la misma son iguales. Devuelve de cuál de las de `cut` sale cada una. */
export function uncreased(m: PolyMesh, cut: PolyMesh, from: ArrayLike<number>, faces: ReadonlySet<number>, alike: (f: number, g: number) => boolean = () => true): { mesh: PolyMesh; of: ArrayLike<number> | null } {
  const parts = new Map<number, number[]>(), group = new Int32Array(cut.nf).fill(-1)
  for (let f = 0; f < cut.nf; f++) if (faces.has(from[f])) { const l = parts.get(from[f]); if (l) l.push(f); else parts.set(from[f], [f]) }
  for (const [g, l] of parts) if (l.length === m.faceSize(g) - 2 && l.every((f) => cut.faceSize(f) === 3 && alike(f, l[0]))) for (const f of l) group[f] = g
  const r = mergeFaces(cut, group)
  return { mesh: r.mesh, of: r.from ?? null }
}
