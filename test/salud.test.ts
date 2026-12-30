// La salud de una malla que se atraviesa: verlo, decir dónde y cuánto, y arreglarlo.
import { test } from "node:test"
import assert from "./asegura.ts"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import * as prim from "../src/mesh/primitives.ts"
import { type PolyMesh, m4, mergeMeshes } from "../src/mesh/mesh.ts"
import { dropSlivers } from "../src/mesh/cleanup.ts"
import { tangleOf } from "../src/mesh/tangle.ts"
import { Kulture } from "../src/engine.ts"

const near = (a: number, b: number, tol = 1e-9, what = "") => assert.ok(Math.abs(a - b) <= tol, `${what} ${a} ≈ ${b}`)
const fresh = (): any => new Kulture(mkdtempSync(join(tmpdir(), "salud-")))
const run = (k: any, ...ops: any[]) => { const r = k.do({ ops }); assert.ok(r.ok, JSON.stringify(r.error)); return r }
const health = (k: any, id: string) => k.ask({ what: "health", object: id }).health[id]
const joined = (...l: [PolyMesh, number[]][]): PolyMesh => mergeMeshes(l.map(([mesh, at]) => ({ mesh, matrix: m4.translation(at as any) })))
const cube = prim.box([1, 1, 1])

test("dos cubos cruzados: dónde, cuánto mide el corte y lo que ocupan de verdad", () => {
  const k = fresh()
  run(k, { op: "mesh.box", name: "a", size: 1, at: [2, 0, 0] }, { op: "mesh.box", name: "b", size: 1, at: [2.5, 0.2, 0.3] }, { op: "object.join", target: ["a", "b"] })
  const h = health(k, "a")
  assert.equal(h.ok, false)
  assert.equal(h.crossings.between, "pieces")
  assert.equal(h.crossings.sites, 1)
  // El contorno de la caja de 0,5 × 0,8 × 0,7 que comparten, por donde pasa de una a otra
  near(h.crossings.length, 4)
  assert.deepEqual(h.crossings.at, [[2.25, 0.1, 0.15]])
  near(h.crossings.sharedVolume, 0.28)
  near(h.volume, 1.72)
  assert.match(h.problems[0], /2 piezas sueltas se atraviesan.*fuse: true/)
  run(k, { op: "mesh.repair", target: "a", fuse: true })
  assert.deepEqual([health(k, "a").ok, health(k, "a").volume, health(k, "a").crossings], [true, 1.72, undefined])
})

test("tocarse no es atravesarse: apoyados, pared con pared, encajados y con las caras partidas distinto", () => {
  for (const [what, m] of [
    ["apoyados", joined([cube, [0, 0, 0]], [cube, [0.3, 0.2, 1]])], ["pared con pared", joined([cube, [0, 0, 0]], [cube, [1, 0, 0]])], ["esquina con esquina", joined([cube, [0, 0, 0]], [cube, [1, 1, 1]])],
    ["en rejilla", joined([prim.box([1, 1, 1], [5, 4, 3]), [0, 0, 0]], [prim.box([1, 1, 1], [3, 3, 3]), [0.1, 0, 1]])], ["una dentro de otra", joined([cube, [0, 0, 0]], [prim.uvSphere(0.3, 24, 12), [0, 0, 0]])],
    ["una esfera", prim.uvSphere(0.5, 64, 32)], ["un toro", prim.torus(0.5, 0.15, 48, 24)], ["una esfera de cuadros", prim.quadSphere(0.5, 20)],
  ] as [string, PolyMesh][]) assert.equal(tangleOf(m).pairs, 0, what)
})

test("dos piezas que ocupan el mismo sitio sin cruzarse en ninguna línea también se ven", () => {
  const k = fresh()
  // La misma planta, una metida medio metro en la otra; y una esfera entera dentro de un cubo
  run(k, { op: "mesh.box", name: "a", size: 1 }, { op: "mesh.box", name: "b", size: 1, at: [0, 0, 0.5] }, { op: "object.join", target: ["a", "b"] }, { op: "mesh.box", name: "c", size: 1, at: [3, 0, 0] }, { op: "mesh.box", name: "d", size: 0.5, at: [3, 0, 0] }, { op: "object.join", target: ["c", "d"] })
  for (const [id, volume, shared] of [["a", 1.5, 0.5], ["c", 1, 0.125]] as const) {
    const h = health(k, id)
    assert.deepEqual([h.ok, h.volume, h.crossings.sharedVolume], [false, volume, shared], id)
    run(k, { op: "mesh.repair", target: id, fuse: true })
    assert.deepEqual([health(k, id).ok, health(k, id).volume], [true, volume], id)
  }
  // Un hueco de verdad (una caja con otra vaciada) no es una pieza dentro de otra
  run(k, { op: "mesh.box", name: "e", size: 1, at: [6, 0, 0] }, { op: "mesh.box", name: "f", size: 0.5, at: [6, 0, 0] }, { op: "mesh.boolean", target: "e", tool: "f", mode: "difference" })
  assert.deepEqual([health(k, "e").ok, health(k, "e").volume], [true, 0.875])
})

test("en una malla grande, lo que no se ha mirado se dice", () => {
  const k = fresh()
  // Dos esferas de 16 000 caras cruzadas: preguntar por el objeto no busca los cruces, y no puede parecer que no los hay
  run(k, { op: "mesh.sphere", name: "a", radius: 0.5, segments: 160, rings: 100 }, { op: "mesh.sphere", name: "b", radius: 0.5, segments: 160, rings: 100, at: [0.4, 0, 0] }, { op: "object.join", target: ["a", "b"] })
  const quick = JSON.stringify(k.ask({ what: "object", id: "a" }))
  assert.match(quick, /unchecked/)
  assert.doesNotMatch(quick, /"crossings"/)
  const h = health(k, "a")
  assert.equal(h.unchecked, undefined)
  assert.equal(h.crossings.sites, 1)
})

test("cuenta cada sitio una vez, girado y estirado como esté", () => {
  // Un poste que atraviesa una placa: entra y sale
  const post = joined([prim.box([2, 2, 0.1], [7, 7, 1]), [0, 0, 0]], [prim.cylinder({ radius: 0.2, height: 1, segments: 24 }), [0.1, 0.05, 0]])
  for (const [what, M] of [["tal cual", m4.identity()], ["girado", m4.rotationEuler([31, 47, 13])], ["diminuto", m4.scaling([1e-4, 1e-4, 1e-4])], ["enorme y lejos", m4.compose([5e4, 2e4, -1e4], [10, 20, 30], [1e3, 1e3, 1e3])], ["reflejado", m4.scaling([-1, 1, 1])]] as const) {
    const t = tangleOf(post.transformed(M))
    assert.equal(t.spots.length, 2, what)
    near(t.length / Math.cbrt(Math.abs(m4.det3(M))), 2 * 24 * 0.4 * Math.sin(Math.PI / 24), 1e-6, what)
  }
})

test("una superficie que se mete en sí misma se ve, y un tubo que se cruza se funde", () => {
  const k = fresh()
  assert.ok(k.do({ script: `mesh.tube("nudo", { path: [[-0.5, 0, 0], [0.4, 0, 0.02], [0.5, 0.4, 0.02], [0.1, 0.5, 0.02], [0.05, -0.5, 0.05]], radius: 0.08 })` }).ok)
  const h = health(k, "nudo")
  assert.deepEqual([h.ok, h.crossings.between, h.crossings.sites], [false, "itself", 1])
  assert.match(h.problems[0], /se atraviesa a sí misma en 1 sitio/)
  near(h.crossings.at[0][0], 0.075, 0.01)
  run(k, { op: "mesh.repair", target: "nudo", fuse: true })
  const after = health(k, "nudo")
  assert.deepEqual([after.ok, after.openEdges], [true, 0])
  assert.ok(after.volume < h.volume && after.volume > 0.9 * h.volume)
  // Y al revés: hundida hasta salir por detrás, eso no se funde, y se dice
  run(k, { op: "mesh.sphere", name: "e", radius: 0.5 }, { op: "mesh.transform", target: "e", points: { near: [0.5, 0, 0] }, move: [-1.15, 0, 0], soft: 0.3 })
  assert.equal(health(k, "e").crossings.between, "itself")
  const r = k.do({ ops: [{ op: "mesh.repair", target: "e", fuse: true }] })
  assert.match(r.error.message + r.error.hint, /no se puede deshacer.*mesh\.remesh/)
})

test("arreglarlo todo de una vez: vértices dobles, pelos, un hueco, caras del revés y piezas cruzadas", () => {
  const k = fresh()
  run(k, { op: "mesh.build", name: "r", points: [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0], [0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1], [0, 0, 1.0000001], [0.5, 0, 0]], faces: [[0, 3, 2, 1], [0, 1, 5, 4], [5, 6, 2, 1], [2, 3, 7, 6], [3, 0, 8, 7], [4, 5, 6], [0, 9, 1]] })
  assert.equal(health(k, "r").ok, false)
  const out = run(k, { op: "mesh.repair", target: "r", all: true }).results[0]
  assert.deepEqual([health(k, "r").ok, health(k, "r").volume, out.openEdges], [true, 1, 0])
  assert.equal(out.dropped, 1)
  assert.equal(run(k, { op: "mesh.repair", target: "r", all: true }).results[0].healthy, true)
  // Una cara sin área entre otras dos: su punto de en medio pasa a la vecina
  const slit = new (cube.constructor as any)([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 0.5, 0, 0, 0.5, -1, 0], [0, 4, 7, 10, 13], [0, 1, 2, 3, 0, 4, 1, 0, 5, 4, 4, 5, 1], [0, 0, 0, 0], [0, 0, 0, 0], [""]), s = dropSlivers(slit)
  assert.equal(s.dropped, 1)
  assert.equal(s.mesh.edges().tally.crowded, 0)
  assert.equal(s.mesh.edges().tally.open, 5)
})

test("en una malla grande no tarda, y `ask object` no la mira sin avisar", () => {
  const big = joined([prim.uvSphere(0.5, 256, 128), [0, 0, 0]], [prim.uvSphere(0.5, 256, 128), [0.4, 0.1, 0.1]]), t = performance.now(), r = tangleOf(big)
  assert.ok(performance.now() - t < 3000)
  assert.equal(r.spots.length, 1)
  near(r.length, 2.845, 0.01)
})
