// Lo que pesa y lo gordo que es cada hueso de un cuerpo, y con qué fuerza lo sujetan sus músculos. De una persona, lo que han medido otros (Winter, «Biomechanics and
// Motor Control of Human Movement», tabla 4.1); de un animal, lo que ocupa cada parte. Con eso, heft.ts mueve un cuerpo que pesa.

import { v3 } from "../math/vec.ts"
import { type RigDef, tall } from "./rig.ts"
import { type Body, bodyOf } from "./gait.ts"
import { buildOf } from "./stance.ts"
import type { Lump, Muscle } from "./heft.ts"

/** Qué parte de un cuerpo es un hueso. */
export type Part = "root" | "spine" | "neck" | "head" | "arm" | "forearm" | "hand" | "thigh" | "shin" | "foot" | "tail"
/** Cómo sujeta cada parte alguien de 1,70 que hace lo suyo sin pensar: las veces por segundo a las que tiembla si se la empuja, y lo que se frena. */
const HOLD: { readonly [k in Part]: Muscle } = {
  root: { rate: 3, damp: 0.6 }, spine: { rate: 3.4, damp: 0.5 }, neck: { rate: 3.2, damp: 0.5 }, head: { rate: 3, damp: 0.5 }, arm: { rate: 2.2, damp: 0.38 }, forearm: { rate: 2.6, damp: 0.36 }, hand: { rate: 3.4, damp: 0.38 },
  thigh: { rate: 3.4, damp: 0.5 }, shin: { rate: 3.4, damp: 0.45 }, foot: { rate: 5, damp: 0.5 }, tail: { rate: 1.8, damp: 0.3 },
}
/** Su grueso, de su eje a la piel, en alturas del cuerpo. */
const THICK: { readonly [k in Part]: number } = { root: 0.068, spine: 0.066, neck: 0.03, head: 0.05, arm: 0.026, forearm: 0.021, hand: 0.018, thigh: 0.042, shin: 0.029, foot: 0.02, tail: 0.02 }

export type Bulk = { readonly body: Body; readonly lumps: readonly Lump[]; readonly part: ReadonlyMap<string, Part>; readonly size: number }
/** Las partes que pesan de un cuerpo de dos o cuatro patas, en kilos; null si no se sabe qué es cada hueso. `kilos`: lo que pesa entero (sin decirlo, lo normal para lo alto que es). `metre`: lo que mide en el mundo un metro del esqueleto. */
export function lumpsOf(rig: RigDef, metre = 1, kilos?: number): Bulk | null {
  const body = bodyOf(rig)
  if (!body) return null
  const size = tall(rig), by = new Map(rig.bones.map((b) => [b.name, b])), part = new Map<string, Part>(), build = buildOf(rig), put = (n: string | null | undefined, p: Part): void => { if (n && !part.has(n)) part.set(n, p) }
  put(body.root, "root")
  body.spine.forEach((n) => put(n, "spine"))
  put(body.neck.at(-1), "head")
  body.neck.forEach((n) => put(n, "neck"))
  for (const a of body.arms) put(a.top, "arm"), put(a.low, "forearm"), put(a.end, "hand")
  for (const l of body.legs) put(l.top, "thigh"), put(l.low, "shin"), put(l.end, "foot")
  body.tail.forEach((n) => put(n, "tail"))
  // Alguien de 1,70 pesa unos 65; el doble de alto, ocho veces más
  const whole = kilos ?? 65 * ((size * metre) / 1.7) ** 3, long = (n: string): number => v3.dist(by.get(n)!.head, by.get(n)!.tail), share = new Map<string, { m: number; at: number }>()
  if (build) for (const { i, at, m } of build.mass) share.set(rig.bones[i].name, { m, at })
  for (const [n, p] of part) if (!share.has(n)) share.set(n, { m: build ? (p === "neck" ? 0.012 : 0.004) : 9 * long(n) * THICK[p] ** 2 * size ** -3 * Math.PI, at: 0.5 })
  const sum = [...share.values()].reduce((s, x) => s + x.m, 0)
  return { body, part, size, lumps: rig.bones.flatMap((b): Lump[] => { const s = share.get(b.name), p = part.get(b.name); return s && p ? [{ bone: b.name, mass: (whole * s.m) / sum, at: s.at, thick: THICK[p] * size }] : [] }) }
}
/** El músculo de una parte en un cuerpo de esos metros: lo grande va más despacio. `tone`: 1, lo normal; menos, más flojo. */
export const muscleOf = (p: Part, metres: number, tone: number): Muscle => { const { rate, damp } = HOLD[p], k = Math.sqrt(1.7 / Math.max(0.05, metres)); return { rate: rate * k * tone, damp } }
