// Quitar un fondo de color (verde o azul): qué tapa cada punto, el color sin lo que le ha teñido el fondo, y los bordes finos (pelo, humo, vidrio) con su
// transparencia de verdad y no con un corte.

import { room, share } from "../side/pool.ts"
import { clamp01 } from "./image.ts"
import { filledIn, soften } from "./spread.ts"

type Pic = { w: number; h: number; d: Float32Array }
export type Keying = { a: Pic; b: Pic; /** El color del fondo, en luz. */ screen: readonly number[]; /** Qué canal manda: 1 verde, 2 azul, 0 rojo. */ main: number; low: number; high: number; spill: number; /** El fondo solo, sin lo que tapa, punto a punto: un ciclorama nunca está igual de alumbrado entero. */ plate: Pic; /** Lo que se recorta, estirado hacia fuera: de qué color es lo que hay en un borde a medias. */ fore: Pic }

/** Cuánto le sobra al canal del fondo respecto a los otros dos: en el fondo, mucho; en lo demás, nada o menos. */
const excess = (c: ArrayLike<number>, o: number, m: number): number => { const p = c[o + ((m + 1) % 3)], q = c[o + ((m + 2) % 3)]; return c[o + m] - (Math.max(p, q) * 0.7 + Math.min(p, q) * 0.3) }

export function keyRows({ a, b, main, low, high, spill, plate, fore }: Keying, from: number, to: number): void {
  const { w, d } = a, S = plate.d, F = fore.d, p = (main + 1) % 3, q = (main + 2) % 3
  for (let i = from * w * 4, end = to * w * 4; i < end; i += 4) {
    // Qué parte del fondo se ve aquí, según lo que sobra de su color; y se estira para que el fondo quede limpio y lo macizo, entero
    const E = excess(d, i, main), top = Math.max(1e-6, excess(S, i, main)), plain = clamp01(E / top), own = Math.min(0, excess(F, i, main))
    // Si es una mezcla del fondo y de lo que hay al lado, de los dos se saca cuánto de cada uno. Si no cae entre los dos (un pelo oscuro delante de la piel), solo del fondo
    const t = clamp01((E - own) / (top - own)), off = Math.abs(d[i] - S[i] * t - F[i] * (1 - t)) + Math.abs(d[i + 1] - S[i + 1] * t - F[i + 1] * (1 - t)) + Math.abs(d[i + 2] - S[i + 2] * t - F[i + 2] * (1 - t)), size = S[i] + S[i + 1] + S[i + 2] + F[i] + F[i + 1] + F[i + 2]
    const trust = 1 - clamp01((off / Math.max(1e-6, size) - 0.015) / 0.05), seen = plain + (t - plain) * trust, cover = clamp01((1 - seen - low) / Math.max(1e-3, high - low)) * d[i + 3], back = Math.min(1, seen) * d[i + 3]
    // Se quita la luz del fondo que pasa por ese punto, y lo que quede de su tinte
    let r = d[i] - S[i] * back, g = d[i + 1] - S[i + 1] * back, l = d[i + 2] - S[i + 2] * back
    const c = [r > 0 ? r : 0, g > 0 ? g : 0, l > 0 ? l : 0], most = (c[p] + c[q]) / 2 + Math.max(0, Math.max(c[p], c[q]) - (c[p] + c[q]) / 2) * 0.4, over = c[main] - most
    if (over > 0 && spill > 0) { c[main] -= over * spill; c[p] += over * spill * 0.25; c[q] += over * spill * 0.25 }
    r = c[0]; g = c[1]; l = c[2]
    // Nada puede dar más luz de la que cabe en lo que tapa, salvo que ya la diera
    const k = cover > 1e-4 ? 1 : 0
    b.d[i] = r * k; b.d[i + 1] = g * k; b.d[i + 2] = l * k; b.d[i + 3] = cover
  }
}
/** El color del fondo, si no se dice: el que más se repite de entre los más verdes (o más azules) de la imagen, mirado en los bordes y por dentro. */
export function screenOf(a: Pic): { screen: number[]; main: number; share: number } {
  const { d } = a, step = Math.max(1, Math.floor(d.length / 4 / 200_000)) * 4, best = [0, 1, 2].map((m) => {
    const v: { e: number; o: number }[] = []
    for (let o = 0; o < d.length; o += step) { const e = excess(d, o, m); if (e > 0.02) v.push({ e, o }) }
    return v
  }), n = d.length / step, main = best[1].length >= best[2].length ? 1 : 2, list = best[main].sort((x, y) => x.e - y.e)
  if (list.length < n * 0.02) return { screen: [0, 0, 0], main, share: list.length / n }
  // El de en medio de la mitad más pura: ni las sombras del fondo ni sus reflejos
  const some = list.slice(Math.floor(list.length * 0.5), Math.ceil(list.length * 0.95)), mid = (c: number): number => some.map(({ o }) => d[o + c]).sort((x, y) => x - y)[some.length >> 1]
  return { screen: [mid(0), mid(1), mid(2)], main, share: list.length / n }
}
export type Bare = { a: Pic; out: Pic; screen: readonly number[]; main: number }
/** Los puntos que son fondo sin duda, con su color; los demás, sin peso, para rellenarlos con lo de alrededor. */
export function bareRows({ a, out, screen, main }: Bare, from: number, to: number): void {
  const full = Math.max(1e-6, excess(screen, 0, main)), { w, h, d } = a, sure = (x: number, y: number): boolean => { const o = (Math.min(h - 1, Math.max(0, y)) * w + Math.min(w - 1, Math.max(0, x))) * 4, e = excess(d, o, main) / full, L = (d[o] + d[o + 1] + d[o + 2]) / Math.max(1e-6, screen[0] + screen[1] + screen[2]); return e > 0.55 && Math.abs(e / Math.max(1e-3, L) - 1) < 0.12 }
  for (let y = from; y < to; y++) for (let x = 0; x < w; x++) {
    const o = (y * w + x) * 4, k = sure(x, y) && sure(x - 3, y) && sure(x + 3, y) && sure(x, y - 3) && sure(x, y + 3) ? 1 : 0
    out.d[o] = d[o] * k; out.d[o + 1] = d[o + 1] * k; out.d[o + 2] = d[o + 2] * k; out.d[o + 3] = k
  }
}
/** Lo que no es fondo sin duda, con su color, para estirarlo hacia los bordes. */
export function foreRows({ a, out, plate, main }: { a: Pic; out: Pic; plate: Pic; main: number }, from: number, to: number): void {
  // Un poco hacia dentro: en un borde borroso, lo primero que parece macizo aún lleva fondo
  const { w, h, d } = a, r = Math.max(2, Math.round(h / 100)), solid = (x: number, y: number): boolean => { const o = (Math.min(h - 1, Math.max(0, y)) * w + Math.min(w - 1, Math.max(0, x))) * 4; return excess(d, o, main) < 0.04 * excess(plate.d, o, main) }
  for (let y = from; y < to; y++) for (let x = 0; x < w; x++) {
    const o = (y * w + x) * 4, k = solid(x, y) && solid(x - r, y) && solid(x + r, y) && solid(x, y - r) && solid(x, y + r) ? 1 : 0
    out.d[o] = d[o] * k; out.d[o + 1] = d[o + 1] * k; out.d[o + 2] = d[o + 2] * k; out.d[o + 3] = k
  }
}
export function foreOf(a: Pic, plate: Pic, main: number): Pic {
  const out = { w: a.w, h: a.h, d: room(Float32Array, a.d.length, false) }
  share("foreRows", foreRows, { a, out, plate, main }, a.h)
  return filledIn(out)
}
/** El fondo limpio, sacado de la propia imagen. */
export function plateOf(a: Pic, screen: readonly number[], main: number): Pic {
  const out = { w: a.w, h: a.h, d: room(Float32Array, a.d.length, false) }
  share("bareRows", bareRows, { a, out, screen, main }, a.h)
  // Si no hay de dónde sacarlo, el color dicho
  let some = 0
  for (let i = 3; i < out.d.length; i += 4) some += out.d[i]
  if (some < out.d.length / 4 / 500) { for (let i = 0; i < out.d.length; i += 4) { out.d[i] = screen[0]; out.d[i + 1] = screen[1]; out.d[i + 2] = screen[2]; out.d[i + 3] = 1 } return out }
  // Se suaviza: el ruido de la cámara no es del fondo
  const full = filledIn(out)
  return soften(full, Math.max(1, a.h / 200))
}
export function keyed(a: Pic, k: Omit<Keying, "a" | "b">): Pic {
  const b = { w: a.w, h: a.h, d: room(Float32Array, a.d.length, false) }
  share("keyRows", keyRows, { a, b, ...k }, a.h)
  return b
}
