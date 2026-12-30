// El dibujo de una malla, sin saber nada del documento: de una forma y sus materiales saca un TexPrep (solo datos, clonable) que cualquier
// hilo puede compilar con compileTexture. Nunca lanza por culpa de un material: lo que no casa vale 0 y se avisa.

import { type Mat4, type Vec3, m4 } from "../math/vec.ts"
import type { PolyMesh, TriBuffers } from "../mesh/mesh.ts"
import { selectFaces, type FaceSel } from "../mesh/select.ts"
import { channelCorners, markCorners, triangleCorners, uvPlanes } from "../mesh/uv.ts"
import type { Material } from "../core/doc.ts"
import { type Derived, derived } from "../core/attic.ts"
import { common, commons, offer } from "../core/common.ts"
import { list } from "../core/shared.ts"
import { gid } from "../core/ident.ts"
import { type Extent, type Unit, extentOf, unitOf } from "./extent.ts"
import { buildEdgeField, fieldFits, fieldWidth } from "./edgefield.ts"
import { keptField } from "./edgekept.ts"
import { faceMaskNodes, maxEdgeWidth } from "./eval.ts"
import { marksIn, photoKey, photosOf, tintMark, tintsIn, wholeTone } from "./ir.ts"
import { loadShown } from "./reel.ts"
import type { PhotoData } from "./photo.ts"
import type { EdgeFieldData, TexPrep } from "./types.ts"

/** Guarda lo calculado de una geometría, con unas pocas variantes de cada una. */
type Kept<T> = Derived<object, Map<string, T>>
function kept<T>(cache: Kept<T>, owner: object, key: string, make: () => T): T {
  let by = cache.get(owner)
  if (!by) cache.set(owner, (by = new Map()))
  let v = by.get(key)
  if (v === undefined) {
    if (by.size >= 12) by.delete(by.keys().next().value!)
    by.set(key, (v = make()))
  }
  return v
}

const metrics: Kept<Extent> = derived()
function metric(tri: TriBuffers, u: Unit): Extent {
  const one = kept(metrics, tri, u.key, () => extentOf(tri, u.form))
  const at = (p: Vec3): Vec3 => [p[0] * u.s + u.t[0], p[1] * u.s + u.t[1], p[2] * u.s + u.t[2]]
  return { D: one.D * u.s, min: at(one.min), max: at(one.max) }
}

type Field = { FV: object; smooth: number; form: string; field: EdgeFieldData }
const fields = derived<object, Field[]>()
const listOf = (mesh: PolyMesh): Field[] => { let l = fields.get(mesh.P); if (!l) fields.set(mesh.P, (l = [])); return l }
const twinsOf = (list: readonly Field[], FV: object, smooth: number, form: string): EdgeFieldData[] => list.filter((f) => f.FV === FV && f.smooth === smooth && f.form === form).map((f) => f.field)
function keepField(list: Field[], f: Field): void {
  if (list.length >= 12) list.shift()
  list.push(f)
}
/** Cómo se llaman los de una malla entre lo que comparten los hilos (core/common.ts). Detrás va su anchura. */
const whatField = (mesh: PolyMesh, smooth: number, form: string): string => `field ${gid(mesh.FV)} ${smooth} ${form} `
/** El campo de aristas de una malla, a tamaño unidad. Uno hecho para una anchura vale también para las menores. */
function edgeField(mesh: PolyMesh, u: Unit, smooth: number, width: number): EdgeFieldData {
  const list = listOf(mesh), twins = twinsOf(list, mesh.FV, smooth, u.key), hit = twins.find((f) => fieldFits(f, width / u.s))
  if (hit) return hit
  // El que haya hecho otro hilo o, si no, uno nuevo
  const what = whatField(mesh, smooth, u.key), maxWidth = fieldWidth(twins, width / u.s)
  const field = commons<EdgeFieldData>(mesh.P, what).find((f) => fieldFits(f, width / u.s)) ?? common(mesh.P, what + maxWidth, () => {
    const { field, later } = keptField(mesh, { toTex: u.same ? null : u.form, smooth, maxWidth })
    later?.()
    return field
  })
  keepField(list, { FV: mesh.FV, smooth, form: u.key, field })
  return field
}

/** Se queda con lo que mide una forma, medida en otro hilo. */
export const adoptExtent = (tri: TriBuffers, toTex: Mat4, e: Extent): void => void kept(metrics, tri, unitOf(toTex).key, () => e)

/** Los campos de aristas que va a pedir una malla: uno por cada anchura, que son sus copias a varios tamaños (en orden, como se pedirían). */
export type FieldNeed = { mesh: PolyMesh; smooth: number; toTex: Mat4 | null; key: string; widths: number[] }
/** Apunta en `into` el campo que pedirá una forma con esos materiales, si aún no está hecho. */
export function needField({ mesh, tri, smooth, toTex }: Omit<Shape, "id">, slots: Material[], into: Map<string, FieldNeed>): void {
  const u = unitOf(toTex), width = mesh.nf ? maxEdgeWidth(slots, metric(tri, u).D) : 0
  if (!(width > 0) || twinsOf(listOf(mesh), mesh.FV, smooth, u.key).concat(commons<EdgeFieldData>(mesh.P, whatField(mesh, smooth, u.key))).some((f) => fieldFits(f, width / u.s))) return
  const id = `${gid(mesh.P)}|${gid(mesh.FV)}|${smooth}|${u.key}`
  let need = into.get(id)
  if (!need) into.set(id, (need = { mesh, smooth, toTex: u.same ? null : u.form, key: u.key, widths: [] }))
  need.widths.push(width / u.s)
}
/** Se queda con unos campos hechos en otro hilo. */
export function adoptFields({ mesh, smooth, key }: Pick<FieldNeed, "mesh" | "smooth" | "key">, made: readonly EdgeFieldData[]): void {
  for (const field of made) {
    keepField(listOf(mesh), { FV: mesh.FV, smooth, form: key, field })
    offer(mesh.P, whatField(mesh, smooth, key) + field.maxWidth, field)
  }
}

type Parts = NonNullable<TexPrep["parts"]>
const looseCache: Kept<Parts> = derived()
/** Las partes sueltas de una malla (caras unidas por vértices): cuál es la de cada triángulo, su eje largo y su centro. */
function looseParts(mesh: PolyMesh, tri: TriBuffers, u: Unit): Parts {
  const one = kept(looseCache, tri, u.key, () => {
    const up = new Int32Array(mesh.nv)
    for (let i = 0; i < up.length; i++) up[i] = i
    const find = (i: number): number => {
      while (up[i] !== i) i = up[i] = up[up[i]]
      return i
    }
    const faceRoot = new Int32Array(mesh.nf)
    for (let f = 0; f < mesh.nf; f++) {
      const a = mesh.FO[f], v0 = mesh.FV[a]
      for (let i = a + 1; i < mesh.FO[f + 1]; i++) up[find(mesh.FV[i])] = find(v0)
      faceRoot[f] = v0
    }
    const ids = new Map<number, number>()
    const nt = tri.triFace.length
    const of = list(Uint16Array, nt)
    const boxes: number[][] = []
    const { P, corner: C } = tri, m = u.form
    for (let t = 0; t < nt; t++) {
      const root = find(faceRoot[tri.triFace[t]])
      let id = ids.get(root)
      if (id === undefined) {
        ids.set(root, (id = Math.min(ids.size, 65535)))
        if (!boxes[id]) boxes[id] = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity]
      }
      of[t] = id
      const b = boxes[id]
      for (let c = 0; c < 9; c += 3) {
        const s = C[t * 3 + c / 3] * 3, x = P[s], y = P[s + 1], z = P[s + 2]
        for (let k = 0; k < 3; k++) {
          const v = m[k] * x + m[k + 4] * y + m[k + 8] * z
          if (v < b[k]) b[k] = v
          if (v > b[k + 3]) b[k + 3] = v
        }
      }
    }
    const axis = Uint8Array.from(boxes, (b) => {
      const e = [b[3] - b[0], b[4] - b[1], b[5] - b[2]]
      return e[0] >= e[1] && e[0] >= e[2] ? 0 : e[1] >= e[2] ? 1 : 2
    })
    return { of, axis, centre: Float32Array.from(boxes.flatMap((b) => [(b[0] + b[3]) / 2, (b[1] + b[4]) / 2, (b[2] + b[5]) / 2])) }
  })
  return { ...one, centre: one.centre.map((v, i) => v * u.s + u.t[i % 3]) }
}

type Picked = { faces: ArrayLike<number> | null; any: boolean; error?: string }
const picks: Kept<Picked> = derived(), masks: Kept<Uint8Array> = derived()
/** Qué caras caen en una selección, y si hay alguna. */
const picked = (mesh: PolyMesh, sel: unknown): Picked =>
  kept(picks, mesh, JSON.stringify(sel), () => {
    try {
      const faces = selectFaces(mesh, sel as FaceSel)
      return { faces, any: faces.some((on) => on) }
    } catch (e) {
      return { faces: null, any: false, error: (e as Error).message }
    }
  })
/** Qué triángulos caen en ella: 255 o 0 cada uno. */
const faceMask = (mesh: PolyMesh, tri: TriBuffers, sel: unknown): Uint8Array =>
  kept(masks, mesh, `${gid(tri.triFace)}:${JSON.stringify(sel)}`, () => {
    const mask = list(Uint8Array, tri.triFace.length), { faces, any } = picked(mesh, sel)
    if (any) for (let t = 0; t < mask.length; t++) if (faces![tri.triFace[t]]) mask[t] = 255
    return mask
  })

const planes: Kept<Float32Array> = derived(), corneredMarks: Kept<Uint32Array> = derived()

type Corners = { p: Float32Array; n: Float32Array }
const corners: Kept<Corners> = derived()
/**
 * Dónde está cada esquina de una malla en el espacio de patrón, a tamaño unidad, y su normal (9 números por triángulo).
 * Es lo que lee el render de lo que se deforma: un personaje posado, una tela. En memoria compartida con los hilos.
 */
export function restCorners(tri: TriBuffers, toTex: Mat4): Corners {
  const u = unitOf(toTex)
  return kept(corners, tri, u.key, () => {
    const { P, N, corner: C } = tri, n = C.length * 3, m = u.form, w = m4.normalMatrix(m)
    const out: Corners = { p: list(Float32Array, n), n: list(Float32Array, n) }
    for (let i = 0; i < n; i += 3) {
      const s = C[i / 3] * 3, x = P[s], y = P[s + 1], z = P[s + 2], a = N[s], b = N[s + 1], c = N[s + 2]
      out.p[i] = m[0] * x + m[4] * y + m[8] * z
      out.p[i + 1] = m[1] * x + m[5] * y + m[9] * z
      out.p[i + 2] = m[2] * x + m[6] * y + m[10] * z
      const qx = w[0] * a + w[4] * b + w[8] * c, qy = w[1] * a + w[5] * b + w[9] * c, qz = w[2] * a + w[6] * b + w[10] * c
      const l = Math.sqrt(qx * qx + qy * qy + qz * qz) || 1
      out.n[i] = qx / l
      out.n[i + 1] = qy / l
      out.n[i + 2] = qz / l
    }
    return out
  })
}

/** Número propio de un objeto, siempre el mismo para el mismo id. */
function idHash(id: string): number {
  let h = 0x811c9dc5
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 0x01000193)
  return h >>> 0
}

/**
 * El tono de un objeto que es una sola pieza (`pieces: { by: "object" }`): por cuánto se multiplica todo su color, y `dye`, qué colores de
 * sus paletas le han tocado. Con eso, mil piedras del mismo material comparten una textura y cada una sigue siendo distinta. null si su
 * dibujo es suyo de otra manera (tablas, partes) o si no es el mismo tono en todo él.
 */
export function pieceTone(id: string, slots: readonly Material[]): { tone: [number, number, number]; dye: string } | null {
  const rnd = idHash(id), all = slots.map((m) => (m.pieces ? wholeTone(m, rnd) : { tone: [1, 1, 1] as [number, number, number], dye: 0 }))
  const [first] = all
  return first && all.every((t) => t && t.tone.every((v, c) => Math.abs(v - first.tone[c]) < 1e-9)) ? { tone: first.tone, dye: all.map((t) => t!.dye).join() } : null
}

/** Una forma y lo que lleva puesto. */
export type Shape = {
  /** Cómo se llama: sale en los avisos, y de aquí sale su azar. */
  id: string
  /** La malla donde se calcula el dibujo, y sus triángulos. */
  mesh: PolyMesh
  tri: TriBuffers
  smooth: number
  /** Del espacio de la malla al del dibujo, que va en metros. */
  toTex: Mat4
  /** Sus UV, dos por esquina de cara. Solo se piden si algún material las usa. */
  uv?: () => Float32Array | null
  /** Sus marcas, un número por vértice. */
  mark?: (name: string) => Float32Array | null
  /** Lo que lleva pintado con ese nombre, por esquina de cara: cuatro números (un color) o dos (unas UV). */
  sheet?: (name: string) => { data: Float32Array; wide: 2 | 4 } | null
}

/** Lo que no va a funcionar de unos materiales en una forma (capas que nombran una región que no tiene, fotos que no están o que piden unas UV que no hay) y sus fotos. No prepara nada más: es lo único que hace falta al cambiar un material. */
export function shapeTrouble({ id, mesh, uv, mark, sheet }: Pick<Shape, "id" | "mesh" | "uv" | "mark" | "sheet">, slots: Material[]): { warnings: string[]; photos: Record<string, PhotoData> } {
  const warnings: string[] = [], photos: Record<string, PhotoData> = {}, used = photosOf(slots)
  for (const node of faceMaskNodes(slots)) {
    const layer = slots[node.slot].layers![node.layer], { any, error } = picked(mesh, node.sel)
    if (error !== undefined) {
      const regions = Object.keys(mesh.regionCounts())
      warnings.push(`La capa "${layer.name}" de "${slots[node.slot].id}" no hace nada en "${id}": ${error} Regiones de "${id}": ${regions.slice(0, 20).join(", ") || "(ninguna)"}.`)
    } else if (!any) warnings.push(`La capa "${layer.name}" de "${slots[node.slot].id}" no hace nada en "${id}": su selección de caras no casa con ninguna.`)
  }
  for (const p of used) if (p.project === "uv" && p.sheet && sheet?.(p.sheet)?.wide !== 2) warnings.push(`"${id}" no lleva el juego de UV "${p.sheet}": las fotos que lo piden se reparten solas.`)
  if (used.some((p) => p.project === "uv" && !p.sheet) && !uv?.()) warnings.push(`"${id}" no tiene UV: las fotos que las piden se reparten solas, desde los tres ejes. uv.unwrap o uv.project se las ponen.`)
  for (const name of tintsIn(slots).keys()) if (sheet?.(name)?.wide !== 4) warnings.push(`"${id}" no lleva pintado el color "${name}": la capa que lo usa no cambia el suyo. mesh.paint lo pone.`)
  for (const name of marksIn(slots)) if (!mark?.(name) && !channelOf(name, sheet)) warnings.push(`"${id}" no lleva la marca "${name}": lo que depende de ella no se ve. Las pone la operación que hace la malla (mesh.terrain) y se pierden si cambian sus caras.`)
  for (const p of used) {
    const key = photoKey(p.maps)
    if (photos[key]) continue
    try {
      photos[key] = loadShown(p)
    } catch (e) {
      const w = `La foto "${p.name ?? p.maps.color ?? "sin nombre"}" no se puede usar y se queda el color liso: ${(e as Error).message}.`
      if (!warnings.includes(w)) warnings.push(w)
    }
  }
  return { warnings, photos }
}

/** «color.r» como máscara: un canal de lo pintado. */
function channelOf(name: string, sheet: Shape["sheet"]): { data: Float32Array; channel: number } | null {
  const [, of, c] = /^(.+)\.([rgba])$/.exec(name) ?? [], s = of ? sheet?.(of) : null
  return s?.wide === 4 ? { data: s.data, channel: "rgba".indexOf(c) } : null
}
/** El mayor valor de cada canal de un color, y si alguno deja ver lo de debajo. */
const topOf = (data: Float32Array): number[] => kept(tallest, data, "", () => { const m = [0, 0, 0, 0]; for (let i = 0; i < data.length; i += 4) { for (let c = 0; c < 3; c++) if (data[i + c] > m[c]) m[c] = data[i + c]; if (data[i + 3] < 0.999) m[3] = 1 } return m })
const tallest: Kept<number[]> = derived()

/** Todo lo que el evaluador necesita. Ver TexPrep (src/tex/types.ts). `quick`: sin mirar los cantos, que es lo que más tarda (para un color medio). */
export function prepareShape({ id, mesh, tri, smooth, toTex, uv: unwrapped, mark, sheet }: Shape, slots: Material[], quick = false): TexPrep {
  const u = unitOf(toTex), { D, min, max } = metric(tri, u)
  const { warnings, photos } = shapeTrouble({ id, mesh, uv: unwrapped, mark, sheet }, slots)
  // Una máscara por triángulo para cada nodo { region } o { faces }
  const faceMasks = faceMaskNodes(slots).map((node) => faceMask(mesh, tri, node.sel))
  const width = maxEdgeWidth(slots, D)
  const edges = !(width > 0) || !mesh.nf ? null : quick ? buildEdgeField(mesh, { smooth, maxWidth: 0 }) : edgeField(mesh, u, smooth, width)
  const parts = slots.some((m) => m.pieces?.by === "parts") && mesh.nf ? looseParts(mesh, tri, u) : null
  let uv: Float32Array | null = null
  if (photosOf(slots).some((p) => p.project === "uv")) {
    const data = unwrapped?.()
    if (data) uv = kept(planes, tri, `${gid(data)}:${u.key}`, () => uvPlanes(mesh, tri, data, u.form))
  }
  const marks: Record<string, Uint32Array> = {}, tops: Record<string, readonly number[]> = {}, sheets: Record<string, Float32Array> = {}, dyed: number[] = []
  let at: Uint32Array | null = null
  const channel = (data: Float32Array, c: number, top: number): Uint32Array => kept(corneredMarks, tri, `${gid(data)} ${c} ${top}`, () => channelCorners(tri, (at ??= triangleCorners(mesh, tri)), data, 4, c, top))
  for (const name of marksIn(slots)) {
    const data = mark?.(name), own = data ? null : channelOf(name, sheet)
    if (data) (marks[name] = kept(corneredMarks, tri, `${gid(data)}`, () => markCorners(tri, data))), dyed.push(gid(data))
    else if (own) (marks[name] = channel(own.data, own.channel, 1)), dyed.push(gid(own.data))
  }
  for (const [name, alpha] of tintsIn(slots)) {
    const s = sheet?.(name)
    if (s?.wide !== 4) continue
    const top = (tops[name] = topOf(s.data))
    for (const c of alpha && top[3] ? [0, 1, 2, 3] : [0, 1, 2]) marks[tintMark(name, c)] = channel(s.data, c, c < 3 ? top[c] || 1 : 1)
    dyed.push(gid(s.data))
  }
  for (const p of photosOf(slots)) {
    const s = p.project === "uv" && p.sheet && !sheets[p.sheet] ? sheet?.(p.sheet) : null
    if (s?.wide === 2) (sheets[p.sheet!] = kept(planes, tri, `${gid(s.data)}:${u.key}`, () => uvPlanes(mesh, tri, s.data, u.form))), dyed.push(gid(s.data))
  }
  const rnd = idHash(id)
  // Cortado en piezas, cada objeto lleva sus propios tonos
  const kin = [gid(tri), u.key, slots.map(gid), Object.values(photos).map(gid), dyed, slots.some((m) => m.pieces) ? rnd : 0].join("|")
  const own = pieceTone(id, slots), like = own ? [gid(tri), u.key, slots.map(gid), Object.values(photos).map(gid), dyed].join("|") : kin
  return { slots, toTex, D, min, max, unit: { k: 1 / u.s, t: u.t }, faceMasks, edges, rnd, parts, photos, uv, marks, ...(Object.keys(tops).length ? { tops } : {}), ...(Object.keys(sheets).length ? { sheets } : {}), ...(dyed.length ? { spots: { P: tri.P, corner: tri.corner } } : {}), warnings, kin, like, tone: own?.tone ?? [1, 1, 1] }
}
