// Cielo, fotos de entorno, objetivo y retoques: lo que convierte luz calculada en una fotografía. Con números exactos
// donde hay fórmula y, en lo demás, comparando los dos trazadores.

import { test, after } from "node:test"
import assert from "./asegura.ts"
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Kulture } from "../src/engine.ts"
import { closeGpu, gpuUnavailableReason, openGpu } from "../src/gpu/device.ts"
import { GpuTracer } from "../src/gpu/tracer.ts"
import { DEFAULT_SCENE, sharpRange } from "../src/core/scene.ts"
import { normalizeColor } from "../src/core/schema.ts"
import type { State } from "../src/core/doc.ts"
import { envRadiance, makeEnv } from "../src/render/env.ts"
import { imageEnv, packRGB, readHDR, unpackRGB, writeHDR } from "../src/render/hdr.ts"
import { makeContext, traceTile } from "../src/render/integrator.ts"
import { createFilm, develop, glow } from "../src/render/post.ts"
import { packScene, type PackOptions } from "../src/render/scene.ts"
import { makeSky } from "../src/render/sky.ts"
import { sample1D } from "../src/render/sampler.ts"
import { AGX_CONTRAST, blackbody, encode255, makeToner, toneMap, whiteBalance } from "../src/render/tone.ts"
import { linearToSrgb } from "../src/tex/color.ts"
import type { Film, PackedScene } from "../src/render/types.ts"

const gpu = await openGpu()
const skip = gpu ? false : `sin tarjeta gráfica: ${gpuUnavailableReason()}`
after(() => closeGpu())

const fresh = () => new Kulture(mkdtempSync(join(tmpdir(), "kulture-")))
const rnd = (i: number, k: number) => sample1D(i, k, 4711)
const lum = (c: ArrayLike<number>, o = 0) => 0.2126 * c[o] + 0.7152 * c[o + 1] + 0.0722 * c[o + 2]
function apply(k: Kulture, ops: any[]): any {
  const r: any = k.do({ ops })
  assert.ok(r.ok, JSON.stringify(r.error))
  return r
}
function pack(ops: any[], change: (s: State) => State, opts: PackOptions): PackedScene {
  const k = fresh()
  apply(k, ops)
  return packScene(change(k.doc.state), opts).scene
}
function onCpu(scene: PackedScene, samples: number): Film {
  const film = createFilm(scene.width, scene.height, false, scene.camera.lensR > 0)
  traceTile(makeContext(scene), film, 0, 0, scene.width, scene.height, 0, samples)
  return film
}

test("cielo: azul a mediodía, rojo al ponerse el sol y con la luz que toca", () => {
  const sky = (elevation: number, haze = 1) => makeSky({ elevation, azimuth: 0, haze, size: 0.53 })
  const settings = { ...DEFAULT_SCENE.environment, preset: "sky" as const, strength: 1 }
  const c = new Float64Array(3)
  const noon = sky(50), env = makeEnv(settings, noon.map)
  envRadiance(env, 0, 0, 1, c)
  assert.ok(c[2] > 2 * c[0] && c[2] > c[1] && c[1] > c[0], `cenit azul: ${[...c]}`)
  // Lo que da la bóveda a un suelo despejado: entre un 8 y un 35 % de lo que da el sol de cara (medido en días claros)
  let E = 0
  const n = 60
  for (let j = 0; j < n; j++) for (let i = 0; i < 2 * n; i++) {
    const th = ((j + 0.5) / n) * (Math.PI / 2), ph = ((i + 0.5) / n) * Math.PI
    envRadiance(env, Math.sin(th) * Math.cos(ph), Math.sin(th) * Math.sin(ph), Math.cos(th), c)
    E += lum(c) * Math.cos(th) * Math.sin(th) * (Math.PI / 2 / n) * (Math.PI / n)
  }
  const ratio = E / lum(noon.sun.irradiance)
  assert.ok(ratio > 0.08 && ratio < 0.35, `cielo/sol ${ratio}`)
  const red = (e: number) => { const s = sky(e).sun.irradiance; return s[0] / Math.max(1e-6, s[2]) }
  assert.ok(red(60) < 1.6 && red(15) > 1.6 && red(3) > 8, `rojo/azul del sol: ${red(60)}, ${red(15)}, ${red(3)}`)
  let last = Infinity
  for (const e of [60, 30, 12, 5, 1, -0.6]) {
    const l = lum(sky(e).sun.irradiance)
    assert.ok(l < last, `a ${e}° el sol da menos que más arriba`)
    last = l
  }
  assert.equal(last, 0, "puesto del todo, el sol no alumbra")
  assert.ok(lum(sky(20, 4).sun.irradiance) < lum(sky(20, 0.5).sun.irradiance), "la bruma apaga el sol")
  // El cielo es más claro cerca del sol: comprueba de paso la orientación (azimut 0 = −Y)
  const low = makeEnv(settings, sky(10).map), a = new Float64Array(3), b = new Float64Array(3)
  envRadiance(low, 0, -Math.cos(0.17), Math.sin(0.17), a)
  envRadiance(low, 0, Math.cos(0.17), Math.sin(0.17), b)
  assert.ok(lum(a) > 3 * lum(b), "brilla alrededor del sol")
})

test("foto HDR: ida y vuelta sin perder brillo y bien orientada", () => {
  const p = new Float64Array(3)
  for (let i = 0; i < 2000; i++) {
    const s = Math.pow(2, rnd(i, 4) * 24 - 10), c = [rnd(i, 1) * s, rnd(i, 2) * s, rnd(i, 3) * s], m = Math.max(...c)
    unpackRGB(packRGB(c[0], c[1], c[2]), p)
    for (let k = 0; k < 3; k++) assert.ok(Math.abs(p[k] - c[k]) <= m / 500, `${c} → ${[...p]}`)
  }
  unpackRGB(packRGB(-1, NaN, 1e9), p)
  assert.deepEqual([...p], [0, 0, 65408], "lo imposible se recorta")
  // Una mancha en cada sitio: el centro de la foto es lo que se ve al mirar hacia +Y; su derecha, hacia +X
  const W = 64, H = 32, rgb = new Float32Array(W * H * 3).fill(0.01)
  const spot = (cx: number, cy: number, c: number) => { for (let y = cy - 2; y < cy + 2; y++) for (let x = cx - 2; x < cx + 2; x++) rgb[(y * W + ((x + W) % W)) * 3 + c] = 900 }
  spot(W / 2, H / 2, 0)
  spot((3 * W) / 4, H / 2, 1)
  spot(W / 4, H / 4, 2)
  const file = readHDR(writeHDR(W, H, rgb))
  assert.equal(file.width, W)
  for (let i = 0; i < W * H; i++) {
    const m = Math.max(rgb[i * 3], rgb[i * 3 + 1], rgb[i * 3 + 2])
    for (let k = 0; k < 3; k++) assert.ok(Math.abs(file.rgb[i * 3 + k] - rgb[i * 3 + k]) <= m / 128)
  }
  const map = imageEnv(file), env = makeEnv({ ...DEFAULT_SCENE.environment, preset: "image" }, map)
  const at = (x: number, y: number, z: number) => { envRadiance(env, x, y, z, p); return [...p] }
  assert.ok(at(0, 1, 0)[0] > 800, "el centro, al fondo")
  assert.ok(at(1, 0, 0)[1] > 800, "a la derecha, +X")
  const d = Math.SQRT1_2
  assert.ok(at(-d, 0, d)[2] > 800, "a la izquierda y arriba")
  assert.ok(at(0, -1, 0).every((v) => v < 0.1), "detrás de la cámara, nada")
  const turned = makeEnv({ ...DEFAULT_SCENE.environment, preset: "image", rotation: 90 }, map)
  envRadiance(turned, -1, 0, 0, p)
  assert.ok(p[0] > 800, "girar 90° lleva el fondo (+Y) a −X")
  assert.throws(() => readHDR(new Uint8Array([1, 2, 3])), /Radiance/)
  assert.throws(() => readHDR(writeHDR(W, H, rgb).slice(0, 900)), /cortado|dañados/)
})

test("objetivo: nítido donde enfoca y, fuera, el círculo de desenfoque de la fórmula", () => {
  // Medio plano que tapa la mitad derecha de la imagen, de frente a una cámara a 2 m
  const ops = (focus: number, fstop: number | null) => [
    { op: "mesh.box", name: "pantalla", size: [4, 0.001, 8], at: [2, 0, 0] },
    { op: "camera.create", name: "c", at: [0, -2, 0], lookAt: [0, 0, 0], lens: 50, fstop, focus: [0, -2 + focus, 0] },
    { op: "scene.set", floor: "none", aspect: 1 },
  ]
  const S = 256, W = 81
  const cover = (focus: number, fstop: number | null) => {
    const f = onCpu(pack(ops(focus, fstop), (s) => s, { width: W, height: 9 }), S)
    return Float64Array.from({ length: W }, (_, x) => { let a = 0; for (let y = 0; y < 9; y++) a += f.alpha[y * W + x]; return a / (9 * S) })
  }
  const sharp = cover(2, 1.4)
  assert.ok(sharp[38] < 0.01 && sharp[42] > 0.99, "enfocado, el borde es seco")
  assert.ok(Math.abs(sharp[40] - 0.5) < 0.03)
  // Enfocando a 1 m con f/0.8, el borde a 2 m se reparte en un círculo de radio R·|2 − 1|/1 sobre el plano a 2 m
  const R = 50 / 2000 / 0.8, tan = 0.36, px = W / 2 / (2 * tan), radius = R * px
  const c = cover(1, 0.8)
  const area = (h: number) => (h >= 1 ? 1 : h <= -1 ? 0 : 1 - (Math.acos(h) - h * Math.sqrt(1 - h * h)) / Math.PI)
  for (let x = 36; x <= 44; x++) {
    // Media del píxel: el borde está en x = 40.5
    let e = 0
    for (let k = 0; k < 16; k++) e += area((x + (k + 0.5) / 16 - 40.5) / radius) / 16
    assert.ok(Math.abs(c[x] - e) < 0.03, `píxel ${x}: ${c[x]} ≈ ${e} (radio ${radius.toFixed(2)} px)`)
  }
  const none = cover(1, null)
  assert.ok(none[38] < 0.01 && none[42] > 0.99, "sin fstop todo sale nítido")
  // Lo que se le cuenta a la IA: profundidad de campo de los libros (50 mm, f/2.8, 2 m → de 1.87 a 2.15 m)
  const r = sharpRange(50, 2.8, 2)
  assert.ok(Math.abs(r.near - 1.875) < 0.01 && Math.abs(r.far - 2.142) < 0.01, JSON.stringify(r))
  assert.equal(sharpRange(24, 11, 3).far, Infinity)
})

test("curvas rápidas: iguales a las exactas; contraste, calidez y saturación hacen lo que dicen", () => {
  const a = new Float64Array(3), b = new Float64Array(3)
  for (const mode of ["agx", "neutral", "filmic"] as const) {
    const fast = makeToner(mode, 1.7, { contrast: 1.1, saturation: 1, warmth: 0 })
    let worst = 0
    for (let i = 0; i < 20000; i++) {
      const s = Math.pow(2, rnd(i, 1) * 16 - 10), r = s * rnd(i, 2), g = s * rnd(i, 3), l = s * rnd(i, 4)
      fast(r, g, l, a)
      toneMap(mode, r * 1.7, g * 1.7, l * 1.7, b, mode === "agx" ? 1.1 * AGX_CONTRAST : 1.1)
      for (let k = 0; k < 3; k++) worst = Math.max(worst, Math.abs(encode255(a[k]) - 255 * linearToSrgb(b[k])))
    }
    assert.ok(worst < 0.75, `${mode}: ${worst.toFixed(3)} niveles de 255`)
  }
  // El gris medio no se mueve al cambiar el contraste; lo claro sube y lo oscuro baja
  for (const mode of ["agx", "neutral", "filmic"] as const) {
    const at = (v: number, contrast: number) => { toneMap(mode, v, v, v, a, contrast); return a[1] }
    assert.ok(Math.abs(at(0.18, 1) - at(0.18, 1.6)) < 0.002, mode)
    assert.ok(at(0.6, 1.4) > at(0.6, 1) && at(0.03, 1.4) < at(0.03, 1), mode)
  }
  const warm = whiteBalance(0.5), cold = whiteBalance(-0.5)
  assert.ok(warm[0] > 1.05 && warm[2] < 0.8 && cold[0] < 0.95 && cold[2] > 1.15, `${warm} / ${cold}`)
  assert.deepEqual(whiteBalance(0), [1, 1, 1])
  makeToner("neutral", 1, { contrast: 1, saturation: 0, warmth: 0 })(0.5, 0.2, 0.1, a)
  assert.ok(Math.abs(a[0] - a[1]) < 1e-9 && Math.abs(a[1] - a[2]) < 1e-9, "sin saturación, gris")
  // Temperaturas de color: 6500 K es casi blanco y 2700 K, la bombilla de siempre (#ffa757 en las tablas de Charity)
  const k = blackbody(6500)
  assert.ok(Math.max(...k) / Math.min(...k) < 1.08)
  const hex = normalizeColor("2700K")!, v = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16))
  assert.ok(v[0] === 255 && Math.abs(v[1] - 0xa7) < 12 && Math.abs(v[2] - 0x57) < 14, hex)
  assert.equal(normalizeColor("200K"), null)
})

test("resplandor y viñeta: reparten u oscurecen la luz sin inventarla", () => {
  const W = 96, H = 64, src = new Float32Array(W * H * 3)
  src[(32 * W + 48) * 3 + 1] = 1000
  const g = glow(src, W, H)
  let sum = 0
  for (const v of g) sum += v
  assert.ok(Math.abs(sum / 1000 - 1) < 0.12, `conserva la luz: ${sum}`)
  const at = (x: number, y: number) => g[(y * W + x) * 3 + 1]
  assert.ok(at(48, 32) > at(52, 32) && at(52, 32) > at(56, 32) && at(56, 32) > at(64, 32) && at(64, 32) > 0, "cae con la distancia y llega lejos")
  const flat = glow(new Float32Array(W * H * 3).fill(0.7), W, H)
  assert.ok(flat.every((v) => Math.abs(v - 0.7) < 1e-4), "una imagen lisa queda igual, también en los bordes")
  // En el revelado: un punto quemado se ve alrededor; con la viñeta, las esquinas bajan y el centro no
  const film = createFilm(W, H)
  for (let i = 0; i < W * H; i++) {
    film.alpha[i] = 1
    const v = i === 32 * W + 48 ? 400 : 0.05
    for (let c = 0; c < 3; c++) {
      film.colorA[i * 3 + c] = v
      film.albedo[i * 3 + c] = 0.5
    }
  }
  const dev = (o: object) => develop(film, 1, { exposure: 0, tone: "neutral", background: "transparent", denoise: false, floor: false, ...o } as any).rgba
  const px = (rgba: Uint8Array, x: number, y: number) => rgba[(y * W + x) * 4]
  const plain = dev({ background: "#808080" }), bloom = dev({ background: "#808080", bloom: 1 }), dim = dev({ background: "#808080", vignette: 0.6 })
  assert.ok(px(bloom, 51, 32) > px(plain, 51, 32) + 25, `${px(bloom, 51, 32)} frente a ${px(plain, 51, 32)}`)
  assert.ok(px(dim, 0, 0) < px(plain, 0, 0) - 10 && Math.abs(px(dim, 40, 30) - px(plain, 40, 30)) <= 2)
})

test("operaciones: cielo con su sol, foto de entorno, apertura y retoques", async () => {
  const k = fresh()
  apply(k, [{ op: "mesh.box", name: "pieza", size: [0.4, 0.4, 0.4], at: [0, 0, 0.2] }, { op: "camera.frame", target: "pieza", azimuth: 20, lens: 85, fstop: 2.8, focus: "pieza" }])
  const cam = k.doc.state.objects.get("camara")!.camera!
  assert.equal(cam.fstop, 2.8)
  assert.equal(cam.focus, "pieza")
  const upd: any = k.do({ ops: [{ op: "camera.update", id: "camara", fstop: 8 }] })
  assert.ok(upd.results[0].sharp.from < upd.results[0].focusDistance && upd.results[0].sharp.to > upd.results[0].focusDistance, JSON.stringify(upd.results[0]))
  // Volver a encuadrar no pierde el enfoque
  apply(k, [{ op: "camera.frame", target: "pieza", azimuth: -30 }])
  assert.equal(k.doc.state.objects.get("camara")!.camera!.fstop, 8)
  // La cámara enfoca la cara que ve, no el centro
  const { camera } = packScene(k.doc.state, { width: 64, height: 48 })
  const eye = k.doc.state.objects.get("camara")!.t, dist = Math.hypot(eye[0], eye[1], eye[2] - 0.2)
  assert.ok((camera.focusDistance as number) < dist - 0.15 && (camera.focusDistance as number) > dist - 0.4, `${camera.focusDistance} de ${dist}`)

  apply(k, [{ op: "scene.environment", preset: "sky", sunElevation: 30, sunAzimuth: 90 }])
  const lights = (s: State) => packScene(s, { width: 32, height: 32 })
  let p = lights(k.doc.state)
  assert.equal(p.lights, 1, "el cielo trae su sol")
  assert.ok(Math.abs(p.scene.sun!.dir[0] - Math.cos(Math.PI / 6)) < 1e-6 && Math.abs(p.scene.sun!.dir[2] - 0.5) < 1e-6, "desde la derecha")
  apply(k, [{ op: "scene.environment", rotation: 90 }])
  p = lights(k.doc.state)
  assert.ok(p.scene.sun!.dir[1] > 0.8, "girar el entorno gira también el sol")
  const q: any = k.ask({ what: "lights" })
  assert.ok(q.sun.level > 1 && q.sun.level < 4, JSON.stringify(q.sun))
  // Con un sol puesto a mano no hay dos
  apply(k, [{ op: "light.create", type: "sun", name: "mio", at: [0, -5, 5], lookAt: [0, 0, 0], power: 3 }])
  assert.equal(lights(k.doc.state).lights, 1)
  assert.equal(lights(k.doc.state).scene.sun, null)
  // Y al pedir el cielo sin decir dónde está el sol, se coloca con él
  apply(k, [{ op: "scene.environment", preset: "color" }])
  const k2 = fresh()
  apply(k2, [{ op: "mesh.box", name: "a", size: 1 }, { op: "light.create", type: "sun", at: [5, 0, 5], lookAt: [0, 0, 0], power: 3 }, { op: "scene.environment", preset: "sky" }])
  const sun = k2.doc.state.scene.environment.sun!
  assert.ok(Math.abs(sun.azimuth - 90) < 0.5 && Math.abs(sun.elevation - 45) < 0.5, JSON.stringify(sun))

  // Foto: se busca dentro de proyectos/, y los errores dicen qué hacer
  const dir = join(k.root, "proyectos", "entornos")
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, "patio.hdr"), writeHDR(32, 16, new Float32Array(32 * 16 * 3).fill(2)))
  apply(k, [{ op: "scene.environment", image: "entornos/patio.hdr" }])
  assert.equal(k.doc.state.scene.environment.preset, "image")
  const r: any = await k.render({ width: 64, samples: 2, background: "environment", file: "foto.png", device: "cpu" })
  assert.ok(r.ok, JSON.stringify(r.error))
  apply(k, [{ op: "scene.environment", image: "entornos/patoi.hdr" }])
  await assert.rejects(k.render({ width: 64, samples: 2, device: "cpu" }), (e: any) => e.code === "not_found" && /patio\.hdr/.test(e.details.hint))
  // La proporción se puede pedir en el propio render, sin cambiar la escena
  await assert.rejects(k.render({ width: 64, aspect: "ancho" }), (e: any) => e.code === "bad_params" && /16:9/.test(e.details.hint))
  for (const bad of [{ op: "scene.environment", preset: "studio", sunElevation: 10 }, { op: "scene.environment", preset: "image", image: "foto.jpg" }, { op: "camera.update", id: "camara", fstop: 0.1 }, { op: "scene.set", bloom: 4 }, { op: "camera.update", id: "camara", focus: "nadie" }]) {
    const e: any = k.do({ ops: [bad] })
    assert.ok(!e.ok && e.error.message, JSON.stringify(bad))
  }
  // Lo guardado vuelve igual, y un documento de antes conserva su cielo sencillo
  apply(k, [{ op: "scene.environment", preset: "sky", sunElevation: 5 }, { op: "scene.set", contrast: 1.2, bloom: 0.4 }])
  const saved = JSON.stringify(k.doc.state.scene)
  await k.io({ action: "save", file: "cielo.kulture.json" })
  await k.io({ action: "new", force: true })
  await k.io({ action: "open", file: "cielo.kulture.json" })
  assert.equal(JSON.stringify(k.doc.state.scene), saved)
  await k.close()
})

test("GPU: cielo, foto de entorno y desenfoque dan la misma imagen que la CPU", { skip }, async () => {
  const W = 72, H = 48
  const ops = [
    { op: "mesh.box", name: "suelo", size: [12, 12, 0.1], at: [0, 0, -0.05] },
    { op: "mesh.sphere", name: "cerca", radius: 0.15, at: [-0.35, -0.9, 0.15], segments: 32, smooth: 180 },
    { op: "mesh.sphere", name: "bola", radius: 0.3, at: [0.1, 0, 0.3], segments: 48, smooth: 180 },
    { op: "mesh.box", name: "lejos", size: [0.5, 0.5, 1.4], at: [0.8, 2.6, 0.7] },
    { op: "material.create", name: "metal", color: "#c8c8c8", metallic: 1, roughness: 0.3 }, { op: "material.assign", target: "bola", material: "metal" },
    { op: "camera.create", name: "c", at: [0, -3, 0.8], lookAt: [0, 0, 0.35], lens: 50, fstop: 0.9, focus: "bola", blades: 6 },
    { op: "scene.set", background: "environment", floor: "none", aspect: 1.5 },
  ]
  const photo = new Float32Array(64 * 32 * 3)
  for (let i = 0; i < photo.length; i++) photo[i] = 0.2 + 0.6 * rnd(i, 1)
  for (let y = 6; y < 9; y++) for (let x = 40; x < 44; x++) for (let c = 0; c < 3; c++) photo[(y * 64 + x) * 3 + c] = 60
  const map = imageEnv({ width: 64, height: 32, rgb: photo })
  for (const [name, env, tol] of [
    ["cielo", { op: "scene.environment", preset: "sky", sunElevation: 25, sunAzimuth: -40, sunSize: 3 }, 0.03],
    ["foto", { op: "scene.environment", image: "x.hdr" }, 0.035],
  ] as const) {
    const scene = pack([...ops, env], (s) => s, { width: W, height: H, image: () => map })
    assert.ok(scene.camera.lensR > 0 && scene.envMap)
    const S = 256, G = 1024
    const cpu = onCpu(scene, S), t = await GpuTracer.create(gpu!, scene), film = createFilm(W, H, false, true)
    try {
      await t.trace(0, G)
      await t.read(film)
    } finally {
      t.dispose()
    }
    let sum = 0, n = 0, back = 0
    const cell = (f: Film, A: Float32Array, B: Float32Array | null, x: number, y: number, S: number) => {
      let v = 0
      for (let j = 0; j < 6; j++) for (let i = 0; i < 6; i++) { const o = ((y + j) * W + x + i) * 3; v += lum(A, o) + (B ? lum(B, o) : 0) }
      return v / S / 36
    }
    for (let y = 0; y < H; y += 6) for (let x = 0; x < W; x += 6) {
      const a = cell(cpu, cpu.colorA, cpu.colorB, x, y, S), b = cell(film, film.colorA, film.colorB, x, y, G)
      const p = cell(cpu, cpu.bg!, null, x, y, S), q = cell(film, film.bg!, null, x, y, G)
      sum += Math.abs(a - b) / Math.max(0.05, a, b)
      back += Math.abs(p - q) / Math.max(0.05, p, q)
      n++
    }
    assert.ok(sum / n < tol, `${name}: objetos, diferencia media ${((100 * sum) / n).toFixed(2)} %`)
    assert.ok(back / n < tol, `${name}: fondo, diferencia media ${((100 * back) / n).toFixed(2)} %`)
  }
})
