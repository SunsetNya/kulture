// Marcar, grabar y resaltar dibujos en una superficie, y que lo redondo siga viéndose redondo alrededor de cualquier corte.
import { test } from "node:test"
import assert from "./asegura.ts"
import { evaluatedMesh, shownTriangles, textureMesh, worldMatrix } from "../src/core/doc.ts"
import { type Mat4, type Vec3, m4, v3 } from "../src/math/vec.ts"
import { extrudeFaces, subdivide, triangulate } from "../src/mesh/edit.ts"
import { imprint } from "../src/mesh/imprint.ts"
import { type PolyMesh, cornerNormals, foldedFace, mergeMeshes } from "../src/mesh/mesh.ts"
import { type Region, area2, readOutline } from "../src/mesh/outline.ts"
import { box, cylinder, plane, quadSphere, torus, uvSphere } from "../src/mesh/primitives.ts"
import { fresh, ok } from "./ayuda.ts"

type Op = Record<string, unknown>
const run = (k: any, ...ops: Op[]): any => ok(k.do({ ops }))
const fails = (k: any, op: Op, re: RegExp): void => {
  const r = k.do({ ops: [op] })
  assert.equal(r.ok, false, JSON.stringify(op))
  assert.match(`${r.error.message} ${r.error.hint ?? ""}`, re)
}
const get = (k: any, id: string): any => k.doc.state.objects.get(id)
const seen = (k: any, id: string): PolyMesh => evaluatedMesh(get(k, id))
const near = (a: number, b: number, e: number, why = ""): void => assert.ok(Math.abs(a - b) <= e, `${why} ${a} ≠ ${b} (±${e})`)
const drawn = (rs: Region[]): number => rs.reduce((s, r) => s + area2(r.outer) + r.holes.reduce((a, h) => a + area2(h), 0), 0)
/** Aristas abiertas y de más de dos caras. */
const flaws = (m: PolyMesh): [number, number] => {
  let open = 0, odd = 0
  for (const f of m.edges().values()) f.length === 1 ? open++ : f.length > 2 && odd++
  return [open, odd]
}
/** Lo que mide una región vista desde `dir`. */
function facing(m: PolyMesh, tag: string, dir: Vec3): number {
  let s = 0
  for (let f = 0; f < m.nf; f++) if (m.regionOf(f) === tag) for (let k = m.FO[f] + 1; k + 1 < m.FO[f + 1]; k++) s += v3.dot(v3.cross(v3.sub(m.vert(m.FV[k]), m.vert(m.FV[m.FO[f]])), v3.sub(m.vert(m.FV[k + 1]), m.vert(m.FV[m.FO[f]]))), dir) / 2
  return Math.abs(s)
}
/** Los grados que se aparta el sombreado de cada esquina de `faces` de la dirección que debería tener. */
function off(m: PolyMesh, want: (p: Vec3, f: number) => Vec3 | null, smooth = 30): number {
  const N = cornerNormals(m, smooth)
  let most = 0
  for (let f = 0; f < m.nf; f++) for (let k = m.FO[f]; k < m.FO[f + 1]; k++) {
    const w = want(m.vert(m.FV[k]), f)
    if (w) most = Math.max(most, (Math.acos(Math.min(1, v3.dot(v3.norm(w), [N[k * 3], N[k * 3 + 1], N[k * 3 + 2]]))) * 180) / Math.PI)
  }
  return most
}
/** Un número al azar que siempre sale igual. */
const dice = (seed: number) => () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646
const FRONT: Mat4 = [1, 0, 0, 0, 0, 0, -1, 0, 0, 1, 0, 0, 0, 0, 0, 1], TOP = m4.identity()

test("marcar un dibujo no abre nada, no cambia la forma y mide lo que el dibujo", () => {
  const cyl = cylinder({ radius: 0.5, height: 1, segments: 48 }), F: Vec3 = [0, 1, 0], Z: Vec3 = [0, 0, 1]
  const cases: [string, PolyMesh, unknown, Mat4, Vec3, number?][] = [
    ["un círculo en un cubo", box([1, 1, 1]), { circle: 0.3 }, FRONT, F],
    ["un texto con agujeros", box([1, 1, 1]), { text: "B&8", size: 0.2 }, FRONT, F],
    ["lo que se sale no cuenta", box([1, 1, 1]), { rect: [0.5, 2] }, FRONT, F, 0.5],
    ["justo por el borde", box([1, 1, 1]), { rect: [1, 0.4] }, FRONT, F, 0.4],
    ["de esquina a esquina", box([1, 1, 1]), { rect: [1, 1] }, FRONT, F, 1],
    ["por encima de las líneas de la rejilla", subdivide(box([1, 1, 1]), 3, true), { rect: [0.5, 0.5] }, FRONT, F],
    ["entre muchas caras", subdivide(box([1, 1, 1]), 4, true), { star: 5, radius: 0.4 }, FRONT, F],
    ["un aro en un cilindro", cyl, { circle: 0.35, holes: [{ circle: 0.25 }] }, FRONT, F],
    ["la tapa", cyl, { star: 6, radius: 0.3 }, TOP, Z],
    ["una esfera", quadSphere(0.5, 8), { text: "Ñ", size: 0.3 }, FRONT, F],
    ["por el polo", uvSphere(0.5, 32, 16), { circle: 0.3 }, TOP, Z],
    ["una lámina", plane([1, 1]), { text: "Ñandú", size: 0.2 }, TOP, Z],
  ]
  for (const [name, m, draw, to, dir, want] of cases) {
    const rs = readOutline(draw), r = imprint(m, rs, { to }, { tag: "x" }), goal = want ?? drawn(rs)
    assert.deepEqual([flaws(r.mesh)[1], r.failed, name === "una lámina" ? 0 : flaws(r.mesh)[0]], [0, 0, 0], name)
    near(facing(r.mesh, "x", dir), goal, goal * 1e-4, name)
    near(r.covered, goal / drawn(rs), 1e-4, name)
    // Triangulada, que es como se ve: PolyMesh.volume parte un cuadro alabeado siempre por la misma esquina, y la superficie se parte por su diagonal corta
    near(triangulate(r.mesh).volume(), triangulate(m).volume(), Math.abs(m.volume()) * 1e-9 + 1e-12, name)
    // Sin astillas: ni donde el dibujo va por encima de una arista
    let least = Infinity
    for (const key of r.mesh.edges().keys()) { const [a, b] = r.mesh.edgeFromKey(key); least = Math.min(least, v3.dist(r.mesh.vert(a), r.mesh.vert(b))) }
    assert.ok(least > 1e-5, `${name}: una arista de ${least}`)
    // Cada cara sale de la que dice, y otra malla con esas mismas caras se corta por los mismos sitios
    const bent = m.withPositions(m.P.map((v, i) => (i % 3 === 0 ? v * 2 + 1 : v))), twin = r.like(bent)
    r.mesh.P.forEach((v, i) => near(twin.P[i], i % 3 === 0 ? v * 2 + 1 : v, 1e-9, name))
    for (let f = 0; f < r.mesh.nf; f++) if (!r.inside[f]) assert.equal(r.mesh.regionOf(f), m.regionOf(r.from[f]), name)
  }
})

test("marcar dibujos al azar en objetos girados, estirados y del revés", () => {
  const rnd = dice(7)
  for (let i = 0; i < 60; i++) {
    const shape = [box([1, 0.8, 0.6]), uvSphere(0.5, 24, 12), torus(0.4, 0.15, 32, 16), cylinder({ radius: 0.4, height: 0.9, segments: 20 })][i % 4]
    const S: Vec3 = [0.5 + rnd(), 0.5 + rnd(), (0.5 + rnd()) * (i % 3 ? 1 : -1)], M = m4.compose([rnd(), rnd(), rnd()], [rnd() * 360, rnd() * 360, rnd() * 360], S), draw = [{ star: 3 + Math.floor(rnd() * 6), radius: 0.35, inner: 0.1 + rnd() * 0.2 }, { circle: 0.2, holes: [{ circle: 0.1 }] }, { line: [[-0.4, rnd() * 0.3], [0, -0.2], [0.4, rnd() * 0.3]], width: 0.05, smooth: true }][i % 3]
    // Visto desde +Z del mundo, con el objeto donde haya caído
    const m = shape, rs = readOutline({ ...draw, rotate: rnd() * 90 }), r = imprint(m, rs, { to: m4.mul(m4.translation([-M[12], -M[13], -M[14]]), M) }, { tag: "x", through: i % 2 === 0 })
    assert.deepEqual([...flaws(r.mesh), r.failed], [0, 0, 0], `caso ${i}`)
    // Solo lo que mira hacia el dibujo, salvo que lo atraviese
    const N = m4.normalMatrix(M), up = [...r.inside.keys()].filter((f) => r.inside[f]).map((f) => m4.dir(N, r.mesh.faceNormal(f))[2] > 0)
    assert.deepEqual([up.includes(true), up.includes(false)], [true, i % 2 === 0], `caso ${i}`)
    near(r.mesh.volume(), m.volume(), Math.abs(m.volume()) * 2e-4, `caso ${i}`)
    // Hundirlo tampoco abre nada
    assert.deepEqual(flaws(extrudeFaces(r.mesh, r.inside, { distance: -0.01, tag: "x" })), [0, 0], `caso ${i}, hundido`)
  }
})

test("de varias caras una detrás de otra se marca la más cercana al plano del dibujo", () => {
  // Una losa delante de otra, en la misma malla
  const two = mergeMeshes([{ mesh: box([1, 0.1, 1]), matrix: m4.translation([0, -1, 0]) }, { mesh: box([3, 0.1, 3]) }]), rs = readOutline({ circle: 0.3 })
  const from = (y: number): Mat4 => m4.mul(m4.translation([0, 0, y]), FRONT), deep = (o: { through?: boolean; only?: Uint8Array }, y = -1.05): number[] => {
    const r = imprint(two, rs, { to: from(y) }, { tag: "x", ...o }), ys = new Set<number>()
    for (let f = 0; f < r.mesh.nf; f++) if (r.inside[f]) ys.add(+r.mesh.faceCenter(f)[1].toFixed(3))
    return [...ys].sort((a, b) => a - b)
  }
  assert.deepEqual(deep({}), [-1.05])
  assert.deepEqual(deep({}, -0.05), [-0.05], "puesto en la de atrás, en la de atrás")
  assert.deepEqual(deep({ through: true }), [-1.05, -0.95, -0.05, 0.05])
  // Cuenta lo que hay debajo del dibujo, no de su caja: por las esquinas de una cruz sobre un disco asoma lo de detrás
  const disc = mergeMeshes([{ mesh: cylinder({ radius: 0.5, height: 0.1, segments: 64 }), matrix: m4.compose([0, -1, 0], [90, 0, 0], [1, 1, 1]) }, { mesh: box([3, 0.1, 3]) }]), cross = imprint(disc, readOutline({ star: 4, radius: 0.49, inner: 0.1 }), { to: from(-1.05) }, { tag: "x" })
  for (let f = 0; f < cross.mesh.nf; f++) if (cross.inside[f]) near(cross.mesh.faceCenter(f)[1], -1.05, 1e-6)
  assert.deepEqual(deep({ only: Uint8Array.from({ length: 12 }, (_, f) => +(f >= 6)) }), [-0.05])
})

test("una raya con grosor: su área, sus esquinas, sus cruces y sus puntas", () => {
  const of = (o: object): Region[] => readOutline({ line: [[0, 0], [1, 0]], width: 0.1, ...o }), size = (o: object): number => drawn(of(o))
  near(size({}), 0.1, 1e-9)
  near(size({ cap: "round", steps: 32 }), 0.1 + Math.PI * 0.05 ** 2, 1e-4)
  // Una esquina recta se redondea por fuera: dos tramos menos lo que se pisan más el cuarto de círculo
  near(size({ line: [[0, 0], [1, 0], [1, 1]], steps: 32 }), 0.2 - 0.05 ** 2 + (Math.PI * 0.05 ** 2) / 4, 1e-4)
  // Cerrada encierra un hueco; la que se cruza no cuenta dos veces el cruce
  const frame = of({ line: [[0, 0], [1, 0], [1, 1], [0, 1]], closed: true })
  assert.deepEqual([frame.length, frame[0].holes.length], [1, 1])
  assert.deepEqual(of({ line: [[0, 0], [1, 0], [1, 1], [0, 1], [0, 0]] }).map((r) => r.holes.length), [1], "si acaba donde empieza, está cerrada")
  near(size({ line: [[-1, 0], [1, 0], [1, 1], [0, 1], [0, -1]], steps: 32 }), 0.1 * (2 + 1 + 1 + 2) - 0.01 - 3 * (0.05 ** 2 - (Math.PI * 0.05 ** 2) / 4), 2e-4)
  // Suave pasa por sus puntos
  const wave = of({ line: [[0, 0], [1, 1], [2, 0]], smooth: 16 })[0].outer
  for (const p of [[0, 0], [2, 0]]) assert.ok(Math.min(...wave.map((q) => Math.hypot(q[0] - p[0], q[1] - p[1]))) <= 0.0501)
  for (const [bad, re] of [[{ width: 0 }, /grosor/], [{ line: [[0, 0]] }, /2 puntos/], [{ cap: "x" }, /flat/], [{ line: [[0, 0], [0, 0]] }, /el mismo/]] as [object, RegExp][]) assert.throws(() => of(bad), re)
})

test("mesh.imprint graba, saca en relieve o pinta, y cuenta lo que ha hecho", () => {
  const k: any = fresh()
  run(k, { op: "material.create", name: "oro", color: "#d9a441" }, { op: "mesh.box", name: "placa", size: [0.4, 0.04, 0.2], at: [1, 2, 3], rotate: [0, 0, 90], material: "default" })
  const area = drawn(readOutline({ circle: 0.05 })), side = facing(get(k, "placa").mesh, "front", [0, 1, 0])
  let r = run(k, { op: "mesh.imprint", target: "placa", outline: { circle: 0.05 }, facing: "+x", at: [1.02, 2.1, 3.02], depth: -0.01, tag: "hoyo", material: "oro" }).results[0]
  assert.deepEqual([r.region, r.marked, r.covered, r.at, r.wrapped], ["hoyo", 1, 1, [1.02, 2.1, 3.02], undefined])
  near(seen(k, "placa").volume(), 0.4 * 0.04 * 0.2 - area * 0.01, 1e-9, "hundido")
  const m = seen(k, "placa"), slots = new Set([...m.FM].filter((_, f) => m.regionOf(f).startsWith("hoyo")))
  assert.deepEqual([get(k, "placa").materials, [...slots], m.FM.filter((s) => s === 1).length > 40], [["default", "oro"], [1], true], "lo marcado y sus paredes, de oro")
  // En relieve, otro con el mismo nombre no mueve el de antes
  run(k, { op: "mesh.imprint", target: "placa", outline: { circle: 0.05 }, facing: "+x", at: [1.02, 1.9, 3.02], depth: 0.01, tag: "hoyo" })
  near(seen(k, "placa").volume(), 0.4 * 0.04 * 0.2, 1e-9, "uno entra y otro sale")
  // Un objeto a escala: los metros son del mundo
  run(k, { op: "mesh.box", name: "doble", size: 1, at: [5, 0, 0] }, { op: "object.transform", target: "doble", scale: [2, 2, 2] })
  const before = seen(k, "doble").volume() * m4.det3(worldMatrix(k.doc.state, get(k, "doble")))
  run(k, { op: "mesh.imprint", target: "doble", outline: { rect: [0.5, 0.5] }, depth: -0.1 })
  near(before - seen(k, "doble").volume() * m4.det3(worldMatrix(k.doc.state, get(k, "doble"))), 0.5 * 0.5 * 0.1, 1e-9, "a escala")
  assert.ok(side > 0)
  // Lo que no puede ser lo dice, y lo que se sale también
  r = k.do({ ops: [{ op: "mesh.imprint", target: "placa", outline: { rect: [0.2, 0.1] }, facing: "+x", at: [1.02, 2.2, 3] }] })
  assert.match(r.warnings.join(), /Solo cae en "placa" el 50 %/)
  fails(k, { op: "mesh.imprint", target: "placa", outline: { circle: 0.01, at: [9, 9] } }, /no cae en ninguna cara de "placa"/)
  fails(k, { op: "mesh.imprint", target: "placa", outline: { circle: 0.01 }, wrap: true }, /no es redonda ahí/)
  fails(k, { op: "mesh.engrave", target: "placa", outline: { circle: 0.01 } }, /mesh\.imprint/)
})

test("en algo hueco se marca la cara que toca: la de fuera, la de dentro o la pared del fondo", () => {
  const k: any = fresh(), where = (id: string): Vec3 => { const m = seen(k, id), f = Array.from({ length: m.nf }, (_, i) => i).find((i) => m.regionOf(i) === "imprint")!; return m.faceCenter(f) }, mark = { op: "mesh.imprint", outline: { circle: 0.01 } }
  // Un bote sin tapa, de 3 mm de grueso y 10 cm de radio por fuera
  const pot = { op: "mesh.lathe", profile: [[0, 0], [0.1, 0], [0.1, 0.2], [0.097, 0.2], [0.097, 0.003], [0, 0.003]], segments: 64 }
  run(k, ...["a", "b", "c", "d"].map((name) => ({ ...pot, name })))
  let r = run(k, { ...mark, target: "a", at: [0, -0.098, 0.1] })
  near(where("a")[1], -0.1, 8e-4, "en el grueso: por fuera")
  assert.equal(r.warnings, undefined)
  r = run(k, { ...mark, target: "b", at: [0, -0.09, 0.1] })
  near(where("b")[1], -0.097, 8e-4, "en el hueco: por dentro, y avisa")
  assert.match(r.warnings.join(), /hueco de "b".*facing/)
  r = run(k, { ...mark, target: "c", at: [0, -0.09, 0.1], facing: "front" })
  near(where("c")[1], -0.1, 8e-4, "diciendo el lado, por fuera")
  assert.equal(r.warnings, undefined)
  assert.equal(run(k, { ...mark, target: "d", at: [0, -0.097, 0.1] }).warnings, undefined, "justo en la cara de dentro es que se quería ahí")
  // Una habitación: lo que mira al frente cerca de la pared del fondo es esa pared, no la fachada
  run(k, { op: "mesh.box", name: "sala", size: [4, 4, 3] }, { op: "modifier.add", target: "sala", type: "solidify", thickness: 0.1 }, { ...mark, op: "modifier.add", type: "imprint", target: "sala", at: [1, 1.8, 0.5], facing: "front" })
  near(where("sala")[1], 1.9, 1e-6)
})

test("en algo redondo el dibujo se enrolla: mide lo mismo a lo largo de la curva", () => {
  const k: any = fresh(), across = (id: string): number => {
    const m = seen(k, id)
    let lo = Infinity, hi = -Infinity
    for (let f = 0; f < m.nf; f++) if (m.regionOf(f) === "imprint") for (const v of m.face(f)) { const p = m.vert(v), a = Math.atan2(p[0], -p[1]); (lo = Math.min(lo, a)), (hi = Math.max(hi, a)) }
    return (hi - lo) * 0.1
  }
  for (const id of ["a", "b", "c"]) run(k, { op: "mesh.cylinder", name: id, radius: 0.1, height: 0.3, segments: 96 })
  const r = run(k, { op: "mesh.imprint", target: "a", outline: { rect: [0.25, 0.05] } }, { op: "mesh.imprint", target: "b", outline: { rect: [0.15, 0.05] }, wrap: false }).results
  assert.deepEqual([r[0].wrapped, r[1].wrapped], [true, undefined])
  near(r[0].radius, 0.1, 2e-4)
  near(across("a"), 0.25, 5e-4, "enrollado")
  near(across("b"), 2 * Math.asin(0.75) * 0.1, 5e-4, "de frente")
  // Un bulto en medio de una cara plana no la hace redonda, y no cabe más que una vuelta
  run(k, { op: "mesh.cylinder", name: "moneda", radius: 0.05, height: 0.008, segments: 64 }, { op: "mesh.imprint", target: "moneda", outline: { star: 5, radius: 0.03, inner: 0.013 }, facing: "top", depth: 0.002 })
  assert.equal(run(k, { op: "mesh.imprint", target: "moneda", outline: { circle: 0.045, holes: [{ circle: 0.041 }] }, facing: "top", depth: 0.002 }).results[0].wrapped, undefined)
  fails(k, { op: "mesh.imprint", target: "c", outline: { rect: [0.7, 0.05] } }, /la vuelta entera son 0\.6\d+: no cabe/)
})

test("como modificador, el dibujo se cambia después, va con su objeto y se guarda", async () => {
  const k: any = fresh(), mid = (id: string): Vec3 => { const m = seen(k, id), M = worldMatrix(k.doc.state, get(k, id)), pts: Vec3[] = []; for (let f = 0; f < m.nf; f++) if (m.regionOf(f) === "imprint") for (const v of m.face(f)) pts.push(m4.point(M, m.vert(v))); return [0, 1, 2].map((c) => (Math.min(...pts.map((p) => p[c])) + Math.max(...pts.map((p) => p[c]))) / 2) as Vec3 }
  const is = (a: Vec3, b: Vec3, why: string): void => a.forEach((v, i) => near(v, b[i], 1e-6, why))
  run(k, { op: "mesh.box", name: "puerta", size: [1, 0.1, 2] }, { op: "modifier.add", target: "puerta", type: "imprint", outline: { rect: [0.2, 0.1] }, at: [0.2, -0.05, 0.5], depth: -0.02 })
  is(mid("puerta"), [0.2, -0.03, 0.5], "donde se pidió")
  const full = 0.2, volume = (): number => seen(k, "puerta").volume()
  near(volume(), full - 0.2 * 0.1 * 0.02, 1e-9)
  // Cambiar el dibujo, o cuánto entra, no lo mueve; girarlo, tampoco
  run(k, { op: "modifier.update", target: "puerta", outline: { rect: [0.4, 0.1] } })
  is(mid("puerta"), [0.2, -0.03, 0.5], "otro dibujo")
  run(k, { op: "modifier.update", target: "puerta", turn: 90, depth: -0.05 })
  is(mid("puerta"), [0.2, 0, 0.5], "girado y más hondo")
  near(volume(), full - 0.4 * 0.1 * 0.05, 1e-9)
  const zs = (): number => { const m = seen(k, "puerta"); let lo = Infinity, hi = -Infinity; for (let f = 0; f < m.nf; f++) if (m.regionOf(f) === "imprint") for (const v of m.face(f)) (lo = Math.min(lo, m.vert(v)[2])), (hi = Math.max(hi, m.vert(v)[2])); return hi - lo }
  near(zs(), 0.4, 1e-6, "de pie")
  assert.deepEqual(get(k, "puerta").modifiers[0].turn, 90)
  // Va con el objeto, y cambiarle el sitio después también vale
  run(k, { op: "object.transform", target: "puerta", move: [3, 0, 0], rotate: [0, 0, 90] })
  is(mid("puerta"), [3, 0.2, 0.5], "con la puerta")
  run(k, { op: "modifier.update", target: "puerta", turn: 0 })
  is(mid("puerta"), [3, 0.2, 0.5], "girado con la puerta ya movida")
  run(k, { op: "modifier.update", target: "puerta", at: [3.05, 0.1, -0.5] })
  is(mid("puerta"), [3, 0.1, -0.5], "en otro sitio")
  // En la ficha sale lo que se pidió, no los puntos; y se guarda y se abre igual
  const told = k.ask({ what: "object", id: "puerta" }).modifiers[0]
  assert.deepEqual([told.outline, "drawing" in told, "stamp" in told], [{ rect: [0.4, 0.1] }, false, false])
  const was = seen(k, "puerta").P
  await k.io({ action: "save", file: "puerta" })
  await k.io({ action: "open", file: "puerta", force: true })
  assert.deepEqual(seen(k, "puerta").P, was)
  // Metido en la malla, y con la escala y el giro aplicados, sigue siendo lo mismo
  run(k, { op: "object.apply", target: "puerta" })
  assert.equal(get(k, "puerta").modifiers.length, 1)
  is(mid("puerta"), [3, 0.1, -0.5], "con el giro aplicado")
  run(k, { op: "modifier.apply", target: "puerta" })
  is(mid("puerta"), [3, 0.1, -0.5], "horneado")
})

test("alrededor de un corte, lo redondo se sigue viendo redondo", async () => {
  const k: any = fresh()
  run(k, { op: "mesh.sphere", name: "bola", radius: 0.1, kind: "uv", segments: 32, rings: 16 } as Op, { op: "mesh.cylinder", name: "t", radius: 0.03, height: 0.4, rotate: [90, 0, 0], segments: 32 })
  const ball = off(seen(k, "bola"), (p) => p)
  run(k, { op: "mesh.boolean", target: "bola", tool: "t", mode: "difference" })
  const hole = seen(k, "bola"), wall = (f: number): boolean => hole.regionOf(f).startsWith("t.")
  // La esfera mira hacia fuera desde su centro; el agujero, hacia su eje
  assert.ok(off(hole, (p, f) => (wall(f) ? null : p)) < ball + 0.6, `la esfera: ${off(hole, (p, f) => (wall(f) ? null : p))} frente a ${ball}`)
  assert.ok(off(hole, (p, f) => (wall(f) ? [-p[0], 0, -p[2]] : null)) < 0.6, "las paredes")
  assert.ok(off(new (hole.constructor as any)(hole.P, hole.FO, hole.FV, hole.FR, hole.FM, hole.regions), (p, f) => (wall(f) ? null : p)) > 4, "sin apuntarlo se vería mal: si no, esta prueba no prueba nada")
  // Grabado, el fondo sigue la curva; y cortado por planos
  run(k, { op: "mesh.cylinder", name: "lata", radius: 0.1, height: 0.3, segments: 24 })
  const round = (id: string): number => { const m = seen(k, id); return off(m, (p, f) => (m.regionOf(f).endsWith(".side") || Math.abs(m.faceNormal(f)[2]) > 0.5 || /cap/.test(m.regionOf(f)) ? null : [p[0], p[1], 0])) }
  assert.ok(round("lata") < 0.05)
  run(k, { op: "mesh.imprint", target: "lata", outline: { text: "8", size: 0.12 }, depth: -0.004 })
  assert.ok(round("lata") < 0.5, `grabado: ${round("lata")}`)
  run(k, { op: "mesh.cylinder", name: "media", radius: 0.1, height: 0.3, segments: 24 }, { op: "mesh.slice", target: "media", axis: "x", at: 0.031, clear: "above", cap: true })
  assert.ok(round("media") < 0.3, `cortado: ${round("media")}`)
  run(k, { op: "mesh.cylinder", name: "viva", radius: 0.1, height: 0.3, segments: 24 }, { op: "modifier.add", target: "viva", type: "slice", axis: "x", at: [0.031, -0.02] }, { op: "modifier.add", target: "viva", type: "slice", axis: "x", at: -0.047, clear: "below" })
  assert.ok(round("viva") < 0.3, `con modificadores: ${round("viva")}`)
  // Un anillo de más entre dos aristas de arriba abajo
  run(k, { op: "mesh.cylinder", name: "anillo", radius: 0.1, height: 0.3, segments: 24 }, { op: "mesh.loopcut", target: "anillo", edges: { boundaryOf: "top" }, at: 0.3 })
  assert.ok(round("anillo") < 0.3, `con anillos: ${round("anillo")}`)
  // Con un suavizado más bajo se quieren ver las facetas
  assert.ok(off(hole, (_, f) => hole.faceNormal(f), 2) < 2.01)
  // Guardar y abrir no lo pierde
  await k.io({ action: "save", file: "redondo" })
  await k.io({ action: "open", file: "redondo", force: true })
  const again = seen(k, "bola")
  assert.ok(again.soft)
  again.soft!.forEach((v, i) => near(v, hole.soft![i], 1e-5))
})

test("el redondeo de un corte va con la malla: girada, reflejada, copiada, doblada y unida", () => {
  const k: any = fresh()
  run(k, { op: "mesh.sphere", name: "bola", radius: 0.1, kind: "uv", segments: 32, rings: 16 } as Op)
  const whole = off(seen(k, "bola"), (p) => p)
  run(k, { op: "mesh.imprint", target: "bola", outline: { circle: 0.05 } })
  const m = seen(k, "bola"), clean = off(m, (p) => p)
  assert.ok(m.soft && clean < whole + 0.6, `${clean}, y entera ${whole}`)
  for (const M of [m4.compose([1, 2, 3], [20, 30, 40], [1, 1, 1]), m4.compose([1, 0, 0], [0, 0, 10], [-1, 1, 1]), m4.compose([0, 0, 0], [0, 0, 0], [2, 2, -2])]) {
    const t = m.transformed(M), c: Vec3 = [M[12], M[13], M[14]]
    near(off(t, (p) => v3.sub(p, c)), clean, 0.02)
    // Mover los vértices uno a uno da lo mismo que la matriz, si no la refleja
    if (m4.det3(M) > 0) near(off(m.withPositions(t.P), (p) => v3.sub(p, c)), clean, 0.02)
  }
  near(off(m.flipped(), (p) => v3.neg(p)), clean, 0.02)
  const pair = mergeMeshes([{ mesh: box([0.1, 0.1, 0.1]) }, { mesh: m, matrix: m4.translation([1, 0, 0]) }])
  near(off(pair, (p) => (p[0] > 0.5 ? v3.sub(p, [1, 0, 0]) : null)), clean, 0.02)
  // Las copias iguales siguen compartiendo la malla, y dos que solo cambian en eso no
  run(k, { op: "object.duplicate", target: "bola", name: "otra", move: [1, 0, 0] }, { op: "object.apply", target: "bola" })
  assert.equal(seen(k, "otra"), seen(k, "bola"))
  // Los triángulos que se dibujan llevan lo apuntado
  const tri = shownTriangles(get(k, "bola"))
  let most = 0
  for (let i = 0; i < tri.positions.length; i += 3) most = Math.max(most, Math.acos(Math.min(1, v3.dot(v3.norm([tri.positions[i], tri.positions[i + 1], tri.positions[i + 2]]), [tri.normals[i], tri.normals[i + 1], tri.normals[i + 2]]))))
  near((most * 180) / Math.PI, clean, 0.02)
})

test("un dibujo marcado en algo doblado lleva la veta de antes de doblarlo", () => {
  const k: any = fresh()
  run(k, { op: "curve.create", name: "arco", points: [[-0.5, 0, 0], [0, 0, 0.1], [0.5, 0, 0]], curve: 8 }, { op: "mesh.box", name: "tabla", size: [1, 0.1, 0.02] }, { op: "modifier.add", target: "tabla", type: "curve", along: "arco", fit: true })
  const flat0 = textureMesh(get(k, "tabla")).area()
  run(k, { op: "modifier.add", target: "tabla", type: "imprint", outline: { rect: [0.2, 0.05] }, facing: "top" })
  const m = seen(k, "tabla"), flat = textureMesh(get(k, "tabla"))
  assert.equal(flat.nv, m.nv)
  near(flat.area(), flat0, 1e-9, "la forma recta mide lo mismo")
  assert.ok(flat.bbox().max[2] - flat.bbox().min[2] < 0.0201, "y sigue recta")
  // Fuera se ha estirado lo que la curva mide de más
  const long = k.ask({ what: "curve", object: "arco" }).length
  near(facing(flat, "imprint", [0, 0, 1]), (0.2 * 0.05) / long, 2e-4)
})

test("lo importado se ve como en su programa de origen, y lo que exporta Kulture vuelve igual", async () => {
  const k: any = fresh()
  run(k, { op: "mesh.sphere", name: "bola", radius: 0.1, kind: "uv", segments: 24, rings: 12 } as Op, { op: "mesh.cylinder", name: "t", radius: 0.03, height: 0.4, rotate: [90, 0, 0] }, { op: "mesh.boolean", target: "bola", tool: "t", mode: "difference" })
  const key = (t: any, i: number): string => [0, 1, 2].map((c) => Math.round(t.positions[i + c] * 1e5)).join(), was = shownTriangles(get(k, "bola")), dirs = new Map<string, Vec3[]>()
  for (let i = 0; i < was.positions.length; i += 3) { const id = key(was, i); dirs.set(id, [...(dirs.get(id) ?? []), [was.normals[i], was.normals[i + 1], was.normals[i + 2]]]) }
  await k.io({ action: "export", file: "bola.glb" })
  run(k, { op: "object.delete", target: "bola" }, { op: "object.import", file: "bola.glb", name: "vuelta" })
  const id = [...k.doc.state.objects.values()].find((o: any) => o.mesh)!.id, now = shownTriangles(get(k, id)), M = worldMatrix(k.doc.state, get(k, id))
  let worst = 1, met = 0
  for (let i = 0; i < now.positions.length; i += 3) {
    const p = m4.point(M, [now.positions[i], now.positions[i + 1], now.positions[i + 2]]), n = v3.norm(m4.dir(M, [now.normals[i], now.normals[i + 1], now.normals[i + 2]])), near0 = dirs.get(p.map((v) => Math.round(v * 1e5)).join())
    if (!near0) continue
    met++
    worst = Math.min(worst, Math.max(...near0.map((d) => v3.dot(d, n))))
  }
  assert.ok(met > now.positions.length / 3 / 2, `${met}`)
  assert.ok(worst > Math.cos((2.1 * Math.PI) / 180), `${(Math.acos(worst) * 180) / Math.PI}°`)
})

test("un texto grabado en algo curvo no deja caras cruzadas, por fino que pase entre dos facetas, y su fondo queda a la hondura pedida", () => {
  const k = fresh()
  for (const segments of [32, 64, 256]) for (const font of ["georgia bold", "times"]) for (const depth of [-0.0015, 0.0015]) {
    run(k, { op: "mesh.lathe", name: "b", profile: [[0, 0], [0.04, 0], [0.04, 0.16], [0.015, 0.2], [0.015, 0.25], [0, 0.25]], segments }, { op: "mesh.imprint", target: "b", outline: { text: "ACEITE", size: 0.018, font }, at: [0, -0.04, 0.08], depth })
    const m: PolyMesh = get(k, "b").mesh, what = `${segments} ${font} ${depth}`, apothem = 0.04 * Math.cos(Math.PI / segments)
    let crossed = 0
    for (let f = 0; f < m.nf; f++) if (foldedFace(m, f)) crossed++
    assert.equal(crossed, 0, what)
    // El fondo de cada letra es paralelo a su faceta: a la misma distancia de ella en todas partes
    for (let f = 0; f < m.nf; f++) if (m.regionOf(f) === "imprint") { const n = m.faceNormal(f); near(v3.dot(n, m.vert(m.FV[m.FO[f]])), apothem + depth, 1e-9, what) }
    run(k, { op: "object.delete", target: "b" })
  }
})
