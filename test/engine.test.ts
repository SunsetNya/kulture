import { test } from "node:test"
import assert from "./asegura.ts"
import { mkdtempSync, readFileSync, existsSync } from "node:fs"
import { execFileSync } from "node:child_process"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Kulture } from "../src/engine.ts"

const fresh = () => new Kulture(mkdtempSync(join(tmpdir(), "kulture-")))

test("un lote crea objetos, les da id y resume cómo quedaron", () => {
  const k = fresh()
  const r = k.do({
    agent: "t",
    ops: [
      { op: "mesh.box", name: "Torso Grande", size: [0.6, 0.35, 0.8], at: [0, 0, 1.2] },
      { op: "mesh.sphere", as: "cabeza", radius: 0.14, on: { object: "Torso Grande", side: "top", gap: 0.02 } },
    ],
  })
  assert.equal(r.ok, true)
  assert.deepEqual(r.results!.map((x) => x.id), ["torso-grande", "cabeza"])
  const cabeza = r.objects!.find((o) => o.id === "cabeza")!
  assert.ok(Math.abs((cabeza as any).min[2] - 1.62) < 1e-6, "la cabeza queda 2 cm por encima del torso")
})

test("un lote es atómico: si una operación falla, no se aplica ninguna", () => {
  const k = fresh()
  const r = k.do({ ops: [{ op: "mesh.box", name: "a" }, { op: "mesh.extrude", target: "a", faces: "no-existe", distance: 1 }] })
  assert.equal(r.ok, false)
  assert.equal((r.error as any).opIndex, 1)
  assert.equal((r.error as any).code, "bad_selection")
  assert.equal(k.doc.state.objects.size, 0)
  assert.equal(k.doc.history.length, 1)
})

test("los errores proponen la corrección", () => {
  const k = fresh()
  k.do({ ops: [{ op: "mesh.box", name: "torso" }] })
  const typo = k.do({ ops: [{ op: "mesh.extrude", target: "torzo", faces: "top", distance: 0.1 }] })
  assert.match((typo.error as any).hint, /torso/)
  const param = k.do({ ops: [{ op: "mesh.box", sise: 2 }] })
  assert.match((param.error as any).hint, /size/)
  assert.ok((param.error as any).example, "incluye un ejemplo correcto")
  const op = k.do({ ops: [{ op: "mesh.extrud" }] })
  assert.match((op.error as any).hint, /mesh\.extrude/)
})

test("la prueba en seco no toca el documento", () => {
  const k = fresh()
  const r = k.do({ dryRun: true, ops: [{ op: "mesh.box", name: "a", size: 2 }] })
  assert.equal(r.ok, true)
  assert.equal(r.dryRun, true)
  assert.deepEqual((r.objects![0] as any).size, [2, 2, 2])
  assert.equal(k.doc.state.objects.size, 0)
})

test("deshacer, rehacer y puntos de control", () => {
  const k = fresh()
  k.do({ ops: [{ op: "mesh.box", name: "a" }] })
  k.history({ action: "checkpoint", name: "con-a" })
  // Pedirlo de otra forma no se queda en nada: dice cómo es
  assert.throws(() => k.history({ undo: 1 }), (e: any) => e.code === "bad_params" && e.details.example.action === "undo")
  k.do({ ops: [{ op: "mesh.box", name: "b" }] })
  k.do({ ops: [{ op: "object.delete", target: "a" }] })
  assert.deepEqual([...k.doc.state.objects.keys()], ["b"])
  k.history({ action: "undo" })
  assert.deepEqual([...k.doc.state.objects.keys()].sort(), ["a", "b"])
  k.history({ action: "redo" })
  assert.deepEqual([...k.doc.state.objects.keys()], ["b"])
  k.history({ action: "restore", name: "con-a" })
  assert.deepEqual([...k.doc.state.objects.keys()], ["a"])
  assert.throws(() => k.history({ action: "restore", name: "nada" }), /No existe el punto de control/)
})

test("duplicar en espejo crea la pieza gemela al otro lado", () => {
  const k = fresh()
  const r = k.do({
    ops: [
      { op: "mesh.capsule", name: "brazo.l", radius: 0.05, height: 0.4, at: [0.3, 0, 1.4], rotate: [0, -10, 0] },
      { op: "object.duplicate", target: "brazo.l", name: "brazo.r", mirror: "x" },
    ],
  })
  const l = r.objects!.find((o) => o.id === "brazo.l") as any, d = r.objects!.find((o) => o.id === "brazo.r") as any
  assert.ok(Math.abs(l.center[0] + d.center[0]) < 1e-6)
  assert.ok(Math.abs(l.center[2] - d.center[2]) < 1e-6)
  assert.equal((k.ask({ what: "health", object: "brazo.r" }) as any).health["brazo.r"].ok, true)
})

test("los modificadores no cambian la malla base y se pueden hornear", () => {
  const k = fresh()
  k.do({ ops: [{ op: "mesh.box", name: "a" }, { op: "modifier.add", target: "a", type: "subdivision", levels: 2 }] })
  let info = k.ask({ what: "object", id: "a" }) as any
  assert.equal(info.baseMesh.faces, 6)
  assert.equal(info.faces, 96)
  k.do({ ops: [{ op: "modifier.apply", target: "a" }] })
  info = k.ask({ what: "object", id: "a" }) as any
  assert.equal(info.baseMesh.faces, 96)
})

test("las consultas miden, describen selecciones y detectan contactos", () => {
  const k = fresh()
  k.do({ ops: [{ op: "mesh.box", name: "mesa", size: [1, 1, 0.1], at: [0, 0, 0.05] }, { op: "mesh.box", name: "taza", size: 0.1, on: { object: "mesa", side: "top" } }] })
  const m = k.ask({ what: "measure", a: { object: "mesa", anchor: "top" }, b: { object: "taza", anchor: "bottom" } }) as any
  assert.equal(m.distance, 0)
  const sel = k.ask({ what: "select", object: "mesa", faces: "+z" }) as any
  assert.equal(sel.count, 1)
  assert.deepEqual(sel.normal, [0, 0, 1])
  const c = k.ask({ what: "contacts" }) as any
  assert.equal(c.pairs.length, 1)
  assert.equal(c.pairs[0].state, "tocan")
  assert.deepEqual(c.floating, [])
  assert.throws(() => k.ask({ what: "scena" }), /scene/)
})

test("look devuelve un PNG y datos de lo que se ve", () => {
  const k = fresh()
  k.do({ ops: [{ op: "mesh.box", name: "a" }] })
  const one = k.look({ view: "front", size: 128 })
  assert.deepEqual([...one.png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  assert.equal((one.info as any).ortho, true)
  assert.equal((one.info as any).objects[0].id, "a")
  const sheet = k.look({ size: 128 })
  assert.equal((sheet.info as any).views.length, 4)
  assert.throws(() => k.look({ view: "frente" }), /Vista desconocida/)
  assert.throws(() => k.look({ vista: "front" }), /Parámetro desconocido/)
})

test("guardar, abrir y exportar", () => {
  const k = fresh()
  k.do({ ops: [{ op: "material.create", name: "acero", color: "steel", metallic: 1 }, { op: "mesh.cylinder", name: "tubo", radius: 0.1, height: 1, material: "acero" }] })
  const saved = k.io({ action: "save", file: "prueba.kulture.json" }) as any
  assert.ok(existsSync(saved.file))
  const glb = k.io({ action: "export", format: "glb" }) as any
  const bytes = readFileSync(glb.file)
  assert.equal(bytes.toString("ascii", 0, 4), "glTF")
  assert.equal(bytes.readUInt32LE(8), bytes.length)
  const stl = k.io({ action: "export", format: "stl" }) as any
  assert.equal(readFileSync(stl.file).readUInt32LE(80), stl.triangles)
  k.io({ action: "new" })
  assert.equal(k.doc.state.objects.size, 0)
  const opened = k.io({ action: "open", file: "prueba.kulture.json" }) as any
  assert.equal(opened.objects, 1)
  assert.equal((k.ask({ what: "object", id: "tubo" }) as any).materials[0], "acero")
})

test("la ayuda lista las operaciones y detalla cada una", () => {
  const k = fresh()
  const top = k.help() as any
  assert.ok(Object.keys(top.families).includes("mesh"))
  const one = k.help("mesh.extrude") as any
  assert.equal(one.ops[0].op, "mesh.extrude")
  assert.ok(one.ops[0].params.some((p: any) => p.name === "distance" && p.required))
  assert.ok((k.help("faces") as any).forms.length > 5)
})

test("los eventos cuentan cada operación con su agente y su foco", () => {
  const k = fresh()
  const events: any[] = []
  k.on((e) => events.push(e))
  k.do({ agent: "armero", ops: [{ op: "mesh.box", name: "peto", at: [0, 0, 1] }, { op: "mesh.extrude", target: "peto", faces: "front", distance: 0.1 }] })
  const ops = events.filter((e) => e.type === "op")
  assert.equal(ops.length, 2)
  assert.equal(ops[0].agent, "armero")
  assert.deepEqual(ops[0].objects.map((o: any) => o.id), ["peto"])
  assert.ok(ops[1].focus[1] < -0.5, "el foco de la extrusión está en el frente")
  assert.equal(events.at(-1).type, "commit")
})

test("un proyecto grande se guarda comprimido y vuelve igual; al abrir vale el nombre sin terminación", async () => {
  const k = fresh()
  const make = (...ops: any[]) => { const r = k.do({ ops } as any) as any; assert.ok(r.ok, JSON.stringify(r.error)) }
  make({ op: "mesh.plane", name: "prado", size: [2, 2] }, { op: "mesh.strands", name: "hierba", on: "prado", length: 0.05, width: 0.004, count: 40_000, segments: 2 }, { op: "mesh.box", name: "caja", size: [1 / 3, 1 / 7, 1 / 9] })
  const saved = k.io({ action: "save", file: "prado.kulture.json" } as any) as any, before = k.doc.state.objects
  assert.ok(saved.bytes < 8_000_000, String(saved.bytes))
  k.io({ action: "new", force: true } as any)
  k.io({ action: "open", file: "prado" } as any)
  const after = k.doc.state.objects
  assert.deepEqual([...after.keys()], [...before.keys()])
  const a = before.get("hierba")!.mesh!, b = after.get("hierba")!.mesh!
  assert.deepEqual([b.nv, b.nf, b.regions], [a.nv, a.nf, a.regions])
  assert.ok(a.P.every((v, i) => Math.abs(v - b.P[i]) <= 5.1e-10))
  // Las mallas normales se guardan exactas
  assert.deepEqual(after.get("caja")!.mesh!.P, before.get("caja")!.mesh!.P)
  assert.throws(() => k.io({ action: "open", file: "pardo", force: true } as any), (e: any) => e.code === "not_found" && /prado\.kulture\.json/.test(e.details.hint))
})

test("guardar sin extensión, pedir ayuda con el objeto entero y terminar sin cerrar el motor", async () => {
  const k = fresh()
  assert.equal(k.do({ ops: [{ op: "mesh.box", name: "caja", size: 1 }] }).ok, true)
  const saved = await k.io({ action: "save", file: "escena" }) as any
  assert.match(saved.file, /escena\.kulture\.json$/, "con otra extensión la lista de proyectos no lo enseñaría")
  assert.equal((await k.io({ action: "open", file: "escena" }) as any).ok, true)
  assert.deepEqual(k.help({ topic: "mesh.box" } as any), k.help("mesh.box"))
  assert.deepEqual(k.help({} as any), k.help())
  // Un guion de Node que exporta con texturas acaba solo: el hilo que hornea no lo deja colgado
  const code = `
    const { Kulture } = await import(${JSON.stringify(new URL("../src/engine.ts", import.meta.url).href)})
    const k = new Kulture(${JSON.stringify(k.root)})
    k.do({ ops: [{ op: "mesh.box", name: "caja", size: 1 }, { op: "material.create", name: "m", preset: "walnut" }, { op: "material.assign", target: "caja", material: "m" }] })
    const r = await k.io({ action: "export", file: "caja.glb" })
    console.log(r.ok, r.images)`
  const out = execFileSync(process.execPath, ["--input-type=module", "-e", code], { timeout: 30000, encoding: "utf8", env: { ...process.env, NODE_TEST_CONTEXT: undefined } })
  assert.match(out, /^true [1-9]/)
})

test("un material se hace de nuevo desde otro ya hecho sin soltarse de sus objetos, y los que sobran se borran", () => {
  const k = fresh(), go = (...ops: object[]) => k.do({ ops } as any) as any, mat = (id: string) => k.doc.state.materials.get(id)
  assert.ok(go({ op: "material.create", name: "Mesa", preset: "oak" }, { op: "material.create", name: "suelto" }, { op: "material.create", name: "otro" }, { op: "mesh.box", name: "tablero", size: [1, 1, 0.1], material: "mesa" }).ok)
  const r = go({ op: "material.update", id: "mesa", preset: "walnut", wear: 0.4, scale: 0.5 })
  assert.ok(r.ok, JSON.stringify(r.error))
  // Igual que hacerlo de cero, salvo el nombre
  assert.ok(go({ op: "material.create", name: "nuevo", preset: "walnut", wear: 0.4, scale: 0.5 }).ok)
  const plain = (id: string): object => ({ ...mat(id), id: "", name: "", rev: 0 })
  assert.deepEqual(plain("mesa"), plain("nuevo"))
  assert.equal(mat("mesa")!.name, "Mesa")
  assert.deepEqual(k.doc.state.objects.get("tablero")!.materials, ["mesa"])
  // Más o menos gastado, sin tocar lo demás ni juntar dos capas de desgaste
  const { color } = mat("mesa")!, names = () => mat("mesa")!.layers!.map((l) => l.name)
  assert.ok(go({ op: "material.update", id: "mesa", wear: 0.9, dirt: 0.5 }).ok)
  assert.deepEqual([mat("mesa")!.color, names().filter((n) => n === "wear").length, names().at(-1)], [color, 1, "dirt"])
  assert.ok(go({ op: "material.update", id: "mesa", wear: 0 }).ok)
  assert.ok(!names().includes("wear") && names().includes("dirt"))
  const { error } = go({ op: "material.update", id: "mesa", scale: 2 })
  assert.equal(error.path, "scale")
  assert.ok(go(error.example).ok, "el ejemplo del error vale")
  // Borrar: el que se usa, no; los que sobran, de una vez; y se deshace
  assert.match(go({ op: "material.delete", id: "mesa" }).error.message, /tablero/)
  assert.deepEqual(go({ op: "material.delete", id: "suelto" }).results[0].deleted, ["suelto"])
  assert.deepEqual(go({ op: "material.delete", unused: true }).results[0].deleted.sort(), ["nuevo", "otro"])
  assert.deepEqual([...k.doc.state.materials.keys()], ["default", "mesa"])
  assert.equal(go({ op: "material.delete", unused: true }).error.code, "no_effect")
  assert.equal(go({ op: "material.delete", id: "default" }).error.code, "unsupported")
  k.history({ action: "undo" })
  assert.ok(mat("otro"))
  // Lo que nombra el guion de un componente no sobra, aunque su pieza esté repintada
  assert.ok(go({ op: "material.create", name: "pino" }, { op: "material.create", name: "gris" }, { op: "component.create", name: "banco", script: "mesh.box('asiento', { size: [1, 0.3, args.alto], material: 'pino' })", params: { alto: 0.5 } }).ok)
  const seat = [...k.doc.state.objects.values()].find((o) => o.materials.includes("pino"))!.id
  assert.ok(go({ op: "material.assign", target: seat, material: "gris" }).ok)
  assert.match(go({ op: "material.delete", id: "pino" }).error.message, /componente "banco"/)
  go({ op: "material.delete", unused: true })
  assert.ok(mat("pino"))
  assert.match(go({ op: "material.remove", id: "gris" }).error.message + JSON.stringify(go({ op: "material.remove", id: "gris" }).error), /material\.delete/)
})
