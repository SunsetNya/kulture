// Un sitio en la superficie de un objeto para poner algo en él: una imagen pegada, un dibujo grabado. Se dice como lo diría cualquiera (el frente,
// arriba, cerca de este punto) y sale dónde es, hacia dónde mira y si la superficie es redonda ahí.

import { type Vec3, v3 } from "../math/vec.ts"
import { KultureError, suggest } from "../core/errors.ts"
import type { Probe, Touch } from "./probe.ts"

const FACING: Record<string, Vec3> = {
  "+x": [1, 0, 0], "-x": [-1, 0, 0], "+y": [0, 1, 0], "-y": [0, -1, 0], "+z": [0, 0, 1], "-z": [0, 0, -1],
  right: [1, 0, 0], left: [-1, 0, 0], back: [0, 1, 0], front: [0, -1, 0], top: [0, 0, 1], bottom: [0, 0, -1],
}
export function facingOf(v: unknown): Vec3 | null {
  if (v === undefined) return null
  if (typeof v === "string" && FACING[v.toLowerCase()]) return FACING[v.toLowerCase()]
  if (Array.isArray(v) && v.length === 3 && v.every((n) => typeof n === "number" && Number.isFinite(n)) && Math.hypot(...(v as Vec3)) > 1e-9) return v3.norm(v as Vec3)
  throw new KultureError("bad_params", `\`facing\` es un lado ("-y", "+z", "front"…) o una dirección [x, y, z] y llegó ${JSON.stringify(v)}.`, { path: "facing", hint: typeof v === "string" ? suggest(v, Object.keys(FACING)) : undefined })
}

/** Dónde queda «arriba» en una superficie que mira hacia `out`: el cielo, o el fondo de la escena si está tumbada. */
export function upright(out: Vec3): Vec3 {
  const ref: Vec3 = Math.abs(out[2]) > 0.95 ? [0, 1, 0] : [0, 0, 1]
  return v3.norm(v3.sub(ref, v3.scale(out, v3.dot(ref, out))))
}

/** Lo que se avisa cuando algo ha ido a la cara de dentro. */
export const innerNote = (name: string, what: string): string => `Ese punto cae en el hueco de "${name}", así que ${what} va en su cara de dentro. Para la de fuera, di también el lado: facing: "front".`

/** Cómo queda algo puesto en una superficie, visto por quien lo mira. */
export type Frame = { readonly centre: Vec3; readonly right: Vec3; readonly up: Vec3; readonly out: Vec3 }
/** El mismo sitio girado, en contra del reloj. */
export function turned(f: Frame, degrees: number): Frame {
  const a = (degrees * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a)
  return { ...f, right: v3.norm(v3.add(v3.scale(f.right, c), v3.scale(f.up, s))), up: v3.norm(v3.sub(v3.scale(f.up, c), v3.scale(f.right, s))) }
}

/**
 * El sitio que se pide en lo que se ve de un objeto: un lado suyo (por defecto, el frente), un punto o las dos cosas. `out` es hacia donde mira la
 * superficie ahí; `span`, lo que mide el objeto; `far`, si el punto pedido queda lejos de él; `inner`, si ha caído en la cara de dentro de algo hueco.
 */
export function findSpot(probe: Probe, name: string, facing: unknown, at?: Vec3): { touch: Touch; out: Vec3; span: number; far: boolean; inner: boolean } {
  const P = probe.positions, lo: Vec3 = [Infinity, Infinity, Infinity], hi: Vec3 = [-Infinity, -Infinity, -Infinity], asked = facingOf(facing)
  if (!P.length) throw new KultureError("bad_params", `"${name}" no tiene caras donde poner nada.`, { path: "target" })
  for (let i = 0; i < P.length; i++) {
    const k = i % 3
    if (P[i] < lo[k]) lo[k] = P[i]
    if (P[i] > hi[k]) hi[k] = P[i]
  }
  const span = v3.dist(lo, hi) || 1, middle = v3.scale(v3.add(lo, hi), 0.5), side = asked ?? (at ? null : FACING.front)
  let touch = side ? (at ? along(probe, at, side, span) : probe.cast(v3.add(middle, v3.scale(side, span * 2)), v3.scale(side, -1))) : null, inner = false
  if (!touch && at) {
    const c = closest(probe, at, span)
    touch = c.touch
    inner = !side && !!c.inner
  }
  // Por el centro de ese lado no pasa la superficie (un aro, una mesa): la cara más cercana que mire hacia ahí
  touch ??= probe.nearest(v3.add(middle, v3.scale(side!, span)))
  if (!touch) throw new KultureError("no_effect", `No se encontró ese sitio en "${name}".`, { path: "at" })
  return { touch, out: side && v3.dot(touch.normal, side) < 0.2 ? side : touch.normal, span, inner, far: !!at && !side && touch.t > span }
}

/** De las caras que miran hacia `side` en la recta que pasa por `at` en esa dirección, la más cercana a él: la pared del fondo de una habitación, y no la fachada. */
function along(probe: Probe, at: Vec3, side: Vec3, span: number): Touch | null {
  let best: Touch | null = null, near = Infinity, from = v3.add(at, v3.scale(side, 2 * span))
  for (let k = 0; k < 64; k++) {
    const hit = probe.cast(from, v3.neg(side))
    if (!hit) break
    const d = v3.dist(hit.point, at)
    if (v3.dot(hit.normal, side) > 0.2 && d < near) {
      best = hit
      near = d
    }
    from = v3.add(hit.point, v3.scale(side, -1e-5 * span))
  }
  return best
}

/**
 * La cara más cercana a un punto puesto a ojo. En una chapa o una vasija puede ser la de dentro: si el punto cae en su grueso, se va a la de fuera;
 * si cae en el hueco, se queda, y `inner` lo dice.
 */
function closest(probe: Probe, at: Vec3, span: number): { touch: Touch | null; inner?: boolean } {
  const touch = probe.nearest(at)
  if (!touch) return { touch }
  const e = 1e-5 * span, n = touch.normal, off = (p: Vec3, d: Vec3, s: number): Vec3 => v3.add(p, v3.scale(d, s)), miss = v3.dist(at, touch.point)
  if (miss < 20 * e || !probe.cast(off(touch.point, n, e), n)) return { touch }
  const back = probe.cast(off(touch.point, n, -e), v3.neg(n))
  if (!back || v3.dot(back.normal, n) > -0.5 || probe.cast(off(back.point, back.normal, e), back.normal)) return { touch }
  return v3.dot(v3.sub(touch.point, at), n) > 0 ? { touch: back } : { touch, inner: true }
}

/** Cuánto se hunde la superficie respecto al plano de un sitio, a tantos metros a la derecha y hacia arriba; null donde ya no hay. */
export type Sink = (right: number, up: number) => number | null
export const sinkAt = (probe: Probe, f: Frame, span: number): Sink => (a, b) => {
  const from = v3.add(f.centre, v3.add(v3.add(v3.scale(f.right, a), v3.scale(f.up, b)), v3.scale(f.out, span))), h = probe.cast(from, v3.scale(f.out, -1))
  return h && v3.dot(h.normal, f.out) > 0.05 ? h.t - span : null
}
/** El radio con el que se curva la superficie hacia los lados; 0 si es plana, o si la curva apenas se nota (salvo con `any`). */
export function roundness(sink: Sink, width: number, any = false): number {
  let half = width / 2, l: number | null = null, r: number | null = null
  for (let k = 0; k < 6 && (l === null || r === null); k++) {
    l = sink(-half, 0)
    r = sink(half, 0)
    if (l === null || r === null) half *= 0.7
  }
  if (l === null || r === null) return 0
  const top = sink(0, 0) ?? 0, d = (l + r) / 2 - top, even = Math.abs(l - r) < 0.35 * Math.abs(d)
  if (!(d > 0 && even && (any || d > 0.03 * half))) return 0
  const radius = (half * half + d * d) / (2 * d)
  // Un bulto en medio de algo plano también se hunde a los lados, pero de golpe: a medio camino, lo redondo ha bajado una cuarta parte
  const mid = [-half / 2, half / 2].map((a) => sink(a, 0)), due = radius - Math.sqrt(Math.max(0, radius * radius - (half * half) / 4))
  return any || mid.every((s) => s !== null && Math.abs(s - top - due) < 0.35 * d) ? radius : 0
}
