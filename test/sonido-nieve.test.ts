// La nieve bajo una bota y un piolet: que cruja en vez de soplar, sin que nada se oiga suelto; que entre y se deshaga, que salga de un sitio, y el lado de cualquier sonido
import { test } from "node:test"
import assert from "./asegura.ts"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Kulture } from "../src/engine.ts"
import { RATE } from "../src/sound/aac.ts"
import { eq } from "../src/sound/dsp.ts"
import { madeSounds } from "../src/sound/make.ts"
import { soundtrack } from "../src/sound/track.ts"

const mean = (x: ArrayLike<number>): number => { let s = 0; for (let i = 0; i < x.length; i++) s += x[i]; return s / x.length }
const middle = (l: number[]): number => l.toSorted((a, b) => a - b)[l.length >> 1]
const SEEDS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12], step = (seed: number, more = {}) => madeSounds({ kind: "crampon", seconds: 0.25, seed, ...more })
/** Lo que cruje, de 300 Hz arriba, mientras el pie baja. */
const crunch = (x: Float32Array, seconds = 0.25): Float32Array => eq(eq(x.slice(0, Math.round(seconds * RATE)), "high", 300), "low", 12000)
const alike = (a: ArrayLike<number>, b: ArrayLike<number>, lag = 0): number => { let ab = 0, aa = 0, bb = 0; for (let i = 20; i < a.length - 20; i++) { ab += a[i] * b[i + lag]; aa += a[i] ** 2; bb += b[i + lag] ** 2 } return ab / Math.sqrt(aa * bb) }
/** Curtosis: 3, un soplido; cuanto más, más mandan unos pocos golpes. */
const peaky = (x: Float32Array): number => { const m = mean(x); let a = 0, b = 0; for (const v of x) { a += (v - m) ** 2; b += (v - m) ** 4 } return (b * x.length) / a ** 2 }
/** Lo desigual que es, milésima a milésima, respecto a lo de alrededor (30 ms). */
function rough(x: Float32Array): number {
  const ms = RATE / 1000, e = Array.from({ length: Math.floor(x.length / ms) }, (_, i) => Math.sqrt(mean(x.subarray(i * ms, (i + 1) * ms).map((v) => v * v)))), r = e.slice(15, -15).map((v, i) => v / mean(e.slice(i, i + 30))), m = mean(r)
  return Math.sqrt(mean(r.map((v) => (v - m) ** 2)))
}
/** El centro del espectro, en hercios (por octavas). */
function centre(x: Float32Array): number {
  let s = 0, all = 0
  for (let hz = 320; hz < 12000; hz *= 1.06) { let c = 0, d = 0; const w = (2 * Math.PI * hz) / RATE; for (let i = 0; i < x.length; i++) (c += x[i] * Math.cos(w * i)), (d += x[i] * Math.sin(w * i)); const p = (c * c + d * d) * hz; s += p * Math.log(hz); all += p }
  return Math.exp(s / all)
}

type Pair = readonly Float32Array[]
/** Lo que suena de 300 Hz arriba en cada muestra, sumado, para sacar medias deprisa; con 50 ms de silencio a los lados. */
function heard(s: Pair): (a: number, b: number) => number {
  const pad = 0.05 * RATE, y = s.map((x) => { const z = new Float32Array(x.length + 2 * pad); z.set(x, pad); return eq(z, "high", 300) }), n = y[0].length, sum = new Float64Array(n + 1)
  for (let i = 0; i < n; i++) sum[i + 1] = sum[i] + (y[0][i] ** 2 + y[1][i] ** 2) / 2
  return (a, b) => { const p = Math.max(0, Math.round(a + pad)), q = Math.min(n, Math.round(b + pad)); return q > p ? (sum[q] - sum[p]) / (b - a) : 0 }
}
const db = (p: number): number => 10 * Math.log10(p + 1e-14)
/** Lo más que sobresale una milésima sobre lo que suena a ±15 ms: pasados los 10 dB se oye un clic, como una interferencia. */
function loose(s: Pair): number {
  const p = heard(s), n = s[0].length; let most = 0
  for (let i = 0; i < n; i += 12) { const one = p(i - 24, i + 24); if (db(one) > -62) most = Math.max(most, db(one) - db((p(i - 720, i - 96) + p(i + 96, i + 720)) / 2)) }
  return most
}
/** Cómo entra (de −30 a −3 dB de su máximo) y cómo se va (de −6 a −40), en milisegundos, y lo más que rebota la cola, en decibelios. */
function shape(s: Pair): { into: number; out: number; back: number } {
  const p = heard(s), e = Array.from({ length: Math.floor((1000 * s[0].length) / RATE) }, (_, i) => db(p(i * 48 - 120, i * 48 + 120))), top = Math.max(...e), end = e.findLastIndex((v) => v > top - 6), tail = e.slice(e.findLastIndex((v) => v > top - 12)), gone = e.slice(end).findIndex((v) => v < top - 40)
  return { into: e.findIndex((v) => v > top - 3) - e.findIndex((v) => v > top - 30), out: gone < 0 ? 999 : gone, back: Math.max(...tail.filter((v) => v > top - 34).map((v, i) => v - Math.min(...tail.slice(Math.max(0, i - 25), i + 1)))) }
}
const GROUNDS = ["crust", "packed", "deep"], LONG = [0.12, 0.25, 0.33]

test("nada suena suelto: ni en la pisada, ni después, ni en el piolet", () => {
  // Un chasquido de una milésima, solo y en limpio, suena a interferencia: se oyó así en una versión anterior
  const click = [0, 1].map(() => { const x = new Float32Array(RATE / 2); for (let i = 0; i < 90; i++) x[9000 + i] = Math.exp(-i / 25) * Math.sin(i * 0.25); return x })
  assert.ok(loose(click) > 25, "la medida lo ve")
  for (const ground of GROUNDS) for (const seconds of LONG) for (const seed of SEEDS) { const v = loose(madeSounds({ kind: "crampon", ground, seconds, seed })); assert.ok(v < 10, `${ground} ${seconds} ${seed}: ${v.toFixed(1)} dB`) }
  for (const seed of SEEDS) for (const more of [{}, { seconds: 0.7 }]) { const v = loose(madeSounds({ kind: "axe", seed, ...more })); assert.ok(v < 10, `piolet ${seed}: ${v.toFixed(1)} dB`) }
})
test("una pisada entra, pesa y se deshace: no es un trozo cortado", () => {
  for (const ground of GROUNDS) {
    const all = LONG.flatMap((seconds) => SEEDS.map((seed) => shape(madeSounds({ kind: "crampon", ground, seconds, seed })))), of = (k: "into" | "out" | "back") => middle(all.map((x) => x[k]))
    assert.ok(all.every((x) => x.into >= 8), `${ground}: ninguna de golpe (${Math.min(...all.map((x) => x.into))} ms)`)
    assert.ok(all.every((x) => x.out >= 90 && x.out <= 400) && of("out") > 120, `${ground}: se va en ${of("out")} ms`)
    assert.ok(of("back") < 6, `${ground}: la cola solo baja (${of("back").toFixed(1)} dB)`)
  }
  // Y tiene cuerpo: entre 100 y 500 Hz, menos de 9 dB por debajo de todo lo demás
  for (const ground of GROUNDS) { const v = middle(SEEDS.map((seed) => { const x = madeSounds({ kind: "crampon", ground, seed })[0], low = eq(eq(x.slice(), "high", 100), "low", 500); return db(mean(low.map((y) => y * y))) - db(mean(x.map((y) => y * y))) })); assert.ok(v > -9, `${ground}: ${v.toFixed(1)} dB`) }
})
test("cruje: a golpes que se tapan unos a otros, y no es un siseo", () => {
  const all = SEEDS.map((k) => crunch(step(k)[0])), k = middle(all.map(peaky)), r = middle(all.map(rough)), hz = middle(all.map(centre))
  assert.ok(k > 6, `curtosis ${k}`)
  assert.ok(r > 0.42, `rugosidad ${r}`)
  assert.ok(hz > 900 && hz < 2300, `centro ${hz} Hz`)
})
test("cada nieve es la suya: la costra cruje más, la honda suena más grave y tarda más en asentarse", () => {
  const of = (ground: string, f: (s: Pair) => number) => middle(SEEDS.map((k) => f(step(k, { ground })))), bite = (g: string) => of(g, (s) => peaky(crunch(s[0]))), hz = (g: string) => of(g, (s) => centre(crunch(s[0]))), out = (g: string) => of(g, (s) => shape(s).out)
  assert.ok(bite("crust") > bite("packed") && bite("packed") > bite("deep"), `${bite("crust")} ${bite("packed")} ${bite("deep")}`)
  assert.ok(hz("deep") < 0.75 * hz("crust") && out("deep") > out("crust"))
  assert.deepEqual(step(3)[0], step(3, { ground: "crust" })[0], "sin decir nada, costra")
})
test("el piolet, con `duration`, roza al salir: suave y a su hora", () => {
  for (const seed of SEEDS) {
    const s = madeSounds({ kind: "axe", seed, seconds: 1 }), p = heard(s), at = (t: number) => t * RATE, hit = db(p(0, at(0.15))), out = db(p(at(0.92), at(1.08)))
    assert.ok(out < hit - 6 && out > hit - 24, `${seed}: ${(out - hit).toFixed(1)} dB`)
    assert.ok(db(p(at(0.6), at(0.8))) < out - 20, "en medio, nada")
  }
})
test("sale de un sitio: los dos oídos oyen las mismas roturas", () => {
  for (const make of [{ kind: "crampon" }, { kind: "crampon", ground: "packed" }, { kind: "axe" }]) { const [l, r] = madeSounds({ ...make, seed: 2 }); assert.ok(alike(l, r) > 0.7, `${make.kind}: ${alike(l, r)}`) }
})
test("cada pisada es otra, la misma semilla es la misma, y ni salta al empezar ni al acabar", () => {
  const all = SEEDS.map((k) => step(k)[0])
  assert.deepEqual(step(4)[0], all[3])
  // El peso cae parecido siempre; lo que cruje, nunca
  const top = all.map((x) => crunch(x)); top.forEach((a, i) => top.slice(i + 1).forEach((b) => assert.ok(Math.abs(alike(a, b)) < 0.25, `${i}: ${alike(a, b)}`)))
  for (const x of all) assert.ok(Math.abs(x[0]) < 0.01 && Math.abs(x[x.length - 1]) < 1e-3 && Math.abs(mean(x)) < 0.003 && x.every(Number.isFinite))
})
test("`pitch` lo sube y lo baja", () => {
  const at = (pitch: number) => middle(SEEDS.map((k) => centre(crunch(step(k, { pitch })[0]))))
  assert.ok(at(2400) > 1.3 * at(1000))
})
test("`pan` lleva cualquier sonido a un lado: llega antes y más fuerte a ese oído", () => {
  const k: any = new Kulture(mkdtempSync(join(tmpdir(), "kulture-nieve-"))), run = (...ops: object[]) => { const r = k.do({ ops }); assert.ok(r.ok, JSON.stringify(r.error)); return r }
  run({ op: "sound.mix", loudness: null, room: 0 }, { op: "sound.add", make: "crampon", name: "pie", ground: "crust", pan: 0.8 })
  const heard = () => soundtrack(k.doc.state, { from: 0, to: 0.4 })!.channels, level = (x: Float32Array) => 10 * Math.log10(mean(x.map((v) => v * v)))
  const [l, r] = heard(), lags = Array.from({ length: 31 }, (_, i) => alike(r, l, i - 15)), best = lags.indexOf(Math.max(...lags)) - 15
  assert.ok(level(r) - level(l) > 3, `la derecha, más fuerte: ${level(r) - level(l)} dB`)
  assert.ok(best >= 9 && best <= 15, `y antes: ${best} muestras`)
  run({ op: "sound.update", id: "pie", pan: -0.8 }); const [a, b] = heard(); assert.ok(level(a) - level(b) > 3)
  run({ op: "sound.update", id: "pie", pan: 0 }); assert.equal(k.doc.state.scene.sounds[0].pan, undefined)
  const bad = (op: object, path: string) => assert.equal(k.do({ ops: [{ op: "sound.add", ...op }] }).error?.path, path)
  bad({ make: "crampon", pan: 0.5, at: [1, 0, 0] }, "pan"), bad({ make: "axe", ground: "crust" }, "ground"), bad({ make: "step", ground: "crust" }, "ground"), bad({ make: "crampon", ground: "arena" }, "ground")
})
test("respirar es aire, no un silbido: hay garganta debajo de los labios", () => {
  for (const kind of ["inhale", "exhale"]) for (const seed of [1, 2, 3, 4]) {
    const x = madeSounds({ kind, seed })[0], hum = (a: number, b: number) => { let s = 0, n = 0; for (let hz = a; hz < b; hz += 9) { let c = 0, d = 0; const w = (2 * Math.PI * hz) / RATE; for (let i = 0; i < x.length; i++) (c += x[i] * Math.cos(w * i)), (d += x[i] * Math.sin(w * i)); s += c * c + d * d; n++ } return 10 * Math.log10(s / n) }
    const body = hum(420, 900), lips = hum(1350, 1750), top = hum(2600, 4200)
    assert.ok(Math.abs(body - lips) < 11 && lips - top > 9 && lips - top < 32, `${kind} ${seed}: ${body.toFixed(1)} ${lips.toFixed(1)} ${top.toFixed(1)}`)
  }
})
