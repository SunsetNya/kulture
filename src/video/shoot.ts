// El rodaje: un trabajo que calcula los fotogramas de un plano, uno a uno, y los va metiendo en el archivo. Tarda, así que va por su
// cuenta: se le pregunta por dónde va, se le cancela, y si algo lo corta sigue otro día por donde iba (kept.ts). Un render suelto pasa
// delante y el vídeo espera. La exposición se mide al principio en unos cuantos fotogramas y es la misma en todo el plano: si cada uno
// midiera la suya, la imagen respiraría.

import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import type { Background, SceneSettings } from "../core/scene.ts"
import { type DrawnSheet, joinSheet } from "../draw/pens.ts"
import { leaning } from "../draw/sway.ts"
import { type State, isShown, letPosesGo, meshed, neutralMesh, restTriangles, worldMatrix } from "../core/doc.ts"
import type { Eye } from "../core/eye.ts"
import { VERSION } from "../core/version.ts"
import { encodePNG } from "../look/png.ts"
import type { renderView } from "../look/render.ts"
import { readImage } from "../io/image.ts"
import { type Mat4, r3 } from "../math/vec.ts"
import { ready } from "../render/ready.ts"
import { packScene, varied } from "../render/scene.ts"
import { sameForm } from "../render/shutter.ts"
import { Stage } from "../render/stage.ts"
import type { DevelopSettings, EnvMap, PackedScene, Reel, Renderer } from "../render/types.ts"
import { photoCuts, photosOf } from "../tex/ir.ts"
import { photoStamp } from "../tex/photos.ts"
import { listens } from "../core/time.ts"
import type { Around } from "../render/around.ts"
import { reelStamp } from "../tex/reel.ts"
import { Kept, fingerprint } from "./kept.ts"
import { type Shot, lookingFrom } from "./shot.ts"
import { voiced } from "../sound/rehearse.ts"
import type { Soundtrack } from "../sound/track.ts"
import { MORE, Strip, cycleOf } from "./strip.ts"
import { Tape, groupStarts } from "./tape.ts"
import { writeGIF } from "./gif.ts"
import type { Titles } from "./titles.ts"
import { blend } from "./blend.ts"
import { dissolve, onBoard, onto, vanish } from "./clear.ts"
import { type Tiles, joinTiles } from "./sheet.ts"
import type { Finish } from "../lab/reel.ts"
import { CODER } from "./windows.ts"
import { Prints } from "./prints.ts"
import type { Spec } from "../io/save.ts"
import type { Wanted } from "../render/passes.ts"
import { type Seen, Watch, shrink } from "./watch.ts"
import { lazily } from "../core/lazy.ts"

const labLater = lazily(import.meta.url)<typeof import("../lab/reel.ts")>("../lab/reel.ts")
const renderLater = lazily(import.meta.url)<typeof import("../look/render.ts")>("../look/render.ts")
const titlesLater = lazily(import.meta.url)<typeof import("./titles.ts")>("./titles.ts")

export type Order = {
  state: State
  shot: Shot
  width: number
  height: number
  /** null: un boceto, dibujado como en `look` en vez de trazado. */
  render: { /** Las que junta cada píxel. En la tarjeta, contando las que le prestan los fotogramas de alrededor: cada uno se traza con la séptima parte. */ samples: number; gpuSamples?: number; /** Y en la tarjeta, las de un fotograma que va suelto: el que no se puede limpiar con los de alrededor. */ loneSamples?: number; denoise: boolean; /** Qué parte de cada fotograma está abierto el obturador: 0, nítido; 0,5, como en el cine. */ shutter: number; /** La luz que juntan el vidrio y los líquidos. */ caustics?: boolean; device?: "auto" | "gpu" | "cpu"; threads?: number; develop: Omit<DevelopSettings, "denoise"> } | null
  /** Dibujado, como un anime (src/draw/): cuántos fotogramas dura cada dibujo de lo que actúa, y lo demás que pide una imagen. Entonces `render` es null. */
  ink?: { who: object; asked: DrawnSheet; hold: number; background: Background; bloom: number }
  /** Fotogramas sueltos en algo que no es un PNG corriente: cómo se guardan (io/save.ts) y, en un EXR, los pases que llevan. Cada uno va por su cuenta, con todas sus muestras. */
  deep?: { spec: Spec; passes: Wanted | null; version: string }
  /** El mismo plano con la escena entera, si lo que se rueda es una de sus capas: con él se mide la luz. */
  gauge?: Shot
  /** Si el revelado (la exposición, el contraste, el fondo…) está animado: el de un fotograma, por los ajustes de la escena en ese instante. */
  vary?: (scene: SceneSettings) => Omit<DevelopSettings, "denoise">
  /** Todos los fotogramas en una sola imagen (video/sheet.ts). */
  tiles?: Tiles
  /** El acabado de cada fotograma (lab/reel.ts). Va debajo de los rótulos. */
  finish?: Finish
  /** Un vídeo o una foto detrás de lo que se rueda: la imagen de cada segundo, en RGB y a la medida del vídeo. `name`: cuál es. */
  behind?: { name: string; at: (t: number) => Uint8Array }
  /** Para gafas: la esfera desenrollada, o dos ojos. */
  around?: Around
  /** Sin sonido, aunque la escena lo tenga. */
  mute?: boolean
  /** Segundos como mucho; 0 = los que hagan falta. */
  maxSeconds: number
  file: string
  /** Dónde se guarda lo que va hecho. */
  keep: string
  /** Lo que hay que esperar antes de empezar (otro vídeo que va delante). */
  after?: Promise<unknown>
  renderer: Renderer | null
  image: (file: string) => EnvMap
}
/** Un fotograma acabado. */
type Frame = { px: Uint8Array; channels: 3 | 4; seen: readonly Seen[]; ev: number }
export type Status = "running" | "done" | "cancelled" | "failed"

/** De un fotograma que no se apoya en el anterior al siguiente: por ahí se puede retomar, y saltar al verlo. */
const GOP = 24
/** Cuánto se comprime: a esto no se le nota a simple vista. */
const QP = 20
/** En cuántos sitios se mide la luz, y a qué tamaño. */
const PROBES = 5, PROBE_WIDTH = 256, PROBE_SAMPLES = 24
/** Cuánto tapa el fundido del principio o el del final en un fotograma. */
export function veil(shot: Shot, i: number): number {
  if (!shot.fade) return 0
  const fps = shot.fps[0] / shot.fps[1], a = shot.fade.in ? i / (shot.fade.in * fps) : 1, b = shot.fade.out ? (shot.frames - 1 - i) / (shot.fade.out * fps) : 1
  return 1 - Math.max(0, Math.min(1, a, b))
}
/** La banda sonora de un plano, desde donde mira la cámara, y ya comprimida. null: no suena nada. */
export function voiceOf(state: State, shot: Shot, aspect: number, frames = shot.frames): ReturnType<typeof voiced> {
  const fps = shot.fps[0] / shot.fps[1]
  return voiced(state, { from: shot.from, to: shot.from + frames / fps, eye: (t) => lookingFrom(shot.at(Math.max(0, Math.min(shot.frames - 1, Math.round((t - shot.from) * fps)))), aspect) }, shot.fade)
}
/** Un poco de sitio para que otros encargos del mismo hilo se atiendan entre fotograma y fotograma. */
const breath = (): Promise<void> => new Promise((r) => setImmediate(r))

/** La escena sin lo que suena, que no cambia lo que se ve; menos si hay una cuenta que lo escucha. */
function unheard(state: State): object {
  return listens(state) ? state : { ...state, scene: { ...state.scene, sounds: [], mix: null } }
}
export class Shoot {
  readonly order: Order
  readonly watch: Watch
  status: Status = "running"
  error: string | null = null
  /** Exposición de cada plano, de corte a corte, en pasos (ninguna en un boceto, o mientras se mide). */
  evs: number[] = []
  device = ""
  /** Fotogramas que ya estaban hechos de otra vez. */
  resumed = 0
  /** Se espera antes de cada fotograma: para repartirse la tarjeta con otro proceso sin soltar lo que ya está colocado. */
  gate: (() => Promise<void>) | null = null
  /** Se paró por tiempo: lo demás queda para otro día. */
  truncated = false
  bytes = 0
  /** Lo que se escribe encima, y lo que se ha visto de si se lee. */
  readonly titles: Titles | null
  /** Lo que suena, cuando ya está hecho. */
  track: Soundtrack | null = null
  readonly warnings: string[] = []
  readonly done: Promise<void>
  /**
   * Se cumple con la primera escena ya montada, o al acabar. Quien quiera dibujar un boceto del plano, mejor después: antes tendría que triangularlo todo él
   * solo, y desde ahí hay un hueco, mientras acaba de compilarse el sombreador.
   */
  readonly laid: Promise<void>
  private lay: () => void = () => {}
  /** Los píxeles del último fotograma, para verlo sobre la marcha. */
  last: { rgba: ArrayLike<number>; channels: 3 | 4 } | null = null
  private readonly cuts: readonly number[]
  private stop = false
  /** Lo que no se mueve se coloca y se sube una vez. */
  private stage = new Stage()
  /** Quien limpia cada fotograma con los de alrededor (null: no se puede, cada uno por su cuenta), y el trozo sin cortes por el que va. */
  private reel: Reel | null | undefined
  private strip: Strip<{ image: Promise<Frame> }> | null = null
  /** El fotograma siguiente, montado mientras la tarjeta trazaba el de antes. */
  private early: { at: number; scene: PackedScene } | null = null
  /** ¿Se está midiendo la luz? */
  private gauging = false
  /** ¿Está ya hecho ese fotograma, de otra vez? */
  private has: (i: number) => boolean = () => false
  private began = performance.now()
  private ended = 0
  private made = 0
  private first = 0
  private tell: () => void

  /** `tell`: se llama con cada fotograma y al acabar. */
  constructor(order: Order, tell: () => void) {
    this.order = order
    this.tell = tell
    this.cuts = order.shot.cuts.map((c) => c.frame)
    this.titles = order.around ? null : titlesLater().titlesOf(order.state, order.width, order.height)
    this.watch = new Watch(order.width, order.height, order.shot.frames, this.cuts, this.meant())
    this.laid = new Promise((ok) => (this.lay = () => void setImmediate(ok)))
    this.done = this.run().catch((e) => {
      this.status = this.stop ? "cancelled" : "failed"
      if (!this.stop) this.error = (e as Error).message
    }).then(async () => {
      this.ended = performance.now()
      await this.strip?.rest()
      this.lay()
      this.reel?.close()
      this.stage.close()
      tell()
    })
  }

  get frames(): number {
    return this.watch.notes.length
  }
  get seconds(): number {
    return ((this.ended || performance.now()) - this.began) / 1000
  }
  /** Los segundos que faltan, por lo que han tardado los hechos; null si aún no se sabe. */
  get left(): number | null {
    return this.status !== "running" || this.made < 2 ? null : ((performance.now() - this.first) / 1000 / (this.made - 1)) * (this.order.shot.frames - this.frames)
  }
  cancel(): void {
    if (this.status !== "running") return
    this.stop = true
    this.order.renderer?.halt()
  }
  /** El último fotograma en PNG, para ver por dónde va: en pequeño, que hacerlo le quita tiempo al rodaje. */
  picture(): Buffer | null {
    const { width, height } = this.order, { last } = this, w = Math.min(width, 640), h = Math.max(1, Math.round((height * w) / width))
    return last && encodePNG(w, h, shrink(last.rgba, width, height, last.channels, w, h), 3, "photo")
  }

  /** Con qué se revela un fotograma. */
  private look(i: number): Omit<DevelopSettings, "denoise"> {
    const { vary, shot, render } = this.order
    return vary ? vary(shot.at(i).state.scene) : render!.develop
  }
  /** La exposición de un fotograma, que va por el corte número `plan`: la suya, si está animada, o la medida para ese trozo. */
  private evAt(i: number, plan: number): number {
    const own = this.order.vary && this.look(i).exposure
    return typeof own === "number" ? own : this.evs[plan]
  }

  private async run(): Promise<void> {
    const { order, watch } = this, { shot, width, height, file } = order
    await order.after
    this.began = performance.now()
    if (this.stop) throw new Error("cancelado")
    if (/[\\/]$/.test(file)) return this.loose(file)
    // Un boceto se hace en un momento: no merece la pena guardar nada
    const moving = /\.gif$/i.test(file) ? [] as Uint8Array[] : null, tiles = order.tiles ? [] as Uint8Array[] : null, studio = /\.mov$/i.test(file), key = order.render && !moving && !studio && !tiles && this.key(), starts = groupStarts(shot.frames, GOP, this.cuts), found = key ? Kept.open<{ evs: number[]; coder: string }>(order.keep, key, (n) => (n >= shot.frames ? shot.frames : starts.findLast((s) => s <= n) ?? 0)) : null
    // Lo que hizo un codificador de Windows que ya no es el mismo (o que ya no va) lo acaba el de aquí
    const kept = found, his = !!found?.done[0]?.coded.sets && found.head.coder !== CODER
    if (order.render) await this.prepare()
    if (kept) {
      for (const d of kept.done) watch.push(d.note, d.thumb)
      this.resumed = kept.done.length
      this.evs = kept.head.evs
    } else if (order.render) this.evs = await this.expose()
    const log = key ? kept ?? Kept.start(order.keep, key, { evs: this.evs, coder: CODER }) : null
    const tape = new Tape({
      width, height, fps: shot.fps, around: this.order.around, qp: QP, gop: GOP, cuts: this.cuts, ready: kept?.done.map((d) => d.coded) ?? [], ...(his ? {} : { outside: shot.frames }), ...(order.render ? { threads: 1 } : {}),
      onFrame: (i, coded) => log?.add({ note: watch.notes[i], thumb: watch.thumbs[i], coded }),
    })
    // Un .mov para montar, con su transparencia: se va escribiendo según sale
    const mov = studio ? new (await import("./mov.ts")).MovFile(file, { width, height, fps: shot.fps, alpha: this.clear }) : null
    try {
      const pace = { width, height }
      for (let i = this.resumed; i < shot.frames; i++) {
        if (order.maxSeconds > 0 && this.made && this.seconds + (this.left ?? 0) / Math.max(1, shot.frames - i) > order.maxSeconds) {
          this.truncated = true
          break
        }
        const plan = this.cuts.filter((c) => c <= i).length, { px, channels, seen } = order.render ? await this.trace(i, pace, this.evAt(i, plan)) : order.ink ? await this.inked(i) : this.draw(i), over = shot.mixed(i)
        if (this.stop) throw new Error("cancelado")
        if (over) {
          // En un fundido se ven las dos cámaras: la que toca y, encima, la otra
          const next = i < this.cuts[plan] ? plan + 1 : plan - 1, other = order.render ? await this.trace(i, pace, this.evAt(i, next), undefined, over.by) : order.ink ? await this.inked(i, over.by) : this.draw(i, over.by)
          this.merge(px, channels, other, over.k)
        }
        this.dress(i, px, channels, seen)
        // El archivo se queda con sus propios píxeles
        if (tiles) tiles.push(channels === 4 ? Uint8Array.from(px) : Uint8Array.from({ length: width * height * 4 }, (_, k) => (k % 4 === 3 ? 255 : px[Math.floor(k / 4) * 3 + (k % 4)])))
        else if (moving) moving.push(channels === 3 ? Uint8Array.from(px) : shrink(px, width, height, channels, width, height))
        else if (mov) mov.add(px, channels)
        else await tape.add(new Uint8Array(px), channels)
        if (!this.made++) this.first = performance.now()
        this.tell()
        await breath()
        if (this.stop) throw new Error("cancelado")
      }
      const pick = watch.chosen(), cover = watch.sheet([pick[pick.length >> 1]])
      const heard = order.mute || moving || tiles ? null : await voiceOf(order.state, shot, width / height, this.frames)
      this.track = heard?.track ?? null
      if (mov) {
        this.bytes = mov.end(heard && { channels: heard.track.channels, rate: heard.voice.rate })
        this.status = "done"
        return
      }
      const mp4 = tiles ? encodePNG(width * order.tiles!.columns, height * order.tiles!.rows, joinTiles(tiles, width, height, order.tiles!), 4, "photo") : moving ? writeGIF({ width, height, fps: shot.fps, frames: moving }) : await tape.finish(encodePNG(cover.w, cover.h, cover.px, 3, "photo"), heard?.voice)
      mkdirSync(dirname(file), { recursive: true })
      // De golpe: quien lo esté viendo no debe encontrarse medio archivo
      writeFileSync(`${file}.tmp`, mp4)
      renameSync(`${file}.tmp`, file)
      this.bytes = mp4.length
      this.status = "done"
      if (!this.truncated) log?.drop()
    } finally {
      tape.close()
      mov?.drop()
    }
  }

  /** ¿Se guarda con su transparencia? */
  get clear(): boolean {
    return !this.order.behind && (this.order.render?.develop.background ?? this.order.ink?.background) === "transparent"
  }
  /** Un fundido entre dos cámaras. */
  private merge(px: Uint8Array | Uint8ClampedArray, channels: 3 | 4, other: { px: ArrayLike<number>; channels: 3 | 4 }, k: number): void {
    if (this.clear || this.order.behind) dissolve(px, other.px, k)
    else blend(px, channels, other.px, k, other.channels)
  }
  /** Lo que va encima de la imagen, y se apunta cómo queda. */
  private dress(i: number, px: Uint8Array | Uint8ClampedArray, channels: 3 | 4, seen: readonly Seen[]): void {
    const { shot, width, height, ink, finish, behind } = this.order, { clear } = this
    if (behind) onto(px, behind.at(shot.time(i)))
    if (finish) { const done = labLater().finished(finish, px, channels, width, height, i, shot.time(i)); if (channels === 4) px.set(done); else for (let k = 0, p = 0; p < px.length; k += 4, p += 3) { px[p] = done[k]; px[p + 1] = done[k + 1]; px[p + 2] = done[k + 2] } }
    this.titles?.draw(px, channels, shot.time(i))
    // Lo transparente no se funde con un color: aparece y se va
    if (shot.fade) clear ? vanish(px, veil(shot, i)) : blend(px, channels, shot.fade.color, veil(shot, i))
    this.shown(i, px, channels, seen)
  }
  /** Se apunta cómo queda. */
  private shown(i: number, px: Uint8Array | Uint8ClampedArray, channels: 3 | 4, seen: readonly Seen[]): void {
    const { shot, width, height, ink } = this.order, { clear } = this, shown = clear ? onBoard(px, width, height) : px, k = clear ? 3 : channels
    this.watch.add(shot.time(i), shown, k, ink ? [] : this.castIn(seen))
    this.last = { rgba: shown, channels: k }
  }
  /** Un fotograma con toda su luz, o en 16 bits, y con sus pases: a su archivo. */
  private async deep(i: number, file: string, ev: number): Promise<{ px: Uint8Array; seen: readonly Seen[]; bytes: number }> {
    const { shot, width, height, render, renderer, deep: { spec, passes, version } = { spec: null!, passes: null, version: "" } } = this.order, { samples, gpuSamples, loneSamples = gpuSamples, denoise, device, threads, develop } = render!, [{ isDeep, isLight, savePicture }, { splitting, passChannels }] = await Promise.all([import("../io/save.ts"), import("../render/passes.ts")])
    for (;;) {
      if (this.stop) throw new Error("cancelado")
      const { state, camera } = shot.at(i), packed = this.pack(i, { width, height }, render!.shutter / 2), light = isLight(spec), split = passes && splitting(passes, packed.scene, state, { width, height }, camera ?? null, passes.passes.has("vector") ? { before: shot.at(Math.max(0, i - 1)).state, after: shot.at(Math.min(shot.frames - 1, i + 1)).state } : null)
      const out = await renderer!.frame(split ? varied(packed.scene, { parts: split.parts }) : packed.scene, { samples, gpuSamples: loneSamples, maxSeconds: 0, denoise, develop: { ...develop, exposure: ev }, device, threads, want: light ? "light" : "sixteen", ...(split ? { finish: split.finish } : {}) })
      if (!out) continue
      this.device = out.device.name
      this.heed(out.warnings)
      letPosesGo()
      const p = out.picture!, notes = { software: `Kulture ${version}`, "kulture:exposure": p.ev }
      if (p.split) {
        const { channels, notes: more } = passChannels(p.split.film, p.split.done as Parameters<typeof passChannels>[1], "ViewLayer", 2 ** p.ev, p.split.behind, p.split.shade)
        return { px: out.rgba, seen: out.objects, bytes: await savePicture(file, spec, { width, height, alpha: true, notes: { ...notes, ...more }, main: "ViewLayer.Combined.", layers: channels.map(({ name, as }) => ({ name, ...(as ? { as } : {}) })) }, { light: p.light!, layers: channels }) }
      }
      return { px: out.rgba, seen: out.objects, bytes: await savePicture(file, spec, { width, height, alpha: this.clear, ...(light ? { notes } : {}) }, light ? { light: p.light! } : isDeep(spec) ? { sixteen: p.sixteen! } : { eight: out.rgba }) }
    }
  }

  /** Fotogramas sueltos en una carpeta, sin comprimir, para montarlos después. Los que ya están no se repiten: borrar uno es pedirlo otra vez. */
  private async loose(dir: string): Promise<void> {
    const { order, watch } = this, { shot, width, height } = order, name = (i: number): string => join(dir, `${String(i + 1).padStart(5, "0")}.${order.deep?.spec.kind ?? "png"}`), pace = { width, height }
    mkdirSync(dir, { recursive: true })
    const since = order.render ? this.sameAs(dir) : 0, done = (i: number): boolean => existsSync(name(i)) && (!since || statSync(name(i)).mtimeMs >= since)
    if (order.render && !Array.from({ length: shot.frames }, (_, i) => i).every(done)) {
      await this.prepare()
      // La exposición medida se queda en la carpeta: lo que se ruede otro día tiene que casar
      const card = join(dir, "exposicion.json")
      this.evs = existsSync(card) && (!since || statSync(card).mtimeMs >= since) ? (JSON.parse(readFileSync(card, "utf8")) as number[]) : await this.expose()
      if (order.render.develop.exposure === "auto" && !(existsSync(card) && (!since || statSync(card).mtimeMs >= since))) writeFileSync(card, JSON.stringify(this.evs))
    }
    this.has = done
    const prints = new Prints(width, height)
    for (let i = 0; i < shot.frames; i++) {
      if (done(i)) {
        const was = readImage(readFileSync(name(i)), name(i))
        if (was.width !== width || was.height !== height) throw new Error(`"${name(i)}" mide ${was.width} × ${was.height} y ahora se pide ${width} × ${height}: borra la carpeta o usa otra`)
        const px = was.bits === 16 ? Uint8Array.from(was.data, (v) => v >> 8) : was.data
        watch.add(shot.time(i), this.clear && was.channels === 4 ? onBoard(px, width, height) : px, this.clear && was.channels === 4 ? 3 : (was.channels as 3 | 4), null)
        this.resumed++
        continue
      }
      if (order.maxSeconds > 0 && this.made && this.seconds + (this.left ?? 0) / Math.max(1, shot.frames - i) > order.maxSeconds) {
        this.truncated = true
        break
      }
      await this.gate?.()
      if (this.stop) throw new Error("cancelado")
      const plan = this.cuts.filter((c) => c <= i).length
      if (order.deep) {
        const got = await this.deep(i, name(i), this.evs[plan])
        this.shown(i, got.px, 4, got.seen)
        this.bytes += got.bytes
        if (!this.made++) this.first = performance.now()
        this.tell()
        await breath()
        continue
      }
      const { px, channels, seen } = order.render ? await this.trace(i, pace, this.evAt(i, plan)) : order.ink ? await this.inked(i) : this.draw(i), over = shot.mixed(i)
      if (over) {
        const next = i < this.cuts[plan] ? plan + 1 : plan - 1, other = order.render ? await this.trace(i, pace, this.evAt(i, next), undefined, over.by) : order.ink ? await this.inked(i, over.by) : this.draw(i, over.by)
        this.merge(px, channels, other, over.k)
      }
      this.dress(i, px, channels, seen)
      await prints.add(name(i), channels === 3 || this.clear ? new Uint8Array(px) : opaque(px, width * height))
      this.bytes = prints.bytes
      if (!this.made++) this.first = performance.now()
      this.tell()
      await breath()
    }
    await prints.finish()
    if (!order.deep) this.bytes = prints.bytes
    this.status = "done"
  }

  /** De qué escena es, vista cómo y con qué ajustes: si algo de eso cambia, es otro vídeo. */
  private key(): string {
    const { state, shot, width, height, render } = this.order, photos = photosOf([...state.materials.values()]).flatMap((p) => [photoStamp(p.maps), ...(p.video ? [reelStamp(p.video)] : [])])
    const { cast, notes: _, time: _t, at: _a, ...plan } = shot, eyes = [0, shot.frames >> 1, shot.frames - 1].map((i) => shot.at(i).eye)
    // Lo que suena no cambia los fotogramas
    return fingerprint(VERSION, GOP, QP, unheard(state), photos, plan, [...cast.keys()], eyes, width, height, { ...render, device: undefined, threads: undefined }, ...(this.order.finish ? [this.order.finish.asked] : []), ...(this.order.around ? [this.order.around] : []), ...(this.order.behind ? [this.order.behind.name] : []))
  }

  /**
   * Desde cuándo valen los fotogramas que haya en una carpeta (0: todos). Si se hicieron con la escena de otra manera, ninguno de los de antes: mezclados con
   * los nuevos, el vídeo saltaría de una a otra. La versión de Kulture no cuenta: un plano de varios días no se tira por ponerse al día. De qué escena son se
   * apunta aparte, y la carpeta solo lleva imágenes.
   */
  private sameAs(dir: string): number {
    const { state, shot, width, height, render, finish, around, behind, keep, deep } = this.order, card = join(keep, `carpeta-${fingerprint(dir)}.json`)
    const key = fingerprint(unheard(state), shot.from, shot.fps, shot.at(0).camera, shot.at(0).eye, width, height, { ...render, device: undefined, threads: undefined }, finish?.asked, around, behind?.name, deep && { ...deep, version: undefined, passes: deep.passes && [...deep.passes.passes] })
    let was: { key: string; since: number } | null = null
    try { was = JSON.parse(readFileSync(card, "utf8")) } catch {}
    if (was?.key === key) return was.since
    const since = was ? Date.now() : 0
    if (was && readdirSync(dir).some((f) => /^\d{5}\./.test(f))) this.heed(["La escena ha cambiado desde los fotogramas que había en la carpeta: los hago otra vez."])
    mkdirSync(keep, { recursive: true })
    writeFileSync(card, JSON.stringify({ key, since }))
    return since
  }

  /** La exposición de cada plano: la que pediría el fotograma de en medio de los que se miden. Tras un corte se mide otra vez. */
  private async expose(): Promise<number[]> {
    const { shot, width, height, render } = this.order, { exposure } = render!.develop, from = [0, ...this.cuts], out: number[] = []
    if (exposure !== "auto") return from.map(() => exposure)
    const wide = Math.min(PROBE_WIDTH, width), small = { width: wide, height: Math.max(16, Math.round((wide * height) / width)) }
    for (const [s, first] of from.entries()) {
      const last = (from[s + 1] ?? shot.frames) - 1, count = from.length > 1 ? 3 : PROBES, evs: number[] = []
      for (const i of new Set(Array.from({ length: count }, (_, k) => Math.round(first + ((k + 0.5) * (last - first)) / count)))) {
        // Una capa se revela con la luz que pide la escena entera
        this.gauging = !!this.order.gauge
        try {
          evs.push((await this.trace(i, small, "auto", PROBE_SAMPLES)).ev)
        } finally {
          this.gauging = false
        }
      }
      out.push(r3(evs.sort((a, b) => a - b)[evs.length >> 1]))
    }
    return out
  }

  /** Lo que tarda y no depende de cada fotograma: las mallas, en varios hilos, y a la vez los sombreadores. */
  private async prepare(): Promise<void> {
    const { state, shot, render, renderer } = this.order, { cast } = this.stage
    this.scout()
    const needs = { air: !!state.scene.fog || [...state.objects.values()].some((o) => o.volume), motion: this.stage.moving, stirs: this.stage.stirs, photos: photosOf([...state.materials.values()]).length > 0, picky: this.clear || !!this.order.behind || [...state.objects.values()].some((o) => o.visibleTo || o.role), cutout: [...state.materials.values()].some((m) => m.layers?.some((l) => l.set.photo && photoCuts(l.set.photo))), denoise: render!.denoise }
    // No se la espera: el primer fotograma ya lo hará
    if (render!.device !== "cpu" && render!.threads === undefined) void renderer?.warm?.(needs)
    // De cada malla del plano, la primera vez que sale; un líquido lleva otra en cada fotograma, y esas se hacen al llegar
    const { state: first } = shot.at(0)
    await ready(first, [...first.objects.values()].filter((o) => cast.has(o.id) && neutralMesh(o).nf > 0), { trees: (await renderer?.needsTrees?.(render!)) ?? true })
    if (this.stop) throw new Error("cancelado")
  }

  /**
   * Se apunta quién sale en algún momento del plano, quién se mueve y quién cambia de forma. Cada uno va guardado de otra manera, y sabiéndolo de
   * antemano no hay que rehacer la escena cada vez que algo arranca, aparece o se va: por una chispa de ochenta triángulos se rehacían cuatro millones.
   * Se mira en los datos, sin posar a nadie.
   */
  private scout(): void {
    const { shot, render } = this.order, { stage } = this, { benders, riders, cast } = stage, { state: first, eye } = shot.at(0), home = new Map<string, Mat4>()
    for (let i = 0, step = Math.ceil(shot.frames / 480); i < shot.frames; i += step) {
      const { state: s, eye: from } = shot.at(i)
      if (render?.shutter && eye && from && [eye, from].map((e) => [...e.eye, ...e.forward].join()).some((v, _, [a]) => v !== a)) stage.moving = true
      for (const o of s.objects.values()) {
        // Una luz o una cámara que cambia de un fotograma a otro
        if (render?.shutter && (o.light || o.camera) && !(o.light ? stage.stirs : stage.moving) && o !== first.objects.get(o.id)) (stage.moving = true), (stage.stirs ||= !!o.light)
        if (!meshed(o)) continue
        if (!cast.has(o.id) && isShown(s, o)) cast.add(o.id)
        const was = first.objects.get(o.id)
        if (!render?.shutter || !was || benders.has(o.id)) continue
        if (!sameForm(was, o)) { benders.add(o.id); riders.delete(o.id); stage.moving = stage.stirs = true; continue }
        if (riders.has(o.id)) continue
        const w = worldMatrix(s, o), h = home.get(o.id)
        if (!h) home.set(o.id, w)
        else if (w.some((v, j) => Math.abs(v - h[j]) > 1e-9)) (riders.add(o.id), (stage.moving = stage.stirs = true))
      }
    }
    letPosesGo()
  }

  /** Los fotogramas en los que la imagen cambia a propósito: aparece, se va o le entra un rótulo. */
  private meant(): Set<number> {
    const { shot } = this.order, fps = shot.fps[0] / shot.fps[1], out = new Set<number>(), around = (t: number): void => { for (let i = Math.floor((t - shot.from) * fps) - 1; i <= (t - shot.from + 0.3) * fps + 1; i++) out.add(i) }
    for (let i = 0; i < shot.frames; i++) if (veil(shot, i) > 0 || shot.mixed(i)) out.add(i)
    for (const c of this.titles?.cards ?? []) around(c.from), around(c.to - 0.25), c.words?.forEach((w) => around(w.from))
    return out
  }

  /** La escena de un fotograma. `half`: cuánto está abierto el obturador a cada lado, en fotogramas. */
  private pack(i: number, size: { width: number; height: number }, half: number, by?: string | null): ReturnType<typeof packScene> {
    const { render, image } = this.order, shot = this.gauging ? this.order.gauge! : this.order.shot, { state, eye, camera } = shot.at(i, i, by), { stage } = this
    this.early = null
    const during = (u: number): ReturnType<Shot["at"]> => shot.at(i, i - half + 2 * half * u, by)
    // Una medida de luz (sin obturador) va por el mismo camino que los fotogramas, con todo quieto: así deja las listas y el sombreador hechos para ellos
    const motion = !half && render!.shutter && stage.moving ? { from: state, to: state, at: () => state, ...(eye ? { eye: () => eye } : {}) } : half ? { from: during(0).state, to: during(1).state, at: (u: number) => during(u).state, ...(eye ? { eye: (u: number) => during(u).eye! } : {}) } : undefined
    const packed = packScene(state, { ...size, ...(eye ? { eye } : { camera }), ...(motion ? { motion } : {}), ...(render!.caustics ? { caustics: true } : {}), ...(this.clear || this.order.behind ? { sheer: true } : {}), ...this.order.around, image, stage })
    this.lay()
    this.heed(packed.warnings)
    return packed
  }
  private heed(warnings: readonly string[]): void {
    for (const w of warnings) if (!this.warnings.includes(w)) this.warnings.push(w)
  }

  /** Un fotograma limpiado con los de alrededor. null si aquí no se puede: sin tarjeta, sin sitio en ella, o pidiendo la imagen con su ruido. */
  private async cleaned(i: number, size: { width: number; height: number }, ev: number): Promise<Frame | null> {
    const { shot, render, renderer } = this.order, { denoise, device, threads, samples, gpuSamples } = render!, { cuts } = this, exposed = (at: number): number => (this.order.vary ? this.evAt(at, cuts.filter((c) => c <= at).length) : ev)
    if (this.reel === undefined) this.reel = denoise && device !== "cpu" && threads === undefined && shot.frames > 1 ? await renderer!.reel(size.width, size.height) : null
    const { reel } = this
    if (!reel) return null
    const plan = cuts.filter((c) => c <= i).length, span = [plan ? cuts[plan - 1] : 0, (cuts[plan] ?? shot.frames) - 1] as const
    if (this.strip?.span[0] !== span[0]) {
      // Entre todos los que se juntan suman las que se piden. Cada uno sigue donde lo dejó el anterior: a lo quieto le llegan todas distintas, y siempre las mismas
      const turn = Math.min(cycleOf(reel.how), span[1] - span[0] + 1), each = Math.max(1, Math.ceil((gpuSamples ?? samples) / turn))
      this.early = null
      this.strip = new Strip<{ image: Promise<Frame> }>(span, {
        take: async (at, since) => {
          for (;;) {
            if (this.stop) throw new Error("cancelado")
            const half = render!.shutter / 2, scene = this.early?.at === at ? this.early.scene : this.pack(at, size, half).scene, of = (at - span[0]) % turn
            this.early = null
            const done = await reel.take(scene, at, { from: of * each, samples: each, more: { from: (turn + of * MORE) * each, samples: MORE * each }, past: Math.min(reel.how.reach, at - since), ev: exposed(at), environment: this.look(at).background === "environment", meanwhile: () => {
              if (at === span[1] || this.stop) return
              // Si no se puede montar, se dirá cuando le toque
              try {
                const { scene } = this.pack(at + 1, size, half)
                // Y lo que más cuesta de ponerlo en la tarjeta: las mallas con un gesto, al abrir el obturador y al cerrarlo
                for (const { soft } of scene.figures ?? []) if (soft) for (const k of new Set([0, soft.frames - 1])) restTriangles(soft.pose(k).o)
                this.early = { at: at + 1, scene }
              } catch {}
            } })
            letPosesGo()
            // Si un render suelto ha pasado delante, este otra vez
            if (done) return done.jumped
          }
        },
        join: (at, window) => reel.join(at, window, exposed(at)),
        show: async (at, around) => { const ev = exposed(at), { image } = await reel.show(at, around, ev, this.look(at)); return { image: image.then(({ rgba, objects }) => ({ px: rgba, channels: 4, seen: objects, ev })) } },
      }, reel.how)
    }
    this.device = reel.name
    try {
      const { image } = await this.strip.get(i)
      image.catch(() => {})
      // Mientras la tarjeta acaba este, se le va encargando lo que pide el siguiente
      if (!this.has(i + 1)) this.strip.ahead(i + 1)
      return await image
    } catch (e) {
      if (this.stop) throw e
      this.heed([`La tarjeta gráfica no ha podido limpiar cada fotograma con los de alrededor (${(e as Error).message}): los hago de uno en uno, con todas sus muestras.`])
      await this.strip.rest()
      reel.close()
      this.strip = this.reel = this.early = null
      return null
    }
  }

  private async trace(i: number, size: { width: number; height: number }, exposure: number | "auto", probe?: number, by?: string | null): Promise<Frame> {
    const { render, renderer } = this.order, { samples, gpuSamples, loneSamples = gpuSamples, denoise, device, threads } = render!, develop = this.look(i)
    // La otra cámara de un fundido se ve unos pocos fotogramas: va suelta
    const made = !probe && by === undefined && exposure !== "auto" ? await this.cleaned(i, size, exposure) : null
    if (made) return made
    // Montar otra cosa a la vez que el siguiente los mezclaría: comparten el escenario
    await this.strip?.rest()
    const packed = this.pack(i, size, probe ? 0 : render!.shutter / 2, by)
    for (;;) {
      if (this.stop) throw new Error("cancelado")
      const out = await renderer!.frame(packed.scene, {
        samples: probe ?? samples, ...(probe ? {} : { gpuSamples: loneSamples }), maxSeconds: 0, denoise: denoise && !probe, develop: { ...develop, exposure }, device, threads,
      })
      // Un render suelto ha pasado delante: este fotograma, otra vez
      if (!out) continue
      this.device = out.device.name
      this.heed(out.warnings)
      letPosesGo()
      return { px: out.rgba, channels: 4, seen: out.objects, ev: out.stats.exposure.ev - (probe ? packed.scene.camera.ev ?? 0 : 0) }
    }
  }

  /**
   * Un fotograma de anime. Lo que actúa (los personajes: lo que lleva huesos o gestos, y lo que cuelga de ellos) va a doses: cada dibujo dura `hold` fotogramas, contados desde
   * el corte. La cámara y el decorado se mueven en todos. Es el ritmo del dibujo a mano; con todo a la vez, se ve un muñeco.
   */
  private async inked(i: number, by?: string | null): Promise<Frame> {
    const { shot, width, height, image, ink, vary } = this.order, { who, asked, hold } = ink!, { background, bloom = 0 } = vary ? vary(shot.at(i, i, by).state.scene) : ink!, first = Math.max(0, ...this.cuts.filter((c) => c <= i)), on = first + Math.floor((i - first) / hold) * hold
    const { state: now, eye, camera } = shot.at(i, i, by), state = on === i ? now : { ...now, objects: held(now, shot.at(on, on, by).state) }
    await ready(state, [...state.objects.values()].filter((o) => isShown(state, o)), { trees: true })
    if (this.stop) throw new Error("cancelado")
    const lean = leaning(state, joinSheet(state.scene.drawn, asked).paint?.wind, shot.time(i))
    const packed = packScene(state, { width, height, ...(eye ? { eye } : { camera }), image, stage: this.stage, ...(lean ? { lean } : {}) }), { sketch } = await import("../draw/sketch.ts"), out = await sketch(who, state, packed.scene, { asked, height, background, bloom, time: shot.time(i) })
    this.heed(packed.warnings.filter((w) => !/luz|luces|entorno/i.test(w)))
    this.lay()
    this.device = out.device
    letPosesGo()
    return { px: out.rgba, channels: 4, seen: [], ev: 0 }
  }

  /** Un fotograma dibujado, como los de `look`: en una décima de segundo se ve qué pasa y desde dónde. */
  private draw(i: number, by?: string | null): { px: Uint8ClampedArray; channels: 3 | 4; seen: readonly Seen[] } {
    const { canvas, spots } = sketched(this.order, i, by)
    this.device = "boceto"
    letPosesGo()
    return { px: canvas.px, channels: 3, seen: spots.filter((s) => s.pixels > 0) }
  }

  /** Cada protagonista puede llevar varias mallas: aquí, todas juntas. */
  private castIn(seen: readonly Seen[]): Seen[] {
    return [...this.order.shot.cast].map(([id, ids]) => {
      const all = seen.filter((s) => ids.has(s.id))
      return { id, pixels: all.reduce((n, s) => n + s.pixels, 0), px: [Math.min(...all.map((s) => s.px[0])), Math.min(...all.map((s) => s.px[1])), Math.max(...all.map((s) => s.px[2])), Math.max(...all.map((s) => s.px[3]))] as const }
    })
  }
}

/** Los objetos de ahora, con lo que actúa como estaba en `then`. */
export function held(now: State, then: State): State["objects"] {
  const acts = new Map<string, boolean>(), act = (id: string): boolean => {
    let a = acts.get(id)
    if (a === undefined) {
      const o = now.objects.get(id)
      acts.set(id, (a = !!o && (!!o.rig || !!o.skin || !!o.morphs || (!!o.parent && act(o.parent)))))
    }
    return a
  }
  return new Map([...now.objects].map(([id, o]) => [id, (act(id) && then.objects.get(id)) || o]))
}

/** Los mismos píxeles sin su transparencia. */
function opaque(px: Uint8Array | Uint8ClampedArray, n: number): Uint8Array {
  const out = new Uint8Array(n * 3)
  for (let i = 0, a = 0, b = 0; i < n; i++, a += 4, b += 3) {
    out[b] = px[a]
    out[b + 1] = px[a + 1]
    out[b + 2] = px[a + 2]
  }
  return out
}

/** Un fotograma del plano dibujado como en `look`. */
export function sketched({ shot, width, height }: Pick<Order, "shot" | "width" | "height">, i: number, by?: string | null): ReturnType<typeof renderView> {
  const now = shot.at(i, i, by), { state } = now, aspect = width / height, from: Eye = lookingFrom(now, aspect)
  return renderLater().renderView(state, { view: "persp", through: { name: "", eye: from, aspect }, size: Math.max(width, height), mode: "shaded", wire: false, grid: false, labels: false, bones: false, zoom: 1, title: "", lines: 0 })
}
