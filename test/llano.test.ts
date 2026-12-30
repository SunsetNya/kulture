// La luz de una cara plana con el canto matado: no la tuerce la tira del canto (flatPull, en src/mesh/mesh.ts).

import { test } from "node:test"
import assert from "./asegura.ts"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Kulture } from "../src/engine.ts"
import { cornerNormals, flatPull, trianglesOf } from "../src/mesh/mesh.ts"

const go = (k: Kulture, ...ops: object[]): any => { const r = k.do({ ops } as any) as any; assert.ok(r.ok, JSON.stringify(r.error)); return r.results.at(-1) }

test("una tapa plana con el canto biselado se ve plana hasta el borde, y el canto sigue redondo", () => {
  const k = new Kulture(mkdtempSync(join(tmpdir(), "kulture-llano-")))
  go(k, { op: "mesh.box", name: "p", size: [1, 0.6, 0.1] }, { op: "mesh.bevel", target: "p", width: 0.01, segments: 3 }, { op: "object.set", target: "p", smooth: 40 })
  const m = k.doc.state.objects.get("p")!.mesh!, N = cornerNormals(m, 40), FN = m.faceNormals(), W = m.faceAreas()
  let top = 0, worst = 0, soft = 0
  for (let f = 0; f < m.nf; f++) for (let i = m.FO[f]!; i < m.FO[f + 1]!; i++) {
    const c = N[i * 3]! * FN[f * 3]! + N[i * 3 + 1]! * FN[f * 3 + 1]! + N[i * 3 + 2]! * FN[f * 3 + 2]!, off = (Math.acos(Math.min(1, c)) * 180) / Math.PI
    if (W[f]! > 0.05) (top++, (worst = Math.max(worst, off)))
    else soft = Math.max(soft, off)
  }
  assert.ok(top >= 8 && worst < 0.05, `lo plano se tuerce ${worst}°`)
  assert.ok(soft > 10, `el canto sigue suave: ${soft}°`)
  // Los triángulos con los que se dibuja, lo mismo
  const t = trianglesOf(m, 40)
  for (let i = 0; i < t.corner.length; i++) if (W[t.triFace[Math.floor(i / 3)]!]! > 0.05) { const f = t.triFace[Math.floor(i / 3)]! * 3, c = t.corner[i]! * 3; assert.ok(t.N[c]! * FN[f]! + t.N[c + 1]! * FN[f + 1]! + t.N[c + 2]! * FN[f + 2]! > 1 - 1e-6, "en el dibujo también") }
})

test("en lo curvo no cambia nada, y al crecer lo plano se pasa poco a poco", () => {
  const k = new Kulture(mkdtempSync(join(tmpdir(), "kulture-llano-")))
  go(k, { op: "mesh.sphere", name: "b", radius: 1, segments: 24, rings: 16 })
  const m = k.doc.state.objects.get("b")!.mesh!, N = cornerNormals(m, 180)
  // En una bola, cada normal mira hacia fuera
  for (let i = 0; i < m.FV.length; i++) { const v = m.FV[i]! * 3; assert.ok(N[i * 3]! * m.P[v]! + N[i * 3 + 1]! * m.P[v + 1]! + N[i * 3 + 2]! * m.P[v + 2]! > 0.995) }
  assert.equal(flatPull(2, 1), 0)
  assert.ok(flatPull(2.1, 1) < 0.03 && flatPull(50, 1) > 1e5)
})
