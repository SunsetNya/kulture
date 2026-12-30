// Lo que lleva una malla (cómo está desplegada, pintada, marcada, qué gestos sabe hacer, qué huesos la mueven, de qué es cada parte) puesto en otra que ocupa el mismo
// sitio con otras caras: la limpia de una retopología, la ligera de un juego.

import { type Vec3, m4, v3 } from "../math/vec.ts"
import { type Tx, defineOp } from "../core/ops.ts"
import { S } from "../core/schema.ts"
import { KultureError } from "../core/errors.ts"
import { type Obj, markOf, neutralMesh, textureMesh, uvOf, worldMatrix } from "../core/doc.ts"
import type { Morph } from "../core/morph.ts"
import { PolyMesh, trianglesOf } from "../mesh/mesh.ts"
import { carrySheet } from "../mesh/sheets.ts"
import { transferUV } from "../mesh/uv.ts"
import { Probe } from "../query/probe.ts"
import { skinLike } from "../rig/bind.ts"

const KINDS = ["uv", "colors", "marks", "morphs", "weights", "materials"] as const
type Kind = (typeof KINDS)[number]

/** Cada vértice de `to`, entre qué tres de `from` cae y cuánto de cada uno; y lo lejos que quedan. */
export function matched(from: PolyMesh, to: PolyMesh): { ids: Int32Array; w: Float64Array; face: Int32Array; far: number } {
  const t = trianglesOf(from, 0), probe = new Probe(t.positions, t.normals, m4.identity()), { tri, at } = probe.nearestMany(to.P), n = to.nv, ids = new Int32Array(n * 3), w = new Float64Array(n * 3), face = new Int32Array(n)
  let far = 0
  for (let v = 0; v < n; v++) {
    const k = tri[v], b = at[v * 3], c = at[v * 3 + 1]
    if (k < 0) continue
    ids.set([t.vert[t.corner[k * 3]], t.vert[t.corner[k * 3 + 1]], t.vert[t.corner[k * 3 + 2]]], v * 3)
    w.set([1 - b - c, b, c], v * 3)
    face[v] = t.triFace[k]
    far = Math.max(far, at[v * 3 + 2])
  }
  return { ids, w, face, far }
}
/**
 * Las UV de una malla en otra. Una cara que cae a caballo de una costura tendría unas esquinas en un trozo y otras en otro, estirada por todo el cuadrado: a esas, las del
 * trozo en que está su centro, seguidas.
 */
export function unwrapped(from: PolyMesh, uv: Float32Array, to: PolyMesh): Float32Array {
  if (from.FV === to.FV) return uv
  const out = Float32Array.from(transferUV(from, uv, to)), t = trianglesOf(from, 0), mids = new Float64Array(to.nf * 3)
  for (let f = 0; f < to.nf; f++) { const a = to.FO[f], n = to.FO[f + 1] - a; for (let i = a; i < a + n; i++) for (let c = 0; c < 3; c++) mids[f * 3 + c] += to.P[to.FV[i] * 3 + c] / n }
  const { tri } = new Probe(t.positions, t.normals, m4.identity()).nearestMany(mids)
  for (let f = 0; f < to.nf; f++) {
    const k = tri[f]
    if (k < 0) continue
    const [A, B, C] = [0, 1, 2].map((i) => { const at = t.vert[t.corner[k * 3 + i]], v = at * 3; let q = from.FO[t.triFace[k]]; while (from.FV[q] !== at) q++; q *= 2; return { p: [from.P[v], from.P[v + 1], from.P[v + 2]] as Vec3, u: uv[q], v: uv[q + 1] } }), e0 = v3.sub(B.p, A.p), e1 = v3.sub(C.p, A.p), d00 = v3.dot(e0, e0), d01 = v3.dot(e0, e1), d11 = v3.dot(e1, e1), det = d00 * d11 - d01 * d01
    if (!(det > 1e-24)) continue
    const grain = Math.sqrt(Math.abs((B.u - A.u) * (C.v - A.v) - (B.v - A.v) * (C.u - A.u)) / Math.sqrt(det)), mid: Vec3 = [mids[f * 3], mids[f * 3 + 1], mids[f * 3 + 2]]
    let long = 0
    for (let i = to.FO[f]; i < to.FO[f + 1]; i++) long = Math.max(long, v3.dist(to.vert(to.FV[i]), mid))
    const own = Array.from({ length: to.FO[f + 1] - to.FO[f] }, (_, i) => { const e2 = v3.sub(to.vert(to.FV[to.FO[f] + i]), A.p), d20 = v3.dot(e2, e0), d21 = v3.dot(e2, e1), b = (d11 * d20 - d01 * d21) / det, c = (d00 * d21 - d01 * d20) / det; return [A.u + b * (B.u - A.u) + c * (C.u - A.u), A.v + b * (B.v - A.v) + c * (C.v - A.v)] })
    // Con que una esquina se haya ido a otro trozo, todas las que se aparten mucho de donde tocaba
    own.forEach(([u, v], i) => { const q = (to.FO[f] + i) * 2; if (Math.hypot(out[q] - u, out[q + 1] - v) > 0.7 * grain * long) (out[q] = u), (out[q + 1] = v) })
  }
  return out
}
/** Los gestos de una malla en otra, que ha de estar en el mismo sitio. */
export function morphsOn(o: Obj, from: PolyMesh, to: PolyMesh, turn: (d: Vec3) => Vec3 = (d) => d): Obj["morphs"] {
  const m = o.morphs
  if (!m || !Object.keys(m.keys).length) return undefined
  const { ids, w } = matched(from, to), keys = Object.fromEntries(Object.entries(m.keys).map(([name, { at, d, ...rest }]): [string, Morph] => {
    const where = new Map<number, number>(), own: number[] = [], moved: number[] = []
    for (let i = 0; i < at.length; i++) where.set(at[i], i)
    for (let v = 0; v < to.nv; v++) {
      const s: Vec3 = [0, 0, 0]
      let some = false
      for (let k = 0; k < 3; k++) { const i = where.get(ids[v * 3 + k]); if (i === undefined || !w[v * 3 + k]) continue; some = true; for (let c = 0; c < 3; c++) s[c] += w[v * 3 + k] * d[i * 3 + c] }
      if (some && Math.hypot(...s) > 1e-9) own.push(v), moved.push(...turn(s))
    }
    return [name, { ...rest, at: own, d: moved }]
  }))
  return { mesh: to, keys, on: m.on }
}

/** Pasa de una malla a otra lo que se pida; `soft`: sin protestar por lo que no lleve. Devuelve lo que ha pasado. */
export function transfer(tx: Tx, fromId: string, toId: string, what: readonly Kind[], soft: boolean): string[] {
  const from = tx.meshObj(fromId), to = tx.meshObj(toId), M = m4.mul(m4.invert(worldMatrix(tx.state, to)), worldMatrix(tx.state, from)), same = M.every((v, i) => Math.abs(v - (i % 5 ? 0 : 1)) < 1e-12), put = (m: PolyMesh): PolyMesh => (same ? m : m.transformed(M)), done: string[] = [], none = (k: string, path: string): void => { if (!soft) throw new KultureError("no_effect", `"${from.id}" no lleva ${k}.`, { path }) }
  const base = to.mesh!, patch: { [k: string]: unknown } = {}
  for (const k of what) {
    if (k === "uv") {
      const uv = uvOf(from), extra = Object.entries(from.sheets?.of ?? {}).filter(([, s]) => s.wide === 2)
      if (!uv && !extra.length) { none("UV", "what"); continue }
      if (uv) patch.uv = { data: unwrapped(put(textureMesh(from)), uv, base), mesh: base }
      if (extra.length) patch.sheets = { mesh: base, of: { ...((patch.sheets as Obj["sheets"]) ?? to.sheets)?.of, ...Object.fromEntries(extra.map(([n, s]) => [n, carrySheet(put(from.sheets!.mesh), s, base)])) } }
      done.push("uv")
    } else if (k === "colors") {
      const all = Object.entries(from.sheets?.of ?? {}).filter(([, s]) => s.wide === 4)
      if (!all.length) { none("colores pintados", "what"); continue }
      patch.sheets = { mesh: base, of: { ...((patch.sheets as Obj["sheets"]) ?? to.sheets)?.of, ...Object.fromEntries(all.map(([n, s]) => [n, carrySheet(put(from.sheets!.mesh), s, base)])) } }
      done.push(...all.map(([n]) => `color ${n}`))
    } else if (k === "marks") {
      const names = Object.keys(from.marks?.of ?? {}).filter((n) => markOf(from, n))
      if (!names.length) { none("marcas (mesh.mark)", "what"); continue }
      const { ids, w } = matched(put(textureMesh(from)), base)
      patch.marks = { FV: base.FV, of: { ...(to.marks?.FV === base.FV ? to.marks.of : {}), ...Object.fromEntries(names.map((n) => { const m = markOf(from, n)!; return [n, Float32Array.from({ length: base.nv }, (_, v) => w[v * 3] * m[ids[v * 3]] + w[v * 3 + 1] * m[ids[v * 3 + 1]] + w[v * 3 + 2] * m[ids[v * 3 + 2]])] })) } }
      done.push(...names.map((n) => `marca ${n}`))
    } else if (k === "morphs") {
      if (!from.morphs || !Object.keys(from.morphs.keys).length) { none("gestos ni otras formas", "what"); continue }
      patch.morphs = morphsOn(from, put(from.morphs.mesh), base, (d) => m4.dir(M, d))
      done.push(...Object.keys(from.morphs.keys).filter((n) => !n.startsWith("~")).map((n) => `gesto ${n}`))
    } else if (k === "materials") {
      const src = put(neutralMesh(from)), { face } = matched(src, new PolyMesh(Array.from({ length: base.nf }, (_, f) => { const c = [0, 0, 0], n = base.FO[f + 1] - base.FO[f]; for (let i = base.FO[f]; i < base.FO[f + 1]; i++) for (let a = 0; a < 3; a++) c[a] += base.P[base.FV[i] * 3 + a] / n; return c }).flat(), [0], [], new Uint16Array(0), new Uint16Array(0), ["a"]))
      patch.materials = from.materials
      if (from.materials.length > 1) tx.setMesh(to.id, new PolyMesh(base.P, base.FO, base.FV, base.FR, Uint16Array.from(face, (f) => src.FM[f]), base.regions))
      done.push("materiales")
    }
  }
  // Las listas nuevas van con las caras de siempre: cambiar de material no las toca
  const now = tx.obj(to.id).mesh!, of = <T extends { mesh: PolyMesh } | undefined>(v: T): T => (v ? { ...v, mesh: now } : v)
  if (Object.keys(patch).length) tx.update(to.id, { ...patch, ...(patch.uv ? { uv: of(patch.uv as { mesh: PolyMesh }) } : {}), ...(patch.sheets ? { sheets: of(patch.sheets as { mesh: PolyMesh }) } : {}), ...(patch.morphs ? { morphs: of(patch.morphs as { mesh: PolyMesh }) } : {}) } as Partial<Obj>)
  if (what.includes("weights")) {
    if (!from.skin) none("huesos (rig.bind)", "what")
    else { tx.update(to.id, { skin: skinLike(tx.state, tx.obj(to.id), tx.obj(from.skin.rig), from, false) }); done.push("pesos") }
  }
  return done
}

defineOp({
  name: "mesh.transfer",
  label: "Pasar lo que lleva a otra malla",
  summary: "Pone en una malla lo que lleva otra que ocupa el mismo sitio, aunque sus caras sean otras: cómo está desplegada (uv), lo pintado (colors), sus marcas (marks), sus gestos (morphs), los huesos que la mueven (weights) y de qué es cada parte (materials). Para después de rehacer una malla: la limpia hereda todo de la vieja.",
  params: {
    target: S.ref("La malla que lo recibe."),
    from: S.ref("La que lo lleva."),
    what: S.words(`Qué se pasa: ${KINDS.join(", ")}. Por defecto, todo lo que lleve.`, { optional: true }),
  },
  examples: [{ target: "cara-limpia", from: "cara" }, { target: "bota-ligera", from: "bota", what: ["uv", "weights"] }],
  run(tx, p) {
    const from = tx.meshObj(p.from), to = tx.meshObj(p.target), asked = p.what as string[] | undefined, odd = asked?.find((k) => !(KINDS as readonly string[]).includes(k))
    if (odd) throw new KultureError("bad_params", `No sé pasar «${odd}».`, { path: "what", hint: `Hay: ${KINDS.join(", ")}.` })
    if (from.id === to.id) throw new KultureError("bad_params", "Es la misma malla.", { path: "from" })
    const W = m4.mul(m4.invert(worldMatrix(tx.state, to)), worldMatrix(tx.state, from)), b = neutralMesh(to).bbox(), size = Math.hypot(...[0, 1, 2].map((c) => b.max[c] - b.min[c])), { far } = matched(neutralMesh(from).transformed(W), neutralMesh(to))
    if (far > 0.5 * size) throw new KultureError("bad_params", `"${to.id}" no está donde "${from.id}": hay puntos a ${Math.round(far * 1000) / 1000} m.`, { path: "target", hint: "Ponlas una encima de otra: se pasa lo de la parte más cercana." })
    const done = transfer(tx, from.id, to.id, (asked ?? KINDS) as Kind[], !asked)
    if (!done.length) throw new KultureError("no_effect", `"${from.id}" no lleva nada que pasar.`, { path: "from" })
    if (far > 0.08 * size) tx.warnings.push(`Hay partes de "${to.id}" a ${Math.round(far * 1000) / 1000} m de "${from.id}": ahí se ha puesto lo de lo más cercano.`)
    tx.focus(to.id)
    return { id: to.id, from: from.id, got: done, farthest: Math.round(far * 1e5) / 1e5 }
  },
})
