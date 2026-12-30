// Un volumen con la forma de una malla: cuánto se está por dentro de ella en cada punto, en una rejilla pequeña. De ahí
// sale después el humo con esa silueta (una nube con forma de conejo, la niebla de una habitación irregular).

import type { Vec3 } from "../math/vec.ts"
import type { VolumeDef } from "../core/scene.ts"

/** Celdas del lado mayor. La forma solo da la silueta gruesa: el detalle lo ponen los remolinos. */
const CELLS = 48

/**
 * `P`: tres vértices por triángulo (9 números), ya en los ejes del volumen. Devuelve su caja y la rejilla: 0 fuera, 1 en
 * lo más hondo. null si no encierra nada (una lámina, una malla abierta).
 */
export function bodyFrom(P: ArrayLike<number>): { min: Vec3; size: Vec3; body: NonNullable<VolumeDef["body"]> } | null {
  const lo: Vec3 = [Infinity, Infinity, Infinity], hi: Vec3 = [-Infinity, -Infinity, -Infinity]
  for (let i = 0; i < P.length; i++) {
    const k = i % 3
    if (P[i] < lo[k]) lo[k] = P[i]
    if (P[i] > hi[k]) hi[k] = P[i]
  }
  const side = Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) / (CELLS - 4)
  if (!(side > 0)) return null
  // Dos celdas vacías alrededor, para que el borde caiga a cero dentro de la caja
  const cells = [0, 1, 2].map((k) => Math.ceil((hi[k] - lo[k]) / side) + 4) as Vec3, [nx, ny, nz] = cells
  const size = cells.map((c) => c * side) as Vec3, min = [0, 1, 2].map((k) => (lo[k] + hi[k] - size[k]) / 2) as Vec3
  // Por cada fila de celdas, dónde la cruzan los triángulos y hacia qué lado: las vueltas que suman dicen qué está dentro
  const turns = new Int16Array(nx * ny * nz)
  for (let t = 0; t + 8 < P.length; t += 9) {
    const ay = P[t + 1], az = P[t + 2], by = P[t + 4], bz = P[t + 5], cy = P[t + 7], cz = P[t + 8]
    const area = (by - ay) * (cz - az) - (bz - az) * (cy - ay)
    if (!area) continue
    const y0 = Math.max(0, Math.ceil((Math.min(ay, by, cy) - min[1]) / side - 0.5)), y1 = Math.min(ny - 1, Math.floor((Math.max(ay, by, cy) - min[1]) / side - 0.5))
    const z0 = Math.max(0, Math.ceil((Math.min(az, bz, cz) - min[2]) / side - 0.5)), z1 = Math.min(nz - 1, Math.floor((Math.max(az, bz, cz) - min[2]) / side - 0.5))
    for (let z = z0; z <= z1; z++) for (let y = y0; y <= y1; y++) {
      // Un pelo fuera del centro de la celda, para no dar justo en una arista compartida
      const py = min[1] + (y + 0.5) * side + side * 1.37e-4, pz = min[2] + (z + 0.5) * side + side * 2.11e-4
      const u = ((py - ay) * (cz - az) - (pz - az) * (cy - ay)) / area, v = ((by - ay) * (pz - az) - (bz - az) * (py - ay)) / area
      if (u < 0 || v < 0 || u + v > 1) continue
      const x = Math.max(0, Math.ceil((P[t] + (P[t + 3] - P[t]) * u + (P[t + 6] - P[t]) * v - min[0]) / side - 0.5))
      if (x < nx) turns[x + nx * (y + ny * z)] += area > 0 ? 1 : -1
    }
  }
  const depth = new Float64Array(turns.length)
  let any = false
  for (let z = 0; z < nz; z++) for (let y = 0; y < ny; y++) {
    let w = 0
    for (let x = 0; x < nx; x++) {
      const i = x + nx * (y + ny * z)
      w += turns[i]
      if (w) {
        depth[i] = 1e9
        any = true
      }
    }
  }
  if (!any) return null
  // Distancia al exterior: exacta, un eje detrás de otro (Felzenszwalb y Huttenlocher)
  const line = new Float64Array(Math.max(nx, ny, nz))
  for (const [n, stride, a, sa, b, sb] of [[nx, 1, ny, nx, nz, nx * ny], [ny, nx, nx, 1, nz, nx * ny], [nz, nx * ny, nx, 1, ny, nx]])
    for (let i = 0; i < a; i++) for (let j = 0; j < b; j++) nearest(depth, i * sa + j * sb, stride, n, line)
  let top = 0
  for (const d of depth) if (d > top) top = d
  const out = new Uint8Array(depth.length), deep = Math.sqrt(top)
  for (let i = 0; i < out.length; i++) out[i] = Math.round((Math.sqrt(depth[i]) / deep) * 255)
  return { min, size, body: { cells, data: Buffer.from(out).toString("base64") } }
}

const at = new Int32Array(512), cut = new Float64Array(513)
/** Distancia al cuadrado al cero más cercano, a lo largo de una fila. */
function nearest(d: Float64Array, from: number, stride: number, n: number, line: Float64Array): void {
  let k = 0
  at[0] = 0
  cut[0] = -Infinity
  cut[1] = Infinity
  for (let q = 1; q < n; q++) {
    const f = d[from + q * stride]
    let s = 0
    for (;;) {
      const p = at[k]
      s = (f + q * q - (d[from + p * stride] + p * p)) / (2 * q - 2 * p)
      if (s > cut[k] || k === 0) break
      k--
    }
    if (s <= cut[k]) {
      at[k] = q
    } else {
      k++
      at[k] = q
      cut[k] = s
    }
    cut[k + 1] = Infinity
  }
  for (let q = 0, j = 0; q < n; q++) {
    while (cut[j + 1] < q) j++
    line[q] = (q - at[j]) * (q - at[j]) + d[from + at[j] * stride]
  }
  for (let q = 0; q < n; q++) d[from + q * stride] = line[q]
}
