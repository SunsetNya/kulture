// Desde dónde mira la persona en el visor, tal como llega escrito en la dirección (GET /api/live).

import type { Vec3 } from "../math/vec.ts"
import { KultureError } from "./errors.ts"

/** Desde dónde se mira, y cuánto se ve. */
export type Gaze = {
  eye: Vec3
  aim: Vec3
  /** Tangente de medio ángulo de visión, en vertical. */
  tan: number
  width: number
  height: number
  /** Cuánto se aparta el centro de la mirada del centro de la imagen, en píxeles: los paneles tapan un lado. */
  shift: readonly [number, number]
  samples: number
  /** El segundo de la animación; sin él, la escena de partida. */
  time?: number
}

/** Lo mayor que se traza para mirar: más no se nota, y tarda. */
export const LIVE_PIXELS = 3_200_000

/** Una mirada, de lo que llega escrito en la dirección. */
export function readGaze(p: URLSearchParams): Gaze {
  const list = (k: string, n: number): number[] => {
    const v = (p.get(k) ?? "").split(",").map(Number)
    if (v.length !== n || !v.every((x) => Number.isFinite(x) && Math.abs(x) < 1e7)) throw new KultureError("bad_params", `\`${k}\` son ${n} números separados por comas.`, { path: k })
    return v
  }
  const eye = list("eye", 3) as Vec3, aim = list("aim", 3) as Vec3, [width, height] = list("size", 2).map(Math.round), shift = p.has("shift") ? list("shift", 2) as [number, number] : [0, 0] as const
  const tan = Number(p.get("tan")), samples = Math.round(Number(p.get("samples") ?? 16)), time = p.has("time") ? Number(p.get("time")) : undefined
  if (!(width >= 16 && height >= 16 && width * height <= LIVE_PIXELS)) throw new KultureError("bad_params", "Ese tamaño no vale para mirar.", { path: "size", received: [width, height] })
  if (!(tan > 1e-4 && tan < 20)) throw new KultureError("bad_params", "`tan` es la tangente de medio ángulo de visión.", { path: "tan" })
  if (!(samples >= 1 && samples <= 256)) throw new KultureError("bad_params", "`samples` va de 1 a 256.", { path: "samples" })
  if (Math.hypot(eye[0] - aim[0], eye[1] - aim[1], eye[2] - aim[2]) < 1e-9) throw new KultureError("bad_params", "El ojo y lo que mira son el mismo punto.", { path: "aim" })
  if (Math.abs(shift[0]) > width || Math.abs(shift[1]) > height) throw new KultureError("bad_params", "El centro no puede quedar tan fuera de la imagen.", { path: "shift" })
  return { eye, aim, tan, width, height, shift, samples, ...(time !== undefined && Number.isFinite(time) ? { time: Math.max(0, time) } : {}) }
}
