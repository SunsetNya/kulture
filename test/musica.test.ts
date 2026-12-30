// La música escrita con notas: que se lea bien, que cada instrumento afine y se apague como el de verdad, que caiga a compás; los ruidos de
// primer plano, el tiempo que se frena, lo que se aparta y el altavoz de la tele. Nadie lo oye: se mide.

import { after, test } from "node:test"
import assert from "./asegura.ts"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Kulture } from "../src/engine.ts"
import { RATE } from "../src/sound/aac.ts"
import { lasting, paceOf } from "../src/sound/bend.ts"
import { CLOSE } from "../src/sound/close.ts"
import { between, bent, crew, dice, hall, plucked, ring, secs } from "../src/sound/dsp.ts"
import { LASTING, madeSound, madeSounds } from "../src/sound/make.ts"
import { loudness, mixed } from "../src/sound/mix.ts"
import { looped, playScore } from "../src/sound/music.ts"
import { type Part, type Score, clockOf, herz, readScore } from "../src/sound/score.ts"
import { THROUGH, heardThrough } from "../src/sound/through.ts"
import { soundtrack } from "../src/sound/track.ts"
import { type Note, VOICES } from "../src/sound/voices.ts"

const engines: Kulture[] = []
const fresh = () => { const k = new Kulture(mkdtempSync(join(tmpdir(), "kulture-"))); engines.push(k); return k }
after(async () => { for (const k of engines) await k.close() })
const run = (k: Kulture, ...ops: object[]) => { const r = k.do({ ops } as any) as any; assert.ok(r.ok, JSON.stringify(r.error)); return r }
const fails = (k: Kulture, op: object, path?: string, code = "bad_params") => { const r = k.do({ ops: [op] } as any) as any; assert.equal(r.ok, false, `debería fallar: ${JSON.stringify(op).slice(0, 200)}`); assert.deepEqual([r.error.code, r.error.path], [code, path], r.error.message); return r.error }
const near = (a: number, b: number, eps: number, what = "") => assert.ok(Math.abs(a - b) <= eps, `${what}: ${a} ≠ ${b} (±${eps})`)
const rms = (x: ArrayLike<number>, a = 0, b = x.length) => { let s = 0; for (let i = Math.round(a); i < b; i++) s += (x[i] ?? 0) ** 2; return Math.sqrt(s / Math.max(1, b - a)) }
const db = (v: number) => 20 * Math.log10(Math.max(1e-9, v))
/** Cuánto hay de un tono en un trozo. */
const tone = (x: ArrayLike<number>, hz: number, from = 0, to = x.length) => {
  // Girando en vez de calcular cada seno: se pide miles de veces
  const a = Math.round(from), n = Math.round(to) - a, w = (2 * Math.PI * hz) / RATE, h = (2 * Math.PI) / n, wc = Math.cos(w), ws = Math.sin(w), hc = Math.cos(h), hs = Math.sin(h)
  let c = 0, s = 0, p = 1, q = 0, u = 1, v = 0
  for (let i = 0; i < n; i++) { const y = (x[a + i] ?? 0) * (0.5 - 0.5 * u); c += y * p; s += y * q; const t = p * wc - q * ws; q = p * ws + q * wc; p = t; const g = u * hc - v * hs; v = u * hs + v * hc; u = g }
  return (4 * Math.hypot(c, s)) / n
}
/** Cuántos cientos de semitono se va de `hz`: donde más suenan él y sus armónicos. */
const cents = (x: ArrayLike<number>, hz: number, from: number, to: number, reach = 60) => { let best = 0, top = -1; for (let c = -reach; c <= reach; c += 2) { const f = hz * 2 ** (c / 1200), v = tone(x, f, from, to) + 0.7 * tone(x, 2 * f, from, to) + 0.5 * tone(x, 3 * f, from, to); if (v > top) (top = v), (best = c) } return best }
/** Dónde está el peso de lo que suena: cruces por cero, en hercios. */
const bright = (x: ArrayLike<number>, a = 0, b = x.length) => { let n = 0; for (let i = Math.round(a) + 1; i < b; i++) if (x[i] > 0 !== x[i - 1] > 0) n++; return (n * RATE) / 2 / (b - a) }
const first = (x: ArrayLike<number>, over: number) => { let i = 0; while (i < x.length && Math.abs(x[i]) < over) i++; return i / RATE }
const score = (parts: Part[], more: Partial<Score> = {}): Score => ({ tempo: 120, meter: "4/4", human: 0, room: 0, parts, ...more })
const marks = (notes: string, more: Partial<Part> = {}, s: Partial<Score> = {}) => readScore(score([{ play: "piano", notes, ...more }], s)).parts[0].marks
const sine = (hz: number, seconds: number, amp = 0.3) => Float32Array.from({ length: secs(seconds) }, (_, i) => amp * Math.sin((2 * Math.PI * hz * i) / RATE))

// ------------------------------------------------------------------ la partitura

test("una partitura se lee: notas, acordes, duraciones, repeticiones, fuerza y adornos", () => {
  const m = marks("d4 f#3:2 - bb2:1/2 _ [c4 e4 g4]:4")
  assert.deepEqual(m.map((x) => [x.at, x.beats, x.keys]), [[0, 1, [62]], [1, 2, [54]], [4, 1.5, [46]], [5.5, 4, [60, 64, 67]]])
  assert.deepEqual(marks("Dm Bb@2 A7@3 C/E d3+a3").map((x) => x.keys), [[50, 53, 57], [46, 50, 53], [57, 61, 64, 67], [40, 48, 52, 55].filter((k) => (k - 40) % 12 || k === 40), [50, 57]])
  assert.deepEqual(marks("(c4 (d4 e4)x2)x2 g4").map((x) => x.keys[0]), [60, 62, 64, 62, 64, 60, 62, 64, 62, 64, 67])
  const q = marks("p c4 c4! f c4' c4~ c4^ p < c4 c4 c4 c4 ff c4")
  assert.ok(q[1].v0 > q[0].v0 && q[2].short && q[3].shake && q[4].slide)
  const up = q.slice(5, 9).map((x) => x.v0); assert.ok(up.every((v, i) => !i || v > up[i - 1]) && up[0] === q[0].v0 && q[8].v1 === q[9].v0, `crece hasta donde se dice: ${up}`)
  assert.deepEqual(marks("d4..d5:1", {}, { scale: "d minor pentatonic" }).map((x) => x.keys[0]), [62, 65, 67, 69, 72, 74]), assert.deepEqual(marks("d5..d4:1", {}, { scale: "d hirajoshi" }).map((x) => x.keys[0]), [74, 70, 69, 65, 64, 62])
  assert.deepEqual(marks("c4 | d4", { bar: 3, step: 4, transpose: 2 }).map((x) => [x.at, x.keys[0]]), [[8, 62], [12, 64]])
  // El reloj: a 120, medio segundo por negra; y un cambio de tempo poco a poco pasa por en medio
  near(clockOf({ tempo: 120, meter: "4/4" })(7), 3.5, 1e-9)
  const c = clockOf({ tempo: [{ bar: 1, bpm: 60 }, { bar: 2, bpm: 120, ramp: true }], meter: "4/4" })
  near(c(4), 4 * Math.LN2, 1e-9, "de 60 a 120 en un compás"), near(c(8) - c(4), 2, 1e-9), near(c(2), (60 / 15) * Math.log(90 / 60), 1e-9)
})

test("lo que no cuadra en una partitura se dice: qué compás, qué palabra y cómo se escribe", () => {
  const k = fresh(), bad = (notes: string, more: object = {}, path = "parts[0].notes") => fails(k, { op: "sound.music", parts: [{ play: "piano", notes, ...more }] }, path)
  assert.match(bad("c4 d4 e4 f4 | c4 d4 e4 |").message, /compás 2 .* suma 3 .* caben 4/), assert.match(bad("c4 h4").message, /"h4"/), assert.match(bad("c4 d").hint, /d4/), assert.match(bad("(c4 d4").message, /cerrar/), assert.match(bad("c4 )x2").message, /de más/)
  assert.match(bad("x x").message, /percusión/), bad("- - -"), bad("_ c4"), bad("c4:0")
  assert.match(fails(k, { op: "sound.music", parts: [{ play: "violin", notes: "c4" }] }, "parts[0].play").hint, /strings/)
  fails(k, { op: "sound.music", parts: [{ play: "piano", notes: "c4" }], meter: "4x4" }, "meter"), fails(k, { op: "sound.music", parts: [{ play: "piano", notes: "c4" }], tempo: "allegro" }, "tempo"), fails(k, { op: "sound.music", parts: [{ play: "harp", notes: "c4..c5" }], scale: "d raro" }, "scale")
  bad("c4", { sing: "ah" }, "parts[0].sing"), fails(k, { op: "sound.music", parts: [{ play: "guzheng", notes: "d4", ring: true }] }, "parts[0].ring")
  const w = run(k, { op: "sound.music", parts: [{ play: "flute", notes: "d3 A7" }] }).warnings.join(" ")
  assert.match(w, /flute da de g3 a c7: d3/), assert.match(w, /A7@3/)
})

// ------------------------------------------------------------------ los instrumentos

test("cada instrumento suena, se repite igual, afina en todo su registro y no pierde un lado", () => {
  for (const [name, v] of Object.entries(VOICES)) {
    const [a, b] = v.range ?? [0, 0], keys = v.range ? [a + 2, Math.round((a + b) / 2), b - 3] : [-1]
    for (const key of keys) {
      const hz = key < 0 ? v.hz! : herz(key), n: Note = { hz, long: 0.7, v0: 0.75, v1: 0.75 }, s = v.play(n, dice(4)), what = `${name} ${key}`
      assert.ok(s.every((x) => x.every(Number.isFinite)) && rms(s[0]) > 1e-4, what)
      if (key === keys[0]) assert.deepEqual(v.play(n, dice(4))[0].slice(0, 9000), s[0].slice(0, 9000), `${what}: siempre igual`)
      const d = db(rms(s[0])) - db(rms(s[1])); assert.ok(Math.abs(d) < 4.5, `${what}: un lado ${d} dB por encima`)
      assert.ok(Math.abs(s[0].at(-1)!) < 2e-3 && Math.abs(s[1].at(-1)!) < 2e-3, `${what}: acaba sin chasquido`)
      // Lo que tiembla se mide en ciclos enteros; una campana y un piano estiran un poco los agudos, como los de verdad
      if (key >= 0 && v.hz === undefined) { const c = cents(s[0], hz, 0.06 * RATE, Math.min(s[0].length, 0.62 * RATE)); assert.ok(Math.abs(c) <= (name === "erhu" ? 36 : name === "choir" || name === "piano" ? 20 : 14), `${what}: ${c} cientos`) }
    }
  }
})

test("cada familia se comporta como la de verdad: lo pulsado se apaga, lo grave dura más, lo fuerte brilla, el arco se mantiene", () => {
  const play = (name: string, key: number, v = 0.61, more: Partial<Note> = {}, both = false) => { const s = VOICES[name].play({ hz: herz(key), long: 1, v0: v, v1: v, ...more }, dice(2)); return both ? s[0].map((l, i) => Math.hypot(l, s[1][i])) : s[0] }, at = (x: Float32Array, t: number, w = 0.1) => db(rms(x, t * RATE, (t + w) * RATE))
  for (const name of ["guzheng", "shamisen", "harp", "pizzicato", "piano", "bell", "glock"]) { const x = play(name, 81); assert.ok(at(x, 0.0) > at(x, 0.4) + 1.5, `${name} se apaga`) }
  for (const name of ["guzheng", "shamisen", "harp", "pizzicato", "piano", "marimba"]) { const low = play(name, 50), high = play(name, 86), fall = (x: Float32Array) => at(x, 0.02) - at(x, 0.32); assert.ok(fall(high) > fall(low) + 2, `${name}: lo grave dura más, ${fall(low)} y ${fall(high)} dB`) }
  for (const name of ["strings", "choir", "brass", "horns", "flute", "erhu", "pad", "organ"]) { const x = play(name, 64, 0.61, {}, true); assert.ok(Math.abs(at(x, 0.5, 0.2) - at(x, 0.75, 0.2)) < 5 && at(x, 0.5) > at(x, 0) + (name === "organ" ? -3 : 1), `${name} se mantiene`) }
  for (const name of ["strings", "brass", "piano", "flute"]) { const [a, b] = name === "piano" ? [0, 0.15] : [0.1, 0.9]; assert.ok(bright(play(name, 55, 1), a * RATE, b * RATE) > 1.03 * bright(play(name, 55, 0.25), a * RATE, b * RATE), `${name} brilla más si va fuerte`) }
  const quiet = db(rms(play("strings", 60, 0.25), 0.4 * RATE, RATE)), full = db(rms(play("strings", 60, 1), 0.4 * RATE, RATE)); near(full - quiet, 20, 4, "de pp a fff")
  // Picado entra deprisa y se calla; la nota que resbala viene de abajo
  assert.ok(first(play("strings", 60, 0.75, { short: true }), 0.1) < 0.03 && at(play("strings", 60, 0.75, { short: true }), 0.5) < -60)
  const s = play("guzheng", 69, 0.61, { slide: true }); assert.ok(tone(s, herz(67), 0, 0.06 * RATE) > tone(s, herz(69), 0, 0.06 * RATE) && tone(s, herz(69), 0.25 * RATE, 0.5 * RATE) > 5 * tone(s, herz(67), 0.25 * RATE, 0.5 * RATE), "sube un tono")
  // Un parche baja de tono al apagarse, y una subida crece hasta cortarse
  const d = VOICES.drum.play({ hz: 42, long: 1, v0: 1, v1: 1 }, dice(1))[0]; assert.ok(bright(d, 0, 0.06 * RATE) > 1.15 * bright(d, 0.5 * RATE, RATE))
  const r = VOICES.riser.play({ hz: 110, long: 2, v0: 1, v1: 1 }, dice(1))[0]; assert.equal(r.length, 2 * RATE), assert.ok(at(r, 1.8) > at(r, 0.9) + 8 && at(r, 0.9) > at(r, 0.2) + 8)
})

test("las piezas de cuentas: la cuerda afina y dura lo pedido, el tono se apaga a su tiempo, y la sala tarda lo que dice", () => {
  for (const hz of [73.4, 440, 1760]) { const x = plucked({ hz, seconds: 1.5, t60: 1.2, high: 0.4, where: 0.2, width: 0.0002, grit: 0 }, dice(1)); near(cents(x, hz, 0, 0.5 * RATE), 0, 2, `${hz} Hz`); const fell = ((db(rms(x, 0.1 * RATE, 0.2 * RATE)) - db(rms(x, 0.7 * RATE, 0.8 * RATE))) / 0.6) * 1.2; assert.ok(fell > 55 && fell < (hz > 1000 ? 100 : 71), `${hz} Hz: 60 dB en su T60, algo más si es aguda: ${fell}`) }
  // Un grupo se reparte a los dos lados sin cojear, sean los que sean
  for (const players of [2, 4, 6, 7]) { const lean = [1, 2, 3, 4, 5, 6].reduce((t, seed) => { const [l, r] = crew({ hz: 300, players, detune: 12, wide: 1, seconds: 1.5, env: () => 1, late: 0, vibrato: [5, 10, 0] }, dice(seed)); return t + db(rms(l)) - db(rms(r)) }, 0) / 6; assert.ok(Math.abs(lean) < 1.5, `${players} músicos: ${lean} dB`) }
  const x = new Float32Array(2 * RATE); ring(x, 0, 500, 1, 0.5); near(tone(x, 500, 0.95 * RATE, 1.05 * RATE) / 0.5, 1e-3, 2e-4, "a los T60, una milésima")
  for (const time of [0.7, 2.2]) { const y = new Float32Array(secs(time + 0.5)); y[0] = 1; const [l, r] = hall([y, y], { time, damp: 0 }), slope = (db(rms(l, 0.2 * time * RATE, 0.3 * time * RATE)) - db(rms(l, 0.7 * time * RATE, 0.8 * time * RATE))) / 0.5; near(slope, 60, 5, `${time} s`); let both = 0; for (let i = 0; i < l.length; i++) both += l[i] * r[i]; assert.ok(Math.abs(both) / (rms(l) * rms(r) * l.length) < 0.25, "cada lado, su eco") }
  const s = sine(3000, 0.2); near(between(s, 1000.37), 0.3 * Math.sin((2 * Math.PI * 3000 * 1000.37) / RATE), 1e-3, "entre dos muestras"), near(cents(bent(sine(1000, 0.5), () => 0.5), 500, 0, 0.4 * RATE), 0, 2, "a mitad de velocidad, una octava abajo")
})

// ------------------------------------------------------------------ la pieza

test("la pieza cae a compás, por su lado, a su volumen, con su sala, y se repite sin costura", () => {
  const hits = playScore(score([{ play: "block", notes: "ff - x - x:1/2 x:1/2" }])).channels, on = (x: Float32Array, t: number) => rms(x, t * RATE, (t + 0.02) * RATE)
  for (const t of [0.5, 1.5, 1.75]) assert.ok(on(hits[1], t) > 20 * rms(hits[1], (t - 0.03) * RATE, (t - 0.002) * RATE), `golpe en ${t}`)
  const side = (pan: number) => playScore(score([{ play: "piano", notes: "c4", pan }])).channels.map((c) => rms(c))
  assert.ok(side(-0.9)[0] > 2.5 * side(-0.9)[1] && side(0.9)[1] > 2.5 * side(0.9)[0])
  const loud = (gain: number) => playScore(score([{ play: "piano", notes: "c4 e4", gain }])); near(loudness(loud(6).channels).lufs - loudness(loud(0).channels).lufs, 6, 0.1), near(loud(6).parts[0].lufs - loud(0).parts[0].lufs, 6, 0.1)
  const dry = playScore(score([{ play: "clap", notes: "f x" }])), wet = playScore(score([{ play: "clap", notes: "f x", wet: 2 }], { room: 0.8 }))
  assert.ok(rms(wet.channels[0], RATE, 1.5 * RATE) > 1e-4 && dry.channels[0].length < 1.2 * RATE, "la sala queda sonando")
  // La cuerda que se vuelve a tocar se calla antes: no suenan dos a la vez
  const ringing = (notes: string) => rms(playScore(score([{ play: "harp", notes }])).channels[0], 0.6 * RATE, 0.9 * RATE)
  assert.ok(ringing("ff c4 pp c4:3") < 0.4 * ringing("ff c4:4"), "la misma cuerda, tocada otra vez flojo, ya no suena fuerte"), assert.ok(ringing("ff c4 pp g4:3") > 0.8 * ringing("ff c4:4"), "otra cuerda no la calla")
  // Dos golpes seguidos no son calcados, y la misma partitura sí
  const a = playScore(score([{ play: "taiko", notes: "x x" }])).channels[0]; assert.notDeepEqual(a.slice(0, 4000), a.slice(RATE / 2, RATE / 2 + 4000))
  const p = playScore(score([{ play: "bell", notes: "f c5:4 | c5:3" }])), lap = looped(p)
  near(p.lap, 4, 1e-9, "compases enteros"), assert.equal(lap[0].length, 4 * RATE), near(lap[0][20_000], p.channels[0][20_000] + p.channels[0][20_000 + 4 * RATE], 1e-6, "la cola del final suena sobre el principio")
  assert.ok(Math.abs(lap[0][0] - lap[0].at(-1)!) < 0.05, "sin escalón al dar la vuelta")
  // Una orquesta entera a pleno pulmón cabe: ni un susurro ni un muro
  const all = playScore(score([{ play: "strings", notes: "ff d2+d3+a3:4" }, { play: "brass", notes: "ff d2+a2+d3:4" }, { play: "choir", notes: "ff Dm@4:4" }, { play: "horns", notes: "ff a3+d4:4" }, { play: "taiko", notes: "ff x x x x" }, { play: "cymbal", notes: "ff x:4" }], { room: 0.6 }))
  const l = loudness(all.channels).lufs; assert.ok(l > -20 && l < -6, `${l} LUFS`)
})

test("sound.music: se coloca, se sustituye, se cambia, se guarda, y dice cuándo cae cada compás", async () => {
  const k = fresh(), s = () => k.doc.state.scene.sounds as any[]
  const r = run(k, { op: "sound.music", name: "tema", tempo: 60, start: 2, parts: [{ play: "harp", notes: "c4 e4 g4 c5 | g4:4" }, { play: "taiko", bar: 2, notes: "x x x x" }] }).results[0]
  assert.deepEqual([r.id, r.seconds, r.ends, r.bars, r.bar, r.parts[1].from, r.parts[0].range], ["tema", 8, 10, 2, 4, 6, "c4–c5"])
  run(k, { op: "sound.music", name: "tema", tempo: [{ bar: 1, bpm: 60 }, { bar: 2, bpm: 120 }], start: 1, parts: [{ play: "harp", notes: "c4:4 | c4:4" }] }), assert.equal(s().length, 1)
  assert.deepEqual(run(k, { op: "sound.music", tempo: [{ bar: 1, bpm: 60 }, { bar: 2, bpm: 120 }], start: 1, parts: [{ play: "harp", notes: "c4:4 | c4:4" }] }).results[0].barsAt, [1, 5]), assert.deepEqual(s().map((x) => x.id), ["tema", "musica"])
  run(k, { op: "sound.update", id: "tema", gain: -6, through: "tv", start: 0 }), assert.deepEqual([s()[0].gain, s()[0].through, s()[0].times, s()[0].score.parts.length], [-6, "tv", [0], 1])
  run(k, { op: "sound.update", id: "tema", through: "none" }), assert.equal(s()[0].through, undefined)
  fails(k, { op: "sound.update", id: "tema", size: 3 }, "size"), fails(k, { op: "sound.music", from: 60, parts: [{ play: "harp", notes: "c4" }] }, "from")
  const q = k.ask({ what: "sound" }) as any; assert.equal(typeof q.sounds[0].music.harp, "number"), near(q.sounds[1].to, 1 + 6 + 4, 5)
  await k.io({ action: "save", file: "suena" } as any); const was = JSON.stringify(s())
  await k.io({ action: "open", file: "suena", force: true } as any), assert.equal(JSON.stringify(s()), was)
  // Todo lo que se puede tocar y pedir está en la ayuda, y sus ejemplos valen
  const h = JSON.stringify(k.help("sound")); for (const x of [...Object.keys(VOICES), ...Object.keys(CLOSE), ...Object.keys(THROUGH), "sound.slow", "sound.duck"]) assert.ok(h.includes(x), `la ayuda no nombra ${x}`)
  for (const ex of (k.help("sound.music") as any).ops?.[0]?.examples ?? (k.help("sound.music") as any).examples) { const r = k.do({ ops: [ex], dryRun: true } as any) as any; assert.ok(r.ok, JSON.stringify(r.error)) }
})

// ------------------------------------------------------------------ lo que le pasa a un sonido

test("el tiempo se frena y vuelve: baja de tono, dura más, y lo que empieza después llega a su hora", () => {
  const k = fresh(), at = (from = 0, to = 6) => soundtrack(k.doc.state, { from, to })!.channels[0]
  run(k, { op: "sound.add", make: "beep", pitch: 800, duration: 5, name: "largo" }, { op: "sound.mix", loudness: null, room: 0 }, { op: "sound.slow", start: 1, end: 3, rate: 0.25, into: 0.3, back: 0.3 })
  const x = at(), heard = (hz: number, a: number, b: number) => tone(x, hz, a * RATE, b * RATE)
  assert.ok(heard(800, 0.2, 0.9) > 0.4 && heard(200, 1.5, 2.5) > 0.4 && heard(800, 1.5, 2.5) < 0.02 && heard(800, 3.2, 4.2) > 0.4, "dos octavas abajo, y vuelve")
  // Los mismos segundos empezando a mirar por en medio
  const y = at(2, 4); for (let i = 0; i < 2 * RATE; i += 997) near(y[i], x[2 * RATE + i], 0.02, "es la misma película")
  const pace = paceOf([{ id: "a", start: 1, end: 3, rate: 0.25, into: 0.3, back: 0.3 }], "largo")!; near(lasting(pace, 0, 0.5), 0.5, 1e-9), near(lasting(pace, 1.4, 0.2), 0.8, 0.02), near(lasting(undefined, 0, 7), 7, 0)
  run(k, { op: "sound.delete", id: "largo" }, { op: "sound.add", make: "click", times: [0.5, 3.5], name: "clic" }, { op: "sound.add", make: "beep", pitch: 1000, duration: 0.4, start: 1.6, name: "dentro" }, { op: "sound.add", make: "beep", pitch: 3000, duration: 4, name: "narra" }, { op: "sound.slow", name: "freno", start: 1, end: 3, rate: 0.25, into: 0.3, back: 0.3, except: ["na*"] })
  const z = at(); assert.ok(tone(z, 3000, 1.5 * RATE, 2.5 * RATE) > 0.4, "a quien narra no le toca"), assert.ok(tone(z, 250, 1.6 * RATE, 2.6 * RATE) > 0.2, "lo que empieza dentro, lento")
  assert.equal(((k.ask({ what: "sound", to: 6 }) as any).mix.slow as any[]).length, 1, "con el mismo nombre se cambia")
  run(k, { op: "sound.delete", id: ["narra", "dentro"] }); const c = at(); near(first(c.subarray(3 * RATE), 0.05), 0.5, 0.004, "el segundo clic, a su hora")
  fails(k, { op: "sound.slow", start: 3, end: 2 }, "end"), fails(k, { op: "sound.slow", start: 1, end: 1.4 }, "into"), assert.match(fails(k, { op: "sound.slow", start: 1, end: 3, except: ["nadie"] }, "id", "not_found").hint, /clic/)
  run(k, { op: "sound.slow", name: "freno", start: 1, end: 3, rate: 1 }), assert.equal((k.doc.state.scene.mix as any).slow, undefined)
})

test("uno se aparta mientras suena otro, justo antes de que entre, y vuelve; sin él, se queda como estaba", () => {
  const k = fresh(), level = (a: number, b: number) => db(tone(soundtrack(k.doc.state, { from: 0, to: 6 })!.channels[0], 300, a * RATE, b * RATE))
  run(k, { op: "sound.add", make: "beep", pitch: 300, duration: 6, gain: -14, name: "musica" }, { op: "sound.add", make: "beep", pitch: 2000, duration: 1, start: 2, gain: -14, name: "voz" }, { op: "sound.mix", loudness: null, room: 0 })
  const plain = level(2.2, 2.8), d = run(k, { op: "sound.duck", id: "musica", under: "voz", by: -12, attack: 0.1, release: 0.5 }).results[0]
  near(level(2.2, 2.8) - plain, -12, 0.5, "baja lo que se dice"), near(level(0.5, 1.7) - plain, 0, 0.3, "antes, no"), near(level(4.6, 5.6) - plain, 0, 0.6, "y vuelve")
  assert.ok(level(1.95, 2.01) - plain < -8, "se aparta antes de que entre"), assert.equal((k.ask({ what: "sound", to: 6 }) as any).sounds[0].ducked, -12)
  run(k, { op: "sound.duck", id: "musica", under: "voz", by: -6 }), assert.deepEqual((k.doc.state.scene.mix as any).duck.map((x: any) => [x.id, x.by]), [[d.id, -6]])
  fails(k, { op: "sound.duck", id: "musica", under: "musica" }, "under"), fails(k, { op: "sound.duck", id: "musica", under: "nadie" }, "id", "not_found")
  run(k, { op: "sound.delete", id: "voz" }), assert.equal((k.doc.state.scene.mix as any).duck, undefined, "sin quien mande, no hay nada que apartar")
})

test("por el altavoz de una tele se quedan los medios; igual de fuerte. Y la velocidad cambia el tono y lo que dura", () => {
  const band = (hz: number, s: readonly Float32Array[]) => db(tone(s[0], hz, 0.2 * RATE, 0.9 * RATE)), wave = (hz: number) => [sine(hz, 1, 0.2)], chord = [60, 1000, 12000].map((hz) => sine(hz, 1, 0.1)).reduce((a, b) => a.map((v, i) => v + b[i]))
  const tv = heardThrough([chord], { through: "tv" }); assert.equal(tv.length, 2), assert.ok(band(1000, tv) > band(60, tv) + 25 && band(1000, tv) > band(12000, tv) + 20, "ni graves ni aire")
  for (const by of Object.keys(THROUGH)) near(loudness(heardThrough(wave(700), { through: by })).lufs, loudness(wave(700)).lufs, 0.3, by)
  const wall = heardThrough([chord], { through: "wall" }); assert.ok(band(60, wall) > band(1000, wall) + 25, "por la pared solo pasan los graves")
  const slow = heardThrough(wave(800), { speed: 0.5 }); near(slow[0].length / RATE, 2, 0.01), assert.ok(tone(slow[0], 400) > 0.15)
  assert.equal(heardThrough(chord ? [chord] : [], {}).length, 1)
})

// ------------------------------------------------------------------ los ruidos de primer plano

test("los ruidos de primer plano: en estéreo, enteros, cada uno con lo suyo, y otra toma no es la misma", () => {
  for (const [kind, c] of Object.entries(CLOSE)) {
    const s = madeSounds({ kind, seconds: LASTING.has(kind) ? 4 : undefined } as any); assert.equal(s.length, 2, kind)
    assert.ok(s.every((x) => x.every(Number.isFinite)) && Math.max(rms(s[0]), rms(s[1])) > 0.004, kind), assert.ok(Math.abs(db(rms(s[0])) - db(rms(s[1]))) < (LASTING.has(kind) ? 14 : 6), `${kind}: cojo de un lado`)
    if (c.takes?.includes("duration")) assert.ok(madeSounds({ kind, seconds: 2 * c.seconds })[0].length > s[0].length + 0.8 * c.seconds * RATE, `${kind} dura lo que se diga`)
  }
  for (const kind of ["slash", "glass", "applause"]) assert.notDeepEqual(madeSound({ kind, seed: 1 }), madeSound({ kind, seed: 2 }), kind)
  const part = (kind: string, a: number, b: number, more: object = {}) => { const x = madeSound({ kind, ...more }); return { level: db(rms(x, a * RATE, b * RATE)), hz: bright(x, a * RATE, b * RATE) } }
  // El tajo va de un lado a otro y su silbido es más agudo en medio; la espada canta al salir; el vaso, agudo; el sofá, grave
  const slash = madeSounds({ kind: "slash" }), dir = (a: number, b: number) => db(rms(slash[1], a * RATE, b * RATE)) - db(rms(slash[0], a * RATE, b * RATE)); assert.ok(dir(0.32, 0.4) > dir(0.12, 0.2) + 2, "cruza"), assert.ok(part("slash", 0.2, 0.3).level > part("slash", 0, 0.08).level + 15)
  assert.ok(part("unsheathe", 0.6, 0.95).level > part("unsheathe", 0.1, 0.3).level + 5 && part("unsheathe", 1.5, 1.9).level > -50 && part("unsheathe", 1.2, 1.5).hz > 1800)
  assert.ok(part("glass", 0, 0.3).hz > 2500 && part("sofa", 0, 0.2).hz < 0.6 * part("rustle", 0.2, 0.6).hz && part("crash", 0, 0.1).level > part("crash", 1, 1.4).level + 20)
  assert.ok(part("splash", 1.2, 1.7, { seconds: 3 }).level > part("splash", 0, 0.3, { seconds: 3 }).level - 25, "a cámara lenta, sigue cayendo"), assert.ok(part("gulp", 0.5, 0.65).hz < 0.5 * part("gulp", 0.05, 0.3).hz, "el trago es grave; el sorbo, no")
  const k = fresh(); fails(k, { op: "sound.add", make: "gulp", pitch: 300 }, "pitch"), fails(k, { op: "sound.add", make: "slash", size: 1 }, "size")
  run(k, { op: "sound.add", make: "slash", duration: 0.4, seed: 3, speed: 0.8, name: "tajo" }), assert.deepEqual((k.doc.state.scene.sounds[0] as any).make, { kind: "slash", seed: 3, seconds: 0.4 }), assert.equal((k.doc.state.scene.sounds[0] as any).speed, 0.8)
  // Los que no acaban dan la vuelta sin escalón, y sin sitio suenan anchos
  run(k, { op: "sound.delete", id: "*" }, { op: "sound.add", make: "audience" }, { op: "sound.mix", loudness: null, room: 0 }); const [l, r] = soundtrack(k.doc.state, { from: 13.5, to: 14.5 })!.channels; let both = 0
  for (let i = 0; i < l.length; i++) both += l[i] * r[i]
  assert.ok(both / (rms(l) * rms(r) * l.length) < 0.9), assert.ok(Math.abs(l[RATE / 2] - l[RATE / 2 - 1]) < 5 * rms(l.map((v, i) => v - (l[i - 1] ?? v))), "a los 14 s da la vuelta sin chasquido")
  assert.equal(mixed([{ sound: madeSounds({ kind: "heart" }), hits: [[0, 0]], gain: 0 }], 0.5)[0].length, RATE / 2)
})
