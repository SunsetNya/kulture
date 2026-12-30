// Una cabellera que se mueve (hair.rig, src/rig/tresses.ts, con anim.swing): en reposo no cambia, va detrás de la cabeza, no se mete en ella, no se estira y nota el viento.

import { test } from "node:test"
import assert from "./asegura.ts"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { evaluatedMesh, neutralMesh } from "../src/core/doc.ts"
import { stateAtTime } from "../src/core/time.ts"
import { Kulture } from "../src/engine.ts"

const go = (k: Kulture, ...ops: object[]): any => { const r = k.do({ ops } as any) as any; assert.ok(r.ok, JSON.stringify(r.error)); return { ...r.results.at(-1), all: r.results, warnings: r.warnings ?? [] } }
const R = 0.1, C = [0, 0, 1.6] as const
/** Una bola con pelo largo por los lados y por detrás, y un esqueleto de tres huesos. */
function person(): Kulture {
  const k = new Kulture(mkdtempSync(join(tmpdir(), "kulture-melena-"))), guides: number[][][] = []
  for (let i = 0; i < 40; i++) {
    const a = (i / 40) * Math.PI + 0.02, el = 0.45 + 0.5 * ((i * 0.618) % 1), d = [Math.cos(a), Math.sin(a)], g: number[][] = [[C[0] + R * Math.sin(el) * d[0]!, C[1] + R * Math.sin(el) * d[1]!, C[2] + R * Math.cos(el)]]
    for (let q = 1; q <= 7; q++) { const u = q / 7, th = Math.min(1.65, el + 2 * u), out = R * 1.12; g.push([C[0] + out * Math.sin(th) * d[0]!, C[1] + out * Math.sin(th) * d[1]!, C[2] + out * Math.cos(th) - Math.max(0, u - 0.4) * 0.4]) }
    guides.push(g)
  }
  go(k, { op: "mesh.sphere", name: "cabeza", radius: R, segments: 32, rings: 20, at: [...C] }, { op: "hair.groom", name: "melena", on: "cabeza", guides, count: 1500, reach: 0.02, segments: 12, radius: 0.0002, stray: 0 },
    { op: "rig.create", name: "ana", bones: [{ name: "pecho", parent: null, head: [0, 0, 1.1], tail: [0, 0, 1.38] }, { name: "cuello", parent: "pecho", head: [0, 0, 1.38], tail: [0, 0, 1.52] }, { name: "cabeza", parent: "cuello", head: [0, 0, 1.52], tail: [0, 0, 1.7] }] }, { op: "rig.bind", target: "cabeza", rig: "ana", bone: "cabeza" })
  return k
}
const at = (k: Kulture, t: number): ArrayLike<number> => evaluatedMesh(stateAtTime(k.doc.state, t).objects.get("melena")!).P
const turned = (k: Kulture): void => void go(k, { op: "anim.create", target: "ana", name: "giro", duration: 3 }, ...([[0, 0], [0.5, 0], [0.8, 60], [3, 60]] as const).flatMap(([time, a]) => [{ op: "rig.pose", target: "ana", reset: true, bones: { cabeza: { rotate: [0, 0, a] } } }, { op: "anim.key", target: "ana", clip: "giro", time }]), { op: "rig.pose", target: "ana", reset: true }, { op: "anim.play", target: "ana", clip: "giro", start: 0, end: 5 })
/** Las puntas: el punto más bajo de cada pelo, aquí los de la última fila. */
const apart = (A: ArrayLike<number>, B: ArrayLike<number>, only = (_i: number): boolean => true): number => { let s = 0, n = 0; for (let i = 0; i < A.length; i += 3) if (only(i)) { s += Math.hypot(A[i]! - B[i]!, A[i + 1]! - B[i + 1]!, A[i + 2]! - B[i + 2]!); n++ } return s / n }

test("hair.rig reparte la melena en cadenas que cuelgan de la cabeza, y en reposo no la mueve ni un pelo", () => {
  const k = person(), before = [...neutralMesh(k.doc.state.objects.get("melena")!).P], r = go(k, { op: "hair.rig", target: "melena", rig: "ana", count: 12, joints: 4 })
  assert.ok(r.tresses === 12 && r.bones.length === 12 && r.from === "cabeza" && r.hairs > 1000, JSON.stringify(r).slice(0, 300))
  const rig = k.doc.state.objects.get("ana")!.rig!, own = rig.bones.filter((b) => b.name.startsWith("pelo.")), sk = k.doc.state.objects.get("melena")!.skin!
  assert.equal(own.length, 48)
  for (const b of own) { assert.ok(b.apart && b.parent !== null); if (!b.name.endsWith(".1")) assert.deepEqual([...b.head], [...rig.bones.find((x) => x.name === b.parent)!.tail]) }
  for (let v = 0; v < sk.n; v++) assert.ok(Math.abs([0, 1, 2, 3].reduce((s, j) => s + sk.w[v * 4 + j]!, 0) - 1) < 1e-5)
  assert.ok(apart(before, at(k, 0)) < 1e-6)
  // Otra vez, con menos: los de antes se van
  go(k, { op: "hair.rig", target: "melena", rig: "ana", count: 6, joints: 3 })
  assert.equal(k.doc.state.objects.get("ana")!.rig!.bones.filter((b) => b.name.startsWith("pelo.")).length, 18)
  const bad = k.do({ ops: [{ op: "hair.rig", target: "melena", rig: "ana", bone: "rabo" }] } as any) as any
  assert.equal(bad.error.path, "bone")
})

test("con anim.swing va detrás de la cabeza, no se estira ni se mete en ella, y al parar vuelve a su sitio", () => {
  const stiff = person(), k = person()
  for (const x of [stiff, k]) { go(x, { op: "hair.rig", target: "melena", rig: "ana", count: 16, joints: 4 }); turned(x) }
  go(k, { op: "anim.swing", target: "ana", bones: k.doc.state.objects.get("ana")!.rig!.bones.filter((b) => /^pelo\.\d+\.1$/.test(b.name)).map((b) => b.name) })
  const rest = neutralMesh(k.doc.state.objects.get("melena")!).P, low = (i: number): boolean => rest[i + 2]! < 1.42, high = (i: number): boolean => rest[i + 2]! > 1.66
  assert.ok(apart(at(stiff, 0.2), at(k, 0.2)) < 0.004, `antes de moverse ya se había apartado ${apart(at(stiff, 0.2), at(k, 0.2))}`)
  const lag = apart(at(stiff, 0.8), at(k, 0.8), low), root = apart(at(stiff, 0.8), at(k, 0.8), high)
  assert.ok(lag > 0.014 && root < 0.25 * lag, `las puntas se quedan atrás ${lag}; las raíces, ${root}`)
  assert.ok(apart(at(stiff, 2.9), at(k, 2.9), low) < 0.012, `y al final vuelven: ${apart(at(stiff, 2.9), at(k, 2.9), low)}`)
  const m = neutralMesh(k.doc.state.objects.get("melena")!)
  let inside = 0, all = 0, stretch = 0
  for (const t of [0.65, 0.8, 1, 1.3]) {
    const P = at(k, t)
    for (let i = 0; i < P.length; i += 3) { all++; if (Math.hypot(P[i]! - C[0], P[i + 1]! - C[1], P[i + 2]! - C[2]) < R - 0.004 && Math.hypot(rest[i]! - C[0], rest[i + 1]! - C[1], rest[i + 2]! - C[2]) > R) inside++ }
    for (let f = 0; f < m.nf; f += 7) { const a = m.FV[m.FO[f]!]! * 3, b = m.FV[m.FO[f]! + 1]! * 3, c = m.FV[m.FO[f]! + 2]! * 3, len = (Q: ArrayLike<number>, x: number, y: number): number => Math.hypot(Q[x]! - Q[y]!, Q[x + 1]! - Q[y + 1]!, Q[x + 2]! - Q[y + 2]!); for (const [x, y] of [[a, b], [b, c]] as const) if (len(rest, x, y) > 0.01) stretch = Math.max(stretch, Math.abs(len(P, x, y) / len(rest, x, y) - 1)) }
  }
  assert.ok(inside < 0.02 * all, `dentro de la cabeza, ${inside} de ${all}`)
  assert.ok(stretch < 0.6, `el tramo que más cambia de largo, un ${Math.round(stretch * 100)} %`)
})

test("con viento en la escena, la melena quieta se va con él", () => {
  const k = person(), r = go(k, { op: "hair.rig", target: "melena", rig: "ana", count: 16, joints: 4 })
  go(k, { op: "force.create", kind: "wind", toward: [1, 0, 0], strength: 8, gust: 0 }, { op: "anim.swing", target: "ana", bones: r.bones, end: 2.5 })
  const rest = neutralMesh(k.doc.state.objects.get("melena")!).P, P = at(k, 2), low: number[] = []
  for (let i = 0; i < P.length; i += 3) if (rest[i + 2]! < 1.42) low.push(P[i]! - rest[i]!)
  const mean = low.reduce((a, b) => a + b, 0) / low.length
  assert.ok(mean > 0.06 && mean < 0.3, `las puntas se van ${mean} m`)
})
