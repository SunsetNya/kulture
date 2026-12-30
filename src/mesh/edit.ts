// Herramientas de edición de malla. Todas reciben una malla (y una máscara de caras cuando aplica) y devuelven
// una malla NUEVA; nunca tocan la original. Las caras nuevas reciben regiones con nombre (`tag`) para que
// la IA pueda seguir trabajando sobre ellas en la siguiente operación.

import { type Vec3, type Mat4, v3, m4, hypot } from "../math/vec.ts"
import { MeshBuilder, PolyMesh, triangulateFace } from "./mesh.ts"
import { dropTwins } from "./cleanup.ts"
import { carried } from "./soft.ts"
import { type Compiled, compileWhere } from "./where.ts"
import { KultureError } from "../core/errors.ts"

export type FaceMask = Uint8Array

export const allFaces = (m: PolyMesh): FaceMask => new Uint8Array(m.nf).fill(1)
export const countMask = (mask: FaceMask): number => { let n = 0; for (let f = 0; f < mask.length; f++) n += mask[f]; return n }

/** Vértices usados por las caras de la máscara. */
export function maskVertices(m: PolyMesh, mask: FaceMask): Uint8Array {
  const used = new Uint8Array(m.nv)
  for (let f = 0; f < m.nf; f++) if (mask[f]) for (let k = m.FO[f]; k < m.FO[f + 1]; k++) used[m.FV[k]] = 1
  return used
}

/** Normal de cada vértice: media de las normales de sus caras (solo las de la máscara, si se da), ponderada por área. */
export function vertexNormals(m: PolyMesh, mask?: FaceMask): Float64Array {
  const N = new Float64Array(m.nv * 3)
  const FN = m.faceNormals()
  for (let f = 0; f < m.nf; f++) {
    if (mask && !mask[f]) continue
    const a = m.faceArea(f)
    for (let k = m.FO[f]; k < m.FO[f + 1]; k++) {
      const v = m.FV[k] * 3
      N[v] += FN[f * 3] * a
      N[v + 1] += FN[f * 3 + 1] * a
      N[v + 2] += FN[f * 3 + 2] * a
    }
  }
  for (let i = 0; i < N.length; i += 3) {
    const l = hypot(N[i], N[i + 1], N[i + 2])
    if (l > 1e-12) {
      N[i] /= l
      N[i + 1] /= l
      N[i + 2] /= l
    }
  }
  return N
}

/**
 * Hacia dónde y cuánto se mueve cada vértice para que todas sus caras (o las de la máscara) avancen un metro, cada una en su dirección. En una esquina
 * es más de un metro en diagonal: con la media de las normales, una pared de 10 cm se quedaría en la mitad. Tres números por vértice.
 */
export function evenNormals(m: PolyMesh, mask?: FaceMask): Float64Array {
  const D = new Float64Array(m.nv * 3), A = new Float64Array(m.nv * 6), FN = m.faceNormals(), first = new Int32Array(m.nv).fill(-1), bent = new Uint8Array(m.nv), P = m.P
  for (let f = 0; f < m.nf; f++) {
    if (mask && !mask[f]) continue
    const x = FN[f * 3], y = FN[f * 3 + 1], z = FN[f * 3 + 2], a = m.FO[f], n = m.FO[f + 1] - a
    for (let i = 0; i < n; i++) {
      // Cada cara pesa lo que abarca su esquina: partirla en dos no cambia nada
      const v = m.FV[a + i], p = m.FV[a + ((i + n - 1) % n)] * 3, q = m.FV[a + ((i + 1) % n)] * 3, o = v * 3
      const ux = P[p] - P[o], uy = P[p + 1] - P[o + 1], uz = P[p + 2] - P[o + 2], wx = P[q] - P[o], wy = P[q + 1] - P[o + 1], wz = P[q + 2] - P[o + 2]
      const w = Math.atan2(hypot(uy * wz - uz * wy, uz * wx - ux * wz, ux * wy - uy * wx), ux * wx + uy * wy + uz * wz) + 1e-9
      D[o] += w * x
      D[o + 1] += w * y
      D[o + 2] += w * z
      const s = v * 6
      A[s] += w * x * x
      A[s + 1] += w * x * y
      A[s + 2] += w * x * z
      A[s + 3] += w * y * y
      A[s + 4] += w * y * z
      A[s + 5] += w * z * z
      if (first[v] < 0) first[v] = f
      else if (!bent[v]) { const g = first[v] * 3; if (FN[g] * x + FN[g + 1] * y + FN[g + 2] * z < 1 - 1e-12) bent[v] = 1 }
    }
  }
  for (let v = 0; v < m.nv; v++) {
    if (first[v] < 0) continue
    const o = v * 3, q = v * 6
    if (!bent[v]) {
      const g = first[v] * 3
      D[o] = FN[g]
      D[o + 1] = FN[g + 1]
      D[o + 2] = FN[g + 2]
      continue
    }
    // El punto que mejor cumple con todas: mínimos cuadrados, tirando un pelo hacia la media donde sobra libertad
    const l = hypot(D[o], D[o + 1], D[o + 2]) || 1, xy = A[q + 1], xz = A[q + 2], yz = A[q + 4], e = 1e-9 * (A[q] + A[q + 3] + A[q + 5]), a = A[q] + e, d = A[q + 3] + e, g = A[q + 5] + e, more = 1 + e / l
    const c0 = D[o] * more, c1 = D[o + 1] * more, c2 = D[o + 2] * more, i0 = d * g - yz * yz, i1 = xz * yz - xy * g, i2 = xy * yz - xz * d, det = a * i0 + xy * i1 + xz * i2
    const r0 = (i0 * c0 + i1 * c1 + i2 * c2) / det, r1 = (i1 * c0 + (a * g - xz * xz) * c1 + (xy * xz - a * yz) * c2) / det, r2 = (i2 * c0 + (xy * xz - a * yz) * c1 + (a * d - xy * xy) * c2) / det
    // En un filo muy agudo la punta se iría lejísimos
    const s = Math.min(1, 4 / (hypot(r0, r1, r2) || 1))
    D[o] = Number.isFinite(r0) ? r0 * s : D[o] / l
    D[o + 1] = Number.isFinite(r1) ? r1 * s : D[o + 1] / l
    D[o + 2] = Number.isFinite(r2) ? r2 * s : D[o + 2] / l
  }
  return D
}

/**
 * Dos puntos casi pegados (la astilla que deja un corte) llevan direcciones algo distintas, y al alejarse más de lo que los separa se adelantan uno al otro: la
 * pared entre ellos sale doblada. Esos van juntos, con la dirección de en medio. Cambia `D`, lo que se mueve cada vértice por metro. `apart`: hasta cuánto
 * pueden diferir las de un grupo.
 */
export function keepOrder(m: PolyMesh, mask: FaceMask, D: Float64Array, distance: number, scale = 1, apart = 0.35): void {
  const { P, FO, FV } = m, up = new Map<number, number>(), root = (v: number): number => { let x = v; while (up.has(x)) x = up.get(x)!; return x }
  for (let round = 0; round < 8; round++) {
    let any = false
    for (let f = 0; f < m.nf; f++) if (mask[f]) for (let s = FO[f], e = FO[f + 1], k = s; k < e; k++) {
      const a = FV[k] * 3, b = FV[k + 1 < e ? k + 1 : s] * 3, x = P[b] - P[a], y = P[b + 1] - P[a + 1], z = P[b + 2] - P[a + 2], l2 = x * x + y * y + z * z
      if (scale * l2 + distance * ((D[b] - D[a]) * x + (D[b + 1] - D[a + 1]) * y + (D[b + 2] - D[a + 2]) * z) > 0.05 * scale * l2) continue
      const u = root(a / 3), v = root(b / 3)
      if (u !== v) { up.set(u, v); any = true }
    }
    if (!any) return
    const groups = new Map<number, number[]>()
    for (const v of new Set([...up.keys(), ...up.values()])) { const g = root(v), l = groups.get(g); if (l) l.push(v); else groups.set(g, [v]) }
    for (const l of groups.values()) {
      const way = [0, 1, 2].map((c) => l.reduce((t, v) => t + D[v * 3 + c], 0) / l.length)
      // Si miran a sitios muy distintos no es una astilla: es que no cabe tanto, y eso se dice aparte
      if (l.every((v) => Math.hypot(D[v * 3] - way[0], D[v * 3 + 1] - way[1], D[v * 3 + 2] - way[2]) < apart)) for (const v of l) for (let c = 0; c < 3; c++) D[v * 3 + c] = way[c]
    }
  }
}

/**
 * En una superficie redonda ya cortada, los puntos del corte caen en mitad de una faceta o en su arista, y con las normales de las caras cada uno saldría hacia
 * un lado: la pared, a rayas. Esos salen hacia donde se ve la curva, que va apuntado en la malla. Cambia `D`.
 */
export function followCurve(m: PolyMesh, mask: FaceMask, D: Float64Array): void {
  const { FO, FV, soft } = m, N = m.faceNormals(), sum = new Map<number, Vec3 | null>()
  if (!soft) return
  for (let f = 0; f < m.nf; f++) if (mask[f]) for (let k = FO[f]; k < FO[f + 1]; k++) {
    const x = soft[k * 3], y = soft[k * 3 + 1], z = soft[k * 3 + 2], v = FV[k], had = sum.get(v)
    if (!x && !y && !z) continue
    // Si se ven miradas distintas (un canto vivo) o está lejos de su cara, se queda como estaba
    const l = had && hypot(had[0], had[1], had[2])
    if (had === null || x * N[f * 3] + y * N[f * 3 + 1] + z * N[f * 3 + 2] < 0.94 || (had && x * had[0] + y * had[1] + z * had[2] < 0.995 * l!)) sum.set(v, null)
    else sum.set(v, had ? [had[0] + x, had[1] + y, had[2] + z] : [x, y, z])
  }
  for (const [v, n] of sum) if (n) { const l = hypot(n[0], n[1], n[2]); for (let c = 0; c < 3; c++) D[v * 3 + c] = n[c] / l }
}

/** Aristas dirigidas del borde de una selección: [a, b, cara] tal que la cara seleccionada recorre a→b. */
export function selectionBoundary(m: PolyMesh, mask: FaceMask): [number, number, number][] {
  const edges = m.edges()
  const out: [number, number, number][] = []
  for (let f = 0; f < m.nf; f++) {
    if (!mask[f]) continue
    const a0 = m.FO[f], b0 = m.FO[f + 1]
    for (let k = a0; k < b0; k++) {
      const a = m.FV[k], b = m.FV[k + 1 < b0 ? k + 1 : a0]
      const faces = edges.get(m.edgeKey(a, b))!
      let inner = false
      for (const g of faces) if (g !== f && mask[g]) inner = true
      if (!inner) out.push([a, b, f])
    }
  }
  return out
}

// ------------------------------------------------------------------ extruir

/**
 * Extruye caras.
 * mode "region": las caras seleccionadas se mueven juntas (como un bloque) y se crean paredes en su borde.
 * mode "individual": cada cara sale por separado a lo largo de su normal.
 * Caras nuevas: `${tag}.side`. Las caras extruidas conservan su región.
 */
export function extrudeFaces(
  m: PolyMesh,
  mask: FaceMask,
  opts: { distance?: number; direction?: Vec3; mode?: "region" | "individual"; tag?: string; scale?: number; /** Por dónde sale cada vértice, si no es por donde miran sus caras (tres números). */ ways?: Float64Array },
): PolyMesh {
  const distance = opts.distance ?? 0
  const tag = opts.tag ?? "extrude"
  const b = new MeshBuilder()
  b.appendVertices(m)
  const FN = m.faceNormals()

  if ((opts.mode ?? "region") === "individual") {
    for (let f = 0; f < m.nf; f++) {
      if (!mask[f]) {
        b.copyFace(m, f)
        continue
      }
      const verts = m.face(f)
      const n: Vec3 = opts.direction ? v3.norm(opts.direction) : [FN[f * 3], FN[f * 3 + 1], FN[f * 3 + 2]]
      const c = m.faceCenter(f)
      const s = opts.scale ?? 1
      if (s === 0) {
        // En punta: un solo vértice, y no una cara sin área
        const tip = b.vertex(v3.add(c, v3.scale(n, distance)))
        for (let i = 0; i < verts.length; i++) b.face([verts[i], verts[(i + 1) % verts.length], tip], `${tag}.side`, m.FM[f])
        continue
      }
      const nv = verts.map((v) => {
        const p = m.vert(v)
        const q = v3.add(c, v3.scale(v3.sub(p, c), s))
        return b.vertex(v3.add(q, v3.scale(n, distance)))
      })
      b.face(nv, m.regionOf(f), m.FM[f], m.softOf(f))
      for (let i = 0; i < verts.length; i++) {
        const j = (i + 1) % verts.length
        b.face([verts[i], verts[j], nv[j], nv[i]], `${tag}.side`, m.FM[f])
      }
    }
    return b.build()
  }

  // Región: un vértice nuevo por cada vértice de la selección
  const used = maskVertices(m, mask)
  const VN = opts.direction ? null : (opts.ways ?? evenNormals(m, mask))
  if (VN && !opts.ways) { followCurve(m, mask, VN); keepOrder(m, mask, VN, distance, opts.scale) }
  const dir = opts.direction ? v3.norm(opts.direction) : null
  // Centro de la selección, para la escala opcional
  let cx = 0, cy = 0, cz = 0, cn = 0
  for (let v = 0; v < m.nv; v++)
    if (used[v]) {
      cx += m.P[v * 3]
      cy += m.P[v * 3 + 1]
      cz += m.P[v * 3 + 2]
      cn++
    }
  const center: Vec3 = cn ? [cx / cn, cy / cn, cz / cn] : [0, 0, 0]
  const s = opts.scale ?? 1
  const map = new Int32Array(m.nv).fill(-1)
  for (let v = 0; v < m.nv; v++) {
    if (!used[v]) continue
    const p = m.vert(v)
    const n: Vec3 = dir ?? [VN![v * 3], VN![v * 3 + 1], VN![v * 3 + 2]]
    const q = s === 1 ? p : v3.add(center, v3.scale(v3.sub(p, center), s))
    map[v] = b.vertex(v3.add(q, v3.scale(n, distance)))
  }
  for (let f = 0; f < m.nf; f++) {
    if (!mask[f]) b.copyFace(m, f)
    else b.face(m.face(f).map((v) => map[v]), m.regionOf(f), m.FM[f], m.softOf(f))
  }
  for (const [a, c, f] of selectionBoundary(m, mask)) b.face([a, c, map[c], map[a]], `${tag}.side`, m.FM[f])
  return b.build()
}

// ------------------------------------------------------------------ subdividir

/**
 * Subdivisión Catmull-Clark: cada cara se parte en quads y la forma se redondea.
 * `simple: true` solo parte las caras, sin redondear. Los bordes abiertos conservan su contorno.
 * `crease`: aristas que siguen vivas, y durante cuántos niveles (Infinity, siempre): después se redondean, así que más niveles es un canto más ceñido.
 */
export function subdivide(m: PolyMesh, levels = 1, simple = false, crease?: ReadonlyMap<number, number>): PolyMesh {
  let mesh = m, sharp = crease
  for (let l = 0; l < levels; l++) {
    const next = subdivideOnce(mesh, simple, sharp?.size ? sharp : undefined)
    if (sharp?.size) {
      // Las dos mitades de cada arista siguen vivas un nivel menos. Los vértices de antes van primero, en su orden
      const half = new Map<number, number>()
      for (const [key, s] of sharp) {
        const mid = next.mids.get(key)
        if (mid !== undefined && s > 1) for (const v of mesh.edgeFromKey(key)) half.set(next.mesh.edgeKey(v, mid), s - 1)
      }
      sharp = half
    }
    mesh = next.mesh
  }
  return mesh
}

function subdivideOnce(m: PolyMesh, simple: boolean, crease?: ReadonlyMap<number, number>): { mesh: PolyMesh; mids: Map<number, number> } {
  const nv = m.nv, nf = m.nf
  const edges = m.edges()
  const P = m.P
  const b = new MeshBuilder()
  // 1. Puntos de cara
  const facePoint = new Float64Array(nf * 3)
  for (let f = 0; f < nf; f++) {
    const c = m.faceCenter(f)
    facePoint[f * 3] = c[0]
    facePoint[f * 3 + 1] = c[1]
    facePoint[f * 3 + 2] = c[2]
  }
  // 2. Vértices originales recolocados
  const sumF = new Float64Array(nv * 3), sumE = new Float64Array(nv * 3)
  const cntF = new Uint16Array(nv), cntE = new Uint16Array(nv)
  const boundarySum = new Float64Array(nv * 3)
  const boundaryCnt = new Uint8Array(nv)
  for (let f = 0; f < nf; f++)
    for (let k = m.FO[f]; k < m.FO[f + 1]; k++) {
      const v = m.FV[k]
      sumF[v * 3] += facePoint[f * 3]
      sumF[v * 3 + 1] += facePoint[f * 3 + 1]
      sumF[v * 3 + 2] += facePoint[f * 3 + 2]
      cntF[v]++
    }
  for (const [key, faces] of edges) {
    const [a, c] = m.edgeFromKey(key)
    const mx = (P[a * 3] + P[c * 3]) / 2, my = (P[a * 3 + 1] + P[c * 3 + 1]) / 2, mz = (P[a * 3 + 2] + P[c * 3 + 2]) / 2
    for (const v of [a, c]) {
      sumE[v * 3] += mx
      sumE[v * 3 + 1] += my
      sumE[v * 3 + 2] += mz
      cntE[v]++
      if (faces.length === 1) {
        boundarySum[v * 3] += mx
        boundarySum[v * 3 + 1] += my
        boundarySum[v * 3 + 2] += mz
        boundaryCnt[v]++
      }
    }
  }
  const smoothSpot = (v: number, p: Vec3): Vec3 => {
    const n = cntF[v]
    return [0, 1, 2].map((d) => (sumF[v * 3 + d] / n + (2 * sumE[v * 3 + d]) / cntE[v] + (n - 3) * p[d]) / n) as Vec3
  }
  // Las aristas vivas de cada vértice (los bordes ya van por su cuenta): sus otros extremos y lo vivas que son
  const kept = new Map<number, { to: number[]; s: number }>()
  if (crease && !simple) for (const [key, s] of crease) {
    if (!(s > 0) || edges.get(key)?.length !== 2) continue
    const [a, c] = m.edgeFromKey(key)
    for (const [v, u] of [[a, c], [c, a]]) {
      const k = kept.get(v)
      if (k) k.to.push(u), (k.s += Math.min(1, s))
      else kept.set(v, { to: [u], s: Math.min(1, s) })
    }
  }
  for (let v = 0; v < nv; v++) {
    const p: Vec3 = [P[v * 3], P[v * 3 + 1], P[v * 3 + 2]], k = kept.get(v), many = (k?.to.length ?? 0) + (boundaryCnt[v] >= 2 ? 2 : 0)
    if (simple || cntF[v] === 0) {
      b.vertex(p)
    } else if (k && many > 2) {
      // Una esquina donde se juntan tres o más: no se mueve
      const w = Math.min(1, k.s / k.to.length), soft = boundaryCnt[v] >= 2 ? p : smoothSpot(v, p)
      b.vertex(v3.lerp(soft, p, w))
    } else if (k && many === 2) {
      // Por el medio de una línea viva: solo cuentan sus dos vecinos en ella
      const [x, y] = k.to.map((u) => m.vert(u)), line = [0, 1, 2].map((d) => p[d] * 0.75 + (x[d] + y[d]) * 0.125) as Vec3
      b.vertex(v3.lerp(smoothSpot(v, p), line, Math.min(1, k.s / 2)))
    } else if (boundaryCnt[v] >= 2) {
      // Vértice de borde: solo cuentan sus dos aristas de borde
      b.vertex([
        p[0] * 0.5 + (boundarySum[v * 3] / boundaryCnt[v]) * 0.5,
        p[1] * 0.5 + (boundarySum[v * 3 + 1] / boundaryCnt[v]) * 0.5,
        p[2] * 0.5 + (boundarySum[v * 3 + 2] / boundaryCnt[v]) * 0.5,
      ])
    } else b.vertex(smoothSpot(v, p))
  }
  // 3. Puntos de arista
  const edgePoint = new Map<number, number>()
  for (const [key, faces] of edges) {
    const [a, c] = m.edgeFromKey(key)
    const mid: Vec3 = [(P[a * 3] + P[c * 3]) / 2, (P[a * 3 + 1] + P[c * 3 + 1]) / 2, (P[a * 3 + 2] + P[c * 3 + 2]) / 2]
    if (simple || faces.length !== 2) edgePoint.set(key, b.vertex(mid))
    else {
      const [f1, f2] = faces, s = Math.min(1, crease?.get(key) ?? 0)
      const soft: Vec3 = [
        (mid[0] * 2 + facePoint[f1 * 3] + facePoint[f2 * 3]) / 4,
        (mid[1] * 2 + facePoint[f1 * 3 + 1] + facePoint[f2 * 3 + 1]) / 4,
        (mid[2] * 2 + facePoint[f1 * 3 + 2] + facePoint[f2 * 3 + 2]) / 4,
      ]
      edgePoint.set(key, b.vertex(s > 0 ? v3.lerp(soft, mid, s) : soft))
    }
  }
  // 4. Caras: un quad por esquina
  for (let f = 0; f < nf; f++) {
    const fp = b.vertex([facePoint[f * 3], facePoint[f * 3 + 1], facePoint[f * 3 + 2]])
    const verts = m.face(f)
    const k = verts.length
    const region = m.regionOf(f)
    for (let i = 0; i < k; i++) {
      const prev = verts[(i + k - 1) % k], cur = verts[i], next = verts[(i + 1) % k]
      b.face([cur, edgePoint.get(m.edgeKey(cur, next))!, fp, edgePoint.get(m.edgeKey(prev, cur))!], region, m.FM[f])
    }
  }
  return { mesh: b.build(), mids: edgePoint }
}

// ------------------------------------------------------------------ cortar por un plano

/** Quien tapa los contornos de un corte: `capped`, de rings.ts (se le pasa para que edit.ts no dependa de las siluetas). */
export type Capper = (loops: readonly number[][], at: (v: number) => [number, number]) => number[][]
/**
 * Corta la malla con un plano: añade aristas donde el plano cruza las caras (un «loop cut» que se pide con
 * coordenadas en vez de con el ratón). Con `clear`, además borra un lado; con `cap`, tapa el corte. En `from`, si se da, queda de qué cara sale
 * cada una; de las tapas, −1.
 */
export function slicePlane(
  m: PolyMesh,
  point: Vec3,
  normal: Vec3,
  opts: { mask?: FaceMask; clear?: "above" | "below"; cap?: Capper | false; tag?: string; from?: number[] } = {},
): PolyMesh {
  const n = v3.norm(normal)
  const eps = 1e-7
  const d = new Float64Array(m.nv)
  for (let v = 0; v < m.nv; v++) {
    const s = (m.P[v * 3] - point[0]) * n[0] + (m.P[v * 3 + 1] - point[1]) * n[1] + (m.P[v * 3 + 2] - point[2]) * n[2]
    d[v] = Math.abs(s) < eps ? 0 : s
  }
  const b = new MeshBuilder()
  b.appendVertices(m)
  const cutVert = new Map<number, number>()
  const cut = (a: number, c: number): number => {
    const key = m.edgeKey(a, c)
    let id = cutVert.get(key)
    if (id === undefined) {
      const t = d[a] / (d[a] - d[c])
      id = b.vertex(v3.lerp(m.vert(a), m.vert(c), t))
      cutVert.set(key, id)
    }
    return id
  }
  // Casi todas las caras quedan enteras a un lado, sin tocar el plano: ni se cortan ni tienen aristas cortadas
  const whole = new Int8Array(m.nf)
  for (let f = 0; f < m.nf; f++) {
    const first = Math.sign(d[m.FV[m.FO[f]]])
    let same = first !== 0
    for (let k = m.FO[f] + 1; same && k < m.FO[f + 1]; k++) if (Math.sign(d[m.FV[k]]) !== first) same = false
    if (same) whole[f] = first
  }
  // Primero se marcan las aristas que hay que cortar (solo las de caras seleccionadas)
  const mask = opts.mask
  for (let f = 0; f < m.nf; f++) {
    if (whole[f] || (mask && !mask[f])) continue
    const verts = m.face(f)
    for (let i = 0; i < verts.length; i++) {
      const a = verts[i], c = verts[(i + 1) % verts.length]
      if (d[a] * d[c] < 0) cut(a, c)
    }
  }
  const onPlane = (v: number) => (v < m.nv ? d[v] === 0 : true)
  const side = (v: number) => (v < m.nv ? Math.sign(d[v]) : 0)
  const capEdges: [number, number][] = []
  /** Una cara (o un trozo suyo) partida por el plano, si lo cruza una sola vez. */
  const halves = (verts: readonly number[], selected: boolean): { loop: number[]; pieces: number[][]; times: number } => {
    // Bucle con los vértices de corte insertados (también en caras vecinas no seleccionadas: evita uniones en T)
    const loop: number[] = []
    for (let i = 0; i < verts.length; i++) {
      const a = verts[i], c = verts[(i + 1) % verts.length]
      loop.push(a)
      const id = cutVert.get(m.edgeKey(a, c))
      if (id !== undefined) loop.push(id)
    }
    const onIdx = loop.flatMap((v, i) => (onPlane(v) ? [i] : [])), [i, j] = onIdx, across = selected && loop.some((v) => side(v) > 0) && loop.some((v) => side(v) < 0)
    return { loop, times: across ? onIdx.length : 0, pieces: across && onIdx.length === 2 && j - i > 1 && !(i === 0 && j === loop.length - 1) ? [loop.slice(i, j + 1), [...loop.slice(j), ...loop.slice(0, i + 1)]] : [loop] }
  }
  for (let f = 0; f < m.nf; f++) {
    if (whole[f]) {
      if ((opts.clear === "above" && whole[f] > 0) || (opts.clear === "below" && whole[f] < 0)) continue
      if (b.keepFace(m, f) >= 0) opts.from?.push(f)
      continue
    }
    const verts = m.face(f), selected = !mask || !!mask[f], region = m.regionOf(f), mat = m.FM[f], both = halves(verts, selected)
    let { pieces } = both
    // Una cara con entrantes (el frente de una letra) lo cruza varias veces: se parte en triángulos, y cada uno, una
    if (both.times > 2) {
      const tris: number[] = []
      triangulateFace(m, f, tris)
      for (let k = 0; k < tris.length; k += 3) for (let i = 0; i < 3; i++) { const a = tris[k + i], c = tris[k + ((i + 1) % 3)]; if (d[a] * d[c] < 0) cut(a, c) }
      pieces = []
      for (let k = 0; k < tris.length; k += 3) pieces.push(...halves(tris.slice(k, k + 3), true).pieces)
    }
    for (const piece of pieces) {
      const s = piece.reduce((acc, v) => acc + side(v), 0)
      if (opts.clear === "above" && s > 0) continue
      if (opts.clear === "below" && s < 0) continue
      if (b.face(piece, region, mat) >= 0) opts.from?.push(f)
      if (opts.clear && opts.cap) {
        for (let i = 0; i < piece.length; i++) {
          const a = piece[i], c = piece[(i + 1) % piece.length]
          if (onPlane(a) && onPlane(c)) capEdges.push([c, a])
        }
      }
    }
  }
  if (opts.clear && opts.cap && capEdges.length) {
    // La tapa mira hacia el lado que se borró. De una pieza hueca, la corona
    const up = opts.clear === "above" ? n : v3.neg(n), X = v3.norm(v3.cross(Math.abs(up[0]) < 0.8 ? [1, 0, 0] : [0, 1, 0], up)), Y = v3.cross(up, X)
    const at = (v: number): [number, number] => { const p: Vec3 = [b.P[v * 3], b.P[v * 3 + 1], b.P[v * 3 + 2]]; return [v3.dot(p, X), v3.dot(p, Y)] }
    for (const face of opts.cap(chainLoops(capEdges).filter((l) => l.length > 2), at)) if (b.face(face, `${opts.tag ?? "slice"}.cap`) >= 0) opts.from?.push(-1)
  }
  return b.build()
}

/** Encadena aristas dirigidas en bucles cerrados. */
function chainLoops(edges: [number, number][]): number[][] {
  const next = new Map<number, number[]>()
  for (const [a, c] of edges) {
    const l = next.get(a)
    if (l) l.push(c)
    else next.set(a, [c])
  }
  const loops: number[][] = []
  for (const [start] of edges) {
    const first = next.get(start)
    if (!first || !first.length) continue
    const loop: number[] = [start]
    let cur = start
    let guard = 0
    while (guard++ < 1e6) {
      const outs = next.get(cur)
      if (!outs || !outs.length) break
      const nx = outs.pop()!
      if (nx === start) {
        loops.push(loop)
        break
      }
      loop.push(nx)
      cur = nx
    }
  }
  return loops
}

// ------------------------------------------------------------------ agujeros, borrar, soldar

/** Tapa los agujeros (bucles de borde abiertos) con una cara cada uno. Caras nuevas: `${tag}`. */
export function fillHoles(m: PolyMesh, tag = "fill", maxSides = Infinity): { mesh: PolyMesh; filled: number } {
  const edges = m.edges()
  const open: [number, number][] = []
  for (let f = 0; f < m.nf; f++) {
    const verts = m.face(f)
    for (let i = 0; i < verts.length; i++) {
      const a = verts[i], c = verts[(i + 1) % verts.length]
      if (edges.get(m.edgeKey(a, c))!.length === 1) open.push([c, a])
    }
  }
  if (!open.length) return { mesh: m, filled: 0 }
  const b = new MeshBuilder()
  b.append(m)
  let filled = 0
  for (const loop of chainLoops(open)) {
    if (loop.length < 3 || loop.length > maxSides) continue
    if (b.face(loop, tag) >= 0) filled++
  }
  return { mesh: b.build(), filled }
}

/** Borra las caras de la máscara. */
export function deleteFaces(m: PolyMesh, mask: FaceMask): PolyMesh {
  const b = new MeshBuilder()
  b.appendVertices(m)
  for (let f = 0; f < m.nf; f++) if (!mask[f]) b.copyFace(m, f)
  return b.build()
}

/**
 * Suelda los vértices que están a menos de `distance`. Devuelve también cuántos se fundieron. Lo que se queda repetido (dos mitades que compartían una pared)
 * se va: la pared entera si queda por dentro, y una de las dos caras si es una lámina. `only`: qué vértices entran (si no, todos).
 */
export function weld(m: PolyMesh, distance = 1e-5, only?: Uint8Array): { mesh: PolyMesh; merged: number } {
  const { P, FO, FV, nv } = m, cell = Math.max(distance, 1e-9), remap = new Int32Array(nv), most = distance * distance * (1 + 1e-12)
  // Casillas del tamaño de la distancia, en una tabla de números: cada una guarda los que se quedan, en el orden en que llegaron
  let bits = 1
  while (bits < nv * 2) bits *= 2
  const head = new Int32Array(bits).fill(-1), tail = new Int32Array(bits), next = new Int32Array(nv).fill(-1), C = new Float64Array(nv * 3), slot = (x: number, y: number, z: number): number => (Math.imul(x | 0, 73856093) ^ Math.imul(y | 0, 19349663) ^ Math.imul(z | 0, 83492791)) & (bits - 1)
  let merged = 0
  for (let v = 0; v < nv; v++) {
    remap[v] = v
    if (only && !only[v]) continue
    const o = v * 3, x = P[o], y = P[o + 1], z = P[o + 2], ix = Math.floor(x / cell), iy = Math.floor(y / cell), iz = Math.floor(z / cell)
    let found = -1
    for (let i = ix - 1; i <= ix + 1 && found < 0; i++) for (let j = iy - 1; j <= iy + 1 && found < 0; j++) for (let k = iz - 1; k <= iz + 1 && found < 0; k++) for (let u = head[slot(i, j, k)]; u >= 0; u = next[u]) {
      const q = u * 3
      if (C[q] !== i || C[q + 1] !== j || C[q + 2] !== k) continue
      const dx = P[q] - x, dy = P[q + 1] - y, dz = P[q + 2] - z
      if (dx * dx + dy * dy + dz * dz <= most && hypot(dx, dy, dz) <= distance) { found = u; break }
    }
    if (found >= 0) { remap[v] = found; merged++; continue }
    C[o] = ix; C[o + 1] = iy; C[o + 2] = iz
    const s = slot(ix, iy, iz)
    if (head[s] < 0) head[s] = v
    else next[tail[s]] = v
    tail[s] = v
  }
  if (!merged) return { mesh: m, merged: 0 }
  // Las caras, con sus vértices de ahora: sin repetidos, y fuera las que se quedan con menos de tres
  const at = new Int32Array(nv).fill(-1), FV2 = new Int32Array(FV.length), FO2 = new Int32Array(FO.length), from = new Int32Array(m.nf)
  let n = 0, c = 0, used = 0
  for (let f = 0; f < m.nf; f++) {
    const start = c
    for (let a = FO[f], b = FO[f + 1], k = a; k < b; k++) {
      const v = remap[FV[k]]
      if (v === remap[FV[k + 1 < b ? k + 1 : a]]) continue
      let twice = false
      for (let q = start; q < c && !twice; q++) twice = FV2[q] === v
      if (!twice) FV2[c++] = v
    }
    if (c - start < 3) { c = start; continue }
    from[n++] = f
    FO2[n] = c
  }
  for (let k = 0; k < c; k++) at[FV2[k]] = 0
  for (let v = 0; v < nv; v++) if (at[v] === 0) at[v] = used++
  const Q = new Float64Array(used * 3)
  for (let v = 0; v < nv; v++) if (at[v] >= 0) for (let d = 0; d < 3; d++) Q[at[v] * 3 + d] = P[v * 3 + d]
  for (let k = 0; k < c; k++) FV2[k] = at[FV2[k]]
  const tag = (l: Uint16Array): Uint16Array => { const out = new (l.constructor as Uint16ArrayConstructor)(n); for (let f = 0; f < n; f++) out[f] = l[from[f]]; return out }
  return { mesh: dropTwins(carried(new PolyMesh(Q, FO2.slice(0, n + 1), FV2.slice(0, c), tag(m.FR), tag(m.FM), m.regions), m, (f) => from[f])).mesh, merged }
}

// ------------------------------------------------------------------ espejo, grosor, copias

/**
 * Espejo respecto a un plano perpendicular a un eje. Une la copia con el original y suelda la costura.
 * Las regiones se conservan en los dos lados (lo que hagas después con una región afecta a ambos).
 */
export function mirror(m: PolyMesh, axis: 0 | 1 | 2, opts: { offset?: number; weld?: number; clip?: boolean } = {}): PolyMesh {
  const offset = opts.offset ?? 0
  let base = m
  if (opts.clip) {
    // Se queda solo con el lado positivo antes de reflejar: evita que las mitades se crucen
    const n: Vec3 = [0, 0, 0]
    n[axis] = 1
    const p: Vec3 = [0, 0, 0]
    p[axis] = offset
    base = slicePlane(m, p, n, { clear: "below" })
  }
  const s: Vec3 = [1, 1, 1]
  s[axis] = -1
  const t: Vec3 = [0, 0, 0]
  t[axis] = 2 * offset
  const reflected = base.transformed(m4.mul(m4.translation(t), m4.scaling(s)))
  const b = new MeshBuilder()
  b.append(base)
  b.append(reflected)
  const joined = b.build()
  return weld(joined, opts.weld ?? 1e-4).mesh
}

/** Una lámina con otra cara pegada detrás, a `gap` metros, para poder tratarla como un sólido. Las suyas siguen siendo las primeras y con sus vértices; las de detrás, con sus regiones. */
export function thin(m: PolyMesh, gap: number): PolyMesh {
  const VN = evenNormals(m), nv = m.nv, corners = m.FV.length, P = new Float64Array(nv * 6), rim: number[] = [], edges = m.edges()
  P.set(m.P)
  for (let i = 0; i < nv * 3; i++) P[nv * 3 + i] = m.P[i] - VN[i] * gap
  const FV = new Int32Array(corners * 2), FO = new Int32Array(m.nf * 2 + 1)
  FV.set(m.FV)
  FO.set(m.FO)
  for (let f = 0; f < m.nf; f++) {
    const a = m.FO[f], b = m.FO[f + 1]
    FO[m.nf + f + 1] = corners + b
    for (let k = a; k < b; k++) {
      FV[corners + k] = m.FV[a + b - 1 - k] + nv
      const u = m.FV[k], v = m.FV[k + 1 < b ? k + 1 : a]
      if (edges.get(m.edgeKey(u, v))!.length === 1) rim.push(v, u, u + nv, v + nv)
    }
  }
  const sides = rim.length / 4, all = new Int32Array(FV.length + rim.length), ends = new Int32Array(FO.length + sides), twice = (l: Uint16Array): Uint16Array => { const out = new (l.constructor as Uint16ArrayConstructor)(ends.length - 1); out.set(l); out.set(l, m.nf); return out }
  all.set(FV)
  all.set(rim, FV.length)
  ends.set(FO)
  for (let i = 0; i < sides; i++) ends[FO.length + i] = FV.length + 4 * (i + 1)
  return new PolyMesh(P, ends, all, twice(m.FR), twice(m.FM), m.regions)
}

// ------------------------------------------------------------------ mover vértices y deformar

/** Aplica una matriz a los vértices de las caras seleccionadas. */
export function transformFaces(m: PolyMesh, mask: FaceMask, matrix: Mat4): PolyMesh {
  const used = maskVertices(m, mask)
  const P = m.P.slice()
  for (let v = 0; v < m.nv; v++) {
    if (!used[v]) continue
    const p = m4.point(matrix, [P[v * 3], P[v * 3 + 1], P[v * 3 + 2]])
    P[v * 3] = p[0]
    P[v * 3 + 1] = p[1]
    P[v * 3 + 2] = p[2]
  }
  return m.withPositions(P)
}

/** Suavizado laplaciano: cada vértice se acerca a la media de sus vecinos. Los bordes abiertos no se mueven. */
export function smooth(m: PolyMesh, opts: { iterations?: number; factor?: number; mask?: FaceMask } = {}): PolyMesh {
  const iterations = opts.iterations ?? 1, factor = opts.factor ?? 0.5
  const edges = m.edges()
  const pinned = new Uint8Array(m.nv)
  const neighbours: number[][] = Array.from({ length: m.nv }, () => [])
  for (const [key, faces] of edges) {
    const [a, c] = m.edgeFromKey(key)
    neighbours[a].push(c)
    neighbours[c].push(a)
    if (faces.length === 1) pinned[a] = pinned[c] = 1
  }
  const active = opts.mask ? maskVertices(m, opts.mask) : null
  let P = m.P.slice()
  for (let it = 0; it < iterations; it++) {
    const Q = P.slice()
    for (let v = 0; v < m.nv; v++) {
      if (pinned[v] || (active && !active[v]) || !neighbours[v].length) continue
      let x = 0, y = 0, z = 0
      for (const u of neighbours[v]) {
        x += P[u * 3]
        y += P[u * 3 + 1]
        z += P[u * 3 + 2]
      }
      const k = neighbours[v].length
      Q[v * 3] += (x / k - P[v * 3]) * factor
      Q[v * 3 + 1] += (y / k - P[v * 3 + 1]) * factor
      Q[v * 3 + 2] += (z / k - P[v * 3 + 2]) * factor
    }
    P = Q
  }
  return m.withPositions(P)
}

/** Ruido de valor 3D suave y repetible (misma semilla, mismo resultado). Devuelve -1..1. */
export function noise3(x: number, y: number, z: number, seed = 0): number {
  const hash = (i: number, j: number, k: number) => {
    let h = (i * 374761393 + j * 668265263 + k * 2147483647 + seed * 362437) | 0
    h = (h ^ (h >>> 13)) * 1274126177
    h = h ^ (h >>> 16)
    return ((h >>> 0) / 4294967295) * 2 - 1
  }
  const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z)
  const fx = x - xi, fy = y - yi, fz = z - zi
  const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy), sz = fz * fz * (3 - 2 * fz)
  const lerp = (a: number, c: number, t: number) => a + (c - a) * t
  return lerp(
    lerp(lerp(hash(xi, yi, zi), hash(xi + 1, yi, zi), sx), lerp(hash(xi, yi + 1, zi), hash(xi + 1, yi + 1, zi), sx), sy),
    lerp(lerp(hash(xi, yi, zi + 1), hash(xi + 1, yi, zi + 1), sx), lerp(hash(xi, yi + 1, zi + 1), hash(xi + 1, yi + 1, zi + 1), sx), sy),
    sz,
  )
}

export type Deform =
  | { kind: "taper"; axis: 0 | 1 | 2; start: number; end: number }
  | { kind: "twist"; axis: 0 | 1 | 2; angle: number }
  | { kind: "bend"; axis: 0 | 1 | 2; toward: 0 | 1 | 2; angle: number }
  | { kind: "inflate"; amount: number }
  | { kind: "noise"; amount: number; scale: number; seed: number }
  | { kind: "spherify"; factor: number }
  | { kind: "formula"; to: readonly (string | number)[]; with?: Readonly<Record<string, number | string | readonly (readonly [number, number])[]>> }

/** Lo que se puede escribir en una fórmula de `deform`, además de lo que se dé en `with`. */
const FORMULA = ["x", "y", "z", "u", "v", "w", "nx", "ny", "nz", "i"]
const FORMULA_HELP = "Variables: x y z (el punto, en metros del objeto), u v w (lo mismo de 0 a 1 en la caja de la malla), nx ny nz (hacia dónde mira), i (su número) y las de `with`: números, cuentas con nombre (ven las de antes) y tablas [[x, y], …], que se usan como función. Funciones: sin cos tan asin acos atan2 sqrt hypot abs min max pow exp log floor round clamp lerp smoothstep, y PI. Ángulos en radianes."
/** Una tabla de puntos como función: entre dos, en línea recta; fuera, el del extremo. */
function tableOf(list: readonly (readonly [number, number])[]): (v: number) => number {
  const X = Float64Array.from(list, (p) => p[0]), Y = Float64Array.from(list, (p) => p[1]), last = X.length - 1
  return (v) => {
    if (!(v > X[0])) return Number.isNaN(v) ? v : Y[0]
    if (v >= X[last]) return Y[last]
    let a = 0, b = last
    while (b - a > 1) { const m = (a + b) >> 1; if (X[m] <= v) a = m; else b = m }
    return Y[a] + ((Y[b] - Y[a]) * (v - X[a])) / (X[b] - X[a])
  }
}
const FORMULA_EXAMPLE = { kind: "formula", to: ["r * sin(x / r)", "r - (r - y) * cos(x / r)", "z"], with: { r: 0.05 } }
/** Compila las tres fórmulas: de un punto, a dónde va. */
function formulaOf(d: Extract<Deform, { kind: "formula" }>): (p: Vec3, uvw: Vec3, n: Vec3, i: number) => Vec3 {
  const given = Object.entries(d.with ?? {}), bad = (message: string, path = "to"): never => { throw new KultureError("bad_params", message, { path, hint: FORMULA_HELP, example: FORMULA_EXAMPLE }) }
  if (!Array.isArray(d.to) || d.to.length !== 3) bad("`to` son tres fórmulas, una para cada coordenada: [x, y, z].")
  // Lo de `with`, por orden: un número, una tabla que se usa como función, o una cuenta con nombre que se hace una vez por punto y ven las de después
  const names = [...FORMULA], env: unknown[] = new Array(FORMULA.length).fill(0), tables: Record<string, (v: number) => number> = {}, sums: { at: number; name: string; run: Compiled }[] = []
  const read = (e: string, name: string): Compiled => compileWhere(e, { args: [...names], functions: tables, help: FORMULA_HELP, example: FORMULA_EXAMPLE, name })
  for (const [k, v] of given) {
    const path = `with.${k}`
    if (["PI", "Math", "true", "false"].includes(k) || k.startsWith("__")) bad(`\`with\` no puede llamar "${k}" a algo: ese nombre ya significa otra cosa.`, "with")
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k) || FORMULA.includes(k)) bad(`\`with\` no puede llamar "${k}" a algo${FORMULA.includes(k) ? ": ya es una variable" : ""}.`, "with")
    if (Array.isArray(v)) {
      const list = v as readonly (readonly [number, number])[]
      if (list.length < 2 || !list.every((p, i) => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite) && (!i || p[0] > list[i - 1][0]))) bad(`\`${path}\` es una tabla: [[x, y], …], con dos puntos o más y las x de menor a mayor.`, path)
      tables[k] = tableOf(list)
      continue
    }
    if (typeof v === "string") sums.push({ at: names.length, name: path, run: read(v, path) })
    else if (typeof v !== "number" || !Number.isFinite(v)) bad(`\`${path}\` es un número, una fórmula o una tabla [[x, y], …].`, path)
    names.push(k)
    env.push(typeof v === "string" ? 0 : v)
  }
  const f = d.to.map((e, k) => (typeof e === "number" ? { on: () => e } : read(e, `to[${k}]`)))
  /** Hacer una cuenta. Lo que falle al hacerla es de cómo está escrita: una tabla sin sus paréntesis, un punto donde va un número. */
  const work = (g: { on: (env: readonly unknown[]) => unknown }, name: string): unknown => { try { return g.on(env) } catch (e) { return bad(`La fórmula de \`${name}\` no se puede hacer: ${(e as Error).message}.${Object.keys(tables).length ? ` Las tablas (${Object.keys(tables).join(", ")}) se usan como funciones: ${Object.keys(tables)[0]}(z).` : ""}`, name) } }
  return (p, uvw, n, i) => {
    for (let k = 0; k < 3; k++) { env[k] = p[k]; env[k + 3] = uvw[k]; env[k + 6] = n[k] }
    env[9] = i
    const where = (): string => `en el punto [${p.map((v) => Math.round(v * 1e4) / 1e4).join(", ")}]`
    for (const { at, name, run } of sums) {
      const v = work(run, name)
      if (typeof v === "string" || typeof v === "object" || Number.isNaN(v)) bad(`La fórmula de \`${name}\` no da un número ${where()}: da ${typeof v === "object" ? "una función o un punto" : v}.`, name)
      env[at] = v
    }
    const q = [work(f[0], "to[0]"), work(f[1], "to[1]"), work(f[2], "to[2]")] as Vec3
    const k = q.findIndex((v) => typeof v !== "number" || !Number.isFinite(v))
    if (k >= 0) bad(`La fórmula de ${"xyz"[k]} no da un número ${where()}: da ${q[k]}.`, `to[${k}]`)
    return q
  }
}

/**
 * Deformaciones globales. Trabajan sobre el rango de la malla (o de la selección) a lo largo del eje:
 * taper estrecha o ensancha, twist retuerce, bend dobla, inflate hincha, noise añade irregularidad,
 * spherify redondea hacia una esfera, formula lleva cada punto a donde digan tres expresiones.
 */
export function deform(m: PolyMesh, d: Deform, mask?: FaceMask): PolyMesh {
  const used = mask ? maskVertices(m, mask) : null
  const P = m.P.slice()
  let lo: Vec3 = [Infinity, Infinity, Infinity], hi: Vec3 = [-Infinity, -Infinity, -Infinity]
  for (let v = 0; v < m.nv; v++) {
    if (used && !used[v]) continue
    const p = m.vert(v)
    lo = v3.min(lo, p)
    hi = v3.max(hi, p)
  }
  const center = v3.scale(v3.add(lo, hi), 0.5)
  const VN = d.kind === "inflate" || d.kind === "noise" || d.kind === "formula" ? vertexNormals(m) : null
  const formula = d.kind === "formula" ? formulaOf(d) : null, span3 = lo.map((v, k) => hi[k] - v || 1)
  let radius = 0
  if (d.kind === "spherify") {
    let n = 0
    for (let v = 0; v < m.nv; v++) {
      if (used && !used[v]) continue
      radius += v3.dist(m.vert(v), center)
      n++
    }
    radius /= n || 1
  }
  for (let v = 0; v < m.nv; v++) {
    if (used && !used[v]) continue
    const p = m.vert(v)
    let q: Vec3 = p
    if (d.kind === "taper") {
      const span = hi[d.axis] - lo[d.axis] || 1
      const t = (p[d.axis] - lo[d.axis]) / span
      const s = d.start + (d.end - d.start) * t
      q = [...p]
      for (let k = 0; k < 3; k++) if (k !== d.axis) q[k] = center[k] + (p[k] - center[k]) * s
    } else if (d.kind === "twist") {
      const span = hi[d.axis] - lo[d.axis] || 1
      const t = (p[d.axis] - lo[d.axis]) / span
      const axisV: Vec3 = [0, 0, 0]
      axisV[d.axis] = 1
      const rel = v3.sub(p, center)
      q = v3.add(center, m4.point(m4.rotationAxis(axisV, d.angle * t), rel))
    } else if (d.kind === "bend") {
      // Dobla el eje `axis` hacia `toward` formando un arco de `angle` grados
      const span = hi[d.axis] - lo[d.axis] || 1
      const theta = d.angle * (Math.PI / 180)
      if (Math.abs(theta) > 1e-6) {
        const R = span / theta
        const t = (p[d.axis] - lo[d.axis]) / span
        const a = t * theta
        const off = p[d.toward] - center[d.toward]
        q = [...p]
        q[d.axis] = lo[d.axis] + Math.sin(a) * (R - off)
        q[d.toward] = center[d.toward] + R - Math.cos(a) * (R - off)
      }
    } else if (d.kind === "inflate") {
      q = [p[0] + VN![v * 3] * d.amount, p[1] + VN![v * 3 + 1] * d.amount, p[2] + VN![v * 3 + 2] * d.amount]
    } else if (d.kind === "noise") {
      const k = noise3(p[0] / d.scale, p[1] / d.scale, p[2] / d.scale, d.seed) * d.amount
      q = [p[0] + VN![v * 3] * k, p[1] + VN![v * 3 + 1] * k, p[2] + VN![v * 3 + 2] * k]
    } else if (formula) {
      q = formula(p, [(p[0] - lo[0]) / span3[0], (p[1] - lo[1]) / span3[1], (p[2] - lo[2]) / span3[2]], [VN![v * 3], VN![v * 3 + 1], VN![v * 3 + 2]], v)
    } else if (d.kind === "spherify") {
      const rel = v3.sub(p, center)
      const l = v3.len(rel) || 1
      q = v3.add(center, v3.scale(rel, 1 + (radius / l - 1) * d.factor))
    }
    P[v * 3] = q[0]
    P[v * 3 + 1] = q[1]
    P[v * 3 + 2] = q[2]
  }
  return m.withPositions(P)
}

// ------------------------------------------------------------------ varios

/** Convierte todas las caras en triángulos. */
export function triangulate(m: PolyMesh): PolyMesh {
  const b = new MeshBuilder(), from: number[] = []
  b.appendVertices(m)
  for (let f = 0; f < m.nf; f++) {
    const tris: number[] = []
    triangulateFace(m, f, tris)
    for (let k = 0; k < tris.length; k += 3) if (b.face([tris[k], tris[k + 1], tris[k + 2]], m.regionOf(f), m.FM[f]) >= 0) from.push(f)
  }
  return carried(b.build(), m, (f) => from[f])
}

/** Cambia el nombre de región de las caras de la máscara. */
export function setRegion(m: PolyMesh, mask: FaceMask, name: string): PolyMesh {
  const regions = [...m.regions]
  let idx = regions.indexOf(name)
  if (idx < 0) {
    idx = regions.length
    regions.push(name)
  }
  const FR = m.FR.slice()
  for (let f = 0; f < m.nf; f++) if (mask[f]) FR[f] = idx
  return new PolyMesh(m.P, m.FO, m.FV, FR, m.FM, regions, m.soft)
}

/** Cambia la ranura de material de las caras de la máscara. */
export function setMaterialSlot(m: PolyMesh, mask: FaceMask, slot: number): PolyMesh {
  // Si ya era así, la misma malla: pintar una copia entera no debe hacerla distinta de las demás
  if (m.FM.every((s, f) => !mask[f] || s === slot)) return m
  const FM = m.FM.slice()
  for (let f = 0; f < m.nf; f++) if (mask[f]) FM[f] = slot
  return new PolyMesh(m.P, m.FO, m.FV, m.FR, FM, m.regions, m.soft)
}

/** Orienta las normales hacia fuera: si el volumen sale negativo, la malla está del revés y se gira. */
export function orientOutward(m: PolyMesh): { mesh: PolyMesh; flipped: boolean } {
  return m.volume() < 0 ? { mesh: m.flipped(), flipped: true } : { mesh: m, flipped: false }
}

// ------------------------------------------------------------------ reparar

/**
 * Separa las aristas compartidas por cuatro caras (dos superficies que se tocan en una línea) duplicando sus
 * vértices, de modo que cada superficie quede con los suyos y la malla vuelva a ser una variedad.
 * Las caras se emparejan por la dirección en que recorren la arista y por el parecido de sus normales.
 */
export function splitNonManifold(m: PolyMesh): { mesh: PolyMesh; fixed: number } {
  const edges = m.edges()
  const bad: [number, number[]][] = []
  for (const [key, faces] of edges) if (faces.length === 4) bad.push([key, faces])
  if (!bad.length) return { mesh: m, fixed: 0 }
  const FN = m.faceNormals()
  const [vfOff, vfList] = m.vertexFaces()
  const traverses = (f: number, a: number, b: number) => {
    const v = m.face(f)
    for (let i = 0; i < v.length; i++) if (v[i] === a && v[(i + 1) % v.length] === b) return true
    return false
  }
  const dot = (f: number, g: number) => FN[f * 3] * FN[g * 3] + FN[f * 3 + 1] * FN[g * 3 + 1] + FN[f * 3 + 2] * FN[g * 3 + 2]

  /** Abanicos de caras alrededor de un vértice, uniendo por aristas normales y por las parejas dadas. */
  const fans = (v: number, partner: Map<string, number>): number[][] => {
    const faces: number[] = []
    for (let k = vfOff[v]; k < vfOff[v + 1]; k++) faces.push(vfList[k])
    const parent = new Map<number, number>(faces.map((f) => [f, f]))
    const find = (x: number): number => {
      while (parent.get(x) !== x) x = parent.get(x)!
      return x
    }
    for (const f of faces) {
      const loop = m.face(f)
      const i = loop.indexOf(v)
      for (const u of [loop[(i + 1) % loop.length], loop[(i + loop.length - 1) % loop.length]]) {
        const key = m.edgeKey(v, u)
        const around = edges.get(key)!
        if (around.length === 2) parent.set(find(around[0]), find(around[1]))
        else {
          const p = partner.get(`${key}:${f}`)
          if (p !== undefined) parent.set(find(f), find(p))
        }
      }
    }
    const groups = new Map<number, number[]>()
    for (const f of faces) {
      const r = find(f)
      if (!groups.has(r)) groups.set(r, [])
      groups.get(r)!.push(f)
    }
    return [...groups.values()]
  }

  // Cada arista conflictiva admite dos formas de emparejar sus cuatro caras. Se elige la que de verdad separa
  // los abanicos de sus dos vértices (en una punta más fina que la rejilla solo una lo hace); a igualdad,
  // la que junta caras con normales parecidas.
  const partner = new Map<string, number>()
  const special = new Set<number>()
  for (const [key, faces] of bad) {
    const [a, b] = m.edgeFromKey(key)
    const fwd = faces.filter((f) => traverses(f, a, b)), back = faces.filter((f) => !traverses(f, a, b))
    if (fwd.length !== 2 || back.length !== 2) continue
    const options = [
      [[fwd[0], back[0]], [fwd[1], back[1]]],
      [[fwd[0], back[1]], [fwd[1], back[0]]],
    ]
    let best = options[0], bestScore = -Infinity
    for (const pairs of options) {
      const trial = new Map<string, number>()
      for (const [f, g] of pairs) {
        trial.set(`${key}:${f}`, g)
        trial.set(`${key}:${g}`, f)
      }
      const split = Math.min(fans(a, trial).length, 2) + Math.min(fans(b, trial).length, 2)
      const score = split * 10 + dot(pairs[0][0], pairs[0][1]) + dot(pairs[1][0], pairs[1][1])
      if (score > bestScore) {
        bestScore = score
        best = pairs
      }
    }
    for (const [f, g] of best) {
      partner.set(`${key}:${f}`, g)
      partner.set(`${key}:${g}`, f)
    }
    special.add(a)
    special.add(b)
  }
  if (!special.size) return { mesh: m, fixed: 0 }
  const b = new MeshBuilder()
  b.appendVertices(m)
  // Cada abanico extra de un vértice afectado recibe un vértice propio en el mismo sitio
  const replace = new Map<string, number>() // "cara:vértice" → vértice nuevo
  for (const v of special) {
    fans(v, partner).forEach((group, i) => {
      if (i === 0) return
      const nv = b.vertex(m.vert(v))
      for (const f of group) replace.set(`${f}:${v}`, nv)
    })
  }
  for (let f = 0; f < m.nf; f++) b.face(m.face(f).map((v) => replace.get(`${f}:${v}`) ?? v), m.regionOf(f), m.FM[f])
  const mesh = b.build()
  let left = 0
  for (const [, faces] of mesh.edges()) if (faces.length > 2) left++
  return { mesh, fixed: bad.length - left }
}
