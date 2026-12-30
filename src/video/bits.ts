// Bits en orden de red, como los quiere H.264, y los paquetes (NAL) en que viajan.

/** Un cuaderno de bits: se escribe por el final y crece solo. */
export class Bits {
  buf: Uint8Array
  /** Bytes completos. */
  at: number
  /** Los bits que aún no llenan un byte (menos de 8), en los más bajos de `cur`. */
  cur: number
  have: number

  constructor(bytes = 4096) {
    this.buf = new Uint8Array(bytes)
    this.at = this.cur = this.have = 0
  }

  reset(): void {
    this.at = this.cur = this.have = 0
  }

  get length(): number {
    return this.at * 8 + this.have
  }

  /** Asegura sitio para otros tantos bytes: se llama una vez por macrobloque, no en cada bit. */
  room(bytes: number): void {
    if (this.at + bytes <= this.buf.length) return
    const next = new Uint8Array(Math.max(this.buf.length * 2, this.at + bytes))
    next.set(this.buf.subarray(0, this.at))
    this.buf = next
  }

  /** Los `n` bits bajos de `v` (n de 0 a 24). */
  put(v: number, n: number): void {
    const cur = (this.cur << n) | v
    let have = this.have + n
    while (have >= 8) {
      have -= 8
      this.buf[this.at++] = cur >>> have
    }
    this.cur = cur
    this.have = have
  }

  /** Exp-Golomb sin signo y con signo. */
  ue(v: number): void {
    const k = v + 1, n = 32 - Math.clz32(k)
    if (n > 12) {
      this.put(0, n - 1)
      if (n > 16) this.put(k >>> 16, n - 16)
      this.put(n > 16 ? k & 0xffff : k, Math.min(n, 16))
    } else this.put(k, 2 * n - 1)
  }
  se(v: number): void {
    this.ue(v > 0 ? 2 * v - 1 : -2 * v)
  }

  /** Añade lo escrito en otro cuaderno. */
  append(o: Bits): void {
    this.room(o.at + 8)
    if (this.have === 0) {
      this.buf.set(o.buf.subarray(0, o.at), this.at)
      this.at += o.at
    } else for (let i = 0; i < o.at; i++) this.put(o.buf[i], 8)
    if (o.have) this.put(o.cur & ((1 << o.have) - 1), o.have)
  }

  /** El bit de cierre y ceros hasta completar el byte. */
  close(): void {
    this.room(8)
    this.put(1, 1)
    this.align()
  }
  align(): void {
    if (this.have) this.put(0, 8 - this.have)
  }
}

/** Cuántos bits ocupa un número con signo en Exp-Golomb. */
export const seBits = (v: number): number => 63 - 2 * Math.clz32(v > 0 ? 2 * v : -2 * v + 1)
export const ueBits = (v: number): number => 63 - 2 * Math.clz32(v + 1)

/**
 * Un paquete como va dentro de un MP4: su tamaño en 4 bytes, su cabecera y los datos. Tras dos ceros seguidos, un byte de 0
 * a 3 se confundiría con el comienzo de otro paquete: se mete un 3 por medio, que el que lee quita.
 */
export function packet(header: number, bits: Bits): Uint8Array {
  const { buf, at } = bits
  let extra = 0
  for (let i = 0, zeros = 0; i < at; i++) {
    if (zeros >= 2 && buf[i] <= 3) (extra++), (zeros = 0)
    zeros = buf[i] ? 0 : zeros + 1
  }
  const out = new Uint8Array(5 + at + extra), size = 1 + at + extra
  out[0] = size >>> 24
  out[1] = size >>> 16
  out[2] = size >>> 8
  out[3] = size
  out[4] = header
  if (!extra) out.set(buf.subarray(0, at), 5)
  else
    for (let i = 0, zeros = 0, o = 5; i < at; i++) {
      if (zeros >= 2 && buf[i] <= 3) (out[o++] = 3), (zeros = 0)
      out[o++] = buf[i]
      zeros = buf[i] ? 0 : zeros + 1
    }
  return out
}

/** Lee lo que escribe `Bits`. Pasado el final, da ceros. */
export class BitReader {
  buf: Uint8Array
  /** Bit por el que va. */
  pos: number
  end: number

  /** `data`: el paquete sin su cabecera, tal como viaja (con los 3 metidos). */
  constructor(data: Uint8Array) {
    const clean = new Uint8Array(data.length + 8)
    let n = 0
    for (let i = 0, zeros = 0; i < data.length; i++) {
      if (zeros >= 2 && data[i] === 3) {
        zeros = 0
        continue
      }
      clean[n++] = data[i]
      zeros = data[i] ? 0 : zeros + 1
    }
    this.buf = clean
    this.pos = 0
    // El último 1 cierra el paquete
    let end = n * 8
    while (end > 0 && !((clean[(end - 1) >> 3] >> (7 - ((end - 1) & 7))) & 1)) end--
    this.end = end - 1
  }

  /** ¿Quedan datos antes del cierre? */
  get more(): boolean {
    return this.pos < this.end
  }

  /** Mira los próximos `n` bits (hasta 24) sin pasar de ellos. */
  peek(n: number): number {
    const { buf, pos } = this, o = pos >> 3
    return ((((buf[o] << 24) | (buf[o + 1] << 16) | (buf[o + 2] << 8) | buf[o + 3]) << (pos & 7)) >>> 1) >>> (31 - n)
  }
  take(n: number): number {
    const v = n ? this.peek(n) : 0
    this.pos += n
    return v
  }
  ue(): number {
    let zeros = 0
    while (zeros < 32 && !this.take(1)) zeros++
    let v = 1
    for (let i = 0; i < zeros; i++) v = v * 2 + this.take(1)
    return v - 1
  }
  se(): number {
    const v = this.ue()
    return v & 1 ? (v + 1) / 2 : -v / 2
  }
  align(): void {
    this.pos = (this.pos + 7) & ~7
  }
}
