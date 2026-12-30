// De triángulos a cuadros, y triángulos parejos: lo que se hace con una malla que viene de fuera para poder trabajar en ella.

import { v3 } from "../math/vec.ts"
import type { FaceMask } from "./edit.ts"
import { mergeFaces } from "./cleanup.ts"
import type { PolyMesh } from "./mesh.ts"
import { lazily } from "../core/lazy.ts"

const fine = lazily(import.meta.url)<typeof import("./fine.ts")>("./fine.ts")

/** Junta triángulos de dos en dos, los mejores cuadros primero. `angle`: lo más que doblan. */
export function pairUp(m: PolyMesh, angle: number, mask?: FaceMask): { mesh: PolyMesh; pairs: number } {
  const { a, b, one, two, many } = m.edges().flat(), N = m.faceNormals(), least = Math.cos((angle * Math.PI) / 180), list: { e: number; bad: number }[] = [], apex = (f: number, u: number, v: number): number => { for (let k = m.FO[f]; k < m.FO[f] + 3; k++) if (m.FV[k] !== u && m.FV[k] !== v) return m.FV[k]; return -1 }
  for (let e = 0; e < a.length; e++) {
    const f = one[e], g = two[e]
    if (many[e] !== 2 || m.faceSize(f) !== 3 || m.faceSize(g) !== 3 || m.FR[f] !== m.FR[g] || m.FM[f] !== m.FM[g] || (mask && !(mask[f] && mask[g]))) continue
    const bend = N[f * 3] * N[g * 3] + N[f * 3 + 1] * N[g * 3 + 1] + N[f * 3 + 2] * N[g * 3 + 2]
    if (bend < least) continue
    // Lo que se aparta de un rectángulo: sus cuatro esquinas, de noventa grados
    const quad = [a[e], apex(f, a[e], b[e]), b[e], apex(g, a[e], b[e])].map((v) => m.vert(v)), n = v3.norm([N[f * 3] + N[g * 3], N[f * 3 + 1] + N[g * 3 + 1], N[f * 3 + 2] + N[g * 3 + 2]])
    let bad = 4 * (1 - bend), turn = 0
    for (let i = 0; i < 4; i++) { const x = v3.norm(v3.sub(quad[(i + 1) % 4], quad[i])), y = v3.norm(v3.sub(quad[(i + 3) % 4], quad[i])), side = v3.dot(v3.cross(x, y), n); bad += Math.abs(v3.dot(x, y)); turn += Math.sign(side) }
    if (Math.abs(turn) === 4) list.push({ e, bad })
  }
  const group = new Int32Array(m.nf).fill(-1)
  let pairs = 0
  for (const { e } of list.sort((x, y) => x.bad - y.bad || x.e - y.e)) if (group[one[e]] < 0 && group[two[e]] < 0) group[one[e]] = group[two[e]] = pairs++
  return { mesh: pairs ? mergeFaces(m, group).mesh : m, pairs }
}

/** Gira diagonales entre triángulos del mismo plano hasta que ninguna mejore el ángulo más cerrado (Delaunay, por pasadas). */
export function evenTriangles(m: PolyMesh): { mesh: PolyMesh; turned: number } {
  let mesh = m, turned = 0
  for (let pass = 0; pass < 60; pass++) {
    const { a, b, one, two, many } = mesh.edges().flat(), N = mesh.faceNormals(), size = v3.dist(mesh.bbox().min, mesh.bbox().max), flip = new Set<number>(), used = new Set<number>()
    for (let e = 0; e < a.length; e++) {
      const f = one[e], g = two[e]
      if (many[e] !== 2 || mesh.faceSize(f) !== 3 || mesh.faceSize(g) !== 3 || mesh.FR[f] !== mesh.FR[g] || mesh.FM[f] !== mesh.FM[g] || used.has(f) || used.has(g)) continue
      if (N[f * 3] * N[g * 3] + N[f * 3 + 1] * N[g * 3 + 1] + N[f * 3 + 2] * N[g * 3 + 2] < 1 - 1e-9) continue
      const p = mesh.vert(a[e]), q = mesh.vert(b[e]), far = (h: number) => mesh.vert(mesh.face(h).find((v) => v !== a[e] && v !== b[e])!), c = far(f), d = far(g), corner = (x: typeof p): number => { const u = v3.sub(p, x), w = v3.sub(q, x); return Math.atan2(v3.len(v3.cross(u, w)), v3.dot(u, w)) }
      // La suma de los dos ángulos de enfrente pasa de media vuelta: la otra diagonal es mejor
      if (corner(c) + corner(d) > Math.PI + 1e-9 && v3.dist(c, d) > 1e-12 * size) { flip.add(mesh.edgeKey(a[e], b[e])); used.add(f).add(g) }
    }
    const r = fine().turnEdges(mesh, flip)
    if (!r.turned) break
    mesh = r.mesh
    turned += r.turned
  }
  return { mesh, turned }
}
