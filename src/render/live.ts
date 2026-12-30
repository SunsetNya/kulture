// La vista en directo con la luz de verdad: lo que saldría en el render, desde donde está mirando la persona. Un fotograma suelto, que ni se guarda ni
// se cuenta: si una IA tiene un render en marcha, ese va primero. De una mirada a la siguiente se queda puesta la escena, y girarla cuesta solo trazar.

import { shotOf } from "../core/collections.ts"
import { type State, isShown } from "../core/doc.ts"
import { eyeAt } from "../core/eye.ts"
import type { Gaze } from "../core/gaze.ts"
import { SENSOR } from "../core/scene.ts"
import { tidy, tidyMeanwhile } from "../core/manners.ts"
import { atRest, stateAtTime } from "../core/time.ts"
import { ready } from "./ready.ts"
import { packScene } from "./scene.ts"
import { Stage } from "./stage.ts"
import type { EnvMap, Renderer } from "./types.ts"

export type Glimpse = { width: number; height: number; rgba: Uint8Array; samples: number; seconds: number; ev: number }

export class LiveView {
  private stage: Stage | null = null
  private of: unknown = null
  private rest: ReturnType<typeof setTimeout> | undefined
  private busy = 0
  /** Con qué exposición ha salido lo último, y mirando desde dónde. */
  private lit: { from: string; ev: number } | null = null

  /** `image`: cómo cargar la foto de un entorno. `card`: hay tarjeta gráfica. null: el render se ha interrumpido porque ha entrado uno de verdad. */
  async shoot(doc: State, renderer: Renderer, g: Gaze, image: (file: string) => EnvMap, card: boolean): Promise<Glimpse | null> {
    // Ya se mira desde otro sitio: la de antes no la espera nadie
    if (this.busy) renderer.halt()
    this.busy++
    try {
      return await this.trace(doc, renderer, g, image, card)
    } finally {
      this.busy--
    }
  }
  private async trace(doc: State, renderer: Renderer, g: Gaze, image: (file: string) => EnvMap, card: boolean): Promise<Glimpse | null> {
    const t0 = performance.now(), still = shotOf(g.time === undefined ? atRest(doc) : doc), state = g.time === undefined ? still : stateAtTime(still, g.time), s = state.scene
    await ready(state, [...state.objects.values()].filter((o) => isShown(state, o)), { trees: (await renderer.needsTrees?.({})) ?? true })
    clearTimeout(this.rest)
    if (this.of !== doc) this.drop()
    this.of = doc
    this.stage ??= new Stage()
    // Con el centro apartado se traza el trozo que se ve de una imagen mayor, que sí lo tiene en medio
    const [sx, sy] = g.shift.map(Math.round), wide = g.width + 2 * Math.abs(sx), high = g.height + 2 * Math.abs(sy), x = Math.abs(sx) - sx, y = Math.abs(sy) - sy
    const tan = (g.tan * high) / g.height, aspect = wide / high, eye = eyeAt(g.eye, g.aim, SENSOR / 2 / (tan * Math.max(1, aspect)), aspect)
    const { scene } = packScene(state, { width: wide, height: high, ...(sx || sy ? { crop: [x, y, x + g.width, y + g.height] as const } : {}), eye, stage: this.stage, image })
    // La exposición automática se mide una vez por mirada, en la primera imagen, que es pequeña: las siguientes salen con la misma luz, sin saltos, y sin guardar con qué medirla
    const from = [...g.eye, ...g.aim, g.time ?? 0].join(), exposure = s.exposure !== "auto" ? s.exposure : this.lit?.from === from ? this.lit.ev : "auto", slim = exposure !== "auto" && card
    const out = await renderer.frame(scene, {
      samples: g.samples, maxSeconds: 0, denoise: true, thin: slim, slim,
      develop: { exposure, tone: s.tone, contrast: s.contrast, saturation: s.saturation, warmth: s.warmth, tint: s.tint, faded: s.faded, lift: s.lift, vivid: s.vivid, bloom: s.bloom, vignette: s.vignette, background: s.background, floor: s.floor === "shadow" },
    })
    // Cada imagen grande deja decenas de megas de restos: se recogen ahora, que quien mira ya tiene la suya
    if (g.width * g.height > 2e6) setTimeout(tidyMeanwhile, 50)
    if (out && s.exposure === "auto") this.lit = { from, ev: out.stats.exposure.ev }
    // Al rato de no mirar se suelta: ocupa en la tarjeta lo que la escena
    this.rest = setTimeout(() => (this.drop(), renderer.forget(), tidy()), 15_000)
    this.rest.unref?.()
    return out && { width: g.width, height: g.height, rgba: out.rgba, samples: out.samples, seconds: (performance.now() - t0) / 1000, ev: out.stats.exposure.ev }
  }
  drop(): void {
    this.stage?.close()
    this.stage = this.lit = null
    this.of = null
  }
}
