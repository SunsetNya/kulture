// La geometría de lo que se dibuja, en las unidades de rayos de la tarjeta. Se queda allí un rato: el dibujo siguiente suele ser la misma escena un instante después, y solo
// sube lo que ha cambiado de forma.

import type { KultureError } from "../core/errors.ts"
import type { Gpu } from "../gpu/device.ts"
import { RayGround, rayGround } from "../gpu/rays.ts"
import { canWave } from "../gpu/waves.ts"
import type { PackedScene } from "../render/types.ts"

/** Lo que se queda sin que nadie dibuje, en milisegundos. */
const IDLE = 15000
type Held = { ground: RayGround; busy: boolean; timer: NodeJS.Timeout | null }
const held = new WeakMap<object, Held>()

/** La geometría de esta escena, ya puesta, y cómo se deja al acabar. null si esta tarjeta no traza rayos por su cuenta o no puede con esta escena. */
export async function holdGround(gpu: Gpu, scene: PackedScene): Promise<{ ground: RayGround; leave: () => void } | null> {
  if (!canWave(gpu, scene) || scene.motion) return null
  try {
    // La de un vídeo es de su escenario
    if (scene.stage) return { ground: (await rayGround(gpu, scene)).ground, leave: () => {} }
    let h = held.get(gpu.device)
    // Dos dibujos a la vez no comparten: el segundo se trae la suya
    const own = !!h?.busy
    if (!h || own) h = { ground: new RayGround(gpu), busy: false, timer: null }
    if (!own) held.set(gpu.device, h)
    if (h.timer) clearTimeout(h.timer)
    h.busy = true
    const { ground } = h, drop = (): void => {
      if (held.get(gpu.device) === h) held.delete(gpu.device)
      if (!gpu.lost) ground.destroy()
    }
    try {
      await ground.update(gpu, scene)
    } catch (e) {
      drop()
      throw e
    }
    return {
      ground,
      leave: () => {
        h.busy = false
        if (own) return drop()
        h.timer = setTimeout(drop, IDLE)
        h.timer.unref()
      },
    }
  } catch (e) {
    if ((e as KultureError).code === "unsupported") return null
    throw e
  }
}
