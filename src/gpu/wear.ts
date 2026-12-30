// El desgaste de los cantos y la suciedad de los huecos en una malla densa. En cada punto hay que sumar las aristas que tiene cerca, y en un pelo o una
// borla son cientos: era más de la mitad de lo que costaba trazar a un personaje. Depende solo de la malla en reposo, así que en esas se suma una vez
// en una rejilla de puntos de cada triángulo (bake.wgsl) y al trazar se mezclan los tres de alrededor (edgesHere en mesh.wgsl). En una malla de pocas
// caras (un mueble, una pared) harían falta demasiados puntos, y sumar allí es barato: se sigue haciendo punto a punto.

import { type Mat4, m4 } from "../math/vec.ts"
import type { TriBuffers } from "../mesh/mesh.ts"
import type { EdgeFieldData } from "../tex/types.ts"
import type { Gpu } from "./device.ts"
import { type EdgesNode, Words, writeEdges } from "./encode.ts"
import { type RemoteBuffer, type RemoteDevice, USAGE as U } from "./remote.ts"
import { compile, shaderText } from "./shaders.ts"
import { Shelf } from "./shelf.ts"

/** Aristas por celda a partir de las que compensa. */
const CROWD = 32
/** Partes en que se divide un lado como mucho, y puntos por malla. */
const FINE = 8, MOST = 8_000_000
/** Lo separados que pueden quedar los puntos, en anchos del desgaste: casi todos, y los de los triángulos más largos (una hebra, a lo largo). */
const NEAR = 0.75, LONG = 2.5
/** Lo que se quiere que dure cada entrega, en milisegundos. */
const TARGET = 10

/** Dónde está la malla de un objeto: sus triángulos, sus vértices y, si los tiene aparte, los de reposo (+ 1; 0 = no). */
export type Spot = { first: number; vert: number; rest: number }
/** Una rejilla ya encargada: dónde empieza y en cuántas partes va cada lado. */
type Grid = { at: number; count: number; parts: number; seen: number; uses: number }
type Job = { field: EdgeFieldData; width: number; form: Mat4; spot: Spot; grid: Grid }

export class Wear {
  readonly shelf: Shelf
  readonly grids = new Map<string, Grid>()
  private jobs: Job[] = []
  private readonly device: RemoteDevice
  constructor(device: RemoteDevice) {
    this.device = device
    this.shelf = new Shelf(device, 1, U.STORAGE | U.COPY_DST | U.COPY_SRC)
  }

  /** La rejilla de una máscara de cantos en una malla; null si ahí no compensa. `toTex`: de la malla al dibujo; `key`: qué malla es. */
  grid(key: string, tri: TriBuffers, spot: Spot, { field, w: width, k, t }: EdgesNode, toTex: Mat4, turn: number): Grid | null {
    const name = `${key} ${width}`, had = this.grids.get(name)
    if (had) {
      if (had.seen !== turn) had.uses++
      had.seen = turn
      return had
    }
    if (crowdOf(field) < CROWD) return null
    // Al campo se llega desde el dibujo con (q − t) · k
    const form = m4.mul([k, 0, 0, 0, 0, k, 0, 0, 0, 0, k, 0, -t[0] * k, -t[1] * k, -t[2] * k, 1] as Mat4, toTex), size = Math.hypot(form[0], form[1], form[2]) / width, [mid, long] = edgesOf(tri).map((l) => l * size), tris = tri.triFace.length
    let parts = Math.min(FINE, Math.max(1, Math.ceil(mid / NEAR), Math.ceil(long / NEAR)))
    while (parts > 1 && tris * points(parts) > MOST) parts--
    if (mid / parts > NEAR || long / parts > LONG) return null
    const count = tris * points(parts), grid = { at: this.shelf.take(count), count, parts, seen: turn, uses: 1 }
    this.grids.set(name, grid)
    this.jobs.push({ field, width, form, spot, grid })
    return grid
  }
  /** Suelta las que ya no usa nadie. */
  sweep(stale: (g: Grid) => boolean): void {
    for (const [name, g] of this.grids) if (stale(g)) (this.shelf.give(g.at, g.count), this.grids.delete(name))
  }

  /** Calcula las que se han encargado. En trozos cortos: enteras, la pantalla se quedaría parada un segundo. */
  async bake(gpu: Gpu, buffers: { verts: RemoteBuffer; corners: RemoteBuffer; rests: RemoteBuffer }): Promise<void> {
    if (!this.jobs.length) return
    const { device: d } = this, read = "read-only-storage", layout = d.createBindGroupLayout({ entries: ([[4, read], [5, read], [17, read], [20, read], [22, "uniform"], [23, "storage"]] as const).map(([binding, type]) => ({ binding, buffer: { type } })) })
    const code = `enable wgpu_ray_query;\n${shaderText(["oct", "lens", "scene", "sampler", "photo", "texture", "motion", "lamps-near", "lights", "face", "rays", "mesh", "bake"])}`
    const pipe = await compile(gpu, "cantos", code, "bake", d.createPipelineLayout({ bindGroupLayouts: [layout] }))
    // Un campo cada vez: entre todos pesan cientos de megas, y no hacen falta a la vez
    const byField = new Map<EdgeFieldData, Job[]>()
    for (const j of this.jobs) byField.set(j.field, [...(byField.get(j.field) ?? []), j])
    this.jobs = []
    /** Aristas que se miran por entrega: se ajusta con lo que tarda cada una. */
    let bite = 20e6
    for (const [field, list] of byField) {
      const w = new Words(), edge = writeEdges(w, field), data = d.createBuffer({ size: w.n * 4, usage: U.STORAGE | U.COPY_DST }), crowd = crowdOf(field)
      d.queue.writeBuffer(data, 0, w.u, 0, w.n)
      for (const { width, form, spot, grid } of list) for (let from = 0; from < grid.count; ) {
        const count = Math.min(grid.count - from, Math.max(4096, Math.floor(bite / crowd / 64) * 64)), u = new Uint32Array(24), f = new Float32Array(u.buffer), job = d.createBuffer({ size: u.byteLength, usage: U.UNIFORM | U.COPY_DST })
        u.set([from, count, grid.at, grid.parts, spot.first, spot.vert, spot.rest, edge])
        f[8] = width
        for (let r = 0; r < 3; r++) for (let c = 0; c < 4; c++) f[12 + r * 4 + c] = form[c * 4 + r]
        d.queue.writeBuffer(job, 0, u)
        const enc = d.createCommandEncoder(), p = enc.beginComputePass(), n = Math.ceil(count / 64), wide = Math.min(n, 32768)
        p.setPipeline(pipe)
        p.setBindGroup(0, d.createBindGroup({ layout, entries: ([[4, buffers.verts], [5, data], [17, buffers.corners], [20, buffers.rests], [22, job], [23, this.shelf.buffer]] as const).map(([binding, buffer]) => ({ binding, resource: { buffer } })) }))
        p.dispatchWorkgroups(wide, Math.ceil(n / wide))
        p.end()
        const t0 = performance.now()
        d.queue.submit([enc.finish()])
        await d.queue.onSubmittedWorkDone()
        job.destroy()
        from += count
        // Solo se aprende de los trozos llenos
        if (count * crowd > bite * 0.5) bite = Math.min(400e6, Math.max(2e6, bite * Math.min(2, Math.max(0.3, TARGET / Math.max(0.5, performance.now() - t0)))))
      }
      data.destroy()
    }
  }
  destroy(): void {
    this.shelf.destroy()
  }
}

/** Puntos de un triángulo con cada lado en `parts` partes. */
const points = (parts: number): number => ((parts + 1) * (parts + 2)) / 2

const crowds = new WeakMap<EdgeFieldData, number>()
/** Cuántas aristas hay que sumar de media en una celda. */
function crowdOf(field: EdgeFieldData): number {
  let c = crowds.get(field)
  if (c === undefined) {
    let cells = 0
    for (const k of field.keys) if (k !== -1) cells++
    crowds.set(field, (c = field.list.length / Math.max(1, cells)))
  }
  return c
}
const lengths = new WeakMap<TriBuffers, [mid: number, long: number]>()
/** Lo que mide una arista de la malla: la de en medio, y la que solo pasa una de cada diez. Con unos miles basta. */
function edgesOf(tri: TriBuffers): [mid: number, long: number] {
  let l = lengths.get(tri)
  if (!l) {
    const { P, corner: C } = tri, step = 3 * Math.max(1, Math.floor(C.length / 9000)), all: number[] = []
    for (let t = 0; t + 2 < C.length; t += step) for (let c = 0; c < 3; c++) {
      const a = C[t + c] * 3, b = C[t + ((c + 1) % 3)] * 3
      all.push(Math.hypot(P[a] - P[b], P[a + 1] - P[b + 1], P[a + 2] - P[b + 2]))
    }
    all.sort((a, b) => a - b)
    lengths.set(tri, (l = [all[all.length >> 1] ?? 0, all[Math.floor(all.length * 0.9)] ?? 0]))
  }
  return l
}
