// La luz de una escena, guardada en las propias cosas: cuánta le llega a cada punto de su superficie, con sus sombras, sus rebotes y su color. Es lo que
// llevan los juegos y las webs para verse como un render sin calcular nada: el color de cada material se multiplica por ella (un «lightmap»).
//
// Cada pieza usa el mismo despliegue que sus texturas (tex/atlas.ts), así que vale el UV con el que sale en un FBX o un GLB; aquí se le busca un sitio en una
// imagen común, más grande cuanta más superficie tiene. Se traza como una foto, solo que cada píxel no mira desde una cámara: mira desde encima al punto de la
// superficie que le toca (`texels` en types.ts), que hace de blanco y mate.

import { type Obj, type State, textureMesh, textureTriangles, worldMatrix } from "../core/doc.ts"
import { KultureError } from "../core/errors.ts"
import { m4 } from "../math/vec.ts"
import { atlasOf } from "../tex/atlas.ts"
import { TEXEL } from "./types.ts"

/** Lado de los trozos en que se calcula: cada pieza cae entera en uno, y así ni el filtro de ruido ve costuras. */
export const CELL = 1024
/** Dónde queda una pieza: su esquina y su lado, en píxeles, y en qué hoja. */
export type Seat = { id: string; page: number; x: number; y: number; side: number }
export type Layout = { size: number; pages: number; /** Píxeles por metro que han salido. */ density: number; seats: Seat[] }
/** Píxeles de separación entre una pieza y otra: los que gastan los tamaños pequeños de la imagen. */
const GAP = 4
/** Lo que aprovecha, como poco, el despliegue con el que se cuenta: una mata de hierba, toda bordes, pediría ella sola una hoja entera. Sale con menos detalle, que en una hoja no se ve. */
const SPARSE = 0.15

type Spread = { uv: Float32Array; corner: Uint32Array; P: Float32Array; N: Float32Array; world: readonly number[]; /** Superficie en el mundo y en el despliegue. */ area: number; used: number }
const spreadOf = (state: State, o: Obj): Spread => {
  const tri = textureTriangles(o), { uv } = atlasOf(textureMesh(o), tri), { corner, P, N } = tri, world = worldMatrix(state, o), n = corner.length / 3
  let area = 0, used = 0
  for (let t = 0; t < n; t++) {
    const [a, b, c] = [0, 1, 2].map((k) => { const i = corner[t * 3 + k] * 3; return m4.point(world, [P[i], P[i + 1], P[i + 2]]) }), e = [0, 1, 2].map((k) => b[k] - a[k]), f = [0, 1, 2].map((k) => c[k] - a[k]), u = t * 6
    area += Math.hypot(e[1] * f[2] - e[2] * f[1], e[2] * f[0] - e[0] * f[2], e[0] * f[1] - e[1] * f[0]) / 2
    used += Math.abs((uv[u + 2] - uv[u]) * (uv[u + 5] - uv[u + 1]) - (uv[u + 4] - uv[u]) * (uv[u + 3] - uv[u + 1])) / 2
  }
  return { uv, corner, P, N, world, area, used }
}

/** Reparte las piezas por hojas de `size`, a `density` píxeles por metro; sin decirla, la mayor con la que caben todas en `pages` hojas. */
export function layoutOf(state: State, list: readonly Obj[], size: number, pages: number, density?: number, weight: (id: string) => number = () => 1): { layout: Layout; spreads: Map<string, Spread> } {
  const spreads = new Map(list.map((o) => [o.id, spreadOf(state, o)])), cells = Math.max(1, Math.floor(size / CELL)), cell = Math.min(CELL, size), room = cells * cells
  const at = (d: number): { seats: Seat[]; pages: number } => {
    const want = list.map((o) => { const s = spreads.get(o.id)!; return { id: o.id, side: Math.min(cell, Math.max(8, Math.ceil((d * weight(o.id) * Math.sqrt(s.area / Math.max(SPARSE, s.used))) / 4) * 4)) } }).sort((a, b) => b.side - a.side)
    // Por estantes, de mayor a menor, en trozos de `cell`
    const seats: Seat[] = [], shelves: { cell: number; y: number; h: number; x: number }[] = [], tops: number[] = []
    for (const { id, side } of want) {
      let s = shelves.find((s) => s.h >= side && s.x + side <= cell)
      if (!s) {
        let c = tops.findIndex((y) => y + side <= cell)
        if (c < 0) (c = tops.length), tops.push(0)
        s = { cell: c, y: tops[c], h: side, x: 0 }
        tops[c] += side + GAP
        shelves.push(s)
      }
      const page = Math.floor(s.cell / room), k = s.cell % room
      seats.push({ id, page, x: (k % cells) * cell + s.x, y: Math.floor(k / cells) * cell + s.y, side })
      s.x += side + GAP
    }
    return { seats, pages: Math.ceil(tops.length / room) }
  }
  let d = density
  if (d === undefined) {
    let low = 0.01, high = 1e6
    for (let i = 0; i < 40; i++) { const mid = Math.sqrt(low * high); if (at(mid).pages <= pages) low = mid; else high = mid }
    d = low
  }
  const got = at(d)
  if (got.pages > 64) throw new KultureError("bad_params", `A ${Math.round(d)} píxeles por metro hacen falta ${got.pages} hojas de ${size}.`, { path: "bake.density", hint: "Con menos densidad, o sin decirla: se busca la mayor que cabe." })
  return { layout: { size, pages: got.pages, density: d, seats: got.seats }, spreads }
}

/** Lo que mira cada píxel de un trozo de una hoja (TEXEL números). */
export function texelsOf(layout: Layout, spreads: ReadonlyMap<string, Spread>, page: number, x0: number, y0: number, w: number, h: number): Float32Array<ArrayBuffer> {
  const T = new Float32Array(w * h * TEXEL), firm = new Uint8Array(w * h)
  for (const s of layout.seats) {
    if (s.page !== page || s.x >= x0 + w || s.y >= y0 + h || s.x + s.side <= x0 || s.y + s.side <= y0) continue
    const { uv, corner, P, N, world } = spreads.get(s.id)!, nm = m4.normalMatrix(world as never), bx = s.x - x0, by = s.y - y0, n = corner.length / 3
    for (let t = 0; t < n; t++) {
      const X = [0, 1, 2].map((k) => uv[t * 6 + k * 2] * s.side + bx), Y = [0, 1, 2].map((k) => uv[t * 6 + k * 2 + 1] * s.side + by), full = (X[1] - X[0]) * (Y[2] - Y[0]) - (X[2] - X[0]) * (Y[1] - Y[0])
      if (!(Math.abs(full) > 1e-12)) continue
      const at = [0, 1, 2].map((k) => { const i = corner[t * 3 + k] * 3; return m4.point(world as never, [P[i], P[i + 1], P[i + 2]]) }), nn = [0, 1, 2].map((k) => { const i = corner[t * 3 + k] * 3; return [0, 1, 2].map((c) => nm[c] * N[i] + nm[4 + c] * N[i + 1] + nm[8 + c] * N[i + 2]) })
      // Cuánto cambia cada peso al pasar al píxel de la derecha y al de abajo, y con ellos el sitio
      const gx = [(Y[1] - Y[2]) / full, (Y[2] - Y[0]) / full, (Y[0] - Y[1]) / full], gy = [(X[2] - X[1]) / full, (X[0] - X[2]) / full, (X[1] - X[0]) / full], du = [0, 1, 2].map((c) => gx[0] * at[0][c] + gx[1] * at[1][c] + gx[2] * at[2][c]), dv = [0, 1, 2].map((c) => gy[0] * at[0][c] + gy[1] * at[1][c] + gy[2] * at[2][c])
      const reach = [0, 1, 2].map((k) => 1 / (Math.hypot(gx[k], gy[k]) || 1))
      for (let y = Math.max(0, by, Math.floor(Math.min(...Y) - 1.5)); y <= Math.min(h - 1, by + s.side - 1, Math.ceil(Math.max(...Y) + 1.5)); y++) for (let x = Math.max(0, bx, Math.floor(Math.min(...X) - 1.5)); x <= Math.min(w - 1, bx + s.side - 1, Math.ceil(Math.max(...X) + 1.5)); x++) {
        const px = x + 0.5, py = y + 0.5, b = [((X[1] - px) * (Y[2] - py) - (X[2] - px) * (Y[1] - py)) / full, ((X[2] - px) * (Y[0] - py) - (X[0] - px) * (Y[2] - py)) / full, 0]
        b[2] = 1 - b[0] - b[1]
        const inside = b[0] >= 0 && b[1] >= 0 && b[2] >= 0, i = y * w + x, o = i * TEXEL
        if (firm[i] === 2 || (!inside && (firm[i] || b.some((v, k) => v * reach[k] < -1.5)))) continue
        // En la franja de alrededor se mira al borde: más allá ya no hay pieza
        if (!inside) { for (let k = 0; k < 3; k++) b[k] = Math.max(0, b[k]); const sum = b[0] + b[1] + b[2]; for (let k = 0; k < 3; k++) b[k] /= sum }
        const v = [0, 1, 2].map((c) => b[0] * nn[0][c] + b[1] * nn[1][c] + b[2] * nn[2][c]), l = Math.hypot(v[0], v[1], v[2])
        if (!(l > 1e-12)) continue
        firm[i] = inside ? 2 : 1
        for (let c = 0; c < 3; c++) {
          T[o + c] = b[0] * at[0][c] + b[1] * at[1][c] + b[2] * at[2][c]
          T[o + 3 + c] = v[c] / l
          T[o + 6 + c] = inside ? du[c] : 0
          T[o + 9 + c] = inside ? dv[c] : 0
        }
      }
    }
  }
  return T
}

/** Rellena lo que no es de nadie con lo de al lado, para que al reducir la imagen no se cuele negro por los bordes. `light`: tres números por píxel. */
export function spreadOut(light: Float32Array, full: Uint8Array, w: number, h: number): void {
  let edge: number[] = []
  for (let i = 0; i < w * h; i++) if (!full[i]) edge.push(i)
  // Unas cuantas vueltas bastan: más lejos no llega ni el tamaño más pequeño que se usa
  for (let turn = 0; turn < 24 && edge.length; turn++) {
    const next: number[] = [], got: [number, number, number, number][] = []
    for (const i of edge) {
      const x = i % w, y = (i / w) | 0
      let r = 0, g = 0, b = 0, n = 0
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const X = x + dx, Y = y + dy
        if (X < 0 || Y < 0 || X >= w || Y >= h) continue
        const j = Y * w + X
        if (full[j]) (r += light[j * 3]), (g += light[j * 3 + 1]), (b += light[j * 3 + 2]), n++
      }
      if (n) got.push([i, r / n, g / n, b / n])
      else next.push(i)
    }
    if (!got.length) break
    for (const [i, r, g, b] of got) (light[i * 3] = r), (light[i * 3 + 1] = g), (light[i * 3 + 2] = b), (full[i] = 1)
    edge = next
  }
}
