// Colores pintados en los vértices: que se pinte lo que se pide, que se vea en todas partes, que aguante lo que se le haga a la malla y que viaje en los archivos.

import { after, test } from "node:test"
import assert from "./asegura.ts"
import { mkdirSync, mkdtempSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Kulture } from "../src/engine.ts"
import { type Obj, cornersOfSheet, evaluatedMesh } from "../src/core/doc.ts"
import { byCorner } from "../src/mesh/sheets.ts"
import { linearToHex, srgbToLinear } from "../src/tex/color.ts"
import { objectTexture } from "../src/tex/prepare.ts"
import { SURF, SURF_SIZE } from "../src/tex/types.ts"

const engines: Kulture[] = [], root = mkdtempSync(join(tmpdir(), "kulture-pinta-")), folder = join(root, "proyectos")
mkdirSync(folder, { recursive: true })
const fresh = (): any => { const k = new Kulture(root); engines.push(k); return k }
after(async () => { for (const k of engines) await k.close() })
const go = (k: any, ...ops: object[]): any => { const r = k.do({ ops }); assert.ok(r.ok, JSON.stringify(r.error)); return r }
const obj = (k: any, id: string): Obj => k.doc.state.objects.get(id)
/** Lo pintado en el vértice más cercano a un punto (en metros del objeto). */
const at = (o: Obj, p: number[], name = "color"): number[] => { const s = o.sheets!.of[name], m = o.mesh!, C = byCorner(s, m.FV); let best = Infinity, k = 0; for (let i = 0; i < m.FV.length; i++) { const v = m.FV[i] * 3, d = Math.hypot(m.P[v] - p[0], m.P[v + 1] - p[1], m.P[v + 2] - p[2]); if (d < best) (best = d), (k = i) } return Array.from(C.subarray(k * 4, k * 4 + 4)) }
const near = (a: number[], b: number[], tol: number, what = ""): void => assert.ok(a.every((v, i) => Math.abs(v - b[i]) <= tol), `${what} ${a.map((v) => v.toFixed(4))} y ${b.map((v) => v.toFixed(4))}`)
/** Un gris, como se ve. */
const seenGrey = ([v]: number[]): number => (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055)
/** El color que da el material en un vértice. */
function look(k: any, id: string, p: number[]): number[] {
  const o = obj(k, id), t = objectTexture(k.doc.state, o), { P, N, corner, triMaterial } = t.tri, out = new Float64Array(SURF_SIZE)
  let best = Infinity, c0 = 0
  for (let c = 0; c < corner.length; c++) { const u = corner[c] * 3, d = Math.hypot(P[u] - p[0], P[u + 1] - p[1], P[u + 2] - p[2]); if (d < best) (best = d), (c0 = c) }
  const u = corner[c0] * 3
  t.surface(triMaterial[(c0 / 3) | 0], [P[u], P[u + 1], P[u + 2]], [N[u], N[u + 1], N[u + 2]], (c0 / 3) | 0, 0, out)
  return [out[SURF.R], out[SURF.G], out[SURF.B], out[SURF.OPACITY]]
}
const L = srgbToLinear

test("pinta con máscara, con rampa, con fórmula y por caras, y se ve sin tocar el material", () => {
  const k = fresh()
  go(k, { op: "mesh.sphere", name: "bola", radius: 0.5, segments: 48, rings: 24 })
  const r = go(k, { op: "mesh.paint", target: "bola", color: "#ff0000", mask: { gradient: { from: 0, to: 0.5 } } }).results[0]
  assert.deepEqual([r.per, r.colors], ["vertex", "color"])
  near(at(obj(k, "bola"), [0, 0, 0.5]), [1, 0, 0, 1], 1e-6, "arriba, rojo")
  near(at(obj(k, "bola"), [0, 0, -0.5]), [1, 1, 1, 1], 1e-6, "abajo, blanco")
  near(at(obj(k, "bola"), [0.433, 0, 0.25]), [1, 0.5, 0.5, 1], 0.02, "a medias")
  // Sin material que llevar, uno para él; y se ve lo pintado
  assert.deepEqual(obj(k, "bola").materials, ["bola-pintado"])
  near(look(k, "bola", [0, 0, 0.5]), [1, 0, 0, 1], 2e-3)
  go(k, { op: "mesh.paint", target: "bola", formula: { r: "u", g: 0.5, b: "z > 0.001 ? 1 : 0" }, colors: "otro", show: false })
  near(at(obj(k, "bola"), [0.5, 0, 0], "otro"), [1, L(0.5), 0, 1], 1e-5)
  near(at(obj(k, "bola"), [0, 0, 0.5], "otro"), [L(0.5), L(0.5), 1, 1], 1e-5)
  // Una rampa recorre la máscara entera
  go(k, { op: "mesh.paint", target: "bola", color: ["#000000", "#00ff00", "#0000ff"], mask: { gradient: { axis: "x" } }, colors: "rampa" })
  near(at(obj(k, "bola"), [0, 0, 0.5], "rampa"), [0, 1, 0, 1], 1e-5)
  near(at(obj(k, "bola"), [-0.5, 0, 0], "rampa"), [0, 0, 0, 1], 1e-5)
  // Por caras, con canto vivo: un vértice de tres colores
  go(k, { op: "mesh.box", name: "cubo", size: 1 })
  assert.equal(go(k, { op: "mesh.paint", target: "cubo", color: "#ff0000", faces: "top" }).results[0].per, "corner")
  go(k, { op: "mesh.paint", target: "cubo", color: "#0000ff", faces: "front" })
  const o = obj(k, "cubo"), C = byCorner(o.sheets!.of.color, o.mesh!.FV), m = o.mesh!
  for (let f = 0; f < 6; f++) { const want = { top: [1, 0, 0, 1], front: [0, 0, 1, 1] }[m.regionOf(f)] ?? [1, 1, 1, 1]; for (let c = m.FO[f]; c < m.FO[f + 1]; c++) near(Array.from(C.subarray(c * 4, c * 4 + 4)), want, 1e-6, m.regionOf(f)) }
  // Y al azar, un color por cara de los que se dan
  go(k, { op: "mesh.paint", target: "cubo", each: "face", color: ["#ff0000", "#00ff00"], colors: "azar" })
  const seen = new Set(Array.from({ length: 6 }, (_, f) => Array.from(byCorner(obj(k, "cubo").sheets!.of.azar, m.FV).subarray(m.FO[f] * 4, m.FO[f] * 4 + 3)).join()))
  assert.ok(seen.size === 2 && [...seen].every((s) => ["1,0,0", "0,1,0"].includes(s)), `${[...seen]}`)
})

test("sobre un material que ya había, solo se ve donde se ha pintado, sin cerco; y las mezclas son las que dicen ser", () => {
  const k = fresh()
  go(k, { op: "material.create", name: "gris", color: "#808080" }, { op: "mesh.sphere", name: "a", radius: 0.5, segments: 64, rings: 32, material: "gris" }, { op: "mesh.sphere", name: "b", radius: 0.5, at: [2, 0, 0], material: "gris" })
  go(k, { op: "mesh.paint", target: "a", color: "#ff0000", mask: { facing: "+z", within: 30, soft: 5 } })
  near(look(k, "a", [0, 0, 0.5]), [1, 0, 0, 1], 2e-3, "pintado")
  near(look(k, "a", [0, 0, -0.5]), [L(128 / 255), L(128 / 255), L(128 / 255), 1], 2e-3, "sin pintar")
  // El otro lleva el mismo material y nada pintado: igual que estaba
  near(look(k, "b", [0, 0, 0.5]), [L(128 / 255), L(128 / 255), L(128 / 255), 1], 1e-6, "el otro")
  // Al lado de lo pintado, el color es el mismo aunque no tape: si fuera blanco se vería un cerco
  const o = obj(k, "a"), D = byCorner(o.sheets!.of.color, o.mesh!.FV), m = o.mesh!
  for (let f = 0; f < m.nf; f++) { const A = Array.from({ length: m.faceSize(f) }, (_, i) => D[(m.FO[f] + i) * 4 + 3]); if (Math.max(...A) > 0) for (let c = m.FO[f]; c < m.FO[f + 1]; c++) near([D[c * 4], D[c * 4 + 1]], [1, 0], 1e-6, "cerco") }
  const mix = (blend: string, color: string): number[] => { const q = fresh(); go(q, { op: "mesh.box", name: "x", size: 1 }, { op: "mesh.paint", target: "x", color: [0.5, 0.25, 0.75].map((v) => v) }, { op: "mesh.paint", target: "x", color, blend }); return at(obj(q, "x"), [0.5, 0.5, 0.5]) }
  const x = [L(0.5), L(0.25), L(0.75)], y = [L(0.8), L(0.4), L(0.2)], hex = "#cc6633"
  const base = mix("multiply", "#ffffff")
  near(base, [...x, 1], 0.003, "multiplicar por blanco no cambia nada")
  near(mix("multiply", hex), [...x.map((v, i) => v * y[i]), 1], 0.003)
  near(mix("add", hex), [...x.map((v, i) => v + y[i]), 1], 0.003)
  near(mix("screen", hex), [...x.map((v, i) => 1 - (1 - v) * (1 - y[i])), 1], 0.003)
  near(mix("lighten", hex), [...x.map((v, i) => Math.max(v, y[i])), 1], 0.003)
  near(mix("darken", hex), [...x.map((v, i) => Math.min(v, y[i])), 1], 0.003)
  assert.ok(mix("erase", hex)[3] === 0)
})

test("en una capa cualquiera: multiplicar, sumar, un canal como máscara y colores más claros que el blanco", () => {
  const k = fresh()
  go(k, { op: "mesh.box", name: "x", size: 1 }, { op: "mesh.paint", target: "x", formula: { r: 0.8, g: 0.4, b: 0.2 }, show: false })
  const c = [L(0.8), L(0.4), L(0.2)], base = [L(0x80 / 255), L(0x40 / 255), L(0xc0 / 255)]
  let n = 0
  const seen = (layer: object): number[] => { n++; go(k, { op: "material.create", name: `m${n}`, color: "#8040c0", layers: [layer] }, { op: "material.assign", target: "x", material: `m${n}` }); return look(k, "x", [0.5, 0.5, 0.5]) }
  near(seen({ name: "v", set: { color: { vertex: "color" } } }), [...c, 1], 2e-3)
  near(seen({ name: "v", set: { color: { vertex: "color" } }, amount: 0.25 }), [...c.map((v, i) => base[i] + (v - base[i]) * 0.25), 1], 2e-3)
  near(seen({ name: "v", set: { color: { vertex: "color" } }, blend: "multiply" }), [...c.map((v, i) => base[i] * v), 1], 2e-3)
  near(seen({ name: "v", set: { color: { vertex: "color" } }, blend: "multiply", mask: 0.5 }), [...c.map((v, i) => base[i] * (1 + (v - 1) * 0.5)), 1], 2e-3)
  near(seen({ name: "v", set: { color: { vertex: "color" } }, blend: "add" }), [...c.map((v, i) => base[i] + v), 1], 2e-3)
  near(seen({ name: "v", set: { color: "#ffffff" }, mask: { mark: "color.g" } }), [...base.map((v) => v + (1 - v) * L(0.4)), 1], 2e-3, "un canal, de máscara")
  // El que no lo lleva: la capa no hace nada, y se avisa
  const r = go(k, { op: "material.create", name: "n", color: "#8040c0", layers: [{ name: "v", set: { color: { vertex: "nada" } } }] }, { op: "material.assign", target: "x", material: "n" })
  assert.ok(r.warnings.some((w: string) => /no lleva pintado el color "nada"/.test(w)), `${r.warnings}`)
  near(look(k, "x", [0.5, 0.5, 0.5]), [...base, 1], 1e-6)
  assert.throws(() => { const e = k.do({ ops: [{ op: "layer.add", material: "n", set: { color: { vertice: "color" } } }] }); if (!e.ok) throw Object.assign(new Error(e.error.message), e.error) }, /se pide por su nombre|no va aquí/)
})

test("retocar: girar el tono no cambia la luz, y girarlo entero lo deja igual; niveles, contraste, invertir y difuminar", () => {
  const k = fresh(), Y = (c: number[]): number => 0.2126 * srgb(c[0]) + 0.7152 * srgb(c[1]) + 0.0722 * srgb(c[2]), srgb = (v: number): number => (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055)
  go(k, { op: "mesh.sphere", name: "x", radius: 0.5, segments: 32, rings: 16 }, { op: "mesh.paint", target: "x", color: "#9c6b52" })
  const was = at(obj(k, "x"), [0, 0, 0.5])
  go(k, { op: "mesh.paint", target: "x", adjust: { hue: 40 } })
  const now = at(obj(k, "x"), [0, 0, 0.5])
  assert.ok(Math.abs(Y(now) - Y(was)) < 0.01 && Math.abs(now[0] - was[0]) > 0.02, `${Y(was)} ${Y(now)}`)
  go(k, { op: "mesh.paint", target: "x", adjust: { hue: 320 } })
  near(at(obj(k, "x"), [0, 0, 0.5]), was, 1e-4, "vuelta entera")
  go(k, { op: "mesh.paint", target: "x", adjust: { invert: true } }, { op: "mesh.paint", target: "x", adjust: { invert: true } })
  near(at(obj(k, "x"), [0, 0, 0.5]), was, 1e-4, "invertir dos veces")
  go(k, { op: "mesh.paint", target: "x", adjust: { saturation: 0 } })
  const gray = at(obj(k, "x"), [0, 0, 0.5])
  assert.ok(Math.abs(gray[0] - gray[1]) < 1e-5 && Math.abs(gray[1] - gray[2]) < 1e-5)
  go(k, { op: "mesh.paint", target: "x", color: "#000000" }, { op: "mesh.paint", target: "x", color: "#ffffff", mask: { facing: "+z", within: 90, soft: 0 } })
  const edge = (): number => { const o = obj(k, "x"), D = o.sheets!.of.color.data; let most = 0; const e = o.mesh!.edges().flat(); for (let i = 0; i < e.a.length; i++) most = Math.max(most, Math.abs(D[e.a[i] * 4] - D[e.b[i] * 4])); return most }, hard = edge()
  go(k, { op: "mesh.paint", target: "x", adjust: { smooth: 10 } })
  assert.ok(hard > 0.99 && edge() < 0.3, `${hard} ${edge()}`)
  for (const [bad, says] of [[{ adjust: { tono: 3 } }, /no es un retoque/], [{ adjust: { levels: [0.5, 0.5] } }, /dos números distintos/], [{ color: "azulado" }, /No es un color/], [{ color: "#fff", formula: "u" }, /no van juntos/], [{}, /Falta con qué pintar/], [{ adjust: { hue: 3 }, colors: "nadie" }, /no hay nada que retocar/], [{ formula: { r: "u / 0 - u / 0" } }, /no da un número/]] as const) { const r = k.do({ ops: [{ op: "mesh.paint", target: "x", ...bad }] }); assert.ok(!r.ok && says.test(r.error.message) && r.error.example, JSON.stringify(r.error)) }
})

test("aguanta lo que se le haga a la malla: biseles, cortes, copias en espejo, uniones, modificadores, guardar y abrir", () => {
  const k = fresh()
  go(k, { op: "mesh.sphere", name: "x", radius: 0.5, segments: 32, rings: 16 }, { op: "mesh.paint", target: "x", formula: { r: "u", g: "v", b: "w" } })
  const right = (id: string, why: string, tol = 0.03, flip = 1): void => { const o = obj(k, id), m = evaluatedMesh(o), D = cornersOfSheet(o, "color")!.data; assert.equal(D.length, m.FV.length * 4, why); for (let i = 0; i < m.FV.length; i += 7) { const v = m.FV[i] * 3; near(Array.from(D.subarray(i * 4, i * 4 + 3)), [flip * m.P[v], m.P[v + 1], m.P[v + 2]].map((x) => L(Math.max(0, Math.min(1, x + 0.5)))), tol, why) } }
  right("x", "recién pintada", 1e-5)
  go(k, { op: "object.duplicate", target: "x", name: "corte" }, { op: "mesh.slice", target: "corte", axis: "z", at: 0.1, clear: "above", cap: true })
  right("corte", "cortada", 0.06)
  go(k, { op: "object.duplicate", target: "x", name: "fina" }, { op: "mesh.subdivide", target: "fina", levels: 1 })
  right("fina", "subdividida", 0.05)
  go(k, { op: "object.duplicate", target: "x", name: "viva" }, { op: "modifier.add", target: "viva", type: "subdivision", levels: 1 })
  right("viva", "con un modificador", 0.06)
  go(k, { op: "object.duplicate", target: "x", name: "espejo", mirror: "x" })
  right("espejo", "en espejo", 1e-4, -1)
  go(k, { op: "mesh.box", name: "caja", size: 0.2, at: [0, 0, 1] }, { op: "object.join", target: ["x", "caja"] })
  const o = obj(k, "x"), m = o.mesh!, D = byCorner(o.sheets!.of.color, m.FV)
  let white = 0
  for (let c = 0; c < m.FV.length; c++) if (D[c * 4] === 1 && D[c * 4 + 1] === 1 && D[c * 4 + 2] === 1) white++
  assert.equal(white, 24, "lo que no iba pintado, de blanco")
  k.io({ action: "save", file: "pintado" })
  const b = fresh()
  b.io({ action: "open", file: "pintado" })
  const p = obj(b, "corte"), q = obj(k, "corte")
  assert.ok(p.sheets!.of.color.data.every((v, i) => Math.abs(v - q.sheets!.of.color.data[i]) < 1e-6) && p.sheets!.of.color.by === q.sheets!.of.color.by)
  go(k, { op: "mesh.paint", target: "corte", remove: true })
  assert.equal(obj(k, "corte").sheets, undefined)
})

test("viaja en GLB, FBX, y vuelve con su nombre; un GLB lo lleva en los vértices, sin hornear nada", async () => {
  const k = fresh()
  go(k, { op: "material.create", name: "base", color: "#808080", roughness: 0.3 }, { op: "mesh.sphere", name: "x", radius: 0.5, segments: 24, rings: 12, material: "base" }, { op: "mesh.paint", target: "x", formula: { r: "u", g: "v", b: "w" }, colors: "tinte" }, { op: "mesh.box", name: "dado", size: 0.5, at: [2, 0, 0] }, { op: "mesh.paint", target: "dado", each: "face", colors: "tinte" })
  const r = await k.io({ action: "export", file: "x.glb" })
  assert.equal(r.images, 0)
  const raw = readFileSync(join(folder, "x.glb")), json = JSON.parse(raw.toString("utf8", 20, 20 + raw.readUInt32LE(12)))
  assert.ok(json.meshes.every((m: any) => m.primitives.every((p: any) => p.attributes.COLOR_0 !== undefined && json.materials[p.material].pbrMetallicRoughness.baseColorFactor.every((v: number) => v === 1))))
  for (const file of ["x.glb", "x.fbx"]) {
    if (file === "x.fbx") await k.io({ action: "export", file, textures: false })
    const b = fresh()
    go(b, { op: "object.import", file, name: "v" })
    for (const id of ["x", "dado"]) {
      const o = [...b.doc.state.objects.values()].find((v: any) => v.id.startsWith(id)) as Obj, was = obj(k, id), A = byCorner(was.sheets!.of.tinte, was.mesh!.FV), B = byCorner(o.sheets!.of.tinte, o.mesh!.FV), M = o.mesh!, m = was.mesh!
      for (let f = 0; f < M.nf; f += 3) for (let c = M.FO[f]; c < M.FO[f + 1]; c++) {
        // El mismo sitio, entre las caras que miran igual
        const n = M.faceNormal(f), v = M.vert(M.FV[c]); let d = Infinity
        for (let g = 0; g < m.nf; g++) { const h = m.faceNormal(g); if (h[0] * n[0] + h[1] * n[1] + h[2] * n[2] < 0.99) continue; for (let i = m.FO[g]; i < m.FO[g + 1]; i++) { const w = m.vert(m.FV[i]); if (Math.hypot(w[0] - v[0], w[1] - v[1], w[2] - v[2]) < 1e-4) d = Math.min(d, Math.abs(A[i * 4] - B[c * 4]) + Math.abs(A[i * 4 + 1] - B[c * 4 + 1]) + Math.abs(A[i * 4 + 2] - B[c * 4 + 2])) } }
        assert.ok(d < 1e-3, `${file} ${id}: ${d}`)
      }
      const c = look(b, o.id, o.mesh!.vert(0)), want = Array.from(B.subarray(M_first(o) * 4, M_first(o) * 4 + 3))
      if (id === "x") near(c.slice(0, 3), want, 4e-3, `${file}: se ve`)
    }
  }
})
/** La primera esquina del vértice 0. */
const M_first = (o: Obj): number => o.mesh!.FV.indexOf(0)

test("copiar lo que se ve a los vértices: el color de las capas, y un color liso medio", () => {
  const k = fresh()
  go(k, { op: "material.create", name: "rayas", color: "#ff0000", layers: [{ name: "r", set: { color: "#0000ff" }, mask: { facing: "+z", within: 90, soft: 0 } }] }, { op: "mesh.sphere", name: "x", radius: 0.5, material: "rayas" })
  const r = go(k, { op: "mesh.paint", target: "x", color: "material", colors: "copia", show: false }).results[0]
  near(at(obj(k, "x"), [0, 0, 0.5], "copia"), [0, 0, 1, 1], 1e-3)
  near(at(obj(k, "x"), [0, 0, -0.5], "copia"), [1, 0, 0, 1], 1e-3)
  assert.match(r.mean, /^#[0-9a-f]{6}$/)
  assert.equal(linearToHex(1, 0, 0), "#ff0000")
})

test("un grupo se pinta como una sola pieza, varios objetos cada uno por su lado, y se quita de una vez", () => {
  const k = fresh()
  go(k, { op: "object.empty", name: "torre" }, { op: "mesh.box", name: "abajo", size: 1, at: [0, 0, 0.5], parent: "torre" }, { op: "mesh.box", name: "arriba", size: 1, at: [0, 0, 1.5], parent: "torre" }, { op: "object.transform", target: "arriba", scale: [-1, 1, 1] }, { op: "object.transform", target: "torre", move: [3, 0, 0], rotate: [0, 0, 40] })
  const r = go(k, { op: "mesh.paint", target: "torre", formula: "w" }).results[0], grey = (id: string, z: number): number => seenGrey(at(obj(k, id), [0.5, 0.5, z]))
  assert.equal(r.pieces, 2)
  near([grey("abajo", -0.5), grey("abajo", 0.5), grey("arriba", -0.5), grey("arriba", 0.5)], [0, 0.5, 0.5, 1], 0.01, "de abajo arriba del todo, no de cada caja")
  go(k, { op: "mesh.paint", target: ["abajo", "arriba"], formula: "w", colors: "suyo" })
  near([seenGrey(at(obj(k, "abajo"), [0.5, 0.5, 0.5], "suyo")), seenGrey(at(obj(k, "arriba"), [0.5, 0.5, -0.5], "suyo"))], [1, 0], 0.01, "cada una por su lado")
  // Una segunda pasada parte de lo que había
  go(k, { op: "mesh.paint", target: "torre", adjust: { invert: true } })
  near([grey("abajo", -0.5), grey("arriba", 0.5)], [1, 0], 0.01, "del revés")
  go(k, { op: "mesh.paint", target: "torre", remove: true })
  assert.deepEqual(Object.keys(obj(k, "abajo").sheets!.of), ["suyo"])
  assert.match(k.do({ ops: [{ op: "mesh.paint", target: "torre", remove: true }] }).error.message, /Nada de "torre"/)
})

test("los retoques de una vez dan lo que la cuenta de siempre, y pintar uno no cambia cómo salen los que comparten su material", async () => {
  const k = fresh()
  go(k, { op: "material.create", name: "gris", color: "#8899aa" }, { op: "mesh.sphere", name: "a", radius: 0.5, segments: 24, rings: 16, material: "gris" }, { op: "mesh.box", name: "b", size: 1, at: [2, 0, 0], material: "gris" }, { op: "mesh.paint", target: "a", formula: { r: "u", g: "v", b: "w" } })
  const was = Float32Array.from(byCorner(obj(k, "a").sheets!.of.color, obj(k, "a").mesh!.FV)), see = (v: number): number => (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055), lit = (v: number): number => srgbToLinear(Math.max(0, Math.min(1, v)))
  go(k, { op: "mesh.paint", target: "a", adjust: { contrast: 1.4, brightness: 0.05, gamma: 1.2 } })
  const now = byCorner(obj(k, "a").sheets!.of.color, obj(k, "a").mesh!.FV)
  for (let i = 0; i < now.length; i++) if (i % 4 < 3) { const want = lit(Math.pow(Math.max(0, (see(was[i]) - 0.5) * 1.4 + 0.55), 1 / 1.2)); assert.ok(Math.abs(see(now[i]) - see(want)) < 2e-3, `${i}: ${now[i]} y ${want}`) }
  // El otro comparte el material, que ahora lleva una capa que no es suya: ni se hornea ni cambia
  const w = await k.io({ action: "export", file: "b.glb", objects: ["b"] })
  assert.equal(w.images, 0)
  assert.equal((await k.io({ action: "export", file: "b.fbx", objects: ["b"] })).images, 0)
})
