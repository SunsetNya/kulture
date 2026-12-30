// El filtro de ruido neuronal: la red de Intel Open Image Denoise (la que usa Blender) ejecutada en la tarjeta con
// WebGPU. Recibe la película tal como la deja el trazador, sin sacarla de la tarjeta, y devuelve la luz ya limpia.
// Las capas de la red: net.ts. Sus pesos: src/gpu/weights.

import { readFileSync } from "node:fs"
import { KultureError } from "../core/errors.ts"
import type { Gpu } from "./device.ts"
import { MERGED, REACH, layerShader } from "./net.ts"
import { compile } from "./tracer.ts"

/** Una capa: nombre de sus pesos, de dónde lee (y qué se pega detrás), cuánto se reduce la salida y qué hace. */
type Layer = { name: string; a: string; b?: string; out: string; level: number; up?: boolean; pool?: boolean }
const NET: Layer[] = [
  { name: "enc_conv0", a: "in", out: "e0", level: 0 },
  { name: "enc_conv1", a: "e0", out: "p1", level: 0, pool: true },
  { name: "enc_conv2", a: "p1", out: "p2", level: 1, pool: true },
  { name: "enc_conv3", a: "p2", out: "p3", level: 2, pool: true },
  { name: "enc_conv4", a: "p3", out: "p4", level: 3, pool: true },
  { name: "enc_conv5a", a: "p4", out: "e5a", level: 4 },
  { name: "enc_conv5b", a: "e5a", out: "e5b", level: 4 },
  { name: "dec_conv4a", a: "e5b", b: "p3", out: "d4a", level: 3, up: true },
  { name: "dec_conv4b", a: "d4a", out: "d4b", level: 3 },
  { name: "dec_conv3a", a: "d4b", b: "p2", out: "d3a", level: 2, up: true },
  { name: "dec_conv3b", a: "d3a", out: "d3b", level: 2 },
  { name: "dec_conv2a", a: "d3b", b: "p1", out: "d2a", level: 1, up: true },
  { name: "dec_conv2b", a: "d2a", out: "d2b", level: 1 },
  { name: "dec_conv1a", a: "d2b", b: "in", out: "d1a", level: 0, up: true },
  { name: "dec_conv1b", a: "d1a", out: "d1b", level: 0 },
  { name: "dec_conv0", a: "d1b", out: "d0", level: 0 },
]
/** Lado máximo de una tesela y margen que comparten las vecinas (lo que «ve» la red alrededor de cada píxel). */
const MAX_TILE = 1920, OVERLAP = 96

type Tensor = { dims: number[]; at: number }
/** Lee un archivo de pesos .tza (versión 2, reales de 16 bits). */
export function readWeights(file: Uint8Array): { data: DataView; tensors: Map<string, Tensor> } {
  const v = new DataView(file.buffer, file.byteOffset, file.byteLength)
  if (v.getUint16(0, true) !== 0x41d7 || v.getUint8(2) !== 2) throw new KultureError("internal", "El archivo de pesos del filtro de ruido está dañado.")
  let p = Number(v.getBigUint64(4, true))
  const count = v.getUint32(p, true)
  p += 4
  const tensors = new Map<string, Tensor>()
  for (let i = 0; i < count; i++) {
    const len = v.getUint16(p, true)
    const name = new TextDecoder().decode(file.subarray(p + 2, p + 2 + len))
    p += 2 + len
    const nd = v.getUint8(p++)
    const dims = Array.from({ length: nd }, (_, k) => v.getUint32(p + k * 4, true))
    p += nd * 5
    if (String.fromCharCode(v.getUint8(p++)) !== "h") throw new KultureError("internal", "El archivo de pesos del filtro de ruido no es de 16 bits.")
    tensors.set(name, { dims, at: Number(v.getBigUint64(p, true)) })
    p += 8
  }
  return { data: v, tensors }
}

type Loaded = { f16: boolean; weights: any; bias: any; layers: Map<string, { weights: number; bias: number; a4: number; b4: number; o4: number }>; sampleLayout: any; ioLayout: any; pipes: Record<string, any> }
const loaded = new WeakMap<object, Map<string, Promise<Loaded>>>()

function load(gpu: Gpu, model: string): Promise<Loaded> {
  let per = loaded.get(gpu.device)
  if (!per) loaded.set(gpu.device, (per = new Map()))
  let p = per.get(model)
  if (!p) per.set(model, (p = prepare(gpu, model)))
  return p
}

async function prepare(gpu: Gpu, model: string): Promise<Loaded> {
  const { data, tensors } = readWeights(readFileSync(new URL(`./weights/${model}.tza`, import.meta.url)))
  const f16 = gpu.features.has("shader-f16")
  const d = gpu.device, U = gpu.usage
  // Los pesos (salida, entrada, y, x) se reordenan en matrices de 4×4: por salida, por entrada y por posición, como los lee net.ts
  const layers: Loaded["layers"] = new Map()
  let nw = 0, nb = 0
  const channels = new Map<string, number>([["in", 9]])
  for (const l of NET) {
    const [o, i] = tensors.get(`${l.name}.weight`)!.dims
    const a = channels.get(l.a)!, b = l.b ? channels.get(l.b)! : 0
    if (a + b !== i) throw new KultureError("internal", `La capa ${l.name} del filtro de ruido no encaja.`)
    channels.set(l.out, o)
    const a4 = Math.ceil(a / 4), b4 = Math.ceil(b / 4), o4 = Math.ceil(o / 4)
    layers.set(l.name, { weights: nw, bias: nb, a4, b4, o4 })
    nw += o4 * ((l.up ? 16 : 9) * a4 + 9 * b4)
    nb += o4
  }
  const W = f16 ? new Float16Array(nw * 16) : new Float32Array(nw * 16), B = f16 ? new Float16Array(nb * 4) : new Float32Array(nb * 4)
  const num = (at: number) => data.getFloat16(at, true)
  for (const l of NET) {
    const L = layers.get(l.name)!, w = tensors.get(`${l.name}.weight`)!, bias = tensors.get(`${l.name}.bias`)!
    const [O, I] = w.dims, per = l.up ? 16 : 9, row = per * L.a4 + 9 * L.b4
    /** El peso de una salida y una entrada en unos cuantos sitios del 3×3, sumados. */
    const sum = (o: number, i: number, spots: readonly number[]) => spots.reduce((s, k) => s + num(w.at + ((o * I + i) * 9 + k) * 2), 0)
    for (let o = 0; o < O; o++) {
      B[L.bias * 4 + o] = num(bias.at + o * 2)
      for (let i = 0; i < I; i++) {
        const group = i >> 2, first = group < L.a4, from = L.weights + (o >> 2) * row + (first ? group * per : L.a4 * per + (group - L.a4) * 9)
        const put = (k: number, v: number) => (W[(from + k) * 16 + (i & 3) * 4 + (o & 3)] = v)
        if (first && l.up) MERGED.forEach((spots, out) => spots.forEach((ks, f) => put(out * 4 + f, sum(o, i, ks))))
        else for (let k = 0; k < 9; k++) put(k, sum(o, i, [k]))
      }
    }
  }
  const up = (src: Float16Array | Float32Array) => {
    const b = d.createBuffer({ size: Math.ceil(src.byteLength / 16) * 16, usage: U.STORAGE, mappedAtCreation: true })
    new Uint8Array(b.getMappedRange()).set(new Uint8Array(src.buffer))
    b.unmap()
    return b
  }
  const entry = (binding: number, type: string) => ({ binding, visibility: 4, buffer: { type } })
  const sampleLayout = d.createBindGroupLayout({ entries: [entry(0, "uniform"), entry(1, "read-only-storage"), entry(2, "read-only-storage"), entry(3, "read-only-storage"), entry(4, "read-only-storage"), entry(5, "storage")] })
  const ioLayout = d.createBindGroupLayout({ entries: [entry(0, "uniform"), entry(1, "read-only-storage"), entry(2, "storage"), entry(3, "storage")] })
  const head = f16 ? "enable f16;\nalias V = vec4<f16>;\nalias M = mat4x4<f16>;\n" : "alias V = vec4f;\nalias M = mat4x4f;\n"
  const lay = (l: any) => d.createPipelineLayout({ bindGroupLayouts: [l] })
  const io = `${head}// ==== denoise-io.wgsl\n${readFileSync(new URL("./wgsl/denoise-io.wgsl", import.meta.url), "utf8")}`, net = `${head}// ==== net.ts\n${layerShader()}`
  const [layer, bins, input, save] = await Promise.all([compile(gpu, "filtro", net, "layer", lay(sampleLayout)), compile(gpu, "filtro-es", io, "bins", lay(ioLayout)), compile(gpu, "filtro-es", io, "load", lay(ioLayout)), compile(gpu, "filtro-es", io, "save", lay(ioLayout))])
  return { f16, weights: up(W), bias: up(B), layers, sampleLayout, ioLayout, pipes: { layer, bins, load: input, save } }
}

/** Compila la red por adelantado. */
export const warmUpDenoiser = (gpu: Gpu): Promise<unknown> => load(gpu, "rt_hdr_alb_nrm")

/** Qué se limpia. Con { from, stride }, tres números cualesquiera de cada píxel: el primero está en `from`, y los del siguiente, `stride` más allá. */
export type What = "light" | "shade" | "back" | { from: number; stride: number; name: string }
/**
 * Limpia la película de la tarjeta. Devuelve la radiancia media filtrada, 3 números por píxel y multiplicada por la
 * cobertura (lo mismo que `denoise` de src/render/post.ts). Con `what: "shade"`, la fracción de luz que le llega al
 * suelo invisible o a cualquier cosa que recoja sombras (3 por píxel); con "back", el fondo desenfocado (3 por píxel, por la parte que lo ve).
 * `scales`: con cuánta luz entra en la red cada cosa; la que ya esté se respeta, y la que no, se mide y se apunta.
 * `clean`: el color y la normal de guía llegan sin ruido (muchas muestras y sin desenfoque); conserva más detalle.
 */
export const denoiseGpu = async (gpu: Gpu, film: any, width: number, height: number, samples: number, clean: boolean, what: What = "light", scales?: Map<string, number>): Promise<Float32Array> => (await filter(gpu, film, width, height, samples, clean, what, undefined, undefined, scales))!

/** Búferes que se quedan de un fotograma al siguiente: pedirlos y soltarlos en cada uno cuesta más que filtrar. */
export class Pool {
  /** Lado de las teselas del filtro: más pequeñas gastan menos memoria y tardan algo más. Múltiplo de 16. */
  readonly tile: number
  constructor(tile = MAX_TILE) {
    this.tile = tile
  }
  private readonly free = new Map<string, any[]>()
  private readonly all: any[] = []
  take(gpu: Gpu, size: number, usage: number): any {
    const had = this.free.get(`${size}/${usage}`)?.pop()
    if (had) return had
    const b = gpu.device.createBuffer({ size, usage })
    this.all.push(b)
    return b
  }
  give(b: any): void {
    const key = `${b.size}/${b.usage}`, list = this.free.get(key)
    if (list) list.push(b)
    else this.free.set(key, [b])
  }
  destroy(): void {
    for (const b of this.all) b.destroy()
  }
}
/** Lo mismo, sin sacar el resultado de la tarjeta: lo deja en `into`, a partir del byte `at`. */
export const denoiseInto = async (gpu: Gpu, film: any, width: number, height: number, samples: number, clean: boolean, what: What, into: any, pool: Pool, at = 0, scales?: Map<string, number>, box?: Box): Promise<void> => void (await filter(gpu, film, width, height, samples, clean, what, into, pool, scales, at, box))
/** Un rectángulo de la imagen: izquierda, arriba, derecha y abajo. */
export type Box = readonly [number, number, number, number]
/** Con cuánta luz entra en la red cada una de unas cuantas cosas, medidas de una vez y apuntadas en `scales`: así luego se limpian todas seguidas, sin esperar a ninguna. */
export async function gauge(gpu: Gpu, film: any, width: number, height: number, samples: number, clean: boolean, all: readonly Exclude<What, string>[], scales: Map<string, number>): Promise<void> {
  const net = await load(gpu, clean ? "rt_hdr_calb_cnrm" : "rt_hdr_alb_nrm"), d = gpu.device, U = gpu.usage, bw = Math.ceil(width / 16), bh = Math.ceil(height / 16), cells = bw * bh, left = all.filter((w) => !scales.has(w.name)), bytes = Math.ceil((cells * 4) / 256) * 256
  if (!left.length) return
  const back = d.createBuffer({ size: bytes * left.length, usage: U.COPY_DST | U.MAP_READ }), own: any[] = [back], make = (size: number, usage: number): any => { const b = d.createBuffer({ size, usage }); own.push(b); return b }, spare = make(16, U.STORAGE), enc = d.createCommandEncoder()
  left.forEach((w, i) => {
    const b = new ArrayBuffer(64), c = make(64, U.UNIFORM | U.COPY_DST), out = make(bytes, U.STORAGE | U.COPY_SRC)
    new Uint32Array(b).set([width, height, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 3, w.from, w.stride])
    new Float32Array(b).set([samples, 1], 10)
    d.queue.writeBuffer(c, 0, b)
    const p = enc.beginComputePass()
    p.setPipeline(net.pipes.bins)
    p.setBindGroup(0, d.createBindGroup({ layout: net.ioLayout, entries: [c, film, spare, out].map((buffer, binding) => ({ binding, resource: { buffer } })) }))
    p.dispatchWorkgroups(Math.ceil(bw / 8), Math.ceil(bh / 8))
    p.end()
    enc.copyBufferToBuffer(out, 0, back, bytes * i, cells * 4)
  })
  d.queue.submit([enc.finish()])
  await back.mapAsync(gpu.mapRead)
  const got = new Float32Array(back.getMappedRange().slice(0))
  left.forEach((w, i) => scales.set(w.name, scaleOf(got.subarray((bytes / 4) * i, (bytes / 4) * i + cells))))
  for (const b of own) b.destroy()
}
/** La red espera una luminancia media (geométrica) de 0.18. */
function scaleOf(bins: Float32Array): number {
  let sum = 0, n = 0
  for (const l of bins) if (l > 1e-8) (sum += Math.log2(l)), n++
  return n ? 0.18 / 2 ** (sum / n) : 1
}

async function filter(gpu: Gpu, film: any, width: number, height: number, samples: number, clean: boolean, what: What, into?: any, pool?: Pool, scales?: Map<string, number>, at = 0, box: Box = [0, 0, width, height]): Promise<Float32Array | null> {
  const net = await load(gpu, clean ? "rt_hdr_calb_cnrm" : "rt_hdr_alb_nrm")
  const d = gpu.device, U = gpu.usage, q = d.queue
  const owned: any[] = []
  const buf = (size: number, usage: number) => {
    const bytes = Math.max(16, Math.ceil(size / 16) * 16), b = pool ? pool.take(gpu, bytes, usage) : d.createBuffer({ size: bytes, usage })
    owned.push(b)
    return b
  }
  const uniform = (bytes: ArrayBuffer) => {
    const b = buf(bytes.byteLength, U.UNIFORM | U.COPY_DST)
    q.writeBuffer(b, 0, bytes)
    return b
  }
  const run = (pipe: any, layout: any, buffers: any[], x: number, y: number, z = 1) => {
    const enc = d.createCommandEncoder()
    const p = enc.beginComputePass()
    p.setPipeline(pipe)
    p.setBindGroup(0, d.createBindGroup({ layout, entries: buffers.map((buffer, binding) => ({ binding, resource: { buffer } })) }))
    p.dispatchWorkgroups(x, y, z)
    p.end()
    q.submit([enc.finish()])
  }
  const fetch = async (src: any, count: number): Promise<Float32Array> => {
    const b = buf(count * 4, U.COPY_DST | U.MAP_READ)
    const enc = d.createCommandEncoder()
    enc.copyBufferToBuffer(src, 0, b, 0, count * 4)
    q.submit([enc.finish()])
    await b.mapAsync(gpu.mapRead)
    const got = new Float32Array(b.getMappedRange(0, count * 4).slice(0))
    b.unmap()
    return got
  }
  const io = (v: { x0?: number; y0?: number; w?: number; h?: number; ox?: number; oy?: number; ow?: number; oh?: number; scale?: number }) => {
    const b = new ArrayBuffer(64)
    new Uint32Array(b).set([width, height, v.x0 ?? 0, v.y0 ?? 0, v.w ?? 0, v.h ?? 0, v.ox ?? 0, v.oy ?? 0, v.ow ?? 0, v.oh ?? 0, 0, 0, what === "shade" ? 1 : what === "back" ? 2 : typeof what === "object" ? 3 : 0, ...(typeof what === "object" ? [what.from, what.stride] : [])])
    new Float32Array(b).set([samples, v.scale ?? 1], 10)
    return uniform(b)
  }
  try {
    const img = buf(width * height * 12, U.STORAGE | U.COPY_SRC | U.COPY_DST)
    const spare = buf(16, U.STORAGE)
    // Exposición de entrada
    const key = typeof what === "string" ? what : what.name
    let scale = scales?.get(key) ?? 0.18
    if (what !== "shade" && !scales?.has(key)) {
      const bw = Math.ceil(width / 16), bh = Math.ceil(height / 16)
      run(net.pipes.bins, net.ioLayout, [io({}), film, spare, img], Math.ceil(bw / 8), Math.ceil(bh / 8))
      const bins = await fetch(img, bw * bh)
      scale = scaleOf(bins)
      if (scale !== 1) scales?.set(key, scale)
    }
    // Teselas con margen: la imagen entera si cabe
    const tile = pool?.tile ?? MAX_TILE
    const cut = (size: number, lo: number, hi: number): { from: number; len: number; keep0: number; keep1: number }[] => {
      // Solo un trozo: con lo que mira alrededor, y en la cuadrícula de la red, que es donde da lo mismo que con la imagen entera
      const a = Math.max(0, Math.floor((lo - OVERLAP) / 16) * 16), b = Math.min(size, Math.ceil((hi + OVERLAP) / 16) * 16)
      if ((lo > 0 || hi < size) && b - a <= tile) return [{ from: a, len: b - a, keep0: lo, keep1: hi }]
      const out = [], end = size <= tile ? 0 : Math.ceil((size - tile) / 16) * 16
      // Todas del mismo tamaño, también la última: así los búferes de una valen para las demás
      for (let kept = 0; kept < size;) {
        const from = Math.min(end, Math.max(0, kept - OVERLAP)), last = from === end, keep1 = last ? size : from + tile - OVERLAP
        out.push({ from, len: Math.min(size - from, tile), keep0: kept, keep1 })
        kept = keep1
      }
      return out
    }
    const xs = cut(width, box[0], box[2]), ys = cut(height, box[1], box[3])
    // Lo de fuera se queda a cero: el búfer puede venir de otra cosa
    if (box[0] > 0 || box[1] > 0 || box[2] < width || box[3] < height) { const enc = d.createCommandEncoder(); enc.clearBuffer(img); q.submit([enc.finish()]) }
    const pad = (v: number) => Math.ceil(v / 16) * 16
    const tw = Math.max(...xs.map((t) => pad(t.len))), th = Math.max(...ys.map((t) => pad(t.len)))
    const bytes = net.f16 ? 8 : 16
    // Cada tensor se suelta en cuanto nadie más lo va a leer: el pico baja a la mitad
    const lastUse = new Map<string, number>()
    NET.forEach((l, i) => {
      lastUse.set(l.a, i)
      if (l.b) lastUse.set(l.b, i)
    })
    // Los búferes que ya nadie lee, también los de la tesela anterior
    const free: any[] = []
    for (const ty of ys)
      for (const tx of xs) {
        const w = pad(tx.len), h = pad(ty.len)
        const T = new Map<string, any>()
        const make = (name: string, size: number) => {
          // Reutiliza un búfer libre del mismo tamaño antes de pedir otro
          const i = free.findIndex((b) => b.size === size)
          const b = i >= 0 ? free.splice(i, 1)[0] : buf(size, U.STORAGE)
          T.set(name, b)
          return b
        }
        const input = make("in", w * h * 3 * bytes)
        const place = io({ x0: tx.from, y0: ty.from, w, h, ox: tx.keep0 - tx.from, oy: ty.keep0 - ty.from, ow: tx.keep1 - tx.keep0, oh: ty.keep1 - ty.keep0, scale })
        run(net.pipes.load, net.ioLayout, [place, film, input, spare], Math.ceil(w / 8), Math.ceil(h / 8))
        for (let i = 0; i < NET.length; i++) {
          const l = NET[i], L = net.layers.get(l.name)!
          const lw = w >> l.level, lh = h >> l.level, s = l.pool ? 1 : 0
          const a = T.get(l.a), b = l.b ? T.get(l.b) : spare
          const out = make(l.out, (lw >> s) * (lh >> s) * L.o4 * bytes)
          const c = uniform(new Uint32Array([lw, lh, L.a4, L.b4, L.o4, (l.up ? 1 : 0) | (l.pool ? 2 : 0), L.weights, L.bias]).buffer)
          run(net.pipes.layer, net.sampleLayout, [c, a, b, net.weights, net.bias, out], Math.ceil(lw / REACH), Math.ceil(lh / REACH), L.o4)
          for (const t of [l.a, l.b]) if (t && lastUse.get(t) === i) {
            free.push(T.get(t))
            T.delete(t)
          }
        }
        run(net.pipes.save, net.ioLayout, [place, film, T.get("d0"), img], Math.ceil((tx.keep1 - tx.keep0) / 8), Math.ceil((ty.keep1 - ty.keep0) / 8))
        free.push(...T.values())
        if (!pool) await q.onSubmittedWorkDone()
      }
    if (into) {
      const enc = d.createCommandEncoder()
      enc.copyBufferToBuffer(img, 0, into, at, width * height * 12)
      q.submit([enc.finish()])
      return null
    }
    const out = await fetch(img, width * height * 3)
    if (gpu.error) {
      const e = gpu.error
      gpu.error = null
      throw new KultureError("internal", `Error de la tarjeta gráfica al filtrar: ${e.split("\n")[0]}`)
    }
    if (gpu.lost) throw new KultureError("internal", `La tarjeta gráfica dejó de responder: ${gpu.lost}`)
    return out
  } finally {
    for (const b of owned) pool ? pool.give(b) : b.destroy()
  }
}
