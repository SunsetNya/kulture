// Qué se ve en cada punto de una imagen: qué objeto, cuál de sus triángulos y en qué parte de él cae. El color se decide
// después (render.ts), una sola vez y solo donde algo quedó a la vista.
//
// DOS VÍAS, la que cueste menos. Un objeto cualquiera se dibuja triángulo a triángulo. De una malla muy densa o repetida
// muchas veces se recorre su árbol de cajas: la parte que no toca el centro de ningún punto, o que ya tiene algo delante, se
// salta entera. Mil rocas de veinte mil caras cuestan lo que los puntos que ocupan, no veinte millones de triángulos. Las demás se miran por
// puñados de triángulos seguidos, y se saltan los que no pueden verse.
//
// La imagen va por franjas (`drawBands`), que se reparten entre los hilos del corro. En cada punto pasa lo mismo, y en el mismo orden, que dibujándola entera.

import { jointList } from "../core/shared.ts"
import { type Mat4, m4 } from "../math/vec.ts"
import type { TriBuffers } from "../mesh/triangles.ts"
import { extreme } from "../mesh/extremes.ts"
import type { Tree } from "../render/bvh.ts"
import { BACK, type Coat, fromMiddle, holeIn } from "./coat.ts"

export { BACK }

/** Lo que hay en cada punto. */
export type Seen = {
  W: number
  H: number
  /** Las filas que se dibujan: desde esta hasta antes de la otra. */
  from: number
  to: number
  /** «Cercanía»: mayor = más cerca. */
  depth: Float32Array
  /** El número del objeto (0 = nadie). */
  who: Uint32Array
  /** Su triángulo; con BACK sumado, visto por detrás. */
  tri: Uint32Array
  /** Las baricéntricas de las dos primeras esquinas, en el triángulo de verdad (no en su proyección). */
  bary: Float32Array
  /** Si se pide: dónde dos objetos tienen una cara en el mismo sitio y mirando al mismo lado. De cuatro en cuatro: punto, uno, otro y cercanía. */
  ties: number[] | null
  /** Lo que se parecen dos cercanías que son la misma: en perspectiva, una parte de ella. */
  slack: number
}
/** `make`: de dónde salen las listas. Van en memoria compartida: las escriben varios hilos. */
export const blank = (W: number, H: number, make: Make = jointList): Seen =>
  ({ W, H, from: 0, to: H, depth: make(Float32Array, W * H, false).fill(-Infinity), who: make(Uint32Array, W * H, true), tri: make(Uint32Array, W * H, false), bary: make(Float32Array, W * H * 2, false), ties: null, slack: 0 })
type Make = <T extends Float32Array | Uint32Array>(Kind: { new (b: SharedArrayBuffer, from: number, n: number): T; BYTES_PER_ELEMENT: number }, n: number, clean: boolean) => T
/** Lo mismo sin vaciar: `drawBands` vacía cada franja antes de dibujarla, y así la tiene a mano. */
export const paperFor = (W: number, H: number, make: Make = jointList): Seen =>
  ({ W, H, from: 0, to: H, depth: make(Float32Array, W * H, false), who: make(Uint32Array, W * H, false), tri: make(Uint32Array, W * H, false), bary: make(Float32Array, W * H * 2, false), ties: null, slack: 0 })
/** De aquí en adelante, apunta quién se pelea con quién por el mismo sitio: a menos de una centésima de milímetro (visto a cinco metros). */
export function watchTies(g: Seen, l: Lens): void {
  g.ties = []
  g.slack = l.persp ? 2e-6 : 1e-5 * Math.hypot(l.m[8], l.m[9], l.m[10])
}
/** Apuntes que se guardan: de sobra para saber quiénes son. */
const MANY = 1 << 18

/** ¿Se ve lo de detrás por ese punto del triángulo? (un recorte: una hoja, una reja) */
export type Hole = (tri: number, a: number, b: number) => boolean

/**
 * De un punto (con 1 detrás) a la pantalla: filas para x, y, cercanía y w. En ortográfica w = 1 y la cercanía es una fila
 * más; en perspectiva, x e y se dividen entre w y la cercanía es 1 / w.
 */
export type Lens = { m: Float64Array; persp: boolean }
export function lensOf(vp: Mat4, W: number, H: number, persp: boolean): Lens {
  const m = new Float64Array(16)
  for (let c = 0; c < 4; c++) {
    const x = vp[c * 4], y = vp[c * 4 + 1], z = vp[c * 4 + 2], w = vp[c * 4 + 3]
    m[c] = (x + w) * 0.5 * W
    m[4 + c] = (w - y) * 0.5 * H
    m[8 + c] = -z
    m[12 + c] = w
  }
  return { m, persp }
}
/** La misma lente vista desde los ejes de un objeto. */
export function lensIn(l: Lens, world: Mat4): Lens {
  const m = new Float64Array(16)
  for (let r = 0; r < 16; r += 4) for (let c = 0; c < 4; c++) m[r + c] = l.m[r] * world[c * 4] + l.m[r + 1] * world[c * 4 + 1] + l.m[r + 2] * world[c * 4 + 2] + (c === 3 ? l.m[r + 3] : 0)
  return { m, persp: l.persp }
}

/** El rectángulo de la pantalla (en puntos, sin recortar) y la mayor cercanía de algo. */
export type Extent = { x0: number; y0: number; x1: number; y1: number; near: number }

/** Dónde cae en pantalla una caja en los ejes de la lente. `null` si alguna parte queda detrás del ojo. Es holgado: la caja, no lo de dentro. */
export function boxOnScreen(l: Lens, x0: number, y0: number, z0: number, x1: number, y1: number, z1: number): Extent | null {
  const m = l.m, cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, cz = (z0 + z1) / 2, ex = (x1 - x0) / 2, ey = (y1 - y0) / 2, ez = (z1 - z0) / 2
  const X = m[0] * cx + m[1] * cy + m[2] * cz + m[3], rx = Math.abs(m[0]) * ex + Math.abs(m[1]) * ey + Math.abs(m[2]) * ez
  const Y = m[4] * cx + m[5] * cy + m[6] * cz + m[7], ry = Math.abs(m[4]) * ex + Math.abs(m[5]) * ey + Math.abs(m[6]) * ez
  if (!l.persp) return { x0: X - rx, x1: X + rx, y0: Y - ry, y1: Y + ry, near: m[8] * cx + m[9] * cy + m[10] * cz + m[11] + Math.abs(m[8]) * ex + Math.abs(m[9]) * ey + Math.abs(m[10]) * ez }
  const w = m[12] * cx + m[13] * cy + m[14] * cz + m[15], rw = Math.abs(m[12]) * ex + Math.abs(m[13]) * ey + Math.abs(m[14]) * ez, a = w - rw, b = w + rw
  if (a <= NEAR) return null
  const low = (v: number) => v / (v > 0 ? b : a), high = (v: number) => v / (v > 0 ? a : b)
  return { x0: low(X - rx), x1: high(X + rx), y0: low(Y - ry), y1: high(Y + ry), near: 1 / a }
}

/**
 * Un triángulo ya en pantalla (x, y, cercanía de cada esquina). `part`: si es solo un trozo de otro, dónde caen sus tres
 * esquinas en el entero (las dos primeras baricéntricas de cada una).
 */
function fill(g: Seen, id: number, t: number, flipped: boolean, persp: boolean, hole: Hole | null, x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, x2: number, y2: number, z2: number, part: ArrayLike<number> | null = null): void {
  // Los puntos cuyo centro puede caer dentro. Casi todos los triángulos de una malla densa acaban aquí
  let a = x0 < x1 ? x0 : x1, b = x0 < x1 ? x1 : x0
  let bx0 = Math.ceil((x2 < a ? x2 : a) - 0.500001), bx1 = Math.floor((x2 > b ? x2 : b) - 0.499999)
  if (bx0 < 0) bx0 = 0
  if (bx1 >= g.W) bx1 = g.W - 1
  if (bx0 > bx1) return
  a = y0 < y1 ? y0 : y1
  b = y0 < y1 ? y1 : y0
  let by0 = Math.ceil((y2 < a ? y2 : a) - 0.500001), by1 = Math.floor((y2 > b ? y2 : b) - 0.499999)
  if (by0 < g.from) by0 = g.from
  if (by1 >= g.to) by1 = g.to - 1
  if (by0 > by1) return
  const area = (x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0)
  if (!(area > 1e-9 || area < -1e-9)) return
  // En pantalla (y hacia abajo), un triángulo que mira a la cámara tiene área negativa; con matriz reflejada, al revés
  const mark = (flipped ? area < 0 : area > 0) ? t + BACK : t
  const inv = 1 / area, ax = (y1 - y2) * inv, ay = (x2 - x1) * inv, bx = (y2 - y0) * inv, by = (x0 - x2) * inv
  const { W, depth, who, tri, bary } = g, ties = mark < BACK && !hole ? g.ties : null, slack = g.slack
  // En cada fila solo se mira el tramo que cae dentro, con holgura: quien decide es la cuenta de cada punto. De los muy estrechos no compensa buscarlo
  const wide = bx1 - bx0 > 5, cx = -ax - bx, ia = 1 / ax, ib = 1 / bx, ic = 1 / cx, c0 = 1 + ax * x1 + bx * x2
  for (let y = by0; y <= by1; y++) {
    const py = y + 0.5, ra = ay * (py - y1), rb = by * (py - y2)
    let from = bx0, to = bx1
    if (wide) {
      const p = x1 - ra * ia, q = x2 - rb * ib, r = (ra + rb - c0) * ic
      if (ax > 1e-5) from = p > from + 1 ? Math.floor(p) - 1 : from
      else if (ax < -1e-5) to = p < to ? Math.ceil(p) : to
      if (bx > 1e-5) from = q > from + 1 ? Math.floor(q) - 1 : from
      else if (bx < -1e-5) to = q < to ? Math.ceil(q) : to
      if (cx > 1e-5) from = r > from + 1 ? Math.floor(r) - 1 : from
      else if (cx < -1e-5) to = r < to ? Math.ceil(r) : to
    }
    for (let x = from, i = y * W + from; x <= to; x++, i++) {
      const px = x + 0.5, w0 = ax * (px - x1) + ra, w1 = bx * (px - x2) + rb, w2 = 1 - w0 - w1
      if (w0 < -1e-6 || w1 < -1e-6 || w2 < -1e-6) continue
      const d = w0 * z0 + w1 * z1 + w2 * z2
      if (ties !== null) {
        const gap = d - depth[i], near = persp ? d * slack : slack
        if (gap < near && gap > -near && who[i] !== id && tri[i] < BACK && ties.length < MANY) ties.push(i, who[i], id, d)
      }
      if (d <= depth[i]) continue
      let u = persp ? (w0 * z0) / d : w0, v = persp ? (w1 * z1) / d : w1
      if (part) {
        const a = u, b = v, c = 1 - u - v
        u = a * part[0] + b * part[2] + c * part[4]
        v = a * part[1] + b * part[3] + c * part[5]
      }
      if (hole && hole(t, u, v)) continue
      depth[i] = d
      who[i] = id
      tri[i] = mark
      bary[i * 2] = u
      bary[i * 2 + 1] = v
    }
  }
}

/** Lo más cerca del ojo que se dibuja, en metros. */
const NEAR = 1e-4
/** Un triángulo que pasa por el ojo y sigue por detrás (el suelo o la pared de una sala vista desde dentro): lo de delante, en la pantalla. De cada punta, x, y, cercanía y sus dos primeras baricéntricas. */
function ahead(l: Lens, P: ArrayLike<number>, a: number, b: number, c: number): number[][] {
  const m = l.m, at = [a * 3, b * 3, c * 3].map((i, k) => [m[0] * P[i] + m[1] * P[i + 1] + m[2] * P[i + 2] + m[3], m[4] * P[i] + m[5] * P[i + 1] + m[6] * P[i + 2] + m[7], m[12] * P[i] + m[13] * P[i + 1] + m[14] * P[i + 2] + m[15], k === 0 ? 1 : 0, k === 1 ? 1 : 0]), cut: number[][] = []
  for (let k = 0; k < 3; k++) {
    const a = at[k], b = at[(k + 1) % 3]
    if (a[2] > NEAR) cut.push(a)
    if (a[2] > NEAR !== b[2] > NEAR) cut.push(a.map((v, i) => (i === 2 ? NEAR : v + ((b[i] - v) * (NEAR - a[2])) / (b[2] - a[2]))))
  }
  return cut.map((p) => [p[0] / p[2], p[1] / p[2], 1 / p[2], p[3], p[4]])
}

// Antes de dibujar los triángulos de un objeto se llevan sus vértices a la pantalla y se mide cada puñado de triángulos seguidos: el que no toca la franja que
// se dibuja, o ya tiene algo delante, se salta entero. De los demás se apuntan los triángulos que pisan el centro de algún punto: en una malla densa, uno de cada muchos.

/** De cuántos triángulos es un puñado, y los números que se apuntan de cada uno: x0, y0, x1, y1, su mayor cercanía y cuántos pisan algún punto. */
export const TUFT = 128, SPAN = 6
type Shape = Pick<TriBuffers, "corner" | "vert">
/** Lleva a la pantalla los vértices de `from` a `to`: x, y y cercanía de cada uno, en S desde el puesto `at`. La cercanía es NaN en los que quedan detrás del ojo. */
function place(l: Lens, P: ArrayLike<number>, S: Float64Array, at: number, from: number, to: number): void {
  const m = l.m, persp = l.persp
  for (let i = from * 3, o = (at + from) * 3; i < to * 3; i += 3, o += 3) {
    const x = P[i], y = P[i + 1], z = P[i + 2]
    const w = persp ? m[12] * x + m[13] * y + m[14] * z + m[15] : 1
    if (w <= NEAR) {
      S[o + 2] = NaN
      continue
    }
    S[o] = (m[0] * x + m[1] * y + m[2] * z + m[3]) / w
    S[o + 1] = (m[4] * x + m[5] * y + m[6] * z + m[7]) / w
    S[o + 2] = persp ? 1 / w : m[8] * x + m[9] * y + m[10] * z + m[11]
  }
}
/** Mide los puñados de `from` a `to` (en `spans`, desde el puesto `first`), contando solo los triángulos que caen en la pantalla, y apunta en `marks` cuáles pisan algún punto y entre qué franjas. */
function measure(l: Lens, P: ArrayLike<number>, { corner: C, vert: V }: Shape, S: Float64Array, at: number, W: number, H: number, spans: Float64Array, marks: Uint32Array, first: number, from: number, to: number): void {
  const high = highOf(H)
  for (let k = from; k < to; k++) {
    const start = k * 3 * TUFT, put = (first + k) * TUFT
    let n = 0, x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, near = -Infinity
    for (let c = start, end = Math.min(C.length, c + 3 * TUFT); c < end; c += 3) {
      const a = (at + V[C[c]]) * 3, b = (at + V[C[c + 1]]) * 3, d = (at + V[C[c + 2]]) * 3, za = S[a + 2], zb = S[b + 2], zd = S[d + 2]
      if (za !== za || zb !== zb || zd !== zd) {
        if (za === za || zb === zb || zd === zd) for (const p of ahead(l, P, V[C[c]], V[C[c + 1]], V[C[c + 2]])) {
          x0 = Math.min(x0, Math.max(0, p[0]))
          x1 = Math.max(x1, Math.min(W, p[0]))
          y0 = Math.min(y0, Math.max(0, p[1]))
          y1 = Math.max(y1, Math.min(H, p[1]))
          near = Infinity
          marks[put + n] = (c - start) / 3 | (255 << 16)
        }
        if (za === za || zb === zb || zd === zd) n++
        continue
      }
      const xa = S[a], ya = S[a + 1], xb = S[b], yb = S[b + 1], xd = S[d], yd = S[d + 1]
      const lx = xa < xb ? (xa < xd ? xa : xd) : xb < xd ? xb : xd, hx = xa > xb ? (xa > xd ? xa : xd) : xb > xd ? xb : xd
      const ly = ya < yb ? (ya < yd ? ya : yd) : yb < yd ? yb : yd, hy = ya > yb ? (ya > yd ? ya : yd) : yb > yd ? yb : yd
      if (hx < 0 || hy < 0 || lx > W || ly > H) continue
      if (lx < x0) x0 = lx
      if (hx > x1) x1 = hx
      if (ly < y0) y0 = ly
      if (hy > y1) y1 = hy
      if (za > near) near = za
      if (zb > near) near = zb
      if (zd > near) near = zd
      // Con las mismas cuentas que `fill`: lo que él descartaría de entrada
      const top = Math.ceil(ly - 0.500001), low = Math.floor(hy - 0.499999)
      if (Math.ceil(lx - 0.500001) <= Math.floor(hx - 0.499999) && top <= low) marks[put + n++] = (c - start) / 3 | ((top > 0 ? (top / high) | 0 : 0) << 8) | (Math.min(255, (low / high) | 0) << 16)
    }
    const o = (first + k) * SPAN
    spans[o] = x0
    spans[o + 1] = y0
    spans[o + 2] = x1
    spans[o + 3] = y1
    spans[o + 4] = near
    spans[o + 5] = n
  }
}
/** ¿Tienen ya algo más cerca todos los puntos de la franja que toca un puñado? Si no es así, casi siempre se sabe con mirar los primeros. */
function hidden({ W, depth, from, to, ties, slack }: Seen, spans: Float64Array, o: number, persp: boolean): boolean {
  const near = spans[o + 4]
  let i0 = Math.ceil(spans[o] - 0.51), i1 = Math.floor(spans[o + 2] - 0.49), j0 = Math.ceil(spans[o + 1] - 0.51), j1 = Math.floor(spans[o + 3] - 0.49)
  if (i0 < 0) i0 = 0
  if (i1 >= W) i1 = W - 1
  if (j0 < from) j0 = from
  if (j1 >= to) j1 = to - 1
  // Con holgura: lo que está casi en el mismo sitio hay que apuntarlo, no saltárselo
  const over = near + Math.abs(near) * 1e-6 + (ties ? (persp ? Math.abs(near) * slack : slack) * 2 : 0)
  for (let j = j0; j <= j1; j++) for (let i = j * W + i0, end = j * W + i1; i <= end; i++) if (!(depth[i] > over)) return false
  return true
}
/** Dibuja, en las filas que toquen, los puñados de un objeto ya medido. */
function drawTufts(g: Seen, id: number, l: Lens, P: ArrayLike<number>, { corner: C, vert: V }: Shape, S: Float64Array, at: number, spans: Float64Array, marks: Uint32Array, first: number, flipped: boolean, hole: Hole | null): void {
  const persp = l.persp, high = highOf(g.H), b0 = (g.from / high) | 0, b1 = ((g.to - 1) / high) | 0
  for (let k = 0, o = first * SPAN, count = tuftsIn({ corner: C, vert: V }); k < count; k++, o += SPAN) {
    if (!spans[o + 5] || !(spans[o + 3] >= g.from && spans[o + 1] <= g.to) || hidden(g, spans, o, persp)) continue
    for (let m = (first + k) * TUFT, end = m + spans[o + 5]; m < end; m++) {
      const mark = marks[m]
      if (((mark >> 8) & 255) > b1 || ((mark >> 16) & 255) < b0) continue
      const c = (k * TUFT + (mark & 255)) * 3
      const a = (at + V[C[c]]) * 3, b = (at + V[C[c + 1]]) * 3, d = (at + V[C[c + 2]]) * 3, za = S[a + 2], zb = S[b + 2], zd = S[d + 2]
      if (za === za && zb === zb && zd === zd) fill(g, id, c / 3, flipped, persp, hole, S[a], S[a + 1], za, S[b], S[b + 1], zb, S[d], S[d + 1], zd)
      else if (za === za || zb === zb || zd === zd) {
        const s = ahead(l, P, V[C[c]], V[C[c + 1]], V[C[c + 2]])
        for (let k = 1; k + 1 < s.length; k++) fill(g, id, c / 3, flipped, true, hole, s[0][0], s[0][1], s[0][2], s[k][0], s[k][1], s[k][2], s[k + 1][0], s[k + 1][1], s[k + 1][2], [s[0][3], s[0][4], s[k][3], s[k][4], s[k + 1][3], s[k + 1][4]])
      }
    }
  }
}
export const tuftsIn = (tri: Shape): number => Math.ceil(tri.corner.length / 3 / TUFT)
/** Lo que ocupan en la pantalla `count` puñados, o null si nada. */
export function extentOf(spans: Float64Array, first: number, count: number): Extent | null {
  const e: Extent = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity, near: -Infinity }
  for (let o = first * SPAN, end = o + count * SPAN; o < end; o += SPAN) {
    if (spans[o] < e.x0) e.x0 = spans[o]
    if (spans[o + 1] < e.y0) e.y0 = spans[o + 1]
    if (spans[o + 2] > e.x1) e.x1 = spans[o + 2]
    if (spans[o + 3] > e.y1) e.y1 = spans[o + 3]
    if (spans[o + 4] > e.near) e.near = spans[o + 4]
  }
  return e.x0 <= e.x1 ? e : null
}
/** Dibuja un objeto suelto, triángulo a triángulo. `P`: los vértices de su malla. Devuelve lo que ocupa de la pantalla, o null si nada. */
export function drawFlat(g: Seen, id: number, l: Lens, P: ArrayLike<number>, tri: Shape, flipped: boolean, hole: Hole | null): Extent | null {
  const n = tuftsIn(tri), S = new Float64Array(P.length), spans = new Float64Array(n * SPAN), marks = new Uint32Array(n * TUFT)
  place(l, P, S, 0, 0, P.length / 3)
  measure(l, P, tri, S, 0, g.W, g.H, spans, marks, 0, 0, n)
  drawTufts(g, id, l, P, tri, S, 0, spans, marks, 0, flipped, hole)
  return extentOf(spans, 0, n)
}

const NODES = new Int32Array(256)
/** Dibuja un objeto entero dentro de la pantalla y delante del ojo bajando por el árbol de sus triángulos. */
export function drawTree(g: Seen, id: number, l: Lens, { P, corner: C }: Pick<TriBuffers, "P" | "corner">, tree: Tree, flipped: boolean, hole: Hole | null): void {
  const nf = tree.nodesF, ni = tree.nodesI, order = tree.order, persp = l.persp, { W, from, to, depth } = g
  const [a0, a1, a2, a3, b0, b1, b2, b3, c0, c1, c2, c3, d0, d1, d2, d3] = l.m
  const A0 = Math.abs(a0), A1 = Math.abs(a1), A2 = Math.abs(a2), B0 = Math.abs(b0), B1 = Math.abs(b1), B2 = Math.abs(b2)
  // Hacia dónde crece la cercanía: en ortográfica su fila; en perspectiva, contra w
  const n0 = persp ? -d0 : c0, n1 = persp ? -d1 : c1, n2 = persp ? -d2 : c2, N0 = Math.abs(n0), N1 = Math.abs(n1), N2 = Math.abs(n2)
  let sp = 0
  NODES[sp++] = 0
  while (sp) {
    const o = NODES[--sp] * 8
    const cx = (nf[o] + nf[o + 3]) / 2, cy = (nf[o + 1] + nf[o + 4]) / 2, cz = (nf[o + 2] + nf[o + 5]) / 2
    const ex = nf[o + 3] - cx, ey = nf[o + 4] - cy, ez = nf[o + 5] - cz
    const X = a0 * cx + a1 * cy + a2 * cz + a3, rx = A0 * ex + A1 * ey + A2 * ez, Y = b0 * cx + b1 * cy + b2 * cz + b3, ry = B0 * ex + B1 * ey + B2 * ez
    const rn = N0 * ex + N1 * ey + N2 * ez
    let x0 = X - rx, x1 = X + rx, y0 = Y - ry, y1 = Y + ry, near: number
    if (persp) {
      const w = d0 * cx + d1 * cy + d2 * cz + d3, lo = w - rn, hi = w + rn
      x0 /= x0 > 0 ? hi : lo
      x1 /= x1 > 0 ? lo : hi
      y0 /= y0 > 0 ? hi : lo
      y1 /= y1 > 0 ? lo : hi
      near = 1 / lo
    } else near = c0 * cx + c1 * cy + c2 * cz + c3 + rn
    let i0 = Math.ceil(x0 - 0.50001), i1 = Math.floor(x1 - 0.49999), j0 = Math.ceil(y0 - 0.50001), j1 = Math.floor(y1 - 0.49999)
    if (i0 < 0) i0 = 0
    if (j0 < from) j0 = from
    if (i1 >= W) i1 = W - 1
    if (j1 >= to) j1 = to - 1
    if (i0 > i1 || j0 > j1) continue
    if ((i1 - i0 + 1) * (j1 - j0 + 1) <= 16) {
      // Lo que ocupa pocos puntos: ¿tienen ya todos algo más cerca?
      let hidden = true
      for (let j = j0; hidden && j <= j1; j++) for (let i = j * W + i0, end = j * W + i1; i <= end; i++)
        if (depth[i] < near) {
          hidden = false
          break
        }
      if (hidden) continue
    }
    const a = ni[o + 6], n = ni[o + 7]
    if (n > 0) {
      for (let i = a; i < a + n; i++) {
        const t = order[i], p = C[t * 3] * 3, q = C[t * 3 + 1] * 3, s = C[t * 3 + 2] * 3
        const px = P[p], py = P[p + 1], pz = P[p + 2], qx = P[q], qy = P[q + 1], qz = P[q + 2], sx = P[s], sy = P[s + 1], sz = P[s + 2]
        const x0 = a0 * px + a1 * py + a2 * pz + a3, y0 = b0 * px + b1 * py + b2 * pz + b3, x1 = a0 * qx + a1 * qy + a2 * qz + a3, y1 = b0 * qx + b1 * qy + b2 * qz + b3, x2 = a0 * sx + a1 * sy + a2 * sz + a3, y2 = b0 * sx + b1 * sy + b2 * sz + b3
        if (persp) {
          const k0 = 1 / (d0 * px + d1 * py + d2 * pz + d3), k1 = 1 / (d0 * qx + d1 * qy + d2 * qz + d3), k2 = 1 / (d0 * sx + d1 * sy + d2 * sz + d3)
          fill(g, id, t, flipped, true, hole, x0 * k0, y0 * k0, k0, x1 * k1, y1 * k1, k1, x2 * k2, y2 * k2, k2)
        } else fill(g, id, t, flipped, false, hole, x0, y0, c0 * px + c1 * py + c2 * pz + c3, x1, y1, c0 * qx + c1 * qy + c2 * qz + c3, x2, y2, c0 * sx + c1 * sy + c2 * sz + c3)
      }
    } else if (a > 0 && sp < 254) {
      // Primero el hijo más cercano: así lo de detrás se salta
      const p = a * 8, q = p + 8
      const near = n0 * (nf[p] + nf[p + 3] - nf[q] - nf[q + 3]) + n1 * (nf[p + 1] + nf[p + 4] - nf[q + 1] - nf[q + 4]) + n2 * (nf[p + 2] + nf[p + 5] - nf[q + 2] - nf[q + 5])
      NODES[sp++] = near > 0 ? a + 1 : a
      NODES[sp++] = near > 0 ? a : a + 1
    }
  }
}

/** Un objeto por dibujar. `id`: su número en la imagen. */
export type Body = {
  id: number
  /** La lente vista desde sus ejes. */
  m: Float64Array
  flipped: boolean
  /** Los vértices de su malla y sus triángulos. */
  P: ArrayLike<number>
  tri: Pick<TriBuffers, "P" | "corner" | "vert">
  /** Su árbol, si conviene dibujarlo por él: tiene que caber entero en la pantalla. */
  tree: Tree | null
  /** Si no, desde qué puesto van sus vértices en `S` y sus puñados en `spans`. */
  at: number
  first: number
  /** Entre qué filas puede estar. */
  y0: number
  y1: number
  /** Por dónde se ve lo de detrás. */
  coat: Coat | null
  pierced?: Hole | null
}
export type Scene = Pick<Seen, "W" | "H" | "depth" | "who" | "tri" | "bary" | "slack"> & {
  persp: boolean
  /** De delante a atrás. */
  bodies: Body[]
  /** Trozos de trabajo para antes de dibujar, de tres en tres: qué objeto y desde qué vértice o puñado hasta cuál. */
  places: Int32Array
  tufts: Int32Array
  S: Float64Array
  spans: Float64Array
  /** De cada puñado, qué triángulos suyos pisan algún punto (cuál es, y la primera y la última franja que toca: un byte cada cosa). */
  marks: Uint32Array
  /** Por franja, quién se pelea con quién (Seen.ties), con cuántos números hay delante; null si no se pide. */
  ties: Float64Array | null
  /** Por objeto (por su número), 1 si se ve algo suyo. */
  shows: Uint8Array
  step: Int32Array
}
/** En cuántas franjas se parte la imagen, y cuántos números de `ties` caben en cada una. */
export const BANDS = 32, TIES = 1 << 15
/** Cuántas filas tiene cada una. */
const highOf = (H: number): number => Math.ceil(H / BANDS)
/** Lo primero: los vértices, a la pantalla. */
function placeAll({ bodies, places, S, persp }: Scene, first: number, last: number): void {
  for (let k = first * 3; k < last * 3; k += 3) {
    const b = bodies[places[k]]
    place({ m: b.m, persp }, b.P, S, b.at, places[k + 1], places[k + 2])
  }
}
/** Después, a medir los puñados. */
function measureAll({ bodies, tufts, S, spans, marks, persp, W, H }: Scene, first: number, last: number): void {
  for (let k = first * 3; k < last * 3; k += 3) {
    const b = bodies[tufts[k]]
    measure({ m: b.m, persp }, b.P, b.tri, S, b.at, W, H, spans, marks, b.first, tufts[k + 1], tufts[k + 2])
  }
}
/** Los tres pasos de dibujar una escena: cuál toca lo dice `scene.step`. Es una sola cuenta para no mandar tres veces a los hilos lo que hay que dibujar. */
export const STEPS = [placeAll, measureAll, drawBands] as const
export const drawStep = (s: Scene, first: number, last: number): void => STEPS[s.step[0]](s, first, last)
/** Y qué se ve en cada punto de unas cuantas franjas. */
function drawBands(s: Scene, first: number, last: number): void {
  const { W, H, bodies, persp } = s, high = highOf(H), g: Seen = { ...s, from: 0, to: 0, ties: null }
  for (let k = first; k < last; k++) {
    const band = fromMiddle(k, BANDS), ties: number[] = []
    g.from = Math.min(H, band * high)
    g.to = Math.min(H, g.from + high)
    if (s.ties) (g.ties = ties), (s.ties[band * TIES] = 0)
    // En una imagen baja sobran franjas
    if (g.from === g.to) continue
    s.depth.fill(-Infinity, g.from * W, g.to * W)
    s.who.fill(0, g.from * W, g.to * W)
    for (const b of bodies) {
      if (b.y1 < g.from || b.y0 > g.to) continue
      const l: Lens = { m: b.m, persp }, cut = b.coat && holeIn(b.coat), more = b.pierced, hole = cut && more ? (t: number, a: number, c: number): boolean => more(t, a, c) || cut(t, a, c) : cut ?? more ?? null
      if (b.tree) drawTree(g, b.id, l, b.tri, b.tree, b.flipped, hole)
      else drawTufts(g, b.id, l, b.P, b.tri, s.S, b.at, s.spans, s.marks, b.first, b.flipped, hole)
    }
    if (s.ties) {
      const n = Math.min(ties.length, TIES - 4), to = band * TIES
      s.ties[to] = n
      for (let i = 0; i < n; i++) s.ties[to + 1 + i] = ties[i]
    }
    for (let i = g.from * W, end = g.to * W; i < end; i++) s.shows[s.who[i]] = 1
  }
}

/** Lo que ocupa en pantalla, sin holgura, una malla que está entera delante del ojo. */
export function onScreen(l: Lens, P: ArrayLike<number> & object): Extent {
  const m = l.m
  /** Lo más lejos que llega s · fila / w. En perspectiva es un cociente: se prueba, se mira quién gana con ese valor, y se repite. */
  const side = (r: number, s: number): number => {
    let best = -Infinity
    for (let n = 0; n < 16; n++) {
      const k = n && l.persp ? best : 0
      const i = extreme(P, s * m[r] - k * m[12], s * m[r + 1] - k * m[13], s * m[r + 2] - k * m[14])
      const v = (s * (m[r] * P[i] + m[r + 1] * P[i + 1] + m[r + 2] * P[i + 2] + m[r + 3])) / (l.persp ? m[12] * P[i] + m[13] * P[i + 1] + m[14] * P[i + 2] + m[15] : 1)
      if (!(v > best + 1e-9)) break
      best = v
    }
    return best
  }
  return { x0: -side(0, -1), x1: side(0, 1), y0: -side(4, -1), y1: side(4, 1), near: 0 }
}

/** ¿Refleja la matriz? (vuelve los triángulos del revés) */
export const flips = (world: Mat4): boolean => m4.det3(world) < 0
