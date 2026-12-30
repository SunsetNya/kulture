// De la niebla y los volúmenes del documento a lo que cruza el trazador. Corre en un hilo del motor.

import { type Box, type Mat4, type Vec3, boxValid, m4 } from "../math/vec.ts"
import { type State, isShown, worldMatrix } from "../core/doc.ts"
import { DEFAULT_LIGHT, fogDensity } from "../core/scene.ts"
import { hexToLinear } from "../tex/color.ts"
import type { LightInput } from "../render/types.ts"
import { FOG_SIZE, type Heat, MED, MEDIUM, type PackedHaze } from "../render/haze.ts"
import { bakeVolume, glowOf } from "./recipe.ts"
import { gasLevel, rampOf } from "../gas/glow.ts"

/** Lo que mide un objeto en el mundo por cada metro suyo, de media en los tres ejes. */
const scaleOf = (w: Mat4): number => Math.cbrt(Math.abs(m4.det3(w)))

/** La capa de niebla en el mundo: dónde empieza, dónde acaba la parte pareja y en cuántos metros se desvanece. */
export function fogLayer(state: State, box: Box): { base: number; top: number; fade: number } | null {
  const f = state.scene.fog
  if (!f) return null
  const base = f.base ?? state.scene.floorHeight ?? (boxValid(box) ? box.min[2] : 0), height = f.height ?? (boxValid(box) ? Math.max(0.1, box.max[2] - base) : 3)
  return { base, top: base + height, fade: f.fade ?? height / 4 }
}

/** Algo del aire que brilla: cuánto (la luz de su parte más viva) y por dónde está. */
export type Flame = { level: number; points: Vec3[] }

/**
 * `box`: lo que ocupan las mallas. Devuelve también las luces de lo que brilla: el fuego ilumina con unos puntos de luz
 * repartidos por la llama, que llegan limpios; por rebotes, a la llama casi ningún rayo la acertaría.
 */
export function packHaze(state: State, box: Box, shared: boolean): { haze: PackedHaze | null; lights: LightInput[]; flames: Flame[]; warnings: string[] } {
  const warnings: string[] = [], layer = fogLayer(state, box), fog = layer && new Float64Array(FOG_SIZE)
  if (fog && layer) {
    const f = state.scene.fog!
    fog.set([fogDensity(f.visibility), layer.base, layer.top, layer.fade])
    hexToLinear(f.color, fog, 4)
    fog[7] = f.forward
  }
  const shown = [...state.objects.values()].filter((o) => o.volume && isShown(state, o)), list = shown.filter((o) => {
    const w = worldMatrix(state, o), long = Math.max(...[0, 4, 8].map((k) => Math.hypot(w[k], w[k + 1], w[k + 2])))
    return Math.abs(m4.det3(w)) > 1e-12 * long ** 3 && bakeVolume(o.volume!).sigma > 0
  })
  for (const o of shown) if (!list.includes(o) && !o.volume!.film) warnings.push(`"${o.id}" no se ve: ${bakeVolume(o.volume!).sigma > 0 ? "su escala lo aplasta del todo" : "su receta no deja nada de densidad (baja billow o sube soft)"}.`)
  if (!fog && !list.length) return { haze: null, lights: [], flames: [], warnings }
  const media = new Float64Array(list.length * MEDIUM), grids: Uint8Array[] = [], heats: (Heat | null)[] = [], lights: LightInput[] = [], flames: Flame[] = [], bright = list.filter((o) => o.volume!.glow && o.volume!.glow.strength > 0).length
  const spots = Math.min(8, Math.max(2, Math.round(24 / Math.max(1, bright)))), hot = new Float64Array(3), edge = new Float64Array(3)
  list.forEach((o, j) => {
    const v = o.volume!, b = bakeVolume(v), w = worldMatrix(state, o), inv = m4.invert(w), at = j * MEDIUM
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 4; c++) media[at + r * 4 + c] = inv[c * 4 + r] / v.size[r]
      if (r < 2) media[at + r * 4 + 3] += 0.5
      media[at + MED.SIZE + r] = v.size[r]
      media[at + MED.N + r] = b.cells[r]
    }
    media[at + MED.SIGMA] = b.sigma
    media[at + MED.G] = v.forward
    media[at + MED.MEAN] = b.mean
    hexToLinear(v.color, media, at + MED.COLOR)
    // De lo simulado, solo el trozo que ocupa: lo demás de su caja está vacío, y cruzarlo cuesta
    if (b.part) for (let r = 0; r < 3; r++) {
      const { lo, size } = b.part
      for (let c = 0; c < 4; c++) media[at + r * 4 + c] = (media[at + r * 4 + c] - (c === 3 ? lo[r] : 0)) / size[r]
      media[at + MED.SIZE + r] *= size[r]
    }
    const own = (g: Uint8Array): Uint8Array => { if (!shared) return g; const s = new Uint8Array(new SharedArrayBuffer(g.length)); s.set(g); return s }
    grids.push(own(b.grid))
    heats.push(b.heat && v.glow && v.glow.strength > 0 ? { grid: own(b.heat), ramp: rampOf(v) } : null)
    if (!v.glow || !(v.glow.strength > 0)) return
    hexToLinear(v.glow.color, hot, 0)
    hexToLinear(v.glow.edge, edge, 0)
    for (let c = 0; c < 3; c++) {
      hot[c] *= v.glow.strength
      edge[c] *= v.glow.strength
      // Lo simulado brilla por su calor, no por lo denso que es
      if (!v.film) (media[at + MED.GLOW + c] = hot[c]), (media[at + MED.EDGE + c] = edge[c])
    }
    const g = glowOf(v, spots, hot, edge), top = Math.max(...g.intensity), s = scaleOf(w)
    if (g.points.length) flames.push({ level: v.film ? gasLevel(v) : Math.max(...hot) * v.opacity, points: g.points.map((p) => m4.point(w, p)) })
    if (top > 0 && v.glow.reach > 0) for (const p of g.points) lights.push({
      id: `(${o.id})`, matrix: [...m4.translation(m4.point(w, p))] as Mat4, ...(g.spread ? { soft: g.spread * s } : {}), rgb: [g.intensity[0] / top, g.intensity[1] / top, g.intensity[2] / top],
      def: { ...DEFAULT_LIGHT, type: "point", radius: 0, power: (4 * Math.PI * top * s * s * v.glow!.reach) / g.points.length },
    })
  })
  return { haze: { fog, media, grids, ...(heats.some(Boolean) ? { heats } : {}) }, lights, flames, warnings }
}
