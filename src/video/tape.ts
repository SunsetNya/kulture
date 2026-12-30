// De fotogramas sueltos a un archivo MP4, con la codificación en hilos para que el motor siga atendiendo.

import { availableParallelism } from "node:os"
import type { Worker } from "node:worker_threads"
import { dismiss, hire } from "../core/threads.ts"
import { loadRGB, loadYUV, fromNV12, toNV12 } from "./color.ts"
import type { Around } from "../render/around.ts"
import { Encoder, type Settings } from "./encoder.ts"
import { type Voice, levelOf, parameterSets, writeMP4 } from "./mp4.ts"
import type { Sets } from "./packets.ts"
import { WindowsCoder, windowsMay } from "./windows.ts"
import type { Order, Reply } from "./worker.ts"

export type TapeSettings = Settings & {
  /** Cuántos fotogramas hay como mucho de uno clave al siguiente. Más = archivo más pequeño; menos = saltar por el vídeo es más rápido. */
  gop?: number
  /** Fotogramas en los que cambia todo de golpe (un corte): empiezan de cero. */
  cuts?: readonly number[]
  /** Hilos del codificador de aquí. 0 = en el hilo que llama. */
  threads?: number
  /**
   * Con el de Windows, si se puede, cuando el vídeo es grande: tantos fotogramas. Si no se dice, con el de aquí, que da lo mismo en cualquier equipo. Lo que
   * empezó uno lo puede acabar el otro: cada uno con sus fichas, y el archivo lleva las dos.
   */
  outside?: number
  /** Los primeros fotogramas, si ya estaban hechos de antes: grupos enteros, tal como salieron de aquí. */
  ready?: readonly Coded[]
  /** Si es para gafas: se apunta en el archivo. */
  around?: Around | undefined
  /** Se llama con cada fotograma codificado, en orden. */
  onFrame?: (index: number, frame: Coded) => void
}
/** Un fotograma codificado. `key`: se puede empezar a ver por él. `sets`: en esos, con qué fichas se lee, si no lo ha hecho el codificador de aquí. */
export type Coded = { data: Uint8Array; key: boolean; sets?: Sets }

/** Los fotogramas por los que empieza cada grupo: los que no se apoyan en el anterior. */
export function groupStarts(frames: number, gop: number, cuts: readonly number[] = []): number[] {
  const out: number[] = []
  for (let i = 0; i < frames; i++) if (!i || i - out[out.length - 1] >= gop || cuts.includes(i)) out.push(i)
  return out
}

/** Lo que pueden ocupar los fotogramas que esperan a un hilo. */
const WAITING = 400e6

type Slot = { w: Worker; busy: number }
/** Cuántas veces se vuelve a arrancar el codificador de Windows si se cae a mitad. */
const AGAIN = 2
/** Píxeles de todo el vídeo a partir de los que compensa el de Windows: arrancarlo es segundo y medio, y el de aquí hace esto en otro tanto. */
const LARGE = 2e7

export class Tape {
  readonly set: TapeSettings
  private frames: (Coded | undefined)[] = []
  private keys: boolean[] = []
  private told = 0
  private next = 0
  private lastKey = 0
  private group = -1
  private slots: Slot[] = []
  private local: Encoder | null = null
  private inside = 0
  private wake: (() => void)[] = []
  private failed: Error | null = null
  private closed = false
  private windows: WindowsCoder | null = null
  private falls = 0
  /** Lo que se le ha dado y aún no ha devuelto: si se cae, se le da otra vez a otro. */
  private under: { id: number; frame: Uint8Array }[] = []
  /** Las fichas del codificador de aquí cuando sigue lo que hizo el de Windows: con otro número. */
  private second: Sets | undefined

  constructor(set: TapeSettings) {
    this.set = set
    const [n, d] = set.fps
    if (!(Number.isInteger(n) && Number.isInteger(d) && n > 0 && d > 0)) throw new Error("fps tiene que ser una fracción de enteros positivos")
    if (set.width & 1 || set.height & 1) throw new Error("el ancho y el alto de un vídeo tienen que ser pares")
    for (const f of set.ready ?? []) {
      if (f.key) (this.lastKey = this.next), this.group++
      this.frames.push(f)
      this.keys.push(f.key)
      this.told = ++this.next
    }
    // Lo que ya estaba hecho manda: lo que hizo el de Windows lo sigue él, si puede, y lo que hizo el de aquí, el de aquí
    const his = !!set.ready?.[0]?.sets
    if (set.outside && windowsMay(set) && (set.ready?.length ? his : set.outside * set.width * set.height > LARGE)) this.windows = this.open()
    else if (his) this.follow()
  }
  /** Desde aquí sigue el codificador de aquí un vídeo que empezó el de Windows. */
  private follow(): void {
    const { width, height, fps } = this.set
    this.second = parameterSets(width, height, fps, levelOf(width, height, fps[0] / fps[1], 0), 1)
  }
  /** Lo que tiene que saber el codificador de aquí. */
  private get own(): Settings {
    const { width, height, fps, qp, adaptive } = this.set
    return { width, height, fps, qp, adaptive, ...(this.second ? { card: 1 } : {}) }
  }

  /** ¿Lo lleva el codificador de Windows? Entonces mejor darle las imágenes ya en NV12 (`addNV12`). */
  get outside(): boolean {
    return !!this.windows
  }

  /** Cuántos fotogramas se han dado ya. */
  get length(): number {
    return this.next
  }

  /** ¿El siguiente fotograma empezará un grupo nuevo? */
  private startsGroup(): boolean {
    const i = this.next
    // Tras los que ya venían hechos se empieza de cero: el hilo no tiene el anterior
    return i === (this.set.ready?.length ?? 0) || i - this.lastKey >= (this.set.gop ?? 48) || !!this.set.cuts?.includes(i)
  }

  /** Apunta el siguiente fotograma. */
  private turn(bytes: number, wanted: number): { id: number; key: boolean } {
    if (this.failed) throw this.failed
    if (bytes !== wanted) throw new Error(`el fotograma ${this.next} no mide ${this.set.width}×${this.set.height}`)
    const id = this.next, key = this.startsGroup()
    this.next++
    this.frames.push(undefined)
    this.keys.push(key)
    if (key) (this.lastKey = id), this.group++
    return { id, key }
  }

  /**
   * Da el siguiente fotograma, en RGB o RGBA de 8 bits (el alfa no se mira). Se queda con `px`: no se puede volver a usar.
   * La promesa se cumple cuando cabe otro.
   */
  async add(px: Uint8Array, channels: 3 | 4): Promise<void> {
    const { width, height } = this.set
    if (this.windows) return this.addNV12(toNV12(px, width, height, channels))
    const { id, key } = this.turn(px.length, width * height * channels)
    if (this.failed) throw this.failed
    const { threads } = this
    if (threads < 1) {
      this.local ??= new Encoder(this.own)
      loadRGB(this.local.src, px, width, height, channels)
      this.take({ id, data: this.local.frame(key, this.group) })
      return
    }
    this.send(id, px, channels, key, this.group, threads)
    await this.space()
  }
  private send(id: number, px: Uint8Array, channels: Order["channels"], key: boolean, group: number, threads: number): void {
    const slot = (this.slots[group % threads] ??= this.spawn())
    if (slot.busy++ === 0) slot.w.ref()
    this.inside += px.length
    const whole = px.byteOffset === 0 && px.byteLength === px.buffer.byteLength && px.buffer instanceof ArrayBuffer ? px : new Uint8Array(px)
    slot.w.postMessage({ id, px: whole, channels, key, group, ...(key ? { set: this.own } : {}) } satisfies Order, [whole.buffer as ArrayBuffer])
  }
  /** Espera a que quepa otro. */
  private async space(): Promise<void> {
    while (this.inside > WAITING && !this.failed && !this.closed) await this.pause()
    if (this.failed) throw this.failed
  }
  /** Espera a que pase algo; si depende del de Windows, con un tope. */
  private pause(): Promise<void> {
    const some = new Promise<void>((ok) => this.wake.push(ok))
    return this.windows ? this.windows.expect(some) : some
  }

  /** Lo mismo con la imagen ya en NV12 y un byte libre delante (color.ts). */
  async addNV12(frame: Uint8Array): Promise<void> {
    const { width, height } = this.set, { id, key } = this.turn(frame.length, 1 + 1.5 * width * height)
    if (!this.windows) {
      const threads = this.threads
      if (threads < 1) {
        loadYUV((this.local ??= new Encoder(this.own)).src, fromNV12(frame, width, height), width, height)
        this.take({ id, data: this.local.frame(key, this.group) })
        return
      }
      this.send(id, frame, "nv12", key, this.group, threads)
      return this.space()
    }
    frame[0] = key ? 1 : 0
    this.under.push({ id, frame })
    this.inside += frame.length
    await this.windows.write(frame)
    await this.space()
  }

  private open(): WindowsCoder {
    const own: WindowsCoder = new WindowsCoder(this.set, {
      packet: ({ data, key, sets }) => {
        const one = this.windows === own ? this.under.shift() : undefined
        if (!one) return
        this.inside -= one.frame.length
        if (key !== !!one.frame[0]) return this.fail(new Error("el codificador de Windows ha perdido la cuenta"))
        this.take({ id: one.id, data }, sets)
      },
      lost: () => this.windows === own && !this.closed && this.again(),
    })
    return own
  }
  /** El de Windows se ha parado: a lo que quedaba, otro. Si no había hecho nada, o si se paran también los siguientes, el de aquí. */
  private again(): void {
    const { under } = this, fresh = !this.set.ready?.length && this.told === 0 && !this.frames.some(Boolean)
    this.windows = null
    // Lo que falta empieza de cero: quien lo siga no tiene el fotograma anterior
    if (!under.length) this.lastKey = -Infinity
    else if (!this.keys[under[0].id]) (this.keys[under[0].id] = !!(under[0].frame[0] = 1)), this.group++
    if (!fresh && ++this.falls <= AGAIN && windowsMay(this.set)) {
      this.windows = this.open()
      for (const { frame } of under) void this.windows.write(frame)
      if (this.ending) void this.windows.end()
      return this.stir()
    }
    if (!fresh) this.follow()
    this.under = []
    let group = this.group - under.filter(({ id }) => this.keys[id]).length
    for (const { id, frame } of under) {
      if (this.keys[id]) group++
      this.inside -= frame.length
      if (this.threads < 1) {
        loadYUV((this.local ??= new Encoder(this.own)).src, fromNV12(frame, this.set.width, this.set.height), this.set.width, this.set.height)
        this.take({ id, data: this.local.frame(this.keys[id], group) })
      } else this.send(id, frame, "nv12", this.keys[id], group, this.threads)
    }
    this.stir()
  }
  private ending = false
  private get threads(): number {
    return this.set.threads ?? Math.max(1, Math.min(4, availableParallelism() - 2))
  }

  private spawn(): Slot {
    const w = hire(new URL("./worker.ts", import.meta.url)), slot: Slot = { w, busy: 0 }
    w.on("message", (m: Reply) => {
      // Sin trabajo, un hilo no debe impedir que el proceso termine
      if (--slot.busy === 0) w.unref()
      this.inside -= m.bytes
      this.take(m)
    })
    w.on("error", (e) => this.fail(e as Error))
    w.on("exit", (code) => code && !this.closed && this.fail(new Error(`el hilo del codificador se ha cerrado (${code})`)))
    return slot
  }
  private fail(e: Error): void {
    this.failed ??= e
    this.stir()
  }
  private stir(): void {
    const all = this.wake
    this.wake = []
    for (const f of all) f()
  }
  private take(m: Pick<Reply, "id" | "data" | "error">, sets?: Sets): void {
    if (m.error || !m.data) return this.fail(new Error(m.error ?? "fallo al codificar"))
    const key = this.keys[m.id], cards = sets ?? (key ? this.second : undefined)
    this.frames[m.id] = { data: m.data, key, ...(cards ? { sets: cards } : {}) }
    // El contador avanza haya o no quien escuche: dentro de una llamada con `?.` no se contaría
    for (; this.told < this.next && this.frames[this.told]; this.told++) this.set.onFrame?.(this.told, this.frames[this.told]!)
    if (this.inside <= WAITING || this.told === this.next) this.stir()
  }

  /** Espera a que estén todos los fotogramas dados. */
  async settled(): Promise<void> {
    while (this.told < this.next && !this.failed && !this.closed) await this.pause()
    if (this.failed) throw this.failed
    if (this.closed) throw new Error("vídeo cancelado")
  }

  /** Espera a los últimos y monta el archivo. `cover`: un PNG que hace de portada. */
  async finish(cover?: Uint8Array, sound?: Voice | null): Promise<Uint8Array> {
    try {
      this.ending = true
      await this.windows?.end()
      await this.settled()
      if (!this.next) throw new Error("un vídeo necesita al menos un fotograma")
      return writeMP4({ width: this.set.width, height: this.set.height, fps: this.set.fps, frames: this.frames as Coded[], cover, sets: this.sets(), around: this.set.around, ...(sound ? { sound } : {}) })
    } finally {
      this.close()
    }
  }

  /** Con qué fichas se lee: una pareja, o dos con distinto número si lo han hecho dos codificadores. */
  private sets(): Uint8Array[] | undefined {
    const all = this.frames.flatMap((f) => (f!.key ? [f!.sets] : [])), found = new Map(all.flatMap((s) => (s ? [[s.map((c) => c.join()).join("|"), s] as const] : []))), cards = [...found.values()]
    // El número es lo primero que va detrás del perfil y el nivel: un bit a 1 si es el cero
    if (cards.length && (cards.length > 2 || all.some((s) => !s) || new Set(cards.map(([sps]) => sps[4] >> 7)).size < cards.length)) throw new Error("los trozos del vídeo no casan entre sí")
    return cards.length ? cards.flat() : undefined
  }

  /** Suelta los hilos. Lo que estuviera a medias se pierde. */
  close(): void {
    this.closed = true
    this.windows?.close()
    for (const s of this.slots) if (s) void dismiss(s.w)
    this.slots = []
    this.stir()
  }
}
