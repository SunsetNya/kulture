// Preparar muchas fotos a la vez, entre los hilos del corro: un modelo con sesenta imágenes se abre en lo que antes costaban quince. Cada foto sale igual que
// si se leyera sola; la que no se pueda leer se deja, y quien la pida se encontrará con su error.

import { imageSize, readImage } from "../io/image.ts"
import { type PackInput, type PhotoData, packPhoto, photoLayout } from "./photo.ts"

/** Una foto por hacer: de qué archivo (su número) sale cada mapa. */
export type Job = { readonly from: { readonly [role: string]: number }; readonly flags: Pick<PackInput, "gloss" | "normalDown" | "bump" | "solid"> }
export type Batch = {
  readonly jobs: readonly Job[]
  /** Los archivos tal cual, en memoria que ven los hilos. */
  readonly files: readonly Uint8Array[]
  /** Dónde va cada una. */
  readonly out: readonly Uint32Array[]
  /** Por cada una, FACTS números: si ha salido, y lo que se sabe de ella. */
  readonly facts: Float64Array
  readonly max: number
}
const FACTS = 16
const ROLES = ["color", "arm", "normal", "height", "roughness", "metallic", "opacity", "ao"] as const

/** Hace las fotos de la `from` a la `to`. */
export function packMany({ jobs, files, out, facts, max }: Batch, from: number, to: number): void {
  for (let i = from; i < to; i++) {
    const { from: roles, flags } = jobs[i], read = new Map<number, ReturnType<typeof readImage>>(), input: PackInput = { ...flags }, o = i * FACTS
    try {
      for (const [role, n] of Object.entries(roles)) {
        let p = read.get(n)
        if (!p) read.set(n, (p = readImage(files[n])))
        ;(input as Record<string, unknown>)[role] = p
      }
      const d = packPhoto("", input, max, out[i])
      // En otro sitio es que no cabía: que se haga aparte
      if (d.words.buffer !== out[i].buffer) continue
      facts.set([0, d.width, d.height, d.levels, d.stride, d.has, d.slope, d.tiles ? 1 : 0, ...d.mean], o)
      facts[o] = 1
    } catch {
      facts[o] = 0
    }
  }
}

/** Qué hace falta para hacer estas fotos a la vez, o null si de alguna no se sabe lo que mide. */
export function batchOf(jobs: readonly Job[], files: readonly Uint8Array[], max: number): Batch {
  const sizes = files.map(imageSize), out = jobs.map(({ from, flags }) => {
    const main = ROLES.map((r) => from[r]).find((n) => n !== undefined), size = main === undefined ? null : sizes[main]
    if (!size) return new Uint32Array(new SharedArrayBuffer(4))
    const { total } = photoLayout(size[0], size[1], max), stride = 1 + (["roughness", "metallic", "height", "arm"].some((r) => from[r] !== undefined) ? 1 : 0) + (from.normal !== undefined || from.height !== undefined || flags.bump ? 1 : 0)
    return new Uint32Array(new SharedArrayBuffer(total * stride * 4))
  })
  return { jobs, files, out, facts: new Float64Array(new SharedArrayBuffer(jobs.length * FACTS * 8)), max }
}
/** La foto número `i`, ya hecha. null si no ha salido. */
export function packed({ out, facts, max }: Batch, i: number, key: string): PhotoData | null {
  const f = facts.subarray(i * FACTS, (i + 1) * FACTS)
  if (f[0] !== 1) return null
  const [, width, height, levels, stride, has, slope, tiles] = f, { at, total } = photoLayout(width, height, max)
  return { key, width, height, levels, stride, has, slope, at, words: out[i].subarray(0, total * stride), mean: Float64Array.from(f.subarray(8, 15)), tiles: tiles === 1 }
}
