// Unir contornos (mesh.bridge) y cortar en anillo (mesh.loopcut): medidas exactas y mallas que siguen cerradas.
import { test } from "node:test"
import assert from "./asegura.ts"
import { fresh } from "./ayuda.ts"

type Op = Record<string, unknown>
const run = (k: any, ...ops: Op[]): any => {
  const r = k.do({ ops })
  assert.ok(r.ok, JSON.stringify(r.error))
  return r
}
const last = (k: any, ...ops: Op[]): any => run(k, ...ops).results.at(-1)
const fails = (k: any, op: Op, re: RegExp, code?: string): void => {
  const r = k.do({ ops: [op] })
  assert.equal(r.ok, false, JSON.stringify(op))
  assert.match(`${r.error.message} ${r.error.hint ?? ""}`, re)
  if (code) assert.equal(r.error.code, code)
}
const meshOf = (k: any, id: string): any => k.doc.state.objects.get(id).mesh
const near = (a: number, b: number, e: number, why = ""): void => assert.ok(Math.abs(a - b) <= e, `${why} ${a} ≠ ${b}`)
/** Aristas abiertas y aristas mal cosidas (más de dos caras, o dos que la recorren en el mismo sentido). */
const seams = (m: any): { open: number; bad: number } => {
  let open = 0, bad = 0
  for (const f of m.edges().values()) f.length === 1 ? open++ : f.length > 2 && bad++
  const ways = new Set<number>()
  for (let f = 0; f < m.nf; f++) m.face(f).forEach((a: number, i: number, v: number[]) => {
    const key = a * m.nv + v[(i + 1) % v.length]
    if (ways.has(key)) bad++
    ways.add(key)
  })
  return { open, bad }
}
const euler = (m: any): number => m.nv - m.edges().size + m.nf
const solid = (m: any, holes: number): void => {
  assert.deepEqual(seams(m), { open: 0, bad: 0 })
  assert.equal(euler(m), 2 - 2 * holes, "agujeros")
}

test("bridge: cuello entre dos piezas, agujero pasante y asa, con el volumen que toca", () => {
  // Dos cubos separados medio metro y unidos: tres prismas seguidos
  let k = fresh()
  const two: Op[] = [{ op: "mesh.box", name: "a", size: [1, 1, 1] }, { op: "mesh.box", name: "b", size: [1, 1, 1], at: [0, 0, 1.5] }, { op: "object.join", target: ["a", "b"], pivot: [0, 0, 0] }]
  let r = last(k, ...two, { op: "mesh.bridge", target: "a", from: { where: "n.z > 0.9 && c.z < 1" }, to: { where: "n.z < -0.9 && c.z > 0" }, tag: "cuello" })
  solid(meshOf(k, "a"), 0)
  near(meshOf(k, "a").volume(), 2.5, 1e-12)
  assert.deepEqual([r.added, r.sides, r.segments, r.length, r.closed, r.newRegion, meshOf(k, "a").regionCounts().cuello], [4, [4, 4], 1, 0.5, true, "cuello", 4])
  // De una cara a la opuesta, con marco: un agujero
  k = fresh()
  run(k, { op: "mesh.box", name: "c", size: [1, 1, 1] })
  fails(k, { op: "mesh.bridge", target: "c", from: "top", to: "bottom" }, /marco.*mesh\.inset/s, "bad_params")
  r = last(k, { op: "mesh.inset", target: "c", faces: ["top", "bottom"], amount: 0.25 }, { op: "mesh.bridge", target: "c", from: "top", to: "bottom", tag: "tunel" })
  solid(meshOf(k, "c"), 1)
  near(meshOf(k, "c").volume(), 0.75, 1e-12)
  near(r.volume, 0.75, 1e-9)
  // Retorcido un cuarto de vuelta sigue siendo un agujero, y más ancho por la mitad nunca
  k = fresh()
  r = last(k, { op: "mesh.box", name: "c", size: [1, 1, 1] }, { op: "mesh.inset", target: "c", faces: ["top", "bottom"], amount: 0.25 }, { op: "mesh.bridge", target: "c", from: "top", to: "bottom", twist: 90 })
  solid(meshOf(k, "c"), 1)
  assert.equal(r.twist, 90)
  assert.ok(meshOf(k, "c").volume() > 0.75 && meshOf(k, "c").volume() < 0.8, String(meshOf(k, "c").volume()))
  // Dos caras que miran al mismo lado: sale en arco. Medio toro de sección 1 × 1 y radio 1
  k = fresh()
  r = last(k, { op: "mesh.box", name: "a", size: [1, 1, 1], at: [-1, 0, 0] }, { op: "mesh.box", name: "b", size: [1, 1, 1], at: [1, 0, 0] }, { op: "object.join", target: ["a", "b"], pivot: [0, 0, 0] },
    { op: "mesh.bridge", target: "a", from: { where: "n.z > 0.9 && c.x < 0" }, to: { where: "n.z > 0.9 && c.x > 0" }, tag: "asa" })
  solid(meshOf(k, "a"), 0)
  near(meshOf(k, "a").volume(), 2 + Math.PI, (2 + Math.PI) * 0.01, "medio toro:")
  near(r.max[2], 0.5 + 1.5, 0.02, "altura del arco:")
  fails(k, { op: "mesh.bridge", target: "a", from: { where: "n.y > 0.9 && c.x < -0.9" }, to: { where: "n.y > 0.9 && c.x > 0.9" }, curve: 0 }, /mismo lado.*arco/s)
})

test("bridge: contornos con distinto número de vértices, tubos con grosor y bordes abiertos", () => {
  for (const [a, b] of [[4, 16], [7, 32], [32, 7], [12, 12]]) {
    const k = fresh(), r = last(k, { op: "mesh.cylinder", name: "a", radius: 0.5, height: 1, segments: a }, { op: "mesh.cylinder", name: "b", radius: 0.4, height: 1, segments: b, at: [0, 0, 2] }, { op: "object.join", target: ["a", "b"], pivot: [0, 0, 0] },
      { op: "mesh.bridge", target: "a", from: { where: "n.z > 0.9 && c.z < 1" }, to: { where: "n.z < -0.9 && c.z > 1" } })
    solid(meshOf(k, "a"), 0)
    assert.equal(r.added, Math.max(a, b), "las caras justas")
    // Ninguna cara nueva queda sin área ni mira hacia dentro
    const m = meshOf(k, "a")
    for (let f = 0; f < m.nf; f++) if (m.regionOf(f) === "bridge") assert.ok(m.faceArea(f) > 1e-4 && m.faceNormal(f)[0] * m.faceCenter(f)[0] + m.faceNormal(f)[1] * m.faceCenter(f)[1] > 0)
  }
  // Un aro partido tiene dos contornos por lado: el de fuera y el de dentro
  const ring: Op = { op: "mesh.lathe", profile: [[0.4, 0], [0.5, 0], [0.5, 1], [0.4, 1], [0.4, 0]], segments: 24 }
  let k = fresh()
  let r = last(k, { ...ring, name: "a" }, { ...ring, name: "b", at: [0, 0, 2] }, { op: "object.join", target: ["a", "b"], pivot: [0, 0, 0] }, { op: "mesh.bridge", target: "a", from: { where: "n.z > 0.9 && c.z < 1.1" }, to: { where: "n.z < -0.9 && c.z > 1.9" } })
  solid(meshOf(k, "a"), 1)
  near(meshOf(k, "a").volume(), 3 * 24 * 0.5 * Math.sin(Math.PI / 12) * (0.25 - 0.16), 1e-9)
  // Codo: los mismos dos aros, en ángulo recto. El grosor se conserva en toda la curva
  k = fresh()
  r = last(k, { ...ring, name: "a" }, { ...ring, name: "b", at: [2, 0, 2], rotate: [0, 90, 0] }, { op: "object.join", target: ["a", "b"], pivot: [0, 0, 0] }, { op: "mesh.bridge", target: "a", from: { where: "n.z > 0.9 && c.z > 0.9 && c.x < 1" }, to: { where: "n.x < -0.9 && abs(c.x - 2) < 0.01" }, tag: "codo" })
  solid(meshOf(k, "a"), 1)
  assert.equal(r.curve, 1)
  // Dos tubos sin tapas: une los dos huecos que se piden y deja abiertos los de los extremos
  const pipe: Op = { op: "mesh.lathe", profile: [[0.5, 0], [0.5, 1]], segments: 24 }
  k = fresh()
  run(k, { ...pipe, name: "a" }, { op: "mesh.delete", target: "a", faces: ["top", "bottom"] }, { ...pipe, name: "b", at: [0, 0, 2] }, { op: "mesh.delete", target: "b", faces: ["top", "bottom"] }, { op: "object.join", target: ["a", "b"], pivot: [0, 0, 0] })
  fails(k, { op: "mesh.bridge", target: "a" }, /4 huecos.*from.*to/s, "bad_selection")
  r = last(k, { op: "mesh.bridge", target: "a", from: { hole: [0, 0, 1] }, to: { hole: [0, 0, 2] } })
  assert.deepEqual([seams(meshOf(k, "a")), r.openEdges], [{ open: 48, bad: 0 }, 48])
  // Con solo dos huecos no hace falta decir cuáles
  r = last(k, { op: "mesh.bridge", target: "a", segments: 3 })
  solid(meshOf(k, "a"), 1)
  assert.equal(r.closed, true)
})

test("bridge: una tira entre dos bordes sueltos, recta o siguiendo la superficie", () => {
  const k = fresh(), sheet = (name: string, x: number, n: number, rotate = [0, 0, 0]): Op => ({ op: "mesh.plane", name, size: [1, 1], segments: [1, n], at: [x, 0, 0], rotate })
  let r = last(k, sheet("a", 0, 3), sheet("b", 2, 3), { op: "object.join", target: ["a", "b"], pivot: [0, 0, 0] }, { op: "mesh.bridge", target: "a", from: { edges: { where: "abs(m.x - 0.5) < 0.01" } }, to: { edges: { where: "abs(m.x - 1.5) < 0.01" } } })
  let m = meshOf(k, "a")
  near(m.area(), 3, 1e-9)
  assert.deepEqual([r.added, seams(m)], [3, { open: 2 * 3 + 6, bad: 0 }])
  for (let f = 0; f < m.nf; f++) assert.ok(m.faceNormal(f)[2] > 0.999, "todas miran arriba")
  // Con otro número de vértices
  r = last(k, sheet("c", 0, 2), sheet("d", 2, 5), { op: "object.join", target: ["c", "d"], pivot: [0, 0, 0] }, { op: "mesh.bridge", target: "c", from: { edges: { where: "abs(m.x - 0.5) < 0.01" } }, to: { edges: { where: "abs(m.x - 1.5) < 0.01" } } })
  near(meshOf(k, "c").area(), 3, 1e-9)
  assert.equal(seams(meshOf(k, "c")).bad, 0)
  // En ángulo recto y con curva: un cuarto de cilindro de radio 1
  r = last(k, sheet("e", 0, 1), { op: "mesh.plane", name: "f", size: [1, 1], at: [1.5, 0, 1.5], rotate: [0, -90, 0] }, { op: "object.join", target: ["e", "f"], pivot: [0, 0, 0] },
    { op: "mesh.bridge", target: "e", from: { edges: { where: "abs(m.x - 0.5) < 0.01" } }, to: { edges: { where: "abs(m.z - 1) < 0.01" } }, curve: 1 })
  near(meshOf(k, "e").area(), 2 + Math.PI / 2, 0.01)
  assert.ok(r.segments >= 6)
})

test("bridge: lo que no puede hacer lo dice, y cómo se arregla", () => {
  const k = fresh()
  run(k, { op: "mesh.box", name: "a", size: [1, 1, 1] }, { op: "mesh.box", name: "b", size: [1, 1, 1], at: [0, 0, 3] })
  fails(k, { op: "mesh.bridge", target: "a", from: "top", to: "front" }, /se tocan.*inset/s, "bad_params")
  fails(k, { op: "mesh.bridge", target: "a", from: "top" }, /1 contorno.*dos/s, "bad_selection")
  fails(k, { op: "mesh.bridge", target: "a" }, /0 huecos.*caras/s, "bad_selection")
  fails(k, { op: "mesh.bridge", target: "a", from: { hole: [0, 0, 0] }, to: "top" }, /ningún hueco/, "bad_selection")
  fails(k, { op: "mesh.bridge", target: "a", from: { hole: "arriba" }, to: "top" }, /\[x, y, z\]/, "bad_params")
  fails(k, { op: "mesh.bridge", target: "a", from: { edges: { boundaryOf: "top" } }, to: "bottom" }, /borde abierto/, "bad_selection")
  fails(k, { op: "mesh.bridge", target: "a", from: "tapa", to: "bottom" }, /tapa/)
  fails(k, { op: "mesh.bridge", target: "a", to: "bottom" }, /from/, "bad_params")
  run(k, { op: "object.join", target: ["a", "b"], pivot: [0, 0, 0] })
  fails(k, { op: "mesh.bridge", target: "a", from: { where: "c.z > 2" }, to: { where: "c.z < 1 && n.z > 0.9" } }, /pieza entera/, "bad_selection")
  // Un nombre de otro programa lleva a la operación
  const r = (k as any).do({ ops: [{ op: "mesh.bridge_edge_loops", target: "a" }] })
  assert.match(r.error.hint, /mesh\.bridge/)
})

test("loopcut: una arista basta, la vuelta se cierra sola y los cortes van donde se dice", () => {
  const box: Op = { op: "mesh.box", name: "a", size: [1, 1, 2] }, heights = (m: any): number[] => [...new Set<number>(Array.from({ length: m.nv }, (_, v) => Math.round(m.vert(v)[2] * 1e6) / 1e6))].sort((x, y) => x - y)
  let k = fresh(), r = last(k, box, { op: "mesh.loopcut", target: "a", edges: { near: [0.5, -0.5, 0.3] }, at: [0.9, 0.1], bands: ["pie", "medio", "alto"] })
  let m = meshOf(k, "a")
  solid(m, 0)
  near(m.volume(), 2, 1e-12)
  assert.deepEqual(heights(m), [-1, -0.8, 0.8, 1])
  assert.deepEqual([r.cuts, r.rings, r.ring[0].edges, r.ring[0].closed, r.ring[0].from, r.ring[0].to, r.added], [2, 1, 4, true, "abajo (−z)", "arriba (+z)", 8])
  assert.deepEqual(m.regionCounts(), { pie: 4, medio: 4, alto: 4, top: 1, bottom: 1 })
  for (let f = 0; f < m.nf; f++) if (m.regionOf(f) === "pie") assert.ok(m.faceCenter(f)[2] < -0.8)
  // En metros desde cada extremo, aunque las aristas no midan lo mismo
  k = fresh()
  run(k, box, { op: "mesh.loopcut", target: "a", edges: { where: "abs(d.z) > 0.9" }, distance: [0.05, -0.05] })
  assert.deepEqual(heights(meshOf(k, "a")), [-1, -0.95, 0.95, 1])
  fails(k, { op: "mesh.loopcut", target: "a", edges: { near: [0.5, -0.5, -0.98] }, distance: 0.06 }, /0\.05 m/, "bad_params")
  // Sin decir dónde, repartidos
  k = fresh()
  run(k, box, { op: "mesh.loopcut", target: "a", edges: { near: [0.5, 0.5, 0] }, cuts: 3 })
  assert.deepEqual(heights(meshOf(k, "a")), [-1, -0.5, 0, 0.5, 1])
  // Los tres anillos de una caja a la vez se cruzan en rejilla
  k = fresh()
  r = last(k, box, { op: "mesh.loopcut", target: "a", edges: "all", cuts: 3 })
  m = meshOf(k, "a")
  solid(m, 0)
  assert.deepEqual([r.rings, m.nf, m.nv], [3, 96, 98])
  near(m.volume(), 2, 1e-12)
  near(m.area(), 10, 1e-9)
})

test("loopcut: sigue la curva, saca un reborde y no deja costuras a medias donde se acaba el anillo", () => {
  const cyl: Op = { op: "mesh.cylinder", name: "a", radius: 1, height: 2, segments: 8 }
  // El doble de lados: los vértices nuevos caen casi en el círculo, y las tapas de 8 lados pasan a tener 16
  let k = fresh(), r = last(k, cyl, { op: "mesh.loopcut", target: "a", edges: { boundaryOf: "top" }, round: true })
  let m = meshOf(k, "a")
  solid(m, 0)
  assert.equal(r.rings, 8)
  assert.equal(m.faceSize([...Array(m.nf).keys()].find((f) => m.regionOf(f) === "top")!), 16)
  for (let v = 0; v < m.nv; v++) near(Math.hypot(m.vert(v)[0], m.vert(v)[1]), 1, 0.012, "radio:")
  // Sin round, en mitad de la cuerda
  k = fresh()
  run(k, cyl, { op: "mesh.loopcut", target: "a", edges: { boundaryOf: "top" } })
  near(meshOf(k, "a").volume(), 2 * 8 * 0.5 * Math.sin(Math.PI / 4), 1e-9)
  // Un reborde: cada pared se separa 0.1 exactos
  k = fresh()
  r = last(k, { op: "mesh.box", name: "a", size: [1, 1, 2] }, { op: "mesh.loopcut", target: "a", edges: { near: [0.5, 0.5, 0] }, push: 0.1 })
  solid(meshOf(k, "a"), 0)
  assert.deepEqual([r.min, r.max], [[-0.6, -0.6, -1], [0.6, 0.6, 1]])
  // En un aro, el extremo 0 es el de dentro
  k = fresh()
  r = last(k, { op: "mesh.lathe", name: "a", profile: [[0.4, 0], [0.5, 0], [0.5, 1], [0.4, 1], [0.4, 0]], segments: 12 }, { op: "mesh.loopcut", target: "a", edges: { near: [0.45, 0, 1] }, at: 0.25, bands: ["dentro", "fuera"] })
  m = meshOf(k, "a")
  solid(m, 1)
  assert.deepEqual([r.ring[0].from, r.ring[0].to], ["dentro", "fuera"])
  const at = (name: string): number[] => Array.from({ length: m.nf }, (_, f) => f).filter((f) => m.regionOf(f) === name && m.faceNormal(f)[2] > 0.9).map((f) => Math.hypot(m.faceCenter(f)[0], m.faceCenter(f)[1]))
  assert.ok(Math.max(...at("dentro")) < Math.min(...at("fuera")))
})

test("loopcut y { near }: fallos con su salida", () => {
  const k = fresh()
  run(k, { op: "mesh.sphere", name: "ico", radius: 1, segments: 8, rings: 4 }, { op: "mesh.triangulate", target: "ico" }, { op: "mesh.box", name: "caja", size: 1 })
  fails(k, { op: "mesh.loopcut", target: "ico", edges: "all" }, /cuatro lados.*mesh\.slice/s, "no_effect")
  fails(k, { op: "mesh.loopcut", target: "caja", edges: { near: [0, 0, 0] }, at: 1.2 }, /entre 0 y 1/, "bad_params")
  fails(k, { op: "mesh.loopcut", target: "caja", edges: { near: [0, 0, 0] }, at: 0.5, distance: 0.1 }, /solo uno.*`at` o `distance`/s, "bad_params")
  fails(k, { op: "mesh.loopcut", target: "caja", edges: { near: [0, 0, 0] }, at: 0.5, cuts: 3 }, /solo uno.*`at` o `cuts`/s, "bad_params")
  fails(k, { op: "mesh.loopcut", target: "caja", edges: { near: [0, 0, 0] }, cuts: 2, bands: ["a", "b"] }, /3 franjas/, "bad_params")
  fails(k, { op: "mesh.loopcut", target: "caja", edges: { near: 3 } }, /\[x, y, z\]/, "bad_selection")
  // near con radio: las cuatro aristas que llegan a menos de 0.6 del centro de la cara de arriba
  const r = last(k, { op: "mesh.bevel", target: "caja", edges: { near: [0, 0, 0.5], radius: 0.51 }, width: 0.05 })
  assert.equal(r.edges, 4)
})

test("loopcut: donde se cruzan dos anillos, el reborde sale lo que se pide y no el doble", () => {
  const k = fresh()
  run(k, { op: "mesh.box", name: "caja", size: 1 }, { op: "mesh.loopcut", target: "caja", edges: "all", push: 0.1 })
  const b = meshOf(k, "caja").bbox()
  for (const v of [...b.max, ...b.min.map((x: number) => -x)]) near(v, 0.6, 1e-9)
})

/** Los bordes largos de una caja sin tapa, uno frente al otro. */
const RIMS = { from: { edges: { where: "m.z > 0.49 && m.y < -0.49" } }, to: { edges: { where: "m.z > 0.49 && m.y > 0.49" } } }

test("bridge: una tira se cose por sus puntas a lo que ya había y cierra la caja, con uno o con varios tramos", () => {
  for (const [segments, across] of [[1, 3], [3, 3], [undefined, 1], [4, 1]] as const) {
    const k = fresh()
    const r = last(k, { op: "mesh.box", name: "a", segments: [across, 1, 1] }, { op: "mesh.delete", target: "a", faces: "top" }, { op: "mesh.bridge", target: "a", ...RIMS, ...(segments ? { segments } : {}) })
    solid(meshOf(k, "a"), 0)
    near(meshOf(k, "a").volume(), 1, 1e-9)
    assert.deepEqual([r.closed, r.openEdges], [true, undefined], `${segments} tramos`)
  }
})

test("bridge: dos láminas que miran a lados contrarios no se unen, estén cerca o lejos", () => {
  for (const d of [1.2, 2, 6]) {
    const k: any = fresh()
    const r = k.do({ ops: [{ op: "mesh.plane", name: "a", segments: [1, 3] }, { op: "mesh.plane", name: "b", segments: [1, 3], at: [1 + d, 0, 0], rotate: [180, 0, 0] }, { op: "object.join", target: ["a", "b"], pivot: [0, 0, 0] },
      { op: "mesh.bridge", target: "a", from: { edges: { where: "abs(m.x - 0.5) < 0.01" } }, to: { edges: { where: `abs(m.x - ${0.5 + d}) < 0.01` } } }] })
    assert.equal(r.ok, false, `a ${d} m`)
  }
})

const JOIN: Op = { op: "object.join", target: ["a", "b"], pivot: [0, 0, 0] }
const NECK: Op = { op: "mesh.bridge", target: "a", from: { where: "n.z > 0.9 && c.z < 0.9" }, to: { where: "n.z < -0.9 && c.z > 0.9" } }

test("bridge: el mismo número de vértices no obliga a emparejarlos si están mal repartidos, y lo girado sale con tramos", () => {
  // Dos placas con una esquina redondeada cada una, en esquinas opuestas
  const q = [[0, 0], [2, 0], [2, 2], [0, 2]]
  const plate = (i: number, n: number) => q.flatMap((p, j) => {
    if (j !== i) return [p]
    const A = q[(j + 3) % 4].map((x, c) => p[c] + (x - p[c]) * 0.1), B = q[(j + 1) % 4].map((x, c) => p[c] + (x - p[c]) * 0.1)
    return Array.from({ length: n }, (_, s) => [0, 1].map((c) => (1 - s / (n - 1)) ** 2 * A[c] + 2 * (s / (n - 1)) * (1 - s / (n - 1)) * p[c] + (s / (n - 1)) ** 2 * B[c]))
  })
  const volume = (n: number) => {
    const k = fresh()
    run(k, { op: "mesh.shape", name: "a", outline: plate(0, 9), depth: 1 }, { op: "mesh.shape", name: "b", outline: plate(2, n), depth: 1, at: [0, 0, 3] }, JOIN, NECK)
    return meshOf(k, "a").volume()
  }
  near(volume(9), volume(10), 0.02)
  // Dos marcos girados 44° entre sí: con un tramo la pared de fuera atravesaría la de dentro
  const k = fresh(), frame = { op: "mesh.shape", outline: { rect: [1, 1], holes: [{ rect: [0.7, 0.7] }] }, depth: 0.2 }
  const r = last(k, { ...frame, name: "a" }, { ...frame, name: "b", at: [0, 0, 1.2], rotate: [0, 0, 44] }, JOIN, NECK)
  assert.ok(r.segments >= 3, `${r.segments} tramos`)
  solid(meshOf(k, "a"), 1)
})

test("bridge: contornos que ya se tocan se sueldan, y lo que no queda sólido no se da por cerrado", () => {
  let k: any = fresh()
  const r = last(k, { op: "mesh.box", name: "a" }, { op: "mesh.box", name: "b", at: [0, 0, 1] }, JOIN, { ...NECK, to: { where: "n.z < -0.9 && c.z > 0.4" } })
  solid(meshOf(k, "a"), 0)
  assert.equal(r.welded, 4)
  assert.equal(k.ask({ what: "health", object: "a" }).health.a.ok, true)
  // Dos casillas de un damero que se tocan por una esquina: la arista de en medio acaba con cuatro caras
  k = fresh()
  const D = "((c.x<0 && c.x>-1 && c.y<0 && c.y>-1) || (c.x>0 && c.x<1 && c.y>0 && c.y<1))"
  const s = run(k, { op: "mesh.box", name: "a", segments: [4, 4, 1], size: [4, 4, 1] }, { op: "mesh.bridge", target: "a", from: { where: `n.z>0.9 && ${D}` }, to: { where: `n.z<-0.9 && ${D}` } })
  assert.equal(s.results.at(-1).closed, k.ask({ what: "health", object: "a" }).health.a.closed)
  if (!s.results.at(-1).closed) assert.match(JSON.stringify(s.warnings), /más de dos caras/)
})
