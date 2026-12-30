// GIF animado: 255 colores para todo el vídeo, elegidos entre los que salen, tramado fijo (para que no hierva) y, de cada fotograma, solo
// lo que cambia. Son cuentas sueltas: no sabe de escenas.

/** Un fotograma en RGB de 8 bits. */
type Frame = Uint8Array
const CLEAR = 255
/** Un tramado de Bayer de 8 × 8, de −0,5 a 0,5: siempre igual en el mismo píxel. */
const BAYER = Float32Array.from({ length: 64 }, (_, i) => { const x = i & 7, y = i >> 3, q = x ^ y; let v = 0; for (let b = 0; b < 3; b++) v |= (((q >> b) & 1) << (5 - 2 * b)) | (((y >> b) & 1) << (4 - 2 * b)); return (v + 0.5) / 64 - 0.5 })

/** Los colores que mejor lo cubren: se parte la caja que más se equivoca por su lado más largo, y otra vez. */
export function palette(frames: readonly Frame[], count = CLEAR): Uint8Array {
  // Cuántas veces sale cada color, de 32 en 32 niveles por canal
  const sum = new Float64Array(32768 * 4), step = Math.max(1, Math.floor(frames.reduce((n, f) => n + f.length / 3, 0) / 600_000))
  for (const f of frames) for (let i = 0; i + 2 < f.length; i += 3 * step) { const k = (((f[i] >> 3) << 10) | ((f[i + 1] >> 3) << 5) | (f[i + 2] >> 3)) * 4; sum[k]++; sum[k + 1] += f[i]; sum[k + 2] += f[i + 1]; sum[k + 3] += f[i + 2] }
  const all: number[] = []
  for (let k = 0; k < 32768; k++) if (sum[k * 4]) all.push(k)
  type Box = { list: number[]; axis: number; cost: number }
  const at = (k: number, c: number): number => sum[k * 4 + 1 + c] / sum[k * 4], box = (list: number[]): Box => {
    let axis = 0, cost = 0
    for (let c = 0; c < 3; c++) { let n = 0, m = 0, q = 0; for (const k of list) { const w = sum[k * 4], v = at(k, c); n += w; m += w * v; q += w * v * v } const e = (q - (m * m) / n) * [0.6, 1, 0.4][c]; if (e > cost) (cost = e), (axis = c) }
    return { list, axis, cost }
  }
  const boxes = [box(all)]
  while (boxes.length < count) {
    const worst = boxes.reduce((b, x, i) => (x.cost > boxes[b].cost ? i : b), 0), b = boxes[worst]
    if (!(b.cost > 0) || b.list.length < 2) break
    // Por donde el error de las dos mitades queda menor: su media
    const total = b.list.reduce((n, k) => n + sum[k * 4], 0), mean = b.list.reduce((s, k) => s + sum[k * 4] * at(k, b.axis), 0) / total, low = b.list.filter((k) => at(k, b.axis) < mean), high = b.list.filter((k) => at(k, b.axis) >= mean)
    if (!low.length || !high.length) break
    boxes.splice(worst, 1, box(low), box(high))
  }
  const out = new Uint8Array(768)
  boxes.forEach(({ list }, i) => { let n = 0; const c = [0, 0, 0]; for (const k of list) { n += sum[k * 4]; for (let j = 0; j < 3; j++) c[j] += sum[k * 4 + 1 + j] } for (let j = 0; j < 3; j++) out[i * 3 + j] = Math.round(c[j] / n) })
  return out
}

/** LZW con códigos de 3 a 12 bits, en bloques de 255, como lo quiere el formato. */
function packed(px: Uint8Array): number[] {
  const out: number[] = [8], bytes: number[] = []
  let held = 0, bits = 0, size = 9, next = 258, prefix = px[0]
  const put = (code: number): void => { held |= code << bits; bits += size; while (bits >= 8) bytes.push(held & 255), (held >>>= 8), (bits -= 8) }
  let table = new Map<number, number>()
  put(256)
  for (let i = 1; i < px.length; i++) {
    const key = prefix * 256 + px[i], known = table.get(key)
    if (known !== undefined) { prefix = known; continue }
    put(prefix)
    if (next < 4096) { table.set(key, next++); if (next > 1 << size && size < 12) size++ } else put(256), (table = new Map()), (size = 9), (next = 258)
    prefix = px[i]
  }
  put(prefix)
  put(257)
  if (bits) bytes.push(held & 255)
  for (let i = 0; i < bytes.length; i += 255) { const part = bytes.slice(i, i + 255); out.push(part.length, ...part) }
  out.push(0)
  return out
}

/** Monta el GIF. `fps` es una fracción; el formato cuenta en centésimas, así que lo que sobra de uno se le da al siguiente. */
export function writeGIF({ width: w, height: h, fps, frames }: { width: number; height: number; fps: readonly [number, number]; frames: readonly Frame[] }): Uint8Array {
  const colors = palette(frames), near = new Int16Array(32768).fill(-1), n = colors.length / 3 - 1
  /** El color más parecido de los elegidos. */
  const index = (r: number, g: number, b: number): number => {
    const k = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3)
    if (near[k] >= 0) return near[k]
    let best = 0, d = Infinity
    for (let i = 0; i < n; i++) { const x = (r - colors[i * 3]) ** 2 * 0.6 + (g - colors[i * 3 + 1]) ** 2 + (b - colors[i * 3 + 2]) ** 2 * 0.4; if (x < d) (d = x), (best = i) }
    return (near[k] = best)
  }
  const u16 = (v: number): number[] => [v & 255, v >> 8], parts: Uint8Array[] = [], push = (v: ArrayLike<number>): void => void parts.push(Uint8Array.from(v))
  push([..."GIF89a"].map((c) => c.charCodeAt(0)))
  push([...u16(w), ...u16(h), 0xf7, 0, 0])
  push(colors)
  // Se repite sin fin
  push([0x21, 0xff, 11, ...[..."NETSCAPE2.0"].map((c) => c.charCodeAt(0)), 3, 1, 0, 0, 0])
  let was: Uint8Array | null = null, told = 0
  frames.forEach((f, i) => {
    const now = new Uint8Array(w * h), clamp = (v: number): number => (v < 0 ? 0 : v > 255 ? 255 : v)
    for (let y = 0, o = 0, p = 0; y < h; y++) for (let x = 0; x < w; x++, o++, p += 3) { const d = BAYER[((y & 7) << 3) | (x & 7)] * 11; now[o] = index(clamp(f[p] + d), clamp(f[p + 1] + d), clamp(f[p + 2] + d)) }
    // Solo el trozo que cambia, y lo que en él sigue igual, transparente
    let x0 = 0, y0 = 0, x1 = w - 1, y1 = h - 1
    if (was) {
      ;(x0 = w), (y0 = h), (x1 = -1), (y1 = -1)
      for (let y = 0, o = 0; y < h; y++) for (let x = 0; x < w; x++, o++) if (now[o] !== was[o]) (x0 = Math.min(x0, x)), (x1 = Math.max(x1, x)), (y0 = Math.min(y0, y)), (y1 = Math.max(y1, y))
      if (x1 < 0) x0 = y0 = x1 = y1 = 0
    }
    const W = x1 - x0 + 1, H = y1 - y0 + 1, cut = new Uint8Array(W * H)
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const o = (y0 + y) * w + x0 + x; cut[y * W + x] = was && now[o] === was[o] ? CLEAR : now[o] }
    const until = Math.round(((i + 1) * 100 * fps[1]) / fps[0]), wait = Math.max(2, until - told)
    told += wait
    push([0x21, 0xf9, 4, was ? 5 : 4, ...u16(wait), CLEAR, 0, 0x2c, ...u16(x0), ...u16(y0), ...u16(W), ...u16(H), 0])
    push(packed(cut))
    was = now
  })
  push([0x3b])
  return Buffer.concat(parts)
}
