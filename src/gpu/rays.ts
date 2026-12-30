// La geometría para las unidades de trazado de la tarjeta (mesh.wgsl, rays.wgsl). Cada malla sube una vez, tal como está en el documento; colocarla,
// posarla y levantar los árboles lo hace la tarjeta, en milésimas. De un fotograma de un vídeo al siguiente se queda todo puesto, y se manda solo
// dónde está cada cosa y cómo están los huesos.
//
// En el árbol hay: una sola malla con todo lo que está quieto (cada objeto, una tanda con su matriz), una por cada cosa que se mueve o que se repite, y
// lo que se deforma, junto en otra. Lo que cambia con el obturador abierto está puesto varias veces, una por instante de la tanda. Cada una lleva su
// máscara, y los rayos de ese instante solo ven la suya: así van juntos caminos de varios instantes, y la tarjeta no se queda a medio llenar entre uno
// y otro.

import { type Mat4, m4 } from "../math/vec.ts"
import type { Stage } from "../render/stage.ts"
import type { Figure, PackedScene } from "../render/types.ts"
import type { TriBuffers } from "../mesh/mesh.ts"
import { restTriangles, tiltOf } from "../core/doc.ts"
import { skinOf } from "../render/flesh.ts"
import { NO_BONE, coming } from "../rig/slopes.ts"
import { GLOW_AT, type Glow, type GlowSeat, placesOf } from "../render/glow.ts"
import { poseNow, setShutter } from "../render/motion.ts"
import { flattened, posesOf } from "../render/shutter.ts"
import type { Gpu } from "./device.ts"
import type { Instance, Rebuild, RemoteBuffer, RemoteDevice, RemoteMesh, RemoteTree } from "./remote.ts"
import { USAGE as U } from "./remote.ts"
import { Shelf } from "./shelf.ts"
import { type Sample, fanOf, reachOf, sampleOf } from "./reach.ts"
import { type EdgesNode, octEncode } from "./encode.ts"
import { type Spot, Wear } from "./wear.ts"
import { compile, shaderText } from "./shaders.ts"
import { KultureError } from "../core/errors.ts"

/** Instantes por tanda, como mucho (los bits de la máscara), y triángulos que se deforman que se guardan a la vez entre todos ellos. */
export const MOMENTS = 8
const SOFT = 6_000_000
/** Instantes por tanda de lo que se deforma cuando pesa mucho: dos y, en un latigazo, hasta cuatro. Cada uno son sesenta bytes de tarjeta por triángulo. */
const FEW = 2, WHIP = 4
/** Con las muestras de un fotograma normal se mira si algo corre demasiado (fanOf). */
const USUAL = 24
/** Vectores por objeto en `nodes` (COPY_SIZE en face.wgsl). */
const COPY = 6
/** Fotogramas que se guarda una malla que ya no sale. Si solo ha salido en uno (un líquido, que tiene otra en cada uno), hasta el siguiente. */
const KEEP = 30
const stale = (x: { seen: number; uses: number }, turn: number): boolean => x.seen < turn - (x.uses > 1 ? KEEP : 0)

/** Una malla subida: sus triángulos (los opacos delante; `order`, cuál va en cada puesto, si no van como estaban), sus vértices y, si se calculan en otro sitio, los de sus texturas. */
type Mesh = { key: string; first: number; count: number; solid: number; vert: number; verts: number; rest: number; seen: number; uses: number; blas: RemoteMesh | null; built: boolean; order: Uint32Array | null }
/** Algo que se deforma. `at` y `bone`: por dónde van sus vértices y sus huesos entre los de todos; `gestures`: dónde están, en `rests`, sus otras formas en reposo. */
type Soft = { index: number; mesh: Mesh; tri: TriBuffers; bones: Int32Array; at: number; bone: number; gestures: Map<TriBuffers, number>; sample: Sample }
/** Un encargo de colocar vértices: desde cuál y cuántos, dónde están en reposo al abrir el obturador y al cerrarlo, y si está reflejado (`flip`). `gone`: no se ve. */
type Job = { at: number; count: number; rests: readonly [number, number]; flip: boolean; gone: boolean }

/**
 * Las esquinas distintas de una malla: sitio y normal en octaedro, cuatro números cada una. `like`: en el orden de esta otra, que tiene los mismos
 * triángulos. Un gesto puede cambiar qué cantos son vivos, y entonces no se juntan igual: cada una se queda con la normal de un triángulo suyo.
 */
export function vertsOf(tri: TriBuffers, like: TriBuffers): Float32Array {
  const { P, N, corner } = tri, count = like.vert.length, out = new Float32Array(count * 4), bits = new Uint32Array(out.buffer), put = (u: number, s: number): void => {
    out[u * 4] = P[s * 3]
    out[u * 4 + 1] = P[s * 3 + 1]
    out[u * 4 + 2] = P[s * 3 + 2]
    bits[u * 4 + 3] = octEncode(N[s * 3], N[s * 3 + 1], N[s * 3 + 2])
  }
  if (corner === like.corner) for (let u = 0; u < count; u++) put(u, u)
  else for (let c = corner.length - 1; c >= 0; c--) put(like.corner[c], corner[c])
  return out
}

const ids = new WeakMap<object, number>()
let named = 0
const idOf = (o: object): number => {
  let n = ids.get(o)
  if (n === undefined) ids.set(o, (n = ++named))
  return n
}
const flat = (m: Mat4, out: Float32Array, at: number): void => {
  for (let r = 0; r < 3; r++) for (let c = 0; c < 4; c++) out[at + r * 4 + c] = m[c * 4 + r]
}

export class RayGround {
  /** ¿Cambia algo de sitio o de forma con el obturador abierto? */
  moves = false
  /** Cuántos instantes caben en una tanda. */
  moments = MOMENTS
  /** Lo que recorre en la foto lo que más se mueve con el obturador abierto, en píxeles. */
  reach = 0
  /** Instantes que hay que poner por lo menos de lo que se deforma: sube si en el plano hay un latigazo. */
  private least = FEW
  private readonly budget: number
  /** Lo que se deforma: dónde empiezan sus vértices, cuántos son por instante y en cuántos instantes está (en uno, si ahora no se mueve nadie). */
  soft = { from: 0, each: 0, times: 1 }
  tree: RemoteTree
  /** Vectores de `nodes` antes de las posturas, y qué objetos llevan postura. */
  poses = 0
  readonly riding = new Set<number>()
  /** Dónde está la malla de cada objeto. */
  spots: Spot[] = []
  /** Las mallas de los objetos que llevan mezclado lo opaco y lo que no. */
  private readonly mixed = new Map<number, Uint32Array>()
  /** Cambia cuando los objetos de la escena ya no son los mismos: lo que se supiera por su número no vale. */
  epoch = 0
  /** Qué objeto y qué malla había en cada puesto en el fotograma anterior. */
  private was: { id: string; mesh: Mesh | null }[] = []
  /** Los cantos ya sumados de las mallas densas. */
  readonly wear: Wear

  private readonly device: RemoteDevice
  private readonly marks: Shelf
  private readonly corners: Shelf
  private readonly verts: Shelf
  private readonly rests: Shelf
  private readonly skins: Shelf
  private readonly tilts: Shelf
  private nodes: RemoteBuffer
  private parts: RemoteBuffer
  private bones: RemoteBuffer
  private readonly meshes = new Map<string, Mesh>()
  private turn = 0
  private scene!: PackedScene
  /** Todo lo quieto, en una malla. */
  private still: { key: string; blas: RemoteMesh; places: RemoteBuffer; meshes: Mesh[]; built: boolean } | null = null
  private flesh: { key: string; list: Soft[]; blas: RemoteMesh[]; skins: number; tilts: number; count: number; rows: number; rest: number; loose: boolean } | null = null
  private treeRoom = 0
  private copies: { mesh: RemoteMesh; at: ArrayLike<number>; pose: number; data: number; moment: number; mask: number }[] = []
  /** ¿Dice la máscara de cada cosa qué clase de rayo la ve? Con el obturador abierto hace falta para otra cosa: de qué instante es. */
  kinds = false
  private passing: RemoteBuffer[] = []
  private skin: { pipe: any; layout: any } | null = null

  constructor(gpu: Gpu, budget = SOFT) {
    this.budget = budget
    const d = (this.device = gpu.rays!), S = U.STORAGE | U.COPY_DST | U.COPY_SRC
    this.marks = new Shelf(d, 2, S)
    this.corners = new Shelf(d, 3, S | U.BLAS_INPUT)
    this.verts = new Shelf(d, 4, S | U.BLAS_INPUT)
    this.rests = new Shelf(d, 4, S)
    this.skins = new Shelf(d, 4, S)
    this.tilts = new Shelf(d, 4, S)
    this.wear = new Wear(d)
    this.nodes = d.createBuffer({ size: 96, usage: S })
    this.parts = d.createBuffer({ size: 96, usage: S })
    this.bones = d.createBuffer({ size: 96, usage: S })
    this.tree = d.createTree(1)
  }
  /** Los búferes que leen los sombreadores, por su número (mesh.wgsl y rays.wgsl). */
  get bindings(): [number, RemoteBuffer][] {
    return [[2, this.nodes], [3, this.marks.buffer], [4, this.verts.buffer], [17, this.corners.buffer], [18, this.parts], [20, this.rests.buffer], [21, this.wear.shelf.buffer]]
  }
  get bytes(): number {
    return [this.marks, this.corners, this.verts, this.rests, this.skins, this.tilts, this.wear.shelf].reduce((n, s) => n + s.bytes, this.nodes.size + this.parts.size + this.bones.size)
  }

  private keyOf = (f: Figure): string => `${idOf(f.tri)} ${f.clear.join("")} ${f.rest ? idOf(f.rest) : ""}`
  /** Hace sitio para las mallas nuevas de una escena. */
  private expect(figures: readonly Figure[]): void {
    const more = new Map(figures.filter((f) => !f.soft && f.tri.triFace.length && !this.meshes.has(this.keyOf(f))).map((f) => [this.keyOf(f), f])), sum = (of: (f: Figure) => number): number => [...more.values()].reduce((n, f) => n + of(f), 0)
    const tris = sum((f) => f.tri.triFace.length)
    this.corners.reserve(tris)
    this.marks.reserve(tris)
    this.verts.reserve(sum((f) => f.tri.vert.length))
    this.rests.reserve(sum((f) => (f.rest ? f.tri.vert.length : 0)))
  }
  /** La malla de una figura, subida si no lo estaba. */
  private meshOf(f: Figure): Mesh {
    const key = this.keyOf(f)
    let m = this.meshes.get(key)
    if (!m) {
      m = this.triangles(key, f, this.verts.take(f.tri.vert.length))
      this.verts.put(m.vert, vertsOf(f.tri, f.tri))
      if (f.rest) this.rests.put((m.rest = this.rests.take(m.verts)), vertsOf(f.rest, f.tri))
      this.meshes.set(key, m)
    }
    if (m.seen !== this.turn) m.uses++
    m.seen = this.turn
    return m
  }
  /** Sube los triángulos de una malla cuyos vértices empiezan en `vert`: los opacos, delante. */
  private triangles(key: string, { tri, clear }: Figure, vert: number): Mesh {
    const { corner } = tri, verts = tri.vert.length, count = tri.triFace.length, C = new Uint32Array(count * 3), M = new Uint32Array(count * 2), slots = clear.length
    let at = 0, solid = 0
    for (let pass = 0; pass < 2; pass++) {
      for (let t = 0; t < count; t++) {
        const slot = tri.triMaterial[t] < slots ? tri.triMaterial[t] : 0, see = clear[slot] ? 1 : 0
        if (see !== pass) continue
        C[at * 3] = corner[t * 3] + vert
        C[at * 3 + 1] = corner[t * 3 + 1] + vert
        C[at * 3 + 2] = corner[t * 3 + 2] + vert
        M[at * 2] = (slot << 16) | (see << 24)
        M[at * 2 + 1] = t
        at++
      }
      if (!pass) solid = at
    }
    const first = this.corners.take(count)
    // Los dos van a la par: el triángulo i es el i de los dos
    if (this.marks.take(count) !== first) throw new Error("las listas de triángulos se han descolocado")
    this.corners.put(first, C)
    this.marks.put(first, M)
    return { key, first, count, solid, vert, verts, rest: -1, seen: 0, uses: 0, blas: null, built: false, order: solid && solid < count ? Uint32Array.from({ length: count }, (_, i) => M[i * 2 + 1]) : null }
  }
  private drop(m: Mesh): void {
    this.corners.give(m.first, m.count)
    this.marks.give(m.first, m.count)
    if (m.vert >= 0) this.verts.give(m.vert, m.verts)
    if (m.rest >= 0) this.rests.give(m.rest, m.verts)
    m.blas?.destroy()
  }

  /** Las tandas de una malla: los triángulos opacos y los demás. */
  private bands = (m: Mesh): { first: number; count: number; opaque: boolean }[] => [{ first: m.first, count: m.solid, opaque: true }, { first: m.first + m.solid, count: m.count - m.solid, opaque: false }].filter((b) => b.count)
  private source = (m: Mesh, first = 0): Rebuild["parts"] => this.bands(m).map((b) => ({ corners: this.verts.buffer, first, stride: 16, indices: this.corners.buffer, from: b.first * 3 }))
  /** Cómo es de grande cada tanda. Los índices cuentan desde el principio de la balda, así que las esquinas también. */
  private shape = (m: Mesh) => this.bands(m).map((b) => ({ corners: m.vert + m.verts, indices: b.count * 3, opaque: b.opaque }))

  /** Se pone al día con una escena: sube las mallas nuevas y coloca todo. */
  async update(gpu: Gpu, scene: PackedScene): Promise<void> {
    const figures = scene.figures!.map(settled), { device: d } = this, M = scene.motion
    this.turn++
    this.scene = scene
    this.reach = 0
    this.riding.clear()
    this.mixed.clear()
    this.spots = figures.map(() => ({ first: 0, vert: 0, rest: 0 }))
    const parts: number[] = [], still: { mesh: Mesh; index: number }[] = [], copies: RayGround["copies"] = []
    const nodes = new Float32Array(figures.length * COPY * 4), bits = new Uint32Array(nodes.buffer), riders: { index: number; at: readonly Mat4[] }[] = [], held = new Map<number, Mesh>()
    /** Apunta las tandas de una malla y devuelve dónde quedan. */
    const list = (m: Mesh, index: number): number => {
      const at = parts.length / 2
      for (const b of this.bands(m)) parts.push(b.first, index)
      return at
    }
    const place = (i: number, w: Mat4, mirrored: boolean, pose: number): void => {
      const o = i * COPY * 4, v = m4.invert(w)
      flat(v, nodes, o)
      flat(w, nodes, o + 12)
      for (let r = 0; r < 3; r++) nodes[o + r * 4 + 3] = w[12 + r]
      bits[o + 19] = i
      bits[o + 23] = (mirrored ? 1 : 0) | (pose << 1)
    }
    const soft = figures.flatMap((f, index) => (f.soft && f.tri.triFace.length ? [{ f, index }] : []))
    this.expect(figures)
    figures.forEach((f, i) => {
      if (f.soft) return place(i, m4.identity(), m4.det3(f.world) < 0, 0)
      if (!f.tri.triFace.length) return
      const mesh = this.meshOf(f)
      this.spots[i] = { first: mesh.first, vert: mesh.vert, rest: mesh.rest + 1 }
      held.set(i, mesh)
      if (mesh.order) this.mixed.set(i, mesh.order)
      if (f.at) {
        const rows = new Float32Array(f.at.length * 12)
        f.at.forEach((m, k) => flat(m, rows, k * 12))
        riders.push({ index: i, at: f.at })
        this.riding.add(i)
        this.reach = Math.max(this.reach, reachOf(scene.camera, scene.width, sampleOf(f.tri.P), rows, 1, f.at.length))
      }
      place(i, f.world, m4.det3(f.world) < 0, f.at ? riders.length : 0)
      if (f.away) return
      if (!f.apart && !f.at) return void still.push({ mesh, index: i })
      if (!mesh.blas) mesh.blas = d.createMesh({ parts: this.shape(mesh) })
      const data = list(mesh, i)
      if (f.at) for (let k = 0; k < MOMENTS; k++) copies.push({ mesh: mesh.blas, at: [], pose: riders.length - 1, data, moment: k, mask: f.mask ?? 255 })
      else copies.push({ mesh: mesh.blas, at: rowsOf(f.world), pose: -1, data, moment: -1, mask: f.mask ?? 255 })
    })
    // ---- lo quieto
    const data = still.length ? parts.length / 2 : 0, key = still.map(({ mesh, index }) => `${mesh.key}:${mesh.first}:${figures[index].world.join()}`).join("|")
    for (const s of still) list(s.mesh, s.index)
    if (this.still && this.still.key !== key) {
      this.still.blas.destroy()
      this.still.places.destroy()
      this.still = null
    }
    if (still.length && !this.still) {
      const places = new Float32Array(still.reduce((n, s) => n + this.bands(s.mesh).length, 0) * 12), shapes = still.flatMap((s) => this.shape(s.mesh))
      let at = 0
      for (const s of still) for (const _ of this.bands(s.mesh)) (flat(figures[s.index].world, places, at), (at += 12))
      const b = d.createBuffer({ size: places.byteLength, usage: U.STORAGE | U.BLAS_INPUT | U.COPY_DST })
      d.queue.writeBuffer(b, 0, places)
      this.still = { key, blas: d.createMesh({ placed: true, parts: shapes }), places: b, meshes: [], built: false }
    }
    if (this.still) {
      this.still.meshes = still.map((s) => s.mesh)
      // Lo que no es corriente va por su cuenta (`apart`): aquí todos llevan la misma
      copies.push({ mesh: this.still.blas, at: HERE, pose: -1, data, moment: -1, mask: figures[still[0].index].mask ?? 255 })
    }
    // ---- lo que se deforma
    await this.bodies(gpu, soft, parts, copies)
    for (const x of this.flesh?.list ?? []) held.set(x.index, x.mesh)
    // Qué sigue con los mismos triángulos que en el fotograma anterior (`lasts` en mesh.wgsl)
    const { was } = this, same = was.length === figures.length && figures.every((f, i) => f.id === was[i].id)
    if (!same) this.epoch++
    this.was = figures.map((f, i) => ({ id: f.id, mesh: held.get(i) ?? null }))
    if (same) this.was.forEach(({ mesh }, i) => mesh && mesh === was[i].mesh && (nodes[i * COPY * 4 + 15] = 1))
    this.poses = figures.length * COPY
    const poses = M && riders.length ? posesOf(riders.map((r) => r.at)) : new Float64Array(0), all = new Float32Array(nodes.length + poses.length)
    all.set(nodes)
    all.set(poses, nodes.length)
    this.nodes = this.send(this.nodes, all)
    this.riders = { poses, keys: M?.keys ?? 0 } as RayGround["riders"]
    this.moves = copies.some((c) => c.moment >= 0)
    this.copies = copies
    if (copies.length > this.treeRoom) {
      this.tree.destroy()
      this.treeRoom = Math.ceil(copies.length * 1.25)
      this.tree = d.createTree(this.treeRoom)
    }
    this.parts = this.send(this.parts, Uint32Array.from(parts))
    this.fresh = true
    // Lo que lleva un rato sin salir deja su sitio
    for (const [key, m] of this.meshes) if (stale(m, this.turn)) (this.drop(m), this.meshes.delete(key))
  }
  /** Las posturas de lo que se mueve entero (siempre el mismo objeto en un fotograma: motion.ts guarda lo ya calculado por él). */
  private riders: Parameters<typeof poseNow>[0] = { poses: new Float64Array(0), keys: 0 } as RayGround["riders"]
  /** ¿Falta levantar el árbol con lo de este fotograma? */
  private fresh = true

  /** Sube unos datos que cambian en cada fotograma, al mismo búfer si caben. */
  private send(to: RemoteBuffer, data: Float32Array | Uint32Array): RemoteBuffer {
    let b = to
    if (b.size < data.byteLength) {
      to.destroy()
      b = this.device.createBuffer({ size: Math.ceil((data.byteLength * 1.25) / 16) * 16, usage: U.STORAGE | U.COPY_DST })
    }
    if (data.byteLength) this.device.queue.writeBuffer(b, 0, data)
    return b
  }

  /** Prepara lo que se deforma: sube una vez cada malla en reposo con sus huesos y, en cada fotograma, las matrices. */
  private async bodies(gpu: Gpu, list: { f: Figure; index: number }[], parts: number[], copies: RayGround["copies"]): Promise<void> {
    const before = [parts.length, copies.length]
    // Con todos quietos basta con ponerlos una vez
    const { device: d } = this, live = list.some(({ f }) => f.soft!.frames > 1), key = list.map(({ f, index }) => `${index}:${idOf(calm(f).corner)}:${f.clear.join("")}:${f.soft!.pose(0).o.skin ? idOf((skinOf(f.soft!.pose(0).o) ?? f.soft!.pose(0).o.skin!).w) : 0}`).join("|") + (live ? " vivo" : "")
    if (this.flesh && this.flesh.key !== key) this.undress()
    if (!list.length) return
    if (!this.flesh) {
      if (coming.size) await Promise.all(coming)
      const count = list.reduce((n, { f }) => n + calm(f).vert.length, 0), tris = list.reduce((n, { f }) => n + f.tri.triFace.length, 0)
      const times = live ? Math.max(this.least, Math.min(MOMENTS, Math.floor(this.budget / tris))) : 1
      this.moments = live ? times : MOMENTS
      for (const [shelf, n] of [[this.verts, count * times], [this.rests, count], [this.skins, count], [this.tilts, count], [this.corners, tris], [this.marks, tris]] as const) shelf.reserve(n)
      this.soft = { from: this.verts.take(count * times), each: count, times }
      const rest = this.rests.take(count), skins = this.skins.take(count), tilts = this.tilts.take(count), S = new Uint32Array(count * 4), tilt = new Uint32Array(count * 4), all: Soft[] = []
      let at = 0, bone = 0
      list.forEach(({ f, index }) => {
        const tri = calm(f), bones = this.bind(f, tri, S, tilt, at, bone), mesh = this.triangles("", { ...f, tri }, this.soft.from + at)
        this.rests.put(rest + at, vertsOf(tri, tri))
        all.push({ index, mesh, tri, bones, at, bone, gestures: new Map(), sample: sampleOf(tri.P, (v) => S[(at + v) * 4] & 0xffff) })
        at += mesh.verts
        bone += bones.length
      })
      if (bone > 65535) throw new KultureError("unsupported", `Lo que se deforma lleva demasiados huesos para la tarjeta gráfica (${bone}).`)
      this.skins.put(skins, S)
      this.tilts.put(tilts, tilt)
      this.flesh = { key, list: all, blas: [], skins, tilts, count, rows: bone * 3, rest, loose: list.some(({ f }) => f.soft!.pose(0).o.kind === "particles") }
      const shapes = all.flatMap((s) => this.shape(s.mesh))
      for (let k = 0; k < times; k++) this.flesh.blas.push(d.createMesh({ bends: live, parts: shapes }))
    }
    const { scene } = this, F = this.flesh, frames = Math.max(...list.map(({ f }) => f.soft!.frames)), rows = new Float32Array(F.rows * 4 * frames), quiet = [F.rest, F.rest] as const
    // Todos van en un encargo; detrás, los que necesitan algo suyo: un gesto (otra malla en reposo), estar reflejado o no verse
    const jobs: Job[] = [{ at: 0, count: F.count, rests: quiet, flip: false, gone: false }], data = parts.length / 2
    list.forEach(({ f }, i) => {
      const s = F.list[i], used = new Set<TriBuffers>(), at = (tri: TriBuffers): number => {
        if (tri === s.tri) return F.rest + s.at
        used.add(tri)
        let a = s.gestures.get(tri)
        if (a === undefined) s.gestures.set(tri, (a = this.rests.take(s.mesh.verts))), this.rests.put(a, vertsOf(tri, s.tri))
        return a
      }
      let flip = false
      const rests: [number, number] = [0, 0]
      for (let k = 0; k < frames; k++) {
        const { o, world } = f.soft!.pose(Math.min(k, f.soft!.frames - 1))
        this.matrices(o, world, s.bones, rows, (k * F.rows + s.bone * 3) * 4)
        if (!k) flip = m4.det3(world) < 0
        // Rehacer una cara con su gesto es lo que más cuesta aquí: basta con el principio y el final
        if (!k) rests[0] = at(restTriangles(o))
        if (k === frames - 1) rests[1] = k && f.soft!.frames > 1 ? at(restTriangles(o)) : rests[0]
      }
      if (f.away || flip || rests.some((r) => r !== F.rest + s.at)) jobs.push({ at: s.at, count: s.mesh.verts, rests, flip, gone: f.away })
      if (s.mesh.order) this.mixed.set(s.index, s.mesh.order)
      this.spots[s.index] = { first: s.mesh.first, vert: this.soft.from + s.at, rest: at(f.rest ?? f.tri) + 1 }
      for (const [tri, a] of s.gestures) if (!used.has(tri)) (this.rests.give(a, s.mesh.verts), s.gestures.delete(tri))
      for (const b of this.bands(s.mesh)) parts.push(b.first, s.index)
    })
    if (live) for (const { sample } of F.list) this.reach = Math.max(this.reach, reachOf(scene.camera, scene.width, sample, rows, F.rows / 3, frames))
    // Si va tan deprisa que con esos instantes se verían copias sueltas, se rehace con más
    const need = live ? fanOf(this.reach, USUAL, WHIP) : 1
    if (need > this.soft.times) {
      this.least = need
      this.undress()
      parts.length = before[0]
      copies.length = before[1]
      return this.bodies(gpu, list, parts, copies)
    }
    this.bones = this.send(this.bones, rows)
    this.jobs = { frames, list: jobs }
    for (let k = 0; k < this.soft.times; k++) copies.push({ mesh: F.blas[k], at: HERE, pose: -1, data, moment: live ? k : -1, mask: 255 })
    this.skin ??= await this.skinner(gpu)
  }
  private jobs: { frames: number; list: Job[] } = { frames: 1, list: [] }
  /** Suelta lo que se deformaba. */
  private undress(): void {
    const F = this.flesh!
    for (const s of F.list) {
      this.drop({ ...s.mesh, vert: -1, rest: -1 })
      for (const a of s.gestures.values()) this.rests.give(a, s.mesh.verts)
    }
    for (const b of F.blas) b.destroy()
    this.verts.give(this.soft.from, this.soft.each * this.soft.times)
    this.rests.give(F.rest, F.count)
    this.skins.give(F.skins, F.count)
    this.tilts.give(F.tilts, F.count)
    this.flesh = null
    this.soft = { from: 0, each: 0, times: 1 }
    this.moments = MOMENTS
  }
  /** Qué huesos mueven cada vértice (y cuánto), con los de esta malla numerados seguidos a partir de `first`, y las cuestas de sus pesos (`tilt`). Devuelve cuáles son (−1: ninguno, va con el objeto). */
  private bind(f: Figure, tri: TriBuffers, out: Uint32Array, tilt: Uint32Array, at: number, first: number): Int32Array {
    const { o: body } = f.soft!.pose(0), sk = skinOf(body), V = tri.vert
    // El número de cada hueso, según van saliendo (0: aún no; el −1, que es «va con el objeto», en el primer sitio)
    const used: number[] = []
    let seat = new Int32Array(256)
    const num = (b: number): number => {
      if (b + 1 >= seat.length) { const more = new Int32Array(2 * b + 2); more.set(seat); seat = more }
      return first - 1 + (seat[b + 1] ||= used.push(b))
    }
    if (!sk) {
      const q = num(-1)
      for (let u = 0, o = at * 4; u < V.length; u++, o += 4) out[o] = q
      return Int32Array.from(used)
    }
    const { w, idx } = sk, B = new Int32Array(4), W = new Float64Array(4), slopes = tiltOf(body, tri), { at: seats, bone, tilt: lean } = slopes ?? { at: null, bone: new Uint16Array(0), tilt: new Uint32Array(0) }
    for (let u = 0, o = at * 4; u < V.length; u++, o += 4) {
      let n = 0
      // Los que pesan, de más a menos, y a igual peso en su orden
      for (let j = V[u] * 4, end = j + 4; j < end; j++) {
        const x = w[j]
        if (!(x > 0)) continue
        let k = n++
        for (; k > 0 && W[k - 1] < x; k--) (W[k] = W[k - 1]), (B[k] = B[k - 1])
        W[k] = x
        B[k] = idx[j]
      }
      if (!n) (n = 1), (B[0] = -1)
      const r = seats ? seats[u] : -1
      let m = n
      if (r >= 0) {
        // Y los de sus vecinas, que ahí todavía no pesan pero empiezan a hacerlo. Los suyos van en el mismo orden
        const from = r * 4
        for (; m < 4 && bone[from + m] !== NO_BONE; m++) B[m] = bone[from + m]
        tilt[o] = lean[from]
        tilt[o + 1] = lean[from + 1]
        tilt[o + 2] = lean[from + 2]
        tilt[o + 3] = lean[from + 3]
      }
      out[o] = num(B[0]) | (m > 1 ? num(B[1]) << 16 : 0)
      out[o + 1] = (m > 2 ? num(B[2]) : 0) | (m > 3 ? num(B[3]) << 16 : 0)
      out[o + 2] = (n > 1 ? Math.round(W[1] * 65535) << 16 : 0) | (r >= 0 ? 1 : 0)
      out[o + 3] = (n > 2 ? Math.round(W[2] * 65535) : 0) | (n > 3 ? Math.round(W[3] * 65535) << 16 : 0)
    }
    return Int32Array.from(used)
  }
  /** Una matriz por hueso, ya con el vínculo y el sitio del objeto (W · B⁻¹ · M · B), por filas. */
  private matrices(o: Parameters<typeof skinOf>[0], W: Mat4, bones: Int32Array, out: Float32Array, at: number): void {
    const sk = skinOf(o), B = sk?.bind as Mat4 | undefined, WB = sk?.mats ? m4.mul(W, m4.invert(B!)) : W
    bones.forEach((b, i) => flat(b < 0 || !sk?.mats ? W : m4.mul(m4.mul(WB, sk.mats.subarray(b * 16, b * 16 + 16) as unknown as Mat4), B!), out, at + i * 12))
  }
  private async skinner(gpu: Gpu): Promise<{ pipe: any; layout: any }> {
    const read = "read-only-storage", layout = this.device.createBindGroupLayout({ entries: [[0, "uniform"], [1, read], [2, read], [3, read], [4, "storage"], [5, read]].map(([binding, type]) => ({ binding: binding as number, buffer: { type: type as string } })) })
    return { layout, pipe: await compile(gpu, "piel", shaderText(["oct", "skin"]), "skin", this.device.createPipelineLayout({ bindGroupLayouts: [layout] })) }
  }

  /** Dónde están, ya sumados, los cantos de una máscara del objeto `i`; null si hay que sumarlos en cada punto. */
  edgesAt(i: number, n: EdgesNode, toTex: Mat4): { at: number; parts: number } | null {
    const f = this.scene.figures![i], tri = f.rest ?? f.tri
    return tri.triFace.length ? this.wear.grid(`${idOf(tri)} ${f.clear.join("")} ${idOf(n.field)}`, tri, this.spots[i], n, toTex, this.turn) : null
  }
  /** Dónde está aquí cada pieza de lo que brilla. */
  seatsOf({ at, tables, upTo }: Glow): GlowSeat[] {
    return Array.from(upTo, (_, k) => {
      const copy = at[k * GLOW_AT], table = tables[at[k * GLOW_AT + 1]], order = this.mixed.get(copy)
      return { copy, start: this.spots[copy].first, place: order ? placesOf(order, table) : table.tri }
    })
  }
  /** Suma los cantos que se hayan pedido, y suelta los que ya no pide nadie. */
  bake(gpu: Gpu): Promise<void> {
    this.wear.sweep((g) => stale(g, this.turn))
    return this.wear.bake(gpu, { verts: this.verts.buffer, corners: this.corners.buffer, rests: this.rests.buffer })
  }

  /** Levanta las mallas y el árbol con lo que se mueve puesto en los instantes de una tanda; lo demás, solo si ha cambiado. */
  build(times: readonly number[]): void {
    if (!this.fresh && !this.moves) return
    const { device: d, copies, flesh: F } = this, enc = d.createCommandEncoder(), todo: Rebuild[] = [], on = (k: number): boolean => k < times.length
    if (this.still && !this.still.built) {
      todo.push({ mesh: this.still.blas, places: this.still.places, parts: this.still.meshes.flatMap((m) => this.source(m)) })
      this.still.built = true
    }
    for (const m of this.meshes.values()) if (m.blas && !m.built) {
      todo.push({ mesh: m.blas, parts: this.source(m) })
      m.built = true
    }
    if (F && (this.fresh || this.soft.times > 1)) {
      this.dress(enc, times.slice(0, this.soft.times))
      // Con cada fotograma se rehacen todas (también las que sobran: el árbol no admite una malla sin hacer); de un instante a otro apenas cambian, y basta con ponerlas al día
      const bent = F.blas.flatMap((mesh, k) => (on(k) || this.fresh ? [{ mesh, parts: F.list.flatMap((s) => this.source(s.mesh, k * this.soft.each)) }] : []))
      // Lo que va suelto (partículas), siempre se rehace: puesto al día, la tarjeta lo recorre hasta doscientas veces más despacio, y 220.000 triángulos por ocho no tardan nada
      if (this.fresh || F.loose) todo.push(...bent)
      else enc.bend(bent)
    }
    copies.forEach((c, i) => {
      if (!this.fresh && c.moment < 0) return
      let { at } = c
      if (c.pose >= 0) at = this.rowsAt(c.pose, times[Math.min(c.moment, times.length - 1)])
      const one: Instance = { mesh: c.mesh, at, data: c.data, mask: c.moment < 0 ? (this.kinds ? c.mask : 255) : on(c.moment) ? 1 << c.moment : 0 }
      this.tree.place(i, [one])
    })
    if (this.fresh) for (let i = copies.length; i < this.treeRoom; i++) this.tree.clear(i)
    enc.build(todo, [this.tree])
    d.queue.submit([enc.finish()])
    this.leave()
    this.fresh = false
  }
  /** Pone lo que se deforma como está a mitad de la foto, en el sitio del primer instante. Lo siguiente que se trace lo vuelve a colocar. */
  halfway(): void {
    if (!this.flesh) return
    const enc = this.device.createCommandEncoder()
    this.dress(enc, [0.5])
    this.device.queue.submit([enc.finish()])
    this.leave()
  }
  /** Suelta los encargos que ya se han mandado. */
  private leave(): void {
    for (const b of this.passing) b.destroy()
    this.passing = []
  }
  /** Dónde está algo que se mueve entero en un instante. */
  private rowsAt(pose: number, time: number): Float64Array {
    setShutter(time)
    const m = poseNow(this.riders, pose).slice(pose * 24 + 12, pose * 24 + 24)
    setShutter(0.5)
    return m
  }
  /** Encarga colocar los vértices de lo que se deforma en cada instante. */
  private dress(enc: any, times: readonly number[]): void {
    const F = this.flesh!, { frames, list } = this.jobs, { device: d, skin } = this, last = frames - 1
    const spans = times.map((t) => {
      const x = t * last, k = Math.min(Math.floor(x), Math.max(0, last - 1))
      return [k, Math.min(k + 1, last), last ? x - k : 0]
    })
    const p = enc.beginComputePass()
    p.setPipeline(skin!.pipe)
    for (const { at, count, rests, flip, gone } of list) {
      const u = new Uint32Array(44), f = new Float32Array(u.buffer)
      u.set([count, F.skins + at, this.soft.from + at, this.soft.each, F.rows, times.length, gone ? GONE : 0, flip ? 1 : 0])
      spans.forEach(([a, b, x], k) => f.set([a, b, x], 8 + k * 4))
      u.set([...rests, Math.max(1, last), F.tilts + at], 40)
      const job = d.createBuffer({ size: u.byteLength, usage: U.UNIFORM | U.COPY_DST })
      d.queue.writeBuffer(job, 0, u)
      this.passing.push(job)
      p.setBindGroup(0, d.createBindGroup({ layout: skin!.layout, entries: [job, this.rests.buffer, this.skins.buffer, this.bones, this.verts.buffer, this.tilts.buffer].map((buffer, binding) => ({ binding, resource: { buffer } })) }))
      const n = Math.ceil(count / 64), wide = Math.min(n, 32768)
      p.dispatchWorkgroups(wide, Math.ceil(n / wide), times.length)
    }
    p.end()
  }

  destroy(): void {
    for (const m of this.meshes.values()) m.blas?.destroy()
    for (const b of this.flesh?.blas ?? []) b.destroy()
    this.still?.blas.destroy()
    this.still?.places.destroy()
    this.tree.destroy()
    for (const s of [this.marks, this.corners, this.verts, this.rests, this.skins, this.tilts, this.wear]) s.destroy()
    for (const b of new Set([this.nodes, this.parts, this.bones])) b.destroy()
  }
}
/** Los triángulos de algo que se deforma sin ningún gesto: son los mismos en todos los fotogramas, y con gesto, cada vez otros. */
const calm = (f: Figure): TriBuffers => (f.rest && f.rest.corner.length === f.tri.corner.length ? f.rest : f.tri)

const sat = new WeakMap<TriBuffers, { world: Mat4; tri: TriBuffers }>()
/** Algo aplastado del todo no tiene matriz de vuelta, y así no puede ir en el árbol: se coloca aquí y pasa a estar en su sitio. */
function settled(f: Figure): Figure {
  if (f.soft || f.at || !flattened(f.world)) return f
  let s = sat.get(f.tri)
  if (!s || s.world.some((v, i) => v !== f.world[i])) {
    const { P, N } = f.tri, n = m4.normalMatrix(f.world), Q = new Float32Array(P.length), O = new Float32Array(N.length)
    for (let i = 0; i < P.length; i += 3) {
      const p = m4.point(f.world, [P[i], P[i + 1], P[i + 2]]), q = m4.dir(n, [N[i], N[i + 1], N[i + 2]]), l = Math.hypot(...q) || 1
      for (let k = 0; k < 3; k++) (Q[i + k] = p[k]), (O[i + k] = q[k] / l)
    }
    sat.set(f.tri, (s = { world: f.world, tri: f.tri.moved(Q, O) }))
  }
  return { ...f, tri: s.tri, world: m4.identity(), apart: false }
}
const HERE = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0]
const rowsOf = (w: Mat4): number[] => [0, 1, 2].flatMap((r) => [w[r], w[4 + r], w[8 + r], w[12 + r]])
/** Un sitio que no es ninguno (NaN): la tarjeta no pone en el árbol un triángulo que esté ahí. */
const GONE = 0x7fc00000

/** La geometría de cada vídeo en marcha se queda en la tarjeta de un fotograma al siguiente. */
const onCard = new WeakMap<Stage, { gpu: Gpu; ground: RayGround }>()
export async function rayGround(gpu: Gpu, scene: PackedScene): Promise<{ ground: RayGround; kept: boolean }> {
  const { stage } = scene
  let had = stage && onCard.get(stage)
  if (had && had.gpu !== gpu) (had.ground.destroy(), (had = undefined))
  const ground = had?.ground ?? new RayGround(gpu)
  if (stage && !had) {
    if (!onCard.has(stage)) stage.onClose(() => onCard.get(stage)?.ground.destroy())
    onCard.set(stage, { gpu, ground })
  }
  try {
    await ground.update(gpu, scene)
  } catch (e) {
    if (stage) onCard.delete(stage)
    ground.destroy()
    throw e
  }
  return { ground, kept: !!stage }
}
