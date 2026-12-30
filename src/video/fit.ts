// Una imagen a otra medida, y una imagen puesta encima de otra: los planos que no miden lo mismo, la ventanita en una esquina, el logo, la pantalla de un móvil.

import { type Quad, type Warp, homography } from "../track/steady.ts"

/** Los pesos de una dirección: de cada punto de salida, desde cuál de entrada y cuánto de cada uno. Al encoger se promedia todo lo que cae en él; al agrandar, Mitchell. */
function weights(n: number, from: number, long: number, to: number): { at: Int32Array; w: Float32Array; k: number } {
  const scale = long / to, wide = 2 * Math.max(1, scale), k = Math.ceil(2 * wide) + 1, at = new Int32Array(to), w = new Float32Array(to * k)
  const kernel = (x: number): number => { const a = Math.abs(x); return a < 1 ? (7 * a * a * a - 12 * a * a + 16 / 3) / 6 : a < 2 ? ((-7 / 3) * a * a * a + 12 * a * a - 20 * a + 32 / 3) / 6 : 0 }
  for (let i = 0; i < to; i++) {
    const mid = from + (i + 0.5) * scale - 0.5, first = Math.ceil(mid - wide)
    at[i] = first
    let sum = 0
    for (let j = 0; j < k; j++) sum += w[i * k + j] = kernel((first + j - mid) / Math.max(1, scale))
    for (let j = 0; j < k; j++) w[i * k + j] /= sum
  }
  return { at, w, k }
}
/** Lleva una imagen a `W` × `H`. `box`: qué trozo de ella (izquierda, arriba, ancho, alto, en puntos suyos). Con opacidad, lo transparente no mancha los bordes. */
export function resize(px: ArrayLike<number>, w: number, h: number, ch: 3 | 4, W: number, H: number, [x0, y0, bw, bh]: readonly [number, number, number, number] = [0, 0, w, h]): Uint8Array {
  const X = weights(w, x0, bw, W), Y = weights(h, y0, bh, H), top = Math.max(0, Y.at[0]), end = Math.min(h, Y.at[H - 1] + Y.k), mid = new Float32Array((end - top) * W * ch), out = new Uint8Array(W * H * ch)
  for (let y = top; y < end; y++) for (let x = 0; x < W; x++) {
    const o = ((y - top) * W + x) * ch
    let r = 0, g = 0, b = 0, a = 0
    for (let j = 0; j < X.k; j++) {
      const q = X.w[x * X.k + j]
      if (q === 0) continue
      const s = X.at[x] + j, i = (y * w + (s < 0 ? 0 : s >= w ? w - 1 : s)) * ch, v = ch === 4 ? q * px[i + 3] : q
      r += v * px[i]
      g += v * px[i + 1]
      b += v * px[i + 2]
      a += v
    }
    mid[o] = r
    mid[o + 1] = g
    mid[o + 2] = b
    if (ch === 4) mid[o + 3] = a
  }
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let r = 0, g = 0, b = 0, a = 0
    for (let j = 0; j < Y.k; j++) {
      const q = Y.w[y * Y.k + j]
      if (q === 0) continue
      const s = Y.at[y] + j, i = ((s < top ? top : s >= end ? end - 1 : s) - top) * W * ch + x * ch
      r += q * mid[i]
      g += q * mid[i + 1]
      b += q * mid[i + 2]
      if (ch === 4) a += q * mid[i + 3]
    }
    const o = (y * W + x) * ch, k = ch === 4 ? (a > 0.5 ? 1 / a : 0) : 1
    out[o] = byte(r * k)
    out[o + 1] = byte(g * k)
    out[o + 2] = byte(b * k)
    if (ch === 4) out[o + 3] = byte(a)
  }
  return out
}
const byte = (v: number): number => (v <= 0 ? 0 : v >= 255 ? 255 : v + 0.5)

/** Cómo se lleva un plano a la medida de la película: llenarla y cortar lo que sobra, que quepa entero con negro alrededor, o estirarlo. */
export type Fit = "cover" | "contain" | "stretch"
export function fit(px: ArrayLike<number>, w: number, h: number, ch: 3 | 4, W: number, H: number, how: Fit): Uint8Array {
  const solid = ch === 4 ? onBlack(px, w * h) : px
  if (how === "stretch") return resize(solid, w, h, 3, W, H)
  const k = how === "cover" ? Math.max(W / w, H / h) : Math.min(W / w, H / h)
  if (how === "cover") return resize(solid, w, h, 3, W, H, [(w - W / k) / 2, (h - H / k) / 2, W / k, H / k])
  const iw = Math.max(1, Math.round(w * k)), ih = Math.max(1, Math.round(h * k)), small = resize(solid, w, h, 3, iw, ih), out = new Uint8Array(W * H * 3), x = (W - iw) >> 1, y = (H - ih) >> 1
  for (let r = 0; r < ih; r++) out.set(small.subarray(r * iw * 3, (r + 1) * iw * 3), ((r + y) * W + x) * 3)
  return out
}
function onBlack(px: ArrayLike<number>, n: number): Uint8Array {
  const out = new Uint8Array(n * 3)
  for (let i = 0; i < n; i++) { const a = px[i * 4 + 3] / 255; for (let c = 0; c < 3; c++) out[i * 3 + c] = byte(px[i * 4 + c] * a) }
  return out
}

/** Algo puesto encima: `box`, dónde (izquierda, arriba, ancho y alto, en puntos de la película); `round`, el radio de las esquinas; `edge`, un marco; `shade`, cuánta sombra echa. */
export type Laid = { box: readonly [number, number, number, number]; opacity: number; round: number; edge?: { width: number; color: readonly [number, number, number] }; shade: number }
/** La distancia al borde de un rectángulo de esquinas redondas: negativa, dentro. */
const beyond = (x: number, y: number, [l, t, w, h]: Laid["box"], r: number): number => { const a = Math.abs(x - l - w / 2) - w / 2 + r, b = Math.abs(y - t - h / 2) - h / 2 + r; return Math.min(Math.max(a, b), 0) + Math.hypot(Math.max(a, 0), Math.max(b, 0)) - r }
/** Pone una imagen (ya a su medida: `box` en puntos enteros) encima de otra. */
export function lay(out: Uint8Array, W: number, H: number, px: Uint8Array, ch: 3 | 4, { box, opacity, round, edge, shade }: Laid): void {
  const [l, t, w, h] = box, e = edge?.width ?? 0, soft = shade > 0 ? Math.max(3, 0.06 * Math.min(w, h)) : 0, out0 = e + 2 * soft + 2, frame: Laid["box"] = [l - e, t - e, w + 2 * e, h + 2 * e], R = round > 0 ? round + e : 0
  for (let y = Math.max(0, Math.floor(t - out0)); y < Math.min(H, t + h + out0 + soft); y++) for (let x = Math.max(0, Math.floor(l - out0)); x < Math.min(W, l + w + out0); x++) {
    const o = (y * W + x) * 3, cx = x + 0.5, cy = y + 0.5
    if (soft && ch === 3) {
      // La sombra, algo más abajo: por fuera se apaga como una campana
      const d = beyond(cx, cy - 0.5 * soft, frame, R), s = d <= -soft ? 1 : d >= 1.6 * soft ? 0 : 1 - smooth((d + soft) / (2.6 * soft)), k = 1 - s * shade * opacity
      for (let c = 0; c < 3; c++) out[o + c] *= k
    }
    if (e) { const k = Math.min(1, Math.max(0, 0.5 - beyond(cx, cy, frame, R))) * opacity; if (k > 0) for (let c = 0; c < 3; c++) out[o + c] += (edge!.color[c] - out[o + c]) * k }
    const X = x - l, Y = y - t
    if (X < 0 || Y < 0 || X >= w || Y >= h) continue
    const i = (Y * w + X) * ch, k = (ch === 4 ? px[i + 3] / 255 : 1) * opacity * (round > 0 ? Math.min(1, Math.max(0, 0.5 - beyond(cx, cy, box, round))) : 1)
    if (k > 0) for (let c = 0; c < 3; c++) out[o + c] = byte(out[o + c] + (px[i + c] - out[o + c]) * k)
  }
}
const smooth = (t: number): number => { const x = Math.min(1, Math.max(0, t)); return x * x * (3 - 2 * x) }

/** Un punto de una imagen, entre los dieciséis de alrededor (Catmull-Rom: no la ablanda). */
function crisp(px: ArrayLike<number>, w: number, h: number, ch: number, x: number, y: number, out: Float64Array): void {
  const x0 = Math.floor(x), y0 = Math.floor(y), u = x - x0, v = y - y0, wx = [((-0.5 * u + 1) * u - 0.5) * u, (1.5 * u - 2.5) * u * u + 1, ((-1.5 * u + 2) * u + 0.5) * u, (0.5 * u - 0.5) * u * u], wy = [((-0.5 * v + 1) * v - 0.5) * v, (1.5 * v - 2.5) * v * v + 1, ((-1.5 * v + 2) * v + 0.5) * v, (0.5 * v - 0.5) * v * v]
  out.fill(0)
  for (let j = 0; j < 4; j++) {
    const b = y0 + j - 1, row = (b < 0 ? 0 : b >= h ? h - 1 : b) * w
    for (let i = 0; i < 4; i++) { const a = x0 + i - 1, o = (row + (a < 0 ? 0 : a >= w ? w - 1 : a)) * ch, k = wx[i] * wy[j]; for (let c = 0; c < ch; c++) out[c] += k * px[o + c] }
  }
}
/** La imagen mirada desde otro sitio (corrida, girada, acercada): para quitarle el temblor. */
export function warped(px: ArrayLike<number>, w: number, h: number, ch: 3 | 4, [a, b, tx, ty]: Warp): Uint8Array {
  const out = new Uint8Array(w * h * ch), got = new Float64Array(ch)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const u = x + 0.5 - w / 2, v = y + 0.5 - h / 2, o = (y * w + x) * ch
    crisp(px, w, h, ch, a * u - b * v + tx * w + w / 2 - 0.5, b * u + a * v + ty * w + h / 2 - 0.5, got)
    for (let c = 0; c < ch; c++) out[o + c] = byte(got[c])
  }
  return out
}
/** Pone una imagen en cuatro esquinas (de 0 a 1, desde la de arriba a la izquierda y en el sentido del reloj), con su perspectiva. */
export function lean(out: Uint8Array, W: number, H: number, src: Uint8Array, sw: number, sh: number, ch: 3 | 4, quad: Quad, opacity: number): void {
  const q = quad.map(([x, y]) => [x * W, y * H] as const), back = homography(q, [[0, 0], [1, 0], [1, 1], [0, 1]], false)
  if (!back) return
  // Primero, a la medida a la que se va a ver: si no, una pantalla pequeña saldría a puntos
  const side = (i: number): number => Math.hypot(q[i][0] - q[(i + 1) % 4][0], q[i][1] - q[(i + 1) % 4][1]), w = Math.max(2, Math.min(sw, Math.round(Math.max(side(0), side(2))))), h = Math.max(2, Math.min(sh, Math.round(Math.max(side(1), side(3))))), px = w === sw && h === sh ? src : resize(src, sw, sh, ch, w, h), got = new Float64Array(ch)
  const round = Math.sign(q.reduce((s, [x, y], i) => s + x * q[(i + 1) % 4][1] - q[(i + 1) % 4][0] * y, 0)) || 1, edges = q.map(([x, y], i) => { const [c, d] = q[(i + 1) % 4], l = Math.hypot(c - x, d - y) || 1; return [(-round * (d - y)) / l, (round * (c - x)) / l, x, y] })
  for (let y = Math.max(0, Math.floor(Math.min(...q.map((p) => p[1])) - 1)); y < Math.min(H, Math.max(...q.map((p) => p[1])) + 1); y++) for (let x = Math.max(0, Math.floor(Math.min(...q.map((p) => p[0])) - 1)); x < Math.min(W, Math.max(...q.map((p) => p[0])) + 1); x++) {
    // Lo que falta para el borde más cercano, en puntos: el canto, a medias
    let near = Infinity
    for (const [nx, ny, ex, ey] of edges) near = Math.min(near, nx * (x + 0.5 - ex) + ny * (y + 0.5 - ey))
    if (near <= -0.5) continue
    const X = x + 0.5, Y = y + 0.5, z = back[6] * X + back[7] * Y + 1
    crisp(px, w, h, ch, ((back[0] * X + back[1] * Y + back[2]) / z) * w - 0.5, ((back[3] * X + back[4] * Y + back[5]) / z) * h - 0.5, got)
    const o = (y * W + x) * 3, k = Math.min(1, near + 0.5) * opacity * (ch === 4 ? Math.min(1, Math.max(0, got[3] / 255)) : 1)
    for (let c = 0; c < 3; c++) out[o + c] = byte(out[o + c] + (got[c] - out[o + c]) * k)
  }
}
