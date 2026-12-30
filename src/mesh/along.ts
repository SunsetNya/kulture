// Repetir una malla a lo largo de una curva o doblarla con ella, y cortarla en rebanadas para que se pueda doblar.

import { type Mat4, type Vec3, DEG, m4, v3, hypot2 } from "../math/vec.ts"
import type { Walk } from "./curve.ts"
import { MeshBuilder, type PolyMesh, triangulateFace } from "./mesh.ts"

/**
 * Corta una malla en rebanadas. `u`: cuánto vale cada vértice en la dirección en que se corta; `cuts`, en orden, por dónde. Las caras vecinas
 * comparten los vértices nuevos: nada se abre. En `from`, si se da, queda de qué cara sale cada una.
 */
export function sliceMany(m: PolyMesh, u: ArrayLike<number>, cuts: readonly number[], from?: number[]): PolyMesh {
  let lo = Infinity, hi = -Infinity
  for (let v = 0; v < m.nv; v++) (lo = Math.min(lo, u[v])), (hi = Math.max(hi, u[v]))
  const n = cuts.length, eps = 1e-7 * (hi - lo)
  // De cada vértice: 2j si cae entre los cortes j − 1 y j; 2j + 1 si está en el corte j
  const lane = Array.from({ length: m.nv }, (_, v) => {
    let a = 0, b = n
    while (a < b) {
      const k = (a + b) >> 1
      if (cuts[k] < u[v] - eps) a = k + 1
      else b = k
    }
    return a < n && cuts[a] <= u[v] + eps ? 2 * a + 1 : 2 * a
  })
  const b = new MeshBuilder(), fresh = new Map<number, number>()
  b.appendVertices(m)
  /** Los vértices nuevos de una arista, yendo de `a` a `c`. */
  const between = (a: number, c: number): number[] => {
    const up = lane[a] < lane[c], x = up ? a : c, y = up ? c : a, first = (lane[x] + 1) >> 1, count = (lane[y] >> 1) - first
    if (count <= 0) return []
    const key = m.edgeKey(a, c)
    let id = fresh.get(key)
    if (id === undefined) {
      fresh.set(key, (id = b.nv))
      for (let j = first; j < first + count; j++) {
        b.vertex(v3.lerp(m.vert(x), m.vert(y), (cuts[j] - u[x]) / (u[y] - u[x])))
        lane.push(2 * j + 1)
      }
    }
    return Array.from({ length: count }, (_, k) => (up ? id! + k : id! + count - 1 - k))
  }
  const put = (verts: readonly number[], f: number): void => {
    const loop = verts.flatMap((v, i) => [v, ...between(v, verts[(i + 1) % verts.length])]), low = Math.min(...verts.map((v) => lane[v])), high = Math.max(...verts.map((v) => lane[v]))
    for (let k = (low + 1) >> 1; k <= high >> 1; k++) {
      const piece = loop.filter((v) => lane[v] >= 2 * k - 1 && lane[v] <= 2 * k + 1)
      // Entre dos cortes seguidos puede no haber ningún vértice propio: solo los de los dos cortes
      const some = piece.some((v) => lane[v] === 2 * k) || low === high || (piece.some((v) => lane[v] === 2 * k - 1) && piece.some((v) => lane[v] === 2 * k + 1))
      if (some && b.face(piece, m.regionOf(f), m.FM[f]) >= 0) from?.push(f)
    }
  }
  for (let f = 0; f < m.nf; f++) {
    const verts = m.face(f)
    // Si va y vuelve más de una vez en esa dirección, sus rebanadas podrían ser varias: por triángulos no hay duda
    let turns = 0, last = 0
    for (let i = 0; i <= verts.length; i++) {
      const s = Math.sign(lane[verts[(i + 1) % verts.length]] - lane[verts[i % verts.length]])
      if (s && last && s !== last) turns++
      if (s) last = s
    }
    if (turns <= 2) put(verts, f)
    else {
      const t: number[] = []
      triangulateFace(m, f, t)
      for (let i = 0; i < t.length; i += 3) put(t.slice(i, i + 3), f)
    }
  }
  return b.build()
}

/** Lo más que abarca una arista en una dirección. */
export function longestStep(m: PolyMesh, u: ArrayLike<number>): number {
  let most = 0
  for (let f = 0; f < m.nf; f++) for (let k = m.FO[f]; k < m.FO[f + 1]; k++) most = Math.max(most, Math.abs(u[m.FV[k]] - u[m.FV[k + 1 < m.FO[f + 1] ? k + 1 : m.FO[f]]]))
  return most
}

/** Unos cortes: lo que vale cada vértice en su dirección y por dónde van. Hechos en una malla, valen igual para otra con las mismas caras. */
export type Cuts = { u: Float64Array; at: number[] }
export const sliceAll = (m: PolyMesh, cuts: readonly Cuts[]): PolyMesh => cuts.reduce((a, c) => sliceMany(a, c.u, c.at), m)

/** Rebanadas iguales en un eje, tantas como `parts`; ninguna si la malla ya viene fina. */
export function evenCuts(m: PolyMesh, axis: number, parts: number): Cuts[] {
  const { min, max } = m.bbox(), size = max[axis] - min[axis], u = Float64Array.from({ length: m.nv }, (_, v) => m.P[v * 3 + axis])
  if (parts < 2 || !(size > 0) || longestStep(m, u) <= (1.5 * size) / parts) return []
  return [{ u, at: Array.from({ length: parts - 1 }, (_, i) => min[axis] + (size * (i + 1)) / parts) }]
}

/** Grados que puede girar algo de una rebanada a la siguiente y seguir pareciendo curvo. */
export const FACET = 7.5

// ------------------------------------------------------------------ una pieza sobre una curva

/** Cómo va una pieza sobre una curva. */
export type Laid = {
  /** Qué eje suyo va hacia delante. X: tal cual (Y a la izquierda, Z arriba). Y: igual de pie. Z: tumbada, con su frente (−Y) hacia arriba. */
  axis: 0 | 1 | 2
  /** Qué punto suyo va sobre la curva. */
  anchor: Vec3
  /** Lo que se aparta de ella: adelante, a la izquierda y arriba. */
  offset: Vec3
}
/** De los ejes de la pieza a adelante, izquierda y arriba. */
const FACING: Mat4[] = [
  [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
  [0, -1, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
  [0, -1, 0, 0, 0, 0, -1, 0, 1, 0, 0, 0, 0, 0, 0, 1],
]
const laidOut = ({ axis, anchor, offset }: Laid): Mat4 => m4.mul(m4.translation(offset), m4.mul(FACING[axis], m4.translation(v3.neg(anchor))))

/** Entre qué dos sitios de la curva: `range` en metros desde su principio, y en negativo desde el final. */
export function stretchOf(w: Walk, range?: readonly [number, number]): [number, number] {
  if (!range) return [0, w.length]
  const [a, b] = range.map((s) => (s < 0 ? w.length + s : s))
  return [a, b]
}

/** Dónde va cada copia: `count` repartidas por igual, o una cada `spacing` (ajustado para que casen los extremos). Con los dos, desde el principio y a esa distancia justa. */
export function stops(w: Walk, o: { count?: number; spacing?: number; range?: readonly [number, number] }): { at: number[]; step: number } {
  const [a, b] = stretchOf(w, o.range), long = b - a, round = w.closed && !o.range
  const n = o.count ?? Math.max(1, Math.round(long / o.spacing!) + (round ? 0 : 1)), step = o.count && o.spacing ? o.spacing : round ? long / n : n > 1 ? long / (n - 1) : 0
  return { at: Array.from({ length: n }, (_, i) => a + i * step), step }
}

/**
 * La matriz de cada copia de una fila que sigue la curva. `roll`: lo que gira cada una sobre la anterior, en grados. Sin `turn`, ninguna gira;
 * con `upright` giran hacia donde va la curva pero siguen de pie, suba o baje.
 */
export function rowAlong(w: Walk, at: readonly number[], laid: Laid, o: { roll?: number; turn?: boolean; upright?: boolean; grow?: number } = {}): Mat4[] {
  const pre = laidOut(laid), sky = v3.norm(Array.isArray(w.route.up?.[0]) || !w.route.up ? [0, 0, 1] : (w.route.up as Vec3))
  let ahead: Vec3 = v3.norm(v3.cross(Math.abs(sky[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0], sky))
  const frame = (s: number): Mat4 => {
    if (!o.upright) return w.frame(s)
    // En un tramo vertical no se sabe hacia dónde va: sigue como venía
    const { p, dir } = w.at(s), flat = v3.sub(dir, v3.scale(sky, v3.dot(dir, sky)))
    if (v3.len(flat) > 1e-3) ahead = v3.norm(flat)
    const left = v3.cross(sky, ahead)
    return [...ahead, 0, ...left, 0, ...sky, 0, ...p, 1]
  }
  return at.map((s, i) => {
    const size = o.grow !== undefined && o.grow !== 1 ? m4.scaling([o.grow ** i, o.grow ** i, o.grow ** i]) : null
    if (o.turn === false) {
      const { p, dir, up, right } = w.at(s), [f, l, u] = laid.offset, spot = [0, 1, 2].map((k) => p[k] + dir[k] * f - right[k] * l + up[k] * u) as Vec3
      const at0 = m4.translation(v3.neg(laid.anchor))
      return m4.mul(m4.translation(spot), size ? m4.mul(size, at0) : at0)
    }
    let m = size ? m4.mul(size, pre) : pre
    if (o.roll) m = m4.mul(m4.rotationAxis([1, 0, 0], o.roll * i), m)
    return m4.mul(frame(s), m)
  })
}

/** Los sitios entre `a` y `b` donde hay que cortar para que se vea curvo lo que siga el recorrido, y las esquinas vivas, que se cortan siempre. */
function stations(w: Walk, a: number, b: number): { bends: number[]; corners: { s: number; cut: Vec3; p: Vec3 }[] } {
  const bends: number[] = [], corners: { s: number; cut: Vec3; p: Vec3 }[] = [], laps = w.closed ? [Math.floor(a / w.length), Math.floor(b / w.length)] : [0, 0]
  for (let lap = laps[0]; lap <= laps[1]; lap++) {
    const from = lap * w.length
    for (const c of w.corners) if (from + c.s >= a - 1e-9 * w.length && from + c.s <= b + 1e-9 * w.length) corners.push({ s: from + c.s, cut: c.cut, p: w.at(c.s).p })
    for (let i = 0; i + 1 < w.along.length; i++) {
      const s0 = w.along[i], l = w.along[i + 1] - s0
      if (from + s0 + l < a || from + s0 > b) continue
      // Cuánto gira el marco en ese tramo, con su peralte
      const f = w.at(s0 + l * 1e-4), g = w.at(s0 + l * (1 - 1e-4)), turn = Math.acos(Math.max(-1, Math.min(1, (v3.dot(f.dir, g.dir) + v3.dot(f.up, g.up) + v3.dot(f.right, g.right) - 1) / 2))) / DEG
      if (turn < 0.2) continue
      const n = Math.max(1, Math.ceil(turn / FACET - 1e-3))
      for (let k = 0; k <= n; k++) bends.push(from + s0 + (l * k) / n)
    }
  }
  return { bends, corners }
}

/**
 * Dobla una malla con la curva: lo que mide en `axis` se tiende sobre ella desde el principio del tramo (con `fit`, estirado hasta ocuparlo
 * entero). Se corta sola por donde la curva gira. Devuelve también esos cortes, y por dónde de la curva empieza y acaba.
 */
export function bendAlong(m: PolyMesh, w: Walk, o: Laid & { fit?: boolean; range?: readonly [number, number] }): { mesh: PolyMesh; cuts: Cuts[]; from: number; to: number } {
  const pre = laidOut({ ...o, offset: [0, o.offset[1], o.offset[2]] }), ahead = (mesh: PolyMesh): Float64Array => Float64Array.from({ length: mesh.nv }, (_, v) => m4.point(pre, mesh.vert(v))[0])
  const u0 = ahead(m), [a, b] = stretchOf(w, o.range), start = a + o.offset[0]
  let lo = Infinity, hi = -Infinity
  for (const x of u0) (lo = Math.min(lo, x)), (hi = Math.max(hi, x))
  const k = o.fit && hi > lo ? (b - a) / (hi - lo) : 1, end = start + (hi - lo) * k, { bends, corners } = stations(w, Math.min(start, end), Math.max(start, end)), tiny = 1e-6 * (hi - lo)
  // Una malla que ya viene fina no se corta más: solo en las esquinas
  const gaps = bends.slice(1).map((s, i) => s - bends[i]).filter((g) => g > 1e-9), fine = !gaps.length || longestStep(m, u0) * k <= 1.5 * Math.min(...gaps)
  const cuts = [...(fine ? [] : bends), ...corners.map((c) => c.s)].map((s) => lo + (s - start) / k).filter((x) => x > lo + tiny && x < hi - tiny).sort((x, y) => x - y).filter((x, i, all) => !i || x - all[i - 1] > tiny)
  const flat = cuts.length ? sliceMany(m, u0, cuts) : m, P = new Array<number>(flat.P.length)
  let wide = 0
  const Q = Array.from({ length: flat.nv }, (_, v) => { const q = m4.point(pre, flat.vert(v)); wide = Math.max(wide, hypot2(q[1], q[2])); return q })
  // Hasta dónde se nota cada esquina: lo que se mete un tramo en el otro por dentro
  const reach = corners.map((c) => { const tilt = v3.dot(w.at(c.s - 1e-5 * w.length).dir, c.cut); return tilt > 0 ? (wide * Math.sqrt(Math.max(0, 1 - tilt * tilt))) / Math.max(0.05, tilt) : 0 }), far = Math.max(0, ...reach)
  /** Las esquinas a menos de eso de un sitio. */
  const around = (s: number): number[] => {
    let i = 0, j = corners.length
    while (i < j) { const k = (i + j) >> 1; if (corners[k].s < s - far - near) i = k + 1; else j = k }
    const out: number[] = []
    for (; i < corners.length && corners[i].s <= s + far + near; i++) if (Math.abs(corners[i].s - s) <= reach[i] + near) out.push(i)
    return out
  }
  const near = 1e-7 * (w.length + hi - lo), seen = new Map<number, ReturnType<Walk["at"]>>()
  const stepAt = (s: number) => { let g = seen.get(s); if (!g) seen.set(s, (g = w.at(s))); return g }
  Q.forEach(([x, left, high], v) => {
    const s = start + (x - lo) * k, close = corners.length ? around(s) : [], here = close.find((i) => Math.abs(corners[i].s - s) <= near), corner = here === undefined ? undefined : corners[here]
    // En una esquina, la sección es el corte a inglete: se llega a él siguiendo recto desde el tramo de antes
    const { p, dir, up, right } = stepAt(corner ? corner.s - 1e-5 * w.length : s), base = corner ? corner.p : p
    let q = [0, 1, 2].map((i) => base[i] - right[i] * left + up[i] * high) as Vec3
    for (const c of corner ? [corner] : close.map((i) => corners[i])) {
      const tilt = v3.dot(dir, c.cut)
      if (tilt <= 1e-3) continue
      // Por dentro de la esquina, los dos tramos se pisarían: cada uno acaba en el inglete
      const past = v3.dot(v3.sub(q, c.p), c.cut)
      if (corner || (s < c.s ? past > 0 : past < 0)) q = v3.sub(q, v3.scale(dir, past / tilt))
    }
    P[v * 3] = q[0]
    P[v * 3 + 1] = q[1]
    P[v * 3 + 2] = q[2]
  })
  return { mesh: flat.withPositions(P), cuts: cuts.length ? [{ u: u0, at: cuts }] : [], from: start, to: end }
}
