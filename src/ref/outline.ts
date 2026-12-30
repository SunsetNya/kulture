// El borde del sujeto, más fino que un píxel. Un píxel del canto mezcla sujeto y fondo: según cuánto tiene de cada uno se
// sabe por dónde pasa el borde de verdad. De ahí salen las medidas y los contornos que se convierten en geometría.

import type { Picture } from "./picture.ts"

/** Qué parte de cada píxel es sujeto, de 0 a 1. Solo se mira junto al borde de lo ya recortado. */
export function coverOf(p: Picture, mask: Uint8Array): Float32Array {
  const { w, h, rgb } = p, out = Float32Array.from(mask), R = 4, edge = new Uint8Array(w * h)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x, v = mask[i]
    if ((x > 0 && mask[i - 1] !== v) || (x < w - 1 && mask[i + 1] !== v) || (y > 0 && mask[i - w] !== v) || (y < h - 1 && mask[i + w] !== v)) edge[i] = 1
  }
  const F = [0, 0, 0], B = [0, 0, 0]
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x
    if (!edge[i]) continue
    // Los colores de cada lado, tomados cerca pero ya fuera de la mezcla
    let nf = 0, nb = 0, vf = 0, vb = 0
    F[0] = F[1] = F[2] = B[0] = B[1] = B[2] = 0
    for (let dy = -R; dy <= R; dy++) for (let dx = -R; dx <= R; dx++) {
      const X = x + dx, Y = y + dy, d = dx * dx + dy * dy
      if (d > R * R || X < 0 || Y < 0 || X >= w || Y >= h) continue
      const j = Y * w + X
      if (edge[j]) continue
      const k = 1 / (1 + d), c = mask[j] ? F : B
      if (mask[j]) nf += k
      else nb += k
      for (let q = 0; q < 3; q++) {
        const v = rgb[j * 3 + q]
        c[q] += k * v
        if (mask[j]) vf += k * v * v
        else vb += k * v * v
      }
    }
    if (nf < 0.1 || nb < 0.1) continue
    let across = 0, along = 0
    for (let q = 0; q < 3; q++) {
      vf -= F[q] * F[q] / nf
      vb -= B[q] * B[q] / nb
      F[q] /= nf
      B[q] /= nb
      across += (F[q] - B[q]) ** 2
      along += (F[q] - B[q]) * (rgb[i * 3 + q] - B[q])
    }
    // Si los dos lados se parecen, o cada uno tiene su dibujo, la mezcla no dice nada
    if (across < 4e-5 || across < 3 * (vf / nf + vb / nb)) continue
    out[i] = Math.min(1, Math.max(0, along / across))
  }
  return out
}

export type Loop = { /** En píxeles, con el centro del primer píxel en 0.5. */ points: [number, number][]; /** Con signo: positiva la de fuera, negativa la de un agujero. */ area: number }
/** Los contornos de una cobertura por donde vale la mitad, cerrados y con sus puntos entre píxel y píxel. De mayor a menor. */
export function outlinesOf(cover: ArrayLike<number>, w: number, h: number): Loop[] {
  const at = (x: number, y: number): number => (x < 0 || y < 0 || x >= w || y >= h ? 0 : cover[y * w + x]), W = w + 2
  // Cada lado de celda tiene un número: los de a lo ancho, pares; los de a lo alto, impares
  const flat = (x: number, y: number): number => 2 * ((y + 1) * W + x + 1), tall = (x: number, y: number): number => flat(x, y) + 1, next = new Map<number, number>()
  const spot = (id: number): [number, number] => {
    const n = id >> 1, x = (n % W) - 1, y = Math.floor(n / W) - 1, a = at(x, y), b = id & 1 ? at(x, y + 1) : at(x + 1, y), t = Math.min(0.999, Math.max(0.001, (a - 0.5) / (a - b)))
    return id & 1 ? [x + 0.5, y + 0.5 + t] : [x + 0.5 + t, y + 0.5]
  }
  for (let y = -1; y < h; y++) for (let x = -1; x < w; x++) {
    const a = at(x, y) >= 0.5, b = at(x + 1, y) >= 0.5, c = at(x + 1, y + 1) >= 0.5, d = at(x, y + 1) >= 0.5
    if (a === b && b === c && c === d) continue
    const top = flat(x, y), right = tall(x + 1, y), bottom = flat(x, y + 1), left = tall(x, y), go = (from: number, to: number): void => void next.set(from, to)
    // Con lo de dentro siempre al mismo lado
    const code = (a ? 1 : 0) | (b ? 2 : 0) | (c ? 4 : 0) | (d ? 8 : 0), full = code === 5 || code === 10 ? at(x, y) + at(x + 1, y) + at(x + 1, y + 1) + at(x, y + 1) >= 2 : false
    if (code === 1) go(left, top)
    else if (code === 2) go(top, right)
    else if (code === 4) go(right, bottom)
    else if (code === 8) go(bottom, left)
    else if (code === 3) go(left, right)
    else if (code === 6) go(top, bottom)
    else if (code === 12) go(right, left)
    else if (code === 9) go(bottom, top)
    else if (code === 14) go(top, left)
    else if (code === 13) go(right, top)
    else if (code === 11) go(bottom, right)
    else if (code === 7) go(left, bottom)
    else if (code === 5) full ? (go(right, top), go(left, bottom)) : (go(left, top), go(right, bottom))
    else full ? (go(top, left), go(bottom, right)) : (go(top, right), go(bottom, left))
  }
  const out: Loop[] = []
  for (const start of [...next.keys()]) {
    if (!next.has(start)) continue
    const points: [number, number][] = []
    let id = start
    while (next.has(id)) {
      points.push(spot(id))
      const to = next.get(id)!
      next.delete(id)
      id = to
    }
    let area = 0
    for (let i = 0; i < points.length; i++) {
      const [x0, y0] = points[i], [x1, y1] = points[(i + 1) % points.length]
      area += (x0 * y1 - x1 * y0) / 2
    }
    if (points.length > 2) out.push({ points, area })
  }
  // En la imagen la Y va hacia abajo: así los de fuera salen positivos
  return out.sort((a, b) => Math.abs(b.area) - Math.abs(a.area))
}

/** El mismo contorno con menos puntos: ninguno de los que se quitan quedaba a más de `off` del trazo. */
export function simplified(points: [number, number][], off: number, closed = true): [number, number][] {
  if (points.length < 4) return points
  const keep = new Uint8Array(points.length), far = (i: number, a: number, b: number): number => {
    const [x0, y0] = points[a], [x1, y1] = points[b], dx = x1 - x0, dy = y1 - y0, l = dx * dx + dy * dy, t = l ? Math.min(1, Math.max(0, ((points[i][0] - x0) * dx + (points[i][1] - y0) * dy) / l)) : 0
    return Math.hypot(points[i][0] - x0 - t * dx, points[i][1] - y0 - t * dy)
  }
  // Un contorno cerrado se abre por sus dos puntos más alejados
  let a = 0, b = points.length - 1
  if (closed) {
    for (let turn = 0; turn < 3; turn++) {
      const from = turn % 2 ? b : a, d = (i: number): number => Math.hypot(points[i][0] - points[from][0], points[i][1] - points[from][1])
      let best = from
      for (let i = 0; i < points.length; i++) if (d(i) > d(best)) best = i
      if (turn % 2) a = best
      else b = best
    }
    if (a > b) [a, b] = [b, a]
  }
  keep[a] = keep[b] = 1
  const cut = (list: number[]): void => {
    const stack: [number, number][] = [[0, list.length - 1]]
    while (stack.length) {
      const [i, j] = stack.pop()!
      let worst = 0, at = -1
      for (let k = i + 1; k < j; k++) {
        const d = far(list[k], list[i], list[j])
        if (d > worst) (worst = d), (at = k)
      }
      if (worst <= off || at < 0) continue
      keep[list[at]] = 1
      stack.push([i, at], [at, j])
    }
  }
  cut(Array.from({ length: b - a + 1 }, (_, i) => a + i))
  if (closed) cut(Array.from({ length: points.length - (b - a) + 1 }, (_, i) => (b + i) % points.length))
  return points.filter((_, i) => keep[i])
}
