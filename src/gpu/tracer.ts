// El trazador de caminos de la GPU visto desde Node: sube la escena, lanza las muestras en tandas cortas y trae la
// película. Los sombreadores están en src/gpu/wgsl. No decide nada del trabajo (pasadas, presupuesto, revelado): eso
// es de src/render/render.ts, que lo usa igual que a los hilos de JavaScript.
//
// POR QUÉ TANDAS CORTAS: mientras una orden corre, la pantalla del usuario no se refresca (y si tarda más de 2 s, Windows reinicia la
// tarjeta). Cada orden apunta a unos milisegundos y el tamaño se ajusta midiendo las anteriores. Van varias en vuelo para que la tarjeta no espere
// a nadie entre una y otra, y mientras tanto se duerme: Dawn, si se le espera, da vueltas sin parar y gasta un núcleo entero.

import { type Film, type Needs, type PackedScene, SEEN_STRIDE } from "../render/types.ts"
import { KultureError } from "../core/errors.ts"
import type { Gpu } from "./device.ts"
import { type EncodedScene, Ground, type PhotoSlice, encodeScene } from "./encode.ts"
import type { Stage } from "../render/stage.ts"
import { PART_STRIDE, apartOf } from "../render/parts.ts"
import { rayGround } from "./rays.ts"
import { type Geometry, compile, shaderText } from "./shaders.ts"
import { ADAPT_STRIDE, Judge } from "./clean.ts"
import { Waves, canWave, warmUpWaves } from "./waves.ts"

const FILES = ["oct", "lens", "scene", "sampler", "photo", "texture", "bsdf", "motion", "soup", "lamps", "lights", "face", "bvh", "haze", "emitters", "strike", "path", "turn"]
const filesFor = (parts: "passes" | "groups" | null): string[] => [...FILES, parts ?? "passes-none"]
/** Números por píxel en la película de la GPU (FILM_STRIDE en path.wgsl). */
export const FILM_STRIDE = 25
/** Lo que se apunta detrás de la película en un vídeo: qué tocó cada píxel (F_REEL en path.wgsl). Y detrás, la lista de los que reciben más muestras. */
export const TOUCH_STRIDE = 7
/** Con caminos muy largos (la luz que pasea por dentro de la piel, los líquidos), una orden corta se acaba casi entera y la tarjeta se queda esperando a los últimos: ahí hacen falta largas. */
export const SHORT = { target: 12, flying: 3 }, LONG = { target: 45, flying: 2 }
export type Pace = { target: number; flying: number }
/** Cuánto más caro puede salir trabajar con órdenes cortas, a cambio de que la pantalla vaya suelta. */
const WORTH = 1.12
/** Con qué órdenes seguir: una vuelta entera con cada tamaño, las largas primero, y a partir de ahí el que convenga. `sure`: ya está visto. */
export function paceFor(tried: ReadonlyMap<Pace, { ms: number; work: number }>, height: number): { pace: Pace; sure: boolean } {
  const [long, short] = [LONG, SHORT].map((p) => tried.get(p) ?? { ms: 0, work: 0 })
  if (long.work < height) return { pace: LONG, sure: false }
  if (short.work < height) return { pace: SHORT, sure: false }
  return { pace: short.ms / short.work > WORTH * (long.ms / long.work) ? LONG : SHORT, sure: true }
}
/** Hilos por orden: los que llenan una tarjeta grande. Cada uno coge píxeles de una cola hasta que se acaban. */
const THREADS = 65536
/** Los que hacen falta, como poco, para que una orden no se quede esperando a los últimos caminos. */
const CROWD = 24576

export { compile }
/** El trazador entero. `parts`: con la imagen por partes (passes.wgsl) o por luces (groups.wgsl). */
export const shaderSource = (parts: "passes" | "groups" | null = null): string => shaderText(filesFor(parts))

const layouts = new WeakMap<object, { group: any; pipeline: any }>()
function layoutOf(gpu: Gpu): { group: any; pipeline: any } {
  let l = layouts.get(gpu.device)
  if (!l) {
    const COMPUTE = 4
    const entry = (binding: number, type: string) => ({ binding, visibility: COMPUTE, buffer: { type } })
    const group = gpu.device.createBindGroupLayout({
      entries: [entry(0, "uniform"), entry(1, "uniform"), entry(2, "read-only-storage"), entry(3, "read-only-storage"), entry(4, "read-only-storage"), entry(5, "read-only-storage"), entry(6, "storage"), entry(7, "read-only-storage"), entry(8, "storage")],
    })
    l = { group, pipeline: gpu.device.createPipelineLayout({ bindGroupLayouts: [group] }) }
    layouts.set(gpu.device, l)
  }
  return l
}

/**
 * El trazador ya compilado. Con niebla o humo en la escena lleva además el código del aire, y con algo en movimiento, el del
 * obturador. Los dos lo harían más lento en las demás: son versiones del mismo sombreador.
 */
const thinLayouts = new WeakMap<object, any>()
const thinLayout = (device: any): any => {
  let l = thinLayouts.get(device)
  if (!l) thinLayouts.set(device, (l = device.createBindGroupLayout({ entries: ["uniform", "read-only-storage", "storage"].map((type, binding) => ({ binding, visibility: 4, buffer: { type } })) })))
  return l
}
const tracerFor = (gpu: Gpu, air: boolean, motion: boolean, cutout = false, parts: "passes" | "groups" | null = null, picky = false): Promise<any> => {
  const with_ = { ...(air ? { HAZE: 1 } : {}), ...(motion ? { MOTION: 1 } : {}), ...(cutout ? { CUTOUT: 1 } : {}), ...(picky ? { PICKY: 1 } : {}) }
  return compile(gpu, parts === "passes" ? "trazador-partes" : parts ? "trazador-grupos" : "trazador", shaderSource(parts), "trace", layoutOf(gpu).pipeline, Object.keys(with_).length ? with_ : undefined)
}
/** Compila los sombreadores por adelantado (el motor lo hace al arrancar para que el primer render no espere). */
export const warmUp = (gpu: Gpu, { air = false, motion = false, cutout = false, photos = false, stirs = false, picky = false }: Partial<Needs> = {}): Promise<unknown> => (gpu.rays ? warmUpWaves(gpu, { air, motion, cutout, photos, stirs, picky }) : tracerFor(gpu, air, motion, cutout, null, picky))

/** Las fotos del último render se quedan en la tarjeta: subirlas cuesta más que muchas imágenes de prueba. */
type Photos = { key: string; slices: PhotoSlice[]; buffer: any; bytes: number; users: number; stale: boolean }
const photoStore = new WeakMap<object, Photos>()
function photoBuffer(gpu: Gpu, slices: PhotoSlice[]): Photos {
  const key = slices.map((s) => `${s.data.key}/${s.first}`).join("\n"), old = photoStore.get(gpu.device)
  if (old && old.key === key) return old
  // Una pantalla con vídeo: cambia una foto por otra igual de grande y se sube solo esa, si nadie está mirando las de antes. Se
  // copia: las fotos están en memoria compartida, y la tarjeta no lee de ahí
  if (old && !old.users && old.slices.length === slices.length && slices.every((s, i) => s.at === old.slices[i].at && s.words.length === old.slices[i].words.length)) {
    slices.forEach((s, i) => { if (s.data !== old.slices[i].data) gpu.device.queue.writeBuffer(old.buffer, s.at * 4, new Uint32Array(s.words)) })
    old.key = key
    old.slices = slices
    return old
  }
  const words = slices.reduce((n, s) => n + s.words.length, 0), size = Math.max(16, words * 4)
  const buffer = gpu.device.createBuffer({ size, usage: gpu.usage.STORAGE | gpu.usage.COPY_DST, mappedAtCreation: true })
  const all = new Uint32Array(buffer.getMappedRange())
  for (const s of slices) all.set(s.words, s.at)
  buffer.unmap()
  if (old) {
    old.stale = true
    if (!old.users) old.buffer.destroy()
  }
  const next: Photos = { key, slices, buffer, bytes: size, users: 0, stale: false }
  photoStore.set(gpu.device, next)
  return next
}

/** La geometría de una escena en la tarjeta. La de un vídeo se queda de un fotograma al siguiente y solo se le cambia lo que se mueve. */
class GroundOnCard {
  readonly ground: Ground
  readonly buffers: readonly [nodes: any, tris: any, norms: any]
  readonly bytes: number
  /** Por qué fotograma va. */
  turn: number
  private readonly gpu: Gpu
  constructor(gpu: Gpu, scene: PackedScene) {
    const { device, usage: U } = gpu, g = (this.ground = new Ground(scene)), all = [[g.nodes, g.tail.nodes], [g.tris, g.tail.tris], [g.norms, g.tail.norms]]
    // En un vídeo, algo de sitio de más detrás: lo que se mueve no ocupa lo mismo en todos los fotogramas
    const sizes = all.map(([a, more]) => Math.max(16, a.byteLength + Math.ceil((more.byteLength * (scene.stage ? 1.5 : 1)) / 16) * 16)), biggest = Math.max(...sizes)
    if (biggest > gpu.maxBuffer) throw tooBig(biggest)
    this.gpu = gpu
    this.turn = scene.stage?.turn ?? 0
    this.bytes = sizes.reduce((n, s) => n + s, 0)
    this.buffers = all.map(([a, more], i) => {
      const b = device.createBuffer({ size: sizes[i], usage: U.STORAGE | U.COPY_DST, mappedAtCreation: true }), to = new Uint8Array(b.getMappedRange())
      to.set(new Uint8Array(a.buffer, a.byteOffset, a.byteLength))
      to.set(new Uint8Array(more.buffer, more.byteOffset, more.byteLength), a.byteLength)
      b.unmap()
      return b
    }) as unknown as GroundOnCard["buffers"]
  }
  /** ¿Se puede poner al día? Hace falta que sea la misma escena, y el fotograma de después o el mismo. */
  follows(stage: Stage): boolean {
    return stage.turn === this.turn || (stage.turn === this.turn + 1 && stage.since <= this.turn)
  }
  /** false si ya no cabe: hay que subirlo todo a búferes mayores. */
  update(scene: PackedScene, stage: Stage): boolean {
    if (stage.turn === this.turn) return true
    const { nodes, tris } = this.ground.update(scene, stage.moved), { queue } = this.gpu.device, [N, T, R] = this.buffers
    const put = (buffer: any, src: Float32Array | Uint32Array, from: number, to: number): void => queue.writeBuffer(buffer, from * 4, src.buffer, src.byteOffset + from * 4, (to - from) * 4)
    for (const [a, b] of nodes) put(N, this.ground.nodes, a * 4, b * 4)
    for (const [a, b] of tris) (put(T, this.ground.tris, a * 12, b * 12), put(R, this.ground.norms, a * 3, b * 3))
    const { tail, nodes: n0, tris: t0, norms: r0 } = this.ground, ends = [[N, tail.nodes, n0], [T, tail.tris, t0], [R, tail.norms, r0]] as const
    if (ends.some(([b, more, a]) => a.byteLength + more.byteLength > b.size)) return false
    for (const [b, more, a] of ends) if (more.length) queue.writeBuffer(b, a.byteLength, more.buffer, more.byteOffset, more.byteLength)
    this.turn = stage.turn
    return true
  }
  destroy(): void {
    for (const b of this.buffers) b.destroy()
  }
}
const tooBig = (bytes: number): KultureError => new KultureError("unsupported", `La escena no cabe en la tarjeta gráfica (${Math.round(bytes / 1e6)} MB en un solo bloque).`)
/** La geometría de cada vídeo en marcha. */
const onCard = new WeakMap<Stage, { gpu: Gpu; ground: GroundOnCard }>()
export function groundFor(gpu: Gpu, scene: PackedScene, stage: Stage): GroundOnCard {
  // Leer el árbol lo pone al día, y con él lo que dice el escenario de qué ha cambiado
  void scene.bvh
  const had = onCard.get(stage)
  if (had && had.gpu === gpu && had.ground.follows(stage) && had.ground.update(scene, stage)) return had.ground
  if (!had) stage.onClose(() => onCard.get(stage)?.ground.destroy())
  had?.ground.destroy()
  const ground = new GroundOnCard(gpu, scene)
  onCard.set(stage, { gpu, ground })
  return ground
}

/** La geometría para las unidades de trazado; null si la tarjeta no puede con ella así, y entonces se va por el árbol de siempre. */
async function castOn(gpu: Gpu, scene: PackedScene): Promise<Awaited<ReturnType<typeof rayGround>> | null> {
  try {
    return await rayGround(gpu, scene)
  } catch (e) {
    if ((e as KultureError).code === "unsupported") return null
    throw e
  }
}

/** Los datos de texturas de un vídeo se quedan en la tarjeta: de un fotograma a otro solo se sube lo que cambia (con un personaje, un mega en vez de quinientos). */
const dataOnCard = new WeakMap<Stage, { gpu: Gpu; buffer: any; bytes: number }>()
function dataFor(gpu: Gpu, stage: Stage, { data, from }: EncodedScene): any {
  const need = Math.max(16, data.n * 4), had = dataOnCard.get(stage), send = (buffer: any, at: number): void => gpu.device.queue.writeBuffer(buffer, at * 4, data.u.buffer, data.u.byteOffset + at * 4, (data.n - at) * 4)
  if (had && had.gpu === gpu && had.bytes >= need && from) {
    send(had.buffer, from)
    return had.buffer
  }
  if (!had) stage.onClose(() => dataOnCard.get(stage)?.buffer.destroy())
  had?.buffer.destroy()
  // Con algo de sitio de más: lo del fotograma siguiente puede ocupar un poco más
  const bytes = Math.min(gpu.maxBuffer, Math.ceil((need * 1.1 + 4e6) / 16) * 16), buffer = gpu.device.createBuffer({ size: bytes, usage: gpu.usage.STORAGE | gpu.usage.COPY_DST })
  dataOnCard.set(stage, { gpu, buffer, bytes })
  send(buffer, 0)
  return buffer
}

const pacesOf = new WeakMap<Stage, GpuTracer["pace"]>()
export type TraceStep = { rows: number; samples: number; ms: number }

export class GpuTracer {
  readonly gpu: Gpu
  readonly scene: PackedScene
  /** Bytes que ocupa en la tarjeta. */
  bytes = 0
  private pipeline: any
  /** Lo suyo de cada orden en vuelo: qué trozo le toca, su cola de píxeles y sus marcas de tiempo. */
  private slots: { tile: any; queue: any; group: any; marks: { set: any; from: any; back: any } | null }[] = []
  /** La película en la tarjeta (la lee también el filtro de ruido). */
  film: any
  private scenery: Geometry | null = null
  /** La geometría de este fotograma, a mitad de la foto, para quien sigue el movimiento (temporal.ts). */
  geometry(): Geometry {
    return this.waves?.geometry() ?? this.scenery!
  }
  /** Cambia cuando los triángulos ya no están donde estaban en el fotograma anterior, y por su número no se puede seguir nada. */
  get epoch(): number {
    return this.waves ? this.waves.rays.epoch : (this.scene.stage?.since ?? 0)
  }
  private owned: any[] = []
  private photos: Photos | null = null
  /** Milisegundos por fila y muestra, medidos en la última orden. */
  private cost = 0
  /** Lo que ha costado cada muestra de cada píxel en la última orden. */
  get each(): number {
    return this.waves ? this.waves.ms / Math.max(1, this.waves.work) : this.cost / this.scene.width
  }
  /** Lo que ha costado cada muestra con órdenes de cada tamaño, y el que se ha elegido. En un vídeo vale para todos sus fotogramas. */
  private pace: { tried: Map<Pace, { ms: number; work: number }>; chosen: Pace | null; cost: number } = { tried: new Map(), chosen: null, cost: 0 }
  /** Cuántas muestras seguidas salen del mismo punto. */
  private split = 1
  /** Si la tarjeta traza rayos por su cuenta, quien lleva los caminos. */
  waves: Waves | null = null

  private constructor(gpu: Gpu, scene: PackedScene) {
    this.gpu = gpu
    this.scene = scene
  }

  /** Sube la escena. Lanza si no cabe o si el sombreador no puede con ella. `film`: la película de un vídeo, que es la misma en todos sus fotogramas y llega vacía. */
  static async create(gpu: Gpu, scene: PackedScene, split = 1, film?: any): Promise<GpuTracer> {
    const t = new GpuTracer(gpu, scene)
    t.split = split
    if (scene.stage) {
      t.pace = pacesOf.get(scene.stage) ?? t.pace
      pacesOf.set(scene.stage, t.pace)
      t.cost = t.pace.cost
    }
    const U = gpu.usage, cast = canWave(gpu, scene) ? await castOn(gpu, scene) : null
    if (cast) {
      // La geometría de un vídeo es de su escenario; la de una foto, de este trazador
      if (!cast.kept) t.owned.push(cast.ground)
      const e = encodeScene(scene, cast.ground, split, !!film), up = t.upload(e, film)
      await cast.ground.bake(gpu)
      t.bytes += cast.ground.bytes
      t.waves = await Waves.create(gpu, scene, cast.ground, { ...up, film: t.film, lamps: e.lamps() }, split, { cutout: e.cutout, photos: e.photos.length > 0, reel: !!film })
      t.bytes += t.waves.bytes
      t.check()
      return t
    }
    const l = layoutOf(gpu)
    const ground = scene.stage ? groundFor(gpu, scene, scene.stage) : new GroundOnCard(gpu, scene)
    if (!scene.stage) t.owned.push(...ground.buffers)
    t.bytes += ground.bytes
    const e = encodeScene(scene, ground.ground, split, !!film)
    t.pipeline = await tracerFor(gpu, !!scene.haze, !!scene.motion, e.cutout, scene.groups ? "groups" : scene.parts ? "passes" : null, !!scene.picky)
    const { uniforms, data, photos } = t.upload(e, film), timed = gpu.features.has("timestamp-query")
    t.scenery = { name: "árbol", code: shaderSource(), bindings: [[0, "uniform", uniforms], [2, "read-only-storage", ground.buffers[0]], [3, "read-only-storage", ground.buffers[1]], [5, "read-only-storage", data]] }
    t.slots = Array.from({ length: SHORT.flying }, () => {
      const tile = t.buffer(new Uint8Array(32), U.UNIFORM | U.COPY_DST), queue = t.empty(16, U.STORAGE | U.COPY_DST), all = [uniforms, tile, ...ground.buffers, data, t.film, photos, queue]
      const group = gpu.device.createBindGroup({ layout: l.group, entries: all.map((buffer, binding) => ({ binding, resource: { buffer } })) })
      if (!timed) return { tile, queue, group, marks: null }
      const set = gpu.device.createQuerySet({ type: "timestamp", count: 2 })
      t.owned.push(set)
      return { tile, queue, group, marks: { set, from: t.empty(16, U.QUERY_RESOLVE | U.COPY_SRC), back: t.empty(16, U.COPY_DST | U.MAP_READ) } }
    })
    t.check()
    return t
  }

  /** Sube lo que no es geometría y hace sitio a la película. */
  private upload(e: EncodedScene, film?: any): { uniforms: any; data: any; photos: any } {
    const { gpu, scene } = this, U = gpu.usage, filmBytes = scene.width * scene.height * (FILM_STRIDE + apartOf(scene) + (scene.picky ? SEEN_STRIDE : 0) + (scene.adapts ? ADAPT_STRIDE : 0)) * 4
    const biggest = Math.max(e.data.n * 4, filmBytes, e.photos.reduce((n, s) => n + s.words.byteLength, 0))
    if (biggest > gpu.maxBuffer) throw tooBig(biggest)
    this.film = film ?? this.empty(filmBytes, U.STORAGE | U.COPY_SRC)
    return { uniforms: this.buffer(new Uint8Array(e.uniforms), U.UNIFORM), data: scene.stage ? dataFor(gpu, scene.stage, e) : this.buffer(e.data.u.subarray(0, e.data.n), U.STORAGE), photos: this.usePhotos(e.photos) }
  }
  private usePhotos(slices: PhotoSlice[]): any {
    const p = (this.photos = photoBuffer(this.gpu, slices))
    p.users++
    this.bytes += p.bytes
    return p.buffer
  }
  private empty(bytes: number, usage: number): any {
    const size = Math.max(16, Math.ceil(bytes / 4) * 4)
    const b = this.gpu.device.createBuffer({ size, usage })
    this.owned.push(b)
    this.bytes += size
    return b
  }
  private buffer(src: Uint8Array | Uint32Array | Float32Array, usage: number): any {
    const size = Math.max(16, Math.ceil(src.byteLength / 4) * 4)
    const b = this.gpu.device.createBuffer({ size, usage, mappedAtCreation: true })
    new Uint8Array(b.getMappedRange()).set(new Uint8Array(src.buffer, src.byteOffset, src.byteLength))
    b.unmap()
    this.owned.push(b)
    this.bytes += size
    return b
  }
  private check(): void {
    if (this.gpu.lost) throw new KultureError("internal", `La tarjeta gráfica dejó de responder: ${this.gpu.lost}`)
    if (this.gpu.error) {
      const e = this.gpu.error
      this.gpu.error = null
      throw new KultureError("internal", `Error de la tarjeta gráfica: ${e.split("\n")[0]}`)
    }
  }

  /**
   * Suma las muestras [s0, s1) de toda la imagen. Entre orden y orden cede el paso y mira si hay que parar.
   * Devuelve false si se canceló (la película queda a medias: no sirve). `first`: la primera muestra de esta imagen.
   */
  async trace(s0: number, s1: number, stop?: () => boolean, onStep?: (s: TraceStep) => void, first = 0): Promise<boolean> {
    if (this.waves) return this.waves.trace(s0, s1, () => this.check(), stop, first)
    const { width, height } = this.scene, { device } = this.gpu, q = device.queue
    const flying: { slot: GpuTracer["slots"][number]; rows: number; samples: number; due: number; guess: number; with_: Pace }[] = [], { pace } = this
    /** Espera a la más antigua y aprende de lo que ha tardado. */
    const land = async (): Promise<void> => {
      const f = flying.shift()!, left = f.due - 0.1 * f.guess - performance.now()
      if (left > 1.5) await new Promise((go) => setTimeout(go, left))
      const ms = await this.landed(f.slot, f.guess)
      this.check()
      pace.cost = this.cost = ms / (f.rows * f.samples)
      const t = pace.tried.get(f.with_) ?? { ms: 0, work: 0 }
      pace.tried.set(f.with_, { ms: t.ms + ms, work: t.work + f.rows * f.samples })
      onStep?.({ rows: f.rows, samples: f.samples, ms })
    }
    let s = s0, order = 0, ahead = 0
    while (s < s1) {
      const try_ = pace.chosen ? null : paceFor(pace.tried, height), with_ = pace.chosen ?? try_!.pace
      if (try_?.sure) pace.chosen = try_.pace
      // Muestras por orden: las que quepan en el tiempo previsto con la imagen entera; si no cabe ni una, por franjas
      const full = this.cost * height
      const fit = full > 0 && full < with_.target / 2 ? Math.max(1, Math.floor(with_.target / full)) : 1, { split } = this
      // Los que salen del mismo punto van en la misma orden: si no, no se aprovecha nada
      const samples = Math.min(s1 - s, s % split ? split - (s % split) : Math.max(split, fit - (fit % split)))
      let y = 0
      while (y < height) {
        if (stop?.()) {
          while (flying.length) await land()
          return false
        }
        // Sin saber aún lo que cuesta una fila, de una en una y pequeñas
        if (flying.length >= (this.cost > 0 ? with_.flying : 1)) await land()
        const rows = this.cost > 0 ? Math.min(height - y, Math.max(4, Math.floor(with_.target / (this.cost * samples)))) : Math.min(height - y, 32)
        const jobs = Math.ceil(width / 8) * Math.ceil(rows / 4) * 32, slot = this.slots[order++ % this.slots.length]
        q.writeBuffer(slot.tile, 0, new Uint32Array([0, y, width, y + rows, s, s + samples, jobs, first]))
        this.launch(slot, jobs)
        const guess = this.cost * rows * samples
        ahead = Math.max(performance.now(), ahead) + guess
        flying.push({ slot, rows, samples, due: ahead, guess, with_ })
        y += rows
      }
      s += samples
    }
    while (flying.length) await land()
    return true
  }
  /**
   * Muestras de más en los píxeles de la lista que va detrás de la película de un vídeo (temporal.wgsl), por rondas de `each` a partir de la muestra `s0`:
   * `crowds` dice a cuántos les toca cada ronda, los que más primero. `rate`: lo que ha costado la vez anterior cada muestra de cada píxel, en
   * milisegundos; se devuelve al día. null: se ha cancelado.
   */
  async traceMore(crowds: readonly number[], each: number, s0: number, first: number, rate: number, stop?: () => boolean, photo = false): Promise<number | null> {
    if (!crowds.length) return rate
    const { waves } = this
    if (waves) {
      const { ms, work } = waves
      return (await waves.more(crowds, each, s0, () => this.check(), stop, first, photo)) ? (waves.ms - ms) / Math.max(1, waves.work - work) : null
    }
    let cost: number | null = rate
    for (const [i, count] of crowds.entries()) if ((cost = await this.traceList(count, s0 + i * each, s0 + (i + 1) * each, first, cost, stop)) === null) break
    return cost
  }
  /** Una ronda, en los primeros `count` de la lista. */
  private async traceList(count: number, s0: number, s1: number, first: number, rate: number, stop?: () => boolean): Promise<number | null> {
    const { device } = this.gpu, q = device.queue, target = (this.pace.chosen ?? LONG).target, flying: { slot: GpuTracer["slots"][number]; work: number }[] = []
    let ms = 0, work = 0, order = 0
    const land = async (): Promise<void> => {
      const f = flying.shift()!
      ms += await this.landed(f.slot, f.work * rate)
      work += f.work
      this.check()
    }
    // Muchos píxeles y una muestra de cada uno, no al revés: con pocos, casi toda la tarjeta espera a los caminos más largos
    const each = count < CROWD ? s1 - s0 : 1
    for (let s = s0; s < s1 && !stop?.(); s += each) for (let at = 0; at < count && !stop?.();) {
      if (flying.length >= 2) await land()
      const take = Math.min(count - at, Math.max(CROWD, Math.round(target / (work ? ms / work : rate) / each / 32) * 32)), slot = this.slots[order++ % this.slots.length]
      q.writeBuffer(slot.tile, 0, new Uint32Array([0, at, 0, 0, s, s + each, take, first]))
      this.launch(slot, take)
      flying.push({ slot, work: take * each })
      at += take
    }
    while (flying.length) await land()
    return stop?.() ? null : work ? ms / work : rate
  }
  /** Lanza una orden: `jobs`, los puestos que hay en la cola. */
  private launch(slot: GpuTracer["slots"][number], jobs: number): void {
    const { device } = this.gpu, { marks } = slot, enc = device.createCommandEncoder()
    device.queue.writeBuffer(slot.queue, 0, new Uint32Array(1))
    const p = enc.beginComputePass(marks ? { timestampWrites: { querySet: marks.set, beginningOfPassWriteIndex: 0, endOfPassWriteIndex: 1 } } : undefined)
    p.setPipeline(this.pipeline)
    p.setBindGroup(0, slot.group)
    p.dispatchWorkgroups(Math.ceil(Math.min(THREADS, jobs) / 32))
    p.end()
    if (marks) {
      enc.resolveQuerySet(marks.set, 0, 2, marks.from, 0)
      enc.copyBufferToBuffer(marks.from, 0, marks.back, 0, 16)
    }
    device.queue.submit([enc.finish()])
  }
  /** Espera a que acabe una orden y dice cuánto ha tardado la tarjeta en ella, en milisegundos. */
  private async landed({ marks }: GpuTracer["slots"][number], guess: number): Promise<number> {
    if (!marks) {
      const t = performance.now()
      await this.gpu.device.queue.onSubmittedWorkDone()
      return Math.max(0.05, performance.now() - t + 0.9 * guess)
    }
    await marks.back.mapAsync(this.gpu.mapRead)
    const [from, to] = new BigUint64Array(marks.back.getMappedRange().slice(0))
    marks.back.unmap()
    // Recién encendida, la tarjeta puede dar marcas al revés
    return to > from ? Number(to - from) / 1e6 : Math.max(0.05, guess)
  }

  /** Trae la película y la deja en el formato de siempre (sustituye lo que hubiera). `lean`: sin lo que solo le sirve al filtro de ruido, si ya lo ha pasado la tarjeta. */
  async read(film: Film, lean = false): Promise<void> {
    const { gpu, scene: { floor, catches } } = this, { device, usage: U } = gpu, n = film.width * film.height, { colorA, colorB, albedo, normal, depth, lum2, alpha, shadowNum, shadowDen, objId, bg } = film
    const all: [to: Float32Array | Uint16Array, from: number, wide: number][] = [[colorA, 0, 3], [colorB, 3, 3], [albedo, 6, 3], [depth, 12, 1], [alpha, 14, 1], [objId, 21, 1], ...(lean ? [] : [[normal, 9, 3], [lum2, 13, 1]] as [Float32Array, number, number][]), ...(lean && !floor && !catches ? [] : [[shadowNum, 15, 3], [shadowDen, 18, 3]] as [Float32Array, number, number][]), ...(bg ? [[bg, 22, 3]] as [Float32Array, number, number][] : [])]
    const layout = thinLayout(device), pipe = await compile(gpu, "reparto", shaderText(["deal"]), "deal", device.createPipelineLayout({ bindGroupLayouts: [layout] })), words = all.reduce((s, [, , w]) => s + w, 0), how = new Uint32Array(4 + 12 * 4), c = device.createBuffer({ size: how.byteLength, usage: U.UNIFORM | U.COPY_DST }), out = device.createBuffer({ size: n * words * 4, usage: U.STORAGE | U.COPY_SRC })
    try {
      how.set([n, FILM_STRIDE, all.length])
      let at = 0
      all.forEach(([, from, wide], i) => { how.set([from, wide, at], 4 + i * 4); at += n * wide })
      device.queue.writeBuffer(c, 0, how)
      const enc = device.createCommandEncoder(), p = enc.beginComputePass(), groups = Math.ceil(n / 64)
      p.setPipeline(pipe)
      p.setBindGroup(0, device.createBindGroup({ layout, entries: [c, this.film, out].map((buffer, binding) => ({ binding, resource: { buffer } })) }))
      p.dispatchWorkgroups(Math.min(65535, groups), Math.ceil(groups / 65535))
      p.end()
      device.queue.submit([enc.finish()])
      const raw = await this.fetch(n * words, 0, out)
      at = 0
      for (const [to, , wide] of all) (to.set(raw.subarray(at, at + n * wide)), (at += n * wide))
    } finally {
      c.destroy()
      out.destroy()
    }
    await this.readSeen(film)
  }
  /** Para parar en cada punto cuando esté limpio (clean.ts). */
  get judge(): Judge | null {
    const { gpu, scene: { width, height, parts, groups, adapts, floor, catches, picky } } = this, end = width * height * (FILM_STRIDE + apartOf(this.scene))
    if (adapts && !this.judged) this.judged = new Judge(gpu, this.film, { width, height, at: end + (picky ? width * height * SEEN_STRIDE : 0), seen: picky ? end : 0, split: this.split, floor: !!floor || !!catches, parts: groups ? apartOf(this.scene) : parts ? 1 : 0 })
    return this.judged
  }
  private judged: Judge | null = null
  /** Trae solo lo que tapa cada punto y a qué distancia está: para revelar una imagen que ya ha limpiado la tarjeta no hace falta más, y son doce veces menos bytes. */
  async readThin(film: Film): Promise<void> {
    const { gpu } = this, { device, usage: U } = gpu, { width, height, alpha, depth } = film, n = width * height, layout = thinLayout(device)
    const pipe = await compile(gpu, "lo justo", shaderText(["thin"]), "thin", device.createPipelineLayout({ bindGroupLayouts: [layout] })), out = device.createBuffer({ size: n * 8, usage: U.STORAGE | U.COPY_SRC }), how = device.createBuffer({ size: 16, usage: U.UNIFORM | U.COPY_DST })
    try {
      device.queue.writeBuffer(how, 0, new Uint32Array([width, height, FILM_STRIDE, 0]))
      const enc = device.createCommandEncoder(), p = enc.beginComputePass()
      p.setPipeline(pipe)
      p.setBindGroup(0, device.createBindGroup({ layout, entries: [how, this.film, out].map((buffer, binding) => ({ binding, resource: { buffer } })) }))
      p.dispatchWorkgroups(Math.ceil(width / 8), Math.ceil(height / 8))
      p.end()
      device.queue.submit([enc.finish()])
      const raw = await this.fetch(n * 2, 0, out)
      for (let i = 0; i < n; i++) (alpha[i] = raw[i * 2]), (depth[i] = raw[i * 2 + 1])
      await this.readSeen(film)
    } finally {
      out.destroy()
      how.destroy()
    }
  }
  /** Trae lo que se ve del fondo, si hace falta. */
  private async readSeen(film: Film): Promise<void> {
    const n = film.width * film.height, { scene } = this
    if (film.seen && scene.picky) film.seen.set(await this.fetch(n * SEEN_STRIDE, n * (FILM_STRIDE + apartOf(scene))))
  }
  /** Trae la imagen por partes tal como está en la tarjeta (PART en src/render/parts.ts). */
  async readParts(film: Film): Promise<void> {
    const n = film.width * film.height, { parts } = film
    // Son muchos números: por trozos, que si no hay que tener dos copias enteras a la vez
    for (let at = 0, bite = 1 << 25; at < n * PART_STRIDE; at += bite) parts!.set(await this.fetch(Math.min(bite, n * PART_STRIDE - at), n * FILM_STRIDE + at), at)
  }
  private async fetch(count: number, from = 0, film = this.film): Promise<Float32Array> {
    const { device, usage, mapRead } = this.gpu
    const b = device.createBuffer({ size: count * 4, usage: usage.COPY_DST | usage.MAP_READ })
    const enc = device.createCommandEncoder()
    enc.copyBufferToBuffer(film, from * 4, b, 0, count * 4)
    device.queue.submit([enc.finish()])
    try {
      await b.mapAsync(mapRead)
      this.check()
      // Lo que llega de otro proceso ya es nuestro; con Dawn, se pierde al soltar el búfer
      const got = b.getMappedRange()
      return new Float32Array(this.gpu.rays ? got : got.slice(0))
    } finally {
      b.destroy()
    }
  }

  dispose(): void {
    this.judged?.close()
    this.waves?.destroy()
    this.waves = null
    for (const b of this.owned) b.destroy()
    this.owned = []
    const p = this.photos
    this.photos = null
    if (p && !--p.users && p.stale) p.buffer.destroy()
  }

  /** Para las pruebas: evalúa las texturas de la escena en la GPU. Devuelve 16 números por punto (ver `probe` en path.wgsl). */
  static async probe(gpu: Gpu, scene: PackedScene, points: { obj: number; slot: number; p: number[]; n: number[]; tri: number; lod: number; foot: number }[]): Promise<Float32Array> {
    const t = new GpuTracer(gpu, scene)
    const l = layoutOf(gpu)
    t.pipeline = await compile(gpu, "trazador", shaderSource(), "probe", l.pipeline)
    const e = encodeScene(scene)
    const at = e.data.n
    for (const q of points) {
      e.data.ints([q.obj, q.slot])
      e.data.reals([...q.p, ...q.n])
      e.data.ints([q.tri, q.lod])
      e.data.reals([q.foot])
    }
    const U = gpu.usage
    t.film = t.empty(points.length * 16 * 4, U.STORAGE | U.COPY_SRC)
    const buffers = [t.buffer(new Uint8Array(e.uniforms), U.UNIFORM), t.buffer(new Uint32Array([0, 0, 0, 0, at, points.length, 0, 0]), U.UNIFORM), t.buffer(e.nodes, U.STORAGE), t.buffer(e.tris, U.STORAGE), t.buffer(e.norms, U.STORAGE), t.buffer(e.data.u.subarray(0, e.data.n), U.STORAGE), t.film, t.usePhotos(e.photos), t.empty(16, U.STORAGE)]
    const enc = gpu.device.createCommandEncoder()
    const p = enc.beginComputePass()
    p.setPipeline(t.pipeline)
    p.setBindGroup(0, gpu.device.createBindGroup({ layout: l.group, entries: buffers.map((buffer, binding) => ({ binding, resource: { buffer } })) }))
    p.dispatchWorkgroups(Math.ceil(points.length / 32))
    p.end()
    gpu.device.queue.submit([enc.finish()])
    try {
      return await t.fetch(points.length * 16)
    } finally {
      t.dispose()
    }
  }
}
