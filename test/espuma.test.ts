// La espuma de los líquidos (src/fluid/froth.ts): sale donde se coge aire, sube, flota, se deshace; la cerveza hace corona dentro del vaso y a su nivel.

import { test } from "node:test"
import assert from "./asegura.ts"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { evaluatedMesh, worldBox } from "../src/core/doc.ts"
import { stateAtTime } from "../src/core/time.ts"
import { Kulture } from "../src/engine.ts"
import { FROTHS, froth } from "../src/fluid/froth.ts"
import { LEG } from "../src/motes/motes.ts"

const fresh = (): Kulture => new Kulture(mkdtempSync(join(tmpdir(), "kulture-espuma-")))
const go = (k: Kulture, ...ops: object[]): any => { const r = k.do({ ops } as any) as any; assert.ok(r.ok, JSON.stringify(r.error)); return { ...r.results.at(-1), warnings: r.warnings ?? [] } }
/** Un depósito de agua quieta de 8 celdas de hondo, y un golpe que cae en medio a los 0,2 s: partículas y velocidades. */
function pool(hit: number, frames = 60): { P: Float32Array[]; V: Float32Array[]; h: number } {
  const h = 0.02, s = h / 2, base: number[] = []
  for (let i = 0; i < 24; i++) for (let j = 0; j < 24; j++) for (let k = 0; k < 16; k++) base.push((i + 0.5) * s, (j + 0.5) * s, (k + 0.5) * s)
  const P = Float32Array.from(base), still = new Float32Array(P.length)
  return { h, P: Array.from({ length: frames }, () => P), V: Array.from({ length: frames }, (_, f) => (f < 6 || f > 14 ? still : Float32Array.from(P, (_v, i) => { const q = i - (i % 3), d = Math.hypot(P[q]! - 0.12, P[q + 1]! - 0.12, P[q + 2]! - 0.12); return d < 0.03 ? (i % 3 === 2 ? -hit : (i % 6 < 3 ? 1 : -1) * 0.5 * hit) : 0 }))) }
}
const job = (hit: number, more: object = {}) => { const { P, V, h } = pool(hit); return { frames: P, speeds: V, fps: 24, h, walls: null, down: () => [0, 0, -9.81] as const, amount: 1, like: FROTHS.water!, size: 0.004, most: 3000, seed: 1, ...more } }

test("quieta no hace espuma; con un golpe sí, y más cuanto más fuerte; sube, flota arriba y se va", () => {
  assert.equal(froth(job(0)), null)
  const soft = froth(job(0.9)), hard = froth(job(2.5))!
  assert.ok(hard && hard.count > 1.5 * (soft?.count ?? 0), `${soft?.count} y ${hard.count}`)
  // Las que nacen dentro acaban arriba, y ninguna se queda volando
  let low = 0, up = 0, high = -Infinity
  for (let i = 0; i < hard.count; i++) {
    const a = hard.born[i * 4 + 3]!, b = hard.born[i * 4 + 7]! - 1, z0 = hard.legs[a * LEG + 3]!, z1 = hard.legs[b * LEG + 3]!
    if (z0 < 0.12) { low++; if (z1 > 0.15) up++ }
    high = Math.max(high, z1)
    assert.ok(hard.born[i * 4 + 1]! < 4 && hard.born[i * 4]! >= 6 / 24 - 0.05, "nacen con el golpe, y no duran")
  }
  assert.ok(low > 10 && up > 0.7 * low, `de ${low} de dentro, ${up} llegan arriba`)
  assert.ok(high < 0.2, `la más alta, a ${high}`)
  assert.equal(froth(job(2.5))!.count, hard.count, "la misma siempre")
  assert.ok(froth(job(2.5, { most: 50 }))!.count <= 50)
})

test("una cerveza hace corona: dentro del vaso, encima del líquido y a ras de él; el agua, unas burbujas que se van", () => {
  const glass = { op: "mesh.lathe", name: "vaso", profile: [[0, 0], [0.034, 0], [0.036, 0.004], [0.041, 0.15], [0.0395, 0.151], [0.0385, 0.15], [0.0335, 0.014], [0.03, 0.011], [0, 0.011]], segments: 48 }
  const k = fresh()
  go(k, glass)
  const r = go(k, { op: "fluid.pour", into: "vaso", like: "beer", level: 0.6, seconds: 1, settle: 1, detail: 6, foam: 1 })
  assert.ok(r.head && r.head.thick > 0.008 && r.head.thick < 0.04, JSON.stringify(r))
  const s = stateAtTime(k.doc.state, r.end), head = s.objects.get(r.head.id)!, b = worldBox(s, head), P = evaluatedMesh(head).P
  assert.ok(Math.abs(b.min[2] - r.surface) < 0.006, `empieza en ${b.min[2]}, y el líquido acaba en ${r.surface}`)
  assert.ok(b.max[2] > r.surface + 0.008 && b.max[2] < 0.155, `acaba en ${b.max[2]}`)
  let out = 0
  for (let i = 0; i < P.length; i += 3) out = Math.max(out, Math.hypot(P[i]!, P[i + 1]!))
  assert.ok(out < 0.0405 && out > 0.03, `llega a ${out} del centro, y el vaso acaba en 0.041`)
  assert.equal(head.parent, "vaso")
  // Al principio no hay, y crece
  const early = stateAtTime(k.doc.state, 0.1).objects.get(r.head.id)!, mid = stateAtTime(k.doc.state, 0.8), grown = worldBox(mid, mid.objects.get(r.head.id)!)
  assert.ok(evaluatedMesh(early).nf < 300 && grown.max[2] < b.max[2] + 0.01, `al empezar, ${evaluatedMesh(early).nf} caras; luego hasta ${grown.max[2]}, y al final ${b.max[2]}`)
  const again = go(k, { op: "fluid.pour", into: "vaso", like: "beer", level: 0.6, seconds: 1, settle: 1, detail: 6 })
  assert.ok(!again.head && ![...k.doc.state.objects.keys()].some((id) => /corona|espuma/.test(id)), "sin pedirla, no hay")
  const honey = go(k, { op: "fluid.pour", into: "vaso", like: "honey", level: 0.3, seconds: 1, settle: 0.5, detail: 6, foam: 1 })
  assert.ok(honey.warnings.some((w: string) => /no hace espuma/.test(w)), JSON.stringify(honey.warnings))
})
