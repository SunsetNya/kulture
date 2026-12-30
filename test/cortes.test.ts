// Booleanas: muchas herramientas de golpe, láminas abiertas y partir una pieza en dos.
import { test } from "node:test"
import assert from "./asegura.ts"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import * as prim from "../src/mesh/primitives.ts"
import * as edit from "../src/mesh/edit.ts"
import { type PolyMesh, m4 } from "../src/mesh/mesh.ts"
import { type BoolPart, booleanMeshes } from "../src/mesh/boolean.ts"
import { mergeFaces } from "../src/mesh/cleanup.ts"
import { evaluatedMesh } from "../src/core/doc.ts"
import { Kulture } from "../src/engine.ts"

const near = (a: number, b: number, tol = 1e-9) => assert.ok(Math.abs(a - b) <= tol, `${a} ≈ ${b}`)
const fresh = (): any => new Kulture(mkdtempSync(join(tmpdir(), "cortes-")))
const run = (k: any, ...ops: any[]) => { const r = k.do({ ops }); assert.ok(r.ok !== false, JSON.stringify(r.error)); return r }
const mesh = (k: any, id: string): PolyMesh => k.doc.state.objects.get(id).mesh
/** Lo que mide de más un polígono de n lados: el área de un disco hecho con n. */
const disc = (r: number, n = 64) => 0.5 * n * r * r * Math.sin((2 * Math.PI) / n)
/** Ninguna cara pasa dos veces por un punto, cada lado va una vez en cada sentido y no hay bordes. */
function solid(m: PolyMesh, what: string) {
  const once = new Set<number>()
  for (let f = 0; f < m.nf; f++) {
    const v = m.face(f)
    assert.equal(new Set(v).size, v.length, `${what}: la cara ${f} pasa dos veces por un punto`)
    v.forEach((a, i) => { const key = a * m.nv + v[(i + 1) % v.length]; assert.ok(!once.has(key), `${what}: lado repetido`); once.add(key) })
  }
  assert.deepEqual(m.edges().tally, { open: 0, crowded: 0 }, what)
}
const drills = (n: number, r: number, segments = 64): BoolPart[] => Array.from({ length: n * n }, (_, i) => ({ name: `t${i}`, mesh: prim.cylinder({ radius: r, height: 0.3, segments }), matrix: m4.translation([((i % n) + 0.5) / n - 0.5, (Math.floor(i / n) + 0.5) / n - 0.5, 0]), region: (name: string) => `t${i}.${name}` }))

test("cuatrocientos taladros de una vez: exactos, con pocas caras y sin que el tiempo se dispare", () => {
  const t = performance.now(), r = booleanMeshes("difference", [{ name: "placa", mesh: prim.box([1, 1, 0.1]) }, ...drills(20, 0.015, 32)]), ms = performance.now() - t
  solid(r.mesh, "placa")
  near(r.mesh.volume(), 0.1 - 400 * 0.1 * disc(0.015, 32), 1e-9)
  // Antes, con cuatrocientos, eran minutos: cada triángulo repasaba el polígono entero al que se unía
  assert.ok(ms < 6000, `${Math.round(ms)} ms`)
  const c = r.mesh.regionCounts()
  assert.equal(c["t7.side"], 32)
  // Cada agujero obliga a cortar la tapa; con uno de más por agujero ya sobraría
  assert.ok(c.top <= 200, `${c.top} caras arriba`)
  assert.equal(Object.keys(c).filter((n) => n.endsWith(".side")).length, 400)
})

test("los cortes que quedan en una cara con agujeros son los cortos", () => {
  // Dos agujeros juntos en una placa larga: los une un corte de unos milímetros, no uno de punta a punta
  const holes = [-0.03, 0.03].map((x, i): BoolPart => ({ name: `h${i}`, mesh: prim.cylinder({ radius: 0.025, height: 1, segments: 24 }), matrix: m4.translation([x, 0, 0]) }))
  const { mesh: m } = booleanMeshes("difference", [{ name: "placa", mesh: prim.box([2, 0.2, 0.05]) }, ...holes]), top = new Set<number>()
  solid(m, "placa")
  for (let f = 0; f < m.nf; f++) if (m.regionOf(f) === "top") top.add(f)
  const cuts = [...m.edges()].filter(([, f]) => f.length === 2 && f.every((x) => top.has(x))).map(([key]) => { const [a, b] = m.edgeFromKey(key), p = m.vert(a), q = m.vert(b); return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) })
  // Los otros dos van a las esquinas de la placa, que por fuera no tiene más puntos
  assert.ok(cuts.length === 3 && Math.min(...cuts) < 0.012, JSON.stringify(cuts))
})

test("fundir caras: con agujeros, con islas y con puntos de sobra en medio, siempre polígonos simples", () => {
  const grid = prim.plane([1, 1], [12, 12])
  // Un marco con dos ventanas; en medio de los cortes quedaban vértices de la rejilla
  const keep = Uint8Array.from({ length: grid.nf }, (_, f) => { const [x, y] = grid.faceCenter(f); return +(Math.abs(y) < 0.2 && Math.abs(Math.abs(x) - 0.2) < 0.1) }), frame = edit.deleteFaces(grid, keep)
  const r = mergeFaces(frame, new Int32Array(frame.nf))
  near(r.mesh.area(), frame.area(), 1e-12)
  assert.ok(r.mesh.nf <= 3, `${r.mesh.nf} caras`)
  for (let f = 0; f < r.mesh.nf; f++) { const v = r.mesh.face(f); assert.equal(new Set(v).size, v.length) }
  assert.equal(mergeFaces(grid, new Int32Array(grid.nf)).mesh.nf, 1)
  // Los grupos no se mezclan, y los negativos se quedan como están
  const half = mergeFaces(grid, Int32Array.from({ length: grid.nf }, (_, f) => (grid.faceCenter(f)[0] < 0 ? 0 : grid.faceCenter(f)[1] < 0 ? 1 : -1)))
  assert.equal(half.mesh.nf, 2 + 36)
})

test("una lámina se recorta con un sólido, por fuera o por dentro, y sigue siendo una lámina", () => {
  const k = fresh()
  run(k, { op: "mesh.plane", name: "tela", size: [1, 1], segments: 4 }, { op: "mesh.cylinder", name: "disco", radius: 0.3, height: 1, segments: 48, at: [0.1, 0, 0] }, { op: "object.duplicate", target: "tela", name: "parche" })
  const out = run(k, { op: "mesh.boolean", target: "tela", tool: "disco", mode: "difference", keepTool: true }).results[0]
  near(mesh(k, "tela").area(), 1 - disc(0.3, 48), 1e-9)
  assert.deepEqual(out.area, { before: 1, after: 0.7181 })
  assert.equal(out.volume, undefined, "una lámina no tiene volumen que contar")
  assert.deepEqual(Object.keys(mesh(k, "tela").regionCounts()), Object.keys(prim.plane([1, 1]).regionCounts()), "del taladro no queda ninguna pared")
  run(k, { op: "mesh.boolean", target: "parche", tool: "disco", mode: "intersect" })
  near(mesh(k, "parche").area(), disc(0.3, 48), 1e-9)
  // Con curva: el agujero en la pared de un cuenco sin grosor
  run(k, { op: "mesh.sphere", name: "cuenco", radius: 0.5 }, { op: "mesh.delete", target: "cuenco", faces: { where: "c.z > 0.1" } }, { op: "mesh.cylinder", name: "broca", radius: 0.1, height: 1, rotate: [90, 0, 0], at: [0, -0.5, -0.1] })
  const before = mesh(k, "cuenco").edges().tally.open
  run(k, { op: "object.duplicate", target: "cuenco", name: "macizo" }, { op: "object.duplicate", target: "broca", name: "broca2" }, { op: "mesh.boolean", target: "cuenco", tool: "broca", mode: "difference" })
  assert.ok(mesh(k, "cuenco").edges().tally.open > before, "la boca de siempre y la del agujero")
  for (let v = 0, m = mesh(k, "cuenco"); v < m.nv; v++) assert.ok(Math.hypot(...m.vert(v)) > 0.48, "todo sigue en la superficie")
  // El mismo, como un sólido sin tapa: el agujero tiene paredes y la boca sigue abierta
  run(k, { op: "mesh.boolean", target: "macizo", tool: "broca2", mode: "difference", open: "solid" })
  assert.equal(mesh(k, "macizo").edges().tally.open, before)
  assert.ok(mesh(k, "macizo").regionCounts()["broca2.side"] > 0)
  assert.throws(() => { const r = k.do({ ops: [{ op: "mesh.box", name: "c", size: 1 }, { op: "mesh.box", name: "d", size: 1, at: [0.5, 0, 0] }, { op: "mesh.boolean", target: "c", tool: "d", mode: "union", open: "solid" }] }); if (r.ok === false) throw new Error(r.error.message) }, /no tiene bordes abiertos/)
})

test("unir dos piezas sin tapas las funde y deja abierta la boca de la primera", () => {
  const k = fresh()
  run(k, { op: "mesh.sphere", name: "cuerpo", radius: 0.5 }, { op: "mesh.delete", target: "cuerpo", faces: { where: "c.z < -0.3" } }, { op: "mesh.cylinder", name: "brazo", radius: 0.1, height: 0.8, rotate: [0, 90, 0], at: [0.6, 0, 0.1] }, { op: "mesh.delete", target: "brazo", faces: "bottom" })
  const mouth = mesh(k, "cuerpo").edges().tally.open, r = run(k, { op: "mesh.boolean", target: "cuerpo", tool: "brazo", mode: "union" })
  assert.equal(mesh(k, "cuerpo").edges().tally.open, mouth)
  assert.match(r.warnings.join(" "), /"brazo" estaba abierta \(24 aristas\) y se ha tapado/)
  assert.ok(r.results[0].volume.after > r.results[0].volume.before)
})

test("partir: el tapón de un taladro, y una pieza cortada por una lámina ondulada", () => {
  const k = fresh()
  run(k, { op: "mesh.box", name: "bloque", size: 1 }, { op: "mesh.cylinder", name: "broca", radius: 0.2, height: 2, segments: 32 })
  const r = run(k, { op: "mesh.boolean", target: "bloque", tool: "broca", mode: "split", name: "tapon" }).results[0]
  assert.deepEqual(r.pieces, ["bloque", "tapon"])
  near(mesh(k, "bloque").volume() + mesh(k, "tapon").volume(), 1, 1e-9)
  near(mesh(k, "tapon").volume(), disc(0.2, 32), 1e-9)
  solid(mesh(k, "bloque"), "bloque")
  solid(mesh(k, "tapon"), "tapón")
  // Con una lámina: los trozos casan, y lo hueco sigue siendo de una pieza
  run(k, { op: "mesh.box", name: "caja", size: 1, at: [3, 0, 0] }, { op: "mesh.box", name: "hueco", size: 0.3, at: [3, 0, 0.3] }, { op: "mesh.boolean", target: "caja", tool: "hueco", mode: "difference" }, { op: "mesh.plane", name: "onda", size: [2, 2], segments: 30, at: [3, 0, 0] }, { op: "mesh.deform", target: "onda", kind: "formula", to: ["x", "y", "z + 0.1 * sin(x * 9)"] })
  const s = run(k, { op: "mesh.boolean", target: "caja", tool: "onda", mode: "split" }).results[0]
  assert.equal(s.pieces.length, 2, "el hueco de dentro va con su trozo")
  near(mesh(k, "caja").volume() + mesh(k, s.pieces[1]).volume(), 1 - 0.027, 1e-6)
  const fail = k.do({ ops: [{ op: "mesh.plane", name: "corta", size: [0.5, 2] }, { op: "mesh.boolean", target: "bloque", tool: "corta", mode: "split" }] })
  assert.match(fail.error.message, /no parte "bloque": una lámina tiene que atravesarlo/)
  const flat = k.do({ ops: [{ op: "mesh.plane", name: "hoja", size: 2 }, { op: "mesh.boolean", target: "bloque", tool: "hoja", mode: "difference" }] })
  assert.match(flat.error.hint, /split/)
})

test("una herramienta con las caras hacia dentro corta igual, y se dice", () => {
  const cube = prim.box([1, 1, 1]), bar = prim.box([0.4, 0.4, 2]).flipped(), r = booleanMeshes("difference", [{ name: "a", mesh: cube }, { name: "b", mesh: bar }])
  near(r.mesh.volume(), 0.84)
  assert.deepEqual(r.turned, [1])
  // Reflejada por su sitio no está del revés
  assert.deepEqual(booleanMeshes("difference", [{ name: "a", mesh: cube }, { name: "b", mesh: prim.box([0.4, 0.4, 2]), matrix: m4.scaling([-1, 1, 1]) }]).turned, [])
})

test("el material del corte, en la orden y en vivo", () => {
  const k = fresh()
  run(k, { op: "material.create", name: "pulpa", color: "#ff8800" }, { op: "mesh.box", name: "a", size: 1 }, { op: "mesh.box", name: "b", size: 0.5, at: [0.5, 0, 0.5] }, { op: "object.duplicate", target: "a", name: "a2", move: [3, 0, 0] }, { op: "object.duplicate", target: "b", name: "b2", move: [3, 0, 0] },
    { op: "mesh.boolean", target: "a", tool: "b", mode: "difference", material: "pulpa" }, { op: "modifier.add", target: "a2", type: "boolean", tool: "b2", material: "pulpa" })
  for (const id of ["a", "a2"]) {
    const o = k.doc.state.objects.get(id), m = evaluatedMesh(o)
    for (let f = 0; f < m.nf; f++) assert.equal(o.materials[m.FM[f]] === "pulpa", /^b2?\./.test(m.regionOf(f)))
    assert.ok(o.materials.includes("pulpa") && [...m.FM].some((s: number) => o.materials[s] === "pulpa"))
  }
})
