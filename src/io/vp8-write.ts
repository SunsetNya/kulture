// Escribir un WebP con pérdida (un fotograma de VP8, RFC 6386): cada cuadro de 16 × 16 se adivina por los de al lado de la manera que menos cuesta, contando
// lo que se pierde y lo que ocupa, y se guarda lo que falta, redondeado. En varios hilos: la imagen va por franjas, y la primera fila de cada una solo se
// adivina por la izquierda, que no depende de la franja de encima.

import { room, scratch, share } from "../side/pool.ts"
import { big, little } from "./vp8.ts"
import { AC_STEPS, COEF_CHANGES, COEF_ODDS, DC_STEPS, MODE_ODDS } from "./webp-tables.ts"
import { encodeVP8L, riff } from "./webp-write.ts"

const DC = 0, TM = 1, VE = 2, HE = 3
const ZIGZAG = [0, 1, 4, 8, 5, 2, 3, 6, 9, 12, 13, 10, 7, 11, 14, 15], BANDS = [0, 1, 2, 3, 6, 4, 5, 6, 6, 6, 6, 6, 6, 6, 6, 7, 0], EXTRA = [[159], [165, 145], [173, 148, 140], [176, 155, 140, 135], [180, 157, 141, 134, 130], [254, 254, 243, 230, 196, 177, 153, 140, 133, 130, 129]], FROM = [5, 7, 11, 19, 35, 67]
/** Lo que cuesta, en bits, que caiga del lado que sale con esa probabilidad. */
const BITS = Float32Array.from({ length: 257 }, (_, i) => -Math.log2(Math.max(i, 0.5) / 256))

/** Los pasos del árbol de cada manera de adivinar un cuadro de 4 × 4: qué probabilidad y de qué lado cae. */
const WAYS = [[0, 0], [0, 1, 1, 0], [0, 1, 1, 1, 2, 0], [0, 1, 1, 1, 2, 1, 3, 0, 4, 0], [0, 1, 1, 1, 2, 1, 3, 1, 6, 0], [0, 1, 1, 1, 2, 1, 3, 0, 4, 1, 5, 0], [0, 1, 1, 1, 2, 1, 3, 0, 4, 1, 5, 1], [0, 1, 1, 1, 2, 1, 3, 1, 6, 1, 7, 0], [0, 1, 1, 1, 2, 1, 3, 1, 6, 1, 7, 1, 8, 0], [0, 1, 1, 1, 2, 1, 3, 1, 6, 1, 7, 1, 8, 1]]

type Steps = { dc: number; ac: number; dc2: number; ac2: number; dcU: number; acU: number }
const stepsOf = (q: number): Steps => ({ dc: DC_STEPS[q], ac: AC_STEPS[q], dc2: DC_STEPS[q] * 2, ac2: Math.max(8, Math.floor((AC_STEPS[q] * 155) / 100)), dcU: Math.min(132, DC_STEPS[q]), acU: AC_STEPS[q] })

const T = new Int32Array(16)
/** La transformada de un cuadro de 4 × 4 de lo que falta. */
function forward(src: Uint8ClampedArray, a: number, s: number, px: Uint8ClampedArray, b: number, t: number, out: Int32Array, o: number): void {
  for (let y = 0, k = 0; y < 4; y++, a += s, b += t, k += 4) {
    const d0 = src[a] - px[b], d1 = src[a + 1] - px[b + 1], d2 = src[a + 2] - px[b + 2], d3 = src[a + 3] - px[b + 3], a0 = d0 + d3, a1 = d1 + d2, a2 = d1 - d2, a3 = d0 - d3
    T[k] = (a0 + a1) * 8
    T[k + 1] = (a2 * 2217 + a3 * 5352 + 1812) >> 9
    T[k + 2] = (a0 - a1) * 8
    T[k + 3] = (a3 * 2217 - a2 * 5352 + 937) >> 9
  }
  for (let x = 0; x < 4; x++) {
    const a0 = T[x] + T[12 + x], a1 = T[4 + x] + T[8 + x], a2 = T[4 + x] - T[8 + x], a3 = T[x] - T[12 + x]
    out[o + x] = (a0 + a1 + 7) >> 4
    out[o + 4 + x] = ((a2 * 2217 + a3 * 5352 + 12000) >> 16) + (a3 ? 1 : 0)
    out[o + 8 + x] = (a0 - a1 + 7) >> 4
    out[o + 12 + x] = (a3 * 2217 - a2 * 5352 + 51000) >> 16
  }
}
const mul1 = (a: number): number => ((a * 20091) >> 16) + a, mul2 = (a: number): number => (a * 35468) >> 16
/** Y su vuelta, sumada a lo adivinado. */
function back(c: Int32Array, at: number, px: Uint8ClampedArray, o: number, s: number): void {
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
const lost = (a: Uint8ClampedArray, i: number, s: number, b: Uint8ClampedArray, j: number, t: number, w: number, h: number): number => {
  let e = 0
  for (let y = 0; y < h; y++, i += s, j += t) for (let x = 0; x < w; x++) { const d = a[i + x] - b[j + x]; e += d * d }
  return e
}

/** Los números de un cuadro, redondeados (`q`) y como los verá quien lo lea (`c`). Devuelve en cuál acaba. */
function round(c: Int32Array, at: number, first: number, dc: number, ac: number, slackDC: number, slack: number, q: Int16Array, o: number): number {
  let last = 0
  for (let k = first; k < 16; k++) {
    const i = ZIGZAG[k], step = i ? ac : dc, v = c[at + i], n = Math.min(2047, Math.floor(Math.abs(v) / step + (i ? slack : slackDC)))
    q[o + i] = v < 0 ? -n : n
    c[at + i] = v < 0 ? -n * step : n * step
    if (n) last = k + 1
  }
  return last
}

/** Lo que cuesta cada número según su clase, su sitio y el anterior: por [clase][banda][anterior] y tamaño hasta 67. */
const TOP = 68
function prices(odds: Uint8Array): Float32Array {
  const out = new Float32Array(4 * 8 * 3 * TOP)
  for (let t = 0; t < 96; t++) {
    const p = t * 11, one = (i: number): number => BITS[256 - odds[p + i]], none = (i: number): number => BITS[odds[p + i]]
    for (let v = 0; v < TOP; v++) {
      if (!v) { out[t * TOP] = none(1); continue }
      let b = one(1) + 1
      if (v === 1) b += none(2)
      else {
        b += one(2)
        if (v < 5) b += none(3) + (v === 2 ? none(4) : one(4) + (v === 3 ? none(5) : one(5)))
        else {
          b += one(3)
          const k = v < 7 ? 0 : v < 11 ? 1 : v < 19 ? 2 : v < 35 ? 3 : v < 67 ? 4 : 5
          b += k < 2 ? none(6) + (k ? one(7) : none(7)) : one(6) + (k < 4 ? none(8) + (k === 3 ? one(9) : none(9)) : one(8) + (k === 5 ? one(10) : none(10)))
          b += EXTRA[k].length
        }
      }
      out[t * TOP + v] = b
    }
  }
  return out
}
/** Los bits que ocupa un cuadro. `around`: cuántos de los dos vecinos llevan algo. */
function rate(cost: Float32Array, odds: Uint8Array, kind: number, around: number, first: number, last: number, q: Int16Array, o: number): number {
  let t = kind * 24 + BANDS[first] * 3 + around
  if (last <= first) return BITS[odds[t * 11]]
  let b = BITS[256 - odds[t * 11]], was = 1
  for (let k = first; k < last; k++) {
    const v = q[o + ZIGZAG[k]], a = v < 0 ? -v : v
    // Tras un cero no hace falta decir que sigue
    if (k > first && was) b += BITS[256 - odds[t * 11]]
    b += cost[t * TOP + (a < TOP ? a : TOP - 1)]
    was = a
    t = kind * 24 + BANDS[k + 1] * 3 + (a > 1 ? 2 : a)
  }
  return last < 16 ? b + BITS[odds[t * 11]] : b
}

/** Cómo va cada cuadro: 0 a 3, entero; 4, de cuatro en cuatro. Y sus números: 16 de luz, 4 + 4 de color y las medias. */
type Plan = { mode: Uint8Array; fine: Uint8Array; tint: Uint8Array; q: Int16Array; last: Uint8Array }
export type StripWork = { Y: Uint8ClampedArray; U: Uint8ClampedArray; V: Uint8ClampedArray; y: Uint8ClampedArray; u: Uint8ClampedArray; v: Uint8ClampedArray; S: number; C: number; mbw: number; mbh: number; strips: number; index: number } & Plan
/** Franjas [from, to). Minúsculas, lo que verá quien lo lea. */
export function vp8Strips(w: StripWork, from: number, to: number): void {
  const { Y, U, V, y, u, v, S, C, mbw, mbh, strips, mode, fine, tint, q: out, last: ends } = w, st = stepsOf(w.index), step = (st.dc + 15 * st.ac) / 16, L = (3 * step * step) / 128, cost = prices(COEF_ODDS), odds = COEF_ODDS
  const c = new Int32Array(400), best = new Int32Array(400), q = new Int16Array(400), keep = new Int16Array(400), last = new Uint8Array(25), lastKept = new Uint8Array(25), corner = new Uint8ClampedArray(4), means = new Int32Array(16), old = new Uint8ClampedArray(256), oldU = new Uint8ClampedArray(64), oldV = new Uint8ClampedArray(64), tryY = new Uint8ClampedArray(16), modes = new Uint8Array(16), up = new Uint8Array(mbw * 9), left = new Uint8Array(9)
  const grab = (a: Uint8ClampedArray, o: number, s: number, n: number, to: Uint8ClampedArray): void => { for (let i = 0; i < n; i++) for (let x = 0; x < n; x++) to[i * n + x] = a[o + i * s + x] }, drop = (a: Uint8ClampedArray, o: number, s: number, n: number, from: Uint8ClampedArray): void => { for (let i = 0; i < n; i++) for (let x = 0; x < n; x++) a[o + i * s + x] = from[i * n + x] }
  const score = new Float64Array(10), order = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]
  for (let k = from; k < to; k++) {
    const r0 = Math.floor((k * mbh) / strips), r1 = Math.floor(((k + 1) * mbh) / strips)
    up.fill(0)
    for (let my = r0; my < r1; my++) {
      left.fill(0)
      const alone = my === r0 && my > 0
      for (let mx = 0; mx < mbw; mx++) {
        const m = my * mbw + mx, o = 16 * S + 16 + my * 16 * S + mx * 16, p = 8 * C + 8 + my * 8 * C + mx * 8, n9 = mx * 9
        // ---- entero
        let whole = Infinity
        for (const way of alone ? [HE] : [DC, TM, VE, HE]) {
          big(y, o, S, 16, way, my > 0, mx > 0)
          for (let i = 0; i < 16; i++) { const a = (i >> 2) * 4 * S + (i & 3) * 4; forward(Y, o + a, S, y, o + a, S, c, i * 16); means[i] = c[i * 16] }
          // Las medias de los 16, a su vez transformadas
          for (let i = 0; i < 4; i++) { const a0 = means[i * 4] + means[i * 4 + 2], a1 = means[i * 4 + 1] + means[i * 4 + 3], a2 = means[i * 4 + 1] - means[i * 4 + 3], a3 = means[i * 4] - means[i * 4 + 2]; T[i * 4] = a0 + a1; T[i * 4 + 1] = a3 + a2; T[i * 4 + 2] = a3 - a2; T[i * 4 + 3] = a0 - a1 }
          for (let i = 0; i < 4; i++) { const a0 = T[i] + T[8 + i], a1 = T[4 + i] + T[12 + i], a2 = T[4 + i] - T[12 + i], a3 = T[i] - T[8 + i]; c[384 + i] = (a0 + a1) >> 1; c[388 + i] = (a3 + a2) >> 1; c[392 + i] = (a3 - a2) >> 1; c[396 + i] = (a0 - a1) >> 1 }
          last[24] = round(c, 384, 0, st.dc2, st.ac2, 0.375, 0.42, q, 384)
          let bits = (way === DC ? 0.8 : way === VE ? 1.5 : 1.7) + rate(cost, odds, 1, up[n9 + 8] + left[8], 0, last[24], q, 384)
          // De vuelta
          for (let i = 0; i < 4; i++) { const a0 = c[384 + i] + c[396 + i], a1 = c[388 + i] + c[392 + i], a2 = c[388 + i] - c[392 + i], a3 = c[384 + i] - c[396 + i]; T[i] = a0 + a1; T[8 + i] = a0 - a1; T[4 + i] = a3 + a2; T[12 + i] = a3 - a2 }
          for (let i = 0; i < 4; i++) { const d = T[i * 4] + 3, a0 = d + T[i * 4 + 3], a1 = T[i * 4 + 1] + T[i * 4 + 2], a2 = T[i * 4 + 1] - T[i * 4 + 2], a3 = d - T[i * 4 + 3]; means[i * 4] = (a0 + a1) >> 3; means[i * 4 + 1] = (a3 + a2) >> 3; means[i * 4 + 2] = (a0 - a1) >> 3; means[i * 4 + 3] = (a3 - a2) >> 3 }
          let row = 0
          for (let i = 0; i < 16; i++) {
            const x = i & 3, h = i >> 2, a = o + h * 4 * S + x * 4, f = round(c, i * 16, 1, st.dc, st.ac, 0, 0.43, q, i * 16), near = (h ? (last[i - 4] > 1 ? 1 : 0) : up[n9 + x]) + (x ? row : left[h])
            last[i] = f
            row = f > 1 ? 1 : 0
            bits += rate(cost, odds, 0, near, 1, f, q, i * 16)
            c[i * 16] = means[i]
            back(c, i * 16, y, a, S)
          }
          const s = lost(Y, o, S, y, o, S, 16, 16) + L * bits
          if (s < whole) { whole = s; mode[m] = way; keep.set(q); lastKept.set(last); grab(y, o, S, 16, old) }
        }
        // ---- de cuatro en cuatro
        if (!alone) {
          if (my && mx === mbw - 1) corner.fill(y[o - S + 15])
          else for (let i = 0; i < 4; i++) corner[i] = y[o - S + 16 + i]
          let sum = L * 1.5, row = 0
          for (let i = 0; i < 16 && sum < whole; i++) {
            const x = i & 3, h = i >> 2, a = o + h * 4 * S + x * 4, R = x === 3 ? corner : y, r = x === 3 ? 0 : a - S + 4, above = h ? modes[i - 4] : my > r0 && mode[m - mbw] === 4 ? fine[(m - mbw) * 16 + 12 + x] : my > r0 ? mode[m - mbw] : DC, beside = x ? modes[i - 1] : mx && mode[m - 1] === 4 ? fine[(m - 1) * 16 + h * 4 + 3] : mx ? mode[m - 1] : DC, chances = above * 90 + beside * 9
            // Las que más se acercan; y de esas, la que menos cuesta de verdad
            for (let k = 0; k < 10; k++) {
              little(y, a, S, k, R, r)
              let e = 0
              for (let j = 0; j < 4; j++) for (let z = 0; z < 4; z++) { const d = Y[a + j * S + z] - y[a + j * S + z]; e += d * d }
              const way = WAYS[k]
              let b = 0
              for (let j = 0; j < way.length; j += 2) { const v = MODE_ODDS[chances + way[j]]; b += BITS[way[j + 1] ? 256 - v : v] }
              score[k] = e + L * b * 2
            }
            order.sort((a, b) => score[a] - score[b])
            const near = (h ? (last[i - 4] ? 1 : 0) : up[n9 + x]) + (x ? row : left[h])
            let least = Infinity, pick = 0, end = 0
            for (let k = 0; k < 3; k++) {
              const way = order[k]
              little(y, a, S, way, R, r)
              forward(Y, a, S, y, a, S, c, 0)
              const f = round(c, 0, 0, st.dc, st.ac, 0.375, 0.43, q, 368)
              back(c, 0, y, a, S)
              let b = rate(cost, odds, 3, near, 0, f, q, 368)
              for (let j = 0, w = WAYS[way]; j < w.length; j += 2) { const v = MODE_ODDS[chances + w[j]]; b += BITS[w[j + 1] ? 256 - v : v] }
              const s = lost(Y, a, S, y, a, S, 4, 4) + L * b
              if (s < least) { least = s; pick = way; end = f; grab(y, a, S, 4, tryY); for (let j = 0; j < 16; j++) best[i * 16 + j] = q[368 + j] }
            }
            drop(y, a, S, 4, tryY)
            modes[i] = pick
            last[i] = end
            row = end ? 1 : 0
            sum += least
          }
          if (sum < whole) {
            mode[m] = 4
            fine.set(modes, m * 16)
            for (let i = 0; i < 256; i++) keep[i] = best[i]
            lastKept.set(last.subarray(0, 16))
            lastKept[24] = 0
          } else drop(y, o, S, 16, old)
        } else drop(y, o, S, 16, old)
        // ---- color
        let color = Infinity
        for (const way of alone ? [HE] : [DC, TM, VE, HE]) {
          let bits = way === DC ? 0.85 : way === VE ? 2 : 2.5, e = 0
          for (const [k, A, B] of [[0, U, u], [1, V, v]] as const) {
            big(B, p, C, 8, way, my > 0, mx > 0)
            for (let i = 0; i < 4; i++) {
              const a = p + (i >> 1) * 4 * C + (i & 1) * 4, z = 256 + (k * 4 + i) * 16, f = (forward(A, a, C, B, a, C, c, z), round(c, z, 0, st.dcU, st.acU, 0.43, 0.45, q, z)), n = 16 + k * 4 + i
              last[n] = f
              bits += rate(cost, odds, 2, (i > 1 ? (last[n - 2] ? 1 : 0) : up[n9 + 4 + k * 2 + (i & 1)]) + (i & 1 ? (last[n - 1] ? 1 : 0) : left[4 + k * 2 + (i >> 1)]), 0, f, q, z)
              back(c, z, B, a, C)
            }
            e += lost(A, p, C, B, p, C, 8, 8)
          }
          const s = e + L * bits
          if (s < color) { color = s; tint[m] = way; for (let i = 256; i < 384; i++) keep[i] = q[i]; for (let i = 16; i < 24; i++) lastKept[i] = last[i]; grab(u, p, C, 8, oldU); grab(v, p, C, 8, oldV) }
        }
        drop(u, p, C, 8, oldU)
        drop(v, p, C, 8, oldV)
        // Lo que queda dicho para los de al lado
        const first = mode[m] === 4 ? 0 : 1
        for (let i = 0; i < 4; i++) (up[n9 + i] = lastKept[12 + i] > first ? 1 : 0), (left[i] = lastKept[i * 4 + 3] > first ? 1 : 0)
        for (let k = 0; k < 2; k++) for (let i = 0; i < 2; i++) (up[n9 + 4 + k * 2 + i] = lastKept[18 + k * 4 + i] ? 1 : 0), (left[4 + k * 2 + i] = lastKept[17 + k * 4 + i * 2] ? 1 : 0)
        if (first) up[n9 + 8] = left[8] = lastKept[24] ? 1 : 0
        out.set(keep, m * 400)
        ends.set(lastKept, m * 25)
      }
    }
  }
}

/** Lo contrario de `Coin` (vp8.ts): escribe cada bit con su probabilidad. */
class Purse {
  private b = new Uint8Array(1 << 16)
  private at = 0
  private low = 0
  private range = 255
  private left = 24
  private carry(): void {
    let k = this.at - 1
    while (k >= 0 && this.b[k] === 255) this.b[k--] = 0
    if (k >= 0) this.b[k]++
  }
  private byte(v: number): void {
    if (this.at === this.b.length) { const b = new Uint8Array(this.at * 2); b.set(this.b); this.b = b }
    this.b[this.at++] = v
  }
  put(odds: number, bit: number): void {
    const split = 1 + (((this.range - 1) * odds) >> 8)
    if (bit) (this.low += split), (this.range -= split)
    else this.range = split
    while (this.range < 128) {
      this.range <<= 1
      if (this.low >= 0x80000000) this.carry(), (this.low -= 0x80000000)
      this.low *= 2
      if (!--this.left) {
        this.byte(Math.floor(this.low / 0x1000000))
        this.low %= 0x1000000
        this.left = 8
      }
    }
  }
  take(v: number, n: number): void {
    for (let i = n - 1; i >= 0; i--) this.put(128, (v >> i) & 1)
  }
  maybe(v: number, n: number): void {
    this.put(128, v ? 1 : 0)
    if (v) this.take(Math.abs(v), n), this.put(128, v < 0 ? 1 : 0)
  }
  end(): Uint8Array {
    for (let i = 0; i < 32; i++) this.put(128, 0)
    return this.b.subarray(0, this.at)
  }
}

/** Recorre los números de un cuadro, diciendo cada paso del árbol: qué probabilidad (o, desde 2000, cuál suelta) y de qué lado cae. */
function walk(kind: number, around: number, first: number, last: number, q: Int16Array, o: number, say: (p: number, bit: number) => void): void {
  let p = kind * 264 + BANDS[first] * 33 + around * 11
  if (last <= first) return say(p, 0)
  say(p, 1)
  for (let k = first; k < last; ) {
    const v = q[o + ZIGZAG[k]], a = v < 0 ? -v : v
    if (!a) {
      say(p + 1, 0)
      p = kind * 264 + BANDS[++k] * 33
      continue
    }
    say(p + 1, 1)
    if (a === 1) say(p + 2, 0)
    else {
      say(p + 2, 1)
      if (a < 5) { say(p + 3, 0); if (a === 2) say(p + 4, 0); else say(p + 4, 1), say(p + 5, a - 3) }
      else {
        say(p + 3, 1)
        const c = a < 7 ? 0 : a < 11 ? 1 : a < 19 ? 2 : a < 35 ? 3 : a < 67 ? 4 : 5
        if (c < 2) say(p + 6, 0), say(p + 7, c)
        else say(p + 6, 1), say(p + 8, c >> 2 ? 1 : 0), say(p + 9 + (c >> 2), c & 1)
        const e = EXTRA[c]
        for (let i = 0; i < e.length; i++) say(2000 + e[i], ((a - FROM[c]) >> (e.length - 1 - i)) & 1)
      }
    }
    say(2128, v < 0 ? 1 : 0)
    if (++k === 16) return
    p = kind * 264 + BANDS[k] * 33 + (a > 1 ? 2 : 1) * 11
    say(p, k < last ? 1 : 0)
  }
}

/** De calidad (0 a 100) a finura, como la de Google. */
const indexOf = (quality: number): number => { const c = quality / 100, l = c < 0.75 ? c * (2 / 3) : 2 * c - 1; return Math.max(0, Math.min(127, Math.round(127 * (1 - Math.cbrt(l))))) }

/** El trozo «VP8 » de una imagen RGB o RGBA de 8 bits. */
export function encodeVP8(px: Uint8Array | Uint8ClampedArray, channels: 3 | 4, width: number, height: number, quality: number): Uint8Array {
  return scratch(() => {
    const mbw = (width + 15) >> 4, mbh = (height + 15) >> 4, S = mbw * 16 + 32, C = mbw * 8 + 16, sizeY = S * (mbh * 16 + 16), sizeC = C * (mbh * 8 + 8), plane = (n: number): Uint8ClampedArray => { const a = room(Uint8Array, n); return new Uint8ClampedArray(a.buffer, a.byteOffset, n) }, Y = plane(sizeY), U = plane(sizeC), V = plane(sizeC), y = plane(sizeY), u = plane(sizeC), v = plane(sizeC)
    // A luz y color, con el color a la mitad: donde no tapa nada, no cuenta
    for (let r = 0; r < mbh * 16; r++) { const row = Math.min(height - 1, r) * width, o = 16 * S + 16 + r * S; for (let x = 0; x < mbw * 16; x++) { const i = (row + Math.min(width - 1, x)) * channels; Y[o + x] = (16839 * px[i] + 33059 * px[i + 1] + 6420 * px[i + 2] + 1081344) >> 16 } }
    for (let r = 0; r < mbh * 8; r++) for (let x = 0; x < mbw * 8; x++) {
      let R = 0, G = 0, B = 0, A = 0
      for (let k = 0; k < 4; k++) { const i = (Math.min(height - 1, r * 2 + (k >> 1)) * width + Math.min(width - 1, x * 2 + (k & 1))) * channels, a = channels === 4 ? px[i + 3] : 1; (R += px[i] * a), (G += px[i + 1] * a), (B += px[i + 2] * a), (A += a) }
      const o = 8 * C + 8 + r * C + x, k = A ? 1 / A : 0
      U[o] = (-9719 * R * k - 19081 * G * k + 28800 * B * k + 8421376) / 65536
      V[o] = (28800 * R * k - 24116 * G * k - 4684 * B * k + 8421376) / 65536
    }
    for (const [P, s, k, n] of [[y, S, 16, mbh * 16], [u, C, 8, mbh * 8], [v, C, 8, mbh * 8]] as const) { P.fill(127, 0, k * s); for (let r = 0; r < n; r++) P[(k + r) * s + k - 1] = 129 }
    const count = mbw * mbh, index = indexOf(quality), strips = Math.max(1, Math.min(16, mbh >> 3)), mode = room(Uint8Array, count), fine = room(Uint8Array, count * 16), tint = room(Uint8Array, count), q = room(Int16Array, count * 400, false), last = room(Uint8Array, count * 25)
    share("vp8Strips", vp8Strips, { Y, U, V, y, u, v, S, C, mbw, mbh, strips, index, mode, fine, tint, q, last }, strips, 1)
    // Los números, cuadro a cuadro, con lo que llevan los de al lado
    const empty = new Uint8Array(count)
    for (let m = 0; m < count; m++) { let any = 0; for (let i = 0; i < 25; i++) any |= last[m * 25 + i] > (i < 16 && mode[m] !== 4 ? 1 : 0) ? 1 : 0; empty[m] = any ? 0 : 1 }
    const each = (say: (p: number, bit: number) => void): void => {
      const up = new Uint8Array(mbw * 9), left = new Uint8Array(9)
      for (let my = 0, m = 0; my < mbh; my++) {
        left.fill(0)
        for (let mx = 0; mx < mbw; mx++, m++) {
          const n9 = mx * 9, whole = mode[m] !== 4, e = m * 25, o = m * 400
          if (empty[m]) {
            up.fill(0, n9, n9 + 8)
            left.fill(0, 0, 8)
            if (whole) up[n9 + 8] = left[8] = 0
            continue
          }
          if (whole) {
            walk(1, up[n9 + 8] + left[8], 0, last[e + 24], q, o + 384, say)
            up[n9 + 8] = left[8] = last[e + 24] ? 1 : 0
          }
          const first = whole ? 1 : 0
          for (let i = 0; i < 16; i++) { const x = n9 + (i & 3), h = i >> 2; walk(whole ? 0 : 3, up[x] + left[h], first, last[e + i], q, o + i * 16, say); up[x] = left[h] = last[e + i] > first ? 1 : 0 }
          for (let i = 0; i < 8; i++) { const x = n9 + 4 + (i >> 2) * 2 + (i & 1), h = 4 + (i >> 2) * 2 + ((i >> 1) & 1); walk(2, up[x] + left[h], 0, last[e + 16 + i], q, o + 256 + i * 16, say); up[x] = left[h] = last[e + 16 + i] ? 1 : 0 }
        }
      }
    }
    // Las probabilidades de esta imagen, si compensa decirlas
    const seen = new Uint32Array(1056 * 2), odds = Uint8Array.from(COEF_ODDS), changed = new Uint8Array(1056)
    each((p, bit) => { if (p < 1056) seen[p * 2 + bit]++ })
    for (let i = 0; i < 1056; i++) {
      const a = seen[i * 2], b = seen[i * 2 + 1]
      if (!(a + b)) continue
      const now = b ? Math.max(1, 255 - Math.floor((b * 255) / (a + b))) : 255, price = (p: number): number => a * BITS[p] + b * BITS[256 - p]
      if (price(COEF_ODDS[i]) + BITS[COEF_CHANGES[i]] > price(now) + 8 + BITS[256 - COEF_CHANGES[i]]) (odds[i] = now), (changed[i] = 1)
    }
    const tokens = new Purse()
    each((p, bit) => tokens.put(p < 1056 ? odds[p] : p - 2000, bit))
    const body = tokens.end(), head = new Purse()
    head.take(0, 2)
    head.take(0, 1)
    // El repaso de los cantos, según lo que se ha redondeado
    const level = Math.min(63, Math.round(((AC_STEPS[index] >> 2) * 300) / 256)), strength = level < 2 ? 0 : level
    head.take(0, 1)
    head.take(strength, 6)
    head.take(0, 3)
    head.take(0, 1)
    head.take(0, 2)
    head.take(index, 7)
    for (let i = 0; i < 5; i++) head.maybe(0, 4)
    head.take(0, 1)
    for (let i = 0; i < 1056; i++) { head.put(COEF_CHANGES[i], changed[i]); if (changed[i]) head.take(odds[i], 8) }
    const none = empty.reduce((s, x) => s + x, 0), skip = Math.max(1, Math.min(255, Math.round((255 * (count - none)) / count)))
    head.take(none ? 1 : 0, 1)
    if (none) head.take(skip, 8)
    const above = new Uint8Array(mbw * 4), beside = new Uint8Array(4)
    for (let my = 0, m = 0; my < mbh; my++) {
      beside.fill(DC)
      for (let mx = 0; mx < mbw; mx++, m++) {
        if (none) head.put(skip, empty[m])
        const k = mode[m]
        head.put(145, k === 4 ? 0 : 1)
        if (k === 4) for (let i = 0; i < 16; i++) {
          const way = fine[m * 16 + i], w = WAYS[way], o = above[mx * 4 + (i & 3)] * 90 + beside[i >> 2] * 9
          for (let j = 0; j < w.length; j += 2) head.put(MODE_ODDS[o + w[j]], w[j + 1])
          above[mx * 4 + (i & 3)] = beside[i >> 2] = way
        }
        else {
          if (k === DC || k === VE) head.put(156, 0), head.put(163, k === VE ? 1 : 0)
          else head.put(156, 1), head.put(128, k === TM ? 1 : 0)
          above.fill(k, mx * 4, mx * 4 + 4)
          beside.fill(k)
        }
        const t = tint[m]
        head.put(142, t === DC ? 0 : 1)
        if (t !== DC) { head.put(114, t === VE ? 0 : 1); if (t !== VE) head.put(183, t === HE ? 0 : 1) }
      }
    }
    const front = head.end(), out = new Uint8Array(10 + front.length + body.length), tag = (front.length << 5) | 16
    out.set([tag, tag >> 8, tag >> 16, 0x9d, 1, 0x2a, width, width >> 8, height, height >> 8])
    out.set(front, 10)
    out.set(body, 10 + front.length)
    return out
  })
}
/** Una imagen en WebP. `quality`: de 1 a 99, perdiendo algo; 100, nada. La opacidad va siempre entera. */
export function encodeLossyWebP(px: Uint8Array | Uint8ClampedArray, channels: 3 | 4, width: number, height: number, quality: number): Buffer {
  const data = encodeVP8(px, channels, width, height, quality), n = width * height
  let clear = false
  if (channels === 4) for (let i = 3; i < n * 4; i += 4) if (px[i] < 255) { clear = true; break }
  if (!clear) return riff({ type: "VP8 ", data })
  const veil = new Uint8Array(n * 3), head = Buffer.alloc(10)
  for (let i = 0; i < n; i++) veil[i * 3 + 1] = px[i * 4 + 3]
  head[0] = 0x10
  head.writeUIntLE(width - 1, 4, 3)
  head.writeUIntLE(height - 1, 7, 3)
  return riff({ type: "VP8X", data: head }, { type: "ALPH", data: Buffer.concat([Uint8Array.of(1), encodeVP8L(veil, 3, width, height, true)]) }, { type: "VP8 ", data })
}
