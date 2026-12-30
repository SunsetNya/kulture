// Objetos cuyo aspecto es solo lo que llevan pintado en los vértices, sobre un color liso: su color final se sabe esquina a esquina, sin hornear ninguna imagen.

import { type Material, type Obj, type State, cornersOfSheet, evaluatedMesh } from "../core/doc.ts"
import { triangleCorners } from "../mesh/uv.ts"
import { hexToLinear } from "./color.ts"
import { objectTexture, slotMaterials } from "./prepare.ts"
import { SURF, SURF_SIZE, type VertexColor } from "./types.ts"

const tintOf = (m: Material, i: number): VertexColor | null => { const l = m.layers![i], c = l.set.color; return c && typeof c === "object" && !Array.isArray(c) && Object.keys(l.set).length === 1 && (l.mask === undefined || typeof l.mask === "number" || (typeof l.mask === "object" && Object.keys(l.mask).length === 1 && (l.mask as { mark?: string }).mark === `${c.vertex}.a`)) ? c : null }
/** ¿Se puede decir todo su color con colores en los vértices? Ninguna capa hace otra cosa. */
export const isTintedOnly = (state: State, o: Obj): boolean => !!o.sheets && !!o.mesh && slotMaterials(state, o).some((m) => m.layers?.length) && slotMaterials(state, o).every((m) => !m.pieces && !m.motion && (m.layers ?? []).every((_, i) => tintOf(m, i)))

/** El color final de cada esquina de cara (rojo, verde, azul y opacidad, en lineal) de un objeto así. */
export function tintedCorners(state: State, o: Obj): Float32Array {
  const mesh = evaluatedMesh(o), { FO, FM, FV } = mesh, out = new Float32Array(FV.length * 4), base = new Float64Array(3)
  slotMaterials(state, o).forEach((m, slot, all) => {
    const layers = (m.layers ?? []).flatMap((l, i) => { const c = tintOf(m, i)!, s = cornersOfSheet(o, c.vertex); return s?.wide === 4 ? [{ data: s.data, amount: (l.amount ?? 1) * (typeof l.mask === "number" ? l.mask : 1), masked: typeof l.mask === "object", blend: l.blend ?? "mix", alpha: c.alpha }] : [] })
    hexToLinear(m.color, base)
    for (let f = 0; f < mesh.nf; f++) {
      if (FM[f] !== slot && !(slot === 0 && FM[f] >= all.length)) continue
      for (let k = FO[f] * 4; k < FO[f + 1] * 4; k += 4) {
        out[k] = base[0]
        out[k + 1] = base[1]
        out[k + 2] = base[2]
        out[k + 3] = m.opacity
        for (const { data, amount, masked, blend, alpha } of layers) {
          const a = Math.min(1, amount * (masked ? data[k + 3] : 1))
          for (let c = 0; c < 3; c++) out[k + c] = blend === "multiply" ? out[k + c] * (1 + (data[k + c] - 1) * a) : blend === "add" ? out[k + c] + data[k + c] * a : out[k + c] + (data[k + c] - out[k + c]) * a
          if (alpha) out[k + 3] *= 1 + (data[k + 3] - 1) * a
        }
      }
    }
  })
  return out
}

/** El color de cada esquina de un objeto cualquiera, mirando su material en los vértices: lo que se pierde entre uno y otro, se pierde. null si es de un color liso. */
export function sampledCorners(state: State, o: Obj): Float32Array | null {
  const slots = slotMaterials(state, o)
  if (isTintedOnly(state, o)) return tintedCorners(state, o)
  if (!slots.some((m) => m.layers?.length || m.pieces)) return null
  const mesh = evaluatedMesh(o), t = objectTexture(state, o), { P, N, corner, triMaterial } = t.tri, surf = new Float64Array(SURF_SIZE), out = new Float32Array(mesh.FV.length * 4), at = triangleCorners(mesh, t.tri), seen = new Uint8Array(mesh.FV.length), p = [0, 0, 0], n = [0, 0, 0]
  for (let c = 0; c < corner.length; c++) {
    const k = at[c], u = corner[c] * 3
    if (seen[k]) continue
    seen[k] = 1
    for (let i = 0; i < 3; i++) (p[i] = P[u + i]), (n[i] = N[u + i])
    t.surface(triMaterial[(c / 3) | 0], p, n, (c / 3) | 0, 0, surf)
    out[k * 4] = surf[SURF.R]
    out[k * 4 + 1] = surf[SURF.G]
    out[k * 4 + 2] = surf[SURF.B]
    out[k * 4 + 3] = surf[SURF.OPACITY]
  }
  return out
}
