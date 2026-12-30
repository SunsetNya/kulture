// El filtro de bloques: suaviza las costuras entre bloques sin tocar los bordes de verdad. Forma parte del estándar: el que
// lee el vídeo hace exactamente lo mismo, y el fotograma filtrado es el que sirve de referencia al siguiente.

import type { Picture } from "./predict.ts"
import { ALPHA, BETA, CHROMA_QP, TC0 } from "./tables.ts"

/** Lo que se sabe de los bloques de un fotograma. */
export type Blocks = {
  /** Por macrobloque: su QP de verdad (el de sus coeficientes o, si no lleva, el que traía) y si salió de sus vecinos. */
  readonly qp: Uint8Array
  readonly intra: Uint8Array
  /** Por bloque de 4×4 de la luz, cuántos coeficientes lleva. Fila: mw · 4. */
  readonly nnz: Uint8Array
  /** Por cuarto de macrobloque (8×8), de dónde viene, en cuartos de píxel. Fila: `row`; el primero está en `first`. */
  readonly mx: Int16Array
  readonly my: Int16Array
  readonly row: number
  readonly first: number
}

/** Cuatro píxeles de una costura de la luz. `a`: hacia el otro lado de la costura; `b`: a lo largo. */
function luma(p: Uint8Array, o: number, a: number, b: number, alpha: number, beta: number, tc0: number): void {
  for (let i = 0; i < 4; i++, o += b) {
    const p0 = p[o - a], q0 = p[o], p1 = p[o - 2 * a], q1 = p[o + a]
    let d = p0 - q0
    if (d >= alpha || -d >= alpha) continue
    d = p1 - p0
    if (d >= beta || -d >= beta) continue
    d = q1 - q0
    if (d >= beta || -d >= beta) continue
    const p2 = p[o - 3 * a], q2 = p[o + 2 * a], near = (p0 + q0 + 1) >> 1
    let tc = tc0
    d = p2 - p0
    if (d < beta && -d < beta) {
      tc++
      const v = (p2 + near - 2 * p1) >> 1
      p[o - 2 * a] = p1 + (v < -tc0 ? -tc0 : v > tc0 ? tc0 : v)
    }
    d = q2 - q0
    if (d < beta && -d < beta) {
      tc++
      const v = (q2 + near - 2 * q1) >> 1
      p[o + a] = q1 + (v < -tc0 ? -tc0 : v > tc0 ? tc0 : v)
    }
    const v = ((q0 - p0) * 4 + p1 - q1 + 4) >> 3, m = v < -tc ? -tc : v > tc ? tc : v
    const x = p0 + m, y = q0 - m
    p[o - a] = x < 0 ? 0 : x > 255 ? 255 : x
    p[o] = y < 0 ? 0 : y > 255 ? 255 : y
  }
}
/** Una costura entera (16 píxeles) entre macrobloques hechos de sus vecinos: la que más se suaviza. */
function lumaStrong(p: Uint8Array, o: number, a: number, b: number, alpha: number, beta: number): void {
  for (let i = 0; i < 16; i++, o += b) {
    const p0 = p[o - a], q0 = p[o], p1 = p[o - 2 * a], q1 = p[o + a], gap = p0 > q0 ? p0 - q0 : q0 - p0
    if (gap >= alpha) continue
    let d = p1 - p0
    if (d >= beta || -d >= beta) continue
    d = q1 - q0
    if (d >= beta || -d >= beta) continue
    const p2 = p[o - 3 * a], q2 = p[o + 2 * a], small = gap < (alpha >> 2) + 2
    d = p2 - p0
    if (small && d < beta && -d < beta) {
      p[o - a] = (p2 + 2 * p1 + 2 * p0 + 2 * q0 + q1 + 4) >> 3
      p[o - 2 * a] = (p2 + p1 + p0 + q0 + 2) >> 2
      p[o - 3 * a] = (2 * p[o - 4 * a] + 3 * p2 + p1 + p0 + q0 + 4) >> 3
    } else p[o - a] = (2 * p1 + p0 + q1 + 2) >> 2
    d = q2 - q0
    if (small && d < beta && -d < beta) {
      p[o] = (p1 + 2 * p0 + 2 * q0 + 2 * q1 + q2 + 4) >> 3
      p[o + a] = (p0 + q0 + q1 + q2 + 2) >> 2
      p[o + 2 * a] = (2 * p[o + 3 * a] + 3 * q2 + q1 + q0 + p0 + 4) >> 3
    } else p[o] = (2 * q1 + q0 + p1 + 2) >> 2
  }
}
function chroma(p: Uint8Array, o: number, a: number, b: number, alpha: number, beta: number, tc: number): void {
  for (let i = 0; i < 2; i++, o += b) {
    const p0 = p[o - a], q0 = p[o], p1 = p[o - 2 * a], q1 = p[o + a]
    let d = p0 - q0
    if (d >= alpha || -d >= alpha) continue
    d = p1 - p0
    if (d >= beta || -d >= beta) continue
    d = q1 - q0
    if (d >= beta || -d >= beta) continue
    const v = ((q0 - p0) * 4 + p1 - q1 + 4) >> 3, m = v < -tc ? -tc : v > tc ? tc : v
    const x = p0 + m, y = q0 - m
    p[o - a] = x < 0 ? 0 : x > 255 ? 255 : x
    p[o] = y < 0 ? 0 : y > 255 ? 255 : y
  }
}
function chromaStrong(p: Uint8Array, o: number, a: number, b: number, alpha: number, beta: number): void {
  for (let i = 0; i < 8; i++, o += b) {
    const p0 = p[o - a], q0 = p[o], p1 = p[o - 2 * a], q1 = p[o + a]
    let d = p0 - q0
    if (d >= alpha || -d >= alpha) continue
    d = p1 - p0
    if (d >= beta || -d >= beta) continue
    d = q1 - q0
    if (d >= beta || -d >= beta) continue
    p[o - a] = (2 * p1 + p0 + q1 + 2) >> 2
    p[o] = (2 * q1 + q0 + p1 + 2) >> 2
  }
}

/** Fuerza de cada uno de los cuatro tramos de una costura. */
const S = new Uint8Array(4)

export function deblock(pic: Picture, blocks: Blocks): void {
  const { mw, mh, ys, yo, cs, co } = pic.at, { y, u, v } = pic, { qp, intra, nnz, mx, my, row, first } = blocks, bw = mw * 4
  for (let my0 = 0, m = 0; my0 < mh; my0++) {
    for (let mx0 = 0; mx0 < mw; mx0++, m++) {
      const Y = yo + my0 * 16 * ys + mx0 * 16, C = co + my0 * 8 * cs + mx0 * 8, B = my0 * 4 * bw + mx0 * 4, G = first + my0 * 2 * row + mx0 * 2
      const own = qp[m], here = intra[m]
      // Primero las costuras verticales, de izquierda a derecha, y luego las horizontales, de arriba abajo
      for (let dir = 0; dir < 2; dir++) {
        const across = dir ? ys : 1, along = dir ? 1 : ys, acrossC = dir ? cs : 1, alongC = dir ? 1 : cs
        const back = dir ? bw : 1, side = dir ? 1 : bw, gback = dir ? row : 1, gside = dir ? 1 : row
        for (let e = 0; e < 4; e++) {
          if (e === 0 && (dir ? my0 : mx0) === 0) continue
          const other = e ? m : m - (dir ? mw : 1), strong = here | intra[other]
          if (strong) S.fill(3)
          else {
            const g = G + (e >> 1) * gback, moving = (e & 1) === 0
            let any = 0
            for (let k = 0; k < 4; k++) {
              const b = B + e * back + k * side
              let s = 0
              if (nnz[b] | nnz[b - back]) s = 2
              else if (moving) {
                const i = g + (k >> 1) * gside, dx = mx[i] - mx[i - gback], dy = my[i] - my[i - gback]
                if (dx > 3 || dx < -3 || dy > 3 || dy < -3) s = 1
              }
              S[k] = s
              any |= s
            }
            if (!any) continue
          }
          const q = e ? own : (own + qp[other] + 1) >> 1, alpha = ALPHA[q], beta = BETA[q], o = Y + e * 4 * across
          if (alpha) {
            if (strong && e === 0) lumaStrong(y, o, across, along, alpha, beta)
            else for (let k = 0; k < 4; k++) if (S[k]) luma(y, o + k * 4 * along, across, along, alpha, beta, TC0[q * 3 + S[k] - 1])
          }
          if (e & 1) continue
          const qc = e ? CHROMA_QP[own] : (CHROMA_QP[own] + CHROMA_QP[qp[other]] + 1) >> 1, alphaC = ALPHA[qc], betaC = BETA[qc], c = C + e * 2 * acrossC
          if (!alphaC) continue
          if (strong && e === 0) {
            chromaStrong(u, c, acrossC, alongC, alphaC, betaC)
            chromaStrong(v, c, acrossC, alongC, alphaC, betaC)
          } else
            for (let k = 0; k < 4; k++) {
              if (!S[k]) continue
              const tc = TC0[qc * 3 + S[k] - 1] + 1
              chroma(u, c + k * 2 * alongC, acrossC, alongC, alphaC, betaC, tc)
              chroma(v, c + k * 2 * alongC, acrossC, alongC, alphaC, betaC, tc)
            }
        }
      }
    }
  }
}
