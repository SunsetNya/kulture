// Caídas que quedan grabadas: lo que cae en la escena es lo que se simuló, en pocas claves, y sigue siéndolo si después se cuelga de otro
// sitio, se copia en espejo o se guarda. Lo que alguien suelta de la mano sale con la velocidad que llevaba.

import { test } from "node:test"
import assert from "./asegura.ts"
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import type { Kulture } from "../src/engine.ts"
import { type Obj, type State, evaluatedMesh, isShown, worldBox, worldMatrix } from "../src/core/doc.ts"
import { fallAt } from "../src/core/motion.ts"
import { stateAtTime, timeLength } from "../src/core/time.ts"
import { type Vec3, m4 } from "../src/math/vec.ts"
import { box, uvSphere } from "../src/mesh/primitives.ts"
import { Recorder } from "../src/physics/record.ts"
import { shapeOf } from "../src/physics/shape.ts"
import { World } from "../src/physics/world.ts"
import { fresh, ok } from "./ayuda.ts"

const run = (k: Kulture, ...ops: object[]) => ok(k.do({ ops } as any))
const obj = (k: Kulture, id: string): Obj => k.doc.state.objects.get(id)!
const at = (k: Kulture, t: number): State => stateAtTime(k.doc.state, t)
const near = (a: number, b: number, eps: number, what = "") => assert.ok(Math.abs(a - b) <= eps, `${what}: ${a} y ${b}`)
const center = (s: State, id: string): Vec3 => m4.point(worldMatrix(s, s.objects.get(id)!), [0, 0, 0])
const points = (s: State, id: string): Vec3[] => { const o = s.objects.get(id)!, W = worldMatrix(s, o), m = evaluatedMesh(o); return Array.from({ length: m.nv }, (_, v) => m4.point(W, m.vert(v))) }
const apart = (a: Vec3[], b: Vec3[]): number => Math.max(...a.map((p, i) => Math.hypot(p[0] - b[i][0], p[1] - b[i][1], p[2] - b[i][2])))

test("lo grabado es lo simulado, con pocas claves y sin apartarse más de lo que se nota", () => {
  // Una caja que rueda y choca, apuntada aquí paso a paso por otro lado
  const w = new World({ capacity: 2, friction: 0.5, bounce: 0.2 }), solid = (size: Vec3, z: number) => shapeOf([{ mesh: box(size), world: m4.translation([0, 0, z]) }])!
  w.add({ shape: solid([10, 10, 1], 0), at: [0, 0, -0.5], fixed: true })
  const i = w.add({ shape: solid([0.3, 0.2, 0.1], 0), at: [0, 0, 1], q: [0.2, 0.1, 0, Math.sqrt(0.95)], v: [1, 0.3, 0], w: [3, 9, 1] }), rec = new Recorder(w), own = w.watch!, raw: number[][] = [[0, ...w.X.slice(i * 3, i * 3 + 3), ...w.Q.slice(i * 4, i * 4 + 4)]]
  rec.begin(i)
  w.watch = () => { own(); raw.push([w.time, ...w.X.slice(i * 3, i * 3 + 3), ...w.Q.slice(i * 4, i * 4 + 4)]) }
  w.settle(8)
  w.finish(4)
  const { from, to, path } = rec.path(i), size = w.size[i], tol = 0.003 * size
  assert.equal(from, 0)
  assert.ok(to < w.time - 0.4, "acaba cuando deja de moverse, no cuando se comprueba")
  assert.ok(raw.length > 150 && path.t.length < raw.length / 5, `${path.t.length} claves de ${raw.length}`)
  let far = 0, turned = 0
  for (const [t, x, y, z, ...q] of raw) {
    const now = fallAt({ about: [0, 0, 0], ...path }, t), dot = Math.abs(now.turn.reduce((s, v, c) => s + v * q[c], 0))
    far = Math.max(far, Math.hypot(now.at[0] - x, now.at[1] - y, now.at[2] - z))
    turned = Math.max(turned, 2 * Math.acos(Math.min(1, dot)))
  }
  assert.ok(far < 1.5 * tol, `se aparta ${far} de ${tol}`)
  assert.ok(turned < 0.006, `gira ${turned} de más`)
  // Acaba justo donde queda, ya pulido
  near(path.at.at(-1)![2], w.X[i * 3 + 2], 1e-12)
})

test("lo que se va a ver cae y bota como de verdad, también lo pequeño y desde alto", () => {
  for (const [r, h] of [[0.02, 0.5], [0.02, 8], [0.06, 2], [0.2, 8]]) {
    const w = new World({ capacity: 2, bounce: 0.7, film: true }), i = (w.add({ shape: shapeOf([{ mesh: box([20, 20, 1]), world: m4.identity() }])!, at: [0, 0, -0.5], fixed: true }), w.add({ shape: shapeOf([{ mesh: uvSphere(r, 16, 12), world: m4.identity() }])!, at: [0, 0, r + h] })), rec = new Recorder(w)
    rec.begin(i)
    let hit = 0, top = 0
    const raw: number[][] = [[0, r + h]]
    while (w.time < 6 && !(hit && w.V[i * 3 + 2] < 0)) { w.step(); raw.push([w.time, w.X[i * 3 + 2]]); if (!hit && w.V[i * 3 + 2] > 0) hit = w.time; if (hit) top = Math.max(top, w.X[i * 3 + 2] - r) }
    const fall = Math.sqrt((2 * h) / 9.81), { path } = rec.path(i)
    // Tampoco al chocar se aparta de lo simulado
    for (const [t, z] of raw) near(fallAt({ about: [0, 0, 0], ...path }, t).at[2], z, 0.0032 * w.size[i] + 2e-5, `r ${r}, de ${h} m, a los ${t.toFixed(3)} s`)
    near(hit, fall, 0.01 + 0.01 * fall, `r ${r}, de ${h} m: cuándo llega`)
    near(top / h, 0.49, 0.03, `r ${r}, de ${h} m: lo que bota`)
    // Solo sube y baja: un vuelo, una curva
    assert.ok(path.t.length < 9, `${path.t.length} claves`)
    near(fallAt({ about: [0, 0, 0], ...path }, fall / 2).at[2], r + h - h / 4, 0.004 * h, "a medio vuelo")
  }
})

test("object.drop { record } se ve caer: un vuelo es una parábola, y en el documento sigue arriba", async () => {
  const k = fresh()
  run(k, { op: "mesh.box", name: "mesa", size: [2, 2, 0.05], at: [0, 0, 0.7] }, { op: "mesh.sphere", name: "pelota", radius: 0.06, at: [-0.4, 0, 1.4] })
  const r = run(k, { op: "object.drop", target: "pelota", bounce: 0.7, push: [0.8, 0, 0], start: 0.5 }).results[0], m = obj(k, "pelota").motion!.moves![0]
  assert.deepEqual([r.name, r.start, r.still, r.pieces[0].on, r.pieces[0].stops], ["caer", 0.5, true, ["mesa"], r.end])
  assert.deepEqual(obj(k, "pelota").t, [-0.4, 0, 1.4])
  assert.deepEqual(center(at(k, 0.5), "pelota"), [-0.4, 0, 1.4])
  // Hasta el primer bote: 0,615 m de caída libre
  const hit = Math.sqrt((2 * (1.4 - 0.06 - 0.725)) / 9.81)
  for (const t of [0.1, 0.2, 0.3]) { const p = center(at(k, 0.5 + t), "pelota"); near(p[2], 1.4 - 4.905 * t * t, 3e-3, "cae"), near(p[0], -0.4 + 0.8 * t, 6e-3, "avanza") }
  near(m.fall!.t[1], hit, 0.03, "la segunda clave es el golpe")
  assert.ok(m.fall!.t.length < 40, `${m.fall!.t.length} claves`)
  const top = Math.max(...Array.from({ length: 40 }, (_, i) => center(at(k, 0.5 + hit + 0.02 + i * 0.01), "pelota")[2]))
  near(top - 0.785, 0.49 * 0.615, 0.05, "bota la mitad: 0,7 al cuadrado")
  // Nunca se mete en la mesa, y acaba apoyada
  for (let t = 0.5; t < r.end + 0.2; t += 0.013) assert.ok(worldBox(at(k, t), at(k, t).objects.get("pelota")!).min[2] > 0.7235, `a los ${t.toFixed(2)} s`)
  near(worldBox(at(k, 60), at(k, 60).objects.get("pelota")!).min[2], 0.725, 5e-4, "apoyada")
  assert.match(JSON.stringify(k.ask({ what: "motion", id: "pelota" })), /cae y acaba a/)
  // Repetir el nombre la cambia; guardar y abrir la conserva; una estropeada no se abre
  run(k, { op: "object.drop", target: "pelota", start: 1 })
  assert.deepEqual(obj(k, "pelota").motion!.moves!.map((x) => [x.name, x.start]), [["caer", 1]])
  const before = [1.1, 1.3, 2].map((t) => center(at(k, t), "pelota"))
  k.io({ action: "save", file: "cae" } as any)
  k.io({ action: "open", file: "cae.kulture.json" } as any)
  assert.deepEqual([1.1, 1.3, 2].map((t) => center(at(k, t), "pelota")), before)
  const file = join(k.root, "proyectos", "cae.kulture.json"), json = JSON.parse(readFileSync(file, "utf8"))
  json.objects.find((o: any) => o.id === "pelota").motion.moves[0].fall.turn.pop()
  writeFileSync(file, JSON.stringify(json))
  assert.throws(() => k.io({ action: "open", file: "cae.kulture.json" } as any), /movimiento de .*pelota.* está estropeado/)
})

test("la caída va con el objeto: colgado de otro, horneado, en espejo o movido de sitio", () => {
  const k = fresh()
  run(k, { op: "mesh.box", name: "teja", size: [0.3, 0.2, 0.05], at: [0, 0, 1] }, { op: "object.transform", target: "teja", rotate: [20, 35, 10], scale: 1.4 }, { op: "object.drop", target: "teja", push: [0.5, 0.2, 0], spin: [0, 200, 60], record: true })
  const T = [0.15, 0.4, 0.6, 5], was = T.map((t) => points(at(k, t), "teja")), same = (what: string) => T.forEach((t, i) => assert.ok(apart(points(at(k, t), "teja"), was[i]) < 1e-5, `${what} a los ${t} s`))
  // En espejo hace lo mismo al otro lado
  run(k, { op: "object.duplicate", target: "teja", name: "reflejo", mirror: "x" })
  T.forEach((t, i) => { const p = points(at(k, t), "reflejo"), mirror = was[i].map(([x, y, z]) => [-x, y, z] as Vec3); assert.ok(Math.max(...mirror.map((q) => Math.min(...p.map((v) => Math.hypot(v[0] - q[0], v[1] - q[1], v[2] - q[2]))))) < 1e-5, `el reflejo a los ${t} s`) })
  run(k, { op: "object.empty", name: "grupo", at: [2, 1, 0] }, { op: "object.transform", target: "grupo", scale: 2, rotate: [0, 0, 50] }, { op: "object.parent", target: "teja", parent: "grupo" })
  same("colgada de un grupo girado y agrandado")
  run(k, { op: "object.apply", target: "teja" })
  same("con su giro y su tamaño dentro de la malla")
  // Movida en el documento, cae igual desde el sitio nuevo
  run(k, { op: "object.parent", target: "teja", parent: null }, { op: "object.transform", target: "teja", move: [3, 0, 0] })
  T.forEach((t, i) => assert.ok(apart(points(at(k, t), "teja"), was[i].map(([x, y, z]) => [x + 3, y, z])) < 1e-5))
})

test("lo que alguien lleva se suelta cuando se dice y sale con su velocidad", () => {
  const k = fresh()
  run(k, { op: "mesh.box", name: "bandeja", size: [0.4, 0.3, 0.02], at: [0, 0, 1] }, { op: "mesh.box", name: "vaso", size: 0.08, at: [0, 0, 1.05] }, { op: "anim.hold", target: "vaso", by: "bandeja" }, { op: "anim.tween", target: "bandeja", move: [4, 0, 0], end: 2, ease: "linear" })
  const why = k.do({ ops: [{ op: "object.drop", target: "vaso", record: true }] } as any) as any
  assert.match(why.error.message, /va cogido de "bandeja" y nadie lo suelta/)
  const busy = k.do({ ops: [{ op: "object.drop", target: "bandeja", start: 1 }] } as any) as any
  assert.match(busy.error.message, /aún se está moviendo.*dura hasta el 2/)
  assert.equal(busy.error.example.start, 2)
  const r = run(k, { op: "object.drop", target: "vaso", start: 1 }), v = (t: number) => (center(at(k, t + 0.01), "vaso")[0] - center(at(k, t), "vaso")[0]) / 0.01
  near(v(0.95), 2, 1e-6, "en la bandeja"), near(v(1.02), 2, 0.05, "recién suelto")
  near(center(at(k, 1.2), "vaso")[2], 1.05 - 4.905 * 0.04, 5e-3, "la bandeja, que lo llevaba, no lo para")
  assert.ok(center(at(k, 9), "vaso")[2] < 0.1 && center(at(k, 9), "vaso")[0] > 2.5, "y acaba en el suelo, más adelante")
  near(center(at(k, 9), "bandeja")[0], 4, 1e-9)
  assert.equal(r.results[0].start, 1)
  assert.equal(obj(k, "vaso").motion!.moves!.find((m) => m.held)!.end, 1)
})

test("una mano que suelta algo vuelve a lo suyo", () => {
  const k = fresh(), bones = [{ name: "a", parent: null, head: [0, 0, 1.2], tail: [0.3, 0, 1.2] }, { name: "b", parent: "a", head: [0.3, 0, 1.2], tail: [0.6, 0, 1.2] }]
  run(k, { op: "rig.create", name: "brazo", bones }, { op: "mesh.box", name: "llave", size: 0.05, at: [0.4, -0.3, 1.2] }, { op: "anim.pose", target: "brazo", bones: { b: { reach: "llave" } }, start: 0, end: 0.5 }, { op: "object.drop", target: "llave", start: 1 })
  const last = obj(k, "brazo").motion!.moves!.filter((m) => m.bone === "b").at(-1)!
  assert.deepEqual([last.goal, last.start], [null, 1])
  assert.ok(center(at(k, 3), "llave")[2] < 0.03)
})

test("object.pile { record }: van apareciendo al echarlas, de una en una, y acaban dentro", () => {
  const k = fresh()
  run(k, { op: "mesh.lathe", name: "frutero", profile: [[0, 0], [0.12, 0], [0.18, 0.08], [0.2, 0.12], [0.19, 0.12], [0.17, 0.085], [0.11, 0.015], [0, 0.015]], at: [0, 0, 0] }, { op: "mesh.sphere", name: "bola", radius: 0.035, at: [1, 0, 0.035] })
  const r = run(k, { op: "object.pile", source: "bola", count: 9, into: "frutero", name: "bolas", record: true, start: 2 }).results[0], ids = [...k.doc.state.objects.values()].filter((o) => o.parent === "bolas").map((o) => o.id), shown = (t: number) => ids.filter((id) => isShown(at(k, t), at(k, t).objects.get(id)!)).length
  assert.deepEqual([r.copies, r.start, ids.length], [9, 2, 9])
  assert.match(r.note, /look \{ time/)
  assert.ok(ids.every((id) => !obj(k, id).visible) && shown(1.9) === 0, "antes no hay ninguna")
  const starts = ids.map((id) => obj(k, id).motion!.moves![0].start).sort((a, b) => a - b)
  assert.ok(starts.every((t, i) => !i || t - starts[i - 1] > 0.04), "una detrás de otra")
  assert.ok(shown(starts[4] + 0.01) >= 5 && shown(starts[4] + 0.01) < 9)
  assert.equal(shown(r.end), 9)
  const end = at(k, timeLength(k.doc.state) + 1)
  for (const id of ids) { const p = center(end, id); assert.ok(Math.hypot(p[0], p[1]) < 0.2 && p[2] > 0.01 && p[2] < 0.25, `${id} en ${p}`) }
  for (const a of ids) for (const b of ids) if (a < b) { const p = center(end, a), q = center(end, b); assert.ok(Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) > 0.0685, `${a} y ${b} no se meten una en otra`) }
  assert.ok(ids.every((id) => obj(k, id).t[2] < 0.5), "se echan desde cerca, no cada vez más arriba")
  // Recién echadas tampoco salen unas dentro de otras
  for (const t of starts) { const s = at(k, t + 0.005), on = ids.filter((id) => isShown(s, s.objects.get(id)!)); for (const a of on) for (const b of on) if (a < b) { const p = center(s, a), q = center(s, b); assert.ok(Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) > 0.066, `${a} y ${b} a los ${t.toFixed(2)} s`) } }
  assert.deepEqual((k.ask({ what: "motion" }) as any).problems, [], "un choque no es atravesarse")
  // Echadas todas en el mismo punto, cada una espera a que haya sitio
  run(k, { op: "mesh.box", name: "viga", size: [0.1, 0.1, 0.3], at: [5, 0, 0.15] }, { op: "object.pile", source: "viga", count: 7, at: [6, 0], radius: 0.001, turn: "none", name: "vigas", record: true })
  const beams = [...k.doc.state.objects.values()].filter((o) => o.parent === "vigas").map((o) => o.id)
  for (const a of beams) { const s = at(k, obj(k, a).motion!.moves![0].start + 1e-3), A = worldBox(s, s.objects.get(a)!); for (const b of beams) if (b !== a && isShown(s, s.objects.get(b)!)) { const B = worldBox(s, s.objects.get(b)!); assert.ok([0, 1, 2].some((c) => A.min[c] > B.max[c] - 5e-3 || B.min[c] > A.max[c] - 5e-3), `${a} no sale dentro de ${b}`) } }
  // En pila, igual
  run(k, { op: "mesh.box", name: "libro", size: [0.15, 0.2, 0.03], at: [2, 0, 0.015] })
  const p = run(k, { op: "object.pile", source: "libro", count: 4, at: [3, 0], arrange: "stack", record: true }).results[0], high = [...k.doc.state.objects.values()].filter((o) => o.parent === p.id).map((o) => center(at(k, p.end + 0.01), o.id)[2])
  high.sort((a, b) => a - b).forEach((z, i) => near(z, 0.015 + 0.03 * i, 1e-3, `el libro ${i + 1}`))
})
