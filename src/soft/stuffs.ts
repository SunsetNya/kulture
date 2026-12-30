// De qué puede ser algo blando, aparte de quien lo simula: la ayuda y las órdenes solo necesitan esta lista.

import type { Soft } from "./solver.ts"

export const SOFTS: { readonly [name: string]: Soft & { readonly does: string } } = {
  hard: { does: "dura: piedra, metal, madera; no cede, y aplasta a las otras", give: 0, poisson: 0.3, damp: 0, friction: 0.5, keep: 0, kg: 700 },
  jelly: { does: "gelatina o flan: tiembla un buen rato", give: 0.1, poisson: 0.47, damp: 1.2, friction: 0.35, keep: 0, kg: 1000 }, rubber: { does: "goma: bota", give: 0.006, poisson: 0.45, damp: 0.6, friction: 0.8, keep: 0, kg: 900 },
  foam: { does: "espuma o esponja: cede y vuelve despacio", give: 0.04, poisson: 0.3, damp: 30, friction: 0.7, keep: 0, kg: 40 }, marshmallow: { does: "nube de azúcar, peluche: blando y sin rebote", give: 0.07, poisson: 0.35, damp: 60, friction: 0.7, keep: 0, kg: 120 },
  dough: { does: "masa o plastilina: se queda como cae", give: 0.12, poisson: 0.47, damp: 60, friction: 0.9, keep: 0.9, kg: 1100 }, balloon: { does: "globo con agua: se aplasta, se ensancha y tiembla", give: 0.2, poisson: 0.485, damp: 1.5, friction: 0.5, keep: 0, kg: 1000 },
}
