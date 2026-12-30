// Lo que encontró quien intentó romper las animaciones: listas, giros, curvas animadas, medidas que no salen, retoques que dicen no cambiar nada. Cada prueba
// compara con la cuenta que tendría que salir o con lo mismo puesto a mano.

import { test, after } from "node:test"
import assert from "./asegura.ts"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Kulture } from "../src/engine.ts"
import { type Obj, evaluatedMesh } from "../src/core/doc.ts"
import { stateAtTime } from "../src/core/time.ts"
import { type Pace, flipped, pace, readPace, sliceOf } from "../src/core/pace.ts"
import { sunAt } from "../src/core/sunpath.ts"
import { filmOf } from "../src/core/film.ts"
import { unrolled } from "../src/io/unroll.ts"
import { Ground, encodeScene } from "../src/gpu/encode.ts"
import { packScene } from "../src/render/scene.ts"
import { Stage } from "../src/render/stage.ts"

const engines: Kulture[] = []
const fresh = () => {
  const k = new Kulture(mkdtempSync(join(tmpdir(), "kulture-")))
  engines.push(k)
  return k
}
after(async () => { for (const k of engines) await k.close() })
const run = (k: Kulture, ...ops: object[]) => { const r = k.do({ ops } as any) as any; assert.ok(r.ok, JSON.stringify(r.error)); return r }
const fails = (k: Kulture, op: object, code: string, says?: RegExp) => { const r = k.do({ ops: [op] } as any) as any; assert.equal(r.ok, false, `debería fallar: ${JSON.stringify(op)}`); assert.equal(r.error.code, code, r.error.message); if (says) assert.match(`${r.error.message} ${r.error.hint ?? ""}`, says); return r.error }
const obj = (k: Kulture, t: number, id: string): Obj => stateAtTime(k.doc.state, t).objects.get(id)!
const near = (a: number, b: number, tol = 1e-9, what = "") => assert.ok(Math.abs(a - b) <= tol, `${what} ${a} frente a ${b}`)
const P = (k: Kulture, t: number, id: string) => evaluatedMesh(obj(k, t, id)).P
const same = (a: ArrayLike<number>, b: ArrayLike<number>, tol = 1e-9) => { assert.equal(a.length, b.length); for (let i = 0; i < a.length; i++) near(a[i], b[i], tol, `número ${i}`) }
const LINE = [[0, 0, 0], [1, 1, 0], [3, 0, 1]], BENT = [[0, 0, 0], [1, 1, 3], [3, 0, 1]], HALF = [[0, 0, 0], [1, 1, 1.5], [3, 0, 1]]

test("una lista de puntos va punto a punto: la curva, lo doblado por ella y el camino de un tubo", () => {
  const k = fresh(), still = fresh(), set = (points: number[][]) => [{ op: "curve.create", name: "l", points }, { op: "mesh.box", name: "x", size: [3, 0.1, 0.1], segments: [20, 1, 1] }, { op: "modifier.add", target: "x", type: "curve", along: "l" }, { op: "mesh.tube", name: "tubo", path: points, radius: 0.1 }, { op: "mesh.lathe", name: "torno", profile: points.map(([x, y]) => [0.1 + x, y]).concat([[0.1, 2]]) }]
  run(k, ...set(LINE), { op: "anim.tween", target: "l", set: { points: BENT }, duration: 2, ease: "linear" }, { op: "anim.keys", target: "tubo", keys: [{ time: 0, set: { path: LINE } }, { time: 2, set: { path: BENT }, ease: "linear" }] })
  run(still, ...set(HALF))
  same(P(k, 1, "x"), P(still, 0, "x"))
  same(P(k, 1, "tubo"), P(still, 0, "tubo"))
  // Con otro número de puntos no se puede ir poco a poco, y se dice
  fails(k, { op: "anim.tween", target: "l", set: { points: [[0, 0, 0], [1, 1, 1]] } }, "unsupported", /3 .* 2/)
  const q = (k.ask({ what: "curves", id: "l", count: 3 }) as any).curves.l.points
  assert.deepEqual(q.at, { "1.z": [0, 1.5, 3] })
})

test("un degradado de una capa va color a color, y uno solo de ellos también", () => {
  const k = fresh()
  run(k, { op: "material.create", name: "p", preset: "skin" })
  const was = k.doc.state.materials.get("p")!.layers!.find((l) => l.name === "zonas")!.set.color as unknown as string[]
  run(k, { op: "anim.tween", material: "p", set: { "zonas.color": ["#ff0000", "#00ff00", "#0000ff"] }, duration: 2, ease: "linear" })
  const at = (t: number) => stateAtTime(k.doc.state, t).materials.get("p")!.layers!.find((l) => l.name === "zonas")!.set.color as unknown as string[]
  assert.deepEqual(at(2), ["#ff0000", "#00ff00", "#0000ff"])
  for (const c of at(1)) assert.match(c, /^#[0-9a-f]{6}$/)
  run(k, { op: "anim.delete", material: "p", all: true }, { op: "anim.tween", material: "p", set: { "zonas.color.1": "#102030" }, duration: 1 })
  assert.deepEqual(at(1), [was[0], "#102030", was[2]])
})

test("un grabado gira sin deformarse, las vueltas que sean, con claves, con una cuenta y temblando", () => {
  const words = [{ op: "mesh.box", name: "x", size: 1 }, { op: "modifier.add", target: "x", type: "imprint", outline: { text: "HOLA", size: 0.2 }, at: [0, -0.5, 0], depth: 0.05 }]
  const k = fresh(), still = fresh(), drive = fresh()
  run(k, ...words, { op: "anim.tween", target: "x", set: { "imprint.turn": 360 }, duration: 4, ease: "linear" })
  run(drive, ...words, { op: "anim.drive", target: "x", set: { "imprint.turn": "time * 90" } })
  const wide = (m: ArrayLike<number>): number[] => { const lo = [9, 9], hi = [-9, -9]; for (let i = 0; i < m.length; i += 3) if (m[i + 1] < -0.505) [m[i], m[i + 2]].forEach((v, c) => { lo[c] = Math.min(lo[c], v); hi[c] = Math.max(hi[c], v) }); return [hi[0] - lo[0], hi[1] - lo[1]] }
  const [w, h] = wide(P(k, 0, "x"))
  for (const [t, a, b] of [[1, h, w], [2, w, h], [3, h, w], [4, w, h]]) { const got = wide(P(k, t, "x")); near(got[0], a, 1e-6); near(got[1], b, 1e-6); same(wide(P(drive, t, "x")), got, 1e-6) }
  // Lo mismo que girarlo a mano
  run(still, ...words, { op: "modifier.update", target: "x", type: "imprint", turn: 30 })
  run(k, { op: "anim.delete", target: "x", all: true }, { op: "anim.tween", target: "x", set: { "imprint.turn": 60 }, duration: 2, ease: "linear" })
  same(wide(P(k, 1, "x")), wide(P(still, 0, "x")), 1e-6)
  run(k, { op: "anim.delete", target: "x", all: true }, { op: "anim.shake", target: "x", set: { "imprint.turn": 20 } })
  assert.ok(Math.abs(wide(P(k, 0.4, "x"))[1] - h) + Math.abs(wide(P(k, 1.3, "x"))[1] - h) > 0.01, "el temblor no se nota")
})

test("un tubo hecho por una curva la sigue si se anima, en la película y en el archivo; y un guion que la mira, también", () => {
  const k = fresh(), still = fresh(), made = (points: number[][]) => [{ op: "curve.create", name: "l", points }, { op: "mesh.tube", name: "x", path: { curve: "l" }, radius: 0.1 }]
  run(k, ...made(LINE), { op: "anim.tween", target: "l", set: { "points.1": [1, 1, 3] }, duration: 2, ease: "linear" })
  run(still, ...made(HALF))
  same(P(k, 1, "x"), P(still, 0, "x"))
  assert.ok(filmOf(k.doc.state, 10)!.reels.some((r) => r.id === "x" && r.what === "shape"), "en el visor se queda quieto")
  assert.ok(Object.keys(unrolled(k.doc.state)!.state.objects.get("x")!.morphs!.keys).length > 0, "en el archivo se queda quieto")
  // La curva entera, y con el tubo aparte
  run(k, { op: "anim.delete", target: "l", all: true }, { op: "anim.tween", target: "l", move: [0, 0, 5], duration: 2, ease: "linear" })
  const a = P(k, 0, "x"), b = P(k, 2, "x"), ta = obj(k, 0, "x").t, tb = obj(k, 2, "x").t
  for (let i = 0; i < a.length; i++) near(b[i] + tb[i % 3], a[i] + ta[i % 3] + (i % 3 === 2 ? 5 : 0), 1e-6)
  const c = fresh()
  run(c, { op: "mesh.box", name: "mesa", size: [1, 1, 0.1], at: [0, 0, 0.5] }, { op: "component.create", name: "lampara", script: "const b = bounds('mesa')\nmesh.cylinder('pie', { radius: 0.05, height: 0.4, at: [0, 0, b.max.z + 0.2] })" }, { op: "anim.tween", target: "mesa", move: [0, 0, 1], duration: 2, ease: "linear" })
  near(obj(c, 1, "pie").t[2] - obj(c, 0, "pie").t[2], 0.5, 1e-6)
})

test("lo que no sale con las medidas de un momento se queda como la última vez que salía, y se avisa", () => {
  const k = fresh()
  run(k, { op: "component.create", name: "c", script: "const { n = 1 } = args\ncheck(n < 3 || n > 4, 'entre tres y cuatro no')\nmesh.box('b', { size: n })" })
  const r = run(k, { op: "anim.tween", target: "c", set: { n: 6 }, duration: 2, ease: "linear" })
  assert.ok(r.warnings.some((w: string) => /no sale/.test(w) && /entre tres y cuatro/.test(w)), JSON.stringify(r.warnings))
  const size = (t: number) => { const { min, max } = evaluatedMesh(obj(k, t, "b")).bbox(); return max[0] - min[0] }
  near(size(0.6), 2.5, 1e-6)
  for (const t of [0.85, 1, 1.15]) { const s = size(t); assert.ok(s > 2.85 && s <= 3, `en ${t} mide ${s}`) }
  near(size(1.6), 5, 1e-6)
  // Pedirlo en otro orden da lo mismo
  const again = fresh()
  run(again, { op: "component.create", name: "c", script: "const { n = 1 } = args\ncheck(n < 3 || n > 4, 'entre tres y cuatro no')\nmesh.box('b', { size: n })" }, { op: "anim.tween", target: "c", set: { n: 6 }, duration: 2, ease: "linear" })
  const { min, max } = evaluatedMesh(obj(again, 1, "b")).bbox()
  near(max[0] - min[0], size(1), 1e-12)
  assert.ok((k.ask({ what: "motion" }) as any).problems.some((p: any) => p.what === "no sale con esas medidas" && p.objects[0] === "c"))
})

test("lo que se deja animado en vano se dice al momento y sale en los problemas", () => {
  const says = (r: any, what: RegExp) => assert.ok((r.warnings ?? []).some((w: string) => what.test(w)), JSON.stringify(r.warnings)), idle = (k: Kulture) => (k.ask({ what: "motion" }) as any).problems.filter((p: any) => p.what === "no hace nada").length
  const a = fresh()
  run(a, { op: "mesh.cylinder", name: "x", radius: 0.2, height: 1 }, { op: "anim.tween", target: "x", set: { radius: 0.5 }, duration: 2 })
  says(run(a, { op: "mesh.extrude", target: "x", faces: "top", distance: 0.5 }), /radius.*editado a mano/)
  assert.equal(idle(a), 1)
  // Una vez basta: la orden siguiente ya no lo repite
  assert.equal(run(a, { op: "object.transform", target: "x", move: [1, 0, 0] }).warnings, undefined)
  const b = fresh()
  run(b, { op: "component.create", kind: "chair", name: "s" }, { op: "anim.keys", target: "s", keys: [{ time: 0, set: { width: 0.45 } }, { time: 1, set: { width: 0.6 } }] })
  says(run(b, { op: "component.detach", target: "s" }), /width.*componente/)
  const c = fresh()
  run(c, { op: "mesh.box", name: "x" }, { op: "modifier.add", target: "x", type: "bevel", width: 0.05 }, { op: "anim.drive", target: "x", set: { "bevel.width": "0.1 * time" } })
  says(run(c, { op: "modifier.remove", target: "x", type: "bevel" }), /bevel\.width.*modificador/)
  assert.equal(idle(c), 1)
})

test("con dos modificadores iguales sin nombre, vale el nombre que dice ask, y su valor lo lee otra cuenta de lo mismo", () => {
  const k = fresh()
  run(k, { op: "mesh.box", name: "x" }, { op: "modifier.add", target: "x", type: "bevel", width: 0.05 }, { op: "modifier.add", target: "x", type: "bevel", width: 0.01 })
  for (const n of ["bevel.width", "bevel.2.width", "bevel.1.width"]) run(k, { op: "anim.tween", target: "x", set: { [n]: 0.02 }, duration: 1 })
  assert.deepEqual(obj(k, 1, "x").modifiers.map((m: any) => m.width), [0.02, 0.02])
  run(k, { op: "anim.drive", target: "x", set: { "position.z": "get('x', 'bevel.2.width') * 10" } })
  near(obj(k, 1, "x").t[2], 0.2)
  fails(k, { op: "anim.tween", target: "x", set: { "bevel.3.width": 0.2 } }, "bad_params")
})

test("una orden que reparte lo que se le pide en otros valores no se deja mandar con una cuenta, y lo explica", () => {
  const k = fresh()
  run(k, { op: "mesh.box", name: "x", size: 0.2 }, { op: "modifier.add", target: "x", type: "array", count: 3, offset: [0.3, 0, 0] })
  fails(k, { op: "anim.drive", target: "x", set: { "array.fit": "2 + time" } }, "bad_params", /array\.offset/)
  run(k, { op: "anim.tween", target: "x", set: { "array.fit": 3 }, duration: 2 })
})

test("qué manda en cada cosa se puede preguntar", () => {
  const k = fresh()
  run(k, { op: "mesh.box", name: "x" }, { op: "mesh.box", name: "y", at: [3, 0, 0] }, { op: "light.create", name: "luz", type: "point", at: [0, 0, 3] }, { op: "anim.rule", target: "x", type: "distance", to: "y", max: 1.5, influence: 0.5 }, { op: "anim.drive", target: "luz", set: { power: "100 * dist('x', 'y')" } })
  // Aunque no se mueva nada todavía
  const still = k.ask({ what: "motion" }) as any
  assert.deepEqual(still.bound.map((b: any) => b.id), ["x", "luz"])
  run(k, { op: "anim.tween", target: "y", move: [1, 0, 0] })
  const q = Object.fromEntries((k.ask({ what: "motion" }) as any).moving.map((m: any) => [m.id, m]))
  assert.deepEqual(q.luz.drives, { power: "100 * dist('x', 'y')" })
  assert.equal(q.x.rules[0].type, "distance")
  assert.match(q.x.rules[0].does, /1\.5 m de "y"/)
  assert.equal(q.x.rules[0].influence, 0.5)
  assert.match((k.ask({ what: "object", id: "x" }) as any).motion.rules[0].does, /"y"/)
})

test("retocar claves: estirar sin decir cuál, dar la vuelta con su ritmo e insertar sin que cambie", () => {
  const Z = (k: Kulture, t: number) => obj(k, t, "x").t[2], made = (ease?: any) => { const k = fresh(); run(k, { op: "mesh.box", name: "x", size: 0.2 }, { op: "anim.keys", target: "x", clip: "c", keys: [{ time: 0, position: [0, 0, 0] }, { time: 1, position: [0, 0, 1], ...(ease ? { ease } : {}) }] }); return k }
  const a = made("linear")
  run(a, { op: "anim.edit", target: "x", stretch: 2 })
  near(Z(a, 1), 0.5)
  run(a, { op: "anim.edit", target: "x", shift: 1 })
  near(Z(a, 2), 0.5)
  const T = [0, 0.1, 0.25, 0.4, 0.5, 0.75, 0.9, 1]
  for (const e of ["in", "cubic-in", "bounce", "step", "spring", { steps: 3 }, [0.9, 0, 1, 0.2], { bounce: 2, keep: 0.4 }, { anticipate: 0.2, overshoot: 0 }, { points: [[0, 0], [0.2, 0.9], [1, 1]] }, "smooth"] as any[]) {
    const k = made(e), was = T.map((t) => Z(k, 1 - t)), on = T.map((t) => Z(k, t))
    run(k, { op: "anim.edit", target: "x", insert: [0.3, 0.62] })
    T.forEach((t, i) => near(Z(k, t), on[i], 1e-7, `al insertar con ${JSON.stringify(e)} en ${t}:`))
    run(k, { op: "anim.edit", target: "x", reverse: true })
    T.forEach((t, i) => near(Z(k, t), was[i], 1e-7, `del revés con ${JSON.stringify(e)} en ${t}:`))
    const m = fresh()
    run(m, { op: "mesh.box", name: "x", size: 0.2 }, { op: "anim.tween", target: "x", move: [0, 0, 1], duration: 1, ease: e, name: "m" }, { op: "anim.edit", target: "x", move: "m", reverse: true })
    T.forEach((t, i) => near(Z(m, t), was[i], 1e-7, `un movimiento del revés con ${JSON.stringify(e)} en ${t}:`))
  }
  // Las que pasan sin pararse, con las de al lado, y con mandos
  const k = fresh()
  run(k, { op: "mesh.box", name: "x", size: 0.2 }, { op: "anim.keys", target: "x", loop: true, keys: [{ time: 0, position: [0, 0, 0] }, { time: 0.5, position: [1, 0, 2] }, { time: 1, position: [3, 1, 2.5], out: [0.3, [0, 0, 1]] }, { time: 1.7, position: [3, 2, 0] }, { time: 2, position: [0, 0, 0], ease: "linear" }] })
  const S = Array.from({ length: 81 }, (_, i) => i / 40), on = S.map((t) => obj(k, t, "x").t)
  run(k, { op: "anim.edit", target: "x", insert: [0.2, 0.31, 0.7, 1.2, 1.9] })
  S.forEach((t, i) => obj(k, t, "x").t.forEach((v, c) => near(v, on[i][c], 1e-7, `en ${t}:`)))
  // Horneado solo un rato: fuera de él, todo igual
  run(k, { op: "anim.edit", target: "x", bake: 30, range: [0.5, 1] })
  S.forEach((t, i) => { if (t <= 0.5 || t >= 1) obj(k, t, "x").t.forEach((v, c) => near(v, on[i][c], 1e-7, `horneado, en ${t}:`)) })
})

test("en un esqueleto, insertar no cambia el movimiento; y simplificar no se pasa de lo que se pide", () => {
  const k = fresh(), bones = (a: number) => Object.fromEntries(k.doc.state.objects.get("e")!.rig!.bones.map((b) => [b.name, { rotate: [a, 0, 0] }]))
  run(k, { op: "rig.create", name: "e", template: "chain", from: [0, 0, 0], to: [0, 0, 1], count: 5 }, { op: "anim.create", target: "e", name: "c", duration: 2 })
  for (const [t, a] of [[0, 0], [0.7, 50], [1.2, -20], [2, 0]]) run(k, { op: "rig.pose", target: "e", bones: bones(a) }, { op: "anim.key", target: "e", clip: "c", time: t })
  const r = run(k, { op: "anim.edit", target: "e", clip: "c", insert: [0.3, 1] }).results[0]
  assert.ok(r.moved.mm < 1, `se aparta ${r.moved.mm} mm`)
  assert.ok(r.keys.after <= 12, `${r.keys.after} claves`)
  const f = (t: number) => [Math.sin(t * 9), 0.5 * Math.cos(t * 13), 0.2 * Math.sin(t * 21)], x = fresh()
  run(x, { op: "mesh.box", name: "x", size: 0.1 }, { op: "anim.keys", target: "x", keys: Array.from({ length: 361 }, (_, i) => ({ time: i / 120, position: f(i / 120), ease: "linear" })) })
  const at = (t: number) => obj(x, t, "x").t, was = Array.from({ length: 1440 }, (_, i) => at(i / 480))
  run(x, { op: "anim.edit", target: "x", simplify: 0.001 })
  assert.ok(Math.max(...was.map((p, i) => { const q = at(i / 480); return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) })) <= 1.01e-3)
})

test("los ritmos nuevos: el salto al empezar, del revés y a trozos; y una clave por eje con su propio ritmo", () => {
  assert.deepEqual(readPace("steps(4, start)"), { steps: 4, start: true })
  assert.deepEqual([0.01, 0.25, 0.26, 0.99].map((x) => pace(readPace("steps(4, start)"), x)), [0.25, 0.25, 0.5, 1])
  assert.throws(() => readPace("steps(4, sideways)"))
  for (const e of ["cubic-in", "expo-out", "bounce", "elastic-in-out", { spring: 3, damp: 4 }, { bezier: [0.3, 0, 0.2, 1] }, { points: [[0, 0], [0.4, 1.1], [1, 1]] }] as Pace[]) for (const x of [0.1, 0.37, 0.5, 0.82]) { near(pace(flipped(e), x), 1 - pace(e, 1 - x), 1e-9, JSON.stringify(e)); near(pace(sliceOf(sliceOf(e, 0.2, 0.9), 0.5, 1), x), (pace(e, 0.55 + 0.35 * x) - pace(e, 0.55)) / (pace(e, 0.9) - pace(e, 0.55)), 1e-7, JSON.stringify(e)) }
  const k = fresh()
  run(k, { op: "mesh.box", name: "x", size: 0.2, at: [0, 5, 0] }, { op: "anim.keys", target: "x", keys: [{ time: 0, set: { "position.x": 0, "position.z": 0 } }, { time: 1, set: { "position.z": 1 }, ease: "cubic-out" }, { time: 2, set: { "position.x": 4 }, ease: "linear" }] })
  const p = obj(k, 0.5, "x").t
  near(p[0], 1); near(p[1], 5); near(p[2], 0.875)
  // Se guarda y se abre igual
  const file = "ejes.kulture.json"
  k.io({ action: "save", file }); k.io({ action: "open", file, force: true })
  same(obj(k, 0.5, "x").t, p)
  fails(k, { op: "anim.keys", target: "x", keys: [{ time: 0, set: { "position.z": "alto" } }] }, "bad_params", /número/)
})

test("tomar impulso desde el cero de un sitio es ir hacia atrás, y un ángulo tiembla hacia los dos lados", () => {
  const k = fresh()
  run(k, { op: "mesh.box", name: "x" }, { op: "anim.keys", target: "x", keys: [{ time: 0, position: [0, 0, 0] }, { time: 1, position: [1, 0, 0], ease: "back-in" }] })
  near(obj(k, 0.5, "x").t[0], pace("back-in", 0.5))
  run(k, { op: "modifier.add", target: "x", type: "deform", kind: "twist", angle: 0 }, { op: "anim.shake", target: "x", set: { "deform.angle": 20 } })
  const seen = Array.from({ length: 40 }, (_, i) => (obj(k, i / 10, "x").modifiers[0] as any).angle as number)
  assert.ok(Math.min(...seen) < -2 && Math.max(...seen) > 2, seen.join())
  // Lo que nunca es negativo sigue sin serlo
  run(k, { op: "light.create", name: "l", type: "point", at: [0, 0, 2], power: 0 }, { op: "anim.keys", target: "l", keys: [{ time: 0, power: 0 }, { time: 1, power: 100, ease: "back-in" }] })
  assert.equal(obj(k, 0.5, "l").light!.power, 0)
})

test("un mando más largo que su tramo se acorta él solo, como en Blender", () => {
  // Blender 5.2, dos claves a 24 fotogramas con los mandos libres: el de salida mide 36 y el de llegada 6
  const k = fresh()
  run(k, { op: "mesh.box", name: "x" }, { op: "anim.keys", target: "x", keys: [{ time: 0, set: { "position.x": 0 }, out: [1.5, 0] }, { time: 1, set: { "position.x": 1 }, in: [-0.25, 0] }] })
  // Con el de salida recortado a 1: x(u) = 3v²u·1 + 3vu²·0,75 + u³, y(u) = 3vu² + u³
  for (const u of [0.2, 0.5, 0.8]) { const v = 1 - u; near(obj(k, 3 * v * v * u + 3 * v * u * u * 0.75 + u ** 3, "x").t[0], 3 * v * u * u + u ** 3, 1e-9) }
})

test("las marcas cambian de nombre con las cuentas que las nombran, y al quitarlas esas cuentas se quedan con su segundo", () => {
  const k = fresh(), z = (t: number) => obj(k, t, "x").t[2]
  run(k, { op: "mesh.box", name: "x" }, { op: "anim.mark", name: "golpe", time: 1 }, { op: "anim.drive", target: "x", set: { "position.z": "time > mark('golpe') ? 1 : 0" } }, { op: "anim.mark", name: "golpe", rename: "impacto" }, { op: "anim.mark", name: "impacto", time: 2 })
  assert.deepEqual([z(1.5), z(2.5)], [0, 1])
  assert.match(run(k, { op: "anim.mark", name: "impacto", remove: true }).warnings[0], /impacto.*2/)
  assert.deepEqual([z(1.5), z(2.5)], [0, 1])
  fails(k, { op: "anim.mark", name: "nada", rename: "otra" }, "not_found")
})

test("preguntar por una cosa no rehace las demás: con un componente animado delante, sus curvas salen igual", () => {
  const k = fresh()
  run(k, { op: "component.create", kind: "stairs", name: "s" }, { op: "anim.tween", target: "s", set: { height: 4 }, duration: 4, ease: "linear" }, { op: "light.create", name: "l", type: "point", at: [0, 0, 2], power: 100 }, { op: "anim.tween", target: "l", power: 0, duration: 4, ease: "linear" })
  const from = performance.now(), q = k.ask({ what: "curves", count: 3 }) as any
  // Rehacer la escalera en cada una de las 481 muestras son segundos
  assert.ok(performance.now() - from < 1500, `${performance.now() - from} ms`)
  assert.deepEqual(q.curves.l.power.at, [100, 50, 0])
  near(q.curves.s.height.at[1], (q.curves.s.height.at[0] + 4) / 2, 1e-3)
})

test("un taladro que avanza se ve hasta el final en el archivo, aunque cambie de caras en cada fotograma", () => {
  const k = fresh()
  run(k, { op: "mesh.box", name: "a", size: 1 }, { op: "mesh.cylinder", name: "b", radius: 0.1, height: 3 }, { op: "modifier.add", target: "a", type: "boolean", tool: "b", mode: "difference" }, { op: "anim.tween", target: "b", move: [0.4, 0, 0], duration: 3, ease: "linear" })
  const u = unrolled(k.doc.state)!
  assert.deepEqual(u.lost, [])
  for (const t of [0, 0.7, 1.6, 2.2, 3]) { const seen = [...u.at(t).objects.values()].filter((o) => o.id.startsWith("a~") && o.visible); assert.equal(seen.length, 1, `en ${t} se ven ${seen.length}`); same(seen[0].mesh!.bbox().max, [0.5, 0.5, 0.5], 1e-6); assert.equal(seen[0].mesh!.nv, evaluatedMesh(obj(k, t, "a")).nv) }
})

test("con longitud y huso, la hora es la del reloj de ese sitio; y el sol que se mueve se le puede preguntar", () => {
  // Orto y ocaso (el borde de arriba en el horizonte, con la refracción: −0,833°) de los almanaques, al minuto
  const at = (day: number, latitude: number, longitude: number, utc: number, hour: number) => sunAt({ hour, day, latitude, longitude, utc, north: 180 }).elevation + 0.833
  for (const [day, lat, lon, utc, up, down] of [[361, 40.4168, -3.7038, 1, 8 + 37 / 60, 17 + 54.5 / 60], [172, 40.4168, -3.7038, 2, 6 + 44.5 / 60, 21 + 48 / 60], [355, -34.6037, -58.3816, -3, 5 + 37 / 60, 20 + 5.7 / 60]]) for (const [h, way] of [[up, 1], [down, -1]]) {
    const m = 2 / 60
    assert.ok(at(day, lat, lon, utc, h - m) * way < 0 && at(day, lat, lon, utc, h + m) * way > 0, `día ${day}, a ${lat}°: ${h}`)
  }
  const k = fresh()
  run(k, { op: "scene.environment", hour: 17, day: 361, latitude: 40.4168, longitude: -3.7038, utc: 1 }, { op: "anim.tween", target: "scene", hour: 19, duration: 2, ease: "linear" }, { op: "light.create", name: "farol", type: "point", at: [0, 0, 2] }, { op: "anim.drive", target: "farol", set: { power: "scene('sunElevation') < -0.8 ? 60 : 0" } })
  assert.deepEqual([0.5, 1.5].map((t) => obj(k, t, "farol").light!.power), [0, 60])
})

test("el cielo con nubes de un vídeo cambia con la hora, y no solo la luz", () => {
  const k = fresh()
  run(k, { op: "scene.environment", preset: "sky", hour: 12, latitude: 40, clouds: 0.3 }, { op: "scene.set", background: "environment", exposure: 0 }, { op: "mesh.box", name: "b" }, { op: "anim.tween", target: "scene", hour: 20, duration: 1, ease: "linear" })
  // Un rodaje escribe cada fotograma encima del anterior y deja lo que cree que no cambia
  const stage = new Stage(), seen = [0, 0.5, 1].map((t) => {
    const { scene } = packScene(stateAtTime(k.doc.state, t), { width: 64, height: 48, view: { azimuth: 30, elevation: 10 }, worth: 500, stage })
    void scene.bvh
    const { data } = encodeScene(scene, new Ground(scene)), all = Array.from(scene.envMap!.veil!.cloud.slice(4000, 4040))
    return { words: data.u.slice(0, data.n), all }
  })
  stage.close()
  const has = (w: Uint32Array, l: number[]): boolean => { for (let i = 0; i + l.length <= w.length; i++) if (w[i] === l[0] && l.every((v, j) => w[i + j] === v)) return true; return false }
  assert.notDeepEqual(seen[0].all, seen[2].all)
  for (const s of seen) assert.ok(has(s.words, s.all), "el cielo de ese instante no llega a la tarjeta")
})
