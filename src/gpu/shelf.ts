// Un búfer de la tarjeta que se reparte en trozos: las mallas de una escena van y vienen, y así se sube solo la que llega. Si no cabe, crece y se
// lleva lo que hubiera sin volver a subirlo.

import type { RemoteBuffer, RemoteDevice } from "./remote.ts"

export class Shelf {
  buffer: RemoteBuffer
  /** Lo que ocupa cada cosa, en palabras de 32 bits. */
  readonly words: number
  private readonly device: RemoteDevice
  private readonly usage: number
  private room: number
  private end = 0
  /** Los huecos, en orden y sin tocarse. */
  private holes: { at: number; n: number }[] = []
  constructor(device: RemoteDevice, words: number, usage: number, room = 1024) {
    this.device = device
    this.words = words
    this.usage = usage
    this.room = room
    this.buffer = device.createBuffer({ size: room * words * 4, usage })
  }
  get bytes(): number {
    return this.buffer.size
  }
  /** Sitio para `n` cosas seguidas. */
  take(n: number): number {
    const i = this.holes.findIndex((h) => h.n >= n)
    if (i >= 0) {
      const h = this.holes[i], { at } = h
      h.at += n
      h.n -= n
      if (!h.n) this.holes.splice(i, 1)
      return at
    }
    const at = this.end
    this.end += n
    if (this.end > this.room) this.grow(Math.max(this.end, Math.ceil(this.room * 1.5)))
    return at
  }
  give(at: number, n: number): void {
    if (!n) return
    const i = this.holes.findIndex((h) => h.at > at), k = i < 0 ? this.holes.length : i, before = this.holes[k - 1], after = this.holes[k]
    if (before && before.at + before.n === at) {
      before.n += n
      if (after && before.at + before.n === after.at) (before.n += after.n, this.holes.splice(k, 1))
    } else if (after && at + n === after.at) (after.at = at, after.n += n)
    else this.holes.splice(k, 0, { at, n })
    // Lo del final deja de contar
    const last = this.holes.at(-1)!
    if (last.at + last.n === this.end) (this.end = last.at, this.holes.pop())
  }
  /** Van a venir `n` más: se hace sitio para ellas de una vez, y justo. Creciendo poco a poco se copia todo varias veces y sobra hasta un tercio. */
  reserve(n: number): void {
    const hole = this.holes.reduce((m, h) => m + h.n, 0)
    if (this.end + n - hole > this.room) this.grow(this.end + n - hole)
  }
  put(at: number, data: Uint32Array | Float32Array): void {
    this.device.queue.writeBuffer(this.buffer, at * this.words * 4, data)
  }
  private grow(room: number): void {
    const was = this.buffer, used = this.room
    this.room = room
    this.buffer = this.device.createBuffer({ size: room * this.words * 4, usage: this.usage })
    const enc = this.device.createCommandEncoder()
    enc.copyBufferToBuffer(was, 0, this.buffer, 0, used * this.words * 4)
    this.device.queue.submit([enc.finish()])
    was.destroy()
  }
  destroy(): void {
    this.buffer.destroy()
  }
}
