// La regla y el cuentagotas de una foto: cuánto mide el sujeto, a qué altura es más ancho, dónde cae en la escena un punto
// de la imagen y de qué color es. Sirve antes de modelar nada.

import { type Vec3, boxCenter, boxUnion, boxValid, emptyBox, v3 } from "../math/vec.ts"
import { type Obj, type State, worldBox } from "../core/doc.ts"
import { type Eye, eyeOf, fromImage } from "../core/eye.ts"
import type { Sample } from "./compare.ts"
import { hexOf } from "./picture.ts"
import { type Reference, referenceOf, spotIn } from "./reference.ts"
import { lazily } from "../core/lazy.ts"

const render = lazily(import.meta.url)<typeof import("../look/render.ts")>("../look/render.ts")
const report = lazily(import.meta.url)<typeof import("./report.ts")>("./report.ts")

/** Las zonas dudosas, como se cuentan. */
export const doubtsOf = (r: Reference): Record<string, unknown> => (r.doubts.length ? { doubts: r.doubts.map((d, i) => ({ n: i + 1, at: d.at, taken: d.taken === "subject" ? "subject" : "background", part: d.part })) } : {})
const four = (v: number): number => (Math.abs(v) < 1e-9 ? 0 : Number(v.toPrecision(4)))

export type Ruler = { reference: Reference; eye: Eye; /** A qué distancia por delante del ojo está el sujeto. */ deep: number; /** Metros por píxel de la foto de trabajo, ahí. */ metres: number }
/** Lo que abarca el sujeto. De frente y sin perspectiva es lo que mide; si no, solo lo que ocupa en la imagen, y se llama de otra manera. */
export const spanOf = (e: Eye, width: number, height: number): Record<string, unknown> => ({ [e.ortho && (Math.abs(e.forward[2]) < 0.02 || Math.abs(e.forward[2]) > 0.98) ? "size" : "spans"]: { width: four(width), height: four(height) } })
/** Prepara la foto de una cámara para medir en ella, a la distancia del modelo o, si no hay, a la del origen. */
export function rulerOf(state: State, camera: Obj): Ruler {
  const photo = camera.camera!.photo!, reference = referenceOf(photo), { w, h } = reference.sample.picture, eye = eyeOf(state, camera, w / h)
  const box = report().targetsOf(state, camera).reduce((b, id) => boxUnion(b, worldBox(state, state.objects.get(id)!)), emptyBox())
  const middle: Vec3 = boxValid(box) ? boxCenter(box) : [0, 0, 0], deep = Math.max(1e-6, v3.dot(v3.sub(middle, eye.eye), eye.forward))
  return { reference, eye, deep, metres: (2 * eye.tanX * (eye.ortho ? 1 : deep)) / w }
}

/** Los colores que más hay en el sujeto, con la parte que ocupan. */
export function paletteOf(s: Sample, most = 5): { color: string; part: number }[] {
  const { lab, rgb, w } = s.picture, all: number[] = []
  for (let i = 0; i < s.mask.length; i++) if (s.mask[i]) all.push(i)
  // En el borde los colores van mezclados con el fondo
  const deep = all.filter((i) => [2, -2, 2 * w, -2 * w].every((d) => s.mask[i + d])), spots = deep.length > all.length * 0.3 ? deep : all
  const step = Math.max(1, Math.floor(spots.length / 4000)), pick = spots.filter((_, i) => i % step === 0)
  if (!pick.length) return []
  // De uno en uno: el que más lejos queda de los que ya hay, y a reajustar
  const centers: number[][] = [[0, 1, 2].map((k) => pick.reduce((a, i) => a + lab[i * 3 + k], 0) / pick.length)], of = new Int32Array(pick.length)
  const far = (i: number, c: number[]): number => (lab[i * 3] - c[0]) ** 2 * 0.5 + (lab[i * 3 + 1] - c[1]) ** 2 * 2 + (lab[i * 3 + 2] - c[2]) ** 2 * 2
  const settle = (): void => {
    for (let turn = 0; turn < 8; turn++) {
      const sum = centers.map(() => [0, 0, 0, 0])
      pick.forEach((i, n) => {
        let best = 0, d = Infinity
        centers.forEach((c, k) => {
          const q = far(i, c)
          if (q < d) (d = q), (best = k)
        })
        of[n] = best
        for (let k = 0; k < 3; k++) sum[best][k] += lab[i * 3 + k]
        sum[best][3]++
      })
      sum.forEach((q, k) => q[3] && (centers[k] = [q[0] / q[3], q[1] / q[3], q[2] / q[3]]))
    }
  }
  settle()
  while (centers.length < most + 2) {
    const spread = centers.map((c, k) => pick.reduce((a, i, n) => a + (of[n] === k ? far(i, c) : 0), 0)), worst = spread.indexOf(Math.max(...spread)), own = pick.filter((_, n) => of[n] === worst)
    if (spread[worst] / pick.length < 6) break
    own.sort((a, b) => far(b, centers[worst]) - far(a, centers[worst]))
    const seed = own[Math.floor(own.length * 0.1)]
    centers.push([0, 1, 2].map((k) => lab[seed * 3 + k]))
    settle()
  }
  const sum = centers.map(() => [0, 0, 0, 0])
  pick.forEach((i, n) => {
    for (let k = 0; k < 3; k++) sum[of[n]][k] += rgb[i * 3 + k]
    sum[of[n]][3]++
  })
  return sum.filter((q) => q[3] > pick.length * 0.015).sort((a, b) => b[3] - a[3]).slice(0, most).map((q) => ({ color: hexOf(q[0] / q[3], q[1] / q[3], q[2] / q[3]), part: Math.round((q[3] / pick.length) * 100) / 100 }))
}

/** El sujeto por alturas: [metros desde su base, de dónde, a dónde], con lo de los lados contado desde el centro de su caja. */
export function rowsOf(r: Ruler, count: number): [number, number, number][] {
  const { loops, fine: [x0, y0, x1, y1] } = r.reference.sample, mid = (x0 + x1) / 2, out: [number, number, number][] = []
  for (let i = 0; i < count; i++) {
    // Por dónde corta el contorno a esa altura
    const y = y1 - ((i + 0.5) / count) * (y1 - y0), cuts = loops.flatMap(({ points }) => points.flatMap(([x, v], k) => {
      const [X, V] = points[(k + 1) % points.length]
      return v <= y !== V <= y ? [x + ((y - v) / (V - v)) * (X - x)] : []
    }))
    if (cuts.length) out.push([four((y1 - y) * r.metres), four((Math.min(...cuts) - mid) * r.metres), four((Math.max(...cuts) - mid) * r.metres)])
  }
  return out
}

/** Lo que responde ask { what: "reference" }. */
export function askReference(state: State, camera: Obj, q: { at?: unknown; rows?: number }): Record<string, unknown> {
  const r = rulerOf(state, camera), { sample: s, image } = r.reference, { w, h, rgb } = s.picture, [x0, y0, x1, y1] = s.fine, photo = camera.camera!.photo!, k = image.width / w, pixels: [number, number] = [image.width, image.height]
  const out: Record<string, unknown> = {
    camera: camera.id, image: photo.image, pixels,
    subject: { box: [x0, y0, x1, y1].map((v) => Math.round(v * k)), sure: s.sure, covers: Math.round((s.area / (w * h)) * 1000) / 1000, ...doubtsOf(r.reference) },
    ...spanOf(r.eye, (x1 - x0) * r.metres, (y1 - y0) * r.metres), cmPerPixel: Number(((r.metres / k) * 100).toPrecision(3)), palette: paletteOf(s),
  }
  if (q.rows) Object.assign(out, { rows: rowsOf(r, q.rows), rowsAre: "[alto desde la base, izquierda, derecha] en metros; los lados, desde el centro de la caja del sujeto" })
  if (q.at === undefined) return out
  const list = Array.isArray(q.at) && typeof q.at[0] === "number" ? [q.at] : (q.at as unknown[]), ids = report().targetsOf(state, camera), stage = ids.length ? render().setStage(state, { focus: ids, only: true, mode: "shaded" }) : null, sight = stage?.items.length ? render().sightOf(stage, r.eye, w, h) : null
  const spots = list.map((v, i) => spotIn(v, pixels, `at[${i}]`)), points = spots.map(([u, v]) => {
    const x = Math.min(w - 1, Math.floor(u * w)), y = Math.min(h - 1, Math.floor(v * h)), i = y * w + x, sum = [0, 0, 0, 0]
    // Una mancha de 3 × 3: un píxel suelto puede ser ruido
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const j = Math.min(h - 1, Math.max(0, y + dy)) * w + Math.min(w - 1, Math.max(0, x + dx))
      for (let c = 0; c < 3; c++) sum[c] += rgb[j * 3 + c]
      sum[3]++
    }
    const who = sight ? sight.seen.who[i] : 0
    return {
      px: [Math.round(u * pixels[0]), Math.round(v * pixels[1])], color: hexOf(sum[0] / 9, sum[1] / 9, sum[2] / 9), subject: !!s.mask[i], at: report().place(fromImage(r.eye, u, v, r.deep), r.metres),
      ...(who ? { over: { object: sight!.items[who - 1].obj.id, at: report().place(fromImage(r.eye, u, v, sight!.distance(i)), r.metres) } } : {}),
    }
  })
  out.points = points
  out.note = "`at` es dónde cae en la escena, a la distancia del centro del modelo (la foto no dice cómo de lejos está cada cosa); `over`, sobre la pieza tuya que hay ahí."
  if (points.length === 2) {
    const d = spots.map(([u, v]) => fromImage(r.eye, u, v, r.deep)), v = v3.sub(d[1], d[0])
    out.between = { distance: four(v3.len(v)), right: four(v3.dot(v, r.eye.right)), up: four(v3.dot(v, r.eye.up)) }
  }
  return out
}
