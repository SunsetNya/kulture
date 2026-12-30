// Esculpir: que cada pincel haga lo suyo y nada más, que la malla se afine solo por donde pasa y siguiendo la curva, que lo protegido no se
// toque, y que los detalles de un nivel fino sigan ahí cuando cambia la forma grande.

import { after, test } from "node:test"
import assert from "./asegura.ts"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Kulture } from "../src/engine.ts"
import { type Obj, evaluatedMesh, worldMatrix } from "../src/core/doc.ts"
import { type Vec3, m4, v3 } from "../src/math/vec.ts"
import { type PolyMesh, trianglesOf } from "../src/mesh/mesh.ts"
import { sculpted, reliefOf } from "../src/mesh/relief.ts"
import { plane } from "../src/mesh/primitives.ts"
import { sculptStroke } from "../src/mesh/sculpt.ts"
import { Probe } from "../src/query/probe.ts"

const engines: Kulture[] = [], root = mkdtempSync(join(tmpdir(), "kulture-"))
const fresh = (at = mkdtempSync(join(tmpdir(), "kulture-"))): any => { const k = new Kulture(at); engines.push(k); return k }
after(async () => { for (const k of engines) await k.close() })
const go = (k: any, ...ops: object[]): any => { const r = k.do({ ops }); assert.ok(r.ok, JSON.stringify(r.error)); return r }
const mesh = (k: any, id: string): PolyMesh => k.doc.state.objects.get(id).mesh
const seen = (k: any, id: string): PolyMesh => evaluatedMesh(k.doc.state.objects.get(id))
/** Lo que sobresale la superficie por una dirección desde el centro. */
const out = (m: PolyMesh, way: Vec3, from: Vec3 = [0, 0, 0]): number => { const t = trianglesOf(m, 180), hit = new Probe(t.positions, t.normals).cast(v3.add(from, v3.scale(v3.norm(way), 5)), v3.scale(v3.norm(way), -1)); return 5 - hit!.t }
const ball = (k: any, segments = 64, rings = 48): void => void go(k, { op: "mesh.sphere", name: "b", radius: 1, segments, rings })
/** Una plancha llana, para medir alturas sin curvas de por medio. */
const slab = (k: any): void => void go(k, { op: "mesh.plane", name: "p", size: [2, 2] }, { op: "mesh.refine", target: "p", size: 0.04 })
const high = (m: PolyMesh, x: number, y: number): number => { let best = 0, far = Infinity; for (let v = 0; v < m.nv; v++) { const d = Math.hypot(m.P[v * 3] - x, m.P[v * 3 + 1] - y); if (d < far) (far = d), (best = m.P[v * 3 + 2]) } return best }

test("cada pincel hace lo suyo: la capa no se acumula, la espátula rellena, raspar solo baja y retorcer solo gira", () => {
  const k = fresh()
  slab(k)
  const cross = [[-0.6, 0, 0], [0.6, 0, 0], [0.6, 0.3, 0], [0, 0.3, 0], [0, -0.6, 0]]
  go(k, { op: "sculpt.stroke", target: "p", kind: "layer", path: cross, radius: 0.15, strength: 0.05, falloff: "flat" })
  for (const [x, y] of [[-0.4, 0], [0, 0], [0, -0.4], [0.3, 0.3]]) assert.ok(Math.abs(high(mesh(k, "p"), x, y) - 0.05) < 0.002, `la misma altura también donde se cruza: ${high(mesh(k, "p"), x, y)}`)
  assert.equal(high(mesh(k, "p"), 0.8, -0.8), 0)
  // Raspar un bulto: baja lo que sobresale y no hunde lo de al lado
  const top = high(mesh(k, "p"), -0.4, 0)
  go(k, { op: "sculpt.stroke", target: "p", kind: "scrape", path: [[-0.4, 0, 0.05], [-0.35, 0, 0.05], [-0.4, 0, 0.05]], radius: 0.4, strength: 0.01 })
  const low = Math.min(...Array.from({ length: mesh(k, "p").nv }, (_, v) => mesh(k, "p").P[v * 3 + 2]))
  assert.ok(high(mesh(k, "p"), -0.4, 0) < 0.8 * top && low > -1e-9, `raspado de ${top} a ${high(mesh(k, "p"), -0.4, 0)}, mínimo ${low}`)
  // Junto a un hoyo, raspar no lo rellena
  const r = fresh()
  slab(r)
  go(r, { op: "sculpt.stroke", target: "p", kind: "draw", path: [[0.12, 0, 0]], radius: 0.12, strength: -0.06 }, { op: "sculpt.stroke", target: "p", kind: "draw", path: [[-0.12, 0, 0]], radius: 0.12, strength: 0.06 })
  const hole = high(mesh(r, "p"), 0.12, 0), hill = high(mesh(r, "p"), -0.12, 0)
  go(r, { op: "sculpt.stroke", target: "p", kind: "scrape", path: [[0, 0, 0]], radius: 0.4, strength: 0.005, snap: false })
  assert.ok(high(mesh(r, "p"), 0.12, 0) <= hole + 1e-9 && high(mesh(r, "p"), -0.12, 0) < hill - 0.005, `el hoyo sigue en ${hole} y el bulto baja de ${hill}`)
  // Y la espátula, al revés: rellena el hoyo y no baja el bulto
  const f = fresh()
  slab(f)
  go(f, { op: "sculpt.stroke", target: "p", kind: "draw", path: [[0.12, 0, 0]], radius: 0.12, strength: -0.06 }, { op: "sculpt.stroke", target: "p", kind: "draw", path: [[-0.12, 0, 0]], radius: 0.12, strength: 0.06 })
  go(f, { op: "sculpt.stroke", target: "p", kind: "clay", path: [[0, 0, 0]], radius: 0.4, strength: 0.005, snap: false })
  assert.ok(high(mesh(f, "p"), 0.12, 0) > hole + 0.005 && high(mesh(f, "p"), -0.12, 0) >= hill - 1e-9)
  // La espátula sube el fondo de un hoyo y no pasa del plano pedido
  const b = fresh()
  slab(b)
  go(b, { op: "sculpt.stroke", target: "p", kind: "draw", path: [[0, 0, 0]], radius: 0.3, strength: -0.1 })
  const pit = high(mesh(b, "p"), 0, 0)
  go(b, ...Array.from({ length: 4 }, () => ({ op: "sculpt.stroke", target: "p", kind: "clay", path: [[0, 0, 0]], radius: 0.35, strength: 0.02, snap: false })))
  const most = Math.max(...Array.from({ length: mesh(b, "p").nv }, (_, v) => mesh(b, "p").P[v * 3 + 2]))
  assert.ok(high(mesh(b, "p"), 0, 0) > pit + 0.03 && most < 0.03, `el hoyo de ${pit} a ${high(mesh(b, "p"), 0, 0)}, máximo ${most}`)
  // Retorcer: nadie cambia de altura ni de distancia al centro
  const c = fresh()
  slab(c)
  const was = mesh(c, "p")
  go(c, { op: "sculpt.stroke", target: "p", kind: "twist", path: [[0, 0, 0]], radius: 0.5, strength: 40, snap: false })
  const now = mesh(c, "p")
  let turned = 0
  for (let v = 0; v < was.nv; v++) { const p = was.vert(v), q = now.vert(v), d = Math.hypot(p[0], p[1]); assert.ok(Math.abs(q[2]) < 1e-9 && Math.abs(Math.hypot(q[0], q[1]) - d) < 1e-6); if (d > 0.02 && d < 0.08) turned = Math.max(turned, (Math.acos(Math.max(-1, Math.min(1, (p[0] * q[0] + p[1] * q[1]) / (Math.hypot(p[0], p[1]) * Math.hypot(q[0], q[1]))))) * 180) / Math.PI) }
  assert.ok(Math.abs(turned - 40) < 3, `gira ${turned}°`)
  // También en lo que sobresale: gira a la altura que tiene
  ball(c, 48, 32)
  const round = mesh(c, "b")
  go(c, { op: "sculpt.stroke", target: "b", kind: "twist", path: [[0, 0, 1]], radius: 0.8, strength: 60, snap: false })
  for (let v = 0; v < round.nv; v++) assert.ok(Math.abs(mesh(c, "b").P[v * 3 + 2] - round.P[v * 3 + 2]) < 1e-3, `a su altura: ${mesh(c, "b").P[v * 3 + 2] - round.P[v * 3 + 2]}`)
})

test("un cuerno: la punta llega al final del camino y la malla se afina al estirarse, cerrada", () => {
  const k = fresh()
  ball(k, 32, 24)
  go(k, { op: "sculpt.stroke", target: "b", kind: "hook", path: [[0.5, 0, 0.87], [0.8, 0, 1.4], [0.7, 0, 1.9]], radius: 0.25, strength: 1, detail: 0.05, symmetry: "x" })
  const m = mesh(k, "b"), box = m.bbox()
  assert.ok(box.max[2] > 1.85 && box.max[2] < 1.95, `la punta, a ${box.max[2]}`)
  const tips = [-1, 1].map((s) => Array.from({ length: m.nv }, (_, v) => m.vert(v)).filter((p) => p[2] > 1.8 && p[0] * s > 0).length)
  assert.ok(tips[0] > 3 && tips[1] > 3, `una punta a cada lado: ${tips}`)
  let long = 0
  for (const [key, faces] of m.edges()) { assert.equal(faces.length, 2, "cerrada"); const [a, b] = m.edgeFromKey(key); if (m.P[a * 3 + 2] > 1.2) long = Math.max(long, v3.dist(m.vert(a), m.vert(b))) }
  assert.ok(long < 0.1, `ninguna arista se queda estirada: ${long}`)
  assert.match(k.do({ ops: [{ op: "sculpt.stroke", target: "b", kind: "hook", path: [[0, 0, 1]], radius: 0.2 }] }).error.message, /dos puntos/)
})

test("la malla se afina solo bajo el pincel, sobre la curva y no en la recta; y las aristas vivas siguen vivas", () => {
  const k = fresh()
  ball(k, 16, 12)
  const before = mesh(k, "b").nf
  go(k, { op: "sculpt.stroke", target: "b", kind: "smooth", path: [[0, -1, 0]], radius: 0.3, strength: 0, detail: 0.04 })
  const m = mesh(k, "b")
  assert.ok(m.nf > before + 200, `${before} → ${m.nf} caras`)
  let back = 0
  for (let v = 0; v < m.nv; v++) { const p = m.vert(v), r = v3.len(p); if (p[1] < -0.95) assert.ok(r > 0.996 && r < 1.002, `sobre la esfera: ${r}`); if (p[1] > 0.3) back++ }
  const plain = fresh()
  ball(plain, 16, 12)
  assert.equal(back, Array.from({ length: mesh(plain, "b").nv }, (_, v) => mesh(plain, "b").vert(v)).filter((p) => p[1] > 0.3).length, "por detrás, la misma malla")
  // Un cubo afinado sigue siendo un cubo
  go(k, { op: "mesh.box", name: "c", size: 1, at: [3, 0, 0] }, { op: "sculpt.stroke", target: "c", kind: "smooth", path: [[3.4, -0.5, 0.4]], radius: 0.3, strength: 0, detail: 0.06 })
  const c = mesh(k, "c")
  for (let v = 0; v < c.nv; v++) assert.ok(c.vert(v).some((x) => Math.abs(Math.abs(x) - 0.5) < 1e-9), "cada vértice en una de sus caras")
  assert.match(k.do({ ops: [{ op: "sculpt.stroke", target: "b", path: [[0, -1, 0]], radius: 0.05, strength: 0.01, detail: 0.01, level: 2 }] }).error.message, /a la vez no/)
})

test("lo que se protege no se toca, y una máscara reparte el efecto", () => {
  const k = fresh()
  go(k, { op: "mesh.box", name: "c", size: 1 }, { op: "mesh.refine", target: "c", size: 0.08 })
  const was = mesh(k, "c")
  go(k, { op: "sculpt.stroke", target: "c", kind: "inflate", path: [[0.45, -0.5, 0.5]], radius: 0.4, strength: 0.05, protect: "+z" })
  let front = 0
  for (let v = 0; v < was.nv; v++) { const p = was.vert(v), d = v3.dist(p, mesh(k, "c").vert(v)); if (p[2] > 0.4999) assert.equal(d, 0, "la cara de arriba, quieta"); else front = Math.max(front, d) }
  assert.ok(front > 0.03, `y lo demás se hincha: ${front}`)
  assert.match(k.do({ ops: [{ op: "sculpt.grab", target: "c", from: [0, 0.5, 0], to: [0, 0.8, 0], radius: 0.3, faces: "-z" }] }).error.hint, /lo impiden/)
  const b = fresh()
  slab(b)
  go(b, { op: "sculpt.stroke", target: "p", kind: "draw", path: [[-0.6, 0, 0], [0.6, 0, 0]], radius: 0.4, strength: 0.1, mask: { noise: { size: 0.15 } } })
  const z = Array.from({ length: 41 }, (_, i) => high(mesh(b, "p"), -0.5 + i * 0.025, 0))
  assert.ok(Math.max(...z) - Math.min(...z) > 0.03, `desigual por la máscara: ${Math.min(...z)} a ${Math.max(...z)}`)
  assert.equal(b.do({ ops: [{ op: "sculpt.stroke", target: "p", path: [[0, 0, 0]], radius: 0.4, strength: 0.1, faces: "+z", protect: "+z" }] }).error.code, "empty_selection")
})

test("los detalles de un nivel fino van aparte: la forma grande se estira, se gira, se hace mayor o se refleja, y siguen en ella", () => {
  const k = fresh()
  ball(k, 16, 12)
  const base = mesh(k, "b")
  const r = go(k, { op: "sculpt.stroke", target: "b", kind: "draw", path: [[0, -1, 0]], radius: 0.12, strength: 0.05, level: 4 }).results[0]
  assert.equal(r.level, 4)
  assert.equal(mesh(k, "b"), base, "la malla base es la misma")
  const bump = (m: PolyMesh, way: Vec3): number => out(m, way) - out(m, [way[0] + 0.25, way[1], way[2]])
  const high0 = bump(seen(k, "b"), [0, -1, 0])
  assert.ok(high0 > 0.035, `sobresale ${high0}`)
  // Un nivel más grueso, después: el bulto grande levanta el pequeño
  go(k, { op: "sculpt.stroke", target: "b", kind: "draw", path: [[0.1, -1, 0.1]], radius: 0.5, strength: 0.1, level: 2 })
  assert.ok(out(seen(k, "b"), [0, -1, 0]) > 1.09 && bump(seen(k, "b"), [0, -1, 0]) > 0.03)
  assert.deepEqual(k.doc.state.objects.get("b").modifiers[0].relief.map((x: any) => x.level), [2, 4])
  // La malla base se estira hacia delante
  go(k, { op: "sculpt.grab", target: "b", from: [0, -1, 0], to: [0, -1.6, 0], radius: 0.9 })
  assert.ok(out(seen(k, "b"), [0, -1, 0]) > 1.4 && bump(seen(k, "b"), [0, -1, 0]) > 0.03, `sigue en la punta: ${bump(seen(k, "b"), [0, -1, 0])}`)
  // Con una matriz dentro: el doble de grande, el detalle también
  const twice = fresh()
  ball(twice, 16, 12)
  go(twice, { op: "sculpt.stroke", target: "b", kind: "draw", path: [[0.12, -1, 0]], radius: 0.12, strength: 0.05, level: 3 })
  const side = seen(twice, "b"), flipped = sculpted(side.withPositions(side.P), reliefOf(side, side, 3))
  assert.deepEqual(flipped.P, side.P, "sin cambios no hay nada que apuntar")
  go(twice, { op: "object.transform", target: "b", scale: 2 }, { op: "object.apply", target: "b" })
  assert.ok(Math.abs(seen(twice, "b").bbox().min[1] - 2 * side.bbox().min[1]) < 1e-6, "el doble")
  for (const how of [{ rotate: [20, 0, 50] }, { scale: [-1, 1, 1] }]) {
    go(twice, { op: "object.transform", target: "b", ...how })
    const world = (): Vec3[] => { const W = worldMatrix(twice.doc.state, twice.doc.state.objects.get("b")), m = seen(twice, "b"); return Array.from({ length: m.nv }, (_, v) => m4.point(W, m.vert(v))) }, was = world()
    go(twice, { op: "object.apply", target: "b" })
    world().forEach((p, v) => assert.ok(v3.dist(p, was[v]) < 2e-6, `${JSON.stringify(how)}: el vértice ${v} se va ${v3.dist(p, was[v])}`))
    assert.equal(twice.doc.state.objects.get("b").modifiers.length, how.rotate ? 1 : 0, "girado sigue siendo un nivel aparte; reflejado, pasa a la malla")
  }
})

test("se guarda, se hornea y, si cambian las caras de la base, se dice", async () => {
  const k = fresh(root)
  ball(k, 16, 12)
  go(k, { op: "sculpt.stroke", target: "b", kind: "crease", path: [[-0.2, -1, 0], [0.2, -1, 0]], radius: 0.08, strength: 0.03, level: 3 })
  const shown = seen(k, "b").P
  assert.ok((await k.io({ action: "save", file: "surco.json" })).ok)
  const b = fresh(root)
  await b.io({ action: "open", file: "surco.json" })
  assert.deepEqual(seen(b, "b").P, shown)
  const info = await k.ask({ what: "object", id: "b" })
  assert.ok(JSON.stringify(info).length < 4000 && /sculpted/.test(JSON.stringify(info)) && !/"relief"/.test(JSON.stringify(info)), "la ficha dice que está esculpido, sin volcar los números")
  // Cambiar las caras de debajo: aviso claro, y la malla se ve sin ellos
  const cut = k.do({ ops: [{ op: "mesh.delete", target: "b", faces: { near: [0, 1, 0], radius: 0.5 } }] })
  assert.match(JSON.stringify(cut), /detalles esculpidos/)
  // Horneado, es una malla como otra cualquiera
  go(b, { op: "modifier.apply", target: "b" })
  assert.deepEqual(mesh(b, "b").P, shown)
  assert.equal(b.doc.state.objects.get("b").modifiers.length, 0)
})

test("un trazo con taper se pierde en las puntas y en medio es el mismo", () => {
  const flat = plane([1, 1], [200, 200]), path: [number, number, number][] = [[-0.3, 0, 0], [0.3, 0, 0]], stroke = (taper: number) => sculptStroke(flat, { kind: "crease", path, radius: 0.04, strength: 0.01, falloff: "smooth", mirror: null, snap: true, taper }).mesh
  const depth = (m: typeof flat, x: number) => { let low = 0; for (let v = 0; v < m.nv; v++) if (Math.abs(m.P[v * 3] - x) < 0.006 && Math.abs(m.P[v * 3 + 1]) < 0.02) low = Math.min(low, m.P[v * 3 + 2]); return -low }
  const hard = stroke(0), soft = stroke(0.35)
  assert.ok(Math.abs(depth(soft, 0) - depth(hard, 0)) < 1e-4 && depth(hard, 0) > 0.008, `en medio ${depth(soft, 0)} y ${depth(hard, 0)}`)
  const d = [0.28, 0.22, 0.16, 0.08].map((x) => depth(soft, x))
  assert.ok(d[0] < 0.0015 && depth(hard, 0.28) > 0.007 && d[0] < d[1] && d[1] < d[2] && d[2] < d[3], `hacia la punta: ${d}; sin taper, ${depth(hard, 0.28)}`)
})
