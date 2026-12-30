// El archivo de un proyecto: lo que se abre es lo que se guardó, las copias se escriben una sola vez y lo antiguo se sigue abriendo.
import { test } from "node:test"
import assert from "./asegura.ts"
import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Kulture } from "../src/engine.ts"
import type { Obj } from "../src/core/doc.ts"

/** Un motor nuevo; con `root`, en la carpeta de otro, para abrir lo que guardó. */
const fresh = (root = mkdtempSync(join(tmpdir(), "kulture-archivo-"))) => new Kulture(root) as any
const run = (k: any, ...ops: Record<string, unknown>[]) => {
  const r = k.do({ ops })
  assert.ok(r.ok, JSON.stringify(r.error))
  return r
}
const objects = (k: any): Obj[] => [...k.doc.state.objects.values()]
const meshes = (k: any) => new Set(objects(k).flatMap((o) => o.mesh ?? [])).size
/** Lo que es cada objeto, sin sus números de versión. */
const plain = (k: any) => objects(k).map(({ rev: _r, meshRev: _m, by: _b, mesh, modifiers, skin, uv, pattern, ...o }) => ({
  ...o, mesh: mesh && [mesh.P, [...mesh.FO], [...mesh.FV], [...mesh.FR], [...mesh.FM], mesh.regions], modifiers: modifiers.map((m) => m.type), pattern: pattern?.P,
  skin: skin && [skin.rig, [...skin.idx], [...skin.w].map((v) => Math.round(v * 1e4))], uv: uv && [...uv.data].map((v) => Math.round(v * 1e5)),
}))

/** Cuarenta patas iguales, dos espejos, una retocada, una pieza con espejo vivo y un corte, y un muñeco de dos mallas con huesos. */
function workshop() {
  const k = fresh()
  run(k, { op: "material.create", name: "roble", preset: "wood" }, { op: "mesh.cylinder", name: "pata", radius: 0.03, height: 0.7 }, { op: "mesh.bevel", target: "pata", width: 0.004 }, { op: "material.assign", target: "pata", material: "roble" },
    { op: "object.duplicate", target: "pata", name: "pata", count: 39, move: [0.2, 0, 0] }, { op: "object.duplicate", target: "pata", name: "otra", mirror: "x" }, { op: "object.duplicate", target: "pata.9", name: "otra", mirror: "x" },
    { op: "mesh.transform", target: "pata.5", faces: "top", scale: 1.5 }, { op: "mesh.box", name: "marco", size: [1, 0.1, 0.4], at: [0, 2, 0.5] }, { op: "mesh.box", name: "hueco", size: [0.3, 1, 0.2], at: [0.3, 2, 0.5] },
    { op: "modifier.add", target: "marco", type: "boolean", tool: "hueco" }, { op: "modifier.add", target: "marco", type: "mirror", axis: "x" })
  return k
}

test("un proyecto con copias se abre igual que se guardó, y la malla repetida va una sola vez en el archivo", () => {
  const k = workshop(), saved = k.io({ action: "save", file: "taller" }), data = JSON.parse(readFileSync(saved.file, "utf8")), again = fresh(k.root)
  assert.ok(saved.ok)
  assert.equal(data.kulture, 2)
  const own = data.objects.filter((o: any) => o.mesh && o.mesh.shared === undefined).length
  assert.deepEqual(data.objects.find((o: any) => o.id === "pata.7").mesh, data.objects.find((o: any) => o.id === "pata").mesh)
  assert.equal(own, 3, "la pata retocada, el marco y el hueco: lo que no se repite va en su objeto")
  assert.ok(again.io({ action: "open", file: saved.file }).ok)
  assert.deepEqual(plain(again), plain(k))
  assert.equal(meshes(again), meshes(k))
  assert.equal(meshes(k), 5, "patas, espejos, la retocada, el marco y el hueco")
})

test("un archivo de antes, con la malla escrita en cada copia, se abre y las copias vuelven a compartirla", () => {
  const k = workshop(), saved = k.io({ action: "save", file: "taller" }), data = JSON.parse(readFileSync(saved.file, "utf8"))
  // Como lo escribía Kulture 0.5: sin tabla
  const open = (x: any): any => (Array.isArray(x) ? x.map(open) : x && typeof x === "object" ? (typeof x.shared === "number" ? open(data.shapes[x.shared]) : Object.fromEntries(Object.entries(x).map(([key, v]) => [key, open(v)]))) : x)
  const { shapes: _s, ...rest } = data, old = join(k.root, "proyectos", "viejo.kulture.json"), again = fresh(k.root)
  writeFileSync(old, JSON.stringify({ ...open(rest), kulture: 1 }))
  assert.ok(statSync(old).size > 6 * saved.bytes, `${statSync(old).size} y ${saved.bytes}`)
  assert.ok(again.io({ action: "open", file: old }).ok)
  assert.deepEqual(plain(again), plain(k))
  assert.equal(meshes(again), 5)
  // Sin nada repetido se sigue escribiendo como siempre, y lo abre también un Kulture de antes
  const one = fresh()
  run(one, { op: "mesh.box", name: "a", size: 1 }, { op: "mesh.box", name: "b", size: 2 })
  assert.equal(JSON.parse(readFileSync(one.io({ action: "save", file: "suelto" }).file, "utf8")).kulture, 1)
})

test("un proyecto enorme va comprimido, también con su tabla de formas, y vuelve igual", () => {
  const k = fresh()
  run(k, { op: "mesh.sphere", name: "luna", radius: 1, kind: "ico", subdivisions: 6 }, { op: "object.duplicate", target: "luna", name: "luna", count: 5, move: [3, 0, 0] }, { op: "mesh.sphere", name: "sol", radius: 2, kind: "ico", subdivisions: 6, at: [0, 9, 0] }, { op: "mesh.sphere", name: "marte", radius: 0.7, kind: "ico", subdivisions: 6, at: [0, 15, 0] })
  const saved = k.io({ action: "save", file: "cielo" }), head = readFileSync(saved.file).subarray(0, 2), again = fresh(k.root)
  assert.deepEqual([...head], [0x1f, 0x8b], "comprimido")
  assert.ok(again.io({ action: "open", file: saved.file }).ok)
  assert.equal(meshes(again), 3)
  const a = objects(k), b = objects(again)
  assert.deepEqual(b.map((o) => o.id), a.map((o) => o.id))
  // Las coordenadas de las mallas enormes se guardan con una milmillonésima de metro
  for (const [i, o] of a.entries()) assert.ok(o.mesh!.P.every((v, n) => Math.abs(v - b[i].mesh!.P[n]) < 1e-9) && o.mesh!.FV.length === b[i].mesh!.FV.length)
})

test("un archivo más nuevo que este Kulture, o al que le falta una forma, lo dice claro", () => {
  const k = workshop(), saved = k.io({ action: "save", file: "taller" }), data = JSON.parse(readFileSync(saved.file, "utf8")), broken = join(k.root, "proyectos", "roto.kulture.json")
  writeFileSync(broken, JSON.stringify({ ...data, kulture: 3 }))
  assert.throws(() => fresh(k.root).io({ action: "open", file: broken }), /más nuevo/)
  writeFileSync(broken, JSON.stringify({ ...data, shapes: data.shapes.slice(0, -1) }))
  assert.throws(() => fresh(k.root).io({ action: "open", file: broken }), /le falta/)
})

test("un proyecto estropeado no se abre a medias: dice qué le pasa", () => {
  const k = fresh()
  run(k, { op: "mesh.box", name: "a", size: 1 }, { op: "object.duplicate", target: "a", move: [2, 0, 0] })
  const text = readFileSync(k.io({ action: "save", file: "bueno" }).file, "utf8"), broken = join(k.root, "proyectos", "roto.kulture.json"), again = fresh(k.root)
  run(again, { op: "mesh.box", name: "mio" })
  const cases: Record<string, [(j: any) => void, RegExp]> = {
    "una cara a un vértice que no existe": [(j) => (j.shapes[0].FV[0] = 9999), /"a" usa un vértice que no existe/],
    "coordenadas cortadas": [(j) => (j.shapes[0].P.length = 5), /faltan coordenadas/],
    "una coordenada vacía": [(j) => (j.shapes[0].P[3] = null), /faltan coordenadas/],
    "caras que no cuadran": [(j) => j.shapes[0].FO.pop(), /caras de "a" no cuadran/],
    "sin materiales por cara": [(j) => delete j.shapes[0].FM, /le faltan datos/],
    "un objeto sin sitio": [(j) => delete j.objects[1].t, /"a.copia" no dice dónde está/],
    "un objeto vacío": [(j) => (j.objects[0] = null), /objeto 1 no se entiende/],
    "un padre que no está": [(j) => (j.objects[0].parent = "nadie"), /cuelga de "nadie", que no está/],
    "en círculo": [(j) => ((j.objects[0].parent = "a.copia"), (j.objects[1].parent = "a")), /cuelga de sí mismo/],
  }
  for (const [name, [spoil, says]] of Object.entries(cases)) {
    const j = JSON.parse(text)
    spoil(j)
    writeFileSync(broken, JSON.stringify(j))
    assert.throws(() => again.io({ action: "open", file: broken, force: true }), (e: any) => e.code === "bad_file" && says.test(e.message) || assert.fail(`${name}: ${e.code} ${e.message}`), name)
  }
  assert.deepEqual([...again.doc.state.objects.keys()], ["mio"])
})

test("un proyecto sin nombre se llama como el archivo donde se guarda", () => {
  const k = fresh(), named = fresh()
  run(k, { op: "mesh.box", name: "a", size: 1 })
  k.io({ action: "save", file: "cosas/montaña-rusa" })
  assert.equal(k.doc.name, "montaña-rusa")
  k.io({ action: "save", file: "copia" })
  assert.equal(k.doc.name, "montaña-rusa", "ya tiene nombre: guardar una copia no se lo cambia")
  named.io({ action: "new", name: "Mi casa" })
  named.io({ action: "save", file: "otro" })
  assert.equal(named.doc.name, "Mi casa")
  // Los de antes, guardados sin nombre, también
  const file = join(k.root, "proyectos", "viejo.kulture.json")
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(join(k.root, "proyectos", "copia.kulture.json"), "utf8")), name: "sin-titulo" }))
  assert.equal((fresh(k.root) as any).io({ action: "open", file }).document, "viejo")
})

test("un nombre que Windows no admite se dice antes de escribir nada, con uno que sí", { skip: process.platform !== "win32" }, async () => {
  const k = fresh()
  run(k, { op: "mesh.box", name: "a", size: 1 })
  for (const [file, want] of [["con?raro*.fbx", "con-raro.fbx"], ["cosas/a:b.glb", "cosas/a-b.glb"], ["nul.obj", "nul-1.obj"], ["dir./x.stl", "dir/x.stl"]]) await assert.rejects(async () => k.io({ action: "export", file }), (e: any) => e.code === "bad_path" && e.details.example.file === want || assert.fail(`${file}: ${e.message} ${JSON.stringify(e.details)}`), file)
  assert.throws(() => k.io({ action: "save", file: "a|b" }), /no vale como nombre/)
})
