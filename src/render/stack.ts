// Una imagen por capas (src/core/layers.ts): cada capa es un render de la escena vista desde ella, todas con la misma luz y las mismas muestras; al final se
// ponen una encima de otra, que es la imagen entera, y se guardan juntas en un EXR o cada una en su archivo.

import { type Groups, type LayerDef, type Sorted, groupsOf, inLayer, sortLayers } from "../core/layers.ts"
import type { State } from "../core/doc.ts"
import type { ExrChannel } from "../io/exr.ts"
import { type Band, PictureFile, type Shape, type Spec, isDeep, isLight, specOf } from "../io/save.ts"
import { Canvas, encodePNG } from "../look/png.ts"
import { onBoard } from "../video/clear.ts"
import type { Spool } from "./spool.ts"
import type { RenderOutcome } from "./types.ts"

/** Lo que se sabe de una capa ya hecha: sus puntos, en memoria o, si no caben, en el disco; qué parte de la imagen tapa, y cómo se enseña (en pequeño, si es enorme). */
export type Made = { width: number; height: number; whole?: Band; spool?: Spool; covers: number; look: { width: number; height: number; px: Uint8Array }; notes?: Shape["notes"]; outcome: RenderOutcome; info: Record<string, unknown>; /** Lo que pone cada grupo de luces, si se ha pedido y se ha podido. */ lamps?: Made[]; /** La luz, en vez de en `whole`: la de un grupo (tres números por punto), con la opacidad de la entera. */ bare?: { light: Float32Array; gain: number; alpha: Float32Array } }
/** Bytes de todas las capas que se juntan a la vez en memoria, si van en el disco. */
const BAND = 5e8
/** Un nombre que no lleve ninguna: si alguna se llama así, con un número. */
export const free = (name: string, used: readonly string[]): string => { const all = new Set(used.map((n) => n.toLowerCase())); let out = name; for (let n = 2; all.has(out.toLowerCase()); n++) out = `${name} ${n}`; return out }
export type Taking = { state: State; ev?: number; /** Cómo se llama, delante de sus pases. */ name?: string; /** La escena entera, que es la que manda en el encuadre. */ whole?: State; /** Sin fondo. */ clear?: boolean; /** Que apunte además lo que pone cada grupo de luces, si puede. */ groups?: Groups; /** Solo para medir la luz. */ small?: boolean; /** Se le dice cómo pararlo. */ started?: (stop: () => void) => void; /** Se llama al acabar, con lo que se haya calculado. */ keep: (m: Made) => void }
export type StackOrder = {
  job: string
  state: State
  layers: readonly LayerDef[]
  wanted: ReadonlySet<string>
  /** En qué archivo va cada una, y (null) todas juntas. */
  place: (name: string | null) => string
  spec: Spec
  /** Todas en el mismo EXR. */
  one: boolean
  version: string
  /** Hace un render de una escena, y espera a que acabe. */
  take: (t: Omit<Taking, "keep">) => Promise<Made>
  halt: () => void
  /** Pide la exposición a la imagen entera. */
  auto: boolean
  clear: boolean
  tell: () => void
}
type Kept = { def: LayerDef; made: Made; file?: string }

export class Stack {
  readonly order: StackOrder
  readonly sorted: Sorted
  status: "running" | "done" | "cancelled" | "failed" = "running"
  error: string | null = null
  readonly done: Promise<void>
  readonly kept: Kept[] = []
  /** Las que se van a hacer. */
  readonly todo: readonly number[]
  readonly files: string[] = []
  private whole: Made["look"] | null = null
  private stop = false
  private readonly began = performance.now()
  private ended = 0
  private ev: number | undefined

  constructor(order: StackOrder) {
    this.order = order
    this.sorted = sortLayers(order.state, order.layers)
    // La que se ha añadido con lo que sobraba, si se piden todas
    const every = order.layers.every((l) => order.wanted.has(l.name))
    this.todo = this.sorted.layers.flatMap((l, i) => (order.wanted.has(l.name) || (every && !order.layers.includes(l)) ? [i] : []))
    this.done = this.run().then(() => { this.status = "done" }, (e) => {
      this.status = this.stop ? "cancelled" : "failed"
      if (!this.stop) this.error = (e as Error).message
    }).then(() => {
      this.clean()
      this.ended = performance.now()
      order.tell()
    })
  }
  get seconds(): number {
    return ((this.ended || performance.now()) - this.began) / 1000
  }
  cancel(): void {
    if (this.status !== "running") return
    this.stop = true
    this.order.halt()
  }

  private async run(): Promise<void> {
    const { order, sorted } = this, { state } = order
    // Todas con la misma luz, que es la que pediría la imagen entera
    if (order.auto) this.ev = (await order.take({ state, small: true })).outcome.stats.exposure.ev
    // Las que son la misma imagen con otras luces salen todas de la misma pasada
    const groups = groupsOf(state, sorted), done = new Map<number, Made>()
    for (const k of this.todo) {
      if (this.stop) throw new Error("cancelado")
      const made = done.get(k) ?? await order.take({ ...(groups && k === sorted.back && this.todo.length > 1 ? { groups } : {}), state: inLayer(state, sorted, k), whole: state, name: sorted.layers[k].name, ...(k === sorted.back ? {} : { clear: true }), ...(this.ev === undefined ? {} : { ev: this.ev }) })
      if (made.outcome.status !== "done") throw new Error(made.outcome.error ?? "cancelado")
      made.lamps?.forEach((m, g) => { if (g < groups!.versions.length) done.set(groups!.versions[g], m) })
      delete made.lamps
      this.kept.push({ def: sorted.layers[k], made })
      order.tell()
    }
    await this.save()
  }
  /** Suelta lo que haya en el disco. */
  private clean(): void {
    for (const { made } of this.kept) made.spool?.close()
  }
  /** Las que juntas dan la imagen, si se han hecho todas. */
  private get joined(): Kept[] | null {
    const own = this.kept.filter((x) => !x.def.apart)
    return own.length && own.length === this.sorted.layers.filter((l) => !l.apart).length ? own : null
  }
  private async save(): Promise<void> {
    const { order, joined, kept } = this, { spec } = order, { width, height } = kept[0].made, light = isLight(spec), notes = { software: `Kulture ${order.version}`, "kulture:exposure": kept[0].made.outcome.stats.exposure.ev }, names = kept.map((x) => x.def.name)
    if (joined) { const all = joined.map((x) => x.made.look); this.whole = { ...all[0], px: over8(all.map((l) => l.px)) } }
    /** Una franja de una capa. De lo que está en el disco se trae solo lo que haga falta. */
    const part = ({ whole, spool }: Made, y: number, rows: number, what: "eight" | "sixteen" | "light", more = false): Band => whole ?? spool!.read(y, rows, (["eight", "sixteen", "light", "more"] as const).filter((k) => k !== what && !(more && k === "more")))
    /** Escribe un archivo, entero o por franjas. `bytes`: los de todo lo que hay que tener a la vez de cada punto. */
    const write = async (file: string, spec: Spec, shape: Omit<Shape, "width" | "height">, bytes: number, band: (y: number, rows: number) => Omit<Band, "rows">): Promise<string> => {
      const f = await PictureFile.open(file, spec, { width, height, ...shape }), rows = kept.some((x) => x.made.spool) ? Math.max(f.step, Math.floor(BAND / (width * bytes) / f.step) * f.step) : height
      try {
        for (let y = 0; y < height; y += rows) {
          if (this.stop) throw new Error("cancelado")
          const n = Math.min(rows, height - y)
          f.add({ ...band(y, n), rows: n })
          // Que dé tiempo a saber que hay que parar
          if (y + rows < height) await new Promise((on) => setImmediate(on))
        }
        f.close()
      } catch (e) {
        f.drop()
        throw e
      }
      this.files.push(file)
      return file
    }
    // Los canales de más de cada una, y lo que ocupan
    const extra = (m: Made): readonly ExrChannel[] => (m.whole ?? m.spool!.read(0, 0, ["eight", "sixteen", "light"])).layers ?? [], named = (l: readonly ExrChannel[]): { name: string; as?: ExrChannel["as"] }[] => l.map(({ name, as }) => ({ name, ...(as ? { as } : {}) })), weigh = (l: readonly ExrChannel[]): number => l.reduce((n, c) => n + (c.as && c.as !== "half" ? 4 : 2), 0)
    if (order.one) {
      // Todas en uno, con el nombre de cada una delante de sus canales; y juntas, en «Composite», que es lo que enseña quien no sabe de capas
      const own = (name: string, a: Float32Array): ExrChannel[] => ["R", "G", "B", "A"].map((c, at) => ({ name: `${name}.Combined.${c}`, data: a, at, step: 4 })), apart = joined ? kept : kept.slice(1), none = new Float32Array(0), all = kept.map((x) => extra(x.made)), main = joined ? `${free("Composite", names)}.Combined.` : `${kept[0].def.name}.Combined.`
      await write(order.place(null), spec, { alpha: true, notes: { ...notes, ...Object.assign({}, ...kept.map((x) => x.made.notes ?? {})) }, main, layers: named([...apart.flatMap((x) => own(x.def.name, none)), ...all.flat()]) }, kept.length * 16 + weigh(all.flat()) + 16, (y, rows) => {
        const got = kept.map((x) => part(x.made, y, rows, "light", true)), of = (x: Kept): Float32Array => got[kept.indexOf(x)].light!, bared = ({ def: { name }, made: { bare } }: Kept): ExrChannel[] | undefined => bare && [...["R", "G", "B"].map((c, at): ExrChannel => ({ name: `${name}.Combined.${c}`, data: bare.light, at, step: 3, times: bare.gain })), { name: `${name}.Combined.A`, data: bare.alpha, at: 3, step: 4 }]
        return { light: joined ? overLight(joined.map(of)) : of(kept[0]), layers: [...apart.flatMap((x) => bared(x) ?? own(x.def.name, of(x))), ...got.flatMap((b) => b.layers ?? [])] }
      })
      return
    }
    const what = light ? "light" as const : isDeep(spec) ? "sixteen" as const : "eight" as const, each = light ? 16 : isDeep(spec) ? 8 : 4
    for (const x of kept) {
      const more = extra(x.made)
      x.file = await write(order.place(x.def.name), spec, { alpha: true, ...(light ? { notes } : {}) }, each, (y, rows) => ({ [what]: part(x.made, y, rows, what)[what] }))
      if (more.length) await write(order.place(x.def.name).replace(/\.[^.]+$/, ".exr"), specOf("a.exr", undefined, undefined), { alpha: true, notes: { ...notes, ...x.made.notes }, main: `${x.def.name}.Combined.`, layers: named(more) }, 16 + weigh(more), (y, rows) => { const { light, layers } = part(x.made, y, rows, "light", true); return { light, layers } })
    }
    if (joined) await write(order.place(null), spec, { alpha: order.clear, ...(light ? { notes } : {}) }, each * (joined.length + 1), (y, rows) => {
      const all = joined.map((x) => part(x.made, y, rows, what))
      return what === "light" ? { light: overLight(all.map((b) => b.light!)) } : what === "sixteen" ? { sixteen: over16(all.map((b) => b.sixteen!)) } : { eight: over8(all.map((b) => b.eight!)) }
    })
  }

  /** Lo que se enseña: la imagen entera y, debajo, cada capa sobre un tablero de grises. */
  picture(): Buffer | null {
    const { kept, whole } = this, first = kept[0]?.made
    if (!first) return null
    const { width, height } = first.look, shown = [...(whole ? [{ name: "juntas", ...whole }] : []), ...kept.map((x) => ({ name: x.def.name, ...x.made.look }))]
    const cols = shown.length <= 3 ? shown.length : Math.ceil(Math.sqrt(shown.length)), rows = Math.ceil(shown.length / cols), k = Math.min(1, 1560 / (cols * width), 1200 / (rows * height)), W = Math.max(16, Math.round(width * k)), H = Math.max(16, Math.round(height * k)), sheet = new Canvas(cols * W + (cols - 1) * 4, rows * H + (rows - 1) * 4, [16, 18, 22])
    shown.forEach(({ name, px, width: w, height: h }, i) => {
      const one = new Canvas(W, H)
      one.px.set(onBoard(smaller(px, w, h, W, H), W, H))
      one.text(name, 8, 6, [255, 255, 255], [16, 18, 22])
      sheet.paste(one, (i % cols) * (W + 4), Math.floor(i / cols) * (H + 4))
    })
    return encodePNG(sheet.w, sheet.h, sheet.px, 3, "photo")
  }
  answer(): { ok: boolean; status: string; job: string; file?: string; png: Buffer | null; info: Record<string, unknown> } {
    const { order, kept, status, sorted } = this, last = kept.at(-1)?.made.info ?? {}, { size, samples, device, camera, documentSeq, time } = last as Record<string, unknown>, warnings = [...new Set([...sorted.notes, ...kept.flatMap((x) => (x.made.info.warnings as string[] | undefined) ?? []).filter((w) => !/^El sujeto ocupa|^Imagen oscura/.test(w))])]
    if (status === "running") warnings.push(`Voy por la capa ${kept.length + 1} de ${this.todo.length}. Pide el resultado con render { job: "${order.job}" }.`)
    return {
      ok: status !== "failed", status, job: order.job, ...(status === "done" ? { file: this.files.at(-1) } : {}), png: this.picture(),
      info: {
        size, ...(time !== undefined ? { time } : {}), samples, seconds: Math.round(this.seconds * 10) / 10, device, exposure: { ev: Math.round((this.ev ?? kept[0]?.made.outcome.stats.exposure.ev ?? 0) * 100) / 100, auto: order.auto },
        layers: sorted.layers.flatMap((l, k) => {
          if (!this.todo.includes(k)) return []
          const x = kept.find((x) => x.def === l), objects = l.apart ? l.show : [...sorted.of].filter(([, i]) => i === k).map(([id]) => id)
          return [{ name: l.name, ...(l.apart ? { apart: true } : {}), ...(l.lights ? { lights: l.lights.length > 12 ? [...l.lights.slice(0, 12), `y ${l.lights.length - 12} más`] : l.lights } : {}), objects: objects.length > 12 ? [...objects.slice(0, 12), `y ${objects.length - 12} más`] : objects, ...(k === sorted.shadow ? { shadow: true } : {}), ...(x ? { covers: `${Math.round(x.made.covers * 1000) / 10} %`, ...(x.made.outcome.seconds.total ? { seconds: Math.round(x.made.outcome.seconds.total * 10) / 10 } : {}) } : {}), ...(x?.file ? { file: x.file } : {}) }]
        }),
        order: "de atrás adelante: cada una se pone encima de la anterior", ...(this.files.length > 1 ? { files: this.files } : {}), camera, documentSeq, ...(this.error ? { error: this.error } : {}), ...(warnings.length ? { warnings } : {}),
      },
    }
  }
}
/** Unas encima de otras, sin premultiplicar. */
function over<T extends Uint8Array | Uint16Array>(list: readonly T[], out: T, top: number): T {
  out.set(list[0])
  for (const a of list.slice(1))
    for (let i = 0; i < a.length; i += 4) {
      const k = a[i + 3]
      if (!k) continue
      if (k === top) {
        for (let c = 0; c < 4; c++) out[i + c] = a[i + c]
        continue
      }
      const under = (out[i + 3] * (top - k)) / top, all = k + under
      for (let c = 0; c < 3; c++) out[i + c] = (a[i + c] * k + out[i + c] * under) / all + 0.5
      out[i + 3] = all + 0.5
    }
  return out
}
const over8 = (l: readonly Uint8Array[]): Uint8Array => over(l, new Uint8Array(l[0].length), 255)
const over16 = (l: readonly Uint16Array[]): Uint16Array => over(l, new Uint16Array(l[0].length), 65535)
/** Lo mismo con la luz, premultiplicada. */
function overLight(list: readonly Float32Array[]): Float32Array {
  if (list.length === 1) return list[0]
  const out = Float32Array.from(list[0])
  for (const a of list.slice(1)) for (let i = 0; i < a.length; i += 4) { const left = 1 - Math.min(1, a[i + 3]); for (let c = 0; c < 4; c++) out[i + c] = a[i + c] + out[i + c] * left }
  return out
}
/** En pequeño, con su opacidad. */
function smaller(px: Uint8Array, w: number, h: number, W: number, H: number): Uint8Array {
  if (W === w && H === h) return px
  const out = new Uint8Array(W * H * 4)
  // Algo más pequeña nada más: basta el punto que toca, que esto es solo para enseñarla
  if (w < 2 * W && h < 2 * H) {
    const from = new Uint32Array(px.buffer, px.byteOffset, w * h), to = new Uint32Array(out.buffer)
    for (let y = 0, o = 0; y < H; y++) for (let x = 0, r = Math.floor(((y + 0.5) * h) / H) * w; x < W; x++, o++) to[o] = from[r + Math.floor(((x + 0.5) * w) / W)]
    return out
  }
  for (let y = 0, o = 0; y < H; y++) {
    const y0 = Math.floor((y * h) / H), y1 = Math.max(y0 + 1, Math.floor(((y + 1) * h) / H))
    for (let x = 0; x < W; x++, o += 4) {
      const x0 = Math.floor((x * w) / W), x1 = Math.max(x0 + 1, Math.floor(((x + 1) * w) / W))
      let r = 0, g = 0, b = 0, a = 0
      for (let j = y0; j < y1; j++) for (let i = x0, p = (j * w + x0) * 4; i < x1; i++, p += 4) { const k = px[p + 3]; (r += px[p] * k), (g += px[p + 1] * k), (b += px[p + 2] * k), (a += k) }
      if (a) (out[o] = r / a + 0.5), (out[o + 1] = g / a + 0.5), (out[o + 2] = b / a + 0.5)
      out[o + 3] = a / ((y1 - y0) * (x1 - x0)) + 0.5
    }
  }
  return out
}
