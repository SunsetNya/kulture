// Vídeos transparentes (src/video/clear.ts, prores.ts, mov.ts): el fotograma que se guarda es el que se ha calculado, con su opacidad exacta. El .mov se abre aquí con un
// lector aparte, hecho a partir de la norma (SMPTE RDD 36) y no del que escribe.

import { after, test } from "node:test"
import assert from "./asegura.ts"
import { existsSync, readFileSync, readdirSync, rmSync } from "node:fs"
import { join } from "node:path"
import { fresh, ok } from "./ayuda.ts"
import { closeGpu, gpuUnavailableReason, openGpu } from "../src/gpu/device.ts"
import { readEXR } from "../src/io/exr.ts"
import { readImage } from "../src/io/image.ts"
import { dissolve, onBoard, vanish } from "../src/video/clear.ts"
import { MovFile } from "../src/video/mov.ts"
import { proresFrame, slicesOf } from "../src/video/prores.ts"

const k = fresh(), gpu = await openGpu()
after(async () => { await k.close(); await closeGpu() })

// ------------------------------------------------------------------ el lector

const SCAN = [0, 1, 8, 9, 2, 3, 10, 11, 16, 17, 24, 25, 18, 19, 26, 27, 4, 5, 12, 20, 13, 6, 7, 14, 21, 28, 29, 22, 15, 23, 30, 31, 32, 33, 40, 48, 41, 34, 35, 42, 49, 56, 57, 50, 43, 36, 37, 44, 51, 58, 59, 52, 45, 38, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63]
const DC = [0x04, 0x28, 0x28, 0x4d, 0x4d, 0x70, 0x70], RUN = [0x06, 0x06, 0x05, 0x05, 0x04, 0x29, 0x29, 0x29, 0x29, 0x28, 0x28, 0x28, 0x28, 0x28, 0x28, 0x4c], LEVEL = [0x04, 0x0a, 0x05, 0x06, 0x04, 0x28, 0x28, 0x28, 0x28, 0x4c]
class Bits {
  readonly b: Uint8Array
  at = 0
  constructor(b: Uint8Array) { this.b = b }
  bit(): number { const v = (this.b[this.at >> 3] >> (7 - (this.at & 7))) & 1; this.at++; return v }
  take(n: number): number { let v = 0; for (; n > 0; n--) v = v * 2 + this.bit(); return v }
  /** ¿Queda algo que no sea el relleno de ceros del final? */
  more(): boolean { const left = this.b.length * 8 - this.at; if (left <= 0) return false; if (left >= 32) return true; for (let i = 0; i < left; i++) if ((this.b[(this.at + i) >> 3] >> (7 - ((this.at + i) & 7))) & 1) return true; return false }
  code(book: number): number {
    const turn = (book & 3) + 1, rice = book >> 5, exp = (book >> 2) & 7
    let q = 0
    while (!this.bit()) q++
    if (q < turn) return rice ? (q << rice) + this.take(rice) : q
    // Tras `turn` ceros, exponencial de orden `exp`
    const size = exp + (q - turn)
    return (1 << size) + this.take(size) - (1 << exp) + (turn << rice)
  }
}
const signed = (v: number): number => (v & 1 ? -((v + 1) >> 1) : v >> 1), COS = Array.from({ length: 8 }, (_, x) => Array.from({ length: 8 }, (_, u) => (u ? Math.SQRT1_2 : 0.5) * Math.SQRT1_2 * Math.SQRT1_2 * Math.SQRT2 * Math.cos(((2 * x + 1) * u * Math.PI) / 16)))
/** Un fotograma, en RGBA de 8 bits. */
function open(f: Uint8Array): { width: number; height: number; px: Uint8Array; alpha: boolean } {
  const d = new DataView(f.buffer, f.byteOffset, f.byteLength), text = (o: number): string => String.fromCharCode(...f.subarray(o, o + 4))
  assert.equal(d.getUint32(0), f.length)
  assert.equal(text(4), "icpf")
  const head = d.getUint16(8), W = d.getUint16(16), H = d.getUint16(18), alpha = (f[25] & 15) === 2, weigh = f.subarray(28, 92), weighC = f.subarray(92, 156), pic = 8 + head
  assert.equal(f[20] >> 6, 3)
  const mbs = Math.ceil(W / 16), rows = Math.ceil(H / 16), wide = slicesOf(mbs), n = d.getUint16(pic + 5), out = new Uint8Array(W * H * 4), index = pic + (f[pic] >> 3)
  assert.equal(n, rows * wide.length)
  let at = index + n * 2
  for (let s = 0; s < n; s++) {
    const size = d.getUint16(index + s * 2), b = f.subarray(at, at + size), x0 = wide.slice(0, s % wide.length).reduce((a, v) => a + v, 0) * 16, y0 = Math.floor(s / wide.length) * 16, m = wide[s % wide.length], own = b[0] >> 3, q = b[1] > 128 ? 128 + (b[1] - 128) * 4 : b[1]
    at += size
    const ly = (b[2] << 8) | b[3], lu = (b[4] << 8) | b[5], lv = own > 6 ? (b[6] << 8) | b[7] : size - own - ly - lu, planes: Float64Array[] = []
    for (const [c, from, long] of [[0, own, ly], [1, own + ly, lu], [2, own + ly + lu, lv]] as const) {
      const bits = new Bits(b.subarray(from, from + long)), N = m * 4, F = new Float64Array(N * 64), W8 = c ? weighC : weigh, P = new Float64Array(m * 256)
      let v = signed(bits.code(0xb8)), code = 5, sign = 0
      F[0] = v
      for (let i = 1; i < N; i++) {
        code = bits.code(DC[Math.min(code, 6)])
        if (code) sign ^= code & 1
        else sign = 0
        v += sign ? -((code + 1) >> 1) : (code + 1) >> 1
        F[i * 64] = v
      }
      for (let pos = N, run = 4, level = 2; bits.more(); ) {
        run = bits.code(RUN[Math.min(run, 15)])
        pos += run
        level = bits.code(LEVEL[Math.min(level, 9)]) + 1
        const i = pos % N, w = SCAN[Math.floor(pos / N)]
        F[i * 64 + w] = bits.bit() ? -level : level
        pos++
      }
      for (let i = 0; i < N; i++) {
        const mb = i >> 2, sub = i & 3, bx = mb * 16 + (c ? sub >> 1 : sub & 1) * 8, by = (c ? sub & 1 : sub >> 1) * 8, T = new Float64Array(64)
        for (let v = 0; v < 8; v++) for (let x = 0; x < 8; x++) { let a = 0; for (let u = 0; u < 8; u++) a += COS[x][u] * F[i * 64 + v * 8 + u] * W8[v * 8 + u] * q; T[v * 8 + x] = a }
        for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) { let a = 0; for (let v = 0; v < 8; v++) a += COS[y][v] * T[v * 8 + x]; P[(by + y) * m * 16 + bx + x] = a / 4 }
      }
      planes.push(P)
    }
    const A = new Uint16Array(m * 256).fill(65535)
    if (alpha) {
      const bits = new Bits(b.subarray(own + ly + lu + lv))
      let v = 65535
      for (let i = 0; i < A.length; ) {
        if (bits.bit()) v = (v + bits.take(16)) & 65535
        else { const x = bits.take(7); v = (v + (x & 1 ? -((x >> 1) + 1) : (x >> 1) + 1)) & 65535 }
        A[i++] = v
        if (i >= A.length) break
        if (!bits.bit()) for (let r = bits.take(4) || bits.take(11); r > 0; r--) A[i++] = v
      }
    }
    const clip = (v: number): number => Math.max(0, Math.min(255, Math.round(v)))
    for (let y = 0; y < 16 && y0 + y < H; y++) for (let x = 0; x < m * 16 && x0 + x < W; x++) {
      const i = y * m * 16 + x, o = ((y0 + y) * W + x0 + x) * 4, Y = ((planes[0][i] + 512 - 64) * 255) / 876, B = (planes[1][i] * 255) / 896, R = (planes[2][i] * 255) / 896
      out.set([clip(Y + 1.5748 * R), clip(Y - 0.187324 * B - 0.468124 * R), clip(Y + 1.8556 * B), A[i] >> 8], o)
    }
  }
  return { width: W, height: H, px: out, alpha }
}
/** Los fotogramas de un .mov y su sonido. */
function openMov(b: Uint8Array): { frames: Uint8Array[]; pcm: Int16Array | null; codec: string } {
  const d = new DataView(b.buffer, b.byteOffset, b.byteLength), boxes = (at: number, to: number): { type: string; at: number; to: number }[] => {
    const out = []
    while (at < to) {
      const s = d.getUint32(at), size = s === 1 ? Number(d.getBigUint64(at + 8)) : s
      out.push({ type: String.fromCharCode(...b.subarray(at + 4, at + 8)), at: at + (s === 1 ? 16 : 8), to: at + size })
      at += size
    }
    assert.equal(at, to)
    return out
  }
  const top = boxes(0, b.length)
  assert.deepEqual(top.map((x) => x.type), ["ftyp", "mdat", "moov"])
  const find = (x: { at: number; to: number }, ...way: string[]): { at: number; to: number } => way.reduce((x, t) => boxes(x.at, x.to).find((y) => y.type === t)!, x), traks = boxes(top[2].at, top[2].to).filter((x) => x.type === "trak").map((t) => find(t, "mdia", "minf", "stbl"))
  const table = traks[0], z = find(table, "stsz").at, c = find(table, "co64").at, n = d.getUint32(z + 8), frames = Array.from({ length: n }, (_, i) => { const at = Number(d.getBigUint64(c + 8 + i * 8)); return b.subarray(at, at + d.getUint32(z + 12 + i * 4)) }), s = find(table, "stsd").at
  let pcm: Int16Array | null = null
  if (traks[1]) { const at = Number(d.getBigUint64(find(traks[1], "co64").at + 8)), z = find(traks[1], "stsz").at; pcm = new Int16Array(Uint8Array.from(b.subarray(at, at + d.getUint32(z + 4) * d.getUint32(z + 8))).buffer) }
  return { frames, pcm, codec: String.fromCharCode(...b.subarray(s + 12, s + 16)) }
}

// ------------------------------------------------------------------

/** Una imagen con de todo: degradados, cantos, ruido y zonas a medio tapar. */
function picture(W: number, H: number): Uint8Array {
  const px = new Uint8Array(W * H * 4)
  let seed = 7
  for (let y = 0, o = 0; y < H; y++) for (let x = 0; x < W; x++, o += 4) {
    seed = (Math.imul(seed, 1103515245) + 12345) | 0
    const r = Math.hypot(x - W / 2, y - H / 2)
    px.set([(x * 255) / W, x > W / 2 ? 220 : (y * 255) / H, y > H * 0.7 ? (seed >>> 16) & 255 : 90, Math.max(0, Math.min(255, (H * 0.45 - r) * 20))], o)
  }
  return px
}

test("ProRes 4444: el color casi igual y la opacidad exacta, con lados que no son múltiplos de 16", () => {
  for (const [W, H] of [[150, 94], [16, 16], [34, 18], [272, 40]]) {
    const px = picture(W, H), got = open(proresFrame(px, 4, W, H, true))
    assert.deepEqual([got.width, got.height, got.alpha], [W, H, true])
    let e = 0, worst = 0
    for (let i = 0; i < px.length; i++) {
      const d = Math.abs(px[i] - got.px[i])
      if ((i & 3) === 3) assert.equal(d, 0, `opacidad en ${i >> 2}`)
      else (e += d * d), (worst = Math.max(worst, d))
    }
    const db = 10 * Math.log10(255 ** 2 / (e / ((px.length * 3) / 4)))
    assert.ok(db > 50 && worst <= 5, `${W}×${H}: ${db.toFixed(1)} dB, ${worst}`)
  }
  // Sin opacidad pesa menos y se lee como opaco
  const px = picture(160, 96), solid = proresFrame(px, 4, 160, 96, false)
  assert.ok(solid.length < proresFrame(px, 4, 160, 96, true).length && open(solid).px[3] === 255)
})

test("el .mov lleva cada fotograma en su sitio, la medida y el sonido; y si se deja a medias, no queda nada", () => {
  const file = join(k.root, "proyectos", "a.mov"), v = new MovFile(file, { width: 64, height: 32, fps: [24, 1], alpha: true }), one = picture(64, 32), two = new Uint8Array(64 * 32 * 4).fill(128), L = Float32Array.from({ length: 4000 }, (_, i) => Math.sin(i / 20)), R = L.map((x) => -x / 2)
  v.add(one, 4)
  v.add(two, 4)
  assert.ok(!existsSync(file))
  const bytes = v.end({ channels: [L, R], rate: 48000 }), b = readFileSync(file), m = openMov(b)
  assert.equal(bytes, b.length)
  assert.deepEqual([m.codec, m.frames.length, m.pcm!.length], ["ap4h", 2, 8000])
  assert.ok(open(m.frames[1]).px.every((x) => Math.abs(x - 128) <= 1))
  assert.ok(m.pcm!.every((x, i) => Math.abs(x / 32767 - (i & 1 ? R : L)[i >> 1]) < 1e-4))
  const half = new MovFile(join(k.root, "proyectos", "b.mov"), { width: 64, height: 32, fps: [24, 1], alpha: false })
  half.add(one, 4)
  half.drop()
  assert.deepEqual(readdirSync(join(k.root, "proyectos")).filter((f) => f.startsWith("b.mov")), [])
})

test("fundir, irse y enseñarse sin que lo transparente manche", () => {
  // Rojo que tapa y verde que no: el verde no cuenta
  const px = Uint8Array.from([255, 0, 0, 255, 10, 20, 30, 200]), none = Uint8Array.from([0, 255, 0, 0, 10, 20, 30, 200])
  dissolve(px, none, 0.5)
  assert.deepEqual([...px], [255, 0, 0, 128, 10, 20, 30, 200])
  vanish(px, 0.5)
  assert.deepEqual([...px], [255, 0, 0, 64, 10, 20, 30, 100])
  assert.deepEqual([...onBoard([255, 0, 0, 255, 9, 9, 9, 0], 2, 1)], [255, 0, 0, 146, 146, 146])
})

const SCENE = [
  { op: "mesh.sphere", name: "bola", radius: 0.4, at: [0, 0, 0.4], smooth: 180 }, { op: "material.create", name: "rojo", color: "#d02818" }, { op: "material.assign", target: "bola", material: "rojo" }, { op: "anim.tween", target: "bola", move: [0.6, 0, 0], start: 0, end: 0.4 },
  { op: "light.create", name: "foco", type: "area", size: [0.5, 0.5], at: [1.5, -2, 3], lookAt: [0, 0, 0.4], level: 2 }, { op: "camera.create", name: "cam", at: [0, -4, 1.5], lookAt: [0, 0, 0.3], lens: 45 }, { op: "scene.set", camera: "cam", floor: "shadow" }, { op: "title.add", text: "HOLA", start: 0, duration: 5, at: "bottom-left", size: 0.15 },
]
const FILM = { video: { from: 0, to: 0.4, fps: 10, fade: { in: 0.2 } }, width: 160, aspect: "4:3", background: "transparent", quality: "preview", wait: 100 }

test("un vídeo transparente: en la carpeta y en el .mov, los mismos fotogramas, con la sombra, los rótulos y el fundido", { skip: gpu ? false : gpuUnavailableReason() }, async () => {
  ok(k.io({ action: "new", force: true }))
  ok(k.do({ ops: SCENE }))
  const loose = ok(await k.render({ ...FILM, file: "sueltos/" })), mov = ok(await k.render({ ...FILM, file: "junto.mov" }))
  assert.deepEqual([loose.status, mov.status], ["done", "done"])
  assert.deepEqual(loose.info.warnings ?? [], [])
  const frames = openMov(readFileSync(join(k.root, "proyectos", "junto.mov"))).frames.map(open), dir = join(k.root, "proyectos", "sueltos"), files = readdirSync(dir).filter((f) => f.endsWith(".png")).sort()
  assert.equal(files.length, frames.length)
  const W = 160
  for (const [i, f] of files.entries()) {
    const a = readImage(readFileSync(join(dir, f)))
    assert.equal(a.channels, 4)
    let worst = 0
    for (let p = 0; p < a.data.length; p += 4) { worst = Math.max(worst, Math.abs(a.data[p + 3] - frames[i].px[p + 3])); for (let c = 0; c < 3; c++) worst = Math.max(worst, (Math.abs(a.data[p + c] - frames[i].px[p + c]) * a.data[p + 3]) / 255) }
    assert.ok(worst <= 8, `${f}: ${worst}`)
  }
  const last = readImage(readFileSync(join(dir, files[3]))), at = (x: number, y: number): number[] => [...last.data.subarray((y * W + x) * 4, (y * W + x) * 4 + 4)]
  // Arriba, nada; en la bola, todo; en su sombra, a medias y negro
  assert.equal(at(5, 5)[3], 0)
  let ball = 0, shade = 0, white = 0
  for (let p = 0; p < last.data.length; p += 4) { const [r, g, , a] = last.data.subarray(p, p + 4); if (a === 255 && r > 2 * g) ball++; if (a > 40 && a < 250 && r < 20) shade++; if (a > 250 && g > 240) white++ }
  assert.ok(ball > 600 && shade > 150 && white > 100, `${ball} ${shade} ${white}`)
  // El fundido se lleva la opacidad
  const first = readImage(readFileSync(join(dir, files[0])))
  assert.ok(first.data.every((v, i) => (i & 3) !== 3 || v === 0))
})

test("lo que no puede ser transparente lo dice y cuenta con qué sí", async () => {
  ok(k.io({ action: "new", force: true }))
  ok(k.do({ ops: SCENE }))
  for (const file of ["a.mp4", undefined, "a.gif"]) await assert.rejects(k.render({ ...FILM, ...(file ? { file } : {}) }), (e: any) => /\.mov/.test(e.details.hint))
  await assert.rejects(k.render({ ...FILM, quality: "sketch", file: "a.mov" }), (e: any) => /preview/.test(e.details.hint))
})

test("los fotogramas sueltos, en EXR con su luz y sus pases, y se sigue por donde iba", { skip: gpu ? false : gpuUnavailableReason() }, async () => {
  ok(k.io({ action: "new", force: true }))
  ok(k.do({ ops: SCENE.filter((o) => o.op !== "title.add") }))
  const shot = { video: { from: 0, to: 0.2, fps: 10 }, width: 96, aspect: "4:3", quality: "preview", wait: 100, passes: ["vector", "depth"], file: "luz/*.exr" }, r = ok(await k.render(shot)), dir = join(k.root, "proyectos", "luz"), files = readdirSync(dir).filter((f) => f.endsWith(".exr")).sort()
  assert.deepEqual([r.status, files], ["done", ["00001.exr", "00002.exr", "00003.exr"]])
  const e = readEXR(readFileSync(join(dir, files[1]))), of = (n: string): ArrayLike<number> => e.channels.find((c) => c.name === `ViewLayer.${n}`)!.data
  assert.ok(of("Combined.R") && of("Depth.Z"))
  // La bola anda 0,15 m por fotograma hacia la derecha
  const mid = Math.max(...Array.from(of("Vector.Z") as Float32Array).map(Math.abs))
  assert.ok(mid > 1.5 && mid < 12, `${mid}`)
  rmSync(join(dir, files[2]))
  const again = ok(await k.render(shot))
  assert.equal(again.status, "done")
  assert.ok(existsSync(join(dir, files[2])))
  await assert.rejects(k.render({ ...shot, file: "a.mp4" }), (e: any) => /\*\.exr/.test(JSON.stringify(e.details)))
  await assert.rejects(k.render({ ...shot, file: "luz/*.webp" }), (e: any) => /EXR/.test(e.message))
})
