// Los formatos de imagen: los que se leen (src/io/webp.ts, vp8.ts, pictures.ts, foreign.ts), contra muestras hechas por otros programas y lo que esos leen de ellas; y los que se
// escriben, que tienen que volver a dar lo mismo. Las muestras de test/imagenes las hicieron el codificador de WebP de Google, Pillow (con OpenJPEG) y OpenImageIO.

import { after, test } from "node:test"
import assert from "./asegura.ts"
import { readFileSync, writeFileSync, mkdirSync } from "node:fs"
import { join } from "node:path"
import { fresh, ok } from "./ayuda.ts"
import { type Image, readImage } from "../src/io/image.ts"
import { readLight } from "../src/io/light.ts"
import { savePicture, specOf } from "../src/io/save.ts"
import { readWebP } from "../src/io/webp.ts"

const k = fresh(), HERE = new URL("./imagenes/", import.meta.url), bytes = (f: string): Uint8Array => new Uint8Array(readFileSync(new URL(f, HERE))), read = (f: string): Image => readImage(bytes(f), f)
after(() => k.close())
/** Lo que se apartan como mucho, contando cada color por lo que tapa. */
function apart(a: Image, b: Image): number {
  assert.deepEqual([a.width, a.height], [b.width, b.height])
  let worst = 0
  const alpha = (i: Image, p: number): number => (i.channels % 2 ? 255 : i.data[p * i.channels + i.channels - 1])
  for (let p = 0; p < a.width * a.height; p++) {
    const A = alpha(a, p)
    worst = Math.max(worst, Math.abs(A - alpha(b, p)))
    for (let c = 0; c < 3; c++) worst = Math.max(worst, (Math.abs(a.data[p * a.channels + (a.channels > 2 ? c : 0)] - b.data[p * b.channels + (b.channels > 2 ? c : 0)]) * A) / 255)
  }
  return worst
}

test("WebP: lo que lee el lector de Google, punto por punto", () => {
  for (const [f, same] of [["fino.webp", "color.png"], ["claro.webp", "claro.png"], ["foto.webp", "foto-leida.png"], ["foto-claro.webp", "foto-claro-leida.png"]]) assert.equal(apart(read(f), read(same)), 0, f)
  assert.equal(read("fino.webp").channels, 3)
  assert.equal(read("claro.webp").channels, 4)
  // Con paleta: doce colores
  const p = read("paleta.webp"), colors = new Set<number>()
  for (let i = 0; i < p.data.length; i += 3) colors.add((p.data[i] << 16) | (p.data[i + 1] << 8) | p.data[i + 2])
  assert.ok(colors.size <= 12 && colors.size > 5)
})

test("GIF, BMP, TGA, PSD, DDS, PNM y SGI", () => {
  for (const [f, same] of [["c.bmp", "color.png"], ["c.ppm", "color.png"], ["c.sgi", "color.png"], ["c.tga", "claro.png"], ["c.dds", "claro.png"], ["c.gif", "gif-leida.png"]]) assert.equal(apart(read(f), read(same)), 0, f)
  // El PSD guarda la imagen junta sobre blanco: al quitárselo se redondea
  assert.ok(apart(read("c.psd"), read("claro.png")) <= 1.01)
  // Y en un DDS comprimido, cada programa redondea los colores de en medio a su manera
  assert.ok(apart(read("d5.dds"), read("d5-leida.png")) <= 1)
})

test("BC7 y BC6H, bloque a bloque: todas las clases, con números al azar, como los leen Pillow y OpenImageIO", () => {
  assert.equal(apart(read("bc7.dds"), read("bc7-leida.png")), 0)
  for (const f of ["bc6", "bc6s"]) {
    const a = readLight(bytes(`${f}.dds`), `${f}.dds`), b = readLight(bytes(`${f}-leida.exr`), "x.exr")
    assert.deepEqual([a.width, a.height], [56, 16])
    assert.ok(a.rgb.every((v, i) => Object.is(v + 0, b.rgb[i] + 0) || v === b.rgb[i]), f)
  }
  // Y vale como foto corriente: hasta el blanco
  assert.equal(read("bc6.dds").bits, 16)
})

test("JPEG 2000: con pérdida y sin ella, por capas, baldosas y en los cinco órdenes, como OpenJPEG", () => {
  for (const [f, most] of [["sin.jp2", 0], ["orden1.jp2", 0], ["orden2.jp2", 0], ["orden3.jp2", 0], ["orden4.j2k", 0], ["gris16.jp2", 0], ["claro.jp2", 0], ["perdida.jp2", 1]] as const) assert.ok(apart(read(f), read(f.replace(/\..*/, "-leida.png"))) <= most, f)
  assert.deepEqual([read("gris16.jp2").bits, read("claro.jp2").channels], [16, 4])
})

test("AVIF y HEIC, con el lector del sistema, si lo tiene", { skip: process.platform === "win32" ? false : "solo en Windows" }, () => {
  let got: Image
  try {
    got = read("c.avif")
  } catch (e) {
    assert.match((e as Error).message, /extensiones de imagen/)
    return
  }
  const want = read("avif-leida.png")
  let sum = 0
  for (let i = 0; i < got.data.length; i++) sum += Math.abs(got.data[i] - want.data[i])
  assert.ok(sum / got.data.length < 3, `${sum / got.data.length}`)
})

test("uno cortado o dañado es un error que lo dice, nunca una lectura fuera de sitio", () => {
  for (const f of ["fino.webp", "claro.webp", "foto.webp", "foto-claro.webp", "paleta.webp", "c.bmp", "c.gif", "c.tga", "c.psd", "c.dds", "d5.dds", "c.ppm", "c.sgi", "bc7.dds", "sin.jp2", "orden4.j2k"]) {
    const b = bytes(f)
    let seed = 11
    for (let k = 0; k < 60; k++) {
      seed = (Math.imul(seed, 1103515245) + 12345) >>> 0
      const cut = k < 20, c = cut ? b.slice(0, Math.floor((b.length * k) / 20)) : b.slice()
      if (!cut) for (let i = 0; i < 4; i++) c[(seed >>> (i * 3)) % c.length] ^= (seed >>> 9) & 255
      // Puede que aún se lea, o que no: lo que no puede es romperse de otra manera ni no acabar
      try { const i = readImage(c, f); assert.equal(i.data.length, i.width * i.height * i.channels) } catch (e) { assert.equal((e as { code?: string }).code, "bad_image", `${f} ${k}: ${(e as Error).stack}`) }
    }
  }
})

/** RGBA con degradados, cantos y sitios a medio tapar. */
function made(W: number, H: number, clear: boolean): Uint8Array {
  const px = new Uint8Array(W * H * 4)
  for (let y = 0, o = 0; y < H; y++) for (let x = 0; x < W; x++, o += 4) px.set([(x * 255) / W, (y * 255) / H, x > W / 2 ? 200 : 40 + ((x * y) % 7), clear ? Math.max(0, Math.min(255, (W / 2 - Math.hypot(x - W / 2, y - H / 2)) * 25)) : 255], o)
  return px
}
test("se guarda en WebP, BMP y TGA y vuelve igual; con pérdida, muy parecido y mucho más pequeño", async () => {
  mkdirSync(join(k.root, "proyectos"), { recursive: true })
  for (const clear of [false, true]) for (const [W, H] of [[97, 61], [1, 1], [16, 200]]) {
    const px = made(W, H, clear), as: Image = { width: W, height: H, channels: 4, bits: 8, data: px }
    for (const [f, compress] of [["a.webp", 100], ["a.bmp", undefined], ["a.tga", undefined]] as const) {
      const file = join(k.root, "proyectos", f)
      await savePicture(file, specOf(file, undefined, compress), { width: W, height: H, alpha: clear }, { eight: px })
      assert.equal(apart(as, readImage(new Uint8Array(readFileSync(file)), f)), 0, `${f} ${W}×${H} ${clear}`)
    }
  }
  const W = 320, H = 200, file = join(k.root, "proyectos", "b.webp"), size: number[] = []
  for (const q of [40, 90]) {
    const px = made(W, H, true)
    size.push(await savePicture(file, specOf(file, undefined, q), { width: W, height: H, alpha: true }, { eight: px }))
    const got = readWebP(new Uint8Array(readFileSync(file)), 1 << 20)
    let e = 0, n = 0
    for (let i = 0; i < px.length; i += 4) { assert.equal(got.px[i + 3], px[i + 3]); if (px[i + 3]) for (let c = 0; c < 3; c++) { e += (px[i + c] - got.px[i + c]) ** 2; n++ } }
    const db = 10 * Math.log10(65025 / (e / n))
    assert.ok(db > (q === 40 ? 30 : 36), `calidad ${q}: ${db.toFixed(1)} dB`)
  }
  assert.ok(size[0] < size[1] && size[1] < W * H * 0.35, `${size}`)
  assert.throws(() => specOf("a.webp", undefined, 0), /calidad/)
  assert.throws(() => specOf("a.bmp", 16, undefined), /16 bits/)
})

test("un render en WebP, y una textura en WebP, TGA o GIF", async () => {
  ok(k.io({ action: "new", force: true }))
  for (const f of ["foto.webp", "c.tga", "c.gif"]) writeFileSync(join(k.root, "proyectos", f), bytes(f))
  ok(k.do({ ops: ["foto.webp", "c.tga", "c.gif"].flatMap((f, i) => [{ op: "mesh.box", name: `caja${i}`, size: 0.8, at: [i, 0, 0.4] }, { op: "material.create", name: `foto${i}`, photo: { color: f, size: 1 } }, { op: "material.assign", target: `caja${i}`, material: `foto${i}` }]) }))
  const r = ok(await k.render({ width: 120, samples: 4, device: "cpu", wait: true, file: "sale.webp" }))
  assert.match(r.file, /sale\.webp$/)
  assert.deepEqual([readImage(new Uint8Array(readFileSync(r.file))).width, r.info.warnings?.some((w: string) => /no se puede leer|formato/i.test(w)) ?? false], [120, false])
})

test("el visor enseña los renders en cualquier formato", async () => {
  mkdirSync(join(k.root, "proyectos", "renders"), { recursive: true })
  const px = made(64, 40, false), light = Float32Array.from(px, (v) => v / 255)
  for (const f of ["uno.exr", "dos.tif", "tres.webp"]) await savePicture(join(k.root, "proyectos", "renders", f), specOf(f, undefined, undefined), { width: 64, height: 40, alpha: false }, { eight: px, light })
  assert.deepEqual(k.viewShelf().renders.map((r: any) => r.file).sort(), ["renders/dos.tif", "renders/tres.webp", "renders/uno.exr"])
  for (const [f, type] of [["uno.exr", "image/png"], ["dos.tif", "image/png"], ["tres.webp", "image/webp"]]) {
    const p = await k.viewPicture(`renders/${f}`)
    assert.equal(p!.type, type)
    assert.deepEqual([readImage(new Uint8Array(p!.data)).width, readImage(new Uint8Array((await k.viewPicture(`renders/${f}`, 64))!.data)).height], [64, 40])
  }
})
