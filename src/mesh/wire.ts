// De una malla, su jaula: una barra por arista y un nudo donde se juntan. Rejas, celosías, cestas, bombillas, estructuras.
//
// Cada barra acaba en un anillo a la misma distancia de su nudo que las demás. Así todos los puntos de un nudo están en una esfera, y su
// envoltura convexa (menos los propios anillos, que son caras suyas) lo cierra justo: el resultado es un sólido, sin booleanas.

import { type Vec3, v3 } from "../math/vec.ts"
import { KultureError } from "../core/errors.ts"
import { MeshBuilder, type PolyMesh } from "./mesh.ts"

/** Los triángulos de la envoltura convexa de unos puntos que están todos en una esfera (tres índices cada uno, mirando hacia fuera). */
function hullOf(points: readonly Vec3[]): number[][] {
  // Un pelo distintos entre sí: los de un anillo están en un mismo plano, y sin eso no se sabría por dónde cortarlo
  const P = points.map((p, i) => v3.scale(p, 1 + 1e-6 * ((i * 0.6180339887) % 1))), n = P.length
  const side = (a: number, b: number, c: number, d: number): number => v3.dot(v3.cross(v3.sub(P[b], P[a]), v3.sub(P[c], P[a])), v3.sub(P[d], P[a]))
  let a = 0, b = 1, c = -1, d = -1, best = 0
  for (let i = 1; i < n; i++) if (v3.dist(P[0], P[i]) > v3.dist(P[0], P[b])) b = i
  for (let i = 1; i < n; i++) { const s = i === b ? 0 : v3.len(v3.cross(v3.sub(P[b], P[a]), v3.sub(P[i], P[a]))); if (s > best) (best = s), (c = i) }
  if (c < 0) return []
  best = 0
  for (let i = 1; i < n; i++) { const s = i === b || i === c ? 0 : Math.abs(side(a, b, c, i)); if (s > best) (best = s), (d = i) }
  if (d < 0) return []
  if (side(a, b, c, d) > 0) [b, c] = [c, b]
  let faces: [number, number, number][] = [[a, b, c], [a, c, d], [a, d, b], [b, d, c]]
  for (let i = 0; i < n; i++) {
    if (i === a || i === b || i === c || i === d) continue
    const seen = faces.filter((f) => side(f[0], f[1], f[2], i) > 0)
    if (!seen.length) continue
    // El borde de lo que ve el punto: las aristas que solo tiene una de esas caras
    const edges = new Set(seen.flatMap((f) => [0, 1, 2].map((k) => f[k] * n + f[(k + 1) % 3])))
    faces = faces.filter((f) => !seen.includes(f))
    for (const e of edges) {
      const u = Math.floor(e / n), v = e % n
      if (!edges.has(v * n + u)) faces.push([u, v, i])
    }
  }
  return faces
}

export type Bars = {
  /** Lo que miden de lado a lado. */
  thickness: number
  /** Lados de cada barra: 4, cuadradas; de 8 en adelante se ven redondas. */
  sides: number
  /** Qué aristas; sin decirlo, todas. */
  keys?: ReadonlySet<number>
}

/** La jaula de una malla. Regiones: `wire` las barras y `wire.joint` los nudos. */
export function wireframe(m: PolyMesh, { thickness, sides, keys }: Bars): PolyMesh {
  const all = m.edges(), list = [...(keys ?? all.keys())].filter((k) => all.has(k)), N = m.faceNormals()
  if (list.length * sides * 2 > 1_500_000) throw new KultureError("too_heavy", `Una jaula de ${list.length} barras de ${sides} lados pasaría de ${Math.round((list.length * sides * 2) / 1e6)} millones de vértices.`, { path: "sides", hint: "Baja `sides`, elige menos aristas con `edges` o reduce la malla antes (decimate)." })
  // De lado a lado son `thickness`: el radio llega hasta las esquinas
  const r = thickness / 2 / Math.cos(Math.PI / sides), out = new MeshBuilder()
  type End = { edge: number; dir: Vec3 }
  const at = new Map<number, End[]>(), bars = list.map((key, e) => {
    const [a, b] = m.edgeFromKey(key), d = v3.sub(m.vert(b), m.vert(a)), long = v3.len(d), dir = v3.norm(d), faces = all.get(key)!
    if (long < 1e-12) return null
    for (const [v, way] of [[a, dir], [b, v3.neg(dir)]] as [number, Vec3][]) at.has(v) ? at.get(v)!.push({ edge: e, dir: way }) : at.set(v, [{ edge: e, dir: way }])
    // Un lado plano, mirando a donde mira la superficie
    const sum = faces.reduce((s, f) => v3.add(s, [N[f * 3], N[f * 3 + 1], N[f * 3 + 2]]), [0, 0, 0] as Vec3), flat = v3.sub(sum, v3.scale(dir, v3.dot(sum, dir))), up = v3.len(flat) > 1e-6 ? v3.norm(flat) : v3.norm(v3.cross(dir, Math.abs(dir[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0])), right = v3.cross(dir, up)
    const ring = Array.from({ length: sides }, (_, k): Vec3 => { const f = (2 * Math.PI * (k + 0.5)) / sides; return v3.add(v3.scale(up, Math.cos(f)), v3.scale(right, Math.sin(f))) })
    return { a, b, dir, long, ring, slot: m.FM[faces[0]], ends: [[], []] as [number[], number[]] }
  })
  for (const [v, ends] of at) {
    const p = m.vert(v), shortest = Math.min(...ends.map((e) => bars[e.edge]!.long))
    let least = Math.PI
    for (let i = 0; i < ends.length; i++) for (let j = i + 1; j < ends.length; j++) least = Math.min(least, Math.acos(Math.max(-1, Math.min(1, v3.dot(ends[i].dir, ends[j].dir)))))
    // Lo bastante lejos para que ningún anillo se meta en el de al lado; si la barra es corta, más finos
    const open = Math.tan(Math.max(0.03, least) / 2) / 1.1, far = ends.length < 2 ? 0 : Math.min(Math.max(0.3 * r, r / open), 0.45 * shortest), thin = ends.length < 2 ? r : Math.min(r, far * open)
    const rings = ends.map(({ edge, dir }) => {
      const bar = bars[edge]!, start = bar.a === v && v3.dot(dir, bar.dir) > 0, spots = bar.ring.map((o) => v3.add(v3.scale(dir, far), v3.scale(o, thin))), ids = spots.map((q) => out.vertex(v3.add(p, q)))
      bar.ends[start ? 0 : 1] = ids
      // Visto desde el nudo, el anillo de su principio gira al revés que el de su final
      return { ids, spots, start, slot: bar.slot }
    })
    const cap = (): void => { for (const { ids, start, slot } of rings) out.face(start ? [...ids].reverse() : ids, "wire", slot) }
    if (ends.length < 2) { cap(); continue }
    const owner = rings.flatMap((x, i) => x.ids.map(() => i)), ids = rings.flatMap((x) => x.ids), skin = hullOf(rings.flatMap((x) => x.spots)).filter((t) => !(owner[t[0]] === owner[t[1]] && owner[t[1]] === owner[t[2]]))
    // ¿Encaja con todos los anillos? Si dos aristas van casi juntas puede no salir: entonces cada barra acaba en su tapa
    const has = new Set(skin.flatMap((t) => [0, 1, 2].map((k) => ids[t[k]] * 1e7 + ids[t[(k + 1) % 3]])))
    if (rings.every((x) => x.ids.every((id, k) => { const next = x.ids[(k + 1) % sides]; return has.has(x.start ? next * 1e7 + id : id * 1e7 + next) }))) for (const t of skin) out.face(t.map((i) => ids[i]), "wire.joint", rings[owner[t[0]]].slot)
    else cap()
  }
  for (const bar of bars) if (bar) {
    const [A, B] = bar.ends
    for (let k = 0; k < sides; k++) { const n = (k + 1) % sides; out.face([A[k], A[n], B[n], B[k]], "wire", bar.slot) }
  }
  return out.build()
}
