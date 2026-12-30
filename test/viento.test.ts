// Sonido de montaña: viento, crampones, piolet, respiración y roce; y la franja y el volumen que se le ponen a cualquier sonido
import { test } from "node:test"
import assert from "./asegura.ts"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Kulture } from "../src/engine.ts"
import { RATE } from "../src/sound/aac.ts"
import { lapped, madeSounds } from "../src/sound/make.ts"
import { soundtrack } from "../src/sound/track.ts"

const fresh = (): any => new Kulture(mkdtempSync(join(tmpdir(), "kulture-viento-")))
const rms = (x: ArrayLike<number>, a = 0, b = x.length) => { let s = 0; for (let i = Math.floor(a); i < b; i++) s += x[i] ** 2; return Math.sqrt(s / (b - a)) }
/** Cuánta fuerza hay alrededor de unos hercios (media de varios tonos). */
const around = (x: ArrayLike<number>, hz: number, a = 0, b = x.length) => { let all = 0; for (const f of [0.86, 0.93, 1, 1.07, 1.15]) { let c = 0, s = 0; const w = (2 * Math.PI * f * hz) / RATE; for (let i = Math.floor(a); i < b; i++) (c += x[i] * Math.cos(w * i)), (s += x[i] * Math.sin(w * i)); all += c * c + s * s } return Math.sqrt(all) / (b - a) }
const track = (k: any, from: number, to: number) => soundtrack(k.doc.state, { from, to })!.channels
const run = (k: any, ...ops: object[]) => { const r = k.do({ ops }); assert.ok(r.ok, JSON.stringify(r.error)); return r }

test("cada ruido de montaña tiene su color", () => {
  const [step] = madeSounds({ kind: "crampon" }), [pick] = madeSounds({ kind: "axe" }), [into] = madeSounds({ kind: "inhale" }), [out] = madeSounds({ kind: "exhale" }), [coat] = madeSounds({ kind: "nylon" })
  assert.ok(around(step, 3000) > 1.5 * around(step, 12000), "la costra cruje, no silba")
  assert.ok(rms(pick, 0, 0.02 * RATE) > 4 * rms(pick, 0.2 * RATE, 0.3 * RATE), "el piolet es un golpe")
  // Antes se pedía que apenas hubiera nada debajo de los labios, y eso silbaba: en una respiración grabada, la garganta suena tanto como el hueco
  assert.ok(around(into, 1650) > 4 * around(into, 5000) && around(into, 700) > 0.3 * around(into, 1650), "se coge aire por un hueco, con la garganta debajo")
  assert.ok(around(out, 900) > around(out, 2600), "y se suelta más grave")
  assert.ok(around(coat, 4000) > 3 * around(coat, 300), "la tela sisea")
  assert.deepEqual(madeSounds({ kind: "crampon", seed: 3 })[0], madeSounds({ kind: "crampon", seed: 3 })[0])
  assert.notDeepEqual(madeSounds({ kind: "crampon", seed: 3 })[0], madeSounds({ kind: "crampon", seed: 4 })[0])
})
test("el viento va a rachas, llena de graves a agudos y se repite sin costura", () => {
  const [l, r] = lapped({ kind: "gale" }), parts = Array.from({ length: 30 }, (_, i) => rms(l, i * RATE, (i + 1) * RATE))
  assert.ok(Math.max(...parts) > 1.6 * Math.min(...parts), "hay rachas")
  assert.ok(around(l, 120, 0, 4 * RATE) > around(l, 6000, 0, 4 * RATE) && around(l, 6000, 0, 4 * RATE) > 1e-6)
  let same = 0, a = 0, b = 0
  for (let i = 0; i < 4 * RATE; i++) (same += l[i] * r[i]), (a += l[i] ** 2), (b += r[i] ** 2)
  const c = same / Math.sqrt(a * b)
  assert.ok(c > 0.2 && c < 0.8, `los dos oídos se parecen a medias: ${c}`)
  const jump = Math.abs(l[0] - l[l.length - 1]), usual = Array.from({ length: 999 }, (_, i) => Math.abs(l[i * 40 + 1] - l[i * 40])).sort((x, y) => x - y)[989]
  assert.ok(jump <= 2 * usual, `la costura no salta: ${jump} ${usual}`)
})
test("`band` deja solo una franja, también en lo que se repite", () => {
  const k = fresh(); run(k, { op: "sound.mix", loudness: null, room: 0 }, { op: "sound.add", make: "gale", name: "todo" })
  const all = track(k, 0, 4)[0]; run(k, { op: "sound.update", id: "todo", band: [300, 900] })
  const some = track(k, 0, 4)[0], keeps = (hz: number) => around(some, hz) / around(all, hz)
  assert.ok(Math.abs(keeps(520) - 1) < 0.12, `en medio, igual: ${keeps(520)}`), assert.ok(keeps(60) < 0.02), assert.ok(keeps(4000) < 0.02)
  run(k, { op: "sound.update", id: "todo", band: [null, 200] }); const low = track(k, 0, 4)[0]; assert.ok(around(low, 80) > 0.85 * around(all, 80) && around(low, 1500) < 0.01 * around(all, 1500))
  run(k, { op: "sound.update", id: "todo", band: null }); assert.deepEqual(track(k, 0, 4)[0], all, "quitada, suena como antes")
  assert.equal(k.doc.state.scene.sounds[0].band, undefined)
})
test("`level` sube y baja el volumen en su segundo, se mire el trozo que se mire", () => {
  const k = fresh(); run(k, { op: "sound.mix", loudness: null, room: 0 }, { op: "sound.add", make: "hum", name: "motor", fade: 0, leave: 0 })
  const flat = track(k, 0, 6)[0]; run(k, { op: "sound.update", id: "motor", level: [[1, 0], [2, -20], [4, -20], [5, 6]] })
  const shaped = track(k, 0, 6)[0], db = (t: number) => 20 * Math.log10(rms(shaped, (t - 0.05) * RATE, (t + 0.05) * RATE) / rms(flat, (t - 0.05) * RATE, (t + 0.05) * RATE))
  for (const [t, want] of [[0.5, 0], [1.5, -10], [3, -20], [4.5, -7], [5.6, 6]]) assert.ok(Math.abs(db(t) - want) < 0.6, `${t} s: ${db(t)} dB`)
  // Empezando a mitad, lo mismo
  const late = track(k, 3, 6)[0]
  assert.ok(Math.abs(rms(late, 0, 0.5 * RATE) / rms(shaped, 3 * RATE, 3.5 * RATE) - 1) < 0.02)
})
test("lo que no vale se explica", () => {
  const k = fresh(), bad = (op: object, path: string) => assert.equal(k.do({ ops: [{ op: "sound.add", make: "gale", ...op }] }).error?.path, path)
  bad({ band: [900, 300] }, "band"), bad({ band: 300 }, "band"), bad({ level: [[2, 0], [1, 0]] }, "level"), bad({ level: [] }, "level"), bad({ size: 2 }, "size")
})
