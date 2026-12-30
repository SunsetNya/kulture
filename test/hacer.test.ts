// Lo que un personaje sabe hacer por su cuenta (anim.act), abrir y empujar (anim.use), coger por el mango y clavar los pies en lo que no es llano.
import { test, after } from "node:test"
import assert from "./asegura.ts"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Kulture } from "../src/engine.ts"
import { stateAtTime, timeLength } from "../src/core/time.ts"
import { shownTriangles, worldBox, worldMatrix } from "../src/core/doc.ts"
import { evalPose } from "../src/rig/rig.ts"
import { buildOf, weightOf } from "../src/rig/stance.ts"
import { soleAt } from "../src/rig/onto.ts"
import { handleOf } from "../src/query/handle.ts"
import { Probe } from "../src/query/probe.ts"
import { type Vec3, m4, v3 } from "../src/math/vec.ts"

const engines: Kulture[] = []
const fresh = (): Kulture => {
  const k = new Kulture(mkdtempSync(join(tmpdir(), "kulture-")))
  engines.push(k)
  return k
}
after(async () => {
  for (const k of engines) await k.close()
})
type Op = Record<string, unknown> & { op: string }
const run = (k: Kulture, ...ops: Op[]): any => { const r: any = k.do({ ops } as any); assert.ok(r.ok, JSON.stringify(r.error)); return r }
const fails = (k: Kulture, op: Op, code: string): any => { const r: any = k.do({ ops: [op] } as any); assert.equal(r.ok, false); assert.equal(r.error.code, code, r.error.message); assert.ok(r.error.hint || r.error.example || r.error.message.length > 20); return r.error }
const floor = { op: "mesh.box", name: "suelo", size: [20, 20, 0.1], at: [0, 0, -0.05] }
/** Una persona de arcilla de 1,72 m, con su esqueleto. */
function person(...more: Op[]): Kulture {
  const k = fresh(), cap = (name: string, from: number[], to: number[], radius: number) => ({ name, shape: "capsule", from, to, radius })
  run(k, floor, { op: "clay.create", name: "cuerpo", mirror: "x", resolution: 64, parts: [cap("torso", [0, 0, 0.95], [0, 0, 1.35], 0.13), cap("cuello", [0, 0, 1.4], [0, 0, 1.52], 0.05), { name: "cabeza", shape: "sphere", at: [0, 0, 1.61], radius: 0.105 }, cap("brazo", [0.19, 0, 1.38], [0.32, 0.01, 1.12], 0.045), cap("antebrazo", [0.32, 0.01, 1.12], [0.44, -0.02, 0.88], 0.036), cap("mano", [0.45, -0.02, 0.86], [0.51, -0.03, 0.74], 0.03), cap("muslo", [0.09, 0, 0.9], [0.1, -0.01, 0.5], 0.07), cap("pierna", [0.1, -0.01, 0.5], [0.1, 0.02, 0.09], 0.05), cap("pie", [0.1, 0.02, 0.045], [0.1, -0.13, 0.04], 0.04)] }, { op: "rig.create", name: "ana", template: "biped", fit: "cuerpo" }, { op: "rig.bind", rig: "ana", target: "cuerpo" }, ...more)
  return k
}
const at = (k: Kulture, t: number) => stateAtTime(k.doc.state, t), rigAt = (k: Kulture, t: number): any => at(k, t).objects.get("ana")!
const body = (k: Kulture, t: number) => { const o = rigAt(k, t); return { o, e: evalPose(o.rig.bones, o.rig.pose), W: worldMatrix(at(k, t), o) } }
const tail = (k: Kulture, t: number, bone: string): Vec3 => { const { e, W } = body(k, t); return m4.point(W, e.tail[e.index.get(bone)!]) }, head = (k: Kulture, t: number, bone: string): Vec3 => { const { e, W } = body(k, t); return m4.point(W, e.head[e.index.get(bone)!]) }
const problems = (k: Kulture): any[] => (k.ask({ what: "motion" } as any) as any).problems
/** Lo más que acelera una articulación, en m/s². */
function push(k: Kulture, from = 0, to = timeLength(k.doc.state)): { a: number; where: string } {
  const f = 60, P = Array.from({ length: Math.round((to - from) * f) + 1 }, (_, i) => { const { o, e, W } = body(k, from + i / f); return o.rig.bones.map((_: unknown, j: number) => m4.point(W, e.tail[j])) as Vec3[] })
  let a = 0, where = ""
  for (let i = 1; i < P.length - 1; i++) P[i].forEach((p, j) => { const x = v3.len(v3.add(v3.sub(P[i + 1][j], p), v3.sub(P[i - 1][j], p))) * f * f; if (x > a) (a = x), (where = `hueso ${j} en ${(from + i / f).toFixed(2)} s`) })
  return { a, where }
}
/** Lo que se mete el cuerpo bajo el suelo. */
const lowest = (k: Kulture, t: number): number => worldBox(at(k, t), at(k, t).objects.get("cuerpo")!).min[2]
const hips = (k: Kulture, t: number): number => head(k, t, "muslo.l")[2]

const chair: Op[] = [{ op: "mesh.box", name: "asiento", size: [0.45, 0.42, 0.05], at: [0, 0.6, 0.425] }, { op: "mesh.box", name: "respaldo", size: [0.45, 0.04, 0.5], at: [0, 0.79, 0.7] }, { op: "object.empty", name: "silla", children: ["asiento", "respaldo"] }]

test("anim.act se sienta en una silla de verdad y se levanta: toca el asiento, no atraviesa el respaldo y acaba de pie", () => {
  const k = person(...chair), up = hips(k, 0), r = run(k, { op: "anim.act", target: "ana", do: "sit", on: "silla" }, { op: "anim.act", target: "ana", do: "stand" }).results
  const t = r[0].end + 0.01, box = worldBox(at(k, t), at(k, t).objects.get("cuerpo")!)
  assert.ok(Math.abs(hips(k, t) - 0.45) < 0.13 && hips(k, t) > 0.45, `la cadera, sobre el asiento: ${hips(k, t)}`)
  assert.ok(box.max[1] < 0.778, `la espalda no se mete en el respaldo: ${box.max[1]}`)
  assert.ok(Math.abs(hips(k, r[1].end) - up) < 0.005, "y al final, de pie")
  assert.deepEqual(problems(k), [])
  const p = push(k)
  assert.ok(p.a < 150, `sin tirones: ${JSON.stringify(p)}`)
  // Con los pies en el suelo, el peso siempre encima de ellos en cuanto deja el asiento
  const { o, e } = body(k, r[1].start + 1), W = weightOf(buildOf(o.rig), e), feet = e.head[e.index.get("pie.l")!][1]
  assert.ok(W[1] > feet - 0.22 && W[1] < feet + 0.08, `el peso cae en los pies: ${W[1]} (tobillo ${feet})`)
})

test("quien está sentado se levanta antes de andar, y al rehacer la orden vuelve a estar sentado", () => {
  const k = person(...chair)
  run(k, { op: "anim.act", target: "ana", do: "sit", on: "silla" })
  const w = run(k, { op: "anim.walk", target: "ana", to: [0, -2, 0] }).results[0]
  assert.ok(w.rises !== undefined && w.start > w.rises + 1, JSON.stringify(w))
  const again = run(k, { op: "anim.walk", target: "ana", to: [0.4, -2, 0], name: w.name }).results[0]
  assert.equal(again.rises, w.rises)
  assert.equal(again.start, w.start)
  run(k, { op: "anim.delete", target: "ana", move: w.name })
  assert.ok(hips(k, w.start + 2) < 0.6, "sin andar, sigue sentado")
})

test("anim.act: en el aire manda la gravedad, y sube y llega a donde se dice", () => {
  const k = person(), up = hips(k, 0), r = run(k, { op: "anim.act", target: "ana", do: "jump", distance: 1.2, height: 0.35 }).results[0], b = buildOf(rigAt(k, 0).rig), y = (t: number): number => { const { e, W } = body(k, t); return m4.point(W, weightOf(b, e))[2] }
  const h = 1 / 60, mid = (r.leaves + r.lands) / 2
  for (const t of [r.leaves + 0.08, mid, r.lands - 0.08]) { const g = (y(t + h) + y(t - h) - 2 * y(t)) / (h * h); assert.ok(Math.abs(g + 9.81) < 1.2, `cae a ${g} en ${t}`) }
  assert.ok(Math.abs(Math.max(...Array.from({ length: 40 }, (_, i) => y(r.leaves + ((r.lands - r.leaves) * i) / 39))) - y(r.leaves) - 0.35) < 0.02)
  assert.ok(Math.abs(tail(k, r.end, "pie.l")[1] - tail(k, 0, "pie.l")[1] + 1.2) < 0.01 && Math.abs(hips(k, r.end) - up) < 0.01)
  assert.deepEqual(problems(k), [])
})

test("anim.act: agacharse, arrodillarse, tumbarse, gatear, caerse y levantarse, sin meterse en el suelo ni dar tirones", () => {
  const k = person()
  for (const [does, more, high] of [["crouch", {}, 0.62], ["kneel", {}, 0.62], ["lie", {}, 0.25], ["crawl", { distance: 1 }, 0.75], ["fall", {}, 0.25]] as const) {
    const j = person(), r = run(j, { op: "anim.act", target: "ana", do: does, ...more }).results[0]
    assert.ok(hips(j, r.end + 0.01) < high, `${does}: la cadera a ${hips(j, r.end)}`)
    run(j, { op: "anim.act", target: "ana", do: "stand" })
    const end = timeLength(j.doc.state)
    assert.ok(Math.abs(hips(j, end) - hips(k, 0)) < 0.01, `${does}: acaba de pie`)
    for (let t = 0; t <= end; t += 0.1) assert.ok(lowest(j, t) > -0.02, `${does}: ${lowest(j, t)} en ${t.toFixed(1)} s`)
    assert.deepEqual(problems(j).map((p) => p.what), [], does)
    const p = push(j)
    assert.ok(p.a < (does === "fall" ? 330 : 300), `${does}: ${JSON.stringify(p)}`)
  }
})

test("anim.act climb sube a lo que no es un escalón, de un paso o con las manos, y dice hasta dónde llega", () => {
  for (const high of [0.45, 0.95]) {
    const k = person({ op: "mesh.box", name: "caja", size: [1.2, 1.2, high], at: [0, -1.4, high / 2] }), up = hips(k, 0), r = run(k, { op: "anim.act", target: "ana", do: "climb", on: "caja" }).results[0]
    assert.ok(Math.abs(hips(k, r.end) - up - high) < 0.01, `arriba: ${hips(k, r.end)}`)
    assert.deepEqual(problems(k), [])
    // Con lo alto, las manos encima del canto mientras sube
    if (high > 0.9) { const t = r.start + 0.55 * (r.end - r.start); assert.ok(Math.abs(tail(k, t, "mano.l")[2] - high) < 0.06, `la mano, a ${tail(k, t, "mano.l")[2]}`) }
  }
  assert.match(fails(person({ op: "mesh.box", name: "muro", size: [1, 1, 1.6], at: [0, -1.4, 0.8] }), { op: "anim.act", target: "ana", do: "climb", on: "muro" }, "bad_params").message, /es lo más que sube/)
})

test("anim.act: los gestos van encima de lo que haga: saluda andando y habla sentado; aplaudiendo, las manos se juntan", () => {
  const k = person()
  run(k, { op: "anim.walk", target: "ana", to: [0, -4, 0] })
  const foot = tail(k, 1.8, "pie.l"), r = run(k, { op: "anim.act", target: "ana", do: "wave", start: 0.8 }).results[0]
  assert.ok(tail(k, 1.8, "mano.r")[2] > 1.3, "la mano, en alto")
  assert.ok(v3.dist(tail(k, 1.8, "pie.l"), foot) < 1e-6, "y los pies siguen a lo suyo")
  assert.ok(r.end < 4.5)
  const j = person(), c = run(j, { op: "anim.act", target: "ana", do: "clap", times: 4 }).results[0], apart = (t: number): number => v3.dist(tail(j, t, "mano.l"), tail(j, t, "mano.r"))
  for (const b of c.beats) assert.ok(apart(b) < 0.1 && apart(b + 0.2) > apart(b) + 0.05, `palmada en ${b}: ${apart(b)}`)
  const s = person(...chair)
  run(s, { op: "anim.act", target: "ana", do: "sit", on: "silla" })
  const low = hips(s, timeLength(s.doc.state)), t = run(s, { op: "anim.act", target: "ana", do: "talk", seconds: 3 }).results[0]
  assert.ok(Math.abs(hips(s, t.start + 1.5) - low) < 1e-6 && t.beats.length >= 2)
  assert.match(fails(k, { op: "anim.act", target: "ana", do: "wave", distance: 2 }, "bad_params").message, /no es de wave/)
})

test("con una mesa delante, entra en la silla de costado; y lo que se pide seguido va seguido", () => {
  const k = person({ op: "mesh.box", name: "tablero", size: [1.2, 0.8, 0.04], at: [0, -0.37, 0.73] }, ...chair, { op: "object.transform", target: "ana", move: [2, 0.3, 0] }), r = run(k, { op: "anim.act", target: "ana", do: "sit", on: "silla" }).results[0]
  assert.equal(r.warnings, undefined)
  assert.ok(Math.abs(head(k, r.end + 0.01, "columna")[0]) < 0.03 && hips(k, r.end + 0.01) < 0.6, "sentado en medio de la silla")
  for (const t of [0.5, 0.6, 0.7, 0.8, 0.9]) assert.ok(Math.min(tail(k, r.start + t * (r.end - r.start), "pie.l")[2], tail(k, r.start + t * (r.end - r.start), "pie.r")[2]) < 0.05, "siempre con un pie en el suelo")
  assert.ok(problems(k).every((p) => p.what === "se atraviesan" && /el 1 %/.test(p.why)), JSON.stringify(problems(k)))
  const t = run(k, { op: "anim.act", target: "ana", do: "talk", seconds: 2 }).results[0], w = run(k, { op: "anim.act", target: "ana", do: "wave" }).results[0], s = run(k, { op: "anim.act", target: "ana", do: "stand" }).results[0]
  assert.ok(t.start >= r.end - 1e-3 && w.start >= t.start + 2 - 1e-3 && s.start > w.start + 1.5, JSON.stringify([t.start, w.start, s.start]))
})

test("anim.act dance y wait se repiten sin salto y con los pies clavados", () => {
  for (const style of ["step", "twist", "bounce"]) {
    const k = person(), r = run(k, { op: "anim.act", target: "ana", do: "dance", style, bpm: 120, seconds: 9 }).results[0]
    assert.equal(r.end, 9)
    const p = push(k, 0.5, 8.5)
    assert.ok(p.a < 130, `${style}: ${JSON.stringify(p)}`)
    assert.deepEqual(problems(k), [])
  }
  const k = person()
  run(k, { op: "anim.act", target: "ana", do: "wait", seconds: 20 })
  assert.ok(push(k, 0.6, 19).a < 25)
  assert.ok(v3.dist(tail(k, 3, "cabeza"), tail(k, 6, "cabeza")) > 0.01, "no se queda tieso")
})

test("anim.use abre una puerta, la cierra, saca un cajón y empuja una caja con las manos en ello", () => {
  const door: Op[] = [{ op: "mesh.box", name: "hoja", size: [0.88, 0.04, 2.05], at: [0, -1.5, 1.03] }, { op: "mesh.sphere", name: "pomo", radius: 0.03, at: [-0.36, -1.45, 1] }, { op: "object.parent", target: "pomo", parent: "hoja" }]
  const k = person(...door), o = run(k, { op: "anim.use", target: "hoja", by: "ana" }).results[0]
  assert.equal(o.hinge, "left")
  assert.equal(o.way, "push")
  const open = worldBox(at(k, o.end), at(k, o.end).objects.get("hoja")!)
  assert.ok(open.max[0] - open.min[0] < 0.05 && open.max[1] < -1.47, "abierta 90 grados, hacia el otro lado")
  assert.ok(v3.dist(tail(k, o.touches, "mano.r"), [-0.36, -1.45, 1]) < 0.16, "con la mano en el pomo")
  const c = run(k, { op: "anim.use", target: "hoja", by: "ana", do: "close" }).results[0], shut = worldBox(at(k, c.end), at(k, c.end).objects.get("hoja")!)
  assert.ok(Math.abs(shut.min[0] + 0.44) < 1e-3 && Math.abs(shut.max[1] + 1.48) < 1e-3, JSON.stringify(shut))
  assert.deepEqual(problems(k), [])
  // Con un armario detrás no se puede empujar: tira
  const j = person({ op: "mesh.box", name: "armario", size: [1, 0.5, 1.6], at: [0, -1.85, 0.8] }, { op: "mesh.box", name: "hoja", size: [0.5, 0.03, 1.6], at: [0.25, -1.58, 0.8] })
  assert.equal(run(j, { op: "anim.use", target: "hoja", by: "ana", hinge: "left" }).results[0].way, "pull")
  const d = person({ op: "mesh.box", name: "cajon", size: [0.5, 0.45, 0.16], at: [0, -1.7, 0.8] }), out = run(d, { op: "anim.use", target: "cajon", by: "ana" }).results[0]
  assert.ok(Math.abs(out.at[1] + 1.7 - out.distance) < 1e-3 && out.warnings === undefined, JSON.stringify(out))
  const b = person({ op: "mesh.box", name: "caja", size: [0.7, 0.7, 0.9], at: [0, -1.5, 0.45] }), p = run(b, { op: "anim.use", target: "caja", by: "ana", do: "push", distance: 1 }).results[0]
  assert.ok(Math.abs(p.at[1] + 2.5) < 0.01)
  for (const t of [p.touches, (p.touches + p.end) / 2, p.end - 0.05]) assert.ok(tail(b, t, "mano.l")[1] - worldBox(at(b, t), at(b, t).objects.get("caja")!).max[1] < 0.06, `la mano va con la caja en ${t}`)
  assert.deepEqual(problems(b), [])
  assert.match(fails(b, { op: "anim.use", target: "caja", by: "ana", do: "close" }, "no_effect").hint, /open/)
})

test("una herramienta se coge por el mango, esté como esté, y lo que no tiene mango lo dice", () => {
  const hammer = (turn: Vec3): Op[] => [{ op: "mesh.cylinder", name: "martillo", radius: 0.015, height: 0.3, at: [0, 0, 0] }, { op: "mesh.box", name: "hierro", size: [0.12, 0.035, 0.035], at: [0, 0, 0.15] }, { op: "object.join", target: ["martillo", "hierro"] }, { op: "object.transform", target: "martillo", rotate: turn }, { op: "object.transform", target: "martillo", move: [-0.1, -1.4, 0.77] }]
  for (const turn of [[90, 0, 0], [0, 90, 0], [-90, 0, 0], [90, 0, 40]] as Vec3[]) {
    const k = person({ op: "mesh.box", name: "mesa", size: [1.4, 0.7, 0.75], at: [0, -1.5, 0.375] }, ...hammer(turn)), s = k.doc.state, h = handleOf(s, s.objects.get("martillo")!, 0.18)!
    const up = v3.norm(m4.dir(worldMatrix(s, s.objects.get("martillo")!), [0, 0, 1]))
    assert.ok(v3.dot(h.axis, up) > 0.99, "hacia el hierro")
    assert.ok(Math.abs(h.radius - 0.015) < 0.002)
    const r = run(k, { op: "anim.carry", target: "martillo", by: "ana" }).results[0], { e, W } = body(k, r.grabs), i = e.index.get(r.bones[0])!
    assert.equal(r.grip, "handle")
    assert.equal(r.bones.length, 1)
    assert.ok(v3.dist(m4.point(W, v3.lerp(e.head[i], e.tail[i], 0.6)), h.at) < 0.07, "la palma, en el mango")
  }
  const k = person({ op: "mesh.box", name: "ladrillo", size: [0.1, 0.2, 0.08], at: [-0.1, -0.5, 1] })
  assert.match(fails(k, { op: "anim.pose", target: "ana", bones: { "mano.r": { reach: "ladrillo", grip: "handle" } } }, "no_effect").message, /No veo por dónde se coge/)
})

test("anim.plant { on } pone los pies en lo que hay debajo: una cuesta de lado y dos escalones", () => {
  const ramp: Op[] = [{ op: "mesh.box", name: "piso", size: [4, 4, 0.2], at: [0, 0, 0] }, { op: "object.transform", target: "piso", rotate: [0, 25, 0] }], steps: Op[] = [{ op: "mesh.box", name: "bajo", size: [0.6, 1, 0.14], at: [-0.3, 0, 0.07] }, { op: "mesh.box", name: "alto", size: [0.6, 1, 0.24], at: [0.3, 0, 0.12] }]
  for (const [ops, on, high] of [[ramp, ["piso"], 0.111], [steps, ["bajo", "alto"], 0.143]] as const) {
    const k = person(...ops, { op: "object.delete", target: "suelo" }, { op: "object.transform", target: "ana", move: [0, 0, high] }, { op: "anim.act", target: "ana", do: "dance", style: "bounce", seconds: 4 }), P = on.map((id) => { const o = k.doc.state.objects.get(id)!, t = shownTriangles(o); return new Probe(t.positions, t.normals, worldMatrix(k.doc.state, o)) }), over = (q: Vec3): number => q[2] - Math.max(...P.map((p) => p.cast([q[0], q[1], 3], [0, 0, -1])?.point[2] ?? -9))
    const gaps = (): number[] => [1, 1.4, 2.2].flatMap((t) => { const { o, e, W } = body(k, t); return ["pie.l", "pie.r"].flatMap((f) => { const d = soleAt(o.rig, e, e.index.get(f)!).map((q) => over(m4.point(W, q))); return [Math.min(...d), Math.min(...d.map(Math.abs))] }) })
    // Lo que se hace con anim.act ya va sobre lo que haya debajo
    const own = gaps()
    assert.ok(Math.max(...own.map(Math.abs)) < 0.008 && Math.max(...own) - Math.min(...own) < 0.003, `con anim.act, solo: ${JSON.stringify(own)}`)
    assert.equal(run(k, { op: "anim.plant", target: "ana", clip: "bailar", on }).results[0].already, true)
    // Una animación cualquiera puesta a sonar, no: para eso está
    run(k, { op: "anim.delete", target: "ana", all: true }, { op: "anim.play", target: "ana", clip: "bailar", start: 0, end: 4 })
    assert.ok(Math.max(...gaps().map(Math.abs)) > 0.03, "sin ello, un pie se hunde o se queda en el aire")
    const r = run(k, { op: "anim.plant", target: "ana", clip: "bailar", on }).results[0]
    assert.ok(Math.max(...gaps().map(Math.abs)) < 0.0025, JSON.stringify(gaps()))
    assert.ok(r.gap < 0.002 && r.sinks < 0.002, JSON.stringify(r))
  }
})

test("al alcanzar algo bajo o lejos, el peso sigue encima de los pies y lo que está a la altura de la cadera no dobla las rodillas", () => {
  const k = person()
  for (const [reach, knee] of [[[-0.2, -0.75, 0.8], 0.9], [[-0.2, -0.6, 0.05], 0.75], [[0, -0.35, 0.02], 0.75]] as const) {
    run(k, { op: "anim.pose", target: "ana", name: "coge", start: 0, duration: 1, bones: { "mano.r": { reach } } })
    const { o, e } = body(k, 1.2), w = weightOf(buildOf(o.rig), e)[1], toe = e.tail[e.index.get("pie.l")!][1]
    assert.ok(w > toe - 0.005, `el peso (${w}) no pasa de la punta (${toe})`)
    const a = v3.norm(v3.sub(e.tail[e.index.get("muslo.l")!], e.head[e.index.get("muslo.l")!]))
    if (knee > 0.8) assert.ok(a[2] < -knee, `el muslo, casi recto: ${a[2]}`)
  }
})

test("la mano se queda junto a la cadera mientras anda: el codo no cambia de lado con el balanceo", () => {
  const k = person({ op: "anim.gait", target: "ana", name: "andar" })
  for (const reach of [[-0.339, 0.021, 0.88], [-0.34, 0.021, 0.95], [-0.36, 0.05, 0.92], [-0.42, 0.04, 0.95]]) {
    const r = run(k, { op: "anim.pose", target: "ana", name: "gesto", start: 1, duration: 0.5, until: 2.6, bones: { "mano.r": { reach } } })
    assert.equal(r.warnings, undefined)
    for (const t of [1.5, 1.8, 2.1, 2.5]) assert.ok(v3.dist(tail(k, t, "mano.r"), reach as Vec3) < 0.004, `${reach} en ${t}: ${v3.dist(tail(k, t, "mano.r"), reach as Vec3)}`)
    const p = push(k, 0.8, 3.2)
    assert.ok(p.a < 170, `${reach}: ${JSON.stringify(p)}`)
  }
})

test("anim.act point señala con quien sea, y look mira a donde se dice", () => {
  const k = person({ op: "mesh.sphere", name: "farol", radius: 0.1, at: [-2.2, -2.2, 2] }), r = run(k, { op: "anim.act", target: "ana", do: "point", at: "farol" }).results[0], t = r.start + 1.5, arm = v3.norm(v3.sub(tail(k, t, "mano.r"), head(k, t, "brazo.r"))), to = v3.norm(v3.sub([-2.2, -2.2, 2], head(k, t, "brazo.r")))
  assert.equal(r.hand, "mano.r")
  assert.ok(v3.dot(arm, to) > 0.97, `el brazo, hacia el farol: ${v3.dot(arm, to)}`)
  assert.deepEqual(problems(k), [])
  assert.match(fails(k, { op: "anim.act", target: "ana", do: "point" }, "bad_params").message, /`at`/)
})
