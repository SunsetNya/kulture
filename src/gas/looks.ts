// Lo que se sabe simular, ya afinado. Todo va en metros de maqueta: una llama de dos metros, una explosión de cuatro. Al pedirlo de otro tamaño se simula la
// misma maqueta y se cambia de escala también el tiempo, como pasa de verdad: lo grande se mueve despacio y lo pequeño, deprisa.

import type { VolumeDef } from "../core/scene.ts"
import type { Vec3 } from "../math/vec.ts"
import type { GasJob, GasSource } from "../gpu/gas.ts"

export type GasLook = {
  readonly does: string
  /** Qué mide `size`, y cuánto mide en la maqueta. */
  readonly what: string
  readonly tall: number
  /** La caja de la maqueta. */
  readonly box: Vec3
  /** true: pasa una vez. false: sale sin parar. */
  readonly burst: boolean
  /** Segundos de maqueta: lo que dura lo que pasa una vez, y lo que se deja correr antes lo que ya estaba en marcha. */
  readonly lasts: number
  readonly warm: number
  /** Pasos por segundo de maqueta. */
  readonly pace: number
  readonly job: Pick<GasJob, "lift" | "weight" | "curl" | "gust" | "drag" | "burn" | "cool" | "chill" | "fade">
  /** Lo que echa desde un punto, y lo que echa la piel de un objeto. */
  readonly from: readonly GasSource[]
  readonly skin: Omit<GasSource, "at" | "shape" | "size">
  readonly look: Pick<VolumeDef, "opacity" | "color" | "forward" | "glow">
  /** Metros de maqueta de llama con los que brilla lo pedido. */
  readonly span: number
}
const FLAME = { color: "#ffa336", edge: "#ff3000", strength: 12, reach: 16 }
export const GAS: Record<string, GasLook> = {
  fire: {
    does: "llamas que bailan, se parten y echan algo de humo", what: "lo alto de la llama", tall: 2, box: [2.4, 2.4, 4], burst: false, lasts: 3, warm: 2.2, pace: 90,
    job: { lift: 10, weight: 0.1, curl: 2.6, gust: { force: 8, size: 0.5, pace: 1.3 }, drag: 0.25, burn: { speed: 2, heat: 1.35, soot: 0.1, swell: 0.26, spark: 0.05 }, cool: 3.4, chill: 1.1, fade: 0.9 },
    from: [{ shape: "disc", at: [0, 0, 0.06], size: [0.42, 0.06], rough: 0.34, grain: 0.2, fuel: 4.6, heat: 2.2 }], skin: { rough: 0.55, grain: 0.34, fuel: 4, heat: 2 },
    look: { opacity: 0.35, color: "#2a2624", forward: 0.2, glow: FLAME }, span: 0.32,
  },
  smoke: {
    does: "columna de humo espeso que sube, se enrosca y se abre", what: "lo alto de la columna", tall: 4, box: [2.8, 2.8, 4.4], burst: false, lasts: 4, warm: 3.4, pace: 60,
    job: { lift: 3.4, curl: 3, gust: { force: 4, size: 0.5, pace: 0.6 }, drag: 0.4, chill: 0.35, cool: 0.3, fade: 0.08 },
    from: [{ shape: "disc", at: [0, 0, 0.08], size: [0.36, 0.1], rough: 0.2, grain: 0.34, smoke: 12, heat: 7 }], skin: { rough: 0.4, grain: 0.4, smoke: 8, heat: 5 },
    look: { opacity: 0.985, color: "#c9cbce", forward: 0.3, glow: null }, span: 0.3,
  },
  steam: {
    does: "vapor blanco y fino, que se deshace al subir", what: "lo alto que llega", tall: 3, box: [2.2, 2.2, 3.6], burst: false, lasts: 4, warm: 3, pace: 60,
    job: { lift: 3, curl: 3.4, gust: { force: 5, size: 0.4, pace: 0.6 }, drag: 0.6, chill: 0.9, cool: 0.5, fade: 0.95 },
    from: [{ shape: "disc", at: [0, 0, 0.05], size: [0.55, 0.06], rough: 0.4, grain: 0.4, smoke: 2.6, heat: 3 }], skin: { rough: 0.5, grain: 0.5, smoke: 1.6, heat: 2 },
    look: { opacity: 0.4, color: "#ffffff", forward: 0.45, glow: null }, span: 0.3,
  },
  explosion: {
    does: "una bola de fuego que revienta, sube y se vuelve humo", what: "lo ancho de la bola de fuego", tall: 3, box: [5, 5, 5], burst: true, lasts: 3, warm: 0, pace: 120,
    job: { lift: 10, weight: 0.3, curl: 3, gust: { force: 16, size: 0.32, pace: 1.4 }, drag: 0.9, burn: { speed: 2.4, heat: 1, soot: 1.3, swell: 1.35, spark: 0.05 }, cool: 2.2, chill: 0.3, fade: 0.16 },
    from: [{ shape: "ball", at: [0, 0, 0.42], size: [0.55], rough: 0.5, grain: 0.38, fuel: 1.7, heat: 1.4, smoke: 0.25, once: true, burst: 6, from: 0, to: 0.04 }, { shape: "ring", at: [0, 0, 0.05], size: [0.55, 0.12], rough: 0.25, grain: 0.25, smoke: 0.8, once: true, burst: 7, from: 0, to: 0.05 }],
    skin: { rough: 0.2, grain: 0.4, fuel: 1.7, heat: 1.4, smoke: 0.25, once: true, from: 0, to: 0.05 },
    look: { opacity: 0.9995, color: "#8a827a", forward: 0.2, glow: { ...FLAME, strength: 9, reach: 12 } }, span: 0.5,
  },
  dust: {
    does: "el polvo de un golpe contra el suelo, que se abre y se enrosca", what: "lo ancho que se abre", tall: 4, box: [6, 6, 2.2], burst: true, lasts: 2.6, warm: 0, pace: 100,
    job: { lift: 2.2, weight: 0.1, curl: 5, gust: { force: 9, size: 0.4, pace: 0.8 }, drag: 0.35, chill: 0.6, fade: 0.3 },
    from: [{ shape: "ring", at: [0, 0, 0.08], size: [0.4, 0.16], rough: 0.3, grain: 0.3, smoke: 60, heat: 9, burst: 16, from: 0, to: 0.16 }], skin: { rough: 0.3, grain: 0.4, smoke: 40, heat: 5, from: 0, to: 0.12 },
    look: { opacity: 0.98, color: "#d6c5ae", forward: 0.35, glow: null }, span: 0.3,
  },
}
