// Suelos con detalle de cerca (mesh.ground), lo pintado en los vértices (mesh.mark y la máscara `mark`) y las copias en una sola malla (object.scatter con `join`).

import { after, test } from "node:test"
import assert from "./asegura.ts"
import type { Kulture } from "../src/engine.ts"
import { objectTexture } from "../src/tex/prepare.ts"
import { SURF, SURF_SIZE } from "../src/tex/types.ts"
import { crewOf } from "../src/side/pool.ts"
import { closeGpu, gpuUnavailableReason, openGpu } from "../src/gpu/device.ts"
import { readImage } from "../src/io/image.ts"
import { fresh, ok, put } from "./ayuda.ts"

const go = (k: Kulture, ...ops: any[]) => ok(k.do({ ops }))
const meshOf = (k: Kulture, id: string) => k.doc.state.objects.get(id)!.mesh!
/** Una zanja a lo largo de y: llano, pared de 30 cm, fondo y otra pared. 2 × 2 m, cada 2 cm. */
const N = 101
const ditch = Array.from({ length: N }, () => Array.from({ length: N }, (_, i) => { const x = Math.abs(i * 0.02 - 1); return x < 0.2 ? -0.3 : x < 0.24 ? -0.3 + ((x - 0.2) / 0.04) * 0.3 : 0 }))
const bare = { op: "mesh.ground", name: "suelo", heights: { cell: 0.02, from: [-1, -1], rows: ditch }, path: [[0, -1], [0, 1]], finest: 0.02, coarsest: 0.1, near: 0.3, spread: 0.3 }
/** Cuántas caras tiene cada arista. */
function sides(m: ReturnType<typeof meshOf>): Map<number, number> {
  const count = new Map<number, number>()
  for (const [, on] of m.edges()) count.set(on.length, (count.get(on.length) ?? 0) + 1)
  return count
}

test("un terreno cierra: sin rendijas entre parches de distinta finura y, con `depth`, un sólido", () => {
  const k = fresh()
  go(k, bare, { ...bare, name: "macizo", depth: 0.5 })
  const open = meshOf(k, "suelo"), closed = meshOf(k, "macizo"), rim = sides(open)
  assert.deepEqual([...rim.keys()].sort(), [1, 2], "solo el borde está suelto")
  // El borde suelto es el perímetro, y nada de dentro
  let length = 0
  for (const [key, on] of open.edges()) if (on.length === 1) { const [a, b] = open.edgeFromKey(key); length += Math.hypot(open.P[a * 3] - open.P[b * 3], open.P[a * 3 + 1] - open.P[b * 3 + 1]) }
  assert.ok(Math.abs(length - 8) < 1e-6, `perímetro ${length}`)
  assert.deepEqual([...sides(closed).keys()], [2], "cerrado")
  // Las normales, hacia arriba, y el volumen, el de la caja menos la zanja
  assert.ok(open.faceNormals().every((v, i) => i % 3 !== 2 || v > 0), "ninguna cara del revés")
  const box = closed.bbox(), low = box.min[2], air = 0.3 * 0.4 * 2 + 0.04 * 0.3 * 2
  assert.ok(Math.abs(closed.volume() - (4 * (0 - low) - air)) < 0.02, `volumen ${closed.volume()}`)
  assert.ok(Math.abs(low - (-0.3 - 0.5)) < 0.02, `fondo a ${low}`)
})

test("los triángulos son pequeños junto a la línea y sobre las paredes, y grandes lejos", () => {
  const k = fresh()
  go(k, bare)
  const m = meshOf(k, "suelo"), near: number[] = [], far: number[] = []
  let tall = 0
  for (const [key] of m.edges()) {
    const [a, b] = m.edgeFromKey(key)
    const l = Math.hypot(m.P[a * 3] - m.P[b * 3], m.P[a * 3 + 1] - m.P[b * 3 + 1], m.P[a * 3 + 2] - m.P[b * 3 + 2]), x = Math.abs(m.P[a * 3])
    if (x < 0.15) near.push(l)
    else if (x > 0.9) far.push(l)
    if (x > 0.18 && x < 0.26) tall = Math.max(tall, Math.abs(m.P[a * 3 + 2] - m.P[b * 3 + 2]))
  }
  const mean = (l: number[]) => l.reduce((s, v) => s + v, 0) / l.length
  assert.ok(mean(near) < 0.03 && mean(far) > 2 * mean(near), `${mean(near)} y ${mean(far)}`)
  // La pared baja 30 cm en 4: en planta le tocarían dos triángulos
  assert.ok(tall < 0.06, `un triángulo baja ${tall} m de pared`)
})

test("`detail` afina otro camino sin tocar lo que hay entre los dos", () => {
  const k = fresh(), flat = Array.from({ length: 41 }, () => new Array(41).fill(0)), side = (id: string, x: number, y: number): number => {
    const m = meshOf(k, id), l: number[] = []
    for (const [key] of m.edges()) { const [a, b] = m.edgeFromKey(key); if (Math.hypot(m.P[a * 3] - x, m.P[a * 3 + 1] - y) < 0.4) l.push(Math.hypot(m.P[a * 3] - m.P[b * 3], m.P[a * 3 + 1] - m.P[b * 3 + 1])) }
    return l.reduce((s, v) => s + v, 0) / l.length
  }
  const base = { op: "mesh.ground", heights: { cell: 0.25, rows: flat }, path: [[1, 1], [1, 9]], finest: 0.03, near: 0.2, spread: 0.4, coarsest: 0.4 }
  go(k, { ...base, name: "sin" }, { ...base, name: "con", detail: [{ path: [[9, 1], [9, 9]], size: 0.06 }] })
  assert.ok(side("sin", 9, 5) > 0.25, `${side("sin", 9, 5)}`)
  assert.ok(side("con", 9, 5) < 0.12 && side("con", 9, 5) > 0.05, `${side("con", 9, 5)}`)
  assert.ok(Math.abs(side("con", 5, 5) - side("sin", 5, 5)) < 0.05 && Math.abs(side("con", 1, 5) - side("sin", 1, 5)) < 0.005)
  assert.deepEqual([...sides(meshOf(k, "con")).keys()].sort(), [1, 2])
})

test("`finer` pone encima un mapa más fino, y una marca puede ser un dibujo", () => {
  const k = fresh(), rows = Array.from({ length: 21 }, (_, j) => Array.from({ length: 21 }, () => j * 0.02)), n = 41
  // Un tronco de cono de 6 cm de radio y 2 de alto en (1, 1), con celdas de 5 mm sobre un mapa de 10 cm
  const cone = Array.from({ length: n }, (_, j) => Array.from({ length: n }, (_, i) => 0.02 * Math.max(0, Math.min(1, (0.06 - Math.hypot(i * 0.005 - 0.1, j * 0.005 - 0.1)) / 0.01)))), ring = cone.map((r) => r.map((v) => (v > 0.019 ? 1 : 0)))
  const base = { op: "mesh.ground", path: [[1, 1]], finest: 0.006, near: 0.2, spread: 0.3 }, heights = { cell: 0.1, rows }, map = { cell: 0.005, from: [0.9, 0.9] }
  go(k, { ...base, name: "liso", heights }, { ...base, name: "dibujado", heights: { ...heights, finer: [{ ...map, rows: cone }] }, marks: { anillo: [{ kind: "map", map: { ...map, rows: ring }, weight: 0.8 }] } })
  const m = meshOf(k, "dibujado"), w = k.doc.state.objects.get("dibujado")!.marks!.of.anillo
  let top = 0, off = 0, on = 1
  for (let v = 0; v < m.nv; v++) {
    const r = Math.hypot(m.P[v * 3] - 1, m.P[v * 3 + 1] - 1), up = m.P[v * 3 + 2] - m.P[v * 3 + 1] * 0.2
    if (r < 0.04) top = Math.max(top, Math.abs(up - 0.02)), on = Math.min(on, w[v])
    if (r > 0.075 && r < 0.6) off = Math.max(off, Math.abs(up), w[v])
  }
  assert.ok(top < 1e-4 && off < 1e-4 && Math.abs(on - 0.8) < 1e-3, `${top} ${off} ${on}`)
  assert.ok(m.nf > meshOf(k, "liso").nf, "la pared nueva lleva sus triángulos")
  // `fray` deshace los contornos de fuera, pero no mueve lo dibujado ni lo que tiene debajo
  const wide = { ...map, cell: 0.02, from: [0.6, 0.6], rows: Array.from({ length: n }, (_, j) => Array.from({ length: n }, (_, i) => (Math.hypot(i - 20, j - 20) < 3.5 ? 0.02 : 0))) }, step = rows.map((r) => r.map((v, i) => v + (i > 10 ? 0.2 : 0)))
  go(k, { ...base, name: "quieto", heights: { cell: 0.1, rows: step, finer: [wide] } }, { ...base, name: "deshecho", heights: { cell: 0.1, rows: step, finer: [wide] }, fray: [{ size: 0.15, by: 0.03 }] })
  const P = meshOf(k, "quieto").P, Q = meshOf(k, "deshecho").P, near: number[] = [], far: number[] = []
  assert.equal(P.length, Q.length)
  for (let v = 0; v < P.length; v += 3) { const out = Math.max(Math.abs(P[v] - 1), Math.abs(P[v + 1] - 1)); if (out < 0.29) near.push(Math.abs(P[v + 2] - Q[v + 2])); else if (out > 0.45) far.push(Math.abs(P[v + 2] - Q[v + 2])) }
  assert.ok(Math.max(...near) < 1e-6 && Math.max(...far) > 0.01, `${Math.max(...near)} ${Math.max(...far)}`)
  assert.throws(() => go(k, { ...base, name: "mal", heights, marks: { a: [{ kind: "map", weight: 1 }] } }), /map/)
})

test("al unir objetos, cada pieza conserva sus marcas", () => {
  const k = fresh(), rows = Array.from({ length: 9 }, () => new Array(9).fill(0)), one = { op: "mesh.ground", heights: { cell: 0.1, rows }, finest: 0.1, coarsest: 0.1 }
  go(k, { ...one, name: "a", marks: { hielo: [{ weight: 0.25 }] } }, { ...one, name: "b", at: [2, 0, 0], marks: { hielo: [{ weight: 0.75 }], tono: [{ weight: 0.5 }] } }, { op: "mesh.box", name: "c", at: [4, 0, 0] })
  const of = (id: string, mark: string): Float32Array => k.doc.state.objects.get(id)!.marks!.of[mark], a = [...of("a", "hielo")], b = [...of("b", "hielo")]
  go(k, { op: "object.join", target: ["a", "b", "c"], name: "todo" })
  const m = meshOf(k, "todo"), hielo = [...of("todo", "hielo")], tono = [...of("todo", "tono")], c = m.nv - a.length - b.length
  assert.equal(k.doc.state.objects.get("todo")!.marks!.FV, m.FV)
  assert.deepEqual(hielo, [...a, ...b, ...new Array(c).fill(0)])
  assert.ok(tono.slice(0, a.length).every((v) => v === 0) && Math.abs(tono[a.length] - 0.5) < 0.01, `${tono[0]} ${tono[a.length]}`)
})

test("el relieve actúa donde se dice, y sale igual con un hilo que con varios", () => {
  const busy = {
    ...bare, finest: 0.01, fray: [{ size: 0.2, by: 0.01 }],
    relief: [{ kind: "lumps", size: 0.1, height: 0.01, where: { tilt: [40, 20] } }, { kind: "noise", size: 0.05, stretch: 6, along: "z", height: 0.02, where: { slope: [50, 70] } }, { kind: "shells", size: 0.2, height: 0.01 }, { kind: "chips", size: 0.05, height: 0.005 }, { kind: "crumbs", size: 0.04, height: 0.01 }, { kind: "pits", size: 0.04, height: -0.01 }, { kind: "ridges", size: 0.2, height: 0.004, cover: 0.1 }],
    marks: { hondo: [{ weight: 1, where: { hollow: [0.05, 0.15] } }], manchas: [{ kind: "noise", size: 0.2, weight: 1 }] },
  }
  try {
    const both = [1, 4].map((n) => { crewOf(n); const k = fresh(); go(k, busy); return k.doc.state.objects.get("suelo")! })
    assert.deepEqual(both[0].mesh!.P, both[1].mesh!.P)
    assert.deepEqual(both[0].mesh!.FV, both[1].mesh!.FV)
    assert.deepEqual(both[0].marks!.of, both[1].marks!.of)
  } finally { crewOf(4) }
  // Solo en las paredes: el llano y el fondo no se mueven
  const k = fresh()
  go(k, { ...bare, relief: [{ kind: "noise", size: 0.05, height: 0.05, where: { slope: [60, 75] } }] })
  const m = meshOf(k, "suelo"), P = m.P
  let moved = 0
  for (let v = 0; v < m.nv; v++) {
    const x = Math.abs(P[v * 3]), z = P[v * 3 + 2]
    if (x < 0.1) assert.ok(Math.abs(z + 0.3) < 1e-6, `el fondo, a ${z}`)
    else if (x > 0.4) assert.ok(Math.abs(z) < 1e-6, `el llano, a ${z}`)
    else if (x > 0.21 && x < 0.23 && Math.abs(z - (-0.3 + ((x - 0.2) / 0.04) * 0.3)) > 0.02) moved++
  }
  assert.ok(moved > 20, `en la pared se mueven ${moved}`)
})

test("`crisp` aviva un canto blando sin mover lo que sube ni lo llano, y `at` actúa solo en sus sitios", () => {
  const soft = Array.from({ length: 81 }, () => Array.from({ length: 81 }, (_, i) => { const t = Math.max(0, Math.min(1, (i * 0.02 - 0.7) / 0.2)); return 0.3 * t * t * (3 - 2 * t) + 0.004 * Math.sin(i * 0.4) })), wide = (crisp: number): number => {
    const k = fresh()
    go(k, { op: "mesh.ground", name: "escalon", heights: { cell: 0.02, rows: soft }, finest: 0.01, coarsest: 0.01, crisp })
    const { P } = meshOf(k, "escalon"), on = [0.06, 0.24].map((z) => { let best = Infinity, x = 0; for (let v = 0; v < P.length; v += 3) if (Math.abs(P[v + 1] - 0.8) < 0.02 && Math.abs(P[v + 2] - z) < best) (best = Math.abs(P[v + 2] - z)), (x = P[v]); return x })
    const box = meshOf(k, "escalon").bbox()
    assert.ok(box.max[2] < 0.33 && box.min[2] > -0.03, `${box.min[2]} a ${box.max[2]}`)
    return on[1] - on[0]
  }
  const before = wide(0), after = wide(0.2)
  assert.ok(before > 0.07 && after < 0.6 * before, `de ${before} a ${after}`)
  const k = fresh(), flat = Array.from({ length: 21 }, () => new Array(21).fill(0))
  go(k, { op: "mesh.ground", name: "s", heights: { cell: 0.05, rows: flat }, finest: 0.02, coarsest: 0.02, marks: { hielo: [{ weight: 1, where: { at: [[0.25, 0.25, 0.1], [0.7, 0.7, 0.2]] } }] } })
  const o = k.doc.state.objects.get("s")!, { P } = o.mesh!, H = o.marks!.of.hielo
  for (let v = 0; v < H.length; v++) {
    const a = Math.hypot(P[v * 3] - 0.25, P[v * 3 + 1] - 0.25), b = Math.hypot(P[v * 3] - 0.7, P[v * 3 + 1] - 0.7)
    if (a > 0.1 && b > 0.2) assert.equal(H[v], 0)
    if (a < 0.02 || b < 0.04) assert.ok(H[v] > 0.85, `${H[v]}`)
  }
})

test("`fray` deshace los contornos sin llenar de bultos una ladera lisa", () => {
  const k = fresh(), hill = Array.from({ length: 81 }, (_, j) => Array.from({ length: 81 }, () => j * 0.025 * 0.6))
  go(k, { op: "mesh.ground", name: "ladera", heights: { cell: 0.025, rows: hill }, finest: 0.02, coarsest: 0.02, fray: [{ size: 0.1, by: 0.02 }] })
  const { P } = meshOf(k, "ladera")
  for (let v = 0; v < P.length; v += 3) if (P[v] > 0.7 && P[v] < 1.3 && P[v + 1] > 0.7 && P[v + 1] < 1.3) assert.ok(Math.abs(P[v + 2] - 0.6 * P[v + 1]) < 0.0015, `a ${P[v + 2] - 0.6 * P[v + 1]}`)
})

test("una pisada hunde el suelo lo pedido, en su sitio y hacia donde apunta, y con crampones deja sus agujeros", () => {
  const flat = Array.from({ length: 51 }, () => new Array(51).fill(0)), dip = (prints: object[]) => {
    const k = fresh()
    go(k, { op: "mesh.ground", name: "llano", heights: { cell: 0.02, from: [-0.5, -0.5], rows: flat }, finest: 0.005, coarsest: 0.005, prints })
    const { P } = meshOf(k, "llano"), at = (x: number, y: number) => { let best = Infinity, z = 0; for (let v = 0; v < P.length; v += 3) { const d = (P[v] - x) ** 2 + (P[v + 1] - y) ** 2; if (d < best) (best = d), (z = P[v + 2]) } return z }
    return { at, low: P.reduce((m, v, i) => (i % 3 === 2 ? Math.min(m, v) : m), 0) }
  }
  const up = dip([{ at: [0, 0], depth: 0.04 }]), side = dip([{ at: [0, 0], depth: 0.04, turn: 90 }]), iron = dip([{ at: [0, 0], depth: 0.04, spikes: true }])
  assert.ok(up.at(0, 0) < -0.03 && up.at(0, 0) > -0.05, `centro ${up.at(0, 0)}`)
  assert.ok(up.at(0, 0.12) < -0.03 && Math.abs(up.at(0.12, 0)) < 0.02, "a lo largo de y")
  assert.ok(side.at(0.12, 0) < -0.03 && Math.abs(side.at(0, 0.12)) < 0.02, "girada, a lo largo de x")
  assert.ok(Math.abs(up.at(0.4, 0.4)) < 1e-9)
  assert.ok(iron.low < up.low - 0.01, `${iron.low} y ${up.low}`)
})

test("lo pintado en los vértices se lee en los materiales, y sigue ahí al mover, partir materiales, guardar y abrir", () => {
  const k = fresh(), color = (id: string, x: number): number => {
    const o = k.doc.state.objects.get(id)!, t = objectTexture(k.doc.state, o), out = new Float64Array(SURF_SIZE), { P, corner } = t.tri
    // El triángulo que cae en (x, 0.013), y el punto dentro de él
    for (let i = 0; i < corner.length; i += 3) {
      const [a, b, c] = [0, 1, 2].map((q) => [P[corner[i + q] * 3], P[corner[i + q] * 3 + 1]]), y = 0.013, d = (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1])
      const u = ((x - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (y - a[1])) / d, v = ((b[0] - a[0]) * (y - a[1]) - (x - a[0]) * (b[1] - a[1])) / d
      if (u < 0 || v < 0 || u + v > 1) continue
      t.surface(0, [x, y, 0], [0, 0, 1], i / 3, 0, out)
      return out[SURF.R]
    }
    return NaN
  }
  go(k,
    { op: "material.create", name: "m", color: "#000000", layers: [{ name: "a", set: { color: "#ffffff" }, mask: { mark: "rampa" } }] },
    { op: "mesh.plane", name: "plano", size: [1, 1], material: "m" }, { op: "mesh.refine", target: "plano", size: 0.06 },
    { op: "mesh.mark", target: "plano", mark: "otro", mask: 0.5 }, { op: "mesh.mark", target: "plano", mark: "rampa", mask: { gradient: { axis: "x" } } })
  for (const x of [-0.4, -0.13, 0.02, 0.37]) assert.ok(Math.abs(color("plano", x) - (x + 0.5)) < 0.006, `en ${x}: ${color("plano", x)}`)
  assert.deepEqual(Object.keys(k.doc.state.objects.get("plano")!.marks!.of), ["otro", "rampa"])
  // Volver a pintar el mismo canal no añade otro
  go(k, { op: "mesh.mark", target: "plano", mark: "otro", mask: 0 })
  assert.deepEqual(Object.keys(k.doc.state.objects.get("plano")!.marks!.of), ["otro", "rampa"])
  go(k, { op: "object.transform", target: "plano", move: [0, 0, 1] })
  ok(k.io({ action: "save", file: "pintado" }))
  ok(k.io({ action: "new", force: true }))
  ok(k.io({ action: "open", file: "pintado.kulture.json" }))
  assert.ok(Math.abs(color("plano", 0.37) - 0.87) < 0.006, "al abrirlo")
  // Un canal que no está se avisa, y vale 0
  go(k, { op: "layer.update", material: "m", layer: "a", mask: { mark: "nada" } })
  const t = objectTexture(k.doc.state, k.doc.state.objects.get("plano")!)
  assert.ok(t.prep.warnings.some((w) => w.includes("nada")), t.prep.warnings.join())
  assert.equal(color("plano", 0.37), 0)
})

test("object.scatter con `join`: una sola malla con todas las copias y sus materiales", () => {
  const k = fresh()
  go(k,
    { op: "material.create", name: "rojo", color: "#ff0000" }, { op: "material.create", name: "azul", color: "#0000ff" },
    { op: "mesh.plane", name: "suelo", size: [2, 2] }, { op: "mesh.box", name: "a", size: 0.02, material: "rojo" }, { op: "mesh.box", name: "b", size: 0.02, material: "azul" })
  const r: any = go(k, { op: "object.scatter", source: ["a", "b"], on: "suelo", count: 300, scale: [1, 1], join: true, name: "migas" }), o = k.doc.state.objects.get("migas")!
  assert.equal(o.mesh!.nf, 1800)
  assert.ok(Math.abs(o.mesh!.volume() - 300 * 0.02 ** 3) < 1e-9, `${o.mesh!.volume()}`)
  assert.deepEqual([...o.materials].sort(), ["azul", "rojo"])
  const box = o.mesh!.bbox()
  assert.ok(Math.abs(box.min[2]) < 1e-9 && box.max[0] < 1.02, "apoyadas en el suelo")
  assert.equal(k.doc.state.objects.size, 4, JSON.stringify(r))
})

test("object.scatter encuentra una zona diminuta en una malla enorme", () => {
  const k = fresh(), flat = Array.from({ length: 41 }, () => new Array(41).fill(0))
  go(k, { op: "mesh.ground", name: "campo", heights: { cell: 1, rows: flat }, path: [[20, 20]], finest: 0.05, near: 1, spread: 1, coarsest: 0.6, marks: { aqui: [{ weight: 1, where: { at: [[20, 20, 0.5]] } }] } }, { op: "mesh.box", name: "a", size: 0.02 })
  const r: any = go(k, { op: "object.scatter", source: "a", on: "campo", count: 200, mask: { mark: "aqui" }, join: true, name: "copias" }), b = meshOf(k, "copias").bbox()
  assert.equal(meshOf(k, "copias").nf, 1200, JSON.stringify(r))
  assert.ok(b.min[0] > 19.4 && b.max[0] < 20.6 && b.min[1] > 19.4 && b.max[1] < 20.6, `${b.min} ${b.max}`)
})

test("mesh.ground: los fallos se explican", () => {
  const k = fresh(), bad = (more: object): string => { const r: any = k.do({ ops: [{ ...bare, ...more }] }); assert.equal(r.ok, false, JSON.stringify(more)); return `${r.error.message} ${r.error.hint ?? ""}` }
  assert.match(bad({ relief: [{ kind: "lumpz", size: 0.1, height: 0.1 }] }), /lumpz.*lumps/s)
  assert.match(bad({ relief: [{ size: 0.1, height: 0.1, where: { slop: [1, 2] } }] }), /slop.*slope/s)
  assert.match(bad({ relief: [{ size: 0.1 }] }), /height/)
  assert.match(bad({ marks: { hielo: [{ where: {} }] } }), /weight/)
  assert.match(bad({ heights: { cell: 0.1, rows: [[0, 1], [0]] } }), /igual de largas/)
  assert.match(bad({ heights: { cell: 0.1, columns: 7, file: "no-esta.r32" } }), /no-esta/)
  assert.match(bad({ finest: 0.0005, near: 5 }), /millones/)
  put(k, "h.r32", new Uint8Array(new Float32Array([0, 0, 0, 1, 1, 1]).buffer))
  assert.match(bad({ heights: { cell: 1, columns: 4, file: "h.r32" } }), /filas enteras/)
  ok(k.do({ ops: [{ op: "mesh.ground", name: "de-archivo", heights: { cell: 1, columns: 3, file: "h.r32" }, finest: 0.1 }] }))
  assert.ok(Math.abs(meshOf(k, "de-archivo").bbox().max[2] - 1) < 1e-9)
})

const gpu = await openGpu()
after(() => closeGpu())
test("GPU: lo pintado sale en la tarjeta como en el procesador, también en un objeto reflejado", { skip: gpu ? false : `sin tarjeta gráfica: ${gpuUnavailableReason()}` }, async () => {
  const shots: Float32Array[] = []
  for (const device of ["cpu", "gpu"]) {
    const k = fresh()
    go(k,
      { op: "material.create", name: "m", color: "#000000", roughness: 1, layers: [{ name: "a", set: { emissive: "#ffffff", emissiveStrength: 1 }, mask: { mark: "dibujo" } }] },
      { op: "mesh.plane", name: "p", size: [1, 1], at: [-0.55, 0, 0], material: "m" }, { op: "mesh.refine", target: "p", size: 0.09 },
      { op: "mesh.mark", target: "p", mark: "dibujo", mask: { and: [{ gradient: { axis: "x" } }, { noise: { size: 0.3 } }] } }, { op: "object.duplicate", target: "p", name: "q", mirror: "x" },
      { op: "scene.environment", preset: "color", top: "#000000", horizon: "#000000", bottom: "#000000" }, { op: "camera.create", name: "c", at: [0, 0, 3], lookAt: [0, 0.001, 0], lens: 45 })
    const r: any = await k.render({ camera: "c", width: 96, aspect: "3:2", samples: 16, device, denoise: false, tone: "neutral", exposure: 0, wait: true })
    assert.equal(r.ok, true, JSON.stringify(r.error))
    const { data, channels } = readImage(r.png) as any
    shots.push(Float32Array.from({ length: 96 * 64 }, (_, i) => data[i * channels] / 255))
  }
  const [a, b] = shots, off = a.reduce((s, v, i) => s + Math.abs(v - b[i]), 0) / a.length
  assert.ok(Math.max(...a) > 0.4, "se ve algo")
  assert.ok(off < 0.01, `se apartan ${off}`)
  // Y el reflejado es el reflejo
  const twin = b.reduce((s, v, i) => s + Math.abs(v - b[Math.floor(i / 96) * 96 + 95 - (i % 96)]), 0) / b.length
  assert.ok(twin < 0.015, `el reflejado se aparta ${twin}`)
})
