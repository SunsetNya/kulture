// La línea de tiempo de la escena: lo que se mueve, gira, sigue un camino o va en la mano de alguien, comparado con fórmulas; que
// siga siendo lo mismo al recolocar, colgar, copiar, guardar y abrir; y que mirarlo, renderizarlo y preguntar por ello diga la verdad.

import { test, after } from "node:test"
import assert from "./asegura.ts"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Kulture } from "../src/engine.ts"
import { type State, isShown, worldBox, worldMatrix } from "../src/core/doc.ts"
import { stateAtTime, timeLength } from "../src/core/time.ts"
import { walkOf } from "../src/core/motion.ts"
import { eyeOf, onImage } from "../src/core/eye.ts"
import { Desk } from "../src/side/desk.ts"
import { surfaceDistance } from "../src/query/contact.ts"
import { evalPose } from "../src/rig/rig.ts"
import { type Mat4, type Vec3, boxCenter, m4, v3 } from "../src/math/vec.ts"
import { readImage } from "../src/io/image.ts"

const engines: Kulture[] = []
const fresh = () => {
  const k = new Kulture(mkdtempSync(join(tmpdir(), "kulture-")))
  engines.push(k)
  return k
}
after(async () => {
  for (const k of engines) await k.close()
})
const run = (k: Kulture, ...ops: object[]) => {
  const r = k.do({ ops } as any) as any
  assert.ok(r.ok, JSON.stringify(r.error))
  return r
}
const fails = (k: Kulture, op: object, code: string, path?: string) => {
  const r = k.do({ ops: [op] } as any) as any
  assert.equal(r.ok, false, `debería fallar: ${JSON.stringify(op)}`)
  assert.equal(r.error.code, code, r.error.message)
  if (path) assert.equal(r.error.path, path, r.error.message)
  assert.ok(r.error.message.length > 10)
  return r.error
}
const near = (a: number, b: number, eps: number, what = "") => assert.ok(Math.abs(a - b) <= eps, `${what} ${a} ≠ ${b} (±${eps})`)
const close = (a: readonly number[], b: readonly number[], eps: number, what = "") => a.forEach((x, i) => near(x, b[i], eps, `${what}[${i}] de ${JSON.stringify(a)} y ${JSON.stringify(b)}:`))
const at = (k: Kulture, t: number): State => stateAtTime(k.doc.state, t)
const world = (s: State, id: string): Mat4 => worldMatrix(s, s.objects.get(id)!)
const spot = (s: State, id: string): Vec3 => m4.point(world(s, id), [0, 0, 0])
const box = (s: State, id: string) => worldBox(s, s.objects.get(id)!)
const smooth = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x))
const many = (a: number, b: number, n: number) => Array.from({ length: n + 1 }, (_, i) => a + ((b - a) * i) / n)
const moves = (k: Kulture, id: string) => k.doc.state.objects.get(id)!.motion!.moves!

// ------------------------------------------------------------------ de aquí a allí

test("una puerta gira sobre su bisagra los grados que se digan, y la escena de partida no cambia", () => {
  const k = fresh()
  run(k, { op: "mesh.box", name: "puerta", size: [0.9, 0.04, 2], at: [0, 0, 1] })
  const r = run(k, { op: "anim.tween", target: "puerta", turn: 100, pivot: "left", start: 0.5, end: 1.6 }).results[0]
  assert.equal(r.name, "girar")
  for (const t of [0, 0.5, 0.8, 1.05, 1.3, 1.6, 9]) {
    const a = (100 * smooth((t - 0.5) / 1.1) * Math.PI) / 180
    close(spot(at(k, t), "puerta"), [-0.45 + 0.45 * Math.cos(a), 0.45 * Math.sin(a), 1], 1e-9, `t ${t}`)
  }
  close(r.ends.position, [-0.45 + 0.45 * Math.cos((100 * Math.PI) / 180), 0.45 * Math.sin((100 * Math.PI) / 180), 1], 1e-3, "lo que contesta")
  assert.deepEqual(k.doc.state.objects.get("puerta")!.t, [0, 0, 1])
  assert.equal(timeLength(k.doc.state), 1.6)
  // Lo que no se mueve es el mismo objeto, y un instante igual, el mismo
  run(k, { op: "mesh.box", name: "suelo", size: [4, 4, 0.1], at: [0, 0, -0.05] })
  assert.equal(at(k, 1).objects.get("suelo"), k.doc.state.objects.get("suelo"))
  assert.equal(at(k, 1.7).objects.get("puerta"), at(k, 5).objects.get("puerta"))
  assert.equal(at(k, 0.3), k.doc.state, "antes de que empiece nada, la escena es la misma")
})

test("vueltas enteras, repetir, ir y volver, sin fin y del revés", () => {
  const k = fresh()
  for (const name of ["a", "b", "c", "d", "e"]) run(k, { op: "mesh.box", name, size: [1, 0.2, 0.2] })
  run(k,
    { op: "anim.tween", target: "a", turn: 720, ease: "linear", duration: 2 },
    { op: "anim.tween", target: "b", move: [1, 0, 0], repeat: 3, ease: "linear", duration: 3 },
    { op: "anim.tween", target: "c", move: [0, 0, 2], back: true, ease: "linear", duration: 2 },
    { op: "anim.tween", target: "d", turn: 90, loop: true, ease: "linear", duration: 0.5 },
    { op: "anim.tween", target: "e", move: [0, 3, 0], arrive: true, start: 1, end: 2, ease: "linear" })
  const angle = (t: number, id: string) => { const m = world(at(k, t), id); return (Math.atan2(m[1], m[0]) * 180) / Math.PI }
  near(angle(0.125, "a"), 45, 1e-9, "720° en 2 s")
  near(Math.abs(angle(0.5, "a")), 180, 1e-9)
  near(angle(2, "a"), 0, 1e-9)
  for (const t of [0.5, 1.25, 2.9, 3, 7]) near(spot(at(k, t), "b")[0], Math.min(3, t), 1e-9, `b en ${t}`)
  for (const [t, z] of [[0.5, 1], [1, 2], [1.75, 0.5], [2, 0], [5, 0]]) near(spot(at(k, t), "c")[2], z, 1e-9, `c en ${t}`)
  near(angle(1.25, "d"), -135, 1e-9, "225° es lo mismo que −135°")
  for (const [t, y] of [[0, 3], [1, 3], [1.5, 1.5], [2, 0], [4, 0]]) near(spot(at(k, t), "e")[1], y, 1e-9, `e en ${t}`)
})

test("los ritmos empiezan y acaban en su sitio; botar no se pasa y el muelle sí", () => {
  const k = fresh(), names = ["smooth", "linear", "in", "out", "bounce", "spring", "step"], over: Record<string, number> = {}
  for (const ease of names) run(k, { op: "mesh.box", name: ease, size: [0.1, 0.1, 0.1] }, { op: "anim.tween", target: ease, move: [1, 0, 0], ease, start: 1, end: 2 })
  for (const ease of names) {
    const x = (t: number) => spot(at(k, t), ease)[0], all = many(1, 2, 200).map(x)
    assert.equal(x(1), 0)
    assert.equal(x(2), 1)
    over[ease] = Math.max(...all)
    if (ease !== "step") for (let i = 1; i < all.length; i++) assert.ok(Math.abs(all[i] - all[i - 1]) < 0.06, `${ease} da un salto en ${i}`)
  }
  assert.ok(over.spring > 1.05 && over.spring < 1.5, `muelle ${over.spring}`)
  for (const ease of names) if (ease !== "spring") assert.ok(over[ease] <= 1 + 1e-12, ease)
  assert.equal(spot(at(k, 1.999), "step")[0], 0)
  near(spot(at(k, 1.5), "in")[0], 0.25, 1e-12)
  near(spot(at(k, 1.5), "out")[0], 0.75, 1e-12)
})

test("llegar encima de algo sin atravesarlo: se levanta lo justo, y con lift 0 va recto", () => {
  const k = fresh()
  run(k, { op: "mesh.box", name: "mesa", size: [1, 0.6, 0.75], at: [2, 0, 0.375] }, { op: "mesh.cylinder", name: "taza", radius: 0.05, height: 0.1, at: [0.6, 0, 0.05] }, { op: "mesh.box", name: "bola", size: [0.1, 0.1, 0.1], at: [0, 2, 0.05] })
  const r = run(k, { op: "anim.tween", target: "taza", on: "mesa", start: 1, end: 2 }).results[0]
  assert.ok(r.lift > 0.1 && r.lift < 2, `lift ${r.lift}`)
  const touches = (t: number) => { const s = at(k, t); return surfaceDistance(s, s.objects.get("taza")!, s.objects.get("mesa")!, 1e-6)?.distance === 0 && box(s, "taza").min[2] < 0.7495 }
  for (const t of many(1, 2, 60)) assert.ok(!touches(t), `en ${t} atraviesa la mesa`)
  close(box(at(k, 2), "taza").min, [1.95, -0.05, 0.75], 1e-9, "acaba encima")
  run(k, { op: "anim.tween", target: "taza", name: "mover", on: { object: "mesa" }, start: 1, end: 2, lift: 0 })
  assert.equal(moves(k, "taza").length, 1, "el mismo nombre lo sustituye")
  assert.ok(many(1, 2, 60).some(touches), "recto, la atraviesa")
  // Un salto: una parábola justa
  run(k, { op: "anim.tween", target: "bola", move: [2, 0, 0], lift: 0.5, ease: "linear", repeat: 2, duration: 2 })
  for (const t of many(0, 2, 20)) close(spot(at(k, t), "bola"), [2 * t, 2, 0.05 + 2 * (t % 1) * (1 - (t % 1))], 1e-9, `salto en ${t}`)
})

test("a un punto, con el ancla que se diga, aunque también gire y crezca", () => {
  const k = fresh()
  run(k, { op: "mesh.box", name: "caja", size: [1, 2, 0.4], at: [0, 0, 0.2] })
  const r = run(k, { op: "anim.tween", target: "caja", to: [3, 1, 0], anchor: "bottom", turn: 90, scale: 2, duration: 1 }).results[0], b = box(at(k, 1), "caja")
  close(b.min, [1, 0, 0], 1e-9)
  close(b.max, [5, 2, 0.8], 1e-9)
  close(r.ends.min, [1, 0, 0], 1e-3)
  // Lo mismo que habría hecho object.transform: girar y crecer sobre su origen
  const j = fresh()
  run(j, { op: "mesh.box", name: "caja", size: [1, 2, 0.4], at: [0, 0, 0.2] }, { op: "object.transform", target: "caja", rotate: [0, 40, 10], scale: [1, 2, 1], move: [1, 0, 0] })
  run(k, { op: "anim.tween", target: "caja", name: "mover", move: [0, 0, 0.001] })
  const l = fresh()
  run(l, { op: "mesh.box", name: "caja", size: [1, 2, 0.4], at: [0, 0, 0.2] }, { op: "anim.tween", target: "caja", rotate: [0, 40, 10], scale: [1, 2, 1], move: [1, 0, 0] })
  close(world(at(l, 1), "caja"), world(j.doc.state, "caja"), 1e-9, "como object.transform")
})

test("crecer desde el suelo no despega la base", () => {
  const k = fresh()
  run(k, { op: "mesh.cylinder", name: "tallo", radius: 0.05, height: 1, at: [1, 1, 0.5] }, { op: "anim.tween", target: "tallo", scale: [1, 1, 3], pivot: "bottom", duration: 2 })
  for (const t of [0, 0.7, 1.3, 2]) {
    const b = box(at(k, t), "tallo")
    near(b.min[2], 0, 1e-9)
    near(b.max[2], 1 + 2 * smooth(t / 2), 1e-9)
  }
})

test("una cámara que se mueve sigue mirando a lo suyo; con lookAt null no gira, y con un objeto lo persigue", () => {
  const k = fresh()
  run(k, { op: "mesh.sphere", name: "pelota", radius: 0.2, at: [0, 0, 1] }, { op: "camera.create", name: "fija", at: [0, -5, 1.6], lookAt: [0, 0, 1] }, { op: "camera.create", name: "travelling", at: [0, -5, 1.6], lookAt: [0, 0, 1] }, { op: "camera.create", name: "sigue", at: [0, -5, 1.6], lookAt: [0, 0, 1] })
  run(k,
    { op: "anim.tween", target: "pelota", move: [3, 1, 0.5], duration: 2, ease: "linear" },
    { op: "anim.tween", target: "fija", to: [3, -4, 2.5], duration: 2 },
    { op: "anim.tween", target: "travelling", move: [3, 0, 0], lookAt: null, duration: 2 },
    { op: "anim.tween", target: "sigue", lookAt: "pelota", duration: 0.5 })
  const seen = (t: number, id: string, p: Vec3) => { const s = at(k, t); return onImage(eyeOf(s, s.objects.get(id)!, 1), p) }
  for (const t of [0, 0.4, 1, 1.7, 2, 3]) {
    close(seen(t, "fija", [0, 0, 1]).slice(0, 2), [0.5, 0.5], 1e-9, `fija ${t}`)
    const w = world(at(k, t), "travelling"), w0 = world(k.doc.state, "travelling")
    close(w.slice(0, 12), w0.slice(0, 12), 1e-12, "sin girar")
  }
  for (const t of [0.5, 0.9, 1.6, 2, 4]) close(seen(t, "sigue", spot(at(k, t), "pelota")).slice(0, 2), [0.5, 0.5], 1e-9, `sigue ${t}`)
  // Por el camino barre el ángulo que los separa: a mitad, le queda la mitad
  const eye: Vec3 = [0, -5, 1.6], angle = (a: Vec3, b: Vec3) => Math.acos(Math.min(1, v3.dot(v3.norm(a), v3.norm(b)))), ball = v3.sub(spot(at(k, 0.25), "pelota"), eye)
  near(angle(m4.dir(world(at(k, 0.25), "sigue"), [0, 0, -1]), ball), angle(v3.sub([0, 0, 1], eye), ball) / 2, 1e-9)
  // Sin seguir a nada también se puede inclinar
  run(k, { op: "camera.create", name: "tumbada", at: [0, -5, 1], lookAt: [0, 0, 1] }, { op: "anim.tween", target: "tumbada", move: [2, 0, 0], roll: 30, lookAt: null, duration: 1 })
  const w = world(at(k, 1), "tumbada")
  close(m4.dir(w, [0, 0, -1]), [0, 1, 0], 1e-9)
  near(Math.abs(m4.dir(w, [1, 0, 0])[2]), 0.5, 1e-9, "treinta grados")
})

test("una órbita, también por encima: la distancia no cambia, mira siempre al centro y no se da la vuelta", () => {
  const k = fresh()
  run(k, { op: "mesh.box", name: "estatua", size: [1, 1, 2], at: [1, 1, 1] }, { op: "camera.create", name: "orbita", at: [1, -5, 1], lookAt: [1, 1, 1] }, { op: "camera.create", name: "arco", at: [1, -5, 1], lookAt: [1, 1, 1] })
  run(k, { op: "anim.tween", target: "orbita", turn: 360, pivot: "estatua", duration: 4, ease: "linear" }, { op: "anim.tween", target: "arco", turn: -170, axis: "x", pivot: "estatua", duration: 4, ease: "linear" })
  for (const id of ["orbita", "arco"]) {
    let up: Vec3 | null = null
    for (const t of many(0, 4, 80)) {
      const s = at(k, t), e = eyeOf(s, s.objects.get(id)!, 1)
      near(v3.dist(e.eye, [1, 1, 1]), 6, 1e-9, `${id} distancia en ${t}`)
      close(onImage(e, [1, 1, 1]).slice(0, 2), [0.5, 0.5], 1e-9, `${id} ${t}`)
      if (up) assert.ok(v3.dot(up, e.up) > 0.98, `${id}: se da la vuelta en ${t}`)
      up = e.up
    }
  }
  const e = eyeOf(at(k, 1), at(k, 1).objects.get("orbita")!, 1)
  close(e.eye, [7, 1, 1], 1e-9, "un cuarto de vuelta, al contrario de las agujas del reloj")
})

test("aparecer y desaparecer, luces, lentes, foco y humo", () => {
  const k = fresh()
  run(k, { op: "mesh.box", name: "caja", size: [1, 1, 1] }, { op: "mesh.sphere", name: "tapa", radius: 0.2, at: [0, 0, 2], parent: "caja" }, { op: "light.create", name: "luz", type: "area", at: [0, -3, 3], power: 100, color: "#ff0000" }, { op: "camera.create", name: "ojo", at: [0, -5, 1], lookAt: "caja", lens: 35, fstop: 2 }, { op: "volume.create", name: "humo", look: "smoke" })
  run(k,
    { op: "anim.tween", target: "caja", visible: true, start: 1 }, { op: "anim.tween", target: "caja", visible: false, start: 3, end: 4 },
    { op: "anim.tween", target: "luz", power: 0, color: "#0000ff", start: 0, end: 1, ease: "linear" },
    { op: "anim.tween", target: "ojo", lens: 85, fstop: 8, focus: "tapa", duration: 1, ease: "linear" },
    { op: "anim.tween", target: "humo", opacity: 0, duration: 1, ease: "linear" })
  const shown = (t: number, id: string) => isShown(at(k, t), at(k, t).objects.get(id)!)
  for (const id of ["caja", "tapa"]) assert.deepEqual([0, 0.99, 1.01, 2, 3.5, 4, 9].map((t) => shown(t, id)), [false, false, true, true, true, false, false], id)
  const light = at(k, 0.5).objects.get("luz")!.light!
  assert.equal(light.power, 50)
  assert.equal(light.color, "#bc00bc", "los colores se mezclan en luz, no en el número")
  const cam = at(k, 0.5).objects.get("ojo")!.camera!
  assert.equal(cam.lens, 60)
  near(cam.fstop!, 1 / ((1 / 2 + 1 / 8) / 2), 1e-12, "la apertura, por lo que se abre")
  assert.equal(at(k, 1).objects.get("ojo")!.camera!.focus, "tapa")
  close(at(k, 0.5).objects.get("ojo")!.camera!.focus as Vec3, [0, 0, 1], 1e-9, "a mitad de camino entre el centro de la caja, a donde miraba, y la tapa")
  near(at(k, 0.5).objects.get("humo")!.volume!.opacity, k.doc.state.objects.get("humo")!.volume!.opacity / 2, 1e-12)
})

test("un material se enciende: solo él cambia, y dos instantes iguales comparten la versión", () => {
  const k = fresh()
  run(k, { op: "material.create", name: "pantalla", color: "#101010", emissive: "#ffffff", emissiveStrength: 0 }, { op: "material.create", name: "otro" }, { op: "mesh.box", name: "tele", size: [1, 0.1, 0.6], material: "pantalla" })
  const r = run(k, { op: "anim.tween", material: "pantalla", emissiveStrength: 6, start: 1, duration: 0.5, ease: "linear" }).results[0]
  assert.deepEqual(r.usedBy, ["tele"])
  const m = (t: number) => at(k, t).materials.get("pantalla")!
  assert.deepEqual([0, 1, 1.25, 1.5, 9].map((t) => m(t).emissiveStrength), [0, 0, 3, 6, 6])
  assert.equal(m(1.5).rev, m(9).rev)
  assert.notEqual(m(1.25).rev, m(1.5).rev)
  assert.equal(at(k, 1.25).materials.get("otro"), k.doc.state.materials.get("otro"))
  run(k, { op: "material.update", id: "pantalla", color: "#ffffff" })
  assert.equal(m(1.25).emissiveStrength, 3, "cambiar el material no le quita el movimiento")
  run(k, { op: "anim.delete", material: "pantalla", move: "cambiar" })
  assert.equal(timeLength(k.doc.state), 0)
})

test("recolocar, colgar, estirar, reflejar y copiar: el movimiento sigue a su objeto", () => {
  const k = fresh()
  run(k,
    { op: "mesh.box", name: "puerta", size: [1, 0.1, 2], at: [2, 1, 1] }, { op: "anim.tween", target: "puerta", turn: 80, pivot: "left", duration: 1 }, { op: "anim.tween", target: "puerta", move: [0, 0, 0.5], lift: 0.2, start: 1, end: 2 },
    { op: "anim.path", target: "puerta", path: [[4, 1, 0.5], [4, 4, 0.5], [0, 4, 0.5]], start: 2, end: 4 }, { op: "anim.tween", target: "puerta", to: [0, 0, 3], start: 4, end: 5 }, { op: "anim.tween", target: "puerta", lookAt: [3, -2, 0], start: 5, end: 6 })
  const times = many(0, 6, 30), before = times.map((t) => world(at(k, t), "puerta"))
  // Colgarla de algo girado, encogido y movido: en el mundo hace exactamente lo mismo
  run(k, { op: "object.empty", name: "grupo", at: [1, -2, 0.3] }, { op: "object.transform", target: "grupo", rotate: [20, 30, 40], scale: 0.5 }, { op: "object.parent", target: "puerta", parent: "grupo" })
  times.forEach((t, i) => close(world(at(k, t), "puerta"), before[i], 1e-9, `colgada, en ${t}`))
  // Mover el grupo la lleva entera
  run(k, { op: "object.transform", target: "grupo", move: [10, 0, 0] })
  times.forEach((t, i) => close(spot(at(k, t), "puerta"), v3.add([before[i][12], before[i][13], before[i][14]], [10, 0, 0]), 1e-9, `con el grupo, en ${t}`))
  run(k, { op: "object.transform", target: "grupo", move: [-10, 0, 0] }, { op: "object.parent", target: "puerta", parent: null })
  // Meter el giro y la escala en la malla: los vértices del mundo no se mueven
  const corner = (t: number) => { const b = box(at(k, t), "puerta"); return [...b.min, ...b.max] }, corners = times.map(corner)
  run(k, { op: "object.apply", target: "puerta" })
  times.forEach((t, i) => close(corner(t), corners[i], 1e-9, `aplicada, en ${t}`))
  // La copia reflejada hace lo reflejado
  run(k, { op: "object.duplicate", target: "puerta", name: "gemela", mirror: "x" })
  times.forEach((t, i) => close(((b) => [-b.max[0], b.min[1], b.min[2], -b.min[0], b.max[1], b.max[2]])(box(at(k, t), "gemela")), corners[i], 1e-9, `reflejada, en ${t}`))
})

test("aplicar, unir o reflejar aquello a lo que se mira no cambia la mirada, y unir se mueve como la primera", () => {
  const k = fresh(), times = many(0, 2, 10), gaze = (t: number, id: string) => m4.dir(world(at(k, t), id), [0, -1, 0])
  run(k, { op: "object.empty", name: "par" }, { op: "mesh.box", name: "blanco", size: [0.2, 0.4, 0.2], at: [3, 1, 2], parent: "par" }, { op: "object.transform", target: "blanco", rotate: [10, 20, 30], scale: [2, 1, 1] }, { op: "mesh.box", name: "cabeza", size: [0.3, 0.3, 0.3], at: [0, 0, 1], parent: "par" },
    { op: "anim.tween", target: "blanco", move: [-1, -4, 0], duration: 2 }, { op: "anim.tween", target: "cabeza", lookAt: { object: "blanco", at: "top" }, duration: 0.1 })
  const was = times.map((t) => gaze(t, "cabeza"))
  run(k, { op: "object.apply", target: "blanco" })
  times.forEach((t, i) => close(gaze(t, "cabeza"), was[i], 1e-9, `aplicado, en ${t}`))
  run(k, { op: "object.duplicate", target: "par", name: "otro", mirror: "x" })
  const twin = [...k.doc.state.objects.values()].find((o) => o.id.startsWith("cabeza") && o.id !== "cabeza")!.id
  times.forEach((t, i) => close(gaze(t, twin), [-was[i][0], was[i][1], was[i][2]], 1e-9, `reflejado, en ${t}`))
  // Al unir, el resultado se mueve como la primera, con su bisagra, y quien miraba a la otra pieza la sigue mirando en él
  run(k, { op: "mesh.box", name: "hoja", size: [1, 0.1, 2], at: [5, 5, 1] }, { op: "mesh.sphere", name: "pomo", radius: 0.05, at: [5.4, 4.9, 1] }, { op: "anim.tween", target: "hoja", turn: 90, pivot: "left", duration: 2 }, { op: "mesh.box", name: "ojo", size: [0.1, 0.1, 0.1], at: [0, 0, 5] }, { op: "anim.tween", target: "ojo", lookAt: "pomo", duration: 0 })
  const door = times.map((t) => box(at(k, t), "hoja")), eye = gaze(0, "ojo")
  run(k, { op: "object.join", target: ["hoja", "pomo"], name: "puerta" })
  times.forEach((t, i) => near(box(at(k, t), "puerta").max[2], door[i].max[2], 1e-9))
  close(box(at(k, 2), "puerta").min.slice(1), [door[10].min[1], door[10].min[2]], 1e-6, "gira sobre la misma bisagra")
  close(gaze(0, "ojo"), eye, 1e-9, "sigue mirando al pomo")
})

// ------------------------------------------------------------------ caminos

test("por un camino a velocidad constante, con el frente por delante y a la hora que dice", () => {
  const k = fresh()
  run(k, { op: "mesh.box", name: "coche", size: [0.4, 0.8, 0.3], at: [0, 0, 0.15] })
  const r = run(k, { op: "anim.path", target: "coche", path: [[3, 0, 0], [3, 4, 0]], speed: 2, curve: 0, start: 1 }).results[0]
  near(r.length, 7, 1e-9)
  near(r.end, 4.5, 1e-9)
  assert.deepEqual(r.passes, [1, 2.5, 4.5])
  for (const t of many(1, 4.5, 35)) {
    const s = 2 * (t - 1)
    close(spot(at(k, t), "coche"), s < 3 ? [s, 0, 0.15] : [3, s - 3, 0.15], 1e-9, `en ${t}`)
  }
  const front = (t: number) => m4.dir(world(at(k, t), "coche"), [0, -1, 0])
  close(front(1), [0, -1, 0], 1e-9, "sale como estaba")
  close(front(1.8), [1, 0, 0], 1e-9, "por el primer tramo")
  close(front(3), [0, 1, 0], 1e-9, "por el segundo")
  // En una curva también: lo que avanza entre dos instantes, medido por el camino, es siempre lo mismo
  run(k, { op: "mesh.sphere", name: "pez", radius: 0.1, at: [0, 0, 1] }, { op: "anim.path", target: "pez", path: [[2, 1, 1.5], [3, 3, 0.5], [0, 4, 1]], duration: 5, climb: true, anchor: "center" })
  const P = many(0, 5, 2000).map((t) => spot(at(k, t), "pez")), d = P.slice(1).map((p, i) => v3.dist(p, P[i]))
  assert.ok(Math.max(...d) / Math.min(...d) < 1.01, `velocidad entre ${Math.min(...d)} y ${Math.max(...d)}`)
  const s = at(k, 2.5), nose = m4.dir(world(s, "pez"), [0, -1, 0]), way = v3.norm(v3.sub(P[1001], P[999]))
  assert.ok(v3.dot(v3.norm(nose), way) > 0.99, "con climb mira hacia donde va, también en la cuesta")
})

test("un tren da vueltas: los vagones van por el mismo camino, separados lo que se dijo", () => {
  const k = fresh(), cars = ["loco", "v1", "v2"]
  for (const [i, name] of cars.entries()) run(k, { op: "mesh.box", name, size: [0.4, 0.9, 0.4], at: [0, -i, 0.2] })
  const r = run(k, { op: "anim.path", target: cars, path: [[0, 0, 0], [5, 0, 0], [5, 5, 0], [0, 5, 0]], closed: true, loop: true, gap: 1.2, speed: 2 }).results[0], w = walkOf(moves(k, "loco")[0]), long = w.length
  near(r.objects[0].length, long, 1e-3)
  assert.ok(long > 16 && long < 24, `una curva redondeada por los cuatro puntos: ${long}`)
  for (const t of [0, 1.7, 6, 13.3, 40]) {
    const now = cars.map((id) => spot(at(k, t), id)), far = ((2 * t) % long + long) % long
    // Por el camino va lo que se apoya: las ruedas, 20 cm por debajo del centro
    now.forEach((p, i) => close(v3.sub(p, [0, 0, 0.2]), w.at((((far - 1.2 * i) % long) + long) % long).p, 1e-6, `${cars[i]} en ${t}`))
  }
  close(spot(at(k, long / 2), "loco"), spot(at(k, long), "loco"), 1e-6, "la vuelta entera acaba donde empezó")
})

test("una cámara por un camino mira a lo que se le diga desde el primer momento", () => {
  const k = fresh()
  run(k, { op: "mesh.box", name: "estatua", size: [0.5, 0.5, 2], at: [0, 0, 1] }, { op: "camera.create", name: "ojo", at: [3, -3, 1], lookAt: [9, 9, 9] }, { op: "anim.path", target: "ojo", path: [[4, 0, 1.5], [2, 3, 2]], lookAt: "estatua", duration: 3 })
  for (const t of [0, 0.2, 1.4, 3, 5]) {
    const s = at(k, t)
    close(onImage(eyeOf(s, s.objects.get("ojo")!, 1), [0, 0, 1]).slice(0, 2), [0.5, 0.5], 1e-9, `en ${t}`)
  }
})

// ------------------------------------------------------------------ cogido

const ARM = [{ name: "brazo", parent: null, head: [0, 0, 1], tail: [0.5, 0, 1] }, { name: "mano", parent: "brazo", head: [0.5, 0, 1], tail: [0.7, 0, 1] }]
/** El espacio de un hueso posado, en el mundo. */
const boneFrame = (s: State, id: string, bone: string): Mat4 => {
  const o = s.objects.get(id)!, e = evalPose(o.rig!.bones, o.rig!.pose), i = e.index.get(bone)!, q = e.q[i], turn = (v: Vec3): Vec3 => { const [x, y, z, w] = q, c = v3.cross([x, y, z], v), d = v3.cross([x, y, z], c); return [v[0] + 2 * (w * c[0] + d[0]), v[1] + 2 * (w * c[1] + d[1]), v[2] + 2 * (w * c[2] + d[2])] }
  return m4.mul(worldMatrix(s, o), [...turn([1, 0, 0]), 0, ...turn([0, 1, 0]), 0, ...turn([0, 0, 1]), 0, ...e.head[i], 1])
}

test("lo que va cogido no se despega ni un pelo de quien lo lleva, y se queda donde lo suelta", () => {
  const k = fresh()
  run(k,
    { op: "mesh.box", name: "bandeja", size: [0.6, 0.4, 0.02], at: [0, 0, 1] }, { op: "mesh.cylinder", name: "vaso", radius: 0.04, height: 0.12, at: [0.1, 0.05, 1.07] },
    { op: "rig.create", name: "robot", bones: ARM }, { op: "mesh.box", name: "pieza", size: [0.1, 0.1, 0.1], at: [0.72, 0, 1] },
    { op: "anim.create", target: "robot", name: "gira", duration: 2 }, { op: "anim.key", target: "robot", clip: "gira", time: 0 }, { op: "anim.key", target: "robot", clip: "gira", time: 0.4 }, { op: "rig.pose", target: "robot", bones: { brazo: { rotate: [0, -50, 70] }, mano: { rotate: [40, 0, 20] } } }, { op: "anim.key", target: "robot", clip: "gira", time: 2 }, { op: "rig.pose", target: "robot", reset: true })
  run(k, { op: "anim.path", target: "bandeja", path: [[2, 0, 1], [2, 2, 1.4]], duration: 3, anchor: "center" }, { op: "anim.hold", target: "vaso", by: "bandeja", start: 0.5, end: 2 })
  const held = run(k, { op: "anim.hold", target: "pieza", by: "robot", bone: "mano", start: 0.4, end: 1.5 })
  assert.equal(held.warnings, undefined, "la mano llega a ella")
  const rel = (t: number, by: Mat4, id: string) => m4.mul(m4.invert(by), world(at(k, t), id))
  const glass = rel(0.5, world(at(k, 0.5), "bandeja"), "vaso"), part = rel(0.4, boneFrame(at(k, 0.4), "robot", "mano"), "pieza")
  for (const t of many(0.5, 2, 15)) close(rel(t, world(at(k, t), "bandeja"), "vaso"), glass, 1e-9, `el vaso en ${t}`)
  for (const t of many(0.4, 1.5, 15)) close(rel(t, boneFrame(at(k, t), "robot", "mano"), "pieza"), part, 1e-9, `la pieza en ${t}`)
  close(world(at(k, 0.3), "vaso"), world(k.doc.state, "vaso"), 1e-12, "antes de cogerlo no se mueve")
  close(world(at(k, 9), "vaso"), world(at(k, 2), "vaso"), 1e-9, "donde lo suelta se queda")
  assert.ok(v3.dist(spot(at(k, 9), "pieza"), spot(k.doc.state, "pieza")) > 0.3)
  // Quien está lejos lo llevaría flotando: se dice
  const far = run(k, { op: "mesh.box", name: "lejos", size: [0.1, 0.1, 0.1], at: [3, 3, 0.05] }, { op: "anim.hold", target: "lejos", by: "robot", bone: "mano" })
  assert.match(far.warnings.join(" "), /flotando/)
  fails(k, { op: "anim.hold", target: "bandeja", by: "vaso" }, "bad_params", "by")
  fails(k, { op: "anim.hold", target: "vaso", by: "robot", bone: "mano", start: 1, end: 3 }, "bad_params", "start")
  fails(k, { op: "anim.hold", target: "vaso", by: "robot", bone: "manos", start: 2, end: 3 }, "not_found", "bone")
})

// ------------------------------------------------------------------ claves y línea de tiempo

test("claves con nombre: pasan por donde se dice, dan vueltas, y se funden unas con otras", () => {
  const k = fresh()
  run(k, { op: "mesh.sphere", name: "pelota", radius: 0.1, at: [0, 0, 1] })
  run(k, { op: "anim.keys", target: "pelota", clip: "botar", loop: true, keys: [{ time: 0, position: [0, 0, 1] }, { time: 0.4, position: [0, 0, 0.1], ease: "linear" }, { time: 1, position: [0, 0, 1], ease: "linear" }] })
  const z = (t: number) => spot(at(k, t), "pelota")[2]
  near(z(0.2), 0.55, 1e-9)
  near(z(0.7), 0.55, 1e-9)
  near(z(3.4), 0.1, 1e-9, "en la tercera vuelta")
  // Un giro de más de media vuelta, si solo cambia un ángulo
  run(k, { op: "mesh.box", name: "rueda", size: [1, 0.1, 0.1] }, { op: "anim.keys", target: "rueda", keys: [{ time: 0, rotation: [0, 0, 0] }, { time: 1, rotation: [0, 0, 720], ease: "linear" }] })
  near(((r) => (Math.atan2(r[1], r[0]) * 180) / Math.PI)(world(at(k, 0.125), "rueda")), 90, 1e-9)
  // Dos animaciones a medias: justo la mitad
  run(k, { op: "mesh.box", name: "caja", size: [1, 1, 1] }, { op: "anim.keys", target: "caja", clip: "uno", keys: [{ time: 0, position: [2, 0, 0] }], duration: 4 }, { op: "anim.keys", target: "caja", clip: "dos", keys: [{ time: 0, position: [0, 4, 0], rotation: [0, 0, 90] }], duration: 4 })
  const play = run(k, { op: "anim.play", target: "caja", clip: "dos", start: 1, fade: 1 }).results[0]
  assert.deepEqual(play.timeline.map((p: any) => p.clip), ["uno", "dos"], "la que ya sonaba sigue debajo")
  close(spot(at(k, 1), "caja"), [2, 0, 0], 1e-9)
  close(spot(at(k, 1.5), "caja"), [1, 2, 0], 1e-9, "a mitad del fundido")
  near(((r) => (Math.atan2(r[1], r[0]) * 180) / Math.PI)(world(at(k, 1.5), "caja")), 45, 1e-9)
  close(spot(at(k, 2.5), "caja"), [0, 4, 0], 1e-9)
  run(k, { op: "anim.keys", target: "caja", clip: "dos", add: true, keys: [{ time: 4, position: [0, 0, 0], ease: "linear" }] })
  close(spot(at(k, 3), "caja"), [0, 2, 0], 1e-9, "una clave más, sin perder las de antes")
  run(k, { op: "anim.delete", target: "caja", clip: "dos", time: 4 }, { op: "anim.delete", target: "caja", play: "dos" })
  close(spot(at(k, 3), "caja"), [2, 0, 0], 1e-9)
  run(k, { op: "anim.delete", target: "caja", all: true })
  close(spot(at(k, 3), "caja"), [0, 0, 0], 1e-9)
})

test("lo que no tiene sentido se dice con la manera de arreglarlo, y no deja nada a medias", () => {
  const k = fresh()
  run(k, { op: "mesh.box", name: "caja", size: [1, 1, 1] }, { op: "light.create", name: "luz", type: "point", at: [0, 0, 3] })
  const seq = k.doc.state
  assert.match(fails(k, { op: "anim.tween", target: "caja", turn: 90, end: 5000 }, "bad_params", "end").hint, /milisegundos/)
  fails(k, { op: "anim.tween", target: "caja", turn: 90, start: 3, end: 2 }, "bad_params", "end")
  fails(k, { op: "anim.tween", target: "caja" }, "bad_params")
  fails(k, { op: "anim.tween", target: "caja", turn: 0 }, "no_effect")
  fails(k, { op: "anim.tween", target: "caja", to: [1, 0, 0], move: [1, 0, 0] }, "bad_params", "move")
  assert.match(fails(k, { op: "anim.tween", target: "luz", lens: 40 }, "bad_params", "lens").hint, /power/)
  fails(k, { op: "anim.tween", target: "caja", lookAt: "caja" }, "bad_params", "lookAt")
  fails(k, { op: "anim.path", target: "caja", path: [[0, 0, -0.5]] }, "no_effect", "path")
  fails(k, { op: "anim.path", target: "caja", path: [[1, 0, 0]], speed: 1, duration: 2 }, "bad_params", "speed")
  fails(k, { op: "anim.play", target: "caja", clip: "nada" }, "not_found", "clip")
  assert.match(fails(k, { op: "anim.delete", target: "caja", move: "girar" }, "not_found", "move").hint, /No se mueve/)
  assert.equal(k.doc.state, seq)
  // Lo que se escribe por costumbre de otros programas lleva a la orden buena
  for (const [name, real] of [["orbit", "anim.tween"], ["keyframe.insert", "anim.keys"], ["follow_path", "anim.path"], ["pick_up", "anim.carry"], ["attach", "anim.hold"], ["walk_to", "anim.walk"], ["idle", "anim.gait"], ["look_at", "anim.pose"], ["crossfade", "anim.play"], ["anim.stop", "anim.delete"]]) if (name !== "keyframe.insert") assert.match(fails(k, { op: name }, "unknown_op").hint, new RegExp(real.replace(".", "\\.")), name)
  assert.match(fails(k, { op: "anim.tween", target: "caja", turn: 90, easing: "linear" }, "bad_params").message, /`ease`/)
  // Borrar aquello de lo que algo depende avisa
  run(k, { op: "mesh.box", name: "guia", size: [1, 1, 1], at: [3, 0, 0] }, { op: "anim.tween", target: "caja", lookAt: "guia" })
  assert.match(run(k, { op: "object.delete", target: "guia" }).warnings.join(" "), /"caja" se mueve pendiente de "guia"/)
  close(world(at(k, 1), "caja"), world(k.doc.state, "caja"), 1e-12)
})

test("cambiar de nombre y copiar lleva el movimiento a los de ahora", () => {
  const k = fresh()
  run(k, { op: "object.empty", name: "grupo" }, { op: "mesh.box", name: "bandeja", size: [1, 1, 0.1], parent: "grupo" }, { op: "mesh.box", name: "vaso", size: [0.1, 0.1, 0.2], at: [0, 0, 0.15], parent: "grupo" }, { op: "anim.tween", target: "bandeja", move: [2, 0, 0] }, { op: "anim.hold", target: "vaso", by: "bandeja" })
  run(k, { op: "object.set", target: "bandeja", name: "plato" })
  close(spot(at(k, 1), "vaso"), [2, 0, 0.15], 1e-9)
  run(k, { op: "object.duplicate", target: "grupo", name: "otro", move: [0, 5, 0] }, { op: "anim.delete", target: "plato", all: true })
  const copy = [...k.doc.state.objects.values()].find((o) => o.id !== "vaso" && o.motion?.moves?.some((m) => m.held))!
  close(spot(at(k, 1), copy.id), [2, 5, 0.15], 1e-9, "la copia sigue a su bandeja, no a la de antes")
  close(spot(at(k, 1), "vaso"), [0, 0, 0.15], 1e-9)
})

// ------------------------------------------------------------------ guardar, mirar, preguntar

/** Una escena con de todo. */
const story = () => {
  const k = fresh()
  run(k,
    { op: "material.create", name: "rojo", color: "#c03020" }, { op: "mesh.box", name: "suelo", size: [8, 8, 0.1], at: [0, 0, -0.05] }, { op: "mesh.box", name: "mesa", size: [1, 0.6, 0.75], at: [2, 0, 0.375] }, { op: "mesh.cylinder", name: "taza", radius: 0.05, height: 0.1, at: [0, -1, 0.05], material: "rojo" },
    { op: "mesh.box", name: "coche", size: [0.4, 0.8, 0.3], at: [-1, -1, 0.15] }, { op: "camera.create", name: "ojo", at: [0, -8, 3], lookAt: "mesa" }, { op: "light.create", name: "luz", type: "area", at: [1, -3, 4], lookAt: "mesa" },
    { op: "anim.tween", target: "taza", on: { object: "mesa" }, start: 1, end: 2 }, { op: "anim.path", target: "coche", path: [[-1, 2, 0], [1, 2, 0], [3, 2, 0]], speed: 2 }, { op: "anim.tween", target: "ojo", to: [2, -7, 3], duration: 3, lookAt: "taza" },
    { op: "anim.tween", material: "rojo", color: "#2030c0", duration: 2 }, { op: "anim.keys", target: "luz", keys: [{ time: 0, power: 50 }, { time: 2, power: 200, position: [0, -3, 4] }] })
  return k
}

test("guardar y abrir conserva lo que se mueve, objetos y materiales; un archivo estropeado se rechaza", async () => {
  const k = story(), times = many(0, 4, 12), ids = [...k.doc.state.objects.keys()]
  const print = (e: Kulture) => times.map((t) => ({ w: ids.map((id) => world(at(e, t), id)), c: at(e, t).materials.get("rojo")!.color, p: at(e, t).objects.get("luz")!.light!.power }))
  const was = print(k)
  await k.io({ action: "save", file: "cuento" } as any)
  await k.io({ action: "open", file: "cuento" } as any)
  assert.deepEqual(print(k), was)
  assert.equal(new Set(was.map((x) => x.c)).size > 3, true, "el material cambia de verdad")
  const { readFileSync, writeFileSync } = await import("node:fs"), file = join(k.root, "proyectos", "cuento.kulture.json"), good = readFileSync(file, "utf8")
  for (const [from, to] of [['"start":1,"end":2', '"start":3,"end":2'], ['"ease":"linear"', '"ease":"deprisa"'], ['"points":[[', '"points":[["x",']]) {
    assert.ok(good.includes(from), from)
    writeFileSync(file, good.replace(from, to))
    await assert.rejects(async () => k.io({ action: "open", file: "cuento", force: true } as any), /estropead|camino|path/i, to)
  }
})

test("look { time } y { times }: la escena en esos instantes, con un solo encuadre o por la cámara que se mueve", () => {
  const k = story(), one = k.look({ time: 1.5, view: "top", size: 256, labels: false } as any), j = fresh()
  assert.equal(one.info.time, 1.5)
  assert.notDeepEqual(one.png, k.look({ view: "top", size: 256, labels: false } as any).png)
  const sheet = k.look({ times: 4, size: 200 } as any).info as any
  assert.equal(sheet.times.length, 4)
  close(sheet.moving.taza.position[3], [2, 0, 0.8], 1e-3)
  assert.equal(sheet.moving["material rojo"].color.length, 4)
  assert.equal(sheet.moving.suelo, undefined)
  // Un solo encuadre: lo que está quieto sale en los mismos píxeles de todos los fotogramas
  run(j, { op: "mesh.box", name: "fijo", size: [1, 1, 1] }, { op: "mesh.box", name: "va", size: [0.2, 0.2, 0.2], at: [0, 0, 2] }, { op: "anim.tween", target: "va", move: [6, 0, 0] })
  const img = readImage(j.look({ times: [0, 1], view: "front", size: 256, labels: false, grid: false } as any).png), tile = (img.width - 2) / 2, row = (from: number) => {
    // La fila que cruza el cubo quieto (abajo del todo de lo encuadrado), sin el que se mueve
    const y = Math.round(img.height * 0.66)
    return Array.from({ length: tile }, (_, x) => [0, 1, 2].map((c) => img.data[(y * img.width + from + x) * img.channels + c]).join())
  }
  assert.ok(new Set(row(0)).size > 1, "la fila cruza el cubo")
  assert.deepEqual(row(0), row(tile + 2))
  // Por la cámara: va donde le toque
  const cam = k.look({ times: [0, 3], camera: "ojo", size: 200 } as any).info as any
  assert.equal(cam.camera, "ojo")
  for (const bad of [{ time: -1 }, { time: "ya" }, { times: 40 }, { times: { from: 2, to: 1 } }, { times: { desde: 1 } }, { times: 3, views: ["front"] }, { time: 1, times: 3 }]) assert.throws(() => k.look(bad as any), /./, JSON.stringify(bad))
  assert.throws(() => fresh().look({ times: 4 } as any), /Nada se mueve/)
})

test("render { time } retrata ese segundo, y pasarse del final se dice", async () => {
  const k = story(), shot = async (o: object) => (await k.render({ width: 96, aspect: "1:1", samples: 4, device: "cpu", denoise: false, wait: true, ...o } as any)) as any
  const [a, b, late] = [await shot({ time: 0 }), await shot({ time: 3 }), await shot({ time: 50 })]
  const px = (r: any, id: string) => r.info.objects.find((o: any) => o.id === id)?.px
  assert.equal(b.info.time, 3)
  assert.notDeepEqual(px(a, "coche"), px(b, "coche"))
  assert.match(late.info.warnings.join(" "), /acaba en el segundo/)
  await assert.rejects(async () => k.render({ time: 1, compare: true } as any))
  await assert.rejects(async () => fresh().render({ time: 60 } as any), /Nada se mueve/)
  await assert.rejects(async () => k.render({ reuse: true, time: 1 } as any), (e: any) => e.code === "bad_params" && e.details.path === "time", "revelar otra vez no cambia de segundo")
  assert.equal(((await k.render({ reuse: true, exposure: 1 } as any)) as any).info.time, 50, "y lo revelado sigue siendo el suyo")
})

test("por los hilos, la escena en un instante es la misma que en uno solo", async () => {
  const solo = fresh(), k = fresh(), desk = new Desk(k), scene = { ops: [
    { op: "mesh.box", name: "mesa", size: [1, 1, 0.5], at: [0, 0, 0.25] }, { op: "mesh.box", name: "caja", size: 0.2, at: [1.5, 0, 0.1] }, { op: "camera.create", name: "ojo", at: [0, -5, 1.5], lookAt: "mesa" },
    { op: "material.create", name: "luz", color: "#202020" }, { op: "material.assign", target: "caja", material: "luz" }, { op: "anim.tween", target: "caja", on: "mesa", start: 0.5, end: 1.5 },
    { op: "anim.tween", material: "luz", emissiveStrength: 4, color: "#ff8800", start: 1, end: 2 }, { op: "anim.path", target: "ojo", path: [[0, -5, 1.5], [3, -4, 2]], lookAt: "caja", duration: 2 },
  ] }
  engines.push(desk as unknown as Kulture)
  assert.ok(solo.do(scene as any).ok && ((await desk.do(scene as any)) as any).ok)
  for (const q of [{ what: "motion" }, { what: "object", id: "caja", time: 1 }, { what: "measure", a: "caja", b: "mesa", time: 1.5 }, { what: "materials", time: 1.7 }]) assert.deepEqual(await desk.ask(q as any), solo.ask(q as any), JSON.stringify(q))
  for (const q of [{ time: 1, view: "front", size: 200 }, { times: 3, camera: "ojo", size: 160 }, { times: [0, 2], view: "persp", size: 160 }]) {
    const a = solo.look(q as any) as any, b = (await desk.look(q as any)) as any
    assert.deepEqual(b.info, a.info, JSON.stringify(q))
    assert.equal(Buffer.compare(a.png, b.png), 0, "la misma imagen")
  }
})

test("ask motion cuenta lo que hace cada cosa, y lo que va mal con su segundo", () => {
  const k = story(), r = k.ask({ what: "motion" } as any) as any, of = (id: string) => r.moving.find((m: any) => m.id === id)
  near(r.length, timeLength(k.doc.state), 1e-3)
  assert.deepEqual(r.problems, [], "una escena bien hecha no tiene pegas")
  near(of("coche").travels, walkOf(moves(k, "coche")[0]).length, 0.02)
  assert.match(of("taza").moves[0].does, /arco/)
  assert.equal(r.materials[0].id, "rojo")
  // Preguntar por un instante
  close((k.ask({ what: "object", id: "taza", time: 2 } as any) as any).center, [2, 0, 0.8], 1e-3)
  close((k.ask({ what: "object", id: "taza" } as any) as any).center, [0, -1, 0.05], 1e-3)
  // Lo que falla: un salto, un choque, algo bajo el suelo, algo que se queda corto, un bucle que no cierra y algo que se sale de cámara
  const j = fresh()
  run(j,
    { op: "mesh.box", name: "suelo", size: [20, 20, 0.1], at: [0, 0, -0.05] }, { op: "mesh.box", name: "muro", size: [0.2, 2, 2], at: [2, 0, 1] },
    ...["salta", "choca", "baja", "flota", "bucle", "bien"].map((name, i) => ({ op: "mesh.box", name, size: [0.4, 0.4, 0.4], at: [0, i === 1 ? 0 : 3 + i, 0.2] })), { op: "camera.create", name: "ojo", at: [0, -4, 1], lookAt: [0, 0, 0.5] },
    { op: "anim.keys", target: "salta", keys: [{ time: 0, position: [0, 3, 0.2] }, { time: 1, position: [0, 3, 0.2] }, { time: 1.0001, position: [1, 3, 0.2], ease: "linear" }, { time: 2, position: [1, 3, 0.2] }] },
    { op: "anim.tween", target: "choca", move: [4, 0, 0], duration: 2 }, { op: "anim.tween", target: "baja", move: [0, 0, -0.3], duration: 2 }, { op: "anim.tween", target: "flota", move: [1, 0, 0.05], duration: 2 },
    { op: "anim.tween", target: "bucle", move: [1, 0, 0], loop: true, duration: 0.5 }, { op: "anim.tween", target: "bien", move: [1, 0, 0], duration: 2 })
  const bad = (j.ask({ what: "motion" } as any) as any), kinds = (id: string) => bad.problems.filter((p: any) => p.objects.includes(id)).map((p: any) => p.what)
  assert.deepEqual(kinds("salta"), ["salta"])
  near(bad.problems.find((p: any) => p.what === "salta").t, 1, 2e-3)
  assert.deepEqual(kinds("choca"), ["se atraviesan"])
  const hit = bad.problems.find((p: any) => p.objects.includes("choca"))
  assert.ok(hit.from > 0.7 && hit.to < 1.35 && hit.from <= hit.to, JSON.stringify(hit))
  assert.deepEqual(kinds("baja"), ["bajo el suelo"], "y no, además, que choca con la pieza que hace de suelo")
  assert.deepEqual(kinds("flota"), ["queda en el aire"])
  assert.deepEqual(kinds("bucle"), ["salta al repetirse"])
  assert.deepEqual(kinds("bien"), [])
  assert.ok(bad.moving.find((m: any) => m.id === "choca").offCamera, "se sale por la derecha")
  assert.deepEqual((fresh().ask({ what: "motion" } as any) as any).moving, [])
})
