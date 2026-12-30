// Cielos grandes: nubes altas peinadas por el viento, el aire hasta lo lejos, el filtro polarizador y las sombras lavadas. Lo mismo en los dos trazadores
import { after, test } from "node:test"
import assert from "./asegura.ts"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Kulture } from "../src/engine.ts"
import { DEFAULT_AERIAL, DEFAULT_CLOUDS, DEFAULT_SCENE, DEFAULT_WISP, fogDensity, type AerialDef, type Clouds } from "../src/core/scene.ts"
import { openGpu, closeGpu } from "../src/gpu/device.ts"
import { GpuTracer } from "../src/gpu/tracer.ts"
import { aerialAlong, packAerial } from "../src/render/aerial.ts"
import { scattered, veilOf, VEIL_H, VEIL_W } from "../src/render/cirrus.ts"
import { envOnGround, envRadiance, envSeen, makeEnv } from "../src/render/env.ts"
import { makeContext, traceTile } from "../src/render/integrator.ts"
import { createFilm } from "../src/render/post.ts"
import { packScene } from "../src/render/scene.ts"
import { makeSky, sunDirection } from "../src/render/sky.ts"
import { makeToner } from "../src/render/tone.ts"
import type { Film, PackedScene } from "../src/render/types.ts"

const gpu = await openGpu()
after(() => closeGpu())
const fresh = (): any => new Kulture(mkdtempSync(join(tmpdir(), "kulture-cielo-")))
const settings = { ...DEFAULT_SCENE.environment, preset: "sky" as const, strength: 1 }
const sky = (more: object = {}) => makeSky({ elevation: 20, azimuth: 60, haze: 0.5, size: 0.53, ...more })
const one = (o: object): Clouds => ({ ...DEFAULT_CLOUDS, amount: 0, wisps: [{ ...DEFAULT_WISP, from: [100, 40], to: [130, 30], ...o } as any] })
const lum = (c: ArrayLike<number>) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]
/** Lo que tapa la carta en un rumbo y una altura (el cuadro más cercano). */
const cover = (m: Uint8Array, az: number, el: number): number => {
  const [x, y] = sunDirection(az, el), col = Math.floor((Math.atan2(y, x) / (2 * Math.PI)) * VEIL_W + VEIL_W) % VEIL_W
  return (m[Math.floor((el / 90) * VEIL_H) * VEIL_W + col] / 255) ** 2
}

test("un mechón cae donde se dice, tapa lo que se dice y solo ahí", () => {
  const m = veilOf(one({ width: 3, opacity: 0.6, soft: 0 })), all: number[] = []
  let out = 0
  for (let j = 0; j < VEIL_H; j += 2) for (let i = 0; i < VEIL_W; i += 2) {
    const v = (m[j * VEIL_W + i] / 255) ** 2
    if (v < 0.01) continue
    all.push(v)
    const el = ((j + 0.5) / VEIL_H) * 90, phi = ((i + 0.5) / VEIL_W) * 360, az = (phi + 90) % 360
    if (az < 97 || az > 133 || el < 26 || el > 44) out++
  }
  assert.ok(all.length > 1000, "hay fibras"), assert.equal(out, 0)
  const dense = all.sort((a, b) => a - b)[Math.floor(all.length * 0.98)]
  assert.ok(dense > 0.4 && dense < 0.75, `lo denso tapa ${dense}`)
  assert.equal(cover(m, 300, 40), 0)
  // Peinado: a lo largo del mechón cambia mucho menos que a lo ancho
  let along = 0, across = 0
  for (let t = 0.3; t < 0.7; t += 0.004) { const az = 100 + 30 * t, el = 40 - 10 * t + 2 * Math.sin(Math.PI * t), a = cover(m, az, el); (along += Math.abs(cover(m, az + 0.27, el - 0.09) - a)), (across += Math.abs(cover(m, az + 0.12, el + 0.25) - a)) }
  assert.ok(across > 1.3 * along, `${across} ${along}`)
})
test("los que salen solos van con el viento, repiten con la semilla y cubren más cuantos más se piden", () => {
  const c = { ...DEFAULT_CLOUDS, amount: 0.5, heading: 70 }, w = scattered(c)
  assert.deepEqual(w, scattered(c)), assert.notDeepEqual(w, scattered({ ...c, seed: 2 }))
  // En la capa plana, de la cola a la cabeza se va hacia donde sopla
  const flat = ([az, el]: readonly number[]) => { const d = sunDirection(az, el); return [d[0] / d[2], d[1] / d[2]] }, h = [Math.sin((70 * Math.PI) / 180), -Math.cos((70 * Math.PI) / 180)]
  for (const x of w) { const a = flat(x.to), b = flat(x.from), d = [b[0] - a[0], b[1] - a[1]]; assert.ok((d[0] * h[0] + d[1] * h[1]) / Math.hypot(d[0], d[1]) > 0.9) }
  const much = (amount: number) => veilOf({ ...c, amount }).reduce((s, v) => s + v * v, 0)
  assert.ok(much(0.8) > 1.5 * much(0.2))
})
test("las nubes se ven con detalle, dan luz difusas y no cambian el cielo limpio", () => {
  const clean = makeEnv(settings, sky().map), env = makeEnv(settings, sky({ clouds: one({ width: 8, opacity: 0.8, soft: 0.6 }) }).map), a = new Float64Array(3), b = new Float64Array(3), c = new Float64Array(3)
  envRadiance(clean, ...sunDirection(300, 40), a), envSeen(env, ...sunDirection(300, 40), b)
  for (let i = 0; i < 3; i++) assert.ok(Math.abs(a[i] / b[i] - 1) < 0.01)
  let seen = 0, mean = 0, bare = 0
  for (let az = 90; az < 140; az += 0.5) for (let el = 24; el < 46; el += 0.5) { const d = sunDirection(az, el); envSeen(env, ...d, a), envRadiance(env, ...d, b), envRadiance(clean, ...d, c), (seen += lum(a)), (mean += lum(b)), (bare += lum(c)) }
  assert.ok(mean > 1.05 * bare, "aclaran el cielo"), assert.ok(Math.abs(seen / mean - 1) < 0.03, `la luz es la de lo que se ve: ${seen / mean}`)
})
test("el polarizador oscurece el cielo a 90° del sol, no hacia él ni la luz que da", () => {
  const p = makeEnv(settings, sky({ polarizer: 0.6 }).map), n = makeEnv(settings, sky().map), a = new Float64Array(3), b = new Float64Array(3)
  const ratio = (az: number, el: number) => { const d = sunDirection(az, el); envSeen(p, ...d, a), envSeen(n, ...d, b); return lum(a) / lum(b) }
  assert.ok(ratio(150, 40) < 0.5), assert.ok(ratio(60, 24) > 0.95), assert.ok(ratio(150, 0.3) > 0.97, "en el horizonte no hay salto")
  const g = envOnGround(p), h = envOnGround(n)
  for (let i = 0; i < 3; i++) assert.ok(Math.abs(g[i] / h[i] - 1) < 1e-6)
})
test("la franja del horizonte se tiñe, y más arriba no", () => {
  const p = makeEnv(settings, sky({ belt: "#ffb0a0" }).map), n = makeEnv(settings, sky().map), a = new Float64Array(3), b = new Float64Array(3)
  const blue = (el: number) => { const d = sunDirection(200, el); envSeen(p, ...d, a), envSeen(n, ...d, b); return a[2] / a[0] / (b[2] / b[0]) }
  assert.ok(blue(0.4) < 0.5), assert.ok(blue(12) > 0.97)
})
test("la compensación de la cámara se suma a la de la escena y se anima con el tiempo", async () => {
  const k = fresh(), r = k.do({ ops: [{ op: "scene.set", exposure: -1, floor: "none" }, { op: "mesh.box", name: "caja" }, { op: "camera.create", name: "c", at: [0, -4, 1], lookAt: "caja" }, { op: "anim.keys", target: "c", clip: "luz", keys: [{ time: 0, exposure: 0, ease: "linear" }, { time: 2, exposure: 1 }] }, { op: "anim.play", target: "c", clip: "luz", start: 0 }] })
  assert.ok(r.ok, JSON.stringify(r.error))
  const ev = async (o: object) => { let s = await k.render({ camera: "c", width: 32, samples: 1, wait: true, device: "cpu", ...o }); while (s.status === "running") s = await k.render({ job: s.job, wait: true }); assert.ok(s.ok !== false, JSON.stringify(s.error)); return s.info.exposure.ev }
  assert.ok(Math.abs((await ev({ time: 1 })) + 0.5) < 0.02), assert.equal(await ev({ time: 2 }), 0)
  assert.equal(k.do({ ops: [{ op: "camera.create", name: "d", at: [0, -4, 1], lookAt: "caja", exposure: 0.5 }] }).ok, true), assert.equal(k.doc.state.objects.get("d").camera.exposure, 0.5)
  await k.close()
})
test("arriba hay menos aire: el cielo es más oscuro", () => {
  const at = (altitude: number) => { const o = new Float64Array(3); envRadiance(makeEnv(settings, sky({ altitude }).map), ...sunDirection(200, 60), o); return lum(o) }
  assert.ok(at(4000) < 0.8 * at(0)), assert.ok(at(8000) < 0.8 * at(4000))
})

test("el aire hasta lo lejos es la suma, paso a paso, de lo que pone cada metro", () => {
  const env = makeEnv(settings, sky().map), out = new Float64Array(6), lit = new Float64Array(3)
  const cases: [Partial<AerialDef>, number, number[], number][] = [[{ base: -500, height: 400, shade: [-100, 200] }, 2, [0.6, 0.5, -0.04], 9000], [{ base: 0, height: 300 }, 800, [0.3, 0.8, -0.1], 5000], [{ base: 100, height: 300, shade: [200, 600], blue: 3 }, 0, [0, 1, 0.08], 6000], [{ height: null, blue: 0 }, 50, [1, 0, 0], 20000],
    [{ base: -200, height: 900, shade: [0, 400], banks: [{ at: [-4000, 900, 100], size: [900, 1500, 400], opacity: 0.6 }] }, 300, [-1, 0.2, -0.05], 12000]]
  for (const [def, oz, dir, t] of cases) {
    const a = { ...DEFAULT_AERIAL, visibility: 15000, ...def }, l = Math.hypot(...dir), d = dir.map((v) => v / l), A = packAerial(a, env)!, s = fogDensity(a.visibility), sun = [0, 0, 0], T = [1, 1, 1], n = 40000, dt = t / n
    aerialAlong(A, env, 0, 0, oz, d[0], d[1], d[2], t, out)
    const z = Math.max(0.03, d[2]), h = Math.sqrt((1 - z * z) / (d[0] ** 2 + d[1] ** 2))
    envRadiance(env, d[0] * h, d[1] * h, z, lit)
    // Lo que tapa el jirón, por el camino más corto a través de su centro: `opacity`
    const thick = a.banks?.map((b) => { const q = d.map((v, i) => (2 * v) / b.size[i]); return (-Math.log(1 - b.opacity) * Math.hypot(...q)) / Math.sqrt(2 * Math.PI) }) ?? []
    for (let i = 0; i < n; i++) {
      const r = (i + 0.5) * dt, y = oz + d[2] * r, rho = y < a.base || a.height === null ? 1 : Math.exp(-(y - a.base) / a.height), w = !a.shade ? 1 : y < a.shade[0] ? 0 : 1 - Math.exp((-3 * (y - a.shade[0])) / (a.shade[1] - a.shade[0]))
      const fog = thick.reduce((x, k, j) => { const b = a.banks![j], p = [d[0] * r, d[1] * r, y].map((v, i) => ((v - b.at[i]) * 2) / b.size[i]); return x + k * Math.exp(-(p[0] ** 2 + p[1] ** 2 + p[2] ** 2) / 2) }, 0) * dt
      for (let c = 0; c < 3; c++) { const k = s * [550 / 630, 1, 550 / 465][c] ** a.blue * rho * dt + fog, q = Math.exp(-k); (sun[c] += T[c] * (1 - q) * (A[6 + c] + (lit[c] - A[6 + c]) * w)), (T[c] *= q) }
    }
    // Lo que deja pasar es exacto; la luz se reparte en dos trozos, y los jirones van delante de lo demás: se aparta poco
    for (let c = 0; c < 3; c++) assert.ok(Math.abs(out[c] - T[c]) < 3e-3, `deja pasar ${out[c]} y son ${T[c]}`), assert.ok(Math.abs(out[3 + c] - sun[c]) < (a.banks ? 0.12 : 0.08) * sun[c] + 2e-3, `pone ${out[3 + c]} y son ${sun[c]}`)
  }
})

/** Un muro oscuro lejos y otro cerca, y el cielo con sus nubes detrás. */
function outside(): PackedScene {
  const k = fresh(), r = k.do({ ops: [
    { op: "scene.environment", preset: "sky", sunElevation: 25, sunAzimuth: 60, altitude: 2000, polarizer: 0.4, clouds: { wisps: [{ from: [170, 20], to: [195, 14], width: 8, opacity: 0.8, soft: 0.5 }] } }, { op: "scene.aerial", visibility: 9000, base: -50, height: 600, shade: [10, 200], banks: [{ at: [900, 3000, 500], size: [1500, 800, 500], opacity: 0.7 }] },
    { op: "scene.set", floor: "none", background: "environment", exposure: 0 }, { op: "material.create", name: "oscuro", color: "#101010", roughness: 1 },
    { op: "mesh.box", name: "lejos", size: [3000, 10, 900], at: [-1700, 4000, 0], material: "oscuro" }, { op: "mesh.box", name: "cerca", size: [3, 1, 4], at: [3, 9, 0], material: "oscuro" }, { op: "camera.create", name: "c", at: [0, 0, 5], lookAt: [0, 100, 14], lens: 24 }] })
  assert.ok(r.ok, JSON.stringify(r.error))
  return packScene(k.doc.state, { width: 96, height: 64, camera: "c" } as any).scene
}
test("lo lejano se aclara y lo de cerca no, sin ruido, y la tarjeta dice lo mismo", async (t) => {
  const scene = outside(), spp = 32, film = createFilm(96, 64)
  traceTile(makeContext(scene), film, 0, 0, 96, 64, 0, spp)
  const at = (f: Film, x: number, y: number) => { let s = 0; for (let c = 0; c < 3; c++) s += (f.colorA[(y * 96 + x) * 3 + c] + f.colorB[(y * 96 + x) * 3 + c]) / spp; return s }
  assert.ok(at(film, 16, 36) > 4 * at(film, 68, 36), `${at(film, 16, 36)} ${at(film, 68, 36)}`)
  if (!gpu) return t.skip("sin tarjeta gráfica")
  const g = await GpuTracer.create(gpu, scene), other = createFilm(96, 64)
  await g.trace(0, spp), await g.read(other), g.dispose()
  let worst = 0
  for (let y = 0; y < 64; y += 3) for (let x = 0; x < 96; x += 3) { const a = at(film, x, y), b = at(other, x, y); if (film.alpha[y * 96 + x] > spp - 1e-3 && other.alpha[y * 96 + x] > spp - 1e-3) worst = Math.max(worst, Math.abs(a - b) / (0.03 + a)) }
  assert.ok(worst < 0.12, `se apartan ${worst}`)
})
test("las sombras lavadas pierden color sin perder luz, y las luces lo guardan", () => {
  const plain = makeToner("agx", 1, { contrast: 1, saturation: 1, warmth: 0 }), washed = makeToner("agx", 1, { contrast: 1, saturation: 1, warmth: 0, faded: 0.8 }), a = new Float64Array(3), b = new Float64Array(3)
  const lose = (k: number) => { plain(0.3 * k, 0.5 * k, 1 * k, a), washed(0.3 * k, 0.5 * k, 1 * k, b); assert.ok(Math.abs(lum(a) - lum(b)) < 1e-6); return (b[2] - b[0]) / (a[2] - a[0]) }
  assert.ok(lose(0.05) < 0.35), assert.ok(lose(4) > 0.9)
  const green = makeToner("agx", 1, { contrast: 1, saturation: 1, warmth: 0, tint: -0.5 })
  plain(0.18, 0.18, 0.18, a), green(0.18, 0.18, 0.18, b), assert.ok(b[1] > a[1] && b[0] < a[0] && b[2] < a[2])
})
test("los negros levantados suben lo oscuro sin color y apenas tocan lo claro", () => {
  const look = { contrast: 1, saturation: 0.7, warmth: -0.2 }, plain = makeToner("agx", 1, look), raised = makeToner("agx", 1, { ...look, lift: 0.02 }), a = new Float64Array(3), b = new Float64Array(3)
  raised(0, 0, 0, b), assert.ok(b[0] > 0.004 && Math.abs(b[0] - b[2]) < 1e-4, `el negro queda en ${[...b]}`)
  plain(2, 1.8, 1.5, a), raised(2, 1.8, 1.5, b), assert.ok(lum(b) / lum(a) < 1.01 && lum(b) >= lum(a))
})
test("quitar viveza deja viva una tela naranja y apaga lo demás igual que antes", () => {
  const look = { contrast: 1, saturation: 0.5, warmth: 0 }, dull = makeToner("agx", 1, look), kept = makeToner("agx", 1, { ...look, vivid: 0.5 }), a = new Float64Array(3), b = new Float64Array(3)
  dull(0.4, 0.13, 0.002, a), kept(0.4, 0.13, 0.002, b), assert.ok(b[2] < a[2] * 0.6 && b[0] > a[0], `la tela pasa de ${[...a]} a ${[...b]}`)
  dull(0.9, 0.7, 0.4, a), kept(0.9, 0.7, 0.4, b), assert.deepEqual([...b], [...a])
  const bare = makeToner("agx", 1, { ...look, saturation: 1 }), same = makeToner("agx", 1, { ...look, saturation: 1, vivid: 1 })
  bare(0.4, 0.13, 0.002, a), same(0.4, 0.13, 0.002, b), assert.deepEqual([...b], [...a])
})
test("se guarda, se quita y se explica cuando algo no vale", () => {
  const k = fresh(), ok = (op: object) => { const r = k.do({ ops: [op] }); assert.ok(r.ok, JSON.stringify(r.error)); return k.doc.state.scene }, bad = (op: object, path: string) => assert.equal(k.do({ ops: [op] }).error?.path, path)
  assert.equal(ok({ op: "scene.environment", sunElevation: 10, clouds: 0.4 }).environment.sun.clouds.amount, 0.4)
  assert.equal(ok({ op: "scene.environment", clouds: { heading: 200, wisps: [{ from: [10, 30], to: [20, 20] }] } }).environment.sun.clouds.wisps[0].width, DEFAULT_WISP.width)
  assert.equal(k.doc.state.scene.environment.sun.clouds.amount, 0.4), assert.equal(ok({ op: "scene.environment", clouds: null }).environment.sun.clouds, undefined)
  bad({ op: "scene.environment", clouds: { cantidad: 1 } }, "clouds.cantidad"), bad({ op: "scene.environment", clouds: { wisps: [{ from: [10, 30] }] } }, "clouds.wisps[0].to"), bad({ op: "scene.environment", clouds: 3 }, "clouds")
  assert.equal(ok({ op: "scene.aerial", visibility: 5000, shade: 30 }).aerial.height, DEFAULT_AERIAL.height), assert.deepEqual(k.doc.state.scene.aerial.shade, [30, 330]), assert.equal(ok({ op: "scene.aerial", shade: null }).aerial.shade, null)
  bad({ op: "scene.aerial", height: "alto" }, "height"), bad({ op: "scene.aerial", shade: [3, 1] }, "shade"), bad({ op: "scene.aerial", banks: [{ at: [0, 0] }] }, "banks[0]"), assert.equal(ok({ op: "scene.aerial", off: true }).aerial, null)
})
