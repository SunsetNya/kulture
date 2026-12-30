// Las piezas sueltas de una malla: qué caras van juntas, cuáles son sólidos y cuáles los huecos de otra. Lo usan las booleanas, separar un objeto en varios
// y la revisión de una malla.

import { type Vec3, v3 } from "../math/vec.ts"
import { PolyMesh, triangulateFace } from "./mesh.ts"

/** De qué pieza es cada cara (van juntas las que se tocan, aunque sea por un vértice), y cuántas hay. En el orden en que salen. */
export function loose(m: PolyMesh): { of: Int32Array; count: number } {
  const { FO, FV, nf } = m, up = new Int32Array(m.nv)
  for (let v = 0; v < up.length; v++) up[v] = v
  const root = (v: number): number => {
    while (up[v] !== v) v = up[v] = up[up[v]]
    return v
  }
  for (let f = 0; f < nf; f++) for (let i = FO[f] + 1, r = root(FV[FO[f]]); i < FO[f + 1]; i++) {
    const q = root(FV[i])
    if (q !== r) up[q] = r
  }
  const number = new Int32Array(m.nv).fill(-1), of = new Int32Array(nf)
  let count = 0
  for (let f = 0; f < nf; f++) {
    const r = root(FV[FO[f]])
    if (number[r] < 0) number[r] = count++
    of[f] = number[r]
  }
  return { of, count }
}

/** Las piezas de una malla cerrada, por número: la de cada cara, y de cada una su caja (seis números) y su volumen. Uno negativo es un hueco. */
export type Shells = { of: Int32Array; count: number; box: Float64Array; volume: Float64Array }
/** Si es de una pieza, null: no hay nada que mirar. */
export function shells(m: PolyMesh): Shells | null {
  const { of, count } = loose(m), { P, FO, FV, nf } = m
  if (count < 2) return null
  const box = new Float64Array(count * 6), volume = new Float64Array(count)
  for (let s = 0; s < count; s++) box.fill(Infinity, s * 6, s * 6 + 3).fill(-Infinity, s * 6 + 3, s * 6 + 6)
  for (let f = 0; f < nf; f++) {
    const s = of[f], o = s * 6, a = FV[FO[f]] * 3
    for (let i = FO[f]; i < FO[f + 1]; i++) {
      const p = FV[i] * 3
      for (let k = 0; k < 3; k++) {
        if (P[p + k] < box[o + k]) box[o + k] = P[p + k]
        if (P[p + k] > box[o + 3 + k]) box[o + 3 + k] = P[p + k]
      }
      if (i < FO[f] + 2) continue
      const q = FV[i - 1] * 3
      volume[s] += (P[a] * (P[q + 1] * P[p + 2] - P[q + 2] * P[p + 1]) + P[a + 1] * (P[q + 2] * P[p] - P[q] * P[p + 2]) + P[a + 2] * (P[q] * P[p + 1] - P[q + 1] * P[p])) / 6
    }
  }
  return { of, count, box, volume }
}

/** ¿Está un punto dentro de unas caras que cierran? Suma de los ángulos con que se ven desde él. */
function holds(m: PolyMesh, faces: readonly number[], p: Vec3): boolean {
  let turn = 0
  const tris: number[] = []
  for (const f of faces) triangulateFace(m, f, tris)
  for (let i = 0; i < tris.length; i += 3) {
    const a = v3.sub(m.vert(tris[i]), p), b = v3.sub(m.vert(tris[i + 1]), p), c = v3.sub(m.vert(tris[i + 2]), p), x = v3.len(a), y = v3.len(b), z = v3.len(c)
    turn += 2 * Math.atan2(v3.dot(a, v3.cross(b, c)), x * y * z + v3.dot(a, b) * z + v3.dot(b, c) * x + v3.dot(c, a) * y)
  }
  return Math.abs(turn) > 2 * Math.PI
}

/** Las caras repartidas en sólidos: cada pieza con volumen, con los huecos que lleva dentro. */
export function solids(m: PolyMesh, { of, count, box, volume }: Shells): number[][] {
  const faces: number[][] = Array.from({ length: count }, () => []), solid: number[] = []
  for (let f = 0; f < m.nf; f++) faces[of[f]].push(f)
  for (let s = 0; s < count; s++) if (volume[s] > 0) solid.push(s)
  const groups = new Map(solid.map((i) => [i, [...faces[i]]]))
  for (let h = 0; h < count; h++) {
    if (volume[h] > 0) continue
    const p = m.vert(m.FV[m.FO[faces[h][0]]]), out = solid.filter((i) => [0, 1, 2].every((k) => box[i * 6 + k] <= box[h * 6 + k] && box[i * 6 + 3 + k] >= box[h * 6 + 3 + k])).sort((a, b) => volume[a] - volume[b])
    const home = out.length > 1 ? (out.find((i) => holds(m, faces[i], p)) ?? out[0]) : out[0]
    if (home !== undefined) for (const f of faces[h]) groups.get(home)!.push(f)
  }
  return [...groups.values()]
}

/** Un número por vértice, siempre a −1 entre un uso y otro: para sacar mil piezas de una malla no se recorre mil veces entera. */
let scratch = new Int32Array(0)
/** Los vértices que usan unas caras, del menor al mayor. */
function usedBy(m: PolyMesh, faces: ArrayLike<number>): Int32Array {
  if (scratch.length < m.nv) scratch = new Int32Array(m.nv).fill(-1)
  let corners = 0, n = 0
  for (let i = 0; i < faces.length; i++) corners += m.FO[faces[i] + 1] - m.FO[faces[i]]
  const list = new Int32Array(Math.min(corners, m.nv))
  for (let i = 0; i < faces.length; i++) for (let k = m.FO[faces[i]]; k < m.FO[faces[i] + 1]; k++) if (scratch[m.FV[k]] < 0) { scratch[m.FV[k]] = 0; list[n++] = m.FV[k] }
  const out = list.slice(0, n).sort()
  for (let i = 0; i < n; i++) scratch[out[i]] = -1
  return out
}

/** De unas caras, de qué esquina de la malla sale cada una de las suyas y de qué vértice cada uno: en el orden en que las deja `part`. */
export function cornersOf(m: PolyMesh, faces: ArrayLike<number>): { corner: Int32Array; vert: Int32Array } {
  const corner: number[] = []
  for (let i = 0; i < faces.length; i++) for (let k = m.FO[faces[i]]; k < m.FO[faces[i] + 1]; k++) corner.push(k)
  return { corner: Int32Array.from(corner), vert: usedBy(m, faces) }
}

/** Algunas caras de una malla, con los vértices que usan y todo lo suyo. */
export function part(m: PolyMesh, faces: ArrayLike<number>): PolyMesh {
  let corners = 0
  for (let i = 0; i < faces.length; i++) corners += m.faceSize(faces[i])
  const n = faces.length, vert = usedBy(m, faces), P = new Float64Array(vert.length * 3), FO = new Int32Array(n + 1), FV = new Int32Array(corners), soft = m.soft && new Float32Array(corners * 3), same = (l: Uint16Array): Uint16Array => new (l.constructor as Uint16ArrayConstructor)(n), FR = same(m.FR), FM = same(m.FM)
  for (let i = 0; i < vert.length; i++) { scratch[vert[i]] = i; for (let d = 0; d < 3; d++) P[i * 3 + d] = m.P[vert[i] * 3 + d] }
  let c = 0, some = false
  for (let i = 0; i < n; i++) {
    const f = faces[i]
    for (let k = m.FO[f]; k < m.FO[f + 1]; k++, c++) {
      FV[c] = scratch[m.FV[k]]
      if (soft) for (let d = 0; d < 3; d++) if ((soft[c * 3 + d] = m.soft![k * 3 + d]) !== 0) some = true
    }
    FO[i + 1] = c
    FR[i] = m.FR[f]
    FM[i] = m.FM[f]
  }
  for (let i = 0; i < vert.length; i++) scratch[vert[i]] = -1
  return new PolyMesh(P, FO, FV, FR, FM, m.regions, some ? soft : undefined)
}
