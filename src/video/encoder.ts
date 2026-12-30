// El codificador H.264, fotograma a fotograma: perfil básico restringido, el que entiende cualquier aparato.
//
// Cada macrobloque (16×16) se prueba de varias maneras de verdad —como sus vecinos, en trozos de 4×4, movido desde el
// fotograma anterior o tal cual estaba—, se escribe cada una en su cuaderno y se queda la que menos cuesta: error al
// cuadrado más bits por su precio. No hay estimaciones: los bits son los que van a viajar.

import { Bits, packet } from "./bits.ts"
import { deblock } from "./deblock.ts"
import { type Layout, Picture, allowed16, allowed4, allowedChroma, edges4, intra16, intra4, intraChroma, layout, moveChroma, moveLuma } from "./predict.ts"
import { type Hunt, found, hunt, satd, satd4, ssd } from "./search.ts"
import { BX, BY, CBP_INTER_CODE, CBP_INTRA_CODE, CHROMA_QP, MF, TOKEN_TABLE } from "./tables.ts"
import { forward, hadamard, inverse, inverseDC, quantize, quantizeDC, rescaleChromaDC, rescaleDC, writeLevels } from "./transform.ts"

export type Settings = {
  width: number
  height: number
  /** Fotogramas por segundo, como fracción exacta. */
  fps: readonly [number, number]
  /** Paso de cuantización de los fotogramas que se apoyan en el anterior, de 0 (casi perfecto) a 51. */
  qp: number
  /** Cuánto se cuidan las zonas lisas a costa de las recargadas: 0 = nada, 1 = lo normal. */
  adaptive?: number
  /** El número de sus fichas (mp4.ts, `parameterSets`): 1 si van en el mismo vídeo que las de otro codificador. */
  card?: number
}

/** Cuánto se redondea hacia arriba al cuantizar (sobre 64): menos en lo que viene de otro fotograma. */
const ROUND_INTRA = 21, ROUND_INTER = 11

/** La luz de una manera de hacer el macrobloque: niveles, resultado y lo que cuesta. */
class Luma {
  bits: Bits
  /** 16 bloques de 16 niveles y, detrás, las 16 medias. */
  lev: Int32Array
  nnz: Uint8Array
  px: Uint8Array
  pc: Uint8ClampedArray
  cbp: number
  cost: number
  constructor() {
    this.bits = new Bits()
    this.lev = new Int32Array(272)
    this.nnz = new Uint8Array(16)
    this.px = new Uint8Array(256)
    this.pc = new Uint8ClampedArray(this.px.buffer)
    this.cbp = this.cost = 0
  }
}
/** Y el color. */
class Color {
  dc: Int32Array
  ac: Int32Array
  /** Cuatro bloques de cada color. */
  nnz: Uint8Array
  px: Uint8Array
  pc: Uint8ClampedArray
  /** 0 = nada, 1 = solo las medias, 2 = todo. */
  cbp: number
  error: number
  constructor() {
    this.dc = new Int32Array(8)
    this.ac = new Int32Array(128)
    this.nnz = new Uint8Array(8)
    this.px = new Uint8Array(128)
    this.pc = new Uint8ClampedArray(this.px.buffer)
    this.cbp = this.error = 0
  }
}

/** Coeficientes sueltos y pequeños que no pagan su viaje: cuánto valen según los ceros que tienen delante. */
const LONELY = Uint8Array.of(3, 2, 2, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0)
function worth(c: Int32Array, o: number, max: number): number {
  let i = o + max - 1, score = 0
  while (i >= o && c[i] === 0) i--
  while (i >= o) {
    const v = c[i--]
    if (v > 1 || v < -1) return 9
    let run = 0
    while (i >= o && c[i] === 0) i--, run++
    score += LONELY[run]
  }
  return score
}

export class Encoder {
  readonly set: Settings
  readonly at: Layout
  /** El fotograma que se codifica, el que va saliendo y el anterior ya terminado. */
  readonly src: Picture
  rec: Picture
  ref: Picture
  private bits: Bits
  // Por macrobloque
  private qp: Uint8Array
  private wanted: Uint8Array
  private intra: Uint8Array
  // Por bloque de 4×4
  private nnz: Uint8Array
  private nnzC: Uint8Array
  private mode4: Uint8Array
  // Por cuarto de macrobloque, con una fila arriba y una columna a cada lado: −2 = no hay, −1 = hecho de sus vecinos, 0 = movido
  private readonly row: number
  private readonly first: number
  private kind: Int8Array
  private mx: Int16Array
  private my: Int16Array
  private oldX: Int16Array
  private oldY: Int16Array
  private tries: Luma[]
  private colorIntra: Color
  private colorInter: Color
  private colorSkip: Color
  private w: Int32Array
  private p: Uint8Array
  private pm: Uint8Array
  private skipped: Uint8Array
  private pc: Uint8Array
  private pcm: Uint8Array
  private tmp: Uint8Array
  private edge: Uint8Array
  private modes: Uint8Array
  private hunt: Hunt
  private lastQp: number
  private run: number
  private count: number
  private gop: number
  /** Lo que se esperaba del movimiento del último trozo por el que se preguntó. */
  private px: number
  private py: number

  constructor(set: Settings) {
    this.set = set
    const at = (this.at = layout(set.width, set.height)), mbs = at.mw * at.mh
    this.src = new Picture(at)
    this.rec = new Picture(at)
    this.ref = new Picture(at)
    this.bits = new Bits(1 << 16)
    this.qp = new Uint8Array(mbs)
    this.wanted = new Uint8Array(mbs)
    this.intra = new Uint8Array(mbs)
    this.nnz = new Uint8Array(mbs * 16)
    this.nnzC = new Uint8Array(mbs * 8)
    this.mode4 = new Uint8Array(mbs * 16)
    this.row = at.mw * 2 + 2
    this.first = this.row + 1
    const cells = this.row * (at.mh * 2 + 1)
    this.kind = new Int8Array(cells)
    this.mx = new Int16Array(cells)
    this.my = new Int16Array(cells)
    this.oldX = new Int16Array(cells)
    this.oldY = new Int16Array(cells)
    this.tries = [new Luma(), new Luma(), new Luma()]
    this.colorIntra = new Color()
    this.colorInter = new Color()
    this.colorSkip = new Color()
    this.w = new Int32Array(256)
    this.p = new Uint8Array(256)
    this.pm = new Uint8Array(256)
    this.skipped = new Uint8Array(256)
    this.pc = new Uint8Array(128)
    this.pcm = new Uint8Array(128)
    this.tmp = new Uint8Array(256)
    this.edge = new Uint8Array(16)
    this.modes = new Uint8Array(16)
    this.hunt = { src: this.src, ref: this.ref, lambda: 1, tall: tallest(at.mw * at.mh), guess: new Int32Array(16), guesses: 0, range: 16 }
    this.lastQp = this.run = this.count = this.px = this.py = 0
    this.gop = -1
  }

  /**
   * Codifica lo que haya en `src`. `key`: sin apoyarse en nada (por aquí se puede empezar a ver). `group`: qué número de grupo empieza, que
   * tiene que ser distinto del anterior. Devuelve el paquete listo para el MP4.
   */
  frame(key: boolean, group = this.gop + 1): Uint8Array {
    if (this.gop < 0) key = true
    if (key) (this.count = 0), (this.gop = group)
    const { mw, mh } = this.at, base = Math.max(MIN_QP, Math.min(51, Math.round(this.set.qp) - (key ? 3 : 0)))
    this.plan(base)
    const b = this.bits
    b.reset()
    b.ue(0)
    b.ue(key ? 7 : 5)
    b.ue(this.set.card ?? 0)
    b.put(this.count & 255, 8)
    if (key) {
      b.ue(this.gop & 255)
      b.put(0, 2)
    } else b.put(0, 3)
    b.se(base - 26)
    this.lastQp = base
    this.run = 0
    this.kind.fill(-2)
    ;[this.mx, this.oldX, this.my, this.oldY] = [this.oldX, this.mx, this.oldY, this.my]
    this.mx.fill(0)
    this.my.fill(0)
    this.hunt.ref = this.ref
    for (let y = 0; y < mh; y++) for (let x = 0; x < mw; x++) {
      b.room(1024)
      if (key) this.still(x, y)
      else this.moving(x, y)
    }
    if (this.run) b.ue(this.run)
    b.close()
    deblock(this.rec, { qp: this.qp, intra: this.intra, nnz: this.nnz, mx: this.mx, my: this.my, row: this.row, first: this.first })
    this.rec.seal()
    ;[this.rec, this.ref] = [this.ref, this.rec]
    this.count++
    return packet(key ? 0x65 : 0x41, b)
  }

  /** El QP de cada macrobloque: donde casi no hay dibujo se ven hasta los errores más pequeños, y en lo recargado se esconden. */
  private plan(base: number): void {
    const { mw, mh, ys, yo, cs, co } = this.at, { y, u, v } = this.src, strength = this.set.adaptive ?? 1
    const busy = (p: Uint8Array, o: number, s: number, n: number): number => {
      let sum = 0, two = 0
      for (let r = 0; r < n; r++, o += s) for (let x = 0; x < n; x++) (sum += p[o + x]), (two += p[o + x] * p[o + x])
      return two - (sum * sum) / (n * n)
    }
    for (let my = 0, m = 0; my < mh; my++) for (let mx = 0; mx < mw; mx++, m++) {
      const c = co + my * 8 * cs + mx * 8
      const e = strength ? busy(y, yo + my * 16 * ys + mx * 16, ys, 16) + busy(u, c, cs, 8) + busy(v, c, cs, 8) : 0
      const d = strength ? Math.max(-10, strength * (Math.log2(Math.max(1, e)) - 14.4)) : 0
      this.wanted[m] = Math.max(MIN_QP, Math.min(51, Math.round(base + d)))
    }
  }

  // ---- Fotogramas que no se apoyan en nada

  private still(x: number, y: number): void {
    const m = y * this.at.mw + x, qp = this.wanted[m]
    this.lookIntra(x, y, qp, 0, Infinity, Infinity)
    this.keep(x, y, this.best!, this.colorIntra, this.bits)
  }

  /**
   * La mejor manera de hacer el macrobloque a partir de sus vecinos. Deja el resultado en `best` (null si no baja de
   * `most`). `rough`: la SATD de lo que ya se tiene; si de un vistazo sale el doble, no se sigue.
   */
  private best: Luma | null = null
  private bestIs4 = false
  private lookIntra(x: number, y: number, qp: number, offset: number, most: number, rough: number): void {
    const { ys, yo, cs, co } = this.at, { src, rec } = this, o = yo + y * 16 * ys + x * 16, c = co + y * 8 * cs + x * 8
    const left = x > 0, top = y > 0, lambda = LAMBDA[qp], price = PRICE[qp]
    this.best = null
    // Entero
    let mode = 2, score = Infinity
    for (let k = 0; k < 4; k++) {
      if (!allowed16(k, left, top)) continue
      intra16(k, rec.y, o, ys, left, top, this.tmp)
      const s = satd(src.y, o, ys, this.tmp, 0, 16, 16, 16) + lambda * (k ? 3 : 1)
      if (s < score) (score = s), (mode = k), this.p.set(this.tmp)
    }
    if (score > 2 * rough) return
    // El color, una vez para las dos maneras de hacer la luz
    let cm = 0, cbest = Infinity
    for (let mode = 0; mode < 4; mode++) {
      if (!allowedChroma(mode, left, top)) continue
      intraChroma(mode, rec.u, c, cs, left, top, this.tmp)
      let s = satd(src.u, c, cs, this.tmp, 0, 8, 8, 8)
      intraChroma(mode, rec.v, c, cs, left, top, this.tmp)
      s += satd(src.v, c, cs, this.tmp, 0, 8, 8, 8) + lambda * (mode ? (mode < 3 ? 3 : 5) : 1)
      if (s < cbest) (cbest = s), (cm = mode)
    }
    intraChroma(cm, rec.u, c, cs, left, top, this.pc)
    intraChroma(cm, rec.v, c, cs, left, top, this.pcm)
    this.pc.set(this.pcm.subarray(0, 64), 64)
    const col = this.colorIntra
    this.color(col, this.pc, c, qp, ROUND_INTRA)
    const a = this.tries[0]
    this.luma16(a, o, qp)
    const b = a.bits
    b.reset()
    b.ue(offset + 1 + mode + 4 * col.cbp + (a.cbp ? 12 : 0))
    b.ue(cm)
    b.se(this.step(qp))
    writeLevels(b, a.lev, 256, 16, this.around(x, y, 0, a.nnz))
    if (a.cbp) this.writeLuma(b, a, x, y, 15, 1)
    this.writeColor(b, col, x, y)
    a.cost = ssd(src.y, o, ys, a.px, 0, 16, 16, 16) + col.error + price * b.length
    if (a.cost < most) (this.best = a), (this.bestIs4 = false), (most = a.cost)
    // En trozos de 4×4, cada uno a partir de los anteriores
    const d = this.tries[1]
    if (this.luma4(d, x, y, o, qp, col, cm, offset, most)) (this.best = d), (this.bestIs4 = true)
  }

  /** Transforma y cuantiza la luz de un 16×16 cuya predicción está en `p`. */
  private luma16(t: Luma, o: number, qp: number): void {
    const { ys } = this.at, { w, p } = this, y = this.src.y, dc = DC
    for (let k = 0; k < 16; k++) {
      const q = BY[k] * 4 * 16 + BX[k] * 4
      forward(y, o + BY[k] * 4 * ys + BX[k] * 4, ys, p, q, 16, w, k * 16)
      dc[BY[k] * 4 + BX[k]] = w[k * 16]
    }
    hadamard(dc, 0)
    quantizeDC(dc, DCL, qp, ROUND_INTRA)
    t.lev.set(DCL, 256)
    rescaleDC(DCL, dc, qp)
    let any = 0, score = 0
    for (let k = 0; k < 16; k++) {
      t.lev[k * 16] = 0
      any += t.nnz[k] = quantize(w, k * 16, t.lev, k * 16, 1, qp, ROUND_INTRA)
      if (t.nnz[k] && score < 6) score += worth(t.lev, k * 16 + 1, 15)
    }
    if (any && score < 6) (any = 0), t.nnz.fill(0)
    t.cbp = any ? 15 : 0
    for (let k = 0; k < 16; k++) {
      const q = BY[k] * 4 * 16 + BX[k] * 4, v = dc[BY[k] * 4 + BX[k]]
      if (t.nnz[k]) {
        w[k * 16] = v
        inverse(w, k * 16, p, q, 16, t.pc, q, 16)
      } else inverseDC(v, p, q, 16, t.pc, q, 16)
    }
  }

  /** Lo mismo con los dos colores. `p`: su predicción, 8×8 y 8×8 seguidos. */
  private color(t: Color, p: Uint8Array, c: number, qp: number, round: number): void {
    const { cs } = this.at, { w } = this, qc = CHROMA_QP[qp], m = MF[qc * 16], shift = 16 + ((qc / 6) | 0), f = round << (shift - 6)
    let some = 0, all = 0
    t.error = 0
    for (let k = 0; k < 2; k++) {
      const a = k ? this.src.v : this.src.u, P = k * 64
      for (let i = 0; i < 4; i++) forward(a, c + (i >> 1) * 4 * cs + (i & 1) * 4, cs, p, P + (i >> 1) * 32 + (i & 1) * 4, 8, w, i * 16)
      const d0 = w[0], d1 = w[16], d2 = w[32], d3 = w[48]
      const h = [d0 + d1 + d2 + d3, d0 - d1 + d2 - d3, d0 + d1 - d2 - d3, d0 - d1 - d2 + d3]
      for (let i = 0; i < 4; i++) {
        const v = h[i], l = ((v < 0 ? -v : v) * m + f) >> shift
        t.dc[k * 4 + i] = v < 0 ? -l : l
        if (l) some = 1
      }
      let score = 0, n = 0
      for (let i = 0; i < 4; i++) {
        t.ac[(k * 4 + i) * 16] = 0
        n += t.nnz[k * 4 + i] = quantize(w, i * 16, t.ac, (k * 4 + i) * 16, 1, qc, round)
        if (t.nnz[k * 4 + i] && score < 7) score += worth(t.ac, (k * 4 + i) * 16 + 1, 15)
      }
      if (n && score < 7) (n = 0), t.nnz.fill(0, k * 4, k * 4 + 4), t.ac.fill(0, k * 64, k * 64 + 64)
      all += n
      rescaleChromaDC(t.dc, k * 4, DC, 0, qc)
      for (let i = 0; i < 4; i++) {
        const q = P + (i >> 1) * 32 + (i & 1) * 4
        if (t.nnz[k * 4 + i]) {
          w[i * 16] = DC[i]
          inverse(w, i * 16, p, q, 8, t.pc, q, 8)
        } else inverseDC(DC[i], p, q, 8, t.pc, q, 8)
      }
      t.error += ssd(a, c, cs, t.px.subarray(P, P + 64), 0, 8, 8, 8)
    }
    t.cbp = all ? 2 : some
  }

  /** Trozo a trozo: cada uno se predice, se corrige y ya sirve de vecino al siguiente. Trabaja sobre el propio fotograma. */
  private luma4(t: Luma, x: number, y: number, o: number, qp: number, col: Color, cm: number, offset: number, most: number): boolean {
    const { ys, mw } = this.at, { w, edge, modes, mode4 } = this, r = this.rec.y, src = this.src.y, lambda = LAMBDA[qp], bw = mw * 4, B = y * 4 * bw + x * 4
    let error = col.error
    for (let k = 0; k < 16; k++) {
      const bx = BX[k], by = BY[k], i = o + by * 4 * ys + bx * 4, at = B + by * bw + bx
      const left = bx > 0 || x > 0, top = by > 0 || y > 0
      const corner = by === 0 ? y > 0 && (bx < 3 || x < mw - 1) : bx === 0 ? true : bx === 2 ? true : bx === 1 && (by & 1) === 0
      edges4(r, i, ys, left, top, corner)
      const guess = left && top ? Math.min(mode4[at - 1], mode4[at - bw]) : 2
      let mode = 2, score = Infinity
      for (let n = 0; n < 9; n++) {
        if (!allowed4(n, left, top)) continue
        intra4(n, left, top, this.tmp, 0, 4)
        const s = satd4(src, i, ys, this.tmp, 0, 4) + lambda * (n === guess ? 1 : 4)
        if (s < score) {
          score = s
          mode = n
          edge.set(this.tmp.subarray(0, 16))
        }
      }
      mode4[at] = mode
      modes[k] = mode === guess ? 255 : mode < guess ? mode : mode - 1
      forward(src, i, ys, edge, 0, 4, w, 0)
      const n = (t.nnz[k] = quantize(w, 0, t.lev, k * 16, 0, qp, ROUND_INTRA))
      if (n) inverse(w, 0, edge, 0, 4, this.rec.yc, i, ys)
      else for (let q = 0; q < 4; q++) for (let c = 0; c < 4; c++) r[i + q * ys + c] = edge[q * 4 + c]
      error += ssd(src, i, ys, r, i, ys, 4, 4)
      if (error >= most) return false
    }
    t.cbp = 0
    for (let k = 0; k < 16; k++) if (t.nnz[k]) t.cbp |= 1 << (k >> 2)
    const b = t.bits, cbp = t.cbp + 16 * col.cbp
    b.reset()
    b.ue(offset)
    for (let k = 0; k < 16; k++) if (modes[k] === 255) b.put(1, 1)
    else b.put(modes[k], 4)
    b.ue(cm)
    b.ue(CBP_INTRA_CODE[cbp])
    if (cbp) {
      b.se(this.step(qp))
      this.writeLuma(b, t, x, y, 16, 0)
      this.writeColor(b, col, x, y)
    }
    t.cost = error + PRICE[qp] * b.length
    return t.cost < most
  }

  // ---- Escribir los coeficientes

  /** Lo que cambia el QP desde el último macrobloque que llevó algo. Da la vuelta: de 8 a 51 se va por el otro lado. */
  private step(qp: number): number {
    const d = qp - this.lastQp
    return d > 25 ? d - 52 : d < -26 ? d + 52 : d
  }

  /** La tabla que toca según lo llenos que estén los bloques de la izquierda y de arriba. `own`: los de este macrobloque. */
  private around(x: number, y: number, k: number, own: Uint8Array): number {
    const bx = BX[k], by = BY[k], bw = this.at.mw * 4, i = (y * 4 + by) * bw + x * 4 + bx
    const left = bx > 0 || x > 0, top = by > 0 || y > 0
    const a = left ? (bx > 0 ? own[SPOT[by * 4 + bx - 1]] : this.nnz[i - 1]) : 0, b = top ? (by > 0 ? own[SPOT[by * 4 - 4 + bx]] : this.nnz[i - bw]) : 0
    return TOKEN_TABLE[left && top ? (a + b + 1) >> 1 : a + b]
  }
  private writeLuma(b: Bits, t: Luma, x: number, y: number, max: number, skip: number): void {
    for (let k = 0; k < 16; k++) {
      if (t.cbp & (1 << (k >> 2))) writeLevels(b, t.lev, k * 16 + skip, max, this.around(x, y, k, t.nnz))
      else t.nnz[k] = 0
    }
  }
  private writeColor(b: Bits, t: Color, x: number, y: number): void {
    if (!t.cbp) return
    writeLevels(b, t.dc, 0, 4, 4)
    writeLevels(b, t.dc, 4, 4, 4)
    if (t.cbp < 2) return
    const { nnzC } = this, mw = this.at.mw
    for (let k = 0; k < 8; k++) {
      const bx = k & 1, by = (k >> 1) & 1, m = y * mw + x, left = bx > 0 || x > 0, top = by > 0 || y > 0
      const a = left ? (bx ? t.nnz[k - 1] : nnzC[(m - 1) * 8 + k + 1]) : 0, c = top ? (by ? t.nnz[k - 2] : nnzC[(m - mw) * 8 + k + 2]) : 0
      writeLevels(b, t.ac, k * 16 + 1, 15, TOKEN_TABLE[left && top ? (a + c + 1) >> 1 : a + c])
    }
  }

  /** Se queda con una manera de hacer el macrobloque: la escribe y la deja en el fotograma. */
  private keep(x: number, y: number, t: Luma, col: Color, b: Bits): void {
    const { mw, ys, yo, cs, co } = this.at, m = y * mw + x, qp = this.wanted[m], intra = t !== this.tries[2], is4 = intra && this.bestIs4
    b.append(t.bits)
    const bw = mw * 4, B = y * 4 * bw + x * 4, G = this.first + y * 2 * this.row + x * 2
    for (let k = 0; k < 16; k++) this.nnz[B + BY[k] * bw + BX[k]] = t.nnz[k]
    if (col.cbp === 2) this.nnzC.set(col.nnz, m * 8)
    else this.nnzC.fill(0, m * 8, m * 8 + 8)
    if (!is4) for (let r = 0; r < 4; r++) this.mode4.fill(2, B + r * bw, B + r * bw + 4)
    this.intra[m] = intra ? 1 : 0
    if (intra) this.kind[G] = this.kind[G + 1] = this.kind[G + this.row] = this.kind[G + this.row + 1] = -1
    if ((intra && !is4) || t.cbp || col.cbp) this.lastQp = qp
    this.qp[m] = this.lastQp
    if (!is4) {
      const o = yo + y * 16 * ys + x * 16
      for (let r = 0; r < 16; r++) this.rec.y.set(t.px.subarray(r * 16, r * 16 + 16), o + r * ys)
    }
    this.paint(col.px, co + y * 8 * cs + x * 8)
  }
  private paint(px: Uint8Array, c: number): void {
    const { cs } = this.at
    for (let r = 0; r < 8; r++) {
      this.rec.u.set(px.subarray(r * 8, r * 8 + 8), c + r * cs)
      this.rec.v.set(px.subarray(64 + r * 8, 72 + r * 8), c + r * cs)
    }
  }

  // ---- Fotogramas que se apoyan en el anterior

  /** Lo que se espera que se mueva un trozo (en cuartos de macrobloque: columna, fila y ancho), por cómo se mueven sus vecinos. Deja (px, py). */
  private expect(i: number, wide: number, prefer: number): void {
    const { kind, mx, my, row } = this, a = i - 1, b = i - row
    let c = b + wide
    if (kind[c] === -2) c = b - 1
    const ka = kind[a], kb = kind[b], kc = kind[c]
    // Las mitades de un macrobloque miran antes a un vecino concreto
    if (prefer) {
      const p = prefer === 1 ? a : prefer === 2 ? b : c
      if (kind[p] === 0) {
        this.px = mx[p]
        this.py = my[p]
        return
      }
    }
    const n = (ka === 0 ? 1 : 0) + (kb === 0 ? 1 : 0) + (kc === 0 ? 1 : 0)
    if (n === 1 || (kb === -2 && kc === -2 && ka !== -2)) {
      const p = n === 1 ? (ka === 0 ? a : kb === 0 ? b : c) : a
      this.px = mx[p]
      this.py = my[p]
    } else {
      this.px = median(mx[a], mx[b], mx[c])
      this.py = median(my[a], my[b], my[c])
    }
  }

  private moving(x: number, y: number): void {
    const { at, src, ref, kind, mx, my, row } = this, { mw, ys, yo, cs, co } = at, m = y * mw + x, qp = this.wanted[m], lambda = LAMBDA[qp], price = PRICE[qp]
    const o = yo + y * 16 * ys + x * 16, c = co + y * 8 * cs + x * 8, X = x * 16, Y = y * 16, G = this.first + y * 2 * row + x * 2
    // Tal cual estaba, movido como sus vecinos: no cuesta casi nada, así que es lo primero que se mira
    const a = G - 1, b = G - row
    this.expect(G, 2, 0)
    const ex = this.px, ey = this.py
    let sx = ex, sy = ey
    if (kind[a] === -2 || kind[b] === -2 || (kind[a] === 0 && mx[a] === 0 && my[a] === 0) || (kind[b] === 0 && mx[b] === 0 && my[b] === 0)) sx = sy = 0
    const inside = X + (sx >> 2) >= -24 && X + (sx >> 2) <= mw * 16 + 8 && Y + (sy >> 2) >= -24 && Y + (sy >> 2) <= at.mh * 16 + 8
    let skip = Infinity
    if (inside) {
      moveLuma(ref, X, Y, sx, sy, 16, 16, this.skipped, 0, 16)
      this.chromaFrom(x, y, 0, 0, 8, 8, sx, sy, this.colorSkip.px)
      const col = this.colorSkip
      col.error = ssd(src.u, c, cs, col.px, 0, 8, 8, 8) + ssd(src.v, c, cs, col.px.subarray(64), 0, 8, 8, 8)
      skip = ssd(src.y, o, ys, this.skipped, 0, 16, 16, 16) + col.error + price
      if (this.nothing(o, c, qp)) return this.leave(x, y, sx, sy)
    }
    // Entero, en mitades o en cuartos
    const k = this.hunt
    k.lambda = lambda
    k.guess[0] = mx[a]
    k.guess[1] = my[a]
    k.guess[2] = mx[b]
    k.guess[3] = my[b]
    k.guess[4] = mx[b + 2]
    k.guess[5] = my[b + 2]
    k.guess[6] = this.oldX[G]
    k.guess[7] = this.oldY[G]
    k.guesses = 4
    hunt(k, X, Y, 16, 16, ex, ey)
    let split = 0, cost = found.cost + lambda
    const mv = MV
    mv[0] = found.mx
    mv[1] = found.my
    const wx = found.mx, wy = found.my
    if (cost > lambda * 24) {
      // Los cuartos
      let sum = lambda * (5 + 4)
      kind[G] = kind[G + 1] = kind[G + row] = kind[G + row + 1] = -2
      k.guess[0] = wx
      k.guess[1] = wy
      k.guesses = 1
      for (let q = 0; q < 4 && sum < cost + lambda * 16; q++) {
        const g = G + (q & 1) + (q >> 1) * row
        this.expect(g, 1, 0)
        hunt(k, X + (q & 1) * 8, Y + (q >> 1) * 8, 8, 8, this.px, this.py)
        sum += found.cost
        kind[g] = 0
        mv[2 + q * 2] = mx[g] = found.mx
        mv[3 + q * 2] = my[g] = found.my
      }
      const quarters = kind[G + row + 1] === 0
      if (quarters && sum < cost) (split = 3), (cost = sum)
      // Las mitades, solo si los cuartos dicen que hay algo que partir
      if (quarters && sum < cost + lambda * 12) for (let way = 1; way <= 2; way++) {
        const w = way === 1 ? 16 : 8, h = way === 1 ? 8 : 16
        let total = lambda * 3
        kind[G] = kind[G + 1] = kind[G + row] = kind[G + row + 1] = -2
        for (let n = 0; n < 2; n++) {
          const g = way === 1 ? G + n * row : G + n, first = way === 1 ? n * 2 : n
          this.expect(g, way === 1 ? 2 : 1, way === 1 ? (n ? 1 : 2) : n ? 3 : 1)
          k.guess[0] = mv[2 + first * 2]
          k.guess[1] = mv[3 + first * 2]
          k.guess[2] = wx
          k.guess[3] = wy
          k.guesses = 2
          hunt(k, X + (way === 2 ? n * 8 : 0), Y + (way === 1 ? n * 8 : 0), w, h, this.px, this.py)
          total += found.cost
          HALVES[way * 4 - 4 + n * 2] = found.mx
          HALVES[way * 4 - 3 + n * 2] = found.my
          const g2 = way === 1 ? g + 1 : g + row
          kind[g] = kind[g2] = 0
          mx[g] = mx[g2] = found.mx
          my[g] = my[g2] = found.my
        }
        if (total < cost) (cost = total), (split = way)
      }
    }
    // Se hace de verdad
    const t = this.tries[2], bits = t.bits, col = this.colorInter
    bits.reset()
    bits.ue(split)
    if (split === 3) bits.put(15, 4)
    kind[G] = kind[G + 1] = kind[G + row] = kind[G + row + 1] = -2
    const parts = split === 0 ? 1 : split === 3 ? 4 : 2, W = split === 0 || split === 1 ? 2 : 1, H = split === 0 || split === 2 ? 2 : 1
    for (let n = 0; n < parts; n++) {
      const qx = split === 2 ? n : split === 3 ? n & 1 : 0, qy = split === 1 ? n : split === 3 ? n >> 1 : 0, g = G + qy * row + qx
      const vx = split === 0 ? mv[0] : split === 3 ? mv[2 + n * 2] : HALVES[split * 4 - 4 + n * 2], vy = split === 0 ? mv[1] : split === 3 ? mv[3 + n * 2] : HALVES[split * 4 - 3 + n * 2]
      this.expect(g, W, split === 1 ? (n ? 1 : 2) : split === 2 ? (n ? 3 : 1) : 0)
      bits.se(vx - this.px)
      bits.se(vy - this.py)
      for (let r = 0; r < H; r++) for (let s = 0; s < W; s++) {
        const i = g + r * row + s
        kind[i] = 0
        mx[i] = vx
        my[i] = vy
      }
      moveLuma(ref, X + qx * 8, Y + qy * 8, vx, vy, W * 8, H * 8, this.pm, qy * 128 + qx * 8, 16)
      this.chromaFrom(x, y, qx * 4, qy * 4, W * 4, H * 4, vx, vy, this.pcm)
    }
    this.lumaInter(t, o, qp)
    this.color(col, this.pcm, c, qp, ROUND_INTER)
    const cbp = t.cbp + 16 * col.cbp
    bits.ue(CBP_INTER_CODE[cbp])
    if (cbp) {
      bits.se(this.step(qp))
      this.writeLuma(bits, t, x, y, 16, 0)
      this.writeColor(bits, col, x, y)
    }
    t.cost = ssd(src.y, o, ys, t.px, 0, 16, 16, 16) + col.error + price * bits.length
    const keepX = [mx[G], mx[G + 1], mx[G + row], mx[G + row + 1]], keepY = [my[G], my[G + 1], my[G + row], my[G + row + 1]]
    let best: Luma = t, least = Math.min(t.cost, skip)
    // Si moverlo no lo explica bien, a lo mejor sale de sus vecinos (algo que acaba de aparecer)
    if (cost > lambda * 40) {
      this.lookIntra(x, y, qp, 5, least, cost)
      if (this.best) (best = this.best), (least = best.cost)
    }
    if (best === t && skip <= t.cost) return this.leave(x, y, sx, sy)
    this.bits.ue(this.run)
    this.run = 0
    if (best === t) {
      this.keep(x, y, t, col, this.bits)
      kind[G] = kind[G + 1] = kind[G + row] = kind[G + row + 1] = 0
      ;[mx[G], mx[G + 1], mx[G + row], mx[G + row + 1]] = keepX
      ;[my[G], my[G + 1], my[G + row], my[G + row + 1]] = keepY
    } else {
      this.keep(x, y, best, this.colorIntra, this.bits)
      mx[G] = mx[G + 1] = mx[G + row] = mx[G + row + 1] = my[G] = my[G + 1] = my[G + row] = my[G + row + 1] = 0
    }
  }

  /** Los dos colores de un trozo movido, en `p` (8×8 y 8×8 seguidos). */
  private chromaFrom(x: number, y: number, qx: number, qy: number, w: number, h: number, vx: number, vy: number, p: Uint8Array): void {
    moveChroma(this.ref.u, this.at, x * 8 + qx, y * 8 + qy, vx, vy, w, h, p, qy * 8 + qx, 8)
    moveChroma(this.ref.v, this.at, x * 8 + qx, y * 8 + qy, vx, vy, w, h, p, 64 + qy * 8 + qx, 8)
  }

  /** ¿Lo que falta en el bloque saltado es tan poco que al cuantizar no queda nada? */
  private nothing(o: number, c: number, qp: number): boolean {
    const { ys, cs } = this.at, { w, src } = this
    let score = 0
    for (let k = 0; k < 16; k++) {
      forward(src.y, o + BY[k] * 4 * ys + BX[k] * 4, ys, this.skipped, BY[k] * 64 + BX[k] * 4, 16, w, 0)
      if (quantize(w, 0, DCL, 0, 0, qp, ROUND_INTER) && (score += worth(DCL, 0, 16)) >= 6) return false
    }
    const qc = CHROMA_QP[qp], m = MF[qc * 16], shift = 16 + ((qc / 6) | 0), f = ROUND_INTER << (shift - 6)
    for (let k = 0; k < 2; k++) {
      const a = k ? src.v : src.u
      let d = 0
      score = 0
      const h = DC
      for (let i = 0; i < 4; i++) {
        forward(a, c + (i >> 1) * 4 * cs + (i & 1) * 4, cs, this.colorSkip.px, k * 64 + (i >> 1) * 32 + (i & 1) * 4, 8, w, 0)
        h[i] = w[0]
        if (quantize(w, 0, DCL, 0, 1, qc, ROUND_INTER) && (score += worth(DCL, 1, 15)) >= 7) return false
      }
      d = Math.max(Math.abs(h[0] + h[1] + h[2] + h[3]), Math.abs(h[0] - h[1] + h[2] - h[3]), Math.abs(h[0] + h[1] - h[2] - h[3]), Math.abs(h[0] - h[1] - h[2] + h[3]))
      if ((d * m + f) >> shift) return false
    }
    return true
  }

  /** Deja el macrobloque como estaba, movido como sus vecinos. */
  private leave(x: number, y: number, sx: number, sy: number): void {
    const { mw, ys, yo, cs, co } = this.at, m = y * mw + x, bw = mw * 4, B = y * 4 * bw + x * 4, G = this.first + y * 2 * this.row + x * 2, { row } = this
    this.run++
    this.qp[m] = this.lastQp
    this.intra[m] = 0
    for (let r = 0; r < 4; r++) this.nnz.fill(0, B + r * bw, B + r * bw + 4), this.mode4.fill(2, B + r * bw, B + r * bw + 4)
    this.nnzC.fill(0, m * 8, m * 8 + 8)
    this.kind[G] = this.kind[G + 1] = this.kind[G + row] = this.kind[G + row + 1] = 0
    this.mx[G] = this.mx[G + 1] = this.mx[G + row] = this.mx[G + row + 1] = sx
    this.my[G] = this.my[G + 1] = this.my[G + row] = this.my[G + row + 1] = sy
    const o = yo + y * 16 * ys + x * 16
    for (let r = 0; r < 16; r++) this.rec.y.set(this.skipped.subarray(r * 16, r * 16 + 16), o + r * ys)
    this.paint(this.colorSkip.px, co + y * 8 * cs + x * 8)
  }

  /** Transforma y cuantiza la luz de un macrobloque movido, cuya predicción está en `pm`. Los restos que no pagan su viaje se tiran. */
  private lumaInter(t: Luma, o: number, qp: number): void {
    const { ys } = this.at, { w, pm } = this, y = this.src.y
    let total = 0
    t.cbp = 0
    for (let q = 0; q < 4; q++) {
      let score = 0, n = 0
      for (let k = q * 4; k < q * 4 + 4; k++) {
        forward(y, o + BY[k] * 4 * ys + BX[k] * 4, ys, pm, BY[k] * 64 + BX[k] * 4, 16, w, k * 16)
        n += t.nnz[k] = quantize(w, k * 16, t.lev, k * 16, 0, qp, ROUND_INTER)
        if (t.nnz[k] && score < 6) score += worth(t.lev, k * 16, 16)
      }
      if (n && score >= 4) (t.cbp |= 1 << q), (total += score)
      else t.nnz.fill(0, q * 4, q * 4 + 4)
    }
    if (total < 6) (t.cbp = 0), t.nnz.fill(0)
    for (let k = 0; k < 16; k++) {
      const q = BY[k] * 64 + BX[k] * 4
      if (t.nnz[k]) inverse(w, k * 16, pm, q, 16, t.pc, q, 16)
      else for (let r = 0; r < 64; r += 16) for (let s = 0; s < 4; s++) t.px[q + r + s] = pm[q + r + s]
    }
  }
}

const DC = new Int32Array(16), DCL = new Int32Array(16), MV = new Int32Array(10), HALVES = new Int32Array(8)
/** Número de bloque de cada sitio (fila · 4 + columna). */
const SPOT = Uint8Array.of(0, 1, 4, 5, 2, 3, 6, 7, 8, 9, 12, 13, 10, 11, 14, 15)
const median = (a: number, b: number, c: number): number => (a > b ? (b > c ? b : a > c ? c : a) : a > c ? a : b > c ? c : b)

/** Por debajo de esto hay niveles que no caben en los códigos del perfil básico. */
const MIN_QP = 8
/** Lo que vale un bit al lado de un error al cuadrado (`PRICE`) o de una SATD (`LAMBDA`), por QP. */
const PRICE = Float64Array.from({ length: 52 }, (_, qp) => 0.85 * 2 ** ((qp - 12) / 3))
const LAMBDA = Float64Array.from({ length: 52 }, (_, qp) => 2 ** ((qp - 12) / 6))

/** Hasta dónde se puede mover un bloque en vertical, en píxeles, según lo grande que sea el cuadro (y por tanto el nivel). */
const tallest = (mbs: number): number => (mbs > 1620 ? 511 : mbs > 396 ? 255 : 127)
