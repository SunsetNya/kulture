// Qué ve cada objeto (core/seers.ts): la cámara, los reflejos, el vidrio, las sombras… cada uno por su lado; lo que solo recoge sombras y lo que deja un hueco.

import { after, test } from "node:test"
import assert from "./asegura.ts"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { fresh, ok } from "./ayuda.ts"
import { closeGpu, gpuUnavailableReason, openGpu } from "../src/gpu/device.ts"
import { GpuTracer } from "../src/gpu/tracer.ts"
import { readEXR } from "../src/io/exr.ts"
import { readImage } from "../src/io/image.ts"
import { encodePNG } from "../src/look/png.ts"
import { makeContext, traceTile } from "../src/render/integrator.ts"
import { createFilm } from "../src/render/post.ts"
import { packScene } from "../src/render/scene.ts"
import type { Film } from "../src/render/types.ts"

const k = fresh(), gpu = await openGpu()
after(async () => { await k.close(); await closeGpu() })
const scene = (...ops: object[]): void => { ok(k.io({ action: "new", force: true })); ok(k.do({ ops })) }
const mat = (name: string, target: string, look: object): object[] => [{ op: "material.create", name, ...look }, { op: "material.assign", target, material: name }]
const set = (target: string, more: object): any => ok(k.do({ ops: [{ op: "object.set", target, ...more }] })).results[0]
const DARK = { op: "scene.environment", strength: 0 }
const CAM = [{ op: "camera.create", name: "cam", at: [0, -4, 1.5], lookAt: [0, 0, 0.4], lens: 50 }, { op: "scene.set", camera: "cam" }]
let turn = 0
/** La luz de una imagen: RGBA lineal por punto. */
async function shot(req: object = {}): Promise<{ W: number; H: number; at: (x: number, y: number) => number[]; info: any; of: (n: string) => ArrayLike<number> }> {
  const file = `q${++turn}.exr`, r = ok(await k.render({ width: 96, aspect: "3:2", samples: 32, device: "cpu", denoise: false, wait: true, exposure: 0, background: "transparent", file, ...req })), e = readEXR(readFileSync(join(k.root, "proyectos", file))), of = (n: string): ArrayLike<number> => e.channels.find((c) => c.name === n || c.name === `ViewLayer.Combined.${n}` || c.name === `ViewLayer.${n}`)?.data ?? []
  return { W: e.width, H: e.height, info: r.info, of, at: (x, y) => ["R", "G", "B", "A"].map((c) => of(c)[y * e.width + x] ?? 1) }
}

test("se dice de muchas maneras, se hereda, se copia y se guarda", () => {
  scene({ op: "object.empty", name: "grupo" }, { op: "mesh.box", name: "caja", size: 0.5, parent: "grupo" }, { op: "mesh.box", name: "otra", size: 0.5, parent: "grupo" })
  assert.deepEqual(set("caja", { visibleTo: { camera: false } }).hiddenFrom, ["camera"])
  assert.deepEqual(set("caja", { visibleTo: { glossy: false } }).hiddenFrom, ["camera", "reflections"])
  assert.deepEqual(set("caja", { visibleTo: ["reflections", "shadow"] }).hiddenFrom, ["camera", "diffuse", "glass", "air"])
  assert.equal(set("caja", { visibleTo: "all" }).hiddenFrom, undefined)
  // Del grupo, si la pieza no dice otra cosa
  set("grupo", { visibleTo: { camera: false, shadows: false } })
  assert.deepEqual(set("otra", { visibleTo: { camera: true } }).hiddenFrom, ["shadows"])
  assert.deepEqual(set("caja", { catcher: true }), { ...set("caja", {}), hiddenFrom: ["camera", "shadows"], role: "catcher" })
  assert.equal(set("caja", { holdout: true }).role, "holdout")
  // Quitar uno que no lleva no quita el otro
  assert.equal(set("caja", { catcher: false }).role, "holdout")
  ok(k.do({ ops: [{ op: "object.duplicate", target: "caja", name: "copia" }] }))
  ok(k.io({ action: "save", file: "quien.kulture.json" }))
  ok(k.io({ action: "open", file: "quien.kulture.json", force: true }))
  assert.equal(k.doc.state.objects.get("copia")!.role, "holdout")
  assert.deepEqual(k.doc.state.objects.get("grupo")!.visibleTo, { camera: false, shadows: false })
  assert.equal(set("caja", { holdout: false, visibleTo: "all" }).role, undefined)
  const bad = (more: object, what: RegExp): void => { const r: any = k.do({ ops: [{ op: "object.set", target: "caja", ...more }] }); assert.equal(r.ok, false); assert.match(`${r.error.message} ${r.error.hint}`, what) }
  bad({ visibleTo: { lente: false } }, /camera, diffuse, reflections/)
  bad({ catcher: true, holdout: true }, /no las dos/)
  // Los nombres de Blender se entienden
  bad({ visible_camera: false }, /visibleTo/)
  bad({ is_shadow_catcher: true }, /catcher/)
})

test("lo que no ve la cámara sigue en los espejos, y lo que no ven los espejos sigue delante", async () => {
  // Un espejo de frente y, a un lado, una pantalla roja
  scene({ op: "mesh.box", name: "espejo", size: [2, 0.02, 2], at: [0, 1, 1] }, ...mat("espejo", "espejo", { color: "#ffffff", metallic: 1, roughness: 0 }), { op: "mesh.box", name: "roja", size: [0.4, 0.02, 0.4], at: [0, -1, 1] }, ...mat("rojo", "roja", { color: "#000000", emissive: "#ff0000", emissiveStrength: 1, specular: 0 }), DARK, { op: "camera.create", name: "cam", at: [0.9, -3, 1], lookAt: [0, 1, 1], lens: 40 }, { op: "scene.set", camera: "cam" })
  const both = await shot(), seen = both.info.objects.map((o: any) => o.id).sort()
  assert.deepEqual(seen, ["espejo", "roja"])
  const count = (s: Awaited<ReturnType<typeof shot>>): number => { let n = 0; for (let y = 0; y < s.H; y++) for (let x = 0; x < s.W; x++) if (s.at(x, y)[0] > 0.5) n++; return n }
  const all = count(both)
  set("roja", { visibleTo: { camera: false } })
  const mirrored = await shot(), inside = count(mirrored)
  assert.deepEqual(mirrored.info.objects.map((o: any) => o.id), ["espejo"])
  set("roja", { visibleTo: ["camera"] })
  const direct = count(await shot())
  assert.ok(inside > 40 && direct > 40 && Math.abs(inside + direct - all) < 60, `${all} = ${inside} + ${direct}`)
})

test("sin sombra, el suelo recibe la luz como si no hubiera nada, aunque lo toque", async () => {
  const floor = [{ op: "mesh.plane", name: "suelo", size: 20 }, { op: "light.create", name: "sol", type: "sun", at: [0, 0, 5], lookAt: [0.5, 0, 0], angle: 0 }, DARK, ...CAM]
  scene(...floor)
  const empty = await shot()
  // Apoyada: su cara de abajo está justo en el plano del suelo
  scene(...floor, { op: "mesh.box", name: "caja", size: 0.8, at: [0, 0, 0.4] })
  set("caja", { visibleTo: "none" })
  const ghost = await shot()
  for (let y = 40; y < 64; y++) for (let x = 0; x < 96; x++) assert.ok(Math.abs(ghost.at(x, y)[0] - empty.at(x, y)[0]) < 1e-3, `${x},${y}: ${ghost.at(x, y)[0]} ${empty.at(x, y)[0]}`)
  set("caja", { visibleTo: ["shadows"] })
  const only = await shot()
  // No sale, pero su sombra sí
  const darkest = Math.min(...Array.from({ length: 24 * 96 }, (_, i) => only.at(i % 96, 40 + Math.floor(i / 96))[0]))
  assert.ok(darkest < 0.02 && empty.at(48, 50)[0] > 0.2, `${darkest} ${empty.at(48, 50)[0]}`)
})

test("un suelo y una pared recogen lo que les hacen los demás, y no lo que se hacen entre ellos", async () => {
  const sun = { op: "light.create", name: "sol", type: "sun", at: [-3, 0, 3], lookAt: [0, 0, 0], angle: 0 }
  // La pared le da sombra al suelo, pero esa ya está en la foto
  scene({ op: "mesh.plane", name: "suelo", size: 20 }, { op: "mesh.box", name: "pared", size: [0.1, 6, 3], at: [-0.8, 3.5, 1.5] }, { op: "mesh.box", name: "caja", size: 0.5, at: [0.2, 0, 0.25] }, ...mat("negro", "caja", { color: "#000000", specular: 0 }), { op: "material.assign", target: "pared", material: "negro" }, sun, DARK, ...CAM)
  set("suelo", { catcher: true })
  set("pared", { catcher: true })
  const s = await shot({ passes: ["catcher"], width: 240, samples: 8 }), C = s.of("Shadow Catcher.R")
  // A la derecha de la caja, su sombra; detrás de la pared, nada
  let shade = 0, plain = 0
  for (let i = 0; i < s.W * s.H; i++) C[i] < 0.02 ? shade++ : C[i] > 0.98 && plain++
  assert.ok(shade > 200 && shade < 4000, `${shade}`)
  assert.ok(plain > 30000, `${plain}`)
  // En transparente, la sombra es opacidad: lo que no cambia nada no tapa
  assert.ok(s.at(50, 150)[3] < 0.01 && Math.max(...Array.from({ length: 240 }, (_, x) => s.at(x, 115)[3])) > 0.98)
})

test("con algo que recoge sombras no se pone además el suelo invisible: una mesa no da sombra a la foto", async () => {
  scene({ op: "mesh.box", name: "mesa", size: [1.2, 0.8, 0.05], at: [0, 0, 0.8] }, { op: "mesh.box", name: "caja", size: 0.2, at: [0, 0, 0.93] }, { op: "light.create", name: "sol", type: "sun", at: [0, 1, 5], lookAt: [0, 0, 0], angle: 0 }, DARK, ...CAM, { op: "scene.set", floor: "shadow", floorHeight: 0 })
  const below = async (): Promise<number> => { const s = await shot(); let n = 0; for (let y = 45; y < 64; y++) for (let x = 0; x < 96; x++) if (s.at(x, y)[3] > 0.1) n++; return n }
  assert.ok((await below()) > 30)
  set("mesa", { catcher: true })
  assert.equal(await below(), 0)
})

test("lo que recoge también refleja, si su material refleja", async () => {
  const base = [{ op: "mesh.plane", name: "suelo", size: 20 }, { op: "mesh.box", name: "roja", size: [1, 0.05, 0.6], at: [0, 1, 0.5] }, ...mat("rojo", "roja", { color: "#000000", emissive: "#ff2010", emissiveStrength: 4, specular: 0 }), { op: "scene.environment", preset: "color", top: "#ffffff", horizon: "#ffffff", bottom: "#ffffff", strength: 0.5 }, ...CAM]
  const red = async (look: object): Promise<number> => {
    scene(...base, ...mat("piso", "suelo", look))
    set("suelo", { catcher: true })
    const s = await shot({ passes: ["catcher"], samples: 64 }), R = s.of("Shadow Catcher.R"), B = s.of("Shadow Catcher.B")
    let n = 0
    for (let i = 0; i < s.W * s.H; i++) if (R[i] > 1.5 * B[i] && R[i] > 1.3) n++
    return n
  }
  const matte = await red({ color: "#404040", roughness: 1, specular: 0 }), shiny = await red({ color: "#101010", roughness: 0.02, specular: 1 })
  assert.ok(shiny > 100 && shiny > matte * 1.5, `${matte} ${shiny}`)
})

test("un hueco borra lo de detrás", async () => {
  scene({ op: "mesh.plane", name: "suelo", size: 20 }, { op: "mesh.box", name: "caja", size: 0.8, at: [0, 0, 0.4] }, { op: "scene.environment", strength: 0.5 }, ...CAM)
  assert.equal((await shot()).at(48, 34)[3], 1)
  set("caja", { holdout: true })
  const s = await shot()
  assert.deepEqual(s.at(48, 34), [0, 0, 0, 0])
  assert.equal(s.at(5, 60)[3], 1)
  assert.ok(!s.info.objects.some((o: any) => o.id === "caja"))
})

test("look y ask enseñan por la cámara lo que saldrá", () => {
  scene({ op: "mesh.plane", name: "suelo", size: 20 }, { op: "mesh.box", name: "caja", size: 0.8, at: [0, 0, 0.4] }, ...CAM)
  const ids = (r: any): string => JSON.stringify(r)
  assert.match(ids(k.ask({ what: "pixel", at: [0.5, 0.5] })), /caja/)
  set("caja", { visibleTo: { camera: false } })
  assert.ok(!/"caja"/.test(ids(k.ask({ what: "pixel", at: [0.5, 0.5] }))))
  assert.deepEqual((k.ask({ what: "seen" }) as any).hiddenFromCamera, ["caja"])
  assert.deepEqual((k.ask({ what: "object", id: "caja" }) as any).hiddenFrom, ["camera"])
  const by = k.look({ camera: "cam", size: 128 }), free = k.look({ view: "front", size: 128 })
  assert.deepEqual((by.info as any).hiddenFromCamera, ["caja"])
  // Desde cualquier otro sitio se ve, que si no no habría manera de colocarla
  assert.ok(!(free.info as any).hiddenFromCamera && /caja/.test(ids(free.info)))
})

test("una luz sin reflejo sigue alumbrando, y otra solo da el brillo", async () => {
  const run = async (more?: object): Promise<number[]> => {
    scene({ op: "mesh.sphere", name: "bola", radius: 0.8, at: [0, 0, 0.8], segments: 64, rings: 48, smooth: 180 }, ...mat("negro", "bola", { color: "#202020", roughness: 0.3 }), { op: "light.create", name: "foco", type: "area", size: [0.6, 0.6], at: [0, -4, 3], lookAt: [0, 0, 0.8], level: 2 }, DARK, ...CAM)
    if (more) set("foco", more)
    const s = await shot(), all: number[] = []
    for (let y = 0; y < s.H; y++) for (let x = 0; x < s.W; x++) if (s.at(x, y)[3] === 1) all.push(s.at(x, y)[0])
    all.sort((a, b) => a - b)
    return [all[all.length - 1], all[all.length >> 1]]
  }
  const [top, mid] = await run(), [dullTop, dullMid] = await run({ visibleTo: { reflections: false } }), [glossTop, glossMid] = await run({ visibleTo: ["reflections"] })
  assert.ok(dullTop < top * 0.4 && dullMid > mid * 0.6, `${[top, mid, dullTop, dullMid]}`)
  assert.ok(glossTop > top * 0.7 && glossMid < mid * 0.4, `${[glossTop, glossMid]}`)
})

test("los tres trazadores ven lo mismo", { skip: gpu ? false : gpuUnavailableReason() }, async () => {
  scene(
    { op: "mesh.sphere", name: "cromo", radius: 0.4, at: [-0.7, 0, 0.4], smooth: 180 }, ...mat("cromo", "cromo", { color: "#dddddd", metallic: 1, roughness: 0.1 }), { op: "mesh.sphere", name: "vidrio", radius: 0.3, at: [0.1, -0.6, 0.3], smooth: 180 }, ...mat("vidrio", "vidrio", { transmission: 1, roughness: 0 }),
    { op: "mesh.box", name: "panel", size: [0.05, 1.2, 1], at: [0.55, 0, 0.5] }, ...mat("rojo", "panel", { color: "#d02818" }), { op: "mesh.box", name: "neon", size: 0.2, at: [1, -0.5, 0.6] }, ...mat("neon", "neon", { emissive: "#40ff60", emissiveStrength: 3 }), { op: "mesh.box", name: "hueco", size: 0.3, at: [-0.2, 0.7, 0.9] },
    { op: "mesh.plane", name: "suelo", size: 6 }, ...mat("gris", "suelo", { color: "#b0b0b0", roughness: 0.3 }), { op: "mesh.plane", name: "pared", size: 6, at: [0, 1.5, 1], rotate: [90, 0, 0] }, { op: "light.create", name: "foco", type: "area", size: [0.6, 0.6], at: [1.8, -2, 2.6], lookAt: [0, 0, 0.3], level: 2 }, ...CAM,
  )
  for (const [t, m] of [["panel", { visibleTo: { camera: false, shadows: false } }], ["neon", { visibleTo: { reflections: false } }], ["hueco", { holdout: true }], ["suelo", { catcher: true }], ["pared", { catcher: true }]] as const) set(t, m)
  const whole = packScene(k.doc.state, { width: 120, height: 80 }).scene, S = 64
  assert.deepEqual([whole.picky, whole.catches], [true, true])
  const cpu = createFilm(120, 80)
  traceTile(makeContext(whole), cpu, 0, 0, 120, 80, 0, S)
  const card = async (g: any): Promise<Film> => {
    const t = await GpuTracer.create(g, whole), film = createFilm(120, 80)
    assert.ok(await t.trace(0, S))
    await t.read(film)
    t.dispose()
    return film
  }
  const sum = (a: ArrayLike<number>): number => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i]; return s }
  for (const g of [{ ...gpu!, rays: null }, ...(gpu!.rays ? [gpu] : [])]) {
    const f = await card(g)
    for (const key of ["colorA", "alpha", "shadowNum", "shadowDen", "albedo"] as const) assert.ok(Math.abs(sum(f[key]) / sum(cpu[key]) - 1) < 0.02, `${key}: ${sum(f[key])} ${sum(cpu[key])}`)
    let other = 0
    for (let i = 0; i < 9600; i++) if (Math.abs(f.alpha[i] - cpu.alpha[i]) > 1 || f.objId[i] !== cpu.objId[i]) other++
    assert.ok(other < 40, `${other}`)
  }
})

test("puesto en una foto: el fondo sale exacto, lo que recoge sombras la oscurece y con la foto de la cámara basta decir photo", async () => {
  const px = new Uint8Array(192 * 128 * 3)
  for (let y = 0, o = 0; y < 128; y++) for (let x = 0; x < 192; x++, o += 3) px.set([x, 2 * y, 120], o)
  mkdirSync(join(k.root, "proyectos"), { recursive: true })
  writeFileSync(join(k.root, "proyectos", "foto.png"), encodePNG(192, 128, px, 3, "photo"))
  scene({ op: "mesh.plane", name: "mesa", size: 20 }, { op: "mesh.box", name: "caja", size: 0.6, at: [0, 0, 0.3] }, ...mat("negro", "caja", { color: "#000000", specular: 0 }), { op: "light.create", name: "sol", type: "sun", at: [-3, 0, 3], lookAt: [0, 0, 0], angle: 0 }, DARK, ...CAM)
  set("mesa", { catcher: true })
  const r = ok(await k.render({ width: 192, aspect: "3:2", samples: 16, device: "cpu", denoise: false, wait: true, background: { image: "foto.png" }, file: "puesto.png" })), im = readImage(readFileSync(r.file)), at = (x: number, y: number): number[] => [0, 1, 2].map((c) => im.data[(y * 192 + x) * im.channels + c])
  // Lejos de la caja, la foto tal cual (±1 del tramado); a su derecha, a oscuras
  for (const [x, y] of [[5, 5], [20, 100], [150, 10], [100, 120]]) at(x, y).forEach((v, c) => assert.ok(Math.abs(v - [x, 2 * y, 120][c]) <= 2, `${x},${y}: ${at(x, y)}`))
  let dark = 0
  for (let y = 60; y < 100; y++) for (let x = 112; x < 170; x++) if (at(x, y)[2] < 12) dark++
  assert.ok(dark > 80, `${dark}`)
  await assert.rejects(k.render({ width: 64, background: "photo", device: "cpu" }), (e: any) => /camera\.match/.test(e.details.hint))
  // En vídeo, detrás de cada fotograma; un boceto no sabe
  await assert.rejects(k.render({ video: true, quality: "sketch", background: { image: "foto.png" } }), (e: any) => e.details.path === "quality")
  const film = ok(await k.render({ video: { from: 0, to: 0.1, fps: 12, turntable: 10 }, background: { image: "foto.png" }, width: 96, aspect: "3:2", samples: 2, threads: 0, device: "cpu", denoise: false, exposure: 0, wait: true, file: "puesto/" })), first = readImage(readFileSync(join(k.root, "proyectos", "puesto", "00001.png")))
  assert.ok(film.ok !== false && Math.abs(first.data[(4 * 96 + 4) * first.channels + 2] - 120) < 6 && first.data[(4 * 96 + 90) * first.channels] > 150, `${[...first.data.slice((4 * 96 + 4) * first.channels, (4 * 96 + 4) * first.channels + 3)]}`)
})
