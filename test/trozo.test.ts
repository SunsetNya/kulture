// Renderizar solo un trozo de la imagen: sale lo mismo que saldría en la imagen entera, en los dos trazadores. Y pedir muestras es recibirlas.
import { after, test } from "node:test"
import assert from "./asegura.ts"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Kulture } from "../src/engine.ts"
import { closeGpu, openGpu } from "../src/gpu/device.ts"
import { readImage } from "../src/io/image.ts"

after(() => closeGpu())

const fresh = () => new Kulture(mkdtempSync(join(tmpdir(), "kulture-")))
const run = (k: Kulture, ...ops: object[]) => { const r = k.do({ ops } as any) as any; assert.ok(r.ok, JSON.stringify(r.error)) }
function scene(camera: object = {}, { sky, ...set }: { sky?: boolean; [k: string]: unknown } = {}): Kulture {
  const k = fresh()
  // Con el sol a un lado: un cielo igual por todas partes no diría si el trozo está en su sitio
  if (sky) run(k, { op: "scene.environment", preset: "sky", sunElevation: 12, sunAzimuth: 180 })
  run(k, { op: "material.create", name: "rojo", color: "#c03020" }, { op: "material.create", name: "azul", color: "#2040c0", roughness: 0.2 },
    { op: "mesh.sphere", name: "bola", radius: 0.5, at: [0.5, 0, 0.5], material: "rojo" }, { op: "mesh.box", name: "caja", size: 0.7, at: [-0.6, 0.2, 0.35], rotate: [0, 0, 30], material: "azul" }, { op: "mesh.plane", name: "suelo", size: 12 },
    { op: "light.create", name: "l", type: "area", size: 2, at: [-2, -3, 3], lookAt: [0, 0, 0.4], power: 300 },
    { op: "camera.create", name: "c", at: [1, -4, 1.8], lookAt: [0, 0, 0.4], ...camera }, { op: "scene.set", camera: "c", exposure: 0, vignette: 0.8, ...set })
  return k
}
const pixels = (r: any) => { assert.ok(r.ok !== false && r.status === "done", JSON.stringify(r.error ?? r.status)); return readImage(r.png, "render") }
/** Cuánto se separan, de media, un trozo y su sitio en la imagen entera. */
function apart(whole: ReturnType<typeof readImage>, part: ReturnType<typeof readImage>, x0: number, y0: number): number {
  let sum = 0
  const a = whole.data.length / (whole.width * whole.height), b = part.data.length / (part.width * part.height)
  // De cuatro en cuatro píxeles, que así el ruido cuenta poco
  for (let y = 0; y + 4 <= part.height; y += 4) for (let x = 0; x + 4 <= part.width; x += 4) for (let c = 0; c < 3; c++) {
    let d = 0
    for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) d += part.data[((y + j) * part.width + x + i) * b + c] - whole.data[((y0 + y + j) * whole.width + x0 + x + i) * a + c]
    sum += Math.abs(d) / 16
  }
  return sum / (Math.floor(part.height / 4) * Math.floor(part.width / 4) * 3)
}

const crop = [0.5, 0.25, 0.9, 0.65]
for (const [what, camera, set] of [["con perspectiva", {}, {}], ["sin perspectiva", { ortho: 3.5 }, {}], ["con el cielo detrás", { at: [1, -4, 0.3] }, { background: "environment", sky: true }], ["con desenfoque", { fstop: 1.4, focus: "bola" }, {}]] as const)
  test(`un trozo sale igual que en la imagen entera, ${what}`, async () => {
    const k = scene(camera, set), gpu = !!(await openGpu())
    for (const device of gpu ? ["cpu", "gpu"] : ["cpu"]) {
      const ask = { width: 160, aspect: "4:3", samples: device === "gpu" ? 256 : 48, wait: true, device, denoise: false }
      const whole = pixels(await k.render(ask as any)), part = pixels(await k.render({ ...ask, crop } as any))
      assert.deepEqual([part.width, part.height], [64, 48])
      const d = apart(whole, part, 80, 30), wrong = apart(whole, part, 84, 30)
      assert.ok(d < 1.6, `${device}: se separan ${d.toFixed(2)} de 255`)
      assert.ok(d < wrong, `${device}: corrido cuatro píxeles no puede parecerse más (${d.toFixed(2)} y ${wrong.toFixed(2)})`)
    }
  })

test("con la exposición automática, el trozo sale con la luz de la imagen entera", async () => {
  // Una esquina a oscuras: si se midiera sola, saldría aclarada
  const k = scene({}, { exposure: "auto" }), ask = { width: 160, samples: 16, wait: true, device: "cpu", denoise: false }
  const whole = (await k.render(ask as any)) as any, part = (await k.render({ ...ask, crop: [0.42, 0.5, 0.56, 0.66] } as any)) as any
  assert.ok(Math.abs(whole.info.exposure.ev - part.info.exposure.ev) < 0.12, `${whole.info.exposure.ev} y ${part.info.exposure.ev}`)
})

test("un trozo mal pedido se explica, y no va con un vídeo ni con una comparación", async () => {
  const k = scene()
  await assert.rejects(() => k.render({ crop: [0.5, 0.5, 0.4, 0.9] } as any), (e: any) => e.details.path === "crop")
  await assert.rejects(() => k.render({ crop: [0, 0, 1, 1], video: true } as any), /crop/)
})

test("si se piden unas muestras, se hacen todas; con un tope de tiempo, lo que dé y se dice", async () => {
  const k = scene(), r = (await k.render({ width: 64, samples: 3, wait: true, device: "cpu", denoise: false } as any)) as any
  assert.deepEqual(r.info.samples, { done: 3, asked: 3 })
  const most = [await budget(k, { samples: 300 }), await budget(k, {}), await budget(k, { samples: 300, maxSeconds: 5 })].map((o) => o.maxSeconds)
  assert.deepEqual(most, [3600, 60, 5])
})

/** Con qué presupuesto se lanza un render, sin hacerlo. */
async function budget(k: Kulture, ask: object): Promise<{ maxSeconds: number }> {
  let seen: { maxSeconds: number } | undefined
  ;(k as any).renderer = { start: (_: unknown, opts: { maxSeconds: number }) => { seen = opts; throw new Error("basta") } }
  await assert.rejects(() => k.render({ width: 64, ...ask } as any), /basta/)
  return seen!
}
