// Desplegar a mano: que lo que se puede tumbar no se estire nada, que lo cerrado se abra, que lo difícil se parta, que nada se pise, y que la
// foto, la vista y el archivo usen lo desplegado.

import { after, test } from "node:test"
import assert from "./asegura.ts"
import { Solver, rowsOf } from "../src/math/sparse.ts"
import { mkdirSync, mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Kulture } from "../src/engine.ts"
import type { Obj } from "../src/core/doc.ts"
import { selectEdges } from "../src/mesh/select.ts"
import { islandsOf } from "../src/mesh/uv.ts"
import { type PolyMesh, triangulateFace } from "../src/mesh/mesh.ts"
import { unwrap } from "../src/mesh/unwrap.ts"
import { v3 } from "../src/math/vec.ts"
import { readImage } from "../src/io/image.ts"
import { objectTexture } from "../src/tex/prepare.ts"
import { SURF_SIZE } from "../src/tex/types.ts"
import { trianglesOf } from "../src/mesh/mesh.ts"
import { nameOf, paint, quarters } from "./ayuda.ts"

const engines: Kulture[] = [], root = mkdtempSync(join(tmpdir(), "kulture-"))
mkdirSync(join(root, "proyectos"), { recursive: true })
const fresh = (): any => { const k = new Kulture(root); engines.push(k); return k }
after(async () => { for (const k of engines) await k.close() })
const go = (k: any, ...ops: object[]): any => { const r = k.do({ ops }); assert.ok(r.ok, JSON.stringify(r.error)); return r }
const obj = (k: any, id: string): Obj & { mesh: PolyMesh } => k.doc.state.objects.get(id)
const corner = (m: PolyMesh, f: number, v: number): number => { for (let c = m.FO[f]; c < m.FO[f + 1]; c++) if (m.FV[c] === v) return c; return -1 }
/** Cuánto mide cada arista en el plano, respecto a lo que mide de verdad: la menor y la mayor proporción. */
function ratios(m: PolyMesh, uv: ArrayLike<number>, metres: number): [number, number] {
  let lo = Infinity, hi = 0
  for (let f = 0; f < m.nf; f++) { const v = m.face(f); v.forEach((a, i) => { const b = v[(i + 1) % v.length], c = corner(m, f, a) * 2, d = corner(m, f, b) * 2, k = (Math.hypot(uv[c] - uv[d], uv[c + 1] - uv[d + 1]) * metres) / v3.dist(m.vert(a), m.vert(b)); lo = Math.min(lo, k); hi = Math.max(hi, k) }) }
  return [lo, hi]
}
/** Las casillas de una rejilla que pisan dos trozos distintos, y las que pisa alguno. */
function overlap(m: PolyMesh, uv: ArrayLike<number>, N = 256): { both: number; any: number; out: number } {
  const who = islandsOf(m, uv), grid = new Int32Array(N * N).fill(-1)
  let both = 0, any = 0, out = 0
  for (let i = 0; i < uv.length; i++) if (uv[i] < -1e-6 || uv[i] > 1 + 1e-6) out++
  for (let f = 0; f < m.nf; f++) {
    const T: number[] = []
    triangulateFace(m, f, T)
    for (let t = 0; t < T.length; t += 3) {
      const [a, b, c] = [T[t], T[t + 1], T[t + 2]].map((v) => { const k = corner(m, f, v) * 2; return [uv[k] * N, uv[k + 1] * N] }), det = (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1])
      if (Math.abs(det) < 1e-9) continue
      for (let y = Math.floor(Math.min(a[1], b[1], c[1])); y <= Math.max(a[1], b[1], c[1]); y++) for (let x = Math.floor(Math.min(a[0], b[0], c[0])); x <= Math.max(a[0], b[0], c[0]); x++) {
        const px = x + 0.5 - a[0], py = y + 0.5 - a[1], u = (px * (c[1] - a[1]) - (c[0] - a[0]) * py) / det, v = ((b[0] - a[0]) * py - px * (b[1] - a[1])) / det
        if (u < 0 || v < 0 || u + v > 1) continue
        const o = y * N + x
        if (grid[o] < 0) (grid[o] = who[f]), any++
        else if (grid[o] !== who[f]) both++
      }
    }
  }
  return { both, any, out }
}

test("lo que se puede tumbar sale exacto: un cubo, una lata y un cono, cada arista con su medida y sin pisarse", () => {
  const k = fresh()
  go(k, { op: "mesh.box", name: "cubo", size: [1, 2, 0.5] }, { op: "mesh.cylinder", name: "lata", radius: 0.3, height: 1, segments: 32 }, { op: "mesh.cylinder", name: "cono", radius: 0.4, radiusTop: 0.1, height: 0.6, segments: 24 })
  for (const [id, islands, opened] of [["cubo", 6, undefined], ["lata", 3, 1], ["cono", 3, 1]] as const) {
    const r = go(k, { op: "uv.unwrap", target: id }).results[0], o = obj(k, id), [lo, hi] = ratios(o.mesh, o.uv!.data, r.square)
    assert.deepEqual([r.islands, r.opened], [islands, opened], id)
    assert.ok(lo > 0.998 && hi < 1.002, `${id}: aristas de ${lo} a ${hi}`)
    const { both, any, out } = overlap(o.mesh, o.uv!.data)
    assert.ok(both === 0 && out === 0 && any > 0.4 * 256 * 256, `${id}: se pisan ${both}, fuera ${out}, ocupa ${any}`)
  }
})

test("una bola o una rosquilla se abren y se parten hasta quedar bien; sin partir, avisa; y las costuras que se piden mandan", () => {
  const k = fresh()
  go(k, { op: "mesh.sphere", name: "bola", radius: 0.5, segments: 32, rings: 24 }, { op: "mesh.torus", name: "aro", radius: 0.5, tube: 0.15 })
  for (const id of ["bola", "aro"]) {
    const whole = go(k, { op: "uv.unwrap", target: id, stretch: 0 }), one = whole.results[0]
    assert.deepEqual([one.islands, one.opened], [1, 1], `${id} de una pieza`)
    if (id === "bola") assert.match(`${whole.warnings}`, /le faltan costuras/)
    const r = go(k, { op: "uv.unwrap", target: id }).results[0], o = obj(k, id)
    assert.ok(r.islands > 1 && r.stretch.mean < 1.15 && r.stretch.mean < one.stretch.mean, `${id}: ${JSON.stringify(r)}`)
    assert.equal(overlap(o.mesh, o.uv!.data).both, 0)
  }
  const ring = obj(k, "aro").mesh, even = unwrap(ring, new Set())
  assert.ok(even.stretch.mean < 1.3 && even.stretch.worst < 1.5, `los tamaños se igualan: ${JSON.stringify(even.stretch)}`)
  // Por el ecuador: dos mitades iguales
  const half = go(k, { op: "uv.unwrap", target: "bola", stretch: 0, seams: { where: "abs(m.z) < 0.001" } }).results[0], ids = islandsOf(obj(k, "bola").mesh, obj(k, "bola").uv!.data)
  assert.equal(half.islands, 2)
  assert.equal(ids.filter((x) => x === ids[0]).length, obj(k, "bola").mesh.nf / 2)
})

test("nada queda del revés en una malla orgánica, y solo se tocan las caras que se piden", () => {
  const k = fresh()
  go(k, { op: "clay.create", name: "bicho", resolution: 40, blend: 0.05, parts: [{ name: "a", shape: "sphere", at: [0, 0, 0.5], radius: 0.3 }, { name: "b", shape: "capsule", from: [0, 0, 0.5], to: [0.7, 0, 0.9], radius: 0.1 }, { name: "c", shape: "capsule", from: [0, 0, 0.5], to: [-0.6, 0.2, 0.1], radius: 0.12 }] })
  assert.equal(k.do({ ops: [{ op: "uv.unwrap", target: "bicho" }] }).error.code, "clay_locked")
  go(k, { op: "clay.bake", target: "bicho" })
  const m = obj(k, "bicho").mesh, r = unwrap(m, selectEdges(m, { sharp: 40 }), { limit: 1.15 })
  assert.equal(r.flipped, 0)
  assert.ok(r.stretch.mean < 1.12 && r.stretch.worst < 2, JSON.stringify(r.stretch))
  assert.equal(overlap(m, r.uv).both, 0)
  // De una pieza se estira, pero sin romperse: ni un triángulo del revés
  const whole = unwrap(m, new Set())
  assert.ok(whole.islands === 1 && whole.flipped === 0 && whole.stretch.mean < 1.35 && whole.stretch.worst < 2, JSON.stringify(whole.stretch))
  go(k, { op: "mesh.box", name: "caja", size: 1 }, { op: "uv.unwrap", target: "caja" })
  const was = obj(k, "caja").uv!.data
  go(k, { op: "uv.unwrap", target: "caja", faces: "front" })
  const lone = obj(k, "caja")
  for (let f = 0; f < 6; f++) { const c = lone.mesh.FO[f] * 2, same = was.slice(c, c + 8).every((v, i) => v === lone.uv!.data[c + i]); assert.equal(same, lone.mesh.regionOf(f) !== "front", lone.mesh.regionOf(f)) }
  go(k, { op: "uv.unwrap", target: "caja" })
  const top = go(k, { op: "uv.project", target: "caja", from: "top", faces: "top" }).results[0], c = obj(k, "caja")
  assert.equal(top.square, 1)
  for (let f = 0; f < c.mesh.nf; f++) for (let i = c.mesh.FO[f] * 2; i < c.mesh.FO[f + 1] * 2; i++) if (c.mesh.regionOf(f) !== "top") assert.equal(c.uv!.data[i], was[i])
})

test("proyectar: de frente la imagen sale derecha, y alrededor de una lata no hay ninguna cara que dé la vuelta entera", () => {
  const k = fresh()
  go(k, { op: "mesh.box", name: "cuadro", size: [2, 0.1, 1] }, { op: "uv.project", target: "cuadro", from: "front", faces: "front", fill: true })
  const o = obj(k, "cuadro"), f = Array.from({ length: 6 }, (_, i) => i).find((i) => o.mesh.regionOf(i) === "front")!
  for (let c = o.mesh.FO[f]; c < o.mesh.FO[f + 1]; c++) { const [x, , z] = o.mesh.vert(o.mesh.FV[c]); assert.ok(Math.abs(o.uv!.data[c * 2] - (x > 0 ? 1 : 0)) < 1e-6 && Math.abs(o.uv!.data[c * 2 + 1] - (z > 0 ? 1 : 0)) < 1e-6, "la izquierda de quien mira, a la izquierda; y arriba, arriba") }
  go(k, { op: "mesh.cylinder", name: "lata", radius: 0.5, height: 1, segments: 24 }, { op: "uv.project", target: "lata", from: "cylinder", faces: "side", fill: true })
  const l = obj(k, "lata")
  for (let i = 0; i < l.mesh.nf; i++) { if (l.mesh.regionOf(i) !== "side") continue; const u = Array.from({ length: 4 }, (_, j) => l.uv!.data[(l.mesh.FO[i] + j) * 2]); assert.ok(Math.abs(Math.max(...u) - Math.min(...u) - 1 / 24) < 1e-6, `una cara mide ${Math.max(...u) - Math.min(...u)}`) }
  go(k, { op: "mesh.sphere", name: "globo", radius: 0.5, segments: 16, rings: 8 }, { op: "uv.project", target: "globo", from: "sphere", fill: true })
  const g = obj(k, "globo")
  for (let i = 0; i < g.mesh.nf; i++) { const u = Array.from({ length: g.mesh.FO[i + 1] - g.mesh.FO[i] }, (_, j) => g.uv!.data[(g.mesh.FO[i] + j) * 2]); assert.ok(Math.max(...u) - Math.min(...u) < 0.08, `${u}`) }
  assert.match(k.do({ ops: [{ op: "uv.project", target: "cuadro", from: "top", faces: "front" }] }).error.message, /de canto/)
  assert.match(k.do({ ops: [{ op: "uv.project", target: "cuadro", from: "arriba" }] }).error.hint, /top/)
})

test("la foto con project: uv va donde se ha puesto: entera en la portada, y en el recuadro que se le da a cada cara", () => {
  const k = fresh()
  paint(k, "cuartos.png", 64, 64, quarters)
  go(k, { op: "mesh.box", name: "libro", size: [2, 0.1, 1] }, { op: "material.create", name: "m", photo: { file: "cuartos.png", project: "uv", size: 1 } }, { op: "material.assign", target: "libro", material: "m" }, { op: "uv.project", target: "libro", from: "front", fill: true, faces: "front" }, { op: "uv.project", target: "libro", from: "back", fill: true, faces: "back" }, { op: "uv.transform", target: "libro", faces: "back", fit: [0.5, 0.5, 1, 1], keep: false })
  const o = obj(k, "libro"), T = trianglesOf(o.mesh), tex = objectTexture(k.doc.state, o)
  const at = (region: string, x: number, z: number): string => {
    // El triángulo de esa cara que cubre el punto
    const y = region === "front" ? -0.05 : 0.05
    for (let t = 0; t < T.triFace.length; t++) {
      if (o.mesh.regionOf(T.triFace[t]) !== region) continue
      const [a, b, c] = [0, 1, 2].map((i) => o.mesh.vert(T.triVert[t * 3 + i])), side = (p: number[], q: number[]): number => (q[0] - p[0]) * (z - p[2]) - (q[2] - p[2]) * (x - p[0]), s = [side(a, b), side(b, c), side(c, a)]
      if (!s.every((v) => v >= 0) && !s.every((v) => v <= 0)) continue
      const out = new Float64Array(SURF_SIZE)
      tex.surface(0, [x, y, z], [0, region === "front" ? -1 : 1, 0], t, 0, out)
      return nameOf(out)
    }
    return "nada"
  }, mid = (o.mesh.bbox().min[2] + o.mesh.bbox().max[2]) / 2
  assert.deepEqual([at("front", -0.5, mid - 0.2), at("front", 0.5, mid - 0.2), at("front", -0.5, mid + 0.2), at("front", 0.5, mid + 0.2)], ["azul", "amarillo", "rojo", "verde"])
  // La de atrás solo ve el cuarto de arriba a la derecha
  assert.deepEqual([at("back", -0.5, mid - 0.2), at("back", 0.5, mid - 0.2), at("back", -0.5, mid + 0.2), at("back", 0.5, mid + 0.2)], ["verde", "verde", "verde", "verde"])
})

test("mover, girar y encajar lo desplegado; sin nada desplegado, se dice", () => {
  const k = fresh()
  go(k, { op: "mesh.box", name: "libro", size: [0.2, 0.03, 0.3] })
  assert.equal(k.do({ ops: [{ op: "uv.transform", target: "libro", rotate: 90 }] }).error.code, "no_effect")
  go(k, { op: "uv.unwrap", target: "libro" })
  assert.deepEqual(go(k, { op: "uv.transform", target: "libro", faces: "front", fit: [0, 0.5, 0.5, 1], keep: false }).results[0].box, [0, 0.5, 0.5, 1])
  const kept = go(k, { op: "uv.transform", target: "libro", faces: "front", fit: [0, 0, 1, 1] }).results[0].box
  assert.deepEqual(kept, [0, 0, 1, 1])
  const wide = go(k, { op: "uv.transform", target: "libro", faces: "front", scale: [1, 0.5] }, { op: "uv.transform", target: "libro", faces: "front", rotate: 90 }, { op: "uv.transform", target: "libro", faces: "front", move: [0.1, 0] }).results.map((r: any) => r.box)
  assert.deepEqual(wide, [[0, 0.25, 1, 0.75], [0.25, 0, 0.75, 1], [0.35, 0, 0.85, 1]])
  assert.match(k.do({ ops: [{ op: "uv.transform", target: "libro", fit: [1, 0, 0, 1] }] }).error.message, /izquierda, abajo/)
})

test("un trozo es lo que comparte una arista entera, no solo una esquina", () => {
  const k = fresh()
  go(k, { op: "mesh.plane", name: "hoja", size: [2, 1], segments: [2, 1] })
  const m = obj(k, "hoja").mesh, uv = new Float32Array(m.FV.length * 2)
  assert.equal(m.nf, 2)
  m.FV.forEach((v, c) => { uv[c * 2] = m.P[v * 3]; uv[c * 2 + 1] = m.P[v * 3 + 1] })
  assert.equal(new Set(islandsOf(m, uv)).size, 1)
  // La segunda cara, girada sobre una de las dos esquinas comunes: se tocan en un punto
  const pin = m.face(0).find((v) => m.face(1).includes(v))!, [px, py] = m.vert(pin)
  for (let c = m.FO[1]; c < m.FO[2]; c++) { const [x, y] = m.vert(m.FV[c]); uv[c * 2] = px - (y - py); uv[c * 2 + 1] = py + (x - px) }
  assert.equal(new Set(islandsOf(m, uv)).size, 2)
})

test("se ve con look, y va en el archivo: quien abra el GLB tiene las mismas UV", async () => {
  const k = fresh()
  go(k, { op: "mesh.box", name: "caja", size: 1 }, { op: "mesh.cylinder", name: "lata", radius: 0.3, height: 1, segments: 16 }, { op: "uv.unwrap", target: "lata" })
  assert.throws(() => k.look({ mode: "uv", focus: "caja" }), /no tiene UV/)
  go(k, { op: "uv.unwrap", target: "caja" })
  const r = k.look({ mode: "uv", focus: "caja", size: 256 }), img = readImage(r.png), at = (u: number, v: number): number[] => { const o = (Math.floor((1 - v) * img.height) * img.width + Math.floor(u * img.width)) * 3; return Array.from(img.data.subarray(o, o + 3)) }
  assert.equal(img.width, 256)
  // En medio de cada cara, un color; y no el rojo de lo que está del revés
  const o = obj(k, "caja"), tints = new Set<string>()
  for (let f = 0; f < 6; f++) { const c = [0, 1, 2, 3].map((i) => (o.mesh.FO[f] + i) * 2), p = at(c.reduce((s, i) => s + o.uv!.data[i] / 4, 0), c.reduce((s, i) => s + o.uv!.data[i + 1] / 4, 0)); assert.ok(Math.max(...p) - Math.min(...p) > 20 && !(p[0] > 180 && p[1] < 60), `${p}`); tints.add(p.join()) }
  assert.equal(tints.size, 6)
  // La lata es lisa por el costado: donde se abre, el mismo vértice va dos veces
  const pairs = (m: PolyMesh, uv: ArrayLike<number>): string[] => { const z = m.bbox().min[2]; return [...new Set(Array.from(m.FV, (v, c) => `${m.vert(v).map((x, i) => Math.round((i === 2 ? x - z : x) * 1e3) + 0).join()} ${Math.round(uv[c * 2] * 1e3)} ${Math.round(uv[c * 2 + 1] * 1e3)}`))].sort() }
  for (const id of ["caja", "lata"]) {
    assert.ok((await k.io({ action: "export", file: `${id}.glb`, objects: [id] })).ok)
    const b = fresh(), want = obj(k, id)
    go(b, { op: "object.import", file: `${id}.glb` })
    const back = [...b.doc.state.objects.values()].find((x: any) => x.mesh) as any
    assert.deepEqual(pairs(back.mesh, back.uv.data), pairs(want.mesh, want.uv!.data), id)
  }
})

/** Cuántos puntos de una rejilla caen dentro de más de un triángulo. */
function pisados(m: PolyMesh, uv: ArrayLike<number>, side = 700): number {
  const seen = new Uint8Array(side * side); let twice = 0
  for (let f = 0; f < m.nf; f++) { const out: number[] = []; triangulateFace(m, f, out); for (let t = 0; t < out.length; t += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => { const i = corner(m, f, out[t + k]); return [uv[i * 2] * side, uv[i * 2 + 1] * side] }), all = (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1])
    for (let y = Math.floor(Math.min(a[1], b[1], c[1])); y <= Math.max(a[1], b[1], c[1]); y++) for (let x = Math.floor(Math.min(a[0], b[0], c[0])); x <= Math.max(a[0], b[0], c[0]); x++) {
      const px = x + 0.5, py = y + 0.5, u = ((b[0] - px) * (c[1] - py) - (c[0] - px) * (b[1] - py)) / all, v = ((c[0] - px) * (a[1] - py) - (a[0] - px) * (c[1] - py)) / all
      if (u > 1e-6 && v > 1e-6 && u + v < 1 - 1e-6 && seen[y * side + x]++) twice++
    }
  } }
  return twice
}
test("lo que se tumba sin estirarse pero cayendo encima de sí mismo se separa: una rampa de caracol", () => {
  // Dos vueltas y media: plana casi no se estira, y daría dos vueltas y media sobre el mismo aro
  const k = fresh(), rows = Array.from({ length: 101 }, (_, i) => { const a = (i / 100) * 5 * Math.PI; return [0.6, 0.8, 1].map((r) => [r * Math.cos(a), r * Math.sin(a), 0.02 * a]) })
  go(k, { op: "mesh.build", name: "rampa", rows }, { op: "uv.unwrap", target: "rampa" })
  const o = obj(k, "rampa"), uv = o.uv!.data
  assert.ok(pisados(o.mesh, uv) <= 6, `se pisan ${pisados(o.mesh, uv)} puntos`)
  // Tres vueltas a medias son tres trozos, no docenas
  assert.ok(new Set(islandsOf(o.mesh, uv)).size <= 4, `${new Set(islandsOf(o.mesh, uv)).size} trozos`)
  // Lo que ya no se pisaba sigue de una pieza
  go(k, { op: "mesh.plane", name: "tela", size: 1, segments: 12 }, { op: "uv.unwrap", target: "tela" })
  assert.equal(new Set(islandsOf(obj(k, "tela").mesh, obj(k, "tela").uv!.data)).size, 1)
})

test("un sistema de una malla se resuelve de una vez, exacto; y si no es positivo, se dice", () => {
  // Los tirones de una rejilla de 40 × 30 con pesos al azar, sujeta por una esquina, y un trozo suelto aparte
  const w = 40, n = 1200 + 3, I: number[] = [], J: number[] = [], V: number[] = [], b = new Float64Array(n), x = new Float64Array(n)
  let seed = 7
  const luck = (): number => (seed = (seed * 48271) % 2147483647) / 2147483647, pull = (i: number, j: number, k: number): void => void (I.push(i, j, i, j), J.push(i, j, j, i), V.push(k, k, -k, -k))
  for (let v = 0; v < 1200; v++) { if (v % w < w - 1) pull(v, v + 1, 0.01 + luck()); if (v + w < 1200) pull(v, v + w, 0.01 + 5 * luck()) }
  pull(1200, 1201, 2); pull(1201, 1202, 3)
  for (const v of [0, 1200]) I.push(v), J.push(v), V.push(1)
  const A = rowsOf(n, I, J, V), s = Solver.of(A)!
  for (let i = 0; i < n; i++) b[i] = luck() - 0.5
  s.solve(b, x)
  let off = 0
  for (let i = 0; i < n; i++) { let sum = -b[i]; for (let k = A.at[i]; k < A.at[i + 1]; k++) sum += A.val[k] * x[A.col[k]]; off = Math.max(off, Math.abs(sum)) }
  assert.ok(off < 1e-9, String(off))
  // Bien numerada se llena poco: por filas serían 36.000
  assert.ok(s.filled < 24000, String(s.filled))
  assert.equal(Solver.of(rowsOf(2, [0, 0, 1, 1], [0, 1, 0, 1], [1, 2, 2, 1])), null)
})

test("una bola hecha a mano, con los puntos de cada polo casi en el mismo sitio, no se dispara a kilómetros", () => {
  // Los triángulos de la punta no tienen ancho, o tienen una trillonésima: no dicen qué forma tienen, y tiraban de los demás o se escapaban
  const k = fresh(), ball = (n: number, w: number, eps: number, x: number, wob: number): object => {
    const points: number[][] = [], faces: number[][] = []
    for (let j = 0; j <= n; j++) for (let i = 0; i < w; i++) { const a = (i / w) * 2 * Math.PI, b = (j / n) * Math.PI, s = Math.max(Math.sin(b), eps) * (1 + wob * Math.sin(3 * a + 2 * b)); points.push([2.4 * s * Math.cos(a) + x, 2.9 * s * Math.sin(a) - 0.625 * x, 1.7 * Math.cos(b) * (1 + wob * Math.cos(4 * a) * Math.sin(b)) + 0.15 * x]) }
    for (let j = 0; j < n; j++) for (let i = 0; i < w; i++) faces.push([j * w + i, (j + 1) * w + i, (j + 1) * w + ((i + 1) % w), j * w + ((i + 1) % w)])
    return { points, faces }
  }
  for (const [n, w, eps, x, wob, how] of [[8, 16, 0, 0, 0, { angle: 60, stretch: 1.3 }], [15, 30, 1e-13, 40, 0, { angle: 60, stretch: 1.3 }], [15, 30, 1e-10, 0, 0, { angle: 80 }], [24, 48, 1e-8, 0, 0.15, { angle: 80 }]] as const) {
    const name = `bola-${n}-${eps}`, r = go(k, { op: "mesh.build", name, ...ball(n, w, eps, x, wob) }, { op: "uv.unwrap", target: name, ...how }).results[1]
    assert.ok(r.square < 20 && r.stretch.mean < 1.2, `${name}: ${JSON.stringify(r)}`)
  }
})
