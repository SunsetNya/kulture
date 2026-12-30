// Corte en anillo: de una arista se pasa a la de enfrente en cada cuadro que cruza, y todas las del anillo se parten
// a la misma altura. Donde el anillo se acaba (un triángulo, un polígono, un borde) la cara gana un vértice en ese lado,
// así que nunca quedan cosidos a medias. Dos anillos que se cruzan parten el cuadro en una rejilla.

import { type Vec3, v3 } from "../math/vec.ts"
import { KultureError } from "../core/errors.ts"
import { MeshBuilder, type PolyMesh } from "./mesh.ts"

export type LoopCutOptions = {
  /** Dónde se corta cada arista: de 0 a 1 entre sus dos extremos. */
  at?: number[]
  /** O a cuántos metros: positivo desde el extremo 0, negativo desde el otro. */
  metres?: number[]
  /** Regiones de las franjas, del extremo 0 al 1. */
  bands?: string[]
  /** Seguir la curva de la superficie en vez de partir en línea recta. */
  round?: boolean
  /** Cuánto se sacan (o se hunden, en negativo) los anillos nuevos, en metros. */
  push?: number
}

export type Ring = {
  /** Aristas partidas. */
  edges: number
  /** Da la vuelta entera. */
  closed: boolean
  /** Centro de cada extremo, el 0 y el 1. */
  ends: [Vec3, Vec3]
  /** Eje que separa los extremos, o null si van de dentro afuera. */
  axis: number | null
  /** Largo de su arista más corta. */
  shortest: number
}

/** Una arista que se parte, orientada: de `a` (extremo 0) a `b` (extremo 1). */
type Cut = { a: number; b: number; ring: number }

/** Los anillos que pasan por unas aristas, cada uno con sus aristas orientadas en el mismo sentido. */
function trace(m: PolyMesh, seeds: Iterable<number>): { cuts: Map<number, Cut>; rings: Ring[]; twisted: boolean } {
  const edges = m.edges(), cuts = new Map<number, Cut>(), rings: Ring[] = []
  let twisted = false
  for (const seed of seeds) {
    if (cuts.has(seed)) continue
    const ring = rings.length, [a, b] = m.edgeFromKey(seed), mine = [seed]
    let whole = true, quads = 0
    cuts.set(seed, { a, b, ring })
    for (let q = 0; q < mine.length; q++) {
      const { a, b } = cuts.get(mine[q])!, faces = edges.get(mine[q])!
      if (faces.length !== 2) whole = false
      for (const f of faces) {
        const v = m.face(f)
        if (v.length !== 4) {
          whole = false
          continue
        }
        quads++
        // La de enfrente, con cada extremo al lado del suyo
        const i = v.indexOf(a), a2 = v[(i + 1) % 4] === b ? v[(i + 3) % 4] : v[(i + 1) % 4], b2 = v[(i + 2) % 4], key = m.edgeKey(a2, b2), old = cuts.get(key)
        if (old) {
          if (old.a !== a2) twisted = true
          continue
        }
        cuts.set(key, { a: a2, b: b2, ring })
        mine.push(key)
      }
    }
    if (!quads) {
      // Aislada entre triángulos o polígonos: ahí no hay anillo
      cuts.delete(seed)
      continue
    }
    // El extremo 0 es el de menor coordenada; si las aristas apuntan en corro (un aro, una tapa), el de dentro
    let sum: Vec3 = [0, 0, 0], total = 0, shortest = Infinity, ends: [Vec3, Vec3] = [[0, 0, 0], [0, 0, 0]]
    for (const k of mine) {
      const c = cuts.get(k)!, p = m.vert(c.a), q = m.vert(c.b), l = v3.dist(p, q)
      sum = v3.add(sum, v3.sub(q, p))
      total += l
      shortest = Math.min(shortest, l)
      ends = [v3.add(ends[0], v3.scale(p, 1 / mine.length)), v3.add(ends[1], v3.scale(q, 1 / mine.length))]
    }
    const big = [0, 1, 2].reduce((x, k) => (Math.abs(sum[k]) > Math.abs(sum[x]) + 1e-9 * total ? k : x), 0), middle = v3.lerp(ends[0], ends[1], 0.5)
    const far = (end: "a" | "b"): number => mine.reduce((s, k) => s + v3.dist(m.vert(cuts.get(k)![end]), middle), 0), axis = v3.len(sum) > 0.2 * total ? big : null
    if (axis === null ? far("a") > far("b") : sum[axis] < 0) {
      for (const k of mine) {
        const c = cuts.get(k)!
        cuts.set(k, { ...c, a: c.b, b: c.a })
      }
      ends.reverse()
    }
    rings.push({ edges: mine.length, closed: whole, ends, axis, shortest })
  }
  return { cuts, rings, twisted }
}

export function loopCut(m: PolyMesh, seeds: Iterable<number>, o: LoopCutOptions): { mesh: PolyMesh; rings: Ring[]; faces: number; /** De qué cara sale cada una. */ from: number[] } {
  const { cuts, rings, twisted } = trace(m, seeds)
  if (!rings.length) return { mesh: m, rings, faces: 0, from: Array.from({ length: m.nf }, (_, f) => f) }
  // Las posiciones, siempre del extremo 0 al 1
  const metres = o.metres && [...o.metres.filter((d) => d >= 0).sort((x, y) => x - y), ...o.metres.filter((d) => d < 0).sort((x, y) => x - y)]
  const fixed = [...(o.at ?? [0.5])].sort((x, y) => x - y)
  const spots = (length: number): number[] => (metres ? metres.map((d) => (d >= 0 ? d / length : 1 + d / length)) : fixed)
  if (metres) {
    const short = Math.min(...rings.map((r) => r.shortest)), t = spots(short), need = Math.max(...metres, 0) - Math.min(...metres, 0)
    if (t.some((x, i) => !(x > 1e-6 && x < 1 - 1e-6 && (!i || x > t[i - 1] + 1e-6))))
      throw new KultureError("bad_params", `No caben esos cortes: la arista más corta del anillo mide ${Number(short.toPrecision(3))} m y hacen falta más de ${Number(need.toPrecision(3))}.`, { path: "distance", hint: "Usa distancias menores, o `at` con proporciones de 0 a 1." })
  }
  if (twisted && spots(1).some((t, i, all) => Math.abs(t + all[all.length - 1 - i] - 1) > 1e-6))
    throw new KultureError("bad_params", "El anillo vuelve del revés, como una cinta de Möbius: solo se puede cortar por sitios simétricos.", { hint: "Usa at: 0.5, o parejas como [0.2, 0.8]." })

  const out = new MeshBuilder(), made = new Map<number, { ids: number[]; at: number[]; raw: Vec3[] }>()
  out.appendVertices(m)
  const [first, around] = m.vertexFaces(), edges = m.edges()
  for (const [key, c] of cuts) {
    const A = m.vert(c.a), B = m.vert(c.b), t = spots(v3.dist(A, B)), sides = edges.get(key)!.filter((f) => m.faceSize(f) === 4).map((f) => m.faceNormal(f))
    let P = t.map((x) => v3.lerp(A, B, x))
    if (o.round) {
      // La curva que sale tangente a la superficie en los dos extremos (la de los triángulos PN de Vlachos). Las
      // caras del otro lado de un canto vivo no cuentan
      const normal = (v: number): Vec3 => {
        let n: Vec3 = [0, 0, 0]
        for (let i = first[v]; i < first[v + 1]; i++) {
          const fn = m.faceNormal(around[i])
          if (sides.some((s) => v3.dot(s, fn) > 0.5)) n = v3.add(n, v3.scale(fn, m.faceArea(around[i])))
        }
        return v3.norm(n)
      }
      const pull = (p: Vec3, q: Vec3, n: Vec3): Vec3 => {
        const d = v3.scale(v3.sub(q, p), 1 / 3)
        return v3.add(p, v3.sub(d, v3.scale(n, v3.dot(d, n))))
      }
      const c1 = pull(A, B, normal(c.a)), c2 = pull(B, A, normal(c.b))
      P = t.map((x) => {
        const y = 1 - x
        return v3.add(v3.add(v3.scale(A, y * y * y), v3.scale(c1, 3 * y * y * x)), v3.add(v3.scale(c2, 3 * y * x * x), v3.scale(B, x * x * x)))
      })
    }
    const raw = P
    if (o.push) {
      // Por la bisectriz, lo justo para que cada cara se separe esa distancia
      const n = v3.norm(sides.reduce(v3.add, [0, 0, 0] as Vec3)), move = v3.scale(n, o.push / Math.max(0.25, v3.dot(n, sides[0])))
      P = P.map((p) => v3.add(p, move))
    }
    made.set(key, { ids: P.map((p) => out.vertex(p)), at: t, raw })
  }

  let faces = 0
  const from: number[] = []
  for (let f = 0; f < m.nf; f++) {
    const v = m.face(f), n = v.length, region = m.regionOf(f), slot = m.FM[f]
    /** Los vértices nuevos del lado i (o del que va de p a q), en ese sentido, y su posición de 0 a 1. */
    const along = (p: number, q: number): { ids: number[]; at: number[]; raw: Vec3[] } => {
      const key = m.edgeKey(p, q), c = cuts.get(key), e = made.get(key)
      if (!c || !e) return { ids: [], at: [], raw: [] }
      return c.a === p ? e : { ids: [...e.ids].reverse(), at: e.at.map((x) => 1 - x).reverse(), raw: [...e.raw].reverse() }
    }
    const sides = v.map((p, i) => along(p, v[(i + 1) % n]))
    if (!sides.some((s) => s.ids.length)) {
      if (out.copyFace(m, f) >= 0) from.push(f)
      continue
    }
    if (n !== 4) {
      if (out.face(v.flatMap((p, i) => [p, ...sides[i].ids]), region, slot) >= 0) from.push(f)
      continue
    }
    // Rejilla: de v0 a v1 por abajo y de v3 a v2 por arriba; de v0 a v3 por la izquierda y de v1 a v2 por la derecha
    const low = sides[0], high = along(v[3], v[2]), left = along(v[0], v[3]), right = sides[1], nu = low.ids.length + 1, nw = left.ids.length + 1
    const grid = [[v[0], ...low.ids, v[1]], ...left.ids.map((id, j) => [id, ...low.ids.map((_, i) => inner(i, j)), right.ids[j]]), [v[3], ...high.ids, v[2]]]
    function inner(i: number, j: number): number {
      // Donde se cruzan las dos líneas, siguiendo la curva de los cuatro lados (parche de Coons), y desde ahí el empujón:
      // sacado de los lados ya empujados, el cruce saldría el doble
      let u = low.at[i], w = left.at[j]
      for (let k = 0; k < 4; k++) {
        u = low.at[i] + (high.at[i] - low.at[i]) * w
        w = left.at[j] + (right.at[j] - left.at[j]) * u
      }
      const corners = v3.lerp(v3.lerp(m.vert(v[0]), m.vert(v[1]), u), v3.lerp(m.vert(v[3]), m.vert(v[2]), u), w)
      const p = v3.sub(v3.add(v3.lerp(low.raw[i], high.raw[i], w), v3.lerp(left.raw[j], right.raw[j], u)), corners)
      return out.vertex(o.push ? v3.add(p, v3.scale(m.faceNormal(f), o.push)) : p)
    }
    // La franja de cada trozo, contada desde el extremo 0 de su anillo
    const c0 = cuts.get(m.edgeKey(v[0], v[1])), c1 = cuts.get(m.edgeKey(v[0], v[3])), byU = !!c0 && (!c1 || c0.ring <= c1.ring)
    for (let j = 0; j < nw; j++)
      for (let i = 0; i < nu; i++) {
        const band = byU ? (c0!.a === v[0] ? i : nu - 1 - i) : c1!.a === v[0] ? j : nw - 1 - j
        if (out.face([grid[j][i], grid[j][i + 1], grid[j + 1][i + 1], grid[j + 1][i]], o.bands?.[band] ?? region, slot) >= 0) from.push(f)
      }
    faces += nu * nw - 1
  }
  return { mesh: out.build(), rings, faces, from }
}
