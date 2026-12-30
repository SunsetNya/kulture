// Imágenes enormes: no caben de una vez en la tarjeta ni, con pases, en la memoria. Se hacen a trozos que se pisan un poco y se escriben por franjas según salen,
// de arriba abajo. No se nota dónde se juntan: cada punto recibe las mismas muestras vaya en el trozo que vaya, la red que quita el ruido ve lo de alrededor,
// y lo que es de la imagen entera (la exposición, con cuánta luz entra todo en la red, el resplandor) se mide antes una vez, en pequeño.

import type { ExrChannel } from "../io/exr.ts"
import type { Band, Shape } from "../io/save.ts"
import { FIRST } from "./clean.ts"
import { CAMERA_STRIDE, type DevelopSettings, type FrameOutcome, type PackedCamera, type PackedScene, type RenderOptions, type RenderOutcome, type Renderer } from "./types.ts"

/** Lo que se pisan dos trozos: lo que alcanza a ver la red a cada lado. Sin limpiar, lo del filtro de las sombras del suelo. */
const MARGIN = 96, SLIM = 8
/** La red mira de 16 en 16 puntos: con los trozos en esa cuadrícula, lo que hace en cada punto es lo mismo que en la imagen entera. */
const GRID = 16
/** Puntos de un trozo, con margen: con más, traerlos de la tarjeta y revelarlos pide gigas. Por partes, cada punto ocupa cuatro veces más. */
const PIECE = 14e6, PIECE_PARTS = 4e6
/** Bytes de una franja en memoria. */
const BAND = 5e8
/** El ancho al que se mide lo de la imagen entera, y al que se enseña; y con cuántas muestras, que para medir y enseñar bastan. */
const SMALL = 1280, ENOUGH = 64
/** Con lo que se calcula lo que va a tardar, por lo que tarda la pequeña: entre trozo y trozo hay además que juntarlo y escribirlo, y limpiar y revelar mucho de una vez sale, por punto, más barato que poco. */
const SLACK = 1.12, BULK = 0.6
/** Con menos muestras que estas no hay imagen que valga: se hacen aunque no quepan, y se dice. */
const FEWEST = 4

/**
 * En cuántos trozos: los que menos puntos hagan calcular de más, sin que ninguno pase de `area` puntos con lo que se pisan. Todos miden lo mismo, y si cada franja se
 * quedara con todo el alto que cabe, la última saldría casi entera de más. `most`: las filas que como mucho puede tener una franja, y `step`, de cuántas en cuántas van.
 */
export function layout(W: number, H: number, area: number, margin: number, most: number, step: number): { cols: number; core: number; tw: number; th: number; rows: number } {
  let best: ReturnType<typeof layout> | null = null, cost = Infinity
  for (let cols = 1; cols <= 64; cols++) {
    const tw = Math.min(W, Math.ceil(W / cols / GRID) * GRID + (cols > 1 ? 2 * margin + GRID : 0)), tall = Math.floor(area / tw), whole = H <= tall && H <= most ? H : Math.min(most, tall - 2 * margin - GRID)
    if (whole < step && whole < H) continue
    const rows = Math.ceil(H / (whole >= H ? H : Math.floor(whole / step) * step)), core = rows === 1 ? Math.max(step, H) : Math.ceil(H / rows / step) * step, th = Math.min(H, core + (rows > 1 ? 2 * margin + GRID : 0)), sum = cols * rows * (tw * th + 4e5)
    if (sum < cost) (cost = sum), (best = { cols, core, tw, th, rows })
  }
  // Ni así: franjas de lo que pide el archivo, y que sea lo que tenga que ser
  return best ?? { cols: Math.ceil(W / 512), core: step, tw: Math.min(W, 512 + 2 * margin + GRID), th: Math.min(H, step + 2 * margin + GRID), rows: Math.ceil(H / step) }
}

/** Las muestras de un encargo, `n` como mucho. */
const few = (o: Pick<RenderOptions, "samples" | "gpuSamples">, n: number): Pick<RenderOptions, "samples" | "gpuSamples"> => ({ samples: Math.min(o.samples, n), ...(o.gpuSamples ? { gpuSamples: Math.min(o.gpuSamples, n) } : {}) })

/** Una cámara que solo mira un trozo de lo suyo: en puntos de una imagen de `W` × `H`. */
export function pieceOf(scene: PackedScene, W: number, H: number, x: number, y: number, w: number, h: number): Partial<PackedScene> {
  const { camera, motion } = scene, was = camera.crop ?? { x: 0, y: 0, w: 1, h: 1 }, width = W / was.w, height = H / was.h, left = Math.round(((was.x * was.w + 1 - was.w) / 2) * width) + x, top = Math.round(((1 - was.y * was.h - was.h) / 2) * height) + y
  const cw = w / width, ch = h / height, crop: PackedCamera["crop"] = { x: ((2 * left + w) / width - 1) / cw, y: (1 - (2 * top + h) / height) / ch, w: cw, h: ch }, kx = w / W, ky = h / H
  let moves = motion?.camera
  if (moves) {
    moves = moves.slice()
    for (let i = 0; i < moves.length; i += CAMERA_STRIDE) (moves[i + 3] *= kx), (moves[i + 7] *= ky)
  }
  return { width: w, height: h, camera: { ...camera, tanX: camera.tanX * kx, tanY: camera.tanY * ky, crop }, spot: [Math.round(width), top * Math.round(width) + left], ...(motion ? { motion: { ...motion, ...(moves ? { camera: moves } : {}) } } : {}) }
}

/** ¿No cabe de una vez? `most`: los bytes del mayor búfer de la tarjeta, si se va a usar. */
export const isHuge = (width: number, height: number, parts: boolean, most: number): boolean => width * height > (parts ? 5e6 : 17e6) || width * height * (parts ? 412 : 100) > most * 0.98

export type MosaicOrder = {
  job: string
  scene: PackedScene
  renderer: Renderer
  opts: Omit<RenderOptions, "develop" | "want" | "scales"> & { develop: DevelopSettings }
  /** Puntos de un trozo, si no son los de siempre (para probarlo en pequeño). */
  piece?: number
  /** Qué hace falta, además de lo que se ve en 8 bits. */
  want: { sixteen: boolean; light: boolean }
  /** De un trozo, los pases: qué canales y qué hay en ellos. */
  layers: ((p: NonNullable<FrameOutcome["picture"]>) => { channels: ExrChannel[]; notes: NonNullable<Shape["notes"]> }) | null
  /** Dónde se va guardando: se abre sabiendo ya qué canales lleva. `step`: de cuántas en cuántas filas. */
  open: (shape: Pick<Shape, "width" | "height" | "alpha" | "layers" | "notes"> & { ev: number }) => Promise<{ step: number; add: (b: Band, y: number) => void; close: () => void; drop: () => void }>
  tell: () => void
}

export class Mosaic {
  readonly order: MosaicOrder
  status: "running" | "done" | "cancelled" | "failed" = "running"
  error: string | null = null
  readonly done: Promise<void>
  /** Lo que se midió en pequeño: con sus números y su imagen se contesta mientras tanto. */
  small: FrameOutcome | null = null
  /** Trozos hechos, y cuántos son. */
  made = 0
  of = 0
  /** La imagen acabada, en pequeño, según se va escribiendo. */
  private shown: { width: number; height: number; sum: Float64Array; count: Uint32Array } | null = null
  private stop = false
  private readonly began = performance.now()
  private ended = 0
  private spent = { trace: 0, denoise: 0 }

  constructor(order: MosaicOrder) {
    this.order = order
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
  /** Los segundos que faltan, por lo que han tardado los hechos. */
  get left(): number | null {
    return this.status === "running" && this.made ? ((performance.now() - this.first) / 1000 / this.made) * (this.of - this.made) : null
  }
  private first = 0
  private cut = false
  private samples = 0
  /** Si no cabe en el tiempo que se da, lo que tarda como poco. */
  least: number | null = null
  /** Parando donde está limpio: hasta cuánto ruido se ha dejado, para que cupiera. */
  eased: number | null = null
  /** Parando donde está limpio: lo que suman los trozos hechos. */
  private spread = { points: 0, mean: 0, clean: 0, most: 0 }
  cancel(): void {
    if (this.status !== "running") return
    this.stop = true
    this.order.renderer.halt()
  }

  /** Un trozo. Si un render suelto pasa delante, otra vez. */
  private async piece(change: Partial<PackedScene>, opts: RenderOptions): Promise<FrameOutcome> {
    const { scene, renderer } = this.order
    for (;;) {
      if (this.stop) throw new Error("cancelado")
      const got = await renderer.frame(Object.defineProperties({}, { ...Object.getOwnPropertyDescriptors(scene), ...Object.getOwnPropertyDescriptors(change) }) as PackedScene, opts)
      if (got) return got
    }
  }

  private async run(): Promise<void> {
    const { order } = this, { scene, opts, want, layers } = order, W = scene.width, H = scene.height, { bloom = 0, background } = opts.develop, clear = background === "transparent", scales = new Map<string, number>()
    // En pequeño, con todo: de ahí sale lo que tiene que ser igual en todos los trozos
    const k = Math.min(1, SMALL / Math.max(W, H)), sw = Math.max(16, Math.round(W * k)), sh = Math.max(16, Math.round(H * k))
    const small = (this.small = await this.piece({ width: sw, height: sh, spot: undefined }, { ...opts, ...few(opts, opts.noise ? Infinity : ENOUGH), maxSeconds: 0, scales, develop: { ...opts.develop, ...(bloom > 0 ? { halo: "tell" as const } : {}) }, ...(layers ? { want: "light" as const } : {}) }))
    order.tell()
    const bias = scene.camera.ev ?? 0, ev = small.stats.exposure.ev, develop: DevelopSettings = { ...opts.develop, exposure: ev - bias, ...(small.halo ? { halo: { w: sw, h: sh, d: small.halo, ...(scene.camera.crop ? { crop: scene.camera.crop } : {}) } } : {}) }
    const known = layers ? layers(small.picture!) : null, file = await order.open({ width: W, height: H, alpha: clear, ev, ...(known ? { layers: known.channels.map(({ name, as }) => ({ name, ...(as ? { as } : {}) })), notes: known.notes } : {}) })
    let ahead: Promise<FrameOutcome> | null = null
    try {
      const M = opts.denoise ? MARGIN : SLIM, area = order.piece ?? (layers ? PIECE_PARTS : PIECE), from = (at: number, size: number, all: number): number => Math.max(0, Math.min(all - size, Math.floor((at - M) / GRID) * GRID))
      // De alto, lo que quepa en un trozo y en la memoria, y de tantas en tantas filas como pida el archivo
      const deep = 4 + (want.light ? 16 : 0) + (want.sixteen ? 8 : 0) + (known?.channels.reduce((n, c) => n + (c.as ? 4 : 2), 0) ?? 0), { cols, core, tw, th, rows } = layout(W, H, area, M, Math.floor(BAND / (W * deep)), file.step), fewer = await this.budget(sw, sh, (cols * rows * tw * th) / (sw * sh), { ...opts, scales, develop })
      this.of = rows * cols
      this.first = performance.now()
      const n = W * Math.min(core, H), eight = new Uint8Array(n * 4), sixteen = want.sixteen ? new Uint16Array(n * 4) : null, light = want.light ? new Float32Array(n * 4) : null
      const parts: ExrChannel[] = known?.channels.map(({ name, as }) => ({ name, data: (as === "uint" ? new Uint32Array(n) : as === "float" ? new Float32Array(n) : new Float16Array(n)) as ExrChannel["data"], ...(as ? { as } : {}) })) ?? []
      // Mientras la tarjeta traza un trozo, aquí se va escribiendo el anterior. Con pases no: los canales del trozo son de la película, que usa también el siguiente
      const early = !layers && small.device.kind === "gpu"
      const seat = (k: number): { x0: number; x1: number; y0: number; h: number; tx: number; ty: number } => { const c = k % cols, r = (k - c) / cols, x0 = Math.floor((c * W) / cols), y0 = r * core; return { x0, x1: Math.floor(((c + 1) * W) / cols), y0, h: Math.min(core, H - y0), tx: from(x0, tw, W), ty: from(y0, th, H) } }
      const take = (k: number, launched?: () => void): Promise<FrameOutcome> => {
        const { tx, ty } = seat(k)
        return this.piece(pieceOf(scene, W, H, tx, ty, tw, th), { ...opts, ...fewer, maxSeconds: 0, thin: true, scales, develop, ...(want.light || layers ? { want: want.sixteen ? "both" as const : "light" as const } : want.sixteen ? { want: "sixteen" as const } : {}), ...(launched ? { launched } : {}) })
      }
      for (let r = 0; r < rows; r++) {
        const { y0, h, ty } = seat(r * cols)
        for (let c = 0; c < cols; c++) {
          const k = r * cols + c, { x0, x1, tx } = seat(k), got: FrameOutcome = await (ahead ?? take(k)), p = got.picture
          ahead = null
          if (early && k + 1 < rows * cols) {
            // Si se cae, se dirá cuando le toque
            await new Promise<void>((on) => { (ahead = take(k + 1, on)).catch(() => on()) })
          }
          this.samples = got.samples
          if (got.spread) {
            const { spread } = this, n = (x1 - x0) * h
            spread.mean += got.spread.mean * n
            spread.clean += got.spread.clean * n
            spread.most = Math.max(spread.most, got.samples)
            spread.points += n
          }
          this.spent.trace += got.seconds.trace
          this.spent.denoise += got.seconds.denoise
          const w = x1 - x0, lift = (from: ArrayLike<number> & { subarray(a: number, b: number): ArrayLike<number> }, to: { set(a: ArrayLike<number>, at: number): void }, k: number): void => { for (let y = 0; y < h; y++) { const o = ((y0 - ty + y) * tw + (x0 - tx)) * k; to.set(from.subarray(o, o + w * k), (y * W + x0) * k) } }
          lift(got.rgba, eight, 4)
          if (sixteen) lift(p!.sixteen!, sixteen, 4)
          if (light) lift(p!.light!, light, 4)
          if (layers) {
            const own = new Map(layers(p!).channels.map((c) => [c.name, c]))
            for (const to of parts) {
              const from = own.get(to.name), { data } = to
              // Donde no se ve el suelo no hay sombras suyas que contar
              if (!from) { for (let y = 0; y < h; y++) data.fill(/Catcher/.test(to.name) ? 1 : 0, y * W + x0, y * W + x1); continue }
              const { at = 0, step = 1, times = 1 } = from
              for (let y = 0; y < h; y++) for (let x = 0, i = y * W + x0, o = at + ((y0 - ty + y) * tw + (x0 - tx)) * step; x < w; x++, i++, o += step) data[i] = from.data[o] * times
            }
          }
          this.made++
          order.tell()
        }
        const cut = <T extends { subarray(a: number, b: number): T }>(a: T, k: number): T => a.subarray(0, W * h * k)
        file.add({ rows: h, eight: cut(eight, 4), ...(sixteen ? { sixteen: cut(sixteen, 4) } : {}), ...(light ? { light: cut(light, 4) } : {}), ...(parts.length ? { layers: parts } : {}) }, y0)
        this.show(eight, y0, h)
      }
      file.close()
    } catch (e) {
      file.drop()
      // Lo que se estuviera adelantando, que acabe antes de soltar la escena
      if (ahead) {
        this.stop = true
        this.order.renderer.halt()
        await (ahead as Promise<unknown>).catch(() => {})
        this.stop = (e as Error).message === "cancelado"
      }
      throw e
    }
  }

  /**
   * Con un tiempo tope, las muestras que caben en él: las mismas en todos los trozos, que si no se verían. Lo que cuesta cada una y lo que cuesta limpiar y revelar
   * sale de la pequeña; con pocas muestras cada una cuesta más, así que se mira otra vez con las que tocarían. `area`: cuántas veces más puntos son.
   */
  private async budget(sw: number, sh: number, area: number, opts: RenderOptions & { develop: DevelopSettings }): Promise<Partial<RenderOptions>> {
    const { small } = this, most = opts.maxSeconds, asked = opts.gpuSamples ?? opts.samples
    if (!(most > 0) || !small) return {}
    // Parando donde está limpio, las de media son las que cuestan
    let got = small, n = asked
    for (let turn = 0; turn < 2; turn++) {
      const each = got.seconds.trace / Math.max(1, got.spread?.mean ?? got.samples), rest = got.seconds.prepare + BULK * got.seconds.denoise, room = (most - this.seconds) / SLACK
      this.least = this.seconds + SLACK * area * (each * Math.min(FEWEST, asked) + rest)
      if (!turn && SLACK * area * (each * (opts.noise ? (got.spread?.mean ?? asked) : asked) + rest) + this.seconds <= most) { this.least = null; return {} }
      n = Math.max(Math.min(FEWEST, asked), Math.min(asked, Math.floor((room / area - rest) / each)))
      if (!turn && n < small.samples / 1.5) got = await this.piece({ width: sw, height: sh, spot: undefined }, { ...opts, ...few(opts, n), noise: undefined, maxSeconds: 0, thin: true })
      else break
    }
    if (this.least! <= most) this.least = null
    this.cut = n < asked
    // El doble de limpio cuesta el cuádruple
    const mean = opts.noise && small.spread ? small.spread.mean : 0
    if (mean && n >= FIRST) return { noise: (this.eased = Math.min(0.5, Math.round(1000 * opts.noise! * Math.sqrt(Math.max(1, mean / n))) / 1000)) }
    return { ...few(opts, n), noise: undefined }
  }

  /** Va haciendo la imagen en pequeño con lo que se escribe. */
  private show(px: Uint8Array, y0: number, rows: number): void {
    const { width: W, height: H } = this.order.scene, { width, height } = this.small!, s = (this.shown ??= { width, height, sum: new Float64Array(width * height * 4), count: new Uint32Array(width * height) })
    for (let y = 0; y < rows; y++) {
      const r = Math.min(height - 1, Math.floor(((y0 + y) * height) / H)) * width
      for (let x = 0, i = y * W * 4; x < W; x++, i += 4) {
        const k = r + Math.min(width - 1, Math.floor((x * width) / W)), o = k * 4, a = px[i + 3]
        s.sum[o] += px[i] * a
        s.sum[o + 1] += px[i + 1] * a
        s.sum[o + 2] += px[i + 2] * a
        s.sum[o + 3] += a
        s.count[k]++
      }
    }
  }
  /** Lo que hay hasta ahora, en pequeño: lo hecho y, donde aún no, lo que se midió. */
  picture(): { width: number; height: number; px: Uint8Array } | null {
    const { small, shown } = this
    if (!small) return null
    const px = Uint8Array.from(small.rgba)
    if (shown) for (let i = 0; i < shown.count.length; i++) {
      const a = shown.sum[i * 4 + 3], n = shown.count[i]
      if (!n) continue
      for (let c = 0; c < 3; c++) px[i * 4 + c] = a ? shown.sum[i * 4 + c] / a + 0.5 : 0
      px[i * 4 + 3] = a / n + 0.5
    }
    return { width: small.width, height: small.height, px }
  }
  /** Los números de la imagen, como los de cualquier otra: los medidos en pequeño, a su tamaño de verdad. */
  outcome(png: Buffer): RenderOutcome {
    const { order, small, status } = this, { width, height } = order.scene, s = small!, kx = width / s.width, ky = height / s.height, box = (b: readonly number[]): [number, number, number, number] => [Math.floor(b[0] * kx), Math.floor(b[1] * ky), Math.min(width - 1, Math.ceil((b[2] + 1) * kx) - 1), Math.min(height - 1, Math.ceil((b[3] + 1) * ky) - 1)]
    return {
      ...s, job: order.job, status, width, height, png, ...(this.samples ? { samples: this.samples } : {}), truncated: this.cut, of: order.opts.gpuSamples ?? order.opts.samples, ...(this.spread.points ? { spread: { mean: this.spread.mean / this.spread.points, clean: this.spread.clean / this.spread.points }, samples: this.spread.most } : {}), ...(this.error ? { error: this.error } : {}),
      seconds: { ...s.seconds, total: this.seconds, trace: this.spent.trace, denoise: this.spent.denoise, encode: 0 },
      stats: { ...s.stats, subjectBox: s.stats.subjectBox && box(s.stats.subjectBox) }, objects: s.objects.map((o) => ({ ...o, px: box(o.px), pixels: Math.round(o.pixels * kx * ky) })),
    }
  }
}
