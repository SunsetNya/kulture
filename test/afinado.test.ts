// Lo que salió al romper a propósito la primera oleada: animaciones que se retocan, espejos importados, letras de otras escrituras, manos con otros nombres.
import { test } from "node:test"
import assert from "./asegura.ts"
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { evaluatedMesh, worldMatrix } from "../src/core/doc.ts"
import { stateAtTime } from "../src/core/time.ts"
import { graphsOf } from "../src/query/curves.ts"
import { type Vec3, m4, v3 } from "../src/math/vec.ts"
import { PolyMesh, foldedFace, triangulateFace } from "../src/mesh/mesh.ts"
import { drawnOrder } from "../src/mesh/scripts.ts"
import { lacking } from "../src/mesh/font.ts"
import { type Bone, evalPose } from "../src/rig/rig.ts"
import { pairs, retarget } from "../src/rig/retarget.ts"
import { Kulture } from "../src/engine.ts"

const near = (a: number, b: number, tol = 1e-9, what = "") => assert.ok(Math.abs(a - b) <= tol, `${what} ${a} ≈ ${b}`)
const fresh = (): any => new Kulture(mkdtempSync(join(tmpdir(), "afinado-")))
const run = (k: any, ...ops: any[]) => { const r = k.do({ ops }); assert.ok(r.ok, JSON.stringify(r.error)); return r }
/** Las ocho esquinas de una caja de un metro, en un instante. */
const corners = (k: any, id: string, t: number): Vec3[] => { const s = stateAtTime(k.doc.state, t), W = worldMatrix(s, s.objects.get(id)!); return Array.from({ length: 8 }, (_, i) => m4.point(W, [0, 1, 2].map((d) => ((i >> d) & 1 ? 0.5 : -0.5)) as Vec3)) }
const apart = (a: Vec3[], b: Vec3[]): number => Math.max(...a.map((p, i) => v3.dist(p, b[i])))
const times = Array.from({ length: 81 }, (_, i) => i / 40)

test("insertar claves en un giro sobre varios ejes no lo cambia, y añade pocas", () => {
  for (const keys of [[[0, 0, 0], [20, 10, 30], [5, -10, 0]], [[0, 0, 0], [60, -50, 70], [-40, 60, 10]]]) {
    const k = fresh()
    run(k, { op: "mesh.box", name: "x", size: 1 }, { op: "anim.keys", target: "x", keys: keys.map((rotation, time) => ({ time, rotation })) })
    const was = times.map((t) => corners(k, "x", t)), r = run(k, { op: "anim.edit", target: "x", insert: [0.3, 1.4] }).results[0]
    times.forEach((t, i) => assert.ok(apart(corners(k, "x", t), was[i]) < 3e-4, `en ${t} s: ${apart(corners(k, "x", t), was[i])}`))
    assert.ok(r.values.rotation.keys.after <= 16, `${r.values.rotation.keys.after} claves`)
    // Y retocar una después no vuelve recto lo demás: lejos de ella todo sigue igual
    run(k, { op: "anim.keys", target: "x", add: true, keys: [{ time: 0.3, rotation: [40, 0, 0] }] })
    assert.ok(apart(corners(k, "x", 1.7), was[68]) < 3e-4)
    assert.ok(apart(corners(k, "x", 0.3), was[12]) > 0.1)
  }
})

test("simplificar sitio, giro y tamaño a la vez no se aparta más de lo que se pide", () => {
  const wave = (i: number, a: number, b: number): number => a * Math.sin(b * i * 0.05 + a)
  for (const error of [0.02, 0.005]) {
    const k = fresh()
    run(k, { op: "mesh.box", name: "x", size: 1 }, { op: "anim.keys", target: "x", keys: Array.from({ length: 121 }, (_, i) => ({ time: i / 60, ease: "linear", position: [wave(i, 1, 1.3), wave(i, 0.7, 2.1), wave(i, 0.4, 3)], rotation: [wave(i, 60, 1.1), wave(i, 40, 1.7), wave(i, 100, 0.8)], scale: [1 + wave(i, 0.3, 2), 1, 1 + wave(i, 0.2, 1.4)] })) })
    const was = times.map((t) => corners(k, "x", t)), r = run(k, { op: "anim.edit", target: "x", simplify: error }).results[0], off = Math.max(...times.map((t, i) => apart(corners(k, "x", t), was[i])))
    assert.ok(off <= error * 1.02, `pide ${error} y se aparta ${off}`)
    assert.ok(r.moved.mm <= error * 1002 && r.values.rotation.keys.after < 100, JSON.stringify(r))
  }
})

test("suavizar una animación que se repite y no acaba como empieza no junta las dos puntas", () => {
  const k = fresh()
  run(k, { op: "mesh.box", name: "x", size: 1 }, { op: "anim.keys", target: "x", loop: true, keys: Array.from({ length: 31 }, (_, i) => ({ time: i / 30, ease: "linear", position: [i / 30 + (i % 2) * 0.004, 0, 0] })) })
  run(k, { op: "anim.edit", target: "x", smooth: 0.1 })
  const t = k.doc.state.objects.get("x").motion.clips.movimiento.tracks.t
  near(t.v[0][0], 0, 1e-9, "empieza")
  near(t.v.at(-1)[0], 1, 1e-9, "acaba")
  assert.ok(Math.abs(t.v[15][0] - 0.5) < 0.004)
})

test("claves enteras y de un solo eje, mezcladas: cada eje sigue con las suyas", () => {
  const k = fresh(), at = (t: number): number[] => { const s = stateAtTime(k.doc.state, t); return [...s.objects.get("x")!.t] }
  run(k, { op: "mesh.box", name: "x", size: 0.2 }, { op: "anim.keys", target: "x", keys: [{ time: 0, position: [0, 0, 0] }, { time: 0.5, set: { "position.z": 5 } }, { time: 1, position: [1, 1, 1] }] })
  ;[[0, 0, 0], [0.5, 0.5, 5], [1, 1, 1]].forEach((p, i) => at(i / 2).forEach((x, c) => near(x, p[c], 1e-9, `${i / 2} s`)))
  // Al revés: una entera en medio de las de cada eje
  run(k, { op: "anim.keys", target: "x", add: true, keys: [{ time: 0.75, position: [9, 9, 9] }] })
  ;[[0, [0, 0, 0]], [0.5, [undefined, undefined, 5]], [0.75, [9, 9, 9]], [1, [1, 1, 1]]].forEach(([t, p]: any) => at(t).forEach((x, c) => p[c] === undefined || near(x, p[c], 1e-9, `${t} s`)))
})

test("a cámara lenta la escena dura más, y a cámara rápida menos", () => {
  for (const [time, long] of [["time / 2", 4], ["time * 4", 0.5], ["min(time, 1) + max(0, time - 1) / 4", 5], ["time % 1", 2]] as const) {
    const k = fresh()
    run(k, { op: "mesh.box", name: "x", size: 0.2 }, { op: "anim.tween", target: "x", move: [2, 0, 0], duration: 2, ease: "linear" }, { op: "anim.drive", target: "x", set: { time } })
    near(k.ask({ what: "motion" }).length, long, 1e-3, time)
  }
})

const CHAIR = "const { ancho = 1 } = args\nmesh.box('tapa', { size: [ancho, 0.5, 0.05], at: [0, 0, 0.7] })\ncomponent.create({ kind: 'chair', name: 'silla', at: [ancho, 0, 0], args: { width: ancho * 0.4 } })"
test("un componente dentro de otro, animados los dos: el de dentro sigue al de fuera y hace además lo suyo", () => {
  const k = fresh(), size = (t: number, axis: number): number => { const s = stateAtTime(k.doc.state, t), o = s.objects.get("asiento")!, b = evaluatedMesh(o).bbox(), W = worldMatrix(s, o); return axis === 2 ? W[14] : b.max[axis] - b.min[axis] }
  run(k, { op: "component.create", name: "mesa2", script: CHAIR }, { op: "anim.tween", target: "mesa2", set: { ancho: 1.3 }, duration: 2, ease: "linear" })
  const alone = [0, 1, 2].map((t) => size(t, 0))
  run(k, { op: "anim.tween", target: "silla", set: { height: 1.2 }, duration: 2 })
  assert.ok(alone[2] > alone[0] + 0.1)
  ;[0, 1, 2].forEach((t, i) => near(size(t, 0), alone[i], 1e-9, `${t} s`))
})

test("preguntar por una luz no rehace la silla que se estira al lado", () => {
  const k = fresh()
  run(k, { op: "light.create", name: "luz", type: "point", at: [0, 0, 3] }, { op: "anim.tween", target: "luz", power: 10, duration: 2 }, { op: "component.create", kind: "chair", name: "s", at: [3, 0, 0] }, { op: "anim.tween", target: "s", set: { height: 1.2 }, duration: 2 }, { op: "anim.tween", target: "asiento", turn: 30, duration: 2 })
  const start = performance.now(), all = Array.from({ length: 240 }, (_, i) => i / 120)
  graphsOf(k.doc.state, [{ of: "object", id: "luz" }], all)
  assert.ok(performance.now() - start < 400, `${performance.now() - start} ms`)
})

test("un efecto hecho a mano puede valer cero", () => {
  const k = fresh()
  run(k, { op: "component.create", name: "c", script: "const { a = 0 } = args\nmesh.sphere('o', { radius: 1 })\nmesh.reshape('o', { points: shape('o').points.map(p => p * (1 + a * sin(p.z * 9))) })" }, { op: "anim.tween", target: "c", set: { a: 0.1 }, duration: 1 })
  const far = (t: number): number => Math.max(...Array.from({ length: evaluatedMesh(stateAtTime(k.doc.state, t).objects.get("o")!).nv }, (_, v) => v3.len(evaluatedMesh(stateAtTime(k.doc.state, t).objects.get("o")!).vert(v))))
  near(far(0), 1, 1e-9)
  assert.ok(far(1) > 1.05)
})

test("una cara con puntos en mitad de un lado recto se corta justo, esté girada como esté", () => {
  const forms = { H: [[0, 0], [1, 0], [1, 3], [4, 3], [4, 0], [5, 0], [5, 7], [4, 7], [4, 4], [1, 4], [1, 7], [0, 7]], T: [[2, 0], [3, 0], [3, 6], [5, 6], [5, 7], [0, 7], [0, 6], [2, 6]] }
  for (const [what, form] of Object.entries(forms)) for (let i = 0; i < 720; i++) for (const size of [0.03, 1]) {
    const a = (i * Math.PI) / 360, c = Math.cos(a) * size, s = Math.sin(a) * size, m = new PolyMesh(form.flatMap(([x, y]) => [x * c - y * s, 0.3, x * s + y * c]), [0, form.length], form.map((_, j) => j), [0], [0], [""]), t: number[] = []
    triangulateFace(m, 0, t)
    let sum = 0
    for (let q = 0; q < t.length; q += 3) sum += v3.len(v3.cross(v3.sub(m.vert(t[q + 1]), m.vert(t[q])), v3.sub(m.vert(t[q + 2]), m.vert(t[q])))) / 2
    near(sum / m.faceArea(0), 1, 1e-9, `${what} a ${i / 2} grados`)
  }
  // El rótulo grabado que gira: ni un fotograma con una letra a medio rellenar
  const k = fresh()
  run(k, { op: "mesh.box", name: "x", size: 1, at: [0, 0, 0.5] }, { op: "modifier.add", target: "x", type: "imprint", outline: { text: "HOLA", size: 0.25 }, at: [0, -0.5, 0.5], depth: 0.05 }, { op: "anim.tween", target: "x", set: { "imprint.turn": 360 }, duration: 4, ease: "linear" })
  for (const deg of [186, 192, 216, 225, 243, 288, 303, 348]) { const m = evaluatedMesh(stateAtTime(k.doc.state, deg / 90).objects.get("x")!); for (let f = 0; f < m.nf; f++) assert.ok(!foldedFace(m, f), `${deg} grados, cara ${f}`) }
})

test("una pieza en espejo que se mueve sigue siendo la misma: glTF con escala negativa en cualquier eje", async () => {
  const dir = mkdtempSync(join(tmpdir(), "afinado-")), k: any = new Kulture(dir), b64 = (v: number[]) => Buffer.from(new Float32Array(v).buffer).toString("base64")
  mkdirSync(join(dir, "proyectos"), { recursive: true })
  const P = [0, 0, 0, 1, 0, 0, 0, 2, 0], q = [Math.sin(0.3), 0, 0, Math.cos(0.3)], turn = (v: number[]): number[] => { const c = Math.cos(0.6), s = Math.sin(0.6); return [v[0], v[1] * c - v[2] * s, v[1] * s + v[2] * c] }
  for (const scale of [[-1, 1, 1], [1, -1, 1], [1, 1, -1], [-1, -1, -1], [-1, -1, 1]]) for (const path of ["rotation", "translation", "scale"]) {
    const value = path === "rotation" ? q : path === "translation" ? [0, 0, 0] : scale, wide = value.length, data = Buffer.concat([Buffer.from(b64(P), "base64"), Buffer.from(b64([0, 1]), "base64"), Buffer.from(b64([...value, ...value]), "base64")])
    writeFileSync(join(dir, "proyectos", "e.gltf"), JSON.stringify({
      asset: { version: "2.0" }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ name: "e", mesh: 0, rotation: q, scale }], meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
      animations: [{ name: "a", channels: [{ sampler: 0, target: { node: 0, path } }], samplers: [{ input: 1, output: 2 }] }],
      buffers: [{ byteLength: data.length, uri: `data:application/octet-stream;base64,${data.toString("base64")}` }], bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 36 }, { buffer: 0, byteOffset: 36, byteLength: 8 }, { buffer: 0, byteOffset: 44, byteLength: wide * 8 }],
      accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: "VEC3", min: [0, 0, 0], max: [1, 2, 0] }, { bufferView: 1, componentType: 5126, count: 2, type: "SCALAR", min: [0], max: [1] }, { bufferView: 2, componentType: 5126, count: 2, type: wide === 4 ? "VEC4" : "VEC3" }],
    }))
    await k.io({ action: "new", force: true, name: "n" })
    run(k, { op: "object.import", file: "e.gltf", name: "e" })
    const s = stateAtTime(k.doc.state, 0.5), o = [...s.objects.values()].find((x) => x.mesh)!, W = worldMatrix(s, o), m = o.mesh!
    // De la Y hacia arriba del archivo a la Z de aquí
    const want = [0, 3, 6].map((i) => { const [x, y, z] = turn([0, 1, 2].map((c) => P[i + c] * scale[c])); return [x, -z, y] as Vec3 }), got = Array.from({ length: m.nv }, (_, v) => m4.point(W, m.vert(v)))
    for (const w of want) assert.ok(got.some((g) => v3.dist(g, w) < 1e-5), `${scale} ${path}: falta ${w.map((x) => x.toFixed(2))} en ${JSON.stringify(got)}`)
  }
})

test("árabe, hebreo, chino y símbolos: en su orden, con cada letra en su forma y buscando la fuente que la tenga", () => {
  const codes = (s: string): string => [...drawnOrder(s)].map((c) => c.codePointAt(0)!.toString(16)).join(" ")
  // سلام: sin al principio, lam con alef en una sola letra unida por detrás, mim suelta
  assert.equal(codes("\u0633\u0644\u0627\u0645"), "fee1 fefc feb3")
  assert.equal(drawnOrder("\u05e9\u05dc\u05d5\u05dd (12)"), "(12) \u05dd\u05d5\u05dc\u05e9")
  assert.equal(drawnOrder("Hola, mundo 3.5"), "Hola, mundo 3.5")
  assert.equal(drawnOrder("a \u05d0\u05d1 12 b"), "a 12 \u05d1\u05d0 b")
  assert.deepEqual(lacking("Año nuevo"), [])
  assert.deepEqual(lacking("a\u{13000}"), ["\u{13000}"])
})

test("un SVG con un trazado a medias da lo demás, y dice cuál es", () => {
  const k = fresh(), r = run(k, { op: "mesh.svg", name: "s", svg: '<svg viewBox="0 0 24 24"><path d="M2 2h5v5z"/><path id="roto" d="M10 10L"/><path d="M12 12h5v5z"/></svg>' })
  assert.equal(r.results[0].figures, 2)
  assert.match(r.warnings.join(), /«roto» se queda a medias/)
})

test("pintar donde no hay nada se dice, y dónde caería si el sitio era del mundo", () => {
  const k = fresh()
  run(k, { op: "mesh.sphere", name: "s", radius: 0.5, segments: 48, at: [2, 0, 1] })
  const r = run(k, { op: "mesh.paint", target: "s", color: "#ff0000", base: "#0000ff", mask: { spot: { at: [[2, 0, 1.5]], radius: 0.2 } } })
  assert.match(r.warnings.join(), /no toca "s".*\[\[0,0,0\.5\]\]/)
  assert.equal(run(k, { op: "mesh.paint", target: "s", color: "#ff0000", mask: { spot: { at: [[0, 0, 0.5]], radius: 0.2 } } }).warnings, undefined)
})

/** Un cuerpo con manos: `name(dedo, falange, lado)` les pone nombre. `extra`: con el hueso de dentro de la palma en los cuatro dedos largos. */
function person(name: (finger: number, joint: number, side: string) => string, extra = false): Bone[] {
  const out: Bone[] = [], add = (n: string, parent: string | null, head: Vec3, tail: Vec3): string => { out.push({ name: n, parent, head, tail, roll: 0 } as unknown as Bone); return n }
  add("cadera", null, [0, 0, 1], [0, 0, 1.1]); add("columna", "cadera", [0, 0, 1.1], [0, 0, 1.25]); add("pecho", "columna", [0, 0, 1.25], [0, 0, 1.45]); add("cuello", "pecho", [0, 0, 1.45], [0, 0, 1.55]); add("cabeza", "cuello", [0, 0, 1.55], [0, 0, 1.75])
  for (const [s, x] of [[".l", 1], [".r", -1]] as const) {
    add(`muslo${s}`, "cadera", [0.1 * x, 0, 0.95], [0.1 * x, -0.01, 0.5]); add(`pierna${s}`, `muslo${s}`, [0.1 * x, -0.01, 0.5], [0.1 * x, 0, 0.08]); add(`pie${s}`, `pierna${s}`, [0.1 * x, 0, 0.08], [0.1 * x, -0.15, 0.02])
    add(`clavicula${s}`, "pecho", [0.03 * x, 0, 1.4], [0.17 * x, 0, 1.4]); add(`brazo${s}`, `clavicula${s}`, [0.17 * x, 0, 1.4], [0.45 * x, 0, 1.4]); add(`antebrazo${s}`, `brazo${s}`, [0.45 * x, 0, 1.4], [0.7 * x, 0, 1.4]); add(`mano${s}`, `antebrazo${s}`, [0.7 * x, 0, 1.4], [0.79 * x, 0, 1.4])
    for (let f = 0; f < 5; f++) {
      const y = f ? -0.03 + (f - 1) * 0.02 : -0.03, from = f ? 0.79 : 0.73, long = f ? 0.03 : 0.025
      let up = `mano${s}`
      if (extra && f) up = add(`${name(f, 0, s)}`, up, [0.72 * x, y * 0.6, 1.4], [from * x, y, 1.4])
      for (let j = 1; j <= 3; j++) up = add(name(f, j, s), up, [(from + (j - 1) * long) * x, f ? y : y - (j - 1) * 0.02, 1.4], [(from + j * long) * x, f ? y : y - j * 0.02, 1.4])
    }
  }
  return out
}
test("los dedos se copian entre esqueletos que los llaman de otra manera, aunque uno lleve un hueso más en la palma", () => {
  const mine = (f: number, j: number, s: string) => `${["pulgar", "indice", "corazon", "anular", "menique"][f]}.${j}${s}`, other = (f: number, j: number, s: string) => `${["thumb", "index", "middle", "ring", "pinky"][f]}_0${j}_${s[1]}`
  const rig = (bones: Bone[]): any => ({ bones, pose: {}, poses: {}, clips: {} })
  for (const extra of [false, true]) {
    const to = rig(person(mine)), from = rig(person(other, extra)), p = pairs(to, from)
    for (const s of [".l", ".r"]) for (let f = 0; f < 5; f++) for (let j = 1; j <= 3; j++) assert.equal(p.of.get(mine(f, j, s)), other(f, j, s))
    const bend = { q: [0, Math.sin(0.6), 0, Math.cos(0.6)] as any }, clip: any = { duration: 1, loop: false, keys: [{ t: 0, ease: "flow", pose: { [other(1, 2, ".l")]: bend, [other(3, 1, ".r")]: bend } }] }, made = retarget(to, from, clip, p, { to: 0, from: 0 }).keys[0].pose
    const A = evalPose(to.bones, made), B = evalPose(from.bones, clip.keys[0].pose), way = (e: any, n: string): Vec3 => { const i = e.index.get(n); return v3.norm(v3.sub(e.tail[i], e.head[i])) }
    for (const s of [".l", ".r"]) for (let f = 1; f < 5; f++) for (let j = 1; j <= 3; j++) assert.ok(v3.dist(way(A, mine(f, j, s)), way(B, other(f, j, s))) < 1e-6, `${mine(f, j, s)}`)
  }
})
