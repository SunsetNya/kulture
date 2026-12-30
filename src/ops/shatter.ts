// Romper cosas: en trozos que casan, para separarlos a mano o para que salten al chocar (object.drop { shatters }).

import { type Vec3, m4, r3, v3 } from "../math/vec.ts"
import { SIDE_NAMES, anchorPoint } from "../core/anchor.ts"
import { type Obj, evaluatedMesh, worldBox, worldMatrix } from "../core/doc.ts"
import { KultureError, suggest } from "../core/errors.ts"
import { type Tx, defineOp } from "../core/ops.ts"
import { S } from "../core/schema.ts"
import type { PolyMesh } from "../mesh/mesh.ts"
import { type Shard, shatter } from "../mesh/shatter.ts"
import { slotFor } from "./util.ts"

/** Cómo se rompe cada cosa. `speed`: a qué velocidad de choque, en m/s. */
export const BREAKS: { readonly [like: string]: { readonly does: string; readonly pieces: number; readonly rough: number; readonly speed: number; readonly grain?: number; readonly rays?: true } } = {
  ceramic: { does: "loza: cascos curvos, más menudos donde se golpea", pieces: 24, rough: 0.3, speed: 1.5 },
  glass: { does: "vidrio: esquirlas lisas; un cristal plano, en telaraña", pieces: 40, rough: 0.05, speed: 1, rays: true },
  stone: { does: "piedra, hormigón o ladrillo: pocos bloques muy irregulares", pieces: 14, rough: 0.8, speed: 4 },
  wood: { does: "madera: astillas a lo largo", pieces: 12, rough: 0.35, speed: 6, grain: 5 },
}
export const kinds = Object.entries(BREAKS).map(([k, v]) => `${k} (${v.does})`).join("; ")
export const breakParams = {
  like: S.enum(Object.keys(BREAKS), `Cómo se rompe: ${kinds}.`, { default: "ceramic" }),
  pieces: S.int("Cuántos trozos, más o menos.", { optional: true, min: 2, max: 300 }),
  rough: S.num("Lo torcidas que salen las grietas: 0, planas; 1, muy rotas.", { optional: true, min: 0, max: 1 }),
  inside: S.mat("Material de las caras de dentro. Por defecto, el suyo, que sigue por dentro.", { optional: true }),
  seed: S.int("Otra semilla, otros trozos.", { default: 1, min: 0 }),
}
export type Breaking = { like: string; pieces?: number; rough?: number; inside?: string; seed: number }

/** Los trozos de un objeto, en sus propios ejes. `at`: dónde se golpea, también en ellos. */
export function shardsOf(tx: Tx, o: Obj, p: Breaking, at: Vec3 | undefined): { shards: Shard[]; crumbs: number; slot: number } {
  const mesh = evaluatedMesh(o), kind = BREAKS[p.like], b = mesh.bbox(), size = [0, 1, 2].map((k) => b.max[k] - b.min[k]), order = [0, 1, 2].sort((x, y) => size[x] - size[y]), axis = (k: number): Vec3 => [+(k === 0), +(k === 1), +(k === 2)], flat = kind.rays && size[order[0]] < 0.12 * size[order[1]], slot = p.inside === undefined ? 0 : slotFor(tx, o.id, p.inside)
  const middle = v3.scale(v3.add(b.min, b.max), 0.5)
  return { slot, ...shatter(o.id, mesh, { pieces: p.pieces ?? kind.pieces, seed: p.seed, rough: p.rough ?? kind.rough, region: "inside", slot, smooth: o.smooth, at: at ?? (flat ? middle : undefined), ...(kind.grain ? { grain: { axis: axis(order[2]), by: kind.grain } } : {}), ...(flat ? { rays: axis(order[0]) } : {}) }) }
}
/** Un grupo con los trozos, cada uno donde estaba: con el mismo origen que el entero, así su material sigue de uno a otro. */
export function putShards(tx: Tx, o: Obj, shards: readonly { readonly mesh: PolyMesh }[], name: string, tags: string[] = []): { group: Obj; ids: string[] } {
  const now = tx.obj(o.id), group = tx.add({ name, tags })
  return { group, ids: shards.map(({ mesh }, i) => { const c = tx.add({ name: `${o.id}.${i + 1}`, mesh, parent: group.id, materials: [...now.materials], smooth: o.smooth, texFrame: o.texFrame, pattern: o.pattern, uv: o.uv, sheets: o.sheets }), d = m4.decompose(worldMatrix(tx.state, now)); tx.update(c.id, { t: d.t, r: m4.toEuler(m4.compose([0, 0, 0], d.r, [1, 1, 1])), s: d.s }); return c.id }) }
}

/** Lo que no se puede romper, dicho antes de empezar. */
export function breakable(tx: Tx, o: Obj): void {
  if (o.kind !== "mesh" || !o.mesh?.nf) throw new KultureError("wrong_kind", `"${o.id}" no es una malla: no se puede romper.`, { hint: "Un grupo se rompe pieza a pieza, o tras object.join." })
  if (o.skin) throw new KultureError("unsupported", `"${o.id}" lo mueve un esqueleto: no se puede romper.`, { hint: "Suéltalo con rig.unbind." })
  let open = 0
  for (const f of evaluatedMesh(o).edges().values()) if (f.length === 1) open++
  if (open) throw new KultureError("not_solid", `"${o.id}" no tiene grosor (${open} aristas abiertas): no hay nada que partir.`, { hint: "Dale grosor.", example: { op: "mesh.solidify", target: o.id, thickness: 0.004 } })
}

defineOp({
  name: "mesh.shatter",
  label: "Romper en trozos",
  summary: "Parte un sólido en trozos que casan entre sí, cada uno un objeto, dentro de un grupo. Las grietas se tuercen de verdad y el material sigue por dentro. Para que se rompa al caer, object.drop { shatters }.",
  params: { target: S.ref("Objeto que se rompe."), at: S.any("Dónde se golpea: ahí salen más menudos. Un punto del mundo o un lado suyo (\"top\", \"front-left\").", { optional: true }), ...breakParams, name: S.str("Nombre del grupo.", { optional: true }), keep: S.bool("Dejar también el entero.", { default: false }) },
  examples: [{ target: "jarron", at: "left", like: "ceramic" }, { target: "ventana", like: "glass", at: [0.2, 0, 1.4], pieces: 60 }, { target: "muro", like: "stone", inside: "hormigon" }],
  run(tx, p) {
    const o = tx.obj(p.target)
    breakable(tx, o)
    const W = worldMatrix(tx.state, o), spot = p.at === undefined ? undefined : m4.point(m4.invert(W), pointOf(p.at, o, tx)), { shards, crumbs } = shardsOf(tx, o, p as Breaking, spot)
    if (shards.length < 2) throw new KultureError("no_effect", `"${o.id}" no ha llegado a partirse.`, { hint: "Pide más trozos con `pieces`." })
    const { group, ids } = putShards(tx, o, shards, p.name ?? `${o.id}.trozos`), scale = Math.abs(m4.det3(W)), total = shards.reduce((s, x) => s + x.volume, 0)
    if (!p.keep) tx.remove(o.id)
    tx.focus(group.id)
    return { id: group.id, shards: ids.length, names: `${ids[0]}…${ids[ids.length - 1]}`, biggest: `${Math.round((100 * shards[0].volume) / total)} %`, volume: Math.round(total * scale * 1e7) / 1e7, ...(crumbs > 0 ? { lost: `${r3((100 * crumbs) / (total + crumbs))} % en migas` } : {}), insideRegion: "inside" }
  },
})
function pointOf(v: unknown, o: Obj, tx: Tx): Vec3 {
  if (Array.isArray(v) && v.length === 3 && v.every((x) => typeof x === "number" && Number.isFinite(x))) return v as unknown as Vec3
  if (typeof v === "string" && v.split(/[-_ ]+/).every((s) => s === "center" || SIDE_NAMES.includes(s))) return anchorPoint(worldBox(tx.state, o), v)
  throw new KultureError("bad_params", "`at` es un punto [x, y, z] del mundo o un lado del objeto.", { path: "at", received: v, hint: `Lados: ${SIDE_NAMES.join(", ")}.${typeof v === "string" ? suggest(v, SIDE_NAMES) : ""}` })
}
