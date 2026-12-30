// Las fotos de referencia: se leen del disco, se separa su sujeto y se guardan preparadas mientras no cambien. En el
// documento solo queda qué archivo es y qué se dijo de él. Lo leen los hilos del motor, no los del render.

import type { CameraPhoto, SubjectHint } from "../core/scene.ts"
import { KultureError } from "../core/errors.ts"
import { type Image, readImage } from "../io/image.ts"
import { imageFile } from "../tex/photos.ts"
import type { Sample } from "./compare.ts"
import type { Doubt } from "./cut.ts"
import { type Picture, halve, pictureFrom } from "./picture.ts"
import { lazily } from "../core/lazy.ts"

const compare = lazily(import.meta.url)<typeof import("./compare.ts")>("./compare.ts")
const cut = lazily(import.meta.url)<typeof import("./cut.ts")>("./cut.ts")

/** Píxeles del lado mayor con los que se trabaja. */
const SIDE = 512

export type Reference = { sample: Sample; /** Lo mismo a la mitad, para tantear. */ small: Sample; /** La foto como está en el disco. */ image: Image; /** Zonas que podrían ser lo contrario de lo que se ha decidido. */ doubts: Doubt[] }

const images = new Map<string, Image>(), ready = new Map<string, Reference>()
/** Guarda lo último usado y suelta lo más viejo. */
function keep<T>(cache: Map<string, T>, key: string, most: number, make: () => T): T {
  const hit = cache.get(key) ?? make()
  cache.delete(key)
  cache.set(key, hit)
  while (cache.size > most) cache.delete(cache.keys().next().value!)
  return hit
}

/** La imagen, y cómo se nombra en el documento. */
export function openImage(ref: string, path = "image"): { ref: string; stamp: string; image: Image } {
  const f = imageFile(ref, path)
  return { ref: f.ref, stamp: f.stamp, image: keep(images, f.stamp, 4, () => {
    try {
      return readImage(f.bytes(), f.ref)
    } catch (e) {
      throw new KultureError("bad_file", `No se puede leer la imagen "${ref}": ${(e as Error).message}`, { path })
    }
  }) }
}

/** La foto con su sujeto separado, lista para comparar. */
export function referenceOf(photo: Pick<CameraPhoto, "image" | "subject">): Reference {
  const { image, stamp } = openImage(photo.image)
  return keep(ready, `${stamp}|${JSON.stringify(photo.subject)}`, 6, () => {
    const p = pictureFrom(image, SIDE), c = cut().cutOut(p, photo.subject ?? {}), sample = compare().sampleOf(p, c.mask, c.sure, c.whole, c.cover), q = halve(p)
    return { image, sample, small: compare().sampleOf(q, half(c.mask, p, q), c.sure, c.whole), doubts: c.doubts }
  })
}
function half(mask: Uint8Array, p: Picture, q: Picture): Uint8Array {
  const out = new Uint8Array(q.w * q.h)
  for (let y = 0; y < q.h; y++) for (let x = 0; x < q.w; x++) {
    const i = y * 2 * p.w + x * 2, r = p.w > 1 ? 1 : 0, d = p.h > 1 ? p.w : 0
    out[y * q.w + x] = mask[i] + mask[i + r] + mask[i + d] + mask[i + d + r] >= 2 ? 1 : 0
  }
  return out
}

/** Un punto de la imagen, en fracciones o en píxeles de la original → fracciones. */
export function spotIn(v: unknown, [W, H]: readonly [number, number], path: string): [number, number] {
  if (!Array.isArray(v) || v.length !== 2 || !v.every((n) => typeof n === "number" && Number.isFinite(n))) throw new KultureError("bad_params", `\`${path}\` es un punto [x, y] de la imagen: de 0 a 1 desde la esquina de arriba a la izquierda, o en píxeles.`, { path, received: v, example: { [path.split(/[.[]/).pop()!]: [0.5, 0.4] } })
  const [x, y] = v as [number, number], p: [number, number] = x >= 0 && y >= 0 && x <= 1 && y <= 1 ? [x, y] : [x / W, y / H]
  if (p.some((n) => n < 0 || n > 1)) throw new KultureError("bad_params", `\`${path}\` cae fuera de la imagen, que mide ${W} × ${H} píxeles.`, { path, received: v })
  return p
}

/** Un rectángulo de la imagen, [izquierda, arriba, derecha, abajo], en fracciones o en píxeles de la original → fracciones. */
export function boxIn(v: unknown, [W, H]: readonly [number, number], path: string, example: unknown): [number, number, number, number] {
  if (!Array.isArray(v) || v.length !== 4 || !v.every((n) => typeof n === "number" && Number.isFinite(n))) throw new KultureError("bad_params", `\`${path}\` es [izquierda, arriba, derecha, abajo], de 0 a 1 o en píxeles.`, { path, received: v, example })
  const f = v.every((n) => n >= 0 && n <= 1) ? v : [v[0] / W, v[1] / H, v[2] / W, v[3] / H], box = f.map((n) => Math.min(1, Math.max(0, n))) as [number, number, number, number]
  if (!(box[2] - box[0] > 0.01 && box[3] - box[1] > 0.01)) throw new KultureError("bad_params", `\`${path}\` está vacío: va [izquierda, arriba, derecha, abajo].`, { path, received: v, example })
  return box
}

/** Lo que se dice ahora del sujeto se suma a lo que ya se había dicho. Un punto nuevo quita los contrarios que hubiera en ese sitio. */
export function addSubject(old: SubjectHint | null, now: SubjectHint | null): SubjectHint | null {
  if (!old || !now || old.all || now.all) return now
  const said = [...(now.inside ?? []), ...(now.outside ?? [])], still = (list: SubjectHint["inside"]) => (list ?? []).filter((a) => !said.some((b) => Math.hypot(a[0] - b[0], a[1] - b[1]) < 0.02))
  const inside = [...still(old.inside), ...(now.inside ?? [])], outside = [...still(old.outside), ...(now.outside ?? [])], where = now.outline ? { outline: now.outline } : now.box ? { box: now.box } : old.outline ? { outline: old.outline } : old.box ? { box: old.box } : {}
  return { ...where, ...(inside.length ? { inside } : {}), ...(outside.length ? { outside } : {}) }
}

/** Lee lo que se dice del sujeto: "auto", "all", o { box, inside, outside, outline }. */
export function readSubject(v: unknown, size: readonly [number, number]): SubjectHint | null {
  if (v === undefined || v === null || v === "auto") return null
  if (v === "all") return { all: true }
  const example = { subject: { box: [0.2, 0.1, 0.8, 0.95], inside: [[0.5, 0.5]], outside: [[0.05, 0.9]] } }
  if (typeof v !== "object" || Array.isArray(v)) throw new KultureError("bad_params", '`subject` es "auto" (se busca solo), "all" (la foto entera) o { box, inside, outside, outline }.', { path: "subject", received: v, example })
  const o = v as Record<string, unknown>, out: { box?: [number, number, number, number]; inside?: [number, number][]; outside?: [number, number][]; outline?: [number, number][] } = {}
  for (const k of Object.keys(o)) if (!["box", "inside", "outside", "outline"].includes(k)) throw new KultureError("bad_params", `Parámetro desconocido "subject.${k}".`, { path: `subject.${k}`, hint: "Admite box (la caja del sujeto), inside (puntos que son sujeto), outside (puntos que son fondo) y outline (el contorno a ojo, en orden).", example })
  if (o.box !== undefined) out.box = boxIn(o.box, size, "subject.box", example)
  for (const k of ["inside", "outside", "outline"] as const) {
    if (o[k] === undefined) continue
    const list = Array.isArray(o[k]) && typeof (o[k] as unknown[])[0] === "number" ? [o[k]] : o[k]
    if (!Array.isArray(list)) throw new KultureError("bad_params", `\`subject.${k}\` es una lista de puntos [x, y].`, { path: `subject.${k}`, example })
    out[k] = list.map((q, i) => spotIn(q, size, `subject.${k}[${i}]`))
  }
  if (out.outline && out.outline.length < 3) throw new KultureError("bad_params", "Un contorno necesita al menos 3 puntos.", { path: "subject.outline", example: { subject: { outline: [[0.2, 0.9], [0.25, 0.2], [0.7, 0.18], [0.8, 0.9]] } } })
  if (out.outline && out.box) throw new KultureError("bad_params", "`subject.outline` ya dice dónde está: no hace falta `box`.", { path: "subject.box" })
  return Object.keys(out).length ? out : null
}
