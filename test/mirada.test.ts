// Mirar por una cámara: que `look`, los dos trazadores y las cuentas (onImage) vean lo mismo, con y sin perspectiva, también
// desde dentro de una sala.
import { test, after } from "node:test"
import assert from "./asegura.ts"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Kulture } from "../src/engine.ts"
import { eyeOf, fromImage, onImage } from "../src/core/eye.ts"
import { readImage } from "../src/io/image.ts"
import { packScene } from "../src/render/scene.ts"
import { createFilm, makeContext, traceTile } from "../src/render/integrator.ts"
import { closeGpu, gpuUnavailableReason, openGpu } from "../src/gpu/device.ts"
import { GpuTracer } from "../src/gpu/tracer.ts"
import type { Vec3 } from "../src/math/vec.ts"

const gpu = await openGpu(), skip = gpu ? false : `sin tarjeta gráfica: ${gpuUnavailableReason()}`
after(() => closeGpu())
const fresh = () => new Kulture(mkdtempSync(join(tmpdir(), "kulture-mirada-"))) as any
const run = (k: any, ...ops: Record<string, unknown>[]) => {
  const r = k.do({ ops })
  assert.ok(r.ok, JSON.stringify(r.error))
  return r.results
}
/** Dónde está un color en una imagen: su recuadro en píxeles. */
function spot(png: Buffer, is: (r: number, g: number, b: number) => boolean): [number, number, number, number] {
  const im = readImage(png), c = im.channels, box: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity]
  for (let y = 0; y < im.height; y++) for (let x = 0; x < im.width; x++) {
    const o = (y * im.width + x) * c
    if (!is(im.data[o], im.data[o + 1], im.data[o + 2])) continue
    box[0] = Math.min(box[0], x), box[1] = Math.min(box[1], y), box[2] = Math.max(box[2], x + 1), box[3] = Math.max(box[3], y + 1)
  }
  return box
}
const red = (r: number, g: number, b: number) => r > 90 && g < r * 0.5 && b < r * 0.5
const near = (a: ArrayLike<number>, b: ArrayLike<number>, eps: number, what = "") => Array.from(a).forEach((v, i) => assert.ok(Math.abs(v - b[i]) <= eps, `${what}: ${Array.from(a)} ≠ ${Array.from(b)}`))

/** Una caja roja de 40 × 20 × 60 cm con la esquina de abajo a la izquierda en [0.3, 0, 0.1], y otra gris para llenar. */
const SCENE = [
  { op: "mesh.box", name: "roja", size: [0.4, 0.2, 0.6], at: [0.5, 0.1, 0.4] }, { op: "mesh.box", name: "gris", size: [0.3, 0.3, 0.3], at: [-0.6, 1, 0.15] },
  { op: "material.create", name: "rojo", color: "#d01010", roughness: 1 }, { op: "material.assign", target: "roja", material: "rojo" },
  { op: "scene.set", aspect: 1.5, floor: "none", background: "#202020", tone: "neutral" }, { op: "scene.environment", preset: "soft" },
]

test("sin perspectiva, cada metro mide lo mismo en look, en el render y en las cuentas", async () => {
  const k = fresh()
  const [r] = run(k, ...SCENE, { op: "camera.create", name: "alzado", at: [0, -5, 0.5], lookAt: [0, 0, 0.5], ortho: 3 }).slice(-1)
  assert.deepEqual([r.ortho, r.lens], [3, undefined])
  // 3 m a lo ancho en 600 píxeles: 200 píxeles por metro. El centro de la imagen es [0, 0.5]
  const want = [300 + 0.3 * 200, 200 - 0.2 * 200, 300 + 0.7 * 200, 200 + 0.4 * 200]
  const look = k.look({ camera: "alzado", size: 600, grid: false, labels: false })
  assert.deepEqual([look.info.view, look.info.ortho, look.info.cmPerPixel], ["alzado", true, 0.5])
  const im = readImage(look.png)
  assert.deepEqual([im.width, im.height], [600, 400])
  near(spot(look.png, red), want, 1, "look")
  near(look.info.objects.find((o: any) => o.id === "roja").px, want, 1, "px")
  const render = await k.render({ camera: "alzado", width: 600, samples: 2, denoise: false, wait: 60, device: "cpu" })
  near(spot(render.png, red), want, 1.5, "render")
  const eye = eyeOf(k.doc.state, k.doc.state.objects.get("alzado"), 1.5)
  near(onImage(eye, [0.3, 0, 0.7]), [want[0] / 600, want[1] / 400, 5], 1e-9)
  near(fromImage(eye, want[2] / 600, want[3] / 400, 5), [0.7, 0, 0.1], 1e-9)
  // Encuadrar sin perspectiva: la caja llena el 80 % del alto, y desde arriba la planta es exacta
  const [f] = run(k, { op: "camera.frame", target: "roja", view: "front", ortho: true, fill: 0.8 })
  assert.ok(Math.abs(f.ortho - (0.6 / 0.8) * 1.5) < 1e-3, `${f.ortho}`)
  assert.deepEqual(k.ask({ what: "lights" }).cameras.find((c: any) => c.active).ortho, f.ortho)
  const [t] = run(k, { op: "camera.frame", target: "roja", view: "top", ortho: true })
  near(t.aimsAt.slice(0, 2), [0.5, 0.1], 1e-3)
  // Lo que no tiene sentido sin perspectiva se dice
  for (const bad of [{ op: "camera.update", id: "alzado", fstop: 2 }, { op: "camera.create", at: [0, -1, 0], lookAt: [0, 0, 0], ortho: 2, lens: 50 }, { op: "camera.update", id: "alzado", ortho: -1 }]) assert.equal(k.do({ ops: [bad] }).error?.code, "bad_params", JSON.stringify(bad))
  run(k, { op: "camera.update", id: "alzado", ortho: null })
  assert.equal(k.look({ camera: "alzado", size: 128 }).info.ortho, false)
})

test("con perspectiva y la cámara torcida, look encuadra igual que el render", async () => {
  const k = fresh()
  run(k, ...SCENE, { op: "camera.create", name: "c", at: [1.4, -2, 1.3], lookAt: [0.3, 0, 0.4], lens: 40, roll: 12 })
  const a = spot(k.look({ camera: "c", size: 480, grid: false, labels: false }).png, red), b = spot((await k.render({ camera: "c", width: 480, samples: 4, denoise: false, wait: 60, device: "cpu" })).png, red)
  near(a, b, 1.5)
  // Las cuentas dicen dónde cae la esquina de arriba más cercana
  const eye = eyeOf(k.doc.state, k.doc.state.objects.get("c"), 1.5), corners = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => onImage(eye, [i & 1 ? 0.7 : 0.3, i & 2 ? 0.2 : 0, i & 4 ? 0.7 : 0.1]))
  near(a, [Math.min(...corners.map((c) => c[0])) * 480, Math.min(...corners.map((c) => c[1])) * 320, Math.max(...corners.map((c) => c[0])) * 480, Math.max(...corners.map((c) => c[1])) * 320], 1.5)
  assert.match(k.do({ ops: [] }) && (() => { try { k.look({ camera: "c", view: "front" }) } catch (e: any) { return e.message } return "" })(), /no van juntos/)
  assert.throws(() => k.look({ camera: "roja" }), /no es una cámara/)
})

test("desde dentro de una sala se ven enteros el suelo y las paredes que pasan por detrás del ojo", async () => {
  const k = fresh()
  // Una sala de 4 × 6 × 2.5 m con caras de una sola pieza, y el ojo dentro
  run(k, { op: "mesh.plane", name: "suelo", size: [4, 6] }, { op: "mesh.plane", name: "pared", size: [6, 2.5], at: [-2, 0, 1.25], rotate: [90, 0, 90] }, { op: "mesh.plane", name: "fondo", size: [4, 2.5], at: [0, 3, 1.25], rotate: [90, 0, 0] },
    { op: "camera.create", name: "ojo", at: [0.5, -2, 1.5], lookAt: [-0.3, 3, 1], lens: 24 }, { op: "scene.set", aspect: 1.5, floor: "none" }, { op: "scene.environment", preset: "soft" })
  const W = 240, H = 160, info = k.look({ camera: "ojo", size: W, labels: false, grid: false, mode: "objects" }).info
  const { scene } = packScene(k.doc.state, { width: W, height: H, camera: "ojo" }), film = createFilm(W, H)
  traceTile(makeContext(scene), film, 0, 0, W, H, 0, 1)
  const count = new Map<string, number>()
  for (const i of film.objId) if (i) count.set(scene.objects[i - 1].id, (count.get(scene.objects[i - 1].id) ?? 0) + 1)
  for (const o of info.objects) assert.ok(Math.abs(o.pixels - count.get(o.id)!) < W * H * 0.012, `${o.id}: ${o.pixels} en look, ${count.get(o.id)} en el render`)
  assert.equal(info.objects.length, 3)
  assert.ok(info.objects.find((o: any) => o.id === "suelo").pixels > W * H * 0.2)
})

test("GPU: una cámara sin perspectiva da la misma imagen que en el procesador", { skip }, async () => {
  const k = fresh()
  run(k, ...SCENE, { op: "material.create", name: "madera", preset: "wood" }, { op: "material.assign", target: "gris", material: "madera" }, { op: "camera.create", name: "c", at: [2, -4, 2.2], lookAt: [0, 0.4, 0.35], ortho: 2.2 })
  const W = 96, H = 64, { scene } = packScene(k.doc.state, { width: W, height: H, camera: "c" }), n = 64
  const cpu = createFilm(W, H), card = createFilm(W, H)
  traceTile(makeContext(scene), cpu, 0, 0, W, H, 0, n)
  const tracer = await GpuTracer.create(gpu!, scene)
  try {
    await tracer.trace(0, n)
    await tracer.read(card)
  } finally {
    tracer.dispose()
  }
  const mean = (f: typeof cpu) => f.colorA.reduce((a, v, i) => a + v + f.colorB[i], 0) / (W * H * 3 * n)
  assert.ok(Math.abs(mean(cpu) / mean(card) - 1) < 0.01, `${mean(cpu)} ${mean(card)}`)
  let far = 0
  for (let i = 0; i < W * H; i++) if (cpu.objId[i] !== card.objId[i]) far++
  assert.ok(far < W * H * 0.004, `${far} píxeles ven otro objeto`)
})
