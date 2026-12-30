// Los cantos de una foto, y a qué distancia de cualquier punto está el más parecido. Es lo que permite preguntar «si esta
// pieza estuviera tres píxeles más allá, ¿caería su borde sobre algo?» miles de veces sin volver a mirar la foto.
//
// Hay dos clases de canto. El CONTORNO del sujeto tiene lado de dentro y lado de fuera, y así no se confunde el borde
// izquierdo de una pata con el derecho. Los de DENTRO (donde cambia el color) no se sabe hacia dónde miran: solo su dirección.

import { type Picture, blur } from "./picture.ts"

/** Puntos de canto. Las posiciones, en píxeles (el centro del primero es 0.5); el ángulo, el de la normal, en radianes. */
export type Edges = { x: Float32Array; y: Float32Array; angle: Float32Array; strength: Float32Array }

/** A qué distancia (en píxeles) está el canto más parecido de cada punto, según hacia dónde mire el que pregunta. */
export type Field = { w: number; h: number; bins: Float32Array[]; signed: boolean }

/** Lo más lejos que se mira, en píxeles. */
export const FAR = 60

/** Distancia (en línea recta) de cada píxel al sembrado más cercano. `seed`: 1 donde lo hay. `near`, si se da, recibe cuál es. */
export function distanceTo(seed: Uint8Array, w: number, h: number, near?: Int32Array): Float32Array {
  const BIG = 1e12, n = Math.max(w, h), f = new Float64Array(n), v = new Int32Array(n), z = new Float64Array(n + 1), out = new Float32Array(w * h), up = new Float64Array(w * h), from = near ? new Int32Array(w * h) : null
  // Primero por columnas (lo que hay arriba y abajo) y después por filas, con la envolvente de las parábolas
  for (let x = 0; x < w; x++) {
    let last = -1
    for (let y = 0; y < h; y++) {
      const i = y * w + x
      if (seed[i]) last = y
      up[i] = last < 0 ? BIG : (y - last) ** 2
      if (from) from[i] = last < 0 ? -1 : last * w + x
    }
    last = -1
    for (let y = h - 1; y >= 0; y--) {
      const i = y * w + x
      if (seed[i]) last = y
      if (last >= 0 && (last - y) ** 2 < up[i]) {
        up[i] = (last - y) ** 2
        if (from) from[i] = last * w + x
      }
    }
  }
  for (let y = 0; y < h; y++) {
    const o = y * w
    let k = -1
    for (let x = 0; x < w; x++) {
      f[x] = up[o + x]
      if (f[x] >= BIG) continue
      let s = -Infinity
      while (k >= 0) {
        s = (f[x] + x * x - (f[v[k]] + v[k] * v[k])) / (2 * (x - v[k]))
        if (s > z[k]) break
        k--
      }
      if (k < 0) s = -Infinity
      k++
      v[k] = x
      z[k] = s
      z[k + 1] = Infinity
    }
    if (k < 0) {
      for (let x = 0; x < w; x++) (out[o + x] = 1e6), near && (near[o + x] = -1)
      continue
    }
    let q = 0
    for (let x = 0; x < w; x++) {
      while (z[q + 1] < x) q++
      out[o + x] = Math.sqrt((x - v[q]) ** 2 + f[v[q]])
      if (near) near[o + x] = from![o + v[q]]
    }
  }
  return out
}

const TURN = 2 * Math.PI
/** En cuántos sentidos se reparten los cantos y cuántos píxeles «cuesta» girar uno de esos pasos. */
const SIGNED = 12, PLAIN = 8, SIGNED_COST = 2.5, PLAIN_COST = 2
const binOf = (angle: number, signed: boolean): number => {
  const span = signed ? TURN : Math.PI, n = signed ? SIGNED : PLAIN, a = ((angle % span) + span) % span
  return Math.round((a / span) * n) % n
}

/** Prepara el campo de distancias de unos cantos. */
export function fieldOf(e: Edges, w: number, h: number, signed: boolean): Field {
  const n = signed ? SIGNED : PLAIN, cost = signed ? SIGNED_COST : PLAIN_COST, raw: Float32Array[] = []
  for (let b = 0; b < n; b++) {
    const seed = new Uint8Array(w * h)
    let some = false
    for (let i = 0; i < e.x.length; i++) if (binOf(e.angle[i], signed) === b) (seed[Math.min(h - 1, Math.floor(e.y[i])) * w + Math.min(w - 1, Math.floor(e.x[i]))] = 1), (some = true)
    raw.push(some ? distanceTo(seed, w, h) : new Float32Array(w * h).fill(1e6))
  }
  const bins = raw.map(() => new Float32Array(w * h).fill(FAR)), reach = Math.floor(n / 2)
  for (let b = 0; b < n; b++) for (let d = -reach; d <= reach; d++) {
    // Con sentido, mirar al lado contrario no vale nunca
    const extra = Math.abs(d) * cost + (signed && Math.abs(d) > 2 ? 12 : 0), src = raw[(b + d + n) % n], to = bins[b]
    for (let i = 0; i < to.length; i++) if (src[i] + extra < to[i]) to[i] = src[i] + extra
  }
  return { w, h, bins, signed }
}

/** A qué distancia está el canto más parecido de un punto cualquiera, también entre píxeles. */
export function away(f: Field, bin: number, x: number, y: number): number {
  const { w, h } = f, d = f.bins[bin], u = x - 0.5, v = y - 0.5
  // Fuera de la foto, más lejos cuanto más fuera
  const out = Math.max(0, -u, u - (w - 1)) + Math.max(0, -v, v - (h - 1)), cu = Math.min(w - 1.001, Math.max(0, u)), cv = Math.min(h - 1.001, Math.max(0, v))
  const i = Math.floor(cu), j = Math.floor(cv), s = cu - i, t = cv - j, o = j * w + i
  return Math.min(FAR, (d[o] * (1 - s) + d[o + 1] * s) * (1 - t) + (d[o + w] * (1 - s) + d[o + w + 1] * s) * t + out)
}
export const binFor = (f: Field, angle: number): number => binOf(angle, f.signed)

/** El contorno de una máscara: sus píxeles que tocan algo de fuera, con la normal hacia fuera. El borde de la foto no es contorno. */
export function contourOf(mask: ArrayLike<number>, w: number, h: number, is = (i: number): boolean => !!mask[i]): Edges {
  const x: number[] = [], y: number[] = [], angle: number[] = [], R = 3
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
    const o = j * w + i
    if (!is(o)) continue
    const edge = (i > 0 && !is(o - 1)) || (i < w - 1 && !is(o + 1)) || (j > 0 && !is(o - w)) || (j < h - 1 && !is(o + w))
    if (!edge) continue
    // La normal, de lo que hay a su alrededor: hacia donde falta sujeto
    let gx = 0, gy = 0
    for (let dy = -R; dy <= R; dy++) for (let dx = -R; dx <= R; dx++) {
      if (dx * dx + dy * dy > R * R + 1) continue
      const X = Math.min(w - 1, Math.max(0, i + dx)), Y = Math.min(h - 1, Math.max(0, j + dy))
      if (!is(Y * w + X)) (gx += dx), (gy += dy)
    }
    if (!gx && !gy) continue
    x.push(i + 0.5)
    y.push(j + 0.5)
    angle.push(Math.atan2(gy, gx))
  }
  return { x: Float32Array.from(x), y: Float32Array.from(y), angle: Float32Array.from(angle), strength: new Float32Array(x.length).fill(1) }
}

/** Los cantos de dentro: donde el color cambia más deprisa que a los lados. `where`: solo ahí. */
export function innerEdges(p: Picture, where: ArrayLike<number>, sigma = 1.1): Edges {
  const { w, h, lab } = p, soft = [0, 1, 2].map((c) => blur(lab, w, h, sigma, 3, c)), mag = new Float32Array(w * h), dir = new Float32Array(w * h)
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x
    let a = 0, b = 0, c = 0
    for (let k = 0; k < 3; k++) {
      const s = soft[k], g = k ? 1.4 : 1, gx = ((s[i + 1] - s[i - 1]) / 2) * g, gy = ((s[i + w] - s[i - w]) / 2) * g
      a += gx * gx
      b += gx * gy
      c += gy * gy
    }
    // El sentido en que más cambian los tres canales a la vez
    const d = Math.sqrt((a - c) ** 2 + 4 * b * b)
    mag[i] = Math.sqrt((a + c + d) / 2)
    dir[i] = 0.5 * Math.atan2(2 * b, a - c)
  }
  // Fuerte es lo que destaca en ESTA foto: una niebla y un dibujo a tinta no tienen los mismos cantos
  const all: number[] = []
  for (let i = 0; i < mag.length; i += 3) if (where[i] && mag[i] > 0.4) all.push(mag[i])
  all.sort((a, b) => a - b)
  const strong = Math.min(4, Math.max(1.1, (all[Math.floor(all.length * 0.8)] ?? 0) * 0.8)), weak = strong * 0.45, on = new Uint8Array(w * h), stack: number[] = []
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x, m = mag[i]
    if (!where[i] || m < weak) continue
    const cx = Math.cos(dir[i]), cy = Math.sin(dir[i]), at = (s: number): number => {
      const u = x + cx * s, v = y + cy * s, a = Math.floor(u), b = Math.floor(v), fu = u - a, fv = v - b, o = b * w + a
      return a < 0 || b < 0 || a >= w - 1 || b >= h - 1 ? 0 : (mag[o] * (1 - fu) + mag[o + 1] * fu) * (1 - fv) + (mag[o + w] * (1 - fu) + mag[o + w + 1] * fu) * fv
    }
    if (m < at(1) || m <= at(-1)) continue
    on[i] = 1
    if (m >= strong) (on[i] = 2), stack.push(i)
  }
  // Un canto flojo cuenta si sigue a uno fuerte
  while (stack.length) {
    const i = stack.pop()!
    for (const d of [1, -1, w, -w, w + 1, w - 1, -w + 1, -w - 1]) if (on[i + d] === 1) (on[i + d] = 2), stack.push(i + d)
  }
  const x: number[] = [], y: number[] = [], angle: number[] = [], strength: number[] = []
  for (let i = 0; i < on.length; i++) if (on[i] === 2) (x.push((i % w) + 0.5), y.push(Math.floor(i / w) + 0.5), angle.push(dir[i]), strength.push(mag[i]))
  return { x: Float32Array.from(x), y: Float32Array.from(y), angle: Float32Array.from(angle), strength: Float32Array.from(strength) }
}
