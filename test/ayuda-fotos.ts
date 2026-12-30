// Lo que comparten las pruebas de comparar con una foto. Las fotos se dibujan aquí mismo, así que las respuestas se saben.
import assert from "./asegura.ts"
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Kulture } from "../src/engine.ts"
import { eyeOf } from "../src/core/eye.ts"
import { Canvas } from "../src/look/png.ts"
import { renderView } from "../src/look/render.ts"

export type RGB = [number, number, number]
export const fresh = () => {
  const root = mkdtempSync(join(tmpdir(), "kulture-referencia-"))
  mkdirSync(join(root, "proyectos"), { recursive: true })
  return { k: new Kulture(root) as any, save: (name: string, png: Uint8Array) => writeFileSync(join(root, "proyectos", name), png) }
}
export const run = (k: any, ...ops: Record<string, unknown>[]) => {
  const r = k.do({ ops })
  assert.ok(r.ok, JSON.stringify(r.error))
  return r.results
}
export const near = (a: ArrayLike<number>, b: ArrayLike<number>, eps: number, what = "") => Array.from(a).forEach((v, i) => assert.ok(Math.abs(v - b[i]) <= eps, `${what}: ${Array.from(a)} ≠ ${Array.from(b)}`))
export const fails = (f: () => unknown, what: RegExp) => assert.throws(f, (e: any) => what.test(`${e.message} ${e.details?.hint ?? ""}`) || assert.fail(`${e.message} ${e.details?.hint ?? ""}`))
/** Un dibujo de rectángulos sobre fondo blanco: [x, y, ancho, alto, color]. */
export const drawing = (w: number, h: number, ...rects: [number, number, number, number, RGB][]) => {
  const c = new Canvas(w, h, [250, 250, 248])
  for (const [x, y, a, b, color] of rects) c.rect(x, y, a, b, color)
  return c.toPNG()
}
/** La escena vista desde ahí, sin rótulos: hace de foto. */
export const photo = (k: any, camera: string, size = 480): Buffer => {
  const { state } = k.doc, o = state.objects.get(camera), { aspect } = state.scene
  return renderView(state, { view: "persp", through: { name: "", eye: eyeOf(state, o, aspect), aspect }, size, mode: "shaded", wire: false, grid: false, labels: false, zoom: 1, title: "", backdrop: [205, 210, 214] }).canvas.toPNG()
}
/** Una radio de juguete: caja, altavoz, dos mandos y un asa. */
export const RADIO = [
  { op: "material.create", name: "madera", color: "#8a4a2a" }, { op: "material.create", name: "laton", color: "#d8b04a" }, { op: "material.create", name: "negro", color: "#222222" },
  { op: "mesh.box", name: "caja", size: [0.3, 0.14, 0.18], at: [0, 0, 0.09], material: "madera" },
  { op: "mesh.cylinder", name: "altavoz", radius: 0.055, height: 0.02, at: [-0.07, -0.075, 0.09], rotate: [90, 0, 0], material: "negro" },
  { op: "mesh.cylinder", name: "mando", radius: 0.02, height: 0.03, at: [0.05, -0.08, 0.05], rotate: [90, 0, 0], material: "laton" },
  { op: "mesh.box", name: "dial", size: [0.1, 0.02, 0.05], at: [0.075, -0.075, 0.125], material: "laton" },
  { op: "mesh.box", name: "asa", size: [0.2, 0.03, 0.02], at: [0, 0, 0.22], material: "negro" }, { op: "mesh.box", name: "poste", size: [0.02, 0.03, 0.04], at: [-0.09, 0, 0.2], material: "negro" }, { op: "mesh.box", name: "poste-2", size: [0.02, 0.03, 0.04], at: [0.09, 0, 0.2], material: "negro" },
]
/** Una foto pintada píxel a píxel. */
export const painted = (w: number, h: number, f: (x: number, y: number) => RGB) => {
  const c = new Canvas(w, h)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) c.px.set(f(x, y), (y * w + x) * 3)
  return c.toPNG()
}
export const within = (x: number, y: number, x0: number, y0: number, x1: number, y1: number) => x >= x0 && x < x1 && y >= y0 && y < y1
export const dimmed = (c: RGB, k: number): RGB => [c[0] * k, c[1] * k, c[2] * k]
/** Una pared con la luz que baja un poco hacia el suelo. */
export const plaster = (x: number, y: number): RGB => [225 - y * 0.12 + x * 0.03, 225 - y * 0.12 + x * 0.03, 227 - y * 0.12 + x * 0.03]
export const WOOD: RGB = [120, 74, 40]
/** Qué puntos de la foto cuentan como sujeto: "S" sí, "-" no. */
export const taken = (k: any, id: string, ...at: [number, number][]): string => k.ask({ what: "reference", id, at }).points.map((p: any) => (p.subject ? "S" : "-")).join("")
