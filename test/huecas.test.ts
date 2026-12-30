// Piezas huecas cortadas y tapadas, paneles hundidos que salen por detrás, picos en el borde y puntos de giro con hijos en marcha.
import { test } from "node:test"
import assert from "./asegura.ts"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import * as prim from "../src/mesh/primitives.ts"
import { flipFaces } from "../src/mesh/sides.ts"
import { worldMatrix } from "../src/core/doc.ts"
import { stateAtTime } from "../src/core/time.ts"
import { type PolyMesh, m4, mergeMeshes } from "../src/mesh/mesh.ts"
import { tangleOf } from "../src/mesh/tangle.ts"
import { Kulture } from "../src/engine.ts"

const near = (a: number, b: number, tol = 1e-9, what = "") => assert.ok(Math.abs(a - b) <= tol, `${what} ${a} ≈ ${b}`)
const fresh = (): any => new Kulture(mkdtempSync(join(tmpdir(), "huecas-")))
const run = (k: any, ...ops: any[]) => { const r = k.do({ ops }); assert.ok(r.ok, JSON.stringify(r.error)); return r }
const fails = (k: any, op: any, re: RegExp) => { const r = k.do({ ops: [op] }); assert.equal(r.ok, false, JSON.stringify(r)); assert.match(`${r.error.message} ${r.error.hint ?? ""}`, re) }
const mesh = (k: any, id: string): PolyMesh => k.doc.state.objects.get(id).mesh
const health = (k: any, id: string) => k.ask({ what: "health", object: id }).health[id]
const HOLLOW = [{ op: "mesh.box", name: "a", size: 1 }, { op: "mesh.box", name: "b", size: 0.6 }, { op: "mesh.boolean", target: "a", tool: "b", mode: "difference" }]
const turned = (m: PolyMesh): PolyMesh => flipFaces(m, new Uint8Array(m.nf).fill(1))
const area = (m: PolyMesh, region: string): number => { let s = 0; for (let f = 0; f < m.nf; f++) if (m.regionOf(f) === region) s += m.faceArea(f); return s }

test("cortar algo hueco y taparlo deja la corona, no una tapa encima de otra", () => {
  const k = fresh()
  run(k, ...HOLLOW, { op: "mesh.slice", target: "a", axis: "z", at: 0.05, clear: "above", cap: true })
  near(area(mesh(k, "a"), "slice.cap"), 1 - 0.36, 1e-9, "caja")
  near(mesh(k, "a").volume(), 0.55 - 0.36 * 0.35, 1e-9, "lo que ocupa")
  assert.equal(tangleOf(mesh(k, "a")).doubled, undefined)
  assert.equal(health(k, "a").ok, true)
  // En dos mitades, y torcido: cada una con su corona
  const s = fresh()
  run(s, ...HOLLOW, { op: "mesh.slice", target: "a", normal: [0.3, 0, 1], point: [0, 0, 0], split: true, name: "c" })
  for (const id of ["a", "c"]) assert.equal(health(s, id).ok, true, id)
  near(mesh(s, "a").volume() + mesh(s, "c").volume(), 1 - 0.216, 1e-9)
  // Dos agujeros en la misma tapa, y una isla dentro de un hueco
  const d = fresh()
  run(d, { op: "mesh.box", name: "a", size: [3, 1, 1] }, { op: "mesh.box", name: "b", size: 0.6, at: [-0.8, 0, 0] }, { op: "mesh.box", name: "e", size: 0.6, at: [0.8, 0, 0] }, { op: "mesh.boolean", target: "a", tool: ["b", "e"], mode: "difference" }, { op: "mesh.box", name: "isla", size: 0.2, at: [0.8, 0, 0] }, { op: "object.join", target: ["a", "isla"], name: "a" })
  run(d, { op: "mesh.slice", target: "a", axis: "z", at: 0.03, clear: "above", cap: true })
  near(area(mesh(d, "a"), "slice.cap"), 3 - 0.72 + 0.04, 1e-9, "dos agujeros y una isla")
  assert.equal(health(d, "a").ok, true)
})

test("la boca de un tubo de pared gruesa se tapa con una corona", () => {
  const k = fresh()
  run(k, ...HOLLOW, { op: "mesh.slice", target: "a", axis: "z", at: 0.05, clear: "above" })
  const r = run(k, { op: "mesh.fill", target: "a" }).results[0]
  assert.equal(r.closed, true)
  near(area(mesh(k, "a"), "fill"), 0.64, 1e-9)
  // Dos bocas a distinta altura no son la misma tapa
  const t = fresh()
  run(t, { op: "mesh.cylinder", name: "c", radius: 0.5, height: 1 }, { op: "mesh.delete", target: "c", faces: ["top", "bottom"] }, { op: "mesh.fill", target: "c" })
  assert.equal(health(t, "c").ok, true)
})

test("la salud ve un hueco tapado por fuera y por dentro, y repararlo no lo vuelve macizo", () => {
  // Como salía antes, o como viene de otro programa: dos cajas abiertas por arriba, la de dentro vuelta del revés, cada una con su tapa a la misma altura
  const outer = prim.box([1, 1, 0.55]), inner = turned(prim.box([0.6, 0.6, 0.35])), m = mergeMeshes([{ mesh: outer, matrix: m4.translation([0, 0, 0.275]) }, { mesh: inner, matrix: m4.translation([0, 0, 0.375]) }])
  near(tangleOf(m).doubled!.area, 0.36, 1e-9)
  const k = fresh()
  run(k, { op: "mesh.box", name: "a", size: 1 })
  k.doc.state.objects.set("a", { ...k.doc.state.objects.get("a"), mesh: m })
  assert.equal(health(k, "a").ok, false)
  const r = run(k, { op: "mesh.repair", target: "a", all: true }).results[0]
  // Las dos tapas que se pisaban, cada una con sus 0,36
  near(r.peeled, 0.72, 1e-6)
  near(mesh(k, "a").volume(), 0.55 - 0.36 * 0.35, 1e-9)
  assert.equal(health(k, "a").ok, true)
  // Dos cajas apoyadas una en otra siguen siendo dos piezas que se tocan
  assert.equal(tangleOf(mergeMeshes([{ mesh: prim.box([1, 1, 1]), matrix: m4.identity() }, { mesh: prim.box([0.6, 0.6, 1]), matrix: m4.translation([0, 0, 1]) }])).doubled, undefined)
})

test("un panel hundido que sale por detrás o se cruza con el de al lado se dice", () => {
  const k = fresh()
  run(k, { op: "mesh.box", name: "placa", size: [1, 0.05, 1] }, { op: "mesh.box", name: "cubo", size: 1 }, { op: "mesh.box", name: "bien", size: 1 })
  assert.match(run(k, { op: "mesh.inset", target: "placa", faces: "front", amount: 0.1, depth: -0.1 }).warnings.join(), /atraviesa "placa"/)
  assert.match(run(k, { op: "mesh.inset", target: "cubo", faces: ["front", "top"], amount: 0.05, depth: -0.2, mode: "individual" }).warnings.join(), /atraviesa "cubo"/)
  assert.equal(run(k, { op: "mesh.inset", target: "bien", faces: "front", amount: 0.1, depth: -0.1 }).warnings, undefined)
})

test("hundir una cara entera más de lo que mide la pieza no la deja vacía ni del revés", () => {
  const k = fresh()
  run(k, { op: "mesh.box", name: "a", size: 1 })
  fails(k, { op: "mesh.extrude", target: "a", faces: "top", distance: -1, clean: true }, /entero|no queda nada/)
  fails(k, { op: "mesh.extrude", target: "a", faces: "top", distance: -1.4, clean: true }, /del revés/)
  run(k, { op: "mesh.extrude", target: "a", faces: "top", distance: -0.4, clean: true })
  near(mesh(k, "a").volume(), 0.6, 1e-9)
})

test("sacar en pico un punto del borde de una lámina no le quita un bocado", () => {
  const k = fresh()
  run(k, { op: "mesh.plane", name: "h", size: [1, 1], segments: [4, 4] })
  const m = mesh(k, "h"), was = m.nf
  let edge = -1, mid = -1
  for (let v = 0; v < m.nv; v++) { const p = m.vert(v); if (Math.hypot(p[0], p[1]) < 1e-9) mid = v; if (Math.abs(p[0] + 0.5) < 1e-9 && Math.abs(p[1]) < 1e-9) edge = v }
  fails(k, { op: "mesh.extrude", target: "h", points: [edge], distance: 0.2, width: 0.05 }, /borde de la lámina/)
  assert.equal(mesh(k, "h").nf, was)
  const r = run(k, { op: "mesh.extrude", target: "h", points: [edge, mid], distance: 0.2, width: 0.05 })
  assert.equal(r.results[0].extruded, 1)
  assert.match(r.warnings.join(), /1 de esos puntos está en el borde/)
  near(mesh(k, "h").bbox().max[2], 0.2, 1e-9)
})

test("cambiar los ejes de una pieza no cambia por dónde va lo que cuelga de ella", () => {
  const k = fresh(), where = () => ["h", "n"].flatMap((id) => [0, 0.7, 2].flatMap((t) => { const s = stateAtTime(k.doc.state, t); return worldMatrix(s, s.objects.get(id)!) as unknown as number[] }))
  run(k, { op: "mesh.box", name: "a", size: 1 }, { op: "mesh.box", name: "h", size: 0.2, at: [0, 0, 1] }, { op: "mesh.box", name: "n", size: 0.1, at: [0, 0, 1.3] }, { op: "object.parent", target: "h", parent: "a" }, { op: "object.parent", target: "n", parent: "h" })
  run(k, { op: "anim.tween", target: "h", move: [1, 0, 0], start: 0, end: 2 }, { op: "anim.tween", target: "n", to: [0, 0.5, 1.5], start: 0, end: 2 })
  const was = where()
  run(k, { op: "object.pivot", target: "a", to: "base", axes: [0, 0, 30] })
  where().forEach((x, i) => near(x, was[i], 1e-9, `${i}`))
  run(k, { op: "object.pivot", target: "h", to: "left", axes: [20, 0, 45] })
  // El propio hijo cambia de ejes; su nieto, que se mueve a un sitio, no
  where().slice(48).forEach((x, i) => near(x, was[48 + i], 1e-9, `nieto ${i}`))
})

test("un grabado donde el dibujo pasa de una cara a otra acaba siempre", () => {
  for (const [body, draw] of [
    [[{ op: "mesh.capsule", radius: 0.045, height: 0.2, name: "a" }, { op: "object.transform", target: "a", rotate: [-32.96747207314124, -25.43641804970634, 254.12688028725185] }], { outline: { text: "gyq@", size: 0.03 }, depth: -0.002, turn: 90 }],
    [[{ op: "mesh.lathe", profile: [[0, 0], [0.04, 0], [0.045, 0.05], [0.04, 0.12], [0.015, 0.17], [0.015, 0.2], [0, 0.2]], segments: 32, name: "a" }], { outline: { rect: [0.05, 0.03], radius: 0.005 }, depth: 0.001, facing: "top" }],
  ] as const) {
    const k = fresh()
    run(k, ...body)
    run(k, { op: "mesh.imprint", target: "a", ...draw })
    assert.deepEqual(mesh(k, "a").edges().tally, { open: 0, crowded: 0 })
  }
})
