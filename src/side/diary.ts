// El diario de la sesión: mientras se trabaja, cada paso queda apuntado en el disco a la media décima de hacerlo (io/journal.ts). Si el programa se cierra de
// golpe, lo que no se había guardado sigue ahí, y al volver se ofrece. Lo lleva el servidor; un motor suelto, en un guion, no escribe nada.

import { existsSync, readdirSync, rmSync, statSync, utimesSync } from "node:fs"
import { join } from "node:path"
import { type Document, type State, weightOf } from "../core/doc.ts"
import { KultureError, suggest } from "../core/errors.ts"
import type { Kulture } from "../engine.ts"
import { type Card, Journal, cardOf, mark, sizeOf, stepsOf, touchedAt, written } from "../io/journal.ts"
import { sweep } from "../io/safe.ts"

/** Desde que se hace algo hasta que se apunta: lo justo para juntar lo que va seguido. */
const SOON = 250
/** Lo más que se escribe por segundo, de media: retocar una malla de un millón de caras no debe tener el disco ocupado. */
const PACE = 60e6
/** Desde lo que ocupan las formas de una escena, de varios pasos seguidos se apunta solo el último. */
const HEAVY = 50e6
/** Cada cuánto da señales de vida quien lo está escribiendo, y cuánto se espera sin ellas para darlo por muerto. */
const BEAT = 60_000, SILENT = 200_000
/** Cuánto se guarda lo que ya no se quiere, y cuánto pueden ocupar todos los diarios. */
const OLD = 14 * 864e5, ROOM = 3e9

const home = (root: string): string => join(root, ".kulture", "diario")
function living(pid: number, at: number): boolean {
  if (Date.now() - at > SILENT) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM"
  }
}

export type Lost = { readonly id: string; readonly dir: string; readonly card: Card }
/** Lo que se quedó sin guardar en sesiones que ya no están, lo más nuevo primero. `mine`: el de esta, que no cuenta. `all`: también lo ya recuperado o descartado. */
export function lostWork(root: string, mine?: string, all_ = false): Lost[] {
  const dir = home(root)
  if (!existsSync(dir)) return []
  const all: Lost[] = []
  for (const f of readdirSync(dir)) {
    const own = join(dir, f)
    if (own === mine || !statSync(own).isDirectory()) continue
    const card = cardOf(own)
    if (card && card.dirty && (all_ || !card.dropped) && card.steps && !living(card.pid, touchedAt(own))) all.push({ id: f, dir: own, card })
  }
  return all.sort((a, b) => b.card.at - a.card.at)
}
const ago = (t: number): string => { const m = Math.round((Date.now() - t) / 60_000); return m < 1 ? "hace un momento" : m < 90 ? `hace ${m} min` : m < 2880 ? `hace ${Math.round(m / 60)} h` : `hace ${Math.round(m / 1440)} días` }
/** Cómo se cuenta a una IA. */
export const told = ({ id, card }: Lost): Record<string, unknown> => ({ id, document: card.name, ...(card.file ? { file: card.file } : {}), when: ago(card.at), objects: card.objects, steps: card.steps, last: `${card.agent}: ${card.label}` })

/** Lo que se pide a io { action: "recover" }: qué diario abrir y en qué paso, o qué contestar. */
export function rescue(root: string, req: Record<string, any>, mine?: string): { id: string; dir: string; step?: number; card: Card } | { answer: Record<string, unknown> } {
  // Lo que ya se recuperó o se descartó no se ofrece, pero por su id se abre igual, en cualquiera de sus pasos
  const kept = lostWork(root, mine, true), all = kept.filter((l) => !l.card.dropped), old = kept.filter((l) => l.card.dropped), example = { action: "recover", id: (all[0] ?? old[0])?.id ?? "…" }
  const find = (id: unknown): Lost => {
    const own = kept.find((l) => l.id === id), same = own ? [own] : [...all, ...old].filter((l) => l.card.name === id)
    if (!same.length) throw new KultureError("not_found", `No hay nada sin guardar que se llame "${id}".`, { path: "id", hint: all.length ? `Hay: ${all.map((l) => `"${l.id}" (${l.card.name}, ${ago(l.card.at)})`).slice(0, 12).join(", ")}.${suggest(String(id), all.map((l) => l.card.name))}` : old.length ? `De lo ya recuperado o descartado quedan: ${old.map((l) => `"${l.id}" (${l.card.name}, ${ago(l.card.at)})`).slice(0, 12).join(", ")}.` : "No hay ningún trabajo por recuperar.", ...(kept.length ? { example } : {}) })
    return same[0]
  }
  if (req.drop !== undefined) {
    const gone = req.drop === true || req.drop === "all" ? all : [find(req.drop)]
    for (const l of gone) mark(l.dir, { dropped: true })
    return { answer: { ok: true, dropped: gone.map((l) => l.id), note: "Ya no se ofrecen. Por su id aún se pueden abrir; se borran solos a los catorce días." } }
  }
  if (!all.length && req.id === undefined) return { answer: { ok: true, pending: [], note: "No hay ningún trabajo sin guardar por recuperar.", ...(old.length ? { before: old.slice(0, 8).map((l) => told(l)), hint: "`before` es lo ya recuperado o descartado, que aún se puede abrir por su id.", example } : {}) } }
  if (req.id === undefined && (all.length > 1 || req.steps === true)) return { answer: { ok: true, pending: all.slice(0, 20).map((l) => told(l)), hint: "Di cuál con `id`. Con `step: -3`, tres pasos antes del último; con `steps: true` se ven los pasos de uno. `drop` quita de la lista lo que ya no se quiera.", example } }
  const one = req.id === undefined ? all[0] : find(req.id), steps = stepsOf(one.dir), last = steps.length
  if (req.steps === true) return { answer: { ok: true, ...told(one), pasos: steps.slice(-40).map((s) => ({ step: s.step, label: s.label, agent: s.agent, when: ago(s.at) })) } }
  if (req.step === undefined) return { id: one.id, dir: one.dir, card: { ...one.card, steps: last } }
  const step = req.step < 0 ? last + req.step : req.step
  if (!Number.isInteger(step) || step < 1 || step > last) throw new KultureError("bad_params", `\`step\` va de 1 a ${last} (${last > 1 ? `o de -1 a -${last - 1}: cuántos pasos antes del último` : "solo hay uno"}).`, { path: "step", received: req.step, example: { ...example, step: -1 } })
  return { id: one.id, dir: one.dir, step, card: { ...one.card, steps: last } }
}

export class Diary {
  private k: Kulture
  private now: Journal | null = null
  /** De qué documento es, y su último estado apuntado. */
  private doc: Document | null = null
  private last: State | null = null
  private dirty = false
  private timer: ReturnType<typeof setTimeout> | null = null
  private beat: ReturnType<typeof setInterval>
  private free = 0
  private count = 0
  private closed = false
  /** A qué agentes se les ha dicho ya que hay algo por recuperar. */
  private heard = new Set<string>()
  /** Lo que quedó sin guardar en otras sesiones. */
  waiting: Lost[]

  constructor(k: Kulture) {
    this.k = k
    this.waiting = lostWork(k.root)
    // Quien tenga el visor delante también se entera
    if (this.waiting.length) k.publish({ type: "file", agent: "kulture", label: `Hay trabajo sin guardar de otra sesión: «${this.waiting[0].card.name}»${this.waiting.length > 1 ? ` y ${this.waiting.length - 1} más` : ""}` })
    this.beat = setInterval(() => { const now = new Date(); if (this.now) try { utimesSync(join(this.now.dir, "sesion.json"), now, now) } catch {} }, BEAT)
    this.beat.unref()
    setTimeout(() => this.sweep(), 5000).unref()
  }

  /** Puede haber cambiado algo. */
  touch(): void {
    if (this.closed || this.timer || (this.k.doc === this.doc && this.k.doc.state === this.last && this.k.doc.isDirty() === this.dirty)) return
    this.timer = setTimeout(() => { this.timer = null; this.write() }, Math.max(SOON, this.free - performance.now()))
    this.timer.unref()
  }
  /** ¿Está ya en el disco todo lo hecho? */
  get upToDate(): boolean {
    return !this.timer && this.doc === this.k.doc && this.last === this.k.doc.state && !!this.now?.idle
  }
  /** Se acaba de guardar: lo de antes ya está a salvo, y lo que venga parte de ese archivo. */
  saved(): void {
    if (this.doc === this.k.doc) this.leave(true)
    this.touch()
  }

  /** Apunta cómo está el documento. */
  private write(): void {
    const { doc } = this.k, { state } = doc, dirty = doc.isDirty()
    if (this.doc !== doc) this.leave(true)
    if (this.now?.wasteful(weightOf(state))) this.leave(true)
    if (!this.now) {
      // Sin nada que perder no hace falta diario
      this.doc = doc
      this.last = state
      this.dirty = dirty
      if (!dirty) return
      const from = this.k.homes.get(doc), base = from?.state && statSync(from.file, { throwIfNoEntry: false })?.mtimeMs === from.stamp ? from : undefined, stamp = new Date().toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15)
      try {
        this.last = base?.state ?? null
        this.now = new Journal(join(home(this.k.root), `${stamp}-${process.pid}-${++this.count}`), base?.state ?? state, { v: 1, pid: process.pid, name: doc.name, steps: 0, objects: 0, label: "", agent: "", at: Date.now(), dirty: true }, base?.file)
      } catch {
        // Sin sitio o sin permiso: se trabaja igual, sin diario, y se vuelve a probar más tarde
        this.now = null
        this.free = performance.now() + 60_000
        return
      }
    }
    // Un paso por cada uno del historial, aunque hayan venido seguidos; con formas enormes, solo cómo queda
    const { history, cursor } = doc, known = history.findIndex((h) => h.state === this.last), from = known >= 0 ? known : history.findIndex((h) => h.seq === doc.savedSeq), first = from >= 0 && from < cursor && weightOf(state) < HEAVY ? from + 1 : cursor
    let bytes = 0
    for (let i = first; i <= cursor; i++) { const h = history[i]; bytes += this.now.keep(h.state, { seq: h.seq, label: h.label, agent: h.agent, name: doc.name, file: this.k.homes.get(doc)?.file, dirty }) }
    this.last = state
    this.dirty = dirty
    this.free = performance.now() + (1000 * bytes) / PACE
  }
  private leave(safe: boolean): void {
    const old = this.now
    this.now = null
    this.doc = null
    this.last = null
    if (old) void (safe ? old.discard() : old.close())
  }

  /** La carpeta del de ahora. */
  get dir(): string | undefined {
    return this.now?.dir
  }
  /** Lo que se quedó sin guardar y nadie ha recuperado: a cada agente se le dice una vez. */
  offer(agent: string, always = false): Record<string, unknown> | undefined {
    if (!this.waiting.length || (!always && this.heard.has(agent))) return undefined
    this.heard.add(agent)
    this.waiting = lostWork(this.k.root, this.dir)
    if (!this.waiting.length) return undefined
    return { message: `Hay trabajo sin guardar de una sesión que se cerró de golpe.`, pending: this.waiting.slice(0, 5).map((l) => told(l)), hint: "io { action: 'recover', id } lo abre; io { action: 'recover', drop: id } deja de ofrecerlo.", example: { action: "recover", id: this.waiting[0].id } }
  }
  /** Se ha recuperado (o descartado) algo: que se vuelva a mirar. */
  settledOne(dir?: string): void {
    if (dir) mark(dir, { dropped: true })
    this.waiting = lostWork(this.k.root, this.dir)
  }

  /** Borra lo que ya no hace falta: lo que se guardó, lo que nadie quiso y lo que no cabe. */
  private sweep(): void {
    // Y lo que un guardado cortado dejara a medias al lado de los proyectos
    for (const f of ["", "autoguardado", "renders"]) sweep(join(this.k.root, "proyectos", f))
    const dir = home(this.k.root)
    if (!existsSync(dir)) return
    const all = readdirSync(dir).map((f) => join(dir, f)).filter((d) => d !== this.dir).map((d) => ({ d, card: cardOf(d), at: touchedAt(d) })).filter(({ card, at }) => !card || !living(card.pid, at)).sort((a, b) => b.at - a.at)
    let sum = 0, kept = 0
    for (const { d, card, at } of all) {
      // Uno sin sesión puede ser de otro motor que está empezando
      if (!card && Date.now() - at < (written(d) ? OLD : 60_000)) continue
      if (card?.dirty && card.steps && !(card.dropped && Date.now() - at > OLD) && ((sum += sizeOf(d)) <= ROOM || kept < 2)) kept++
      else rmSync(d, { recursive: true, force: true, maxRetries: 2 })
    }
  }

  /** Escribe lo que falte y espera a que esté en el disco. */
  async flush(): Promise<void> {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    if (this.k.doc !== this.doc || this.k.doc.state !== this.last || this.k.doc.isDirty() !== this.dirty) this.write()
    await this.now?.settled()
  }
  /** Al cerrar bien: si todo estaba guardado no queda nada; si no, se ofrecerá la próxima vez. */
  async close(): Promise<void> {
    if (this.closed) return
    await this.flush()
    this.closed = true
    clearInterval(this.beat)
    const { now } = this
    this.now = null
    if (now) await (this.k.doc.isDirty() ? now.close() : now.discard())
  }
}
