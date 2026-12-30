// No perder el trabajo: lo que no se había guardado sobrevive a un cierre de golpe, las versiones de antes siguen ahí y ningún archivo queda a medias.

import { test } from "node:test"
import assert from "./asegura.ts"
import { spawn } from "node:child_process"
import { appendFileSync, closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, statSync, truncateSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Kulture } from "../src/engine.ts"
import { type Obj, type State, evaluatedMesh, worldMatrix } from "../src/core/doc.ts"
import { Journal, cardOf, recovered, stepsOf } from "../src/io/journal.ts"
import { writeSafe } from "../src/io/safe.ts"
import { Desk } from "../src/side/desk.ts"
import { lostWork } from "../src/side/diary.ts"

const place = (): string => mkdtempSync(join(tmpdir(), "kulture-guardado-"))
const ok = (r: any): any => { assert.ok(r.ok !== false, JSON.stringify(r.error)); return r }
/** Lo que se ve de una escena: cada malla en su sitio, y lo demás tal cual. */
const seen = (s: State): unknown => [...s.objects.values()].map((o: Obj) => { const m = o.mesh && evaluatedMesh(o); return { id: o.id, name: o.name, parent: o.parent, t: o.t, r: o.r, s: o.s, visible: o.visible, off: o.off, tags: o.tags, painted: o.sheets && Object.entries(o.sheets.of).map(([k, x]) => [k, x.wide, x.by, Array.from(x.data)]), materials: o.materials, tags: o.tags, smooth: o.smooth, world: worldMatrix(s, o), P: m && Array.from(m.P), FV: m && Array.from(m.FV), regions: m?.regions, mods: o.modifiers.map((x) => x.type), light: o.light, camera: o.camera, curve: o.curve, bones: o.rig?.bones, pose: o.rig?.pose, clips: o.rig?.clips, skin: o.skin && [o.skin.rig, o.skin.mode, Array.from(o.skin.w)], motion: o.motion, morphs: o.morphs && Object.keys(o.morphs.keys), marks: Object.keys(o.marks?.of ?? {}), made: o.component && [o.component.args, Object.keys(o.component.made)] } })
const same = (a: State, b: State, what: string): void => { assert.deepEqual(JSON.parse(JSON.stringify(seen(a))), JSON.parse(JSON.stringify(seen(b))), what); assert.deepEqual([...a.materials.values()].map(({ rev: _r, ...m }) => m), [...b.materials.values()].map(({ rev: _r, ...m }) => m), what); assert.deepEqual(a.scene, b.scene, what) }

/** Una escena con de todo, en unos cuantos pasos. */
const STEPS: any[][] = [
  [{ op: "material.create", name: "roble", preset: "wood" }, { op: "mesh.sphere", name: "bola", radius: 0.5, segments: 48, rings: 32, material: "roble" }, { op: "object.duplicate", target: "bola", name: "bola", count: 9, move: [1.2, 0, 0] }],
  [{ op: "component.create", kind: "chair", name: "silla", at: [0, 2, 0] }, { op: "curve.create", name: "via", points: [[0, 0, 1], [1, 0, 2], [2, 0, 1]] }, { op: "mesh.tube", name: "cable", radius: 0.02, path: { curve: "via" } }],
  [{ op: "mesh.cylinder", name: "tubo", radius: 0.1, height: 1.2, segments: 8, at: [-2, 0, 0.6] }, { op: "mesh.refine", target: "tubo", size: 0.25 }, { op: "rig.create", name: "huesos", bones: [{ name: "a", parent: null, head: [-2, 0, 0], tail: [-2, 0, 0.6] }, { name: "b", parent: "a", head: [-2, 0, 0.6], tail: [-2, 0, 1.2] }], bind: ["tubo"] }, { op: "rig.pose", target: "huesos", bones: { b: { rotate: [40, 0, 0] } } }],
  [{ op: "mesh.box", name: "marco", size: 1, at: [0, -3, 0.5] }, { op: "mesh.box", name: "hueco", size: [0.4, 2, 0.4], at: [0, -3, 0.5] }, { op: "modifier.add", target: "marco", type: "boolean", tool: "hueco" }, { op: "anim.tween", target: "bola.3", move: [0, 0, 1], start: 0, end: 1 }, { op: "light.create", name: "sol", type: "sun", at: [2, -2, 5] }],
  [{ op: "object.delete", target: "bola.5" }, { op: "sculpt.grab", target: "bola", from: [0, 0, 0.5], to: [0, 0, 0.9], radius: 0.3 }, { op: "mesh.mark", target: "bola.2", mark: "musgo", mask: { noise: { size: 0.1 } } }, { op: "mesh.paint", target: "bola.3", formula: { r: "u", g: "v", b: "w" } }, { op: "mesh.paint", target: "marco", each: "face" }, { op: "object.collect", name: "borrador", add: "bola.7", visible: false }, { op: "scene.set", exposure: 0.7 }],
]

test("el diario apunta solo lo que cambia, y de él sale la escena igual en cualquier paso", async () => {
  const k: any = new Kulture(place()), dir = join(k.root, "d"), states: State[] = [], j = new Journal(dir, k.doc.state, { v: 1, pid: 1, name: "x", steps: 0, objects: 0, label: "", agent: "", at: 0, dirty: true })
  const bytes = STEPS.map((ops, i) => { ok(k.do({ ops, label: `paso ${i + 1}` })); states.push(k.doc.state); return j.keep(k.doc.state, { seq: i, label: `paso ${i + 1}`, agent: "ana", name: "taller", dirty: true }) })
  // Mover una pieza de quince es una línea corta, por mucho que pesen las demás
  ok(k.do({ ops: [{ op: "object.transform", target: "bola.4", move: [0, 0, 1] }] }))
  const little = j.keep(k.doc.state, { seq: 9, label: "mover", agent: "ana", name: "taller", dirty: true })
  assert.ok(little < 1500 && bytes[0] > 20 * little, `${bytes} y ${little}`)
  ok(k.history({ action: "undo" }))
  j.keep(k.doc.state, { seq: 10, label: "deshacer", agent: "ana", name: "taller", dirty: true })
  await j.close()
  assert.equal(cardOf(dir)!.steps, 7)
  assert.deepEqual(stepsOf(dir).map((s) => s.label), ["paso 1", "paso 2", "paso 3", "paso 4", "paso 5", "mover", "deshacer"])
  for (const [i, s] of states.entries()) same(recovered(dir, i + 1).state, s, `paso ${i + 1}`)
  same(recovered(dir).state, k.doc.state, "el último, después de deshacer")
  // Lo recuperado sigue vivo: el corte sigue a su herramienta y el cable a su curva
  const b: any = new Kulture(k.root)
  b.doc = recovered(dir)
  const faces = evaluatedMesh(b.doc.state.objects.get("marco")).nf
  ok(b.do({ ops: [{ op: "object.transform", target: "hueco", move: [5, 0, 0] }, { op: "component.update", target: "silla", args: { slats: 6 } }] }))
  assert.ok(evaluatedMesh(b.doc.state.objects.get("marco")).nf < faces)
})

test("un diario cortado, con la última línea a medias o con listas que no llegaron al disco, da el último paso entero", async () => {
  const k: any = new Kulture(place()), make = async (name: string): Promise<string> => {
    const dir = join(k.root, name), j = new Journal(dir, k.doc.state, { v: 1, pid: 1, name: "x", steps: 0, objects: 0, label: "", agent: "", at: 0, dirty: true })
    for (let i = 1; i <= 3; i++) { ok(k.do({ ops: [{ op: "mesh.sphere", name: `${name}${i}`, radius: i + name.charCodeAt(0) / 10, segments: 40, rings: 30 }] })); j.keep(k.doc.state, { seq: i, label: `p${i}`, agent: "a", name: "x", dirty: true }) }
    await j.close()
    return dir
  }, spheres = (dir: string): number => [...recovered(dir).state.objects.keys()].length
  const a = await make("a"), all = spheres(a), text = readFileSync(join(a, "pasos.jsonl"))
  truncateSync(join(a, "pasos.jsonl"), text.length - 40)
  assert.equal(spheres(a), all - 1, "una línea a medias no cuenta")
  const b = await make("b"), many = spheres(b)
  truncateSync(join(b, "listas.bin"), statSync(join(b, "listas.bin")).size - 5000)
  assert.equal(spheres(b), many - 1, "las listas del último paso no están enteras")
  const c = await make("c"), lists = readFileSync(join(c, "listas.bin")), half = spheres(c)
  lists.fill(0, lists.length - 20_000)
  writeFileSync(join(c, "listas.bin"), lists)
  assert.equal(spheres(c), half - 1, "ceros donde había números")
  appendFileSync(join(a, "pasos.jsonl"), "basura\n")
  assert.equal(spheres(a), all - 1)
  assert.throws(() => { writeFileSync(join(a, "pasos.jsonl"), "nada"); recovered(a) }, /no hay nada que recuperar/)
})

/** Un servidor en otro proceso, que hace unos pasos y al que se mata sin avisar. */
async function killed(root: string, ops: any[][], { before = "", wait = 500 } = {}): Promise<void> {
  const src = new URL("../src/", import.meta.url).href, code = `
    const { Kulture } = await import(${JSON.stringify(src)} + "engine.ts"), { Desk } = await import(${JSON.stringify(src)} + "side/desk.ts"), k = new Kulture(${JSON.stringify(root)}), d = new Desk(k)
    ${before}
    for (const ops of ${JSON.stringify(ops)}) { const r = await d.do({ ops, agent: "ana", label: "paso" }); if (!r.ok) { console.log("MAL " + JSON.stringify(r.error)); process.exit(1) } }
    console.log("HECHO"); setInterval(() => {}, 1000)`
  const child = spawn(process.execPath, ["--input-type=module", "-e", code], { stdio: ["ignore", "pipe", "inherit"], env: { ...process.env, KULTURE_THREADS: "off", KULTURE_GPU: "off" } })
  await new Promise<void>((done, fail) => { let out = ""; child.stdout.on("data", (b) => { out += b; if (out.includes("HECHO")) done(); if (out.includes("MAL")) fail(new Error(out)) }); child.on("exit", () => fail(new Error(`salió: ${out}`))) })
  await new Promise((r) => setTimeout(r, wait))
  await new Promise((r) => { child.on("exit", r); child.kill("SIGKILL") })
}

test("un cierre de golpe no se lleva nada: al volver se ofrece, se recupera igual y no se vuelve a ofrecer", { timeout: 60_000 }, async () => {
  const root = place(), truth: any = new Kulture(root)
  for (const ops of STEPS) ok(truth.do({ ops }))
  await killed(root, STEPS)
  const k: any = new Kulture(root), d = new Desk(k)
  try {
    const hello: any = await d.session({ agent: "berto" })
    assert.equal(hello.unsaved.pending.length, 1)
    assert.ok(hello.unsaved.pending[0].last === "ana: paso" && hello.unsaved.pending[0].steps >= 1 && hello.unsaved.pending[0].objects === truth.doc.state.objects.size, JSON.stringify(hello.unsaved))
    // Quien no se presenta también se entera, una vez
    assert.ok(((await d.ask({ what: "scene", agent: "carla" })) as any).unsaved)
    assert.equal(((await d.ask({ what: "scene", agent: "carla" })) as any).unsaved, undefined)
    const r: any = await d.io({ ...hello.unsaved.example, agent: "berto" })
    assert.ok(r.ok && r.objects === truth.doc.state.objects.size, JSON.stringify(r))
    same(k.doc.state, truth.doc.state, "lo recuperado")
    assert.ok(k.doc.isDirty(), "todavía no está guardado")
    assert.equal(((await d.session({ agent: "berto" })) as any).unsaved, undefined, "ya no se ofrece")
    const none: any = await d.io({ action: "recover" })
    assert.ok(none.ok && !none.pending.length && none.before[0].id === hello.unsaved.pending[0].id, "ya no hay nada pendiente, y lo recuperado se puede volver a abrir por su id")
    // Y lo recuperado, mientras no se guarde, está otra vez en el diario
    assert.ok(d.diary.dir && existsSync(join(d.diary.dir, "pasos.jsonl")))
    ok(await d.io({ action: "save", file: "salvado" }))
    await d.diary.flush()
    assert.equal(d.diary.dir, undefined, "guardado: no hace falta")
  } finally {
    await d.close()
    await k.close()
  }
  assert.deepEqual(lostWork(root), [])
})

test("recuperar un paso anterior no quita los de después, y una ficha estropeada no se lleva el diario", { timeout: 60_000 }, async () => {
  const root = place()
  await killed(root, [0, 1, 2, 3, 4].map((i) => [{ op: "mesh.box", name: `c${i}`, size: 0.1 }]))
  const [lost] = lostWork(root), old = new Date(Date.now() - 300e3)
  // Un corte de luz puede dejar la ficha a ceros: lo que dice sale de los pasos. Y aunque lleve rato parado, no se borra
  writeFileSync(join(lost.dir, "sesion.json"), Buffer.alloc(300))
  for (const f of readdirSync(lost.dir)) utimesSync(join(lost.dir, f), old, old)
  const k: any = new Kulture(root), d = new Desk(k)
  try {
    const said: any = await d.session({ agent: "ana" })
    assert.deepEqual([said.unsaved.pending[0].steps, said.unsaved.pending[0].objects], [5, 5])
    ;(d.diary as any).sweep()
    assert.ok(existsSync(lost.dir))
    const r: any = ok(await d.io({ action: "recover", step: -3 }))
    assert.deepEqual([r.objects, r.step, r.of], [2, 2, 5])
    assert.match(r.note, new RegExp(lost.id))
    assert.equal(ok(await d.io({ action: "recover", id: lost.id, force: true })).objects, 5, "los de después siguen ahí")
  } finally {
    await d.close()
    await k.close()
  }
})

test("si otro ha cambiado el archivo, guardar encima lo dice, y el diario no parte de lo que no es", { timeout: 60_000 }, async () => {
  const root = place(), a: any = new Kulture(root), b: any = new Kulture(root), d = new Desk(b)
  try {
    ok(a.do({ ops: [{ op: "mesh.box", name: "uno", size: 1 }] }))
    assert.equal(ok(a.io({ action: "save", file: "comun" })).warnings, undefined)
    ok(await d.io({ action: "open", file: "comun" }))
    ok(a.do({ ops: [{ op: "object.set", target: "uno", name: "otro" }] }))
    assert.equal(ok(a.io({ action: "save" })).warnings, undefined, "el suyo propio no extraña")
    ok(await d.do({ ops: [{ op: "mesh.box", name: "dos", size: 1 }], agent: "berto" }))
    await d.diary.flush()
    same(recovered(d.diary.dir!).state, b.doc.state, "lo que hay aquí, no lo que ha escrito el otro")
    assert.match(ok(await d.io({ action: "save" })).warnings[0], /ha cambiado en el disco.*versión 1/)
    assert.equal(ok(await d.io({ action: "save" })).warnings, undefined)
    ok(a.io({ action: "new", force: true }))
    ok(a.do({ ops: [{ op: "mesh.box", name: "x", size: 1 }] }))
    assert.match(ok(a.io({ action: "save", file: "comun" })).warnings[0], /otro proyecto/)
  } finally {
    await d.close()
    await Promise.all([a.close(), b.close()])
  }
})

test("partiendo de un proyecto guardado se apunta solo lo de después, y vale aunque el proyecto se haya guardado encima", { timeout: 60_000 }, async () => {
  const root = place(), first: any = new Kulture(root)
  ok(first.do({ ops: STEPS[0] }))
  ok(first.io({ action: "save", file: "casa/mesa" }))
  await killed(root, [[{ op: "object.transform", target: "bola.4", move: [0, 0, 3] }], [{ op: "mesh.box", name: "nueva", size: 1 }]], { before: `await d.io({ action: "open", file: "casa/mesa" })` })
  const dir = join(root, ".kulture", "diario"), own = join(dir, readdirSync(dir)[0])
  assert.ok(!existsSync(join(own, "listas.bin")) || statSync(join(own, "listas.bin")).size < 4000, "las bolas ya estaban en el proyecto")
  // Mientras tanto, otro guarda otra cosa con el mismo nombre
  const other: any = new Kulture(root)
  ok(other.do({ ops: [{ op: "mesh.box", name: "otra", size: 1 }] }))
  ok(other.io({ action: "save", file: "casa/mesa" }))
  const k: any = new Kulture(root), r = ok(k.io({ action: "recover" }))
  assert.ok(r.file.endsWith("mesa.kulture.json"))
  assert.deepEqual([...k.doc.state.objects.keys()], [...first.doc.state.objects.keys(), "nueva"])
  assert.ok(Math.abs(k.doc.state.objects.get("bola.4").t[2] - first.doc.state.objects.get("bola.4").t[2] - 3) < 1e-9)
  // Un paso antes
  assert.throws(() => k.io({ action: "recover" }), (e: any) => e.code === "unsaved")
  ok(k.io({ action: "save" }))
  const back = ok(k.io({ action: "recover", id: r.document, step: -1 }))
  assert.ok(back.step === 1 && !k.doc.state.objects.has("nueva"))
  assert.throws(() => k.io({ action: "recover", id: "nadie", force: true }), (e: any) => e.code === "not_found" && /mesa/.test(e.details.hint))
  assert.throws(() => k.io({ action: "recover", step: 99, force: true }), (e: any) => e.code === "bad_params")
  assert.equal(ok(k.io({ action: "recover", drop: "all" })).dropped.length, 1)
  assert.deepEqual(ok(k.io({ action: "recover" })).pending, [])
})

test("al cerrar bien no queda rastro si estaba guardado, y si no, se ofrece la próxima vez", async () => {
  const root = place(), k: any = new Kulture(root), d = new Desk(k)
  ok(await d.do({ ops: [{ op: "mesh.box", name: "a", size: 1 }] }))
  await d.diary.flush()
  assert.ok(d.diary.dir)
  ok(await d.io({ action: "save", file: "a" }))
  ok(await d.do({ ops: [{ op: "mesh.box", name: "b", size: 1 }] }))
  await d.close()
  await k.close()
  const left = lostWork(root)
  // El proceso sigue vivo: solo se da por perdido cuando deja de dar señales
  assert.deepEqual(left, [])
  const dir = join(root, ".kulture", "diario"), [own] = readdirSync(dir)
  const card = cardOf(join(dir, own))!
  assert.ok(card.dirty && card.objects === 2)
  writeFileSync(join(dir, own, "sesion.json"), JSON.stringify({ ...card, pid: 2 ** 30 }))
  assert.equal(lostWork(root).length, 1)
})

test("guardar encima deja la versión de antes: se ven y se abren, y guardar después vuelve al proyecto", () => {
  const root = place(), k: any = new Kulture(root)
  for (const n of [1, 2, 3]) {
    ok(k.do({ ops: [{ op: "mesh.box", name: `caja${n}`, size: 1 }] }))
    const r = ok(k.io({ action: "save", ...(n === 1 ? { file: "sala" } : {}) }))
    assert.ok(r.file.endsWith("sala.kulture.json"), "sin decir dónde, en el suyo")
    // Cada una, con su hora
    const t = Date.now() - (4 - n) * 60_000
    writeFileSync(r.file, readFileSync(r.file))
    utimesSync(r.file, t / 1000, t / 1000)
  }
  const list = ok(k.io({ action: "versions", file: "sala" }))
  assert.deepEqual(list.versions.map((v: any) => v.version), [1, 2])
  const b: any = new Kulture(root)
  ok(b.io({ action: "open", file: "sala", version: 2 }))
  assert.deepEqual([...b.doc.state.objects.keys()], ["caja1"])
  assert.throws(() => b.io({ action: "open", file: "sala", version: 9 }), (e: any) => e.code === "not_found" && /Hay 2/.test(e.details.hint))
  assert.throws(() => b.io({ action: "open", file: "nada", version: 1 }), /no hay versiones/)
  ok(b.do({ ops: [{ op: "mesh.box", name: "otra", size: 1 }] }))
  assert.ok(ok(b.io({ action: "save" })).file.endsWith("sala.kulture.json"))
  assert.equal(ok(b.io({ action: "versions" })).versions.length, 3)
})

test("un archivo se cambia de golpe: ni queda a medias ni deja restos, y si no se puede escribir se dice", () => {
  const root = place(), file = join(root, "a", "b.json")
  assert.equal(writeSafe(file, "hola"), 4)
  assert.equal(writeSafe(file, [Buffer.from("ad"), Buffer.from("iós")]), 6)
  assert.equal(readFileSync(file, "utf8"), "adiós")
  assert.deepEqual(readdirSync(join(root, "a")), ["b.json"])
  mkdirSync(join(root, "a", "c"))
  assert.throws(() => writeSafe(join(root, "a", "c"), "x"), (e: any) => e.code === "bad_path" && /sigue como estaba/.test(e.details.hint))
  assert.deepEqual(readdirSync(join(root, "a")).sort(), ["b.json", "c"])
})

test("guarda también mientras otro tiene el archivo abierto", () => {
  const file = join(place(), "a.json")
  writeSafe(file, "uno")
  const fd = openSync(file, "r")
  try {
    assert.equal(writeSafe(file, "dos"), 3)
  } finally {
    closeSync(fd)
  }
  assert.equal(readFileSync(file, "utf8"), "dos")
})

test("un guion sin servidor también tiene diario si lo pide: caído de golpe se recupera, y si no le dio tiempo, queda el proyecto entero", { timeout: 60_000 }, async () => {
  const src = new URL("../src/", import.meta.url).href, run = (root: string, body: string): Promise<void> => new Promise((done) => { const p = spawn(process.execPath, ["--input-type=module", "-e", `const { Kulture } = await import(${JSON.stringify(src)} + "engine.ts"), k = new Kulture(${JSON.stringify(root)}); k.keepDiary(); const box = (n) => k.do({ ops: [{ op: "mesh.box", name: n, size: 1 }] }); ${body}`], { stdio: "ignore" }); p.on("exit", () => done()) })
  const a = place()
  await run(a, 'box("uno"); await new Promise((r) => setTimeout(r, 600)); box("dos"); await new Promise((r) => setTimeout(r, 600)); process.kill(process.pid, "SIGKILL")')
  const k: any = new Kulture(a), r = ok(k.io({ action: "recover" }))
  assert.equal(r.objects, 2)
  // Sin ceder el turno ni una vez, y con un error al final
  const b = place()
  await run(b, 'box("uno"); box("dos"); throw new Error("uy")')
  assert.deepEqual(readdirSync(join(b, "proyectos", "autoguardado")), ["sin-titulo-guion.kulture.json"])
  assert.equal(ok((new Kulture(b) as any).io({ action: "open", file: "autoguardado/sin-titulo-guion" })).objects, 2)
  // Y cerrando bien, con todo guardado, nada
  const c = place()
  await run(c, 'box("uno"); k.io({ action: "save", file: "x" }); await k.close()')
  assert.deepEqual([lostWork(c), existsSync(join(c, "proyectos", "autoguardado"))], [[], false])
})
