// Archivos WAV: leerlos (8, 16, 24 y 32 bits, enteros o con decimales, a cualquier ritmo), escribirlos y pasarlos a otro ritmo. Son
// cuentas sueltas: no sabe de escenas ni toca el disco.

/** Lo que suena: un canal o más, de −1 a 1, y cuántas muestras lleva cada segundo. */
export type Audio = { readonly rate: number; readonly channels: readonly Float32Array[] }

/** null: no es un WAV, o es uno comprimido. */
export function readWAV(b: Uint8Array): Audio | null {
  const d = new DataView(b.buffer, b.byteOffset, b.byteLength), tag = (o: number): string => String.fromCharCode(...b.subarray(o, o + 4))
  if (b.length < 44 || tag(0) !== "RIFF" || tag(8) !== "WAVE") return null
  let form = 0, count = 0, rate = 0, bits = 0
  for (let o = 12; o + 8 <= b.length; ) {
    const size = d.getUint32(o + 4, true), at = o + 8
    if (tag(o) === "fmt ") {
      ;[form, count, rate, bits] = [d.getUint16(at, true), d.getUint16(at + 2, true), d.getUint32(at + 4, true), d.getUint16(at + 14, true)]
      // El formato ampliado lleva el de verdad más adelante
      if (form === 0xfffe && size >= 26) form = d.getUint16(at + 24, true)
    } else if (tag(o) === "data") {
      const wide = bits >> 3
      if (!((form === 1 && [1, 2, 3, 4].includes(wide)) || (form === 3 && (wide === 4 || wide === 8))) || !count || !rate) return null
      // Hay programas que no rellenan el tamaño cuando escriben sobre la marcha
      const n = Math.floor(Math.min(size, b.length - at) / wide / count), channels = Array.from({ length: count }, () => new Float32Array(n))
      const read = form === 3 ? (p: number) => (wide === 4 ? d.getFloat32(p, true) : d.getFloat64(p, true)) : wide === 1 ? (p: number) => (b[p] - 128) / 128 : wide === 2 ? (p: number) => d.getInt16(p, true) / 32768 : wide === 3 ? (p: number) => (b[p] | (b[p + 1] << 8) | (d.getInt8(p + 2) << 16)) / 8388608 : (p: number) => d.getInt32(p, true) / 2147483648
      for (let i = 0, p = at; i < n; i++) for (let c = 0; c < count; c++, p += wide) channels[c][i] = read(p)
      return { rate, channels }
    }
    o = at + size + (size & 1)
  }
  return null
}

/** En 16 bits, que es lo que entiende todo. */
export function writeWAV({ rate, channels }: Audio): Uint8Array {
  const n = channels[0].length, count = channels.length, out = new Uint8Array(44 + n * count * 2), d = new DataView(out.buffer), tag = (o: number, s: string): void => void [...s].forEach((c, i) => (out[o + i] = c.charCodeAt(0)))
  tag(0, "RIFF"), d.setUint32(4, out.length - 8, true), tag(8, "WAVEfmt "), d.setUint32(16, 16, true), d.setUint16(20, 1, true), d.setUint16(22, count, true)
  d.setUint32(24, rate, true), d.setUint32(28, rate * count * 2, true), d.setUint16(32, count * 2, true), d.setUint16(34, 16, true), tag(36, "data"), d.setUint32(40, n * count * 2, true)
  for (let i = 0, p = 44; i < n; i++) for (let c = 0; c < count; c++, p += 2) d.setInt16(p, Math.max(-32768, Math.min(32767, Math.round(channels[c][i] * 32767))), true)
  return out
}

/** Pasa un canal a otro ritmo sin que se cuelen agudos que no estaban. `step`: muestras de entrada por cada una de salida. */
export function resampled(x: Float32Array, step: number): Float32Array {
  if (Math.abs(step - 1) < 1e-9) return x
  const n = Math.max(1, Math.round(x.length / step)), out = new Float32Array(n), cut = Math.min(1, 1 / step) * 0.97, reach = 16 / cut, FINE = 256
  // El filtro, tabulado: de sus valores se toma el más cercano
  const table = Float64Array.from({ length: Math.ceil(reach) * FINE + 2 }, (_, i) => { const t = i / FINE; return t >= reach ? 0 : (t ? Math.sin(Math.PI * cut * t) / (Math.PI * t) : cut) * (0.5 + 0.5 * Math.cos((Math.PI * t) / reach)) })
  for (let i = 0; i < n; i++) {
    const at = i * step, a = Math.max(0, Math.ceil(at - reach)), b = Math.min(x.length - 1, Math.floor(at + reach))
    let sum = 0
    for (let j = a; j <= b; j++) sum += x[j] * table[Math.round(Math.abs(at - j) * FINE)]
    out[i] = sum
  }
  return out
}
