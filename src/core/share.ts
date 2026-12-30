// Lo igual, una sola vez. Las copias de una cosa comparten su malla mientras nadie las toque, y de eso viven el render, las
// vistas y el archivo: mil piedras pesan como una. Pero pintar diez copias, reflejarlas o abrir un proyecto antiguo daba a
// cada una la suya, igual a las demás. Aquí se busca si una malla (o una lista de pesos, o unas UV) ya existe y se usa esa.

import { type PolyMesh, integers, reals } from "../mesh/mesh.ts"
import type { Obj } from "./doc.ts"
import type { Morphs } from "./morph.ts"
import { reskin, weightsWait } from "../rig/rig.ts"
import { SHARED, isShared, shared } from "./shared.ts"

type List = ArrayLike<number> & ArrayBufferView
const real = new Float64Array(1), bits = new Int32Array(real.buffer)
const sums = new WeakMap<object, string>(), ids = new WeakMap<object, number>()
let count = 0

/** Una firma de la lista: su tamaño y una muestra de lo que lleva. Dos con la misma firma se comparan luego enteras. */
function sum(a: List): string {
  let key = sums.get(a)
  if (key !== undefined) return key
  const n = a.length, step = Math.max(1, Math.floor(n / 1024))
  let h = 0x811c9dc5
  for (let i = 0; i < n; i += step) {
    real[0] = a[i]
    h = Math.imul(h ^ bits[0], 0x01000193)
    h = Math.imul(h ^ (h >>> 15) ^ bits[1], 0x01000193)
  }
  sums.set(a, (key = `${a.constructor.name}:${n}:${h}`))
  return key
}
function same(a: List, b: List): boolean {
  if (a === b) return true
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
  return true
}
const prints = new WeakMap<PolyMesh, string>()
/** La firma de una malla: la de sus listas y sus regiones. */
function printOf(m: PolyMesh): string {
  let key = prints.get(m)
  if (key === undefined) prints.set(m, (key = `${m.lists().map(sum).join()}|${JSON.stringify(m.regions)}`))
  return key
}
/**
 * Para juntar mallas iguales: les da el mismo número si llevan lo mismo, y lo mismo en `more` (sus UV, su patrón) y en `also`. Que dos iguales sean además LA MISMA depende de
 * cómo se hayan hecho (una cuenta recordada devuelve la de antes, y otro hilo, otra): lo que contesta o deja una operación no puede salir de ahí.
 */
export function twins(): (m: PolyMesh, more?: readonly List[], also?: string) => number {
  const known = new Map<string, { m: PolyMesh; more: readonly List[]; n: number }[]>()
  let count = 0
  return (m, more = [], also = "") => {
    const key = more.length || also ? `${printOf(m)}|${more.map(sum).join()}|${also}` : printOf(m), near = known.get(key)
    const twin = near?.find((x) => (x.m === m || x.m.lists().every((l, i) => same(l, m.lists()[i]))) && x.more.every((l, i) => same(l, more[i])))
    if (twin) return twin.n
    if (near) near.push({ m, more, n: count })
    else known.set(key, [{ m, more, n: count }])
    return count++
  }
}
function idOf(a: object): number {
  let id = ids.get(a)
  if (id === undefined) ids.set(a, (id = ++count))
  return id
}

const common = <T extends List>(a: T): T => (a.byteLength < SHARED ? a : (shared(a as never) as T))
const withLists = (m: PolyMesh, lists: List[]): PolyMesh => (m.lists().every((l, i) => l === lists[i]) ? m : m.relisted(lists))
// Sujeta y no con un WeakRef: lo que mira uno no se suelta hasta que acaba la tarea, y un guion entero es una sola. Se quedaban vivas todas las versiones de cada malla
const moved = new WeakMap<PolyMesh, PolyMesh>()
/** Una malla con sus listas grandes en memoria compartida: siempre la misma para la misma. */
function inCommon(m: PolyMesh): PolyMesh {
  const known = moved.get(m)
  if (known) return known
  const own = withLists(m, m.lists().map(common))
  if (own !== m) moved.set(m, own)
  return own
}
/** Un componente recuerda cómo salió cada pieza: con las formas de las que hay ahora, si son las mismas. */
function madeWith(o: Obj, pass: (piece: Obj) => Obj): Obj {
  if (!o.component) return o
  let same = true
  const made = Object.fromEntries(Object.entries(o.component.made).map(([id, was]) => { const now = pass(was); same &&= now === was; return [id, now] }))
  return same ? o : { ...o, component: { ...o.component, made } }
}
/** Unas formas clave con sus listas pasadas por `list`. Las mismas, si no cambia ninguna. */
function keysWith(keys: Morphs["keys"], list: <T extends List>(l: T) => T): Morphs["keys"] {
  let same = true
  const own = Object.fromEntries(Object.entries(keys).map(([k, m]) => {
    const at = list(integers(m.at)), d = list(reals(m.d))
    same &&= at === m.at && d === m.d
    return [k, { ...m, at, d }]
  }))
  return same ? keys : own
}

/** Las mallas que ya comparten lo suyo desde un lote anterior. */
const settled = new WeakSet<PolyMesh>()

/** Lo que ya se conoce. */
export class Pool {
  private lists = new Map<string, List[]>()
  private known = new Set<object>()
  private meshes = new Map<string, PolyMesh>()

  /** La lista igual a esta que ya se conocía; si no hay ninguna, esta misma (en memoria compartida, si es grande), que queda apuntada. */
  list<T extends List>(a: T): T {
    if (this.known.has(a)) return a
    const key = sum(a), near = this.lists.get(key), twin = near?.find((b) => same(a, b))
    if (twin) return twin as T
    const own = common(a)
    sums.set(own, key)
    if (near) near.push(own)
    else this.lists.set(key, [own])
    this.known.add(own)
    return own
  }

  /** Lo mismo con una malla entera: sus vértices, sus caras, sus regiones y sus ranuras de material. */
  mesh(m: PolyMesh): PolyMesh {
    if (this.known.has(m)) return m
    // Una que ya pasó por aquí se queda con sus listas: quien la conoce la conoce a ella
    const lists = m.lists().map((l) => { const twin = this.list(l); return settled.has(m) ? l : twin }), key = `${lists.map(idOf).join()}|${JSON.stringify(m.regions)}`, twin = this.meshes.get(key)
    if (twin) return twin
    const own = withLists(m, lists)
    this.meshes.set(key, own)
    this.known.add(own)
    settled.add(own)
    return own
  }

  /** Y con unas formas clave. */
  keys(keys: Morphs["keys"]): Morphs["keys"] {
    if (this.known.has(keys)) return keys
    const own = keysWith(keys, (l) => this.list(l))
    this.known.add(own)
    return own
  }

  /** El objeto, con lo suyo cambiado por lo que ya se conocía igual. Si no cambia nada, el mismo. */
  object(whole: Obj): Obj {
    const o = madeWith(whole, (piece) => this.object(piece))
    if (!o.mesh) return o
    const mesh = this.mesh(o.mesh), uv = o.uv && this.list(o.uv.data), P = o.pattern && this.list(reals(o.pattern.P)), sk = o.skin, keys = o.morphs && this.keys(o.morphs.keys), marks = marksWith(o.marks, o.mesh, mesh, (l) => this.list(l)), sheets = sheetsWith(o.sheets, o.mesh, mesh, (l) => this.list(l))
    const has = sk && !weightsWait(sk) ? sk : undefined, idx = has && this.list(has.idx), w = has && this.list(has.w), mats = sk?.mats && this.list(sk.mats)
    if (mesh === o.mesh && uv === o.uv?.data && P === o.pattern?.P && idx === has?.idx && w === has?.w && mats === sk?.mats && keys === o.morphs?.keys && marks === o.marks && sheets === o.sheets) return o
    // Las UV y el patrón van con las caras de la malla: siguen valiendo para su gemela
    return {
      ...o,
      mesh,
      ...(o.uv ? { uv: { data: uv!, mesh: o.uv.mesh.FV === o.mesh.FV ? mesh : o.uv.mesh } } : {}),
      ...(marks ? { marks } : {}),
      ...(sheets ? { sheets } : {}),
      ...(o.pattern ? { pattern: { P: P!, FV: o.pattern.FV === o.mesh.FV ? mesh.FV : o.pattern.FV } } : {}),
      ...(o.morphs ? { morphs: { ...o.morphs, keys: keys!, mesh: o.morphs.mesh.FV === o.mesh.FV ? mesh : o.morphs.mesh } } : {}),
      ...(sk ? { skin: reskin(sk, { ...(has ? { idx: idx!, w: w! } : {}), ...(mats ? { mats } : {}) }) } : {}),
    }
  }
}

/** Unas marcas con sus listas cambiadas por otras iguales, para la gemela de su malla. Si no cambia nada, las mismas. */
function marksWith(marks: Obj["marks"], was: PolyMesh, now: PolyMesh, list: (l: Float32Array) => Float32Array): Obj["marks"] {
  if (!marks) return undefined
  const FV = marks.FV === was.FV ? now.FV : marks.FV, of = Object.fromEntries(Object.entries(marks.of).map(([k, l]) => [k, list(l)]))
  return FV === marks.FV && Object.entries(of).every(([k, l]) => l === marks.of[k]) ? marks : { FV, of }
}

/** Y lo mismo con lo que lleva pintado. */
function sheetsWith(sheets: Obj["sheets"], was: PolyMesh, now: PolyMesh, list: (l: Float32Array) => Float32Array): Obj["sheets"] {
  if (!sheets) return undefined
  const mesh = sheets.mesh.FV === was.FV ? now : sheets.mesh, of = Object.fromEntries(Object.entries(sheets.of).map(([k, s]) => { const data = list(s.data); return [k, data === s.data ? s : { ...s, data }] }))
  return mesh === sheets.mesh && Object.entries(of).every(([k, s]) => s === sheets.of[k]) ? sheets : { mesh, of }
}

/** Los objetos de `changed` que resultan llevar algo igual a lo de otro, ya compartiéndolo. */
export function shareEqual(objects: ReadonlyMap<string, Obj>, changed: ReadonlySet<string>): Obj[] {
  if (![...changed].some((id) => objects.get(id)?.mesh)) return []
  const pool = new Pool()
  // Primero lo que no se ha tocado: es lo que ya tiene cosas calculadas
  for (const o of objects.values()) if (!changed.has(o.id)) pool.object(o)
  const out: Obj[] = [], old = (id: string): number => +!settled.has(objects.get(id)?.mesh as PolyMesh)
  for (const id of [...changed].sort((a, b) => old(a) - old(b))) {
    const o = objects.get(id), shared = o && pool.object(o)
    if (shared && shared !== o) out.push(shared)
  }
  return out
}

/** Un objeto con sus listas grandes en memoria compartida, para que cruce a otro hilo sin copiarse. Si ya lo estaban, el mismo. */
export function inShared(whole: Obj): Obj {
  const o = madeWith(whole, inShared)
  if (!o.mesh) return o
  const { uv, pattern, skin: sk, morphs, marks, sheets } = o, has = sk && !weightsWait(sk) ? sk : undefined, big = (l: ArrayBufferView | undefined): boolean => !!l && l.byteLength >= SHARED && !isShared(l)
  if (!o.mesh.lists().some(big) && !Object.values(marks?.of ?? {}).some(big) && !Object.values(sheets?.of ?? {}).some((s) => big(s.data)) && !big(uv?.data) && !big(has?.idx) && !big(has?.w) && !big(sk?.mats) && !(pattern && big(reals(pattern.P))) && !(morphs && Object.values(morphs.keys).some((k) => big(integers(k.at)) || big(reals(k.d))))) return o
  const mesh = inCommon(o.mesh), now = (m: PolyMesh): PolyMesh => (m.FV === o.mesh!.FV ? mesh : m)
  return {
    ...o,
    mesh,
    ...(uv ? { uv: { data: common(uv.data), mesh: now(uv.mesh) } } : {}),
    ...(marks ? { marks: marksWith(marks, o.mesh, mesh, common) } : {}),
    ...(sheets ? { sheets: sheetsWith(sheets, o.mesh, mesh, common) } : {}),
    ...(pattern ? { pattern: { P: common(reals(pattern.P)), FV: pattern.FV === o.mesh.FV ? mesh.FV : pattern.FV } } : {}),
    ...(morphs ? { morphs: { ...morphs, keys: keysWith(morphs.keys, common), mesh: now(morphs.mesh) } } : {}),
    ...(sk ? { skin: reskin(sk, { ...(has ? { idx: common(has.idx), w: common(has.w) } : {}), ...(sk.mats ? { mats: common(sk.mats) } : {}) }) } : {}),
  }
}
