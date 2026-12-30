// Dos cosas que se hacen con los puntos de un vídeo sin saber por dónde va la cámara: quitarle el temblor, y seguir algo plano (una pantalla, un cartel, una matrícula)
// para poner otra cosa en su sitio.

import { corners, follow, lookOf, trackAll } from "./points.ts"

type Gray = { w: number; h: number; gray: Float32Array }
const middle = (l: number[]): number => l.sort((a, b) => a - b)[l.length >> 1] ?? 0

/** Lo que se ha corrido, girado y acercado la imagen de un fotograma a otro: de `a` a `b`, alrededor del centro. Lo que se mueve por su cuenta pesa poco. */
function shiftOf(a: readonly number[][], b: readonly number[][]): [x: number, y: number, turn: number, size: number] {
  let x = middle(b.map((q, i) => q[0] - a[i][0])), y = middle(b.map((q, i) => q[1] - a[i][1])), c = 1, s = 0
  for (let pass = 0; pass < 12; pass++) {
    const off = b.map((q, i) => Math.hypot(c * a[i][0] - s * a[i][1] + x - q[0], s * a[i][0] + c * a[i][1] + y - q[1])), wide = Math.max(0.3, 2 * middle([...off]))
    let w = 0, ax = 0, ay = 0, bx = 0, by = 0
    const k = off.map((d) => 1 / (1 + (d / wide) ** 2) ** 2)
    k.forEach((v, i) => { w += v; ax += v * a[i][0]; ay += v * a[i][1]; bx += v * b[i][0]; by += v * b[i][1] })
    ax /= w; ay /= w; bx /= w; by /= w
    let p = 0, q = 0, n = 0
    k.forEach((v, i) => { const u = a[i][0] - ax, t = a[i][1] - ay, f = b[i][0] - bx, g = b[i][1] - by; p += v * (u * f + t * g); q += v * (u * g - t * f); n += v * (u * u + t * t) })
    c = p / Math.max(1e-9, n)
    s = q / Math.max(1e-9, n)
    x = bx - c * ax + s * ay
    y = by - s * ax - c * ay
  }
  return [x, y, Math.atan2(s, c), Math.log(Math.hypot(c, s) || 1)]
}
/** De la imagen quieta a la del fotograma: dónde hay que mirar en él. En anchos de imagen, desde el centro: x' = a·x − b·y + tx, y' = b·x + a·y + ty. */
export type Warp = readonly [a: number, b: number, tx: number, ty: number]
/**
 * Lo que hay que mover cada fotograma para que la cámara vaya como en un carril. `much`: 0 a 1, cuánto se alisa. `room`: lo más que se puede acercar la imagen para que no
 * se vean los bordes. Devuelve también cuánto se ha acercado, y lo que temblaba y lo que tiembla (en milésimas del ancho por fotograma, de media).
 */
export function steadied(count: number, load: (k: number) => Gray, much: number, fps: number, room = 1.3): { warps: Warp[]; zoom: number; shook: number; shakes: number } {
  const { tracks, w, h } = trackAll(count, load, 160), cx = (w - 1) / 2, cy = (h - 1) / 2, path: number[][] = [[0, 0, 0, 0]]
  for (let k = 1; k < count; k++) {
    const a: number[][] = [], b: number[][] = []
    for (const t of tracks) { const i = k - t.first; if (i >= 1 && i < t.x.length) { a.push([t.x[i - 1] - cx, t.y[i - 1] - cy]); b.push([t.x[i] - cx, t.y[i] - cy]) } }
    // Un corte, o un latigazo en el que no se ve nada: ahí la cámara se da por quieta
    const d = a.length >= 8 ? shiftOf(a, b) : [0, 0, 0, 0]
    path.push(path[k - 1].map((v, i) => v + d[i]))
  }
  const wide = Math.max(0.5, much * 0.9 * fps), reach = Math.ceil(3 * wide)
  const calm = path.map((_, k) => { const s = [0, 0, 0, 0]; let all = 0; for (let j = -reach; j <= reach; j++) { const q = Math.exp(-0.5 * (j / wide) ** 2), i = k + j, e = Math.max(0, Math.min(count - 1, i)), out = i - e; for (let c = 0; c < 4; c++) s[c] += q * (path[e][c] + (out ? path[e][c] - path[Math.max(0, Math.min(count - 1, e - out))][c] : 0)); all += q } return s.map((v) => v / all) })
  // Cuánto hay que acercarla para que no asome ningún borde; si es demasiado, se alisa menos
  const fits = (share: number): { warps: Warp[]; zoom: number } => {
    const raw = path.map((p, k) => p.map((v, c) => (v - calm[k][c]) * share)), corner = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => [a * 0.5, (b * 0.5 * h) / w])
    let zoom = 1
    const at = ([x, y, r, z]: number[], [u, v]: number[], s: number): number[] => { const m = Math.exp(z) / s, c = m * Math.cos(r), q = m * Math.sin(r); return [c * u - q * v + x / w, q * u + c * v + y / w] }
    for (const d of raw) for (const q of corner) { let lo = 1, hi = 4; const inside = (s: number): boolean => { const [x, y] = at(d, q, s); return Math.abs(x) <= 0.5 && Math.abs(y) <= (0.5 * h) / w }; if (inside(zoom)) continue; for (let i = 0; i < 24; i++) { const m = (lo + hi) / 2; if (inside(m)) hi = m; else lo = m } zoom = Math.max(zoom, hi) }
    return { zoom, warps: raw.map(([x, y, r, z]) => { const m = Math.exp(z) / zoom; return [m * Math.cos(r), m * Math.sin(r), x / w, y / w] as const }) }
  }
  let share = 1, out = fits(1)
  while (out.zoom > room && share > 0.05) out = fits((share *= 0.85))
  const jolt = (l: readonly number[][]): number => { let s = 0; for (let k = 2; k < l.length; k++) s += Math.hypot(l[k][0] - 2 * l[k - 1][0] + l[k - 2][0], l[k][1] - 2 * l[k - 1][1] + l[k - 2][1]); return (1000 * s) / Math.max(1, l.length - 2) / w }
  return { ...out, shook: jolt(path), shakes: jolt(path.map((p, k) => p.map((v, c) => v - (v - calm[k][c]) * share))) }
}

export type Quad = readonly (readonly [number, number])[]
/** La homografía que lleva unos puntos a otros (ocho números; el noveno es 1), con los que no cuadran pesando poco. */
export function homography(a: readonly (readonly [number, number])[], b: readonly (readonly [number, number])[], robust = true): number[] | null {
  let H: number[] | null = null
  const w = a.map(() => 1)
  for (let pass = 0; pass < (robust ? 8 : 1); pass++) {
    const A = Array.from({ length: 8 }, () => new Array<number>(9).fill(0))
    a.forEach(([x, y], i) => {
      const [u, v] = b[i], k = w[i]
      for (const r of [[x, y, 1, 0, 0, 0, -u * x, -u * y, u], [0, 0, 0, x, y, 1, -v * x, -v * y, v]]) for (let p = 0; p < 8; p++) for (let q = 0; q < 9; q++) A[p][q] += k * r[p] * r[q]
    })
    for (let c = 0; c < 8; c++) {
      let m = c
      for (let r = c + 1; r < 8; r++) if (Math.abs(A[r][c]) > Math.abs(A[m][c])) m = r
      if (!(Math.abs(A[m][c]) > 1e-12)) return null
      ;[A[c], A[m]] = [A[m], A[c]]
      for (let r = 0; r < 8; r++) if (r !== c) { const f = A[r][c] / A[c][c]; if (f) for (let q = c; q < 9; q++) A[r][q] -= f * A[c][q] }
    }
    H = A.map((r, c) => r[8] / r[c])
    if (!robust) break
    const off = a.map((p, i) => { const [x, y] = through(H!, p); return Math.hypot(x - b[i][0], y - b[i][1]) }), wide = Math.max(0.002, 2.5 * middle([...off]))
    off.forEach((d, i) => (w[i] = 1 / (1 + (d / wide) ** 2) ** 2))
  }
  return H
}
export const through = (H: readonly number[], [x, y]: readonly [number, number]): [number, number] => { const z = H[6] * x + H[7] * y + 1; return [(H[0] * x + H[1] * y + H[2]) / z, (H[3] * x + H[4] * y + H[5]) / z] }

/** Dónde están las cuatro esquinas de algo plano en cada fotograma, si se dice dónde están en el primero (de 0 a 1). `sure`: hasta qué fotograma se ha podido seguir. */
export function pinned(count: number, load: (k: number) => Gray, first: Quad): { quads: Quad[]; sure: number } {
  // Los puntos se guardan donde caen en el propio plano: así, cuando unos se pierden y entran otros, todos hablan de lo mismo
  const unit: Quad = [[0, 0], [1, 0], [1, 1], [0, 1]], quads: Quad[] = [first], within = (q: Quad, x: number, y: number): boolean => { let s = 0; for (let i = 0; i < 4; i++) { const [a, b] = q[i], [c, d] = q[(i + 1) % 4]; s += Math.sign((c - a) * (y - b) - (d - b) * (x - a)) } return Math.abs(s) === 4 }
  let H = homography(unit, first, false)!, pts: { on: [number, number]; at: [number, number] }[] = [], prev = lookOf(load(0).gray, load(0).w, load(0).h), sure = 0
  const { w, h } = prev[0], refill = (q: Quad): void => {
    if (pts.length >= 60) return
    const back = homography(q, unit, false)
    if (!back) return
    // También lo de alrededor del borde: el marco de una pantalla suele ser lo único que tiene dibujo
    const mid = [0, 1].map((c) => q.reduce((s, p) => s + p[c], 0) / 4), wide = q.map(([x, y]) => [mid[0] + (x - mid[0]) * 1.12, mid[1] + (y - mid[1]) * 1.12] as const)
    for (const [x, y] of corners(prev, 900, pts.map((p) => [p.at[0] * w - 0.5, p.at[1] * h - 0.5] as const), (x, y) => within(wide, (x + 0.5) / w, (y + 0.5) / h))) { if (pts.length >= 160) break; const at: [number, number] = [(x + 0.5) / w, (y + 0.5) / h]; pts.push({ on: through(back, at), at }) }
  }
  refill(first)
  for (let k = 1; k < count; k++) {
    const g = load(k), now = lookOf(g.gray, g.w, g.h), next: typeof pts = []
    for (const p of pts) {
      const x = p.at[0] * w - 0.5, y = p.at[1] * h - 0.5, to = follow(prev, now, x, y), back = to && follow(now, prev, to[0], to[1], [x, y])
      if (to && back && Math.hypot(back[0] - x, back[1] - y) < 0.5) next.push({ on: p.on, at: [(to[0] + 0.5) / w, (to[1] + 0.5) / h] })
    }
    const fit = next.length >= 6 ? homography(next.map((p) => p.on), next.map((p) => p.at)) : null
    if (!fit) break
    H = fit
    const q = unit.map((p) => through(H, p)) as Quad
    // Los que no van con el plano no son suyos: una mano que pasa por delante, un reflejo
    pts = next.filter((p) => { const [x, y] = through(H, p.on); return Math.hypot((x - p.at[0]) * w, (y - p.at[1]) * h) < 2.5 })
    prev = now
    quads.push(q)
    sure = k
    refill(q)
  }
  while (quads.length < count) quads.push(quads.at(-1)!)
  return { quads, sure }
}
