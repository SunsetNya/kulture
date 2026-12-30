// La lente que dobla las rectas (cámaras de acción): lo que dice la cuenta es lo que sale en la foto, en los dos trazadores, y un vídeo se junta igual de bien.
import { after, test } from "node:test"
import assert from "./asegura.ts"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Kulture } from "../src/engine.ts"
import { stateAtTime } from "../src/core/time.ts"
import { bent, eyeOf, fromImage, onImage, unbent } from "../src/core/eye.ts"
import { openGpu, closeGpu } from "../src/gpu/device.ts"
import { GpuTracer } from "../src/gpu/tracer.ts"
import { makeContext, traceTile } from "../src/render/integrator.ts"
import { createFilm } from "../src/render/post.ts"
import { packScene } from "../src/render/scene.ts"
import type { Film, PackedScene } from "../src/render/types.ts"

const gpu = await openGpu()
after(() => closeGpu())
const GOPRO = [-0.136, 0.027] as const
const fresh = (): any => new Kulture(mkdtempSync(join(tmpdir(), "kulture-lente-")))

test("doblar y enderezar son lo contrario, y un punto va y vuelve por la imagen", () => {
  for (let q = 0.01; q < 1.5; q += 0.07) { const r = q * bent(GOPRO, q * q); assert.ok(Math.abs(r * unbent(GOPRO, r * r) - q) < 1e-6, `${q}`) }
  assert.equal(unbent(undefined, 0.5), 1)
  const k = fresh(), r = k.do({ ops: [{ op: "camera.create", name: "c", at: [0, -3, 1], lookAt: [0, 0, 1], lens: 17.5, bend: "action" }] }); assert.ok(r.ok, JSON.stringify(r.error))
  const s = k.doc.state, e = eyeOf(s, s.objects.get("c")!, 16 / 9)
  for (const [x, y] of [[0.5, 0.5], [0.02, 0.03], [0.9, 0.2], [0.3, 0.97]]) { const [a, b, z] = onImage(e, fromImage(e, x, y, 4)); assert.ok(Math.hypot(a - x, b - y) < 1e-6 && Math.abs(z - 4) < 1e-9) }
  // En los bordes se ve más que con la lente perfecta de la misma focal
  const wide = fromImage(e, 1, 0.5, 1)[0], flat = fromImage({ ...e, bend: undefined }, 1, 0.5, 1)[0]; assert.ok(wide > 1.12 * flat, `${wide} ${flat}`)
  assert.equal(k.do({ ops: [{ op: "camera.update", id: "c", bend: null }] }).ok, true), assert.equal(eyeOf(k.doc.state, k.doc.state.objects.get("c")!, 1).bend, undefined)
  assert.equal(k.do({ ops: [{ op: "camera.update", id: "c", bend: [1, 2, 3] }] }).error?.path, "bend")
})

/** Lo más que se aparta cada bolita encendida de donde dice la cuenta, en píxeles. */
async function off(trace: (scene: PackedScene, spp: number) => Film | Promise<Film>): Promise<number> {
  const k = fresh(), at = [[0, 0, 0], [2.6, 0, 1.2], [-2.6, 0, -1.2], [2.4, 0, -1], [-1.4, 0, 1.1]], W = 480, H = 270, spp = 24
  const r = k.do({ ops: [{ op: "scene.environment", preset: "color", top: "#000000", horizon: "#000000", bottom: "#000000", strength: 0 }, { op: "scene.set", floor: "none", background: "environment", exposure: 0 }, { op: "material.create", name: "luz", color: "#000000", emissive: "#ffffff", emissiveStrength: 3 },
    ...at.flatMap((p, i) => [{ op: "mesh.sphere", name: `b${i}`, radius: 0.05, at: p }, { op: "material.assign", target: `b${i}`, material: "luz" }]), { op: "camera.create", name: "c", at: [0, -2.4, 0], lookAt: [0, 0, 0], lens: 17.5, bend: "action" }] })
  assert.ok(r.ok, JSON.stringify(r.error))
  const { scene } = packScene(k.doc.state, { width: W, height: H, camera: "c" } as any), f = await trace(scene, spp), e = eyeOf(k.doc.state, k.doc.state.objects.get("c")!, W / H); let far = 0
  for (const p of at) {
    const [x, y] = onImage(e, p as any), cx = x * W, cy = y * H; let sx = 0, sy = 0, m = 0
    for (let j = Math.max(0, Math.floor(cy - 14)); j < Math.min(H, cy + 14); j++) for (let i = Math.max(0, Math.floor(cx - 14)); i < Math.min(W, cx + 14); i++) { const v = f.alpha[j * W + i]; (sx += (i + 0.5) * v), (sy += (j + 0.5) * v), (m += v) }
    assert.ok(m > spp * 10, `${p} no se ve`); far = Math.max(far, Math.hypot(sx / m - cx, sy / m - cy))
  }
  return far
}
test("cada cosa cae en la foto donde dice la cuenta, trazada con el procesador", async () => { const far = await off((scene, spp) => { const film = createFilm(scene.width, scene.height); traceTile(makeContext(scene), film, 0, 0, scene.width, scene.height, 0, spp); return film }); assert.ok(far < 0.6, `${far} px`) })
test("y con la tarjeta", async (t) => {
  if (!gpu) return t.skip("sin tarjeta gráfica")
  const far = await off(async (scene, spp) => { const g = await GpuTracer.create(gpu, scene), film = createFilm(scene.width, scene.height); await g.trace(0, spp); await g.read(film); g.dispose(); return film }); assert.ok(far < 0.6, `${far} px`)
})

test("animar la exposición de una cámara no para su paseo: lo que otra animación no toca sigue sonando debajo", () => {
  const k = fresh(), r = k.do({ ops: [{ op: "camera.create", name: "c", at: [0, 0, 0], lookAt: [0, 1, 0] },
    { op: "anim.keys", target: "c", clip: "andar", duration: 4, keys: [{ time: 0, position: [0, 0, 0] }, { time: 4, position: [0, 4, 0], ease: "linear" }] },
    { op: "anim.keys", target: "c", clip: "luz", duration: 4, keys: [{ time: 0, exposure: 0 }, { time: 4, exposure: 2, ease: "linear" }] }, { op: "anim.play", target: "c", clip: "luz", start: 0 }] })
  assert.ok(r.ok, JSON.stringify(r.error))
  const c = stateAtTime(k.doc.state, 2).objects.get("c")!
  assert.ok(Math.abs(c.t[1] - 2) < 0.6, `${c.t}`), assert.ok(Math.abs(c.camera!.exposure! - 1) < 0.4, `${c.camera!.exposure}`)
  // Y otra que sí la tapa entera la releva
  assert.ok(k.do({ ops: [{ op: "camera.create", name: "d", at: [0, 0, 0], lookAt: [0, 1, 0] }, ...["a", "b"].map((clip, i) => ({ op: "anim.keys", target: "d", clip, duration: 1, keys: [{ time: 0, position: [i, 0, 0] }, { time: 1, position: [i, 1, 0] }] })), { op: "anim.play", target: "d", clip: "b", start: 0 }] }).ok)
  assert.deepEqual(k.doc.state.objects.get("d")!.motion!.plays!.map((p) => p.clip), ["b"])
})
