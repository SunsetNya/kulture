// Lo que el viento arrastra a ras de suelo: corre con él, no se mete en los hoyos, sale recto por los cantos, brilla donde le da el sol y sale igual en
// una foto que en un vídeo
import { after, test } from "node:test"
import assert from "./asegura.ts"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Kulture } from "../src/engine.ts"
import { stateAtTime } from "../src/core/time.ts"
import { DEFAULT_DRIFT, type DriftDef } from "../src/core/scene.ts"
import { closeGpu, openGpu } from "../src/gpu/device.ts"
import { readImage } from "../src/io/image.ts"
import { CELL, DRIFT, driftAlong } from "../src/render/drift.ts"
import { driftAt } from "../src/render/driftbed.ts"
import { packScene } from "../src/render/scene.ts"

const gpu = await openGpu(), roots: string[] = [], open: any[] = []
after(async () => {
  for (const k of open) await k.close()
  await closeGpu()
  for (const r of roots) rmSync(r, { recursive: true, force: true })
})
/** Una meseta de diez metros que acaba en un canto en x = −5, con una zanja de medio metro de ancho por el medio, y el sol bajo por la derecha. */
const fresh = (drift: Partial<DriftDef> | null = {}): any => {
  const root = mkdtempSync(join(tmpdir(), "kulture-ventisca-")), k: any = new Kulture(root), r = k.do({ ops: [
    { op: "mesh.box", name: "meseta", size: [9.5, 10, 2], at: [0.25, 0, -1] }, { op: "mesh.box", name: "fondo", size: [60, 60, 0.5], at: [0, 0, -12] },
    { op: "light.create", name: "sol", type: "sun", at: [30, 0, 8], lookAt: [0, 0, 0], power: 4 }, { op: "scene.environment", preset: "sky", sunElevation: 15, sunAzimuth: 90 },
    { op: "scene.set", background: "environment", exposure: 0, floor: "none" }, { op: "camera.create", name: "ojos", at: [0, -7, 3], lookAt: [0, 0, 0], lens: 24 },
    ...(drift ? [{ op: "scene.drift", on: "meseta", wind: [-6, 0], amount: 0.5, gust: 0, ...drift }] : []),
  ] })
  assert.ok(r.ok, JSON.stringify(r.error))
  roots.push(root), open.push(k)
  return k
}
const packed = (k: any, t: number): Float32Array => packScene(stateAtTime(k.doc.state, t), { width: 160, height: 90, camera: "ojos" } as any).scene.drift!
const got = new Float64Array(2)
/** Lo que tapa mirando hacia abajo desde tres metros, en un punto. */
const above = (A: Float32Array, x: number, y: number): number => (driftAlong(A, x, y, 3, 0, 0, -1, 3, got), got[0])

test("corre con el viento, deshaciéndose, y con el mismo segundo sale siempre lo mismo", () => {
  const k = fresh(), at = (t: number): number[] => { const A = packed(k, t); return Array.from({ length: 2400 }, (_, i) => above(A, -3 + (i % 60) * 0.1, -2 + Math.floor(i / 60) * 0.1)) }
  const a = at(1), b = at(1 + 1 / 30), like = (u: number[], v: number[], shift: number): number => {
    let ab = 0, aa = 0, bb = 0
    for (let i = 0; i < u.length; i++) { const x = (i % 60) + shift; if (x < 0 || x >= 60) continue; const p = u[i] - 0.05, q = v[i + shift] - 0.05; (ab += p * q), (aa += p * p), (bb += q * q) }
    return ab / Math.sqrt(aa * bb)
  }
  assert.deepEqual(a, at(1)), assert.ok(Math.max(...a) > 0.1 && Math.max(...a) < 0.6, `lo más espeso tapa ${Math.max(...a)}`)
  // En un treintavo de segundo, a seis metros por segundo, veinte centímetros: dos casillas
  assert.ok(like(a, b, -2) > 0.6 && like(a, b, -2) > like(a, b, 0) + 0.2 && like(a, b, -2) > like(a, b, 2) + 0.3, [-3, -2, -1, 0, 1, 2].map((s) => like(a, b, s).toFixed(2)).join(" "))
  const far = at(1.5); assert.ok(Math.max(...[-30, -20, -10, 0].map((s) => like(a, far, s))) < 0.5, "en medio segundo ya es otra")
})
test("sigue recta al acabarse el suelo y brilla más por encima de la sombra", () => {
  const A = packed(fresh(), 1), [nx, ny] = [A[3], A[4]], row = Math.floor(ny / 2), cell = (x: number): number[] => { const i = Math.round((x - A[0]) * A[2]); return [0, 1, 2].map((c) => A[DRIFT + (row * nx + i) * CELL + c]) }
  assert.ok(Math.abs(cell(0)[0]) < 0.02 && cell(0)[1] === 1, `${cell(0)}`)
  // La rejilla acaba donde el objeto: lo que se ve volar está dentro de ella
  const wide = packed(fresh({ on: ["meseta", "fondo"] }), 1), at = (x: number): number[] => { const i = Math.round((x - wide[0]) * wide[2]), j = Math.floor(wide[4] / 2); return [0, 1, 2].map((c) => wide[DRIFT + (j * wide[3] + i) * CELL + c]) }
  assert.ok(at(-6)[0] < 0 && at(-6)[0] > -1.2, `a un metro del canto va a ${at(-6)[0]}`), assert.ok(at(-6)[1] < 1 && at(-6)[1] > at(-9)[1], "cada vez queda menos")
  assert.ok(at(6)[0] < -10, "a barlovento no hay nada volando"), assert.ok(at(-7)[2] > -2, `a la sombra de la meseta el sol empieza en ${at(-7)[2]}`)
  let all = 0, lit = 0
  for (let i = 0; i < 60; i++) (driftAlong(wide, -3 + i * 0.1, -7, 3, 0, Math.SQRT1_2, -Math.SQRT1_2, 3 * Math.SQRT2, got), (all += got[0]), (lit += got[1]))
  assert.ok(all > 1 && lit > 0.3 * all && lit <= all, `tapa ${all} y al sol ${lit}`)
})
test("arrecia y amaina, y se explica cuando algo no vale", () => {
  assert.equal(driftAt([[1, 0.2], [3, 0.6]], 0), 0.2), assert.ok(Math.abs(driftAt([[1, 0.2], [3, 0.6]], 2) - 0.4) < 1e-9), assert.equal(driftAt([[1, 0.2], [3, 0.6]], 9), 0.6)
  const k = fresh(null), ok = (op: object) => { const r = k.do({ ops: [{ op: "scene.drift", ...op }] }); assert.ok(r.ok, JSON.stringify(r.error)); return k.doc.state.scene.drift }, bad = (op: object, path: string) => assert.equal(k.do({ ops: [{ op: "scene.drift", ...op }] }).error?.path, path)
  assert.deepEqual(ok({ on: "meseta", size: 1 }), { ...DEFAULT_DRIFT, on: ["meseta"], size: 1 }), assert.equal(ok({ amount: 0.4 }).size, 1)
  bad({ wind: 3 }, "wind"), bad({ amount: [[2, 0.1], [1, 0.2]] }, "amount"), bad({ on: ["meseta", "sol"] }, "on[1]")
  assert.ok(k.do({ ops: [{ op: "object.set", target: "meseta", name: "cresta" }] }).ok), assert.deepEqual(k.doc.state.scene.drift.on, ["cresta"])
  assert.ok(k.do({ ops: [{ op: "object.delete", target: "cresta" }] }).ok), assert.equal(packed(k, 0), null), assert.equal(ok({ off: true }), null)
})
test("un fotograma de un vídeo lleva lo mismo que una foto de ese instante", { skip: gpu ? false : "sin tarjeta" }, async () => {
  const w = 320, h = 180, shot = async (drift: Partial<DriftDef>): Promise<{ film: Uint8Array; still: Uint8Array }> => {
    const k = fresh(drift), dir = "cuadros", v = await k.render({ camera: "ojos", video: { fps: 30, from: 1, to: 1.3 }, width: w, aspect: w / h, device: "gpu", file: `${dir}/`, wait: 120 })
    assert.equal(v.status, "done", JSON.stringify(v.error ?? v.status))
    const p = await k.render({ camera: "ojos", time: 1 + 4 / 30, width: w, aspect: w / h, device: "gpu", samples: 64, wait: 120, file: "foto.png" }), read = (f: string): Uint8Array => readImage(readFileSync(join(k.root, "proyectos", f)), f).data
    assert.equal(p.status, "done", JSON.stringify(p.error ?? p.status))
    return { film: read(`${dir}/00005.png`), still: read("foto.png") }
  }
  const a = await shot({}), b = await shot({ amount: 0 })
  let ab = 0, aa = 0, bb = 0
  for (let i = 0; i < a.film.length; i++) { const p = a.film[i] - b.film[i], q = a.still[i] - b.still[i]; (ab += p * q), (aa += p * p), (bb += q * q) }
  assert.ok(aa / a.film.length > 1, "se ve"), assert.ok(ab / Math.sqrt(aa * bb) > 0.95 && Math.abs(Math.sqrt(aa / bb) - 1) < 0.1, `parecido ${ab / Math.sqrt(aa * bb)}, fuerza ${Math.sqrt(aa / bb)}`)
})
