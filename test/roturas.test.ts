// Romper: que los trozos casen y no se pierda nada, que cada material se rompa a su manera, y que al caer se rompa cuando toca, donde estaba y
// con la velocidad que llevaba.

import { after, test } from "node:test"
import assert from "./asegura.ts"
import { mkdirSync, mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Kulture } from "../src/engine.ts"
import { type Obj, isShown, worldBox } from "../src/core/doc.ts"
import { stateAtTime, timeLength } from "../src/core/time.ts"
import { type Box, type Vec3, boxCenter, boxUnion, emptyBox, m4, v3 } from "../src/math/vec.ts"
import { mergeMeshes } from "../src/mesh/mesh.ts"
import { box, lathe } from "../src/mesh/primitives.ts"
import { type ShatterOpts, shatter } from "../src/mesh/shatter.ts"

const engines: Kulture[] = [], root = mkdtempSync(join(tmpdir(), "kulture-"))
mkdirSync(join(root, "proyectos"), { recursive: true })
const fresh = (): any => { const k = new Kulture(root); engines.push(k); return k }
after(async () => { for (const k of engines) await k.close() })
const go = (k: any, ...ops: object[]): any => { const r = k.do({ ops }); assert.ok(r.ok, JSON.stringify(r.error)); return r }
const near = (a: number, b: number, tol: number, what = ""): void => assert.ok(Math.abs(a - b) <= tol, `${what} ${a} no es ${b}`)
const JAR: [number, number][] = [[0, 0], [0.1, 0], [0.16, 0.12], [0.12, 0.26], [0.08, 0.3], [0.07, 0.3], [0.11, 0.255], [0.148, 0.12], [0.092, 0.012], [0, 0.012]]
const OPTS: ShatterOpts = { pieces: 16, seed: 1, rough: 0.4, region: "inside", slot: 0, smooth: 30 }
const kids = (k: any, group: string): Obj[] => [...k.doc.state.objects.values()].filter((o: Obj) => o.parent === group)
const boxAt = (k: any, ids: string[], t: number): Box => { const s = stateAtTime(k.doc.state, t); return ids.reduce((b, id) => boxUnion(b, worldBox(s, s.objects.get(id)!)), emptyBox()) }

test("los trozos son sólidos, casan y suman lo que había, con las grietas torcidas o planas y también en algo hueco", () => {
  for (const [m, o] of [[box([1, 1, 1]), {}], [box([1, 1, 1]), { rough: 0 }], [box([1, 1, 1]), { rough: 1, pieces: 30, seed: 4 }], [lathe(JAR, 32), { at: [0.15, 0, 0.1] as Vec3 }]] as const) {
    const r = shatter("x", m, { ...OPTS, ...o }), sum = r.shards.reduce((s, x) => s + x.volume, r.crumbs)
    near(sum / m.volume(), 1, 1e-6, "suma")
    assert.ok(r.shards.length >= 14 && r.shards[0].volume < 0.3 * m.volume(), `${r.shards.length} trozos`)
    for (const { mesh } of r.shards) for (const f of mesh.edges().values()) assert.equal(f.length, 2)
    // Las caras de dentro llevan su región, y las de fuera siguen siendo las de antes
    const outer = r.shards.reduce((s, { mesh }) => { for (let f = 0; f < mesh.nf; f++) if (mesh.regionOf(f) !== "inside") s += mesh.faceArea(f); return s }, 0)
    let was = 0
    for (let f = 0; f < m.nf; f++) was += m.faceArea(f)
    near(outer / was, 1, 1e-3, "por fuera")
  }
  // Lo que queda suelto dentro de una misma celda son dos trozos, no uno
  const two = mergeMeshes([{ mesh: box([0.2, 0.2, 1]) }, { mesh: box([0.2, 0.2, 1]), matrix: m4.translation([0.3, 0, 0]) }]), alone = shatter("x", two, { ...OPTS, pieces: 4 }).shards
  assert.ok(alone.length > 4)
  for (const { mesh } of alone) { const b = mesh.bbox(); assert.ok(b.max[0] < 0.11 || b.min[0] > 0.19, `${b.min[0]} a ${b.max[0]}`) }
  // Torcidas de verdad: una pared de dentro no es plana
  const [flat, rough] = [0, 0.6].map((k) => shatter("x", box([1, 1, 1]), { ...OPTS, rough: k }).shards.reduce((s, { mesh }) => { for (let f = 0; f < mesh.nf; f++) if (mesh.regionOf(f) === "inside") s += mesh.faceArea(f); return s }, 0))
  assert.ok(rough > flat * 1.02, `${rough} contra ${flat}`)
})

test("donde se golpea salen más menudos; la madera, en astillas; un cristal, en rayos", () => {
  const hit: Vec3 = [0.5, 0, 0], { shards } = shatter("x", box([1, 1, 1]), { ...OPTS, pieces: 40, at: hit }), by = [...shards].sort((a, b) => v3.dist(a.center, hit) - v3.dist(b.center, hit)), mean = (l: typeof shards): number => l.reduce((s, x) => s + x.volume, 0) / l.length
  assert.ok(mean(by.slice(0, 10)) < 0.35 * mean(by.slice(-10)), `${mean(by.slice(0, 10))} y ${mean(by.slice(-10))}`)
  const long = (o: Partial<ShatterOpts>): number => { const l = shatter("x", box([1, 1, 1]), { ...OPTS, ...o }).shards.map(({ mesh }) => { const b = mesh.bbox(); return (b.max[0] - b.min[0]) / Math.sqrt((b.max[1] - b.min[1]) * (b.max[2] - b.min[2])) }); return l.reduce((a, b) => a + b, 0) / l.length }
  assert.ok(long({ grain: { axis: [1, 0, 0], by: 5 } }) > 1.8 * long({}), "a lo largo")
  // Alrededor del golpe, los trozos quedan repartidos en ángulo y ninguno lo rodea
  const web = shatter("x", box([1, 0.01, 1]), { ...OPTS, pieces: 40, rough: 0.05, at: [0, 0, 0], rays: [0, 1, 0] }).shards, close = [...web].sort((a, b) => v3.len(a.center) - v3.len(b.center)).slice(0, 8).map((s) => Math.atan2(s.center[2], s.center[0])).sort((a, b) => a - b)
  assert.ok(close.every((a, i) => (i ? a - close[i - 1] : a + 2 * Math.PI - close.at(-1)!) < 1.6), `${close}`)
})

test("mesh.shatter deja un grupo con los trozos en su sitio, con su material por fuera y otro por dentro", () => {
  const k = fresh()
  go(k, { op: "mesh.lathe", name: "jarron", profile: JAR, segments: 24, at: [1, 2, 0.5], rotate: [20, 0, 40] }, { op: "object.transform", target: "jarron", scale: 2 }, { op: "material.create", name: "azul", color: "blue" }, { op: "material.create", name: "barro", color: "tan" }, { op: "material.assign", target: "jarron", material: "azul" })
  const was = worldBox(k.doc.state, k.doc.state.objects.get("jarron")!), volume = k.ask({ what: "health", object: "jarron" }).health.jarron.volume, r = go(k, { op: "mesh.shatter", target: "jarron", at: "left", inside: "barro", pieces: 12 }).results[0], list = kids(k, r.id)
  assert.equal(r.id, "jarron.trozos")
  assert.ok(!k.doc.state.objects.has("jarron") && list.length === r.shards && r.shards >= 10, JSON.stringify(r))
  near(r.volume, volume, 2e-3 * volume + 1e-4, "volumen")
  const now = boxAt(k, list.map((o) => o.id), 0)
  for (const c of [0, 1, 2]) near(now.min[c], was.min[c], 1e-6), near(now.max[c], was.max[c], 1e-6)
  for (const o of list) { assert.deepEqual(o.materials, ["azul", "barro"]); for (let f = 0; f < o.mesh!.nf; f++) assert.equal(o.mesh!.FM[f], o.mesh!.regionOf(f) === "inside" ? 1 : 0) }
  go(k, { op: "mesh.box", name: "caja" }, { op: "mesh.shatter", target: "caja", like: "stone", keep: true })
  assert.ok(k.doc.state.objects.has("caja"))
  go(k, { op: "mesh.plane", name: "hoja" })
  const thin = k.do({ ops: [{ op: "mesh.shatter", target: "hoja" }] }).error
  assert.deepEqual([thin.code, thin.example.op], ["not_solid", "mesh.solidify"])
  assert.match(k.do({ ops: [{ op: "mesh.shatter", target: "caja", at: "izquierda" }] }).error.hint, /left/)
})

test("un jarrón que cae se rompe al dar en el suelo, donde estaba, y acaba en cascos quietos sobre el suelo", () => {
  const k = fresh()
  go(k, { op: "mesh.lathe", name: "jarron", profile: JAR, segments: 24, at: [0, 0, 1] })
  const drop = { op: "object.drop", target: "jarron", shatters: { pieces: 14 }, record: true, start: 1 }, r = go(k, drop).results[0], { broke } = r.pieces[0], ids = kids(k, broke.group).map((o) => o.id)
  near(broke.at, 1 + Math.sqrt(2 / 9.81), 0.02, "cuándo"), near(broke.speed, Math.sqrt(2 * 9.81), 0.15, "a qué velocidad")
  assert.equal(ids.length, broke.shards)
  const seen = (t: number): [boolean, number] => { const s = stateAtTime(k.doc.state, t); return [isShown(s, s.objects.get("jarron")!), ids.filter((id) => isShown(s, s.objects.get(id)!)).length] }
  assert.deepEqual([seen(0), seen(broke.at - 0.01), seen(broke.at + 0.01), seen(9)], [[true, 0], [true, 0], [false, ids.length], [false, ids.length]])
  // Al partirse, los trozos están donde estaba el entero
  const before = boxAt(k, ["jarron"], broke.at - 0.002), now = boxAt(k, ids, broke.at + 0.002)
  for (const c of [0, 1, 2]) near(now.min[c], before.min[c], 0.03), near(now.max[c], before.max[c], 0.03)
  // Siguen cayendo como venían: ninguno sale disparado hacia arriba
  for (let d = 0.02; d < 0.5; d += 0.04) assert.ok(boxAt(k, ids, broke.at + d).max[2] < before.max[2] + 0.05, `a los ${d} s`)
  const end = boxAt(k, ids, 20)
  assert.ok(end.min[2] > -2e-3 && end.max[2] < 0.25 && end.max[0] - end.min[0] > 0.4, JSON.stringify(end))
  // Repetir la orden cambia los trozos por otros, no los junta
  go(k, { ...drop, shatters: { pieces: 8 } })
  assert.equal([...k.doc.state.objects.values()].filter((o: any) => o.tags.includes("trozos de jarron")).length, 1)
  // Sin película, solo quedan los cascos, ya en el suelo
  go(k, { op: "mesh.box", name: "taza", size: 0.1, at: [3, 0, 1] })
  const still = go(k, { op: "object.drop", target: "taza", shatters: { like: "glass", pieces: 10 } }).results[0].pieces[0]
  assert.ok(!k.doc.state.objects.has("taza"))
  assert.ok(boxAt(k, kids(k, still.broke.group).map((o) => o.id), 0).max[2] < 0.2)
})

test("una piedra atraviesa el cristal que rompe; si aguanta, rebota; y si nada se rompe, se dice", () => {
  const k = fresh()
  go(k, { op: "mesh.box", name: "vidrio", size: [0.8, 0.01, 0.8], at: [0, 0, 0.41] }, { op: "mesh.sphere", name: "piedra", radius: 0.05, at: [0, -1, 0.5] })
  const shoot = (speed: number): any => go(k, { op: "object.drop", target: ["vidrio", "piedra"], joints: [{ between: ["vidrio", null], type: "weld" }], shatters: { like: "glass", only: ["vidrio"], pieces: 20, speed }, push: { piedra: [0, 8, 0.8] }, record: true, seconds: 3 }), y = (t: number): number => boxCenter(boxAt(k, ["piedra"], t))[1]
  assert.ok(!/No se ha roto/.test(`${shoot(2).warnings}`) && y(0.6) > 1.5, `la atraviesa: ${y(0.6)}`)
  assert.match(`${shoot(50).warnings}`, /No se ha roto nada.*50 m\/s/)
  assert.ok(y(0.6) < 0, `rebota: ${y(0.6)}`)
  assert.ok(timeLength(k.doc.state) > 0.5)
  assert.match(k.do({ ops: [{ op: "object.drop", target: "piedra", shatters: { only: ["vidrio"] } }] }).error.message, /"vidrio" no es de lo que cae/)
  assert.match(k.do({ ops: [{ op: "object.drop", target: "piedra", shatters: { like: "queso" } }] }).error.hint, /glass/)
})
