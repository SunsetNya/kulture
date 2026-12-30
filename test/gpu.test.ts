// El trazador de la tarjeta gráfica: las mismas fórmulas exactas que el de JavaScript (render.test.ts) y, donde no hay
// fórmula, que los dos den la misma imagen. Son dos programas escritos aparte, así que coincidir es buena señal.
// Sin tarjeta gráfica (o sin el paquete «webgpu») estas pruebas se saltan.

import { test, after } from "node:test"
import assert from "./asegura.ts"
import { spawnSync } from "node:child_process"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Kulture } from "../src/engine.ts"
import { closeGpu, gpuUnavailableReason, openGpu } from "../src/gpu/device.ts"
import { denoiseGpu } from "../src/gpu/denoise.ts"
import { MERGED, REACH, layerShader } from "../src/gpu/net.ts"
import { GpuTracer } from "../src/gpu/tracer.ts"
import { splitFor } from "../src/gpu/backend.ts"
import { aimEuler } from "../src/math/vec.ts"
import { DEFAULT_LIGHT, DEFAULT_SCENE } from "../src/core/scene.ts"
import type { State } from "../src/core/doc.ts"
import { createFilm } from "../src/render/post.ts"
import { makeContext, traceTile } from "../src/render/integrator.ts"
import { createRenderer } from "../src/render/render.ts"
import { packScene, type PackOptions } from "../src/render/scene.ts"
import type { Film, PackedScene } from "../src/render/types.ts"
import { compileTexture, setFootprint } from "../src/tex/eval.ts"
import { SURF, SURF_SIZE } from "../src/tex/types.ts"
import { surfaceSamples } from "../src/tex/prepare.ts"
import { trianglesOf } from "../src/mesh/mesh.ts"

const gpu = await openGpu()
const skip = gpu ? false : `sin tarjeta gráfica: ${gpuUnavailableReason()}`
after(() => closeGpu())

const fresh = () => new Kulture(mkdtempSync(join(tmpdir(), "kulture-")))
const white = { ...DEFAULT_SCENE.environment, preset: "color" as const, top: "#ffffff", horizon: "#ffffff", bottom: "#ffffff" }

function build(ops: any[], change: (s: State) => State, opts: PackOptions): PackedScene {
  const k = fresh()
  const r: any = k.do({ ops })
  assert.ok(r.ok, JSON.stringify(r.error))
  return packScene(change(k.doc.state), opts).scene
}
async function onGpu(scene: PackedScene, samples: number): Promise<Film> {
  const t = await GpuTracer.create(gpu!, scene)
  try {
    await t.trace(0, samples)
    const film = createFilm(scene.width, scene.height)
    await t.read(film)
    return film
  } finally {
    t.dispose()
  }
}
function onCpu(scene: PackedScene, samples: number): Film {
  const film = createFilm(scene.width, scene.height)
  traceTile(makeContext(scene), film, 0, 0, scene.width, scene.height, 0, samples)
  return film
}
const L = (f: Film, i: number, S: number) => (0.2126 * (f.colorA[i * 3] + f.colorB[i * 3]) + 0.7152 * (f.colorA[i * 3 + 1] + f.colorB[i * 3 + 1]) + 0.0722 * (f.colorA[i * 3 + 2] + f.colorB[i * 3 + 2])) / S
/** Diferencia relativa media entre dos películas, por bloques de `b` píxeles (así el ruido se promedia). */
function blockError(a: Film, b: Film, Sa: number, Sb: number, size: number): { mean: number; worst: number } {
  let sum = 0, n = 0, worst = 0
  for (let y = 0; y + size <= a.height; y += size)
    for (let x = 0; x + size <= a.width; x += size) {
      let p = 0, q = 0
      for (let j = 0; j < size; j++) for (let i = 0; i < size; i++) {
        p += L(a, (y + j) * a.width + x + i, Sa)
        q += L(b, (y + j) * a.width + x + i, Sb)
      }
      const e = Math.abs(p - q) / Math.max(p, q, size * size * 0.02)
      sum += e
      n++
      worst = Math.max(worst, e)
    }
  return { mean: sum / n, worst }
}

test("GPU: cada máscara de las texturas da lo mismo que en la CPU", { skip }, async () => {
  const masks: any[] = [
    { noise: {}, coverage: 0.4 }, { noise: { octaves: 6, warp: 0.8, stretch: [1, 1, 9] }, levels: [0.3, 0.7] }, { cells: {} }, { cells: { mode: "border" }, coverage: 0.3 }, { stripes: { axis: "x" } }, { stripes: { axis: "z", soft: 0.4 } },
    { rings: {} }, { checker: {} }, { dots: {} }, { bricks: {} }, { gradient: { axis: "z", from: "10%", to: "90%" } }, { spot: { at: [0.1, -0.2, 0.1], radius: 0.4, mirror: "x" } }, { spot: { at: [[-0.3, 0, 0], [0, 0, 0.3], [0.3, 0.1, 0]], radius: 0.3, soft: 0.4 } }, { edges: {} }, { cavity: {}, breakup: 0.9 }, { facing: "+z", within: 30, soft: 20 }, { faces: "+x" },
    { and: [{ noise: {} }, { edges: {} }, { facing: [1, 1, 0] }] }, { or: [{ dots: {} }, { and: [{ bricks: {} }, { checker: {} }] }], invert: true }, { noise: {}, power: 3 }, 0.35,
    { noise: { type: "ridged", warp: 0.5 } }, { noise: { type: "billow" }, coverage: 0.4 }, { noise: { size: 0.02, stretch: 20 } }, { noise: { size: 0.03, stretch: 8, along: [1, 2, 0.5], type: "ridged", warp: 0.4 } }, { noise: { size: 0.1, stretch: 0.2, along: "x" } },
    // Un producto que se queda en 0 a la primera, a la segunda o nunca, y dentro de otros
    { and: [{ spot: { at: [0.1, -0.15, 0.1], radius: 0.2 } }, { noise: { size: 0.03 } }, { cells: { size: 0.05 } }] }, { or: [{ and: [{ facing: "+x" }, { and: [{ spot: { at: [0.2, 0, 0.1], radius: 0.15 } }, "checker"] }, { noise: {} }] }, { and: [{ facing: "-y" }, { dots: { size: 0.05 } }] }], levels: [0.1, 0.7] },
    { bricks: { mode: "random" } }, { rings: { profile: "wood" } },
    { cells: { mode: "dots", size: 0.05, radius: 0.35, vary: 0.6, seed: 4 } }, { cells: { mode: "dots", size: 0.06, jitter: 0, soft: 1 } },
    { weave: { size: 0.03 } }, { weave: { size: 0.03, mode: "twill" } }, { weave: { size: 0.03, mode: "basket" } }, { weave: { size: 0.03, mode: "knit" } }, { weave: { size: 0.02, mode: "slub" }, coverage: 0.4 },
    // Cuentas: todas las instrucciones, campos dentro, una dentro de otra y con ajustes por encima
    { formula: "r = length(x, z); a = atan2(z, x); smoothstep(0.02, 0, abs(r - 0.12 - 0.05 * sin(5 * a))) + 0.3 * fract(r * 20)" },
    { formula: "c = floor(x * 20); d = floor(z / 0.05); g = random(c, d, 7); g < 0.3 ? 0.2 : g > 0.7 || ny > 0.9 ? 1 : mix(0.4, 0.8, g)" },
    { formula: "n = noise(x * 9, y * 9 + 0.3, z * 9); clamp(0.5 + n * 0.5, 0.2, 0.9) ** 2 % 0.31 * 3", power: 0.7 },
    { formula: "u = a * b; min(u + b, 1 - a) + max(u, 0.2) * bz - by * 0.1", with: { a: { noise: { size: 0.05 } }, b: { cells: { size: 0.06 } } } },
    { formula: "k = m + 0.1; k * m + abs(nx) * 0.3", with: { m: { and: [{ formula: "q = abs(z) * 3; q * q + s", with: { s: { stripes: { size: 0.05 } } } }, { gradient: {} }] } }, coverage: 0.5 },
    { formula: "e = exp(-20 * x * x); s = sqrt(abs(z)); t = tan(x) + asin(z) - acos(y) + atan(z * 4); sign(t) * 0.1 + log(1 + e) * s + (x / 0 + x % 0) + step(0.1, z) * 0.2 + (round(x * 9) == 0 && !(z > 0.2) ? 0.3 : ceil(x) * 0.05)" },
  ]
  // Las mismas recetas con el material cortado en piezas, y una rampa de color
  const cuts: any[] = [undefined, "object", { by: "parts", vary: 0.3 }, { by: "tiles", size: [0.2, 0.07], gap: 0.004, tilt: 0.02 }, { by: "tiles", size: [0.15, 0.1], gap: 0.006, vary: 0.1, colors: ["#aa2222", "#22aa44", "#2244aa"] }, { by: "object", colors: ["#eeccaa", "#224466"] }]
  const ops: any[] = []
  masks.forEach((mask, i) => {
    ops.push({ op: "mesh.box", name: `o${i}`, size: [0.4, 0.3, 0.5], at: [i * 0.7, 0, 0.25] }, { op: "mesh.bevel", target: `o${i}`, width: 0.03, segments: 2 })
    const pieces = cuts[i % cuts.length], color = i % 3 === 1 ? ["#dd8833", "#112233", "#88aa44"] : "#dd8833"
    ops.push({ op: "material.create", name: `m${i}`, color: "#336699", roughness: 0.4, ...(pieces ? { pieces } : {}), layers: [{ name: "a", set: { color, roughness: 0.9, metallic: 1, height: 0.002, coat: 1, ...(i % 4 === 2 ? { emissive: ["#000000", "#ff5511", "#ffeeaa"], emissiveStrength: 0.8 } : {}) }, mask, amount: 0.9 }] }, { op: "material.assign", target: `o${i}`, material: `m${i}` })
  })
  const k = fresh()
  const r: any = k.do({ ops })
  assert.ok(r.ok, JSON.stringify(r.error))
  const st = k.doc.state
  const { scene } = packScene(st, { width: 16, height: 16 })
  const points: any[] = [], want: number[][] = []
  const out = new Float64Array(SURF_SIZE), g = new Float64Array(3)
  scene.objects.forEach((o, i) => {
    const obj = st.objects.get(o.id)!
    const s = surfaceSamples(trianglesOf(obj.mesh!, obj.smooth), 80, i + 1)
    const tex = compileTexture(o.prep)
    for (let j = 0; j < s.count; j++) {
      const v = Float32Array.from([s.p[j * 3], s.p[j * 3 + 1], s.p[j * 3 + 2], s.n[j * 3], s.n[j * 3 + 1], s.n[j * 3 + 2]])
      // Uno de cada cuatro como lo ve un rebote, y uno de cada tres desde lejos (píxeles de 3 cm)
      const lod = (j % 4 === 3 ? 1 : 0) as 0 | 1, foot = Math.fround(j % 3 === 2 ? 0.03 : 0)
      points.push({ obj: i, slot: s.slot[j], p: [v[0], v[1], v[2]], n: [v[3], v[4], v[5]], tri: s.tri[j], lod, foot })
      setFootprint(foot)
      tex.surface(s.slot[j], v[0], v[1], v[2], v[3], v[4], v[5], s.tri[j], lod, out)
      tex.heightGradient(s.slot[j], v[0], v[1], v[2], v[3], v[4], v[5], s.tri[j], Math.fround(1e-3), g)
      want.push([...out.subarray(0, 12), out[SURF.COAT], g[0], g[1], g[2]])
    }
  })
  setFootprint(0)
  const got = await GpuTracer.probe(gpu!, scene, points)
  const bad = new Map<string, number>()
  for (let i = 0; i < points.length; i++)
    for (let c = 0; c < 16; c++) if (Math.abs(got[i * 16 + c] - want[i][c]) > (c < 13 ? 0.01 : 0.03)) {
      const id = JSON.stringify(masks[Number(scene.objects[points[i].obj].id.slice(1))])
      bad.set(id, (bad.get(id) ?? 0) + 1)
    }
  // En los bordes duros (un ladrillo, una franja) un punto justo en la línea puede caer a cada lado: se admite alguno
  for (const [id, n] of bad) assert.ok(n <= 6, `${id}: ${n} valores distintos`)
})

test("GPU: horno blanco y luz puntual dan el valor de la fórmula", { skip }, async () => {
  for (const [metallic, roughness, color, want] of [[0, 1, 0.906, 0.8], [1, 0.6, 1, 1], [0, 0.3, 0.906, 0.81]]) {
    const scene = build(
      [{ op: "mesh.sphere", name: "bola", radius: 0.5, kind: "ico", subdivisions: 3, smooth: 180 }, { op: "material.create", name: "m", color: [color, color, color], metallic, roughness }, { op: "material.assign", target: "bola", material: "m" }],
      (s) => ({ ...s, scene: { ...s.scene, environment: white, floor: "none" } }),
      { width: 24, height: 24, view: "front" },
    )
    const f = await onGpu(scene, 64)
    let sum = 0
    for (let y = 8; y < 16; y++) for (let x = 8; x < 16; x++) {
      assert.equal(f.alpha[y * 24 + x], 64)
      sum += L(f, y * 24 + x, 64)
    }
    assert.ok(Math.abs(sum / 64 - want) < 0.03, `metal ${metallic}, rugosidad ${roughness}: ${sum / 64}`)
  }
  const lamp = build(
    [{ op: "mesh.box", name: "suelo", size: [4, 0.1, 4], at: [0, 0.05, 0] }, { op: "material.create", name: "m", color: [0.735, 0.735, 0.735], roughness: 1 }, { op: "material.assign", target: "suelo", material: "m" }],
    (s) => {
      const objects = new Map(s.objects), at: [number, number, number] = [0, -2, 0]
      objects.set("luz", { ...s.objects.get("suelo")!, id: "luz", name: "luz", kind: "light", mesh: undefined, materials: [], t: at, r: aimEuler(at, [0, 0, 0]), light: { ...DEFAULT_LIGHT, type: "point", power: 100, radius: 0 } })
      return { ...s, objects, scene: { ...s.scene, environment: { ...white, strength: 0 }, floor: "none" } }
    },
    { width: 25, height: 25, view: "front" },
  )
  const got = L(await onGpu(lamp, 32), 12 * 25 + 12, 32)
  assert.ok(Math.abs(got - 0.3166) < 0.02, `radiancia ${got}`)
})

/** Una escena pequeña con de todo: metal, vidrio, textura con relieve, emisión, transparencia, luces y suelo de sombras. */
const mixed = (): any[] => [
  { op: "mesh.sphere", name: "metal", radius: 0.3, at: [-0.7, 0, 0.3], smooth: 180 },
  { op: "mesh.sphere", name: "vidrio", radius: 0.28, at: [0, -0.35, 0.28], smooth: 180 },
  { op: "mesh.box", name: "madera", size: 0.5, at: [0.75, 0.1, 0.25], rotate: [0, 0, 25] },
  { op: "mesh.bevel", target: "madera", width: 0.03, segments: 2 },
  { op: "mesh.box", name: "lampara", size: [0.3, 0.3, 0.06], at: [0, 0.5, 0.8] },
  { op: "mesh.plane", name: "hoja", size: [0.4, 0.4], at: [-0.1, 0.45, 0.35], rotate: [70, 0, 20] },
  { op: "material.create", name: "oro", preset: "gold" }, { op: "material.assign", target: "metal", material: "oro" },
  { op: "material.create", name: "cristal", preset: "glass" }, { op: "material.assign", target: "vidrio", material: "cristal" },
  { op: "material.create", name: "roble", preset: "wood" }, { op: "material.assign", target: "madera", material: "roble" },
  { op: "material.create", name: "luz", color: "#ffffff", emissive: "#ffcc88", emissiveStrength: 3 }, { op: "material.assign", target: "lampara", material: "luz" },
  { op: "material.create", name: "gasa", color: "#dd3355", opacity: 0.5 }, { op: "material.assign", target: "hoja", material: "gasa" },
  { op: "light.create", name: "foco", type: "spot", at: [1.5, -2, 2.5], lookAt: [0, 0, 0.2], power: 120, radius: 0.1 },
  { op: "light.create", name: "panel", type: "area", at: [-2, -1, 1.5], lookAt: [0, 0, 0.3], power: 60, size: [1, 1] },
]

test("GPU: converge a la misma imagen que la CPU en una escena con de todo", { skip }, async () => {
  const scene = build(mixed(), (s) => s, { width: 96, height: 64 })
  const cpu = onCpu(scene, 192), card = await onGpu(scene, 1024)
  const e = blockError(cpu, card, 192, 1024, 8)
  assert.ok(e.mean < 0.02, `diferencia media por bloques ${e.mean} (peor ${e.worst})`)
  let ids = 0, depth = 0, n = 0
  for (let i = 0; i < 96 * 64; i++) {
    if (cpu.objId[i] !== card.objId[i]) ids++
    // Solo lo mate: en un espejo la profundidad es la del reflejo, y un rayo rasante al suelo llega a cientos de metros
    if (["madera", "lampara"].includes(scene.objects[cpu.objId[i] - 1]?.id) && cpu.alpha[i] === 192 && card.alpha[i] === 1024) {
      depth += Math.abs(cpu.depth[i] / 192 - card.depth[i] / 1024)
      n++
    }
  }
  assert.ok(ids < 96 * 64 * 0.01, `${ids} píxeles con otro objeto`)
  assert.ok(n > 100 && depth / n < 0.003, `profundidad ${depth / n}`)
  // El suelo invisible: la misma sombra
  let a = 0, b = 0
  for (let i = 0; i < 96 * 64; i++) {
    const g = i * 3 + 1
    a += cpu.shadowDen[g] > 0 ? 1 - cpu.shadowNum[g] / cpu.shadowDen[g] : 0
    b += card.shadowDen[g] > 0 ? 1 - card.shadowNum[g] / card.shadowDen[g] : 0
  }
  assert.ok(a > 5 && Math.abs(a - b) / a < 0.05, `sombra del suelo ${a} y ${b}`)
})

/** Una tanda de muestras con el reparto que se diga, en los trozos que se diga. */
async function inBunches(scene: PackedScene, split: number, stops: number[]): Promise<Film> {
  const t = await GpuTracer.create(gpu!, scene, split)
  try {
    let from = 0
    for (const to of stops) { await t.trace(from, to); from = to }
    const film = createFilm(scene.width, scene.height)
    await t.read(film)
    return film
  } finally {
    t.dispose()
  }
}

test("GPU: el canto de algo que brilla mucho sale igual de suave que en la CPU", { skip }, async () => {
  const scene = build(
    [{ op: "mesh.box", name: "placa", size: [1, 0.1, 4], at: [0, 0, 0] }, { op: "material.create", name: "m", color: "#000000", emissive: "#ffffff", emissiveStrength: 100 }, { op: "material.assign", target: "placa", material: "m" }],
    (s) => ({ ...s, scene: { ...s.scene, environment: { ...white, strength: 0 }, floor: "none" } }), { width: 15, height: 15, view: "front" },
  ), film = await onGpu(scene, 256), row = [4, 5, 6, 7, 8, 9, 10].map((x) => L(film, 7 * 15 + x, 256) / 100)
  for (const [i, want] of [0, 0.0908, 0.9092, 1, 0.9092, 0.0908, 0].entries()) assert.ok(Math.abs(row[i] - want) < 0.012, row.map((x) => x.toFixed(3)).join(" "))
})

test("GPU: la cola pasa una vez, y solo una, por cada píxel, sea cual sea el tamaño y el reparto", { skip }, async () => {
  // Una pared que llena la imagen: cada muestra de cada píxel suma uno a la cobertura
  for (const [width, height] of [[101, 67], [8, 4], [33, 130]]) {
    const scene = build([{ op: "mesh.box", name: "pared", size: [40, 1, 40], at: [0, 5, 0] }, { op: "camera.create", name: "c", at: [0, -5, 0], lookAt: [0, 0, 0] }], (s) => s, { width, height, camera: "c" })
    for (const [split, stops] of [[1, [5]], [8, [1, 2, 4, 8, 24]], [4, [3, 11, 12]]] as const) {
      const film = await inBunches(scene, split, [...stops]), want = stops.at(-1)!
      const wrong = film.alpha.reduce((n, a) => n + (a === want ? 0 : 1), 0)
      assert.equal(wrong, 0, `${width}×${height}, de ${split} en ${split}: ${wrong} píxeles no llevan ${want} muestras`)
    }
  }
})

test("GPU: sacar varios caminos del mismo punto da la misma imagen, y con desenfoque también", { skip }, async () => {
  const layered = [{ op: "layer.add", material: "roble", name: "pecas", mask: { cells: { size: 0.05 }, levels: [0.4, 0.6] }, set: { color: "#203040", height: 0.002 } }]
  for (const camera of [undefined, { op: "camera.create", name: "c", at: [0.2, -3, 1], lookAt: [0, 0, 0.25], fstop: 0.7, focus: "vidrio" }]) {
    const scene = build([...mixed(), ...layered, ...(camera ? [camera] : [])], (s) => s, { width: 96, height: 64, ...(camera ? { camera: "c" } : {}) })
    const one = await inBunches(scene, 1, [1024]), eight = await inBunches(scene, 8, [1024]), e = blockError(one, eight, 1024, 1024, 8)
    assert.ok(e.mean < 0.02, `diferencia media por bloques ${e.mean} (peor ${e.worst})`)
  }
})

test("cuántas muestras salen de cada punto: más cuantas más se pidan, y ninguna repetida si algo se mueve", () => {
  const at = (lensR: number, motion?: object) => ({ camera: { lensR }, ...(motion ? { motion } : {}) }) as unknown as PackedScene
  assert.deepEqual([8, 32, 64, 128, 512].map((n) => splitFor(at(0), n)), [1, 2, 4, 8, 8])
  assert.deepEqual([8, 32, 64, 128, 512].map((n) => splitFor(at(0.01), n)), [1, 2, 4, 4, 4])
  assert.equal(splitFor(at(0, {}), 512), 1)
})

test("GPU: el filtro neuronal acerca la imagen a la buena y no toca lo que ya está limpio", { skip }, async () => {
  const W = 360, H = 252, N = W * H
  const scene = build(mixed(), (s) => s, { width: W, height: H })
  const t = await GpuTracer.create(gpu!, scene)
  try {
    const rough = createFilm(W, H), good = createFilm(W, H)
    // Con ocho muestras: desde que la luz directa se elige por lo que da en cada punto (aim.ts), traen el ruido que antes tenían dieciséis
    await t.trace(0, 8)
    await t.read(rough)
    const clean = await denoiseGpu(gpu!, t.film, W, H, 8, false), shade = await denoiseGpu(gpu!, t.film, W, H, 8, false, "shade")
    await t.trace(8, 512)
    await t.read(good)
    const lum = (v: ArrayLike<number>, i: number) => 0.2126 * v[i * 3] + 0.7152 * v[i * 3 + 1] + 0.0722 * v[i * 3 + 2]
    let before = 0, now = 0, energy = 0, total = 0, floor0 = 0, floor1 = 0
    for (let i = 0; i < N; i++) {
      const ref = L(good, i, 512)
      energy += lum(clean, i)
      total += ref
      for (let g = i * 3; g < i * 3 + 3; g++) if (good.shadowDen[g] > 0 && rough.shadowDen[g] > 0 && !good.alpha[i]) {
        const r = good.shadowNum[g] / good.shadowDen[g]
        floor0 += (rough.shadowNum[g] / rough.shadowDen[g] - r) ** 2
        floor1 += (shade[g] - r) ** 2
      }
      // El vidrio enfoca la luz de la lámpara: con tan pocas muestras aún no ha salido, y eso no lo arregla ningún filtro
      if (scene.objects[good.objId[i] - 1]?.id === "vidrio") continue
      // Error en escala perceptual (raíz), para que no manden las luces altas
      before += (Math.sqrt(L(rough, i, 8)) - Math.sqrt(ref)) ** 2
      now += (Math.sqrt(Math.max(0, lum(clean, i))) - Math.sqrt(ref)) ** 2
    }
    assert.ok(now < before / 3, `error cuadrático: ${before} con ruido, ${now} filtrada`)
    assert.ok(floor1 < floor0 / 5, `sombra del suelo: ${floor0} con ruido, ${floor1} filtrada`)
    assert.ok(Math.abs(energy / total - 1) < 0.04, `energía ${energy / total}`)
    const same = await denoiseGpu(gpu!, t.film, W, H, 512, true)
    let diff = 0
    for (let i = 0; i < N; i++) diff += Math.abs(Math.sqrt(Math.max(0, lum(same, i))) - Math.sqrt(L(good, i, 512)))
    assert.ok(diff / N < 0.01, `cambio medio en la imagen limpia ${diff / N}`)
  } finally {
    t.dispose()
  }
})

test("GPU: cada capa de la red es la convolución de siempre, a cualquier tamaño, ampliando y reduciendo", { skip }, async () => {
  const d = gpu!.device, U = gpu!.usage, module = d.createShaderModule({ code: `alias V = vec4f;\nalias M = mat4x4f;\n${layerShader()}` }), pipe = await d.createComputePipelineAsync({ layout: "auto", compute: { module, entryPoint: "layer" } })
  let s = 7
  const rnd = (n: number) => Float32Array.from({ length: n }, () => (((s = (Math.imul(s, 1103515245) + 12345) | 0) >>> 16) & 1023) / 512 - 1)
  const up = (a: ArrayBufferView, usage = U.STORAGE) => { const b = d.createBuffer({ size: Math.max(16, a.byteLength), usage: usage | U.COPY_DST }); d.queue.writeBuffer(b, 0, a); return b }
  for (const [w, h, a4, b4, o4, mode] of [[16, 12, 2, 0, 3, 0], [6, 10, 1, 2, 2, 0], [10, 6, 2, 1, 1, 1], [36, 34, 2, 1, 2, 1], [6, 2, 2, 0, 2, 2], [34, 40, 1, 0, 1, 2], [1, 3, 1, 0, 1, 0]]) {
    const big = (mode & 1) === 1, aw = big ? w / 2 : w, ah = big ? h / 2 : h, A = rnd(aw * ah * a4 * 4), B = rnd(Math.max(1, w * h * b4) * 4), n = a4 + b4, W = rnd(o4 * 4 * n * 4 * 9), bias = rnd(o4 * 4)
    // Lo que tiene que dar, píxel a píxel y canal a canal
    const full = new Float64Array(w * h * o4 * 4), read = (i: number, x: number, y: number) => (x < 0 || y < 0 || x >= w || y >= h ? 0 : i < a4 * 4 ? A[((i >> 2) * ah + (big ? y >> 1 : y)) * aw * 4 + (big ? x >> 1 : x) * 4 + (i & 3)] : B[(((i >> 2) - a4) * h + y) * w * 4 + x * 4 + (i & 3)])
    for (let o = 0; o < o4 * 4; o++) for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      let v = bias[o]
      for (let i = 0; i < n * 4; i++) for (let k = 0; k < 9; k++) v += W[(o * n * 4 + i) * 9 + k] * read(i, x + (k % 3) - 1, y + Math.floor(k / 3) - 1)
      full[((o >> 2) * h + y) * w * 4 + x * 4 + (o & 3)] = Math.max(0, v)
    }
    const pool = mode >> 1, ow = w >> pool, oh = h >> pool, want = pool ? Float64Array.from({ length: ow * oh * o4 * 4 }, (_, q) => { const c = q & 3, p = q >> 2, x = p % ow, y = Math.floor(p / ow) % oh, o = Math.floor(p / ow / oh); return Math.max(...[0, 1].flatMap((dy) => [0, 1].map((dx) => full[(o * h + 2 * y + dy) * w * 4 + (2 * x + dx) * 4 + c]))) }) : full
    // Los pesos, como los lee el sombreador
    const per = big ? 16 : 9, K = new Float32Array(o4 * (per * a4 + 9 * b4) * 16)
    for (let o = 0; o < o4 * 4; o++) for (let i = 0; i < n * 4; i++) {
      const g = i >> 2, first = g < a4, at = (o >> 2) * (per * a4 + 9 * b4) + (first ? g * per : a4 * per + (g - a4) * 9), of = (k: number) => W[(o * n * 4 + i) * 9 + k], put = (k: number, v: number) => (K[(at + k) * 16 + (i & 3) * 4 + (o & 3)] = v)
      if (first && big) MERGED.forEach((spots, out) => spots.forEach((ks, f) => put(out * 4 + f, ks.reduce((v, k) => v + of(k), 0))))
      else for (let k = 0; k < 9; k++) put(k, of(k))
    }
    const O = d.createBuffer({ size: Math.max(16, want.length * 4), usage: U.STORAGE | U.COPY_SRC }), out = d.createBuffer({ size: O.size, usage: U.COPY_DST | U.MAP_READ })
    const buffers = [up(new Uint32Array([w, h, a4, b4, o4, mode, 0, 0]), U.UNIFORM), up(A), up(B), up(K), up(bias), O], e = d.createCommandEncoder(), p = e.beginComputePass()
    p.setPipeline(pipe)
    p.setBindGroup(0, d.createBindGroup({ layout: pipe.getBindGroupLayout(0), entries: buffers.map((buffer, binding) => ({ binding, resource: { buffer } })) }))
    p.dispatchWorkgroups(Math.ceil(w / REACH), Math.ceil(h / REACH), o4)
    p.end()
    e.copyBufferToBuffer(O, 0, out, 0, O.size)
    d.queue.submit([e.finish()])
    await out.mapAsync(gpu!.mapRead)
    const got = new Float32Array(out.getMappedRange().slice(0)), worst = want.reduce((m, v, i) => Math.max(m, Math.abs(v - got[i])), 0)
    out.unmap()
    assert.ok(worst < 1e-4 * Math.sqrt(n * 36), `${w}×${h}, modo ${mode}: se aparta ${worst}`)
    for (const b of [...buffers, out]) b.destroy()
  }
  assert.equal(gpu!.error, null)
})

test("GPU: la acción render la usa, lo dice, y si falla sigue con el procesador", { skip }, async () => {
  const k = fresh()
  k.do({ ops: [{ op: "mesh.sphere", name: "bola", radius: 0.5, at: [0, 0, 0.5] }] })
  const r = await k.render({ width: 128, samples: 16, device: "gpu" })
  assert.equal(r.status, "done")
  assert.equal(r.info.samples.done, 16)
  assert.ok(!/procesador/.test(r.info.device), r.info.device)
  const cpu = await k.render({ width: 128, samples: 8, device: "cpu" })
  assert.ok(/procesador/.test(cpu.info.device), cpu.info.device)
  await assert.rejects(() => k.render({ device: "tpu" }), (e: any) => e.code === "bad_params")
  await k.close()
  // Una escena que la tarjeta no puede con ella: se avisa y el trabajo sale igual, salvo que se haya pedido la tarjeta a propósito
  const small = gpu!.maxBuffer
  const packed = packScene(k.doc.state, { width: 32, height: 32, shared: true }).scene
  const renderer = createRenderer()
  gpu!.maxBuffer = 64
  try {
    const shoot = (device: "auto" | "gpu") => renderer.start(packed, { samples: 2, maxSeconds: 0, denoise: false, device, develop: { exposure: 0, tone: "neutral", background: "#000000", floor: false } }).done, o = await shoot("auto")
    assert.equal(o.status, "done")
    assert.equal(o.device.kind, "cpu")
    assert.ok(o.warnings.some((w) => /no puede con esta escena/.test(w)), o.warnings.join())
    const no = await shoot("gpu")
    assert.equal(no.status, "failed")
    assert.match(no.error ?? "", /no cabe en la tarjeta/)
  } finally {
    gpu!.maxBuffer = small
    await renderer.close()
  }
})

test("GPU: la luz que pasea por dentro de la piel tampoco se pierde en lo que lleve dentro", { skip }, async () => {
  const scene = build([
    { op: "mesh.sphere", name: "bola", radius: 0.5, segments: 48, smooth: 180 }, { op: "material.create", name: "piel", color: "#e7bc7f", roughness: 1, specular: 0, subsurface: 1, subsurfaceRadius: 0.1 }, { op: "material.assign", target: "bola", material: "piel" },
    { op: "mesh.sphere", name: "hueso", radius: 0.47, segments: 32 }, { op: "material.create", name: "negro", color: "#101010" }, { op: "material.assign", target: "hueso", material: "negro" },
    // Y una pieza de la misma piel encajada en ella: la luz pasa de una a otra
    { op: "mesh.sphere", name: "bulto", radius: 0.2, segments: 32, at: [0.1, -0.45, 0.1], smooth: 180, material: "piel" },
  ], (s) => ({ ...s, scene: { ...s.scene, environment: white, floor: "none" } }), { width: 32, height: 32, view: "front" })
  const a = onCpu(scene, 128), b = await onGpu(scene, 128), { mean } = blockError(a, b, 128, 128, 8)
  assert.ok(mean < 0.03, `CPU y GPU se separan un ${(mean * 100).toFixed(1)} %`)
})

test("pedir la tarjeta a propósito cuando no la hay es un error, no un render de media hora con el procesador", () => {
  const code = `import { Kulture } from ${JSON.stringify(new URL("../src/engine.ts", import.meta.url).href)}
const k = new Kulture(${JSON.stringify(mkdtempSync(join(tmpdir(), "kulture-sin-")))}); k.do({ ops: [{ op: "mesh.box", name: "caja" }] })
const say = async (device) => { try { const r = await k.render({ width: 32, samples: 1, device, wait: true }); return r.status } catch (e) { return e.code + " " + e.details?.path } }
console.log(JSON.stringify([await say("gpu"), await say("auto")])); await k.close()`
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", code], { encoding: "utf8", env: { ...process.env, KULTURE_GPU: "off" } })
  assert.deepEqual(JSON.parse(r.stdout.trim() || JSON.stringify(r.stderr)), ["unsupported device", "done"])
})
