// Lo que flota en la escena, a OpenVDB: la densidad es lo que se come cada metro, como la entienden Blender y Houdini; el calor, de 0 a 1 en una llama corriente.

import type { State } from "../core/doc.ts"
import { getObject, isShown, worldMatrix } from "../core/doc.ts"
import { KultureError } from "../core/errors.ts"
import { writeSafe } from "./safe.ts"
import { type Vec3, m4 } from "../math/vec.ts"
import { type Baked, bakeVolume } from "../volume/recipe.ts"
import type { VolumeDef } from "../core/scene.ts"
import { writeVDB } from "./vdb.ts"

function gridsOf(state: State, id: string, v: VolumeDef): Buffer {
  const b: Baked = bakeVolume(v), [nx, ny, nz] = b.cells, part = b.part ?? { lo: [0, 0, 0] as Vec3, size: [1, 1, 1] as Vec3 }, cell = [nx, ny, nz].map((n, c) => (part.size[c] * v.size[c]) / Math.max(1, n)), from = part.lo.map((l, c) => l * v.size[c] - (c < 2 ? v.size[c] / 2 : 0) + cell[c] / 2) as Vec3, matrix = m4.mul(m4.mul(worldMatrix(state, getObject(state, id)), m4.translation(from)), m4.scaling(cell as unknown as Vec3))
  // Aquí x va más deprisa; en el archivo, z
  const turned = (f: (i: number) => number): Float32Array => { const out = new Float32Array(nx * ny * nz); for (let x = 0, k = 0; x < nx; x++) for (let y = 0; y < ny; y++) for (let z = 0; z < nz; z++, k++) out[k] = f(x + nx * (y + ny * z)); return out }, grid = (name: string, data: Float32Array) => ({ name, kind: "fog volume", background: 0, lo: [0, 0, 0] as Vec3, n: b.cells, data, matrix })
  return writeVDB([grid("density", turned((i) => b.sigma * (b.grid[i] / 255) ** 2)), ...(b.heat ? [grid("temperature", turned((i) => b.heat![i] / 100))] : [])])
}

export function exportVDB(state: State, file: string, ids: readonly string[] | undefined): { file: string; files?: number; objects: string[]; bytes: number; fps?: number } {
  const list = [...state.objects.values()].filter((o) => o.volume && (ids ? ids.includes(o.id) : isShown(state, o)))
  if (!list.length) throw new KultureError("no_effect", "No hay humo, nubes ni fuego que exportar.", { path: "objects", hint: "volume.create, volume.simulate o volume.load." })
  const base = file.replace(/\.vdb$/i, "")
  let bytes = 0, files = 0, fps: number | undefined
  for (const o of list) {
    const v = o.volume!, own = list.length > 1 ? `${base}-${o.id}` : base, write = (name: string, b: Buffer): void => { writeSafe(name, b); bytes += b.length; files++ }
    // Una película, un archivo por fotograma
    if (v.film && v.film.frames.length > 1) { fps = v.film.fps; const wide = Math.max(4, String(v.film.frames.length).length); v.film.frames.forEach((_, i) => write(`${own}_${String(i + 1).padStart(wide, "0")}.vdb`, gridsOf(state, o.id, { ...v, now: v.film!.start + i / v.film!.fps }))) } else write(`${own}.vdb`, gridsOf(state, o.id, v))
  }
  return { file, ...(files > 1 ? { files } : {}), objects: list.map((o) => o.id), bytes, ...(fps ? { fps } : {}) }
}
