// El suelo por el que va a andar alguien: se mide bajo cada pie a lo largo del camino y, si sube o baja, de ahí salen el relieve que se
// guarda con el camino y los tramos de escalera, que se suben con otros pasos.

import { type Mat4, type Vec3, m4, v3 } from "../math/vec.ts"
import { type Obj, type State, isShown, shownTriangles, worldBox, worldMatrix } from "../core/doc.ts"
import type { Walk } from "../mesh/curve.ts"
import { Probe } from "../query/probe.ts"
import type { Flight, Line, Relief, Slope } from "../rig/relief.ts"
import { lazily } from "../core/lazy.ts"

const reliefLater = lazily(import.meta.url)<typeof import("../rig/relief.ts")>("../rig/relief.ts")

/** Quién anda, en metros del mundo: su altura, lo larga que es su pierna, lo que sube de un paso y lo que se separan los pies del medio. `grow`: lo que mide un metro del camino. */
export type Climber = { readonly size: number; readonly leg: number; readonly step: number; readonly side: number; readonly grow: number; readonly runs: boolean; /** Con cuatro patas, de las de delante a las de atrás. */ readonly long?: number }
export type Terrain = { readonly relief: Relief; readonly flights: readonly Flight[]; readonly slopes: readonly Slope[] }

/** Todo lo que hay cerca de un camino, para tocarlo desde arriba. */
function floorUnder(state: State, skip: (o: Obj) => boolean, near: readonly Vec3[], { size }: Climber): Probe {
  const lo = [0, 1, 2].map((k) => Math.min(...near.map((p) => p[k])) - (k < 2 ? 0.5 : 1) * size), hi = [0, 1, 2].map((k) => Math.max(...near.map((p) => p[k])) + (k < 2 ? 0.5 : 1) * size), P: number[] = []
  for (const o of state.objects.values()) {
    if (o.kind !== "mesh" || !o.mesh || o.skin || skip(o) || !isShown(state, o)) continue
    const b = worldBox(state, o)
    if ([0, 1].some((k) => b.max[k] < lo[k] || b.min[k] > hi[k])) continue
    const { positions: T } = shownTriangles(o), W = worldMatrix(state, o)
    for (let i = 0; i + 8 < T.length; i += 9) {
      const tri = [0, 3, 6].map((k) => m4.point(W, [T[i + k], T[i + k + 1], T[i + k + 2]]))
      if ([0, 1].every((k) => tri.some((p) => p[k] >= lo[k]) && tri.some((p) => p[k] <= hi[k]))) P.push(...tri[0], ...tri[1], ...tri[2])
    }
  }
  return new Probe(P, new Float32Array(P.length))
}

/**
 * Mide el suelo a lo largo de un camino llano (en el espacio de `P`). `given`: a qué altura del mundo va según quien lo ha pedido, para donde no
 * hay nada que pisar. `base`: la altura del mundo de los pies al salir. null si es llano.
 */
export function terrainOf(state: State, skip: (o: Obj) => boolean, walk: Walk, P: Mat4 | null, given: Line, base: number, who: Climber): Terrain | null {
  const { size, step, side, grow } = who, level = state.scene.floorHeight ?? 0, more = (0.35 * size) / grow, out = (p: Vec3): Vec3 => (P ? m4.point(P, p) : p), n = Math.max(2, Math.ceil((walk.length * grow) / (0.4 * size)))
  const path = Array.from({ length: n + 1 }, (_, k) => { const p = out(walk.at((walk.length * k) / n).p); return [p[0], p[1], reliefLater().heightAt(given, (walk.length * grow * k) / n)] as Vec3 }), probe = floorUnder(state, skip, path, who), high: Vec3 = P ? m4.dir(m4.invert(P), [0, 0, 1]) : [0, 0, 1]
  /** La altura del suelo a `s` metros de camino y `off` a su izquierda, si está a un paso de `from`. */
  const ground = (s: number, off: number, from: number): number | null => {
    const { p, dir } = walk.at(s), q = off ? v3.add(p, v3.scale(v3.norm(v3.cross(high, dir)), off / grow)) : p, [x, y] = out(q), top = from + 1.1 * step, hit = probe.cast([x, y, top], [0, 0, -1], 2.3 * step)
    // Donde no hay ninguna malla está el suelo de la escena, si queda a un paso
    if (hit || Math.abs(level - from) < 1.1 * step) return hit ? hit.point[2] : level
    // Una rendija entre la escalera y el piso de arriba: ahí ya no cabe la puntera, es como si el piso empezara antes
    const beyond = probe.cast([...out(v3.add(q, v3.scale(dir, (0.045 * size) / grow))).slice(0, 2), top] as unknown as Vec3, [0, 0, -1], 2.3 * step)
    return beyond && beyond.point[2] > from + 0.01 * size ? beyond.point[2] : null
  }
  const first = ground(0, 0, base) ?? base
  // Lo que queda a su espalda se mira yendo hacia atrás desde donde está: en una cuesta fuerte, de golpe quedaría por encima de lo que se busca. Si ahí
  // se levanta algo (la cama de la que acaba de salir), no es suelo suyo: hasta donde está él se cuenta llano
  const pace = (0.04 * size) / grow, behind: number[] = [first], jumps = (a: number, b: number): boolean => Math.abs(a - b) > 0.07 * size
  while (behind.length * pace < more + pace) { const z = ground(Math.max(-behind.length * pace, -more), 0, behind.at(-1)!) ?? behind.at(-1)!; if (jumps(z, behind.at(-1)!)) break; behind.push(z) }
  // Por el medio se va de un sitio al siguiente; los pies, a la altura del medio
  let was = first, at = 0, shut = Infinity
  const middle = reliefLater().lineOf((s) => {
    if (s < 0) { const k = Math.min(behind.length - 1, Math.floor(-s / pace)), z = behind[k]; return k < behind.length - 1 ? (ground(s, 0, z) ?? z) : z }
    const z = ground(s, 0, was) ?? (Math.abs(reliefLater().heightAt(given, s * grow) - was) < 1.1 * step ? reliefLater().heightAt(given, s * grow) + first - base : was)
    // Más allá de donde se para, lo mismo que a su espalda: el mueble al que se arrima no es suelo
    if (s > walk.length && (s >= shut || jumps(z, was))) return (shut = Math.min(shut, s)), was
    // Al buscar un canto se vuelve atrás: de ahí no se sigue
    if (s > at) (at = s), (was = z)
    return z
  }, -more, walk.length + more, (0.02 * size) / grow)
  // Un pie puede estar en un bordillo desde el principio; pero de ahí hacia fuera del camino, tampoco hay escalones que valgan
  const foot = (off: number): number[] => {
    const under = (s: number): number => { const z = reliefLater().heightAt(middle, s); return ground(s, off, z) ?? z }, ends = [0, walk.length].map((s) => under(s) - reliefLater().heightAt(middle, s))
    return reliefLater().lineOf((s) => { if (s >= 0 && s <= walk.length) return under(s); const flat = reliefLater().heightAt(middle, s) + ends[s < 0 ? 0 : 1], z = ground(s, off, flat); return z === null || jumps(z, flat) ? flat : z }, -more, walk.length + more, (0.02 * size) / grow)
  }
  const own = (line: number[]): number[] => line.map((v, i) => (i % 2 ? (v - first) / grow : v)), [mid, left, right] = [middle, foot(side), foot(-side)].map(own)
  if ([mid, left, right].every((l) => reliefLater().isFlat(l) && Math.abs(l[1]) < 0.004)) return null
  const tall = size / grow, flights = reliefLater().flightsOf(mid, who.leg / grow, who.runs)
  const split = reliefLater().splitsOf(mid, left, right, 0.04 * tall)
  return { relief: { side: side / grow, ...(split.length ? { split } : {}), ...(who.long ? { long: who.long / grow } : {}), left, right, body: reliefLater().bodyLine(left, right, flights, walk.length, tall) }, flights, slopes: reliefLater().slopesOf(mid, flights, walk.length, tall) }
}
