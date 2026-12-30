// Lo que se pide al dar grosor, puesto en una malla: cuántos metros en cada vértice. Lo usan mesh.solidify y el modificador solidify.

import { KultureError } from "../core/errors.ts"
import { vertexNormals } from "./edit.ts"
import type { PolyMesh } from "./mesh.ts"
import { type FaceSel, selectFaces } from "./select.ts"
import type { Thick } from "./thick.ts"
import { compileWhere } from "./where.ts"

export type ThickAsk = {
  readonly thickness: number
  readonly side?: "in" | "both" | "out"
  /** Por cuánto se multiplica en cada punto (una fórmula), o unas zonas con el suyo. */
  readonly vary?: string | readonly { readonly faces: FaceSel; readonly thickness: number }[]
  readonly rim?: boolean
  readonly clamp?: boolean
}
const HELP = "Con x y z (metros del objeto), u v w (de 0 a 1 en su caja) y nx ny nz (hacia dónde mira): \"0.3 + 0.7 * w\"."
/** Comprueba lo escrito, sin mirar ninguna malla. */
export function checkVary(v: unknown): void {
  if (v === undefined || typeof v === "string") return
  if (!Array.isArray(v) || !v.length || !v.every((x) => x && typeof x === "object" && "faces" in x && typeof x.thickness === "number" && x.thickness > 0 && Object.keys(x).length === 2)) throw new KultureError("bad_params", "`vary` es una fórmula o una lista de zonas, { faces, thickness }.", { path: "vary", received: v, hint: HELP, example: { vary: "0.3 + 0.7 * w" } })
}

export function thickOf(m: PolyMesh, p: ThickAsk): Thick {
  checkVary(p.vary)
  const { P } = m, out = p.side === "out" ? 1 : p.side === "both" ? 0.5 : 0, base = { out, rim: p.rim ?? true, clamp: p.clamp ?? true }
  if (p.vary === undefined) return { ...base, thickness: () => p.thickness }
  if (typeof p.vary === "string") {
    const f = compileWhere(p.vary, { args: ["x", "y", "z", "u", "v", "w", "nx", "ny", "nz"], help: HELP, example: { vary: "0.3 + 0.7 * w" }, name: "vary" }), { min, max } = m.bbox(), size = [0, 1, 2].map((k) => max[k] - min[k] || 1), N = /\bn[xyz]\b/.test(p.vary) ? vertexNormals(m) : null
    return { ...base, thickness: (v) => {
      const x = P[v * 3], y = P[v * 3 + 1], z = P[v * 3 + 2], k = f(x, y, z, (x - min[0]) / size[0], (y - min[1]) / size[1], (z - min[2]) / size[2], N?.[v * 3] ?? 0, N?.[v * 3 + 1] ?? 0, N?.[v * 3 + 2] ?? 0)
      if (typeof k !== "number" || !Number.isFinite(k)) throw new KultureError("bad_params", `La fórmula de \`vary\` no da un número en [${[x, y, z].map((q) => Math.round(q * 1e4) / 1e4).join(", ")}].`, { path: "vary", received: String(k), hint: HELP })
      // Nunca del todo sin grosor: las dos caras serían la misma
      return p.thickness * Math.max(1e-3, k)
    } }
  }
  const own = new Float64Array(m.nv).fill(p.thickness)
  for (const { faces, thickness } of p.vary) {
    const mask = selectFaces(m, faces)
    if (!mask.includes(1)) throw new KultureError("empty_selection", "Una zona de `vary` no casa con ninguna cara.", { path: "vary", received: faces })
    for (let f = 0; f < m.nf; f++) if (mask[f]) for (let k = m.FO[f]; k < m.FO[f + 1]; k++) own[m.FV[k]] = thickness
  }
  return { ...base, thickness: (v) => own[v] }
}
