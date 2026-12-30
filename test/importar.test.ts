// Importar modelos hechos con otros programas: ejes, medidas, piezas, materiales y UV; que las UV aguanten lo que se
// edite después; y que un archivo roto o malicioso no pase de un error. Los modelos se fabrican aquí mismo.

import { test, after } from "node:test"
import assert from "./asegura.ts"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { Kulture } from "../src/engine.ts"
import { evaluatedMesh, worldBox, worldMatrix } from "../src/core/doc.ts"
import { KultureError } from "../src/core/errors.ts"
import { trianglesOf } from "../src/mesh/mesh.ts"
import { Probe } from "../src/query/probe.ts"
import { objectTexture } from "../src/tex/prepare.ts"
import { SURF, SURF_SIZE } from "../src/tex/types.ts"
import { boxSize, m4, type Vec3 } from "../src/math/vec.ts"
import { packScene } from "../src/render/scene.ts"
import { createFilm, makeContext, traceTile } from "../src/render/integrator.ts"
import { closeGpu, gpuUnavailableReason, openGpu } from "../src/gpu/device.ts"
import { GpuTracer } from "../src/gpu/tracer.ts"
import { JPEG, fresh, nameOf, ok, paint, png, put, quarters } from "./ayuda.ts"
import { Gltf } from "./ayuda-glb.ts"

const gpu = await openGpu()
after(() => closeGpu())

/** El material en un punto del mundo: se busca la cara que hay debajo. */
function surfaceOn(k: Kulture, id: string, p: Vec3): Float64Array {
  const o = k.doc.state.objects.get(id)!, inv = m4.invert(worldMatrix(k.doc.state, o)), tri = trianglesOf(evaluatedMesh(o), 0), q = m4.point(inv, p)
  const hit = new Probe(tri.positions, tri.normals).nearest(q)!, out = new Float64Array(SURF_SIZE), n = tri.normals.subarray(hit.tri * 9, hit.tri * 9 + 3)
  objectTexture(k.doc.state, o).surface(tri.triMaterial[hit.tri], q, [n[0], n[1], n[2]], hit.tri, 0, out)
  return out
}
const colorOn = (k: Kulture, id: string, p: Vec3): string => nameOf(surfaceOn(k, id, p))
const close = (a: ArrayLike<number>, b: number[], eps = 1e-4, what = "") => b.forEach((v, i) => assert.ok(Math.abs(a[i] - v) < eps, `${what} ${Array.from(a).map((x) => x.toFixed(4))} ≠ ${b}`))
const sizeOf = (k: Kulture, id: string): Vec3 => boxSize(worldBox(k.doc.state, k.doc.state.objects.get(id)!))
const WALL: [Vec3, string][] = [[[-0.25, 0, 0.75], "rojo"], [[0.25, 0, 0.75], "verde"], [[-0.25, 0, 0.25], "azul"], [[0.25, 0, 0.25], "amarillo"]]

test("glTF: ejes, medidas, piezas que comparten malla y fotos del derecho", () => {
  const k = fresh(), g = new Gltf()
  g.json.materials.push({ name: "Lámina", pbrMetallicRoughness: { baseColorTexture: { index: g.texture(png(64, 64, quarters)) }, metallicFactor: 0, roughnessFactor: 0.4 } })
  const mesh = g.square(0), h = Math.SQRT1_2
  g.json.nodes = [{ name: "raiz", translation: [1, 0, 0], children: [1, 2, 3] }, { name: "a", mesh, translation: [0, 0.5, 0] }, { name: "b", mesh, rotation: [0, h, 0, h], scale: [2, 2, 2] }, { name: "c", mesh, translation: [3, 0, 0] }]
  put(k, "modelos/cuadros.glb", g.buffer())
  const r = ok(k.do({ ops: [{ op: "object.import", file: "modelos/cuadros.glb", name: "cuadros" }] })).results[0]
  assert.equal(r.id, "cuadros")
  assert.deepEqual(r.parts, ["a", "b", "c"])
  const st = k.doc.state, box = (id: string) => worldBox(st, st.objects.get(id)!)
  // El frente de glTF (+Z) pasa a ser −Y; su arriba, +Z
  close([...box("a").min, ...box("a").max], [0.5, 0, 0.5, 1.5, 0, 1.5])
  close([...box("b").min, ...box("b").max], [1, -1, 0, 1, 1, 2])
  assert.equal(st.objects.get("c")!.mesh, st.objects.get("a")!.mesh, "la misma malla se guarda una vez")
  assert.deepEqual([0.75, 1.25].flatMap((z) => [0.75, 1.25].map((x) => colorOn(k, "a", [x, 0, z]))), ["azul", "amarillo", "rojo", "verde"])
  // «b» mira hacia +X: su derecha es +Y
  assert.deepEqual([[1, -0.5, 1.5], [1, 0.5, 1.5], [1, -0.5, 0.5]].map((p) => colorOn(k, "b", p as Vec3)), ["rojo", "verde", "azul"])
  const s = surfaceOn(k, "a", [0.75, 0, 0.75])
  close([s[SURF.ROUGHNESS], s[SURF.METALLIC]], [0.4, 0], 1e-3)
  // Otra vez el mismo modelo: no repite el material
  const again = ok(k.do({ ops: [{ op: "object.import", file: "modelos/cuadros.glb", name: "cuadros", at: [0, 5, 0] }] })).results[0]
  assert.deepEqual(again.materials, r.materials)
  // Y abierto de nuevo, las fotos siguen en su sitio
  ok(k.io({ action: "save", file: "escena" }))
  const k2 = new Kulture(k.root)
  ok(k2.io({ action: "open", file: "escena" }))
  assert.equal(colorOn(k2, "a", [0.75, 0, 1.25]), "rojo")
})

test("glTF: lo que cuelga de otra pieza sigue colgando, y los envoltorios vacíos no estorban", () => {
  const k = fresh(), g = new Gltf(), mesh = g.square(), h = Math.SQRT1_2
  // Escena › raíz › RootNode › casa (dos cosas) › puerta girada y a otra escala › pomo; y un envoltorio de una sola pieza
  g.json.nodes = [
    { name: "raiz", children: [1] }, { name: "RootNode", scale: [2, 2, 2], children: [2, 5] }, { name: "casa", translation: [1, 0, 0], children: [3, 7] },
    { name: "puerta", mesh, translation: [0, 0, 1], rotation: [0, h, 0, h], scale: [1, 2, 1], children: [4] }, { name: "pomo", mesh, translation: [0.3, 0.5, 0.1], scale: [0.1, 0.05, 0.1] },
    { name: "envoltorio", children: [6] }, { name: "suelta", mesh, translation: [-3, 0, 0] }, { name: "ventana", mesh, translation: [2, 1, 0] },
  ]
  put(k, "modelos/casa.glb", g.buffer())
  const box = (id: string) => { const b = worldBox(k.doc.state, k.doc.state.objects.get(id)!); return [...b.min, ...b.max] }, parent = (id: string) => k.doc.state.objects.get(id)!.parent
  ok(k.do({ ops: [{ op: "object.import", file: "modelos/casa.glb", name: "todo" }] }))
  assert.deepEqual([...k.doc.state.objects.keys()].sort(), ["casa", "pomo", "puerta", "suelta", "todo", "ventana"])
  assert.deepEqual(["casa", "puerta", "pomo", "ventana", "suelta"].map(parent), ["todo", "casa", "puerta", "casa", "todo"])
  // Todo donde dice el archivo (metros, Z arriba), a escala 1. El pomo: (0.3, 0.5 · 2, 0.1), girado, al doble y puesto en la puerta
  close(box("puerta"), [2, -3, 0, 2, -1, 4], 1e-4, "puerta")
  close(box("pomo"), [2.2, -1.5, 2, 2.2, -1.3, 2.2], 1e-4, "pomo")
  close(box("ventana"), [5, 0, 2, 7, 0, 4], 1e-4, "ventana")
  close(box("suelta"), [-7, 0, 0, -5, 0, 2], 1e-4, "suelta")
  for (const o of k.doc.state.objects.values()) assert.deepEqual(o.s, [1, 1, 1], o.id)
  // Al mover la puerta va detrás el pomo; al mover la casa, todo lo suyo
  ok(k.do({ ops: [{ op: "object.transform", target: "puerta", move: [0, 0, 1] }, { op: "object.transform", target: "casa", move: [10, 0, 0] }] }))
  close(box("pomo"), [12.2, -1.5, 3, 12.2, -1.3, 3.2], 1e-4, "pomo movido")
  close(box("suelta"), [-7, 0, 0, -5, 0, 2], 1e-4, "suelta")
})

test("glTF: muchas copias de tamaños distintos, algunas en espejo, comparten la malla y quedan en su sitio", () => {
  const k = fresh(), g = new Gltf(), mesh = g.square(), nodes: any[] = [{ name: "monton", children: [] }], want: number[][] = []
  for (let i = 0; i < 40; i++) {
    const s = 0.5 + ((i * 7) % 10) / 10, a = i * 0.37, flip = i % 4 === 3 ? -1 : 1, x = i * 2
    nodes.push({ name: "hoja", mesh, translation: [x, 0, 1], rotation: [0, Math.sin(a / 2), 0, Math.cos(a / 2)], scale: [s * flip, s, s] })
    nodes[0].children.push(i + 1)
    // Un cuadrado de pie girado alrededor de la vertical: su sombra es un segmento
    const c = Math.abs(Math.cos(a)) * s * 0.5, d = Math.abs(Math.sin(a)) * s * 0.5
    want.push([x - c, -1 - d, 0, x + c, -1 + d, s])
  }
  g.json.nodes = nodes
  put(k, "modelos/hojas.glb", g.buffer())
  const r = ok(k.do({ ops: [{ op: "object.import", file: "modelos/hojas.glb", name: "monton" }] })).results[0], all = [...k.doc.state.objects.values()].filter((o) => o.mesh)
  assert.deepEqual(r.parts, ["hoja", "hoja.2..40"])
  assert.equal(all.length, 40)
  assert.equal(new Set(all.map((o) => o.mesh)).size, 2, "una para las del derecho y otra para las reflejadas")
  all.forEach((o, i) => {
    const b = worldBox(k.doc.state, o)
    close([...b.min, ...b.max], want[i], 1e-4, o.id)
    assert.ok(o.s.every((v) => v > 0))
    // La cara mira a donde miraba: la normal de glTF (0, 0, 1), girada; el espejo de izquierda a derecha no la cambia
    const n = m4.dir(m4.normalMatrix(worldMatrix(k.doc.state, o)), o.mesh!.faceNormal(0)), a = i * 0.37
    close(n.map((v) => v / Math.hypot(...n)), [Math.sin(a), -Math.cos(a), 0], 1e-4, `normal de ${o.id}`)
  })
})

test("glTF: recorte en un archivo aparte, foto movida, tiras, datos dispersos, huesos y extensiones", () => {
  const k = fresh(), g = new Gltf()
  put(k, "m/hoja_diff_1k.jpg", JPEG)
  put(k, "m/hoja_alpha_1k.png", png(16, 16, (_x, y) => [y < 8 ? 255 : 0]))
  const photo = g.texture(png(64, 64, quarters)), leaf = g.texture("hoja_diff_1k.jpg")
  g.json.materials.push(
    { name: "movida", pbrMetallicRoughness: { baseColorTexture: { index: photo, extensions: { KHR_texture_transform: { offset: [0.5, 0], scale: [0.5, 0.5] } } } } },
    { name: "hoja", alphaMode: "MASK", pbrMetallicRoughness: { baseColorTexture: { index: leaf }, metallicFactor: 0 } },
    { name: "vidrio", pbrMetallicRoughness: { baseColorFactor: [1, 1, 1, 1], metallicFactor: 0, roughnessFactor: 0.05 }, extensions: { KHR_materials_transmission: { transmissionFactor: 1 }, KHR_materials_ior: { ior: 1.45 }, KHR_materials_volume: { attenuationColor: [0.25, 1, 0.25], attenuationDistance: 0.1 } } },
    { name: "luz", emissiveFactor: [1, 0.5, 0], extensions: { KHR_materials_emissive_strength: { emissiveStrength: 5 } }, pbrMetallicRoughness: { baseColorFactor: [0, 0, 0, 1], metallicFactor: 0 } },
  )
  // Una tira de cuatro vértices son dos triángulos, los dos hacia el frente
  const strip = g.json.meshes.push({ primitives: [{ mode: 5, material: 0, attributes: { POSITION: g.real("VEC3", [-0.5, 0, 0, 0.5, 0, 0, -0.5, 1, 0, 0.5, 1, 0]), TEXCOORD_0: g.real("VEC2", [0, 1, 1, 1, 0, 0, 1, 0]) } }] }) - 1
  // Dispersos: todo ceros salvo tres vértices
  g.json.accessors.push({ componentType: 5126, type: "VEC3", count: 4, sparse: { count: 3, indices: { bufferView: g.view(Uint8Array.from([1, 2, 3])), componentType: 5121 }, values: { bufferView: g.view(new Uint8Array(Float32Array.from([1, 0, 0, 1, 1, 0, 0, 1, 0]).buffer)) } } })
  const sparse = g.json.meshes.push({ primitives: [{ material: 2, attributes: { POSITION: g.json.accessors.length - 1 }, indices: g.index([0, 1, 2, 0, 2, 3]) }] }) - 1
  // Dos huesos: el de arriba está girado 90° y se lleva los dos vértices altos
  const skinned = g.square(3), h = Math.SQRT1_2, I = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
  Object.assign(g.json.meshes[skinned].primitives[0].attributes, { JOINTS_0: g.json.accessors.push({ bufferView: g.view(Uint8Array.from([0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0])), componentType: 5121, type: "VEC4", count: 4 }) - 1, WEIGHTS_0: g.real("VEC4", [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]) })
  g.json.skins = [{ joints: [5, 6], inverseBindMatrices: g.real("MAT4", [...I, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, -0.5, 0, 1]) }]
  g.json.nodes = [{ children: [1, 2, 3, 4, 5] }, { name: "tira", mesh: strip }, { name: "hoja", mesh: g.square(1), translation: [2, 0, 0] }, { name: "disperso", mesh: sparse, translation: [4, 0, 0] }, { name: "doblado", mesh: skinned, skin: 0, translation: [9, 9, 9] }, { name: "hueso", children: [6] }, { name: "hueso2", translation: [0, 0.5, 0], rotation: [h, 0, 0, h] }]
  put(k, "m/varios.glb", g.buffer())
  const r = ok(k.do({ ops: [{ op: "object.import", file: "m/varios.glb", name: "v", still: true }] })), st = k.doc.state
  assert.deepEqual([0.25, 0.75].flatMap((z) => [-0.25, 0.25].map((x) => colorOn(k, "tira", [x, 0, z]))), ["verde", "verde", "verde", "verde"], "solo el cuarto de arriba a la derecha")
  for (let f = 0; f < 2; f++) close(st.objects.get("tira")!.mesh!.faceNormal(f), [0, -1, 0])
  assert.ok(surfaceOn(k, "hoja", [2, 0, 0.8])[SURF.OPACITY] > 0.99 && surfaceOn(k, "hoja", [2, 0, 0.2])[SURF.OPACITY] < 0.01, "la hoja se recorta con el mapa que tiene al lado")
  close(sizeOf(k, "disperso"), [1, 0, 1])
  // El hueso de arriba gira alrededor de X: lo que subía 0,5 sobre él ahora viene hacia el frente
  close([...worldBox(st, st.objects.get("doblado")!).min, ...worldBox(st, st.objects.get("doblado")!).max], [-0.5, -0.5, 0, 0.5, 0, 0.5], 1e-4, "doblado")
  const mat = (id: string) => st.materials.get(id) as any
  assert.equal(mat("v-vidrio").transmission, 1)
  assert.equal(mat("v-vidrio").ior, 1.45)
  assert.equal(mat("v-vidrio").attenuationColor, "#89ff89")
  assert.equal(mat("v-luz").emissiveStrength, 5)
  assert.match(r.warnings.join(" "), /esqueleto/)
})

test("glTF: cada foto de un material con su escala y su giro; las de otro juego de UV se avisan", () => {
  const k = fresh(), g = new Gltf(), T = (o: object) => ({ extensions: { KHR_texture_transform: o } })
  // Arriba a la derecha hay relieve y arriba a la izquierda brilla; cada foto va colocada a su manera
  const half = (hot: number[], cold: number[]) => png(64, 64, (x, y) => (x >= 32 && y < 32 ? hot : cold))
  g.json.materials.push({
    name: "m", emissiveFactor: [1, 1, 1], pbrMetallicRoughness: { baseColorTexture: { index: g.texture(png(64, 64, quarters)), ...T({ scale: [0.5, 0.5] }) }, metallicRoughnessTexture: { index: g.texture(half([0, 255, 255], [0, 51, 0])) } },
    normalTexture: { index: g.texture(half([218, 128, 218], [128, 128, 255])), ...T({ scale: [2, 2], offset: [-1, 0] }) }, emissiveTexture: { index: g.texture(half([255, 255, 255], [0, 0, 0])), ...T({ rotation: Math.PI / 2, offset: [0, 1] }) }, occlusionTexture: { index: 0, texCoord: 1 },
  }, { name: "otra", pbrMetallicRoughness: { baseColorTexture: { index: 0 } }, normalTexture: { index: 1, texCoord: 1 } })
  g.json.nodes = [{ children: [1, 2] }, { name: "a", mesh: g.square(0) }, { name: "b", mesh: g.square(1), translation: [3, 0, 0] }]
  put(k, "m.glb", g.buffer())
  const r = ok(k.do({ ops: [{ op: "object.import", file: "m.glb", name: "m" }] })), at = (x: number, z: number) => surfaceOn(k, "a", [x, 0, z])
  assert.deepEqual(WALL.map(([p]) => colorOn(k, "a", p)), ["rojo", "rojo", "rojo", "rojo"], "el color, al doble de grande: solo se ve su cuarto de arriba a la izquierda")
  close([at(0.3, 0.8)[SURF.ROUGHNESS], at(0.3, 0.8)[SURF.METALLIC], at(-0.3, 0.8)[SURF.ROUGHNESS], at(-0.3, 0.8)[SURF.METALLIC]], [1, 1, 0.2, 0], 0.02, "rugosidad y metal, a su tamaño")
  // Girada 90°: su esquina de arriba a la derecha queda arriba a la izquierda
  const lit = WALL.map(([p]) => at(p[0] * 1.3, 0.5 + (p[2] - 0.5) * 1.3)[SURF.ER] > 0.5)
  assert.equal(lit.filter(Boolean).length, 1, "brilla un cuarto")
  const o = k.doc.state.objects.get("a")!, tex = objectTexture(k.doc.state, o), layers = k.doc.state.materials.get(o.materials[0])!.layers!
  assert.deepEqual(layers.map((l) => l.name), ["foto", "foto-2", "foto-3", "luz"])
  assert.ok(tex)
  assert.equal(r.warnings.filter((w: string) => /otro juego de UV/.test(w)).length, 1, JSON.stringify(r.warnings))
})

test("las UV aguantan lo que se edite después", () => {
  const edits: Record<string, any[]> = {
    bisel: [{ op: "mesh.bevel", target: "caja", width: 0.05, segments: 3 }],
    subdividir: [{ op: "mesh.triangulate", target: "caja" }, { op: "mesh.refine", target: "caja", size: 0.15 }],
    agujero: [{ op: "mesh.cylinder", name: "broca", radius: 0.1, height: 3, rotate: [90, 0, 0], at: [0, 0, 0.5] }, { op: "mesh.boolean", target: "caja", tool: "broca", mode: "difference" }],
    corte: [{ op: "mesh.slice", target: "caja", axis: "z", at: 0.4, clear: "below", cap: true }],
    modificador: [{ op: "modifier.add", target: "caja", type: "bevel", width: 0.04 }],
    mover: [{ op: "object.transform", target: "caja", rotate: [0, 0, 90] }, { op: "object.apply", target: "caja" }, { op: "object.transform", target: "caja", rotate: [0, 0, -90] }],
    unir: [{ op: "mesh.box", name: "otra", size: 0.2, at: [3, 0, 0] }, { op: "object.join", target: ["caja", "otra"] }],
  }
  const g = new Gltf()
  // Un cubo con la imagen entera en la cara del frente y en la de atrás
  g.json.materials.push({ name: "foto", pbrMetallicRoughness: { baseColorTexture: { index: g.texture(png(64, 64, quarters)) }, metallicFactor: 0 } })
  const P: number[] = [], U: number[] = [], I: number[] = []
  for (const [n, u, v] of [[[0, 0, 1], [1, 0, 0], [0, 1, 0]], [[0, 0, -1], [-1, 0, 0], [0, 1, 0]], [[1, 0, 0], [0, 0, -1], [0, 1, 0]], [[-1, 0, 0], [0, 0, 1], [0, 1, 0]], [[0, 1, 0], [1, 0, 0], [0, 0, -1]], [[0, -1, 0], [1, 0, 0], [0, 0, 1]]]) {
    const b = P.length / 3
    for (const [s, t] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      P.push(...[0, 1, 2].map((k) => (n[k] + u[k] * s + v[k] * t) / 2 + (k === 1 ? 0.5 : 0)))
      U.push((s + 1) / 2, (1 - t) / 2)
    }
    I.push(b, b + 1, b + 2, b, b + 2, b + 3)
  }
  g.json.meshes.push({ primitives: [{ material: 0, attributes: { POSITION: g.real("VEC3", P), TEXCOORD_0: g.real("VEC2", U) }, indices: g.index(I) }] })
  g.json.nodes = [{ name: "caja", mesh: 0 }]
  for (const [name, ops] of Object.entries(edits)) {
    const k = fresh()
    put(k, "caja.glb", g.buffer())
    ok(k.do({ ops: [{ op: "object.import", file: "caja.glb", name: "caja" }] }))
    const seen = () => [-0.5, 0.5].flatMap((y) => WALL.map(([[x, , z]]) => colorOn(k, "caja", [y < 0 ? x : -x, y, name === "corte" ? 0.4 + z * 0.6 : z])))
    const before = seen()
    if (name !== "corte") assert.deepEqual(before, [...WALL, ...WALL].map((w) => w[1]))
    const r = k.do({ ops }) as any
    ok(r)
    assert.deepEqual(seen(), before, name)
    assert.ok(!(r.warnings ?? []).some((w: string) => /UV/.test(w)), name)
  }
})

test("OBJ con su MTL: cuadriláteros, zonas, material y foto; ida y vuelta en metros con STL y GLB", async () => {
  const k = fresh()
  paint(k, "obj/foto uno.png", 64, 64, quarters)
  put(k, "obj/pared.mtl", "newmtl Pintura\nKd 0 0 0\nNs 250\nmap_Kd -s 1 1 1 foto uno.png\nnewmtl Hierro\nKd 0.5 0.5 0.5\nPm 1\nPr 0.3\n")
  put(k, "obj/pared.obj", "mtllib pared.mtl\no pared\nv -0.5 0 0\nv 0.5 0 0\nv 0.5 1 0\nv -0.5 1 0\nvt 0 0\nvt 1 0\nvt 1 1\nvt 0 1\ng lona\nusemtl Pintura\nf 1/1 2/2 3/3 4/4\no barra\nusemtl Hierro\nv 2 0 0\nv 3 0 0\nv 3 0 1\nf -3 -2 -1\n")
  const r = ok(k.do({ ops: [{ op: "object.import", file: "obj/pared.obj", name: "o" }] })), st = k.doc.state
  assert.deepEqual(r.results[0].parts, ["pared", "barra"])
  const wall = st.objects.get("pared")!
  assert.equal(wall.mesh!.nf, 1, "el cuadrilátero sigue siendo uno")
  assert.deepEqual(Object.keys(wall.mesh!.regionCounts()), ["lona"])
  assert.deepEqual(WALL.map(([p]) => colorOn(k, "pared", p)), WALL.map((w) => w[1]))
  const iron = st.materials.get("o-hierro") as any
  assert.deepEqual([iron.metallic, iron.roughness], [1, 0.3])

  // Lo que Kulture exporta, Kulture lo lee igual de grande y en su sitio
  ok(k.do({ ops: [{ op: "object.delete", target: ["o"] }, { op: "mesh.box", name: "ladrillo", size: [0.2, 0.1, 0.05], at: [1, 2, 0.3] }, { op: "object.transform", target: "ladrillo", rotate: [0, 0, 30] }, { op: "material.create", name: "barro", color: "#b04020", roughness: 0.6 }, { op: "material.assign", target: "ladrillo", material: "barro" }] }))
  const a = worldBox(k.doc.state, k.doc.state.objects.get("ladrillo")!)
  for (const format of ["obj", "stl", "glb"]) {
    ok(await k.io({ action: "export", format, file: `sale/l.${format}`, objects: ["ladrillo"], textures: false }))
    const back = ok(k.do({ ops: [{ op: "object.import", file: `sale/l.${format}`, name: `vuelve-${format}` }] })).results[0], o = k.doc.state.objects.get(back.id)!, b = worldBox(k.doc.state, o)
    close([...b.min, ...b.max], [...a.min, ...a.max], 2e-5, format)
    if (format === "glb") assert.equal(k.doc.state.materials.get(o.materials[0])!.color, "#b04020")
    assert.ok(evaluatedMesh(o).edges().size === (format === "obj" ? 12 : 18), `${format}: los vértices repetidos se sueldan`)
  }
})

test("tamaño, sitio, unidad, una sola malla y material propio", () => {
  const k = fresh(), g = new Gltf()
  g.json.nodes = [{ children: [1, 2] }, { name: "a", mesh: g.square() }, { name: "b", mesh: 0, translation: [2, 0, 0] }]
  put(k, "m.glb", g.buffer())
  const run = (more: object) => ok(k.do({ ops: [{ op: "object.import", file: "m.glb", name: "m", ...more }] })), top = (r: any) => worldBox(k.doc.state, k.doc.state.objects.get(r.results[0].id)!)
  ok(k.do({ ops: [{ op: "mesh.box", name: "mesa", size: [2, 1, 0.8], at: [5, 5, 0.4] }, { op: "material.create", name: "oro", preset: "gold" }] }))
  close(run({ units: "cm" }).results[0].size, [0.03, 0, 0.01])
  const r = run({ size: { z: 0.5 }, on: { object: "mesa" }, join: true, material: "oro" }), o = k.doc.state.objects.get(r.results[0].id)!
  close(r.results[0].size, [1.5, 0, 0.5])
  close(top(r).min, [4.25, 5, 0.8])
  assert.deepEqual(o.materials, ["oro"])
  assert.equal(o.mesh!.nf, 4)
  close(top(run({ at: [0, -3, 0] })).min, [-1.5, -3, 0], 1e-4, "`at` es el centro de la base")
  assert.match(run({ size: 100 }).results[0].id, /^m/)
  assert.match(JSON.stringify(k.do({ ops: [{ op: "object.import", file: "m.glb", units: "in", size: { w: 1 } }] })), /lado más largo/)
  // Pedir la proyección por UV donde no hay avisa y proyecta por las caras
  paint(k, "q.png", 64, 64, quarters)
  ok(k.do({ ops: [{ op: "material.create", name: "u", photo: { file: "q.png", project: "uv" } }, { op: "material.assign", target: "mesa", material: "u" }] }))
  assert.match(packScene(k.doc.state, { width: 8, height: 8 }).warnings.join(" "), /mesa.*UV/s)
})

test("un archivo que falta, roto o que quiere salir de su carpeta no pasa de un error claro", () => {
  const k = fresh(), g = new Gltf()
  mkdirSync(join(k.root, "proyectos"), { recursive: true })
  writeFileSync(join(k.root, "secreto.png"), png(8, 8, () => [1, 2, 3]))
  g.json.materials.push({ name: "m", pbrMetallicRoughness: { baseColorTexture: { index: g.texture("../secreto.png") } } }, { name: "n", pbrMetallicRoughness: { baseColorTexture: { index: g.texture(join(k.root, "secreto.png").replace(/\\/g, "/")) } } })
  g.square(0), g.square(1)
  g.json.nodes = [{ children: [1, 2] }, { mesh: 0 }, { mesh: 1 }]
  const good = g.buffer()
  put(k, "fuga.glb", good)
  const r = ok(k.do({ ops: [{ op: "object.import", file: "fuga.glb" }] }))
  assert.equal(r.warnings.filter((w: string) => /Falta la imagen/.test(w)).length, 2)
  assert.ok(![...k.doc.state.materials.values()].some((m) => m.layers?.length))
  const fails = (file: string, code: RegExp) => {
    const e = (k.do({ ops: [{ op: "object.import", file }] }) as any).error
    assert.match(`${e?.code} ${e?.message} ${e?.hint}`, code, file)
  }
  writeFileSync(join(k.root, "fuera.glb"), good)
  fails("../fuera.glb", /not_found/)
  fails("no-esta.glb", /not_found.*library/s)
  put(k, "x.c4d", "algo")
  fails("x.c4d", /glb/)
  put(k, "x.blend", "algo")
  fails("x.blend", /x\.blend.*Blender/s)
  // Estropeado al azar: o se importa algo, o hay un error de Kulture. Nunca otra cosa
  let seed = 7
  const rnd = (n: number) => (seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) % n
  for (let i = 0; i < 250; i++) {
    let bad = Buffer.from(good)
    if (i % 5 === 0) bad = bad.subarray(0, rnd(bad.length))
    else for (let j = 0; j < 1 + (i % 7); j++) bad[rnd(bad.length)] = rnd(256)
    put(k, "roto.glb", bad)
    const e = (k.do({ ops: [{ op: "object.import", file: "roto.glb" }] }) as any).error
    if (e) assert.notEqual(e.code, "internal", `${i}: ${e.message}`)
  }
  for (const text of ["", "f 1 2 3", "v 0 0\nf 1 1 1", "v 0 0 0\nv 1 0 0\nv 1 1 nada\nf 1 2 3", "v 0 0 0\nf 1/9/9 2 3"]) {
    put(k, "roto.obj", text)
    const e = (k.do({ ops: [{ op: "object.import", file: "roto.obj" }] }) as any).error
    assert.ok(e && e.code !== "internal", text)
  }
})

test("una foto recortada da sombra con su forma, igual en las dos versiones del trazador", async () => {
  const k = fresh()
  // Media lámina opaca y media hueca, a 40 cm del suelo y con el sol encima
  paint(k, "media.png", 64, 64, (x) => [255, 255, 255, x < 32 ? 255 : 0])
  ok(k.do({ ops: [{ op: "mesh.plane", name: "suelo", size: [4, 4] }, { op: "mesh.plane", name: "lamina", size: [2, 2], at: [0, 0, 0.4] }, { op: "material.create", name: "m", photo: { file: "media.png", size: 2, project: "z", offset: [-1, -1] } }, { op: "material.assign", target: "lamina", material: "m" }, { op: "light.create", name: "sol", type: "sun", at: [0, 0, 5], lookAt: [0, 0, 0], power: 3 }, { op: "scene.environment", preset: "soft", strength: 0 }, { op: "camera.create", name: "c", at: [0, -2.2, 0.3], lookAt: [0, 0, 0], lens: 24 }] }))
  const W = 48, H = 32, { scene } = packScene(k.doc.state, { width: W, height: H, camera: "c" }), film = createFilm(W, H)
  traceTile(makeContext(scene), film, 0, 0, W, H, 0, 16)
  /** Luz media del suelo bajo cada mitad, mirando por debajo de la lámina. */
  const under = (f: typeof film, spp: number) => [14, 33].map((cx) => {
    let s = 0, n = 0
    for (let y = 0; y < H; y++) for (let x = cx - 3; x <= cx + 3; x++) if (f.objId[y * W + x] === 1 && y > 14 && y < 19) (s += (f.colorA[(y * W + x) * 3] + f.colorB[(y * W + x) * 3]) / spp), n++
    return s / Math.max(1, n)
  })
  const [dark, light] = under(film, 16)
  assert.ok(light > 0.2 && dark < light * 0.12, `bajo lo opaco ${dark}, bajo el hueco ${light}`)
  if (!gpu) return void console.log(`sin tarjeta gráfica: ${gpuUnavailableReason()}`)
  const t = await GpuTracer.create(gpu, scene), g = createFilm(W, H)
  await t.trace(0, 16)
  await t.read(g)
  t.dispose()
  const [d2, l2] = under(g, 16)
  assert.ok(Math.abs(l2 - light) < light * 0.03 && Math.abs(d2 - dark) < light * 0.03, `GPU ${d2} ${l2}, CPU ${dark} ${light}`)
})

test("glTF: las copias instanciadas entran una a una, compartiendo la malla", () => {
  const k = fresh(), g = new Gltf(), P = g.real("VEC3", [0, 0, 0, 1, 0, 0, 0, 1, 0]), I = g.index([0, 1, 2]), s = Math.SQRT1_2
  g.json.meshes.push({ primitives: [{ attributes: { POSITION: P }, indices: I }] })
  g.json.scenes[0].nodes = [0, 1]
  g.json.nodes.push({ name: "bosque", mesh: 0, translation: [5, 0, 0], extensions: { EXT_mesh_gpu_instancing: { attributes: { TRANSLATION: g.real("VEC3", [0, 0, 0, 1, 0, 0, 2, 0, 0]), ROTATION: g.real("VEC4", [0, 0, 0, 1, 0, s, 0, s, 0, 0, 0, 1]), SCALE: g.real("VEC3", [1, 1, 1, 2, 2, 2, 1, 3, 1]) } } } }, { name: "aparte", mesh: 0, translation: [0, 0, 4] })
  put(k, "copias.glb", g.buffer())
  ok(k.do({ ops: [{ op: "object.import", file: "copias.glb", name: "t" }] }))
  const st = k.doc.state, list = [...st.objects.values()].filter((o) => o.mesh), box = (o: any) => { const b = worldBox(st, o); return [...b.min, ...b.max].map((v) => Math.round(v * 1e4) / 1e4 + 0) }
  assert.equal(list.length, 4)
  // En glTF la Y va hacia arriba: (x, y, z) es aquí (x, −z, y). El giro es de 90° sobre su vertical
  assert.deepEqual(list.map(box).map((b) => b.join()).sort(), [[5, 0, 0, 6, 0, 1], [6, 0, 0, 6, 2, 2], [7, 0, 0, 8, 0, 3], [0, -4, 0, 1, -4, 1]].map((b) => b.join()).sort())
})
