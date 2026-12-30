// Los trabajos de render: van por pasadas con un presupuesto de tiempo y entregan la imagen (PNG) con sus números.
// Quien traza es un Backend: la tarjeta gráfica (src/gpu/backend.ts) o los hilos de JavaScript (cpu.ts).
// Un solo trabajo a la vez: lanzar otro cancela el anterior. La escena se fotografía al empezar (es inmutable), así
// que seguir modelando no afecta a un render en marcha.

import { encodePNG } from "../look/png.ts"
import { KultureError } from "../core/errors.ts"
import { closeGpu, gpuReady, gpuSpare, gpuUnavailableReason, openGpu } from "../gpu/device.ts"
import { gpuBackend } from "../gpu/backend.ts"
import { warmUpDenoiser } from "../gpu/denoise.ts"
import { warmUp } from "../gpu/tracer.ts"
import { GpuReel } from "../gpu/temporal.ts"
import { cpuBackend, defaultThreads } from "./cpu.ts"
import { type Negative, createFilm, denoise, develop, lightFilm, negative } from "./post.ts"
import { type Behind, EDGE, FIRST, VEIL, enough, nextRound } from "./clean.ts"
import { strange } from "./lens.ts"
import { STILL } from "./types.ts"
import type { Backend, Clean, Lamp, PackedScene, Picture, Film, RenderOptions, RenderOutcome, RenderProgress, Renderer, Reel, DevelopSettings, ImageStats } from "./types.ts"

/** Por debajo de tantas muestras en total, los hilos acaban antes de lo que tarda en encenderse la tarjeta. */
const SMALL = 300_000

/** Los fotogramas de un vídeo no se convierten en PNG ni se guardan: solo interesan sus píxeles. */
const NOTHING = Buffer.alloc(0)

type Job = {
  id: string
  /** Un fotograma de vídeo: no se cuenta, no se guarda y no se puede volver a revelar. */
  bare: boolean
  scene: PackedScene
  opts: RenderOptions
  film: Film
  /** Parando en cada punto cuando está limpio: cuántas ha recibido de media, el que menos, y qué parte está limpia. */
  spread?: { mean: number; least: number; clean: number }
  /** Muestras completas en la película, y cuántas se quieren. */
  samples: number
  of: number
  status: RenderOutcome["status"]
  truncated: boolean
  cancel: boolean
  device: { kind: "gpu" | "cpu"; name: string }
  /** Cómo parar los hilos sin esperar a que acaben su tesela. */
  halt: () => void
  times: { start: number; prepare: number; trace: number; denoise: number; encode: number; total: number }
  warnings: string[]
  /** Última imagen revelada (sin filtro) mientras trabaja, y la final. */
  preview: { rgba: Uint8Array; hasAlpha: boolean; stats: ImageStats; samples: number; halo?: Float32Array } | null
  /** La luz ya filtrada por la red neuronal: volver a revelar no la repite. */
  /** Su luz sin curva, para el laboratorio (src/lab/), mientras no se revele de otra manera. */
  lit?: Negative
  clean: Clean | null
  /** ¿Se ha revelado sin ruido? */
  filtered: boolean
  /** Lo que ha dejado `opts.finish` de una imagen por partes, y su luz, ya hecha para guardarla. */
  split?: unknown
  light?: Negative
  /** Y de una por luces, lo que pone cada grupo. */
  lamps?: Float32Array[]
  final: RenderOutcome | null
  error?: string
}

function wipe(film: Film): void {
  delete film.sheets
  for (const v of Object.values(film)) if (ArrayBuffer.isView(v)) (v as Float32Array).fill(0)
}

/** Una luz ya media por punto, expuesta y con la opacidad de la película, como la quiere un EXR. */
function bareLight(film: Film, samples: number, light: Float32Array, gain: number): Float32Array {
  const { alpha } = film, out = new Float32Array(alpha.length * 4)
  for (let i = 0, k = 0, o = 0; i < alpha.length; i++, k += 3, o += 4) {
    out[o] = light[k] * gain
    out[o + 1] = light[k + 1] * gain
    out[o + 2] = light[k + 2] * gain
    out[o + 3] = alpha[i] >= samples ? 1 : Math.max(0, alpha[i] / samples)
  }
  return out
}

const NONE = { f: new Float32Array(0), u16: new Uint16Array(0), u8: new Uint8Array(0) }
/** Lo que hace falta de una escena ya trazada para volver a revelarla: sin sus triángulos ni sus texturas, que pueden pasar del giga. */
const spent = (scene: PackedScene): PackedScene => {
  const heavy = { bvh: null!, normals: NONE.f, triObj: NONE.u16, triSlot: NONE.u8, triFlags: NONE.u8, objects: scene.objects.map(({ id }) => ({ id }) as PackedScene["objects"][number]), stage: undefined, figures: undefined, glow: undefined }
  // Campo a campo: leer el árbol o los triángulos solo para tirarlos obligaría a hacerlos
  const light = Object.keys(scene).filter((k) => !(k in heavy)).map((k) => [k, scene[k as keyof PackedScene]])
  return { ...Object.fromEntries(light), ...heavy } as PackedScene
}

function objectBoxes(scene: PackedScene, film: Film): RenderOutcome["objects"] {
  const n = scene.objects.length
  const box = new Int32Array(n * 4), count = new Uint32Array(n)
  for (let i = 0; i < n; i++) {
    box[i * 4] = box[i * 4 + 1] = 1e9
    box[i * 4 + 2] = box[i * 4 + 3] = -1
  }
  const w = film.width
  for (let i = 0; i < film.objId.length; i++) {
    const k = film.objId[i] - 1
    if (k < 0 || k >= n) continue
    const x = i % w, y = (i - x) / w
    count[k]++
    if (x < box[k * 4]) box[k * 4] = x
    if (y < box[k * 4 + 1]) box[k * 4 + 1] = y
    if (x > box[k * 4 + 2]) box[k * 4 + 2] = x
    if (y > box[k * 4 + 3]) box[k * 4 + 3] = y
  }
  const out: RenderOutcome["objects"] = []
  for (let k = 0; k < n; k++) if (count[k]) out.push({ id: scene.objects[k].id, px: [box[k * 4], box[k * 4 + 1], box[k * 4 + 2], box[k * 4 + 3]], pixels: count[k] })
  return out.sort((a, b) => b.pixels - a.pixels)
}

/** Con cuántas muestras se decide cuántas salen del mismo sitio de un punto (splitFor en gpu/backend.ts). Parando donde está limpio, las que reciben casi todos: con las del tope, un canto se quedaría con cuatro sitios. */
const sharing = (o: RenderOptions): number => { const n = o.gpuSamples ?? o.samples; return o.noise && o.noise > STILL ? Math.min(n, FIRST) : n }
/** Lo que baila un punto que tapa el fondo a medias se ve tal cual; su luz pasa antes por la red. Con el entorno detrás y desenfoque, las dos cosas. */
function behindOf({ opts: { develop: d, denoise }, film }: Job): Behind {
  const veil = !denoise || (d.background === "environment" && film.bg) ? 1 : VEIL, edge = denoise ? EDGE : 1, tone = (hex: string): number => { const v = parseInt(hex.slice(1), 16); return (0.2126 * ((v >> 16) & 255) + 0.7152 * ((v >> 8) & 255) + 0.0722 * (v & 255)) / 255 }
  if (d.backdrop || d.background === "transparent" || d.background === "environment") return { back: -1, veil, edge }
  return { back: typeof d.background === "string" ? tone(d.background) : (tone(d.background.top) + tone(d.background.bottom)) / 2, veil, edge }
}

export function createRenderer(cfg: { threads?: number; onProgress?: (p: RenderProgress) => void } = {}): Renderer {
  const jobs = new Map<string, Job>()
  let counter = 0
  let current: Job | null = null
  let lastDone: Job | null = null
  /** Con qué se identifica este renderizador al pedir la tarjeta: se suelta cuando nadie la usa. */
  const owner = {}
  let running: Promise<unknown> = Promise.resolve()
  /** La película del último fotograma de vídeo: ocupa decenas de megas y el siguiente mide lo mismo. */
  let spare: Film | null = null
  const halt = (job: Job) => {
    job.cancel = true
    job.halt()
  }

  const settings = (job: Job, denoise: boolean): DevelopSettings => ({ ...job.opts.develop, floor: job.opts.develop.floor || !!job.scene.catches, sheer: !!job.scene.sheer, denoise, haze: !!job.scene.haze || !!job.scene.veils, glare: job.scene.glare, env: job.scene.env, envMap: job.scene.envMap, sun: job.scene.sun, camera: job.scene.camera, bias: job.scene.camera.ev, aerial: job.scene.aerial, drift: job.scene.drift })

  const outcome = (job: Job, img: { rgba: Uint8Array; hasAlpha: boolean; stats: ImageStats }, samples: number): RenderOutcome => {
    const t0 = performance.now()
    let png: Buffer
    if (job.bare || (job.opts.raw && job.status === "done")) png = NOTHING
    else if (img.hasAlpha) png = encodePNG(job.film.width, job.film.height, img.rgba, 4, "photo")
    else {
      const n = job.film.width * job.film.height
      const rgb = new Uint8Array(n * 3)
      for (let i = 0; i < n; i++) {
        rgb[i * 3] = img.rgba[i * 4]
        rgb[i * 3 + 1] = img.rgba[i * 4 + 1]
        rgb[i * 3 + 2] = img.rgba[i * 4 + 2]
      }
      png = encodePNG(job.film.width, job.film.height, rgb, 3, "photo")
    }
    const encode = (performance.now() - t0) / 1000
    const t = job.times
    return {
      job: job.id, status: job.status, width: job.film.width, height: job.film.height,
      samples, of: job.of, truncated: job.truncated, device: job.device,
      seconds: { total: t.total || (performance.now() - t.start) / 1000, prepare: t.prepare, trace: t.trace, denoise: t.denoise, encode },
      raysPerSecond: t.trace > 0 ? ((job.spread?.mean ?? samples) * job.film.width * job.film.height) / t.trace : 0,
      ...(job.spread && job.opts.noise! > STILL ? { spread: { mean: job.spread.mean, clean: job.spread.clean } } : {}), ...(job.opts.raw ? { rgba: img.rgba } : {}),
      stats: img.stats, objects: job.film.slim ? [] : objectBoxes(job.scene, job.film), png, warnings: job.warnings, ...(job.error ? { error: job.error } : {}),
    }
  }

  /** La luz de un trabajo, sin curva, con la exposición con la que se ve. */
  const lightOf = (job: Job, ev: number): Negative => negative(job.film, Math.max(1, job.samples), { ...settings(job, job.filtered), exposure: ev, bias: 0 }, job.clean, !!job.film.parts)
  /** La imagen de un trabajo acabado, en 16 bits o la luz sin curva. */
  const pictureOf = (job: Job, how: "sixteen" | "light"): Picture => {
    // Con la misma exposición con la que se ha visto
    const { width, height } = job.film, { ev } = job.final!.stats.exposure, s = { ...settings(job, job.filtered), exposure: ev, bias: 0 }, samples = Math.max(1, job.samples)
    if (how === "light") {
      const { behind, shade, ...rest } = job.light?.ev === ev ? job.light : lightOf(job, ev)
      delete job.light
      return { width, height, ...rest, ...(job.split ? { split: { done: job.split, film: job.film, behind: behind!, shade: shade ?? null } } : {}) }
    }
    const { deep, hasAlpha } = develop(job.film, samples, s, job.clean, true)
    return { width, height, ev, hasAlpha, sixteen: deep! }
  }

  /** Lo que se ve con solo un grupo de luces: lo demás de la imagen, igual. */
  const lampOf = (job: Job, light: Float32Array, want: { light: boolean | "bare"; eight: boolean; sixteen: boolean }): Lamp => {
    const { film } = job, { width, height } = film, samples = Math.max(1, job.samples), s: DevelopSettings = { ...settings(job, true), exposure: job.final!.stats.exposure.ev, bias: 0, background: "transparent", backdrop: undefined, floor: false, sheer: false }, clean = { light, shade: null }
    const seen = want.eight || want.sixteen ? develop(film, samples, s, clean, want.sixteen) : null, out: Omit<Lamp, "look"> = { ...(want.light === "bare" ? { bare: { light, gain: 2 ** (s.exposure as number) } } : want.light ? { light: bareLight(film, samples, light, 2 ** (s.exposure as number)) } : {}), ...(want.eight ? { eight: seen!.rgba } : {}), ...(want.sixteen ? { sixteen: seen!.deep! } : {}) }
    if (seen) return { ...out, look: { width, height, px: seen.rgba } }
    // Solo para enseñarla: en pequeño, que revelar entera cada luz costaría más que hacerlas
    const k = Math.max(1, Math.ceil(width / 480)), w = Math.max(1, Math.floor(width / k)), h = Math.max(1, Math.floor(height / k)), small = createFilm(w, h), mean = new Float32Array(w * h * 3), one = 1 / (k * k)
    for (let y = 0, o = 0; y < h; y++) for (let x = 0; x < w; x++, o++) for (let j = 0; j < k; j++) for (let i = 0, p = (y * k + j) * width + x * k; i < k; i++, p++) {
      small.alpha[o] += (film.alpha[p] / samples) * one
      for (let c = 0; c < 3; c++) mean[o * 3 + c] += light[p * 3 + c] * one
    }
    small.colorA.set(mean)
    return { ...out, look: { width: w, height: h, px: develop(small, 1, s, { light: mean, shade: null }).rgba } }
  }

  /** Quién traza este trabajo. Fijar los hilos (pruebas) o pedir "cpu" deja fuera la tarjeta. */
  async function pickBackend(job: Job, avoidGpu: boolean): Promise<Backend> {
    const { scene, opts } = job
    const wish = opts.device ?? "auto", fixed = opts.threads ?? cfg.threads
    const small = scene.width * scene.height * opts.samples < SMALL
    const stopped = () => job.cancel
    if (!avoidGpu && wish !== "cpu" && fixed === undefined && (wish === "gpu" || !small || gpuReady())) {
      const gpu = await openGpu(owner)
      // La tarjeta por software (WARP) solo si se pide a mano: es mucho más lenta que los hilos
      if (gpu) {
        try {
          return await gpuBackend(gpu, scene, job.film, stopped, sharing(opts), opts.scales)
        } catch (e) {
          if ((e as { code?: string }).code !== "unsupported" && gpuSpare(gpu)) return pickBackend(job, false)
          if (wish === "gpu") throw e
          job.warnings.push(`La tarjeta gráfica no puede con esta escena (${(e as Error).message}): sigo con el procesador, bastante más lento.`)
        }
      } else if (wish === "gpu") throw new KultureError("unsupported", `Sin tarjeta gráfica: ${gpuUnavailableReason()}.`, { path: "device" })
      else if (!small) job.warnings.push(`Sin tarjeta gráfica (${gpuUnavailableReason()}): traza el procesador, unas treinta veces más lento.`)
    }
    if (opts.thin) wipe(job.film)
    const b = await cpuBackend(scene, job.film, fixed ?? (small ? 0 : defaultThreads()), stopped, job.warnings)
    job.halt = b.stop
    if (job.cancel) b.stop()
    return b
  }

  async function run(job: Job): Promise<RenderOutcome> {
    const { opts } = job
    const now = opts.now ?? (() => performance.now())
    const started = now()
    let backend: Backend | null = null
    try {
      for (let avoidGpu = false; ; ) {
        const tPrep = performance.now()
        backend = await pickBackend(job, avoidGpu)
        job.device = { kind: backend.device, name: backend.name }
        job.of = backend.device === "gpu" ? opts.gpuSamples ?? opts.samples : opts.samples
        job.times.prepare += (performance.now() - tPrep) / 1000
        try {
          await trace(job, backend, now, started)
          const tDen = performance.now()
          job.status = job.cancel ? "cancelled" : "done"
          await backend.sync(!!opts.thin && !!opts.denoise && !!backend.denoise && !job.film.bg, opts.denoise && !!backend.denoise && !job.cancel && !job.scene.parts?.guides)
          const filter = opts.denoise && !job.cancel && job.samples > 0
          if (filter && backend.denoise) job.clean = await backend.denoise(job.samples, job.spread?.least)
          job.filtered = filter
          // Los pases los acaba la tarjeta mientras aquí se revela
          let told: (gain: number) => void = () => {}, parting: Promise<unknown> | null = null
          const { parts: onCard } = backend
          if (job.film.parts && opts.finish && job.status === "done" && onCard) {
            parting = opts.finish(job.film, Math.max(1, job.samples), job.clean, { parts: (light, objects, materials, plan) => onCard(job.samples, light, objects, materials, plan, job.spread?.least), gain: new Promise<number>((on) => (told = on)) })
            parting.catch(() => {})
            await new Promise((on) => setImmediate(on))
          }
          const lamps = job.status === "done" ? backend.lamps?.(job.samples, job.clean?.light ?? null, job.spread?.least) : undefined
          if (lamps) {
            lamps.catch(() => {})
            await new Promise((on) => setImmediate(on))
          }
          let img: ReturnType<typeof develop>
          try {
            img = develop(job.film, Math.max(1, job.samples), settings(job, filter), job.clean)
          } catch (e) {
            // Que no se quede nadie esperando a la exposición
            told(1)
            await parting?.catch(() => {})
            throw e
          }
          if (lamps) job.lamps = await lamps
          if (parting) {
            told(2 ** img.stats.exposure.ev)
            await new Promise((on) => setImmediate(on))
            job.light = lightOf(job, img.stats.exposure.ev)
            job.split = await parting
          } else if (job.film.parts && opts.finish && job.status === "done") job.split = await opts.finish(job.film, Math.max(1, job.samples), job.clean ?? (filter ? { light: denoise(job.film, job.samples), shade: null } : null), { ...(filter && backend.denoisePart ? { denoise: (at) => backend!.denoisePart!(job.samples, at) } : {}), gain: 2 ** img.stats.exposure.ev })
          job.times.denoise = (performance.now() - tDen) / 1000
          job.times.total = (performance.now() - job.times.start) / 1000
          job.final = outcome(job, img, job.samples)
          if (job.bare) job.preview = { ...img, samples: job.samples }
          // Una capa no: volver a revelar «la última» es volver a la imagen entera
          else if (job.status === "done" && !opts.raw) lastDone = job
          break
        } catch (e) {
          if (backend.device !== "gpu") throw e
          // La tarjeta se cayó a medias (el controlador se reinició, sin memoria…): se empieza de nuevo con ella de otra manera o, si no queda, sin ella
          backend.close()
          avoidGpu = !backend.spare?.()
          if (avoidGpu && opts.device === "gpu") throw e
          job.warnings.push(`La tarjeta gráfica falló (${(e as Error).message}): he empezado de nuevo ${avoidGpu ? "con el procesador, bastante más lento" : "con ella, de otra manera"}.`)
          wipe(job.film)
          job.samples = 0
          job.status = "running"
          job.preview = job.clean = null
          delete job.light
        }
      }
    } catch (e) {
      job.status = "failed"
      job.error = (e as Error).message
      job.times.total = (performance.now() - job.times.start) / 1000
      job.final = outcome(job, develop(job.film, Math.max(1, job.samples), settings(job, false)), job.samples)
    }
    backend?.close()
    job.scene = spent(job.scene)
    if (current === job) current = null
    if (!job.bare) cfg.onProgress?.({ job: job.id, samples: job.samples, of: job.of, seconds: job.times.total, status: job.status })
    return job.final!
  }

  /** Las pasadas, hasta tener todas las muestras o gastar el tiempo. Siempre acaba en pasada completa. */
  async function trace(job: Job, backend: Backend, now: () => number, started: number): Promise<void> {
    const { opts } = job, { adapt } = backend, n = job.film.width * job.film.height, look = opts.noise && adapt ? { noise: opts.noise, first: Math.min(job.of, Math.max(job.scene.caustics ? 4 * FIRST : FIRST, adapt.split * 4)) } : null
    let going = n, taken = 0, gain = 0
    if (look) job.spread = { mean: 0, least: look.first, clean: 0 }
    let perSample = 0, lastPreview = performance.now(), previewCost = 0
    const tTrace = performance.now()
    while (job.samples < job.of && !job.cancel) {
      if (look && job.samples >= look.first) {
        // ¿A cuántos les falta? Los demás ya no reciben más
        gain ||= 2 ** ((opts.develop.exposure === "auto" ? await adapt!.meter(job.samples, opts.develop.tone, job.scene.glare ?? 0) : opts.develop.exposure) + (job.scene.camera.ev ?? 0))
        going = await adapt!.judge(job.samples, look.noise, gain, { ...behindOf(job), wide: !!job.scene.caustics })
        job.spread!.clean = 1 - going / n
        if (enough(going, n, job.samples, look.noise)) break
      }
      const some = look && job.samples >= look.first, next = some ? (look.noise <= STILL ? job.of : nextRound(job.samples, job.of, adapt!.split)) : backend.nextTotal(job.samples, look?.first ?? job.of, perSample)
      if (opts.maxSeconds > 0 && job.samples > 0) {
        // No se empieza una pasada que no cabe
        const elapsed = (now() - started) / 1000
        if (elapsed + (next - job.samples) * perSample * (going / n) * 1.1 + job.times.denoise > opts.maxSeconds) {
          job.truncated = true
          break
        }
      }
      const t0 = now()
      const pass = some ? adapt!.more(job.samples, next, going) : backend.pass(job.samples, next)
      opts.launched?.()
      if (!(await pass) || job.cancel) break
      perSample = ((now() - t0) / 1000 / (next - job.samples)) * (n / going)
      taken += (next - job.samples) * going
      if (job.spread) job.spread.mean = taken / n
      job.samples = next
      job.times.trace = (performance.now() - tTrace) / 1000
      // Una imagen provisional de vez en cuando, sin que cueste más de un 5 % del trabajo: a tamaño grande traerla y revelarla son dos segundos
      if (job.bare) continue
      if (job.samples < job.of && performance.now() - lastPreview > Math.max(900, previewCost * 20)) {
        const t = performance.now()
        await backend.sync()
        job.preview = { ...develop(job.film, job.samples, settings(job, false)), samples: job.samples }
        lastPreview = performance.now()
        previewCost = lastPreview - t
      }
      cfg.onProgress?.({ job: job.id, samples: job.samples, of: job.of, seconds: (performance.now() - job.times.start) / 1000, status: "running" })
    }
    job.times.trace = (performance.now() - tTrace) / 1000
  }

  const fresh = (id: string, scene: PackedScene, opts: RenderOptions, film: Film): Job => ({
    id, bare: !id, scene, opts, film, samples: 0, of: opts.samples, status: "running", truncated: false, cancel: false,
    device: { kind: "cpu", name: "" }, halt: () => {}, times: { start: performance.now(), prepare: 0, trace: 0, denoise: 0, encode: 0, total: 0 },
    warnings: [], preview: null, clean: null, filtered: false, final: null,
  })

  return {
    start(scene, opts) {
      if (current) halt(current)
      const id = `r${++counter}`
      const job = fresh(id, scene, opts, createFilm(scene.width, scene.height, true, strange(scene.camera), !!scene.parts, !!scene.adapts, !!scene.picky))
      jobs.set(id, job)
      // Las películas ocupan decenas de megas: solo se conservan las de los últimos trabajos
      for (const k of jobs.keys()) if (jobs.size > 3 && k !== id && jobs.get(k) !== lastDone) jobs.delete(k)
      current = job
      const done = (running = run(job))
      return { job: id, done }
    },
    async frame(scene, opts) {
      while (current) await running.catch(() => {})
      const { width, height } = scene, blurred = strange(scene.camera), film = spare?.width === width && spare.height === height && !!spare.bg === blurred && !!spare.parts === !!scene.parts && !!spare.ended === !!scene.adapts && !!spare.seen === !!scene.picky && !!spare.slim === !!opts.slim ? spare : opts.slim ? lightFilm(width, height, blurred) : createFilm(width, height, true, blurred, !!scene.parts, !!scene.adapts, !!scene.picky)
      // Lo que trae la tarjeta lo escribe entero; los hilos suman
      if (film === spare && !opts.thin) wipe(film)
      spare = film
      const job = (current = fresh("", scene, opts, film)), { png: _, job: _id, ...rest } = await (running = run(job)) as RenderOutcome
      if (rest.status === "failed") throw new Error(rest.error)
      return rest.status === "cancelled" ? null : { ...rest, rgba: job.preview!.rgba, ...(job.preview!.halo ? { halo: job.preview!.halo } : {}), ...(opts.want ? { picture: opts.want === "both" ? { ...pictureOf(job, "sixteen"), ...pictureOf(job, "light") } : pictureOf(job, opts.want) } : {}) }
    },
    async reel(width, height) {
      const gpu = await openGpu(owner)
      if (!gpu) return null
      let job: Job | null = null
      const reel = await GpuReel.open(gpu, width, height, () => !!job?.cancel)
      return reel && {
        name: reel.name, how: reel.how, join: (...a) => reel.join(...a), show: (...a) => reel.show(...a), close: () => reel.close(),
        async take(scene, at, how) {
          while (current) await running.catch(() => {})
          const mine = (current = job = fresh("", scene, { samples: 0, maxSeconds: 0, denoise: true, develop: {} as DevelopSettings }, null as unknown as Film)), done = reel.take(scene, at, how).finally(() => { if (current === mine) current = null })
          running = done
          return done
        },
      } satisfies Reel
    },
    halt() {
      if (current?.bare) halt(current)
    },
    forget() {
      if (!current) spare = null
    },
    async needsTrees({ device, threads }) {
      if (device === "cpu" || threads !== undefined || cfg.threads !== undefined) return true
      return !(await openGpu(owner).catch(() => null))?.rays
    },
    async warm({ denoise, ...needs }) {
      try {
        const gpu = cfg.threads === undefined ? await openGpu(owner) : null
        if (gpu) await Promise.all([warmUp(gpu, needs), ...(denoise ? [warmUpDenoiser(gpu)] : [])])
      } catch {
        // Lo que falle, fallará otra vez al trazar, y ahí se cuenta
      }
    },
    peek(id) {
      const job = jobs.get(id)
      if (!job) return null
      if (job.final) return job.final
      const img = job.preview ?? develop(job.film, Math.max(1, job.samples), settings(job, false))
      return outcome(job, img, job.preview ? job.preview.samples : job.samples)
    },
    cancel(id) {
      const job = jobs.get(id)
      if (!job || job.final) return false
      halt(job)
      return true
    },
    picture(id, how) {
      const job = jobs.get(id)
      return job?.final?.status === "done" ? pictureOf(job, how) : null
    },
    covered(id) {
      const job = jobs.get(id), k = 1 / Math.max(1, job?.samples ?? 1)
      return job ? job.film.alpha.map((v) => v * k) : null
    },
    lamps(id, want) {
      const job = jobs.get(id)
      return job?.lamps && job.final?.status === "done" ? job.lamps.map((l) => lampOf(job, l, want)) : null
    },
    shot(id?: string) {
      const job = id === undefined ? lastDone : jobs.get(id)
      if (job?.final?.status !== "done") return null
      const { width, height } = job.film, { ev } = job.final.stats.exposure
      // Sin tarjeta, quitar el ruido es lo que más tarda: de una foto a la que se le van dando retoques, una vez
      const { light, hasAlpha, behind } = job.lit ??= negative(job.film, Math.max(1, job.samples), { ...settings(job, job.filtered), exposure: ev, bias: 0 }, job.clean, true)
      if (width * height > 4e6) delete job.lit
      return { job: job.id, film: job.film, scene: job.scene, samples: Math.max(1, job.samples), width, height, light, hasAlpha, behind: behind!, look: job.opts.develop }
    },
    redevelop(s) {
      const job = lastDone
      if (!job) return null
      const t0 = performance.now()
      const { denoise, ...kept } = s
      job.opts = { ...job.opts, develop: kept }
      job.filtered = denoise
      delete job.light
      delete job.lit
      const img = develop(job.film, Math.max(1, job.samples), settings(job, denoise), job.clean)
      job.times.denoise = (performance.now() - t0) / 1000
      job.final = outcome(job, img, job.samples)
      return job.final
    },
    async close() {
      const live = current
      if (live) halt(live)
      // Se espera al trabajo en marcha: la tarjeta no se puede soltar con una orden a medias
      if (live) await running
      spare = null
      await closeGpu(owner)
    },
  }
}
