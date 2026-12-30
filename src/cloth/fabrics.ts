// Los tejidos, aparte de quien los simula: la ayuda y las órdenes solo necesitan esta lista.

import type { Fabric } from "./solver.ts"

/** Tejidos corrientes, con cifras del orden de las que se miden en laboratorio. */
export const FABRICS: Record<string, Fabric & { does: string }> = {
  silk: { does: "seda: cae en pliegues finos y pegados", density: 0.07, stretch: 3000, shear: 12, bend: 3e-6, thickness: 0.0003, friction: 0.25 },
  cotton: { does: "algodón: sábanas, camisas, servilletas", density: 0.15, stretch: 5000, shear: 45, bend: 1e-5, thickness: 0.0005, friction: 0.5 },
  linen: { does: "lino: manteles y cortinas, con arrugas más tiesas", density: 0.2, stretch: 7000, shear: 70, bend: 2.5e-5, thickness: 0.0007, friction: 0.5 },
  wool: { does: "lana: mantas, pliegues anchos y blandos", density: 0.35, stretch: 3500, shear: 60, bend: 5e-5, thickness: 0.003, friction: 0.65 },
  velvet: { does: "terciopelo: cortinas pesadas de ondas anchas", density: 0.4, stretch: 5000, shear: 70, bend: 6e-5, thickness: 0.002, friction: 0.6 },
  denim: { does: "vaquero o lona: tiesa, marca dobleces", density: 0.42, stretch: 12000, shear: 220, bend: 2e-4, thickness: 0.0012, friction: 0.6 },
  canvas: { does: "lona encerada o tela de montaña: no da de sí ni al sesgo, y al amontonarse hace crestas y picos", density: 0.36, stretch: 9000, shear: 2500, bend: 2e-4, thickness: 0.0012, friction: 0.55 },
  leather: { does: "cuero: muy tieso, dobla en curvas grandes", density: 0.9, stretch: 20000, shear: 4000, bend: 1.5e-3, thickness: 0.0015, friction: 0.55 },
}
