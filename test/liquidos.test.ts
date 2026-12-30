// Líquidos: recipientes llenos hasta donde se pide, con su forma exacta, y la luz que pasa de un vidrio a lo que lleva dentro.

import { after, test } from "node:test"
import assert from "./asegura.ts"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Kulture } from "../src/engine.ts"
import { type State, evaluatedMesh, worldBox, worldMatrix } from "../src/core/doc.ts"
import { DEFAULT_SCENE } from "../src/core/scene.ts"
import { closeGpu, gpuUnavailableReason, openGpu } from "../src/gpu/device.ts"
import { GpuTracer } from "../src/gpu/tracer.ts"
import { m4 } from "../src/math/vec.ts"
import { makeContext, traceTile } from "../src/render/integrator.ts"
import { createFilm } from "../src/render/post.ts"
import { packScene } from "../src/render/scene.ts"

const gpu = await openGpu(), skip = gpu ? false : `sin tarjeta gráfica: ${gpuUnavailableReason()}`, engines: Kulture[] = []
const fresh = () => { const k = new Kulture(mkdtempSync(join(tmpdir(), "kulture-"))); engines.push(k); return k }
after(async () => { for (const k of engines) await k.close(); closeGpu() })
const run = (k: Kulture, ...ops: object[]) => { const r = k.do({ ops } as any) as any; assert.ok(r.ok, JSON.stringify(r.error)); return r }
const fails = (k: Kulture, op: object, code: string, path?: string) => { const r = k.do({ ops: [op] } as any) as any; assert.equal(r.ok, false, `debería fallar: ${JSON.stringify(op)}`); assert.deepEqual([r.error.code, r.error.path], [code, path], r.error.message); return r.error }
const near = (a: number, b: number, eps: number, what = "") => assert.ok(Math.abs(a - b) <= eps, `${what}: ${a} ≠ ${b} (±${eps})`)
/** Un vaso recto: radio de dentro, alto del hueco y grueso. */
const cup = (name: string, r: number, h: number, wall: number, more: object = {}) => ({ op: "mesh.lathe", name, profile: [[0, 0], [r + wall, 0], [r + wall, h + wall], [r, h + wall], [r, wall], [0, wall]], segments: 96, ...more })
/** El volumen de un sólido, y si está bien cerrado. */
function solid(s: State, id: string): { litres: number; closed: boolean; regions: string[] } {
  const o = s.objects.get(id)!, m = evaluatedMesh(o), W = worldMatrix(s, o), P = Array.from({ length: m.nv }, (_, v) => m4.point(W, m.vert(v)))
  let V = 0
  for (let f = 0; f < m.nf; f++) { const q = m.face(f); for (let i = 1; i + 1 < q.length; i++) { const [a, b, c] = [P[q[0]], P[q[i]], P[q[i + 1]]]; V += (a[0] * (b[1] * c[2] - b[2] * c[1]) + a[1] * (b[2] * c[0] - b[0] * c[2]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6 } }
  return { litres: V * 1000, closed: [...m.edges().values()].every((f) => f.length === 2), regions: [...new Set(Array.from({ length: m.nf }, (_, f) => m.regionOf(f)))].sort() }
}
/** El área de un círculo hecho de 96 lados. */
const ring = (r: number) => 48 * r * r * Math.sin((2 * Math.PI) / 96)

test("un recipiente se llena con la forma de sus paredes: el nivel, los litros y lo que cabe son los de la fórmula", () => {
  const k = fresh(), full = ring(0.03) * 0.1 * 1000
  run(k, cup("vaso", 0.03, 0.1, 0.004, { at: [1, 2, 3] }))
  const r = run(k, { op: "fluid.fill", in: "vaso", level: 0.5 }).results[0], q = solid(k.doc.state, r.id)
  near(r.holds, full, 1e-3), near(r.litres, full / 2, 1e-3), near(r.surface, 3 + 0.004 + 0.05, 1e-3), assert.ok(q.closed && q.litres > 0, "un sólido cerrado, mirando hacia fuera"), assert.deepEqual(q.regions, ["surface", "wall"])
  // Se mete un pelo en la pared para que no quede aire, y sube por ella un par de milímetros
  near(q.litres / (full / 2), 1, 0.03); const b = worldBox(k.doc.state, k.doc.state.objects.get(r.id)!)
  near(b.max[0] - 1, 0.0301, 3e-5)
  const o = k.doc.state.objects.get(r.id)!, m = evaluatedMesh(o), W = worldMatrix(k.doc.state, o), high = Array.from({ length: m.nv }, (_, v) => m4.point(W, m.vert(v))).filter((p) => p[2] > b.max[2] - 1e-6)
  assert.ok(b.max[2] > r.surface + 5e-4 && b.max[2] < r.surface + 2e-3 && high.every((p) => Math.hypot(p[0] - 1, p[1] - 2) > 0.0299), "el menisco sube pegado a la pared")
  // Por litros
  run(k, { op: "object.delete", target: r.id }); near(run(k, { op: "fluid.fill", in: "vaso", volume: 0.1 }).results[0].surface, 3.004 + 0.1 / 1000 / ring(0.03), 6e-4)
  // En un cono, lo que mide la superficie dice si el corte cae donde debe
  run(k, { op: "mesh.lathe", name: "cono", profile: [[0, 0], [0.012, 0], [0.052, 0.1], [0.05, 0.1], [0.01, 0.002], [0, 0.002]], segments: 96, at: [6, 0, 0] })
  const c = run(k, { op: "fluid.fill", in: "cono", level: 0.25, name: "en el cono" }).results[0], z = 0.002 + 0.25 * 0.098, wide = 0.01 + 0.04 * 0.25, w = worldBox(k.doc.state, k.doc.state.objects.get(c.id)!)
  near(c.litres, (48 * Math.sin((2 * Math.PI) / 96) * (z - 0.002) * (0.01 ** 2 + 0.01 * wide + wide ** 2)) / 3 * 1000, 1e-3), near((w.max[0] - w.min[0]) / 2, wide, 6e-4)
  assert.ok((w.max[0] - w.min[0]) / 2 > wide + 3e-5, "se mete en la pared, no se separa de ella"), assert.ok(w.max[2] > z + 5e-4, "y el borde sube")
  // Va con el vaso, y al llenar otra vez no se cuenta el agua de antes
  run(k, { op: "object.transform", target: "vaso", move: [0, 0, 1] }); near(worldBox(k.doc.state, k.doc.state.objects.get("agua")!).min[2], 4.004, 5e-4)
  near(run(k, { op: "fluid.fill", in: "vaso", like: "milk", level: 1 }).results[0].litres, full, 1e-3)
})

test("copas, botellas de cuello estrecho, cuencos de una sola lámina y bandejas con varios huecos", () => {
  const k = fresh()
  run(k, { op: "mesh.lathe", name: "botella", profile: [[0, 0], [0.04, 0], [0.04, 0.15], [0.012, 0.2], [0.012, 0.25], [0.01, 0.25], [0.01, 0.2], [0.038, 0.149], [0.038, 0.003], [0, 0.003]], segments: 48 }, { op: "mesh.sphere", name: "cuenco", radius: 0.09, segments: 48, rings: 24, at: [1, 0, 0] }, { op: "mesh.delete", target: "cuenco", faces: { where: "c.z > 0" } })
  const b = run(k, { op: "fluid.fill", in: "botella", like: "wine", level: 0.9 }).results[0]; assert.ok(solid(k.doc.state, b.id).closed && b.surface > 0.2, "hasta el cuello"), near(b.holds, 0.779, 0.004)
  const c = run(k, { op: "fluid.fill", in: "cuenco", like: "soup", level: 0.6 }).results[0]; assert.ok(solid(k.doc.state, c.id).closed && c.litres > 0.1)
  // Una jarra con un respaldo más alto que el borde: cabe lo que cabe hasta el borde, no hasta arriba del respaldo
  run(k, cup("jarra", 0.03, 0.1, 0.004, { at: [7, 0, 0] }), { op: "mesh.box", name: "respaldo", size: [0.02, 0.03, 0.2], at: [7.042, 0, 0.1] }, { op: "mesh.boolean", target: "jarra", tool: "respaldo", mode: "union" })
  near(run(k, { op: "fluid.fill", in: "jarra", level: 1, name: "en la jarra" }).results[0].holds, ring(0.03) * 100, 2e-3)
  // Dos huecos en un bloque: se dice cuál, y cada uno guarda lo suyo; el tabique no se moja por encima
  run(k, { op: "mesh.box", name: "bandeja", size: [0.4, 0.2, 0.1], at: [0, 2, 0.05] }, ...[-0.1, 0.1].map((x, i) => ({ op: "mesh.box", name: `h${i}`, size: [0.16, 0.16, 0.1], at: [x, 2, 0.07] })), ...[0, 1].map((i) => ({ op: "mesh.boolean", target: "bandeja", tool: `h${i}`, mode: "difference" })))
  const [l, d] = [-0.1, 0.1].map((x) => run(k, { op: "fluid.fill", in: "bandeja", at: [x, 2], level: 0.5, name: `agua ${x}` }).results[0]); near(l.litres, 0.16 * 0.16 * 0.04 * 1000, 0.01), near(d.litres, l.litres, 1e-6)
  assert.ok(worldBox(k.doc.state, k.doc.state.objects.get(l.id)!).max[0] < -0.019 && worldBox(k.doc.state, k.doc.state.objects.get(d.id)!).min[0] > 0.019)
  // Lo que no puede ser
  run(k, { op: "mesh.box", name: "bloque", size: [0.1, 0.1, 0.1], at: [3, 0, 0] }, { op: "object.empty", name: "nada" }, cup("volcado", 0.03, 0.1, 0.004, { at: [4, 0, 0], rotate: [180, 0, 0] }), cup("roto", 0.03, 0.1, 0.004, { at: [5, 0, 0] }), { op: "mesh.delete", target: "roto", faces: { where: "c.x > 0.028 && n.x < -0.9" } })
  for (const id of ["bloque", "volcado"]) assert.match(fails(k, { op: "fluid.fill", in: id }, "no_effect", "in").hint, /hueco/)
  assert.match(fails(k, { op: "fluid.fill", in: "roto", at: [5, 0] }, "no_effect", "at").hint, /agujeros/), fails(k, { op: "fluid.fill", in: "nada" }, "wrong_kind", "in"), fails(k, { op: "fluid.fill", in: "botella", volume: 5 }, "bad_params", "volume"), fails(k, { op: "fluid.fill", in: "botella", volume: 0.1, level: 0.5 }, "bad_params", "volume"), fails(k, { op: "fluid.fill", in: "botella", like: "lava" }, "bad_params", "like")
})

// ------------------------------------------------------------------ la luz

const black = { ...DEFAULT_SCENE.environment, preset: "color" as const, top: "#000000", horizon: "#000000", bottom: "#000000" }
/** Lo que llega de una placa que brilla (vale 1) mirando de frente a través de lo que se ponga delante, en los dos trazadores. */
async function through(ops: object[], samples = 4096): Promise<{ cpu: number; gpu: number | null }> {
  const k = fresh()
  run(k, { op: "material.create", name: "luz", color: "#000000", emissive: "#ffffff", emissiveStrength: 1, roughness: 1, specular: 0 }, { op: "mesh.box", name: "placa", size: [40, 0.1, 40], at: [0, 5, 0], material: "luz" }, ...ops, { op: "camera.create", name: "c", at: [0, -2, 0], lookAt: [0, 0, 0], lens: 600, active: true })
  const s = k.doc.state, { scene } = packScene({ ...s, scene: { ...s.scene, environment: black, floor: "none" } } as State, { width: 4, height: 4 }), mean = (f: ReturnType<typeof createFilm>, n: number) => { let a = 0; for (let i = 0; i < 48; i++) a += (f.colorA[i] + f.colorB[i]) / n; return a / 48 }
  const c = createFilm(4, 4); traceTile(makeContext(scene), c, 0, 0, 4, 4, 0, samples)
  let g: number | null = null
  if (gpu) { const t = await GpuTracer.create(gpu, scene), f = createFilm(4, 4); try { await t.trace(0, samples), await t.read(f), (g = mean(f, samples)) } finally { t.dispose() } }
  return { cpu: mean(c, samples), gpu: g }
}
const R = (a: number, b: number) => ((a - b) / (a + b)) ** 2
const GLASS = { op: "material.create", name: "vidrio", color: "#ffffff", roughness: 0, transmission: 1, ior: 1.5 }, WATER = { op: "material.create", name: "agua", color: "#ffffff", roughness: 0, transmission: 1, ior: 1.333 }
const slab = (name: string, y0: number, y1: number, material: string, tags: string[] = []) => [{ op: "mesh.box", name, size: [2, y1 - y0, 2], at: [0, (y0 + y1) / 2, 0], material }, ...(tags.length ? [{ op: "object.set", target: name, tags }] : [])]

test("de vidrio a agua se refleja lo que dice Fresnel, no lo que de vidrio a aire: en los dos trazadores", async () => {
  // Vidrio y agua que se encajan medio milímetro. Lo que pasa es el producto de las tres caras, más lo que rebota dos veces por dentro
  const [a, b, c] = [R(1, 1.5), R(1.5, 1.333), R(1.333, 1)], want = (1 - a) * (1 - b) * (1 - c) * (1 + a * b + b * c + a * c), r = await through([GLASS, WATER, ...slab("hoja", 0, 0.1, "vidrio"), ...slab("liquido", 0.0995, 0.3, "agua", ["liquid"])])
  near(r.cpu, want, 0.006, "procesador"), r.gpu !== null && near(r.gpu, want, 0.006, "tarjeta")
  // Al revés, primero el agua, igual; y un vidrio solo, como siempre
  const back = await through([GLASS, WATER, ...slab("liquido", 0, 0.1, "agua", ["liquid"]), ...slab("hoja", 0.0995, 0.3, "vidrio")]); near(back.cpu, want, 0.006, "del otro lado"), back.gpu !== null && near(back.gpu, want, 0.006)
  const alone = await through([GLASS, ...slab("hoja", 0, 0.1, "vidrio")]), one = ((1 - a) ** 2) / (1 - a * a); near(alone.cpu, one, 0.006, "vidrio solo"), alone.gpu !== null && near(alone.gpu, one, 0.006)
})

test("el agua tiñe lo que mide, también vista a través de su vaso, y lo que está dentro de ella brilla menos", async () => {
  // Diez centímetros de un líquido que deja la mitad cada diez, detrás de un vidrio
  const wine = { ...WATER, attenuationColor: "#bcbcbc", attenuationDistance: 0.1 }, [a, b, c] = [R(1, 1.5), R(1.5, 1.333), R(1.333, 1)], half = ((0xbc / 255 + 0.055) / 1.055) ** 2.4
  const r = await through([GLASS, wine, ...slab("hoja", 0, 0.05, "vidrio"), ...slab("liquido", 0.0495, 0.15, "agua", ["liquid"])])
  near(r.cpu, (1 - a) * (1 - b) * (1 - c) * half, 0.012), r.gpu !== null && near(r.gpu, (1 - a) * (1 - b) * (1 - c) * half, 0.012)
  // Una placa negra y lisa: en el aire refleja un 4 % de lo que tiene delante; bajo el agua, un 0,35 % más lo de la superficie
  const k = fresh(), shine = (wet: boolean) => {
    const e = fresh(); run(e, { op: "material.create", name: "negro", color: "#000000", roughness: 0.02 }, WATER, { op: "mesh.box", name: "fondo", size: [2, 0.1, 2], at: [0, 0.15, 0], material: "negro" }, ...(wet ? slab("liquido", 0, 0.12, "agua", ["liquid"]) : []), { op: "camera.create", name: "c", at: [0, -2, 0], lookAt: [0, 0, 0], lens: 600, active: true })
    const s = e.doc.state, white = { ...black, top: "#ffffff", horizon: "#ffffff", bottom: "#ffffff" }, { scene } = packScene({ ...s, scene: { ...s.scene, environment: white, floor: "none" } } as State, { width: 4, height: 4 }), f = createFilm(4, 4); traceTile(makeContext(scene), f, 0, 0, 4, 4, 0, 4096); let m = 0; for (let i = 0; i < 48; i++) m += (f.colorA[i] + f.colorB[i]) / 4096; return m / 48
  }
  const dry = shine(false), wet = shine(true); near(dry, 0.04, 0.006), near(wet, R(1, 1.333) + R(1.333, 1.5), 0.006, "mojado"), assert.ok(k)
})

test("un vaso con vino dentro da lo mismo en el procesador y en la tarjeta", { skip }, async () => {
  const k = fresh()
  run(k, { op: "material.create", name: "vidrio", preset: "glass" }, cup("vaso", 0.03, 0.08, 0.003, { material: "vidrio" }), { op: "fluid.fill", in: "vaso", like: "wine", level: 0.6 }, { op: "mesh.sphere", name: "aceituna", radius: 0.008, at: [0.005, 0, 0.02] }, { op: "camera.create", name: "c", at: [0, -0.4, 0.12], lookAt: [0, 0, 0.04], lens: 90, active: true })
  const { scene } = packScene(k.doc.state, { width: 32, height: 32 }), N = 512, c = createFilm(32, 32), g = createFilm(32, 32); traceTile(makeContext(scene), c, 0, 0, 32, 32, 0, N)
  const t = await GpuTracer.create(gpu!, scene); try { await t.trace(0, N), await t.read(g) } finally { t.dispose() }
  let worst = 0, sum = 0, n = 0
  for (let y = 0; y < 32; y += 8) for (let x = 0; x < 32; x += 8) for (let q = 0; q < 3; q++) { let a = 0, b = 0; for (let j = 0; j < 8; j++) for (let i = 0; i < 8; i++) { const o = ((y + j) * 32 + x + i) * 3 + q; a += (c.colorA[o] + c.colorB[o]) / N; b += (g.colorA[o] + g.colorB[o]) / N } const e = Math.abs(a - b) / Math.max(a, b, 64 * 0.05); (worst = Math.max(worst, e)), (sum += e), n++ }
  assert.ok(sum / n < 0.02 && worst < 0.08, `media ${sum / n}, peor ${worst}`)
})
