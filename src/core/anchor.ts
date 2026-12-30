// Puntos de una caja por su nombre: «top», «bottom-front», «center».

import { type Box, type Vec3, boxCenter } from "../math/vec.ts"
import { KultureError } from "./errors.ts"

export const SIDES: Record<string, [number, number]> = {
  right: [0, 1], left: [0, -1], back: [1, 1], front: [1, -1], top: [2, 1], bottom: [2, -1],
}
export const SIDE_NAMES = Object.keys(SIDES)

/** Punto de una caja a partir de un ancla: "center", "top", "bottom-front", "top-left-back"... */
export function anchorPoint(box: Box, anchor: string): Vec3 {
  const p = boxCenter(box)
  if (!anchor || anchor === "center") return p
  for (const part of anchor.split(/[-_ ]+/)) {
    const side = SIDES[part]
    if (!side) {
      if (part === "center") continue
      throw new KultureError("bad_params", `Ancla desconocida: "${anchor}".`, {
        hint: 'Un ancla combina lados con guiones: "center", "top", "bottom", "front", "back", "left", "right", "top-front", "bottom-left-back"...',
      })
    }
    p[side[0]] = side[1] > 0 ? box.max[side[0]] : box.min[side[0]]
  }
  return p
}
