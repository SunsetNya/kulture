// Edición fina: elegir puntos, aristas y caras por lo que son, y moverlos, deslizarlos, sacarlos, separarlos, girarlos y unirlos.
import { test } from "node:test"
import assert from "./asegura.ts"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import * as prim from "../src/mesh/primitives.ts"
import { type PolyMesh, foldedFace } from "../src/mesh/mesh.ts"
import { selectEdges, selectFaces } from "../src/mesh/select.ts"
import { selectPoints } from "../src/mesh/points.ts"
import { dissolve, extrudeEdges, flushWalls, rip, turnEdges } from "../src/mesh/fine.ts"
import { extrudeFaces } from "../src/mesh/edit.ts"
import { evaluatedMesh } from "../src/core/doc.ts"
import { Kulture } from "../src/engine.ts"

const near = (a: number, b: number, tol = 1e-9, what = "") => assert.ok(Math.abs(a - b) <= tol, `${what} ${a} ≈ ${b}`)
const fresh = (): any => new Kulture(mkdtempSync(join(tmpdir(), "fina-")))
const run = (k: any, ...ops: any[]) => { const r = k.do({ ops }); assert.ok(r.ok, JSON.stringify(r.error)); return r }
const fails = (k: any, op: any, re: RegExp) => { const r = k.do({ ops: [op] }); assert.equal(r.ok, false, JSON.stringify(r)); assert.match(`${r.error.message} ${r.error.hint ?? ""}`, re) }
const mesh = (k: any, id: string): PolyMesh => k.doc.state.objects.get(id).mesh
const count = (m: Uint8Array) => m.reduce((a, b) => a + b, 0)
const at = (m: PolyMesh, p: number[], tol = 1e-9): boolean => Array.from({ length: m.nv }, (_, v) => m.vert(v)).some((q) => Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]) <= tol)
function closed(m: PolyMesh, what: string, open = 0) {
  assert.deepEqual(m.edges().tally, { open, crowded: 0 }, what)
  const once = new Set<number>()
  for (let f = 0; f < m.nf; f++) { assert.ok(!foldedFace(m, f), `${what}: cara ${f} cruzada`); m.face(f).forEach((a, i, v) => { const k = a * m.nv + v[(i + 1) % v.length]; assert.ok(!once.has(k), `${what}: lado repetido`); once.add(k) }) }
}

test("los puntos se eligen por lo que son", () => {
  const c = prim.box([1, 1, 1], [4, 4, 4]), n = (sel: any) => selectPoints(c, sel).size
  assert.equal(n("sharp"), 8)
  assert.equal(n("top"), 25)
  assert.equal(n("+z"), 25)
  assert.equal(n({ farthest: "+z" }), 25)
  assert.equal(n({ farthest: [1, 1, 1] }), 1)
  assert.equal(n({ farthest: "+z", within: 0.26 }), 25 + 16)
  assert.equal(n({ near: [0.5, 0.5, 0.5] }), 1)
  assert.equal(n({ near: [0.5, 0.5, 0.5], count: 4 }), 4)
  assert.equal(n({ near: [0.5, 0.5, 0.5], radius: 0.26 }), 4)
  assert.equal(n({ where: "u == 1 && w > 0.6" }), 10)
  assert.equal(n({ where: "edges == 3" }), 8)
  assert.equal(n({ grow: { near: [0, 0, 0.5] } }), 5)
  assert.equal(n({ grow: { near: [0, 0, 0.5] }, distance: 0.5 }), 13)
  assert.equal(n({ edges: { near: [0.4, 0.5, 0.5] } }), 2)
  assert.equal(n({ and: ["top", { not: "sharp" }] }), 21)
  assert.equal(n(["left", "right"]), 50)
  assert.throws(() => n([0.5, 0.1, 0.2]), /near/)
  assert.throws(() => n({ farthest: "arriba" }), /Dirección desconocida/)
})

test("aristas y caras por vecindad: la línea, las de enfrente, el camino, la superficie seguida", () => {
  const c = prim.box([1, 1, 1], [4, 4, 4]), e = (sel: any) => selectEdges(c, sel), f = (sel: any) => count(selectFaces(c, sel))
  // Alrededor del cubo, a media altura
  const loop = e({ loop: { near: [0.5, 0.1, 0] } })
  assert.equal(loop.size, 16)
  for (const k of loop) for (const v of c.edgeFromKey(k)) near(c.vert(v)[2], 0)
  assert.equal(e({ ring: { near: [0.5, 0, 0.1] } }).size, 16, "las de pie que cruza un corte alrededor")
  assert.equal(f({ ring: { near: [0.5, 0, 0.1] } }), 16)
  assert.equal(e({ along: "z", within: 5 }).size, 16 * 4)
  assert.equal(e({ path: [[-0.5, -0.5, 0.5], [0.5, -0.5, 0.5]] }).size, 4)
  assert.equal(e({ path: [[-0.5, -0.5, 0.5], [0.5, -0.5, 0.5], [0.5, 0.5, 0.5], [-0.5, 0.5, 0.5]], closed: true }).size, 16)
  assert.equal(e({ chain: { near: [0, -0.5, 0.5] } }).size, 4, "un canto vivo, de esquina a esquina")
  assert.equal(e([{ between: ["top", "front"] }, { between: ["top", "back"] }]).size, 8)
  assert.equal(e({ box: { min: [-1, -1, 0.4], max: [1, 1, 1] } }).size, 40)
  assert.equal(e({ near: [0, 0, 0.5], count: 4 }).size, 4)
  assert.equal(f({ near: [0.1, 0.2, 0.9] }), 1, "la más cercana, sin radio")
  assert.equal(f({ patch: { near: [0.1, 0.1, 0.5] } }), 16, "hasta los cantos")
  assert.equal(f({ patch: { near: [0.1, 0.1, 0.5] }, angle: 90 }), 96)
  assert.equal(f({ touching: { near: [0, 0.1, 0.5] } }), 2)
  // En una tapa de un solo polígono enorme, la más cercana es la tapa, aunque su centro quede lejos
  const cyl = prim.cylinder({ radius: 1, height: 0.1, segments: 64 })
  assert.equal(cyl.regionOf(selectFaces(cyl, { near: [0.9, 0, 0.06] }).indexOf(1)), "top")
})

test("mover un punto, a un sitio exacto, y con caída suave que respeta lo que no está unido", () => {
  const k = fresh()
  run(k, { op: "mesh.plane", name: "p", size: 1, segments: 20 })
  const r = run(k, { op: "mesh.transform", target: "p", points: { near: [0, 0, 0] }, to: [0.01, 0.02, 0.2], soft: 0.2 }).results[0]
  assert.deepEqual(r.at, [0.01, 0.02, 0.2])
  assert.ok(at(mesh(k, "p"), [0.01, 0.02, 0.2]))
  const m = mesh(k, "p"), plain = prim.plane([1, 1], [20, 20])
  // La altura, según la colina: 3t² − 2t³
  for (let v = 0; v < m.nv; v++) { const [x, y] = plain.vert(v), t = Math.max(0, 1 - Math.hypot(x, y) / 0.2); near(m.vert(v)[2], 0.2 * t * t * (3 - 2 * t), 1e-9) }
  // Dos láminas a dos centímetros: mover una no arrastra a la otra, salvo que se pida
  run(k, { op: "mesh.plane", name: "a", size: 1, segments: 10, at: [3, 0, 0] }, { op: "mesh.plane", name: "b", size: 1, segments: 10, at: [3, 0, 0.02] }, { op: "object.join", target: ["a", "b"], pivot: [3, 0, 0] })
  const low = (): number => { const q = mesh(k, "a"); let n = 0; for (let v = 0; v < q.nv; v++) if (q.vert(v)[2] > 0 && q.vert(v)[2] < 0.0199) n++; return n }
  run(k, { op: "mesh.transform", target: "a", points: { near: [0, 0, 0.02] }, move: [0, 0, 0.3], soft: 0.3 })
  assert.equal(low(), 0)
  k.history({ action: "undo" })
  run(k, { op: "mesh.transform", target: "a", points: { near: [0, 0, 0.02] }, move: [0, 0, 0.01], soft: 0.3, through: true })
  assert.ok(low() > 0)
  fails(k, { op: "mesh.transform", target: "p", points: { near: [0, 0, 0] }, faces: "all", move: [0, 0, 1] }, /Una selección cada vez/)
  fails(k, { op: "mesh.transform", target: "p", points: { near: [0, 0, 0] }, move: [0, 0, 1], falloff: "sharp" }, /`soft`/)
  fails(k, { op: "mesh.transform", target: "p", points: { where: "z > 9" }, move: [0, 0, 1] }, /ningún punto/)
})

test("lo mismo al otro lado, empujar hacia fuera y moverse sin cambiar la forma", () => {
  const k = fresh()
  run(k, { op: "mesh.sphere", name: "s", radius: 0.5, kind: "quad", segments: 12 })
  run(k, { op: "mesh.transform", target: "s", points: { near: [0.3, -0.35, 0.2] }, move: [0.05, -0.1, 0.02], soft: 0.2, mirror: "x" })
  const m = mesh(k, "s"), pts = Array.from({ length: m.nv }, (_, v) => m.vert(v))
  for (const p of pts) assert.ok(at(m, [-p[0], p[1], p[2]], 1e-9), `sin pareja: ${p}`)
  assert.ok(m.volume() > prim.quadSphere(0.5, 12).volume())
  // Un cubo hinchado 10 cm por todas partes es un cubo más grande, no uno redondeado
  run(k, { op: "mesh.box", name: "c", size: 1 }, { op: "mesh.transform", target: "c", faces: "all", push: 0.1 })
  near(mesh(k, "c").volume(), 1.2 ** 3, 1e-8)
  // Deslizando sin salirse, todos los puntos siguen en la esfera de antes
  run(k, { op: "mesh.sphere", name: "t", radius: 0.5, segments: 48, rings: 24 }, { op: "mesh.transform", target: "t", points: { near: [0, -0.5, 0] }, move: [0.05, 0, 0.05], soft: 0.3, glide: true })
  for (let v = 0, q = mesh(k, "t"); v < q.nv; v++) { const r = Math.hypot(...q.vert(v)); assert.ok(r > 0.4945 && r < 0.5 + 1e-6, `${r}`) }
  fails(k, { op: "mesh.transform", target: "c", points: { near: [0.6, 0.6, 0.6] }, to: [0, 0, 0], move: [1, 0, 0] }, /no los dos/)
})

test("deslizar un anillo lo acerca al canto sin cambiar la forma", () => {
  const k = fresh()
  run(k, { op: "mesh.box", name: "c", size: 1, segments: 2 })
  const r = run(k, { op: "mesh.slide", target: "c", edges: { loop: { near: [0.5, 0.2, 0] } }, toward: "+z", distance: 0.4 }).results[0], m = mesh(k, "c")
  assert.equal(r.moved, 8)
  near(m.volume(), 1)
  assert.equal(selectPoints(m, { where: "abs(z - 0.4) < 1e-9" }).size, 8)
  run(k, { op: "mesh.slide", target: "c", points: { near: [0.5, 0.5, 0.4] }, toward: { at: [0.5, 0.5, 9] }, by: 0.5 })
  assert.ok(at(mesh(k, "c"), [0.5, 0.5, 0.45]))
  assert.match(run(k, { op: "mesh.slide", target: "c", points: { near: [0.5, 0.5, 0.45] }, toward: "+z", distance: 3 }).warnings.join(), /llegado al punto siguiente/)
  fails(k, { op: "mesh.slide", target: "c", points: "sharp", toward: "+z" }, /Di cuánto/)
  fails(k, { op: "mesh.slide", target: "c", points: { near: [0.5, 0.5, 0.5] }, toward: "+z", by: 0.5 }, /arista que vaya hacia ahí/)
})

test("extruir en tramos que giran y se afinan, y sin paredes de sobra", () => {
  const k = fresh()
  // Un codo de tubo: recto da el volumen del prisma, y girado sale por donde se pide
  run(k, { op: "mesh.box", name: "c", size: 1 }, { op: "mesh.extrude", target: "c", faces: "top", distance: 2, steps: 4 })
  near(mesh(k, "c").volume(), 3)
  assert.equal(mesh(k, "c").regionCounts()["extrude.side"], 16)
  run(k, { op: "mesh.cylinder", name: "h", radius: 0.1, height: 0.2, segments: 12 }, { op: "mesh.extrude", target: "h", faces: "top", distance: 0.6, rotate: [0, 90, 0], scale: 0, tag: "cuerno" })
  const h = mesh(k, "h"), tip = [...selectPoints(h, { farthest: "+x" })].map((v) => h.vert(v))
  closed(h, "cuerno")
  assert.equal(tip.length, 1, "acaba en punta")
  // Un cuarto de vuelta de 60 cm acaba a 2/π de su largo en cada eje
  assert.ok(Math.abs(tip[0][0] - 0.6 * 0.6366) < 0.002 && Math.abs(tip[0][2] - 0.1 - 0.6 * 0.6366) < 0.002, JSON.stringify(tip[0]))
  // Una caja más alta o más baja sigue teniendo seis caras
  for (const d of [0.5, -0.5]) { run(k, { op: "mesh.box", name: "b", size: 1 }, { op: "mesh.extrude", target: "b", faces: "top", distance: d, clean: true }); const id = d > 0 ? "b" : "b.2"; assert.equal(mesh(k, id).nf, 6); near(mesh(k, id).volume(), 1 + d); closed(mesh(k, id), id) }
  // Donde la pared no es de ese plano, se queda
  const step = prim.box([1, 1, 1], [2, 1, 1]), up = selectFaces(step, { where: "n.z > 0.9 && c.x > 0" }), out = flushWalls(extrudeFaces(step, up, { distance: 0.5, tag: "x" }), "x.side")
  closed(out, "escalón")
  near(out.volume(), 1.25)
  assert.equal(out.regionCounts()["x.side"], 1, "solo la contrahuella es nueva")
  fails(k, { op: "mesh.extrude", target: "c", faces: "top", distance: 1, rotate: [0, 30, 0], mode: "individual" }, /juntas/)
})

test("extruir aristas sigue la superficie, y extruir puntos saca picos", () => {
  const p = prim.plane([1, 1], [4, 4]), rim = selectEdges(p, "boundary"), out = extrudeEdges(p, rim, { distance: 0.1, tag: "borde" })
  // Diez centímetros más por cada lado, con las esquinas a escuadra
  near(out.mesh.area(), 1.2 * 1.2)
  assert.equal(out.faces, 16)
  closed(out.mesh, "marco", 16)
  for (let f = 0; f < out.mesh.nf; f++) near(out.mesh.faceNormal(f)[2], 1, 1e-12, "todas del derecho:")
  const k = fresh()
  run(k, { op: "mesh.plane", name: "s", size: 1, segments: 2 }, { op: "mesh.extrude", target: "s", edges: { loop: { near: [0, 0.2, 0] } }, distance: 0.3, tag: "aleta" })
  near(mesh(k, "s").bbox().max[2], 0.3)
  assert.equal(mesh(k, "s").regionCounts()["aleta.side"], 2)
  run(k, { op: "mesh.sphere", name: "m", kind: "ico", radius: 0.2, subdivisions: 1 }, { op: "mesh.extrude", target: "m", points: "all", distance: 0.1, width: 0.03, tag: "pico" })
  const m = mesh(k, "m")
  closed(m, "maza")
  const far = Array.from({ length: m.nv }, (_, v) => Math.hypot(...m.vert(v))).filter((d) => d > 0.27)
  assert.equal(far.length, 42, "un pico por punto")
  // Vecinos y con una base que no cabe: se estrecha, se dice y no se tocan
  const wide = run(k, { op: "mesh.sphere", name: "w", kind: "ico", radius: 0.2, subdivisions: 2 }, { op: "mesh.extrude", target: "w", points: { where: "i % 3 == 0" }, distance: 0.1, width: 0.04 })
  assert.match(wide.warnings.join(), /la base se queda en 0\.0/)
  closed(mesh(k, "w"), "vecinos")
  fails(k, { op: "mesh.extrude", target: "m", points: "all", distance: 0.1 }, /`width`/)
  fails(k, { op: "mesh.extrude", target: "s", edges: "boundary", distance: 0.1, clean: true }, /no va al extruir aristas/)
})

test("separar, girar, unir y quitar", () => {
  const c = prim.box([1, 1, 1]), lid = rip(c, selectEdges(c, { boundaryOf: "top" }))
  assert.equal(lid.added, 4)
  assert.deepEqual(lid.mesh.edges().tally, { open: 8, crowded: 0 })
  near(lid.mesh.area(), 6)
  const g = prim.plane([1, 1], [4, 4]), slit = rip(g, selectEdges(g, { path: [[0, -0.5, 0], [0, 0, 0]] }))
  assert.equal(slit.added, 2, "la punta del corte sigue siendo un punto")
  // Dos triángulos y su diagonal: girada dos veces vuelve a donde estaba
  const k = fresh()
  run(k, { op: "mesh.build", name: "q", points: [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]], faces: [[0, 1, 2], [0, 2, 3]] })
  const q = mesh(k, "q"), inner = [...q.edges()].find(([, f]) => f.length === 2)![0], t = turnEdges(q, [inner]), now = [...t.mesh.edges()].find(([, f]) => f.length === 2)![0]
  assert.equal(t.turned, 1)
  assert.notDeepEqual(q.edgeFromKey(inner), t.mesh.edgeFromKey(now))
  near(t.mesh.area(), 1)
  closed(t.mesh, "girada", 4)
  // Cerrar en punta un cilindro, y quitar un anillo
  run(k, { op: "mesh.cylinder", name: "y", radius: 0.5, height: 1, segments: 24 }, { op: "mesh.merge", target: "y", points: { farthest: "+z" } })
  closed(mesh(k, "y"), "cono")
  near(mesh(k, "y").volume(), (0.5 * 24 * 0.25 * Math.sin(Math.PI / 12)) / 3)
  const b = prim.box([1, 1, 1], [1, 1, 3]), less = dissolve(b, { edges: selectEdges(b, { loop: { near: [0.5, 0, 1 / 6] } }) })
  assert.equal(less.mesh.nf, b.nf - 4)
  assert.equal(less.mesh.nv, b.nv - 4)
  closed(less.mesh, "sin un anillo")
  const w = dissolve(prim.plane([1, 1], [2, 2]), { points: new Set(selectPoints(prim.plane([1, 1], [2, 2]), { near: [0, 0, 0] })) })
  assert.equal(w.mesh.nf, 1)
  near(w.mesh.area(), 1)
  // Las aristas de una franja, cada una en su medio: la franja desaparece y lo demás sigue cerrado
  run(k, { op: "mesh.box", name: "f", size: 1, segments: [1, 1, 3] }, { op: "mesh.merge", target: "f", edges: { where: "d.z > 0.9 && abs(m.z) < 0.1" } })
  closed(mesh(k, "f"), "sin la franja")
  assert.equal(mesh(k, "f").nf, prim.box([1, 1, 1], [1, 1, 3]).nf - 4)
  near(mesh(k, "f").volume(), 1, 1e-12, "se cierra hacia su medio, y la forma es la misma:")
})

test("preguntar por puntos dice dónde está cada uno, y se enseñan", () => {
  const k = fresh()
  run(k, { op: "mesh.box", name: "c", size: 1, at: [2, 0, 0] })
  const r = k.ask({ what: "select", object: "c", points: { near: [0.5, 0.5, 0.5] } })
  assert.equal(r.points, 1)
  assert.deepEqual(Object.values(r.each), [[0.5, 0.5, 0.5]])
  assert.deepEqual(r.worldCenter, [2.5, 0.5, 0.5])
  assert.match(k.ask({ what: "select", object: "c", points: { where: "z > 3" } }).note, /Ningún punto casa/)
  assert.ok(k.look({ highlight: { object: "c", points: "sharp" } }).png.length > 1000)
  assert.ok(k.help({ topic: "points" }).forms.length > 5)
})

test("extruir en vivo: caras, aristas y puntos, igual que la orden, y se cambia después", () => {
  const k = fresh(), live = { op: "modifier.add", target: "a", type: "extrude" }, P = (id: string) => { const m = evaluatedMesh(k.doc.state.objects.get(id)); return [m.nf, m.volume().toFixed(9), m.bbox()] }
  for (const [what, ask] of [["puntos", { points: "sharp", distance: 0.2, width: 0.1 }], ["cuerno", { faces: "top", distance: 0.8, rotate: [0, 70, 0], scale: 0.2, steps: 6 }], ["aristas", { edges: { boundaryOf: "top" }, distance: 0.1, direction: [0, 0, 1] }], ["a ras", { faces: "top", distance: 0.3, clean: true }]] as const) {
    run(k, { op: "mesh.box", name: "a", size: 1 }, { op: "mesh.box", name: "b", size: 1 }, { op: "mesh.extrude", target: "b", ...ask }, { ...live, ...ask })
    assert.deepEqual(P("a"), P("b"), what)
    run(k, { op: "object.delete", target: ["a", "b"] })
  }
  run(k, { op: "mesh.box", name: "a", size: 1 }, { ...live, points: "sharp", distance: 0.2, width: 0.1 }, { op: "modifier.update", target: "a", type: "extrude", distance: 0.4 })
  assert.ok(evaluatedMesh(k.doc.state.objects.get("a")).bbox().max[0] > 0.69)
  // De puntos a caras: manda lo que se acaba de decir
  assert.deepEqual(run(k, { op: "modifier.update", target: "a", type: "extrude", faces: "top" }).results[0].modifiers, [{ type: "extrude", faces: "top", distance: 0.4, tag: "extrude" }])
  assert.match(k.do({ ops: [{ ...live, distance: 1 }] }).error.message, /Di qué se extruye/)
  assert.match(k.do({ ops: [{ ...live, faces: "top", points: "sharp", distance: 1 }] }).error.message, /Una selección cada vez/)
})
