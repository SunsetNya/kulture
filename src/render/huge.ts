// Un encargo de imagen enorme: la hace mosaic.ts a trozos, y aquí se decide a qué archivos va, se le ponen los rótulos y se contesta con lo que se sabe de ella.

import { type Band, PictureFile, type Shape, type Spec, isDeep, isLight } from "../io/save.ts"
import { encodePNG } from "../look/png.ts"
import { onBoard } from "../video/clear.ts"
import type { Titles } from "../video/titles.ts"
import { Mosaic, type MosaicOrder } from "./mosaic.ts"
import { Spool } from "./spool.ts"
import type { Made } from "./stack.ts"
import type { RenderOutcome } from "./types.ts"

/** Un encargo que tarda: se pregunta por él con su nombre. */
export type Long = { readonly status: "running" | "done" | "cancelled" | "failed"; readonly done: Promise<void>; cancel(): void; picture(): Buffer | null; answer(): { ok: boolean; status: string; job: string; file?: string; png: Buffer | null; info: Record<string, unknown> } }
export type HugeOrder = Omit<MosaicOrder, "open" | "want"> & {
  /** A dónde va: el primero es el que se ha pedido. `layers`: en ese van los pases. */
  files: readonly { file: string; spec: Spec; main?: string; layers?: boolean }[]
  /** En vez de a sus archivos, a uno que hace de memoria (spool.ts), y al acabar se da a `keep`; `deep`: también en 16 bits; `lit`: también la luz. */
  into?: { file: string; keep: (m: Omit<Made, "info">) => void; deep: boolean; lit: boolean }
  titles?: { titles: Titles; at: number } | null
  version: string
  info: (o: RenderOutcome) => Record<string, unknown>
}

/** Encima de una franja, lo que haya escrito. */
export function stamp(px: Uint8Array, over: Uint8ClampedArray, from: number): void {
  for (let i = 0, o = from; i < px.length; i += 4, o += 4) {
    const a = over[o + 3]
    if (!a) continue
    const under = (px[i + 3] * (255 - a)) / 255, all = a + under
    for (let c = 0; c < 3; c++) px[i + c] = (over[o + c] * a + px[i + c] * under) / all + 0.5
    px[i + 3] = all + 0.5
  }
}

export function huge(order: HugeOrder): Long & { readonly mosaic: Mosaic } {
  const { files, into, titles, version, scene, job } = order, { width, height } = scene, lit = files.some((f) => isLight(f.spec)) || !!into?.lit, deep = !!into?.deep || files.some((f) => isDeep(f.spec))
  const over = titles ? new Uint8ClampedArray(width * height * 4) : null
  titles?.titles.draw(over!, 4, titles.at)
  const mosaic = new Mosaic({
    ...order, want: { sixteen: deep, light: lit },
    open: async ({ alpha, layers, notes, ev }) => {
      const about = { software: `Kulture ${version}`, "kulture:exposure": ev, ...notes }
      if (into) {
        const spool = new Spool(into.file, width, height, { sixteen: deep, light: lit, ...(layers ? { more: layers } : {}) })
        let sum = 0
        return {
          step: 1, drop: () => spool.close(),
          add: (b, y) => { for (let i = 3; i < b.rows * width * 4; i += 4) sum += b.eight![i]; spool.add(b, y) },
          close: () => into.keep({ width, height, spool, covers: sum / 255 / (width * height), look: mosaic.picture()!, ...(layers ? { notes: about } : {}), outcome: mosaic.outcome(Buffer.alloc(0)) }),
        }
      }
      const open: PictureFile[] = []
      try {
        for (const { file, spec, main, layers: own } of files) open.push(await PictureFile.open(file, spec, { width, height, alpha: alpha || !!own, ...(isLight(spec) ? { notes: own ? about : { software: about.software, "kulture:exposure": ev } } : {}), ...(own && layers ? { layers } : {}), ...(main ? { main } : {}) } satisfies Shape))
      } catch (e) {
        for (const f of open) f.drop()
        throw e
      }
      return {
        step: Math.max(...open.map((f) => f.step)),
        add: (b: Band, y: number) => {
          if (over) stamp(b.eight!, over, y * width * 4)
          open.forEach((f, i) => f.add(files[i].layers ? b : { ...b, layers: undefined }))
        },
        close: () => { for (const f of open) f.close() }, drop: () => { for (const f of open) f.drop() },
      }
    },
  })
  const picture = (): Buffer | null => { const p = mosaic.picture(); return p && (scene && order.opts.develop.background === "transparent" ? encodePNG(p.width, p.height, onBoard(p.px, p.width, p.height), 3, "photo") : encodePNG(p.width, p.height, p.px.filter((_, i) => (i & 3) !== 3), 3, "photo")) }
  return {
    mosaic, done: mosaic.done, picture,
    get status() { return mosaic.status },
    cancel: () => mosaic.cancel(),
    answer() {
      const { status, small, made, of, left } = mosaic, png = picture(), info = small ? order.info(mosaic.outcome(Buffer.alloc(0))) : {}, warnings = ((info.warnings as string[] | undefined) ?? []).filter((w) => !/^Sigue calculando/.test(w))
      if (mosaic.eased) warnings.push(`En ${order.opts.maxSeconds} s no da para dejarla tan limpia: se ha parado con \`noise: ${mosaic.eased}\`.`)
      if (mosaic.least) warnings.push(`Ni con las muestras justas cabe en ${order.opts.maxSeconds} s: a este tamaño tarda al menos unos ${Math.round(mosaic.least)}.`)
      if (status === "running") warnings.push(`${of ? `Voy por el trozo ${made + 1} de ${of}${left ? `; faltan unos ${Math.max(1, Math.round(left))} s` : ""}` : "La estoy midiendo en pequeño"}. Pide el resultado con render { job: "${job}" }.`)
      return {
        ok: status !== "failed", status, job, ...(status === "done" && files.length ? { file: files[0].file } : {}), png,
        info: { ...info, size: [width, height], tiles: { done: made, of }, ...(small ? { shown: [small.width, small.height] } : {}), ...(mosaic.error ? { error: mosaic.error } : {}), ...(warnings.length ? { warnings } : {}) },
      }
    },
  }
}
