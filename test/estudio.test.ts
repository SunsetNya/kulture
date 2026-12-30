// Lo que se rompía al terminar una imagen en serio: el vidrio sobre transparente, los huecos sobre una sombra recogida, las capas y las luces de una sola pasada, lo
// que no cabe en memoria, el tope de tiempo, guardar otra vez y lo que se dice cuando algo no se puede.

import { after, test } from "node:test"
import assert from "./asegura.ts"
import { existsSync, mkdtempSync, readFileSync, readdirSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fresh, ok, put } from "./ayuda.ts"
import { Mural } from "../src/draw/mural.ts"
import { closeGpu, gpuUnavailableReason, openGpu } from "../src/gpu/device.ts"
import { GpuTracer } from "../src/gpu/tracer.ts"
import { readEXR, writeEXR } from "../src/io/exr.ts"
import { FORMATS, readImage } from "../src/io/image.ts"
import { PictureFile, specOf } from "../src/io/save.ts"
import { UNKNOWN, veiled } from "../src/render/clean.ts"
import { makeContext, traceTile } from "../src/render/integrator.ts"
import { Mosaic, type MosaicOrder, layout } from "../src/render/mosaic.ts"
import { createFilm } from "../src/render/post.ts"
import { createRenderer } from "../src/render/render.ts"
import { packScene } from "../src/render/scene.ts"
import { Spool } from "../src/render/spool.ts"
import type { DevelopSettings, Film, PackedScene } from "../src/render/types.ts"

const k = fresh(), gpu = await openGpu(), skip = gpu ? false : gpuUnavailableReason(), at = (f: string): string => join(k.root, "proyectos", f), picture = (f: string): ReturnType<typeof readImage> => readImage(readFileSync(at(f)))
after(async () => { await k.close(); await closeGpu() })
const start = (...ops: object[]): void => { ok(k.io({ action: "new", force: true })); ok(k.do({ ops })) }
const mat = (name: string, target: string, look: object): object[] => [{ op: "material.create", name, ...look }, { op: "material.assign", target, material: name }]
const CAM = [{ op: "camera.create", name: "cam", at: [0, -4, 1.2], lookAt: [0, 0, 0.5], lens: 45 }, { op: "scene.set", camera: "cam", exposure: 0 }], SKY = { op: "scene.environment", preset: "color", top: "#ffffff", horizon: "#ffffff", bottom: "#ffffff", strength: 0.5 }
const SHOT = { width: 120, aspect: "3:2", samples: 32, device: "cpu", denoise: false, wait: true } as const
const details = (e: any): string => `${e.message} ${e.details?.hint ?? ""}`

test("por un vidrio se ve lo de detrás de la imagen, teñido; y lo macizo que haya detrás sigue tapando", async () => {
  start({ op: "mesh.box", name: "luna", size: [1.6, 0.02, 1.2], at: [0, -1, 0.7] }, ...mat("verde", "luna", { color: "#40ff40", transmission: 1, roughness: 0 }), { op: "mesh.box", name: "caja", size: 0.5, at: [0.45, 0.5, 0.4] }, SKY, { op: "scene.set", floor: "none" }, ...CAM)
  ok(await k.render({ ...SHOT, background: "transparent", file: "luna.exr" }))
  const e = readEXR(readFileSync(at("luna.exr"))), of = (c: string): ArrayLike<number> => e.channels.find((x) => x.name === c)!.data, i = 40 * 120 + 40, j = 45 * 120 + 72
  // En el vidrio solo: deja pasar casi toda la luz verde, y nada del cielo que se vería por él; delante de la caja, opaco
  assert.ok(of("A")[i] > 0.15 && of("A")[i] < 0.6 && of("G")[i] < 0.1, `${of("A")[i]} ${of("G")[i]}`)
  assert.ok(of("A")[j] > 0.99, `${of("A")[j]}`)
  put(k, "blanca.png", readFileSync((await k.render({ ...SHOT, samples: 1, background: "#ffffff", file: "b.png" })).file!))
  const white = new Uint8Array(32 * 32 * 3).fill(255), { encodePNG } = await import("../src/look/png.ts")
  put(k, "blanca.png", encodePNG(32, 32, white, 3))
  ok(await k.render({ ...SHOT, background: { image: "blanca.png" }, file: "sobre.png" }))
  const p = picture("sobre.png"), o = i * p.channels
  // Una foto blanca vista por un vidrio verde es verde
  assert.ok(p.data[o + 1] > 200 && p.data[o] < p.data[o + 1] - 40 && p.data[o + 2] < p.data[o + 1] - 40, `${[...p.data.slice(o, o + 3)]}`)
  assert.ok([0, 1, 2].every((c) => p.data[c] >= 254))
})

test("con fondo de un color, el vidrio sale como siempre: lleno de lo que refleja y deja ver de la escena", async () => {
  start({ op: "mesh.sphere", name: "bola", radius: 0.5, at: [0, 0, 0.5], smooth: 180 }, ...mat("vidrio", "bola", { transmission: 1, roughness: 0 }), SKY, { op: "scene.set", floor: "none", background: "#203040" }, ...CAM)
  const s = packScene(k.doc.state, { width: 60, height: 40 }).scene
  assert.ok(!s.sheer && !s.picky)
  assert.ok(packScene(k.doc.state, { width: 60, height: 40, sheer: true }).scene.sheer)
})

test("un hueco sobre algo que recoge sombras acaba en un canto suave, y no a escalones", async () => {
  // Una mesa a oscuras del todo, bajo un techo que no se ve, y una columna de la foto delante
  start({ op: "mesh.plane", name: "mesa", size: 8 }, { op: "mesh.box", name: "techo", size: [8, 8, 0.1], at: [0, 0, 3] }, { op: "mesh.sphere", name: "columna", radius: 0.35, at: [0, -0.4, 0.35], smooth: 180 }, { op: "light.create", name: "sol", type: "sun", at: [0, 0, 6], lookAt: [0, 0, 0], angle: 0 }, { op: "scene.environment", strength: 0 }, ...CAM)
  ok(k.do({ ops: [{ op: "object.set", target: "mesa", catcher: true }, { op: "object.set", target: "techo", visibleTo: { camera: false } }, { op: "object.set", target: "columna", holdout: true }] }))
  ok(await k.render({ ...SHOT, background: "transparent", file: "hueco.exr" }))
  const A = readEXR(readFileSync(at("hueco.exr"))).channels.find((x) => x.name === "A")!.data
  let edge = 0, soft = 0
  for (let y = 40; y < 78; y++) for (let x = 2; x < 118; x++) {
    const i = y * 120 + x, near = [-2, -1, 0, 1, 2].map((d) => A[i + d])
    if (Math.max(...near) < 0.98 || Math.min(...near) > 0.02) continue
    edge++
    if (near.some((a) => a > 0.05 && a < 0.95)) soft++
  }
  assert.ok(edge > 30 && soft > edge * 0.8, `${soft} de ${edge}`)
})

test("los tres trazadores ven igual el fondo por un vidrio, un hueco y lo que recoge sombras", { skip }, async () => {
  start({ op: "mesh.sphere", name: "copa", radius: 0.4, at: [-0.5, -0.4, 0.4], smooth: 180 }, ...mat("vidrio", "copa", { color: "#a0ffc0", transmission: 1, roughness: 0 }), { op: "mesh.box", name: "caja", size: 0.4, at: [0.4, 0.2, 0.2] }, { op: "mesh.sphere", name: "poste", radius: 0.3, at: [0.6, -0.6, 0.3] }, { op: "mesh.plane", name: "mesa", size: 3 }, { op: "light.create", name: "foco", type: "area", size: [0.6, 0.6], at: [1.8, -2, 2.6], lookAt: [0, 0, 0.3], level: 2 }, ...CAM)
  ok(k.do({ ops: [{ op: "object.set", target: "mesa", catcher: true }, { op: "object.set", target: "poste", holdout: true }] }))
  const W = 120, H = 80, S = 64, whole = packScene(k.doc.state, { width: W, height: H, sheer: true }).scene, film = (): Film => createFilm(W, H, false, false, false, false, true), cpu = film()
  traceTile(makeContext(whole), cpu, 0, 0, W, H, 0, S)
  const sum = (a: ArrayLike<number>, from = 0, step = 1): number => { let s = 0; for (let i = from; i < a.length; i += step) s += a[i]; return s }
  assert.ok(sum(cpu.seen!, 0, 4) > 1000 && sum(cpu.seen!, 2, 4) > sum(cpu.seen!, 1, 4))
  for (const g of [{ ...gpu!, rays: null }, ...(gpu!.rays ? [gpu!] : [])]) {
    const t = await GpuTracer.create(g as any, whole), f = film()
    assert.ok(await t.trace(0, S))
    await t.read(f)
    t.dispose()
    for (let c = 0; c < 4; c++) assert.ok(Math.abs(sum(f.seen!, c, 4) / sum(cpu.seen!, c, 4) - 1) < 0.01, `${c}: ${sum(f.seen!, c, 4)} ${sum(cpu.seen!, c, 4)}`)
    assert.ok(Math.abs(sum(f.alpha) / sum(cpu.alpha) - 1) < 0.01)
  }
})

test("las capas dan la imagen también con el suelo invisible, que las de delante ven en su reflejo y por su vidrio", async () => {
  start({ op: "mesh.sphere", name: "cromo", radius: 0.5, at: [-0.55, 0, 0.5], smooth: 180 }, ...mat("cromo", "cromo", { color: "#ffffff", metallic: 1, roughness: 0.02 }), { op: "mesh.sphere", name: "vidrio", radius: 0.4, at: [0.5, -0.2, 0.4], smooth: 180 }, ...mat("vidrio", "vidrio", { transmission: 1, roughness: 0 }), { op: "light.create", name: "sol", type: "sun", at: [2, -2, 4], lookAt: [0, 0, 0], angle: 2 }, SKY, ...CAM, { op: "scene.set", floor: "shadow", background: "#a03020" })
  const layers = [{ name: "fondo", show: "rest" }, { name: "cromo", show: "cromo" }, { name: "vidrio", show: "vidrio" }]
  ok(await k.render({ ...SHOT, samples: 64, file: "entera.png" }))
  ok(await k.render({ ...SHOT, samples: 64, layers, file: "junta.png" }))
  const a = picture("entera.png"), b = picture("junta.png"), n = a.width * a.height
  let off = 0
  for (let i = 0; i < n; i++) { let w = 0; for (let c = 0; c < 3; c++) w = Math.max(w, Math.abs(a.data[i * a.channels + c] - b.data[i * b.channels + c])); if (w > 24) off++ }
  // Los cantos, y nada más: sin el suelo, media esfera saldría de otro color
  assert.ok(off < n * 0.012, `${off} de ${n}`)
})

test("todas las luces en una pasada: lo mismo que de una en una, y juntas dan la imagen justa", { skip }, async () => {
  start({ op: "mesh.plane", name: "suelo", size: 6 }, ...mat("claro", "suelo", { color: "#aaaaaa" }), { op: "mesh.sphere", name: "bola", radius: 0.4, at: [0, 0, 0.4], smooth: 180 }, ...mat("rojo", "bola", { color: "#cc4422", roughness: 0.3 }), { op: "mesh.box", name: "neon", size: [0.3, 0.3, 0.6], at: [0.9, 0.2, 0.3] }, ...mat("luz", "neon", { color: "#000000", emissive: "#40ff80", emissiveStrength: 3 }),
    { op: "light.create", name: "clave", type: "sun", at: [2, -2, 4], lookAt: [0, 0, 0], color: "#ffddbb", level: 0.6 }, { op: "light.create", name: "foco", type: "area", size: [0.5, 0.5], at: [-2, -1, 2], lookAt: [0, 0, 0.3], level: 0.8 }, { ...SKY, strength: 0.3 }, ...CAM)
  const all = { ...SHOT, width: 160, samples: 128, layers: "lights", background: "transparent" }, get = (f: string): { sum: Record<string, number>; off: number } => {
    const e = readEXR(readFileSync(at(f))), of = (n: string): ArrayLike<number> => e.channels.find((c) => c.name === `${n}.Combined.G`)!.data, names = ["clave", "foco", "neon", "entorno"], total = (a: ArrayLike<number>): number => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i]; return s }, w = of("entera")
    let off = 0
    for (let i = 0; i < w.length; i++) off += Math.abs(names.reduce((s, n) => s + of(n)[i], 0) - w[i])
    return { sum: Object.fromEntries(["entera", ...names].map((n) => [n, total(of(n))])), off: off / total(w) }
  }
  ok(await k.render({ ...all, file: "una-a-una.exr" }))
  const r = ok(await k.render({ ...all, device: "gpu", file: "a-la-vez.exr" })), one = get("una-a-una.exr"), once = get("a-la-vez.exr")
  assert.deepEqual(r.info.layers.map((l: any) => l.name), ["entera", "clave", "foco", "neon", "entorno"])
  assert.ok(once.off < 2e-3 && one.off > 10 * once.off, `${once.off} ${one.off}`)
  for (const [n, v] of Object.entries(one.sum)) assert.ok(Math.abs(once.sum[n] / v - 1) < 0.03, `${n}: ${once.sum[n]} ${v}`)
  // Y sin ruido también suman; en .png, una de cada
  ok(await k.render({ ...all, device: "gpu", denoise: true, samples: 32, file: "limpias.exr" }))
  assert.ok(get("limpias.exr").off < 2e-3)
  ok(await k.render({ ...all, device: "gpu", samples: 8, file: "luces/*.png" }))
  assert.deepEqual(readdirSync(at("luces")).sort(), ["clave.png", "entera.png", "entorno.png", "foco.png", "junta.png", "neon.png"])
})

test("una capa que no cabe en memoria espera en el disco: lo que se escribe se lee igual, y el archivo se va solo", () => {
  const file = join(mkdtempSync(join(tmpdir(), "kulture-capa-")), "a.tmp"), s = new Spool(file, 5, 6, { sixteen: true, light: true, more: [{ name: "z", as: "float" }, { name: "c" }] }), row = (y: number, k: number): number[] => Array.from({ length: 5 * k }, (_, i) => (y * 7 + i) % 100)
  for (const [y, rows] of [[0, 4], [4, 2]]) {
    const all = (k: number): number[] => Array.from({ length: rows }, (_, j) => row(y + j, k)).flat()
    s.add({ rows, eight: Uint8Array.from(all(4)), sixteen: Uint16Array.from(all(4)), light: Float32Array.from(all(4)), layers: [{ name: "z", as: "float", data: Float32Array.from(all(1)) }, { name: "c", data: Float32Array.from(all(1)) }] }, y)
  }
  const b = s.read(3, 2)
  for (const a of [b.eight!, b.sixteen!, b.light!]) assert.deepEqual([...a], [...row(3, 4), ...row(4, 4)])
  assert.deepEqual(b.layers!.map((l) => [l.name, [...l.data]]), [["z", [...row(3, 1), ...row(4, 1)]], ["c", [...row(3, 1), ...row(4, 1)]]])
  assert.deepEqual(Object.keys(s.read(0, 1, ["eight", "sixteen", "more"])), ["rows", "light"])
  s.close()
  assert.ok(!existsSync(file))
})

test("por capas y sin caber de una vez: salen todas, con sus pases, y juntas dan lo que suman", { skip }, async () => {
  start({ op: "mesh.sphere", name: "bola", radius: 0.5, at: [0, 0, 0.5], smooth: 180 }, ...mat("rojo", "bola", { color: "#000000", specular: 0, emissive: "#ff2010", emissiveStrength: 0.5 }), { op: "mesh.plane", name: "pared", size: [6, 4], at: [0, 1, 1], rotate: [90, 0, 0] }, ...mat("gris", "pared", { color: "#000000", specular: 0, emissive: "#808080", emissiveStrength: 0.5 }), { op: "scene.environment", strength: 0 }, ...CAM, { op: "scene.set", floor: "none" })
  const r = ok(await k.render({ width: 2800, aspect: "16:9", samples: 1, denoise: false, device: "gpu", wait: 200, passes: ["depth"], layers: [{ name: "fondo", show: "rest" }, { name: "bola", show: "bola" }], file: "gorda.exr" }))
  assert.equal(r.status, "done", JSON.stringify(r.info))
  const e = readEXR(readFileSync(at("gorda.exr"))), of = (n: string): ArrayLike<number> => e.channels.find((c) => c.name === n)!.data
  assert.deepEqual([e.width, e.height], [2800, 1575])
  for (const n of ["Composite.Combined.R", "fondo.Combined.R", "bola.Combined.A", "fondo.Depth.Z", "bola.Depth.Z"]) assert.ok(of(n), n)
  for (let i = 1000; i < 2800 * 1575; i += 9973) assert.ok(Math.abs(of("bola.Combined.R")[i] + of("fondo.Combined.R")[i] * (1 - of("bola.Combined.A")[i]) - of("Composite.Combined.R")[i]) < 2e-3, `${i}`)
  const mid = 787 * 2800 + 1400
  assert.ok(of("bola.Combined.A")[mid] === 1 && of("bola.Depth.Z")[mid] < of("fondo.Depth.Z")[100 * 2800 + 1400], `${of("bola.Depth.Z")[mid]}`)
  const spool = join(k.root, ".kulture", "capas")
  assert.ok(!existsSync(spool) || !readdirSync(spool).length)
  // Volver a revelar lo que no se quedó en memoria: se dice, y no se da otra imagen
  await assert.rejects(k.render({ reuse: true, file: "otra.png" }), (e: any) => /por capas/.test(e.message) && /exposure/.test(e.details.hint))
  ok(await k.render({ width: 2800, aspect: "16:9", samples: 1, denoise: false, device: "gpu", wait: 200, passes: ["depth"], file: "sola.exr" }))
  await assert.rejects(k.render({ reuse: true, file: "otra.png" }), /enorme/)
  assert.ok(!existsSync(at("otra.png")))
})

test("volver a guardar tras unas capas no da la última de ellas ni la foto de antes; tras otra foto, sí", async () => {
  start({ op: "mesh.box", name: "caja", size: 1, at: [0, 0, 0.5] }, ...CAM)
  const small = { ...SHOT, width: 64, samples: 2 }
  ok(await k.render({ ...small, file: "f.png" }))
  ok(await k.render({ ...small, layers: [{ name: "a", show: "caja" }], file: "c.exr" }))
  await assert.rejects(k.render({ reuse: true, file: "r.png" }), (e: any) => /por capas/.test(e.message))
  assert.ok(!existsSync(at("r.png")))
  ok(await k.render({ ...small, width: 72, file: "f2.png" }))
  assert.equal(ok(await k.render({ reuse: true, exposure: 1, file: "r.png" })).info.size[0], 72)
})

test("los nombres de las capas no chocan con los de juntas, y ask scene cuenta el reparto", async () => {
  start({ op: "mesh.box", name: "caja", size: 1, at: [0, 0, 0.5] }, { op: "mesh.sphere", name: "bola", radius: 0.3, at: [1, 0, 0.3] }, ...CAM)
  const small = { ...SHOT, width: 48, samples: 1 }, layers = [{ name: "Composite", show: "rest" }, { name: "junta", show: "bola" }]
  ok(await k.render({ ...small, layers, file: "n.exr" }))
  const names = readEXR(readFileSync(at("n.exr"))).channels.map((c) => c.name)
  assert.ok(names.includes("Composite.Combined.R") && names.includes("Composite 2.Combined.R") && new Set(names).size === names.length, `${names}`)
  assert.equal(ok(await k.render({ ...small, layers, file: "n/*.png" })).file, at("n/junta 2.png"))
  assert.deepEqual(readdirSync(at("n")).sort(), ["Composite.png", "junta 2.png", "junta.png"])
  ok(k.do({ ops: [{ op: "scene.layers", layers }, { op: "object.set", target: "bola", visibleTo: { camera: false } }, { op: "object.set", target: "caja", catcher: true }] }))
  const s: any = k.ask({ what: "scene" })
  assert.deepEqual(s.layers.map((l: any) => l.name), ["Composite", "junta"])
  assert.deepEqual(s.seenBy, [{ id: "caja", role: "catcher" }, { id: "bola", hiddenFrom: ["camera"] }])
})

test("dos imágenes al mismo archivo no se pisan mientras se escriben", async () => {
  const file = join(mkdtempSync(join(tmpdir(), "kulture-dos-")), "a.png"), open = () => PictureFile.open(file, specOf(file, undefined, undefined), { width: 4, height: 2, alpha: false }), a = await open(), b = await open(), px = (v: number): Uint8Array => new Uint8Array(4 * 2 * 4).fill(v)
  a.add({ rows: 2, eight: px(10) })
  a.close()
  b.add({ rows: 2, eight: px(200) })
  b.close()
  assert.equal(readImage(readFileSync(file)).data[0], 200)
  assert.deepEqual(readdirSync(join(file, "..")), ["a.png"])
})

test("los trozos de una enorme: pocos, que cubran todo, sin pasarse de grandes ni calcular casi el doble", () => {
  for (const [W, H] of [[7680, 4320], [8000, 5333], [6000, 4000], [16384, 9216], [65535, 65535], [5000, 5000], [4000, 65000]]) {
    const l = layout(W, H, 14e6, 96, 15000, 32)
    assert.ok(l.tw * l.th <= 14e6 && l.core * l.rows >= H && l.core % 32 === 0 || l.rows === 1, `${W} × ${H}: ${JSON.stringify(l)}`)
    assert.ok((l.cols * l.rows * l.tw * l.th) / (W * H) < 1.17, `${W} × ${H}: ${(l.cols * l.rows * l.tw * l.th) / (W * H)}`)
  }
})

test("sin ruido, los trozos se pisan lo que hace falta: la junta no se ve", async () => {
  start({ op: "mesh.plane", name: "suelo", size: 6 }, { op: "mesh.sphere", name: "bola", radius: 0.5, at: [0, 0, 0.5], smooth: 180 }, ...mat("rojo", "bola", { color: "#c04030", roughness: 0.4 }), { op: "light.create", name: "foco", type: "area", size: [1.5, 1.5], at: [1.5, -2, 3], lookAt: [0, 0, 0.4], level: 1 }, SKY, ...CAM)
  const r = createRenderer(), develop: DevelopSettings = { exposure: 0, tone: "agx", background: "#334455", floor: false, denoise: true }
  try {
    // El filtro del procesador y la red de la tarjeta: cada uno mira hasta donde mira
    for (const [W, H, how, most] of [[480, 120, { samples: 1, threads: 0 }, 0.01], ...(gpu ? [[960, 240, { samples: 2, device: "gpu" }, 0.17]] : [])] as [number, number, object, number][]) {
      const scene = packScene(k.doc.state, { width: W, height: H }).scene, opts = { maxSeconds: 0, denoise: true, develop, samples: 1, ...how }, one = (await r.frame(scene, opts))!, got = new Uint8Array(W * H * 4)
      const m = new Mosaic({ job: "x", scene, renderer: r, piece: (W / 2 + 208) * H, want: { sixteen: false, light: false }, layers: null, tell: () => {}, opts, open: async () => ({ step: 1, close: () => {}, drop: () => {}, add: (b, y) => void got.set(b.eight!, y * W * 4) }) } as MosaicOrder)
      await m.done
      assert.deepEqual([m.error, m.of], [null, 2])
      let sum = 0
      for (let y = 0; y < H; y++) for (let x = W / 2 - 24; x < W / 2 + 24; x++) for (let c = 0; c < 3; c++) sum += Math.abs(got[(y * W + x) * 4 + c] - one.rgba[(y * W + x) * 4 + c])
      assert.ok(sum / (H * 48 * 3) < most, `${W}: ${sum / (H * 48 * 3)}`)
    }
  } finally {
    await r.close()
  }
})

test("con un tiempo tope, a trozos: las muestras que caben, y si no caben ni las justas, se dice lo que tarda", async () => {
  // Un trazador de mentira que tarda lo que se le diga: un microsegundo por muestra, y otro tanto por punto en limpiar
  const calls: { n: number; samples: number }[] = [], scene = packScene(k.doc.state, { width: 6000, height: 4000 }).scene
  const renderer: any = { halt: () => {}, frame: async (s: PackedScene, o: any) => {
    const n = s.width * s.height, samples = o.gpuSamples ?? o.samples
    o.launched?.()
    calls.push({ n, samples })
    return { width: s.width, height: s.height, samples, rgba: new Uint8Array(n * 4), objects: [], warnings: [], device: { kind: "gpu", name: "x" }, raysPerSecond: 1e6, seconds: { total: 0, prepare: 0, trace: (n * samples) / 1e8, denoise: n / 5e6, encode: 0 }, stats: { exposure: { ev: 0, auto: false }, subjectBox: null } }
  } }
  const make = async (maxSeconds: number): Promise<Mosaic> => { calls.length = 0; const m = new Mosaic({ job: "x", scene, renderer, want: { sixteen: false, light: false }, layers: null, tell: () => {}, opts: { samples: 256, maxSeconds, denoise: true, develop: { exposure: 0, tone: "agx", background: "#000000", floor: false, denoise: true } }, open: async () => ({ step: 1, close: () => {}, drop: () => {}, add: () => {} }) } as MosaicOrder); await m.done; assert.equal(m.error, null); return m }
  await make(0)
  // Para medir bastan 64
  assert.ok(calls[0].samples === 64 && calls.slice(1).every((c) => c.samples === 256), JSON.stringify(calls))
  const m = await make(30), used = calls.at(-1)!.samples, cost = calls.slice(-m.of).reduce((s, c) => s + (c.n * c.samples) / 1e8 + c.n / 1e7, 0)
  assert.ok(used < 256 && used > 40 && cost < 30 && cost > 15 && m.least === null, `${used} muestras, ${cost} s`)
  const tight = await make(1)
  assert.ok(calls.at(-1)!.samples === 4 && tight.least! > 2, `${calls.at(-1)!.samples} ${tight.least}`)
})

test("«limpio» sigue donde el fondo se ve a medias: más en un borde borroso que en uno vivo, y según lo que haya detrás", () => {
  const b = { back: 0.8, veil: 1, edge: 1 }
  assert.equal(veiled(0, true, 0.5, 16, b), 0)
  assert.ok(veiled(0.25, true, 0.5, 16, b) > veiled(0.25, false, 0.5, 16, b) && veiled(0.25, true, 0.5, 64, b) < 0.5 * veiled(0.25, true, 0.5, 16, b))
  // Delante de algo de su mismo tono, no se nota
  assert.ok(veiled(0.25, true, 0.8, 16, { ...b, back: 0.4 }) < 1e-9 && veiled(0.25, true, 0.8, 16, UNKNOWN) > 0.02)
})

test("`noise`: en un desenfoque contra el fondo, las muestras van al borde, y queda mejor que con el mismo número para todos", { skip }, async () => {
  start({ op: "mesh.sphere", name: "bola", radius: 0.5, at: [-0.4, 0.6, 0.7], smooth: 180 }, ...mat("negra", "bola", { color: "#000000", specular: 0 }), { op: "mesh.box", name: "caja", size: 0.2, at: [0.6, -1.6, 0.4] }, { op: "camera.create", name: "cam", at: [0, -4, 0.8], lookAt: [0, 0, 0.6], lens: 50, fstop: 0.7, focus: [0.6, -1.6, 0.4] }, SKY, { op: "scene.set", camera: "cam", exposure: 0, floor: "none", background: "#ffffff" })
  const base = { width: 300, aspect: "3:2", device: "gpu", wait: true, denoise: true }, go = async (more: object): Promise<{ px: ReturnType<typeof readImage>; info: any }> => { const r = ok(await k.render({ ...base, ...more, file: "z.png" })); return { px: picture("z.png"), info: r.info } }
  const good = (await go({ samples: 2048 })).px, clean = await go({ noise: "clean" }), mean = Math.round(clean.info.samples.mean), flat = await go({ samples: mean })
  const err = (p: ReturnType<typeof readImage>): number => { let s = 0, n = 0; for (let i = 0; i < p.width * p.height; i++) { const v = good.data[i * good.channels]; if (v > 20 && v < 235) { s += (p.data[i * p.channels] - v) ** 2; n++ } } return Math.sqrt(s / n) }
  assert.ok(mean > 33 && mean < 160, `${mean}`)
  assert.ok(err(clean.px) < 0.75 * err(flat.px), `${err(clean.px)} ${err(flat.px)} con ${mean}`)
})

test("un dibujo que no cabe de una vez se hace a trozos, que no se notan, y se escribe entero", async () => {
  const W = 230, H = 170, pixel = (x: number, y: number): number[] => [(x * 7 + y) & 255, (y * 5) & 255, (x ^ y) & 255, 255], cut = [20, 10, 220, 160] as const, seen: number[] = []
  const file = join(mkdtempSync(join(tmpdir(), "kulture-mural-")), "m.png"), m = new Mural({
    job: "d1", cut, whole: [W, H], margin: 6, alpha: false, file, spec: specOf(file, undefined, undefined), piece: 7000, info: () => ({}), tell: () => {},
    draw: async ([x0, y0, x1, y1], wide) => {
      assert.ok(wide[0] === Math.max(0, x0 - 6) && wide[3] === Math.min(H, y1 + 6))
      seen.push((x1 - x0) * (y1 - y0))
      const rgba = new Uint8Array((x1 - x0) * (y1 - y0) * 4)
      for (let y = y0, o = 0; y < y1; y++) for (let x = x0; x < x1; x++, o += 4) rgba.set(pixel(x, y), o)
      return { rgba, covered: 0.5 }
    },
  })
  await m.done
  const p = readImage(readFileSync(file)), a = m.answer()
  assert.ok(seen.length >= 6 && seen.reduce((s, v) => s + v, 0) === 200 * 150, `${seen}`)
  assert.deepEqual([p.width, p.height, a.status, a.info.covered], [200, 150, "done", "50 %"])
  for (let y = 0; y < 150; y += 7) for (let x = 0; x < 200; x += 3) assert.deepEqual([...p.data.slice((y * 200 + x) * 3, (y * 200 + x) * 3 + 3)], pixel(x + 20, y + 10).slice(0, 3))
})

test("un dibujo enorme sale a su tamaño, igual que por trozos con `crop`; y en .jpg también", { skip }, async () => {
  start({ op: "mesh.sphere", name: "bola", radius: 0.5, at: [0, 0, 0.5], smooth: 180 }, ...mat("azul", "bola", { color: "#3060c0" }), { op: "mesh.box", name: "caja", size: 0.4, at: [0.7, -0.3, 0.2] }, ...CAM, { op: "scene.set", background: { top: "#103060", bottom: "#e0d0c0" } })
  const r = ok(await k.render({ drawn: true, width: 4800, aspect: "3:2", wait: 200, file: "mural.png" })), whole = picture("mural.png")
  assert.deepEqual([r.info.size, whole.width, r.info.tiles.done === r.info.tiles.of && r.info.tiles.of > 1], [[4800, 3200], 4800, true])
  ok(await k.render({ drawn: true, width: 4800, aspect: "3:2", crop: [0.4, 0.4, 0.7, 0.8], file: "trozo.png" }))
  const part = picture("trozo.png"), X = Math.floor(0.4 * 4800), Y = Math.floor(0.4 * 3200)
  let off = 0, n = 0
  for (let y = 200; y < part.height - 200; y += 5) for (let x = 200; x < part.width - 200; x += 5, n++) for (let c = 0; c < 3; c++) if (Math.abs(part.data[(y * part.width + x) * part.channels + c] - whole.data[((y + Y) * 4800 + x + X) * whole.channels + c]) > 12) { off++; break }
  assert.ok(off < n * 0.002, `${off} de ${n}`)
  const j = ok(await k.render({ drawn: true, width: 200, file: "d.jpg" }))
  assert.ok(j.file!.endsWith("d.jpg") && readFileSync(j.file!)[0] === 0xff)
  await assert.rejects(k.render({ drawn: true, width: 200, file: "d.exr" }), /no lleva luz/)
})

test("lo que no se puede guardar o no llega a ese tamaño se dice, con lo que sí", async () => {
  start({ op: "mesh.box", name: "caja", size: 1 }, ...CAM)
  const bad = (req: object, what: RegExp): Promise<void> => assert.rejects(async () => k.render({ width: 32, samples: 1, device: "cpu", wait: true, ...req } as any), (e: any) => what.test(details(e)))
  for (const f of ["a.avif", "a.jp2", "a.heic", "a.psd"]) await bad({ file: f }, /\.png, \.jpg, \.webp, \.tif, \.exr/)
  await bad({ file: "a.mp4" }, /video: true/)
  await bad({ video: true, width: 6000 }, /3840.*\.mov/)
  await bad({ video: true, width: 9000, file: "f/" }, /megapíxeles/)
  if (gpu) await assert.rejects(k.render({ drawn: true, width: 70000 }), /65535/)
  // Lo que no es una terminación conocida es parte del nombre
  assert.equal(ok(await k.render({ width: 32, samples: 1, device: "cpu", wait: true, file: "foto.v2" })).file, at("foto.v2.png"))
  const r = ok(await k.render({ width: 32, noise: 0.5, samples: 9999, device: "cpu", denoise: false, wait: true }))
  assert.match(JSON.stringify(r.info.warnings), /4096/)
  // Y la ayuda cuenta todo lo que se sabe leer
  for (const topic of ["photos", "reference"]) assert.ok(JSON.stringify(k.help({ topic })).includes(FORMATS), topic)
  assert.ok(JSON.stringify(k.help({ topic: "material.decal" })).includes(FORMATS))
})

test("una foto de entorno se mira al ponerla: la que no vale no deja la escena sin poder hacerse", () => {
  start({ op: "mesh.box", name: "caja", size: 1 })
  const rgb = new Float32Array(32 * 16 * 3).fill(0.3), whole = writeEXR({ width: 32, height: 16, channels: ["R", "G", "B"].map((name, c) => ({ name, data: rgb, at: c, step: 3 })) })
  put(k, "cielo.exr", whole)
  put(k, "cortado.exr", whole.subarray(0, whole.length - 60))
  const env = (image: string): any => k.do({ ops: [{ op: "scene.environment", image }] })
  assert.equal(env("cielo.exr").ok, true)
  const r = env("cortado.exr")
  assert.ok(!r.ok && /cortado|dañado/.test(r.error.message) && r.error.path === "image", JSON.stringify(r.error))
  assert.equal(k.doc.state.scene.environment.image, "cielo.exr")
  // La que aún no está se puede apuntar, y se avisa
  assert.match(JSON.stringify(env("luego.hdr").warnings), /luego\.hdr/)
})

test("los pases que no son luz no la reparten, `moving` da movimiento y en una escena vacía nadie pone nada", async () => {
  start({ op: "mesh.box", name: "caja", size: 1, at: [0, 0, 0.5] }, { op: "light.create", name: "sol", type: "sun", at: [2, -2, 4], lookAt: [0, 0, 0] }, ...CAM)
  const small = { ...SHOT, width: 60, samples: 4 }, only = ok(await k.render({ ...small, passes: ["depth", "objects"], file: "p.exr" }))
  assert.deepEqual(only.info.passes.light, {})
  ok(await k.render({ ...small, passes: ["vector"], moving: [{ target: "caja", move: [0.4, 0, 0] }], file: "v.exr" }))
  const x = readEXR(readFileSync(at("v.exr"))).channels.find((c) => c.name === "ViewLayer.Vector.X")!.data
  assert.ok(Math.max(...Array.from(x, Math.abs)) > 1, `${Math.max(...Array.from(x, Math.abs))}`)
  start(...CAM)
  const none = ok(await k.render({ ...small, passes: "all", file: "vacia.exr" }))
  assert.ok(Object.values(none.info.passes.light).every((v) => v === "0 %"), JSON.stringify(none.info.passes.light))
})

test("la niebla va de 0 a 1 con los cantos suaves, y las guías son lo que mira el filtro de ruido", async () => {
  start({ op: "mesh.plane", name: "pared", size: [8, 8], at: [0, 4, 1], rotate: [90, 0, 0] }, ...mat("azul", "pared", { color: "#2040c0", specular: 0 }), { op: "mesh.box", name: "caja", size: 0.8, at: [0, 0, 0.6] }, ...mat("rojo", "caja", { color: "#c04020", specular: 0 }), SKY, ...CAM, { op: "scene.set", floor: "none" })
  ok(await k.render({ ...SHOT, passes: { list: ["mist", "guides"], mist: [3, 9] }, file: "niebla.exr" }))
  const e = readEXR(readFileSync(at("niebla.exr"))), of = (n: string): ArrayLike<number> => e.channels.find((c) => c.name === `ViewLayer.${n}`)!.data, box = 38 * 120 + 60, wall = 6 * 120 + 10, m = of("Mist.Z")
  // La caja, a unos 3,6 metros; la pared, a unos 8,5
  assert.ok(m[box] > 0.05 && m[box] < 0.2 && m[wall] > 0.8 && m[wall] <= 1, `${m[box]} ${m[wall]}`)
  let mid = 0
  for (let x = 20; x < 60; x++) if (m[38 * 120 + x] > m[box] + 0.05 && m[38 * 120 + x] < m[wall] - 0.1) mid++
  assert.ok(mid >= 1 && mid <= 3, `${mid}`)
  assert.ok(of("Denoising Albedo.R")[box] > 0.4 && of("Denoising Albedo.B")[box] < 0.1 && of("Denoising Albedo.B")[wall] > 0.4)
  assert.ok(of("Denoising Normal.Y")[box] < -0.95 && Math.abs(of("Denoising Depth.Z")[box] - 3.6) < 0.3)
  // Sin decir entre qué distancias, un trozo lleva la misma que la imagen entera
  ok(await k.render({ ...SHOT, samples: 4, passes: ["mist"], file: "n1.exr" }))
  ok(await k.render({ ...SHOT, samples: 4, passes: ["mist"], crop: [0.25, 0.25, 0.75, 0.75], file: "n2.exr" }))
  const a = readEXR(readFileSync(at("n1.exr"))), b = readEXR(readFileSync(at("n2.exr"))), z = (x: typeof a): ArrayLike<number> => x.channels.find((c) => c.name === "ViewLayer.Mist.Z")!.data
  assert.ok(Math.abs(z(a)[40 * 120 + 60] - z(b)[(40 - 20) * 60 + 30]) < 0.02)
  await assert.rejects(k.render({ passes: { list: ["mist"], mist: [5, 2] } }), /mist/)
})

test("DPX, Cineon y SGI: vuelven con lo que caben sus bits, también si las filas no se cierran", async () => {
  const W = 7, H = 5, dir = mkdtempSync(join(tmpdir(), "kulture-cine-")), eight = new Uint8Array(W * H * 4), sixteen = new Uint16Array(W * H * 4), light = new Float32Array(W * H * 4)
  for (let i = 0; i < W * H * 4; i++) { const v = (i * 7919) % 65536; (sixteen[i] = v), (eight[i] = v >> 8), (light[i] = (i & 3) === 3 ? 1 : ((i * 37) % 100) / 12) }
  const save = async (name: string, bits?: number, alpha = false): Promise<Uint8Array> => { const f = join(dir, name), p = await PictureFile.open(f, specOf(f, bits, undefined), { width: W, height: H, alpha }); p.add({ rows: 2, eight, sixteen, light }); p.add({ rows: 3, eight: eight.subarray(W * 8), sixteen: sixteen.subarray(W * 8), light: light.subarray(W * 8) }); p.close(); return readFileSync(f) }
  for (const [name, bits, alpha] of [["a.dpx", 8, false], ["b.dpx", undefined, false], ["c.dpx", 12, true], ["d.dpx", 16, true], ["e.sgi", 8, true], ["f.rgb", 16, false]] as const) {
    const g = readImage(await save(name, bits, alpha), name), k = alpha ? 4 : 3, top = g.bits === 8 ? 255 : 65535, step = 1 / (2 ** (bits ?? 10) - 1)
    assert.deepEqual([g.width, g.height, g.channels], [W, H, k], name)
    for (let i = 0; i < W * H; i++) for (let c = 0; c < k; c++) assert.ok(Math.abs(g.data[i * k + c] / top - (bits === 8 ? eight[i * 4 + c] / 255 : sixteen[i * 4 + c] / 65535)) <= step * 0.51 + 1e-5, `${name} ${i} ${c}`)
  }
  // Un DPX con las filas cerradas en palabras de 32 bits, como manda la norma
  const tight = await save("g.dpx", 8), row = W * 3, padded = Buffer.concat([tight.subarray(0, 2048), ...Array.from({ length: H }, (_, y) => Buffer.concat([tight.subarray(2048 + y * row, 2048 + (y + 1) * row), Buffer.alloc(3)]))])
  assert.deepEqual([...readImage(padded, "g.dpx").data], [...readImage(tight, "g.dpx").data])
  // El Cineon guarda la luz, también lo que pasa del blanco; como foto, se ve hasta el blanco
  const cin = await save("h.cin"), g = readImage(cin, "h.cin"), enc = (v: number): number => (v >= 1 ? 1 : v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055)
  for (let i = 0; i < W * H; i++) for (let c = 0; c < 3; c++) assert.ok(Math.abs(g.data[i * 3 + c] / 65535 - enc(light[i * 4 + c])) < 0.01, `${i} ${c}`)
  assert.throws(() => readImage(tight.subarray(0, 2100), "g.dpx"), /cortado/)
  assert.throws(() => specOf("a.dpx", 14, undefined), /14 bits/)
})

test("un TIFF, con cualquiera de sus compresiones, da los mismos números; y DWA pierde lo que se le diga", async () => {
  const W = 203, H = 90, dir = mkdtempSync(join(tmpdir(), "kulture-tif-")), eight = new Uint8Array(W * H * 4), sixteen = new Uint16Array(W * H * 4), light = new Float32Array(W * H * 4)
  // Liso, degradados y grano: lo que se repite y lo que no
  for (let y = 0, i = 0; y < H; y++) for (let x = 0; x < W; x++) for (let c = 0; c < 4; c++, i++) { const v = x < 60 ? 0.4 : x < 130 ? (x + y) / 300 : Math.abs(Math.sin(i * 12.9898) * 43758.5453) % 1; (eight[i] = v * 255), (sixteen[i] = v * 65535), (light[i] = v * 3) }
  const save = async (name: string, bits: number | undefined, compress: string): Promise<Buffer> => { const f = join(dir, name), p = await PictureFile.open(f, specOf(f, bits, compress), { width: W, height: H, alpha: true }); p.add({ rows: H, eight, sixteen, light }); p.close(); return readFileSync(f) }
  const { readTIFF } = await import("../src/io/tiff.ts")
  for (const bits of [8, 16, 32]) for (const how of ["deflate", "lzw", "packbits", "none"]) {
    const g = readTIFF(await save(`${bits}-${how}.tif`, bits, how)), want = bits === 8 ? eight : bits === 16 ? sixteen : light
    assert.ok(g.data.length === want.length && want.every((v, i) => g.data[i] === v), `${bits} ${how}`)
  }
  const sizes = await Promise.all(["dwaa:5", "dwaa", "dwaa:200"].map(async (c) => (await save(`${c.replace(":", "-")}.exr`, undefined, c)).length))
  assert.ok(sizes[0] > sizes[1] && sizes[1] > sizes[2], `${sizes}`)
  assert.throws(() => specOf("a.tif", undefined, "jpeg"), (e: any) => /lzw/.test(e.details.hint))
  assert.throws(() => specOf("a.exr", undefined, "dwaa:5000"), /1000/)
})

test("en un vídeo transparente se ve por el vidrio, teñido, y el hueco acaba en un canto suave: como en la foto de ese instante", { skip }, async () => {
  start({ op: "mesh.plane", name: "mesa", size: [3, 4], at: [1.2, 0, 0] }, { op: "mesh.sphere", name: "poste", radius: 0.35, at: [0.9, -0.5, 0.35], smooth: 180 }, { op: "mesh.box", name: "techo", size: [6, 6, 0.1], at: [0, 0, 3] }, { op: "mesh.sphere", name: "copa", radius: 0.4, at: [-0.8, 0, 0.7], smooth: 180 }, ...mat("verde", "copa", { color: "#60ff80", transmission: 1, roughness: 0 }), { op: "light.create", name: "sol", type: "sun", at: [0, 0, 6], lookAt: [0, 0, 0], angle: 0 }, { op: "scene.environment", strength: 0 }, ...CAM,
    { op: "anim.tween", target: "copa", move: [0.2, 0, 0], start: 0, end: 0.5 })
  ok(k.do({ ops: [{ op: "object.set", target: "mesa", catcher: true }, { op: "object.set", target: "techo", visibleTo: { camera: false } }, { op: "object.set", target: "poste", holdout: true }] }))
  const how = { width: 480, aspect: "3:2", device: "gpu", wait: 200, background: "transparent" }
  ok(await k.render({ ...how, video: { from: 0, to: 0.4, fps: 20 }, shutter: 0, file: "claro/" }))
  ok(await k.render({ ...how, samples: 256, time: 0.2, file: "claro.png" }))
  const a = picture("claro/00005.png"), b = picture("claro.png"), n = 480 * 320
  assert.deepEqual([a.width, a.height, a.channels, b.channels], [480, 320, 4, 4])
  let off = 0, glass = 0, edge = 0
  for (let i = 0; i < n; i++) {
    const p = a.data[i * 4 + 3], q = b.data[i * 4 + 3], x = i % 480
    if (Math.abs(p - q) > 40) off++
    if (x < 200 && q > 8 && q < 200) glass++
    if (x > 260 && p > 20 && p < 235) edge++
  }
  assert.ok(glass > 2000 && edge > 60 && off < n * 0.004, `vidrio ${glass}, canto ${edge}, distintos ${off}`)
})
