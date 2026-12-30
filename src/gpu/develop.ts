// El revelado de los fotogramas de un vídeo, en la tarjeta (wgsl/develop.wgsl): de los cien megas que ocupa la película solo hace falta traer los
// cuatro de la imagen. Las fotos sueltas se revelan en src/render/post.ts, con sus números.

import { readFileSync } from "node:fs"
import { hexToLinear, srgbToLinear } from "../tex/color.ts"
import { untone } from "../render/darkroom.ts"
import { AGX_CONTRAST, makeToner, whiteBalance } from "../render/tone.ts"
import type { DevelopSettings } from "../render/types.ts"
import type { Pool } from "./denoise.ts"
import type { Gpu } from "./device.ts"
import { compile } from "./tracer.ts"

/** Lo que se ve de cada objeto: cuántos píxeles y su caja. */
export type Spot = { object: number; pixels: number; px: [number, number, number, number] }
export type Print = {
  width: number
  height: number
  /** La luz y lo que tapa cada píxel (4 números), y qué parte le queda al suelo invisible (lo mismo), si se ve. */
  image: any
  shade: any | null
  /** El entorno que se ve detrás, si va aparte, y lo que arrastra el viento por delante: en qué palabra empieza cada uno. */
  sky: { buffer: any; at: number | null; drift: number | null } | null
  /** De quién es cada píxel (ver temporal.wgsl), en qué palabra empieza y cuántos objetos hay. 0: no hace falta contarlos. */
  owners: { buffer: any; at: number; objects: number }
}

const TONES = { agx: 0, neutral: 1, filmic: 2 } as const
const layouts = new WeakMap<object, any>()

/** Revela y trae los píxeles, RGBA de 8 bits. `s.exposure` tiene que ser un número: en un vídeo no cambia de un fotograma a otro. */
export async function print(gpu: Gpu, pool: Pool, p: Print, s: Omit<DevelopSettings, "denoise">): Promise<{ /** Al volver está encargada; llega cuando esté. */ image: Promise<{ rgba: Uint8Array; spots: Spot[] }> }> {
  const { device, usage: U, mapRead } = gpu, { width, height } = p, n = width * height, held: any[] = []
  let layout = layouts.get(device)
  if (!layout) layouts.set(device, (layout = device.createBindGroupLayout({ entries: ["uniform", ...Array(4).fill("read-only-storage"), ...Array(3).fill("storage"), "read-only-storage"].map((type, binding) => ({ binding, visibility: 4, buffer: { type } })) })))
  const take = (bytes: number, usage: number): any => {
    const b = pool.take(gpu, Math.max(16, Math.ceil(bytes / 16) * 16), usage)
    held.push(b)
    return b
  }
  const ev = s.exposure as number, look = { contrast: s.contrast ?? 1, saturation: s.saturation ?? 1, warmth: s.warmth ?? 0, lift: s.lift ?? 0, vivid: s.vivid ?? 0 }, bloom = s.background === "transparent" ? 0 : Math.min(1, Math.max(0, s.bloom ?? 0)) * 0.3
  const env = s.background === "environment", clear = s.background === "transparent", mixed = !!s.haze && !env, gain = whiteBalance(look.warmth, s.tint).map((w) => w * 2 ** ev)
  // El fondo de cada fila, y con aire por medio la luz que daría ese color
  const rows = new Float32Array(height * 8)
  if (!env && !clear) {
    const tone = makeToner(s.tone, 2 ** ev, look), row = new Float64Array(3), back = new Float64Array(3), hex = (h: string): number[] => [16, 8, 0].map((q) => ((parseInt(h.slice(1), 16) >> q) & 255) / 255)
    const bg = s.background, ends = typeof bg === "object" ? [hex(bg.top), hex(bg.bottom)] : null
    if (typeof bg === "string") hexToLinear(bg, row)
    for (let y = 0; y < height; y++) {
      if (ends) for (let c = 0; c < 3; c++) row[c] = srgbToLinear(ends[0][c] + (ends[1][c] - ends[0][c]) * (height > 1 ? y / (height - 1) : 0))
      if (mixed && (ends || !y)) untone(tone, row, 2 / 2 ** ev, back)
      rows.set(row, y * 8)
      rows.set(back, y * 8 + 4)
    }
  }
  // Los pisos del resplandor, cada uno la mitad que el anterior
  const floors = [{ w: width, h: height, at: 0 }]
  if (bloom > 0) while (floors.length < 9 && Math.min(floors.at(-1)!.w, floors.at(-1)!.h) >= 8) {
    const a = floors.at(-1)!
    floors.push({ w: (a.w + 1) >> 1, h: (a.h + 1) >> 1, at: a.at + a.w * a.h * 3 })
  }
  const last = floors.at(-1)!, spare = take(16, U.STORAGE), rowsOn = take(rows.byteLength, U.STORAGE | U.COPY_DST), levels = bloom > 0 ? take((last.at + last.w * last.h * 3) * 4, U.STORAGE) : take(32, U.STORAGE)
  const pixels = take(n * 4, U.STORAGE | U.COPY_SRC), { objects } = p.owners, boxes = take(Math.max(1, objects) * 20, U.STORAGE | U.COPY_SRC | U.COPY_DST)
  device.queue.writeBuffer(rowsOn, 0, rows)
  const code = `// ==== develop.wgsl\n${readFileSync(new URL("./wgsl/develop.wgsl", import.meta.url), "utf8")}`, enc = device.createCommandEncoder()
  enc.clearBuffer(boxes)
  type Floor = (typeof floors)[number]
  const step = async (entry: "first" | "shrink" | "spread" | "reveal" | "tally", from: Floor, to: Floor, own = 0, wide = 1): Promise<void> => {
    const pipe = await compile(gpu, "revelado", code, entry, device.createPipelineLayout({ bindGroupLayouts: [layout] })), b = new ArrayBuffer(128), u = new Uint32Array(b), f = new Float32Array(b)
    u.set([width, height, TONES[s.tone], env ? 2 : clear ? (mixed ? 4 : 3) : mixed ? 1 : 0])
    f.set([...gain, look.contrast * (s.tone === "agx" ? AGX_CONTRAST : 1), look.saturation, bloom, clear ? 0 : Math.min(1, Math.max(0, s.vignette ?? 0))], 4)
    u.set([(p.shade ? 1 : 0) | (p.sky && p.sky.at !== null ? 2 : 0) | (p.sky && p.sky.drift !== null ? 4 : 0), from.at, from.w, from.h, to.at, to.w, to.h], 11)
    f.set([own, wide], 18)
    f[24] = Math.min(1, Math.max(0, s.faded ?? 0))
    f[26] = Math.max(0, s.lift ?? 0)
    f[27] = Math.min(1, Math.max(0, s.vivid ?? 0))
    u.set([0, objects, p.owners.at, p.sky?.at ?? 0], 20)
    u[25] = p.sky?.drift ?? 0
    const c = take(128, U.UNIFORM | U.COPY_DST)
    device.queue.writeBuffer(c, 0, b)
    const pass = enc.beginComputePass()
    pass.setPipeline(pipe)
    pass.setBindGroup(0, device.createBindGroup({ layout, entries: [c, p.image, p.shade ?? spare, rowsOn, p.owners.buffer, levels, pixels, boxes, p.sky?.buffer ?? spare].map((buffer, binding) => ({ binding, resource: { buffer } })) }))
    pass.dispatchWorkgroups(Math.ceil(to.w / 8), Math.ceil(to.h / 8))
    pass.end()
  }
  const whole = floors[0]
  if (bloom > 0) {
    await step("first", whole, whole)
    for (let i = 1; i < floors.length; i++) await step("shrink", floors[i - 1], floors[i])
    // En cada paso, cuatro quintos de la luz siguen hacia lo más ancho; el último piso no pone nada suyo
    for (let i = floors.length - 2; i >= 0; i--) await step("spread", floors[i + 1], floors[i], i ? 0.2 : 0, i ? 0.8 : 1)
  }
  await step("reveal", whole, whole)
  if (objects) await step("tally", whole, whole)
  const back = take(n * 4, U.COPY_DST | U.MAP_READ), count = objects ? take(objects * 20, U.COPY_DST | U.MAP_READ) : null
  enc.copyBufferToBuffer(pixels, 0, back, 0, n * 4)
  if (count) enc.copyBufferToBuffer(boxes, 0, count, 0, objects * 20)
  device.queue.submit([enc.finish()])
  const image = Promise.all([back.mapAsync(mapRead), count?.mapAsync(mapRead)]).then(() => {
    const rgba = new Uint8Array(back.getMappedRange(0, n * 4).slice(0)), spots: Spot[] = []
    back.unmap()
    if (count) {
      const c = new Uint32Array(count.getMappedRange(0, objects * 20))
      for (let o = 0; o < objects; o++) if (c[o * 5]) spots.push({ object: o, pixels: c[o * 5], px: [width - c[o * 5 + 1], height - c[o * 5 + 2], c[o * 5 + 3] - 1, c[o * 5 + 4] - 1] })
      count.unmap()
    }
    for (const b of held) pool.give(b)
    return { rgba, spots: spots.sort((a, b) => b.pixels - a.pixels) }
  })
  return { image }
}
