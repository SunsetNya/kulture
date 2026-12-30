// Las curvas en las imágenes de `look`: no salen en el render, pero aquí hay que ver por dónde van. Un trazo verde claro con
// borde oscuro, más tenue por donde lo tapa algo, un punto gordo donde empiezan y flechas hacia donde avanzan.

import { type Vec3, boxCenter, r3, v3 } from "../math/vec.ts"
import { type Obj, type State, worldBox, worldCurve } from "../core/doc.ts"
import type { Walk } from "../mesh/curve.ts"

/** Dónde cae cada curva en la imagen final. */
export type LineSpot = { id: string; px: [number, number, number, number]; top: [number, number]; length: number }
type View = {
  /** Tamaño de lo que se pinta y muestras por lado de cada píxel. */
  W: number; H: number; ss: number
  ortho: boolean; eye: Vec3; dir: Vec3
  /** Lo que mide un píxel de la imagen final a un metro de la cámara (o en toda ella, sin perspectiva). */
  grain: number
  /** Más cerca que esto de la cámara no se dibuja. */
  near: number
  color: Float32Array; depth: Float32Array
  project: (p: Vec3) => [number, number, number, boolean]
}

export const LINE_COLOR: Vec3 = [0.62, 1, 0.3]
const EDGE: Vec3 = [0.04, 0.07, 0.03]

/** Los puntos de una curva que hacen falta para verla lisa. */
function outline(w: Walk): Vec3[] {
  const P = w.route.points, out: Vec3[] = []
  for (let i = 0; i + 1 < w.along.length; i++) {
    const a = w.along[i], b = w.along[i + 1], bent = v3.dist(w.route.from[i], w.route.into[(i + 1) % P.length]) > 1e-3, n = bent ? 4 : 1
    out.push(P[i])
    for (let k = 1; k < n; k++) out.push(w.at(a + ((b - a) * k) / n).p)
  }
  out.push(P[w.closed ? 0 : P.length - 1])
  return out
}

/**
 * Pinta las curvas. De las de `close` (las que se piden por su nombre) se enseñan también sus puntos con su número y, con rayitas, hacia dónde
 * queda «arriba»: lo que hace falta para cambiarlas. Devuelve dónde caen y los números que hay que rotular.
 */
export function drawLines(state: State, list: Obj[], close: ReadonlySet<string>, v: View): { spots: LineSpot[]; numbers: { name: string; x: number; y: number; c: Vec3 }[] } {
  if (!list.length) return { spots: [], numbers: [] }
  const { W, H, ss, color, depth, project } = v, spots: LineSpot[] = [], numbers: { name: string; x: number; y: number; c: Vec3 }[] = []
  /** Cuánto se ve en cada muestra: se pinta de una vez, o un trazo que se pisa a sí mismo saldría a parches. */
  const ink = new Uint8Array(W * H)
  const dot = (x: number, y: number, d: number, r: number, level: number): void => {
    const top = Math.ceil(r)
    for (let dy = -top; dy <= top; dy++)
      for (let dx = -top; dx <= top; dx++) {
        const px = Math.round(x) + dx, py = Math.round(y) + dy
        if (dx * dx + dy * dy > r * r + 0.5 || px < 0 || py < 0 || px >= W || py >= H) continue
        const i = py * W + px, hidden = d < (v.ortho ? depth[i] - 0.012 : depth[i] * (1 - 0.012))
        ink[i] = Math.max(ink[i], hidden ? level : level + 2)
      }
  }
  /** Un trazo del mundo, ya cortado por lo que queda detrás del ojo y fuera de la imagen. */
  const stroke = (a: Vec3, b: Vec3, r: number, level: number): void => {
    if (!v.ortho) {
      const za = -v3.dot(v3.sub(a, v.eye), v.dir), zb = -v3.dot(v3.sub(b, v.eye), v.dir)
      if (za < v.near && zb < v.near) return
      if (za < v.near) a = v3.lerp(a, b, (v.near - za) / (zb - za))
      else if (zb < v.near) b = v3.lerp(b, a, (v.near - zb) / (za - zb))
    }
    segment(project(a), project(b), r, level)
  }
  const segment = (pa: readonly (number | boolean)[], pb: readonly (number | boolean)[], r: number, level: number): void => {
    const [ax, ay, ad] = pa as number[], [bx, by, bd] = pb as number[]
    let t0 = 0, t1 = 1
    for (const [p, q, top] of [[ax, bx, W], [ay, by, H]]) {
      const d = q - p
      if (Math.abs(d) < 1e-9) {
        if (p < -r || p > top + r) return
        continue
      }
      const u = (-r - p) / d, w = (top + r - p) / d
      t0 = Math.max(t0, Math.min(u, w))
      t1 = Math.min(t1, Math.max(u, w))
    }
    if (t0 > t1) return
    const steps = Math.max(1, Math.ceil(Math.max(Math.abs(bx - ax), Math.abs(by - ay)) * (t1 - t0)))
    for (let s = 0; s <= steps; s++) {
      const t = t0 + ((t1 - t0) * s) / steps
      dot(ax + (bx - ax) * t, ay + (by - ay) * t, ad + (bd - ad) * t, r, level)
    }
  }
  const thin = 0.75 * ss, wide = 1.7 * ss
  for (const o of list) {
    const w = worldCurve(state, o), path = outline(w), seen = path.map(project).filter((p) => p[3])
    const metres = (p: Vec3) => v.grain * (v.ortho ? 1 : Math.max(v.near, -v3.dot(v3.sub(p, v.eye), v.dir)))
    // Primero el borde y encima el trazo: el nivel más alto gana
    for (const [r, level] of [[wide, 1], [thin, 2]]) {
      for (let i = 0; i + 1 < path.length; i++) stroke(path[i], path[i + 1], r, level)
      const start = project(path[0])
      if (start[3]) dot(start[0], start[1], start[2], 2.6 * ss + (r - thin), level)
      // Flechas: una en medio de cada trozo largo, y al final si es abierta
      const arrow = (s: number): void => {
        const { p, dir } = w.at(s), a = project(p), size = metres(p) * 7, b = project(v3.add(p, v3.scale(dir, size)))
        if (!a[3] || !b[3]) return
        const dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy)
        if (l < 2 * ss) return
        for (const side of [1, -1]) segment(a, [a[0] + ((-dx * 0.8 + side * dy * 0.6) / l) * 6 * ss, a[1] + ((-dy * 0.8 - side * dx * 0.6) / l) * 6 * ss, a[2], true], r, level)
      }
      const long = w.length / Math.max(1e-12, metres(w.at(w.length / 2).p)), many = Math.min(12, Math.max(1, Math.round(long / 220)))
      for (let k = 0; k < many; k++) arrow((w.length * (k + 0.5)) / many)
      if (!w.closed) arrow(w.length)
      if (!close.has(o.id)) continue
      const every = Math.min(60, Math.max(4, Math.round(long / 28)))
      for (let k = 0; k < every; k++) {
        const { p, up } = w.at((w.length * (k + 0.5)) / every)
        stroke(p, v3.add(p, v3.scale(up, metres(p) * 9)), r * 0.7, level)
      }
      for (const s of w.marks.slice(0, 200)) {
        const p = project(w.at(s).p)
        if (p[3]) dot(p[0], p[1], p[2], 1.9 * ss + (r - thin), level)
      }
    }
    if (close.has(o.id) && w.marks.length <= 60)
      w.marks.forEach((s, i) => {
        const p = project(w.at(s).p)
        if (p[3] && p[0] >= 0 && p[1] >= 0 && p[0] < W && p[1] < H) numbers.push({ name: String(i), x: p[0] / ss + 3, y: p[1] / ss + 9, c: LINE_COLOR })
      })
    const x = seen.map((p) => p[0] / ss), y = seen.map((p) => p[1] / ss), x0 = Math.max(0, Math.min(...x)), x1 = Math.min(W / ss - 1, Math.max(...x)), y0 = Math.max(0, Math.min(...y)), y1 = Math.min(H / ss - 1, Math.max(...y))
    if (!seen.length || x0 > x1 || y0 > y1) continue
    // El rótulo, junto a su principio; si no se ve, encima
    const a = project(path[0]), b = worldBox(state, o), c = boxCenter(b), top = a[3] && a[0] >= 0 && a[1] >= 0 && a[0] < W && a[1] < H ? a : project([c[0], c[1], b.max[2]])
    spots.push({ id: o.id, px: [x0, y0, x1, y1].map(Math.round) as LineSpot["px"], top: [top[0] / ss, top[1] / ss], length: r3(w.length) })
  }
  // Niveles: 1 borde y 2 trazo de lo tapado; 3 y 4, de lo que está a la vista
  for (let i = 0; i < ink.length; i++) {
    if (!ink[i]) continue
    const c = ink[i] === 2 || ink[i] === 4 ? LINE_COLOR : EDGE, a = [0, 0.18, 0.4, 0.6, 1][ink[i]]
    for (let k = 0; k < 3; k++) color[i * 3 + k] += (c[k] - color[i * 3 + k]) * a
  }
  return { spots, numbers }
}
