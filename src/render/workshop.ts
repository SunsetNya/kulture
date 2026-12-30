// El taller: lo caro de preparar cada malla para el render, hecho en un hilo de la cuadrilla (side/hand.ts). Triangularla, repartir sus
// triángulos en un árbol y juntar sus cantos no depende de nada más que de ella. El árbol y los cantos, además, se quedan en disco.

import "../mesh/manifold.ts"
import { type Made, mark, nameOf, recall, stampOf, store } from "../core/made.ts"
import type { Material } from "../core/doc.ts"
import type { Mat4 } from "../math/vec.ts"
import { PolyMesh, toTriangles } from "../mesh/mesh.ts"
import { EdgeTable } from "../mesh/edges.ts"
import { TriBuffers } from "../mesh/triangles.ts"
import { shared } from "../core/shared.ts"
import { type Slopes, slopesOf } from "../rig/slopes.ts"
import type { Result } from "../side/hand.ts"
import { fieldFits, fieldWidth } from "../tex/edgefield.ts"
import { keptField } from "../tex/edgekept.ts"
import { type Extent, type Unit, extentOf, unitOf } from "../tex/extent.ts"
import { maxEdgeWidth } from "../tex/ir.ts"
import type { EdgeFieldData, TexPrep } from "../tex/types.ts"
import type { Tree } from "./bvh.ts"
import { slotMeans } from "./means.ts"
import { lazily } from "../core/lazy.ts"

const bvh = lazily(import.meta.url)<typeof import("./bvh.ts")>("./bvh.ts")

/** Una malla en listas que cruzan de un hilo a otro. */
export type Flat = { P: Float64Array; FO: Int32Array; FV: Int32Array; FM: Uint16Array; soft?: Float32Array }
/**
 * Una malla entera: sus triángulos, su árbol (`tree`), si tiene bordes abiertos (`open`) y, para cada uno de los que la llevan, lo que mide su dibujo y los
 * cantos que piden sus materiales. `like`: se corta como esa otra, que es la misma con sus vértices en otro sitio (una tela y su patrón, algo doblado y lo
 * mismo recto), y `edges` es el suavizado con el que se miran sus cantos, si no es el suyo. `skins`: los pesos de lo que se dobla con ella, para sacar sus cuestas.
 */
export type BodyWork = { skins?: { idx: Uint16Array; w: Float32Array }[]; mesh: Flat; smooth: number; edges?: number; like?: Lists; tree: boolean; open: boolean; users: { toTex: Mat4; slots: readonly Material[] }[] }
/** `forms`: una por cada manera de estirarla; las copias a otro tamaño van juntas. */
export type Body = { slopes: (Slopes | null)[]; tri: Lists; tree: Tree | null; open: boolean | null; forms: { toTex: Mat4; key: string; extent: Extent; fields: EdgeFieldData[] }[] }
/** Las listas de unos triángulos: al cruzar de hilo dejan de ser un TriBuffers. */
export type Lists = Pick<TriBuffers, "corner" | "vert" | "P" | "N" | "triFace" | "triMaterial">
/** Los campos de aristas de una malla para varias anchuras. */
export type FieldWork = { mesh: Flat; smooth: number; toTex: Mat4 | null; widths: number[] }

/** Lo que hace falta para las cuestas de los pesos de una piel (rig/slopes.ts). */
export type SlopesWork = { corner: Uint32Array; vert: Uint32Array; P: Float64Array; idx: Uint16Array; w: Float32Array }
export function slopesWork({ corner, vert, P, idx, w }: SlopesWork): Result<"slopes"> {
  const s = slopesOf({ corner, vert }, P, idx, w)
  // En memoria compartida: la guardan todos los hilos del motor
  return { out: s && { at: shared(s.at), bone: shared(s.bone), tilt: shared(s.tilt) } }
}

/** Las medias de los materiales de un objeto (means.ts). */
export type MeansWork = { prep: TexPrep; tri: Lists }

/** Con menos triángulos que estos se rehace antes de lo que se encuentra: no se guarda. */
const WORTH = 4000

const meshOf = ({ P, FO, FV, FM, soft }: Flat): PolyMesh => new PolyMesh(P as never, FO as never, FV as never, FM as never, FM as never, [""], soft)
const own = (...lists: (ArrayBufferView | undefined)[]): ArrayBuffer[] => [...new Set(lists.flatMap((l) => (l?.buffer instanceof ArrayBuffer && l.byteLength ? [l.buffer] : [])))]

/** Hace algo o, si es de una malla con tantos triángulos que lo merece, lo saca del disco. `later`: guardarlo, que no corre prisa. */
function madeOnce<T>(size: number, name: () => string, make: () => T, pack: (v: T) => Made, unpack: (m: Made) => T): { v: T; later?: () => void } {
  if (size < WORTH) return { v: make() }
  const file = name(), had = recall(file)
  if (had) return { v: unpack(had) }
  const v = make(), m = pack(v)
  return { v, later: () => store(file, m) }
}

/** El árbol de unos triángulos (9 números cada uno). */
export function treeWork(P: Float32Array): Result<"tree"> {
  const { v: tree, later } = madeOnce(P.length / 9, () => nameOf("arbol", mark(stampOf("arbol", new URL("./bvh.ts", import.meta.url).href), P)), () => bvh().triangleTree(P), (t) => ({ info: {}, lists: { topo: bvh().topology(t), order: t.order.slice() } }), ({ lists }) => bvh().regrown(P, lists.topo as Int32Array, new Uint32Array(lists.order)))
  return { out: tree, transfer: own(tree.nodesF, tree.order), ...(later ? { later } : {}) }
}
const triOf = ({ corner, vert, P, N, triFace, triMaterial }: Lists): TriBuffers => new TriBuffers(corner, vert, P, N, triFace, triMaterial)
export const meansWork = ({ prep, tri }: MeansWork): Result<"means"> => ({ out: slotMeans(prep, triOf(tri)) })
export function bodyWork({ mesh, smooth, edges = smooth, like, tree: rooted, open, users, skins = [] }: BodyWork): Result<"body"> {
  const tri = toTriangles(meshOf(mesh), smooth, like && triOf(like)), { corner, vert, P, N, triFace, triMaterial } = tri, root = rooted ? treeWork(tri.positions) : null, rest = root?.later ? [root.later] : []
  const forms = new Map<string, { unit: Unit; toTex: Mat4; extent: Extent; widths: number[] }>()
  for (const { toTex, slots } of users) {
    const unit = unitOf(toTex)
    let f = forms.get(unit.key)
    if (!f) forms.set(unit.key, (f = { unit, toTex, extent: extentOf(tri, unit.form), widths: [] }))
    const width = maxEdgeWidth(slots as never, f.extent.D * unit.s)
    if (width > 0) f.widths.push(width / unit.s)
  }
  const out = [...forms].map(([key, { unit, toTex, extent, widths }]) => {
    const made = fieldWork({ mesh, smooth: edges, toTex: unit.same ? null : unit.form, widths })
    if (made.later) rest.push(made.later)
    return { key, toTex, extent, fields: made.out }
  })
  const slopes = skins.map(({ idx, w }) => slopesWork({ corner, vert, P: mesh.P, idx, w }).out)
  return { out: { slopes, tri: { corner, vert, P, N, triFace, triMaterial }, tree: root?.out ?? null, open: open ? new EdgeTable(mesh.FO, mesh.FV, mesh.P.length / 3).open : null, forms: out }, transfer: root?.transfer ?? [], later: () => { for (const f of rest) f() } }
}

export function fieldWork({ mesh, smooth, toTex, widths }: FieldWork): Result<"fields"> {
  const m = meshOf(mesh), out: EdgeFieldData[] = [], rest: (() => void)[] = []
  for (const w of widths) {
    if (out.some((f) => fieldFits(f, w))) continue
    const { field, later } = keptField(m, { toTex, smooth, maxWidth: fieldWidth(out, w) })
    out.push(field)
    if (later) rest.push(later)
  }
  return { out, ...(rest.length ? { later: () => { for (const f of rest) f() } } : {}) }
}
