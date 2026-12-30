// El trazador por oleadas (wave.wgsl) con las unidades de trazado de la tarjeta: muchos caminos a la vez, y cada tarea en su sombreador. Hace lo mismo
// que el de un solo sombreador (turn.wgsl), con las mismas cuentas y los mismos números de muestreo; tracer.ts lo usa cuando la tarjeta puede.
//
// Las vueltas son todas iguales, así que se encargan sin saber cuántos caminos quedan: cuando no queda ninguno, no hacen nada. Las da el proceso de la
// tarjeta por su cuenta (native/src/rounds.rs), tanda tras tanda, y aquí mientras se puede ir montando el fotograma siguiente.

import type { Needs, PackedScene } from "../render/types.ts"
import { LIGHT_STRIDE } from "../render/lights.ts"
import { KultureError } from "../core/errors.ts"
import type { Gpu } from "./device.ts"
import { MOMENTS, type RayGround } from "./rays.ts"
import { strange } from "../render/lens.ts"
import { fanOf } from "./reach.ts"
import type { RemoteBuffer, RemoteDevice, Step } from "./remote.ts"
import { type Geometry, compile, shaderText } from "./shaders.ts"

/** Qué se apunta de más: las partes de la luz (passes.wgsl) o lo que pone cada grupo de luces (groups.wgsl). */
type Apart = "passes" | "groups" | null
const FILES = (near: boolean, parts: Apart) => ["oct", "lens", "scene", "sampler", "photo", "texture", "bsdf", "motion", "mesh", near ? "lamps-near" : "lamps", "lights", "face", "rays", "haze", "emitters", "strike", "path", "wave", ...(parts === "passes" ? ["passes", "wave-passes"] : [parts ?? "passes-none", "wave-passes-none"])]
const source = (near: boolean, parts: Apart = null): string => `enable wgpu_ray_query;\n${shaderText(FILES(near, parts))}`
/** Luces que caben en el búfer uniforme, por instante (LAMP_SET en lamps-near.wgsl). */
const LAMPS = 64
/** Una vuelta, y dónde está en `sizes` lo que mide cada tarea (null: es solo pasar cuentas). */
const TURN = [["birth", 64], ["tallyBirth", null], ["near", 0], ["peek", 0], ["tallyPaint", null], ["paint", 16], ["turn", 0], ["tallyTurn", null], ["shadow", 32], ["retire", 48], ["tallyRetire", null]] as const
const KERNELS = ["clear", ...TURN.map(([k]) => k), "settle"] as const
type Kernel = (typeof KERNELS)[number]
/** Vectores por camino en `paths` (E_… en wave.wgsl): los de siempre y lo que añaden un vídeo que se limpia con los fotogramas de alrededor, el suelo invisible, el fondo en la película y el aire. Y en `painted`. */
const PATH = 22, REEL = 3, FLOOR = 4, BACK = 1, SEEN = 2, AIR = 3, APART = 7, WORN = 10
/** Las tareas a las que les importa que la imagen vaya por partes: las demás son las de siempre. */
const PARTED: ReadonlySet<Kernel> = new Set(["birth", "near", "turn", "shadow"])
/** Caminos a la vez, como mucho: una imagen mayor va por franjas. Con el doble se tarda algo menos, y ocupan trescientos megas más de tarjeta. */
const SEATS = 540_000
/** Lo que dura una entrega, en milisegundos, y cuántas tareas lleva como mucho. */
const TARGET = 12, STEPS = 110
const COUNTS = 12, ALIVE = 0, LEFT = 7, TURNS = 6
/** En las muestras de más de un vídeo: entre cuántos instantes se reparten, y en cuántas tandas como mucho. */
const INSTANTS = 8, PARTS = 4
/** Y en las de una foto. */
const PHASES = 32
/** Los caminos a la vez con los que la tarjeta ya va llena, para repartir entre ellos las muestras de unos pocos píxeles. */
const CROWD = 1 << 17
/** Entregas seguidas sin que se mueva nada para darlo por atascado. Al empezar una tanda puede haber un par. */
const STUCK = 40

/** Con qué se juntan los sombreadores: cada tarea tiene su reparto de búferes. */
type Kit = { pipes: Record<Kernel, any>; layouts: Record<"task" | "ray" | "tally", any> }
const layouts = new WeakMap<object, Kit["layouts"]>()
const kindOf = (k: Kernel): keyof Kit["layouts"] => (k.startsWith("tally") ? "tally" : k === "near" || k === "shadow" ? "ray" : "task")
function layoutsOf(device: RemoteDevice): Kit["layouts"] {
  let l = layouts.get(device)
  if (!l) {
    const read = "read-only-storage", TASK: [number, string][] = [[0, "uniform"], [1, "uniform"], [2, read], [3, read], [4, read], [5, read], [6, "storage"], [7, read], [9, "storage"], [10, "storage"], [11, "storage"], [13, "storage"], [14, "uniform"], [15, "uniform"], [17, read], [20, read], [21, read]]
    const make = (list: [number, string][], tree = false) => device.createBindGroupLayout({ entries: [...list.map(([binding, type]) => ({ binding, buffer: { type } })), ...(tree ? [{ binding: 16, accelerationStructure: {} }] : [])] })
    l = { task: make(TASK), ray: make([...TASK, [18, read]], true), tally: make([[1, "uniform"], [11, "storage"], [12, "storage"]]) }
    layouts.set(device, l)
  }
  return l
}
type Flavour = Pick<Needs, "air" | "motion" | "stirs" | "cutout" | "photos"> & { near: boolean; parts?: Apart; picky?: boolean }
const kits = new WeakMap<object, Map<string, Promise<Kit>>>()
/** Los sombreadores para una escena así. Si ya están hechos los que además saben de fotos, valen: tardan casi lo mismo, y compilar otros son segundos. */
function kitFor(gpu: Gpu, f: Flavour): Promise<Kit> {
  let made = kits.get(gpu.rays!)
  if (!made) kits.set(gpu.rays!, (made = new Map()))
  const name = ({ photos, ...rest }: Flavour): string => `${photos} ${Object.values({ air: rest.air, motion: rest.motion, stirs: rest.stirs, cutout: rest.cutout, near: rest.near, parts: rest.parts ?? "", picky: !!rest.picky }).join()}`, had = made.get(name(f)) ?? made.get(name({ ...f, photos: true }))
  if (had) return had
  const kit = kitOf(gpu, f)
  made.set(name(f), kit)
  return kit
}
async function kitOf(gpu: Gpu, { air, motion, stirs, cutout, photos, near, parts = null, picky }: Flavour): Promise<Kit> {
  const layouts = layoutsOf(gpu.rays!), code = source(near), split = parts ? source(near, parts) : code
  const constants: Record<string, number> = { ...(air ? { HAZE: 1 } : {}), ...(motion ? { MOTION: 1 } : {}), ...(stirs ? { STIRS: 1 } : {}), ...(cutout ? { CUTOUT: 1 } : {}), ...(picky ? { PICKY: 1 } : {}), ...(photos ? {} : { PHOTOS: 0 }) }
  const all = await Promise.all(KERNELS.map(async (k) => [k, await compile(gpu, `${near ? "oleadas" : "oleadas-muchas-luces"}${parts && PARTED.has(k) ? (parts === "passes" ? "-partes" : "-grupos") : ""}`, parts && PARTED.has(k) ? split : code, k, gpu.device.createPipelineLayout({ bindGroupLayouts: [layouts[kindOf(k)]] }), constants)] as const))
  return { pipes: Object.fromEntries(all) as Kit["pipes"], layouts }
}
/** Compila los sombreadores por adelantado. */
export const warmUpWaves = (gpu: Gpu, needs: Omit<Flavour, "near">): Promise<unknown> => kitFor(gpu, { ...needs, near: true })

/** ¿Sabe esta tarjeta trazar esta escena así? */
export const canWave = (gpu: Gpu, scene: PackedScene): boolean => !!gpu.rays && !!scene.figures?.some((f) => !f.away && f.tri.triFace.length)

/** Lo que el trazador ya ha subido, y lee este. `lamps`: los registros de las luces y, de las que se mueven, dónde están en `data` sus momentos (LF en lamps.wgsl). */
export type Uploaded = { uniforms: RemoteBuffer; data: RemoteBuffer; film: RemoteBuffer; photos: RemoteBuffer; lamps: Lamps }
export type Lamps = { words: Uint32Array; moving: { light: number; keys: Float32Array }[] }

/** Los búferes de los caminos: medio giga que sirve igual para el fotograma siguiente. Se sueltan si en un rato no los pide nadie. */
class Room {
  static readonly spare = new WeakMap<RemoteDevice, Room>()
  static readonly IDLE = 4000
  readonly buffers: Record<"paths" | "lists" | "painted", RemoteBuffer>
  readonly bytes: number
  private late: NodeJS.Timeout | null = null
  private readonly device: RemoteDevice
  constructor(device: RemoteDevice, sizes: Record<"paths" | "lists" | "painted", number>, usage: number) {
    this.device = device
    this.buffers = Object.fromEntries(Object.entries(sizes).map(([k, size]) => [k, device.createBuffer({ size, usage })])) as Room["buffers"]
    this.bytes = Object.values(sizes).reduce((a, b) => a + b, 0)
  }
  static take(device: RemoteDevice, sizes: Record<"paths" | "lists" | "painted", number>, usage: number): Room {
    const had = Room.spare.get(device)
    if (had) {
      Room.spare.delete(device)
      clearTimeout(had.late!)
      const b = had.buffers as Record<string, RemoteBuffer>, fits = Object.entries(sizes).every(([k, n]) => b[k].size >= n && b[k].size <= n * 2)
      if (fits) return had
      had.drop()
    }
    return new Room(device, sizes, usage)
  }
  leave(): void {
    Room.spare.get(this.device)?.drop()
    Room.spare.set(this.device, this)
    this.late = setTimeout(() => {
      Room.spare.delete(this.device)
      this.drop()
    }, Room.IDLE)
    this.late.unref()
  }
  private drop(): void {
    clearTimeout(this.late!)
    for (const b of Object.values(this.buffers)) b.destroy()
  }
}

/** Con qué número conoce el otro proceso a cada escena: en un vídeo es la misma, y lo que tardó cada tarea en un fotograma vale para el siguiente. */
const names = new WeakMap<object, number>()

export class Waves {
  /** Bytes que ocupa en la tarjeta. */
  bytes = 0
  /** Lo que ha tardado cada tarea en la tarjeta, en milisegundos, desde que se creó. */
  readonly spent = new Map<Kernel, number>()
  /** Vueltas que han dado los caminos, y entregas que se han hecho. */
  turns = 0
  orders = 0
  readonly rays: RayGround
  private readonly device: RemoteDevice
  private readonly scene: PackedScene
  private readonly up: Uploaded
  private readonly kit: Kit
  /** ¿Van los caminos repartidos por instantes? */
  private readonly stirs: boolean
  private readonly own: { destroy: () => void }[] = []
  private readonly room: Room
  private readonly seats: number
  private readonly rows: number
  private readonly tile: RemoteBuffer
  private readonly counts: RemoteBuffer
  private readonly sizes: RemoteBuffer
  private readonly lamps: RemoteBuffer
  private readonly moments: RemoteBuffer
  private readonly groups: Record<"task" | "ray" | "tally", any>
  /** Una vuelta, y con qué número se conoce a la escena. */
  private readonly turn: Step[]
  private readonly name: number
  private readonly near: boolean
  private readonly split: number
  /** Muestras de píxel hechas. */
  work = 0

  private constructor(gpu: Gpu, scene: PackedScene, up: Uploaded, split: number, rays: RayGround, kit: Kit, stirs: boolean, near: boolean, reel: boolean) {
    const d = (this.device = gpu.rays!), U = gpu.usage, { width, height } = scene
    this.scene = scene
    this.up = up
    this.rays = rays
    this.kit = kit
    this.stirs = stirs
    this.near = near
    this.split = split
    rays.kinds = !!scene.picky && !stirs
    const who = scene.stage ?? scene
    if (!names.has(who)) names.set(who, d.next())
    this.name = names.get(who)!
    // Franjas de cuatro en cuatro filas, que es como van los puestos
    const across = Math.ceil(width / 8) * 32, each = PATH + (reel ? REEL : 0) + (scene.floor || scene.catches ? FLOOR : 0) + (strange(scene.camera) || scene.motion?.camera ? BACK : 0) + (scene.picky ? SEEN : 0) + (scene.parts ? APART : scene.haze ? AIR : 0)
    this.rows = Math.min(Math.ceil(height / 4), Math.max(1, Math.floor(Math.min(SEATS, gpu.maxBuffer / (each * 16)) / across))) * 4
    const n = (this.seats = across * (this.rows / 4)), S = U.STORAGE | U.COPY_DST
    const make = (size: number, usage: number): RemoteBuffer => {
      const b = d.createBuffer({ size, usage })
      this.own.push(b)
      return b
    }
    const want = { paths: n * 16 * each, lists: n * 4 * 5, painted: n * 16 * (split > 1 ? WORN * 2 + 2 : WORN) }
    if (want.paths > gpu.maxBuffer) throw new KultureError("unsupported", `La escena no cabe en la tarjeta gráfica (${Math.round(want.paths / 1e6)} MB en un solo bloque).`)
    this.room = Room.take(d, want, S)
    this.bytes = this.room.bytes
    this.tile = make(32, U.UNIFORM | U.COPY_DST)
    this.counts = make(COUNTS * 4, S | U.COPY_SRC)
    this.sizes = make(80, S | U.INDIRECT)
    this.moments = make(96, U.UNIFORM | U.COPY_DST)
    this.lamps = make(near ? LAMPS * LIGHT_STRIDE * 4 * MOMENTS : 16, U.UNIFORM | U.COPY_DST)
    const { paths, lists, painted } = this.room.buffers
    const all: [number, any][] = [[0, up.uniforms], [1, this.tile], [5, up.data], [6, up.film], [7, up.photos], [9, paths], [10, lists], [11, this.counts], [13, painted], [14, this.lamps], [15, this.moments], ...rays.bindings]
    const group = (layout: any, list: [number, any][], tree = false) => d.createBindGroup({ layout, entries: [...list.map(([binding, buffer]) => ({ binding, resource: { buffer } })), ...(tree ? [{ binding: 16, resource: rays.tree }] : [])] })
    this.groups = { task: group(kit.layouts.task, all.filter(([b]) => b !== 18)), ray: group(kit.layouts.ray, all, true), tally: group(kit.layouts.tally, [[1, this.tile], [11, this.counts], [12, this.sizes]]) }
    this.turn = TURN.map(([k, at]) => this.task(k, at === null ? [1, 1, 1] : { from: this.sizes, at }))
    if (near) this.light = (times) => this.lightUp(times)
  }
  private readonly light: (times: readonly number[]) => void = () => {}
  private task(k: Kernel, size: Step["size"]): Step {
    return { tag: KERNELS.indexOf(k), pipe: this.kit.pipes[k], group: this.groups[kindOf(k)], size }
  }

  static async create(gpu: Gpu, scene: PackedScene, rays: RayGround, up: Uploaded, split: number, { cutout, photos, reel }: { cutout: boolean; photos: boolean; reel: boolean }): Promise<Waves> {
    // En un vídeo, lo que diga el plano entero: así vale el mismo sombreador para todos sus fotogramas
    const stirs = rays.moves || up.lamps.moving.length > 0 || (!!scene.motion && !!scene.stage?.stirs), near = up.lamps.words.length <= LAMPS * LIGHT_STRIDE
    return new Waves(gpu, scene, up, split, rays, await kitFor(gpu, { air: !!scene.haze, motion: !!scene.motion, cutout, photos, stirs, near, parts: scene.groups ? "groups" : scene.parts ? "passes" : null, picky: !!scene.picky }), stirs, near, reel)
  }

  /** Las luces, puestas en cada instante de la tanda (las mismas cuentas que LF en lamps.wgsl). */
  private lightUp(times: readonly number[]): void {
    const { words, moving } = this.up.lamps, set = LAMPS * LIGHT_STRIDE, all = new Uint32Array(set * times.length), f = new Float32Array(all.buffer)
    times.forEach((time, k) => {
      all.set(words, k * set)
      for (const { light, keys } of moving) {
        const last = keys.length / LIGHT_STRIDE - 1, x = time * last, a = Math.min(Math.floor(x), last - 1), s = x - a, at = k * set + light * LIGHT_STRIDE
        for (let i = 1; i < 24; i++) f[at + i] = keys[a * LIGHT_STRIDE + i] * (1 - s) + keys[(a + 1) * LIGHT_STRIDE + i] * s
        for (const i of [4, 7, 10]) {
          const l = Math.hypot(f[at + i], f[at + i + 1], f[at + i + 2]) || 1
          for (let c = 0; c < 3; c++) f[at + i + c] /= l
        }
      }
    })
    this.device.queue.writeBuffer(this.lamps, 0, all)
  }

  /** Los instantes de las muestras [s0, s1): si se sabe de antemano cuántas van a ser, a partes iguales; si no, repartidos de manera que cualquier tirada quede pareja. */
  private instants(s0: number, s1: number): number[] {
    const n = s1 - s0
    if (!s0 && n > 1) {
      // En orden salteado (el de los bits al revés), para que en cada tanda haya de todo el recorrido
      let bits = 0
      while (1 << bits < n) bits++
      const order: number[] = []
      for (let i = 0; i < 1 << bits; i++) {
        let v = 0
        for (let b = 0; b < bits; b++) if (i & (1 << b)) v |= 1 << (bits - 1 - b)
        if (v < n) order.push(v)
      }
      // La primera, hacia la mitad de la foto: es la que dice de quién es cada píxel
      return order.map((v) => (((v + (n >> 1)) % n) + 0.5) / n)
    }
    return Array.from({ length: n }, (_, i) => (0.5 + (s0 + i) * 0.6180339887498949) % 1)
  }

  /** Pone en la tarjeta los instantes de una tanda, y lo que se mueve como está en ellos. `of`: muestras que lleva la imagen; `fan`: ver fanOf. */
  private set(times: readonly number[], of: number, fan: number, part = 0, parts = 1, crowds: readonly number[] = []): void {
    const now = fan > 1 ? times.flatMap((t) => Array.from({ length: fan }, (_, k) => (t + ((k + 0.5) / fan - 0.5) / of + 1) % 1)) : times, m = new Float32Array(24), u = new Uint32Array(m.buffer), { rays } = this
    rays.build(now)
    m.set(now)
    m[9] = 1 / of / fan
    // Lo que se deforma, con todo quieto, está puesto una vez y vale para cualquier instante
    u.set([now.length], 8)
    u.set([rays.soft.from, rays.soft.times > 1 ? rays.soft.each : 0, fan, part, parts, 0, ...crowds], 10)
    this.device.queue.writeBuffer(this.moments, 0, m)
    this.light(now)
  }
  /** Suma las muestras [s0, s1). `check` lanza si la tarjeta ha fallado. `first`: la primera de esta imagen. false = se ha parado a medias. */
  async trace(s0: number, s1: number, check: () => void, stop?: () => boolean, first = 0): Promise<boolean> {
    const { width, height } = this.scene, { rays, stirs } = this, of = s1 - first, fan = stirs ? fanOf(rays.reach, of, rays.moments) : 1, each = stirs ? Math.floor(rays.moments / fan) : s1 - s0, times = stirs ? this.instants(s0 - first, of) : [0.5], order = this.device.next()
    for (let s = s0; s < s1; s += each) {
      const to = Math.min(s1, s + each)
      this.set(stirs ? times.slice(s - s0, to - s0) : times, of, fan)
      for (let y = 0; y < height; y += this.rows) {
        const rows = Math.min(this.rows, height - y)
        this.run(order, [y, width, y + rows, s, to], Math.ceil(width / 8) * Math.ceil(rows / 4) * 32, width * rows * (to - s), first)
      }
    }
    return this.finish(order, check, stop)
  }
  /**
   * Muestras de más en los píxeles de la lista que va detrás de la película de un vídeo (temporal.wgsl), por rondas de `each`: `crowds` dice a cuántos les toca
   * cada una, los que más primero. `photo`: es de una imagen suelta, con una sola ronda: las de cada píxel se pueden repartir entre varios puestos (sin pases), y mira
   * más instantes, y otros cada vez: con los mismos ocho, lo que se mueve quedaría a franjas. Va todo de una vez, y cada puesto hace las suyas: ronda a ronda, casi todo el tiempo se iría en esperar a los últimos.
   */
  async more(crowds: readonly number[], each: number, s0: number, check: () => void, stop?: () => boolean, first = 0, photo = false): Promise<boolean> {
    const { rays, stirs } = this, most = photo ? Math.min(PHASES, each) : INSTANTS, fan = stirs ? fanOf(rays.reach, most, rays.moments) : 1, together = stirs ? Math.floor(rays.moments / fan) : 1, n = photo ? most : Math.min(INSTANTS, PARTS * together), times = stirs ? this.instants(0, n).map((t) => (photo ? (t + (((s0 * 0.6180339887498949) % 1) - 0.5) / n + 1) % 1 : t)) : [0.5], parts = stirs ? Math.ceil(n / together) : 1, order = this.device.next()
    for (let part = 0; part < parts; part++) {
      this.set(stirs ? times.slice(part * together, (part + 1) * together) : times, n, fan, part, parts, crowds)
      for (let at = 0; at < crowds[0]; at += this.seats) {
        // Los que hay en esta franja con cada número de rondas, y lo que les toca en esta parte
        const end = Math.min(crowds[0], at + this.seats), work = crowds.reduce((sum, to, k) => {
          const with_ = Math.max(0, Math.min(end, to) - Math.max(at, crowds[k + 1] ?? 0)), all = (k + 1) * each
          return sum + with_ * (Math.floor((all * (part + 1)) / parts) - Math.floor((all * part) / parts))
        }, 0)
        // Con pocos píxeles, cada uno en varios puestos: con una muestra detrás de otra, casi toda la tarjeta miraría cómo acaban
        const many = end - at, copies = photo && !this.scene.parts && !this.scene.groups ? Math.max(1, Math.min(Math.floor(Math.min(CROWD, this.seats) / many), Math.floor(each / parts / this.split))) : 1
        if (work) this.run(order, [at, 0, copies > 1 ? many : 0, s0, s0 + each], many * copies, work, first)
      }
    }
    return this.finish(order, check, stop)
  }
  /** Milisegundos de tarjeta que se han ido en trazar. */
  get ms(): number {
    return [...this.spent.values()].reduce((a, b) => a + b, 0)
  }

  /** Encarga una franja de la imagen o de la lista, con todas sus muestras. `tile`: y0, x1 (0 = es de la lista), y1, s0 y s1 de Tile; `work`: muestras que son en total. */
  private run(order: number, tile: readonly number[], seats: number, work: number, first: number): void {
    const { device: d, counts, turn } = this, all: readonly [number, number, number] = [Math.ceil(seats / 32), 1, 1]
    d.queue.writeBuffer(this.tile, 0, new Uint32Array([this.seats, ...tile, seats, first]))
    this.work += work
    const counts0 = new Uint32Array(COUNTS), sizes0 = new Uint32Array(20)
    counts0[LEFT] = work
    // La primera vuelta empieza en todos los puestos
    sizes0.set(all, 16)
    d.queue.writeBuffer(counts, 0, counts0)
    d.queue.writeBuffer(this.sizes, 0, sizes0)
    d.rounds({ order, scene: this.name, counts, at: [ALIVE, LEFT, TURNS], target: TARGET, most: STEPS, stuck: STUCK, first: [this.task("clear", all)], turn, last: [this.task("settle", all)] })
  }
  /** Espera a que acabe lo encargado. false = se ha dejado a medias. */
  private async finish(order: number, check: () => void, stop?: () => boolean): Promise<boolean> {
    const { device: d } = this, look = stop && setInterval(() => stop() && d.unwant(order), 15)
    try {
      const { ms, turns, orders, missing, cut } = await d.rounded()
      check()
      if (missing) throw new KultureError("internal", `La tarjeta gráfica se ha quedado sin terminar una tanda: faltan ${missing} muestras.`)
      for (const [tag, x] of Object.entries(ms)) this.spent.set(KERNELS[+tag], (this.spent.get(KERNELS[+tag]) ?? 0) + x)
      this.turns += turns
      this.orders = orders
      return !cut
    } finally {
      clearInterval(look)
    }
  }
  /** Lo que necesita otro sombreador para mirar la geometría de este fotograma, con lo que se deforma a mitad de la foto. */
  geometry(): Geometry {
    this.rays.halfway()
    const read = "read-only-storage", { up } = this, own = new Map(this.rays.bindings)
    return {
      name: this.near ? "oleadas" : "oleadas-muchas-luces", code: source(this.near),
      bindings: [[0, "uniform", up.uniforms], [2, read, own.get(2)], [4, read, own.get(4)], [5, read, up.data], [15, "uniform", this.moments], [17, read, own.get(17)]],
    }
  }
  destroy(): void {
    this.room.leave()
    for (const o of this.own) o.destroy()
  }
}
