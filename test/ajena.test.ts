// Lo que se atascó la primera IA ajena que usó Kulture sin saber nada de él (27-dic-2026): cada cosa, arreglada.
import { after, test } from "node:test"
import assert from "./asegura.ts"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Kulture } from "../src/engine.ts"
import { closeGpu, gpuUnavailableReason, openGpu } from "../src/gpu/device.ts"

const gpu = await openGpu()
after(() => closeGpu())
const fresh = (): any => new Kulture(mkdtempSync(join(tmpdir(), "ajena-")))
const GLASS = 'const v = material.create("vidrio", { preset: "glass" })\nmesh.lathe("vaso", { segments: 48, material: v, profile: [[0, 0], [0.033, 0], [0.037, 0.13], [0.034, 0.13], [0.03, 0.012], [0, 0.012]] })\n'
const must = (r: any): any => { assert.equal(r.ok, true, JSON.stringify(r.error)); return r }

test("el recipiente se puede dar delante, como el objeto en las demás; y lo suelto es el nombre si el recipiente va entre llaves", () => {
  const k = fresh()
  must(k.do({ script: `${GLASS}fluid.fill("vaso", { like: "juice", level: 0.6 })` }))
  assert.equal(k.doc.state.objects.get("zumo-de-naranja").parent, "vaso")
  must(k.do({ script: 'fluid.fill("mi agua", { in: "vaso", like: "water", level: 0.3 })' }))
  assert.equal(k.doc.state.objects.get("mi-agua").parent, "vaso")
})

test("una capa que no se va a ver se dice al ponerla, y la que se ve no", () => {
  const k = fresh(), dots = { cells: { size: 0.0065, mode: "dots", radius: 0.24, vary: 0.8, soft: 0.9, jitter: 1 } }
  must(k.do({ script: GLASS }))
  const r = must(k.do({ ops: [{ op: "layer.add", material: "vidrio", name: "gotas", mask: { and: [dots, { gradient: { axis: "z", from: "90%", to: "68%" } }], coverage: 0.16, sharp: 0.55 }, set: { height: 0.0011 } }] }))
  assert.match(String(r.warnings), /"gotas" casi no se verá en "vaso": pide tapar un 16 % y tapa un 0\.\d+ %/)
  const low = must(k.do({ ops: [{ op: "layer.add", material: "vidrio", name: "nada", mask: { cells: { size: 0.03, mode: "dots", radius: 0.02 } }, set: { roughness: 0.5 } }] }))
  assert.match(String(low.warnings ?? ""), /"nada" casi no se verá/)
  const seen = must(k.do({ ops: [{ op: "layer.add", material: "vidrio", name: "vaho", mask: { noise: { size: 0.03 }, coverage: 0.4 }, set: { roughness: 0.3 } }] }))
  assert.equal(seen.warnings, undefined)
})

test("una capa se quita con `layer` o con `name`, como se puso", () => {
  const k = fresh()
  must(k.do({ ops: [{ op: "material.create", name: "m" }, { op: "layer.add", material: "m", name: "a", set: { roughness: 0.2 } }, { op: "layer.add", material: "m", name: "b", set: { roughness: 0.3 } }] }))
  must(k.do({ ops: [{ op: "layer.remove", material: "m", name: "a" }] }))
  must(k.do({ ops: [{ op: "layer.remove", material: "m", layer: "b" }] }))
  assert.equal(k.do({ ops: [{ op: "layer.remove", material: "m" }] }).ok, false)
  assert.equal(k.do({ ops: [{ op: "layer.remove", material: "m", name: "a", layer: "b" }] }).ok, false)
})

test("la ayuda dice entre qué valores va cada número", () => {
  const k = fresh(), type = (op: string, name: string): string => k.help({ topic: op }).ops[0].params.find((p: any) => p.name === name).type
  assert.equal(type("fluid.fill", "level"), "number de 0.01 a 1")
  assert.equal(type("fluid.fill", "volume"), "number > 0")
  assert.equal(type("light.create", "power"), "number ≥ 0")
  assert.equal(type("mesh.bevel", "segments"), "int de 1 a 32")
  assert.equal(type("light.create", "azimuth"), "number")
  assert.match(k.help({ topic: "light.create" }).ops[0].params.find((p: any) => p.name === "pattern").desc, /de 0\.01 a 1/)
})

test("look por una cámara, de cerca: el mismo trozo que daría render { crop }", () => {
  const k = fresh()
  must(k.do({ script: 'mesh.sphere("bola", { radius: 0.5, at: [0.8, 0, 0.5] })\ncamera.create("cam", { at: [0, -4, 0.5], lookAt: [0, 0, 0.5], lens: 40 })' }))
  const whole = k.look({ camera: "cam", size: 600 }).info, near = k.look({ camera: "cam", size: 600, crop: [0.5, 0.25, 1, 0.75] }).info, a = whole.objects[0].px, b = near.objects[0].px
  // La mitad de ancho y de alto: el doble de grande, y corrido
  assert.ok(Math.abs((b[2] - b[0]) / (a[2] - a[0]) - 2) < 0.05, `${a} ${b}`)
  assert.ok(Math.abs(b[0] - 2 * (a[0] - 300)) <= 3, `${a} ${b}`)
  assert.throws(() => k.look({ crop: [0, 0, 0.5, 0.5] }), /di cuál/)
})

test("piezas unidas que se cruzan: se avisa, y se dice que para verlas está bien; lo roto de verdad, no", () => {
  const k = fresh()
  must(k.do({ script: 'const a = mesh.box("a", { size: [1, 1, 1] }), b = mesh.box("b", { size: [0.4, 0.4, 2], at: [0.1, 0.05, 0] })\nobject.join({ target: [a, b], name: "junto" })\nmesh.plane("abierto", { size: [1, 1], at: [5, 0, 0] })' }))
  const h = k.ask({ what: "health" }).health
  assert.equal(h.junto.ok, false)
  assert.match(h.junto.looks, /no hace falta arreglarlo para un render/)
  assert.equal(h.abierto.looks, undefined)
})

test("un dibujo de luz que no se va a distinguir se dice, con cuánta haría falta; y cuánto mide donde cae", () => {
  const k = fresh(), at = { type: "spot", at: [0, -3, 1.5], lookAt: [0, 0, 1.5], angle: 40, pattern: { gobo: "window", scale: 0.5 } }
  must(k.do({ ops: [{ op: "mesh.box", name: "pared", size: [6, 0.1, 3], at: [0, 0.05, 1.5] }, { op: "light.create", name: "grande", type: "area", size: [2, 2], at: [0, -3, 2], lookAt: [0, 0, 1.5], level: 3 }] }))
  const weak = must(k.do({ ops: [{ op: "light.create", name: "ventana", ...at, level: 0.5 }] }))
  assert.match(String(weak.warnings), /El dibujo de "ventana" casi no se distinguirá.*level: \d/)
  assert.ok(Math.abs(weak.results[0].pattern.size - 2 * 3 * Math.tan(Math.PI / 9) * 0.5) < 0.01)
  const need = Number(/level: (\d+)/.exec(String(weak.warnings))![1]), strong = must(k.do({ ops: [{ op: "light.update", id: "ventana", level: need }] }))
  assert.equal(strong.warnings, undefined)
  // La que ya había mirando a otro lado no cuenta
  must(k.do({ ops: [{ op: "light.update", id: "grande", lookAt: [0, -9, 2] }] }))
  assert.equal(must(k.do({ ops: [{ op: "light.update", id: "ventana", level: 0.5 }] })).warnings, undefined)
})

test("gotas de agua: por fuera, hasta donde llega lo frío, sin pisarse, y repetirlas las cambia", () => {
  const k = fresh()
  must(k.do({ script: `${GLASS}fluid.fill("vaso", { like: "juice", level: 0.6 })` }))
  const r = must(k.do({ ops: [{ op: "fluid.dew", on: "vaso", amount: 0.2 }] })).results[0], o = k.doc.state.objects.get("gotas"), { P } = o.mesh
  assert.ok(r.drops > 500 && Math.abs(parseFloat(r.covers) - 20) < 6, JSON.stringify(r))
  assert.equal(o.parent, "vaso")
  assert.equal(k.ask({ what: "health", object: "gotas" }).health.gotas.closed, true)
  const box = k.ask({ what: "object", id: "gotas" }), top = 0.012 + 0.6 * 0.118 + 0.012 + 0.003
  let low = Infinity
  for (let i = 0; i < P.length; i += 3) { const x = P[i] + o.t[0], y = P[i + 1] + o.t[1], z = P[i + 2] + o.t[2]; low = Math.min(low, Math.hypot(x, y) - (0.033 + (0.004 * z) / 0.13)); assert.ok(z < top, `z ${z}`); if (z > 0.004) assert.ok(Math.hypot(x, y) > 0.0325, `dentro: ${Math.hypot(x, y)}`) }
  assert.ok(box.ok !== false)
  must(k.do({ ops: [{ op: "fluid.dew", on: "vaso", amount: 0.1, seed: 4 }] }))
  assert.equal([...k.doc.state.objects.values()].filter((x: any) => x.tags.includes("dew")).length, 1)
  // Una fruta: entera
  const f = must(k.do({ ops: [{ op: "mesh.sphere", name: "ciruela", radius: 0.03, at: [1, 0, 0.03] }, { op: "fluid.dew", on: "ciruela", amount: 0.15 }] })).results[1]
  assert.ok(f.drops > 100 && f.below === undefined)
  assert.match(k.do({ ops: [{ op: "fluid.dew", on: "ciruela", below: -1 }] }).error.message, /por encima de `below`/)
})

test("las bebidas de color se tragan el azul mucho antes que el rojo: sin eso, el borde sale blanco", () => {
  const k = fresh()
  must(k.do({ script: `${GLASS}fluid.fill("vaso", { like: "juice", level: 0.6 })` }))
  const [r, g, b] = k.doc.state.materials.get("zumo-de-naranja").subsurfaceRadius
  assert.ok(r < 0.002 && g < 0.6 * r && b < 0.3 * g, `${r} ${g} ${b}`)
})

test("con cáusticas, parar donde está limpio no deja trozos oscuros sin acabar", { skip: gpu ? false : gpuUnavailableReason() }, async () => {
  const k = fresh()
  must(k.do({ script: 'const m = material.create("m", { color: "#8a6a50", roughness: 0.5 }), v = material.create("vidrio", { preset: "glass" })\nmesh.box("mesa", { size: [2, 2, 0.05], at: [0, 0, -0.025], material: m })\nmesh.sphere("bola", { radius: 0.1, at: [0, 0, 0.1], material: v })\nlight.create("luz", { type: "area", at: [-0.9, 0.5, 0.9], lookAt: [0, 0, 0], level: 3, size: [0.3, 0.3] })\nscene.environment({ preset: "studio", strength: 0.03 })\ncamera.create("cam", { at: [0.5, -0.9, 0.7], lookAt: [0.1, -0.05, 0.02], lens: 50 })' }))
  const { readImage } = await import("../src/io/image.ts"), { readFileSync } = await import("node:fs")
  const shot = async (o: object): Promise<ArrayLike<number>> => { const r = await k.render({ camera: "cam", width: 480, aspect: "3:2", caustics: true, exposure: 0, wait: true, ...o }); assert.equal(r.status, "done"); return readImage(readFileSync(r.file), "a").data }
  const [good, clean] = [await shot({ samples: 4000 }), await shot({ noise: "clean", samples: 2048 })]
  let bias = 0, off = 0
  for (let i = 0; i < good.length; i++) (bias += (clean[i] - good[i]) / good.length), (off += Math.abs(clean[i] - good[i]) / good.length)
  assert.ok(Math.abs(bias) < 0.4 && off < 0.8, `sesgo ${bias}, error ${off}`)
  await k.close()
})
