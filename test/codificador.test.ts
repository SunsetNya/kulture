// El codificador de vídeo propio: lo que escribe lo descodifica cualquiera sin un bit de diferencia, el archivo dice la verdad de sí
// mismo y sale igual con los hilos que sea o retomado a medias. Quien descodifica es ffmpeg, si está en el equipo; Kulture no lo usa.

import { test } from "node:test"
import assert from "./asegura.ts"
import { spawnSync } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fromNV12, loadRGB, toNV12, toRGB, toYUV } from "../src/video/color.ts"
import { Encoder } from "../src/video/encoder.ts"
import { type Coded, Tape } from "../src/video/tape.ts"
import { clock, readMP4, writeMP4 } from "../src/video/mp4.ts"
import { cut } from "../src/video/packets.ts"
import { WindowsCoder, windowsMay } from "../src/video/windows.ts"

const ffmpeg = spawnSync("ffmpeg", ["-version"]).status === 0
/** Un fondo degradado con dibujo, un cuadrado de borde duro que cruza y, si se pide, grano. */
function scene(w: number, h: number, k: number, { noise = 0, step = 7 } = {}): Uint8Array {
  const o = new Uint8Array(w * h * 3)
  let s = 12345 + k * 7919
  for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i += 3) {
    s = (Math.imul(s, 1103515245) + 12345) | 0
    const on = Math.abs(x - ((k * step) % w)) < w / 8 && Math.abs(y - h / 2) < h / 5, grain = noise * (((s >>> 16) & 255) / 255 - 0.5), wave = 30 * Math.sin((x + k * 1.7) / 9) * Math.cos(y / 11)
    o[i] = Math.max(0, Math.min(255, (on ? 240 : 40 + (120 * y) / h + wave) + grain))
    o[i + 1] = Math.max(0, Math.min(255, (on ? 60 : 90 + (60 * x) / w + wave) + grain))
    o[i + 2] = Math.max(0, Math.min(255, (on ? 30 : 160 - (90 * y) / h) + grain))
  }
  return o
}
function encode(frames: Uint8Array[], w: number, h: number, qp: number, gop = 1e9): { coded: Coded[]; made: Uint8Array[]; mean: number } {
  const e = new Encoder({ width: w, height: h, fps: [24, 1], qp }), coded: Coded[] = [], made: Uint8Array[] = []
  let error = 0
  frames.forEach((f, i) => {
    loadRGB(e.src, f, w, h, 3)
    const src = toYUV(e.src, w, h), key = i % gop === 0
    coded.push({ data: e.frame(key), key })
    const out = toYUV(e.ref, w, h)
    made.push(out)
    for (let k = 0; k < w * h; k++) error += (src[k] - out[k]) ** 2
  })
  return { coded, made, mean: 10 * Math.log10((255 * 255 * w * h * frames.length) / Math.max(1, error)) }
}
const bytesOf = (c: Coded[]): number => c.reduce((n, f) => n + f.data.length, 0)

test("ffmpeg descodifica exactamente lo mismo que cree el codificador", { skip: !ffmpeg && "no hay ffmpeg en este equipo" }, () => {
  const dir = mkdtempSync(join(tmpdir(), "kulture-video-"))
  try {
    for (const [w, h, n, qp, gop, noise] of [[320, 180, 12, 24, 5, 0], [322, 178, 5, 20, 99, 12], [16, 16, 6, 28, 1, 40], [34, 200, 5, 36, 3, 0], [176, 144, 4, 8, 99, 255], [176, 144, 4, 51, 99, 60], [320, 240, 6, 14, 99, 4]]) {
      const frames = Array.from({ length: n }, (_, k) => scene(w, h, k, { noise })), { coded, made } = encode(frames, w, h, qp, gop), file = join(dir, "x.mp4")
      writeFileSync(file, writeMP4({ width: w, height: h, fps: [24, 1], frames: coded }))
      const r = spawnSync("ffmpeg", ["-v", "error", "-i", file, "-f", "rawvideo", "-pix_fmt", "yuv420p", "-"], { maxBuffer: 1 << 28 }), what = `${w}×${h}, qp ${qp}, grano ${noise}`
      assert.equal(r.stderr.toString(), "", what)
      const want = Buffer.concat(made)
      assert.equal(r.stdout.length, want.length, what)
      assert.equal(Buffer.compare(r.stdout, want), 0, what)
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("más calidad pesa más y se parece más; lo que no cambia casi no ocupa", () => {
  const frames = Array.from({ length: 6 }, (_, k) => scene(320, 180, k, { noise: 6 })), [good, mid, bad] = [16, 26, 40].map((qp) => encode(frames, 320, 180, qp))
  assert.ok(good.mean > 42 && good.mean > mid.mean + 2 && mid.mean > bad.mean + 3, `${good.mean} ${mid.mean} ${bad.mean}`)
  assert.ok(bytesOf(good.coded) > 2 * bytesOf(mid.coded) && bytesOf(mid.coded) > 2 * bytesOf(bad.coded))
  const still = encode(Array.from({ length: 10 }, () => frames[0]), 320, 180, 26)
  assert.ok(bytesOf(still.coded.slice(1)) < 0.05 * still.coded[0].data.length, `${bytesOf(still.coded.slice(1))} de ${still.coded[0].data.length}`)
  // Los colores van y vuelven: ni lavados ni cambiados
  const e = new Encoder({ width: 64, height: 64, fps: [24, 1], qp: 10 })
  for (const c of [[255, 0, 0], [0, 255, 0], [0, 0, 255], [255, 255, 255], [0, 0, 0], [128, 128, 128], [200, 120, 40]]) {
    loadRGB(e.src, Uint8Array.from({ length: 64 * 64 * 3 }, (_, i) => c[i % 3]), 64, 64, 3)
    const back = toRGB(e.src, 64, 64).subarray(3 * 1000, 3 * 1000 + 3)
    c.forEach((v, i) => assert.ok(Math.abs(back[i] - v) <= 2, `${c} vuelve como ${back}`))
  }
})

/** Las cajas de un MP4, por su camino. */
function boxes(b: Uint8Array): Map<string, { at: number; size: number }> {
  const out = new Map<string, { at: number; size: number }>(), d = new DataView(b.buffer, b.byteOffset, b.byteLength), inside = new Set(["moov", "trak", "mdia", "minf", "stbl"])
  const walk = (from: number, to: number, path: string): void => {
    for (let o = from; o + 8 <= to; ) {
      const size = d.getUint32(o), name = String.fromCharCode(...b.subarray(o + 4, o + 8)), key = path + name
      out.set(key, { at: o + 8, size: size - 8 })
      if (inside.has(name)) walk(o + 8, o + size, `${key}/`)
      o += size
    }
  }
  walk(0, b.length, "")
  return out
}

test("el archivo: la ficha delante, cada fotograma en su sitio, tamaño, colores y duración exactos", () => {
  const w = 322, h = 178, frames = Array.from({ length: 7 }, (_, k) => scene(w, h, k)), { coded } = encode(frames, w, h, 30, 3)
  for (const fps of [[24, 1], [30000, 1001], [60, 1], [1, 1], [25, 2]] as [number, number][]) {
    const b = writeMP4({ width: w, height: h, fps, frames: coded }), all = boxes(b), d = new DataView(b.buffer, b.byteOffset), at = (k: string) => all.get(k)!.at, table = "moov/trak/mdia/minf/stbl/"
    assert.ok(at("moov") < at("mdat"), "se puede empezar a ver sin haberlo bajado entero")
    const { scale, tick } = clock(fps)
    assert.equal(d.getUint32(at("moov/trak/mdia/mdhd") + 12), scale)
    assert.equal(d.getUint32(at("moov/trak/mdia/mdhd") + 16), 7 * tick)
    assert.equal(tick / scale, fps[1] / fps[0], "sin redondear")
    assert.deepEqual([d.getUint32(at(`${table}stts`) + 8), d.getUint32(at(`${table}stts`) + 12)], [7, tick])
    // Dónde empieza y lo que mide cada uno
    const first = d.getUint32(at(`${table}stco`) + 8)
    assert.equal(first, at("mdat"))
    let o = first
    coded.forEach((f, i) => { assert.equal(d.getUint32(at(`${table}stsz`) + 12 + i * 4), f.data.length); assert.equal(Buffer.compare(b.subarray(o, o + f.data.length), f.data), 0); o += f.data.length })
    assert.equal(o, b.length)
    assert.deepEqual(Array.from({ length: d.getUint32(at(`${table}stss`) + 4) }, (_, i) => d.getUint32(at(`${table}stss`) + 8 + i * 4)), [1, 4, 7], "por dónde se puede empezar a ver")
    assert.deepEqual([d.getUint32(at("moov/trak/tkhd") + 76) / 65536, d.getUint32(at("moov/trak/tkhd") + 80) / 65536], [w, h])
    const text = Buffer.from(b).toString("latin1"), color = text.indexOf("colrnclx") + 8
    assert.deepEqual([...b.subarray(color, color + 7)], [0, 1, 0, 1, 0, 1, 0], "BT.709, de 16 a 235")
  }
})

test("sale el mismo archivo con los hilos que sea, y también retomado a medias", async () => {
  const w = 160, h = 90, frames = Array.from({ length: 14 }, (_, k) => scene(w, h, k, { noise: 3 }))
  const make = async (threads: number, ready: Coded[] = []) => {
    const got: Coded[] = [], f = new Tape({ width: w, height: h, fps: [24, 1], qp: 24, gop: 4, cuts: [6], threads, ready, onFrame: (i, c) => { assert.equal(i, ready.length + got.length, "en orden"); got.push(c) } })
    for (const px of frames.slice(ready.length)) await f.add(new Uint8Array(px), 3)
    return { file: await f.finish(), got }
  }
  const one = await make(0), three = await make(3)
  assert.equal(Buffer.compare(one.file, three.file), 0)
  assert.deepEqual(one.got.map((c) => c.key), [0, 4, 6, 10].reduce((a, i) => ((a[i] = true), a), new Array(14).fill(false)))
  // Con los dos primeros grupos ya hechos
  for (const threads of [0, 2]) assert.equal(Buffer.compare((await make(threads, one.got.slice(0, 6))).file, one.file), 0, `retomado con ${threads} hilos`)
})

test("lo que no puede ser se dice, y cancelar no deja a nadie esperando", async () => {
  assert.throws(() => new Tape({ width: 161, height: 90, fps: [24, 1], qp: 24 }), /pares/)
  assert.throws(() => new Tape({ width: 160, height: 90, fps: [23.976, 1], qp: 24 }), /fracción/)
  const f = new Tape({ width: 160, height: 90, fps: [24, 1], qp: 24, threads: 1 })
  await assert.rejects(f.add(new Uint8Array(10), 3), /no mide 160×90/)
  await assert.rejects(new Tape({ width: 16, height: 16, fps: [1, 1], qp: 24, threads: 0 }).finish(), /al menos un fotograma/)
  const g = new Tape({ width: 160, height: 90, fps: [24, 1], qp: 24, threads: 1 })
  await g.add(scene(160, 90, 0), 3)
  const end = g.finish()
  g.close()
  await assert.rejects(end, /cancelado/)
  f.close()
})

test("a NV12 se pasa igual que a los tres planos del codificador de aquí", () => {
  for (const [w, h, ch] of [[64, 48, 3], [66, 34, 4], [16, 16, 3]] as [number, number, 3 | 4][]) {
    const rgb = scene(w, h, 2, { noise: 200 }), px = ch === 3 ? rgb : Uint8Array.from({ length: w * h * 4 }, (_, i) => (i % 4 === 3 ? 9 : rgb[(i >> 2) * 3 + (i % 4)])), e = new Encoder({ width: w, height: h, fps: [24, 1], qp: 20 })
    loadRGB(e.src, px, w, h, ch)
    assert.equal(Buffer.compare(fromNV12(toNV12(px, w, h, ch), w, h), toYUV(e.src, w, h)), 0, `${w}×${h}, ${ch} canales`)
  }
})

test("los paquetes de otro codificador: sus trozos con la medida delante, y las fichas aparte y con sus colores", () => {
  // La ficha de un vídeo de 1600 × 670 tal como la da Windows, que no dice qué colores usa
  const sps = Uint8Array.from(Buffer.from("67640020ac2b403202afd6022000000300200000060" + "1b41108d4", "hex")), pps = Uint8Array.of(0x68, 0xce, 0x3c, 0xb0), mark = [0, 0, 0, 1], b = Uint8Array.from([...mark, 9, 0xf0, ...mark, ...sps, ...mark, ...pps, ...mark, 6, 5, 1, 2, 0x80, 0, 0, 1, 0x65, 1, 2, 3, 0, 0, 1, 0x65, 4, 5])
  const c = cut(b, [24, 1])
  assert.deepEqual([...c.data], [0, 0, 0, 4, 0x65, 1, 2, 3, 0, 0, 0, 3, 0x65, 4, 5])
  assert.ok(c.key && c.sets)
  assert.deepEqual([...c.sets![0].subarray(0, 4)], [...sps.subarray(0, 4)], "el mismo perfil y el mismo nivel")
  assert.notDeepEqual([...c.sets![0]], [...sps])
  assert.deepEqual([...c.sets![1]], [...pps])
  const p = cut(Uint8Array.from([...mark, 9, 0xf0, 0, 0, 1, 0x41, 7, 0, 0, 0]), [24, 1])
  assert.deepEqual([p.key, p.sets, [...p.data]], [false, undefined, [0, 0, 0, 2, 0x41, 7]])
  assert.throws(() => cut(Uint8Array.from([...mark, 9, 0xf0]), [24, 1]), /sin imagen/)
  // En el archivo van tal cual, y al volver a montarlo con otro sonido siguen ahí
  const t = readMP4(writeMP4({ width: 1600, height: 670, fps: [24, 1], frames: [{ data: c.data, key: true }], sets: c.sets }))!
  assert.deepEqual(t.sets!.map((s) => [...s]), c.sets!.map((s) => [...s]))
  assert.equal(readMP4(writeMP4({ width: 64, height: 64, fps: [24, 1], frames: [{ data: c.data, key: true }] }))!.sets, undefined)
})

const W = 256, H = 144, windows = windowsMay({ width: W, height: H })
test("con el codificador de Windows: sale siempre lo mismo, también retomado a medias, y se ve como el original", { skip: !windows && "hace falta Windows" }, async () => {
  const frames = Array.from({ length: 40 }, (_, k) => scene(W, H, k, { noise: 3 }))
  const make = async (ready: Coded[] = []) => {
    const got: Coded[] = [], f = new Tape({ width: W, height: H, fps: [24, 1], qp: 20, gop: 12, cuts: [18], outside: 1e6, ready, onFrame: (i, c) => { assert.equal(i, ready.length + got.length, "en orden"); got.push(c) } })
    assert.ok(f.outside)
    for (const px of frames.slice(ready.length)) await f.add(new Uint8Array(px), 3)
    return { file: await f.finish(), got }
  }
  const one = await make(), again = await make(one.got.slice(0, 18))
  // Se cae a mitad: otro sigue por donde iba, sin perder ni repetir ninguno
  const back: Coded[] = [], f = new Tape({ width: W, height: H, fps: [24, 1], qp: 20, gop: 12, cuts: [18], outside: 1e6, onFrame: (i, c) => { assert.equal(i, back.length); if (back.push(c) === 13) (f as any).windows.child.kill() } })
  for (const px of frames) await f.add(new Uint8Array(px), 3)
  const mended = readMP4(await f.finish())!
  assert.equal(mended.frames.length, 40)
  assert.deepEqual(back.slice(0, 12).map((c) => Buffer.from(c.data).toString("base64")), one.got.slice(0, 12).map((c) => Buffer.from(c.data).toString("base64")))
  // Los claves de siempre y, si no se cayó justo entre dos grupos, uno más: por donde se retomó
  const keys = mended.frames.flatMap((x, i) => (x.key ? [i] : []))
  assert.ok([0, 12, 18, 30].every((i) => keys.includes(i)) && keys.length <= 5, keys.join())
  assert.deepEqual(one.got.flatMap((c, i) => (c.key ? [i] : [])), [0, 12, 18, 30])
  assert.equal(Buffer.compare(one.file, again.file), 0, "retomado por un grupo, el mismo archivo")
  if (!ffmpeg) return
  const dir = mkdtempSync(join(tmpdir(), "kulture-windows-"))
  try {
    writeFileSync(join(dir, "x.mp4"), one.file)
    const r = spawnSync("ffmpeg", ["-v", "error", "-i", join(dir, "x.mp4"), "-f", "rawvideo", "-pix_fmt", "yuv420p", "-"], { maxBuffer: 1 << 28 }), size = W * H * 1.5, src = new Encoder({ width: W, height: H, fps: [24, 1], qp: 20 }).src
    assert.equal(r.stderr.toString(), "")
    assert.equal(r.stdout.length, 40 * size)
    let error = 0
    frames.forEach((f, i) => { loadRGB(src, f, W, H, 3); const y = toYUV(src, W, H); for (let k = 0; k < W * H; k++) error += (y[k] - r.stdout[i * size + k]) ** 2 })
    const mean = 10 * Math.log10((255 * 255 * W * H * 40) / error)
    assert.ok(mean > 40, `${mean} dB`)
    const say = spawnSync("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=color_space,color_range,has_b_frames,r_frame_rate", "-of", "csv=p=0", join(dir, "x.mp4")]).stdout.toString().trim().split("\n")[0]
    for (const v of ["bt709", "tv", "24/1"]) assert.ok(say.includes(v), say)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("si el codificador de Windows deja de contestar no se le espera siempre, y lo que falta lo hace el de aquí en el mismo archivo", { skip: !windows && "hace falta Windows" }, async () => {
  const frames = Array.from({ length: 40 }, (_, k) => scene(W, H, k, { noise: 3 })), base = { width: W, height: H, fps: [24, 1] as const, qp: 20, gop: 12, cuts: [18] }, was = WindowsCoder.limits, real = (Tape.prototype as any).open
  const check = (file: Uint8Array): void => {
    const t = readMP4(file)!
    assert.equal(t.frames.length, 40)
    // Las fichas del de Windows y las del de aquí, con otro número; y siguen ahí al volver a montarlo
    assert.deepEqual([t.sets!.length, t.sets![0][1], t.sets![2][1]], [4, 100, 66])
    assert.deepEqual(readMP4(writeMP4(t))!.sets!.map((s) => [...s]), t.sets!.map((s) => [...s]))
    if (!ffmpeg) return
    const dir = mkdtempSync(join(tmpdir(), "kulture-mudo-"))
    try {
      writeFileSync(join(dir, "x.mp4"), file)
      const r = spawnSync("ffmpeg", ["-v", "error", "-i", join(dir, "x.mp4"), "-f", "rawvideo", "-pix_fmt", "yuv420p", "-"], { maxBuffer: 1 << 28 }), size = W * H * 1.5, src = new Encoder({ width: W, height: H, fps: [24, 1], qp: 20 }).src
      assert.equal(r.stderr.toString(), "")
      assert.equal(r.stdout.length, 40 * size)
      // Cada uno, no solo la media: uno leído con las fichas del otro sale roto
      frames.forEach((f, i) => { let e = 0; loadRGB(src, f, W, H, 3); const y = toYUV(src, W, H); for (let k = 0; k < W * H; k++) e += (y[k] - r.stdout[i * size + k]) ** 2; assert.ok(e / (W * H) < 12, `el ${i} se parece poco: ${e / (W * H)}`) })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }
  let deaf = false, opened = 0, stuck = false
  // Uno que se va tan tranquilo sin haber devuelto lo que se le dio o, con `stuck`, uno que sigue vivo y no dice nada (no se entera de que no hay más)
  const mute = (c: any): void => {
    c.child.stdout.removeAllListeners("data")
    if (stuck) c.child.stdin.end = () => c.child.stdin
  }
  ;(Tape.prototype as any).open = function () { const c = real.call(this); opened++; if (deaf) c.child.stdout.once("data", () => mute(c)); return c }
  try {
    let got: Coded[] = []
    for (stuck of [false, true]) {
      got = []
      deaf = false
      WindowsCoder.limits = was
      opened = 0
      const f = new Tape({ ...base, outside: 1e6, threads: 1, onFrame: (i, c) => { assert.equal(i, got.length); if (got.push(c) === 13) (deaf = true), (WindowsCoder.limits = { ...was, silence: 700 }), mute((f as any).windows) } })
      for (const px of frames) await f.add(new Uint8Array(px), 3)
      check(await f.finish())
      assert.equal(opened, 3, "se intenta con otros dos antes de seguir aquí")
    }
    // Un rodaje a medias que empezó él, donde él ya no está
    for (const threads of [0, 2]) {
      const g = new Tape({ ...base, threads, ready: got.slice(0, 12) })
      assert.equal(g.outside, false)
      for (const px of frames.slice(12)) await g.add(new Uint8Array(px), 3)
      check(await g.finish())
    }
  } finally {
    WindowsCoder.limits = was
    ;(Tape.prototype as any).open = real
  }
})

test("si el codificador de Windows no arranca, sigue el de aquí con lo que ya se había dado, y no se vuelve a intentar", { skip: !windows && "hace falta Windows" }, async () => {
  const frames = Array.from({ length: 9 }, (_, k) => scene(W, H, k)), set = { width: W, height: H, fps: [24, 1] as const, qp: 24, gop: 4 }, plain = new Tape({ ...set, threads: 0 }), path = Object.keys(process.env).find((k) => k.toLowerCase() === "path")!, was = process.env[path]
  for (const px of frames) await plain.add(new Uint8Array(px), 3)
  const want = await plain.finish()
  process.env[path] = ""
  try {
    for (const threads of [0, 2]) {
      const f = new Tape({ ...set, threads, outside: 1e6 })
      assert.equal(f.outside, threads === 0, "a la segunda ya se sabe que no")
      for (const px of frames) await f.add(new Uint8Array(px), 3)
      assert.equal(Buffer.compare(await f.finish(), want), 0)
    }
  } finally {
    process.env[path] = was
  }
})
