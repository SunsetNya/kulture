import { test, after } from "node:test"
import assert from "./asegura.ts"
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Kulture } from "../src/engine.ts"
import { srgbToLinear } from "../src/tex/color.ts"
import { encodePNG } from "../src/look/png.ts"
import { readImage } from "../src/io/image.ts"
import { type Mat4, type Vec3, m4 } from "../src/math/vec.ts"
import { evaluatedMesh, worldBox, worldMatrix } from "../src/core/doc.ts"

const engines: Kulture[] = []
const fresh = () => {
  const k = new Kulture(mkdtempSync(join(tmpdir(), "kulture-")))
  engines.push(k)
  return k
}
after(async () => {
  for (const k of engines) await k.close()
})

/** Lee un GLB: su JSON y una función para sacar los números de un accesor. */
function readGLB(file: string) {
  const buf = readFileSync(file)
  assert.equal(buf.readUInt32LE(0), 0x46546c67, "empieza por glTF")
  assert.equal(buf.readUInt32LE(8), buf.length, "la cabecera dice el tamaño real")
  const jsonLen = buf.readUInt32LE(12)
  const gltf = JSON.parse(buf.subarray(20, 20 + jsonLen).toString("utf8"))
  const bin = buf.subarray(20 + jsonLen + 8)
  assert.equal(buf.readUInt32LE(20 + jsonLen), bin.length)
  const view = (i: number) => bin.subarray(gltf.bufferViews[i].byteOffset, gltf.bufferViews[i].byteOffset + gltf.bufferViews[i].byteLength)
  const floats = (acc: number) => {
    const a = gltf.accessors[acc], v = view(a.bufferView)
    const size = { VEC2: 2, VEC3: 3, VEC4: 4 }[a.type as "VEC2"]
    return { size, count: a.count as number, data: new Float32Array(v.buffer, v.byteOffset, a.count * size) }
  }
  const whole = (acc: number): number[] => {
    const a = gltf.accessors[acc], v = view(a.bufferView)
    return Array.from({ length: a.count }, (_, i) => (a.componentType === 5123 ? v.readUInt16LE(i * 2) : v.readUInt32LE(i * 4)))
  }
  const parent = new Map<number, number>()
  gltf.nodes.forEach((n: any, i: number) => n.children?.forEach((c: number) => parent.set(c, i)))
  /** Dónde queda un nodo en el mundo (Y arriba), con lo que le viene de sus padres. */
  const matrix = (i: number): Mat4 => {
    const n = gltf.nodes[i], [x, y, z, w] = n.rotation ?? [0, 0, 0, 1], own = n.matrix ?? m4.mul(m4.translation(n.translation ?? [0, 0, 0]), m4.mul([1 - 2 * (y * y + z * z), 2 * (x * y + z * w), 2 * (x * z - y * w), 0, 2 * (x * y - z * w), 1 - 2 * (x * x + z * z), 2 * (y * z + x * w), 0, 2 * (x * z + y * w), 2 * (y * z - x * w), 1 - 2 * (x * x + y * y), 0, 0, 0, 0, 1] as Mat4, m4.scaling(n.scale ?? [1, 1, 1])))
    return parent.has(i) ? m4.mul(matrix(parent.get(i)!), own) : own
  }
  /** Las esquinas de los triángulos de un objeto, una a una y en el mundo: lo que ve quien abre el archivo. */
  const placed = (name: string, which = 0) => {
    const at = gltf.nodes.findIndex((n: any) => n.name === name && n.mesh !== undefined), prim = gltf.meshes[gltf.nodes[at].mesh].primitives[which], M = matrix(at), N = m4.normalMatrix(M), order = whole(prim.indices)
    const take = (key: string, put: (v: number[]) => number[] = (v) => v) => {
      if (prim.attributes[key] === undefined) return null
      const { size, data } = floats(prim.attributes[key])
      return { size, count: order.length, data: Float32Array.from(order.flatMap((i) => put([...data.subarray(i * size, i * size + size)]))) }
    }
    const unit = (v: number[]) => v.map((x) => x / Math.hypot(...v))
    return {
      prim, M,
      pos: take("POSITION", (v) => m4.point(M, v as Vec3))!, nor: take("NORMAL", (v) => unit(m4.dir(N, v as Vec3)))!, uv: take("TEXCOORD_0")!,
      tan: take("TANGENT", (v) => [...unit(m4.dir(M, v.slice(0, 3) as Vec3)), v[3]])!,
    }
  }
  return { gltf, view, floats, placed, matrix }
}

const SCENE = [
  { op: "mesh.box", name: "pieza", size: [0.3, 0.2, 0.25], at: [0, 0, 0.125] },
  { op: "mesh.bevel", target: "pieza", width: 0.012, segments: 3 },
  { op: "material.create", name: "pintura", preset: "painted-metal", color: "#b8322a", wear: 0.5 },
  { op: "material.assign", target: "pieza", material: "pintura" },
  { op: "mesh.box", name: "lisa", size: 0.2, at: [1, 0, 0.1] },
  { op: "material.create", name: "gris", color: "#808080", roughness: 0.5 },
  { op: "material.assign", target: "lisa", material: "gris" },
  { op: "mesh.sphere", name: "bola", radius: 0.1, at: [-1, 0, 0.1] },
  { op: "material.create", name: "cristal", preset: "glass" },
  { op: "material.assign", target: "bola", material: "cristal" },
  { op: "mesh.box", name: "faro", size: 0.1, at: [0, 1, 0.05] },
  { op: "material.create", name: "luz", color: "#202020", emissive: "#ff8800", emissiveStrength: 5, layers: [{ name: "rayas", set: { emissiveStrength: 0 }, mask: { stripes: { size: 0.02 } } }] },
  { op: "material.assign", target: "faro", material: "luz" },
]

test("GLB con texturas: UV, tangentes, imágenes incrustadas y materiales que las usan", async () => {
  const k = fresh()
  assert.equal(k.do({ ops: SCENE }).ok, true)
  const r = await k.io({ action: "export", format: "glb", file: "escena.glb", textureSize: 256 })
  assert.equal(r.ok, true)
  assert.equal(r.textures.objects, 2, "la pieza pintada y el faro llevan capas")
  assert.deepEqual(r.textures.maps.sort(), ["color", "emissive", "normal", "orm"])
  const { gltf, view, placed } = readGLB(r.file)
  assert.equal(gltf.asset.version, "2.0")
  assert.equal(gltf.images.length, r.images)
  // Cada imagen es un PNG del tamaño pedido, dentro del propio archivo
  for (const img of gltf.images) {
    const png = view(img.bufferView)
    assert.equal(img.mimeType, "image/png")
    assert.deepEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    assert.ok([64, 128, 256].includes(png.readUInt32BE(16)), `ancho ${png.readUInt32BE(16)}`)
    assert.equal(gltf.bufferViews[img.bufferView].target, undefined, "una imagen no es un búfer de vértices")
  }
  assert.deepEqual(gltf.samplers[0], { magFilter: 9729, minFilter: 9987, wrapS: 33071, wrapT: 33071 })
  const meshOf = (name: string) => gltf.meshes[gltf.nodes.find((n: any) => n.name === name).mesh]
  // ---- la pieza pintada
  const prim = meshOf("pieza").primitives[0], mat = gltf.materials[prim.material]
  const pbr = mat.pbrMetallicRoughness
  assert.ok(pbr.baseColorTexture && pbr.metallicRoughnessTexture && mat.normalTexture)
  assert.equal(pbr.baseColorFactor, undefined, "con imagen, los factores se quedan en 1")
  assert.equal(pbr.metallicFactor, undefined)
  for (const t of [pbr.baseColorTexture.index, pbr.metallicRoughnessTexture.index, mat.normalTexture.index]) assert.ok(gltf.textures[t].source < gltf.images.length)
  const { pos, nor, uv, tan } = placed("pieza")
  assert.equal(uv.size, 2)
  assert.equal(tan.size, 4)
  assert.ok(uv.count === pos.count && tan.count === pos.count && nor.count === pos.count)
  for (let i = 0; i < uv.data.length; i++) assert.ok(uv.data[i] >= 0 && uv.data[i] <= 1)
  for (let i = 0; i < tan.count; i++) {
    const t = tan.data.subarray(i * 4, i * 4 + 4), n = nor.data.subarray(i * 3, i * 3 + 3)
    assert.ok(Math.abs(Math.hypot(t[0], t[1], t[2]) - 1) < 1e-4, "tangente unitaria")
    assert.ok(Math.abs(t[0] * n[0] + t[1] * n[1] + t[2] * n[2]) < 1e-4, "tangente apoyada en la superficie")
    assert.equal(t[3], 1)
    assert.ok(Math.abs(Math.hypot(n[0], n[1], n[2]) - 1) < 1e-4)
  }
  // La bitangente de glTF (normal × tangente) apunta hacia donde DECRECE v: el verde del mapa de normales es «arriba»
  let agree = 0, checked = 0
  for (let t = 0; t + 2 < pos.count; t += 3) {
    const p = (i: number) => pos.data.subarray((t + i) * 3, (t + i) * 3 + 3), w = (i: number) => uv.data.subarray((t + i) * 2, (t + i) * 2 + 2)
    const e1 = [p(1)[0] - p(0)[0], p(1)[1] - p(0)[1], p(1)[2] - p(0)[2]], e2 = [p(2)[0] - p(0)[0], p(2)[1] - p(0)[1], p(2)[2] - p(0)[2]]
    const du1 = w(1)[0] - w(0)[0], dv1 = w(1)[1] - w(0)[1], du2 = w(2)[0] - w(0)[0], dv2 = w(2)[1] - w(0)[1]
    const det = du1 * dv2 - du2 * dv1
    if (Math.abs(det) < 1e-9) continue
    // ∂p/∂v: hacia donde crece v sobre la superficie
    const dpdv = [(e2[0] * du1 - e1[0] * du2) / det, (e2[1] * du1 - e1[1] * du2) / det, (e2[2] * du1 - e1[2] * du2) / det]
    const n = nor.data.subarray(t * 3, t * 3 + 3), g = tan.data.subarray(t * 4, t * 4 + 3)
    const b = [n[1] * g[2] - n[2] * g[1], n[2] * g[0] - n[0] * g[2], n[0] * g[1] - n[1] * g[0]]
    checked++
    if (b[0] * dpdv[0] + b[1] * dpdv[1] + b[2] * dpdv[2] < 0) agree++
  }
  assert.equal(agree, checked, "bitangente coherente con las UV en todos los triángulos")
  // glTF es Y arriba: la pieza de 25 cm de alto queda de 0 a 0.25 en Y
  const ys = pos.data.filter((_, i) => i % 3 === 1)
  assert.ok(Math.abs(Math.max(...ys) - 0.25) < 1e-5 && Math.abs(Math.min(...ys)) < 1e-5)
  // ---- el faro: la emisión va en su imagen, el factor a 1 y la fuerza en la extensión
  const faro = gltf.materials[meshOf("faro").primitives[0].material]
  assert.ok(faro.emissiveTexture)
  assert.deepEqual(faro.emissiveFactor, [1, 1, 1])
  assert.equal(faro.extensions.KHR_materials_emissive_strength.emissiveStrength, 5)
  // ---- lo liso sigue con sus factores, ahora con la conversión de color exacta
  const lisa = meshOf("lisa").primitives[0]
  assert.equal(lisa.attributes.TEXCOORD_0, undefined)
  const gris = gltf.materials[lisa.material].pbrMetallicRoughness
  assert.ok(Math.abs(gris.baseColorFactor[0] - srgbToLinear(128 / 255)) < 1e-9)
  assert.equal(gris.roughnessFactor, 0.5)
  // ---- el vidrio viaja con sus extensiones
  const glass = gltf.materials[meshOf("bola").primitives[0].material]
  assert.equal(glass.extensions.KHR_materials_transmission.transmissionFactor, 1)
  assert.equal(glass.extensions.KHR_materials_ior.ior, 1.5)
  assert.deepEqual(gltf.extensionsUsed, ["KHR_materials_emissive_strength", "KHR_materials_ior", "KHR_materials_transmission"])
})

test("GLB: una pieza reflejada conserva las normales hacia fuera y cambia el lado de la bitangente", async () => {
  const k = fresh()
  assert.equal(k.do({ ops: [
    { op: "mesh.box", name: "a", size: [0.3, 0.2, 0.1], at: [0.5, 0, 0.05] },
    { op: "material.create", name: "m", preset: "worn-steel" }, { op: "material.assign", target: "a", material: "m" },
    { op: "object.transform", target: "a", scale: [-1, 1.5, 1] },
  ] }).ok, true)
  const r = await k.io({ action: "export", format: "glb", file: "espejo.glb", textureSize: 256 })
  const { pos, nor, tan, M } = readGLB(r.file).placed("a")
  assert.ok(m4.det3(M) > 0, "el espejo va en la malla: hay motores que no admiten escalas negativas")
  const c = [0, 1, 2].map((k) => { const v = pos.data.filter((_, i) => i % 3 === k); return (Math.min(...v) + Math.max(...v)) / 2 })
  for (let i = 0; i < pos.count; i++) {
    const p = pos.data.subarray(i * 3, i * 3 + 3), n = nor.data.subarray(i * 3, i * 3 + 3)
    assert.ok((p[0] - c[0]) * n[0] + (p[1] - c[1]) * n[1] + (p[2] - c[2]) * n[2] > 0, "la normal mira hacia fuera")
    assert.ok(Math.abs(Math.hypot(n[0], n[1], n[2]) - 1) < 1e-4)
    assert.equal(tan.data[i * 4 + 3], -1)
  }
  // Y el triángulo gira en el sentido de su normal
  for (let t = 0; t + 2 < pos.count; t += 3) {
    const p = (i: number) => pos.data.subarray((t + i) * 3, (t + i) * 3 + 3)
    const e1 = [p(1)[0] - p(0)[0], p(1)[1] - p(0)[1], p(1)[2] - p(0)[2]], e2 = [p(2)[0] - p(0)[0], p(2)[1] - p(0)[1], p(2)[2] - p(0)[2]]
    const g = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]]
    const n = nor.data.subarray(t * 3, t * 3 + 3)
    assert.ok(g[0] * n[0] + g[1] * n[1] + g[2] * n[2] > 0)
  }
})

test("GLB: sin texturas es inmediato; se pueden omitir; los otros formatos avisan", async () => {
  const k = fresh()
  assert.equal(k.do({ ops: SCENE }).ok, true)
  const plain = k.io({ action: "export", format: "glb", file: "liso.glb", textures: false }) as any
  assert.equal(plain.ok, true, "sin hornear no hay que esperar: el resultado llega al momento")
  assert.equal(plain.images, 0)
  assert.equal(readGLB(plain.file).gltf.images, undefined)
  const only = k.io({ action: "export", format: "glb", file: "una.glb", objects: ["lisa"] }) as any
  assert.equal(only.ok, true)
  assert.equal(only.objects, 1)
  const stl = k.io({ action: "export", format: "stl", file: "escena.stl" }) as any
  assert.match(stl.note, /glb/)
  assert.throws(() => k.io({ action: "export", format: "glb", textureSize: 300 }), (e: any) => /256/.test(e.message))
  // Por piezas: cada una con la suya, y el resto como siempre
  assert.throws(() => k.io({ action: "export", format: "glb", textureSize: { pieza: 300 } }), (e: any) => /textureSize\["pieza"\]/.test(e.message))
  // Dos copias de la misma pieza comparten imágenes
  assert.equal(k.do({ ops: [{ op: "object.duplicate", target: "pieza", name: "copia", move: [0, -1, 0] }] }).ok, true)
  const two = await k.io({ action: "export", format: "glb", file: "dos.glb", objects: ["pieza", "copia"], textureSize: 256 })
  assert.equal(two.textures.objects, 2)
  assert.equal(two.images, 3, "color, rugosidad/metal y normales, una sola vez")
})

test("GLB: una etiqueta sobre vidrio es opaca, y el resto de la botella sigue siendo vidrio", async () => {
  const k = fresh()
  mkdirSync(join(k.root, "proyectos"), { recursive: true })
  writeFileSync(join(k.root, "proyectos", "etiqueta.png"), encodePNG(8, 8, new Uint8Array(8 * 8 * 3).fill(230), 3))
  const done = k.do({ ops: [
    { op: "material.create", name: "vidrio", color: "#ffffff", transmission: 1, roughness: 0.05 },
    { op: "mesh.cylinder", name: "botella", radius: 0.04, height: 0.2, segments: 48, at: [0, 0, 0.1], material: "vidrio" },
    { op: "material.decal", target: "botella", image: "etiqueta.png", facing: "-y", size: [0.08, 0.1] },
  ] })
  assert.equal(done.ok, true, JSON.stringify(done.error))
  const r = await k.io({ action: "export", format: "glb", file: "botella.glb", textureSize: 256 })
  const { gltf, view } = readGLB(r.file)
  const m = gltf.materials[gltf.meshes[0].primitives[0].material], glass = m.extensions.KHR_materials_transmission
  assert.equal(glass.transmissionFactor, 1)
  assert.equal(glass.transmissionTexture.index, m.pbrMetallicRoughness.metallicRoughnessTexture.index, "comparte imagen: glTF lee el rojo")
  const img = readImage(view(gltf.images[gltf.textures[glass.transmissionTexture.index].source].bufferView), "orm")
  let clear = 0, solid = 0, between = 0
  for (let i = 0; i < img.width * img.height; i++) img.data[i * img.channels] > 250 ? clear++ : img.data[i * img.channels] < 5 ? solid++ : between++
  // La etiqueta: 8 × 10 cm de un cilindro de 503 cm² de lado y 101 de tapas (13 %)
  const share = solid / (clear + solid + between)
  assert.ok(share > 0.05 && share < 0.25, `opaco: ${share}`)
  assert.ok(between / (clear + solid) < 0.02, "sin medias tintas salvo en el borde")
})

test("GLB: barniz, pelusilla, vidrio con color y lámina translúcida van en sus extensiones", async () => {
  const k = fresh()
  const mats: [string, object][] = [["coche", { color: "#a01020", metallic: 0.5, coat: 0.8, coatRoughness: 0.1 }], ["tela", { color: "#301030", sheen: 0.5, sheenColor: "#ffffff", sheenRoughness: 0.3, specular: 0.4 }], ["vino", { color: "#ffffff", transmission: 1, ior: 1.34, attenuationColor: "#ff0000", attenuationDistance: 0.02 }], ["hoja", { color: "#00ff00", translucency: 0.4 }], ["pompa", { color: "#ffffff", transmission: 1, ior: 1, film: 420 }], ["gema", { color: "#ffffff", transmission: 1, ior: 2.4, dispersion: 0.36 }], ["mate", { color: "#808080", dispersion: 0.5 }]]
  const r0 = k.do({ ops: mats.flatMap(([name, p], i) => [{ op: "mesh.box", name: `o-${name}`, size: [0.2, 0.3, 0.06], at: [i, 0, 0] }, { op: "material.create", name, ...p }, { op: "material.assign", target: `o-${name}`, material: name }]) })
  assert.equal(r0.ok, true, JSON.stringify(r0.error))
  const r = await k.io({ action: "export", format: "glb", file: "fisico.glb" })
  const { gltf } = readGLB(r.file)
  const ext = (name: string) => gltf.materials[gltf.meshes[gltf.nodes.find((n: any) => n.name === `o-${name}`).mesh].primitives[0].material].extensions
  assert.deepEqual(ext("coche").KHR_materials_clearcoat, { clearcoatFactor: 0.8, clearcoatRoughnessFactor: 0.1 })
  assert.deepEqual(ext("tela").KHR_materials_sheen, { sheenColorFactor: [0.5, 0.5, 0.5], sheenRoughnessFactor: 0.3 })
  assert.deepEqual(ext("tela").KHR_materials_specular, { specularFactor: 0.4 })
  assert.ok(Math.abs(ext("vino").KHR_materials_volume.thicknessFactor - 0.06) < 1e-6)
  assert.deepEqual(ext("vino").KHR_materials_volume.attenuationColor, [1, 0, 0])
  assert.equal(ext("vino").KHR_materials_ior.ior, 1.34)
  assert.equal(ext("hoja").KHR_materials_diffuse_transmission.diffuseTransmissionFactor, 0.4)
  assert.deepEqual(ext("pompa").KHR_materials_iridescence, { iridescenceFactor: 1, iridescenceIor: 1.33, iridescenceThicknessMinimum: 420, iridescenceThicknessMaximum: 420 })
  assert.deepEqual([ext("gema").KHR_materials_dispersion, ext("mate")], [{ dispersion: 0.36 }, undefined], "solo un vidrio separa los colores")
  // Y vuelven al importarlo
  const back = k.do({ ops: [{ op: "object.import", file: "fisico.glb", name: "vuelta" }] }) as any, was = (name: string) => k.doc.state.materials.get(`vuelta-${name}`) as any
  assert.ok(back.ok, JSON.stringify(back.error))
  assert.deepEqual([was("pompa").film, was("pompa").filmIor, was("pompa").ior, was("gema").dispersion], [420, 1.33, 1, 0.36])
  for (const name of ["iridescence", "dispersion", "clearcoat", "sheen", "specular", "volume", "ior", "transmission", "diffuse_transmission"]) assert.ok(gltf.extensionsUsed.includes(`KHR_materials_${name}`), name)
})

test("GLB: cada pieza con su eje y colgada de su padre, y las copias con una sola malla", async () => {
  const k = fresh() as any
  const r = k.do({ ops: [
    { op: "object.empty", name: "casa", at: [2, 1, 0] },
    { op: "mesh.box", name: "puerta", size: [0.8, 0.05, 2], at: [0.4, 0, 1] },
    { op: "mesh.sphere", name: "pomo", radius: 0.04, at: [0.7, -0.05, 1] },
    { op: "object.parent", target: "pomo", parent: "puerta" }, { op: "object.parent", target: "puerta", parent: "casa" },
    { op: "object.transform", target: "puerta", set: { rotation: [0, 0, 35], scale: [-1, 1, 1.2] } }, { op: "object.transform", target: "pomo", rotate: [20, 10, 0] },
    { op: "mesh.sphere", name: "piedra", radius: 0.1, kind: "ico", subdivisions: 3, at: [0, -3, 0.1] }, { op: "object.duplicate", target: "piedra", count: 40, move: [0.25, 0, 0], rotate: [10, 0, 5] },
  ] })
  assert.ok(r.ok, JSON.stringify(r.error))
  const out = await k.io({ action: "export", format: "glb", file: "casa.glb" }), { gltf, placed } = readGLB(out.file), state = k.doc.state
  const node = (name: string) => gltf.nodes.find((n: any) => n.name === name), index = (name: string) => gltf.nodes.indexOf(node(name))
  assert.deepEqual(node("casa").children, [index("puerta")])
  assert.deepEqual(node("puerta").children, [index("pomo")])
  assert.equal(node("casa").mesh, undefined)
  // El eje de la puerta sigue donde estaba (con Y arriba), y ninguna escala es negativa
  const M = worldMatrix(state, state.objects.get("puerta")), G = placed("puerta").M
  for (const [a, b] of [[G[12], M[12]], [G[13], M[14]], [G[14], -M[13]]]) assert.ok(Math.abs(a - b) < 1e-6, `${a} y ${b}`)
  assert.ok(gltf.nodes.every((n: any) => (n.scale ?? [1]).every((s: number) => s > 0)))
  // Todo queda donde se ve en la escena, también lo que cuelga de algo en espejo, y mirando hacia fuera
  for (const id of ["puerta", "pomo", "piedra", "piedra.copia.7", "piedra.copia.40"]) {
    const o = state.objects.get(id), box = worldBox(state, o), { pos, nor } = placed(id), lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity], mid = [(box.min[0] + box.max[0]) / 2, (box.min[2] + box.max[2]) / 2, -(box.min[1] + box.max[1]) / 2]
    let out = 0
    for (let i = 0; i < pos.data.length; i += 3) {
      for (let c = 0; c < 3; c++) lo[c] = Math.min(lo[c], pos.data[i + c]), hi[c] = Math.max(hi[c], pos.data[i + c])
      if ([0, 1, 2].reduce((s, c) => s + (pos.data[i + c] - mid[c]) * nor.data[i + c], 0) > 0) out++
    }
    const want = [box.min[0], box.min[2], -box.max[1], box.max[0], box.max[2], -box.min[1]]
    ;[...lo, ...hi].forEach((v, i) => assert.ok(Math.abs(v - want[i]) < 1e-5, `${id}: ${[...lo, ...hi]} y no ${want}`))
    assert.equal(out, pos.count, `${id}: normales hacia dentro`)
  }
  // 41 piedras: una malla, con cada vértice escrito una vez
  const stones = new Set(gltf.nodes.filter((n: any) => n.name.startsWith("piedra")).map((n: any) => n.mesh)), mesh = evaluatedMesh(state.objects.get("piedra"))
  assert.equal(stones.size, 1)
  assert.equal(gltf.accessors[gltf.meshes[[...stones][0] as number].primitives[0].attributes.POSITION].count, mesh.nv)
  assert.equal(out.triangles, 41 * mesh.nf + 12 + placed("pomo").pos.count / 3)
  // Y al volver a traerlo está todo en su sitio, colgado de lo mismo, y las copias siguen compartiendo la malla
  const again = new Kulture(k.root) as any
  engines.push(again)
  const back = again.do({ ops: [{ op: "object.import", file: out.file, name: "vuelta" }] })
  assert.ok(back.ok, JSON.stringify(back.error))
  const there = again.doc.state
  assert.equal(there.objects.get("pomo").parent, "puerta")
  assert.equal(new Set([...there.objects.values()].filter((o: any) => o.id.startsWith("piedra")).map((o: any) => o.mesh)).size, 1)
  for (const id of ["puerta", "pomo", "piedra", "piedra.copia.7", "piedra.copia.40"]) {
    const a = worldBox(state, state.objects.get(id)), b = worldBox(there, there.objects.get(id))
    ;[...a.min, ...a.max].forEach((v, i) => assert.ok(Math.abs(v - [...b.min, ...b.max][i]) < 1e-5, `${id}: ${JSON.stringify([a, b])}`))
  }
})

test("GLB: cien copias con textura, de muchos tamaños, llevan unas pocas texturas", async () => {
  const k = fresh() as any
  const r = k.do({ ops: [
    { op: "mesh.plane", name: "suelo", size: [6, 6] }, { op: "mesh.sphere", name: "roca", radius: 0.1, kind: "ico", subdivisions: 2 }, { op: "material.create", name: "piedra", preset: "stone" }, { op: "material.assign", target: "roca", material: "piedra" },
    { op: "object.scatter", source: "roca", on: "suelo", count: 100, spacing: 0.3, scale: [0.7, 1.4] },
  ] })
  assert.ok(r.ok, JSON.stringify(r.error))
  const out = await k.io({ action: "export", format: "glb", file: "rocas.glb", textureSize: 256 }), { gltf } = readGLB(out.file)
  assert.equal(out.textures.objects, 100)
  // De 0.7 a 1.4 hay cuatro o cinco pasos del 20 %
  assert.ok(out.textures.sets >= 3 && out.textures.sets <= 6, `${out.textures.sets} juegos de imágenes`)
  assert.equal(new Set(gltf.nodes.filter((n: any) => n.name.startsWith("roca.")).map((n: any) => n.mesh)).size - 1 <= out.textures.sets, true)
  assert.ok(out.bytes < 3e6, `${out.bytes} bytes`)
})

test("GLB: un esqueleto en espejo sale sin escalas negativas y con la malla donde se ve", async () => {
  const k = fresh()
  assert.ok(k.do({ script: `mesh.cylinder("cola", { radius: 0.2, height: 3, rings: 12, at: [0, 0, 1.5] }); rig.create({ name: "esq", template: "chain", count: 3, prefix: "h", from: [0, 0, 0], to: [0, 0, 3] }); rig.bind(["cola"], { rig: "esq", volume: false })
    mesh.box("gorro", { size: 0.3, at: [0.4, 0, 3], parent: "cola" }); mesh.box("collar", { size: 0.1, at: [0, 0.5, 1], parent: "esq" }); object.empty("g", { children: ["esq", "cola"] }); object.transform("g", { scale: [-1, 1, 1], rotate: [0, 0, 20] })` }).ok)
  assert.ok(k.do({ ops: [{ op: "rig.pose", target: "esq", bones: { "h.2": { rotate: [0, 40, 10] } } }, { op: "anim.create", target: "esq", name: "giro", duration: 0.2 }, { op: "anim.key", target: "esq", clip: "giro", time: 0, pose: "rest" }, { op: "anim.key", target: "esq", clip: "giro", time: 0.1 }] }).ok)
  const { file } = (await k.io({ action: "export", format: "glb", file: "espejo.glb" })) as any, { gltf, floats, matrix, view } = readGLB(file)
  // Ningún nodo lleva un espejo, ni una rotación fuera de rango
  gltf.nodes.forEach((n: any, i: number) => {
    assert.ok(m4.det3(matrix(i)) > 0, `${n.name} va en espejo`)
    assert.ok((n.rotation ?? []).every((v: number) => Math.abs(v) <= 1), `${n.name}: ${n.rotation}`)
  })
  assert.equal(new Set(gltf.nodes.map((n: any) => n.name)).size, gltf.nodes.length, "dos nodos con el mismo nombre")
  // Lo que cuelga del esqueleto cuelga de su nodo
  const rig = gltf.nodes.find((n: any) => n.name === "esq")
  assert.ok(rig.children.some((c: number) => gltf.nodes[c].name === "collar"))
  // La cuenta de glTF, a mano: cada vértice cae donde lo pone Kulture, y las caras miran hacia fuera
  const node = gltf.nodes.find((n: any) => n.name === "cola"), prim = gltf.meshes[node.mesh].primitives[0], skin = gltf.skins[node.skin], raw = view(gltf.accessors[skin.inverseBindMatrices].bufferView), ibm = Float32Array.from({ length: raw.length / 4 }, (_, i) => raw.readFloatLE(i * 4))
  const joints = skin.joints.map((j: number, i: number) => m4.mul(matrix(j), Array.from(ibm.subarray(i * 16, i * 16 + 16)) as Mat4)), P = floats(prim.attributes.POSITION), W = floats(prim.attributes.WEIGHTS_0), acc = gltf.accessors[prim.attributes.JOINTS_0], jv = view(acc.bufferView)
  const out: Vec3[] = Array.from({ length: P.count }, (_, v) => {
    const p: Vec3 = [0, 0, 0]
    for (let j = 0; j < 4; j++) {
      const w = W.data[v * 4 + j], q = m4.point(joints[jv.readUInt16LE((v * 4 + j) * 2)], [P.data[v * 3], P.data[v * 3 + 1], P.data[v * 3 + 2]])
      for (let c = 0; c < 3; c++) p[c] += w * q[c]
    }
    return p
  })
  const st = k.doc.state, box = worldBox(st, st.objects.get("cola")!), side = (c: number, f: typeof Math.min) => out.reduce((a, p) => f(a, p[c]), out[0][c])
  const want = [box.min[0], box.min[2], -box.max[1], box.max[0], box.max[2], -box.min[1]], got = [side(0, Math.min), side(1, Math.min), side(2, Math.min), side(0, Math.max), side(1, Math.max), side(2, Math.max)]
  want.forEach((v, i) => assert.ok(Math.abs(v - got[i]) < 1e-4, `${got} ≠ ${want}`))
  const iv = gltf.accessors[prim.indices], ib = view(iv.bufferView)
  let volume = 0
  for (let t = 0; t < iv.count; t += 3) {
    const [a, b, c] = [0, 1, 2].map((q) => out[iv.componentType === 5123 ? ib.readUInt16LE((t + q) * 2) : ib.readUInt32LE((t + q) * 4)])
    volume += (a[0] * (b[1] * c[2] - b[2] * c[1]) + a[1] * (b[2] * c[0] - b[0] * c[2]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6
  }
  assert.ok(volume > 0.3, `volumen ${volume}`)
})

test("al exportar, el tamaño de la imagen se puede decir pieza a pieza", async () => {
  const k = fresh()
  assert.equal(k.do({ ops: SCENE }).ok, true)
  const wide = async (textureSize: unknown): Promise<Record<string, number>> => {
    const { gltf, view } = readGLB((await k.io({ action: "export", format: "glb", file: "por-piezas.glb", textureSize } as any)).file)
    return Object.fromEntries(gltf.nodes.filter((n: any) => n.mesh !== undefined).flatMap((n: any) => { const m = gltf.materials[gltf.meshes[n.mesh].primitives[0].material], q = m?.pbrMetallicRoughness?.baseColorTexture ?? m?.emissiveTexture; return q ? [[n.name, view(gltf.images[gltf.textures[q.index].source].bufferView).readUInt32BE(16)]] : [] }))
  }
  const names = Object.keys(await wide(256)), [one, other] = names
  assert.equal(names.length, 2)
  const got = await wide({ [one]: 1024, resto: 256 })
  assert.equal(got[one], 1024), assert.ok(got[other] <= 256, `${got[other]}`)
})
