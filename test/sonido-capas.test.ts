// Los sonidos montados por capas y los que salen de cómo son las cosas: que un golpe no sean cuatro notas, que cada materia, tamaño y suelo suene
// a lo suyo, que el oído cace a los que suenan a tarro, y que sound.design se pueda afinar sin rehacerlo.

import { after, test } from "node:test"
import assert from "./asegura.ts"
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Kulture } from "../src/engine.ts"
import { RATE } from "../src/sound/aac.ts"
import { KNOWN, MEANS, SHAPES_OF, SPACES, STYLES, THINGS, designed, placedIn, strongest } from "../src/sound/design.ts"
import { dice, ring, silent } from "../src/sound/dsp.ts"
import { hear } from "../src/sound/ear.ts"
import { STUFF, madeSounds } from "../src/sound/make.ts"
import { type Thing, modesOf } from "../src/sound/matter.ts"
import { RECIPES } from "../src/sound/recipes.ts"
import { writeWAV } from "../src/sound/wav.ts"

const engines: Kulture[] = [], fresh = () => { const k = new Kulture(mkdtempSync(join(tmpdir(), "kulture-"))); engines.push(k); return k }
after(async () => { for (const k of engines) await k.close() })
const run = (k: Kulture, ...ops: object[]) => { const r = k.do({ ops } as any) as any; assert.ok(r.ok, JSON.stringify(r.error)); return r }
const fails = (k: Kulture, op: object, path: string) => { const r = k.do({ ops: [op] } as any) as any; assert.equal(r.ok, false, `debería fallar: ${JSON.stringify(op)}`); assert.deepEqual([r.error.code, r.error.path], ["bad_params", path]) }
const jar = (s: readonly Float32Array[], sung = false) => hear(s, { sung }).warnings.some((w) => w.startsWith("Suena a tarro"))
const both = (s: Float32Array[]) => (s[1] ? s : [s[0], s[0]])
const modes = (o: Thing) => modesOf(o, { long: 0.0002, at: 0.3, rnd: dice(3) }), lowest = (o: Thing) => Math.min(...modes(o).map((m) => m.hz)), rings = (o: Thing) => { const t = modes(o).map((m) => m.t60).sort((a, b) => a - b); return t[t.length >> 1] }

test("una cosa suena por lo que es: decenas de notas, más graves cuanto más grande, y calladas si se agarra", () => {
  const plate = (L: number, thick = 0.002, held = 0.2, of = "steel"): Thing => ({ of, shape: "plate", size: [L, 0.7 * L, thick], held })
  assert.ok(modes(plate(0.5)).length > 60, `una chapa tiene decenas de notas: ${modes(plate(0.5)).length}`)
  assert.ok(lowest(plate(0.2)) > 3 * lowest(plate(0.8)), "lo grande, más grave"), assert.ok(lowest(plate(0.4, 0.006)) > 2 * lowest(plate(0.4, 0.002)), "lo grueso, más agudo")
  assert.ok(rings(plate(0.4, 0.002, 0)) > 4 * rings(plate(0.4, 0.002, 0.9)), "agarrada se calla"), assert.ok(rings(plate(0.4, 0.002, 0.1)) > 3 * rings(plate(0.4, 0.02, 0.1, "oak")), "el acero canta y el roble no")
  for (const [name, o] of Object.entries(THINGS)) { const m = modes(o); assert.ok((m.length || Math.max(...o.size) < 0.04) && m.every((x) => x.hz > 0 && x.t60 > 0 && Number.isFinite(x.l + x.r)), name) }
})

test("el oído caza un tarro, y no se queja de lo que no lo es", () => {
  // Así se hacían los golpes: cuatro o cinco tonos puros que se apagan
  const old = silent(1), rnd = dice(1), hiss = silent(0.4)
  for (const x of old) [1, 2.76, 5.4, 8.93].forEach((m, i) => ring(x, 0, 780 * m, 2 / (1 + i), 1 / (1 + i)))
  for (const x of hiss) for (let i = 0; i < x.length; i++) x[i] = (2 * rnd() - 1) * Math.exp(-i / 3000)
  const h = hear(old)
  assert.ok(jar(old) && h.five > 0.9 && h.holds.some((hz) => Math.abs(hz - 780) < 8), JSON.stringify(h)), assert.ok(!jar(old, true), "si tiene que cantar, está bien")
  const voice = silent(1); for (const x of voice) [1, 2, 3, 4, 5].forEach((m) => ring(x, 0, 220 * m, 3, 1 / m)); assert.ok(!jar(voice) && /canta/.test(hear(voice).says), `una voz no es un tarro: ${hear(voice).says}`)
  assert.ok(!jar(hiss) && hear(hiss).tonal < 0.1), assert.match(hear(silent(0.5)).says, /silencio/)
  assert.ok(hear(old.map((x) => { const y = new Float32Array(x.length + RATE); y.set(x, RATE); return y })).warnings.some((w) => /empezar/.test(w)), "tarda en empezar")
})

test("ni los pasos, ni los golpes en seco, ni los tajos suenan a tarro, y cada suelo suena a lo suyo", () => {
  const centre: Record<string, number> = {}
  for (const stuff of Object.keys(STUFF)) for (const seed of [0, 1, 2]) { const s = both(madeSounds({ kind: "step", stuff, size: 0.2, seed })), h = hear(s); assert.ok(!jar(s), `paso en ${stuff}: ${h.warnings}`); assert.ok(h.seconds < 0.6, `${stuff}: ${h.seconds} s`); centre[stuff] = h.centre }
  for (const stuff of ["wood", "stone", "plastic", "cloth", "earth", "grass", "snow", "gravel", "rubber", "flesh"]) for (const size of [0.1, 0.6]) assert.ok(!jar(both(madeSounds({ kind: "hit", stuff, size }))), `golpe en ${stuff} de ${size}`)
  for (const kind of ["slash", "unsheathe", "glass", "crash", "whoosh", "slide"]) for (const seed of [0, 1, 2]) { const s = both(madeSounds({ kind, seed })); assert.ok(!jar(s), `${kind}: ${hear(s).warnings}`) }
  assert.ok(centre.grass > 1.5 * centre.earth && centre.stone > 1.3 * centre.wood && centre.snow > 2 * centre.wood, JSON.stringify(centre))
})

test("las recetas suenan, acaban, no se repiten entre tomas y ninguna canta sin querer", () => {
  for (const [name, r] of Object.entries(RECIPES)) {
    if (r.layers.some((l) => l.make)) continue
    const s = designed(r), h = hear(s, { sung: r.sung })
    assert.ok(s.every((x) => x.every(Number.isFinite)) && h.seconds > 0.03 && s[0].length < 9 * RATE, name), assert.ok(!jar(s, r.sung), `${name}: ${h.warnings}`), assert.ok(!h.warnings.some((w) => /Se corta|Tarda/.test(w)), `${name}: ${h.warnings}`)
  }
  assert.deepEqual(designed({ ...RECIPES.punch, seed: 4 }), designed({ ...RECIPES.punch, seed: 4 })), assert.notDeepEqual(designed({ ...RECIPES.punch, seed: 4 })[0].slice(0, 900), designed({ ...RECIPES.punch, seed: 5 })[0].slice(0, 900))
  // Donde está la gente: el puñetazo, sordo; las espadas, arriba; la explosión en un valle, larga y grave
  const c = (n: string) => hear(designed(RECIPES[n])), punch = c("punch"), clash = c("clash"), boom = c("explosion-valley")
  assert.ok(punch.centre < 1700 && clash.centre > 1800 && boom.centre < 1500 && boom.seconds > 1.2, JSON.stringify([punch.centre, clash.centre, boom.centre, boom.seconds]))
})

test("lo que lleva cada capa está explicado, y lo que no lleva se dice", () => {
  for (const [k, v] of Object.entries(KNOWN)) for (const t of v.takes) assert.ok(MEANS[t], `${k}.${t} sin explicar`)
  const k = fresh()
  fails(k, { op: "sound.design" }, "layers"), fails(k, { op: "sound.design", layers: [{ hit: "espada" }] }, "layers.0.hit"), fails(k, { op: "sound.design", layers: [{ noise: 900 }, { hit: "sword", splinter: 1 }] }, "layers.1.splinter"), fails(k, { op: "sound.design", layers: [{ hit: "sword", noise: 900 }] }, "layers.0"), fails(k, { op: "sound.design", layers: [{ gain: 3 }] }, "layers.0")
  fails(k, { op: "sound.design", like: "nada" }, "like"), fails(k, { op: "sound.design", like: "punch", layers: [{ noise: 900 }] }, "layers"), fails(k, { op: "sound.design", layers: [{ hit: { of: "queso", shape: "block", size: [1] } }] }, "layers.0.hit.of"), fails(k, { op: "sound.design", layers: [{ hit: { of: "steel", shape: "bola", size: [1] } }] }, "layers.0.hit.shape"), fails(k, { op: "sound.design", layers: [{ noise: [[0, 200], [0, 300]] }] }, "layers.0.noise"), fails(k, { op: "sound.design", layers: [{ make: "nada" }] }, "layers.0.make")
  for (const space of Object.keys(SPACES)) assert.ok(designed({ layers: [{ hit: "rock", force: 0.5 }], space })[0].length > 1000, space)
  for (const style of Object.keys(STYLES)) assert.ok(designed({ layers: [{ hit: "rock", force: 0.5 }], style })[0].every(Number.isFinite), style)
  assert.ok(SHAPES_OF.every((shape) => designed({ layers: [{ hit: { of: "steel", shape, size: [0.3] } }] })[0].some((v) => v)), "todas las formas suenan con un solo número")
})

test("sound.design pone el sonido, dice qué se oye, y se afina capa a capa sin rehacerlo", () => {
  const k = fresh(), of = (r: any) => r.results?.[0] ?? r, sound = (id = "choque") => k.doc.state.scene.sounds.find((x) => x.id === id) as any
  const a = of(run(k, { op: "sound.design", name: "choque", like: "clash", start: 1.2, gain: -3 })), n = RECIPES.clash.layers.length
  assert.equal(a.layers.length, n), assert.ok(a.hears.centre > 1000 && a.hears.says.length > 10, JSON.stringify(a.hears)), assert.deepEqual([sound().times, sound().gain, sound().make.kind], [[1.2], -3, "design"])
  run(k, { op: "sound.design", name: "choque", change: { 0: { with: "axe" }, 1: { noise: 900, long: 0.1 }, 2: null }, add: [{ thump: 60 }], far: 20 })
  const d = sound().make.design
  assert.deepEqual([d.layers.length, d.layers[0].with, d.layers[0].force, d.layers[1], d.far], [n, "axe", RECIPES.clash.layers[0].force, { noise: 900, long: 0.1 }, 20]), assert.deepEqual([sound().times, sound().gain], [[1.2], -3], "lo que no se dice se queda como estaba"), assert.equal(RECIPES.clash.layers[0].with, "sword", "la receta no se toca")
  fails(k, { op: "sound.design", name: "choque", change: { 9: null } }, "change.9"), fails(k, { op: "sound.update", id: "choque", stuff: "wood" }, "stuff")
  run(k, { op: "sound.update", id: "choque", start: 2, seed: 3 }), assert.deepEqual([sound().times, sound().make.seed, sound().make.design.far], [[2], 3, 20])
  const warned = run(k, { op: "sound.design", name: "lata", layers: [{ tone: 620, long: 0.8 }, { tone: 1700, long: 0.6 }] }); assert.ok(JSON.stringify(warned).includes("Suena a tarro"), "avisa")
  assert.ok(!JSON.stringify(run(k, { op: "sound.design", name: "lata", sung: true })).includes("Suena a tarro"))
  run(k, { op: "sound.design", name: "Paso de Ñu", like: "step-stone" }, { op: "sound.design", name: "Paso de Ñu", far: 5 }), assert.equal(sound("paso-de-nu").make.design.far, 5, "con el nombre tal como se escribió"), assert.ok((k.ask({ what: "sound", id: "Paso de Ñu" }) as any).centre), run(k, { op: "sound.delete", id: "Paso de Ñu" })
  const one = k.ask({ what: "sound", id: "lata" }) as any; assert.ok(one.holds.length && one.design.layers.length === 2), assert.ok((k.look({ sound: ["choque", "lata"] }) as any).png.length > 5000)
  const all = k.ask({ what: "sound" }) as any; assert.ok(all.sounds.every((s: any) => Number.isFinite(s.lufs)), JSON.stringify(all.sounds))
})

test("a igual fuerza, todas las capas salen igual de fuertes; con menos fuerza, menos", () => {
  const loud = (l: object) => 20 * Math.log10(strongest(designed({ layers: [l], space: "dry", far: 0 }))), door = loud({ hit: "door", with: "trunk", force: 0.7 })
  for (const l of [{ hit: "pebble", force: 0.7 }, { hit: "nail", with: "book", force: 0.7 }, { pile: "coin", count: 12, force: 0.7 }, { crack: "stick", force: 0.7 }]) assert.ok(Math.abs(loud(l) - door) < 2, `${JSON.stringify(l)}: ${loud(l) - door} dB`)
  const full = loud({ noise: 900 }); for (const l of [{ thump: 50 }, { swish: 30 }, { tone: 300 }, { flow: 500 }, { blast: 0.6 }, { throat: 120 }, { arc: 0.6 }]) assert.ok(Math.abs(loud(l) - full) < 2, `${JSON.stringify(l)}: ${loud(l) - full} dB`)
  assert.ok(door - loud({ hit: "door", with: "trunk", force: 0.2 }) > 7 && Math.abs(door - 12 - loud({ hit: "door", with: "trunk", force: 0.7, gain: -12 })) < 0.1)
})

/** Lo que se parece un sonido a sí mismo entre 1 y 25 milésimas después: un ruido liso, nada; por un tubo, mucho. */
const tube = (x: Float32Array, from: number, n: number): number => { let e = 0, best = 0; for (let i = from; i < from + n; i++) e += x[i] * x[i]; for (let d = 48; d < 1200; d += 2) { let s = 0; for (let i = from; i < from + n; i += 2) s += x[i] * x[i - d]; best = Math.max(best, Math.abs((2 * s) / e)) } return best }
test("ningún sitio hace sonar por dentro de un tubo lo que dura, y ni una bestia ni unas piedras son una nota fija", () => {
  const r = dice(5), flat = Float32Array.from({ length: 80000 }, () => 2 * r() - 1)
  assert.ok(tube(flat, 9000, 60000) < 0.04)
  for (const space of Object.keys(SPACES)) for (const far of [1.5, 20]) { const v = tube(placedIn([flat.slice(), flat.slice()], space, far, dice(9))[0], 9000, 60000); assert.ok(v < 0.15, `${space} a ${far} m: ${v.toFixed(2)}`) }
  const dry = (l: object) => tube(designed({ layers: [l], space: "dry", far: 0 })[0], 14400, 28800)
  assert.ok(dry({ throat: 60, rough: 1, big: 1.8, long: 1.5, level: 1 }) < 0.5 && dry({ throat: 150, rough: 0.05, long: 1.5, level: 1 }) > 0.7, "la bestia raspa; la voz limpia canta")
  assert.ok(dry({ pile: "rock", on: "slab", count: 60, long: 1.5 }) < 0.7)
})

test("una grabación puede ser una capa: entra desde donde se diga, igual de fuerte que las demás, y se le hace lo mismo", () => {
  const k = fresh(), beep = Float32Array.from({ length: 2 * RATE }, (_, i) => (i < RATE ? 0 : 0.05 * Math.sin((2 * Math.PI * 440 * i) / RATE)))
  mkdirSync(join(k.root, "proyectos", "sonidos"), { recursive: true }), writeFileSync(join(k.root, "proyectos", "sonidos", "la.wav"), writeWAV({ rate: RATE, channels: [beep] }))
  const h = (l: object) => { const r = run(k, { op: "sound.design", name: "x", space: "dry", far: 0, sung: true, layers: [l] }); return (r.results?.[0] ?? r).hears }
  const a = h({ file: "sonidos/la.wav", from: 1.2, long: 0.5 }), b = h({ file: "sonidos/la.wav", from: 1, long: 0.4, speed: 2 }), c = h({ file: "sonidos/la.wav", from: 1.2, long: 0.5, bend: -12 })
  assert.ok(Math.abs(a.holds[0] - 440) < 8 && Math.abs(b.holds[0] - 880) < 12 && Math.abs(c.holds[0] - 220) < 8, JSON.stringify([a.holds, b.holds, c.holds])), assert.ok(Math.abs(a.seconds - 0.5) < 0.05, String(a.seconds))
  fails(k, { op: "sound.design", layers: [{ file: "sonidos/la.wav", from: 5 }] }, "layers.0.from"), fails(k, { op: "sound.design", layers: [{ file: 3 }] }, "layers.0.file"), assert.equal((k.do({ ops: [{ op: "sound.design", layers: [{ file: "sonidos/no.wav" }] }] } as any) as any).error.code, "not_found")
})

test("en bucle no deja hueco ni salto, y repetido no es el mismo golpe", () => {
  const s = designed({ layers: [{ flow: 300, long: 4, level: 1 }, { make: "hum", long: 4, gain: -6 }].slice(0, 1), lap: true }), n = s[0].length, level = (a: number, b: number) => { let e = 0; for (let i = a; i < b; i++) e += s[0][i] ** 2; return 10 * Math.log10(e / (b - a) + 1e-12) }
  assert.ok(n > 2.5 * RATE && n < 4 * RATE), assert.ok(Math.abs(level(0, 4800) - level(n - 4800, n)) < 8 && level(n - 4800, n) > -45, `${level(0, 4800)} ${level(n - 4800, n)}`)
  let step = 0
  for (let i = 1; i < n; i++) step = Math.max(step, Math.abs(s[0][i] - s[0][i - 1]))
  assert.ok(Math.abs(s[0][0] - s[0][n - 1]) <= 1.5 * step, "sin salto al dar la vuelta")
  const k = fresh(); run(k, { op: "sound.design", name: "p", like: "step-stone", times: [0, 0.6] })
  const c = (k.ask({ what: "sound" }) as any).sounds[0]; assert.equal(c.times, 2)
})
