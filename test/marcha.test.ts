// Telas en marcha: una prenda que se simula mientras se mueve lo que toca y lo que la sujeta, se guarda entera y se ve igual en cualquier instante. Y lo que se le cose encima.

import { after, test } from "node:test"
import assert from "./asegura.ts"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Kulture } from "../src/engine.ts"
import { type Obj, evaluatedMesh, weightOf, worldMatrix } from "../src/core/doc.ts"
import { filmOf } from "../src/core/film.ts"
import { nowIn, packedTake, takeAt, takeOf, turnTake, unpackedTake } from "../src/core/take.ts"
import { stateAtTime, timeLength } from "../src/core/time.ts"
import { buildCollider, contactsOf, movingCollider, DEPTH, WHICH, drift } from "../src/cloth/collider.ts"
import { type Vec3, m4, v3 } from "../src/math/vec.ts"
import { box } from "../src/mesh/primitives.ts"

const engines: Kulture[] = [], homes: string[] = []
const fresh = (): any => { const home = mkdtempSync(join(tmpdir(), "kulture-")), k = new Kulture(home); engines.push(k); homes.push(home); return k }
after(async () => { for (const k of engines) await k.close() })
const run = (k: any, script: string): any => { const r = k.do({ script }); assert.ok(r.ok, JSON.stringify(r.error)); return r }
/** Los vértices de algo en el mundo, en un segundo de la escena. */
const there = (k: any, id: string, t: number): Vec3[] => { const s = stateAtTime(k.doc.state, t), o = s.objects.get(id) as Obj, m = evaluatedMesh(o), W = worldMatrix(s, o); return Array.from({ length: m.nv }, (_, v) => m4.point(W, m.vert(v))) }

/** Un brazo de dos huesos que se dobla por el codo mientras se lo llevan un metro, con una manga suelta alrededor. */
const ARM = `
const aro = (x, r, n = 16) => range(n).map((i) => [x, cos(TAU * i / n) * r, sin(TAU * i / n) * r])
object.empty("mano", { at: [0, 0, 1] })
rig.create({ name: "huesos", bones: [{ name: "ante", head: [0, 0, 1], tail: [0.3, 0, 1] }, { name: "sup", parent: "ante", head: [0.3, 0, 1], tail: [0.6, 0, 1] }], limits: false })
object.parent({ target: "huesos", parent: "mano" })
mesh.build("carne", { rows: range(25).map((i) => aro(-0.02 + 0.65 * i / 24, 0.05)), loop: true, caps: true, at: [0, 0, 1] })
rig.bind({ target: "carne", rig: "huesos" })
mesh.build("manga", { rows: range(31).map((i) => aro(0.02 + 0.56 * i / 30, 0.068)), loop: true, at: [0, 0, 1] })
rig.bind({ target: "manga", rig: "huesos", like: "carne" })
anim.create("huesos", { name: "dobla", duration: 1, loop: false })
for (const [t, g] of [[0, 0], [0.5, 60], [1, 60]]) { rig.pose("huesos", { reset: true, bones: { sup: { rotate: [0, 0, g] } }, limits: false }); anim.key("huesos", { clip: "dobla", time: t, ease: "linear" }) }
rig.pose("huesos", { reset: true, bones: {}, limits: false })
anim.keys("mano", { clip: "va", duration: 1, keys: [{ time: 0, position: [0, 0, 1], ease: "linear" }, { time: 0.4, position: [0, 1, 1], ease: "linear" }, { time: 1, position: [0, 1, 1], ease: "linear" }] })
`
const SLEEVE = `cloth.simulate({ target: "manga", record: true, moving: true, start: 0, seconds: 0.8, warm: 0.2, against: ["carne"], detail: 0.014, fabric: "canvas", hold: 5, slack: 1.03, pin: [{ where: "x < 0.03", on: { on: "huesos", bone: "ante" } }, { where: "x > 0.57", on: { on: "huesos", bone: "sup" } }] })`

test("una manga sigue al brazo que se dobla y se aleja, sin que el brazo la atraviese, y donde se sujeta va clavada a su hueso", () => {
  const k = fresh()
  run(k, ARM)
  const before = there(k, "manga", 0).map((p, v) => [v, p] as const).filter(([, p]) => p[0] < 0.025).map(([v]) => v)
  run(k, SLEEVE)
  const o = k.doc.state.objects.get("manga") as Obj
  assert.ok(!o.skin && o.morphs?.take, "la tela ya no va con los huesos: va con su toma")
  assert.equal(o.morphs!.take!.frames.length, 49)
  for (const t of [0, 0.2, 0.4, 0.55, 0.8]) {
    const s = stateAtTime(k.doc.state, t), arm = s.objects.get("carne") as Obj, walls = buildCollider([{ mesh: evaluatedMesh(arm), world: worldMatrix(s, arm) }])!, out = new Float64Array(18), P = there(k, "manga", t)
    let deep = 0
    for (const p of P) if (contactsOf(walls, p[0], p[1], p[2], 0.03, out, 0) && DEPTH[0] < -0.002) deep++
    assert.ok(deep < P.length * 0.01, `a los ${t} s, ${deep} de ${P.length} puntos están dentro del brazo`)
    // El primer aro, donde lo lleva el hueso: el brazo no gira, así que es el de reposo movido
    const y = Math.min(1, t / 0.4)
    for (const v of before) assert.ok(Math.abs(P[v][1] - (Math.cos((2 * Math.PI * (v % 16)) / 16) * 0.068 + y)) < 0.002 && Math.abs(P[v][0] - 0.02) < 0.002, `el puño va clavado (${P[v]})`)
  }
  // Y no va como un palo: al frenar en seco, la tela sigue un poco
  const still = there(k, "manga", 0.4), later = there(k, "manga", 0.45), moved = Math.max(...still.map((p, v) => v3.dist(p, later[v])))
  assert.ok(moved > 0.004, `al parar de golpe la tela aún se mueve ${moved} m`)
})

test("deja dichos los lomos y los hondos de los pliegues, y lo que se le cose va con ella", () => {
  const k = fresh()
  run(k, ARM)
  run(k, SLEEVE)
  const marks = (k.doc.state.objects.get("manga") as Obj).marks!.of
  assert.ok(Math.max(...marks.filo) > 0.05 && Math.max(...marks.hondo) > 0.03 && marks.filo.every((v, i) => !(v > 0.02 && marks.hondo[i] > 0.02)), `cada punto es lomo u hondo, no las dos cosas (${Math.max(...marks.filo)}, ${Math.max(...marks.hondo)})`)
  const p = there(k, "manga", 0), spot = p.reduce((a, b) => (Math.abs(b[0] - 0.4) + Math.max(0, 1 - b[2]) < Math.abs(a[0] - 0.4) + Math.max(0, 1 - a[2]) ? b : a))
  run(k, `mesh.cylinder("boton", { radius: 0.006, height: 0.003, at: [${spot}] }); cloth.attach({ target: "boton", to: "manga" })`)
  let far = 0
  for (const t of [0, 0.25, 0.5, 0.8]) { const c = there(k, "boton", t).reduce((a, q) => v3.add(a, q), [0, 0, 0] as Vec3).map((v) => v / there(k, "boton", t).length) as Vec3; far = Math.max(far, Math.min(...there(k, "manga", t).map((q) => v3.dist(q, c)))) }
  assert.ok(far < 0.008, `el botón sigue pegado a la tela (${far} m)`)
  const r = k.do({ ops: [{ op: "cloth.attach", target: "boton", to: "carne" }] })
  assert.ok(!r.ok && /en marcha/.test(r.error.message), "a lo que no es una tela en marcha no se cose nada")
})

test("lo que se pide mal se dice antes de simular", () => {
  const k = fresh()
  run(k, `mesh.plane("tela", { size: [0.4, 0.4], segments: 6, at: [0, 0, 1] })`)
  for (const [more, says] of [[{ moving: true }, /record/], [{ record: true, moving: true, loop: true }, /loop/], [{ record: true, moving: true, hold: 5 }, /vinculada/], [{ record: true, moving: true, pin: { where: "x > 0", on: { bone: "a" } } }, /`on|on`/], [{ record: true, pin: { where: "x > 0", on: "tela" } }, /moving/]] as const) {
    const r = k.do({ ops: [{ op: "cloth.simulate", target: "tela", ...more }] })
    assert.ok(!r.ok && says.test(`${r.error.message} ${r.error.path}`), `${JSON.stringify(more)}: ${r.error?.message}`)
  }
})

test("una toma se guarda en enteros, se interpola, gira con su malla, cuenta como tiempo de la escena y vuelve igual de un archivo", async () => {
  const frames = [0, 1, 2].map((i) => Float64Array.from([0, 0, 0, 1, 0, i * 0.5, 0, 1, 0])), take = takeOf(frames, 2, 10)
  assert.equal(nowIn(take, 0), 0); assert.equal(nowIn(take, 2.05), 0.5); assert.equal(nowIn(take, 9), 2)
  assert.ok(Math.abs(takeAt(take, 0.5)[5] - 0.25) < 1e-4)
  assert.ok(Math.abs(takeAt(turnTake(take, m4.translation([0, 0, 3])), 2)[5] - 4) < 1e-4)
  assert.deepEqual(unpackedTake(JSON.parse(JSON.stringify(packedTake(take))), 3)!.frames.map((f) => [...f]), take.frames.map((f) => [...f]))
  assert.equal(unpackedTake(packedTake(take), 4), null)
  const k = fresh()
  run(k, ARM)
  const light = weightOf(k.doc.state)
  run(k, SLEEVE)
  assert.ok(weightOf(k.doc.state) > light + 49 * 6 * 496, "lo que ocupa la toma se cuenta")
  assert.ok(timeLength(k.doc.state) >= 0.8)
  assert.ok(filmOf(k.doc.state)!.reels.some((r) => r.id === "manga" && r.what === "flow"), "el visor la pasa como una película")
  assert.ok(k.flowBuffer("manga", 0, k.doc.state.objects.get("manga")).length > 49 * 6 * 496)
  const was = there(k, "manga", 0.53)
  assert.ok(k.io({ action: "save", file: "brazo" }).ok)
  const other: any = new Kulture(homes[homes.length - 1]); engines.push(other)
  assert.ok(other.io({ action: "open", file: "brazo" }).ok)
  assert.ok(there(other, "manga", 0.53).every((p, v) => v3.dist(p, was[v]) < 1e-6), "recién abierta está igual")
  const glb = other.io({ action: "export", file: "brazo.glb" })
  assert.ok(glb.ok && JSON.stringify(glb).includes("va quieta"), "y al exportar se avisa de lo que no cabe")
})

test("contra lo que se mueve: el árbol sigue a los triángulos y cada contacto sabe hacia dónde va lo que toca", () => {
  const cube = box([0.2, 0.2, 0.2]), walls = movingCollider((f) => [{ mesh: cube, world: m4.translation([f * 0.05, 0, 0]) }])!, out = new Float64Array(18), d = new Float32Array(3)
  assert.ok(Math.abs(walls.reach - 0.05) < 1e-9)
  for (let i = 0; i < 6; i++) walls.step()
  assert.equal(contactsOf(walls.now, 0, 0, 0.11, 0.05, out, 0), 0, "donde estaba ya no hay nada")
  assert.ok(contactsOf(walls.now, 0.3, 0, 0.11, 0.05, out, 0) >= 1)
  assert.ok(Math.abs(DEPTH[0] - 0.01) < 1e-6)
  drift(walls, WHICH[0], out[0], out[1], out[2], d, 0, 1)
  assert.ok(Math.abs(d[0] - 0.05) < 1e-6 && Math.abs(d[1]) < 1e-6 && Math.abs(d[2]) < 1e-6)
})
