// De una rejilla de números a una malla: la piel por donde pasan de un lado al otro de un valor. Un punto en cada casilla que la cruza, en la media de sus cortes, y un
// cuadro por cada arista: sale en cuadros, cerrada y sin las esquinas de los cubos. Si por una casilla pasan dos trozos de piel, lleva dos puntos: con uno, se pegarían.

import type { Vec3 } from "../math/vec.ts"
import { PolyMesh } from "./mesh.ts"

/** Las doce aristas de una casilla: su eje y sus dos esquinas (bit 0, x; bit 1, y; bit 2, z). */
const EDGES = [0, 1, 2].flatMap((axis) => { const [p, q] = [0, 1, 2].filter((a) => a !== axis); return [0, 1, 2, 3].map((o) => { const a = ((o & 1) << p) | ((o >> 1) << q); return { axis, a, b: a | (1 << axis) } }) })
/** De cada combinación de esquinas dentro y fuera, a qué trozo de piel va cada arista cortada (o −1), y cuántos hay. */
const PIECES = Array.from({ length: 256 }, (_, signs) => {
  const inside = (c: number): boolean => (signs & (1 << c)) !== 0, cut = EDGES.map(({ a, b }) => inside(a) !== inside(b)), root = EDGES.map((_, e) => e), find = (e: number): number => (root[e] === e ? e : (root[e] = find(root[e])))
  for (let axis = 0; axis < 3; axis++) for (const side of [0, 1]) {
    const mine = EDGES.flatMap(({ a, b }, e) => (((a >> axis) & 1) === side && ((b >> axis) & 1) === side && cut[e] ? [e] : []))
    if (mine.length === 2) root[find(mine[0])] = find(mine[1])
    // En una cara con las esquinas alternas, cada una de las de dentro va por su lado: la casilla de enfrente ve lo mismo y hace lo mismo
    else if (mine.length === 4) for (let c = 0; c < 8; c++) if (((c >> axis) & 1) === side && inside(c)) { const [e, f] = mine.filter((m) => EDGES[m].a === c || EDGES[m].b === c); root[find(e)] = find(f) }
  }
  const names = [...new Set(EDGES.flatMap((_, e) => (cut[e] ? [find(e)] : [])))]
  return { of: Int8Array.from(EDGES, (_, e) => (cut[e] ? names.indexOf(find(e)) : -1)), count: names.length }
})

/** `at(x, y, z)`: lo que vale una casilla. Dentro es lo que queda por debajo de `level`. Los puntos, en casillas. */
export function netOf(n: Vec3, at: (x: number, y: number, z: number) => number, level: number, region: string): PolyMesh | null {
  const [nx, ny, nz] = n, P: number[] = [], FO = [0], FV: number[] = [], wide = nx + 1, row = wide * (ny + 1) * 12, slices = [new Int32Array(row).fill(-1), new Int32Array(row).fill(-1)], v = new Float64Array(8), sum = new Float64Array(16)
  // Fuera de la rejilla no hay nada: así la piel se cierra también en sus paredes
  const get = (x: number, y: number, z: number): number => (x < 0 || y < 0 || z < 0 || x >= nx || y >= ny || z >= nz ? 1 : at(x, y, z) - level)
  for (let z = -1; z < nz; z++) {
    const now = slices[(z + 1) & 1], under = slices[z & 1]
    now.fill(-1)
    for (let y = -1; y < ny; y++) for (let x = -1; x < nx; x++) {
      let signs = 0
      for (let k = 0; k < 8; k++) { v[k] = get(x + (k & 1), y + ((k >> 1) & 1), z + (k >> 2)); if (v[k] < 0) signs |= 1 << k }
      if (signs === 0 || signs === 255) continue
      const { of, count } = PIECES[signs], first = P.length / 3, me = ((y + 1) * wide + x + 1) * 12
      sum.fill(0)
      for (let e = 0; e < 12; e++) {
        const p = of[e]
        if (p < 0) continue
        const { axis, a, b } = EDGES[e], u = v[a] / (v[a] - v[b])
        for (let c = 0; c < 3; c++) sum[p * 4 + c] += ((a >> c) & 1) + (c === axis ? u : 0)
        sum[p * 4 + 3]++
        now[me + e] = first + p
      }
      for (let p = 0; p < count; p++) P.push(x + sum[p * 4] / sum[p * 4 + 3], y + sum[p * 4 + 1] / sum[p * 4 + 3], z + sum[p * 4 + 2] / sum[p * 4 + 3])
      // Las tres aristas que salen de la primera esquina ya tienen sus cuatro casillas: un cuadro cada una
      const inside = v[0] < 0, west = me - 12, south = me - wide * 12, both = south - 12, quad = (a: number, b: number, c: number, d: number, flip: boolean): void => { if (a < 0 || b < 0 || c < 0 || d < 0) return; if (flip) FV.push(a, b, c, d); else FV.push(d, c, b, a); FO.push(FV.length) }
      if (v[1] < 0 !== inside && y >= 0 && z >= 0) quad(now[me], now[south + 1], under[south + 3], under[me + 2], inside)
      if (v[2] < 0 !== inside && x >= 0 && z >= 0) quad(now[me + 4], under[me + 6], under[west + 7], now[west + 5], inside)
      if (v[4] < 0 !== inside && x >= 0 && y >= 0) quad(now[me + 8], now[west + 9], now[both + 11], now[south + 10], inside)
    }
  }
  const nf = FO.length - 1
  return nf ? new PolyMesh(P, FO, FV, new Uint16Array(nf), new Uint16Array(nf), [region]) : null
}
