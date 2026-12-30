// Lo transparente en `look`: detrás de un vidrio se ve lo que hay, con su color, y se cuenta; lo que va dentro de otra cosa, también; una etiqueta sigue tapando.

import { after, test } from "node:test"
import assert from "./asegura.ts"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Kulture } from "../src/engine.ts"
import { chordOf, paneOf } from "../src/look/clear.ts"
import { readImage } from "../src/io/image.ts"
import { DEFAULT_MATERIAL } from "../src/core/doc.ts"

const engines: Kulture[] = [], fresh = (): Kulture => { const k = new Kulture(mkdtempSync(join(tmpdir(), "kulture-"))); engines.push(k); return k }
after(async () => { for (const k of engines) await k.close() })
const made = (ops: object[]): Kulture => { const k = fresh(), r = k.do({ ops } as any) as any; assert.ok(r.ok, JSON.stringify(r.error)); return k }
/** La vista de frente, y el color medio de un cuadrito alrededor de un punto (en partes de la imagen). */
function seen(k: Kulture): { at: (x: number, y: number) => number[]; pixels: Record<string, number> } {
  const r = k.look({ view: "front", size: 240, labels: false, grid: false }) as any, im = readImage(r.png, "look"), n = im.data.length / (im.width * im.height)
  return { at: (x, y) => [0, 1, 2].map((c) => { let s = 0; for (let j = -2; j <= 2; j++) for (let i = -2; i <= 2; i++) s += im.data[((Math.round(y * im.height) + j) * im.width + Math.round(x * im.width) + i) * n + c]; return s / 25 }), pixels: Object.fromEntries(r.info.objects.map((o: any) => [o.id, o.pixels])) }
}
const paint = (target: string, name: string, more: object): object[] => [{ op: "material.create", name, ...more }, { op: "material.assign", target, material: name }]
const ball = [{ op: "mesh.sphere", name: "bola", radius: 0.3, at: [0, 1, 0] }, ...paint("bola", "rojo", { color: "#e02010" })], pane = (more: object): object[] => [{ op: "mesh.box", name: "hoja", size: [2, 0.02, 2], at: [0, 0, 0] }, ...paint("hoja", "claro", more)]

test("detrás de un vidrio se ve lo que hay, y se cuenta; detrás de algo opaco, no", () => {
  const glass = seen(made([...ball, ...pane({ preset: "glass" })])), wall = seen(made([...ball, ...pane({ color: "#ffffff" })])), [r, g, b] = glass.at(0.5, 0.5)
  assert.ok(r > 110 && r > 2 * g && r > 2 * b, `rojo a través del vidrio: ${[r, g, b]}`)
  assert.ok(glass.pixels.bola > 500 && glass.pixels.hoja > 10_000, JSON.stringify(glass.pixels))
  const [x, y, z] = wall.at(0.5, 0.5)
  assert.ok(Math.abs(x - y) < 12 && Math.abs(y - z) < 12, "una pared la tapa")
  assert.equal(wall.pixels.bola, undefined)
  // A medias: ni lo uno ni lo otro
  const half = seen(made([...ball, ...pane({ color: "#0000ff", opacity: 0.5 })])).at(0.5, 0.5)
  assert.ok(half[0] > 50 && half[2] > 80, `medio azul y medio rojo: ${half}`)
})

test("un líquido dentro de su vaso se ve de su color, y la etiqueta de un bote sigue siendo opaca", () => {
  const k = made([{ op: "mesh.lathe", name: "vaso", profile: [[0, 0], [0.4, 0], [0.45, 1.4], [0.42, 1.4], [0.37, 0.08], [0, 0.08]] }, ...paint("vaso", "vidrio", { preset: "glass" }), { op: "fluid.fill", in: "vaso", like: "wine", level: 0.6 }]), v = seen(k), [r, g, b] = v.at(0.5, 0.68)
  assert.ok(r > g + 12 && r > b + 12, `vino: ${[r, g, b]}`)
  assert.ok(Object.keys(v.pixels).length === 2, JSON.stringify(v.pixels))
  // La mitad de abajo de la hoja, con otro material que no deja ver
  const jar = made([...ball, ...pane({ preset: "glass" }), { op: "material.create", name: "papel", color: "#ffffff" }, { op: "mesh.box", name: "tarro", size: [2, 0.1, 2], at: [0, -0.5, 0] }, { op: "material.assign", target: "tarro", material: "claro" }, { op: "material.assign", target: "tarro", faces: "front", material: "papel" }]), [x, y, z] = seen(jar).at(0.5, 0.5)
  assert.ok(Math.abs(x - y) < 14 && Math.abs(y - z) < 14, `el papel tapa: ${[x, y, z]}`)
})

test("el tinte es el del grosor, sin llegar a negro, y lo opaco no lleva nada de esto", () => {
  const m = (more: object): any => ({ ...DEFAULT_MATERIAL, color: "#ffffff", roughness: 0, transmission: 1, ...more }), wine = { attenuationColor: "#8c0f24", attenuationDistance: 0.01 }
  assert.equal(paneOf({ ...DEFAULT_MATERIAL }, 1), null)
  const thin = paneOf(m(wine), 0.001)!, thick = paneOf(m(wine), 0.01)!, vast = paneOf(m(wine), 10)!
  assert.ok(thin.tint[0] > 0.9 && Math.abs(thick.tint[0] - 0x8c / 255) < 1e-6 && vast.tint[0] > 0.2, JSON.stringify([thin, thick, vast]))
  assert.ok(paneOf(m({ roughness: 0.6 }), 0)!.cover > paneOf(m({}), 0)!.cover + 0.2, "el esmerilado se ve más")
  // Un cubo de un metro: 4 · 1 / 6
  const P = Float32Array.from({ length: 24 }, (_, i) => ((Math.floor(i / 3) >> (i % 3)) & 1 ? 0.5 : -0.5)), C = [0, 2, 3, 0, 3, 1, 4, 5, 7, 4, 7, 6, 0, 1, 5, 0, 5, 4, 2, 6, 7, 2, 7, 3, 0, 4, 6, 0, 6, 2, 1, 3, 7, 1, 7, 5]
  assert.ok(Math.abs(chordOf(P, C) - 4 / 6) < 1e-6)
})
