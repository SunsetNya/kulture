// Humo, fuego y explosiones simulados en la tarjeta (wgsl/gas.wgsl). Aquí se prepara la rejilla, se reparten las tareas de cada paso y se trae, de cada
// fotograma, cuánto humo y cuánto calor hay en cada celda.

import { readFileSync } from "node:fs"
import { KultureError } from "../core/errors.ts"
import { type Body, Solids } from "../gas/solids.ts"
import type { Vec3 } from "../math/vec.ts"
import type { Gpu } from "./device.ts"
import { compile } from "./shaders.ts"

const KINDS = ["ball", "ring", "disc", "shell", "box", "body"] as const
/** Algo que echa humo, calor, combustible o aire. En metros, segundos y metros por segundo. */
export type GasSource = {
  readonly shape: (typeof KINDS)[number]
  readonly at: Vec3
  /** `ball`: radio. `ring`: radio y grueso. `disc`: radio y medio alto. `shell`: radio y medio grueso. `box`: medio ancho, medio fondo y medio alto. */
  readonly size: readonly [number, number?, number?]
  /** En `body`: cuál de los cuerpos (Body.emits). */
  readonly body?: number
  /** Cuánto se rompe el borde, en metros (en `body`, qué parte de la piel queda sin echar nada, de 0 a 1), y lo que miden los bultos. */
  readonly rough?: number
  readonly grain?: number
  /** Humo, calor y combustible: por segundo, o de golpe con `once`. */
  readonly smoke?: number
  readonly heat?: number
  readonly fuel?: number
  readonly once?: boolean
  /** El aire que sale: hacia un lado, desde su centro hacia fuera y girando alrededor de Z. */
  readonly blow?: Vec3
  readonly burst?: number
  readonly spin?: number
  readonly from?: number
  readonly to?: number
}
/** Algo que absorbe: tira hacia sí (`pull`, m/s²), hace girar alrededor de `axis` y, a menos de `eat` metros, se traga lo que llega. Con `pull` negativo, empuja. */
export type GasPull = { readonly at: Vec3; readonly pull: number; readonly spin?: number; readonly axis?: Vec3; readonly reach: number; readonly eat?: number; /** Qué parte del aire de ese hueco desaparece por segundo (100 = cien veces): lo que hace que lo de alrededor venga. */ readonly drain?: number; readonly from?: number; readonly to?: number }
export type GasJob = {
  /** Ancho, fondo y alto de la caja, y cuántas celdas en su lado mayor. */
  readonly size: Vec3
  readonly cells: number
  /** true: por abajo hay suelo. La caja va de −ancho/2 a ancho/2, y de 0 hacia arriba (sin suelo, centrada también en altura). */
  readonly floor?: boolean
  /** true: cerrada por abajo y por arriba, y centrada en altura. Para un remolino plano: el aire solo entra por los lados. */
  readonly slab?: boolean
  /** Cuántas imágenes, cuántas por segundo y cuántos pasos entre una y otra. */
  readonly frames: number
  readonly fps: number
  readonly steps?: number
  /** Segundos que se calculan antes de la primera. */
  readonly warm?: number
  readonly lift?: number
  readonly weight?: number
  readonly curl?: number
  readonly gust?: { readonly force: number; readonly size: number; readonly pace?: number }
  readonly drag?: number
  readonly wind?: readonly [number, number]
  readonly burn?: { readonly speed: number; readonly heat: number; readonly soot: number; readonly swell: number; readonly spark?: number }
  readonly cool?: number
  readonly chill?: number
  readonly fade?: number
  readonly seed?: number
  readonly sources: readonly GasSource[]
  readonly pulls?: readonly GasPull[]
  /** Lo que estorba al aire o echa algo, fotograma a fotograma. */
  readonly bodies?: readonly Body[]
}
/** El humo que se guarda como 255: lo más denso que se distingue. Y el calor, en centésimas. */
export const FULL = 4

const read = "read-only-storage", KERNELS = ["gates", "wider", "carry1", "carry2", "swirl", "force", "push", "gap", "relax", "down", "rise", "free", "drift1", "drift2", "skin", "pack"] as const
type Kernel = (typeof KERNELS)[number]
/** El sombreador, con lo que va entre //@each y //@end repetido para cada búfer. */
const source = (): string => `// ==== gas.wgsl\n${readFileSync(new URL("./wgsl/gas.wgsl", import.meta.url), "utf8").replace(/\/\/@each ([^\n\r]+)\r?\n([\s\S]*?)\/\/@end/g, (_, names: string, body: string) => names.trim().split(/\s+/).map((n) => body.replaceAll("$", n)).join(""))}`
/** Búferes que necesita cada tarea. */
const NEED = 12
/** Bytes por celda, contándolos todos; y cuántas celdas se admiten. */
export const MOST_CELLS = 12e6
/** Las celdas de una caja: múltiplos de 16, para poder partirlas por la mitad cuatro veces. */
export const gridOf = (size: Vec3, cells: number): Vec3 => { const h = Math.max(...size) / cells; return size.map((s) => Math.max(16, Math.round(s / h / 16) * 16)) as Vec3 }

/** Simula y va dando cada fotograma: dos bytes por celda (humo, en raíz de su parte de FULL, y calor en centésimas), x más rápido. */
export async function burnGas(gpu: Gpu, job: GasJob, give: (frame: number, raw: Uint8Array, cells: Vec3) => void | Promise<void>): Promise<{ cells: Vec3; steps: number }> {
  const { device, usage: U, mapRead } = gpu, h = Math.max(...job.size) / job.cells, n = gridOf(job.size, job.cells), total = n[0] * n[1] * n[2]
  if (total * 16 > gpu.maxBuffer) throw new KultureError("too_heavy", `Son ${n.join(" × ")} celdas y no caben en la tarjeta.`, { path: "detail", hint: "Con la mitad de `detail` ocupa la octava parte." })
  if ((device.limits?.maxStorageBuffersPerShaderStage ?? 16) < NEED) throw new KultureError("unsupported", "Esta tarjeta gráfica no admite tantos datos a la vez como pide el humo simulado.", { hint: "volume.create hace humo y fuego sin simular." })
  const own: any[] = [], make = (size: number, usage: number): any => { const b = device.createBuffer({ size: Math.max(16, Math.ceil(size / 16) * 16), usage }); own.push(b); return b }
  try {
    // Los pisos de la presión: cada uno, la mitad del anterior, mientras se pueda partir
    const floors = [{ n, off: 0 }]
    while (floors.at(-1)!.n.every((v) => v % 2 === 0 && v >= 8)) { const f = floors.at(-1)!; floors.push({ n: f.n.map((v) => v / 2) as Vec3, off: f.off + f.n[0] * f.n[1] * f.n[2] }) }
    const last = floors.at(-1)!, pressure = (last.off + last.n[0] * last.n[1] * last.n[2]) * 4, lo: Vec3 = [-(n[0] * h) / 2, -(n[1] * h) / 2, job.floor ? 0 : -(n[2] * h) / 2]
    const solids = job.bodies?.length ? new Solids(job.bodies, { n, h, lo }, 1 / job.fps) : null
    const big = (): any => make(total * 16, U.STORAGE | U.COPY_DST), V = [big(), big()], T = big(), Sc = [big(), big()], L = big(), P = make(pressure, U.STORAGE | U.COPY_DST), D = make(pressure, U.STORAGE | U.COPY_DST), B = make(solids ? total * 16 : 16, U.STORAGE | U.COPY_DST), O = make(solids ? pressure : 16, U.STORAGE | U.COPY_DST), film = make(total * 2, U.STORAGE | U.COPY_SRC), back = make(total * 2, U.MAP_READ | U.COPY_DST)
    const pulls = job.pulls ?? [], list = new Float32Array(Math.max(1, job.sources.length * 24 + pulls.length * 16)), far = 1e9
    job.sources.forEach((s, i) => list.set([...(s.shape === "body" ? [s.body!, 0, 0] : s.at), KINDS.indexOf(s.shape), s.size[0], s.size[1] ?? 1, s.size[2] ?? (s.shape === "disc" ? (s.size[1] ?? 0.1) : 1), s.rough ?? 0, s.smoke ?? 0, s.heat ?? 0, s.fuel ?? 0, 0, ...(s.blow ?? [0, 0, 0]), s.burst ?? 0, s.from ?? -far, s.to ?? far, s.spin ?? 0, s.grain ?? s.size[0] * 0.6, s.once ? 1 : 0, 0, 0, 0], i * 24))
    pulls.forEach((p, i) => list.set([...p.at, p.pull, p.reach, p.spin ?? 0, p.from ?? -far, p.to ?? far, ...(p.axis ?? [0, 0, 1]), p.eat ?? 0, p.drain ?? 0, 0, 0, 0], job.sources.length * 24 + i * 16))
    const shapes = make(list.byteLength, U.STORAGE | U.COPY_DST), room = make(128, U.UNIFORM | U.COPY_DST)
    device.queue.writeBuffer(shapes, 0, list)
    const levels = floors.flatMap((f, i) => [0, 1].map((color) => { const b = make(48, U.UNIFORM | U.COPY_DST), m = floors[i + 1]; const w = new Uint32Array([...f.n, f.off, ...(m?.n ?? [0, 0, 0]), m?.off ?? 0, color, 0, 0, 0]); new Float32Array(w.buffer)[9] = 2 / (1 + 2 ** -i); device.queue.writeBuffer(b, 0, w); return b }))
    const layout = device.createBindGroupLayout({ entries: ["uniform", "uniform", read, ...Array(8).fill("storage"), read, "storage", "storage"].map((type, binding) => ({ binding, visibility: 4, buffer: { type } })) }), way = device.createPipelineLayout({ bindGroupLayouts: [layout] }), code = source()
    const pipes = Object.fromEntries(await Promise.all(KERNELS.map(async (k) => [k, await compile(gpu, "gas", code, k, way)]))) as Record<Kernel, any>
    const sets = new Map<string, any>(), set = (turn: number, level = 0): any => {
      const key = `${turn}/${level}`
      let g = sets.get(key)
      if (!g) sets.set(key, (g = device.createBindGroup({ layout, entries: [room, levels[level], shapes, V[turn], V[1 - turn], T, Sc[turn], Sc[1 - turn], P, D, L, B, O, film].map((buffer, binding) => ({ binding, resource: { buffer } })) })))
      return g
    }
    const start = device.createCommandEncoder()
    for (const b of [...V, ...Sc, T, L, P, D]) start.clearBuffer(b)
    device.queue.submit([start.finish()])
    const steps = job.steps ?? 3, dt = 1 / job.fps / steps, warm = Math.round((job.warm ?? 0) / dt), g = job.gust, b = job.burn, bits = new ArrayBuffer(128), u = new Uint32Array(bits), f = new Float32Array(bits)
    u.set([...n, job.sources.length])
    f.set([h, dt, 0, job.slab ? 2 : job.floor ? 1 : 0, job.lift ?? 0, job.weight ?? 0, job.curl ?? 0, g?.force ?? 0, g?.size ?? 1, g?.pace ?? 0.5, job.drag ?? 0, 0, b?.speed ?? 0, b?.heat ?? 0, b?.soot ?? 0, b?.swell ?? 0, job.cool ?? 0, job.fade ?? 0, ...(job.wind ?? [0, 0]), ...lo], 4)
    u[15] = pulls.length
    f.set([job.seed ?? 1, b?.spark ?? 0.05, job.chill ?? 0, 0, FULL], 27)
    u[30] = solids ? 1 : 0
    const groups = (m: Vec3): Vec3 => m.map((v) => Math.ceil(v / 4)) as Vec3
    let turn = 0, done = 0, fresh = false
    const advance = (): void => {
      f[6] = done * dt
      device.queue.writeBuffer(room, 0, new Uint8Array(bits.slice(0)))
      const enc = device.createCommandEncoder(), p = enc.beginComputePass(), run = (k: Kernel, m: Vec3 = n, level = 0): void => { p.setPipeline(pipes[k]); p.setBindGroup(0, set(turn, level)); p.dispatchWorkgroups(...groups(m)) }
      if (fresh) {
        run("gates")
        for (let i = 0; i < floors.length - 1; i++) run("wider", floors[i + 1].n, i * 2)
        fresh = false
      }
      for (const k of ["carry1", "carry2", "swirl", "force", "push", "gap"] as const) run(k)
      const relax = (i: number, times: number, back = 0): void => { for (let q = 0; q < times * 2; q++) run("relax", floors[i].n, i * 2 + ((q + back) & 1)) }
      for (let cycle = 0; cycle < (solids ? 3 : 2); cycle++) {
        for (let i = 0; i < floors.length - 1; i++) { relax(i, 2); run("down", floors[i + 1].n, i * 2) }
        relax(floors.length - 1, 16)
        for (let i = floors.length - 2; i >= 0; i--) { run("rise", floors[i].n, i * 2); relax(i, 2, 1) }
      }
      for (const k of ["free", "drift1", "drift2"] as const) run(k)
      if (solids) run("skin")
      p.end()
      device.queue.submit([enc.finish()])
      turn = 1 - turn
      done++
    }
    const place = (frame: number): void => {
      const cells = solids?.at(frame)
      if (!cells) return
      device.queue.writeBuffer(B, 0, cells)
      fresh = true
    }
    place(0)
    for (let i = 0; i < warm; i++) { advance(); if (i % 24 === 23) await device.queue.onSubmittedWorkDone() }
    for (let k = 0; k < job.frames; k++) {
      place(k)
      for (let i = 0; i < steps; i++) advance()
      const enc = device.createCommandEncoder(), p = enc.beginComputePass()
      p.setBindGroup(0, set(turn))
      p.setPipeline(pipes.pack)
      p.dispatchWorkgroups(Math.ceil(n[0] / 8), Math.ceil(n[1] / 4), Math.ceil(n[2] / 4))
      p.end()
      enc.copyBufferToBuffer(film, 0, back, 0, total * 2)
      device.queue.submit([enc.finish()])
      await back.mapAsync(mapRead)
      const raw = new Uint8Array(back.getMappedRange().slice(0, total * 2))
      back.unmap()
      if (gpu.error) throw new KultureError("internal", `La tarjeta: ${gpu.error}`)
      if (gpu.lost) throw new KultureError("internal", `Se perdió la tarjeta gráfica: ${gpu.lost}`)
      await give(k, raw, n)
    }
    return { cells: n, steps: done }
  } finally {
    for (const b of own) b.destroy()
  }
}
