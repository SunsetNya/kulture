// Colecciones: maneras de ordenar la escena que no son de qué cuelga cada cosa. Un objeto puede estar en varias (son sus etiquetas), y con `#nombre` se elige
// lo de una en cualquier orden. Se encienden y se apagan: lo que está en una apagada no se ve, aunque esté también en otra encendida.

import { KultureError, suggest } from "./errors.ts"
import type { Obj, State } from "./doc.ts"

export type Collection = { readonly off?: true; /** Se ve al trabajar, pero no en los renders ni en los vídeos. */ readonly unshot?: true; readonly color?: string }
export type Collections = Readonly<Record<string, Collection>>

/** «muebles/salon» está dentro de «muebles». */
const inside = (tag: string, name: string): boolean => tag === name || (tag.length > name.length && tag.startsWith(name) && tag[name.length] === "/")
export const isIn = (o: Pick<Obj, "tags">, name: string): boolean => o.tags.some((t) => inside(t, name))

/** Las que hay, con cuántos objetos: las que se han hecho y las etiquetas que llevan los objetos. */
export function collectionsOf(state: State): Map<string, { objects: string[]; off: boolean; unshot?: true; color?: string }> {
  const out = new Map<string, { objects: string[]; off: boolean; unshot?: true; color?: string }>(), made = state.scene.collections ?? {}
  for (const [k, c] of Object.entries(made)) out.set(k, { objects: [], off: !!c.off, ...(c.unshot ? { unshot: true as const } : {}), ...(c.color ? { color: c.color } : {}) })
  for (const o of state.objects.values()) for (const t of o.tags) { let c = out.get(t); if (!c) out.set(t, (c = { objects: [], off: false })); c.objects.push(o.id) }
  return out
}

/**
 * Los objetos de `#muebles`; con `&`, los que están en todas (`#muebles & #madera`); con `|`, los que están en alguna, y con `!`, los que no (`#muebles & !#viejo`).
 * `&` ata más que `|`. De lo que cuelga de otro que también sale, solo el de arriba: ya lo lleva con él. null si el texto no es de colecciones.
 */
export function expandTags(text: string, objects: ReadonlyMap<string, Obj>): string[] | null {
  if (!/^\s*!?\s*#/.test(text)) return null
  const any = text.split("|").map((side) => side.split("&").map((p) => { const m = /^\s*(!?)\s*#\s*(.+?)\s*$/.exec(p); if (!m) throw new KultureError("bad_params", `No se entiende "${text}".`, { hint: 'Una colección se elige con "#muebles"; lo que está en las dos, "#muebles & #madera"; en una u otra, "#muebles | #madera"; y quitando otra, "#muebles & !#viejo". Sin paréntesis: & va antes que |.' }); return { not: !!m[1], name: m[2] } })), parts = any.flat(), all = [...objects.values()], known = new Set(all.flatMap((o) => o.tags))
  for (const { name, not } of parts) if (!not && ![...known].some((t) => inside(t, name))) throw new KultureError("not_found", `No hay nada en la colección "${name}".`, { hint: `Colecciones: ${[...known].slice(0, 40).map((t) => `#${t}`).join(", ") || "(ninguna: object.collect las hace)"}.${suggest(name, [...known])}`, example: { op: "object.collect", name, add: "*" } })
  const hit = new Set(all.filter((o) => any.some((side) => side.every(({ not, name }) => isIn(o, name) !== not))).map((o) => o.id))
  if (!hit.size) throw new KultureError("empty_selection", `Ningún objeto cumple "${text}".`)
  return [...hit].filter((id) => { for (let p = objects.get(id)!.parent, n = 0; p && n < 256; p = objects.get(p)?.parent ?? null, n++) if (hit.has(p)) return false; return true })
}

const shots = new WeakMap<State, State>()
/** La escena como sale en un render: sin lo de las colecciones apartadas de ellos. */
export function shotOf(state: State): State {
  const aside = Object.entries(state.scene.collections ?? {}).flatMap(([k, c]) => (c.unshot ? [k] : []))
  if (!aside.length) return state
  let out = shots.get(state)
  if (!out) shots.set(state, (out = { ...state, objects: new Map([...state.objects].map(([id, o]) => [id, !o.off && aside.some((k) => isIn(o, k)) ? { ...o, off: true } : o])) }))
  return out
}

/** Los objetos que cambian de verse o no por sus colecciones, con lo que les toca ahora; y con null, lo que cuelga de ellos: que se entere el visor. */
export function unsettled(state: State): Map<string, boolean | null> {
  const { collections = {}, only } = state.scene, dark = Object.keys(collections).filter((k) => collections[k].off), out = new Map<string, boolean | null>()
  let kept: Set<string> | null = null
  if (only?.length) {
    // Con «solo estas»: lo suyo, lo que cuelga de ello y los grupos que lo llevan. Las luces y las cámaras siguen
    kept = new Set()
    for (const o of state.objects.values()) {
      if (!only.some((n) => isIn(o, n))) continue
      for (let x: Obj | undefined = o, n = 0; x && n < 256; x = x.parent ? state.objects.get(x.parent) : undefined, n++) kept.add(x.id)
    }
    for (const o of state.objects.values()) for (let x: Obj | undefined = o, n = 0; x && n < 256; x = x.parent ? state.objects.get(x.parent) : undefined, n++) if (only.some((t) => isIn(x!, t))) { kept.add(o.id); break }
  }
  for (const o of state.objects.values()) {
    const off = dark.some((k) => isIn(o, k)) || (kept !== null && !kept.has(o.id) && o.kind !== "light" && o.kind !== "camera") 
    if (off !== !!o.off) out.set(o.id, off)
  }
  if (out.size) for (const o of state.objects.values()) if (!out.has(o.id)) for (let p = o.parent, n = 0; p && n < 256; p = state.objects.get(p)?.parent ?? null, n++) if (out.get(p) !== undefined && out.get(p) !== null) { out.set(o.id, null); break }
  return out
}
