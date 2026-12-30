// Componentes: un guion con parámetros que se queda en la escena, se rehace al cambiarlos y no pierde lo que se le ha hecho a mano.
import { test } from "node:test"
import assert from "./asegura.ts"
import { descendants, evaluatedMesh, sceneBox, worldMatrix } from "../src/core/doc.ts"
import { m4 } from "../src/math/vec.ts"
import { KINDS } from "../src/script/library.ts"
import { fresh, ok } from "./ayuda.ts"

type Op = Record<string, unknown>
const run = (k: any, ...ops: Op[]): any => ok(k.do({ ops }))
const fails = (k: any, op: Op, re: RegExp): any => {
  const seq = k.doc.history.length, r = k.do({ ops: [op] })
  assert.equal(r.ok, false, JSON.stringify(op))
  assert.match(`${r.error.message} ${r.error.hint ?? ""}`, re)
  assert.equal(k.doc.history.length, seq, "si falla no cambia nada")
  return r.error
}
const get = (k: any, id: string): any => k.doc.state.objects.get(id)
const inside = (k: any, id: string): string[] => descendants(k.doc.state, id).map((o) => o.id)
const box = (k: any, id: string): number[][] => { const b = sceneBox(k.doc.state, [id, ...inside(k, id)]); return [b.min, b.max].map((p) => p.map((v) => Math.round(v * 1e4) / 1e4 + 0)) }
const spot = (k: any, id: string): number[] => m4.point(worldMatrix(k.doc.state, get(k, id)), [0, 0, 0]).map((v) => Math.round(v * 1e4) / 1e4 + 0)

const TABLE = `// Una mesa de cuatro patas
// alto: 0.3..1.2 del suelo a la tapa
// madera: roble | nogal
const { alto = 0.7, ancho = 1, madera = "roble" } = args
const m = material.create(madera, { color: madera === "roble" ? "#b98a55" : "#5a3a22" })
mesh.box("tapa", { size: [ancho, 0.6, 0.04], at: [0, 0, alto - 0.02], material: m })
for (const p of grid(2, 2, ancho - 0.1, 0.5)) mesh.box("pata", { size: [0.05, 0.05, alto - 0.04], at: p + [0, 0, (alto - 0.04) / 2], material: m })
return { patas: find("pata*").length }`

test("un componente se hace con su guion, dice sus parámetros y se rehace al cambiarlos", () => {
  const k: any = fresh(), r = run(k, { op: "component.create", name: "mesa", script: TABLE, args: { ancho: 1.2 }, at: [2, 0, 0], rotate: [0, 0, 90] }).results[0]
  assert.deepEqual([r.args, r.params, r.about, r.pieces, r.value], [{ alto: 0.7, ancho: 1.2, madera: "roble" }, { alto: { min: 0.3, max: 1.2, about: "del suelo a la tapa" }, madera: { options: ["roble", "nogal"] } }, "Una mesa de cuatro patas", 5, { patas: 4 }])
  assert.deepEqual(box(k, "mesa"), [[1.7, -0.6, 0], [2.3, 0.6, 0.7]])
  const ids = inside(k, "mesa"), leg = get(k, "pata").mesh
  assert.deepEqual(ids, ["tapa", "pata", "pata.2", "pata.3", "pata.4"])
  // Mismos ids, en el mismo sitio, y lo que no cambia de forma es la misma malla
  run(k, { op: "component.update", target: "mesa", args: { ancho: 2 } })
  assert.deepEqual([inside(k, "mesa"), box(k, "mesa"), get(k, "pata").mesh === leg], [ids, [[1.7, -1, 0], [2.3, 1, 0.7]], true])
  run(k, { op: "component.update", target: "mesa", args: { alto: 0.5, madera: "nogal" } })
  assert.deepEqual([box(k, "mesa")[1][2], get(k, "tapa").materials, [...k.doc.state.materials.keys()]], [0.5, ["nogal"], ["default", "nogal"]], "el material que ya no usa nadie se va")
  // Volver a los valores del guion
  run(k, { op: "component.update", target: "mesa", reset: true })
  assert.deepEqual([box(k, "mesa")[1], get(k, "mesa").component.args], [[2.3, 0.5, 0.7], {}])
  k.history({ action: "undo" })
  assert.equal(box(k, "mesa")[1][2], 0.5)
  // En las respuestas va en una línea, sin sus piezas
  assert.deepEqual(k.ask({ what: "scene" }).objects.map((o: any) => [o.id, o.component, o.pieces]), [["mesa", "mesa", 5]])
  assert.equal(k.ask({ what: "scene", each: true }).objects.length, 6)
  assert.equal(k.ask({ what: "component", id: "mesa" }).script, TABLE)
})

test("lo que no puede ser se explica, y no deja nada a medias", () => {
  const k: any = fresh()
  run(k, { op: "component.create", name: "mesa", script: TABLE }, { op: "mesh.box", name: "suelta" }, { op: "material.create", name: "gris", color: "#888888" })
  fails(k, { op: "component.update", target: "mesa", args: { alto: 3 } }, /`alto` va de 0\.3 a 1\.2 y llegó 3.*del suelo a la tapa/)
  fails(k, { op: "component.update", target: "mesa", args: { alto: "mucho" } }, /`alto` es un número/)
  fails(k, { op: "component.update", target: "mesa", args: { madera: "pino" } }, /uno de estos: "roble", "nogal"/)
  fails(k, { op: "component.update", target: "mesa", args: { altura: 1 } }, /no tiene el parámetro "altura".*alto/s)
  fails(k, { op: "component.update", target: "mesa" }, /Di qué cambia/)
  fails(k, { op: "component.update", target: "suelta", args: {} }, /no es un componente/)
  fails(k, { op: "component.create", name: "x" }, /`script`, o `like`/)
  assert.equal(fails(k, { op: "component.create", name: "x", script: "const { a = 1 } = args\nmesh.boxx('a')" }, /mesh\.boxx no existe/).line ?? 2, 2)
  fails(k, { op: "component.create", name: "x", script: "const { a = 1 } = args\ncheck(a > 1, 'a es poco')" }, /Línea 2: No se cumple: a es poco/)
  fails(k, { op: "component.create", name: "x", script: "const { a = 1 } = args", params: { b: 1 } }, /no usa ningún parámetro "b".*a/)
  // Solo hace y cambia lo suyo
  fails(k, { op: "component.create", name: "x", script: "object.transform('suelta', { move: [1, 0, 0] })" }, /cambia "suelta": un componente solo hace y cambia lo suyo/)
  fails(k, { op: "component.create", name: "x", script: "object.delete('suelta')" }, /borra "suelta"/)
  fails(k, { op: "component.create", name: "x", script: "scene.set({ exposure: 1 })" }, /ajustes de la escena/)
  fails(k, { op: "component.create", name: "x", script: "material.update('gris', { roughness: 0.1 })" }, /cambia el material "gris"/)
  fails(k, { op: "component.create", name: "x", script: "mesh.box('a')\nobject.parent('a', 'suelta')" }, /cuelga "a" de "suelta"/)
  // Con otros nombres
  assert.match(k.do({ ops: [{ op: "prefab", name: "x" }] }).error.hint, /component\.create/)
})

test("sus copias comparten la receta, y cada una tiene sus valores", () => {
  const k: any = fresh()
  run(k, { op: "component.create", name: "mesa", script: TABLE }, { op: "object.duplicate", target: "mesa", move: [3, 0, 0], count: 2 }, { op: "component.create", like: "mesa", args: { alto: 1 }, at: [0, 5, 0], name: "alta" })
  assert.deepEqual([...k.doc.state.materials.keys()], ["default", "roble"], "un material para todas")
  let r = run(k, { op: "component.update", target: "mesa.copia", args: { alto: 0.4 } }).results[0]
  assert.deepEqual([r.copies, r.byHand, r.kept, r.value], [4, undefined, undefined, { patas: 4 }], "copiarla no es editarla a mano, y sus patas son las suyas")
  assert.deepEqual(["mesa", "mesa.copia", "mesa.copia.2", "alta"].map((id) => box(k, id)[1][2]), [0.7, 0.4, 0.7, 1])
  assert.deepEqual(inside(k, "mesa.copia"), ["tapa.copia", "pata.copia", "pata.copia.2", "pata.copia.3", "pata.copia.4"])
  // Otra receta les llega a todas, con los valores de cada una
  r = run(k, { op: "component.update", target: "mesa", script: TABLE.replace("0.04], at", "0.1], at").replace("// madera", "// ancho: 0.5..3\n// madera") }).results[0]
  assert.deepEqual([r.also, r.params.ancho], [["mesa.copia", "mesa.copia.2", "alta"], { min: 0.5, max: 3 }])
  for (const [id, z] of [["mesa", 0.7], ["mesa.copia", 0.4], ["alta", 1]] as const) assert.equal(box(k, id)[1][2], Math.round((z + 0.03) * 1e4) / 1e4, id)
  // Salvo que se diga que solo a esa, que deja de ser de la familia
  run(k, { op: "component.update", target: "alta", script: "mesh.sphere('bola', { radius: 0.5 })", only: true })
  assert.deepEqual([inside(k, "alta").length, get(k, "alta").component.recipe.id, k.ask({ what: "component", id: "mesa" }).copies], [1, "mesa.2", ["mesa", "mesa.copia", "mesa.copia.2"]])
  // Varias a la vez, con un rango
  run(k, { op: "component.update", target: "mesa*", args: { ancho: 1.5 } })
  assert.equal(box(k, "mesa.copia.2")[1][0] - box(k, "mesa.copia.2")[0][0], 1.5)
  // Reflejada no se puede rehacer: queda suelta, y lo dice
  r = run(k, { op: "object.duplicate", target: "mesa", name: "reflejo", mirror: "x" })
  assert.match(r.warnings.join(), /reflejada ya no se rehace/)
  assert.equal(get(k, "reflejo").component, undefined)
})

test("cada una con su color: ni se lo cambia a las demás ni deja materiales sueltos", () => {
  const k: any = fresh(), color = (id: string): string => k.doc.state.materials.get(get(k, id).materials[0]).color
  run(k, { op: "component.create", name: "bola", script: `const { tinte = "#ff0000" } = args
mesh.sphere("esfera", { radius: 0.1, material: material.create("tinte", { color: tinte }) })` }, { op: "object.duplicate", target: "bola", move: [1, 0, 0] })
  run(k, { op: "component.update", target: "bola.copia", args: { tinte: "#0000ff" } })
  assert.deepEqual([color("esfera"), color("esfera.copia"), [...k.doc.state.materials.keys()]], ["#ff0000", "#0000ff", ["default", "tinte", "tinte.2"]])
  // Sola, se le cambia el color a su material, que sigue llamándose igual
  run(k, { op: "component.update", target: "bola.copia", args: { tinte: "#00ff00" } })
  assert.deepEqual([color("esfera.copia"), get(k, "esfera.copia").materials], ["#00ff00", ["tinte.2"]])
  run(k, { op: "component.update", target: "bola.copia", reset: true })
  assert.deepEqual([get(k, "esfera.copia").materials, [...k.doc.state.materials.keys()]], [["tinte"], ["default", "tinte"]])
})

test("lo que se le ha hecho a mano se conserva al rehacerlo, y lo que no se puede conservar se avisa", () => {
  const k: any = fresh()
  run(k, { op: "component.create", name: "mesa", script: TABLE, at: [1, 0, 0] }, { op: "material.create", name: "rojo", color: "#aa2222" }, { op: "mesh.box", name: "taza", size: 0.1, on: { object: "tapa" } })
  run(k, { op: "object.parent", target: "taza", parent: "tapa" }, { op: "object.transform", target: "pata", move: [0.1, 0, 0] }, { op: "object.set", target: "pata.2", visible: false }, { op: "material.assign", target: "pata.3", material: "rojo" }, { op: "object.delete", target: "pata.4" }, { op: "object.set", target: "tapa", name: "tablero" })
  assert.deepEqual(k.ask({ what: "object", id: "mesa" }).component.byHand.sort(), ["pata", "pata.2", "pata.3", "pata.4"])
  const was = spot(k, "pata")[0], r = run(k, { op: "component.update", target: "mesa", args: { alto: 1, ancho: 1.4 } }).results[0]
  assert.deepEqual(r.kept.sort(), ["pata", "pata.2", "pata.3", "pata.4"])
  assert.deepEqual([get(k, "pata.4"), get(k, "pata.2").visible, get(k, "pata.3").materials, get(k, "tablero").name], [undefined, false, ["rojo"], "tablero"])
  assert.equal(spot(k, "pata")[0], Math.round((was - 0.2) * 1e4) / 1e4, "movida lo mismo respecto a su sitio nuevo")
  assert.deepEqual([get(k, "taza").parent, spot(k, "taza")[2]], ["tablero", 1.05], "la taza sube con la mesa")
  // Otra vez, y sigue igual
  run(k, { op: "component.update", target: "mesa", args: { alto: 0.7, ancho: 1 } })
  assert.deepEqual([spot(k, "pata")[0], spot(k, "taza")[2], get(k, "pata.4")], [was, 0.75, undefined])
  // La forma editada a mano se perdería
  run(k, { op: "mesh.bevel", target: "tablero", width: 0.01 })
  fails(k, { op: "component.update", target: "mesa", args: { alto: 1 } }, /"tablero" de "mesa" se ha editado a mano.*force: true/s)
  run(k, { op: "component.update", target: "mesa", args: { alto: 1 }, force: true })
  assert.equal(get(k, "tablero").mesh.nf, 6)
  // Suelta es un grupo normal
  run(k, { op: "component.detach", target: "mesa" }, { op: "mesh.bevel", target: "tablero", width: 0.01 })
  assert.equal(get(k, "mesa").component, undefined)
  fails(k, { op: "component.update", target: "mesa", args: { alto: 1 } }, /no es un componente/)
})

test("sigue a lo de fuera que mira, esté donde esté, y si no puede lo dice y se queda como estaba", () => {
  const k: any = fresh(), FENCE = `const { guia = "linde", cada = 1 } = args
const largo = ask({ what: "curve", object: guia }).length
check(largo < 20, "demasiado larga")
for (const s of ask({ what: "curve", object: guia, count: round(largo / cada) + 1 }).steps) mesh.box("poste", { size: [0.1, 0.1, 1], at: s.point + [0, 0, 0.5] })`
  const posts = (): number[][] => inside(k, "valla").filter((id) => id.startsWith("poste")).map((id) => spot(k, id))
  run(k, { op: "curve.create", name: "linde", points: [[0, 0, 0], [3, 0, 0]] }, { op: "component.create", name: "valla", script: FENCE, at: [5, 5, 1], rotate: [0, 0, 30] })
  const line = [0, 1, 2, 3].map((x) => [x, 0, 0.5])
  assert.deepEqual([posts(), k.ask({ what: "component", id: "valla" }).follows], [line, ["linde"]], "sobre la curva, aunque el componente esté en otra parte y girado")
  run(k, { op: "curve.update", target: "linde", points: { "1": [5, 0, 0] } })
  assert.deepEqual(posts(), [0, 1, 2, 3, 4, 5].map((x) => [x, 0, 0.5]))
  run(k, { op: "object.transform", target: "linde", move: [0, 0, 2] }, { op: "object.transform", target: "valla", move: [1, 1, 1] })
  assert.deepEqual(posts(), [0, 1, 2, 3, 4, 5].map((x) => [x, 0, 2.5]))
  // Copiados juntos, cada una por la suya; y con otro nombre, también
  run(k, { op: "object.empty", name: "finca" }, { op: "object.parent", target: "linde", parent: "finca" }, { op: "object.parent", target: "valla", parent: "finca" }, { op: "object.duplicate", target: "finca", move: [0, 10, 0] }, { op: "object.set", target: "linde", name: "borde" })
  assert.deepEqual([k.ask({ what: "component", id: "valla" }).args.guia, k.ask({ what: "component", id: "valla.copia" }).args.guia], ["borde", "linde.copia"])
  run(k, { op: "curve.update", target: "borde", points: { "1": [2, 0, 0] } })
  assert.deepEqual([posts().length, inside(k, "valla.copia").length], [3, 6])
  // Si el guion no puede con lo nuevo, se queda como estaba y se cuenta una vez
  let r = run(k, { op: "curve.update", target: "borde", points: { "1": [50, 0, 0] } })
  assert.match(r.warnings.join(), /"valla" no se ha podido rehacer y sigue como estaba\. Línea 3: No se cumple: demasiado larga/)
  assert.deepEqual([posts().length, k.ask({ what: "component", id: "valla" }).stale], [3, "Línea 3: No se cumple: demasiado larga"])
  assert.equal(run(k, { op: "mesh.box", name: "otra" }).warnings, undefined)
  run(k, { op: "curve.update", target: "borde", points: { "1": [4, 0, 0] } })
  assert.deepEqual([posts().length, k.ask({ what: "component", id: "valla" }).stale], [5, undefined])
  // Y si aquello se borra
  r = run(k, { op: "object.delete", target: "borde" })
  assert.match(r.warnings.join(), /"valla" no se ha podido rehacer/)
  assert.equal(posts().length, 5)
})

test("uno dentro de otro, y dentro de un guion", () => {
  const k: any = fresh()
  k.do({ script: `component.create("silla", { script: "const { alto = 0.5 } = args\\nmesh.box('asiento', { size: [0.4, 0.4, 0.04], at: [0, 0, alto] })" })
for (const i of range(3)) component.create({ like: "silla", args: { alto: 0.5 + i * 0.1 }, at: [i + 1, 0, 0] })` })
  assert.deepEqual(["silla", "silla.2", "silla.3", "silla.4"].map((id) => box(k, id)[1][2]), [0.52, 0.52, 0.62, 0.72])
  run(k, { op: "component.create", name: "comedor", at: [0, 10, 0], script: `const { sillas = 2, alto = 0.5 } = args
mesh.box("mesa", { size: [1, 1, 0.05], at: [0, 0, alto + 0.25] })
for (const p of ring(sillas, 1)) component.create("banco", { script: "const { h = 0.4 } = args\\nmesh.box('tabla', { size: [0.3, 0.3, h], at: [0, 0, h / 2] })", args: { h: alto }, at: p })` })
  assert.deepEqual([inside(k, "comedor").length, box(k, "banco")[1][2], get(k, "banco").component.args], [5, 0.5, { h: 0.5 }])
  run(k, { op: "component.update", target: "comedor", args: { sillas: 3, alto: 0.6 } })
  assert.deepEqual([inside(k, "comedor").length, box(k, "banco.3")[1][2]], [7, 0.6])
  // El de dentro también se puede cambiar suelto; al rehacer el de fuera, vuelve a lo que él diga
  run(k, { op: "component.update", target: "banco", args: { h: 1 } })
  assert.equal(box(k, "banco")[1][2], 1)
})

test("se guarda y se abre con su receta, lo cambiado a mano y lo que sigue; y abrirlo no rehace nada", async () => {
  const k: any = fresh()
  run(k, { op: "curve.create", name: "linde", points: [[0, 0, 0], [3, 0, 0]] }, { op: "component.create", name: "mesa", script: TABLE }, { op: "object.duplicate", target: "mesa", move: [3, 0, 0] }, { op: "object.transform", target: "pata", move: [0.1, 0, 0] }, { op: "mesh.bevel", target: "tapa.copia", width: 0.01 },
    { op: "component.create", name: "valla", script: `for (const s of ask({ what: "curve", object: "linde", count: 4 }).steps) mesh.box("poste", { size: 0.1, at: s.point })`, at: [1, 1, 0] })
  await k.io({ action: "save", file: "mesas" })
  await k.io({ action: "open", file: "mesas", force: true })
  assert.equal(get(k, "mesa").component.recipe, get(k, "mesa.copia").component.recipe, "la receta, una sola vez")
  const revs = [...k.doc.state.objects.values()].map((o: any) => o.rev)
  assert.equal(run(k, { op: "mesh.box", name: "otra" }).warnings, undefined)
  assert.deepEqual([...k.doc.state.objects.values()].filter((o: any) => o.id !== "otra").map((o: any) => o.rev), revs)
  assert.deepEqual([k.ask({ what: "component", id: "mesa" }).byHand, k.ask({ what: "component", id: "mesa.copia" }).byHand, k.ask({ what: "component", id: "valla" }).byHand], [["pata"], ["tapa.copia"], undefined])
  const x = spot(k, "pata")[0]
  run(k, { op: "component.update", target: "mesa", args: { alto: 1 } }, { op: "curve.update", target: "linde", points: { "1": [6, 0, 0] } })
  assert.deepEqual([spot(k, "pata")[0], box(k, "mesa")[1][2], spot(k, "poste.4")], [x, 1, [6, 0, 0]])
  fails(k, { op: "component.update", target: "mesa.copia", args: { alto: 1 } }, /editado a mano/)
})

test("los ya hechos salen a la primera: cerrados, apoyados en el suelo y sin avisos", () => {
  const catalogue = (fresh() as any).help("component").kinds
  assert.deepEqual(Object.keys(catalogue), [...KINDS])
  assert.ok(KINDS.length >= 19)
  for (const kind of KINDS) {
    const k: any = fresh(), r = k.do({ ops: [{ op: "component.create", kind }] })
    assert.ok(r.ok, `${kind}: ${JSON.stringify(r.error)}`)
    assert.equal(r.warnings, undefined, kind)
    assert.ok(catalogue[kind].does.length > 15 && Object.keys(catalogue[kind].args).length > 1, kind)
    for (const o of descendants(k.doc.state, kind)) if (o.mesh) for (const f of evaluatedMesh(o).edges().values()) if (f.length !== 2) assert.fail(`${kind}: "${o.id}" no está cerrado`)
    // Lo que se clava, cuelga o tiene grosor hacia abajo (postes, tornillos, suelo, alféizar) puede bajar un poco
    const low = box(k, kind)[0][2]
    assert.ok(low >= -0.31 && low < 0.004, `${kind}: empieza en ${low}`)
  }
})

test("un componente ya hecho comparte familia con los suyos, y si le cambian el guion, los nuevos son otra", () => {
  const k: any = fresh()
  run(k, { op: "component.create", kind: "chair", name: "silla" }, { op: "component.create", kind: "chair", args: { slats: 6, arms: true }, at: [1, 0, 0] })
  assert.equal(get(k, "silla").component.recipe, get(k, "chair").component.recipe)
  assert.deepEqual(inside(k, "chair").filter((id) => id.startsWith("liston")).length, 6)
  fails(k, { op: "component.create", kind: "chair", args: { height: 5 } }, /`height` va de 0\.65 a 1\.3.*respaldo/)
  fails(k, { op: "component.create", kind: "silla" }, /chair/)
  fails(k, { op: "component.create", kind: "chair", script: "mesh.box('a')" }, /de una sola manera/)
  run(k, { op: "component.update", target: "chair", script: "const { height = 1 } = args\nmesh.box('a', { size: [1, 1, height] })" }, { op: "component.create", kind: "chair", name: "nueva" })
  assert.deepEqual([get(k, "silla").component.recipe.id, get(k, "nueva").component.recipe.id, inside(k, "silla").length, inside(k, "nueva").length > 10], ["chair", "chair.2", 1, true])
})

test("cambiar el módulo de dos engranajes los sigue casando, y una barandilla sigue a su curva", () => {
  const k: any = fresh()
  const [a, b] = run(k, { op: "component.create", kind: "gear", name: "g1", args: { teeth: 20, module: 0.005 } }, { op: "component.create", kind: "gear", name: "g2", args: { teeth: 40, module: 0.005 } }).results
  assert.deepEqual([a.value.diametro, b.value.diametro], [0.1, 0.2])
  run(k, { op: "curve.create", name: "borde", points: [[0, 0, 0], [3, 0, 0]] }, { op: "component.create", kind: "railing", name: "bar", args: { along: "borde" } })
  const long = (): number => box(k, "bar")[1][0] - box(k, "bar")[0][0]
  assert.ok(Math.abs(long() - 3.036) < 0.01, `${long()}`)
  run(k, { op: "curve.update", target: "borde", points: { "1": [6, 0, 0] } })
  assert.ok(Math.abs(long() - 6.036) < 0.01, `${long()}`)
})

test("ninguno de los ya hechos tiene dos piezas con una cara en el mismo sitio", () => {
  for (const kind of KINDS) {
    const k = fresh() as any
    ok(k.do({ ops: [{ op: "component.create", name: "c", kind }] }))
    const { info } = k.look({ views: ["persp", { azimuth: 150, elevation: 25 }, { azimuth: -60, elevation: -20 }], size: 400, labels: false })
    assert.deepEqual((info.warnings ?? []).filter((w: string) => w.includes("mismo sitio")), [], kind)
  }
})
