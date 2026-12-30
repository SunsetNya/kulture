// Letras encima de la imagen, subtítulos que salen de lo que se dice, fundidos y GIF. Se mira en los píxeles.

import { after, test } from "node:test"
import assert from "./asegura.ts"
import { spawnSync } from "node:child_process"
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Kulture } from "../src/engine.ts"
import type { State } from "../src/core/doc.ts"
import { readImage } from "../src/io/image.ts"
import { palette, writeGIF } from "../src/video/gif.ts"
import { voiceOf } from "../src/video/shoot.ts"
import { planShot } from "../src/video/shot.ts"
import { Titles, cardsOf } from "../src/video/titles.ts"

const dir = mkdtempSync(join(tmpdir(), "kulture-")), ffmpeg = spawnSync("ffmpeg", ["-version"], { windowsHide: true }).status === 0
const engines: Kulture[] = []
const fresh = () => { const k = new Kulture(mkdtempSync(join(tmpdir(), "kulture-"))); engines.push(k); return k }
after(async () => { for (const k of engines) await k.close() })
const run = (k: Kulture, ...ops: object[]) => { const r = k.do({ ops } as any) as any; assert.ok(r.ok, JSON.stringify(r.error)); return r }
const fails = (k: Kulture, op: object, code: string, path?: string) => { const r = k.do({ ops: [op] } as any) as any; assert.equal(r.ok, false, `debería fallar: ${JSON.stringify(op)}`); assert.deepEqual([r.error.code, r.error.path], [code, path], r.error.message); return r.error }
const near = (a: number, b: number, eps: number, what = "") => assert.ok(Math.abs(a - b) <= eps, `${what}: ${a} ≠ ${b} (±${eps})`)
/** Lo escrito en ese segundo sobre un fondo liso, y qué píxeles han cambiado. */
function drawn(s: State, t: number, W = 320, H = 180, back = 60) {
  const px = new Uint8Array(W * H * 3).fill(back), all = new Titles(s, W, H)
  all.draw(px, 3, t)
  let x0 = W, y0 = H, x1 = -1, y1 = -1, ink = 0, down = 0
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const v = Math.abs(px[(y * W + x) * 3] - back) + Math.abs(px[(y * W + x) * 3 + 1] - back) + Math.abs(px[(y * W + x) * 3 + 2] - back); ink += v / 3 / (255 - back); down += (y * v) / 3 / (255 - back); if (v > 250) (x0 = Math.min(x0, x)), (x1 = Math.max(x1, x)), (y0 = Math.min(y0, y)), (y1 = Math.max(y1, y)) }
  return { px, at: (x: number, y: number) => [...px.subarray((y * W + x) * 3, (y * W + x) * 3 + 3)], x0, y0, x1, y1, ink, cy: down / ink, w: x1 - x0 + 1, h: y1 - y0 + 1, notes: all.notes }
}
const PLAIN = { shadow: false, enter: "none", leave: "none", font: "arial" }

test("un rótulo mide lo que se pide, cae donde se pide, dura lo que se pide y no se sale", () => {
  const k = fresh()
  run(k, { op: "title.add", text: "HHH", size: 0.2, start: 1, end: 2, ...PLAIN, name: "a" })
  const a = drawn(k.doc.state, 1)
  near(a.h, 36, 1.5, "la altura de una mayúscula"), near((a.x0 + a.x1 + 1) / 2, 160, 2), near((a.y0 + a.y1 + 1) / 2, 90, 2)
  assert.deepEqual([drawn(k.doc.state, 0.99).ink, drawn(k.doc.state, 2).ink], [0, 0]), assert.ok(drawn(k.doc.state, 1.99).ink > 100)
  assert.deepEqual(a.at(a.x0 + 3, 90), [255, 255, 255], "blanco de verdad")
  // Los bordes son suaves: el área pintada es la de la letra, no un número entero de píxeles
  run(k, { op: "title.update", id: "a", text: "I", size: 0.2 })
  const i = drawn(k.doc.state, 1.5), j = (run(k, { op: "title.update", id: "a", size: 0.4 }), drawn(k.doc.state, 1.5))
  near(j.ink / i.ink, 4, 0.03, "el doble de grande, cuatro veces más tinta")
  for (const [at, x, y] of [["top-left", 0.06, 0.1], ["bottom-right", 0.94, 0.9], [[0.5, 0.25], 0.5, 0.25]] as const) {
    run(k, { op: "title.update", id: "a", text: "HOLA", size: 0.1, at })
    const d = drawn(k.doc.state, 1.5)
    near(x < 0.2 ? d.x0 / 320 : x > 0.8 ? (d.x1 + 1) / 320 : (d.x0 + d.x1 + 1) / 640, x, 0.012, String(at)), assert.ok(y < 0.3 ? d.y1 < 70 : d.y0 > 100)
  }
  // De pie manda el ancho
  run(k, { op: "title.update", id: "a", at: "center" }), near(drawn(k.doc.state, 1.5, 180, 320).h, 0.1 * 1.1 * 180, 1.6)
})

test("un texto largo se reparte en líneas parecidas; una palabra que no cabe se encoge", () => {
  const k = fresh(), rows = (d: ReturnType<typeof drawn>) => { const out: number[] = []; let was = false; for (let y = 0; y < 180; y++) { let on = false; for (let x = 0; x < 320; x++) if (d.px[(y * 320 + x) * 3] > 200) on = true; if (on && !was) out.push(y); was = on } return out.length }
  run(k, { op: "title.add", text: "HACE MUCHO TIEMPO EN UN PUEBLO MUY LEJANO", size: 0.09, start: 0, end: 9, ...PLAIN, name: "a" })
  const d = drawn(k.doc.state, 1)
  assert.ok(d.w < 0.9 * 320 && rows(d) >= 2 && d.notes.length === 0, JSON.stringify([d.w, rows(d), d.notes]))
  run(k, { op: "title.update", id: "a", text: "UNO\nDOS\nTRES" }), assert.equal(rows(drawn(k.doc.state, 1)), 3)
  run(k, { op: "title.update", id: "a", text: "ESTERNOCLEIDOMASTOIDEO" }); const e = drawn(k.doc.state, 1)
  near(e.w, 0.88 * 320, 4), assert.ok(e.h < 0.09 * 180 - 1)
  run(k, { op: "title.update", id: "a", text: "TODO ESTO NO CABE ".repeat(12), size: 0.2 }), assert.equal(drawn(k.doc.state, 1).notes[0].what, "no cabe")
})

test("entran y se van con su movimiento, y llevan borde, fondo o sombra", () => {
  const k = fresh()
  run(k, { op: "title.add", text: "HHHH", size: 0.15, start: 1, end: 3, ...PLAIN, name: "a" })
  const full = drawn(k.doc.state, 2), at = (t: number, more: object) => (run(k, { op: "title.update", id: "a", enter: "none", leave: "none", ...more }), drawn(k.doc.state, t))
  near(at(1.11, { enter: "fade" }).ink / full.ink, 0.5, 0.05), near(at(2.89, { leave: "fade" }).ink / full.ink, 0.5, 0.05)
  assert.ok(at(1.05, { enter: "rise" }).cy > full.cy + 6 && at(1.16, { enter: "rise" }).cy > full.cy + 0.3 && at(1.3, { enter: "rise" }).cy === full.cy && at(2.95, { leave: "rise" }).cy < full.cy - 6, "sube a su sitio")
  assert.ok(at(1.01, { enter: "pop" }).w < 0.75 * full.w && at(1.13, { enter: "pop" }).w > full.w && at(1.3, { enter: "pop" }).w === full.w, "crece, se pasa y se queda")
  const typed = [1, 1.06, 1.11, 1.5].map((t) => at(t, { enter: "type" }).w); assert.ok(typed.every((w, i) => !i || w > typed[i - 1]) && typed[3] === full.w, `letra a letra: ${typed}`)
  const s = at(2, { stroke: { color: "#ff0000", width: 0.2 } })
  near(s.w - full.w, 2 * 0.2 * 27, 3, "el borde"), assert.ok(s.at(full.x0 - 3, 90)[0] > 220 && s.at(full.x0 - 3, 90)[1] < 40, "rojo por fuera"), assert.deepEqual(s.at(full.x0 + 2, 90), [255, 255, 255])
  const b = at(2, { stroke: null, box: { color: "#0000ff", opacity: 0.5 } }); near(b.at(full.x0 - 8, 90)[2], (255 + 60) / 2, 3), assert.deepEqual(b.at(3, 3), [60, 60, 60])
  const h = at(2, { box: null, shadow: true }); assert.ok(h.at(full.x0 - 2, 92)[0] < 50 && h.at(full.x0 - 2, 92)[0] > 5, "sombra suave")
})

const HEAD = [{ op: "clay.create", name: "cabeza", resolution: 36, blend: 0.02, mirror: "x", parts: [{ name: "craneo", shape: "ellipsoid", at: [0, 0, 1.68], radii: [0.078, 0.092, 0.095] }, { name: "cara", shape: "ellipsoid", at: [0, -0.026, 1.61], radii: [0.06, 0.066, 0.08] }] }, { op: "clay.bake", target: "cabeza" }, ...[1, -1].map((s) => ({ op: "mesh.sphere", name: `ojo ${s}`, radius: 0.015, at: [0.031 * s, -0.077, 1.665], segments: 16, rings: 10 })), { op: "rig.face", target: "cabeza" }]

test("los subtítulos salen de lo que se dice: por frases o de pocas en pocas palabras, a su hora y con la que suena marcada", () => {
  const k = fresh(), cards = () => cardsOf(k.doc.state, k.doc.state.scene.titles[0])
  assert.match(run(k, ...HEAD, { op: "title.subtitles" }).warnings.join(), /no dice nadie nada/)
  const said = run(k, { op: "anim.say", target: "cabeza", text: "Hola, Ana. Son las 35 en punto; ¡vámonos ya!", start: 1 }).results[0]
  assert.deepEqual(cards().map((c) => c.text), ["Hola, Ana.", "Son las 35 en punto; ¡vámonos ya!"])
  near(cards()[0].from, 1, 1e-3), near(cards()[1].from, said.words.find((w: any) => w.text === "son").start, 1e-3)
  // Un número con cifras son varias de las que suenan, y se escribe como se escribió
  const words = cards()[1].words!, hour = words[2]
  near(hour.from, said.words.find((w: any) => w.text === "treinta").start, 1e-3), near(hour.to, said.words.find((w: any) => w.text === "cinco").end, 1e-3), near(words[3].from, said.words.find((w: any) => w.text === "en").start, 1e-3), assert.equal(words.length, 7)
  const apart = () => cards().forEach((c, i, l) => assert.ok(!i || c.from >= l[i - 1].to - 1e-9, "no se pisan"))
  apart()
  run(k, { op: "title.subtitles", words: 2, lit: "#ffff00", size: 0.12, at: "center", font: "arial", stroke: null, enter: "none" })
  assert.deepEqual(cards().map((c) => c.text), ["HOLA, ANA.", "SON LAS", "35 EN", "PUNTO; ¡VÁMONOS", "YA!"])
  apart()
  const c = cards()[1], mid = (w: { from: number; to: number }) => (w.from + w.to) / 2, yellow = (t: number) => { const d = drawn(k.doc.state, t), xs: number[] = []; for (let y = 0; y < 180; y++) for (let x = 0; x < 320; x++) { const [r, g, b] = d.at(x, y); if (r > 240 && g > 240 && b < 80) xs.push(x) } return xs.reduce((a, b) => a + b, 0) / xs.length }
  assert.ok(yellow(mid(c.words![0])) < 158 && yellow(mid(c.words![1])) > 162, "primero SON, luego LAS")
  // Cambian solos con lo que se dice, y van con quien lo dice
  run(k, { op: "anim.say", target: "cabeza", text: "Adiós", name: "fin", start: 9 }), assert.equal(cards().at(-1)!.text, "ADIÓS")
  run(k, { op: "title.subtitles", of: said.id }), run(k, { op: "object.set", target: said.id, name: "ana" }), assert.deepEqual(k.doc.state.scene.titles[0].live!.of, ["ana"]), assert.equal(cards().length > 1, true)
  run(k, { op: "object.delete", target: "ana" }), assert.equal(k.doc.state.scene.titles.length, 0)
})

test("se avisa de lo que no se va a poder leer; y lo que no puede ser se explica", async () => {
  const k = fresh(), notes = (t = 1, back = 60) => drawn(k.doc.state, t, 320, 180, back).notes.map((n) => n.what)
  run(k, { op: "title.add", text: "Hola", start: 0, end: 5, ...PLAIN }), assert.deepEqual(notes(), [])
  assert.deepEqual(notes(1, 235), ["se confunde"], "blanco sobre casi blanco"), run(k, { op: "title.update", id: "hola", stroke: "#000000" }), assert.deepEqual(notes(1, 235), [])
  run(k, { op: "title.add", text: "Esto se lee tan deprisa que no le da tiempo a nadie", start: 6, end: 6.8, at: "bottom", size: 0.05 }), assert.deepEqual(notes(), ["no da tiempo"])
  run(k, { op: "title.delete", id: "*" }, { op: "title.add", text: "enano", size: 0.02 }), assert.deepEqual(notes(), ["muy pequeño"])
  run(k, { op: "title.delete", id: "*" }, { op: "title.add", text: "UNO", name: "uno" }, { op: "title.add", text: "DOS", name: "dos" }), assert.deepEqual(notes(), ["se pisan"])
  assert.match(fails(k, { op: "title.update", id: "unoo", size: 0.1 }, "not_found", "id").hint, /uno/), fails(k, { op: "title.update", id: "uno" }, "bad_params", "text"), fails(k, { op: "title.add", text: "x", start: 3, end: 2 }, "bad_params", "end"), fails(k, { op: "title.add", text: "x", at: "medio" }, "bad_params", "at"), fails(k, { op: "title.add", text: "x", at: [2, 0] }, "bad_params", "at")
  fails(k, { op: "title.add", text: "x", font: "no existe esta fuente" }, "not_found", "font"), fails(k, { op: "title.add", text: "x", stroke: { ancho: 2 } }, "bad_params", "stroke.ancho"), fails(k, { op: "title.add", text: " " }, "bad_params", "text"), fails(k, { op: "title.add", text: "x", duration: 1, end: 2 }, "bad_params", "duration")
  run(k, { op: "title.subtitles" }), fails(k, { op: "title.update", id: "subtitulos", text: "x" }, "bad_params", "text")
  assert.equal(run(k, { op: "title.add", text: "Una historia muy larga" }).results[0].id, "una-historia-muy"), assert.equal(run(k, { op: "title.add", text: "Una historia muy corta" }).results[0].id, "una-historia-muy-2")
  await k.io({ action: "save", file: "letras" } as any)
  const was = JSON.stringify(k.doc.state.scene.titles); run(k, { op: "title.delete", id: "*" }), await k.io({ action: "open", file: "letras", force: true } as any), assert.equal(JSON.stringify(k.doc.state.scene.titles), was)
})

/** Dos cámaras: una solo ve rojo y la otra solo azul. */
function twoWalls(): Kulture {
  const k = fresh()
  run(k, ...[["rojo", "#ff0000", 0], ["azul", "#0000ff", 20]].flatMap(([n, c, x]) => [{ op: "material.create", name: n, color: "#000000", emissive: c, emissiveStrength: 1 }, { op: "mesh.box", name: `muro ${n}`, size: [9, 0.1, 9], at: [x, 1, 0], material: n }, { op: "camera.create", name: n, at: [x, -3, 0], lookAt: [x, 0, 0] }]), { op: "scene.set", camera: "rojo" }, { op: "mesh.box", name: "x", size: [0.1, 0.1, 0.1], at: [0, 50, 0] }, { op: "anim.tween", target: "x", move: [0, 0, 1], start: 0, end: 3 })
  return k
}

test("los fundidos: de una cámara a otra se ven las dos, al principio aparece y al final se va, con su sonido", async () => {
  const k = twoWalls(), ask = { camera: "rojo", view: { azimuth: 0, elevation: 0 }, aspect: 16 / 9, named: String }, shot = planShot(k.doc.state, { fps: 10, cuts: [{ at: 1.5, camera: "azul", mix: 1 }], fade: { in: 0.5, out: 0.5 } }, ask as any)
  assert.deepEqual([shot.cuts[0].frame, shot.cuts[0].mix], [15, 5]), assert.equal(shot.mixed(9), null), assert.equal(shot.mixed(20), null)
  const share = (i: number) => { const m = shot.mixed(i); return i < 15 ? (m?.k ?? 0) : 1 - (m?.k ?? 0) }
  for (let i = 9; i < 20; i++) assert.ok(share(i + 1) > share(i) || i === 19, "va a más"), near(share(i) + share(29 - i), 1, 1e-9, "simétrico")
  assert.deepEqual([shot.mixed(12)!.by, shot.mixed(17)!.by], ["azul", "rojo"])
  for (const [v, path] of [[{ cuts: [{ at: 0.2, camera: "azul", mix: 1 }] }, "video.cuts"], [{ cuts: [{ at: 1, camera: "azul", mix: 0.5 }, { at: 1.2, camera: "rojo", mix: 0.5 }] }, "video.cuts"], [{ fade: { in: 2, out: 2 } }, "video.fade"], [{ fade: { dentro: 1 } }, "video.fade.dentro"], [{ fade: { in: 1, color: "rojo" } }, "video.fade.color"]] as const) assert.throws(() => planShot(k.doc.state, v, ask as any), (e: any) => e.details.path === path, JSON.stringify(v))
  run(k, { op: "sound.add", make: "hum", name: "zumbido", fade: 0, leave: 0 })
  const hum = (await voiceOf(k.doc.state, shot, 1))!.track.channels[0], level = (a: number, b: number) => { let s = 0; for (let i = a * 48000; i < b * 48000; i++) s += hum[i] ** 2; return Math.sqrt(s / ((b - a) * 48000)) }
  assert.ok(level(0, 0.1) < 0.35 * level(1, 1.5) && level(3, 3.1) < 0.35 * level(1, 1.5), "el sonido aparece y se va con la imagen")
  run(k, { op: "sound.delete", id: "*" })
  // Y en los píxeles, haciéndolo de verdad
  run(k, { op: "sound.add", make: "hum" }, { op: "sound.mix", loudness: null, room: 0 })
  const r = (await k.render({ video: { fps: 10, cuts: [{ at: 1.5, camera: "azul", mix: 1 }], fade: { in: 0.5, out: 0.5 } }, width: 64, quality: "sketch", file: "renders/f", wait: 60 } as any)) as any, film = (k as any).films.values().next().value.shoot, mean = (i: number) => { const t = film.watch.thumbs[i] as Uint8Array; let a = 0, b = 0; for (let p = 0; p < t.length; p += 3) (a += t[p]), (b += t[p + 2]); return [(a * 3) / t.length, (b * 3) / t.length] }
  assert.equal(r.status, "done"), assert.deepEqual(mean(0), [0, 0], "empieza en negro"), assert.deepEqual(mean(30), [0, 0], "y acaba en negro")
  const red = mean(8), blue = mean(22), a = mean(14), b = mean(15)
  assert.ok(red[0] > 100 && blue[1] > 100 && red[0] > 2 * red[1] && blue[1] > 2 * blue[0])
  near(a[0] + b[0], red[0] + blue[0], 0.06 * red[0], "en medio, mitad y mitad"), near(a[1] + b[1], red[1] + blue[1], 0.06 * blue[1])
  assert.ok(!r.info.problems.some((p: any) => /oscuro|salta/.test(p.what)), JSON.stringify(r.info.problems)), assert.deepEqual([r.info.fade, r.info.cuts[0].mix], [{ in: 0.5, out: 0.5 }, 1])
})

test("un GIF se abre en cualquier sitio, con sus colores, a su ritmo y sin guardar lo que no cambia", { skip: ffmpeg ? false : "sin ffmpeg" }, () => {
  const w = 60, h = 40, make = (f: (x: number, y: number, i: number) => number[]) => Array.from({ length: 9 }, (_, i) => { const o = new Uint8Array(w * h * 3); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) o.set(f(x, y, i), (y * w + x) * 3); return o })
  let seed = 3
  const noise = () => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return (seed >>> 16) & 255 }
  const cases: [string, Uint8Array[], number][] = [["degradado con algo que pasa", make((x, y, i) => (Math.abs(x - 6 * i) < 5 && y > 10 && y < 30 ? [250, 60, 20] : [4 * x, 6 * y, 120])), 7], ["liso", make(() => [12, 200, 90]), 6], ["ruido", make(() => [noise(), noise(), noise()]), 40]]
  for (const [name, frames, most] of cases) {
    const file = join(dir, "x.gif"), b = writeGIF({ width: w, height: h, fps: [12, 1], frames })
    writeFileSync(file, b)
    const r = spawnSync("ffmpeg", ["-v", "error", "-i", file, "-fps_mode", "passthrough", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], { maxBuffer: 1 << 26, windowsHide: true })
    assert.equal(String(r.stderr), "", name), assert.equal(r.stdout.length, w * h * 3 * 9, name)
    let e = 0
    for (let i = 0; i < 9; i++) for (let p = 0; p < w * h * 3; p++) e += Math.abs(r.stdout[i * w * h * 3 + p] - frames[i][p])
    assert.ok(e / r.stdout.length < most, `${name}: ${e / r.stdout.length}`)
    if (name === "liso") assert.ok(b.length < 1500, `lo que no cambia no ocupa: ${b.length}`)
  }
  // Una imagen grande y revuelta llena la lista de códigos; y si solo cambian dos esquinas, lo de en medio no se repite
  const W = 150, H = 100, still = Uint8Array.from({ length: W * H * 3 }, noise), other = still.slice(); for (const o of [0, (W * H - 1) * 3]) other.set([255 - other[o], 0, 0], o)
  const once = writeGIF({ width: W, height: H, fps: [10, 1], frames: [still] }), twice = writeGIF({ width: W, height: H, fps: [10, 1], frames: [still, other] })
  writeFileSync(join(dir, "y.gif"), twice)
  const big = spawnSync("ffmpeg", ["-v", "error", "-i", join(dir, "y.gif"), "-fps_mode", "passthrough", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], { maxBuffer: 1 << 26, windowsHide: true }), wrong = still.reduce((s, v, i) => s + Math.abs(v - big.stdout[i]), 0) / still.length
  assert.equal(String(big.stderr), ""), assert.ok(wrong < 40, `${wrong}`), assert.ok(twice.length - once.length < 0.05 * once.length, `${once.length} y ${twice.length}`)
  const long = spawnSync("ffprobe", ["-v", "error", "-show_entries", "stream=duration", "-of", "csv=p=0", join(dir, "x.gif")], { windowsHide: true }); near(Number(String(long.stdout)), 9 / 12, 0.011, "nueve fotogramas a doce por segundo")
  assert.equal(palette([new Uint8Array([10, 20, 30, 10, 20, 30])]).slice(0, 3).join(), "10,20,30")
})

test("los rótulos salen en el vídeo, en el GIF, en la foto y al mirar por la cámara", async () => {
  const k = twoWalls()
  run(k, { op: "title.add", text: "HHH", size: 0.4, start: 1, end: 2, ...PLAIN }, { op: "sound.add", make: "beep" })
  const white = (d: { data: ArrayLike<number>; width: number; height: number; channels: number }) => { const o = (Math.floor(d.height / 2) * d.width) * d.channels; let n = 0; for (let x = 0; x < d.width; x++) if (d.data[o + x * d.channels + 1] > 200) n++; return n / d.width }
  const look = (q: object) => white(readImage((k.look({ camera: "rojo", size: 256, grid: false, labels: false, ...q } as any) as any).png))
  assert.ok(look({ time: 1.5, titles: true }) > 0.2 && look({ time: 0.5, titles: true }) < 0.05 && look({ time: 1.5 }) < 0.05)
  assert.throws(() => k.look({ titles: true } as any), /cámara/)
  const photo = async (q: object) => white(readImage(readFileSync(((await k.render({ width: 96, samples: 2, wait: 60, denoise: false, device: "cpu", ...q } as any)) as any).file)))
  assert.ok((await photo({ time: 1.5, titles: true })) > 0.2 && (await photo({ time: 1.5 })) < 0.05)
  const g = (await k.render({ video: { from: 0, to: 2 }, quality: "sketch", width: 96, file: "corto.gif", wait: 60 } as any)) as any
  assert.match(g.file, /corto\.gif$/), assert.equal(readFileSync(g.file).toString("latin1", 0, 6), "GIF89a"), assert.equal(g.info.video.fps, 15), assert.match(g.info.warnings.join(), /no lleva sonido/)
  await assert.rejects(async () => k.render({ video: { from: 0, to: 3, fps: 50 }, width: 3000, file: "x.gif" } as any), /pesaría demasiado/)
  await assert.rejects(async () => k.render({ video: true, titles: true } as any), /salen siempre/)
  // Sobre lo transparente: las letras se ven y lo de alrededor sigue vacío
  run(k, { op: "camera.create", name: "lejos", at: [10, -60, 0], lookAt: [10, 0, 0] })
  const clear = readImage(readFileSync(((await k.render({ titles: true, background: "transparent", camera: "lejos", width: 96, samples: 1, wait: 60, device: "cpu", time: 1.5, file: "claro.png" } as any)) as any).file)), middle = Math.floor(clear.height / 2) * clear.width * 4
  assert.equal(clear.channels, 4), assert.equal(clear.data[3], 0)
  assert.ok(Array.from({ length: clear.width }, (_, x) => clear.data[middle + x * 4 + 1] > 200 && clear.data[middle + x * 4 + 3] === 255).filter(Boolean).length > 10)
})
