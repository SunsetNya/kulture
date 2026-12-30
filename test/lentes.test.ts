// Las cámaras que no son la de siempre (src/render/lens.ts y gpu/wgsl/lens.wgsl): ojo de pez, lente corrida, verticales rectas, dos ojos, media esfera; y los
// vídeos para gafas, con lo que se apunta en el archivo.
import { after, test } from "node:test"
import assert from "./asegura.ts"
import { mkdtempSync, readFileSync, statSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"
import { eyeOf, fromImage, onImage } from "../src/core/eye.ts"
import { Kulture } from "../src/engine.ts"
import { closeGpu, gpuUnavailableReason, openGpu } from "../src/gpu/device.ts"
import { readImage } from "../src/io/image.ts"
import { readMP4 } from "../src/video/mp4.ts"

const gpu = await openGpu()
after(() => closeGpu())
const fresh = (): any => new Kulture(mkdtempSync(join(tmpdir(), "lentes-")))
const must = (r: any): any => { assert.equal(r.ok ?? r.status === "done", true, JSON.stringify(r.error ?? r)); return r }
const both = (name: string, f: (device: "cpu" | "gpu") => Promise<void>): void => { test(`${name} (procesador)`, () => f("cpu")); test(`${name} (tarjeta)`, { skip: gpu ? false : gpuUnavailableReason() ?? true }, () => f("gpu")) }
const NEAR = (a: number, b: number, e: number, m = ""): void => assert.ok(Math.abs(a - b) < e, `${m} ${a}, y tenía que ser ${b}`)
/** Bolas que brillan, cada una de un color, y nada más: se ve dónde cae cada una. */
const glow = (k: any, balls: Record<string, [string, number[], number]>, ...more: object[]): void => void must(k.do({ ops: [...Object.entries(balls).flatMap(([n, [c, at, r]]) => [{ op: "material.create", name: n, color: "#000000", emissive: c, emissiveStrength: 1, specular: 0 }, { op: "mesh.sphere", name: `bola-${n}`, radius: r, at, material: n }]), { op: "scene.set", background: "#000000", floor: "none" }, { op: "scene.environment", preset: "color", strength: 0 }, ...more] }))
/** El centro de lo que es de ese color (canal) en un trozo de la imagen, en partes de él. */
function centre(file: string, channel: number, [x0, y0, x1, y1] = [0, 0, 1, 1]): [number, number, number] {
  const i: any = readImage(readFileSync(file), file), c = i.data.length / i.width / i.height, a = Math.round(x0 * i.width), b = Math.round(x1 * i.width), t = Math.round(y0 * i.height), u = Math.round(y1 * i.height)
  let n = 0, sx = 0, sy = 0
  for (let y = t; y < u; y++) for (let x = a; x < b; x++) { const o = (y * i.width + x) * c; if (i.data[o + channel] > 110 && [0, 1, 2].every((e) => e === channel || i.data[o + e] < 90)) { n++; sx += x + 0.5; sy += y + 0.5 } }
  return [(sx / n - a) / (b - a), (sy / n - t) / (u - t), n]
}

test("con `upright` las verticales caen a plomo y se sigue mirando a lo mismo; `shift` corre la imagen lo que dice", () => {
  const k = fresh()
  must(k.do({ ops: [{ op: "camera.create", name: "c", at: [1, -6, 1.5], lookAt: [0, 0, 4], lens: 24 }, { op: "camera.create", name: "r", at: [1, -6, 1.5], lookAt: [0, 0, 4], lens: 24, upright: true }, { op: "camera.create", name: "s", at: [1, -6, 1.5], lookAt: [0, 0, 4], lens: 24, shift: [0.2, -0.1] }] }))
  const eye = (id: string, aspect = 1.5): any => eyeOf(k.doc.state, k.doc.state.objects.get(id), aspect), leans = (id: string): number => Math.abs(onImage(eye(id), [-2, 0, 0])[0] - onImage(eye(id), [-2, 0, 5])[0])
  assert.ok(leans("c") > 0.05 && leans("r") < 1e-9, `${leans("c")} ${leans("r")}`)
  for (const a of [0.6, 1, 1.5]) { const [x, y] = onImage(eye("r", a), [0, 0, 4]); NEAR(x, 0.5, 1e-9, "x"); NEAR(y, 0.5, 1e-9, "y") }
  // Un quinto del lado mayor: lo que estaba en el centro queda a la izquierda, y más arriba
  const [x, y] = onImage(eye("s"), [0, 0, 4]), [u, v] = onImage(eye("s", 0.5), [0, 0, 4])
  NEAR(x, 0.3, 1e-9); NEAR(y, 0.5 - 0.15, 1e-9); NEAR(u, 0.5 - 0.4, 1e-9); NEAR(v, 0.4, 1e-9)
  must(k.do({ ops: [{ op: "camera.update", id: "s", shift: null }] }))
  assert.equal("shift" in k.doc.state.objects.get("s").camera, false)
})

test("de la imagen al mundo y del mundo a la imagen, también con un ojo de pez y con la lente corrida", () => {
  const k = fresh()
  must(k.do({ ops: [{ op: "camera.create", name: "pez", at: [1, -6, 1.5], lookAt: [0, 0, 4], fisheye: 200 }, { op: "camera.create", name: "corrida", at: [1, -6, 1.5], lookAt: [0, 0, 4], shift: [0.3, 0.1], bend: "action", lens: 17 }] }))
  for (const id of ["pez", "corrida"]) for (const [x, y] of [[0.5, 0.5], [0.1, 0.2], [0.95, 0.7]]) { const e = eyeOf(k.doc.state, k.doc.state.objects.get(id), 1.6), [a, b] = onImage(e, fromImage(e, x!, y!, 3)); NEAR(a, x!, 1e-6, id); NEAR(b, y!, 1e-6, id) }
})

both("un ojo de pez da a cada ángulo lo mismo, y fuera de su círculo no hay luz", async (device) => {
  const k = fresh(), way = (deg: number): number[] => [3 * Math.sin((deg * Math.PI) / 180), 3 * Math.cos((deg * Math.PI) / 180), 0]
  glow(k, { rojo: ["#ff0000", way(0), 0.15], verde: ["#00ff00", way(45), 0.15], azul: ["#0000ff", way(-80), 0.15] }, { op: "camera.create", name: "ojo", at: [0, 0, 0], lookAt: [0, 5, 0], fisheye: { degrees: 180, circle: true } }, { op: "scene.set", background: "environment" }, { op: "scene.environment", preset: "color", strength: 0.3 })
  const r = must(await k.render({ camera: "ojo", aspect: 1, width: 300, samples: 16, device, exposure: 0, tone: "neutral", wait: true, file: "p.png" }))
  NEAR(centre(r.file, 0)[0], 0.5, 0.005); NEAR(centre(r.file, 1)[0], 0.75, 0.005); NEAR(centre(r.file, 2)[0], 0.5 - 80 / 180, 0.007)
  const i: any = readImage(readFileSync(r.file), "p"), c = i.data.length / 90000, see = (x: number, y: number): number => i.data[(y * 300 + x) * c + 1]
  assert.ok(see(4, 4) === 0 && see(295, 295) === 0 && see(60, 150) > 40, `${see(4, 4)} ${see(295, 295)} ${see(60, 150)}`)
  await k.close()
})

both("con dos ojos, lo de cerca sale de la pantalla, lo que está donde se mira coincide y lo de lejos queda detrás; en 360, por todos los lados", async (device) => {
  const k = fresh()
  glow(k, { rojo: ["#ff0000", [0, 2, 0], 0.15], verde: ["#00ff00", [0.6, 4, 0], 0.2], azul: ["#0000ff", [-3, 12, 0], 0.5] }, { op: "camera.create", name: "ojo", at: [0, 0, 0], lookAt: [0, 4, 0], lens: 24 })
  const shot = (o: object): Promise<any> => k.render({ camera: "ojo", samples: 16, device, exposure: 0, tone: "neutral", wait: true, ...o }), L = [0, 0, 0.5, 1], R = [0.5, 0, 1, 1]
  const s = must(await shot({ stereo: { apart: 0.2 }, aspect: 1.5, width: 900, file: "s.png" })), gap = (ch: number): number => centre(s.file, ch, L)[0] - centre(s.file, ch, R)[0]
  assert.deepEqual(s.info.size, [900, 300])
  // Lo que se separan: la distancia entre los ojos por lo que va de un sitio a otro, en anchos de imagen (24 mm: 1.5 de ancho a un metro)
  NEAR(gap(0), (0.2 * (1 / 2 - 1 / 4)) / 1.5, 0.004, "rojo"); NEAR(gap(1), 0, 0.004, "verde"); NEAR(gap(2), (0.2 * (1 / 12 - 1 / 4)) / 1.5, 0.004, "azul")
  glow(k, { delante: ["#ff0000", [0, 40, 2], 0.01], atras: ["#0000ff", [0, -2, 0], 0.15] })
  const p = must(await shot({ panorama: true, stereo: { apart: 0.2 }, width: 800, file: "g.png" })), T = [0, 0, 1, 0.5], B = [0, 0.5, 1, 1], turn = (ch: number): number => centre(p.file, ch, T)[0] - centre(p.file, ch, B)[0]
  assert.deepEqual(p.info.size, [800, 800])
  // Delante y detrás (que cae partido en los dos bordes, así que se mira la de la derecha): el mismo giro para los dos ojos
  NEAR(turn(0), (2 * Math.asin(0.1 / 2)) / (2 * Math.PI), 0.003, "delante")
  const v = must(await shot({ panorama: 180, stereo: true, width: 400, file: "h.png" }))
  assert.deepEqual([v.info.size, readImage(readFileSync(v.file), "h").width], [[400, 200], 400])
  await assert.rejects(shot({ stereo: { layout: "arriba" } }), /side .* u over/)
  await assert.rejects(shot({ stereo: true, passes: true, file: "x.exr" }), /no van juntos/)
  await assert.rejects(shot({ panorama: 90 }), /`panorama` es true/)
  await k.close()
})

test("la tarjeta y el procesador ven lo mismo por cada una, con algo que hace sombra", { skip: gpu ? false : gpuUnavailableReason() ?? true }, async () => {
  const k = fresh()
  must(k.do({ ops: [{ op: "mesh.plane", name: "suelo", size: [8, 8] }, { op: "mesh.box", name: "caja", size: [1, 1, 2], at: [0.4, 1, 1] }, { op: "light.create", type: "area", at: [2, -2, 4], power: 300 }, { op: "camera.create", name: "a", at: [0, -3, 1.5], lookAt: "caja", fisheye: 170 }, { op: "camera.create", name: "b", at: [0, -3, 1.5], lookAt: [0, 1, 2.5], lens: 24, upright: true, shift: [0.1, 0] }] }))
  for (const [n, o] of [["pez", { camera: "a" }], ["recta", { camera: "b" }], ["dos", { camera: "b", stereo: true }], ["giro", { camera: "a", panorama: true, stereo: true }], ["media", { camera: "a", panorama: 180, stereo: true }]] as [string, object][]) {
    const seen: any[] = []
    for (const device of ["cpu", "gpu"] as const) seen.push(readImage(readFileSync(must(await k.render({ ...o, width: 200, samples: device === "cpu" ? 48 : 256, denoise: false, device, exposure: 0, wait: true, file: `${n}-${device}.png` })).file), n))
    const [x, y] = seen
    // En cuadros de diez, que el grano no cuente
    const cells = (i: any): number[] => { const c = i.data.length / i.width / i.height, out: number[] = []; for (let v = 0; v + 10 <= i.height; v += 10) for (let u = 0; u + 10 <= i.width; u += 10) { let s = 0; for (let e = 0; e < 100; e++) s += i.data[((v + Math.floor(e / 10)) * i.width + u + (e % 10)) * c]; out.push(s / 100) } return out }
    const A = cells(x), B = cells(y), off = A.reduce((s, a, e) => s + Math.abs(a - B[e]!), 0) / A.length
    assert.ok(off < 2.2, `${n}: se apartan ${off} de 255`)
  }
  await k.close()
})

test("un vídeo para gafas: el nombre, lo que se apunta en el archivo, y limpiado con los de alrededor igual que de uno en uno", { skip: gpu ? false : gpuUnavailableReason() ?? true }, async () => {
  const k = fresh()
  must(k.do({ ops: [{ op: "mesh.plane", name: "suelo", size: [12, 12] }, ...[-2, 2].flatMap((x) => [-3, 0, 3].map((y, i) => ({ op: "mesh.box", name: `c${x}${i}`, size: [0.5, 0.5, 3], at: [x, y, 1.5] }))), { op: "scene.environment", preset: "sky", sunElevation: 40 }, { op: "scene.set", background: "environment" }, { op: "camera.create", name: "ojo", at: [0, -1, 1.6], lookAt: [0, 5, 1.6] }, { op: "anim.tween", target: "ojo", move: [0, 1, 0], duration: 1, ease: "linear" }] }))
  const o = { camera: "ojo", panorama: true, stereo: true, width: 512, video: { from: 0, to: 0.3, fps: 24 }, quality: "preview", exposure: 0, wait: true }, r = must(await k.render(o)), t = readMP4(readFileSync(r.file))!
  assert.match(basename(r.file), /_360_TB-\d+\.mp4$/)
  assert.deepEqual(t.around, { round: 360, stereo: { over: true } })
  assert.match(readFileSync(r.file).toString("latin1"), /GSpherical:StereoMode>top-bottom/)
  const half = must(await k.render({ ...o, panorama: 180, file: "media.mp4", video: { from: 0, to: 0.1, fps: 24 } }))
  assert.deepEqual(readMP4(readFileSync(half.file))!.around, { round: 180, stereo: { over: false } })
  // Limpiado con los de alrededor, y uno suelto con muchas muestras
  must(await k.render({ ...o, samples: 96, shutter: 0, file: "v/" }))
  const still = must(await k.render({ camera: "ojo", panorama: true, stereo: true, width: 512, time: 4 / 24, samples: 512, exposure: 0, wait: true, file: "f.png" })), a: any = readImage(readFileSync(still.file), "a"), b: any = readImage(readFileSync(join(k.root, "proyectos", "v", "00005.png")), "b"), ca = a.data.length / 262144, cb = b.data.length / 262144
  let sum = 0
  for (let i = 0; i < 262144; i++) for (let c = 0; c < 3; c++) sum += (a.data[i * ca + c] - b.data[i * cb + c]) ** 2
  const db = 10 * Math.log10(255 ** 2 / (sum / 786432))
  assert.ok(db > 34, `se parecen ${db} dB`)
  await k.close()
})

test("una foto de 360 lleva los datos con los que el visor la abre redonda", async () => {
  const k = fresh(), o = { panorama: true, camera: "ojo", width: 128, samples: 2, device: "cpu", wait: true }
  glow(k, { rojo: ["#ff0000", [0, 3, 0], 0.5] }, { op: "camera.create", name: "ojo", at: [0, 0, 0], lookAt: [0, 5, 0] })
  for (const file of ["a.png", "a.jpg"]) {
    const b = readFileSync(must(await k.render({ ...o, file })).file)
    assert.match(b.toString("latin1"), /<GPano:ProjectionType>equirectangular/)
    assert.equal(readImage(b, file).width, 128)
  }
  await k.close()
})

test("con desenfoque y el cielo de fondo, la sombra del suelo invisible sigue en el vídeo; y al cambiar la escena no quedan fotogramas de antes", { skip: gpu ? false : gpuUnavailableReason() ?? true }, async () => {
  const k = fresh()
  must(k.do({ ops: [{ op: "mesh.cylinder", name: "col", radius: 0.4, height: 3, at: [0, 0, 1.5] }, { op: "scene.environment", preset: "sky", sunElevation: 38, sunAzimuth: 60 }, { op: "scene.set", background: "environment" }, { op: "camera.create", name: "tele", at: [0, -8, 2], lookAt: [0, 0, 1], lens: 30, fstop: 8, focus: "col" }, { op: "anim.tween", target: "col", move: [0, 0, 0.01], duration: 1 }] }))
  const go = (): Promise<any> => k.render({ camera: "tele", width: 240, aspect: "4:3", quality: "preview", exposure: 0, video: { from: 0, to: 0.2, fps: 24 }, wait: true, file: "s/" }), file = join(k.root, "proyectos", "s", "00003.png")
  must(await go())
  const i: any = readImage(readFileSync(file), "s"), c = i.data.length / i.width / i.height, see = (x: number, y: number): number => i.data[(Math.round(y * i.height) * i.width + Math.round(x * i.width)) * c]
  assert.ok(see(0.3, 0.6) < 0.6 * see(0.3, 0.8), `en la sombra ${see(0.3, 0.6)}, y al sol ${see(0.3, 0.8)}`)
  const was = readFileSync(file), t = statSync(file).mtimeMs, again = must(await go())
  assert.ok((again.info.warnings ?? []).join(" ").includes("ya estaban hechos") && statSync(file).mtimeMs === t)
  must(k.do({ ops: [{ op: "material.create", name: "rojo", color: "#c02020" }, { op: "material.assign", target: "col", material: "rojo" }] }))
  const other = must(await go())
  assert.match(other.info.warnings.join(" "), /La escena ha cambiado/)
  assert.notEqual(Buffer.compare(readFileSync(file), was), 0)
  await k.close()
})
