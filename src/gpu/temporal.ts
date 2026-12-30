// Limpiar un vídeo con los fotogramas de alrededor, en la tarjeta. Un fotograma se traza con pocas muestras y toma prestadas las de los tres de
// antes y los tres de después, siguiendo cada punto por donde se ha movido: con seis propias cuenta con unas cuarenta y dos. Las cuentas están en
// wgsl/temporal.wgsl y wgsl/flow.wgsl; qué fotograma toca en cada momento lo decide src/video/strip.ts.
//
// POR QUÉ UNA VENTANA y no ir acumulando lo de antes, como se hace en directo (SVGF, ReBLUR): aquí se puede mirar el futuro. Cada fotograma se
// lleva a su sitio una sola vez, así que no se emborrona, y depende solo de sus vecinos: se puede retomar por la mitad, o repetir uno suelto, y sale igual.
//
// El orden, al trazar el fotograma f: (1) con la geometría de f, a dónde han ido a parar los puntos de f−1; (2) trazarlo; (3) apuntar lo que hay que
// recordar de él; (4) juntar f−3 con sus vecinos y pasarlo por el filtro neuronal, una sola vez; (5) asentar f−5 con los limpios de al lado.

import { readFileSync } from "node:fs"
import { KultureError } from "../core/errors.ts"
import { type DevelopSettings, type PackedCamera, type PackedScene, type Reel, SEEN_STRIDE } from "../render/types.ts"
import { REACHES, type Reach, keptBy } from "../video/strip.ts"
import { gazeOf, offOf, strange } from "../render/lens.ts"
import type { Gpu } from "./device.ts"
import { Pool, denoiseInto } from "./denoise.ts"
import { print } from "./develop.ts"
import { FILM_STRIDE, GpuTracer, TOUCH_STRIDE, compile } from "./tracer.ts"

/** Fotogramas que se recuerdan sin limpiar y ya limpios, y palabras por píxel de cada uno (ver temporal.wgsl). */
const WORDS = 10
/** Cuánto puede apartarse la luz de dos sitios, en la curva de la red y sin contar el ruido, para que se junten. */
const ALIKE = 0.012
/** Con tantas muestras entre todos, el color y la normal que guían el filtro ya llegan sin ruido (CLEAN_GUIDES en backend.ts). */
const CLEAN_GUIDES = 64
/** Muestras de más: cuánto pueden costar frente a las normales, y desde qué necesidad se dan (`want` en temporal.wgsl). */
const COST = 0.7, LEAST = 4
/** En qué parte de la imagen tiene que cambiar la luz para que sea un salto: una lámpara que se enciende, un relámpago. */
const JUMP = 0.25

/**
 * Lo que ocupa todo en la tarjeta mientras se rueda. Medido a 1600 × 670: 950 bytes por píxel (la película y la imagen, lo que se recuerda, lo ya limpio y
 * el filtro) y lo demás (los caminos, la escena). Se coge como mucho SHARE de la memoria que Windows dice que hay, que no descuenta la de los otros
 * programas; si no lo dice, como si hubiera USUAL. Si no cabe, lo que sobra se va a la memoria del PC, y cada fotograma tarda el doble que haciéndolo suelto.
 */
const REST = 6e8, SHARE = 0.6, USUAL = 6e9
const takes = (n: number, how: Reach): number => n * (164 + keptBy(how) * WORDS * 4 + (2 * how.settle + 1) * 8) + Math.min(n, tileFor(n) ** 2) * 430 + REST
/** Con cuántos de alrededor cabe una imagen de `n` píxeles, con ese búfer como mucho y tanta memoria libre. */
export const reachFor = (n: number, most: number, free: number): Reach | undefined => REACHES.find((x) => n * keptBy(x) * WORDS * 4 <= most && takes(n, x) <= free * SHARE)
/** El lado de las teselas del filtro: a 4K, más pequeñas, que es donde se va la memoria. Tarda casi el doble, pero es poco al lado de trazar. */
const tileFor = (n: number): number => (n > 4e6 ? 768 : 1920)

const layouts = new WeakMap<object, Map<string, any>>()
/** Un reparto de búferes, hecho una vez por tarjeta. */
function layoutOf({ device }: Gpu, name: string, entries: readonly (readonly [binding: number, type: string])[]): any {
  let all = layouts.get(device)
  if (!all) layouts.set(device, (all = new Map()))
  let l = all.get(name)
  if (!l) all.set(name, (l = device.createBindGroupLayout({ entries: entries.map(([binding, type]) => ({ binding, visibility: 4, buffer: { type } })) })))
  return l
}
const clipLayout = (gpu: Gpu): any => layoutOf(gpu, "juntar", [[0, "uniform"], [1, "read-only-storage"], [2, "storage"], [3, "storage"], [4, "storage"], [5, "storage"]])
const text = (name: string): string => `// ==== ${name}.wgsl\n${readFileSync(new URL(`./wgsl/${name}.wgsl`, import.meta.url), "utf8")}`
const STEPS = ["note", "softX", "softY", "rim", "turnBack", "stir", "want", "enlist", "join", "stow", "settle"] as const
type Step = (typeof STEPS)[number]
const stepPipe = (gpu: Gpu, name: Step, ring: number): Promise<any> => compile(gpu, "temporal", `${text("lens")}\n${text("temporal")}`, name, gpu.device.createPipelineLayout({ bindGroupLayouts: [clipLayout(gpu)] }), { RING: ring })

/** Lo que queda apuntado de un fotograma además de lo que hay en la tarjeta. */
/** `shaded`: hay un suelo invisible, u otra cosa, que recoge sombras; `floored`: además se lleva aparte (con el fondo desenfocado va ya mezclado). */
type Taken = { shaded: boolean; at: number; epoch: number; samples: number; camera: PackedCamera; floorZ: number; catches: boolean; /** Hay algo que no todos los rayos ven; por un vidrio se ve el fondo. */ picky: boolean; sheer: boolean; look: Pick<DevelopSettings, "haze">; ids: string[]; aired: boolean; /** La lente desenfoca; el fondo borroso va con la luz; se ve el suelo invisible; el entorno va aparte. */ blurred: boolean; blended: boolean; floored: boolean; skied: boolean; /** Lleva algo que arrastra el viento. */ swept: boolean }

export class GpuReel implements Reel {
  readonly name: string
  readonly how: Reach
  /** Cuántos fotogramas se recuerdan, y cuántos ya limpios. */
  private readonly ring: number
  private readonly cleans: number
  private readonly gpu: Gpu
  private readonly width: number
  private readonly height: number
  private readonly stopped: () => boolean
  private readonly pool: Pool
  private film: any
  private readonly hist: any
  private readonly clean: any
  private readonly image: any
  /** Dos búferes vacíos, para lo que un paso no lee y para lo que no escribe (el mismo no puede ir en los dos sitios). */
  private readonly spare: any
  private readonly blank: any
  private readonly tally: any
  /** Lo que costó la última vez cada muestra de más, en milisegundos por píxel. */
  private rate = 0
  /** Lo del suelo invisible, desde que se ve: la misma historia, aparte. */
  private ground: { hist: any; clean: any; image: any } | null = null
  /** El entorno que se ve detrás de cada fotograma, si no sale borroso (y entonces va con la luz). */
  private sky: any = null
  private readonly own: any[] = []
  private taken = new Map<number, Taken>()
  /** Desde qué fotogramas se sabe seguir hasta el siguiente. */
  private links = new Set<number>()
  /** Las muestras de más del último fotograma, que pueden seguir haciéndose. */
  private tail: Promise<unknown> = Promise.resolve()
  /** ¿Cabe en la película lo que se ve del fondo? */
  private picky = false
  /** De qué fotograma es lo que hay apuntado detrás de la película: qué tocó cada píxel. */
  private touched = -1

  private constructor(gpu: Gpu, width: number, height: number, how: Reach, stopped: () => boolean) {
    const { usage: U } = gpu, n = width * height
    this.gpu = gpu
    this.how = how
    this.ring = keptBy(how)
    this.cleans = 2 * how.settle + 1
    this.pool = new Pool(tileFor(n))
    this.name = gpu.name
    this.width = width
    this.height = height
    this.stopped = stopped
    this.film = this.empty(n * (FILM_STRIDE + TOUCH_STRIDE + 1) * 4, U.STORAGE | U.COPY_SRC | U.COPY_DST)
    this.hist = this.empty(n * this.ring * WORDS * 4, U.STORAGE)
    this.clean = this.empty(n * this.cleans * 8, U.STORAGE)
    // Cuatro números por píxel; y uno más, de cuando hace de mesa
    this.image = this.empty(n * 20, U.STORAGE | U.COPY_SRC | U.COPY_DST)
    this.spare = this.empty(16, U.STORAGE)
    this.blank = this.empty(16, U.STORAGE)
    // Todos a la vez y mientras se prepara la escena: uno a uno son dos segundos
    for (const name of STEPS) stepPipe(gpu, name, this.ring).catch(() => {})
    this.tally = this.empty(516 * 4, U.STORAGE | U.COPY_SRC | U.COPY_DST)
  }
  /** Con todos los de alrededor que quepan. null si no cabe ni uno a cada lado: el vídeo se hace fotograma a fotograma, con más muestras. */
  static async open(gpu: Gpu, width: number, height: number, stopped: () => boolean): Promise<GpuReel | null> {
    const how = reachFor(width * height, gpu.maxBuffer, (await gpu.rays?.usage())?.free ?? USUAL)
    return how ? new GpuReel(gpu, width, height, how, stopped) : null
  }
  private empty(size: number, usage: number): any {
    const b = this.gpu.device.createBuffer({ size: Math.max(16, Math.ceil(size / 16) * 16), usage })
    this.own.push(b)
    return b
  }
  /** Desde qué palabra de la lista de fondos va lo que arrastra el viento en un fotograma. */
  private dust(at: number): number {
    return (this.ring + (at % this.ring)) * this.width * this.height * 2
  }
  private another(): { hist: any; clean: any; image: any } {
    const { usage: U } = this.gpu, n = this.width * this.height
    return { hist: this.empty(n * this.ring * WORDS * 4, U.STORAGE), clean: this.empty(n * this.cleans * 8, U.STORAGE), image: this.empty(n * 16, U.STORAGE | U.COPY_DST) }
  }
  private check(): void {
    const { gpu } = this
    if (gpu.lost) throw new KultureError("internal", `La tarjeta gráfica dejó de responder: ${gpu.lost}`)
    if (gpu.error) {
      const e = gpu.error
      gpu.error = null
      throw new KultureError("internal", `Error de la tarjeta gráfica: ${e.split("\n")[0]}`)
    }
  }

  private run(pipe: any, layout: any, buffers: [number, any][], x = Math.ceil(this.width / 8), y = Math.ceil(this.height / 8)): void {
    const { device } = this.gpu, enc = device.createCommandEncoder(), p = enc.beginComputePass()
    p.setPipeline(pipe)
    p.setBindGroup(0, device.createBindGroup({ layout, entries: buffers.map(([binding, buffer]) => ({ binding, resource: { buffer } })) }))
    p.dispatchWorkgroups(x, y)
    p.end()
    device.queue.submit([enc.finish()])
  }
  private uniform(bytes: ArrayBuffer): any {
    const { device, usage: U } = this.gpu, b = this.pool.take(this.gpu, Math.ceil(bytes.byteLength / 16) * 16, U.UNIFORM | U.COPY_DST)
    device.queue.writeBuffer(b, 0, bytes)
    return b
  }
  /** Un paso de temporal.wgsl. `frames`: los de la ventana, en orden; `own`: cuál de ellos es el que se hace. */
  private async step(name: Step, frames: readonly Taken[], own: number, { what = 0, h = ALIKE, gain = 1, film = this.spare, out = this.film, desk, link = 6, needs = [0, 0], again = false, both = false }: { link?: 6 | 7; needs?: readonly [number, number]; again?: boolean; /** Lo que necesita la sombra del suelo ya está en la mesa. */ both?: boolean; /** La mesa, en vez de la lista de los limpios. */ desk?: any; what?: 0 | 1; h?: number; gain?: number; film?: any; out?: any } = {}): Promise<void> {
    const { ring, cleans } = this, l = clipLayout(this.gpu), pipe = await stepPipe(this.gpu, name, ring)
    const bytes = new ArrayBuffer(64 + 7 * 16 + 7 * 64 + 32), u = new Uint32Array(bytes), f = new Float32Array(bytes), me = frames[own], g: { hist: any; clean: any } = what ? this.ground! : { hist: this.hist, clean: this.clean }
    const broken = frames.reduce((bits, x, k) => (k + 1 < frames.length && !this.links.has(x.at) ? bits | (1 << k) : bits), 0)
    u.set([this.width, this.height], 0)
    f.set([me.samples, gain], 2)
    u.set([what, (me.camera.ortho ? 1 : 0) | (me.blended ? 2 : 0) | (me.floored || (me.blended && me.shaded) ? 4 : 0) | (again ? 8 : 0) | (both ? 16 : 0) | (me.catches ? 32 : 0) | (me.picky ? 64 : 0) | (me.sheer ? 128 : 0) | (me.camera.fish ? 256 : 0) | (me.camera.round ? 512 : 0), frames.length, own, broken], 4)
    f.set([me.floorZ, h], 9)
    u.set([me.at % ring, (me.at + ring - 1) % ring, me.at % cleans, link, needs[0] | (needs[1] << 16)], 11)
    frames.forEach((x, k) => {
      u.set([x.at % ring, x.at % cleans], 16 + k * 4)
      const { eye, right, up, forward, tanX, tanY } = x.camera, [offX, offY] = offOf(x.camera)
      f.set([...eye, tanX, ...right, tanY, ...up, offX, ...forward, offY], 44 + k * 16)
    })
    if (me.camera.bend) f.set(me.camera.bend, 18)
    f.set(gazeOf(me.camera), 156)
    const c = this.uniform(bytes)
    this.run(pipe, l, [[0, c], [1, film], [2, g.hist], [3, out], [4, desk ?? g.clean], [5, this.tally]])
    this.pool.give(c)
  }
  /** Un paso de flow.wgsl, con la geometría que lleva ese trazador. `at`: de qué fotograma son los puntos. */
  private async flow(entry: "depart" | "arrive" | "behind" | "drift", t: GpuTracer, at: number): Promise<void> {
    const g = t.geometry(), n = this.width * this.height, l = layoutOf(this.gpu, `camino ${g.name}`, [...g.bindings.map(([k, type]) => [k, type] as const), [6, "storage"], [9, "storage"], [10, "uniform"]])
    const pipe = await compile(this.gpu, `camino ${g.name}`, `${g.code}\n${text("flow")}\n${text("drift")}`, entry, this.gpu.device.createPipelineLayout({ bindGroupLayouts: [l] }), t.scene.motion ? { MOTION: 1 } : undefined)
    const b = new ArrayBuffer(64), { sun, camera } = t.scene
    new Uint32Array(b).set([(at % this.ring) * n * 8, this.width, this.height, n * FILM_STRIDE, entry === "drift" ? this.dust(at) : (at % this.ring) * n * 2])
    new Float32Array(b).set([camera.ortho ? 1e-3 : camera.tanX / this.width, 0, 0, ...(sun ? [...sun.dir, sun.cos, ...sun.radiance] : [0, 0, 1, 2, 0, 0, 0])], 5)
    const w = this.uniform(b)
    this.run(pipe, l, [...g.bindings.map(([k, , buffer]): [number, any] => [k, buffer]), [6, this.film], [9, entry === "behind" || entry === "drift" ? this.sky : this.hist], [10, w]])
    this.pool.give(w)
  }

  async take(scene: PackedScene, at: number, { from, samples, more, past, ev, environment, meanwhile }: Parameters<Reel["take"]>[2]): Promise<{ jumped: boolean } | null> {
    if (scene.picky && !this.picky) {
      // Lo que se ve del fondo solo se apunta si algo lo pide
      this.picky = true
      this.touched = -1
      await this.tail
      this.film.destroy()
      this.film = this.empty(this.width * this.height * (FILM_STRIDE + TOUCH_STRIDE + 1 + SEEN_STRIDE) * 4, this.gpu.usage.STORAGE | this.gpu.usage.COPY_SRC | this.gpu.usage.COPY_DST)
    }
    const { device } = this.gpu, before = past ? this.taken.get(at - 1) : undefined, t = await GpuTracer.create(this.gpu, scene, 1, this.film)
    try {
      // Con las listas rehechas, un triángulo ya no está donde estaba: por ahí no se puede seguir nada
      if (before && this.touched === at - 1 && !this.links.has(at - 1) && t.epoch === before.epoch) {
        await this.flow("arrive", t, at - 1)
        this.links.add(at - 1)
      }
      this.touched = -1
      const enc = device.createCommandEncoder()
      enc.clearBuffer(this.film, 0, this.width * this.height * FILM_STRIDE * 4)
      if (scene.picky) enc.clearBuffer(this.film, this.width * this.height * (FILM_STRIDE + TOUCH_STRIDE + 1) * 4)
      device.queue.submit([enc.finish()])
      const traced = t.trace(from, from + samples, this.stopped, undefined, from)
      meanwhile?.()
      const whole = await traced
      // Lo de más del anterior ya ha acabado: si algo fue mal, se sabe ahora
      await this.tail
      if (!whole) return null
      const { camera } = scene, blurred = strange(camera), blended = blurred && environment, floored = (!!scene.floor && !scene.floor.elsewhere) || !!scene.catches || !!scene.sheer
      const me: Taken = { at, epoch: t.epoch, samples, camera, floorZ: scene.floor?.z ?? -1e30, catches: !!scene.catches, picky: !!scene.picky, sheer: !!scene.sheer, blurred, blended, floored, shaded: floored, skied: environment && !blurred, swept: !!scene.drift, aired: !!scene.haze, ids: scene.objects.map((o) => o.id), look: { haze: !!scene.haze || !!scene.veils } }, gain = 2 ** (ev - 1.5)
      for (const k of this.taken.keys()) if (k <= at - this.ring || k >= at) (this.taken.delete(k), this.links.delete(k))
      this.taken.set(at, me)
      this.links.delete(at)
      const write = async (what: 0 | 1, again = false): Promise<void> => {
        await this.step("note", [me], 0, { what, again, film: this.film, out: this.blank })
        if (!what && !again) await this.flow("depart", t, at)
        for (const name of ["softX", "softY"] as const) await this.step(name, [me], 0, { what, gain: what ? 1 : gain, out: this.blank, desk: this.image })
        await this.step("rim", [me], 0, { what, out: this.blank })
      }
      // El suelo invisible casi siempre queda debajo de otro: hasta que no se ve, no se le hace sitio
      me.floored = floored && !blended && !!this.ground
      await write(0)
      if (me.floored) await write(1)
      this.touched = at
      if (before && this.links.has(at - 1)) {
        await this.step("turnBack", [me], 0, { out: this.blank })
        await this.step("stir", [me, before], 0, { out: this.blank, link: 7 })
        // El primero de todos no tiene uno antes: se mira ahora, con el movimiento hacia este
        if (!this.links.has(at - 2)) await this.step("stir", [before, me], 0, { out: this.blank, link: 6 })
      }
      // Más muestras donde no hay de dónde tomarlas prestadas, o donde ni con ellas basta: lo que se acaba de destapar, una gota, el pelo
      const known = Array.from({ length: past }, (_, i) => at - past + i).filter((k) => this.taken.has(k)).map((k) => this.taken.get(k)!)
      let list = await this.enlist([...known, me], gain, more.samples / samples)
      if (floored && !blended && !me.floored && list.ground) {
        this.ground = this.another()
        me.floored = true
        await write(1)
        list = await this.enlist([...known, me], gain, more.samples / samples)
      }
      const { counts, jumped } = list
      const cost = t.traceMore(counts, samples, more.from, from, this.rate || t.each * 2, t.waves ? undefined : this.stopped)
      // Con las unidades de trazado, lo que viene detrás se encarga sin esperar: la tarjeta lo encuentra al acabar esto
      if (t.waves) (this.tail = cost).catch(() => {})
      else {
        const rate = await cost
        if (rate === null) {
          this.taken.delete(at)
          this.touched = -1
          return null
        }
        this.rate = rate
      }
      if (counts.length) for (const what of me.floored ? [0, 1] as const : [0] as const) await write(what, true)
      if (me.skied || me.swept) {
        // El fondo y, detrás de los de todos los fotogramas, lo que arrastra el viento, si alguno lo lleva
        const bytes = this.width * this.height * this.ring * (scene.windy ? 16 : 8)
        this.sky ??= this.empty(bytes, this.gpu.usage.STORAGE)
        if (me.skied) await this.flow("behind", t, at)
        if (me.swept) await this.flow("drift", t, at)
      }
      this.check()
      return { jumped }
    } finally {
      t.dispose()
    }
  }

  /**
   * Hace la lista de los píxeles que necesitan más muestras, los que más primero, y dice a cuántos les toca cada tanda (una tanda son tantas como las
   * normales): la primera a todos, la última a unos pocos. Y en cuántos píxeles se ve el suelo invisible, y si la luz de la escena ha pegado un salto.
   */
  private async enlist(frames: readonly Taken[], gain: number, rounds: number): Promise<{ counts: number[]; ground: number; jumped: boolean }> {
    const { device } = this.gpu, own = frames.length - 1, floor = frames[own].floored, enc = device.createCommandEncoder()
    enc.clearBuffer(this.tally)
    device.queue.submit([enc.finish()])
    if (floor) await this.step("want", frames, own, { what: 1, film: this.film, out: this.blank, desk: this.image })
    await this.step("want", frames, own, { gain, film: this.film, out: this.blank, desk: this.image, both: floor })
    const [, ...all] = await this.fetch(this.tally, 516), of = all.slice(0, 256), paid = all.slice(256, 512), [ground, known, changed] = all.slice(512)
    const jumped = known > this.width * this.height * 0.1 && changed > known * JUMP, purse = jumped ? Infinity : paid.reduce((a, b) => a + b, 0) * COST
    // Con el doble de ruido hacen falta cuatro veces más muestras. Se sube el listón hasta que alcance
    let least = LEAST
    const due = (need: number): number => Math.min(rounds, Math.floor((need / least) ** 2)), cost = (): number => paid.reduce((sum, x, need) => sum + x * due(need), 0)
    while (least < 256 && cost() > purse) least *= 1.03
    const counts: number[] = []
    for (let r = rounds; r > 0; r--) {
      const needs = of.map((_, need) => need).filter((need) => due(need) === r), more = needs.reduce((sum, need) => sum + of[need], 0)
      if (more) await this.step("enlist", frames, own, { needs: [needs[0], needs.at(-1)!], out: this.film, desk: this.image })
      const so = (counts[r] ?? 0) + more
      if (so) counts[r - 1] = so
    }
    return { counts, ground, jumped }
  }
  private frames(window: readonly number[]): Taken[] {
    return window.map((k) => this.taken.get(k) ?? fail(k))
  }
  async join(at: number, window: readonly number[], ev: number): Promise<void> {
    const frames = this.frames(window), own = window.indexOf(at), gain = 2 ** (ev - 1.5), all = frames.reduce((n, x) => n + x.samples, 0), { blurred, floored, aired } = frames[own], { ground } = this
    await this.step("join", frames, own, { gain })
    await denoiseInto(this.gpu, this.film, this.width, this.height, 1, all >= CLEAN_GUIDES && !blurred && !aired, "light", this.image, this.pool)
    await this.step("stow", frames, own, { film: this.image })
    if (floored) {
      await this.step("join", frames, own, { what: 1 })
      await denoiseInto(this.gpu, this.film, this.width, this.height, 1, false, "shade", ground!.image, this.pool)
      await this.step("stow", frames, own, { what: 1, film: ground!.image })
    }
    this.check()
  }

  async show(at: number, window: readonly number[], ev: number, s: Omit<DevelopSettings, "denoise">): ReturnType<Reel["show"]> {
    const { width, height, ground } = this, n = width * height, frames = this.frames(window), own = window.indexOf(at), me = frames[own], how = { gain: 2 ** (ev - 1.5) }
    await this.step("settle", frames, own, { ...how, out: this.image })
    const floor = me.floored
    if (floor) await this.step("settle", frames, own, { ...how, gain: 1, what: 1, out: ground!.image })
    const { tail } = this, printed = await print(this.gpu, this.pool, {
      width, height, image: this.image, shade: floor ? ground!.image : null, sky: me.skied || me.swept ? { buffer: this.sky, at: me.skied ? (at % this.ring) * n * 2 : null, drift: me.swept ? this.dust(at) : null } : null, owners: { buffer: this.hist, at: (at % this.ring) * n * 8, objects: me.ids.length },
    }, { ...s, ...me.look, camera: me.camera, exposure: ev + (me.camera.ev ?? 0) })
    const image = Promise.all([printed.image, tail]).then(([{ rgba, spots }]) => {
      this.check()
      return { rgba, objects: spots.map(({ object, ...x }) => ({ id: me.ids[object], ...x })) }
    })
    image.catch(() => {})
    return { image }
  }
  private async fetch(src: any, count: number): Promise<Uint32Array> {
    const { device, usage: U, mapRead } = this.gpu, b = this.pool.take(this.gpu, Math.ceil(count / 4) * 16, U.COPY_DST | U.MAP_READ), enc = device.createCommandEncoder()
    enc.copyBufferToBuffer(src, 0, b, 0, count * 4)
    device.queue.submit([enc.finish()])
    await b.mapAsync(mapRead)
    const got = new Uint32Array(b.getMappedRange(0, count * 4).slice(0))
    b.unmap()
    this.pool.give(b)
    return got
  }
  close(): void {
    for (const b of this.own) b.destroy()
    this.pool.destroy()
    this.taken.clear()
  }
}
const fail = (k: number): never => { throw new KultureError("internal", `Falta el fotograma ${k} para limpiar los de alrededor.`) }
