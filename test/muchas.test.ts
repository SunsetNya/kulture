// Muchas copias: que se cuenten juntas en las respuestas, y que lo que se lee ahí sirva para pedir cosas.
import { test } from "node:test"
import assert from "./asegura.ts"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Kulture } from "../src/engine.ts"
import { idRanges, whichOf } from "../src/core/families.ts"

const fresh = () => new Kulture(mkdtempSync(join(tmpdir(), "kulture-muchas-"))) as any
const run = (k: any, ...ops: Record<string, unknown>[]) => {
  const r = k.do({ ops })
  assert.ok(r.ok, JSON.stringify(r.error))
  return r
}
const text = ({ png: _p, ...rest }: any) => JSON.stringify(rest).length
/** Un suelo con 300 piedras (piedra.2 … piedra.301) y una caja. */
function field(count = 300) {
  const k = fresh()
  const r = run(k, { op: "mesh.plane", name: "suelo", size: [8, 8] }, { op: "mesh.box", name: "caja", size: 0.3, at: [0, 0, 3.15] }, { op: "mesh.sphere", name: "piedra", radius: 0.1, kind: "ico", subdivisions: 2 },
    { op: "object.scatter", source: "piedra", on: "suelo", count, spacing: 0.24, scale: [0.6, 1], sink: 0.02 })
  return { k, r }
}

test("los ids seguidos se dicen como un rango", () => {
  assert.deepEqual(idRanges(["a", "a.2", "a.3", "a.4", "b"]), ["a", "a.2..4", "b"])
  assert.deepEqual(idRanges(["a.9", "a.10", "a.8", "a.12", "a.13"]), ["a.8..10", "a.12", "a.13"])
  // Con ceros delante no se podría volver a escribir el id
  assert.deepEqual(idRanges(["p.001", "p.002", "p.003"]), ["p.001", "p.002", "p.003"])
  assert.deepEqual(idRanges(["x.2.2", "x.2.3", "x.2.4", "x.2"]), ["x.2.2..4", "x.2"])
  assert.equal(whichOf(Array.from({ length: 40 }, (_, i) => `a.${i * 3 + 2}`), Array.from({ length: 120 }, (_, i) => `a.${i + 2}`)), "40 de a.2..121")
})

test("trescientas copias no son trescientas líneas en ninguna respuesta", async () => {
  const { k, r } = field(), of = (list: any[]) => list.find((o) => o.copies)
  const answers: Record<string, any> = {
    do: r, scene: k.ask({ what: "scene" }), contacts: k.ask({ what: "contacts" }), health: k.ask({ what: "health" }), sheet: k.look({ size: 128 }), objects: k.look({ view: "top", size: 256, mode: "objects" }), regions: k.look({ view: "top", size: 256, mode: "regions" }),
    render: await k.render({ width: 96, samples: 1, wait: 60 }), mover: k.do({ ops: [{ op: "object.transform", target: "piedra.*", rotate: [0, 0, 5] }], dryRun: true }), borrar: k.do({ ops: [{ op: "object.delete", target: "piedra.*" }], dryRun: true }),
  }
  for (const [name, a] of Object.entries(answers)) assert.ok(text(a) < 3000, `${name}: ${text(a)} caracteres`)
  const line = of(answers.scene.objects)
  assert.deepEqual(line.ids, ["piedra.2..301"])
  assert.equal(line.copies, 300)
  assert.equal(line.parent, "piedra.repartido")
  // Lo que se dice de todas es verdad para cada una
  const each = k.ask({ what: "scene", each: true }).objects.filter((o: any) => o.name === "piedra" && o.visible !== false)
  assert.equal(each.length, 300)
  for (const o of each) {
    for (let c = 0; c < 3; c++) assert.ok(o.min[c] >= line.min[c] && o.max[c] <= line.max[c], `${o.id} se sale de la caja de todas`)
    assert.ok(Math.max(...o.size) >= Math.max(...line.smallest) && Math.max(...o.size) <= Math.max(...line.largest))
    assert.deepEqual([o.verts, o.faces], [line.each.verts, line.each.faces])
  }
  // Si solo se dibujan unas cuantas, son esas las que se cuentan
  const alone = of(k.look({ view: "top", size: 256, focus: "piedra.2..20", only: true }).info.objects)
  assert.deepEqual([alone.ids, alone.copies, alone.visible], [["piedra.2..20"], 19, 19])
  // Desde arriba se ven todas, con un solo color en la leyenda; de lado, unas tapan a otras
  assert.equal(of(answers.objects.info.objects).visible, 300)
  assert.deepEqual(Object.keys(answers.objects.info.legend).sort(), ["caja", "piedra.2..301", "suelo"])
  assert.ok(of(answers.sheet.info.views[0].objects).visible < 300)
  assert.ok(of(answers.render.info.objects).copies === 300)
  const health = answers.health.health["piedra.2..301"], one = k.ask({ what: "health", object: "piedra.7" }).health["piedra.7"]
  assert.deepEqual([health.copies, health.ok, health.faces], [300, true, 320])
  assert.ok(health.volume.min < one.volume && one.volume < health.volume.max && health.area.min < one.area && one.area < health.area.max)
  // Pocas copias (las patas de una mesa) se siguen contando una a una
  const few = fresh()
  const legs = run(few, { op: "mesh.box", name: "pata", size: [0.1, 0.1, 0.7] }, { op: "object.duplicate", target: "pata", count: 3, move: [0.5, 0, 0] })
  assert.equal(legs.objects.length, 4)
})

test("un rango o un comodín valen donde se piden objetos", () => {
  const { k } = field(40), at = (id: string) => k.doc.state.objects.get(id)
  run(k, { op: "material.create", name: "gris", color: "#888888" }, { op: "material.assign", target: ["piedra.2..11", "caja"], material: "gris" })
  const painted = [...k.doc.state.objects.values()].filter((o: any) => o.materials.includes("gris")).map((o: any) => o.id)
  assert.deepEqual(painted.sort(), ["caja", ...Array.from({ length: 10 }, (_, i) => `piedra.${i + 2}`)].sort())
  assert.deepEqual(k.ask({ what: "materials", id: "gris" }).usedBy, ["caja", "piedra.2..11"])
  // Encuadrar unas: con only son las únicas que hay; sin él, las demás siguen ahí
  const only = k.look({ view: "top", size: 128, focus: "piedra.2..11", only: true }).info.objects[0]
  assert.deepEqual([only.ids, only.copies, only.visible], [["piedra.2..11"], 10, 10])
  assert.equal(k.look({ view: "top", size: 128, focus: "piedra.2..11" }).info.objects.find((o: any) => o.copies).copies, 40)
  // El comodín coge las piedras, no además el grupo que las lleva: si no, se moverían dos veces
  const before = at("piedra.5").t[2], group = at("piedra.repartido").t[2]
  run(k, { op: "object.transform", target: "piedra.*", move: [0, 0, 1] })
  assert.ok(Math.abs(at("piedra.5").t[2] - before - 1) < 1e-9)
  assert.equal(at("piedra.repartido").t[2], group)
  // Un hueco en el rango no estorba; un rango vacío se dice
  run(k, { op: "object.delete", target: "piedra.7" })
  const r = run(k, { op: "object.delete", target: "piedra.5..9" })
  assert.deepEqual(r.removed, ["piedra.5", "piedra.6", "piedra.8", "piedra.9"])
  for (const target of ["piedra.200..300", "nada.*"]) {
    const bad = k.do({ ops: [{ op: "object.delete", target }] })
    assert.equal(bad.error.code, "not_found")
    assert.match(bad.error.hint, /piedra\.10\.\.41/)
  }
})

test("mover a la vez un padre y su hijo no mueve al hijo dos veces", () => {
  const k = fresh(), min = (id: string) => k.ask({ what: "object", id }).min[2]
  run(k, { op: "mesh.box", name: "mesa", size: 1, at: [0, 0, 0.5] }, { op: "mesh.box", name: "taza", size: 0.1, at: [0, 0, 1.05] }, { op: "object.parent", target: "taza", parent: "mesa" })
  const r = run(k, { op: "object.transform", target: ["taza", "mesa"], move: [0, 0, 2] })
  assert.deepEqual([min("mesa"), min("taza")], [2, 3])
  assert.match(r.warnings.join(), /"taza" cuelga/)
  // Con `set` se pide dónde va cada uno, no cuánto se mueve: se hace tal cual
  run(k, { op: "object.transform", target: ["taza", "mesa"], set: { position: [0, 0, 5] } })
  assert.deepEqual(k.doc.state.objects.get("taza").t, [0, 0, 5])
})

test("los contactos de las copias, juntos: cuántos, y de cuánto a cuánto", () => {
  const k = fresh()
  run(k, { op: "mesh.box", name: "suelo", size: [4, 4, 0.2], at: [0, 0, -0.1] }, { op: "mesh.box", name: "taco", size: 0.1, at: [-1, 0, 0.04] }, { op: "object.duplicate", target: "taco", name: "taco", count: 11, move: [0.15, 0, -0.002] }, { op: "mesh.box", name: "suelta", size: 0.1, at: [0, 1, 1] })
  const c = k.ask({ what: "contacts" }), [line] = c.pairs
  assert.equal(c.pairs.length, 1)
  assert.deepEqual([line.a, line.b, line.pairs, line.state], [["suelo"], ["taco", "taco.2..12"], 12, "se atraviesan"])
  // Cada taco se hunde 2 mm más que el anterior: de 1 cm a 3.2 cm
  assert.ok(Math.abs(line.volumeCm3.min - 100) < 0.5 && Math.abs(line.volumeCm3.max - 320) < 0.5, JSON.stringify(line))
  assert.equal(line.most.b, "taco.12")
  assert.deepEqual(c.floating, ["suelta"])
})

test("una operación de un solo objeto, con una lista se hace a cada uno, y las copias siguen compartiendo la malla", () => {
  const k = fresh(), mesh = (id: string) => k.doc.state.objects.get(id).mesh
  run(k, { op: "mesh.box", name: "pata", size: [0.1, 0.1, 0.7] }, { op: "object.duplicate", target: "pata", name: "pata", count: 11, move: [0.3, 0, 0] }, { op: "mesh.box", name: "tapa", size: 1, at: [0, 3, 0] })
  const r = run(k, { op: "mesh.bevel", target: ["pata", "pata.2..12"], width: 0.01, segments: 2 })
  assert.equal(r.results[0].objects.length, 4, "las tres primeras y un resumen del resto")
  assert.deepEqual(r.results[0].objects[3], { more: ["pata.4..12"] })
  assert.ok(mesh("pata").nf > 6)
  for (let i = 2; i <= 12; i++) assert.equal(mesh(`pata.${i}`), mesh("pata"), `pata.${i} tiene otra malla`)
  assert.equal(mesh("tapa").nf, 6)
  // También al pintarlas, al reflejar dos veces lo mismo y al guardar y abrir
  run(k, { op: "material.create", name: "roble", preset: "wood" }, { op: "material.assign", target: "pata*", material: "roble" })
  assert.equal(mesh("pata.7"), mesh("pata"))
  run(k, { op: "object.duplicate", target: "pata", name: "otra", mirror: "x" })
  run(k, { op: "object.duplicate", target: "pata.5", name: "otra", mirror: "x" })
  assert.equal(mesh("otra"), mesh("otra.2"))
  assert.notEqual(mesh("otra"), mesh("pata"))
  // Tocar una sola la separa de las demás, que no cambian
  const shared = mesh("pata")
  run(k, { op: "mesh.transform", target: "pata.3", faces: "top", move: [0, 0, 0.1] })
  assert.notEqual(mesh("pata.3"), shared)
  assert.equal(mesh("pata.4"), shared)
  const bad = k.do({ ops: [{ op: "mesh.bevel", target: ["pata", "nadie"], width: 0.01 }] })
  assert.equal(bad.ok, false)
  assert.match(bad.error.message, /nadie/)
})

test("copiar algo en un bucle con su mismo nombre copia siempre lo primero, no la última copia", () => {
  const k = fresh(), at = (id: string) => k.doc.state.objects.get(id).t.map((v: number) => Math.round(v * 1e6) / 1e6)
  const r = k.do({ script: `
    mesh.box('ficha', { size: 0.1 })
    for (let i = 1; i < 5; i++) object.duplicate('ficha', { name: 'ficha', move: [i, 0, 0] })
    object.transform('ficha', { move: [0, 0, 1] })
    object.duplicate('ficha', { name: 'otra', move: [0, 1, 0] })
    object.transform('otra', { move: [0, 0, 1] })` })
  assert.ok(r.ok, JSON.stringify(r.error))
  assert.deepEqual([at("ficha"), at("ficha.2"), at("ficha.5"), at("otra")], [[0, 0, 1], [1, 0, 0], [4, 0, 0], [0, 1, 2]])
  // Crear dos veces con el mismo nombre sí pasa a lo último: es lo que se quiere retocar después
  run(k, { op: "mesh.box", name: "pata", size: 0.1 }, { op: "mesh.box", name: "pata", size: 0.1 }, { op: "object.transform", target: "pata", move: [0, 5, 0] })
  assert.deepEqual([at("pata"), at("pata.2")], [[0, 0, 0], [0, 5, 0]])
})

test("las luces repetidas se cuentan juntas", () => {
  const k = fresh()
  run(k, { op: "light.create", name: "bombilla", type: "point", power: 5, at: [0, 0, 2] }, { op: "object.duplicate", target: "bombilla", name: "bombilla", count: 19, move: [0.5, 0, 0] }, { op: "light.create", name: "foco", type: "area", at: [0, -3, 3], lookAt: [0, 0, 0] })
  const { lights } = k.ask({ what: "lights" })
  assert.equal(lights.length, 2)
  assert.deepEqual([lights[0].ids, lights[0].copies, lights[0].from, lights[0].to], [["bombilla", "bombilla.2..20"], 20, [0, 0, 2], [9.5, 0, 2]])
  assert.deepEqual([lights[1].id, lights[1].position], ["foco", [0, -3, 3]])
})

const height = (k: any, id: string) => {
  const s = k.ask({ what: "measure", object: id }).size
  return s[2]
}
test("una lista, en el mismo lote o guion que creó las copias, toca a cada una y a ninguna más", () => {
  const k = fresh()
  run(k, ...[0, 1, 2].map((i) => ({ op: "mesh.box", name: "piedra", size: 1, at: [i * 2, 0, 0] })), { op: "mesh.extrude", target: "piedra*", faces: "top", distance: 1 })
  assert.deepEqual(["piedra", "piedra.2", "piedra.3"].map((id) => height(k, id)), [2, 2, 2])
  const g = fresh(), r = g.do({ script: `const [a, b] = [0, 2, 4].map((x) => mesh.box("piedra", { size: 1, at: [x, 0, 0] })); mesh.extrude([a, b], { faces: "top", distance: 1 })` })
  assert.ok(r.ok, JSON.stringify(r.error))
  assert.deepEqual(["piedra", "piedra.2", "piedra.3"].map((id) => height(g, id)), [2, 2, 1])
  // La herramienta sirve para todos y se gasta al acabar
  const h = fresh()
  run(h, ...[0, 2, 4].map((x) => ({ op: "mesh.box", name: "c", size: 1, at: [x, 0, 0] })), { op: "mesh.box", name: "broca", size: [9, 0.3, 0.3] }, { op: "mesh.boolean", target: "c*", tool: "broca", mode: "difference" })
  assert.deepEqual([...h.doc.state.objects.keys()], ["c", "c.2", "c.3"])
  for (const id of ["c", "c.2", "c.3"]) assert.ok(Math.abs(h.ask({ what: "health", object: id }).health[id].volume - (1 - 0.09)) < 1e-6, id)
})

test("copiar con un comodín un padre y lo que cuelga de él hace una copia del conjunto", () => {
  const k = fresh()
  run(k, { op: "mesh.box", name: "mesa", size: 1 }, { op: "mesh.box", name: "mesa-pata", size: 0.2, at: [0, 0, -1], parent: "mesa" }, { op: "mesh.box", name: "mesa-pie", size: 0.1, at: [0, 0, -2], parent: "mesa-pata" })
  const r = run(k, { op: "object.duplicate", target: "mesa*", move: [5, 0, 0] })
  assert.equal(k.doc.state.objects.size, 6)
  assert.match(r.warnings.join(), /"mesa-pata", "mesa-pie" cuelgan de otro objeto de la lista/)
})

test("donde cabe un solo objeto, un comodín que da varios se dice en vez de elegir uno", () => {
  const k = fresh()
  run(k, ...[0, 1, 2].flatMap((i) => [{ op: "light.create", name: "foco", at: [i, 0, 3], power: 50 }, { op: "mesh.box", name: "roca", size: 1, at: [i * 5, 0, 0] }]), { op: "mesh.box", name: "taza", size: 0.1 })
  run(k, { op: "light.update", id: "foco*", power: 7 })
  assert.deepEqual(["foco", "foco.2", "foco.3"].map((id) => k.doc.state.objects.get(id).light.power), [7, 7, 7])
  assert.throws(() => k.ask({ what: "object", object: "roca*" }), /un solo objeto y "roca\*" son 3: roca, roca\.2, roca\.3/)
  assert.match(k.do({ ops: [{ op: "object.align", target: "taza", to: "roca.2..3" }] }).error.message, /un solo objeto/)
  // Si solo da uno, vale
  run(k, { op: "object.align", target: "taza", to: "roca.3..3", axes: "x" })
  assert.equal(k.ask({ what: "object", object: "taz*" }).center[0], 10)
  assert.equal(k.do({ ops: [{ op: "material.assign", target: "taza", material: "def*" }] }).ok, false)
})

test("un montón con huecos en la numeración tiene un nombre corto, y `only` admite nombres", () => {
  const k = fresh()
  run(k, { op: "mesh.sphere", name: "piedra", radius: 0.1 }, { op: "object.duplicate", target: "piedra", name: "piedra", count: 60, move: [0.1, 0.02, 0] }, { op: "object.delete", target: Array.from({ length: 29 }, (_, i) => `piedra.${2 * i + 3}`) })
  assert.deepEqual(Object.keys(k.look({ size: 256, mode: "objects" }).info.legend), ["piedra* (32)"])
  const { info } = k.look({ view: "front", size: 256, only: ["piedra.2", "piedra.60"] })
  assert.deepEqual(info.objects.map((o: any) => o.id).sort(), ["piedra.2", "piedra.60"])
})
