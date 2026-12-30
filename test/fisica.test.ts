// Cosas que caen: que se apoyen justo, que no se metan unas en otras y que lo que debe aguantar aguante.
// El juez es `contacts`, que calcula el volumen compartido con booleanas exactas y no sabe nada de la simulación.

import { test } from "node:test"
import assert from "./asegura.ts"
import type { Kulture } from "../src/engine.ts"
import { m4, type Vec3 } from "../src/math/vec.ts"
import { type Obj, evaluatedMesh, worldMatrix } from "../src/core/doc.ts"
import { bodyOf, shapeOf } from "../src/physics/shape.ts"
import { cylinder } from "../src/mesh/primitives.ts"
import { PolyMesh } from "../src/mesh/mesh.ts"
import { fresh, ok } from "./ayuda.ts"

const run = (k: Kulture, ...ops: any[]) => ok(k.do({ ops })) as any
const last = (r: any) => r.results.at(-1)
const get = (k: Kulture, id: string) => k.doc.state.objects.get(id) as Obj
/** El punto más bajo de un objeto de verdad, no el de su caja girada. */
function bottom(k: Kulture, id: string): number {
  const o = get(k, id), M = worldMatrix(k.doc.state, o), m = evaluatedMesh(o)
  let z = Infinity
  for (let v = 0; v < m.nv; v++) z = Math.min(z, M[2] * m.P[v * 3] + M[6] * m.P[v * 3 + 1] + M[10] * m.P[v * 3 + 2] + M[14])
  return z
}
const kids = (k: Kulture, id: string) => [...k.doc.state.objects.values()].filter((o) => o.parent === id && o.visible).map((o) => o.id)
const near = (a: number, b: number, tol: number, what = "") => assert.ok(Math.abs(a - b) <= tol, `${what} ${a} no es ${b} (±${tol})`)
/** Nadie se mete en nadie más de `most` cm³, y nadie flota. */
function judge(k: Kulture, most: number): void {
  const c = k.ask({ what: "contacts" }) as any, deep = c.pairs.filter((p: any) => p.state === "se atraviesan" && p.volumeCm3 > most)
  assert.deepEqual(deep, [], "se atraviesan")
  assert.deepEqual(c.floating, [], "flotan")
}

const TABLE = { op: "mesh.box", name: "mesa", size: [1.2, 0.8, 0.04], at: [0, 0, 0.73] }
const BOWL = { op: "mesh.lathe", name: "cuenco", profile: [[0, 0], [0.05, 0], [0.1, 0.03], [0.14, 0.08], [0.134, 0.081], [0.095, 0.035], [0.048, 0.006], [0, 0.006]], segments: 48, at: [0, 0, 0.75] }
const POT = { op: "mesh.lathe", name: "bote", profile: [[0, 0], [0.038, 0], [0.04, 0.1], [0.036, 0.1], [0.034, 0.004], [0, 0.004]], segments: 48, at: [0, 0, 0.75] }

test("cada cosa se apoya justo en su base: caja, biselada, redondeada y taza con pie torneado", () => {
  const box = (extra: any[], rotate: Vec3) => [{ op: "mesh.box", name: "c", size: [0.3, 0.2, 0.1], at: [0, 0, 0.4], rotate }, ...extra]
  const cases: [string, any[], number][] = [
    ["caja", box([], [0, 0, 0]), 0.00001],
    ["biselada", box([{ op: "mesh.bevel", target: "c", width: 0.005, segments: 3 }], [0, 0, 0]), 0.00001],
    ["biselada e inclinada", box([{ op: "mesh.bevel", target: "c", width: 0.001, segments: 2 }], [10, 5, 0]), 0.0001],
    ["redondeada", box([{ op: "mesh.bevel", target: "c", width: 0.01, segments: 2 }, { op: "mesh.subdivide", target: "c", levels: 2 }], [0, 0, 0]), 0.0001],
    ["taza", [{ op: "mesh.lathe", name: "c", profile: [[0, 0.004], [0.022, 0.004], [0.024, 0.001], [0.026, 0], [0.028, 0], [0.03, 0.001], [0.031, 0.004], [0.04, 0.03], [0.042, 0.09], [0.038, 0.09], [0.036, 0.03], [0.026, 0.008], [0, 0.008]], segments: 64, at: [0, 0, 0.3] }], 0.00005],
  ]
  for (const [name, ops, tol] of cases) {
    const k = fresh(), r = last(run(k, ...ops, { op: "object.drop", target: "c" }))
    assert.deepEqual([r.still, r.pieces[0].on, r.pieces[0].tilt], [true, ["(suelo)"], 0], name)
    near(bottom(k, "c"), 0, tol, name)
  }
})

test("lo enterrado sube al suelo, y lo que ya estaba bien no se mueve", () => {
  const k = fresh()
  run(k, { op: "mesh.box", name: "a", size: [0.2, 0.2, 0.2], at: [0, 0, 0.02] }, { op: "mesh.box", name: "b", size: [0.2, 0.2, 0.2], at: [1, 0, 0.1], rotate: [0, 0, 30] }, { op: "object.drop", target: ["a", "b"] })
  near(bottom(k, "a"), 0, 1e-5)
  const b = get(k, "b")
  near(Math.hypot(b.t[0] - 1, b.t[1], b.t[2] - 0.1), 0, 1e-5, "b se ha movido")
  near(b.r[2], 30, 1e-3)
})

test("una pila de diez cajas aguanta donde estaba", () => {
  const k = fresh(), at = (i: number): Vec3 => [i % 2 ? 0.008 : -0.006, i % 3 ? 0.005 : -0.007, 0.05 + i * 0.1]
  run(k, ...Array.from({ length: 10 }, (_, i) => ({ op: "mesh.box", name: `c${i}`, size: [0.2, 0.2, 0.1], at: at(i), rotate: [0, 0, i * 7] })))
  const r = last(run(k, { op: "object.drop", target: Array.from({ length: 10 }, (_, i) => `c${i}`) }))
  assert.equal(r.still, true)
  for (let i = 0; i < 10; i++) {
    const t = get(k, `c${i}`).t
    near(Math.hypot(t[0] - at(i)[0], t[1] - at(i)[1]), 0, 0.002, `c${i} se ha ido`)
    near(t[2], at(i)[2], 0.0005, `c${i}`)
    assert.deepEqual(r.pieces[i].on, [i ? `c${i - 1}` : "(suelo)"])
  }
})

test("fruta en un cuenco: toda dentro, apoyada y sin meterse", () => {
  const k = fresh(), r = run(k, TABLE, BOWL, { op: "mesh.sphere", name: "manzana", radius: 0.037, at: [2, 0, 0.1] }, { op: "object.pile", source: "manzana", count: 9, into: "cuenco", scale: [0.9, 1.1], friction: 0.3, name: "fruta" }), pile = last(r)
  assert.deepEqual([pile.copies, pile.still], [9, true])
  assert.equal(get(k, "manzana").visible, false)
  const list = kids(k, "fruta")
  assert.equal(list.length, 9)
  for (const id of list) {
    const p = m4.point(worldMatrix(k.doc.state, get(k, id)), [0, 0, 0])
    assert.ok(Math.hypot(p[0], p[1]) < 0.14 && p[2] > 0.78, `${id} está fuera: ${p}`)
  }
  // Una manzana son unos 200 cm³
  judge(k, 0.05)
})

test("unas bolas sueltas sobre algo plano se quedan todas, por muy giradas que caigan", () => {
  for (const count of [1, 3, 8]) {
    const k = fresh(), r = run(k, { op: "mesh.sphere", name: "bola", radius: 0.05, at: [3, 0, 0.05] }, { op: "mesh.box", name: "tablero", size: [2, 2, 0.1], at: [0, 0, 1] }, { op: "object.pile", source: "bola", on: "tablero", count, name: "g" })
    assert.deepEqual([last(r).copies, r.warnings ?? []], [count, []])
  }
})

test("lápices en un bote: entran de punta, se quedan dentro y no se atraviesan", () => {
  const k = fresh(), pile = last(run(k, TABLE, POT, { op: "mesh.cylinder", name: "lapiz", radius: 0.0036, height: 0.17, segments: 6, at: [2, 0, 0.1], rotate: [90, 0, 0] }, { op: "object.pile", source: "lapiz", count: 8, into: "bote", name: "g" }))
  assert.deepEqual([pile.copies, pile.still], [8, true])
  for (const id of kids(k, "g")) near(bottom(k, id), 0.754, 0.02, `${id} no llega al fondo`)
  judge(k, 0.02)
})

test("una pila de platos encaja y una de libros respeta el orden", () => {
  const k = fresh()
  run(k, TABLE, { op: "mesh.lathe", name: "plato", profile: [[0, 0], [0.07, 0], [0.13, 0.02], [0.13, 0.024], [0.07, 0.005], [0, 0.005]], segments: 48, at: [2, 0, 0] })
  const plates = last(run(k, { op: "object.pile", source: "plato", count: 6, on: "mesa", at: [-0.3, 0], arrange: "stack", name: "platos" }))
  assert.deepEqual([plates.copies, plates.still], [6, true])
  // Encajados: cada uno sube algo más que su grosor, no toda su altura
  assert.ok(plates.max[2] - 0.75 < 0.024 + 5 * 0.009, `alto ${plates.max[2]}`)
  run(k, ...["grande", "medio", "chico"].map((name, i) => ({ op: "mesh.box", name, size: [0.24 - i * 0.04, 0.18 - i * 0.03, 0.03], at: [2, i, 0.1] })))
  const books = last(run(k, { op: "object.pile", source: ["grande", "medio", "chico"], on: "mesa", at: [0.3, 0], arrange: "stack", name: "libros" }))
  assert.equal(books.still, true)
  assert.deepEqual(kids(k, "libros").map((id) => Math.round(m4.point(worldMatrix(k.doc.state, get(k, id)), [0, 0, 0])[2] * 1000)), [765, 795, 825])
  judge(k, 0.05)
})

test("troncos cruzados se tocan por sus aristas, donde no tienen ningún vértice", () => {
  const k = fresh(), log = (name: string, at: Vec3, rotate: Vec3) => ({ op: "mesh.cylinder", name, radius: 0.06, height: 0.6, segments: 14, at, rotate })
  const r = last(run(k, log("a", [-0.15, 0, 0.0601], [90, 0, 0]), log("b", [0.15, 0, 0.0601], [90, 0, 0]), log("c", [0, 0, 0.4], [0, 90, 0]), { op: "object.drop", target: ["a", "b", "c"] }))
  assert.equal(r.still, true)
  assert.deepEqual(r.pieces[2].on.sort(), ["a", "b"])
  near(get(k, "c").t[2], 0.18, 0.004)
  judge(k, 0.05)
})

test("el rozamiento decide cuándo resbala algo en una cuesta", () => {
  for (const [angle, friction, stays] of [[20, 0.5, true], [30, 0.5, false], [40, 0.9, true]] as [number, number, boolean][]) {
    const k = fresh(), a = (angle * Math.PI) / 180, up: Vec3 = [Math.sin(a) * 0.1, 0, Math.cos(a) * 0.1 + 1]
    run(k, { op: "mesh.box", name: "cuesta", size: [4, 1, 0.1], at: [0, 0, 1], rotate: [0, angle, 0] }, { op: "mesh.box", name: "c", size: [0.1, 0.1, 0.1], at: up, rotate: [0, angle, 0] })
    run(k, { op: "object.drop", target: "c", friction, seconds: 2 })
    const moved = Math.hypot(...get(k, "c").t.map((v, i) => v - up[i]))
    assert.equal(moved < 0.01, stays, `${angle}° con ${friction}: se ha movido ${moved.toFixed(3)} m`)
  }
})

test("lo hueco es hueco: un anillo entra en su eje y una taza boca abajo tapa una bola", () => {
  const k = fresh()
  run(k, { op: "mesh.cylinder", name: "eje", radius: 0.02, height: 0.3, at: [0, 0, 0.15] }, { op: "mesh.lathe", name: "anillo", profile: [[0.024, 0], [0.05, 0], [0.05, 0.02], [0.024, 0.02], [0.024, 0]], segments: 32, at: [0.002, 0, 0.5] })
  run(k, { op: "mesh.sphere", name: "bola", radius: 0.02, at: [1, 0, 0.02] }, { op: "mesh.lathe", name: "taza", profile: [[0, 0], [0.04, 0], [0.04, 0.09], [0.036, 0.09], [0.036, 0.004], [0, 0.004]], segments: 32, at: [1, 0, 0.3], rotate: [180, 0, 0] })
  const r = last(run(k, { op: "object.drop", target: ["anillo", "taza"] }))
  assert.deepEqual(r.pieces.map((p: any) => [p.on, p.tilt]), [[["(suelo)"], 0], [["(suelo)"], 180]])
  near(bottom(k, "anillo"), 0, 1e-4)
  near(bottom(k, "taza"), 0, 1e-4)
})

test("en el borde de la mesa se queda o se cae según dónde tenga el peso, y se avisa", () => {
  const k = fresh()
  const r = run(k, TABLE, { op: "mesh.box", name: "queda", size: [0.2, 0.14, 0.03], at: [0.55, -0.2, 0.8] }, { op: "mesh.box", name: "cae", size: [0.2, 0.14, 0.03], at: [0.66, 0.2, 0.8] }, { op: "object.drop", target: ["queda", "cae"] })
  const [a, b] = last(r).pieces
  assert.deepEqual([a.on, a.tilt, b.on], [["mesa"], 0, ["(suelo)"]])
  assert.deepEqual(last(r).fell, ["cae"])
  assert.match(r.warnings.join(), /"cae".*no se aguanta/)
})

test("un grupo cae entero, un padre girado no estorba y una escala en espejo se conserva", () => {
  const k = fresh()
  run(k, { op: "object.empty", name: "silla", at: [0, 0, 0.3] }, { op: "mesh.box", name: "asiento", size: [0.4, 0.4, 0.04], at: [0, 0, 0.72], parent: "silla" }, ...[[-1, -1], [1, -1], [-1, 1], [1, 1]].map(([x, y], i) => ({ op: "mesh.box", name: `pata${i}`, size: [0.04, 0.04, 0.4], at: [x * 0.18, y * 0.18, 0.5], parent: "silla" })))
  const before = m4.mul(m4.invert(worldMatrix(k.doc.state, get(k, "asiento"))), worldMatrix(k.doc.state, get(k, "pata2")))
  run(k, { op: "object.transform", target: "silla", rotate: [0, 80, 0] })
  const r = last(run(k, { op: "object.drop", target: "silla" }))
  assert.deepEqual([r.pieces.length, r.pieces[0].on, r.pieces[0].tilt], [1, ["(suelo)"], 90])
  const after = m4.mul(m4.invert(worldMatrix(k.doc.state, get(k, "asiento"))), worldMatrix(k.doc.state, get(k, "pata2")))
  before.forEach((v, i) => near(after[i], v, 1e-5, "la silla se ha desarmado"))

  run(k, { op: "object.empty", name: "G", at: [3, 0, 0.3] }, { op: "mesh.box", name: "libro", size: [0.2, 0.14, 0.03], at: [3, 0, 1], parent: "G" }, { op: "object.transform", target: "G", rotate: [20, 10, 30], scale: 1.3 })
  run(k, { op: "mesh.box", name: "ele", size: [0.3, 0.1, 0.05], at: [5, 0, 0.3] }, { op: "object.transform", target: "ele", scale: [-1, 1, 1], rotate: [20, 0, 10] })
  const s = last(run(k, { op: "object.drop", target: ["libro", "ele"] }))
  assert.deepEqual(s.pieces.map((p: any) => p.tilt), [0, 0])
  near(bottom(k, "libro"), 0, 1e-4)
  near(bottom(k, "ele"), 0, 1e-4)
  assert.deepEqual(get(k, "ele").s, [-1, 1, 1])
})

test("una planta con cientos de hojas se queda de pie en la mesa, no la atraviesa", () => {
  const k = fresh()
  const leaves = Array.from({ length: 300 }, (_, i) => ({ op: "mesh.plane", name: `h${i}`, size: [0.05, 0.03], segments: [3, 3], at: [Math.cos(i * 2.4) * 0.1, Math.sin(i * 2.4) * 0.1, 1.3 + (i % 50) * 0.008], rotate: [(i * 37) % 180, (i * 61) % 180, 0], parent: "planta" }))
  run(k, TABLE, { op: "object.empty", name: "planta", at: [0, 0, 1] }, { op: "mesh.lathe", name: "maceta", profile: [[0, 0], [0.058, 0], [0.06, 0.002], [0.06, 0.01], [0.04, 0.03], [0.09, 0.16], [0.085, 0.16], [0.035, 0.035], [0, 0.03]], segments: 64, at: [0, 0, 1], parent: "planta" }, ...leaves)
  const r = last(run(k, { op: "object.drop", target: "planta" }))
  assert.deepEqual([r.still, r.pieces[0].on, r.pieces[0].tilt], [true, ["mesa"], 0])
  near(bottom(k, "maceta"), 0.75, 1e-4)
})

test("una pata hueca con el extremo abierto pesa como maciza; una hoja y un vaso sin grosor, no", () => {
  // Un cilindro sin una de sus tapas, estrecho para lo largo que es: el agujero es el 0,5 % de su superficie
  const mass = (m: PolyMesh) => shapeOf([{ mesh: m, world: m4.identity() }])!
  const whole = cylinder({ radius: 0.01, height: 1, segments: 24 }), cap = Array.from({ length: whole.nf }, (_, f) => f).filter((f) => whole.FO[f + 1] - whole.FO[f] === 24)[0]
  const FO = [0], FV: number[] = [], FR: number[] = [], FM: number[] = []
  for (let f = 0; f < whole.nf; f++) {
    if (f === cap) continue
    FV.push(...whole.FV.slice(whole.FO[f], whole.FO[f + 1]))
    FO.push(FV.length)
    FR.push(0)
    FM.push(0)
  }
  const cut = mass(new PolyMesh(Array.from(whole.P), FO, FV, FR, FM, [""])), full = mass(whole)
  near(cut.mass / full.mass, 1, 1e-9)
  cut.center.forEach((v, i) => near(v, full.center[i], 1e-9))
  assert.equal(cut.sheets, false)
  const k = fresh()
  run(k, { op: "mesh.plane", name: "hoja", size: [0.1, 0.1] }, { op: "mesh.lathe", name: "vaso", profile: [[0, 0], [0.03, 0], [0.035, 0.1]], segments: 32, caps: false })
  assert.equal(mass(get(k, "hoja").mesh!).sheets, true)
  assert.equal(mass(get(k, "vaso").mesh!).sheets, true)
})

test("un montón en una ladera queda sobre el terreno, no debajo", () => {
  const k = fresh()
  run(k, { op: "mesh.plane", name: "campo", size: [12, 12], segments: [60, 60] }, { op: "mesh.displace", target: "campo", mask: { noise: { size: 4, octaves: 3 } }, height: 1.2 }, { op: "mesh.sphere", name: "roca", radius: 0.25, segments: 12, rings: 8, at: [0, 0, 5] })
  const pile = last(run(k, { op: "object.pile", source: "roca", count: 10, at: [1, 1], scale: [0.6, 1.2], name: "g" }))
  assert.deepEqual([pile.copies, pile.still], [10, true])
  const M = worldMatrix(k.doc.state, get(k, "campo")), ground = shapeOf([{ mesh: get(k, "campo").mesh!, world: M }])!
  for (const id of kids(k, "g")) {
    const p = m4.point(worldMatrix(k.doc.state, get(k, id)), [0, 0, 0])
    // El triángulo del terreno que hay en su vertical
    const { tri, center } = ground
    let z = -Infinity
    for (let i = 0; i < tri.length; i += 9) {
      const [ax, ay, bx, by, cx, cy] = [0, 1, 3, 4, 6, 7].map((e) => tri[i + e] + center[e % 3]), d = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay), u = ((p[0] - ax) * (cy - ay) - (cx - ax) * (p[1] - ay)) / d, v = ((bx - ax) * (p[1] - ay) - (p[0] - ax) * (by - ay)) / d
      if (u >= 0 && v >= 0 && u + v <= 1) z = tri[i + 2] * (1 - u - v) + tri[i + 5] * u + tri[i + 8] * v + center[2]
    }
    assert.ok(p[2] > z, `${id} está ${(z - p[2]).toFixed(2)} m bajo el terreno`)
  }
})

test("`against` limita con qué choca, y lo oculto no para nada", () => {
  const ball = { op: "mesh.sphere", name: "bola", radius: 0.08, at: [0.1, 0.1, 1.2] }, floor = { op: "mesh.box", name: "suelo", size: [4, 4, 0.1], at: [0, 0, -0.05] }
  let k = fresh()
  assert.deepEqual(last(run(k, TABLE, floor, ball, { op: "object.drop", target: "bola" })).pieces[0].on, ["mesa"])
  k = fresh()
  assert.deepEqual(last(run(k, TABLE, floor, ball, { op: "object.drop", target: "bola", against: "suelo" })).pieces[0].on, ["suelo"])
  k = fresh()
  assert.deepEqual(last(run(k, TABLE, floor, ball, { op: "object.set", target: "mesa", visible: false }, { op: "object.drop", target: "bola" })).pieces[0].on, ["suelo"])
})

test("dos veces lo mismo da lo mismo, y otra semilla da otro montón", () => {
  const poses = (seed: number) => {
    const k = fresh()
    run(k, { op: "mesh.box", name: "taco", size: [0.05, 0.03, 0.02], at: [3, 0, 0] }, { op: "object.pile", source: "taco", count: 12, at: [0, 0], name: "g", seed })
    return JSON.stringify(kids(k, "g").map((id) => [get(k, id).t, get(k, id).r]))
  }
  const a = poses(1)
  assert.equal(poses(1), a)
  assert.notEqual(poses(2), a)
})

test("si no caben todas lo dice, y lo imposible da un error que explica qué hacer", () => {
  const k = fresh()
  run(k, TABLE, POT, { op: "mesh.sphere", name: "bola", radius: 0.015, segments: 16, rings: 10, at: [2, 0, 0.1] }, { op: "mesh.sphere", name: "balon", radius: 0.12, at: [3, 0, 0.2] }, { op: "mesh.box", name: "ladrillo", size: [0.2, 0.1, 0.06], at: [4, 0, 0.1] })
  const many = run(k, { op: "object.pile", source: "bola", count: 40, into: "bote", name: "g" })
  assert.ok(last(many).copies > 10 && last(many).copies < 40, `${last(many).copies}`)
  assert.match(many.warnings.join(), /solo se quedan \d+ de 40/)
  const fails = (op: any, code: string, text: RegExp) => {
    const r = k.do({ ops: [{ op: "object.pile", ...op }] }) as any
    assert.equal(r.ok, false, JSON.stringify(op))
    assert.equal(r.error.code, code)
    assert.match(`${r.error.message} ${r.error.hint ?? ""}`, text)
  }
  fails({ source: "balon", into: "bote" }, "bad_params", /No caben por la boca.*`scale`/s)
  fails({ source: "bola", into: "ladrillo" }, "bad_params", /no tiene hueco.*`on`/s)
  fails({ source: "bola", into: "bote", on: "mesa" }, "bad_params", /quita `on`/)
  fails({ source: "bola", into: "bote", arrange: "stack" }, "bad_params", /Una pila va sobre algo/)
  fails({ source: "bote", into: "bote" }, "bad_params", /no puede ser también/)
  fails({ source: "bola", scale: [1.2, 0.8] }, "bad_params", /el menor y el mayor/)
  const empty = k.do({ ops: [{ op: "object.empty", name: "nada" }, { op: "object.drop", target: "nada" }] }) as any
  assert.match(empty.error.message, /no tiene geometría/)
  const skewed = k.do({ ops: [{ op: "object.empty", name: "P" }, { op: "mesh.box", name: "q", size: [0.1, 0.1, 0.1], parent: "P" }, { op: "object.transform", target: "P", scale: [1, 1, 3] }, { op: "object.drop", target: "q" }] }) as any
  assert.match(skewed.error.message, /estirado más en un eje/)
})

test("copiar un grupo conserva lo que tenía oculto dentro", () => {
  const k = fresh()
  run(k, { op: "object.empty", name: "caja" }, { op: "mesh.box", name: "tapa", size: [0.1, 0.1, 0.01], at: [0, 0, 0.1], parent: "caja" }, { op: "mesh.box", name: "molde", size: [0.1, 0.1, 0.1], at: [0, 0, 0.05], parent: "caja" }, { op: "object.set", target: "molde", visible: false }, { op: "object.duplicate", target: "caja" })
  const copy = [...k.doc.state.objects.values()].filter((o) => o.id !== "molde" && o.id.startsWith("molde"))
  assert.equal(copy.length, 1)
  assert.equal(copy[0].visible, false)
})

test("una postura se descompone y se vuelve a montar igual, también a 90° y en espejo", () => {
  const cases: [Vec3, Vec3, Vec3][] = [[[1, 2, 3], [10, 20, 30], [1, 2, 3]], [[0, 0, 0], [0, 90, 0], [1, 1, 1]], [[0, 0, 0], [35, 89.99999, -70], [1, 1, 1]], [[0, 0, 0], [40, -90, 15], [2, 2, 2]], [[0, 1, 0], [25, -40, 160], [-1, 1, 1.5]]]
  for (const [t, r, s] of cases) {
    const M = m4.compose(t, r, s), d = m4.decompose(M), N = m4.compose(d.t, d.r, d.s)
    M.forEach((v, i) => near(N[i], v, 1e-7, JSON.stringify([r, s])))
  }
})

test("lo que se sabe de un mueble vale para mirarlo por varios sitios: la forma sale igual que calculándola entera", () => {
  const parts = [{ mesh: cylinder({ radius: 0.5, height: 1, segments: 24, rings: 6 }), world: m4.translation([0.2, 0, 0.5]) }], body = bodyOf(parts), lists = (s: ReturnType<typeof shapeOf>) => s && { ...s, finer: 0, linkTree: s.linkTree.nodesF }
  for (const region of [{ min: [-1, -1, 0.6], max: [0.4, 1, 2] }, { min: [0.3, -0.2, -1], max: [1, 0.4, 0.4] }, { min: [5, 5, 5], max: [6, 6, 6] }] as { min: Vec3; max: Vec3 }[]) {
    const o = { region, step: 0.04, samples: 900 }, whole = shapeOf(parts, o), again = shapeOf(body, o)
    assert.deepEqual(lists(again), lists(whole))
    assert.equal(whole === null, region.min[0] === 5)
  }
})
