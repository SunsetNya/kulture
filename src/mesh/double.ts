// Superficie dos veces en el mismo sitio, y bordes que casan sin estar cosidos. Lo dejan una extrusión que se hunde a ras de otra cara, dos mitades pegadas
// por una pared, o un modelo de fuera con caras repetidas: se ve a rayas, y ni un bisel ni una booleana saben qué hacer con ello.

import { v3 } from "../math/vec.ts"
import { loopsMinus } from "./boolean.ts"
import { weld } from "./edit.ts"
import { MeshBuilder, PolyMesh } from "./mesh.ts"
import type { P2 } from "./outline.ts"
import { loose } from "./pieces.ts"
import { fillRim } from "./planar.ts"
import { lazily } from "../core/lazy.ts"

const tangle = lazily(import.meta.url)<typeof import("./tangle.ts")>("./tangle.ts")

/**
 * Cose los bordes abiertos que casan: los puntos de borde que están en el mismo sitio pasan a ser uno, y el que cae en mitad de un lado de otro borde lo
 * parte. Lo que no es borde no se toca. `tol`: a cuánto están juntos, en metros.
 */
export function stitch(m: PolyMesh, tol: number): { mesh: PolyMesh; sewn: number } {
  const was = m.edges().tally
  if (!was.open) return { mesh: m, sewn: 0 }
  const rim = new Uint8Array(m.nv)
  for (const [a, b] of rimOf(m)) rim[a] = rim[b] = 1
  const mesh = spliced(weld(m, tol, rim).mesh, tol), now = mesh.edges().tally
  return now.open < was.open && now.crowded <= was.crowded ? { mesh, sewn: was.open - now.open } : { mesh: m, sewn: 0 }
}
/** Los lados abiertos: sus puntas y su cara. */
function rimOf(m: PolyMesh): [number, number, number][] {
  const out: [number, number, number][] = []
  for (const [k, f] of m.edges()) if (f.length === 1) { const [a, b] = m.edgeFromKey(k); out.push([a, b, f[0]]) }
  return out
}
/** Los puntos de borde que caen en mitad de un lado abierto, metidos en él. */
function spliced(m: PolyMesh, tol: number): PolyMesh {
  const { P } = m, rim = rimOf(m)
  if (!rim.length) return m
  const { min, max } = m.bbox(), long = [0, 1, 2].reduce((a, k) => (max[k] - min[k] > max[a] - min[a] ? k : a), 0), at = (v: number): number => P[v * 3 + long], list = [...new Set(rim.flatMap(([a, b]) => [a, b]))].sort((a, b) => at(a) - at(b)), extra = new Map<string, number[]>()
  /** Por dónde empiezan, en la lista, los que pasan de una altura. */
  const from = (x: number): number => { let lo = 0, hi = list.length; while (lo < hi) { const h = (lo + hi) >> 1; if (at(list[h]) < x) lo = h + 1; else hi = h } return lo }
  for (const [a, b, f] of rim) {
    const p = m.vert(a), d = v3.sub(m.vert(b), p), l = v3.len(d), hits: [number, number][] = []
    if (l <= 2 * tol) continue
    for (let i = from(Math.min(at(a), at(b)) - tol), end = Math.max(at(a), at(b)) + tol; i < list.length && at(list[i]) <= end; i++) {
      const v = list[i], x = P[v * 3] - p[0], y = P[v * 3 + 1] - p[1], z = P[v * 3 + 2] - p[2], t = (x * d[0] + y * d[1] + z * d[2]) / (l * l)
      if (t * l > tol && (1 - t) * l > tol && Math.hypot(x - d[0] * t, y - d[1] * t, z - d[2] * t) <= tol) hits.push([t, v])
    }
    if (hits.length) extra.set(`${f}:${a},${b}`, hits.sort((x, y) => x[0] - y[0]).map((h) => h[1]))
  }
  if (!extra.size) return m
  const b = new MeshBuilder(), touched = new Set([...extra.keys()].map((k) => +k.split(":")[0]))
  b.appendVertices(m)
  for (let f = 0; f < m.nf; f++) {
    if (!touched.has(f)) { b.copyFace(m, f); continue }
    b.face(m.face(f).flatMap((x, i, v) => { const y = v[(i + 1) % v.length]; return [x, ...(extra.get(`${f}:${x},${y}`) ?? extra.get(`${f}:${y},${x}`)?.toReversed() ?? [])] }), m.regionOf(f), m.FM[f])
  }
  return b.build()
}

/**
 * Quita lo que está dos veces dentro de una misma pieza: donde dos caras van espalda con espalda en el mismo sitio no hay nada en medio, y se van las dos por
 * esa parte; lo que sobre de cada una se queda con su región y su material. Devuelve los metros cuadrados que ha quitado (0: ninguno, y la misma malla) y de qué
 * cara sale cada una. `between`: solo entre piezas sueltas, el hueco de una y su tapa de fuera; hay que mirarlo antes de volver nada hacia fuera.
 */
export function peel(m: PolyMesh, between = false): { mesh: PolyMesh; area: number; from?: Int32Array } {
  const twice = tangle().tangleOf(m).doubled
  if (!twice) return { mesh: m, area: 0 }
  const { min, max } = m.bbox(), size = v3.dist(min, max), over = new Map<number, number[]>(), N = m.faceNormals(), of = between ? loose(m).of : null
  for (const [f, g] of twice.pairs) if ((!of || of[f] !== of[g]) && N[f * 3] * N[g * 3] + N[f * 3 + 1] * N[g * 3 + 1] + N[f * 3 + 2] * N[g * 3 + 2] < 0) for (const [x, y] of [[f, g], [g, f]]) { const l = over.get(x); if (l) l.push(y); else over.set(x, [y]) }
  if (!over.size) return { mesh: m, area: 0 }
  const b = new MeshBuilder(), cut = new Map<number, number[][]>(), fresh = new Map<string, number>()
  b.appendVertices(m)
  for (const [f, l] of over) {
    // En su plano, medido desde su primera esquina y con ella de tamaño uno: el recorte redondea a partir de la octava cifra
    const o = m.vert(m.FV[m.FO[f]]), n = m.faceNormal(f), X = v3.norm(v3.cross(Math.abs(n[0]) < 0.8 ? [1, 0, 0] : [0, 1, 0], n)), Y = v3.cross(n, X), own = m.face(f), wide = own.reduce((s, v) => Math.max(s, v3.dist(m.vert(v), o)), 0) || 1
    const flat = (v: number): P2 => { const d = v3.sub(m.vert(v), o); return [v3.dot(d, X) / wide, v3.dot(d, Y) / wide] }, known = [...new Set([...own, ...l.flatMap((g) => m.face(g))])], spots = known.map(flat)
    const rest = loopsMinus([own.map(flat)], l.map((g) => m.face(g).map(flat).reverse()))
    if (!rest) return { mesh: m, area: 0 }
    const place = new Map<number, P2>(), name = (p: P2): number => {
      let best = -1, least = 3e-7
      spots.forEach((q, i) => { const d = Math.hypot(p[0] - q[0], p[1] - q[1]); if (d < least) { least = d; best = i } })
      if (best >= 0) { place.set(known[best], spots[best]); return known[best] }
      const at = v3.add(o, v3.add(v3.scale(X, p[0] * wide), v3.scale(Y, p[1] * wide))), key = at.map((x) => Math.round(x / (size * 1e-6))).join()
      let v = fresh.get(key)
      if (v === undefined) fresh.set(key, (v = b.vertex(at)))
      place.set(v, p)
      return v
    }
    const loops = rest.map((r) => r.map(name).filter((v, i, a) => v !== a[(i + 1) % a.length])).filter((r) => r.length > 2)
    if (!loops.length) { cut.set(f, []); continue }
    const made = loops.length === 1 ? loops : fillRim(loops.flatMap((r) => r.map((v, i) => [v, r[(i + 1) % r.length]] as [number, number])), (v) => place.get(v)!)
    if (!made) return { mesh: m, area: 0 }
    cut.set(f, made)
  }
  for (let f = 0; f < m.nf; f++) { const l = cut.get(f); if (!l) b.copyFace(m, f); else for (const v of l) b.face(v, m.regionOf(f), m.FM[f]) }
  // Mientras se cose, cada cara lleva por región el número de la que sale
  const raw = b.build(), source: number[] = []
  for (let f = 0; f < m.nf; f++) for (let n = cut.get(f)?.length ?? 1; n > 0; n--) source.push(f)
  if (!raw.nf || source.length !== raw.nf) return { mesh: m, area: 0 }
  const marked = new PolyMesh(raw.P, raw.FO, raw.FV, Int32Array.from(source.keys(), (i) => i + 1), raw.FM, ["", ...source.map(String)], raw.soft), sewn = stitch(marked, size * 1e-6).mesh, from = Int32Array.from(sewn.FR, (r) => +sewn.regions[r])
  const mesh = new PolyMesh(sewn.P, sewn.FO, sewn.FV, from.map((f) => m.FR[f]), sewn.FM, m.regions, sewn.soft), was = m.edges().tally, now = mesh.edges().tally
  return now.open <= was.open && now.crowded <= was.crowded ? { mesh, area: m.area() - mesh.area(), from } : { mesh: m, area: 0 }
}
