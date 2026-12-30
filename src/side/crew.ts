// La cuadrilla: unos pocos hilos para trabajos sueltos que se reparten bien (el árbol de cada malla, su campo de aristas, los fotogramas
// de un montaje). A diferencia de los ayudantes (helpers.ts) no tienen motor ni documento: reciben listas y devuelven listas. Se arrancan
// cuando hacen falta, se van al rato de no hacer nada, y si un hilo no puede con algo lo dice y quien lo pidió lo hace por su cuenta.

import { availableParallelism } from "node:os"
import type { Worker } from "node:worker_threads"
import { KultureError } from "../core/errors.ts"
import { madeIn } from "../core/made.ts"
import { block } from "../core/shared.ts"
import { dismiss, hire } from "../core/threads.ts"
import type { Asked, Said, Works } from "./hand.ts"

/** Los que trabajan a la vez: de sobra para que se note, y que el PC siga suelto. */
const HANDS = Math.max(1, Math.min(4, availableParallelism() >> 2))
/** Milisegundos sin nada que hacer antes de irse. El primero espera más: guarda los fotogramas de un rodaje, uno cada varios segundos. */
const REST = 5_000, LONG_REST = 60_000

/** Cuántos encargos tiene cada uno a la vez, contando el que está haciendo: así no se queda parado si este hilo tarda en atenderle (compilar un sombreador lo tiene ocupado a ratos). */
const DEPTH = 3

type Job = { what: string; data: unknown; transfer: ArrayBuffer[]; weight: number; done: (v: any) => void; fail: (e: Error) => void }
type Hand = { worker: Worker; jobs: Map<number, Pick<Job, "done" | "fail"> & { each?: (i: number, m: Said) => void }>; rest?: ReturnType<typeof setTimeout> | undefined }

/** Un error de los que se le cuentan a la IA llega entero, con su pista y su ejemplo. */
const whole = (e: NonNullable<Said["error"]>): Error => (typeof e === "string" ? new Error(e) : new KultureError(e.code, e.message, e.details))
const shut = (): Error => new Error("la cuadrilla se ha cerrado")

export class Crew {
  readonly size: number
  private hands: Hand[] = []
  private queue: Job[] = []
  private count = 0
  /** ¿Ya se ha cerrado? Entonces no coge nada: lo que se le pida falla en el acto. */
  closed = false

  constructor(size = HANDS) {
    this.size = size
  }

  /** Encarga un trabajo. `weight`: lo que cuesta, más o menos: lo grande va primero, para no quedarse al final esperando a uno. */
  do<K extends keyof Works>(what: K, data: Works[K]["data"], { weight = 0, transfer = [] }: { weight?: number; transfer?: ArrayBuffer[] } = {}): Promise<Works[K]["out"]> {
    return new Promise((done, fail) => {
      if (this.closed) return fail(shut())
      const at = this.queue.findIndex((j) => j.weight < weight)
      this.queue.splice(at < 0 ? this.queue.length : at, 0, { what, data, transfer, weight, done, fail })
      // De una vez con los que se pidan ahora mismo: si no, el primero se iría sin mirar si detrás viene uno mayor
      if (this.queue.length === 1) queueMicrotask(() => this.next())
    })
  }

  /** Que se vayan preparando: arrancar un hilo y cargarle lo suyo es un tercio de segundo, y quien sabe que va a hacer falta lo dice antes. */
  wake(): void {
    if (this.closed) return
    while (this.hands.length < this.size) this.hire()
    for (const hand of this.hands) if (!hand.jobs.size) this.give(hand, { what: "wake", data: null, transfer: [], weight: 0, done: () => {}, fail: () => {} })
  }

  private give(hand: Hand, job: Job): void {
    const id = ++this.count
    hand.jobs.set(id, job)
    clearTimeout(hand.rest)
    hand.worker.ref()
    try {
      hand.worker.postMessage({ id, what: job.what as keyof Works, data: job.data, made: madeIn() } satisfies Asked, job.transfer)
    } catch (e) {
      this.over(hand, { id, error: (e as Error).message })
    }
  }
  private next(): void {
    while (this.queue.length) {
      // El que menos tenga; y antes de darle a alguien un segundo encargo, que estén todos trabajando
      let hand = this.hands.reduce<Hand | null>((a, h) => (!a || h.jobs.size < a.jobs.size ? h : a), null)
      if (this.hands.length < this.size && (!hand || hand.jobs.size)) hand = this.hire()
      if (!hand || hand.jobs.size >= DEPTH) return
      this.give(hand, this.queue.shift()!)
    }
  }
  /**
   * Encarga una lista de trabajos iguales, que los hilos se reparten solos y en ese orden: cada uno coge el siguiente en cuanto acaba, aunque este hilo esté
   * ocupado. Da una promesa por cada uno.
   */
  share<K extends keyof Works>(what: K, list: readonly Works[K]["data"][]): Promise<Works[K]["out"]>[] {
    const ends: { done: (v: any) => void; fail: (e: Error) => void }[] = [], out = list.map(() => new Promise<Works[K]["out"]>((done, fail) => ends.push({ done, fail })))
    if (!list.length) return out
    if (this.closed) {
      for (const e of ends) e.fail(shut())
      return out
    }
    const most = Math.min(this.size, list.length)
    while (this.hands.length < most) this.hire()
    const team = this.hands.slice(0, most), next = new Int32Array(block(4))
    let left = team.length
    // Lo que tuviera entre manos un hilo que se ha caído no va a llegar
    const end = (): void => { if (!--left) for (const e of ends) e.fail(new Error("un hilo de la cuadrilla se ha cerrado")) }
    for (const hand of team) {
      const id = ++this.count
      hand.jobs.set(id, { done: end, fail: end, each: (i, { out, error }) => (error === undefined ? ends[i].done(out) : ends[i].fail(whole(error))) })
      clearTimeout(hand.rest)
      hand.worker.ref()
      hand.worker.postMessage({ id, what, share: { list, next }, made: madeIn() } satisfies Asked)
    }
    return out
  }

  /** Un encargo acabado, bien o mal, o uno de los de una lista. */
  private over(hand: Hand, said: Said): void {
    const { id, i, out, error } = said, job = hand.jobs.get(id)
    if (!job) return
    if (i !== undefined) return job.each?.(i, said)
    hand.jobs.delete(id)
    if (!hand.jobs.size) {
      // Sin nada entre manos, un hilo no debe impedir que el programa termine
      hand.worker.unref()
      hand.rest = setTimeout(() => this.dismiss(hand), hand === this.hands[0] ? LONG_REST : REST).unref()
    }
    if (error === undefined) job.done(out)
    else job.fail(whole(error))
    this.next()
  }

  private hire(): Hand {
    const worker = hire(new URL("./hand.ts", import.meta.url)), hand: Hand = { worker, jobs: new Map() }
    const lost = (why: string): void => {
      this.hands = this.hands.filter((h) => h !== hand)
      clearTimeout(hand.rest)
      for (const id of [...hand.jobs.keys()]) this.over(hand, { id, error: why })
    }
    worker.on("message", (m: Said) => this.over(hand, m))
    worker.on("error", (e) => lost((e as Error).message))
    worker.on("exit", () => lost("un hilo de la cuadrilla se ha cerrado"))
    this.hands.push(hand)
    return hand
  }
  private dismiss(hand: Hand): void {
    if (hand.jobs.size) return
    this.hands = this.hands.filter((h) => h !== hand)
    void dismiss(hand.worker)
  }

  /** Suelta los hilos. Lo que estuviera a medias falla. */
  close(): void {
    const { hands, queue } = this, all = [...queue, ...hands.flatMap((h) => [...h.jobs.values()])]
    this.hands = []
    this.queue = []
    this.closed = true
    for (const h of hands) {
      clearTimeout(h.rest)
      h.jobs.clear()
      void dismiss(h.worker)
    }
    for (const j of all) j.fail(shut())
  }
}

let ours: Crew | null = null
/** La de este hilo. Con KULTURE_THREADS=off no hay: cada cosa se hace donde se pide. */
export const crew = (): Crew | null => (process.env.KULTURE_THREADS === "off" ? null : (ours ??= new Crew()))
