// Un vídeo limpiado con los fotogramas de alrededor: con la séptima parte de las muestras tiene que quedar igual de cerca de la imagen buena que hecho
// de uno en uno con todas, sin parpadear más. Y revelado en la tarjeta, los mismos colores que en el procesador.

import { after, test } from "node:test"
import assert from "./asegura.ts"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Kulture } from "../src/engine.ts"
import type { State } from "../src/core/doc.ts"
import { readImage } from "../src/io/image.ts"
import { Pool, denoiseInto } from "../src/gpu/denoise.ts"
import { closeGpu, gpuUnavailableReason, openGpu } from "../src/gpu/device.ts"
import { print } from "../src/gpu/develop.ts"
import { reachFor } from "../src/gpu/temporal.ts"
import { createFilm, develop } from "../src/render/post.ts"
import { createRenderer } from "../src/render/render.ts"
import { packScene } from "../src/render/scene.ts"
import type { DevelopSettings } from "../src/render/types.ts"
import { Shoot } from "../src/video/shoot.ts"
import { planShot } from "../src/video/shot.ts"

const gpu = await openGpu(), skip = gpu ? false : `sin tarjeta gráfica: ${gpuUnavailableReason()}`, roots: string[] = [], open: { close(): unknown }[] = []
after(async () => {
  for (const k of open) await k.close()
  await closeGpu()
  for (const r of roots) rmSync(r, { recursive: true, force: true })
})

/** Unos números al azar, siempre los mismos. */
const dice = (seed: number) => () => ((seed = (Math.imul(seed, 1103515245) + 12345) | 0) >>> 8) / 16777216

test("revelar en la tarjeta da los mismos colores que en el procesador: curvas, retoques, fondos, resplandor, viñeta y sombra del suelo", { skip }, async () => {
  const w = 150, h = 94, n = w * h, rnd = dice(5), { device, usage: U } = gpu!, pool = new Pool(), up = (a: Float32Array | Uint32Array): any => { const b = device.createBuffer({ size: Math.ceil(a.byteLength / 16) * 16, usage: U.STORAGE | U.COPY_DST }); device.queue.writeBuffer(b, 0, a); return b }
  // Manchas de luz de muy poca a muchísima, con bordes a medio tapar y trozos de fondo; el suelo, de negro a iluminado
  const film = createFilm(w, h), light = new Float32Array(n * 3), shade = new Float32Array(n * 3), ground = new Float32Array(n * 4), image = new Float32Array(n * 4), hist = new Uint32Array(n * 8)
  for (let i = 0; i < n; i++) {
    const x = i % w, y = (i - x) / w, a = x < 30 ? 0 : x < 60 ? Math.round(rnd() * 28) / 28 : 1, k = a * 2 ** (rnd() * 14 - 9)
    film.alpha[i] = image[i * 4 + 3] = a
    for (let c = 0; c < 3; c++) {
      light[i * 3 + c] = image[i * 4 + c] = k * (0.3 + rnd())
      ground[i * 4 + c] = shade[i * 3 + c] = y < 20 ? 1 : rnd() * 1.6
      film.shadowDen[i * 3 + c] = 1
    }
    hist[i * 8 + 5] = x < 30 ? 0 : 1 + (y > 50 ? 1 : 0)
  }
  const on = up(image), left = up(ground), owners = { buffer: up(hist), at: 0, objects: 2 }
  const looks: Partial<DevelopSettings>[] = [
    { tone: "agx", background: "#334455" }, { tone: "neutral", background: "#ff8800", contrast: 1.2, saturation: 0.6, warmth: 0.4 }, { tone: "filmic", background: { top: "#102030", bottom: "#eeddcc" }, floor: true }, { tone: "agx", background: "#808080", bloom: 0.8, vignette: 0.6, floor: true },
    { tone: "agx", background: { top: "#203040", bottom: "#a0b0c0" }, haze: true, bloom: 0.3 }, { tone: "neutral", background: "#c0c0c0", haze: true, floor: true, vignette: 0.3 },
    { tone: "agx", background: "#334455", lift: 0.03, faded: 0.3, contrast: 1.3, saturation: 0.6, vivid: 0.5 },
    { tone: "agx", background: "transparent", bloom: 0.5, vignette: 0.4 }, { tone: "neutral", background: "transparent", floor: true }, { tone: "agx", background: "transparent", haze: true, floor: true },
  ]
  for (const look of looks) {
    const s = { exposure: 0.7, floor: false, ...look } as DevelopSettings, want = develop(film, 1, { ...s, denoise: true }, { light, shade: s.floor ? shade : null }).rgba
    const { rgba, spots } = await (await print(gpu!, pool, { width: w, height: h, image: on, shade: s.floor ? left : null, sky: null, owners }, s)).image
    let worst = 0, off = 0
    for (let i = 0; i < n * 4; i++) { const d = Math.abs(rgba[i] - want[i]); worst = Math.max(worst, d); if (d) off++ }
    assert.ok(worst <= 1 && off < n * 4 * 0.05, `${JSON.stringify(look)}: hasta ${worst} niveles, ${off} números distintos de ${n * 4}`)
    assert.deepEqual(spots, [{ object: 0, pixels: 120 * 51, px: [30, 0, 149, 50] }, { object: 1, pixels: 120 * 43, px: [30, 51, 149, 93] }])
  }
  assert.equal(gpu!.error, null)
  pool.destroy()
})

test("el filtro da lo mismo por teselas pequeñas que de una vez, y con menos memoria", { skip }, async () => {
  const w = 700, h = 420, n = w * h, rnd = dice(9), { device, usage: U, mapRead } = gpu!, film = new Float32Array(n * 25)
  // Una rampa con cuadros y ruido: algo que limpiar en toda la imagen, también en las juntas
  for (let i = 0; i < n; i++) {
    const x = i % w, y = (i - x) / w, tint = (x >> 5) + (y >> 5) & 1 ? 0.7 : 0.2, l = tint * (0.2 + x / w) * (0.4 + 1.2 * rnd())
    film.set([l, l * 0.8, l * 0.6, 0, 0, 0, tint, tint, tint, 0, 0, 1], i * 25)
    film[i * 25 + 14] = 1
  }
  const src = device.createBuffer({ size: film.byteLength, usage: U.STORAGE | U.COPY_DST }), out: Float32Array[] = [], room: number[] = []
  device.queue.writeBuffer(src, 0, film)
  for (const tile of [1920, 384, 256]) {
    const pool = new Pool(tile), all = new Set<{ size: number }>(), take = pool.take.bind(pool)
    pool.take = (...a) => { const b = take(...a); all.add(b); return b }
    const into = device.createBuffer({ size: n * 16, usage: U.STORAGE | U.COPY_DST | U.COPY_SRC }), back = device.createBuffer({ size: n * 12, usage: U.COPY_DST | U.MAP_READ })
    await denoiseInto(gpu!, src, w, h, 1, false, "light", into, pool)
    const enc = device.createCommandEncoder()
    enc.copyBufferToBuffer(into, 0, back, 0, n * 12)
    device.queue.submit([enc.finish()])
    await back.mapAsync(mapRead)
    out.push(new Float32Array(back.getMappedRange().slice(0)))
    room.push([...all].reduce((n, b) => n + b.size, 0))
    pool.destroy(), into.destroy(), back.destroy()
  }
  for (const o of out.slice(1)) {
    let e = 0, most = 0
    o.forEach((v, i) => { const d = Math.abs(v - out[0][i]) / (out[0][i] + 0.05); e += d; most = Math.max(most, d) })
    assert.ok(e / o.length < 0.004 && most < 0.12, `se aparta ${e / o.length} de media y ${most} como mucho`)
  }
  assert.ok(room[1] < room[0] * 0.8 && room[2] < room[1] * 0.8, `cada tesela gasta lo suyo y no lo suelta: ${room}`)
  assert.equal(gpu!.error, null)
  src.destroy()
})

const W = 240, H = 144, renderer = createRenderer()
open.push(renderer)
const base = [
  { op: "mesh.box", name: "suelo", size: [5, 5, 0.1], at: [0, 0, -0.05] }, { op: "mesh.box", name: "pared", size: [5, 0.1, 3], at: [0, 1.5, 1.5] }, { op: "mesh.box", name: "caja", size: 0.4, at: [-0.8, 0, 0.2] },
  { op: "mesh.sphere", name: "bola", radius: 0.25, at: [0.7, 0.5, 0.25], smooth: 180 }, { op: "mesh.sphere", name: "vidrio", radius: 0.2, at: [0, -0.4, 0.25], smooth: 180 }, { op: "mesh.box", name: "tele", size: [0.8, 0.03, 0.5], at: [-0.9, 1.3, 1.1] },
  { op: "material.create", name: "ladrillo", color: "#b06040", layers: [{ name: "a", set: { color: "#ddccbb" }, mask: { bricks: { size: [0.3, 0.1, 0.1] } } }] }, { op: "material.assign", target: "pared", material: "ladrillo" },
  { op: "material.create", name: "espejo", color: "#ffffff", metallic: 1, roughness: 0.03 }, { op: "material.assign", target: "bola", material: "espejo" }, { op: "material.create", name: "cristal", preset: "glass" }, { op: "material.assign", target: "vidrio", material: "cristal" },
  { op: "material.create", name: "azul", color: "#111111", emissive: "#4488ff", emissiveStrength: 3 }, { op: "material.assign", target: "tele", material: "azul" }, { op: "material.create", name: "rojo", color: "#cc3322", roughness: 0.4 }, { op: "material.assign", target: "caja", material: "rojo" },
  { op: "light.create", name: "panel", type: "area", at: [1.5, -1.5, 2.5], lookAt: [0, 0, 0.2], power: 60, size: [0.6, 0.6] }, { op: "camera.create", name: "c", at: [0.3, -3.2, 1.5], lookAt: [0, 0.3, 0.6], active: true },
]
function scene(ops: object[], change: (s: State) => State = (s) => s): State {
  roots.push(mkdtempSync(join(tmpdir(), "kulture-temporal-")))
  const k = new Kulture(roots.at(-1)!), r = k.do({ ops: [...base, ...ops] } as any) as any
  open.push(k)
  assert.ok(r.ok, JSON.stringify(r.error))
  const s: State = k.doc.state
  return change({ ...s, scene: { ...s.scene, environment: { ...s.scene.environment, strength: 0.15 }, floor: "none" } })
}
/** Rueda unos fotogramas y da sus píxeles. Uno solo sale por el camino de siempre: no tiene con quién juntarse. */
async function roll(state: State, first: number, count: number, samples: number, { cuts, camera = "c", spin = 0, file, shutter = 0.5, develop: look = {}, card = {} }: { cuts?: object[]; camera?: string; /** La vuelta de un plato, en tantos segundos. */ spin?: number; file?: string; shutter?: number; develop?: Partial<DevelopSettings>; /** Muestras en la tarjeta: las que junta cada píxel y las del que va suelto. */ card?: { gpuSamples?: number; loneSamples?: number } } = {}): Promise<Uint8Array[]> {
  const plan = planShot(state, spin ? { turntable: true, seconds: spin } : { from: first / 24, to: (first + Math.max(0.1, count - 1)) / 24, fps: 24, ...(cuts ? { cuts } : {}) }, { camera: spin ? null : camera, view: { azimuth: 20, elevation: 18 }, aspect: W / H, named: (x) => String(x) })
  const shot: typeof plan = spin ? { ...plan, frames: count, fade: null, at: (i, x = i, by) => plan.at(i + first, x + first, by) } : plan, out: Uint8Array[] = [], root = roots.at(-1)!
  let shoot: Shoot | null = null
  shoot = new Shoot({ state, shot, width: W, height: H, render: { samples, ...card, denoise: true, shutter, develop: { exposure: 0.5, tone: "agx", background: "#334455", floor: state.scene.floor === "shadow", ...look } }, mute: true, maxSeconds: 0, file: file ?? join(root, `${Math.random()}.gif`), keep: root, renderer, image: () => assert.fail() }, () => { if (shoot?.last && shoot.frames > out.length) out.push(Uint8Array.from(shoot.last.rgba)) })
  await shoot.done
  assert.equal(shoot.status, "done", shoot.error ?? "")
  assert.deepEqual(shoot.warnings, [])
  return out
}
/** Lo que se apartan dos imágenes, de media, en niveles de 255. */
function apart(a: Uint8Array, b: Uint8Array): number {
  let e = 0
  for (let i = 0; i < a.length; i++) if ((i & 3) < 3) e += Math.abs(a[i] - b[i])
  return e / (W * H * 3)
}
/**
 * Error y parpadeo de `count` fotogramas contra las imágenes buenas: juntando ocho muestras de cada uno (lo que hace un vídeo en `draft`), haciendo cada uno
 * con veinticuatro, y con ocho sin juntar nada. `blinks`: lo que cambian de uno a otro que no cambie en las buenas. `shakes`: solo lo que suben y bajan de más.
 */
async function rate(state: State, first: number, from: number, count: number, opts = {}): Promise<{ made: number[]; usual: number[]; poor: number[]; blinks: number[]; shakes: number[]; /** Cuántos puntos casi blancos hay, en lo hecho y en lo bueno. */ white: [number, number] }> {
  const all = await roll(state, first, from - first + count + 5, 56, opts), good: Uint8Array[] = [], usual: Uint8Array[] = [], poor: Uint8Array[] = []
  for (let i = 0; i < count; i++) (good.push((await roll(state, from + i, 1, 768, opts))[0]), usual.push((await roll(state, from + i, 1, 24, opts))[0]), poor.push((await roll(state, from + i, 1, 8, opts))[0]))
  const made = all.slice(from - first, from - first + count), blink = (v: Uint8Array[]): number => {
    let e = 0
    for (let k = 1; k < count; k++) for (let i = 0; i < W * H * 4; i++) if ((i & 3) < 3) e += Math.abs(v[k][i] - v[k - 1][i] - (good[k][i] - good[k - 1][i]))
    return e / (W * H * 3 * (count - 1))
  }
  const shake = (v: Uint8Array[]): number => {
    let e = 0
    for (let k = 1; k < count - 1; k++) for (let i = 0; i < W * H * 4; i++) if ((i & 3) < 3) e += Math.max(0, Math.abs(v[k - 1][i] - 2 * v[k][i] + v[k + 1][i]) - Math.abs(good[k - 1][i] - 2 * good[k][i] + good[k + 1][i]))
    return e / (W * H * 3 * Math.max(1, count - 2))
  }
  const off = (v: Uint8Array[]): number[] => v.map((x, i) => apart(x, good[i]))
  const white = (v: Uint8Array[]): number => v.reduce((n, x) => { for (let i = 0; i < x.length; i += 4) if (Math.min(x[i], x[i + 1], x[i + 2]) > 200) n++; return n }, 0)
  return { made: off(made), usual: off(usual), poor: off(poor), blinks: [made, usual, poor].map(blink), shakes: [made, usual, poor].map(shake), white: [white(made), white(good)] }
}
const mean = (v: number[]): number => v.reduce((a, b) => a + b, 0) / v.length

test("algo que cruza por delante, y la cámara moviéndose ante un espejo y un vidrio: con ocho muestras, no peor que con veinticuatro", { skip }, async () => {
  for (const [name, ops] of [["caja", [{ op: "anim.tween", target: "caja", move: [1.7, -0.2, 0], start: 0, end: 1, ease: "linear" }]], ["cámara", [{ op: "anim.tween", target: "c", move: [0.9, 0.2, -0.2], start: 0, end: 1, ease: "linear" }]]] as const) {
    const r = await rate(scene([...ops]), 4, 8, 3)
    // Un poco de margen: en una escena tan limpia, con veinticuatro ya casi no queda ruido, y lo que se compara son los bordes
    assert.ok(mean(r.made) < mean(r.usual) * 1.06 && mean(r.made) < mean(r.poor) * 0.7, `${name}: error ${JSON.stringify(r)}`)
    assert.ok(r.blinks[0] < r.blinks[1] * 1.12 && r.blinks[0] < r.blinks[2] * 0.9, `${name}: parpadeo ${r.blinks}`)
  }
})

test("lo que hay detrás de un cristal se sigue por donde está, aunque el cristal refleje algo: las juntas de una pared no se borran", { skip }, async () => {
  const bare = (s: State): State => { const objects = new Map(s.objects); for (const id of ["bola", "vidrio", "caja", "tele"]) objects.delete(id); return { ...s, objects } }
  const r = await rate(scene([
    { op: "material.create", name: "obra", color: "#b06040", layers: [{ name: "a", set: { color: "#ddccbb" }, mask: { bricks: { size: [0.7, 0.25, 0.25], mortar: 0.03 } } }] }, { op: "material.assign", target: "pared", material: "obra" },
    { op: "mesh.box", name: "luna", size: [4, 0.01, 3], at: [0, -1.4, 1.5] }, { op: "material.assign", target: "luna", material: "cristal" }, { op: "anim.tween", target: "c", move: [0.5, 0.6, -0.1], start: 0, end: 1, ease: "linear" },
  ], bare), 4, 8, 3)
  assert.ok(mean(r.made) < mean(r.usual) * 1.03, JSON.stringify(r))
})

test("una copia reflejada que gira se sigue igual que cualquier otra cosa", { skip }, async () => {
  const bare = (s: State): State => { const objects = new Map(s.objects); for (const id of ["bola", "vidrio", "caja", "tele"]) objects.delete(id); return { ...s, objects } }
  // Con tantos lados las dos comparten malla, y cada triángulo es una tira de arriba abajo: equivocar el punto dentro de él es irse a la otra punta
  const r = await rate(scene([
    { op: "mesh.cylinder", name: "bote", radius: 0.6, height: 1.7, segments: 4000, at: [-0.3, 0.4, 0.9] }, { op: "material.assign", target: "bote", material: "ladrillo" }, { op: "object.duplicate", target: "bote", name: "otro" }, { op: "object.transform", target: "otro", scale: [-1, 1, 1] }, { op: "object.transform", target: "bote", move: [0, 9, 0] },
    { op: "anim.tween", target: "otro", turn: 50, axis: "y", start: 0, end: 1, ease: "linear" },
  ], bare), 4, 8, 3)
  assert.ok(mean(r.made) < mean(r.usual) * 1.15, JSON.stringify(r))
})

test("en la vuelta de un plato, el brillo de una luz en una bola de espejo o de vidrio no se estira", { skip }, async () => {
  // Esos brillos no van con la bola ni con nada que haya detrás: al juntar fotogramas hay que darse cuenta y dejarlos fuera
  const bare = (s: State): State => { const objects = new Map(s.objects); for (const id of ["suelo", "pared", "caja", "tele"]) objects.delete(id); return { ...s, objects } }
  for (const [id, spin] of [["bola", 6], ["vidrio", 6], ["vidrio", 14]] as const) {
    const { white: [made, good], ...r } = await rate(scene([], (s) => { const { objects, ...rest } = bare(s); return { ...rest, objects: new Map([...objects].filter(([k]) => k === id || k === "panel")) } }), 4, 8, 4, { spin })
    assert.ok(Math.abs(made - good) < good * 0.15, `${id} en ${spin} s: ${made} puntos blancos, y son ${good}`)
    assert.ok(mean(r.made) < mean(r.poor) && r.shakes[0] < r.shakes[1] * 1.05, `${id} en ${spin} s: ${JSON.stringify(r)}`)
  }
})

test("la sombra en el suelo invisible, con algo que se mueve", { skip }, async () => {
  const bare = (s: State): State => { const objects = new Map(s.objects); objects.delete("suelo"); objects.delete("pared"); return { ...s, objects, scene: { ...s.scene, environment: { ...s.scene.environment, strength: 0.15 }, floor: "shadow" } } }
  const r = await rate(scene([{ op: "anim.tween", target: "caja", move: [1.7, -0.2, 0], start: 0, end: 1, ease: "linear" }], bare), 4, 8, 4)
  assert.ok(mean(r.made) < mean(r.usual) && r.blinks[0] < r.blinks[1] && r.shakes[0] < r.shakes[1], JSON.stringify(r))
})

test("la sombra que recogen un suelo y una rampa de verdad, con algo que se mueve", { skip }, async () => {
  const caught = (s: State): State => { const objects = new Map(s.objects); for (const id of ["suelo", "pared"]) objects.set(id, { ...objects.get(id)!, role: "catcher" }); return { ...s, objects } }
  const r = await rate(scene([{ op: "anim.tween", target: "caja", move: [1.7, -0.2, 0], start: 0, end: 1, ease: "linear" }], caught), 4, 8, 4)
  assert.ok(mean(r.made) < mean(r.usual) && r.blinks[0] < r.blinks[1] && r.shakes[0] < r.shakes[1], JSON.stringify(r))
})

test("una luz que se enciende: ni se adelanta ni deja rastro", { skip }, async () => {
  const state = scene([{ op: "material.create", name: "bombillo", color: "#000000", emissive: "#ffddaa", emissiveStrength: 0 }, { op: "mesh.sphere", name: "lampara", radius: 0.08, at: [-0.2, 0.6, 1.4], material: "bombillo" }, { op: "anim.tween", material: "bombillo", emissiveStrength: 60, start: 0.4, end: 0.41, ease: "linear" }])
  // Se enciende entre el fotograma 9 y el 10
  const r = await rate(state, 4, 8, 4)
  r.made.forEach((e, i) => assert.ok(e < r.usual[i], `fotograma ${8 + i}: error ${JSON.stringify(r)}`))
  // Con las muestras siempre iguales, lo quieto no se mueve nada: a eso hay que llegar también a los dos lados del salto
  assert.ok(r.blinks[0] < r.blinks[1] * 1.05 && r.shakes[0] < r.shakes[1] * 1.05, JSON.stringify(r))
})

test("en una escena quieta los fotogramas salen clavados, también junto a los extremos del vídeo", { skip }, async () => {
  // Algo tiene que moverse, aunque no se vea: con la escena del todo parada, un vídeo da la vuelta alrededor
  const all = await roll(scene([{ op: "mesh.box", name: "mota", size: 0.1, at: [0, -9, 0.1] }, { op: "anim.tween", target: "mota", move: [0.5, 0, 0], start: 0, end: 1 }]), 0, 12, 28), jumps = all.slice(1).map((x, i) => apart(x, all[i]))
  assert.ok(Math.max(...jumps) < 0.12, `cambian ${jumps.map((x) => x.toFixed(3))}`)
})

test("tras un corte no se junta nada de la otra cámara: sale igual que rodado aparte", { skip }, async () => {
  const state = scene([{ op: "anim.tween", target: "caja", move: [1.7, -0.2, 0], start: 0, end: 1, ease: "linear" }, { op: "camera.create", name: "otra", at: [-1.8, -2.6, 1], lookAt: [0, 0.3, 0.4] }])
  const all = await roll(state, 0, 18, 28, { cuts: [{ at: 9 / 24, camera: "otra" }] }), one = await roll(state, 0, 9, 28), two = await roll(state, 9, 9, 28, { camera: "otra" })
  assert.equal(all.length, 18)
  // Fundido: mientras dura se ven las dos cámaras, y fuera de él no cambia nada
  const mixed = await roll(state, 0, 18, 28, { cuts: [{ at: 9 / 24, camera: "otra", mix: 4 / 24 }] })
  assert.ok(apart(mixed[3], all[3]) < 0.15 && apart(mixed[14], all[14]) < 0.15 && apart(mixed[8], all[8]) > 3, [3, 8, 14].map((i) => apart(mixed[i], all[i])).join())
  // La tarjeta suma en otro orden según lo ocupada que esté, y con eso puede cambiar a quién le tocan muestras de más: nunca es bit a bit
  for (const [i, px] of [...one, ...two].entries()) assert.ok(apart(all[i], px) < 0.15, `el fotograma ${i} se aparta ${apart(all[i], px)}`)
})

test("borrar un fotograma suelto y volver a pedirlo da la misma imagen", { skip }, async () => {
  const state = scene([{ op: "anim.tween", target: "caja", move: [1.7, -0.2, 0], start: 0, end: 1, ease: "linear" }]), dir = join(roots.at(-1)!, "suelto/"), at = (i: number): string => join(dir, `${String(i + 1).padStart(5, "0")}.png`)
  await roll(state, 0, 16, 28, { file: dir })
  const was = [7, 15].map((i) => readFileSync(at(i)))
  for (const i of [7, 15]) rmSync(at(i))
  await roll(state, 0, 16, 28, { file: dir })
  for (const [k, i] of [7, 15].entries()) {
    const a = readImage(was[k], ""), b = readImage(readFileSync(at(i)), "")
    let e = 0
    for (let j = 0; j < a.data.length; j++) e += Math.abs(a.data[j] - b.data[j])
    // No calcado: de los primeros que se trazan no se sabe qué había antes, y las muestras de más se reparten algo distinto
    assert.ok(e / a.data.length < 0.15, `el ${i} se aparta ${e / a.data.length}`)
  }
})

test("una foto pasa por delante sin estropear el vídeo, y si en la tarjeta no cabe todo lo que hay que recordar, se recuerda menos; y si nada, se hace de uno en uno", { skip }, async () => {
  const state = scene([{ op: "anim.tween", target: "caja", move: [1.7, -0.2, 0], start: 0, end: 1, ease: "linear" }]), alone = await roll(state, 0, 9, 28)
  const photo = packScene(state, { width: 64, height: 40 }).scene, photos: Promise<{ status: string }>[] = []
  const busy = setInterval(() => photos.push(renderer.start(photo, { samples: 4, maxSeconds: 0, denoise: false, device: "gpu", develop: { exposure: 0, tone: "agx", background: "#000000", floor: false } }).done), 150)
  const cut = await roll(state, 0, 9, 28).finally(() => clearInterval(busy))
  assert.ok(photos.length > 0 && (await Promise.all(photos)).some((p) => p.status === "done"))
  cut.forEach((x, i) => assert.ok(apart(x, alone[i]) < 0.15, `el ${i} se aparta ${apart(x, alone[i])}`))
  // Con menos sitio, menos fotogramas de alrededor y más muestras de cada uno: así cabe un vídeo a 4K. Y si no caben ni así, de uno en uno: lo que sobrara
  // se iría a la memoria del PC, y cada fotograma tardaría diez veces más
  const fits = (w: number, h: number, free: number): number | undefined => reachFor(w * h, 2 ** 31, free)?.reach
  assert.deepEqual([fits(1280, 720, 7.4e9), fits(2560, 1440, 7.4e9), fits(3840, 2160, 7.4e9), fits(3840, 2160, 6.6e9), fits(3840, 2160, 5e9), fits(320, 200, 1e8)], [3, 3, 2, 1, undefined, undefined])
  const { rays, maxBuffer } = gpu!, usage = rays?.usage
  try {
    for (const reach of [2, 1, undefined]) {
      // Cuánta memoria hay que decir que queda para que salga eso (con Dawn no se sabe, y manda el búfer más grande)
      if (rays) rays.usage = async () => ({ ...(await usage!.call(rays)), free: Array.from({ length: 4000 }, (_, i) => 1.1e9 - i * 1e5).find((free) => reachFor(W * H, maxBuffer, free)?.reach === reach)! })
      else gpu!.maxBuffer = reach === 2 ? 9e6 : reach ? 6e6 : 5e6
      const reel = await renderer.reel(W, H)
      assert.equal(reel?.how.reach, reach)
      reel?.close()
      if (!reach) continue
      const r = await rate(state, 2, 6, 3)
      assert.ok(mean(r.made) < mean(r.usual), `con ${reach} a cada lado: ${JSON.stringify(r)}`)
    }
    // Y cada uno con sus muestras, no con las que juntaría entre todos
    const { frame } = renderer, seen: (number | undefined)[] = []
    renderer.frame = (scene, how) => (seen.push(how.gpuSamples), frame(scene, how))
    assert.equal((await roll(state, 0, 2, 8, { card: { gpuSamples: 42, loneSamples: 8 } }).finally(() => (renderer.frame = frame))).length, 2)
    assert.deepEqual(seen, [8, 8])
  } finally {
    gpu!.maxBuffer = maxBuffer
    if (rays) rays.usage = usage!
  }
  if (rays) assert.ok((await rays.usage()).free! > 1e8)
})
