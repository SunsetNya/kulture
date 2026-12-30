// Hacia dónde mira cada cara: que las vecinas estén de acuerdo y que lo cerrado mire hacia fuera.

import { type Box, boxGrow, emptyBox } from "../math/vec.ts"
import { PolyMesh } from "./mesh.ts"

/** ¿Recorre la cara `f` la arista de `a` a `b`, en ese sentido? */
function forward(m: PolyMesh, f: number, a: number, b: number): boolean {
  const from = m.FO[f], to = m.FO[f + 1]
  for (let k = from; k < to; k++) if (m.FV[k] === a && m.FV[k + 1 < to ? k + 1 : from] === b) return true
  return false
}

/** Aristas donde una cara mira hacia un lado y su vecina hacia el otro: las dos la recorren en el mismo sentido. */
export function againstEdges(m: PolyMesh): number {
  const { a, b, one, two, many } = m.edges().flat()
  let n = 0
  for (let e = 0; e < a.length; e++) if (many[e] === 2 && forward(m, one[e], a[e], b[e]) === forward(m, two[e], a[e], b[e])) n++
  return n
}

/** Copia con solo esas caras en sentido contrario. */
export function flipFaces(m: PolyMesh, mask: ArrayLike<number | boolean>): PolyMesh {
  const FV = m.FV.slice(), S = m.soft, soft = S && Float32Array.from(S)
  for (let f = 0; f < m.nf; f++) if (mask[f]) for (let a = m.FO[f], b = m.FO[f + 1], k = a; k < b; k++) {
    const from = a + b - 1 - k
    FV[k] = m.FV[from]
    if (soft) for (let c = 0; c < 3; c++) soft[k * 3 + c] = -S![from * 3 + c]
  }
  return new PolyMesh(m.P, m.FO, FV, m.FR, m.FM, m.regions, soft)
}

const inside = (a: Box, b: Box): boolean => [0, 1, 2].every((k) => a.min[k] > b.min[k] && a.max[k] < b.max[k])

/**
 * Pone de acuerdo a las caras de cada trozo, siguiendo a las que son más, y los trozos cerrados mirando hacia fuera. Un trozo coherente que mira hacia dentro
 * y está dentro de otro es un hueco, y se queda como está. `turned`: cuántas caras ha girado; `twisted`: hay algo de una sola cara, como una cinta de Möbius, y eso
 * no tiene arreglo. Sin nada que girar devuelve la misma malla.
 */
export function agreeSides(m: PolyMesh): { mesh: PolyMesh; turned: number; twisted: boolean } {
  const near: number[][] = Array.from({ length: m.nf }, () => []), rim = new Uint8Array(m.nf)
  // De cada cara, sus vecinas; en negativo, las que van al revés
  for (const [key, faces] of m.edges()) {
    if (faces.length !== 2) { for (const f of faces) rim[f] = 1; continue }
    const [a, b] = m.edgeFromKey(key), [f, g] = faces, odd = forward(m, f, a, b) === forward(m, g, a, b)
    if (f === g) { rim[f] = 1; continue }
    near[f].push(odd ? -g - 1 : g)
    near[g].push(odd ? -f - 1 : f)
  }
  const flip = new Int8Array(m.nf).fill(-1), pieces: { faces: number[]; closed: boolean; mixed: boolean; box: Box; volume: number }[] = []
  let twisted = false
  for (let s = 0; s < m.nf; s++) {
    if (flip[s] >= 0) continue
    const faces = [s], box = emptyBox()
    let closed = true, mixed = false, straight = 0, turned = 0
    flip[s] = 0
    for (let i = 0; i < faces.length; i++) {
      const f = faces[i]
      if (rim[f]) closed = false
      if (flip[f]) turned += m.faceArea(f)
      else straight += m.faceArea(f)
      for (const v of m.face(f)) boxGrow(box, m.vert(v))
      for (const x of near[f]) {
        const g = x < 0 ? -x - 1 : x, want = x < 0 ? 1 - flip[f] : flip[f]
        if (x < 0) mixed = true
        if (flip[g] < 0) { flip[g] = want; faces.push(g) } else if (flip[g] !== want) twisted = true
      }
    }
    if (turned > straight) for (const f of faces) flip[f] = 1 - flip[f]
    let volume = 0
    if (closed) {
      const o = m.vert(m.FV[m.FO[s]])
      for (const f of faces) {
        const v = m.face(f), p = v.map((i) => { const q = m.vert(i); return [q[0] - o[0], q[1] - o[1], q[2] - o[2]] }), way = flip[f] ? -1 : 1
        for (let k = 1; k + 1 < p.length; k++) { const [a, b, c] = [p[0], p[k], p[k + 1]]; volume += (way * (a[0] * (b[1] * c[2] - b[2] * c[1]) + a[1] * (b[2] * c[0] - b[0] * c[2]) + a[2] * (b[0] * c[1] - b[1] * c[0]))) / 6 }
      }
    }
    pieces.push({ faces, closed, mixed, box, volume })
  }
  if (twisted) return { mesh: m, turned: 0, twisted }
  const whole = pieces.filter((p) => p.closed)
  for (const p of whole) if (p.volume < 0 && (p.mixed || !whole.some((q) => q !== p && inside(p.box, q.box)))) for (const f of p.faces) flip[f] = 1 - flip[f]
  const turned = flip.reduce((n, x) => n + x, 0)
  return { mesh: turned ? flipFaces(m, flip) : m, turned, twisted }
}
