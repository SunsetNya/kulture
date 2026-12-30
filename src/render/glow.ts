// Lo que brilla sin ser una luz: la llama de un farol, una pantalla, una ventana encendida. Para el trazador son mallas, y si solo se las
// encuentra por casualidad, lo que alumbran sale lleno de puntos. Aquí se hace la lista de sus triángulos, con lo que da cada uno, para que
// el camino pueda apuntarles como a una luz más (aim.ts y emitters.wgsl).
//
// Va en dos pisos. Una PIEZA es una malla que brilla, o una copia suya, donde esté: la lista de piezas se hace en cada fotograma. Qué
// triángulos suyos brillan, y cuánto pesa cada uno, no cambia aunque la pieza se mueva o parpadee: eso es su TABLA, y se hace una vez.
//
// Los triángulos van por su número en la malla, que se sabe sin colocar nada. En qué puesto los tiene cada trazador son los ASIENTOS: el árbol de aquí
// los guarda en el orden de sus hojas, y las unidades de trazado de la tarjeta, malla a malla (src/gpu/rays.ts).

import { type Mat4, m4 } from "../math/vec.ts"
import type { TriBuffers } from "../mesh/mesh.ts"
import { SURF, SURF_SIZE } from "../tex/types.ts"
import type { PackedObject } from "./types.ts"

/** Los triángulos de una malla que brillan, por su número. */
export type GlowTable = {
  /** Hasta dónde llega la parte de cada uno, de 0 a 1. */
  upTo: Float32Array
  tri: Uint32Array
}
/** Dónde tiene un trazador cada pieza: su copia (−1: va colocada), el primer triángulo de su forma y, por triángulo de su tabla, qué puesto ocupa en ella. */
export type GlowSeat = { copy: number; start: number; place: Uint32Array }
/** Todo lo que brilla en la escena. Clonable. */
export type Glow = {
  /** Lo que dan entre todas: lo que brilla cada una por su superficie en el mundo. */
  total: number
  /** Hasta dónde llega la parte de cada pieza, de 0 a 1. */
  upTo: Float32Array
  /** Por pieza: su objeto y su tabla. */
  at: Int32Array
  tables: GlowTable[]
  /** Por pieza, dónde la tiene el árbol de cajas. Obliga a levantarlo. */
  readonly seats: readonly GlowSeat[]
}
export const GLOW_AT = 2

/** Lo que brilla una ranura, de media: luminancia por lo que tapa. Tiene que salir igual en la tarjeta (shineOf en emitters.wgsl). */
export const shine = (mean: ArrayLike<number>, at: number): number => (0.2126 * mean[at + SURF.ER] + 0.7152 * mean[at + SURF.EG] + 0.0722 * mean[at + SURF.EB]) * mean[at + SURF.OPACITY]

const tables = new WeakMap<TriBuffers, Map<string, { table: GlowTable; area: number } | null>>()
/** La tabla de una malla. `power`: lo que brilla cada ranura. `area`: la suma de sus triángulos, cada uno por lo suyo, en el espacio de la malla. */
function tableOf(tri: TriBuffers, power: readonly number[]): { table: GlowTable; area: number } | null {
  // Cuando algo se enciende poco a poco, el reparto entre sus triángulos es el mismo: la clave no mira cuánto brilla, sino qué ranura más
  const top = Math.max(...power), key = power.map((p) => Math.round((p / top) * 4096)).join()
  let by = tables.get(tri)
  if (!by) tables.set(tri, (by = new Map()))
  const known = by.get(key)
  if (known !== undefined) return known
  const { P, corner: C } = tri, n = tri.triFace.length, list: number[] = [], sums: number[] = []
  let sum = 0
  for (let t = 0; t < n; t++) {
    const own = power[tri.triMaterial[t] < power.length ? tri.triMaterial[t] : 0]
    if (!(own > 0)) continue
    const a = C[t * 3] * 3, b = C[t * 3 + 1] * 3, c = C[t * 3 + 2] * 3, ax = P[b] - P[a], ay = P[b + 1] - P[a + 1], az = P[b + 2] - P[a + 2], bx = P[c] - P[a], by = P[c + 1] - P[a + 1], bz = P[c + 2] - P[a + 2]
    const x = ay * bz - az * by, y = az * bx - ax * bz, z = ax * by - ay * bx, w = (Math.sqrt(x * x + y * y + z * z) / 2) * (own / top)
    if (!(w > 0)) continue
    list.push(t)
    sums.push((sum += w))
  }
  const made = sum > 0 ? { table: { upTo: Float32Array.from(sums, (s) => s / sum), tri: Uint32Array.from(list) }, area: sum } : null
  if (made) made.table.upTo[sums.length - 1] = 1
  if (by.size >= 8) by.delete(by.keys().next().value!)
  by.set(key, made)
  return made
}

const places = new WeakMap<object, WeakMap<GlowTable, Uint32Array>>()
/** Los puestos de los triángulos de una tabla en una lista ordenada de otra manera: `order[i]` es el triángulo que va en el puesto i. */
export function placesOf(order: ArrayLike<number> & object, table: GlowTable): Uint32Array {
  let by = places.get(order)
  if (!by) places.set(order, (by = new WeakMap()))
  let own = by.get(table)
  if (!own) {
    const back = new Uint32Array(order.length)
    for (let i = 0; i < order.length; i++) back[order[i]] = i
    by.set(table, (own = table.tri.map((t) => back[t])))
  }
  return own
}

/**
 * La lista de lo que brilla, sin sus asientos. null si nada. `of`: la malla de cada objeto y dónde está. `sky`: lo que brilla de media el cielo. Lo que no
 * llega a eso (una tela con una pizca de luz propia) no es una lámpara: apuntarle no quita ruido, que el cielo ya está por todas partes, y con un personaje
 * entero en la lista cada fotograma cuesta casi la mitad más. Se marca (`faint`), para que quien lo encuentre no reparta con nadie.
 */
export function glowOf(objects: readonly PackedObject[], of: (i: number) => { tri: TriBuffers; world: Mat4; away: boolean }, sky: () => number = () => 0): Omit<Glow, "seats"> | null {
  const at: number[] = [], sums: number[] = [], used: GlowTable[] = []
  let total = 0, ambient = -1
  objects.forEach((o, i) => {
    const slots = o.slotMean.length / SURF_SIZE
    // Un líquido que brilla se queda como estaba: dentro de su vaso, el camino no ve su borde
    if (o.liquid) return
    let any = false
    for (let s = 0; s < slots; s++) if (shine(o.slotMean, s * SURF_SIZE) > 0) any = true
    if (!any) return
    if (ambient < 0) ambient = sky()
    let most = 0
    for (let s = 0; s < slots; s++) most = Math.max(most, shine(o.slotMean, s * SURF_SIZE))
    if (most < ambient) return void (o.faint = true)
    const { tri, world, away } = of(i)
    if (away) return
    const power = Array.from({ length: slots }, (_, s) => shine(o.slotMean, s * SURF_SIZE)), made = tableOf(tri, power)
    if (!made) return
    const give = made.area * Math.max(...power) * Math.abs(m4.det3(world)) ** (2 / 3)
    if (!(give > 0)) return
    let table = used.indexOf(made.table)
    if (table < 0) table = used.push(made.table) - 1
    at.push(i, table)
    sums.push((total += give))
  })
  if (!(total > 0)) return null
  const upTo = Float32Array.from(sums, (s) => s / total)
  upTo[upTo.length - 1] = 1
  return { total, upTo, at: Int32Array.from(at), tables: used }
}
