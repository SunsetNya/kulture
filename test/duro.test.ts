import { test } from "node:test"
import assert from "./asegura.ts"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import * as prim from "../src/mesh/primitives.ts"
import * as edit from "../src/mesh/edit.ts"
import { PolyMesh, m4, triangulateFace } from "../src/mesh/mesh.ts"
import { selectEdges } from "../src/mesh/select.ts"
import { bevelEdges } from "../src/mesh/bevel.ts"
import { booleanMeshes } from "../src/mesh/boolean.ts"
import { mergeFaces, dissolveCollinear, coplanarGroups } from "../src/mesh/cleanup.ts"
import { Kulture } from "../src/engine.ts"

const close = (a: number, b: number, tol = 1e-6) => assert.ok(Math.abs(a - b) <= tol, `${a} ≈ ${b}`)

/** Sólido bien hecho: cada arista la comparten dos caras que la recorren en sentidos opuestos, y el volumen es positivo. */
function assertSolid(m: PolyMesh, name: string) {
  const dirs = new Set<number>()
  for (let f = 0; f < m.nf; f++) {
    const vs = m.face(f)
    for (let i = 0; i < vs.length; i++) {
      const key = vs[i] * m.nv + vs[(i + 1) % vs.length]
      assert.ok(!dirs.has(key), `${name}: arista recorrida dos veces en el mismo sentido`)
      dirs.add(key)
    }
  }
  for (const [, faces] of m.edges()) assert.equal(faces.length, 2, `${name}: arista con ${faces.length} caras`)
  for (const x of m.P) assert.ok(Number.isFinite(x), `${name}: coordenada no válida`)
  assert.ok(m.volume() > 0, `${name}: volumen ${m.volume()}`)
}
const euler = (m: PolyMesh) => m.nv - m.edges().size + m.nf

/** Volumen de un cubo de lado 1 con todas las aristas redondeadas con radio r. */
const roundedCube = (r: number) => (1 - 2 * r) ** 3 + 6 * (1 - 2 * r) ** 2 * r + 3 * (1 - 2 * r) * Math.PI * r * r + (4 / 3) * Math.PI * r ** 3

test("las aristas se eligen por descripción", () => {
  const cube = prim.box([1, 1, 1])
  assert.equal(selectEdges(cube, "sharp").size, 12)
  assert.equal(selectEdges(cube, undefined).size, 12)
  assert.equal(selectEdges(cube, { between: ["top", "front"] }).size, 1)
  assert.equal(selectEdges(cube, { boundaryOf: "top" }).size, 4)
  assert.equal(selectEdges(cube, { where: "m.z > 0.4" }).size, 4)
  assert.equal(selectEdges(cube, { where: "d.z > 0.9 && length > 0.5" }).size, 4, "las cuatro verticales")
  assert.equal(selectEdges(cube, { and: ["sharp", { not: { boundaryOf: "top" } }] }).size, 8)
  assert.equal(selectEdges(prim.uvSphere(1, 32, 16), "sharp").size, 0, "una esfera no tiene aristas vivas")
  assert.equal(selectEdges(prim.plane([1, 1]), "boundary").size, 4)
  assert.throws(() => selectEdges(cube, "afiladas" as any), /desconocida/)
  assert.throws(() => selectEdges(cube, { where: "process.exit()" }), /no permitido/)
})

test("un chaflán en una arista quita exactamente su cuña", () => {
  const cube = prim.box([1, 1, 1])
  const r = bevelEdges(cube, selectEdges(cube, { between: ["top", "front"] }), { width: 0.2 })
  assertSolid(r.mesh, "chaflán")
  close(r.mesh.volume(), 1 - 0.2 * 0.2 * 0.5)
  assert.equal(r.mesh.regionCounts().bevel, 1)
  assert.equal(euler(r.mesh), 2)
  // Redondeado: el arco de 8 tramos se acerca al cuarto de círculo por dentro
  const round = bevelEdges(cube, selectEdges(cube, { between: ["top", "front"] }), { width: 0.2, segments: 8 })
  assertSolid(round.mesh, "canto redondo")
  const exact = 1 - 0.04 * (1 - Math.PI / 4)
  assert.ok(round.mesh.volume() < exact && round.mesh.volume() > exact - 0.0005, `${round.mesh.volume()} ≈ ${exact}`)
})

test("biselar todas las aristas de un cubo da un cubo redondeado con esquinas esféricas", () => {
  const cube = prim.box([1, 1, 1])
  const edges = selectEdges(cube, "sharp")
  for (const seg of [1, 2, 3, 4, 5]) {
    const r = bevelEdges(cube, edges, { width: 0.1, segments: seg })
    assertSolid(r.mesh, `cubo biselado ${seg}`)
    assert.equal(euler(r.mesh), 2)
    assert.equal(r.clamped, false)
  }
  const fine = bevelEdges(cube, edges, { width: 0.1, segments: 16 }).mesh
  const exact = roundedCube(0.1)
  assert.ok(Math.abs(fine.volume() - exact) < exact * 0.0005, `${fine.volume()} ≈ ${exact}`)
  const box = fine.bbox()
  close(box.max[0] - box.min[0], 1)
  // Los vértices de las esquinas están sobre la esfera de radio 0,1 centrada a 0,1 de cada cara
  for (let v = 0; v < fine.nv; v++) {
    const p = fine.vert(v)
    if (p.every((x) => Math.abs(x) > 0.4 + 1e-9)) close(Math.hypot(Math.abs(p[0]) - 0.4, Math.abs(p[1]) - 0.4, Math.abs(p[2]) - 0.4), 0.1, 1e-9)
  }
})

test("el bisel no depende de cómo estén partidas las caras planas", () => {
  const plain = bevelEdges(prim.box([1, 1, 1]), selectEdges(prim.box([1, 1, 1]), "sharp"), { width: 0.1, segments: 4 }).mesh.volume()
  for (const [name, m] of [
    ["triangulado", edit.triangulate(prim.box([1, 1, 1]))],
    ["en rejilla", prim.box([1, 1, 1], [3, 2, 4])],
    ["rejilla triangulada", edit.triangulate(prim.box([1, 1, 1], [2, 2, 2]))],
  ] as const) {
    const r = bevelEdges(m, selectEdges(m, "sharp"), { width: 0.1, segments: 4 })
    assertSolid(r.mesh, name)
    close(r.mesh.volume(), plain, 1e-9)
  }
})

test("el bisel de un contorno, de un cilindro y de una arista cóncava", () => {
  const cube = prim.box([1, 1, 1])
  const loop = bevelEdges(cube, selectEdges(cube, { boundaryOf: "top" }), { width: 0.15 })
  assertSolid(loop.mesh, "contorno")
  // Marco a inglete: sección triangular por el recorrido de su centro
  close(loop.mesh.volume(), 1 - (0.15 * 0.15 * 0.5) * 4 * (1 - (2 * 0.15) / 3))
  assert.equal(loop.mesh.regionCounts().bevel, 4, "cuatro franjas y ninguna tapa en las esquinas")

  const cyl = prim.cylinder({ radius: 0.5, height: 1, segments: 24 })
  const rim = bevelEdges(cyl, selectEdges(cyl, "sharp"), { width: 0.1, segments: 4 })
  assertSolid(rim.mesh, "cilindro")
  assert.ok(rim.mesh.volume() < cyl.volume() && rim.mesh.volume() > cyl.volume() * 0.95)
  close(rim.mesh.bbox().max[2], cyl.bbox().max[2])

  // Una L: su arista interior es cóncava y el bisel añade material en vez de quitarlo
  let L = prim.box([1, 1, 1], [2, 1, 2])
  const up = new Uint8Array(L.nf)
  for (let f = 0; f < L.nf; f++) if (L.faceNormal(f)[2] > 0.5 && L.faceCenter(f)[0] > 0) up[f] = 1
  L = edit.extrudeFaces(L, up, { distance: 0.8, mode: "region", scale: 1, tag: "torre" })
  const inner = selectEdges(L, { where: "angle > 80 && Math.abs(m.x) < 0.01 && m.z > 0.49 && m.z < 0.51" })
  assert.equal(inner.size, 1)
  const fillet = bevelEdges(L, inner, { width: 0.1 })
  assertSolid(fillet.mesh, "arista cóncava")
  close(fillet.mesh.volume(), L.volume() + 0.1 * 0.1 * 0.5)
})

test("un bisel demasiado ancho se estrecha donde no cabe y no rompe la malla", () => {
  const cube = prim.box([1, 1, 1])
  const r = bevelEdges(cube, selectEdges(cube, "sharp"), { width: 0.8, segments: 6 })
  assert.equal(r.clamped, true)
  close(r.width, 0.5)
  assertSolid(r.mesh, "cubo hecho bola")
  assert.ok(Math.abs(r.mesh.volume() - (4 / 3) * Math.PI * 0.125) < 0.03, "queda casi una esfera")
  // Una losa fina: el canto corto limita solo a sus vecinos
  const slab = prim.box([1, 1, 0.1])
  const s = bevelEdges(slab, selectEdges(slab, "sharp"), { width: 0.2, segments: 3 })
  assert.equal(s.clamped, true)
  assertSolid(s.mesh, "losa")
  // Un borde abierto no se puede biselar: se salta
  const open = bevelEdges(prim.plane([1, 1]), selectEdges(prim.plane([1, 1]), "boundary"), { width: 0.1 })
  assert.equal(open.edges, 0)
  assert.equal(open.skipped, 4)
})

test("las booleanas dan sólidos con el volumen exacto, caras limpias y regiones con nombre", () => {
  const a = prim.box([1, 1, 1])
  const parts = (mode: "union" | "difference" | "intersect") =>
    booleanMeshes(mode, [
      { name: "a", mesh: a },
      { name: "b", mesh: prim.box([1, 1, 1]), matrix: m4.translation([0.5, 0.5, 0.5]), region: (n) => `b.${n}` },
    ])
  const diff = parts("difference")
  assertSolid(diff.mesh, "diferencia")
  close(diff.mesh.volume(), 0.875)
  assert.equal(diff.mesh.nf, 9, "seis caras del cubo (tres en L) y tres paredes del corte")
  assert.deepEqual(Object.keys(diff.mesh.regionCounts()).filter((r) => r.startsWith("b.")).sort(), ["b.bottom", "b.front", "b.left"])
  const uni = parts("union")
  assertSolid(uni.mesh, "unión")
  close(uni.mesh.volume(), 1.875)
  assert.equal(uni.mesh.nf, 12)
  const inter = parts("intersect")
  assertSolid(inter.mesh, "intersección")
  close(inter.mesh.volume(), 0.125)
  assert.equal(inter.mesh.nf, 6)
  assert.equal(inter.mesh.nv, 8)
})

test("taladrar un cubo deja un túnel y ninguna cara con agujero", () => {
  const cyl = prim.cylinder({ radius: 0.25, height: 2, segments: 24 })
  const r = booleanMeshes("difference", [{ name: "cubo", mesh: prim.box([1, 1, 1]) }, { name: "taladro", mesh: cyl, region: (n) => `agujero.${n}` }])
  assertSolid(r.mesh, "cubo taladrado")
  assert.equal(euler(r.mesh), 0, "un túnel: género 1")
  close(r.mesh.volume(), 1 - 0.5 * 24 * 0.25 * 0.25 * Math.sin((2 * Math.PI) / 24))
  const regions = r.mesh.regionCounts()
  assert.equal(regions["agujero.side"], 24)
  assert.equal(regions.top, 2, "la cara de arriba, que tendría un agujero, queda partida en dos polígonos simples")
  assert.equal(r.facesFrom[1] > 0, true)
  // Una herramienta que no es un sólido se rechaza con explicación
  assert.throws(() => booleanMeshes("union", [{ name: "cubo", mesh: prim.box([1, 1, 1]) }, { name: "hoja", mesh: prim.plane([1, 1]) }]), /no es un sólido cerrado/)
})

test("limpiar caras planas deshace una triangulación", () => {
  const tri = edit.triangulate(prim.box([1, 1, 1], [3, 3, 3]))
  assert.equal(tri.nf, 108)
  const merged = mergeFaces(tri, coplanarGroups(tri, new Uint8Array(tri.nf).fill(1)))
  const clean = dissolveCollinear(merged.mesh)
  assertSolid(clean.mesh, "cubo limpio")
  assert.equal(clean.mesh.nf, 6)
  assert.equal(clean.mesh.nv, 8)
  close(clean.mesh.volume(), 1)
  assert.deepEqual(Object.keys(clean.mesh.regionCounts()).sort(), ["back", "bottom", "front", "left", "right", "top"])
  // Las caras curvas no se funden
  const sphere = prim.uvSphere(1, 16, 8)
  assert.equal(mergeFaces(sphere, coplanarGroups(sphere, new Uint8Array(sphere.nf).fill(1))).merged, 0)
})

/** Área de los triángulos de cada cara que miran al revés que su cara: delata polígonos que se cruzan a sí mismos. */
function foldedArea(m: PolyMesh): number {
  let bad = 0
  for (let f = 0; f < m.nf; f++) {
    const t: number[] = []
    triangulateFace(m, f, t)
    const n = m.faceNormal(f)
    for (let i = 0; i < t.length; i += 3) {
      const a = m.vert(t[i]), b = m.vert(t[i + 1]), c = m.vert(t[i + 2])
      const ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], ac = [c[0] - a[0], c[1] - a[1], c[2] - a[2]]
      const nn = [ab[1] * ac[2] - ab[2] * ac[1], ab[2] * ac[0] - ab[0] * ac[2], ab[0] * ac[1] - ab[1] * ac[0]]
      if (nn[0] * n[0] + nn[1] * n[1] + nn[2] * n[2] < -1e-14) bad += Math.hypot(nn[0], nn[1], nn[2]) / 2
    }
  }
  return bad
}

test("junto a caras estrechas el bisel se afina poco a poco y ninguna cara se cruza", () => {
  // Un eje con chavetero: la ranura deja tiras de 2 mm entre su borde y la siguiente arista del cilindro
  const eje = booleanMeshes("difference", [
    { name: "eje", mesh: prim.cylinder({ radius: 0.03, height: 0.36, segments: 48 }) },
    { name: "fresa", mesh: prim.box([0.012, 0.012, 0.09]), matrix: m4.translation([0, 0.03, 0.135]), region: (n) => `chavetero.${n}` },
  ]).mesh
  for (const segments of [1, 3]) {
    const r = bevelEdges(eje, selectEdges(eje, { sharp: 60 }), { width: 0.003, segments })
    assertSolid(r.mesh, "eje con chavetero")
    assert.equal(r.clamped, true)
    assert.ok(r.minWidth < 0.001 && r.width > 0.0029, "estrecho junto al chavetero, entero en el resto")
    assert.ok(foldedArea(r.mesh) < 1e-9, `caras cruzadas: ${foldedArea(r.mesh)}`)
  }
  // Y la pieza con taladro y ranura que se tocan
  const placa = booleanMeshes("difference", [
    { name: "placa", mesh: prim.box([0.4, 0.3, 0.06]) },
    { name: "taladro", mesh: prim.cylinder({ radius: 0.04, height: 0.2, segments: 32 }), matrix: m4.translation([0.1, 0.05, 0]) },
    { name: "ranura", mesh: prim.box([0.5, 0.05, 0.03]), matrix: m4.translation([0, 0, 0.03]) },
  ]).mesh
  const p = bevelEdges(placa, selectEdges(placa, "sharp"), { width: 0.004, segments: 3 })
  assertSolid(p.mesh, "placa")
  assert.ok(foldedArea(p.mesh) < 1e-9, `caras cruzadas: ${foldedArea(p.mesh)}`)
})

const fresh = () => new Kulture(mkdtempSync(join(tmpdir(), "kulture-")))

test("una pieza mecánica completa: taladros, ranura y cantos redondeados", () => {
  const k = fresh()
  const r = k.do({
    agent: "t",
    ops: [
      { op: "mesh.box", name: "placa", size: [0.4, 0.3, 0.06], at: [0, 0, 0.03] },
      { op: "mesh.cylinder", name: "taladro", radius: 0.04, height: 0.2, segments: 32, at: [0.1, 0.05, 0.03] },
      { op: "mesh.box", name: "ranura", size: [0.5, 0.05, 0.03], at: [0, -0.08, 0.06] },
      { op: "mesh.boolean", target: "placa", tool: ["taladro", "ranura"], mode: "difference" },
      { op: "mesh.bevel", target: "placa", width: 0.004, segments: 3 },
    ],
  })
  assert.equal(r.ok, true, JSON.stringify(r.error))
  const bool = r.results![3] as any
  assert.deepEqual(bool.removed, ["taladro", "ranura"])
  assert.ok(bool.volume.after < bool.volume.before)
  assert.ok(bool.toolRegions.includes("taladro.side") && bool.toolRegions.includes("ranura.bottom"))
  const health = (k.ask({ what: "health", object: "placa" }) as any).health.placa
  assert.equal(health.ok, true, JSON.stringify(health))
  assert.equal((k.ask({ what: "scene" }) as any).objects.length, 1, "las herramientas se borran")
  // Selección de aristas en números y en imagen
  const sel = k.ask({ what: "select", object: "placa", edges: { boundaryOf: "taladro.side" } }) as any
  assert.ok(sel.edges >= 64)
  assert.ok(k.look({ view: "persp", size: 256, highlight: { object: "placa", edges: "sharp" } }).png.length > 1000)
})

test("las booleanas explican por qué no pueden y el bisel avisa cuando se estrecha", () => {
  const k = fresh()
  k.do({ ops: [{ op: "mesh.box", name: "a", size: 1 }, { op: "mesh.box", name: "lejos", size: 0.2, at: [3, 0, 0] }, { op: "mesh.plane", name: "hoja", size: [1, 1], at: [0, 0, 0.2] }] })
  let r = k.do({ ops: [{ op: "mesh.boolean", target: "a", tool: "lejos", mode: "difference" }] })
  assert.equal((r.error as any).code, "no_effect")
  assert.match((r.error as any).hint, /separación de \[2\.4,0,0\]/)
  r = k.do({ ops: [{ op: "mesh.boolean", target: "a", tool: "lejos", mode: "intersect" }] })
  assert.equal((r.error as any).code, "empty_result")
  r = k.do({ ops: [{ op: "mesh.boolean", target: "a", tool: "hoja", mode: "difference" }] })
  assert.equal((r.error as any).code, "not_solid")
  r = k.do({ ops: [{ op: "mesh.bevel", target: "a", edges: { between: ["top", "nada"] }, width: 0.1 }] })
  assert.equal((r.error as any).code, "bad_selection")
  r = k.do({ ops: [{ op: "mesh.bevel", target: "a", edges: { where: "m.z > 5" }, width: 0.1 }] })
  assert.equal((r.error as any).code, "empty_selection")
  assert.match((r.error as any).hint, /12 de ellas vivas/)
  r = k.do({ ops: [{ op: "mesh.bevel", target: "a", width: 0.9, segments: 2 }] })
  assert.equal(r.ok, true)
  assert.equal((r.results![0] as any).clamped, true)
  assert.match(r.warnings![0], /se estrechó/)
  // Unión con conservación de piezas y materiales
  const k2 = fresh()
  r = k2.do({
    ops: [
      { op: "mesh.box", name: "mango", size: [0.04, 0.04, 0.3] },
      { op: "mesh.sphere", name: "pomo", radius: 0.04, at: [0, 0, -0.15] },
      { op: "material.create", name: "oro", color: "gold", metallic: 1 },
      { op: "material.assign", target: "pomo", material: "oro" },
      { op: "mesh.boolean", target: "mango", tool: "pomo", mode: "union", keepTool: true },
    ],
  })
  assert.equal(r.ok, true, JSON.stringify(r.error))
  const mango = k2.ask({ what: "object", id: "mango" }) as any
  assert.deepEqual(mango.materials, ["default", "oro"])
  assert.equal(mango.health.ok, true)
  assert.equal((k2.ask({ what: "scene" }) as any).objects.length, 2, "con keepTool la herramienta sigue en la escena")
})

test("el modificador bevel redondea sin tocar la malla base y limpiar deshace una triangulación", () => {
  const k = fresh()
  let r = k.do({ ops: [{ op: "mesh.box", name: "caja", size: 1 }, { op: "modifier.add", target: "caja", type: "bevel", width: 0.1, segments: 3 }] })
  assert.equal(r.ok, true, JSON.stringify(r.error))
  let o = k.ask({ what: "object", id: "caja" }) as any
  assert.equal(o.baseMesh.faces, 6)
  assert.ok(o.faces > 6 && o.health.ok)
  r = k.do({ ops: [{ op: "modifier.remove", target: "caja", type: "bevel" }, { op: "mesh.triangulate", target: "caja" }, { op: "mesh.dissolve", target: "caja" }] })
  assert.equal(r.ok, true, JSON.stringify(r.error))
  assert.equal((r.results![2] as any).faces, 6)
  r = k.do({ ops: [{ op: "mesh.dissolve", target: "caja" }] })
  assert.equal((r.error as any).code, "no_effect")
})

test("bisel entre dos materiales: el canto es entero del que más superficie tiene, no a trozos", () => {
  const k = fresh()
  const r = k.do({ ops: [{ op: "material.create", name: "madera", color: "#805030" }, { op: "material.create", name: "negro", color: "#101010" }, { op: "mesh.box", name: "caja", size: 1, material: "madera" },
    { op: "mesh.cylinder", name: "hueco", radius: 0.2, height: 0.5, segments: 48, at: [0, 0, 0.5] }, { op: "mesh.boolean", target: "caja", tool: "hueco", mode: "difference" }, { op: "material.assign", target: "caja", material: "negro", faces: { where: 'region.startsWith("hueco")' } },
    { op: "mesh.bevel", target: "caja", edges: { where: "m.z > 0.49 && hypot(m.x, m.y) < 0.3" }, width: 0.01, segments: 2 }] })
  assert.ok(r.ok, JSON.stringify(r.error))
  const o = k.doc.state.objects.get("caja")!, m = o.mesh!, used = new Set<string>()
  let n = 0
  for (let f = 0; f < m.nf; f++) if (m.regionOf(f) === "bevel") used.add(o.materials[m.FM[f]]), n++
  assert.equal(n, 96)
  assert.deepEqual([...used], ["madera"])
})

/** Triángulos del revés respecto a su propia cara, y caras sin superficie. */
const wrong = (m: PolyMesh): { back: number; flat: number } => {
  let back = 0, flat = 0
  for (let f = 0; f < m.nf; f++) {
    const n = m.faceNormal(f), A = m.faceArea(f), t: number[] = []
    if (!(A > 1e-14)) {
      flat++
      continue
    }
    triangulateFace(m, f, t)
    for (let i = 0; i < t.length; i += 3) {
      const [a, b, c] = [0, 1, 2].map((j) => m.vert(t[i + j])), u = b.map((x, k) => x - a[k]), v = c.map((x, k) => x - a[k])
      if ((u[1] * v[2] - u[2] * v[1]) * n[0] + (u[2] * v[0] - u[0] * v[2]) * n[1] + (u[0] * v[1] - u[1] * v[0]) * n[2] < -1e-3 * A) back++
    }
  }
  return { back, flat }
}
const engine = () => new Kulture(mkdtempSync(join(tmpdir(), "kulture-"))) as any

test("el bisel de una pieza con taladros respeta los agujeros de sus tapas", () => {
  const cases: Record<string, string> = {
    brida: `const m = mesh.cylinder("p", { radius: 0.09, height: 0.015, segments: 48 }); mesh.boolean(m, { tool: ring(6, 0.07).map(q => mesh.cylinder("t", { radius: 0.006, height: 0.05, at: q })), mode: "difference" }); mesh.bevel(m, { width: 0.005, segments: 2 })`,
    placa: `const m = mesh.box("p", { size: [0.2, 0.1, 0.02] }); mesh.boolean(m, { tool: mesh.cylinder("t", { radius: 0.008, height: 0.05, at: [0.03, 0, 0] }), mode: "difference" }); mesh.bevel(m, { width: 0.004 })`,
    silueta: `const m = mesh.shape("p", { outline: { rect: [0.2, 0.1], holes: ring(4, 0.03).map(q => ({ circle: 0.008, at: [q.x, q.y] })) }, depth: 0.02 }); mesh.bevel(m, { width: 0.004 })`,
    // El taladro queda a menos de un ancho del canto: el bisel de los dos se come la tira que hay en medio
    justo: `const m = mesh.box("p", { size: [0.2, 0.1, 0.02] }); mesh.boolean(m, { tool: mesh.cylinder("t", { radius: 0.008, height: 0.05, at: [0.03, 0.036, 0] }), mode: "difference" }); mesh.bevel(m, { width: 0.004, segments: 3 })`,
  }
  for (const [name, script] of Object.entries(cases)) {
    const k = engine(), r = k.do({ script })
    assert.ok(r.ok, JSON.stringify(r.error))
    const m = k.doc.state.objects.get("p").mesh as PolyMesh
    assertSolid(m, name)
    assert.deepEqual(wrong(m), { back: 0, flat: 0 }, name)
    assert.equal(k.ask({ what: "health", object: "p" }).health.p.ok, true, name)
  }
})

test("el bisel se para en los anillos que tiene al lado: ni grietas ni láminas sin anchura", () => {
  // Más ancho que el margen que dejan los anillos
  let k = engine()
  let r = k.do({ ops: [{ op: "mesh.cylinder", name: "a", segments: 12 }, { op: "mesh.loopcut", target: "a", edges: "sharp", distance: [0.02, -0.02] }, { op: "mesh.bevel", target: "a", width: 0.04 }] })
  assert.ok(r.ok, JSON.stringify(r.error))
  assertSolid(k.doc.state.objects.get("a").mesh, "cilindro ceñido")
  // Justo del mismo ancho
  k = engine()
  r = k.do({ ops: [{ op: "mesh.box", name: "a" }, { op: "mesh.loopcut", target: "a", edges: "all", distance: [0.01, -0.01] }, { op: "mesh.bevel", target: "a", width: 0.01 }] })
  assert.ok(r.ok, JSON.stringify(r.error))
  const m = k.doc.state.objects.get("a").mesh as PolyMesh
  assertSolid(m, "caja ceñida")
  assert.deepEqual(wrong(m), { back: 0, flat: 0 })
})

test("un ángulo justo en el umbral cae siempre del mismo lado, y un cuadro cóncavo se parte por dentro", () => {
  // Doce lados: 30° exactos entre cada dos, que en decimales salen unas veces por encima y otras por debajo
  for (const radius of [0.05, 0.3, 0.5, 1, 7]) assert.equal(selectEdges(prim.cylinder({ radius, height: 1, segments: 12 }), "sharp").size, 24, `radio ${radius}`)
  // Una punta de flecha: la diagonal corta queda fuera
  for (const turn of [0, 1, 2, 3]) {
    const P = [[0, 0], [1, 1], [0, 0.2], [-1, 1]].map(([x, y]) => [x, y, 0]), v = [0, 1, 2, 3].map((i) => P[(i + turn) % 4])
    const m = new PolyMesh(v.flat(), [0, 4], [0, 1, 2, 3], [0], [0], [""])
    assert.deepEqual(wrong(m), { back: 0, flat: 0 }, `desde la esquina ${turn}`)
  }
})
