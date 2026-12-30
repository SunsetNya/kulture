// El contorno de una foto, en metros, para dibujar con él: la silueta de una placa, la sección de un barrido o el perfil de una
// pieza de torno. Sale donde cae en la escena: x hacia la derecha de quien mira, y hacia arriba.

import { type State, idOf } from "../core/doc.ts"
import { KultureError, suggest } from "../core/errors.ts"
import { DEG, type Vec3, v3 } from "../math/vec.ts"
import { fromImage } from "../core/eye.ts"
import { type Loop, coverOf, outlinesOf, simplified } from "./outline.ts"
import { boxIn } from "./reference.ts"
import { type Ruler, rulerOf } from "./ruler.ts"
import { lazily } from "../core/lazy.ts"

const report = lazily(import.meta.url)<typeof import("./report.ts")>("./report.ts")

type P2 = [number, number]
const EXAMPLE = { photo: "foto", crop: [0.2, 0.1, 0.8, 0.9] }

/** El contorno del sujeto en la foto (o de lo que hay dentro de `crop`), en píxeles, y cuánto se puede simplificar. */
function loopsOf(state: State, o: Record<string, any>, path: string): { ruler: Ruler; loops: Loop[]; off: number } {
  const camera = report().photoCamera(state, typeof o.photo === "string" ? idOf(state.objects, o.photo) : o.photo, `${path}.photo`), ruler = rulerOf(state, camera), s = ruler.reference.sample, { w, h } = s.picture
  let loops = s.loops
  if (o.crop !== undefined) {
    const [x0, y0, x1, y1] = boxIn(o.crop, camera.camera!.photo!.pixels, `${path}.crop`, EXAMPLE), cover = coverOf(s.picture, s.mask)
    // Lo que queda fuera del trozo no cuenta: el corte es recto, por donde dice la caja
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (x + 0.5 < x0 * w || x + 0.5 > x1 * w || y + 0.5 < y0 * h || y + 0.5 > y1 * h) cover[y * w + x] = 0
    loops = outlinesOf(cover, w, h)
  }
  const most = Math.abs(loops[0]?.area ?? 0)
  // Motas sueltas y agujeros de pocos píxeles son ruido
  loops = loops.filter((l) => Math.abs(l.area) > Math.max(12, most * 0.002))
  if (!loops.length) throw new KultureError("not_found", `\`${path}\`: ahí no hay sujeto en la foto de «${camera.id}».`, { path, hint: "look { reference: true } enseña qué se ha entendido que es el sujeto, con la cuadrícula para dar `crop`." })
  if (o.detail !== undefined && !(typeof o.detail === "number" && o.detail > 0)) throw new KultureError("bad_params", `\`${path}.detail\` son los metros que se puede apartar del contorno.`, { path: `${path}.detail`, received: o.detail, example: { photo: "foto", detail: 0.002 } })
  return { ruler, loops, off: o.detail === undefined ? Math.max(0.4, Math.sqrt(most) * 0.0015) : o.detail / ruler.metres }
}
/** Un punto de la foto, en metros a la derecha y hacia arriba del origen de la escena. */
function placed({ reference, eye, deep }: Ruler): (p: P2) => P2 {
  const { w, h } = reference.sample.picture
  return ([x, y]) => {
    const p = fromImage(eye, x / w, y / h, deep)
    return [v3.dot(p, eye.right), v3.dot(p, eye.up)]
  }
}

/** { photo, crop, detail } como contornos: lo de fuera y los agujeros. */
export function tracedLoops(state: State, o: Record<string, any>, path: string): P2[][] {
  const { ruler, loops, off } = loopsOf(state, o, path), at = placed(ruler)
  return loops.map((l) => simplified(l.points, off).map(at)).filter((l) => l.length > 2)
}

/** Cómo girar una silueta sacada de una foto para que quede de cara a su cámara, en su sitio. `tilted`: la foto no es un alzado ni una planta. */
export function facing(state: State, o: Record<string, any>, path: string): { rotate: Vec3; tilted: boolean; camera: string } {
  const camera = report().photoCamera(state, typeof o.photo === "string" ? idOf(state.objects, o.photo) : o.photo, `${path}.photo`), { eye } = rulerOf(state, camera), [x, y] = eye.right, turn = Math.round((Math.atan2(y, x) / DEG) * 1000) / 1000 + 0, down = eye.forward[2]
  return { rotate: Math.abs(down) > 0.98 ? [down < 0 ? 0 : 180, 0, turn] : [90, 0, turn], tilted: !(Math.abs(down) > 0.98 || Math.abs(down) < 0.06), camera: camera.id }
}

const SIDES = ["both", "left", "right"]
/**
 * { photo, side, crop, detail } como perfil de torno: [radio, altura] de abajo arriba. El eje es el centro que más se repite, así
 * que un asa no lo mueve; y donde un hueco separa el asa del cuerpo, el radio es el del cuerpo. Con `both` es medio ancho; con un
 * lado, lo que hay de ese lado al eje.
 */
export function tracedProfile(state: State, o: Record<string, any>, path: string, warn: (text: string) => void): P2[] {
  const known = ["photo", "side", "crop", "detail"]
  for (const k of Object.keys(o)) if (!known.includes(k)) throw new KultureError("bad_params", `\`${path}\`: "${k}" no va con photo. Admite: ${known.join(", ")}.${suggest(k, known)}`, { path: `${path}.${k}`, example: { photo: "foto", side: "left" } })
  const side = o.side ?? "both"
  if (!SIDES.includes(side)) throw new KultureError("bad_params", `\`${path}.side\` es "both" (medio ancho), "left" o "right" (solo ese lado, si el otro tiene un asa).`, { path: `${path}.side`, received: o.side })
  const { ruler, loops, off } = loopsOf(state, o, path), all = loops.flatMap((l) => l.points)
  let y0 = Math.min(...all.map((p) => p[1])), y1 = Math.max(...all.map((p) => p[1])), rows: { y: number; cuts: number[]; a: number; b: number }[] = []
  const count = Math.min(600, Math.max(8, Math.round(y1 - y0)))
  for (let i = 0; i < count; i++) {
    const y = y1 - ((i + 0.5) / count) * (y1 - y0), cuts = loops.flatMap(({ points }) => points.flatMap(([x, v], k) => {
      const [X, V] = points[(k + 1) % points.length]
      return v <= y !== V <= y ? [x + ((y - v) / (V - v)) * (X - x)] : []
    })).sort((p, q) => p - q)
    if (cuts.length > 1) rows.push({ y, cuts, a: cuts[0], b: cuts[cuts.length - 1] })
  }
  const middles = rows.map((r) => (r.a + r.b) / 2).sort((p, q) => p - q), widest = Math.max(...rows.map((r) => r.b - r.a)), reach = Math.max(1, widest * 0.015)
  let axis = middles[middles.length >> 1], most = 0, holed = 0
  for (let i = 0, j = 0; i < middles.length; i++) {
    while (middles[i] - middles[j] > reach) j++
    if (i - j + 1 > most) (most = i - j + 1), (axis = middles[(i + j) >> 1])
  }
  // Más allá de la boca o de la base solo asoman las asas o las patas: el eje cae en el vacío
  const none = rows.map((r) => !r.cuts.some((x, k) => k % 2 === 0 && x <= axis && r.cuts[k + 1] >= axis)), half = rows.length >> 1, top = none.findIndex((v, i) => v && i > half), low = none.findLastIndex((v, i) => v && i < half)
  if (top > 0) y0 = rows[top - 1].y
  if (low >= 0) y1 = rows[low + 1].y
  rows = rows.slice(low + 1, top > 0 ? top : undefined)
  const apart = rows.map((r) => {
    const i = r.cuts.findIndex((x, k) => k % 2 === 0 && x < axis && r.cuts[k + 1] > axis)
    if (i < 0 || (r.a === r.cuts[i] && r.b === r.cuts[i + 1])) return false
    ;(r.a = r.cuts[i]), (r.b = r.cuts[i + 1]), holed++
    return true
  })
  const odd = rows.filter((r) => Math.abs((r.a + r.b) / 2 - axis) > reach * 2), at = placed(ruler), high = (y: number): number => at([axis, y])[1], says = (r: { y: number }): number => Number(high(r.y).toPrecision(3))
  if (side === "both" && odd.length > rows.length * 0.05) warn(`En la foto, la pieza no es igual por los dos lados entre las alturas ${says(odd[0])} y ${says(odd[odd.length - 1])}. Si es una sombra mal cogida, señálala (look { reference: true }); si es un asa o un pico, usa side: "left" o "right", el lado limpio, y hazlo aparte.`)
  else if (holed > rows.length * 0.03) warn("Lo que hay al otro lado de un hueco (un asa) no entra en el perfil: hazlo aparte, con mesh.tube.")
  const radii = rows.map((r) => Math.max(0, side === "left" ? axis - r.a : side === "right" ? r.b - axis : (r.b - r.a) / 2))
  // Por encima del hueco, el asa y el cuello se ven como una sola cosa: se une lo más estrecho del cuello con donde vuelve a serlo
  for (let i = 0; i < rows.length; i++) {
    let end = i
    while (end < rows.length && apart[end]) end++
    if (end - i > rows.length * 0.03) {
      let neck = i
      for (let k = i; k < end; k++) if (radii[k] <= radii[neck]) neck = k
      const back = radii.findIndex((v, k) => k >= end && v <= radii[neck] * 1.1)
      if (back > 0 && back - end < rows.length * 0.15) for (let k = neck + 1; k < back; k++) radii[k] = Math.min(radii[k], radii[neck] + ((radii[back] - radii[neck]) * (k - neck)) / (back - neck))
    }
    i = end
  }
  // El borde de una foto tiembla menos de un píxel, y en un torno eso son anillos: se promedia con los vecinos, salvo en los escalones
  const calm = radii.map((v, i) => {
    let sum = 0, n = 0
    for (let j = Math.max(0, i - 3); j <= Math.min(radii.length - 1, i + 3); j++) {
      const w = Math.exp(-((i - j) ** 2) / 6) * Math.exp(-(((radii[j] - v) / 2.5) ** 2))
      sum += w * radii[j]
      n += w
    }
    return sum / n
  })
  // La base y la boca, a su altura exacta y cerradas hasta el eje
  const line = simplified([[calm[0], y1], ...rows.map((r, i): P2 => [calm[i], r.y]), [calm[calm.length - 1], y0]], off, false), k = ruler.metres
  return [[0, high(y1)], ...line.map(([r, y]): P2 => [r * k, high(y)]), [0, high(y0)]]
}
