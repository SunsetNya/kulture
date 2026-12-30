// Fuerzas de la escena: viento, remolinos, imanes, aire revuelto y sitios donde cuesta moverse. Cada una es un objeto vacío con su receta (`force`), así que se
// mueve, se gira y se anima como cualquier otro. Las físicas (cuerpos, telas, blandos, partículas, muñecos) piden aquí las que les tocan, ya medidas en el
// mundo, y preguntan en cada punto por tres cosas: a qué velocidad va el aire, cuánto tira de lo que haya y cuánto frena. Sin fuerzas no hay nada que preguntar.

import { type Vec3, m4 } from "../math/vec.ts"
import { noise3 } from "../tex/noise.ts"
import { type State, worldMatrix } from "./doc.ts"
import { KultureError } from "./errors.ts"
import { stateAtTime } from "./time.ts"

export const FORCES = ["wind", "swirl", "pull", "push", "stir", "drag"] as const
export type ForceKind = (typeof FORCES)[number]
export type ForceDef = {
  readonly kind: ForceKind
  /** Viento, remolino y aire revuelto: m/s del aire. Atraer y empujar: m/s² a su lado (la gravedad es 9,8). Frenar: por segundo. */
  readonly strength: number
  /** Hasta dónde llega, en metros; se va apagando hacia el borde. 0: a todas partes. */
  readonly radius: number
  /** Del viento, lo a rachas que va. */
  readonly gust: number
  /** Del remolino: a cuánto sube por su eje y a cuánto se cierra hacia él, en m/s. */
  readonly lift: number
  readonly inward: number
  /** Del aire revuelto: lo que mide cada torbellino. */
  readonly grain: number
  readonly seed: number
  /** A qué afecta; sin decirlo, a todo. */
  readonly on?: readonly string[]
}
/** Una fuerza puesta en el mundo: su centro y su eje, seis números por instante (uno solo si está quieta). */
export type Placed = Omit<ForceDef, "on"> & { readonly at: readonly number[] }
export type Placeds = { readonly fps: number; readonly list: readonly Placed[] }

const FPS = 30
/** Kilos por metro cúbico del aire. */
export const AIR_WEIGHT = 1.2

const applies = (state: State, on: readonly string[] | undefined, id: string | null): boolean => {
  if (!on) return true
  for (let o = id ? state.objects.get(id) : undefined; o; o = o.parent ? state.objects.get(o.parent) : undefined) if (on.includes(o.id)) return true
  return false
}

/** ¿Hay alguna? Solo se mira lo vacío: preguntar por lo demás despertaría lo que otros hilos aún están haciendo. */
export const windy = (objects: ReadonlyMap<string, { readonly kind: string; readonly force?: ForceDef }>): boolean => { for (const o of objects.values()) if (o.kind === "empty" && o.force) return true; return false }
/** Las fuerzas que notaría `id` desde el segundo `start`, durante `seconds`. null si no hay ninguna: todo sigue como si esto no existiera. */
export function forcesFor(state: State, id: string | null, start = 0, seconds = 0): Placeds | null {
  // Quien adelanta trabajo en otro hilo no ve la escena entera, pero le dicen si hay alguna (side/ahead-worker.ts)
  if ((state.objects as { calm?: boolean }).calm) return null
  const mine = [...state.objects.values()].filter((o) => o.kind === "empty" && o.force && o.visible && !o.off && applies(state, o.force.on, id))
  if (!mine.length) return null
  const moves = mine.some((o) => { for (let q: typeof o | undefined = o; q; q = q.parent ? state.objects.get(q.parent) : undefined) if (q.motion) return true; return false }), n = moves ? Math.max(1, Math.ceil(seconds * FPS)) + 1 : 1
  const at: number[][] = mine.map(() => [])
  for (let k = 0; k < n; k++) {
    const s = moves ? stateAtTime(state, start + k / FPS) : state
    mine.forEach((o, i) => { const w = worldMatrix(s, s.objects.get(o.id)!), l = Math.hypot(w[8], w[9], w[10]) || 1; at[i].push(w[12], w[13], w[14], w[8] / l, w[9] / l, w[10] / l) })
  }
  return { fps: FPS, list: mine.map((o, i) => { const { on: _, ...f } = o.force!; return { ...f, at: at[i] } }) }
}

const ease = (d: number, r: number): number => { if (!r) return 1; const u = d / r; return u >= 1 ? 0 : (1 - u * u) ** 2 }

/** Lo que hay en cada punto en un instante. `at(t)` lo pone en hora; luego se pregunta punto a punto. */
export class Field {
  readonly airy: boolean
  readonly pulls: boolean
  readonly thicks: boolean
  private readonly all: Placeds
  private readonly now: Float64Array
  private t = 0
  constructor(all: Placeds) {
    this.all = all
    const has = (...k: ForceKind[]): boolean => all.list.some((f) => k.includes(f.kind))
    this.airy = has("wind", "swirl", "stir")
    this.pulls = has("pull", "push")
    this.thicks = has("drag")
    this.now = new Float64Array(all.list.length * 6)
    this.at(0)
  }
  at(t: number): this {
    this.t = t
    this.all.list.forEach((f, i) => {
      const n = f.at.length / 6, x = Math.min(n - 1, Math.max(0, t * this.all.fps)), a = Math.floor(x), b = Math.min(n - 1, a + 1), u = x - a
      for (let k = 0; k < 6; k++) this.now[i * 6 + k] = f.at[a * 6 + k] * (1 - u) + f.at[b * 6 + k] * u
    })
    return this
  }
  /** A qué velocidad va ahí el aire: lo suma a `out` desde `o`. */
  air(x: number, y: number, z: number, out: { [k: number]: number }, o = 0): void {
    const { t, now, all: { list } } = this
    for (let i = 0; i < list.length; i++) {
      const f = list[i], c = i * 6, dx = x - now[c], dy = y - now[c + 1], dz = z - now[c + 2], ax = now[c + 3], ay = now[c + 4], az = now[c + 5]
      if (f.kind === "wind") {
        const k = ease(Math.hypot(dx, dy, dz), f.radius) * f.strength
        if (!k) continue
        // No sopla parejo: lleva remolinos que viajan con él, como el viento propio de una tela (cloth/solver.ts)
        const q = 1.6, ux = (x - ax * f.strength * t) * q, uy = (y - ay * f.strength * t) * q, uz = (z - az * f.strength * t) * q, gale = k * (1 + 0.6 * f.gust * noise3(t * 0.9, 3.3, 7.7, f.seed + 5)), swirl = (0.18 + 0.5 * f.gust) * Math.abs(k)
        out[o] += ax * gale + swirl * noise3(ux, uy, uz, f.seed + 11)
        out[o + 1] += ay * gale + swirl * noise3(ux, uy, uz, f.seed + 12)
        out[o + 2] += az * gale + 0.6 * swirl * noise3(ux, uy, uz, f.seed + 13)
      } else if (f.kind === "swirl") {
        const h = dx * ax + dy * ay + dz * az, rx = dx - h * ax, ry = dy - h * ay, rz = dz - h * az, r = Math.hypot(rx, ry, rz), k = ease(r, f.radius)
        if (!k) continue
        // Gira como un cuerpo cerca del eje, y desde ahí se va apagando: lo más rápido, a un tercio de su radio
        const core = f.radius / 3, spin = r > 1e-9 ? (f.strength * k * (r < core ? r / core : 1)) / (r * SWIRL) : 0, shut = r > 1e-9 ? (-f.inward * k * Math.min(1, r / core)) / r : 0, up = f.lift * k
        out[o] += (ay * rz - az * ry) * spin + rx * shut + ax * up
        out[o + 1] += (az * rx - ax * rz) * spin + ry * shut + ay * up
        out[o + 2] += (ax * ry - ay * rx) * spin + rz * shut + az * up
      } else if (f.kind === "stir") {
        const k = ease(Math.hypot(dx, dy, dz), f.radius) * f.strength * 1.6
        if (!k) continue
        const q = 1 / f.grain, w = t * 0.35 * Math.max(1, f.strength) * q
        for (let e = 0; e < 3; e++) out[o + e] += k * noise3(x * q + 17.3 * e, y * q - 9.1 * e, z * q + w, f.seed + 31 + e)
      }
    }
  }
  /** Cuánto tira ahí de lo que haya, en m/s²: lo suma. */
  pull(x: number, y: number, z: number, out: { [k: number]: number }, o = 0): void {
    const { now, all: { list } } = this
    for (let i = 0; i < list.length; i++) {
      const f = list[i], c = i * 6
      if (f.kind !== "pull" && f.kind !== "push") continue
      const dx = now[c] - x, dy = now[c + 1] - y, dz = now[c + 2] - z, d = Math.hypot(dx, dy, dz), soft = f.radius ? f.radius * 0.08 : 0.1
      // Junto al centro no tira de golpe hacia un lado y hacia el otro: se apaga, y lo atrapado se queda
      const k = ((f.kind === "pull" ? 1 : -1) * f.strength * ease(d, f.radius)) / Math.hypot(d, soft)
      out[o] += dx * k
      out[o + 1] += dy * k
      out[o + 2] += dz * k
    }
  }
  /** Cuánto frena ahí, por segundo. */
  thick(x: number, y: number, z: number): number {
    const { now, all: { list } } = this
    let k = 0
    for (let i = 0; i < list.length; i++) if (list[i].kind === "drag") k += list[i].strength * ease(Math.hypot(x - now[i * 6], y - now[i * 6 + 1], z - now[i * 6 + 2]), list[i].radius)
    return k
  }
}
/** Lo que queda de un remolino a un tercio de su radio: `strength` es su velocidad ahí, la mayor. */
const SWIRL = (1 - 1 / 9) ** 2

/** Lo que lee de un archivo, o del que la crea: números en su sitio. */
export function checkedForce(raw: any, whose: string): ForceDef {
  const n = (v: unknown, or: number, min: number, max: number): number => (typeof v === "number" && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : or)
  if (!raw || !FORCES.includes(raw.kind)) throw new KultureError("bad_params", `${whose}: no es una fuerza que conozca.`, { hint: `Hay: ${FORCES.join(", ")}.` })
  return {
    kind: raw.kind, strength: n(raw.strength, 5, -1e4, 1e4), radius: n(raw.radius, 0, 0, 1e5), gust: n(raw.gust, 0.3, 0, 3), lift: n(raw.lift, 0, -1e4, 1e4), inward: n(raw.inward, 0, -1e4, 1e4), grain: n(raw.grain, 0.5, 1e-3, 1e4), seed: n(raw.seed, 1, 0, 1e9),
    ...(Array.isArray(raw.on) && raw.on.every((x: unknown) => typeof x === "string") ? { on: raw.on } : {}),
  }
}

/** El giro (Euler en grados) que pone el eje de una fuerza, su +Z, mirando hacia `to`. */
export function aimed(to: Vec3): Vec3 {
  const l = Math.hypot(...to) || 1, z: Vec3 = [to[0] / l, to[1] / l, to[2] / l], up: Vec3 = Math.abs(z[2]) > 0.999 ? [0, 1, 0] : [0, 0, 1]
  const x0: Vec3 = [up[1] * z[2] - up[2] * z[1], up[2] * z[0] - up[0] * z[2], up[0] * z[1] - up[1] * z[0]], xl = Math.hypot(...x0) || 1, x: Vec3 = [x0[0] / xl, x0[1] / xl, x0[2] / xl], y: Vec3 = [z[1] * x[2] - z[2] * x[1], z[2] * x[0] - z[0] * x[2], z[0] * x[1] - z[1] * x[0]]
  return m4.decompose([...x, 0, ...y, 0, ...z, 0, 0, 0, 0, 1] as any).r
}
