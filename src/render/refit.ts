// Las cajas del árbol de una pieza que se deforma, puestas al día de una vez para cuando se abre y se cierra el obturador.

import type { Tree } from "./bvh.ts"

const box = new Float64Array(6 * 64), top = new Float32Array(8), topClose = new Float32Array(6)
/** Ajusta los nodos [base, base + n) de una pieza: caja al abrir en `nf`, al cerrar en `close`. `at`: su primer triángulo; `each`: triángulos por momento. Devuelve las dos cajas de la raíz. */
export function refit(tree: Tree, base: number, nf: Float32Array, close: Float32Array, T: Float32Array, frames: number, each: number, at: number): Float64Array {
  const ti = tree.nodesI, m = ti.length / 8, last = frames - 1
  for (let j = m - 1; j >= 0; j--) {
    const a = ti[j * 8 + 6], c = ti[j * 8 + 7], root = j === 0, o = root ? 0 : (base + j) * 8, q = root ? 0 : (base + j) * 6, nw = root ? top : nf, cw = root ? topClose : close
    if (c > 0) {
      for (let f = 0; f < frames; f++) {
        let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity
        for (let i = (f * each + at + a) * 12, e = i + c * 12; i < e; i += 12) {
          const x = T[i], y = T[i + 1], z = T[i + 2], ax = x + T[i + 4], ay = y + T[i + 5], az = z + T[i + 6], bx = x + T[i + 8], by = y + T[i + 9], bz = z + T[i + 10]
          if (x < x0) x0 = x
          if (x > x1) x1 = x
          if (ax < x0) x0 = ax
          if (ax > x1) x1 = ax
          if (bx < x0) x0 = bx
          if (bx > x1) x1 = bx
          if (y < y0) y0 = y
          if (y > y1) y1 = y
          if (ay < y0) y0 = ay
          if (ay > y1) y1 = ay
          if (by < y0) y0 = by
          if (by > y1) y1 = by
          if (z < z0) z0 = z
          if (z > z1) z1 = z
          if (az < z0) z0 = az
          if (az > z1) z1 = az
          if (bz < z0) z0 = bz
          if (bz > z1) z1 = bz
        }
        const p = f * 6
        box[p] = x0
        box[p + 1] = y0
        box[p + 2] = z0
        box[p + 3] = x1
        box[p + 4] = y1
        box[p + 5] = z1
      }
      const b = last * 6
      for (let k = 0; k < 6; k++) {
        let push = 0
        for (let i = 1; i < last; i++) {
          const d = box[k] + (i / last) * (box[b + k] - box[k]) - box[i * 6 + k]
          if (k < 3 ? d > push : d < push) push = d
        }
        const u = box[k], v = box[b + k], e = (k < 3 ? 1.5e-6 : -1.5e-6) * Math.max(Math.abs(u), Math.abs(v))
        nw[o + k] = u - push - e
        cw[q + k] = v - push - e
      }
    } else {
      const l = (base + a) * 8, r = l + 8, L = (base + a) * 6, R = L + 6
      nw[o] = nf[l] < nf[r] ? nf[l] : nf[r]
      nw[o + 1] = nf[l + 1] < nf[r + 1] ? nf[l + 1] : nf[r + 1]
      nw[o + 2] = nf[l + 2] < nf[r + 2] ? nf[l + 2] : nf[r + 2]
      nw[o + 3] = nf[l + 3] > nf[r + 3] ? nf[l + 3] : nf[r + 3]
      nw[o + 4] = nf[l + 4] > nf[r + 4] ? nf[l + 4] : nf[r + 4]
      nw[o + 5] = nf[l + 5] > nf[r + 5] ? nf[l + 5] : nf[r + 5]
      cw[q] = close[L] < close[R] ? close[L] : close[R]
      cw[q + 1] = close[L + 1] < close[R + 1] ? close[L + 1] : close[R + 1]
      cw[q + 2] = close[L + 2] < close[R + 2] ? close[L + 2] : close[R + 2]
      cw[q + 3] = close[L + 3] > close[R + 3] ? close[L + 3] : close[R + 3]
      cw[q + 4] = close[L + 4] > close[R + 4] ? close[L + 4] : close[R + 4]
      cw[q + 5] = close[L + 5] > close[R + 5] ? close[L + 5] : close[R + 5]
    }
  }
  return Float64Array.of(...top.subarray(0, 6), ...topClose)
}
