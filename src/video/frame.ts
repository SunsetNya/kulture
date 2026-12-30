// Un fotograma de un montaje: se lee, se ajusta a la medida de la película, se funde con el del otro plano si toca, se mira (watch.ts) y se deja en
// los colores del vídeo. Lo hace un hilo de la cuadrilla (side/hand.ts), o este mismo si no la hay.

import { readFileSync } from "node:fs"
import { KultureError } from "../core/errors.ts"
import { readImage } from "../io/image.ts"
import type { Result } from "../side/hand.ts"
import { blend } from "./blend.ts"
import { toNV12 } from "./color.ts"
import { type Glance, glance } from "./watch.ts"

/** Un archivo de imagen: `file`, dónde está; `name` y `path`, cómo contarlo si algo no cuadra. */
export type Source = { file: string; name: string; path: string }
export type FrameWork = {
  width: number; height: number
  /** Lo que mide la miniatura. */
  thumb: readonly [number, number]
  /** De dónde sale, y con qué se funde y cuánto se ve de ello. O sus píxeles, si ya se ha leído. */
  from: Source | Uint8Array; mix?: { from: Source; k: number }
  /** Cuánto tapa el negro del principio o el del final. */
  veil: number
  /** "draw": hay que escribir encima, se devuelve en RGB y sin mirar. "nv12" o "rgb": acabado, para el codificador que lo espera así. */
  as: "draw" | "nv12" | "rgb"
}
/** `size`: lo que medía la imagen. */
export type Shown = { px: Uint8Array; seen: Glance | null; size: readonly [number, number] }

function read({ file, name, path }: Source): { px: Uint8Array; w: number; h: number; ch: 3 | 4 } {
  const i = readImage(readFileSync(file), name)
  if (i.channels !== 3 && i.channels !== 4) throw new KultureError("bad_params", `"${name}" no es una imagen en color.`, { path, received: name })
  return { px: i.bits === 16 ? Uint8Array.from(i.data, (v) => v >> 8) : (i.data as Uint8Array), w: i.width, h: i.height, ch: i.channels }
}
/** Una imagen en RGB y a esa medida. Uno o dos píxeles de diferencia (un plano se rodó a 669 de alto y otro a 670) no son otro tamaño: se repite el canto. */
function fitted(s: Source, width: number, height: number): { px: Uint8Array; w: number; h: number } {
  const { px, w, h, ch } = read(s)
  if (Math.abs(w - width) > 2 || Math.abs(h - height) > 2) throw new KultureError("bad_params", `"${s.name}" mide ${w} × ${h}, y la película, ${width} × ${height}: todos los planos tienen que medir lo mismo.`, { path: s.path, received: s.name })
  if (ch === 3 && w === width && h === height) return { px, w, h }
  const out = new Uint8Array(width * height * 3)
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const a = (Math.min(y, h - 1) * w + Math.min(x, w - 1)) * ch, b = (y * width + x) * 3
    out[b] = px[a]
    out[b + 1] = px[a + 1]
    out[b + 2] = px[a + 2]
  }
  return { px: out, w, h }
}

export function frameWork({ width, height, thumb, from, mix, veil, as }: FrameWork): Result<"frame"> {
  const { px, w, h } = from instanceof Uint8Array ? { px: from, w: width, h: height } : fitted(from, width, height)
  if (mix) blend(px, 3, fitted(mix.from, width, height).px, mix.k)
  if (as !== "draw" && veil > 0) blend(px, 3, "#000000", veil)
  const seen = as === "draw" ? null : glance(px, width, height, 3, ...thumb), out = as === "nv12" ? toNV12(px, width, height, 3) : px.byteLength === px.buffer.byteLength ? px : px.slice()
  return { out: { px: out, seen, size: [w, h] }, transfer: [out.buffer as ArrayBuffer, ...(seen ? [seen.thumb.buffer as ArrayBuffer] : [])] }
}
