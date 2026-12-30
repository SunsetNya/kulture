// Leer un fotograma suelto de VP8 (RFC 6386), que es lo que lleva un WebP con pérdida: cuadros de 16 × 16 que se adivinan por los de al lado y se corrigen
// con unos pocos números, un repaso a los cantos y el color, que va a la mitad, ampliado como lo amplía el lector de Google.

import { AC_STEPS, COEF_CHANGES, COEF_ODDS, DC_STEPS, MODE_ODDS } from "./webp-tables.ts"

/** Un trozo codificado bit a bit, cada uno con su probabilidad. */
class Coin {
  private readonly b: Uint8Array
  private at: number
  private readonly to: number
  private value = 0
  private range = 255
  private bits = -8
  constructor(b: Uint8Array, at: number, to: number) {
    this.b = b
    this.at = at
    this.to = to
    this.value = (this.next() << 8) | this.next()
    this.bits = 8
  }
  private next(): number {
    if (this.at < this.to) return this.b[this.at++]
    if (this.at++ > this.to + 64) throw new Error("está cortado")
    return 0
  }
  /** ¿Cae del lado que no era `odds` de cada 256? */
  flip(odds: number): number {
    const split = 1 + (((this.range - 1) * odds) >> 8), big = split << 8
    let bit = 0
    if (this.value >= big) {
      this.range -= split
      this.value -= big
      bit = 1
    } else this.range = split
    while (this.range < 128) {
      this.value <<= 1
      this.range <<= 1
      if (!--this.bits) {
        this.bits = 8
        this.value |= this.next()
      }
    }
    return bit
  }
  take(n: number): number {
    let v = 0
    for (; n > 0; n--) v = (v << 1) | this.flip(128)
    return v
  }
  /** Un número con signo, si lo hay. */
  maybe(n: number): number {
    if (!this.flip(128)) return 0
    const v = this.take(n)
    return this.flip(128) ? -v : v
  }
}

const DC = 0, TM = 1, VE = 2, HE = 3, LD = 4, RD = 5, VR = 6, VL = 7, HD = 8, HU = 9
const ZIGZAG = [0, 1, 4, 8, 5, 2, 3, 6, 9, 12, 13, 10, 7, 11, 14, 15], BANDS = [0, 1, 2, 3, 6, 4, 5, 6, 6, 6, 6, 6, 6, 6, 6, 7, 0], EXTRA = [[159], [165, 145], [173, 148, 140], [176, 155, 140, 135], [180, 157, 141, 134, 130], [254, 254, 243, 230, 196, 177, 153, 140, 133, 130, 129]], FROM = [5, 7, 11, 19, 35, 67]

/** Los números de un cuadro de 4 × 4. Devuelve cuántos hay hasta el último que no es cero. */
function tokens(c: Coin, odds: Uint8Array, kind: number, around: number, first: number, dc: number, ac: number, out: Int16Array, at: number): number {
  let p = kind * 264 + BANDS[first] * 33 + around * 11, i = first
  if (!c.flip(odds[p])) return 0
  for (;;) {
    if (!c.flip(odds[p + 1])) {
      if (++i === 16) return 16
      p = kind * 264 + BANDS[i] * 33
      continue
    }
    let v = 1, next = 1
    if (c.flip(odds[p + 2])) {
      next = 2
      if (!c.flip(odds[p + 3])) v = !c.flip(odds[p + 4]) ? 2 : 3 + c.flip(odds[p + 5])
      else {
        const k = !c.flip(odds[p + 6]) ? c.flip(odds[p + 7]) : ((q) => 2 + 2 * q + c.flip(odds[p + 9 + q]))(c.flip(odds[p + 8]))
        v = 0
        for (const o of EXTRA[k]) v = v * 2 + c.flip(o)
        v += FROM[k]
      }
    }
    if (c.flip(128)) v = -v
    out[at + ZIGZAG[i]] = v * (i ? ac : dc)
    if (++i === 16) return 16
    p = kind * 264 + BANDS[i] * 33 + next * 11
    if (!c.flip(odds[p])) return i
  }
}
const mul1 = (a: number): number => ((a * 20091) >> 16) + a, mul2 = (a: number): number => (a * 35468) >> 16
const T = new Int32Array(16)
/** Suma a la imagen lo que dicen los números de un cuadro. */
function add(c: Int16Array, at: number, px: Uint8ClampedArray, o: number, s: number): void {
  for (let i = 0; i < 4; i++) {
    const p0 = c[at + i], p1 = c[at + 4 + i], p2 = c[at + 8 + i], p3 = c[at + 12 + i], a = p0 + p2, b = p0 - p2, cc = mul2(p1) - mul1(p3), d = mul1(p1) + mul2(p3)
    T[i * 4] = a + d
    T[i * 4 + 1] = b + cc
    T[i * 4 + 2] = b - cc
    T[i * 4 + 3] = a - d
  }
  for (let i = 0; i < 4; i++) {
    const p0 = T[i] + 4, p1 = T[4 + i], p2 = T[8 + i], p3 = T[12 + i], a = p0 + p2, b = p0 - p2, cc = mul2(p1) - mul1(p3), d = mul1(p1) + mul2(p3), r = o + i * s
    px[r] += (a + d) >> 3
    px[r + 1] += (b + cc) >> 3
    px[r + 2] += (b - cc) >> 3
    px[r + 3] += (a - d) >> 3
  }
}
/** Las medias de los 16 cuadros, que van aparte. */
function means(c: Int16Array, out: Int16Array): void {
  for (let i = 0; i < 4; i++) {
    const a0 = c[i] + c[12 + i], a1 = c[4 + i] + c[8 + i], a2 = c[4 + i] - c[8 + i], a3 = c[i] - c[12 + i]
    T[i] = a0 + a1
    T[8 + i] = a0 - a1
    T[4 + i] = a3 + a2
    T[12 + i] = a3 - a2
  }
  for (let i = 0; i < 4; i++) {
    const dc = T[i * 4] + 3, a0 = dc + T[i * 4 + 3], a1 = T[i * 4 + 1] + T[i * 4 + 2], a2 = T[i * 4 + 1] - T[i * 4 + 2], a3 = dc - T[i * 4 + 3]
    out[i * 64] = (a0 + a1) >> 3
    out[i * 64 + 16] = (a3 + a2) >> 3
    out[i * 64 + 32] = (a0 - a1) >> 3
    out[i * 64 + 48] = (a3 - a2) >> 3
  }
}
/** Adivina un cuadro grande (16 de luz u 8 de color) por su borde de arriba y el de la izquierda. */
export function big(px: Uint8ClampedArray, o: number, s: number, n: number, mode: number, up: boolean, left: boolean): void {
  if (mode === VE) for (let y = 0; y < n; y++) px.copyWithin(o + y * s, o - s, o - s + n)
  else if (mode === HE) for (let y = 0; y < n; y++) px.fill(px[o + y * s - 1], o + y * s, o + y * s + n)
  else if (mode === TM) {
    const c = px[o - s - 1]
    for (let y = 0; y < n; y++) { const l = px[o + y * s - 1] - c; for (let x = 0; x < n; x++) px[o + y * s + x] = px[o - s + x] + l }
  } else {
    let v = 0
    if (up) for (let x = 0; x < n; x++) v += px[o - s + x]
    if (left) for (let y = 0; y < n; y++) v += px[o + y * s - 1]
    const k = n === 16 ? 4 : 3
    v = up && left ? (v + n) >> (k + 1) : up || left ? (v + (n >> 1)) >> k : 128
    for (let y = 0; y < n; y++) px.fill(v, o + y * s, o + y * s + n)
  }
}
/** Y uno de 4 × 4. `R`: los cuatro puntos de arriba a la derecha, que no siempre son los que tiene encima. */
export function little(px: Uint8ClampedArray, o: number, s: number, mode: number, R: ArrayLike<number>, r: number): void {
  const X = px[o - s - 1], A = px[o - s], B = px[o - s + 1], C = px[o - s + 2], D = px[o - s + 3], E = R[r], F = R[r + 1], G = R[r + 2], H = R[r + 3], I = px[o - 1], J = px[o + s - 1], K = px[o + 2 * s - 1], L = px[o + 3 * s - 1]
  const a3 = (a: number, b: number, c: number): number => (a + 2 * b + c + 2) >> 2, a2 = (a: number, b: number): number => (a + b + 1) >> 1
  const set = (...v: number[]): void => { for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) px[o + y * s + x] = v[y * 4 + x] }
  if (mode === TM) return big(px, o, s, 4, TM, true, true)
  if (mode === DC) { const v = (A + B + C + D + I + J + K + L + 4) >> 3; for (let y = 0; y < 4; y++) px.fill(v, o + y * s, o + y * s + 4) }
  else if (mode === VE) { const a = a3(X, A, B), b = a3(A, B, C), c = a3(B, C, D), d = a3(C, D, E); set(a, b, c, d, a, b, c, d, a, b, c, d, a, b, c, d) }
  else if (mode === HE) { const v = [a3(X, I, J), a3(I, J, K), a3(J, K, L), a3(K, L, L)]; for (let y = 0; y < 4; y++) px.fill(v[y], o + y * s, o + y * s + 4) }
  else if (mode === LD) { const a = a3(A, B, C), b = a3(B, C, D), c = a3(C, D, E), d = a3(D, E, F), e = a3(E, F, G), f = a3(F, G, H), g = a3(G, H, H); set(a, b, c, d, b, c, d, e, c, d, e, f, d, e, f, g) }
  else if (mode === RD) { const a = a3(J, K, L), b = a3(I, J, K), c = a3(X, I, J), d = a3(A, X, I), e = a3(B, A, X), f = a3(C, B, A), g = a3(D, C, B); set(d, e, f, g, c, d, e, f, b, c, d, e, a, b, c, d) }
  else if (mode === VR) { const a = a2(X, A), b = a2(A, B), c = a2(B, C), d = a2(C, D), e = a3(K, J, I), f = a3(J, I, X), g = a3(I, X, A), h = a3(X, A, B), i = a3(A, B, C), j = a3(B, C, D); set(a, b, c, d, g, h, i, j, f, a, b, c, e, g, h, i) }
  else if (mode === VL) { const a = a2(A, B), b = a2(B, C), c = a2(C, D), d = a2(D, E), e = a3(A, B, C), f = a3(B, C, D), g = a3(C, D, E), h = a3(D, E, F), i = a3(E, F, G), j = a3(F, G, H); set(a, b, c, d, e, f, g, h, b, c, d, i, f, g, h, j) }
  else if (mode === HU) { const a = a2(I, J), b = a3(I, J, K), c = a2(J, K), d = a3(J, K, L), e = a2(K, L), f = a3(K, L, L); set(a, b, c, d, c, d, e, f, e, f, L, L, L, L, L, L) }
  else { const a = a2(I, X), b = a2(J, I), c = a2(K, J), d = a2(L, K), e = a3(A, B, C), f = a3(X, A, B), g = a3(I, X, A), h = a3(J, I, X), i = a3(K, J, I), j = a3(L, K, J); set(a, g, f, e, b, h, a, g, c, i, b, h, d, j, c, i) }
}

// ------------------------------------------------------------------ los cantos

const s8 = (v: number): number => (v < -128 ? -128 : v > 127 ? 127 : v)
function soft2(p: Uint8ClampedArray, o: number, s: number): void {
  const p1 = p[o - 2 * s], p0 = p[o - s], q0 = p[o], q1 = p[o + s], a = 3 * (q0 - p0) + s8(p1 - q1), a1 = s8(a + 4) >> 3, a2 = s8(a + 3) >> 3
  p[o - s] = p0 + Math.max(-16, Math.min(15, a2))
  p[o] = q0 - Math.max(-16, Math.min(15, a1))
}
/** Un canto entero. `step` va a través de él y `next` a lo largo. `edge`: es de los que hay entre cuadros grandes. */
function edge(p: Uint8ClampedArray, o: number, step: number, next: number, n: number, limit: number, inner: number, sharp: number, wide: boolean): void {
  const top = limit * 2 + 1
  for (let i = 0; i < n; i++, o += next) {
    const p3 = p[o - 4 * step], p2 = p[o - 3 * step], p1 = p[o - 2 * step], p0 = p[o - step], q0 = p[o], q1 = p[o + step], q2 = p[o + 2 * step], q3 = p[o + 3 * step]
    if (4 * Math.abs(p0 - q0) + Math.abs(p1 - q1) > top) continue
    if (Math.abs(p3 - p2) > inner || Math.abs(p2 - p1) > inner || Math.abs(p1 - p0) > inner || Math.abs(q3 - q2) > inner || Math.abs(q2 - q1) > inner || Math.abs(q1 - q0) > inner) continue
    const steep = Math.abs(p1 - p0) > sharp || Math.abs(q1 - q0) > sharp
    if (steep) soft2(p, o, step)
    else if (wide) {
      const a = s8(3 * (q0 - p0) + s8(p1 - q1)), a1 = (27 * a + 63) >> 7, a2 = (18 * a + 63) >> 7, a3 = (9 * a + 63) >> 7
      p[o - 3 * step] = p2 + a3
      p[o - 2 * step] = p1 + a2
      p[o - step] = p0 + a1
      p[o] = q0 - a1
      p[o + step] = q1 - a2
      p[o + 2 * step] = q2 - a3
    } else {
      const a = 3 * (q0 - p0), a1 = s8(a + 4) >> 3, a2 = s8(a + 3) >> 3, a3 = (a1 + 1) >> 1
      p[o - 2 * step] = p1 + a3
      p[o - step] = p0 + a2
      p[o] = q0 - a1
      p[o + step] = q1 - a3
    }
  }
}
/** El repaso sencillo: solo mira dos puntos a cada lado. */
function edge0(p: Uint8ClampedArray, o: number, step: number, next: number, limit: number): void {
  const top = limit * 2 + 1
  for (let i = 0; i < 16; i++, o += next) if (4 * Math.abs(p[o - step] - p[o]) + Math.abs(p[o - 2 * step] - p[o + step]) <= top) soft2(p, o, step)
}

export type Look = { filter: number; sharp: number; simple: boolean }
/** Repasa los cantos de la imagen, cuadro a cuadro. `level`: la fuerza en cada uno; `inside`: ¿también los de dentro? */
export function soften(Y: Uint8ClampedArray, U: Uint8ClampedArray, V: Uint8ClampedArray, S: number, C: number, mbw: number, mbh: number, level: Uint8Array, inside: Uint8Array, { sharp, simple }: Look): void {
  for (let my = 0, m = 0; my < mbh; my++)
    for (let mx = 0; mx < mbw; mx++, m++) {
      const l = level[m]
      if (!l) continue
      let inner = l
      if (sharp) inner = Math.min(inner >> (sharp > 4 ? 2 : 1), 9 - sharp)
      if (inner < 1) inner = 1
      const steep = l >= 40 ? 2 : l >= 15 ? 1 : 0, limit = 2 * l + inner, wide = limit + 4, y = 16 * S + 16 + my * 16 * S + mx * 16, c = 8 * C + 8 + my * 8 * C + mx * 8
      if (simple) {
        if (mx) edge0(Y, y, 1, S, wide)
        if (inside[m]) for (const k of [4, 8, 12]) edge0(Y, y + k, 1, S, limit)
        if (my) edge0(Y, y, S, 1, wide)
        if (inside[m]) for (const k of [4, 8, 12]) edge0(Y, y + k * S, S, 1, limit)
        continue
      }
      if (mx) edge(Y, y, 1, S, 16, wide, inner, steep, true), edge(U, c, 1, C, 8, wide, inner, steep, true), edge(V, c, 1, C, 8, wide, inner, steep, true)
      if (inside[m]) {
        for (const k of [4, 8, 12]) edge(Y, y + k, 1, S, 16, limit, inner, steep, false)
        edge(U, c + 4, 1, C, 8, limit, inner, steep, false), edge(V, c + 4, 1, C, 8, limit, inner, steep, false)
      }
      if (my) edge(Y, y, S, 1, 16, wide, inner, steep, true), edge(U, c, C, 1, 8, wide, inner, steep, true), edge(V, c, C, 1, 8, wide, inner, steep, true)
      if (inside[m]) {
        for (const k of [4, 8, 12]) edge(Y, y + k * S, S, 1, 16, limit, inner, steep, false)
        edge(U, c + 4 * C, C, 1, 8, limit, inner, steep, false), edge(V, c + 4 * C, C, 1, 8, limit, inner, steep, false)
      }
    }
}

// ------------------------------------------------------------------ el fotograma

/** `most`: puntos que se aceptan. */
export function readVP8(b: Uint8Array, most: number): { width: number; height: number; px: Uint8Array } {
  if (b.length < 10 || b[3] !== 0x9d || b[4] !== 1 || b[5] !== 0x2a || b[0] & 1) throw new Error("está dañado")
  const width = (b[6] | (b[7] << 8)) & 0x3fff, height = (b[8] | (b[9] << 8)) & 0x3fff, size = (b[0] | (b[1] << 8) | (b[2] << 16)) >> 5
  if (!width || !height) throw new Error("está dañado")
  if (width * height > most) throw new Error(`mide ${width} × ${height}, demasiado`)
  const mbw = (width + 15) >> 4, mbh = (height + 15) >> 4, c = new Coin(b, 10, Math.min(b.length, 10 + size))
  c.take(2)
  // Zonas con distinta finura
  const segments = c.flip(128), quant = [0, 0, 0, 0], force = [0, 0, 0, 0], zone = [255, 255, 255]
  let mapped = 0, absolute = 0
  if (segments) {
    mapped = c.flip(128)
    if (c.flip(128)) {
      absolute = c.flip(128)
      for (let i = 0; i < 4; i++) quant[i] = c.maybe(7)
      for (let i = 0; i < 4; i++) force[i] = c.maybe(6)
    }
    if (mapped) for (let i = 0; i < 3; i++) if (c.flip(128)) zone[i] = c.take(8)
  }
  const simple = c.flip(128) === 1, filter = c.take(6), sharp = c.take(3), byRef = [0, 0, 0, 0], byMode = [0, 0, 0, 0], tuned = c.flip(128)
  if (tuned && c.flip(128)) {
    for (let i = 0; i < 4; i++) byRef[i] = c.maybe(6)
    for (let i = 0; i < 4; i++) byMode[i] = c.maybe(6)
  }
  const parts = 1 << c.take(2), q = c.take(7), more = [c.maybe(4), c.maybe(4), c.maybe(4), c.maybe(4), c.maybe(4)]
  c.flip(128)
  const odds = Uint8Array.from(COEF_ODDS)
  for (let i = 0; i < 1056; i++) if (c.flip(COEF_CHANGES[i])) odds[i] = c.take(8)
  const skips = c.flip(128) ? c.take(8) : 0
  const table = 10 + size, coins: Coin[] = []
  for (let i = 0, at = table + 3 * (parts - 1); i < parts; i++) {
    const long = i < parts - 1 ? b[table + i * 3] | (b[table + i * 3 + 1] << 8) | (b[table + i * 3 + 2] << 16) : b.length - at
    coins.push(new Coin(b, Math.min(at, b.length), Math.min(b.length, at + long)))
    at += long
  }
  const at = (t: Uint16Array, v: number): number => t[v < 0 ? 0 : v > 127 ? 127 : v], steps = quant.map((v) => {
    const own = segments ? (absolute ? v : q + v) : q
    return [at(DC_STEPS, own + more[0]), at(AC_STEPS, own), at(DC_STEPS, own + more[1]) * 2, Math.max(8, Math.floor((at(AC_STEPS, own + more[2]) * 155) / 100)), Math.min(132, at(DC_STEPS, own + more[3])), at(AC_STEPS, own + more[4])]
  })
  // Los tres planos, con un cuadro de margen arriba, a la izquierda y a la derecha
  const S = mbw * 16 + 32, C = mbw * 8 + 16, Y = new Uint8ClampedArray(S * (mbh * 16 + 16)), U = new Uint8ClampedArray(C * (mbh * 8 + 8)), V = new Uint8ClampedArray(C * (mbh * 8 + 8))
  for (const [P, s, k, n] of [[Y, S, 16, mbh * 16], [U, C, 8, mbh * 8], [V, C, 8, mbh * 8]] as const) {
    P.fill(127, 0, k * s)
    for (let y = 0; y < n; y++) P[(k + y) * s + k - 1] = 129
  }
  const level = new Uint8Array(mbw * mbh), inside = new Uint8Array(mbw * mbh), up = new Uint8Array(mbw * 4), left = new Uint8Array(4), modes = new Uint8Array(16), upY = new Uint8Array(mbw * 9), leftY = new Uint8Array(9), coef = new Int16Array(400), has = new Uint8Array(25), corner = new Uint8ClampedArray(4)
  for (let my = 0, m = 0; my < mbh; my++) {
    const t = coins[my & (parts - 1)]
    left.fill(DC)
    leftY.fill(0)
    for (let mx = 0; mx < mbw; mx++, m++) {
      const seg = mapped ? (c.flip(zone[0]) ? 2 + c.flip(zone[2]) : c.flip(zone[1])) : 0, skip = skips ? c.flip(skips) : 0
      const fine = !c.flip(145), mode = fine ? -1 : !c.flip(156) ? (c.flip(163) ? VE : DC) : c.flip(128) ? TM : HE
      if (fine) {
        for (let i = 0; i < 16; i++) {
          const x = i & 3, y = i >> 2, o = up[mx * 4 + x] * 90 + left[y] * 9, f = (k: number): number => c.flip(MODE_ODDS[o + k])
          const v = !f(0) ? DC : !f(1) ? TM : !f(2) ? VE : !f(3) ? (!f(4) ? HE : !f(5) ? RD : VR) : !f(6) ? LD : !f(7) ? VL : !f(8) ? HD : HU
          modes[i] = up[mx * 4 + x] = left[y] = v
        }
      } else {
        up.fill(mode, mx * 4, mx * 4 + 4)
        left.fill(mode)
      }
      const tint = !c.flip(142) ? DC : !c.flip(114) ? VE : !c.flip(183) ? HE : TM, step = steps[seg]
      // Los números que corrigen
      has.fill(0)
      let any = 0
      if (!skip) {
        coef.fill(0)
        let kind = 3, first = 0
        if (!fine) {
          const n = tokens(t, odds, 1, upY[mx * 9 + 8] + leftY[8], 0, step[2], step[3], coef, 384)
          upY[mx * 9 + 8] = leftY[8] = n > 0 ? 1 : 0
          any |= n
          if (n) means(coef.subarray(384), coef)
          kind = 0
          first = 1
        }
        for (let i = 0; i < 16; i++) {
          const x = mx * 9 + (i & 3), y = i >> 2, n = tokens(t, odds, kind, upY[x] + leftY[y], first, step[0], step[1], coef, i * 16)
          upY[x] = leftY[y] = n > first ? 1 : 0
          any |= n
          has[i] = n || coef[i * 16] ? 1 : 0
        }
        for (let i = 0; i < 8; i++) {
          const x = mx * 9 + 4 + (i >> 2) * 2 + (i & 1), y = 4 + (i >> 2) * 2 + ((i >> 1) & 1), n = tokens(t, odds, 2, upY[x] + leftY[y], 0, step[4], step[5], coef, 256 + i * 16)
          upY[x] = leftY[y] = n > 0 ? 1 : 0
          any |= n
          has[16 + i] = n ? 1 : 0
        }
      } else {
        upY.fill(0, mx * 9, mx * 9 + 8)
        leftY.fill(0, 0, 8)
        // Las medias son de otro: solo se borra lo suyo si las lleva
        if (!fine) upY[mx * 9 + 8] = leftY[8] = 0
      }
      const y = 16 * S + 16 + my * 16 * S + mx * 16, u = 8 * C + 8 + my * 8 * C + mx * 8
      if (fine) {
        // Los de arriba a la derecha son siempre los de la fila de cuadros de encima, también para los de abajo
        if (my && mx === mbw - 1) corner.fill(Y[y - S + 15])
        else for (let i = 0; i < 4; i++) corner[i] = Y[y - S + 16 + i]
        for (let i = 0; i < 16; i++) {
          const o = y + (i >> 2) * 4 * S + (i & 3) * 4
          if ((i & 3) === 3) little(Y, o, S, modes[i], corner, 0)
          else little(Y, o, S, modes[i], Y, o - S + 4)
          if (has[i]) add(coef, i * 16, Y, o, S)
        }
      } else {
        big(Y, y, S, 16, mode, my > 0, mx > 0)
        for (let i = 0; i < 16; i++) if (has[i]) add(coef, i * 16, Y, y + (i >> 2) * 4 * S + (i & 3) * 4, S)
      }
      big(U, u, C, 8, tint, my > 0, mx > 0)
      big(V, u, C, 8, tint, my > 0, mx > 0)
      for (let i = 0; i < 4; i++) {
        const o = u + (i >> 1) * 4 * C + (i & 1) * 4
        if (has[16 + i]) add(coef, 256 + i * 16, U, o, C)
        if (has[20 + i]) add(coef, 320 + i * 16, V, o, C)
      }
      // Con cuánta fuerza se repasa
      let l = segments ? (absolute ? force[seg] : filter + force[seg]) : filter
      if (tuned) l += byRef[0] + (fine ? byMode[0] : 0)
      level[m] = filter ? Math.max(0, Math.min(63, l)) : 0
      inside[m] = fine || any ? 1 : 0
    }
  }
  if (filter) soften(Y, U, V, S, C, mbw, mbh, level, inside, { filter, sharp, simple })
  return { width, height, px: colour(Y, U, V, S, C, width, height) }
}

const clip6 = (v: number): number => (v & ~16383 ? (v < 0 ? 0 : 255) : v >> 6)
/** De luz y color a la mitad a RGBA: cada punto toma los cuatro colores que tiene cerca, 9 : 3 : 3 : 1. */
function colour(Y: Uint8ClampedArray, U: Uint8ClampedArray, V: Uint8ClampedArray, S: number, C: number, w: number, h: number): Uint8Array {
  const out = new Uint8Array(w * h * 4), cw = (w + 1) >> 1, ch = (h + 1) >> 1
  for (let y = 0, o = 0; y < h; y++) {
    const near = y >> 1, far = Math.max(0, Math.min(ch - 1, y & 1 ? near + 1 : near - 1)), a = 8 * C + 8 + near * C, b = 8 * C + 8 + far * C, l = 16 * S + 16 + y * S
    for (let x = 0; x < w; x++, o += 4) {
      const i = x >> 1, j = Math.max(0, Math.min(cw - 1, x & 1 ? i + 1 : i - 1)), u = (9 * U[a + i] + 3 * U[a + j] + 3 * U[b + i] + U[b + j] + 8) >> 4, v = (9 * V[a + i] + 3 * V[a + j] + 3 * V[b + i] + V[b + j] + 8) >> 4, k = (Y[l + x] * 19077) >> 8
      out[o] = clip6(k + ((v * 26149) >> 8) - 14234)
      out[o + 1] = clip6(k - ((u * 6419) >> 8) - ((v * 13320) >> 8) + 8708)
      out[o + 2] = clip6(k + ((u * 33050) >> 8) - 17685)
      out[o + 3] = 255
    }
  }
  return out
}
