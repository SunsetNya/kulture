// Modificadores que mandan a medias o solo en una parte, los que se mueven solos (una onda, algo que se va construyendo) y llegar a una malla punto a punto
// desde un guion. Cada cosa, contra su cuenta.

import { test, after } from "node:test"
import assert from "./asegura.ts"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Kulture } from "../src/engine.ts"
import { type Obj, evaluatedMesh } from "../src/core/doc.ts"
import { stateAtTime } from "../src/core/time.ts"

const engines: Kulture[] = []
const fresh = () => {
  const k = new Kulture(mkdtempSync(join(tmpdir(), "kulture-")))
  engines.push(k)
  return k
}
after(async () => { for (const k of engines) await k.close() })
const run = (k: Kulture, ...ops: object[]) => { const r = k.do({ ops } as any) as any; assert.ok(r.ok, JSON.stringify(r.error)); return r }
const script = (k: Kulture, text: string) => { const r = k.do({ script: text } as any) as any; assert.ok(r.ok, JSON.stringify(r.error)); return r }
const fails = (k: Kulture, op: object, code: string, says?: RegExp) => { const r = k.do({ ops: [op] } as any) as any; assert.equal(r.ok, false, `debería fallar: ${JSON.stringify(op)}`); assert.equal(r.error.code, code, r.error.message); if (says) assert.match(`${r.error.message} ${r.error.hint ?? ""}`, says) }
const obj = (k: Kulture, t: number, id: string): Obj => stateAtTime(k.doc.state, t).objects.get(id)!
const P = (k: Kulture, id: string, t = 0) => evaluatedMesh(obj(k, t, id)).P
const near = (a: number, b: number, tol = 1e-9, what = "") => assert.ok(Math.abs(a - b) <= tol, `${what} ${a} frente a ${b}`)

test("un modificador manda lo que se diga, y en cada punto lo que diga su máscara", () => {
  const box = { op: "mesh.box", name: "x", size: 2, segments: 8 }, bend = { op: "modifier.add", target: "x", type: "deform", kind: "inflate", amount: 0.4 }
  const none = fresh(), full = fresh(), half = fresh(), part = fresh()
  run(none, box); run(full, box, bend); run(half, box, { ...bend, strength: 0.25 }); run(part, box, { ...bend, where: { gradient: { axis: "z" } } })
  const a = P(none, "x"), b = P(full, "x"), h = P(half, "x"), p = P(part, "x")
  for (let i = 0; i < a.length; i++) {
    near(h[i], a[i] + (b[i] - a[i]) * 0.25)
    // La máscara va de 0 abajo a 1 arriba
    const w = (a[i - (i % 3) + 2] + 1) / 2
    near(p[i], a[i] + (b[i] - a[i]) * w, 1e-6, `número ${i}:`)
  }
  // También los que parten la malla para doblarse o amoldarse: lo que no manda se queda donde estaba, con los puntos de más
  for (const m of [{ type: "deform", kind: "bend", axis: "z", toward: "x", angle: 60 }, { type: "displace", mask: "noise", height: 0.2, detail: 0.3 }, { type: "lattice", scale: { top: [0.5, 0.5, 1] } }, { type: "smooth", iterations: 4 }, { type: "wave", height: 0.1, length: 0.5 }]) {
    const k = fresh(), w = fresh()
    run(k, box, { op: "modifier.add", target: "x", ...m, strength: 0 }); run(w, box, { op: "modifier.add", target: "x", ...m })
    const { min, max } = evaluatedMesh(obj(k, 0, "x")).bbox()
    assert.deepEqual([...min, ...max].map((v) => Math.round(v * 1e9) / 1e9), [-1, -1, -1, 1, 1, 1], JSON.stringify(m))
    assert.equal(P(k, "x").length, P(w, "x").length)
  }
  // Se anima, y llega a 1
  run(half, { op: "anim.tween", target: "x", set: { "deform.strength": 1 }, duration: 2, ease: "linear" })
  const mid = P(half, "x", 1), end = P(half, "x", 2)
  for (let i = 0; i < a.length; i += 7) { near(mid[i], a[i] + (b[i] - a[i]) * 0.625); near(end[i], b[i]) }
  fails(half, { op: "modifier.update", target: "x", type: "deform", strength: 2 }, "bad_params")
  // Lo que no está en la malla vale 0 en todas partes: se dice, en vez de no hacer nada callando
  assert.match(run(half, { op: "modifier.add", target: "x", type: "smooth", where: { region: "noexiste" } }).warnings.join(), /noexiste/)
  assert.match(run(half, { op: "modifier.add", target: "x", type: "smooth", where: { mark: "peso" } }).warnings.join(), /marca/)
  // En los que cambian las caras no hay puntos entre los que mezclar: ni se ofrece
  fails(half, { op: "modifier.add", target: "x", type: "bevel", strength: 0.5 }, "bad_params", /strength/)
})

test("la máscara de dónde manda sigue en su sitio al meter un tamaño en la malla, y se guarda", () => {
  const k = fresh()
  run(k, { op: "mesh.box", name: "x", size: 1, segments: 6 }, { op: "modifier.add", target: "x", type: "deform", kind: "inflate", amount: 0.1, where: { gradient: { axis: "z" } } }, { op: "object.transform", target: "x", scale: 2 })
  const was = P(k, "x").map((v) => v * 2)
  run(k, { op: "object.apply", target: "x" })
  const now = P(k, "x")
  assert.equal(now.length, was.length)
  for (let i = 0; i < now.length; i++) near(now[i], was[i], 1e-6, `número ${i}:`)
  k.io({ action: "save", file: "p.kulture.json" }); k.io({ action: "open", file: "p.kulture.json", force: true })
  const again = P(k, "x")
  for (let i = 0; i < now.length; i++) near(again[i], now[i], 1e-9)
})

test("una onda es la que dice su cuenta, y con velocidad avanza sola", () => {
  const k = fresh()
  run(k, { op: "mesh.plane", name: "x", size: 2, segments: 20 }, { op: "modifier.add", target: "x", type: "wave", height: 0.1, length: 0.8, push: [0, 0, 1], speed: 0.4 })
  for (const t of [0, 0.7, 2.3]) { const p = P(k, "x", t); for (let i = 0; i < p.length; i += 3) near(p[i + 2], 0.1 * Math.cos((2 * Math.PI * (p[i] + 1 - 0.4 * t)) / 0.8), 1e-9) }
  // En círculos y apagándose: a la distancia de `fade` ya no queda nada
  const c = fresh()
  run(c, { op: "mesh.plane", name: "x", size: 2, segments: 20 }, { op: "modifier.add", target: "x", type: "wave", height: 0.1, length: 0.5, push: [0, 0, 1], center: [0, 0, 0], fade: 0.8, phase: 0.3 })
  const p = P(c, "x")
  for (let i = 0; i < p.length; i += 3) { const r = Math.hypot(p[i], p[i + 1]), u = Math.max(0, 1 - r / 0.8); near(p[i + 2], 0.1 * u * u * (3 - 2 * u) * Math.cos((2 * Math.PI * r) / 0.5 - 0.6 * Math.PI), 1e-9) }
  // Quieta otra vez
  run(k, { op: "modifier.update", target: "x", type: "wave", speed: 0 })
  assert.equal(k.doc.state.objects.get("x")!.motion, undefined)
})

test("un muro se construye ladrillo a ladrillo, de abajo arriba, y acaba siendo el muro", () => {
  const k = fresh(), wall = [{ op: "mesh.box", name: "x", size: [0.4, 0.2, 0.2] }, { op: "modifier.add", target: "x", type: "array", count: 5, offset: [0.4, 0, 0] }, { op: "modifier.add", target: "x", type: "array", count: 4, offset: [0, 0, 0.2] }]
  run(k, ...wall, { op: "modifier.add", target: "x", type: "build", shown: 0, by: "pieces" }, { op: "anim.tween", target: "x", set: { "build.shown": 1 }, duration: 2, ease: "linear" })
  for (const [t, n] of [[0, 0], [0.5, 5], [1, 10], [1.5, 15], [2, 20]]) assert.equal(evaluatedMesh(obj(k, t, "x")).nf, n * 6, `a los ${t} s`)
  near(evaluatedMesh(obj(k, 1, "x")).bbox().max[2], 0.3)
  // Al azar salen las mismas en el mismo instante, y a manchas, las que menos valgan
  run(k, { op: "modifier.update", target: "x", type: "build", order: "random" })
  assert.deepEqual([...P(k, "x", 0.7)], [...P(k, "x", 0.7)])
  fails(k, { op: "modifier.add", target: "x", type: "build", order: "mask" }, "bad_params", /noise/)
})

test("animar lo que sale un relieve no vuelve a leer la máscara, y sale lo mismo que a mano", () => {
  const k = fresh(), still = fresh(), ops = (height: number) => [{ op: "mesh.sphere", name: "x", radius: 1, segments: 48, rings: 32 }, { op: "modifier.add", target: "x", type: "displace", mask: { noise: { size: 0.4 } }, height, mid: 0.5 }]
  run(k, ...ops(0), { op: "anim.tween", target: "x", set: { "displace.height": 0.4 }, duration: 2, ease: "linear" }); run(still, ...ops(0.2))
  const a = P(k, "x", 1), b = P(still, "x")
  assert.equal(a.length, b.length)
  for (let i = 0; i < a.length; i++) near(a[i], b[i])
})

test("llevar algo a un valor que la orden borra también se hace poco a poco", () => {
  const k = fresh()
  run(k, { op: "mesh.box", name: "x", size: 1 }, { op: "modifier.add", target: "x", type: "imprint", outline: { rect: [0.4, 0.2] }, depth: 0.1 }, { op: "anim.tween", target: "x", set: { "imprint.depth": 0 }, duration: 2, ease: "linear" })
  near(-evaluatedMesh(obj(k, 1, "x")).bbox().min[1], 0.55)
  near(-evaluatedMesh(obj(k, 2, "x")).bbox().min[1], 0.5)
})

test("un guion lee una malla punto a punto y la deja punto a punto", () => {
  const k = fresh()
  run(k, { op: "mesh.sphere", name: "x", radius: 0.5, segments: 12, rings: 8, at: [1, 2, 3], rotate: [0, 0, 30] }, { op: "object.transform", target: "x", scale: [2, 1, 1] })
  const r = script(k, "const m = shape('x')\nmesh.reshape('x', { points: m.points.map((p, i) => p + m.normals[i] * 0.1) })\nreturn [m.points[0], m.normals[0], m.points.length, m.faces.length, Object.keys(m.regions)]")
  const [p0, n0, nv, nf, regions] = r.value
  const { mesh } = k.doc.state.objects.get("x")!
  assert.deepEqual([nv, nf, regions], [mesh!.nv, mesh!.nf, Object.keys(mesh!.regionCounts())])
  near(Math.hypot(...(n0 as [number, number, number])), 1, 1e-6)
  const now = script(k, "return shape('x').points[0]").value as number[]
  now.forEach((v, i) => near(v, p0[i] + n0[i] * 0.1, 1e-5))
  fails(k, { op: "mesh.reshape", target: "x", points: [[0, 0, 0]] }, "bad_params", new RegExp(String(nv)))
  fails(k, { op: "mesh.reshape", target: "x", points: Array(nv).fill([0, 0, NaN]) }, "bad_params")
})

test("un componente que sale de los puntos de otra malla la sigue si se anima, y sus medidas también se animan", () => {
  const k = fresh()
  run(k, { op: "mesh.box", name: "bola", size: 1 }, { op: "component.create", name: "puas", script: "const { largo = 0.2 } = args\nconst m = shape('bola')\nm.points.forEach((p, i) => mesh.sphere('pua', { radius: 0.05, segments: 6, rings: 4, at: p + m.normals[i] * largo }))" }, { op: "anim.tween", target: "bola", scale: 2, duration: 2, ease: "linear" }, { op: "anim.tween", target: "puas", set: { largo: 0.4 }, duration: 2, ease: "linear" })
  for (const [t, half, long] of [[0, 0.5, 0.2], [1, 0.75, 0.3], [2, 1, 0.4]]) { const s = stateAtTime(k.doc.state, t), at = [...s.objects.values()].filter((o) => o.id.startsWith("pua") && o.id !== "puas").map((o) => Math.max(...o.t)); assert.equal(at.length, 8); near(Math.max(...at), half + long / Math.sqrt(3), 1e-5, `a los ${t} s`) }
})
