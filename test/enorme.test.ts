// Imágenes enormes (src/render/mosaic.ts, huge.ts): hechas a trozos salen iguales que de una vez, y se escriben según salen.

import { after, test } from "node:test"
import assert from "./asegura.ts"
import { existsSync, readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { fresh, ok } from "./ayuda.ts"
import { closeGpu, gpuUnavailableReason, openGpu } from "../src/gpu/device.ts"
import { exrChannels, readEXR } from "../src/io/exr.ts"
import { Mosaic, type MosaicOrder } from "../src/render/mosaic.ts"
import { passChannels, readPasses, splitting } from "../src/render/passes.ts"
import { createRenderer } from "../src/render/render.ts"
import { packScene, varied } from "../src/render/scene.ts"
import type { DevelopSettings, PackedScene } from "../src/render/types.ts"

const k = fresh(), gpu = await openGpu(), r = createRenderer()
after(async () => { await r.close(); await k.close(); await closeGpu() })
const SCENE = [
  { op: "mesh.sphere", name: "bola", radius: 0.5, at: [-0.3, 0, 0.5], smooth: 180 }, { op: "material.create", name: "cromo", color: "#dddddd", metallic: 1, roughness: 0.1 }, { op: "material.assign", target: "bola", material: "cromo" }, { op: "mesh.box", name: "caja", size: 0.6, at: [0.6, -0.3, 0.3] }, { op: "material.create", name: "luz", color: "#200800", emissive: "#ff8020", emissiveStrength: 5 }, { op: "material.assign", target: "caja", material: "luz" },
  { op: "light.create", name: "foco", type: "area", size: [0.5, 0.5], at: [1.5, -2, 3], lookAt: [0, 0, 0.4], level: 2 }, { op: "camera.create", name: "cam", at: [0, -4, 1.5], lookAt: [0, 0, 0.4], lens: 45, fstop: 1.4 }, { op: "scene.set", camera: "cam", floor: "shadow" },
]
ok(k.do({ ops: SCENE }))
const W = 220, H = 150, whole = (): PackedScene => packScene(k.doc.state, { width: W, height: H }).scene
type Got = { eight: Uint8Array; sixteen: Uint16Array; light: Float32Array; names: string[]; layers: Float32Array[]; bands: number[]; m: Mosaic }
async function pieces(scene: PackedScene, develop: Partial<DevelopSettings>, more: Partial<MosaicOrder> & { finish?: MosaicOrder["opts"]["finish"]; piece?: number } = {}): Promise<Got> {
  const { finish, ...rest } = more, n = scene.width * scene.height, out = { eight: new Uint8Array(n * 4), sixteen: new Uint16Array(n * 4), light: new Float32Array(n * 4), names: [], layers: [], bands: [] } as unknown as Got
  const m = new Mosaic({
    job: "x", scene, renderer: r, piece: 9000, want: { sixteen: true, light: true }, layers: null, tell: () => {}, opts: { samples: 4, maxSeconds: 0, denoise: false, threads: 0, ...(finish ? { finish } : {}), develop: { exposure: "auto", tone: "agx", background: "#334455", floor: true, denoise: false, ...develop } },
    open: async ({ layers }) => {
      out.names = (layers ?? []).map((l) => l.name)
      out.layers = out.names.map(() => new Float32Array(n))
      return { step: 7, close: () => {}, drop: () => {}, add: (b, y) => {
        out.bands.push(b.rows)
        out.eight.set(b.eight!, y * scene.width * 4)
        out.sixteen.set(b.sixteen!, y * scene.width * 4)
        out.light.set(b.light!, y * scene.width * 4)
        b.layers?.forEach((l, i) => out.layers[i].set(Float32Array.from(l.data as Float32Array).subarray(0, b.rows * scene.width), y * scene.width))
      } }
    }, ...rest,
  })
  await m.done
  assert.equal(m.error, null)
  return Object.assign(out, { m })
}
const looks: Partial<DevelopSettings>[] = [{ bloom: 0.7, vignette: 0.6, background: { top: "#102030", bottom: "#eeddcc" } }, { background: "transparent" }, { background: "environment", bloom: 0.4, exposure: 0.5 }]

test("a trozos, los mismos puntos que de una vez: exposición, resplandor, viñeta, degradado y sombra del suelo", async () => {
  for (const look of looks) {
    const one = (await r.frame(whole(), { samples: 4, maxSeconds: 0, denoise: false, threads: 0, want: "both", develop: { exposure: "auto", tone: "agx", background: "#334455", floor: true, ...look } }))!, got = await pieces(whole(), look)
    assert.ok(got.m.of >= 6, `${got.m.of}`)
    // El desenfoque del suelo se queda corto en algún canto de un trozo, y no pasa de un escalón
    let off = 0, worst = 0
    for (let i = 0; i < W * H * 4; i++) { const d = Math.abs(one.rgba[i] - got.eight[i]); worst = Math.max(worst, d); if (d) off++ }
    assert.ok(worst <= 1 && off < W * H * 0.01, `${JSON.stringify(look)}: hasta ${worst}, ${off} distintos`)
    const { sixteen, light } = one.picture!
    let a = 0, b = 0
    for (let i = 0; i < W * H * 4; i++) (a = Math.max(a, Math.abs(sixteen![i] - got.sixteen[i]))), (b = Math.max(b, Math.abs(light![i] - got.light[i]) / Math.max(1, light![i])))
    assert.ok(a < 260 && b < 0.02, `${a} ${b}`)
    // Franjas de tantas en tantas filas como pide el archivo
    assert.ok(got.bands.slice(0, -1).every((n) => n % 7 === 0) && got.bands.reduce((s, n) => s + n) === H, `${got.bands}`)
  }
})

test("un trozo de una imagen, a trozos; y con pases, los mismos canales", async () => {
  const cut = [60, 30, 200, 130] as const, { state } = k.doc, { scene } = packScene(state, { width: W, height: H, crop: cut }), wanted = readPasses(["diffuse", "depth", "objects", "normal", "shadow"])!, split = splitting(wanted, scene, state, { width: W, height: H }, "cam", null), parted = varied(scene, { parts: split.parts })
  const channels = (p: any): ReturnType<typeof passChannels> => passChannels(p.split.film, p.split.done, "L", 2 ** p.ev, p.split.behind, p.split.shade)
  const one = (await r.frame(parted, { samples: 4, maxSeconds: 0, denoise: false, threads: 0, want: "light", finish: split.finish, develop: { exposure: 0, tone: "agx", background: "#334455", floor: true } }))!, all = new Map(channels(one.picture).channels.map((c) => [c.name, Float32Array.from({ length: 140 * 100 }, (_, i) => c.data[(c.at ?? 0) + i * (c.step ?? 1)] * (c.times ?? 1))]))
  const got = await pieces(parted, { exposure: 0 }, { finish: split.finish, layers: channels, piece: 5000 })
  assert.deepEqual(got.names, [...all.keys()])
  got.names.forEach((n, c) => {
    const a = all.get(n)!, b = got.layers[c]
    let worst = 0
    for (let i = 0; i < a.length; i++) worst = Math.max(worst, Math.abs(a[i] - b[i]) / Math.max(1, Math.abs(a[i])))
    assert.ok(worst < (/Shadow/.test(n) ? 0.05 : 2e-3), `${n}: ${worst}`)
  })
})

test("lo que no puede ser se dice, y no se recorta callando", async () => {
  await assert.rejects(k.render({ width: 70000 }), (e: any) => /65535/.test(e.message))
  await assert.rejects(k.render({ width: 40000, aspect: 0.25 }), (e: any) => /alto/.test(e.message) && e.details.example.width === 16383)
})

test("con pases y sin caber de una vez en la tarjeta: sale entera, dice por dónde va y se puede parar", { skip: gpu ? false : gpuUnavailableReason() }, async () => {
  const big = { width: 2800, aspect: "16:9", samples: 1, denoise: false, passes: ["depth"], device: "gpu" }, s = ok(await k.render({ ...big, wait: 0, file: "parada.exr" }))
  assert.equal(s.status, "running")
  const c: any = await k.render({ job: s.job, cancel: true, wait: 60 })
  assert.equal(c.status, "cancelled")
  const dir = join(k.root, "proyectos")
  assert.ok(!existsSync(dir) || !readdirSync(dir).some((f) => f.includes("parada")))
  const done = ok(await k.render({ ...big, wait: 100, file: "grande.exr" })), file = readFileSync(join(k.root, "proyectos", "grande.exr"))
  assert.equal(done.status, "done", JSON.stringify(done.info))
  assert.deepEqual([done.info.size, done.info.tiles.done === done.info.tiles.of, done.info.passes.has], [[2800, 1575], true, ["Depth"]])
  assert.deepEqual(exrChannels(new Uint8Array(file), "x").sort(), ["ViewLayer.Combined.A", "ViewLayer.Combined.B", "ViewLayer.Combined.G", "ViewLayer.Combined.R", "ViewLayer.Depth.Z"])
  const e = readEXR(new Uint8Array(file), "x", (n) => n.endsWith("Depth.Z")), z = e.channels[0].data
  assert.deepEqual([e.width, e.height], [2800, 1575])
  // La bola está a unos cuatro metros, y el suelo no se ve: lo demás, lejísimos
  assert.ok(Math.abs(z[787 * 2800 + 1200] - 3.6) < 0.6 && z[10] > 1e9, `${z[787 * 2800 + 1200]} ${z[10]}`)
})
