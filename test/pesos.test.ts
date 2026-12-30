// Repartir pesos a mano: que la zona mande donde se dice y se pierda alrededor sin saltar una raja, que una fila de huesos cambie en su articulación, que una
// pieza suelta vaya entera, y que quitar un hueso, guardar y pedir lo que no tiene sentido funcionen.

import { after, test } from "node:test"
import assert from "./asegura.ts"
import { mkdirSync, mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { evaluatedMesh } from "../src/core/doc.ts"
import { Kulture } from "../src/engine.ts"

const root = mkdtempSync(join(tmpdir(), "kulture-")), engines: Kulture[] = []
mkdirSync(join(root, "proyectos"), { recursive: true })
const fresh = (): any => { const k = new Kulture(root); engines.push(k); return k }
after(async () => { for (const k of engines) await k.close() })
const go = (k: any, ...ops: object[]): any => { const r = k.do({ ops }); assert.ok(r.ok, JSON.stringify(r.error)); return r }
const near = (a: number, b: number, by: number, what = ""): void => assert.ok(Math.abs(a - b) <= by, `${what} ${a}, y se esperaba ${b} ± ${by}`)
/** Cuánto lleva un hueso en el vértice más cercano a un sitio. */
function lleva(k: any, id: string, bone: string, p: number[]): number {
  const o = k.doc.state.objects.get(id), m = o.mesh, b = k.doc.state.objects.get(o.skin.rig).rig.bones.findIndex((x: any) => x.name === bone)
  let best = Infinity, at = 0, sum = 0
  for (let v = 0; v < m.nv; v++) { const q = m.vert(v), d = Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]); if (d < best) (best = d), (at = v) }
  for (let j = at * 4; j < at * 4 + 4; j++) if (o.skin.idx[j] === b) sum += o.skin.w[j]
  return sum
}
const suman1 = (k: any, id: string): void => { const { w } = k.doc.state.objects.get(id).skin; for (let v = 0; v < w.length; v += 4) near(w[v] + w[v + 1] + w[v + 2] + w[v + 3], 1, 1e-5, `vértice ${v / 4}`) }
const HUESOS = [{ name: "a", head: [0, 0, 0], tail: [0, 0, 1] }, { name: "b", parent: "a", head: [0, 0, 1], tail: [0, 0, 2] }, { name: "c", parent: "b", head: [0, 0, 2], tail: [0, 0, 3] }]
const tubo = (name: string): object => ({ op: "mesh.build", name, loop: true, rows: Array.from({ length: 61 }, (_, j) => Array.from({ length: 12 }, (_, i) => [0.2 * Math.cos((i / 12) * 2 * Math.PI), 0.2 * Math.sin((i / 12) * 2 * Math.PI), j / 20])) })

test("una fila de huesos cambia de uno a otro en su articulación, a lo largo de `blend`", () => {
  const k = fresh()
  go(k, tubo("brazo"), { op: "rig.create", name: "r", bones: HUESOS }, { op: "rig.bind", target: "brazo", rig: "r", bone: "a" }, { op: "rig.weights", target: "brazo", row: ["a", "b", "c"], blend: 0.4 })
  suman1(k, "brazo")
  for (const [z, a, b, c] of [[0.5, 1, 0, 0], [0.8, 1, 0, 0], [1, 0.5, 0.5, 0], [1.2, 0, 1, 0], [1.5, 0, 1, 0], [2, 0, 0.5, 0.5], [2.6, 0, 0, 1]]) { near(lleva(k, "brazo", "a", [0.2, 0, z]), a, 0.01, `a en ${z}`); near(lleva(k, "brazo", "b", [0.2, 0, z]), b, 0.01, `b en ${z}`); near(lleva(k, "brazo", "c", [0.2, 0, z]), c, 0.01, `c en ${z}`) }
})
test("una zona manda del todo, se pierde alrededor y no salta al otro lado de una raja", () => {
  const k = fresh()
  // Dos labios: dos planchas a dos milímetros una de otra, unidas solo por un extremo
  const fila = (y: number): number[][] => Array.from({ length: 41 }, (_, i) => [i / 40, y, 0]), U = [...Array.from({ length: 9 }, (_, j) => fila(0.4 - j * 0.049875).map((p) => p)), ...[]]
  const abajo = Array.from({ length: 9 }, (_, j) => fila(-0.003 - j * 0.05)), n = 41, points = [...U.flat(), ...abajo.flat()], faces: number[][] = []
  for (const base of [0, 9 * n]) for (let j = 0; j < 8; j++) for (let i = 0; i < 40; i++) faces.push([base + j * n + i, base + (j + 1) * n + i, base + (j + 1) * n + i + 1, base + j * n + i + 1])
  faces.push([8 * n + 39, 9 * n + 39, 9 * n + 40, 8 * n + 40])
  go(k, { op: "mesh.build", name: "cara", points, faces }, { op: "rig.create", name: "r", bones: [{ name: "cabeza", head: [0, 0.5, 0], tail: [0, 1, 0] }, { name: "mandibula", parent: "cabeza", head: [0, 0, 0], tail: [0, -0.4, 0] }] }, { op: "rig.bind", target: "cara", rig: "r", bone: "cabeza" })
  const r = go(k, { op: "rig.weights", target: "cara", bone: "mandibula", points: { where: "y < -0.1 && x < 0.5" }, soft: 0.2 }).results[0]
  suman1(k, "cara"); assert.ok(r.bones.mandibula > 5 && r.bones.cabeza > 50, JSON.stringify(r))
  near(lleva(k, "cara", "mandibula", [0.2, -0.3, 0]), 1, 1e-6); near(lleva(k, "cara", "mandibula", [0.6, -0.3, 0]), 0.316, 0.01, "a 12,5 cm de 20"); assert.ok(lleva(k, "cara", "mandibula", [0.2, -0.003, 0]) > 0.4)
  // El labio de arriba está a tres milímetros, pero por la superficie queda lejísimos
  assert.equal(lleva(k, "cara", "mandibula", [0.2, 0.001, 0]), 0); assert.equal(lleva(k, "cara", "mandibula", [0.9, -0.3, 0]), 0)
})
test("una pieza suelta va entera: al posar no se deforma", () => {
  const k = fresh(), lado = (m: any, from: number): number => Math.hypot(...m.vert(from).map((x: number, i: number) => x - m.vert(from + 6)[i]))
  go(k, { op: "mesh.box", name: "d1", size: [0.1, 0.1, 0.5], at: [0, 0, 1] }, { op: "mesh.box", name: "d2", size: [0.1, 0.1, 0.5], at: [0.3, 0, 2] }, { op: "object.join", target: ["d1", "d2"], name: "dientes" },
    { op: "rig.create", name: "r", bones: HUESOS }, { op: "rig.bind", target: "dientes", rig: "r", bone: "a" }, { op: "rig.weights", target: "dientes", row: ["a", "b", "c"], blend: 0.4 })
  const antes = k.doc.state.objects.get("dientes").mesh, d0 = lado(antes, 0)
  go(k, { op: "rig.pose", target: "r", bones: { b: { rotate: [70, 0, 0] } } })
  assert.ok(Math.abs(lado(evaluatedMesh(k.doc.state.objects.get("dientes")), 0) - d0) > 0.02, "sin pieces, el diente que cruza la articulación se dobla")
  const r = go(k, { op: "rig.weights", target: "dientes", pieces: true }).results[0]; assert.equal(r.pieces, 2); suman1(k, "dientes")
  const { idx, w } = k.doc.state.objects.get("dientes").skin; for (let v = 1; v < 8; v++) for (let j = 0; j < 4; j++) { assert.equal(idx[v * 4 + j], idx[j]); near(w[v * 4 + j], w[j], 1e-6) }
})
test("quitar un hueso lo reparte entre los demás, `amount` lo deja a medias y `mask` dibuja la zona", () => {
  const k = fresh()
  go(k, tubo("falda"), { op: "rig.create", name: "r", bones: HUESOS }, { op: "rig.bind", target: "falda", rig: "r", bone: "a" }, { op: "rig.weights", target: "falda", bone: "c", amount: 0.25 })
  near(lleva(k, "falda", "c", [0.2, 0, 1.5]), 0.25, 1e-5); near(lleva(k, "falda", "a", [0.2, 0, 1.5]), 0.75, 1e-5)
  go(k, { op: "rig.weights", target: "falda", bone: "a", amount: 0, points: { where: "z > 1" } })
  near(lleva(k, "falda", "c", [0.2, 0, 1.5]), 1, 1e-5); near(lleva(k, "falda", "a", [0.2, 0, 0.5]), 0.75, 1e-5)
  // Si era el único que tiraba, pasa al que lo sujeta: nada se queda sin dueño
  go(k, { op: "rig.weights", target: "falda", bone: "c", amount: 0, points: { where: "z > 1" } }); near(lleva(k, "falda", "b", [0.2, 0, 1.5]), 1, 1e-5)
  go(k, { op: "rig.weights", target: "falda", bone: "b", mask: { gradient: { axis: "z", from: 0, to: 1 } } }); near(lleva(k, "falda", "b", [0.2, 0, 0.5]), 0.5, 0.05); suman1(k, "falda")
})
test("los pesos puestos a mano se guardan, se deshacen y salen en el GLB", async () => {
  const k = fresh()
  go(k, tubo("brazo"), { op: "rig.create", name: "r", bones: HUESOS }, { op: "rig.bind", target: "brazo", rig: "r", bone: "a" }); go(k, { op: "rig.weights", target: "brazo", row: ["a", "b", "c"], blend: 0.4 })
  k.io({ action: "save", file: "pesos" }); const otro = fresh(); otro.io({ action: "open", file: "pesos" }); near(lleva(otro, "brazo", "b", [0.2, 0, 1]), 0.5, 0.01)
  assert.equal((await k.io({ action: "export", file: "pesos.glb" })).skeletons, 1); const b = fresh(); go(b, { op: "object.import", file: "pesos.glb" })
  const id = [...b.doc.state.objects.values()].find((x: any) => x.skin)!.id; near(lleva(b, id, "c", [0.2, 0, 2.6]), 1, 0.01); near(lleva(b, id, "a", [0.2, 0, 1]), 0.5, 0.02)
  k.history({ action: "undo" }); assert.equal(lleva(k, "brazo", "a", [0.2, 0, 2.6]), 1)
})
test("lo que no tiene sentido se dice", () => {
  const k = fresh(), mal = (op: object, what: RegExp): void => { const r = k.do({ ops: [op] }); assert.equal(r.ok, false); assert.match(`${r.error.message} ${r.error.hint ?? ""}`, what) }
  go(k, tubo("t"), { op: "rig.create", name: "r", bones: HUESOS }); mal({ op: "rig.weights", target: "t", bone: "a" }, /rig\.bind/); go(k, { op: "rig.bind", target: "t", rig: "r" })
  mal({ op: "rig.weights", target: "t" }, /quién manda/); mal({ op: "rig.weights", target: "t", bone: "a", row: ["a", "b"] }, /una de las dos/); mal({ op: "rig.weights", target: "t", bone: "codo" }, /codo/)
  mal({ op: "rig.weights", target: "t", bone: "a", points: { where: "z > 90" } }, /ningún punto/); mal({ op: "rig.weights", target: "t", bone: "a", soft: 0.1 }, /points/); mal({ op: "rig.weights", target: "t", row: ["a"] }, /dos huesos/); mal({ op: "rig.weights", target: "t", row: ["a", "b"], amount: 0 }, /bone/)
  assert.match(JSON.stringify(go(k, { op: "rig.weights", target: "t", row: ["a", "c"] }).warnings), /no cuelga/)
})
