// Pasar a una malla ligera lo que se ve en otra fina: que cada color caiga en su sitio, que el relieve mire a su lado, que lo que no hay salga vacío y que se avise de lo
// que no tiene sentido pedir.

import { after, test } from "node:test"
import assert from "./asegura.ts"
import { mkdirSync, mkdtempSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { worldBox } from "../src/core/doc.ts"
import { Kulture } from "../src/engine.ts"
import { readImage } from "../src/io/image.ts"

const root = mkdtempSync(join(tmpdir(), "kulture-")), engines: Kulture[] = []
mkdirSync(join(root, "proyectos"), { recursive: true })
const fresh = (): any => { const k = new Kulture(root); engines.push(k); return k }
after(async () => { for (const k of engines) await k.close() })
const go = (k: any, ...ops: object[]): any => { const r = k.do({ ops }); assert.ok(r.ok, JSON.stringify(r.error)); return r }
const near = (a: number, b: number, by: number): void => assert.ok(Math.abs(a - b) <= by, `${a}, y se esperaba ${b} ± ${by}`)
const map = (file: string): { width: number; height: number; at: (u: number, v: number) => number[] } => {
  const i = readImage(readFileSync(join(root, "proyectos", file)), file) as any, n = i.data.length / (i.width * i.height)
  return { width: i.width, height: i.height, at: (u, v) => { const x = Math.min(i.width - 1, Math.floor(u * i.width)), y = Math.min(i.height - 1, Math.floor((1 - v) * i.height)); return [...i.data.slice((y * i.width + x) * n, (y * i.width + x) * n + n)] } }
}
/** Un plano de un metro, de pie sobre el suelo y mirando arriba, con sus UV de borde a borde: u es x, v es y. */
const plano = (name: string, n: number, z: (x: number, y: number) => number, more: object = {}): object => ({ op: "mesh.build", name, uv: true, rows: Array.from({ length: n + 1 }, (_, j) => Array.from({ length: n + 1 }, (_, i) => [i / n - 0.5, j / n - 0.5, z(i / n - 0.5, j / n - 0.5)])), smooth: 180, ...more })

test("cada color y cada brillo caen en su sitio, y el relieve mira a su lado", () => {
  const k = fresh()
  go(k, { op: "material.create", name: "dos", color: "#c02010", roughness: 0.9, layers: [{ name: "izquierda", mask: { facing: "+z", within: 90 }, set: { color: "#c02010" } }, { name: "derecha", mask: { gradient: { axis: "x", from: 0.0, to: 0.001 } }, set: { color: "#1030c0", roughness: 0.2 } }] })
  // La fina, con un lomo a lo largo de y: a su izquierda la superficie mira hacia -x y a su derecha, hacia +x
  go(k, plano("fina", 200, (x) => 0.03 * Math.exp(-((x / 0.12) ** 2)), { material: "dos" }), plano("ligera", 1, () => 0))
  const r = k.io({ action: "capture", target: "ligera", from: "fina", size: 256, reach: 0.06, shade: 0 })
  assert.equal(r.ok, true); assert.equal(r.found, 100); near(r.millimetresPerPixel, 1000 / 256, 0.05)
  const color = map(r.files.color), normal = map(r.files.normal), rough = map(r.files.roughness), [a, b] = [color.at(0.2, 0.5), color.at(0.8, 0.5)]
  assert.ok(a[0] > 150 && a[2] < 60, `izquierda ${a}`); assert.ok(b[2] > 150 && b[0] < 60, `derecha ${b}`)
  near(rough.at(0.2, 0.3)[0], 230, 3); near(rough.at(0.8, 0.3)[0], 51, 3)
  // Pendiente de la campana en x = ∓0,085: 0,03·2·0,085/0,12²·e^(-0,5) = 0,215 → el seno, 0,21 a cada lado
  near(normal.at(0.415, 0.5)[0], 127.5 * (1 - 0.21), 5); near(normal.at(0.585, 0.5)[0], 127.5 * (1 + 0.21), 5)
  near(normal.at(0.585, 0.5)[1], 127.5, 3); assert.ok(normal.at(0.05, 0.5)[2] > 250)
  // La ligera se queda puesta con ellas
  const mat = k.doc.state.materials.get(r.material); assert.ok(mat); assert.deepEqual(k.doc.state.objects.get("ligera").materials, [r.material])
})
test("con las UV reflejadas, el relieve no se vuelve del revés", () => {
  const k = fresh()
  go(k, plano("fina", 200, (_, y) => 0.03 * Math.exp(-((y / 0.12) ** 2))), plano("ligera", 1, () => 0), { op: "uv.transform", target: "ligera", scale: [-1, 1] })
  const r = k.io({ action: "capture", target: "ligera", from: "fina", size: 256, reach: 0.06, shade: 0 }), g = map(r.files.normal)
  // Verde hacia arriba (glTF): por encima del lomo, en v mayor, la superficie mira hacia +y
  assert.ok(g.at(0.5, 0.585)[1] > 145, `arriba ${g.at(0.5, 0.585)}`); assert.ok(g.at(0.5, 0.415)[1] < 110, `abajo ${g.at(0.5, 0.415)}`)
})
test("donde no hay nada delante, con `cut` sale transparente, y sin él se avisa", () => {
  const k = fresh()
  go(k, { op: "material.create", name: "rojo", color: "#ff0000" }, { op: "mesh.plane", name: "media", size: [0.5, 1], at: [-0.25, 0, 0.01], material: "rojo" }, plano("ligera", 1, () => 0))
  const r = k.io({ action: "capture", target: "ligera", from: ["media"], size: 256, reach: 0.05, cut: true, shade: 0 }), c = map(r.files.color)
  assert.equal(c.at(0.2, 0.5)[3], 255); assert.equal(c.at(0.8, 0.5)[3], 0); near(r.found, 50, 2)
  const w = k.io({ action: "capture", target: "ligera", from: ["media"], size: 256, reach: 0.05, shade: 0 }); assert.match(w.warnings[0], /no ha encontrado nada/)
})
test("lo hundido sale más oscuro, y con shade: 0, igual", () => {
  const k = fresh(), hoyo = (x: number, y: number): number => (Math.hypot(x, y) < 0.04 ? -0.12 : 0)
  go(k, { op: "material.create", name: "gris", color: "#808080" }, plano("fina", 160, hoyo, { material: "gris" }), plano("ligera", 1, () => 0))
  const ask = (shade: number): number[][] => { const r = k.io({ action: "capture", target: "ligera", from: "fina", size: 256, reach: 0.2, shade }), c = map(r.files.color); return [c.at(0.5, 0.5), c.at(0.1, 0.1)] }
  const [dentro, fuera] = ask(1); assert.ok(dentro[0] < fuera[0] - 25, `${dentro} ${fuera}`)
  const [a, b] = ask(0); near(a[0], b[0], 1)
})
test("lo que no tiene sentido se dice", () => {
  const k = fresh()
  go(k, { op: "mesh.sphere", name: "bola", radius: 0.2 }, { op: "mesh.box", name: "caja", size: 0.3 }, { op: "mesh.box", name: "lejos", size: 0.1, at: [5, 0, 0] })
  const dice = (req: object, what: RegExp): void => { try { k.io({ action: "capture", ...req }) } catch (e: any) { assert.match(`${e.message} ${e.details?.hint ?? ""}`, what); return } assert.fail("no se ha quejado") }
  dice({ target: "caja", from: "bola" }, /uv\.unwrap/); go(k, { op: "uv.unwrap", target: "caja" })
  dice({ target: "caja" }, /from/); dice({ from: "bola" }, /target/); dice({ target: "caja", from: "bola", size: 300 }, /512/); dice({ target: "caja", from: "lejos" }, /reach/); dice({ target: "caja", from: "bola", tamaño: 3 }, /Parámetro desconocido/)
})
test("con `faces`, la ligera se saca sola de las piezas finas: barro, algo girado y lo que cuelga, en una orden", () => {
  const k = fresh()
  go(k, { op: "material.create", name: "verde", color: "#10c020" }, { op: "material.create", name: "azul", color: "#1020c0" },
    { op: "clay.create", name: "cuerpo", resolution: 90, material: "verde", at: [0.4, 0, 0], parts: [{ name: "bola", shape: "sphere", at: [0, 0, 0.5], radius: 0.4 }, { name: "nariz", shape: "sphere", at: [0, -0.4, 0.5], radius: 0.1, blend: 0.03 }] },
    { op: "mesh.sphere", name: "gorro", radius: 0.2, segments: 64, at: [0.4, 0, 1], rotate: [0, 30, 0], material: "azul", parent: "cuerpo" })
  const antes = k.doc.state.objects.get("cuerpo"), r = k.io({ action: "capture", target: "ligera", from: "cuerpo", faces: 1200, size: 512 }), o = k.doc.state.objects.get("ligera")
  assert.deepEqual(r.from.sort(), ["cuerpo", "gorro"]); assert.ok(r.triangles.before > 8000 && r.triangles.after <= 1200, JSON.stringify(r.triangles)); assert.ok(r.found > 99, `${r.found}`)
  // En su sitio, y las finas, intactas
  const b = o.mesh.bbox(); near(b.min[0], 0, 0.02); near(b.max[2], 1.2, 0.02); assert.equal(k.doc.state.objects.get("cuerpo"), antes)
  // El gorro es azul y el cuerpo, verde, también en la imagen: se busca una cara de cada uno
  const color = map(r.files.color), media = (z: number): number[] => { const m = o.mesh; let best = 1e9, at = 0; for (let f = 0; f < m.nf; f++) { const v = m.vert(m.FV[m.FO[f]]), d = Math.hypot(v[0] - 0.4, v[2] - z, v[1] + 0.1); if (d < best) (best = d), (at = f) } let u = 0, w = 0; for (let c = m.FO[at]; c < m.FO[at + 1]; c++) (u += o.uv.data[c * 2] / 3), (w += o.uv.data[c * 2 + 1] / 3); return color.at(u, w) }
  const [alto, medio] = [media(1.2), media(0.1)]; assert.ok(alto[2] > 120 && alto[1] < 90, `gorro ${alto}`); assert.ok(medio[1] > 100 && medio[2] < 90, `cuerpo ${medio}`)
  assert.throws(() => k.io({ action: "capture", target: "ligera", from: "cuerpo", faces: 500 }), /Ya hay un objeto/)
  assert.throws(() => k.io({ action: "capture", target: "otra", from: "cuerpo", faces: 500, size: 77 }), /512/); assert.equal(k.doc.state.objects.has("otra"), false)
})
test("mesh.proxy deja como está lo que ya es ligero, y avisa si no puede bajar tanto", () => {
  const k = fresh(); go(k, { op: "mesh.box", name: "caja", size: 1 })
  const r = go(k, { op: "mesh.proxy", from: ["caja"], name: "p", faces: 500 }).results[0]; assert.equal(r.triangles.after, 12); assert.ok(k.doc.state.objects.get("p").uv)
})
test("una uña sale donde está, y no como su lámina extendida", () => {
  const k = fresh()
  // Un dedo azul con su uña blanca, y una rejilla ligera que pasa justo por encima de los dos
  go(k, { op: "material.create", name: "azul", color: "#2040d0" }, { op: "material.create", name: "blanca", color: "#ffffff" }, { op: "clay.create", name: "dedo", resolution: 160, material: "azul", parts: [{ name: "f", shape: "limb", path: [[-0.03, 0, 0], [0, 0, 0]], radius: [0.008, 0.0075] }] }, { op: "clay.bake", target: "dedo" })
  go(k, { op: "mesh.nail", on: "dedo", name: "una", at: [-0.004, 0, 0.0075], along: [1, 0, 0], out: [0, 0, 1], material: "blanca" })
  const alto = 0.0092; go(k, { op: "mesh.build", name: "ligera", uv: true, rows: Array.from({ length: 13 }, (_, j) => Array.from({ length: 13 }, (_, i) => [-0.03 + (0.04 * i) / 12, -0.006 + (0.012 * j) / 12, alto])) })
  const r = k.io({ action: "capture", target: "ligera", from: ["dedo", "una"], size: 256, reach: 0.006, shade: 0 }), c = map(r.files.color)
  // Desde arriba, por el eje del dedo: donde un rayo da primero en la uña, blanco; antes de ella, azul
  const box = worldBox(k.doc.state, k.doc.state.objects.get("una")), [x0, x1] = [box.min[0], box.max[0]], u = (x: number): number => (x + 0.03) / 0.04
  for (const t of [0.25, 0.4, 0.55, 0.7, 0.85]) { const q = c.at(u(x0 + (x1 - x0) * t), 0.5); assert.ok(q[0] > 200 && q[1] > 200, `uña al ${t * 100} %: ${q}`) }
  const piel = c.at(u(x0 - 0.006), 0.5); assert.ok(piel[2] > 150 && piel[0] < 90, `piel ${piel}`)
})
