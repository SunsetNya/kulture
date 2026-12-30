// La hoja de comparar: la foto, tu modelo visto desde la misma cámara y las diferencias, recortadas al sujeto y a la misma
// escala. Los números de los sitios son los mismos que los de la respuesta.

import type { State } from "../core/doc.ts"
import { descendants } from "../core/doc.ts"
import type { Eye } from "../core/eye.ts"
import type { Image } from "../io/image.ts"
import { Canvas, FONT_HEIGHT, fitText, textWidth } from "../look/png.ts"
import { linearToSrgb } from "../tex/color.ts"
import type { Sample } from "./compare.ts"
import { resized } from "./picture.ts"
import type { Reference } from "./reference.ts"
import type { Comparison } from "./report.ts"
import { lazily } from "../core/lazy.ts"

const renderLater = lazily(import.meta.url)<typeof import("../look/render.ts")>("../look/render.ts")
const compare = lazily(import.meta.url)<typeof import("./compare.ts")>("./compare.ts")

type RGB = [number, number, number]
type Crop = [number, number, number, number]
const EXTRA: RGB = [255, 124, 36], MISSING: RGB = [64, 168, 255], EDGE: RGB = [120, 255, 200], ON: RGB = [96, 232, 128], OFF: RGB = [255, 64, 92], ARROW: RGB = [255, 224, 74], PLATE: RGB = [12, 14, 18], INK: RGB = [235, 238, 244]
/** Lo más largo que puede ser la hoja: más grande, los modelos la reciben encogida. */
const LONG = 1560, GAP = 4

/** Un trozo de una imagen, en un lienzo. */
function cut(im: Image, crop: Crop, w: number, h: number): Canvas {
  const { rgb, alpha } = resized(im, w, h, crop), c = new Canvas(w, h)
  for (let i = 0; i < w * h; i++) for (let k = 0; k < 3; k++) c.px[i * 3 + k] = 255 * linearToSrgb(alpha ? rgb[i * 3 + k] * alpha[i] + 0.06 * (1 - alpha[i]) : rgb[i * 3 + k])
  return c
}
/** Cómo se reparten las láminas: en fila si son altas, en columna si son anchas, lo más grandes que quepan. */
function layout(aspect: number, count: number, size: number): { w: number; h: number; row: boolean } {
  const fit = (row: boolean) => {
    const w = size * Math.sqrt(aspect), h = size / Math.sqrt(aspect), k = Math.min(1, LONG / (row ? w * count + GAP * (count - 1) : w), LONG / (row ? h : h * count + GAP * (count - 1)))
    return { w: Math.max(16, Math.round(w * k)), h: Math.max(16, Math.round(h * k)), row }
  }
  const a = fit(true), b = fit(false)
  return b.w * b.h > 1.3 * a.w * a.h ? b : a
}
function join(tiles: Canvas[], row: boolean): Canvas {
  const [{ w, h }] = tiles, n = tiles.length, out = row ? new Canvas(w * n + GAP * (n - 1), h, PLATE) : new Canvas(w, h * n + GAP * (n - 1), PLATE)
  tiles.forEach((t, i) => out.paste(t, row ? i * (w + GAP) : 0, row ? 0 : i * (h + GAP)))
  return out
}
/** De píxeles de la foto de trabajo a píxeles de una lámina. */
const placer = (s: Sample, crop: Crop, c: Canvas) => (x: number, y: number): [number, number] => [((x / s.picture.w - crop[0]) / (crop[2] - crop[0])) * c.w, ((y / s.picture.h - crop[1]) / (crop[3] - crop[1])) * c.h]
/** Si ese punto de la lámina es del sujeto, en una máscara de la foto de trabajo. */
const sampler = (mask: Uint8Array, s: Sample, crop: Crop, c: Canvas) => (x: number, y: number): number => {
  const { w, h } = s.picture, u = Math.floor((crop[0] + ((x + 0.5) / c.w) * (crop[2] - crop[0])) * w), v = Math.floor((crop[1] + ((y + 0.5) / c.h) * (crop[3] - crop[1])) * h)
  return mask[Math.min(h - 1, Math.max(0, v)) * w + Math.min(w - 1, Math.max(0, u))]
}
/** Repasa el borde de una máscara. */
function trace(c: Canvas, is: (x: number, y: number) => number, color: RGB, a: number): void {
  for (let y = 0; y < c.h; y++) for (let x = 0; x < c.w; x++) if (is(x, y) && (!is(Math.min(c.w - 1, x + 1), y) || !is(Math.max(0, x - 1), y) || !is(x, Math.min(c.h - 1, y + 1)) || !is(x, Math.max(0, y - 1)))) c.blend(x, y, color, a)
}
const title = (c: Canvas, text: string): void => void c.text(fitText(text, c.w - 16), 8, 6, INK, PLATE)

/** Una flecha con la punta marcada. */
function arrow(c: Canvas, x0: number, y0: number, x1: number, y1: number, color: RGB): void {
  const l = Math.hypot(x1 - x0, y1 - y0) || 1, u = (x1 - x0) / l, v = (y1 - y0) / l, n = Math.min(9, l * 0.5)
  for (const [dx, dy, k, a] of [[1, 1, PLATE, 0.7], [0, 0, color, 1], [0, 1, color, 0.6]] as [number, number, RGB, number][]) {
    c.line(x0 + dx, y0 + dy, x1 + dx, y1 + dy, k, a)
    for (const side of [1, -1]) c.line(x1 + dx, y1 + dy, x1 + dx - n * (u * 0.86 + side * v * 0.5), y1 + dy - n * (v * 0.86 - side * u * 0.5), k, a)
  }
}

/** El trozo de imagen que interesa: el sujeto y tu modelo, con un poco de aire. */
function cropAround(s: Sample, mine: Uint8Array | null): Crop {
  const { w, h } = s.picture
  if (s.whole || s.sure < 0.75) return [0, 0, 1, 1]
  let [x0, y0, x1, y1] = s.box
  if (mine) {
    const b = compare().extent(mine, w, h)
    if (b[2] > b[0]) (x0 = Math.min(x0, b[0])), (y0 = Math.min(y0, b[1])), (x1 = Math.max(x1, b[2])), (y1 = Math.max(y1, b[3]))
  }
  const air = Math.max(x1 - x0, y1 - y0) * 0.07 + 3
  return [Math.max(0, (x0 - air) / w), Math.max(0, (y0 - air) / h), Math.min(1, (x1 + air) / w), Math.min(1, (y1 + air) / h)]
}
const shapeOf = (s: Sample, crop: Crop): number => Math.min(6, Math.max(1 / 6, ((crop[2] - crop[0]) * s.picture.w) / ((crop[3] - crop[1]) * s.picture.h)))

/** Una cuadrícula con sus números, de 0 a 1 de la foto entera: para leer dónde está un punto en vez de calcularlo a ojo. */
function ruled(c: Canvas, crop: Crop): void {
  const line = (x: number, y: number): void => {
    const i = (y * c.w + x) * 3
    c.blend(x, y, c.px[i] + c.px[i + 1] + c.px[i + 2] > 384 ? PLATE : INK, 0.24)
  }
  for (const across of [true, false]) {
    const from = crop[across ? 0 : 1], span = crop[across ? 2 : 3] - from, long = across ? c.w : c.h, step = [0.002, 0.005, 0.01, 0.02, 0.05, 0.1, 0.2].find((v) => (v / span) * long >= (across ? 46 : 32)) ?? 0.5
    for (let k = Math.ceil(from / step + 1e-6); k * step < from + span - 1e-6; k++) {
      const at = Math.round(((k * step - from) / span) * long), t = (k * step).toFixed(step < 0.01 ? 3 : step < 0.1 ? 2 : 1), wide = textWidth(t)
      for (let i = 0; i < (across ? c.h : c.w); i++) across ? line(at, i) : line(i, at)
      if (across ? at - wide / 2 > 34 && at + wide / 2 < c.w - 2 : at > 32 && at < c.h - 2 * FONT_HEIGHT) across ? c.text(t, Math.round(at - wide / 2), c.h - FONT_HEIGHT - 1, INK, PLATE) : c.text(t, 4, Math.round(at - FONT_HEIGHT / 2), INK, PLATE)
    }
  }
}

/** La foto sola y lo que se ha entendido que es el sujeto, con una cuadrícula para señalar en ella. `crop`: solo ese trozo, de cerca. */
export function referenceSheet(r: Reference, size: number, crop: Crop = [0, 0, 1, 1]): Canvas {
  const s = r.sample, { w, h, row } = layout(shapeOf(s, crop), 2, size), photo = cut(r.image, crop, w, h), own = cut(r.image, crop, w, h), is = sampler(s.mask, s, crop, own), at = placer(s, crop, own)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (!is(x, y)) own.blend(x, y, [30, 32, 40], 0.8)
  trace(own, is, EDGE, 1)
  ruled(photo, crop)
  ruled(own, crop)
  // Las dudas, con su número: en naranja si se ha tomado por sujeto, en azul si por fondo
  r.doubts.forEach((d, i) => {
    const [x, y] = at(d.at[0] * s.picture.w, d.at[1] * s.picture.h), t = `${i + 1}?`
    if (x > 0 && y > 0 && x < w && y < h) own.text(t, Math.round(Math.min(w - textWidth(t) - 4, Math.max(4, x - textWidth(t) / 2))), Math.round(Math.min(h - 2 * FONT_HEIGHT - 2, Math.max(26, y - FONT_HEIGHT / 2))), d.taken === "subject" ? EXTRA : MISSING, PLATE)
  })
  title(photo, "foto")
  title(own, s.whole ? "toda la foto" : `el sujeto (seguridad ${s.sure})`)
  return join([photo, own], row)
}

/** La foto, lo tuyo (o tu render) y las diferencias. */
export function compareSheet(state: State, c: Comparison, o: { size: number; render?: Image | null }): Canvas {
  const { reference: { sample: s, image }, view, eye } = c, { mine } = view.shape, crop = cropAround(s, mine), { w, h, row } = layout(shapeOf(s, crop), 3, o.size)
  const photo = cut(image, crop, w, h), own = o.render ? cut(o.render, crop, w, h) : lookThrough(state, c, eye, crop, w, h), diff = cut(image, crop, w, h)
  const theirs = sampler(s.mask, s, crop, diff), ours = sampler(mine, s, crop, diff), at = placer(s, crop, diff)

  // Las diferencias, sobre la foto apagada
  for (let i = 0; i < w * h * 3; i += 3) {
    const l = 0.2126 * diff.px[i] + 0.7152 * diff.px[i + 1] + 0.0722 * diff.px[i + 2]
    diff.px[i] = diff.px[i + 1] = diff.px[i + 2] = 14 + l * 0.5
  }
  if (!s.whole) for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const a = theirs(x, y), b = ours(x, y)
    if (a !== b) diff.blend(x, y, b ? EXTRA : MISSING, 0.72)
  }
  trace(diff, theirs, INK, 0.75)
  const dot = Math.max(1, Math.round(w / ((crop[2] - crop[0]) * s.picture.w) / 1.6))
  for (const e of compare().landed(view, s)) {
    if (e.outer && !s.whole) continue
    const [x, y] = at(e.x, e.y)
    diff.rect(Math.round(x - dot / 2), Math.round(y - dot / 2), dot, dot, e.ok ? ON : OFF, 0.9)
  }
  for (const f of c.fixes) {
    const dx = (f.right / view.shape.metres / ((crop[2] - crop[0]) * s.picture.w)) * w, dy = (-f.up / view.shape.metres / ((crop[3] - crop[1]) * s.picture.h)) * h
    const ids = new Set(f.target.flatMap((id) => [id, ...descendants(state, id).map((d) => d.id)])), who = view.sight.seen.who
    let n = 0, x = 0, y = 0
    for (let i = 0; i < who.length; i += 3) if (who[i] && ids.has(view.sight.items[who[i] - 1].obj.id)) n++, (x += i % s.picture.w), (y += Math.floor(i / s.picture.w))
    if (!n) continue
    const [cx, cy] = at(x / n, y / n), name = fitText(f.whole ? "todo" : f.target.length > 1 ? `${f.target[0]}…` : f.target[0], w * 0.4)
    if (Math.hypot(dx, dy) > 5) arrow(diff, cx, cy, cx + dx, cy + dy, ARROW)
    diff.text(name, Math.round(Math.min(w - textWidth(name) - 4, Math.max(4, cx - textWidth(name) / 2))), Math.round(Math.min(h - FONT_HEIGHT - 4, Math.max(26, cy + (dy > 0 ? -FONT_HEIGHT - 4 : 6)))), ARROW, PLATE)
  }
  c.zones.forEach((z, i) => {
    const [x, y] = at(z.spot[0] * s.picture.w, z.spot[1] * s.picture.h), t = String(i + 1)
    diff.text(t, Math.round(Math.min(w - textWidth(t) - 4, Math.max(4, x - textWidth(t) / 2))), Math.round(Math.min(h - FONT_HEIGHT - 2, Math.max(26, y - FONT_HEIGHT / 2))), z.kind === "extra" ? EXTRA : MISSING, PLATE)
  })
  trace(photo, sampler(s.mask, s, crop, photo), EDGE, 0.45)
  title(photo, "foto")
  title(own, `${o.render ? "tu render" : "lo tuyo"}${s.whole ? "" : ` · ${c.score}`}`)
  title(diff, s.whole ? "tus bordes: verde, casan" : "naranja sobra · azul falta")
  return join([photo, own, diff], row)
}
/** Tu modelo desde la cámara de la foto. */
function lookThrough(state: State, c: Comparison, eye: Eye, crop: Crop, w: number, h: number): Canvas {
  const { canvas } = renderLater().renderView(state, { view: "persp", through: { name: c.camera.id, eye, aspect: w / h, crop }, focus: c.view.stage.items.map((it) => it.obj.id), only: true, size: Math.max(w, h), mode: "shaded", wire: false, grid: false, labels: false, zoom: 1, bones: false, title: "" })
  if (canvas.w === w && canvas.h === h) return canvas
  const out = new Canvas(w, h)
  out.paste(canvas, 0, 0)
  return out
}
