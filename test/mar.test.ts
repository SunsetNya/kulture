// El mar (fluid.sea, src/mesh/sea.ts) y lo que flota en él (fluid.float).

import { test } from "node:test"
import assert from "./asegura.ts"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { evaluatedMesh, markOf } from "../src/core/doc.ts"
import { stateAtTime } from "../src/core/time.ts"
import { Kulture } from "../src/engine.ts"
import { type Sea, seaAt, spectrumOf } from "../src/mesh/sea.ts"

const fresh = (): Kulture => new Kulture(mkdtempSync(join(tmpdir(), "kulture-mar-")))
const go = (k: Kulture, ...ops: object[]): any => { const r = k.do({ ops } as any) as any; assert.ok(r.ok, JSON.stringify(r.error)); return r.results.at(-1) }
const base: Sea = { wind: 12, toward: 30, depth: 200, chop: 1, foam: 1, loop: 20, time: 0, seed: 1 }
/** Alturas y apreturas de un mar en muchos sitios. */
function survey(s: Sea): { tall: number; tight: number[] } {
  let v = 0
  const n = 1500, e = 0.02, tight: number[] = []
  for (let i = 0; i < n; i++) {
    const x = (i * 37.77) % 4000, y = (i * 91.13) % 4000
    v += seaAt(s, x, y)[2] ** 2
    const a = seaAt(s, x + e, y), b = seaAt(s, x - e, y), c = seaAt(s, x, y + e), d = seaAt(s, x, y - e)
    tight.push((1 + (a[0] - b[0]) / (2 * e)) * (1 + (c[1] - d[1]) / (2 * e)) - ((a[1] - b[1]) * (c[0] - d[0])) / (4 * e * e))
  }
  return { tall: 4 * Math.sqrt(v / n), tight }
}

test("las olas miden lo que levanta ese viento, crecen con él, y con poco fondo son más cortas", () => {
  for (const [wind, tall] of [[5, 0.56], [12, 3.2], [20, 9]] as const) {
    const s = { ...base, wind }, seen = survey(s).tall
    assert.ok(Math.abs(seen / tall - 1) < 0.25, `con ${wind} m/s, ${seen} m`)
    assert.ok(Math.abs(spectrumOf(s).tall / seen - 1) < 0.12)
  }
  assert.ok(Math.abs(survey({ ...base, height: 1 }).tall - 1) < 0.2, "o lo que se pida")
  assert.ok(spectrumOf({ ...base, depth: 4 }).long < 0.6 * spectrumOf(base).long, "en poco fondo se acortan")
})

test("cierra el bucle justo, y la cresta se aprieta y el valle se ensancha", () => {
  for (const [x, y] of [[3, 4], [100, -50]] as const) {
    const a = seaAt(base, x, y, 0, 0), b = seaAt(base, x, y, 0, 20), c = seaAt(base, x, y, 0, 0.2)
    a.forEach((v, i) => assert.ok(Math.abs(v - b[i]!) < 1e-9))
    assert.ok(Math.hypot(...a.map((v, i) => v - c[i]!)) > 0.02, "y mientras tanto se mueve")
  }
  let up = 0, down = 0
  for (let i = 0; i < 1200; i++) {
    const x = (i * 37.77) % 4000, y = (i * 91.13) % 4000, e = 0.05, h = seaAt(base, x, y)[2], wide = (seaAt(base, x + e, y)[0] - seaAt(base, x - e, y)[0]) / (2 * e) + (seaAt(base, x, y + e)[1] - seaAt(base, x, y - e)[1]) / (2 * e)
    if (h > 1.2) up += wide
    if (h < -1.2) down += wide
  }
  assert.ok(up < -1 && down > 1, `en lo alto ${up}, en lo hondo ${down}`)
  assert.ok(survey({ ...base, chop: 0 }).tight.every((j) => Math.abs(j - 1) < 1e-9), "sin `chop` nadie se corre")
})

test("fluid.sea se mueve solo, lleva espuma y crestas que cambian con el tiempo, y lo que flota va con él", () => {
  const k = fresh()
  go(k, { op: "mesh.box", name: "barca", size: [2, 4, 1], at: [5, 5, 3] }, { op: "mesh.box", name: "corcho", size: 0.1, at: [-6, 2, 1] })
  const r = go(k, { op: "fluid.sea", wind: 14, size: 300, detail: 10000, loop: 12 }), f = go(k, { op: "fluid.float", target: "barca", on: "mar" }), c = go(k, { op: "fluid.float", target: "corcho", on: "mar", calm: 0 })
  assert.ok(r.waves.height > 3 && Number.parseFloat(r.white) > 0.3, JSON.stringify(r))
  const at = (t: number) => stateAtTime(k.doc.state, t), sea = (t: number) => at(t).objects.get("mar")!, a = evaluatedMesh(sea(1)).P, b = evaluatedMesh(sea(3)).P, d = evaluatedMesh(sea(13)).P
  let moved = 0, back = 0
  for (let i = 0; i < a.length; i++) (moved = Math.max(moved, Math.abs(a[i]! - b[i]!)), (back = Math.max(back, Math.abs(a[i]! - d[i]!))))
  assert.ok(moved > 1, `en dos segundos, ${moved}`)
  assert.ok(back < 1e-6, `y a la vuelta entera, ${back}`)
  const foam = markOf(sea(1), "espuma")!, later = markOf(sea(3), "espuma")!
  assert.ok(foam.some((x) => x > 0.5) && foam.some((x) => x === 0) && foam.every((x) => x >= 0 && x <= 1))
  assert.ok(foam.some((x, i) => Math.abs(x - later[i]!) > 0.3), "la espuma no se queda pintada")
  assert.equal(markOf(sea(1), "otra"), null)
  // La barca, a flote: su altura va cerca de la del agua que tiene debajo, y menos movida que un corcho
  let off = 0
  const mod = sea(0).modifiers[0] as unknown as Sea
  for (let t = 0; t < 12; t += 0.7) { const z = at(t).objects.get("corcho")!.t[2], h = seaAt(mod, -6, 2, 0.05, t)[2]; off = Math.max(off, Math.abs(z - (h - 0.1 / 3 + 0.05))) }
  assert.ok(off < 0.12, `el corcho se separa del agua ${off}`)
  assert.ok(f.rises > 0.5 && f.rises <= c.rises * 1.2, `la barca sube ${f.rises}; el corcho, ${c.rises}`)
  const bad = k.do({ ops: [{ op: "fluid.float", target: "corcho", on: "barca" }] } as any) as any
  assert.equal(bad.error.path, "on")
})
