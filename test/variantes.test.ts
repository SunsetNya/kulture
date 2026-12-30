// Probar varias versiones sin tocar la escena, verlas juntas y quedarse con una.
import { test } from "node:test"
import assert from "./asegura.ts"
import { readImage } from "../src/io/image.ts"
import { fresh, near, photo, run } from "./ayuda-fotos.ts"

const TABLE = 'mesh.box("tablero", { size: [1.2, 0.6, 0.04], at: [0, 0, 0.72] }); for (const p of grid(2, 2, 1.08, 0.48)) mesh.cylinder("pata", { radius: args.r, height: 0.7, at: p + [0, 0, 0.35] })'
const legs = (...r: number[]) => r.map((v) => ({ name: String(v), args: { r: v } }))

test("las variantes no tocan la escena, se ven con el mismo encuadre y keep aplica una en un solo paso", () => {
  const { k } = fresh(), before = k.doc.state, seq = k.doc.seq
  const r = k.do({ script: 'mesh.box("caja", { size: [0.4, 0.4, args.h], at: [0, 0, args.h / 2] })', variants: [{ name: "baja", args: { h: 0.4 } }, { args: { h: 0.8 } }], look: { view: "front", size: 256 } } as any)
  assert.ok(r.ok)
  assert.equal(k.doc.state, before)
  assert.equal(k.doc.seq, seq)
  assert.deepEqual(r.variants.map((v: any) => [v.name, v.size]), [["baja", [0.4, 0.4, 0.4]], ["B", [0.4, 0.4, 0.8]]])
  assert.equal(r.best, undefined)
  // La de 40 cm se ve la mitad de alta que la de 80: la misma cámara para las dos
  const { data, width, height, channels } = readImage(r.png), tall = (x: number) => { let n = 0; for (let y = 0; y < height; y++) { const i = (y * width + x) * channels; if (data[i + 1] > 90 && data[i + 1] > data[i] + 25) n++ } return n }
  const [a, b] = [tall(128), tall(256 + 2 + 128)]
  assert.ok(Math.abs(a / b - 0.5) < 0.04, `${a} y ${b}`)
  const kept = k.do({ keep: "B" } as any)
  assert.ok(kept.ok, JSON.stringify(kept.error))
  assert.equal(k.doc.seq, seq + 1)
  near(k.ask({ what: "measure", object: "caja" }).size as number[], [0.4, 0.4, 0.8], 1e-9)
  assert.match(k.doc.history.at(-1)!.label, /Variante «B»/)
  k.history({ action: "undo" })
  assert.equal(k.doc.state, before)
})

test("con una foto elige la que más se parece aunque la cámara se pusiera a ojo, y keep se queda también con su cámara", () => {
  const { k, save } = fresh(), all = ["tablero", "pata", "pata.2", "pata.3", "pata.4"]
  k.do({ script: TABLE, args: { r: 0.025 } })
  run(k, { op: "material.create", name: "roble", color: "#8a5a32" }, { op: "material.assign", target: all, material: "roble" }, { op: "camera.frame", name: "ojo", azimuth: 15, elevation: 8 })
  save("mesa.png", photo(k, "ojo"))
  run(k, { op: "object.delete", target: [...all, "ojo"] }, { op: "camera.match", image: "mesa.png", azimuth: 19, elevation: 5, height: 0.74, name: "foto" })
  const eye = k.doc.state.objects.get("foto")!.t, r = k.do({ script: TABLE, variants: legs(0.015, 0.025, 0.05), look: false } as any)
  assert.equal(r.best, "0.025", JSON.stringify(r.variants))
  assert.deepEqual(k.doc.state.objects.get("foto")!.t, eye)
  assert.ok(k.do({ keep: "best" } as any).ok)
  near([k.ask({ what: "compare" }).score as number], [r.variants[1].compare.score], 0.5)
})

test("cualquier pregunta sirve para compararlas; con la crítica gana la que menos se delata", () => {
  const { k } = fresh()
  run(k, { op: "mesh.box", name: "caja", size: [0.4, 0.3, 0.3], at: [0, 0, 0.15] }, { op: "camera.frame", name: "ojo", azimuth: 30, elevation: 20 })
  const r = k.do({ variants: [{ name: "igual", ops: [{ op: "object.set", target: "caja", visible: true }] }, { name: "matado", ops: [{ op: "mesh.bevel", target: "caja", edges: "sharp", width: 0.004 }] }], ask: [{ what: "critique" }, { what: "measure", object: "caja" }], look: false } as any)
  assert.equal(r.best, "matado")
  assert.ok(r.variants[0].critique.some((s: string) => /^cantos vivos [\d.]+ %$/.test(s)), JSON.stringify(r.variants[0]))
  near(r.variants[1].measure.size, [0.4, 0.3, 0.3], 1e-6)
  // Con el criterio claro, en una sola llamada
  const one = k.do({ variants: [{ ops: [{ op: "object.transform", target: "caja", move: [0, 0, 1] }] }, { ops: [{ op: "object.transform", target: "caja", move: [0, 0, 0] }, { op: "mesh.bevel", target: "caja", edges: "sharp", width: 0.004 }] }], ask: { what: "critique" }, keep: "best", look: false } as any)
  assert.equal(one.kept.variant, "B")
  assert.ok(k.doc.state.objects.get("caja")!.mesh!.nf > 6)
})

test("si una falla se dice por qué y siguen las demás; y los errores explican qué hacer", () => {
  const { k } = fresh()
  const r = k.do({ script: TABLE, variants: [...legs(0.02), { name: "mala", args: { r: -1 } }], look: false } as any)
  assert.ok(r.ok)
  assert.match(r.variants[1].error.message, /radius/)
  const bad = (req: object) => { try { const x = k.do(req as any); return `${x.error?.message} ${x.error?.hint ?? ""}` } catch (e: any) { return `${e.message} ${e.details?.hint ?? ""}` } }
  assert.match(bad({ script: TABLE, variants: [{ args: { r: -1 } }, { args: { r: -2 } }], look: false }), /Ninguna variante/)
  assert.match(bad({ variants: [{ args: { r: 1 } }, { args: { r: 2 } }] }), /no hay guion/)
  assert.match(bad({ script: TABLE, variants: [{ arg: { r: 1 } }, { args: { r: 2 } }] }), /"arg".*args/)
  assert.match(bad({ script: TABLE, variants: legs(0.02) }), /dos versiones/)
  assert.match(bad({ script: TABLE, variants: legs(0.02, 0.02) }), /se llaman "0.02"/)
  assert.match(bad({ script: TABLE, variants: legs(0.02, 0.03), dryRun: true }), /sobra/)
  assert.match(bad({ script: TABLE, ask: { what: "compare" } }), /variants/)
  assert.match(bad({ script: TABLE, keep: "0.02" }), /va solo/)
  k.do({ script: TABLE, variants: legs(0.02, 0.03), look: false } as any)
  assert.match(bad({ keep: "best" }), /mejor.*0\.02, 0\.03/)
  assert.match(bad({ keep: "0.04" }), /Ninguna variante se llama "0\.04"/)
  k.io({ action: "new", force: true })
  assert.match(bad({ keep: "0.02" }), /No has probado/)
})
