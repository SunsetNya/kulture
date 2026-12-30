// La imagen por partes: que las partes sumen la imagen, que cada luz vaya a la suya, y que lo que dice de cada punto (sitio, distancia, movimiento, recortes) sea
// verdad. Los números de Cryptomatte son los que da Blender para esos nombres.

import { after, test } from "node:test"
import assert from "./asegura.ts"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { fresh, ok } from "./ayuda.ts"
import { closeGpu, gpuUnavailableReason, openGpu } from "../src/gpu/device.ts"
import { GpuTracer } from "../src/gpu/tracer.ts"
import { type ExrRead, readEXR } from "../src/io/exr.ts"
import { createFilm } from "../src/render/post.ts"
import { makeContext, traceTile } from "../src/render/integrator.ts"
import { PART, PART_STRIDE } from "../src/render/parts.ts"
import { idOf, murmur, readPasses, splitting } from "../src/render/passes.ts"
import { packScene, varied } from "../src/render/scene.ts"
import type { Film } from "../src/render/types.ts"

const k = fresh(), gpu = await openGpu()
after(async () => { await k.close(); await closeGpu() })
const scene = (...ops: object[]): void => { ok(k.io({ action: "new", force: true })); ok(k.do({ ops })) }
const mat = (name: string, target: string, look: object): object[] => [{ op: "material.create", name, ...look }, { op: "material.assign", target, material: name }]
class Layers {
  readonly exr: ExrRead
  readonly n: number
  constructor(file: string) {
    this.exr = readEXR(readFileSync(join(k.root, "proyectos", file)))
    this.n = this.exr.width * this.exr.height
  }
  of(name: string): ArrayLike<number> {
    return this.exr.channels.find((c) => c.name === `ViewLayer.${name}`)?.data ?? assert.fail(`falta ${name}: ${this.exr.channels.map((c) => c.name)}`)
  }
  mean(name: string): number {
    let s = 0
    const d = this.of(name)
    for (let i = 0; i < this.n; i++) s += d[i]
    return s / this.n
  }
  /** Lo que suman las partes menos la imagen, donde peor. */
  gap(): number {
    let worst = 0
    for (const c of "RGB") {
      const g = Object.fromEntries(["Diffuse", "Glossy", "Transmission"].flatMap((n) => ["Direct", "Indirect", "Color"].map((w) => [`${n} ${w}`, this.of(`${n} ${w}.${c}`)]))), v = ["Volume Direct", "Volume Indirect", "Emission", "Environment"].map((n) => this.of(`${n}.${c}`)), all = this.of(`Combined.${c}`)
      for (let i = 0; i < this.n; i++) {
        let s = v.reduce((q, d) => q + d[i], 0)
        for (const n of ["Diffuse", "Glossy", "Transmission"]) s += (g[`${n} Direct`][i] + g[`${n} Indirect`][i]) * g[`${n} Color`][i]
        worst = Math.max(worst, Math.abs(s - all[i]) / Math.max(0.05, all[i]))
      }
    }
    return worst
  }
  /** Cuánto cubre un nombre en cada punto. */
  matte(kind: "CryptoObject" | "CryptoMaterial", name: string): Float32Array {
    const bits = Uint32Array.of(idOf(name)), id = new Float32Array(bits.buffer)[0], out = new Float32Array(this.n)
    for (const r of [0, 1, 2]) for (const [a, b] of ["rg", "ba"]) { const I = this.of(`${kind}0${r}.${a}`), C = this.of(`${kind}0${r}.${b}`); for (let i = 0; i < this.n; i++) if (I[i] === id) out[i] += C[i] }
    return out
  }
}
let turn = 0
async function shot(req: object = {}): Promise<Layers> {
  const file = `p${++turn}.exr`, r = ok(await k.render({ width: 96, aspect: "3:2", samples: 16, device: "cpu", denoise: false, wait: true, exposure: 0, passes: "all", file, ...req }))
  assert.equal(r.info.passes.file, join(k.root, "proyectos", file))
  return new Layers(file)
}
const LAMP = { op: "light.create", name: "foco", type: "area", size: [1, 1], at: [-1.5, -1.5, 3], lookAt: [0, 0, 0], level: 2 }
const CAM = [{ op: "camera.create", name: "cam", at: [0, -4, 1.5], lookAt: [0, 0, 0.4], lens: 50 }, { op: "scene.set", camera: "cam" }]

test("las partes suman la imagen, con vidrio, metal, humo, piel y algo que brilla, y también sin ruido", async () => {
  scene(
    { op: "mesh.sphere", name: "a", radius: 0.4, at: [-0.9, 0, 0.4] }, ...mat("rojo", "a", { color: "#c03020", subsurface: 0.6 }), { op: "mesh.sphere", name: "b", radius: 0.35, at: [0, -0.4, 0.35] }, ...mat("vidrio", "b", { color: "#e0f0ff", transmission: 1, roughness: 0 }),
    { op: "mesh.box", name: "c", size: 0.5, at: [0.9, 0.1, 0.25] }, ...mat("oro", "c", { color: "#d0a030", metallic: 1, roughness: 0.3, coat: 0.5 }), { op: "mesh.box", name: "d", size: 0.2, at: [0.5, 0.8, 0.8] }, ...mat("neon", "d", { emissive: "#30ff80", emissiveStrength: 3 }),
    { op: "mesh.plane", name: "suelo", size: 6 }, ...mat("tela", "suelo", { color: "#808890", sheen: 0.8 }), { op: "volume.create", look: "smoke", name: "humo", at: [0.3, -1, 0.6], size: 0.6 }, LAMP, ...CAM, { op: "scene.set", background: "#305070" },
  )
  for (const req of [{}, { denoise: true }]) {
    const p = await shot(req)
    assert.ok(p.gap() < 4e-3, `${p.gap()}`)
    for (const n of ["Diffuse Direct", "Diffuse Indirect", "Glossy Direct", "Glossy Indirect", "Transmission Indirect", "Volume Direct", "Emission", "Environment"]) assert.ok(p.mean(`${n}.G`) > 1e-5, `${n} ${p.mean(`${n}.G`)}`)
  }
})

test("cada luz va a su parte: un espejo, al reflejo; una pantalla, a la emisión; una pared mate, al difuso", async () => {
  // Llena la imagen con cada material, a la luz de un cielo liso que vale 1
  const only = async (look: object, more: object[] = []): Promise<Layers> => {
    scene({ op: "mesh.plane", name: "p", size: 50 }, ...mat("m", "p", look), { op: "scene.environment", preset: "color", top: "#ffffff", horizon: "#ffffff", bottom: "#ffffff", strength: 1 }, ...more, { op: "camera.create", name: "cam", at: [0, 0, 3], lookAt: [0, 0.001, 0] }, { op: "scene.set", camera: "cam" })
    return shot({ width: 64 })
  }
  const mirror = await only({ color: "#ffffff", metallic: 1, roughness: 0 }), total = mirror.mean("Combined.R")
  // Todo le llega de una vez del cielo: es directa
  assert.ok(Math.abs(mirror.mean("Glossy Direct.R") * mirror.mean("Glossy Color.R") - total) < 1e-3 && total > 0.9, `${total}`)
  assert.equal(mirror.mean("Diffuse Direct.R"), 0)
  const wall = await only({ color: "#808080", roughness: 1, specular: 0 })
  assert.ok(Math.abs(wall.mean("Diffuse Color.R") - 0.2159) < 2e-3, `${wall.mean("Diffuse Color.R")}`)
  // Sin su color, la luz de una pared mate es la que le llega: 1, sin nada que rebote
  assert.ok(Math.abs(wall.mean("Diffuse Direct.R") - 1) < 0.03, `${wall.mean("Diffuse Direct.R")}`)
  assert.ok(wall.mean("Diffuse Indirect.R") < 1e-3 && wall.mean("Glossy Direct.R") * wall.mean("Glossy Color.R") < 5e-3)
  const screen = await only({ color: "#000000", emissive: "#ffffff", emissiveStrength: 2, specular: 0 })
  assert.ok(Math.abs(screen.mean("Emission.R") - 2) < 1e-3)
})

test("sombra, oclusión, distancia, posición y normal, contra lo que se sabe", async () => {
  scene({ op: "mesh.sphere", name: "bola", radius: 0.5, segments: 128, rings: 96, at: [0, 0, 0.5], smooth: 180 }, { op: "mesh.plane", name: "suelo", size: 20 }, { op: "light.create", name: "sol", type: "sun", at: [0, 0, 5], lookAt: [0, 0, 0], angle: 0 }, { op: "scene.environment", strength: 0 }, ...CAM)
  const p = await shot({ width: 192, passes: { list: "all", ao: 0.25 } }), W = 192, H = 128, [x, y, z] = ["X", "Y", "Z"].map((c) => p.of(`Position.${c}`)), depth = p.of("Depth.Z"), shadow = p.of("Shadow.R"), ao = p.of("Ambient Occlusion.R"), N = ["X", "Y", "Z"].map((c) => p.of(`Normal.${c}`)), ball = p.matte("CryptoObject", "bola"), floor = p.matte("CryptoObject", "suelo")
  const f = [0, 4 / Math.hypot(4, 1.1), -1.1 / Math.hypot(4, 1.1)]
  let under = 0, lit = 0, far = 0
  for (let i = 0; i < W * H; i++) {
    if (depth[i] > 1e9) continue
    assert.ok(Math.abs((y[i] + 4) * f[1] + (z[i] - 1.5) * f[2] - depth[i]) < 1e-3, `${i}`)
    if (ball[i] > 0.999) {
      // En la bola: a medio metro de su centro, y mirando hacia fuera
      assert.ok(Math.abs(Math.hypot(x[i], y[i], z[i] - 0.5) - 0.5) < 1e-3)
      // (la normal es la media del píxel, y el sitio, el de una muestra: en el canto se separan)
      const off = Math.hypot(N[0][i] - x[i] * 2, N[1][i] - y[i] * 2, N[2][i] - (z[i] - 0.5) * 2)
      if (off > 0.06) far++
    } else if (ball[i] === 0) {
      assert.ok(Math.abs(z[i]) < 1e-4)
      const r = Math.hypot(x[i], y[i])
      if (r < 0.45) (under++, assert.ok(shadow[i] < 0.02, `${shadow[i]}`))
      if (r > 0.8 && depth[i] < 6) (lit++, assert.ok(shadow[i] > 0.98, `${shadow[i]}`))
      // Donde no hay nada a menos de 25 cm, no hay oclusión
      if (r > 1 && floor[i] === 1) assert.ok(ao[i] > 0.999)
    }
  }
  assert.ok(far < 80, `${far}`)
  assert.ok(lit > 3000 && under > 0, `${lit} ${under}`)
  // Y pegado a la bola, bastante
  assert.ok(Math.min(...Array.from(ao, (v, i) => (ball[i] === 0 && depth[i] < 1e9 && Math.hypot(x[i], y[i]) < 0.3 ? v : 1))) < 0.7)
})

test("el movimiento va en píxeles, con el signo de Blender, y el de la cámara también cuenta", async () => {
  scene({ op: "mesh.box", name: "caja", size: 0.5, at: [0, 0, 0.25] }, { op: "camera.create", name: "cam", at: [0, -4, 0.25], lookAt: [0, 0, 0.25], lens: 50 }, { op: "scene.set", camera: "cam" }, LAMP, { op: "anim.tween", target: "caja", move: [2.4, 0, 0], start: 0, end: 1, ease: "linear" })
  const p = await shot({ time: 0.5, width: 200 }), X = p.of("Vector.X"), y = p.of("Vector.Y"), Z = p.of("Vector.Z")
  // Una décima de metro por fotograma, a 3,75 m, con 36 mm de ancho para 50 de lente: 7,4 píxeles hacia la derecha
  const want = (-0.1 / 3.75 / (36 / 50)) * 200
  // En la cara de delante, que es lo que está más cerca
  const depth = Array.from(p.of("Depth.Z")), one = depth.indexOf(Math.min(...depth))
  assert.ok(one > 0 && Math.abs(X[one] - want) < 0.05 && Math.abs(Z[one] - want) < 0.05 && Math.abs(y[one]) < 1e-3, `${X[one]} ${Z[one]} ${want}`)
})

test("Cryptomatte: los números de los nombres, los bordes finos y las copias, cada una con el suyo", async () => {
  // Lo que da Blender 5.2 para estos nombres
  assert.equal(murmur("ViewLayer.CryptoObject").toString(16).slice(0, 7), "542cafa")
  assert.equal(murmur("ViewLayer.CryptoMaterial").toString(16).slice(0, 7), "c7dbf5e")
  assert.deepEqual(["bola", "suelo", "gris", "Material"].map((n) => idOf(n).toString(16)), ["cd88154b", "e64a1bc9", "4c74a3d0", murmur("Material").toString(16)])
  // Sus bits tienen que ser un número corriente: «caja» no lo daría tal cual
  assert.deepEqual([murmur("caja").toString(16), idOf("caja").toString(16)], ["801cd9c9", "809cd9c9"])
  scene({ op: "mesh.box", name: "caja", size: 0.5, at: [-0.4, 0, 0.25], rotate: [0, 0, 20] }, ...mat("rojo", "caja", { color: "#aa2010" }), { op: "object.duplicate", target: "caja", name: "copia", move: [0.8, 0, 0] }, { op: "mesh.plane", name: "suelo", size: 20 }, ...mat("gris", "suelo", { color: "#777777" }), LAMP, ...CAM)
  const p = await shot({ samples: 32 }), a = p.matte("CryptoObject", "caja"), b = p.matte("CryptoObject", "copia"), s = p.matte("CryptoObject", "suelo"), red = p.matte("CryptoMaterial", "rojo"), alpha = p.of("Combined.A")
  let edges = 0
  for (let i = 0; i < p.n; i++) {
    assert.ok(Math.abs(a[i] + b[i] + s[i] - Math.min(1, alpha[i] - (1 - a[i] - b[i] - s[i] > 0.001 ? 1 - a[i] - b[i] - s[i] : 0))) < 1e-3)
    assert.ok(Math.abs(a[i] + b[i] - red[i]) < 1e-5)
    if (a[i] > 0.05 && a[i] < 0.95) edges++
  }
  assert.ok(edges > 30, `${edges}`)
  assert.ok(Math.abs(a.reduce((x, v) => x + v, 0) / b.reduce((x, v) => x + v, 0) - 1) < 0.1)
  assert.deepEqual(Object.keys(JSON.parse(p.exr.attributes["cryptomatte/542cafa/manifest"] as string)).sort(), ["caja", "copia", "suelo"])
})

test("se piden con muchos nombres, y lo que no existe se dice", async () => {
  assert.deepEqual([...readPasses(["Z", "Ambient Occlusion", "reflection", "Diffuse Direct"])!.passes].sort(), ["ao", "depth", "diffuse", "glossy"])
  assert.deepEqual([...readPasses("cryptomatte")!.passes], ["objects", "materials"])
  assert.equal(readPasses({ list: ["depth"], ao: 0.3 })!.around, 0.3)
  assert.equal(readPasses(false), null)
  assert.throws(() => readPasses(["brillo"]), /No hay ningún pase/)
  scene({ op: "mesh.box", name: "caja", size: 0.5 }, LAMP)
  const base = { width: 64, samples: 1, device: "cpu", wait: true } as const
  // Con otra terminación, los pases van a su lado
  const r = ok(await k.render({ ...base, file: "foto.png", passes: ["depth"] }))
  assert.deepEqual([r.file.split(/[\\/]/).pop(), r.info.passes.file.split(/[\\/]/).pop(), r.info.passes.has], ["foto.png", "foto.exr", ["Depth"]])
  // Y sin nombre, en un EXR
  assert.match(ok(await k.render({ ...base, passes: true })).file, /\.exr$/)
  await assert.rejects(() => k.render({ reuse: true, passes: true }), /no puede cambiar `passes`/)
})

test("los tres trazadores dan las mismas partes", { skip: gpu ? false : gpuUnavailableReason() }, async () => {
  scene(
    { op: "mesh.sphere", name: "a", radius: 0.4, at: [-0.9, 0, 0.4] }, ...mat("piel", "a", { color: "#c06050", subsurface: 0.5, coat: 0.4 }), { op: "mesh.sphere", name: "b", radius: 0.35, at: [0, -0.4, 0.35] }, ...mat("vidrio", "b", { color: "#e0f0ff", transmission: 1, roughness: 0.1 }),
    { op: "mesh.box", name: "c", size: 0.5, at: [0.9, 0.1, 0.25] }, ...mat("oro", "c", { color: "#d0a030", metallic: 1, roughness: 0.3 }), { op: "object.duplicate", target: "c", name: "d", move: [-0.7, 0.9, 0], mirror: "x" }, { op: "mesh.plane", name: "suelo", size: 6 }, ...mat("tela", "suelo", { color: "#808890", sheen: 0.8, emissive: "#ffffff", emissiveStrength: 0.02 }), LAMP, ...CAM,
  )
  const { state } = k.doc, size = { width: 120, height: 80 }, packed = packScene(state, size).scene, wanted = readPasses("all")!, whole = varied(packed, { parts: splitting(wanted, packed, state, size, "cam", null).parts }), S = 32
  const cpu = createFilm(120, 80, false, false, true)
  traceTile(makeContext(whole), cpu, 0, 0, 120, 80, 0, S)
  const card = async (g: any): Promise<Film> => {
    const t = await GpuTracer.create(g, whole), film = createFilm(120, 80, false, false, true)
    assert.ok(await t.trace(0, S))
    await t.read(film)
    await t.readParts(film)
    t.dispose()
    return film
  }
  const films = [await card({ ...gpu!, rays: null }), ...(gpu!.rays ? [await card(gpu)] : [])], sums = (f: Film): number[] => { const s = new Array(PART_STRIDE).fill(0); f.parts!.forEach((v, i) => (s[i % PART_STRIDE] += v)); return s }
  const mine = sums(cpu), names = Object.entries(PART).filter(([n]) => !/TOUCH|OBJECTS|MATERIALS/.test(n))
  for (const f of films) {
    const s = sums(f)
    for (const [n, at] of names) for (let c = 0; c < (/AROUND|HITS/.test(n) ? 1 : 3); c++) assert.ok(Math.abs(s[at + c] - mine[at + c]) <= 0.02 * Math.abs(mine[at + c]) + 30, `${n}.${c}: ${s[at + c]} y ${mine[at + c]}`)
    // Qué se toca, y cuánto cubre cada uno, igual en casi todos los puntos
    let other = 0
    for (let i = 0; i < 120 * 80; i++) for (let j = 0; j < 14; j++) if (Math.abs(f.parts![i * PART_STRIDE + PART.TOUCH + (j < 2 ? j : j + 2)] - cpu.parts![i * PART_STRIDE + PART.TOUCH + (j < 2 ? j : j + 2)]) > 1.5) { other++; break }
    assert.ok(other < 150, `${other}`)
  }
})

test("render por la tarjeta: los acaba ella, y salen los del procesador; sin ruido también suman la imagen", { skip: gpu ? false : gpuUnavailableReason() }, async () => {
  scene(
    { op: "mesh.sphere", name: "bola", radius: 0.5, at: [-0.5, 0, 0.5], smooth: 180 }, ...mat("cromo", "bola", { color: "#dddddd", metallic: 1, roughness: 0.2 }), { op: "mesh.box", name: "caja", size: 0.6, at: [0.5, 0, 0.3] }, ...mat("rojo", "caja", { color: "#d02818" }), { op: "mesh.sphere", name: "vidrio", radius: 0.25, at: [0.1, -0.7, 0.25], smooth: 180 }, ...mat("vidrio", "vidrio", { transmission: 1, roughness: 0 }),
    { op: "mesh.plane", name: "suelo", size: 6 }, ...mat("gris", "suelo", { color: "#909090", roughness: 0.6 }), { op: "light.create", name: "foco", type: "area", size: [0.8, 0.8], at: [1.5, -2, 3], lookAt: [0, 0, 0.3], level: 2 }, { op: "camera.create", name: "cam", at: [0, -4, 1.6], lookAt: [0, 0, 0.3], lens: 45 }, { op: "scene.set", camera: "cam" },
  )
  // Lados impares: las mitades van de dos en dos
  const how = { width: 99, aspect: 99 / 67, samples: 64, passes: "all", exposure: 0.3 }, one = await shot({ ...how, device: "cpu", denoise: false }), two = await shot({ ...how, device: "gpu", denoise: false }), clean = await shot({ ...how, device: "gpu", denoise: true })
  assert.deepEqual(two.exr.channels.map((c) => c.name), one.exr.channels.map((c) => c.name))
  for (const { name } of one.exr.channels) {
    const n = name.slice("ViewLayer.".length)
    if (/Crypto|UV|Vector|Depth/.test(n)) continue
    const a = one.mean(n), b = two.mean(n)
    assert.ok(Math.abs(a - b) < 0.03 * Math.max(0.02, Math.abs(a)), `${n}: ${a} ${b}`)
  }
  // La distancia y los recortes, punto a punto (en los cantos, según la muestra)
  let far = 0
  for (let i = 0; i < one.n; i++) if (Math.abs(one.of("Depth.Z")[i] / two.of("Depth.Z")[i] - 1) > 0.02) far++
  const a = one.matte("CryptoObject", "caja"), b = two.matte("CryptoObject", "caja")
  let off = 0
  for (let i = 0; i < one.n; i++) off += Math.abs(a[i] - b[i])
  assert.ok(far < one.n * 0.03 && off < one.n * 0.004 && a.some((v) => v === 1), `${far} ${off}`)
  assert.ok(two.gap() < 4e-3 && clean.gap() < 4e-3, `${two.gap()} ${clean.gap()}`)
})
