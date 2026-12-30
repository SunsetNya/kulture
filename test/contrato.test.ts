// Lo que Kulture contesta a una IA: medidas de verdad, nada que se calle y errores que llevan a la solución.
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Kulture } from "../src/engine.ts"
import { test } from "node:test"
import assert from "./asegura.ts"
import { spawnSync } from "node:child_process"
import { fileURLToPath } from "node:url"
import { PolyMesh } from "../src/mesh/mesh.ts"
import { meshHealth } from "../src/query/ask.ts"
import { fresh } from "./ayuda.ts"

type Op = Record<string, unknown>
const run = (k: any, ...ops: Op[]): any => {
  const r = k.do({ ops })
  assert.ok(r.ok, JSON.stringify(r.error))
  return r
}
/** El error que da algo, venga lanzado o en la respuesta. */
const error = async (fn: () => any): Promise<any> => {
  try {
    const r = await fn()
    assert.equal(r?.ok, false, `tenía que fallar y dio ${JSON.stringify(r)?.slice(0, 300)}`)
    return r.error
  } catch (e: any) {
    if (typeof e.toJSON !== "function") throw e
    return e.toJSON()
  }
}

test("los nombres valen tal como se escribieron, también en otro lote", async () => {
  const k: any = fresh()
  run(k, { op: "material.create", name: "Latón Viejo", color: "#a08040" }, { op: "mesh.box", name: "Caja Fuerte", size: 0.2 }, { op: "camera.create", name: "Cámara Uno", at: [1, -1, 1], lookAt: [0, 0, 0] })
  assert.deepEqual([...k.doc.state.objects.keys()], ["caja-fuerte", "camara-uno"])
  // Otro lote, como quien vuelve al rato: los nombres de antes siguen valiendo
  run(k, { op: "material.assign", target: "Caja Fuerte", material: "Latón Viejo" })
  assert.deepEqual(k.doc.state.objects.get("caja-fuerte").materials, ["laton-viejo"])
  const s = k.do({ script: `mesh.box('Bisagra Ñ', { size: 0.05, parent: 'Caja Fuerte' })\nreturn [find('Caja F*').length, find('BISAGRA*')[0], exists('Caja Fuerte'), exists('Otra Caja'), find('bisagra ñ')[0]]` })
  assert.deepEqual(s.value.map((x: any) => x?.id ?? x), [1, "bisagra-n", true, false, "bisagra-n"])
  assert.equal(k.ask({ what: "object", id: "Caja Fuerte" }).id, "caja-fuerte")
  assert.equal(k.ask({ what: "materials", id: "Latón Viejo" }).material.id, "laton-viejo")
  assert.ok(k.look({ focus: "Caja Fuerte", only: true, size: 200 }).png.length > 500)
  assert.equal((await k.render({ camera: "Cámara Uno", focus: ["Caja Fuerte"], width: 64, samples: 1, denoise: false, wait: 20 })).camera?.id ?? "camara-uno", "camara-uno")
  // Lo que no existe sigue siendo un error, con el nombre que se escribió
  const e = await error(() => k.ask({ what: "object", id: "Caja Fuertes" }))
  assert.match(e.message, /"Caja Fuertes"/)
  assert.match(e.hint, /¿Quisiste decir "caja-fuerte"\?/)
})

test("un punto de control devuelve su estado aunque se haya deshecho y seguido por otro camino", () => {
  const k: any = fresh(), at = () => k.doc.state.objects.get("a").t
  run(k, { op: "mesh.box", name: "a", size: 1 })
  for (let i = 0; i < 3; i++) run(k, { op: "object.transform", target: "a", move: [0, 0, 1] })
  k.history({ action: "checkpoint", name: "bueno" })
  k.history({ action: "undo", steps: 2 })
  // Mientras siga en el historial, se vuelve a él
  assert.equal(k.history({ action: "restore", name: "bueno" }).note, undefined)
  assert.deepEqual(at(), [0, 0, 3])
  k.history({ action: "undo", steps: 2 })
  for (let i = 0; i < 4; i++) run(k, { op: "object.transform", target: "a", move: [10, 0, 0] })
  const r = k.history({ action: "restore", name: "bueno" })
  assert.deepEqual([r.ok, at()], [true, [0, 0, 3]])
  assert.match(r.note, /paso nuevo/)
  k.history({ action: "undo" })
  assert.deepEqual(at(), [40, 0, 1])
})

test("volumen, área y longitud son los de verdad aunque el objeto esté escalado", () => {
  const k: any = fresh()
  run(k, { op: "mesh.box", name: "c", size: 1 }, { op: "object.transform", target: "c", scale: [2, 2, 3] }, { op: "object.empty", name: "g", children: ["c"] }, { op: "object.transform", target: "g", scale: 0.5 })
  const h = k.ask({ what: "health", object: "c" }).health.c
  assert.deepEqual([h.volume, h.area], [1.5, 8])
  assert.deepEqual(k.ask({ what: "object", id: "c" }).health.volume, 1.5)
  // Un grupo da la salud de lo que lleva dentro
  assert.deepEqual(Object.keys(k.ask({ what: "health", object: "g" }).health), ["c"])
  assert.equal(k.ask({ what: "select", object: "c", faces: "front" }).area, 1.5)
  assert.equal(k.ask({ what: "select", object: "c", edges: { boundaryOf: "front" } }).length, 5)
  // Y lo que cuenta una booleana, en directo o viva
  run(k, { op: "mesh.box", name: "t", size: [0.5, 5, 0.5] })
  assert.deepEqual(run(k, { op: "modifier.add", target: "c", type: "boolean", tool: "t" }).results[0].volume, { before: 1.5, after: 1.25 })
  run(k, { op: "modifier.remove", target: "c", type: "boolean" })
  assert.deepEqual(run(k, { op: "mesh.boolean", target: "c", tool: "t", mode: "difference" }).results[0].volume, { before: 1.5, after: 1.25 })
})

test("ask, io y session no se callan lo que no entienden", async () => {
  const k: any = fresh()
  run(k, { op: "mesh.box", name: "c", size: 1 }, { op: "mesh.box", name: "d", size: 1, at: [3, 0, 0] })
  for (const q of [{ what: "object" }, { what: "select", faces: "top" }, { what: "texture" }, { what: "skin" }]) {
    const e = await error(() => k.ask(q))
    assert.equal(e.code, "bad_params", JSON.stringify(q))
    assert.match(`${e.message} ${e.hint}`, /object.*Objetos de la escena: c, d/s)
  }
  assert.deepEqual(Object.keys(k.ask({ what: "health", object: ["c"] }).health), ["c"])
  for (const [q, re] of [
    [{ what: "select", object: "c", faces: 5 }, /selección de caras/], [{ what: "select", object: "c" }, /Falta la selección/], [{ what: "select", object: "c", faces: "top", edges: "sharp" }, /cada vez/],
    [{ what: "select", object: "c", edge: "sharp" }, /`edges`/], [{ what: "health", objects: "c" }, /`object`/], [{ what: "scene", detail: true }, /detail/], [{ what: "object", id: { a: 1 } }, /id de un objeto/], [{ what: "contacts", tolerance: -1 }, /≥ 0/],
  ] as [Op, RegExp][]) {
    const e = await error(() => k.ask(q))
    assert.equal(e.code, "bad_params", JSON.stringify(q))
    assert.match(`${e.message} ${e.hint}`, re)
  }
  const s = await error(() => k.io({ action: "save", name: "mi-taza" }))
  assert.match(s.message, /"name".*`file`/)
  assert.match((await error(() => k.io({ action: "export", format: "glb", scale: 2 }))).message, /"scale"/)
  assert.match((await error(() => k.session({ nombre: "x" }))).message, /"nombre"/)
})

test("la ayuda y los errores entienden los nombres de otros programas", async () => {
  const k: any = fresh()
  for (const [topic, op] of [["bridge", "mesh.bridge"], ["loopcut", "mesh.loopcut"], ["loop cut", "mesh.loopcut"], ["boolean", "mesh.boolean"], ["Bevel", "mesh.bevel"], ["fillet", "mesh.bevel"], ["decal", "material.decal"]]) assert.equal(k.help(topic).ops[0].op, op, topic)
  assert.match(k.help("bevel").also, /modifier\.add.*"bevel"/)
  assert.deepEqual(k.help("modifiers").ops.map((o: any) => o.op), k.help("modifier").ops.map((o: any) => o.op))
  assert.ok(k.help("edge").forms.length > 4)
  assert.match((await error(() => k.help("create"))).message, /clay\.create.*rig\.create/)
  // Las familias salen del registro: ninguna se queda fuera
  for (const f of Object.keys(k.help().families)) assert.ok((await error(() => k.help("zzz"))).hint.includes(f), f)
  const B = { op: "mesh.box", name: "c", size: 1 }, T = { op: "mesh.box", name: "d", size: 0.5, at: [0.5, 0, 0] }
  for (const [ops, good] of [
    [[{ ...B, position: [0, 0, 1] }], "at"], [[{ op: "mesh.cylinder", radius: 1, depth: 2 }], "height"], [[B, T, { op: "modifier.add", target: "c", type: "boolean", object: "d" }], "tool"], [[B, T, { op: "modifier.add", target: "c", type: "boolean", tool: "d", operation: "DIFFERENCE" }], "mode"],
    [[B, { op: "mesh.bevel", target: "c", amount: 0.1 }], "width"], [[B, { op: "mesh.inset", target: "c", faces: "top", thickness: 0.1 }], "amount"], [[{ op: "material.create", name: "m", baseColor: "red" }], "color"],
  ] as [Op[], string][]) {
    const e = await error(() => k.do({ ops }))
    assert.ok(e.message.includes(`Aquí se llama \`${good}\``), `${e.message} (esperaba ${good})`)
  }
  // El ejemplo es del mismo tipo que lo que se intentaba
  assert.equal((await error(() => k.do({ ops: [B, T, { op: "modifier.add", target: "c", type: "boolean", object: "d" }] }))).example.type, "boolean")
})

test("exportar un grupo exporta lo que lleva dentro, y un nombre que no existe es un error", async () => {
  const k: any = fresh()
  run(k, { op: "mesh.box", name: "a", size: 1 }, { op: "mesh.box", name: "b", size: 1, at: [2, 0, 0] }, { op: "mesh.box", name: "fuera", size: 1, at: [9, 0, 0] }, { op: "object.empty", name: "g", children: ["a", "b"] }, { op: "object.set", target: "b", visible: false })
  assert.equal((await k.io({ action: "export", format: "stl", objects: "g" })).triangles, 12)
  const hidden = await k.io({ action: "export", format: "glb", objects: ["a", "b"] })
  assert.equal(hidden.objects, 2)
  assert.match(hidden.warnings[0], /"b" estaba oculto/)
  assert.match((await error(() => k.io({ action: "export", format: "glb", objects: ["a", "bb"] }))).message, /"bb"/)
  run(k, { op: "object.empty", name: "vacio" })
  assert.match((await error(() => k.io({ action: "export", format: "obj", objects: ["vacio"] }))).message, /ninguna malla/)
})

test("look encuadra lo oculto que se pide por su nombre y dice que lo está", () => {
  const k: any = fresh()
  run(k, { op: "mesh.box", name: "c", size: 0.1 }, { op: "mesh.box", name: "t", size: 0.02, at: [0.05, 0, 0] }, { op: "modifier.add", target: "c", type: "boolean", tool: "t" })
  const blank = k.look({ view: "top", focus: "c", size: 256 }).info
  assert.equal(blank.warnings, undefined)
  for (const only of [false, true]) {
    const { info } = k.look({ view: "top", focus: "t", only, size: 256 })
    assert.deepEqual([info.framed.center, info.framed.size], [[0.05, 0, 0], [0.02, 0.02, 0.02]])
    assert.match(info.warnings[0], /"t" está oculto/)
    const t = info.objects.find((o: any) => o.id === "t")
    assert.ok(t.px[2] - t.px[0] > 150, JSON.stringify(t))
  }
})

test("la salud de una malla cuenta las caras cruzadas", () => {
  const quad = (...v: number[][]) => meshHealth(new PolyMesh(v.flat(), [0, 4], [0, 1, 2, 3], [0], [0], [""])) as any
  assert.equal(quad([0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]).ok, true)
  // Pajaritas: dos vértices cambiados de orden (las dos mitades se anulan) y una con un lado mayor que el otro
  for (const bow of [quad([0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 0]), quad([0, 0, 0], [1, 0, 0], [0, 0.3, 0], [1, 1, 0])]) {
    assert.deepEqual([bow.ok, bow.crossedFaces, bow.degenerateFaces], [false, 1, 0])
    assert.match(bow.problems.join(), /cruzadas/)
  }
  // Una cara doblada en el espacio (una silla de montar) no está cruzada, y una sin superficie es otra cosa
  assert.equal(quad([0, 0, 0], [1, 0, 0.4], [1, 1, 0], [0, 1, 0.4]).crossedFaces, undefined)
  const flat = quad([0, 0, 0], [1, 0, 0], [2, 0, 0], [3, 0, 0])
  assert.deepEqual([flat.crossedFaces, flat.degenerateFaces], [undefined, 1])
})

test("la línea de comandos contesta en JSON también cuando el argumento está mal", () => {
  const cli = (...args: string[]) => spawnSync(process.execPath, [fileURLToPath(new URL("../src/cli.ts", import.meta.url)), ...args], { env: { ...process.env, KULTURE_PORT: "1" }, encoding: "utf8" })
  for (const [args, code] of [[["do", "@noexiste.json"], "not_found"], [["ask", "{mal}"], "bad_json"], [["run", fileURLToPath(import.meta.url), "{mal}"], "bad_json"], [["run", "noexiste.js"], "not_found"]] as [string[], string][]) {
    const r = cli(...args)
    assert.equal(JSON.parse(r.stdout).error.code, code, args.join(" "))
    assert.equal(r.stderr.replace(/.*Warning.*\n?|\(Use `node.*\n?/g, ""), "")
  }
})

test("la ayuda trae varios temas de una vez, y uno que no existe no estropea los demás", () => {
  const k = new Kulture(mkdtempSync(join(tmpdir(), "kulture-"))), one = k.help("mesh.loft"), many = k.help(["mesh.loft", "script", "noexiste"])
  assert.deepEqual(many.topics["mesh.loft"], one)
  assert.ok(many.topics.script.language)
  assert.equal(many.topics.noexiste.error.code, "not_found")
  assert.deepEqual(k.help({ topic: "mesh.loft, script" }).topics.script, many.topics.script)
  assert.deepEqual(k.help(["mesh.loft"]), one)
})
