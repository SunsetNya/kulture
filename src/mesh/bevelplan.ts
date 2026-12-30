// Lo que se pide de un bisel, puesto en una malla: qué aristas y con qué ancho cada una. Lo usan mesh.bevel y el modificador bevel.

import { KultureError } from "../core/errors.ts"
import { type BevelOpts } from "./bevel.ts"
import type { PolyMesh } from "./mesh.ts"
import type { Profile } from "./profile.ts"
import { type EdgeSel, type FaceSel, selectEdges, selectFaces } from "./select.ts"
import { type Compiled, compileWhere } from "./where.ts"

export type BevelAsk = {
  readonly width?: number
  /** El radio del redondeo: lo que retrocede cada cara depende entonces de su ángulo. */
  readonly radius?: number
  /** Aristas con otra anchura: un número, o una fórmula con el punto (x, y, z). */
  readonly widths?: readonly { readonly edges: EdgeSel; readonly width: number | string }[]
  readonly profile?: Profile
  readonly from?: FaceSel
  readonly corner?: BevelOpts["corner"]
  readonly turn?: BevelOpts["turn"]
}

const HELP = "Con x y z (metros del objeto) y angle (grados entre las dos caras): \"0.01 + 0.02 * z\". sin cos min max clamp lerp smoothstep…"
const bad = (path: string, message: string, more: Record<string, unknown> = {}): never => { throw new KultureError("bad_params", message, { path, ...more }) }

/** Comprueba lo escrito, sin mirar ninguna malla. */
export function checkBevel(p: BevelAsk): void {
  if (p.width === undefined && p.radius === undefined && !p.widths?.length) bad("width", "Di cuánto: `width` (lo que retrocede cada cara), `radius` (el radio del redondeo) o `widths` (uno por grupo de aristas).", { example: { width: 0.01, segments: 3 } })
  if (p.width !== undefined && p.radius !== undefined) bad("radius", "O `width` o `radius`, no los dos.")
  if (p.widths !== undefined && (!Array.isArray(p.widths) || !p.widths.every((x) => x && typeof x === "object" && "edges" in x && Object.keys(x).every((k) => k === "edges" || k === "width") && (typeof x.width === "string" || (typeof x.width === "number" && x.width > 0)))))
    bad("widths", "`widths` es una lista de { edges, width }: qué aristas, y su ancho (un número o una fórmula).", { received: p.widths, example: { widths: [{ edges: { boundaryOf: "top" }, width: 0.02 }, { edges: { where: "d.z > 0.9" }, width: "0.005 + 0.02 * z" }] } })
}

/** Las aristas que se biselan y con qué ancho. `keys`: las de `edges`, o null si no se dice cuáles y son solo las de `widths`. */
export function bevelPlan(m: PolyMesh, keys: Iterable<number> | null, p: BevelAsk): { keys: Set<number>; opts: Pick<BevelOpts, "width" | "widthAt" | "profile" | "first" | "corner" | "turn"> } {
  checkBevel(p)
  const all = new Set(keys ?? []), N = m.faceNormals(), edges = m.edges(), own = new Map<number, number | Compiled>()
  for (const { edges: sel, width } of p.widths ?? []) {
    const w = typeof width === "string" ? compileWhere(width, { args: ["x", "y", "z", "angle"], help: HELP, example: { width: "0.01 + 0.02 * z" }, name: "width" }) : width, list = selectEdges(m, sel)
    if (!list.size) throw new KultureError("empty_selection", "Un grupo de `widths` no casa con ninguna arista.", { path: "widths", received: sel })
    for (const k of list) { own.set(k, w); all.add(k) }
  }
  const turn = (key: number): number => { const f = edges.get(key); return f?.length === 2 ? Math.acos(Math.min(1, Math.max(-1, N[f[0] * 3] * N[f[1] * 3] + N[f[0] * 3 + 1] * N[f[1] * 3 + 1] + N[f[0] * 3 + 2] * N[f[1] * 3 + 2]))) : 0 }
  const widthAt = (key: number, v: number): number => {
    const w = own.get(key)
    if (w === undefined) return p.radius !== undefined ? p.radius * Math.tan(Math.min(turn(key), 2.9) / 2) : p.width!
    if (typeof w === "number") return w
    const r = w(m.P[v * 3], m.P[v * 3 + 1], m.P[v * 3 + 2], (turn(key) * 180) / Math.PI)
    if (typeof r !== "number" || !Number.isFinite(r)) bad("widths", `La fórmula del ancho no da un número en [${[0, 1, 2].map((k) => Math.round(m.P[v * 3 + k] * 1e4) / 1e4).join(", ")}].`, { received: String(r) })
    return Math.max(0, r as number)
  }
  const varies = own.size > 0 || p.radius !== undefined
  // La medida de la que las demás son una parte: la mayor
  let width = p.width ?? 0
  if (varies) { width = 0; for (const k of all) for (const v of m.edgeFromKey(k)) width = Math.max(width, widthAt(k, v)) }
  if (!(width > 0)) bad("widths", "Con esos anchos no hay nada que biselar: son todos cero.")
  return { keys: all, opts: { width, ...(varies ? { widthAt } : {}), ...(p.profile !== undefined ? { profile: p.profile } : {}), ...(p.from !== undefined ? { first: selectFaces(m, p.from) } : {}), corner: p.corner, turn: p.turn } }
}
