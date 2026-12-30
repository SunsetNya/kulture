// Los ayudantes: hilos aparte, cada uno con su motor. Hacen lo que tarda (un guion, una imagen, una pregunta larga) con el
// documento tal como estaba al pedírselo, y el hilo principal queda libre. Cada uno guarda su espejo del documento (mirror.ts):
// lo que ya tiene no se le vuelve a mandar.
//
// Los corrientes hacen un encargo cada vez. Lo ligero (medir, los datos del visor) tiene sitio propio: no espera a que acabe lo
// pesado. El del render es otro, siempre el mismo: lleva la tarjeta gráfica y puede tener varias esperas a la vez.

import { availableParallelism } from "node:os"
import type { Worker } from "node:worker_threads"
import { listenIn, standUp } from "../core/common.ts"
import { KultureError } from "../core/errors.ts"
import { stayBusy, tidySoon } from "../core/manners.ts"
import { dismiss } from "../core/threads.ts"
import { Kulture } from "../engine.ts"
import { ROOM, helperThread, takeTurns } from "./early.ts"
import { CHORES, type Overheard, overhear } from "./chores.ts"
import { Link, type Wire } from "./link.ts"
import { Stuck } from "./mirror.ts"
import { hostCrew } from "./pool.ts"

/**
 * Un encargo: qué hacer, sus datos (se copian) y lo que lleva del documento (solo viaja lo que allí falte). `light`: va por el
 * sitio de lo ligero. `first`: por delante de lo que no lo sea (una pregunta de una IA, antes que las formas que pide el visor).
 */
export type Task = { action: string; data?: unknown; doc?: unknown; light?: boolean; first?: boolean }
/** Lo que contesta el ayudante, o lo que va contando. */
export type Word = { value: any; doc: any }
export type Order = { id: number; action: string; data: any }
export type Reply = { id: number; kind: "note" | "done" | "failed" | "event"; value: unknown }

/** Cuántos encargos pesados a la vez: cada ayudante guarda su copia de lo que mira. */
const MOST = Math.max(1, Math.min(3, Math.floor(availableParallelism() / 4)))
/** Los que se arrancan de entrada: cuesta medio segundo, y mientras el primero trabaja alguien pregunta o mira el visor. */
const READY = Math.min(2, MOST)
/** Con más encargos ligeros esperando que estos (el visor, que abre una escena de mil formas), se hacen de dos en dos. */
const CROWD = 8
/** El del render suelta lo calculado a la vez que los demás, pero guarda su último trabajo (se puede volver a revelar) unos ratos más. */
const NAPS = 8
/** Si solo ha preparado la tarjeta y nadie ha pedido un render, se va antes: con ella abierta son ciento cincuenta megas. Vuelve a prepararla en cuanto alguien trabaje. */
const IDLE_NAPS = 2
/** Con qué resto numera sus versiones el del render (core/ident.ts): los corrientes usan los de antes. */
const EASEL = 7

type Job = { task: Task; note: (w: Word) => void; done: (w: Word) => void; fail: (e: unknown) => void }
const breath = (): Promise<void> => new Promise((r) => setImmediate(r))
let orders = 0

/** Un ayudante, visto desde el hilo principal. */
class Helper {
  readonly slot: number
  readonly jobs = new Map<number, Job>()
  light = false
  gone = false
  rest?: ReturnType<typeof setTimeout> | undefined
  private worker: Worker
  private link: Link<Order, Reply>
  private turns: Int32Array
  private sending: Promise<void> = Promise.resolve()
  private on: { free: () => void; lost: () => void; event: (o: Overheard) => void }

  constructor(root: string, slot: number, turns: Int32Array, on: Helper["on"]) {
    this.slot = slot
    this.turns = turns
    this.on = on
    this.worker = helperThread(root, slot, turns)
    this.link = new Link(this.worker)
    this.worker.on("message", (m: Wire) => {
      // Despedido, puede estar acabando lo último: ya no es de nadie
      if (this.gone) return
      try {
        const got = this.link.receive(m)
        if (got) this.hear(got.body, got.doc)
      } catch (e) {
        this.lost((e as Error).message)
      }
    })
    this.worker.on("messageerror", (e) => this.lost(e.message))
    this.worker.on("error", (e) => this.lost((e as Error).message))
    this.worker.on("exit", (code) => this.lost(`salió con ${code}`))
  }

  private hear({ id, kind, value }: Reply, doc: unknown): void {
    if (kind === "event") return this.on.event(value as Overheard)
    const job = this.jobs.get(id)
    if (!job) return
    if (kind === "note") return job.note({ value, doc })
    this.finish(id)
    if (kind === "done") return job.done({ value, doc })
    const e = value as { stuck: true } | { crash: string } | { code: string; message: string; details: Record<string, unknown> }
    job.fail("stuck" in e ? new Stuck("lo que ha hecho") : "crash" in e ? new Error(e.crash) : new KultureError(e.code, e.message, e.details))
  }

  private lost(why: string): void {
    if (this.gone) return
    void this.dismiss()
    for (const job of this.jobs.values()) job.fail(new KultureError("internal", `El hilo que lo estaba haciendo se ha parado: ${why}.`, { hint: "La escena no ha cambiado. Vuelve a pedirlo; si se repite, pide menos cosas de una vez." }))
    this.jobs.clear()
    this.on.lost()
  }

  give(job: Job, using: () => unknown[]): void {
    const id = ++orders, { action, data, doc } = job.task
    this.jobs.set(id, job)
    this.worker.ref()
    stayBusy()
    // De uno en uno: lo que un mensaje da por sabido tiene que haber salido antes
    this.sending = this.sending.then(async () => {
      try {
        for (const _ of this.link.send({ id, action, data }, doc, [], using())) {
          await breath()
          if (this.gone) return
        }
      } catch (e) {
        this.finish(id)
        job.fail(e instanceof Stuck ? e : new Stuck((e as Error).message))
        if (!this.link.whole) this.lost("un mensaje se quedó a medias")
      }
    })
  }

  private finish(id: number): void {
    this.jobs.delete(id)
    // Sin nada que hacer, un hilo no debe impedir que el programa termine
    if (!this.jobs.size) this.worker.unref()
    tidySoon()
    this.on.free()
  }

  async dismiss(): Promise<void> {
    this.gone = true
    clearTimeout(this.rest)
    await dismiss(this.worker)
    standUp(this.turns, this.slot + 1)
  }
}

export class Helpers {
  private root: string
  private using: () => unknown[]
  private heard: (o: Overheard) => void
  private quiet: () => void
  /** Por antigüedad: el que más lleva es el que más cosas tiene ya calculadas. */
  private all: Helper[] = []
  private easel: Helper | null = null
  /** Con un documento que pasa de estos bytes, un ayudante para lo pesado y no más: lo que calcula cada uno pesa el triple que el documento. */
  static heavy = 200e6
  /** Milésimas sin nada que hacer, y se va: el siguiente arranca en medio segundo, y mientras tanto el PC tiene la memoria libre. */
  static rest = 150_000
  /** Lo mismo para los que sobran: con uno basta para que la siguiente pregunta no espere, y cada uno son cien megas. */
  static spare = 45_000
  private naps = 0
  /** Ha hecho algún render; y se ha ido sin hacer ninguno. */
  private painted = false
  private asleep = false
  private weight: () => number
  private waiting: Record<"light" | "heavy", Job[]> = { light: [], heavy: [] }
  private local: Kulture | null = null
  /** Quién está calculando qué, para que dos no hagan lo mismo a la vez (core/common.ts). */
  private turns = takeTurns()
  private deaf = Helpers.on ? listenIn(ROOM) : () => {}
  private unhost = Helpers.on ? hostCrew() : () => {}
  private closed = false

  /** `using`: lo que del documento se sigue usando. `weight`: cuánto ocupa. `heard`: lo que cuentan por su cuenta (por dónde va un render, un archivo guardado). `quiet`: se ha ido el último. */
  constructor(root: string, using: () => unknown[], weight: () => number, heard: (o: Overheard) => void, quiet: () => void = () => {}) {
    this.root = root
    this.using = using
    this.weight = weight
    this.heard = heard
    this.quiet = quiet
  }
  /** Con KULTURE_THREADS=off se hace todo en el hilo del motor. */
  static get on(): boolean {
    return process.env.KULTURE_THREADS !== "off"
  }

  run(task: Task, note: (w: Word) => void = () => {}): Promise<Word> {
    if (this.asleep && !task.light) {
      this.asleep = false
      this.paint({ action: "warmUp" }).catch(() => {})
    }
    return this.ask(task, note, (job) => {
      const queue = this.waiting[task.light ? "light" : "heavy"], behind = task.first ? queue.findIndex((j) => !j.task.first) : -1
      queue.splice(behind < 0 ? queue.length : behind, 0, job)
      this.next()
    })
  }
  /** Un encargo para el hilo del render. */
  paint(task: Task): Promise<Word> {
    this.naps = 0
    if (task.action === "render") this.painted = true
    return this.easelDo(task)
  }
  private easelDo(task: Task): Promise<Word> {
    return this.ask(task, () => {}, (job) => {
      this.easel ??= new Helper(this.root, EASEL, this.turns, { free: () => this.settleEasel(), lost: () => (this.easel = null), event: this.heard })
      clearTimeout(this.easel.rest)
      this.easel.give(job, this.using)
    })
  }
  /** Tras un rato parado suelta lo calculado; tras unos cuantos, la tarjeta, y se va. Mientras le quede un render en marcha, no. */
  private settleEasel(): void {
    const h = this.easel
    if (!h || h.jobs.size) return
    clearTimeout(h.rest)
    h.rest = setTimeout(async () => {
      if (h.jobs.size || this.closed) return
      const idle = await this.easelDo({ action: "rest" }).then((w) => w.value, () => false)
      this.naps = idle ? this.naps + 1 : 0
      if (this.naps < (this.painted ? NAPS : IDLE_NAPS) || h.jobs.size || this.closed || this.easel !== h) return
      await this.easelDo({ action: "close" }).catch(() => {})
      if (h.jobs.size || this.easel !== h) return
      this.easel = null
      this.asleep = !this.painted
      this.painted = false
      await h.dismiss()
    }, Helpers.rest).unref()
  }

  private async ask(task: Task, note: (w: Word) => void, start: (job: Job) => void): Promise<Word> {
    if (this.closed) throw new KultureError("closed", "El motor se está cerrando.")
    if (!Helpers.on) return this.here(task, note)
    try {
      return await new Promise((done, fail) => start({ task, note, done, fail }))
    } catch (e) {
      if (e instanceof Stuck) return this.here(task, note)
      throw e
    }
  }
  /** Aquí mismo, con un motor aparte. */
  private async here({ action, data, doc }: Task, note: (w: Word) => void): Promise<Word> {
    if (!this.local) overhear((this.local = new Kulture(this.root)), this.heard)
    const out = await CHORES[action](this.local, data, doc, (value, d) => note({ value, doc: d }))
    return { value: out.value, doc: out.doc }
  }

  /** Arranca los primeros, para que nadie los espere. */
  warmUp(): void {
    while (Helpers.on && !this.closed && this.all.length < Math.min(READY, this.most)) this.settle(this.hire())
  }

  /** Cuántos encargos pesados caben a la vez. */
  private get most(): number {
    return this.weight() > Helpers.heavy ? 1 : MOST
  }

  private next(): void {
    const { most } = this
    for (const kind of ["light", "heavy"] as const) {
      const queue = this.waiting[kind], light = kind === "light"
      while (queue.length && this.all.filter((h) => h.jobs.size && h.light === light).length < (light ? (queue.length > CROWD ? 2 : 1) : most)) {
        const h = this.all.find((x) => !x.jobs.size) ?? this.hire()
        clearTimeout(h.rest)
        h.light = light
        h.give(queue.shift()!, this.using)
      }
    }
  }

  private hire(): Helper {
    let slot = 1
    while (this.all.some((h) => h.slot === slot)) slot++
    const h: Helper = new Helper(this.root, slot, this.turns, {
      event: this.heard,
      free: () => {
        this.settle(h)
        this.next()
      },
      lost: () => {
        this.all = this.all.filter((x) => x !== h)
        this.next()
      },
    })
    this.all.push(h)
    return h
  }

  private settle(h: Helper): void {
    const leave = (): void => {
      if (h.jobs.size) return
      this.all = this.all.filter((x) => x !== h)
      void h.dismiss()
      // Con el último se va también lo que compartían
      if (!this.all.length) this.quiet()
    }
    clearTimeout(h.rest)
    h.rest = setTimeout(() => {
      if (h !== this.all[0]) return leave()
      h.rest = setTimeout(leave, Helpers.rest - Helpers.spare).unref()
    }, Math.min(Helpers.spare, Helpers.rest)).unref()
  }

  async close(): Promise<void> {
    if (this.closed) return
    // La tarjeta gráfica se suelta desde su hilo, antes de pararlo
    if (this.easel) await this.paint({ action: "close" }).catch(() => {})
    this.closed = true
    this.deaf()
    this.unhost()
    const all = [...this.all, ...(this.easel ? [this.easel] : [])], stopped = new KultureError("closed", "El motor se está cerrando.")
    this.all = []
    for (const j of [...this.waiting.light.splice(0), ...this.waiting.heavy.splice(0), ...all.flatMap((h) => [...h.jobs.values()])]) j.fail(stopped)
    await Promise.all([...all.map((h) => h.dismiss()), this.local?.close()])
  }
}
