import { test } from "node:test"
import assert from "./asegura.ts"
import * as prim from "../src/mesh/primitives.ts"
import { thicken } from "../src/mesh/thick.ts"
import { capped } from "../src/mesh/rings.ts"
import * as edit from "../src/mesh/edit.ts"
import { insetFaces } from "../src/mesh/inset.ts"
import { PolyMesh, cornerNormals, normalsLike, toTriangles } from "../src/mesh/mesh.ts"
import { gestured } from "../src/mesh/gesture.ts"
import { extreme } from "../src/mesh/extremes.ts"

const close = (a: number, b: number, tol = 1e-6) => assert.ok(Math.abs(a - b) <= tol, `${a} ≈ ${b}`)

/** Una malla cerrada y bien hecha: cada arista la comparten exactamente dos caras y el volumen es positivo. */
function assertClosed(m: PolyMesh, name: string) {
  for (const [, faces] of m.edges()) assert.equal(faces.length, 2, `${name}: arista con ${faces.length} caras`)
  assert.ok(m.volume() > 0, `${name}: volumen ${m.volume()}`)
}

const maskOf = (m: PolyMesh, region: string) => {
  const mask = new Uint8Array(m.nf)
  for (let f = 0; f < m.nf; f++) if (m.regionOf(f) === region) mask[f] = 1
  return mask
}

test("las figuras básicas son cerradas y miran hacia fuera", () => {
  const shapes: [string, PolyMesh][] = [
    ["box", prim.box([2, 3, 4], [2, 3, 1])],
    ["cylinder", prim.cylinder({ radius: 1, height: 2, segments: 16, rings: 2 })],
    ["cylinder fan", prim.cylinder({ radius: 1, height: 2, segments: 12, caps: "fan" })],
    ["cone", prim.cylinder({ radius: 1, radiusTop: 0, height: 2, segments: 12 })],
    ["uvSphere", prim.uvSphere(1, 16, 8)],
    ["quadSphere", prim.quadSphere(1, 4)],
    ["icoSphere", prim.icoSphere(1, 2)],
    ["torus", prim.torus(1, 0.3, 16, 8)],
    ["capsule", prim.capsule(0.5, 2, 12, 4)],
    ["lathe", prim.lathe([[0.5, 0], [1, 1], [0.3, 2]], 16)],
    ["tube", prim.tube([[0, 0, 0], [0, 0, 1], [1, 0, 2], [2, 1, 2]], [0.3, 0.25, 0.2, 0.1], 10)],
  ]
  for (const [name, m] of shapes) assertClosed(m, name)
})

test("la caja tiene el volumen y las regiones esperadas", () => {
  const m = prim.box([2, 3, 4])
  close(m.volume(), 24)
  assert.deepEqual(m.regionCounts(), { right: 1, left: 1, back: 1, front: 1, top: 1, bottom: 1 })
  assert.deepEqual(m.faceNormal(maskOf(m, "top").indexOf(1)), [0, 0, 1])
  assert.deepEqual(m.faceNormal(maskOf(m, "front").indexOf(1)), [0, -1, 0])
})

test("el volumen de las esferas se acerca al real", () => {
  const exact = (4 / 3) * Math.PI
  assert.ok(Math.abs(prim.uvSphere(1, 48, 24).volume() - exact) < 0.05)
  assert.ok(Math.abs(prim.icoSphere(1, 3).volume() - exact) < 0.05)
  assert.ok(Math.abs(prim.quadSphere(1, 12).volume() - exact) < 0.05)
})

test("extruir la cara de arriba suma volumen y deja la malla cerrada", () => {
  const m = prim.box([1, 1, 1])
  const out = edit.extrudeFaces(m, maskOf(m, "top"), { distance: 0.5, tag: "torre" })
  assertClosed(out, "extrude")
  close(out.volume(), 1.5)
  assert.equal(out.regionCounts()["torre.side"], 4)
  assert.equal(out.regionCounts()["top"], 1)
  close(out.bbox().max[2], 1.0)
})

test("extruir caras por separado crea una torre por cara", () => {
  const m = prim.box([2, 1, 1], [2, 1, 1])
  const out = edit.extrudeFaces(m, maskOf(m, "top"), { distance: 1, mode: "individual", scale: 0.5 })
  assertClosed(out, "extrude individual")
  assert.equal(out.regionCounts()["extrude.side"], 8)
})

test("insertar una cara crea el marco y conserva el volumen", () => {
  const m = prim.box([2, 2, 2])
  const out = insetFaces(m, maskOf(m, "top"), { amount: 0.25 }).mesh
  assertClosed(out, "inset")
  close(out.volume(), 8)
  assert.equal(out.regionCounts()["inset.rim"], 4)
  const top = maskOf(out, "top").indexOf(1)
  close(out.faceArea(top), 1.5 * 1.5)
})

test("insertar una región mueve solo su borde", () => {
  const m = prim.box([2, 2, 2], [2, 2, 1])
  const out = insetFaces(m, maskOf(m, "top"), { amount: 0.25, mode: "region", depth: -0.5 }).mesh
  assertClosed(out, "inset region")
  let area = 0
  const mask = maskOf(out, "top")
  for (let f = 0; f < out.nf; f++) if (mask[f]) area += out.faceArea(f)
  close(area, 1.5 * 1.5)
  close(out.volume(), 8 - 0.5 * (2 * 2 + 1.5 * 1.5 + Math.sqrt(4 * 2.25)) / 3, 1e-6)
})

test("subdividir conserva la malla cerrada y multiplica las caras", () => {
  const m = prim.box([2, 2, 2])
  const s = edit.subdivide(m, 2)
  assertClosed(s, "subdivide")
  assert.equal(s.nf, 6 * 16)
  assert.ok(s.volume() < 3 && s.volume() > 2.6) // un cubo subdividido encoge hacia una forma casi esférica
  const simple = edit.subdivide(m, 1, true)
  close(simple.volume(), 8)
})

test("cortar por un plano añade un anillo de aristas sin cambiar la forma", () => {
  const m = prim.box([2, 2, 2])
  const out = edit.slicePlane(m, [0, 0, 0.5], [0, 0, 1])
  assertClosed(out, "slice")
  close(out.volume(), 8)
  assert.equal(out.nf, 10)
  assert.equal(out.nv, 12)
})

test("cortar y borrar un lado con tapa deja media caja cerrada", () => {
  const m = prim.box([2, 2, 2])
  const out = edit.slicePlane(m, [0, 0, 0], [0, 0, 1], { clear: "above", cap: capped })
  assertClosed(out, "slice clear")
  close(out.volume(), 4)
  close(out.bbox().max[2], 0)
})

test("espejo con recorte une las dos mitades", () => {
  const m = prim.box([2, 2, 2]).transformed([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0.5, 0, 0, 1])
  const out = edit.mirror(m, 0, { clip: true })
  assertClosed(out, "mirror")
  close(out.volume(), 2 * 1.5 * 4)
  close(out.bbox().min[0], -1.5)
})

test("dar grosor a un plano crea un sólido cerrado", () => {
  const out = thicken(prim.plane([2, 2], [2, 2]), { thickness: () => 0.1, out: 0, rim: true, clamp: true }).mesh
  assertClosed(out, "solidify")
  close(out.volume(), 0.4)
})

test("tapar agujeros cierra un cilindro sin tapas", () => {
  const open = prim.cylinder({ radius: 1, height: 2, segments: 12, caps: "none" })
  const { mesh, filled } = edit.fillHoles(open)
  assert.equal(filled, 2)
  assertClosed(mesh, "fillHoles")
})

test("soldar funde vértices duplicados", () => {
  const a = prim.box([1, 1, 1])
  const b2 = a.transformed([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 1, 0, 0, 1])
  const both = edit.weld(joinTwo(a, b2), 1e-5)
  assert.equal(both.merged, 4)
})

function joinTwo(a: PolyMesh, b: PolyMesh): PolyMesh {
  const P = [...a.P, ...b.P]
  const FO = [...a.FO, ...b.FO.slice(1).map((o) => o + a.FV.length)]
  const FV = [...a.FV, ...b.FV.map((v) => v + a.nv)]
  return new PolyMesh(P, FO, FV, [...a.FR, ...b.FR], [...a.FM, ...b.FM], a.regions)
}

test("las deformaciones mantienen la topología", () => {
  const m = edit.subdivide(prim.box([1, 1, 4], [1, 1, 8]), 1, true)
  for (const d of [
    { kind: "taper", axis: 2, start: 1, end: 0.2 },
    { kind: "twist", axis: 2, angle: 90 },
    { kind: "bend", axis: 2, toward: 0, angle: 90 },
    { kind: "inflate", amount: 0.1 },
    { kind: "noise", amount: 0.05, scale: 0.5, seed: 3 },
    { kind: "spherify", factor: 0.5 },
  ] as edit.Deform[]) {
    const out = edit.deform(m, d)
    assert.equal(out.nf, m.nf)
    assertClosed(out, d.kind)
  }
  const tapered = edit.deform(prim.box([2, 2, 2]), { kind: "taper", axis: 2, start: 1, end: 0 })
  close(tapered.volume(), 8 / 3)
})

test("triangular da buffers coherentes para dibujar", () => {
  const m = prim.cylinder({ radius: 1, height: 1, segments: 8 })
  const t = toTriangles(m, 30)
  assert.equal(t.positions.length, t.normals.length)
  assert.equal(t.positions.length / 9, t.triFace.length)
  assert.equal(t.triFace.length, 8 * 2 + 6 * 2)
  for (let i = 0; i < t.normals.length; i += 3) close(Math.hypot(t.normals[i], t.normals[i + 1], t.normals[i + 2]), 1, 1e-5)
})

test("el vértice que llega más lejos en una dirección es el mismo que mirándolos todos", () => {
  let seed = 7
  const rnd = () => ((seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) / 2 ** 32) * 2 - 1
  const dot = (P: ArrayLike<number>, i: number, d: number[]) => d[0] * P[i] + d[1] * P[i + 1] + d[2] * P[i + 2]
  const clouds: Record<string, number[]> = {
    esfera: prim.uvSphere(0.5, 40, 24).P as number[],
    cubo: Array.from({ length: 3 * 1000 }, (_, i) => [i % 10, Math.floor(i / 10) % 10, Math.floor(i / 100)]).slice(0, 1000).flat(),
    plana: Array.from({ length: 400 }, () => [rnd(), rnd() * 0.3, 0]).flat(),
    aguja: Array.from({ length: 300 }, (_, i) => [i * 1e-3, 0, 1000 + rnd()]).flat(),
    suelta: Array.from({ length: 700 }, () => [rnd(), rnd(), rnd()]).flat(),
  }
  for (const [name, P] of Object.entries(clouds))
    for (let n = 0; n < 600; n++) {
      // También direcciones justo en los ejes y en las diagonales, donde se juntan los triángulos del reparto
      const d = n % 7 === 0 ? [Math.sign(rnd()), 0, 0] : n % 7 === 1 ? [0, rnd() > 0 ? 1 : -1, 1] : n % 7 === 2 ? [1, 1, -1] : [rnd(), rnd(), rnd() * (n % 3)]
      let best = -Infinity
      for (let i = 0; i < P.length; i += 3) best = Math.max(best, dot(P, i, d))
      const got = dot(P, extreme(P, d[0], d[1], d[2]), d)
      assert.ok(best - got <= 1e-12 * (1 + Math.abs(best)), `${name}, dirección ${d}: ${got} en vez de ${best}`)
    }
})

test("la tabla de aristas dice lo mismo que un Map, en el mismo orden, y ocupa mucho menos", () => {
  const plain = (m: PolyMesh) => {
    const map = new Map<number, number[]>()
    for (let f = 0; f < m.nf; f++) { const v = m.face(f); v.forEach((a, i) => { const id = m.edgeKey(a, v[(i + 1) % v.length]); if (map.has(id)) map.get(id)!.push(f); else map.set(id, [f]) }) }
    return map
  }
  // Una esfera, una abierta, una con aristas de tres y cuatro caras, y una vacía
  const fan = new PolyMesh([0, 0, 0, 0, 0, 1, 1, 0, 0, 0, 1, 0, -1, 0, 0, 0, -1, 0], [0, 3, 6, 9, 12], [0, 1, 2, 0, 1, 3, 0, 1, 4, 0, 1, 5], [0, 0, 0, 0], [0, 0, 0, 0], [""])
  for (const m of [prim.quadSphere(1, 12), new PolyMesh([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0], [0, 4], [0, 1, 2, 3], [0], [0], [""]), fan, PolyMesh.empty()]) {
    const want = plain(m), got = m.edges()
    assert.equal(got.size, want.size)
    assert.deepEqual([...got], [...want])
    assert.deepEqual([...got.keys()], [...want.keys()])
    assert.deepEqual([...got.values()], [...want.values()])
    for (const [id, faces] of want) assert.ok(got.has(id) && got.get(id)!.join() === faces.join())
    assert.ok(!got.has(1e9) && got.get(1e9) === undefined)
  }
  // Lo que devuelve es de quien lo pide: tocarlo no cambia la malla
  const edge = fan.edgeKey(0, 1)
  fan.edges().get(edge)!.pop()
  assert.deepEqual(fan.edges().get(edge), [0, 1, 2, 3])
})

/** Una capa fina que acaba en filo: por arriba sube `rise` grados hacia el centro y por abajo es plana. Un tejado a dos aguas, cerrado. */
function wedge(rise: number): PolyMesh {
  const h = Math.tan((rise * Math.PI) / 180)
  return new PolyMesh([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0, 0, -1, h, 0, 1, h], [0, 4, 8, 12, 15, 18], [0, 3, 2, 1, 1, 2, 5, 4, 0, 4, 5, 3, 0, 1, 4, 2, 3, 5], [0, 0, 0, 0, 0], [0, 0, 0, 0, 0], [""])
}
/** Hacia dónde mira la vertiente derecha en el filo de abajo, y su propia cara. */
const eaves = (m: PolyMesh, smooth: number) => { const N = cornerNormals(m, smooth), k = m.FO[1]; return { edge: [N[k * 3], N[k * 3 + 1], N[k * 3 + 2]], own: [...m.faceNormals().slice(3, 6)] } }

test("el filo de una capa fina mira a donde miran sus caras, aunque se pida todo suave", () => {
  // Una mantequilla que se acaba en nada sobre el pan salía con el borde negro: su esquina miraba de lado y hacia abajo
  for (const rise of [5, 20, 40]) {
    const m = wedge(rise)
    assertClosed(m, `cuña de ${rise}°`)
    const { edge, own } = eaves(m, 180), cos = edge[0] * own[0] + edge[1] * own[1] + edge[2] * own[2]
    assert.ok(cos > 0.9 && edge[2] > 0.5, `cuña de ${rise}°: la esquina mira a ${edge.map((x) => x.toFixed(2))} y su cara a ${own.map((x) => x.toFixed(2))}`)
  }
})

test("lo que no es un filo se sigue suavizando entero", () => {
  const cube = toTriangles(prim.box([1, 1, 1]), 180)
  assert.equal(cube.vert.length, 8)
  for (const x of cube.N) close(Math.abs(x), Math.sqrt(1 / 3), 1e-6)
  // Un tubo de cuatro lados, un cono ancho y el canto de una lámina
  for (const m of [prim.torus(1, 0.2, 24, 4), prim.box([1, 1, 0.01], [4, 4, 1]), prim.uvSphere(1, 16, 8)]) assert.equal(toTriangles(m, 180).vert.length, m.nv)
})

test("de lo suave al filo se pasa poco a poco: dos bordes casi iguales se ven casi iguales", () => {
  let last: number[] | null = null
  for (let rise = 89; rise >= 30; rise--) {
    const { edge } = eaves(wedge(rise), 180)
    if (last) assert.ok(edge[0] * last[0] + edge[1] * last[1] + edge[2] * last[2] > Math.cos((6 * Math.PI) / 180), `de ${rise + 1}° a ${rise}° salta de ${last.map((x) => x.toFixed(2))} a ${edge.map((x) => x.toFixed(2))}`)
    last = edge
  }
})

test("las normales de un filo son las mismas se pidan como se pidan, también con un gesto", () => {
  const m = wedge(30), N = cornerNormals(m, 180), tri = toTriangles(m, 180)
  tri.corner.forEach((u, c) => {
    const v = tri.vert[u], f = tri.triFace[(c / 3) | 0]
    let k = m.FO[f]
    while (m.FV[k] !== v) k++
    for (let i = 0; i < 3; i++) assert.equal(tri.N[u * 3 + i], N[k * 3 + i])
  })
  // Con un gesto que la aplasta: lo mismo que rehaciéndola
  const flat = m.withPositions(m.P.map((x, i) => (i % 3 === 2 ? x * 0.3 : x))), quick = gestured(flat, m, tri, 180), whole = toTriangles(flat, 180, tri)
  assert.deepEqual([...quick.N], [...whole.N])
  assert.deepEqual([...quick.corner], [...whole.corner])
  // Y en un archivo, donde el gesto no puede partir una esquina en dos, sale la de en medio y no una cualquiera
  const blunt = wedge(85), one = toTriangles(blunt, 180), bent = normalsLike(blunt.withPositions(m.P), 180, one)
  // En los cuatro de abajo, que con la cuña empinada son una sola esquina cada uno
  for (let u = 0; u < one.vert.length; u++) {
    if (one.vert[u] > 3) continue
    assert.equal(one.vert.filter((v) => v === one.vert[u]).length, 1)
    const looks = new Map<string, number[]>()
    m.FV.forEach((v, k) => { if (v === one.vert[u]) looks.set([N[k * 3], N[k * 3 + 1], N[k * 3 + 2]].join(), [N[k * 3], N[k * 3 + 1], N[k * 3 + 2]]) })
    const mid = [...looks.values()].reduce((s, x) => s.map((a, i) => a + x[i]), [0, 0, 0]), l = Math.hypot(...mid)
    for (let i = 0; i < 3; i++) close(bent[u * 3 + i], mid[i] / l, 1e-5)
  }
})
