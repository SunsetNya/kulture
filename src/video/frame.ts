// Un fotograma de un montaje: se lee, se ajusta a la medida de la película, se funde con el del otro plano si toca, se mira (watch.ts) y se deja en
// los colores del vídeo. Lo hace un hilo de la cuadrilla (side/hand.ts), o este mismo si no la hay.

import { readFileSync } from "node:fs"
import { KultureError } from "../core/errors.ts"
import { readImage } from "../io/image.ts"
import type { Result } from "../side/hand.ts"
import { between } from "./between.ts"
import { blend } from "./blend.ts"
import { toNV12 } from "./color.ts"
import { type Fit, type Laid, fit, lay, lean, resize, warped } from "./fit.ts"
import { type Way, turnover } from "./turnover.ts"
import { type Glance, glance } from "./watch.ts"
import type { Quad, Warp } from "../track/steady.ts"

/**
 * Un archivo de imagen: `file`, dónde está; `name` y `path`, cómo contarlo si algo no cuadra. A otra velocidad salen de varios: `with`, los demás; `u`, por dónde
 * va entre el primero y el segundo (cámara lenta), o sin él, la media de todos (cámara rápida).
 */
export type Source = { file: string; name: string; path: string; with?: readonly string[]; u?: number; /** Cómo se lleva a la medida de la película. */ fit?: Fit; /** Cómo se mira cada uno de ellos, si se le ha quitado el temblor. */ warps?: readonly Warp[] }
/** Una imagen que va encima: dónde y cómo, ya en puntos de la película; o en qué cuatro esquinas. */
export type Over = { from: Source; laid: Laid } | { from: Source; quad: Quad; opacity: number }
export type FrameWork = {
  width: number; height: number
  /** Lo que mide la miniatura. */
  thumb: readonly [number, number]
  /** De dónde sale, y con qué se funde y por dónde va el paso (0 a 1). O sus píxeles, si ya se ha leído. */
  from: Source | Uint8Array; mix?: { from: Source; way: Way; u: number }
  over?: readonly Over[]
  /** Cuánto tapa el negro del principio o el del final. */
  veil: number
  /** "draw": hay que escribir encima, se devuelve en RGB y sin mirar. "nv12" o "rgb": acabado, para el codificador que lo espera así. */
  as: "draw" | "nv12" | "rgb"
}
/** `size`: lo que medía la imagen. */
export type Shown = { px: Uint8Array; seen: Glance | null; size: readonly [number, number] }

type Picture = { px: Uint8Array; w: number; h: number; ch: 3 | 4 }
function read({ file, name, path }: Pick<Source, "file" | "name" | "path">): Picture {
  const i = readImage(readFileSync(file), name)
  if (i.channels !== 3 && i.channels !== 4) throw new KultureError("bad_params", `"${name}" no es una imagen en color.`, { path, received: name })
  return { px: i.bits === 16 ? Uint8Array.from(i.data, (v) => v >> 8) : (i.data as Uint8Array), w: i.width, h: i.height, ch: i.channels }
}
/** Lo que se ve en ese instante de un plano, a la velocidad que vaya. */
function moment(s: Source): Picture {
  const seen = (p: Picture, i: number): Picture => { const w = s.warps?.[i]; return w ? { ...p, px: warped(p.px, p.w, p.h, p.ch, w) } : p }, one = seen(read(s), 0), more = (s.with ?? []).map((file, i) => seen(read({ ...s, file }), i + 1))
  if (!more.length) return one
  const { px, w, h, ch } = one, same = more.filter((m) => m.w === w && m.h === h && m.ch === ch)
  if (s.u !== undefined) return same[0] ? { ...one, px: between(px, same[0].px, w, h, ch, s.u) } : one
  const out = new Uint8Array(px.length), n = same.length + 1
  for (let i = 0; i < px.length; i++) { let v = px[i]; for (const m of same) v += m.px[i]; out[i] = v / n + 0.5 }
  return { ...one, px: out }
}
/** Un plano como se ve, en gris y más pequeño, para seguir lo que hay en él. */
export function grey(s: Source, W: number, H: number): { w: number; h: number; gray: Float32Array } {
  const { px } = fitted(s, W, H), k = Math.min(1, 960 / Math.max(W, H)), w = Math.round(W * k), h = Math.round(H * k), small = k < 1 ? resize(px, W, H, 3, w, h) : px
  return { w, h, gray: Float32Array.from({ length: w * h }, (_, i) => 0.2126 * small[i * 3] + 0.7152 * small[i * 3 + 1] + 0.0722 * small[i * 3 + 2]) }
}
/** Un plano en RGB y a la medida de la película. Uno o dos píxeles de diferencia (uno se rodó a 669 de alto y otro a 670) no son otro tamaño: se repite el canto. */
function fitted(s: Source, width: number, height: number): { px: Uint8Array; w: number; h: number } {
  const { px, w, h, ch } = moment(s)
  if (Math.abs(w - width) > 2 || Math.abs(h - height) > 2) return { px: fit(px, w, h, ch, width, height, s.fit ?? "cover"), w, h }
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

export function frameWork({ width, height, thumb, from, mix, over, veil, as }: FrameWork): Result<"frame"> {
  const { px, w, h } = from instanceof Uint8Array ? { px: from, w: width, h: height } : fitted(from, width, height)
  if (mix) turnover(fitted(mix.from, width, height).px, px, width, height, mix.way, mix.u)
  for (const x of over ?? []) {
    const p = moment(x.from)
    if ("quad" in x) { lean(px, width, height, p.px, p.w, p.h, p.ch, x.quad, x.opacity); continue }
    const { laid } = x, [, , bw, bh] = laid.box, k = Math.max(bw / p.w, bh / p.h)
    lay(px, width, height, p.w === bw && p.h === bh ? p.px : resize(p.px, p.w, p.h, p.ch, bw, bh, [(p.w - bw / k) / 2, (p.h - bh / k) / 2, bw / k, bh / k]), p.ch, laid)
  }
  if (as !== "draw" && veil > 0) blend(px, 3, "#000000", veil)
  const seen = as === "draw" ? null : glance(px, width, height, 3, ...thumb), out = as === "nv12" ? toNV12(px, width, height, 3) : px.byteLength === px.buffer.byteLength ? px : px.slice()
  return { out: { px: out, seen, size: [w, h] }, transfer: [out.buffer as ArrayBuffer, ...(seen ? [seen.thumb.buffer as ArrayBuffer] : [])] }
}
