// Una malla que llega entera de un archivo (FBX, OBJ, PLY, STL): sus caras con todos sus lados y lo que trae cada esquina. Aquí se pone en orden (sin vértices
// sueltos ni caras sin área) y se averigua cuánto se suaviza para que se vea como en el programa de origen. Todo va con listas de números: una de un millón de
// caras se queda en décimas de segundo.

import type { Morph } from "../core/morph.ts"
import { list } from "../core/shared.ts"
import { PolyMesh, cornerNormals } from "../mesh/mesh.ts"
import type { Sheet } from "./solid.ts"
import { weldMany } from "./weld.ts"

/** Una cara sin material. */
export const NONE = 65535

export type Block = {
  P: Float64Array
  FO: Int32Array
  FV: Int32Array
  /** Ranura de material de cada cara. */
  FM: Uint16Array
  /** Región de cada cara, y cómo se llaman; la 0 no tiene nombre. */
  FR: Uint16Array
  regions: string[]
  /** Hacia dónde mira la superficie: las direcciones y cuál le toca a cada esquina (null: hay una por vértice). */
  normals?: { D: ArrayLike<number>; where: Int32Array | null } | null
  /** UV por esquina, con la v hacia arriba. */
  uv?: Float32Array | null
  /** Los demás juegos de UV. */
  sheets?: readonly Sheet[]
  /** Juegos de color por esquina: cuatro números, en lineal. */
  colors?: readonly Sheet[]
  /** Por vértice, cuatro huesos y lo que tira cada uno. */
  pull?: { idx: Uint16Array; w: Float32Array } | null
  /** Gestos: qué vértices mueve cada uno y cuánto. */
  moves?: readonly { at: Int32Array; d: Float64Array }[]
  /** Sin normales, cuánto se suaviza. */
  smooth?: number
}
export type Built = { mesh: PolyMesh; uv: Float32Array | null; colors?: readonly Sheet[]; sheets?: readonly Sheet[]; smooth: number; moves: Morph[]; pulled?: { idx: Uint16Array; w: Float32Array } }

/** Se queda con las esquinas de `keep` en una lista de `width` números por esquina. */
function picked(data: Float32Array, keep: Int32Array, width: number): Float32Array {
  const out = new Float32Array(keep.length * width)
  for (let k = 0; k < keep.length; k++) for (let i = 0; i < width; i++) out[k * width + i] = data[keep[k] * width + i]
  return out
}

const real = new Float64Array(3), bits = new Int32Array(real.buffer)
/** De cada punto, cuál es el primero que está en el mismo sitio, numerados en orden de aparición. `apart`: si dos del mismo sitio no son el mismo. */
export function weldPoints(P: Float64Array | Float32Array, apart?: (a: number, b: number) => boolean): { id: Int32Array; first: Int32Array } {
  const nv = P.length / 3
  if (nv > 50_000 && !apart) return weldMany(P)
  const id = new Int32Array(nv), first = new Int32Array(nv)
  let cap = 16
  while (cap < nv * 2) cap *= 2
  const table = new Int32Array(cap).fill(-1)
  let n = 0
  for (let v = 0; v < nv; v++) {
    // Sumar cero deja un solo cero: −0 y 0 son el mismo sitio
    const x = P[v * 3] + 0, y = P[v * 3 + 1] + 0, z = P[v * 3 + 2] + 0
    real[0] = x
    real[1] = y
    real[2] = z
    let h = Math.imul(Math.imul(Math.imul(bits[0] ^ Math.imul(bits[1], 0x9e3779b1), 0x85ebca6b) ^ bits[2] ^ Math.imul(bits[3], 0xc2b2ae35), 0x27d4eb2f) ^ bits[4] ^ Math.imul(bits[5], 0x165667b1), 0x9e3779b1)
    h = (h ^ (h >>> 15)) & (cap - 1)
    for (let u = table[h]; u >= 0; u = table[h]) {
      const o = first[u] * 3
      if (P[o] === x && P[o + 1] === y && P[o + 2] === z && !apart?.(first[u], v)) break
      h = (h + 1) & (cap - 1)
    }
    if (table[h] < 0) (table[h] = n), (first[n++] = v)
    id[v] = table[h]
  }
  return { id, first: first.subarray(0, n) }
}

/** La malla, en orden y lista para usar. `weld`: junta los vértices que están en el mismo sitio; sin decirlo, solo si no hay dos caras que compartan ninguno. */
export function built(b: Block, weld?: boolean): Built {
  let { P, FO, FV, FM, FR, uv = null, colors, sheets, pull, moves = [] } = b
  const nv = P.length / 3
  let odd = 0
  for (let i = 0; i < P.length; i++) odd += P[i] * 0
  if (odd !== 0) throw new Error("un vértice no tiene tres números")
  // ¿Hay alguna cara a un vértice que no existe, con uno repetido o con menos de tres? ¿Y algún vértice en más de una?
  let most = 0, faulty = false, shares = false
  const used = new Uint8Array(nv)
  for (let k = 0; k < FV.length; k++) {
    const v = FV[k]
    if (v >>> 0 >= nv) throw new Error("una cara usa un vértice que no existe")
    if (used[v]) shares = true
    else (used[v] = 1), most++
  }
  let id: Int32Array | null = null, first: Int32Array | null = null
  if (weld ?? (!shares && FO.length > 2)) {
    // Los labios cerrados están en el mismo sitio, pero un gesto los separa; y lo mismo si tiran de ellos huesos distintos
    const w = weldPoints(P, pull || moves.length ? unlike(nv, pull ?? null, moves) : undefined)
    if (w.first.length < nv) (id = w.id), (first = w.first)
  }
  // Un vértice sin ninguna cara no se ve, pero estira la caja del objeto: fuera
  if (id || most < nv) {
    const count = first ? first.length : nv, seen = new Uint8Array(count), place = new Int32Array(count).fill(-1)
    for (let k = 0; k < FV.length; k++) seen[id ? id[FV[k]] : FV[k]] = 1
    let n = 0
    for (let u = 0; u < count; u++) if (seen[u]) place[u] = n++
    const from = new Int32Array(n), Q = list(Float64Array, n * 3), fv = list(Int32Array, FV.length)
    for (let u = 0; u < count; u++) if (seen[u]) from[place[u]] = first ? first[u] : u
    for (let v = 0; v < n; v++) for (let c = 0; c < 3; c++) Q[v * 3 + c] = P[from[v] * 3 + c]
    for (let k = 0; k < FV.length; k++) fv[k] = place[id ? id[FV[k]] : FV[k]]
    if (pull) {
      const p = pull
      pull = { idx: Uint16Array.from({ length: n * 4 }, (_, i) => p.idx[from[i >> 2] * 4 + (i & 3)]), w: Float32Array.from({ length: n * 4 }, (_, i) => p.w[from[i >> 2] * 4 + (i & 3)]) }
    }
    if (moves.length) {
      const back = new Int32Array(nv).fill(-1)
      for (let v = 0; v < n; v++) back[from[v]] = v
      moves = moves.map(({ at, d }) => { const own: number[] = [], go: number[] = []; for (let i = 0; i < at.length; i++) if (back[at[i]] >= 0) (own.push(back[at[i]]), go.push(d[i * 3], d[i * 3 + 1], d[i * 3 + 2])); return { at: Int32Array.from(own), d: Float64Array.from(go) } })
    }
    b = { ...b, normals: b.normals && (b.normals.where ? b.normals : { D: b.normals.D, where: FV }) }
    ;[P, FV] = [Q, fv]
  }
  for (let f = 0; !faulty && f + 1 < FO.length; f++) {
    const a = FO[f], n = FO[f + 1] - a
    if (n === 3) faulty = FV[a] === FV[a + 1] || FV[a + 1] === FV[a + 2] || FV[a] === FV[a + 2]
    else if (n === 4) faulty = FV[a] === FV[a + 1] || FV[a + 1] === FV[a + 2] || FV[a + 2] === FV[a + 3] || FV[a + 3] === FV[a] || FV[a] === FV[a + 2] || FV[a + 1] === FV[a + 3]
    else faulty = n < 3 || new Set(FV.subarray(a, a + n)).size < n
  }
  let where = b.normals ? (b.normals.where ?? null) : null
  if (faulty) {
    // De cada cara, sus vértices sin repetir; con menos de tres, nada
    const keep: number[] = [], fo = [0], faces: number[] = [], one = new Set<number>()
    for (let f = 0; f + 1 < FO.length; f++) {
      const from = keep.length
      one.clear()
      for (let k = FO[f]; k < FO[f + 1]; k++) if (!one.has(FV[k])) (one.add(FV[k]), keep.push(k))
      if (keep.length - from < 3) keep.length = from
      else (fo.push(keep.length), faces.push(f))
    }
    const K = Int32Array.from(keep)
    if (b.normals && !where) where = FV
    ;[FO, FV, FM, FR] = [Int32Array.from(fo), Int32Array.from(K, (k) => FV[k]), Uint16Array.from(faces, (f) => FM[f]), Uint16Array.from(faces, (f) => FR[f])]
    if (where) { const w = where; where = Int32Array.from(K, (k) => w[k]) }
    if (uv) uv = picked(uv, K, 2)
    colors = colors?.map(({ name, data }) => ({ name, data: picked(data, K, 4) }))
    sheets = sheets?.map(({ name, data }) => ({ name, data: picked(data, K, 2) }))
  }
  if (FO.length < 2) throw new Error("no tiene ninguna cara")
  const plain = new PolyMesh(P, FO, FV, FR, FM, b.regions), { mesh, smooth } = b.normals ? rounded(plain, b.normals.D, where) : { mesh: plain, smooth: b.smooth ?? 30 }
  return { mesh, uv, ...(colors?.length ? { colors } : {}), ...(sheets?.length ? { sheets } : {}), smooth, moves: moves.map((m) => grown(m, mesh)), ...(pull ? { pulled: pull } : {}) }
}

/** Un gesto sin los vértices que no mueve. */
function grown({ at, d }: { at: Int32Array; d: Float64Array }, mesh: PolyMesh): Morph {
  const b = mesh.bbox(), eps = 1e-6 * Math.max(1e-9, b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]), own: number[] = [], go: number[] = []
  for (let i = 0; i < at.length; i++) if (Math.abs(d[i * 3]) > eps || Math.abs(d[i * 3 + 1]) > eps || Math.abs(d[i * 3 + 2]) > eps) (own.push(at[i]), go.push(d[i * 3], d[i * 3 + 1], d[i * 3 + 2]))
  return { at: own, d: go }
}
/** ¿Son distintos dos vértices del mismo sitio? Lo son si los mueven gestos distintos o tiran de ellos huesos distintos (la camisa y la piel que tapa). */
function unlike(nv: number, pull: Block["pull"], moves: NonNullable<Block["moves"]>): (a: number, b: number) => boolean {
  let far = 0
  const full = moves.map(({ at, d }) => { const out = new Float64Array(nv * 3); for (let i = 0; i < at.length; i++) for (let c = 0; c < 3; c++) (out[at[i] * 3 + c] = d[i * 3 + c]), (far = Math.max(far, Math.abs(d[i * 3 + c]))); return out })
  return (a, b) => {
    if (pull) {
      // Lo que a uno le sobra de cada hueso respecto al otro: como los dos suman uno, es también lo que le falta
      let off = 0
      for (let i = a * 4; i < a * 4 + 4; i++) {
        if (!(pull.w[i] > 0)) continue
        let w = pull.w[i]
        for (let j = b * 4; j < b * 4 + 4; j++) if (pull.w[j] > 0 && pull.idx[j] === pull.idx[i]) w -= pull.w[j]
        off += Math.max(0, w)
      }
      if (off >= 0.05) return true
    }
    return full.some((t) => Math.abs(t[a * 3] - t[b * 3]) > 1e-4 * far || Math.abs(t[a * 3 + 1] - t[b * 3 + 1]) > 1e-4 * far || Math.abs(t[a * 3 + 2] - t[b * 3 + 2]) > 1e-4 * far)
  }
}

/**
 * La normal de cada esquina con las caras repartidas en grupos de suavizado: suave entre las del mismo grupo, y con canto entre dos distintos. Las del 0 (o sin
 * grupo) van en facetas. `masks`: cada número son varios grupos a la vez, uno por bit, como en 3ds Max.
 */
export function grouped(P: Float64Array, FO: Int32Array, FV: Int32Array, group: Int32Array, masks = false): Float32Array {
  const nf = FO.length - 1, F = new Float64Array(nf * 3), out = new Float32Array(FV.length * 3), head = new Int32Array(P.length / 3).fill(-1), next = new Int32Array(FV.length), face = new Int32Array(FV.length)
  for (let f = 0; f < nf; f++) for (let k = FO[f], e = FO[f + 1], i = FV[e - 1] * 3; k < e; k++) {
    const j = FV[k] * 3
    F[f * 3] += (P[i + 1] - P[j + 1]) * (P[i + 2] + P[j + 2])
    F[f * 3 + 1] += (P[i + 2] - P[j + 2]) * (P[i] + P[j])
    F[f * 3 + 2] += (P[i] - P[j]) * (P[i + 1] + P[j + 1])
    face[k] = f
    next[k] = head[FV[k]]
    head[FV[k]] = k
    i = j
  }
  for (let k = 0; k < FV.length; k++) {
    const f = face[k], g = group[f]
    let x = F[f * 3], y = F[f * 3 + 1], z = F[f * 3 + 2]
    if (g > 0 || (masks && g)) for (let q = head[FV[k]]; q >= 0; q = next[q]) { const h = face[q]; if (h !== f && (masks ? group[h] & g : group[h] === g)) (x += F[h * 3]), (y += F[h * 3 + 1]), (z += F[h * 3 + 2]) }
    const l = Math.sqrt(x * x + y * y + z * z) || 1
    out[k * 3] = x / l
    out[k * 3 + 1] = y / l
    out[k * 3 + 2] = z / l
  }
  return out
}

/** Dos direcciones a menos de esto se ven igual. */
const SAME = Math.cos((2 * Math.PI) / 180)
/**
 * La malla con el suavizado que mejor explica las normales que traía el archivo, y apuntado en sus esquinas lo que ese suavizado no da (mallas de pocas caras
 * retocadas para verse lisas). `D`: las direcciones; `where`, cuál le toca a cada esquina (null: una por vértice).
 */
export function rounded(mesh: PolyMesh, D: ArrayLike<number>, where: ArrayLike<number> | null): { mesh: PolyMesh; smooth: number } {
  const quick = even(mesh, D, where)
  if (quick !== null) return { mesh, smooth: quick }
  const at = where ?? mesh.FV, smooth = smoothAngle(mesh, D, at)
  if (!(smooth > 0.5)) return { mesh, smooth }
  const now = cornerNormals(mesh, smooth), soft = new Float32Array(now.length)
  let off = 0
  for (let k = 0; k < at.length; k++) {
    const o = at[k] * 3, l = Math.sqrt(D[o] * D[o] + D[o + 1] * D[o + 1] + D[o + 2] * D[o + 2])
    if (!(l > 0)) continue
    const x = D[o] / l, y = D[o + 1] / l, z = D[o + 2] / l
    if (x * now[k * 3] + y * now[k * 3 + 1] + z * now[k * 3 + 2] >= SAME) continue
    off++
    soft[k * 3] = x
    soft[k * 3 + 1] = y
    soft[k * 3 + 2] = z
  }
  return { mesh: off ? new PolyMesh(mesh.P, mesh.FO, mesh.FV, mesh.FR, mesh.FM, mesh.regions, soft) : mesh, smooth }
}
/**
 * Los dos casos de casi siempre, de una pasada: todo suave (cada vértice mira hacia la media de sus caras) o todo en facetas (cada cara, hacia donde mira ella).
 * null si no es ninguno.
 */
function even({ P, FO, FV, nf, nv }: PolyMesh, D: ArrayLike<number>, where: ArrayLike<number> | null): number | null {
  // Lo que mira cada cara, con su área por medida, sumado en cada vértice
  const S = new Float64Array(nv * 3), LIMIT = Math.cos((49 * Math.PI) / 180) ** 2
  // Facetas: todas las esquinas de cada cara miran justo hacia donde mira la cara. Suave: cerca de la media, y ninguna cara se dobla sobre otra
  let flat = true, smooth = true, turns = false
  for (let f = 0; f < nf; f++) {
    const a = FO[f], b = FO[f + 1]
    let x = 0, y = 0, z = 0
    for (let k = a, i = FV[b - 1] * 3; k < b; k++) {
      const j = FV[k] * 3
      x += (P[i + 1] - P[j + 1]) * (P[i + 2] + P[j + 2])
      y += (P[i + 2] - P[j + 2]) * (P[i] + P[j])
      z += (P[i] - P[j]) * (P[i + 1] + P[j + 1])
      i = j
    }
    const l = x * x + y * y + z * z
    if (!(l > 0)) continue
    for (let k = a; k < b; k++) {
      const v = FV[k], o = (where ? where[k] : v) * 3, s = v * 3, nx = D[o], ny = D[o + 1], nz = D[o + 2], n = nx * nx + ny * ny + nz * nz, d = nx * x + ny * y + nz * z, dd = d * d, nl = n * l
      if (!(n > 0)) return null
      S[s] += x
      S[s + 1] += y
      S[s + 2] += z
      // Con cuadrados, que ahorran las raíces: a más de 0,08°, a más de 1°, y a tanto que dos caras del mismo vértice podrían estar dobladas
      if (d <= 0 || dd < 0.999998 * nl) flat = false
      if (d <= 0 || dd < 0.9997 * nl) turns = true
      if (d <= 0 || dd < LIMIT * nl) smooth = false
    }
    if (!flat && !smooth) return null
  }
  const near = (v: number, o: number): boolean => {
    const x = S[v], y = S[v + 1], z = S[v + 2], nx = D[o], ny = D[o + 1], nz = D[o + 2], d = nx * x + ny * y + nz * z
    return d > 0 && d * d >= SAME * SAME * (nx * nx + ny * ny + nz * nz) * (x * x + y * y + z * z)
  }
  if (smooth && !where) for (let v = 0; smooth && v < nv; v++) smooth = near(v * 3, v * 3)
  else if (smooth) for (let k = 0; smooth && k < FV.length; k++) smooth = near(FV[k] * 3, where![k] * 3)
  // Donde nada se dobla da igual, y se deja lo de siempre
  return smooth ? (turns ? 180 : 30) : flat ? 0 : null
}

/**
 * El ángulo de suavizado que mejor explica las normales que traía el archivo: en cada arista se sabe si iba suave (misma
 * normal a los dos lados) o viva, y cuánto dobla; se elige el corte con menos aristas mal clasificadas.
 */
function smoothAngle(mesh: PolyMesh, N: ArrayLike<number>, at: ArrayLike<number>): number {
  const { P, FO, FV } = mesh, FN = mesh.faceNormals(), soft = new Float64Array(181), hard = new Float64Array(181), { a, b, one, two, many } = mesh.edges().flat()
  const corner = (face: number, v: number): number => {
    for (let i = FO[face]; i < FO[face + 1]; i++) if (FV[i] === v) return at[i] * 3
    return at[FO[face]] * 3
  }, same = (i: number, j: number): boolean => i === j || N[i] * N[j] + N[i + 1] * N[j + 1] + N[i + 2] * N[j + 2] > 0.9995
  for (let e = 0; e < a.length; e++) {
    if (many[e] !== 2) continue
    const f = one[e], g = two[e], d = FN[f * 3] * FN[g * 3] + FN[f * 3 + 1] * FN[g * 3 + 1] + FN[f * 3 + 2] * FN[g * 3 + 2], angle = Math.round((Math.acos(Math.max(-1, Math.min(1, d))) * 180) / Math.PI)
    if (angle < 2) continue
    const u = a[e] * 3, v = b[e] * 3, long = Math.sqrt((P[u] - P[v]) ** 2 + (P[u + 1] - P[v + 1]) ** 2 + (P[u + 2] - P[v + 2]) ** 2)
    ;(same(corner(f, a[e]), corner(g, a[e])) && same(corner(f, b[e]), corner(g, b[e])) ? soft : hard)[angle] += long
  }
  let wrong = soft.reduce((s, v) => s + v, 0), best = wrong, cut = 0
  if (!wrong) return hard.some((v) => v > 0) ? 0 : 30
  for (let a = 1; a <= 180; a++) {
    wrong += hard[a] - soft[a]
    if (wrong < best - 1e-9) {
      best = wrong
      cut = a
    }
  }
  // A mitad de camino hasta la siguiente arista viva, para no quedar justo en el borde
  let next = cut + 1
  while (next <= 180 && !hard[next]) next++
  return Math.min(180, next > 180 ? 180 : Math.round((cut + next) / 2))
}
