// La compresión PIZ de OpenEXR: los números que salen, seguidos; una onda que junta los vecinos, y Huffman. Es la que menos ocupa con grano. Sigue a
// ImfPizCompressor, ImfWav e ImfHuf bit a bit: lo que se escribe aquí lo lee cualquiera.

// ------------------------------------------------------------------ la onda

const A = 1 << 15, MASK = 65535
let u = 0, v = 0
/** Dos números en su media y su diferencia. Con menos de 14 bits caben sin dar la vuelta. */
function join(a: number, b: number, small: boolean): void {
  if (small) {
    const x = (a << 16) >> 16, y = (b << 16) >> 16
    u = ((x + y) >> 1) & MASK
    v = (x - y) & MASK
    return
  }
  const ao = (a + A) & MASK, d = ao - b
  let m = (ao + b) >> 1
  if (d < 0) m = (m + A) & MASK
  u = m
  v = d & MASK
}
function split(l: number, h: number, small: boolean): void {
  if (small) {
    const hs = (h << 16) >> 16, a = ((l << 16) >> 16) + (hs & 1) + (hs >> 1)
    u = a & MASK
    v = (a - hs) & MASK
    return
  }
  const b = (l - (h >> 1)) & MASK
  u = (h + b - A) & MASK
  v = b
}
/** `d` a partir de `at`: `nx` números cada `ox`, en `ny` filas cada `oy`. `most`: el mayor que hay. */
export function waveIn(d: Uint16Array, at: number, nx: number, ox: number, ny: number, oy: number, most: number): void {
  const small = most < 1 << 14, n = Math.min(nx, ny)
  for (let p = 1, q = 2; q <= n; p = q, q <<= 1) {
    const oy1 = oy * p, oy2 = oy * q, ox1 = ox * p, ox2 = ox * q, ey = at + oy * (ny - q)
    let py = at
    for (; py <= ey; py += oy2) {
      let px = py
      for (const ex = py + ox * (nx - q); px <= ex; px += ox2) {
        const p01 = px + ox1, p10 = px + oy1, p11 = p10 + ox1
        join(d[px], d[p01], small)
        const i00 = u, i01 = v
        join(d[p10], d[p11], small)
        const i10 = u, i11 = v
        join(i00, i10, small)
        d[px] = u
        d[p10] = v
        join(i01, i11, small)
        d[p01] = u
        d[p11] = v
      }
      if (nx & p) {
        join(d[px], d[px + oy1], small)
        d[px] = u
        d[px + oy1] = v
      }
    }
    if (ny & p) for (let px = py, ex = py + ox * (nx - q); px <= ex; px += ox2) {
      join(d[px], d[px + ox1], small)
      d[px] = u
      d[px + ox1] = v
    }
  }
}
export function waveOut(d: Uint16Array, at: number, nx: number, ox: number, ny: number, oy: number, most: number): void {
  const small = most < 1 << 14, n = Math.min(nx, ny)
  let p = 1
  while (p <= n) p <<= 1
  p >>= 1
  for (let q = p, h = p >> 1; h >= 1; q = h, h >>= 1) {
    const oy1 = oy * h, oy2 = oy * q, ox1 = ox * h, ox2 = ox * q, ey = at + oy * (ny - q)
    let py = at
    for (; py <= ey; py += oy2) {
      let px = py
      for (const ex = py + ox * (nx - q); px <= ex; px += ox2) {
        const p01 = px + ox1, p10 = px + oy1, p11 = p10 + ox1
        split(d[px], d[p10], small)
        const i00 = u, i10 = v
        split(d[p01], d[p11], small)
        const i01 = u, i11 = v
        split(i00, i01, small)
        d[px] = u
        d[p01] = v
        split(i10, i11, small)
        d[p10] = u
        d[p11] = v
      }
      if (nx & h) {
        split(d[px], d[px + oy1], small)
        d[px] = u
        d[px + oy1] = v
      }
    }
    if (ny & h) for (let px = py, ex = py + ox * (nx - q); px <= ex; px += ox2) {
      split(d[px], d[px + ox1], small)
      d[px] = u
      d[px + ox1] = v
    }
  }
}

// ------------------------------------------------------------------ Huffman

const SYMBOLS = 65537
/** Cómo se cuentan los ceros seguidos en la tabla de largos. */
const SHORT = 59, LONG = 63, FEW = 6, MANY = 261
/** Con códigos de más bits no caben en un entero de aquí. */
const LONGEST = 30

/** Los bits que lleva cada número, por lo que sale (en el sitio de `freq`). Si alguno pasa de LONGEST, se aplana la cuenta y se repite. */
function lengthsOf(freq: Uint32Array, first: number, last: number): Uint8Array {
  const out = new Uint8Array(SYMBOLS), used: number[] = []
  for (let i = first; i <= last; i++) if (freq[i]) used.push(i)
  if (used.length === 1) {
    out[used[0]] = 1
    return out
  }
  const n = used.length, up = new Int32Array(2 * n - 1), weight = new Float64Array(2 * n - 1), depth = new Uint8Array(2 * n - 1)
  for (let soft = 0; ; soft = soft ? soft * 4 : 1) {
    const cost = (s: number): number => freq[s] + soft, order = Uint32Array.from(used.keys()).sort((a, b) => cost(used[a]) - cost(used[b]) || a - b)
    // Dos colas: las hojas de menos a más y los nudos, que salen ya ordenados
    for (let i = 0; i < n; i++) weight[i] = cost(used[order[i]])
    let leaf = 0, knot = n
    for (let k = n; k < 2 * n - 1; k++) {
      const least = (): number => (leaf < n && (knot >= k || weight[leaf] <= weight[knot]) ? leaf++ : knot++), a = least(), b = least()
      weight[k] = weight[a] + weight[b]
      up[a] = up[b] = k
    }
    let most = 0
    depth[2 * n - 2] = 0
    for (let k = 2 * n - 3; k >= 0; k--) depth[k] = depth[up[k]] + 1
    for (let i = 0; i < n; i++) {
      out[used[order[i]]] = depth[i]
      if (depth[i] > most) most = depth[i]
    }
    if (most <= LONGEST) return out
  }
}
/** El código de cada número, según sus largos (los más largos, los más bajos). */
function codesOf(lengths: Uint8Array): Uint32Array {
  const next = new Float64Array(60), out = new Uint32Array(SYMBOLS)
  for (let i = 0; i < SYMBOLS; i++) next[lengths[i]]++
  let c = 0
  for (let l = 58; l > 0; l--) {
    const up = Math.floor((c + next[l]) / 2)
    next[l] = c
    c = up
  }
  for (let i = 0; i < SYMBOLS; i++) if (lengths[i]) out[i] = next[lengths[i]]++
  return out
}

/** Comprime `n` números en `out` a partir de `at`. Devuelve dónde acaba. */
export function pack(d: Uint16Array, n: number, out: Uint8Array, at: number): number {
  if (!n) return at
  const freq = new Uint32Array(SYMBOLS), view = new DataView(out.buffer, out.byteOffset, out.byteLength)
  for (let i = 0; i < n; i++) freq[d[i]]++
  let first = 0, last = SYMBOLS - 1
  while (!freq[first]) first++
  while (!freq[last]) last--
  // Un número más, que dice «el de antes, tantas veces»
  freq[++last] = 1
  const bits = lengthsOf(freq, first, last), codes = codesOf(bits)
  let o = at + 20, acc = 0, have = 0
  const put = (count: number, value: number): void => {
    // De 8 en 8: caben siempre
    while (count > 0) {
      const take = Math.min(count, 8 - have)
      acc = (acc << take) | ((value >>> (count - take)) & ((1 << take) - 1))
      have += take
      count -= take
      if (have === 8) {
        out[o++] = acc
        acc = have = 0
      }
    }
  }
  for (let i = first; i <= last; i++) {
    if (!bits[i]) {
      let zeros = 1
      while (i < last && zeros < MANY && !bits[i + 1]) (i++, zeros++)
      if (zeros >= 2) {
        if (zeros >= FEW) (put(6, LONG), put(8, zeros - FEW))
        else put(6, SHORT + zeros - 2)
        continue
      }
    }
    put(6, bits[i])
  }
  if (have) out[o++] = acc << (8 - have)
  const table = o - at - 20, from = o, runBits = bits[last], run = codes[last]
  acc = have = 0
  // Los códigos, con sitio para 32 bits de una vez
  let hold = 0, held = 0, total = 0
  const emit = (count: number, value: number): void => {
    total += count
    if (held + count > 32) {
      const room = 32 - held, rest = count - room
      hold = ((room === 32 ? 0 : hold << room) | (value >>> rest)) >>> 0
      out[o++] = hold >>> 24
      out[o++] = hold >>> 16
      out[o++] = hold >>> 8
      out[o++] = hold
      hold = rest === 32 ? value : value & ((1 << rest) - 1)
      held = rest
      return
    }
    hold = count === 32 ? value : ((hold << count) | value) >>> 0
    held += count
  }
  const say = (s: number, more: number): void => {
    const l = bits[s], c = codes[s]
    if (l + runBits + 8 < l * more) {
      emit(l, c)
      emit(runBits, run)
      emit(8, more)
    } else for (let k = 0; k <= more; k++) emit(l, c)
  }
  let s = d[0], more = 0
  for (let i = 1; i < n; i++) {
    if (d[i] === s && more < 255) {
      more++
      continue
    }
    say(s, more)
    more = 0
    s = d[i]
  }
  say(s, more)
  for (; held >= 8; held -= 8) out[o++] = hold >>> (held - 8)
  if (held) out[o++] = hold << (8 - held)
  view.setUint32(at, first, true)
  view.setUint32(at + 4, last, true)
  view.setUint32(at + 8, table, true)
  view.setUint32(at + 12, total, true)
  view.setUint32(at + 16, 0, true)
  return from + ((total + 7) >> 3)
}

/** Bits que se miran de golpe al leer. */
const FAST = 14
/** Descomprime en `d`. false = está dañado. */
export function unpack(b: Uint8Array, at: number, size: number, d: Uint16Array, n: number): boolean {
  if (!n) return true
  if (size < 20) return false
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength), first = view.getUint32(at, true), last = view.getUint32(at + 4, true), nBits = view.getUint32(at + 12, true), end = at + size
  if (first >= SYMBOLS || last >= SYMBOLS || first > last) return false
  let p = at + 20, acc = 0, have = 0
  const get = (count: number): number => {
    while (have < count) {
      acc = ((acc << 8) | (p < end ? b[p] : 0)) & 0xffffff
      p++
      have += 8
    }
    have -= count
    return (acc >>> have) & ((1 << count) - 1)
  }
  const bits = new Uint8Array(SYMBOLS)
  for (let i = first; i <= last; i++) {
    const l = get(6)
    if (l < SHORT) bits[i] = l
    else i += (l === LONG ? get(8) + FEW : l - SHORT + 2) - 1
    if (i > last || p > end) return false
  }
  // Por largo: el primer código, y dónde empiezan sus números en `list`, que van por largo y por orden
  const count = new Uint32Array(60), base = new Float64Array(60), from = new Uint32Array(60), fast = new Uint32Array(1 << FAST)
  for (let i = first; i <= last; i++) count[bits[i]]++
  count[0] = 0
  let c = 0, longest = 0
  for (let l = 58; l > 0; l--) {
    base[l] = c
    if (count[l] && !longest) longest = l
    c = Math.floor((c + count[l]) / 2)
  }
  if (longest > 48) return false
  let seen = 0
  for (let l = 1; l <= 58; l++) (from[l] = seen), (seen += count[l])
  const list = new Uint32Array(seen), fill = from.slice()
  for (let i = first; i <= last; i++) if (bits[i]) {
    const l = bits[i], k = fill[l]++
    list[k] = i
    if (l <= FAST) {
      const code = base[l] + k - from[l]
      if (code >= 2 ** l) return false
      fast.fill((l << 17) | i, code << (FAST - l), (code + 1) << (FAST - l))
    }
  }
  p = view.getUint32(at + 8, true) + at + 20
  if (p + Math.ceil(nBits / 8) > end) return false
  // Se miran 14 bits de golpe; los códigos más largos, que casi no salen, de uno en uno por su sitio
  const stop = p + Math.ceil(nBits / 8)
  let left = nBits, o = 0
  acc = have = 0
  while (o < n) {
    if (left <= 0) return false
    while (have <= 24) {
      acc = (acc << 8) | (p < stop ? b[p] : 0)
      p++
      have += 8
    }
    const e = fast[(acc >>> (have - FAST)) & ((1 << FAST) - 1)]
    let l = e >>> 17, s = e & 0x1ffff
    if (l) have -= l
    else {
      // Dónde va, contando bits desde el principio
      const here = p * 8 - have
      let code = 0
      for (l = 1; l <= longest; l++) {
        const k = here + l - 1, byte = k >> 3
        code = code * 2 + (byte < stop ? (b[byte] >> (7 - (k & 7))) & 1 : 0)
        if (l > FAST && count[l] && code >= base[l] && code - base[l] < count[l]) {
          s = list[from[l] + code - base[l]]
          break
        }
      }
      if (l > longest) return false
      const next = here + l
      p = next >> 3
      acc = p < stop ? b[p] : 0
      p++
      have = 8 - (next & 7)
    }
    left -= l
    if (s !== last) {
      d[o++] = s
      continue
    }
    if (!o) return false
    while (have <= 24) {
      acc = (acc << 8) | (p < stop ? b[p] : 0)
      p++
      have += 8
    }
    have -= 8
    left -= 8
    const times = (acc >>> have) & 255, v = d[o - 1]
    if (o + times > n) return false
    for (const end = o + times; o < end; o++) d[o] = v
  }
  return true
}
