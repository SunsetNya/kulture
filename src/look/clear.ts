// Lo transparente en `look`: el vidrio, el agua, un plástico a medias. Primero se pinta todo lo opaco y después, de lejos a cerca, se pone encima cada pieza clara
// con su tinte, sus bordes y su brillo. Es un dibujo para leer la escena (no refracta), pero lo que hay detrás o dentro se ve, y con su color.

import type { Mat4, Vec3 } from "../math/vec.ts"
import type { Material } from "../core/doc.ts"
import type { TriBuffers } from "../mesh/triangles.ts"
import { hexToRgb } from "../core/schema.ts"
import { BACK } from "./coat.ts"

/** Cómo es un material claro: con qué se tiñe lo de detrás (rojo, verde y azul, de 0 a 1), cuánto se ve de él mirado de frente y su color. */
export type Pane = { readonly tint: Vec3; readonly cover: number; readonly own: Vec3; readonly rough: number }
/** null si no se ve nada a su través. `chord`: lo que recorre de media la luz por dentro de la pieza, en metros. */
export function paneOf(m: Material, chord: number): Pane | null {
  const t = m.transmission ?? 0, own = hexToRgb(m.color) as Vec3
  if (t < 0.3) return m.opacity < 0.97 ? { tint: [1, 1, 1], cover: m.opacity, own, rough: m.roughness } : null
  // El color se lo come el grosor, como al trazar; aquí, con el grosor medio de la pieza y sin llegar a negro: que se siga sabiendo de qué color es
  const inside = m.attenuationColor && m.attenuationDistance ? (hexToRgb(m.attenuationColor) as Vec3).map((c) => Math.max(0.02, c) ** Math.min(2.2, chord / m.attenuationDistance!)) : [1, 1, 1]
  return { tint: own.map((c, i) => c * inside[i]) as unknown as Vec3, cover: Math.max(0.1 + 0.55 * m.roughness, 1 - t * m.opacity), own, rough: m.roughness }
}
/** Lo que recorre de media un rayo por dentro de un sólido: 4 · volumen / superficie. En una botella, sus dos paredes. */
export function chordOf(P: ArrayLike<number>, corner: ArrayLike<number>): number {
  let volume = 0, area = 0
  const ox = P[0] ?? 0, oy = P[1] ?? 0, oz = P[2] ?? 0
  for (let i = 0; i < corner.length; i += 3) {
    const a = corner[i] * 3, b = corner[i + 1] * 3, c = corner[i + 2] * 3
    const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2], vx = P[c] - P[a], vy = P[c + 1] - P[a + 1], vz = P[c + 2] - P[a + 2]
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx
    volume += (P[a] - ox) * nx + (P[a + 1] - oy) * ny + (P[a + 2] - oz) * nz
    area += Math.sqrt(nx * nx + ny * ny + nz * nz)
  }
  return area > 0 ? (4 * Math.abs(volume / 6)) / (area / 2) : 0
}

export type Glazing = {
  W: number
  /** Lo pintado hasta ahora, y lo cerca que está lo opaco de cada punto. */
  color: Float32Array
  depth: Float32Array
  /** La pieza sola, dibujada aparte: dónde está, qué triángulo se ve y en qué parte. */
  one: { depth: Float32Array; who: Uint32Array; tri: Uint32Array; bary: Float32Array }
  /** Los puntos que puede ocupar. */
  x0: number; x1: number; y0: number; y1: number
  shape: TriBuffers
  normal: Mat4
  panes: readonly (Pane | null)[]
  key: Vec3; half: Vec3; dir: Vec3
}
/** Pone una pieza clara encima de lo que ya hay. Devuelve en cuántos puntos se ve. */
export function glaze({ W, color, depth, one, x0, x1, y0, y1, shape: { N, corner: C, triMaterial }, normal: M, panes, key, half, dir }: Glazing): number {
  let count = 0
  for (let y = y0; y <= y1; y++) for (let i = y * W + x0, end = y * W + x1; i <= end; i++) {
    if (!one.who[i] || !(one.depth[i] > depth[i])) continue
    const raw = one.tri[i], back = raw >= BACK, t = back ? raw - BACK : raw, pane = panes[triMaterial[t]] ?? panes[0]
    if (!pane) continue
    count++
    const p = C[t * 3] * 3, q = C[t * 3 + 1] * 3, r = C[t * 3 + 2] * 3, a = one.bary[i * 2], b = one.bary[i * 2 + 1], c = 1 - a - b
    const lx = a * N[p] + b * N[q] + c * N[r], ly = a * N[p + 1] + b * N[q + 1] + c * N[r + 1], lz = a * N[p + 2] + b * N[q + 2] + c * N[r + 2]
    let nx = M[0] * lx + M[4] * ly + M[8] * lz, ny = M[1] * lx + M[5] * ly + M[9] * lz, nz = M[2] * lx + M[6] * ly + M[10] * lz
    const l = (Math.sqrt(nx * nx + ny * ny + nz * nz) || 1) * (back ? -1 : 1)
    nx /= l
    ny /= l
    nz /= l
    const nv = Math.min(1, Math.abs(nx * dir[0] + ny * dir[1] + nz * dir[2])), nh = Math.max(0, nx * half[0] + ny * half[1] + nz * half[2]), lit = 0.42 + 0.58 * Math.max(0, nx * key[0] + ny * key[1] + nz * key[2])
    // De canto se ve más el vidrio que lo de detrás: así se lee su silueta
    const edge = (1 - nv) ** 3, cover = Math.min(1, pane.cover + (1 - pane.cover) * 0.6 * edge), shine = (1 - pane.rough * 0.7) * nh ** (12 + (1 - pane.rough) * 160) * 0.75
    for (let k = 0; k < 3; k++) color[i * 3 + k] = color[i * 3 + k] * pane.tint[k] * (1 - cover) + (0.25 + 0.75 * pane.tint[k]) * pane.own[k] * lit * cover + shine
  }
  return count
}
