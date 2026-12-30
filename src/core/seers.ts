// Qué ve cada objeto: la cámara, los rebotes mates, los reflejos, el vidrio, las sombras y el aire, cada uno por su lado; y los dos papeles que puede hacer
// en una imagen que se va a juntar con otra: recoger sombras sin salir, o recortar lo que tiene detrás. Lo que cuelga de algo hereda lo suyo, si no dice otra cosa.

import type { Obj, State } from "./doc.ts"
import { KultureError, suggest } from "./errors.ts"

/** Quién puede ver un objeto, en el orden de sus bits (T_HIDE en src/gpu/wgsl/face.wgsl). */
export const SEERS = { camera: "la cámara: si no, no sale en la imagen, pero sigue dando sombra, luz y reflejo", diffuse: "la luz que rebota en lo mate: si no, no la quita ni la tiñe", reflections: "los reflejos", glass: "lo que se ve a través del vidrio", shadows: "las sombras: si no, no da ninguna", air: "la luz que va por la niebla y el humo" } as const
export type Seer = keyof typeof SEERS
const NAMES = Object.keys(SEERS) as Seer[]
const ALIAS: Record<string, Seer> = {
  cam: "camera", view: "camera", render: "camera", primary: "camera", picture: "camera", image: "camera", indirect: "diffuse", gi: "diffuse", bounce: "diffuse", bounces: "diffuse", light: "diffuse", reflection: "reflections", glossy: "reflections", specular: "reflections", mirror: "reflections", mirrors: "reflections",
  transmission: "glass", refraction: "glass", refractions: "glass", shadow: "shadows", cast_shadow: "shadows", casts_shadow: "shadows", volume: "air", volume_scatter: "air", fog: "air", smoke: "air",
}
export type VisibleTo = { readonly [k in Seer]?: boolean }
/** Qué papel hace en la imagen: `catcher` solo recoge las sombras y los reflejos de lo demás; `holdout` deja un hueco. */
export type Role = "catcher" | "holdout"

const seer = (k: string): Seer => {
  const key = k.trim().toLowerCase().replace(/[\s-]+/g, "_").replace(/^visible_/, ""), hit = NAMES.includes(key as Seer) ? (key as Seer) : ALIAS[key]
  if (!hit) throw new KultureError("bad_params", `No hay nadie que se llame "${k}" que pueda ver un objeto.`, { path: "visibleTo", hint: `Son: ${NAMES.join(", ")}.${suggest(key, [...NAMES, ...Object.keys(ALIAS)])}`, example: { op: "object.set", target: "panel", visibleTo: { camera: false } } })
  return hit
}
/** Lee `visibleTo`: { camera: false } cambia solo eso; una lista, solo esos lo ven; "all" (o null), todos. undefined: como siempre. */
export function readVisibleTo(v: unknown, was: VisibleTo | undefined): VisibleTo | undefined {
  if (v === null || v === true || v === "all") return undefined
  if (v === false || v === "none") return Object.fromEntries(NAMES.map((k) => [k, false]))
  if (typeof v === "string" || Array.isArray(v)) {
    const only = new Set([v].flat().map((k) => seer(String(k))))
    return only.size === NAMES.length ? undefined : Object.fromEntries(NAMES.map((k) => [k, only.has(k)]))
  }
  if (typeof v !== "object") throw new KultureError("bad_params", "`visibleTo` dice quién lo ve.", { path: "visibleTo", received: v, hint: `{ camera: false } quita solo eso; ["reflections"] deja solo eso; "all" lo pone como siempre. Son: ${NAMES.join(", ")}.`, example: { op: "object.set", target: "panel", visibleTo: { camera: false } } })
  const out: Record<string, boolean> = { ...was }
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
    if (typeof x !== "boolean") throw new KultureError("bad_params", `En \`visibleTo\`, \`${k}\` es true o false.`, { path: `visibleTo.${k}`, received: x })
    out[seer(k)] = x
  }
  return Object.keys(out).length ? out : undefined
}

/** Lo que dice de un objeto él o, si no dice nada, lo más cercano de lo que cuelga. */
function told<T>(state: State, o: Obj, of: (o: Obj) => T | undefined): T | undefined {
  for (let x: Obj | undefined = o, n = 0; x && n < 256; x = x.parent ? state.objects.get(x.parent) : undefined, n++) {
    const v = of(x)
    if (v !== undefined) return v
  }
  return undefined
}
/** Quiénes no lo ven, un bit por cada uno. 0: lo ve todo el mundo. */
export function hiddenFrom(state: State, o: Obj): number {
  let bits = 0
  NAMES.forEach((k, i) => { if (told(state, o, (x) => x.visibleTo?.[k]) === false) bits |= 1 << i })
  return bits
}
export const roleOf = (state: State, o: Obj): Role | null => told(state, o, (x) => x.role) ?? null
/** Lo mismo, para contarlo: quiénes no lo ven y qué papel hace. Vacío si es como todo. */
export function describeSeers(state: State, o: Obj): { hiddenFrom?: Seer[]; role?: Role } {
  const hidden = hiddenFrom(state, o), role = roleOf(state, o)
  return { ...(hidden ? { hiddenFrom: NAMES.filter((_, i) => hidden & (1 << i)) } : {}), ...(role ? { role } : {}) }
}
/** Lo que la cámara no ve, con lo que queda a la vista: la escena como sale en una imagen, para lo que no traza rayos (look, ask). */
export function onCamera(state: State): { state: State; unseen: string[] } {
  // Casi nunca hay nada: sin tocar la escena, lo que ya estuviera calculado de ella sigue valiendo
  if (![...state.objects.values()].some((o) => o.visibleTo?.camera === false)) return { state, unseen: [] }
  const unseen = [...state.objects.values()].filter((o) => (o.kind === "mesh" || o.kind === "particles") && o.visible && hiddenFrom(state, o) & 1).map((o) => o.id), objects = new Map(state.objects)
  for (const id of unseen) objects.set(id, { ...objects.get(id)!, visible: false })
  return { state: { ...state, objects }, unseen }
}
