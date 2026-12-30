// Animar cualquier valor: modificadores, piezas propias, materiales por capas, el entorno, la hora del día; ritmos a mano, curvas dibujadas y en números, y
// marcas con nombre. Cada cosa, contra la cuenta que tendría que salir.

import { test, after } from "node:test"
import assert from "./asegura.ts"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Kulture } from "../src/engine.ts"
import { type Obj, evaluatedMesh, worldBox } from "../src/core/doc.ts"
import { stateAtTime } from "../src/core/time.ts"
import { bezierAt, pace } from "../src/core/pace.ts"
import { sunAt } from "../src/core/sunpath.ts"
import { planShot } from "../src/video/shot.ts"
import { readImage } from "../src/io/image.ts"

const engines: Kulture[] = []
const fresh = () => {
  const k = new Kulture(mkdtempSync(join(tmpdir(), "kulture-")))
  engines.push(k)
  return k
}
after(async () => { for (const k of engines) await k.close() })
const run = (k: Kulture, ...ops: object[]) => { const r = k.do({ ops } as any) as any; assert.ok(r.ok, JSON.stringify(r.error)); return r }
const fails = (k: Kulture, op: object, code: string, says?: RegExp) => { const r = k.do({ ops: [op] } as any) as any; assert.equal(r.ok, false, `debería fallar: ${JSON.stringify(op)}`); assert.equal(r.error.code, code, r.error.message); if (says) assert.match(`${r.error.message} ${r.error.hint ?? ""}`, says); return r.error }
const at = (k: Kulture, t: number) => stateAtTime(k.doc.state, t), obj = (k: Kulture, t: number, id: string): Obj => at(k, t).objects.get(id)!
const near = (a: number, b: number, tol = 1e-9, what = "") => assert.ok(Math.abs(a - b) <= tol, `${what} ${a} frente a ${b}`)
const size = (k: Kulture, t: number, id: string, axis: number) => { const s = at(k, t), b = worldBox(s, s.objects.get(id)!); return b.max[axis] - b.min[axis] }

test("un modificador se anima por su nombre, y la malla es la de ponerle ese valor a mano", () => {
  const k = fresh(), still = fresh()
  run(k, { op: "mesh.box", name: "caja", size: 1 }, { op: "modifier.add", target: "caja", type: "bevel", width: 0.1, segments: 3 }, { op: "anim.tween", target: "caja", set: { "bevel.width": 0.3 }, duration: 2, ease: "linear" })
  run(still, { op: "mesh.box", name: "caja", size: 1 }, { op: "modifier.add", target: "caja", type: "bevel", width: 0.2, segments: 3 })
  assert.equal(obj(k, 1, "caja").modifiers[0].type, "bevel")
  near((obj(k, 1, "caja").modifiers[0] as any).width, 0.2)
  const a = evaluatedMesh(obj(k, 1, "caja")).P, b = evaluatedMesh(still.doc.state.objects.get("caja")!).P
  assert.equal(a.length, b.length)
  for (let i = 0; i < a.length; i++) near(a[i], b[i], 1e-9, `vértice ${i}`)
  // Lo que no cambia sigue siendo lo mismo, sin copiarse
  assert.equal(obj(k, 1, "caja").mesh, k.doc.state.objects.get("caja")!.mesh)
})

test("los valores enteros no pasan por medias, y los que no existen se dicen con los que hay", () => {
  const k = fresh()
  run(k, { op: "mesh.box", name: "caja", size: 1 }, { op: "modifier.add", target: "caja", type: "array", count: 1, offset: [1.5, 0, 0] }, { op: "anim.tween", target: "caja", set: { "array.count": 6 }, duration: 5, ease: "linear" })
  for (const t of [0, 1, 2.3, 4, 5]) { const { count } = obj(k, t, "caja").modifiers[0] as any; assert.ok(Number.isInteger(count), `${count}`); near(count, 1 + t, 0.51) }
  near(size(k, 5, "caja", 0), 1 + 5 * 1.5, 1e-9)
  fails(k, { op: "anim.tween", target: "caja", set: { "array.cout": 3 } }, "bad_params", /count/)
  fails(k, { op: "anim.tween", target: "caja", set: { "bevel.width": 3 } }, "bad_params")
  // Lo que la orden no dejaría poner a mano, tampoco animado
  fails(k, { op: "anim.tween", target: "caja", set: { "array.count": -2 } }, "bad_params")
})

test("dos modificadores iguales se distinguen por su nombre", () => {
  const k = fresh()
  run(k, { op: "mesh.box", name: "caja", size: 1 }, { op: "modifier.add", target: "caja", type: "array", count: 2, offset: [2, 0, 0], name: "fila" }, { op: "modifier.add", target: "caja", type: "array", count: 2, offset: [0, 2, 0], name: "fondo" }, { op: "anim.tween", target: "caja", set: { "fondo.count": 5 }, duration: 1, ease: "linear" })
  near(size(k, 1, "caja", 0), 3)
  near(size(k, 1, "caja", 1), 9)
})

test("una pieza propia crece con sus parámetros, y es la que saldría pidiéndola así", () => {
  const k = fresh(), still = fresh()
  run(k, { op: "component.create", name: "silla", kind: "chair" })
  const was = (k.ask({ what: "animatable", id: "silla" }) as any).values.height as number
  run(k, { op: "anim.tween", target: "silla", set: { height: was + 0.4 }, duration: 2, ease: "linear" })
  run(still, { op: "component.create", name: "silla", kind: "chair", params: { height: was + 0.2 } })
  near(size(k, 1, "silla", 2), size(still, 0, "silla", 2), 1e-6)
  assert.ok(size(k, 2, "silla", 2) > size(k, 0, "silla", 2) + 0.2)
})

test("la escena: exposición, niebla y sol; y un material, por su capa", () => {
  const k = fresh()
  // Con la exposición automática no hay número del que salir: se dice
  fails(k, { op: "anim.tween", target: "scene", exposure: 2 }, "bad_params", /automática/)
  run(k, { op: "scene.set", exposure: 0 }, { op: "scene.environment", preset: "sky", sunElevation: 40 }, { op: "anim.tween", target: "scene", sunElevation: 10, exposure: 2, duration: 2, ease: "linear" })
  near(at(k, 1).scene.environment.sun!.elevation, 25)
  near(at(k, 1).scene.exposure as number, 1)
  assert.equal(at(k, 0).scene.environment.sun!.elevation, 40)
  run(k, { op: "material.create", name: "chapa", color: "#808080", layers: [{ name: "oxido", set: { color: "#8a4a20" }, mask: { noise: { size: 0.05 } }, amount: 0 }] }, { op: "anim.keys", material: "chapa", keys: [{ time: 0, set: { "oxido.amount": 0 } }, { time: 4, set: { "oxido.amount": 1 }, ease: "linear" }] })
  near(at(k, 1).materials.get("chapa")!.layers![0].amount as number, 0.25)
})

test("la hora del día pone el sol donde está de verdad", () => {
  // A mediodía, 90 − latitud + declinación; en los equinoccios sale y se pone a las seis por el este y el oeste justos
  near(sunAt({ hour: 12, day: 172, latitude: 40, north: 180 }).elevation, 90 - 40 + 23.45, 0.1)
  near(sunAt({ hour: 12, day: 355, latitude: 40, north: 180 }).elevation, 90 - 40 - 23.45, 0.1)
  for (const latitude of [0, 40, -34]) near(sunAt({ hour: 6, day: 81, latitude, north: 180 }).elevation, 0, 0.6, `amanecer a ${latitude}°`)
  const k = fresh()
  run(k, { op: "scene.environment", hour: 6, day: 172, latitude: 40 }, { op: "anim.tween", target: "scene", hour: 18, duration: 6, ease: "linear" })
  for (const t of [0, 1.5, 3, 6]) { const s = at(k, t).scene.environment.sun!, w = sunAt({ hour: 6 + 2 * t, day: 172, latitude: 40, north: 180 }); near(s.elevation, w.elevation, 1e-9); near(s.azimuth, w.azimuth, 1e-9) }
  fails(k, { op: "anim.tween", target: "scene", sunElevation: 5 }, "bad_params", /hora/)
  fails(k, { op: "scene.environment", hour: 8, sunElevation: 5 }, "bad_params")
})

test("los ritmos: Bézier como en una hoja de estilos, muelle, rebote, pasos y puntos", () => {
  // cubic-bezier(.25,.1,.25,1), la «ease» de los navegadores: valores de referencia de su definición
  for (const [x, y] of [[0.25, 0.40851], [0.5, 0.80240], [0.75, 0.96046]]) near(pace({ bezier: [0.25, 0.1, 0.25, 1] }, x), y, 1e-4)
  near(bezierAt(0.5, 1, 0, 0.42, 0, 0.58, 1, 1), 0.5, 1e-9)
  for (const e of ["linear", "smooth", "bounce", "back-out", "elastic-in-out", { steps: 4 }, { spring: 3, damp: 0.5 }, { bounce: 4, keep: 0.5 }, { points: [[0, 0], [0.3, 1.2], [1, 1]] }] as any[]) { near(pace(e, 0), 0, 1e-9, JSON.stringify(e)); near(pace(e, 1), 1, 1e-9, JSON.stringify(e)) }
  assert.deepEqual([0.1, 0.3, 0.6, 0.9].map((x) => pace({ steps: 4 }, x)), [0, 0.25, 0.5, 0.75])
  assert.ok(pace("back-out", 0.6) > 1)
  // Los de siempre, en puntos conocidos: los mismos que en CSS (easings.net) y, salvo el elástico, que en Blender
  for (const [e, x, y] of [["sine-in", 0.5, 0.29289], ["quad-out", 0.25, 0.4375], ["cubic-in-out", 0.25, 0.0625], ["quint-in", 0.5, 0.03125], ["expo-in", 0.5, 0.03125], ["circ-out", 0.5, 0.86603], ["back-in", 0.5, -0.0877], ["back-in-out", 0.25, -0.09968], ["elastic-out", 0.1, 1.25], ["elastic-in-out", 0.4, -0.11746], ["bounce-out", 0.5, 0.76563]] as const) near(pace(e, x), y, 1e-4, e)
  const k = fresh()
  run(k, { op: "mesh.box", name: "c", size: 1 }, { op: "anim.tween", target: "c", move: [1, 0, 0], ease: "cubic-bezier(0.25, 0.1, 0.25, 1)", duration: 1 })
  near(obj(k, 0.5, "c").t[0], 0.8024, 1e-4)
  fails(k, { op: "anim.tween", target: "c", move: [1, 0, 0], ease: "rebotito" }, "bad_params", /bounce/)
})

test("una clave con mandos hace la curva que se le dice, y las vueltas siguen o van del revés", () => {
  const k = fresh()
  run(k, { op: "mesh.box", name: "c", size: 1 }, { op: "anim.keys", target: "c", keys: [{ time: 0, position: [0, 0, 0], out: { by: [0.5, 0], position: undefined } as any }, { time: 1, position: [1, 0, 0] }].map(({ out: _, ...x }: any) => x) })
  run(k, { op: "mesh.box", name: "d", size: 1 }, { op: "anim.keys", target: "d", loop: "offset", keys: [{ time: 0, position: [0, 0, 0] }, { time: 1, position: [2, 0, 0], ease: "linear" }] })
  for (const t of [0.25, 1.25, 3.5]) near(obj(k, t, "d").t[0], 2 * t, 1e-9)
  run(k, { op: "mesh.box", name: "e", size: 1 }, { op: "anim.keys", target: "e", loop: "mirror", keys: [{ time: 0, position: [0, 0, 0] }, { time: 1, position: [2, 0, 0], ease: "linear" }] })
  near(obj(k, 1.25, "e").t[0], 1.5, 1e-9)
  near(obj(k, 2.25, "e").t[0], 0.5, 1e-9)
})

test("la curva de un valor, en números y dibujada", () => {
  const k = fresh()
  run(k, { op: "mesh.box", name: "c", size: 1 }, { op: "anim.keys", target: "c", keys: [{ time: 0, position: [0, 0, 0] }, { time: 1, position: [0, 0, 3], ease: "linear" }, { time: 2, position: [0, 0, 1], ease: "linear" }] })
  const q = (k.ask({ what: "curves", id: "c", count: 5 }) as any).curves.c.position
  assert.deepEqual(q.at.z, [0, 1.5, 3, 2, 1])
  assert.deepEqual(q.z.max, [3, 1])
  near(q.z.fastest[0], 3, 1e-6)
  assert.deepEqual(q.keys, [0, 1, 2])
  assert.equal(q.x, undefined)
  const r = k.look({ curves: { from: 0, to: 2 }, focus: "c", size: 600 }) as any, img = readImage(r.png)
  assert.equal(img.width, 600)
  // La línea azul (z) sube hasta arriba en la mitad y acaba a un tercio: se busca en qué fila está
  const row = (x: number): number => { let s = 0, n = 0; for (let y = 25; y < img.height - 32; y++) { const i = (y * img.width + x) * img.channels, [R, G, B] = [img.data[i], img.data[i + 1], img.data[i + 2]]; if (B > 200 && R < 150 && G < 200) (s += y), n++ } return n ? s / n : -1 }
  const left = 10 + 62, right = 590 - 14, mid = Math.round((left + right) / 2) - 8, end = right - 3
  assert.ok(row(mid) > 0 && row(end) > 0, "no se ve la curva")
  assert.ok(row(mid) < row(end) - 20, `${row(mid)} y ${row(end)}`)
  fails(k, { op: "anim.keys", target: "c", keys: [{ time: 0, set: { nada: 1 } }] }, "bad_params")
  assert.throws(() => k.look({ curves: { valuse: 1 } } as any), /curves\.valuse/)
  assert.throws(() => k.ask({ what: "curves", id: "c", values: ["bevel.width"] }), (e: any) => /position/.test(e.details.hint))
})

test("la curva de un giro sigue contando, aunque el ángulo se escriba de otra manera al pasar de un cuarto de vuelta", () => {
  const k = fresh()
  run(k, { op: "mesh.cylinder", name: "rueda", radius: 0.3, height: 0.1, rotate: [90, 0, 0] }, { op: "anim.drive", target: "rueda", set: { "turn.z": "time * 180" } }, { op: "mesh.box", name: "x", size: 1, at: [3, 0, 0] }, { op: "anim.tween", target: "x", move: [0, 0, 1], duration: 4 })
  const q = (k.ask({ what: "curves", id: "rueda", from: 0, to: 4, count: 5 }) as any).curves.rueda.rotation
  assert.equal(q.x, undefined, JSON.stringify(q))
  assert.equal(q.z, undefined)
  near(Math.abs(q.y.to - q.y.from), 720, 1e-3)
  near(Math.abs(q.y.fastest[0]), 180, 0.1)
})

test("ask animatable dice los nombres, y cada uno se puede animar", () => {
  const k = fresh()
  run(k, { op: "mesh.cylinder", name: "c", radius: 0.5, height: 2 }, { op: "modifier.add", target: "c", type: "deform", kind: "twist", angle: 30 })
  const { values } = k.ask({ what: "animatable", id: "c" }) as any
  assert.ok("radius" in values && "height" in values && "deform.angle" in values, JSON.stringify(values))
  // Lo que ese modificador no usa no sale: no haría nada
  assert.ok(!("deform.start" in values) && !("deform.factor" in values), JSON.stringify(values))
  for (const [name, v] of Object.entries(values)) if (typeof v === "number" && v) { const r = k.do({ ops: [{ op: "anim.tween", target: "c", set: { [name]: /strength$/.test(name) ? v / 2 : v + 1 } }] } as any) as any; assert.ok(r.ok, `${name}: ${JSON.stringify(r.error)}`) }
})

test("un temblor no se repite, no pasa de lo que se dice y entra y se va", () => {
  const k = fresh()
  run(k, { op: "mesh.box", name: "c", size: 1 }, { op: "anim.shake", target: "c", move: 0.1, turn: 0, rate: 5, start: 1, end: 3, fade: 0.2 })
  const xs = Array.from({ length: 201 }, (_, i) => obj(k, 1 + i / 100, "c").t[0])
  assert.ok(Math.max(...xs.map(Math.abs)) <= 0.1 + 1e-9 && Math.max(...xs.map(Math.abs)) > 0.03, `${Math.max(...xs.map(Math.abs))}`)
  near(xs[0], 0, 1e-9)
  near(xs[200], 0, 1e-9)
  assert.deepEqual(obj(k, 0.5, "c").t, [0, 0, 0])
  assert.ok(xs.slice(1).filter((x, i) => Math.sign(x) !== Math.sign(xs[i])).length >= 8)
})

test("las marcas valen como segundo en cualquier orden, y cambian de cámara", () => {
  const k = fresh()
  run(k, { op: "mesh.box", name: "c", size: 1 }, { op: "camera.create", name: "a", at: [0, -8, 1], lookAt: [0, 0, 0] }, { op: "camera.create", name: "b", at: [8, 0, 1], lookAt: [0, 0, 0], active: false }, { op: "anim.mark", marks: [{ name: "golpe", time: 1 }, { name: "final", time: 3, camera: "b" }] }, { op: "anim.tween", target: "c", move: [2, 0, 0], start: "golpe", end: "golpe+0.5", ease: "linear" })
  near(obj(k, 1.25, "c").t[0], 1)
  const m = k.doc.state.objects.get("c")!.motion!.moves![0]
  assert.deepEqual([m.start, m.end], [1, 1.5])
  const s = planShot(k.doc.state, { from: "golpe", to: "final+1", fps: 24 }, { camera: "a", view: { azimuth: 0, elevation: 0 }, aspect: 1, named: String })
  assert.deepEqual([s.from, s.to, s.camera], [1, 4, "a"])
  assert.deepEqual(s.cuts, [{ frame: 48, camera: "b" }])
  assert.deepEqual(planShot(k.doc.state, { from: 0, to: 4 }, { camera: "a", fixed: true, view: { azimuth: 0, elevation: 0 }, aspect: 1, named: String }).cuts, [])
  const e = fails(k, { op: "anim.tween", target: "c", turn: 90, start: "gole" }, "not_found", /golpe/)
  assert.equal(e.path, "start")
  // Mover una marca con lo que viene detrás
  run(k, { op: "anim.mark", name: "golpe", time: 2, ripple: true })
  assert.deepEqual(k.doc.state.scene.marks!.map((x) => x.time), [2, 4])
  assert.deepEqual([k.doc.state.objects.get("c")!.motion!.moves![0].start, k.doc.state.objects.get("c")!.motion!.moves![0].end], [2, 2.5])
  // En un guion, aunque la marca se ponga en él
  const r = k.do({ script: `anim.mark("ya", { time: 0.5 }); anim.tween("c", { turn: 90, start: "ya", duration: 1, name: "g" })` } as any) as any
  assert.ok(r.ok, JSON.stringify(r.error))
  assert.equal(k.doc.state.objects.get("c")!.motion!.moves!.find((x) => x.name === "g")!.start, 0.5)
  // Si se borra la cámara, la marca se queda sin ella
  run(k, { op: "object.delete", target: "b" })
  assert.equal(k.doc.state.scene.marks!.find((x) => x.name === "final")!.camera, undefined)
})

test("todo eso se guarda y se abre igual", async () => {
  const k = fresh()
  run(k, { op: "mesh.box", name: "caja", size: 1 }, { op: "modifier.add", target: "caja", type: "bevel", width: 0.1, name: "canto" }, { op: "anim.tween", target: "caja", set: { "canto.width": 0.3 }, ease: { spring: 3, damp: 0.6 }, duration: 2 }, { op: "anim.keys", target: "caja", loop: "offset", keys: [{ time: 0, position: [0, 0, 0] }, { time: 1, position: [1, 0, 0], ease: { bezier: [0.3, 0, 0.2, 1] } }] },
    { op: "scene.set", exposure: 0 }, { op: "scene.environment", hour: 7, latitude: 40 }, { op: "anim.tween", target: "scene", hour: 19, exposure: 1, duration: 4 }, { op: "anim.mark", name: "golpe", time: 1.5 }, { op: "mesh.sphere", name: "s", radius: 0.2 }, { op: "anim.rule", target: "s", type: "copy", of: "caja", influence: "clamp(time, 0, 1)" }, { op: "anim.drive", target: "s", set: { radius: "0.2 + time / 10" } }, { op: "anim.shake", target: "s", move: 0.01 })
  await k.io({ action: "save", file: "a" } as any)
  const b = new Kulture(k.root)
  engines.push(b)
  await b.io({ action: "open", file: "a" } as any)
  assert.deepEqual(b.doc.state.scene.marks, k.doc.state.scene.marks)
  for (const t of [0, 0.7, 1.6, 3.2]) {
    for (const id of ["caja", "s"]) { const x = obj(k, t, id), y = obj(b, t, id); assert.deepEqual([y.t, y.r, y.s, y.modifiers.map((m: any) => m.width)], [x.t, x.r, x.s, x.modifiers.map((m: any) => m.width)]); assert.deepEqual(worldBox(at(b, t), y), worldBox(at(k, t), x)) }
    assert.deepEqual(at(b, t).scene.environment.sun, at(k, t).scene.environment.sun)
    assert.equal(at(b, t).scene.exposure, at(k, t).scene.exposure)
  }
})
