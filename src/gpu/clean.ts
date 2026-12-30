// Quién sigue y quién ha acabado, mirado en la tarjeta: la película no sale de ella (ver src/render/clean.ts). Detrás de la película van la lista de los puntos
// que siguen y con cuántas muestras se dejó cada uno.

import type { Tone } from "../core/scene.ts"
import { exposureOf } from "../render/post.ts"
import { type Behind, UNKNOWN } from "../render/clean.ts"
import type { Gpu } from "./device.ts"
import { compile, shaderText } from "./shaders.ts"

/** Números de más por punto que hacen falta en la película. */
export const ADAPT_STRIDE = 2
const layouts = new WeakMap<object, any>()
const layoutOf = (device: any): any => {
  let l = layouts.get(device)
  if (!l) layouts.set(device, (l = device.createBindGroupLayout({ entries: ["uniform", "storage", "storage"].map((type, binding) => ({ binding, visibility: 4, buffer: { type } })) })))
  return l
}
type Entry = "judge" | "retire" | "recall" | "stretch" | "meter"
type How = { samples?: number; noise?: number; gain?: number; stretch?: number; last?: number; behind?: Behind }

export class Judge {
  private readonly gpu: Gpu
  private readonly film: any
  private readonly size: { width: number; height: number; /** Dónde empieza la lista. */ at: number; /** Y lo que se ve del fondo (0, no lo hay). */ seen: number; split: number; floor: boolean; /** Lo que va detrás de la película: 0, nada; 1, los pases; más, cuántos números por punto de los grupos de luces. */ parts: number }
  private readonly tally: any
  constructor(gpu: Gpu, film: any, size: Judge["size"]) {
    this.gpu = gpu
    this.film = film
    this.size = size
    this.tally = gpu.device.createBuffer({ size: 769 * 4 + 12, usage: gpu.usage.STORAGE | gpu.usage.COPY_SRC | gpu.usage.COPY_DST })
  }
  private async run(entries: readonly Entry[], how: How): Promise<void> {
    const { gpu, film, tally, size: { width, height, at, seen, split, floor, parts } } = this, { device } = gpu, layout = layoutOf(device), code = shaderText(["clean"]), pipes = await Promise.all(entries.map((e) => compile(gpu, "limpio", code, e, device.createPipelineLayout({ bindGroupLayouts: [layout] }))))
    const bytes = new ArrayBuffer(64), u = new Uint32Array(bytes), f = new Float32Array(bytes), c = device.createBuffer({ size: 64, usage: gpu.usage.UNIFORM | gpu.usage.COPY_DST })
    u.set([width, height, at, at + width * height])
    f.set([how.samples ?? 1, split, how.noise ?? 0, how.gain ?? 1, how.stretch ?? 1], 4)
    const { back, veil, edge, wide } = how.behind ?? UNKNOWN
    u.set([(floor ? 1 : 0) | (wide ? 2 : 0), parts, how.last ?? 0, seen], 9)
    f.set([back, veil, edge], 13)
    device.queue.writeBuffer(c, 0, bytes)
    const enc = device.createCommandEncoder(), group = device.createBindGroup({ layout, entries: [c, film, tally].map((buffer, binding) => ({ binding, resource: { buffer } })) })
    entries.forEach((e, i) => {
      const p = enc.beginComputePass(), groups = Math.ceil((how.last ?? 0) / 64)
      p.setPipeline(pipes[i])
      p.setBindGroup(0, group)
      if (e === "recall") p.dispatchWorkgroups(Math.min(65535, groups), Math.max(1, Math.ceil(groups / 65535)))
      else p.dispatchWorkgroups(Math.ceil(width / 8), Math.ceil(height / 8))
      p.end()
    })
    device.queue.submit([enc.finish()])
    c.destroy()
  }
  private async counted(entry: "judge" | "meter", how: How): Promise<Uint32Array> {
    const { gpu, tally } = this, { device, usage: U } = gpu
    device.queue.writeBuffer(tally, 0, new Uint32Array(772))
    await this.run([entry], how)
    const b = device.createBuffer({ size: 769 * 4 + 12, usage: U.COPY_DST | U.MAP_READ }), enc = device.createCommandEncoder()
    enc.copyBufferToBuffer(tally, 0, b, 0, 769 * 4 + 12)
    device.queue.submit([enc.finish()])
    await b.mapAsync(gpu.mapRead)
    const got = new Uint32Array(b.getMappedRange().slice(0))
    b.destroy()
    return got
  }
  async judge(samples: number, noise: number, gain: number, behind?: Behind): Promise<number> {
    const [last] = await this.counted("judge", { samples, noise, gain, ...(behind ? { behind } : {}) })
    // Los de la lista siguen; los demás, si no habían acabado ya, acaban aquí
    await this.run(last ? ["retire", "recall"] : ["retire"], { samples, last })
    return last
  }
  async meter(samples: number, tone: Tone, glare: number): Promise<number> {
    return exposureOf((await this.counted("meter", { samples })).subarray(1, 769), null, tone, glare)
  }
  stretch(from: number, to: number): Promise<void> {
    return this.run(["stretch"], { stretch: to / from })
  }
  close(): void {
    this.tally.destroy()
  }
}
