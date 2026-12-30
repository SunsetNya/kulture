// La imagen dibujada entera: escoge la luz, la manda dibujar, le pone el fondo y el resplandor de lo que brilla, y la deja en 8 bits. Si lleva acabado (finish.ts), eso último
// lo hace lab.ts.

import { type State, isShown, worldMatrix } from "../core/doc.ts"
import type { Background } from "../core/scene.ts"
import { KultureError } from "../core/errors.ts"
import { v3, type Vec3 } from "../math/vec.ts"
import { gpuUnavailableReason, openGpu } from "../gpu/device.ts"
import { haloRows } from "../render/darkroom.ts"
import { glow } from "../render/post.ts"
import type { PackedScene } from "../render/types.ts"
import { hexToLinear, linearToSrgb } from "../tex/color.ts"
import { drawScene, writePens } from "./draw.ts"
import { lookOf } from "./finish.ts"
import { type Plate, finish } from "./lab.ts"
import { easelFor } from "./easel.ts"
import { sunIn } from "./paint.ts"
import { type DrawnSheet, joinSheet, sheetOf } from "./pens.ts"

/** Hacia el sol más fuerte de la escena, o null si no lo hay. */
function sunOf(state: State): Vec3 | null {
  let best: Vec3 | null = null, most = 0
  for (const o of state.objects.values()) if (o.light?.type === "sun" && o.light.power > most && isShown(state, o)) {
    const m = worldMatrix(state, o)
    best = v3.norm([m[8], m[9], m[10]])
    most = o.light.power
  }
  return best
}

/** De la luz al byte, ya hecho: en lo oscuro la curva sube mucho y lleva su propia tabla. */
const STEPS = 8192, LIGHT = Uint8Array.from({ length: STEPS + 1 }, (_, i) => Math.round(255 * linearToSrgb(i / STEPS))), DARK = Uint8Array.from({ length: STEPS + 1 }, (_, i) => Math.round(255 * linearToSrgb(i / STEPS / 20)))

export type Sketch = { rgba: Uint8Array; hasAlpha: boolean; covered: number; seconds: number; device: string; /** Lo que ha costado el acabado, si lo lleva. */ finish?: number; halo?: Float32Array | null }
/** Dibuja la escena. `who`: quien tiene abierta la tarjeta. `at`: qué trozo es de una imagen de cuánto (sin él, entera), y si lo lleva, lo que se pide de él. `time`: su segundo. */
export async function sketch(who: object, state: State, scene: PackedScene, o: { asked: DrawnSheet; height: number; background: Background; bloom: number; at?: Pick<Plate, "corner" | "whole" | "inner">; time?: number; /** Sin acabado y con resplandor: que devuelva el suyo, o el de la imagen entera, medido en pequeño. */ halo?: "tell" | { w: number; h: number; d: Float32Array } }): Promise<Sketch> {
  const t = performance.now(), gpu = await openGpu(who)
  if (!gpu) throw new KultureError("unsupported", `Dibujar necesita la tarjeta gráfica: ${gpuUnavailableReason()}.`, { path: "drawn", hint: "Sin `drawn`, render {} da la imagen realista también con el procesador." })
  const { width: w, height: h } = scene, bg = o.background, clear = bg === "transparent"
  if (bg === "environment") throw new KultureError("unsupported", "Un dibujo no puede llevar el entorno de fondo: es una foto.", { path: "background", hint: "Pon un color o un degradado { top, bottom }, o modela el decorado.", example: { drawn: true, background: { top: "#8fb7e8", bottom: "#e9eef5" } } })
  const pens = writePens(state, scene, undefined, !!joinSheet(state.scene.drawn, o.asked).paint), sheet = sheetOf(state, o.asked, o.height, sunOf(state)), paint = joinSheet(state.scene.drawn, o.asked).paint, easel = paint ? await easelFor(gpu, paint, sheet.sun, o.time ?? 0) : null, look = lookOf(joinSheet(state.scene.drawn, o.asked).finish, state, scene.camera, o.bloom, undefined, paint ? { to: sunIn(paint) ?? sheet.sun, fisheye: paint.fisheye ?? 0 } : null)
  const top: [number, number, number] = [0, 0, 0], bottom: [number, number, number] = [0, 0, 0]
  if (!clear) (hexToLinear(typeof bg === "string" ? bg : (bg as { top: string }).top, top), hexToLinear(typeof bg === "string" ? bg : (bg as { bottom: string }).bottom, bottom))
  if (look) {
    let from = 0
    const { rgba, covered } = await drawScene(gpu, scene, pens, sheet, (film) => {
      from = performance.now()
      return finish(gpu, film, look, { width: w, height: h, whole: [w, h], corner: [0, 0], ...o.at, behind: clear ? null : { top, bottom }, time: o.time ?? 0 })
    }, easel)
    const now = performance.now()
    return { rgba, hasAlpha: clear, covered, seconds: (now - t) / 1000, finish: (now - from) / 1000, device: gpu.name }
  }
  const pix = await drawScene(gpu, scene, pens, sheet, undefined, easel)
  // Lo que da más luz que un papel blanco se derrama alrededor
  let around: Float32Array | null = null
  if (o.bloom > 0 && typeof o.halo === "object") {
    const { halo: a } = o, [W, H] = o.at?.whole ?? [w, h], [x, y] = o.at?.corner ?? [0, 0]
    haloRows({ a, out: (around = new Float32Array(w * h * 3)), w, x0: ((x + 0.5) * a.w) / W - 0.5, y0: ((y + 0.5) * a.h) / H - 0.5, dx: a.w / W, dy: a.h / H }, 0, h)
  } else if (o.bloom > 0) {
    const hot = new Float32Array(w * h * 3)
    let any = false
    for (let i = 0; i < w * h; i++) for (let c = 0; c < 3; c++) if (pix[i * 4 + c] > 1) (hot[i * 3 + c] = pix[i * 4 + c]), (any = true)
    if (any) around = glow(hot, w, h)
  }
  const rgba = new Uint8Array(w * h * 4)
  const byte = (v: number): number => (v >= 1 ? 255 : v <= 0 ? 0 : v < 0.05 ? DARK[Math.round(v * 20 * STEPS)] : LIGHT[Math.round(v * STEPS)])
  let covered = 0
  // El degradado va con la imagen entera, aunque esto sea un trozo
  const tall = o.at?.whole[1] ?? h, lead = o.at?.corner[1] ?? 0
  for (let y = 0; y < h; y++) {
    const k = tall > 1 ? (lead + y) / (tall - 1) : 0
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4, a = pix[i + 3], e = around ? (y * w + x) * 3 : 0
      let most = 0
      covered += a
      for (let c = 0; c < 3; c++) {
        const extra = around ? around[e + c] * o.bloom : 0
        if (clear) {
          const v = pix[i + c] + extra
          most = Math.max(most, extra)
          rgba[i + c] = byte(a + most > 0 ? v / Math.max(a, Math.min(1, a + most)) : 0)
        } else rgba[i + c] = byte(pix[i + c] + (top[c] + (bottom[c] - top[c]) * k) * (1 - a) + extra)
      }
      rgba[i + 3] = clear ? Math.round(255 * Math.min(1, a + most)) : 255
    }
  }
  return { rgba, hasAlpha: clear, covered: covered / (w * h), seconds: (performance.now() - t) / 1000, device: gpu.name, ...(o.halo === "tell" ? { halo: around } : {}) }
}
