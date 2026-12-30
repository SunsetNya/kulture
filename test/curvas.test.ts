// Curvas con nombre: lo que miden, lo que se hace por ellas (raíles, filas, tablas dobladas) y que todo las siga cuando cambian. Y rehacer una
// figura con otras medidas.
import { test } from "node:test"
import assert from "./asegura.ts"
import { evaluatedMesh, textureMesh, worldBox, worldCurve, worldMatrix } from "../src/core/doc.ts"
import { stateAtTime } from "../src/core/time.ts"
import { type Vec3, m4, v3 } from "../src/math/vec.ts"
import type { PolyMesh } from "../src/mesh/mesh.ts"
import { fresh, ok } from "./ayuda.ts"

type Op = Record<string, unknown>
const run = (k: any, ...ops: Op[]): any => ok(k.do({ ops }))
const fails = (k: any, op: Op, re: RegExp): void => {
  const r = k.do({ ops: [op] })
  assert.equal(r.ok, false, JSON.stringify(op))
  assert.match(`${r.error.message} ${r.error.hint ?? ""}`, re)
}
const get = (k: any, id: string): any => k.doc.state.objects.get(id)
const seen = (k: any, id: string): PolyMesh => evaluatedMesh(get(k, id))
const near = (a: number, b: number, e: number, why = ""): void => assert.ok(Math.abs(a - b) <= e, `${why} ${a} ≠ ${b} (±${e})`)
const at = (a: readonly number[], b: readonly number[], e: number, why = ""): void => b.forEach((v, i) => near(a[i], v, e, `${why} [${a}] ≠ [${b}]:`))
const shut = (m: PolyMesh): boolean => [...m.edges().values()].every((f) => f.length === 2)
/** Lo más que se separa un vértice de una malla del recorrido de una curva, en el mundo. */
function away(k: any, id: string, curve: string): number {
  const s = k.doc.state, m = seen(k, id).transformed(worldMatrix(s, get(k, id))), w = worldCurve(s, get(k, curve)), track = Array.from({ length: 801 }, (_, i) => w.at((w.length * i) / 800).p)
  let most = 0
  for (let v = 0; v < m.nv; v++) most = Math.max(most, Math.min(...track.map((p) => v3.dist(p, m.vert(v)))))
  return most
}
/** Los centros de las copias de una fila hecha con una caja. */
const copies = (k: any, id: string): Vec3[] => {
  const m = seen(k, id), M = worldMatrix(k.doc.state, get(k, id)), n = m.nv / 8
  return Array.from({ length: n }, (_, i) => m4.point(M, [0, 1, 2].map((c) => Array.from({ length: 8 }, (_, j) => m.P[(i * 8 + j) * 3 + c]).reduce((a, b) => a + b) / 8) as Vec3))
}

test("lo que mide una curva: recta, con esquinas en arco, suave y cerrada", () => {
  const k: any = fresh()
  const [recta, codo, aro] = run(k, { op: "curve.create", name: "recta", points: [[0, 0, 0], [3, 4, 0]] }, { op: "curve.create", name: "codo", points: [[0, 0, 0], [2, 0, 0], [2, 3, 0]], bend: 0.5 },
    { op: "curve.create", name: "aro", points: Array.from({ length: 12 }, (_, i) => [Math.cos((i * Math.PI) / 6), Math.sin((i * Math.PI) / 6), 0]), closed: true, curve: 8 }).results
  assert.deepEqual([recta.length, recta.start, recta.end, codo.closed, aro.closed, "end" in aro], [5, [0, 0, 0], [3, 4, 0], false, true, false])
  near(codo.length, 5 - 2 * 0.5 + (Math.PI * 0.5) / 2, 1e-3, "cada esquina cambia dos trozos rectos por un cuarto de vuelta")
  near(aro.length, 2 * Math.PI, 7e-3)
  // A tantos metros del principio, y los giros que hay que dar a un objeto para que mire hacia ahí
  const q = k.ask({ what: "curve", object: "recta", at: 2.5 })
  at((q.steps ?? q.stops ?? [q])[0].point, [1.5, 2, 0], 1e-6)
  at((q.steps ?? q.stops ?? [q])[0].dir, [0.6, 0.8, 0], 1e-3)
  assert.match(JSON.stringify(k.ask({ what: "curve", object: "aro", count: 4 })), /"s":/)
  fails(k, { op: "curve.create", name: "x", points: [[0, 0, 0], [0, 0, 0]] }, /son el mismo/)
  fails(k, { op: "curve.create", name: "x", points: [[0, 0, 0], [1, 0, 0]], closed: true }, /al menos 3 puntos/)
  fails(k, { op: "curve.create", name: "x", points: [[0, 0, 0], [1, 0, 0], [1, 1, 0]], bend: 1, curve: 3 }, /no los dos/)
  fails(k, { op: "curve.create", name: "x" }, /`points`, o `from`/)
})

test("curve.update cambia un punto, lo quita, le da la vuelta y no pierde lo demás", () => {
  const k: any = fresh(), c = (): any => get(k, "via").curve
  run(k, { op: "curve.create", name: "via", points: [[0, 0, 0], [1, 0, 0], [2, 1, 0], [3, 1, 0]], curve: 4, tilt: [0, 10, 20, 30] })
  run(k, { op: "curve.update", target: "via", points: { "1": [1, 0, 5], "-1": [4, 1, 0] }, move: { "0": [0, 0, 1] } })
  assert.deepEqual([c().points, c().curve, c().tilt], [[[0, 0, 1], [1, 0, 5], [2, 1, 0], [4, 1, 0]], 4, [0, 10, 20, 30]])
  run(k, { op: "curve.update", target: "via", points: { "2": null } })
  assert.deepEqual([c().points.length, c().tilt], [3, [0, 10, 30]], "quitar un punto se lleva su peralte")
  run(k, { op: "curve.update", target: "via", points: { "1": [1, 0, 0.5] } })
  const w = worldCurve(k.doc.state, get(k, "via")), first = w.at(0), last = w.at(w.length)
  run(k, { op: "curve.update", target: "via", reverse: true })
  const v = worldCurve(k.doc.state, get(k, "via"))
  at(v.at(0).p, last.p, 1e-9)
  at(v.at(v.length).p, first.p, 1e-9)
  at(v.at(0).dir, v3.neg(last.dir), 1e-6)
  at(v.at(0).up, last.up, 1e-6, "el peralte sigue inclinando hacia el mismo lado del mundo")
  fails(k, { op: "curve.update", target: "via", move: { "9": [0, 0, 1] } }, /no tiene el punto 9/)
  fails(k, { op: "curve.update", target: "via" }, /Di qué cambia/)
})

test("una curva sacada del borde de una malla mira hacia donde miraba ella", () => {
  const k: any = fresh()
  run(k, { op: "mesh.cylinder", name: "copa", radius: 0.5, height: 1, segments: 32, at: [1, 0, 0.5] })
  const r = run(k, { op: "curve.create", name: "ribete", from: "copa", edges: { boundaryOf: "top" }, offset: 0.1 }).results[0], w = worldCurve(k.doc.state, get(k, "ribete"))
  assert.equal(r.closed, true)
  // Entre la tapa y el costado, «hacia fuera» son los dos a la vez
  const far = Math.hypot(w.at(0).p[0] - 1, w.at(0).p[1]), high = w.at(0).p[2]
  near(far, 0.5 + 0.1 * Math.SQRT1_2, 2e-3)
  near(high, 1 + 0.1 * Math.SQRT1_2, 2e-3)
  // El contorno de dos caras separadas son dos curvas
  const two = run(k, { op: "mesh.box", name: "caja", size: 1, at: [5, 0, 0] }, { op: "curve.create", name: "borde", from: "caja", faces: ["top", "bottom"] })
  assert.deepEqual([...k.doc.state.objects.values()].filter((o: any) => o.curve).length, 3, JSON.stringify(two.results[1]))
  fails(k, { op: "curve.create", name: "x", points: [[0, 0, 0], [1, 0, 0]], offset: 1 }, /va con `from`/)
})

test("un tubo y una moldura van por la curva, con su volumen justo y sus esquinas", () => {
  const k: any = fresh()
  run(k, { op: "curve.create", name: "codo", points: [[0, 0, 0], [2, 0, 0], [2, 3, 0]], bend: 0.5, at: [1, 1, 1], rotate: [0, 0, 30] }, { op: "mesh.tube", name: "tubo", path: { curve: "codo" }, radius: 0.1, segments: 24 }, { op: "mesh.sweep", name: "liston", profile: { rect: [0.1, 0.2] }, path: { curve: "codo" } })
  const long = k.ask({ what: "curve", object: "codo" }).length
  for (const [id, area] of [["tubo", 12 * Math.sin(Math.PI / 12) * 0.01], ["liston", 0.02]] as const) {
    assert.ok(shut(seen(k, id)), id)
    near(seen(k, id).volume(), area * long, area * long * 5e-3, id)
  }
  near(away(k, "tubo", "codo"), 0.1, 1e-3, "sobre la curva, esté donde esté")
  // Lo que es cosa de la curva se cambia en ella
  fails(k, { op: "mesh.tube", name: "x", path: { curve: "codo" }, radius: 0.1, closed: true }, /es cosa de la curva "codo"/)
  fails(k, { op: "mesh.tube", name: "x", path: { curve: "tubo" }, radius: 0.1 }, /no una curva|es de tipo mesh|no es una curva/)
})

test("lo hecho por una curva la sigue: si cambia, si se mueve, en grupo, copiado, con otro nombre y al abrir el archivo", async () => {
  const k: any = fresh(), on = (id: string, curve: string, d = 0.05): void => near(away(k, id, curve), d, 1e-3, `${id} por ${curve}`)
  run(k, { op: "object.empty", name: "pista" }, { op: "curve.create", name: "via", points: [[0, 0, 0], [2, 0, 0], [3, 1, 0.5]], curve: 8, parent: "pista" }, { op: "mesh.tube", name: "tubo", path: { curve: "via" }, radius: 0.05, parent: "pista", material: "default" }, { op: "modifier.add", target: "tubo", type: "smooth", iterations: 1, factor: 0 })
  on("tubo", "via")
  run(k, { op: "curve.update", target: "via", move: { "1": [0, 0, 1] } })
  on("tubo", "via")
  assert.equal(get(k, "tubo").modifiers.length, 1, "con sus modificadores")
  run(k, { op: "object.transform", target: "via", rotate: [0, 0, 40], move: [1, 0, 0] })
  on("tubo", "via")
  // Mover el grupo entero no rehace nada: es la misma malla
  const mesh = get(k, "tubo").mesh
  run(k, { op: "object.transform", target: "pista", move: [5, 2, 1], rotate: [0, 0, 90] })
  assert.equal(get(k, "tubo").mesh, mesh)
  run(k, { op: "curve.update", target: "via", move: { "2": [1, 0, 0] } })
  on("tubo", "via")
  // La copia va por la suya, y la primera ni se entera
  run(k, { op: "object.duplicate", target: "pista", move: [0, 9, 0] }, { op: "curve.update", target: "via.copia", move: { "0": [-1, 0, 0] } })
  on("tubo.copia", "via.copia")
  on("tubo", "via")
  run(k, { op: "object.set", target: "via", name: "carril" }, { op: "curve.update", target: "carril", move: { "0": [0, 0, 0.4] } })
  on("tubo", "carril")
  assert.deepEqual(k.ask({ what: "object", id: "tubo" }).made, { op: "mesh.tube", path: { curve: "carril" }, radius: 0.05 })
  // Guardado y abierto es lo mismo, y tocar otra cosa no lo rehace
  await k.io({ action: "save", file: "pista" })
  await k.io({ action: "open", file: "pista", force: true })
  const kept = get(k, "tubo").mesh
  assert.equal(run(k, { op: "mesh.box", name: "otra" }).warnings, undefined)
  assert.equal(get(k, "tubo").mesh, kept)
  run(k, { op: "curve.update", target: "carril", move: { "2": [0, 0, 1] } })
  on("tubo", "carril")
  // Apartado de ella, sigue igual de apartado
  run(k, { op: "object.transform", target: "tubo", move: [0, 0, 0.5] })
  const far = away(k, "tubo", "carril")
  assert.ok(far > 0.2)
  run(k, { op: "object.transform", target: "carril", move: [0, 0, 2] })
  near(away(k, "tubo", "carril"), far, 1e-6)
  // Deshacer deshace las dos cosas
  k.history({ action: "undo" })
  near(away(k, "tubo", "carril"), far, 1e-6)
})

test("lo editado a mano deja de seguirla, y lo dice; sin curva, se queda como está", () => {
  const k: any = fresh()
  run(k, { op: "curve.create", name: "via", points: [[0, 0, 0], [2, 0, 0], [3, 1, 0]], curve: 4 }, { op: "mesh.tube", name: "tubo", path: { curve: "via" }, radius: 0.05 }, { op: "mesh.extrude", target: "tubo", faces: "start", distance: 0.1 })
  const mesh = get(k, "tubo").mesh
  let r = run(k, { op: "curve.update", target: "via", move: { "1": [0, 0, 1] } })
  assert.match(r.warnings.join(), /"tubo" se hizo por la curva "via" y después se ha editado a mano: no la sigue/)
  assert.equal(get(k, "tubo").mesh, mesh)
  assert.equal(k.ask({ what: "object", id: "tubo" }).made.edited, "se ha editado a mano después")
  assert.equal(run(k, { op: "mesh.box", name: "a" }).warnings, undefined, "se dice una vez")
  run(k, { op: "mesh.tube", name: "otro", path: { curve: "via" }, radius: 0.05 })
  r = run(k, { op: "object.delete", target: "via" })
  assert.match(r.warnings.join(), /"via" ya no existe: "otro", que iba por ella, se queda como está/)
  assert.equal(get(k, "otro").source.guide, undefined)
})

test("mesh.remake cambia las medidas de una figura sin moverla de su sitio", () => {
  const k: any = fresh(), box = (id: string): number[][] => { const b = worldBox(k.doc.state, get(k, id)); return [b.min, b.max].map((p) => p.map((v) => Math.round(v * 1e6) / 1e6 + 0)) }
  run(k, { op: "material.create", name: "roble", color: "#8a5a2b" }, { op: "mesh.cylinder", name: "pata", radius: 0.03, height: 0.7, anchor: "bottom", at: [1, 0, 0], material: "roble" }, { op: "modifier.add", target: "pata", type: "bevel", width: 0.005 }, { op: "mesh.box", name: "tablero", size: [1, 0.6, 0.04], on: { object: "pata" } })
  const r = run(k, { op: "mesh.remake", target: "pata", height: 0.9, radius: 0.02 }).results[0]
  assert.deepEqual(r.made, { op: "mesh.cylinder", radius: 0.02, height: 0.9 })
  assert.deepEqual(box("pata"), [[0.98, -0.02, 0], [1.02, 0.02, 0.9]], "se puso por abajo: crece hacia arriba")
  assert.deepEqual([get(k, "pata").materials, get(k, "pata").modifiers.length], [["roble"], 1])
  run(k, { op: "mesh.remake", target: "tablero", size: [1.2, 0.6, 0.08] })
  assert.deepEqual(box("tablero"), [[0.4, -0.3, 0.7], [1.6, 0.3, 0.78]], "apoyado en la pata: su cara de abajo no se mueve")
  run(k, { op: "mesh.remake", target: "tablero", size: [1, 0.6, 0.08], keep: "left" })
  assert.deepEqual(box("tablero").map((p) => p[0]), [0.4, 1.4])
  // Girada, reflejada o estirada, el punto que no se mueve sigue sin moverse
  run(k, { op: "mesh.box", name: "viga", size: [2, 0.2, 0.2], at: [0, 5, 0], anchor: "left", rotate: [0, 0, 90] })
  const end = m4.point(worldMatrix(k.doc.state, get(k, "viga")), [-1, 0, 0])
  run(k, { op: "mesh.remake", target: "viga", size: [3, 0.2, 0.2] })
  at(m4.point(worldMatrix(k.doc.state, get(k, "viga")), [-1.5, 0, 0]), get(k, "viga").source.hold === "left" ? end : m4.point(worldMatrix(k.doc.state, get(k, "viga")), [-1.5, 0, 0]), 1e-9)
  // Un texto, y una curva por otra
  run(k, { op: "mesh.text", name: "rotulo", text: "Cerrado", size: 0.1 }, { op: "mesh.remake", target: "rotulo", text: "Abierto hoy" })
  assert.equal(get(k, "rotulo").source.params.text, "Abierto hoy")
  run(k, { op: "curve.create", name: "a", points: [[0, 0, 0], [1, 0, 0]] }, { op: "curve.create", name: "b", points: [[0, 0, 3], [0, 4, 3]] }, { op: "mesh.tube", name: "tubo", path: { curve: "a" }, radius: 0.05 }, { op: "mesh.remake", target: "tubo", path: { curve: "b" }, radius: 0.1 })
  near(away(k, "tubo", "b"), 0.1, 1e-3)
  run(k, { op: "curve.update", target: "b", move: { "1": [2, 0, 0] } })
  near(away(k, "tubo", "b"), 0.1, 1e-3, "y desde ahora sigue a esa")
  // Lo que no puede ser
  fails(k, { op: "mesh.remake", target: "pata", grosor: 2 }, /Parámetros válidos: radius, radiusTop, height/)
  fails(k, { op: "mesh.remake", target: "pata" }, /Se hizo con mesh\.cylinder, que lleva: radius/)
  run(k, { op: "mesh.extrude", target: "tablero", faces: "top", distance: 0.1 })
  fails(k, { op: "mesh.remake", target: "tablero", size: 1 }, /se ha editado a mano.*force: true/s)
  run(k, { op: "mesh.remake", target: "tablero", size: 1, force: true })
  near(seen(k, "tablero").volume(), 1, 1e-9)
  run(k, { op: "object.join", target: ["pata", "tablero"], name: "junto" } as Op)
  fails(k, { op: "mesh.remake", target: [...k.doc.state.objects.keys()].find((id: any) => /pata|junto/.test(id)), radius: 1 }, /editado a mano|no se hizo con medidas/)
  fails(k, { op: "mesh.remake", target: "a", radius: 1 }, /no una malla/)
})

test("una fila por una curva: de punta a punta, cada tanto, girando con ella o de pie", () => {
  const k: any = fresh(), post = (id: string, more: object): any => run(k, { op: "mesh.box", name: id, size: [0.1, 0.2, 1] }, { op: "modifier.add", target: id, type: "array", ...more }).results[1]
  run(k, { op: "curve.create", name: "cuesta", points: [[0, 0, 0], [4, 0, 3]] }, { op: "curve.create", name: "aro", points: Array.from({ length: 16 }, (_, i) => [2 * Math.cos((i * Math.PI) / 8), 2 * Math.sin((i * Math.PI) / 8), 0]), closed: true, curve: 4 })
  // Cinco metros cada 1,2: caben cuatro huecos, de 1,25 justos
  let r = post("a", { along: "cuesta", spacing: 1.2 })
  assert.deepEqual([r.copies, r.spacing, r.curveLength], [5, 1.25, 5])
  copies(k, "a").forEach((p, i) => at(p, [i, 0, i * 0.75], 1e-9))
  // Con las dos cosas, esa distancia justa; con tramo, solo por él; con separación, a un lado
  post("b", { along: "cuesta", spacing: 1.2, count: 3 })
  copies(k, "b").forEach((p, i) => at(p, [i * 0.96, 0, i * 0.72], 1e-9))
  post("c", { along: "cuesta", count: 2, range: [1, -1], offset: [0, 0.5, 0] })
  at(copies(k, "c")[0], [0.8, 0.5, 0.6], 1e-9)
  at(copies(k, "c")[1], [3.2, 0.5, 2.4], 1e-9)
  // Apoyado por abajo: perpendicular a la cuesta, o de pie
  post("d", { along: "cuesta", count: 2, anchor: "bottom" })
  at(copies(k, "d")[0], [-0.3, 0, 0.4], 1e-9)
  post("e", { along: "cuesta", count: 2, anchor: "bottom", upright: true })
  at(copies(k, "e")[0], [0, 0, 0.5], 1e-9)
  // En una cerrada no se repite la primera, y miran hacia donde se avanza
  r = post("f", { along: "aro", count: 8 })
  assert.equal(new Set(copies(k, "f").map((p) => p.map((v) => v.toFixed(3)).join())).size, 8)
  copies(k, "f").forEach((p) => near(Math.hypot(p[0], p[1]), 2, 2e-3))
  // Menguando y girando sobre la marcha
  run(k, { op: "mesh.box", name: "g", size: [0.1, 0.4, 0.2] }, { op: "modifier.add", target: "g", type: "array", along: "cuesta", count: 2, roll: 90, grow: 0.5 })
  const g = seen(k, "g"), width = (i: number, c: number): number => { const v = Array.from({ length: 8 }, (_, j) => g.P[(i * 8 + j) * 3 + c]); return Math.max(...v) - Math.min(...v) }
  near(width(0, 1), 0.4, 1e-9)
  near(width(1, 1), 0.1, 1e-9, "la segunda, de canto y a la mitad")
  // En corro y en caracol
  run(k, { op: "mesh.box", name: "h", size: 0.2, at: [1, 0, 0] }, { op: "modifier.add", target: "h", type: "array", count: 4, around: "z", center: [-1, 0, 0] }, { op: "mesh.box", name: "i", size: 0.2, at: [1, 0, 0] }, { op: "modifier.add", target: "i", type: "array", count: 3, around: "z", angle: 180, offset: [0, 0, 0.5], center: [-1, 0, 0] })
  ;[[1, 0], [0, 1], [-1, 0], [0, -1]].forEach((p, i) => at(copies(k, "h")[i], [...p, 0], 1e-9))
  ;[[1, 0, 0], [0, 1, 0.5], [-1, 0, 1]].forEach((p, i) => at(copies(k, "i")[i], p, 1e-9))
  // En fila hasta una distancia
  run(k, { op: "mesh.box", name: "j", size: 0.1 }, { op: "modifier.add", target: "j", type: "array", offset: [0.3, 0, 0], fit: 1 })
  copies(k, "j").forEach((p, i, all) => at(p, [i / (all.length - 1), 0, 0], 1e-9))
  fails(k, { op: "modifier.add", target: "j", type: "array", along: "cuesta" }, /Di cuántas copias/)
  fails(k, { op: "modifier.add", target: "j", type: "array", count: 3, offset: [1, 0, 0], roll: 90 }, /`roll` no va con una fila/)
})

test("una tabla doblada por una curva mide lo que ella, no se abre y lleva su veta", () => {
  const k: any = fresh()
  run(k, { op: "curve.create", name: "arco", points: Array.from({ length: 9 }, (_, i) => [Math.cos((i * Math.PI) / 8), 0, Math.sin((i * Math.PI) / 8)]), curve: 6 }, { op: "mesh.box", name: "tabla", size: [2, 0.2, 0.02] })
  const r = run(k, { op: "modifier.add", target: "tabla", type: "curve", along: "arco", fit: true }).results[0], m = seen(k, "tabla")
  assert.ok(shut(m))
  near(r.curveLength, Math.PI, 5e-3)
  // Estirada hasta π, con el mismo ancho y grueso: por fuera se alarga lo que por dentro se encoge
  near(m.volume(), Math.PI * 0.2 * 0.02, 5e-5)
  near(away(k, "tabla", "arco"), Math.hypot(0.1, 0.01), 2e-3)
  // El dibujo se calcula en la tabla recta
  const flat = textureMesh(get(k, "tabla"))
  assert.equal(flat.nv, m.nv)
  at(flat.bbox().max.map((v, i) => v - flat.bbox().min[i]), [2, 0.2, 0.02], 1e-9)
  // Horneada, la recuerda
  run(k, { op: "modifier.apply", target: "tabla" })
  at(textureMesh(get(k, "tabla")).bbox().max.map((v, i) => v - textureMesh(get(k, "tabla")).bbox().min[i]), [2, 0.2, 0.02], 1e-9)
  // Más larga que la curva, sigue recta por el final; y lo dice
  const w = run(k, { op: "curve.create", name: "corta", points: [[0, 0, 0], [1, 0, 0]] }, { op: "mesh.box", name: "larga", size: [3, 0.1, 0.1] }, { op: "modifier.add", target: "larga", type: "curve", along: "corta" })
  assert.match(w.warnings.join(), /mide 3 m y la curva acaba antes: los últimos 2 m siguen rectos/)
  // En una esquina viva se corta a inglete
  run(k, { op: "curve.create", name: "marco", points: [[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]], closed: true, up: [0, 1, 0] }, { op: "mesh.box", name: "liston", size: [4, 0.1, 0.1] }, { op: "modifier.add", target: "liston", type: "curve", along: "marco", fit: true })
  near(seen(k, "liston").volume(), 4 * 0.01, 1e-6)
  near(worldBox(k.doc.state, get(k, "liston")).max[0], 1.05, 1e-6, "la esquina llega hasta fuera")
})

test("lo que depende de una curva la sigue mientras se mueve, y un vagón va por ella", () => {
  const k: any = fresh(), later = (t: number, id: string): any => stateAtTime(k.doc.state, t).objects.get(id)
  run(k, { op: "curve.create", name: "guia", points: [[-1, 0, 0], [1, 0, 0]] }, { op: "mesh.box", name: "poste", size: 0.1 }, { op: "modifier.add", target: "poste", type: "array", along: "guia", count: 2 }, { op: "anim.tween", target: "guia", move: [0, 0, 2], start: 0, duration: 1 })
  near(evaluatedMesh(later(0, "poste")).bbox().max[2], 0.05, 1e-6)
  near(evaluatedMesh(later(1, "poste")).bbox().max[2], 2.05, 1e-6)
  // El vagón, con sus cuestas y sus curvas; si la vía cambia, él también
  run(k, { op: "curve.create", name: "via", points: [[0, 5, 0], [3, 5, 0], [3, 8, 1]], curve: 8 }, { op: "mesh.box", name: "vagon", size: [0.4, 0.2, 0.2] }, { op: "anim.path", target: "vagon", path: { curve: "via" }, anchor: "center", start: 0, duration: 2 })
  const spot = (t: number): Vec3 => { const s = stateAtTime(k.doc.state, t), M = worldMatrix(s, s.objects.get("vagon")!); return [M[12], M[13], M[14]] }, w = (): any => worldCurve(k.doc.state, get(k, "via")), gap = (p: Vec3): number => Math.min(...Array.from({ length: 600 }, (_, i) => v3.dist(p, w().at((w().length * i) / 599).p)))
  for (const t of [0, 0.5, 1, 1.7, 2]) assert.ok(gap(spot(t)) < 0.02, `en ${t}: ${gap(spot(t))}`)
  at(spot(2), [3, 8, 1], 1e-3)
  run(k, { op: "curve.update", target: "via", points: { "-1": [5, 9, 2] } })
  for (const t of [0.5, 1, 1.7]) assert.ok(gap(spot(t)) < 0.02, `con otra vía, en ${t}: ${gap(spot(t))}`)
  at(spot(2), [5, 9, 2], 1e-3)
  // Con otro nombre sigue siendo la suya, y copiados juntos cada uno va por la que le toca
  run(k, { op: "object.set", target: "via", name: "carril" }, { op: "object.empty", name: "tren" }, { op: "object.parent", target: "vagon", parent: "tren" }, { op: "object.parent", target: "carril", parent: "tren" }, { op: "object.duplicate", target: "tren", move: [0, 0, 10] })
  assert.deepEqual([get(k, "vagon").motion.moves[0].rail, get(k, "vagon.copia").motion.moves[0].rail], ["carril", "carril.copia"])
})

test("las recetas de la ayuda de componentes, curvas y modificadores se pueden copiar tal cual", () => {
  for (const topic of ["component", "curve", "modifier"]) {
    const h: any = fresh().help(topic)
    assert.ok(h.recipes.length > 3 && h.ops.length > 1, topic)
    for (const { what, do: ops } of h.recipes) {
      const k: any = fresh(), r = k.do({ ops })
      assert.ok(r.ok, `${what}: ${JSON.stringify(r.error)}`)
      assert.equal(r.warnings, undefined, `${what}: ${r.warnings}`)
      for (const o of k.doc.state.objects.values()) if (o.mesh) assert.ok(shut(evaluatedMesh(o)), `${what}: "${o.id}" queda abierto`)
    }
  }
  // Se piden de varias maneras, y una operación suelta sigue siendo una operación
  const k: any = fresh()
  for (const [word, topic] of [["curvas", "curve"], ["splines", "curve"], ["modifiers", "modifier"], ["non-destructive", "modifier"], ["furniture", "component"]]) assert.equal(k.help(word).summary, k.help(topic).summary, word)
  assert.equal(k.help("curve.create").recipes, undefined)
  assert.match(JSON.stringify(k.help()), /mesh\.imprint.*mesh\.remake/s)
})
