// Quitar de un personaje lo que puso una orden que hace varias cosas, para volver a hacerla.

import type { Motion } from "../core/motion.ts"
import { without } from "../rig/cut.ts"
import { withoutPart as plain } from "./motion.ts"

/** Sin lo que puso una orden, por su nombre; undefined si no queda nada. Si suena lo mismo, es la misma lista: así no hay que volver a mirar cada pisada. */
export function withoutPart(motion: Motion | undefined, name: string): Motion | undefined {
  const plays = motion?.plays
  if (!plays) return plain(motion, name)
  const mine = plays.some((x) => x.part === name), out = plain(mine ? { ...motion, plays: without(plays, name) } : motion, name)
  return out && !mine ? { ...out, plays } : out
}
