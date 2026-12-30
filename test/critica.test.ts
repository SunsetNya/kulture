// La crítica de una imagen: cada apunte sale cuando toca, no sale cuando no, y su propio arreglo lo borra.
import { test } from "node:test"
import assert from "./asegura.ts"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Kulture } from "../src/engine.ts"

type Op = Record<string, unknown>
const fresh = () => new Kulture(mkdtempSync(join(tmpdir(), "kulture-")))
const run = (k: Kulture, ...ops: Op[]) => { const r = k.do({ ops }); assert.ok(r.ok, JSON.stringify(r.error)); return r }
const notes = (k: Kulture, what?: string) => (k.ask({ what: "critique" }) as any).notes.filter((n: any) => !what || n.what === what) as { what: string; share: number; objects?: string[]; why: string; do?: Op[] }[]
/** Una caja con los cantos matados y un material con capas, sobre un suelo, vista de lado y sin nada que reprochar. */
const WORN: Op[] = [{ op: "material.create", name: "pino", color: "#b98d5b", roughness: 0.5 }, { op: "layer.add", material: "pino", name: "uso", set: { roughness: 0.7 }, mask: "noise" }]
const box = (name: string, more: Op = {}): Op[] => [{ op: "mesh.box", name, size: [0.4, 0.3, 0.3], at: [0, 0, 0.15], material: "pino", ...more }, { op: "modifier.add", target: name, type: "bevel", width: 0.004, segments: 2 }]
const EYE: Op = { op: "camera.frame", name: "ojo", azimuth: 30, elevation: 20 }

test("lo que está bien no lleva ningún apunte, y sin cámara se dice cómo poner una", () => {
  const k = fresh()
  assert.throws(() => k.ask({ what: "critique" }), (e: any) => e.code === "not_found" && /camera\.frame/.test(e.details.hint))
  run(k, ...WORN, ...box("caja"), EYE)
  assert.deepEqual(notes(k), [])
  // Que no se vea nada no es estar bien: es lo peor que puede pasar
  run(k, { op: "object.transform", target: "caja", move: [0, 0, 5] })
  assert.deepEqual(notes(k).map((n) => [n.what, n.share]), [["sin sujeto", 100]])
  assert.throws(() => k.ask({ what: "critique", id: "caja" }), (e: any) => /no es una cámara/.test(e.message) && /ojo/.test(e.details.hint))
})

test("cantos vivos: los ve, dice cuánto matarlos y ya no están; lo redondo y lo finísimo no cuentan", () => {
  const k = fresh()
  run(k, ...WORN, { op: "mesh.box", name: "caja", size: [0.4, 0.3, 0.3], at: [0, 0, 0.15], material: "pino" }, { op: "mesh.sphere", name: "bola", radius: 0.1, at: [0.5, 0, 0.1], material: "pino" }, { op: "mesh.box", name: "hoja", size: [0.3, 0.2, 0.0004], at: [-0.5, 0, 0.0002], material: "pino" }, EYE)
  const [n] = notes(k, "cantos vivos")
  assert.deepEqual(n.objects, ["caja"])
  assert.ok(n.share > 5 && n.share < 60, `${n.share}`)
  const width = n.do![0].width as number
  assert.ok(width >= 0.0004 && width <= 0.005, `${width}`)
  run(k, ...n.do!)
  assert.deepEqual(notes(k, "cantos vivos"), [])
})

test("material liso, colores que no existen y arcilla de fábrica", () => {
  const k = fresh()
  run(k, ...WORN, { op: "material.create", name: "nieve", color: "#ffffff" }, { op: "material.create", name: "pantalla", color: "#ff0000" }, { op: "material.create", name: "vacio", color: "#000000" }, ...box("a", { material: "nieve" }), ...box("b", { material: "pantalla", at: [0.5, 0, 0.15] }), ...box("c", { material: "vacio", at: [1, 0, 0.15] }), ...box("d", { material: undefined, at: [1.5, 0, 0.15] }), EYE)
  assert.deepEqual(notes(k, "color imposible").flatMap((n) => n.objects).sort(), ["a", "b", "c"])
  assert.deepEqual(notes(k, "material liso").flatMap((n) => n.objects).sort(), ["a", "b", "c"])
  assert.deepEqual(notes(k, "sin material").map((n) => n.objects), [["d"]])
  run(k, ...notes(k).flatMap((n) => n.do ?? []))
  assert.deepEqual([...notes(k, "color imposible"), ...notes(k, "material liso")], [])
  // Con una foto o una capa de color encima manda lo que se ve, no el blanco de debajo
  const l = fresh()
  run(l, { op: "material.create", name: "base", color: "#ffffff" }, { op: "layer.add", material: "base", name: "tinte", set: { color: "#8a6b4a" } }, ...box("caja", { material: "base" }), EYE)
  assert.deepEqual(notes(l, "color imposible"), [])
})

test("el color del conjunto: lo que se confunde con el fondo, lo que no tiene claros ni oscuros, y los colores que se pelean", () => {
  const LAYER = (id: string): Op => ({ op: "layer.add", material: id, name: "uso", set: { roughness: 0.7 }, mask: "noise" }), k = fresh()
  // Una caja beis delante de una pared del mismo beis; el retratado es ella
  run(k, ...WORN, { op: "material.create", name: "igual", color: "#b68b5c", roughness: 0.9 }, ...box("caja"), { op: "mesh.box", name: "pared", size: [6, 0.1, 4], at: [0, 1, 0], material: "igual" }, { op: "camera.frame", name: "ojo", target: "caja", azimuth: 20, elevation: 10, fill: 0.4 })
  const [lost] = notes(k, "se confunde con el fondo")
  assert.ok(lost && lost.objects!.includes("caja") && /"igual"/.test(lost.why), JSON.stringify(notes(k)))
  run(k, ...lost.do!)
  assert.deepEqual(notes(k, "se confunde con el fondo"), [])
  // Tres grises casi iguales, sin nada oscuro ni claro; con uno oscuro, ya no
  const grey = (dark: string): Kulture => { const g = fresh(), id = ["g1", "g2", "g3"]; run(g, ...["#8a8a88", "#90918e", dark].flatMap((color, i) => [{ op: "material.create", name: id[i], color, roughness: 0.7 }, LAYER(id[i])]), { op: "mesh.box", name: "suelo", size: [6, 6, 0.1], at: [0, 0, -0.05], material: "g1" }, ...box("a", { material: "g2" }), ...box("b", { material: "g3", at: [0.5, 0, 0.15] }), { op: "camera.frame", name: "ojo", target: ["a", "b"], azimuth: 25, elevation: 30, fill: 0.7 }); return g }
  assert.equal(notes(grey("#959591"), "sin claros ni oscuros").length, 1)
  assert.equal(notes(grey("#1c1c1e"), "sin claros ni oscuros").length, 0)
  // Cinco cajas de cinco colores chillones; con su arreglo quedan dos que mandan
  const v = fresh(), loud = ["#d92b20", "#1f9e35", "#1d3fd0", "#e0b800", "#a01fc0"]
  run(v, ...loud.flatMap((color, i) => [{ op: "material.create", name: `v${i}`, color, roughness: 0.6 }, ...box(`c${i}`, { material: `v${i}`, at: [(i % 2) * 0.45, 0, 0.15 + Math.floor(i / 2) * 0.31] })]), { op: "camera.frame", name: "ojo", azimuth: 0, elevation: 8 })
  const [fight] = notes(v, "colores que se pelean")
  assert.ok(fight && fight.do!.length === 3, JSON.stringify(notes(v)))
  run(v, ...fight.do!)
  assert.deepEqual(notes(v, "colores que se pelean"), [])
})

test("copias calcadas: las sueltas en la misma postura; ni las giradas ni las que son redondas", () => {
  const k = fresh()
  run(k, ...WORN, ...box("libro"), { op: "object.duplicate", target: "libro", count: 3, move: [0.6, 0, 0] }, { op: "mesh.sphere", name: "bola", radius: 0.1, at: [0, -0.6, 0.1], material: "pino" }, { op: "object.duplicate", target: "bola", count: 3, move: [0.6, 0, 0] }, EYE)
  const [n, ...rest] = notes(k, "copias calcadas")
  assert.equal(rest.length, 0)
  // Tres giros y un tono para cada una
  assert.deepEqual(n.do!.map((d: any) => d.op), ["object.transform", "object.transform", "object.transform", "material.update"])
  assert.deepEqual((n.do![3] as any).pieces, { by: "object", vary: 0.15 })
  assert.ok(n.objects!.every((id) => id.startsWith("libro")), `${n.objects}`)
  run(k, ...n.do!)
  assert.deepEqual(notes(k, "copias calcadas"), [])
})

test("lo que flota: por grupos que se tocan, y el arreglo lo lleva justo hasta donde se apoya", () => {
  const k = fresh()
  // Una lámpara y su bombilla, a 2 cm de la mesa; la mesa sí toca el suelo
  run(k, ...WORN, ...box("mesa"), ...box("lampara", { size: [0.1, 0.1, 0.2], at: [0, 0, 0.42] }), ...box("bombilla", { size: [0.05, 0.05, 0.05], at: [0, 0, 0.545] }), EYE)
  const [n, ...rest] = notes(k, "flota")
  assert.equal(rest.length, 0)
  assert.deepEqual(n.objects, ["lampara", "bombilla"])
  assert.match(n.why, /"mesa", a 20 mm|"mesa", a 0\.02 m/)
  run(k, ...n.do!)
  assert.deepEqual(notes(k, "flota"), [])
  assert.equal((k.ask({ what: "contacts" }) as any).floatingTogether, undefined)
  // Un hueco que en la imagen no llega a un píxel no se cuenta
  run(k, { op: "object.transform", target: ["lampara", "bombilla"], move: [0, 0, 0.003] }, { op: "camera.update", id: "ojo", lens: 18 })
  assert.deepEqual((k.ask({ what: "contacts" }) as any).floatingTogether, [{ ids: ["lampara", "bombilla"], closest: "lampara", to: "mesa", gap: 0.0025 }])
  assert.deepEqual(notes(k, "flota"), [])
})

test("la luz: de frente aplana y sin tamaño recorta las sombras", () => {
  const k = fresh()
  run(k, ...WORN, ...box("caja"), EYE)
  const at = k.doc.state.objects.get("ojo")!.t
  run(k, { op: "light.create", name: "flash", type: "point", power: 100, radius: 0, at: [at[0], at[1], at[2] + 0.05], target: "caja" })
  assert.deepEqual(notes(k).map((n) => n.what).sort(), ["luz de frente", "sombras a cuchillo"])
  run(k, ...notes(k, "sombras a cuchillo")[0].do!)
  assert.deepEqual(notes(k, "sombras a cuchillo"), [])
  run(k, { op: "light.update", id: "flash", at: [1.5, -0.6, 1.5] })
  assert.deepEqual(notes(k), [])
})

test("cortado por poco: se queda sin una punta; entero o cortado de verdad, no", () => {
  const k = fresh()
  run(k, ...WORN, ...box("caja"), { op: "camera.create", name: "ojo", at: [0, -2, 0.15], lookAt: [0, 0, 0.15], lens: 50 })
  assert.deepEqual(notes(k, "cortado por poco"), [])
  const half = (z: number) => run(k, { op: "camera.update", id: "ojo", at: [z, -2, 0.15], lookAt: [z, 0, 0.15] })
  half(0.5)
  assert.match(notes(k, "cortado por poco")[0].why, /"caja" le falta un [\d.]+ % por la izquierda/)
  half(0.75)
  assert.deepEqual(notes(k, "cortado por poco"), [])
})

test("caras en el mismo sitio: dice cuáles son, y su orden las separa", () => {
  const k = fresh()
  run(k, ...WORN, ...box("caja"), { op: "material.create", name: "chapa", color: "#7a8a99", roughness: 0.4, metallic: 1 }, { op: "mesh.box", name: "placa", size: [0.2, 0.02, 0.1], at: [0, -0.14, 0.15], material: "chapa" }, EYE)
  const [n, ...more] = notes(k, "caras en el mismo sitio")
  assert.equal(more.length, 0)
  assert.deepEqual(n.objects, ["placa", "caja"])
  assert.ok(n.share > 0.5, `${n.share} % de la imagen`)
  run(k, ...n.do!)
  assert.deepEqual(notes(k, "caras en el mismo sitio"), [])
})
