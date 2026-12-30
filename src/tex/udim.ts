// Losetas UDIM: una superficie repartida en muchas imágenes, una por cada cuadrado de sus UV (piel.1001.png, piel.1002.png… diez por fila). Aquí se juntan en una sola,
// que ocupa los cuadrados que hagan falta: lo demás del motor no tiene que saber nada.

import { createHash } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs"
import { basename, dirname, join } from "node:path"
import { KultureError } from "../core/errors.ts"
import { outside } from "../core/outside.ts"
import { readImage } from "../io/image.ts"
import { encodePNG } from "../look/png.ts"
import { resize } from "../video/fit.ts"

/** Una loseta, por su número. */
export type Tile = { readonly n: number; readonly bytes: Uint8Array; readonly name: string; /** Con qué se reconoce, si cambia. */ readonly stamp: string }
/** La imagen junta y qué cuadrados de las UV ocupa: [ancho, alto] y desde cuál. */
export type Sewn = { readonly bytes: Buffer; readonly size: [number, number]; readonly offset: [number, number] }
/** Lado mayor de la imagen junta. */
const MOST = 8192
export const UDIM = /<udim>|<uvtile>/i

/** Junta las losetas. Todas a la medida de la más grande, y si no caben, más pequeñas. */
export function sewn(tiles: readonly Tile[], as: "color" | "data"): Sewn {
  const spots = tiles.map((t) => ({ t, u: (t.n - 1001) % 10, v: Math.floor((t.n - 1001) / 10), im: readImage(t.bytes, t.name, as) })), lo = [Math.min(...spots.map((s) => s.u)), Math.min(...spots.map((s) => s.v))], cols = Math.max(...spots.map((s) => s.u)) - lo[0] + 1, rows = Math.max(...spots.map((s) => s.v)) - lo[1] + 1
  const ch = spots.some((s) => s.im.channels === 4) ? 4 : 3, side = Math.max(...spots.map((s) => Math.max(s.im.width, s.im.height))), each = Math.min(side, Math.floor(MOST / Math.max(cols, rows))), W = cols * each, H = rows * each, out = new Uint8Array(W * H * ch)
  for (const { u, v, im } of spots) {
    const deep = im.data instanceof Uint8Array ? null : 257, own = new Uint8Array(im.width * im.height * ch)
    for (let i = 0; i < im.width * im.height; i++) for (let c = 0; c < ch; c++) { const x = c === 3 && im.channels < 4 ? null : im.data[i * im.channels + (im.channels < 3 ? 0 : c)]; own[i * ch + c] = x === null ? 255 : deep ? Math.min(255, Math.max(0, Math.round(x / deep))) : x }
    const px = im.width === each && im.height === each ? own : resize(own, im.width, im.height, ch, each, each), x0 = (u - lo[0]) * each, y0 = (rows - 1 - (v - lo[1])) * each
    for (let y = 0; y < each; y++) out.set(px.subarray(y * each * ch, (y + 1) * each * ch), ((y0 + y) * W + x0) * ch)
  }
  return { bytes: encodePNG(W, H, out, ch, "photo"), size: [cols, rows], offset: [lo[0], lo[1]] }
}
/** Las losetas que hay en el disco de un nombre como «piel.<UDIM>.png». */
export function tilesAt(full: string): Tile[] {
  // Las que haya hoy: mañana puede haber otra
  outside()
  const dir = dirname(full), [a, b] = basename(full).split(UDIM), out: Tile[] = []
  if (!existsSync(dir)) return out
  for (const f of readdirSync(dir)) {
    if (!f.toLowerCase().startsWith(a.toLowerCase()) || !f.toLowerCase().endsWith(b.toLowerCase())) continue
    const n = f.slice(a.length, f.length - b.length)
    if (!/^1\d{3}$/.test(n) || Number(n) < 1001) continue
    const st = statSync(join(dir, f))
    out.push({ n: Number(n), bytes: new Uint8Array(0), name: f, stamp: `${join(dir, f)}|${Math.round(st.mtimeMs)}|${st.size}` })
  }
  return out.sort((x, y) => x.n - y.n)
}
/** La imagen junta, guardada en `folder` para no volver a coserla: su nombre, y qué cuadrados ocupa. */
export function sewnFile(full: string, folder: string, as: "color" | "data"): { name: string; size: [number, number]; offset: [number, number] } {
  const tiles = tilesAt(full)
  if (!tiles.length) throw new KultureError("not_found", `No hay ninguna loseta de "${basename(full)}".`, { hint: "<UDIM> está en el sitio de los números: piel.<UDIM>.png son piel.1001.png, piel.1002.png…" })
  const u = tiles.map((t) => (t.n - 1001) % 10), v = tiles.map((t) => Math.floor((t.n - 1001) / 10)), lo: [number, number] = [Math.min(...u), Math.min(...v)], name = `udim-${createHash("sha256").update(JSON.stringify([as, tiles.map((t) => t.stamp)])).digest("hex").slice(0, 16)}.png`
  if (!existsSync(join(folder, name))) { mkdirSync(folder, { recursive: true }); writeFileSync(join(folder, name), sewn(tiles.map((t) => ({ ...t, bytes: readFileSync(join(dirname(full), t.name)) })), as).bytes) }
  return { name, size: [Math.max(...u) - lo[0] + 1, Math.max(...v) - lo[1] + 1], offset: lo }
}
