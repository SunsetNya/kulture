// El terreno: las crestas pasan por donde se dice, la malla no tiene rendijas aunque unas losetas sean más finas que otras, y las marcas (la nieve) llegan al
// material, a los dos trazadores y al archivo.

import { after, test } from "node:test"
import assert from "./asegura.ts"
import { fresh, ok } from "./ayuda.ts"
import { type Obj, markOf } from "../src/core/doc.ts"
import { closeGpu, openGpu } from "../src/gpu/device.ts"
import type { Kulture } from "../src/engine.ts"
import { crewOf } from "../src/side/pool.ts"
import { prepareTexture } from "../src/tex/prepare.ts"
import { compileTexture } from "../src/tex/eval.ts"

const gpu = await openGpu()
after(() => closeGpu())
const RIDGE = [[-500, 1200, 200], [-150, 1250, 420], [0, 1300, 600], [220, 1280, 380], [600, 1350, 260]]
const PEAK = { op: "mesh.terrain", name: "pico", area: [[-900, 600], [900, 2000]], ridges: [{ points: RIDGE, slope: 55 }, { points: [[0, 1300, 600], [30, 1000, 250], [20, 800, 60]], slope: 52 }], faces: 60_000, seed: 3 }
const EYE = [0, 0, 100]
const make = (more: object = {}, k: Kulture = fresh()) => { const r = ok(k.do({ ops: [{ ...PEAK, ...more }] } as any)); return { k, r, o: k.doc.state.objects.get("pico") as Obj, mesh: k.doc.state.objects.get("pico")!.mesh! } }
/** La altura de la superficie donde pasa por (x, y): la del vértice más cercano. */
const heightAt = (P: Float64Array, x: number, y: number): number => { let best = Infinity, z = 0; for (let i = 0; i < P.length; i += 3) { const d = (P[i] - x) ** 2 + (P[i + 1] - y) ** 2; if (d < best) (best = d), (z = P[i + 2]) } return z }

test("las crestas pasan por sus puntos, con todo el detalle puesto", () => {
  const { mesh } = make({ near: EYE, faces: 200_000 })
  for (const [x, y, z] of RIDGE) assert.ok(Math.abs(heightAt(mesh.P, x, y) - z) < 14, `(${x}, ${y}): ${heightAt(mesh.P, x, y)} en vez de ${z}`)
  // Y nada se pasa de alto
  assert.ok(mesh.bbox().max[2] < 625, String(mesh.bbox().max[2]))
})

test("no hay rendijas: los únicos bordes son los del trozo de suelo", () => {
  const { mesh } = make({ near: EYE }), b = mesh.bbox()
  let open = 0
  for (const [key, on] of mesh.edges()) {
    assert.ok(on.length <= 2, "una arista con más de dos caras")
    if (on.length === 2) continue
    open++
    // La roca empuja los puntos un poco a los lados
    for (const v of mesh.edgeFromKey(key)) { const [x, y] = mesh.vert(v), gap = Math.min(x - b.min[0], b.max[0] - x, y - b.min[1], b.max[1] - y); assert.ok(gap < 40, `un borde suelto en (${x}, ${y})`) }
  }
  assert.ok(open > 0)
})

test("con un contorno, solo lo de dentro, y sin puntos sueltos", () => {
  const { mesh } = make({ area: [[-900, 600], [900, 600], [0, 2000]] }), used = new Set(mesh.FV)
  assert.equal(used.size, mesh.nv)
  for (let f = 0; f < mesh.nf; f += 11) { const [x, y] = mesh.faceCenter(f), half = (900 * (2000 - y)) / 1400; assert.ok(Math.abs(x) < half + 45, `(${x}, ${y}) está fuera`) }
})

test("con `near`, lo de cerca va más fino, y no se pasa de los triángulos pedidos", () => {
  const { mesh, r } = make({ near: EYE }), sizes: [number, number][] = []
  assert.ok(r.results[0].triangles <= 60_000 * 1.15, String(r.results[0].triangles))
  assert.ok(r.results[0].triangles > 40_000, String(r.results[0].triangles))
  for (let f = 0; f < mesh.nf; f += 7) sizes.push([mesh.faceCenter(f)[1], Math.sqrt(mesh.faceArea(f))])
  const mean = (l: [number, number][]) => l.reduce((n, [, s]) => n + s, 0) / l.length
  assert.ok(mean(sizes.filter(([y]) => y < 900)) < 0.6 * mean(sizes.filter(([y]) => y > 1700)))
})

test("sale lo mismo con un hilo que con cuatro, y otra semilla da otra montaña", () => {
  crewOf(1)
  const alone = make().mesh
  crewOf(4)
  const many = make().mesh, other = make({ seed: 4 }).mesh
  assert.deepEqual(many.P, alone.P)
  assert.deepEqual(many.FV, alone.FV)
  assert.ok(other.P.some((v, i) => v !== alone.P[i]))
})

test("la nieve se queda en lo tumbado y donde se le dice, y no en lo que cae a plomo", () => {
  const white = (o: Obj, where: (x: number, y: number, z: number, up: number) => boolean): number => {
    const m = o.mesh!, snow = markOf(o, "nieve")!, N = m.faceNormals(); let n = 0, all = 0
    for (let f = 0; f < m.nf; f++) { const [x, y, z] = m.faceCenter(f); if (!where(x, y, z, N[f * 3 + 2])) continue; all++; n += snow[m.FV[m.FO[f]]] > 0.5 ? 1 : 0 }
    return n / Math.max(1, all)
  }
  const { o } = make({ near: EYE }), flat = white(o, (_x, _y, _z, up) => up > 0.9), steep = white(o, (_x, _y, _z, up) => up < 0.45)
  assert.ok(flat > steep + 0.3, `${flat} en lo tumbado, ${steep} en lo empinado`)
  // Un trazo pone nieve donde se ve desde `near`; con menos, la quita
  const spot = (x: number, y: number, z: number) => Math.hypot(x - 15, y - 950, z - 200) < 60
  const more = make({ near: EYE, strokes: [{ points: [[15, 950, 200]], radius: 6, snow: 60 }] }).o, less = make({ near: EYE, strokes: [{ points: [[15, 950, 200]], radius: 6, snow: -60 }] }).o
  assert.ok(white(more, spot) > 0.9 && white(less, spot) < 0.1, `${white(more, spot)} y ${white(less, spot)}`)
})

test("`foot` dice en qué pendiente acaba la ladera, y a cada lado la suya", () => {
  const plain = { ridges: [{ points: [[-2000, 1300, 600], [2000, 1300, 600]], slope: 65, spread: 60, foot: [50, 30], jag: 0 }], rough: false, gullies: false, rock: false, strata: false, snow: false, warp: 0, base: -900 }
  const { mesh } = make(plain), fall = (y: number, on: number) => (Math.atan(Math.abs(heightAt(mesh.P, 0, y + on) - heightAt(mesh.P, 0, y - on)) / (2 * on)) * 180) / Math.PI
  assert.ok(Math.abs(fall(1800, 100) - 50) < 4, `a la izquierda de quien va hacia +X: ${fall(1800, 100)}`)
  assert.ok(Math.abs(fall(800, 100) - 30) < 4, `a la derecha: ${fall(800, 100)}`)
})

test("con `vein`, la nieve va en hebras: a igual cantidad, más borde", () => {
  const look = (vein: number, depth: number): { much: number; rim: number } => {
    const o = make({ near: EYE, faces: 120_000, rough: false, rock: false, gullies: false, strata: false, warp: 0, snow: { depth, climb: 0, shed: 0, hollow: 0, dust: 0, patch: 12, size: 90, vein } }).o, m = o.mesh!, snow = markOf(o, "nieve")!
    let rim = 0, on = 0
    for (let f = 0; f < m.nf; f++) { const n = m.face(f).filter((v) => snow[v] > 0.5).length; on += n / 3; if (n && n < 3) rim++ }
    return { much: on / m.nf, rim: rim / on }
  }
  const spots = look(0, -2), threads = look(1, -6)
  assert.ok(Math.abs(spots.much - threads.much) < 0.08, `${spots.much} y ${threads.much} de nieve`)
  assert.ok(threads.rim > 1.2 * spots.rim, `${threads.rim} de borde con hebras, ${spots.rim} sin ellas`)
})

test("la nieve fina deja ver la roca, y la muy honda la alisa aunque `level` sea 0", () => {
  // Lo que se aparta cada punto de la media de los de alrededor, en una ladera de bloques
  const lumps = (depth: number): number => {
    const { mesh: m } = make({ ridges: [], base: { z: 0, tilt: [0, 0.5] }, area: [[-150, 900], [150, 1200]], faces: 40_000, rough: false, gullies: false, strata: false, warp: 0, rock: { depth: 5, size: 40, facet: 1 }, snow: { depth, climb: 0, hold: 80, shed: 0, hollow: 0, dust: 0, patch: 0, level: 0 } })
    const sum = new Float64Array(m.nv), all = new Float64Array(m.nv)
    for (let f = 0; f < m.nf; f++) { const v = m.face(f); for (const a of v) for (const b of v) if (a !== b) { sum[a] += m.P[b * 3 + 2] - 0.5 * m.P[b * 3 + 1]; all[a]++ } }
    let far = 0
    for (let i = 0; i < m.nv; i++) far += Math.abs(m.P[i * 3 + 2] - 0.5 * m.P[i * 3 + 1] - sum[i] / all[i])
    return far / m.nv
  }
  const thin = lumps(4), deep = lumps(22)
  assert.ok(deep < 0.5 * thin, `${deep} con mucha nieve, ${thin} con poca`)
})

const SNOW = { op: "material.create", name: "roca", color: "#202020", layers: [{ name: "nieve", set: { color: "#ffffff" }, mask: { mark: "nieve", levels: [0.4, 0.6] } }] }

test("el material lee la marca en cada punto, y se guarda con el proyecto", async () => {
  const k = fresh()
  ok(k.do({ ops: [SNOW, { ...PEAK, material: "roca" }] } as any))
  const check = (o: Obj) => {
    const prep = prepareTexture(k.doc.state, o), tex = compileTexture(prep), m = o.mesh!, snow = markOf(o, "nieve")!, out = new Float64Array(36)
    assert.deepEqual(prep.warnings, [])
    let seen = 0
    for (let f = 0, t = 0; f < m.nf; t += m.faceSize(f) - 2, f++) {
      const vs = m.face(f)
      if (f % 13 || !(vs.every((v) => snow[v] > 0.7) || vs.every((v) => snow[v] < 0.3))) continue
      const [x, y, z] = m.faceCenter(f), [nx, ny, nz] = m.faceNormal(f)
      tex.surface(0, x, y, z, nx, ny, nz, t, 0, out)
      assert.ok(snow[vs[0]] > 0.5 ? out[0] > 0.99 : out[0] < 0.1, `cara ${f}: ${out[0]} con ${snow[vs[0]]}`)
      seen++
    }
    assert.ok(seen > 100)
  }
  check(k.doc.state.objects.get("pico")!)
  const was = markOf(k.doc.state.objects.get("pico")!, "nieve")!
  ok(await k.io({ action: "save", file: "monte" } as any))
  ok(await k.io({ action: "open", file: "monte", force: true } as any))
  const now = k.doc.state.objects.get("pico")!
  assert.ok(markOf(now, "nieve")!.every((v, i) => Math.abs(v - was[i]) < 1e-3))
  check(now)
})

test("quien no lleva la marca lo dice, y al cambiar las caras se pierde", () => {
  const k = fresh(), r = ok(k.do({ ops: [SNOW, { op: "mesh.box", name: "caja" }, { op: "material.assign", target: "caja", material: "roca" }] } as any))
  assert.match(JSON.stringify(r.warnings), /no lleva la marca/)
  const { o, k: other } = make()
  assert.ok(markOf(o, "nieve"))
  ok(other.do({ ops: [{ op: "mesh.triangulate", target: "pico" }] } as any))
  assert.equal(markOf(other.doc.state.objects.get("pico")!, "nieve"), null)
})

test("los dos trazadores ven la misma nieve", { skip: gpu ? false : "sin tarjeta gráfica" }, async () => {
  const k = fresh()
  ok(k.do({ ops: [SNOW, { ...PEAK, material: "roca", faces: 20_000 }, { op: "scene.environment", preset: "soft" }, { op: "camera.create", name: "ojo", at: EYE, lookAt: [0, 1300, 330], lens: 40 }] } as any))
  const means: number[] = []
  for (const device of ["gpu", "cpu"]) {
    let r: any = await k.render({ camera: "ojo", device, width: 96, samples: 64, denoise: false, exposure: 0, wait: true } as any)
    while (r.status === "running") r = await k.render({ job: r.job, wait: true } as any)
    means.push(ok(r).info.luminance.mean)
  }
  assert.ok(Math.abs(means[0] - means[1]) < 0.02, means.join(" y "))
})

test("los errores dicen qué falta", () => {
  const k = fresh(), bad = (more: object, path: RegExp) => { const r: any = k.do({ ops: [{ ...PEAK, ...more }] } as any); assert.equal(r.ok, false); assert.match(JSON.stringify(r.error), path) }
  bad({ area: [[0, 0]] }, /dos esquinas/)
  bad({ area: [[900, 2000], [0, 0]] }, /vac/)
  bad({ ridges: [{ points: [[0, 0]] }] }, /ridges\[0\]\.points/)
  bad({ ridges: [{ points: RIDGE, slop: 3 }] }, /slope/)
  bad({ ridges: [{ points: RIDGE, foot: 95 }] }, /ridges\[0\]\.foot/)
  bad({ gullies: { dept: 3 } }, /depth/)
  bad({ strokes: [{ points: [[0, 0, 0]], radius: 3, snow: 1 }] }, /near/)
  bad({ cracks: { depth: 3 } }, /zones/)
})
