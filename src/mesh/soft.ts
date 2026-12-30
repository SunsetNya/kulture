// El redondeo de lo que se corta. Algo curvo se ve liso porque cada esquina de sus caras lleva la dirección media de las de alrededor. Al cortarlo
// aparecen esquinas en mitad de una cara, donde esa media sale plana: el corte se vería rodeado de facetas. Aquí se mira hacia dónde miraba la
// superficie de antes en ese mismo punto y se apunta en la esquina (PolyMesh.soft), solo donde las caras nuevas dirían otra cosa.

import { type Vec3, v3, hypot2 } from "../math/vec.ts"
import { PolyMesh, cornerNormals, cornersIn } from "./mesh.ts"
import { part } from "./pieces.ts"

/** De qué cara de qué malla sale una cara, las dos en el mismo espacio; null si es nueva. `smooth`: el suavizado con el que se veía, si era otro. */
export type Origin = { readonly mesh: PolyMesh; readonly face: number; readonly smooth?: number } | null

/** Hacia dónde mira cada esquina de cada cara (el mismo número que en FV): los de `D` que diga `own`. */
type Looks = { own: Uint32Array; D: Float32Array }
// Casi sin suavizar, lo que está en el mismo plano se sigue viendo como una sola cosa
const looksOf = (m: PolyMesh, smooth: number): Looks => (smooth > 0.5 ? cornersIn(m, smooth) : { own: Uint32Array.from(m.FV.keys()), D: cornerNormals(m, smooth) })

/** Desde qué giro se nota: una sexta parte de grado. */
const SAME = Math.cos((0.15 * Math.PI) / 180)

/** Una malla cortada, con el redondeo que tenía antes de cortarla. `smooth`: hasta cuántos grados se ven redondas sus aristas. */
export function softened(made: PolyMesh, origin: (face: number) => Origin, smooth: number): PolyMesh {
  if (!(smooth > 0.5) || !made.nf) return made
  const bare = made.soft ? new PolyMesh(made.P, made.FO, made.FV, made.FR, made.FM, made.regions) : made
  return nearby(bare, origin, smooth) ?? entire(bare, origin, smooth)
}

/** Con cuántas caras o menos no compensa mirar antes qué ha cambiado. */
const FEW = 2000
/**
 * Lo mismo mirando solo alrededor de lo que ha cambiado: lejos del corte cada esquina tiene las mismas caras que tenía, y mira igual. null si ha cambiado casi
 * todo.
 */
function nearby(made: PolyMesh, origin: (face: number) => Origin, smooth: number): PolyMesh | null {
  if (made.nf < FEW) return null
  const { P, FO, FV, nf, nv } = made, hot = new Uint8Array(nv), counts = new Map<PolyMesh, Int32Array>(), fan = (m: PolyMesh): Int32Array => { let c = counts.get(m); if (!c) { counts.set(m, (c = new Int32Array(m.nv))); for (let k = 0; k < m.FV.length; k++) c[m.FV[k]]++ } return c }, mine = fan(made)
  let kept: Float32Array | null = null
  for (let f = 0; f < nf; f++) {
    const o = origin(f), a = FO[f], n = FO[f + 1] - a
    let turn = -1
    if (o && (o.smooth ?? smooth) === smooth && o.mesh.FO[o.face + 1] - o.mesh.FO[o.face] === n) {
      const Q = o.mesh.P, W = o.mesh.FV, b = o.mesh.FO[o.face], meet = (k: number, j: number): boolean => { const v = FV[a + k] * 3, w = W[b + j] * 3; return P[v] === Q[w] && P[v + 1] === Q[w + 1] && P[v + 2] === Q[w + 2] }
      for (let j = 0; j < n && turn < 0; j++) if (meet(0, j)) turn = j
      for (let k = 1; k < n && turn >= 0; k++) if (!meet(k, (turn + k) % n)) turn = -1
    }
    if (turn < 0) { for (let k = 0; k < n; k++) hot[FV[a + k]] = 1; continue }
    // La misma cara. Donde a un vértice le han quitado o puesto alguna, mira hacia otro lado
    const { mesh: m, face } = o!, b = m.FO[face], theirs = fan(m)
    for (let k = 0; k < n; k++) {
      const j = b + ((turn + k) % n)
      if (mine[FV[a + k]] !== theirs[m.FV[j]]) hot[FV[a + k]] = 1
      if (m.soft && (m.soft[j * 3] || m.soft[j * 3 + 1] || m.soft[j * 3 + 2])) { kept ??= new Float32Array(FV.length * 3); for (let c = 0; c < 3; c++) kept[(a + k) * 3 + c] = m.soft[j * 3 + c] }
    }
  }
  const list: number[] = []
  for (let f = 0; f < nf; f++) for (let k = FO[f]; k < FO[f + 1]; k++) if (hot[FV[k]]) { list.push(f); break }
  if (list.length > 0.4 * nf) return null
  const finish = (soft: Float32Array | null): PolyMesh => (soft ? new PolyMesh(P, FO, FV, made.FR, made.FM, made.regions, soft) : made)
  if (!list.length) return finish(kept)
  // De cada malla de antes, las caras de las que salen esas y las de alrededor: con ellas se sabe hacia dónde miraban sus esquinas
  const from = list.map(origin), wanted = new Map<PolyMesh, Uint8Array>(), parts = new Map<PolyMesh, { mesh: PolyMesh; at: Int32Array }>()
  for (const o of from) if (o) { let near = wanted.get(o.mesh); if (!near) wanted.set(o.mesh, (near = new Uint8Array(o.mesh.nv))); for (let k = o.mesh.FO[o.face]; k < o.mesh.FO[o.face + 1]; k++) near[o.mesh.FV[k]] = 1 }
  for (const [m, near] of wanted) {
    const some: number[] = [], at = new Int32Array(m.nf).fill(-1)
    for (let g = 0; g < m.nf; g++) for (let k = m.FO[g]; k < m.FO[g + 1]; k++) if (near[m.FV[k]]) { at[g] = some.push(g) - 1; break }
    parts.set(m, { mesh: part(m, some), at })
  }
  const local = part(made, list), soft = entire(local, (i) => { const o = from[i]; if (!o) return null; const p = parts.get(o.mesh)!; return { ...o, mesh: p.mesh, face: p.at[o.face] } }, smooth).soft
  // Las del borde de este trozo no tienen aquí todas sus caras: solo cuentan las que tocan lo que ha cambiado
  list.forEach((f, i) => { for (let k = FO[f], q = local.FO[i]; k < FO[f + 1]; k++, q++) if (hot[FV[k]]) for (let c = 0; c < 3; c++) { const x = soft ? soft[q * 3 + c] : 0; if (x || kept) (kept ??= new Float32Array(FV.length * 3))[k * 3 + c] = x } })
  return finish(kept)
}

function entire(bare: PolyMesh, origin: (face: number) => Origin, smooth: number): PolyMesh {
  const made = bare, now = looksOf(bare, smooth), { P, FO, FV } = made
  // Casi siempre es siempre la misma malla
  let of: Origin = null, theirs: Looks = now
  const whose = (o: NonNullable<Origin>): Looks => { if (o.mesh !== of?.mesh || o.smooth !== of.smooth) (of = o), (theirs = looksOf(o.mesh, o.smooth ?? smooth)); return theirs }
  let soft: Float32Array | null = null, last: Origin = null, at: ((p: Vec3) => Vec3) | null = null
  for (let f = 0; f < made.nf; f++) {
    const o = origin(f)
    if (!o) continue
    // La que sigue entera, esquina a esquina
    if (same(made, f, o, now, whose(o))) continue
    if (o.mesh !== last?.mesh || o.face !== last.face) {
      last = o
      at = looks(o.mesh, o.face, whose(o))
    }
    // Lo que se resta queda del revés
    const side = v3.dot(made.faceNormal(f), o.mesh.faceNormal(o.face)) < 0 ? -1 : 1
    for (let k = FO[f]; k < FO[f + 1]; k++) {
      const v = FV[k] * 3, q = now.own[k] * 3, n = at!([P[v], P[v + 1], P[v + 2]])
      if (side * (n[0] * now.D[q] + n[1] * now.D[q + 1] + n[2] * now.D[q + 2]) >= SAME) continue
      soft ??= new Float32Array(FV.length * 3)
      for (let c = 0; c < 3; c++) soft[k * 3 + c] = side * n[c]
    }
  }
  return soft ? new PolyMesh(P, FO, FV, made.FR, made.FM, made.regions, soft) : bare
}

/** ¿Es una cara la misma de antes, con las mismas esquinas en el mismo sitio, y se ve igual? Casi todas, en una malla grande con un corte pequeño. */
function same(made: PolyMesh, f: number, o: NonNullable<Origin>, now: Looks, was: Looks): boolean {
  const a = made.FO[f], n = made.FO[f + 1] - a, m = o.mesh, b = m.FO[o.face], P = made.P, Q = m.P
  if (m.FO[o.face + 1] - b !== n) return false
  const meet = (k: number, j: number): boolean => { const v = made.FV[a + k] * 3, w = m.FV[b + j] * 3; return P[v] === Q[w] && P[v + 1] === Q[w + 1] && P[v + 2] === Q[w + 2] }
  let turn = 0
  while (turn < n && !meet(0, turn)) turn++
  for (let k = 0; k < n; k++) {
    const j = (turn + k) % n, p = now.own[a + k] * 3, q = was.own[b + j] * 3, { D } = now, N = was.D
    if (!meet(k, j) || D[p] * N[q] + D[p + 1] * N[q + 1] + D[p + 2] * N[q + 2] < SAME) return false
  }
  return true
}

/** Hacia dónde mira la superficie en cada punto de una cara: la dirección de sus esquinas, repartida. */
function looks(m: PolyMesh, f: number, { own: which, D: N }: Looks): (p: Vec3) => Vec3 {
  const a = m.FO[f], n = m.FO[f + 1] - a, own = (i: number): Vec3 => { const q = which[a + i] * 3; return [N[q], N[q + 1], N[q + 2]] }, first = own(0)
  if (Array.from({ length: n - 1 }, (_, i) => own(i + 1)).every((d) => v3.dot(d, first) >= SAME)) return () => first
  const nrm = m.faceNormal(f), c = m.faceCenter(f), t = v3.norm(v3.cross(Math.abs(nrm[0]) < 0.7 ? [1, 0, 0] : [0, 1, 0], nrm)), u = v3.cross(nrm, t)
  const flat = (p: Vec3): [number, number] => { const d = v3.sub(p, c); return [v3.dot(d, t), v3.dot(d, u)] }, ring = Array.from({ length: n }, (_, i) => flat(m.vert(m.FV[a + i])))
  return (p) => {
    const w = shares(ring, flat(p)), out: Vec3 = [0, 0, 0]
    for (let i = 0; i < n; i++) if (w[i]) for (let k = 0; k < 3; k++) out[k] += w[i] * N[which[a + i] * 3 + k]
    return v3.norm(out)
  }
}

/**
 * Cuánto pesa cada esquina de un polígono en un punto suyo (coordenadas del valor medio): por los lados va recto de una a otra, así que dos caras
 * vecinas casan, y por dentro es suave. Un punto de fuera toma lo de su borde más cercano.
 */
function shares(ring: readonly [number, number][], [x, y]: [number, number]): number[] {
  const n = ring.length, w = new Array<number>(n).fill(0), size = ring.reduce((s, q) => Math.max(s, Math.abs(q[0]), Math.abs(q[1])), 0)
  let inside = false, near = Infinity, side = 0, along = 0
  for (let i = 0; i < n; i++) {
    const a = ring[i], b = ring[(i + 1) % n], dx = b[0] - a[0], dy = b[1] - a[1], l2 = dx * dx + dy * dy, t = l2 > 0 ? Math.min(1, Math.max(0, ((x - a[0]) * dx + (y - a[1]) * dy) / l2)) : 0, d = hypot2(a[0] + dx * t - x, a[1] + dy * t - y)
    if (d < near) {
      near = d
      side = i
      along = t
    }
    if (a[1] > y !== b[1] > y && x < (dx * (y - a[1])) / dy + a[0]) inside = !inside
  }
  if (!inside || near <= 1e-6 * size) {
    w[side] = 1 - along
    w[(side + 1) % n] += along
    return w
  }
  const far = ring.map((q) => hypot2(q[0] - x, q[1] - y)), half = ring.map((a, i) => {
    const j = (i + 1) % n, b = ring[j], ax = a[0] - x, ay = a[1] - y, bx = b[0] - x, by = b[1] - y
    return (far[i] * far[j] - ax * bx - ay * by) / (ax * by - ay * bx)
  })
  for (let i = 0; i < n; i++) w[i] = (half[(i + n - 1) % n] + half[i]) / far[i]
  return w
}

/**
 * Lo que ya llevaba apuntado una malla, en otra que sale de ella: cada cara `f` viene de la `from(f)` (o de ninguna, −1), y las esquinas que siguen en su sitio
 * conservan lo suyo. Sin esto, retocar algo en una punta dejaría a facetas los cortes de la otra.
 */
export function carried(made: PolyMesh, m: PolyMesh, from: (face: number) => number): PolyMesh {
  if (!m.soft) return made
  const { P, FO, FV } = made, Q = m.P, S = m.soft, soft = made.soft ? Float32Array.from(made.soft) : new Float32Array(FV.length * 3)
  let any = false
  for (let f = 0; f < made.nf; f++) {
    const g = from(f)
    if (g < 0) continue
    for (let j = m.FO[g], e = m.FO[g + 1]; j < e; j++) {
      if (!S[j * 3] && !S[j * 3 + 1] && !S[j * 3 + 2]) continue
      const w = m.FV[j] * 3
      for (let k = FO[f]; k < FO[f + 1]; k++) { const v = FV[k] * 3; if (P[v] === Q[w] && P[v + 1] === Q[w + 1] && P[v + 2] === Q[w + 2]) { for (let c = 0; c < 3; c++) soft[k * 3 + c] = S[j * 3 + c]; any = true; break } }
    }
  }
  return any ? new PolyMesh(P, FO, FV, made.FR, made.FM, made.regions, soft) : made
}

/** Desde cuántos grados una pared recién sacada hace canto con la de al lado. */
const WALL = 40
/**
 * Una zona recortada en algo redondo, después de sacarla o hundirla. La curva de fuera se sigue viendo como antes y las paredes hacen canto con ella: con todo
 * suave, las esquinas que no llevaban nada apuntado se mezclarían con la pared, y alrededor saldrían pestañas oscuras. `made`: las caras de `m`, en su orden, y
 * detrás las paredes; `mask`, las que se han movido. Lo que no viene de un corte se queda como está.
 */
export function crispWalls(made: PolyMesh, m: PolyMesh, mask: Uint8Array, smooth: number, turned = false): PolyMesh {
  const { FO, FV } = made, nf = m.nf
  if (!m.soft || smooth <= WALL || made.nf <= nf || FO[nf] !== m.FO[nf]) return made
  // Los vértices pueden haber cambiado de número, porque los de dentro ya no están: se casan por la esquina de su cara, que es la misma
  const rim = new Uint8Array(made.nv), old = new Uint8Array(m.nv), soft = made.soft ? Float32Array.from(made.soft) : new Float32Array(FV.length * 3)
  for (let k = FO[nf]; k < FV.length; k++) rim[FV[k]] = 1
  let cut = false
  for (let f = 0; f < nf; f++) if (!mask[f]) for (let k = FO[f]; k < FO[f + 1]; k++) if (rim[FV[k]]) { old[m.FV[k]] = 1; if (m.soft[k * 3] || m.soft[k * 3 + 1] || m.soft[k * 3 + 2]) cut = true }
  if (!cut) return made
  if (turned) for (let f = 0; f < nf; f++) if (mask[f]) soft.fill(0, FO[f] * 3, FO[f + 1] * 3)
  /** Apunta en las esquinas del borde lo que se ve en una malla, con las caras que tocan ese borde. */
  const note = (of: PolyMesh, edge: Uint8Array, angle: number, wanted: (f: number) => boolean): void => {
    const list: number[] = []
    for (let f = 0; f < of.nf; f++) for (let k = of.FO[f]; k < of.FO[f + 1]; k++) if (edge[of.FV[k]]) { list.push(f); break }
    const L = cornerNormals(part(of, list), angle)
    let c = 0
    for (const f of list) for (let k = of.FO[f]; k < of.FO[f + 1]; k++, c++) if (edge[of.FV[k]] && wanted(f)) for (let d = 0; d < 3; d++) soft[k * 3 + d] = L[c * 3 + d]
  }
  note(m, old, smooth, (f) => !mask[f])
  note(new PolyMesh(made.P, FO, FV, made.FR, made.FM, made.regions), rim, WALL, (f) => f >= nf || mask[f] === 1)
  return new PolyMesh(made.P, FO, FV, made.FR, made.FM, made.regions, soft)
}
