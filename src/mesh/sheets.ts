// Lo que una malla lleva pintado en sus vértices o en sus esquinas, con nombre: juegos de color (rojo, verde, azul y opacidad, en lineal) y juegos de UV de más
// (la v, hacia arriba). El juego de UV de siempre va aparte (uv.ts). Si dos caras se ven del mismo color en un vértice se guarda uno; si no, uno por esquina.

import { derived } from "../core/attic.ts"
import { list } from "../core/shared.ts"
import type { PolyMesh } from "./mesh.ts"
import { transferUV } from "./uv.ts"

/** Una hoja: cuántos números por punto (4, color; 2, UV) y si van por vértice o por esquina de cara, en el orden de `FV`. */
export type Sheet = { readonly data: Float32Array; readonly wide: 2 | 4; readonly by: "vertex" | "corner" }
/** Las de una malla. Valen mientras sus caras sean las de `mesh`. */
export type Sheets = { readonly mesh: PolyMesh; readonly of: Readonly<Record<string, Sheet>> }

const spread = derived<Float32Array, { FV: Int32Array; out: Float32Array }>()
/** Una hoja, esquina a esquina. */
export function byCorner({ data, wide, by }: Sheet, FV: Int32Array): Float32Array {
  if (by === "corner") return data
  const known = spread.get(data)
  if (known?.FV === FV) return known.out
  const out = new Float32Array(FV.length * wide)
  for (let k = 0, o = 0; k < FV.length; k++) for (let i = 0, s = FV[k] * wide; i < wide; i++) out[o++] = data[s + i]
  spread.set(data, { FV, out })
  return out
}
/** De una por esquina, una por vértice si en ninguno hay dos distintas; si no, la misma. */
export function slim(data: Float32Array, wide: 2 | 4, { FV, nv }: Pick<PolyMesh, "FV" | "nv">): Sheet {
  const out = list(Float32Array, nv * wide), seen = new Uint8Array(nv)
  for (let k = 0; k < FV.length; k++) {
    const v = FV[k], s = k * wide, o = v * wide
    if (!seen[v]) {
      seen[v] = 1
      for (let i = 0; i < wide; i++) out[o + i] = data[s + i]
    } else for (let i = 0; i < wide; i++) if (Math.abs(out[o + i] - data[s + i]) > 1e-6) return { data, wide, by: "corner" }
  }
  return { data: out, wide, by: "vertex" }
}
/** La hoja de una malla, puesta en otra que ocupa (más o menos) la misma superficie. */
export function carrySheet(from: PolyMesh, sheet: Sheet, to: PolyMesh): Sheet {
  if (from.FV === to.FV) return sheet
  return slim(transferUV(from, byCorner(sheet, from.FV), to, sheet.wide), sheet.wide, to)
}
export function carrySheets({ mesh, of }: Sheets, to: PolyMesh): Sheets {
  return { mesh: to, of: Object.fromEntries(Object.entries(of).map(([k, s]) => [k, carrySheet(mesh, s, to)])) }
}
/** Las que son de color, o las que son de UV. */
export const colorNames = (s: Sheets | undefined): string[] => (s ? Object.keys(s.of).filter((k) => s.of[k].wide === 4) : [])
export const uvNames = (s: Sheets | undefined): string[] => (s ? Object.keys(s.of).filter((k) => s.of[k].wide === 2) : [])
/** Junta las hojas de varias mallas en las de la que las lleva a todas, una detrás de otra. Donde una no tiene la de otra: blanco, o el origen de las UV. */
export function joinSheets(parts: readonly { mesh: PolyMesh; sheets: Sheets | undefined }[], mesh: PolyMesh): Sheets | undefined {
  const kinds = new Map<string, 2 | 4>()
  for (const { sheets } of parts) for (const [k, s] of Object.entries(sheets?.of ?? {})) if (!kinds.has(k)) kinds.set(k, s.wide)
  if (!kinds.size) return undefined
  const of: Record<string, Sheet> = {}
  for (const [k, wide] of kinds) {
    const data = new Float32Array(mesh.FV.length * wide).fill(wide === 4 ? 1 : 0)
    let at = 0
    for (const { mesh: m, sheets } of parts) {
      const s = sheets?.of[k]
      if (s && s.wide === wide) data.set(byCorner(s, m.FV), at)
      at += m.FV.length * wide
    }
    of[k] = slim(data, wide, mesh)
  }
  return { mesh, of }
}
