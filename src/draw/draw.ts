// El dibujante visto desde Node: sube la escena, da las tres pasadas de draw.wgsl por franjas y trae la imagen. Las plumas (qué tono de sombra y qué línea
// lleva cada material) se escriben aquí.

import type { State } from "../core/doc.ts"
import { DEFAULT_MATERIAL, evaluatedMesh, textureTriangles } from "../core/doc.ts"
import { KultureError } from "../core/errors.ts"
import type { Gpu } from "../gpu/device.ts"
import { encodeScene } from "../gpu/encode.ts"
import { compile, shaderText } from "../gpu/shaders.ts"
import { groundFor } from "../gpu/tracer.ts"
import type { PackedScene } from "../render/types.ts"
import { holdGround } from "./hold.ts"
import { type Easel, PAINT_WORDS } from "./easel.ts"
import { type Pen, type Sheet, penOf } from "./pens.ts"

const FILES = ["oct", "lens", "scene", "sampler", "photo", "texture", "motion", "soup", "face", "bvh", "strike", "draw"]
/** Lo mismo, con los rayos por la tarjeta (hold.ts). */
const CAST = FILES.map((f) => (f === "soup" ? "mesh" : f === "bvh" ? "rays" : f))
/** Posiciones dentro de una pluma. Los colores, en lineal; los tonos son lo que se multiplica el color del material. */
export const PEN = { SHADE: 0, EDGE: 3, DEEP: 4, DEEP_EDGE: 7, SHINE: 8, SHINE_EDGE: 11, RIM: 12, RIM_WIDTH: 15, LINE: 16, LINE_WIDTH: 19, KIND: 20, SEAM: 21, TOUCH: 22, SOFT: 23, THROUGH: 24, THROUGH_FORCE: 27, MIRROR: 28, WAVE: 29, HIGH: 30, CLEAR: 31, DEEP_WATER: 32, FOAM: 35, GLASS: 36, FLUFF: 37, SHEEN: 38, GLOW: 39 } as const
export const PEN_STRIDE = 40
const FLAT = 1, UNSHADED = 2, OWN_SHADE = 4, WATER = 8

/** Las plumas de una escena: dos palabras por objeto (dónde están las suyas y dónde las regiones de sus triángulos) y, detrás, unas y otras. */
export function writePens(state: State, scene: PackedScene, pen?: (material: string | undefined) => Pen, painted = !!state.scene.drawn?.paint): Uint32Array {
  pen ??= (m) => penOf(state.materials.get(m ?? "") ?? DEFAULT_MATERIAL, painted)
  const objs = scene.objects, words: number[] = new Array(objs.length * 2).fill(0), f = new Float32Array(1), bits = new Uint32Array(f.buffer)
  const real = (x: number): number => ((f[0] = x), bits[0]), known = new Map<object, number>()
  // Mil matas con los mismos materiales llevan las mismas plumas
  const same = new Map<string, number>()
  objs.forEach((p, i) => {
    const o = state.objects.get(p.id)!, slots = Math.max(1, p.slotMean.length / 36), worn = `${slots} ${o.materials.join("\n")}`, had = same.get(worn)
    words[i * 2] = had ?? words.length
    if (had === undefined) same.set(worn, words.length)
    for (let s = 0; had === undefined && s < slots; s++) {
      const q = pen(o.materials[s] ?? o.materials[0]), at = words.length
      words.push(...new Array(PEN_STRIDE).fill(0))
      const put = (k: number, v: readonly number[]): void => v.forEach((x, j) => (words[at + k + j] = real(x)))
      put(PEN.SHADE, q.shade); put(PEN.EDGE, [q.edge]); put(PEN.DEEP, q.deep ?? [1, 1, 1]); put(PEN.DEEP_EDGE, [q.deep ? q.deepEdge : -2])
      put(PEN.SHINE, q.shine ?? [1, 1, 1]); put(PEN.SHINE_EDGE, [q.shine ? q.shineEdge : 2]); put(PEN.RIM, q.rim); put(PEN.RIM_WIDTH, [q.rimWidth])
      put(PEN.LINE, q.line); put(PEN.LINE_WIDTH, [q.width]); put(PEN.SEAM, [q.seam]); put(PEN.TOUCH, [q.touch])
      put(PEN.SOFT, [q.soft, ...(q.through ?? [0, 0, 0]), q.through ? 0.9 : 0, q.mirror, q.water?.wave ?? 0, q.water?.high ?? 0, q.water?.clear ?? 0, ...(q.water?.deep ?? [0, 0, 0]), q.water?.foam ?? 0, q.glass, q.fluff, q.water?.sheen ?? 0, q.water?.glow ?? 0])
      words[at + PEN.KIND] = (q.flat ? FLAT : 0) | (q.open ? UNSHADED : 0) | (q.ownShade ? OWN_SHADE : 0) | (q.water ? WATER : 0)
    }
    // Las regiones, un byte por triángulo. La forma repetida las lleva una vez
    const tri = textureTriangles(o), mesh = evaluatedMesh(o)
    if (mesh.regions.length < 2 || tri.triFace.length !== p.triCount) return
    let at = known.get(tri)
    if (at === undefined) {
      const n = tri.triFace.length, pack = new Uint32Array(Math.ceil(n / 4))
      for (let t = 0; t < n; t++) pack[t >> 2] |= (mesh.FR[tri.triFace[t]] % 255) << ((t & 3) * 8)
      known.set(tri, (at = words.length))
      for (const w of pack) words.push(w >>> 0)
    }
    words[i * 2 + 1] = at
  })
  return Uint32Array.from(words)
}

const plainLayouts = new WeakMap<object, { group: any; pipeline: any }>(), castLayouts = new WeakMap<object, { group: any; pipeline: any }>()
const KINDS = ["uniform", "uniform", "read-only-storage", "read-only-storage", "read-only-storage", "read-only-storage", "storage", "read-only-storage", "read-only-storage", "uniform", "storage", "storage", "read-only-storage", "uniform"]
/** Con los rayos por la tarjeta: lo que añade su geometría, y su árbol. */
const CAST_KINDS: [number, string][] = [[15, "uniform"], ...[17, 18, 20, 21].map((n): [number, string] => [n, "read-only-storage"])], TREE = 16
function layoutOf(gpu: Gpu, cast: boolean): { group: any; pipeline: any } {
  const layouts = cast ? castLayouts : plainLayouts
  let l = layouts.get(gpu.device)
  if (!l) {
    const group = gpu.device.createBindGroupLayout({ entries: [...[...KINDS.entries(), ...(cast ? CAST_KINDS : [])].map(([binding, type]) => ({ binding, visibility: 4, buffer: { type } })), ...(cast ? [{ binding: TREE, visibility: 4, accelerationStructure: {} }] : [])] })
    layouts.set(gpu.device, (l = { group, pipeline: gpu.device.createPipelineLayout({ bindGroupLayouts: [group] }) }))
  }
  return l
}

/** Las dos listas del pintor, vacías: grupos (×1×1) y cuántos, de cada una. */
const NO_CREWS = new Uint32Array([0, 1, 1, 0, 0, 1, 1, 0])
/** Dibuja una escena ya empaquetada. Devuelve, por píxel, color en lineal ya multiplicado por lo que tapa, y cuánto tapa. Con `use`, la imagen no se trae: se le da a él, en la
 *  tarjeta, y detrás de ella de qué está hecho cada píxel y a qué distancia (`peel` en draw.wgsl: seis números). */
export async function drawScene(gpu: Gpu, scene: PackedScene, pens: Uint32Array, sheet: Sheet, use?: undefined, easel?: Easel | null): Promise<Float32Array>
export async function drawScene<T>(gpu: Gpu, scene: PackedScene, pens: Uint32Array, sheet: Sheet, use: (film: any) => Promise<T>, easel?: Easel | null): Promise<T>
/** Con `easel` se pinta (painted.wgsl) en vez de entintar en plano: lo demás, igual. */
export async function drawScene<T>(gpu: Gpu, scene: PackedScene, pens: Uint32Array, sheet: Sheet, use?: (film: any) => Promise<T>, easel?: Easel | null): Promise<Float32Array | T> {
  const { device, usage: U } = gpu, { width: W, height: H } = scene, fine = Math.max(1, Math.min(6, Math.round(sheet.fine))), cast = await holdGround(gpu, scene), kept = !cast && scene.stage ? groundFor(gpu, scene, scene.stage) : null, gw = W * fine
  const e = encodeScene(scene, cast?.ground ?? kept?.ground), l = layoutOf(gpu, !!cast), files = cast ? CAST : FILES, code = (cast ? "enable wgpu_ray_query;\n" : "") + shaderText(easel ? [...files, "painted"] : files), name = (easel ? "pintor" : "dibujante") + (cast ? "-rayos" : "")
  const with_ = e.cutout ? { CUTOUT: 1 } : undefined, [paint, mend, edge, calm, plant, reach, ink, settle] = await Promise.all([easel ? "picture" : "paint", "mend", "edge", "calm", "plant", "reach", "ink", "settle"].map((entry) => compile(gpu, name, code, entry, l.pipeline, with_)))
  // Pintando con cuatro puntos por lado, cada píxel se pinta por listas (`spread` en painted.wgsl)
  const lists = easel && fine === 4 ? await Promise.all(["spread", "glean"].map((entry) => compile(gpu, name, code, entry, l.pipeline, with_))) : null
  const peel = use && (await compile(gpu, name, code, "peel", l.pipeline, with_))
  // Hasta dónde puede llegar una línea, en puntos: eso hay que dibujar de más por arriba y por abajo de cada franja, y desde ahí empieza el reparto
  let widest = 1
  for (let i = 0, f = new Float32Array(pens.buffer, pens.byteOffset, pens.length); i < scene.objects.length; i++) for (let s = 0, at = pens[i * 2]; s < Math.max(1, scene.objects[i].slotMean.length / 36); s++) widest = Math.max(widest, f[at + s * PEN_STRIDE + PEN.LINE_WIDTH])
  const thick = sheet.line * fine * widest * (sheet.near > 0 ? 1.8 : 1), far = Math.min(480, Math.ceil(thick * 1.35 * 1.3) + 2), over = far + Math.min(480, Math.ceil(2.5 * thick)) + 24, rows = Math.max(16, Math.min(H, Math.floor((easel ? 3e6 : 9e6) / gw / fine) & ~7)), most = rows * fine + 2 * over, owned: any[] = []
  const jumps: number[] = []
  for (let r = 2 ** Math.ceil(Math.log2(far)); r >= 1; r /= 2) jumps.push(r)
  // Otra vez de uno en uno: la que más cubre no siempre es la más cercana
  if (sheet.line > 0) jumps.push(1); else jumps.length = 0
  const buffer = (src: ArrayBufferView, usage: number): any => {
    const b = device.createBuffer({ size: Math.max(16, Math.ceil(src.byteLength / 4) * 4), usage, mappedAtCreation: true })
    new Uint8Array(b.getMappedRange()).set(new Uint8Array(src.buffer, src.byteOffset, src.byteLength))
    b.unmap()
    owned.push(b)
    return b
  }
  const empty = (size: number, usage: number): any => { const b = device.createBuffer({ size, usage }); owned.push(b); return b }
  try {
    if (cast) {
      await cast.ground.bake(gpu)
      cast.ground.build([0])
    }
    const photos = new Uint32Array(Math.max(4, e.photos.reduce((n, s) => n + s.words.length, 0)))
    for (const s of e.photos) photos.set(s.words, s.at)
    const own = cast && new Map<number, any>(cast.ground.bindings), rays = own ? [...CAST_KINDS.map(([binding, type]) => ({ binding, resource: { buffer: type === "uniform" ? buffer(new Uint32Array(24), U.UNIFORM) : own.get(binding) } })), { binding: TREE, resource: cast.ground.tree }] : []
    const film = empty(W * H * (use ? 40 : 16), U.STORAGE | U.COPY_SRC), dots = empty(gw * most * 20, U.STORAGE), seeds = empty(Math.max(256, gw * most * 16), U.STORAGE | U.COPY_SRC | U.COPY_DST), crews = lists && empty(32, U.INDIRECT | U.COPY_DST), fixed = [buffer(new Uint8Array(e.uniforms), U.UNIFORM), null, ...(cast ? [2, 3, 4].map((n) => own!.get(n)) : kept ? kept.buffers : [e.nodes, e.tris, e.norms].map((a) => buffer(a, U.STORAGE))), buffer(e.data.u.subarray(0, e.data.n), U.STORAGE), film, buffer(photos, U.STORAGE), buffer(pens, U.STORAGE), null, dots, seeds, easel ? easel.sky.buffer : buffer(new Uint32Array(4), U.STORAGE), buffer(easel?.words ?? new Float32Array(PAINT_WORDS), U.UNIFORM)]
    for (let y = 0; y < H; y += rows) {
      const h = Math.min(rows, H - y), gy = y * fine - over, gh = h * fine + 2 * over, set = new ArrayBuffer(96), f = new Float32Array(set), u = new Uint32Array(set), i = new Int32Array(set)
      f.set([...sheet.sun, sheet.soft, ...sheet.tint, 0, ...sheet.rim, sheet.rimForce, ...sheet.dusk, sheet.lift, sheet.line, Math.cos((sheet.crease * Math.PI) / 180), sheet.reach, sheet.near])
      u[7] = fine
      i[20] = gy
      u.set([gh, gw, y], 21)
      const page = buffer(new Uint8Array(set), U.UNIFORM), group = (step: number, odd: number): any => {
        const all = [...fixed]
        all[1] = buffer(new Uint32Array([0, 0, W, h, step, odd, 0, 0]), U.UNIFORM)
        all[9] = page
        return device.createBindGroup({ layout: l.group, entries: [...all.map((b, binding) => ({ binding, resource: { buffer: b } })), ...rays] })
      }
      const enc = device.createCommandEncoder(), pass = (pipeline: any, set: any, nx: number, ny: number, crew = -1): void => {
        const p = enc.beginComputePass()
        p.setPipeline(pipeline)
        p.setBindGroup(0, set)
        if (crew < 0) p.dispatchWorkgroups(Math.ceil(nx / 8), Math.ceil(ny / 8)); else p.dispatchWorkgroupsIndirect(crews, crew)
        p.end()
      }
      const plain = group(0, 0)
      if (lists) {
        device.queue.writeBuffer(seeds, 0, NO_CREWS)
        pass(paint, group(1, 0), gw, Math.ceil(gh / 4) + 1)
        pass(lists[0], plain, gw, gh)
        enc.copyBufferToBuffer(seeds, 0, crews, 0, 16)
        pass(lists[1], plain, 0, 0, 0)
        enc.copyBufferToBuffer(seeds, 16, crews, 16, 16)
        pass(paint, group(2, 0), 0, 0, 16)
      } else pass(paint, plain, gw, gh)
      for (const p of jumps.length ? [mend, edge, calm, plant] : [mend]) pass(p, plain, gw, gh)
      jumps.forEach((r, k) => pass(reach, group(r, k & 1), gw, gh))
      if (jumps.length) pass(ink, group(0, jumps.length & 1), gw, gh)
      pass(settle, plain, W, h)
      if (peel) pass(peel, plain, W, h)
      device.queue.submit([enc.finish()])
      await device.queue.onSubmittedWorkDone()
      if (gpu.lost || gpu.error) {
        const why = gpu.lost ?? gpu.error
        gpu.error = null
        throw new KultureError("internal", `La tarjeta gráfica falló al dibujar: ${String(why).split("\n")[0]}`)
      }
    }
    if (use) return await use(film)
    const back = device.createBuffer({ size: W * H * 16, usage: U.COPY_DST | U.MAP_READ }), enc = device.createCommandEncoder()
    enc.copyBufferToBuffer(film, 0, back, 0, W * H * 16)
    device.queue.submit([enc.finish()])
    await back.mapAsync(gpu.mapRead)
    const out = new Float32Array(back.getMappedRange().slice(0))
    back.destroy()
    return out
  } finally {
    for (const b of owned) b.destroy()
    cast?.leave()
  }
}
