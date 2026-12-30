// mesh.hull: cáscaras convexas para choques (src/mesh/hull.ts).

import { test } from "node:test"
import assert from "./asegura.ts"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Kulture } from "../src/engine.ts"
import { hullOf } from "../src/mesh/hull.ts"

const fresh = (): Kulture => new Kulture(mkdtempSync(join(tmpdir(), "kulture-cascara-")))
const go = (k: Kulture, ...ops: object[]): any => { const r = k.do({ ops } as any) as any; assert.ok(r.ok, JSON.stringify(r.error)); return r.results.at(-1) }
/** ¿Es convexa y cerrada, y qué es lo más lejos que se sale de ella algún punto? */
function check(P: ArrayLike<number>, T: ArrayLike<number>, points: ArrayLike<number>): { out: number; hollow: number; loose: number } {
  let out = -Infinity, hollow = -Infinity
  const dir = new Set<string>()
  for (let t = 0; t < T.length; t += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => [0, 1, 2].map((q) => P[T[t + k]! * 3 + q]!)) as number[][], u = b!.map((x, i) => x - a![i]!), v = c!.map((x, i) => x - a![i]!), n = [u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!], l = Math.hypot(...n)
    for (const [Q, set] of [[points, (d: number) => (out = Math.max(out, d))], [P, (d: number) => (hollow = Math.max(hollow, d))]] as const) for (let i = 0; i < Q.length; i += 3) set(((Q[i]! - a![0]!) * n[0]! + (Q[i + 1]! - a![1]!) * n[1]! + (Q[i + 2]! - a![2]!) * n[2]!) / l)
    for (let k = 0; k < 3; k++) dir.add(`${T[t + k]},${T[t + ((k + 1) % 3)]}`)
  }
  return { out, hollow, loose: [...dir].filter((e) => !dir.has(e.split(",").reverse().join())).length }
}

test("la envoltura tiene dentro todos los puntos, es convexa y cerrada, también con tope de vértices y con puntos repetidos o en fila", () => {
  let s = 5
  const rnd = (): number => (s = (s * 16807) % 2147483647) / 2147483647
  for (const make of [() => rnd() * 2 - 1, () => Math.round(rnd() * 4) / 4, () => (rnd() - 0.5) ** 3 * 8]) {
    const Q = Array.from({ length: 1500 }, make), h = hullOf(Q)!, c = check(h.P, h.T, Q)
    assert.ok(c.out < 1e-6, `se sale ${c.out}`)
    assert.ok(c.hollow < 1e-6, `se hunde ${c.hollow}`)
    assert.equal(c.loose, 0)
    const small = hullOf(Q, 16)!, d = check(small.P, small.T, Q)
    assert.ok(small.P.length / 3 <= 16)
    assert.ok(d.out < 1e-6, `con tope se sale ${d.out}`)
    assert.ok(small.volume < h.volume * 2.6, `con tope, ${small.volume} de ${h.volume}`)
  }
  assert.equal(hullOf([0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0]), null, "en un plano no hay nada que envolver")
  assert.ok(Math.abs(hullOf([0, 1].flatMap((x) => [0, 1].flatMap((y) => [0, 1].flatMap((z) => [x, y, z]))))!.volume - 1) < 1e-12)
})

test("una taza de una sola cáscara pierde el hueco; en varias, lo recupera; y no se hacen más de las que compensan", () => {
  const k = fresh()
  go(k, { op: "mesh.lathe", name: "taza", profile: [[0, 0], [0.04, 0], [0.045, 0.1], [0.04, 0.1], [0.036, 0.006], [0, 0.006]], segments: 32, at: [1, 2, 3], rotate: [0, 0, 30] }, { op: "object.transform", target: "taza", scale: 2 }, { op: "mesh.box", name: "caja", size: 1 })
  const one = go(k, { op: "mesh.hull", from: ["taza"], name: "una" }), many = go(k, { op: "mesh.hull", from: ["taza"], name: "varias", parts: 16 })
  assert.ok(one.volume.hull > 3 * one.volume.pieces, "una sola tapa el hueco")
  assert.ok(many.volume.hull < 1.6 * many.volume.pieces, `en trozos, ${many.volume.hull} para ${many.volume.pieces}`)
  const pieces = [...k.doc.state.objects.values()].filter((o) => o.parent === "varias").length
  assert.ok(pieces > 4 && pieces <= 16, `${pieces} trozos`)
  assert.ok(many.volume.hull >= many.volume.pieces * 0.999, "y ninguna deja fuera parte de la pieza")
  // En su sitio: la taza está en [1, 2, 3], y al doble
  const b = k.doc.state.objects.get("una")!.mesh!.bbox()
  assert.ok(Math.abs(b.min[2] - 3) < 1e-6 && Math.abs(b.max[2] - 3.2) < 1e-6 && Math.abs((b.min[0] + b.max[0]) / 2 - 1) < 1e-3, JSON.stringify(b))
  const box = go(k, { op: "mesh.hull", from: ["caja"], name: "de-caja", parts: 20 })
  assert.equal(box.parts, undefined, "una caja ya es convexa: una basta")
  assert.equal(box.triangles, 12)
  assert.equal(box.extra, "0 %")
  const flat = k.do({ ops: [{ op: "mesh.plane", name: "p" }, { op: "mesh.hull", from: ["p"], name: "x" }] } as any) as any
  assert.equal(flat.error.code, "empty_result")
})
