// Comprimir y abrir listas largas con zlib (lo que llevan dentro un FBX o un zip) entre los hilos del corro. Lo comprimido no depende de cuántos hilos haya.

import { constants, deflateRawSync, deflateSync, inflateSync } from "../core/zip.ts"
import { adler, joined } from "../look/press.ts"
import { own, room, scratch, share } from "../side/pool.ts"

/** Bytes de cada trozo. */
const PART = 1 << 20

type Squeezing = { data: Uint8Array; /** De cada trozo: dónde empieza, dónde acaba, y 1 si es el último de su lista. */ spans: Float64Array; level: number; out: Uint8Array; cap: number; sums: Uint32Array }
export function squeezeParts({ data, spans, level, out, cap, sums }: Squeezing, first: number, last: number): void {
  for (let k = first; k < last; k++) {
    const raw = data.subarray(spans[k * 3], spans[k * 3 + 1]), small = deflateRawSync(raw, { level, chunkSize: cap, finishFlush: spans[k * 3 + 2] ? constants.Z_FINISH : constants.Z_FULL_FLUSH })
    out.set(small, k * cap)
    sums[k * 2] = small.length
    sums[k * 2 + 1] = adler(raw)
  }
}
const bytesOf = (l: ArrayBufferView): Uint8Array => new Uint8Array(l.buffer, l.byteOffset, l.byteLength)
/** Unas listas comprimidas, cada una como las escribe zlib. */
export function squeezed(lists: readonly ArrayBufferView[], level = 1): Uint8Array[] {
  const size = lists.reduce((n, l) => n + l.byteLength, 0)
  if (size <= PART) return lists.map((l) => deflateSync(bytesOf(l), { level }))
  return scratch(() => {
    const spans: number[] = [], data = room(Uint8Array, size, false), of: [number, number][] = []
    let at = 0
    for (const l of lists) {
      const from = spans.length / 3
      data.set(bytesOf(l), at)
      for (let o = 0; o < l.byteLength || o === 0; o += PART) spans.push(at + o, at + Math.min(l.byteLength, o + PART), +(o + PART >= l.byteLength))
      at += l.byteLength
      of.push([from, spans.length / 3])
    }
    const n = spans.length / 3, cap = PART + (PART >> 9) + 1024, out = room(Uint8Array, n * cap, false), sums = room(Uint32Array, n * 2, false)
    share("squeezeParts", squeezeParts, { data, spans: Float64Array.from(spans), level, out, cap, sums }, n, 1)
    return of.map(([from, to]) => {
      let sum = 1
      const parts: Uint8Array[] = [Uint8Array.of(0x78, 0x01)]
      for (let k = from; k < to; k++) {
        parts.push(out.subarray(k * cap, k * cap + sums[k * 2]))
        sum = joined(sum, sums[k * 2 + 1], spans[k * 3 + 1] - spans[k * 3])
      }
      const end = Buffer.alloc(4)
      end.writeUInt32BE(sum)
      return Buffer.concat([...parts, end])
    })
  })
}

/** Una lista comprimida: sus bytes, y cuántos salen. */
export type Packed = { readonly bytes: Uint8Array; readonly raw: number }
type Opening = { all: Uint8Array; at: Float64Array; out: Uint8Array; to: Float64Array; bad: Int32Array }
export function openParts({ all, at, out, to, bad }: Opening, first: number, last: number): void {
  for (let k = first; k < last; k++) {
    const raw = to[k * 2 + 1]
    try {
      const got = inflateSync(all.subarray(at[k * 2], at[k * 2] + at[k * 2 + 1]), { maxOutputLength: raw + 64, chunkSize: Math.max(64, Math.min(raw + 64, 1 << 26)) })
      if (got.length < raw) bad[k] = 1
      else out.set(got.subarray(0, raw), to[k * 2])
    } catch {
      bad[k] = 1
    }
  }
}
/** Abre varias a la vez. null: esa está estropeada o a medias. */
export function opened(all: readonly Packed[]): (ArrayBuffer | null)[] {
  // zlib no encoge más de mil veces: lo que diga que sale más que eso miente, y no se le reserva sitio
  const list = all.map((p) => (p.raw > 1100 * p.bytes.length + 1024 ? { bytes: p.bytes, raw: -1 } : p))
  const alone = (p: Packed): ArrayBuffer | null => {
    if (p.raw < 0) return null
    try {
      const got = inflateSync(p.bytes, { maxOutputLength: p.raw + 64, chunkSize: Math.max(64, Math.min(p.raw + 64, 1 << 26)) })
      return got.length < p.raw ? null : (got.buffer.slice(got.byteOffset, got.byteOffset + p.raw) as ArrayBuffer)
    } catch {
      return null
    }
  }
  if (list.length < 2 || list.some((p) => p.raw < 0) || list.reduce((n, p) => n + p.raw, 0) < 4 * PART) return list.map(alone)
  return scratch(() => {
    // De la más larga a la más corta: así ninguna larga empieza la última
    const order = list.map((_, i) => i).sort((a, b) => list[b].raw - list[a].raw), at = room(Float64Array, list.length * 2), to = room(Float64Array, list.length * 2), bad = room(Int32Array, list.length)
    let packed = 0, raw = 0
    order.forEach((i, k) => {
      at[k * 2] = packed
      at[k * 2 + 1] = list[i].bytes.length
      to[k * 2] = raw
      to[k * 2 + 1] = list[i].raw
      packed += list[i].bytes.length
      raw += (list[i].raw + 7) & ~7
    })
    const all = room(Uint8Array, packed, false), out = room(Uint8Array, raw, false), got: (ArrayBuffer | null)[] = new Array(list.length).fill(null)
    order.forEach((i, k) => all.set(list[i].bytes, at[k * 2]))
    share("openParts", openParts, { all, at, out, to, bad }, list.length, 1)
    order.forEach((i, k) => { if (!bad[k]) got[i] = own(out.subarray(to[k * 2], to[k * 2] + list[i].raw)).buffer as ArrayBuffer })
    return got
  })
}
