// Los archivos de los laboratorios de cine: DPX (SMPTE 268M) y Cineon, su padre. Diez, doce o dieciséis bits por color, sin comprimir. Un DPX lleva lo que se ve; un
// Cineon, la densidad de un negativo (el logaritmo de la luz), y por eso guarda lo que pasa del blanco hasta trece veces.

type Raw = { width: number; height: number; channels: 1 | 3 | 4; bits: 16; data: Uint16Array }
const short = (): never => { throw new Error("está cortado") }

/** El blanco y el negro de un negativo, en los números de Kodak; y lo que sube cada uno. */
const WHITE = 685, BLACK = 95, STEP = 0.002 / 0.6
const FLOOR = Math.pow(10, (BLACK - WHITE) * STEP)
/** De densidad (0..1023) a luz: 1 es el blanco. */
export const lightOf = (code: number): number => Math.max(0, (Math.pow(10, (code - WHITE) * STEP) - FLOOR) / (1 - FLOOR))
/** Y de luz a densidad. */
export const densityOf = (light: number): number => Math.max(0, Math.min(1023, Math.round(WHITE + Math.log10(Math.max(1e-9, light * (1 - FLOOR) + FLOOR)) / STEP)))
const shown = (v: number): number => (v >= 1 ? 65535 : v > 0 ? Math.round(65535 * (v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055)) : 0)

type Plan = { width: number; height: number; k: 1 | 3 | 4; bits: number; at: number; big: boolean; /** 0, seguidos; 1, con lo que sobra detrás; 2, delante. */ pack: number; /** Bytes de más por fila. */ gap: number; /** Qué son los números: lo que se ve, la luz o su logaritmo. */ as: "shown" | "linear" | "log" }
/** Los números de todos los puntos, a 16 bits y como se ven. */
function samples(b: Uint8Array, p: Plan): Raw {
  const { width, height, k, bits, at, big, pack, gap, as } = p, n = width * k, top = 2 ** bits - 1, d = new DataView(b.buffer, b.byteOffset, b.byteLength), data = new Uint16Array(n * height)
  // La norma cierra cada fila en palabras de 32 bits; muchos programas (y Blender) no, si los números son de 8 o de 16. Lo dice lo que ocupa el archivo
  const loose = bits === 8 ? n : bits === 16 || (bits === 12 && pack) ? n * 2 : bits === 10 && pack ? Math.ceil(n / 3) * 4 : Math.ceil((n * bits) / 32) * 4, whole = Math.ceil(loose / 4) * 4, row = (at + (whole + gap) * height - gap <= b.length ? whole : loose) + gap
  if (at + row * height - gap > b.length) short()
  const table = new Uint16Array(top + 1)
  for (let v = 0; v <= top; v++) table[v] = as === "log" ? shown(lightOf((v * 1023) / top)) : as === "linear" ? shown(v / top) : Math.round((v * 65535) / top)
  for (let y = 0; y < height; y++) for (let x = 0, from = at + y * row, o = y * n; x < n; x++) {
    let v: number
    if (bits === 8) v = b[from + x]
    else if (bits === 16) v = d.getUint16(from + x * 2, !big)
    else if (bits === 12 && pack) v = pack === 1 ? d.getUint16(from + x * 2, !big) >> 4 : d.getUint16(from + x * 2, !big) & 4095
    else if (bits === 10 && pack) v = (d.getUint32(from + Math.floor(x / 3) * 4, !big) >>> (20 - (x % 3) * 10 + (pack === 1 ? 2 : 0))) & 1023
    else {
      // Seguidos, desde los bits bajos de cada palabra de 32
      const bit = x * bits, w = from + (bit >> 5) * 4, s = bit & 31
      v = d.getUint32(w, !big) >>> s
      if (s + bits > 32) v |= d.getUint32(w + 4, !big) << (32 - s)
      v &= top
    }
    data[o + x] = table[v]
  }
  return { width, height, channels: k, bits: 16, data }
}

export function readDPX(b: Uint8Array, most: number): Raw {
  const d = new DataView(b.buffer, b.byteOffset, b.byteLength), big = b[0] === 0x53, u16 = (o: number): number => d.getUint16(o, !big), u32 = (o: number): number => d.getUint32(o, !big)
  if (b.length < 2048) short()
  const width = u32(772), height = u32(776), kind = b[800], move = b[801], bits = b[803], at = u32(808) < b.length && u32(808) >= 256 ? u32(808) : u32(4), pad = u32(812), k = ({ 6: 1, 50: 3, 51: 4 } as Record<number, 1 | 3 | 4>)[kind]
  if (!(width > 0 && height > 0)) throw new Error("está dañado")
  if (width * height > most) throw new Error(`mide ${width} × ${height}, demasiado`)
  if (!k) throw new Error(`es un DPX de una clase que no se lee (la ${kind}: vídeo o canales sueltos)`)
  if (![8, 10, 12, 16].includes(bits)) throw new Error(`es un DPX de ${bits} bits, y se leen los de 8, 10, 12 y 16`)
  // Casi todos los programas ponen «lineal» en un DPX de vídeo, que no lo es: solo se cree a quien lo dice en serio (Blender guarda ahí la luz)
  if (u16(806)) throw new Error("es un DPX comprimido, y se leen los que no lo están")
  const got = samples(b, { width, height, k, bits, at, big, pack: Math.min(2, u16(804)), gap: pad === 0xffffffff ? 0 : pad, as: move === 1 || move === 3 ? "log" : move === 2 && /OpenImageIO/.test(Buffer.from(b.buffer, b.byteOffset + 160, 100).toString("latin1")) ? "linear" : "shown" })
  return u16(768) === 2 || u16(768) === 3 ? upside(got) : got
}
/** De abajo arriba. */
function upside(i: Raw): Raw {
  const row = i.width * i.channels, out = new Uint16Array(i.data.length)
  for (let y = 0; y < i.height; y++) out.set(i.data.subarray(y * row, (y + 1) * row), (i.height - 1 - y) * row)
  return { ...i, data: out }
}
export function readCineon(b: Uint8Array, most: number): Raw {
  const d = new DataView(b.buffer, b.byteOffset, b.byteLength), big = b[0] === 0x80, u32 = (o: number): number => d.getUint32(o, !big)
  if (b.length < 1024) short()
  const width = u32(200), height = u32(204), many = b[193], bits = b[198], k = many >= 3 ? 3 : 1
  if (!(width > 0 && height > 0)) throw new Error("está dañado")
  if (width * height > most) throw new Error(`mide ${width} × ${height}, demasiado`)
  if (bits !== 10 || b[680]) throw new Error("es un Cineon de una clase que no se lee: se leen los de 10 bits con los colores juntos")
  return samples(b, { width, height, k, bits, at: u32(4), big, pack: b[681] === 6 ? 2 : 1, gap: 0, as: "log" })
}

/** La cabecera de un DPX nuestro, que ocupa 2048 bytes: lo que se ve, de izquierda a derecha y de arriba abajo. */
export function headDPX(width: number, height: number, k: 3 | 4, bits: 8 | 10 | 12 | 16, note: string): Uint8Array {
  const b = new Uint8Array(2048).fill(0xff), d = new DataView(b.buffer), text = (o: number, size: number, s: string): void => { b.fill(0, o, o + size); b.set(Buffer.from(s.slice(0, size - 1), "latin1"), o) }, row = rowDPX(width, k, bits)
  text(0, 5, "SDPX")
  d.setUint32(4, 2048)
  text(8, 8, "V2.0")
  d.setUint32(16, 2048 + row * height)
  d.setUint32(20, 1)
  d.setUint32(24, 1664)
  d.setUint32(28, 384)
  d.setUint32(32, 0)
  text(36, 100, "")
  text(136, 24, "")
  text(160, 100, note)
  text(260, 200, "")
  text(460, 200, "")
  d.setUint16(768, 0)
  d.setUint16(770, 1)
  d.setUint32(772, width)
  d.setUint32(776, height)
  d.setUint32(780, 0)
  d.setUint32(784, 0)
  d.setFloat32(788, 0)
  d.setUint32(792, 2 ** bits - 1)
  d.setFloat32(796, 1)
  b[800] = k === 4 ? 51 : 50
  // Lo que se ve, con la curva de una pantalla: ni luz ni densidad
  b[801] = 6
  b[802] = 6
  b[803] = bits
  d.setUint16(804, bits === 10 || bits === 12 ? 1 : 0)
  d.setUint16(806, 0)
  d.setUint32(808, 2048)
  d.setUint32(812, 0)
  d.setUint32(816, 0)
  return b
}
/** Sin cerrar las filas en palabras de 32 bits: el lector de Blender no se lo espera, y los demás se dan cuenta. */
const rowDPX = (width: number, k: number, bits: number): number => (bits === 10 ? Math.ceil((width * k) / 3) * 4 : width * k * (bits === 8 ? 1 : 2))
/** Unas filas: `px`, RGBA de 8 o de 16 bits. */
export function rowsDPX(px: Uint8Array | Uint16Array, width: number, rows: number, k: 3 | 4, bits: 8 | 10 | 12 | 16): Uint8Array {
  const size = rowDPX(width, k, bits), out = new Uint8Array(size * rows), d = new DataView(out.buffer), n = width * k, top = 2 ** bits - 1, full = px instanceof Uint8Array ? 255 : 65535
  for (let y = 0; y < rows; y++) for (let x = 0, from = y * size; x < n; x++) {
    const v = px[(y * width + Math.floor(x / k)) * 4 + (x % k)], q = full === top ? v : Math.round((v * top) / full)
    if (bits === 8) out[from + x] = q
    else if (bits === 10) { const o = from + Math.floor(x / 3) * 4; d.setUint32(o, d.getUint32(o) | (q << (22 - (x % 3) * 10))) }
    else d.setUint16(from + x * 2, bits === 12 ? q << 4 : q)
  }
  return out
}

export function headCineon(width: number, height: number): Uint8Array {
  const b = new Uint8Array(2048), d = new DataView(b.buffer)
  d.setUint32(0, 0x802a5fd7)
  d.setUint32(4, 2048)
  d.setUint32(8, 1024)
  d.setUint32(12, 1024)
  d.setUint32(16, 0)
  d.setUint32(20, 2048 + width * height * 4)
  b.set(Buffer.from("V4.5\0\0\0\0Kulture", "latin1"), 24)
  b[193] = 3
  for (let c = 0; c < 8; c++) {
    const o = 196 + c * 28
    if (c > 2) { b.fill(0xff, o, o + 28); continue }
    b[o + 1] = c + 1
    b[o + 2] = 10
    d.setUint32(o + 4, width)
    d.setUint32(o + 8, height)
    d.setUint32(o + 12, 0)
    d.setFloat32(o + 16, 0)
    d.setUint32(o + 20, 1023)
    d.setFloat32(o + 24, 2.046)
  }
  b.fill(0xff, 420, 452)
  // Los colores juntos, tres en cada palabra de 32 bits
  b[680] = 0
  b[681] = 5
  b.fill(0xff, 1024)
  return b
}
/** Unas filas: `light`, RGBA lineal. */
export function rowsCineon(light: Float32Array, width: number, rows: number): Uint8Array {
  const out = new Uint8Array(width * rows * 4), d = new DataView(out.buffer)
  for (let i = 0, o = 0; i < width * rows; i++, o += 4) d.setUint32(o, ((densityOf(light[o]) << 22) | (densityOf(light[o + 1]) << 12) | (densityOf(light[o + 2]) << 2)) >>> 0)
  return out
}
