// Una simulación en pequeño, para el visor: todos sus fotogramas con la misma rejilla, unas pocas celdas y sin comprimir.

import type { VolumeDef } from "../core/scene.ts"
import type { Vec3 } from "../math/vec.ts"
import { frameOf } from "./film.ts"
import { STOPS, bakeGas, rampOf } from "./glow.ts"

/** Celdas en su lado mayor, y lo que pesa todo como mucho. */
const SIDE = 64, MOST = 24e6
/** `skip`: de cada cuántos fotogramas va uno. Los datos: humo (en raíz) y calor de cada celda, un fotograma detrás de otro. */
export function smallFilm(v: VolumeDef): { head: { cells: Vec3; sigma: number; film: { frames: number; skip: number; best: number }; ramp?: number[][] }; data: Buffer } {
  const film = v.film!, by = Math.max(1, Math.ceil(Math.max(...film.cells) / SIDE)), cells = film.cells.map((c) => Math.ceil(c / by)) as Vec3, [nx, ny, nz] = cells, one = nx * ny * nz * 2, skip = Math.max(1, Math.ceil((film.frames.length * one) / MOST)), frames = Math.ceil(film.frames.length / skip), data = Buffer.alloc(frames * one), part = 1 / by ** 3
  const smoke = new Float32Array(nx * ny * nz), heat = new Float32Array(nx * ny * nz)
  for (let f = 0; f < frames; f++) {
    const g = frameOf(film, f * skip)
    if (!g.smoke.length) continue
    smoke.fill(0)
    heat.fill(0)
    for (let z = 0, i = 0; z < g.n[2]; z++) for (let y = 0; y < g.n[1]; y++) {
      const row = nx * (Math.floor((g.lo[1] + y) / by) + ny * Math.floor((g.lo[2] + z) / by))
      for (let x = 0; x < g.n[0]; x++, i++) { const s = g.smoke[i], o = row + Math.floor((g.lo[0] + x) / by); if (s) smoke[o] += s * s; if (g.heat) heat[o] += g.heat[i] }
    }
    for (let i = 0, o = f * one; i < smoke.length; i++, o += 2) { data[o] = Math.round(Math.sqrt(smoke[i] * part)); data[o + 1] = Math.round(heat[i] * part) }
  }
  const ramp = v.glow && v.glow.strength > 0 ? rampOf(v) : null
  return { head: { cells, sigma: bakeGas({ ...v, now: undefined }, film).sigma, film: { frames, skip, best: Math.floor(film.best / skip) }, ...(ramp ? { ramp: Array.from({ length: STOPS }, (_, i) => [...ramp.subarray(i * 3, i * 3 + 3)].map((x) => Math.round(x * 1e4) / 1e4)) } : {}) }, data }
}
