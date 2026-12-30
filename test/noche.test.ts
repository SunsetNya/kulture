// La noche del cielo calculado (src/render/night.ts): estrellas, Vía Láctea y luna, la luz que da, y lo mismo en un espejo en el procesador y en la tarjeta.

import { after, test } from "node:test"
import assert from "./asegura.ts"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Kulture } from "../src/engine.ts"
import { closeGpu, gpuUnavailableReason, openGpu } from "../src/gpu/device.ts"
import { envSeen, makeEnv } from "../src/render/env.ts"
import { environmentImage, packScene } from "../src/render/scene.ts"
import { makeSky, sunDirection } from "../src/render/sky.ts"

const fresh = (): Kulture => new Kulture(mkdtempSync(join(tmpdir(), "kulture-noche-")))
const go = (k: Kulture, ...ops: object[]): any => { const r = k.do({ ops } as any) as any; assert.ok(r.ok, JSON.stringify(r.error)); return r.results.at(-1) }
const gpu = await openGpu(), skip = gpu ? false : `sin GPU: ${gpuUnavailableReason()}`
after(() => closeGpu())
/** Lo que se ve en una dirección del cielo de una escena. */
function look(k: Kulture, pixel = 5e-4): (azimuth: number, elevation: number) => [number, number, number] {
  const e = k.doc.state.scene.environment, env = makeEnv(e, environmentImage(e).map, false, pixel), out = new Float64Array(3)
  return (a, h) => { const d = sunDirection(a, h); envSeen(env, d[0], d[1], d[2], out); return [out[0]!, out[1]!, out[2]!] }
}

test("de noche salen estrellas, pocas vivas y muchas apenas; de día no, y un cielo de antes sigue igual", () => {
  const count = (o: object): number[] => {
    const k = fresh(), seen: number[] = []
    go(k, { op: "scene.environment", preset: "sky", ...o })
    const at = look(k)
    // Un trozo de cielo de 12 por 12 grados, a rejilla fina: lo que asoma sobre lo de alrededor
    for (let a = 0; a < 12; a += 0.02) for (let h = 50; h < 62; h += 0.06) seen.push(at(a, h)[1])
    return seen
  }
  const night = count({ sunElevation: -16 }), base = [...night].sort((a, b) => a - b)[night.length >> 1]!, over = (t: number): number => night.filter((v) => v > base + t).length
  assert.ok(over(0.02) > 60 && over(0.5) < 0.2 * over(0.02), `apenas ${over(0.02)}, vivas ${over(0.5)}`)
  const none = count({ sunElevation: -16, stars: 0 })
  assert.ok(Math.max(...none) < 0.01)
  const day = fresh()
  go(day, { op: "scene.environment", preset: "sky", sunElevation: 20 })
  assert.equal(day.doc.state.scene.environment.sun!.night, undefined, "de día no se apunta nada")
  assert.equal(makeSky({ elevation: -16, azimuth: 0, haze: 1, size: 0.53 }).map.night, undefined, "un documento de antes, sin noche, sigue sin ella")
  go(day, { op: "scene.environment", stars: 5 })
  assert.ok(Math.abs(look(day)(3, 55)[1] - look(day)(3.2, 55)[1]) < 0.02, "con el sol arriba no se ven, aunque se pidan")
})

test("la luna enseña la parte de cara que se pide, por su lado, y alumbra lo que le toca", () => {
  const lit = (phase: number): { part: number; side: number } => {
    const k = fresh()
    go(k, { op: "scene.environment", preset: "sky", sunElevation: -16, stars: 0, moon: { elevation: 40, azimuth: 0, phase, size: 6 } })
    const at = look(k)
    let on = 0, all = 0, side = 0
    for (let a = -4.5; a <= 4.5; a += 0.09) for (let h = 36.5; h <= 43.5; h += 0.09) if (Math.hypot(a * Math.cos((h * Math.PI) / 180), h - 40) < 2.85) { all++; if (at(a, h)[1] > 0.25) { on++; side += a } }
    return { part: on / all, side: side / Math.max(1, on) }
  }
  for (const p of [1, 0.5, 0.25]) assert.ok(Math.abs(lit(p).part - p) < 0.07, `pedida ${p}, sale ${lit(p).part}`)
  assert.ok(lit(0.4).side * lit(-0.4).side < 0, "en negativo, la otra media")
  // La luz: la de un sol, a su fuerza
  const lamp = (o: object): any => { const k = fresh(); go(k, { op: "scene.environment", preset: "sky", ...o }, { op: "mesh.box", name: "a" }); const { scene } = packScene(k.doc.state, { width: 8, height: 8 }); return { n: scene.lights.length, map: scene.envMap } }
  const dark = lamp({ sunElevation: -16 }), moonlit = lamp({ sunElevation: -16, moon: { elevation: 40, light: 0.1 } })
  assert.ok(moonlit.n > dark.n, "la luna es una luz más")
  const sun = makeSky({ elevation: 40, azimuth: 140, haze: 1, size: 0.53 }).sun.irradiance, moon = makeSky({ elevation: -16, azimuth: 0, haze: 1, size: 0.53, night: { stars: 1, moon: { elevation: 40, azimuth: 140, phase: 1, size: 0.53, light: 0.1 } } }).moon!.irradiance
  assert.ok(Math.abs(moon[1] / sun[1] - 0.095) < 0.002, `${moon[1]} de ${sun[1]}`)
  const k = fresh(), bad = (o: object): any => (k.do({ ops: [{ op: "scene.environment", preset: "sky", ...o }] } as any) as any).error
  assert.equal(bad({ moon: { fase: 1 } }).path, "moon.fase")
  assert.equal(bad({ moon: { phase: 3 } }).path, "moon.phase")
  go(k, { op: "scene.environment", preset: "sky", sunElevation: -12, moon: true })
  go(k, { op: "scene.environment", moon: null })
  assert.ok(!k.doc.state.scene.environment.sun!.night!.moon && k.doc.state.scene.environment.sun!.night!.stars === 1)
})

test("en un espejo se ve la misma noche en la tarjeta que en el procesador", { skip }, async () => {
  const shoot = async (force: boolean): Promise<Uint8Array> => {
    const k = fresh()
    go(k, { op: "scene.environment", preset: "sky", sunElevation: -16, moon: { elevation: 38, azimuth: 175, phase: 0.7, size: 8, light: 0.02 }, clouds: 0.3 }, { op: "scene.set", background: "#000000", floor: "none", bloom: 0, exposure: 2 }, { op: "material.create", name: "espejo", color: "#ffffff", metallic: 1, roughness: 0 }, { op: "mesh.plane", name: "agua", size: [40, 40], material: "espejo" }, { op: "camera.create", name: "c", at: [0, -3, 3], lookAt: [0, 0, 0.6], lens: 40 })
    const r = (await k.render({ camera: "c", width: 160, aspect: 1.3333, samples: 64, denoise: false, wait: true, ...(force ? { device: "cpu" } : {}) } as any)) as any
    assert.ok(r.ok !== false, JSON.stringify(r).slice(0, 300))
    const { readImage } = await import("../src/io/image.ts") as any
    return readImage(r.png).data
  }
  const a = await shoot(false), b = await shoot(true)
  let far = 0, bright = 0
  for (let i = 0; i < a.length; i++) { far += Math.abs(a[i]! - b[i]!) / a.length; if (a[i]! > 120 && i % 4 < 3) bright++ }
  assert.ok(bright > 300, `la luna se refleja: ${bright}`)
  assert.ok(far < 2.5, `se apartan ${far} de 255`)
})
