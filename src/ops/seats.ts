// Dónde se sienta y dónde se acuesta uno: la altura del asiento, por qué lado se entra, dónde está el respaldo, y de una cama, hacia dónde queda la
// almohada. Se mira la forma, no el nombre: un cajón vale de silla.

import { type Vec3, boxValid, m4, v3 } from "../math/vec.ts"
import { type Obj, type State, descendants, isShown, shownTriangles, worldMatrix } from "../core/doc.ts"
import { Probe } from "../query/probe.ts"
import { wholeBox } from "./motion.ts"

const flat = (a: Vec3): Vec3 => [a[0], a[1], 0]
/** Un mueble visto desde arriba en una cuadrícula: a qué altura está lo primero que se toca en cada celda. */
const N = 28
function topsOf(state: State, on: Obj): { at: (c: number) => Vec3; z: Float64Array; dx: number; dy: number } | null {
  const box = wholeBox(state, on), own = [on, ...descendants(state, on.id)].filter((o) => o.kind === "mesh" && o.mesh && isShown(state, o)), probes = own.map((o) => { const t = shownTriangles(o); return new Probe(t.positions, t.normals, worldMatrix(state, o)).many() })
  if (!boxValid(box) || !own.length) return null
  const dx = (box.max[0] - box.min[0]) / N, dy = (box.max[1] - box.min[1]) / N, at = (c: number): Vec3 => [box.min[0] + ((c % N) + 0.5) * dx, box.min[1] + (((c / N) | 0) + 0.5) * dy, box.max[2] + 1]
  return { at, dx, dy, z: Float64Array.from({ length: N * N }, (_, c) => Math.max(-Infinity, ...probes.map((p) => p.cast(at(c), [0, 0, -1])?.point[2] ?? -Infinity))) }
}
/** La altura con más sitio, entre las que valen para sentarse. NaN si no hay ninguna con bastante. */
function levelOf(z: Float64Array, cell: number, from: number, size: number): number {
  const good = [...z].filter((h) => h > from + 0.1 * size && h < from + 0.62 * size).sort((a, b) => a - b)
  let best = 0, high = NaN
  for (let i = 0, j = 0; j < good.length; j++) { while (good[j] - good[i] > 0.05 * size) i++; if (j - i + 1 > best) (best = j - i + 1), (high = good[(i + j) >> 1]) }
  return best * cell > (0.12 * size) ** 2 ? high : NaN
}
/** Lo que tiene un mueble para sentarse, en el mundo: su altura, hacia dónde se mira sentado, y desde el borde de delante hasta donde se apoya la espalda. */
export type Bench = { readonly z: number; readonly facing: Vec3; /** En medio del borde de delante. */ readonly edge: Vec3; readonly deep: number; readonly back: boolean; readonly wide: number }
export function benchOf(state: State, on: Obj, size: number, from: Vec3, side: string | undefined): Bench | null {
  const tops = topsOf(state, on)
  if (!tops) return null
  const { at, z, dx, dy } = tops, high = levelOf(z, dx * dy, from[2], size)
  if (Number.isNaN(high)) return null
  const flatAt = (c: number): boolean => Math.abs(z[c] - high) < 0.035 * size, cells = [...z.keys()].filter(flatAt), mid = v3.scale(cells.reduce((s, c) => v3.add(s, flat(at(c))), [0, 0, 0] as Vec3), 1 / cells.length)
  // El respaldo: lo que sube por encima del asiento, visto desde su mitad
  const tall = [...z.keys()].filter((c) => z[c] > high + 0.12 * size), W = worldMatrix(state, on), axes = [[1, 0, 0], [0, 1, 0]].map((v) => flat(m4.dir(W, v as Vec3))).filter((v) => v3.len(v) > 1e-6).map(v3.norm), ways = axes.flatMap((v) => [v, v3.scale(v, -1)])
  if (!ways.length) return null
  const away = tall.length ? tall.reduce((s, c) => v3.add(s, v3.sub(flat(at(c)), mid)), [0, 0, 0] as Vec3) : null, sideWay: { readonly [s: string]: Vec3 } = { front: [0, -1, 0], back: [0, 1, 0], left: [-1, 0, 0], right: [1, 0, 0] }
  // Lo que sube está en la punta de algo tan largo como una cama: es el cabecero, no el respaldo
  const back = away && v3.len(away) > 1e-6 ? v3.norm(away) : null, reach = back ? cells.map((c) => v3.dot(flat(at(c)), back)) : [], behind = back && Math.max(...reach) - Math.min(...reach) < 0.75 * size ? away : null
  const want = side ? sideWay[side] : behind && v3.len(behind) > 1e-6 ? v3.scale(behind, -1) : v3.sub(flat(from), mid)
  // Un banco, por uno de los lados largos; una cama, no por el del cabecero
  const widths = ways.map((v) => { const l = v3.cross([0, 0, 1], v), w = cells.map((c) => v3.dot(flat(at(c)), l)); return Math.max(...w) - Math.min(...w) }), open = ways.filter((_, i) => widths[i] > 0.6 * Math.max(...widths)), clear = open.filter((v) => { const most = Math.max(...cells.map((c) => v3.dot(v3.sub(flat(at(c)), mid), v))); return tall.filter((c) => v3.dot(v3.sub(flat(at(c)), mid), v) > 0.9 * most).length < 3 }), facing = (side || behind ? ways : clear.length ? clear : open).reduce((a, b) => (v3.dot(b, want) > v3.dot(a, want) ? b : a)), lat = v3.cross([0, 0, 1], facing)
  // Por dónde del borde: en medio, o lo más cerca que pille si es largo
  const wide = cells.map((c) => v3.dot(v3.sub(flat(at(c)), mid), lat)), [lo, hi] = [Math.min(...wide), Math.max(...wide)], room = 0.17 * size, x = hi - lo < 3 * room ? (lo + hi) / 2 : Math.min(hi - room, Math.max(lo + room, v3.dot(v3.sub(flat(from), mid), lat)))
  const strip = cells.map((c) => v3.sub(flat(at(c)), mid)).filter((p) => Math.abs(v3.dot(p, lat) - x) < 0.07 * size + 0.5 * Math.max(dx, dy)).map((p) => v3.dot(p, facing)).sort((a, b) => b - a)
  if (!strip.length) return null
  // De delante hacia atrás, mientras siga habiendo asiento
  let end = 0
  while (end + 1 < strip.length && strip[end] - strip[end + 1] < 0.08 * size) end++
  const half = 0.5 * Math.max(dx, dy), front = strip[0] + half, edge = v3.add(v3.add(mid, v3.scale(facing, front)), v3.scale(lat, x))
  return { z: high, facing, edge: [edge[0], edge[1], high], deep: front - strip[end] - half, back: !!behind, wide: hi - lo }
}

/** Una cama, vista desde arriba: su altura, hacia dónde queda la cabeza, por qué lado se entra (hacia donde se mira al sentarse en el borde), dónde se sienta uno para quedar a lo largo, y cuánto hay de fondo. */
export type Bed = { readonly z: number; readonly head: Vec3; readonly facing: Vec3; readonly edge: Vec3; readonly deep: number; readonly long: number }
/**
 * Los sitios por los que se puede uno acostar en una cosa, el más a mano primero; `why` si no hay ninguno. `size`: lo que mide él. La almohada está donde el
 * cabecero o, sin él, donde haya algo un poco más alto que el colchón.
 */
export function bedsOf(state: State, on: Obj, size: number, from: Vec3): { beds: Bed[]; why: string | null } {
  const tops = topsOf(state, on), high = tops ? levelOf(tops.z, tops.dx * tops.dy, from[2], size) : NaN
  if (!tops || Number.isNaN(high)) return { beds: [], why: "no tiene nada llano a buena altura" }
  const { at, z, dx, dy } = tops, W = worldMatrix(state, on), axes = [[1, 0, 0], [0, 1, 0]].map((v) => flat(m4.dir(W, v as Vec3))).filter((v) => v3.len(v) > 1e-6).map(v3.norm), all = [...z.keys()]
  // Lo blando: el colchón, y encima la almohada y la manta. Lo que sube más es cabecero, brazos o respaldo
  const soft = all.filter((c) => z[c] > high - 0.04 * size && z[c] < high + 0.12 * size), hard = all.filter((c) => z[c] >= high + 0.12 * size), span = (list: readonly number[], u: Vec3): [number, number] => { const l = list.map((c) => v3.dot(flat(at(c)), u)).sort((a, b) => a - b); return [l[Math.floor(0.01 * l.length)] - Math.max(dx, dy) / 2, l[Math.ceil(0.99 * (l.length - 1))] + Math.max(dx, dy) / 2] }
  if (axes.length < 2) return { beds: [], why: "no se ve cómo está puesta" }
  const u = axes.map((v) => ({ v, s: span(soft, v) })).reduce((a, b) => (b.s[1] - b.s[0] > a.s[1] - a.s[0] ? b : a)), long = u.s[1] - u.s[0], w = v3.cross([0, 0, 1], u.v), across = span(soft, w), wide = across[1] - across[0], mid = (u.s[0] + u.s[1]) / 2
  if (long < 0.92 * size) return { beds: [], why: `mide ${long.toFixed(2)} m de largo, y hacen falta ${(0.92 * size).toFixed(2)}` }
  if (wide < 0.26 * size) return { beds: [], why: `mide ${wide.toFixed(2)} m de ancho, y hacen falta ${(0.26 * size).toFixed(2)}` }
  // Qué extremo es la cabecera
  const pull = (list: readonly number[], end: number): number => list.filter((c) => (v3.dot(flat(at(c)), u.v) - mid) * end > 0.3 * long).length, weigh = (end: number): number => 3 * pull(hard, end) + 2 * pull(soft.filter((c) => z[c] > high + 0.02 * size), end), sign = weigh(1) > weigh(-1) ? 1 : weigh(-1) > weigh(1) ? -1 : v3.dot(flat(from), u.v) - mid > 0 ? -1 : 1, head = v3.scale(u.v, sign)
  // La cadera, donde quepa entero: la cabeza cerca de la cabecera
  const top = sign > 0 ? u.s[1] : -u.s[0], hip = sign * Math.max(top - long + 0.6 * size, top - 0.55 * size), beds = [1, -1].flatMap((k): (Bed & { cost: number })[] => {
    const facing = v3.scale(w, k), line = k > 0 ? across[1] : -across[0]
    // Con respaldo o pared de ese lado no se entra
    if (hard.filter((c) => v3.dot(flat(at(c)), facing) > line - 0.12 * wide && Math.abs(v3.dot(flat(at(c)), u.v) - hip) < 0.25 * size).length > 2) return []
    const edge = v3.add(v3.scale(u.v, hip), v3.scale(facing, line))
    return [{ z: high, head, facing, edge: [edge[0], edge[1], high], deep: wide, long, cost: v3.dist(flat(from), v3.add(flat(edge), v3.scale(facing, 0.2 * size))) }]
  }).sort((a, b) => a.cost - b.cost)
  return { beds, why: beds.length ? null : "no tiene ningún lado libre por el que entrar" }
}
