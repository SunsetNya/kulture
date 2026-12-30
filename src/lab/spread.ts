// Desenfocar: el suave, el de una lente (un disco o un polígono, que convierte las luces en bolas), el de un movimiento y el de profundidad. Los núcleos van por
// filas o por columnas para repartirlos entre los hilos.

import { room, share } from "../side/pool.ts"
import { easeIn, readAt } from "./image.ts"

type Pic = { w: number; h: number; d: Float32Array }
const like = (p: Pic, clean = false): Pic => ({ w: p.w, h: p.h, d: room(Float32Array, p.w * p.h * 4, clean) })

// ------------------------------------------------------------------ suave

/**
 * Una pasada de media corrida sobre una línea de puntos de cuatro números, con el borde repetido. `r` puede no ser entero: los de las puntas cuentan en parte.
 * `sa`: de un punto al siguiente, en números.
 */
function slide(a: Float32Array, b: Float32Array, n: number, r: number): void {
  const R = Math.floor(r), f = r - R, inv = 1 / (2 * r + 1), at = (i: number): number => (i < 0 ? 0 : i >= n ? n - 1 : i) * 4
  for (let c = 0; c < 4; c++) {
    let s = 0
    for (let i = -R; i <= R; i++) s += a[at(i) + c]
    for (let i = 0; i < n; i++) {
      b[i * 4 + c] = (s + f * (a[at(i - R - 1) + c] + a[at(i + R + 1) + c])) * inv
      s += a[at(i + R + 1) + c] - a[at(i - R) + c]
    }
  }
}
export type Soft = { a: Pic; b: Pic; r: number }
/** A lo ancho, cuatro medias seguidas: de una campana de Gauss se aparta menos de un 1 %. */
export function softAcross({ a, b, r }: Soft, from: number, to: number): void {
  const n = a.w * 4, one = new Float32Array(n), two = new Float32Array(n)
  for (let y = from; y < to; y++) {
    const o = y * n
    one.set(a.d.subarray(o, o + n))
    slide(one, two, a.w, r); slide(two, one, a.w, r); slide(one, two, a.w, r); slide(two, one, a.w, r)
    b.d.set(one, o)
  }
}
const WIDE = 16
/** A lo alto, por tiras de dieciséis columnas. */
export function softDown({ a, b, r }: Soft, from: number, to: number): void {
  const { w, h } = a, one = new Float32Array(h * 4), two = new Float32Array(h * 4), strip = new Float32Array(WIDE * h * 4)
  for (let s = from; s < to; s++) {
    const x0 = s * WIDE, wide = Math.min(WIDE, w - x0)
    for (let y = 0; y < h; y++) strip.set(a.d.subarray((y * w + x0) * 4, (y * w + x0 + wide) * 4), y * WIDE * 4)
    for (let x = 0; x < wide; x++) {
      for (let y = 0, o = x * 4; y < h; y++, o += WIDE * 4) { one[y * 4] = strip[o]; one[y * 4 + 1] = strip[o + 1]; one[y * 4 + 2] = strip[o + 2]; one[y * 4 + 3] = strip[o + 3] }
      slide(one, two, h, r); slide(two, one, h, r); slide(one, two, h, r); slide(two, one, h, r)
      for (let y = 0, o = x * 4; y < h; y++, o += WIDE * 4) { strip[o] = one[y * 4]; strip[o + 1] = one[y * 4 + 1]; strip[o + 2] = one[y * 4 + 2]; strip[o + 3] = one[y * 4 + 3] }
    }
    for (let y = 0; y < h; y++) b.d.set(strip.subarray(y * WIDE * 4, (y * WIDE + wide) * 4), (y * w + x0) * 4)
  }
}
/** Cuánto mide cada una de las cuatro medias para que juntas tengan esa anchura (la desviación típica, en puntos). */
const boxFor = (sigma: number): number => (Math.sqrt(3 * sigma * sigma + 1) - 1) / 2
/** `x`, `y`: la desviación típica a lo ancho y a lo alto, en puntos. */
export function soften(p: Pic, x: number, y = x): Pic {
  let a = p
  if (x > 0.05) { const b = like(p); share("softAcross", softAcross, { a, b, r: boxFor(x) }, p.h); a = b }
  if (y > 0.05) { const b = like(p); share("softDown", softDown, { a, b, r: boxFor(y) }, Math.ceil(p.w / WIDE)); a = b }
  return a
}

// ------------------------------------------------------------------ de lente

/** Un agujero convexo: por cada fila, de `-r` a `r`, de dónde a dónde llega, en puntos. */
export type Hole = { readonly r: number; readonly from: Float32Array; readonly to: Float32Array; readonly area: number }
/** Redondo, o con esos lados y ese giro (grados), como las hojas de un diafragma. */
export function holeOf(radius: number, sides = 0, turn = 0): Hole {
  const r = Math.max(0, Math.ceil(radius - 0.001)), from = new Float32Array(2 * r + 1), to = new Float32Array(2 * r + 1)
  let area = 0
  for (let j = -r; j <= r; j++) {
    let lo = 0, hi = -1
    if (sides < 3) { const s = Math.sqrt(Math.max(0, radius * radius - Math.min(j * j, radius * radius))); lo = -s; hi = s; if (Math.abs(j) > radius) { const k = Math.max(0, 1 - (Math.abs(j) - radius)) * 0.5; lo = -k; hi = k - 1 } }
    else {
      const p = Array.from({ length: sides }, (_, i) => { const a = ((i + 0.5) / sides) * 2 * Math.PI + (turn * Math.PI) / 180; return [Math.sin(a) * radius, -Math.cos(a) * radius] }), xs: number[] = []
      p.forEach((q, i) => { const s = p[(i + 1) % sides]; if ((q[1] <= j) !== (s[1] <= j)) xs.push(q[0] + ((j - q[1]) / (s[1] - q[1])) * (s[0] - q[0])) })
      if (xs.length > 1) { lo = Math.min(...xs); hi = Math.max(...xs) } else { lo = 0; hi = -1 }
    }
    from[j + r] = lo
    to[j + r] = hi
    // El punto entero cuenta: de medio punto antes a medio después
    area += Math.max(0, hi - lo + 1)
  }
  return { r, from, to, area: Math.max(1e-6, area) }
}
export type Round = { a: Pic; b: Pic; hole: Hole }
/** Cada punto, la media de los que caen en el agujero. Con sumas corridas por fila: cuesta lo mismo un disco ancho que uno estrecho, por fila. */
export function roundRows({ a, b, hole: { r, from: lo, to: hi, area } }: Round, from: number, to: number): void {
  const { w, h, d } = a, n = to - from + 2 * r, S = new Float64Array(n * (w + 1) * 4), step = (w + 1) * 4, sum = new Float64Array(w * 4), inv = 1 / area
  for (let j = 0; j < n; j++) {
    const y = Math.min(h - 1, Math.max(0, from - r + j)), s = j * step, o = y * w * 4
    for (let x = 0; x < w * 4; x++) S[s + x + 4] = S[s + x] + d[o + x]
  }
  for (let y = from; y < to; y++) {
    sum.fill(0)
    for (let j = 0; j <= 2 * r; j++) {
      const wide = hi[j] - lo[j] + 1
      if (!(wide > 0)) continue
      // De x + lo − 0,5 a x + hi + 0,5, contando en parte los de las puntas; fuera de la imagen se repite el borde
      const s = (y - from + j) * step, a0 = lo[j], b0 = hi[j] + 1, i0 = Math.floor(a0), i1 = Math.floor(b0), u0 = a0 - i0, u1 = b0 - i1, row = Math.min(h - 1, Math.max(0, y - r + j)) * w * 4
      for (let x = 0; x < w; x++) {
        const p = x + i0, q = x + i1
        if (p >= 0 && q < w) {
          const A = s + p * 4, B = s + q * 4
          for (let c = 0; c < 4; c++) sum[x * 4 + c] += S[B + c] + u1 * d[row + q * 4 + c] - S[A + c] - u0 * d[row + p * 4 + c]
          continue
        }
        const P = p < 0 ? 0 : p > w ? w : p, Q = q < 0 ? 0 : q > w ? w : q, left = Math.max(0, Math.min(b0 + x, 0) - (a0 + x)), right = Math.max(0, b0 + x - Math.max(w, a0 + x)), fp = p < 0 || p >= w ? 0 : u0, fq = q < 0 || q >= w ? 0 : u1
        for (let c = 0; c < 4; c++) sum[x * 4 + c] += S[s + Q * 4 + c] - S[s + P * 4 + c] + (fq ? fq * d[row + q * 4 + c] : 0) - (fp ? fp * d[row + p * 4 + c] : 0) + left * d[row + c] + right * d[row + (w - 1) * 4 + c]
      }
    }
    const o = y * w * 4
    for (let x = 0; x < w * 4; x++) b.d[o + x] = sum[x] * inv
  }
}
/** Desenfoque de lente: cada punto se convierte en un disco de `radius` puntos. */
export function rounded(p: Pic, radius: number, sides = 0, turn = 0): Pic {
  if (radius < 0.5) return p
  const b = like(p)
  share("roundRows", roundRows, { a: p, b, hole: holeOf(radius, sides, turn) }, p.h, Math.max(8, Math.min(64, Math.ceil(radius))))
  return b
}

// ------------------------------------------------------------------ de movimiento

/** `way`: "line" (puntos a lo ancho y a lo alto), "zoom" y "spin" (alrededor de `at`; cuánto, en partes o en radianes). */
export type Streak = { a: Pic; b: Pic; way: "line" | "zoom" | "spin"; by: readonly [number, number]; at: readonly [number, number] }
export function streakRows({ a, b, way, by, at }: Streak, from: number, to: number): void {
  const { w, h } = a, c = new Float64Array(4), far = Math.hypot(Math.max(at[0], w - at[0]), Math.max(at[1], h - at[1]))
  for (let y = from; y < to; y++) for (let x = 0; x < w; x++) {
    const dx = x + 0.5 - at[0], dy = y + 0.5 - at[1], long = way === "line" ? Math.hypot(by[0], by[1]) : Math.hypot(dx, dy) * Math.abs(by[0]), n = Math.min(way === "line" ? 256 : Math.ceil(far * Math.abs(by[0])) + 1, Math.max(1, Math.ceil(long))) | 0, o = (y * w + x) * 4
    let r = 0, g = 0, l = 0, s = 0
    for (let i = 0; i < n; i++) {
      const t = n > 1 ? (i + 0.5) / n - 0.5 : 0
      let sx = x, sy = y
      if (way === "line") { sx += by[0] * t; sy += by[1] * t }
      else if (way === "zoom") { sx = at[0] + dx * (1 + by[0] * t) - 0.5; sy = at[1] + dy * (1 + by[0] * t) - 0.5 }
      else { const k = Math.cos(by[0] * t), q = Math.sin(by[0] * t); sx = at[0] + dx * k - dy * q - 0.5; sy = at[1] + dx * q + dy * k - 0.5 }
      readAt(a, sx, sy, c, true)
      r += c[0]; g += c[1]; l += c[2]; s += c[3]
    }
    b.d[o] = r / n; b.d[o + 1] = g / n; b.d[o + 2] = l / n; b.d[o + 3] = s / n
  }
}
export function streaked(p: Pic, way: Streak["way"], by: readonly [number, number], at: readonly [number, number]): Pic {
  const b = like(p)
  share("streakRows", streakRows, { a: p, b, way, by, at }, p.h)
  return b
}

// ------------------------------------------------------------------ de profundidad

/** Rellena lo que no se sabe (peso 0) con lo de alrededor: se encoge la imagen hasta que no quedan huecos y se vuelve a agrandar. `p`: color por su peso. */
export function filledIn(p: Pic): Pic {
  const all: Pic[] = [p]
  while (Math.min(all.at(-1)!.w, all.at(-1)!.h) > 1) {
    const a = all.at(-1)!, w = (a.w + 1) >> 1, h = (a.h + 1) >> 1, b = { w, h, d: room(Float32Array, w * h * 4, false) }
    share("halveRows", halveRows, { a, b }, h)
    all.push(b)
  }
  for (let i = all.length - 2; i >= 0; i--) share("fillRows", fillRows, { a: all[i], b: all[i + 1] }, all[i].h)
  return all[0]
}
export function halveRows({ a, b }: { a: Pic; b: Pic }, from: number, to: number): void {
  for (let y = from; y < to; y++) for (let x = 0; x < b.w; x++) {
    const o = (y * b.w + x) * 4
    let r = 0, g = 0, l = 0, s = 0
    for (let j = 0; j < 2; j++) for (let i = 0; i < 2; i++) { const xx = Math.min(a.w - 1, x * 2 + i), yy = Math.min(a.h - 1, y * 2 + j), q = (yy * a.w + xx) * 4; r += a.d[q]; g += a.d[q + 1]; l += a.d[q + 2]; s += a.d[q + 3] }
    const k = s > 1 ? 1 / s : 1
    b.d[o] = r * k; b.d[o + 1] = g * k; b.d[o + 2] = l * k; b.d[o + 3] = s * k
  }
}
export function fillRows({ a, b }: { a: Pic; b: Pic }, from: number, to: number): void {
  const c = new Float64Array(4)
  for (let y = from; y < to; y++) for (let x = 0; x < a.w; x++) {
    const o = (y * a.w + x) * 4, miss = 1 - a.d[o + 3]
    if (!(miss > 1e-4)) continue
    readAt(b, (x - 0.5) / 2, (y - 0.5) / 2, c, true)
    const k = c[3] > 1e-6 ? miss / c[3] : 0
    a.d[o] += c[0] * k; a.d[o + 1] += c[1] * k; a.d[o + 2] += c[2] * k; a.d[o + 3] += k ? miss : 0
  }
}

/** El círculo en el que se convierte cada punto, en puntos: negativo, por delante del foco. */
export type Coc = { depth: Float32Array; out: Float32Array; focus: number; sharp: number; most: number }
export function cocRows({ depth, out, focus, sharp, most }: Coc, from: number, to: number): void {
  for (let i = from * 1024, end = Math.min(depth.length, to * 1024); i < end; i++) {
    const z = depth[i], off = z === Infinity ? 1 : 1 - focus / Math.max(1e-6, z), near = Math.abs(z - focus) <= sharp ? 0 : z === Infinity ? 1 : 1 - sharp / Math.abs(z - focus)
    out[i] = Math.max(-most * 2, Math.min(most, most * off * near))
  }
}
/** Lo que le toca a cada punto de la capa de tamaño `at`, repartido con las vecinas (`lo` y `hi`), sin esquinas: entre todas suman uno. */
const shareOf = (c: number, at: number, lo: number, hi: number): number => (c === at ? 1 : c < at ? (lo === -Infinity ? 1 : c <= lo ? 0 : bend((c - lo) / (at - lo))) : hi === Infinity ? 1 : c >= hi ? 0 : bend((hi - c) / (hi - at)))
const bend = (t: number): number => t * t * (3 - 2 * t)
/** De una imagen, lo de una capa; en `beyond`, además, todo lo que está más lejos que ella. El cuarto número es cuánto pesa, no lo que tapa. */
export type Pick = { p: Pic; coc: Float32Array; at: number; lo: number; hi: number; layer: Pic; beyond: Pic | null }
export function pickRows({ p, coc, at, lo, hi, layer, beyond }: Pick, from: number, to: number): void {
  const { w } = p
  for (let i = from * w, end = to * w; i < end; i++) {
    const c = coc[i], k = shareOf(c, at, lo, hi), o = i * 4, q = c >= at ? 1 : k
    for (let j = 0; j < 4; j++) layer.d[o + j] = p.d[o + j] * k
    if (beyond) for (let j = 0; j < 4; j++) beyond.d[o + j] = p.d[o + j] * q
  }
}
/**
 * Lo que se ve en los puntos de una capa de detrás del foco: lo suyo y lo de más lejos (`own`, con su círculo) y lo que derraman las de delante de ella (`spill`, cada
 * una con el suyo). Las partes suman uno en una superficie seguida, y así no se nota dónde acaba una capa y empieza otra. Después, `next` se suma al derrame.
 */
export type Lay = { out: Pic; own: Pic; spill: Pic; next: Pic | null; coc: Float32Array; at: number; lo: number; hi: number }
export function layRows({ out, own, spill, next, coc, at, lo, hi }: Lay, from: number, to: number): void {
  for (let i = from * out.w, o = i * 4, end = to * out.w; i < end; i++, o += 4) {
    const k = shareOf(coc[i], at, lo, hi)
    if (k > 0) {
      const all = own.d[o + 3] + spill.d[o + 3], q = all > 1e-5 ? k / all : 0
      for (let c = 0; c < 3; c++) out.d[o + c] += (own.d[o + c] + spill.d[o + c]) * q
      out.d[o + 3] += q ? k : 0
    }
    if (next) for (let c = 0; c < 4; c++) spill.d[o + c] += next.d[o + c]
  }
}
/** Lo de delante del foco, sumado, por encima de lo demás. */
export function overRows({ out, near }: { out: Pic; near: Pic }, from: number, to: number): void {
  for (let o = from * out.w * 4, end = to * out.w * 4; o < end; o += 4) {
    const a = near.d[o + 3], s = a > 1 ? 1 / a : 1, left = a > 1 ? 0 : 1 - a, w = out.d[o + 3], q = w > 1e-5 ? 1 / w : 0
    for (let c = 0; c < 3; c++) out.d[o + c] = near.d[o + c] * s + out.d[o + c] * q * left
    out.d[o + 3] = 1
  }
}
export function moreRows({ out, a }: { out: Pic; a: Pic }, from: number, to: number): void { for (let i = from * out.w * 4, end = to * out.w * 4; i < end; i++) out.d[i] += a.d[i] }

export type Focus = { focus: number; sharp: number; most: number; sides: number; turn: number }
/**
 * Desenfoque de lente por profundidad. La imagen se reparte en capas según lo grande que sería el círculo de cada punto, y cada una se desenfoca con el suyo. Lo
 * enfocado conserva su borde limpio delante de un fondo borroso, lo borroso de detrás se derrama sobre lo que tiene más atrás, y lo que está muy cerca, sobre todo.
 */
export function focused(p: Pic, depth: Float32Array, o: Focus): Pic {
  const n = p.w * p.h
  let clear = false
  for (let i = 3; i < n * 4; i += 4) if (p.d[i] < 0.999) { clear = true; break }
  if (!clear) return through(p, depth, o)
  // Con partes transparentes, el color y lo que tapa se desenfocan por separado: los bordes también se deshacen contra lo vacío
  const color = like(p), solid = like(p)
  for (let i = 0; i < n * 4; i += 4) { color.d[i] = p.d[i]; color.d[i + 1] = p.d[i + 1]; color.d[i + 2] = p.d[i + 2]; color.d[i + 3] = 1; solid.d[i] = solid.d[i + 1] = solid.d[i + 2] = p.d[i + 3]; solid.d[i + 3] = 1 }
  const a = through(color, depth, o), b = through(solid, depth, o)
  for (let i = 0; i < n * 4; i += 4) a.d[i + 3] = b.d[i]
  return a
}
function through(p: Pic, depth: Float32Array, o: Focus): Pic {
  const n = p.w * p.h, coc = room(Float32Array, n, false), blur = (a: Pic, r: number): Pic => rounded(a, Math.abs(r), o.sides, o.turn)
  share("cocRows", cocRows, { depth, out: coc, focus: o.focus, sharp: o.sharp, most: o.most }, Math.ceil(n / 1024))
  let far = 0, near = 0
  for (let i = 0; i < n; i++) { if (coc[i] > far) far = coc[i]; if (coc[i] < near) near = coc[i] }
  // Cada capa, vez y media más borrosa que la anterior
  const steps = (most: number): number[] => { if (most < 0.7) return []; const k = Math.max(1, Math.ceil(Math.log(Math.max(1, most)) / Math.log(1.5))); return Array.from({ length: k }, (_, i) => most / 1.5 ** (k - 1 - i)) }
  const back = [0, ...steps(far)], front = steps(-near).map((v) => -v), out = like(p, true), spill = like(p, true)
  back.forEach((at, i) => {
    const lo = i ? back[i - 1] : (front[0] ?? -Infinity), hi = back[i + 1] ?? Infinity, layer = like(p), beyond = like(p)
    share("pickRows", pickRows, { p, coc, at, lo, hi, layer, beyond }, p.h)
    share("layRows", layRows, { out, own: at ? blur(beyond, at) : layer, spill, next: at && hi !== Infinity ? blur(layer, at) : null, coc, at, lo, hi }, p.h)
  })
  if (!front.length) { const none = like(p, true); share("overRows", overRows, { out, near: none }, p.h); return out }
  // Lo que tapa lo de delante no se sabe: se rellena con lo de alrededor
  filledIn(out)
  const sum = like(p, true)
  front.forEach((at, i) => {
    const layer = like(p)
    share("pickRows", pickRows, { p, coc, at, lo: front[i + 1] ?? -Infinity, hi: i ? front[i - 1] : 0, layer, beyond: null }, p.h)
    share("moreRows", moreRows, { out: sum, a: blur(layer, at) }, p.h)
  })
  share("overRows", overRows, { out, near: sum }, p.h)
  return out
}
/** Un desenfoque que solo mira dentro de una zona: lo de fuera no se derrama en ella. */
export function within(p: Pic, mask: Float32Array, how: (p: Pic) => Pic): Pic {
  const n = p.w * p.h, a = like(p), m = like(p)
  for (let i = 0, o = 0; i < n; i++, o += 4) { const k = mask[i]; for (let c = 0; c < 4; c++) a.d[o + c] = p.d[o + c] * k; m.d[o] = m.d[o + 1] = m.d[o + 2] = k; m.d[o + 3] = 1 }
  const b = how(a), w = how(m), out = like(p)
  for (let o = 0; o < n * 4; o += 4) { const k = w.d[o] > 1e-4 ? 1 / w.d[o] : 0; for (let c = 0; c < 4; c++) out.d[o + c] = k ? b.d[o + c] * k : p.d[o + c] }
  return out
}
export { easeIn }
