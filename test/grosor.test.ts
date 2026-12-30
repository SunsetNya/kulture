// Dar grosor: parejo, por los dos lados, distinto por zonas, en curvas cerradas y en tabiques que se juntan.
import { test } from "node:test"
import assert from "./asegura.ts"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import * as prim from "../src/mesh/primitives.ts"
import * as edit from "../src/mesh/edit.ts"
import { type PolyMesh, foldedFace } from "../src/mesh/mesh.ts"
import { thicken } from "../src/mesh/thick.ts"
import { evaluatedMesh } from "../src/core/doc.ts"
import { Kulture } from "../src/engine.ts"

const near = (a: number, b: number, tol = 1e-9, what = "") => assert.ok(Math.abs(a - b) <= tol, `${what} ${a} ≈ ${b}`)
const fresh = (): any => new Kulture(mkdtempSync(join(tmpdir(), "grosor-")))
const run = (k: any, ...ops: any[]) => { const r = k.do({ ops }); assert.ok(r.ok, JSON.stringify(r.error)); return r }
const mesh = (k: any, id: string): PolyMesh => k.doc.state.objects.get(id).mesh
const solid = (m: PolyMesh, what: string) => { assert.deepEqual(m.edges().tally, { open: 0, crowded: 0 }, what); for (let f = 0; f < m.nf; f++) assert.ok(!foldedFace(m, f), `${what}: cara ${f}`) }
const thick = (m: PolyMesh, o: any = {}) => { const { t = 0.1, ...rest } = o; return thicken(m, { thickness: () => t, out: 0, rim: true, clamp: true, ...rest }) }

test("una caja sin tapa: el grosor es el mismo en paredes y fondo, dentro, fuera o a los dos lados", () => {
  const box = prim.box([1, 1, 1]), open = edit.deleteFaces(box, Uint8Array.from({ length: 6 }, (_, f) => +(box.regionOf(f) === "top")))
  const inside = thick(open).mesh, outside = thick(open, { out: 1 }).mesh, both = thick(open, { out: 0.5 }).mesh
  for (const [what, m, v] of [["dentro", inside, 1 - 0.8 * 0.8 * 0.9], ["fuera", outside, 1.2 * 1.2 * 1.1 - 1], ["a los dos lados", both, 1.1 * 1.1 * 1.05 - 0.9 * 0.9 * 0.95]] as const) { solid(m, what); near(m.volume(), v, 1e-6, what) }
  assert.deepEqual([inside.bbox().max[0], outside.bbox().max[0], both.bbox().max[0]].map((x) => Math.round(x * 1e6) / 1e6), [0.5, 0.6, 0.55])
  assert.equal(inside.regionCounts().rim, 4)
  assert.deepEqual(thick(open, { rim: false }).mesh.edges().tally, { open: 8, crowded: 0 })
})

test("donde la curva es más cerrada que el grosor, se afina ahí, no se da la vuelta y se dice", () => {
  // Un tubo fino de 2 cm de radio con 3 cm de pared: no cabe
  const pipe = prim.cylinder({ radius: 0.02, height: 0.2, segments: 24 }), open = edit.deleteFaces(pipe, Uint8Array.from({ length: pipe.nf }, (_, f) => +(pipe.regionOf(f) !== "side")))
  const r = thick(open, { t: 0.03 })
  solid(r.mesh, "tubo")
  assert.equal(r.thinned, 48)
  assert.ok(r.least > 0.015 && r.least < 0.02, `${r.least}`)
  assert.ok(r.mesh.volume() > 0)
  // En una pieza con una zona cerrada, lo demás conserva su grosor
  const k = fresh()
  run(k, { op: "mesh.lathe", name: "v", profile: [[0.1, 0], [0.1, 0.1], [0.01, 0.13], [0.01, 0.2], [0.08, 0.23]], segments: 32 }, { op: "mesh.delete", target: "v", faces: { where: "abs(n.z) > 0.99" } })
  const out = run(k, { op: "mesh.solidify", target: "v", thickness: 0.02 })
  assert.match(out.warnings.join(), /la forma es tan cerrada/)
  assert.ok(out.results[0].closed && out.results[0].thinned < mesh(k, "v").nv / 2)
})

test("distinto por zonas: con una fórmula y por caras, y también en vivo", () => {
  const k = fresh()
  run(k, { op: "mesh.plane", name: "p", size: [1, 1], segments: 10 }, { op: "mesh.solidify", target: "p", thickness: 0.1, vary: "u" })
  // De nada a diez centímetros: una cuña
  near(mesh(k, "p").volume(), 0.05, 1e-4)
  run(k, { op: "mesh.plane", name: "q", size: [1, 1], segments: 10 }, { op: "modifier.add", target: "q", type: "solidify", thickness: 0.1, side: "both", vary: [{ faces: { where: "c.x > 0.25" }, thickness: 0.3 }] })
  const q = evaluatedMesh(k.doc.state.objects.get("q"))
  solid(q, "por zonas")
  near(q.bbox().max[2], 0.15)
  near(q.volume(), 0.1 * 0.7 + 0.2 * 0.1 + 0.3 * 0.2, 1e-9)
  const bad = k.do({ ops: [{ op: "mesh.solidify", target: "p", thickness: 0.1, vary: "u +" }] })
  assert.match(bad.error.message, /se acaba antes de tiempo/)
})

test("tabiques que se juntan en una T, y un aviso si la pieza se atraviesa", () => {
  // Tres paredes que salen de la misma arista
  const k = fresh()
  run(k, { op: "mesh.build", name: "t", points: [[0, 0, 0], [0, 0, 1], [1, 0, 0], [1, 0, 1], [-1, 0, 0], [-1, 0, 1], [0, 1, 0], [0, 1, 1]], faces: [[0, 2, 3, 1], [4, 0, 1, 5], [0, 6, 7, 1]] })
  const r = run(k, { op: "mesh.solidify", target: "t", thickness: 0.1, side: "both" }).results[0]
  assert.equal(r.closed, true)
  // Dos metros de pared y otra de un metro que entra cinco centímetros en ella
  near(mesh(k, "t").volume(), 0.2 + 0.095, 1e-6)
  run(k, { op: "mesh.plane", name: "a", size: 1, at: [5, 0, 0] }, { op: "mesh.plane", name: "b", size: 1, at: [5.2, 0.1, 0.05] }, { op: "object.join", target: ["a", "b"] })
  assert.match(run(k, { op: "mesh.solidify", target: "a", thickness: 0.1 }).warnings.join(), /se atraviesa en 1 sitio/)
})
