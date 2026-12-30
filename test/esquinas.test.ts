// Matar esquinas: que el corte quite justo lo que debe, que lo redondo sea de verdad una esfera que entra sin quiebro en cada cara, que las
// costuras de una cara partida no estorben, y que donde no quepa se estreche y se diga.

import { after, test } from "node:test"
import assert from "./asegura.ts"
import { mkdirSync, mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Kulture } from "../src/engine.ts"
import { evaluatedMesh } from "../src/core/doc.ts"
import { bevelCorners, selectCorners } from "../src/mesh/corners.ts"
import { MeshBuilder, type PolyMesh, triangulateFace } from "../src/mesh/mesh.ts"
import { type Vec3, v3 } from "../src/math/vec.ts"

const engines: Kulture[] = [], root = mkdtempSync(join(tmpdir(), "kulture-"))
mkdirSync(join(root, "proyectos"), { recursive: true })
const fresh = (): any => { const k = new Kulture(root); engines.push(k); return k }
after(async () => { for (const k of engines) await k.close() })
const go = (k: any, ...ops: object[]): any => { const r = k.do({ ops }); assert.ok(r.ok, JSON.stringify(r.error)); return r }
const meshOf = (k: any, id: string): PolyMesh => k.doc.state.objects.get(id).mesh
const health = (k: any, id: string): any => k.ask({ what: "health", object: id }).health[id]
const near = (a: number, b: number, tol = 1e-4): void => assert.ok(Math.abs(a - b) <= tol, `${a} no es ${b}`)
/** La misma malla con todas sus caras en triángulos. */
function split(m: PolyMesh): PolyMesh { const b = new MeshBuilder(); b.appendVertices(m); for (let f = 0; f < m.nf; f++) { const t: number[] = []; triangulateFace(m, f, t); for (let i = 0; i < t.length; i += 3) b.face([t[i], t[i + 1], t[i + 2]], m.regionOf(f), m.FM[f]) } return b.build() }
function volume(m: PolyMesh): number { let v = 0; const t: number[] = []; for (let f = 0; f < m.nf; f++) triangulateFace(m, f, t); for (let i = 0; i < t.length; i += 3) v += v3.dot(m.vert(t[i]), v3.cross(m.vert(t[i + 1]), m.vert(t[i + 2]))) / 6; return v }
const closed = (m: PolyMesh): boolean => [...m.edges().values()].every((f) => f.length === 2)

test("el corte recto quita ocho pirámides justas, y a media arista los cortes se tocan en un punto: un cuboctaedro", () => {
  const k = fresh()
  go(k, { op: "mesh.box", name: "a", size: 1 }, { op: "mesh.box", name: "b", size: 1 })
  const r = go(k, { op: "mesh.bevel", target: "a", corners: true, width: 0.3 }).results[0]
  assert.deepEqual([r.corners, r.newRegion, r.clamped], [8, "corner", undefined])
  near(health(k, "a").volume, 1 - (8 * 0.3 ** 3) / 6)
  assert.equal(meshOf(k, "a").regionCounts().corner, 8)
  go(k, { op: "mesh.bevel", target: "b", corners: true, width: 0.5 })
  const h = health(k, "b")
  assert.deepEqual([h.verts, h.faces, h.tris, h.quads, h.ok], [12, 14, 8, 6, true])
  near(h.volume, 5 / 6)
  // Una sola, por su sitio; las otras siguen
  go(k, { op: "mesh.box", name: "c", size: 1 }, { op: "mesh.bevel", target: "c", corners: { near: [0.5, 0.5, 1] }, width: 0.2, tag: "punta" })
  near(health(k, "c").volume, 1 - 0.2 ** 3 / 6)
  assert.equal(meshOf(k, "c").regionCounts().punta, 1)
})

test("redondeada, la esquina es un trozo de esfera que sale de cada arista sin quiebro", () => {
  const k = fresh(), w = 0.3
  go(k, { op: "mesh.box", name: "a", size: 1 }, { op: "mesh.bevel", target: "a", corners: true, width: w, segments: 6 })
  const m = meshOf(k, "a"), box = m.bbox(), tip: Vec3 = [box.max[0], box.max[1], box.max[2]], C = tip.map((x) => x - w) as unknown as Vec3
  assert.ok(health(k, "a").ok)
  let points = 0, closest = Infinity
  for (let i = 0; i < m.nv; i++) { const q = m.vert(i); if (q.some((x, c) => x < tip[c] - w - 1e-9)) continue; points++; near(v3.dist(q, C), w * Math.SQRT2, 1e-9); closest = Math.min(closest, v3.dist(q, tip)) }
  // El centro del casquete, donde lo pone la esfera
  assert.ok(points > 40)
  near(closest, w * (Math.sqrt(3) - Math.SQRT2), 1e-9)
  // El arco empieza siguiendo la arista
  const c: Vec3 = [tip[0] - w, tip[1], tip[2]], first = m.P.length && [...Array(m.nv).keys()].map((i) => m.vert(i)).filter((q) => Math.abs(q[2] - tip[2]) < 1e-9 && q[0] > c[0] + 1e-9 && q[1] < tip[1] - 1e-9).sort((a, b) => v3.dist(a, c) - v3.dist(b, c))[0]
  assert.ok(first && (tip[1] - first[1]) / (first[0] - c[0]) < 0.15, `${first}`)
})

test("una chapa abierta: sus cuatro esquinas, redondas y con su área exacta", () => {
  const k = fresh(), r = 0.15, n = 8
  go(k, { op: "mesh.plane", name: "hoja", size: [1, 0.7], segments: [3, 2] })
  assert.equal(selectCorners(meshOf(k, "hoja"), "boundary").size, 4)
  assert.equal(go(k, { op: "mesh.bevel", target: "hoja", corners: true, width: r, segments: n }).results[0].corners, 4)
  // En una caja sin tapa, "boundary" son las cuatro de la boca
  go(k, { op: "mesh.box", name: "caja", size: 1 }, { op: "mesh.delete", target: "caja", faces: "top" })
  assert.deepEqual([selectCorners(meshOf(k, "caja"), true).size, selectCorners(meshOf(k, "caja"), "boundary").size], [8, 4])
  // Cada cuarto de círculo, hecho de n triángulos iguales
  near(health(k, "hoja").area, 0.7 - 4 * (r * r - (n * r * r * Math.sin(Math.PI / 2 / n)) / 2), 6e-5)
})

test("las costuras de una cara partida no cambian el corte, ni recto ni redondo", () => {
  const k = fresh()
  go(k, { op: "mesh.box", name: "a", size: 1 })
  const whole = meshOf(k, "a"), cut = split(whole)
  assert.equal(cut.nf, 12)
  for (const segments of [1, 5]) {
    const a = bevelCorners(whole, selectCorners(whole, true), { width: 0.3, segments }), b = bevelCorners(cut, selectCorners(cut, true), { width: 0.3, segments })
    assert.ok(closed(a.mesh) && closed(b.mesh) && b.corners === 8)
    near(volume(b.mesh), volume(a.mesh), segments === 1 ? 1e-9 : 2e-4)
  }
})

test("con más de tres aristas, la punta de una pirámide queda simétrica; y en un vértice cualquiera, cerrada", () => {
  const k = fresh()
  go(k, { op: "mesh.cylinder", name: "p", radius: 0.6, radiusTop: 0, height: 1, segments: 4 }, { op: "mesh.sphere", name: "s", radius: 0.5, segments: 12, rings: 8 })
  const m = meshOf(k, "p"), top = m.bbox().max[2], a = bevelCorners(m, selectCorners(m, { where: `z > ${top - 0.01}` }), { width: 0.35, segments: 5 })
  assert.ok(closed(a.mesh) && a.corners === 1)
  const list = Array.from({ length: a.mesh.nv }, (_, i) => a.mesh.vert(i)), axis: Vec3 = v3.scale(v3.add(m.bbox().min, m.bbox().max), 0.5)
  for (const q of list) { const [x, y] = [q[0] - axis[0], q[1] - axis[1]]; assert.ok(list.some((o) => Math.hypot(o[0] - axis[0] + y, o[1] - axis[1] - x, o[2] - q[2]) < 1e-6), `${q}`) }
  assert.ok(Math.max(...list.map((q) => q[2])) < top - 0.05)
  // De base torcida no hay una esfera exacta: el casquete se despega de ella poco a poco, sin un escalón junto al borde
  const b = new MeshBuilder(), [p0, p1, p2, p3, tip] = [[-0.8, -0.25, 0], [0.8, -0.25, 0], [0.8, 0.9, 0], [-0.8, 0.25, 0], [0.1, 0, 0.6]].map((q) => b.vertex(q as Vec3))
  for (const f of [[p3, p2, p1, p0], [p0, p1, tip], [p1, p2, tip], [p2, p3, tip], [p3, p0, tip]]) b.face(f, "lado")
  const long = bevelCorners(b.build(), new Set([tip]), { width: 0.25, segments: 8 }).mesh, N = long.faceNormals()
  let worst = 1
  for (const [, [f, g]] of long.edges()) if (long.regionOf(f) === "corner" && long.regionOf(g) === "corner") worst = Math.min(worst, N[f * 3] * N[g * 3] + N[f * 3 + 1] * N[g * 3 + 1] + N[f * 3 + 2] * N[g * 3 + 2])
  assert.ok(closed(long) && worst > Math.cos((65 * Math.PI) / 180), `${(Math.acos(worst) * 180) / Math.PI}° entre dos caras del casquete`)
  const s = meshOf(k, "s"), all = bevelCorners(s, selectCorners(s, "all"), { width: 0.03 })
  assert.ok(closed(all.mesh) && all.skipped === 0 && all.corners === s.nv && volume(all.mesh) < volume(s) && volume(all.mesh) > 0.97 * volume(s))
})

test("donde no cabe se estrecha y se dice; en un entrante no se cruza; y lo que no casa se explica", () => {
  const k = fresh()
  go(k, { op: "mesh.box", name: "a", size: [1, 1, 0.2] })
  const r = go(k, { op: "mesh.bevel", target: "a", corners: true, width: 0.3 })
  assert.ok(r.results[0].clamped && r.results[0].minWidth === 0.1 && health(k, "a").ok, JSON.stringify(r.results[0]))
  assert.match(`${r.warnings}`, /se estrechó hasta 0\.1/)
  // Una chapa con una muesca que llega casi a la esquina: el corte ancho la cruzaría
  const b = new MeshBuilder(), f = [[0, 0], [1, 0], [1, 1], [0.12, 0.14], [0, 1]].map(([x, y]) => b.vertex([x, y, 0]))
  b.face(f, "hoja")
  const m = b.build(), c = bevelCorners(m, new Set([0]), { width: 0.5 })
  assert.ok(c.clamped && c.minWidth < 0.27 && c.minWidth > 0.05, `${c.minWidth}`)
  assert.equal(k.do({ ops: [{ op: "mesh.bevel", target: "a", corners: { where: "z > 9" }, width: 0.01 }] }).error.code, "empty_selection")
  assert.match(k.do({ ops: [{ op: "mesh.bevel", target: "a", corners: "puntas", width: 0.01 }] }).error.hint, /boundary/)
  assert.match(k.do({ ops: [{ op: "mesh.bevel", target: "a", corners: true, edges: "sharp", width: 0.01 }] }).error.message, /edges.*corners/)
})

test("como modificador sigue a la forma, y se puede hornear", () => {
  const k = fresh()
  go(k, { op: "mesh.box", name: "a", size: 1 }, { op: "modifier.add", target: "a", type: "bevel", corners: true, width: 0.2, segments: 1 })
  const seen = (): PolyMesh => evaluatedMesh(k.doc.state.objects.get("a"))
  near(volume(seen()), 1 - (8 * 0.2 ** 3) / 6, 1e-9)
  assert.equal(meshOf(k, "a").nv, 8)
  go(k, { op: "modifier.update", target: "a", type: "bevel", corners: { where: "x > 0" } })
  near(volume(seen()), 1 - (4 * 0.2 ** 3) / 6, 1e-9)
  go(k, { op: "modifier.apply", target: "a" })
  near(health(k, "a").volume, 1 - (4 * 0.2 ** 3) / 6)
})
