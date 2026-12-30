// Parar en cada punto cuando está limpio (src/render/clean.ts y su gemelo de la tarjeta): el que acaba se queda con lo que llevaba, el que sigue recibe las mismas muestras que
// recibiría sin mirar nada, y se gasta donde hace falta.

import { after, test } from "node:test"
import assert from "./asegura.ts"
import { fresh, ok } from "./ayuda.ts"
import { readImage } from "../src/io/image.ts"
import { gpuBackend } from "../src/gpu/backend.ts"
import { closeGpu, gpuUnavailableReason, openGpu } from "../src/gpu/device.ts"
import { FIRST, nextRound } from "../src/render/clean.ts"
import { cpuBackend } from "../src/render/cpu.ts"
import { PART_STRIDE, PART_SUMS } from "../src/render/parts.ts"
import { readPasses, splitting } from "../src/render/passes.ts"
import { createFilm } from "../src/render/post.ts"
import { packScene, varied } from "../src/render/scene.ts"
import type { Backend, Film, PackedScene } from "../src/render/types.ts"

const k = fresh(), gpu = await openGpu()
after(async () => { await k.close(); await closeGpu() })
// Una pared lisa a la izquierda y, a la derecha, una penumbra ancha y un espejo rugoso
ok(k.do({ ops: [
  { op: "mesh.plane", name: "pared", size: [4, 3], at: [0, 1, 1], rotate: [90, 0, 0] }, { op: "material.create", name: "lisa", color: "#000000", specular: 0, emissive: "#808080", emissiveStrength: 0.4 }, { op: "material.assign", target: "pared", material: "lisa" },
  { op: "mesh.box", name: "suelo", size: [1.6, 1.6, 0.1], at: [1.1, 0, 0.3] }, { op: "mesh.box", name: "tabla", size: [0.5, 0.5, 0.05], at: [1.1, 0, 1.1] }, { op: "light.create", name: "foco", type: "area", size: [1, 1], at: [1.1, -0.5, 2.4], lookAt: [1.1, 0, 0.3], level: 2 }, { op: "scene.environment", strength: 0 },
  { op: "camera.create", name: "cam", at: [0.4, -3.4, 1.4], lookAt: [0.4, 0, 0.8], lens: 40 }, { op: "scene.set", camera: "cam", floor: "shadow" },
] }))
const W = 60, H = 40, whole = varied(packScene(k.doc.state, { width: W, height: H }).scene, { adapts: true }), NOISE = 0.02, MOST = 192
const make = (scene: PackedScene, film: Film, card: boolean): Promise<Backend> => (card ? gpuBackend(gpu!, scene, film, () => false, 64) : cpuBackend(scene, film, 0, () => false, []))
/** Traza parando donde esté limpio. Devuelve la película y a cuántos les ha tocado cada tanda. */
async function adaptive(scene: PackedScene, card = false): Promise<{ film: Film; S: number; rounds: [from: number, to: number, count: number][] }> {
  const film = createFilm(W, H, true, false, !!scene.parts, true), b = await make(scene, film, card), a = b.adapt!, rounds: [number, number, number][] = [[0, FIRST, W * H]]
  await b.pass(0, FIRST)
  let S = FIRST
  while (S < MOST) {
    const left = await a.judge(S, NOISE, 1), next = nextRound(S, MOST, a.split)
    if (left < 3) break
    assert.ok(await a.more(S, next, left))
    rounds.push([S, next, left])
    S = next
  }
  await b.sync()
  b.close()
  return { film, S, rounds }
}
async function uniform(scene: PackedScene, S: number, card = false): Promise<Film> {
  const film = createFilm(W, H, true, false, !!scene.parts, !!scene.adapts), b = await make(scene, film, card)
  await b.pass(0, S)
  await b.sync()
  b.close()
  return film
}

test("quien acaba se queda con lo que llevaba y quien sigue recibe las suyas: ni una muestra de más ni distinta", async () => {
  const { film, S, rounds } = await adaptive(whole), stops = new Map<number, Film>()
  assert.ok(rounds.length > 3 && rounds.every(([, , n], i) => !i || n < rounds[i - 1][2]), JSON.stringify(rounds))
  for (const s of new Set(film.ended!)) stops.set(s, await uniform(whole, s || S))
  let worst = 0
  for (let i = 0; i < W * H; i++) {
    const s = film.ended![i], same = stops.get(s)!, k = S / (s || S)
    for (const f of ["colorA", "colorB", "albedo", "normal", "shadowNum", "shadowDen"] as const) for (let c = i * 3; c < i * 3 + 3; c++) worst = Math.max(worst, Math.abs(film[f][c] - same[f][c] * k) / Math.max(1, Math.abs(film[f][c])))
    for (const f of ["alpha", "depth", "lum2"] as const) worst = Math.max(worst, Math.abs(film[f][i] - same[f][i] * k) / Math.max(1, Math.abs(film[f][i])))
    assert.equal(film.objId[i], same.objId[i])
  }
  assert.ok(worst < 1e-4, `${worst}`)
  // La pared lisa, con las primeras; donde da la penumbra, muchas más
  const at = (x: number, y: number): number => film.ended![y * W + x] || S
  assert.equal(at(8, 12), FIRST)
  const mean = rounds.reduce((n, [a, b, c]) => n + (b - a) * c, 0) / (W * H)
  assert.ok(mean < 0.7 * S && S > 100, `${mean} de ${S}`)
})

test("con los mismos gastos, menos error que repartiéndolas por igual", async () => {
  const { film, S, rounds } = await adaptive(whole), mean = Math.round(rounds.reduce((n, [a, b, c]) => n + (b - a) * c, 0) / (W * H)), flat = await uniform(whole, mean), good = await uniform(whole, 1024)
  // Lo peor de la imagen es lo que se ve: el error de la décima parte que peor queda
  const off = (f: Film, s: number): number => { const e = Float64Array.from({ length: W * H }, (_, i) => Math.abs(Math.sqrt((f.colorA[i * 3 + 1] + f.colorB[i * 3 + 1]) / s) - Math.sqrt((good.colorA[i * 3 + 1] + good.colorB[i * 3 + 1]) / 1024))).sort(); return e.slice(-W * H * 0.1 | 0).reduce((s, v) => s + v, 0) }
  assert.ok(off(film, S) < 0.92 * off(flat, mean), `${off(film, S)} ${off(flat, mean)} con ${mean}`)
})

test("en la tarjeta, lo mismo que en el procesador: a quién le toca, y sus sumas; con pases también", { skip: gpu ? false : gpuUnavailableReason() }, async () => {
  const wanted = readPasses(["diffuse", "objects", "normal"])!, split = splitting(wanted, whole, k.doc.state, { width: W, height: H }, "cam", null), parted = varied(whole, { parts: split.parts })
  for (const g of [{ ...gpu!, rays: null }, ...(gpu!.rays ? [gpu!] : [])]) for (const scene of [whole, parted]) {
    const film = createFilm(W, H, true, false, !!scene.parts, true), b = await gpuBackend(g, scene, film, () => false, 64), a = b.adapt!
    await b.pass(0, FIRST)
    const left = await a.judge(FIRST, NOISE, 1), next = nextRound(FIRST, MOST, a.split)
    assert.ok(left > 40 && left < W * H * 0.8, `${left}`)
    assert.ok(await a.more(FIRST, next, left))
    const again = await a.judge(next, NOISE, 1)
    assert.ok(again <= left && again > 20, `${left} ${again}`)
    await b.sync()
    b.close()
    // Contra la tarjeta misma con todas las muestras: quien siguió tiene que llevar justo esas
    const flat = createFilm(W, H, true, false, !!scene.parts, true), f = await gpuBackend(g, scene, flat, () => false, 64)
    await f.pass(0, FIRST)
    await f.sync()
    const early = Float32Array.from(flat.colorA), earlyParts = scene.parts ? Float32Array.from(flat.parts!) : null
    await f.pass(FIRST, next)
    await f.sync()
    f.close()
    let went = 0, kept = 0, other = 0
    for (let i = 0; i < W * H; i++) {
      const v = film.colorA[i * 3 + 1], near = (x: number): boolean => Math.abs(v - x) <= 1e-3 * Math.max(1, x), on = near(flat.colorA[i * 3 + 1]), off = near((early[i * 3 + 1] * next) / FIRST)
      if (on && !off) went++
      else if (off && !on) kept++
      else if (!on && !off) other++
      if (earlyParts && off && !on) for (let p = 0; p < PART_STRIDE; p++) { const want = earlyParts[i * PART_STRIDE + p] * (PART_SUMS.includes(p) ? next / FIRST : 1); assert.ok(Math.abs(film.parts![i * PART_STRIDE + p] - want) <= 1e-3 * Math.max(1, Math.abs(want)), `parte ${p}`) }
    }
    assert.ok(other === 0 && went <= left && went > left * 0.4 && kept > 100, `${went} de ${left}, ${kept}, ${other}`)
  }
  // Y el procesador elige a los mismos, salvo en la raya
  const film = createFilm(W, H, true, false, false, true), b = await cpuBackend(whole, film, 0, () => false, []), card = createFilm(W, H, true, false, false, true), c = await gpuBackend(gpu!, whole, card, () => false, 1)
  await b.pass(0, FIRST)
  await c.pass(0, FIRST)
  const n = await b.adapt!.judge(FIRST, NOISE, 1), m = await c.adapt!.judge(FIRST, NOISE, 1)
  assert.ok(Math.abs(n - m) < 0.1 * n, `${n} ${m}`)
  const lit = await b.adapt!.meter(FIRST, "agx", 0), same = await c.adapt!.meter(FIRST, "agx", 0)
  assert.ok(Math.abs(lit - same) < 0.05, `${lit} ${same}`)
  c.close()
})

test("render { noise }: dice cuántas han hecho falta; y lo que no vale, con qué se arregla", async () => {
  const r = ok(await k.render({ width: 96, aspect: "3:2", noise: "clean", samples: 128, device: "cpu", denoise: false, wait: true, file: "l.png" }))
  assert.ok(r.info.samples.mean >= FIRST && r.info.samples.mean < r.info.samples.most && r.info.samples.limit === 128, JSON.stringify(r.info.samples))
  assert.match(r.info.clean, /%$/)
  await assert.rejects(k.render({ noise: 3 }), (e: any) => /clean/.test(e.message))
  await assert.rejects(k.render({ adaptive_threshold: 0.01 }), (e: any) => /"noise"/.test(e.details.hint))
})

test("el horizonte del suelo invisible no deja una raya al quitar el ruido", { skip: gpu ? false : gpuUnavailableReason() }, async () => {
  const h = fresh()
  ok(h.do({ ops: [{ op: "mesh.box", name: "losa", size: [14, 14, 0.1], at: [0, 0, -0.05] }, { op: "scene.environment", preset: "sky", sunElevation: 14, sunAzimuth: -120 }, { op: "camera.create", name: "cam", at: [0.2, -3.6, 1.3], lookAt: [0.2, 0, 0.9], lens: 35 }, { op: "scene.set", aspect: "16:9" }] }))
  const { width, height, data, channels } = readImage((ok(await h.render({ width: 640, samples: 64, wait: 60 })) as any).png), at = (x: number, y: number): number => { const o = (y * width + x) * channels; return data[o] + data[o + 1] + data[o + 2] }
  // De una fila a la siguiente el fondo cambia poco a poco: lo que se tuerce cada una, de media
  const bend = Array.from({ length: Math.round(0.42 * height) }, (_, k) => { let s = 0; for (let x = 0; x < width; x++) s += at(x, k) - 2 * at(x, k + 1) + at(x, k + 2); return Math.abs(s / width) }).slice(4)
  assert.ok(Math.max(...bend) < 1.2, `${Math.max(...bend)} en la fila ${bend.indexOf(Math.max(...bend)) + 5}`)
  await h.close()
})

test("lo que va suelto no ahoga a la tarjeta con el obturador abierto", { skip: gpu ? false : gpuUnavailableReason() }, async () => {
  const h = fresh(), took = async (o: object): Promise<number> => { const t0 = performance.now(); ok(await h.render({ width: 640, samples: 32, denoise: false, wait: 100, ...o } as never)); return performance.now() - t0 }
  ok(h.do({ ops: [{ op: "mesh.box", name: "losa", size: [14, 14, 0.1], at: [0, 0, -0.05] }, { op: "light.create", name: "foco", type: "spot", at: [1.6, 2.4, 4], lookAt: [0, 0, 0], power: 500 }, { op: "camera.create", name: "cam", at: [0.2, -3.6, 1.3], lookAt: [0.2, 0, 0.9], lens: 35 }, { op: "particles.emit", look: "snow", size: [8, 8, 4], at: [0, 0, 0], count: 4000 }] }))
  await took({ time: 1, shutter: 0.5, samples: 8 })
  const still = Math.min(await took({ time: 1.2, shutter: 0 }), await took({ time: 1.3, shutter: 0 })), open = Math.min(await took({ time: 1.4, shutter: 0.5 }), await took({ time: 1.5, shutter: 0.5 }))
  assert.ok(open < 7 * still + 400, `${Math.round(open)} ms abierto, ${Math.round(still)} cerrado`)
  await h.close()
})
