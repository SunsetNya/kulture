// Limpiar y retocar muchas claves (anim.edit): cuántas quedan, cuánto se aparta de verdad, y que una captura con ruido se acerque a la limpia.

import { test, after } from "node:test"
import assert from "./asegura.ts"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Kulture } from "../src/engine.ts"
import { stateAtTime } from "../src/core/time.ts"
import { type Clip, evalPose, qeuler, sampleClip } from "../src/rig/rig.ts"
import { type Vec3, v3 } from "../src/math/vec.ts"

const engines: Kulture[] = []
const fresh = () => { const k = new Kulture(mkdtempSync(join(tmpdir(), "kulture-"))); engines.push(k); return k }
after(async () => { for (const k of engines) await k.close() })
const run = (k: Kulture, ...ops: object[]) => { const r = k.do({ ops } as any) as any; assert.ok(r.ok, JSON.stringify(r.error)); return r.results.at(-1) }
const fails = (k: Kulture, op: object, says: RegExp) => { const r = k.do({ ops: [op] } as any) as any; assert.equal(r.ok, false, `debería fallar: ${JSON.stringify(op)}`); assert.match(`${r.error.message} ${r.error.hint ?? ""}`, says) }

/** Una captura inventada: una cadena de huesos que ondula, con el temblor y los pinchazos que se quieran. */
function capture(k: Kulture, name: string, noise: number, spikes: boolean, bones = 8, n = 181): void {
  let seed = 7
  const rnd = (): number => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff, gauss = (): number => Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * Math.cos(2 * Math.PI * rnd())
  if (!k.doc.state.objects.has("cap")) run(k, { op: "rig.create", name: "cap", template: "chain", from: [0, 0, 0], to: [0, 0, 1.6], count: bones, prefix: "h" })
  const s = k.doc.state, o = s.objects.get("cap")!, keys = Array.from({ length: n }, (_, i) => ({ t: i / 60, ease: "linear" as const, pose: Object.fromEntries(o.rig!.bones.map((b, j) => [b.name, { q: qeuler([0, 1, 2].map((a) => (25 * Math.sin(2 * Math.PI * (0.7 + 0.05 * j) * (i / 60) + j + a)) / (1 + j * 0.2) + gauss() * noise + (spikes && j === 4 && a === 0 && i % 47 === 20 ? 40 : 0)) as unknown as Vec3) }])) }))
  k.doc.commit({ ...s, objects: new Map(s.objects).set("cap", { ...o, rig: { ...o.rig!, clips: { ...o.rig!.clips, [name]: { duration: (n - 1) / 60, loop: false, keys } } }, rev: o.rev + 1 }) }, "captura", "yo", [])
}
const clip = (k: Kulture, name: string): Clip => k.doc.state.objects.get("cap")!.rig!.clips[name]
/** Lo que más se aparta un punto del esqueleto entre dos animaciones, en metros, mirado en muchos más instantes que claves. */
function apart(k: Kulture, a: string, b: string): number {
  const { bones } = k.doc.state.objects.get("cap")!.rig!, A = clip(k, a), B = clip(k, b)
  let d = 0
  for (let t = 0; t <= A.duration; t += 1 / 257) { const p = evalPose(bones, sampleClip(A, t)), q = evalPose(bones, sampleClip(B, t)); p.tail.forEach((x, i) => (d = Math.max(d, v3.dist(x, q.tail[i])))) }
  return d
}

test("simplificar deja las claves que hacen falta y no se aparta más de lo que se le deja", () => {
  const k = fresh()
  capture(k, "limpia", 0, false)
  for (const error of [0.002, 0.01, 0.03]) {
    const r = run(k, { op: "anim.edit", target: "cap", clip: "limpia", simplify: error, into: `s${error}` }), off = apart(k, "limpia", `s${error}`)
    assert.ok(r.keys.after < r.keys.before / 2, `${r.keys.after} de ${r.keys.before}`)
    // En mitad de un hueco puede pasarse un pelo: se mira en más sitios que los que él mira
    assert.ok(off <= error * 1.25, `con ${error} se aparta ${off}`)
    assert.ok(r.moved.mm / 1000 >= off * 0.8, `dice ${r.moved.mm} mm y son ${off * 1000}`)
  }
  assert.ok(clip(k, "s0.03").keys.length < clip(k, "s0.01").keys.length && clip(k, "s0.01").keys.length < clip(k, "s0.002").keys.length)
  assert.equal(clip(k, "limpia").keys.length, 181)
})

test("a una captura sucia se le van el temblor y los pinchazos, y se queda el gesto", () => {
  const k = fresh()
  capture(k, "limpia", 0, false)
  capture(k, "sucia", 0.8, true)
  const r = run(k, { op: "anim.edit", target: "cap", clip: "sucia", spikes: true, smooth: 0.12, into: "suave" })
  const turn = (name: string): number => { let s = 0, n = 0; clip(k, name).keys.forEach((x, i) => { for (const [b, p] of Object.entries(x.pose)) { const q = clip(k, "limpia").keys[i].pose[b].q!, d = Math.abs(p.q!.reduce((m, v, c) => m + v * q[c], 0)); s += ((2 * Math.acos(Math.min(1, d)) * 180) / Math.PI) ** 2; n++ } }); return Math.sqrt(s / n) }
  assert.ok(r.spikes >= 3 && r.spikes < 40, `${r.spikes} pinchazos`)
  assert.ok(turn("suave") < 0.45 * turn("sucia"), `${turn("suave")}° frente a ${turn("sucia")}°`)
  // Los picos del gesto siguen ahí: suavizar no lo aplana
  const swing = (name: string): number => { const x = clip(k, name).keys.map((q) => q.pose["h.2"].q![0]); return Math.max(...x) - Math.min(...x) }
  assert.ok(swing("suave") > 0.95 * swing("limpia"), `${swing("suave")} frente a ${swing("limpia")}`)
  assert.deepEqual(clip(k, "suave").keys[0], clip(k, "sucia").keys[0])
})

test("de un objeto: menos claves, del revés, más marcado, más despacio, una por fotograma", () => {
  const k = fresh(), at = (t: number) => stateAtTime(k.doc.state, t).objects.get("c")!
  run(k, { op: "mesh.box", name: "c", size: 0.4 }, { op: "anim.keys", target: "c", keys: Array.from({ length: 121 }, (_, i) => ({ time: i / 30, position: [Math.sin(i / 10), 0, 0.3 * Math.sin(i / 7)], rotation: [0, 0, i * 3] })) })
  const was = Array.from({ length: 200 }, (_, i) => at(i / 50))
  const r = run(k, { op: "anim.edit", target: "c", simplify: 0.002 })
  assert.ok(r.values.position.keys.after < 40, JSON.stringify(r.values))
  // Gira a paso fijo, arrancando y parando: las dos puntas y las de al lado
  assert.ok(r.values.rotation.keys.after <= 4, JSON.stringify(r.values))
  was.forEach((o, i) => { assert.ok(v3.dist(at(i / 50).t, o.t) < 0.003, `${i / 50} s: ${v3.dist(at(i / 50).t, o.t)}`); assert.ok(Math.abs(at(i / 50).r[2] - o.r[2]) < 0.5) })
  run(k, { op: "anim.edit", target: "c", reverse: true })
  assert.ok(v3.dist(at(1).t, was[150].t) < 0.004)
  run(k, { op: "anim.edit", target: "c", reverse: true, stretch: 2, shift: 1 })
  assert.ok(v3.dist(at(3).t, was[50].t) < 0.004, `${at(3).t} y ${was[50].t}`)
  const e = run(k, { op: "anim.edit", target: "c", clip: "movimiento", bake: 24 })
  assert.equal(e.values.position.keys.after, 24 * 8 + 1)
  const b = [...k.doc.state.objects.get("c")!.motion!.clips!.movimiento.tracks.t.v] as Vec3[], wide = (l: Vec3[]): number => Math.max(...l.map((v) => v[0])) - Math.min(...l.map((v) => v[0]))
  run(k, { op: "anim.edit", target: "c", exaggerate: 1.5, clip: "movimiento", values: ["position"] })
  assert.ok(Math.abs(wide(k.doc.state.objects.get("c")!.motion!.clips!.movimiento.tracks.t.v as Vec3[]) / wide(b) - 1.5) < 1e-6)
  fails(k, { op: "anim.edit", target: "c" }, /simplify/)
  fails(k, { op: "anim.edit", target: "c", smooth: 0.1, values: ["scale"] }, /position/)
  fails(k, { op: "anim.edit", target: "c", shift: -5 }, /principio/)
})

test("cerrar una animación para repetirla: el final cae en el principio", () => {
  const k = fresh()
  capture(k, "a", 0, false)
  run(k, { op: "anim.edit", target: "cap", clip: "a", close: 0.4, into: "b" })
  const { keys } = clip(k, "b"), first = keys[0].pose, last = keys.at(-1)!.pose
  for (const b of Object.keys(first)) assert.ok(Math.abs(first[b].q!.reduce((s, v, i) => s + v * last[b].q![i], 0)) > 1 - 1e-9, b)
  assert.deepEqual(keys[60], clip(k, "a").keys[60])
})

test("mover y estirar movimientos sueltos, por su nombre", () => {
  const k = fresh()
  run(k, { op: "mesh.box", name: "c", size: 1 }, { op: "anim.tween", target: "c", move: [1, 0, 0], start: 1, end: 2, name: "uno" }, { op: "anim.tween", target: "c", move: [0, 1, 0], start: 2, end: 3, name: "dos" })
  run(k, { op: "anim.edit", target: "c", move: "dos", shift: 1, stretch: 2 })
  const m = k.doc.state.objects.get("c")!.motion!.moves!
  assert.deepEqual(m.map((x) => [x.name, x.start, x.end]), [["uno", 1, 2], ["dos", 3, 5]])
  fails(k, { op: "anim.edit", target: "c", move: "tres", shift: 1 }, /uno, dos/)
  fails(k, { op: "anim.edit", target: "c", move: "uno", smooth: 1 }, /clip/)
})
