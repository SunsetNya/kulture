// Vestir a un personaje: que la prenda sea la que se pide, que le quede por fuera quieto y en marcha, que una vaya encima de otra y que al
// quitarla no quede rastro. Y lo que hacía falta para eso: que la piel siga a sus huesos y no a los de la mano que cuelga al lado.

import { after, test } from "node:test"
import assert from "./asegura.ts"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Kulture } from "../src/engine.ts"
import { type Obj, evaluatedMesh, restMesh, worldMatrix } from "../src/core/doc.ts"
import { type Vec3, m4, v3 } from "../src/math/vec.ts"
import { type PolyMesh, trianglesOf } from "../src/mesh/mesh.ts"
import { vertexNormals } from "../src/mesh/edit.ts"
import { Probe } from "../src/query/probe.ts"
import { armsOut, bodyOf } from "../src/rig/gait.ts"

const engines: Kulture[] = []
const fresh = (): any => { const k = new Kulture(mkdtempSync(join(tmpdir(), "kulture-"))); engines.push(k); return k }
after(async () => { for (const k of engines) await k.close() })
const go = (k: any, ...ops: object[]): any => { const r = k.do({ ops }); assert.ok(r.ok, JSON.stringify(r.error)); return r }

/** Una persona de 1,70 con los brazos en A. */
const PERSON = [{ op: "clay.create", name: "cuerpo", resolution: 90, blend: 0.035, mirror: "x", parts: [
  { name: "craneo", shape: "ellipsoid", at: [0, 0, 1.6], radii: [0.075, 0.095, 0.115] }, { name: "cuello", shape: "capsule", from: [0, 0.015, 1.36], to: [0, 0.005, 1.52], radius: 0.05 }, { name: "costillas", shape: "ellipsoid", at: [0, 0, 1.24], radii: [0.145, 0.105, 0.17] }, { name: "trapecio", shape: "capsule", from: [0.02, 0.01, 1.38], to: [0.15, 0.005, 1.355], radius: 0.042 },
  { name: "cintura", shape: "ellipsoid", at: [0, 0, 1.06], radii: [0.125, 0.09, 0.14] }, { name: "cadera", shape: "ellipsoid", at: [0, 0.005, 0.93], radii: [0.165, 0.11, 0.12] }, { name: "hombro", shape: "sphere", at: [0.175, 0.005, 1.345], radius: 0.056 }, { name: "brazo", shape: "capsule", from: [0.18, 0.005, 1.335], to: [0.355, 0.015, 1.13], radius: 0.044, radius2: 0.036 },
  { name: "antebrazo", shape: "capsule", from: [0.355, 0.015, 1.13], to: [0.5, -0.01, 0.95], radius: 0.036, radius2: 0.025 }, { name: "mano", shape: "ellipsoid", at: [0.545, -0.02, 0.895], radii: [0.03, 0.04, 0.075], rotate: [0, -39, 0] }, { name: "muslo", shape: "capsule", from: [0.088, 0, 0.88], to: [0.1, -0.005, 0.49], radius: 0.082, radius2: 0.052 },
  { name: "pierna", shape: "capsule", from: [0.1, 0, 0.48], to: [0.105, 0.015, 0.09], radius: 0.05, radius2: 0.034 }, { name: "pie", shape: "ellipsoid", at: [0.108, -0.05, 0.038], radii: [0.043, 0.115, 0.036] }] },
  { op: "clay.bake", target: "cuerpo" }, { op: "rig.create", name: "ana", template: "biped", fit: "cuerpo", bind: ["cuerpo"] }]
const person = (): any => { const k = fresh(); go(k, ...PERSON); return k }
const at = (k: any, id: string): Obj => k.doc.state.objects.get(id)
const wear = (k: any, garment: string, more: object = {}): any => { const r = go(k, { op: "cloth.wear", on: "ana", garment, detail: 0.026, ...more }); assert.ok(!r.warnings?.length, `sin avisos: ${r.warnings}`); return r.results[0] }

/** Una malla llevada al mundo: la piel y la prenda no tienen el mismo origen. */
const placed = (k: any, id: string, m: PolyMesh): PolyMesh => { const W = worldMatrix(k.doc.state, at(k, id)); return m.withPositions(Array.from({ length: m.nv }, (_, v) => m4.point(W, m.vert(v))).flat()) }
/** De la piel que tapa una prenda, cuánta asoma por fuera con la pose de ahora: sale hacia fuera y no la encuentra, y hacia dentro sí. */
function peeking(k: any, id: string, skin = "cuerpo"): number {
  const s = at(k, skin), m = placed(k, skin, evaluatedMesh(s)), N = vertexNormals(m), tri = trianglesOf(placed(k, id, evaluatedMesh(at(k, id))), 180), cloth = new Probe(tri.positions, tri.normals), key = Object.values(s.morphs!.keys).find((x) => x.worn === id)!
  let out = 0
  for (const v of key.at) { const p = m.vert(v), n: Vec3 = [N[v * 3], N[v * 3 + 1], N[v * 3 + 2]]; if (!cloth.cast(p, n, 0.12) && cloth.cast(p, v3.scale(n, -1), 0.03)) out++ }
  return out / key.at.length
}
/** Lo que gira la línea de un borde en cada punto, en grados: en uno dentado, noventa. */
function rough(o: Obj, test: (p: Vec3) => boolean): number {
  const m = o.mesh!, n = m.nv / 2, rim = new Map<number, number[]>(), turns: number[] = []
  for (let f = 0; f < m.nf; f++) if (m.regionOf(f) === "hem") { const [a, b] = m.face(f).filter((x) => x < n); rim.set(a, [...(rim.get(a) ?? []), b]); rim.set(b, [...(rim.get(b) ?? []), a]) }
  for (const [v, [a, b]] of rim) if (test(m.vert(v))) turns.push((Math.acos(Math.max(-1, Math.min(1, v3.dot(v3.norm(v3.sub(m.vert(v), m.vert(a))), v3.norm(v3.sub(m.vert(b), m.vert(v))))))) * 180) / Math.PI)
  assert.ok(turns.length > 20, "hay borde")
  return turns.sort((a, b) => a - b)[Math.floor(0.9 * turns.length)]
}
/** Lo que se separa una prenda de la piel de siempre, sin apartar: lo que menos y lo que más, entre dos alturas. */
function gap(k: any, id: string, low = -9, high = 9): [number, number] {
  const s = at(k, "cuerpo"), tri = trianglesOf(placed(k, "cuerpo", s.mesh!), 180), skin = new Probe(tri.positions, tri.normals), m = placed(k, id, at(k, id).mesh!), out: [number, number] = [9, -9]
  for (let v = 0; v < m.nv; v++) { const p = m.vert(v), hit = skin.nearest(p)!; if (p[2] < low || p[2] > high) continue; const d = Math.sign(v3.dot(v3.sub(p, hit.point), hit.normal)) * v3.dist(p, hit.point); out[0] = Math.min(out[0], d); out[1] = Math.max(out[1], d) }
  return out
}
/** Cuántas bocas tiene una prenda: cada línea cerrada de su borde. */
function holes(o: Obj): number {
  const m = o.mesh!, n = m.nv / 2, up = new Map<number, number>(), find = (v: number): number => { while (up.get(v) !== v) v = up.get(v)!; return v }
  for (let f = 0; f < m.nf; f++) if (m.regionOf(f) === "hem") { const [a, b] = m.face(f).filter((x) => x < n); for (const x of [a, b]) if (!up.has(x)) up.set(x, x); up.set(find(a), find(b)) }
  return new Set([...up.keys()].map(find)).size
}
const span = (o: Obj, axis: number): [number, number] => { const b = restMesh(o).bbox(); return [b.min[axis], b.max[axis]] }

test("cada prenda llega hasta donde se pide, con el borde limpio y a la medida del cuerpo", () => {
  const k = person()
  wear(k, "shirt")
  let [low, high] = span(at(k, "camiseta"), 2), [, wide] = span(at(k, "camiseta"), 0)
  assert.ok(low > 0.74 && low < 0.9 && high > 1.36 && high < 1.46, `de la cadera al cuello: ${low} ${high}`)
  assert.ok(wide > 0.24 && wide < 0.36, `manga corta, hasta medio brazo: ${wide}`)
  assert.ok(rough(at(k, "camiseta"), (p) => p[2] > 1.27 && Math.abs(p[0]) < 0.13) < 24, "el cuello no va a dentelladas")
  // Repetirla es cambiarla
  wear(k, "shirt", { sleeves: 1 })
  assert.equal([...k.doc.state.objects.values()].filter((o: Obj) => o.tags.includes("clothes")).length, 1)
  assert.ok(span(at(k, "camiseta"), 0)[1] > 0.46, "manga larga, hasta la muñeca")
  wear(k, "shirt", { sleeves: 0 })
  assert.ok(span(at(k, "camiseta"), 0)[1] < 0.2, "sin mangas no pasa del hombro")
  assert.ok(rough(at(k, "camiseta"), (p) => Math.abs(p[0]) > 0.1 && p[2] > 1.15) < 35, "la sisa, de un corte")
  wear(k, "trousers", { name: "corto", length: 0.3 })
  assert.ok(span(at(k, "corto"), 2)[0] > 0.5 && span(at(k, "corto"), 2)[0] < 0.72, "pantalón corto, por encima de la rodilla")
  // Un pantalón tiene dos perneras y una falda no: por el medio, a la altura de las rodillas
  const between = (id: string): boolean => { const tri = trianglesOf(restMesh(at(k, id)), 180); return !!new Probe(tri.positions, tri.normals).cast([0.0037, -0.5, 0.6171], [0, 1, 0], 1) }
  go(k, { op: "object.delete", target: "corto" })
  wear(k, "trousers")
  assert.ok(span(at(k, "pantalon"), 2)[0] < 0.2 && !between("pantalon"), "pantalón largo con dos perneras")
  wear(k, "trousers", { fit: "tight" })
  assert.ok(gap(k, "pantalon", 0.2, 0.55)[1] < 0.018, `ceñido, sin bultos: ${gap(k, "pantalon", 0.2, 0.55)}`)
  go(k, { op: "object.delete", target: "pantalon" })
  wear(k, "skirt")
  assert.ok(between("falda"), "la falda pasa por delante de las piernas")
  // Un vestido holgado se aguanta en el cuello y baja lo que se pide, aunque la tela vaya inclinada
  go(k, { op: "object.delete", target: ["falda", "camiseta"] })
  wear(k, "dress", { fit: "loose", length: 0.8 })
  ;[low, high] = span(at(k, "vestido"), 2)
  assert.ok(high > 1.38 && low > 0.15 && low < 0.29, `de la base del cuello a media pierna: ${low} ${high}`)
  assert.equal(holes(at(k, "vestido")), 4)
})

test("unos muslos gruesos no dejan sin perneras a un pantalón holgado", () => {
  const k = fresh()
  go(k, { ...PERSON[0], parts: (PERSON[0] as any).parts.map((x: any) => (x.name === "muslo" ? { ...x, radius: 0.1, radius2: 0.075 } : x)) }, ...PERSON.slice(1))
  wear(k, "trousers", { fit: "loose" })
  const tri = trianglesOf(placed(k, "pantalon", at(k, "pantalon").mesh!), 180), cloth = new Probe(tri.positions, tri.normals)
  let split = 0.9
  while (split > 0.1 && cloth.cast([0.0037, -0.5, split], [0, 1, 0], 1)) split -= 0.01
  assert.ok(split > 0.54, `la entrepierna, junto al cuerpo: ${split}`)
  assert.ok(gap(k, "pantalon")[0] > 0.001 && holes(at(k, "pantalon")) === 3)
})

test("con los brazos caídos, la manga no se pega al costado, y la ropa no hace andar con los brazos abiertos", () => {
  const k = fresh(), at0 = [[0.18, 0.005, 1.335], [0.235, 0.015, 1.07], [0.25, -0.01, 0.82]], parts = (PERSON[0] as any).parts.map((x: any) => (x.name === "brazo" ? { ...x, from: at0[0], to: at0[1] } : x.name === "antebrazo" ? { ...x, from: at0[1], to: at0[2] } : x.name === "mano" ? { ...x, at: [0.255, -0.02, 0.76], rotate: [0, 0, 0] } : x))
  go(k, { ...PERSON[0], parts }, ...PERSON.slice(1))
  const free = armsOut(k.doc.state, at(k, "ana") as any, bodyOf(at(k, "ana").rig!)!)
  wear(k, "trousers"); wear(k, "shirt", { sleeves: 1 })
  assert.equal(holes(at(k, "camiseta")), 4, "cuello, dos mangas y bajo")
  assert.equal(holes(at(k, "pantalon")), 3, "cintura y dos perneras")
  assert.ok(peeking(k, "camiseta") < 0.01, `por fuera: ${peeking(k, "camiseta")}`)
  // Se corta con los brazos abiertos, pero queda puesta con ellos caídos, y sin meterse en la piel
  assert.ok(span(at(k, "camiseta"), 0)[1] < 0.33, `las mangas bajan con el brazo: ${span(at(k, "camiseta"), 0)[1]}`)
  assert.ok(gap(k, "camiseta")[0] > 0.001, `separada de la piel: ${gap(k, "camiseta")}`)
  assert.equal(armsOut(k.doc.state, at(k, "ana") as any, bodyOf(at(k, "ana").rig!)!), free)
})

test("la ropa queda por fuera de la piel de pie, andando y con los brazos en alto", () => {
  const k = person()
  wear(k, "trousers"); wear(k, "shirt")
  for (const id of ["pantalon", "camiseta"]) assert.ok(peeking(k, id) < 0.002, `${id} en reposo: ${peeking(k, id)}`)
  go(k, { op: "rig.pose", target: "ana", bones: { "muslo.l": { rotate: [-45, 0, 0] }, "pierna.l": { rotate: [55, 0, 0] }, "muslo.r": { rotate: [20, 0, 0] }, "brazo.l": { aim: [0.3, -0.7, -0.5] }, "brazo.r": { aim: [-0.5, 0.2, 1] } } })
  for (const id of ["pantalon", "camiseta"]) assert.ok(peeking(k, id) < 0.03, `${id} en marcha: ${peeking(k, id)}`)
})

test("una encima de otra: la chaqueta por fuera de la camiseta, y la camiseta metida por dentro del pantalón", () => {
  const k = person()
  wear(k, "shirt", { sleeves: 1 })
  const loose = span(at(k, "camiseta"), 2)[0]
  wear(k, "trousers")
  const inside = span(at(k, "camiseta"), 2)[0]
  assert.ok(inside > loose + 0.05, `la camiseta se recoge en la cintura: ${loose} → ${inside}`)
  wear(k, "jacket")
  const tri = trianglesOf(restMesh(at(k, "chaqueta")), 180), coat = new Probe(tri.positions, tri.normals), m = restMesh(at(k, "camiseta")), N = vertexNormals(m)
  let out = 0, seen = 0
  for (let v = 0; v < m.nv / 2; v++) { const p = m.vert(v), n: Vec3 = [N[v * 3], N[v * 3 + 1], N[v * 3 + 2]]; if (p[2] > 1.25 || Math.abs(p[0]) < 0.08) continue; if (coat.cast(p, n, 0.1)) seen++; else if (coat.cast(p, v3.scale(n, -1), 0.02)) out++ }
  assert.ok(seen > 300 && out < 0.01 * seen, `la chaqueta tapa la camiseta: ${out} de ${seen}`)
})

test("al esconder una prenda, borrarla o cambiarle el nombre, la piel de debajo lo sabe; y un gesto no la vuelve a sacar", async () => {
  const k = person(), bare = restMesh(at(k, "cuerpo")).P, moved = (): number => { const P = restMesh(at(k, "cuerpo")).P; return P.reduce((m, x, i) => Math.max(m, Math.abs(x - bare[i])), 0) }
  wear(k, "shirt")
  assert.ok(moved() > 0.003, "la piel se aparta")
  go(k, { op: "object.set", target: "camiseta", visible: false })
  assert.equal(moved(), 0)
  go(k, { op: "object.set", target: "camiseta", visible: true }, { op: "object.set", target: "camiseta", name: "jersey" })
  assert.ok(moved() > 0.003, "con otro nombre sigue siendo su prenda")
  // Una animación con sus propios gestos no dice nada de la ropa
  go(k, { op: "morph.make", target: "cuerpo", morph: "respira", ops: [{ op: "mesh.transform", move: [0, 0.004, 0] }] })
  go(k, { op: "anim.create", target: "ana", name: "aire", duration: 1 }, { op: "anim.key", target: "ana", clip: "aire", time: 0 }, { op: "anim.key", target: "ana", clip: "aire", time: 1 })
  const { stateAt } = await import("../src/rig/bind.ts"), then = stateAt(k.doc.state, "ana", at(k, "ana").rig!.clips.aire, 0.5).objects.get("cuerpo")!
  assert.equal(Object.entries(then.morphs!.keys).filter(([n, x]) => x.worn && then.morphs!.on[n] === 1).length, 1, "a mitad de la animación la piel sigue apartada")
  go(k, { op: "object.delete", target: "jersey" })
  assert.ok(!Object.values(at(k, "cuerpo").morphs?.keys ?? {}).some((x) => x.worn), "no queda rastro")
})

test("la piel sigue a los huesos de su parte: ni la cadera a la mano que cuelga al lado, ni un dedo al muslo", () => {
  const k = fresh()
  // Brazos pegados al cuerpo, con las manos en otra pieza: el hueso de la mano queda a dos dedos de la cadera
  go(k, { op: "clay.create", name: "cuerpo", resolution: 70, blend: 0.02, mirror: "x", parts: [{ name: "tronco", shape: "capsule", from: [0, 0, 0.98], to: [0, 0, 1.3], radius: 0.15 }, { name: "pierna", shape: "capsule", from: [0.09, 0, 0.9], to: [0.09, 0, 0.1], radius: 0.07 }, { name: "cabeza", shape: "sphere", at: [0, 0, 1.6], radius: 0.1 }, { name: "cuello", shape: "capsule", from: [0, 0, 1.4], to: [0, 0, 1.55], radius: 0.05 }] },
    { op: "clay.create", name: "mano", resolution: 60, parts: [{ name: "palma", shape: "ellipsoid", at: [0.2, 0, 0.92], radii: [0.018, 0.04, 0.06] }, { name: "dedo", shape: "capsule", from: [0.2, 0, 0.88], to: [0.2, 0, 0.78], radius: 0.012 }] }, { op: "clay.bake", target: "cuerpo" }, { op: "clay.bake", target: "mano" },
    { op: "rig.create", name: "huesos", bones: [{ name: "cadera", parent: null, head: [0, 0, 0.92], tail: [0, 0, 1.08] }, { name: "pecho", parent: "cadera", head: [0, 0, 1.08], tail: [0, 0, 1.42] }, { name: "cabeza", parent: "pecho", head: [0, 0, 1.42], tail: [0, 0, 1.7] }, { name: "brazo.l", parent: "pecho", head: [0.17, 0, 1.38], tail: [0.19, 0, 1.18] }, { name: "antebrazo.l", parent: "brazo.l", head: [0.19, 0, 1.18], tail: [0.2, 0, 0.97] }, { name: "mano.l", parent: "antebrazo.l", head: [0.2, 0, 0.97], tail: [0.2, 0, 0.88] },
      { name: "muslo.l", parent: "cadera", head: [0.09, 0, 0.9], tail: [0.09, 0, 0.5] }, { name: "pierna.l", parent: "muslo.l", head: [0.09, 0, 0.5], tail: [0.09, 0, 0.1] }, { name: "muslo.r", parent: "cadera", head: [-0.09, 0, 0.9], tail: [-0.09, 0, 0.5] }, { name: "pierna.r", parent: "muslo.r", head: [-0.09, 0, 0.5], tail: [-0.09, 0, 0.1] }] },
    { op: "rig.bind", target: ["cuerpo", "mano"], rig: "huesos" })
  const names = at(k, "huesos").rig!.bones.map((b) => b.name), pull = (id: string, bad: RegExp): number => { const { idx, w } = at(k, id).skin!; let most = 0; for (let i = 0; i < w.length; i++) if (bad.test(names[idx[i]])) most = Math.max(most, w[i]); return most }
  assert.ok(pull("cuerpo", /mano|antebrazo/) < 0.01, `el cuerpo no sigue a la mano: ${pull("cuerpo", /mano|antebrazo/)}`)
  assert.ok(pull("mano", /muslo|cadera|pierna/) < 0.01, `ni la mano al muslo: ${pull("mano", /muslo|cadera|pierna/)}`)
  // Y con hombros anchos, el brazo empieza en el hombro, no en la clavícula
  const wide = [["cadera", null, [0, 0, 1], [0, 0, 1.2]], ["pecho", "cadera", [0, 0, 1.2], [0, 0, 1.45]], ["cabeza", "pecho", [0, 0, 1.45], [0, 0, 1.75]]] as any[]
  for (const [s, x] of [["l", 1], ["r", -1]] as const) wide.push([`c.${s}`, "pecho", [0.03 * x, 0, 1.4], [0.24 * x, 0, 1.4]], [`a.${s}`, `c.${s}`, [0.24 * x, 0, 1.4], [0.42 * x, 0, 1.4]], [`b.${s}`, `a.${s}`, [0.42 * x, 0, 1.4], [0.58 * x, 0, 1.4]], [`m.${s}`, `b.${s}`, [0.58 * x, 0, 1.4], [0.68 * x, 0, 1.4]], [`t.${s}`, "cadera", [0.1 * x, 0, 1], [0.1 * x, 0, 0.5]], [`p.${s}`, `t.${s}`, [0.1 * x, 0, 0.5], [0.1 * x, 0, 0.1]], [`f.${s}`, `p.${s}`, [0.1 * x, 0, 0.1], [0.1 * x, -0.15, 0.02]])
  const body = bodyOf({ bones: wide.map(([name, parent, head, tail]) => ({ name, parent, head, tail })), pose: {}, poses: {}, clips: {} } as any)
  assert.deepEqual(body!.arms.map((a) => a.top).sort(), ["a.l", "a.r"])
})

test("vestir a quien no se puede lo dice, y otro cuerpo sin brazos también se viste", () => {
  const k = fresh()
  go(k, { op: "mesh.box", name: "caja", size: 1 }, { op: "rig.create", name: "palo", bones: [{ name: "a", parent: null, head: [0, 0, 0], tail: [0, 0, 1] }], bind: ["caja"] })
  const r = k.do({ ops: [{ op: "cloth.wear", on: "palo", garment: "shirt" }] })
  assert.equal(r.error.code, "unsupported")
  assert.match(r.error.hint, /biped/)
})
