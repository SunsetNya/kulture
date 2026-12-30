// Pantallas con vídeo: en cada segundo se ve el fotograma que toca, da luz con sus colores, no se cargan los demás y todo sigue igual al
// guardar y volver a abrir. Los fotogramas se pintan aquí mismo: cuatro, cada uno de un color.

import { test, after } from "node:test"
import assert from "./asegura.ts"
import { spawnSync } from "node:child_process"
import { existsSync, readdirSync, rmSync } from "node:fs"
import { join } from "node:path"
import type { Kulture } from "../src/engine.ts"
import { alwaysOn, stateAtTime, timeLength } from "../src/core/time.ts"
import { closeGpu, gpuUnavailableReason, openGpu } from "../src/gpu/device.ts"
import { readImage } from "../src/io/image.ts"
import { objectTexture } from "../src/tex/prepare.ts"
import { photosAfter, photosHere } from "../src/tex/photos.ts"
import { SURF, SURF_SIZE } from "../src/tex/types.ts"
import { BLUE, GREEN, RED, YELLOW, fresh, nameOf, ok, paint, put } from "./ayuda.ts"

const gpu = await openGpu(), ffmpeg = spawnSync("ffmpeg", ["-version"]).status === 0, noFfmpeg = !ffmpeg && "no hay ffmpeg en este equipo"
after(() => closeGpu())

const COLORS = [RED, GREEN, BLUE, YELLOW]
/** Cuatro fotogramas, del 7 al 10, en proyectos/tele/. */
const reel = (k: Kulture, folder = "tele", n = 4): void => { for (let i = 0; i < n; i++) paint(k, `${folder}/f_${String(7 + i).padStart(3, "0")}.png`, 32, 18, () => COLORS[i % 4]) }
/** Una pantalla de 1,6 × 0,9 que mira al frente. */
const screen = (k: Kulture, photo: object, more: object[] = []): any => ok(k.do({ ops: [{ op: "mesh.box", name: "tele", size: [1.6, 0.05, 0.9], at: [0, 0, 0.6] }, { op: "material.create", name: "pantalla", photo: { size: [1.6, 0.9], offset: [0.8, 0.45], ...photo } }, { op: "material.assign", target: "tele", material: "pantalla" }, ...more] } as any))
/** Lo que enseña en un segundo de la escena, y la luz que da. */
function shown(k: Kulture, t: number): { color: string; light: number[] } {
  const s = stateAtTime(k.doc.state, t), out = new Float64Array(SURF_SIZE)
  objectTexture(s, s.objects.get("tele")!).surface(0, [0.2, -0.025, 0.1], [0, -1, 0], 0, 0, out)
  return { color: nameOf(out), light: [out[SURF.ER], out[SURF.EG], out[SURF.EB]] }
}
const colors = (k: Kulture, ...times: number[]): string => times.map((t) => shown(k, t).color).join(" ")
const fails = (k: Kulture, photo: object, what: RegExp): void => {
  const r: any = k.do({ ops: [{ op: "material.create", name: "mal", photo }] } as any)
  assert.equal(r.ok, false)
  assert.match(`${r.error.path} ${r.error.message} ${r.error.hint ?? ""}`, what)
}

test("cada segundo enseña su fotograma: antes de empezar, el primero, y al acabar, el último o vuelta a empezar", () => {
  const k = fresh()
  reel(k)
  const r = screen(k, { video: "tele", fps: 2, start: 1 })
  assert.deepEqual(r.results[1].photo.video, { frames: 4, fps: 2, start: 1, end: 3 })
  assert.equal(colors(k, 0, 1, 1.49, 1.5, 2, 2.5, 3, 9), "rojo rojo rojo verde azul amarillo amarillo amarillo")
  assert.equal(timeLength(k.doc.state), 3)
  assert.equal(alwaysOn(k.doc.state), false)
  // El documento no cambia al mirarlo, y lo que está igual es el mismo material
  assert.equal(stateAtTime(k.doc.state, 0.5).materials.get("pantalla"), k.doc.state.materials.get("pantalla"))
  assert.equal(stateAtTime(k.doc.state, 1.6).materials.get("pantalla"), stateAtTime(k.doc.state, 1.9).materials.get("pantalla"))
  ok(k.do({ ops: [{ op: "material.update", id: "pantalla", photo: { video: "tele", fps: 2, loop: true } }] }))
  assert.equal(colors(k, 0, 0.5, 1.5, 2, 2.5, 101), "rojo verde amarillo rojo verde azul")
  assert.equal(alwaysOn(k.doc.state), true)
  // Un trozo: desde medio segundo suyo, y un segundo entero
  ok(k.do({ ops: [{ op: "material.update", id: "pantalla", photo: { video: "tele", fps: 2, from: 0.5, seconds: 1, loop: true } }] }))
  assert.equal(colors(k, 0, 0.5, 1, 1.5), "verde azul verde azul")
  // A 24 por segundo, los instantes de un vídeo caen justo en su fotograma aunque la división no sea exacta
  reel(k, "largo", 48)
  ok(k.do({ ops: [{ op: "material.update", id: "pantalla", photo: { video: "largo" } }] }))
  for (let i = 0; i < 48; i++) assert.equal(shown(k, i / 24).color, ["rojo", "verde", "azul", "amarillo"][i % 4], `fotograma ${i}`)
})

test("solo se guardan en memoria los últimos fotogramas", () => {
  const k = fresh(), before = photosHere()
  reel(k, "largo", 30)
  screen(k, { video: "largo", fps: 10 })
  for (let i = 0; i < 30; i++) shown(k, i / 10)
  assert.ok(photosHere() - before >= 30, "tienen que haber pasado todos")
  assert.ok(photosAfter(before).length <= 4, `${photosAfter(before).length} fotogramas guardados`)
})

test("con `glow` da luz con sus colores, se enciende y se apaga, y sin él no da ninguna", () => {
  const k = fresh()
  reel(k)
  screen(k, { video: "tele", fps: 2, glow: 0 }, [{ op: "anim.tween", material: "pantalla", glow: 4, start: 1, end: 1.5, ease: "linear" }])
  assert.deepEqual(shown(k, 0.2).light, [0, 0, 0])
  const [r, g, b] = shown(k, 1.5).light
  assert.ok(r > 3 * b && g > 3 * b && r > 2, `amarillo encendido: ${[r, g, b]}`)
  assert.ok(Math.abs(shown(k, 1.25).light[2] / shown(k, 1.49).light[2] - 0.5 / 0.98) < 0.01, "a medias, la mitad")
  // Con el cristal apagado encima, la imagen es solo luz
  ok(k.do({ ops: [{ op: "layer.add", material: "pantalla", name: "cristal", set: { color: "#050506" } }] }))
  const out = new Float64Array(SURF_SIZE), s = stateAtTime(k.doc.state, 1.5)
  objectTexture(s, s.objects.get("tele")!).surface(0, [0.2, -0.025, 0.1], [0, -1, 0], 0, 0, out)
  assert.ok(out[0] < 0.01 && out[SURF.ER] > 2)
  const no: any = k.do({ ops: [{ op: "material.create", name: "liso" }, { op: "anim.tween", material: "liso", glow: 2, start: 0, end: 1 }] })
  assert.match(no.error.message, /ninguna foto, vídeo ni capa/)
})

test("`glow` apaga también lo que brilla pintado por capas, cada una en su proporción, y `emissiveStrength` avisa de que ahí no manda", () => {
  const k = fresh(), light = (t: number, x: number): number => { const s = stateAtTime(k.doc.state, t), out = new Float64Array(SURF_SIZE); objectTexture(s, s.objects.get("rotulo")!).surface(0, [x, -0.05, 0], [0, -1, 0], 0, 0, out); return out[SURF.ER] }
  ok(k.do({ ops: [
    { op: "mesh.box", name: "rotulo", size: [1, 0.1, 1] }, { op: "material.create", name: "neon", color: "#101010" }, { op: "material.assign", target: "rotulo", material: "neon" },
    { op: "layer.add", material: "neon", name: "izquierda", set: { emissive: "#ffffff", emissiveStrength: 6 }, mask: { gradient: { axis: "x", from: 0.01, to: 0 } } }, { op: "layer.add", material: "neon", name: "derecha", set: { emissive: "#ffffff" }, mask: { gradient: { axis: "x", from: 0.2, to: 0.21 } } },
  ] }))
  const [L, R] = [light(0, -0.3), light(0, 0.4)]
  assert.ok(Math.abs(L - 6) < 0.05 && Math.abs(R - 1) < 0.02, `${L} y ${R}`)
  const w: any = k.do({ ops: [{ op: "anim.tween", material: "neon", emissive: "#ffffff", emissiveStrength: 0, start: 5, end: 6 }] })
  assert.match(String(w.warnings), /`glow`/)
  ok(k.do({ ops: [{ op: "anim.tween", material: "neon", glow: 0, start: 1, end: 2, ease: "linear" }, { op: "anim.tween", material: "neon", glow: 12, start: 3, end: 3.5 }] }))
  assert.ok(Math.abs(light(1.5, -0.3) - L / 2) < 0.05 && Math.abs(light(1.5, 0.4) - R / 2) < 0.02, "a medias, la mitad de cada una")
  assert.equal(light(2.5, -0.3) + light(2.5, 0.4), 0, "a oscuras")
  assert.ok(light(4, -0.3) > 11.9, `encendido otra vez: ${light(4, -0.3)}`)
})

/** Una pared blanca a oscuras, con la tele de espaldas a la cámara: solo la alumbra ella. Devuelve la luz media de la foto en rojo, verde y azul. */
async function wall(k: Kulture, time: number, device: string, camera = "ojo"): Promise<number[]> {
  const r: any = await k.render({ camera, time, width: 64, samples: 48, denoise: false, exposure: 0, device, wait: true } as any), i = readImage(r.png, "pared"), sum = [0, 0, 0]
  assert.equal(r.info.device === "procesador", device === "cpu", `calculado con ${r.info.device}: ${r.info.warnings}`)
  assert.doesNotMatch(String(r.info.warnings), /nada que dé luz/)
  for (let p = 0; p < i.width * i.height; p++) for (let c = 0; c < 3; c++) sum[c] += i.data[p * i.channels + c]
  return sum.map((v) => v / (i.width * i.height))
}
for (const device of ["cpu", "gpu"])
  test(`la tele alumbra la pared con lo que enseña (${device})`, { skip: device === "gpu" && !gpu ? `sin tarjeta gráfica: ${gpuUnavailableReason()}` : false }, async () => {
    const k = fresh()
    reel(k)
    screen(k, { video: "tele", fps: 2, glow: 6 }, [
      { op: "mesh.box", name: "pared", size: [4, 0.1, 3], at: [0, -1.5, 1] }, { op: "material.create", name: "blanco", color: "#e8e8e8" }, { op: "material.assign", target: "pared", material: "blanco" },
      { op: "camera.create", name: "ojo", at: [0, 1.5, 2.2], lookAt: [0, -1.4, 1.4], lens: 35 }, { op: "camera.create", name: "frente", at: [0, -1.2, 0.6], lookAt: [0, 0, 0.6], lens: 60 }, { op: "scene.environment", preset: "studio", strength: 0 },
    ])
    const [red, green, blue] = [await wall(k, 0, device), await wall(k, 0.5, device), await wall(k, 1, device)]
    assert.ok(red[0] > 20 && red[0] > 1.5 * red[1] && red[0] > 1.5 * red[2], `roja: ${red}`)
    assert.ok(green[1] > 20 && green[1] > 1.3 * green[0] && green[1] > 1.3 * green[2], `verde: ${green}`)
    assert.ok(blue[2] > 20 && blue[2] > 1.5 * blue[0] && blue[2] > 1.5 * blue[1], `azul: ${blue}`)
    // Y mirándola de frente, lo mismo (la luz que rebota sale de la media de la imagen; lo que se ve, de sus puntos)
    for (const [t, c] of [[0, 0], [0.5, 1], [1, 2], [0, 0]]) { const seen = await wall(k, t, device, "frente"); assert.equal(seen.indexOf(Math.max(...seen)), c, `de frente en ${t}: ${seen}`) }
    await k.close()
  })

test("look, el vídeo y la foto movida enseñan el mismo fotograma", async () => {
  const k = fresh(), middle = (png: Uint8Array): number[] => { const i = readImage(Buffer.from(png), "x"), o = ((i.height >> 1) * i.width + (i.width >> 1)) * i.channels; return [...i.data.subarray(o, o + 3)] }
  const top = (c: number[]): string => ["rojo", "verde", "azul"][c.indexOf(Math.max(...c))]
  reel(k)
  screen(k, { video: "tele", fps: 2, glow: 1 }, [{ op: "camera.create", name: "ojo", at: [0, -2, 0.6], lookAt: [0, 0, 0.6], lens: 50, active: true }])
  assert.deepEqual((k.look({ times: [0, 0.5, 1.2], size: 200 } as any) as any).info?.moving, { "material pantalla": { videoFrame: [0, 1, 2] } })
  for (const [t, want] of [[0, "rojo"], [0.5, "verde"], [1, "azul"]] as const) {
    assert.equal(top(middle((k.look({ camera: "ojo", time: t, size: 200, labels: false } as any) as any).png)), want, `look en ${t}`)
    const r: any = await k.render({ camera: "ojo", time: t, moving: [{ target: "tele", move: [0.02, 0, 0] }], width: 64, samples: 4, device: "cpu", wait: true } as any)
    assert.equal(top(middle(r.png)), want, `foto movida en ${t}`)
  }
  const r: any = await k.render({ video: { fps: 4, from: 0, to: 1.25 }, width: 64, samples: 4, device: "cpu", quality: "preview", wait: true } as any)
  assert.equal(r.ok, true, JSON.stringify(r.error))
  if (ffmpeg) {
    const raw = spawnSync("ffmpeg", ["-v", "error", "-i", r.file, "-map", "0:v:0", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], { maxBuffer: 1 << 26 }).stdout, [w, h] = r.info.video.size, middle = (h * w * 3 + w * 3) / 2
    assert.equal([0, 2, 4].map((i) => top([...raw.subarray(i * w * h * 3 + middle, i * w * h * 3 + middle + 3)])).join(" "), "rojo verde azul")
  }
  await k.close()
})

test("en una pantalla con sus UV de 0 a 1 la imagen va entera, aunque sea apaisada", () => {
  const k = fresh()
  // Izquierda roja y derecha azul; arriba, una franja verde
  for (let i = 0; i < 2; i++) paint(k, `ancha/${i}.png`, 64, 32, (x, y) => (y < 8 ? GREEN : x < 32 ? RED : BLUE))
  ok(k.do({ ops: [{ op: "mesh.plane", name: "tele", size: [1.6, 0.9], rotate: [90, 0, 0] }, { op: "uv.project", target: "tele", from: "front", fill: true }, { op: "material.create", name: "pantalla", photo: { video: "ancha", project: "uv", glow: 1 } }, { op: "material.assign", target: "tele", material: "pantalla" }] } as any))
  const out = new Float64Array(SURF_SIZE), s = k.doc.state, o = s.objects.get("tele")!, tex = objectTexture(s, o)
  const at = (x: number, y: number): string => { tex.surface(0, [x, y, 0], [0, 0, 1], x * 0.9 > y * 1.6 ? 0 : 1, 0, out); return nameOf(out) }
  assert.deepEqual(k.doc.state.materials.get("pantalla")!.layers![0].set.photo!.size, [1, 1])
  assert.deepEqual([at(-0.6, 0), at(0.6, 0), at(-0.6, 0.4), at(0.6, 0.4), at(-0.6, -0.4), at(0.6, -0.4)], ["rojo", "azul", "verde", "verde", "rojo", "azul"])
})

test("se guarda con el proyecto y al abrirlo sigue igual", async () => {
  const k = fresh()
  reel(k)
  screen(k, { video: "tele", fps: 2, start: 0.5, loop: true, glow: 2 })
  ok(await k.io({ action: "save", file: "sala.kulture.json" }))
  ok(await k.io({ action: "new" }))
  ok(await k.io({ action: "open", file: "sala.kulture.json" }))
  assert.equal(colors(k, 0, 1, 1.5, 2, 2.5), "rojo verde azul amarillo rojo")
  // Tocar otra cosa del material no toca el vídeo
  ok(k.do({ ops: [{ op: "layer.update", material: "pantalla", layer: "foto", amount: 0.99 }, { op: "material.update", id: "pantalla", roughness: 0.2 }] }))
  assert.equal(shown(k, 1.5).light[2] > 0.5, true)
  await k.close()
})

test("un MP4 se reparte una vez, con sus colores, y si se borran los fotogramas se sacan otra vez", { skip: noFfmpeg }, () => {
  const k = fresh(), root = join(k.root, "proyectos")
  // Parches de medio segundo, con la etiqueta de color de un vídeo corriente
  for (let i = 0; i < 24; i++) paint(k, `f/${String(i).padStart(3, "0")}.png`, 64, 36, () => COLORS[Math.floor(i / 6)])
  const made = spawnSync("ffmpeg", ["-v", "error", "-framerate", "12", "-i", join(root, "f/%03d.png"), "-vf", "scale=out_color_matrix=bt709:out_range=tv,format=yuv420p", "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-c:v", "libx264", "-crf", "10", join(root, "programa.mp4")])
  assert.equal(made.status, 0, String(made.stderr))
  const r = screen(k, { video: "programa.mp4", glow: 3 })
  assert.deepEqual(r.results[1].photo.video, { frames: 24, fps: 12, start: 0, end: 2 })
  assert.equal(colors(k, 0, 0.5, 1, 1.5, 7), "rojo verde azul amarillo amarillo")
  const [folder, ...rest] = readdirSync(join(root, "importados"))
  assert.equal(rest.length, 0)
  // Dicho como una foto también vale, y no se reparte otra vez
  ok(k.do({ ops: [{ op: "material.update", id: "pantalla", photo: { file: "programa.mp4", start: 1 } }] }))
  assert.deepEqual(readdirSync(join(root, "importados")), [folder])
  rmSync(join(root, "importados", folder), { recursive: true })
  assert.equal(shown(k, 1.75).color, "verde")
  assert.ok(existsSync(join(root, "importados", folder)))
})

test("lo que no puede ser se explica", () => {
  const k = fresh()
  reel(k)
  fails(k, { video: "no-existe" }, /No existe el vídeo.*proyectos/)
  fails(k, { video: "tele/f_007.png" }, /carpeta de fotogramas.*di su carpeta: "tele"/)
  fails(k, { video: "tele", from: 3 }, /photo\.from.*ya ha acabado/)
  fails(k, { video: "tele", fps: 0 }, /photo\.fps/)
  fails(k, { video: "tele", loop: 3 }, /photo\.loop.*true o false/)
  fails(k, { file: "tele/f_007.png", start: 2 }, /photo\.start.*es de un vídeo/)
  put(k, "roto.mp4", "esto no es un vídeo")
  if (ffmpeg) fails(k, { video: "roto.mp4" }, /no es un vídeo que se pueda abrir/)
  const tinted: any = k.do({ ops: [{ op: "material.create", name: "mal", photo: { video: "tele" }, color: "#ff0000" }] })
  assert.match(`${tinted.error.message} ${tinted.error.hint}`, /ya trae los colores.*multiply/)
  rmSync(join(k.root, "proyectos/tele/f_008.png"))
  fails(k, { video: "tele" }, /les falta el f_008\.png/)
  paint(k, "vacia/portada.png", 4, 4, () => RED)
  fails(k, { video: "vacia" }, /no hay fotogramas numerados/)
})
