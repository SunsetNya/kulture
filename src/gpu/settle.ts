// Los pases, acabados en la tarjeta (settle.wgsl): cada parte de la luz se limpia y se reparte sin sacarla de ella, que era ir y volver con cientos de megas.

import { PART_STRIDE } from "../render/parts.ts"
import type { SheetPlan, Sheets } from "../render/types.ts"
import { type Box, Pool, denoiseInto, gauge } from "./denoise.ts"
import type { Gpu } from "./device.ts"
import { compile, shaderText } from "./shaders.ts"

const FILM_STRIDE = 25
const layouts = new WeakMap<object, any>()
const layoutOf = (device: any): any => {
  let l = layouts.get(device)
  if (!l) layouts.set(device, (l = device.createBindGroupLayout({ entries: ["uniform", "storage", "read-only-storage", "read-only-storage", "read-only-storage", "storage"].map((type, binding) => ({ binding, visibility: 4, buffer: { type } })) })))
  return l
}

const folds = new WeakMap<object, any>()
const foldLayout = (device: any): any => {
  let l = folds.get(device)
  if (!l) folds.set(device, (l = device.createBindGroupLayout({ entries: ["uniform", "read-only-storage", "read-only-storage", "storage"].map((type, binding) => ({ binding, visibility: 4, buffer: { type } })) })))
  return l
}

/** Qué partes de la luz llevan algo, y dónde: las vacías no se limpian, y de las demás, solo ese rectángulo. Deja medida la luz con la que entra cada una en la red. */
export type Filled = { which: { part: number; box: Box }[]; scales: Map<string, number> }
export async function filledOnCard(gpu: Gpu, film: any, width: number, height: number, samples: number, guides: boolean, scales = new Map<string, number>()): Promise<Filled> {
  const { device, usage: U, mapRead } = gpu, cols = Math.ceil(width / 8), rows = Math.ceil(height / 8), layout = layoutOf(device), own: any[] = [], make = (size: number, usage: number): any => { const b = device.createBuffer({ size, usage }); own.push(b); return b }
  try {
    const pipe = await compile(gpu, "pases", shaderText(["settle"]), "scan", device.createPipelineLayout({ bindGroupLayouts: [layout] })), size = Math.ceil((cols * rows * 4) / 16) * 16, out = make(size, U.STORAGE | U.COPY_SRC), back = make(size, U.COPY_DST | U.MAP_READ), c = make(32, U.UNIFORM | U.COPY_DST), nothing = [16, 16, 16].map((n) => make(n, U.STORAGE)), enc = device.createCommandEncoder(), p = enc.beginComputePass()
    device.queue.writeBuffer(c, 0, new Uint32Array([width, height, 0, 0, 0, 0, 0, 0]))
    p.setPipeline(pipe)
    p.setBindGroup(0, device.createBindGroup({ layout, entries: [c, film, ...nothing, out].map((buffer, binding) => ({ binding, resource: { buffer } })) }))
    p.dispatchWorkgroups(cols, rows)
    p.end()
    enc.copyBufferToBuffer(out, 0, back, 0, size)
    device.queue.submit([enc.finish()])
    await back.mapAsync(mapRead)
    const bits = new Float32Array(back.getMappedRange().slice(0)), boxes = Array.from({ length: 8 }, () => [Infinity, Infinity, 0, 0])
    for (let y = 0, i = 0; y < rows; y++) for (let x = 0; x < cols; x++, i++) for (let k = 0; bits[i] >> k; k++) if (bits[i] & (1 << k)) { const b = boxes[k]; (b[0] = Math.min(b[0], x * 8)), (b[1] = Math.min(b[1], y * 8)), (b[2] = Math.max(b[2], Math.min(width, x * 8 + 8))), (b[3] = Math.max(b[3], Math.min(height, y * 8 + 8))) }
    const which = boxes.flatMap((box, part) => (box[2] ? [{ part, box: box as unknown as Box }] : []))
    await gauge(gpu, film, width, height, samples, guides, which.map(({ part }) => partAt(width * height, part)), scales)
    return { which, scales }
  } finally {
    for (const b of own) b.destroy()
  }
}
const partAt = (n: number, part: number): { from: number; stride: number; name: string } => ({ from: n * FILM_STRIDE + part * 3, stride: PART_STRIDE, name: `parte ${part * 3}` })

/** Acaba los pases de una imagen por partes en la película de la tarjeta, y trae los que se piden. `light`: la imagen ya limpia, si se limpia. `sums`: cuánta luz lleva cada cosa: mate, reflejo, transmisión, aire y lo que brilla. */
export async function settleOnCard(gpu: Gpu, film: any, width: number, height: number, samples: number, light: Float32Array | null, guides: boolean, objects: Float32Array, materials: Float32Array, plan: SheetPlan, filled: Promise<Filled> | null): Promise<{ sums: number[]; sheets: Sheets }> {
  const { device, usage: U, mapRead } = gpu, n = width * height, own: any[] = [], pool = new Pool(), cells = Math.ceil(width / 8) * Math.ceil(height / 8), layout = layoutOf(device), code = shaderText(["settle"])
  const buffer = (size: number, usage: number, data?: Float32Array | Uint32Array): any => { const b = device.createBuffer({ size: Math.max(16, Math.ceil(size / 16) * 16), usage }); own.push(b); if (data) device.queue.writeBuffer(b, 0, data); return b }
  const sums = buffer(cells * 20, U.STORAGE | U.COPY_SRC), nothing = buffer(16, U.STORAGE), names = new Uint32Array(objects.length + materials.length)
  names.set(new Uint32Array(objects.buffer, objects.byteOffset, objects.length))
  names.set(new Uint32Array(materials.buffer, materials.byteOffset, materials.length), objects.length)
  const named = buffer(names.byteLength, U.STORAGE | U.COPY_DST, names), lit = light ? buffer(light.byteLength, U.STORAGE | U.COPY_DST, light) : nothing
  const run = async (entry: "settle", cleaned: number, clean: any): Promise<void> => {
    const pipe = await compile(gpu, "pases", code, entry, device.createPipelineLayout({ bindGroupLayouts: [layout] })), b = new ArrayBuffer(32), u = new Uint32Array(b)
    u.set([width, height, 0, light ? 1 : 0, cleaned, objects.length])
    new Float32Array(b)[2] = samples
    const c = buffer(32, U.UNIFORM | U.COPY_DST, u), enc = device.createCommandEncoder(), p = enc.beginComputePass()
    p.setPipeline(pipe)
    p.setBindGroup(0, device.createBindGroup({ layout, entries: [c, film, lit, clean, named, sums].map((buffer, binding) => ({ binding, resource: { buffer } })) }))
    p.dispatchWorkgroups(Math.ceil(width / 8), Math.ceil(height / 8))
    p.end()
    device.queue.submit([enc.finish()])
  }
  const fetch = async (count: number, from = sums): Promise<Float32Array> => {
    const b = buffer(count * 4, U.COPY_DST | U.MAP_READ), enc = device.createCommandEncoder()
    enc.copyBufferToBuffer(from, 0, b, 0, count * 4)
    device.queue.submit([enc.finish()])
    await b.mapAsync(mapRead)
    // En memoria que ven todos los hilos: son cientos de megas, y quien los escriba los reparte
    const got = new Float32Array(new SharedArrayBuffer(count * 4))
    new Uint8Array(got.buffer).set(new Uint8Array(b.getMappedRange(0, count * 4)))
    return got
  }
  /** Las hojas que se piden, y nada más. */
  const folded = async (): Promise<Sheets> => {
    const sheet = n + (n & 1), { halves, lights, reals } = plan, gain = await plan.gain, words = (halves.length * sheet) / 2 + reals.length * sheet, at: Sheets["at"] = new Map()
    if (!words) return { gain, at }
    const l = foldLayout(device), pipe = await compile(gpu, "hojas", shaderText(["fold"]), "fold", device.createPipelineLayout({ bindGroupLayouts: [l] })), b = new ArrayBuffer(32), u = new Uint32Array(b)
    u.set([n, sheet, halves.length, reals.length, lights, 0, n * FILM_STRIDE])
    new Float32Array(b)[5] = gain
    const out = buffer(words * 4, U.STORAGE | U.COPY_SRC), entries = [buffer(32, U.UNIFORM | U.COPY_DST, u), film, buffer((halves.length + reals.length) * 4, U.STORAGE | U.COPY_DST, Uint32Array.from([...halves, ...reals])), out], enc = device.createCommandEncoder(), p = enc.beginComputePass(), groups = Math.ceil(n / 128)
    p.setPipeline(pipe)
    p.setBindGroup(0, device.createBindGroup({ layout: l, entries: entries.map((buffer, binding) => ({ binding, resource: { buffer } })) }))
    p.dispatchWorkgroups(Math.min(65535, groups), Math.ceil(groups / 65535))
    p.end()
    device.queue.submit([enc.finish()])
    const got = await fetch(words, out)
    halves.forEach((k, j) => at.set(k, new Float16Array(got.buffer, j * sheet * 2, n)))
    reals.forEach((k, j) => at.set(k, new Float32Array(got.buffer, halves.length * sheet * 2 + j * sheet * 4, n)))
    return { gain, at }
  }
  try {
    let cleaned = 0, clean = nothing
    if (light && filled) {
      const { which, scales } = await filled
      for (const { part } of which) cleaned |= 1 << part
      if (which.length) {
        clean = buffer(n * 12 * which.length, U.STORAGE | U.COPY_DST)
        for (const [i, { part, box }] of which.entries()) await denoiseInto(gpu, film, width, height, samples, guides, partAt(n, part), clean, pool, i * n * 12, scales, box)
      }
    }
    await run("settle", cleaned, clean)
    const all = await fetch(cells * 5), out = [0, 0, 0, 0, 0]
    for (let i = 0; i < all.length; i++) out[i % 5] += all[i]
    return { sums: out, sheets: await folded() }
  } finally {
    for (const b of own) b.destroy()
    pool.destroy()
  }
}
