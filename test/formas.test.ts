// Siluetas, textos, barridos, secciones, relieve de verdad y telas: medidas exactas y mallas cerradas.

import { test } from "node:test"
import { meltLoops } from "../src/mesh/boolean.ts"
import assert from "./asegura.ts"
import { readFileSync, mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Kulture } from "../src/engine.ts"
import { evaluatedMesh, hasPattern, isShown, textureMesh, textureTriangles, shownTriangles } from "../src/core/doc.ts"
import { area2, nest, readOutline, triangulateRegion } from "../src/mesh/outline.ts"
import type { PolyMesh } from "../src/mesh/mesh.ts"
import { refine } from "../src/mesh/refine.ts"
import { box, plane } from "../src/mesh/primitives.ts"

const fresh = () => new Kulture(mkdtempSync(join(tmpdir(), "kulture-formas-")))
const near = (a: number, b: number, e: number, why = "") => assert.ok(Math.abs(a - b) <= e, `${why} ${a} ≠ ${b}`)
const open = (m: PolyMesh) => [...m.edges().values()].filter((f) => f.length !== 2).length
const make = (k: Kulture, ...ops: Record<string, unknown>[]): any => {
  const r = k.do({ ops } as never) as any
  assert.ok(r.ok, JSON.stringify(r.error))
  return r
}
const mesh = (k: Kulture, id: string) => k.doc.state.objects.get(id)!.mesh!
const fails = (k: Kulture, op: Record<string, unknown>, re: RegExp) => {
  const r = k.do({ ops: [op] } as never) as any
  assert.equal(r.ok, false, JSON.stringify(op))
  assert.match(`${r.error.message} ${r.error.hint ?? ""}`, re)
}

test("torno: un aro tiene su agujero, una porción queda cerrada y da igual en qué orden se dé el perfil", () => {
  const A = Math.PI * 0.99872, ring = [[0.024, 0], [0.05, 0], [0.05, 0.02], [0.024, 0.02], [0.024, 0]], cup = [[0, 0], [0.04, 0], [0.04, 0.09], [0.036, 0.09], [0.036, 0.004], [0, 0.004]], cake = [[0, 0], [0.12, 0], [0.12, 0.05], [0, 0.05]], pipe = [[0.05, 0], [0.05, 0.1]]
  // 72 lados: el polígono tiene el 99,87 % del área del círculo
  const cases: [string, number[][], number, number, string[]][] = [
    ["aro", ring, 360, A * (0.05 ** 2 - 0.024 ** 2) * 0.02, ["surface"]], ["vaso", cup, 360, A * (0.04 ** 2 * 0.09 - 0.036 ** 2 * 0.086), ["surface"]], ["cilindro", pipe, 360, A * 0.05 ** 2 * 0.1, ["bottom", "surface", "top"]],
    ["porción", cake, 45, (A * 0.12 ** 2 * 0.05) / 8, ["end", "start", "surface"]], ["cuarto", pipe, 90, (A * 0.05 ** 2 * 0.1) / 4, ["bottom", "end", "start", "surface", "top"]], ["medio aro", ring, 180, (A * (0.05 ** 2 - 0.024 ** 2) * 0.02) / 2, ["end", "start", "surface"]],
  ]
  for (const [name, profile, angle, volume, regions] of cases)
    for (const order of [profile, [...profile].reverse()]) {
      const k = fresh()
      make(k, { op: "mesh.lathe", name: "x", profile: order, segments: (72 * angle) / 360, angle })
      assert.equal(open(mesh(k, "x")), 0, name)
      near(mesh(k, "x").volume(), volume, volume * 0.001, name)
      assert.deepEqual(Object.keys(mesh(k, "x").regionCounts()).sort(), regions, name)
      // Y el volumen de una pieza pequeña no sale redondeado a cero
      near((k.ask({ what: "health", object: "x" }) as any).health.x.volume, volume, volume * 0.002, name)
    }
})

test("siluetas: áreas exactas, agujeros, SVG y sus fallos", () => {
  const area = (d: unknown) => readOutline(d).reduce((s, r) => {
    const pts = [...r.outer, ...r.holes.flat()], t = triangulateRegion(r)
    const net = area2(r.outer) + r.holes.reduce((q, h) => q + area2(h), 0)
    let sum = 0
    for (let i = 0; i < t.length; i += 3) sum += area2([pts[t[i]], pts[t[i + 1]], pts[t[i + 2]]])
    near(sum, net, Math.abs(net) * 1e-6, "los triángulos cubren la silueta sin solaparse:")
    return s + net
  }, 0)
  near(area({ rect: [2, 1] }), 2, 1e-12)
  near(area({ rect: [2, 1], holes: [{ rect: [1, 0.5] }] }), 1.5, 1e-12)
  near(area([[0, 0], [1, 0], [1, 1], [0, 1]]), 1, 1e-12)
  near(area([[0, 0], [0, 1], [1, 1], [1, 0]]), 1, 1e-12) // dada al revés
  near(area({ svg: "M0 0H10V10H0Z M3 3V7H7V3Z" }), 84, 1e-9)
  near(area({ svg: "M0 0A5 5 0 0 1 10 0Z", steps: 32 }), (Math.PI * 25) / 2, 0.02)
  // `draw` respeta las coordenadas, con Y hacia arriba; `svg` centra y endereza un icono
  near(area({ draw: "M0 0 H2 V3 H1 V1 H0 Z", scale: 0.1 }), 0.04, 1e-12)
  assert.deepEqual(readOutline({ draw: "M0 0 H2 V3 H0 Z" })[0].outer.map((p) => p.map((v) => v + 0)).sort(), [[0, 0], [0, 3], [2, 0], [2, 3]])
  near(area({ circle: 1, segments: 512 }), Math.PI, 1e-3)
  near(area({ rect: [1, 1], rotate: 30, at: [5, 5], mirror: "x" }), 1, 1e-12)
  const k = fresh()
  fails(k, { op: "mesh.shape", outline: { rect: [1, 1], raduis: 0.1 } }, /radius/)
  fails(k, { op: "mesh.shape", outline: { rect: [1, 1], holes: [{ circle: 0.2, at: [3, 0] }] } }, /se sale/)
  fails(k, { op: "mesh.shape", outline: { estrella: 5 } }, /figura/)
  fails(k, { op: "mesh.shape", outline: { svg: "L1 1Q3" } }, /SVG/)
})

test("mesh.shape: volumen exacto, canto redondeado y cerrado", () => {
  const k = fresh()
  make(k, { op: "mesh.shape", name: "a", outline: { rect: [2, 1], holes: [{ rect: [1, 0.5] }] }, depth: 0.2 })
  near(mesh(k, "a").volume(), 0.3, 1e-9)
  assert.equal(open(mesh(k, "a")), 0)
  assert.deepEqual(Object.keys(mesh(k, "a").regionCounts()).sort(), ["bottom", "hole", "side", "top"])
  make(k, { op: "mesh.shape", name: "b", outline: { star: 7, radius: 1, inner: 0.7, holes: [{ circle: 0.3 }] }, depth: 0.3, bevel: 0.04, segments: 4 })
  assert.equal(open(mesh(k, "b")), 0)
  assert.ok(mesh(k, "b").volume() > 0)
  const sinCanto = area2(readOutline({ star: 7, radius: 1, inner: 0.7 })[0].outer) * 0.3 - Math.PI * 0.09 * 0.3
  assert.ok(mesh(k, "b").volume() < sinCanto && mesh(k, "b").volume() > sinCanto * 0.97)
  // Un canto que no cabe se reduce y se dice
  const r = make(k, { op: "mesh.shape", name: "c", outline: { rect: [1, 0.05] }, depth: 0.5, bevel: 0.1 })
  assert.match(r.warnings[0], /no cabe/)
  assert.equal(open(mesh(k, "c")), 0)
})

test("mesh.text: letras cerradas, del tamaño pedido", () => {
  const k = fresh()
  const r = k.do({ ops: [{ op: "mesh.text", name: "t", text: "HOBÑ", size: 0.2, depth: 0.05, bevel: 0.002 }] } as never) as any
  // Un equipo sin fuentes TrueType no puede escribir; lo dice y ya está
  if (!r.ok) return assert.equal(r.error.code, "not_found")
  const m = mesh(k, "t"), b = m.bbox()
  assert.equal(open(m), 0)
  assert.ok(m.volume() > 0)
  near(b.max[2] - b.min[2], 0.05, 1e-9)
  make(k, { op: "mesh.text", name: "h", text: "H", size: 0.2, depth: 0.05 })
  near(mesh(k, "h").bbox().max[1] - mesh(k, "h").bbox().min[1], 0.2, 1e-9, "la altura de una mayúscula:")
  fails(k, { op: "mesh.text", text: "x", font: "no-existe-esta" }, /No encuentro la fuente/)
})

test("mesh.sweep y mesh.tube: esquinas a inglete, caminos cerrados, puntas y giros", () => {
  const k = fresh(), A = 0.1 * 0.2, rect = { rect: [0.1, 0.2] }
  const volume = (name: string, o: Record<string, unknown>) => {
    make(k, { op: "mesh.sweep", name, profile: rect, ...o })
    assert.equal(open(mesh(k, name)), 0, name)
    return mesh(k, name).volume()
  }
  near(volume("marco", { path: [[0, 0, 0], [2, 0, 0], [2, 1, 0], [0, 1, 0]], closed: true }), A * 6, 1e-9)
  near(volume("angulo", { path: [[0, 0, 0], [2, 0, 0], [2, 1, 0]] }), A * 3, 1e-9)
  near(volume("escalera", { path: [[0, 0, 0], [1, 0, 0], [2, 0, 1], [3, 0, 1]] }), A * (2 + Math.SQRT2), 1e-9)
  near(volume("vertical", { path: [[0, 0, 0], [0, 0, 1], [1, 0, 1], [1, 1, 1]] }), A * 3, 1e-9)
  near(volume("punta", { path: [[0, 0, 0], [0, 1, 0]], scale: [1, 0] }), A / 3, 1e-9)
  near(volume("retorcido", { path: [[0, 0, 0], [0, 0, 1]], twist: 90 }), A, A * 0.03)
  // En el perfil, X es la derecha e Y es arriba
  make(k, { op: "mesh.sweep", name: "lado", profile: [[0, 0], [0.3, 0], [0.3, 0.1], [0, 0.1]], path: [[0, 0, 0], [0, 1, 0]] })
  near(mesh(k, "lado").bbox().max[0], 0.3, 1e-9)
  near(mesh(k, "lado").bbox().max[2], 0.1, 1e-9)
  make(k, { op: "mesh.tube", name: "asa", path: [[0, 0, 0], [0, 0, 1], [1, 0, 1]], radius: 0.05, bend: 0.3, segments: 32 })
  near(mesh(k, "asa").volume(), Math.PI * 0.0025 * (1.4 + (Math.PI / 2) * 0.3), 2e-4)
  assert.equal(open(mesh(k, "asa")), 0)
  fails(k, { op: "mesh.tube", path: [[0, 0, 0], [0, 0, 1], [0, 0, 1]], radius: 0.1 }, /son el mismo/)
})

test("mesh.loft: secciones distintas, puntas y volumen", () => {
  const k = fresh()
  make(k, { op: "mesh.loft", name: "a", sections: [{ outline: { rect: [1, 1] }, at: 0 }, { at: 2 }] })
  near(mesh(k, "a").volume(), 2, 1e-9)
  make(k, { op: "mesh.loft", name: "b", segments: 128, sections: [{ outline: { circle: 1, segments: 128 }, at: 0 }, { at: 3, scale: 0 }] })
  near(mesh(k, "b").volume(), Math.PI, 0.01)
  make(k, { op: "mesh.loft", name: "c", sections: [{ outline: { rect: [1, 1] }, at: 0 }, { outline: { circle: 0.4 }, at: [0.3, 0, 1] }, { outline: { star: 5, radius: 0.5 }, at: 2, rotate: [10, 0, 20] }] })
  for (const id of ["a", "b", "c"]) assert.equal(open(mesh(k, id)), 0, id)
  assert.ok(mesh(k, "c").volume() > 0)
  fails(k, { op: "mesh.loft", sections: [{ at: 0 }, { at: 1 }] }, /outline/)
})

test("mesh.loft con secciones calculadas punto a punto las une tal como vienen, y un canto fino sale liso", () => {
  // Una lámina fina que se ensancha, con los puntos apretados en los cantos: repartirlos por igual en cada sección haría bailar el canto
  const k = fresh(), n = 40, rows = [...Array(24)].map((_, i) => {
    const w = 0.02 + 0.014 * Math.sin(i / 7), thick = 0.0006
    return { outline: [...Array(n)].map((_, j) => { const a = (j / n) * 2 * Math.PI; return [w * Math.cos(a), thick * Math.sin(a) + 0.2 * w * w * Math.cos(a) ** 2 * 10] }), at: i * 0.003 }
  })
  make(k, { op: "mesh.loft", name: "hoja", segments: n, steps: 1, sections: rows })
  const m = mesh(k, "hoja"), at = new Set<string>(), key = (p: number[]) => p.map((x) => x.toFixed(7)).join()
  for (const r of rows) for (const [x, y] of r.outline) at.add(key([x, y, r.at]))
  for (let v = 0; v < m.nv; v++) assert.ok(at.has(key(m.vert(v).map((x, i) => x - (i === 2 ? m.bbox().min[2] : 0)))), `el vértice ${v} no es ninguno de los pedidos: ${m.vert(v)}`)
  assert.equal(open(m), 0)
})

test("mesh.loft entre siluetas que no se parecen: ni se retuerce ni pierde esquinas, y si algo se dobla lo dice", () => {
  const k = fresh(), folds = (id: string) => (k.ask({ what: "health" }).health[id].crossedFaces ?? 0)
  // Una L no tiene nada a la derecha de su centro: empezar ahí a repartir puntos la giraba 135° respecto al disco
  const ele = { points: [[-0.1, -0.1], [0.1, -0.1], [0.1, -0.04], [-0.04, -0.04], [-0.04, 0.1], [-0.1, 0.1]] }, u = { points: [[-0.1, -0.1], [0.1, -0.1], [0.1, 0.1], [0.05, 0.1], [0.05, -0.05], [-0.05, -0.05], [-0.05, 0.1], [-0.1, 0.1]] }
  for (const [name, a, b] of [["sube", ele, { circle: 0.08 }], ["baja", { circle: 0.08 }, ele], ["canal", u, { circle: 0.08 }], ["punta", { star: 5, radius: 0.1 }, u]] as const) {
    make(k, { op: "mesh.loft", name, sections: [{ outline: a, at: 0 }, { outline: b, at: 0.5 }] })
    assert.equal(folds(name), 0, name)
    assert.equal(open(mesh(k, name)), 0, name)
  }
  const { P } = mesh(k, "baja"), has = (x: number, y: number, z: number) => { for (let i = 0; i < P.length; i += 3) if (Math.hypot(P[i] - x, P[i + 1] - y, P[i + 2] - z) < 1e-6) return true; return false }
  for (const [x, y] of ele.points) assert.ok(has(x, y, 0.5), `falta la esquina ${x}, ${y}`)
  const te = { points: [[-0.02, -0.1], [0.02, -0.1], [0.02, 0.05], [0.1, 0.05], [0.1, 0.1], [-0.1, 0.1], [-0.1, 0.05], [-0.02, 0.05]] }
  const r = k.do({ ops: [{ op: "mesh.loft", name: "rara", sections: [{ outline: { rect: [0.24, 0.03] }, at: 0 }, { outline: te, at: 0.5 }] }] })
  assert.ok(folds("rara") > 0)
  assert.match((r.warnings ?? []).join(" "), /mesh\.loft: \d+ caras salen dobladas.*sección intermedia/)
})

test("refine y mesh.displace: misma forma, malla cerrada y relieve de la altura pedida", () => {
  const m = box([2, 1, 0.5]), r = refine(m, 0.1)
  near(r.mesh.volume(), 1, 1e-9)
  assert.equal(open(r.mesh), 0)
  for (const key of r.mesh.edges().keys()) {
    const [a, b] = r.mesh.edgeFromKey(key)
    assert.ok(Math.hypot(...r.mesh.vert(a).map((v, i) => v - r.mesh.vert(b)[i])) <= 0.1 + 1e-9)
  }
  // Solo una cara: las vecinas siguen siendo una cara y la malla sigue cerrada
  const top = new Uint8Array(m.nf).map((_, f) => (m.regionOf(f) === "top" ? 1 : 0)), one = refine(m, 0.2, { mask: top })
  assert.equal(open(one.mesh), 0)
  assert.equal(one.mesh.regionCounts().bottom, 1)
  const k = fresh()
  make(k, { op: "mesh.box", name: "muro", size: [1, 0.2, 1], at: [0, 0, 0] }, { op: "mesh.displace", target: "muro", faces: "front", mask: { bricks: { size: [0.2, 0.1, 0.1], gap: 0.02 } }, height: 0.03, detail: 0.01 })
  const w = mesh(k, "muro")
  assert.equal(open(w), 0)
  near(w.bbox().min[1], -0.13, 1e-6)
  near(w.bbox().max[1], 0.1, 1e-9)
  // El objeto escalado: la altura sigue siendo en metros del mundo
  make(k, { op: "mesh.plane", name: "suelo", size: [1, 1] }, { op: "object.transform", target: "suelo", scale: 4 }, { op: "mesh.displace", target: "suelo", mask: 1, height: 0.1 })
  near(mesh(k, "suelo").bbox().max[2] * 4, 0.1, 1e-9)
})

test("telas: cubre lo que hay, no atraviesa, no se estira y siempre da lo mismo", () => {
  const scene = [{ op: "mesh.box", name: "mesa", size: [1, 0.6, 0.04], at: [0, 0, 0.7] }, { op: "mesh.sphere", name: "bola", radius: 0.08, at: [0.2, 0, 0.8] }, { op: "cloth.cover", name: "mantel", on: "mesa", overhang: 0.2, detail: 0.04 }]
  const k = fresh(), r = make(k, ...scene).results.at(-1), o = k.doc.state.objects.get("mantel")!
  assert.ok(r.still)
  assert.deepEqual(r.touches, ["mesa", "bola"])
  assert.ok(parseFloat(r.stretch) < 2, r.stretch)
  // Cuelga por los lados y pasa por encima de la bola
  assert.ok(r.min[2] < 0.6 && r.min[2] > 0.35, String(r.min))
  assert.ok(r.max[2] > 0.88 && r.max[2] < 0.9, String(r.max))
  // Ningún vértice dentro de la mesa ni de la bola
  for (let i = 0; i < o.mesh!.nv; i++) {
    const [x, y, z] = o.mesh!.vert(i).map((v, c) => v + o.t[c])
    assert.ok(!(Math.abs(x) < 0.499 && Math.abs(y) < 0.299 && z > 0.681 && z < 0.719), `dentro de la mesa: ${[x, y, z]}`)
    assert.ok(Math.hypot(x - 0.2, y, z - 0.8) > 0.078, `dentro de la bola: ${[x, y, z]}`)
  }
  // Y donde descansa lo toca: a tres décimas de milímetro, no flotando
  make(k, { op: "cloth.cover", name: "servilleta", on: "mesa", size: [0.2, 0.2], offset: [-0.3, 0], against: "mesa" })
  const s = k.doc.state.objects.get("servilleta")!, high = [...s.mesh!.P].filter((_, i) => i % 3 === 2).map((z) => z + s.t[2] - 0.72)
  assert.ok(Math.min(...high) > 0.0001 && Math.max(...high) < 0.0005, `${Math.min(...high)} a ${Math.max(...high)}`)
  const again = fresh()
  make(again, ...scene)
  assert.deepEqual(mesh(again, "mantel").P, o.mesh!.P, "el mismo lote da la misma tela")
})

test("telas: el dibujo va por el patrón plano, y se conserva al mover, girar, reflejar, guardar y abrir", async () => {
  const k = fresh()
  make(k, { op: "mesh.box", name: "caja", size: [0.4, 0.4, 0.4], at: [0, 0, 0.2] }, { op: "cloth.cover", name: "paño", on: "caja", overhang: 0.15, detail: 0.05 })
  const get = (id: string) => k.doc.state.objects.get(id)!
  assert.ok(hasPattern(get("pano")))
  const flat = textureMesh(get("pano")).bbox()
  near(flat.max[2] - flat.min[2], 0, 1e-9)
  near(flat.max[0] - flat.min[0], 0.7, 1e-6)
  assert.equal(textureTriangles(get("pano")).positions.length, shownTriangles(get("pano")).positions.length)
  make(k, { op: "object.transform", target: "pano", rotate: [0, 0, 30], move: [1, 0, 0] }, { op: "object.apply", target: "pano" }, { op: "object.duplicate", target: "pano", name: "copia", mirror: "x" })
  for (const id of ["pano", "copia"]) assert.ok(hasPattern(get(id)), id)
  // Editar los vértices lo conserva; cambiar las caras lo suelta
  make(k, { op: "mesh.smooth", target: "copia" })
  assert.ok(hasPattern(get("copia")))
  make(k, { op: "mesh.subdivide", target: "copia" })
  assert.ok(!hasPattern(get("copia")))
  const P = Float64Array.from(get("pano").pattern!.P)
  await k.io({ action: "save", file: "telas" } as never)
  await k.io({ action: "open", file: "telas" } as never)
  assert.ok(hasPattern(get("pano")))
  assert.deepEqual(get("pano").pattern!.P, P)
})

test("un cojín que se asienta sigue siendo un cojín: de canto contra un respaldo no se dobla, y si nace metido en él sale por donde vino", () => {
  const k = fresh(), q = { op: "cloth.cushion", size: [0.42, 0.42], detail: 0.03, rotate: [70, 0, 0], settle: true }
  make(k, { op: "mesh.box", name: "banco", size: [2, 0.6, 0.2], at: [0, 0, 0.1] }, { op: "mesh.box", name: "respaldo", size: [2, 0.1, 0.5], at: [0, 0.35, 0.45] })
  const sat = (r: any): void => {
    assert.ok(r.max[2] > 0.2 + 0.24, `solo llega a ${r.max[2]}: se ha doblado`)
    assert.ok(r.min[2] > 0.19 && r.max[1] < 0.305, `se ha metido en el banco o en el respaldo: ${JSON.stringify([r.min, r.max])}`)
    assert.ok(r.size[0] < 0.45, `se ha abierto hasta ${r.size[0]} de ancho`)
    assert.deepEqual([...r.touches].sort(), ["banco", "respaldo"])
  }
  const free = make(k, { ...q, name: "suelto", at: [-0.5, 0.12, 0.45] })
  sat(free.results[0])
  assert.ok(!(free.warnings ?? []).some((w: string) => /metido/.test(w)))
  // Medio cojín dentro del respaldo
  const stuck = make(k, { ...q, name: "metido", at: [0.5, 0.25, 0.42] })
  sat(stuck.results[0])
  assert.match(stuck.warnings.join(" "), /"metido" empezaba metido en algo: lo he sacado \d/)
  // Con poco relleno sí se vence
  const limp = make(k, { ...q, name: "flojo", at: [0, 0.12, 0.45], fill: 0.3 }).results[0]
  assert.ok(limp.max[2] < free.results[0].max[2] - 0.08, `a medio llenar llega a ${limp.max[2]}`)
})

test("telas: cortina a su altura, cojín cerrado y relleno, sujeciones y sus fallos", () => {
  const k = fresh()
  const c = make(k, { op: "cloth.curtain", name: "cortina", width: 0.5, height: 1, at: [0, 0, 1.2], detail: 0.04, folds: 4 }).results[0]
  near(c.max[2], 1.2, 1e-3)
  near(c.min[2], 0.2, 0.02, "no da de sí:")
  assert.equal(c.folds, 4)
  const q = make(k, { op: "cloth.cushion", name: "cojin", size: [0.4, 0.4], detail: 0.03, piping: 0.004, at: [2, 0, 0.5] }).results[0]
  assert.equal(open(mesh(k, "cojin")), 0)
  assert.ok(q.size[2] > 0.08 && q.size[2] < 0.2, String(q.size))
  assert.deepEqual(q.regions.sort(), ["bottom", "piping", "top"])
  // Colgada de una esquina: cuelga por debajo de ella y no se aleja más que su diagonal
  make(k, { op: "mesh.plane", name: "trapo", size: [0.4, 0.4], at: [-2, 0, 2] })
  const t = make(k, { op: "cloth.simulate", target: "trapo", pin: { points: [[-2.2, -0.2, 2]] }, detail: 0.04 }).results[0]
  near(t.max[2], 2, 5e-3)
  assert.ok(t.min[2] > 2 - 0.4 * Math.SQRT2 - 0.01 && t.min[2] < 1.55, String(t.min))
  fails(k, { op: "cloth.simulate", target: "trapo", pin: { where: "z > 99" } }, /ningún punto/)
  fails(k, { op: "cloth.simulate", target: "trapo", fill: 0.8 }, /abierta/)
  fails(k, { op: "cloth.cover", on: "cojin", fabric: "linem" }, /linen/)
  // Sin nada debajo, avisa
  make(k, { op: "mesh.plane", name: "suelto", size: [0.2, 0.2], at: [20, 0, 5] })
  assert.match(make(k, { op: "cloth.simulate", target: "suelto", seconds: 0.5, detail: 0.05 }).warnings[0], /nada debajo/)
  void plane
})

test("object.scatter: separación, apoyo, grupos enteros, máscara y avisos", () => {
  const k = fresh()
  make(k, { op: "mesh.plane", name: "suelo", size: [4, 4], at: [0, 0, 0.5] }, { op: "mesh.box", name: "pie", size: [0.1, 0.1, 0.2], at: [9, 0, 1.1] }, { op: "mesh.sphere", name: "copa", radius: 0.1, at: [9, 0, 1.3] }, { op: "object.empty", name: "seta", children: ["pie", "copa"] })
  const r = make(k, { op: "object.scatter", source: "seta", on: "suelo", count: 40, spacing: 0.4, scale: [0.5, 1.5], name: "setas" }).results[0]
  assert.equal(r.objects, r.copies * 2)
  const objs = [...k.doc.state.objects.values()], feet = objs.filter((o) => o.id !== "pie" && o.id.startsWith("pie")), caps = objs.filter((o) => o.id !== "copa" && o.id.startsWith("copa"))
  assert.equal(feet.length, r.copies)
  const G = k.doc.state.objects.get(r.id)!.t
  for (const [i, o] of feet.entries()) {
    // De pie, tocando el suelo, y la copa sigue en su sitio respecto al pie, a su escala
    near(G[2] + o.t[2] - 0.1 * o.s[2], 0.5, 1e-9)
    assert.ok(o.s[0] >= 0.5 && o.s[0] <= 1.5)
    near(caps[i].t[2] - o.t[2], 0.2 * o.s[2], 1e-9)
    for (const q of feet.slice(0, i)) assert.ok(Math.hypot(q.t[0] - o.t[0], q.t[1] - o.t[1]) >= 0.4 - 1e-9)
  }
  // El original se esconde entero: basta con esconder el grupo
  assert.deepEqual(["seta", "pie", "copa"].map((id) => isShown(k.doc.state, k.doc.state.objects.get(id)!)), [false, false, false])
  // Donde la máscara vale cero no cae nada
  make(k, { op: "mesh.box", name: "dado", size: [0.05, 0.05, 0.05], at: [9, 3, 0] }, { op: "object.scatter", source: "dado", on: "suelo", count: 200, mask: { gradient: { axis: "x", from: -0.01, to: 0.01 } }, name: "dados" })
  const g = k.doc.state.objects.get("dados")!.t, dice = [...k.doc.state.objects.values()].filter((o) => o.parent === "dados")
  assert.equal(dice.length, 200)
  assert.ok(dice.every((o) => g[0] + o.t[0] > -0.02), "solo en la mitad derecha")
  assert.match(make(k, { op: "object.scatter", source: "dado", on: "suelo", count: 500, spacing: 0.5 }).warnings[0], /Han cabido \d+ de 500/)
  fails(k, { op: "object.scatter", source: ["dado", "suelo"], on: "suelo" }, /no puede ser también/)
})

test("mesh.strands: nacen en la superficie, no pasan de su largo y son siempre las mismas", () => {
  const k = fresh()
  make(k, { op: "mesh.box", name: "base", size: [0.2, 0.1, 0.01], at: [1, 2, 0.005] })
  const r = make(k, { op: "mesh.strands", name: "pelo", on: "base", faces: "top", length: 0.02, width: 0.002, count: 300, segments: 2, tip: 0.5 }).results[0], o = k.doc.state.objects.get("pelo")!, m = o.mesh!
  assert.equal(r.strands, 300)
  assert.equal(m.nf, 600)
  assert.deepEqual(m.regionCounts(), { strand: 600 })
  for (let i = 0; i < 300; i++) {
    const [a, b, c, d, e, g] = [0, 1, 2, 3, 4, 5].map((j) => m.vert(i * 6 + j)), mid = (p: number[], q: number[]) => p.map((v, j) => (v + q[j]) / 2)
    const root = mid(a, b), knee = mid(c, d), end = mid(e, g), long = Math.hypot(...knee.map((v, j) => v - root[j])) + Math.hypot(...end.map((v, j) => v - knee[j]))
    near(root[2] + o.t[2], 0.01, 1e-9, "nace en la cara de arriba:")
    assert.ok(Math.abs(root[0] + o.t[0] - 1) <= 0.1 && Math.abs(root[1] + o.t[1] - 2) <= 0.05)
    assert.ok(long <= 0.02 + 1e-9 && long >= 0.02 * 0.6 - 1e-9, String(long))
  }
  const again = fresh()
  make(again, { op: "mesh.box", name: "base", size: [0.2, 0.1, 0.01], at: [1, 2, 0.005] }, { op: "mesh.strands", name: "pelo", on: "base", faces: "top", length: 0.02, width: 0.002, count: 300, segments: 2, tip: 0.5 })
  assert.deepEqual(mesh(again, "pelo").P, m.P)
  fails(k, { op: "mesh.strands", on: "base", length: 0.02, width: 0.002, density: 1e9 }, /máximo 300 000/)
})

test("sin objetivo, las luces y el encuadre miden las cosas y no el suelo", () => {
  const at = (floor: boolean) => {
    const k = fresh()
    make(k, { op: "mesh.box", name: "caja", size: [1, 1, 1], at: [0, 0, 0.5] }, ...(floor ? [{ op: "mesh.plane", name: "suelo", size: [9, 9] }] : []), { op: "camera.frame" }, { op: "light.rig" })
    return [...k.doc.state.objects.values()].filter((o) => o.kind === "light" || o.kind === "camera").map((o) => o.t.map((v) => +v.toFixed(6)))
  }
  assert.deepEqual(at(true), at(false))
  // Una escena que solo es una lámina sí se encuadra
  const k = fresh()
  make(k, { op: "mesh.plane", name: "cartel", size: [2, 1] }, { op: "camera.frame" })
})

test("object.duplicate: giro, corro alrededor de una mesa y filas", () => {
  const k = fresh()
  make(k, { op: "mesh.box", name: "mesa", size: [1, 1, 0.7], at: [2, 1, 0.35] }, { op: "mesh.box", name: "silla", size: [0.4, 0.2, 0.4], at: [2, 0, 0.2] })
  const r = make(k, { op: "object.duplicate", target: "silla", count: 3, rotate: [0, 0, 90], around: "mesa" }).results[0]
  assert.deepEqual(r.ids, ["silla.copia", "silla.copia.2", "silla.copia.3"])
  const at = (id: string) => k.doc.state.objects.get(id)!.t.map((v) => +v.toFixed(9) + 0)
  assert.deepEqual(r.ids.map(at), [[3, 1, 0.2], [2, 2, 0.2], [1, 1, 0.2]])
  near(k.doc.state.objects.get("silla.copia")!.r[2], 90, 1e-9)
  make(k, { op: "object.duplicate", target: "silla", name: "fila", count: 2, move: [0, -1, 0], scale: 2 })
  assert.deepEqual([at("fila"), at("fila.2")], [[2, -1, 0.2], [2, -2, 0.2]])
  assert.deepEqual(k.doc.state.objects.get("fila.2")!.s, [4, 4, 4])
  fails(k, { op: "object.duplicate", target: "silla", around: "mesa" }, /necesita `rotate`/)
  // Un grupo entero gira con lo suyo
  make(k, { op: "mesh.box", name: "vela", size: 0.1, at: [0.5, 0, 5] }, { op: "object.empty", name: "centro", at: [0, 0, 5], children: ["vela"] }, { op: "object.duplicate", target: "centro", rotate: [0, 0, 180] })
  const copy = [...k.doc.state.objects.values()].find((o) => o.id === "centro.copia")!
  near(copy.r[2], 180, 1e-9)
})

test("object.join: origen donde se modeló, una ranura por material y sin mover nada", () => {
  const k = fresh()
  make(k, { op: "material.create", name: "roble", preset: "oak" }, { op: "material.create", name: "tela", color: "#aa3344" })
  const chair = (n: string, x: number) => [{ op: "mesh.box", name: `${n}1`, size: [0.05, 0.05, 0.4], at: [x + 0.2, 0.2, 0.2], rotate: [0, 0, 20], material: "roble" }, { op: "mesh.box", name: `${n}2`, size: [0.05, 0.05, 0.4], at: [x - 0.2, -0.2, 0.2], material: "roble" }, { op: "mesh.box", name: `${n}3`, size: [0.5, 0.5, 0.05], at: [x, 0, 0.42], material: "tela" }]
  const r = make(k, ...chair("a", 0), { op: "object.join", target: ["a1", "a2", "a3"], name: "aqui" }).results.at(-1), o = k.doc.state.objects.get("aqui")!
  assert.deepEqual(r.pivot, [0, 0, 0])
  assert.deepEqual([o.t, o.r, o.s, o.materials], [[0, 0, 0], [0, 0, 0], [1, 1, 1], ["roble", "tela"]])
  near(o.mesh!.bbox().max[2], 0.445, 1e-9)
  assert.equal(o.mesh!.FM.filter((m) => m === 1).length, 6)
  const far = make(k, ...chair("b", 7), { op: "object.join", target: ["b1", "b2", "b3"], name: "lejos" }).results.at(-1)
  near(far.pivot[0], 7, 1e-6)
  near(far.pivot[2], 0, 1e-9)
  assert.deepEqual(make(k, ...chair("c", 3), { op: "object.join", target: ["c1", "c2", "c3"], pivot: [1, 1, 1] }).results.at(-1).pivot, [1, 1, 1])
  fails(k, { op: "object.join", target: ["aqui", "lejos"], pivot: "medio" }, /`pivot` es/)
})

test("las piezas dibujadas se colocan por su origen, y por su caja con `anchor`", () => {
  const k = fresh()
  make(k,
    { op: "mesh.loft", name: "pata", sections: [{ outline: { circle: 0.02 }, at: 0 }, { at: 0.4 }], at: [1, 2, 0] },
    { op: "mesh.lathe", name: "copa", profile: [[0.04, 0], [0.05, 0.2]], at: [1, 0, 0.5] },
    { op: "mesh.tube", name: "tubo", path: [[0, 0, 0], [0, 0, 1], [1, 0, 1]], radius: 0.05, at: [0, 0, 3] },
    { op: "mesh.sweep", name: "liston", profile: { rect: [0.1, 0.1] }, path: [[0, 0, 0], [0, 1, 0]], at: [5, 5, 5] },
    { op: "mesh.shape", name: "placa", outline: [[0, 0], [1, 0], [1, 1], [0, 1]], depth: 0.2, at: [2, 0, 0] },
    { op: "mesh.lathe", name: "copa2", profile: [[0.04, 0], [0.05, 0.2]], at: [1, 0, 0.5], anchor: "center" })
  const at = (id: string) => k.doc.state.objects.get(id)!.t.map((v) => +v.toFixed(9))
  assert.deepEqual(["pata", "copa", "tubo", "liston", "placa", "copa2"].map(at), [[1, 2, 0], [1, 0, 0.5], [0, 0, 3], [5, 5, 5], [2, 0, 0], [1, 0, 0.4]])
})

test("una fórmula enrolla una lámina con su relieve en un cono, y dice qué está mal escrito", () => {
  const k = new Kulture(mkdtempSync(join(tmpdir(), "kulture-"))), go = (...ops: object[]) => k.do({ ops } as any) as any
  // Una lámina de una vuelta: 2πr de ancho y h de alto. Enrollada, cada punto queda a su altura y a la distancia del eje que toca
  const r = 0.025, h = 0.12, sheet = (name: string) => ({ op: "mesh.box", name, size: [2 * Math.PI * r, 0.002, h], at: [0, 0, h / 2], segments: [96, 1, 12] })
  const to = ["(r * (z / h + 0.5) + y) * cos(x / r)", "(r * (z / h + 0.5) + y) * sin(x / r)", "z"], roll = { kind: "formula", to, with: { r, h } }
  assert.ok(go(sheet("a"), { op: "mesh.deform", target: "a", ...roll }).ok)
  const m = k.doc.state.objects.get("a")!.mesh!
  for (let i = 0; i < m.nv; i++) { const [x, y, z] = m.vert(i), at = r * (z / h + 0.5); assert.ok(Math.abs(Math.hypot(x, y) - at) < 0.00101, `${x} ${y} ${z}`) }
  // Como modificador da la misma forma, y la malla base sigue plana
  assert.ok(go(sheet("b"), { op: "modifier.add", target: "b", type: "deform", ...roll }).ok)
  const b = k.doc.state.objects.get("b")!
  assert.deepEqual(evaluatedMesh(b).P, m.P)
  assert.ok(Math.abs(b.mesh!.bbox().max[1] - 0.001) < 1e-9)
  for (const [bad, what] of [[{ to: ["x", "y"] }, "to"], [{ to: ["x", "y", "z / 0"] }, "to[2]"], [{ to: ["x", "y", "z"], with: { x: 1 } }, "with"], [{}, "to"]] as const) assert.equal(go({ op: "mesh.deform", target: "a", kind: "formula", ...bad }).error.path, what)
  assert.match(go({ op: "mesh.deform", target: "a", kind: "formula", to: ["x", "q", "z"] }).error.message, /q/)
  assert.equal(go({ op: "mesh.deform", target: "a", kind: "twist", to: ["x", "y", "z"] }).error.path, "to")
})

test("varios relieves a la vez se suman y empujan una sola vez, desde la forma lisa", () => {
  const k = fresh(), plane = (name: string, ...ops: any[]) => { make(k, { op: "mesh.plane", name, size: [1, 1] }, ...ops.map((o) => ({ op: "mesh.displace", target: name, detail: 0.01, ...o }))); return k.doc.state.objects.get(name)!.mesh! }
  // Una zanja en zigzag y un grano encima. Juntos, cada punto solo sube o baja; uno detrás de otro, el grano empuja también de lado las paredes de la zanja
  const trench = { mask: { stripes: { size: 0.25, axis: "x", duty: 0.4, soft: 0.2 } }, height: -0.1 }, grain = { mask: { noise: { size: 0.05 } }, height: 0.04, mid: 0.5 }
  const both = plane("a", { layers: [trench, grain] }), after = plane("b", trench, grain), first = plane("c", trench), second = plane("d", grain)
  assert.equal(both.nv, first.nv)
  let sum = 0, side = 0, sideAfter = 0
  for (let v = 0; v < both.nv; v++) {
    sum = Math.max(sum, Math.abs(both.P[v * 3 + 2] - first.P[v * 3 + 2] - second.P[v * 3 + 2]))
    side = Math.max(side, Math.hypot(both.P[v * 3] - first.P[v * 3], both.P[v * 3 + 1] - first.P[v * 3 + 1])); if (v < after.nv) sideAfter = Math.max(sideAfter, Math.abs(after.P[v * 3] - first.P[v * 3]))
  }
  assert.ok(sum < 1e-9 && side < 1e-9 && sideAfter > 0.005, `se aparta ${sum} de la suma y ${side} de lado; uno tras otro, ${sideAfter}`)
  // Con `where`, fuera no sube ni baja, aunque la mitad del dibujo hunda
  const half = plane("e", { ...grain, where: { gradient: { axis: "x", from: -0.05, to: 0.05 } } })
  let left = 0, right = 0
  for (let v = 0; v < half.nv; v++) { const x = half.P[v * 3], z = Math.abs(half.P[v * 3 + 2]), want = Math.abs(second.P[v * 3 + 2]); if (x < -0.051) left = Math.max(left, z); else if (x > 0.051) right = Math.max(right, Math.abs(z - want)) }
  assert.ok(left < 1e-12 && right < 1e-9, `fuera se mueve ${left}, y dentro se aparta ${right}`)
  for (const [bad, why] of [[{ layers: [trench], height: 1 }, /las dos cosas no/], [{ mask: "noise" }, /Falta `height`/], [{ layers: [{ mask: "noise", heigth: 1 }] }, /no admite "heigth"/]] as const) { const r = k.do({ ops: [{ op: "mesh.displace", target: "a", ...bad }] }) as any; assert.match(r.error?.message ?? "", why) }
})

test("mesh.slice parte también una cara con entrantes: no pierde el frente de una letra", () => {
  const k = fresh(), E = [[0, 0], [0.6, 0], [0.6, 0.2], [0.2, 0.2], [0.2, 0.4], [0.6, 0.4], [0.6, 0.6], [0.2, 0.6], [0.2, 0.8], [0.6, 0.8], [0.6, 1], [0, 1]], full = 0.2 * 1 + 3 * 0.4 * 0.2
  // Un corte de arriba abajo cruza los tres brazos: el frente queda partido por seis sitios
  for (const [clear, area] of [["above", 0.2 * 1 + 3 * 0.2 * 0.2], ["below", 3 * 0.2 * 0.2]] as const) {
    make(k, { op: "mesh.shape", name: `e-${clear}`, outline: E, depth: 0.1 }, { op: "mesh.slice", target: `e-${clear}`, axis: "x", at: 0.4, clear, cap: true })
    const m = k.doc.state.objects.get(`e-${clear}`)!.mesh!
    for (const [, f] of m.edges()) assert.equal(f.length, 2, `${clear}: queda abierta`)
    assert.ok(Math.abs(m.volume() - area * 0.1) < 1e-6, `${clear}: ocupa ${m.volume()} y tenía que ser ${area * 0.1} (entera, ${full * 0.1})`)
  }
})

test("mesh.text funde los trazos que se pisan, y las letras separadas quedan centradas", () => {
  const k = fresh()
  let has = true
  try { make(k, { op: "mesh.text", name: "k", text: "KE", size: 0.2, depth: 0.05, font: "bahnschrift", spacing: 0.5 }) } catch { has = false }
  if (has) {
    const m = k.doc.state.objects.get("k")!.mesh!
    for (const [, f] of m.edges()) assert.equal(f.length, 2, "letra abierta")
    // El frente de la E: el palo y los tres brazos, sin contar dos veces lo que se pisa y sin que falte ninguno
    let front = 0
    for (let f = 0; f < m.nf; f++) if (m.regionOf(f) === "top") front += m.faceArea(f)
    assert.ok(Math.abs(m.volume() - front * 0.05) < 1e-6 && front > 0.02, `el frente mide ${front} m² y el volumen es ${m.volume()}`)
  }
  make(k, { op: "mesh.text", name: "h", text: "HH", size: 0.2, depth: 0.05, spacing: 0.6 })
  const { min, max } = k.doc.state.objects.get("h")!.mesh!.bbox(); assert.ok(Math.abs(min[0] + max[0]) < 0.004, `va de ${min[0]} a ${max[0]}`)
  const cross: [number, number][][] = [[[0, 0], [1, 0], [1, 1], [0, 1]], [[0.5, 0.25], [2, 0.25], [2, 0.75], [0.5, 0.75]]]
  // En los dos sentidos: muchas fuentes van al revés
  for (const l of [cross, cross.map((r) => r.toReversed())]) { const one = meltLoops(l); assert.equal(one.length, 1, "dos trazos que se pisan son uno"); near(Math.abs(area2(one[0])), 1.5, 1e-6) }
  const apart: [number, number][][] = [[[0, 0], [1, 0], [1, 1], [0, 1]], [[2, 0], [3, 0], [3, 1], [2, 1]]]; assert.equal(meltLoops(apart), apart, "los sueltos, tal cual")
})

test("secciones punto a punto: si una trae dos puntos iguales, se dice cuál y qué pasa; las demás no avisan", () => {
  const A = [[-0.9, -1], [0, -1], [0.9, -1], [1, -0.9], [1, 0], [1, 0.9], [0.9, 1], [0, 1], [-0.9, 1], [-1, 0.9], [-1, 0], [-1, -0.9]], told = (last: unknown, segments = 12): string => {
    const r = fresh().do({ ops: [{ op: "mesh.loft", name: "x", segments, steps: 1, sections: [{ outline: A, at: 0 }, { outline: A, at: 1 }, { outline: last, at: 2 }] }] })
    assert.ok(r.ok, JSON.stringify(r.error))
    return `${(r as any).warnings ?? ""}`
  }
  assert.match(told(A.map((p, i) => (i === 4 ? A[3] : p))), /sections\[2\]: los puntos 3 y 4 son el mismo.*se queda en 11/)
  assert.equal(told(A.map((p, i) => (i === 4 ? [1, -0.9 + 1e-5] : p))), "")
  assert.equal(told({ circle: 1 }, 48), "", "sin pedirlo punto a punto, da igual")
})

test("en una fórmula se pueden nombrar cuentas y tablas: da lo mismo que escribirlo todo junto, y lo mal puesto se explica", () => {
  const k = fresh(), go = (...ops: object[]) => k.do({ ops } as any) as any, P = (id: string): number[] => [...k.doc.state.objects.get(id)!.mesh!.P]
  const bar = (name: string) => ({ op: "mesh.cylinder", name, radius: 0.02, height: 0.2, segments: 16, rings: 20 }), turn = (name: string, to: string[], more?: object) => ({ op: "mesh.deform", target: name, kind: "formula", to, with: more })
  assert.ok(go(bar("largo"), turn("largo", ["x * (1 + 0.3 * sin(20 * (z + hypot(x, y))))", "y * (1 + 0.3 * sin(20 * (z + hypot(x, y))))", "z"])).ok)
  const r = go(bar("corto"), turn("corto", ["x * k", "y * k", "z"], { m: 0.3, d: "hypot(x, y)", k: "1 + m * sin(20 * (z + d))" }))
  assert.ok(r.ok, JSON.stringify(r.error))
  assert.deepEqual(P("corto"), P("largo"))
  // Una tabla: a mitad de camino, la mitad; fuera, el del extremo
  const mid = P("corto").length && go(bar("perfil"), turn("perfil", ["x * ancho(z) / 0.02", "y * ancho(z) / 0.02", "z"], { ancho: [[-0.05, 0.01], [0.05, 0.03]] }))
  assert.ok(mid.ok, JSON.stringify(mid.error))
  const m = k.doc.state.objects.get("perfil")!.mesh!
  let seen = 0
  for (let i = 0; i < m.nv; i++) { const [x, y, z] = m.vert(i), wide = Math.hypot(x, y); if (wide < 1e-6) continue; seen++; near(wide, 0.01 + 0.02 * Math.min(1, Math.max(0, (z + 0.05) / 0.1)), 1e-9, `a ${z}`) }
  assert.ok(seen > 300, `${seen}`)
  // Como modificador, igual, y al guardar y abrir también: son datos
  assert.ok(go(bar("vivo"), { op: "modifier.add", target: "vivo", type: "deform", kind: "formula", to: ["x * k", "y * k", "z"], with: { m: 0.3, d: "hypot(x, y)", k: "1 + m * sin(20 * (z + d))" } }).ok)
  assert.deepEqual([...evaluatedMesh(k.doc.state.objects.get("vivo")!).P], P("corto"))
  for (const [more, path, says] of [[{ a: "b + 1", b: 2 }, undefined, /"b"/], [{ t: [[0, 1], [0, 2]] }, "with.t", /menor a mayor/], [{ t: [[0, 1]] }, "with.t", /dos puntos/], [{ q: "sqrt(-1 - x * x)" }, "with.q", /no da un número/], [{ x: "y" }, "with", /ya es una variable/], [{ q: true }, "with.q", /fórmula o una tabla/], [{ PI: [[0, 1], [1, 2]] }, "with", /otra cosa/], [{ t: [[0, 1], [1, 2]], q: "x * t" }, "with.q", /se usan como funciones: t\(z\)/]] as const) {
    const { error } = go(turn("largo", ["x", "y", "z"], more))
    if (path) assert.equal(error.path, path)
    assert.match(error.message, says)
  }
})

test("las UV que siguen las filas: de lado a lado y de punta a punta, sin saltos en la costura y saliendo en el GLB", async () => {
  const k = fresh(), make = (op: object) => { const r = k.do({ ops: [{ op: "mesh.build", ...op }] } as any) as any; assert.ok(r.ok, JSON.stringify(r.error)); const o = k.doc.state.objects.get(r.results[0].id)!; return { mesh: o.mesh!, uv: o.uv!.data } }
  const n = 12, ring = (z: number, r = 1, way = 1) => Array.from({ length: n }, (_, i) => [r * Math.cos((way * 2 * Math.PI * i) / n), r * Math.sin((way * 2 * Math.PI * i) / n), z])
  // Por cada esquina: V es la altura y U el ángulo, y ninguna cara cruza la costura al revés
  for (const way of [1, -1]) {
    const { mesh, uv } = make({ name: `tubo${way}`, rows: [ring(0, 1, way), ring(1, 1, way), ring(2, 1, way)], loop: true, uv: [2, 3] })
    for (let f = 0; f < mesh.nf; f++) {
      const us: number[] = []
      for (let c = mesh.FO[f]; c < mesh.FO[f + 1]; c++) {
        const [x, y, z] = mesh.vert(mesh.FV[c]), turn = ((((way * Math.atan2(y, x)) / (2 * Math.PI)) % 1) + 1) % 1, u = uv[c * 2] / 2
        assert.ok(Math.abs(uv[c * 2 + 1] - (z / 2) * 3) < 1e-6, `V a la altura ${z}: ${uv[c * 2 + 1]}`)
        assert.ok(Math.min(Math.abs(u - turn), Math.abs(u - turn - 1)) < 1e-6, `U a ${turn} vueltas: ${u}`)
        us.push(u)
      }
      assert.ok(Math.max(...us) - Math.min(...us) < 1.01 / n, "la última cara llega a 1, no vuelve a 0")
    }
  }
  // Una punta: la U del vértice común es la de en medio de cada cara. Un aro que se cierra a lo largo, V entera
  const cone = make({ name: "cono", rows: [ring(0), Array.from({ length: n }, () => [0, 0, 1])], loop: true, uv: true }), tips = Array.from({ length: cone.mesh.FV.length }, (_, c) => c).filter((c) => cone.mesh.vert(cone.mesh.FV[c])[2] === 1).map((c) => cone.uv[c * 2])
  assert.deepEqual(tips.map((u) => Math.round(u * 24)).sort((a, b) => a - b), Array.from({ length: n }, (_, i) => 2 * i + 1))
  const hoop = make({ name: "aro", rows: Array.from({ length: 8 }, (_, i) => Array.from({ length: 6 }, (_, j) => { const a = (2 * Math.PI * i) / 8, b = (2 * Math.PI * j) / 6, r = 2 + 0.3 * Math.cos(b); return [r * Math.cos(a), r * Math.sin(a), 0.3 * Math.sin(b)] })), loop: true, ring: true, uv: true })
  assert.ok(Math.max(...hoop.uv) === 1 && Math.min(...hoop.uv) === 0)
  // En el archivo van las mismas, con la V del revés, que es como la cuenta glTF
  k.do({ ops: [{ op: "object.delete", target: ["tubo1", "tubo-1", "aro"] }] } as any)
  const out = (await k.io({ action: "export", file: "cono.glb", uv: true } as any)) as any, glb = readFileSync(out.file), json = JSON.parse(glb.subarray(20, 20 + glb.readUInt32LE(12)).toString()), at = json.accessors[json.meshes[0].primitives[0].attributes.TEXCOORD_0]
  const view = json.bufferViews[at.bufferView], start = 28 + glb.readUInt32LE(12) + (view.byteOffset ?? 0) + (at.byteOffset ?? 0), pairs = Array.from({ length: at.count }, (_, i) => [0, 4].map((d) => Math.round(24 * glb.readFloatLE(start + i * (view.byteStride ?? 8) + d))))
  assert.equal(at.componentType, 5126)
  assert.deepEqual([...new Set(pairs.filter(([, v]) => v === 0).map(([u]) => u))].sort((x, y) => x - y), Array.from({ length: n }, (_, i) => 2 * i + 1), "la punta, arriba")
  assert.deepEqual([...new Set(pairs.filter(([, v]) => v === 24).map(([u]) => u))].sort((x, y) => x - y), Array.from({ length: n + 1 }, (_, i) => 2 * i), "la base, de 0 a 1")
  const bad = k.do({ ops: [{ op: "mesh.build", rows: [[[0, 0, 0], [1, 0, 0]], [[0, 1, 0], [1, 1, 0]]], uv: [0, 1] }] } as any) as any
  assert.ok(!bad.ok && bad.error.path.endsWith("uv"))
})

test("una malla escrita punto a punto: por filas o con sus caras, mirando hacia fuera, y lo que no cuadra se dice", () => {
  const k = fresh(), go = (op: object) => k.do({ ops: [{ op: "mesh.build", ...op }] } as any) as any, made = (op: object) => { const r = go(op); assert.ok(r.ok, JSON.stringify(r.error)); return { ...r.results[0], warnings: `${r.warnings ?? ""}`, mesh: k.doc.state.objects.get(r.results[0].id)!.mesh! } }
  // Un tubo de n lados: su volumen es el del prisma, también si las filas van en el otro sentido
  const n = 24, circle = (z: number, way = 1) => Array.from({ length: n }, (_, i) => [Math.cos((way * 2 * Math.PI * i) / n), Math.sin((way * 2 * Math.PI * i) / n), z]), area = (n / 2) * Math.sin((2 * Math.PI) / n)
  for (const way of [1, -1]) {
    const t = made({ name: "tubo", rows: [0, 1, 2].map((z) => circle(z, way)), loop: true, caps: true })
    near(t.mesh.volume(), 2 * area, 1e-9, `hacia ${way}`)
    assert.deepEqual([t.closed, !!t.turned, t.faces, [...t.regions].sort()], [true, way < 0, 2 * n + 2, ["end", "side", "start"]])
    assert.equal(t.warnings, "")
  }
  const ring = made({ name: "aro", loop: true, ring: true, rows: Array.from({ length: 40 }, (_, i) => circle(0).map(([x, z]) => { const a = (2 * Math.PI * i) / 40, r = 3 + 0.5 * x; return [r * Math.cos(a), r * Math.sin(a), 0.5 * z] })) })
  assert.equal(ring.closed, true)
  assert.ok(ring.mesh.volume() > 0)
  const sheet = made({ name: "placa", rows: [[[0, 0, 0], [1, 0, 0]], [[0, 1, 0], [1, 1, 0]]], at: [0, 0, 2] })
  assert.deepEqual([sheet.closed, sheet.faces, sheet.center], [false, 1, [0.5, 0.5, 2]])
  near(sheet.mesh.faceNormals()[2], 1, 1e-12, "mira hacia arriba")
  const top = { points: [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0], [0.5, 0.5, 0.8]], regions: { base: [0] } }, faces = [[3, 2, 1, 0], [0, 1, 4], [1, 2, 4], [2, 3, 4], [3, 0, 4]], pyramid = made({ ...top, name: "piramide", faces })
  near(pyramid.mesh.volume(), 0.8 / 3, 1e-12)
  assert.equal(pyramid.mesh.regionOf(0), "base")
  // Una cara al revés se gira sola; y un cubo suelto del revés no arrastra al que está bien
  const odd = made({ ...top, faces: faces.map((f, i) => (i === 2 ? [...f].reverse() : f)) })
  near(odd.mesh.volume(), 0.8 / 3, 1e-12)
  assert.match(odd.turned, /^1 caras/)
  const cube = (c: number, s: number) => [0, 1, 2, 3, 4, 5, 6, 7].map((i) => [c + (i & 1 ? s : 0), i & 2 ? s : 0, i & 4 ? s : 0]), side = [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]], shifted = (rev: boolean) => side.map((f) => (rev ? f.toReversed() : f).map((v) => v + 8))
  near(made({ points: [...cube(0, 1), ...cube(5, 3)], faces: [...side, ...shifted(true)] }).mesh.volume(), 28, 1e-9)
  // Un hueco dentro de un bloque sí mira hacia dentro
  const hollow = made({ points: [...cube(0, 3), ...cube(0, 1).map((q) => q.map((v) => v + 1))], faces: [...side, ...shifted(true)] })
  assert.deepEqual([hollow.turned, Math.round(hollow.mesh.volume() * 1e9) / 1e9], [undefined, 26])
  // Una esfera por filas, con los polos en un punto: cerrada, y vale para booleanas
  for (const way of [1, -1]) {
    const ball = made({ name: `bola${way}`, loop: true, caps: true, rows: Array.from({ length: 13 }, (_, i) => Array.from({ length: 24 }, (_, j) => { const a = (Math.PI * i) / 12, b = (way * 2 * Math.PI * j) / 24; return [Math.sin(a) * Math.cos(b), Math.sin(a) * Math.sin(b), Math.cos(a)] })) })
    assert.deepEqual([ball.closed, ball.verts, ball.faces, ball.regions], [true, 11 * 24 + 2, 12 * 24, ["side"]])
    assert.ok(ball.mesh.volume() > 3.9)
    const cut = k.do({ ops: [{ op: "mesh.box", name: `cubo${way}`, size: [1, 1, 3] }, { op: "mesh.boolean", target: `bola${way}`, tool: `cubo${way}`, mode: "difference" }] } as any) as any
    assert.ok(cut.ok, JSON.stringify(cut.error))
  }
  assert.match(made({ name: "mobius", rows: Array.from({ length: 24 }, (_, i) => { const a = (2 * Math.PI * i) / 24, q = (w: number) => { const r = 2 + w * Math.cos(a / 2); return [r * Math.cos(a), r * Math.sin(a), w * Math.sin(a / 2)] }; return [q(-0.4), q(0.4)] }).concat([[[1.6 + 0.8, 0, 0], [1.6, 0, 0]]]), }).warnings, /^$/, "cortada, no se cierra: tiene dos caras")
  assert.match(made({ ...top, faces: [...faces, [0, 2, 4]] }).warnings, /más de dos caras/)
  for (const [op, path] of [[{}, "rows"], [{ rows: [[[0, 0, 0], [1, 0, 0]], [[0, 1, 0]]] }, "rows[1]"], [{ rows: [[[0, 0, 0], [1, 0]], [[0, 1, 0], [1, 1, 0]]] }, "rows[0][1]"], [{ ...top, faces: [[0, 1, 9]] }, "faces[0]"], [{ ...top, faces: [[0, 1, 1]] }, "faces[0]"], [{ ...top, faces, regions: { x: [7] } }, "regions.x"], [{ rows: [circle(0), circle(1)], caps: true }, "caps"], [{ ...top, faces, loop: true }, "loop"]] as const)
    assert.equal(go(op).error?.path, path, JSON.stringify(op).slice(0, 80))
  // Lo mismo, con una malla que ya existe: se ve en la salud y mesh.repair lo arregla; mesh.flip gira solo las que se le digan
  assert.ok((k.do({ ops: [{ op: "mesh.box", name: "roto", size: [1, 1, 1] }, { op: "mesh.flip", target: "roto", faces: ["top", "left"] }] } as any) as any).ok)
  assert.match(`${(k.ask({ what: "health", object: "roto" }) as any).health.roto.problems}`, /6 aristas.*mesh\.repair|7 aristas.*mesh\.repair/)
  assert.ok((k.do({ ops: [{ op: "mesh.repair", target: "roto" }] } as any) as any).results[0].flipped)
  near(k.doc.state.objects.get("roto")!.mesh!.volume(), 1, 1e-12)
  assert.equal((k.ask({ what: "health", object: "roto" }) as any).health.roto.ok, true)
  assert.match((k.do({ ops: [{ op: "mesh.from_pydata", points: [] }] } as any) as any).error.message + JSON.stringify((k.do({ ops: [{ op: "mesh.from_pydata", points: [] }] } as any) as any).error), /mesh\.build/)
})

test("una silueta con muchos agujeros se tapa entera, también si van en fila, se tocan de lado o se pisan", () => {
  const square = (x: number, y: number, w = 1): string => `M${x} ${y}h${w}v${w}h${-w}z`, grid = (n: number): string => square(0, 0, 2 * n + 1) + Array.from({ length: n * n }, (_, i) => square(2 * (i % n) + 1, 2 * Math.floor(i / n) + 1)).join("")
  for (const n of [1, 2, 3, 5, 8, 14]) {
    const k = fresh()
    make(k, { op: "mesh.shape", name: "reja", outline: { draw: grid(n) }, depth: 0.5 })
    const m = mesh(k, "reja"), area = (2 * n + 1) ** 2 - n * n
    assert.equal(open(m), 0, `${n} × ${n}`)
    near(m.volume(), area / 2, 1e-6, `${n} × ${n}`)
    // Ni una cara que sea una raya, aunque haya tantos puntos en línea
    assert.ok(Math.min(...m.faceAreas()) > 1e-6, `${n} × ${n}`)
  }
  // Redondos y mal alineados, contra la cuenta exacta
  const [r] = readOutline({ rect: [12, 9], holes: Array.from({ length: 24 }, (_, i) => ({ circle: 0.3 + (i % 5) * 0.09, segments: 5 + (i % 7), at: [-4.8 + (i % 6) * 1.9 + (i % 3) * 0.1, -3 + Math.floor(i / 6) * 2], rotate: i * 13 })) }), t = triangulateRegion(r), pts = [...r.outer, ...r.holes.flat()]
  assert.equal(t.length / 3, pts.length + 2 * r.holes.length - 2)
  near(Array.from({ length: t.length / 3 }, (_, i) => area2([pts[t[i * 3]], pts[t[i * 3 + 1]], pts[t[i * 3 + 2]]])).reduce((s, a) => { assert.ok(a > 0); return s + a }, 0), area2(r.outer) + r.holes.reduce((s, h) => s + area2(h), 0), 1e-9)
  // Los que tocan el borde o a otro justo en una punta: ni caras sin superficie ni aristas de cuatro caras
  for (const draw of [`M0 0H10V10H0Z M2 2h3v3h-3z M5 5h3v3h-3z`, "M0 0H10V10H0Z M0 0L4 2L2 4Z", "M0 0H10V5V10H0Z M10 5L6 7V3Z M6 3L2 4V2Z"]) {
    const k = fresh()
    make(k, { op: "mesh.shape", name: "p", outline: { draw }, depth: 1 })
    const h = (k.ask({ what: "health", object: "p" }) as any).health.p
    assert.ok(h.ok && h.closed, `${draw}: ${JSON.stringify(h)}`)
  }
  // Una isla que toca por fuera en una punta no es un agujero
  assert.deepEqual(nest([[[0, 0], [10, 0], [10, 10], [0, 10]], [[10, 10], [12, 11], [11, 12]]]).map((r) => r.holes.length), [0, 0])
  // Dos agujeros que se pisan son uno
  const k = fresh()
  make(k, { op: "mesh.shape", name: "dos", outline: { rect: [10, 10], holes: [{ rect: [4, 4] }, { rect: [4, 4], at: [2, 2] }] }, depth: 1 })
  assert.equal(open(mesh(k, "dos")), 0)
  near(mesh(k, "dos").volume(), 100 - 28, 1e-6)
})

test("un miembro de barro con el camino tembloroso avisa de la grieta que va a salir, y uno liso o un codo no", () => {
  const k = fresh(), arco = (n: number, tiembla: number): number[][] => Array.from({ length: n }, (_, i) => { const a = (i / (n - 1)) * 2.8, R = 0.4 + (i % 2 ? tiembla : -tiembla); return [R * Math.cos(a), 0, R * Math.sin(a)] })
  const haz = (path: number[][], radius: number): string => { const r = k.do({ ops: [{ op: "clay.create", name: "luna", resolution: 40, parts: [{ name: "arco", shape: "limb", path, radius }] }] }); assert.ok(r.ok, JSON.stringify(r.error)); return JSON.stringify(r.warnings ?? []) }
  assert.match(haz(arco(30, 0.003), 0.2), /arco.*su camino se tuerce.*grieta/)
  assert.doesNotMatch(haz(arco(30, 0), 0.2), /grieta/)
  // Con pocos puntos, la curva pasa suave por ellos; y un dedo doblado es un dedo
  assert.doesNotMatch(haz(arco(7, 0.003), 0.2), /grieta/)
  assert.doesNotMatch(haz([[0, 0, 0], [0, 0, 0.05], [0, 0.04, 0.07], [0, 0.05, 0.03], [0, 0.04, 0.01]], 0.009), /grieta/)
})
