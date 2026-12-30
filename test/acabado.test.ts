import { test } from "node:test"
import assert from "./asegura.ts"
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Kulture } from "../src/engine.ts"
import { m4, aimEuler, v3, type Vec3 } from "../src/math/vec.ts"
import { worldMatrix } from "../src/core/doc.ts"
import { irradianceOnAxis, lensTangents } from "../src/core/scene.ts"
import { PRESETS } from "../src/tex/presets.ts"
import { normalizeLayers } from "../src/tex/grammar.ts"
import { objectTexture } from "../src/tex/prepare.ts"
import { encodePNG } from "../src/look/png.ts"

const fresh = () => new Kulture(mkdtempSync(join(tmpdir(), "kulture-")))
const ok = (r: any) => {
  assert.equal(r.ok, true, JSON.stringify(r.error))
  return r
}
const BOX = { op: "mesh.box", name: "pieza", size: [0.3, 0.2, 0.25], at: [0, 0, 0.125] }

test("una luz se coloca por relación, mira a su objetivo y su nivel se convierte en vatios", () => {
  const k = fresh()
  const r = ok(k.do({ ops: [BOX, { op: "light.create", name: "a", type: "point", at: [0, -2, 0.125], lookAt: "pieza", level: 1 }, { op: "light.create", name: "b", type: "sun", target: "pieza", azimuth: 90, elevation: 0 }, { op: "light.create", name: "c", type: "area", at: [0, 0, 1.125], lookAt: [0, 0, 0.125], size: [1, 1], level: 1 }] }))
  const [, a, b, c] = r.results as any[]
  assert.ok(Math.abs(a.power - 4 * Math.PI * 4 * Math.PI) < 0.01, `puntual a 2 m: ${a.power}`)
  assert.ok(Math.abs(b.power - Math.PI) < 0.001 && b.position[0] > 0.3 && Math.abs(b.position[1]) < 1e-6, "azimut 90 = desde +X")
  const lc = k.doc.state.objects.get("c")!.light!
  assert.ok(Math.abs(irradianceOnAxis(lc, 1) - Math.PI) < 1e-9)
  // Su −Z local apunta al objetivo
  const o = k.doc.state.objects.get("a")!
  const fwd = m4.dir(worldMatrix(k.doc.state, o), [0, 0, -1])
  assert.ok(v3.dist(fwd, [0, 1, 0]) < 1e-9)
  // power y level juntos no; al moverla sin lookAt sigue apuntando al mismo sitio
  assert.equal(k.do({ ops: [{ op: "light.update", id: "a", power: 10, level: 1 }] }).ok, false)
  ok(k.do({ ops: [{ op: "light.update", id: "a", at: [2, 0, 0.125] }] }))
  const fwd2 = m4.dir(worldMatrix(k.doc.state, k.doc.state.objects.get("a")!), [0, 0, -1])
  assert.ok(v3.dist(fwd2, [-1, 0, 0]) < 1e-9)
  const typo = k.do({ ops: [{ op: "light.create", type: "sopt" }] })
  assert.match((typo.error as any).hint, /spot/)
})

test("los montajes de luces no se acumulan y se orientan hacia la cámara", () => {
  const k = fresh()
  ok(k.do({ ops: [BOX, { op: "camera.frame", azimuth: 90, elevation: 10 }, { op: "light.rig", preset: "product" }] }))
  const r = ok(k.do({ ops: [{ op: "light.rig", preset: "dramatic" }] }))
  const rig = r.results[0] as any
  assert.deepEqual(rig.replaced.sort(), ["luz.fill", "luz.key", "luz.rim"])
  const lights = [...k.doc.state.objects.values()].filter((o) => o.kind === "light")
  assert.equal(lights.length, 2)
  assert.ok(lights.every((o) => o.tags.includes("rig")))
  // La cámara mira desde +X: la principal queda en ese lado
  assert.ok(k.doc.state.objects.get("luz.key")!.t[0] > -0.2)
  assert.match((k.do({ ops: [{ op: "light.rig", preset: "produc" }] }).error as any).hint, /product/)
})

test("camera.frame encuadra el objetivo con la proporción de la escena y reutiliza la cámara", () => {
  for (const aspect of ["4:3", "1:1", "9:16"]) {
    const k = fresh()
    ok(k.do({ ops: [BOX, { op: "scene.set", aspect }, { op: "camera.frame", target: "pieza", view: "persp", fill: 0.7 }] }))
    ok(k.do({ ops: [{ op: "camera.frame", azimuth: -20, elevation: 40, lens: 100, fill: 0.7 }] }))
    const cams = [...k.doc.state.objects.values()].filter((o) => o.kind === "camera")
    assert.equal(cams.length, 1)
    assert.equal(k.doc.state.scene.camera, cams[0].id)
    const w = worldMatrix(k.doc.state, cams[0])
    const { tanX, tanY } = lensTangents(100, k.doc.state.scene.aspect)
    let worst = 0
    for (let c = 0; c < 8; c++) {
      const p: Vec3 = [(c & 1 ? 0.15 : -0.15) - w[12], (c & 2 ? 0.1 : -0.1) - w[13], (c & 4 ? 0.25 : 0) - w[14]]
      const x = p[0] * w[0] + p[1] * w[1] + p[2] * w[2], y = p[0] * w[4] + p[1] * w[5] + p[2] * w[6], z = -(p[0] * w[8] + p[1] * w[9] + p[2] * w[10])
      worst = Math.max(worst, Math.abs(x) / (z * tanX), Math.abs(y) / (z * tanY))
    }
    assert.ok(Math.abs(worst - 0.7) < 1e-6, `${aspect}: ${worst}`)
  }
})

test("ajustes de escena: se validan, se deshacen y se guardan con el proyecto", () => {
  const k = fresh()
  ok(k.do({ ops: [BOX, { op: "scene.studio", target: "pieza", backdrop: "#1f3a5f" }] }))
  ok(k.do({ ops: [{ op: "scene.studio", backdrop: "navy", rig: "soft", azimuth: 10 }] }))
  const st = k.doc.state
  assert.equal([...st.objects.values()].filter((o) => o.kind === "camera").length, 1, "repetir el estudio no duplica")
  assert.equal([...st.objects.values()].filter((o) => o.kind === "light").length, 2)
  assert.equal(st.scene.floor, "shadow")
  assert.equal(typeof st.scene.background, "object")
  ok(k.do({ ops: [{ op: "scene.set", exposure: 1.5, tone: "filmic", aspect: 2 }, { op: "scene.environment", preset: "sky", strength: 0.4 }] }))
  assert.equal(k.doc.state.scene.exposure, 1.5)
  k.history({ action: "undo" })
  assert.equal(k.doc.state.scene.exposure, "auto")
  for (const [bad, hint] of [[{ background: 5 }, /color/], [{ tone: "aces" }, /neutral/], [{ camera: "no-hay" }, /./], [{ aspect: "raro" }, /4:3/], [{ exposure: "mucha" }, /./], [{}, /./]] as const) {
    const r = k.do({ ops: [{ op: "scene.set", ...bad }] })
    assert.equal(r.ok, false, JSON.stringify(bad))
    assert.match(JSON.stringify(r.error), hint)
  }
  // Guardar y abrir conserva luces, cámara activa y ajustes
  ok(k.do({ ops: [{ op: "scene.set", exposure: 0.5 }] }))
  k.io({ action: "save", file: "estudio.kulture.json" })
  k.io({ action: "new", force: true })
  k.io({ action: "open", file: "estudio.kulture.json" })
  const s2 = k.doc.state
  assert.equal(s2.scene.exposure, 0.5)
  assert.equal(s2.scene.camera, "camara")
  assert.ok(s2.objects.get("luz.key")?.light && s2.objects.get("camara")?.camera)
  // Borrar la cámara activa deja la escena sin cámara; renombrarla la sigue
  ok(k.do({ ops: [{ op: "object.set", target: "camara", name: "principal" }] }))
  assert.equal(k.doc.state.scene.camera, "principal")
  ok(k.do({ ops: [{ op: "object.delete", target: "principal" }] }))
  assert.equal(k.doc.state.scene.camera, null)
})

test("el desgaste deja ver lo que hay debajo de cada material: metal solo bajo la pintura de metal", () => {
  const k = fresh(), light = (hex: string) => [1, 3, 5].reduce((s, i) => s + parseInt(hex.slice(i, i + 2), 16), 0)
  const worn = (preset?: string, more: Record<string, unknown> = {}): any => {
    ok(k.do({ ops: [{ op: "material.create", name: `w-${preset ?? "liso"}`, ...(preset ? { preset } : { color: "#803020" }), wear: 0.5, ...more }] }))
    const m: any = [...k.doc.state.materials.values()].at(-1)
    return { m, set: m.layers.find((l: any) => l.name === "wear").set }
  }
  for (const preset of ["wood", "walnut", "mahogany", "plastic", "leather", "ceramic", "stone", undefined]) {
    const { m, set } = worn(preset)
    assert.ok(!set.metallic, `${preset}: no asoma metal`)
    assert.ok(light(set.color) > light(m.color) || preset === "ceramic", `${preset}: lo gastado es más claro (${m.color} → ${set.color})`)
    assert.ok(set.roughness > m.roughness, `${preset}: y más mate`)
  }
  assert.equal(worn("painted-metal").set.metallic, 1)
  // El metal desgastado brilla más, y lo que se pida a mano manda siempre
  const steel = worn("steel")
  assert.ok(steel.set.roughness < steel.m.roughness && steel.set.color === undefined)
  assert.equal(worn("pine", { wear: { amount: 0.5, reveal: { color: "#112233" } } }).set.color, "#112233")
})

test("materiales hechos, desgaste y suciedad: se expanden a capas válidas", () => {
  const k = fresh()
  for (const [name, p] of Object.entries(PRESETS)) {
    assert.doesNotThrow(() => normalizeLayers(p.layers ?? []), name)
    ok(k.do({ ops: [{ op: "material.create", name: `m-${name}`, preset: name }] }))
  }
  const r = ok(k.do({ ops: [BOX, { op: "mesh.bevel", target: "pieza", width: 0.01, segments: 3 }, { op: "material.create", name: "carcasa", preset: "painted-metal", color: "#2c5aa0", wear: 0.5, dirt: 0.3 }, { op: "material.assign", target: "pieza", material: "carcasa" }] }))
  assert.deepEqual((r.results[2] as any).layers, [...PRESETS["painted-metal"].layers!.map((l) => l.name), "wear", "dirt"])
  const t = k.ask({ what: "texture", object: "pieza" }) as any
  const wear = t.slots[0].layers.find((l: any) => l.name === "wear")
  assert.ok(parseFloat(wear.coverage) > 1 && parseFloat(wear.coverage) < 25, `desgaste ${wear.coverage}`)
  assert.ok(t.warnings.some((w: string) => /dirt.*no se ve/.test(w)), "una caja no tiene huecos: se avisa")
  assert.match((k.do({ ops: [{ op: "material.create", name: "x", preset: "aluminio" }] }).error as any).hint, /aluminum/)
  assert.equal(k.do({ ops: [{ op: "material.create", name: "x", color: "red", wear: 3 }] }).ok, false)
  const glass = ok(k.do({ ops: [{ op: "material.create", name: "cristal", color: "white", opacity: 0.3 }] }))
  assert.ok(glass.warnings.some((w: string) => /transmission/.test(w)))
})

test("capas: añadir, cambiar, reordenar y quitar; lo que no casa avisa en vez de romper", () => {
  const k = fresh()
  ok(k.do({ ops: [BOX, { op: "material.create", name: "acero", color: "steel", metallic: 1, roughness: 0.4 }, { op: "material.assign", target: "pieza", material: "acero" }] }))
  let r = ok(k.do({ ops: [{ op: "layer.add", material: "acero", name: "oxido", set: { color: "rust", metallic: 0, roughness: 0.9 }, mask: { noise: { size: 0.03 }, coverage: 0.3 } }, { op: "layer.add", material: "acero", set: { roughness: 0.1 }, mask: "edges" }] }))
  assert.deepEqual((r.results[1] as any).layers, ["oxido", "capa-2"])
  assert.deepEqual((r.results[1] as any).usedBy, ["pieza"])
  r = ok(k.do({ ops: [{ op: "layer.add", material: "acero", name: "franja", set: { color: "yellow" }, mask: { region: "no-existe" }, below: "oxido" }] }))
  assert.deepEqual((r.results[0] as any).layers, ["franja", "oxido", "capa-2"])
  assert.ok(r.warnings.some((w: string) => /franja.*pieza/.test(w)))
  r = ok(k.do({ ops: [{ op: "layer.update", material: "acero", layer: "franja", mask: { region: "top" }, set: { roughness: 0.2, color: null }, above: "capa-2", name: "tapa" }] }))
  assert.deepEqual((r.results[0] as any).layers, ["oxido", "capa-2", "tapa"])
  const tapa = k.doc.state.materials.get("acero")!.layers!.find((l) => l.name === "tapa")!
  assert.deepEqual(tapa.set, { roughness: 0.2 })
  // La textura evaluada cambia con cada operación (la versión del material sube)
  const ot = objectTexture(k.doc.state, k.doc.state.objects.get("pieza")!)
  assert.equal(ot.layerAmount(0, 2, [0, 0, 0.125], [0, 0, 1], ot.tri.triFace.findIndex((f) => k.doc.state.objects.get("pieza")!.mesh!.regionOf(f) === "top")), 1)
  ok(k.do({ ops: [{ op: "layer.remove", material: "acero", layer: "oxido" }] }))
  assert.deepEqual(k.doc.state.materials.get("acero")!.layers!.map((l) => l.name), ["capa-2", "tapa"])
  assert.match((k.do({ ops: [{ op: "layer.update", material: "acero", layer: "oxdo", amount: 0.5 }] }).error as any).hint, /capa-2/)
  assert.equal((k.do({ ops: [{ op: "layer.add", material: "acero", name: "tapa", set: { color: "red" } }] }).error as any).code, "duplicate")
  assert.match((k.do({ ops: [{ op: "layer.add", material: "acero", set: { color: "red" }, mask: { noise: { scale: 2 } } }] }).error as any).hint, /size/)
  // material.update con layers sustituye la pila; [] la vacía
  ok(k.do({ ops: [{ op: "material.update", id: "acero", layers: [] }] }))
  assert.equal(k.doc.state.materials.get("acero")!.layers, undefined)
})

test("las texturas no saltan al aplicar la transformación ni al duplicar en espejo", () => {
  const k = fresh()
  ok(k.do({ ops: [
    { op: "mesh.box", name: "pieza", size: [0.3, 0.2, 0.25], at: [0.5, 0.2, 0.3], rotate: [10, 25, 40] },
    { op: "object.transform", target: "pieza", scale: [1.5, 1, 0.8] },
    { op: "material.create", name: "m", color: "#808080", layers: [{ name: "n", set: { color: "#000000" }, mask: { noise: { size: 0.05 } } }, { name: "g", set: { roughness: 1 }, mask: { gradient: { axis: "x" } } }] },
    { op: "material.assign", target: "pieza", material: "m" },
  ] }))
  const sample = () => {
    const st = k.doc.state, o = st.objects.get("pieza")!
    const ot = objectTexture(st, o)
    const w = worldMatrix(st, o), inv = m4.invert(w)
    const out = new Float64Array(12)
    // Los mismos puntos DEL MUNDO antes y después
    return [[0.5, 0.2, 0.3], [0.55, 0.25, 0.33], [0.45, 0.15, 0.27], [0.6, 0.22, 0.31]].map((p) => {
      ot.surface(0, m4.point(inv, p as Vec3), [0, 0, 1], 0, 0, out)
      return [out[0], out[4]]
    })
  }
  const before = sample()
  ok(k.do({ ops: [{ op: "object.apply", target: "pieza" }] }))
  const after = sample()
  for (let i = 0; i < before.length; i++) for (let c = 0; c < 2; c++) assert.ok(Math.abs(before[i][c] - after[i][c]) < 1e-6, `punto ${i}: ${before[i]} → ${after[i]}`)
  assert.ok(k.doc.state.objects.get("pieza")!.texFrame, "la malla cambió de espacio: el marco de textura lo compensa")
  // Una luz duplicada sigue siendo una luz
  ok(k.do({ ops: [{ op: "light.create", name: "l", at: [1, -1, 1], lookAt: "pieza" }, { op: "object.duplicate", target: "l", name: "l2", mirror: "x" }] }))
  const l2 = k.doc.state.objects.get("l2")!
  assert.ok(l2.light && l2.t[0] < 0)
  const aim = l2.light!.aim!
  assert.ok(v3.dist(m4.dir(m4.rotationEuler(l2.r), [0, 0, -1]), v3.norm(v3.sub(aim, l2.t))) < 1e-9)
  void aimEuler
})

test("la ayuda enseña lo nuevo y sus ejemplos funcionan", () => {
  const k = fresh()
  ok(k.do({ ops: [
    { op: "mesh.box", name: "pieza", size: 0.3, at: [0, 0, 0.15] }, { op: "mesh.box", name: "espada", size: [0.05, 0.02, 0.6], at: [1, 0, 0.3] },
    { op: "material.create", name: "acero", color: "steel", metallic: 1 }, { op: "material.create", name: "piel", color: "skin" }, { op: "material.create", name: "cuero", color: "leather" }, { op: "material.create", name: "prueba" },
    { op: "material.assign", target: "pieza", material: "acero" },
    { op: "mesh.cylinder", name: "botella", radius: 0.04, height: 0.25, at: [0, 0, 0.12] }, { op: "mesh.box", name: "tele", size: [1.2, 0.04, 0.7] }, { op: "mesh.box", name: "caja", size: 0.3 },
    ...["ladera", "cresta", "rocas"].map((name) => ({ op: "mesh.box", name, size: [2, 2, 0.1] })),
  ] }))
  // Las fotos que nombran los ejemplos
  mkdirSync(join(k.root, "proyectos", "fotos"), { recursive: true })
  for (const f of ["ladrillo.jpg", "pared.jpg", "etiqueta.png", "paisaje.jpg", "fragil.png"]) writeFileSync(join(k.root, "proyectos", "fotos", f), encodePNG(8, 6, new Uint8Array(8 * 6 * 3).fill(120), 3))
  // Y las de referencia, con algo que se distinga del fondo
  const shot = new Uint8Array(60 * 48 * 3).fill(215)
  for (let y = 8; y < 40; y++) shot.fill(60, (y * 60 + 15) * 3, (y * 60 + 45) * 3)
  for (const f of ["silla.jpg", "radio.png"]) writeFileSync(join(k.root, "proyectos", "fotos", f), encodePNG(60, 48, shot, 3))
  for (const topic of ["photos", "materials", "masks", "pieces", "presets", "lights", "render", "reference"]) assert.ok(JSON.stringify(k.help(topic)).length > 500, topic)
  for (const family of ["layer", "light", "camera", "scene", "material"]) {
    const h = k.help(family) as any
    for (const op of h.ops) for (const ex of op.examples ?? []) {
      if (ex.faces === "empunadura" || ex.op === "scene.ground" || ex.op === "camera.track") continue
      const r = k.do({ ops: [ex], dryRun: true })
      const prior: Record<string, unknown>[] = ex.op === "light.update" || ex.op === "camera.update" ? [{ op: "light.create", name: "principal", target: "pieza" }, { op: "camera.create", name: "camara", at: [1, -2, 1], lookAt: "pieza" }] : ex.op === "camera.match" && ex.id ? [{ op: "camera.match", image: "fotos/radio.png", view: "front", name: ex.id }] : ex.op === "layer.update" || ex.op === "layer.remove" ? [{ op: "layer.add", material: "acero", name: "oxido", set: { color: "rust" } }] : []
      const r2 = prior.length ? k.do({ ops: [...prior, ex], dryRun: true }) : r
      assert.equal(r2.ok, true, `${ex.op}: ${JSON.stringify(r2.error)}`)
    }
  }
  const recipes = (k.help("materials") as any).recipes
  for (const rec of recipes) assert.equal(k.do({ ops: [rec.do], dryRun: true }).ok, true, JSON.stringify(rec.do))
  assert.ok((k.ask({ what: "lights" }) as any).environment.preset)
  assert.ok((k.ask({ what: "materials" }) as any).materials.length >= 4)
  assert.ok((k.ask({ what: "materials", id: "acero" }) as any).material.id === "acero")
})
