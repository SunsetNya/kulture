// Separar un objeto en varios y cambiar sobre qué punto gira, sin que se mueva nada.
import { test } from "node:test"
import assert from "./asegura.ts"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { evaluatedMesh, worldCurve, worldMatrix } from "../src/core/doc.ts"
import { stateAtTime } from "../src/core/time.ts"
import { m4 } from "../src/math/vec.ts"
import { Kulture } from "../src/engine.ts"

const near = (a: number, b: number, tol = 1e-9, what = "") => assert.ok(Math.abs(a - b) <= tol, `${what} ${a} ≈ ${b}`)
const fresh = (): any => new Kulture(mkdtempSync(join(tmpdir(), "piezas-")))
const run = (k: any, ...ops: any[]) => { const r = k.do({ ops }); assert.ok(r.ok, JSON.stringify(r.error)); return r }
const fails = (k: any, op: any, re: RegExp) => { const r = k.do({ ops: [op] }); assert.equal(r.ok, false, JSON.stringify(r)); assert.match(`${r.error.message} ${r.error.hint ?? ""}`, re) }
const get = (k: any, id: string) => k.doc.state.objects.get(id)
/** Todos los puntos de un objeto en el mundo, en un segundo. */
function spots(k: any, id: string, time?: number): number[] {
  const s = time === undefined ? k.doc.state : stateAtTime(k.doc.state, time), o = s.objects.get(id), M = worldMatrix(s, o), m = evaluatedMesh(o)
  return Array.from({ length: m.nv }, (_, v) => m4.point(M, m.vert(v))).flat()
}
const alike = (a: number[], b: number[], what: string, tol = 1e-9) => { assert.equal(a.length, b.length, what); a.forEach((x, i) => near(x, b[i], tol, what)) }

test("piezas sueltas: cada una con lo suyo, girando sobre su centro, y el objeto con la mayor", () => {
  const k = fresh()
  run(k, { op: "material.create", name: "rojo", color: "#ff0000" }, { op: "material.create", name: "azul", color: "#0000ff" }, { op: "mesh.box", name: "cuerpo", size: 2 }, { op: "mesh.cylinder", name: "r1", radius: 0.3, height: 0.2, at: [2, 0, 0] }, { op: "mesh.cylinder", name: "r2", radius: 0.3, height: 0.2, at: [2, 2, 0] }, { op: "mesh.box", name: "miga", size: 0.01, at: [0, 0, 3] },
    { op: "material.assign", target: "cuerpo", material: "rojo" }, { op: "material.assign", target: ["r1", "r2"], material: "azul" }, { op: "object.join", target: ["cuerpo", "r1", "r2", "miga"], name: "coche" }, { op: "object.transform", target: "coche", move: [1, 2, 3], rotate: [0, 0, 30], scale: 2 })
  const r = run(k, { op: "mesh.separate", target: "coche", by: "loose", smallest: 0.1, name: "rueda" }).results[0]
  assert.deepEqual([r.pieces, r.made], [3, ["rueda", "rueda.2"]])
  assert.deepEqual([get(k, "coche").mesh.nf, get(k, "rueda").mesh.nf], [12, 26], "la miga se queda con el cuerpo")
  assert.deepEqual(get(k, "rueda").materials, ["azul"])
  // Su origen, en su centro; y las dos usan los mismos puntos
  const c = k.ask({ what: "object", id: "rueda" })
  c.center.forEach((x: number, i: number) => near(x, worldMatrix(k.doc.state, get(k, "rueda"))[12 + i], 1e-3))
  assert.equal(get(k, "rueda").mesh.P, get(k, "rueda.2").mesh.P)
  fails(k, { op: "mesh.separate", target: "rueda", by: "loose" }, /es de una pieza: todo está unido/)
})

test("todo junto ocupa lo mismo que antes, y lo hueco no pierde su hueco", () => {
  const k = fresh()
  run(k, { op: "mesh.box", name: "a", size: 1 }, { op: "mesh.sphere", name: "v", radius: 0.3 }, { op: "mesh.boolean", target: "a", tool: "v", mode: "difference" }, { op: "mesh.box", name: "b", size: 0.5, at: [2, 0, 0] }, { op: "object.join", target: ["a", "b"] })
  const before = spots(k, "a").sort((x, y) => x - y), volume = get(k, "a").mesh.volume()
  const r = run(k, { op: "mesh.separate", target: "a", by: "loose" }).results[0]
  assert.equal(r.pieces, 2, "la esfera de dentro es el hueco de la caja")
  alike([...spots(k, "a"), ...spots(k, r.made[0])].sort((x, y) => x - y), before, "los mismos puntos")
  near(get(k, "a").mesh.volume() + get(k, r.made[0]).mesh.volume(), volume)
})

test("por material, por región, por cantos y por caras; en copia o quitándolas", () => {
  const k = fresh()
  run(k, { op: "material.create", name: "tapa", color: "#ff0000" }, { op: "mesh.box", name: "c", size: 1 }, { op: "material.assign", target: "c", material: "tapa", faces: "top" }, { op: "object.duplicate", target: "c", name: "d", move: [3, 0, 0] }, { op: "object.duplicate", target: "c", name: "e", move: [6, 0, 0] }, { op: "object.duplicate", target: "c", name: "f", move: [9, 0, 0] })
  const m = run(k, { op: "mesh.separate", target: "c", by: "material" })
  assert.deepEqual([m.results[0].made, get(k, m.results[0].made[0]).materials, get(k, "c").mesh.nf], [["tapa"], ["tapa"], 5])
  assert.match(m.warnings.join(), /queda con 4 aristas abiertas/)
  assert.deepEqual(run(k, { op: "mesh.separate", target: "d", by: "region" }).results[0].pieces, 6)
  assert.deepEqual(run(k, { op: "mesh.separate", target: "e", by: "sharp" }).results[0].pieces, 6)
  const one = run(k, { op: "mesh.separate", target: "f", faces: "front", copy: true, name: "frente", pivot: "keep" }).results[0]
  assert.deepEqual([one.made, get(k, "f").mesh.nf, get(k, "frente").mesh.nf, get(k, "frente").t], [["frente"], 6, 1, get(k, "f").t])
  fails(k, { op: "mesh.separate", target: "f" }, /Di cómo se separa/)
  fails(k, { op: "mesh.separate", target: "f", faces: "all" }, /todas las caras/)
  run(k, { op: "modifier.add", target: "f", type: "bevel", width: 0.01 })
  fails(k, { op: "mesh.separate", target: "f", by: "sharp" }, /modifier\.apply/)
})

test("las fotos, las marcas y los gestos siguen siendo los de cada cara", () => {
  const k = fresh()
  run(k, { op: "mesh.sphere", name: "s", radius: 0.3, segments: 16, rings: 8 }, { op: "mesh.sphere", name: "t", radius: 0.2, segments: 12, rings: 6, at: [1, 0, 0] }, { op: "object.join", target: ["s", "t"] }, { op: "uv.unwrap", target: "s" }, { op: "mesh.mark", target: "s", mark: "musgo", mask: { gradient: { axis: "z" } } }, { op: "morph.make", target: "s", morph: "ancha", ops: [{ op: "mesh.transform", scale: [2, 1, 1] }] }, { op: "morph.set", target: "s", weights: { ancha: 0.5 } })
  const o = get(k, "s"), m = o.mesh, key = (P: ArrayLike<number>, v: number, M: any) => m4.point(M, [P[v * 3], P[v * 3 + 1], P[v * 3 + 2]]).map((x: number) => Math.round(x * 1e6)).join(), W = worldMatrix(k.doc.state, o), uv = new Map<string, number[]>(), mark = new Map<string, number>()
  for (let i = 0; i < m.FV.length; i++) { const f = key(m.P, m.FV[i], W); uv.set(`${f}`, [...(uv.get(f) ?? []), o.uv.data[i * 2]]); mark.set(f, o.marks.of.musgo[m.FV[i]]) }
  const seen = spots(k, "s"), r = run(k, { op: "mesh.separate", target: "s", by: "loose" }).results[0]
  for (const id of ["s", r.made[0]]) {
    const q = get(k, id), n = q.mesh, M = worldMatrix(k.doc.state, q)
    assert.equal(q.uv.mesh, n, "las suyas, no vueltas a sacar")
    assert.equal(q.marks.FV, n.FV)
    for (let i = 0; i < n.FV.length; i++) { const f = key(n.P, n.FV[i], M); assert.ok(uv.get(f)!.some((u) => Math.abs(u - q.uv.data[i * 2]) < 1e-6), id); near(q.marks.of.musgo[n.FV[i]], mark.get(f)!, 1e-7) }
  }
  alike([...spots(k, "s"), ...spots(k, r.made[0])].sort((a, b) => a - b), seen.sort((a, b) => a - b), "con el gesto puesto", 1e-6)
})

test("cambiar el punto de giro no mueve nada: ni girado, ni estirado, ni colgado, ni en marcha", () => {
  const k = fresh()
  run(k, { op: "object.empty", name: "marco", at: [1, 0, 0] }, { op: "mesh.box", name: "puerta", size: [0.8, 0.04, 2], at: [1, 1, 1] }, { op: "object.transform", target: "puerta", rotate: [0, 0, 25] }, { op: "object.transform", target: "puerta", scale: [1, 1, 1.2] }, { op: "mesh.sphere", name: "pomo", radius: 0.03, at: [1.3, 0.9, 1] }, { op: "object.parent", target: "pomo", parent: "puerta" }, { op: "object.parent", target: "puerta", parent: "marco" }, { op: "object.transform", target: "marco", rotate: [0, 0, 40] }, { op: "anim.tween", target: "puerta", turn: 90, pivot: "left", start: 0, end: 1 }, { op: "anim.tween", target: "puerta", move: [0, 0, 0.3], start: 1, end: 2 })
  const times = [undefined, 0.3, 0.9, 1.7], before = times.map((t) => [spots(k, "puerta", t), spots(k, "pomo", t)])
  const r = run(k, { op: "object.pivot", target: "puerta", to: "left" }).results[0]
  times.forEach((t, i) => { alike(spots(k, "puerta", t), before[i][0], `la puerta en ${t}`, 1e-7); alike(spots(k, "pomo", t), before[i][1], `el pomo en ${t}`, 1e-7) })
  const W = worldMatrix(k.doc.state, get(k, "puerta"))
  r.pivot.forEach((x: number, i: number) => near(x, W[12 + i], 1e-3))
  // Y ahora gira sobre ese canto: el punto de la bisagra no se mueve
  run(k, { op: "object.transform", target: "puerta", rotate: [0, 0, 60] })
  r.pivot.forEach((x: number, i: number) => near(x, worldMatrix(k.doc.state, get(k, "puerta"))[12 + i], 1e-3))
  // Con otros ejes: los del mundo, y la pieza sigue inclinada
  const still = spots(k, "puerta")
  run(k, { op: "object.pivot", target: "puerta", to: [0, 0, 0], axes: [0, 0, 0] })
  alike(spots(k, "puerta"), still, "ejes nuevos", 1e-7)
  const now = worldMatrix(k.doc.state, get(k, "puerta"))
  m4.identity().forEach((x, i) => near(now[i], x, 1e-6, `eje ${i}`))
})

test("quien mira a un punto de la pieza, o la coge, lo sigue haciendo en el mismo sitio al cambiarle el punto de giro", () => {
  const k = fresh()
  run(k, { op: "mesh.box", name: "caja", size: [0.4, 0.4, 0.4], at: [2, 0, 1] }, { op: "object.transform", target: "caja", rotate: [0, 0, 30] }, { op: "anim.tween", target: "caja", move: [0, 1, 0], start: 0, end: 2 }, { op: "mesh.cylinder", name: "foco", radius: 0.1, radiusTop: 0, height: 0.3, at: [0, 0, 1] }, { op: "anim.tween", target: "foco", lookAt: { object: "caja", at: [0.2, 0.1, 0.2] }, start: 0, end: 2 })
  const times = [0.5, 1.5], before = times.map((t) => spots(k, "foco", t))
  run(k, { op: "object.pivot", target: "caja", to: "bottom-left" })
  times.forEach((t, i) => alike(spots(k, "foco", t), before[i], `hacia dónde mira en ${t}`, 1e-6))
})

test("a qué punto: centro, base, masas, lado, otro objeto; varios a la vez, grupos, y lo que no se puede", () => {
  const k = fresh()
  run(k, { op: "mesh.cylinder", name: "cono", radius: 0.5, radiusTop: 0, height: 1, segments: 64, at: [2, 0, 0.5] }, { op: "mesh.box", name: "a", size: 1, at: [5, 0, 0] }, { op: "mesh.box", name: "b", size: 2, at: [9, 0, 0] })
  const at = (id: string) => worldMatrix(k.doc.state, get(k, id)).slice(12, 15)
  const goes = (to: any, want: number[], id = "cono", tol = 1e-6) => { run(k, { op: "object.pivot", target: id, to }); at(id).forEach((x: number, i: number) => near(x, want[i], tol, JSON.stringify(to))) }
  goes("base", [2, 0, 0])
  goes("center", [2, 0, 0.5])
  goes("mass", [2, 0, 0.25])
  goes("top", [2, 0, 1])
  goes({ object: "a" }, [5, 0, 0])
  goes([1, 2, 3], [1, 2, 3])
  goes("world", [0, 0, 0])
  assert.equal(run(k, { op: "object.pivot", target: ["a", "b"], to: "bottom-left" }).results[0].objects.length, 2)
  assert.deepEqual([at("a"), at("b")], [[4.5, 0, -0.5], [8, 0, -1]])
  // Un grupo: lo que cuelga de él no se mueve
  run(k, { op: "object.empty", name: "g", at: [0, 0, 0], children: ["a", "b"] })
  const was = spots(k, "b")
  goes([7, 0, 0], [7, 0, 0], "g")
  alike(spots(k, "b"), was, "cuelga del grupo")
  run(k, { op: "light.create", name: "luz", type: "point", at: [0, 0, 3] })
  fails(k, { op: "object.pivot", target: "luz", to: "center" }, /es una luz/)
  fails(k, { op: "object.pivot", target: "a", to: "lefft" }, /left/)
})

test("el punto de giro de una curva: no se mueve ni ella ni lo que va por ella", () => {
  const k = fresh()
  run(k, { op: "curve.create", name: "guia", points: [[0, 0, 0], [1, 0, 0], [1, 2, 0.5]], bend: 0.1, at: [1, 1, 1] }, { op: "object.transform", target: "guia", rotate: [10, 20, 30] }, { op: "mesh.tube", name: "cable", path: { curve: "guia" }, radius: 0.02 }, { op: "mesh.box", name: "eslabon", size: 0.05 }, { op: "modifier.add", target: "eslabon", type: "array", along: "guia", count: 5 })
  const route = (): number[][] => k.doc.state.objects.get("guia") && worldCurve(k.doc.state, get(k, "guia")).route.points.map((p: any) => [...p]), before = [route(), spots(k, "cable"), spots(k, "eslabon")], same = (a: number[][], b: number[][], what: string) => a.forEach((p, i) => p.forEach((x, j) => near(x, b[i][j], 1e-7, what)))
  for (const op of [{ to: "center" }, { to: "mass" }, { to: "base", axes: [0, 0, 0] }, { to: [3, 0, 0] }]) {
    const r = run(k, { op: "object.pivot", target: "guia", ...op }).results[0], W = worldMatrix(k.doc.state, get(k, "guia"))
    r.pivot.forEach((x: number, i: number) => near(x, W[12 + i], 1e-3, JSON.stringify(op)))
    same(route(), before[0], "la curva")
    alike(spots(k, "cable"), before[1], "el cable", 1e-6)
    alike(spots(k, "eslabon"), before[2], "los eslabones", 1e-6)
  }
})
