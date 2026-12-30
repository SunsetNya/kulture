// Lo que suena: archivos, ruidos hechos, pasos y golpes que salen de la animación, la voz casada con la boca, la mezcla y la pista del vídeo.

import { after, test } from "node:test"
import assert from "./asegura.ts"
import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Kulture } from "../src/engine.ts"
import { RATE, asADTS, encodeAAC } from "../src/sound/aac.ts"
import { CODES } from "../src/sound/tables.ts"
import { matched } from "../src/sound/align.ts"
import { eventsIn, stuffOf } from "../src/sound/events.ts"
import { KINDS, LASTING, STUFF, madeSound } from "../src/sound/make.ts"
import { loudness, mastered, mixed } from "../src/sound/mix.ts"
import { soundtrack } from "../src/sound/track.ts"
import { readWAV, resampled, writeWAV } from "../src/sound/wav.ts"
import { eyeAt } from "../src/core/eye.ts"
import { speechOf } from "../src/rig/speech.ts"
import { readMP4 } from "../src/video/mp4.ts"

const dir = mkdtempSync(join(tmpdir(), "kulture-")), ffmpeg = spawnSync("ffmpeg", ["-version"], { windowsHide: true }).status === 0, skip = ffmpeg ? false : "sin ffmpeg"
const engines: Kulture[] = []
const fresh = () => { const k = new Kulture(mkdtempSync(join(tmpdir(), "kulture-"))); engines.push(k); mkdirSync(join(k.root, "proyectos", "sonidos"), { recursive: true }); return k }
after(async () => { for (const k of engines) await k.close() })
const run = (k: Kulture, ...ops: object[]) => { const r = k.do({ ops } as any) as any; assert.ok(r.ok, JSON.stringify(r.error)); return r }
const fails = (k: Kulture, op: object, code: string, path?: string) => { const r = k.do({ ops: [op] } as any) as any; assert.equal(r.ok, false, `debería fallar: ${JSON.stringify(op)}`); assert.deepEqual([r.error.code, r.error.path], [code, path], r.error.message); return r.error }
const near = (a: number, b: number, eps: number, what = "") => assert.ok(Math.abs(a - b) <= eps, `${what}: ${a} ≠ ${b} (±${eps})`)
const sine = (hz: number, seconds: number, amp = 0.5, rate = RATE) => Float32Array.from({ length: Math.round(seconds * rate) }, (_, i) => amp * Math.sin((2 * Math.PI * hz * i) / rate))
const rms = (x: ArrayLike<number>, a = 0, b = x.length) => { let s = 0; for (let i = a; i < b; i++) s += x[i] ** 2; return Math.sqrt(s / (b - a)) }
/** Cuánto hay de un tono. */
const tone = (x: ArrayLike<number>, hz: number, rate = RATE) => { let c = 0, s = 0; for (let i = 0; i < x.length; i++) (c += x[i] * Math.cos((2 * Math.PI * hz * i) / rate)), (s += x[i] * Math.sin((2 * Math.PI * hz * i) / rate)); return (2 * Math.hypot(c, s)) / x.length }
const most = (x: Float32Array) => x.reduce((m, v) => Math.max(m, Math.abs(v)), 0)
const last = (x: Float32Array, over = 0.01) => { let n = x.length; while (n && Math.abs(x[n - 1]) < over) n--; return n / RATE }
const put = (k: Kulture, name: string, channels: Float32Array[], rate = RATE) => writeFileSync(join(k.root, "proyectos", "sonidos", name), writeWAV({ rate, channels }))
/** Una voz de mentira que dice ese texto a su manera: vocales fuertes, consonantes flojas y silbidos. `warp`: cuándo cae cada momento. */
function talking(text: string, warp: (t: number) => number, hiss = 0.1): Float32Array {
  const s = speechOf(text), out = new Float32Array(Math.round((warp(s.length) + 0.25) * RATE)), w = s.beats
  let seed = 1
  const noise = () => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return seed / 2 ** 31 - 1 }
  w.forEach((b, i) => {
    const inWord = s.words.some((x) => b.t > x.start && b.t < x.end)
    if (!inWord) return
    const at = warp(b.t), k = (warp(b.t + 1e-4) - warp(b.t - 1e-4)) / 2e-4, a = at - (k * (b.t - (w[i - 1]?.t ?? 0))) / 2, z = at + (k * ((w[i + 1]?.t ?? b.t + 0.1) - b.t)) / 2, open = b.mouth.open > 0.18 && !b.hiss
    for (let j = Math.round(a * RATE); j < z * RATE && j < out.length; j++) out[j] = b.hiss ? hiss * noise() : (b.mouth.shut ? 0.02 : open ? 0.4 : 0.06) * (Math.sin((2 * Math.PI * 140 * j) / RATE) + 0.5 * Math.sin((2 * Math.PI * 560 * j) / RATE))
  })
  return out
}

// ------------------------------------------------------------------ archivos y ruidos

test("un WAV se lee en cualquiera de sus formatos y vuelve igual; lo que no lo es, se dice", () => {
  const x = sine(440, 0.1), y = sine(660, 0.1), back = readWAV(writeWAV({ rate: 44100, channels: [x, y] }))!
  assert.deepEqual([back.rate, back.channels.length, back.channels[0].length], [44100, 2, x.length])
  for (let i = 0; i < x.length; i += 97) near(back.channels[1][i], y[i], 1e-4)
  /** El mismo sonido, escrito a mano con otros bits. */
  const as = (form: number, bits: number, put: (d: DataView, o: number, v: number) => void) => { const n = x.length, w = bits / 8, b = new Uint8Array(44 + n * w), d = new DataView(b.buffer); b.set(writeWAV({ rate: 48000, channels: [x] }).subarray(0, 44)); d.setUint16(20, form, true); d.setUint16(34, bits, true); d.setUint32(40, 0xffffffff, true); x.forEach((v, i) => put(d, 44 + i * w, v)); return readWAV(b)! }
  for (const a of [as(1, 8, (d, o, v) => d.setUint8(o, Math.round(v * 127 + 128))), as(1, 24, (d, o, v) => { const q = Math.round(v * 8388607); d.setUint8(o, q & 255), d.setUint8(o + 1, (q >> 8) & 255), d.setInt8(o + 2, q >> 16) }), as(3, 32, (d, o, v) => d.setFloat32(o, v, true)), as(1, 32, (d, o, v) => d.setInt32(o, Math.round(v * 2147483647), true))]) for (let i = 0; i < x.length; i += 97) near(a.channels[0][i], x[i], 0.01)
  assert.equal(readWAV(new Uint8Array(100)), null)
  // A otro ritmo suena igual, y los agudos que no caben no vuelven disfrazados de graves
  const slow = resampled(sine(1000, 0.5, 0.5, 22050), 22050 / RATE)
  assert.equal(slow.length, RATE / 2), near(tone(slow, 1000), 0.5, 0.01)
  near(rms(resampled(sine(15000, 0.3), RATE / 22050)), 0, 0.01, "15 kHz no cabe a 22 kHz")
})

test("cada ruido suena, cabe, se repite igual, y dice de qué es: el metal resuena, lo grande es grave", () => {
  for (const kind of Object.keys(KINDS)) {
    const a = madeSound({ kind, seconds: 0.6 }), peak = most(a)
    assert.ok(peak > 0.2 && peak <= 0.96 && a.every(Number.isFinite), `${kind}: pico ${peak}`)
    assert.deepEqual(madeSound({ kind, seconds: 0.6 }), a, kind)
    if (LASTING.has(kind)) near(a.length / RATE, 0.6, 1e-3, kind)
  }
  const hit = (stuff: string, size = 0.1) => madeSound({ kind: "hit", stuff, size })
  assert.ok(last(hit("metal")) > 5 * last(hit("wood")) && last(hit("glass")) > 2 * last(hit("wood")), "el metal y el vidrio resuenan")
  /** Cuántas veces cruza el cero, pasado el golpe: lo agudo que es. */
  const pitch = (x: Float32Array) => { let n = 0; for (let i = 1500; i < 6000; i++) if (x[i] > 0 !== x[i - 1] > 0) n++; return n }
  assert.ok(pitch(hit("metal", 0.03)) > 3 * pitch(hit("metal", 0.6)), "lo grande suena grave")
  assert.notDeepEqual(madeSound({ kind: "step", stuff: "wood", seed: 1 }), madeSound({ kind: "step", stuff: "wood", seed: 2 }), "dos pasos no son iguales")
  assert.equal(new Set(Object.keys(STUFF).map((s) => rms(madeSound({ kind: "step", stuff: s })).toFixed(5))).size, Object.keys(STUFF).length)
  near(tone(madeSound({ kind: "beep", pitch: 1200 }), 1200), 0.6, 0.15)
})

// ------------------------------------------------------------------ la mezcla

test("la mezcla pone cada cosa a su hora, por su lado y a su distancia; se funde, se repite y no se pasa", () => {
  const x = sine(500, 0.2), [L, R] = mixed([{ sound: [x], hits: [[1, 0], [1.5, -6]], gain: 0 }], 2)
  near(rms(L, 0, 0.99 * RATE), 0, 1e-6), near(rms(L, 1.02 * RATE, 1.18 * RATE), 0.3536, 0.005), near(rms(R, 1.52 * RATE, 1.68 * RATE), 0.3536 / 2, 0.005, "−6 dB, la mitad")
  const side = (s: number, d = 1) => mixed([{ sound: [x], hits: [[0, 0]], gain: 0, heard: () => ({ near: d, side: s }) }], 0.2).map((c) => rms(c))
  const [l, r] = side(-0.8), mid = side(0)
  assert.ok(l > 5 * r, `por la izquierda: ${l} y ${r}`), near(mid[0], mid[1], 1e-6), near(side(0, 0.25)[0], mid[0] / 4, 1e-4), near(l ** 2 + r ** 2, 2 * mid[0] ** 2, 1e-3, "de lado, igual de fuerte")
  const loop = mixed([{ sound: [x], hits: [[0, 0]], gain: 0, loop: true, long: 1, fade: 0.4, leave: 0.2 }], 2)[0]
  assert.ok(rms(loop, 0.5 * RATE, 0.7 * RATE) > 0.34 && rms(loop, 0, 0.1 * RATE) < 0.08 && rms(loop, 0.95 * RATE, RATE) < 0.08), near(rms(loop, 1.01 * RATE, 2 * RATE), 0, 1e-6, "y acaba")
  const room = mixed([{ sound: [x], hits: [[0, 0]], gain: 0, heard: () => ({ near: 1, side: 0 }) }], 1, 0.8)[0], dry = mixed([{ sound: [x], hits: [[0, 0]], gain: 0 }], 1, 0.8)[0]
  assert.ok(rms(room, 0.3 * RATE, 0.5 * RATE) > 1e-3 && rms(dry, 0.3 * RATE, 0.5 * RATE) === 0, "con sala queda el eco; la música no la lleva")
  // Un tono de 997 Hz a tope en los dos canales son 0 LUFS (así se calibra la norma); el silencio no cuenta
  near(loudness([sine(997, 2, 0.1), sine(997, 2, 0.1)]).lufs, -20, 0.15)
  const gap = new Float32Array(6 * RATE); gap.set(sine(997, 2, 0.1)); near(loudness([gap, gap]).lufs, -20, 0.9, "con cuatro segundos callados detrás")
  const steps = new Float32Array(14 * RATE); steps.set(sine(997, 2, 0.1)), steps.set(sine(997, 2, 0.021), 2 * RATE); near(loudness([steps, steps]).lufs, -20, 0.8, "ni lo mucho más flojo, por mucho silencio que haya")
  const loud: [Float32Array, Float32Array] = [sine(300, 1, 0.02), sine(300, 1, 0.02)]; for (const c of loud) for (let i = 0; i < 200; i++) c[24000 + i] = 0.9
  const m = mastered(loud, -16), top = most(loud[0])
  assert.ok(top <= 0.8914 && m.held < -3, `el pico, sujeto: ${top}, ${m.held} dB`), near(rms(loud[0], 0, 9600), (0.02 / Math.SQRT2) * 10 ** (m.gain / 20), 1e-3, "y lejos del pico, solo subido")
})

// ------------------------------------------------------------------ comprimirlo

test("AAC: los códigos no se confunden entre ellos, y un decodificador ajeno saca lo que entró", { skip }, () => {
  for (const { code, bits } of CODES) near(bits.reduce((s, b) => s + 2 ** -b, 0), 1, 1e-12, "un juego completo"), assert.equal(code.length, bits.length)
  let seed = 7
  const noise = () => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return seed / 2 ** 31 - 1 }, n = RATE
  const chord = Float32Array.from({ length: n }, (_, i) => [262, 330, 1046, 5200].reduce((s, f, k) => s + 0.16 * Math.sin((2 * Math.PI * f * i) / RATE + k), 0)), hits = Float32Array.from({ length: n }, (_, i) => 0.9 * Math.exp(-((i % 12000) / RATE) * 40) * Math.sin((2 * Math.PI * 190 * (i % 12000)) / RATE))
  const cases: [string, Float32Array[], number, number][] = [["acorde", [chord], 20, 90], ["acorde de lado", [chord, chord.map((v) => 0.3 * v)], 20, 130], ["golpes", [hits, hits], 20, 60], ["ruido a tope", [Float32Array.from({ length: n }, () => 0.95 * noise()), Float32Array.from({ length: n }, () => 0.95 * noise())], 4, 600], ["silencio", [new Float32Array(n), new Float32Array(n)], -1, 8]]
  for (const [name, x, snr, most] of cases) {
    const frames = encodeAAC(x), file = join(dir, "a.aac"), raw = join(dir, "a.raw")
    writeFileSync(file, asADTS(frames, x.length))
    const r = spawnSync("ffmpeg", ["-v", "warning", "-y", "-i", file, "-f", "f32le", raw], { windowsHide: true })
    assert.equal(r.status, 0, String(r.stderr)), assert.doesNotMatch(String(r.stderr), /error|invalid|corrupt|overread|exceed/i, name)
    const b = readFileSync(raw), y = new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.length)), c = x.length
    let s = 0, e = 0
    for (let i = 2048; i < n - 2048; i++) for (let k = 0; k < c; k++) (s += x[k][i] ** 2), (e += (x[k][i] - y[(i + 1024) * c + k]) ** 2)
    if (snr > 0) assert.ok(10 * Math.log10(s / e) > snr, `${name}: ${10 * Math.log10(s / e)} dB`)
    else assert.equal(e, 0)
    const kbps = (frames.reduce((t, f) => t + f.length, 0) * 8) / 1000
    assert.ok(kbps < most, `${name}: ${kbps} kb/s`), assert.ok(frames.every((f) => f.length * 8 <= 6144 * c), "ningún trozo se pasa")
  }
})

// ------------------------------------------------------------------ la voz y la boca

test("una voz grabada se casa con su texto aunque corra, se pare o arrastre las palabras", () => {
  const text = "Hola, soy Marisa. Esta mesa pesa muchísimo.", plain = speechOf(text)
  const ways: [string, (t: number) => number][] = [["despacio y con un silencio delante", (t) => 0.3 + 1.6 * t], ["deprisa", (t) => 0.75 * t], ["empieza lenta y acaba corriendo", (t) => 0.2 + 1.7 * t - 0.16 * t * t], ["se para a medias", (t) => (t > plain.words[4].start - 0.01 ? t + 0.9 : t)]]
  for (const [name, warp] of ways) {
    const m = matched(plain, talking(text, warp)), err = m.words.map((w, i) => Math.abs(w.start - warp(plain.words[i].start + (i ? 0 : 0.08)))), mid = [...err].sort((a, b) => a - b)[err.length >> 1]
    assert.ok(mid < 0.05 && Math.max(...err) < 0.17, `${name}: ${err.map((e) => Math.round(e * 1000))} ms`)
    m.beats.forEach((b, i) => assert.ok(!i || b.t > m.beats[i - 1].t, "en orden")), assert.ok(m.off < 0.25, `${name}: ${m.off}`)
  }
  // Con las eses tan fuertes como las vocales, lo único que las distingue es que silban
  const hissed = "Ese oso se asusta, y ese asa se asea", calm = speechOf(hissed), way = (t: number) => 0.2 + 0.8 * t + 0.14 * t * t, off = matched(calm, talking(hissed, way, 0.75)).words.map((w, i) => Math.abs(w.start - way(calm.words[i].start + (i ? 0 : 0.08))))
  assert.ok(off.reduce((a, b) => a + b, 0) / off.length < 0.045, `con eses fuertes: ${off.map((e) => Math.round(e * 1000))} ms`)
  assert.ok(matched(speechOf("No"), talking(text, (t) => t)).off > matched(plain, talking(text, (t) => t)).off, "otro texto casa peor")
})

const HEAD = [{ op: "clay.create", name: "cabeza", resolution: 40, blend: 0.02, mirror: "x", parts: [{ name: "craneo", shape: "ellipsoid", at: [0, 0, 1.68], radii: [0.078, 0.092, 0.095] }, { name: "cara", shape: "ellipsoid", at: [0, -0.026, 1.61], radii: [0.06, 0.066, 0.08] }] }, { op: "clay.bake", target: "cabeza" }, ...[1, -1].map((s) => ({ op: "mesh.sphere", name: `ojo ${s}`, radius: 0.015, at: [0.031 * s, -0.077, 1.665], segments: 16, rings: 10 })), { op: "rig.face", target: "cabeza" }]

test("anim.say con voz: la boca va con lo que se oye, la voz sale de la cabeza y se va con su frase", () => {
  const k = fresh(), text = "Mamá, dame pan.", warp = (t: number) => 0.4 + 1.5 * t, plain = speechOf(text)
  put(k, "voz.wav", [talking(text, warp)]), put(k, "otra.wav", [sine(300, 1)])
  const r = run(k, ...HEAD, { op: "anim.say", target: "cabeza", text, voice: "sonidos/voz.wav", start: 2 }).results.at(-1)
  r.words.forEach((w: any, i: number) => near(w.start, 2 + warp(plain.words[i].start + (i ? 0 : 0.08)), 0.12, w.text))
  const [s] = k.doc.state.scene.sounds
  assert.deepEqual([s.file!.path, s.times, s.at, s.says], ["sonidos/voz.wav", [2], r.id, "dice"])
  assert.match(run(k, { op: "anim.say", target: "cabeza", text: "Otorrinolaringólogo, paralelepípedo, supercalifragilístico", voice: "sonidos/otra.wav", name: "mal" }).warnings.join(), /no casa/)
  assert.match(fails(k, { op: "anim.say", target: "cabeza", text, voice: "sonidos/nada.wav" }, "not_found", "voice").hint, /proyectos/)
  fails(k, { op: "anim.say", target: "cabeza", text, voice: "sonidos/voz.wav", rate: 2 }, "bad_params", "rate")
  assert.match(run(k, { op: "sound.update", id: s.id, start: 5 }).warnings.join(), /pero no la boca/)
  assert.match(JSON.stringify((k.ask({ what: "sound" }) as any).warnings ?? []), /hablan a la vez|no suena|^\[\]$/)
  run(k, { op: "anim.say", target: "cabeza", text, name: "mal" })
  assert.equal(k.doc.state.scene.sounds.length, 1, "dicha otra vez sin voz, se calla")
  run(k, { op: "object.set", target: r.id, name: "ana" }), assert.equal(k.doc.state.scene.sounds[0].at, "ana")
  run(k, { op: "object.delete", target: "ana" }), assert.equal(k.doc.state.scene.sounds.length, 0, "y sin ella no hay voz")
})

// ------------------------------------------------------------------ lo que suena solo

test("los golpes salen de la caída: a la hora que dice la gravedad, cada vez más flojos y según el material", () => {
  const k = fresh()
  run(k, { op: "material.create", name: "acero", preset: "steel" }, { op: "mesh.box", name: "suelo", size: [6, 6, 0.1], at: [0, 0, -0.05] }, { op: "mesh.sphere", name: "bola", radius: 0.05, at: [0, 0, 1], material: "acero" }, { op: "object.drop", target: "bola", record: true, start: 1, bounce: 0.6 })
  const f = run(k, { op: "sound.foley" }).results[0], all = eventsIn(k.doc.state, 0, 4, { steps: true, hits: true, of: null })
  near(all[0].t, 1 + Math.sqrt((2 * 0.95) / 9.81), 0.03, "cae 95 cm"), assert.ok(all.length >= 2 && all.length < 9, `${all.length} golpes`)
  all.forEach((e, i) => assert.ok(e.stuff === "metal" && e.of === "bola" && (!i || e.gain < all[i - 1].gain + 0.5), JSON.stringify(e)))
  assert.deepEqual([f.steps, f.hits], [0, all.length])
  // Un movimiento suave no choca con nada; una puerta que se cierra de golpe, sí. Y lo que se mira de uno solo es de ese
  run(k, { op: "mesh.box", name: "puerta", size: [0.8, 0.04, 2], at: [-1, 0, 1] }, { op: "anim.tween", target: "puerta", turn: 90, pivot: [-1.4, 0, 1], start: 0, end: 0.6, ease: "in" }, { op: "mesh.box", name: "caja", at: [2, 0, 0.5] }, { op: "anim.tween", target: "caja", move: [0, 2, 0], start: 0, end: 1.5 }, { op: "mesh.box", name: "bala", at: [4, 0, 0.5] }, { op: "anim.tween", target: "bala", move: [0, 1, 0], start: 0, end: 0.3 })
  assert.deepEqual(eventsIn(k.doc.state, 0, 0.9, { steps: true, hits: true, of: null }).map((e) => [e.of, Math.round(e.t * 10)]), [["puerta", 6]])
  assert.equal(eventsIn(k.doc.state, 0, 4, { steps: true, hits: true, of: ["puerta"] }).length, 1)
  assert.deepEqual([{ name: "Roble viejo" }, { name: "x", metallic: 1 }, { name: "x", metallic: 0, transmission: 1 }, { name: "Alfombra" }, { name: "x", preset: "marble" }].map((m) => stuffOf({ roughness: 0.5, ...m } as any)), ["wood", "metal", "glass", "cloth", "stone"])
})

test("los pasos salen de andar: uno por pisada, según el suelo, y cambian si cambia la animación", () => {
  const k = fresh(), side = (s: number, x: string) => [{ name: `muslo.${x}`, parent: "cadera", head: [0.1 * s, 0, 0.9], tail: [0.1 * s, -0.01, 0.5] }, { name: `pierna.${x}`, parent: `muslo.${x}`, head: [0.1 * s, -0.01, 0.5], tail: [0.1 * s, 0.02, 0.09] }, { name: `pie.${x}`, parent: `pierna.${x}`, head: [0.1 * s, 0.02, 0.09], tail: [0.1 * s, -0.14, 0.02] }]
  run(k, { op: "rig.create", name: "luis", bones: [{ name: "cadera", parent: null, head: [0, 0, 0.9], tail: [0, 0, 1.1] }, { name: "tronco", parent: "cadera", head: [0, 0, 1.1], tail: [0, 0, 1.45] }, { name: "cabeza", parent: "tronco", head: [0, 0, 1.45], tail: [0, 0, 1.75] }, ...side(1, "l"), ...side(-1, "r")] }, { op: "material.create", name: "marmol" }, { op: "mesh.box", name: "losa", size: [4, 4, 0.1], at: [0, -4, -0.05], material: "marmol" })
  const w = run(k, { op: "anim.walk", target: "luis", to: [0, -5, 0] }).results[0], f = run(k, { op: "sound.foley", stuff: "grass" }).results[0]
  near(f.steps, w.steps, 1.01, "un ruido por paso"), assert.equal(f.hits, 0)
  const all = eventsIn(k.doc.state, 0, 9, { steps: true, hits: true, of: null, stuff: "grass" }), gaps = all.slice(2, -1).map((e, i) => e.t - all[i + 1].t)
  assert.ok(Math.max(...gaps) - Math.min(...gaps) < 0.08, `a compás: ${gaps}`)
  assert.ok(all.filter((e) => e.at[1] > -1.8).every((e) => e.stuff === "grass") && all.filter((e) => e.at[1] < -2.2).every((e) => e.stuff === "stone") && all.some((e) => e.stuff === "stone"), "la hierba y luego la losa")
  const before = (k.ask({ what: "sound" }) as any).sounds[0].count
  run(k, { op: "anim.walk", target: "luis", to: [3, -5, 0] })
  assert.ok((k.ask({ what: "sound" }) as any).sounds[0].count > before + 2, "anda más y suena más, sin tocar el sonido")
})

// ------------------------------------------------------------------ las órdenes

test("las órdenes de sonido: se pone, se cambia, se quita, y lo que no puede ser se explica", async () => {
  const k = fresh()
  put(k, "musica.wav", [sine(220, 2, 0.3, 44100)], 44100)
  run(k, { op: "mesh.box", name: "copa", size: [0.1, 0.1, 0.1] }, { op: "sound.add", file: "sonidos/musica.wav", gain: -12, loop: true, leave: 1 }, { op: "sound.add", make: "hit", stuff: "glass", at: "copa", times: [2, 1], name: "Chin chin" }, { op: "sound.add", make: "rain" }, { op: "sound.add", make: "rain" })
  const s = () => k.doc.state.scene.sounds
  assert.deepEqual(s().map((x) => x.id), ["musica", "chin-chin", "rain", "rain-2"]), near(s()[0].file!.seconds, 2, 1e-3), assert.deepEqual(s()[1].times, [1, 2])
  run(k, { op: "sound.update", id: "chin-chin", start: 3, gain: -3, size: 0.05 }), assert.deepEqual([s()[1].times, s()[1].gain, s()[1].make], [[3, 4], -3, { kind: "hit", stuff: "glass", size: 0.05 }])
  run(k, { op: "object.delete", target: "copa" }), assert.equal(s()[1].at, null, "sigue sonando, sin sitio")
  run(k, { op: "sound.add", make: "wind", name: "rain" }), assert.deepEqual([s().length, s()[2].make!.kind], [4, "wind"], "con el mismo nombre, lo cambia")
  assert.deepEqual(run(k, { op: "sound.delete", id: ["rain", "rain-2"] }).results[0].left, ["musica", "chin-chin"])
  fails(k, { op: "sound.add" }, "bad_params", "file"), fails(k, { op: "sound.add", make: "hit", file: "sonidos/musica.wav" }, "bad_params", "make"), fails(k, { op: "sound.add", file: "sonidos/musica.wav", size: 1 }, "bad_params", "size"), fails(k, { op: "sound.add", file: "sonidos/musica.wav", from: 5 }, "bad_params", "from")
  fails(k, { op: "sound.add", make: "hit", loop: true }, "bad_params", "loop"), fails(k, { op: "sound.add", make: "hit", start: 1, times: [1] }, "bad_params", "times"), fails(k, { op: "sound.foley", steps: false, hits: false }, "bad_params", "steps"), fails(k, { op: "sound.mix" }, "bad_params", "volume"), fails(k, { op: "sound.mix", loudness: 3 }, "bad_params", "loudness")
  assert.match(fails(k, { op: "sound.update", id: "musika", gain: 1 }, "not_found", "id").hint, /musica/), assert.match(fails(k, { op: "sound.add", file: "../../secreto.wav" }, "not_found", "file").hint, /proyectos/)
  assert.match(run(k, { op: "sound.foley" }).warnings.join(), /nadie pisa/), fails(k, { op: "sound.update", id: "ruidos", start: 2 }, "bad_params", "start")
  writeFileSync(join(k.root, "proyectos", "sonidos", "roto.mp3"), "esto no es un mp3"), fails(k, { op: "sound.add", file: "sonidos/roto.mp3" }, "bad_params", "file")
  // Preguntar qué suena, sacar solo el sonido, y guardar y abrir
  const q = k.ask({ what: "sound", to: 8 }) as any
  assert.deepEqual(q.sounds.map((x: any) => x.id), ["musica", "chin-chin", "ruidos"]), near(q.loudness, -16, 0.6), assert.equal(q.sounds[0].to, 8)
  const w = (await k.io({ action: "export", format: "wav", file: "solo" } as any)) as any, a = readWAV(readFileSync(w.file))!
  assert.deepEqual([a.rate, a.channels.length], [RATE, 2]), assert.ok(rms(a.channels[0]) > 0.01)
  await k.io({ action: "save", file: "suena" } as any)
  const was = JSON.stringify(s()); run(k, { op: "sound.delete", id: "*" }), assert.equal(s().length, 0)
  await k.io({ action: "open", file: "suena", force: true } as any), assert.equal(JSON.stringify(s()), was)
  assert.match((k.ask({ what: "sound" }) as any).note ?? "", /^$/)
})

test("se oye desde la cámara: lejos, más flojo; a la derecha, por la derecha; lo que no se oye, se avisa", () => {
  const k = fresh()
  run(k, { op: "sound.add", make: "hum", at: [3, 0, 1], name: "motor" }, { op: "sound.mix", loudness: null, room: 0 })
  const from = (eye: [number, number, number], aim: [number, number, number]) => soundtrack(k.doc.state, { from: 0, to: 1, eye: () => eyeAt(eye, aim, 50, 1) })!.channels.map((c) => rms(c, 24000))
  const right = from([0, -1, 1], [0, 5, 1]), left = from([0, 1, 1], [0, -5, 1]), close = from([3, -1, 1], [3, 5, 1]), far = from([3, -20, 1], [3, 5, 1])
  assert.ok(right[1] > 2 * right[0] && left[0] > 2 * left[1], `${right} ${left}`), assert.ok(close[0] > 3 * far[0], `${close[0]} y ${far[0]}`)
  run(k, { op: "sound.add", make: "click", start: 30 }, { op: "sound.add", make: "hum", gain: -50, name: "flojo" })
  const q = k.ask({ what: "sound", from: 0, to: 2 }) as any
  assert.match(q.warnings.join(" "), /"click" no se oye/), assert.match(q.warnings.join(" "), /"flojo" casi no/)
  assert.deepEqual((() => { run(k, { op: "sound.delete", id: "*" }, { op: "sound.add", make: "beep", start: 3 }); return (k.ask({ what: "sound", from: 0, to: 4 }) as any).silent })(), [[0, 3]])
})

// ------------------------------------------------------------------ el vídeo

test("el vídeo lleva su sonido, casado al fotograma; se le cambia sin volver a calcular la imagen, y va mudo si se pide", async () => {
  const k = fresh()
  run(k, { op: "mesh.box", name: "caja" }, { op: "anim.tween", target: "caja", move: [0, 0, 1], start: 0, end: 2 }, { op: "sound.add", make: "beep", pitch: 1000, start: 1.5, duration: 0.2 })
  const film = (video: object, more: object = {}) => k.render({ video: { from: 0, to: 2, fps: 12, ...video }, quality: "sketch", width: 96, file: "renders/v", wait: 60, ...more } as any) as any, r = await film({})
  assert.equal(r.status, "done", JSON.stringify(r.info)), assert.deepEqual(r.info.sound.sounds, ["beep"]), assert.ok(r.info.sound.silent.length)
  const file = r.file as string, b = readFileSync(file), t = readMP4(b)!, text = b.toString("latin1")
  assert.deepEqual([t.frames.length, t.fps, t.width], [r.info.video.frames.of, [12, 1], 96]), assert.ok(text.includes("mp4a") && text.includes("soun") && t.cover)
  assert.ok(t.frames[0].key && t.frames.every((f) => f.data.length > 4))
  if (ffmpeg) {
    const raw = join(dir, "v.raw"), p = spawnSync("ffmpeg", ["-v", "error", "-y", "-i", file, "-f", "f32le", "-ac", "1", raw], { windowsHide: true }), y = readFileSync(raw), x = new Float32Array(y.buffer.slice(y.byteOffset, y.byteOffset + y.length))
    assert.equal(String(p.stderr), "")
    const first = x.findIndex((v) => Math.abs(v) > 0.05) / RATE
    near(first, 1.5, 0.012, "el pitido, a su hora"), near(tone(x.subarray(1.52 * RATE, 1.68 * RATE), 1000) > 0.1 ? 1 : 0, 1, 0)
    near(x.length / RATE, (t.frames.length * 1) / 12, 0.03, "dura lo que la imagen")
    const n = spawnSync("ffmpeg", ["-v", "error", "-i", file, "-map", "0:v:0", "-f", "null", "-"], { windowsHide: true }); assert.equal(String(n.stderr), "")
  }
  // Otro sonido, los mismos fotogramas
  run(k, { op: "sound.update", id: "beep", start: 0.5 })
  const again = await film({ sound: "renders/v.mp4" }), c = readMP4(readFileSync(file))!
  assert.equal(again.ok, true), assert.ok(c.frames.every((f, i) => Buffer.compare(f.data, t.frames[i].data) === 0 && f.key === t.frames[i].key)), assert.notEqual(Buffer.compare(readFileSync(file), b), 0)
  await assert.rejects(async () => film({ sound: "renders/v.mp4", to: 1 }), /fotogramas/), await assert.rejects(async () => film({ sound: "renders/nada" }), /No existe/), await assert.rejects(async () => film({ sound: 3 }), /sound/)
  const mute = await film({ sound: false }, { file: "renders/mudo" })
  assert.ok(!readFileSync(mute.file).toString("latin1").includes("mp4a") && !mute.info.sound && existsSync(mute.file))
})

test("un archivo de solo sonido dura hasta que acaba de sonar, aunque en la escena no se mueva nada", async () => {
  const k = fresh()
  run(k, { op: "sound.add", make: "chime", start: 2 }, { op: "sound.add", make: "water", start: 0, duration: 4 })
  const w = (await k.io({ action: "export", format: "wav", file: "largo" } as any)) as any
  assert.ok(w.seconds > 3.9, `dura ${w.seconds}`)
})
