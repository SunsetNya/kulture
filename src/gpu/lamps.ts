// Lo que pone cada grupo de luces (groups.wgsl), limpio y sin sacar de la tarjeta más que el resultado. Cada uno pasa por la red por su lado, y lo que falte para que
// juntos den la imagen ya limpia se reparte entre ellos según lo que pone cada uno.

import { still } from "../side/pool.ts"
import { Pool, denoiseInto, gauge } from "./denoise.ts"
import type { Gpu } from "./device.ts"
import { compile, shaderText } from "./shaders.ts"

const FILM_STRIDE = 25
const layouts = new WeakMap<object, any>()
const layoutOf = (device: any): any => {
  let l = layouts.get(device)
  if (!l) layouts.set(device, (l = device.createBindGroupLayout({ entries: ["uniform", "read-only-storage", "read-only-storage", "read-only-storage", "storage"].map((type, binding) => ({ binding, visibility: 4, buffer: { type } })) })))
  return l
}

/** `light`: la imagen ya limpia; sin ella, los grupos salen como están. Devuelve la luz media de cada uno, tres números por punto. */
export async function lampsOnCard(gpu: Gpu, film: any, width: number, height: number, samples: number, light: Float32Array | null, guides: boolean, count: number, scales = new Map<string, number>()): Promise<Float32Array[]> {
  const { device, usage: U, mapRead } = gpu, n = width * height, own: any[] = [], pool = new Pool(), layout = layoutOf(device), make = (size: number, usage: number): any => { const b = device.createBuffer({ size: Math.max(16, Math.ceil(size / 16) * 16), usage }); own.push(b); return b }
  try {
    const clean = make(light ? n * 12 * count : 16, U.STORAGE | U.COPY_DST), lit = make(light ? n * 12 : 16, U.STORAGE | U.COPY_DST), all = Array.from({ length: count }, (_, g) => ({ from: n * FILM_STRIDE + g * 3, stride: count * 3, name: `luz ${g}` }))
    if (light) {
      device.queue.writeBuffer(lit, 0, light)
      await gauge(gpu, film, width, height, samples, guides, all, scales)
      for (const [g, what] of all.entries()) await denoiseInto(gpu, film, width, height, samples, guides, what, clean, pool, g * n * 12, scales)
    }
    const out = make(n * 12 * count, U.STORAGE | U.COPY_SRC), back = make(n * 12 * count, U.COPY_DST | U.MAP_READ), c = make(16, U.UNIFORM | U.COPY_DST), pipe = await compile(gpu, "luces", shaderText(["share"]), "share", device.createPipelineLayout({ bindGroupLayouts: [layout] })), how = new Uint32Array([n, count, 0, light ? 1 : 0]), enc = device.createCommandEncoder(), p = enc.beginComputePass(), groups = Math.ceil(n / 64)
    new Float32Array(how.buffer)[2] = samples
    device.queue.writeBuffer(c, 0, how)
    p.setPipeline(pipe)
    p.setBindGroup(0, device.createBindGroup({ layout, entries: [c, film, clean, lit, out].map((buffer, binding) => ({ binding, resource: { buffer } })) }))
    p.dispatchWorkgroups(Math.min(65535, groups), Math.ceil(groups / 65535))
    p.end()
    enc.copyBufferToBuffer(out, 0, back, 0, n * 12 * count)
    device.queue.submit([enc.finish()])
    await back.mapAsync(mapRead)
    const got = back.getMappedRange()
    return all.map((_, g) => still(new Float32Array(got, g * n * 12, n * 3)))
  } finally {
    for (const b of own) b.destroy()
    pool.destroy()
  }
}
