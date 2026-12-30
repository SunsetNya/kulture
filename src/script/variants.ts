// Probar varias versiones de lo mismo sin tocar la escena: cada una se hace sobre una copia, se miran juntas con el mismo
// encuadre y se comparan con la misma pregunta. Los estados no se copian de verdad (son inmutables), así que cuesta lo que
// cueste cada versión y nada más.

import { type Obj, type State, Document, isShown, worldBox } from "../core/doc.ts"
import { KultureError, suggest } from "../core/errors.ts"
import { idRanges } from "../core/families.ts"
import { type Tx, execute, type Done } from "../core/ops.ts"
import type { Guard } from "../core/team.ts"
import { type Box, boxSize, boxUnion, boxValid, emptyBox, rv } from "../math/vec.ts"
import { lazily } from "../core/lazy.ts"

const askLater = lazily(import.meta.url)<typeof import("../query/ask.ts")>("../query/ask.ts")
const report = lazily(import.meta.url)<typeof import("../ref/report.ts")>("../ref/report.ts")
const host = lazily(import.meta.url)<typeof import("./host.ts")>("./host.ts")

type Body = (tx: Tx, run: (raw: Record<string, unknown>, exact?: Set<string>) => Done) => Record<string, unknown>
export type Variant = { name: string; script?: unknown; args?: Record<string, unknown>; ops: Record<string, unknown>[] }
export type Tried = { variant: Variant; state: State | null; answer: Record<string, unknown>; score?: number | undefined; changed: string[]; box: Box }

export const MOST_VARIANTS = 12
const EXAMPLE = { script: 'mesh.cylinder("pata", { radius: args.r, height: 0.7 })', variants: [{ name: "fina", args: { r: 0.015 } }, { name: "gruesa", args: { r: 0.03 } }], ask: { what: "compare" } }
const bad = (message: string, path: string, hint?: string) => new KultureError("bad_params", message, { path, example: EXAMPLE, ...(hint ? { hint } : {}) })

/** Las variantes que se piden: lo común (un guion o unas operaciones) con lo que cambia en cada una. */
export function readVariants(req: Record<string, any>): Variant[] {
  const list = req.variants
  if (!Array.isArray(list) || list.length < 2) throw bad("`variants` es una lista de dos versiones o más.", "variants", "Cada una lleva `args` (los datos del guion común), `ops` (operaciones que se añaden) o su propio `script`.")
  if (list.length > MOST_VARIANTS) throw bad(`Son ${list.length} variantes (máximo ${MOST_VARIANTS}).`, "variants", "Prueba primero pocas y muy distintas, y afina alrededor de la mejor.")
  const out = list.map((v, i): Variant => {
    const path = `variants[${i}]`, keys = ["name", "args", "ops", "script"]
    if (!v || typeof v !== "object" || Array.isArray(v)) throw bad("Cada variante es un objeto.", path)
    for (const k of Object.keys(v)) if (!keys.includes(k)) throw bad(`Parámetro desconocido "${k}" en una variante.`, `${path}.${k}`, `Una variante lleva ${keys.join(", ")}.${suggest(k, keys)}`)
    if (v.args === undefined && v.ops === undefined && v.script === undefined) throw bad("Esta variante no cambia nada.", path, "Le falta `args`, `ops` o `script`.")
    if (v.ops !== undefined && !Array.isArray(v.ops)) throw bad("`ops` es una lista de operaciones.", `${path}.ops`)
    const script = v.script ?? req.script
    if (v.args !== undefined && script === undefined) throw bad("`args` son los datos de un guion, y no hay guion.", `${path}.args`, "Pon el guion común en `script`, o usa `ops` en la variante.")
    const name = v.name === undefined ? (i < 26 ? String.fromCharCode(65 + i) : String(i + 1)) : String(v.name)
    return { name, ops: [...(v.script === undefined ? req.ops ?? [] : []), ...(v.ops ?? [])], ...(script === undefined ? {} : { script, args: { ...req.args, ...v.args } }) }
  })
  const twice = out.find((v, i) => out.findIndex((x) => x.name === v.name) !== i)
  if (twice) throw bad(`Hay dos variantes que se llaman "${twice.name}".`, "variants")
  return out
}

/** Lo que hace una variante, como un solo lote: su guion y detrás sus operaciones. */
export const variantBody = (doc: Document, v: Variant): Body => (tx, run) => {
  const extra = v.script === undefined ? {} : host().scriptBody(doc, v.script, { args: v.args })(tx, run)
  for (const op of v.ops) run(op)
  return extra
}

/** Lo que contesta la pregunta, en corto: con varias versiones delante, lo que importa es en qué se distinguen. */
function judged(doc: Document, q: Record<string, any>): { says: unknown; score?: number } {
  const { state } = doc, r = askLater().ask(doc, q, (camera: Obj) => report().compareTo(state, camera, { quick: true }).info) as Record<string, any>
  if (q.what === "compare" && typeof r.score === "number") return { says: { score: r.score, missing: r.missing, extra: r.extra, ...(r.gapCm ? { gapCm: r.gapCm } : {}) }, score: r.score }
  if (q.what !== "critique") return { says: r }
  return { says: r.notes.map((n: any) => `${n.what} ${n.share} %`), score: -r.notes.reduce((s: number, n: any) => s + n.share, 0) }
}

/** Hace cada variante sobre una copia del documento y le pregunta lo mismo. */
export function tryVariants(doc: Document, list: Variant[], questions: Record<string, unknown>[], agent: string, guard?: Guard): Tried[] {
  const base = doc.state
  return list.map((variant) => {
    const trial = new Document(doc.name)
    trial.state = base
    const r = execute(trial, { agent, guard }, () => {}, variantBody(trial, variant)) as Record<string, any>
    if (!r.ok) return { variant, state: null, answer: { error: { message: r.error.message, ...(r.error.hint ? { hint: r.error.hint } : {}) } }, changed: [], box: emptyBox() }
    const { state } = trial, changed = [...state.objects.values()].filter((o) => base.objects.get(o.id) !== o).map((o) => o.id)
    let box = emptyBox()
    for (const id of changed) { const o = state.objects.get(id)!; if (o.kind === "mesh" && isShown(state, o)) box = boxUnion(box, worldBox(state, o)) }
    const answer: Record<string, unknown> = { ...(boxValid(box) ? { size: rv(boxSize(box)) } : {}), ...(r.value !== undefined ? { value: r.value } : {}), ...(r.warnings ? { warnings: r.warnings } : {}) }
    let score: number | undefined
    for (const q of questions) {
      const what = String(q.what)
      try {
        const j = judged(trial, q)
        answer[what] = j.says
        score ??= j.score
      } catch (e) {
        if (!(e instanceof KultureError)) throw e
        answer[what] = { error: e.message }
      }
    }
    return { variant, state, answer, score, changed, box }
  })
}

/** Lo que cambia entre todas, para encuadrarlo. */
export const changedIn = (tried: Tried[]): string[] => idRanges(new Set(tried.flatMap((t) => t.changed)))
/** La mejor, si la pregunta da con qué ordenarlas. */
export const bestOf = (tried: Tried[]): Tried | undefined => tried.filter((t) => t.score !== undefined).sort((a, b) => b.score! - a.score!)[0]
