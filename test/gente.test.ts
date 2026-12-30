// Multitudes (anim.crowd): cada uno a lo suyo, ya andando cuando empieza la escena, sin tocarse ni pisar lo que hay en medio.

import { after, test } from "node:test"
import assert from "./asegura.ts"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { worldMatrix } from "../src/core/doc.ts"
import { stateAtTime } from "../src/core/time.ts"
import { Kulture } from "../src/engine.ts"
import { evalPose } from "../src/rig/rig.ts"
import { crowd, simpler } from "../src/rig/crowd.ts"

const engines: Kulture[] = []
after(async () => { for (const k of engines) await k.close() })
const run = (k: Kulture, ...ops: object[]): any => { const r = k.do({ ops } as any) as any; assert.ok(r.ok, JSON.stringify(r.error)); return r }
const side = (s: number, x: string): object[] => [
  { name: `muslo.${x}`, parent: "cadera", head: [0.1 * s, 0, 0.9], tail: [0.1 * s, -0.01, 0.5] }, { name: `pierna.${x}`, parent: `muslo.${x}`, head: [0.1 * s, -0.01, 0.5], tail: [0.1 * s, 0, 0.1] }, { name: `pie.${x}`, parent: `pierna.${x}`, head: [0.1 * s, 0, 0.1], tail: [0.1 * s, -0.16, 0.03] },
  { name: `brazo.${x}`, parent: "tronco", head: [0.2 * s, 0, 1.45], tail: [0.24 * s, 0.01, 1.17] }, { name: `antebrazo.${x}`, parent: `brazo.${x}`, head: [0.24 * s, 0.01, 1.17], tail: [0.26 * s, -0.02, 0.92] },
]
const plaza = (): Kulture => {
  const k = new Kulture(mkdtempSync(join(tmpdir(), "kulture-gente-")))
  engines.push(k)
  run(k, { op: "mesh.plane", name: "suelo", size: [30, 30] }, { op: "mesh.box", name: "banco", size: [2.4, 0.6, 0.5], at: [0, 0, 0.25] }, { op: "mesh.box", name: "toldo", size: [3, 3, 0.1], at: [2, 2, 3.5] }, { op: "material.create", name: "tela", color: "#808080" },
    { op: "rig.create", name: "ana", bones: [{ name: "cadera", parent: null, head: [0, 0, 0.9], tail: [0, 0, 1.1] }, { name: "tronco", parent: "cadera", head: [0, 0, 1.1], tail: [0, 0, 1.5] }, { name: "cabeza", parent: "tronco", head: [0, 0, 1.52], tail: [0, 0, 1.75] }, ...side(1, "l"), ...side(-1, "r")] },
    { op: "mesh.box", name: "abrigo", size: [0.36, 0.22, 0.6], at: [0, 0, 1.2], material: "tela" }, { op: "rig.bind", target: "abrigo", rig: "ana", mode: "rigid", bone: "tronco" })
  return k
}
const where = (k: Kulture, t: number, ids: string[]): number[][] => { const s = stateAtTime(k.doc.state, t); return ids.map((id) => { const o = s.objects.get(id)!, W = worldMatrix(s, o), p = evalPose(o.rig!.bones, o.rig!.pose), feet = o.rig!.bones.flatMap((b, i) => (b.name.startsWith("pie.") ? [p.tail[i]![2]] : [])); return [W[12]!, W[13]!, Math.min(...feet)] }) }

test("veinte personas van y vienen: ya andando al empezar, cada una a su paso, sin acercarse a menos de medio metro ni pisar el banco", () => {
  const k = plaza(), r = run(k, { op: "anim.crowd", target: "ana", count: 20, area: [[-5, -6], [5, 6]], seconds: 5, dress: { abrigo: ["#b0402c", "#2f5d8a", "#5b6b3a"] } }).results[0], ids = [...k.doc.state.objects.values()].filter((o) => o.rig).map((o) => o.id)
  assert.equal(ids.length, 20)
  assert.ok(r.nearest > 0.45, JSON.stringify(r))
  const at = Array.from({ length: 21 }, (_, i) => where(k, i / 4, ids)), speeds = ids.map((_, i) => Math.hypot(at[4]![i]![0]! - at[0]![i]![0]!, at[4]![i]![1]! - at[0]![i]![1]!))
  assert.ok(speeds.every((v) => v > 0.6 && v < 2.2) && new Set(speeds.map((v) => v.toFixed(2))).size > 10, `el primer segundo andan ${speeds.map((v) => v.toFixed(2))}`)
  for (const [n, now] of at.entries()) for (let i = 0; i < ids.length; i++) {
    const [x, y, foot] = now[i]!
    assert.ok(!(Math.abs(x!) < 1.2 && Math.abs(y!) < 0.3), `${ids[i]} pisa el banco en ${n / 4}`)
    assert.ok(foot! > -0.02, `${ids[i]}, un pie a ${foot}`)
    for (let j = 0; j < i; j++) assert.ok(Math.hypot(x! - now[j]![0]!, y! - now[j]![1]!) > 0.42, `${ids[i]} y ${ids[j]} en ${n / 4}`)
  }
  // Cada abrigo, de uno de los tres colores; la tela de partida, como estaba
  const worn = new Set([...k.doc.state.objects.values()].filter((o) => o.skin).map((o) => k.doc.state.materials.get(o.materials[0]!)!.color))
  assert.deepEqual([[...worn].sort(), k.doc.state.materials.get("tela")!.color], [["#2f5d8a", "#5b6b3a", "#b0402c"], "#808080"])
  // Repetirla la rehace: no se suman
  run(k, { op: "anim.crowd", target: "ana", count: 8, area: [[-5, -6], [5, 6]], seconds: 3, seed: 4 })
  assert.equal([...k.doc.state.objects.values()].filter((o) => o.rig).length, 8)
})

test("de un lado a otro: llegan y se quedan; y lo que no puede ser se dice", () => {
  const k = plaza(), r = run(k, { op: "anim.crowd", target: "ana", count: 6, area: [[-5, -4], [-3, 4]], to: [[3, -4], [5, 4]], seconds: 12 }).results[0], ids = [...k.doc.state.objects.values()].filter((o) => o.rig).map((o) => o.id)
  assert.equal(r.arrived, 6)
  const end = where(k, 12, ids), more = where(k, 13, ids)
  end.forEach(([x], i) => assert.ok(x! > 2.5 && Math.abs(more[i]![0]! - x!) < 0.02, `${ids[i]} acaba en ${x}`))
  const fails = (op: object, path: string): void => { const { error } = k.do({ ops: [{ op: "anim.crowd", target: "ana", area: [[-5, -6], [5, 6]], ...op }] } as any) as any; assert.equal(error?.path, path, JSON.stringify(error)) }
  fails({ area: [1, 2] }, "area")
  fails({ count: 300, area: [[-1, 1], [1, 2]] }, "area")
  fails({ target: "banco" }, "target")
  fails({ dress: { abrigo: "rojo" } }, "dress")
})

test("dos que vienen de frente se apartan a tiempo, y el camino se queda con los puntos justos", () => {
  const w = { speed: 1.3, wide: 0.33 }, [a, b] = crowd({ walkers: [{ ...w, at: [0, -5], goal: [0, 5] }, { ...w, at: [0, 5], goal: [0, -5] }], blocks: [], seconds: 9, next: null })
  let near = Infinity
  for (let i = 0; i < Math.max(a!.points.length, b!.points.length); i++) { const p = a!.points[Math.min(i, a!.points.length - 1)]!, q = b!.points[Math.min(i, b!.points.length - 1)]!; near = Math.min(near, Math.hypot(p[0] - q[0], p[1] - q[1])) }
  assert.ok(near > 0.6 && a!.stops !== null && b!.stops !== null, `pasan a ${near}`)
  assert.ok(Math.max(...a!.points.map((p) => Math.abs(p[0]))) < 1, "sin dar un rodeo")
  assert.deepEqual(simpler([[0, 0], [1, 0.001], [2, 0], [2, 1], [2, 2]], 0.02), [[0, 0], [2, 0], [2, 2]])
})
