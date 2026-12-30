// La memoria del historial: deshacer devuelve cada malla igual hasta el último bit, retocar una malla grande no deja cálculos viejos y, si no cabe, se olvida lo más antiguo.
import { test } from "node:test"
import assert from "./asegura.ts"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setFlagsFromString } from "node:v8"
import { runInNewContext } from "node:vm"
import { Kulture } from "../src/engine.ts"
import { Document } from "../src/core/doc.ts"
import { woken } from "../src/core/attic.ts"
import { type PolyMesh, trianglesOf } from "../src/mesh/mesh.ts"
import { inShared } from "../src/core/share.ts"
import { ownSteps } from "../src/core/team.ts"

const run = (k: Kulture, ...ops: object[]): any => { const r = k.do({ ops } as any) as any; assert.ok(r.ok !== false, JSON.stringify(r.error)); return r }
const big = (resolution = 60) => { const k = new Kulture(mkdtempSync(join(tmpdir(), "kulture-"))); run(k, { op: "clay.create", name: "a", resolution, blend: 0.02, parts: [{ name: "b", shape: "sphere", at: [0, 0, 0.5], radius: 0.5 }, { name: "c", shape: "sphere", at: [0.3, 0, 0.9], radius: 0.2 }] }); return k }
const nudge = (k: Kulture) => run(k, { op: "clay.update", target: "a", part: "c", move: [0.004, 0, 0] })
setFlagsFromString("--expose-gc")
const gc = runInNewContext("gc") as () => void, turn = () => new Promise((r) => setImmediate(r))
/** Tira lo que no usa nadie. Hace falta un turno entre medias: hasta entonces lo recién leído cuenta como usado. */
const sweep = async () => { await turn(); gc(); await turn(); gc() }
const mesh = (k: Kulture) => k.doc.state.objects.get("a")!.mesh!
const bytes = (m: PolyMesh) => m.lists().reduce((n, l) => n + l.byteLength, 0)

test("deshacer devuelve la malla igual hasta el último bit, y rehacer también", async () => {
  const k = big(), was = mesh(k), P = was.P.slice(), FV = was.FV.slice(), edges = [...was.edges().keys()].slice(0, 50), volume = was.volume(), tris = trianglesOf(was)
  assert.ok(bytes(was) < (P.length + FV.length) * 8, `los índices van en cuatro bytes: ${bytes(was)}`)
  assert.equal(trianglesOf(was), tris, "mientras está en la escena, lo calculado se guarda")
  nudge(k)
  assert.notEqual(trianglesOf(was), tris, "al salir de ella se suelta")
  const now = mesh(k), then = now.P.slice()
  await sweep()
  k.history({ action: "undo" })
  assert.equal(mesh(k), was, "es la misma malla, no otra")
  assert.deepEqual(was.P, P)
  assert.deepEqual(was.FV, FV)
  assert.ok(was.P instanceof Float64Array && was.FV instanceof Int32Array && was.P.buffer instanceof SharedArrayBuffer, "en memoria que ven todos los hilos")
  assert.deepEqual([...was.edges().keys()].slice(0, 50), edges)
  assert.equal(was.volume(), volume)
  k.history({ action: "redo" })
  assert.deepEqual(mesh(k).P, then)
})

test("dos mallas que comparten una lista la siguen compartiendo al volver", () => {
  const k = big()
  run(k, { op: "clay.bake", target: "a" })
  const one = mesh(k)
  run(k, { op: "mesh.deform", target: "a", kind: "inflate", amount: 0.01 })
  const two = mesh(k)
  assert.equal(one.FV, two.FV, "inflar solo mueve los puntos: las caras no se guardan dos veces")
  assert.notEqual(one.P, two.P)
  run(k, { op: "object.delete", target: "a" })
  assert.equal(one.FV, two.FV)
  // Lo que se calcula de una del desván porque alguien la mira dura solo hasta el paso siguiente
  const tris = trianglesOf(one)
  assert.ok(woken.has(one) && trianglesOf(one) === tris)
  run(k, { op: "mesh.box", name: "x" })
  assert.ok(!woken.has(one) && trianglesOf(one) !== tris, "vuelve a soltarse")
})

test("retocar una malla grande no deja nada pegado a las versiones viejas", async () => {
  const k = big(130), used = async () => { await sweep(); const m = process.memoryUsage(); return m.heapUsed + m.external }
  const step = async () => { nudge(k); await k.look({ size: 128 } as any); k.ask({ what: "health", object: "a" } as any); mesh(k).edges() }
  for (let i = 0; i < 2; i++) await step()
  const from = await used(), faces = mesh(k).nf
  for (let i = 0; i < 6; i++) await step()
  const each = ((await used()) - from) / 6 / faces
  // Una versión ocupa unos 40 bytes por cara; con sus aristas y sus triángulos eran más de 500
  assert.ok(each < 60, `${Math.round(each)} bytes por cara en cada retoque`)
})

test("dentro de una misma tarea, como un guion entero, las versiones que ya no usa nadie se sueltan", () => {
  // Nada de esperas: lo que se quede sujeto hasta el final de la tarea tiene que verse aquí
  const k = big(30), o = k.doc.state.objects.get("a")!, one = new Float64Array(3e5), held = (): number => { gc(); gc(); return process.memoryUsage().arrayBuffers }
  let now: unknown
  const pass = (n: number): void => { for (let i = 0; i < n; i++) now = inShared({ ...o, mesh: o.mesh!.withPositions(one.map((_, j) => i + j)) }) }
  pass(2)
  const from = held()
  pass(30)
  const left = (held() - from) / one.byteLength
  assert.ok(left < 8, `de 30 versiones siguen vivas unas ${Math.round(left)}`)
  assert.ok(now)
})

test("marcar muchos dibujos en una pieza dentro de un guion no deja viva la pieza de cada paso", () => {
  const k = new Kulture(mkdtempSync(join(tmpdir(), "kulture-")))
  run(k, { op: "mesh.sphere", name: "bola", radius: 1, segments: 260, rings: 130 })
  const { mesh } = k.doc.state.objects.get("bola")!, held = (): number => { gc(); gc(); return process.memoryUsage().arrayBuffers }, live: number[] = [], from = held()
  // Los pasos se cuentan de 24 en 24. Lo que queda vivo sube y baja (de 28 a 77 piezas, según cuándo se recoja), pero con tope: si se guardara la de cada paso serían 420
  const off = k.on((e: any) => { if (e.type === "op") live.push(held()) })
  const r = k.do({ script: 'for (const i of range(48)) mesh.imprint("bola", { outline: { circle: 0.02 }, at: [0.9 * cos(rad(i * 7)), 0.9 * sin(rad(i * 7)), 0.2], facing: [cos(rad(i * 7)), sin(rad(i * 7)), 0], tag: "m" + i })' }) as any
  off()
  assert.ok(r.ok, JSON.stringify(r.error))
  assert.equal(live.length, 2)
  const left = (Math.max(...live) - from) / bytes(mesh!)
  assert.ok(left < 130, `con 48 dibujos quedan vivas unas ${Math.round(left)} piezas`)
})

test("si el historial no cabe se olvida lo más viejo, y se dice", () => {
  const room = Document.room
  try {
    const k = big()
    run(k, { op: "mesh.box", name: "caja" })
    k.history({ action: "checkpoint", name: "inicio" })
    const first = mesh(k), P = first.P.slice()
    nudge(k)
    Document.room = bytes(first) * 5
    for (let i = 0; i < 12; i++) nudge(k)
    const list = k.history({ action: "list" }) as any
    assert.ok(list.forgotten > 4 && k.doc.history.length < 10 && k.doc.history.length >= 4, JSON.stringify({ forgotten: list.forgotten, left: k.doc.history.length }))
    assert.equal(k.doc.history[k.doc.cursor].state, k.doc.state)
    // Los que quedan se deshacen, de uno en uno, hasta donde se puede
    const steps = k.doc.history.length - 1
    for (let i = 0; i < steps; i++) assert.ok((k.history({ action: "undo" }) as any).ok)
    assert.throws(() => k.history({ action: "undo" }), /deshacer/)
    assert.throws(() => k.history({ action: "goto", seq: 2 }), (e: any) => /olvidado/.test(e.details.hint))
    // Y el punto de control sigue valiendo
    k.history({ action: "restore", name: "inicio" })
    assert.deepEqual(mesh(k).P, P)
  } finally {
    Document.room = room
  }
})

test("con un paso ya olvidado, no se ofrece rehacerlo", () => {
  const room = Document.room
  try {
    const k = big(), as = (agent: string, ...ops: object[]) => { const r = k.do({ agent, ops } as any) as any; assert.ok(r.ok !== false, JSON.stringify(r.error)) }
    as("ana", { op: "mesh.box", name: "de-ana", at: [2, 0, 0] })
    nudge(k)
    as("luis", { op: "mesh.box", name: "de-luis", at: [3, 0, 0] })
    k.history({ agent: "ana", action: "undo" })
    assert.ok(!k.doc.state.objects.has("de-ana") && k.doc.state.objects.has("de-luis"))
    assert.equal(ownSteps(k.doc, "ana").canRedo, true)
    // Cabe una versión de la malla y no dos: se olvida el paso de ana, pero no que lo deshizo
    Document.room = bytes(k.doc.history[1].state.objects.get("a")!.mesh!) * 1.6
    nudge(k)
    assert.deepEqual(k.doc.history.filter((h) => h.agent === "ana").map((h) => h.undoes !== undefined), [true])
    assert.equal(ownSteps(k.doc, "ana").canRedo, false)
    assert.throws(() => k.history({ agent: "ana", action: "redo" }), /rehacer/)
  } finally {
    Document.room = room
  }
})
