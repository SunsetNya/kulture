// Escribir WebP sin perder nada (VP8L): cada punto se cambia por lo que se aparta de lo que se adivinaba por los de al lado, se buscan trozos repetidos y se
// guarda con códigos más cortos para lo que más sale. Por zonas: cada una se adivina de la manera que mejor le va y usa los códigos que más se le parecen.

import { room, scratch, share } from "../side/pool.ts"
import { NEAR } from "./webp-tables.ts"
import { guess } from "./webp.ts"

/** Mete un trozo en su envoltorio. */
export function riff(...chunks: { type: string; data: Uint8Array }[]): Buffer {
  const parts: Buffer[] = []
  for (const { type, data } of chunks) {
    const head = Buffer.alloc(8)
    head.write(type, 0, "latin1")
    head.writeUInt32LE(data.length, 4)
    parts.push(head, Buffer.from(data.buffer, data.byteOffset, data.byteLength), Buffer.alloc(data.length & 1))
  }
  const body = Buffer.concat(parts), head = Buffer.alloc(12)
  head.write("RIFF", 0, "latin1")
  head.writeUInt32LE(body.length + 4, 4)
  head.write("WEBP", 8, "latin1")
  return Buffer.concat([head, body])
}

class Bits {
  private b = new Uint8Array(1 << 16)
  private at = 0
  private acc = 0
  private have = 0
  put(v: number, n: number): void {
    if (n > 16) {
      this.put(v & 65535, 16)
      this.put(v >>> 16, n - 16)
      return
    }
    this.acc |= v << this.have
    this.have += n
    while (this.have >= 8) {
      if (this.at === this.b.length) { const b = new Uint8Array(this.at * 2); b.set(this.b); this.b = b }
      this.b[this.at++] = this.acc
      this.acc >>>= 8
      this.have -= 8
    }
  }
  end(): Uint8Array {
    if (this.have) this.put(0, 8 - this.have)
    return this.b.subarray(0, this.at)
  }
}

// ------------------------------------------------------------------ códigos

/** Los largos de los códigos, de `most` bits como mucho, para lo que sale cada símbolo. */
function lengthsOf(count: ArrayLike<number>, n: number, most: number): Uint8Array {
  const out = new Uint8Array(n), used: number[] = []
  for (let i = 0; i < n; i++) if (count[i]) used.push(i)
  if (!used.length) return out
  if (used.length === 1) {
    out[used[0]] = 1
    return out
  }
  for (let floor = 1; ; floor *= 2) {
    // Dos colas ya ordenadas: las hojas y lo que se va juntando
    const leaves = used.map((s) => ({ w: Math.max(count[s], floor), s, a: -1, b: -1 })).sort((x, y) => x.w - y.w || x.s - y.s), all = leaves.slice()
    let i = 0, j = leaves.length
    const least = (): number => (i < leaves.length && (j >= all.length || all[i].w <= all[j].w) ? i++ : j++)
    for (let k = 1; k < leaves.length; k++) { const a = least(), b = least(); all.push({ w: all[a].w + all[b].w, s: -1, a, b }) }
    const deep = new Uint8Array(all.length)
    let worst = 0
    for (let k = all.length - 1; k >= 0; k--) {
      const { s, a, b } = all[k]
      if (s < 0) deep[a] = deep[b] = deep[k] + 1
      else (out[s] = deep[k]), (worst = Math.max(worst, deep[k]))
    }
    // Demasiado largos: se hace como si lo que casi no sale saliera más
    if (worst <= most) return out
  }
}
function codesOf(lengths: Uint8Array): Uint16Array {
  const out = new Uint16Array(lengths.length), count = new Int32Array(17), next = new Int32Array(17)
  for (const l of lengths) count[l]++
  count[0] = 0
  for (let n = 1, code = 0; n <= 16; n++) next[n] = code = (code + count[n - 1]) << 1
  for (let s = 0; s < lengths.length; s++) { const n = lengths[s]; let c = next[n]++, r = 0; if (!n) continue; for (let i = 0; i < n; i++) (r = (r << 1) | (c & 1)), (c >>= 1); out[s] = r }
  return out
}
const ORDER = [17, 18, 0, 1, 2, 3, 4, 5, 16, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]
/** Un código y su manera de decirlo. `one`: solo hay un símbolo, y no ocupa nada. */
type Code = { lengths: Uint8Array; codes: Uint16Array; one: boolean }
function writeCode(w: Bits, count: ArrayLike<number>, n: number): Code {
  const used: number[] = []
  for (let i = 0; i < n && used.length < 3; i++) if (count[i]) used.push(i)
  if (used.length < 3 && used.every((s) => s < 256)) {
    const [a = 0, b] = used
    w.put(1, 1)
    w.put(b === undefined ? 0 : 1, 1)
    w.put(a > 1 ? 1 : 0, 1)
    w.put(a, a > 1 ? 8 : 1)
    if (b !== undefined) w.put(b, 8)
    const lengths = new Uint8Array(n)
    lengths[a] = 1
    if (b !== undefined) lengths[b] = 1
    return { lengths, codes: codesOf(lengths), one: b === undefined }
  }
  const lengths = lengthsOf(count, n, 15), items: number[] = []
  // Los largos, con lo que se repite dicho de una vez
  for (let i = 0, was = 8; i < n; ) {
    const v = lengths[i]
    let run = 1
    while (i + run < n && lengths[i + run] === v) run++
    i += run
    if (!v) {
      while (run >= 11) { const k = Math.min(138, run); items.push(18, k - 11); run -= k }
      if (run >= 3) items.push(17, run - 3), (run = 0)
      while (run-- > 0) items.push(0, 0)
      continue
    }
    if (v !== was) items.push(v, 0), run--, (was = v)
    while (run >= 3) { const k = Math.min(6, run); items.push(16, k - 3); run -= k }
    while (run-- > 0) items.push(v, 0)
  }
  const small = new Uint32Array(19)
  for (let i = 0; i < items.length; i += 2) small[items[i]]++
  const own = lengthsOf(small, 19, 7), codes = codesOf(own), one = small.filter((v) => v).length === 1
  let last = 19
  while (last > 4 && !own[ORDER[last - 1]]) last--
  w.put(0, 1)
  w.put(last - 4, 4)
  for (let i = 0; i < last; i++) w.put(own[ORDER[i]], 3)
  w.put(0, 1)
  for (let i = 0; i < items.length; i += 2) {
    const s = items[i]
    if (!one) w.put(codes[s], own[s])
    if (s === 16) w.put(items[i + 1], 2)
    else if (s === 17) w.put(items[i + 1], 3)
    else if (s === 18) w.put(items[i + 1], 7)
  }
  let kinds = 0
  for (let i = 0; i < n; i++) if (lengths[i]) kinds++
  return { lengths, codes: codesOf(lengths), one: kinds === 1 }
}

// ------------------------------------------------------------------ trozos repetidos

/** Un salto o un largo: en qué símbolo cae y con cuántos bits más. */
function prefix(v: number): { s: number; n: number; x: number } {
  if (v <= 4) return { s: v - 1, n: 0, x: 0 }
  const d = v - 1, high = 31 - Math.clz32(d), second = (d >> (high - 1)) & 1
  return { s: 2 * high + second, n: high - 1, x: d & ((1 << (high - 1)) - 1) }
}
/** El nombre corto de los puntos más cercanos. */
function nearby(w: number): Map<number, number> {
  const out = new Map<number, number>()
  for (let i = 119; i >= 0; i--) { const d = NEAR[i * 2] + NEAR[i * 2 + 1] * w; if (d >= 1) out.set(d, i + 1) }
  return out
}
const HASH = 16, FAR = (1 << 20) - 120, LONG = 4096
/**
 * Lo que hay que escribir, en ternas: un punto (color, 0, 0), uno de los recientes (cuál, 0, 1), o un trozo de antes (largo, a qué distancia, 2).
 * `bits`: cuántos puntos recientes se recuerdan, en potencias de dos.
 */
function parse(p: Uint32Array, w: number, bits: number): { items: Uint32Array; n: number } {
  const n = p.length, head = new Int32Array(1 << HASH).fill(-1), prev = new Int32Array(n), items = new Uint32Array(n * 3 + 3), cache = bits ? new Uint32Array(1 << bits) : null, held = bits ? new Uint8Array(1 << bits) : null, shift = 32 - bits
  let k = 0
  const key = (i: number): number => (Math.imul(p[i], 0x9e3779b1) ^ Math.imul(p[i + 1], 0x85ebca6b)) >>> (32 - HASH), keep = (i: number): void => { if (cache) { const h = Math.imul(0x1e35a7bd, p[i]) >>> shift; cache[h] = p[i]; held![h] = 1 } }
  const put = (i: number): void => { if (i + 1 < n) { const h = key(i); prev[i] = head[h]; head[h] = i } }
  let best = 0, from = 0
  const find = (i: number): void => {
    best = 0
    if (i + 2 >= n) return
    const most = Math.min(LONG, n - i)
    // Lo de encima y lo de al lado, siempre; y luego lo que empieza igual, de lo más cercano a lo más lejano
    for (const c of [i - 1, i - w]) if (c >= 0) { let l = 0; while (l < most && p[c + l] === p[i + l]) l++; if (l > best) (best = l), (from = c) }
    for (let c = head[key(i)], tries = 40; c >= 0 && tries-- > 0 && i - c < FAR && best < most; c = prev[c]) {
      if (p[c + best] !== p[i + best]) continue
      let l = 0
      while (l < most && p[c + l] === p[i + l]) l++
      if (l > best + (i - c > 4096 ? 1 : 0)) (best = l), (from = c)
    }
  }
  for (let i = 0; i < n; ) {
    find(i)
    if (best >= 3) {
      // ¿Es más largo el que empieza en el siguiente? Entonces este punto va suelto
      const l = best, f = from
      if (l < 64 && i + 1 < n) { put(i); find(i + 1); if (best > l + 1) { single(i); keep(i); i++; continue } }
      items[k++] = l
      items[k++] = i - f
      items[k++] = 2
      for (let j = 0; j < l; j++) { if (j || l >= 64) put(i + j); keep(i + j) }
      i += l
      continue
    }
    single(i)
    keep(i)
    put(i)
    i++
  }
  function single(i: number): void {
    const h = cache ? Math.imul(0x1e35a7bd, p[i]) >>> shift : 0
    if (cache && held![h] && cache[h] === p[i]) (items[k++] = h), (items[k++] = 0), (items[k++] = 1)
    else (items[k++] = p[i]), (items[k++] = 0), (items[k++] = 0)
  }
  return { items: items.subarray(0, k), n: k / 3 }
}

/** Cuántas veces sale cada símbolo de los cinco códigos: verde y largos y recientes, rojo, azul, opacidad y distancias. */
const sizesOf = (bits: number): number[] => [280 + (bits ? 1 << bits : 0), 256, 256, 256, 40]
const costOf = (h: Uint32Array, from: number, n: number): number => {
  let sum = 0, bits = 0
  for (let i = from; i < from + n; i++) { const v = h[i]; if (v) (sum += v), (bits -= v * Math.log2(v)) }
  return sum ? bits + sum * Math.log2(sum) : 0
}
/** Escribe una tanda de puntos. `main`: la imagen, que puede llevar varios juegos de códigos. */
function plane(w: Bits, p: Uint32Array, width: number, height: number, main: boolean, cacheBits = 0): void {
  const { items } = parse(p, width, cacheBits), near = nearby(width), sizes = sizesOf(cacheBits), at = [0, sizes[0], sizes[0] + 256, sizes[0] + 512, sizes[0] + 768], room = at[4] + 40
  w.put(cacheBits ? 1 : 0, 1)
  if (cacheBits) w.put(cacheBits, 4)
  // Las distancias, con su nombre
  for (let k = 0; k < items.length; k += 3) if (items[k + 2] === 2) items[k + 1] = near.get(items[k + 1]) ?? items[k + 1] + 120
  const tally = (h: Uint32Array, o: number, k: number): void => {
    if (items[k + 2] === 0) { const v = items[k]; h[o + ((v >>> 8) & 255)]++; h[o + at[1] + ((v >>> 16) & 255)]++; h[o + at[2] + (v & 255)]++; h[o + at[3] + (v >>> 24)]++ }
    else if (items[k + 2] === 1) h[o + 280 + items[k]]++
    else { h[o + 256 + prefix(items[k]).s]++; h[o + at[4] + prefix(items[k + 1]).s]++ }
  }
  let groups = 1, zone: Uint8Array | null = null, zoneBits = 0, zoneW = 0
  let hist: Uint32Array = new Uint32Array(room)
  if (main && width * height > 4096) {
    zoneBits = Math.min(9, Math.max(4, Math.ceil(Math.log2(Math.sqrt((width * height) / 1200)))))
    zoneW = (width + (1 << zoneBits) - 1) >> zoneBits
    const zones = zoneW * ((height + (1 << zoneBits) - 1) >> zoneBits), own = new Uint32Array(zones * room)
    for (let k = 0, i = 0; k < items.length; k += 3) { const x = i % width, y = (i - x) / width; tally(own, ((y >> zoneBits) * zoneW + (x >> zoneBits)) * room, k); i += items[k + 2] === 2 ? items[k] : 1 }
    ;({ zone, hist, groups } = gather(own, zones, room, sizes, at))
  } else for (let k = 0; k < items.length; k += 3) tally(hist, 0, k)
  if (main) {
    w.put(groups > 1 ? 1 : 0, 1)
    if (groups > 1) {
      w.put(zoneBits - 2, 3)
      plane(w, Uint32Array.from(zone!, (g) => g << 8), zoneW, zone!.length / zoneW, false)
    }
  }
  const codes: Code[][] = []
  for (let g = 0; g < groups; g++) codes.push(sizes.map((n, c) => writeCode(w, hist.subarray(g * room + at[c], g * room + at[c] + n), n)))
  const say = (c: Code, s: number): void => { if (!c.one) w.put(c.codes[s], c.lengths[s]) }
  for (let k = 0, i = 0; k < items.length; k += 3) {
    let own = codes[0]
    if (groups > 1) { const x = i % width, y = (i - x) / width; own = codes[zone![(y >> zoneBits) * zoneW + (x >> zoneBits)]] }
    const a = items[k], what = items[k + 2]
    if (what === 0) (say(own[0], (a >>> 8) & 255), say(own[1], (a >>> 16) & 255), say(own[2], a & 255), say(own[3], a >>> 24))
    else if (what === 1) say(own[0], 280 + a)
    else {
      const l = prefix(a), d = prefix(items[k + 1])
      say(own[0], 256 + l.s)
      w.put(l.x, l.n)
      say(own[4], d.s)
      w.put(d.x, d.n)
    }
    i += what === 2 ? a : 1
  }
}
/** Junta las zonas que se parecen: unos pocos juegos de códigos para todas. */
function gather(own: Uint32Array, zones: number, room: number, sizes: number[], at: number[]): { zone: Uint8Array; hist: Uint32Array; groups: number } {
  const most = Math.min(32, zones), total = new Uint32Array(zones)
  for (let z = 0; z < zones; z++) for (let i = 0; i < room; i++) total[z] += own[z * room + i]
  // Se empieza por zonas repartidas de la que menos cuesta a la que más
  const price = (h: Uint32Array, o: number): number => sizes.reduce((s, n, c) => s + costOf(h, o + at[c], n), 0), each = Float64Array.from({ length: zones }, (_, z) => price(own, z * room) / Math.max(1, total[z])), order = Array.from({ length: zones }, (_, z) => z).sort((a, b) => each[a] - each[b])
  const zone = new Uint8Array(zones)
  order.forEach((z, i) => (zone[z] = Math.floor((i * most) / zones)))
  let sums: Uint32Array = new Uint32Array(0)
  const groups = most
  const add = (): void => { sums = new Uint32Array(groups * room); for (let z = 0; z < zones; z++) { const o = zone[z] * room; for (let i = 0; i < room; i++) sums[o + i] += own[z * room + i] } }
  add()
  for (let turn = 0; turn < 3; turn++) {
    // Lo que costaría cada símbolo con cada juego
    const bits = new Float32Array(groups * room)
    for (let g = 0; g < groups; g++) sizes.forEach((n, c) => { let s = 0; const o = g * room + at[c]; for (let i = 0; i < n; i++) s += sums[o + i]; const top = Math.log2(s + n * 0.02 + 1e-9); for (let i = 0; i < n; i++) bits[o + i] = top - Math.log2(sums[o + i] + 0.02) })
    for (let z = 0; z < zones; z++) {
      const h = z * room, used: number[] = []
      for (let i = 0; i < room; i++) if (own[h + i]) used.push(i)
      let least = Infinity
      for (let g = 0; g < groups; g++) { let s = 0; for (const i of used) s += own[h + i] * bits[g * room + i]; if (s < least) (least = s), (zone[z] = g) }
    }
    add()
  }
  // Y los que no compensan lo que ocupa decir sus códigos, con el que más se les parezca
  const alive = Array.from({ length: groups }, (_, g) => g).filter((g) => sums.subarray(g * room, (g + 1) * room).some((v) => v)), HEAD = 900, cost = new Map(alive.map((g) => [g, price(sums, g * room)])), into = new Map(alive.map((g) => [g, g])), both = new Uint32Array(room)
  for (;;) {
    let best = 0, pair: [number, number] | null = null
    for (const a of alive) for (const b of alive) {
      if (a >= b) continue
      for (let i = 0; i < room; i++) both[i] = sums[a * room + i] + sums[b * room + i]
      const gain = cost.get(a)! + cost.get(b)! + HEAD - price(both, 0)
      if (gain > best) (best = gain), (pair = [a, b])
    }
    if (!pair) break
    const [a, b] = pair
    for (let i = 0; i < room; i++) sums[a * room + i] += sums[b * room + i]
    cost.set(a, price(sums, a * room))
    alive.splice(alive.indexOf(b), 1)
    for (const [k, v] of into) if (v === b) into.set(k, a)
  }
  const hist = new Uint32Array(alive.length * room)
  alive.forEach((g, i) => hist.set(sums.subarray(g * room, (g + 1) * room), i * room))
  // Una zona que es toda copia de otra no pide ningún código: con cualquiera va bien
  for (let z = 0; z < zones; z++) zone[z] = Math.max(0, alive.indexOf(into.get(zone[z]) ?? -1))
  return { zone, hist, groups: alive.length }
}

// ------------------------------------------------------------------ lo que se adivina

const MODES = [1, 2, 11, 12, 7, 13, 5, 10]
export type GuessWork = { p: Uint32Array; out: Uint32Array; map: Uint32Array; w: number; h: number; bits: number }
/** Resta los cuatro colores a la vez: lo que se lleva uno lo pagan los bits de relleno de al lado, no el color siguiente. */
const minus = (a: number, b: number): number => ((0xff00ff + ((a & 0xff00ff00) >>> 0) - ((b & 0xff00ff00) >>> 0)) & 0xff00ff00) | ((0xff00ff00 + (a & 0xff00ff) - (b & 0xff00ff)) & 0xff00ff)
/** Por zonas, filas [from, to) de ellas: la manera de adivinar que menos deja por decir, y lo que queda. */
export function webpGuess({ p, out, map, w, h, bits }: GuessWork, from: number, to: number): void {
  const side = 1 << bits, cols = (w + side - 1) >> bits, hist = new Uint32Array(1024)
  const at = (mode: number, i: number, x: number, y: number): number => (!y ? (x ? p[i - 1] : 0xff000000) : !x ? p[i - w] : guess(mode, p[i - 1], p[i - w], p[i - w + 1], p[i - w - 1]))
  for (let ty = from; ty < to; ty++) for (let tx = 0; tx < cols; tx++) {
    const x0 = tx << bits, y0 = ty << bits, x1 = Math.min(w, x0 + side), y1 = Math.min(h, y0 + side)
    let least = Infinity, best = 11
    for (const mode of MODES) {
      hist.fill(0)
      // Con una fila de cada dos basta para saberlo
      for (let y = y0; y < y1; y += 2) for (let x = x0, i = y * w + x0; x < x1; x++, i++) { const d = minus(p[i], at(mode, i, x, y)); hist[d & 255]++; hist[256 + ((d >>> 8) & 255)]++; hist[512 + ((d >>> 16) & 255)]++; hist[768 + (d >>> 24)]++ }
      let cost = 0
      for (let c = 0; c < 4; c++) for (let i = 0; i < 256; i++) { const v = hist[c * 256 + i]; if (v) cost += v * (Math.min(i, 256 - i) * 0.12 - Math.log2(v)) }
      if (cost < least) (least = cost), (best = mode)
    }
    map[ty * cols + tx] = 0xff000000 | (best << 8)
    for (let y = y0; y < y1; y++) for (let x = x0, i = y * w + x0; x < x1; x++, i++) out[i] = minus(p[i], at(best, i, x, y))
  }
}

/** El trozo VP8L de una imagen RGB o RGBA de 8 bits. `bare`: sin su cabecera (la opacidad de una con pérdida). */
export function encodeVP8L(px: Uint8Array | Uint8ClampedArray, channels: 3 | 4, width: number, height: number, bare = false): Uint8Array {
  const a = squeeze(px, channels, width, height, bare, true)
  if (!bare) return a
  // Una opacidad siempre cabe en una paleta, pero si es suave ocupa menos por lo que cambia de un punto a otro
  const b = squeeze(px, channels, width, height, bare, false)
  return b.length < a.length ? b : a
}
function squeeze(px: Uint8Array | Uint8ClampedArray, channels: 3 | 4, width: number, height: number, bare: boolean, few: boolean): Uint8Array {
  return scratch(() => {
    const n = width * height, w = new Bits(), p = room(Uint32Array, n, false), colors = new Set<number>()
    let alpha = false
    for (let i = 0, o = 0; i < n; i++, o += channels) {
      const a = channels === 4 ? px[o + 3] : 255
      if (a < 255) alpha = true
      p[i] = (a << 24) | (px[o] << 16) | (px[o + 1] << 8) | px[o + 2]
      if (colors.size <= 256) colors.add(p[i])
    }
    if (!bare) (w.put(0x2f, 8), w.put(width - 1, 14), w.put(height - 1, 14), w.put(alpha ? 1 : 0, 1), w.put(0, 3))
    if (few && colors.size <= 256) {
      // Pocos colores: una paleta, y si son muy pocos, varios puntos juntos
      const list = [...colors].sort((a, b) => a - b), size = list.length, pack = size <= 2 ? 3 : size <= 4 ? 2 : size <= 16 ? 1 : 0, own = (width + (1 << pack) - 1) >> pack, each = 8 >> pack, index = new Map(list.map((c, i) => [c, i])), q = new Uint32Array(own * height)
      w.put(1, 1)
      w.put(3, 2)
      w.put(size - 1, 8)
      plane(w, Uint32Array.from(list, (c, i) => (i ? minus(c, list[i - 1]) : c)), size, 1, false)
      for (let y = 0, i = 0; y < height; y++) for (let x = 0; x < width; x++, i++) q[y * own + (x >> pack)] |= index.get(p[i])! << (8 + (x & ((1 << pack) - 1)) * each)
      for (let i = 0; i < q.length; i++) q[i] |= 0xff000000
      w.put(0, 1)
      plane(w, q, own, height, true)
      return w.end()
    }
    // El rojo y el azul, por lo que se apartan del verde; y todo, por lo que se aparta de lo que se adivina
    for (let i = 0; i < n; i++) { const v = p[i], g = (v >>> 8) & 255; p[i] = (v & 0xff00ff00) | ((((v >>> 16) - g) & 255) << 16) | ((v - g) & 255) }
    w.put(1, 1)
    w.put(2, 2)
    const bits = n > 4e6 ? 5 : 4, cols = (width + (1 << bits) - 1) >> bits, rows = (height + (1 << bits) - 1) >> bits, out = room(Uint32Array, n, false), map = room(Uint32Array, cols * rows, false)
    share("webpGuess", webpGuess, { p, out, map, w: width, h: height, bits }, rows, 2)
    w.put(1, 1)
    w.put(0, 2)
    w.put(bits - 2, 3)
    plane(w, Uint32Array.from(map), cols, rows, false)
    w.put(0, 1)
    plane(w, out, width, height, true, 0)
    return w.end()
  })
}
/** Una imagen en WebP, sin perder nada. */
export function encodeWebP(px: Uint8Array | Uint8ClampedArray, channels: 3 | 4, width: number, height: number): Buffer {
  return riff({ type: "VP8L", data: encodeVP8L(px, channels, width, height) })
}
