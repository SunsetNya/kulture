// Muchas copias, en una sola línea. Repartir trescientas piedras no puede costar trescientas líneas de respuesta: una IA
// las paga leyéndolas y no le dicen nada. Las copias de una misma cosa se cuentan juntas, con sus ids como un rango
// («piedra.2..300»), y ese rango (o «piedra.*») vale después allí donde una operación admite una lista de objetos.

import { globToRegExp } from "../mesh/select.ts"
import { type Obj, formOf, isShown } from "./doc.ts"
import type { State } from "./doc.ts"
import { KultureError, suggest } from "./errors.ts"
import { expandTags } from "./collections.ts"
import { gid } from "./ident.ts"
import { toldVolume } from "./scene.ts"
import { twins } from "./share.ts"

/** Copias a partir de las que se cuentan juntas. */
export const MANY = 8

/** Un id y su número: "piedra.12" → ["piedra", 12]. Sin número (o con ceros delante, que se perderían), cuenta como el primero. */
function numbered(id: string): [string, number] {
  const m = /^(.+)\.([1-9]\d*)$/.exec(id)
  return m ? [m[1], Number(m[2])] : [id, 1]
}

/** Una lista de ids, con los seguidos juntos: ["a", "a.2", "a.3", "a.4", "b"] → ["a", "a.2..4", "b"]. */
export function idRanges(ids: Iterable<string>): string[] {
  const series = new Map<string, number[]>(), order: string[] = []
  for (const id of ids) {
    const [base, n] = numbered(id), key = n > 1 ? `${base}.` : id
    if (!series.has(key)) {
      series.set(key, [])
      order.push(key)
    }
    if (n > 1) series.get(key)!.push(n)
  }
  return order.flatMap((key) => {
    const list = series.get(key)!.sort((a, b) => a - b), out: string[] = []
    if (!list.length) return [key]
    for (let i = 0; i < list.length; ) {
      let j = i
      while (j + 1 < list.length && list[j + 1] === list[j] + 1) j++
      if (j - i >= 2) out.push(`${key}${list[i]}..${list[j]}`)
      else for (let k = i; k <= j; k++) out.push(`${key}${list[k]}`)
      i = j + 1
    }
    return out
  })
}

/** Los objetos que abarca un rango («piedra.2..300»), un comodín («piedra.*») o una colección («#muebles»). `null` si el texto no es nada de eso. */
export function expandIds(text: string, objects: ReadonlyMap<string, Obj>): string[] | null {
  if (typeof text !== "string" || objects.has(text)) return null
  const tagged = expandTags(text, objects)
  if (tagged) return tagged
  const range = /^(.+)\.(\d+)\.\.(\d+)$/.exec(text), ids = [...objects.keys()]
  let hit: string[]
  if (range) {
    const [a, b] = [Number(range[2]), Number(range[3])]
    hit = ids.filter((id) => {
      const [base, n] = numbered(id)
      return base === range[1] && n >= a && n <= b && id !== base
    })
  } else if (text.includes("*")) {
    const re = globToRegExp(text)
    hit = ids.filter((id) => re.test(id))
    // Un grupo no cuenta si también salen sus piezas: «piedra.*» son las piedras, no además el montón que las lleva
    const holders = new Set<string>()
    for (const id of hit) for (let p = objects.get(id)!.parent, n = 0; p && n < 256; p = objects.get(p)?.parent ?? null, n++) holders.add(p)
    hit = hit.filter((id) => objects.get(id)!.kind !== "empty" || !holders.has(id))
  } else return null
  if (!hit.length) {
    const near = range ? range[1] : text.replaceAll("*", "")
    throw new KultureError("not_found", `Ningún objeto se llama "${text}".`, { hint: `Vale un rango ("piedra.2..300") o un comodín ("piedra.*"). Objetos: ${idRanges(ids).slice(0, 30).join(", ") || "(ninguno)"}.${suggest(near, ids)}` })
  }
  return hit
}

/**
 * Junta en grupos las copias de una lista de objetos, en el orden en que aparecen: misma forma, mismo nombre con otro número
 * y colgadas del mismo sitio. `key` separa además por lo que haga falta. Los que no llegan a MANY van cada uno por su lado.
 */
export function families<T extends { o: Obj }>(state: State, list: T[], key: (x: T) => string = () => ""): T[][] {
  const shapes = new Map<string, number>(), groups = new Map<string, T[]>(), twin = twins()
  for (const x of list) {
    // Qué forma tiene, sin hacerla: posar cien prendas solo para saber si dos son iguales era casi todo lo que tardaba en contestar
    const { o } = x, form = o.kind === "mesh" && o.mesh ? formOf(o) : null, shape = form && form === String(gid(o.mesh!)) ? `igual ${twin(o.mesh!)}` : form
    if (shape && !shapes.has(shape)) shapes.set(shape, shapes.size)
    const k = JSON.stringify([numbered(o.id)[0], o.kind, o.parent && numbered(o.parent)[0], shape && shapes.get(shape), o.modifiers.map((m) => m.type), o.light, toldVolume(o.volume), o.curve, o.camera, isShown(state, o), key(x)])
    const g = groups.get(k)
    if (g) g.push(x)
    else groups.set(k, [x])
  }
  const out: T[][] = [], done = new Set<T[]>()
  const of = new Map<T, T[]>()
  for (const g of groups.values()) for (const x of g) of.set(x, g)
  for (const x of list) {
    const g = of.get(x)!
    if (g.length < MANY) out.push([x])
    else if (!done.has(g)) {
      done.add(g)
      out.push(g)
    }
  }
  return out
}

/** Cómo llamar a un montón en un rótulo: sus ids o, si están salteados, el nombre que comparten y cuántos son. */
export function callThem(ids: string[]): string {
  const ranges = idRanges(ids)
  return ranges.length <= 3 ? ranges.join(", ") : `${numbered(ids[0])[0]}* (${ids.length})`
}

/** Cuáles de un montón: sus ids o, si están demasiado salteados para decirlo corto, cuántos y de cuáles. */
export function whichOf(ids: Iterable<string>, family: Iterable<string>): string[] | string {
  const list = [...ids], ranges = idRanges(list)
  return ranges.length <= 12 ? ranges : `${list.length} de ${idRanges(family).join(", ")}`
}

/** Dónde cae algo en una imagen: el recuadro que ocupa y cuántos píxeles se le ven. */
export type Spot = { id: string; px: [number, number, number, number]; pixels: number }

/**
 * Lo que se ve en una imagen, de más a menos a la vista y con las copias juntas. `max`: líneas como mucho. `unseen`: lo que
 * cae dentro de la imagen (pixels 0) y no se ve; de un montón de copias basta con saber cuántas se ven. `among`: lo que se ha
 * dibujado, si no es todo (las copias que se han quitado de en medio no cuentan).
 */
export function spotLines(state: State, spots: Spot[], max: number, among: Iterable<Obj> = state.objects.values()): { objects: Record<string, unknown>[]; more?: string; unseen: string[] } {
  const at = new Map(spots.map((s) => [s.id, s])), lines: { count: number; pixels: number; line: Record<string, unknown> }[] = [], unseen: string[] = []
  for (const g of families(state, [...among].map((o) => ({ o })))) {
    const here = g.flatMap(({ o }) => at.get(o.id) ?? []), seen = here.filter((s) => s.pixels > 0), pixels = seen.reduce((n, s) => n + s.pixels, 0)
    if (!here.length) continue
    if (!seen.length) unseen.push(...here.map((s) => s.id))
    else if (g.length === 1) lines.push({ count: 1, pixels, line: { id: here[0].id, px: here[0].px, pixels } })
    else {
      const side = (k: number, f: typeof Math.min) => seen.reduce((v, s) => f(v, s.px[k]), seen[0].px[k])
      lines.push({ count: seen.length, pixels, line: { ids: idRanges(g.map(({ o }) => o.id)), copies: g.length, visible: seen.length, px: [side(0, Math.min), side(1, Math.min), side(2, Math.max), side(3, Math.max)], pixels } })
    }
  }
  lines.sort((a, b) => b.pixels - a.pixels)
  const left = lines.slice(max).reduce((n, l) => n + l.count, 0), hidden = idRanges(unseen)
  return { objects: lines.slice(0, max).map((l) => l.line), ...(left ? { more: `Otros ${left} ocupan menos.` } : {}), unseen: hidden.length > 40 ? [...hidden.slice(0, 40), `… (${unseen.length} en total)`] : hidden }
}
