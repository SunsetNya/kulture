// mesh.transfer: lo que lleva una malla, en otra con otras caras. Y una retopología, que lo hereda sola.

import { after, test } from "node:test"
import assert from "./asegura.ts"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { evaluatedMesh, markOf, restMesh, uvOf, worldBox } from "../src/core/doc.ts"
import { Kulture } from "../src/engine.ts"

const engines: Kulture[] = []
after(async () => { for (const k of engines) await k.close() })
const run = (k: Kulture, ...ops: object[]): any => { const r = k.do({ ops } as any) as any; assert.ok(r.ok, JSON.stringify(r.error)); return r }
/** Un tubo de pie con todo: desplegado, pintado, marcado, con un gesto y con dos huesos. */
const full = (): Kulture => {
  const k = new Kulture(mkdtempSync(join(tmpdir(), "kulture-pasar-")))
  engines.push(k)
  run(k, { op: "material.create", name: "a", color: "#ff0000" }, { op: "material.create", name: "b", color: "#0000ff" }, { op: "mesh.cylinder", name: "vieja", radius: 0.2, height: 2, segments: 48, at: [0, 0, 1], material: "a" }, { op: "mesh.refine", target: "vieja", size: 0.08 },
    { op: "material.assign", target: "vieja", material: "b", faces: { where: "c.z > 0" } }, { op: "uv.unwrap", target: "vieja" }, { op: "mesh.paint", target: "vieja", color: "#00ff00", mask: { gradient: { from: "60%", to: "62%" } } }, { op: "mesh.mark", target: "vieja", mark: "alto", mask: { gradient: { from: "40%", to: "60%" } } },
    { op: "morph.make", target: "vieja", morph: "gordo", ops: [{ op: "mesh.transform", faces: { where: "abs(c.z) < 0.4" }, scale: [1.5, 1.5, 1] }] },
    { op: "rig.create", name: "ana", bones: [{ name: "abajo", head: [0, 0, 0], tail: [0, 0, 1] }, { name: "arriba", parent: "abajo", head: [0, 0, 1], tail: [0, 0, 2] }] }, { op: "rig.bind", target: "vieja", rig: "ana" })
  return k
}

test("lo que lleva una malla pasa a otra con otras caras: UV, pintura, marcas, gestos, pesos y materiales, cada cosa en su sitio", () => {
  const k = full()
  run(k, { op: "mesh.cylinder", name: "nueva", radius: 0.2, height: 2, segments: 20, at: [0, 0, 1] }, { op: "mesh.refine", target: "nueva", size: 0.13 })
  const r = run(k, { op: "mesh.transfer", target: "nueva", from: "vieja" }).results[0], s = k.doc.state, o = s.objects.get("nueva")!, m = o.mesh!
  for (const what of ["uv", "marca alto", "gesto gordo", "materiales", "pesos"]) assert.ok(r.got.includes(what), JSON.stringify(r.got))
  assert.ok(r.got.some((g: string) => g.startsWith("color ")) && r.farthest < 0.01)
  // Las UV caen dentro del cuadrado, y cada cara mide en él lo que le toca: como en la vieja
  const area = (id: string): number => { const x = s.objects.get(id)!, uv = uvOf(x)!, q = x.mesh!; let a = 0; for (let f = 0; f < q.nf; f++) for (let i = q.FO[f]! + 2; i < q.FO[f + 1]!; i++) { const [p, b, c] = [q.FO[f]!, i - 1, i]; a += Math.abs((uv[b * 2]! - uv[p * 2]!) * (uv[c * 2 + 1]! - uv[p * 2 + 1]!) - (uv[b * 2 + 1]! - uv[p * 2 + 1]!) * (uv[c * 2]! - uv[p * 2]!)) / 2 } return a }
  assert.ok(Math.abs(area("nueva") / area("vieja") - 1) < 0.12, `${area("nueva")} y ${area("vieja")}`)
  const mark = markOf(o, "alto")!, paint = Object.values(o.sheets!.of).find((x) => x.wide === 4)!
  for (let v = 0; v < m.nv; v++) { const z = m.P[v * 3 + 2]!; if (z > 0.35) assert.ok(mark[v]! > 0.9, `${mark[v]} en ${z}`); if (z < -0.35) assert.ok(mark[v]! < 0.1) }
  assert.ok(paint)
  // Media de cada material, cortada por la mitad
  let blue = 0
  for (let f = 0; f < m.nf; f++) { const z = m.P[m.FV[m.FO[f]!]! * 3 + 2]!; if (z > 0.25) assert.equal(o.materials[m.FM[f]!], "b"); if (o.materials[m.FM[f]!] === "b") blue++ }
  assert.ok(blue > 0.3 * m.nf && blue < 0.7 * m.nf)
  // El gesto engorda la cintura, y el hueso de arriba la dobla
  run(k, { op: "morph.set", target: "nueva", weights: { gordo: 1 } })
  const wide = Math.max(...Array.from(restMesh(k.doc.state.objects.get("nueva")!).P).filter((_, i) => i % 3 === 0))
  assert.ok(wide > 0.28 && wide < 0.32, `llega a ${wide}`)
  run(k, { op: "morph.set", target: "nueva", weights: { gordo: 0 } }, { op: "morph.set", target: "vieja", weights: { gordo: 0 } }, { op: "rig.pose", target: "ana", bones: { arriba: { rotate: [80, 0, 0] } } })
  const [a, b] = ["nueva", "vieja"].map((id) => worldBox(k.doc.state, k.doc.state.objects.get(id)!)) as [any, any]
  for (const c of [0, 1, 2]) assert.ok(Math.abs(a.min[c] - b.min[c]) < 0.03 && Math.abs(a.max[c] - b.max[c]) < 0.03, `doblada, de ${a.min} a ${a.max}, y la vieja de ${b.min} a ${b.max}`)
})

test("solo lo que se pida; y si no lo lleva o no están en el mismo sitio, se dice", () => {
  const k = full(), fails = (op: object, path: string): void => { const { error } = k.do({ ops: [{ op: "mesh.transfer", ...op }] } as any) as any; assert.equal(error?.path, path, JSON.stringify(error)) }
  run(k, { op: "mesh.cylinder", name: "nueva", radius: 0.2, height: 2, segments: 12, at: [0, 0, 1] }, { op: "mesh.box", name: "lejos", size: 0.5, at: [9, 0, 0] })
  assert.deepEqual(run(k, { op: "mesh.transfer", target: "nueva", from: "vieja", what: ["uv"] }).results[0].got, ["uv"])
  assert.ok(!k.doc.state.objects.get("nueva")!.skin && !k.doc.state.objects.get("nueva")!.morphs)
  fails({ target: "nueva", from: "vieja", what: ["pelo"] }, "what")
  fails({ target: "nueva", from: "lejos", what: ["morphs"] }, "target")
  fails({ target: "vieja", from: "nueva", what: ["marks"] }, "what")
  fails({ target: "vieja", from: "vieja" }, "from")
})

test("mesh.retopo hereda lo de la malla que rehace: se posa y gesticula como antes sin volver a vincularla", () => {
  const k = full(), r = run(k, { op: "mesh.retopo", target: "vieja", faces: 500 })
  assert.ok(r.results[0].got.includes("pesos") && r.results[0].got.includes("gesto gordo") && !(r.warnings ?? []).some((w: string) => /vincul/.test(w)), JSON.stringify(r.results[0]))
  assert.ok(![...k.doc.state.objects.keys()].some((id) => id.includes("~") || /vieja-vieja/.test(id)), [...k.doc.state.objects.keys()].join())
  run(k, { op: "rig.pose", target: "ana", bones: { arriba: { rotate: [80, 0, 0] } } })
  assert.ok(worldBox(k.doc.state, k.doc.state.objects.get("vieja")!).max[2] < 1.5 && evaluatedMesh(k.doc.state.objects.get("vieja")!).nf < 800)
})
