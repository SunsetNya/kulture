// Un dibujo enorme: no cabe de una vez en la tarjeta. Se dibuja a trozos, cada uno con un poco de lo que tiene alrededor, y se escribe por franjas según sale.

import { type Band, PictureFile, type Shape, type Spec } from "../io/save.ts"
import { encodePNG } from "../look/png.ts"
import { type Long, stamp } from "../render/huge.ts"
import { onBoard } from "../video/clear.ts"
import type { Titles } from "../video/titles.ts"

/** Puntos de un trozo, con lo de alrededor: lo que ocupa un dibujo de 4096 de ancho. */
const PIECE = 9e6
/** El ancho al que se enseña. */
const SMALL = 1280

export type Box4 = readonly [left: number, top: number, right: number, bottom: number]
export type MuralOrder = {
  job: string
  /** Lo que se dibuja, en puntos de la imagen entera; y lo que mide esa. */
  cut: Box4
  whole: readonly [number, number]
  /** Cuánto hay que dibujar de más alrededor de un trozo para que salga como en la entera. */
  margin: number
  alpha: boolean
  file: string
  spec: Spec
  shape?: Pick<Shape, "notes">
  /** Dibuja `inner`; `wide` es eso con lo de alrededor. Da RGBA solo de `inner`. */
  draw: (inner: Box4, wide: Box4) => Promise<{ rgba: Uint8Array; covered: number }>
  titles?: { titles: Titles; at: number } | null
  info: () => Record<string, unknown>
  tell: () => void
  /** Puntos de un trozo, si no son los de siempre (para probarlo en pequeño). */
  piece?: number
}

export class Mural implements Long {
  status: Long["status"] = "running"
  readonly done: Promise<void>
  made = 0
  of = 0
  private error: string | null = null
  private stop = false
  private covered = 0
  private readonly order: MuralOrder
  private readonly began = performance.now()
  private ended = 0
  private readonly small: { width: number; height: number; sum: Float64Array; count: Uint32Array }

  constructor(order: MuralOrder) {
    const [l, t, r, b] = order.cut, k = Math.min(1, SMALL / Math.max(r - l, b - t)), width = Math.max(1, Math.round((r - l) * k)), height = Math.max(1, Math.round((b - t) * k))
    this.order = order
    this.small = { width, height, sum: new Float64Array(width * height * 4), count: new Uint32Array(width * height) }
    this.done = this.run().then(() => { this.status = "done" }, (e) => {
      this.status = this.stop ? "cancelled" : "failed"
      if (!this.stop) this.error = (e as Error).message
    }).then(() => {
      this.ended = performance.now()
      order.tell()
    })
  }
  get seconds(): number {
    return ((this.ended || performance.now()) - this.began) / 1000
  }
  cancel(): void {
    if (this.status === "running") this.stop = true
  }
  private async run(): Promise<void> {
    const { order } = this, [L, T, R, B] = order.cut, W = R - L, H = B - T, M = order.margin, area = Math.max(order.piece ?? PIECE, (2 * M + 64) ** 2), over = order.titles ? new Uint8ClampedArray(W * H * 4) : null
    order.titles?.titles.draw(over!, 4, order.titles.at)
    const file = await PictureFile.open(order.file, order.spec, { width: W, height: H, alpha: order.alpha, ...order.shape })
    try {
      const side = Math.sqrt(area), cols = W <= side ? 1 : Math.ceil(W / (side - 2 * M)), tw = Math.ceil(W / cols) + (cols > 1 ? 2 * M : 0), rows = Math.max(file.step, Math.floor((area / tw - 2 * M) / file.step) * file.step)
      this.of = cols * Math.ceil(H / rows)
      for (let y = 0; y < H; y += rows) {
        const h = Math.min(rows, H - y), eight = new Uint8Array(W * h * 4)
        for (let c = 0; c < cols; c++) {
          if (this.stop) throw new Error("cancelado")
          const x0 = Math.floor((c * W) / cols), x1 = Math.floor(((c + 1) * W) / cols), inner: Box4 = [L + x0, T + y, L + x1, T + y + h]
          const got = await order.draw(inner, [Math.max(0, inner[0] - M), Math.max(0, inner[1] - M), Math.min(order.whole[0], inner[2] + M), Math.min(order.whole[1], inner[3] + M)])
          for (let j = 0; j < h; j++) eight.set(got.rgba.subarray(j * (x1 - x0) * 4, (j + 1) * (x1 - x0) * 4), (j * W + x0) * 4)
          this.covered += got.covered * (x1 - x0) * h
          this.made++
          order.tell()
        }
        if (over) stamp(eight, over, y * W * 4)
        file.add({ rows: h, eight } satisfies Band)
        this.show(eight, y, h)
      }
      file.close()
    } catch (e) {
      file.drop()
      throw e
    }
  }
  private show(px: Uint8Array, y0: number, rows: number): void {
    const [L, T, R, B] = this.order.cut, W = R - L, H = B - T, { width, height, sum, count } = this.small
    for (let y = 0; y < rows; y++) for (let x = 0, i = y * W * 4, r = Math.min(height - 1, Math.floor(((y0 + y) * height) / H)) * width; x < W; x++, i += 4) {
      const k = r + Math.min(width - 1, Math.floor((x * width) / W)), a = px[i + 3]
      for (let c = 0; c < 3; c++) sum[k * 4 + c] += px[i + c] * a
      sum[k * 4 + 3] += a
      count[k]++
    }
  }
  picture(): Buffer | null {
    const { width, height, sum, count } = this.small, px = new Uint8Array(width * height * 4)
    if (!this.made) return null
    for (let i = 0; i < count.length; i++) {
      const a = sum[i * 4 + 3]
      if (a) for (let c = 0; c < 3; c++) px[i * 4 + c] = sum[i * 4 + c] / a + 0.5
      px[i * 4 + 3] = count[i] ? a / count[i] + 0.5 : 0
    }
    return encodePNG(width, height, this.order.alpha || this.status !== "done" ? onBoard(px, width, height) : px.filter((_, i) => (i & 3) !== 3), 3, "photo")
  }
  answer(): ReturnType<Long["answer"]> {
    const { order, status, made, of, small } = this, [L, T, R, B] = order.cut, info = order.info(), warnings = [...((info.warnings as string[] | undefined) ?? [])]
    if (status === "running") warnings.push(`Voy por el trozo ${Math.min(of, made + 1)} de ${of}${made ? `; faltan unos ${Math.max(1, Math.round((this.seconds / made) * (of - made)))} s` : ""}. Pide el resultado con render { job: "${order.job}" }.`)
    return {
      ok: status !== "failed", status, job: order.job, ...(status === "done" ? { file: order.file } : {}), png: this.picture(),
      info: { ...info, size: [R - L, B - T], drawn: true, seconds: Math.round(this.seconds * 10) / 10, tiles: { done: made, of }, ...(made ? { shown: [small.width, small.height], covered: `${Math.round((100 * this.covered) / Math.max(1, this.area()))} %` } : {}), ...(this.error ? { error: this.error } : {}), warnings: warnings.length ? warnings : undefined },
    }
  }
  /** Los puntos hechos. */
  private area(): number {
    return this.small.count.reduce((a, b) => a + b, 0) || 1
  }
}
