// Dar grosor a una lámina: otra superficie a la distancia pedida y un canto que las une. El grosor es el mismo medido desde cada cara, también en las
// esquinas; puede cambiar de una zona a otra, y donde la forma es tan cerrada que la cara de dentro se daría la vuelta, se afina ahí y se dice.

import { type Vec3, v3 } from "../math/vec.ts"
import { fusePieces } from "./boolean.ts"
import { evenNormals } from "./edit.ts"
import { PolyMesh } from "./mesh.ts"
import { lazily } from "../core/lazy.ts"

const fine = lazily(import.meta.url)<typeof import("./fine.ts")>("./fine.ts")

export type Thick = {
  /** Metros en cada vértice. */
  thickness: (v: number) => number
  /** Qué parte sale hacia fuera: 0, todo hacia dentro; 1, todo hacia fuera. */
  out: number
  /** Cerrar los bordes. */
  rim: boolean
  /** Afinar donde la cara de dentro se daría la vuelta. */
  clamp: boolean
}
export type Thickened = { mesh: PolyMesh; /** En cuántos vértices se ha afinado, y hasta cuánto en el que más. */ thinned: number; least: number; /** Si ha quedado cerrada: se sabe por cómo se hace, sin volver a mirar sus aristas. */ closed: boolean }

export function thicken(m: PolyMesh, o: Thick): Thickened {
  const { open, crowded } = m.edges().tally
  if (crowded) return joinedWalls(m, o)
  const nv = m.nv, nf = m.nf, corners = m.FV.length, N = evenNormals(m), full = Float64Array.from({ length: nv }, (_, v) => o.thickness(v)), size = full.slice(), P = new Float64Array(nv * 6)
  const place = (): void => { for (let v = 0; v < nv; v++) for (let k = 0; k < 3; k++) { const i = v * 3 + k; P[i] = m.P[i] + N[i] * size[v] * o.out; P[nv * 3 + i] = m.P[i] - N[i] * size[v] * (1 - o.out) } }
  place()
  let thinned = 0
  if (o.clamp) {
    // Una cara que al apartarse se da la vuelta (o se queda en una raya) ha llegado al centro de la curva: sus esquinas se apartan menos
    const F = m.faceNormals(), A = m.faceAreas(), area = (f: number, shift: number): number => {
      let x = 0, y = 0, z = 0
      for (let a = m.FO[f], b = m.FO[f + 1], k = a; k < b; k++) { const p = shift + m.FV[k] * 3, q = shift + m.FV[k + 1 < b ? k + 1 : a] * 3; x += (P[p + 1] - P[q + 1]) * (P[p + 2] + P[q + 2]); y += (P[p + 2] - P[q + 2]) * (P[p] + P[q]); z += (P[p] - P[q]) * (P[p + 1] + P[q + 1]) }
      return (x * F[f * 3] + y * F[f * 3 + 1] + z * F[f * 3 + 2]) / 2
    }
    for (let round = 0; round < 40; round++) {
      const tight = new Set<number>()
      for (let f = 0; f < nf; f++) if (A[f] > 1e-14 && ((o.out < 1 && area(f, nv * 3) < 0.02 * A[f]) || (o.out > 0 && area(f, 0) < 0.02 * A[f]))) for (let k = m.FO[f]; k < m.FO[f + 1]; k++) tight.add(m.FV[k])
      if (!tight.size) break
      for (const v of tight) size[v] *= 0.85
      // Sin un escalón entre lo que se afina y lo de al lado
      for (const k of m.edges().keys()) { const [a, b] = m.edgeFromKey(k), d = v3.dist(m.vert(a), m.vert(b)); if (tight.has(a) || tight.has(b)) { if (size[a] > size[b] + d) size[a] = size[b] + d; else if (size[b] > size[a] + d) size[b] = size[a] + d } }
      place()
    }
    for (let v = 0; v < nv; v++) if (size[v] < full[v] * (1 - 1e-9)) thinned++
  }
  // Las de fuera primero, con sus vértices; las de dentro, del revés, detrás; y el canto
  const rim: number[] = [], owner: number[] = [], sides: number[] = [], turns = new Map<number, number>()
  if (o.rim && open) {
    const { a, b, one, many } = m.edges().flat()
    // El lado de su cara en el que está cada arista abierta, en el orden de las caras
    for (let e = 0; e < a.length; e++) if (many[e] === 1) { const s = m.FO[one[e]], t = m.FO[one[e] + 1]; for (let k = s; k < t; k++) { const u = m.FV[k], v = m.FV[k + 1 < t ? k + 1 : s]; if ((u === a[e] && v === b[e]) || (u === b[e] && v === a[e])) { sides.push(k); break } } }
    sides.sort((x, y) => x - y)
    for (let i = 0, f = 0; i < sides.length; i++) { const k = sides[i]; while (m.FO[f + 1] <= k) f++; const u = m.FV[k], v = m.FV[k + 1 < m.FO[f + 1] ? k + 1 : m.FO[f]]; rim.push(v, u, u + nv, v + nv); owner.push(f); turns.set(u, (turns.get(u) ?? 0) + 1) }
  }
  const all = new Int32Array(corners * 2 + rim.length), ends = new Int32Array(nf * 2 + owner.length + 1), regions = [...m.regions], name = (s: string): number => { const i = regions.indexOf(s); return i >= 0 ? i : regions.push(s) - 1 }, inner = name("inner"), edge = name("rim"), FR = new Int32Array(ends.length - 1), FM = new Int32Array(ends.length - 1)
  all.set(m.FV)
  for (let f = 0; f < nf; f++) {
    const a = m.FO[f], b = m.FO[f + 1]
    for (let k = a; k < b; k++) all[corners + k] = m.FV[a + b - 1 - k] + nv
    ends[f + 1] = b
    ends[nf + f + 1] = corners + b
    FR[f] = m.FR[f]
    FR[nf + f] = inner
    FM[f] = FM[nf + f] = m.FM[f]
  }
  all.set(rim, corners * 2)
  owner.forEach((f, i) => { ends[nf * 2 + i + 1] = corners * 2 + 4 * (i + 1); FR[nf * 2 + i] = edge; FM[nf * 2 + i] = m.FM[f] })
  // Lo apuntado del redondeo vale para la cara de fuera
  let soft: Float32Array | undefined
  if (m.soft) { soft = new Float32Array(all.length * 3); soft.set(m.soft) }
  const tag = (l: Int32Array): Uint16Array | Int32Array => (l.some((x) => x > 65535) ? l : Uint16Array.from(l))
  // Por un vértice en el que se tocan dos bordes pasarían cuatro caras del canto
  return { mesh: new PolyMesh(P, ends, all, tag(FR), tag(FM), regions, soft), closed: !open || (o.rim && ![...turns.values()].some((x) => x > 1)), thinned, least: thinned ? size.reduce((a, b) => Math.min(a, b), Infinity) : 0 }
}

/** Paredes que se juntan tres o más en una arista (un tabique contra otro): cada una con su grosor, y después fundidas. */
function joinedWalls(m: PolyMesh, o: Thick): Thickened {
  const keys = new Set<number>(), { a, b, many } = m.edges().flat(), home = new Map<string, number>()
  for (let e = 0; e < a.length; e++) if (many[e] > 2) keys.add(m.edgeKey(a[e], b[e]))
  for (let v = 0; v < m.nv; v++) home.set(m.vert(v).join(), v)
  const apart = fine().rip(m, keys).mesh, r = thicken(apart, { ...o, thickness: (v) => o.thickness(home.get(apart.vert(v).join()) ?? v) }), whole = r.mesh.edges().tally.open ? null : fusePieces(r.mesh)
  const mesh = whole ?? r.mesh, t = mesh.edges().tally
  return { ...r, mesh, closed: !t.open && !t.crowded }
}
