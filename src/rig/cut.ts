// Quien se sienta se queda sentado hasta que empieza otra cosa. Aquí se apunta en la línea de tiempo quién cortó esa postura, para que al quitar o
// rehacer aquella orden vuelva a quedarse como estaba.

import type { Play } from "../core/motion.ts"

/** Una animación que se quedaba en su último instante hasta que empezó otra orden (`by`), con el final que tenía. */
export type Kept = Play & { readonly cut?: { readonly by: string; readonly end?: number } }

/** Lo que suena, sin lo que puso una orden y con lo que ella cortó otra vez en su sitio. */
export const without = (plays: readonly Play[], part: string): readonly Play[] => plays.filter((p) => p.part !== part).map((p: Kept) => {
  if (p.cut?.by !== part) return p
  const { cut, ...rest } = p
  return { ...rest, ...(cut.end !== undefined ? { end: cut.end } : {}), hold: true }
})
