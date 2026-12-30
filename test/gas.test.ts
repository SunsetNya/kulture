// Humo y fuego simulados: que las paredes paren el aire, que lo caliente suba, que lo guardado se abra igual, que su luz sea la de la fórmula y salga lo mismo
// en los dos trazadores, y que la orden, el visor, el archivo y la hoja de fotogramas lo lleven entero.

import { after, test } from "node:test"
import assert from "./asegura.ts"
import { mkdtempSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Kulture } from "../src/engine.ts"
import { DEFAULT_CAMERA, DEFAULT_LIGHT } from "../src/core/scene.ts"
import type { Obj, State } from "../src/core/doc.ts"
import { stateAtTime, timeLength } from "../src/core/time.ts"
import { filmOf } from "../src/core/film.ts"
import { type GasFilm, GasReel, between, filmEnd, frameOf, gasAt, lapped, packedFilm, unpackedFilm } from "../src/gas/film.ts"
import { rampOf } from "../src/gas/glow.ts"
import { GAS } from "../src/gas/looks.ts"
import { smallFilm } from "../src/gas/small.ts"
import { type Body, Solids } from "../src/gas/solids.ts"
import { closeGpu, gpuUnavailableReason, openGpu } from "../src/gpu/device.ts"
import { FULL, type GasJob, burnGas } from "../src/gpu/gas.ts"
import { GpuTracer } from "../src/gpu/tracer.ts"
import { readImage } from "../src/io/image.ts"
import { FIRE, hazeFire, hazeSeed } from "../src/render/haze.ts"
import { makeContext, traceTile } from "../src/render/integrator.ts"
import { packLights, sampleLight } from "../src/render/lights.ts"
import { createFilm } from "../src/render/post.ts"
import { packScene } from "../src/render/scene.ts"
import { type Film, LS, LS_SIZE } from "../src/render/types.ts"
import { joinTiles, readSheetAsk } from "../src/video/sheet.ts"
import { bakeVolume } from "../src/volume/recipe.ts"

const gpu = await openGpu(), skip = gpu ? false : `sin tarjeta gráfica: ${gpuUnavailableReason()}`, engines: Kulture[] = []
const fresh = (): Kulture => { const k = new Kulture(mkdtempSync(join(tmpdir(), "kulture-"))); engines.push(k); return k }
after(async () => { for (const k of engines) await k.close(); await closeGpu() })
const ok = (r: any): any => { assert.ok(r.ok, JSON.stringify(r.error)); return r }
const near = (a: number, b: number, eps: number, what = ""): void => assert.ok(Math.abs(a - b) <= eps, `${what}: ${a} ≠ ${b} (±${eps})`)
/** Una caja cerrada, con las caras hacia fuera. */
const block = (c: number[], s: number[], more: Partial<Body> = {}): Body => ({ P: Float32Array.from({ length: 24 }, (_, i) => { const v = Math.floor(i / 3), a = i % 3; return c[a] + ((v >> a) & 1 ? 0.5 : -0.5) * s[a] }), tris: Uint32Array.from([0, 2, 3, 0, 3, 1, 4, 5, 7, 4, 7, 6, 0, 1, 5, 0, 5, 4, 2, 6, 7, 2, 7, 3, 0, 4, 6, 0, 6, 2, 1, 3, 7, 1, 7, 5]), blocks: true, ...more })
const INSIDE = 8

// ------------------------------------------------------------------ sin tarjeta

test("lo sólido: dentro de una caja está cerrado, fuera no, y una lámina sin grosor también para el aire", () => {
  const n: [number, number, number] = [16, 16, 16], h = 0.1, lo: [number, number, number] = [-0.8, -0.8, 0], at = (c: Uint32Array, x: number, y: number, z: number): number => c[(x + 16 * (y + 16 * z)) * 4 + 3]
  const c = new Solids([block([0, 0, 0.8], [0.4, 0.4, 0.4])], { n, h, lo }).at(0)!
  let inside = 0
  for (let i = 3; i < c.length; i += 4) if (c[i] & INSIDE) inside++
  assert.equal(inside, 64, "cuatro celdas de lado")
  assert.ok(at(c, 8, 8, 8) & INSIDE && !(at(c, 2, 8, 8) & INSIDE))
  assert.equal(at(c, 10, 8, 8) & 1, 1, "la cara por la que se sale de la caja")
  // Una lámina abierta, torcida: por cada columna hay una celda cerrada, y no más de dos
  const sheet: Body = { P: Float32Array.from([-2, -2, 0.7, 2, -2, 0.9, 2, 2, 0.85, -2, 2, 0.75]), tris: Uint32Array.from([0, 1, 2, 0, 2, 3]), blocks: true }, s = new Solids([sheet], { n, h, lo }).at(0)!
  for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) { let k = 0; for (let z = 0; z < 16; z++) if (at(s, x, y, z) & INSIDE) k++; assert.ok(k >= 1 && k <= 2, `columna ${x}, ${y}: ${k}`) }
  // Y no estropea lo de dentro de una caja que haya en las mismas columnas
  const both = new Solids([sheet, block([0, 0, 0.3], [0.4, 0.4, 0.4])], { n, h, lo }).at(0)!
  assert.ok(at(both, 8, 8, 3) & INSIDE, "la caja sigue llena")
})

test("lo sólido que se mueve lleva su velocidad, y lo que arde tiene su piel alrededor", () => {
  const n: [number, number, number] = [16, 16, 16], h = 0.1, lo: [number, number, number] = [-0.8, -0.8, 0], poses = [0, 0.05, 0.1].map((x) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, 0, 0, 1]) as Body["poses"]
  const s = new Solids([block([0, 0, 0.8], [0.4, 0.4, 0.4], { poses: poses!, emits: 3 })], { n, h, lo }, 0.1), a = s.at(0)!, speed = new Float32Array(a.buffer)
  assert.equal(speed[(8 + 16 * (8 + 16 * 8)) * 4], 0, "en el primero, quieta")
  const b = s.at(1)!
  near(speed[(8 + 16 * (8 + 16 * 8)) * 4], 0.5, 1e-4, "0,05 m en 0,1 s")
  near(speed[(8 + 16 * (8 + 16 * 8)) * 4 + 1], 0, 1e-6, "de lado, nada")
  assert.equal(s.at(1), null, "el mismo fotograma no se repite")
  const skin = b[(5 + 16 * (8 + 16 * 8)) * 4 + 3], far = b[(1 + 16 * (8 + 16 * 8)) * 4 + 3]
  assert.equal((skin >> 4) & 63, 3, "pegada a ella, su número")
  assert.ok(skin >>> 16 > 0 && far >>> 16 === 0)
})

/** Una película hecha a mano: `fill` dice el humo (0 a 255, en raíz) y el calor (en centésimas) de cada celda. */
async function reel(cells: [number, number, number], frames: number, fill: (f: number, x: number, y: number, z: number) => [number, number], more: Partial<GasFilm> = {}): Promise<GasFilm> {
  const r = new GasReel(cells), [nx, ny, nz] = cells
  for (let f = 0; f < frames; f++) { const raw = new Uint8Array(nx * ny * nz * 2); for (let z = 0, i = 0; z < nz; z++) for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++, i += 2) [raw[i], raw[i + 1]] = fill(f, x, y, z); r.add(raw) }
  return { start: 1, fps: 10, loop: false, cells, deep: 1, span: 1, best: 0, ...(await r.done()), ...more }
}

test("una película de humo: guarda solo lo que hay, se abre igual y entre dos fotogramas va a medio camino", async () => {
  const film = await reel([16, 16, 16], 4, (f, x, y, z) => (f === 3 ? [0, 0] : x >= 4 && x < 8 && y >= 5 && y < 9 && z >= 2 && z < 6 ? [f === 0 ? 100 : 200, f === 1 ? 90 : 0] : [2, 5]))
  assert.deepEqual([film.frames[0].lo, film.frames[0].n], [[3, 4, 1], [6, 6, 6]], "su sitio y una celda más por lado")
  assert.deepEqual(film.frames.map((f) => f.hot), [false, true, false, false])
  assert.equal(film.frames[3].bytes, 0, "uno vacío no ocupa")
  const g = frameOf(film, 1), i = 2 + 6 * (2 + 6 * 2)
  assert.deepEqual([g.smoke[i], g.heat![i], g.smoke[0], g.heat![0]], [200, 90, 0, 0])
  // De 100² a 200², la mitad del humo: la raíz de la media de los cuadrados
  near(gasAt(film, 1.05).smoke[i], Math.sqrt((100 ** 2 + 200 ** 2) / 2), 1, "a medio camino")
  near(gasAt(film, 1.05).heat![i], 45, 1, "y el calor")
  assert.equal(between(film, 0.9), null, "antes de empezar, nada")
  assert.ok(between(film, 1.3 + 0.004), "el último aún se ve")
  assert.equal(between(film, 1.5), null, "y después, nada")
  near(filmEnd(film), 1.3, 1e-9)
  const loop = { ...film, loop: true }
  assert.deepEqual(between(loop, 1.35), { i: 3, j: 0, w: between(loop, 1.35)!.w }, "del último al primero")
  near(lapped(loop, 1.85), 1.05, 1e-9, "dos vueltas después es el mismo momento")
  // Por el camino de un archivo de texto
  const back = unpackedFilm(JSON.parse(JSON.stringify(packedFilm(film))))!
  assert.deepEqual(Array.from(frameOf(back, 1).smoke), Array.from(g.smoke))
  for (const [k, v] of [["best", 9], ["frames", []], ["cells", [4, 4]], ["data", "AAAA"]] as const) assert.equal(unpackedFilm({ ...(packedFilm(film) as object), [k]: v }), null, `con ${k} estropeado`)
})

/** Un documento con esa película dentro, en una caja de un metro. */
function withFilm(k: Kulture, film: GasFilm, more: object = {}): State {
  const o: Obj = { id: "gas", name: "gas", kind: "volume", parent: null, t: [0, 0, 0], r: [0, 0, 0], s: [1, 1, 1], visible: true, modifiers: [], materials: [], smooth: 30, tags: [], by: "", rev: 1, meshRev: 1, volume: { shape: "gas", size: [1, 1, 1], opacity: 0.5, color: "#808080", forward: 0, billow: 0, grain: 1, soft: 1, seed: 1, cells: film.cells[0], glow: { color: "#ff8000", edge: "#ff0000", strength: 5, reach: 1 }, film, ...more } }
  return { ...k.doc.state, objects: new Map([...k.doc.state.objects, ["gas", o]]) }
}

test("la luz de lo que arde es la de la fórmula: la de su calor por lo que se cruza, y con humo delante, menos", async () => {
  const k = fresh(), film = await reel([16, 16, 16], 1, () => [0, 85]), state = withFilm(k, film), H = packScene(state, { width: 4, height: 4 }).scene.haze!, ramp = rampOf(state.objects.get("gas")!.volume!), s = (0.85 / 2.55) * 63, i = Math.floor(s), glow = ramp[i * 3] * (1 - s + i) + ramp[i * 3 + 3] * (s - i)
  assert.ok(glow > 1, "algo brilla")
  hazeSeed(1, 1, 0)
  assert.ok(hazeFire(H, 0, -5, 0.5, 0, 1, 0, 100))
  near(FIRE[0] / glow, 1, 0.01, "un metro de llama")
  assert.ok(!hazeFire(H, 0, -5, 3, 0, 1, 0, 100), "por fuera, nada")
  // Con humo por medio: ∫ e^(−σt) dt, y lo tapado de más allá no cuenta
  const thick = withFilm(k, await reel([16, 16, 16], 1, () => [255, 85]), { opacity: 1 - Math.exp(-3) }), T = packScene(thick, { width: 4, height: 4 }).scene.haze!
  near(bakeVolume(thick.objects.get("gas")!.volume!).sigma, 3, 1e-6, "tapa lo que se le pide")
  hazeFire(T, 0, -5, 0.5, 0, 1, 0, 100)
  near(FIRE[0] / glow, (1 - Math.exp(-3)) / 3, 0.02, "con humo delante")
  // Y un objeto a medio camino corta la llama
  hazeFire(H, 0, -5, 0.5, 0, 1, 0, 5)
  near(FIRE[0] / glow, 0.5, 0.04, "media llama")
})

test("alumbra lo de alrededor desde donde arde, y el visor la recibe entera en pequeño", async () => {
  const k = fresh(), film = await reel([64, 64, 128], 12, (f, x, y, z) => (z < 40 && Math.hypot(x - 20, y - 32) < 8 ? [120, 100] : [0, 0]), { loop: true, best: 3 }), state = withFilm(k, film, { size: [1, 1, 2] }), { lights } = packScene(state, { width: 4, height: 4 }).scene
  assert.ok(lights.length > 0, "da luz")
  for (let i = 0; i < lights.length; i += 28) { near(lights[i + 1], -0.18, 0.03, "x"); near(lights[i + 2], 0, 0.03, "y"); assert.ok(lights[i + 3] > 0 && lights[i + 3] < 0.65, "dentro de la llama"); assert.ok(lights[i + 17] < 0, "repartida: de cerca no deslumbra") }
  const s = smallFilm(state.objects.get("gas")!.volume!), one = s.head.cells.reduce((a, b) => a * b) * 2
  assert.deepEqual([s.head.cells, s.head.film, s.data.length], [[32, 32, 64], { frames: 12, skip: 1, best: 3 }, one * 12])
  near(s.data[one + (10 + 32 * (16 + 32 * 5)) * 2 + 1], 100, 1, "el calor, en su sitio")
  // En el tiempo: lo que dura, y por qué fotograma va
  near(timeLength(withFilm(k, { ...film, loop: false })), 2.1, 1e-6)
  const reels = filmOf(withFilm(k, { ...film, loop: false }), 10)!, r = reels.reels.find((x: any) => x.what === "flow")!, at = (f: number): number => reels.data[r.at + f * r.size]
  assert.deepEqual([at(0), at(12), at(20)], [-1, 2, 10])
})

test("volume.simulate dice lo que está mal pedido, y una hoja de fotogramas también", () => {
  const k = fresh()
  ok(k.do({ ops: [{ op: "mesh.box", name: "caja" }, { op: "light.create", name: "luz", type: "point", at: [0, 0, 3] }] }))
  for (const [bad, path] of [[{ at: [0, 0, 0], from: "caja" }, "from"], [{ wind: 3 }, "wind"], [{ look: "explosion", loop: true }, "loop"], [{ look: "humareda" }, "look"], [{ from: "luz" }, "from"], [{ look: "explosion", size: 900, speed: 0.1 }, "seconds"], [{ look: "explosion", detail: 320 }, "detail"]] as const) {
    const r = k.do({ ops: [{ op: "volume.simulate", ...bad }] }) as any
    assert.ok(!r.ok && r.error.path?.endsWith(path), `${JSON.stringify(bad)} → ${JSON.stringify(r.error)}`)
  }
  const S = k.doc.state, bad = (video: object, what: RegExp): void => assert.throws(() => readSheetAsk(S, video as Record<string, unknown>, false), what)
  bad({ sheet: { of: "nadie" } }, /nadie/)
  bad({ sheet: { frames: 1 } }, /de 2 a 256/)
  bad({ sheet: true, fps: 24 }, /`fps`/)
  bad({ sheet: { filas: 3 } }, /filas/)
  // Solo lo pedido, de frente y sin perspectiva
  const a = readSheetAsk(S, { sheet: { of: "caja", frames: 10, columns: 4 }, to: 1 }, false), eye = a.state.objects.get(a.camera!)!
  assert.ok(eye.camera!.ortho! > 1 && eye.camera!.lens === DEFAULT_CAMERA.lens && a.state.scene.floor === "none")
  assert.deepEqual([a.tiles(10).columns, a.tiles(10).rows, a.count], [4, 3, 10])
  near(a.tiles(10).base!, 0.5 - 0.5 / 1.08, 0.002, "dónde pisa")
  const px = (v: number): Uint8Array => new Uint8Array(2 * 1 * 4).fill(v), all = joinTiles([px(1), px(2), px(3)], 2, 1, { columns: 2, rows: 2 })
  assert.deepEqual(Array.from({ length: 8 }, (_, i) => all[i * 4]), [1, 1, 2, 2, 3, 3, 0, 0])
})

test("sin tarjeta gráfica lo dice y no deja nada a medias", { skip: process.env.KULTURE_GPU === "off" ? false : "aquí hay tarjeta" }, () => {
  const k = fresh(), r = k.do({ ops: [{ op: "volume.simulate", at: [0, 0, 0] }] }) as any
  assert.ok(!r.ok)
  assert.equal(r.error.code, "unsupported")
  assert.match(r.error.hint, /volume\.create/)
  assert.equal(k.doc.state.objects.size, 0)
})

// ------------------------------------------------------------------ con tarjeta

const BASE: GasJob = { size: [3, 3, 3], cells: 64, floor: true, frames: 40, fps: 24, steps: 3, lift: 4, curl: 2, seed: 3, sources: [{ shape: "ball", at: [0, 0, 0.45], size: [0.3], smoke: 1, heat: 1, once: true, to: 0.03 }] }
/** El último fotograma, en números: humo que hay, su altura media, y el que hay en una zona. */
async function burn(job: GasJob, zone: (x: number, y: number, z: number) => boolean = () => false): Promise<{ sum: number; high: number; zone: number; first: number }> {
  let first = 0, out = { sum: 0, high: 0, zone: 0, first: 0 }
  await burnGas(gpu!, job, (k, raw, [nx, ny, nz]) => {
    if (k !== 4 && k !== job.frames - 1) return
    const h = Math.max(...job.size) / job.cells
    let sum = 0, high = 0, there = 0
    for (let z = 0, i = 0; z < nz; z++) for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++, i += 2) { const s = (raw[i] / 255) ** 2 * FULL * h ** 3, p = [(x + 0.5) * h - job.size[0] / 2, (y + 0.5) * h - job.size[1] / 2, (z + 0.5) * h] as const; sum += s; high += s * p[2]; if (zone(...p)) there += s }
    if (k === 4) first = sum
    out = { sum, high: high / sum, zone: there, first }
  })
  return out
}

test("lo caliente sube, el humo no se pierde ni se inventa, y lo que pesa se queda", { skip }, async () => {
  const hot = await burn(BASE), cold = await burn({ ...BASE, lift: 0, weight: 0 })
  assert.ok(hot.high > 1.1 && cold.high < 0.6, `sube a ${hot.high}, quieto a ${cold.high}`)
  near(hot.sum / hot.first, 1, 0.12, "el humo que queda")
  const windy = await burn({ ...BASE, lift: 0, drag: 4, wind: [1, 0] }, (x) => x > 0.3)
  assert.ok(windy.zone > 0.8 * windy.sum, "el viento se lo lleva")
})

test("una pared lo para entera, aunque sea una lámina, y una pieza lo aparta", { skip }, async () => {
  const over = (x: number, y: number, z: number): boolean => z > 1.35
  assert.ok((await burn(BASE, over)).zone > 0.02, "sin nada, pasa")
  const plate = await burn({ ...BASE, bodies: [block([0, 0, 1.2], [2.98, 2.98, 0.12])] }, over)
  assert.ok(plate.zone < 1e-5 && plate.sum > 0.8 * plate.first, `por encima de la placa, ${plate.zone}`)
  const sheet: Body = { P: Float32Array.from([-1.6, -1.6, 1.2, 1.6, -1.6, 1.25, 1.6, 1.6, 1.23, -1.6, 1.6, 1.2]), tris: Uint32Array.from([0, 1, 2, 0, 2, 3]), blocks: true }
  assert.ok((await burn({ ...BASE, bodies: [sheet] }, over)).zone < 1e-5, "ni por una lámina")
  // Dentro de una caja, más allá de su piel, no entra nada
  const inside = await burn({ ...BASE, bodies: [block([0, 0, 1.3], [0.7, 0.7, 0.5])] }, (x, y, z) => Math.abs(x) < 0.25 && Math.abs(y) < 0.25 && Math.abs(z - 1.3) < 0.15)
  assert.ok(inside.zone < 1e-6 && inside.high > 0.9, `dentro, ${inside.zone}`)
})

test("algo que se mueve empuja el aire, y lo que arde echa humo por su piel", { skip }, async () => {
  const poses = Array.from({ length: 40 }, (_, i) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, Math.min(1.6, i / 12), 0, 0, 1]) as unknown as Body["poses"], still: GasJob = { ...BASE, lift: 0, curl: 0, sources: [{ shape: "ball", at: [0, 0, 0.7], size: [0.3], smoke: 1, once: true, to: 0.03 }] }, right = (x: number): boolean => x > 0.35
  const pushed = await burn({ ...still, bodies: [block([-1.1, 0, 0.75], [0.15, 1.4, 1.4], { poses: poses! })] }, right)
  assert.ok(pushed.zone > 0.5 * pushed.sum && (await burn(still, right)).zone < 0.05 * pushed.sum, `empujado, ${pushed.zone / pushed.sum}`)
  const log = await burn({ ...BASE, sources: [{ shape: "body", at: [0, 0, 0], body: 1, size: [0.1], smoke: 3, heat: 3 }], bodies: [block([0, 0, 0.5], [1.2, 0.2, 0.2], { emits: 1 })] }, (x) => Math.abs(x) > 0.3 && Math.abs(x) < 0.7)
  assert.ok(log.zone > 0.3 * log.sum, "a todo lo largo")
})

test("una hoguera pedida en una orden: mide lo que se dice, da la vuelta sin saltos, alumbra y se guarda", { skip }, async () => {
  const k = fresh(), r = ok(k.do({ ops: [{ op: "mesh.plane", name: "suelo", size: [8, 8] }, { op: "volume.simulate", name: "hoguera", at: [0, 0, 0], size: 1, seconds: 2, detail: 64 }] })).results[1]
  assert.ok(r.flame > 0.55 && r.flame < 1.6, `llama de ${r.flame} m`)
  assert.equal(r.loop, 2)
  const o = (): Obj => k.doc.state.objects.get("hoguera")!, film = o().volume!.film!, n = film.frames.length
  // De un fotograma al siguiente, cuánto cambia; del último al primero, no más que entre los demás
  const apart = (a: number, b: number): number => { const [p, q] = [a, b].map((i) => { const g = frameOf(film, i), out = new Float32Array(film.cells.reduce((x, y) => x * y)); for (let z = 0, j = 0; z < g.n[2]; z++) for (let y = 0; y < g.n[1]; y++) for (let x = 0; x < g.n[0]; x++, j++) out[g.lo[0] + x + film.cells[0] * (g.lo[1] + y + film.cells[1] * (g.lo[2] + z))] = g.heat?.[j] ?? 0; return out }); return p.reduce((s, v, i) => s + Math.abs(v - q[i]), 0) }
  const steps = Array.from({ length: 10 }, (_, i) => apart(i * 4, i * 4 + 1)).sort((a, b) => a - b)
  assert.ok(apart(n - 1, 0) < 1.3 * steps[9], `en la costura cambia ${apart(n - 1, 0)}, y entre los demás hasta ${steps[9]}`)
  // Su luz llega al suelo
  const film2 = (s: State): Film => { const { scene } = packScene(s, { width: 24, height: 16, view: "persp" }), f = createFilm(24, 16); traceTile(makeContext(scene), f, 0, 0, 24, 16, 0, 16); return f }, light = (f: Film): number => f.colorA.reduce((a, b) => a + b, 0)
  ok(k.do({ ops: [{ op: "scene.environment", preset: "color", top: "#000000", horizon: "#000000", bottom: "#000000", strength: 0 }] }))
  assert.ok(light(film2(stateAtTime(k.doc.state, 0.5))) > 0, "da luz")
  ok(k.do({ ops: [{ op: "volume.update", id: "hoguera", glow: null }] }))
  assert.equal(light(film2(stateAtTime(k.doc.state, 0.5))), 0, "sin luz propia, a oscuras")
  assert.equal(o().volume!.film, film, "cambiarle el color no la repite")
  const no = k.do({ ops: [{ op: "volume.update", id: "hoguera", size: [1, 1, 1] }] }) as any
  assert.ok(!no.ok && /volume\.simulate/.test(no.error.hint))
  await k.io({ action: "save", file: "fuego" } as any)
  const again = new Kulture((k as any).root)
  engines.push(again)
  await again.io({ action: "open", file: "fuego" } as any)
  const back = again.doc.state.objects.get("hoguera")!.volume!.film!
  assert.deepEqual(back.frames, film.frames)
  assert.ok(back.data.every((v, i) => v === film.data[i]), "los mismos bytes")
  // Con el mismo nombre, la sustituye
  ok(k.do({ ops: [{ op: "volume.simulate", name: "hoguera", at: [1, 0, 0], size: 0.5, seconds: 1, detail: 48 }] }))
  assert.equal([...k.doc.state.objects.values()].filter((x) => x.volume).length, 1)
})

/** Dónde está de media lo que arde en un segundo, en el mundo. */
function hotSpot(k: Kulture, id: string, t: number): number[] {
  const o = k.doc.state.objects.get(id)!, v = o.volume!, film = v.film!, g = gasAt(film, t), at = [0, 0, 0]
  let sum = 0
  for (let z = 0, i = 0; z < g.n[2]; z++) for (let y = 0; y < g.n[1]; y++) for (let x = 0; x < g.n[0]; x++, i++) { const h = g.heat?.[i] ?? 0; if (h < 40) continue; sum += h; [x, y, z].forEach((q, c) => (at[c] += h * q)) }
  return at.map((s, c) => ((g.lo[c] + s / sum + 0.5) / film.cells[c] - (c < 2 ? 0.5 : 0)) * v.size[c] + o.t[c])
}

test("algo que arde en el aire arde donde está, y si se mueve la llama va detrás", { skip }, () => {
  const k = fresh()
  ok(k.do({ ops: [{ op: "mesh.sphere", name: "antorcha", radius: 0.09, at: [0, 0, 2] }, { op: "volume.simulate", name: "quieta", from: "antorcha", size: 0.5, seconds: 0.5, detail: 96 }] }))
  const still = hotSpot(k, "quieta", 0.3)
  assert.ok(Math.hypot(still[0], still[1]) < 0.05 && still[2] > 1.98 && still[2] < 2.35, `quieta: ${still}`)
  ok(k.do({ ops: [{ op: "object.delete", target: "quieta" }, { op: "anim.tween", target: "antorcha", move: [1, 0, 0], start: 0, end: 1 }, { op: "volume.simulate", name: "llama", from: "antorcha", size: 0.5, seconds: 1, detail: 96 }] }))
  const now = 0.5, moved = stateAtTime(k.doc.state, now).objects.get("antorcha")!.t[0], fire = hotSpot(k, "llama", now)
  assert.ok(fire[0] < moved && fire[0] > moved - 0.45 && Math.abs(fire[2] - 2.1) < 0.3, `la antorcha va por ${moved} y la llama por ${fire}`)
  assert.equal(k.doc.state.objects.get("llama")!.volume!.film!.loop, false, "algo que se mueve no da la vuelta")
})

test("la luz repartida de una llama: de lejos, la de siempre; de cerca no deslumbra, y cada vez sale de un sitio", () => {
  const L = packLights([{ id: "x", soft: 0.2, matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], def: { ...DEFAULT_LIGHT, type: "point", power: 4 * Math.PI, radius: 0 } }]), out = new Float64Array(LS_SIZE)
  const mean = (x: number): { light: number; wide: number } => { let light = 0, wide = 0; for (let i = 0; i < 400; i++) { assert.ok(sampleLight(L, 0, x, 0, 0, (i + 0.5) / 400, (i * 0.618034) % 1, out)); light += out[LS.R] / 400; wide = Math.max(wide, Math.hypot(out[LS.DY], out[LS.DZ])) } return { light, wide } }
  const far = mean(10), near2 = mean(1)
  near(far.light * 100, 1, 0.01, "a diez metros")
  assert.ok(near2.wide > 0.17 && far.wide < 0.025, `desde un metro abarca ${near2.wide}, y desde diez ${far.wide}`)
  assert.ok(mean(0.02).light < 60, "dentro de la llama, acotada")
})

test("una explosión: antes no hay nada, revienta, y se deshace sin irse de golpe; los dos trazadores dan lo mismo", { skip }, async () => {
  const k = fresh(), r = ok(k.do({ ops: [{ op: "scene.environment", preset: "color", top: "#8090a0", horizon: "#8090a0", bottom: "#404040", strength: 0.6 }, { op: "mesh.plane", name: "suelo", size: [30, 30] }, { op: "volume.simulate", name: "bum", look: "explosion", at: [0, 0, 0], size: 3, start: 1, seconds: 2, detail: 64 }, { op: "camera.create", name: "c", at: [0, -9, 1.6], lookAt: [0, 0, 1.4], lens: 50 }] })).results[2]
  assert.ok(r.wide > 2 && r.wide < 5.5, `mide ${r.wide}`)
  const film = k.doc.state.objects.get("bum")!.volume!.film!, amount = (t: number): number => gasAt(film, t).smoke.reduce((s, v) => s + v * v, 0)
  assert.equal(amount(0.9), 0)
  assert.ok(amount(1.5) > 0 && amount(2.9) < 0.25 * amount(2.3), "se va deshaciendo")
  near(timeLength(k.doc.state), 3, 0.05)
  const { scene } = packScene(stateAtTime(k.doc.state, 1.7), { width: 40, height: 28, camera: "c" })
  scene.clamp = Infinity
  const a = createFilm(40, 28), b = createFilm(40, 28), t = await GpuTracer.create(gpu!, scene)
  traceTile(makeContext(scene), a, 0, 0, 40, 28, 0, 320)
  try { await t.trace(0, 2048); await t.read(b) } finally { t.dispose() }
  const mean = (f: Film, n: number, x0: number, y0: number, x1: number, y1: number): number[] => [0, 1, 2].map((c) => { let s = 0; for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) s += f.colorA[(y * 40 + x) * 3 + c] + f.colorB[(y * 40 + x) * 3 + c]; return s / n / ((x1 - x0) * (y1 - y0)) })
  for (const z of [[0, 0, 40, 28], [14, 8, 26, 20], [16, 4, 24, 10], [0, 20, 40, 28]] as const) { const p = mean(a, 320, ...z), q = mean(b, 2048, ...z); for (const c of [0, 1]) near(p[c] / q[c], 1, 0.04, `color ${c} en ${z}`) }
})

test("la hoja de fotogramas de un efecto: los justos, transparente, con sus medidas y el último sin vaciar", { skip }, async () => {
  const k = fresh()
  ok(k.do({ ops: [{ op: "mesh.plane", name: "suelo", size: [20, 20] }, { op: "mesh.box", name: "estorbo", size: [1, 1, 1], at: [3, 0, 0.5] }, { op: "volume.simulate", name: "llama", at: [0, 0, 0], size: 1, seconds: 2, detail: 48 }] }))
  const r = await k.render({ video: { sheet: { of: "llama", frames: 6, columns: 3 } }, width: 64, quality: "preview", file: "llama.png", wait: 100 } as any) as any, { tiles } = r.info
  assert.equal(r.status, "done", JSON.stringify(r.info.error))
  assert.deepEqual([tiles.columns, tiles.rows, tiles.frames, tiles.loops, tiles.fps], [3, 2, 6, true, 3])
  assert.ok(tiles.metres[1] > 0.7 && tiles.metres[1] < 3 && tiles.base > 0.02 && tiles.base < 0.1, JSON.stringify(tiles))
  const im = readImage(readFileSync(r.file), "hoja"), W = im.width / 3, H = im.height / 2
  assert.equal(im.channels, 4)
  assert.deepEqual([im.width, im.height], tiles.image)
  for (let f = 0; f < 6; f++) {
    const x0 = (f % 3) * W, y0 = Math.floor(f / 3) * H, a = (x: number, y: number): number => im.data[((y0 + y) * im.width + x0 + x) * 4 + 3]
    let most = 0
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) most = Math.max(most, a(x, y))
    assert.ok(most > 150 && a(0, 0) < 10 && a(W - 1, 0) < 10 && a(0, H - 1) < 10, `cuadro ${f}: tapa hasta ${most}, y en las esquinas ${a(0, 0)}, ${a(W - 1, 0)}, ${a(0, H - 1)}`)
  }
})

test("dentro de algo cerrado no sale nada, y dice qué lo tapa", { skip }, () => {
  const k = fresh()
  ok(k.do({ ops: [{ op: "mesh.box", name: "caja", size: [2, 2, 2] }] }))
  const r = k.do({ ops: [{ op: "volume.simulate", at: [0, 0, 0], detail: 48 }] }) as any
  assert.ok(!r.ok && r.error.code === "no_effect" && /"caja"/.test(r.error.message), JSON.stringify(r.error))
  ok(k.do({ ops: [{ op: "volume.simulate", at: [0, 0, 0], detail: 48, seconds: 0.5, around: null }] }))
})

test("todos los aspectos salen, y ninguno se queda sin nada que ver", { skip }, () => {
  const k = fresh()
  for (const look of Object.keys(GAS)) { const r = ok(k.do({ ops: [{ op: "volume.simulate", look, name: look, at: [0, 0, 0], detail: 48, seconds: 1 }] })).results[0]; assert.ok(r.top > 0.1 * r.size && r.megabytes > 0, `${look}: ${JSON.stringify(r)}`) }
})
