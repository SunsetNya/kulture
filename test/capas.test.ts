// La imagen por capas (src/core/layers.ts, src/render/stack.ts): puestas una encima de otra dan la imagen entera, también donde dos cosas se cruzan.

import { after, test } from "node:test"
import assert from "./asegura.ts"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { fresh, ok } from "./ayuda.ts"
import { closeGpu, gpuUnavailableReason, openGpu } from "../src/gpu/device.ts"
import { readEXR } from "../src/io/exr.ts"
import { readImage } from "../src/io/image.ts"

const k = fresh(), gpu = await openGpu()
after(async () => { await k.close(); await closeGpu() })
const at = (f: string): string => join(k.root, "proyectos", f), picture = (f: string): ReturnType<typeof readImage> => readImage(readFileSync(at(f)))
const flat = (name: string, target: string, color: string): object[] => [{ op: "material.create", name, color: "#000000", specular: 0, emissive: color, emissiveStrength: 0.5 }, { op: "material.assign", target, material: name }]
/** Cosas de un color liso, sin ruido: una bola atravesada por un aro, y una caja delante. */
const SCENE = [
  { op: "mesh.sphere", name: "bola", radius: 0.5, at: [0, 0, 0.6], smooth: 180 }, ...flat("rojo", "bola", "#ff2010"), { op: "mesh.torus", name: "aro", radius: 0.6, tube: 0.12, at: [0, 0, 0.6], rotate: [15, 0, 0] }, ...flat("verde", "aro", "#20ff30"),
  { op: "mesh.box", name: "caja", size: 0.4, at: [0.5, -0.8, 0.2] }, ...flat("azul", "caja", "#2040ff"), { op: "mesh.plane", name: "fondo", size: [3, 2], at: [0, 1.5, 0.8], rotate: [90, 0, 0] }, ...flat("gris", "fondo", "#808080"),
  { op: "scene.environment", strength: 0 }, { op: "camera.create", name: "cam", at: [0.3, -4, 1.2], lookAt: [0, 0, 0.6], lens: 45 }, { op: "scene.set", camera: "cam", floor: "none", background: "#304050", exposure: 0 },
]
const start = (...more: object[]): void => { ok(k.io({ action: "new", force: true })); ok(k.do({ ops: [...SCENE, ...more] })) }
const SHOT = { width: 120, aspect: "3:2", samples: 16, device: "cpu", denoise: false, wait: true }

test("puestas una encima de otra dan la imagen entera, y cada una lleva solo lo suyo", async () => {
  start({ op: "scene.layers", layers: [{ name: "detrás", show: "rest" }, { name: "la bola", show: "bola" }, { name: "aro", show: ["aro"] }, { name: "caja", show: "caja" }] })
  ok(await k.render({ ...SHOT, file: "entera.png" }))
  const r = ok(await k.render({ ...SHOT, layers: true, file: "capas.png" })), whole = picture("entera.png"), both = picture("capas.png")
  assert.equal(r.file, at("capas.png"))
  assert.deepEqual(r.info.layers.map((l: any) => [l.name, l.objects]), [["detrás", ["fondo"]], ["la bola", ["bola"]], ["aro", ["aro"]], ["caja", ["caja"]]])
  // Solo cambia algo en los cantos, donde dos cosas se reparten el mismo punto
  let off = 0, sum = 0
  for (let p = 0; p < 9600; p++) { let w = 0; for (let c = 0; c < 3; c++) { const d = Math.abs(whole.data[p * whole.channels + c] - both.data[p * both.channels + c]); w = Math.max(w, d); sum += d } if (w > 1) off++ }
  assert.ok(off < 9600 * 0.08 && sum / 28800 < 0.6, `${off} ${sum / 28800}`)
  // La del aro: verde donde pasa por delante de la bola y nada donde pasa por detrás; y la bola, entera debajo
  const ring = picture("capas.aro.png"), ball = picture("capas.la bola.png")
  assert.equal(ring.channels, 4)
  let green = 0, hidden = 0, full = 0
  for (let p = 0; p < 9600; p++) { const a = ring.data[p * 4 + 3], b = ball.data[p * 4 + 3]; if (a > 250 && b > 250) green++; if (b > 250 && a < 5) hidden++; if (b > 250) full++ }
  assert.ok(green > 40 && hidden > 300 && full > 700, `${green} ${hidden} ${full}`)
  assert.ok(existsSync(at("capas.detrás.png")))
})

test("en un EXR van todas, con su nombre, y juntas; con pases, los de cada una", async () => {
  start()
  const r = ok(await k.render({ ...SHOT, layers: [{ name: "bola", show: "bola" }, { name: "caja", show: "caja" }], passes: ["depth", "objects"], file: "capas.exr" })), e = readEXR(readFileSync(at("capas.exr"))), of = (n: string): ArrayLike<number> => e.channels.find((c) => c.name === n)!.data
  // Lo que no está en ninguna va al fondo, y se dice
  assert.deepEqual(r.info.layers.map((l: any) => l.name), ["resto", "bola", "caja"])
  assert.match(r.info.warnings.join(), /resto/)
  for (const l of ["Composite", "resto", "bola", "caja"]) for (const c of "RGBA") assert.ok(of(`${l}.Combined.${c}`), `${l}.${c}`)
  for (const l of ["resto", "bola", "caja"]) assert.ok(of(`${l}.Depth.Z`) && of(`${l}.CryptoObject00.r`), l)
  // Encima, en lineal
  for (let i = 0; i < 9600; i++) {
    let v = 0
    for (const l of ["resto", "bola", "caja"]) v = of(`${l}.Combined.R`)[i] + v * (1 - of(`${l}.Combined.A`)[i])
    assert.ok(Math.abs(v - of("Composite.Combined.R")[i]) < 2e-3 * Math.max(1, v), `${i}: ${v} ${of("Composite.Combined.R")[i]}`)
  }
})

test("todas miran desde el mismo sitio y con la misma luz, aunque se encuadre solo", async () => {
  start({ op: "scene.set", camera: null, exposure: "auto", floor: "shadow" }, { op: "light.create", name: "sol", type: "sun", at: [2, -2, 4], lookAt: [0, 0, 0] })
  ok(await k.render({ ...SHOT, file: "entera.png" }))
  ok(await k.render({ ...SHOT, layers: [{ name: "fondo", show: "rest" }, { name: "sombra", show: "shadow" }, { name: "bola", show: ["bola", "aro"] }], file: "sola.png" }))
  const whole = picture("entera.png"), both = picture("sola.png")
  let e = 0
  for (let p = 0; p < whole.width * whole.height; p++) for (let c = 0; c < 3; c++) e += Math.abs(whole.data[p * whole.channels + c] - both.data[p * both.channels + c])
  assert.ok(e / (whole.width * whole.height * 3) < 3, `${e / (whole.width * whole.height * 3)}`)
  // La sombra del suelo invisible, en la suya: negro a medias
  const shade = picture("sola.sombra.png")
  let dark = 0
  for (let p = 0; p < shade.data.length; p += 4) if (shade.data[p + 3] > 30) (dark++, assert.ok(shade.data[p] < 60))
  assert.ok(dark > 100, `${dark}`)
})

test("aparte: otra versión con otro material, sin nada de lo demás o con sus luces, y no estropea la junta", async () => {
  start({ op: "light.create", name: "a", type: "sun", at: [2, -2, 4], lookAt: [0, 0, 0], color: "#ff0000" }, { op: "light.create", name: "b", type: "sun", at: [-2, -2, 4], lookAt: [0, 0, 0], color: "#0000ff" }, { op: "material.create", name: "arcilla", color: "#cccccc" }, { op: "material.assign", target: "bola", material: "arcilla" })
  const r = ok(await k.render({ ...SHOT, layers: [{ name: "todo", show: "rest" }, { name: "arcilla", show: "rest", material: "arcilla", apart: true }, { name: "roja", show: "bola", lights: "a", apart: true }, { name: "sola", show: "bola", alone: true, apart: true }], file: "va/*.png" }))
  assert.equal(r.file, at("va/junta.png"))
  const mean = (f: string): number[] => { const i = picture(f), s = [0, 0, 0, 0]; for (let p = 0; p < i.data.length; p += 4) { const a = i.data[p + 3] / 255; s[3] += a; for (let c = 0; c < 3; c++) s[c] += i.data[p + c] * a } return s.map((v, c) => (c < 3 ? v / s[3] : v)) }
  const red = mean("va/roja.png"), alone = mean("va/sola.png"), all = picture("va/todo.png"), both = picture("va/junta.png")
  assert.ok(red[0] > 4 * red[2], `${red}`)
  assert.ok(alone[2] > 2 * red[2] && Math.abs(alone[3] - red[3]) < 3, `${alone}`)
  for (let p = 0; p < 9600; p++) assert.equal(all.data[p * 4], both.data[p * both.channels])
})

test("una versión por luz: el entorno, cada foco y lo que brilla, y sumadas dan la imagen", async () => {
  const mat = (target: string, look: object): object[] => [{ op: "material.create", name: `de ${target}`, ...look }, { op: "material.assign", target, material: `de ${target}` }]
  ok(k.io({ action: "new", force: true }))
  ok(k.do({ ops: [
    { op: "mesh.plane", name: "suelo", size: 6 }, ...mat("suelo", { color: "#aaaaaa" }), { op: "mesh.sphere", name: "bola", radius: 0.4, at: [0, 0, 0.4], smooth: 180 }, ...mat("bola", { color: "#cc4422", roughness: 0.5 }),
    { op: "mesh.box", name: "neon", size: [0.3, 0.3, 0.6], at: [0.9, 0.2, 0.3] }, ...mat("neon", { color: "#000000", emissive: "#40ff80", emissiveStrength: 3 }), { op: "mesh.box", name: "piloto 1", size: 0.2, at: [-0.9, -0.3, 0.1] }, ...mat("piloto 1", { color: "#000000", emissive: "#ff4020", emissiveStrength: 2 }), { op: "mesh.box", name: "piloto 2", size: 0.2, at: [-0.9, 0.5, 0.1], material: "de piloto 1" },
    { op: "light.create", name: "clave", type: "sun", at: [2, -2, 4], lookAt: [0, 0, 0], color: "#ffddbb", level: 0.6 }, { op: "light.create", name: "apagada", type: "sun", at: [2, -2, 4], lookAt: [0, 0, 0], level: 1 }, { op: "object.set", target: "apagada", visible: false },
    { op: "scene.environment", preset: "color", top: "#8899aa", horizon: "#8899aa", bottom: "#8899aa", strength: 0.4 }, { op: "camera.create", name: "cam", at: [0.3, -3.5, 1.4], lookAt: [0, 0, 0.4] }, { op: "scene.set", camera: "cam", exposure: 0 },
  ] }))
  const r = ok(await k.render({ ...SHOT, width: 72, samples: 192, layers: "lights", background: "transparent" }))
  assert.match(r.file, /\.exr$/)
  assert.deepEqual(r.info.layers.map((l: any) => [l.name, l.lights]), [["entera", undefined], ["clave", ["clave"]], ["neon", ["neon"]], ["de-piloto-1", ["piloto-1", "piloto-2"]], ["entorno", ["environment"]]])
  const e = readEXR(readFileSync(r.file)), of = (n: string): ArrayLike<number> => e.channels.find((c) => c.name === n)!.data, n = e.width * e.height
  for (const c of "RGB") {
    let all = 0, sum = 0, off = 0
    for (let i = 0; i < n; i++) { const v = of(`entera.Combined.${c}`)[i], s = ["clave", "neon", "de-piloto-1", "entorno"].reduce((q, l) => q + of(`${l}.Combined.${c}`)[i], 0); all += v; sum += s; off += Math.abs(s - v) }
    assert.ok(Math.abs(sum / all - 1) < 0.01 && off / all < 0.06, `${c}: ${all / n} ${sum / n} ${off / all}`)
  }
  // El tubo solo se ve encendido en la suya
  const lit = (l: string): number => Math.max(...Array.from(of(`${l}.Combined.G`)))
  assert.ok(lit("neon") > 2 && lit("clave") < 1.5 && lit("entorno") < 1.5, `${lit("neon")} ${lit("clave")} ${lit("entorno")}`)
  await assert.rejects(async () => k.render({ passes: ["light_groups"] } as any), /capas/)
  await assert.rejects(async () => k.render({ layers: [{ name: "a", lights: "suelo" }] } as any), /no da luz/)
})

test("donde una capa está vacía no se gastan muestras, y donde no, las reciben todas", async () => {
  start()
  const r = ok(await k.render({ ...SHOT, samples: 96, layers: [{ name: "resto", show: "rest" }, { name: "aro", show: "aro" }], file: "vacias.png" })), kept = (k as any).longs.get(r.job).kept as { def: { name: string }; made: { outcome: { samples: number; raysPerSecond: number; seconds: { trace: number }; width: number; height: number } } }[]
  const [rest, ring] = ["resto", "aro"].map((n) => { const o = kept.find((x) => x.def.name === n)!.made.outcome; assert.equal(o.samples, 96); return (o.raysPerSecond * o.seconds.trace) / (o.width * o.height) })
  assert.ok(ring > 33 && ring < 50 && rest > ring, `${rest} ${ring}`)
  // Y las de quien sigue son las mismas que sin mirar nada
  ok(await k.render({ ...SHOT, samples: 96, file: "entera.png" }))
  const whole = picture("entera.png"), both = picture("vacias.png")
  let sum = 0
  for (let p = 0; p < 9600; p++) for (let c = 0; c < 3; c++) sum += Math.abs(whole.data[p * whole.channels + c] - both.data[p * both.channels + c])
  assert.ok(sum / 28800 < 0.6, `${sum / 28800}`)
})

test("un vídeo de una capa: solo lo suyo, cortado, y con la luz que pide la escena entera", { skip: gpu ? false : gpuUnavailableReason() }, async () => {
  start({ op: "scene.set", exposure: "auto" }, { op: "light.create", name: "sol", type: "sun", at: [2, -2, 4], lookAt: [0, 0, 0] }, { op: "material.create", name: "arcilla", color: "#cccccc" }, { op: "material.assign", target: ["bola", "fondo", "caja"], material: "arcilla" }, { op: "anim.tween", target: "bola", move: [0.6, 0, 0], start: 0, end: 0.3 },
    { op: "scene.layers", layers: [{ name: "fondo", show: "rest" }, { name: "bola", show: "bola" }, { name: "caja", show: "caja" }] })
  const film = { video: { from: 0, to: 0.3, fps: 10 }, width: 160, aspect: "4:3", quality: "preview", wait: 100 }, whole = ok(await k.render({ ...film, file: "todo/" })), one = ok(await k.render({ ...film, layers: "caja", file: "caja/" })), back = ok(await k.render({ ...film, layers: "fondo", file: "fondo.mp4" }))
  assert.deepEqual([whole.status, one.status, back.status], ["done", "done", "done"])
  assert.deepEqual(one.info.exposure, whole.info.exposure)
  const a = picture("todo/00002.png"), b = picture("caja/00002.png")
  let full = 0, off = 0
  for (let p = 0; p < 160 * 120; p++) if (b.data[p * 4 + 3] === 255) { full++; for (let c = 0; c < 3; c++) off += Math.abs(a.data[p * a.channels + c] - b.data[p * 4 + c]) }
  assert.ok(full > 300 && full < 4000 && off / full / 3 < 4, `${full} ${off / full / 3}`)
  // Todas de una vez, cada una en lo suyo: lo mismo que de una en una
  ok(k.do({ ops: [{ op: "title.add", text: "hola", start: 0, end: 0.3 }] }))
  const all: any = ok(await k.render({ ...film, layers: true, file: "todas/" }))
  assert.deepEqual([all.status, all.info.layers.map((l: any) => [l.name, l.status, l.frames])], ["done", [["fondo", "done", 4], ["bola", "done", 4], ["caja", "done", 4]]])
  assert.match(JSON.stringify(all.info.warnings), /rótulos no van en las capas/)
  assert.deepEqual([...picture("todas/caja/00002.png").data], [...b.data])
  assert.ok(existsSync(at("todas/fondo/00004.png")) && existsSync(at("todas/bola/00004.png")))
  const mov: any = ok(await k.render({ ...film, layers: ["bola", "caja"], file: "tiras/*.mov" }))
  assert.deepEqual(mov.info.layers.map((l: any) => l.file.split(/[\\/]/).at(-1)), ["bola.mov", "caja.mov"])
  assert.ok(existsSync(at("tiras/bola.mov")) && existsSync(at("tiras/caja.mov")))
  await assert.rejects(k.render({ ...film, layers: true, file: "una.mov" }), /cada una va en su vídeo/)
  // Parar una es pararlas todas
  const long: any = await k.render({ ...film, video: { from: 0, to: 4, fps: 30 }, wait: 0, layers: true, file: "largas/" }), stop: any = await k.render({ job: long.job, cancel: true })
  assert.ok(stop.info.layers.every((l: any) => l.status !== "done"), JSON.stringify(stop.info.layers))
})

test("se guardan con la escena y siguen a quien cambia de nombre o se va", () => {
  start({ op: "scene.layers", layers: [{ name: "fondo", show: "rest" }, { name: "bola", show: ["bola", "aro"] }, { name: "caja", show: "caja" }] }, { op: "object.set", target: "bola", name: "pelota" }, { op: "object.delete", target: "caja" })
  ok(k.io({ action: "save", file: "c.kulture.json" }))
  ok(k.io({ action: "open", file: "c.kulture.json", force: true }))
  assert.deepEqual(k.doc.state.scene.layers, [{ name: "fondo", show: ["rest"] }, { name: "bola", show: ["pelota", "aro"] }])
  assert.deepEqual(ok(k.do({ ops: [{ op: "scene.layers", layers: [] }] })).results[0].removed, ["fondo", "bola"])
  const bad = (layers: unknown, what: RegExp): void => { const r: any = k.do({ ops: [{ op: "scene.layers", layers }] }); assert.equal(r.ok, false); assert.match(`${r.error.message} ${r.error.hint}`, what) }
  bad([{ name: "a", show: "aro" }, { name: "b", show: ["aro"] }], /apart: true/)
  bad([{ name: "a.b", show: "aro" }], /sin puntos/)
  bad([{ name: "a", show: "arete" }], /aro/)
  bad([{ name: "a", objects: ["aro"] }], /show/)
  bad([{ name: "a", show: "rest" }, { name: "A", show: "aro" }], /dos capas/)
})

test("lo que no va con capas lo dice; y se puede consultar y parar", async () => {
  start()
  await assert.rejects(k.render({ ...SHOT, layers: true }), (e: any) => /scene\.layers/.test(e.details.hint))
  const layers = [{ name: "a", show: "rest" }, { name: "b", show: "bola" }]
  await assert.rejects(k.render({ ...SHOT, layers, titles: true }), (e: any) => /titles/.test(e.message))
  await assert.rejects(k.render({ ...SHOT, layers, file: "a.jpg" }), (e: any) => /transparencia/.test(e.message))
  const r: any = await k.render({ ...SHOT, samples: 4096, layers, wait: 0 })
  assert.equal(r.status, "running")
  const s: any = await k.render({ job: r.job, cancel: true, wait: 20 })
  assert.equal(s.status, "cancelled")
})
