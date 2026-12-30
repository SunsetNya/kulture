// Colecciones: un objeto en varias, elegirlas en cualquier orden, encenderlas y apagarlas, y que duren.

import { after, test } from "node:test"
import assert from "./asegura.ts"
import { mkdirSync, mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Kulture } from "../src/engine.ts"
import { isShown } from "../src/core/doc.ts"
import { shotOf } from "../src/core/collections.ts"

const engines: Kulture[] = [], root = mkdtempSync(join(tmpdir(), "kulture-col-"))
mkdirSync(join(root, "proyectos"), { recursive: true })
const fresh = (): any => { const k = new Kulture(root); engines.push(k); return k }
after(async () => { for (const k of engines) await k.close() })
const go = (k: any, ...ops: object[]): any => { const r = k.do({ ops }); assert.ok(r.ok, JSON.stringify(r.error)); return r.results }
const bad = (k: any, op: object): any => { const r = k.do({ ops: [op] }); assert.ok(!r.ok, JSON.stringify(r)); return r.error }
const seen = (k: any): string => [...k.doc.state.objects.values()].filter((o: any) => o.mesh && isShown(k.doc.state, o)).map((o: any) => o.id).sort().join(" ")
/** Una mesa con dos sillas dentro de un grupo, una lámpara y una prueba. */
function room(): any {
  const k = fresh()
  go(k, { op: "mesh.box", name: "mesa", size: 1 }, { op: "object.empty", name: "sillas" }, { op: "mesh.box", name: "silla.1", size: 0.5, at: [1, 0, 0] }, { op: "mesh.box", name: "silla.2", size: 0.5, at: [2, 0, 0] }, { op: "object.parent", target: ["silla.1", "silla.2"], parent: "sillas" }, { op: "mesh.box", name: "farol", size: 0.2, at: [0, 0, 2] }, { op: "mesh.box", name: "prueba", size: 0.2 }, { op: "light.create", name: "sol", type: "sun" })
  go(k, { op: "object.collect", name: "muebles", add: ["mesa", "sillas"] }, { op: "object.collect", name: "madera", add: ["mesa", "farol"] }, { op: "object.collect", name: "muebles/viejos", add: "silla.2" })
  return k
}

test("un objeto en varias colecciones, y elegirlas en cualquier orden", async () => {
  const k = room()
  assert.deepEqual(k.doc.state.objects.get("mesa").tags, ["muebles", "madera"])
  const r = go(k, { op: "object.transform", target: "#muebles", move: [0, 1, 0] })
  void r
  assert.deepEqual([k.doc.state.objects.get("mesa").t[1], k.doc.state.objects.get("sillas").t[1], k.doc.state.objects.get("silla.2").t[1]], [1, 1, 0], "la silla va con su grupo: no se mueve dos veces")
  go(k, { op: "material.create", name: "roble", color: "#a37a47" }, { op: "material.assign", target: "#muebles & #madera", material: "roble" }, { op: "object.set", target: "#madera & !#muebles", smooth: 0 })
  assert.deepEqual(["mesa", "farol", "silla.1"].map((id) => k.doc.state.objects.get(id).materials.join()), ["roble", "", ""])
  assert.deepEqual(["mesa", "farol"].map((id) => k.doc.state.objects.get(id).smooth), [30, 0])
  assert.equal((await k.io({ action: "export", file: "m.stl", objects: "#muebles" })).triangles, 36, "el grupo exporta lo que lleva")
  const s = k.ask({ what: "scene", only: "#madera" })
  assert.deepEqual([s.objects.map((o: any) => o.id), s.totals.objects, s.materials], [["mesa", "farol"], 2, ["roble"]])
  assert.match(bad(k, { op: "object.transform", target: "#mueblse", move: [0, 0, 1] }).hint, /"muebles"/)
  assert.match(bad(k, { op: "object.transform", target: "#madera & #viejos", move: [0, 0, 1] }).message, /No hay nada en la colección "viejos"/)
  assert.equal(bad(k, { op: "object.transform", target: "#madera & #muebles/viejos", move: [0, 0, 1] }).code, "empty_selection")
})

test("apagar, encender y ver solo unas: lo apagado no se ve ni se exporta, y lo nuevo que entra tampoco", async () => {
  const k = room(), all = "farol mesa prueba silla.1 silla.2"
  assert.equal(seen(k), all)
  go(k, { op: "object.collect", name: "muebles", visible: false })
  assert.equal(seen(k), "farol prueba", "la mesa está también en madera, encendida, y aun así no se ve")
  assert.equal((await k.io({ action: "export", file: "a.stl" })).triangles, 24)
  go(k, { op: "object.duplicate", target: "mesa", name: "mesita" }, { op: "object.collect", name: "muebles", add: "prueba" })
  assert.equal(seen(k), "farol")
  go(k, { op: "object.collect", name: "muebles", remove: "prueba" })
  assert.equal(seen(k), "farol prueba")
  go(k, { op: "object.collect", name: "muebles", visible: true }, { op: "object.collect", name: "muebles/viejos", visible: false })
  assert.equal(seen(k), "farol mesa mesita prueba silla.1")
  const solo = go(k, { op: "object.collect", name: "madera", solo: true })[0]
  assert.deepEqual([solo.only, seen(k), isShown(k.doc.state, k.doc.state.objects.get("sol"))], [["madera"], "farol mesa mesita", true], "las luces siguen")
  go(k, { op: "object.collect", name: "muebles/viejos", visible: true, solo: true })
  assert.equal(seen(k), "farol mesa mesita silla.2", "con el grupo que la lleva, pero sin su hermana")
  go(k, { op: "object.collect", name: "madera", solo: false }, { op: "object.collect", name: "muebles/viejos", solo: false })
  assert.equal(seen(k), "farol mesa mesita prueba silla.1 silla.2")
  k.history({ action: "undo" })
  assert.equal(seen(k), "farol mesa mesita silla.2", "se deshace")
})

test("preguntar, cambiar de nombre, deshacer y guardar", () => {
  const k = room()
  go(k, { op: "object.collect", name: "madera", color: "#a37a47", visible: false })
  const q = k.ask({ what: "collections" }).collections
  assert.deepEqual(Object.keys(q), ["madera", "muebles", "muebles/viejos"])
  assert.deepEqual(q.madera, { objects: 2, ids: ["mesa", "farol"], off: true, color: "#a37a47" })
  assert.deepEqual(k.ask({ what: "scene" }).collections, { madera: "2, apagada", muebles: "2", "muebles/viejos": "1" })
  go(k, { op: "object.collect", name: "muebles", rename: "mobiliario" })
  assert.deepEqual(k.doc.state.objects.get("silla.2").tags, ["mobiliario/viejos"])
  k.io({ action: "save", file: "col" })
  const b = fresh()
  b.io({ action: "open", file: "col" })
  assert.equal(seen(b), seen(k))
  assert.deepEqual(b.ask({ what: "collections" }), k.ask({ what: "collections" }))
  go(b, { op: "object.collect", name: "madera", visible: true })
  assert.equal(seen(b), "farol mesa prueba silla.1 silla.2")
  assert.equal(go(b, { op: "object.collect", name: "mobiliario", delete: true })[0].objects, 3)
  assert.deepEqual([b.doc.state.objects.get("mesa").tags, b.doc.state.objects.has("silla.2")], [["madera"], true])
  assert.match(bad(b, { op: "object.collect", name: "nada", visible: false }).hint, /add/)
  assert.equal(bad(b, { op: "object.collect", name: "a&b", add: "mesa" }).code, "bad_params")
  assert.ok(bad(b, { op: "object.collect", name: "madera", remove: "prueba" }).message.includes("no está"))
})

test("una u otra, renombrar sin juntar por descuido, y lo apartado de los renders", async () => {
  const k = room(), ids = (e: string): string => { const r = k.do({ ops: [{ op: "object.set", target: e, smooth: 30 }], dryRun: true }); assert.ok(r.ok, JSON.stringify(r.error)); return (r.results[0].objects ?? [r.results[0]]).map((o: any) => o.id).sort().join(" ") }
  go(k, { op: "object.collect", name: "uno", add: ["mesa"] }, { op: "object.collect", name: "dos", add: ["farol"] }, { op: "object.collect", name: "tres", add: ["mesa", "farol"] })
  assert.equal(ids("#uno | #dos"), "farol mesa")
  assert.equal(ids("#uno & #dos | #tres & !#dos"), "mesa", "& va antes que |")
  assert.match(bad(k, { op: "object.set", target: "#uno |", smooth: 30 }).hint, /en una u otra/)
  const e = bad(k, { op: "object.collect", name: "uno", rename: "dos" })
  assert.ok(/Ya hay una colección "dos"/.test(e.message) && e.example.merge === true, JSON.stringify(e))
  assert.equal(go(k, { op: "object.collect", name: "uno", rename: "dos", merge: true })[0].objects, 2)
  // Se ve al trabajar y no en el render
  go(k, { op: "object.collect", name: "dos", render: false })
  assert.equal(k.ask({ what: "collections" }).collections.dos.render, false)
  assert.ok(isShown(k.doc.state, k.doc.state.objects.get("mesa")))
  assert.ok(!isShown(shotOf(k.doc.state), shotOf(k.doc.state).objects.get("mesa")!))
  assert.equal(shotOf(k.doc.state), shotOf(k.doc.state), "la misma mientras no cambie nada")
  go(k, { op: "object.collect", name: "dos", render: true })
  assert.equal(shotOf(k.doc.state), k.doc.state)
})
