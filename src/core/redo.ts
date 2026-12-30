// Repetir un guion (o un lote) sobre el mismo documento da lo mismo: se apunta cómo quedó todo y la segunda vez se pone, sin hacer nada. Es lo que pasa cuando
// una IA vuelve a construir una escena por pasos y solo ha cambiado uno: los de antes salen en un momento. A los de después, que parten de otra cosa, les
// queda lo que recuerde cada cuenta larga (core/memo.ts).
//
// La huella es la de lo que se pide, quién lo pide, el documento entero antes de empezar y el código del motor. Las versiones (`rev`) no entran: son números
// de esta ejecución, y al poner lo guardado se dan otras nuevas en el mismo orden. Lo que se mira fuera del documento (core/outside.ts) no se apunta.

import type { Material, Obj, State } from "./doc.ts"
import { nextRev } from "./ident.ts"
import { type Look, sameOutside } from "./outside.ts"
import { type Ink, type List, type Packed, Unfit, digest, fieldsOf, find, isKept, keep, later, nameFor, pack, printOfList, unpack, write } from "./memo.ts"
import { PolyMesh } from "../mesh/mesh.ts"

// ------------------------------------------------------------------ la huella de un documento

/** Un campo con un número de versión: el de un objeto o el de lo que mira un componente. */
const versioned = (o: object, key: string): boolean => (key === "rev" || key === "meshRev") && ("meshRev" in o || ("id" in o && "matrix" in o))
/** La firma de la forma de una piel puede llevar números de esta ejecución (los de las mallas de sus modificadores): en otra no diría lo mismo. */
const lasting = (o: Obj): void => { if (o.skin?.shape?.includes("#")) throw new Unfit("una piel con números de esta ejecución") }
type Mark = { print: string; meshes: PolyMesh[] }
const marks = new WeakMap<object, Mark>()
/** La de un objeto, un material o los ajustes de la escena: no cambian, se sustituyen. Con las mallas que lleva, en orden. */
function markOf(o: object, skip: (o: object, key: string) => boolean): Mark {
  let m = marks.get(o)
  if (!m) {
    const seen = new Map<object, number>(), print = digest((ink) => write(ink, o, true, seen, skip))
    marks.set(o, (m = { print, meshes: [...seen.keys()].filter((x) => x instanceof PolyMesh) }))
  }
  return m
}
/** Escribe un documento en una huella. Dos objetos con la misma malla no son lo mismo que dos con mallas iguales: hay operaciones que lo miran. */
function writeState(ink: Ink, state: State): void {
  const same = new Map<PolyMesh, number>(), { objects, materials, scene } = state
  ink.num(objects.size)
  for (const [id, o] of objects) {
    lasting(o)
    const { print, meshes } = markOf(o, versioned)
    ink.text(id)
    ink.text(print)
    for (const m of meshes) {
      if (!same.has(m)) same.set(m, same.size)
      ink.num(same.get(m)!)
    }
    // Un componente se rehace si lo que mira ya no es lo que miró
    for (const r of o.component?.reads ?? []) ink.tag(objects.get(r.id)?.rev === r.rev ? "=" : "x")
  }
  ink.num(materials.size)
  for (const [id, m] of materials) (ink.text(id), ink.text(markOf(m, (o, k) => o === m && k === "rev").print))
  ink.text(markOf(scene, () => false).print)
}

// ------------------------------------------------------------------ lo que ya está en el documento de partida

type Path = (string | number)[]
const NAMES: readonly string[] = ["P", "FO", "FV", "FR", "FM", "soft"]
const isPart = (v: unknown): v is object => typeof v === "object" && v !== null && !(Array.isArray(v) && v.length < 4)
/** Dónde está cada cosa de un documento, para no volver a guardarla: sus objetos, sus campos y las listas de sus mallas. */
function placesIn({ objects, materials, scene }: State): Map<object, Path> {
  const at = new Map<object, Path>(), add = (v: unknown, path: Path): v is object => isPart(v) && !at.has(v) && !!at.set(v, path)
  const lists = (m: PolyMesh, path: Path): void => { for (const k of NAMES) add(m[k as "P"], [...path, k]) }
  let i = 0
  for (const o of objects.values()) {
    const path: Path = ["o", i++]
    add(o, path)
    for (const [k, v] of Object.entries(o)) {
      if (!add(v, [...path, k])) continue
      if (v instanceof PolyMesh) lists(v, [...path, k])
      else if (!ArrayBuffer.isView(v) && !Array.isArray(v)) for (const [q, x] of fieldsOf(v)) if (add(x, [...path, k, q]) && x instanceof PolyMesh) lists(x, [...path, k, q])
    }
  }
  i = 0
  for (const m of materials.values()) add(m, ["m", i++])
  add(scene, ["s"])
  return at
}
const walk = (state: State): ((path: Path) => unknown) => {
  const roots: { [k: string]: unknown } = { o: [...state.objects.values()], m: [...state.materials.values()], s: state.scene }
  return (path) => path.reduce((v: any, k) => v?.[k], roots)
}

// ------------------------------------------------------------------ guardar y poner

/** Cómo quedó todo y qué se contestó. */
export type Outcome = {
  state: State
  touched: string[]
  removed: string[]
  materials: string[]
  scene: boolean
  ops: string[]
  /** Cómo se llama en el historial si no se dice. */
  label: string
  answer: Record<string, unknown>
}
type Kept = Omit<Outcome, "state"> & { objects: Obj[]; paints: Material[]; settings: State["scene"] }

/** Lo que se pide, en una huella: si nunca se ha pedido, no hace falta mirar el documento. */
const askedAs = (what: unknown): string | null => nameFor("pedido", (ink) => write(ink, what))
const nameOf = (what: unknown, from: State): string | null => nameFor("guion", (ink) => (write(ink, what), writeState(ink, from)))

const NOTHING: Packed = { info: { value: null, meshes: [], big: [], later: [] }, pools: { table: new Int32Array(0) }, bigs: [], meshes: [], bytes: 0 }

/** Cómo quedó esto mismo la última vez, partiendo de este mismo documento; o null. */
export function redone(what: unknown, from: State): Outcome | null {
  const asked = askedAs(what)
  if (!asked || !isKept(asked)) return null
  const name = nameOf(what, from)
  if (!name) return null
  // Las listas que ya están en el documento no se leen otra vez del disco
  let own: Map<string, List> | undefined
  const alive = (print: string): List | undefined => {
    if (!own) {
      own = new Map()
      for (const m of new Set([...from.objects.values()].flatMap((o) => (o.mesh ? [o.mesh] : [])))) for (const l of m.lists()) own.set(printOfList(l), l)
    }
    return own.get(print)
  }
  const got = find(name, alive)
  if (!got) return null
  const { revs, looks } = got.info as unknown as Extra
  if (!sameOutside(looks)) return null
  const fresh = new Map(revs.map((r) => [r, nextRev()])), known = walk(from)
  const { objects, paints, settings, ...rest } = unpack(got, { still: true, known, field: (v) => (v.b ? known(v.b) : fresh.get(v.n)) }) as Kept
  return { ...rest, state: { objects: new Map(objects.map((o) => [o.id, o])), materials: new Map(paints.map((m) => [m.id, m])), scene: settings } }
}

/** Lo que se apunta aparte: las versiones que salen, de menor a mayor, y lo que se miró fuera del documento. */
type Extra = { revs: number[]; looks: Look[] }

/** Apunta cómo ha quedado, para la próxima vez. No espera: se hace cuando el hilo descanse. */
export function remember(what: unknown, from: State, looks: Look[], { state, ...rest }: Outcome): void {
  later(() => {
    const name = nameOf(what, from), asked = askedAs(what)
    if (!name || !asked) return
    for (const [id, o] of [...state.objects, ...state.materials]) if (id !== o.id) return
    try {
      state.objects.forEach(lasting)
      const at = placesIn(from), base = new Map<number, Path>(), revs = new Set<number>()
      let i = 0
      for (const o of from.objects.values()) {
        if (!base.has(o.rev)) base.set(o.rev, ["o", i, "rev"])
        if (!base.has(o.meshRev)) base.set(o.meshRev, ["o", i, "meshRev"])
        i++
      }
      i = 0
      for (const m of from.materials.values()) {
        if (m.rev !== undefined && !base.has(m.rev)) base.set(m.rev, ["m", i, "rev"])
        i++
      }
      const paints = new Set<object>(state.materials.values()), whole: Kept = { ...rest, objects: [...state.objects.values()], paints: [...state.materials.values()], settings: state.scene }
      const p = pack(whole, {
        still: true,
        ref: (v) => at.get(v),
        field: (o, k, v) => {
          if (typeof v !== "number" || !(versioned(o, k) || (k === "rev" && paints.has(o)))) return undefined
          const b = base.get(v)
          if (b) return { $: "rev", b }
          revs.add(v)
          return { $: "rev", n: v }
        },
      })
      Object.assign(p.info, { revs: [...revs].sort((a, b) => a - b), looks } satisfies Extra)
      keep(name, p)
      keep(asked, NOTHING)
    } catch (e) {
      if (!(e instanceof Unfit)) throw e
    }
  })
}
