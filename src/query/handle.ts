// Por dónde se coge una herramienta: el mango de un martillo, de una sartén, de una espada. Se corta la cosa en rodajas a lo largo y se mira
// dónde es delgada y dónde está lo gordo (la cabeza). Si alguna de sus piezas se llama mango, asa o tirador, es esa.

import { type Vec3, m4, v3 } from "../math/vec.ts"
import { type Obj, type State, descendants, isShown, shownTriangles, worldMatrix } from "../core/doc.ts"

/** `at`: el centro de donde va la mano; `axis`: a lo largo, hacia la cabeza; `radius`: lo gordo que es ahí; `long`: lo que mide el mango. */
export type Handle = { readonly at: Vec3; readonly axis: Vec3; readonly radius: number; readonly long: number }

const NAMED = /mango|empu[nñ]adura|tirador|manija|manilla|pomo|picaporte|handle|grip|knob/i
const SLICES = 48

/** Las piezas de una cosa que tienen nombre de cogerse. */
export const handleParts = (state: State, o: Obj): readonly Obj[] => [o, ...descendants(state, o.id)].filter((x) => x.kind === "mesh" && !!x.mesh && isShown(state, x, o.id) && NAMED.test(x.id))

/** Las esquinas de los triángulos, en el mundo. */
function corners(state: State, list: readonly Obj[]): Float64Array {
  const all: number[] = []
  for (const x of list) { const { positions: P } = shownTriangles(x), M = worldMatrix(state, x); for (let i = 0; i < P.length; i += 3) all.push(...m4.point(M, [P[i], P[i + 1], P[i + 2]])) }
  return Float64Array.from(all)
}
/** Hacia dónde es más larga una nube de puntos: a base de darle vueltas a su matriz de reparto. */
function longest(P: Float64Array, c: Vec3): Vec3 {
  const M = [0, 0, 0, 0, 0, 0, 0, 0, 0]
  for (let i = 0; i < P.length; i += 3) for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) M[a * 3 + b] += (P[i + a] - c[a]) * (P[i + b] - c[b])
  let best: Vec3 = [1, 0, 0], most = -1
  for (const from of [[1, 0.3, 0.2], [0.2, 1, 0.3], [0.3, 0.2, 1]] as Vec3[]) {
    let v = v3.norm(from)
    for (let n = 0; n < 60; n++) { const w: Vec3 = [0, 1, 2].map((a) => M[a * 3] * v[0] + M[a * 3 + 1] * v[1] + M[a * 3 + 2] * v[2]) as Vec3; if (v3.len(w) < 1e-15) break; v = v3.norm(w) }
    const e = [0, 1, 2].reduce((s, a) => s + v[a] * (M[a * 3] * v[0] + M[a * 3 + 1] * v[1] + M[a * 3 + 2] * v[2]), 0)
    if (e > most) (most = e), (best = v)
  }
  return best
}

/** El mango de una cosa, para una mano que mide `hand`; null si no es de las que se cogen por un mango. */
export function handleOf(state: State, o: Obj, hand: number): Handle | null {
  const whole = [o, ...descendants(state, o.id)].filter((x) => x.kind === "mesh" && x.mesh && isShown(state, x, o.id)), parts = handleParts(state, o), named = parts.length > 0 && parts.length < whole.length, P = corners(state, named ? parts : whole)
  if (P.length < 9) return null
  // Por tamaño de triángulo y no por puntos: una cabeza con mucho detalle no tira del eje
  let area = 0, c: Vec3 = [0, 0, 0]
  const mids: number[] = []
  for (let i = 0; i < P.length; i += 9) {
    const [a, b, d] = [0, 3, 6].map((k): Vec3 => [P[i + k], P[i + k + 1], P[i + k + 2]]), s = v3.len(v3.cross(v3.sub(b, a), v3.sub(d, a))) / 2, m = v3.scale(v3.add(a, v3.add(b, d)), 1 / 3)
    area += s
    c = v3.add(c, v3.scale(m, s))
    mids.push(a[0], a[1], a[2], b[0], b[1], b[2], d[0], d[1], d[2])
  }
  c = v3.scale(c, 1 / (area || 1))
  const axis = longest(Float64Array.from(mids), c), u = v3.norm(v3.cross(axis, Math.abs(axis[2]) < 0.8 ? [0, 0, 1] : [1, 0, 0])), w = v3.cross(axis, u)
  let lo = Infinity, hi = -Infinity
  for (let i = 0; i < P.length; i += 3) { const x = v3.dot([P[i], P[i + 1], P[i + 2]], axis); if (x < lo) lo = x; if (x > hi) hi = x }
  const long = hi - lo, step = long / SLICES
  if (long < 0.6 * hand) return null
  // Lo que mide cada rodaja: por dónde la cortan las aristas
  const box = Array.from({ length: SLICES }, () => [Infinity, -Infinity, Infinity, -Infinity])
  for (let i = 0; i < P.length; i += 9) for (const [a, b] of [[0, 3], [3, 6], [6, 0]]) {
    const A: Vec3 = [P[i + a], P[i + a + 1], P[i + a + 2]], B: Vec3 = [P[i + b], P[i + b + 1], P[i + b + 2]], x = (v3.dot(A, axis) - lo) / step, y = (v3.dot(B, axis) - lo) / step
    for (let k = Math.max(0, Math.ceil(Math.min(x, y) - 0.5)); k < SLICES && k + 0.5 <= Math.max(x, y); k++) {
      const q = Math.abs(y - x) < 1e-12 ? A : v3.lerp(A, B, (k + 0.5 - x) / (y - x)), s = v3.dot(q, u), t = v3.dot(q, w), r = box[k]
      if (s < r[0]) r[0] = s
      if (s > r[1]) r[1] = s
      if (t < r[2]) r[2] = t
      if (t > r[3]) r[3] = t
    }
  }
  const wide = box.map((r) => Math.max(r[1] - r[0], r[3] - r[2])), thin = box.map((r) => Math.min(r[1] - r[0], r[3] - r[2])), most = Math.max(...wide.filter(Number.isFinite))
  // Larga de por sí (un martillo), o corta y ancha pero con un mango que le sale por una punta (una sartén, una raqueta)
  const stout = !named && long < 2.2 * most
  if (stout && (long < 1.2 * most || most > 2.2 * hand)) return null
  // El tramo más largo que cabe en la mano y es claramente más delgado que lo más gordo
  const fits = (k: number): boolean => wide[k] > 0 && wide[k] < 0.36 * hand && (named || wide[k] < 0.62 * most)
  let run: [number, number] | null = null
  for (let k = 0; k < SLICES; k++) if (fits(k)) { let e = k; while (e + 1 < SLICES && fits(e + 1)) e++; if (!run || e - k > run[1] - run[0]) run = [k, e]; k = e }
  if (!run || (run[1] - run[0] + 1) * step < 0.35 * hand) return null
  if (stout && ((run[0] > 1 && run[1] < SLICES - 2) || (run[1] - run[0] + 1) * step < 0.6 * hand || Math.max(...wide.slice(run[0] + 1, run[1])) > 0.4 * most)) return null
  // Hacia la cabeza: el lado en el que queda más cosa. La mano, cerca del otro cabo, sin que se salga
  const [a, b] = run, head = named ? v3.dot(v3.sub(centre(corners(state, whole)), centre(P)), axis) >= 0 : SLICES - 1 - b >= a, span = (b - a + 1) * step, in0 = Math.min(span / 2, Math.max(0.42 * hand, 0.3 * span)), along = lo + (head ? a * step + in0 : (b + 1) * step - in0), k = Math.min(SLICES - 1, Math.max(0, Math.floor((along - lo) / step))), r = box[k]
  return { at: v3.add(v3.scale(axis, along), v3.add(v3.scale(u, (r[0] + r[1]) / 2), v3.scale(w, (r[2] + r[3]) / 2))), axis: head ? axis : v3.scale(axis, -1), radius: thin[k] / 2, long: span }
}
function centre(P: Float64Array): Vec3 {
  let c: Vec3 = [0, 0, 0]
  for (let i = 0; i < P.length; i += 3) c = v3.add(c, [P[i], P[i + 1], P[i + 2]])
  return v3.scale(c, 3 / (P.length || 1))
}
