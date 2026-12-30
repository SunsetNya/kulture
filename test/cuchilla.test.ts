// Cortar la malla: la cuchilla de punto a punto, proyectada y atravesando, y el plano inclinado que parte en dos.
import { test } from "node:test"
import assert from "./asegura.ts"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import * as prim from "../src/mesh/primitives.ts"
import { triangulate } from "../src/mesh/edit.ts"
import { type PolyMesh, foldedFace } from "../src/mesh/mesh.ts"
import { cutAlong, cutThrough } from "../src/mesh/knife.ts"
import { Kulture } from "../src/engine.ts"

const near = (a: number, b: number, tol = 1e-9, what = "") => assert.ok(Math.abs(a - b) <= tol, `${what} ${a} ≈ ${b}`)
const fresh = (): any => new Kulture(mkdtempSync(join(tmpdir(), "cuchilla-")))
const run = (k: any, ...ops: any[]) => { const r = k.do({ ops }); assert.ok(r.ok, JSON.stringify(r.error)); return r }
const fails = (k: any, op: any, re: RegExp) => { const r = k.do({ ops: [op] }); assert.equal(r.ok, false, JSON.stringify(r)); assert.match(`${r.error.message} ${r.error.hint ?? ""}`, re) }
const mesh = (k: any, id: string): PolyMesh => k.doc.state.objects.get(id).mesh
const long = (m: PolyMesh, keys: Iterable<number>): number => [...keys].reduce((s, k) => { const [a, b] = m.edgeFromKey(k), p = m.vert(a), q = m.vert(b); return s + Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) }, 0)
/** Misma superficie, mismo volumen, nada abierto y ninguna cara mala. */
function whole(m: PolyMesh, was: PolyMesh, what: string) {
  assert.deepEqual(m.edges().tally, was.edges().tally, what)
  near(m.area(), was.area(), 1e-9 * was.area(), `${what}, área:`)
  near(m.volume(), was.volume(), 1e-9 * Math.abs(was.volume()) + 1e-12, `${what}, volumen:`)
  for (let f = 0; f < m.nf; f++) { const v = m.face(f); assert.equal(new Set(v).size, v.length, `${what}: cara ${f}`); assert.ok(m.faceArea(f) > 1e-12 && !foldedFace(m, f), `${what}: cara ${f}`) }
}
const cube = prim.box([1, 1, 1])

test("de un punto a otro por la superficie: dobla las esquinas y mide lo que tiene que medir", () => {
  // De la mitad de la cara de delante a la mitad de la de arriba: medio metro por cada una
  const a = cutAlong(cube, [[0, -0.5, 0], [0, 0, 0.5]], {})
  whole(a.mesh, cube, "dos caras")
  assert.equal(a.split, 2)
  // El corte y, en cada punta, una unión a su esquina más cercana
  near(long(a.mesh, a.line), 1, 1e-9)
  // De arista a arista no hacen falta uniones
  const b = cutAlong(cube, [[-0.5, -0.5, 0.2], [0.5, -0.5, -0.1], [0.5, 0.5, 0.3]], {})
  whole(b.mesh, cube, "tres aristas")
  assert.equal(b.mesh.nf, 8)
  assert.equal(b.mesh.nv, 11)
  // Lo mismo sobre triángulos y sobre una rejilla
  for (const [what, m] of [["triángulos", triangulate(cube)], ["rejilla", prim.box([1, 1, 1], [5, 4, 3])]] as const) { const r = cutAlong(m, [[-0.5, -0.5, 0.2], [0.5, -0.5, -0.1], [0.5, 0.5, 0.3]], {}); whole(r.mesh, m, what); near(long(r.mesh, r.line), Math.hypot(1, 0.3) + Math.hypot(1, 0.4), 1e-9, what) }
})

test("se engancha a los vértices y a las aristas que toca, sin dejar astillas", () => {
  const g = prim.plane([1, 1], [4, 4]), r = cutAlong(g, [[-0.5, -0.5, 0], [0.5, 0.5, 0]], {})
  whole(r.mesh, g, "diagonal")
  assert.equal(r.mesh.nv, g.nv, "pasa por los vértices que ya había")
  assert.equal(r.mesh.nf, 20)
  // Por encima de una línea que ya estaba, no añade nada
  const same = cutAlong(g, [[-0.5, 0, 0], [0.5, 0, 0]], {})
  assert.equal(same.mesh.nf, g.nf)
  assert.equal(same.line.size, 4)
  // Con `snap`, un punto a medio centímetro de un vértice es ese vértice
  assert.equal(cutAlong(g, [[0.004, 0.003, 0], [0.25, 0.246, 0]], { snap: 0.01 }).mesh.nv, g.nv)
})

test("cerrada dentro de una cara, por varias caras y en algo curvo", () => {
  const eye = cutAlong(cube, [[-0.1, -0.5, 0], [0.1, -0.5, 0], [0, -0.5, 0.2]], { closed: true })
  whole(eye.mesh, cube, "un triángulo en una cara")
  assert.equal(eye.line.size, 3)
  const corner = cutAlong(cube, [[0.3, -0.5, 0.5], [0.5, -0.5, 0.3], [0.5, -0.3, 0.5]], { closed: true })
  whole(corner.mesh, cube, "alrededor de una esquina")
  const s = prim.uvSphere(0.5, 48, 24), k = fresh()
  run(k, { op: "mesh.sphere", name: "s", radius: 0.5, segments: 48, rings: 24 })
  const r = run(k, { op: "mesh.knife", target: "s", path: [[-0.15, -1, 0.05], [0.15, -1, 0.05], [0, -1, 0.3]], closed: true, facing: "-y", tag: "ojo" }).results[0], m = mesh(k, "s")
  assert.deepEqual(m.edges().tally, { open: 0, crowded: 0 })
  near(m.volume(), s.volume(), 1e-6)
  assert.equal(r.newRegion, "ojo")
  let area = 0, front = 0
  for (let f = 0; f < m.nf; f++) if (m.regionOf(f) === "ojo") { area += m.faceArea(f); front += m.faceArea(f) * -m.faceNormal(f)[1] }
  near(front, 0.5 * 0.3 * 0.25, 1e-3, "visto de frente mide lo que el triángulo:")
  run(k, { op: "mesh.extrude", target: "s", faces: "ojo", distance: -0.05 })
  assert.deepEqual(mesh(k, "s").edges().tally, { open: 0, crowded: 0 })
})

test("proyectada corta lo de delante y lo de detrás, y también los lados que se ven de canto", () => {
  const r = cutThrough(cube, [[-0.2, 0, -1], [-0.2, 0, 0.1], [1, 0, 0.1]], [0, -1, 0], {})
  whole(r.mesh, cube, "una L que atraviesa")
  // Delante y detrás, 0,6 + 0,7 cada una; abajo y a la derecha, un metro de fondo
  near(long(r.mesh, r.line), 2 * (0.6 + 0.7) + 2, 1e-9)
  const m = prim.uvSphere(0.5, 32, 16), ring = Array.from({ length: 24 }, (_, i): [number, number, number] => [0.2 * Math.cos((i * Math.PI) / 12), 0, 0.2 * Math.sin((i * Math.PI) / 12)]), c = cutThrough(m, ring, [0, -1, 0], { closed: true })
  assert.deepEqual(c.mesh.edges().tally, { open: 0, crowded: 0 })
  near(c.mesh.volume(), m.volume(), 1e-6)
  const k = fresh()
  run(k, { op: "mesh.sphere", name: "s", radius: 0.5 }, { op: "mesh.knife", target: "s", path: ring, closed: true, facing: "-y", through: true, tag: "tapa" })
  const caps = mesh(k, "s"), y = Array.from({ length: caps.nf }, (_, f) => f).filter((f) => caps.regionOf(f) === "tapa").map((f) => Math.sign(caps.faceCenter(f)[1]))
  assert.ok(y.includes(1) && y.includes(-1), "por delante y por detrás")
})

test("el corte se abre, sigue a una curva de la escena, y dice por qué no puede", () => {
  const k = fresh()
  run(k, { op: "mesh.plane", name: "tela", size: 1, segments: 6 })
  const r = run(k, { op: "mesh.knife", target: "tela", path: [[-0.3, 0.05, 0], [0, 0.12, 0], [0.3, 0.03, 0]], gap: 0.02 }).results[0]
  assert.ok(r.opened > 0)
  assert.ok(mesh(k, "tela").edges().tally.open > 24, "los labios de la raja son bordes")
  assert.ok(mesh(k, "tela").area() < 1 && mesh(k, "tela").area() > 0.97)
  run(k, { op: "mesh.sphere", name: "bola", radius: 0.5, at: [3, 0, 0] }, { op: "curve.create", name: "raya", points: [[2.6, -0.6, 0.1], [3, -0.6, 0.2], [3.4, -0.6, 0.1]] }, { op: "mesh.knife", target: "bola", path: { curve: "raya" }, facing: "-y" })
  assert.deepEqual(mesh(k, "bola").edges().tally, { open: 0, crowded: 0 })
  fails(k, { op: "mesh.knife", target: "bola", path: [[0, 0, 0]] }, /dos puntos o más/)
  fails(k, { op: "mesh.knife", target: "bola", path: [[0, 0, 0.5], [0, 0.5, 0]], through: true }, /`through` necesita `facing`/)
  fails(k, { op: "mesh.knife", target: "bola", path: [[2, 0, 0.5], [0, 0.5, 0]], facing: "-y" }, /no cae en la malla/)
  fails(k, { op: "mesh.knife", target: "bola", path: [[0, 0, 0.5], [0, 0.5, 0]], tag: "x" }, /closed: true/)
})

test("un plano inclinado, y partir la pieza en dos mitades tapadas", () => {
  const k = fresh()
  run(k, { op: "mesh.box", name: "pan", size: 1, at: [2, 0, 0] })
  const r = run(k, { op: "mesh.slice", target: "pan", normal: [1, 0, 1], point: [0, 0, 0], split: true, name: "rebanada" }).results[0]
  assert.deepEqual(r.pieces, ["pan", "rebanada"])
  assert.deepEqual(r.volumes, [0.5, 0.5])
  for (const id of r.pieces) { assert.deepEqual(mesh(k, id).edges().tally, { open: 0, crowded: 0 }); near(mesh(k, id).volume(), 0.5); assert.equal(mesh(k, id).regionCounts()["slice.cap"], 1) }
  assert.ok(mesh(k, "rebanada").faceCenter(0)[0] + 1 > 0)
  run(k, { op: "mesh.box", name: "b", size: 1 }, { op: "mesh.slice", target: "b", normal: "+z", point: [0, 0, 0.2] })
  assert.equal(mesh(k, "b").nf, 10)
  fails(k, { op: "mesh.slice", target: "b", normal: [1, 0, 0], axis: "z", at: 0 }, /no los dos/)
  fails(k, { op: "mesh.slice", target: "b" }, /Di por dónde/)
  fails(k, { op: "mesh.slice", target: "b", normal: [1, 0, 0], point: [4, 0, 0] }, /no toca la malla/)
  fails(k, { op: "mesh.slice", target: "b", axis: "z", at: 0, split: true, clear: "below" }, /los dos lados/)
})
