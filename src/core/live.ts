// Lo que un modificador sabe de otros objetos: la herramienta de una booleana, la curva que sigue, la superficie a la que se pega. Cada objeto
// guarda una foto de ellos (su forma y dónde están respecto a él) y su malla sale solo de ahí. Tras cada operación se comparan las fotos con
// los objetos y se repiten las que hayan cambiado: mover el taladro mueve el agujero. Como cada estado lleva sus fotos, deshacer no necesita
// nada especial.

import { boxValid, m4, rv } from "../math/vec.ts"
import { KultureError } from "./errors.ts"
import { type Obj, type State, DEFAULT_MATERIAL, children, descendants, evaluatedMesh, modifierTrouble, relativeMatrix, restMesh, worldBox, worldMatrix } from "./doc.ts"
import { type BoolTool, type Guide, type Modifier, type Onto, allLinks, editLinks, linksOf, regionsMade } from "./modifiers.ts"
import { railsOf } from "./motion.ts"
import type { PolyMesh } from "../mesh/mesh.ts"
import { globToRegExp } from "../mesh/select.ts"
import type { Tx } from "./ops.ts"
import { reparent } from "./tree.ts"

/** Las herramientas de las booleanas de unos modificadores. */
export const toolsOf = (mods: readonly Modifier[]): string[] => mods.flatMap((m) => (m.type === "boolean" ? m.tools.flatMap((t) => t.id ?? []) : []))
/** Todos los objetos de los que dependen unos modificadores. */
export const linkedTo = (mods: readonly Modifier[]): string[] => allLinks(mods).flatMap((l) => l.id ?? [])
/** Todo aquello de lo que sale la forma de algo: lo que miran sus modificadores, la curva por la que se hizo y lo que lee su guion. */
export const shapedBy = (o: Obj): string[] => [...(o.modifiers.length ? linkedTo(o.modifiers) : []), ...(o.source?.guide && !o.source.edited ? [o.source.guide.id] : []), ...(o.component?.reads.map((r) => r.id) ?? [])]

/** Qué herramientas usa cada objeto de un estado. */
export function liveTools(objects: ReadonlyMap<string, Obj>): Map<string, string[]> {
  const out = new Map<string, string[]>()
  for (const o of objects.values()) if (o.modifiers.some((m) => m.type === "boolean")) out.set(o.id, toolsOf(o.modifiers))
  return out
}
/** Un objeto del que depende otro, y si es la herramienta de una booleana. */
export type Linked = { id: string; tool: boolean }
const linked = (mods: readonly Modifier[]): Linked[] => mods.flatMap((m) => linksOf(m).flatMap((l) => (l.id ? { id: l.id, tool: m.type === "boolean" } : [])))
/** De quién depende cada objeto de un estado que dependa de alguno. */
export function liveLinks(objects: ReadonlyMap<string, Obj>): Map<string, Linked[]> {
  const out = new Map<string, Linked[]>()
  for (const o of objects.values()) if (o.modifiers.length && allLinks(o.modifiers).length) out.set(o.id, linked(o.modifiers))
  return out
}

/** Los mismos modificadores pendientes de otros objetos: los de la copia, o el que ha cambiado de nombre. */
export const remapLinks = (mods: readonly Modifier[], to: ReadonlyMap<string, string>): readonly Modifier[] => editLinks(mods, (t) => (t.id && to.has(t.id) ? { ...t, id: to.get(t.id)! } : t))

/** Los mismos modificadores sin depender de nadie: lo que hacían se queda como está. */
export const freezeLinks = (mods: readonly Modifier[]): readonly Modifier[] => editLinks(mods, (t) => (t.id ? { ...t, id: null } : t))

/** Los mismos modificadores cuando se pinta el objeto entero: van con él las paredes de lo que cortó una herramienta que ya no existe, y las caras nuevas que tenían su propio material. */
export const paintAll = (mods: readonly Modifier[]): readonly Modifier[] => {
  const plain = mods.some((m) => "slot" in m) ? mods.map((m): Modifier => { if (!("slot" in m)) return m; const { slot: _old, ...rest } = m; return rest as Modifier }) : mods
  return editLinks(plain, (t) => {
    if (t.id || !("slots" in t) || !t.slots) return t
    const { slots: _old, ...rest } = t
    return rest as typeof t
  })
}

/** La malla con la que corta una herramienta. Si sigue al mismo esqueleto que el objeto, la de reposo: la pose ya se la da él. */
export const toolMesh = (x: Obj, o: Obj): PolyMesh => (x.skin && x.skin.rig === o.skin?.rig ? restMesh(x) : evaluatedMesh(x))

const list = (ids: string[]): string => `${ids.slice(0, 8).map((id) => `"${id}"`).join(", ")}${ids.length > 8 ? ` y ${ids.length - 8} más` : ""}`

/**
 * Borra objetos que ya van dentro de otro (`into`). Lo que colgaba de ellos pasa a colgar de él, sin moverse del sitio, y se
 * cuenta. Las herramientas ocultas de sus propias booleanas se van con ellos. Devuelve lo que se ha borrado.
 */
export function absorb(tx: Tx, ids: readonly string[], into: string): string[] {
  const gone = [...ids], used = new Set([...liveTools(tx.objects)].flatMap(([id, tools]) => (gone.includes(id) ? [] : tools)))
  for (const id of gone) {
    const o = tx.obj(id), own = toolsOf(o.modifiers), moved = new Map<string, string[]>()
    for (const c of children(tx.state, id)) {
      if (gone.includes(c.id)) continue
      if (own.includes(c.id) && !c.visible && !used.has(c.id)) {
        gone.push(c.id)
        continue
      }
      let to: string | null = into
      // Quien lleva dentro al resultado no puede colgar de él
      if (c.id === into || descendants(tx.state, c.id).some((d) => d.id === into)) for (to = o.parent; to && gone.includes(to); ) to = tx.obj(to).parent
      reparent(tx, c.id, to)
      if (c.id !== into) moved.set(to ?? "", [...(moved.get(to ?? "") ?? []), c.id])
    }
    for (const [to, kids] of moved) tx.warnings.push(`${list(kids)} colgaba${kids.length > 1 ? "n" : ""} de "${id}", que ya no existe: ahora ${to ? `cuelga${kids.length > 1 ? "n" : ""} de "${to}"` : `está${kids.length > 1 ? "n sueltos" : " suelto"}`}.`)
  }
  return gone.flatMap((id) => (tx.objects.has(id) ? tx.remove(id) : []))
}

/** ¿Depende la forma de `id` de la de `of`, a través de sus modificadores? */
export function dependsOn(state: State, id: string, of: string, seen = new Set<string>()): boolean {
  if (id === of) return true
  if (seen.has(id)) return false
  seen.add(id)
  const o = state.objects.get(id)
  return !!o && linkedTo(o.modifiers).some((t) => dependsOn(state, t, of, seen))
}

const near = (a: readonly number[], b: readonly number[]): boolean => a.every((v, i) => Math.abs(v - b[i]) <= 1e-9 * (1 + Math.abs(v)))
function equal(a: ArrayLike<unknown>, b: ArrayLike<unknown>): boolean {
  if (a === b) return true
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
  return true
}
const alike = (a: PolyMesh, b: PolyMesh): boolean => a === b || (equal(a.P, b.P) && equal(a.FV, b.FV) && equal(a.FO, b.FO) && equal(a.FR, b.FR) && equal(a.FM, b.FM) && equal(a.regions, b.regions) && (a.soft === b.soft || (!!a.soft && !!b.soft && equal(a.soft, b.soft))))

/** Lo que cambia en un objeto al poner al día las fotos de los demás, o null si siguen valiendo. */
export function refreshed(state: State, o: Obj): { modifiers: readonly Modifier[]; materials?: string[] } | null {
  let stale = false
  // Los materiales de una herramienta van con sus caras, en ranuras detrás de las del objeto
  const wanted = (x: Obj, t: BoolTool): boolean => (x.materials.length ? t.slots?.length === x.materials.length && x.materials.every((m, i) => o.materials[t.slots![i]] === m) : !t.slots)
  let modifiers = editLinks(o.modifiers, <L extends BoolTool | Guide | Onto>(t: L): L => {
    if (!t.id) return t
    const x = state.objects.get(t.id)
    if ("curve" in t) {
      if (!x?.curve) return { ...t, id: null }
      const matrix = relativeMatrix(state, x, o)
      return x.curve === t.curve && near(t.matrix, matrix) ? t : { ...t, curve: x.curve, matrix }
    }
    if (!x?.mesh) return { ...t, id: null }
    const mesh = toolMesh(x, o), matrix = relativeMatrix(state, x, o)
    if ("prefix" in t && !wanted(x, t)) stale = true
    return alike(mesh, t.mesh) && near(t.matrix, matrix) && (!("prefix" in t) || t.smooth === x.smooth) ? t : { ...t, mesh, matrix, ...("prefix" in t ? { smooth: x.smooth } : {}) }
  })
  if (!stale) return modifiers === o.modifiers ? null : { modifiers }
  // Se rehacen las ranuras: primero las que usa su propia malla; luego, las de sus modificadores y las de las herramientas
  const own = o.mesh!.FM.reduce((a, s) => Math.max(a, s + 1), 1), materials = o.materials.length ? o.materials.slice(0, own) : [DEFAULT_MATERIAL.id]
  const slotOf = (id: string): number => {
    if (!materials.includes(id)) materials.push(id)
    return materials.indexOf(id)
  }
  modifiers = modifiers.map((m) => ("slot" in m && m.slot !== undefined ? { ...m, slot: slotOf(o.materials[m.slot] ?? DEFAULT_MATERIAL.id) } : m))
  modifiers = editLinks(modifiers, (t) => {
    if (!("prefix" in t)) return t
    const from = t.id ? state.objects.get(t.id)!.materials : t.slots?.map((s) => o.materials[s] ?? DEFAULT_MATERIAL.id)
    const { slots: _old, ...rest } = t
    return (from?.length ? { ...rest, slots: from.map(slotOf) } : rest) as typeof t
  })
  return { modifiers, materials }
}

/** Pone al día las fotos de todo un estado recién leído, primero las de aquellos de los que dependen otros. */
export function resolveLive(state: State & { objects: Map<string, Obj> }): void {
  const seen = new Set<string>(), visit = (id: string): void => {
    const o = state.objects.get(id)
    if (!o || seen.has(id)) return
    seen.add(id)
    for (const t of linkedTo(o.modifiers)) visit(t)
    const patch = o.modifiers.length ? refreshed(state, o) : null
    if (patch) state.objects.set(id, { ...o, ...patch })
  }
  for (const id of liveLinks(state.objects).keys()) visit(id)
}

/** Lo que se mueve por una curva de la escena sigue por ella si la curva cambia. */
function followRails(tx: Tx): void {
  for (const o of tx.objects.values()) if (railsOf(o.motion).length) {
    const P = o.parent ? worldMatrix(tx.state, tx.obj(o.parent)) : null
    let changed = false
    const moves = o.motion!.moves!.map((m) => {
      if (m.rail === undefined) return m
      const c = tx.objects.get(m.rail), frame = c?.curve && (P ? m4.mul(m4.invert(P), worldMatrix(tx.state, c)) : worldMatrix(tx.state, c))
      if (frame && c.curve === m.path && near(m.frame ?? m4.identity(), frame)) return m
      changed = true
      const { rail: _gone, ...rest } = m
      if (!frame) tx.warnings.push(`"${m.rail}" ya no existe: "${o.id}" sigue yendo por donde iba (movimiento «${m.name}»).`)
      return frame ? { ...m, path: c.curve!, frame } : rest
    })
    if (changed) tx.update(o.id, { motion: { ...o.motion!, moves } })
  }
}

/** Lo mismo tras una operación, contando lo que haya que contar. Devuelve si ha cambiado algo. */
export function refreshLive(tx: Tx): boolean {
  followRails(tx)
  const before = tx.live, live = liveLinks(tx.objects)
  if (!before.size && !live.size) return false
  let any = false
  const seen = new Set<string>(), visit = (id: string): void => {
    const o = tx.objects.get(id)
    if (!o || seen.has(id)) return
    seen.add(id)
    const all = linkedTo(o.modifiers)
    for (const t of all) visit(t)
    const patch = all.length ? refreshed(tx.state, o) : null
    if (!patch) return
    any = true
    tx.update(id, patch)
    const left = linkedTo(patch.modifiers)
    live.set(id, linked(patch.modifiers))
    for (const t of new Set(all)) if (!left.includes(t)) tx.warnings.push(`"${t}" ya no existe: lo que hacía en "${id}" se queda como estaba. Para quitarlo, modifier.remove.`)
  }
  for (const id of [...live.keys()]) visit(id)
  // La herramienta oculta de un objeto que ya lleva el corte en su malla no sirve para nada
  const used = new Set([...live.values()].flat().map((l) => l.id))
  for (const [id, tools] of before)
    for (const { id: t, tool } of tools) {
      const x = tx.objects.get(t)
      if (tool && x && !x.visible && x.parent === id && !used.has(t)) absorb(tx, [t], id)
    }
  tx.live = live
  return any
}

/** Lo que impide que se vea un modificador: un error, o el aviso de que alguna herramienta no llega. */
export function liveTrouble(state: State, o: Obj): { error?: KultureError; warning?: string } | null {
  const t = modifierTrouble(o)
  if (!t) return null
  const links = linksOf(o.modifiers[t.at]), nameOf = (i: number): string => { const l = links[i]; return l?.id ?? (l && "prefix" in l ? l.prefix : "lo que seguía") }
  if (t.error) return { error: new KultureError(t.error.code, t.error.message.replaceAll('"@"', `"${o.id}"`).replace(/"@\.(\d+)"/g, (_, i) => `"${nameOf(+i)}"`), t.error.details) }
  const gaps = t.idle!.map((i) => {
    const x = links[i].id ? state.objects.get(links[i].id!) : undefined, name = `"${nameOf(i)}"`
    if (!x) return name
    const a = worldBox(state, o), b = worldBox(state, x), gap = [0, 1, 2].map((k) => Math.max(0, b.min[k] - a.max[k], a.min[k] - b.max[k]))
    return boxValid(a) && boxValid(b) && gap.some((g) => g > 0) ? `${name} (está a ${JSON.stringify(rv(gap as [number, number, number]))} m por eje)` : name
  })
  return { warning: `${gaps.join(", ")} no toca${gaps.length > 1 ? "n" : ""} a "${o.id}": de momento no corta${gaps.length > 1 ? "n" : ""} nada.` }
}

/** Las regiones que solo existen en lo que hacen los modificadores de un objeto: cuál hace cada una y, si es de una booleana, con qué herramienta. */
export function addedRegions(o: Obj): Map<string, { at: number; mod: Modifier; tool?: BoolTool }> {
  const out = new Map<string, { at: number; mod: Modifier; tool?: BoolTool }>()
  if (o.mesh && o.modifiers.length) for (const [name, at] of regionsMade(o.mesh, o.modifiers, o.smooth)) {
    const mod = o.modifiers[at], tool = mod.type === "boolean" ? mod.tools.find((t) => name === t.prefix || name.startsWith(`${t.prefix}.`)) : undefined
    out.set(name, { at, mod, ...(tool ? { tool } : {}) })
  }
  return out
}

/** Hace una selección sobre la malla base de un objeto. Si pide una región que hacen sus modificadores, explica cómo llegar a ella. */
export function selecting<T>(o: Obj, select: () => T): T {
  try {
    return select()
  } catch (e) {
    const name = e instanceof KultureError && e.code === "bad_selection" ? e.details.received : undefined
    if (typeof name !== "string") throw e
    const re = name.includes("*") ? globToRegExp(name) : null, hit = [...addedRegions(o)].find(([r]) => (re ? re.test(r) : r === name))
    if (!hit) throw e
    const { tool, mod, at } = hit[1], target = JSON.stringify(o.id)
    throw new KultureError("bad_selection", `La región "${name}" la hace ${tool ? `la booleana viva de "${tool.id ?? tool.prefix}"` : `el modificador ${at} (${mod.type}) de "${o.id}"`}: no está en la malla base${tool ? ` de "${o.id}"` : ""}, que es la que se edita.`, {
      received: name,
      hint: `${tool?.id ? `Para darle material, píntaselo a la herramienta: material.assign { target: ${JSON.stringify(tool.id)} }. ` : PAINTED.includes(mod.type) ? `Para darle material: modifier.update { target: ${target}, index: ${at}, material }. ` : ""}Para matar sus cantos, pon un bisel detrás: modifier.add { target: ${target}, type: "bevel" }. Otros modificadores sí la ven, si van detrás. Para lo demás, hornea antes: modifier.apply { target: ${target} }.`,
    })
  }
}
/** Los que admiten un material para sus caras nuevas. */
export const PAINTED: readonly string[] = ["solidify", "bevel", "wire", "extrude", "inset", "imprint"]

/** Unos modificadores para guardarlos: de lo que está en la escena basta el nombre. */
export const savedModifiers = (mods: readonly Modifier[], mesh: (m: PolyMesh) => unknown): unknown[] =>
  editLinks(mods, (t): any => (t.id ? { id: t.id, ...("prefix" in t ? { prefix: t.prefix, slots: t.slots } : {}) } : "mesh" in t ? { ...t, mesh: mesh(t.mesh) } : t)) as unknown[]

/** Las mallas que van dentro de unos modificadores guardados: las de lo que ya no está en la escena. */
export const frozenMeshes = (mods: readonly Modifier[]): PolyMesh[] => allLinks(mods).flatMap((l) => (!l.id && "mesh" in l ? [l.mesh] : []))

/** Un dibujo contado en corto: de un trazado o de una lista larga, solo el principio. */
const brief = (x: unknown): unknown =>
  typeof x === "string" ? (x.length > 160 ? `${x.slice(0, 120)}… (${x.length} letras)` : x) : Array.isArray(x) ? (x.length > 16 ? [...x.slice(0, 8).map(brief), `… (${x.length} en total)`] : x.map(brief)) : x && typeof x === "object" ? Object.fromEntries(Object.entries(x).map(([k, v]) => [k, brief(v)])) : x
/** Los modificadores de un objeto contados en corto: sin las mallas, y con los nombres de los demás. */
export const describeModifiers = (o: Obj): unknown[] => o.modifiers.map((m) => {
  const carved = "relief" in m && m.relief ? { relief: undefined, sculpted: m.relief.map((r) => ({ level: r.level, verts: r.at.length })) } : {}
  const name = (l: BoolTool | Guide | Onto): string => l.id ?? `${"prefix" in l ? l.prefix : "lo que seguía"} (ya no existe)`, { slot, tools, along, onto, frame: _frame, drawing: _drawing, stamp: _stamp, outline, ...rest } = m as any
  return { ...rest, ...carved, ...(outline !== undefined ? { outline: brief(outline) } : {}), ...(tools ? { tools: tools.map(name) } : {}), ...(along ? { along: name(along) } : {}), ...(onto ? { onto: name(onto) } : {}), ...(slot !== undefined ? { material: o.materials[slot] ?? DEFAULT_MATERIAL.id } : {}) }
})
