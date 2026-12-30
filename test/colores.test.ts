// Los colores que no son pigmento: la lámina fina (pompas, aceite, acero calentado) y el vidrio que separa los colores. Contra la óptica
// calculada aparte, color a color del espectro; sin crear ni perder luz; y lo mismo en los dos trazadores. Y lo que se ve a través de un
// vidrio o en un espejo cuando el fondo es el entorno: el mismo suelo que fuera, con las sombras de su color.

import { test, after } from "node:test"
import assert from "./asegura.ts"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Kulture } from "../src/engine.ts"
import type { State } from "../src/core/doc.ts"
import { DEFAULT_SCENE } from "../src/core/scene.ts"
import { closeGpu, gpuUnavailableReason, openGpu } from "../src/gpu/device.ts"
import { GpuTracer } from "../src/gpu/tracer.ts"
import { makeContext, traceTile } from "../src/render/integrator.ts"
import { createFilm } from "../src/render/post.ts"
import { packScene } from "../src/render/scene.ts"
import { envRadiance, makeEnv } from "../src/render/env.ts"
import { filmReflectance, iorAt, waveWeight } from "../src/render/thinfilm.ts"
import { compileTexture } from "../src/tex/eval.ts"
import type { Film, PackedScene } from "../src/render/types.ts"

const gpu = await openGpu(), skip = gpu ? false : `sin tarjeta gráfica: ${gpuUnavailableReason()}`
const roots: string[] = []
after(async () => {
  await closeGpu()
  for (const r of roots) rmSync(r, { recursive: true, force: true })
})
const fresh = (): Kulture => (roots.push(mkdtempSync(join(tmpdir(), "kulture-colores-"))), new Kulture(roots.at(-1)!))
const scene = (ops: object[], change: (s: State) => State = (s) => s, size: { width: number; height: number; view?: string } = { width: 24, height: 24 }): PackedScene => {
  const k = fresh(), r = k.do({ ops } as any) as any
  assert.ok(r.ok, JSON.stringify(r.error))
  return packScene(change(k.doc.state), { view: "front", ...size }).scene
}
const white = (s: State): State => ({ ...s, scene: { ...s.scene, floor: "none", environment: { ...DEFAULT_SCENE.environment, preset: "color", top: "#ffffff", horizon: "#ffffff", bottom: "#ffffff" } } })
const cpu = async (s: PackedScene, n: number): Promise<Film> => { const f = createFilm(s.width, s.height); traceTile(makeContext(s), f, 0, 0, s.width, s.height, 0, n); return f }
const card = async (s: PackedScene, n: number): Promise<Film> => { const f = createFilm(s.width, s.height), t = await GpuTracer.create(gpu!, s); await t.trace(0, n); await t.read(f); t.dispose(); return f }
/** El color medio de un cuadro en el centro. */
const centre = (f: Film, n: number, half = 3): number[] => {
  const c = [0, 0, 0], m = f.width / 2
  for (let y = m - half; y < m + half; y++) for (let x = m - half; x < m + half; x++) for (let k = 0; k < 3; k++) c[k] += (f.colorA[(y * f.width + x) * 3 + k] + f.colorB[(y * f.width + x) * 3 + k]) / n / (4 * half * half)
  return c
}

/** Una lámina en el aire, onda a onda (las fórmulas de Fresnel y de Airy) y sumada con los ojos de la CIE. Nada de esto sale del trazador. */
function airy(thickness: number, n: number, cos: number, n3 = 1): number[] {
  const lobe = (x: number, m: number, a: number, b: number): number => Math.exp(-0.5 * ((x - m) / (x < m ? a : b)) ** 2), sum = [0, 0, 0], total = [0, 0, 0]
  const c2 = Math.sqrt(1 - (1 - cos * cos) / (n * n)), c3 = Math.sqrt(1 - (1 - cos * cos) / (n3 * n3))
  for (let w = 380; w <= 780; w += 1) {
    const xyz = [1.056 * lobe(w, 599.8, 37.9, 31) + 0.362 * lobe(w, 442, 16, 26.7) - 0.065 * lobe(w, 501.1, 20.4, 26.2), 0.821 * lobe(w, 568.8, 46.9, 40.5) + 0.286 * lobe(w, 530.9, 16.3, 31.1), 1.217 * lobe(w, 437, 11.8, 36) + 0.681 * lobe(w, 459, 26, 13.8)]
    let R = 0
    for (const s of [true, false]) {
      const r12 = s ? (cos - n * c2) / (cos + n * c2) : (n * cos - c2) / (n * cos + c2), r23 = s ? (n * c2 - n3 * c3) / (n * c2 + n3 * c3) : (n3 * c2 - n * c3) / (n3 * c2 + n * c3), d = (4 * Math.PI * n * thickness * c2) / w
      const re = r12 + r23 * Math.cos(d), im = r23 * Math.sin(d), dr = 1 + r12 * r23 * Math.cos(d), di = r12 * r23 * Math.sin(d)
      R += (re * re + im * im) / (dr * dr + di * di) / 2
    }
    xyz.forEach((v, k) => ((sum[k] += v * R), (total[k] += v)))
  }
  // El blanco de igual energía, llevado al de la pantalla: lo que refleja todo por igual es gris
  const rgb = (X: number, Y: number, Z: number): number[] => [3.2404542 * X - 1.5371385 * Y - 0.4985314 * Z, -0.969266 * X + 1.8760108 * Y + 0.041556 * Z, 0.0556434 * X - 0.2040259 * Y + 1.0572252 * Z], even = rgb(1, 1, 1)
  return rgb(sum[0] / total[0], sum[1] / total[1], sum[2] / total[2]).map((v, c) => v / even[c])
}

test("la lámina fina da los colores de la óptica: pompas, y acero que pasa del pajizo al azul", () => {
  const out = new Float64Array(3)
  // De frente, casi exacto; de lado, a menos de la décima parte de lo que devuelve
  for (const [cos, n, n3, mean, most] of [[1, 1.33, 1, 0.004, 0.016], [0.6, 1.33, 1, 0.012, 0.026], [1, 2.4, 6.9, 0.026, 0.05]]) {
    const f0 = ((n3 - 1) / (n3 + 1)) ** 2, off: number[] = []
    for (let t = 40; t <= 700; t += 20) {
      filmReflectance(cos, t, n, f0, f0, f0, out)
      off.push(Math.max(...airy(t, n, cos, n3).map((v, c) => Math.abs(v - out[c]))))
    }
    assert.ok(off.reduce((a, b) => a + b, 0) / off.length < mean && Math.max(...off) < most, `a ${cos}, lámina ${n} sobre ${n3}: de media ${off.reduce((a, b) => a + b, 0) / off.length}, como mucho ${Math.max(...off)}`)
  }
  const steel = (t: number): number[] => (filmReflectance(1, t, 2.4, 0.55, 0.56, 0.58, out), [...out]), [straw, blue] = [steel(28), steel(62)]
  assert.ok(straw[0] > straw[1] && straw[1] > 1.2 * straw[2], `pajizo: ${straw}`)
  assert.ok(blue[2] > 3 * blue[1] && blue[2] > 3 * blue[0], `azul: ${blue}`)
  // Sin lámina, lo de siempre; y de canto, todo
  filmReflectance(1, 0, 1.33, 0.04, 0.5, 0.9, out)
  assert.ok([0.04, 0.5, 0.9].every((v, c) => Math.abs(out[c] - v) < 0.01), `${[...out]}`)
  filmReflectance(0.001, 400, 1.33, 0.04, 0.04, 0.04, out)
  assert.ok(out.every((v) => v > 0.97), `${[...out]}`)
})

test("el vidrio separa los colores lo que dice su número de Abbe, y un camino de un solo color pesa uno de media", () => {
  for (const [n, abbe] of [[1.5168, 64.2], [2.417, 55.3], [1.7847, 25.7]]) assert.ok(Math.abs((n - 1) / (iorAt(n, 20 / abbe, 486.1) - iorAt(n, 20 / abbe, 656.3)) - abbe) < 0.05, `${n}`)
  assert.ok(iorAt(1.5, 0.5, 420) > iorAt(1.5, 0.5, 587.6) && Math.abs(iorAt(1.5, 0.5, 587.6) - 1.5) < 1e-4)
  const w = new Float64Array(3), mean = [0, 0, 0]
  for (let i = 0; i < 2000; i++) (waveWeight(400 + (300 * (i + 0.5)) / 2000, w), w.forEach((v, c) => (mean[c] += v / 2000)))
  assert.ok(mean.every((v) => Math.abs(v - 1) < 1e-3), `${mean}`)
  waveWeight(640, w)
  assert.ok(w[0] > 1 && w[2] < 0.05)
  waveWeight(455, w)
  assert.ok(w[2] > 2 && w[1] < 0.3)
})

const ball = (m: object): object[] => [{ op: "mesh.sphere", name: "bola", radius: 0.5, kind: "ico", subdivisions: 4, smooth: 180 }, { op: "material.create", name: "m", ...m }, { op: "material.assign", target: "bola", material: "m" }]
async function furnace(shoot: typeof cpu, n: number): Promise<void> {
  const out = new Float64Array(3)
  // De frente en una luz uniforme se ve justo lo que devuelve; y lo que no devuelve un vidrio lo deja pasar: nada se pierde ni se crea
  for (const film of [120, 300, 520]) {
    filmReflectance(1, film, 1.4, 0.7, 0.6, 0.5, out)
    const c = centre(await shoot(scene(ball({ color: [0.8544, 0.7977, 0.7354], metallic: 1, roughness: 0.05, film, filmIor: 1.4 }), white), n), n, 1)
    assert.ok(c.every((v, k) => Math.abs(v - out[k]) < 0.035), `metal con ${film} nm: ${c} y ${[...out]}`)
  }
  for (const m of [{ film: 380, ior: 1, filmIor: 1.33 }, { film: 380, ior: 1.5 }, { dispersion: 0.8, ior: 1.7 }]) {
    const c = centre(await shoot(scene(ball({ color: "#ffffff", roughness: 0, transmission: 1, ...m }), white), n * 4), n * 4)
    assert.ok(c.every((v) => Math.abs(v - 1) < 0.05), `${JSON.stringify(m)}: ${c}`)
  }
}
test("ni crean ni pierden luz", () => furnace(cpu, 192))
test("GPU: ni crean ni pierden luz", { skip }, () => furnace(card, 1024))

test("GPU: la misma imagen que la CPU con una pompa, un cristal que separa los colores y aceite a aguas", { skip }, async () => {
  const s = scene([
    { op: "mesh.sphere", name: "pompa", radius: 0.3, at: [-0.75, 0, 0.35], smooth: 180 }, { op: "material.create", name: "jabon", color: "#ffffff", roughness: 0, transmission: 1, ior: 1, film: 420 }, { op: "material.assign", target: "pompa", material: "jabon" },
    { op: "mesh.sphere", name: "gema", radius: 0.3, segments: 8, rings: 5, at: [0, -0.2, 0.32] }, { op: "material.create", name: "cristal", color: "#ffffff", roughness: 0, transmission: 1, ior: 1.7, dispersion: 1.2 }, { op: "material.assign", target: "gema", material: "cristal" },
    { op: "mesh.box", name: "charco", size: [0.6, 0.6, 0.1], at: [0.8, 0, 0.1], rotate: [50, 0, 0] }, { op: "material.create", name: "aceite", color: "#0b0b0d", roughness: 0.1, ior: 1.33, film: 200, filmIor: 1.6, layers: [{ name: "aguas", set: { film: 700 }, mask: { noise: { size: 0.3 } } }] }, { op: "material.assign", target: "charco", material: "aceite" },
    { op: "mesh.box", name: "rayas", size: [2.6, 0.05, 1.2], at: [0, 0.9, 0.5] }, { op: "material.create", name: "carta", color: "#111111", layers: [{ name: "b", set: { color: "#f4f4f4" }, mask: { stripes: { size: 0.2, axis: "x" } } }] }, { op: "material.assign", target: "rayas", material: "carta" },
    { op: "light.create", name: "panel", type: "area", at: [-1.5, -2, 2], lookAt: [0, 0, 0.3], power: 120, size: [1, 1] },
  ], (s) => s, { width: 72, height: 36 })
  const a = await cpu(s, 512), b = await card(s, 2048)
  let sum = 0, all = 0, tinted = 0
  for (let y = 0; y < 36; y += 6) for (let x0 = 0; x0 < 72; x0 += 6) for (let c = 0; c < 3; c++) {
    let p = 0, q = 0
    for (let j = 0; j < 6; j++) for (let i = 0; i < 6; i++) { const k = ((y + j) * 72 + x0 + i) * 3 + c; (p += (a.colorA[k] + a.colorB[k]) / 512), (q += (b.colorA[k] + b.colorB[k]) / 2048) }
    sum += Math.abs(p - q)
    all += q
  }
  assert.ok(sum / all < 0.035, `se apartan un ${((100 * sum) / all).toFixed(2)} %`)
  // Y cada cosa por su lado, en todo lo que ocupa
  s.objects.forEach((o, k) => {
    const p = [0, 0, 0], q = [0, 0, 0]
    for (let i = 0; i < 72 * 36; i++) if (a.objId[i] === k + 1) for (let c = 0; c < 3; c++) (p[c] += (a.colorA[i * 3 + c] + a.colorB[i * 3 + c]) / 512), (q[c] += (b.colorA[i * 3 + c] + b.colorB[i * 3 + c]) / 2048)
    assert.ok(p.every((v, c) => Math.abs(v - q[c]) < 0.03 * q[c]), `${o.id}: en la CPU ${p} y en la tarjeta ${q}`)
  })
  // Y tienen color, sin que nada en la escena lo tenga
  for (let i = 0; i < 72 * 36; i++) { const [r, g, l] = [0, 1, 2].map((c) => b.colorA[i * 3 + c] + b.colorB[i * 3 + c]); if (Math.max(r, g, l) > 1.25 * Math.min(r, g, l) && Math.max(r, g, l) > 40) tinted++ }
  assert.ok(tinted > 30, `${tinted} píxeles con color`)
})

/** Un prisma fino delante de una carta mitad blanca y mitad negra: cada color ve el borde en otro sitio. Rayos paralelos, así que se calcula a mano. */
async function prism(shoot: typeof cpu, n: number): Promise<void> {
  const V = 2.4, N0 = 1.5, angle = (20 * Math.PI) / 180, far = 2, W = 64, wide = 0.32
  // La cara de delante, de frente a los rayos (van hacia +Y); la de atrás, inclinada. Lo que mide un rayo de lado al llegar a la carta
  const shift = (nm: number): number => far * Math.tan(Math.asin(iorAt(N0, V, nm) * Math.sin(angle)) - angle)
  const s = scene([
    { op: "mesh.shape", name: "prisma", outline: [[-0.4, 0], [0.4, 0], [0.4, 0.8 * Math.tan(angle)]], depth: 1, at: [0, 0, 0] }, { op: "material.create", name: "cristal", color: "#ffffff", roughness: 0, transmission: 1, ior: N0, dispersion: V }, { op: "material.assign", target: "prisma", material: "cristal" },
    { op: "mesh.plane", name: "carta", size: [4, 4], at: [2 + shift(587.6), far, 0], rotate: [90, 0, 0] }, { op: "material.create", name: "luz", color: "#000000", specular: 0, emissive: "#ffffff", emissiveStrength: 1 }, { op: "material.assign", target: "carta", material: "luz" },
    { op: "camera.create", name: "ojo", at: [0, -2, 0], lookAt: [0, 0, 0], ortho: wide, active: true },
  ], (st) => ({ ...st, scene: { ...white(st).scene, environment: { ...white(st).scene.environment, strength: 0 } } }), { width: W, height: 8, view: undefined }), f = await shoot(s, n)
  // Dónde queda, por canal, el borde: lo que hay de blanco. La carta empieza en `shift(587.6)` y el grueso del prisma mueve poco
  const sum = [0, 0, 0], full = [0, 0, 0], want = [0, 0, 0], w = new Float64Array(3)
  for (let y = 0; y < 8; y++) for (let x = 0; x < W; x++) for (let c = 0; c < 3; c++) {
    const v = (f.colorA[(y * W + x) * 3 + c] + f.colorB[(y * W + x) * 3 + c]) / n / 8
    sum[c] += v
    if (x >= W - 8) full[c] += v / 8
  }
  for (let i = 0; i < 300; i++) {
    const nm = 400.5 + i
    // El rayo sale por la cara inclinada en x, a far − (x + 0.4) · tan(20°) de la carta: ve blanco si llega más allá del borde
    const tan = Math.tan(Math.asin(iorAt(N0, V, nm) * Math.sin(angle)) - angle), edge = (shift(587.6) - (far - 0.4 * Math.tan(angle)) * tan) / (1 - Math.tan(angle) * tan)
    waveWeight(nm, w)
    for (let c = 0; c < 3; c++) want[c] += (w[c] * edge) / 300
  }
  const edge = sum.map((v, c) => wide / 2 - (v / full[c]) * (wide / W))
  assert.ok(want[0] - want[2] > 0.02, `el rojo y el azul deben separarse: ${want}`)
  assert.ok(edge.every((v, c) => Math.abs(v - edge[1] - (want[c] - want[1])) < 0.0016), `bordes en ${edge}; deben estar en ${want}`)
}
test("un prisma separa el rojo del azul lo que dice la ley de Snell", () => prism(cpu, 512))
test("GPU: un prisma separa el rojo del azul lo que dice la ley de Snell", { skip }, () => prism(card, 2048))

/** Una caja al sol sobre el suelo invisible, con el cielo de fondo. Negra: lo que ella rebota al suelo solo se ve tras el cristal. */
const outdoors = (extra: object[] = []): PackedScene => {
  const k = fresh(), r = k.do({ ops: [{ op: "mesh.box", name: "caja", size: 0.5, at: [0.45, 0.2, 0.25] }, { op: "material.create", name: "negro", color: "#000000", roughness: 1, specular: 0 }, { op: "material.assign", target: "caja", material: "negro" }, { op: "scene.environment", preset: "sky", sunElevation: 35, sunAzimuth: 60 }, { op: "scene.set", background: "environment", floorHeight: 0 }, { op: "camera.create", name: "ojo", at: [0, -3, 1.6], lookAt: [0, 0, 0], lens: 50, active: true }, ...extra] } as any) as any
  assert.ok(r.ok, JSON.stringify(r.error))
  return packScene(k.doc.state, { width: 48, height: 32 }).scene
}
/** Lo que se ve en un trozo de la imagen: la luz de los objetos y, detrás, el entorno con la sombra del suelo. */
function patch(s: PackedScene, f: Film, n: number, x0: number, y0: number, size = 4): number[] {
  const env = makeEnv(s.env, s.envMap, false), c = [0, 0, 0], e = new Float64Array(3), K = s.camera
  for (let y = y0; y < y0 + size; y++) for (let x = x0; x < x0 + size; x++) {
    const i = y * s.width + x, u = ((x + 0.5) / s.width) * 2 - 1, v = 1 - ((y + 0.5) / s.height) * 2, d = [0, 1, 2].map((q) => K.forward[q] + K.right[q] * K.tanX * u + K.up[q] * K.tanY * v), l = Math.hypot(...d)
    envRadiance(env, d[0] / l, d[1] / l, d[2] / l, e)
    for (let q = 0; q < 3; q++) c[q] += ((f.colorA[i * 3 + q] + f.colorB[i * 3 + q]) / n + (1 - f.alpha[i] / n) * e[q] * (f.shadowDen[i * 3 + q] > 0 ? f.shadowNum[i * 3 + q] / f.shadowDen[i * 3 + q] : 1)) / size ** 2
  }
  return c
}
async function sameFloor(shoot: typeof cpu, n: number): Promise<void> {
  const pane = [{ op: "mesh.box", name: "cristal", size: [6, 0.004, 6], at: [0, -2, 0.5] }, { op: "material.create", name: "nada", color: "#ffffff", roughness: 0, transmission: 1, ior: 1.001 }, { op: "material.assign", target: "cristal", material: "nada" }, { op: "object.transform", target: "cristal", rotate: [-28, 0, 0] }]
  const bare = outdoors(), seen = outdoors(pane), a = await shoot(bare, n), b = await shoot(seen, n)
  // El suelo al sol (abajo a la izquierda) y la sombra de la caja
  const sunny = [6, 24], shadow = shadowSpot(bare, a)
  for (const [x, y] of [sunny, shadow]) {
    const p = patch(bare, a, n, x, y), q = patch(seen, b, n, x, y)
    assert.equal(a.alpha[(y + 1) * 48 + x + 1], 0)
    assert.ok(b.alpha[(y + 1) * 48 + x + 1] > 0.99 * n, "el cristal está delante")
    assert.ok(p.every((v, c) => Math.abs(v - q[c]) < 0.06 * p[c] + 0.02 * patch(bare, a, n, sunny[0], sunny[1])[c]), `fuera ${p}, tras el cristal ${q}`)
  }
  // La sombra del sol no es gris: le queda la luz del cielo, más azul que el suelo de al lado
  const lit = patch(bare, a, n, sunny[0], sunny[1]), dark = patch(bare, a, n, shadow[0], shadow[1])
  assert.ok(dark[2] < 0.8 * lit[2] && dark[2] / dark[0] > 1.4 * (lit[2] / lit[0]), `al sol ${lit}, a la sombra ${dark}`)
}
/** Dónde está la sombra: el trozo de suelo con menos luz. */
function shadowSpot(s: PackedScene, f: Film): number[] {
  let best = [0, 0], least = Infinity
  for (let y = 0; y + 4 <= s.height; y++) for (let x = 0; x + 4 <= s.width; x++) {
    let sum = 0
    for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) { const k = (y + j) * s.width + x + i; sum += f.alpha[k] || !(f.shadowDen[k * 3] > 0) ? 1e9 : f.shadowNum[k * 3] / f.shadowDen[k * 3] }
    if (sum < least) (least = sum), (best = [x, y])
  }
  return best
}
test("con el entorno de fondo, el suelo se ve igual tras un cristal, y su sombra es azulada", () => sameFloor(cpu, 256))
test("GPU: con el entorno de fondo, el suelo se ve igual tras un cristal, y su sombra es azulada", { skip }, () => sameFloor(card, 1024))

async function glow(shoot: typeof cpu, n: number): Promise<void> {
  // Una bola encendida a medio metro del suelo, en una luz uniforme: tapa (r/h)² de lo que le llega a lo que tiene debajo, y le da lo suyo
  const s = scene([{ op: "mesh.sphere", name: "bombilla", radius: 0.2, at: [0, 0, 0.5], kind: "ico", subdivisions: 4, smooth: 180 }, { op: "material.create", name: "luz", color: "#000000", specular: 0, roughness: 1, emissive: "#ff0000", emissiveStrength: 5 }, { op: "material.assign", target: "bombilla", material: "luz" }, { op: "camera.create", name: "ojo", at: [0, -3, 0.5], lookAt: [0, 0, 0], lens: 400, active: true }], (st) => ({ ...st, scene: { ...white(st).scene, floor: "shadow", floorHeight: 0 } }), { width: 12, height: 12, view: undefined })
  const f = await shoot(s, n), num = [0, 0, 0], den = [0, 0, 0], out = new Float64Array(3)
  for (let i = 0; i < 144; i++) for (let c = 0; c < 3; c++) (num[c] += f.shadowNum[i * 3 + c]), (den[c] += f.shadowDen[i * 3 + c])
  assert.equal(f.alpha.filter((v) => v > 0).length, 0, "solo se ve suelo")
  num.forEach((v, c) => (out[c] = v / den[c]))
  // Lo que ocupa la bola vista desde cada punto del suelo que sale en la foto, pesado por su inclinación: r² · h / d³
  let part = 0
  for (let y = 0; y < 12; y++) for (let x = 0; x < 12; x++) {
    const K = s.camera, d = [0, 1, 2].map((q) => K.forward[q] + K.right[q] * K.tanX * ((x + 0.5) / 6 - 1) + K.up[q] * K.tanY * (1 - (y + 0.5) / 6)), k = -K.eye[2] / d[2]
    part += (0.2 ** 2 * 0.5) / Math.hypot(K.eye[0] + d[0] * k, K.eye[1] + d[1] * k, 0.5) ** 3 / 144
  }
  // El cielo da 1 y la bola 5, solo en rojo
  const want = [1 + 4 * part, 1 - part, 1 - part]
  assert.ok(part > 0.07 && want.every((v, c) => Math.abs(v - out[c]) < (c ? 0.006 : 0.02)), `sale ${[...out]} y debe ser ${want}`)
}
test("el suelo invisible recoge también la luz que le dan los objetos", () => glow(cpu, 256))
test("GPU: el suelo invisible recoge también la luz que le dan los objetos", { skip }, () => glow(card, 1024))

test("una capa que llena el relieve deja liso lo de debajo, juntas y fotos incluidas", async () => {
  const k = fresh(), size = 0.05, slab = (fill: number, mask?: object) => [
    { op: "material.create", name: `m${fill}${mask ? "z" : ""}`, color: "#808080", pieces: { size: [0.3, 0.3], by: "tiles", gap: 0.01, tilt: 0.05 }, layers: [{ name: "bultos", set: { height: 0.004 }, mask: { noise: { size } } }, { name: "agua", set: { roughness: 0.02, fill }, ...(mask ? { mask } : {}) }, { name: "hojas", set: { height: 0.001 }, mask: { noise: { size: 0.2, seed: 5 } } }] },
    { op: "mesh.plane", name: `p${fill}${mask ? "z" : ""}`, size: [2, 2] }, { op: "material.assign", target: `p${fill}${mask ? "z" : ""}`, material: `m${fill}${mask ? "z" : ""}` },
  ]
  const r = k.do({ ops: [...slab(0), ...slab(1), ...slab(0.5), ...slab(1, { gradient: { axis: "x", from: "49%", to: "51%" } })] } as any) as any
  assert.ok(r.ok, JSON.stringify(r.error))
  const s = packScene(k.doc.state, { width: 8, height: 8, view: "top" }).scene, g = new Float64Array(3), pts: { obj: number; slot: number; p: number[]; n: number[]; tri: number; lod: 0 | 1; foot: number }[] = []
  /** Lo que se inclina, de media, la superficie de un objeto en la mitad x > 0 o en la otra. */
  const slope = (name: string, side: number): number => {
    const o = s.objects.findIndex((v) => v.id === name), tex = compileTexture(s.objects[o].prep)
    let sum = 0
    for (let i = 0; i < 400; i++) {
      const u = side * (0.1 + 0.85 * ((i * 0.618034) % 1)), v = -0.95 + 1.9 * ((i * 0.754878) % 1)
      tex.heightGradient(0, u, v, 0, 0, 0, 1, 0, 1e-3, g)
      sum += Math.hypot(...g) / 400
      if (i % 8 === 0) pts.push({ obj: o, slot: 0, p: [u, v, 0].map(Math.fround), n: [0, 0, 1], tri: 0, lod: 0, foot: 0 })
    }
    return sum
  }
  const [none, full, half, there, away] = [slope("p0", 1), slope("p1", 1), slope("p0.5", 1), slope("p1z", 1), slope("p1z", -1)]
  // Queda lo que cae encima (las hojas), y nada de los bultos, las juntas ni lo torcido de las losas
  assert.ok(full < 0.06 * none, `con todo ${none}, lleno ${full}`)
  assert.ok(half > 0.42 * none && half < 0.6 * none, `a medias ${half}`)
  assert.ok(there < 0.06 * none && Math.abs(away - none) < 0.15 * none, `donde llena ${there}, y donde no ${away}`)
  if (!gpu) return
  const got = await GpuTracer.probe(gpu, s, pts as any)
  let off = 0
  pts.forEach((q, i) => {
    compileTexture(s.objects[q.obj].prep).heightGradient(0, q.p[0], q.p[1], q.p[2], 0, 0, 1, 0, Math.fround(1e-3), g)
    if (Math.max(...[0, 1, 2].map((c) => Math.abs(g[c] - got[i * 16 + 13 + c]))) > 0.03) off++
  })
  assert.ok(off <= 6, `la tarjeta da otra cosa en ${off} de ${pts.length} puntos`)
})
