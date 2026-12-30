// Tapar huecos de varias maneras, puentes que avisan si atraviesan la pieza, y de triángulos a cuadros.
import { test } from "node:test"
import assert from "./asegura.ts"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import * as prim from "../src/mesh/primitives.ts"
import * as edit from "../src/mesh/edit.ts"
import { openRims } from "../src/mesh/bridge.ts"
import { fillLoops } from "../src/mesh/fill.ts"
import { evenTriangles, pairUp } from "../src/mesh/pairs.ts"
import { type PolyMesh, foldedFace } from "../src/mesh/mesh.ts"
import { Kulture } from "../src/engine.ts"

const near = (a: number, b: number, tol = 1e-9, what = "") => assert.ok(Math.abs(a - b) <= tol, `${what} ${a} ≈ ${b}`)
const fresh = (): any => new Kulture(mkdtempSync(join(tmpdir(), "tapas-")))
const run = (k: any, ...ops: any[]) => { const r = k.do({ ops }); assert.ok(r.ok, JSON.stringify(r.error)); return r }
const fails = (k: any, op: any, re: RegExp) => { const r = k.do({ ops: [op] }); assert.equal(r.ok, false, JSON.stringify(r)); assert.match(`${r.error.message} ${r.error.hint ?? ""}`, re) }
const mesh = (k: any, id: string): PolyMesh => k.doc.state.objects.get(id).mesh
function closed(m: PolyMesh, what: string) {
  assert.deepEqual(m.edges().tally, { open: 0, crowded: 0 }, what)
  const once = new Set<number>()
  for (let f = 0; f < m.nf; f++) { assert.ok(!foldedFace(m, f), `${what}: cara ${f} cruzada`); m.face(f).forEach((a, i, v) => { const k = a * m.nv + v[(i + 1) % v.length]; assert.ok(!once.has(k), `${what}: lado repetido`); once.add(k) }) }
}
const cap = (m: PolyMesh, style: any) => fillLoops(m, openRims(m).filter((r) => r.closed).map((r) => r.loops[0]), { style })

test("un agujero en una esfera se cierra siguiendo su curva", () => {
  for (const [what, s, hole] of [["de cuadros", prim.quadSphere(0.5, 16), (c: number[]) => c[1] < -0.42], ["en el polo", prim.uvSphere(0.5, 48, 24), (c: number[]) => c[2] > 0.4], ["grande", prim.quadSphere(0.5, 16), (c: number[]) => c[0] > 0.3]] as const) {
    const cut = edit.deleteFaces(s, Uint8Array.from({ length: s.nf }, (_, f) => +hole(s.faceCenter(f)))), r = cap(cut, "smooth")
    // Sin decir cómo, lo que no es plano se cierra así; un corte recto, como el del polo, con una tapa
    assert.equal(cap(cut, "auto").filled[0].style, what === "en el polo" ? "flat" : "smooth", what)
    closed(r.mesh, what)
    // Los puntos nuevos caen casi en la esfera de antes, y desde luego no en el plano del agujero
    let off = 0
    for (let f = 0; f < r.mesh.nf; f++) if (r.mesh.regionOf(f) === "fill") for (const v of r.mesh.face(f)) off = Math.max(off, Math.abs(Math.hypot(...r.mesh.vert(v)) - 0.5))
    assert.ok(off < 0.02, `${what}: se aparta ${off}`)
    // Lo que falta para volver a ser la esfera: ni la quinta parte de lo que falta con una tapa o con una rejilla
    const lost = (m: PolyMesh): number => Math.abs(edit.triangulate(m).volume() - edit.triangulate(s).volume())
    for (const other of ["flat", "grid"]) assert.ok(lost(r.mesh) < lost(cap(cut, other).mesh) / 5, `${what}, contra ${other}: ${lost(r.mesh)} y ${lost(cap(cut, other).mesh)}`)
  }
})

test("cada estilo, lo suyo: una cara, cuadros, abanico, y con lados impares", () => {
  const tube = edit.deleteFaces(prim.cylinder({ radius: 0.5, height: 1, segments: 16 }), Uint8Array.from({ length: 18 }, (_, f) => +(prim.cylinder({ radius: 0.5, height: 1, segments: 16 }).regionOf(f) === "top")))
  const flat = cap(tube, "flat"), grid = cap(tube, "grid"), fan = cap(tube, "fan"), dome = cap(tube, "smooth")
  for (const [what, r] of Object.entries({ flat, grid, fan, dome })) closed(r.mesh, what)
  assert.equal(flat.mesh.regionCounts().fill, 1)
  assert.equal(grid.mesh.regionCounts().fill, 16)
  assert.equal(fan.mesh.regionCounts().fill, 16)
  near(grid.mesh.volume(), flat.mesh.volume(), 1e-9, "la rejilla de un hueco plano es plana:")
  // Sube como una cúpula, sin pasar de la media esfera
  const top = dome.mesh.bbox().max[2]
  assert.ok(top > 0.5 && top < 1, `${top}`)
  // Y sale siguiendo la pared: con una tapa el quiebro del borde es de 90°; con la cúpula, menos de la mitad
  const wall = edit.deleteFaces(prim.cylinder({ radius: 0.5, height: 1, segments: 32, rings: 12 }), Uint8Array.from({ length: 32 * 12 + 2 }, (_, f) => +(prim.cylinder({ radius: 0.5, height: 1, segments: 32, rings: 12 }).regionOf(f) === "top"))), d = cap(wall, "smooth").mesh, N = d.faceNormals()
  let kink = 0
  for (const k of d.edges().keys()) { const fs = d.edges().get(k)!; if (fs.length === 2 && (d.regionOf(fs[0]) === "fill") !== (d.regionOf(fs[1]) === "fill")) { const [a, b] = fs; kink = Math.max(kink, (Math.acos(Math.min(1, N[a * 3] * N[b * 3] + N[a * 3 + 1] * N[b * 3 + 1] + N[a * 3 + 2] * N[b * 3 + 2])) * 180) / Math.PI) } }
  assert.ok(kink < 45, `quiebro de ${kink}°`)
  for (let f = 0; f < grid.mesh.nf; f++) if (grid.mesh.regionOf(f) === "fill") assert.equal(grid.mesh.faceSize(f), 4)
  const c15 = prim.cylinder({ radius: 0.5, height: 1, segments: 15 }), odd = cap(edit.deleteFaces(c15, Uint8Array.from({ length: c15.nf }, (_, f) => +(c15.regionOf(f) === "top"))), "grid")
  closed(odd.mesh, "quince lados")
  assert.equal(odd.mesh.nv, 30 + 1 + 9, "un punto más en el borde y los de dentro")
})

test("un hueco retorcido no se tapa con una cara cruzada", () => {
  // El borde sube y baja: una sola cara saldría doblada
  const w = prim.cylinder({ radius: 0.5, height: 1, segments: 24 }), P = w.P.slice()
  for (let v = 0; v < w.nv; v++) if (P[v * 3 + 2] > 0) P[v * 3 + 2] += 0.3 * Math.sin(2 * Math.atan2(P[v * 3 + 1], P[v * 3]))
  const open = edit.deleteFaces(w.withPositions(P), Uint8Array.from({ length: w.nf }, (_, f) => +(w.regionOf(f) === "top")))
  for (const style of ["auto", "flat", "grid", "fan"]) closed(cap(open, style).mesh, style)
  assert.equal(cap(open, "flat").mesh.regionCounts().fill, 22, "los triángulos justos")
})

test("mesh.fill: el hueco que se diga, con su material, y sin tocar los demás", () => {
  const k = fresh()
  run(k, { op: "material.create", name: "corcho", color: "#aa7744" }, { op: "mesh.cylinder", name: "t", radius: 0.2, height: 1, segments: 12 }, { op: "mesh.delete", target: "t", faces: ["top", "bottom"] })
  const r = run(k, { op: "mesh.fill", target: "t", hole: [0, 0, 1], style: "grid", material: "corcho", tag: "tapon" }).results[0], o = k.doc.state.objects.get("t")
  assert.deepEqual([r.filled, r.openEdges, r.style], [1, 12, "grid"])
  for (let f = 0; f < o.mesh.nf; f++) assert.equal(o.materials[o.mesh.FM[f]] === "corcho", o.mesh.regionOf(f) === "tapon")
  assert.ok(run(k, { op: "mesh.fill", target: "t", edges: { where: "m.z < 0" } }).results[0].closed)
  fails(k, { op: "mesh.fill", target: "t" }, /no tiene huecos/)
})

test("un puente que atraviesa la pieza se dice; con cintura, mide lo que se pide", () => {
  const k = fresh()
  // De una cara a otra de una U, recto por dentro del brazo de en medio
  run(k, { op: "mesh.box", name: "u", size: [1, 1, 1], segments: [5, 1, 5] }, { op: "mesh.box", name: "bola", size: [0.3, 0.3, 0.3], at: [0.7, 0, 0] }, { op: "object.join", target: ["u", "bola"], pivot: [0, 0, 0] })
  const asa = run(k, { op: "mesh.bridge", target: "u", from: { where: "n.x > 0.9 && c.z > 0.35 && c.x < 0.6" }, to: { where: "n.x > 0.9 && c.z < -0.35 && c.x < 0.6" }, curve: 0.5 })
  assert.ok(asa.results[0].crosses > 0)
  assert.match(asa.warnings.join(), /el puente atraviesa la pieza en \d+ sitio/)
  run(k, { op: "mesh.box", name: "a", size: 1 }, { op: "mesh.box", name: "b", size: 1, at: [0, 0, 3] }, { op: "object.join", target: ["a", "b"], pivot: [0, 0, 0] })
  const r = run(k, { op: "mesh.bridge", target: "a", from: { where: "n.z > 0.9 && c.z < 1" }, to: { where: "n.z < -0.9 && c.z > 1" }, waist: 0.4, segments: 8 })
  assert.equal(r.results[0].crosses, undefined)
  const m = mesh(k, "a"), mid = Array.from({ length: m.nv }, (_, v) => m.vert(v)).filter((p) => Math.abs(p[2] - 1.5) < 1e-6)
  assert.equal(mid.length, 4)
  for (const p of mid) near(Math.abs(p[0]), 0.2, 1e-9)
  closed(m, "cuello")
  fails(k, { op: "mesh.bridge", target: "a", from: { where: "n.x > 0.9" }, to: { where: "n.x < -0.9" }, waist: -1 }, /mayor que 0/)
})

test("de triángulos a cuadros, y triángulos sin agujas", () => {
  const g = prim.box([1, 1, 1], [6, 5, 4]), back = pairUp(edit.triangulate(g), 40)
  assert.deepEqual([back.mesh.nf, back.pairs], [g.nf, g.nf], "vuelven a ser los mismos cuadros")
  near(back.mesh.volume(), 1)
  const s = pairUp(prim.icoSphere(0.5, 3), 40).mesh
  let left = 0
  for (let f = 0; f < s.nf; f++) if (s.faceSize(f) === 3) left++
  assert.ok(left < 0.12 * 1280, `${left} sueltos`)
  // Un abanico de agujas en un círculo: girando diagonales, el ángulo más cerrado mejora
  const c = edit.triangulate(prim.cylinder({ radius: 0.5, height: 0.1, segments: 40 })), e = evenTriangles(c), sharp = (m: PolyMesh): number => { let least = 9; for (let f = 0; f < m.nf; f++) if (Math.abs(m.faceNormal(f)[2]) > 0.9) { const p = m.face(f).map((v) => m.vert(v)); for (let i = 0; i < 3; i++) { const u = p[(i + 1) % 3].map((x, d) => x - p[i][d]), w = p[(i + 2) % 3].map((x, d) => x - p[i][d]); least = Math.min(least, Math.acos((u[0] * w[0] + u[1] * w[1]) / Math.hypot(...u) / Math.hypot(...w))) } } return least }
  assert.equal(e.mesh.nf, c.nf)
  near(e.mesh.volume(), c.volume())
  assert.ok(sharp(e.mesh) >= sharp(c) - 1e-12)
})
