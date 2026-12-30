// Huellas (mesh.tread): lo que apoya hunde el suelo a la vez que apoya, lo que pasa por el aire no, y el suelo solo se parte donde hace falta.

import { test } from "node:test"
import assert from "./asegura.ts"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { evaluatedMesh, markOf, worldMatrix } from "../src/core/doc.ts"
import { stateAtTime } from "../src/core/time.ts"
import { Kulture } from "../src/engine.ts"

const fresh = (...ops: object[]): Kulture => { const k = new Kulture(mkdtempSync(join(tmpdir(), "kulture-huellas-"))); run(k, { op: "mesh.plane", name: "suelo", size: [6, 6] }, ...ops); return k }
const run = (k: Kulture, ...ops: object[]): any => { const r = k.do({ ops } as any) as any; assert.ok(r.ok, JSON.stringify(r.error)); return r.results.at(-1) }
/** A qué altura está el suelo en un punto y en un segundo, y cuánto se da por pisado. */
const at = (k: Kulture, t: number, x: number, y: number): { z: number; mark: number } => {
  const s = stateAtTime(k.doc.state, t), o = s.objects.get("suelo")!, { P } = evaluatedMesh(o), W = worldMatrix(s, o), m = markOf(o, "huellas")
  let best = Infinity, out = { z: 0, mark: 0 }
  for (let v = 0; v < P.length / 3; v++) { const d = Math.hypot(P[v * 3]! + W[12]! - x, P[v * 3 + 1]! + W[13]! - y); if (d < best) (best = d), (out = { z: P[v * 3 + 2]! + W[14]!, mark: m?.[v] ?? 0 }) }
  return out
}
/** Un taco que baja en el segundo 1, sube en el 2 y pasa rozando hasta otro sitio, donde baja en el 4. */
const FOOT = [{ op: "mesh.box", name: "taco", size: [0.12, 0.28, 0.05], at: [-1, 0, 0.225] }, { op: "anim.keys", target: "taco", clip: "pisa", keys: ([[0.5, -1, 0.225], [1, -1, 0.025], [2, -1, 0.025], [2.2, -1, 0.045], [2.6, 1, 0.045], [4, 1, 0.025], [5, 1, 0.025]] as const).map(([time, x, z]) => ({ time, position: [x, 0, z], ease: "linear" })) }]

test("donde se apoya algo el suelo baja, cuando se apoya y no antes; alrededor sube un poco y lejos no se entera nadie", () => {
  const k = fresh(...FOOT), r = run(k, { op: "mesh.tread", target: "suelo", by: ["taco"], like: "mud", depth: 0.03 })
  assert.ok(Math.abs(r.raised - 0.03) < 1e-6 && r.mark === "huellas", JSON.stringify(r))
  // El suelo sube lo hondo que se quiere: el taco sigue donde estaba y ahora se mete en él
  assert.ok(Math.abs(at(k, 0.4, -1, 0).z - 0.03) < 1e-6 && at(k, 0.4, -1, 0).mark === 0)
  for (const t of [1.2, 3, 4.9]) { const { z, mark } = at(k, t, -1, 0); assert.ok(Math.abs(z) < 3e-3 && mark > 0.85, `en ${t}, a ${z}, y pisado ${mark}`) }
  // El segundo sitio, cuando llega. En el camino, a dos centímetros del suelo y deprisa, nada
  assert.ok(Math.abs(at(k, 2.7, 1, 0.1).z - 0.03) < 0.012 && Math.abs(at(k, 4.9, 1, 0).z) < 3e-3)
  assert.ok(Math.abs(at(k, 4.9, 0, 0).z - 0.03) < 1e-3, `a medio camino, ${at(k, 4.9, 0, 0).z}`)
  // El reborde, pegado a la huella, y a un palmo nada
  const rims = Array.from({ length: 60 }, (_, i) => at(k, 1.5, -1 + 0.066 + 0.006 * (i % 4), -0.12 + (i >> 2) * 0.016).z)
  assert.ok(Math.max(...rims) > 0.033 && Math.max(...rims) < 0.055, `el borde llega a ${Math.max(...rims)}`)
  assert.ok(Math.abs(at(k, 1.5, -1, 0.5).z - 0.03) < 1e-6)
})

test("lo que va pegado al suelo deja su surco entero, y solo se parte la malla por donde pasa", () => {
  const k = fresh({ op: "mesh.box", name: "trineo", size: [0.06, 0.6, 0.05], at: [0, -1.5, 0.024] }, { op: "anim.tween", target: "trineo", move: [0, 2.5, 0], start: 0, end: 2, ease: "linear" }), r = run(k, { op: "mesh.tread", target: "suelo", by: ["trineo"], like: "snow" })
  for (const y of [-1.4, -0.6, 0.2, 1]) assert.ok(at(k, 2, 0, y).z < 0.004, `en ${y}, ${at(k, 2, 0, y).z}`)
  assert.ok(at(k, 1, 0, 1).z > 0.03 && at(k, 1, 0, -0.6).z < 0.004, "a mitad de camino, medio surco")
  // Con el suelo entero así de fino serían más de un millón
  assert.ok(r.faces < 90_000, `${r.faces} caras`)
  const { P, nv } = k.doc.state.objects.get("suelo")!.mesh!, far = Array.from({ length: nv }, (_, v) => v).filter((v) => Math.abs(P[v * 3]!) > 1.2).length
  assert.ok(far < 0.02 * nv, `${far} de ${nv} vértices, lejos del surco`)
})

test("repetir la orden con el mismo nombre las rehace sin subir más el suelo; quien no pisa, no deja nada, y lo dice", () => {
  const k = fresh(...FOOT), a = run(k, { op: "mesh.tread", target: "suelo", by: ["taco"], depth: 0.03 }), b = run(k, { op: "mesh.tread", target: "suelo", by: ["taco"], depth: 0.03 }), o = k.doc.state.objects.get("suelo")!
  assert.ok(Math.abs(o.t[2] - 0.03) < 1e-6 && !b.raised, JSON.stringify([a, b]))
  assert.equal(Object.keys(o.motion!.clips!).join(), "huellas")
  assert.ok(Math.abs(at(k, 1.5, -1, 0).z) < 3e-3)
  const fails = (op: object, code: string, path: string): void => { const { error } = k.do({ ops: [{ op: "mesh.tread", target: "suelo", ...op }] } as any) as any; assert.deepEqual([error?.code, error?.path], [code, path], error?.message) }
  run(k, { op: "mesh.sphere", name: "globo", radius: 0.2, at: [0, 0, 2] }, { op: "object.empty", name: "nada" })
  fails({ by: ["globo"] }, "bad_params", "by")
  fails({ by: ["nada"] }, "bad_params", "by")
  fails({ by: ["taco"], like: "nive" }, "bad_params", "like")
  // Quieto y sin nada animado, la huella está desde el principio
  const q = fresh({ op: "mesh.box", name: "piedra", size: 0.3, at: [0, 0, 0.15] })
  run(q, { op: "mesh.tread", target: "suelo", by: ["piedra"], like: "sand" })
  assert.ok(Math.abs(at(q, 0, 0, 0).z) < 3e-3 && !q.doc.state.objects.get("suelo")!.motion)
})
