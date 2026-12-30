// La tarjeta gráfica en un proceso aparte (native/), con la misma forma que el dispositivo de WebGPU: el trazador, el filtro de ruido y lo demás no
// saben con cuál de los dos hablan. Allí las órdenes se hacen con Vulkan, que sabe trazar rayos con las unidades que la tarjeta trae para eso, y si
// la tarjeta se cae, se cae ese proceso y no Kulture.
//
// Las órdenes van en binario por una tubería que Node abre como un archivo. Escribir en ella es escribir y ya está: lo que se manda se puede cambiar
// al momento siguiente, no se copia por el camino y, si allí van atrasados, se espera. Lo que hay detrás de cada número lo lee native/src/orders.rs.
//
// Solo está lo que Kulture usa: búferes y sombreadores de cálculo. Lo de más es para trazar rayos: mallas (createMesh), árboles de copias
// (createTree), `build` en el codificador y { accelerationStructure: {} } en el reparto de un grupo.

import { type ChildProcess, spawn } from "node:child_process"
import { randomUUID } from "node:crypto"
import { closeSync, constants, openSync, readSync, writeSync } from "node:fs"

const OP = { BUFFER: 1, DROP: 2, WRITE: 3, SHADER: 4, LAYOUT: 5, PIPELINE_LAYOUT: 6, PIPELINE: 7, GROUP: 8, QUERIES: 9, SUBMIT: 10, READ: 11, IDLE: 12, BLAS: 13, TLAS: 14, PLACE: 15, REPORT: 16, PIPELINE_GROUP: 17, ROUNDS: 18, ROUNDED: 19 } as const
const SAY = { HELLO: 1, DONE: 2, FAILED: 3, DATA: 4, WAITING: 5, ERROR: 6, LOST: 7 } as const
/** Las constantes de WebGPU, y las dos que hacen falta para trazar. */
export const USAGE = { MAP_READ: 1, COPY_SRC: 4, COPY_DST: 8, UNIFORM: 64, STORAGE: 128, INDIRECT: 256, QUERY_RESOLVE: 512, BLAS_INPUT: 1024 }
/** Hasta aquí, lo que se sube va con las demás órdenes; a partir de aquí, directo de su sitio a la tubería. */
const SMALL = 32 << 10
/** Cuánto se escribe o se lee de una vez. */
const BITE = 8 << 20
const HIGH = 2 ** 32

/** Palabras de 32 bits que se van juntando. */
class Words {
  u = new Uint32Array(1 << 10)
  f = new Float32Array(this.u.buffer)
  n = 0
  room(k: number): number {
    const at = this.n
    this.n += k
    if (this.n > this.u.length) {
      const u = new Uint32Array(Math.max(this.n, this.u.length * 2))
      u.set(this.u.subarray(0, at))
      this.u = u
      this.f = new Float32Array(u.buffer)
    }
    return at
  }
  put(...v: number[]): this {
    const at = this.room(v.length)
    for (let i = 0; i < v.length; i++) this.u[at + i] = v[i]
    return this
  }
  real(v: number): this {
    const at = this.room(1)
    this.f[at] = v
    return this
  }
  long(v: number): this {
    return this.put(v % HIGH, Math.floor(v / HIGH))
  }
  bytes(b: Uint8Array): this {
    const at = this.room(Math.ceil(b.byteLength / 4))
    if (b.byteLength & 3) this.u[this.n - 1] = 0
    new Uint8Array(this.u.buffer, at * 4, b.byteLength).set(b)
    return this
  }
  text(s: string): this {
    const b = Buffer.from(s, "utf8")
    return this.put(b.byteLength).bytes(b)
  }
}
const real = new Float64Array(1), realBits = new Uint32Array(real.buffer)

/** Algo que vive en el otro proceso. */
abstract class Thing {
  readonly id: number
  protected readonly on: RemoteDevice
  constructor(on: RemoteDevice) {
    this.on = on
    this.id = on.next()
  }
}

export class RemoteBuffer extends Thing {
  readonly size: number
  readonly usage: number
  /** Los trozos abiertos para escribir, si nació abierto. */
  private open: { at: number; room: ArrayBuffer }[] | null
  private got: ArrayBuffer | null = null
  private gone = false
  constructor(on: RemoteDevice, { size, usage, mappedAtCreation }: { size: number; usage: number; mappedAtCreation?: boolean }) {
    super(on)
    this.size = size
    this.usage = usage
    this.open = mappedAtCreation ? [] : null
    on.order(OP.BUFFER, (w) => w.put(this.id, usage).long(size))
  }
  getMappedRange(offset = 0, size = this.size - offset): ArrayBuffer {
    if (this.got) return offset === 0 && size === this.got.byteLength ? this.got : this.got.slice(offset, offset + size)
    if (!this.open) throw new Error("Ese búfer no está abierto.")
    const room = new ArrayBuffer(size)
    this.open.push({ at: offset, room })
    return room
  }
  async mapAsync(_mode: number, offset = 0, size = this.size - offset): Promise<void> {
    this.got = await this.on.read(this, offset, size)
  }
  unmap(): void {
    if (this.open) for (const { at, room } of this.open) this.on.queue.writeBuffer(this, at, room)
    this.open = this.got = null
  }
  destroy(): void {
    if (this.gone) return
    this.gone = true
    this.open = this.got = null
    this.on.drop(OP.BUFFER, this.id)
  }
}

/** Una malla para trazar rayos: tandas de triángulos, cada una con sus esquinas (y sus índices, si los lleva). */
export type MeshPart = { corners: number; indices?: number; opaque: boolean }
export class RemoteMesh extends Thing {
  readonly placed: boolean
  /** `placed`: cada tanda lleva una matriz que la pone en su sitio. `bends`: se va a poner al día con sus esquinas en otro sitio (bend). */
  constructor(on: RemoteDevice, { placed, bends, parts }: { placed?: boolean; bends?: boolean; parts: readonly MeshPart[] }) {
    super(on)
    this.placed = !!placed
    on.order(OP.BLAS, (w) => {
      w.put(this.id, placed ? 1 : 0, bends ? 1 : 0)
      for (const p of parts) w.put(p.corners, p.indices ?? 0, p.opaque ? 1 : 0)
    })
  }
  destroy(): void {
    this.on.drop(OP.BLAS, this.id)
  }
}
/** Una copia de una malla: dónde está (3 filas de 4), qué número la distingue y qué rayos la ven. */
export type Instance = { mesh: RemoteMesh; at: ArrayLike<number>; data: number; mask: number }
/** El árbol de todas las copias. */
export class RemoteTree extends Thing {
  constructor(on: RemoteDevice, max: number) {
    super(on)
    on.order(OP.TLAS, (w) => w.put(this.id, max))
  }
  /** Pone copias a partir de la número `first`. Cuenta al rehacer el árbol (`build`). */
  place(first: number, all: readonly Instance[]): void {
    this.on.order(OP.PLACE, (w) => {
      w.put(this.id, first)
      for (const { mesh, at, data, mask } of all) {
        w.put(mesh.id, data, mask)
        const o = w.room(12)
        for (let i = 0; i < 12; i++) w.f[o + i] = at[i]
      }
    })
  }
  /** Deja vacío un sitio. */
  clear(i: number): void {
    this.on.order(OP.PLACE, (w) => (w.put(this.id, i, 0, 0, 0), w.u.fill(0, w.room(12), w.n)))
  }
  destroy(): void {
    this.on.drop(OP.TLAS, this.id)
  }
}
/** Rehacer una malla: de qué búfer salen las esquinas de cada tanda y, si los lleva, sus índices; y las matrices de todas (3 filas de 4), si es de las `placed`. */
export type Rebuild = { mesh: RemoteMesh; places?: RemoteBuffer; parts: readonly { corners: RemoteBuffer; first?: number; stride?: number; indices?: RemoteBuffer; from?: number }[] }

class RemoteQueries extends Thing {
  readonly count: number
  constructor(on: RemoteDevice, count: number) {
    super(on)
    this.count = count
    on.order(OP.QUERIES, (w) => w.put(this.id, count))
  }
  destroy(): void {
    this.on.drop(OP.QUERIES, this.id)
  }
}
/** Sombreadores, repartos, grupos y programas: en WebGPU se sueltan solos, cuando nadie los recuerda. */
class Named extends Thing {
  constructor(on: RemoteDevice, kind: number) {
    super(on)
    on.forgets(this, kind)
  }
}
class RemotePipeline extends Named {
  constructor(on: RemoteDevice) {
    super(on, OP.PIPELINE)
  }
  /** El reparto que se ha hecho él solo, si se pidió con `layout: "auto"`. */
  getBindGroupLayout(index: number): Named {
    const l = new Named(this.on, OP.LAYOUT)
    this.on.order(OP.PIPELINE_GROUP, (w) => w.put(l.id, this.id, index))
    return l
  }
}
type Said = { type: "error" | "warning" | "info"; lineNum: number; linePos: number; message: string }
class RemoteShader extends Named {
  private readonly said: Promise<Said[]>
  constructor(on: RemoteDevice, code: string) {
    super(on, OP.SHADER)
    this.said = on.ask(OP.SHADER, (w, reply) => w.put(this.id, reply, on.checks ? 1 : 0).text(code)).then((b) => Buffer.from(b).toString("utf8").split("\0").filter(Boolean).map((m) => {
      const [, kind, line, pos, message] = /^([EWI])(\d+):(\d+):([^]*)$/.exec(m)!, shown = /wgsl:(\d+):(\d+)/.exec(message)
      // El sitio que enseña el mensaje es más fino que el que dice traer
      return { type: kind === "E" ? "error" : kind === "W" ? "warning" : "info", lineNum: Number(shown?.[1] ?? line), linePos: Number(shown?.[2] ?? pos), message }
    }))
    this.said.catch(() => {})
  }
  async getCompilationInfo(): Promise<{ messages: Said[] }> {
    return { messages: await this.said }
  }
}

type Marks = { querySet: RemoteQueries; beginningOfPassWriteIndex?: number; endOfPassWriteIndex?: number }
class RemotePass {
  private readonly w: Words
  constructor(w: Words, marks?: Marks) {
    this.w = w
    w.put(1, marks?.querySet.id ?? 0, marks?.beginningOfPassWriteIndex ?? 0xffffffff, marks?.endOfPassWriteIndex ?? 0xffffffff)
  }
  setPipeline(p: Thing): void {
    this.w.put(2, p.id)
  }
  setBindGroup(i: number, g: Thing): void {
    this.w.put(3, i, g.id)
  }
  dispatchWorkgroups(x: number, y = 1, z = 1): void {
    this.w.put(4, x, y, z)
  }
  dispatchWorkgroupsIndirect(b: RemoteBuffer, offset: number): void {
    this.w.put(5, b.id).long(offset)
  }
  /** Una marca de tiempo entre orden y orden. */
  writeTimestamp(q: RemoteQueries, index: number): void {
    this.w.put(12, q.id, index)
  }
  end(): void {
    this.w.put(6)
  }
}
class RemoteEncoder {
  private readonly w = new Words()
  beginComputePass(d?: { timestampWrites?: Marks }): RemotePass {
    return new RemotePass(this.w, d?.timestampWrites)
  }
  copyBufferToBuffer(a: RemoteBuffer, from: number, b: RemoteBuffer, to: number, size: number): void {
    this.w.put(7, a.id).long(from).put(b.id).long(to).long(size)
  }
  clearBuffer(b: RemoteBuffer, from = 0, size = b.size - from): void {
    this.w.put(8, b.id).long(from).long(size)
  }
  resolveQuerySet(q: RemoteQueries, first: number, count: number, b: RemoteBuffer, at: number): void {
    this.w.put(9, q.id, first, count, b.id).long(at)
  }
  /** Pone al día mallas ya hechas (con `bends`) cuyas esquinas han cambiado de sitio. Mucho más barato que rehacerlas; cuanto más cambien, peor se recorren. */
  bend(meshes: readonly Rebuild[]): void {
    const { w } = this
    w.put(13, meshes.length)
    for (const { mesh, parts } of meshes) {
      w.put(mesh.id, parts.length)
      for (const p of parts) w.put(p.corners.id, p.first ?? 0, p.stride ?? 12, p.indices!.id, p.from ?? 0)
    }
  }
  /** Rehace mallas y, después, los árboles que las usan. */
  build(meshes: readonly Rebuild[], trees: readonly RemoteTree[]): void {
    const { w } = this
    w.put(10, meshes.length)
    for (const { mesh, places, parts } of meshes) {
      w.put(mesh.id)
      if (mesh.placed) w.put(places!.id)
      for (const p of parts) w.put(p.corners.id, p.first ?? 0, p.stride ?? 12, p.indices?.id ?? 0, p.from ?? 0)
    }
    w.put(trees.length, ...trees.map((t) => t.id))
  }
  /** Una marca de tiempo entre pasadas. */
  writeTimestamp(q: RemoteQueries, index: number): void {
    this.w.put(11, q.id, index)
  }
  finish(): Words {
    return this.w
  }
}

/** Una tarea de una tanda: con qué número se la conoce, su programa, sus búferes y cuánto mide (o dónde lo dice). */
export type Step = { tag: number; pipe: Thing; group: Thing; size: readonly [x: number, y: number, z: number] | { from: RemoteBuffer; at: number } }
/**
 * Unas tareas que se repiten hasta que no quede trabajo. `order`: de qué encargo es (de `turn()`), para poder dejarlo a medias; `scene`: con otra, se olvida lo que tardaba
 * cada tarea. En `counts` están, en los puestos `at`, cuántos caminos siguen, cuántas muestras faltan por empezar y cuántas vueltas van.
 */
export type Rounds = { order: number; scene: number; counts: RemoteBuffer; at: readonly [alive: number, left: number, turns: number]; /** Milisegundos por entrega, y tareas como mucho en una. */ target: number; most: number; /** Entregas sin que nada se mueva para darlo por atascado. */ stuck: number; first: readonly Step[]; turn: readonly Step[]; last: readonly Step[] }
/** Cómo ha ido: milisegundos de tarjeta por tarea, vueltas, entregas desde el principio, muestras que no se han llegado a empezar, y si se ha dejado a medias. */
export type Rounded = { ms: Record<string, number>; turns: number; orders: number; missing: number; cut: boolean }

export type About = { name: string; features: string[]; maxBufferSize: number; maxStorageBufferBindingSize: number; maxStorageBuffersPerShaderStage: number; maxComputeWorkgroupsPerDimension: number }

export class RemoteDevice {
  /** Los sombreadores, con comprobaciones de límites. */
  readonly checks: boolean
  readonly features: Set<string>
  readonly limits: About
  readonly lost: Promise<{ reason: string; message: string }>
  readonly queue: { writeBuffer: (b: RemoteBuffer, at: number, data: ArrayBufferLike | ArrayBufferView, from?: number, size?: number) => void; submit: (all: readonly Words[]) => void; onSubmittedWorkDone: () => Promise<void> }
  private readonly child: ChildProcess
  private readonly out: number
  private readonly back: number
  private ids = 0
  private readonly todo = new Words()
  private soon = false
  private readonly waiting = new Map<number, { yes: (b: ArrayBuffer) => void; no: (e: Error) => void }>()
  private readonly heard: ((e: { error: { message: string } }) => void)[] = []
  private dead: string | null = null
  private ended!: (why: { reason: string; message: string }) => void
  private readonly leaving = new FinalizationRegistry<readonly [kind: number, id: number]>(([kind, id]) => this.drop(kind, id))

  constructor(child: ChildProcess, about: About, out: number, back: number, checks: boolean) {
    this.child = child
    this.limits = about
    this.features = new Set(about.features)
    this.out = out
    this.back = back
    this.checks = checks
    this.lost = new Promise((go) => (this.ended = go))
    this.queue = {
      writeBuffer: (b, at, data, from = 0, size) => {
        const view = ArrayBuffer.isView(data) ? data : new Uint8Array(data), unit = (ArrayBuffer.isView(data) && (data as Uint8Array).BYTES_PER_ELEMENT) || 1, n = size === undefined ? view.byteLength - from * unit : size * unit
        if (!n) return
        const bytes = new Uint8Array(view.buffer as ArrayBuffer, view.byteOffset + from * unit, n)
        this.order(OP.WRITE, (w) => w.put(b.id).long(at).long(n))
        if (n <= SMALL) this.todo.bytes(bytes)
        else (this.flush(), this.push(bytes))
      },
      submit: (all) => {
        this.order(OP.SUBMIT, (w) => {
          for (const c of all) w.u.set(c.u.subarray(0, c.n), w.room(c.n))
        })
        this.flush()
      },
      onSubmittedWorkDone: async () => void (await this.ask(OP.IDLE, (w, reply) => w.put(reply))),
    }
  }

  // ---- lo que tiene un dispositivo de WebGPU
  createBuffer(d: { size: number; usage: number; mappedAtCreation?: boolean }): RemoteBuffer {
    return new RemoteBuffer(this, d)
  }
  createShaderModule({ code }: { code: string }): RemoteShader {
    return new RemoteShader(this, code)
  }
  createBindGroupLayout({ entries }: { entries: readonly { binding: number; buffer?: { type?: string }; accelerationStructure?: object }[] }): Named {
    const l = new Named(this, OP.LAYOUT), kinds: Record<string, number> = { uniform: 0, "read-only-storage": 1, storage: 2 }
    this.order(OP.LAYOUT, (w) => {
      w.put(l.id)
      for (const e of entries) w.put(e.binding, e.accelerationStructure ? 3 : kinds[e.buffer?.type ?? "uniform"])
    })
    return l
  }
  createPipelineLayout({ bindGroupLayouts }: { bindGroupLayouts: readonly Thing[] }): Named {
    const l = new Named(this, OP.PIPELINE_LAYOUT)
    this.order(OP.PIPELINE_LAYOUT, (w) => w.put(l.id, ...bindGroupLayouts.map((g) => g.id)))
    return l
  }
  createBindGroup({ layout, entries }: { layout: Thing; entries: readonly { binding: number; resource: RemoteTree | { buffer: RemoteBuffer; offset?: number; size?: number } }[] }): Named {
    const g = new Named(this, OP.GROUP)
    this.order(OP.GROUP, (w) => {
      w.put(g.id, layout.id)
      for (const { binding, resource: r } of entries) {
        if (r instanceof RemoteTree) w.put(binding, 1, r.id).long(0).long(0)
        else w.put(binding, 0, r.buffer.id).long(r.offset ?? 0).long(r.size ?? 0)
      }
    })
    return g
  }
  private pipeline({ layout, compute }: PipelineOrder, here: boolean): { p: RemotePipeline; ready: Promise<unknown> } {
    const p = new RemotePipeline(this), all = Object.entries(compute.constants ?? {})
    const ready = this.ask(OP.PIPELINE, (w, reply) => {
      w.put(p.id, reply, here ? 1 : 0, compute.module.id, layout === "auto" ? 0 : layout.id).text(compute.entryPoint).put(all.length)
      for (const [name, v] of all) {
        real[0] = Number(v)
        w.text(name).put(realBits[0], realBits[1])
      }
    })
    return { p, ready }
  }
  async createComputePipelineAsync(d: PipelineOrder): Promise<RemotePipeline> {
    const { p, ready } = this.pipeline(d, false)
    await ready
    return p
  }
  createComputePipeline(d: PipelineOrder): RemotePipeline {
    const { p, ready } = this.pipeline(d, true)
    ready.catch((e) => this.complain(e.message))
    return p
  }
  createQuerySet({ count }: { type: "timestamp"; count: number }): RemoteQueries {
    return new RemoteQueries(this, count)
  }
  createCommandEncoder(): RemoteEncoder {
    return new RemoteEncoder()
  }
  addEventListener(what: string, hear: (e: { error: { message: string } }) => void): void {
    if (what === "uncapturederror") this.heard.push(hear)
  }
  destroy(): void {
    this.die("destroyed", "se soltó la tarjeta gráfica")
  }

  // ---- lo que hace falta para trazar rayos
  createMesh(d: { placed?: boolean; bends?: boolean; parts: readonly MeshPart[] }): RemoteMesh {
    return new RemoteMesh(this, d)
  }
  createTree(max: number): RemoteTree {
    return new RemoteTree(this, max)
  }
  /** Encarga una tanda. Las da el otro proceso por su cuenta (native/src/rounds.rs), y lo que se le mande después va detrás: aquí se puede ir haciendo otra cosa. */
  rounds(b: Rounds): void {
    this.order(OP.ROUNDS, (w) => {
      w.put(b.order, b.scene, b.counts.id, ...b.at).real(b.target).put(b.most, b.stuck, this.features.has("timestamp-query") ? 1 : 0)
      for (const list of [b.first, b.turn, b.last]) {
        w.put(list.length)
        for (const { tag, pipe, group, size } of list) {
          w.put(tag, pipe.id, group.id)
          if ("from" in size) w.put(1, size.from.id).long(size.at)
          else w.put(0, ...size)
        }
      }
    })
    this.flush()
  }
  /** Espera a que acaben las encargadas. */
  async rounded(): Promise<Rounded> {
    return JSON.parse(Buffer.from(await this.ask(OP.ROUNDED, (w, reply) => w.put(reply))).toString())
  }
  /** Ese encargo ya no hace falta (hay que repetirlo hasta que conteste: solo recuerda el último). Va por otro lado: el otro proceso no lee la tubería mientras da vueltas. */
  unwant(order: number): void {
    if (!this.dead) this.child.stdin!.write(Uint32Array.of(order))
  }
  /** Lo que lleva gastado el otro proceso: memoria de la tarjeta (en uso, reservada y la que queda libre, si lo sabe), la suya, y milisegundos de procesador. */
  async usage(): Promise<{ used: number; held: number; free: number | null; cpuMs: number; rss: number; rssPeak: number }> {
    return JSON.parse(Buffer.from(await this.ask(OP.REPORT, (w, reply) => w.put(reply))).toString())
  }

  // ---- la tubería
  next(): number {
    return ++this.ids
  }
  order(op: number, write: (w: Words) => void): void {
    const w = this.todo, at = w.room(2)
    write(w)
    w.u[at] = op
    w.u[at + 1] = w.n - at - 2
    if (w.n > 1 << 16) this.flush()
    else if (!this.soon) {
      // Lo que no vaya seguido de una entrega (soltar memoria, sobre todo) sale igual, en cuanto haya un hueco
      this.soon = true
      setImmediate(() => {
        this.soon = false
        this.flush()
      })
    }
  }
  ask(op: number, write: (w: Words, reply: number) => void): Promise<ArrayBuffer> {
    if (this.dead) return Promise.reject(new Error(this.dead))
    const reply = this.next()
    return new Promise((yes, no) => {
      if (!this.waiting.size) (this.child.stdout as any).ref()
      this.waiting.set(reply, { yes, no })
      this.order(op, (w) => write(w, reply))
      this.flush()
    })
  }
  read(b: RemoteBuffer, from: number, size: number): Promise<ArrayBuffer> {
    return this.ask(OP.READ, (w, reply) => w.put(reply, b.id).long(from).long(size))
  }
  drop(kind: number, id: number): void {
    if (!this.dead) this.order(OP.DROP, (w) => w.put(kind, id))
  }
  forgets(what: object, kind: number): void {
    this.leaving.register(what, [kind, (what as Thing).id])
  }
  private flush(): void {
    const w = this.todo, { n } = w
    w.n = 0
    if (n) this.push(new Uint8Array(w.u.buffer, 0, n * 4))
  }
  private push(b: Uint8Array): void {
    if (this.dead) return
    try {
      for (let at = 0; at < b.byteLength; ) at += writeSync(this.out, b, at, Math.min(BITE, b.byteLength - at))
    } catch (e) {
      this.die("unknown", `el proceso de la tarjeta gráfica se ha cerrado (${(e as Error).message})`)
    }
  }
  private complain(message: string): void {
    for (const hear of this.heard) hear({ error: { message } })
  }
  /** Llega un aviso del otro proceso. */
  hear(what: number, id: number, body: Buffer): void {
    // En una línea: quien lo cuenta se queda con la primera
    if (what === SAY.ERROR) return this.complain(body.toString().trim().replace(/\s*\n\s*/g, " · "))
    if (what === SAY.LOST) return this.die("unknown", body.toString())
    let got: ArrayBuffer
    if (what === SAY.WAITING) {
      const size = body.readUInt32LE(0), all = new Uint8Array((got = new ArrayBuffer(size)))
      // Ya está esperando en la tubería: hay que recogerlo aunque nadie lo quiera ya
      for (let at = 0; at < size; ) {
        const k = readSync(this.back, all, at, Math.min(BITE, size - at), null)
        if (!k) return this.die("unknown", "el proceso de la tarjeta gráfica se ha cerrado a medias")
        at += k
      }
    } else got = body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength) as ArrayBuffer
    const w = this.waiting.get(id)
    if (!w) return
    this.waiting.delete(id)
    if (!this.waiting.size) (this.child.stdout as any).unref()
    if (what === SAY.FAILED) w.no(new Error(body.toString()))
    else w.yes(got)
  }
  die(reason: string, message: string): void {
    if (this.dead) return
    this.dead = message
    for (const w of this.waiting.values()) w.no(new Error(message))
    this.waiting.clear()
    for (const fd of [this.out, this.back]) try { closeSync(fd) } catch {}
    this.child.stdin?.destroy()
    ;(this.child.stdout as any).unref()
    // Con la tubería cerrada se va solo; si está atascado en la tarjeta, no
    setTimeout(() => this.child.exitCode === null && this.child.kill(), 1500).unref()
    this.ended({ reason, message })
  }
}
type PipelineOrder = { layout: Thing | "auto"; compute: { module: Thing; entryPoint: string; constants?: Record<string, number> } }

/** Lanza el proceso y abre la tarjeta en él. Lanza un error con el motivo si no puede. `turns`: ver card.rs. */
export async function openRemote(exe: string, checks = false, turns: readonly [card: number, queue: number] = [1, 0]): Promise<RemoteDevice> {
  const name = `\\\\.\\pipe\\kulture-${process.pid}-${randomUUID()}`, child = spawn(exe, [`${name}-i`, `${name}-v`, ...turns.map(String)], { stdio: ["pipe", "pipe", "pipe"], windowsHide: true })
  let device: RemoteDevice | null = null, told = "", room: Buffer = Buffer.alloc(0)
  child.stderr!.on("data", (b: Buffer) => (told = (told + b).slice(-2000)))
  child.stdin!.on("error", () => {})
  try {
    const about = await new Promise<About>((go, no) => {
      const late = setTimeout(() => no(new Error("no contesta")), 30_000)
      child.once("error", no)
      child.once("exit", (code) => no(new Error(told.trim() || `se cerró con el código ${code}`)))
      child.stdout!.on("data", (b: Buffer) => {
        room = room.length ? Buffer.concat([room, b]) : b
        while (room.length >= 12) {
          const what = room.readUInt32LE(0), id = room.readUInt32LE(4), n = room.readUInt32LE(8)
          if (room.length < 12 + n) break
          const body = room.subarray(12, 12 + n)
          room = room.subarray(12 + n)
          if (what === SAY.HELLO) (clearTimeout(late), go(JSON.parse(body.toString())))
          else if (!device) no(new Error(body.toString()))
          else device.hear(what, id, body)
        }
      })
    })
    const [out, back] = ["-i", "-v"].map((k) => openSync(name + k, constants.O_RDWR))
    device = new RemoteDevice(child, about, out, back, checks)
    child.once("exit", (code) => device!.die("unknown", `el proceso de la tarjeta gráfica se cerró (${told.trim().split("\n").at(-1) || `código ${code}`})`))
    // Que esté abierto no impide que Node termine: solo cuando se le espera
    child.unref()
    for (const s of [child.stdin, child.stdout, child.stderr]) (s as any).unref()
    return device
  } catch (e) {
    child.kill()
    throw e
  }
}
