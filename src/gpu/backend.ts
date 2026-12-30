// La tarjeta gráfica como trazador de src/render/render.ts: la película vive en la tarjeta y solo se trae a la
// memoria para revelar.

import type { Backend, Film, PackedScene } from "../render/types.ts"
import { type Gpu, gpuSpare } from "./device.ts"
import { denoiseGpu } from "./denoise.ts"
import { lampsOnCard } from "./lamps.ts"
import { type Filled, filledOnCard, settleOnCard } from "./settle.ts"
import { GpuTracer } from "./tracer.ts"

/** Segundos que intenta durar cada pasada: cada cuánto se da noticia del avance y se mira el presupuesto. */
const PASS_SECONDS = 1
/** Con tantas muestras, el color y la normal que guían el filtro ya llegan sin ruido y se conserva más detalle. */
const CLEAN_GUIDES = 64

/**
 * De cuántas en cuántas salen las muestras del mismo punto (KEEP en path.wgsl). Repetir punto ahorra mucho y mete algo de ruido en los bordes y en el
 * dibujo: con 16 puntos por píxel ya no se nota. Con desenfoque hacen falta más, que lo borroso sale de ahí; con algo en movimiento, uno por muestra.
 */
export const splitFor = (scene: PackedScene, samples: number): number => (scene.motion ? 1 : Math.min(scene.camera.lensR > 0 ? 4 : 8, samples >= 128 ? 8 : samples >= 64 ? 4 : samples >= 32 ? 2 : 1))

export async function gpuBackend(gpu: Gpu, scene: PackedScene, film: Film, stopped: () => boolean, samples = 1, scales?: Map<string, number>): Promise<Backend> {
  const split = splitFor(scene, samples), tracer = await GpuTracer.create(gpu, scene, split), guided = (least: number): boolean => least >= CLEAN_GUIDES && !film.bg && !scene.haze
  let filled: Promise<Filled> | null = null
  return {
    device: "gpu",
    name: gpu.name,
    pass: (s0, s1) => tracer.trace(s0, s1, stopped),
    nextTotal: (done, of, perSample) => {
      // En un fotograma de vídeo nadie mira cómo va: todas de una vez, que cada pasada acaba con la tarjeta a medio llenar
      if (scene.stage && tracer.waves) return of
      const next = done < 4 ? done * 2 || 1 : done + Math.max(4, Math.min(done * 3, Math.floor(PASS_SECONDS / Math.max(perSample, 1e-6))))
      return Math.min(of, next > split ? Math.ceil(next / split) * split : next)
    },
    ...(tracer.judge ? { adapt: {
      split,
      meter: (samples, tone, glare) => tracer.judge!.meter(samples, tone, glare),
      judge: (samples, noise, gain, behind) => tracer.judge!.judge(samples, noise, gain, behind),
      async more(s0, s1, count) {
        // Con pocos puntos, todas las muestras de una vez: si no, casi toda la tarjeta espera a los últimos
        const cost = await tracer.traceMore([count], s1 - s0, s0, 0, tracer.each, stopped, true)
        if (cost === null || stopped()) return false
        await tracer.judge!.stretch(s0, s1)
        return true
      },
    } } : {}),
    sync: async (thin, lean) => {
      await (thin ? tracer.readThin(film) : tracer.read(film, lean))
    },
    async denoise(samples, least = samples) {
      const run = (what: "light" | "shade" | "back") => denoiseGpu(gpu, tracer.film, scene.width, scene.height, samples, guided(least), what, scales)
      // Qué partes habrá que limpiar se va mirando ya: cuando toque, estará sabido
      if (scene.parts && scene.parts.light !== false) (filled = filledOnCard(gpu, tracer.film, scene.width, scene.height, samples, guided(least), scales)).catch(() => {})
      return { light: await run("light"), shade: (scene.floor && !scene.floor.elsewhere) || scene.catches ? await run("shade") : null, back: film.bg ? await run("back") : null }
    },
    async parts(samples, light, objects, materials, plan, least = samples) {
      const { sums, sheets } = await settleOnCard(gpu, tracer.film, scene.width, scene.height, samples, light, guided(least), objects, materials, plan, filled)
      film.sheets = sheets
      return sums
    },
    ...(scene.groups ? { lamps: (samples: number, light: Float32Array | null, least = samples) => lampsOnCard(gpu, tracer.film, scene.width, scene.height, samples, light, guided(least), scene.groups!.count, scales) } : {}),
    close: () => tracer.dispose(),
    spare: () => gpuSpare(gpu),
  }
}
