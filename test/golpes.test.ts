// Mallas maltratadas: lo que un repaso a mala idea consiguió romper, y que no vuelva a pasar.
import { test } from "node:test"
import assert from "./asegura.ts"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import * as prim from "../src/mesh/primitives.ts"
import * as edit from "../src/mesh/edit.ts"
import { bevelEdges } from "../src/mesh/bevel.ts"
import { booleanMeshes } from "../src/mesh/boolean.ts"
import { dropTwins } from "../src/mesh/cleanup.ts"
import { evaluatedMesh } from "../src/core/doc.ts"
import { peel, stitch } from "../src/mesh/double.ts"
import { fillLoops, gapsOf } from "../src/mesh/fill.ts"
import { graft } from "../src/mesh/graft.ts"
import { insetFaces } from "../src/mesh/inset.ts"
import { MeshBuilder, type PolyMesh, cornerNormals, foldedFace, m4, mergeMeshes } from "../src/mesh/mesh.ts"
import { selectEdges, selectFaces } from "../src/mesh/select.ts"
import { selectPoints } from "../src/mesh/points.ts"
import { tangleOf } from "../src/mesh/tangle.ts"
import { Kulture } from "../src/engine.ts"

const near = (a: number, b: number, tol = 1e-9, what = "") => assert.ok(Math.abs(a - b) <= tol, `${what} ${a} ≈ ${b}`)
const fresh = (): any => new Kulture(mkdtempSync(join(tmpdir(), "golpes-")))
const run = (k: any, ...ops: any[]) => { const r = k.do({ ops }); assert.ok(r.ok, JSON.stringify(r.error)); return r }
const fails = (k: any, op: any, re: RegExp) => { const r = k.do({ ops: [op] }); assert.equal(r.ok, false, JSON.stringify(r)); assert.match(`${r.error.message} ${r.error.hint ?? ""}`, re) }
const health = (k: any, id: string) => k.ask({ what: "health", object: id }).health[id]
const mesh = (k: any, id: string): PolyMesh => evaluatedMesh(k.doc.state.objects.get(id))
/** Cerrada, sin nada doblado, sin área, cruzado ni pegado encima. */
function sound(m: PolyMesh, what: string) {
  assert.deepEqual(m.edges().tally, { open: 0, crowded: 0 }, what)
  for (let f = 0; f < m.nf; f++) assert.ok(!foldedFace(m, f) && m.faceArea(f) > 1e-14, `${what}: cara ${f} doblada o sin área`)
  const t = tangleOf(m)
  assert.deepEqual([t.pairs, t.doubled?.faces.size ?? 0], [0, 0], `${what}: cruces y caras pegadas`)
}
const tilt = m4.rotationEuler([31, 47, 13])

test("reparar todo no toca lo sano: una lámina, una hoja ondulada, un cuenco, dos cajas divididas que ni se rozan", () => {
  const k = fresh()
  run(k, { op: "mesh.plane", name: "plano", size: 1, segments: 4 }, { op: "mesh.plane", name: "hoja", size: 1, segments: 12 }, { op: "mesh.deform", target: "hoja", kind: "formula", to: ["x", "y", "0.05 * sin(x * 9)"] })
  for (const id of ["plano", "hoja"]) assert.equal(run(k, { op: "mesh.repair", target: id, all: true }).results[0].healthy, true)
  // Un cuenco sin grosor tiene una boca, no un hueco: se deja, y se dice cómo cerrarla
  run(k, { op: "mesh.sphere", name: "cuenco", radius: 0.5 }, { op: "mesh.delete", target: "cuenco", faces: { where: "c.z > 0.1" } }, { op: "mesh.delete", target: "cuenco", faces: { near: [0, 0, -0.5] } })
  const r = run(k, { op: "mesh.repair", target: "cuenco", all: true })
  assert.equal(r.results[0].filled, 1)
  assert.match(r.warnings.join(), /una boca de "cuenco" sigue abierta.*mesh\.fill/)
  assert.equal(mesh(k, "cuenco").edges().tally.open, 32)
  // Las cajas de sus piezas se tocan, pero ellas no: cada una sigue con todas sus caras
  run(k, { op: "mesh.box", name: "a", size: 1, segments: 4 }, { op: "mesh.sphere", name: "b", radius: 0.3, at: [0.79, 0.79, 0.79] }, { op: "object.join", target: ["a", "b"] })
  assert.equal(run(k, { op: "mesh.repair", target: "a", all: true }).results[0].healthy, true)
})

test("cajas a ras: se funden en una, sin la pared de en medio, y las divisiones de cada una se quedan", () => {
  const k = fresh()
  run(k, { op: "mesh.box", name: "a", size: 1 }, { op: "mesh.box", name: "b", size: 1, at: [1, 0, 0] }, { op: "object.join", target: ["a", "b"] }, { op: "mesh.repair", target: "a", all: true })
  assert.deepEqual([health(k, "a").ok, health(k, "a").volume, mesh(k, "a").nf], [true, 2, 10])
  sound(mesh(k, "a"), "dos cajas")
  const split = prim.box([1, 1, 1], [3, 3, 3]), two = edit.weld(mergeMeshes([{ mesh: split }, { mesh: split, matrix: m4.translation([1, 0, 0]) }]), 1e-6).mesh
  sound(two, "soldadas")
  assert.equal(two.nf, 2 * (54 - 9))
  near(two.volume(), 2)
  // Una lámina de dos caras no es una pared: se queda una
  const sheet = new MeshBuilder()
  for (const l of [[0, 1, 2, 3], [3, 2, 1, 0], [0, 1, 2, 3]]) { if (!sheet.nv) for (const p of [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]] as const) sheet.vertex([...p]); sheet.face(l) }
  assert.deepEqual([dropTwins(sheet.build()).mesh.nf, dropTwins(sheet.build()).dropped], [1, 2])
  // Unirlas con una booleana no las deja sueltas, y no se dice que sí
  const r = run(k, { op: "mesh.box", name: "c", size: 1, at: [5, 0, 0] }, { op: "mesh.box", name: "d", size: 1, at: [6, 0, 0] }, { op: "mesh.boolean", target: "c", tool: "d", mode: "union" })
  assert.equal((r.warnings ?? []).join(), "")
})

test("hundir a ras de otra cara: sin paredes dobles con `clean`, y sin él se dice", () => {
  for (const [seg, d, area, volume] of [[1, -0.3, 5.7, 0.85], [4, -0.3, 5.7, 0.85], [5, -0.61, 5.39, 0.695], [4, -1, 4, 0.5]] as const) for (const M of [m4.identity(), tilt]) {
    const box = edit.slicePlane(prim.box([1, 1, 1], [seg, seg, seg]), [0, 0, 0], [1, 0, 0]), top = Uint8Array.from({ length: box.nf }, (_, f) => +(box.faceNormal(f)[2] > 0.9 && box.faceCenter(f)[0] > 0)), sunk = edit.extrudeFaces(box, top, { distance: d }).transformed(M), r = peel(sunk)
    assert.ok(tangleOf(sunk).doubled!.area > 0.5, "lo doble se ve")
    sound(r.mesh, `${seg} ${d}`)
    near(r.mesh.area(), area, 1e-9, "área")
    near(r.mesh.volume(), volume, 1e-9, "volumen")
  }
  const k = fresh(), step = [{ op: "mesh.box", name: "a", size: 1 }, { op: "mesh.slice", target: "a", axis: "x", at: 0 }], half = { and: ["top", { where: "c.x > 0" }] }
  const told = run(k, ...step, { op: "mesh.extrude", target: "a", faces: half, distance: -0.3 })
  assert.match(told.warnings.join(), /pegadas encima de otras caras.*clean: true/)
  assert.deepEqual([health(k, "a").ok, health(k, "a").doubled.faces], [false, 6])
  run(k, { op: "mesh.repair", target: "a" })
  assert.deepEqual([health(k, "a").ok, health(k, "a").area, mesh(k, "a").nf], [true, 5.7, 11])
  run(k, { op: "object.delete", target: "a" }, ...step, { op: "mesh.extrude", target: "a", faces: half, distance: -0.3, clean: true })
  assert.deepEqual([health(k, "a").ok, mesh(k, "a").nf], [true, 11])
})

test("bordes que casan sin estar cosidos, también con un punto en mitad de un lado del otro", () => {
  // Dos mitades de una caja, una partida en tres y otra en dos: no comparten ni un punto de en medio
  const half = (n: number, side: 1 | -1): PolyMesh => edit.slicePlane(prim.box([1, 1, 1], [1, n, 1]), [0, 0, 0], [1, 0, 0], { clear: side > 0 ? "below" : "above" }), m = mergeMeshes([{ mesh: half(3, 1) }, { mesh: half(2, -1) }]), r = stitch(m, 1e-6)
  assert.ok(m.edges().tally.open > 10)
  sound(r.mesh, "cosida")
  near(r.mesh.volume(), 1)
  // Una sopa de caras sueltas vuelve a ser la esfera, y no en segundos
  const s = prim.uvSphere(0.5, 128, 64), b = new MeshBuilder()
  for (let f = 0; f < s.nf; f++) b.face(s.face(f).map((v) => b.vertex(s.vert(v))))
  const soup = b.build(), t = performance.now(), sewn = stitch(soup, 1e-6).mesh
  assert.ok(performance.now() - t < 1500)
  assert.deepEqual([sewn.nv, sewn.nf, sewn.edges().tally], [s.nv, s.nf, { open: 0, crowded: 0 }])
})

test("tapar sin decir cómo: ni una cara doblada en agujeros de todas las formas, y uno enorme no tarda", () => {
  let s = 12345
  const rnd = () => (s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff
  for (const [what, m] of [["esfera", prim.uvSphere(0.5, 32, 16)], ["de cuadros", prim.quadSphere(0.5, 16)], ["toro", prim.torus(0.4, 0.15, 48, 24)]] as const) for (let i = 0; i < 25; i++) {
    const at = m.faceCenter(Math.floor(rnd() * m.nf)), r = 0.08 + 0.17 * rnd(), cut = edit.deleteFaces(m, Uint8Array.from({ length: m.nf }, (_, f) => { const c = m.faceCenter(f); return +(Math.hypot(c[0] - at[0], c[1] - at[1], c[2] - at[2]) <= r) })), out = fillLoops(cut, gapsOf(cut).map((g) => g.loops[0]), {}).mesh
    sound(out, `${what} ${i}`)
  }
  const big = prim.uvSphere(0.5, 192, 96), cut = edit.deleteFaces(big, Uint8Array.from({ length: big.nf }, (_, f) => +(big.faceCenter(f)[1] < -0.25))), t = performance.now(), r = fillLoops(cut, gapsOf(cut).map((g) => g.loops[0]), { style: "smooth" })
  assert.ok(performance.now() - t < 4000, "doscientos cincuenta y seis lados: antes, trece segundos")
  let off = 0
  for (const p of Array.from({ length: r.mesh.nv }, (_, v) => r.mesh.vert(v))) off = Math.max(off, Math.abs(Math.hypot(...p) - 0.5))
  assert.ok(off < 0.02, `se aparta ${off}`)
})

test("el borde de fuera de una lámina no es un hueco", () => {
  const k = fresh()
  run(k, { op: "mesh.plane", name: "a", size: 1, segments: 6 }, { op: "mesh.delete", target: "a", faces: { near: [0.1, 0.1, 0] } })
  assert.deepEqual(gapsOf(mesh(k, "a")).map((g) => g.kind).sort(), ["hole", "rim"])
  assert.equal(run(k, { op: "mesh.fill", target: "a" }).results[0].filled, 1)
  near(mesh(k, "a").area(), 1)
  fails(k, { op: "mesh.fill", target: "a" }, /es una lámina y ese es su borde de fuera.*mesh\.solidify/)
  // Las dos bocas de un tubo sí se tapan si se pide
  run(k, { op: "mesh.cylinder", name: "t", radius: 0.2, height: 1, segments: 12 }, { op: "mesh.delete", target: "t", faces: ["top", "bottom"] })
  assert.deepEqual(gapsOf(mesh(k, "t")).map((g) => g.kind), ["mouth", "mouth"])
  assert.equal(run(k, { op: "mesh.fill", target: "t" }).results[0].filled, 2)
})

test("biselar letras: los rincones cerrados no se cruzan, y un cubo con cualquier perfil no deja caras sin área", () => {
  const k = fresh()
  for (const [i, text] of ["8", "Ág", "KULTURE", "4&R"].entries()) for (const width of [0.002, 0.008]) {
    const id = `t${i}${width * 1000}`
    run(k, { op: "mesh.text", name: id, text, size: 0.3, depth: 0.05 }, { op: "mesh.bevel", target: id, width, segments: 3 })
    sound(mesh(k, id), `${text} ${width}`)
  }
  const cube = prim.box([1, 1, 1])
  for (const profile of ["round", "flat", "cove", "ogee", "steps", "notch", "bead"]) for (const corner of ["round", "cut"] as const) if (!(profile === "bead" && corner === "cut")) sound(bevelEdges(cube, selectEdges(cube, "sharp"), { width: 0.1, segments: 4, profile, corner }).mesh, `${profile} ${corner}`)
})

test("la junta de una esfera con una caja girada: el canto entero, también en las esquinas", () => {
  const box = { name: "b", mesh: prim.box([0.4, 0.4, 1.2]), matrix: m4.compose([0.1, 0.1, 0.2], [15, 25, 10], [1, 1, 1]) }
  for (const segments of [64, 128]) {
    const m = booleanMeshes("difference", [{ name: "a", mesh: prim.uvSphere(0.5, segments, segments / 2) }, box]).mesh, r = bevelEdges(m, selectEdges(m, { sharp: 20 }), { width: 0.03, segments: 4 })
    assert.deepEqual([r.edges > 100, r.clamped, r.minWidth], [true, false, 0.03], `${segments}: antes, tres centésimas de milímetro`)
    sound(r.mesh, `${segments}`)
  }
})

test("un rótulo en relieve sobre una botella, con su canto en vivo", () => {
  const k = fresh()
  run(k, { op: "mesh.lathe", name: "a", profile: [[0, 0], [0.04, 0], [0.04, 0.16], [0.015, 0.2], [0.015, 0.25], [0, 0.25]], segments: 64 }, { op: "modifier.add", target: "a", type: "imprint", outline: { text: "ACEITE", size: 0.02 }, at: [0, -0.04, 0.08], depth: 0.002, tag: "logo" }, { op: "modifier.add", target: "a", type: "bevel", width: 0.0003, segments: 2, edges: { boundaryOf: "logo" } })
  assert.equal(health(k, "a").ok, true)
  run(k, { op: "modifier.update", target: "a", type: "imprint", outline: { text: "VINAGRE", size: 0.02 } })
  assert.equal(health(k, "a").ok, true)
  // Sobre facetas más estrechas que el canto, que al encogerse se darían la vuelta
  const ball = (text: string, depth: number): any => run(k, { op: "object.delete", target: "a" }, { op: "mesh.sphere", name: "a", radius: 0.05, kind: "quad", segments: 24 }, { op: "modifier.add", target: "a", type: "imprint", outline: { text, size: 0.02 }, at: [0, -0.05, 0], depth, tag: "logo" }, { op: "modifier.add", target: "a", type: "bevel", width: 0.0004, segments: 2, edges: { boundaryOf: "logo" } })
  for (const depth of [0.002, -0.001]) { assert.equal((ball("VINAGRE", depth).warnings ?? []).join(), ""); assert.equal(health(k, "a").ok, true, `${depth}`) }
  // Donde aún no sale bien (un texto que da la vuelta a media esfera), se dice sin que nadie pregunte
  const r = ball("Ñu&8", 0.002)
  assert.equal(health(k, "a").ok, (r.warnings ?? []).length === 0)
})

test("un grabado más hondo que la pared, o encima de otro, se dice; el que llega a un canto lo abre", () => {
  const k = fresh(), jar = { op: "mesh.lathe", name: "a", profile: [[0, 0], [0.04, 0], [0.04, 0.16], [0.038, 0.16], [0.038, 0.002], [0, 0.002]], segments: 64 }, mark = (o: any) => ({ op: "mesh.imprint", target: "a", outline: { text: "OLI", size: 0.03 }, at: [0, -0.04, 0.08], ...o })
  assert.equal((run(k, jar, mark({ depth: -0.001 })).warnings ?? []).join(), "")
  assert.match(run(k, { op: "object.delete", target: "a" }, jar, mark({ depth: -0.004 })).warnings.join(), /atraviesa la pared/)
  run(k, { op: "object.delete", target: "a" }, { ...jar, profile: [[0, 0], [0.04, 0], [0.04, 0.16], [0, 0.16]] }, mark({ depth: -0.002 }))
  assert.match(run(k, mark({ outline: { circle: 0.012 }, depth: -0.001, tag: "c" })).warnings.join(), /pisa otro dibujo/)
  // A medias por fuera de la base: la pared del grabado caía justo encima de la cara de abajo
  run(k, { op: "object.delete", target: "a" }, { ...jar, profile: [[0, 0], [0.04, 0], [0.04, 0.16], [0, 0.16]] }, mark({ at: [0, -0.04, 0.005], depth: -0.001 }))
  sound(mesh(k, "a"), "abierto por abajo")
})

test("separar algo con esqueleto: cada punto sigue con sus pesos, aunque fueran automáticos", () => {
  const k = fresh()
  run(k, { op: "mesh.cylinder", name: "a", radius: 0.1, height: 1, segments: 24, at: [0, 0, 0.5] }, { op: "mesh.slice", target: "a", axis: "z", at: [-0.3, -0.2, -0.1, 0, 0.1, 0.2, 0.3] }, { op: "rig.create", name: "r", bones: [{ name: "b1", head: [0, 0, 0], tail: [0, 0, 0.5] }, { name: "b2", head: [0, 0, 0.5], tail: [0, 0, 1], parent: "b1" }], bind: ["a"] })
  const pull = (id: string): Map<string, string> => { const o = k.doc.state.objects.get(id), w = k.doc.state.objects.get(id).skin, B = w.bind; return new Map(Array.from({ length: o.mesh.nv }, (_, v) => { const p = m4.point(B, o.mesh.vert(v)); return [p.map((x) => x.toFixed(6)).join(), Array.from({ length: 4 }, (_, i) => `${w.idx[v * 4 + i]}:${w.w[v * 4 + i].toFixed(5)}`).filter((x) => !x.endsWith(":0.00000")).sort().join()] })) }
  const before = pull("a")
  const r = run(k, { op: "mesh.separate", target: "a", faces: { where: "c.z > 0" }, name: "arriba" })
  assert.doesNotMatch((r.warnings ?? []).join(), /vuelto a vincular/)
  for (const id of ["a", "arriba"]) for (const [at, w] of pull(id)) assert.equal(w, before.get(at), `${id} en ${at}`)
})

test("un anillo pedido por uno de sus puntos es el que da la vuelta, no la línea que lo cruza", () => {
  const k = fresh()
  run(k, { op: "mesh.cylinder", name: "a", radius: 0.3, height: 1, segments: 32 }, { op: "mesh.slice", target: "a", axis: "z", at: 0 }, { op: "mesh.dissolve", target: "a", edges: { loop: { near: [0.3, 0, 0] } } })
  assert.deepEqual([mesh(k, "a").nf, mesh(k, "a").nv], [34, 64])
  near(mesh(k, "a").bbox().max[0], 0.3)
  const ball = prim.uvSphere(0.5, 32, 16), ring = selectEdges(ball, { loop: { near: [0.5, 0, 0] } })
  assert.equal(ring.size, 32)
  for (const e of ring) for (const v of ball.edgeFromKey(e)) near(ball.vert(v)[2], 0, 1e-12)
  // Y si se quiere la otra, se dice hacia dónde va
  assert.equal(selectEdges(ball, { loop: { near: [0.5, 0, 0], along: "z" } }).size, 16)
  // Quitar algo que dobla cambia la forma, y se cuenta cuánto
  assert.ok(run(k, { op: "mesh.box", name: "b", size: 1 }, { op: "mesh.dissolve", target: "b", points: { near: [0.5, 0.5, 0.5] } }).results.at(-1).bend > 80)
})

test("en una selección, lo que no se entiende se dice, y varias claves a la vez se cumplen todas", () => {
  const cube = prim.box([1, 1, 1]), wrong = (fn: () => unknown, re: RegExp) => { try { fn() } catch (e: any) { assert.match(`${e.message} ${e.details?.hint ?? ""}`, re); return } assert.ok(false, "tenía que fallar") }
  wrong(() => selectFaces(cube, { near: [0, 0, 1], cunt: 3 } as any), /"cunt" no es ninguna manera.*¿Quisiste decir "count"/)
  wrong(() => selectEdges(cube, { near: [0, 0, 1], tolerancia: 3 } as any), /"tolerancia"/)
  wrong(() => selectPoints(cube, { where: "z > 0", steps: 2 } as any), /`steps` es un ajuste de `grow`/)
  wrong(() => selectFaces(cube, { near: [0, 0, 1], count: "3" } as any), /`count` es un número/)
  wrong(() => selectFaces(cube, { box: { min: [0, 0, 0] } } as any), /`box` lleva dos puntos/)
  wrong(() => selectFaces(cube, {} as any), /no reconocida/)
  // De las verticales, la más cercana: antes salían las cuatro
  const e = selectEdges(cube, { along: "z", near: [0.5, 0.5, 0] })
  assert.deepEqual([...e].map((x) => cube.edgeFromKey(x).map((v) => cube.vert(v).slice(0, 2))), [[[0.5, 0.5], [0.5, 0.5]]])
  assert.deepEqual([...selectPoints(cube, { where: "z > 0", farthest: "+x" })].map((v) => cube.vert(v)).every((p) => p[0] > 0 && p[2] > 0), true)
  assert.equal(edit.countMask(selectFaces(cube, { facing: "+z", near: [9, 9, -9] } as any)), 1)
})

test("un marco que no cabe se dice, y dice cuánto cabría", () => {
  const k = fresh()
  run(k, { op: "mesh.box", name: "a", size: 1 })
  fails(k, { op: "mesh.inset", target: "a", faces: "top", amount: 3 }, /no cabe.*se juntan sus lados con 0\.5/)
  const shape = new MeshBuilder()
  for (const p of [[0, 0, 0], [1, 0, 0], [1, 0.4, 0], [0.4, 0.4, 0], [0.4, 1, 0], [0, 1, 0]] as const) shape.vertex([...p])
  shape.face([0, 1, 2, 3, 4, 5])
  const ell = shape.build(), all = new Uint8Array([1]), wide = insetFaces(ell, all, { amount: 0.3 }), fits = insetFaces(ell, all, { amount: 0.19 })
  near(wide.most, 0.2, 1e-9, "los brazos miden 0,4")
  assert.deepEqual([wide.tight, fits.tight], [1, 0])
  for (const r of [wide, fits]) for (let f = 0; f < r.mesh.nf; f++) assert.ok(!foldedFace(r.mesh, f) && r.mesh.faceNormal(f)[2] > 0.99)
  // Con caras de varios tamaños, las que no dan, más estrecho; y el conjunto, lo mismo
  const r = run(k, { op: "mesh.sphere", name: "s", radius: 0.5 }, { op: "mesh.inset", target: "s", amount: 0.01 })
  assert.match(r.warnings.join(), /en 64 de las 512 caras/)
  assert.equal(health(k, "s").ok, true)
  // Una zona partida por dentro: sus líneas se aprietan, y cabe lo mismo que si fuera una sola cara
  const top = prim.box([1, 1, 1], [4, 4, 4]), lid = Uint8Array.from({ length: top.nf }, (_, f) => +(top.faceNormal(f)[2] > 0.9)), deep = insetFaces(top, lid, { amount: 0.45, depth: -0.1, mode: "region" }), over = insetFaces(top, lid, { amount: 0.9, mode: "region" })
  assert.equal(deep.tight, 0)
  sound(deep.mesh, "marco ancho en una tapa partida")
  near(deep.mesh.volume(), 1 - (0.1 / 3) * (1 + 0.01 + 0.1), 1e-6, "el hueco, un tronco de pirámide:")
  near(over.most, 0.5, 1e-4)
  const disc = { op: "mesh.knife", target: "s", path: Array.from({ length: 40 }, (_, i) => [0.2 * Math.cos(i * 0.15708), -0.5, 0.2 * Math.sin(i * 0.15708)]), closed: true, facing: "front", tag: "z" }
  run(k, disc, { op: "mesh.inset", target: "s", faces: "z", amount: 0.04, depth: -0.01, mode: "region" })
  assert.equal(health(k, "s").ok, true)
  // Pegado a la curva: los puntos de dentro, hundidos justo un centímetro
  const ball = mesh(k, "s"), inside = new Set<number>()
  for (let f = 0; f < ball.nf; f++) if (ball.regionOf(f) === "z") for (const v of ball.face(f)) inside.add(v)
  for (const v of inside) near(Math.hypot(...ball.vert(v)), 0.4875, 2.6e-3)
  fails(k, { op: "mesh.inset", target: "s", faces: "z", amount: 0.19, mode: "region" }, /no cabe: con más de 0\.\d+, las líneas que parten esa zona por dentro.*mesh\.dissolve/)
})

test("la salud dice de quién es la culpa si las piezas las pone un modificador", () => {
  const k = fresh()
  run(k, { op: "mesh.box", name: "a", size: 1 }, { op: "modifier.add", target: "a", type: "array", count: 2, offset: [0.5, 0, 0] })
  assert.match(health(k, "a").problems.join(), /modificadores vivos \(array\).*modifier\.apply antes/)
  fails(k, { op: "mesh.repair", target: "a", fuse: true }, /no necesitaba.*Lo que se pisa lo ponen sus modificadores \(array\)/)
  run(k, { op: "modifier.apply", target: "a" }, { op: "mesh.repair", target: "a", fuse: true })
  assert.deepEqual([health(k, "a").ok, health(k, "a").volume], [true, 1.5])
})

test("la cuchilla: dos puntos iguales no son un corte, y una raja ancha arrastra lo de detrás en vez de cruzarse", () => {
  const k = fresh()
  run(k, { op: "mesh.box", name: "a", size: 1 })
  fails(k, { op: "mesh.knife", target: "a", path: [[0, -0.5, 0], [0, -0.5, 0]] }, /no hay nada que cortar/)
  run(k, { op: "mesh.knife", target: "a", path: [[0, -0.5, 0], [0, -0.5, 0], [0.2, -0.5, 0.3]] })
  assert.equal(health(k, "a").ok, true)
  const ball = { op: "mesh.sphere", name: "e", radius: 0.5, segments: 96, rings: 48 }, cut = (gap: number) => ({ op: "mesh.knife", target: "e", path: [[0, -0.5, 0.2], [0.02, -0.5, -0.2]], gap })
  run(k, ball, cut(0.15))
  const m = mesh(k, "e"), rim = [...m.edges()].filter(([, f]) => f.length === 1).flatMap(([e]) => m.edgeFromKey(e).map((v) => m.vert(v))).filter((p) => Math.abs(p[2]) < 0.05).map((p) => p[0])
  assert.equal(health(k, "e").ok, true)
  near(Math.max(...rim) - Math.min(...rim), 0.15, 0.005, "abierta lo que se pide:")
  for (let v = 0; v < m.nv; v++) near(Math.hypot(...m.vert(v)), 0.5, 1e-3, "sin salirse de la esfera:")
  assert.match(run(k, { op: "object.delete", target: "e" }, ball, cut(0.5)).warnings.join(), /se cruza en \d+ sitios?.*Baja `gap`/)
  // Y al separar por unas aristas, lo mismo: entero, abierto lo que se pide y sin salirse
  run(k, { op: "object.delete", target: "e" }, ball, { op: "mesh.rip", target: "e", edges: { path: [[0, -0.47, 0.17], [0, -0.47, -0.17]] }, gap: 0.12 })
  assert.equal(health(k, "e").ok, true)
  const torn = mesh(k, "e"), side = [...torn.edges()].filter(([, f]) => f.length === 1).flatMap(([e]) => torn.edgeFromKey(e).map((v) => torn.vert(v))).filter((p) => Math.abs(p[2]) < 0.05).map((p) => p[0])
  near(Math.max(...side) - Math.min(...side), 0.12, 0.005, "separada lo que se pide:")
})

test("la booleana que solo mira por donde se cruzan da lo mismo que la entera", () => {
  let s = 7
  const rnd = () => (s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff, forms = [prim.uvSphere(0.5, 32, 16), prim.torus(0.4, 0.15, 32, 16), prim.box([0.8, 0.8, 0.8]), prim.box([0.8, 0.8, 0.8], [6, 6, 6]), prim.cylinder({ radius: 0.2, height: 1.4, segments: 24 })]
  let done = 0
  for (let i = 0; i < 90; i++) {
    const mode = (["union", "difference", "intersect"] as const)[i % 3], parts = Array.from({ length: i % 5 ? 2 : 5 }, (_, j) => { const c = 0.4 + 0.8 * rnd(); return { name: `p${j}`, mesh: forms[Math.floor(rnd() * forms.length)], region: (r: string) => `${j}.${r}`, material: (q: number) => q + j, matrix: m4.compose([rnd() - 0.5, rnd() - 0.5, rnd() - 0.5], [360 * rnd(), 360 * rnd(), 360 * rnd()], j ? [c, c * (0.8 + 0.4 * rnd()), c] : [1, 1, 1]) } })
    const quick = graft(mode, parts.map((p) => ({ ...p, placed: p.mesh.transformed(p.matrix) })), 30, 1)
    if (!quick) continue
    const slow = booleanMeshes(mode, parts), tri = (m: PolyMesh): number => edit.triangulate(m).volume()
    assert.deepEqual(quick.mesh.edges().tally, { open: 0, crowded: 0 }, `${i}`)
    near(tri(quick.mesh), tri(slow.mesh), 1e-9, `${i} ${mode}`)
    assert.equal(tangleOf(quick.mesh).pairs, 0, `${i}`)
    assert.deepEqual(Object.keys(quick.mesh.regionCounts()).sort(), Object.keys(slow.mesh.regionCounts()).sort())
    assert.deepEqual([...new Set(quick.mesh.FM)].sort(), [...new Set(slow.mesh.FM)].sort())
    done++
  }
  assert.ok(done > 70, `${done} de 90`)
  // A ras no se arriesga: eso lo hace Manifold. Centradas en el mismo plano, sí
  const cube = prim.box([1, 1, 1], [8, 8, 8]), solid = (mesh: PolyMesh, x: number, y = 0) => ({ mesh, placed: mesh.transformed(m4.translation([x, y, 0])) })
  assert.equal(graft("union", [solid(cube, 0), solid(cube, 1)], 30, 1), null)
  assert.equal(graft("union", [solid(cube, 0), solid(cube, 0.5)], 30, 1), null)
  const twin = graft("difference", [solid(prim.uvSphere(0.5, 64, 32), 0), solid(prim.uvSphere(0.2, 64, 32), 0.5)], 30, 1)!, sure = booleanMeshes("difference", [{ name: "a", mesh: prim.uvSphere(0.5, 64, 32) }, { name: "b", mesh: prim.uvSphere(0.2, 64, 32), matrix: m4.translation([0.5, 0, 0]) }])
  near(twin.mesh.volume(), sure.volume, 1e-7)
})

test("hundir una zona recortada en algo curvo: las astillas de la cuchilla no doblan las paredes", () => {
  const k = fresh(), slash = (i: number): number[][] => [[-0.036, 0], [-0.02, 0.0065], [0, 0.0085], [0.02, 0.0065], [0.036, 0], [0.02, -0.0065], [0, -0.0085], [-0.02, -0.0065]].map(([s, t]) => [-0.075 + i * 0.05 + s * 0.5 + t * 0.85, s * 0.85 - t * 0.5, 0.2])
  run(k, { op: "mesh.sphere", name: "pan", radius: 0.5, segments: 128, rings: 64 }, { op: "object.transform", target: "pan", scale: [0.3, 0.13, 0.12] }, { op: "object.apply", target: "pan" }, { op: "material.create", name: "miga", color: "#ecd6a8" })
  for (const i of [0, 1, 2, 3]) { const r = run(k, { op: "mesh.knife", target: "pan", path: slash(i), closed: true, facing: "top", tag: `corte${i}` }, { op: "mesh.extrude", target: "pan", faces: `corte${i}`, distance: -0.006, scale: 0.72, material: "miga" }); assert.equal((r.warnings ?? []).join(), "", `corte ${i}`) }
  assert.equal(health(k, "pan").ok, true)
  // Facetado no hay curva que seguir: ahí lo que las salva es ir juntas
  run(k, { op: "mesh.sphere", name: "piedra", radius: 0.5, segments: 128, rings: 64, smooth: 0 }, { op: "object.transform", target: "piedra", scale: [0.3, 0.13, 0.12] }, { op: "object.apply", target: "piedra" })
  for (const i of [0, 1, 2, 3]) run(k, { op: "mesh.knife", target: "piedra", path: slash(i), closed: true, facing: "top", tag: `corte${i}` }, { op: "mesh.extrude", target: "piedra", faces: `corte${i}`, distance: -0.006, scale: 0.72 })
  assert.equal(health(k, "piedra").ok, true)
  // El material, solo a las paredes nuevas
  const o = k.doc.state.objects.get("pan"), m = mesh(k, "pan")
  for (let f = 0; f < m.nf; f++) assert.equal(o.materials[m.FM[f]] === "miga", m.regionOf(f) === "extrude.side")
})

test("extruir en punta acaba en un punto, y cada trozo suelto sale por su cuenta", () => {
  const k = fresh(), cube = (o: any, segments = 1): number => { run(k, { op: "mesh.box", name: "a", size: 1, segments }, { op: "mesh.extrude", target: "a", ...o }); sound(mesh(k, "a"), JSON.stringify(o)); const v = mesh(k, "a").volume(); run(k, { op: "object.delete", target: "a" }); return v }
  near(cube({ faces: "top", distance: 1, scale: 0 }), 4 / 3)
  near(cube({ faces: "top", distance: 1, scale: 0 }, 4), 4 / 3)
  near(cube({ faces: "top", distance: 0.3, scale: 0, mode: "individual" }, 2), 1.1)
  near(cube({ faces: { or: ["top", "bottom"] }, distance: 0.3, scale: 0 }), 1.2)
  near(cube({ faces: { or: ["left", "right"] }, distance: 0.5, scale: 0, steps: 3 }), 4 / 3)
})

test("una dirección vale por su lado, y un punto dicho en el mundo se explica", () => {
  const k = fresh()
  run(k, { op: "mesh.box", name: "a", size: 0.1, at: [2, 0, 0] })
  fails(k, { op: "mesh.slice", target: "a", normal: "right", point: [2.01, 0, 0] }, /`point` va en coordenadas del objeto.*\[0\.01,0,0\]/)
  assert.equal(run(k, { op: "mesh.slice", target: "a", normal: "right", point: [0.01, 0, 0] }).results[0].faces, 10)
})

test("lo redondo ya cortado se sigue viendo redondo: al hundir el corte no salen pestañas, y retocar en otro sitio no lo borra", () => {
  const k = fresh(), axes = [0.0225, 0.004225, 0.0036], slash = [[-0.036, 0], [-0.02, 0.0065], [0, 0.0085], [0.02, 0.0065], [0.036, 0], [0.02, -0.0065], [0, -0.0085], [-0.02, -0.0065]].map(([s, t]) => [0.02 + s * 0.5 + t * 0.85, s * 0.85 - t * 0.5, 0.2])
  // Lo que se aparta de la curva de verdad lo que mira cada esquina de fuera, en grados
  const off = (): number => { const o = k.doc.state.objects.get("pan"), m = evaluatedMesh(o), N = cornerNormals(m, o.smooth); let least = 1; for (let f = 0; f < m.nf; f++) if (!/^(extrude|c$)/.test(m.regionOf(f))) for (let q = m.FO[f]; q < m.FO[f + 1]; q++) { const n = m.vert(m.FV[q]).map((x, i) => x / axes[i]); least = Math.min(least, (n[0] * N[q * 3] + n[1] * N[q * 3 + 1] + n[2] * N[q * 3 + 2]) / Math.hypot(...n)) } return (Math.acos(least) * 180) / Math.PI }
  for (const pull of [{ op: "mesh.extrude", distance: -0.006, scale: 0.72 }, { op: "mesh.extrude", distance: -0.006, scale: 0.72, steps: 3, rotate: [0, 0, 5] }, { op: "mesh.extrude", distance: 0.01, scale: 0 }, { op: "mesh.inset", amount: 0.002, depth: -0.004, mode: "region" }, { op: "modifier.add", type: "extrude", distance: -0.006 }]) {
    run(k, { op: "mesh.sphere", name: "pan", radius: 0.5, segments: 128, rings: 64 }, { op: "object.transform", target: "pan", scale: [0.3, 0.13, 0.12] }, { op: "object.apply", target: "pan" }, { op: "mesh.knife", target: "pan", path: slash, closed: true, facing: "top", tag: "c" }, { target: "pan", faces: "c", tag: "extrude", ...pull })
    assert.ok(off() < 1, `${JSON.stringify(pull)}: ${off()}°`)
    assert.equal(health(k, "pan").ok, true)
    run(k, { op: "object.delete", target: "pan" })
  }
  const noted = (): number => { const m = mesh(k, "a"); let n = 0; if (m.soft) for (let q = 0; q < m.FV.length; q++) if (m.vert(m.FV[q])[2] < 0.1 && (m.soft[q * 3] || m.soft[q * 3 + 1] || m.soft[q * 3 + 2])) n++; return n }, one = { near: [0.35, 0, 0.35] }
  for (const op of [{ op: "mesh.dissolve", edges: one }, { op: "mesh.dissolve", points: one }, { op: "mesh.bevel", edges: one, width: 0.002 }, { op: "mesh.merge", points: { where: "z > 0.45" } }, { op: "mesh.weld", distance: 1e-4 }, { op: "mesh.triangulate" }, { op: "mesh.extrude", faces: one, distance: 0.05, scale: 0 }]) {
    run(k, { op: "mesh.sphere", name: "a", radius: 0.5, segments: 48, rings: 24, smooth: 40 }, { op: "mesh.slice", target: "a", normal: [0.2, 0.1, 1], point: [0, 0, -0.05] })
    const before = noted()
    run(k, { target: "a", ...op })
    assert.ok(before > 500 && noted() >= before, `${op.op}: ${before} → ${noted()}`)
    run(k, { op: "object.delete", target: "a" })
  }
})
