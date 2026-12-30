// El FBX que esperan Unity, Unreal, Maya y Blender. Todos menos el último lo leen con la biblioteca de Autodesk, que no está aquí: contra ella se mide aparte.
// Estas pruebas vigilan lo que ella exige y lo que se vio fallar.

import { after, test } from "node:test"
import assert from "./asegura.ts"
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Kulture } from "../src/engine.ts"
import { type Obj, evaluatedMesh, worldMatrix } from "../src/core/doc.ts"
import { Int, type Node, n, parseFBX, writeFBX } from "../src/io/fbx.ts"
import { stateAtTime } from "../src/core/time.ts"
import { solidOf } from "../src/io/solid.ts"
import { squeezed, opened } from "../src/io/squeeze.ts"
import * as prim from "../src/mesh/primitives.ts"
import { trianglesOf } from "../src/mesh/mesh.ts"
import { triangleCorners } from "../src/mesh/uv.ts"
import { m4 } from "../src/math/vec.ts"
import { grouped } from "../src/io/block.ts"
import { evalPose } from "../src/rig/rig.ts"
import { playPose } from "../src/rig/play.ts"
import { inflateSync } from "node:zlib"

const engines: Kulture[] = [], root = mkdtempSync(join(tmpdir(), "kulture-fbx-")), folder = join(root, "proyectos")
mkdirSync(folder, { recursive: true })
const fresh = (): any => { const k = new Kulture(root); engines.push(k); return k }
after(async () => { for (const k of engines) await k.close() })
const go = (k: any, ...ops: object[]): any => { const r = k.do({ ops }); assert.ok(r.ok, JSON.stringify(r.error)); return r }
const tree = (file: string): Node => parseFBX(readFileSync(join(folder, file))).root
const child = (n: Node, name: string): Node => n.kids.find((k) => k.name === name)!
const all = (n: Node, name: string): Node[] => child(n, "Objects").kids.filter((k) => k.name === name)
const prop = (n: Node, name: string): any[] | undefined => child(n, "Properties70").kids.find((k) => k.props[0] === name)?.props.slice(4)

test("cada material con textura lleva la suya: ningún nombre de imagen repetido, y el de la textura es el de su imagen", async () => {
  const k = fresh()
  go(k, { op: "material.create", name: "ladrillo", preset: "brick" }, { op: "material.create", name: "azul", preset: "painted-metal", color: "#1040c0", wear: 0.4 }, { op: "mesh.box", name: "uno", size: 1, material: "ladrillo" }, { op: "mesh.box", name: "dos", size: 1, at: [2, 0, 0], material: "azul" })
  await k.io({ action: "export", file: "dos.fbx", textureSize: 256 })
  const t = tree("dos.fbx"), file = (n: Node, name: string): string => child(n, name).props[0] as string, videos = all(t, "Video"), names = videos.map((v) => file(v, "Filename"))
  assert.equal(new Set(names).size, names.length, `${names}`)
  assert.ok(names.length >= 6 && names.every((n) => /\.png$/.test(n)), `${names}`)
  const C = child(t, "Connections").kids.map((c) => c.props), id = (n: Node): string => String(n.props[0]), used = new Map<string, Set<string>>()
  for (const x of all(t, "Texture")) {
    const video = videos.find((v) => C.some((c) => String(c[1]) === id(v) && String(c[2]) === id(x)))!
    assert.equal(file(x, "FileName"), file(video, "Filename"), "la textura se busca por el nombre de su imagen")
    for (const c of C) if (String(c[1]) === id(x) && c[3] === "DiffuseColor") used.set(String(c[2]), new Set([...(used.get(String(c[2])) ?? []), file(x, "FileName")]))
  }
  assert.equal(new Set([...used.values()].map((s) => [...s].join())).size, 2, "cada material, una imagen de color distinta")
  // Y de vuelta: cada una con la suya, y con su metal y su rugosidad, que en un FBX van en imágenes aparte
  const b = fresh()
  go(b, { op: "object.import", file: "dos.fbx", name: "v" })
  const mats = b.ask({ what: "materials" }).materials, red = mats.find((m: any) => m.id === "v-uno"), blue = mats.find((m: any) => m.id === "v-dos"), hue = (c: string): number[] => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16))
  assert.ok(hue(red.color)[0] > hue(red.color)[2] + 40 && hue(blue.color)[2] > hue(blue.color)[0] + 60, `${red.color} ${blue.color}`)
  assert.ok(red.metallic < 0.05 && red.roughness > 0.8 && blue.metallic > 0.05 && blue.roughness < 0.6, JSON.stringify([red, blue]))
})

test("lleva las marcas sin las que la biblioteca de Autodesk lo da por estropeado", async () => {
  const k = fresh()
  go(k, { op: "mesh.box", name: "a", size: 1 }, { op: "anim.tween", target: "a", move: [1, 0, 0], start: 0, end: 1 })
  await k.io({ action: "export", file: "marcas.fbx" })
  const b = readFileSync(join(folder, "marcas.fbx")), t = tree("marcas.fbx")
  assert.equal(Buffer.from(child(t, "FileId").props[0] as Uint8Array).toString("hex"), "28b32aebb624ccc2bfc8b02aa92bfcf1")
  assert.equal(child(t, "CreationTime").props[0], "1970-01-01 10:00:00:000", "el identificador es el de esta fecha")
  assert.equal(b.subarray(b.length - 16).toString("hex"), "f85a8c6adef5d97eece90ce3758f290b")
  assert.equal((b.length - 16 - 120 - 4) % 16, 0, "el pie empieza en múltiplo de 16")
  // Una animación y su capa acaban en un hueco vacío aunque no tengan hijos
  const hollow = (name: string): boolean => { const i = b.indexOf(`${String.fromCharCode(name.length)}${name}`), end = b.readUInt32LE(i - 12); return b.subarray(end - 13, end).every((v) => v === 0) }
  assert.ok(hollow("AnimationLayer") && hollow("AnimationStack"))
  assert.equal(child(all(t, "Material")[0], "ShadingModel").props[0], "PHONG")
})

test("los materiales van y vuelven enteros: metal, vidrio con su índice, barniz, transparencia y luz, que el FBX clásico no sabe decir", async () => {
  const k = fresh(), made: Record<string, any> = { cromo: { color: "#ffffff", metallic: 1, roughness: 0.2 }, luz: { color: "#202020", emissive: "#ff8000", emissiveStrength: 3 }, vidrio: { color: "#ffffff", transmission: 1, ior: 1.33, roughness: 0.05 }, medio: { color: "#c03020", opacity: 0.4 }, laca: { color: "#c03020", coat: 0.8, coatRoughness: 0.1, roughness: 0.7 } }
  go(k, ...Object.entries(made).flatMap(([n, m], i) => [{ op: "material.create", name: n, ...m }, { op: "mesh.box", name: `p-${n}`, size: 0.5, at: [i, 0, 0], material: n }]))
  await k.io({ action: "export", file: "mats.fbx" })
  const metal = all(tree("mats.fbx"), "Material").find((m) => String(m.props[1]).startsWith("cromo"))!
  assert.deepEqual([prop(metal, "3dsMax|ClassIDa"), prop(metal, "3dsMax|Parameters|metalness"), prop(metal, "ReflectionFactor")], [[1030429932], [1], [1]])
  const b = fresh()
  go(b, { op: "object.import", file: "mats.fbx", name: "v" })
  for (const [n, m] of Object.entries(made)) for (const [key, v] of Object.entries(m)) assert.equal(b.doc.state.materials.get(`v-${n}`)[key], v, `${n}.${key}`)
})

test("un phong de otro programa no se vuelve metal por su reflejo, y el material de verdad de 3ds Max y de Maya se lee", () => {
  const k = fresh(), P = (list: [string, ...(number | string)[]][]): string => list.map(([n, ...v]) => `P: "${n}", "", "", "",${v.join(",")}`).join("\n")
  const text = (creator: string, props: string): string => `; FBX 7.4.0 project file\nFBXHeaderExtension:  {\nFBXVersion: 7400\nCreator: "${creator}"\n}\nObjects:  {\nGeometry: 11, "Geometry::", "Mesh" {\nVertices: *9 {\na: 0,0,0,100,0,0,0,100,0\n}\nPolygonVertexIndex: *3 {\na: 0,1,-3\n}\n}\nModel: 1, "Model::t", "Mesh" {\n}\nMaterial: 5, "Material::m", "" {\nShadingModel: "phong"\nProperties70:  {\n${props}\n}\n}\n}\nConnections:  {\nC: "OO",1,0\nC: "OO",11,1\nC: "OO",5,1\n}\n`
  const read = (name: string, creator: string, props: string): any => { writeFileSync(join(folder, `${name}.fbx`), text(creator, props)); go(k, { op: "object.import", file: `${name}.fbx`, name }); return k.doc.state.materials.get(`${name}-m`) }
  assert.equal(read("maya", "FBX SDK/FBX Plugins version 2020.3", P([["ReflectionFactor", 0.5], ["DiffuseColor", 1, 0, 0]])).metallic, 0)
  const arnold = read("arnold", "FBX SDK/FBX Plugins version 2020.3", P([["ReflectionFactor", 0.5], ["Maya|baseColor", 0, 1, 0], ["Maya|metalness", 0.9], ["Maya|specularRoughness", 0.25], ["Maya|transmission", 0.5]]))
  assert.deepEqual([arnold.color, arnold.metallic, arnold.roughness, arnold.transmission], ["#00ff00", 0.9, 0.25, 0.5])
})

test("un FBX de los de antes de 2011, que llama a cada cosa por su nombre, también entra", () => {
  const k = fresh()
  writeFileSync(join(folder, "viejo.fbx"), `; FBX 6.1.0 project file\nFBXHeaderExtension:  {\nFBXHeaderVersion: 1003\nFBXVersion: 6100\n}\nObjects:  {\nModel: "Model::pata", "Mesh" {\nVersion: 232\nProperties60:  {\nProperty: "Lcl Translation", "Lcl Translation", "A+",100,0,0\n}\nVertices: 0,0,0,100,0,0,100,100,0,0,100,0\nPolygonVertexIndex: 0,1,2,-4\nLayerElementMaterial: 0 {\nMappingInformationType: "AllSame"\nReferenceInformationType: "IndexToDirect"\nMaterials: 0\n}\n}\nMaterial: "Material::rojo", "" {\nShadingModel: "lambert"\nProperties60:  {\nProperty: "DiffuseColor", "ColorRGB", "",1,0,0\n}\n}\n}\nConnections:  {\nConnect: "OO", "Model::pata", "Model::Scene"\nConnect: "OO", "Material::rojo", "Model::pata"\n}\n`)
  const r = go(k, { op: "object.import", file: "viejo.fbx", name: "v" })
  assert.deepEqual(r.results[0].size, [1, 0, 1])
  assert.equal(k.doc.state.materials.get("v-rojo").color, "#ff0000")
})

test("los cantos suaves y los vivos van dichos, que es lo que pide Unreal: todo suave, todo en facetas y mezclado", async () => {
  const k = fresh()
  go(k, { op: "mesh.sphere", name: "bola", radius: 0.5, segments: 12, rings: 8, smooth: 180 }, { op: "mesh.box", name: "dado", size: 1, at: [2, 0, 0], smooth: 0 }, { op: "mesh.cylinder", name: "lata", radius: 0.5, height: 1, segments: 24, at: [4, 0, 0], smooth: 40 })
  await k.io({ action: "export", file: "cantos.fbx" })
  const by = new Map(all(tree("cantos.fbx"), "Geometry").map((g) => [String(g.props[1]).split("\0")[0], g])), how = (name: string): [string, number[], Node] => { const l = child(by.get(name)!, "LayerElementSmoothing"); return [child(l, "MappingInformationType").props[0] as string, Array.from(child(l, "Smoothing").props[0] as Int32Array), by.get(name)!] }
  const [m1, s1] = how("bola"), [m2, s2] = how("dado"), [m3, s3, g3] = how("lata")
  assert.ok(m1 === "ByPolygon" && s1.every((v) => v === 1) && m2 === "ByEdge" && s2.length === 12 && s2.every((v) => v === 0))
  // Una lata: 24 cantos suaves en el costado, y los 48 de las tapas vivos
  assert.deepEqual([m3, s3.filter((v) => v).length, s3.filter((v) => !v).length, (child(g3, "Edges").props[0] as Int32Array).length], ["ByEdge", 24, 48, 72])
  // Y de vuelta se ven igual
  const b = fresh()
  go(b, { op: "object.import", file: "cantos.fbx", name: "v" })
  for (const [id, lo, hi] of [["bola", 60, 180], ["dado", 0, 0], ["lata", 16, 89]] as const) { const o = [...b.doc.state.objects.values()].find((x: any) => x.id.startsWith(id)) as Obj; assert.ok(o.smooth >= lo && o.smooth <= hi && !o.mesh!.soft, `${id}: ${o.smooth}`) }
})

test("una cara partida en dos sitios del atlas sale en triángulos, y las demás, enteras; en espejo sigue mirando hacia fuera", () => {
  const mesh = prim.box([1, 1, 1]), tri = trianglesOf(mesh, 30), corner = triangleCorners(mesh, tri), uv = Float32Array.from(corner, () => 0)
  const flat = new Float32Array(corner.length * 2).map((_, i) => (corner[i >> 1] * 7 + (i & 1) * 3) / 200)
  // El segundo triángulo de la cara 2, en otro sitio
  const t = tri.triFace.lastIndexOf(2)
  for (let i = t * 6; i < t * 6 + 6; i++) flat[i] += 0.3
  for (const world of [m4.identity(), m4.scaling([-1, 1, 1])]) {
    const s = solidOf({ mesh, smooth: 30, tri, world, slots: [0], atlas: { uv: flat } }), sizes = Array.from({ length: s.FO.length - 1 }, (_, f) => s.FO[f + 1] - s.FO[f]).sort()
    assert.deepEqual(sizes, [3, 3, 4, 4, 4, 4, 4])
    let volume = 0
    for (let f = 0; f + 1 < s.FO.length; f++) for (let k = s.FO[f] + 1; k + 1 < s.FO[f + 1]; k++) { const [a, b, c] = [s.FV[s.FO[f]], s.FV[k], s.FV[k + 1]].map((v) => [s.P[v * 3], s.P[v * 3 + 1], s.P[v * 3 + 2]]); volume += (a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6 }
    assert.ok(Math.abs(volume - 1) < 1e-9, `${volume}`)
    // Cada normal mira hacia fuera de su cara
    for (let k = 0; k < s.FV.length; k++) { const n = s.normals.where[k] * 3, v = s.FV[k] * 3; assert.ok(s.normals.D[n] * s.P[v] + s.normals.D[n + 1] * s.P[v + 1] + s.normals.D[n + 2] * s.P[v + 2] > 0.49) }
  }
  assert.ok(uv.length)
})

test("comprimir a trozos da lo mismo que zlib, y abrir varias a la vez no se fía de lo que dicen medir", () => {
  const big = Float64Array.from({ length: 400_000 }, (_, i) => Math.fround(Math.sin(i / 50))), small = Int32Array.from({ length: 900 }, (_, i) => i), [a, b] = squeezed([big, small])
  assert.ok(inflateSync(a).equals(Buffer.from(big.buffer)) && inflateSync(b).equals(Buffer.from(small.buffer)))
  const [x, y, z] = opened([{ bytes: a, raw: big.byteLength }, { bytes: b, raw: small.byteLength }, { bytes: b, raw: 4e8 }])
  assert.ok(Buffer.from(x!).equals(Buffer.from(big.buffer)) && Buffer.from(y!).equals(Buffer.from(small.buffer)) && z === null)
  assert.equal(opened([{ bytes: a.subarray(0, 5000), raw: big.byteLength }])[0], null)
})

test("la cámara que cambia de lente y la luz que baja se mueven también en el FBX", async () => {
  const k = fresh()
  go(k, { op: "mesh.box", name: "a", size: 1 }, { op: "camera.create", name: "camara", at: [3, -4, 2], lookAt: [0, 0, 0], lens: 50 }, { op: "light.create", name: "foco", type: "spot", at: [2, -2, 3], lookAt: [0, 0, 1], power: 200 }, { op: "anim.tween", target: "camara", lens: 85, start: 0, end: 1 }, { op: "anim.tween", target: "foco", power: 50, start: 0, end: 1 })
  await k.io({ action: "export", file: "lente.fbx", lights: true })
  const t = tree("lente.fbx"), C = child(t, "Connections").kids.map((c) => c.props), node = (prop: string): Node => { const c = C.find((c) => c[3] === prop)!, at = C.find((x) => String(x[2]) === String(c[1]))!; return all(t, "AnimationCurve").find((n) => String(n.props[0]) === String(at[1]))! }
  const V = (n: Node): number[] => Array.from(child(n, "KeyValueFloat").props[0] as Float32Array), lens = V(node("FocalLength")), light = V(node("Intensity"))
  assert.ok(Math.abs(lens[0] - 50) < 0.01 && Math.abs(lens.at(-1)! - 85) < 0.01, `${lens[0]} ${lens.at(-1)}`)
  assert.ok(Math.abs(light[0] / light.at(-1)! - 4) < 0.01, `${light[0]} ${light.at(-1)}`)
})

test("al exportar sin terminación se le pone la suya, y si no casa con el formato se dice", async () => {
  const k = fresh()
  go(k, { op: "mesh.box", name: "a", size: 1 })
  const made: string[] = []
  for (const format of ["glb", "fbx", "usdz", "obj", "stl", "3mf", "ply"]) made.push((await k.io({ action: "export", format, file: "sale/mesa" })).file)
  assert.equal(new Set(made).size, 7)
  assert.ok(made.every((f, i) => f.endsWith(`mesa.${["glb", "fbx", "usdz", "obj", "stl", "3mf", "ply"][i]}`)), `${made}`)
  assert.ok((await k.io({ action: "export", file: "sale/mesa" })).file.endsWith("mesa.glb"), "sin decir nada, glb")
  assert.equal((await k.io({ action: "export", file: "sale/mesa.glb" })).replaced, true)
  assert.ok((await k.io({ action: "export", format: "stl", file: "mesa.v2" })).file.endsWith("mesa.v2.stl"))
  assert.throws(() => k.io({ action: "export", format: "glb", file: "mesa.obj" }), (e: any) => e.code === "bad_params" && /acaba en \.obj/.test(e.message) && e.details.example.file === "mesa.glb")
  assert.throws(() => k.io({ action: "export", file: "mesa.abc" }), /Formato desconocido/)
})

test("la caja de una malla enorme sale igual de una pasada que buscando sus extremos", () => {
  const k = fresh()
  go(k, { op: "mesh.sphere", name: "g", radius: 1, segments: 720, rings: 300, at: [1, 2, 3], rotate: [20, 30, 40] })
  const o = k.doc.state.objects.get("g") as Obj, W = worldMatrix(k.doc.state, o), P = evaluatedMesh(o).P, { min, max } = k.ask({ what: "object", id: "g" })
  const hi = [0, 1, 2].map((c) => { let m = -Infinity; for (let i = 0; i < P.length; i += 3) m = Math.max(m, m4.point(W, [P[i], P[i + 1], P[i + 2]])[c]); return m })
  assert.ok(P.length > 6e5 && hi.every((v, c) => Math.abs(v - max[c]) < 1e-3) && min[0] < -0.99 + 1, `${hi} ${max}`)
})

/** Un muñeco de palo con la cadera y la columna sin nada que mover, que es como sale cualquiera hecho de piezas. */
const STICK = [
  { op: "rig.create", name: "ana", limits: false, bones: [{ name: "cadera", head: [0, 0, 1], tail: [0, 0, 1.1] }, { name: "columna", parent: "cadera", head: [0, 0, 1.1], tail: [0, 0, 1.4] }, { name: "cabeza", parent: "columna", head: [0, 0, 1.4], tail: [0, 0, 1.7] }, ...[[1, "l"], [-1, "r"]].flatMap(([s, x]) => [{ name: `muslo.${x}`, parent: "cadera", head: [0.1 * (s as number), 0, 1], tail: [0.1 * (s as number), 0, 0.5] }, { name: `pierna.${x}`, parent: `muslo.${x}`, head: [0.1 * (s as number), 0, 0.5], tail: [0.1 * (s as number), 0, 0.05] }])] },
  { op: "anim.create", target: "ana", name: "saluda", duration: 1, loop: false }, ...[{}, { "muslo.l": { rotate: [40, 0, 0] }, columna: { rotate: [0, 25, 0] } }, { "pierna.l": { rotate: [-50, 0, 0] } }].flatMap((bones, i) => [{ op: "rig.pose", target: "ana", reset: true, ...(i ? { bones } : {}) }, { op: "anim.key", target: "ana", clip: "saluda", time: i / 2 }]), { op: "rig.pose", target: "ana", reset: true },
]
/** Dónde está cada hueso en un instante de una animación. */
const joints = (k: any, clip: string, t: number): Map<string, number[]> => { const o = [...k.doc.state.objects.values()].find((x: any) => x.rig) as Obj, p = evalPose(o.rig!.bones, playPose(o.rig!, o.rig!.clips[clip], t)), W = worldMatrix(k.doc.state, o); return new Map(o.rig!.bones.map((b, i) => [b.source ?? b.name, m4.point(W, p.head[i])])) }

test("un personaje vuelve entero: los huesos que no mueven ningún vértice son del mismo esqueleto", async () => {
  const k = fresh()
  go(k, ...STICK, ...["cabeza", "muslo.l", "muslo.r", "pierna.l", "pierna.r"].flatMap((b, i) => [{ op: "mesh.box", name: `pieza ${i}`, size: 0.1, at: [i ? (i % 2 ? 0.1 : -0.1) : 0, 0, i ? (i < 3 ? 0.75 : 0.3) : 1.55] }, { op: "rig.bind", target: `pieza ${i}`, rig: "ana", mode: "rigid", bone: b }]))
  for (const f of ["fbx", "glb"]) {
    await k.io({ action: "export", file: `ana.${f}` })
    const b = fresh(), r = go(b, { op: "object.import", file: `ana.${f}`, name: "v" }).results[0]
    assert.deepEqual(r.skeletons.map((s: any) => s.bones), [7], f)
    const bones = [...b.doc.state.objects.values()].find((o: any) => o.rig).rig.bones
    assert.deepEqual(bones.map((x: any) => `${x.name}<${x.parent}`), ["cadera<null", "columna<cadera", "cabeza<columna", "muslo.l<cadera", "pierna.l<muslo.l", "muslo.r<cadera", "pierna.r<muslo.r"], f)
  }
})

test("un movimiento suelto, sin malla, sale y entra en FBX y en GLB con sus huesos y donde estaban", async () => {
  const k = fresh()
  go(k, ...STICK, { op: "object.transform", target: "ana", move: [0.3, -0.2, 0], rotate: [0, 0, 30] })
  for (const f of ["fbx", "glb"]) {
    const w = await k.io({ action: "export", file: `solo.${f}` })
    assert.deepEqual([w.objects, w.skeletons, w.animations], [0, 1, 1], f)
    const b = fresh(), r = go(b, { op: "object.import", file: `solo.${f}`, name: "v" }).results[0]
    assert.equal(r.skeletons[0].bones, 7, f)
    for (const t of [0, 0.5, 1]) { const A = joints(k, "saluda", t), B = joints(b, "saluda", t); for (const [n, p] of A) assert.ok(Math.hypot(...p.map((v, i) => v - B.get(n)![i])) < 1e-3, `${f} ${t} ${n}: ${p} y ${B.get(n)}`) }
  }
  // Uno de otro programa que no dice cuáles son huesos: nodos vacíos que giran
  const node = (name: string, y: number, children?: number[]): object => ({ name, translation: [0, y, 0], ...(children ? { children } : {}) }), data = Buffer.from(new Float32Array([0, 1, 0, 0, 0, 1, 0, 0, Math.SQRT1_2, Math.SQRT1_2]).buffer)
  writeFileSync(join(folder, "vacios.gltf"), JSON.stringify({ asset: { version: "2.0" }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ name: "Armature", children: [1] }, node("a", 1, [2]), node("b", 0.5, [3]), node("c", 0.5)], buffers: [{ byteLength: 40, uri: `data:application/octet-stream;base64,${data.toString("base64")}` }], bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 8 }, { buffer: 0, byteOffset: 8, byteLength: 32 }], accessors: [{ bufferView: 0, componentType: 5126, count: 2, type: "SCALAR", min: [0], max: [1] }, { bufferView: 1, componentType: 5126, count: 2, type: "VEC4" }], animations: [{ name: "gira", samplers: [{ input: 0, output: 1 }], channels: [{ sampler: 0, target: { node: 1, path: "rotation" } }, { sampler: 0, target: { node: 2, path: "rotation" } }] }] }))
  assert.equal(go(fresh(), { op: "object.import", file: "vacios.gltf" }).results[0].skeletons[0].bones, 3)
  // O que lo dice, pero ni se mueve ni cuenta cómo estaba al atarse
  writeFileSync(join(folder, "quietos.gltf"), JSON.stringify({ asset: { version: "2.0" }, scene: 0, scenes: [{ nodes: [0] }], skins: [{ joints: [0, 1] }], nodes: [node("a", 1, [1]), node("b", 0.5)] }))
  assert.equal(go(fresh(), { op: "object.import", file: "quietos.gltf" }).results[0].skeletons[0].bones, 2)
  // Y si de verdad no hay nada, se dice sin echarle la culpa al archivo
  writeFileSync(join(folder, "nada.gltf"), JSON.stringify({ asset: { version: "2.0" }, scenes: [{ nodes: [0] }], nodes: [{ name: "x" }] }))
  const e = fresh().do({ ops: [{ op: "object.import", file: "nada.gltf" }] }).error
  assert.ok(e.code === "no_effect" && !/estropeado/.test(e.message), JSON.stringify(e))
})

test("sin normales, los grupos de suavizado de 3ds Max dicen qué cantos son vivos", () => {
  const P = new Float64Array([0, 0, 0, 1, 0, 0, 1, 0, 1, 0, 0, 1, 1, 1, 0, 1, 1, 1]), FO = Int32Array.of(0, 4, 8), FV = Int32Array.of(0, 1, 2, 3, 1, 4, 5, 2)
  // Dos caras a escuadra: con un grupo en común, suaves; sin él, no
  const mid = Math.SQRT1_2
  for (const [a, b, want] of [[1, 3, [mid, -mid, 0]], [1, 2, [0, -1, 0]]] as [number, number, number[]][]) { const N = grouped(P, FO, FV, Int32Array.of(a, b), true); assert.ok(want.every((v, c) => Math.abs(N[3 + c] - v) < 1e-6), `${a} ${b}: ${N.slice(3, 6)}`) }
})

test("una animación en dos capas: lo de encima se suma, o lo tapa, tanto como pese", async () => {
  const k = fresh()
  go(k, { op: "mesh.box", name: "caja", size: 1 }, { op: "anim.keys", target: "caja", keys: [{ time: 0, position: [0, 0, 0], rotation: [0, 0, 0], ease: "linear" }, { time: 1, position: [2, 0, 0], rotation: [0, 0, 40], ease: "linear" }] })
  await k.io({ action: "export", file: "una.fbx" })
  const root = tree("una.fbx"), O = child(root, "Objects"), C = child(root, "Connections"), stack = all(root, "AnimationStack")[0], layer = all(root, "AnimationLayer")[0], id = (n: Node): bigint => n.props[0] as bigint, nodes = all(root, "AnimationCurveNode"), box = all(root, "Model").find((m) => String(m.props[1]).startsWith("caja"))!
  // Otra capa con las mismas curvas: su nodo de curvas, colgado de ella y de la caja
  const twin = (mode: number, weight: number): Buffer => {
    const next = 900_000n, two = n("AnimationLayer", [next, "encima\\0\\x01AnimLayer", ""], [n("Properties70", [], [n("P", ["Weight", "Number", "", "A", weight]), n("P", ["BlendMode", "enum", "", "", new Int(mode) as any])])]), objects = [...O.kids, two], links = [...C.kids, n("C", ["OO", next, id(stack)])]
    nodes.forEach((c, i) => { const own = next + 1n + BigInt(i); objects.push({ ...c, props: [own, ...c.props.slice(1)] }); links.push(n("C", ["OO", own, next])); for (const l of C.kids) { if (l.props[1] === id(c) && l.props[2] === id(box)) links.push(n("C", ["OP", own, id(box), l.props[3]])); if (l.props[2] === id(c)) links.push(n("C", ["OP", l.props[1], own, l.props[3]])) } })
    return writeFBX(root.kids.map((x) => (x === O ? { ...O, kids: objects } : x === C ? { ...C, kids: links } : x)))
  }
  assert.ok(id(layer) > 0n)
  for (const [mode, weight, x, turn] of [[0, 100, 4, 80], [0, 50, 3, 60], [1, 100, 2, 40]] as number[][]) {
    writeFileSync(join(folder, "dos-capas.fbx"), twin(mode, weight))
    const b = fresh()
    go(b, { op: "object.import", file: "dos-capas.fbx", name: "v" })
    const [was, W] = [0, 1].map((t) => { const s = stateAtTime(b.doc.state, t); return worldMatrix(s, [...s.objects.values()].find((o: any) => o.mesh) as Obj) })
    assert.ok(Math.abs(W[12] - was[12] - x) < 1e-3, `modo ${mode}, ${weight} %: ${W[12] - was[12]}`)
    assert.ok(Math.abs((Math.atan2(W[1], W[0]) * 180) / Math.PI - turn) < 0.05, `modo ${mode}, ${weight} %: ${(Math.atan2(W[1], W[0]) * 180) / Math.PI}`)
  }
})

test("una textura girada, movida y ampliada entra igual de puesta", async () => {
  const k = fresh()
  go(k, { op: "material.create", name: "tela", preset: "fabric" }, { op: "mesh.plane", name: "p", size: 1, material: "tela" })
  await k.io({ action: "export", file: "tela.fbx", textureSize: 256 })
  const root = tree("tela.fbx"), O = child(root, "Objects"), uvOf = (file: string): Float32Array => { const b = fresh(); go(b, { op: "object.import", file, name: "v" }); return ([...b.doc.state.objects.values()].find((o: any) => o.mesh) as Obj).uv!.data }, plain = uvOf("tela.fbx")
  const at = [0.2, 0.1], size = 2, turn = (30 * Math.PI) / 180, kids = O.kids.map((x) => (x.name === "Texture" ? { ...x, kids: x.kids.map((c) => (c.name === "Properties70" ? { ...c, kids: [...c.kids, ...([["Translation", at[0], at[1], 0], ["Scaling", size, size, 1], ["Rotation", 0, 0, 30]] as const).map(([name, ...v]) => n("P", [name, "Vector", "", "A", ...v]))] } : c)) } : x))
  writeFileSync(join(folder, "tela-girada.fbx"), writeFBX(root.kids.map((x) => (x === O ? { ...O, kids } : x))))
  const now = uvOf("tela-girada.fbx")
  assert.equal(now.length, plain.length)
  for (let i = 0; i < now.length; i += 2) {
    // De la malla a la textura: se deshacen el sitio, el giro y el tamaño, en ese orden
    const x = plain[i] - at[0], y = plain[i + 1] - at[1], want = [(Math.cos(turn) * x + Math.sin(turn) * y) / size, (Math.cos(turn) * y - Math.sin(turn) * x) / size]
    assert.ok(Math.hypot(now[i] - want[0], now[i + 1] - want[1]) < 1e-5, `${i}: ${now.slice(i, i + 2)} y ${want}`)
  }
})

test("de las animaciones de un esqueleto suena primero una que lo dobla: Blender le apunta también las de los demás", async () => {
  const k = fresh()
  go(k, ...STICK.slice(0, 1), { op: "anim.create", target: "ana", name: "de otro", duration: 1, loop: false }, { op: "anim.key", target: "ana", clip: "de otro", time: 0 }, { op: "rig.pose", target: "ana", bones: { cadera: { move: [0, 0.5, 0] } } }, { op: "anim.key", target: "ana", clip: "de otro", time: 1 }, { op: "rig.pose", target: "ana", reset: true }, ...STICK.slice(1))
  await k.io({ action: "export", file: "dos-animaciones.fbx" })
  const b = fresh()
  go(b, { op: "object.import", file: "dos-animaciones.fbx", name: "v" })
  assert.deepEqual(Object.keys([...b.doc.state.objects.values()].find((o: any) => o.rig).rig.clips), ["saluda", "de otro"])
})

test("el sitio de cada imagen está declarado en su material: si no, Unity y Unreal no hacen caso de la imagen", async () => {
  const k = fresh()
  go(k, { op: "material.create", name: "gastado", preset: "worn-steel", emissive: "#ff8800", emissiveStrength: 2 }, { op: "layer.add", material: "gastado", name: "brasa", set: { emissiveStrength: 6 }, mask: { noise: { size: 0.1 }, coverage: 0.3 } }, { op: "mesh.box", name: "caja", size: [1, 1, 1], material: "gastado" })
  await k.io({ action: "export", format: "fbx", file: "sitios" })
  const all = tree("sitios.fbx"), objects = child(all, "Objects"), links = child(all, "Connections").kids.map((c) => c.props.map((p: any) => p?.v ?? p)), mats = objects.kids.filter((o) => o.name === "Material")
  let seen = 0
  for (const m of mats) {
    const id = String((m.props[0] as any)?.v ?? m.props[0]), set = new Map(child(m, "Properties70").kids.map((p) => [String(p.props[0]), p.props.map(String)]))
    for (const [kind, , to, slot] of links) if (kind === "OP" && String(to) === id && String(slot).startsWith("3dsMax|")) { seen++; assert.equal(set.get(String(slot))?.[1], "Reference", `${slot} no está declarado`) }
  }
  assert.ok(seen >= 4, `${seen} imágenes`)
})
