// Varios agentes en el mismo documento sin pisarse: reservar lo que cada uno lleva entre manos y deshacer solo lo propio.
//
// El documento sigue siendo de todos y su historial, uno. Una reserva protege unos objetos y lo que cuelga de ellos de los
// cambios de los demás; deshacer lo propio, cuando otro ha trabajado después, es un paso nuevo que devuelve a como estaban
// solo los objetos de aquel paso. Como los objetos son inmutables, «nadie lo ha tocado» es que sigue siendo el mismo.

import { type Document, type HistoryEntry, type Obj, type State } from "./doc.ts"
import { KultureError, suggest } from "./errors.ts"
import { idRanges } from "./families.ts"
import { linkedTo } from "./live.ts"
import { motionRefs, railsOf } from "./motion.ts"
import type { Tx } from "./ops.ts"
import type { SceneSettings } from "./scene.ts"

/** Sin dar señales durante este rato se da por ido a un agente: sus reservas se sueltan solas. */
export const AWAY = 15 * 60_000

const quoted = (ids: Iterable<string>, max = 6): string => {
  const all = idRanges(ids)
  return all.slice(0, max).map((id) => `"${id}"`).join(", ") + (all.length > max ? ` y ${all.length - max} más` : "")
}

// ------------------------------------------------------------------ reservas

/** Lo que se le pregunta a una reserva: ¿puede este agente cambiar esto? Lanza el error si no. */
export type Guard = (tx: Tx, changed: string[], removed: string[]) => void

/** Lo que lleva un agente, para comprobarlo en otro hilo. */
export type Held = { agent: string; ids: string[]; why?: string | undefined }

export class Claims {
  /** Agente → lo que lleva (los de más arriba) y para qué. */
  private held = new Map<string, { ids: Set<string>; why?: string | undefined }>()
  private doc = 0
  private here: (agent: string) => boolean
  private borrowed = false

  constructor(here: (agent: string) => boolean) {
    this.here = here
  }

  /** Quita lo que ya no cuenta: otro documento, agentes que se han ido y objetos que ya no existen (salvo que su dueño pueda rehacerlos). */
  private tidy(doc: Document): void {
    if (this.borrowed) return
    if (this.doc !== doc.uid) this.held.clear()
    this.doc = doc.uid
    for (const [agent, h] of this.held) {
      const lost = [...h.ids].filter((id) => !doc.state.objects.has(id))
      if (lost.length && !ownSteps(doc, agent).canRedo) for (const id of lost) h.ids.delete(id)
      if (!h.ids.size || !this.here(agent)) this.held.delete(agent)
    }
  }

  lent(doc: Document): Held[] {
    this.tidy(doc)
    return [...this.held].map(([agent, h]) => ({ agent, ids: [...h.ids], why: h.why }))
  }
  /** Las que presta el hilo principal valen tal cual: aquí no hay historial ni se sabe quién sigue. */
  borrow(list: Held[]): void {
    this.borrowed = true
    this.held = new Map(list.map(({ agent, ids, why }) => [agent, { ids: new Set(ids), why }]))
  }

  of(doc: Document, agent: string): string[] {
    this.tidy(doc)
    return idRanges([...(this.held.get(agent)?.ids ?? [])].filter((id) => doc.state.objects.has(id)))
  }
  /** Lo que llevan los demás. */
  others(doc: Document, agent?: string): { name: string; reserved: string[]; why?: string }[] {
    this.tidy(doc)
    return [...this.held.keys()].filter((name) => name !== agent).map((name) => ({ name, reserved: this.of(doc, name), ...(this.held.get(name)!.why ? { why: this.held.get(name)!.why! } : {}) })).filter((h) => h.reserved.length)
  }

  /** De quién es un objeto: él o algo de lo que cuelga está reservado. */
  private owner(objects: ReadonlyMap<string, Obj>, id: string, me: string): { agent: string; root: string } | null {
    for (let at: string | null | undefined = id, n = 0; at && n < 256; at = objects.get(at)?.parent, n++) for (const [agent, h] of this.held) if (agent !== me && h.ids.has(at)) return { agent, root: at }
    return null
  }

  take(doc: Document, agent: string, ids: string[], why?: string): void {
    this.tidy(doc)
    const { objects } = doc.state, asked = new Set(ids)
    for (const id of ids) {
      const o = this.owner(objects, id, agent)
      if (o) throw this.refusal(id, o, "reservarlo")
    }
    // Reservar un grupo reserva lo que lleva dentro: tampoco puede haber dentro nada de otro
    for (const [other, h] of this.held)
      if (other !== agent)
        for (const id of h.ids)
          for (let at = objects.get(id)?.parent, n = 0; at && n < 256; at = objects.get(at)?.parent, n++)
            if (asked.has(at)) throw new KultureError("reserved", `Dentro de "${at}" está "${id}", que tiene reservado «${other}».`, { path: "reserve", hint: "Reserva solo las piezas que vas a tocar." })
    const mine = this.held.get(agent) ?? { ids: new Set<string>() }
    for (const id of ids) mine.ids.add(id)
    // Con el grupo basta
    for (const id of mine.ids) for (let at = objects.get(id)?.parent, n = 0; at && n < 256; at = objects.get(at)?.parent, n++) if (mine.ids.has(at)) { mine.ids.delete(id); break }
    this.held.set(agent, why === undefined ? mine : { ...mine, why })
  }

  /** Suelta lo que se diga, o todo. */
  drop(doc: Document, agent: string, ids?: string[]): void {
    this.tidy(doc)
    const mine = this.held.get(agent)
    if (!mine || !ids) return void this.held.delete(agent)
    for (const id of ids)
      if (!mine.ids.delete(id)) throw new KultureError("no_effect", `No tienes reservado "${id}".`, { path: "release", hint: `Tienes ${quoted(mine.ids)}.${suggest(id, [...mine.ids])}` })
    if (!mine.ids.size) this.held.delete(agent)
  }

  private refusal(id: string, o: { agent: string; root: string }, what = "cambiarlo"): KultureError {
    const why = this.held.get(o.agent)?.why
    return new KultureError("reserved", `No puedes ${what}: "${id}" ${id === o.root ? "está" : `cuelga de "${o.root}",`} reservado por «${o.agent}»${why ? ` (${why})` : ""}.`, {
      hint: "Sigue con otra cosa, o trabaja en una copia tuya (object.duplicate). La reserva se suelta cuando acabe con ella, o sola si pasa un cuarto de hora sin hacer nada.",
    })
  }

  /** El vigilante de un lote de `agent`, o nada si nadie más tiene reservas. */
  guard(doc: Document, agent: string): Guard | undefined {
    if (!this.others(doc, agent).length) return undefined
    const base = doc.state.objects
    return (tx, changed, removed) => {
      for (const id of [...removed, ...changed]) {
        const o = this.owner(base, id, agent) ?? this.owner(tx.objects, id, agent)
        if (!o) continue
        if (tx.touched.has(id) || tx.removed.has(id)) throw this.refusal(id, o)
        const material = base.get(id)?.materials.find((m) => tx.materialsTouched.has(m))
        throw new KultureError("reserved", `El material "${material}" lo lleva "${id}", que tiene reservado «${o.agent}»: al cambiarlo cambiaría también su aspecto.`, { hint: "Crea el tuyo con material.create { name, base } y asígnalo a lo tuyo." })
      }
    }
  }

  /** Lo mismo para ir de un estado del historial a otro. */
  allow(doc: Document, agent: string, to: State): void {
    if (!this.others(doc, agent).length) return
    const now = doc.state.objects
    for (const id of new Set([...now.keys(), ...to.objects.keys()])) {
      const o = now.get(id) !== to.objects.get(id) && (this.owner(now, id, agent) ?? this.owner(to.objects, id, agent))
      if (o) throw this.refusal(id, o, "ir a ese paso")
    }
  }
}

// ------------------------------------------------------------------ deshacer lo propio

const refs = (o: Obj): (string | null | undefined)[] => [o.parent, o.skin?.rig, ...linkedTo(o.modifiers), ...motionRefs(o.motion), ...railsOf(o.motion), o.source?.guide?.id]

/** Lleva a `now` lo que cambia entre `from` y `to`, si nadie ha tocado eso mismo después. `clash`: lo que lo impide. */
export function carry(now: State, from: State, to: State): { state: State } | { clash: { id: string; kind: "objects" | "materials" | "scene"; needs?: string } } {
  const next = { objects: new Map(now.objects), materials: new Map(now.materials) }, gone = new Set<string>(), back = new Set<string>()
  for (const kind of ["objects", "materials"] as const) {
    const a = from[kind] as ReadonlyMap<string, unknown>, b = to[kind] as ReadonlyMap<string, unknown>, here = next[kind] as Map<string, unknown>
    for (const id of new Set([...a.keys(), ...b.keys()])) {
      if (a.get(id) === b.get(id)) continue
      if (here.get(id) !== a.get(id)) return { clash: { id, kind } }
      if (b.has(id)) here.set(id, b.get(id)), back.add(id)
      else here.delete(id), gone.add(id)
    }
  }
  // Que nada se quede colgando de algo que se va, ni vuelva algo sin aquello de lo que colgaba
  for (const o of next.objects.values()) {
    if (!gone.size && !back.has(o.id)) continue
    const lost = refs(o).find((id) => id && !next.objects.has(id) && (gone.has(id) || back.has(o.id))) ?? o.materials.find((id) => !next.materials.has(id))
    if (lost) return { clash: { id: o.id, kind: "objects", needs: lost } }
  }
  let scene = now.scene
  if (from.scene !== to.scene) {
    const a = from.scene as Record<string, unknown>, b = to.scene as Record<string, unknown>, merged = { ...now.scene } as Record<string, unknown>
    for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
      if (a[key] === b[key]) continue
      if (merged[key] !== a[key]) return { clash: { id: key, kind: "scene" } }
      if (key in b) merged[key] = b[key]
      else delete merged[key]
    }
    scene = merged as SceneSettings
  }
  if (scene.camera && gone.has(scene.camera)) scene = { ...scene, camera: to.scene.camera && next.objects.has(to.scene.camera) ? to.scene.camera : null } as SceneSettings
  return { state: { ...next, scene } }
}

/** Los pasos de un agente que se pueden deshacer (hechos) o rehacer (deshechos, sin nada suyo después), del más viejo al más nuevo. */
function own(doc: Document, agent: string): { done: number[]; undone: number[] } {
  const done: number[] = [], undone: number[] = [], index = new Map<number, number>()
  for (let i = 1; i <= doc.cursor; i++) {
    const e = doc.history[i]
    index.set(e.seq, i)
    if (e.agent !== agent) continue
    if (e.undoes !== undefined) {
      const at = index.get(e.undoes)
      if (at === undefined) continue // de un paso que ya se olvidó
      done.splice(done.indexOf(at), 1)
      undone.push(at)
    } else if (e.redoes !== undefined) {
      const at = index.get(e.redoes)
      if (at === undefined) continue
      undone.splice(undone.indexOf(at), 1)
      done.push(at)
    } else done.push(i), undone.splice(0)
  }
  return { done, undone }
}

/** Quién cambió algo por última vez después de un paso. */
function lastHand(doc: Document, clash: { id: string; kind: "objects" | "materials" | "scene" }, after: number): HistoryEntry | undefined {
  const value = (e: HistoryEntry): unknown => (clash.kind === "scene" ? (e.state.scene as Record<string, unknown>)[clash.id] : (e.state[clash.kind] as ReadonlyMap<string, unknown>).get(clash.id))
  for (let i = doc.cursor; i > after; i--) if (value(doc.history[i]) !== value(doc.history[i - 1])) return doc.history[i]
  return undefined
}

/**
 * Deshace (o rehace) el último paso de un agente. Si era lo último de todos, el historial retrocede y se puede rehacer; si otro
 * ha trabajado después, es un paso nuevo que solo devuelve lo que aquél cambió. `allow` decide si se puede ir a ese estado.
 */
export function stepOwn(doc: Document, agent: string, way: "undo" | "redo", allow: (to: State) => void): HistoryEntry {
  const { done, undone } = own(doc, agent), last = doc.history[doc.cursor], ahead = doc.history[doc.cursor + 1]
  const whose = way === "undo" ? (doc.cursor > 0 ? last : undefined) : ahead
  const nothing = () =>
    new KultureError("no_effect", `No tienes nada que ${way === "undo" ? "deshacer" : "rehacer"}.`, whose && whose.agent !== agent ? { hint: `Lo ${way === "undo" ? "último" : "siguiente"} es «${whose.label}», de «${whose.agent}». Con anyone: true se ${way === "undo" ? "deshace" : "rehace"} lo que toque, sea de quien sea.`, example: { action: way, anyone: true } } : {})
  if (way === "redo" && ahead) {
    if (ahead.agent !== agent) throw nothing()
    allow(ahead.state)
    doc.redo()
    return ahead
  }
  const at = way === "undo" ? done.at(-1) : undone.at(-1)
  if (at === undefined) throw nothing()
  const step = doc.history[at], before = doc.history[at - 1]
  if (way === "undo" && at === doc.cursor) {
    allow(before.state)
    doc.undo()
    return step
  }
  const r = way === "undo" ? carry(doc.state, step.state, before.state) : carry(doc.state, before.state, step.state), verb = way === "undo" ? "deshacer" : "rehacer"
  if ("clash" in r) {
    const { clash } = r, hand = lastHand(doc, clash, at), name = clash.kind === "scene" ? `el ajuste "${clash.id}" de la escena` : clash.kind === "materials" ? `el material "${clash.id}"` : `"${clash.id}"`
    throw new KultureError("conflict", `No se puede ${verb} «${step.label}» (paso ${step.seq}): ${clash.needs ? `${name} necesita "${clash.needs}"` : `después ${hand ? `«${hand.agent}» ` : "se "}cambió ${name}`}${hand && !clash.needs ? ` («${hand.label}», paso ${hand.seq})` : ""}.`, {
      hint: "Corrígelo con otra operación sobre lo que hay ahora. history { action: 'list' } dice quién hizo cada paso.",
    })
  }
  allow(r.state)
  doc.commit(r.state, `${way === "undo" ? "Deshacer" : "Rehacer"}: ${step.label}`, agent, [], way === "undo" ? { undoes: step.seq } : { redoes: step.seq })
  return step
}

/** ¿Le queda a este agente algo que deshacer o rehacer? */
export function ownSteps(doc: Document, agent: string): { canUndo: boolean; canRedo: boolean } {
  const { done, undone } = own(doc, agent), ahead = doc.history[doc.cursor + 1]
  return { canUndo: done.length > 0, canRedo: ahead ? ahead.agent === agent : undone.length > 0 }
}

/** Lo que otros han cambiado hace poco y este agente acaba de cambiar también, sin haberlo visto (él no lo había tocado desde entonces). */
export function crossed(doc: Document, agent: string, within = 5 * 60_000): string | undefined {
  const mine = doc.history[doc.cursor], before = doc.history[doc.cursor - 1]
  if (!before) return undefined
  const ids = [...mine.state.objects.keys(), ...before.state.objects.keys()].filter((id) => before.state.objects.has(id) && before.state.objects.get(id) !== mine.state.objects.get(id))
  if (!ids.length) return undefined
  const left = new Set(ids), hit = new Map<string, string[]>()
  for (let i = doc.cursor - 1; i > 0 && left.size && mine.time - doc.history[i].time < within; i--) {
    const e = doc.history[i], was = doc.history[i - 1].state.objects
    for (const id of left) {
      if (e.state.objects.get(id) === was.get(id)) continue
      left.delete(id)
      if (e.agent !== agent && e.agent !== "kulture") hit.set(e.agent, [...(hit.get(e.agent) ?? []), id])
    }
  }
  if (!hit.size) return undefined
  return `${[...hit].map(([who, list]) => `${quoted(list, 4)} lo cambió «${who}» hace poco`).join("; ")}: puede que siga con ello. session { reserve: [...] } evita que dos os piséis.`
}
