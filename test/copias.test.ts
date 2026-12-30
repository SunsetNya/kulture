// Las copias de una forma se guardan una sola vez al renderizar. Lo que se comprueba: que la imagen es la misma que
// colocando cada copia en el mundo (en el procesador y en la tarjeta), que de verdad no ocupan, y que comparten lo caro
// aunque tengan otro tamaño.

import { test, after } from "node:test"
import assert from "./asegura.ts"
import type { Kulture } from "../src/engine.ts"
import type { State } from "../src/core/doc.ts"
import { closeGpu, gpuUnavailableReason, openGpu } from "../src/gpu/device.ts"
import { GpuTracer } from "../src/gpu/tracer.ts"
import { makeContext, traceTile } from "../src/render/integrator.ts"
import { createFilm } from "../src/render/post.ts"
import { packScene } from "../src/render/scene.ts"
import type { Film, PackedScene } from "../src/render/types.ts"
import { prepareTexture } from "../src/tex/prepare.ts"
import { fresh, ok, paint } from "./ayuda.ts"

const gpu = await openGpu()
const skip = gpu ? false : `sin tarjeta gráfica: ${gpuUnavailableReason()}`
after(() => closeGpu())

const W = 120, H = 80
const go = (k: Kulture, ...ops: any[]) => ok(k.do({ ops }))
/** Copias de `id`: cada una con su nombre, su sitio y lo demás que se quiera cambiar (escala, giro). */
const copies = (id: string, list: [string, number[], object?][]): any[] =>
  list.flatMap(([name, move, set]) => [{ op: "object.duplicate", target: id, name, move }, ...(set ? [{ op: "object.transform", target: name, ...set }] : [])])

/** Una pieza gastada con relieve, vidrio, una hoja recortada en una foto, una cola posada y una tela, con copias de todo tipo. */
function everything(): State {
  const k = fresh()
  paint(k, "hoja.png", 32, 32, (x, y) => [40, 140, 50, Math.hypot(x - 16, y - 16) < 12 ? 255 : 0])
  go(k,
    { op: "mesh.plane", name: "suelo", size: [5, 4] },
    { op: "material.create", name: "gastado", color: "#336699", metallic: 1, roughness: 0.4, layers: [
      { name: "oxido", set: { color: "#aa5522", roughness: 0.9, height: 0.002 }, mask: { noise: { size: 0.05 }, coverage: 0.4 } },
      { name: "cantos", set: { color: "#eeeeee" }, mask: { edges: {} } }, { name: "arriba", set: { color: "#cc2222" }, mask: { faces: "top" } }] },
    { op: "material.create", name: "vidrio", color: "#aaffcc", transmission: 1, roughness: 0.05 },
    { op: "material.create", name: "hoja", photo: { file: "hoja.png", size: 0.4 } },
    { op: "material.create", name: "rayas", color: "#d9a98a", layers: [{ name: "b", set: { color: "#1c2f5e", height: 0.003 }, mask: { stripes: { size: 0.1, axis: "z" } } }] },
    { op: "mesh.box", name: "caja", size: [0.4, 0.3, 0.5], at: [-1.6, 0.5, 0.25] }, { op: "mesh.bevel", target: "caja", width: 0.03, segments: 2 }, { op: "material.assign", target: "caja", material: "gastado" },
    { op: "mesh.sphere", name: "bola", radius: 0.2, at: [-0.9, -0.9, 0.25], segments: 24, smooth: 180 }, { op: "material.assign", target: "bola", material: "vidrio" },
    { op: "mesh.plane", name: "hojas", size: [0.4, 0.4], at: [-0.4, -0.4, 0.6], rotate: [50, 0, 10] }, { op: "mesh.subdivide", target: "hojas", levels: 3 }, { op: "material.assign", target: "hojas", material: "hoja" },
    { op: "mesh.cylinder", name: "cola", radius: 0.08, height: 0.8, at: [0.9, 0.9, 0.4], segments: 16, smooth: 60 }, { op: "mesh.subdivide", target: "cola", levels: 2 }, { op: "material.assign", target: "cola", material: "rayas" },
    { op: "rig.create", name: "huesos", template: "chain", fit: "cola", count: 4, prefix: "h", bind: ["cola"] }, { op: "rig.pose", target: "huesos", bones: { "h.2": { rotate: [0, 40, 0] }, "h.3": { rotate: [0, 40, 0] } } },
    { op: "mesh.box", name: "mesa", size: [0.3, 0.3, 0.3], at: [1.7, -0.9, 0.15] }, { op: "cloth.cover", name: "trapo", on: "mesa", overhang: 0.08, detail: 0.04 }, { op: "material.assign", target: "trapo", material: "rayas" },
  )
  go(k,
    ...copies("caja", [["grande", [0.8, 0.2, 0.1], { scale: 1.5, rotate: [10, 20, 30] }], ["chata", [1.7, 0.1, 0], { scale: [1.3, 0.8, 0.5], rotate: [0, 0, 30] }], ["reflejada", [2.6, 0, 0], { scale: [-1, 1.1, 0.7], rotate: [0, 15, 40] }]]),
    ...copies("bola", [["bola2", [0.6, 0, 0], { scale: 0.8 }], ["bola3", [1.2, 0, 0], { scale: [0.9, -1.2, 0.8] }]]),
    ...copies("hojas", [["hojas2", [0.4, 0.1, 0.1], { rotate: [70, 20, 40] }], ["hojas3", [0.8, 0, 0.1], { scale: [-1, 1, 1], rotate: [60, 0, 0] }]]),
    ...copies("cola", [["cola2", [0.5, -0.4, 0], { scale: 1.2 }], ["cola3", [-0.8, 0.3, 0], { scale: [1, -1, 0.9] }]]),
    ...copies("trapo", [["trapo2", [-0.5, -0.1, 0.1], { scale: 0.8 }], ["trapo3", [0.4, 0.3, 0.2], { scale: [-1, 1, 1], rotate: [0, 20, 0] }]]),
  )
  return k.doc.state
}
const state = everything()

function onCpu(scene: PackedScene, spp: number): Film {
  const film = createFilm(W, H)
  traceTile(makeContext(scene), film, 0, 0, W, H, 0, spp)
  return film
}
async function onGpu(scene: PackedScene, spp: number): Promise<Film> {
  const film = createFilm(W, H), t = await GpuTracer.create(gpu!, scene)
  try {
    await t.trace(0, spp)
    await t.read(film)
  } finally {
    t.dispose()
  }
  return film
}
/** Cuántos píxeles difieren: en el objeto que se ve y en el color. */
function compare(a: Film, b: Film): { ids: number; colors: number; light: number } {
  let ids = 0, colors = 0, la = 0, lb = 0
  for (let i = 0; i < W * H; i++) {
    if (a.objId[i] !== b.objId[i]) ids++
    let d = 0, m = 0
    for (let c = i * 3; c < i * 3 + 3; c++) {
      const x = a.colorA[c] + a.colorB[c], y = b.colorA[c] + b.colorB[c]
      d += Math.abs(x - y)
      m += x
      lb += y
    }
    la += m
    if (!(d <= 0.01 * m + 1e-3)) colors++
  }
  return { ids, colors, light: lb / la - 1 }
}

test("guardar una forma una vez da la misma imagen que colocar cada copia", () => {
  const placed = packScene(state, { width: W, height: H, worth: Infinity }).scene, once = packScene(state, { width: W, height: H, worth: 1 }).scene
  assert.equal(placed.bvh.copies, undefined)
  // Todas las copias, y la original de cada forma: 4 cajas, 3 bolas, 3 hojas, 3 colas y 3 trapos
  assert.equal(once.bvh.copies!.at.length / 3, 16)
  assert.ok(once.triSlot.length < placed.triSlot.length / 2.5, `${once.triSlot.length} de ${placed.triSlot.length}`)
  const d = compare(onCpu(placed, 4), onCpu(once, 4))
  assert.ok(d.ids <= 2 && d.colors <= W * H * 0.002 && Math.abs(d.light) < 1e-3, JSON.stringify(d))
  // El encuadre automático no depende de cómo se guarden
  placed.camera.eye.forEach((v, i) => assert.ok(Math.abs(v - once.camera.eye[i]) < 1e-6))
})

test("GPU: las copias dan la misma imagen que lo colocado, y que el procesador", { skip }, async () => {
  const placed = packScene(state, { width: W, height: H, worth: Infinity }).scene, once = packScene(state, { width: W, height: H, worth: 1 }).scene
  const a = await onGpu(placed, 64), b = await onGpu(once, 64), d = compare(a, b)
  assert.ok(d.ids <= 4 && d.colors <= W * H * 0.01 && Math.abs(d.light) < 2e-3, JSON.stringify(d))
  const cpu = onCpu(once, 64), e = compare(cpu, b)
  assert.ok(e.ids <= W * H * 0.005 && Math.abs(e.light) < 0.01, JSON.stringify(e))
})

/** Lo peor de todos los objetos: qué parte de sus píxeles (los que ven los dos) cambia de color. */
function worst(scene: PackedScene, a: Film, b: Film): { id: string; part: number } {
  const seen = new Float64Array(scene.objects.length + 1), off = new Float64Array(scene.objects.length + 1)
  for (let i = 0; i < W * H; i++) {
    if (a.objId[i] !== b.objId[i]) continue
    let d = 0, m = 0
    for (let c = i * 3; c < i * 3 + 3; c++) {
      d += Math.abs(a.colorA[c] + a.colorB[c] - b.colorA[c] - b.colorB[c])
      m += a.colorA[c] + a.colorB[c]
    }
    seen[a.objId[i]]++
    if (!(d <= 0.03 * m + 1e-3)) off[a.objId[i]]++
  }
  let out = { id: "", part: 0 }
  scene.objects.forEach((o, i) => {
    assert.ok(seen[i + 1] >= 30, `"${o.id}" apenas se ve: ${seen[i + 1]} píxeles`)
    if (off[i + 1] / seen[i + 1] >= out.part) out = { id: o.id, part: off[i + 1] / seen[i + 1] }
  })
  return out
}

/** Un palo a rayas con relieve y una hoja recortada, con copias agrandadas y reflejadas. `posed`: atados a unos huesos que apenas se doblan. */
function bones(posed: boolean): State {
  const k = fresh()
  paint(k, "hoja.png", 32, 32, (x, y) => [40 + x * 6, 140, 50 + y * 6, x + y < 34 ? 255 : 0])
  const rig = (id: string, bend: number[]): any[] => [{ op: "rig.create", name: `huesos-${id}`, template: "chain", fit: id, count: 2, prefix: `${id}-`, bind: [id] }, { op: "rig.pose", target: `huesos-${id}`, bones: { [`${id}-.2`]: { rotate: bend } } }]
  go(k,
    { op: "mesh.plane", name: "suelo", size: [4, 3] }, { op: "light.create", name: "sol", type: "sun", at: [-1, 1, 4], lookAt: [0, 0, 0] },
    { op: "material.create", name: "rayas", color: "#d9a98a", layers: [{ name: "b", set: { color: "#1c2f5e", height: 0.004 }, mask: { stripes: { size: 0.1, axis: [0.3, 0.2, 1], soft: 0.4 } } }] },
    { op: "material.create", name: "hoja", photo: { file: "hoja.png", size: 0.5 } },
    { op: "mesh.box", name: "palo", size: [0.2, 0.16, 0.8], at: [-1.2, 0.3, 0.4] }, { op: "mesh.subdivide", target: "palo", levels: 2, simple: true }, { op: "material.assign", target: "palo", material: "rayas" },
    { op: "mesh.plane", name: "ala", size: [0.5, 0.5], at: [-1.2, -0.6, 0.7], rotate: [35, 0, 10] }, { op: "mesh.subdivide", target: "ala", levels: 2, simple: true }, { op: "material.assign", target: "ala", material: "hoja" },
    ...(posed ? [...rig("palo", [0, 0.002, 0]), ...rig("ala", [0.002, 0, 0])] : []),
    ...copies("palo", [["palo2", [0.8, 0, 0], { scale: 1.4 }], ["palo3", [1.6, 0, 0], { scale: [-1, 1.2, 0.8], rotate: [0, 0, 25] }]]),
    ...copies("ala", [["ala2", [0.8, 0, 0], { scale: 1.3 }], ["ala3", [1.6, 0, 0], { scale: [-1, 1, 1.2] }]]),
  )
  return k.doc.state
}

test("lo posado lleva la textura de su reposo, también agrandado y reflejado, y su recorte da la misma sombra", { timeout: 60000 }, async () => {
  const still = bones(false), posed = bones(true)
  const focus = ["palo", "palo2", "palo3", "ala", "ala2", "ala3"]
  for (const worth of [Infinity, 1]) {
    const a = packScene(still, { width: W, height: H, worth, focus }).scene, b = packScene(posed, { width: W, height: H, worth, focus }).scene
    assert.equal(b.objects.filter((o) => o.restP).length, 6)
    const d = worst(a, onCpu(a, 4), onCpu(b, 4))
    assert.ok(d.part < 0.005, `procesador, ${worth}: ${JSON.stringify(d)}`)
    if (!gpu) continue
    const e = worst(a, await onGpu(a, 64), await onGpu(b, 64))
    assert.ok(e.part < 0.005, `tarjeta, ${worth}: ${JSON.stringify(e)}`)
  }
})

test("dos mil copias no ocupan más que una, y se preparan en un momento", () => {
  const k = fresh()
  go(k, { op: "mesh.plane", name: "suelo", size: [20, 20] }, { op: "mesh.sphere", name: "roca", radius: 0.1, kind: "ico", subdivisions: 4, at: [0, 0, 5] },
    { op: "material.create", name: "piedra", preset: "worn-steel" }, { op: "material.assign", target: "roca", material: "piedra" },
    { op: "object.scatter", source: "roca", on: "suelo", count: 2000, spacing: 0.05, scale: [0.6, 1.4] })
  const t = performance.now(), { scene } = packScene(k.doc.state, { width: 64, height: 40 }), ms = performance.now() - t
  assert.equal(scene.objects.length, 2001)
  assert.equal(scene.triSlot.length, 5120 + 2)
  const size = scene.bvh.tri.byteLength + scene.bvh.nodesF.byteLength + scene.normals.byteLength + scene.bvh.copies!.m.byteLength
  assert.ok(size < 2e6, `${(size / 1e6).toFixed(1)} MB (colocadas serían unos 800)`)
  // Los cantos de cada tamaño salen de unas pocas tablas, no de una por copia
  const fields = new Set(scene.objects.map((o) => o.prep.edges).filter(Boolean))
  assert.ok(fields.size <= 6, `${fields.size} tablas de cantos`)
  assert.ok(ms < 4000, `${ms.toFixed(0)} ms`)
})

test("lo que se calcula para una textura lo comparten las copias de otro tamaño, y cambia si se mueve un vértice", () => {
  const k = fresh()
  go(k, { op: "mesh.box", name: "a", size: 1, at: [0, 0, 0.5] }, { op: "material.create", name: "m", color: "#336699", layers: [{ name: "cantos", set: { color: "#ffffff" }, mask: { edges: {} } }, { name: "arriba", set: { color: "#ff0000" }, mask: { faces: "top" } }] },
    { op: "material.assign", target: "a", material: "m" }, { op: "object.duplicate", target: "a", name: "b", move: [2, 0, 0], scale: 2.5 }, { op: "object.duplicate", target: "a", name: "c", move: [4, 0, 0], scale: [1, 1, 2] })
  const prep = (id: string) => prepareTexture(k.doc.state, k.doc.state.objects.get(id)!)
  const a = prep("a"), b = prep("b")
  assert.ok(a.edges && a.edges === b.edges && a.faceMasks[0] === b.faceMasks[0])
  assert.notEqual(a.edges, prep("c").edges, "estirada es otra forma")
  // Con el ancho fijado a mano: al subir la tapa, sus cantos suben con ella
  go(k, { op: "material.create", name: "f", color: "#336699", layers: [{ name: "cantos", set: { color: "#ffffff" }, mask: { edges: { width: 0.05 } } }] }, { op: "material.assign", target: "a", material: "f" })
  const top = () => {
    // 8 números por canto: sus dos puntas y dos datos más
    const p = prep("a"), s = p.edges!.seg
    let z = -Infinity
    for (let i = 0; i < s.length; i += 8) z = Math.max(z, s[i + 2], s[i + 5])
    return z / p.unit.k + p.unit.t[2]
  }
  const before = top()
  go(k, { op: "mesh.transform", target: "a", faces: "top", move: [0, 0, 1] })
  assert.ok(Math.abs(top() - before - 1) < 1e-3, `subió ${top() - before}`)
})

test("una copia aplastada del todo se ve igual entre muchas copias que sola", () => {
  const seen = (count: number) => {
    const k = fresh()
    go(k, { op: "mesh.torus", name: "aro", radius: 0.3, tube: 0.1, at: [0, 0, 0.3] }, { op: "object.duplicate", target: "aro", name: "plano", move: [0.9, 0, 0] }, { op: "object.transform", target: "plano", scale: [1, 1, 0] }, ...(count ? [{ op: "object.duplicate", target: "aro", name: "otro", count, move: [0, 0, 5] }] : []))
    const { scene } = packScene(k.doc.state, { width: W, height: H, focus: ["aro", "plano"], view: { azimuth: 35, elevation: 25 }, worth: 1 }), film = onCpu(scene, 1), id = scene.objects.findIndex((o) => o.id === "plano") + 1
    return film.objId.reduce((n, v) => n + (v === id ? 1 : 0), 0)
  }
  const alone = seen(0), many = seen(8)
  assert.ok(alone > 60 && Math.abs(alone - many) <= 3, `${alone} sola, ${many} entre copias`)
})

test("el metal cepillado, visto por la testa, no depende del último decimal: igual en una copia que suelto", async () => {
  const k = fresh()
  // La veta sale casi recta de la cara de arriba: ahí no marca ninguna dirección y el reflejo tiene que ser redondo
  go(k, { op: "scene.environment", preset: "studio" }, { op: "light.create", name: "sol", type: "sun", at: [2, -3, 5], lookAt: [0, 0, 0], power: 4 }, { op: "mesh.box", name: "p", size: [0.6, 0.5, 0.2], rotate: [0, 20, 10] },
    { op: "material.create", name: "m", color: "#aaaaaa", metallic: 1, roughness: 0.3, anisotropy: 0.8, grain: "z" }, { op: "material.assign", target: "p", material: "m" }, { op: "object.duplicate", target: "p", count: 4, move: [0.7, 0, 0], rotate: [20, 0, 30] })
  const pack = (worth: number) => packScene(k.doc.state, { width: W, height: H, view: { azimuth: 20, elevation: 45 }, worth }).scene, once = pack(1), alone = onCpu(pack(Infinity), 16), d = compare(alone, onCpu(once, 16))
  assert.ok(d.colors <= W * H * 0.001, `procesador: ${d.colors} píxeles distintos`)
  if (gpu) assert.ok(compare(alone, await onGpu(once, 16)).colors <= W * H * 0.01, "tarjeta")
  // Y en los lados se sigue notando
  go(k, { op: "material.update", id: "m", anisotropy: 0 })
  const flat = compare(alone, onCpu(pack(Infinity), 16)).colors
  assert.ok(flat > W * H * 0.02, `solo cambian ${flat} píxeles`)
})
