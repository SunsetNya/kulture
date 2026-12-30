// La óptica del trazador contra lo que se sabe: lo que refleja un plástico según el ángulo, un vidrio esmerilado que no se queda luz, y la mancha
// brillante que junta una bola de cristal, sin inventar luz ni perderla. En el procesador y, si la hay, en la tarjeta.

import { after, test } from "node:test"
import assert from "./asegura.ts"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Kulture } from "../src/engine.ts"
import { closeGpu, openGpu } from "../src/gpu/device.ts"
import { GpuTracer } from "../src/gpu/tracer.ts"
import { bsdfAlbedo, dielectricAlbedo } from "../src/render/bsdf.ts"
import { fresnel } from "../src/render/fresnel.ts"
import { createFilm } from "../src/render/post.ts"
import { makeContext, traceTile } from "../src/render/integrator.ts"
import { packScene } from "../src/render/scene.ts"
import type { Film, PackedScene } from "../src/render/types.ts"
import { SURF, SURF_SIZE } from "../src/tex/types.ts"

const gpu = await openGpu()
after(() => closeGpu())
const WHITE = [{ op: "scene.environment", preset: "color", top: "#ffffff", horizon: "#ffffff", bottom: "#ffffff", strength: 1 }, { op: "scene.set", floor: "none", background: "environment", exposure: 0 }]
const DARK = [{ op: "scene.environment", preset: "color", top: "#000000", horizon: "#000000", bottom: "#000000", strength: 0 }, { op: "scene.set", floor: "none", background: "environment", exposure: 0 }]
const make = (ops: object[]): any => { const k: any = new Kulture(mkdtempSync(join(tmpdir(), "kulture-"))), r = k.do({ ops }); assert.ok(r.ok, JSON.stringify(r.error)); return k }
const pack = (k: any, size: number, o: object = {}): PackedScene => { const { scene } = packScene(k.doc.state, { width: size, height: size, ...o } as any); scene.clamp = Infinity; return scene }
const cpu = (scene: PackedScene, spp: number): Film => { const film = createFilm(scene.width, scene.height); traceTile(makeContext(scene), film, 0, 0, scene.width, scene.height, 0, spp); return film }
const card = async (scene: PackedScene, spp: number): Promise<Film> => { const t = await GpuTracer.create(gpu!, scene), film = createFilm(scene.width, scene.height); await t.trace(0, spp); await t.read(film); t.dispose(); return film }
/** Lo que llega de media a un rectángulo (en partes de la imagen), en verde. */
const mean = (f: Film, spp: number, x0 = 0, y0 = 0, x1 = 1, y1 = 1): number => { let s = 0, n = 0; for (let y = Math.floor(y0 * f.height); y < y1 * f.height; y++) for (let x = Math.floor(x0 * f.width); x < x1 * f.width; x++) (s += (f.colorA[(y * f.width + x) * 3 + 1] + f.colorB[(y * f.width + x) * 3 + 1]) / spp), n++; return s / n }
const near = (a: number, b: number, tol: number, what = ""): void => assert.ok(Math.abs(a - b) <= tol, `${what} ${a} no es ${b} (±${tol})`)

test("un plástico refleja lo que dice la fórmula de Fresnel, a cada ángulo y con cada índice; un metal, lo de su color", () => {
  // De frente, 4 %; a 60°, 8,9 %; de canto, casi todo
  near(fresnel(1, 1.5), 0.04, 1e-12), near(fresnel(0.5, 1.5), 0.0892, 1e-4), near(fresnel(0, 1.5), 1, 1e-12)
  for (const ior of [1.15, 1.33, 1.45, 1.6, 2.2]) for (const c of [0.12, 0.35, 0.6, 1]) near(dielectricAlbedo(0, c, ior), fresnel(c, ior), 0.004 + 0.02 * fresnel(c, ior), `${ior} ${c}`)
  // Lo que devuelve un objeto negro con ese acabado, por la misma puerta que usa el trazador
  const surf = new Float64Array(SURF_SIZE), out = new Float64Array(3), of = (metal: number, color: number, c: number): number => { surf.fill(0); surf[0] = surf[1] = surf[2] = color; surf[SURF.METALLIC] = metal; surf[SURF.ROUGHNESS] = 0.05; surf[SURF.IOR] = 1.5; surf[SURF.OPACITY] = 1; bsdfAlbedo(surf, c, out); return out[1] }
  near(of(0, 0, 0.5), 0.0892, 0.003, "negro a 60°"), near(of(0, 0, 1), 0.04, 0.0015, "negro de frente"), near(of(1, 0.6, 1), 0.6, 0.004, "metal"), near(of(0.5, 0.6, 1), 0.32 + 0.68 * 0.5 * 0.6, 0.004, "a medias")
})

test("un vidrio esmerilado devuelve toda la luz, por rugoso que sea", async () => {
  // Tres bolas en fila, cada una con lo suyo, en una luz pareja: tienen que desaparecer. Se mide el interior: al borde le entra algo del fondo, que va aparte
  const kinds = [[0.4, 1.5], [1, 1.5], [0.7, 1.33]], k = make([...WHITE, ...kinds.flatMap(([roughness, ior], i) => [{ op: "mesh.sphere", name: `b${i}`, radius: 0.4, segments: 64, rings: 32, at: [i - 1, 0, 0] }, { op: "material.create", name: `m${i}`, color: "#ffffff", roughness, transmission: 1, ior }, { op: "material.assign", target: `b${i}`, material: `m${i}` }]), { op: "camera.create", name: "c", at: [0, -6, 0], lookAt: [0, 0, 0], ortho: 3 }])
  const scene = pack(k, 30), check = (f: Film, spp: number, tol: number, who: string): void => kinds.forEach(([rough, ior], i) => near(mean(f, spp, i / 3 + 0.105, 0.44, i / 3 + 0.23, 0.56), 1, tol, `${who}, ${rough} ${ior}`))
  check(cpu(scene, 256), 256, 0.04, "procesador")
  if (gpu) check(await card(scene, 2048), 2048, 0.015, "tarjeta")
})

test("una bola blanca metida en vidrio, en una luz pareja, ni brilla de más ni se apaga", async () => {
  const k = make([...WHITE, { op: "mesh.sphere", name: "dentro", radius: 0.4, segments: 48 }, { op: "material.create", name: "b", color: "#ffffff", roughness: 1, specular: 0 }, { op: "material.assign", target: "dentro", material: "b" }, { op: "mesh.sphere", name: "fuera", radius: 0.6, segments: 48 }, { op: "material.create", name: "v", color: "#ffffff", roughness: 0, transmission: 1, ior: 1.5 }, { op: "material.assign", target: "fuera", material: "v" }, { op: "camera.create", name: "c", at: [0, -5, 0], lookAt: [0, 0, 0], ortho: 1.4 }])
  const scene = pack(k, 20)
  near(mean(cpu(scene, 300), 300, 0.35, 0.35, 0.65, 0.65), 1, 0.02, "procesador")
  if (gpu) near(mean(await card(scene, 2048), 2048, 0.35, 0.35, 0.65, 0.65), 1, 0.015, "tarjeta")
})

test("cáusticas: la bola de cristal junta la luz en el suelo, igual en la tarjeta que en el procesador; con el sol, la sombra de siempre", async () => {
  const k = make([...DARK, { op: "mesh.plane", name: "suelo", size: [3, 3] }, { op: "material.create", name: "gris", color: "#808080", roughness: 1, specular: 0 }, { op: "material.assign", target: "suelo", material: "gris" }, { op: "mesh.sphere", name: "bola", radius: 0.2, segments: 64, rings: 32, at: [0, 0, 0.32] }, { op: "material.create", name: "v", color: "#ffffff", roughness: 0, transmission: 1, ior: 1.5 }, { op: "material.assign", target: "bola", material: "v" },
    { op: "light.create", name: "l", type: "area", size: [0.5, 0.5], at: [0, 0, 1.6], lookAt: [0, 0, 0], power: 40 }, { op: "camera.create", name: "c", at: [0, -2, 1], lookAt: [0, 0, 0], ortho: 1 }])
  // La cámara mira al suelo justo debajo de la bola, por un lado
  const from = (o: object): PackedScene => pack(k, 28, o)
  const run = gpu ? (o: object) => card(from(o), 4096) : async (o: object) => cpu(from(o), 1500), spp = gpu ? 4096 : 1500, plain = await run({}), lit = await run({ caustics: true })
  const under = (f: Film): number => mean(f, spp, 0.44, 0.44, 0.56, 0.56)
  assert.ok(under(lit) > 2 * under(plain), `la mancha: ${under(lit)} contra ${under(plain)}`)
  // La tarjeta y el procesador, lo mismo
  if (gpu) { const own = cpu(from({ caustics: true }), 500); near(mean(own, 500) / mean(lit, spp), 1, 0.06, "procesador contra tarjeta") }
  // El sol es demasiado pequeño para encontrarlo: con él todo queda como sin cáusticas, no en sombra negra
  const go = (...ops: object[]): void => { const r = k.do({ ops }); assert.ok(r.ok, JSON.stringify(r.error)) }
  go({ op: "object.delete", target: "l" }, { op: "light.create", name: "sol", type: "sun", at: [0, 0, 5], lookAt: [0, 0, 0] })
  const sun = [cpu(from({}), 64), cpu(from({ caustics: true }), 64)].map((f) => mean(f, 64, 0.44, 0.44, 0.56, 0.56))
  assert.ok(sun[0] > 0.1)
  near(sun[1] / sun[0], 1, 0.05, "con sol, debajo de la bola")
  go({ op: "light.update", id: "sol", angle: 6 })
  // Son pocos destellos y muy fuertes: con 256 muestras, lo que saliera era suerte
  const wide = [cpu(from({}), 128), cpu(from({ caustics: true }), 1500)].map((f, n) => mean(f, n ? 1500 : 128, 0.44, 0.44, 0.56, 0.56))
  assert.ok(wide[1] > 1.18 * wide[0], `con un sol ancho, sí: ${wide}`)
})

test("render { caustics }: se pide, se guarda en la huella y avisa si no hay con qué", async () => {
  const k = make([{ op: "mesh.box", name: "c", size: 0.2 }, { op: "light.create", name: "l", type: "area", size: [0.3, 0.3], at: [1, -1, 1], lookAt: [0, 0, 0] }])
  const go = async (o: object): Promise<any> => k.render({ width: 64, samples: 2, view: "persp", wait: true, denoise: false, device: "cpu", ...o })
  assert.match(`${(await go({ caustics: true })).info.warnings}`, /no hay vidrio macizo/)
  await assert.rejects(async () => k.render({ caustics: "sí" }), /true o false/)
  assert.ok(k.do({ ops: [{ op: "material.create", name: "v", transmission: 1, roughness: 0 }, { op: "material.assign", target: "c", material: "v" }] }).ok)
  assert.doesNotMatch(`${(await go({ caustics: true })).info.warnings}`, /caustics|tamaño/)
  await k.close()
})
