// Varios agentes en el mismo documento: reservar lo que cada uno lleva entre manos y deshacer solo lo propio.
import { test } from "node:test"
import assert from "./asegura.ts"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Kulture } from "../src/engine.ts"

const fresh = () => new Kulture(mkdtempSync(join(tmpdir(), "kulture-equipo-")))
const ok = (r: any) => (assert.ok(r.ok, JSON.stringify(r.error)), r)
const as = (k: Kulture, agent: string, ...ops: object[]) => ok(k.do({ agent, ops } as any))
const refused = (k: Kulture, agent: string, ...ops: object[]) => { const r = k.do({ agent, ops } as any); assert.equal(r.ok, false, "se dejó hacer"); return r.error }
const throws = (f: () => unknown, what: RegExp) => assert.throws(f, (e: any) => what.test(`${e.message} ${e.details?.hint ?? ""}`) || assert.fail(`${e.message} ${e.details?.hint ?? ""}`))
const at = (k: Kulture, id: string) => k.doc.state.objects.get(id)?.t
const box = (name: string, x = 0, more: object = {}) => ({ op: "mesh.box", name, size: [0.2, 0.2, 0.2], at: [x, 0, 0.1], ...more })
const move = (target: string, z = 1) => ({ op: "object.transform", target, move: [0, 0, z] })
const undo = (k: Kulture, agent: string, more: object = {}) => k.history({ action: "undo", agent, ...more }) as any

test("lo reservado no lo cambia nadie más: ni la pieza, ni lo que cuelga de ella, ni su material; y su dueño sigue como siempre", () => {
  const k = fresh()
  as(k, "a", { op: "material.create", name: "piel", color: "#aa7755" }, { op: "object.empty", name: "grupo" }, box("mano", 0, { parent: "grupo", material: "piel" }), box("pie", 1))
  const s = k.session({ agent: "a", reserve: "grupo", why: "le hago los dedos" }) as any
  assert.deepEqual(s.reserved, ["grupo"])
  assert.deepEqual(k.session({ agent: "b" }).others, [{ name: "a", reserved: ["grupo"], why: "le hago los dedos" }])
  assert.deepEqual((k.ask({ what: "scene", agent: "b" }) as any).reserved[0].reserved, ["grupo"])
  const before = k.doc.state, e = refused(k, "b", box("nueva", 3), move("mano"))
  assert.equal(e.code, "reserved")
  assert.equal(e.opIndex, 1)
  assert.match(e.message, /"mano" cuelga de "grupo".*«a» \(le hago los dedos\)/)
  assert.equal(k.doc.state, before)
  for (const op of [{ op: "object.delete", target: "mano" }, { op: "object.delete", target: "grupo" }, { op: "mesh.bevel", target: "mano", edges: "sharp", width: 0.01 }, box("dedo", 0, { parent: "grupo" }), { op: "object.parent", target: "mano", parent: null }]) assert.equal(refused(k, "b", op).code, "reserved", op.op)
  assert.match(refused(k, "b", { op: "material.update", id: "piel", color: "#00ff00" }).message, /material "piel" lo lleva "mano"/)
  // Lo demás, sí: lo suyo, copiar lo reservado y mirarlo
  as(k, "b", move("pie"), { op: "object.duplicate", target: "pie", name: "pie2", move: [1, 0, 0] })
  as(k, "a", move("mano"), box("dedo", 0.3, { parent: "grupo" }))
  assert.equal(refused(k, "b", move("dedo")).code, "reserved")
  assert.equal((k.session({ agent: "a", release: true }) as any).reserved, undefined)
  as(k, "b", move("dedo"))
})

test("las reservas no se cruzan, se sueltan solas si el agente desaparece y no sobreviven al documento", () => {
  const k = fresh()
  as(k, "a", { op: "object.empty", name: "casa" }, box("mesa", 0, { parent: "casa" }), box("silla", 1, { parent: "casa" }), box("silla", 2, { parent: "casa" }))
  k.session({ agent: "a", reserve: ["silla", "silla.2"] })
  throws(() => k.session({ agent: "b", reserve: "silla" }), /reservado por «a»/)
  throws(() => k.session({ agent: "b", reserve: "casa" }), /Dentro de "casa" está "silla/)
  throws(() => k.session({ agent: "b", reserve: "nada" }), /nada/)
  throws(() => k.session({ agent: "a", release: "mesa" }), /No tienes reservado "mesa"/)
  k.session({ agent: "b", reserve: "mesa" })
  throws(() => k.io({ action: "new", agent: "c", force: false }), /«a» \(silla.*y «b» \(mesa\)/)
  // Soltar una y coger otra es una sola llamada
  assert.deepEqual((k.session({ agent: "a", release: "silla", reserve: "silla.2" }) as any).reserved, ["silla.2"])
  as(k, "b", move("silla"))
  k.agents.get("a")!.lastSeen = Date.now() - 16 * 60_000
  as(k, "b", move("silla.2"))
  k.io({ action: "save", file: "casa" })
  k.session({ agent: "a", reserve: "silla" })
  k.io({ action: "open", file: "casa.kulture.json", agent: "b", force: true })
  as(k, "b", move("silla"))
})

test("deshacer es deshacer lo propio, aunque otro haya trabajado después; y rehacer, igual", () => {
  const k = fresh()
  as(k, "a", box("uno"))
  as(k, "a", move("uno", 1), { op: "scene.set", contrast: 0.3 })
  as(k, "b", box("dos", 1), { op: "scene.set", exposure: 0.5 })
  const u = undo(k, "a")
  assert.match(u.undone, /^Transformar objeto/)
  assert.deepEqual(at(k, "uno"), [0, 0, 0.1])
  assert.ok(k.doc.state.objects.has("dos"))
  assert.equal(k.doc.state.scene.exposure, 0.5)
  assert.notEqual(k.doc.state.scene.contrast, 0.3)
  assert.deepEqual([u.canUndo, u.canRedo], [true, true])
  undo(k, "a")
  assert.equal(k.doc.state.objects.has("uno"), false)
  throws(() => undo(k, "a"), /No tienes nada que deshacer/)
  k.history({ action: "redo", agent: "a" })
  k.history({ action: "redo", agent: "a" })
  assert.deepEqual(at(k, "uno"), [0, 0, 1.1])
  throws(() => k.history({ action: "redo", agent: "a" }), /No tienes nada que rehacer/)
  // Lo del otro sigue siendo suyo, con pasos ajenos por medio
  undo(k, "b")
  assert.deepEqual([...k.doc.state.objects.keys()], ["uno"])
  assert.notEqual(k.doc.state.scene.exposure, 0.5)
  // Quien no ha hecho nada no deshace lo de otro sin querer
  throws(() => undo(k, "c"), /«a»|«b»/)
  const last = k.history({ action: "undo", agent: "c", anyone: true }) as any
  assert.match(last.warnings[0], /1 paso de «b»/)
  assert.ok(k.doc.state.objects.has("dos"))
  // Deshacer y rehacer lo reservado no pierde la reserva
  k.session({ agent: "a", reserve: "uno" })
  undo(k, "a", { steps: 2 })
  assert.deepEqual((k.session({ agent: "b" }) as any).others, [{ name: "a" }, { name: "c" }])
  k.history({ action: "redo", agent: "a", steps: 2 })
  assert.equal(refused(k, "b", move("uno")).code, "reserved")
})

test("si otro ha seguido encima no se deshace, se dice quién, y no queda nada a medias", () => {
  const k = fresh()
  as(k, "a", { op: "material.create", name: "rojo", color: "#ff0000" }, { op: "object.empty", name: "grupo" })
  as(k, "a", box("uno"))
  as(k, "a", box("otro", 2))
  as(k, "b", move("uno"))
  const before = k.doc.state, steps = k.doc.history.length
  throws(() => undo(k, "a", { steps: 2 }), /«Crear caja».*después «b» cambió "uno".*paso 5/)
  assert.equal(k.doc.state, before)
  assert.equal(k.doc.history.length, steps)
  undo(k, "a")
  assert.equal(k.doc.state.objects.has("otro"), false)
  // Tampoco se quita algo de lo que cuelga lo de otro, ni un material que otro usa
  const q = fresh()
  as(q, "a", { op: "object.empty", name: "grupo" })
  as(q, "b", box("suya", 0, { parent: "grupo" }))
  throws(() => undo(q, "a"), /"suya" necesita "grupo"/)
  const m = fresh()
  as(m, "a", { op: "material.create", name: "rojo", color: "#ff0000" })
  as(m, "b", box("suya", 0, { material: "rojo" }))
  throws(() => undo(m, "a"), /"suya" necesita "rojo"/)
})

test("volver atrás no se salta una reserva, y pisar lo que otro acaba de cambiar se avisa una vez", () => {
  const k = fresh()
  as(k, "a", box("uno"))
  as(k, "b", box("dos", 1))
  as(k, "a", move("uno"))
  k.session({ agent: "a", reserve: "uno" })
  throws(() => k.history({ action: "goto", seq: 2, agent: "b" }), /«a»/)
  throws(() => k.history({ action: "undo", agent: "b", anyone: true }), /«a»/)
  undo(k, "b")
  k.session({ agent: "a", release: true })
  assert.match(as(k, "b", move("uno")).warnings[0], /"uno" lo cambió «a» hace poco/)
  assert.equal(as(k, "b", move("uno")).warnings, undefined)
  // Las variantes tampoco se la saltan
  k.session({ agent: "a", reserve: "uno" })
  const r = k.do({ agent: "b", variants: [{ ops: [move("uno")] }, { ops: [box("mia", 4)] }], look: false } as any)
  assert.match(r.variants[0].error.message, /reservado por «a»/)
  assert.equal(r.variants[1].error, undefined)
})

test("dos programas con el mismo nombre no se confunden, y al cerrarse sueltan lo suyo", () => {
  const k = fresh()
  const one = k.nameFor("claude-code", "x")
  as(k, one, box("uno"))
  const two = k.nameFor("claude-code", "y")
  assert.deepEqual([one, two, k.nameFor("claude-code", "x")], ["claude-code", "claude-code-2", "claude-code"])
  k.session({ agent: one, reserve: "uno" })
  assert.equal(refused(k, two, move("uno")).code, "reserved")
  k.leave("x")
  as(k, two, move("uno"))
  // Vuelve a abrirse: su nombre estaba libre
  assert.equal(k.nameFor("claude-code", "z"), "claude-code")
})
