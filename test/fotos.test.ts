// Fotos como textura: que se lean bien, que caigan donde y como deben (sin UV), que midan lo que dicen y que lo que se
// pega en un sitio quede en ese sitio. Las imágenes de prueba se escriben aquí mismo.

import { test, after } from "node:test"
import assert from "./asegura.ts"
import { createHash } from "node:crypto"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import type { Kulture } from "../src/engine.ts"
import { imageSize, readImage } from "../src/io/image.ts"
import { encodePNG } from "../src/look/png.ts"
import { closeGpu, gpuUnavailableReason, openGpu } from "../src/gpu/device.ts"
import { GpuTracer } from "../src/gpu/tracer.ts"
import { packScene } from "../src/render/scene.ts"
import { compileTexture, setFootprint } from "../src/tex/eval.ts"
import { objectTexture, prepareTexture, surfaceSamples } from "../src/tex/prepare.ts"
import { bakeTexture } from "../src/tex/bake.ts"
import { bakeInput } from "../src/tex/baker.ts"
import { photosOf } from "../src/tex/ir.ts"
import { loadPhoto, loadPhotos, mapsIn } from "../src/tex/photos.ts"
import { packPhoto } from "../src/tex/photo.ts"
import { SURF, SURF_SIZE } from "../src/tex/types.ts"
import { trianglesOf } from "../src/mesh/mesh.ts"
import { linearToHex } from "../src/tex/color.ts"
import { evaluatedMesh } from "../src/core/doc.ts"
import type { Vec3 } from "../src/math/vec.ts"
import { type Pixel, BLUE, GREEN, JPEG, RED, YELLOW, fresh, nameOf, ok, paint, put, quarters } from "./ayuda.ts"

const gpu = await openGpu()
after(() => closeGpu())

/** El color de un objeto en un punto suyo (en sus ejes), mirando hacia `n`. */
function colorAt(k: Kulture, id: string, p: Vec3, n: Vec3): string {
  const out = new Float64Array(SURF_SIZE)
  objectTexture(k.doc.state, k.doc.state.objects.get(id)!).surface(0, p, n, 0, 0, out)
  return nameOf(out)
}

test("se leen PNG y JPEG, y lo que no se puede leer se dice", () => {
  // Un JPEG de 16 × 16 hecho con otro programa: izquierda roja, derecha azul
  const jpg = JPEG, a = readImage(jpg, "a.jpg")
  assert.deepEqual([a.width, a.height, a.channels, a.bits], [16, 16, 3, 8])
  const at = (x: number, y: number) => [...a.data.subarray((y * 16 + x) * 3, (y * 16 + x) * 3 + 3)]
  for (const [x, want] of [[3, [200, 30, 30]], [12, [30, 30, 200]]] as [number, number[]][]) at(x, 8).forEach((v, i) => assert.ok(Math.abs(v - want[i]) < 6, `${x}: ${at(x, 8)}`))
  const data = Uint8Array.from({ length: 5 * 3 * 4 }, (_, i) => (i * 37) & 255), b = readImage(encodePNG(5, 3, data, 4), "b.png")
  assert.deepEqual([...b.data], [...data])
  assert.throws(() => readImage(Buffer.from("<!doctype html><html>"), "x.jpg"), /página web|HTML/i)
  assert.throws(() => readImage(jpg.subarray(0, 60), "corta.jpg"))
})

test("la foto se ve de frente en cada cara, con su arriba arriba y a su tamaño en metros", () => {
  const k = fresh()
  paint(k, "fotos/cuartos.png", 64, 64, quarters)
  const r = ok(k.do({ ops: [{ op: "mesh.box", name: "cubo", size: 2 }, { op: "material.create", name: "m", photo: { file: "fotos/cuartos.png", size: 1 } }, { op: "material.assign", target: "cubo", material: "m" }] }))
  assert.deepEqual(r.results[1].photo.size, [1, 1])
  // Cara, su derecha y su arriba para quien la mira de frente
  const faces: [Vec3, Vec3, Vec3][] = [[[0, -1, 0], [1, 0, 0], [0, 0, 1]], [[0, 1, 0], [-1, 0, 0], [0, 0, 1]], [[1, 0, 0], [0, 1, 0], [0, 0, 1]], [[-1, 0, 0], [0, -1, 0], [0, 0, 1]], [[0, 0, 1], [1, 0, 0], [0, 1, 0]]]
  for (const [n, right, up] of faces) {
    const at = (a: number, b: number) => colorAt(k, "cubo", [0, 1, 2].map((i) => n[i] + a * right[i] + b * up[i]) as Vec3, n)
    // La foto empieza en el origen: su primer cuarto de abajo a la izquierda es el azul, y a un metro se repite
    assert.deepEqual([at(0.25, 0.25), at(0.75, 0.25), at(0.25, 0.75), at(0.75, 0.75)], ["azul", "amarillo", "rojo", "verde"], JSON.stringify(n))
    // Los bordes no casan: se repite en espejo, sin junta
    assert.deepEqual([at(-0.25, 0.25), at(-0.75, 0.25), at(0.25, -0.25)], ["azul", "amarillo", "azul"])
  }
  ok(k.do({ ops: [{ op: "material.update", id: "m", photo: { file: "fotos/cuartos.png", size: 1, repeat: "tile" } }] }))
  assert.deepEqual([colorAt(k, "cubo", [-0.75, -1, 0.25], [0, -1, 0]), colorAt(k, "cubo", [0.25, -1, -0.75], [0, -1, 0])], ["azul", "azul"])
  // Girada un cuarto de vuelta en contra del reloj, lo de la derecha pasa arriba
  ok(k.do({ ops: [{ op: "material.update", id: "m", photo: { file: "fotos/cuartos.png", size: 1, turn: 90, repeat: "tile" } }] }))
  const at = (a: number, b: number) => colorAt(k, "cubo", [a, -1, b], [0, -1, 0])
  assert.deepEqual([at(-0.25, 0.25), at(-0.25, 0.75), at(-0.75, 0.25), at(-0.75, 0.75)], ["azul", "amarillo", "rojo", "verde"])
})

test("`color` es el color medio que queda, y la rugosidad y el metal salen de sus mapas", () => {
  const k = fresh()
  paint(k, "m/pared_diff_1k.png", 32, 32, (x, y) => ((x >> 2) + (y >> 2)) & 1 ? [200, 180, 160] : [120, 110, 90])
  paint(k, "m/pared_rough_1k.png", 32, 32, (x) => [x < 16 ? 50 : 150])
  paint(k, "m/pared_metal_1k.png", 32, 32, (_x, y) => [y < 16 ? 255 : 0])
  paint(k, "m/pared_nor_dx_1k.png", 32, 32, () => [128, 128, 255])
  paint(k, "m/pared_nor_gl_1k.png", 32, 32, () => [128, 128, 255])
  assert.deepEqual(mapsIn(join(k.root, "proyectos", "m")), { color: "m/pared_diff_1k.png", roughness: "m/pared_rough_1k.png", metallic: "m/pared_metal_1k.png", normal: "m/pared_nor_gl_1k.png" })
  ok(k.do({ ops: [{ op: "mesh.plane", name: "muro", size: [2, 2] }, { op: "material.create", name: "m", photo: { file: "m", size: 0.5 }, color: "#4f7a5a" }, { op: "material.assign", target: "muro", material: "m" }] }))
  const o = k.doc.state.objects.get("muro")!, ot = objectTexture(k.doc.state, o), s = surfaceSamples(ot.tri, 4000, 3), out = new Float64Array(SURF_SIZE), sum = new Float64Array(5)
  for (let i = 0; i < s.count; i++) {
    ot.surface(0, s.p.subarray(i * 3, i * 3 + 3), s.n.subarray(i * 3, i * 3 + 3), 0, 0, out)
    for (let c = 0; c < 5; c++) sum[c] += out[c] / s.count
    assert.ok([50, 150].some((v) => Math.abs(out[4] - v / 255) < 0.21))
  }
  const hex = linearToHex(sum[0], sum[1], sum[2])
  for (const i of [1, 3, 5]) assert.ok(Math.abs(parseInt(hex.slice(i, i + 2), 16) - parseInt("#4f7a5a".slice(i, i + 2), 16)) <= 3, hex)
  assert.ok(Math.abs(sum[3] - 0.5) < 0.04 && Math.abs(sum[4] - 100 / 255) < 0.02, `${sum[3]} ${sum[4]}`)
})

test("el relieve de un mapa de normales y el de una altura suben hacia donde toca", () => {
  const k = fresh()
  // Una ladera que sube hacia la derecha y hacia arriba: pendiente 0.5 a lo ancho y 0.25 a lo alto
  const l = Math.hypot(0.5, 0.25, 1), n = [-0.5 / l, -0.25 / l, 1 / l].map((v) => Math.round(v * 127 + 128))
  paint(k, "n/gris.png", 16, 16, () => [128, 128, 128])
  paint(k, "n/normal.png", 16, 16, () => n)
  // Y una rampa de altura de 0 a 1 a lo ancho (en espejo no hay salto)
  paint(k, "n/alto.png", 64, 64, (x) => [x * 4])
  ok(k.do({ ops: [
    { op: "mesh.box", name: "cubo", size: 2 }, { op: "material.create", name: "a", photo: { color: "n/gris.png", normal: "n/normal.png", size: 1 } }, { op: "material.assign", target: "cubo", material: "a" },
    { op: "mesh.box", name: "otro", size: 2 }, { op: "material.create", name: "b", photo: { color: "n/gris.png", height: "n/alto.png", size: 1, depth: 0.1, repeat: "mirror" } }, { op: "material.assign", target: "otro", material: "b" },
  ] }))
  const g = new Float64Array(3), grad = (id: string, p: Vec3, d: Vec3) => {
    compileTexture(prepareTexture(k.doc.state, k.doc.state.objects.get(id)!)).heightGradient(0, ...p, ...d, 0, 1e-3, g)
    return [...g]
  }
  const near = (got: number[], want: number[], tol: number) => got.forEach((v, i) => assert.ok(Math.abs(v - want[i]) < tol, `${got.map((x) => x.toFixed(3))} en vez de ${want}`))
  near(grad("cubo", [0.3, -1, 0.3], [0, -1, 0]), [0.5, 0, 0.25], 0.02)
  near(grad("cubo", [0.3, 1, 0.3], [0, 1, 0]), [-0.5, 0, 0.25], 0.02)
  near(grad("cubo", [0.3, 0.3, 1], [0, 0, 1]), [0.5, 0.25, 0], 0.02)
  // 0.1 m de alto en 1 m de ancho
  near(grad("otro", [0.4, -1, 0.3], [0, -1, 0]), [0.1, 0, 0], 0.005)
  // Con el giro, la ladera gira con la foto
  ok(k.do({ ops: [{ op: "material.update", id: "a", photo: { color: "n/gris.png", normal: "n/normal.png", size: 1, turn: 90 } }] }))
  near(grad("cubo", [0.3, -1, 0.3], [0, -1, 0]), [-0.25, 0, 0.5], 0.02)
})

test("lo transparente agujerea el objeto, y sin la imagen queda el color liso y se avisa", async () => {
  const k = fresh()
  paint(k, "hoja.png", 32, 32, (x) => [40, 140, 50, x < 16 ? 255 : 0])
  ok(k.do({ ops: [{ op: "mesh.plane", name: "hoja", size: [1, 1] }, { op: "material.create", name: "m", photo: { file: "hoja.png", size: 1 } }, { op: "material.assign", target: "hoja", material: "m" }] }))
  const { scene } = packScene(k.doc.state, { width: 16, height: 16 })
  assert.equal(scene.triFlags[0], 1, "la luz tiene que poder cruzarla")
  assert.ok(Math.abs(scene.objects[0].slotMean[SURF.OPACITY] - 0.5) < 0.05, String(scene.objects[0].slotMean[SURF.OPACITY]))
  // Un documento cuya foto ya no está se abre y se dibuja igual
  const lost = fresh()
  lost.doc = k.doc
  const m = k.doc.state.materials.get("m")!, gone = { ...m, layers: [{ ...m.layers![0], set: { photo: { ...m.layers![0].set.photo!, maps: { color: "no-esta.png" } } } }] }
  const st = { ...k.doc.state, materials: new Map([...k.doc.state.materials, ["m", gone]]) }
  const w = packScene(st, { width: 16, height: 16 }).warnings
  assert.ok(w.some((t) => /no-esta\.png/.test(t)), w.join("\n"))
})

test("los bordes de un recorte no cogen el color del fondo, y el visor y el GLB lo reciben como recorte", async () => {
  // Una hoja verde sobre fondo negro transparente, como llegan casi todas
  const k = fresh()
  paint(k, "fotos/hoja.png", 64, 64, (x, y) => (Math.hypot(x - 31.5, y - 31.5) < 20 ? [40, 180, 60, 255] : [0, 0, 0, 0]))
  paint(k, "fotos/vidriera.png", 16, 16, () => [40, 180, 60, 120])
  ok(k.do({ ops: [
    { op: "material.create", name: "hoja", photo: { file: "fotos/hoja.png", size: 1 } }, { op: "material.create", name: "entera", photo: { file: "fotos/hoja.png", size: 1, alpha: "ignore" } },
    { op: "material.create", name: "vidriera", photo: { file: "fotos/vidriera.png", size: 1 } },
    ...["hoja", "entera", "vidriera"].flatMap((id, i) => [{ op: "mesh.plane", name: `p-${id}`, size: [1, 1], at: [i * 2, 0, 0] }, { op: "material.assign", target: `p-${id}`, material: id }]),
  ] }))
  const st = k.doc.state, bake = (id: string) => bakeTexture(bakeInput(st, st.objects.get(id)!, 256))
  const leaf = bake("p-hoja"), n = leaf.size * leaf.size
  assert.equal(leaf.alpha, "mask")
  assert.equal(bake("p-vidriera").alpha, "blend")
  assert.equal(bake("p-entera").alpha, "opaque", "ignore no hace caso de lo transparente")
  // Ni un punto oscuro: ni en el borde ni en el hueco, que es lo que mezclan los niveles pequeños de la textura
  let dark = 0, clear = 0
  for (let i = 0; i < n; i++) {
    if (leaf.maps.color![i * 4 + 1] < 165) dark++
    if (leaf.maps.color![i * 4 + 3] < 30) clear++
  }
  assert.ok(clear > n * 0.2, "tiene huecos")
  assert.equal(dark, 0, "los huecos llevan el verde de la hoja, no el negro del fondo")
  // La foto vista de lejos (niveles pequeños) tampoco se oscurece
  const data = loadPhoto(photosOf([st.materials.get("hoja")!])[0].maps)
  for (let level = 0; level < data.levels; level++) {
    const w = Math.max(1, data.width >> level), h = Math.max(1, data.height >> level)
    for (let i = 0; i < w * h; i++) {
      const g = ((data.words[(data.at[level] + i) * data.stride] >>> 8) & 255) / 255
      assert.ok(Math.abs(g * g - 0.456) < 0.03, `nivel ${level}, punto ${i}: ${g * g}`)
    }
  }
  const glb = await k.io({ action: "export", file: "hojas.glb" }) as any, bin = readFileSync(glb.file ?? join(k.root, "proyectos", "hojas.glb"))
  const json = JSON.parse(bin.toString("utf8", 20, 20 + bin.readUInt32LE(12)))
  const mode = (id: string) => json.materials.find((m: any) => m.name === `p-${id}`)?.alphaMode ?? "OPAQUE"
  assert.deepEqual(["hoja", "entera", "vidriera"].map(mode), ["MASK", "OPAQUE", "BLEND"])
})

test("material.decal con straight va recta y centrada en el punto, sin torcerse con la superficie", () => {
  // Una bola vista de frente, con el centro de la imagen lejos del suyo: siguiendo la superficie, la imagen saldría girada hacia ese lado
  const R = 0.5, C = 0.3, frente = (x: number, z: number): Vec3 => [x, -Math.sqrt(R * R - x * x - (z - 1) ** 2), z], normal = (p: Vec3): Vec3 => [p[0] / R, p[1] / R, (p[2] - 1) / R]
  const con = (more: object): Kulture => { const k = fresh(); paint(k, "cuatro.png", 64, 64, quarters); ok(k.do({ ops: [{ op: "mesh.sphere", name: "bola", radius: R, segments: 96, at: [0, 0, 1] }, { op: "material.decal", target: "bola", image: "cuatro.png", facing: "-y", at: [C, -1, 1], size: 0.3, set: { roughness: 1 }, ...more }] })); return k }
  const k = con({ straight: true }), en = (dx: number, dz: number, back = 1): string => { const p = frente(C + dx, 1 + dz); p[1] *= back; return (colorAt(k, "bola", [p[0], p[1], p[2] - 1], normal(p))) }
  // Cada cuarto en su sitio, medido desde delante, y justo hasta el borde
  assert.deepEqual([en(-0.02, 0.02), en(0.02, 0.02), en(-0.02, -0.02), en(0.02, -0.02)], ["rojo", "verde", "azul", "amarillo"])
  assert.deepEqual([en(-0.14, 0.14), en(0.14, 0.14), en(-0.14, -0.14), en(0.14, -0.14)], ["rojo", "verde", "azul", "amarillo"])
  // Fuera del recuadro y por la espalda, nada
  const nada = en(-0.3, 0); assert.ok(!["rojo", "verde", "azul", "amarillo"].includes(nada), nada); assert.equal(en(0.02, 0.02, -1), nada)
  assert.throws(() => con({ straight: true, wrap: true }), /una de las dos/)
})

test("material.decal pega la imagen donde se pide, del derecho y sin salirse", () => {
  const k = fresh()
  paint(k, "logo.png", 64, 64, quarters)
  ok(k.do({ ops: [
    { op: "material.create", name: "carton", color: "#c8a878" },
    { op: "mesh.box", name: "caja", size: [0.4, 0.3, 0.2], at: [2, 1, 0.1], rotate: [0, 0, 30] }, { op: "mesh.box", name: "gemela", size: 0.2 },
    { op: "material.assign", target: ["caja", "gemela"], material: "carton" },
  ] }))
  const r = ok(k.do({ ops: [{ op: "material.decal", target: "caja", image: "logo.png", facing: [Math.sin(Math.PI / 6), -Math.cos(Math.PI / 6), 0], size: 0.1, name: "logo" }] })).results[0]
  assert.equal(r.material, "carton-caja")
  assert.equal(k.doc.state.objects.get("gemela")!.materials[0], "carton")
  // La caja está girada, pero en sus ejes el logo va en el centro de su cara delantera
  const at = (x: number, z: number) => colorAt(k, "caja", [x, -0.15, z], [0, -1, 0])
  assert.deepEqual([at(-0.02, 0.02), at(0.02, 0.02), at(-0.02, -0.02), at(0.02, -0.02)], ["rojo", "verde", "azul", "amarillo"])
  assert.equal(at(0.06, 0), "#c8a878")
  assert.equal(colorAt(k, "caja", [0, 0.15, 0], [0, 1, 0]), "#c8a878", "no debe salir por detrás")
  // Llenar un lado y girar
  ok(k.do({ ops: [{ op: "mesh.box", name: "tele", size: [1.6, 0.05, 0.9], at: [0, 3, 1] }, { op: "material.decal", target: "tele", image: "logo.png", size: "fit", glow: 2 }] }))
  const tv = (x: number, z: number) => colorAt(k, "tele", [x, -0.025, z], [0, -1, 0])
  assert.deepEqual([tv(-0.78, 0.43), tv(0.78, 0.43), tv(-0.78, -0.43), tv(0.78, -0.43)], ["rojo", "verde", "azul", "amarillo"])
  const out = new Float64Array(SURF_SIZE)
  objectTexture(k.doc.state, k.doc.state.objects.get("tele")!).surface(0, [-0.5, -0.025, 0.3], [0, -1, 0], 0, 0, out)
  assert.ok(Math.abs(out[SURF.ER] - 2 * out[SURF.R]) < 1e-6 && out[SURF.ER] > 0.5)
})

test("en una botella la imagen se enrolla sin estirarse", () => {
  const k = fresh()
  paint(k, "etiqueta.png", 64, 64, quarters)
  const R = 0.04
  ok(k.do({ ops: [{ op: "material.create", name: "vidrio", color: "#ffffff", transmission: 1, roughness: 0.05 }, { op: "mesh.cylinder", name: "botella", radius: R, height: 0.2, segments: 96, at: [1, 1, 0.1], smooth: 40 }, { op: "material.assign", target: "botella", material: "vidrio" }] }))
  const r = ok(k.do({ ops: [{ op: "material.decal", target: "botella", image: "etiqueta.png", at: [1, 1 - R, 0.1], size: 0.1 }] })).results[0]
  assert.ok(r.wrapped && Math.abs(r.radius - R) < 0.001, JSON.stringify(r))
  // A 0.045 m de arco del centro (64°), casi en el borde de la etiqueta, y a 0.055 ya fuera
  const at = (arc: number, z: number) => {
    const a = arc / R
    return colorAt(k, "botella", [R * Math.sin(a), -R * Math.cos(a), z], [Math.sin(a), -Math.cos(a), 0])
  }
  assert.deepEqual([at(-0.045, 0.04), at(0.045, 0.04), at(-0.045, -0.04), at(0.045, -0.04)], ["rojo", "verde", "azul", "amarillo"])
  assert.equal(at(0.055, 0.02), "#ffffff")
  // La etiqueta es opaca aunque la botella sea de vidrio
  const out = new Float64Array(SURF_SIZE), tex = objectTexture(k.doc.state, k.doc.state.objects.get("botella")!)
  tex.surface(0, [0, -R, 0.03], [0, -1, 0], 0, 0, out)
  assert.equal(out[SURF.TRANSMISSION], 0)
  tex.surface(0, [0, R, 0.03], [0, 1, 0], 0, 0, out)
  assert.equal(out[SURF.TRANSMISSION], 1)
})

test("una foto que no existe o un parámetro de otro programa se explican", () => {
  const k = fresh()
  paint(k, "biblioteca/roble/roble_diff.png", 16, 16, () => [120, 90, 60])
  writeFileSync(join(k.root, "proyectos", "biblioteca", "roble", "ficha.json"), JSON.stringify({ id: "roble", name: "Roble", kind: "texture", size: [1.5, 1.5], maps: { color: "biblioteca/roble/roble_diff.png" }, source: "prueba", license: "CC0" }))
  const fail = (photo: unknown) => {
    const r = k.do({ ops: [{ op: "material.create", name: "x", photo }] }) as any
    assert.equal(r.ok, false)
    return JSON.stringify(r.error)
  }
  assert.match(fail("robre"), /Descargadas: roble/)
  assert.match(fail({ file: "roble", scale: 3 }), /size/)
  assert.match(fail({ file: "../../../secreto.png" }), /No hay ninguna foto/)
  const r = ok(k.do({ ops: [{ op: "material.create", name: "suelo", photo: "roble" }] })).results[0]
  assert.deepEqual(r.photo.size, [1.5, 1.5])
})

test("GPU: las fotos dan lo mismo que en la CPU", { skip: gpu ? false : `sin tarjeta gráfica: ${gpuUnavailableReason()}` }, async () => {
  const k = fresh()
  // Color, opacidad y tres mapas de tamaños distintos, con detalle en todas las escalas
  const wave: Pixel = (x, y) => [128 + 90 * Math.sin(x * 0.4) * Math.cos(y * 0.23), 90 + 80 * Math.sin(x * 0.11 + y * 0.3), 60 + ((x * 7 + y * 13) % 90), 255 * Math.min(1, Math.max(0, 0.5 + Math.sin(x * 0.2 + y * 0.1)))].map(Math.round)
  paint(k, "f/a_color.png", 128, 96, wave)
  paint(k, "f/a_rough.png", 128, 96, (x, y) => [(x * 5 + y * 3) % 256])
  paint(k, "f/a_metal.png", 64, 48, (x) => [x * 4])
  paint(k, "f/a_height.png", 128, 96, (x, y) => [Math.round(128 + 120 * Math.sin(x * 0.15) * Math.sin(y * 0.2))])
  paint(k, "f/b.png", 100, 60, (x, y) => wave(x, y).slice(0, 3))
  paint(k, "f/n.png", 100, 60, (x, y) => [128 + Math.round(60 * Math.sin(x * 0.3)), 128 + Math.round(60 * Math.cos(y * 0.25)), 220])
  const full = { color: "f/a_color.png", roughness: "f/a_rough.png", metallic: "f/a_metal.png", height: "f/a_height.png" }, plain = { color: "f/b.png", normal: "f/n.png" }
  const looks: Record<string, unknown>[] = [
    { set: { photo: { ...full, size: 0.3 } } }, { set: { photo: { ...full, size: 0.2, alpha: "blend", turn: 33, offset: [0.03, 0.07], relief: 2 } } }, { set: { photo: { ...plain, size: [0.3, 0.1], repeat: "random" }, color: "#a05030", roughness: 0.3 } },
    { set: { photo: { ...plain, size: 0.15, repeat: "mirror", project: "x" } }, amount: 0.6 }, { set: { photo: { ...plain, size: 0.4, glow: 3 }, metallic: 0.7 }, mask: { noise: {}, coverage: 0.5 } },
    { set: { color: "#ff0000", height: 0.001 }, mask: { image: { ...full, size: 0.2, channel: "roughness" }, coverage: 0.4 } }, { set: { color: ["#ff0000", "#00ff00"], transmission: 0.4 }, mask: { image: { ...plain, size: 0.1 } } }, { set: { roughness: 0.1 }, mask: { image: { ...full, channel: "alpha", size: 0.3, alpha: "ignore" }, invert: true } },
    { set: { photo: { ...full, size: 0.25, alpha: "ignore" } }, blend: "multiply" },
  ]
  const cuts: any[] = [undefined, { by: "parts" }, { by: "tiles", size: [0.2, 0.07], gap: 0.004, tilt: 0.02 }, "object"]
  const ops: any[] = []
  looks.forEach((l, i) => {
    ops.push({ op: "mesh.sphere", name: `o${i}`, radius: 0.3, segments: 24, rings: 16, at: [i * 0.7, 0, 0.3], smooth: 180 }, { op: "material.create", name: `m${i}`, color: "#8899aa", ...(cuts[i % 4] ? { pieces: cuts[i % 4] } : {}), layers: [{ name: "a", ...l }] }, { op: "material.assign", target: `o${i}`, material: `m${i}` })
  })
  // Pegadas: una plana, otra enrollada y una con transparencia
  ops.push({ op: "mesh.box", name: "p0", size: 0.4, at: [0, 3, 0.2] }, { op: "material.decal", target: "p0", image: { ...plain }, size: 0.3, turn: 20 })
  ops.push({ op: "mesh.cylinder", name: "p1", radius: 0.15, height: 0.4, segments: 32, at: [1, 3, 0.2], smooth: 40 }, { op: "material.decal", target: "p1", image: { ...full }, size: 0.35 })
  // Con sus propias UV: una esfera traída de un OBJ, con la foto al derecho, en espejo y girada
  const lines: string[] = [], N = 12, M = 8
  for (let j = 0; j <= M; j++) for (let i = 0; i <= N; i++) {
    const a = (2 * Math.PI * i) / N, b = (Math.PI * j) / M
    lines.push(`v ${0.3 * Math.sin(b) * Math.cos(a)} ${0.3 * Math.cos(b)} ${0.3 * Math.sin(b) * Math.sin(a)}`, `vt ${(2.5 * i) / N} ${1.7 - (1.7 * j) / M}`)
  }
  for (let j = 0; j < M; j++) for (let i = 0; i < N; i++) lines.push(`f ${[[j, i], [j, i + 1], [j + 1, i + 1], [j + 1, i]].map(([y, x]) => `${y * (N + 1) + x + 1}/${y * (N + 1) + x + 1}`).join(" ")}`)
  put(k, "f/esfera.obj", lines.join("\n"))
  ;[{ ...full, size: 1 }, { ...plain, size: 1, turn: 25, offset: [0.2, 0.1], repeat: "mirror" }, { ...full, size: [0.5, 0.7], alpha: "blend", relief: 3 }].forEach((photo, i) =>
    ops.push({ op: "material.create", name: `u${i}`, color: "#8899aa", photo: { ...photo, project: "uv" } }, { op: "object.import", file: "f/esfera.obj", name: `uv${i}`, at: [i * 0.7, 5, 0], material: `u${i}` }))
  const r: any = k.do({ ops })
  assert.ok(r.ok, JSON.stringify(r.error))
  const st = k.doc.state, { scene } = packScene(st, { width: 16, height: 16 })
  const points: any[] = [], want: number[][] = [], out = new Float64Array(SURF_SIZE), g = new Float64Array(3)
  scene.objects.forEach((o, i) => {
    const obj = st.objects.get(o.id)!, s = surfaceSamples(trianglesOf(evaluatedMesh(obj), obj.smooth), 200, i + 1), tex = compileTexture(o.prep)
    for (let j = 0; j < s.count; j++) {
      const v = Float32Array.from([s.p[j * 3], s.p[j * 3 + 1], s.p[j * 3 + 2], s.n[j * 3], s.n[j * 3 + 1], s.n[j * 3 + 2]]), foot = Math.fround([0, 0.002, 0.03][j % 3])
      points.push({ obj: i, slot: s.slot[j], p: [v[0], v[1], v[2]], n: [v[3], v[4], v[5]], tri: s.tri[j], lod: 0, foot })
      setFootprint(foot)
      tex.surface(s.slot[j], v[0], v[1], v[2], v[3], v[4], v[5], s.tri[j], 0, out)
      tex.heightGradient(s.slot[j], v[0], v[1], v[2], v[3], v[4], v[5], s.tri[j], Math.fround(1e-3), g)
      want.push([...out.subarray(0, 12), out[SURF.COAT], g[0], g[1], g[2]])
    }
  })
  setFootprint(0)
  const got = await GpuTracer.probe(gpu!, scene, points), bad = new Map<string, number>()
  let seen = 0
  for (let i = 0; i < points.length; i++)
    for (let c = 0; c < 16; c++) {
      const id = scene.objects[points[i].obj].id
      if (c > 12) seen = Math.max(seen, Math.abs(want[i][c]))
      if (Math.abs(got[i * 16 + c] - want[i][c]) > (c < 13 ? 0.01 : 0.03) * (c > 4 && c < 8 ? 3 : 1)) bad.set(id, (bad.get(id) ?? 0) + 1)
    }
  assert.ok(seen > 0.2, "las fotos de la prueba tienen que dar relieve")
  for (const [id, n] of bad) assert.ok(n <= 8, `${id}: ${n} valores distintos`)
})

test("look enseña la foto donde está, los agujeros dejan ver lo de detrás y el resto de modos no cambia", () => {
  const k = fresh()
  // Mitad izquierda roja, mitad derecha verde; y una reja con la mitad de abajo transparente
  paint(k, "mitades.png", 8, 8, (x) => (x < 4 ? [220, 20, 20] : [20, 200, 20]))
  paint(k, "reja.png", 8, 8, (_x, y) => (y < 4 ? [30, 30, 220, 255] : [30, 30, 220, 0]))
  ok(k.do({ ops: [
    { op: "material.create", name: "m", photo: { file: "mitades.png", size: 1, repeat: "tile" } }, { op: "mesh.box", name: "panel", size: [1, 0.1, 1], at: [0, 0, 0.5], material: "m" },
    { op: "material.create", name: "r", photo: { file: "reja.png", size: 1, repeat: "tile" } }, { op: "mesh.box", name: "reja", size: [1, 0.02, 1], at: [0, -0.5, 0.5], material: "r" },
  ] }))
  const at = (img: { width: number; channels: number; data: ArrayLike<number> }, x: number, y: number) => [0, 1, 2].map((c) => img.data[(Math.round(y * img.width) * img.width + Math.round(x * img.width)) * img.channels + c])
  const see = (o: object) => readImage(k.look({ views: ["front"], size: 256, labels: false, grid: false, ...o }).png, "vista")
  const solo = see({ focus: ["panel"], only: true }), [l, r] = [at(solo, 0.3, 0.5), at(solo, 0.7, 0.5)]
  assert.ok((l[0] > 1.5 * l[1]) !== (r[0] > 1.5 * r[1]), `una mitad de cada color: ${l} | ${r}`)
  const both = see({}), up = at(both, 0.3, 0.3), down = at(both, 0.3, 0.7)
  assert.ok([up, down].some((c) => c[2] > 1.5 * Math.max(c[0], c[1])) && [up, down].some((c) => c[2] < Math.max(c[0], c[1])), `reja y hueco: ${up} | ${down}`)
  const clay = at(see({ mode: "clay", focus: ["panel"], only: true }), 0.3, 0.5)
  assert.ok(Math.max(...clay) - Math.min(...clay) < 20, `en arcilla no hay color: ${clay}`)
})

test("la biblioteca busca, enseña miniaturas y descarga con comprobación, sin salir de su carpeta", async () => {
  const k = fresh(), real = globalThis.fetch, asked: string[] = [], sent = new Set<string>()
  const pic = encodePNG(16, 16, new Uint8Array(16 * 16 * 3).fill(90), 3), md5 = createHash("md5").update(pic).digest("hex")
  const file = (name: string, hash = md5) => ({ jpg: { url: `https://dl.polyhaven.org/${name}`, size: pic.length, md5: hash } })
  const reply = (body: unknown) => new Response(body instanceof Uint8Array ? new Uint8Array(body) : JSON.stringify(body))
  let bad = false
  globalThis.fetch = (async (u: URL, o: RequestInit) => {
    asked.push(u.href)
    sent.add(JSON.stringify(o.headers))
    if (u.pathname === "/assets") return reply({
      oak_floor: { name: "Oak Floor", tags: ["wood", "planks"], categories: ["floor"], dimensions: [1800, 900], thumbnail_url: "https://cdn.polyhaven.com/a.png", download_count: 10 },
      red_brick: { name: "Red Brick", tags: ["wall"], categories: ["brick"], dimensions: [2000, 2000], thumbnail_url: "https://otra.example/b.png", download_count: 9000 },
      "../malo": { name: "x" },
    })
    if (u.pathname === "/files/oak_floor") return reply({ Diffuse: { "2k": file("d.jpg", bad ? "0".repeat(32) : md5) }, nor_gl: { "2k": file("n.jpg") }, arm: { "2k": file("a.jpg") } })
    if (u.pathname === "/files/red_brick") return reply({ Diffuse: { "2k": { jpg: { url: "https://otra.example/x.jpg", size: 5, md5 } } } })
    return reply(pic)
  }) as unknown as typeof fetch
  try {
    const r = (await k.io({ action: "library", query: "suelo de roble" })) as any
    assert.deepEqual([r.results[0].id, r.results[0].size, r.results.length], ["oak_floor", [1.8, 0.9], 1])
    assert.ok(readImage(r.png, "hoja").width > 200)
    bad = true
    await assert.rejects(async () => k.io({ action: "fetch", id: "oak_floor" }), /estropeado/)
    assert.ok(!existsSync(join(k.root, "proyectos", "biblioteca", "oak_floor")), "a medias no se queda nada")
    bad = false
    const got = (await k.io({ action: "fetch", id: "oak_floor" })) as any
    assert.deepEqual(got.maps, ["color", "normal", "arm"])
    assert.match(got.source, /Poly Haven/)
    const calls = asked.length
    assert.equal(((await k.io({ action: "fetch", id: "oak_floor" })) as any).already, true)
    assert.equal(asked.length, calls, "lo ya bajado no vuelve a la red")
    assert.deepEqual(ok(k.do({ ops: [{ op: "material.create", name: "suelo", photo: "oak_floor" }] })).results[0].photo.size, [1.8, 0.9])
    // Ni otro servidor ni otra carpeta
    await assert.rejects(async () => k.io({ action: "fetch", id: "red_brick" }), /no descarga de "otra\.example"/)
    await assert.rejects(async () => k.io({ action: "fetch", id: "../malo" }), /necesita el `id`/)
    assert.ok(asked.every((u) => /^https:\/\/(api|cdn)\.polyhaven\.com\/|^https:\/\/dl\.polyhaven\.org\//.test(u)), asked.join("\n"))
    // Se presenta con su nombre y no manda nada más
    assert.deepEqual([...sent], [JSON.stringify({ "User-Agent": process.env.KULTURE_USER_AGENT || "Kulture" })])
  } finally {
    globalThis.fetch = real
  }
})

test("muchas fotos a la vez, entre los hilos, dan lo mismo que una a una, y la que está rota no estorba a las demás", () => {
  const k = fresh(), png = (name: string, w: number, h: number, c: 3 | 4, seed: number): string => { let s = seed; put(k, `muchas/${name}.png`, encodePNG(w, h, Uint8Array.from({ length: w * h * c }, () => (s = (s * 48271) % 2147483647) & 255), c)); return `muchas/${name}.png` }
  put(k, "muchas/rota.png", Buffer.from(encodePNG(32, 32, Uint8Array.from({ length: 3072 }, (_, i) => (i * i * 7919) >> 5), 3)).subarray(0, 300))
  put(k, "muchas/foto.jpg", JPEG)
  const maps = [{ color: png("a", 64, 64, 4, 3) }, { color: png("b", 33, 20, 3, 5), normal: png("n", 33, 20, 3, 7), roughness: "muchas/a.png", metallic: "muchas/a.png" }, { color: "muchas/foto.jpg" }, { color: "muchas/rota.png" }, { roughness: png("r", 16, 40, 3, 11), solid: true }, { color: "muchas/b.png", bump: true }, { color: "muchas/no-esta.png" }]
  loadPhotos(maps)
  for (const [i, m] of maps.entries()) {
    if (i === 3 || i === 6) { assert.throws(() => loadPhoto(m), /rota|no-esta/); continue }
    const got = loadPhoto(m), read = (ref?: string) => (ref ? readImage(readFileSync(join(k.root, "proyectos", ref))) : undefined), { color, normal, roughness, metallic, solid, bump } = m as any, rough = read(roughness), want = packPhoto("", { color: read(color), normal: read(normal), roughness: rough, metallic: metallic ? rough : undefined, solid: !!solid, bump: !!bump })
    assert.deepEqual([got.width, got.height, got.levels, got.stride, got.has, got.slope, got.tiles, [...got.at], [...got.mean]], [want.width, want.height, want.levels, want.stride, want.has, want.slope, want.tiles, [...want.at], [...want.mean]], `${i}`)
    assert.deepEqual(got.words, want.words, `${i}`)
  }
  for (const [b, size] of [[JPEG, readImage(JPEG)], [encodePNG(5, 3, new Uint8Array(45), 3), { width: 5, height: 3 }]] as [Buffer, { width: number; height: number }][]) assert.deepEqual(imageSize(b), [size.width, size.height])
})
