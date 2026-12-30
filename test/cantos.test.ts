// Cantos: perfiles, anchos distintos, esquinas a inglete y redondeos por donde se juntan dos superficies curvas.
import { test } from "node:test"
import assert from "./asegura.ts"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import * as prim from "../src/mesh/primitives.ts"
import * as edit from "../src/mesh/edit.ts"
import { type PolyMesh, foldedFace, m4 } from "../src/mesh/mesh.ts"
import { bevelEdges } from "../src/mesh/bevel.ts"
import { bevelPlan } from "../src/mesh/bevelplan.ts"
import { booleanMeshes } from "../src/mesh/boolean.ts"
import { profileShape } from "../src/mesh/profile.ts"
import { selectEdges } from "../src/mesh/select.ts"
import { evaluatedMesh } from "../src/core/doc.ts"
import { Kulture } from "../src/engine.ts"

const near = (a: number, b: number, tol = 1e-9, what = "") => assert.ok(Math.abs(a - b) <= tol, `${what} ${a} ≈ ${b}`)
const cube = prim.box([1, 1, 1]), all = selectEdges(cube, "sharp"), top = selectEdges(cube, { boundaryOf: "top" })
function sound(m: PolyMesh, what: string) {
  assert.deepEqual(m.edges().tally, { open: 0, crowded: 0 }, what)
  const once = new Set<number>()
  for (let f = 0; f < m.nf; f++) {
    assert.ok(!foldedFace(m, f), `${what}: la cara ${f} se cruza`)
    m.face(f).forEach((a, i, v) => { const key = a * m.nv + v[(i + 1) % v.length]; assert.ok(!once.has(key), `${what}: lado repetido`); once.add(key) })
  }
}

test("perfiles: lo que quita cada uno es el área de su dibujo", () => {
  // Una arista de un cubo: la sección que se va, por el largo
  const one = selectEdges(cube, { between: ["top", "front"] }), gone = (profile: any, segments = 16): number => { const m = bevelEdges(cube, one, { width: 0.2, segments, profile }).mesh; sound(m, String(profile)); return (1 - m.volume()) / 0.04 }
  near(gone("flat", 1), 0.5)
  near(gone("round"), 1 - Math.PI / 4, 2e-3)
  near(gone("cove"), Math.PI / 4, 2e-3)
  near(gone("notch"), 1, 1e-9, "el rebaje a escuadra se lo lleva todo:")
  near(gone("steps", 4), 0.5 - 0.5 / 4, 1e-9, "cuatro escalones por fuera de la recta:")
  near(gone("ogee"), 0.5, 1e-9, "la S quita por un lado lo que deja por el otro:")
  near(gone([[0.5, 0], [0.5, 0.5]]), 0.375, 1e-9, "un dibujo mío:")
  near(gone(1.5), 0.5 - 1.5 * (Math.PI / 4 - 0.5), 3e-3)
  assert.throws(() => bevelEdges(cube, one, { width: 0.1, profile: "coba" }), /perfil "coba".*cove/)
  assert.throws(() => profileShape([[0, 5]], 1), /entre -1 y 2/)
})

test("un perfil con dos lados distintos empieza siempre por el mismo: el de arriba, o el que se diga", () => {
  // Un escalón pegado a la tapa: baja a plomo desde ella y sigue llano
  const step = [[0, 0.7]] as const, heights = (m: PolyMesh): number[] => [...new Set(Array.from({ length: m.nv }, (_, v) => m.P[v * 3 + 2]).filter((z) => z > 0).map((z) => Math.round(z * 1e4) / 1e4))].sort()
  const up = bevelEdges(cube, top, { width: 0.1, profile: step }).mesh, down = bevelEdges(cube, top, { width: 0.1, profile: step, first: Uint8Array.from({ length: cube.nf }, (_, f) => +(cube.regionOf(f) !== "top")) }).mesh
  sound(up, "por arriba")
  sound(down, "por los lados")
  assert.deepEqual(heights(up), [0.4, 0.43, 0.5])
  assert.deepEqual(heights(down), [0.4, 0.5])
  // Alrededor de un cilindro, lo mismo en toda la vuelta
  const c = prim.cylinder({ radius: 0.5, height: 1, segments: 32 }), r = bevelEdges(c, selectEdges(c, { boundaryOf: "top" }), { width: 0.1, profile: step }).mesh
  assert.deepEqual(heights(r), [0.4, 0.43, 0.5])
})

test("esquinas a inglete: pocas caras, y las líneas del perfil llegan al centro", () => {
  for (const segments of [1, 2, 3, 4, 7]) {
    const m = bevelEdges(cube, all, { width: 0.1, segments, corner: "miter" }).mesh
    sound(m, `inglete ${segments}`)
    // Seis caras, doce franjas y, con tramos impares, un triángulo en cada esquina
    assert.equal(m.nf, 6 + 12 * segments + (segments > 1 && segments % 2 ? 8 : 0))
  }
  // Tres chaflanes rectos se juntan en un punto: el cruce de sus planos
  near(bevelEdges(cube, all, { width: 0.1, corner: "miter" }).mesh.volume(), 0.946, 1e-12)
  const cut = bevelEdges(cube, all, { width: 0.1, segments: 5, corner: "cut" }).mesh
  sound(cut, "cortada")
  assert.ok(cut.volume() < bevelEdges(cube, all, { width: 0.1, segments: 5 }).mesh.volume())
  for (const profile of ["cove", "steps", "bead"]) sound(bevelEdges(cube, all, { width: 0.15, segments: 4, profile, corner: "miter" }).mesh, profile)
})

test("el rincón de una L, en arco", () => {
  let L = prim.box([1, 1, 0.5], [2, 2, 1])
  L = edit.extrudeFaces(L, Uint8Array.from({ length: L.nf }, (_, f) => +(L.faceNormal(f)[2] > 0.5 && !(L.faceCenter(f)[0] > 0 && L.faceCenter(f)[1] > 0))), { distance: 0.5, tag: "t" })
  const rim = selectEdges(L, { boundaryOf: { where: "n.z > 0.9 && c.z > 0.6" } }), sharp = bevelEdges(L, rim, { width: 0.1, segments: 4 }).mesh, round = bevelEdges(L, rim, { width: 0.1, segments: 4, turn: "round" }).mesh
  sound(sharp, "en punta")
  sound(round, "en arco")
  // En la tapa, lo que se quita junto al rincón es un cuarto de disco y no un cuadro: la tapa queda mayor
  const lid = (m: PolyMesh): number => { let a = 0; for (let f = 0; f < m.nf; f++) if (m.faceNormal(f)[2] > 0.999 && m.faceCenter(f)[2] > 0.7) a += m.faceArea(f); return a }
  near(lid(round) - lid(sharp), 0.01 * (1 - Math.PI / 4), 3e-4)
  // Y ningún punto suyo queda a menos de diez centímetros del rincón
  for (let v = 0; v < round.nv; v++) if (Math.abs(round.P[v * 3 + 2] - 0.75) < 1e-9) assert.ok(Math.hypot(round.P[v * 3], round.P[v * 3 + 1]) > 0.1 - 1e-9)
})

test("cada arista con su ancho: por grupos, con una fórmula y por radio", () => {
  const plan = bevelPlan(cube, null, { widths: [{ edges: { boundaryOf: "top" }, width: "0.05 + 0.1 * (x + 0.5)" }] })
  assert.equal(plan.keys.size, 4)
  const m = bevelEdges(cube, plan.keys, { ...plan.opts, segments: 2 }).mesh
  sound(m, "que crece")
  const lid = Array.from({ length: m.nv }, (_, v) => m.vert(v)).filter((p) => p[2] > 0.5 - 1e-9), xs = lid.map((p) => p[0]), left = lid.filter((p) => p[0] < 0), right = lid.filter((p) => p[0] > 0)
  near(Math.min(...xs), -0.45, 1e-9)
  near(Math.max(...xs), 0.35, 1e-9)
  near(Math.max(...left.map((p) => p[1])), 0.45, 1e-9)
  near(Math.max(...right.map((p) => p[1])), 0.35, 1e-9)
  // Radio: en un prisma de seis lados, las aristas de pie (60°) retroceden menos que las de arriba (90°), y todas son igual de redondas
  const hex = prim.cylinder({ radius: 1, height: 1, segments: 6 }), h = bevelPlan(hex, selectEdges(hex, "sharp"), { radius: 0.1 }), key = [...h.keys].find((k) => { const [a, b] = hex.edgeFromKey(k); return Math.abs(hex.P[a * 3 + 2] - hex.P[b * 3 + 2]) > 0.5 })!, flat = [...h.keys].find((k) => { const [a, b] = hex.edgeFromKey(k); return hex.P[a * 3 + 2] === hex.P[b * 3 + 2] })!
  near(h.opts.widthAt!(key, 0), 0.1 * Math.tan(Math.PI / 6), 1e-12)
  near(h.opts.widthAt!(flat, 0), 0.1, 1e-12)
  sound(bevelEdges(hex, h.keys, { ...h.opts, segments: 5 }).mesh, "por radio")
  assert.throws(() => bevelPlan(cube, all, { widths: [{ edges: { where: "m.z > 9" }, width: 0.1 }] }), /no casa con ninguna/)
  assert.throws(() => bevelPlan(cube, all, {}), /Di cuánto/)
})

test("un canto ancho y otros estrechos en la misma esquina: el estrecho rodea al ancho ya redondeado", () => {
  const p = bevelPlan(cube, null, { widths: [{ edges: { where: "d.z > 0.9" }, width: 0.2 }, { edges: { boundaryOf: "top" }, width: 0.03 }] }), r = bevelEdges(cube, p.keys, { ...p.opts, segments: 6 }), m = r.mesh
  sound(m, "por turnos")
  assert.equal(r.clamped, false)
  // Arriba nada se sale del canto de pie: a la altura de la tapa, la esquina sigue siendo redonda
  for (let v = 0; v < m.nv; v++) { const [x, y] = m.vert(v).map(Math.abs); if (x > 0.3 && y > 0.3) assert.ok(Math.hypot(x - 0.3, y - 0.3) < 0.2 + 1e-9, `${x}, ${y}`) }
  assert.ok(m.bbox().max[2] <= 0.5 + 1e-12)
})

const tube = (r: number, h: number, segments: number) => prim.cylinder({ radius: r, height: h, segments }), pipes = (turn: number, s1 = 64, s2 = 64): PolyMesh => booleanMeshes("union", [{ name: "a", mesh: tube(0.3, 1.4, s1) }, { name: "b", mesh: tube(0.2, 1, s2), matrix: m4.compose([0.5, 0, 0], [0, turn, 0], [1, 1, 1]), region: (n) => `b.${n}` }]).mesh
/** Lo que se apartan de la junta (los dos cilindros a la vez) los puntos de un raíl que está en el de radio `r`. */
const joint = (m: PolyMesh) => selectEdges(m, { boundaryOf: "b.*" })

test("la junta de dos tubos queda redonda y pareja: cabe entera y todo el canto mide lo mismo", () => {
  for (const [turn, w, s1, s2] of [[60, 0.03, 64, 64], [60, 0.08, 64, 64], [90, 0.03, 16, 12], [75, 0.05, 48, 96]]) {
    const m = pipes(turn, s1, s2), keys = joint(m), what = `${turn}° ${w}`, r = bevelEdges(m, keys, { width: w, segments: 4 })
    sound(r.mesh, what)
    // Antes se quedaba en nada donde una arista de un tubo caía junto a una del otro, y salían dientes
    assert.ok(!r.clamped && r.minWidth === w, `${what}: ${r.minWidth}`)
    const line = [...keys].map((k) => m.edgeFromKey(k).map((v) => m.vert(v)))
    /** A cuánto queda un punto de la junta de antes. */
    const off = (p: number[]): number => Math.min(...line.map(([a, b]) => { const d = b.map((x, i) => x - a[i]), t = Math.min(1, Math.max(0, p.reduce((s, x, i) => s + (x - a[i]) * d[i], 0) / d.reduce((s, x) => s + x * x, 0))); return Math.hypot(...p.map((x, i) => x - a[i] - d[i] * t)) }))
    const canto = new Set<number>(), tubes = new Set<number>()
    for (let f = 0; f < r.mesh.nf; f++) for (const v of r.mesh.face(f)) (r.mesh.regionOf(f) === "bevel" ? canto : tubes).add(v)
    const rails = [...canto].filter((v) => tubes.has(v)).map((v) => off(r.mesh.vert(v)))
    // En tubos de 12 y 16 lados la junta dobla hasta 30° de golpe, y el raíl, que va por el medio, se acerca y se aleja más
    const [least, most] = s1 > 40 ? [0.95, 1.03] : [0.55, 1.25]
    assert.ok(Math.min(...rails) > least * w && Math.max(...rails) < most * w, `${what}: de ${Math.min(...rails)} a ${Math.max(...rails)}`)
  }
})

test("un taladro que cruza un cilindro y un tubo en una esfera también, con material, perfil y en vivo", () => {
  const k: any = new Kulture(mkdtempSync(join(tmpdir(), "cantos-"))), run = (...ops: any[]) => { const r = k.do({ ops }); assert.ok(r.ok, JSON.stringify(r.error)); return r }
  run({ op: "material.create", name: "laton", color: "#c0a040" }, { op: "mesh.cylinder", name: "eje", radius: 0.3, height: 1.4, segments: 64 }, { op: "mesh.cylinder", name: "broca", radius: 0.12, height: 1, segments: 48, rotate: [0, 70, 0] }, { op: "mesh.boolean", target: "eje", tool: "broca", mode: "difference" })
  const r = run({ op: "mesh.bevel", target: "eje", edges: { boundaryOf: "broca.side" }, width: 0.02, segments: 4, material: "laton" })
  assert.equal(r.warnings?.length ?? 0, 0, JSON.stringify(r.warnings))
  const eje = k.doc.state.objects.get("eje")
  sound(eje.mesh, "eje")
  for (let f = 0; f < eje.mesh.nf; f++) assert.equal(eje.materials[eje.mesh.FM[f]] === "laton", eje.mesh.regionOf(f) === "bevel")
  run({ op: "mesh.sphere", name: "bola", radius: 0.5, at: [2, 0, 0] }, { op: "mesh.cylinder", name: "rama", radius: 0.15, height: 1, at: [2.3, 0, 0.3], rotate: [0, 45, 0], segments: 48 }, { op: "modifier.add", target: "bola", type: "boolean", tool: "rama", mode: "union" }, { op: "modifier.add", target: "bola", type: "bevel", radius: 0.04, segments: 4, angle: 20 })
  const bola = k.doc.state.objects.get("bola"), m = evaluatedMesh(bola)
  sound(m, "bola")
  assert.ok(m.regionCounts().bevel > 4 * (48 + 48), "el canto de la punta y el de la junta, enteros")
  // Movida la rama, el canto la sigue
  run({ op: "object.transform", target: "rama", rotate: [0, 20, 0] })
  sound(evaluatedMesh(k.doc.state.objects.get("bola")), "bola movida")
})

test("mesh.bevel dice qué le falta y qué no casa", () => {
  const k: any = new Kulture(mkdtempSync(join(tmpdir(), "cantos-"))), fails = (op: any, re: RegExp) => { const r = k.do({ ops: [op] }); assert.equal(r.ok, false); assert.match(r.error.message + " " + (r.error.hint ?? ""), re) }
  k.do({ ops: [{ op: "mesh.box", name: "c", size: 1 }] })
  fails({ op: "mesh.bevel", target: "c" }, /Di cuánto/)
  fails({ op: "mesh.bevel", target: "c", width: 0.1, radius: 0.1 }, /no los dos/)
  fails({ op: "mesh.bevel", target: "c", width: 0.1, profile: "ogee", corner: "miter" }, /igual por los dos lados/)
  fails({ op: "mesh.bevel", target: "c", corners: true, width: 0.1, turn: "round" }, /no de `corners`/)
  fails({ op: "mesh.bevel", target: "c", widths: [{ edges: "sharp", width: "0.01 + q" }] }, /`width`: "q"/)
  const r = k.do({ ops: [{ op: "mesh.bevel", target: "c", width: 0.1, profile: "cove" }] })
  assert.ok(r.results[0].faces > 60, "sin decir los tramos, una media caña se ve curva")
})
