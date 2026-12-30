// Un componente: un grupo hecho por un guion con parámetros, que se rehace cuando uno cambia. Aquí está lo que guarda y cómo se sabe qué se le ha
// cambiado después a mano. Ejecutar el guion es de src/ops/component.ts.

import type { Mat4 } from "../math/vec.ts"
import { type Material, type Obj, type State, descendants } from "./doc.ts"
import { modsKey } from "./modifiers.ts"
import { toldVolume } from "./scene.ts"
import type { PolyMesh } from "../mesh/mesh.ts"

/** Un parámetro: lo que vale si no se dice, entre qué números va o qué valores admite, y para qué sirve. */
export type Knob = { readonly default?: unknown; readonly min?: number; readonly max?: number; readonly options?: readonly unknown[]; readonly about?: string }
/** El guion con sus parámetros. Lo comparten todas las copias: cambiarlo las cambia todas. */
export type Recipe = { readonly id: string; readonly script: string; readonly params: Readonly<Record<string, Knob>>; readonly about?: string }

export type Component = {
  readonly recipe: Recipe
  /** Los que se han dado; los demás valen lo que diga la receta. */
  readonly args: Readonly<Record<string, unknown>>
  /** Cómo salió del guion cada pieza, por su id: comparada con cómo está ahora, dice qué se ha cambiado a mano. */
  readonly made: Readonly<Record<string, Obj>>
  /** Lo de fuera que mira el guion: qué versión era y dónde estaba respecto al componente. Si cambia, se rehace. */
  readonly reads: readonly { readonly id: string; readonly rev: number; readonly matrix: Mat4 }[]
  /** Los materiales que hizo el guion. */
  readonly paints: readonly string[]
  /** Por qué no se pudo rehacer la última vez: sigue como estaba. */
  readonly stale?: string
}

/** Lo que vale cada parámetro de un componente. */
export const valuesOf = (c: Pick<Component, "recipe" | "args">): Record<string, unknown> => ({ ...Object.fromEntries(Object.entries(c.recipe.params).flatMap(([k, v]) => (v.default === undefined ? [] : [[k, v.default]]))), ...c.args })

/** Lo que se puede volver a poner en una pieza rehecha: dónde está, cómo se ve y cómo se mueve. */
const LOOSE = ["t", "r", "s", "visible", "visibleTo", "role", "materials", "smooth", "tags", "motion", "light", "camera"] as const
const same = (a: unknown, b: unknown): boolean => a === b || JSON.stringify(a) === JSON.stringify(b)
const sameList = (a: ArrayLike<unknown>, b: ArrayLike<unknown>): boolean => { if (a.length !== b.length) return false; for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false; return true }
export const sameMesh = (a: PolyMesh | undefined, b: PolyMesh | undefined): boolean => a === b || (!!a && !!b && sameList(a.FV, b.FV) && sameList(a.FO, b.FO) && sameList(a.P, b.P) && sameList(a.FM, b.FM) && sameList(a.FR, b.FR) && sameList(a.regions, b.regions))
/** ¿Tienen dos objetos la misma forma, sin contar dónde están ni de qué material son? */
export const sameShape = (a: Obj, b: Obj): boolean => a.kind === b.kind && sameMesh(a.mesh, b.mesh) && modsKey(a.modifiers) === modsKey(b.modifiers) && same(a.curve, b.curve) && (a.volume === b.volume || same(toldVolume(a.volume), toldVolume(b.volume))) && same(a.clay, b.clay) && same(a.rig, b.rig) && same(a.morphs?.on, b.morphs?.on)

export type Handmade = {
  /** Lo que se le ha cambiado a cada pieza y se puede volver a poner. */
  patches: Map<string, Partial<Obj>>
  /** Piezas con la forma cambiada: al rehacerlas se perdería. */
  shapes: string[]
  /** Piezas quitadas o sacadas de él. */
  gone: string[]
  /** Lo que se ha colgado de él, o de sus piezas, sin ser suyo (solo lo de más arriba). */
  extra: Obj[]
}
/** Lo que se le ha hecho a mano a un componente desde que salió de su guion. */
export function handmade(o: Obj, inside: readonly Obj[]): Handmade {
  const { made } = o.component!, now = new Map(inside.map((x) => [x.id, x])), out: Handmade = { patches: new Map(), shapes: [], gone: Object.keys(made).filter((id) => !now.has(id)), extra: inside.filter((x) => !made[x.id] && (x.parent === o.id || !!made[x.parent!])) }
  for (const [id, was] of Object.entries(made)) {
    const is = now.get(id)
    if (!is) continue
    const patch = Object.fromEntries(LOOSE.flatMap((k) => (same(is[k], was[k]) ? [] : [[k, is[k]]])))
    if (Object.keys(patch).length) out.patches.set(id, patch)
    if (!sameShape(is, was)) out.shapes.push(id)
  }
  return out
}

const tell = (k: Knob): Record<string, unknown> => ({ ...(k.min !== undefined ? { min: k.min } : {}), ...(k.max !== undefined ? { max: k.max } : {}), ...(k.options ? { options: k.options } : {}), ...(k.about ? { about: k.about } : {}) })
/** Lo que se cuenta de un componente: cuánto vale cada parámetro y lo que se sabe de él, qué sigue y qué se le ha cambiado a mano. */
export function describeComponent(state: State, o: Obj): Record<string, unknown> {
  const c = o.component!, hand = handmade(o, descendants(state, o.id)), known = Object.entries(c.recipe.params).filter(([, k]) => Object.keys(tell(k)).length), touched = [...new Set([...hand.patches.keys(), ...hand.shapes, ...hand.gone])], same = siblings(state, c.recipe).length
  return {
    recipe: c.recipe.id, args: valuesOf(c), ...(c.recipe.about ? { about: c.recipe.about } : {}), ...(known.length ? { params: Object.fromEntries(known.map(([k, v]) => [k, tell(v)])) } : {}), pieces: Object.keys(c.made).length,
    ...(same > 1 ? { copies: same } : {}), ...(c.reads.length ? { follows: c.reads.map((r) => r.id) } : {}), ...(touched.length ? { byHand: touched } : {}), ...(c.stale ? { stale: c.stale } : {}),
  }
}

/** El mismo componente cuando unos objetos pasan a llamarse de otra manera: al copiarlo o al cambiar de nombre a algo. */
export function remapComponent(c: Component, to: ReadonlyMap<string, string>): Component {
  const name = (id: string): string => to.get(id) ?? id, reads = new Set(c.reads.map((r) => r.id))
  if (![...Object.keys(c.made), ...Object.values(c.made).map((o) => o.parent ?? ""), ...reads].some((id) => to.has(id))) return c
  return {
    ...c, reads: c.reads.map((r) => ({ ...r, id: name(r.id) })),
    made: Object.fromEntries(Object.entries(c.made).map(([id, o]) => [name(id), { ...o, id: name(id), parent: o.parent && name(o.parent) }])),
    // Un parámetro que dice qué objeto mira
    args: Object.fromEntries(Object.entries(valuesOf(c)).flatMap(([k, v]) => (typeof v === "string" && reads.has(v) && to.has(v) ? [[k, to.get(v)!]] : k in c.args ? [[k, c.args[k]]] : []))),
  }
}

/** ¿Es el mismo material, se llame como se llame? */
export const samePaint = (a: Material, b: Material): boolean => { const { id: _a, name: _b, rev: _c, ...x } = a, { id: _d, name: _e, rev: _f, ...y } = b; return same(x, y) }

/** El componente del que es pieza un objeto, si lo es de alguno. */
export function ownerOf(state: State, o: Obj): Obj | null {
  for (let up = o.parent ? state.objects.get(o.parent) : undefined, n = 0; up && n < 256; up = up.parent ? state.objects.get(up.parent) : undefined, n++) if (up.component?.made[o.id]) return up
  return null
}
/** Los otros componentes hechos con la misma receta. */
export const siblings = (state: State, recipe: Recipe): Obj[] => [...state.objects.values()].filter((o) => o.component?.recipe.id === recipe.id)
