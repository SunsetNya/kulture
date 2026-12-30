// Niebla, humo, nubes y fuego: la luz en el aire contra fórmulas exactas y cuentas hechas aparte, que los dos trazadores
// coincidan, y que todo eso se cree, se cambie, se guarde y se vea en look, en el render y en el visor.

import { test, after } from "node:test"
import assert from "./asegura.ts"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Kulture } from "../src/engine.ts"
import { closeGpu, gpuUnavailableReason, openGpu } from "../src/gpu/device.ts"
import { GpuTracer } from "../src/gpu/tracer.ts"
import { readImage } from "../src/io/image.ts"
import { beamPdf, beamPoint, hazeClear, hazeCover, hazeFlight, hazeSeed } from "../src/render/haze.ts"
import { makeContext, traceTile } from "../src/render/integrator.ts"
import { createFilm } from "../src/render/post.ts"
import { packScene } from "../src/render/scene.ts"
import type { Film, PackedScene } from "../src/render/types.ts"
import { LOOKS, bakeVolume } from "../src/volume/recipe.ts"
import { stateAtTime, timeLength } from "../src/core/time.ts"

const gpu = await openGpu()
const skip = gpu ? false : `sin tarjeta gráfica: ${gpuUnavailableReason()}`
const engines: Kulture[] = []
const fresh = () => {
  const k = new Kulture(mkdtempSync(join(tmpdir(), "kulture-")))
  engines.push(k)
  return k
}
after(async () => {
  for (const k of engines) await k.close()
  closeGpu()
})
const ok = (r: any) => {
  assert.ok(r.ok, JSON.stringify(r.error))
  return r
}
const made = (ops: any[]) => {
  const k = fresh()
  ok(k.do({ ops }))
  return k
}
const near = (a: number, b: number, eps: number, what = "") => assert.ok(Math.abs(a - b) <= eps, `${what}: ${a} ≠ ${b} (±${eps})`)
const pack = (k: Kulture, width: number, height: number): PackedScene => {
  const { scene } = packScene(k.doc.state, { width, height })
  scene.clamp = Infinity
  return scene
}
const cpu = (s: PackedScene, n: number): Film => {
  const film = createFilm(s.width, s.height)
  traceTile(makeContext(s), film, 0, 0, s.width, s.height, 0, n)
  return film
}
async function onGpu(s: PackedScene, n: number): Promise<Film> {
  const t = await GpuTracer.create(gpu!, s), film = createFilm(s.width, s.height)
  try {
    await t.trace(0, n)
    await t.read(film)
    return film
  } finally {
    t.dispose()
  }
}
/** Luz media por píxel y lo que tapa de media, en una parte de la imagen. */
function mean(f: Film, n: number, x0 = 0, y0 = 0, x1 = f.width, y1 = f.height): { light: number; cover: number } {
  let light = 0, cover = 0
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
    const i = y * f.width + x
    light += f.colorA[i * 3 + 1] + f.colorB[i * 3 + 1]
    cover += f.alpha[i]
  }
  const m = n * (x1 - x0) * (y1 - y0)
  return { light: light / m, cover: cover / m }
}
const env = (c: string, strength = 1) => [{ op: "scene.environment", preset: "color", top: c, horizon: c, bottom: c, strength }, { op: "scene.set", floor: "none", background: "environment", exposure: 0 }]
const eye = (at: number[], lookAt: number[], lens = 50) => ({ op: "camera.create", name: "c", at, lookAt, lens })
/** Algo diminuto y lejos: una escena sin mallas encuadraría sola. */
const speck = { op: "mesh.box", name: "mota", size: [0.01, 0.01, 0.01], at: [0, -50, -30] }

test("niebla: lo que deja pasar es lo que dice la fórmula, también al cruzar la capa que se desvanece", () => {
  const s = pack(made([...env("#ffffff"), speck, { op: "scene.fog", visibility: 10, base: 0, height: 2, fade: 0.5 }, eye([0, -6, 1], [0, 0, 1])]), 4, 4), H = s.haze!, k = 3.912 / 10
  near(hazeClear(H, 0, 0, 1, 1, 0, 0, 10), Math.exp(-3.912), 1e-9, "a 10 m, horizontal")
  near(hazeClear(H, 0, 0, 0, 0, 0, 1, 1e30), Math.exp(-k * (2 + 0.5)), 1e-9, "hacia arriba, con la parte que se desvanece")
  near(hazeClear(H, 0, 0, 3, 0, 0, -1, 1), Math.exp(-k * 0.5 * (1 - Math.exp(-2))), 1e-9, "bajando hasta la capa")
  assert.equal(hazeClear(H, 0, 0, -5, 1, 0, 0, 100), 1, "por debajo no hay niebla")
  // Los choques salen con esa misma probabilidad
  let hits = 0
  for (let i = 0; i < 20000; i++) {
    hazeSeed(i, 1, 0)
    if (hazeFlight(H, 0, 0, 1, 1, 0, 0, 3) >= 0) hits++
  }
  near(hits / 20000, 1 - Math.exp(-k * 3), 0.012, "choques en 3 m")
})

test("el punto del tramo donde se mira la luz: su probabilidad suma 1, con lámpara, con foco y con humo por medio", () => {
  const s = pack(made([...env("#404040"), speck, { op: "light.create", name: "a", type: "point", at: [0.5, 0, 1.2], power: 50, radius: 0.05 }, { op: "light.create", name: "b", type: "spot", at: [-1, 0.5, 2.5], lookAt: [0, 0, 0], power: 80, angle: 40 },
    { op: "scene.fog", visibility: 12, height: 3, base: 0 }, { op: "volume.create", look: "smoke", at: [0, 0, 0] }, eye([0, -5, 1], [0, 0, 1])]), 4, 4)
  // La media de 1 / p en los puntos elegidos es el largo del tramo por el que hay aire
  let sum = 0
  const N = 40000
  for (let i = 0; i < N; i++) {
    const t = beamPoint(s.haze!, s.lights, 1, 0, -5, 1, 0, 1, 0, 9, (i + 0.5) / N, (i * 0.618034) % 1)
    assert.ok(t >= 0 && t <= 9)
    sum += 1 / beamPdf
  }
  near(sum / N, 9, 0.05, "largo del tramo")
})

test("un humo que no absorbe luz, dentro de un entorno blanco, desaparece; y lo que tapa es lo que se pide", () => {
  for (const [opacity, tol] of [[0.15, 0.01], [0.9, 0.02]] as const) {
    const k = made([...env("#ffffff"), { op: "volume.create", name: "v", shape: "ball", size: [1, 1, 1], billow: 0, soft: 0, opacity, color: "#ffffff", at: [0, 0, 0] }, eye([0, -4, 0.5], [0, 0, 0.5], 90)])
    const f = mean(cpu(pack(k, 24, 24), 128), 128)
    assert.ok(f.cover > 0.03, `tapa ${f.cover}`)
    near(f.light + 1 - f.cover, 1, tol, `con opacidad ${opacity}`)
  }
  // De frente, en su parte espesa, tapa lo pedido; y no cambia al hacerlo diez veces mayor
  const cover = (scale: number) => {
    const k = made([...env("#ffffff"), { op: "volume.create", name: "v", shape: "box", size: [1, 1, 1], billow: 0, soft: 0, opacity: 0.6, at: [0, 0, 0] }, { op: "object.transform", target: "v", scale: [scale, scale, scale] }, eye([0, -4 * scale, 0.5 * scale], [0, 0, 0.5 * scale])])
    const H = pack(k, 4, 4).haze!
    hazeSeed(1, 1, 0)
    return hazeCover(H, 0, -4 * scale, 0.5 * scale, 0, 1, 0, 1e30)
  }
  near(cover(1), 0.6, 0.04, "opacidad")
  near(cover(10), cover(1), 0.002, "a otra escala")
})

test("niebla de color: lo mismo que un paseo al azar hecho aparte, y una bombilla dentro de ella también", () => {
  // 0.3643 y 0.4203: aire/capa.mts y aire/tercero.mts del banco de pruebas, escritos sin nada de este código
  const slab = pack(made([...env("#ffffff"), speck, { op: "scene.fog", visibility: 9, height: 5, fade: 0, base: 0, color: "#e0e0e0", forward: 0.35 }, eye([0, -6, 1.3], [0, 0, 1.3], 600)]), 12, 12)
  near(mean(cpu(slab, 512), 512).light, 0.3643, 0.008, "capa dentro de un entorno blanco")
  const lamp = pack(made([...env("#000000", 0), { op: "material.create", name: "gris", color: "#bcbcbc", roughness: 1, specular: 0 }, { op: "mesh.plane", name: "suelo", size: [12, 12] }, { op: "material.assign", target: "suelo", material: "gris" },
    { op: "light.create", name: "l", type: "point", at: [1, -0.6, 3.6], power: 400, radius: 0.5 }, { op: "scene.fog", visibility: 9, height: 5, fade: 0, base: 0, forward: 0.35 }, eye([0, -6, 1.3], [0, 0, 1.1], 40)]), 48, 32)
  near(mean(cpu(lamp, 192), 192).light, 0.4203, 0.012, "bombilla en la niebla")
})

test("la tarjeta da lo mismo que el procesador con niebla, humo y fuego", { skip }, async () => {
  const s = pack(made([...env("#8090a0", 0.4), { op: "scene.set", floor: "shadow" }, { op: "mesh.box", name: "caja", size: [0.6, 0.6, 0.6], at: [0.9, 0.3, 0.3] }, { op: "light.create", name: "f", type: "spot", at: [1.5, -1, 3], lookAt: [0, 0, 0], power: 300, angle: 35, radius: 0.1 },
    { op: "scene.fog", visibility: 18, height: 1.5, fade: 0.8, color: "#ffe8d0" }, { op: "volume.create", look: "smoke", at: [-0.6, 0, 0] }, { op: "volume.create", look: "fire", at: [0.1, 0, 0] }, eye([0, -6, 1.2], [0, 0, 0.8])]), 48, 32)
  const a = cpu(s, 256), b = await onGpu(s, 1024)
  for (const [x0, y0, x1, y1] of [[0, 0, 48, 32], [0, 0, 48, 12], [14, 8, 34, 26], [0, 20, 48, 32], [24, 15, 27, 24]]) {
    const p = mean(a, 256, x0, y0, x1, y1), q = mean(b, 1024, x0, y0, x1, y1)
    near(p.light / q.light, 1, 0.07, `luz en ${[x0, y0, x1, y1]}`)
    near(p.cover, q.cover, 0.01, "lo que tapa")
  }
  const shade = (f: Film) => f.shadowNum.reduce((n, v) => n + v, 0) / f.shadowDen.reduce((n, v) => n + v, 0)
  near(shade(a), shade(b), 0.02, "sombra en el suelo")
})

test("el humo da sombra y el fuego alumbra", () => {
  const ground = { op: "mesh.plane", name: "suelo", size: [6, 6] }, sun = { op: "light.create", name: "s", type: "sun", at: [0, 0, 5], lookAt: [0, 0, 0], power: 3 }
  const under = (extra: any[], lit = [sun]) => mean(cpu(pack(made([...env("#000000", 0), ground, ...lit, ...extra, eye([0, -3, 0.5], [0, 0, 0], 200)]), 12, 8), 64), 64, 3, 2, 9, 6).light
  const clear = under([]), smoke = under([{ op: "volume.create", shape: "box", size: [2, 2, 0.6], billow: 0, soft: 0, opacity: 0.97, color: "#101010", at: [0, 0, 1.5] }])
  assert.ok(smoke < clear * 0.6, `con humo encima ${smoke}, sin él ${clear}`)
  const fire = { op: "volume.create", look: "fire", at: [0, 0, 1.2] }
  assert.ok(under([fire], []) > 0.01, "una llama alumbra el suelo")
  assert.equal(under([{ ...fire, glow: null }], []), 0, "sin luz propia, no")
  const far = under([{ ...fire, glow: { reach: 1 } }], []), near2 = under([{ ...fire, glow: { reach: 10 } }], [])
  near(near2 / far, 10, 0.01, "reach multiplica lo que alumbra")
})

test("en la imagen: la llama conserva su color sobre un fondo liso, el fondo sale exacto y la exposición la respeta", async () => {
  const k = made([...env("#101010", 0.1), { op: "scene.set", background: "#205080", exposure: "auto", aspect: 1 }, { op: "volume.create", name: "llama", look: "fire", at: [0, 0, 0] }, eye([0, -3, 0.45], [0, 0, 0.45], 70)])
  const r = await k.render({ width: 96, samples: 64, wait: true, device: "cpu" } as any) as any, im = readImage(r.png, "render"), n = im.data.length / (im.width * im.height)
  const at = (x: number, y: number) => [0, 1, 2].map((c) => im.data[(y * im.width + x) * n + c])
  for (const p of [at(3, 3), at(90, 50)]) [0x20, 0x50, 0x80].forEach((v, c) => near(p[c], v, 2, "fondo"))
  // Por donde va la llama: cálida, no gris
  let warm = 0, bright = 0
  for (let y = 0; y < 96; y++) for (let x = 0; x < 96; x++) {
    const [a, b, c] = at(x, y)
    if (a > 190) bright++
    if (a > 190 && a > c + 45 && a > b + 12) warm++
  }
  assert.ok(bright > 60 && warm > bright * 0.6, `${warm} cálidos de ${bright} claros`)
  near(r.info.exposure.ev, Math.log2(7 / (LOOKS.fire.glow!.strength * LOOKS.fire.opacity)), 0.02, "exposición por la llama")
  assert.ok(r.info.objects.some((o: any) => o.id === "llama" && o.volume && o.px[2] > o.px[0]), "sale en los datos del render")
  // Con más cosas a oscuras alrededor, manda la llama; y si no sale en la foto, no
  const g = made([...env("#101010", 0.02), { op: "scene.set", exposure: "auto" }, { op: "mesh.plane", name: "suelo", size: [40, 40] }, { op: "volume.create", look: "fire", at: [0, 0, 0] }, eye([0, -3, 0.6], [0, 0, 0.3], 50), { op: "camera.create", name: "lejos", at: [0, -3, 0.6], lookAt: [0, -6, 0], lens: 50 }])
  const ev = async (camera: string) => ((await g.render({ width: 48, samples: 16, wait: true, device: "cpu", camera } as any)) as any).info.exposure.ev
  near(await ev("c"), Math.log2(7 / (LOOKS.fire.glow!.strength * LOOKS.fire.opacity)), 0.02, "exposición con suelo")
  const away = await ev("lejos")
  assert.ok(Math.abs(away - (await ev("c"))) > 0.4, `de espaldas a la llama: ${away}`)
  // Sin fondo, la llama necesita opacidad para verse
  const t = await k.render({ width: 96, samples: 32, wait: true, device: "cpu", background: "transparent" } as any) as any, im2 = readImage(t.png, "render")
  let most = 0
  for (let i = 3; i < im2.data.length; i += 4) most = Math.max(most, im2.data[i])
  assert.ok(most > 200, `opacidad ${most}`)
})

test("lo que tapa el humo no deja grano en la imagen", () => {
  const f = cpu(pack(made([...env("#ffffff"), { op: "volume.create", shape: "box", size: [2, 2, 2], billow: 0, soft: 0, opacity: 0.5, at: [0, 0, -1] }, eye([0, -8, 0], [0, 0, 0], 300)]), 16, 16), 8)
  const v = Array.from(f.alpha, (a) => a / 8), m = v.reduce((a, b) => a + b) / v.length, sd = Math.sqrt(v.reduce((a, b) => a + (b - m) ** 2, 0) / v.length)
  near(m, 0.5, 0.05, "media")
  assert.ok(sd < 0.01, `desviación ${sd} con 8 muestras`)
})

test("volume.create, volume.update y scene.fog: se posan, cambian, se copian, se deshacen y se guardan", async () => {
  const k = made([{ op: "mesh.box", name: "taza", size: [0.1, 0.1, 0.08], at: [1, 2, 0.04] }, { op: "volume.create", name: "vapor", look: "steam", at: "taza" }]), get = (id: string) => k.doc.state.objects.get(id)!
  near(get("vapor").t[0], 1, 1e-9)
  near(get("vapor").t[2], 0.08, 1e-9, "encima de la taza")
  const grain = get("vapor").volume!.grain
  ok(k.do({ ops: [{ op: "volume.update", id: "vapor", height: 0.5, seed: 4 }] }))
  assert.deepEqual(get("vapor").volume!.size, [0.4, 0.4, 0.5])
  near(get("vapor").volume!.grain / grain, 2, 0.01, "los remolinos crecen con él")
  ok(k.do({ ops: [{ op: "object.duplicate", target: "vapor", name: "otro", move: [1, 0, 0] }, { op: "volume.create", name: "hoguera", look: "fire", glow: { color: "#80a0ff", strength: 9 } }, { op: "scene.fog", visibility: 20, color: "#ffeedd" }] }))
  assert.equal(get("otro").volume, get("vapor").volume, "la copia comparte la receta, y con ella la rejilla")
  assert.deepEqual(get("hoguera").volume!.glow, { color: "#80a0ff", edge: "#80a0ff", strength: 9, reach: LOOKS.fire.glow!.reach })
  await k.io({ action: "save", file: "aire" } as any)
  const again = new Kulture((k as any).root)
  engines.push(again)
  await again.io({ action: "open", file: "aire" } as any)
  assert.deepEqual(again.doc.state.objects.get("vapor")!.volume, get("vapor").volume)
  assert.deepEqual(again.doc.state.scene.fog, k.doc.state.scene.fog)
  ok(k.do({ ops: [{ op: "scene.fog", off: true }] }))
  assert.equal(k.doc.state.scene.fog, null)
  k.history({ action: "undo" } as any)
  assert.equal(k.doc.state.scene.fog!.visibility, 20)
  // Lo que se pide mal se dice
  for (const [bad, code] of [[{ op: "volume.update", id: "taza", opacity: 0.2 }, "bad_params"], [{ op: "volume.create", size: [1, 1, 1], height: 2 }, "bad_params"], [{ op: "volume.create", glow: { brillo: 3 } }, "bad_params"], [{ op: "volume.create", at: "nada" }, "not_found"]] as const) {
    const r = k.do({ ops: [bad] }) as any
    assert.ok(!r.ok, JSON.stringify(bad))
    if (code === "not_found") assert.equal(r.error.code, code)
  }
})

test("al exportar se dice lo que no va en el archivo, y la ayuda se encuentra por su nombre", async () => {
  const k = made([{ op: "mesh.box", name: "caja" }, { op: "volume.create", name: "humo", at: "caja" }]), r = (await k.io({ action: "export", file: "caja.glb" } as any)) as any
  assert.match(r.warnings.join(" "), /"humo" no va en el archivo/)
  for (const w of ["fog", "smoke", "fire", "air"]) assert.ok((k.help(w) as any).beams, w)
  assert.equal((k.help("volume") as any).ops.length, 5, "crear, cambiar, simular, abrir y sacar la malla")
  for (const w of ["explosion", "llamas"]) assert.ok((k.help(w) as any).simulate, w)
})

test("un volumen con la forma de una malla la llena, y la malla se esconde", () => {
  const k = made([{ op: "mesh.sphere", name: "bola", radius: 0.5, at: [2, 0, 1] }, { op: "volume.create", name: "nube", look: "cloud", from: "bola", billow: 0, soft: 0 }]), o = k.doc.state.objects.get("nube")!, b = bakeVolume(o.volume!)
  assert.equal(k.doc.state.objects.get("bola")!.visible, false)
  near(o.t[0], 2, 0.05)
  assert.ok(!("curl" in o.volume!), "en el documento solo va la receta")
  // Una bola ocupa π/6 de su caja; aquí algo menos, porque el borde se difumina
  assert.ok(b.mean > 0.3 && b.mean < Math.PI / 6 + 0.02, `ocupa ${b.mean}`)
})

test("look, el visor y las preguntas cuentan lo que hay en el aire", () => {
  const k = made([{ op: "mesh.box", name: "chimenea", size: [0.5, 0.5, 1], at: [0, 0, 0.5] }, { op: "volume.create", name: "humo", at: "chimenea" }, { op: "volume.create", name: "brasa", look: "fire", at: [2, 0, 0] }, { op: "scene.fog", visibility: 30 }])
  const look = k.look({ view: "front", size: 256 } as any) as any, spot = look.info.objects.find((o: any) => o.id === "humo")
  assert.ok(spot?.volume && spot.pixels > 100, JSON.stringify(look.info.objects))
  const box = look.info.objects.find((o: any) => o.id === "chimenea")
  assert.ok(spot.px[3] <= box.px[1] + 3 && spot.px[1] < box.px[1] - 20, "el humo, encima de la chimenea")
  const lights = k.ask({ what: "lights" } as any) as any
  assert.deepEqual((lights.scene ?? lights.answer?.scene).fog.visibility, 30)
  assert.equal((lights.fires ?? lights.answer?.fires)[0].id, "brasa")
  const o = k.doc.state.objects.get("humo")!, buf = k.airBuffer("humo", o.meshRev)!, len = buf.readUInt32LE(0), head = JSON.parse(buf.subarray(4, 4 + len).toString())
  assert.equal(buf.length, 4 + len + head.cells[0] * head.cells[1] * head.cells[2])
  assert.equal(k.airBuffer("chimenea", 0), null)
  ok(k.do({ ops: [{ op: "volume.update", id: "humo", opacity: 0.3 }] }))
  assert.notEqual(k.doc.state.objects.get("humo")!.meshRev, o.meshRev, "el visor se entera de que ha cambiado")
})

// ------------------------------------------------------------------ en movimiento

/** La rejilla de un volumen en un segundo, y cuánto hay a cada altura. */
const airAt = (k: Kulture, t: number, id = "v") => { const def = stateAtTime(k.doc.state, t).objects.get(id)!.volume!, b = bakeVolume(def), [nx, ny, nz] = b.cells, d = Float64Array.from(b.grid, (v) => (v / 255) ** 2), tall = Array.from({ length: nz }, (_, z) => d.subarray(z * nx * ny, (z + 1) * nx * ny).reduce((a, x) => a + x, 0)); return { b, d, tall, nx, ny, nz, all: tall.reduce((a, x) => a + x, 0) } }
/** Cuántas celdas hay que correr una para que más se parezca a la otra, en un eje. */
function shift(a: ReturnType<typeof airAt>, b: ReturnType<typeof airAt>, axis: 0 | 2, most: number): number {
  const { nx, ny, nz } = a, at = (g: Float64Array, x: number, y: number, z: number) => g[x + nx * (y + ny * z)], x0 = nx >> 2, z0 = nz >> 2
  let best = 0, least = Infinity
  for (let s = -most; s <= most; s++) {
    let e = 0
    for (let z = z0; z < nz - z0; z++) for (let y = ny >> 2; y < ny - (ny >> 2); y++) for (let x = x0; x < nx - x0; x++) e += (at(b.d, x, y, z) - at(a.d, axis ? x : x - s, y, axis ? z - s : z)) ** 2
    if (e < least) (least = e), (best = s)
  }
  return best
}

test("el humo sube a la velocidad que se dice y va hacia donde sopla el viento; en el segundo 0 está como sin moverse", () => {
  const k = made([{ op: "volume.create", look: "mist", name: "v", size: [1, 1, 1], billow: 0.8, grain: 0.2, soft: 0.3, detail: 64, flow: 0.5 }]), still = bakeVolume(k.doc.state.objects.get("v")!.volume!)
  assert.equal(Buffer.compare(airAt(k, 0).b.grid, still.grid), 0)
  // En dos décimas, a medio metro por segundo, 6,4 celdas de 64
  const up = shift(airAt(k, 1), airAt(k, 1.2), 2, 12)
  assert.ok(up >= 4 && up <= 7, `sube ${up} celdas`)
  ok(k.do({ ops: [{ op: "volume.update", id: "v", flow: { speed: 0, wind: [-0.5, 0] } }] }))
  const side = shift(airAt(k, 1), airAt(k, 1.2), 0, 12)
  assert.ok(side <= -5 && side >= -8, `el viento lo lleva ${side} celdas`)
  // Se mira dos veces el mismo segundo y es lo mismo; y lo que tapa no va y viene
  assert.equal(stateAtTime(k.doc.state, 1).objects.get("v"), stateAtTime(k.doc.state, 1).objects.get("v"))
  assert.ok([0.5, 1, 2, 7].every((t) => airAt(k, t).b.sigma === still.sigma))
})

test("un humo que empieza y acaba: no hay nada, va subiendo, se despega del suelo y se va", () => {
  const k = made([{ op: "volume.create", look: "smoke", name: "v", detail: 48, flow: { speed: 1, start: 1, end: 2 } }]), { state } = k.doc
  assert.equal(airAt(k, 0.9).all, 0), assert.ok(bakeVolume(state.objects.get("v")!.volume!).sigma > 0, "en el documento se ve entero")
  const top = (t: number) => { const { tall, nz } = airAt(k, t), full = Math.max(...tall); return (tall.findLastIndex((x) => x > 0.02 * full) / nz) * 2 }, foot = (t: number) => { const { tall, nz } = airAt(k, t), full = Math.max(...tall); return (tall.findIndex((x) => x > 0.05 * full) / nz) * 2 }
  assert.ok(Math.abs(top(1.6) - 0.6) < 0.2 && top(1.9) > top(1.6) + 0.15, `sube: ${top(1.6)} y ${top(1.9)}`)
  assert.ok(foot(1.9) < 0.1 && foot(2.6) > 0.5 && foot(2.9) > foot(2.6) + 0.15, `se despega: ${foot(2.6)} y ${foot(2.9)}`)
  assert.equal(airAt(k, 4.5).all, 0), assert.equal(timeLength(state), 4, "la escena dura hasta que se ha ido")
  const f = made([{ op: "volume.create", look: "fire", name: "v", detail: 48, flow: { start: 1, end: 3 } }]), high = (t: number) => { const { tall } = airAt(f, t); return tall.findLastIndex((x) => x > 0) }
  assert.ok(airAt(f, 1).all === 0 && high(1.15) < 0.7 * high(2) && high(3.35) < 0.8 * high(2) && airAt(f, 5).all === 0, "la llama prende, y se apaga encogiendo")
})

test("la llama baila sin dar saltos, y su luz con ella", () => {
  const k = made([{ op: "volume.create", look: "fire", name: "v", detail: 48 }]), far = (a: number, b: number) => { const A = airAt(k, a), B = airAt(k, b); return A.d.reduce((s, x, i) => s + Math.abs(x - B.d[i]), 0) / (A.all + B.all) }
  for (const t of [1, 2.3, 4]) { const near = far(t, t + 1 / 24), later = far(t, t + 0.7); assert.ok(near > 0.02 && near < 0.55 * later, `de un fotograma a otro ${near}, en 0,7 s ${later}`) }
  const tips = Array.from({ length: 12 }, (_, i) => { const { tall } = airAt(k, 1 + i * 0.31), full = Math.max(...tall); return tall.findLastIndex((x) => x > 0.01 * full) })
  assert.ok(Math.max(...tips) - Math.min(...tips) >= 8, `la punta sube y baja: ${tips}`)
  const light = (t: number) => packScene(stateAtTime(k.doc.state, t), { width: 8, height: 8, view: "front" }).scene.lights.length, glow = [1, 1.2, 1.4, 1.6, 1.8].map((t) => airAt(k, t).all)
  assert.ok(light(1) > 0 && Math.max(...glow) > 1.05 * Math.min(...glow) && Math.max(...glow) < 2.2 * Math.min(...glow), `lo que alumbra: ${glow.map(Math.round)}`)
})

test("lo que arde se rueda, se mira y se guarda moviéndose; quieto si se pide; y lo que no puede ser se explica", async () => {
  const k = made([{ op: "volume.create", look: "fire", name: "v", detail: 32 }]), bad = (flow: unknown, path: string) => { const r = k.do({ ops: [{ op: "volume.update", id: "v", flow }] } as any) as any; assert.deepEqual([r.ok, r.error?.code, r.error?.path], [false, "bad_params", path], JSON.stringify(flow)) }
  const r = (await k.render({ video: true, quality: "sketch", width: 64, wait: 60, file: "renders/f" } as any)) as any
  assert.deepEqual([r.status, r.info.video.turntable, r.info.video.loops, r.info.video.seconds > 5], ["done", undefined, false, true], JSON.stringify(r.info))
  const film = [...(k as any).films.values()][0].shoot.watch
  assert.ok(film.change.slice(1).filter((x: number) => x > 0).length > 0.9 * (film.change.length - 1), "cambia en cada fotograma")
  assert.deepEqual((k.look({ times: 4, view: "front", size: 128 } as any) as any).info.times, [0, 1.333, 2.667, 4])
  assert.equal(((await k.render({ time: 2.5, width: 64, samples: 1, device: "cpu", wait: 60 } as any)) as any).status, "done")
  bad("rápido", "flow"), bad({ prisa: 2 }, "flow.prisa"), bad(-1, "flow.speed"), bad({ wind: 3 }, "flow.wind"), bad({ start: 3, end: 2 }, "flow.end"), bad({ start: -1 }, "flow.start"), bad({ speed: 0, start: 1 }, "flow.speed")
  ok(k.do({ ops: [{ op: "volume.update", id: "v", flow: { speed: 2, wind: [0.1, 0], start: 1 } }] })), await k.io({ action: "save", file: "arde" } as any)
  const was = JSON.stringify(k.doc.state.objects.get("v")!.volume); await k.io({ action: "open", file: "arde", force: true } as any), assert.equal(JSON.stringify(k.doc.state.objects.get("v")!.volume), was)
  ok(k.do({ ops: [{ op: "volume.update", id: "v", flow: false }] })), assert.equal(k.doc.state.objects.get("v")!.volume!.flow, undefined), assert.equal(stateAtTime(k.doc.state, 3), k.doc.state)
  assert.throws(() => k.look({ times: 4 } as any), /Nada se mueve/)
})
