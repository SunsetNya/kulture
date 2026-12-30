// Quitar caras (mesh.decimate) y rehacer la malla (mesh.remesh): misma forma con otras caras.
import { test } from "node:test"
import assert from "./asegura.ts"
import { fresh } from "./ayuda.ts"
import { type Vec3, v3 } from "../src/math/vec.ts"
import { MeshBuilder, trianglesOf } from "../src/mesh/mesh.ts"
import { deviation } from "../src/mesh/reduce.ts"
import { Probe } from "../src/query/probe.ts"

const run = (k: any, ...ops: object[]): any => {
  const r = k.do({ ops })
  assert.ok(r.ok, JSON.stringify(r.error))
  return r
}
const meshOf = (k: any, id: string): any => k.doc.state.objects.get(id).mesh
const edges = (m: any): { open: number; bad: number } => {
  let open = 0, bad = 0
  for (const f of m.edges().values()) f.length === 1 ? open++ : f.length > 2 && bad++
  return { open, bad }
}

test("decimate: menos caras, misma forma, cerrada y con sus regiones", () => {
  const k = fresh()
  let r = run(k, { op: "mesh.sphere", name: "bola", radius: 1, segments: 96, rings: 48 }, { op: "mesh.decimate", target: "bola", faces: 500 }).results.at(-1)
  assert.ok(r.triangles.after <= 500 && r.triangles.after > 490)
  assert.ok(r.moved.max < 0.02, String(r.moved.max))
  assert.deepEqual(edges(meshOf(k, "bola")), { open: 0, bad: 0 })
  // Un cubo muy partido vuelve a sus doce triángulos, con sus seis lados
  run(k, { op: "mesh.box", name: "cubo", size: [1, 1, 1] }, { op: "mesh.subdivide", target: "cubo", levels: 4, simple: true }, { op: "mesh.decimate", target: "cubo" })
  assert.equal(meshOf(k, "cubo").nf, 12)
  assert.equal(Object.keys(meshOf(k, "cubo").regionCounts()).length, 6)
  assert.ok(Math.abs(meshOf(k, "cubo").volume() - 1) < 1e-9)
  assert.deepEqual((k.ask({ what: "measure", object: "cubo" }) as any).size, [1, 1, 1])
  assert.equal((k as any).do({ ops: [{ op: "mesh.decimate", target: "cubo" }] }).error.code, "no_effect")
})

/** Qué parte de la superficie de `m` mira al revés que la de `was` que tiene más cerca. Es la cuenta más tonta posible, aparte de la que hace el motor. */
const backwards = (m: any, was: any): number => {
  const flat = (x: any, f: number) => { const [a, b, c] = x.face(f).map((v: number) => x.vert(v)), n = v3.cross(v3.sub(b, a), v3.sub(c, a)); return { n, at: v3.scale(v3.add(v3.add(a, b), c), 1 / 3), size: v3.len(n) } }, T = trianglesOf(was, 180), probe = new Probe(T.positions, T.normals)
  let bad = 0, all = 0
  for (let f = 0; f < m.nf; f++) {
    const { n, at, size } = flat(m, f), { tri } = probe.nearest(at)!, o = tri * 9, P = T.positions, u: Vec3 = [P[o + 3] - P[o], P[o + 4] - P[o + 1], P[o + 5] - P[o + 2]], w: Vec3 = [P[o + 6] - P[o], P[o + 7] - P[o + 1], P[o + 8] - P[o + 2]]
    all += size
    if (v3.dot(n, v3.cross(u, w)) < 0) bad += size
  }
  return bad / all
}
/** Una tela ondulada con dos caras a 3 mm. */
const RIPPLED = [{ op: "mesh.plane", name: "tela", size: [1, 1], segments: [90, 90] }, { op: "mesh.deform", target: "tela", kind: "formula", to: ["x", "y", "0.05 * sin(x * 22) * cos(y * 9) + 0.01 * sin(y * 60 + x * 13)"] }, { op: "mesh.solidify", target: "tela", thickness: 0.003 }]

test("decimate: antes de que una tela fina se cruce consigo misma y se vean agujeros, se para y lo dice; con `error` manda quien pide", () => {
  const k = fresh()
  run(k, ...RIPPLED)
  const was = meshOf(k, "tela"), asked = 700, r = run(k, { op: "mesh.decimate", target: "tela", faces: asked }), { before, after } = r.results[0].triangles, m = meshOf(k, "tela")
  assert.ok(after > asked && after < before / 4, `de ${before} ha dejado ${after}`)
  assert.ok(r.warnings.some((w: string) => /pedías 700.*se verían agujeros.*`error`/.test(w)), JSON.stringify(r.warnings))
  assert.ok(backwards(m, was) < 0.01, `mira al revés el ${(backwards(m, was) * 100).toFixed(2)} %`)
  assert.deepEqual(edges(m), { open: 0, bad: 0 })
  // Diciendo cuánto puede apartarse, llega
  k.history({ action: "undo" })
  const far = run(k, { op: "mesh.decimate", target: "tela", faces: asked, error: 0.2 })
  assert.ok(far.results[0].triangles.after <= asked)
  assert.ok(backwards(meshOf(k, "tela"), was) > 0.01, "la prueba no llega a lo que quiere probar: a tan pocas no se rompía")
})

test("decimate: lo que no se rompe llega siempre a las caras que se piden, también una hoja con sus dos caras en el mismo sitio", () => {
  const k = fresh()
  run(k, { op: "mesh.sphere", name: "bola", radius: 1, segments: 96, rings: 48 }, { op: "mesh.cylinder", name: "palo", radius: 0.01, height: 2, segments: 24, rings: 60 }, { op: "mesh.torus", name: "aro", radius: 0.5, tube: 0.05, segments: 90, sides: 24 }, { op: "mesh.plane", name: "hoja", size: [1, 1], segments: [60, 60] })
  // La hoja: cada cara, otra vez del revés
  const { state } = k.doc, o = state.objects.get("hoja")!, one = o.mesh!, all = [...Array(one.nf).keys()].map((f) => one.face(f)), P = [...one.P].map((x, i) => (i % 3 === 2 ? 0.05 * Math.sin(one.P[i - 2] * 9) : x)), b = new MeshBuilder()
  for (let v = 0; v < one.nv; v++) b.vertex([P[v * 3], P[v * 3 + 1], P[v * 3 + 2]])
  for (let v = 0; v < one.nv; v++) b.vertex([P[v * 3], P[v * 3 + 1], P[v * 3 + 2]])
  for (const f of all) b.face(f, "a"), b.face([...f].reverse().map((v) => v + one.nv), "b")
  k.doc.commit({ ...state, objects: new Map(state.objects).set("hoja", { ...o, mesh: b.build() }) }, "hoja", "ia", [])
  for (const [id, faces] of [["bola", 200], ["palo", 60], ["aro", 150], ["hoja", 300]] as [string, number][]) {
    const r = run(k, { op: "mesh.decimate", target: id, faces })
    assert.ok(r.results[0].triangles.after <= faces, `"${id}" se ha quedado en ${r.results[0].triangles.after}: ${r.warnings}`)
  }
})

test("una pieza cortada y rellena sale de la simulación entera: ninguna arista con más de dos caras", () => {
  for (const seed of [1, 2]) {
    const k = fresh()
    run(k, { op: "mesh.box", name: "caja", size: [0.4, 0.4, 0.2], at: [0, 0, 1] }, { op: "mesh.slice", target: "caja", axis: "x", at: [-0.1, 0, 0.1] }, { op: "mesh.slice", target: "caja", axis: "y", at: [-0.1, 0, 0.1] }, { op: "cloth.simulate", target: "caja", fill: 0.4, detail: 0.03, seconds: 0.1, gravity: [0, 0, 0], seed })
    assert.deepEqual(edges(meshOf(k, "caja")), { open: 0, bad: 0 })
    // Y así reducirla a una décima parte no la machaca
    const r = run(k, { op: "mesh.decimate", target: "caja", ratio: 0.1 })
    assert.ok(r.results[0].moved.max < 0.002, `se ha apartado ${r.results[0].moved.max} m`)
  }
})

/** Un paño en tiras: ya viene cortado mucho más fino en un sentido que en el otro. */
const STRIPS = [{ op: "mesh.plane", name: "p", size: [1, 1], segments: [4, 60], at: [0, 0, 1] }, { op: "mesh.sphere", name: "bola", radius: 0.25, at: [0, 0, 0.6] }], DROP = { op: "cloth.simulate", target: "p", detail: 0.05, seconds: 0.4, fabric: "wool" }
const tris = (m: any): number => m.FV.length - 2 * m.nf

test("cloth.simulate: si salen caras de sobra lo dice y no quita ninguna; con `faces` se quitan, y la tela es la misma", () => {
  const drop = (more: object) => { const k = fresh(); run(k, ...STRIPS); const r = run(k, { ...DROP, ...more }); return { k, m: meshOf(k, "p"), said: (r.warnings ?? []).join(" ") } }
  const all = drop({}), [, enough] = /con `faces: (\d+)`/.exec(all.said) ?? [], few = drop({ faces: Number(enough) })
  assert.match(all.said, new RegExp(`ha salido con ${tris(all.m)} triángulos.*bastan unos ${enough}: sobran ${tris(all.m) - Number(enough)}.*No se ha quitado ninguno`))
  assert.ok(tris(few.m) <= Number(enough) && tris(few.m) > Number(enough) * 0.9, `${tris(few.m)}`)
  assert.ok(!/sobran/.test(few.said))
  assert.ok(deviation(all.m, few.m).max < 0.004, `se aparta ${deviation(all.m, few.m).max} m`)
  // Un paño de una pieza no avisa de nada: le salen las justas
  const k = fresh()
  run(k, { op: "mesh.plane", name: "p", size: [1, 1], at: [0, 0, 1] })
  assert.doesNotMatch((run(k, DROP).warnings ?? []).join(" "), /sobran/)
  assert.match((k as any).do({ ops: [{ ...DROP, faces: 5000, record: true }] }).error.message, /`faces` no va con `record`/)
})

test("cloth.simulate: con grosor y `faces`, cada cara tiene enfrente la suya, el patrón sigue casando, y volver a simularla vale", () => {
  const k = fresh()
  run(k, ...STRIPS, { ...DROP, thickness: 0.004, faces: 3000 })
  const m = meshOf(k, "p"), o = k.doc.state.objects.get("p")! as any, n = m.nv / 2, gaps = Array.from({ length: n }, (_, v) => v3.dist(m.vert(v), m.vert(v + n)))
  assert.ok(tris(m) <= 3000)
  assert.deepEqual(edges(m), { open: 0, bad: 0 })
  assert.ok(gaps.every((d) => Math.abs(d - 0.004) < 1e-6), `${Math.min(...gaps)} a ${Math.max(...gaps)}`)
  assert.equal(o.pattern.P.length, m.P.length)
  const again = run(k, { ...DROP, thickness: 0.004, faces: 3000, seconds: 0.1 })
  assert.ok(parseFloat(again.results.at(-1).stretch) < 3, again.results.at(-1).stretch)
})

test("una tela con grosor a la que luego se le quitan caras se puede volver a simular", () => {
  const k = fresh()
  run(k, ...STRIPS, { ...DROP, thickness: 0.004 }, { op: "mesh.decimate", target: "p", faces: 4000 })
  const was = meshOf(k, "p").area(), r = run(k, { ...DROP, thickness: 0.004, seconds: 0.1 }), m = meshOf(k, "p")
  assert.ok(Math.abs(m.area() / was - 1) < 0.1, `de ${was} m² a ${m.area()}`)
  assert.equal(edges(m).bad, 0)
  assert.ok(parseFloat(r.results.at(-1).stretch) < 5, r.results.at(-1).stretch)
})

test("decimate: `error` es un tope de verdad y las copias siguen compartiendo malla", () => {
  const k = fresh()
  const r = run(k, { op: "object.empty", name: "grupo" }, { op: "mesh.sphere", name: "a", radius: 0.5, segments: 64, rings: 32, parent: "grupo" }, { op: "object.duplicate", target: "a", name: "b", move: [2, 0, 0] },
    { op: "mesh.decimate", target: "grupo", error: 0.005 }).results.at(-1)
  assert.equal(r.objects, 2)
  assert.ok(r.triangles.after < r.triangles.before / 2, JSON.stringify(r.triangles))
  assert.ok(r.moved.max <= 0.005 * 1.03, String(r.moved.max))
  assert.equal(meshOf(k, "a"), meshOf(k, "b"))
})

test("remesh: cuadros parejos que conservan las aristas vivas, también giradas", () => {
  const k = fresh()
  run(k, { op: "mesh.box", name: "caja", size: [1, 0.6, 0.4], rotate: [31, 17, 23] }, { op: "object.apply", target: "caja" })
  const before = meshOf(k, "caja")
  run(k, { op: "mesh.remesh", target: "caja", size: 0.05 })
  const m = meshOf(k, "caja")
  assert.ok(m.nf > 900)
  assert.deepEqual(edges(m), { open: 0, bad: 0 })
  assert.ok(Math.abs(m.volume() - 0.24) < 0.24 * 1e-4, String(m.volume()))
  // Las ocho esquinas siguen en su sitio
  for (let v = 0; v < 8; v++) {
    const c = before.vert(v)
    let near = Infinity
    for (let i = 0; i < m.nv; i++) near = Math.min(near, Math.hypot(...m.vert(i).map((x: number, e: number) => x - c[e])))
    assert.ok(near < 1e-9, `esquina ${v} a ${near}`)
  }
})

test("remesh: funde lo que se cruza, tapa huecos y avisa si no hay volumen", () => {
  const k = fresh()
  run(k, { op: "mesh.sphere", name: "a", radius: 0.3 }, { op: "mesh.sphere", name: "b", radius: 0.3, at: [0.35, 0, 0] }, { op: "object.join", target: ["a", "b"] })
  const r = run(k, { op: "mesh.remesh", target: "a", size: 0.03 }).results[0]
  assert.ok(r.volume.after < r.volume.before * 0.95, "lo que se cruzaba ya no cuenta dos veces")
  assert.deepEqual(edges(meshOf(k, "a")), { open: 0, bad: 0 })
  const open = run(k, { op: "mesh.sphere", name: "c", radius: 0.5, at: [3, 0, 0] }, { op: "mesh.delete", target: "c", faces: { where: "c.z > 0.35" } }, { op: "mesh.remesh", target: "c", size: 0.05 })
  assert.deepEqual(edges(meshOf(k, "c")), { open: 0, bad: 0 })
  assert.ok(meshOf(k, "c").regionCounts().fill > 10)
  assert.match(open.warnings.join(), /estaba abierta/)
  run(k, { op: "mesh.plane", name: "hoja" })
  assert.equal((k as any).do({ ops: [{ op: "mesh.remesh", target: "hoja" }] }).error.code, "empty_result")
})

test("reducir copias: cada una conserva su suavizado, y las iguales salen iguales aunque no sean la misma malla", () => {
  const k = fresh(), r = k.do({ script: `const a = mesh.sphere("a", { radius: 0.5, segments: 32, rings: 24, smooth: 40 }), b = object.duplicate(a, { name: "b", move: [2, 0, 0] })
    object.set(b, { smooth: 77 })
    mesh.sphere("c", { radius: 0.5, segments: 32, rings: 24, smooth: 40, at: [4, 0, 0] })
    mesh.decimate(["a", "b", "c"], { ratio: 0.7 })` }) as any
  assert.ok(r.ok, JSON.stringify(r.error))
  const [a, b, c] = ["a", "b", "c"].map((id) => k.doc.state.objects.get(id)!)
  assert.deepEqual([a.smooth, b.smooth, c.smooth], [40, 77, 40])
  // «c» se hizo aparte, igual que «a»: se reduce con ella
  assert.deepEqual([...c.mesh!.P], [...a.mesh!.P])
})
