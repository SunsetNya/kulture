// Un vídeo .mov de QuickTime en ProRes 4444 (prores.ts), con su transparencia si la lleva y el sonido sin comprimir: lo que piden los programas de montaje. Los
// fotogramas se escriben según salen, que pesan un mega cada uno; la ficha va al final.

import { closeSync, mkdirSync, openSync, renameSync, rmSync, writeSync } from "node:fs"
import { dirname } from "node:path"
import { MATRIX, box, clock, full, u16, u32, words } from "./mp4.ts"
import { proresFrame } from "./prores.ts"

export type Sounding = { channels: readonly Float32Array[]; rate: number }
export class MovFile {
  private readonly file: string
  private readonly width: number
  private readonly height: number
  private readonly fps: readonly [number, number]
  private readonly alpha: boolean
  private readonly fd: number
  private readonly sizes: number[] = []
  private readonly where: number[] = []
  private at = 0
  private open = true
  constructor(file: string, { width, height, fps, alpha }: { width: number; height: number; fps: readonly [number, number]; alpha: boolean }) {
    mkdirSync(dirname(file), { recursive: true })
    this.file = file
    this.width = width
    this.height = height
    this.fps = fps
    this.alpha = alpha
    this.fd = openSync(`${file}.tmp`, "w")
    this.put(box("ftyp", "qt  ", u32(0x20050300), "qt  "))
    // Lo que mide se sabe al final: sitio para un tamaño de 64 bits
    this.put(Buffer.concat([Uint8Array.from(u32(1)), Buffer.from("mdat"), Buffer.alloc(8)]))
  }
  private put(b: Uint8Array): void {
    for (let o = 0; o < b.length; ) o += writeSync(this.fd, b, o, b.length - o, this.at + o)
    this.at += b.length
  }
  get frames(): number {
    return this.sizes.length
  }
  /** El fotograma siguiente, RGB o RGBA de 8 bits sin premultiplicar. */
  add(px: Uint8Array | Uint8ClampedArray, channels: 3 | 4): void {
    const b = proresFrame(px, channels, this.width, this.height, this.alpha)
    this.where.push(this.at)
    this.sizes.push(b.length)
    this.put(b)
  }
  /** Lo termina. Devuelve lo que ocupa. */
  end(sound?: Sounding | null): number {
    const { width, height, sizes, where } = this, n = sizes.length, { scale, tick } = clock(this.fps), length = n * tick, data = this.at
    if (!n) throw new Error("un vídeo necesita al menos un fotograma")
    let samples = 0
    if (sound) {
      // Enteros de 16 bits, los canales alternados
      samples = Math.min(sound.channels[0].length, Math.round((length / scale) * sound.rate))
      const k = sound.channels.length, pcm = new Int16Array(samples * k)
      for (let i = 0; i < samples; i++) for (let c = 0; c < k; c++) pcm[i * k + c] = Math.round(Math.max(-1, Math.min(1, sound.channels[c][i])) * 32767)
      this.put(new Uint8Array(pcm.buffer))
    }
    const far = (list: readonly number[]): Uint8Array => { const b = new Uint8Array(list.length * 8), d = new DataView(b.buffer); list.forEach((v, i) => d.setBigUint64(i * 8, BigInt(v))); return b }
    const look = box(
      "ap4h", [0, 0, 0, 0, 0, 0], u16(1), u16(0, 0), "kult", u32(0, 0x3ff), u16(width, height), u32(0x480000, 0x480000, 0), u16(1), [14], "Kulture ProRes", new Uint8Array(17), u16(this.alpha ? 32 : 24, 0xffff),
      box("colr", "nclc", u16(1, 1, 1)), box("pasp", u32(1, 1)),
    )
    const track = (id: number, kind: "vide" | "soun", scale_: number, long: number, head: Uint8Array, table: Uint8Array, size: number[]): Uint8Array =>
      box(
        "trak", full("tkhd", 15, u32(0, 0, id, 0, length, 0, 0), u16(0, 0, kind === "soun" ? 0x100 : 0, 0), MATRIX, u32(...size)),
        box("mdia", full("mdhd", 0, u32(0, 0, scale_, long), u16(0, 0)), full("hdlr", 0, "mhlr", kind, new Uint8Array(12), [0]), box("minf", head, full("hdlr", 0, "dhlr", "url ", new Uint8Array(12), [0]), box("dinf", full("dref", 0, u32(1), full("url ", 1))), table)),
      )
    const tracks = [track(1, "vide", scale, length, full("vmhd", 1, u16(0x40, 0x8000, 0x8000, 0x8000)), box("stbl", full("stsd", 0, u32(1), look), full("stts", 0, u32(1, n, tick)), full("stsc", 0, u32(1, 1, 1, 1)), full("stsz", 0, u32(0, n), words(sizes)), full("co64", 0, u32(n), far(where))), [width * 65536, height * 65536])]
    if (sound && samples) {
      const k = sound.channels.length, sowt = box("sowt", [0, 0, 0, 0, 0, 0], u16(1), u16(0, 0), u32(0), u16(k, 16, 0, 0), u32(sound.rate * 65536))
      tracks.push(track(2, "soun", sound.rate, samples, full("smhd", 0, u16(0, 0)), box("stbl", full("stsd", 0, u32(1), sowt), full("stts", 0, u32(1, samples, 1)), full("stsc", 0, u32(1, 1, samples, 1)), full("stsz", 0, u32(k * 2, samples)), full("co64", 0, u32(1), far([data]))), [0, 0]))
    }
    const size = Buffer.alloc(8)
    size.writeBigUInt64BE(BigInt(this.at - 20))
    writeSync(this.fd, size, 0, 8, 28)
    this.put(box("moov", full("mvhd", 0, u32(0, 0, scale, length, 0x10000), u16(0x100, 0), u32(0, 0), MATRIX, new Uint8Array(24), u32(tracks.length + 1)), ...tracks))
    closeSync(this.fd)
    this.open = false
    renameSync(`${this.file}.tmp`, this.file)
    return this.at
  }
  /** Lo deja como si nada. */
  drop(): void {
    if (!this.open) return
    this.open = false
    closeSync(this.fd)
    rmSync(`${this.file}.tmp`, { force: true })
  }
}
