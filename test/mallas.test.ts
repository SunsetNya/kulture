// OBJ, STL y PLY: que se lea lo que dicen (escrito a mano, de las maneras que hay por ahí), que lo que se escribe vuelva igual y que no dependa de cuántos hilos haya.

import { after, test } from "node:test"
import assert from "./asegura.ts"
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Kulture } from "../src/engine.ts"
import { type Obj, evaluatedMesh, worldMatrix } from "../src/core/doc.ts"
import { cursor, real } from "../src/io/text.ts"
import { weldMany } from "../src/io/weld.ts"
import { v3, m4 } from "../src/math/vec.ts"
import { cornerNormals, cornersIn } from "../src/mesh/mesh.ts"
import { byCorner } from "../src/mesh/sheets.ts"
import { crewOf } from "../src/side/pool.ts"
import { srgbToLinear } from "../src/tex/color.ts"

const engines: Kulture[] = [], root = mkdtempSync(join(tmpdir(), "kulture-mallas-")), folder = join(root, "proyectos")
mkdirSync(folder, { recursive: true })
const fresh = (): any => { const k = new Kulture(root); engines.push(k); return k }
after(async () => { for (const k of engines) await k.close() })
const go = (k: any, ...ops: object[]): any => { const r = k.do({ ops }); assert.ok(r.ok, JSON.stringify(r.error)); return r }
const put = (file: string, data: string | Buffer): string => { writeFileSync(join(folder, file), data); return file }
const bring = (file: string, more: object = {}): any => { const k = fresh(), r = go(k, { op: "object.import", file, name: "v", ...more }); return { k, r: r.results[0], warnings: r.warnings ?? [], objs: [...k.doc.state.objects.values()].filter((o: any) => o.mesh) as Obj[] } }
const P = (o: Obj): number[][] => { const m = evaluatedMesh(o); return Array.from({ length: m.nv }, (_, v) => [...m.vert(v)]) }

test("los números de un texto se leen como los lee JavaScript", () => {
  const say = ["0", "-0", "1", "-1.5", "+2.25", ".5", "-.5", "7.", "1e3", "1E-3", "-2.5e+2", "0.000001", "123456.789012", "3.14159265358979", "1234567890123456789", "6.02214076e23", "1e-30", "0.1234567890123456789"]
  const b = Buffer.from(say.join("  ") + "  nan  8\n")
  cursor.at = 0
  for (const s of say) { const v = real(b), w = Number(s); assert.ok(Object.is(v, w) || Math.abs(v - w) <= 1e-14 * Math.abs(w), `${s}: ${v}`) }
  assert.ok(Number.isNaN(real(b)) && real(b) === 8 && Number.isNaN(real(b)), "lo que no es un número, y el final de la línea")
})

test("OBJ: índices desde el final, líneas partidas, retornos de Windows, zonas, colores y varios archivos de materiales", () => {
  put("uno.mtl", "newmtl Rojo\nKd 1 0 0\nPr 0.25\nPm 1\n")
  put("dos.mtl", "newmtl Cristal\nKd 1 1 1\nTf 1 1 1\nillum 9\nNi 1.45\nnewmtl Viejo\nKd 0 1 0\nTf 1 1 1\nd 0.5\n")
  put("raro.obj", ["# hola", "mtllib uno.mtl dos.mtl", "o Pieza uno", "v 0 0 0 1 0 0", "v 1 0 0 0 1 0", "v 1 1 0 0 0 1", "v 0 1 0 1 1 1", "vt 0 0", "vt 1 0", "vt 1 1", "vt 0 1", "vn 0 0 1", "usemtl Rojo", "f -4/-4/-1 -3/-3/-1 \\", " -2/-2/-1 -1/-1/-1", "o Dos", "v 0 0 2 1 1 1", "v 1 0 2 1 1 1", "v 1 1 2 1 1 1", "usemtl Cristal", "g tapa", "f 5 6 7", "usemtl Viejo", "f 7 6 5"].join("\r\n"))
  const { k, objs, warnings } = bring("raro.obj"), M = (o: Obj, i = 0): any => k.doc.state.materials.get(o.materials[i])
  assert.deepEqual(warnings, [])
  assert.deepEqual(objs.map((o) => o.id), ["pieza-uno", "dos"])
  assert.deepEqual([objs[0].mesh!.nf, objs[0].mesh!.nv, objs[1].mesh!.nf, objs[1].mesh!.nv], [1, 4, 2, 3])
  assert.deepEqual(Array.from(objs[0].uv!.data), [0, 0, 1, 0, 1, 1, 0, 1])
  const C = byCorner(objs[0].sheets!.of.color, objs[0].mesh!.FV)
  assert.deepEqual(Array.from(C, (v) => Math.round(v)), [1, 0, 0, 1, 0, 1, 0, 1, 0, 0, 1, 1, 1, 1, 1, 1])
  assert.deepEqual([M(objs[0]).color, M(objs[0]).roughness, M(objs[0]).metallic], ["#ff0000", 0.25, 1])
  assert.deepEqual([M(objs[1]).transmission, M(objs[1]).ior], [1, 1.45])
  assert.equal(M(objs[1], 1).transmission ?? 0, 0, "Tf 1 en un material sin vidrio no dice nada")
  assert.ok(objs[1].mesh!.regions.includes("tapa"))
})

test("STL de texto con varias piezas, y PLY de todas las clases", () => {
  const face = (z: number): string => `facet normal 0 0 1\n outer loop\n  vertex 0 0 ${z}\n  vertex 1e1 0 ${z}\n  vertex 0 10 ${z}\n endloop\nendfacet\n`
  put("dos.stl", `solid tapa de arriba\n${face(0)}endsolid tapa\nsolid base\n${face(5)}${face(6)}endsolid base\n`)
  const s = bring("dos.stl")
  assert.deepEqual(s.objs.map((o: Obj) => [o.id, o.mesh!.nf]), [["tapa-de-arriba", 1], ["base", 2]])
  // El mismo cuadrado y triángulo, de texto, del derecho y del revés; con decimales de los largos, color, normales y un número propio
  const V = [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0], [2, 0, 1]], F = [[0, 1, 2, 3], [1, 4, 2]], rgb = [[255, 0, 0], [0, 255, 0], [0, 0, 255], [255, 255, 255], [128, 128, 128]]
  const head = (how: string): string => `ply\nformat ${how} 1.0\ncomment hecho a mano\nelement vertex 5\nproperty double x\nproperty float y\nproperty float z\nproperty uchar red\nproperty uchar green\nproperty uchar blue\nproperty float calor\nelement face 2\nproperty list uchar short vertex_index\nproperty int grupo\nend_header\n`
  put("t.ply", head("ascii") + V.map((v, i) => [...v, ...rgb[i], i / 4].join(" ")).join("\n") + "\n" + F.map((f) => `${f.length} ${f.join(" ")} 7`).join("\n"))
  for (const le of [true, false]) {
    const parts: Buffer[] = []
    V.forEach((v, i) => { const b = Buffer.alloc(23); if (le) { b.writeDoubleLE(v[0], 0); b.writeFloatLE(v[1], 8); b.writeFloatLE(v[2], 12); b.writeFloatLE(i / 4, 19) } else { b.writeDoubleBE(v[0], 0); b.writeFloatBE(v[1], 8); b.writeFloatBE(v[2], 12); b.writeFloatBE(i / 4, 19) } b.set(rgb[i], 16); parts.push(b) })
    for (const f of F) { const b = Buffer.alloc(5 + f.length * 2); b[0] = f.length; f.forEach((v, i) => (le ? b.writeInt16LE(v, 1 + i * 2) : b.writeInt16BE(v, 1 + i * 2))); parts.push(b) }
    put(`${le ? "l" : "b"}.ply`, Buffer.concat([Buffer.from(head(le ? "binary_little_endian" : "binary_big_endian")), ...parts]))
  }
  for (const f of ["t.ply", "l.ply", "b.ply"]) {
    const { objs: [o] } = bring(f), m = o.mesh!, C = byCorner(o.sheets!.of.color, m.FV)
    assert.deepEqual([m.nf, m.nv], [2, 5], f)
    for (let c = 0; c < m.FV.length; c++) { const i = V.findIndex((v) => v3.dist(v as any, m.vert(m.FV[c])) < 1e-6); assert.ok(rgb[i].every((x, k) => Math.abs(srgbToLinear(x / 255) - C[c * 4 + k]) < 1e-6), f); assert.equal(o.marks!.of.calor[m.FV[c]], i / 4, f) }
  }
  // Tiras de triángulos
  put("tira.ply", "ply\nformat ascii 1.0\nelement vertex 5\nproperty float x\nproperty float y\nproperty float z\nelement tristrips 1\nproperty list int int vertex_indices\nend_header\n0 0 0\n1 0 0\n0 1 0\n1 1 0\n2 1 0\n9 0 1 2 3 -1 1 4 3 -1\n")
  const t = bring("tira.ply").objs[0].mesh!
  assert.equal(t.nf, 3)
  for (let f = 0; f < 3; f++) assert.ok(t.faceNormal(f)[2] > 0.99, "todas miran al mismo lado")
  // Una nube de puntos, con sus normales o sin ellas
  const cloud = (n: boolean): string => `ply\nformat ascii 1.0\nelement vertex 100\nproperty float x\nproperty float y\nproperty float z\n${n ? "property float nx\nproperty float ny\nproperty float nz\n" : ""}property uchar red\nproperty uchar green\nproperty uchar blue\nend_header\n` + Array.from({ length: 100 }, (_, i) => `${i % 10} ${Math.floor(i / 10)} 0${n ? " 0 0 1" : ""} 200 100 50`).join("\n")
  put("tonos.ply", cloud(true)), put("sin.ply", cloud(false))
  const a = bring("tonos.ply"), b = bring("sin.ply"), c = bring("tonos.ply", { points: 0.25 })
  assert.deepEqual([a.objs[0].mesh!.nf, b.objs[0].mesh!.nf], [100, 400])
  assert.match(a.warnings.join(), /nube de 100 puntos/)
  const wide = (o: Obj): number => v3.dist(o.mesh!.vert(0), o.mesh!.vert(1))
  assert.ok(Math.abs(wide(a.objs[0]) - 1.3) < 1e-6 && Math.abs(wide(c.objs[0]) - 0.25) < 1e-6)
  assert.ok(a.objs[0].sheets!.of.color)
})

/** Cada esquina: dónde está, hacia dónde mira y qué lleva. */
function corners(k: any, objs: Obj[]): { p: number[]; n: number[]; uv: number[] | null; c: number[] | null }[] {
  return objs.flatMap((o) => { const m = evaluatedMesh(o), W = worldMatrix(k.doc.state, o), Q = m4.normalMatrix(W), { own, D } = cornersIn(m, o.smooth), s = o.sheets && Object.values(o.sheets.of).find((x) => x.wide === 4), C = s && byCorner(s, m.FV); return Array.from(m.FV, (v, i) => ({ p: [...m4.point(W, m.vert(v))], n: [...v3.norm(m4.dir(Q, [D[own[i] * 3], D[own[i] * 3 + 1], D[own[i] * 3 + 2]]))], uv: o.uv ? [o.uv.data[i * 2], o.uv.data[i * 2 + 1]] : null, c: C ? Array.from(C.subarray(i * 4, i * 4 + 3)) : null })) })
}
const off = (a: number[], b: number[]): number => a.reduce((m, v, i) => Math.max(m, Math.abs(v - b[i])), 0)

test("lo que se escribe vuelve igual: sitio, caras, cantos vivos, UV, colores, materiales e imágenes", async () => {
  const k = fresh()
  go(k, { op: "material.create", name: "rojo mate", color: "#c03020", roughness: 0.7 }, { op: "material.create", name: "oro", color: "#d0a020", metallic: 1, roughness: 0.3 }, { op: "material.create", name: "vidrio", transmission: 1, roughness: 0.05 }, { op: "material.create", name: "oxidado", color: "#888888", layers: [{ name: "o", set: { color: "rust" }, mask: { noise: { size: 0.1 }, coverage: 0.5 } }] })
  go(k, { op: "mesh.box", name: "caja", size: [0.6, 0.4, 0.5], material: "rojo mate" }, { op: "material.assign", target: "caja", material: "oro", faces: "top" }, { op: "mesh.cylinder", name: "bote", radius: 0.2, height: 0.5, at: [1, 0, 0], material: "vidrio" }, { op: "uv.unwrap", target: "bote" }, { op: "mesh.sphere", name: "bola", radius: 0.3, segments: 24, rings: 12, at: [2, 0, 0], rotate: [20, 30, 40] }, { op: "object.transform", target: "bola", scale: [1, 0.7, 1.2] }, { op: "mesh.paint", target: "bola", formula: { r: "u", g: "v", b: "w" } }, { op: "object.duplicate", target: "caja", name: "espejo", mirror: "x", move: [0, 1, 0] })
  const was = corners(k, [...k.doc.state.objects.values()].filter((o: any) => o.mesh) as Obj[])
  for (const file of ["m.obj", "m.ply"]) {
    const w = await k.io({ action: "export", file, ...(file === "m.ply" ? { attributes: true } : {}) })
    assert.ok(w.ok)
    const b = bring(file), now = corners(b.k, b.objs)
    assert.equal(now.length, was.length, file)
    for (const a of was) {
      const near = now.filter((x) => off(x.p, a.p) < 2e-6)
      assert.ok(near.length, `${file}: falta ${a.p}`)
      assert.ok(Math.min(...near.map((x) => off(x.n, a.n))) < 2e-3, `${file}: hacia dónde mira ${a.p}`)
      if (a.uv) assert.ok(Math.min(...near.map((x) => (x.uv ? off(x.uv, a.uv!) : 9))) < 2e-6, `${file}: UV`)
      if (a.c) assert.ok(Math.min(...near.map((x) => (x.c ? off(x.c, a.c!) : 9))) < 6e-3, `${file}: color ${a.p} ${a.c} ${JSON.stringify(near.map((x) => x.c))}`)
    }
    if (file === "m.ply") continue
    const mat = (id: string, i = 0): any => b.k.doc.state.materials.get(b.objs.find((o: Obj) => o.id === id)!.materials[i])
    assert.deepEqual([mat("caja").color, mat("caja").roughness, mat("caja", 1).metallic, mat("bote").transmission], ["#c03020", 0.7, 1, 1])
    assert.deepEqual(w.files, ["m.mtl"])
  }
  go(k, { op: "material.assign", target: "caja", material: "oxidado" })
  const t = await k.io({ action: "export", file: "con foto.obj", textureSize: 256, objects: ["caja"] }), mtl = readFileSync(join(folder, "con_foto.mtl"), "utf8")
  assert.ok(t.files.length >= 3 && t.files.every((f: string) => f === "con_foto.mtl" || mtl.includes(` ${f}`)), `${t.files}`)
  const b = bring("con foto.obj")
  assert.ok(b.k.doc.state.materials.get(b.objs[0].materials[0]).layers.some((l: any) => l.set.photo?.maps.color) && !b.warnings.length, `${b.warnings}`)
  // Un cuadro con una esquina hacia dentro se parte por la que vale
  go(k, { op: "mesh.build", name: "flecha", points: [[0, 0, 0], [1, 0, 0], [0.2, 0.2, 0], [0, 1, 0]], faces: [[0, 1, 2, 3]] })
  await k.io({ action: "export", file: "f.stl", objects: ["flecha"] })
  const s = bring("f.stl").objs[0].mesh!
  assert.ok(s.nf === 2 && [0, 1].every((f) => s.faceNormal(f)[2] > 0.99) && Math.abs(s.faceAreas()[0] + s.faceAreas()[1] - 0.2) < 1e-6)
})

test("con un hilo y con cuatro sale lo mismo, y soldar puntos no depende de quién llegue antes", async () => {
  const n = 60_000, Q = new Float64Array(n * 3)
  for (let i = 0; i < n * 3; i++) Q[i] = Math.floor(((i * 7919) % 104729) / 2600)
  const slow = new Map<string, number>(), id: number[] = [], first: number[] = []
  for (let v = 0; v < n; v++) { const key = `${Q[v * 3]},${Q[v * 3 + 1]},${Q[v * 3 + 2]}`; let u = slow.get(key); if (u === undefined) { slow.set(key, (u = slow.size)); first.push(v) } id.push(u) }
  const k = fresh()
  go(k, { op: "mesh.sphere", name: "x", radius: 1, segments: 256, rings: 200 }, { op: "mesh.paint", target: "x", formula: { r: "u", g: "v", b: "w" } })
  const seen: Record<string, string[]> = { obj: [], ply: [], stl: [] }
  for (const crew of [1, 4]) {
    crewOf(crew)
    const w = weldMany(Q)
    assert.deepEqual([Array.from(w.id), Array.from(w.first)], [id, first])
    for (const f of ["obj", "ply", "stl"]) {
      await k.io({ action: "export", file: `h${crew}.${f}` })
      const data = readFileSync(join(folder, `h${crew}.${f}`)), text = f === "obj" ? data.toString("latin1").replace(/mtllib.*/, "") : data.toString("latin1")
      seen[f].push(text)
      const m = bring(`h${crew}.${f}`).objs[0].mesh!
      seen[f].push(Buffer.from(m.P.buffer, m.P.byteOffset, m.P.byteLength).toString("latin1") + Array.from(m.FV).join())
    }
  }
  crewOf(4)
  for (const f of ["obj", "ply", "stl"]) assert.ok(seen[f][0] === seen[f][2] && seen[f][1] === seen[f][3], f)
  assert.ok(P(bring("h4.obj").objs[0]).length === 256 * 199 + 2)
})

test("un OBJ, un STL o un PLY roto lo dice sin colgarse", () => {
  const bad = (name: string, data: string): string => { put(name, data); const r = fresh().do({ ops: [{ op: "object.import", file: name }] }); assert.ok(!r.ok && r.error.code !== "internal", `${name}: ${JSON.stringify(r.error ?? r.results)}`); return r.error.message }
  assert.match(bad("a.obj", "v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 9\n"), /vértice que no existe/)
  assert.match(bad("b.obj", "v 0 0 0\nv 1 x 0\nv 0 1 0\nf 1 2 3\n"), /tres números/)
  assert.match(bad("c.obj", "vt 0 0\n"), /ninguna cara/)
  assert.match(bad("d.obj", ""), /ninguna cara/)
  assert.match(bad("a.stl", "hola"), /no parece un STL/)
  assert.match(bad("b.stl", "solid x\nendsolid x\n"), /ninguna cara/)
  assert.match(bad("a.ply", "ply\nformat binary_little_endian 1.0\nelement vertex 90\nproperty float x\nproperty float y\nproperty float z\nend_header\nab"), /antes de tiempo/)
  assert.match(bad("b.ply", "ply\nformat ascii 1.0\nelement vertex 3\nproperty raro x\nend_header\n"), /tipo de número/)
})

test("de un OBJ entran también sus líneas y sus puntos, y se respetan sus grupos de suavizado", () => {
  const cube = "v 0 0 0\nv 1 0 0\nv 1 1 0\nv 0 1 0\nv 0 0 1\nv 1 0 1\nv 1 1 1\nv 0 1 1\n", caps = "f 4 3 2 1\nf 5 6 7 8\n", walls = "f 1 2 6 5\nf 2 3 7 6\nf 3 4 8 7\nf 4 1 5 8\n"
  const sharp = (text: string): number => { const m = evaluatedMesh(bring(put("g.obj", text)).objs[0]), o = bring("g.obj").objs[0], N = cornerNormals(m, o.smooth), at = new Map<number, number[][]>(); let n = 0; for (let k = 0; k < m.FV.length; k++) { const l = at.get(m.FV[k]) ?? []; l.push([N[k * 3], N[k * 3 + 1], N[k * 3 + 2]]); at.set(m.FV[k], l) } for (const l of at.values()) { const kinds: number[][] = []; for (const x of l) if (!kinds.some((y) => v3.dot(x as any, y as any) > 0.999)) kinds.push(x); n = Math.max(n, kinds.length) } return n }
  assert.equal(sharp(`${cube}s 1\n${caps}${walls}`), 1, "todo en un grupo: una sola normal por vértice")
  assert.equal(sharp(`${cube}s off\n${caps}${walls}`), 3, "sin grupo, en facetas")
  assert.equal(sharp(`${cube}s 1\n${caps}s 2\n${walls}`), 2, "las paredes suaves entre sí, y canto vivo con las tapas")
  const { k, r, warnings } = bring(put("mezcla.obj", `${cube}v 2 1 1\no cara\nf 1 2 3\no alambre\nl 4 5 6 4\nl -2 -1\np 1 2 3\n`), { points: 0.01 }), curves = [...k.doc.state.objects.values()].filter((o: any) => o.curve) as Obj[]
  assert.deepEqual(curves.map((o) => [o.curve!.closed, o.curve!.points.length]), [[true, 3], [false, 2]])
  assert.deepEqual(curves[1].curve!.points, [[0, -1, 1], [2, -1, 1]], "contadas desde el final, y con la Z arriba")
  assert.equal(r.curves, 2)
  assert.match(warnings.join("\n"), /3 puntos[^]*2 líneas/)
  // Solo líneas, y tantas que no caben una a una; solo vértices
  assert.ok((bring(put("sola.obj", "v 0 0 0\nv 1 0 0\nv 1 1 0\nl 1 2 3\n")).k.doc.state.objects.get("v") as Obj).curve)
  const many = bring(put("reja.obj", Array.from({ length: 900 }, (_, i) => `v ${i} 0 0\nv ${i} 5 0\nl -2 -1\n`).join(""))).objs
  assert.deepEqual([many.length, many[0].mesh!.nf], [1, 4500])
  assert.equal(bring(put("solov.obj", "v 0 0 0\nv 1 0 0\n"), { points: 0.1 }).objs[0].mesh!.nf, 8)
})

test("las curvas salen en el OBJ como líneas, y vuelven en su sitio", async () => {
  const k = fresh()
  go(k, { op: "mesh.box", name: "caja", size: 1 }, { op: "curve.create", name: "via", points: [[0, 0, 1], [1, 0, 2], [2, 0.5, 1]] }, { op: "curve.create", name: "lazo", points: [[3, 0, 0], [4, 0, 0], [4, 1, 0]], closed: true })
  const w = await k.io({ action: "export", file: "con-curvas.obj" })
  assert.deepEqual([w.objects, w.curves, w.warnings], [1, 2, undefined])
  const back = [...bring("con-curvas.obj").k.doc.state.objects.values()].filter((o: any) => o.curve) as Obj[]
  assert.deepEqual(back.map((o) => [o.curve!.closed, o.curve!.points.map((p) => (p as number[]).map((v) => Math.round(v * 1e5) / 1e5 + 0))]), [[false, [[0, 0, 1], [1, 0, 2], [2, 0.5, 1]]], [true, [[3, 0, 0], [4, 0, 0], [4, 1, 0]]]])
  // Y una sola, sin ninguna malla
  assert.equal((await k.io({ action: "export", file: "via.obj", objects: ["via"] })).curves, 1)
})
