// Lo que rodea a una caída con más miga que soltar cosas: las articulaciones que las unen (bisagras, rótulas, soldaduras, cuerdas) y lo que
// se mueve por su cuenta mientras tanto y las empuja, también un personaje, hueso a hueso.

import { type Box, type Mat4, type Vec3, DEG, boxUnion, boxValid, emptyBox, m4, v3 } from "../math/vec.ts"
import { SIDE_NAMES, anchorPoint } from "../core/anchor.ts"
import { type Obj, type State, descendants, evaluatedMesh, isShown, restMesh, worldBox, worldMatrix } from "../core/doc.ts"
import { KultureError, suggest } from "../core/errors.ts"
import { S } from "../core/schema.ts"
import { stateAtTime } from "../core/time.ts"
import { type PolyMesh, MeshBuilder } from "../mesh/mesh.ts"
import type { JointInit, JointKind } from "../physics/joints.ts"
import type { Shape } from "../physics/shape.ts"
import type { Drive, World } from "../physics/world.ts"
import { type Quat, qfromAxes, qslerp } from "../rig/rig.ts"
import { lazily } from "../core/lazy.ts"

const shapeLater = lazily(import.meta.url)<typeof import("../physics/shape.ts")>("../physics/shape.ts")

export const jointParams = {
  joints: S.arr(S.any("Una unión, o \"chain\"."), 'Lo que las une: { between: ["puerta", "marco"], type: "hinge", at: "left", axis: "z", limits: [0, 110] }. type: hinge (bisagra), ball (rótula, eslabones), weld (pegadas) o rope (cuerda, con `to` y `length`). El segundo de `between` puede ser null: un punto fijo del mundo. at: un lado del primero o un punto; sin decirlo, donde se tocan. breaks: se rompe al tirar con esa fuerza, en veces lo que pesa el menor. "chain" une cada una con la siguiente.', { optional: true }),
}
const KINDS: readonly JointKind[] = ["hinge", "ball", "weld", "rope"], KNOWN = ["between", "type", "at", "to", "axis", "limits", "length", "breaks", "damping"]

// ------------------------------------------------------------------ lo que se mueve por su cuenta

/** Cada cuánto se mira por dónde va, en segundos. En medio, seguido. */
const LOOK = 1 / 60
/** Una pieza rígida que se mueve sola: de quién es, su forma (en el mundo, al empezar), y qué la lleva de ahí a donde esté en cada segundo. */
export type Goer = { readonly id: string; readonly bone?: string; readonly shape: Shape; readonly path: Drive; /** Hasta cuándo se mueve. */ readonly until: number }

/** Lo de la escena que se mueve entre `start` y `start + seconds`, sin contar `skip`. `reach`: por donde puede haber algo que empujar. */
export function goers(state: State, skip: ReadonlySet<string>, start: number, seconds: number, reach: Box): Goer[] {
  const frames = new Map<number, State>(), count = Math.ceil(seconds / LOOK), at = (k: number): State => { let s = frames.get(k); if (!s) frames.set(k, (s = stateAtTime(state, start + k * LOOK))); return s }, first = at(0), out: Goer[] = []
  // Mirar unos pocos instantes basta para saber quién se mueve: el objeto que cambia es otro objeto
  const probes = Array.from({ length: 25 }, (_, i) => at(Math.round((i * count) / 24)))
  for (const o of first.objects.values()) {
    if (o.kind !== "mesh" || !o.mesh?.nf || skip.has(o.id) || o.tags.includes("strands") || !probes.some((s) => isShown(s, s.objects.get(o.id)!))) continue
    const W = worldMatrix(first, o), still = probes.every((s) => { const x = s.objects.get(o.id)!; return same(worldMatrix(s, x), W) && x.skin?.mats === o.skin?.mats && isShown(s, x) === isShown(first, o) })
    if (still) continue
    let near = emptyBox()
    for (const s of probes) near = boxUnion(near, worldBox(s, s.objects.get(o.id)!))
    if (!boxValid(near) || [0, 1, 2].some((k) => near.min[k] > reach.max[k] || near.max[k] < reach.min[k])) continue
    const parts: { bone?: string; index: number; mesh: PolyMesh }[] = probes.some((s) => s.objects.get(o.id)!.skin?.mats) ? limbs(first, o) : [{ index: -1, mesh: evaluatedMesh(o) }]
    for (const { bone, index, mesh } of parts) {
      const place = (s: State): Mat4 => { const x = s.objects.get(o.id)!, w = worldMatrix(s, x); return index < 0 ? w : m4.mul(w, inner(x, index)) }, M0 = place(first), back = m4.invert(M0), shape = shapeLater().shapeOf([{ mesh, world: M0 }])
      if (!shape) continue
      const known = new Map<number, { at: Vec3; q: Quat } | null>()
      const spot = (k: number): { at: Vec3; q: Quat } | null => {
        let p = known.get(k)
        if (p === undefined) { const s = at(k), R = m4.mul(place(s), back); known.set(k, (p = isShown(s, s.objects.get(o.id)!) ? { at: m4.point(R, shape.center), q: qfromAxes(v3.norm([R[0], R[1], R[2]]), v3.norm([R[4], R[5], R[6]]), v3.norm([R[8], R[9], R[10]])) } : null)) }
        return p
      }
      let last = count
      const end = spot(count)
      while (last > 0 && close(spot(last - 1), end)) last--
      out.push({ id: o.id, ...(bone === undefined ? {} : { bone }), shape, until: last * LOOK, path: (time) => { const x = Math.min(count, Math.max(0, time / LOOK)), k = Math.min(count - 1, Math.floor(x)), a = spot(k), b = spot(k + 1), u = x - k; return !a || !b ? (u < 0.5 ? a : b) : { at: v3.lerp(a.at, b.at, u), q: qslerp(a.q, b.q, u) } } })
    }
  }
  return out
}
const same = (a: Mat4, b: Mat4): boolean => a.every((v, i) => Math.abs(v - b[i]) < 1e-5)
const close = (a: { at: Vec3; q: Quat } | null, b: { at: Vec3; q: Quat } | null): boolean => (!a || !b ? a === b : v3.dist(a.at, b.at) < 1e-5 && Math.abs(a.q[0] * b.q[0] + a.q[1] * b.q[1] + a.q[2] * b.q[2] + a.q[3] * b.q[3]) > 1 - 1e-9)
/** Lo que un hueso le hace a la malla en reposo, en los ejes de la malla. */
function inner(o: Obj, bone: number): Mat4 { const { mats, bind } = o.skin!, B = bind as unknown as Mat4, M = mats ? (Array.from(mats.subarray(bone * 16, bone * 16 + 16)) as unknown as Mat4) : m4.identity(); return m4.mul(m4.invert(B), m4.mul(M, B)) }
/** Un cuerpo con esqueleto, en trozos: las caras que lleva cada hueso. */
function limbs(state: State, o: Obj): { bone: string; index: number; mesh: PolyMesh }[] {
  const sk = o.skin!, m = restMesh(o), names = state.objects.get(sk.rig)?.rig?.bones ?? [], own = new Int32Array(m.nv), made = new Map<number, MeshBuilder>()
  for (let v = 0; v < m.nv; v++) { let best = 0; for (let k = 1; k < 4; k++) if (sk.w[v * 4 + k] > sk.w[v * 4 + best]) best = k; own[v] = sk.idx[v * 4 + best] }
  for (let f = 0; f < m.nf; f++) { const list = m.face(f), b = own[list[0]]; let to = made.get(b); if (!to) { made.set(b, (to = new MeshBuilder())); to.appendVertices(m) } to.face(list) }
  return [...made].filter(([b, x]) => x.nf >= 6 && names[b]).map(([index, x]) => ({ bone: names[index].name, index, mesh: x.build() }))
}

// ------------------------------------------------------------------ uniones

type Piece = { readonly root: Obj; readonly body: number }
/** Monta las uniones que se piden. Devuelve cómo se llama cada una, para contar cuáles se han roto. */
export function link(w: World, state: State, asked: readonly unknown[] | undefined, pieces: readonly Piece[], names: readonly string[], bones: ReadonlyMap<number, string>): string[] {
  const out: string[] = [], list = (asked ?? []).flatMap((j, i): [Record<string, any>, string][] => {
    if (j === "chain") { if (pieces.length < 2) throw new KultureError("bad_params", '"chain" une varias piezas: en `target` solo hay una.', { path: `joints[${i}]` }); return pieces.slice(1).map((p, k) => [{ between: [p.root.id, pieces[k].root.id], type: "ball" }, `joints[${i}]`]) }
    if (typeof j !== "object" || j === null || Array.isArray(j)) throw new KultureError("bad_params", 'Una unión es { between: [a, b], type } o "chain".', { path: `joints[${i}]`, received: j, example: { between: ["puerta", "marco"], type: "hinge", at: "left", axis: "z" } })
    return [[j as Record<string, any>, `joints[${i}]`]]
  })
  for (const [j, path] of list) {
    const bad = (key: string, message: string, more: Record<string, unknown> = {}): never => { throw new KultureError("bad_params", message, { path: `${path}.${key}`, ...more }) }
    for (const k of Object.keys(j)) if (!KNOWN.includes(k)) bad(k, `Parámetro desconocido "${k}" en una unión.`, { hint: `Lleva: ${KNOWN.join(", ")}.${suggest(k, KNOWN)}` })
    const type: JointKind = j.type ?? "hinge", pair: unknown[] = Array.isArray(j.between) ? j.between : [j.between, null]
    if (!KINDS.includes(type)) bad("type", `No hay uniones de tipo "${j.type}".`, { hint: `Son ${KINDS.join(", ")}.${suggest(String(j.type), [...KINDS])}` })
    const a = typeof pair[0] === "string" ? pieceOf(state, pieces, pair[0]) : undefined
    if (!a || pair.length > 2) return bad("between", `El primero de \`between\` tiene que ser algo de lo que cae, y llegó ${JSON.stringify(pair[0])}.`, { hint: `Caen: ${pieces.map((p) => p.root.id).slice(0, 12).join(", ")}. El segundo puede ser otra, algo quieto, o null (un punto del mundo).` })
    const other = pair[1] as string | { object: string; bone?: string } | null | undefined, id = typeof other === "string" ? other : other?.object
    if (id !== undefined && !state.objects.has(id)) throw new KultureError("not_found", `No existe "${id}".`, { path: `${path}.between`, hint: suggest(id, [...state.objects.keys()]).trim() || undefined })
    const b = id === undefined ? undefined : pieceOf(state, pieces, id), kin = id === undefined ? new Set<string>() : new Set([id, ...descendants(state, id).map((d) => d.id)])
    if (b === a) bad("between", `"${a.root.id}" no se puede unir consigo.`)
    // Lo que no cae: los cuerpos que lo forman, para no chocar con él; y el que se mueve, si alguno
    const fixed = id === undefined || b ? [] : names.flatMap((n, i) => (kin.has(n) ? [i] : [])), rides = fixed.filter((i) => w.driven(i)), goes = b ? b.body : rides.length ? (typeof other === "object" && other?.bone !== undefined ? (rides.find((i) => bones.get(i) === other.bone) ?? bad("between", `"${id}" no lleva nada con el hueso "${other.bone}".`, { hint: `Huesos con cuerpo: ${rides.map((i) => bones.get(i)).filter(Boolean).join(", ")}.` })) : rides[0]) : -1
    const A = boxOf(state, a.root.id), B = id === undefined ? null : boxOf(state, id)
    const point = (v: unknown, key: string, box: Box | null, fallback: () => Vec3): Vec3 => {
      if (v === undefined) return fallback()
      if (Array.isArray(v) && v.length === 3 && v.every((x) => typeof x === "number" && Number.isFinite(x))) return v as unknown as Vec3
      if (typeof v === "string" && box && v.split(/[-_ ]+/).every((s) => s === "center" || SIDE_NAMES.includes(s))) return anchorPoint(box, v)
      return bad(key, `\`${key}\` es un punto [x, y, z] del mundo o un lado: ${SIDE_NAMES.join(", ")}.`, { received: v })
    }
    const meet = (): Vec3 => (B ? ([0, 1, 2].map((k) => (Math.max(A.min[k], B.min[k]) + Math.min(A.max[k], B.max[k])) / 2) as unknown as Vec3) : anchorPoint(A, "top"))
    const at = point(j.at, "at", A, type === "rope" ? () => anchorPoint(A, "top") : meet), to = type === "rope" ? point(j.to, "to", B, () => (B ? anchorPoint(B, "bottom") : bad("to", "Di de dónde cuelga la cuerda: `to`, un punto del mundo.", { example: { between: [a.root.id, null], type: "rope", to: [0, 0, 2] } }))) : undefined
    const number = (key: string, least: number): number | undefined => (j[key] === undefined ? undefined : typeof j[key] === "number" && j[key] >= least ? j[key] : bad(key, `\`${key}\` es un número, de ${least} para arriba.`, { received: j[key] }))
    const turn = type === "ball" && typeof j.limits === "number" ? [0, j.limits] : j.limits
    if (turn !== undefined && (type === "weld" || type === "rope" || !Array.isArray(turn) || turn.length !== 2 || !turn.every((x: unknown) => typeof x === "number") || turn[0] > turn[1] || turn[0] > 0 || turn[1] < 0 || turn[0] < -360 || turn[1] > 360)) bad("limits", "`limits` son los grados que puede girar a un lado y a otro desde como está: [0, 110] en una bisagra; en una rótula, un número: lo que se dobla.", { received: j.limits })
    for (const k of ["to", "length"]) if (j[k] !== undefined && type !== "rope") bad(k, `\`${k}\` es de las cuerdas (type: "rope").`)
    const init: JointInit = { a: a.body, b: goes, kind: type, at, damp: number("damping", 0) ?? 0.3, ...(to ? { to, length: number("length", 1e-6) ?? v3.dist(at, to) } : {}), ...(type === "hinge" || type === "ball" ? { axis: axisOf(j.axis, (v) => bad("axis", '`axis` es "x", "y", "z" o una dirección [x, y, z].', { received: v })) } : {}), ...(turn ? { limits: [turn[0] * DEG, turn[1] * DEG] as const } : {}), ...(j.breaks === undefined ? {} : { breaks: number("breaks", 0)! }) }
    w.joints.add(init)
    if (type !== "rope") for (const i of fixed) w.joints.ignore(a.body, i)
    out.push(`${a.root.id} – ${id ?? "el mundo"}`)
  }
  return out
}
function axisOf(v: unknown, bad: (v: unknown) => never): Vec3 {
  if (v === undefined || v === "z") return [0, 0, 1]
  if (v === "x") return [1, 0, 0]
  if (v === "y") return [0, 1, 0]
  return Array.isArray(v) && v.length === 3 && v.every((x) => typeof x === "number" && Number.isFinite(x)) && v3.len(v as unknown as Vec3) > 1e-9 ? v3.norm(v as unknown as Vec3) : bad(v)
}
/** De qué pieza de las que caen es un objeto. */
function pieceOf(state: State, pieces: readonly Piece[], id: string): Piece | undefined { for (let o = state.objects.get(id); o; o = o.parent ? state.objects.get(o.parent) : undefined) { const p = pieces.find((x) => x.root.id === o!.id); if (p) return p } return undefined }
function boxOf(state: State, id: string): Box {
  let box = emptyBox()
  for (const o of [state.objects.get(id)!, ...descendants(state, id)]) if (o.kind === "mesh" && o.mesh?.nf) box = boxUnion(box, worldBox(state, o))
  if (boxValid(box)) return box
  const p = m4.point(worldMatrix(state, state.objects.get(id)!), [0, 0, 0])
  return { min: p, max: p }
}
