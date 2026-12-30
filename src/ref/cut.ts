// Qué parte de una foto es el sujeto. Si trae transparencia, eso manda. Si no, se aprende cómo es el fondo por los bordes de
// la imagen (un degradado suave, unos cuantos colores y sus sombras), cómo es lo que no se le parece, y se corta por donde
// menos cuesta: donde hay un canto. Se repite unas cuantas veces, cada una con lo aprendido en la anterior.
//
// En Oklab, oscurecer algo es acercarlo al negro en línea recta: por eso la sombra que el sujeto echa en el fondo se
// reconoce como fondo aunque sea bastante más oscura.

import { DX, DY, cheapestCut } from "./flow.ts"
import type { SubjectHint } from "../core/scene.ts"
import { distanceTo } from "./edges.ts"
import { coverOf } from "./outline.ts"
import { type Picture, blur, halve } from "./picture.ts"

export type Subject = {
  /** 1 donde está el sujeto, al tamaño de la foto de trabajo. */
  mask: Uint8Array
  /** Lo mismo con los píxeles del borde a medias: qué parte de cada uno es sujeto. */
  cover: Float32Array
  /** Cuánto fiarse del recorte, de 0 a 1. */
  sure: number
  /** La foto entera cuenta: no hay silueta. */
  whole: boolean
  /** Zonas de las que no se está seguro: un punto suyo (de 0 a 1), qué se ha decidido y cuánto es, comparado con el sujeto. */
  doubts: Doubt[]
}
export type Doubt = { at: [number, number]; taken: "subject" | "back"; part: number }

type Gauss = { w: number; m: [number, number, number]; inv: Float64Array; k: number }
const LOG2PI3 = 1.5 * Math.log(2 * Math.PI)

/** Una campana a partir de medias y covarianza (xx, xy, xz, yy, yz, zz). */
function gauss(w: number, m: [number, number, number], c: ArrayLike<number>, floor: readonly [number, number, number]): Gauss {
  const xx = c[0] + floor[0], xy = c[1], xz = c[2], yy = c[3] + floor[1], yz = c[4], zz = c[5] + floor[2]
  const A = yy * zz - yz * yz, B = xz * yz - xy * zz, C = xy * yz - xz * yy, det = Math.max(1e-12, xx * A + xy * B + xz * C)
  return { w, m, inv: Float64Array.of(A / det, B / det, C / det, (xx * zz - xz * xz) / det, (xy * xz - xx * yz) / det, (xx * yy - xy * xy) / det), k: Math.log(Math.max(1e-9, w)) - 0.5 * Math.log(det) - LOG2PI3 }
}
/** Logaritmo de la densidad (con su peso) en un color. */
function logAt(g: Gauss, L: number, a: number, b: number): number {
  const x = L - g.m[0], y = a - g.m[1], z = b - g.m[2], v = g.inv
  return g.k - 0.5 * (x * (v[0] * x + 2 * (v[1] * y + v[2] * z)) + y * (v[3] * y + 2 * v[4] * z) + v[5] * z * z)
}
const FLOOR: readonly [number, number, number] = [1.2, 0.5, 0.5]

/** Reparte unos colores en K montones (medias y covarianzas), empezando por los que están más lejos entre sí. */
function mixture(lab: Float32Array, pick: ArrayLike<number>, K: number): Gauss[] {
  const n = pick.length
  if (!n) return []
  const at = (i: number, c: number): number => lab[pick[i] * 3 + c]
  const mean: [number, number, number][] = [[0, 0, 0]]
  for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) mean[0][c] += at(i, c) / n
  const own = new Uint8Array(n), far = new Float64Array(n).fill(Infinity)
  // El primero, el más parecido a la media; los demás, cada vez el más lejano de los que hay (con un tope, para que un punto suelto no gane)
  while (mean.length < K) {
    const m = mean[mean.length - 1], list: [number, number][] = []
    for (let i = 0; i < n; i++) {
      const d = (at(i, 0) - m[0]) ** 2 + (at(i, 1) - m[1]) ** 2 + (at(i, 2) - m[2]) ** 2
      if (d < far[i]) far[i] = d
      if (i % Math.max(1, Math.floor(n / 512)) === 0) list.push([far[i], i])
    }
    list.sort((a, b) => a[0] - b[0])
    const i = list[Math.floor(list.length * 0.95)][1]
    mean.push([at(i, 0), at(i, 1), at(i, 2)])
  }
  let out: Gauss[] = []
  for (let turn = 0; turn < 8; turn++) {
    const s = mean.map(() => new Float64Array(10))
    for (let i = 0; i < n; i++) {
      const L = at(i, 0), a = at(i, 1), b = at(i, 2)
      let best = 0, top = -Infinity
      for (let k = 0; k < mean.length; k++) {
        const v = turn < 4 ? -((L - mean[k][0]) ** 2 + (a - mean[k][1]) ** 2 + (b - mean[k][2]) ** 2) : out[k] ? logAt(out[k], L, a, b) : -Infinity
        if (v > top) (top = v), (best = k)
      }
      own[i] = best
      const q = s[best]
      q[0]++
      q[1] += L
      q[2] += a
      q[3] += b
      q[4] += L * L
      q[5] += L * a
      q[6] += L * b
      q[7] += a * a
      q[8] += a * b
      q[9] += b * b
    }
    out = []
    s.forEach((q, k) => {
      if (q[0] < 4) return void (mean[k] = [1e9, 1e9, 1e9])
      const m: [number, number, number] = [q[1] / q[0], q[2] / q[0], q[3] / q[0]]
      mean[k] = m
      out[k] = gauss(q[0] / n, m, [q[4] / q[0] - m[0] ** 2, q[5] / q[0] - m[0] * m[1], q[6] / q[0] - m[0] * m[2], q[7] / q[0] - m[1] ** 2, q[8] / q[0] - m[1] * m[2], q[9] / q[0] - m[2] ** 2], FLOOR)
    })
  }
  return out.filter(Boolean)
}

/** Un degradado suave (un polinomio de segundo grado por canal) que pasa por casi todos esos píxeles, y cuánto se apartan de él. */
type Slope = { c: Float64Array[]; var: [number, number, number] }
const TERMS = 6
function basis(x: number, y: number, out: Float64Array): void {
  out[0] = 1
  out[1] = x
  out[2] = y
  out[3] = x * x
  out[4] = x * y
  out[5] = y * y
}
function slope(p: Picture, pick: ArrayLike<number>): Slope {
  const n = pick.length, B = new Float64Array(TERMS), weight = new Float64Array(n).fill(1), c: Float64Array[] = [new Float64Array(TERMS), new Float64Array(TERMS), new Float64Array(TERMS)]
  const spread: [number, number, number] = [0, 0, 0]
  for (let turn = 0; turn < 6; turn++) {
    const A = new Float64Array(TERMS * TERMS), R = [0, 1, 2].map(() => new Float64Array(TERMS))
    for (let i = 0; i < n; i++) {
      if (!weight[i]) continue
      const q = pick[i]
      basis(((q % p.w) + 0.5) / p.w - 0.5, (Math.floor(q / p.w) + 0.5) / p.h - 0.5, B)
      for (let a = 0; a < TERMS; a++) {
        for (let b = 0; b < TERMS; b++) A[a * TERMS + b] += weight[i] * B[a] * B[b]
        for (let k = 0; k < 3; k++) R[k][a] += weight[i] * B[a] * p.lab[q * 3 + k]
      }
    }
    for (let a = 0; a < TERMS; a++) A[a * TERMS + a] += 1e-6 * n
    for (let k = 0; k < 3; k++) c[k] = solve(A, R[k])
    // Lo que se aparta mucho no es fondo: deja de contar
    const off = new Float64Array(n)
    for (let i = 0; i < n; i++) {
      const q = pick[i]
      basis(((q % p.w) + 0.5) / p.w - 0.5, (Math.floor(q / p.w) + 0.5) / p.h - 0.5, B)
      let s = 0
      for (let k = 0; k < 3; k++) s += (p.lab[q * 3 + k] - dot(c[k], B)) ** 2
      off[i] = Math.sqrt(s)
    }
    const mid = Float64Array.from(off).sort()[n >> 1], cut = Math.max(1.5, 4 * mid)
    let sum = 0
    spread.fill(0)
    for (let i = 0; i < n; i++) {
      const t = off[i] / cut
      weight[i] = t < 1 ? (1 - t * t) ** 2 : 0
      if (!weight[i]) continue
      const q = pick[i]
      basis(((q % p.w) + 0.5) / p.w - 0.5, (Math.floor(q / p.w) + 0.5) / p.h - 0.5, B)
      sum += weight[i]
      for (let k = 0; k < 3; k++) spread[k] += weight[i] * (p.lab[q * 3 + k] - dot(c[k], B)) ** 2
    }
    for (let k = 0; k < 3; k++) spread[k] /= Math.max(1, sum)
  }
  return { c, var: [spread[0] + 0.5, spread[1] + 0.12, spread[2] + 0.12] }
}
const dot = (c: Float64Array, B: Float64Array): number => c[0] * B[0] + c[1] * B[1] + c[2] * B[2] + c[3] * B[3] + c[4] * B[4] + c[5] * B[5]
/** Resuelve A·x = b (simétrica, pequeña) por eliminación con pivote. */
export function solve(A: Float64Array, b: Float64Array): Float64Array {
  const n = b.length, M = new Float64Array(A), x = new Float64Array(b)
  for (let c = 0; c < n; c++) {
    let p = c
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r * n + c]) > Math.abs(M[p * n + c])) p = r
    if (Math.abs(M[p * n + c]) < 1e-14) continue
    if (p !== c) {
      for (let k = 0; k < n; k++) [M[c * n + k], M[p * n + k]] = [M[p * n + k], M[c * n + k]]
      ;[x[c], x[p]] = [x[p], x[c]]
    }
    for (let r = 0; r < n; r++) {
      if (r === c) continue
      const f = M[r * n + c] / M[c * n + c]
      if (!f) continue
      for (let k = c; k < n; k++) M[r * n + k] -= f * M[c * n + k]
      x[r] -= f * x[c]
    }
  }
  return x.map((v, i) => (Math.abs(M[i * n + i]) < 1e-14 ? 0 : v / M[i * n + i]))
}

/**
 * El fondo que habría detrás de cada píxel, según el que se ve cerca: su color medio en cuadros de 8 píxeles y, donde no se ve
 * nada de fondo, el de cuadros cada vez mayores. Sigue halos y focos que un solo degradado no puede. Tres valores por píxel.
 */
function backdrop(p: Picture, back: ArrayLike<number>): Float32Array {
  const { w, h, lab } = p
  type Level = { w: number; h: number; v: Float64Array; /** Cuántos píxeles de fondo hay en cada cuadro. */ n: Float64Array }
  const W = Math.ceil(w / 8), H = Math.ceil(h / 8), base: Level = { w: W, h: H, v: new Float64Array(W * H * 3), n: new Float64Array(W * H) }, all = [base]
  for (let i = 0; i < w * h; i++) if (back[i]) {
    const k = (Math.floor(i / w) >> 3) * W + ((i % w) >> 3)
    base.n[k]++
    for (let c = 0; c < 3; c++) base.v[k * 3 + c] += lab[i * 3 + c]
  }
  while (all[all.length - 1].w * all[all.length - 1].h > 1) {
    const a = all[all.length - 1], b: Level = { w: Math.ceil(a.w / 2), h: Math.ceil(a.h / 2), v: new Float64Array(Math.ceil(a.w / 2) * Math.ceil(a.h / 2) * 3), n: new Float64Array(Math.ceil(a.w / 2) * Math.ceil(a.h / 2)) }
    for (let i = 0; i < a.n.length; i++) {
      const k = (Math.floor(i / a.w) >> 1) * b.w + ((i % a.w) >> 1)
      b.n[k] += a.n[i]
      for (let c = 0; c < 3; c++) b.v[k * 3 + c] += a.v[i * 3 + c]
    }
    all.push(b)
  }
  /** El valor de un nivel en un punto suyo, mezclando los cuatro cuadros que lo rodean. */
  const between = (l: Level, x: number, y: number, c: number): number => {
    const X = Math.min(l.w - 1, Math.max(0, x)), Y = Math.min(l.h - 1, Math.max(0, y)), x0 = Math.floor(X), y0 = Math.floor(Y), x1 = Math.min(l.w - 1, x0 + 1), y1 = Math.min(l.h - 1, y0 + 1), fx = X - x0, fy = Y - y0
    return (l.v[(y0 * l.w + x0) * 3 + c] * (1 - fx) + l.v[(y0 * l.w + x1) * 3 + c] * fx) * (1 - fy) + (l.v[(y1 * l.w + x0) * 3 + c] * (1 - fx) + l.v[(y1 * l.w + x1) * 3 + c] * fx) * fy
  }
  const top = all[all.length - 1]
  for (let c = 0; c < 3; c++) top.v[c] /= Math.max(1, top.n[0])
  for (let q = all.length - 2; q >= 0; q--) {
    const l = all[q], up = all[q + 1], few = 16
    for (let i = 0; i < l.n.length; i++) for (let c = 0; c < 3; c++) l.v[i * 3 + c] = (l.v[i * 3 + c] + few * between(up, ((i % l.w) + 0.5) / 2 - 0.5, (Math.floor(i / l.w) + 0.5) / 2 - 0.5, c)) / (l.n[i] + few)
  }
  const out = new Float32Array(w * h * 3)
  for (let i = 0; i < w * h; i++) for (let c = 0; c < 3; c++) out[i * 3 + c] = between(base, ((i % w) + 0.5) / 8 - 0.5, (Math.floor(i / w) + 0.5) / 8 - 0.5, c)
  return out
}
/** El fondo que habría en cada píxel y cuánto se apartan de él, de normal, los que son fondo. */
type Wall = { near: Float32Array; off: [number, number, number] }
/** Lo mismo a otro tamaño. */
function resizedWall(a: Wall, w: number, h: number, W: number, H: number): Wall {
  const near = new Float32Array(W * H * 3)
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const X = Math.min(w - 1, Math.max(0, ((x + 0.5) * w) / W - 0.5)), Y = Math.min(h - 1, Math.max(0, ((y + 0.5) * h) / H - 0.5)), x0 = Math.floor(X), y0 = Math.floor(Y), x1 = Math.min(w - 1, x0 + 1), y1 = Math.min(h - 1, y0 + 1), fx = X - x0, fy = Y - y0
    for (let c = 0; c < 3; c++) near[(y * W + x) * 3 + c] = (a.near[(y0 * w + x0) * 3 + c] * (1 - fx) + a.near[(y0 * w + x1) * 3 + c] * fx) * (1 - fy) + (a.near[(y1 * w + x0) * 3 + c] * (1 - fx) + a.near[(y1 * w + x1) * 3 + c] * fx) * fy
  }
  return { near, off: a.off }
}
/** Cuánto se apartan de ese fondo los píxeles que son fondo, sin contar los que claramente son otra cosa. */
function spread(p: Picture, near: Float32Array, pick: ArrayLike<number>): [number, number, number] {
  const off = (i: number, c: number): number => (p.lab[i * 3 + c] - near[i * 3 + c]) ** 2, all = Float64Array.from(pick, (i) => off(i, 0) + off(i, 1) + off(i, 2)), cut = Math.max(1, 9 * Float64Array.from(all).sort()[all.length >> 1]), out: [number, number, number] = [0, 0, 0]
  let n = 0
  for (let q = 0; q < all.length; q++) if (all[q] < cut) {
    n++
    for (let c = 0; c < 3; c++) out[c] += off(pick[q], c)
  }
  return [out[0] / Math.max(1, n) + 0.5, out[1] / Math.max(1, n) + 0.12, out[2] / Math.max(1, n) + 0.12]
}
/** Cuánto cambia el color, por píxel. */
function steepness(p: Picture): Float32Array {
  const { w, h } = p, soft = [0, 1, 2].map((c) => blur(p.lab, w, h, 1, 3, c)), out = new Float32Array(w * h)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x, a = x > 0 ? i - 1 : i, b = x < w - 1 ? i + 1 : i, c = y > 0 ? i - w : i, d = y < h - 1 ? i + w : i
    const s = (k: number, l: number): number => (soft[0][k] - soft[0][l]) ** 2 + 2 * ((soft[1][k] - soft[1][l]) ** 2 + (soft[2][k] - soft[2][l]) ** 2)
    out[i] = Math.sqrt(s(a, b) + s(c, d)) / 2
  }
  return out
}
/**
 * Hasta dónde se llega desde el borde de la foto sin cruzar un canto, rodando una bola: por una rendija más estrecha que ella no
 * se cuela. Un fondo con un foco cambia mucho de luz, pero poco a poco.
 */
function rolled(p: Picture): { /** Por dónde ha pasado el centro de la bola. */ seen: Uint8Array; R: number; /** Cuánto cambia el color, por píxel, y cuánto cambia el del fondo. */ steep: Float32Array; calm: number } {
  const { w, h } = p, n = w * h, R = 3, wall = new Uint8Array(n), steep = steepness(p)
  const ring: number[] = []
  for (let x = 0; x < w; x++) ring.push(steep[2 * w + x], steep[(h - 3) * w + x])
  for (let y = 0; y < h; y++) ring.push(steep[y * w + 2], steep[y * w + w - 3])
  // Un canto destaca de lo que tiene alrededor; una rampa de luz cambia igual de deprisa por todas partes
  const calm = ring.sort((a, b) => a - b)[ring.length >> 1], limit = Math.min(1.2, Math.max(0.45, 3 * calm)), usual = blur(steep, w, h, 6)
  for (let i = 0; i < n; i++) wall[i] = steep[i] > 1.2 || (steep[i] > limit && steep[i] > 1.8 * usual[i]) ? 1 : 0
  const far = distanceTo(wall, w, h), seen = new Uint8Array(n), stack: number[] = [], push = (i: number): void => {
    if (!seen[i] && far[i] > R) (seen[i] = 1), stack.push(i)
  }
  for (let x = 0; x < w; x++) push(x), push((h - 1) * w + x)
  for (let y = 0; y < h; y++) push(y * w), push(y * w + w - 1)
  while (stack.length) {
    const i = stack.pop()!, x = i % w
    if (x > 0) push(i - 1)
    if (x < w - 1) push(i + 1)
    if (i >= w) push(i - w)
    if (i < n - w) push(i + w)
  }
  return { seen, R, steep, calm }
}

/** Hasta dónde puede llegar una sombra: la raíz cúbica de la luz que queda. */
const SHADE = [0.95, 0.9, 0.85, 0.8, 0.75, 0.7, 0.65, 0.6, 0.55, 0.5, 0.45]
const logSum = (a: number, b: number): number => (a > b ? a + Math.log1p(Math.exp(b - a)) : b + Math.log1p(Math.exp(a - b)))
/** Densidad de «puede ser cualquier color»: que nada sea imposible. */
const ANY = Math.log(1 / 3.6e5)
/** Cuánto cuesta separar dos vecinos iguales, frente a lo que pesan los colores. */
const JOIN = 12

/** Lo que cuesta separar cada píxel de sus vecinos: poco donde hay un canto. */
function links(p: Picture): Float32Array {
  const { w, h, lab } = p, out = new Float32Array(w * h * 8), diff = new Float32Array(w * h * 8)
  let sum = 0, n = 0
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) for (let d = 0; d < 8; d++) {
    const X = x + DX[d], Y = y + DY[d], i = y * w + x
    if (X < 0 || Y < 0 || X >= w || Y >= h) continue
    const a = i * 3, b = (Y * w + X) * 3, s = (lab[a] - lab[b]) ** 2 + 2 * ((lab[a + 1] - lab[b + 1]) ** 2 + (lab[a + 2] - lab[b + 2]) ** 2)
    diff[i * 8 + d] = s
    sum += s
    n++
  }
  const beta = 1 / Math.max(0.5, (2 * sum) / Math.max(1, n))
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) for (let d = 0; d < 8; d++) {
    const X = x + DX[d], Y = y + DY[d], k = (y * w + x) * 8 + d
    if (X >= 0 && Y >= 0 && X < w && Y < h) out[k] = (JOIN * Math.exp(-beta * diff[k])) / (d < 4 ? 1 : Math.SQRT2)
  }
  return out
}

/** El color que tendría el fondo en un punto y cuánto se aparta de él un píxel: qué fracción de su luz le queda, y lo que esa sombra no explica. */
function against(p: Picture, S: Slope, B: Float64Array, i: number, out: { t: number; off: number; m: Float64Array }, least = 0.2): void {
  const { w, h, lab } = p, m = out.m
  basis(((i % w) + 0.5) / w - 0.5, (Math.floor(i / w) + 0.5) / h - 0.5, B)
  m[0] = dot(S.c[0], B)
  m[1] = dot(S.c[1], B)
  m[2] = dot(S.c[2], B)
  const L = lab[i * 3], a = lab[i * 3 + 1], b = lab[i * 3 + 2], t = Math.min(1, Math.max(least, (L * m[0] + a * m[1] + b * m[2]) / Math.max(1e-6, m[0] ** 2 + m[1] ** 2 + m[2] ** 2)))
  out.t = t
  out.off = Math.sqrt((L - t * m[0]) ** 2 + 4 * ((a - t * m[1]) ** 2 + (b - t * m[2]) ** 2))
}

/** Lo que separa un color de otro que pudiera ser él mismo con más luz: hasta qué fracción, `least`. */
function shaded(lab: Float32Array, i: number, of: Float32Array, j: number, least: number): number {
  const m = of[j], n = of[j + 1], o = of[j + 2], t = Math.min(1, Math.max(least, (lab[i] * m + lab[i + 1] * n + lab[i + 2] * o) / Math.max(1e-6, m * m + n * n + o * o)))
  return Math.sqrt((lab[i] - t * m) ** 2 + 4 * ((lab[i + 1] - t * n) ** 2 + (lab[i + 2] - t * o) ** 2))
}

/** Dónde puede haber sombra: en el suelo, o sea, de media altura del sujeto para abajo. `rows`: por dónde empieza y acaba el sujeto. */
const ground = (y: number, rows: [number, number]): number => {
  const k = Math.min(1, Math.max(0, ((y - rows[0]) / Math.max(1, rows[1] - rows[0]) - 0.35) / 0.35))
  return k * k * (3 - 2 * k)
}

/** Parte la foto. `fixed`: 1 = sujeto seguro, 2 = fondo seguro, 0 = por decidir. `start`: por dónde se empieza. `lean`: hacia dónde tirar donde los colores no lo dicen. */
function learnAndCut(p: Picture, fixed: Uint8Array, start: Uint8Array, turns: number, rows: [number, number], wall: Wall | null, lean: Float32Array | null = null): Uint8Array {
  const { w, h, lab } = p, n = w * h, B = new Float64Array(TERMS), cost = links(p), part = new Float64Array(SHADE.length + 4)
  let mask: Uint8Array = start
  for (let turn = 0; turn < turns; turn++) {
    const inside: number[] = [], outside: number[] = [], step = Math.max(1, Math.floor(n / 24_000))
    for (let i = (turn * 7) % step; i < n; i += step) (mask[i] ? inside : outside).push(i)
    if (inside.length < 12 || outside.length < 12) break
    const F = mixture(lab, inside, 5), G = mixture(lab, outside, 5), S = slope(p, outside), v = S.var, k = -0.5 * Math.log(v[0] * v[1] * v[2]) - LOG2PI3
    const near = wall?.near, u = wall?.off ?? [1, 1, 1], uk = -0.5 * Math.log(u[0] * u[1] * u[2]) - LOG2PI3
    // De qué está hecho el fondo: lo que se ve de él alrededor, su degradado, sus sombras y, si tiene dibujo, sus colores. Cuánto de cada cosa se aprende
    // también: con un fondo liso, un blanco que no es exactamente el del fondo ya no es fondo
    const parts = (i: number): void => {
      const L = lab[i * 3], a = lab[i * 3 + 1], b = lab[i * 3 + 2]
      basis(((i % w) + 0.5) / w - 0.5, (Math.floor(i / w) + 0.5) / h - 0.5, B)
      const mL = dot(S.c[0], B), ma = dot(S.c[1], B), mb = dot(S.c[2], B)
      part[0] = k - 0.5 * ((L - mL) ** 2 / v[0] + (a - ma) ** 2 / v[1] + (b - mb) ** 2 / v[2])
      const wide = v[0] + (0.03 * mL) ** 2, c = -0.5 * Math.log(wide * v[1] * v[2]) - LOG2PI3 + Math.log(Math.max(1e-3, ground(Math.floor(i / w), rows)))
      for (let q = 0; q < SHADE.length; q++) {
        const t = SHADE[q]
        part[1 + q] = c - 0.5 * ((L - t * mL) ** 2 / wide + (a - t * ma) ** 2 / v[1] + (b - t * mb) ** 2 / v[2])
      }
      let s = -Infinity
      for (const g of G) s = logSum(s, logAt(g, L, a, b))
      part[SHADE.length + 1] = s
      part[SHADE.length + 2] = ANY
      part[SHADE.length + 3] = near ? uk - 0.5 * ((L - near[i * 3]) ** 2 / u[0] + (a - near[i * 3 + 1]) ** 2 / u[1] + (b - near[i * 3 + 2]) ** 2 / u[2]) : -1e9
    }
    const logs = new Float64Array(part.length).fill(Math.log(1 / part.length)), some = outside.filter((_, i) => i % 4 === 0)
    for (let round = 0; round < 6; round++) {
      const sum = new Float64Array(part.length)
      for (const i of some) {
        parts(i)
        let all = -Infinity
        for (let q = 0; q < part.length; q++) all = logSum(all, (part[q] += logs[q]))
        for (let q = 0; q < part.length; q++) sum[q] += Math.exp(part[q] - all)
      }
      // Una sombra que no se ha visto aún puede estar mal puesta en el lado del sujeto: ninguna baja de un poco
      for (let q = 0; q < part.length; q++) logs[q] = Math.log(Math.max(q <= SHADE.length ? 0.004 : 0.002, sum[q] / some.length))
    }
    const side = new Float32Array(n)
    for (let i = 0; i < n; i++) {
      if (fixed[i]) {
        side[i] = fixed[i] === 1 ? 1e4 : -1e4
        continue
      }
      let front = ANY + Math.log(0.05), back = -Infinity
      for (const g of F) front = logSum(front, logAt(g, lab[i * 3], lab[i * 3 + 1], lab[i * 3 + 2]))
      parts(i)
      for (let q = 0; q < part.length; q++) back = logSum(back, part[q] + logs[q])
      side[i] = Math.max(-30, Math.min(30, front - back)) + (lean ? lean[i] : 0)
    }
    mask = cheapestCut(w, h, side, cost.slice())
  }
  return mask
}

/**
 * La sombra dura que el sujeto echa en el suelo, si se ha quedado con él: es el mismo fondo con menos luz, sin dibujo propio, y
 * está abajo y hacia un lado. Marca en `fixed` como fondo lo que encuentra. Devuelve si había algo.
 */
function castShadow(p: Picture, mask: Uint8Array, fixed: Uint8Array): boolean {
  const { w, h, lab } = p, n = w * h, back: number[] = [], step = Math.max(1, Math.floor(n / 24_000))
  for (let i = 0; i < n; i += step) if (!mask[i]) back.push(i)
  if (back.length < 60) return false
  const S = slope(p, back), B = new Float64Array(TERMS), at = { t: 1, off: 0, m: new Float64Array(3) }, noise = Math.sqrt(S.var[1] + S.var[2]) * 2
  const dim = new Uint8Array(n), light = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    if (fixed[i] === 1) continue
    against(p, S, B, i, at)
    light[i] = at.t
    if (at.t > 0.93 || at.t < 0.25 || at.off > 1.5 + noise) continue
    // Sin dibujo propio: casi igual que sus vecinos
    const x = i % w, y = Math.floor(i / w), a = i - (x > 0 ? 1 : 0), b = i + (x < w - 1 ? 1 : 0), c = i - (y > 0 ? w : 0), d = i + (y < h - 1 ? w : 0)
    if (Math.hypot(lab[a * 3] - lab[b * 3], lab[c * 3] - lab[d * 3]) < 4 + noise) dim[i] = 1
  }
  const { of, size } = pieces(dim, w, h), total = mask.reduce((a: number, v) => a + v, 0), taken = size.map(() => 0)
  for (let i = 0; i < n; i++) if (dim[i] && mask[i]) taken[of[i]]++
  let found = false
  size.forEach((count, id) => {
    if (taken[id] < total * 0.02) return
    // La sombra entera, también lo que ya estaba en el fondo
    let x0 = w, x1 = 0, y1 = 0, sy = 0, st = 0, stt = 0, edge = 0
    // Lo que queda al quitarla, sin el borde difuso que la rodea
    const rest = new Uint8Array(n)
    for (let i = 0; i < n; i++) {
      const x = i % w, y = Math.floor(i / w)
      if (of[i] !== id) {
        rest[i] = mask[i] && !dim[i] && x > 0 && y > 0 && x < w - 1 && y < h - 1 && [i - 1, i + 1, i - w, i + w].every((q) => mask[q] && of[q] !== id) ? 1 : 0
        continue
      }
      x0 = Math.min(x0, x), x1 = Math.max(x1, x), y1 = Math.max(y1, y)
      sy += y
      st += light[i]
      stt += light[i] ** 2
      if (x === 0 || x === w - 1 || y === h - 1) edge++
    }
    const left = pieces(rest, w, h), most = left.size.reduce((a, v) => a + (v > total * 0.02 ? v : 0), 0)
    let X0 = w, X1 = 0, Y0 = h, Y1 = 0
    for (let i = 0; i < n; i++) if (rest[i] && left.size[left.of[i]] > total * 0.02) {
      const x = i % w, y = Math.floor(i / w)
      X0 = Math.min(X0, x), X1 = Math.max(X1, x), Y0 = Math.min(Y0, y), Y1 = Math.max(Y1, y)
    }
    // Pareja: en un fondo casi negro la fracción baila mucho aunque el tono apenas cambie
    const mean = st / count, uneven = Math.sqrt(Math.max(0, stt / count - mean * mean)), even = uneven < 0.08 || uneven * S.c[0][0] < 2.5
    if (!even || most < total * 0.2) return
    // Abajo, y más ancha que el sujeto por algún lado (o se sale de la foto): el suelo, no una cara lisa del modelo
    const low = sy / count > Y0 + (Y1 - Y0) * 0.5, out = Math.max(X0 - x0, x1 - X1, y1 - Y1) > (X1 - X0) * 0.06 || edge > 0
    if (!low || !out) return
    found = true
    for (let i = 0; i < n; i++) if (of[i] === id) fixed[i] = 2
  })
  return found
}

/** Una zona lisa a la que no se llega desde el borde sin cruzar un canto. */
type Zone = { /** Sus píxeles, sin el canto que la rodea. */ list: number[]; /** Qué es: fondo que se ve a través, sujeto, o no se sabe. */ is: "back" | "subject" | null; middle: number; /** Es fondo solo si está en sombra: con esa luz también podría ser del sujeto. */ faint: boolean }
/**
 * Las zonas cerradas. Si junto al marco que la rodea su color es el mismo que hay al otro lado del marco, es fondo que se ve a
 * través (el respaldo de una silla, el hueco de un asa). Si no, es sujeto, aunque se parezca al fondo; salvo que pueda ser una
 * sombra, que también es una zona cerrada con el tono del fondo.
 */
function zones(p: Picture, wall: Wall, sure: Uint8Array, R: number, steep: Float32Array, rows: [number, number], scale = 1): Zone[] {
  const { w, h, lab } = p, n = w * h, next = new Int32Array(n), far = distanceTo(sure, w, h, next), hard = distanceTo(steep.map((s) => (s > 0.8 ? 1 : 0)) as unknown as Uint8Array, w, h), noise = Math.sqrt(wall.off[0] + wall.off[1] + wall.off[2])
  const calm = pieces(hard.map((d, i) => (d > 1.5 && far[i] > R ? 1 : 0)) as unknown as Uint8Array, w, h), all: Zone[] = calm.size.map(() => ({ list: [], is: null, middle: 0, faint: false }))
  for (let i = 0; i < n; i++) if (calm.of[i] >= 0) all[calm.of[i]].list.push(i)
  // Lo que seguro que no es ni fondo ni sombra: hasta dónde llega el sujeto
  let x0 = w, x1 = 0, y0 = h, y1 = 0
  for (let i = 0; i < n; i++) if (far[i] > R + 1 && shaded(lab, i * 3, wall.near, i * 3, 0.35) > 6) (x0 = Math.min(x0, i % w)), (x1 = Math.max(x1, i % w)), (y0 = Math.min(y0, Math.floor(i / w))), (y1 = Math.max(y1, Math.floor(i / w)))
  for (const z of all) {
    let near = 0, same = 0, lit = 0, X0 = w, X1 = 0, Y0 = h, Y1 = 0, cx = 0, cy = 0
    for (const i of z.list) {
      const x = i % w, y = Math.floor(i / w)
      ;(X0 = Math.min(X0, x)), (X1 = Math.max(X1, x)), (Y0 = Math.min(Y0, y)), (Y1 = Math.max(Y1, y)), (cx += x), (cy += y)
      if (hard[i] > 4 * scale) continue
      // Al otro lado del marco, y con un marco de por medio que sea otra cosa
      const j = next[i], x2 = j % w, y2 = Math.floor(j / w), d = far[i]
      let rim = 0
      for (let s = 1; s < d; s++) {
        const q = Math.round(y + ((y2 - y) * s) / d) * w + Math.round(x + ((x2 - x) * s) / d)
        rim = Math.max(rim, Math.hypot(lab[q * 3] - lab[j * 3], 2 * (lab[q * 3 + 1] - lab[j * 3 + 1]), 2 * (lab[q * 3 + 2] - lab[j * 3 + 2])))
      }
      near++
      const most = 1.2 + 1.5 * noise + (0.04 * d) / scale
      // Con un marco casi de su color (una silla blanca en una pared blanca), solo si el tono es el mismo de verdad
      if (rim > 8 ? shaded(lab, i * 3, lab, j * 3, ground(y, rows) > 0.5 ? 0.85 : 0.97) < most : rim > 3 + 2 * noise && lab[j * 3] > 50 && shaded(lab, i * 3, lab, j * 3, 0.99) < 0.3 + 0.5 * noise + (0.02 * d) / scale) same++
      if (shaded(lab, i * 3, lab, j * 3, 0.97) < most) lit++
    }
    const m = Math.round(cy / z.list.length) * w + Math.round(cx / z.list.length), mid = (f: (i: number) => number): number => Float64Array.from(z.list, f).sort()[z.list.length >> 1]
    z.middle = calm.of[m] === calm.of[z.list[0]] ? m : z.list.reduce((a, i) => (hard[i] > hard[a] ? i : a), z.list[0])
    if (z.list.length < Math.max(10 * scale, n * 2e-4)) continue
    if (same >= near * 0.5) (z.is = "back"), (z.faint = lit < near * 0.5)
    else {
      const off = mid((i) => shaded(lab, i * 3, wall.near, i * 3, 0.35)), light = mid((i) => lab[i * 3] / Math.max(1, wall.near[i * 3])), shade = off < 3 + noise && light < 0.95 && ground((Y0 + Y1) / 2, rows) > 0
      // Una sombra se echa en el suelo: es baja, o asoma por un lado
      const body = X0 >= x0 - 2 && X1 <= x1 + 2 && Y1 <= y1 + 2 && Y1 - Y0 > (y1 - y0) * 0.35
      z.is = body || (!shade && same < near * 0.15) ? "subject" : null
    }
  }
  return all
}

/** Hasta dónde vale un punto señalado: toda su zona, hasta el canto que la cierra. `far`: a cuánto está cada píxel de lo que seguro que es fondo. */
function grown(p: Picture, wall: Wall, steep: Float32Array, far: ArrayLike<number>, R: number, c: number, as: 1 | 2): number[] {
  const { w, h, lab } = p, { near, off } = wall, n = w * h, seen = new Uint8Array(n), out = [c], own = [c]
  // Lo que es fondo tiene el color del sitio señalado o, si es una sombra, su misma luz: así no se cuela en la cara oscura del objeto que la echa
  const dim = lab[c * 3] / Math.max(1, near[c * 3]), loose = Math.sqrt(off[0] + off[1] + off[2])
  const alike = (q: number): boolean => (Math.abs(lab[q * 3] / Math.max(1, near[q * 3]) - dim) < 0.18 && shaded(lab, q * 3, near, q * 3, 0.1) < 2 + loose) || Math.hypot(lab[q * 3] - lab[c * 3], 2 * (lab[q * 3 + 1] - lab[c * 3 + 1]), 2 * (lab[q * 3 + 2] - lab[c * 3 + 2])) < 2 + loose
  seen[c] = 1
  if (far[c] > R) {
    while (own.length) {
      const i = own.pop()!, x = i % w
      for (const q of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w]) {
        if (q < 0 || q >= n || seen[q] || far[q] <= R || steep[q] >= (as === 2 ? 1.5 : 3) || (as === 2 && !alike(q))) continue
        seen[q] = 1
        out.push(q)
        own.push(q)
      }
    }
    return out
  }
  // Del mismo color que el fondo y sin un canto que lo separe: lo que quepa hasta el canto más cercano
  const r = Math.min(distanceTo(steep.map((s) => (s > 0.8 ? 1 : 0)) as unknown as Uint8Array, w, h)[c], Math.max(w, h) / 8) - 1, x0 = c % w, y0 = Math.floor(c / w)
  for (let y = Math.max(0, Math.ceil(y0 - r)); y <= Math.min(h - 1, y0 + r); y++) for (let x = Math.max(0, Math.ceil(x0 - r)); x <= Math.min(w - 1, x0 + r); x++) if ((x - x0) ** 2 + (y - y0) ** 2 <= r * r && !seen[y * w + x]) out.push(y * w + x)
  return out
}

/** Los trozos de una máscara (de lado a lado, sin contar las diagonales): número de trozo por píxel y tamaño de cada uno. */
export function pieces(mask: Uint8Array, w: number, h: number, value = 1): { of: Int32Array; size: number[] } {
  const of = new Int32Array(w * h).fill(-1), size: number[] = [], stack = new Int32Array(w * h)
  for (let s = 0; s < of.length; s++) {
    if (of[s] >= 0 || mask[s] !== value) continue
    const id = size.length
    let sp = 0, count = 0
    stack[sp++] = s
    of[s] = id
    while (sp) {
      const i = stack[--sp], x = i % w
      count++
      for (const q of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w]) if (q >= 0 && q < of.length && of[q] < 0 && mask[q] === value) {
        of[q] = id
        stack[sp++] = q
      }
    }
    size.push(count)
  }
  return { of, size }
}

/** Quita las motas: lo suelto que es muy pequeño al lado del trozo mayor, y los agujeros de unos pocos píxeles. */
function tidy(mask: Uint8Array, w: number, h: number, keep: number[]): void {
  const on = pieces(mask, w, h), most = Math.max(0, ...on.size), kept = new Set(keep.map((i) => on.of[i]))
  for (let i = 0; i < mask.length; i++) if (mask[i] && on.size[on.of[i]] < most * 0.03 && !kept.has(on.of[i])) mask[i] = 0
  const off = pieces(mask, w, h, 0)
  for (let i = 0; i < mask.length; i++) if (!mask[i] && off.size[off.of[i]] < Math.max(6, most * 4e-4)) mask[i] = 1
}

/** Un hueco rodeado de sujeto (el de un asa) solo es fondo si sigue siendo el mismo fondo, a la luz o en sombra. Una esfera de
 *  reloj del color de la pared, no: tiene su propia luz y sus propias marcas. */
function holes(p: Picture, mask: Uint8Array, keep: Set<number>, wall: Wall | null): void {
  const { w, h, lab } = p, off = pieces(mask, w, h, 0), open = new Set<number>()
  for (let x = 0; x < w; x++) for (const i of [x, (h - 1) * w + x]) if (off.of[i] >= 0) open.add(off.of[i])
  for (let y = 0; y < h; y++) for (const i of [y * w, y * w + w - 1]) if (off.of[i] >= 0) open.add(off.of[i])
  if (open.size === off.size.length) return
  const back: number[] = [], own: number[][] = off.size.map(() => []), step = Math.max(1, Math.floor((w * h) / 24_000))
  for (let i = 0; i < w * h; i++) {
    const k = off.of[i]
    if (k < 0) continue
    if (!open.has(k)) own[k].push(i)
    else if (i % step === 0) back.push(i)
  }
  if (back.length < 60) return
  const S = slope(p, back), B = new Float64Array(TERMS), noise = Math.sqrt(S.var[0] + S.var[1] + S.var[2]), at = { t: 1, off: 0, m: new Float64Array(3) }
  // Y el que se ve al otro lado de lo que lo rodea
  const rough = wall ? Math.sqrt(wall.off[0] + wall.off[1] + wall.off[2]) : 0
  own.forEach((list) => {
    if (!list.length || list.some((i) => keep.has(i))) return
    const mid = (f: (i: number) => number): number => Float64Array.from(list, f).sort()[list.length >> 1]
    if (mid((i) => (against(p, S, B, i, at, 0.55), at.off)) <= 2 + 2 * noise || (wall && mid((i) => shaded(lab, i * 3, wall.near, i * 3, 0.55)) <= 2 + 2 * rough)) return
    for (const i of list) mask[i] = 1
  })
}

/** El fondo que se sabía y el que se ha visto por los huecos. */
function seenThrough(sure: Uint8Array, list: number[]): Uint8Array {
  const out = sure.slice()
  for (const i of list) out[i] = 1
  return out
}

/** Separa el sujeto de una foto. */
export function cutOut(p: Picture, hint: SubjectHint = {}): Subject {
  const { w, h } = p, n = w * h
  if (hint.all) return { mask: new Uint8Array(n).fill(1), cover: new Float32Array(n).fill(1), sure: 1, whole: true, doubts: [] }
  const spot = (q: Picture, [x, y]: readonly [number, number]): number => Math.min(q.h - 1, Math.max(0, Math.floor(y * q.h))) * q.w + Math.min(q.w - 1, Math.max(0, Math.floor(x * q.w)))
  if (p.alpha) {
    const mask = Uint8Array.from(p.alpha, (a) => (a >= 0.5 ? 1 : 0))
    tidy(mask, w, h, (hint.inside ?? []).map((s) => spot(p, s)))
    return { mask, cover: p.alpha.map((a, i) => (mask[i] ? Math.max(0.5, a) : Math.min(0.499, a))), sure: 1, whole: false, doubts: [] }
  }
  // Lo gordo, en pequeño: aprende los colores y decide. Los cantos, después, al tamaño de trabajo
  let small = p
  while (Math.max(small.w, small.h) > 300) small = halve(small)
  const W = small.w, H = small.h, N = W * H, fixed = new Uint8Array(N), start = new Uint8Array(N), band = Math.max(2, Math.round(Math.min(W, H) * 0.03))
  const box = hint.box ?? [0, 0, 1, 1], ring: number[] = []
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x, out = (x + 0.5) / W < box[0] || (x + 0.5) / W > box[2] || (y + 0.5) / H < box[1] || (y + 0.5) / H > box[3]
    if (hint.box ? out : x < band || y < band || x >= W - band || y >= H - band) ring.push(i)
    if (hint.box && out) fixed[i] = 2
  }
  if (ring.length < 24) for (let x = 0; x < W; x++) ring.push(x, (H - 1) * W + x)
  // Se empieza por lo que no se parece al fondo; si el fondo no es liso, por lo que queda en medio
  const S = slope(small, ring), B = new Float64Array(TERMS), at = { t: 1, off: 0, m: new Float64Array(3) }
  /** ¿No es el fondo? `shade`: hasta dónde se le puede quitar luz antes de decirlo. */
  const odd = (i: number, shade: number): boolean => {
    against(small, S, B, i, at, shade)
    const { t, m } = at
    return (small.lab[i * 3] - t * m[0]) ** 2 / S.var[0] + (small.lab[i * 3 + 1] - t * m[1]) ** 2 / S.var[1] + (small.lab[i * 3 + 2] - t * m[2]) ** 2 / S.var[2] > 20
  }
  // Si buena parte del borde no sigue un mismo degradado, el fondo tiene dibujo (una pared y un suelo, un jardín)
  const far = (i: number): number => {
    against(small, S, B, i, at, 1)
    return Math.hypot(small.lab[i * 3] - at.m[0], 2 * (small.lab[i * 3 + 1] - at.m[1]), 2 * (small.lab[i * 3 + 2] - at.m[2]))
  }
  let messy = S.var[0] > 60 || ring.filter((i) => far(i) > 5).length > ring.length * 0.3
  const spans: number[] = []
  for (let i = 0; i < N; i++) if (!fixed[i] && odd(i, 1)) spans.push(Math.floor(i / W))
  const rows = (k: number): [number, number] => (messy || spans.length < 12 ? [box[1] * H * k, box[3] * H * k] : [spans[Math.floor(spans.length * 0.02)] * k, spans[Math.floor(spans.length * 0.98)] * k])
  let count = 0
  for (let i = 0; i < N; i++) if (!fixed[i] && odd(i, ground(Math.floor(i / W), rows(1)) > 0.5 ? 0.6 : 1)) (start[i] = 1), count++
  const middle = (): void => {
    for (let i = 0; i < N; i++) {
      const u = ((i % W) + 0.5) / W, v = (Math.floor(i / W) + 0.5) / H, cx = (box[0] + box[2]) / 2, cy = (box[1] + box[3]) / 2, r = ((u - cx) / (box[2] - cx || 1)) ** 2 + ((v - cy) / (box[3] - cy || 1)) ** 2
      start[i] = r < (hint.box ? 1.4 : 0.42) && fixed[i] !== 2 ? 1 : 0
    }
  }
  if (messy || count < N * 0.004 || count > N * 0.9) middle()
  // Con el contorno dicho a ojo solo queda por decidir una franja a lo largo de él
  let lean: Float32Array | null = null
  if (hint.outline) {
    const inner = Uint8Array.from({ length: N }, (_, i) => {
      const x = ((i % W) + 0.5) / W, y = (Math.floor(i / W) + 0.5) / H, L = hint.outline!
      let odd = 0
      for (let k = 0, j = L.length - 1; k < L.length; j = k++) if (L[k][1] > y !== L[j][1] > y && x < ((L[j][0] - L[k][0]) * (y - L[k][1])) / (L[j][1] - L[k][1]) + L[k][0]) odd ^= 1
      return odd
    }), size = Math.sqrt(inner.reduce((a: number, v) => a + v, 0)), wide = Math.max(3, size * 0.06), out = distanceTo(inner, W, H), into = distanceTo(inner.map((v) => 1 - v), W, H)
    // Y donde no hay ningún canto cerca que lo diga mejor, vale lo dibujado
    const edge = distanceTo(steepness(small).map((s) => (s > 0.8 ? 1 : 0)) as unknown as Uint8Array, W, H)
    for (let i = 0; i < N; i++) (start[i] = inner[i]), (fixed[i] = out[i] > wide || (!inner[i] && edge[i] > wide) ? 2 : into[i] > wide * 1.3 || (inner[i] && edge[i] > wide) ? 1 : 0)
    lean = Float32Array.from(out, (d, i) => (4 * (into[i] - d)) / wide)
  }
  // Lo que se alcanza desde el borde sin cruzar un canto es fondo, por mucho que cambie de luz: de ahí se saca cómo es el fondo
  // en cada sitio. Si a una zona solo se llega por un paso estrecho, es que el contorno del sujeto tiene ahí un hueco
  let wall: Wall | null = null, unsure: Zone[] = []
  const through: number[] = [], opened = (list: number[]): void => {
    // Un hueco dentro del contorno: es fondo, y su marco queda por decidir
    for (const i of list) for (let y = Math.max(0, Math.floor(i / W) - 5); y <= Math.min(H - 1, Math.floor(i / W) + 5); y++) for (let x = Math.max(0, (i % W) - 5); x <= Math.min(W - 1, (i % W) + 5); x++) if (fixed[y * W + x] === 1) (fixed[y * W + x] = 0), (lean![y * W + x] = 0)
    for (const i of list) (fixed[i] = 2), (start[i] = 0)
    through.push(...list)
  }
  if (!messy || hint.outline) {
    const { seen, R: ball, steep } = rolled(small), R = hint.outline ? 0 : ball, around = (i: number): number[] => [i % W > 0 ? i - 1 : -1, i % W < W - 1 ? i + 1 : -1, i - W, i + W].filter((q) => q >= 0 && q < N)
    let sure: Uint8Array
    if (hint.outline) sure = fixed.map((v) => (v === 2 ? 1 : 0))
    else {
      const loose = pieces(seen.map((v, i) => (v && start[i] ? 1 : 0)), W, H), pass = loose.size.map(() => 0)
      for (let i = 0; i < N; i++) if (seen[i] && !start[i]) for (const q of around(i)) if (loose.of[q] >= 0) pass[loose.of[q]]++
      sure = seen.map((v, i) => (v && (loose.of[i] < 0 || pass[loose.of[i]] > 0.7 * Math.sqrt(loose.size[loose.of[i]])) ? 1 : 0))
    }
    const back: number[] = []
    for (let i = 0; i < N; i++) if (sure[i]) back.push(i)
    if (back.length > (hint.outline ? 60 : N * 0.1)) {
      const near = backdrop(small, sure), off = spread(small, near, back), far = distanceTo(sure, W, H)
      wall = { near, off }
      if (!hint.outline) {
        for (let i = 0; i < N; i++) {
          if (fixed[i]) continue
          start[i] = far[i] > R && [0, 1, 2].reduce((s, c) => s + (small.lab[i * 3 + c] - near[i * 3 + c]) ** 2 / off[c], 0) > 20 ? 1 : 0
        }
      }
      for (const z of zones(small, wall, sure, R, steep, hint.outline ? [H * 9, H * 10] : rows(1))) {
        if (hint.outline) {
          // El contorno ya dice qué es sujeto: solo faltan los huecos por los que se ve el fondo, si es un fondo liso y con su misma
          // luz (dentro de lo dicho, lo que parece fondo en sombra es más bien el objeto: plata, porcelana)
          if (z.is === "back" && off[0] + off[1] + off[2] < 9) opened(z.list)
          continue
        }
        if (!z.is) {
          unsure.push(z)
          continue
        }
        for (const i of z.list) if (!fixed[i]) (fixed[i] = z.is === "back" ? 2 : 1), (start[i] = z.is === "back" ? 0 : 1)
        if (z.is === "back") through.push(...z.list)
        if (z.faint) unsure.push(z)
      }
      for (const as of [2, 1] as const) for (const s of (as === 2 ? hint.outside : hint.inside) ?? []) {
        const list = grown(small, wall, steep, far, R, spot(small, s), as), own = new Set(list)
        if (as === 2 && hint.outline) opened(list)
        else {
          for (const i of list) (fixed[i] = as), (start[i] = as === 1 ? 1 : 0)
          if (as === 2) through.push(...list)
        }
        unsure = unsure.filter((z) => !own.has(z.middle))
      }
      // El fondo que se ve por los huecos también dice cómo es el fondo ahí
      if (through.length) wall.near = backdrop(small, seenThrough(sure, through))
    }
  }
  for (const s of hint.inside ?? []) for (const [dx, dy] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]]) {
    const i = spot(small, s) + dx + dy * W
    if (i >= 0 && i < N) (fixed[i] = 1), (start[i] = 1)
  }
  for (const s of hint.outside ?? []) for (const [dx, dy] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]]) {
    const i = spot(small, s) + dx + dy * W
    if (i >= 0 && i < N) (fixed[i] = 2), (start[i] = 0)
  }
  // El sujeto casi nunca llega al borde de la foto, y el fondo sí: con un fondo con dibujo, lo que lo toca es fondo
  const frame = (): void => {
    for (const i of ring) if (!fixed[i]) (fixed[i] = 2), (start[i] = 0)
  }
  if (messy && !hint.box && !hint.outline) frame()
  const inside = (hint.inside ?? []).map((s) => spot(small, s))
  const first = start.slice()
  let rough = learnAndCut(small, fixed, start, 5, rows(1), wall, lean)
  tidy(rough, W, H, inside)
  if (!messy && !hint.box && !hint.outline && ring.filter((i) => rough[i]).length > ring.length * 0.2) {
    messy = true
    middle()
    frame()
    wall = null
    unsure = []
    rough = learnAndCut(small, fixed, start, 5, rows(1), wall)
    tidy(rough, W, H, inside)
  }
  if (!messy && !hint.outline && castShadow(small, rough, fixed)) {
    rough = learnAndCut(small, fixed, rough.map((v, i) => (fixed[i] === 2 ? 0 : v)), 3, rows(1), wall)
    tidy(rough, W, H, inside)
  }
  const doubts = wall && !hint.outline ? doubtsOf(rough, first, unsure, W, H) : []
  let mask = rough
  if (small !== p) {
    // Al tamaño de trabajo solo se vuelve a decidir junto al borde de lo ya cortado
    const near = Math.ceil(w / W) + 1, known = new Uint8Array(n), before = new Uint8Array(n)
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const X = Math.min(W - 1, Math.floor((x * W) / w)), Y = Math.min(H - 1, Math.floor((y * H) / h)), v = rough[Y * W + X]
      before[y * w + x] = v
      let edge = false
      for (let dy = -near; dy <= near && !edge; dy++) for (let dx = -near; dx <= near; dx++) {
        const xx = X + dx, yy = Y + dy
        if (xx >= 0 && yy >= 0 && xx < W && yy < H && rough[yy * W + xx] !== v) {
          edge = true
          break
        }
      }
      if (!edge) known[y * w + x] = v ? 1 : 2
    }
    if (wall) {
      wall = resizedWall(wall, W, H, w, h)
      const scale = w / W, off = pieces(before, w, h, 0), open = new Set<number>(), steep = steepness(p), found: number[] = []
      for (let x = 0; x < w; x++) for (const i of [x, (h - 1) * w + x]) if (off.of[i] >= 0) open.add(off.of[i])
      for (let y = 0; y < h; y++) for (const i of [y * w, y * w + w - 1]) if (off.of[i] >= 0) open.add(off.of[i])
      const sure = Uint8Array.from(off.of, (k) => (open.has(k) ? 1 : 0)), far = distanceTo(sure, w, h), free = (list: number[]): void => {
        const r = Math.ceil(3 * scale)
        for (const i of list) for (let y = Math.max(0, Math.floor(i / w) - r); y <= Math.min(h - 1, Math.floor(i / w) + r); y++) for (let x = Math.max(0, (i % w) - r); x <= Math.min(w - 1, (i % w) + r); x++) if (known[y * w + x] === 1) known[y * w + x] = 0
        for (const i of list) (known[i] = 2), (before[i] = 0)
        found.push(...list)
      }
      for (const s of hint.outside ?? []) free(grown(p, wall, steep, far, 1, spot(p, s), 2))
      if (found.length) {
        wall.near = backdrop(p, seenThrough(sure, found))
        through.push(...found.map((i) => spot(small, [((i % w) + 0.5) / w, (Math.floor(i / w) + 0.5) / h])))
      }
    }
    mask = learnAndCut(p, known, before, 1, rows(h / H), wall)
    tidy(mask, w, h, (hint.inside ?? []).map((s) => spot(p, s)))
  }
  if (!messy && !hint.outline) holes(p, mask, new Set([...(hint.outside ?? []).map((s) => spot(p, s)), ...through.map((i) => spot(p, [((i % W) + 0.5) / W, (Math.floor(i / W) + 0.5) / H]))]), wall)
  // Un píxel que solo es sujeto en parte cuenta si lo es más de la mitad
  const cover = coverOf(p, mask)
  mask = Uint8Array.from(cover, (v) => (v >= 0.5 ? 1 : 0))
  return { mask, cover, sure: Math.round(trust(p, mask, messy) * (1 - Math.min(0.4, doubts.reduce((a, d) => a + d.part, 0))) * 100) / 100, whole: false, doubts }
}

/** Lo que se podría haber decidido al revés: lo que parecía sujeto y ha acabado de fondo sin asomar por ningún lado, como una sombra, y las zonas cerradas con el tono del fondo. */
function doubtsOf(mask: Uint8Array, first: Uint8Array, unsure: Zone[], w: number, h: number): Doubt[] {
  let area = 0, x0 = w, x1 = 0, y0 = h, y1 = 0
  for (let i = 0; i < mask.length; i++) if (mask[i]) area++, (x0 = Math.min(x0, i % w)), (x1 = Math.max(x1, i % w)), (y0 = Math.min(y0, Math.floor(i / w))), (y1 = Math.max(y1, Math.floor(i / w)))
  const out: Doubt[] = [], add = (i: number, size: number): void => {
    out.push({ at: [Math.round((((i % w) + 0.5) / w) * 1000) / 1000, Math.round(((Math.floor(i / w) + 0.5) / h) * 1000) / 1000], taken: mask[i] ? "subject" : "back", part: Math.round((size / Math.max(1, area)) * 100) / 100 })
  }
  const lost = pieces(first.map((v, i) => (v && !mask[i] ? 1 : 0)), w, h), inner = distanceTo(first.map((v, i) => (v && !mask[i] ? 0 : 1)), w, h)
  lost.size.forEach((size, k) => {
    if (size < area * 0.04) return
    let X0 = w, X1 = 0, Y0 = h, Y1 = 0, deep = -1
    for (let i = 0; i < mask.length; i++) if (lost.of[i] === k) {
      ;(X0 = Math.min(X0, i % w)), (X1 = Math.max(X1, i % w)), (Y0 = Math.min(Y0, Math.floor(i / w))), (Y1 = Math.max(Y1, Math.floor(i / w)))
      if (deep < 0 || inner[i] > inner[deep]) deep = i
    }
    const over = (X1 - X0) * 0.1 + 2
    if (X0 >= x0 - over && X1 <= x1 + over && Y1 - Y0 > (y1 - y0) * 0.2 && inner[deep] > 3) add(deep, size)
  })
  for (const z of unsure) {
    if (z.list.length <= area * 0.02 || out.some((d) => lost.of[z.middle] >= 0 && lost.of[Math.floor(d.at[1] * h) * w + Math.floor(d.at[0] * w)] === lost.of[z.middle])) continue
    if (mask[z.middle]) {
      // Si sin ella no queda objeto que eche la sombra, no es una sombra: es el objeto
      const own = new Uint8Array(w * h)
      for (const i of z.list) own[i] = 1
      if (distanceTo(own, w, h).reduce((a: number, d, i) => a + (mask[i] && d > 4 ? 1 : 0), 0) < area * 0.15) continue
    }
    add(z.middle, z.list.length)
  }
  return out.sort((a, b) => b.part - a.part).slice(0, 5)
}

/** Cuánto fiarse: en qué parte del borde hay un canto de verdad en la foto, y si el sujeto se sale de ella o la llena. */
function trust(p: Picture, mask: Uint8Array, messy: boolean): number {
  const { w, h, lab } = p
  let edge = 0, clear = 0, frame = 0, area = 0
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x
    if (!mask[i]) continue
    area++
    if (x === 0 || y === 0 || x === w - 1 || y === h - 1) frame++
    for (let d = 0; d < 4; d++) {
      const X = x + DX[d], Y = y + DY[d]
      if (X < 0 || Y < 0 || X >= w || Y >= h || mask[Y * w + X]) continue
      edge++
      // Dos píxeles a cada lado: un borde suavizado no cambia de golpe
      const a = Math.min(h - 1, Math.max(0, y - DY[d])) * w + Math.min(w - 1, Math.max(0, x - DX[d])), b = Math.min(h - 1, Math.max(0, Y + DY[d])) * w + Math.min(w - 1, Math.max(0, X + DX[d]))
      const s = Math.sqrt((lab[a * 3] - lab[b * 3]) ** 2 + 2 * ((lab[a * 3 + 1] - lab[b * 3 + 1]) ** 2 + (lab[a * 3 + 2] - lab[b * 3 + 2]) ** 2))
      if (s > 4) clear++
    }
  }
  if (!area || area > 0.96 * w * h || !edge) return 0
  const cut = frame / (2 * (w + h))
  return Math.round(Math.max(0, (clear / edge) * (1 - Math.min(0.5, cut * 1.5)) * (messy ? 0.75 : 1)) * 100) / 100
}
