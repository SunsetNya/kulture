// El acabado de un vídeo: los mismos pasos en cada fotograma, con lo que cambie con el tiempo en su segundo. Cada fotograma llega como se ve en pantalla: lo que
// pide saber de la escena (a qué distancia está cada punto, de qué objeto es) es solo de una foto.

import { KultureError } from "../core/errors.ts"
import { type Room, develop } from "./lab.ts"
import { type Plate, clamp01 } from "./image.ts"
import { type Asked, atTime, readSteps } from "./steps.ts"

/** Lo que se le pide a un vídeo: la lista tal como se escribió, y de dónde salen las imágenes y las tablas. */
export type Finish = { readonly asked: unknown; readonly image: Room["image"]; readonly table: Room["table"] }
const CURVE: Room["curve"] = { name: "agx", look: { contrast: 1, saturation: 1, warmth: 0, tint: 0, faded: 0, lift: 0, vivid: 0 } }
/** Lo que en pantalla ya es blanco no pasa de 1: el resplandor sale de lo claro, y no de lo que se pasa. */
const BRIGHT = 0.72
const stepsAt = (f: Finish, t: number): Asked[] => readSteps(atTime(f.asked, t)).map((s) => (s.verb === "glow" && s.with.from === undefined ? { ...s, with: { ...s.with, from: BRIGHT } } : s))

/** Un fotograma acabado. `px`: tres o cuatro números por punto, sin multiplicar por lo que tapan. Devuelve cuatro. */
export function finished(f: Finish, px: ArrayLike<number>, channels: 3 | 4, w: number, h: number, i: number, t: number): Uint8Array {
  const n = w * h, d = new Float32Array(n * 4), out = new Uint8Array(n * 4)
  for (let k = 0, p = 0; k < n; k++, p += channels) { const a = channels === 4 ? px[p + 3] / 255 : 1, m = a / 255; d[k * 4] = px[p] * m; d[k * 4 + 1] = px[p + 1] * m; d[k * 4 + 2] = px[p + 2] * m; d[k * 4 + 3] = a }
  const { plate } = develop({ w, h, d, screen: true }, stepsAt(f, t), { image: f.image, table: f.table, curve: CURVE, frame: i }, "screen")
  if (plate.w !== w || plate.h !== h) throw new KultureError("bad_params", "En un vídeo todos los fotogramas miden lo mismo: no va `crop` ni `size`.", { path: "finish", hint: "El tamaño se pide con `width` y `aspect`; el trozo, con otra cámara." })
  for (let k = 0; k < out.length; k += 4) { const a = clamp01(plate.d[k + 3]), m = a > 1e-4 ? 255 / a : 0; for (let c = 0; c < 3; c++) out[k + c] = Math.round(Math.min(255, Math.max(0, plate.d[k + c] * m))); out[k + 3] = Math.round(a * 255) }
  return out
}
/** Prueba los pasos en un cuadro pequeño: lo que esté mal se sabe antes de rodar nada. */
export function tryFinish(f: Finish, from: number, to: number): void {
  const w = 64, h = 36, px = Uint8Array.from({ length: w * h * 4 }, (_, i) => (i % 4 === 3 ? 255 : (i * 37) % 200))
  for (const t of [from, (from + to) / 2]) {
    try { finished(f, px, 4, w, h, 0, t) } catch (e) {
      const k = e as KultureError
      if (k instanceof KultureError && /(depth|object|focus)/.test(String(k.details.path))) throw new KultureError("unsupported", "En un vídeo no se sabe a qué distancia está cada punto ni de qué objeto es: eso es de una foto.", { path: k.details.path as string, hint: "Una zona con circle, box, shape, ramp, light o color, sí. El enfoque se le pide a la cámara: camera.create { fstop, focus }." })
      throw e
    }
  }
}
