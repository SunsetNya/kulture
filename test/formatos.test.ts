// FBX, USDZ, 3MF y PLY: que lo que sale entre otra vez igual, en cada instante y con sus caras enteras, y que lo entienda alguien que no somos
// nosotros (los lectores de three.js). Contra Blender se mide aparte.

import { after, test } from "node:test"
import assert from "./asegura.ts"
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { deflateSync } from "node:zlib"
import { FBXLoader } from "three/examples/jsm/loaders/FBXLoader.js"
import { USDLoader } from "three/examples/jsm/loaders/USDLoader.js"
import * as THREE from "three"
import { Kulture } from "../src/engine.ts"
import { type Obj, type State, evaluatedMesh, isShown, worldMatrix } from "../src/core/doc.ts"
import { stateAtTime, timeLength } from "../src/core/time.ts"
import { type Vec3, m4, v3 } from "../src/math/vec.ts"
import { angles } from "../src/io/fbx-out.ts"
import { parseFBX, writeFBX } from "../src/io/fbx.ts"
import { unzip } from "../src/io/zipfile.ts"
import { qaxis, qmul, qrot } from "../src/rig/rig.ts"

const engines: Kulture[] = [], root = mkdtempSync(join(tmpdir(), "kulture-")), folder = join(root, "proyectos")
mkdirSync(folder, { recursive: true })
const fresh = (): any => { const k = new Kulture(root); engines.push(k); return k }
after(async () => { for (const k of engines) await k.close() })
const go = (k: any, ...ops: object[]): any => { const r = k.do({ ops }); assert.ok(r.ok, JSON.stringify(r.error)); return r }
const points = (s: State, o: Obj): Vec3[] => { const m = evaluatedMesh(o), W = worldMatrix(s, o); return Array.from({ length: m.nv }, (_, v) => m4.point(W, m.vert(v))) }
const box = (P: readonly Vec3[]): Vec3[] => [Math.min, Math.max].map((f) => [0, 1, 2].map((c) => P.reduce((m, p) => f(m, p[c]), f === Math.min ? Infinity : -Infinity)) as Vec3)
/** Lo más lejos que queda un punto de una lista del más cercano de la otra. */
const apart = (A: readonly Vec3[], B: readonly Vec3[]): number => A.reduce((m, a) => Math.max(m, B.reduce((n, b) => Math.min(n, v3.dist(a, b)), Infinity)), 0)

/** Una escena con de todo: lo que cuelga y se mueve, un esqueleto que dobla, un gesto, copias, cámara y luz. */
function scene(k: any): void {
  go(k, { op: "mesh.box", name: "caja", size: 0.4, at: [1.2, 0, 0.2], rotate: [10, 20, 30] }, { op: "mesh.cylinder", name: "tapa", radius: 0.1, height: 0.3, segments: 9, at: [1.2, 0.1, 0.55], parent: "caja" }, { op: "material.create", name: "rojo", color: "#c03020", roughness: 0.3, metallic: 0.6 }, { op: "material.assign", target: "caja", material: "rojo" },
    { op: "anim.tween", target: "caja", move: [0, 0.5, 0.6], turn: 200, start: 0.2, end: 0.9 },
    { op: "mesh.cylinder", name: "tubo", radius: 0.1, height: 1.2, segments: 8, at: [0, 0, 0.6] }, { op: "mesh.refine", target: "tubo", size: 0.25 }, { op: "rig.create", name: "huesos", bones: [{ name: "a", parent: null, head: [0, 0, 0], tail: [0, 0, 0.6] }, { name: "b", parent: "a", head: [0, 0, 0.6], tail: [0, 0, 1.2] }] }, { op: "rig.bind", target: "tubo", rig: "huesos", volume: false },
    { op: "anim.create", target: "huesos", name: "dobla", duration: 1 }, { op: "anim.key", target: "huesos", clip: "dobla", time: 0 }, { op: "rig.pose", target: "huesos", bones: { b: { rotate: [50, 0, 20] } } }, { op: "anim.key", target: "huesos", clip: "dobla", time: 1 }, { op: "rig.pose", target: "huesos", reset: true },
    { op: "mesh.sphere", name: "bola", radius: 0.25, segments: 10, rings: 8, at: [-1.2, 0, 0.25] }, { op: "morph.make", target: "bola", morph: "alta", weight: 0, ops: [{ op: "mesh.transform", scale: [1, 1, 1.8] }] }, { op: "sculpt.grab", target: "bola", from: [-1.2, 0, 0.5], to: [-1.2, 0, 0.5001], radius: 0.05 }, { op: "morph.make", target: "bola", morph: "pico", weight: 0, ops: [{ op: "sculpt.grab", from: [-1.2, 0, 0.5], to: [-1.2, 0, 0.8], radius: 0.1 }] },
    { op: "anim.tween", target: "bola", morph: { alta: 1 }, start: 0.1, end: 0.8 }, { op: "anim.tween", target: "bola", morph: { pico: 1 }, start: 0.5, end: 1, name: "punta" }, { op: "object.transform", target: "huesos", set: { position: [0.3, 0.2, 0], rotation: [0, 0, 35] } },
    { op: "camera.create", name: "camara", at: [3, -4, 2], lookAt: [0, 0, 0.8], lens: 50 }, { op: "light.create", name: "foco", type: "spot", at: [2, -2, 3], lookAt: [0, 0, 1], power: 200 })
  const o = k.doc.state.objects.get("huesos")
  if (!o.motion?.plays?.length) go(k, { op: "anim.play", target: "huesos", clip: "dobla" })
}
const TIMES = [0, 0.3, 0.55, 0.8, 1]

for (const ext of ["fbx", "usdz"]) test(`un ${ext.toUpperCase()} de una escena entera vuelve igual: cada vértice, en cada instante, con sus caras, su cámara y su color`, async () => {
  const k = fresh()
  scene(k)
  const r = await k.io({ action: "export", file: `ida.${ext}`, lights: true })
  assert.deepEqual([r.ok, r.format, r.skeletons, r.animations, r.cameras], [true, ext, 1, 2, 1], JSON.stringify(r))
  const b = fresh()
  const got = go(b, { op: "object.import", file: `ida.${ext}`, cameras: true, lights: true }), S = b.doc.state as State, A = k.doc.state as State, find = (name: string): Obj => [...S.objects.values()].find((o) => o.id.startsWith(name) && o.mesh)!
  assert.ok(!got.warnings?.length, `${got.warnings}`)
  assert.ok(Math.abs(timeLength(S) - timeLength(A)) < 0.01, `dura ${timeLength(S)}`)
  // Al importar se centra sobre el suelo: ese desplazamiento, el mismo para todo
  const lay = (s: State, names: string[]): Vec3[] => names.flatMap((n) => points(s, s.objects.get(n)!)), was = box(lay(A, ["caja", "tapa", "tubo", "bola"])), now = box(["caja", "tapa", "tubo", "bola"].flatMap((n) => points(S, find(n)))), shift = v3.sub(now[0], was[0])
  for (const t of TIMES) {
    const a = stateAtTime(A, t), s = stateAtTime(S, t)
    for (const name of ["caja", "tapa", "tubo", "bola"]) { const P = points(a, a.objects.get(name)!).map((p) => v3.add(p, shift)), Q = points(s, s.objects.get(find(name).id)!), d = apart(P, Q); assert.ok(d < 1e-3, `${name} a los ${t} s se aparta ${d}`) }
  }
  for (const name of ["caja", "tapa", "tubo", "bola"]) assert.equal(evaluatedMesh(find(name)).nf, evaluatedMesh(A.objects.get(name)!).nf, `${name} conserva sus caras`)
  const cam = [...S.objects.values()].find((o) => o.camera)!, look = (s: State, o: Obj): Vec3 => v3.norm(m4.dir(worldMatrix(s, o), [0, 0, -1]))
  assert.ok(v3.dot(look(S, cam), look(A, A.objects.get("camara")!)) > 0.99999 && Math.abs(cam.camera!.lens - 50) < 0.1, "la cámara mira igual")
  const lamp = [...S.objects.values()].find((o) => o.light)!
  assert.ok(lamp.light!.type === "spot" && Math.abs(lamp.light!.power - 200) < 1 && v3.dot(look(S, lamp), look(A, A.objects.get("foco")!)) > 0.99999, `el foco: ${lamp.light!.power} W`)
  const red = S.materials.get(find("caja").materials[0])!
  assert.ok(red.color === "#c03020" && Math.abs(red.roughness - 0.3) < 0.01 && Math.abs(red.metallic - 0.6) < 0.01, JSON.stringify(red))
})

test("lo entienden otros: three.js lee nuestro FBX y nuestro USDZ y encuentra cada cosa en su sitio", async () => {
  const k = fresh()
  scene(k)
  const A = k.doc.state as State, UP = (p: Vec3): Vec3 => [p[0], p[2], -p[1]]
  await k.io({ action: "export", file: "otros.fbx" })
  await k.io({ action: "export", file: "otros.usdz" })
  const gather = (group: THREE.Object3D, name: string, size: number): Vec3[] => { const out: Vec3[] = []; group.updateMatrixWorld(true); group.traverse((o: any) => { if (!o.isMesh || !(o.name.startsWith(name) || (o.parent?.name.startsWith(name) && !["caja", "tapa", "bola", "tubo"].some((x) => o.name.startsWith(x))))) return; const P = o.geometry.getAttribute("position"), v = new THREE.Vector3(); for (let i = 0; i < P.count; i++) { o.getVertexPosition(i, v); v.applyMatrix4(o.matrixWorld); out.push([v.x * size, v.y * size, v.z * size]) } }); return out }
  // Para la cámara mira cuánto mide la ventana
  Object.assign(globalThis, { window: { innerWidth: 1, innerHeight: 1 } })
  const fbx = new FBXLoader().parse(new Uint8Array(readFileSync(join(folder, "otros.fbx"))).buffer as ArrayBuffer, "")
  assert.deepEqual(fbx.animations.map((a) => a.name).sort(), ["dobla", "escena"])
  assert.ok(fbx.animations.every((a) => Math.abs(a.duration - 1) < 0.01))
  for (const name of ["caja", "tapa", "bola", "tubo"]) { const P = points(A, A.objects.get(name)!).map(UP), Q = gather(fbx, name, 0.01), d = Math.max(apart(P, Q), apart(Q, P)); assert.ok(Q.length && d < 1e-4, `FBX, ${name}: ${Q.length} puntos, ${d}`) }
  const usd = new USDLoader().parse(new Uint8Array(readFileSync(join(folder, "otros.usdz"))).buffer as ArrayBuffer) as unknown as THREE.Object3D
  for (const name of ["caja", "tapa"]) { const P = points(A, A.objects.get(name)!).map(UP), Q = gather(usd, name, 1), d = apart(P, Q); assert.ok(Q.length && d < 1e-4, `USD, ${name}: ${Q.length} puntos, ${d}`) }
})

test("el USDZ cumple lo que pide el formato: sin comprimir, cada archivo en múltiplo de 64 y la escena la primera", async () => {
  const k = fresh()
  scene(k)
  go(k, { op: "material.create", name: "ladrillo", preset: "brick" }, { op: "material.assign", target: "bola", material: "ladrillo" })
  await k.io({ action: "export", file: "norma.usdz", textureSize: 256 })
  const b = readFileSync(join(folder, "norma.usdz")), names: string[] = []
  for (let at = 0; b.readUInt32LE(at) === 0x04034b50; ) { const n = b.readUInt16LE(at + 26), x = b.readUInt16LE(at + 28), start = at + 30 + n + x; names.push(b.toString("utf8", at + 30, at + 30 + n)); assert.equal(b.readUInt16LE(at + 8), 0, "sin comprimir"); assert.equal(start % 64, 0, `${names.at(-1)} empieza en ${start}`); at = start + b.readUInt32LE(at + 18) }
  assert.equal(names[0], "escena.usda")
  assert.ok(names.filter((x) => /\.png$/.test(x)).length >= 3, `${names}`)
  const text = unzip(b).get("escena.usda")!().toString("utf8")
  for (const n of names.slice(1)) assert.ok(text.includes(`@${n}@`), `se usa ${n}`)
  assert.equal((text.match(/\{/g) ?? []).length, (text.match(/\}/g) ?? []).length)
  assert.match(text, /def Skeleton "Huesos"[\s\S]*joints = \["a", "a\/b"\]/)
  assert.match(text, /blendShapeWeights\.timeSamples/)
})

/** Un FBX de texto como los de 3ds Max: Z arriba, en pulgadas, con pivote, giro previo y una pieza que cuelga de otra. */
const TEXT = `; FBX 7.4.0 project file
FBXHeaderExtension:  {
	FBXVersion: 7400
}
GlobalSettings:  {
	Properties70:  {
		P: "UpAxis", "int", "Integer", "",2
		P: "UpAxisSign", "int", "Integer", "",1
		P: "FrontAxis", "int", "Integer", "",1
		P: "FrontAxisSign", "int", "Integer", "",-1
		P: "CoordAxis", "int", "Integer", "",0
		P: "CoordAxisSign", "int", "Integer", "",1
		P: "UnitScaleFactor", "double", "Number", "",2.54
	}
}
Objects:  {
	Geometry: 11, "Geometry::", "Mesh" {
		Vertices: *9 {
			a: 0,0,0,1,0,0,0,1,0
		}
		PolygonVertexIndex: *3 {
			a: 0,1,-3
		}
	}
	Model: 3, "Model::esquina", "Mesh" {
	}
	Geometry: 10, "Geometry::", "Mesh" {
		Vertices: *12 {
			a: 0,0,0,10,0,0,10,0,20,0,0,20
		}
		PolygonVertexIndex: *4 {
			a: 0,1,2,-4
		}
	}
	Model: 1, "Model::puerta", "Mesh" {
		Properties70:  {
			P: "RotationActive", "bool", "", "",1
			P: "PreRotation", "Vector3D", "Vector", "",0,0,30
			P: "RotationPivot", "Vector3D", "Vector", "",10,0,0
			P: "Lcl Translation", "Lcl Translation", "", "A",100,0,0
			P: "Lcl Rotation", "Lcl Rotation", "", "A",0,0,60
			P: "GeometricTranslation", "Vector3D", "Vector", "",0,0,5
		}
	}
	Model: 2, "Model::marco", "Null" {
		Properties70:  {
			P: "Lcl Translation", "Lcl Translation", "", "A",0,50,0
		}
	}
}
Connections:  {
	;Geometry::, Model::puerta
	C: "OO",10,1
	C: "OO",11,3
	C: "OO",3,0
	C: "OO",1,2
	C: "OO",2,0
}
`
test("un FBX de texto, con Z arriba, en pulgadas, con pivote y giro previo, cae donde lo pondría su programa", () => {
  writeFileSync(join(folder, "puerta.fbx"), TEXT)
  const k = fresh()
  go(k, { op: "object.import", file: "puerta.fbx" })
  const all = [...k.doc.state.objects.values()].filter((x: Obj) => x.mesh) as Obj[], o = all.find((x) => x.id.includes("puerta") && x.mesh!.nv === 4)!, P = points(k.doc.state, o), zero = box(points(k.doc.state, all.find((x) => x.mesh!.nv === 3)!))[0]
  assert.equal(o.mesh!.nf, 1, "un cuadro, no dos triángulos")
  // 90° alrededor de x = 10: la hoja, que iba hacia +X, queda hacia +Y y mide 10 × 20 pulgadas
  const [a, b] = box(P), size = v3.sub(b, a)
  assert.ok(Math.abs(size[0]) < 1e-6 && Math.abs(size[1] - 0.254) < 1e-6 && Math.abs(size[2] - 0.508) < 1e-6, `${size}`)
  // El pivote, a 10; más los 100 suyos y los 50 del marco; y la forma, 5 más arriba. Desde la esquina que marca el origen
  assert.ok(v3.dist(v3.sub(a, zero), v3.scale([110, 40, 5], 0.0254)) < 1e-6, `${v3.scale(v3.sub(a, zero), 1 / 0.0254)}`)
  const { root: tree, version } = parseFBX(Buffer.from(TEXT))
  assert.equal(version, 7400)
  assert.equal((tree.kids.find((x) => x.name === "Objects")!.kids.find((x) => x.props[0] === 10)!.kids[0].props[0] as Float64Array).length, 12)
})

test("un giro en dos ejes con solo dos claves pasa por donde pasa en su programa, no por el camino corto", () => {
  const p = (name: string, ...v: any[]): any => ({ name: "P", props: [name, "", "", "A", ...v], kids: [] }), curve = (id: bigint): any => ({ name: "AnimationCurve", props: [id, "\0\x01AnimCurve", ""], kids: [["KeyTime", BigInt64Array.of(0n, 46186158000n)], ["KeyValueFloat", Float32Array.of(0, 90)], ["KeyAttrFlags", Int32Array.of(4)], ["KeyAttrDataFloat", new Float32Array(4)], ["KeyAttrRefCount", Int32Array.of(2)]].map(([name, v]) => ({ name, props: [v], kids: [] })) }), c = (...v: any[]): any => ({ name: "C", props: v, kids: [] }), n = (name: string, props: any[], kids: any[] = []): any => ({ name, props, kids })
  writeFileSync(join(folder, "giro.fbx"), writeFBX([n("GlobalSettings", [], [n("Properties70", [], [p("UnitScaleFactor", 100)])]), n("Objects", [], [
    n("Geometry", [10n, "g\0\x01Geometry", "Mesh"], [n("Vertices", [Float64Array.of(0, 0, 0, 0, 0, 1, 0, 0.1, 0)]), n("PolygonVertexIndex", [Int32Array.of(0, 1, -3)])]), n("Model", [1n, "aguja\0\x01Model", "Mesh"]),
    n("AnimationStack", [20n, "t\0\x01AnimStack", ""]), n("AnimationLayer", [21n, "l\0\x01AnimLayer", ""]), n("AnimationCurveNode", [22n, "R\0\x01AnimCurveNode", ""], [n("Properties70", [], [p("d|X", 0), p("d|Y", 0), p("d|Z", 0)])]), curve(23n), curve(24n),
  ]), n("Connections", [], [c("OO", 10n, 1n), c("OO", 1n, 0n), c("OO", 21n, 20n), c("OO", 22n, 21n), c("OP", 22n, 1n, "Lcl Rotation"), c("OP", 23n, 22n, "d|X"), c("OP", 24n, 22n, "d|Y")])]))
  const k = fresh()
  go(k, { op: "object.import", file: "giro.fbx" })
  const o = [...k.doc.state.objects.values()].find((x: Obj) => x.mesh) as Obj, s = stateAtTime(k.doc.state, 0.5), P = points(s, s.objects.get(o.id)!), long = P.flatMap((a) => P.map((b) => v3.sub(b, a))).find((d) => Math.abs(v3.len(d) - 1) < 1e-6)!
  // A mitad, 45° en X y 45° en Y: la punta (0, 0, 1) va a (½, −√½, ½), y en los ejes de aquí, a (½, −½, −√½)
  assert.ok(Math.min(v3.dist(long, [0.5, -0.5, -Math.SQRT1_2]), v3.dist(long, [-0.5, 0.5, Math.SQRT1_2])) < 2e-3, `${long}`)
})

test("tres ángulos dan el mismo giro, también mirando recto hacia arriba, y no dan la vuelta en una animación", () => {
  const same = (q: any, a: readonly number[]): void => { const r = qmul(qaxis([0, 0, 1], a[2]), qmul(qaxis([0, 1, 0], a[1]), qaxis([1, 0, 0], a[0]))); for (const v of [[1, 0, 0], [0, 1, 0], [0, 0, 1]] as Vec3[]) assert.ok(v3.dist(qrot(q, v), qrot(r, v)) < 1e-6, `${a}`) }
  let near: number[] | undefined
  for (let i = 0; i <= 72; i++) {
    const q = qmul(qaxis([0, 1, 0], i * 10), qaxis([1, 0, 0], 20)), a = angles(q, near)
    same(q, a)
    if (near) a.forEach((v, c) => assert.ok(Math.abs(v - near![c]) < 181, `salta de ${near} a ${a}`))
    near = a
  }
  same(qaxis([0, 1, 0], 90), angles(qaxis([0, 1, 0], 90)))
  same(qmul(qaxis([0, 0, 1], 33), qaxis([0, 1, 0], -90)), angles(qmul(qaxis([0, 0, 1], 33), qaxis([0, 1, 0], -90))))
})

test("3MF y PLY van y vuelven con su tamaño, sus colores y, en PLY, sus caras; y un 3MF hecho de piezas se monta", async () => {
  const k = fresh()
  go(k, { op: "material.create", name: "azul", color: "#2050c0" }, { op: "material.create", name: "oro", color: "#d0a020" }, { op: "mesh.box", name: "pieza", size: [0.02, 0.03, 0.04], at: [0, 0, 0.02], material: "azul" }, { op: "material.assign", target: "pieza", material: "oro", faces: "+z" }, { op: "mesh.cylinder", name: "eje", radius: 0.004, height: 0.05, segments: 7, at: [0.03, 0, 0.025], material: "oro" })
  for (const file of ["pieza.3mf", "pieza.ply"]) {
    const r = await k.io({ action: "export", file })
    assert.ok(r.ok, JSON.stringify(r))
    const b = fresh()
    go(b, { op: "object.import", file })
    const S = b.doc.state as State, all = [...S.objects.values()].filter((o) => o.mesh), P = all.flatMap((o) => points(S, o)), size = v3.sub(box(P)[1], box(P)[0])
    assert.ok(v3.dist(size, [0.044, 0.03, 0.05]) < 6e-4, `${file}: ${size}`)
    assert.deepEqual([...new Set(all.flatMap((o) => o.materials.map((m) => S.materials.get(m)!.color)))].sort(), ["#2050c0", "#d0a020"], file)
    if (file.endsWith("ply")) assert.equal(all.reduce((n, o) => n + o.mesh!.nf, 0), 6 + 9, "seis caras y nueve")
    else assert.deepEqual(all.map((o) => o.materials.length).sort(), [1, 2], "cada objeto, por separado; y la caja, de dos colores")
  }
  const model = '<?xml version="1.0"?><model unit="centimeter" xmlns="x"><resources><object id="1" name="pata"><mesh><vertices><vertex x="0" y="0" z="0"/><vertex x="1" y="0" z="0"/><vertex x="0" y="1" z="0"/><vertex x="0" y="0" z="1"/></vertices><triangles><triangle v1="0" v2="2" v3="1"/><triangle v1="0" v2="1" v3="3"/><triangle v1="1" v2="2" v3="3"/><triangle v1="0" v2="3" v3="2"/></triangles></mesh></object><object id="2"><components><component objectid="1"/><component objectid="1" transform="1 0 0 0 1 0 0 0 1 9 0 0"/></components></object></resources><build><item objectid="2" transform="2 0 0 0 2 0 0 0 2 0 0 0"/></build></model>'
  writeFileSync(join(folder, "patas.3mf"), stored([["3D/3dmodel.model", Buffer.from(model)]]))
  const c = fresh()
  go(c, { op: "object.import", file: "patas.3mf" })
  const S = c.doc.state as State, all = [...S.objects.values()].filter((o) => o.mesh), P = all.flatMap((o) => points(S, o)), size = v3.sub(box(P)[1], box(P)[0])
  assert.equal(all.length, 2)
  assert.ok(v3.dist(size, [0.2, 0.02, 0.02]) < 1e-6, `dos patas a 18 cm, al doble: ${size}`)
})
/** Un zip mínimo, escrito aparte del que usa el motor. */
function stored(files: [string, Buffer][]): Buffer {
  const parts: Buffer[] = [], dir: Buffer[] = []
  let at = 0
  for (const [name, data] of files) { const h = Buffer.alloc(30), e = Buffer.alloc(46), n = Buffer.from(name); h.writeUInt32LE(0x04034b50, 0); h.writeUInt32LE(data.length, 18); h.writeUInt32LE(data.length, 22); h.writeUInt16LE(n.length, 26); e.writeUInt32LE(0x02014b50, 0); e.writeUInt32LE(data.length, 20); e.writeUInt32LE(data.length, 24); e.writeUInt16LE(n.length, 28); e.writeUInt32LE(at, 42); parts.push(h, n, data); dir.push(e, n); at += 30 + n.length + data.length }
  const d = Buffer.concat(dir), t = Buffer.alloc(22)
  t.writeUInt32LE(0x06054b50, 0); t.writeUInt16LE(files.length, 8); t.writeUInt16LE(files.length, 10); t.writeUInt32LE(d.length, 12); t.writeUInt32LE(at, 16)
  return Buffer.concat([...parts, d, t])
}

test("un archivo cortado, vacío o que miente sobre lo que mide se rechaza con un motivo, sin colgarse", async () => {
  const k = fresh()
  scene(k)
  await k.io({ action: "export", file: "entero.fbx" })
  const whole = readFileSync(join(folder, "entero.fbx")), bad = (name: string, data: Buffer | string): string => { writeFileSync(join(folder, name), data); const r = fresh().do({ ops: [{ op: "object.import", file: name }] }); assert.equal(r.ok, false, name); assert.notEqual(r.error.code, "internal", `${name}: ${r.error.message}`); return r.error.message }
  assert.match(bad("cortado.fbx", whole.subarray(0, 20_000)), /incompleto o estropeado/)
  assert.match(bad("vacio.fbx", ""), /incompleto o estropeado/)
  assert.match(bad("texto.fbx", "hola"), /no es un FBX/)
  // Estropeado al azar: o entra algo, o se explica. Nunca un fallo interno ni una espera sin fin
  await k.io({ action: "export", file: "entero.3mf" })
  await k.io({ action: "export", file: "entero.ply" })
  let seed = 11
  const rnd = (n: number): number => (seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) % n, reader = fresh()
  for (const ext of ["fbx", "3mf", "ply"]) {
    const good = readFileSync(join(folder, `entero.${ext}`))
    for (let i = 0; i < 80; i++) {
      let data = Buffer.from(good)
      if (i % 5 === 0) data = data.subarray(0, rnd(data.length))
      else for (let j = 0; j < 1 + (i % 9); j++) data[rnd(i % 2 ? Math.min(2000, data.length) : data.length)] = rnd(256)
      writeFileSync(join(folder, `azar.${ext}`), data)
      const since = performance.now(), r = reader.do({ ops: [{ op: "object.import", file: `azar.${ext}` }] })
      if (!r.ok) assert.notEqual(r.error.code, "internal", `${ext} ${i}: ${r.error.message}`)
      assert.ok(performance.now() - since < 5000, `${ext} ${i} tarda`)
      if (r.ok) reader.history({ action: "undo" })
    }
  }
  // Una lista que dice medir mil millones
  const bomb = writeFBX([{ name: "Objects", props: [], kids: [{ name: "Geometry", props: [1n, "x\0\x01Geometry", "Mesh"], kids: [{ name: "Vertices", props: [new Float64Array(300)], kids: [] }] }] }]), i = bomb.indexOf(deflateSync(Buffer.alloc(2400), { level: 1 }))
  assert.ok(i > 0)
  bomb.writeUInt32LE(1e9, i - 12)
  assert.match(bad("bomba.fbx", bomb), /se sale del archivo/)
  assert.match(bad("roto.3mf", Buffer.from("PK no")), /zip está cortado/)
  assert.match(bad("nube.ply", "ply\nformat ascii 1.0\nelement vertex 0\nproperty float x\nproperty float y\nproperty float z\nend_header\n"), /ninguna cara/)
  assert.match(bad("mal.ply", "ply\nformat ascii 1.0\nelement vertex 1\nproperty float x\nproperty float y\nproperty float z\nelement face 1\nproperty list uchar int vertex_indices\nend_header\n0 0 0\n3 0 1 2\n"), /no valen/)
})
