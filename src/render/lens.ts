// Por dónde sale el rayo de un punto de la imagen, con cualquier cámara: la de siempre, sin perspectiva, un ojo de pez o la esfera desenrollada; con un
// ojo o con dos. Gemela de src/gpu/wgsl/lens.wgsl, donde está también la vuelta (en qué punto cae uno del mundo).

import { unbent } from "../core/eye.ts"
import type { PackedCamera } from "./types.ts"

/** Cuánto se corre el centro de lo que se traza, en medias anchuras suyas: lo que toca por ser un trozo y lo que se corre la lente. */
export const offOf = ({ crop, shift }: PackedCamera): [number, number] => [(crop?.x ?? 0) + (shift ? shift[0] / (crop?.w ?? 1) : 0), (crop?.y ?? 0) + (shift ? shift[1] / (crop?.h ?? 1) : 0)]
/** Los rayos no salen como los de una cámara corriente: el fondo se apunta con cada uno, y no se calcula al revelar. */
export const strange = (c: PackedCamera): boolean => c.lensR > 0 || !!c.round || !!c.fish || !!c.stereo
/** El ángulo que ocupa un píxel (con `texels` o sin perspectiva no se usa). */
export const pixelAngle = (c: PackedCamera, width: number): number => ((c.round ? 2 * Math.PI : 2) * c.tanX * (c.stereo && !c.stereo.over ? 2 : 1)) / width
/** Lo que la tarjeta necesita saber de una cámara que no es la de siempre: `gaze` y `piece` de Glass (lens.wgsl). */
export const gazeOf = ({ fish, stereo, crop, shift }: PackedCamera): number[] => [fish?.cut ?? 0, stereo?.half ?? 0, stereo?.converge ?? 0, stereo ? (stereo.over ? 2 : 1) : 0, crop?.w ?? 1, crop?.h ?? 1, shift?.[0] ?? 0, shift?.[1] ?? 0]
/** Con dos ojos, de cuál es ese sitio de lo que se traza (0 a 1): −1, el izquierdo; 1, el derecho; 0 si solo hay uno. */
export function sideOf(c: PackedCamera, gx: number, gy: number): number {
  if (!c.stereo) return 0
  const { x = 0, y = 0, w = 1, h = 1 } = c.crop ?? {}
  return (c.stereo.over ? 0.5 - 0.5 * (1 - gy * 2 + y) * h : 0.5 + 0.5 * (gx * 2 - 1 + x) * w) >= 0.5 ? 1 : -1
}
/** Cerca de los polos los dos ojos se juntan: allí no hay un lado hacia el que separarlos. */
const poles = (up: number): number => { const t = Math.min(1, Math.max(0, (Math.abs(up) - 1.05) / 0.35)); return 1 - t * t * (3 - 2 * t) }

/** Deja en `out` de dónde sale y hacia dónde (seis números). `eye`: dónde está la cámara en ese instante. false: fuera del círculo del ojo de pez. */
export function lineOf(c: PackedCamera, gx: number, gy: number, side: number, out: Float64Array): boolean {
  const [ox, oy] = offOf(c), { eye: E, right: R, up: U, forward: F, stereo } = c
  let px = (gx * 2 - 1 + ox) * c.tanX, py = (1 - gy * 2 + oy) * c.tanY
  if (side && stereo) {
    const { x = 0, y = 0, w = 1, h = 1 } = c.crop ?? {}, half = 0.5 * (side + 1)
    let wx = 0.5 + 0.5 * (gx * 2 - 1 + x) * w, wy = 0.5 - 0.5 * (1 - gy * 2 + y) * h
    if (stereo.over) wy = wy * 2 - half
    else wx = wx * 2 - half
    px = ((wx * 2 - 1 + (c.shift?.[0] ?? 0)) * c.tanX) / w
    py = ((1 - wy * 2 + (c.shift?.[1] ?? 0)) * c.tanY) / h
  }
  const apart = side && stereo ? side * stereo.half : 0
  let a: number, b: number, d: number, sx = apart, sf = 0, lit = true
  out[0] = E[0]
  out[1] = E[1]
  out[2] = E[2]
  if (c.round) {
    const across = px * Math.PI, up = (py * Math.PI) / 2
    a = Math.cos(up) * Math.cos(across)
    b = Math.cos(up) * Math.sin(across)
    d = Math.sin(up)
    // En media esfera los dos ojos miran al frente; en la entera, giran con la cabeza
    if (apart && c.tanX / (c.crop?.w ?? 1) >= 0.75) (sx = apart * poles(up) * Math.cos(across)), (sf = -apart * poles(up) * Math.sin(across))
  } else if (c.fish) {
    const r = Math.hypot(px, py), k = r < 1e-9 ? 1 : Math.sin(r) / r
    a = Math.cos(r)
    b = px * k
    d = py * k
    lit = !c.fish.cut || r <= c.fish.cut
  } else {
    if (c.bend) {
      const k = unbent(c.bend, px * px + py * py)
      px *= k
      py *= k
    }
    if (apart) px -= apart * stereo!.converge
    if (c.ortho) {
      for (let i = 0; i < 3; i++) (out[i] += R[i] * px + U[i] * py), (out[3 + i] = F[i])
      return true
    }
    const l = 1 / Math.sqrt(1 + px * px + py * py)
    a = l
    b = px * l
    d = py * l
  }
  for (let i = 0; i < 3; i++) {
    if (apart) out[i] += R[i] * sx + F[i] * sf
    out[3 + i] = F[i] * a + R[i] * b + U[i] * d
  }
  return lit
}
