// Que una cosa mande sobre otra: cuentas (anim.drive) y reglas (anim.rule), contra la fórmula que tendría que salir; que se vean igual al mirar sin tiempo,
// que un corro se diga entero y que a mil cosas atadas un fotograma no les cueste.

import { test, after } from "node:test"
import assert from "./asegura.ts"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Kulture } from "../src/engine.ts"
import { type State, worldBox, worldCurve, worldMatrix } from "../src/core/doc.ts"
import { atRest, stateAtTime } from "../src/core/time.ts"
import { evalPose } from "../src/rig/rig.ts"
import { type Vec3, m4, v3 } from "../src/math/vec.ts"

const engines: Kulture[] = []
const fresh = () => { const k = new Kulture(mkdtempSync(join(tmpdir(), "kulture-"))); engines.push(k); return k }
after(async () => { for (const k of engines) await k.close() })
const run = (k: Kulture, ...ops: object[]) => { const r = k.do({ ops } as any) as any; assert.ok(r.ok, JSON.stringify(r.error)); return r }
const fails = (k: Kulture, op: object, says: RegExp) => { const r = k.do({ ops: [op] } as any) as any; assert.equal(r.ok, false, `debería fallar: ${JSON.stringify(op)}`); assert.match(`${r.error.message} ${r.error.hint ?? ""}`, says); return r.error }
const at = (k: Kulture, t: number) => stateAtTime(k.doc.state, t)
const place = (s: State, id: string) => m4.decompose(worldMatrix(s, s.objects.get(id)!))
const near = (a: readonly number[], b: readonly number[], tol = 1e-6, what = "") => { for (let i = 0; i < b.length; i++) assert.ok(Math.abs(a[i] - b[i]) <= tol, `${what} [${a}] frente a [${b}]`) }
const bone = (s: State, id: string, name: string): [Vec3, Vec3] => { const o = s.objects.get(id)!, p = evalPose(o.rig!.bones, o.rig!.pose), i = p.index.get(name)!, W = worldMatrix(s, o); return [m4.point(W, p.head[i]), m4.point(W, p.tail[i])] }
const box = (name: string, p: number[], size: unknown = 0.4) => ({ op: "mesh.box", name, size, at: p })

test("una rueda gira lo que anda el coche, sin una clave", () => {
  const k = fresh()
  run(k, box("coche", [0, 0, 0.6], [1, 2, 0.6]), { op: "mesh.cylinder", name: "rueda", radius: 0.3, height: 0.2, at: [0.6, 0, 0.3], rotate: [0, 90, 0] }, { op: "anim.tween", target: "coche", move: [0, -6, 0], duration: 4 })
  const r = run(k, { op: "anim.drive", target: "rueda", set: { "turn.z": "travel('coche') / 0.3 * 57.29577951", position: "pos('coche') + [0.6, 0, -0.3]" } }).results[0]
  near([r.gives["turn.z"].at(-1)], [(6 / 0.3) * 57.29577951], 1)
  for (const t of [0, 0.6, 2, 4]) {
    const s = at(k, t), y = place(s, "coche").t[1]
    near(place(s, "rueda").t, [0.6, y, 0.3])
    // Un punto de la llanta ha girado exactamente lo rodado
    const p = v3.sub(m4.point(worldMatrix(s, s.objects.get("rueda")!), [0.3, 0, 0]), place(s, "rueda").t as Vec3), q = v3.sub(m4.point(worldMatrix(at(k, 0), at(k, 0).objects.get("rueda")!), [0.3, 0, 0]), [0.6, 0, 0.3]), a = -y / 0.3
    near([v3.dot(p, q) / 0.09], [Math.cos(a)], 1e-3)
  }
})

test("una cuenta lee gestos, giros, valores y hace un rato; y cambia si cambia lo de que depende", () => {
  const k = fresh()
  run(k, box("a", [0, 0, 0]), box("b", [3, 0, 0]), { op: "anim.tween", target: "a", move: [4, 0, 0], duration: 4, ease: "linear" }, { op: "mesh.sphere", name: "s", radius: 0.5, at: [0, 5, 0] }, { op: "light.create", name: "l", type: "point", power: 100, at: [0, 0, 3] })
  run(k, { op: "anim.drive", target: "b", set: { position: "pos('a', time - 1) + [0, 1, 0]", scale: "1 + time" } }, { op: "anim.drive", target: "s", set: { radius: "remap(dist('s', 'a'), 5, 10, 0.5, 1)" } }, { op: "anim.drive", target: "l", set: { power: "value * (1 + 0.5 * sin(time))" } })
  near(place(at(k, 3), "b").t, [2, 1, 0])
  near(place(at(k, 3), "b").s, [4, 4, 4])
  near([at(k, 2).objects.get("l")!.light!.power], [100 * (1 + 0.5 * Math.sin(2))])
  const s = at(k, 4), d = Math.hypot(4, 5), wide = worldBox(s, s.objects.get("s")!)
  near([(wide.max[2] - wide.min[2]) / 2], [0.5 + ((d - 5) / 5) * 0.5], 1e-3)
  // Otro recorrido, y lo que depende va detrás
  run(k, { op: "anim.tween", target: "a", move: [0, 0, 8], duration: 4, ease: "linear", name: "mover" })
  near(place(at(k, 3), "b").t, [0, 1, 4])
  // Cambiar el nombre de aquello de lo que depende no rompe la cuenta
  run(k, { op: "object.set", target: "a", name: "guia" })
  near(place(at(k, 3), "b").t, [0, 1, 4])
})

test("lo que se persigue se dice con toda la cadena, y lo que no existe también", () => {
  const k = fresh()
  run(k, box("a", [0, 0, 0]), box("b", [1, 0, 0]), box("c", [2, 0, 0]), { op: "anim.drive", target: "a", set: { position: "pos('b')" } }, { op: "anim.rule", target: "b", type: "copy", of: "c" })
  assert.match(fails(k, { op: "anim.drive", target: "c", set: { "position.x": "pos('a').x" } }, /sin fin/).message, /"c".*"a".*"b".*"c"/)
  fails(k, { op: "anim.rule", target: "c", type: "distance", to: "a", max: 1 }, /sin fin|perseguirían/)
  // Mirarse a sí mismo sin perseguirse sí vale
  run(k, { op: "anim.drive", target: "c", set: { "position.z": "value + 0.5" } })
  near(place(atRest(k.doc.state), "a").t, [2, 0, 0.5])
  fails(k, { op: "anim.drive", target: "c", set: { "position.x": "pos('zz').x" } }, /zz/)
  fails(k, { op: "anim.drive", target: "c", set: { "position.x": "sen(time)" } }, /sin/)
  fails(k, { op: "anim.drive", target: "c", set: { position: "[0, 0, 1]" } }, /position\.z/)
  fails(k, { op: "anim.drive", target: "c", set: { rotation: "3" } }, /lista de 3/)
})

test("copiar: encima, guardando la distancia, por ejes y a medias", () => {
  const k = fresh()
  run(k, box("g", [5, 0, 0]), { op: "anim.keys", target: "g", keys: [{ time: 0, position: [5, 0, 0], rotation: [0, 0, 0] }, { time: 2, position: [5, 3, 1], rotation: [0, 0, 90] }] }, box("p", [6, 0, 0]), box("q", [6, 0, 0]), box("m", [0, 0, 0]))
  run(k, { op: "anim.rule", target: "p", type: "copy", of: "g" }, { op: "anim.rule", target: "q", type: "copy", of: "g", keep: true }, { op: "anim.rule", target: "m", type: "copy", of: "g", copy: "position", axes: ["y"], influence: 0.5 })
  const s = at(k, 2)
  near(place(s, "p").t, [5, 3, 1])
  near(place(s, "p").r, [0, 0, 90])
  // Un metro a su derecha y él ha girado 90°: ahora está un metro más allá en y
  near(place(s, "q").t, [5, 4, 1])
  near(place(s, "q").r, [0, 0, 90])
  near(place(s, "m").t, [0, 1.5, 0])
  // Cuánto manda, animado
  run(k, { op: "anim.tween", target: "m", set: { "copy.influence": 0 }, start: 0, end: 2, ease: "linear" })
  near(place(at(k, 1), "m").t, [0, 0.25 * place(at(k, 1), "g").t[1], 0], 1e-6)
  near(place(s, "p").t, [5, 3, 1])
})

test("distancia, topes, suelo y plano", () => {
  const k = fresh()
  run(k, box("ana", [0, 0, 0]), { op: "anim.tween", target: "ana", move: [10, 0, 0], duration: 2, ease: "linear" }, box("perro", [0, -1, 0]), { op: "anim.rule", target: "perro", type: "distance", to: "ana", max: 1.5 })
  for (const t of [0, 1, 2]) { const s = at(k, t), d = v3.dist(place(s, "ana").t as Vec3, place(s, "perro").t as Vec3); assert.ok(d <= 1.5 + 1e-9, `${d}`); if (t) near([d], [1.5]) }
  run(k, box("mueble", [0, 5, 1], 1), box("cajon", [0, 5, 1], 0.3), { op: "object.parent", target: "cajon", parent: "mueble" }, { op: "object.transform", target: "mueble", rotate: [0, 0, 90] }, { op: "anim.tween", target: "cajon", move: [3, 0, 0], duration: 2, ease: "linear" }, { op: "anim.rule", target: "cajon", type: "limit", position: { x: [0, 0.4] } })
  // El mueble está girado: el tope va con sus ejes, no con los del mundo
  near(place(at(k, 2), "cajon").t, [0, 5.4, 1], 1e-6)
  run(k, { op: "mesh.sphere", name: "bola", radius: 0.5, at: [20, 0, 3] }, { op: "anim.tween", target: "bola", move: [0, 0, -4], duration: 2 }, { op: "anim.rule", target: "bola", type: "floor" })
  const s = at(k, 2), b = worldBox(s, s.objects.get("bola")!)
  near([b.min[2]], [0], 1e-6)
  run(k, box("ficha", [30, 0, 3]), { op: "anim.rule", target: "ficha", type: "plane", at: [0, 0, 0.8], normal: "z" })
  near(place(atRest(k.doc.state), "ficha").t, [30, 0, 0.8])
})

test("mirar, estirarse hasta otro, ir por una curva y pegarse a una superficie", () => {
  const k = fresh()
  run(k, box("m", [0, 0, 0], 0.2), { op: "anim.keys", target: "m", keys: [{ time: 0, position: [3, 0, 2] }, { time: 2, position: [-2, 4, 5] }] }, { op: "mesh.cylinder", name: "muelle", radius: 0.1, height: 1, at: [0, 5, 0.5] }, { op: "anim.rule", target: "muelle", type: "stretch", from: [0, 5, 0], to: "m", volume: 1 }, box("ojo", [0, -4, 1]), { op: "anim.rule", target: "ojo", type: "aim", at: "m" })
  for (const t of [0, 0.7, 2]) {
    const s = at(k, t), W = worldMatrix(s, s.objects.get("muelle")!), to = place(s, "m").t as Vec3, o = s.objects.get("muelle")!, { min, max } = o.mesh!.bbox(), mid = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2]
    near(m4.point(W, [mid[0], mid[1], min[2]]), [0, 5, 0], 1e-6)
    near(m4.point(W, [mid[0], mid[1], max[2]]), to, 1e-6)
    const { s: k3 } = m4.decompose(W)
    near([k3[0] * k3[1] * k3[2]], [1], 1e-6, "conserva lo que ocupa")
    const eye = worldMatrix(s, s.objects.get("ojo")!), look = v3.norm(m4.dir(eye, [0, -1, 0])), want = v3.norm(v3.sub(to, m4.point(eye, [0, 0, 0])))
    near(look, want, 1e-6)
  }
  run(k, { op: "curve.create", name: "via", points: [[0, 0, 0], [10, 0, 0], [10, 10, 0]] }, box("v", [0, 0, 0]), { op: "anim.rule", target: "v", type: "path", along: "via", at: "time / 4" })
  near(place(at(k, 1), "v").t, [5, 0, 0])
  near(place(at(k, 3), "v").t, [10, 5, 0])
  run(k, { op: "mesh.sphere", name: "roca", radius: 2, at: [20, 0, 0], segments: 64, rings: 32 }, box("bicho", [20, 0, 5], 0.2), { op: "anim.tween", target: "bicho", move: [5, 0, -5], duration: 4, ease: "linear" }, { op: "anim.rule", target: "bicho", type: "surface", on: "roca", align: "bottom" })
  for (const t of [0, 1.3, 2, 4]) near([v3.dist(place(at(k, t), "bicho").t as Vec3, [20, 0, 0])], [2.1], 0.01)
})

test("los huesos también siguen reglas: una fila tendida por una curva, uno que mira, uno que copia", () => {
  const k = fresh()
  run(k, { op: "rig.create", name: "cola", template: "chain", from: [0, 0, 0], to: [0, 0, 3], count: 6, prefix: "c" }, { op: "curve.create", name: "onda", points: [[0, 0, 0], [1, 0, 1], [0, 0, 2], [1, 0, 3]], curve: 12 }, { op: "anim.rule", target: "cola", type: "path", bone: "c.6", chain: 6, along: "onda" })
  const s = atRest(k.doc.state), w = worldCurve(s, s.objects.get("onda")!)
  for (let i = 1; i <= 6; i++) { const [h, t] = bone(s, "cola", `c.${i}`); let off = Infinity; for (let x = 0; x <= w.length; x += 0.002) off = Math.min(off, v3.dist(w.at(x).p, t)); assert.ok(off < 0.002, `c.${i} a ${off}`); near([v3.dist(h, t)], [0.5], 1e-6) }
  run(k, { op: "anim.delete", target: "cola", rule: "path" }, box("mosca", [2, 0, 3], 0.1), { op: "anim.tween", target: "mosca", to: [-2, 1, 3], duration: 2 }, { op: "anim.rule", target: "cola", type: "aim", bone: "c.3", at: "mosca" })
  for (const t of [0, 0.8, 2]) { const s = at(k, t), [h, q] = bone(s, "cola", "c.3"); near(v3.norm(v3.sub(q, h)), v3.norm(v3.sub(place(s, "mosca").t as Vec3, h)), 1e-6) }
  // Un hueso por una cuenta, y otro objeto que lo lee
  run(k, { op: "anim.drive", target: "cola", set: { "c.1.x": "30 * time" } }, box("aguja", [5, 0, 0]), { op: "anim.drive", target: "aguja", set: { "rotation.z": "bend('cola', 'c.1')" } })
  near([place(at(k, 1.5), "aguja").r[2]], [45], 1e-6)
})

test("en un hueso: estirarse hasta un punto, no alejarse, no pasar de un ángulo y posarse en una malla", () => {
  const make = (rule: object) => { const k = fresh(); run(k, { op: "rig.create", name: "b", template: "chain", from: [0, 0, 0], to: [0, 0, 2], count: 4, prefix: "h" }, box("meta", [1, 0, 1.5], 0.1), { op: "mesh.sphere", name: "roca", radius: 0.5, at: [1.2, 0, 1.5], segments: 64, rings: 32 }, { op: "anim.rule", target: "b", ...rule }); return atRest(k.doc.state) }
  near(bone(make({ type: "stretch", bone: "h.4", to: "meta" }), "b", "h.4")[1], [1, 0, 1.5], 1e-6)
  const d = make({ type: "distance", bone: "h.3", to: "meta", max: 0.5 }), [h] = bone(d, "b", "h.3")
  near([v3.dist(h, [1, 0, 1.5])], [0.5], 1e-6, "distancia")
  const on = make({ type: "surface", bone: "h.4", on: "roca" }), [p] = bone(on, "b", "h.4")
  near([v3.dist(p, [1.2, 0, 1.5])], [0.5], 2e-3, "en la roca")
  const lim = fresh()
  run(lim, { op: "rig.create", name: "b", template: "chain", from: [0, 0, 0], to: [0, 0, 2], count: 4, prefix: "h" }, { op: "anim.drive", target: "b", set: { "h.2.x": "time * 90" } }, box("a", [5, 0, 0]), { op: "anim.tween", target: "a", move: [1, 0, 0], duration: 1 }, { op: "anim.rule", target: "b", type: "limit", bone: "h.2", rotation: { x: [0, 30] } })
  const turn = (t: number): number => { const [a, b] = bone(at(lim, t), "b", "h.2"), v = v3.norm(v3.sub(b, a)); return (Math.acos(v[2]) * 180) / Math.PI }
  near([turn(0.2), turn(1)], [18, 30], 0.01)
})

test("mil cosas atadas a otra: un fotograma, en milésimas; y lo que no cambia es el mismo objeto", () => {
  const k = fresh(), n = 1000
  run(k, box("g", [0, 0, 0]), { op: "anim.tween", target: "g", move: [5, 0, 0], duration: 4 }, box("quieta", [0, 9, 0]))
  const s0 = k.doc.state, o = s0.objects.get("quieta")!, objects = new Map(s0.objects)
  // A mano y de una vez: aquí se mide el fotograma, no el poner mil órdenes
  for (let i = 0; i < n; i++) objects.set(`o${i}`, { ...o, id: `o${i}`, name: `o${i}`, t: [i, 0, 0], motion: { rules: [{ name: "copy", type: "copy", of: [{ spot: { on: "g", at: [0, 0, 0] }, weight: 1 }], what: ["position"], axes: [1] }], drives: { "t.2": { text: "sin(time + pos('g').x)" } } } } as any)
  const s: State = { ...s0, objects }, times: number[] = []
  for (let i = 0; i < 24; i++) { const t = performance.now(); stateAtTime(s, 1 + i / 24); times.push(performance.now() - t) }
  const mid = times.sort((a, b) => a - b)[12]
  assert.ok(mid < 60, `${mid.toFixed(1)} ms por fotograma`)
  near(stateAtTime(s, 2).objects.get("o7")!.t, [7, 0, Math.sin(2 + 2.5)], 1e-6)
  assert.equal(stateAtTime(s, 2).objects.get("quieta"), o)
})
