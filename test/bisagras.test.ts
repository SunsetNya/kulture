// Cosas unidas que caen (bisagras, cadenas, cuerdas, pegadas que se rompen) y cosas en marcha que empujan: contra la fórmula donde la hay, y que
// nada se separe, se estire ni se mueva antes de que lo toquen.

import { after, test } from "node:test"
import assert from "./asegura.ts"
import { mkdirSync, mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Kulture } from "../src/engine.ts"
import { stateAtTime } from "../src/core/time.ts"
import { worldBox, worldMatrix } from "../src/core/doc.ts"
import { type Vec3, boxCenter, m4, v3 } from "../src/math/vec.ts"
import { box, icoSphere } from "../src/mesh/primitives.ts"
import { type Shape, shapeOf } from "../src/physics/shape.ts"
import { World } from "../src/physics/world.ts"

const engines: Kulture[] = [], root = mkdtempSync(join(tmpdir(), "kulture-"))
mkdirSync(join(root, "proyectos"), { recursive: true })
const fresh = (): any => { const k = new Kulture(root); engines.push(k); return k }
after(async () => { for (const k of engines) await k.close() })
const go = (k: any, ...ops: object[]): any => { const r = k.do({ ops }); assert.ok(r.ok, JSON.stringify(r.error)); return r }
const fails = (k: any, ...ops: object[]): any => { const r = k.do({ ops }); assert.ok(!r.ok, "tenía que fallar"); return r.error }
const near = (a: number, b: number, tol: number, what = ""): void => assert.ok(Math.abs(a - b) <= tol, `${what} ${a} no es ${b}`)
const at = (k: any, id: string, t: number): Vec3 => { const s = stateAtTime(k.doc.state, t); return boxCenter(worldBox(s, s.objects.get(id)!)) }
const block = (size: Vec3): Shape => shapeOf([{ mesh: box(size), world: m4.identity() }])!
const until = (w: World, t: number, each?: () => void): void => { while (w.time < t) { w.step(); each?.() } }

test("un péndulo tarda lo que dice la fórmula y no se despega de su bisagra", () => {
  const w = new World({ capacity: 1, film: true }), a = (10 * Math.PI) / 180, i = w.add({ shape: block([0.05, 0.05, 1]), at: [Math.sin(a) * 0.5, 0, -Math.cos(a) * 0.5], q: [0, -Math.sin(a / 2), 0, Math.cos(a / 2)] }), when: number[] = []
  w.joints.add({ a: i, b: -1, kind: "hinge", at: [0, 0, 0], axis: [0, 1, 0] })
  let last = w.X[0], off = 0, side = 0, was = 0
  until(w, 6, () => { const x = w.X[0]; if (last > 0 && x <= 0) when.push(was + ((w.time - was) * last) / (last - x)); last = x; was = w.time; off = Math.max(off, w.joints.error()); side = Math.max(side, Math.abs(w.X[1])) })
  near((when.at(-1)! - when[0]) / (when.length - 1), 2 * Math.PI * Math.sqrt(2 / (3 * 9.81)) * (1 + (a * a) / 16), 0.02, "periodo")
  assert.ok(off < 1e-5 && side < 1e-9, `se separa ${off}, se ladea ${side}`)
})

/** Diez eslabones en horizontal con una bola al final, sujetos por el otro extremo. */
const wrecker = (density: number): { w: World; ball: number } => {
  const w = new World({ capacity: 12, film: true }), link = block([0.2, 0.03, 0.03]), n = 10
  for (let k = 0; k < n; k++) w.joints.add({ a: w.add({ shape: link, at: [0.1 + k * 0.2, 0, 0] }), b: k - 1, kind: "ball", at: [k * 0.2, 0, 0], damp: 0.3 })
  const ball = w.add({ shape: shapeOf([{ mesh: icoSphere(0.3, 3), world: m4.identity() }])!, at: [2.3, 0, 0], density })
  w.joints.add({ a: ball, b: n - 1, kind: "ball", at: [2, 0, 0], damp: 0.3 })
  return { w, ball }
}
test("una cadena fina con una bola mil veces más pesada no se estira ni gana fuerza; ni con diez mil", () => {
  const { w, ball } = wrecker(2)
  assert.ok(w.lightness(0) / w.lightness(ball) > 1000)
  let off = 0, gain = 0, far = 0
  until(w, 2, () => { off = Math.max(off, w.joints.error()); const v = Math.hypot(...w.V.subarray(ball * 3, ball * 3 + 3)); gain = Math.max(gain, (v * v) / 2 + 9.81 * w.X[ball * 3 + 2]); far = Math.max(far, Math.hypot(w.X[ball * 3], w.X[ball * 3 + 1], w.X[ball * 3 + 2])) })
  assert.ok(off < 1e-3, `se separa ${off}`)
  near(far, 2.3, 0.01, "de lejos")
  assert.ok(gain < 0.05, `no saca velocidad de donde no hay: ${gain}`)
  const huge = wrecker(20).w
  until(huge, 0.7, () => (off = Math.max(off, huge.joints.error())))
  assert.ok(huge.lightness(0) / huge.lightness(10) > 10000 && off < 1e-3, `con diez mil se separa ${off}`)
  assert.ok(w.X[ball * 3] < -2, "llega al otro lado, casi a la misma altura")
})

test("lo pegado no cede; tirando más de lo que aguanta se rompe y entonces cae", () => {
  const beam = new World({ capacity: 6 })
  for (let k = 0; k < 6; k++) beam.joints.add({ a: beam.add({ shape: block([0.1, 0.05, 0.05]), at: [0.05 + k * 0.1, 0, 0] }), b: k - 1, kind: "weld", at: [k * 0.1, 0, 0] })
  until(beam, 1.5)
  assert.ok(Math.abs(beam.X[17]) < 1e-4, `la viga baja ${beam.X[17]}`)
  const k = fresh()
  go(k, { op: "mesh.box", name: "techo", size: [1, 1, 0.1], at: [0, 0, 2] }, { op: "mesh.box", name: "a", size: 0.2, at: [0, 0, 1.85] }, { op: "mesh.box", name: "b", size: 0.2, at: [0, 0, 1.65] })
  const joints = (breaks: number): object[] => [{ between: ["a", "techo"], type: "weld" }, { between: ["b", "a"], type: "weld", breaks }]
  const holds = go(k, { op: "object.drop", target: ["a", "b"], joints: joints(3), record: true, seconds: 2 }).results[0]
  assert.ok(!holds.broken && holds.pieces.every((p: any) => p.still), JSON.stringify(holds))
  const snaps = go(k, { op: "object.drop", target: ["a", "b"], joints: joints(0.5), record: true, seconds: 2 }).results[0]
  assert.equal(snaps.broken.length, 1)
  assert.match(snaps.broken[0].joint, /^b – a$/)
  near(at(k, "a", 3)[2], 1.85, 1e-3, "a"), near(at(k, "b", 3)[2], 0.1, 2e-3, "b")
})

test("una puerta gira por su bisagra hasta el tope, sin chocar con su marco, y empuja lo que encuentra", () => {
  const k = fresh()
  go(k, { op: "mesh.box", name: "marco", size: [0.1, 0.12, 2.1], at: [-0.44, 0, 1.05] }, { op: "mesh.box", name: "puerta", size: [0.8, 0.04, 2], at: [0, 0, 1.03] }, { op: "mesh.sphere", name: "pelota", radius: 0.1, at: [0.1, -0.45, 0.1] })
  const door = { between: ["puerta", "marco"], type: "hinge", at: "left", axis: "z", limits: [-90, 0] }
  const r = go(k, { op: "object.drop", target: "puerta", joints: [door], against: ["marco"], spin: [0, 0, -200], record: true }).results[0], turn = (t: number): number => { const s = stateAtTime(k.doc.state, t), m = worldMatrix(s, s.objects.get("puerta")!); return (Math.atan2(m[1], m[0]) * 180) / Math.PI }
  assert.equal(r.joints, 1)
  let most = 0
  for (let t = 0; t < r.end; t += 0.02) { const s = stateAtTime(k.doc.state, t), hinge = m4.point(worldMatrix(s, s.objects.get("puerta")!), [-0.4, 0, 0]); near(v3.dist(hinge, [-0.4, 0, 1.03]), 0, 2e-3, `la bisagra en ${t}`); most = Math.min(most, turn(t)) }
  near(most, -90, 0.5, "tope")
  // Hacia el otro lado no se abre
  go(k, { op: "object.drop", target: "puerta", joints: [door], against: ["marco"], spin: [0, 0, 100], record: true })
  for (let t = 0; t < 1; t += 0.05) assert.ok(turn(t) < 0.5, `${turn(t)}° en ${t}`)
  // La pelota espera quieta y luego sale
  go(k, { op: "object.drop", target: ["puerta", "pelota"], joints: [door], spin: { puerta: [0, 0, -200] }, record: true })
  let hit = 0
  while (hit < 3 && v3.dist(at(k, "pelota", hit), [0.1, -0.45, 0.1]) < 2e-3) hit += 0.01
  assert.ok(hit > 0.15 && hit < 0.6, `le da a los ${hit} s`)
  assert.ok(turn(hit) < -15 && at(k, "pelota", 3)[0] < 0.05, `puerta a ${turn(hit)}, pelota en ${at(k, "pelota", 3)}`)
})

test("una cuerda no da más de sí, y floja no tira", () => {
  const k = fresh()
  go(k, { op: "mesh.sphere", name: "bola", radius: 0.1, at: [0.6, 0, 2] })
  go(k, { op: "object.drop", target: "bola", joints: [{ between: ["bola", null], type: "rope", at: [0.6, 0, 2.1], to: [0, 0, 2.1], length: 1 }], record: true, seconds: 3 })
  // Mientras está floja, cae a plomo
  near(at(k, "bola", 0.3)[0], 0.6, 2e-3, "a plomo"), near(at(k, "bola", 0.3)[2], 2 - 4.905 * 0.09, 0.01, "libre")
  for (let t = 0; t < 3; t += 0.03) { const s = stateAtTime(k.doc.state, t), top = m4.point(worldMatrix(s, s.objects.get("bola")!), [0, 0, 0.1]); assert.ok(v3.dist(top, [0, 0, 2.1]) < 1.004, `${t}: ${v3.dist(top, [0, 0, 2.1])}`) }
})

test("lo que se mueve por su cuenta empuja: una pala, y a donde llega resbalando", () => {
  const k = fresh()
  go(k, { op: "mesh.box", name: "pala", size: [0.05, 0.5, 0.3], at: [0, 0, 0.16] }, { op: "mesh.box", name: "caja", size: 0.2, at: [0.4, 0, 0.1] }, { op: "anim.tween", target: "pala", move: [1, 0, 0], start: 0.5, duration: 1, ease: "linear" })
  const r = go(k, { op: "object.drop", target: "caja", record: true, start: 0 })
  assert.deepEqual([r.results[0].pushedBy, r.warnings], [["pala"], undefined])
  near(at(k, "caja", 0.7)[0], 0.4, 1e-3, "aún no ha llegado")
  near(at(k, "caja", 1.4)[0], 0.9 + 0.125, 0.012, "la lleva delante")
  // Sale a 1 m/s y la frena el rozamiento: v² / 2μg
  near(at(k, "caja", 4)[0], 1.125 + 1 / (2 * 0.5 * 9.81), 0.02, "acaba")
  near(at(k, "caja", 4)[2], 0.1, 1e-3)
  // Aunque tarde en llegar y todo lleve un rato quieto
  go(k, { op: "anim.tween", target: "pala", name: "tarde", move: [1, 0, 0], start: 7, duration: 1, ease: "linear" }, { op: "anim.delete", target: "pala", move: "mover" }, { op: "object.drop", target: "caja", record: true, start: 0, seconds: 10 })
  near(at(k, "caja", 6.9)[0], 0.4, 1e-3), near(at(k, "caja", 12)[0], 1.125 + 1 / (2 * 0.5 * 9.81), 0.02, "tarde")
})

test("una torre que ya dormía se derrumba al golpearla, y lo denso empuja más", () => {
  const k = fresh(), tower = [0, 1, 2, 3, 4].map((i) => ({ op: "mesh.box", name: `c${i}`, size: 0.2, at: [0, 0, 0.1 + i * 0.2] })), names = tower.map((x) => x.name)
  go(k, ...tower, { op: "mesh.sphere", name: "bola", radius: 0.12, at: [-6, 0, 1.6] })
  const shot = (density: number): number => { go(k, { op: "object.drop", target: [...names, "bola"], push: { bola: [6, 0, 2.6] }, density: { bola: density }, record: true, seconds: 5 }); return names.filter((n) => Math.abs(at(k, n, 20)[2] - at(k, n, 0)[2]) > 0.05).length }
  const heavy = shot(8)
  near(at(k, "c2", 0.7)[0], 0, 2e-3, "hasta el golpe, quieta")
  assert.ok(heavy >= 3, `caen ${heavy}`)
  assert.ok(shot(0.02) < heavy, "una de aire no")
})

test("un personaje que anda le da una patada a la pelota, con el pie", () => {
  const k = fresh(), limb = (name: string, parent: string | null, head: Vec3, tail: Vec3): object => ({ name, parent, head, tail })
  go(k, { op: "mesh.box", name: "bota", size: [0.1, 0.3, 0.1], at: [0, -0.05, 0.06] }, { op: "mesh.box", name: "muslo", size: [0.1, 0.1, 0.8], at: [0, 0, 0.55] },
    { op: "rig.create", name: "pata", bones: [limb("pierna", null, [0, 0, 1], [0, 0, 0.12]), limb("pie", "pierna", [0, 0, 0.12], [0, -0.2, 0.05])] },
    { op: "rig.bind", target: "bota", rig: "pata", bone: "pie" }, { op: "rig.bind", target: "muslo", rig: "pata", bone: "pierna" }, { op: "mesh.sphere", name: "balon", radius: 0.11, at: [0, -0.5, 0.11] },
    { op: "anim.pose", target: "pata", bones: { pierna: { rotate: [-50, 0, 0] } }, start: 0.5, duration: 0.3, ease: "linear" })
  const r = go(k, { op: "object.drop", target: "balon", record: true, start: 0 }).results[0]
  assert.deepEqual(r.pushedBy, ["bota"])
  near(at(k, "balon", 0.5)[1], -0.5, 1e-3)
  assert.ok(at(k, "balon", 1)[1] < -1, `${at(k, "balon", 1)}`)
})

test("en cadena, y lo que no tiene sentido se dice con su arreglo", () => {
  const k = fresh(), ids = [0, 1, 2, 3].map((i) => `e${i}`)
  go(k, ...ids.map((name, i) => ({ op: "mesh.capsule", name, radius: 0.02, height: 0.2, at: [0, 0, 2 - i * 0.18] })))
  const r = go(k, { op: "object.drop", target: ids, joints: ["chain", { between: ["e0", null], type: "ball", at: "top" }], push: { e3: [1, 0, 0] }, record: true, seconds: 3 }).results[0]
  assert.equal(r.joints, 4)
  for (let t = 0; t < 3; t += 0.1) for (let i = 1; i < 4; i++) near(v3.dist(at(k, ids[i], t), at(k, ids[i - 1], t)), 0.17, 0.025, `${t} ${i}`)
  assert.ok(Math.abs(at(k, "e3", 0.3)[0]) > 0.05)
  const drop = (joints: unknown, more: object = {}): any => fails(k, { op: "object.drop", target: ids, joints, ...more })
  assert.match(drop([{ between: ["techo", "e0"] }]).message, /tiene que ser algo de lo que cae/)
  assert.match(drop([{ between: ["e0", "techo"] }]).message, /No existe "techo"/)
  assert.match(drop([{ between: ["e0", null], type: "bisagra" }]).hint, /hinge, ball/)
  assert.match(drop([{ between: ["e0", null], type: "rope" }]).message, /de dónde cuelga/)
  assert.match(drop([{ between: ["e0", null], limits: [20, 90] }]).message, /grados que puede girar/)
  assert.match(drop([{ between: ["e0", null], eje: "x" }]).message, /desconocido "eje"/)
  assert.match(drop(undefined, { push: { nadie: [1, 0, 0] } }).message, /"nadie" no es de lo que cae/)
  assert.match(drop(undefined, { density: { e0: -1 } }).message, /de 0\.001 a 1000/)
})
