// mesh.retopo: una malla nueva solo de cuadros que sigue la forma de otra (src/mesh/flow.ts, knit.ts, quadify.ts, retopo.ts).

import { test } from "node:test"
import assert from "./asegura.ts"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Kulture } from "../src/engine.ts"
import type { PolyMesh } from "../src/mesh/mesh.ts"

const fresh = (): Kulture => new Kulture(mkdtempSync(join(tmpdir(), "kulture-retopo-")))
const go = (k: Kulture, ...ops: object[]): any => { const r = k.do({ ops } as any) as any; assert.ok(r.ok, JSON.stringify(r.error)); return r.results.at(-1) }
const meshOf = (k: Kulture, id: string): PolyMesh => k.doc.state.objects.get(id)!.mesh!
/** Aristas que no tienen justo dos caras, y las que se recorren dos veces en el mismo sentido. */
function flaws(m: PolyMesh): { loose: number; twice: number; euler: number } {
  const dir = new Map<string, number>(), und = new Set<string>()
  for (let f = 0; f < m.nf; f++) for (let i = m.FO[f]!; i < m.FO[f + 1]!; i++) { const a = m.FV[i]!, b = m.FV[i + 1 < m.FO[f + 1]! ? i + 1 : m.FO[f]!]!; dir.set(`${a},${b}`, (dir.get(`${a},${b}`) ?? 0) + 1); und.add(a < b ? `${a},${b}` : `${b},${a}`) }
  let loose = 0, twice = 0
  for (const [k, n] of dir) { const [a, b] = k.split(","); if (!dir.has(`${b},${a}`)) loose++; if (n > 1) twice++ }
  return { loose, twice, euler: m.nv - und.size + m.nf }
}

test("un aro sale todo de cuadros, cerrado, sin un solo nudo, y una bola con los de rigor", () => {
  const k = fresh()
  go(k, { op: "mesh.torus", name: "aro", radius: 0.5, tube: 0.2, segments: 96, sides: 48 }, { op: "mesh.sphere", name: "bola", radius: 0.5, segments: 96, rings: 64 })
  const a = go(k, { op: "mesh.retopo", target: "aro", faces: 1200 }), b = go(k, { op: "mesh.retopo", target: "bola", faces: 1000 })
  assert.equal(a.quads, "100 %")
  assert.equal(a.knots, 0)
  assert.deepEqual(flaws(meshOf(k, "aro")), { loose: 0, twice: 0, euler: 0 })
  assert.ok(Math.abs(a.faces / 1200 - 1) < 0.2, `${a.faces} caras de 1200`)
  assert.equal(b.quads, "100 %")
  assert.ok(b.knots >= 8 && b.knots < 30, `${b.knots} nudos en la bola`)
  assert.deepEqual(flaws(meshOf(k, "bola")), { loose: 0, twice: 0, euler: 2 })
  assert.ok(b.moved.max < 0.006, `se aparta ${b.moved.max}`)
})

test("los cantos y las esquinas de una pieza con un taladro se quedan en su sitio", () => {
  const k = fresh()
  go(k, { op: "mesh.box", name: "p", size: [1, 0.6, 0.4] }, { op: "mesh.cylinder", name: "t", radius: 0.16, height: 1, segments: 48 }, { op: "mesh.boolean", target: "p", tool: "t", mode: "difference" })
  const before = Math.abs(meshOf(k, "p").volume()), r = go(k, { op: "mesh.retopo", target: "p", name: "limpia", faces: 1500 }), m = meshOf(k, "limpia")
  assert.ok(Math.abs(Math.abs(m.volume()) / before - 1) < 0.004, "el mismo volumen")
  assert.ok(r.moved.max < 0.003, `se aparta ${r.moved.max}`)
  assert.equal(flaws(m).loose, 0)
  // Un vértice en cada esquina
  for (const x of [-0.5, 0.5]) for (const y of [-0.3, 0.3]) for (const z of [-0.2, 0.2]) {
    let near = Infinity
    for (let i = 0; i < m.nv; i++) near = Math.min(near, Math.hypot(m.P[i * 3]! - x, m.P[i * 3 + 1]! - y, m.P[i * 3 + 2]! - z))
    assert.ok(near < 1e-6, `la esquina ${[x, y, z]}, a ${near}`)
  }
  assert.ok(k.doc.state.objects.get("p")!.mesh !== m, "con `name`, la original se queda")
})

test("con `mirror` las dos mitades son iguales punto por punto, y la costura está en el centro", () => {
  const k = fresh()
  go(k, { op: "clay.create", name: "cabeza", resolution: 90, blend: 0.05, parts: [{ name: "a", shape: "ellipsoid", at: [0, 0, 0.5], radii: [0.3, 0.35, 0.4] }, { name: "n", shape: "capsule", from: [0, -0.3, 0.52], to: [0, -0.44, 0.44], radius: 0.05 }, { name: "o", shape: "ellipsoid", at: [0.32, 0, 0.55], radii: [0.05, 0.08, 0.13] }, { name: "p", shape: "ellipsoid", at: [-0.32, 0, 0.55], radii: [0.05, 0.08, 0.13] }] }, { op: "clay.bake", target: "cabeza" })
  const r = go(k, { op: "mesh.retopo", target: "cabeza", faces: 1600, mirror: "x" }), m = meshOf(k, "cabeza"), at = new Set<string>()
  assert.deepEqual({ ...flaws(m) }, { loose: 0, twice: 0, euler: 2 })
  const key = (x: number, y: number, z: number): string => [x, y, z].map((v) => Math.round(v * 1e7)).join()
  for (let i = 0; i < m.nv; i++) at.add(key(m.P[i * 3]!, m.P[i * 3 + 1]!, m.P[i * 3 + 2]!))
  let middle = 0
  for (let i = 0; i < m.nv; i++) { assert.ok(at.has(key(-m.P[i * 3]!, m.P[i * 3 + 1]!, m.P[i * 3 + 2]!)), "cada vértice tiene su pareja"); if (m.P[i * 3] === 0) middle++ }
  assert.ok(middle > 20, `${middle} en el centro`)
  assert.ok(Number.parseFloat(r.quads) > 99, r.quads)
})

test("una lámina abierta conserva su borde, cada cara su material, y lo mal pedido se dice", () => {
  const k = fresh()
  go(k, { op: "material.create", name: "a", color: "#ff0000" }, { op: "material.create", name: "b", color: "#0000ff" }, { op: "mesh.plane", name: "l", size: [1, 1], segments: 10 }, { op: "material.assign", target: "l", material: "a" }, { op: "material.assign", target: "l", material: "b", faces: { where: "c.x > 0" } })
  go(k, { op: "mesh.retopo", target: "l", faces: 300 })
  const m = meshOf(k, "l"), area = [0, 0]
  assert.ok(Math.abs(m.area() - 1) < 1e-6, `mide ${m.area()}`)
  for (let f = 0; f < m.nf; f++) area[m.FM[f]!]! += m.faceArea(f)
  assert.ok(Math.abs(area[0]! - 0.5) < 0.01 && Math.abs(area[1]! - 0.5) < 0.01, `los materiales, ${area}`)
  for (const [extra, path] of [[{ mirror: "w" }, "mirror"], [{ mirror: { axis: "x", at: 5 } }, "mirror"], [{ faces: 100, size: 0.1 }, "size"], [{ guides: [[1, 2]] }, "guides"], [{ size: 1e-5 }, "size"]] as const) {
    const r = k.do({ ops: [{ op: "mesh.retopo", target: "l", ...extra }] } as any) as any
    assert.equal(r.ok, false)
    assert.equal(r.error.path, path)
  }
})
