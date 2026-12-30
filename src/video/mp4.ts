// El archivo MP4: una pista de vídeo H.264 con la ficha (`moov`) delante de los datos, para que empiece a verse sin
// haberlo bajado entero.

import { type Around, sphericalXML } from "../render/around.ts"
import { Bits, packet } from "./bits.ts"

export type Track = {
  width: number
  height: number
  /** Fotogramas por segundo, como fracción exacta. */
  fps: readonly [number, number]
  /** Los fotogramas en orden: sus bytes, y si se puede empezar por él. */
  frames: { data: Uint8Array; key: boolean }[]
  /** Un PNG que hace de portada: lo enseñan la galería y muchos reproductores. */
  cover?: Uint8Array | undefined
  sound?: Voice | undefined
  /** Las fichas del flujo, si no lo ha hecho el codificador de aquí: la del vídeo y la de la imagen, y otras dos si son dos los que lo han hecho. */
  sets?: readonly Uint8Array[] | undefined
  /** Si es para gafas: la esfera desenrollada, o dos ojos. */
  around?: Around | undefined
}

/** Lo que admite cada nivel: macrobloques por segundo y por fotograma, y kilobits por segundo. */
const LEVELS = [
  [10, 1485, 99, 64], [11, 3000, 396, 192], [12, 6000, 396, 384], [13, 11880, 396, 768], [20, 11880, 396, 2000], [21, 19800, 792, 4000], [22, 20250, 1620, 4000], [30, 40500, 1620, 10000],
  [31, 108000, 3600, 14000], [32, 216000, 5120, 20000], [40, 245760, 8192, 20000], [41, 245760, 8192, 50000], [42, 522240, 8704, 50000], [50, 589824, 22080, 135000], [51, 983040, 36864, 240000], [52, 2073600, 36864, 240000],
  [60, 4177920, 139264, 240000], [61, 8355840, 139264, 480000], [62, 16711680, 139264, 800000],
]
/** El nivel más bajo en el que cabe un vídeo: es lo que mira un aparato para saber si puede con él. */
export function levelOf(width: number, height: number, fps: number, kbps: number): number {
  const mw = Math.ceil(width / 16), mh = Math.ceil(height / 16), mbs = mw * mh
  const fit = LEVELS.find(([, rate, size, bits]) => mbs * fps <= rate && mbs <= size && Math.max(mw, mh) ** 2 <= 8 * size && kbps <= bits)
  return (fit ?? LEVELS[LEVELS.length - 1])[0]
}

/** El final de la ficha del vídeo: cómo son sus colores y a qué ritmo va. `back`: cuántos fotogramas de antes hay que tener a mano. */
export function colours(b: Bits, fps: readonly [number, number], back: number): void {
  b.put(1, 1)
  b.put(1, 1) // píxeles cuadrados
  b.put(1, 8)
  b.put(0, 1)
  b.put(1, 1) // colores: de 16 a 235, BT.709 en los tres apartados
  b.put(5, 3)
  b.put(0, 1)
  b.put(1, 1)
  b.put(0x010101, 24)
  b.put(0, 1)
  b.put(1, 1) // el ritmo: el doble de tics que de fotogramas
  for (const v of [fps[1], fps[0] * 2]) b.put(v >>> 16, 16), b.put(v & 0xffff, 16)
  b.put(1, 1)
  b.put(0, 3)
  b.put(1, 1) // no hay que esperar a nadie para enseñar un fotograma
  b.put(1, 1)
  b.ue(0)
  b.ue(0)
  b.ue(13)
  b.ue(11)
  b.ue(0)
  b.ue(back)
}

/** Las dos fichas del flujo: la del vídeo (tamaño, colores, ritmo) y la de la imagen. `id`: su número; dos parejas en un vídeo no pueden llevar el mismo. */
export function parameterSets(width: number, height: number, fps: readonly [number, number], level: number, id = 0): [sps: Uint8Array, pps: Uint8Array] {
  const b = new Bits(64), mw = Math.ceil(width / 16), mh = Math.ceil(height / 16)
  b.put(66, 8) // perfil básico…
  b.put(0xc0, 8) // …restringido
  b.put(level, 8)
  b.ue(id)
  b.ue(4) // los números de fotograma ocupan 8 bits
  b.ue(2) // se ven en el orden en que vienen
  b.ue(1) // un solo fotograma de referencia
  b.put(0, 1)
  b.ue(mw - 1)
  b.ue(mh - 1)
  b.put(3, 2) // fotogramas enteros
  const right = mw * 16 - width, down = mh * 16 - height
  b.put(right || down ? 1 : 0, 1)
  if (right || down) {
    b.ue(0)
    b.ue(right >> 1)
    b.ue(0)
    b.ue(down >> 1)
  }
  colours(b, fps, 1)
  b.close()
  const p = new Bits(16)
  p.ue(id)
  p.ue(id)
  p.put(0, 2)
  p.ue(0)
  p.ue(0)
  p.ue(0)
  p.put(0, 3)
  p.se(0)
  p.se(0)
  p.se(0)
  p.put(0, 3)
  p.close()
  return [packet(0x67, b).subarray(4), packet(0x68, p).subarray(4)]
}

type Part = Uint8Array | string | number[]
const bytes = (p: Part): Uint8Array => (typeof p === "string" ? Uint8Array.from(p, (c) => c.charCodeAt(0)) : p instanceof Uint8Array ? p : Uint8Array.from(p))
export const join = (parts: Part[]): Uint8Array => {
  const all = parts.map(bytes), out = new Uint8Array(all.reduce((n, a) => n + a.length, 0))
  let o = 0
  for (const a of all) out.set(a, o), (o += a.length)
  return out
}
export const u16 = (...v: number[]): number[] => v.flatMap((n) => [(n >>> 8) & 255, n & 255])
export const u32 = (...v: number[]): number[] => v.flatMap((n) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255])
export const box = (type: string, ...parts: Part[]): Uint8Array => {
  const body = join(parts)
  return join([u32(body.length + 8), type, body])
}
/** Una caja con versión y banderas. */
export const full = (type: string, flags: number, ...parts: Part[]): Uint8Array => box(type, u32(flags), ...parts)
/** Una lista larga de números de 32 bits, sin pasar por listas de JavaScript. */
export const words = (v: ArrayLike<number>): Uint8Array => {
  const out = new Uint8Array(v.length * 4), d = new DataView(out.buffer)
  for (let i = 0; i < v.length; i++) d.setUint32(i * 4, v[i])
  return out
}
export const MATRIX = u32(0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000)

/** Los tics de reloj de cada fotograma y los que tiene un segundo: exactos, sin redondear nunca la duración. */
export const clock = (fps: readonly [number, number]): { scale: number; tick: number } => {
  const k = Math.max(1, Math.ceil(10000 / fps[0]))
  return { scale: fps[0] * k, tick: fps[1] * k }
}

/** La portada de un MP4 escrito aquí, si la lleva. `b`: el archivo, o al menos su ficha, que va delante. */
export function coverOf(b: Uint8Array): Uint8Array | null {
  const d = new DataView(b.buffer, b.byteOffset, b.byteLength), way = ["moov", "udta", "meta", "ilst", "covr", "data"]
  let from = 0, to = b.length
  for (const want of way) {
    let found = false
    for (let o = from; o + 8 <= to; ) {
      const size = d.getUint32(o)
      if (size < 8) return null
      if (String.fromCharCode(...b.subarray(o + 4, o + 8)) === want) {
        // `meta` lleva versión delante de sus cajas, y `data`, el tipo y el idioma
        ;[from, to, found] = [o + 8 + (want === "meta" ? 4 : want === "data" ? 8 : 0), Math.min(to, o + size), true]
        break
      }
      o += size
    }
    if (!found) return null
  }
  return b.subarray(from, to)
}

/** El sonido de un vídeo: trozos de 1024 muestras en AAC, cómo se leen y cuántas muestras suenan de verdad. */
export type Voice = { readonly frames: readonly Uint8Array[]; readonly config: Uint8Array; readonly rate: number; readonly channels: number; readonly samples: number }
/** Los fotogramas de un MP4 escrito aquí, para volver a montarlo con otro sonido. null: no es de los nuestros. */
export function readMP4(b: Uint8Array): Track | null {
  const d = new DataView(b.buffer, b.byteOffset, b.byteLength), name = (o: number): string => String.fromCharCode(...b.subarray(o, o + 4))
  type Span = { at: number; to: number }
  const inside = ({ at, to }: Span, type: string): Span[] => { const out: Span[] = []; for (let o = at; o + 8 <= to; ) { const size = d.getUint32(o); if (size < 8) break; if (name(o + 4) === type) out.push({ at: o + 8, to: o + size }); o += size } return out }
  const way = (from: Span, ...types: string[]): Span | undefined => types.reduce<Span | undefined>((s, t) => s && inside(s, t)[0], from)
  const moov = inside({ at: 0, to: b.length }, "moov")[0], trak = moov && inside(moov, "trak").find((t) => { const h = way(t, "mdia", "hdlr"); return h && name(h.at + 8) === "vide" }), table = trak && way(trak, "mdia", "minf", "stbl"), head = trak && way(trak, "mdia", "mdhd")
  if (!table || !head) return null
  const get = (type: string): Span | undefined => inside(table, type)[0], stts = get("stts"), stsz = get("stsz"), stsc = get("stsc"), stco = get("stco"), co64 = get("co64"), stss = get("stss"), stsd = get("stsd"), where = stco ?? co64
  if (!stts || !stsz || !stsc || !where || !stsd || name(stsd.at + 12) !== "avc1" || d.getUint32(stts.at + 4) !== 1) return null
  const n = d.getUint32(stsz.at + 8), sizes = Array.from({ length: n }, (_, i) => d.getUint32(stsz.at + 12 + 4 * i)), runs = Array.from({ length: d.getUint32(stsc.at + 4) }, (_, i) => [d.getUint32(stsc.at + 8 + 12 * i), d.getUint32(stsc.at + 12 + 12 * i)])
  const keys = stss ? new Set(Array.from({ length: d.getUint32(stss.at + 4) }, (_, i) => d.getUint32(stss.at + 8 + 4 * i) - 1)) : null, frames: Track["frames"] = []
  for (let c = 0, i = 0; c < d.getUint32(where.at + 4); c++) {
    let o = stco ? d.getUint32(where.at + 8 + 4 * c) : Number(d.getBigUint64(where.at + 8 + 8 * c))
    for (let k = runs.findLast(([first]) => first <= c + 1)![1]; k > 0 && i < n; k--, i++) { frames.push({ data: b.subarray(o, o + sizes[i]), key: !keys || keys.has(i) }); o += sizes[i] }
  }
  /** Las fichas, por parejas: primero vienen las de vídeo y luego las de imagen, cada una con lo que mide delante. */
  const cardsIn = (at: number): Uint8Array[] => {
    const list = (n: number): Uint8Array[] => Array.from({ length: n }, () => { const k = d.getUint16(at), one = b.slice(at + 2, at + 2 + k); at += 2 + k; return one }), spss = list(b[at++] & 31), ppss = list(b[at++])
    return spss.flatMap((c, i) => [c, ppss[i]])
  }
  // Las de un codificador ajeno se guardan tal cual; las de aquí se vuelven a hacer
  const card = inside({ at: stsd.at + 94, to: stsd.to }, "avcC")[0], sets = card && b[card.at + 1] !== 66 ? cardsIn(card.at + 5) : null
  const own = { at: stsd.at + 94, to: stsd.to }, eyes = inside(own, "st3d")[0], ball = way(own, "sv3d", "proj", "equi"), around: Around | undefined = eyes || ball ? { ...(ball ? { round: d.getUint32(ball.at + 12) ? 180 : 360 } : {}), ...(eyes ? { stereo: { over: b[eyes.at + 4] === 1 } } : {}) } : undefined
  const scale = d.getUint32(head.at + 12), tick = d.getUint32(stts.at + 12), gcd = (x: number, y: number): number => (y ? gcd(y, x % y) : x), g = gcd(scale, tick)
  return { width: d.getUint16(stsd.at + 40), height: d.getUint16(stsd.at + 42), fps: [scale / g, tick / g], frames, cover: coverOf(b) ?? undefined, ...(sets ? { sets } : {}), ...(around ? { around } : {}) }
}
/** Lo que un trozo del formato mide por dentro, con su etiqueta delante. */
const tagged = (tag: number, ...parts: Part[]): Uint8Array => { const b = join(parts); return join([[tag, 0x80, 0x80, 0x80, b.length], b]) }

/** Monta el archivo. */
/** Cómo está puesta la imagen, para el visor de unas gafas (Spherical Video V2): qué ojo es cada mitad, y qué trozo de la esfera hay. */
const spherical = ({ round, stereo }: Around): Uint8Array[] => [
  ...(stereo ? [full("st3d", 0, [stereo.over ? 1 : 2])] : []),
  // Lo que falta de la esfera por cada lado, en partes de 2^32
  ...(round ? [box("sv3d", full("svhd", 0, "Kulture\0"), box("proj", full("prhd", 0, u32(0, 0, 0)), full("equi", 0, u32(0, 0, ...(round === 180 ? [0x40000000, 0x40000000] : [0, 0])))))] : []),
]
/** La señal de los datos de la primera versión, que son los que lee casi todo. */
const SPHERICAL = Uint8Array.from([0xff, 0xcc, 0x82, 0x63, 0xf8, 0x55, 0x4a, 0x93, 0x88, 0x14, 0x58, 0x7a, 0x02, 0x52, 0x1f, 0xdd])

export function writeMP4(t: Track): Uint8Array {
  const { width, height, frames } = t, n = frames.length, { scale, tick } = clock(t.fps), length = n * tick
  let size = 0, biggest = 0
  for (const f of frames) (size += f.data.length), (biggest = Math.max(biggest, f.data.length))
  // El segundo más cargado manda en el nivel
  const rate = t.fps[0] / t.fps[1], span = Math.max(1, Math.round(rate))
  let peak = 0
  for (let i = 0, sum = 0; i < n; i++) {
    sum += frames[i].data.length - (i >= span ? frames[i - span].data.length : 0)
    peak = Math.max(peak, sum)
  }
  const cards = t.sets ?? parameterSets(width, height, t.fps, levelOf(width, height, rate, (peak * 8) / 1000)), spss = cards.filter((_, i) => !(i & 1)), ppss = cards.filter((_, i) => i & 1)
  // Delante, lo que hace falta para poder con todo: el perfil y el nivel más altos
  const top = spss.reduce((a, s) => (s[1] > a[1] ? s : a)), level = Math.max(...spss.map((s) => s[3])), listed = (l: readonly Uint8Array[]): Part[] => l.flatMap((c) => [u16(c.length), c])
  // Los perfiles altos dicen además que el color va a la mitad y todo en 8 bits
  const avcC = box("avcC", [1, top[1], top[2], level, 0xff, 0xe0 | spss.length], ...listed(spss), [ppss.length], ...listed(ppss), top[1] >= 100 ? [0xfd, 0xf8, 0xf8, 0] : [])
  const mean = Math.round((size * 8 * scale) / length), told = t.around ? sphericalXML(t.around) : null
  const avc1 = box(
    "avc1", [0, 0, 0, 0, 0, 0], u16(1), new Uint8Array(16), u16(width, height), u32(0x480000, 0x480000, 0), u16(1), new Uint8Array(32), u16(24, 0xffff),
    avcC, box("colr", "nclx", u16(1, 1, 1), [0]), box("pasp", u32(1, 1)), box("btrt", u32(biggest, Math.min(0xffffffff, peak * 8), mean)), ...(t.around ? spherical(t.around) : []),
  )
  const keys: number[] = []
  frames.forEach((f, i) => f.key && keys.push(i + 1))
  // Todos los fotogramas seguidos, en un solo trozo: basta con decir dónde empieza
  // Con sonido, medio segundo de cada cosa: quien lo lee va teniendo las dos a la vez
  const { sound } = t, chunks: { sound: boolean; first: number; count: number; size: number }[] = []
  if (sound) {
    for (const f of sound.frames) size += f.length
    const per = Math.max(1, Math.round(rate / 2)), each = sound.rate / 2 / 1024
    for (let k = 0, a = 0; k * per < n || a < sound.frames.length; k++) {
      const v0 = Math.min(n, k * per), v1 = Math.min(n, v0 + per), a1 = v1 >= n && v0 < n && (k + 1) * per >= n ? sound.frames.length : Math.min(sound.frames.length, Math.round((k + 1) * each * ((per / rate) * 2)))
      if (v1 > v0) chunks.push({ sound: false, first: v0, count: v1 - v0, size: frames.slice(v0, v1).reduce((s, f) => s + f.data.length, 0) })
      if (a1 > a) chunks.push({ sound: true, first: a, count: a1 - a, size: sound.frames.slice(a, a1).reduce((s, f) => s + f.length, 0) })
      a = a1
    }
  } else chunks.push({ sound: false, first: 0, count: n, size })
  const wide = size > 0xffff0000
  /** Dónde está cada trozo y cuántas piezas lleva. */
  const placed = (at: number, mine: boolean): Uint8Array[] => {
    const own: { at: number; count: number }[] = []
    let o = at
    for (const c of chunks) { if (c.sound === mine) own.push({ at: o, count: c.count }); o += c.size }
    const runs = own.flatMap((c, i) => (i && own[i - 1].count === c.count ? [] : [i + 1, c.count, 1]))
    return [full("stsc", 0, u32(runs.length / 3, ...runs)), wide ? full("co64", 0, u32(own.length, ...own.flatMap((c) => [Math.floor(c.at / 2 ** 32), c.at >>> 0]))) : full("stco", 0, u32(own.length, ...own.map((c) => c.at)))]
  }
  const table = (at: number): Uint8Array =>
    box(
      "stbl",
      full("stsd", 0, u32(1), avc1),
      full("stts", 0, u32(1, n, tick)),
      ...(keys.length < n ? [full("stss", 0, u32(keys.length), words(keys))] : []),
      ...((where) => [where[0], full("stsz", 0, u32(0, n), words(frames.map((f) => f.data.length))), where[1]])(placed(at, false)),
    )
  const heard = (at: number): Uint8Array[] => {
    if (!sound) return []
    const { frames: parts, config, rate, channels, samples } = sound, total = parts.reduce((s, f) => s + f.length, 0), bits = Math.round((total * 8 * rate) / Math.max(1, samples)), long = Math.min(length, Math.round((samples * scale) / rate))
    const esds = full("esds", 0, tagged(3, u16(2), [0], tagged(4, [0x40, 0x15, 0, 0x18, 0], u32(Math.max(bits, 8 * Math.max(...parts.map((f) => f.length)) * Math.ceil(rate / 1024)), bits), tagged(5, config)), tagged(6, [2])))
    const mp4a = box("mp4a", [0, 0, 0, 0, 0, 0], u16(1), u32(0, 0), u16(channels, 16, 0, 0), u32(rate * 65536), esds), where = placed(at, true)
    return [box(
      "trak",
      full("tkhd", 3, u32(0, 0, 2, 0, long, 0, 0), u16(0, 0, 0x100, 0), MATRIX, u32(0, 0)),
      // Los primeros 1024 son el arranque del decodificador: se empieza a oír justo después
      box("edts", full("elst", 0, u32(1, long, 1024, 0x10000))),
      box(
        "mdia",
        full("mdhd", 0, u32(0, 0, rate, parts.length * 1024), u16(0x55c4, 0)),
        full("hdlr", 0, u32(0), "soun", new Uint8Array(12), "SoundHandler\0"),
        box("minf", full("smhd", 0, u16(0, 0)), box("dinf", full("dref", 0, u32(1), full("url ", 1))), box("stbl", full("stsd", 0, u32(1), mp4a), full("stts", 0, u32(1, parts.length, 1024)), where[0], full("stsz", 0, u32(0, parts.length), words(parts.map((f) => f.length))), where[1])),
      ),
    )]
  }
  const name = "Kulture"
  const moov = (at: number): Uint8Array =>
    box(
      "moov",
      full("mvhd", 0, u32(0, 0, scale, length, 0x10000), u16(0x100, 0), u32(0, 0), MATRIX, new Uint8Array(24), u32(sound ? 3 : 2)),
      box(
        "trak",
        full("tkhd", 3, u32(0, 0, 1, 0, length, 0, 0), u16(0, 0, 0, 0), MATRIX, u32(width * 65536, height * 65536)),
        box(
          "mdia",
          full("mdhd", 0, u32(0, 0, scale, length), u16(0x55c4, 0)),
          full("hdlr", 0, u32(0), "vide", new Uint8Array(12), "VideoHandler\0"),
          box("minf", full("vmhd", 1, new Uint8Array(8)), box("dinf", full("dref", 0, u32(1), full("url ", 1))), table(at)),
        ),
        ...(told ? [box("uuid", SPHERICAL, told)] : []),
      ),
      ...heard(at),
      box("udta", full("meta", 0, full("hdlr", 0, u32(0), "mdirappl", new Uint8Array(9)), box("ilst", box("\xa9too", box("data", u32(1, 0), name)), ...(t.cover ? [box("covr", box("data", u32(14, 0), t.cover))] : [])))),
    )
  const head = box("ftyp", "isom", u32(0x200), "isomiso2avc1mp41")
  const at = head.length + moov(0).length + (wide ? 16 : 8), ficha = moov(at)
  const out = new Uint8Array(at + size)
  out.set(head)
  out.set(ficha, head.length)
  out.set(wide ? join([u32(1), "mdat", u32(Math.floor((size + 16) / 2 ** 32), (size + 16) >>> 0)]) : join([u32(size + 8), "mdat"]), head.length + ficha.length)
  let o = at
  for (const c of chunks) for (let i = c.first; i < c.first + c.count; i++) { const d = c.sound ? sound!.frames[i] : frames[i].data; out.set(d, o); o += d.length }
  return out
}
