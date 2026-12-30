// Lo que se lleva a la tarjeta para pintar: la lámina del cielo, que se hace una vez (gpu/wgsl/sky.wgsl), y los números de la luz y del aire. Lo que se puede pedir está en
// sky.ts y paint.ts, que leen también las operaciones y no saben nada de la tarjeta.

import { KultureError } from "../core/errors.ts"
import type { Gpu } from "../gpu/device.ts"
import { compile, shaderText } from "../gpu/shaders.ts"
import { type Vec3, v3 } from "../math/vec.ts"
import type { PaintSpec } from "./paint.ts"
import { type CloudSpec, type SkySpec, blobsOf, dice, linear, toward } from "./sky.ts"

const TONES = ["#ffffff", "#c9dcf3", "#8cabd9", "#587fbf"], CLOUD_WORDS = 36, SKY_WORDS = 32
export type SkySheet = { buffer: any; width: number; height: number; low: number }
const kept = new WeakMap<object, { key: string; sheet: SkySheet }[]>()
/** Lo más bajo de la lámina: lo que se ve por debajo del horizonte es su último color. */
const LOW = -6
/** Una hilera no es una nube muy ancha: son muchas, unas detrás de otras. */
function spread(c: CloudSpec): CloudSpec[] {
  if (c.kind === "flock") {
    const r = dice(Math.round(c.seed ?? 1) + 991), wide = c.size ?? 60, [az, el] = c.at ?? [0, 45], n = Math.round(6 + wide / 5)
    return Array.from({ length: n }, (_, i): CloudSpec => { const a = 2 * Math.PI * r(), d = Math.sqrt(r()) * wide * 0.5, e = Math.min(86, Math.max(2, el + Math.sin(a) * d * 0.75)), near = r() ** 2; return { ...c, kind: near > 0.3 ? "puff" : "scrap", at: [az + (Math.cos(a) * d) / Math.max(0.25, Math.cos((e * Math.PI) / 180)), e], size: 2.5 + 9 * near, tall: 0.4 + 0.5 * r(), seed: (c.seed ?? 1) * 53 + i, tilt: 40 * (r() - 0.5), fray: c.fray ?? 1.1 + 1.1 * r() } })
  }
  if (c.kind !== "bank") return [c]
  const r = dice(Math.round(c.seed ?? 1) + 77), wide = c.size ?? 120, [az, el] = c.at ?? [0, 0], n = Math.max(3, Math.round(wide / 11)), all = Array.from({ length: n }, (_, i) => ({ u: (i + r()) / n - 0.5, big: r() }))
  return all.sort((a, b) => a.big - b.big).map(({ u, big }, i): CloudSpec => ({ ...c, kind: big > 0.8 ? "tower" : "heap", at: [az + u * wide, el - 0.5 + r()], size: (big > 0.8 ? 7 : 12) + 11 * big, tall: (c.tall ?? 1) * (big > 0.8 ? 0.9 : 0.4 + 0.4 * r()), seed: (c.seed ?? 1) * 31 + i, fade: Math.min(0.9, (c.fade ?? 0.3) * (1.15 - 0.5 * big)) }))
}
/** La lámina de un cielo. `light`: hacia la luz de la escena. Se guardan las dos últimas. */
export async function skySheet(gpu: Gpu, spec: SkySpec, light: Vec3): Promise<SkySheet> {
  const key = JSON.stringify([spec, spec.sun ? 0 : light]), mine = kept.get(gpu.device) ?? [], had = mine.find((x) => x.key === key)
  if (had) return had.sheet
  const { device, usage: U } = gpu, width = Math.round((8192 * (spec.fine ?? 1)) / 8) * 8, height = Math.round((width * (90 - LOW)) / 360), sun = spec.sun ? toward(spec.sun) : v3.norm(light), clouds = (spec.clouds ?? []).flatMap(spread), owned: any[] = []
  if (width * height * 4 > gpu.maxBuffer) throw new KultureError("unsupported", "La lámina del cielo no cabe en esta tarjeta gráfica.", { path: "drawn.paint.sky.fine", hint: "Baja `fine`." })
  const balls: number[] = [], rows = new Float32Array(Math.max(1, clouds.length) * CLOUD_WORDS), whole = new Uint32Array(rows.buffer)
  clouds.forEach((c, i) => {
    const list = blobsOf(c), at = i * CLOUD_WORDS, fwd = toward(c.at ?? [0, 5]), turn = ((c.tilt ?? 0) * Math.PI) / 180, flat = v3.norm(v3.cross(fwd, [0, 0, 1])), high = v3.cross(flat, fwd), right = v3.add(v3.scale(flat, Math.cos(turn)), v3.scale(high, Math.sin(turn))), up = v3.add(v3.scale(high, Math.cos(turn)), v3.scale(flat, -Math.sin(turn))), reach = Math.max(...list.map((b) => Math.hypot(b[0], b[1], b[2]) + b[3])) + 0.2
    // La luz, en los ejes de la nube: a la derecha, hacia arriba y hacia el fondo. Con el sol detrás, quien pinta hace trampa: algo le da siempre por delante
    const own = c.light ? v3.norm([c.light[0], c.light[2], c.light[1]]) : v3.norm([v3.dot(sun, right), Math.max(0.35, v3.dot(sun, up)), Math.min(-0.3, v3.dot(sun, fwd))]), tones = (c.tones ?? TONES).map(linear)
    rows.set(right, at); whole[at + 3] = balls.length / 4
    rows.set(up, at + 4); whole[at + 7] = list.length
    rows.set([...fwd, Math.tan((Math.min(170, c.size ?? 30) * Math.PI) / 360)], at + 8)
    rows.set([...own, c.detail ?? 1], at + 12)
    rows.set([...tones[0], c.soft ?? 0.35], at + 16); rows.set([...tones[1], ((c.seed ?? 1) * 7.31) % 97], at + 20); rows.set([...tones[2], c.fade ?? 0], at + 24); rows.set([...tones[3], reach], at + 28)
    rows.set([...linear(c.blush ?? "#f3e6fa"), c.fray ?? { scrap: 1.7, puff: 0.95 }[c.kind as string] ?? 0.5], at + 32)
    for (const b of list) balls.push(...b)
  })
  const buffer = (src: ArrayBufferView, usage: number): any => { const b = device.createBuffer({ size: Math.max(16, src.byteLength), usage, mappedAtCreation: true }); new Uint8Array(b.getMappedRange()).set(new Uint8Array(src.buffer, src.byteOffset, src.byteLength)); b.unmap(); owned.push(b); return b }
  const group = device.createBindGroupLayout({ entries: ["uniform", "read-only-storage", "read-only-storage", "storage"].map((type, binding) => ({ binding, visibility: 4, buffer: { type } })) }), wash = await compile(gpu, "cielo", shaderText(["sky"]), "wash", device.createPipelineLayout({ bindGroupLayouts: [group] }))
  const sheet = device.createBuffer({ size: width * height * 4, usage: U.STORAGE | U.COPY_SRC }), a = buffer(rows, U.STORAGE), b = buffer(Float32Array.from(balls.length ? balls : [0, 0, 0, 0]), U.STORAGE), step = clouds.length ? 128 : 1024
  try {
    for (let row = 0; row < height; row += step) {
      const f = new Float32Array(SKY_WORDS), u = new Uint32Array(f.buffer), sunny = linear(spec.sunColor ?? "#fff6e2")
      f.set([...sun, ((spec.sunSize ?? 1.1) * Math.PI) / 360, ...linear(spec.zenith ?? "#07297d"), spec.curve ?? 0.8, ...linear(spec.middle ?? "#1a5fce"), (LOW * Math.PI) / 180, ...linear(spec.horizon ?? "#86c6f2"), spec.wisps ?? 0.7, ...linear(spec.wispColor ?? "#f2f8ff"), ((spec.wispTurn ?? 20) * Math.PI) / 180, ...sunny, spec.halo ?? 0.5])
      u.set([width, height, row, clouds.length], 24)
      f.set([spec.drift ?? 0, (spec.seed ?? 1) % 997, spec.specks ?? 0, spec.mist ?? 0.35], 28)
      const set = device.createBindGroup({ layout: group, entries: [buffer(f, U.UNIFORM), a, b, sheet].map((x, binding) => ({ binding, resource: { buffer: x } })) }), enc = device.createCommandEncoder(), p = enc.beginComputePass()
      p.setPipeline(wash); p.setBindGroup(0, set); p.dispatchWorkgroups(Math.ceil(width / 8), Math.ceil(Math.min(step, height - row) / 8)); p.end()
      device.queue.submit([enc.finish()])
      await device.queue.onSubmittedWorkDone()
    }
  } finally { for (const x of owned) x.destroy() }
  const made: SkySheet = { buffer: sheet, width, height, low: (LOW * Math.PI) / 180 }
  mine.push({ key, sheet: made })
  while (mine.length > 2) mine.shift()!.sheet.buffer.destroy()
  kept.set(gpu.device, mine)
  return made
}

export const PAINT_WORDS = 64
export type Easel = { sky: SkySheet; words: Float32Array }
/** Lo que hace falta para pintar: la lámina del cielo y los números. `sun`: hacia la luz. */
export async function easelFor(gpu: Gpu, p: PaintSpec, sun: Vec3, time: number): Promise<Easel> {
  const sky = await skySheet(gpu, p.sky ?? {}, sun), f = new Float32Array(PAINT_WORDS), u = new Uint32Array(f.buffer)
  f.set([
    ...linear(p.shade ?? "#7f95d6"), p.soft ?? 0.12, ...linear(p.over ?? "#c4d8ff"), p.haze ?? 0, ...linear(p.under ?? "#a99f95"), p.hazeMost ?? 0.75,
    ...linear(p.warm ?? "#ffc9a0"), p.hollow ?? 0.6, ...linear(p.sunColor ?? "#fff4dc"), p.hollowFar ?? 0.8, 0, 0, sky.low, time,
    ((p.fisheye ?? 0) * Math.PI) / 180, p.mottle ?? 0.12, p.glint ?? 0.6, p.hazeFrom ?? 0, ...linear(p.hazeColor ?? p.sky?.horizon ?? "#86c6f2"), 0,
    ...(p.rings ?? []).flat(),
  ])
  u.set([sky.width, sky.height], 20)
  return { sky, words: f }
}
