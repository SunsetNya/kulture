// Modificadores: la booleana viva (el corte sigue a su herramienta), cambiarlos sin quitarlos y no perder la forma por el camino.
import { test } from "node:test"
import assert from "./asegura.ts"
import { evaluatedMesh, worldBox, worldMatrix } from "../src/core/doc.ts"
import { trianglesOf } from "../src/mesh/mesh.ts"
import { fresh } from "./ayuda.ts"

type Op = Record<string, unknown>
const run = (k: any, ...ops: Op[]): any => {
  const r = k.do({ ops })
  assert.ok(r.ok, JSON.stringify(r.error))
  return r
}
const fails = (k: any, op: Op, re: RegExp, code?: string): void => {
  const r = k.do({ ops: [op] })
  assert.equal(r.ok, false, JSON.stringify(op))
  assert.match(`${r.error.message} ${r.error.hint ?? ""}`, re)
  if (code) assert.equal(r.error.code, code)
}
const get = (k: any, id: string): any => k.doc.state.objects.get(id)
const seen = (k: any, id: string): any => evaluatedMesh(get(k, id))
const near = (a: number, b: number, e: number, why = ""): void => assert.ok(Math.abs(a - b) <= e, `${why} ${a} ≠ ${b}`)
const box = (k: any, id: string): number[] => {
  const b = worldBox(k.doc.state, get(k, id))
  return [...b.min, ...b.max].map((v) => Math.round(v * 1e6) / 1e6 + 0)
}
/** Área del polígono de 32 lados que cabe en un círculo de radio r. */
const disc = (r: number): number => 16 * Math.sin(Math.PI / 16) * r * r
const PLATE: Op[] = [{ op: "mesh.box", name: "placa", size: [1, 1, 0.1] }, { op: "mesh.cylinder", name: "taladro", radius: 0.1, height: 0.4, segments: 32 }, { op: "modifier.add", target: "placa", type: "boolean", tool: "taladro" }]

test("booleana viva: el agujero sigue a la herramienta, y las dos se mueven y se copian juntas", () => {
  const k: any = fresh()
  let r = run(k, ...PLATE).results.at(-1)
  assert.deepEqual([r.modifiers, r.volume.before], [[{ type: "boolean", mode: "difference", tools: ["taladro"] }], 0.1])
  const base = get(k, "placa").mesh, hole = 0.1 * disc(0.1)
  near(seen(k, "placa").volume(), 0.1 - hole, 1e-9)
  assert.deepEqual([get(k, "taladro").visible, get(k, "taladro").parent, base.nf], [false, "placa", 6])
  // Cambiar la herramienta cambia el agujero; la malla base ni se toca
  r = run(k, { op: "object.transform", target: "taladro", move: [0.2, 0, 0], scale: [2, 2, 1] })
  assert.ok(r.objects.some((o: any) => o.id === "placa"), "la respuesta cuenta que la placa ha cambiado")
  near(seen(k, "placa").volume(), 0.1 - 4 * hole, 1e-9)
  assert.equal(get(k, "placa").mesh, base)
  run(k, { op: "mesh.extrude", target: "taladro", faces: "side", distance: 0.01 })
  assert.ok(seen(k, "placa").volume() < 0.1 - 4 * hole - 1e-4)
  // Mover la placa se la lleva puesta: es la misma malla, no otra igual
  k.history({ action: "undo" })
  const cut = seen(k, "placa"), rev = get(k, "placa").meshRev
  run(k, { op: "object.transform", target: "placa", move: [0, 0, 3], rotate: [10, 20, 30] })
  assert.equal(seen(k, "placa"), cut)
  assert.equal(get(k, "placa").meshRev, rev)
  // Las copias llevan su propia herramienta y comparten la forma mientras sean iguales
  r = run(k, { op: "object.duplicate", target: "placa", name: "otra", move: [2, 0, 0], count: 2 })
  assert.deepEqual(get(k, "otra").modifiers[0].tools.map((t: any) => t.id), ["taladro.copia"])
  assert.equal(seen(k, "otra"), cut)
  assert.equal(seen(k, "otra.2"), cut)
  run(k, { op: "object.transform", target: "taladro.copia", scale: [0.5, 0.5, 1] })
  near(seen(k, "otra").volume(), 0.1 - hole, 1e-9)
  assert.equal(seen(k, "placa"), cut)
  // Reflejada, el agujero queda al otro lado
  run(k, { op: "object.transform", target: "placa", set: { position: [0, 0, 0], rotation: [0, 0, 0] } }, { op: "object.duplicate", target: "placa", name: "espejo", mirror: "x" })
  const c = (id: string): number => { const m = seen(k, id); let x = 0, n = 0; for (let f = 0; f < m.nf; f++) if (m.regionOf(f).includes("side")) x += m.faceCenter(f)[0], n++; return x / n }
  near(c("placa"), 0.2, 1e-9)
  near(c("espejo"), -0.2, 1e-9)
})

test("booleana viva: deshacer, renombrar, borrar, quitar y aplicar", () => {
  const k: any = fresh()
  run(k, ...PLATE)
  const whole = 0.1, cut = 0.1 - 0.1 * disc(0.1)
  run(k, { op: "object.transform", target: "taladro", scale: [3, 3, 1] })
  k.history({ action: "undo" })
  near(seen(k, "placa").volume(), cut, 1e-9)
  run(k, { op: "object.set", target: "taladro", name: "broca" }, { op: "object.transform", target: "broca", scale: [2, 2, 1] })
  assert.equal(get(k, "placa").modifiers[0].tools[0].id, "broca")
  near(seen(k, "placa").volume(), 0.1 - 0.4 * disc(0.1), 1e-9)
  // Quitar el modificador devuelve la herramienta a la vista
  const r = run(k, { op: "modifier.remove", target: "placa", type: "boolean" }).results[0]
  assert.deepEqual([r.shown, get(k, "broca").visible], [["broca"], true])
  near(seen(k, "placa").volume(), whole, 1e-12)
  k.history({ action: "undo" })
  // Aplicarlo mete el corte en la malla y la herramienta sobra; borrarla antes deja el corte como estaba y avisa
  const doc = k.doc.state
  run(k, { op: "modifier.apply", target: "placa" })
  assert.deepEqual([get(k, "broca"), get(k, "placa").modifiers.length], [undefined, 0])
  near(get(k, "placa").mesh.volume(), 0.1 - 0.4 * disc(0.1), 1e-9)
  k.history({ action: "undo" })
  assert.equal(k.doc.state, doc)
  assert.match(run(k, { op: "object.delete", target: "broca" }).warnings.join(" "), /"broca" ya no existe.*modifier\.remove/)
  near(seen(k, "placa").volume(), 0.1 - 0.4 * disc(0.1), 1e-9)
  // Con keepTool se queda a la vista: la espiga que entra en su agujero
  const j: any = fresh()
  run(j, ...PLATE.slice(0, 2), { ...PLATE[2], keepTool: true })
  assert.deepEqual([get(j, "taladro").visible, get(j, "taladro").parent], [true, null])
  run(j, { op: "object.transform", target: "placa", move: [0.3, 0, 0] })
  near(seen(j, "placa").volume(), cut, 1e-9)
  run(j, { op: "modifier.apply", target: "placa" })
  assert.ok(get(j, "taladro"), "lo que está a la vista no se borra")
})

test("booleana viva: avisa de lo que no corta, y no deja poner lo imposible", () => {
  const k: any = fresh()
  run(k, ...PLATE)
  assert.match(run(k, { op: "object.transform", target: "taladro", move: [2, 0, 0] }).warnings.join(" "), /"taladro" \(está a \[1\.4,0,0\] m por eje\) no toca a "placa"/)
  near(seen(k, "placa").volume(), 0.1, 1e-12)
  // Sin una tapa sigue cortando igual: se le pone para operar
  run(k, { op: "object.transform", target: "taladro", move: [-2, 0, 0] }, { op: "object.set", target: "taladro", name: "broca" })
  const cut = seen(k, "placa").volume()
  assert.ok(cut < 0.1 - 1e-4)
  run(k, { op: "mesh.delete", target: "broca", faces: "top" })
  near(seen(k, "placa").volume(), cut, 1e-12)
  // Si la herramienta deja de encerrar algo, se ve sin ella y se dice con su nombre
  assert.match(run(k, { op: "mesh.delete", target: "broca", faces: "side" }).warnings.join(" "), /"placa" no se puede hacer.*"broca" no es un sólido.*lámina/)
  near(seen(k, "placa").volume(), 0.1, 1e-12)
  fails(k, { op: "modifier.apply", target: "placa" }, /"broca" no es un sólido/, "not_solid")
  k.history({ action: "undo" })
  k.history({ action: "undo" })
  run(k, { op: "mesh.box", name: "a", size: 1, at: [5, 0, 0] }, { op: "mesh.box", name: "b", size: 1, at: [5.5, 0, 0] }, { op: "mesh.box", name: "grande", size: 3, at: [5, 0, 0] }, { op: "mesh.plane", name: "hoja", size: [1, 1] })
  fails(k, { op: "modifier.add", target: "a", type: "boolean" }, /tool/, "bad_params")
  fails(k, { op: "modifier.add", target: "a", type: "boolean", tool: "a" }, /su propia herramienta/, "bad_params")
  fails(k, { op: "modifier.add", target: "a", type: "boolean", tool: "hoja" }, /"hoja" no es un sólido/, "not_solid")
  fails(k, { op: "modifier.add", target: "a", type: "boolean", tool: "grande" }, /"grande" cubre a "a" entero/, "empty_result")
  assert.equal(get(k, "grande").visible, true, "un fallo no deja nada a medias")
  run(k, { op: "modifier.add", target: "a", type: "boolean", tool: "b" })
  fails(k, { op: "modifier.add", target: "b", type: "boolean", tool: "a" }, /ya depende de la forma/, "bad_params")
})

test("booleana viva: en cadena, con filas de agujeros, unida y con los materiales de cada uno", () => {
  const k: any = fresh()
  // Una herramienta que a su vez está cortada, y otra que son cinco taladros
  run(k, { op: "mesh.box", name: "barra", size: [1, 0.2, 0.1] }, { op: "mesh.cylinder", name: "agujero", radius: 0.02, height: 1, segments: 32, at: [-0.4, 0, 0] }, { op: "modifier.add", target: "agujero", type: "array", count: 5, offset: [0.2, 0, 0] },
    { op: "modifier.add", target: "barra", type: "boolean", tool: "agujero" })
  near(seen(k, "barra").volume(), 0.02 - 5 * 0.1 * disc(0.02), 1e-9)
  run(k, { op: "modifier.update", target: "agujero", type: "array", count: 3 })
  near(seen(k, "barra").volume(), 0.02 - 3 * 0.1 * disc(0.02), 1e-9)
  run(k, { op: "mesh.box", name: "bloque", size: [2, 1, 0.5] }, { op: "modifier.add", target: "bloque", type: "boolean", tool: "barra" })
  near(seen(k, "bloque").volume(), 1 - (0.02 - 0.3 * disc(0.02)), 1e-9)
  run(k, { op: "modifier.update", target: "agujero", count: 1 })
  near(seen(k, "bloque").volume(), 1 - (0.02 - 0.1 * disc(0.02)), 1e-9, "llega hasta el último de la cadena:")
  // Los materiales de la herramienta van con sus caras, y cambian con ella
  run(k, { op: "material.create", name: "rojo", color: "#c02020" }, { op: "material.create", name: "azul", color: "#2020c0" }, { op: "material.create", name: "gris", color: "#808080" },
    { op: "mesh.box", name: "melon", size: 1, at: [0, 5, 0], material: "gris" }, { op: "mesh.box", name: "tajo", size: 1, at: [0.5, 5, 0.5], material: "rojo" }, { op: "modifier.add", target: "melon", type: "boolean", tool: "tajo" })
  const paints = (): string[] => { const o = get(k, "melon"), m = seen(k, "melon"); return [...new Set<string>(Array.from(m.FM as Uint16Array, (s: number, f: number) => `${m.regionOf(f).split(".")[0] === "tajo" ? "corte" : "piel"}:${o.materials[s]}`))].sort() }
  assert.deepEqual(paints(), ["corte:rojo", "piel:gris"])
  run(k, { op: "material.assign", target: "tajo", material: "azul" })
  assert.deepEqual([paints(), get(k, "melon").materials], [["corte:azul", "piel:gris"], ["gris", "azul"]])
  // Unión: un solo sólido sin caras dentro
  run(k, { op: "modifier.update", target: "melon", mode: "union" })
  near(seen(k, "melon").volume(), 1.75, 1e-9)
  run(k, { op: "modifier.update", target: "melon", mode: "intersect" })
  near(seen(k, "melon").volume(), 0.25, 1e-9)
})

test("booleana viva: antes del bisel los cantos del corte salen biselados, y se guarda y se abre igual", () => {
  const k: any = fresh()
  run(k, { op: "mesh.box", name: "caja", size: 1 }, { op: "modifier.add", target: "caja", type: "bevel", width: 0.05, segments: 1 }, { op: "mesh.box", name: "ventana", size: [0.4, 2, 0.4] }, { op: "modifier.add", target: "caja", type: "boolean", tool: "ventana" })
  const after = seen(k, "caja").nf
  run(k, { op: "modifier.update", target: "caja", type: "boolean", to: 0 })
  assert.deepEqual(get(k, "caja").modifiers.map((m: any) => m.type), ["boolean", "bevel"])
  assert.ok(seen(k, "caja").nf > after, "más cantos que biselar")
  // Guardada, solo lleva el nombre de la herramienta; la que ya no existe lleva su forma
  run(k, { op: "mesh.box", name: "placa", size: 1, at: [3, 0, 0] }, { op: "mesh.box", name: "x", size: 1, at: [3.5, 0, 0] }, { op: "modifier.add", target: "placa", type: "boolean", tool: "x" }, { op: "object.delete", target: "x" })
  const was = ["caja", "placa"].map((id) => [seen(k, id).volume(), seen(k, id).nf])
  k.io({ action: "save", file: "viva" })
  const other: any = fresh()
  other.root = k.root
  return Promise.resolve(k.io({ action: "open", file: "viva", force: true })).then(() => {
    assert.deepEqual(["caja", "placa"].map((id) => [seen(k, id).volume(), seen(k, id).nf]), was)
    run(k, { op: "object.transform", target: "ventana", scale: [1.5, 1, 1] })
    assert.ok(seen(k, "caja").volume() < was[0][0] - 0.05, "sigue viva después de abrir")
  })
})

test("repartir y amontonar copian la pieza cortada, no su herramienta", () => {
  const k: any = fresh()
  run(k, ...PLATE, { op: "mesh.plane", name: "suelo", size: [20, 20], at: [0, 0, -1] })
  const cut = seen(k, "placa")
  for (let i = 0; i < 2; i++) {
    // La segunda vez el original ya está oculto
    const r = run(k, { op: "object.scatter", source: "placa", on: "suelo", count: 10, spacing: 1.5, name: `s${i}` }).results[0]
    const kids = [...k.doc.state.objects.values()].filter((o: any) => o.parent === r.id)
    assert.deepEqual([kids.length, r.objects], [r.copies, r.copies], "una por copia")
    for (const c of kids) assert.equal(seen(k, (c as any).id), cut)
  }
  run(k, { op: "object.transform", target: "taladro", scale: [2, 2, 1] })
  const one: any = [...k.doc.state.objects.values()].find((o: any) => o.parent === "s0")
  assert.equal(seen(k, one.id), cut, "las copias repartidas ya no dependen del original")
})

test("aplicar la transformación o reflejar no cambia la forma aunque haya modificadores", () => {
  const cases: [string, Op][] = [
    ["array", { type: "array", count: 3, offset: [1, 0.2, 0] }], ["solidify", { type: "solidify", thickness: 0.05 }], ["bevel", { type: "bevel", width: 0.03, segments: 2 }],
    ["mirror", { type: "mirror", axis: "x", offset: -0.4 }], ["subdivision", { type: "subdivision", levels: 1 }], ["boolean", { type: "boolean", tool: "t" }],
  ]
  for (const [name, mod] of cases)
    for (const [rotate, scale] of [[[0, 0, 90], 2], [[0, 0, -90], 1], [[20, 30, 40], 1.5], [[20, 30, 40], [1, 2, 0.5]]] as const) {
      const k: any = fresh()
      run(k, { op: "mesh.box", name: "a", size: [0.6, 0.4, 0.3] }, { op: "mesh.box", name: "t", size: [0.3, 0.2, 1] }, { op: "modifier.add", target: "a", ...mod }, { op: "object.transform", target: "a", move: [1, 2, 3], rotate, scale })
      const before = box(k, "a"), volume = seen(k, "a").transformed(worldMatrix(k.doc.state, get(k, "a"))).volume()
      run(k, { op: "object.apply", target: "a" })
      box(k, "a").forEach((v, i) => near(v, before[i], 2e-6, `${name} ${JSON.stringify([rotate, scale])}`))
      near(seen(k, "a").volume(), volume, 1e-9, name)
      assert.deepEqual([get(k, "a").r, get(k, "a").s], [[0, 0, 0], [1, 1, 1]])
      run(k, { op: "object.duplicate", target: "a", name: "b", mirror: "x" })
      box(k, "b").forEach((v, i) => near(v, [-before[3], before[1], before[2], -before[0], before[4], before[5]][i], 2e-6, `${name} reflejado`))
    }
})

test("modifier.update cambia lo que se pide y nada más; ocultar un grupo oculta lo que lleva dentro", async () => {
  const k: any = fresh()
  run(k, { op: "mesh.box", name: "caja", size: 1 }, { op: "modifier.add", target: "caja", type: "bevel", width: 0.1, segments: 3 }, { op: "modifier.add", target: "caja", type: "array", count: 3, offset: [2, 0, 0] })
  run(k, { op: "modifier.update", target: "caja", type: "bevel", width: 0.05 })
  assert.deepEqual(get(k, "caja").modifiers, [{ type: "bevel", width: 0.05, segments: 3, angle: 30 }, { type: "array", count: 3, offset: [2, 0, 0] }])
  fails(k, { op: "modifier.update", target: "caja", width: 0.05 }, /0: bevel, 1: array/, "bad_params")
  fails(k, { op: "modifier.update", target: "caja", type: "array", width: 0.05 }, /array no lleva `width`.*count, offset/, "bad_params")
  fails(k, { op: "modifier.update", target: "caja", type: "mirror" }, /ningún modificador mirror/, "not_found")
  fails(k, { op: "modifier.update", target: "caja", type: "bevel" }, /Di qué cambia/, "bad_params")
  // Grupos
  run(k, { op: "object.empty", name: "grupo" }, { op: "mesh.box", name: "dentro", size: 1, parent: "grupo" }, { op: "mesh.box", name: "escondida", size: 5, parent: "grupo" }, { op: "object.set", target: "escondida", visible: false })
  assert.deepEqual(box(k, "grupo"), [-0.5, -0.5, -0.5, 0.5, 0.5, 0.5], "lo oculto no cuenta en la medida")
  const shown = async (): Promise<string[]> => (await k.render({ width: 64, samples: 1, wait: 60 })).info.objects.map((o: any) => o.id).sort()
  assert.deepEqual(await shown(), ["caja", "dentro"])
  const r = run(k, { op: "object.set", target: "grupo", visible: false })
  assert.equal(r.objects.find((o: any) => o.id === "dentro").visible, false)
  assert.deepEqual(await shown(), ["caja"])
  assert.equal(k.look({ view: "front", size: 200 }).info?.objects?.some((o: any) => o.id === "dentro") ?? false, false)
  run(k, { op: "object.set", target: "grupo", visible: true })
  assert.deepEqual(await shown(), ["caja", "dentro"], "la que estaba escondida sigue escondida")
})

test("las piezas que se pisan dentro de una misma malla cuentan una sola vez al cortar", () => {
  const k: any = fresh()
  const twin = (name: string, dx: number): Op[] => [{ op: "mesh.box", name, size: [0.2, 0.2, 3] }, { op: "mesh.box", name: `${name}b`, size: [0.2, 0.2, 3], at: [dx, 0, 0] }, { op: "object.join", target: [name, `${name}b`], pivot: [0, 0, 0] }]
  run(k, { op: "mesh.box", name: "viva", size: 1 }, { op: "mesh.box", name: "directa", size: 1 }, ...twin("t", 0.1), { op: "mesh.boolean", target: "directa", tool: "t", mode: "difference", keepTool: true }, { op: "modifier.add", target: "viva", type: "boolean", tool: "t" })
  near(seen(k, "directa").volume(), 0.94, 1e-9)
  near(seen(k, "viva").volume(), 0.94, 1e-9)
  // Como objetivo: una fila de cubos que se pisan, con lo que había antes y después bien contado
  run(k, { op: "mesh.box", name: "fila", size: 1, at: [0, 5, 0] }, { op: "modifier.add", target: "fila", type: "array", count: 3, offset: [0.5, 0, 0] }, { op: "mesh.box", name: "sierra", size: [0.1, 3, 3], at: [0.5, 5, 0] })
  const r = run(k, { op: "mesh.boolean", target: "fila", tool: "sierra", mode: "difference" }).results[0]
  assert.deepEqual(r.volume, { before: 2, after: 1.9 })
  // Y una pieza suelta dentro del hueco de otra no se pierde
  run(k, { op: "mesh.sphere", name: "cascabel", radius: 1, at: [0, 0, 9] }, { op: "mesh.sphere", name: "aire", radius: 0.9, at: [0, 0, 9] }, { op: "mesh.boolean", target: "cascabel", tool: "aire", mode: "difference" }, { op: "mesh.sphere", name: "bola", radius: 0.3, at: [0, 0, 9] }, { op: "object.join", target: ["cascabel", "bola"] })
  const before = seen(k, "cascabel").volume()
  run(k, { op: "mesh.box", name: "lejos", size: 0.01, at: [0, 0, 9] }, { op: "mesh.boolean", target: "cascabel", tool: "lejos", mode: "difference" })
  near(seen(k, "cascabel").volume(), before - 1e-6, 1e-9)
})

const RIG: Op = { op: "rig.create", name: "r", bones: [{ name: "a", head: [0, 0, 0], tail: [0, 0, 1] }, { name: "b", parent: "a", head: [0, 0, 1], tail: [0, 0, 2] }] }
const POST: Op = { op: "mesh.box", name: "c", size: [0.4, 0.4, 2], at: [0, 0, 1] }

test("booleana viva en algo con esqueleto: los pesos siguen al corte y la pose no se aplica dos veces", async () => {
  // El agujero pasa de un hueso al otro sin cambiar de número de vértices
  let k: any = fresh()
  run(k, POST, { op: "mesh.box", name: "t", size: [1, 0.1, 0.1], at: [0, 0, 0.4] }, { op: "modifier.add", target: "c", type: "boolean", tool: "t" }, RIG, { op: "rig.bind", target: "c", rig: "r" })
  const n = seen(k, "c").nv, moved = run(k, { op: "object.transform", target: "t", move: [0, 0, 1.2] })
  assert.equal(seen(k, "c").nv, n)
  assert.match(JSON.stringify(moved.warnings), /vuelto a vincular/)
  run(k, { op: "rig.pose", target: "r", bones: { b: { rotate: [60, 0, 0] } } })
  const volume = seen(k, "c").volume()
  run(k, { op: "rig.bind", target: "c", rig: "r" })
  near(seen(k, "c").volume(), volume, 1e-9)
  // Pintar no cambia la forma: no hay por qué volver a vincular
  assert.equal(run(k, { op: "material.create", name: "rojo", color: "#ff0000" }, { op: "material.assign", target: "c", material: "rojo", faces: "top" }).warnings?.some((w: string) => /vincular/.test(w)) ?? false, false)
  // La herramienta sigue al mismo hueso que el objeto: el agujero queda donde está ella
  k = fresh()
  run(k, POST, { op: "mesh.box", name: "t", size: [1, 0.1, 0.1], at: [0, 0, 1.7] }, { op: "modifier.add", target: "c", type: "boolean", tool: "t" }, RIG, { op: "rig.bind", target: ["c", "t"], rig: "r", mode: "rigid", bone: "b" }, { op: "rig.pose", target: "r", bones: { b: { rotate: [30, 0, 0] } } })
  const middle = (id: string, of: string) => {
    const m = seen(k, id).transformed(worldMatrix(k.doc.state, get(k, id))), at = new Set<number>()
    for (let f = 0; f < m.nf; f++) if (m.regionOf(f).startsWith(of)) for (const v of m.face(f)) at.add(v)
    return [1, 2].map((a) => [...at].reduce((s, v) => s + m.P[v * 3 + a], 0) / at.size)
  }
  const hole = middle("c", "t."), tool = middle("t", "")
  for (const a of [0, 1]) near(hole[a], tool[a], 1e-6)
  // Guardar y abrir no cambia nada
  const was = seen(k, "c").volume()
  k.io({ action: "save", file: "pose" })
  k.io({ action: "open", file: "pose" })
  near(seen(k, "c").volume(), was, 1e-6)
})

test("lo que desaparece dentro de otro objeto no se lleva lo que colgaba de él", () => {
  const where = (k: any, id: string) => worldMatrix(k.doc.state, get(k, id)).map((v) => Math.round(v * 1e6) / 1e6 + 0)
  const child = (name: string, parent: string): Op => ({ op: "mesh.box", name, size: 0.1, at: [4, 1, 2], rotate: [10, 20, 30], parent })
  // Unir: lo que colgaba de cualquiera de las piezas cuelga del resultado, y nadie se mueve
  let k: any = fresh()
  run(k, { op: "mesh.box", name: "a", size: 1, rotate: [0, 0, 40] }, { op: "mesh.box", name: "b", size: 1, at: [2, 0, 0], rotate: [25, 0, 0] }, child("de-a", "a"), child("de-b", "b"), child("nieto", "de-b"))
  const before = ["de-a", "de-b", "nieto"].map((id) => where(k, id))
  const r = run(k, { op: "object.join", target: ["a", "b"] })
  assert.deepEqual(["de-a", "de-b", "nieto"].map((id) => where(k, id)), before)
  assert.deepEqual([get(k, "de-a").parent, get(k, "de-b").parent, get(k, "nieto").parent], ["a", "a", "de-b"])
  assert.deepEqual(r.removed, ["b"])
  assert.match(JSON.stringify(r.warnings), /de-b.*colgaba de .*b.*cuelga de .*a/)
  // El primero cuelga de otro de los que se unen
  k = fresh()
  run(k, { op: "object.empty", name: "g" }, { op: "mesh.box", name: "cuerpo", size: 1, parent: "g" }, { op: "mesh.box", name: "brazo", size: 0.2, at: [1, 0, 0], parent: "cuerpo" }, { op: "object.join", target: ["brazo", "cuerpo"] })
  assert.deepEqual([get(k, "brazo").parent, get(k, "brazo").mesh.nf, k.doc.state.objects.has("cuerpo")], ["g", 12, false])
  // mesh.boolean y modifier.apply gastan la herramienta, no el marco que cuelga de ella
  for (const last of [[{ op: "mesh.boolean", target: "muro", tool: "hueco", mode: "difference" }], [{ op: "modifier.add", target: "muro", type: "boolean", tool: "hueco" }, { op: "modifier.apply", target: "muro" }]] as Op[][]) {
    k = fresh()
    run(k, { op: "mesh.box", name: "muro", size: [2, 0.2, 2] }, { op: "mesh.box", name: "hueco", size: [0.5, 1, 0.5] }, { op: "mesh.box", name: "marco", size: [0.6, 0.1, 0.6], parent: "hueco" }, ...last)
    assert.deepEqual([get(k, "marco")?.parent, k.doc.state.objects.has("hueco")], ["muro", false])
  }
})

test("un corte cuya herramienta ya no existe se pinta con su objeto, y sus regiones dicen cómo llegar a ellas", () => {
  const k: any = fresh()
  const colors = ["piedra", "carne", "azul"].map((name) => ({ op: "material.create", name }))
  run(k, ...colors, { op: "mesh.box", name: "caja", size: 1, material: "piedra" }, { op: "mesh.cylinder", name: "tal", radius: 0.2, height: 2, material: "carne" }, { op: "modifier.add", target: "caja", type: "boolean", tool: "tal" })
  const wall = (): string => {
    const o = get(k, "caja"), m = seen(k, "caja"), f = Array.from({ length: m.nf }, (_, i) => i).find((i) => m.regionOf(i).startsWith("tal"))!
    return o.materials[m.FM[f]]
  }
  assert.equal(wall(), "carne")
  // Con la herramienta viva: ni se puede elegir la pared ni se calla por qué
  fails(k, { op: "mesh.bevel", target: "caja", edges: { boundaryOf: "tal.side" }, width: 0.01 }, /booleana viva de "tal".*modifier\.add.*bevel.*modifier\.apply/s, "bad_selection")
  fails(k, { op: "material.assign", target: "caja", material: "azul", faces: "tal.*" }, /material\.assign \{ target: "tal" \}/, "bad_selection")
  const q = k.ask({ what: "select", object: "caja", faces: "tal.side" })
  assert.ok(q.count > 8 && q.area > 1 && /modifier\.apply/.test(q.note), JSON.stringify(q))
  assert.deepEqual(Object.keys(k.ask({ what: "object", id: "caja" }).modifierRegions), ["tal.side"])
  // Sin ella: pintar todo es todo, y pintar una cara es esa cara
  run(k, { op: "object.delete", target: "tal" })
  assert.equal(wall(), "carne")
  run(k, { op: "material.assign", target: "caja", material: "piedra" })
  assert.equal(wall(), "piedra")
  run(k, { op: "material.assign", target: "caja", material: "azul", faces: "top" })
  assert.equal(wall(), "piedra")
})

test("un modificador con parámetros de otro lo dice en vez de callárselo", () => {
  const k: any = fresh()
  run(k, { op: "mesh.box", name: "c", size: 1 })
  fails(k, { op: "modifier.add", target: "c", type: "bevel", width: 0.1, levels: 3 }, /no lleva `levels`.*subdivision/s, "bad_params")
  fails(k, { op: "modifier.add", target: "c", type: "mirror", tool: "x" }, /no lleva `tool`.*boolean/s, "bad_params")
  run(k, { op: "modifier.add", target: "c", type: "bevel", width: 0.1 })
  fails(k, { op: "modifier.update", target: "c", type: "bevel", count: 4 }, /no lleva `count`.*array/s, "bad_params")
})

const CUBE: Op = { op: "mesh.box", name: "a", size: 1 }, GRID: Op = { op: "mesh.sphere", name: "a", kind: "uv", radius: 0.5, segments: 24, rings: 12 }
/** Lo que deja cada modificador en una pieza sencilla. `volume`: lo que debe medir, hecho a mano. */
const EACH: { name: string; make?: Op[]; mods: Op[]; volume?: number; within?: number; open?: boolean; and?: (k: any, m: any) => void }[] = [
  { name: "subdivision con todas sus aristas vivas", mods: [{ type: "subdivision", levels: 3, crease: "all" }], volume: 1 },
  { name: "subdivision con las de arriba vivas", mods: [{ type: "subdivision", levels: 3, crease: { boundaryOf: "top" } }], and: (_, m) => assert.deepEqual([m.bbox().max[2] > 0.499, m.bbox().min[2] > -0.45], [true, true]) },
  { name: "solidify hacia dentro", make: [{ op: "mesh.plane", name: "a", size: [1, 1] }], mods: [{ type: "solidify", thickness: 0.1 }], volume: 0.1, and: (_, m) => assert.deepEqual([m.bbox().min[2], m.bbox().max[2]], [-0.1, 0]) },
  { name: "solidify a los dos lados", make: [{ op: "mesh.plane", name: "a", size: [1, 1] }], mods: [{ type: "solidify", thickness: 0.1, side: "both" }], volume: 0.1, and: (_, m) => assert.deepEqual([m.bbox().min[2], m.bbox().max[2]], [-0.05, 0.05]) },
  { name: "solidify hacia fuera, pintado", make: [{ op: "mesh.plane", name: "a", size: [1, 1] }], mods: [{ type: "solidify", thickness: 0.1, side: "out", material: "rojo" }], volume: 0.1, and: (k, m) => assert.deepEqual([m.bbox().max[2], get(k, "a").materials.at(-1), m.regions.filter((_: string, r: number) => m.FM.some((s: number, f: number) => m.FR[f] === r && s === get(k, "a").materials.length - 1)).sort()], [0.1, "rojo", ["inner", "rim"]]) },
  { name: "solidify de una caja: el grosor es el que se pide, también en las esquinas", mods: [{ type: "solidify", thickness: 0.1 }], volume: 1 - 0.8 ** 3 },
  { name: "solidify de un tejado de dos aguas", make: [{ op: "mesh.sweep", name: "a", profile: { rect: [1, 1] }, path: [[0, 0, 0], [0, 1, 0]], caps: false }], mods: [{ type: "solidify", thickness: 0.05, side: "out" }], volume: 1.1 ** 2 - 1 },
  { name: "extrude de tres caras que hacen esquina: cada una avanza lo que se pide", mods: [{ type: "extrude", faces: { or: ["top", "front", "right"] }, distance: 0.2 }], volume: 1.2 ** 3 },
  { name: "bevel solo arriba", mods: [{ type: "bevel", width: 0.1, segments: 1, edges: { boundaryOf: "top" }, tag: "canto" }], volume: 0.9 + (0.1 / 3) * (1 + 0.64 + 0.8), and: (_, m) => assert.ok(m.regionCounts().canto >= 4) },
  { name: "lattice que estira", mods: [{ type: "lattice", move: { top: [0, 0, 1] } }], volume: 2 },
  { name: "lattice que estrecha", mods: [{ type: "lattice", scale: { top: [0.5, 0.5, 1] } }], volume: (1 + 0.25 + 0.5) / 3 },
  { name: "lattice que abomba solo el centro", mods: [{ type: "lattice", points: [3, 3, 2], move: { "top-center": [0, 0, 0.2] } }], and: (_, m) => { const v = Array.from({ length: m.nv }, (_, i) => m.vert(i)); near(Math.max(...v.map((p) => p[2])), 0.7, 1e-3, "el centro llega a donde se dice"); assert.ok(v.filter((p) => Math.abs(p[0]) > 0.499).every((p) => p[2] <= 0.5 + 1e-9), "los bordes no se mueven") } },
  { name: "extrude", mods: [{ type: "extrude", faces: "top", distance: 0.5, tag: "cuello" }], volume: 1.5, and: (_, m) => assert.equal(m.regionCounts()["cuello.side"], 4) },
  { name: "extrude que estrecha", mods: [{ type: "extrude", faces: "top", distance: 0.5, scale: 0.5 }], volume: 1 + (0.5 / 3) * (1 + 0.25 + 0.5) },
  { name: "inset hundido", mods: [{ type: "inset", faces: "top", amount: 0.2, depth: -0.5 }], volume: 1 - (0.5 / 3) * (1 + 0.36 + 0.6) },
  { name: "inset y extrude, uno sobre lo que deja el otro", mods: [{ type: "inset", faces: "top", amount: 0.25 }, { type: "extrude", faces: "top", distance: 1 }], volume: 1.25 },
  { name: "slice que borra la mitad", mods: [{ type: "slice", at: 0, clear: "above" }], volume: 0.5, and: (_, m) => assert.equal(m.regionCounts()["slice.cap"], 1) },
  { name: "slice sin borrar", mods: [{ type: "slice", axis: "x", at: [-0.2, 0.1, 0.3] }], volume: 1, and: (_, m) => assert.equal(m.nf, 2 + 4 * 4) },
  { name: "slice en unas caras", mods: [{ type: "slice", at: 0, faces: "front" }], volume: 1, and: (_, m) => assert.equal(m.nf, 7) },
  { name: "weld", make: [CUBE, { op: "modifier.add", target: "a", type: "array", count: 2, offset: [1, 0, 0] }], mods: [{ type: "weld" }], volume: 2, and: (_, m) => assert.deepEqual([m.nv, m.nf], [12, 10], "la pared de en medio se va: antes se quedaba una de las dos, con aristas de tres caras") },
  { name: "deform retorcido", mods: [{ type: "deform", kind: "twist", angle: 90 }], volume: 1, within: 0.05, and: (_, m) => assert.ok(m.nf > 40, "se corta sola") },
  { name: "deform estrechado", mods: [{ type: "deform", kind: "taper", start: 1, end: 0.5 }], volume: (1 + 0.25 + 0.5) / 3 },
  { name: "wire", mods: [{ type: "wire", thickness: 0.1, sides: 4 }], and: (_, m) => { assert.deepEqual(Object.keys(m.regionCounts()).sort(), ["wire", "wire.joint"]); assert.ok(m.volume() > 0.08 && m.volume() < 0.14, `${m.volume()}`); assert.ok(m.bbox().max[0] < 0.58 && m.bbox().max[0] > 0.54) } },
  { name: "wire de unas aristas, con la superficie", mods: [{ type: "wire", thickness: 0.1, edges: { boundaryOf: "top" }, keep: true }], and: (_, m) => assert.ok(m.regionCounts().top === 1 && m.regionCounts()["wire.joint"] > 0) },
  { name: "wrap de una lámina sobre una caja", make: [{ op: "mesh.box", name: "suelo", size: [12, 12, 1], at: [0, 0, -2] }, { op: "mesh.plane", name: "a", size: [1, 1] }], mods: [{ type: "wrap", onto: "suelo", gap: 0.01, direction: [0, 0, -1] }], open: true, and: (_, m) => { near(m.bbox().max[2], -1.49, 1e-9); near(m.bbox().min[2], -1.49, 1e-9) } },
  { name: "displace", make: [GRID], mods: [{ type: "displace", mask: { noise: { size: 0.3 } }, height: 0.1, detail: 0.05 }], and: (_, m) => assert.ok(m.volume() > 0.52 && m.bbox().max[0] < 0.61) },
  { name: "smooth", mods: [{ type: "subdivision", levels: 2, simple: true }, { type: "smooth", iterations: 3 }], and: (_, m) => assert.ok(m.volume() < 0.97 && m.volume() > 0.6) },
  { name: "decimate", make: [GRID], mods: [{ type: "decimate", faces: 200 }], volume: 0.4937, within: 0.04, and: (_, m) => assert.ok(m.FV.length - 2 * m.nf <= 200) },
  { name: "remesh", make: [CUBE, { op: "mesh.box", name: "b", size: 1, at: [0.5, 0, 0] }, { op: "object.join", target: ["a", "b"] }], mods: [{ type: "remesh", size: 0.05 }], volume: 1.5, within: 0.02 },
  { name: "mirror", make: [{ op: "mesh.box", name: "a", size: 1 }, { op: "mesh.transform", target: "a", move: [2, 0, 0] }], mods: [{ type: "mirror", axis: "x" }], volume: 2 },
  { name: "imprint", mods: [{ type: "imprint", outline: { rect: [0.5, 0.5] }, depth: -0.2 }], volume: 0.95 },
]
/** El volumen por sus triángulos: una cara alabeada no mide lo mismo cortada por una diagonal que por la otra. */
const bulk = (m: any): number => {
  const { positions: P } = trianglesOf(m, 0)
  let v = 0
  for (let i = 0; i < P.length; i += 9) v += (P[i] * (P[i + 4] * P[i + 8] - P[i + 5] * P[i + 7]) - P[i + 1] * (P[i + 3] * P[i + 8] - P[i + 5] * P[i + 6]) + P[i + 2] * (P[i + 3] * P[i + 7] - P[i + 4] * P[i + 6])) / 6
  return v
}
const closed = (m: any): boolean => [...m.edges().values()].every((f: any) => f.length === 2)
const setUp = (k: any, e: (typeof EACH)[number]): string => {
  const r = run(k, { op: "material.create", name: "rojo", color: "#c02020" }, ...(e.make ?? [CUBE])), id = [...k.doc.state.objects.keys()].includes("a") ? "a" : r.results.at(-1).id
  run(k, ...e.mods.map((m) => ({ op: "modifier.add", target: id, ...m })))
  return id
}

test("cada modificador deja lo que dice, y nada abierto", () => {
  for (const e of EACH) {
    const k: any = fresh(), id = setUp(k, e), m = seen(k, id), base = get(k, id).mesh
    assert.equal(closed(m), !e.open, e.name)
    if (e.volume !== undefined) near(m.volume(), e.volume, (e.within ?? 1e-9) * Math.max(1, e.volume), e.name)
    try { e.and?.(k, m) } catch (x) { throw new Error(`${e.name}: ${(x as Error).message}`) }
    // La malla de debajo ni se toca, y al quitarlo se vuelve a ella
    k.history({ action: "undo" })
    if (e.mods.length === 1 && !e.make) assert.equal(seen(k, id), base, e.name)
  }
})

test("cualquier modificador aguanta aplicar un giro y una escala, copiarse, hornearse, y guardar y abrir", async () => {
  for (const e of EACH) for (const turn of [30, 0]) {
    const k: any = fresh(), id = setUp(k, e), world = (o: string): number[] => { const s = k.doc.state, m = seen(k, o).transformed(worldMatrix(s, get(k, o))), b = m.bbox(); return [bulk(m), ...b.min, ...b.max] }, same = (a: number[], b: number[], why: string, tol = 1e-6): void => a.forEach((v, i) => near(v, b[i], tol, `${e.name}, ${why}:`))
    run(k, { op: "object.transform", target: id, move: [1, 2, 3], rotate: [0, 0, turn], scale: [2, 2, 2] })
    const was = world(id)
    run(k, { op: "object.duplicate", target: id, name: "copia" })
    same(world("copia"), was, "copiado")
    // El relieve lee su dibujo donde estaba, y rehacer con cuadros girados da otros cuadros: iguales de forma, no de números
    const loose = /displace|remesh|decimate|smooth/.test(e.name)
    run(k, { op: "object.apply", target: "copia" })
    assert.deepEqual([get(k, "copia").t, get(k, "copia").r, get(k, "copia").s], [[0, 0, 0], [0, 0, 0], [1, 1, 1]], e.name)
    same(world("copia"), was, "con el giro aplicado", loose ? 0.12 : 1e-6)
    // Sin girar, solo a otro tamaño, siguen vivos casi todos; y ninguno sale con otras caras
    if (!turn) assert.equal(get(k, "copia").modifiers.length, get(k, id).modifiers.length, e.name)
    if (!loose) assert.equal(seen(k, "copia").nf, seen(k, id).nf, e.name)
    await k.io({ action: "save", file: "uno" })
    await k.io({ action: "open", file: "uno", force: true })
    assert.equal(get(k, id).modifiers.length, e.mods.length + (e.make?.filter((o) => o.op === "modifier.add").length ?? 0), e.name)
    same(world(id), was, "abierto")
    run(k, { op: "modifier.apply", target: id })
    assert.equal(get(k, id).modifiers.length, 0)
    same(world(id), was, "horneado")
    // Lo reflejado mide lo mismo, del derecho
    run(k, { op: "object.duplicate", target: "copia", name: "espejo", mirror: "x" })
    near(world("espejo")[0], world("copia")[0], loose ? 0.12 : 1e-6, `${e.name}, reflejado`)
  }
})

test("hornear solo los primeros deja vivos los demás, y las copias iguales comparten el resultado", () => {
  const k: any = fresh()
  run(k, CUBE, { op: "modifier.add", target: "a", type: "extrude", faces: "top", distance: 1 }, { op: "modifier.add", target: "a", type: "bevel", width: 0.1 }, { op: "modifier.add", target: "a", type: "array", count: 3, offset: [3, 0, 0] })
  const was = seen(k, "a")
  run(k, { op: "modifier.apply", target: "a", index: 0 })
  assert.deepEqual([get(k, "a").modifiers.map((m: any) => m.type), get(k, "a").mesh.volume()], [["bevel", "array"], 2])
  near(seen(k, "a").volume(), was.volume(), 1e-9)
  run(k, { op: "object.duplicate", target: "a", name: "b", move: [0, 5, 0], count: 3 })
  for (const id of ["b", "b.2", "b.3"]) assert.equal(seen(k, id), seen(k, "a"))
  // Cambiar el último no repite los de antes
  const beveled = evaluatedMesh({ ...get(k, "a"), modifiers: get(k, "a").modifiers.slice(0, 1) })
  run(k, { op: "modifier.update", target: "a", type: "array", count: 5 })
  assert.equal(evaluatedMesh({ ...get(k, "a"), modifiers: get(k, "a").modifiers.slice(0, 1) }), beveled)
  near(seen(k, "a").volume(), (was.volume() / 3) * 5, 1e-9)
})

test("pedir un modificador mal explica cómo se pide bien", () => {
  const k: any = fresh()
  run(k, CUBE, { op: "mesh.sphere", name: "bola", radius: 0.5 })
  fails(k, { op: "modifier.add", target: "a", type: "lattice", move: { arriba: [0, 0, 1] } }, /top|arriba/)
  fails(k, { op: "modifier.add", target: "a", type: "lattice" }, /`move`.*`scale`/)
  fails(k, { op: "modifier.add", target: "a", type: "extrude", faces: "nada", distance: 1 }, /No hay ninguna cara en la región "nada"/)
  fails(k, { op: "modifier.add", target: "a", type: "curve", along: "bola" }, /curva/)
  fails(k, { op: "modifier.add", target: "a", type: "wrap", onto: "a" }, /no puede pegarse a sí mismo/)
  run(k, { op: "modifier.add", target: "a", type: "wrap", onto: "bola" })
  fails(k, { op: "modifier.add", target: "bola", type: "wrap", onto: "a" }, /se perseguirían/)
  fails(k, { op: "modifier.add", target: "bola", type: "subdivision", crease: [{ edges: "all", amount: 3 }] }, /va de 0 a 1/)
  fails(k, { op: "modifier.add", target: "bola", type: "decimate" }, /`faces`, `ratio` o `error`/)
  fails(k, { op: "modifier.add", target: "bola", type: "wire", grosor: 1 }, /thickness/)
  // Con otros nombres
  assert.match(k.do({ ops: [{ op: "lattice", target: "a" }] }).error.hint, /modifier\.add/)
  // La ayuda dice los de cada tipo
  const h = k.help({ topic: "modifier.add" })
  assert.match(JSON.stringify(h), /by type|por tipo|lattice/)
})
