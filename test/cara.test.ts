// Caras: rig.face encuentra los ojos y la boca y le da gestos a una cabeza; anim.face le pone una y anim.say la hace hablar. Se mide en la piel.

import { after, test } from "node:test"
import assert from "./asegura.ts"
import { cpSync, mkdirSync, mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Kulture } from "../src/engine.ts"
import { type State, evaluatedMesh, neutralMesh, worldBox, worldMatrix } from "../src/core/doc.ts"
import { stateAtTime, timeLength } from "../src/core/time.ts"
import { type Vec3, m4, v3 } from "../src/math/vec.ts"
import { MOODS, SHUT, fieldsOf, lidMesh, slit, spreadOut, teethMesh } from "../src/rig/face.ts"
import { isEnglish, speechOf, spoken } from "../src/rig/speech.ts"
import { evalPose, qaxis } from "../src/rig/rig.ts"
import { mixFaces, mixPoses, sharesOf } from "../src/rig/blend.ts"

const engines: Kulture[] = []
const fresh = () => { const k = new Kulture(mkdtempSync(join(tmpdir(), "kulture-"))); engines.push(k); return k }
after(async () => { for (const k of engines) await k.close() })
const run = (k: Kulture, ...ops: object[]) => { const r = k.do({ ops } as any) as any; assert.ok(r.ok, JSON.stringify(r.error)); return r }
const fails = (k: Kulture, op: object, code: string, path?: string) => { const r = k.do({ ops: [op] } as any) as any; assert.equal(r.ok, false, `debería fallar: ${JSON.stringify(op)}`); assert.deepEqual([r.error.code, r.error.path], [code, path], r.error.message); return r.error }
const near = (a: number, b: number, eps: number, what = "") => assert.ok(Math.abs(a - b) <= eps, `${what}: ${a} ≠ ${b} (±${eps})`)
const both = (f: (s: number, x: string) => object[]) => [...f(1, "l"), ...f(-1, "r")]
/** Una cabeza lisa de 26 cm con dos ojos, sus iris y sus cejas. `up`: a qué altura. */
const HEAD = (up = 0): object[] => [
  { op: "clay.create", name: "cabeza", resolution: 64, blend: 0.02, mirror: "x", parts: [{ name: "craneo", shape: "ellipsoid", at: [0, 0, 1.68 + up], radii: [0.078, 0.092, 0.095] }, { name: "cara", shape: "ellipsoid", at: [0, -0.026, 1.61 + up], radii: [0.06, 0.066, 0.08] }, { name: "cuello", shape: "capsule", from: [0, 0.02, 1.45 + up], to: [0, 0.01, 1.58 + up], radius: 0.045 }] }, { op: "clay.bake", target: "cabeza" },
  ...both((s, x) => [{ op: "mesh.sphere", name: `ojo ${x}`, radius: 0.015, at: [0.031 * s, -0.077, 1.665 + up], segments: 24, rings: 16 }, { op: "mesh.sphere", name: `iris ${x}`, radius: 0.007, at: [0.031 * s, -0.0865, 1.665 + up], segments: 16, rings: 10 }, { op: "mesh.box", name: `ceja ${x}`, size: [0.03, 0.006, 0.006], at: [0.031 * s, -0.094, 1.695 + up] }]),
]
const EYE: Vec3 = [0.031, -0.077, 1.665]
const ready = (): { k: Kulture; made: any } => { const k = fresh(); return { k, made: run(k, ...HEAD(), { op: "rig.face", target: "cabeza" }).results.at(-1) } }
const at = (k: Kulture, t: number): State => stateAtTime(k.doc.state, t)
/** Los vértices de un objeto, en el mundo. */
const spots = (s: State, id: string): Vec3[] => { const o = s.objects.get(id)!, m = evaluatedMesh(o), W = worldMatrix(s, o); return Array.from({ length: m.nv }, (_, v) => m4.point(W, m.vert(v))) }
/** El vértice de la piel más cercano a un punto en reposo: dónde está ahora. */
function skinAt(k: Kulture, p: Vec3, id = "cabeza"): (s: State) => Vec3 { const o = k.doc.state.objects.get(id)!, m = neutralMesh(o), T = o.skin ? m4.mul(worldMatrix(k.doc.state, k.doc.state.objects.get(o.skin.rig)!), o.skin.bind as any) : worldMatrix(k.doc.state, o); let best = 0, d = Infinity; for (let v = 0; v < m.nv; v++) { const x = v3.dist(m4.point(T, m.vert(v)), p); if (x < d) (d = x), (best = v) } return (s) => spots(s, id)[best] }
/** Lo abierta que está la boca por el medio: del labio de arriba al de abajo. */
function gape(k: Kulture, made: any): (s: State) => number { const [x, , z] = made.mouth.at as Vec3, w = made.mouth.width, m = neutralMesh(k.doc.state.objects.get("cabeza")!), rim: number[] = []; for (let f = 0; f < m.nf; f++) if (m.regionOf(f) === "boca.side") for (const v of m.face(f)) { const p = m.vert(v); if (Math.abs(p[0] - x) < 0.06 * w && p[1] < made.mouth.at[1] + 0.1 * w) rim.push(v) } const list = [...new Set(rim)], half = list.reduce((n, v) => n + m.vert(v)[2], 0) / list.length, top = list.filter((v) => m.vert(v)[2] > half), low = list.filter((v) => m.vert(v)[2] <= half); assert.ok(top.length && low.length, "hay labio de arriba y de abajo"); return (s) => { const p = spots(s, "cabeza"), mean = (l: number[]) => l.reduce((n, v) => n + p[v][2], 0) / l.length; return mean(top) - mean(low) } }

// ------------------------------------------------------------------ de un texto a la boca

test("de un texto salen sus sonidos: labios cerrados en p, b y m, redondos en o y u, y la sílaba fuerte en su sitio", () => {
  const looks = (text: string, lang: "es" | "en" = "es") => speechOf(text, { lang }).beats.map(({ mouth: m, strong }) => `${m.shut ? "P" : m.bite ? "F" : m.round > 0.6 ? (m.open > 0.4 ? "o" : "u") : m.open > 0.6 ? "a" : m.wide > 0.6 ? "i" : m.wide > 0.48 && m.open > 0.3 ? "e" : m.open ? "-" : ""}${strong ? "'" : ""}`).join("")
  assert.equal(looks("mapa"), "Pa'Pa")
  assert.equal(looks("bufón"), "PuFo'-")
  assert.equal(looks("queso"), "-e'-o")
  assert.equal(looks("guitarra"), "-i-a'-a")
  assert.equal(looks("pingüino"), "Pi--ui'-o")
  assert.equal(looks("camión"), "-aPio'-")
  assert.equal(looks("reloj"), "-e-o'-")
  assert.equal(looks("hay"), "a'i")
  assert.equal(looks("phone", "en").replaceAll("'", ""), "Fou-")
  assert.equal(looks("moon", "en"), "Pu'-")
  assert.deepEqual([spoken(0), spoken(21), spoken(116), spoken(1994), spoken(2_000_100)], ["cero", "veintiuno", "ciento dieciséis", "mil novecientos noventa y cuatro", "dos millones cien"])
  assert.equal(speechOf("Son 12").words.map((w) => w.text).join(" "), "son doce")
  assert.deepEqual([isEnglish("Hello, how are you?"), isEnglish("Hola, ¿cómo estás?"), isEnglish("What is this?"), isEnglish("Dime algo")], [true, false, true, false])
})

test("las pausas callan, el ritmo encoge, y cada palabra dice cuándo suena", () => {
  const a = speechOf("Hola. Adiós."), b = speechOf("Hola. Adiós.", { rate: 2 }), [hola, adios] = a.words
  near(b.length, a.length / 2, 0.02, "el doble de rápido")
  assert.ok(adios.start - hola.end > 0.4, "un punto es una pausa")
  assert.ok(speechOf("Hola, adiós").words[1].start - speechOf("Hola, adiós").words[0].end < 0.3, "una coma, menos")
  const hush = a.beats.filter((x) => x.t > hola.end && x.t < adios.start)
  assert.ok(hush.length >= 2 && hush.every((x) => x.mouth.open === 0), "con la boca cerrada")
  a.beats.forEach((x, i) => assert.ok(i === 0 || x.t > a.beats[i - 1].t, "en orden"))
  assert.equal(speechOf("¿?... 😀").words.length, 0)
})

// ------------------------------------------------------------------ hacerla

test("rig.face encuentra los ojos con sus iris, pone la boca a su distancia y mueve las cejas pegadas", () => {
  const { k, made } = ready(), s = k.doc.state
  assert.deepEqual(made.eyes.map((e: any) => e.objects), [["ojo-l", "iris-l"], ["ojo-r", "iris-r"]])
  assert.deepEqual(made.follow, ["ceja-l", "ceja-r"])
  near(made.mouth.at[2], 1.665 - 1.06 * 0.062, 0.002), near(made.mouth.at[0], 0, 1e-3), near(made.mouth.width, 0.82 * 0.062, 1e-3)
  assert.ok(["abre", "redonda", "cierra", "sonrisa.l", "sonrisa.r", "cejas.l", "ceno.r"].every((n) => made.morphs.includes(n)), `${made.morphs}`)
  for (const id of ["parpado.l", "parpado-bajo.r", "dientes-arriba", "dientes-abajo", "lengua"]) assert.equal(neutralMesh(s.objects.get(id)!).boundaryEdges?.().length ?? 0, 0, `${id}, cerrado`)
  // Cerrada: los dientes no asoman por fuera de los labios
  const y = Math.min(...spots(s, "dientes-arriba").map((p) => p[1]), ...spots(s, "dientes-abajo").map((p) => p[1]), ...spots(s, "lengua").map((p) => p[1]))
  assert.ok(y > made.mouth.at[1] + 1e-3, `los dientes, detrás de los labios: ${y}`)
  assert.ok(gape(k, made)(s) > 0 && gape(k, made)(s) < 0.008 * made.mouth.width, "la boca, cerrada: no se ven los dientes")
  // El fondo de la boca, a la altura de los labios y ancho, aunque la piel de ahí esté inclinada
  const m = neutralMesh(s.objects.get("cabeza")!), deep = [...new Set(Array.from({ length: m.nf }, (_, f) => (m.regionOf(f) === "boca" ? m.face(f) : [])).flat())].map((v) => m.vert(v)), W = made.mouth.width
  near((Math.min(...deep.map((p) => p[2])) + Math.max(...deep.map((p) => p[2]))) / 2, made.mouth.at[2], 0.02 * W, "el fondo, derecho")
  near(Math.max(...deep.map((p) => p[0])) - Math.min(...deep.map((p) => p[0])), 0.8 * W, 0.03 * W, "y ancho")
  assert.equal(run(k, { op: "anim.face", target: "cabeza", mood: "happy" }).warnings?.length ?? 0, 0)
  assert.match(fails(k, { op: "rig.face", target: "cabeza" }, "no_effect", "target").message, /ya tiene cara/)
})

test("lo que no puede ser se explica: arcilla, sin ojos, una boca en el aire; y se le puede decir dónde está todo", () => {
  const k = fresh()
  run(k, { op: "clay.create", name: "bola", parts: [{ name: "a", shape: "sphere", at: [0, 0, 1], radius: 0.1 }] })
  assert.equal(fails(k, { op: "rig.face", target: "bola" }, "clay_locked").example.op, "clay.bake")
  run(k, { op: "clay.bake", target: "bola" })
  assert.match(fails(k, { op: "rig.face", target: "bola" }, "not_found", "eyes").hint, /dos bolas/)
  fails(k, { op: "rig.face", target: "bola", eyes: [[0.03, -0.09, 1.03], [-0.03, -0.09, 1.03]], mouth: { at: [0, -0.6, 1], width: 0.03 } }, "not_found", "mouth")
  fails(k, { op: "anim.face", target: "bola", mood: "happy" }, "wrong_kind")
  const r = run(k, { op: "rig.face", target: "bola", eyes: [[0.03, -0.09, 1.03], [-0.03, -0.09, 1.03]], mouth: { at: [0, -0.1, 0.96], width: 0.05 }, teeth: false }).results[0]
  assert.deepEqual([r.eyes[0].painted, r.mouth.at[2], r.mouth.width, r.made], [true, 0.96, 0.05, undefined], "con los ojos pintados no hay párpados")
  fails(k, { op: "anim.face", target: "bola" }, "bad_params", "mood")
  assert.match(fails(k, { op: "anim.face", target: "bola", skin: { guiño: 1 } }, "not_found", "skin.guiño").hint, /sonrisa/)
  fails(k, { op: "anim.say", target: "bola", text: "…" }, "no_effect", "text")
})

test("en un cuerpo entero la cara sale en la cabeza, y sigue a su esqueleto", () => {
  const k = fresh()
  run(k, { op: "clay.create", name: "cuerpo", resolution: 110, blend: 0.03, mirror: "x", parts: [{ name: "craneo", shape: "ellipsoid", at: [0, 0, 1.66], radii: [0.085, 0.095, 0.12] }, { name: "torso", shape: "ellipsoid", at: [0, 0, 1.2], radii: [0.17, 0.11, 0.26] }, { name: "cuello", shape: "capsule", from: [0, 0.01, 1.4], to: [0, 0, 1.58], radius: 0.05 }, { name: "pierna", shape: "capsule", from: [0.09, 0, 0.95], to: [0.09, 0, 0.08], radius: 0.07, radius2: 0.045 }, { name: "pie", shape: "ellipsoid", at: [0.09, -0.06, 0.04], radii: [0.045, 0.13, 0.04] }, { name: "brazo", shape: "capsule", from: [0.17, 0, 1.4], to: [0.62, 0, 1.4], radius: 0.05, radius2: 0.035 }] }, { op: "clay.bake", target: "cuerpo" },
    { op: "rig.create", name: "ana", template: "biped", fit: "cuerpo", bind: ["cuerpo"] }, ...both((s, x) => [{ op: "mesh.sphere", name: `ojo ${x}`, radius: 0.018, at: [0.034 * s, -0.083, 1.68], segments: 20, rings: 12 }]))
  const r = run(k, { op: "rig.face", target: "cuerpo" }).results[0]
  assert.equal(r.id, "ana", "el que ya tenía")
  // Al cambiar los huesos se deducen los pesos otra vez
  run(k, { op: "rig.edit", target: "ana", add: [{ name: "coleta", parent: "cabeza", head: [0, 0.09, 1.7], tail: [0, 0.2, 1.6] }] })
  const own = k.doc.state.objects.get("cuerpo")!.skin!, bones = (k.doc.state.objects.get("ana") as any).rig.bones
  assert.ok(!own.w.some((w, i) => w > 0 && bones[own.idx[i]].apart), "ni los ojos ni los párpados tiran de la piel")
  near(r.mouth.at[2], 1.68 - 1.06 * 0.068, 0.002)
  const w = run(k, { op: "anim.walk", target: "ana", to: [0, -2, 0] }, { op: "anim.say", target: "ana", text: "Ya voy, ya voy" }).results, half = at(k, w[0].end / 2), eye = worldBox(half, half.objects.get("ojo-l")!), skull = (half.objects.get("ana") as any)
  const e = evalPose(skull.rig.bones, skull.rig.pose), head = m4.point(worldMatrix(half, skull), e.head[e.index.get("cabeza")!])
  near(v3.dist([(eye.min[0] + eye.max[0]) / 2, (eye.min[1] + eye.max[1]) / 2, (eye.min[2] + eye.max[2]) / 2], head), v3.dist([0.034, -0.083, 1.68], (() => { const o = k.doc.state.objects.get("ana") as any, b = o.rig.bones.find((x: any) => x.name === "cabeza"); return m4.point(worldMatrix(k.doc.state, o), b.head) })()), 1e-3, "el ojo, en su cuenca, andando")
})

// ------------------------------------------------------------------ usarla

test("abrir la boca baja la mandíbula entera con sus dientes, y deja quieto el labio de arriba", () => {
  const { k, made } = ready(), open = gape(k, made), W = made.mouth.width, z = made.mouth.at[2], lip = skinAt(k, [0, made.mouth.at[1], z + 0.12 * W]), chin = skinAt(k, [0, made.mouth.at[1] + 0.02, z - 0.8 * W]), jowl = skinAt(k, [0.48 * W, made.mouth.at[1] + 0.02, z - 0.75 * W]), brow = skinAt(k, [0, -0.09, 1.72])
  run(k, { op: "anim.face", target: "cabeza", skin: { abre: 1 }, duration: 0, blink: false })
  const a = k.doc.state, b = at(k, 0.5), teeth = (s: State, id: string) => spots(s, id).reduce((n, p) => n + p[2], 0) / spots(s, id).length
  assert.ok(open(b) > 0.45 * W && open(b) < 0.75 * W, `se abre ${open(b) / W} anchos`)
  assert.ok(Math.abs(lip(b)[2] - lip(a)[2]) < 0.08 * W, "el de arriba, casi quieto")
  assert.ok(chin(a)[2] - chin(b)[2] > 0.35 * W, "la barbilla baja")
  assert.ok(jowl(a)[2] - jowl(b)[2] > 0.85 * (chin(a)[2] - chin(b)[2]), "y sus lados con ella: es un hueso, no una punta")
  assert.ok(v3.dist(brow(a), brow(b)) < 1e-6, "la frente, no")
  assert.ok(teeth(a, "dientes-abajo") - teeth(b, "dientes-abajo") > 0.35 * W, "los de abajo bajan")
  near(teeth(a, "dientes-arriba"), teeth(b, "dientes-arriba"), 1e-9, "los de arriba, no")
})

test("cada gesto hace lo suyo: la sonrisa sube las comisuras, el ceño junta las cejas, un lado no toca el otro", () => {
  const { k, made } = ready(), W = made.mouth.width, [, y, z] = made.mouth.at, corner = skinAt(k, [W / 2, y, z]), other = skinAt(k, [-W / 2, y, z]), brow = skinAt(k, [0.018, -0.094, 1.695], "ceja-l"), a = k.doc.state
  const put = (skin: object, start: number) => run(k, { op: "anim.face", target: "cabeza", skin, start, duration: 0.1, blink: false })
  put({ sonrisa: 1 }, 0), put({ "sonrisa.l": 1 }, 1), put({ triste: 1 }, 2), put({ ceno: 1 }, 3), put({ cejas: 1 }, 4)
  assert.ok(corner(at(k, 0.5))[2] - corner(a)[2] > 0.1 * W && corner(at(k, 0.5))[0] > corner(a)[0], "sube y se abre")
  near(other(at(k, 0.5))[2] - other(a)[2], corner(at(k, 0.5))[2] - corner(a)[2], 0.02 * W, "las dos igual")
  assert.ok(Math.abs(other(at(k, 1.5))[2] - other(a)[2]) < 0.02 * W && corner(at(k, 1.5))[2] - corner(a)[2] > 0.1 * W, "de un lado")
  assert.ok(corner(a)[2] - corner(at(k, 2.5))[2] > 0.08 * W, "triste, bajan")
  assert.ok(brow(at(k, 3.5))[2] < brow(a)[2] - 3e-3 && brow(at(k, 3.5))[0] < brow(a)[0] - 1e-3, "el ceño baja y junta la ceja")
  assert.ok(brow(at(k, 4.5))[2] > brow(a)[2] + 4e-3, "y levantarlas, la sube")
  assert.deepEqual(spreadOut({ sonrisa: 0.5, "sonrisa.l": 1, nada: 1 }, new Set(["sonrisa.l", "sonrisa.r"])), { on: { "sonrisa.l": 1, "sonrisa.r": 0.5 }, lost: ["nada"] })
})

test("los párpados cerrados tapan el ojo entero; abiertos dejan ver el iris; y van por fuera de él a mitad", () => {
  const { k } = ready()
  ;[0, 0.5, 1].forEach((x, i) => run(k, { op: "anim.face", target: "cabeza", lids: [x, x], start: i, duration: 0.05, blink: false }))
  /** Cuánta cara del ojo queda a la vista, mirando de frente. */
  const seen = (t: number): number => {
    const s = at(k, t), lids = [...spots(s, "parpado.l"), ...spots(s, "parpado-bajo.l")], up = spots(s, "parpado.l"), low = spots(s, "parpado-bajo.l")
    for (const p of lids) assert.ok(v3.dist(p, EYE) < 0.0166, "pegados al ojo")
    const front = (l: Vec3[]) => l.filter((p) => v3.dist(p, EYE) > 0.0155 && p[1] < EYE[1] - 0.004 && Math.abs(p[0] - EYE[0]) < 0.003).map((p) => p[2] - EYE[2])
    return Math.min(...front(up)) - Math.max(...front(low))
  }
  assert.ok(seen(0.5) > 0.013, `abierto: ${seen(0.5)}`)
  assert.ok(seen(1.5) > 0.003 && seen(1.5) < 0.6 * seen(0.5), `a medias: ${seen(1.5)}`)
  assert.ok(seen(2.5) < 0.0012, `cerrado: ${seen(2.5)}`)
  near(SHUT.upper - SHUT.lower, 64, 1e-9, "entre los dos, lo que hay abierto")
  assert.equal(lidMesh({ at: EYE, r: 0.015, side: 1 }, true).nf > 100, true)
})

test("habla sin perder la sonrisa: labios juntos en la m, abiertos en la a, y las palabras a su hora", () => {
  const { k, made } = ready(), open = gape(k, made), W = made.mouth.width, corner = skinAt(k, [W / 2, made.mouth.at[1], made.mouth.at[2]]), a = k.doc.state
  run(k, { op: "anim.face", target: "cabeza", mood: "happy" })
  const one = run(k, { op: "anim.say", target: "cabeza", text: "Mapa mamá", start: 1, gestures: false }).results[0], beats = speechOf("Mapa mamá").beats
  for (const b of beats.slice(0, -1)) {
    const g = open(at(k, 1 + b.t)) / W
    if (b.mouth.shut) assert.ok(g < 0.03, `a los ${b.t} s, la m: ${g}`)
    if (b.mouth.open > 0.6) assert.ok(g > 0.3, `a los ${b.t} s, la a: ${g}`)
  }
  assert.ok(corner(at(k, one.end - 0.02))[2] - corner(a)[2] > 0.08 * W, "sigue sonriendo")
  near(open(at(k, one.end + 0.1)), open(at(k, 0.9)), 1e-4, "al acabar, como estaba")
  assert.deepEqual(one.words.map((w: any) => w.text), ["mapa", "mamá"])
  // Otra frase va detrás; con el mismo nombre, la sustituye; y casada con una voz de tantos segundos
  const two = run(k, { op: "anim.say", target: "cabeza", text: "Sí" }).results[0]
  near(two.start, one.end, 1e-3)
  assert.match(run(k, { op: "anim.say", target: "cabeza", text: "No", start: 1.1, name: "encima" }).warnings.join(), /Se pisa/)
  const fit = run(k, { op: "anim.say", target: "cabeza", text: "Uno, dos, tres", start: 9, duration: 3, name: "cuenta" }).results[0]
  near(fit.end - fit.start, 3, 0.01, "dura lo que se pide")
  const again = run(k, { op: "anim.say", target: "cabeza", text: "Cuatro", name: "cuenta" }).results[0]
  near(again.start, 9, 1e-6, "sigue empezando cuando empezaba")
  assert.equal((k.doc.state.objects.get(made.id) as any).motion.plays.filter((p: any) => p.part === "dice cuenta").length, 1)
  assert.ok(timeLength(k.doc.state) < 12, "parpadear no alarga la escena")
})

test("parpadea de vez en cuando, los ojos llegan antes que la cabeza a lo que mira y no se salen de su sitio", () => {
  const { k, made } = ready(), front = (s: State, bone: string): Vec3 => { const o = s.objects.get(made.id) as any, e = evalPose(o.rig.bones, o.rig.pose), i = e.index.get(bone)!; return v3.norm(v3.sub(e.tail[i], e.head[i])) }
  run(k, { op: "anim.face", target: "cabeza", mood: "neutral" })
  const lid = (t: number) => front(at(k, t), "parpado.l")[2]
  let blinks = 0, was = false
  for (let t = 0; t < 27; t += 0.04) { const shut = lid(t) < -0.55; if (shut && !was) blinks++; was = shut }
  assert.ok(blinks >= 5 && blinks <= 14, `parpadea ${blinks} veces en 27 s`)
  run(k, { op: "mesh.sphere", name: "mosca", radius: 0.01, at: [0.7, -0.7, 1.9] }, { op: "anim.pose", target: made.id, bones: { cabeza: { lookAt: "mosca" } }, start: 28, end: 29 })
  const yaw = (d: Vec3) => (Math.atan2(d[0], -d[1]) * 180) / Math.PI, eye = (t: number) => yaw(front(at(k, t), "ojo.l")), want = (t: number) => { const s = at(k, t), b = worldBox(s, s.objects.get("ojo-l")!), c = v3.scale(v3.add(b.min, b.max), 0.5); return yaw(v3.sub([0.7, -0.7, 1.9], c)) }
  near(eye(31), want(31), 1.5, "acaba mirándola")
  const skull = (t: number): number => { const s = at(k, t), o = s.objects.get(made.id) as any, e = evalPose(o.rig.bones, o.rig.pose), i = e.index.get("parpado-bajo.l")!; return yaw(v3.norm(v3.sub(e.tail[i], e.head[i]))) }
  assert.ok(skull(28.3) < 0.45 * skull(31) && eye(28.3) - skull(28.3) > 8, `los ojos salen antes: ${eye(28.3)}, y la cabeza ${skull(28.3)}`)
  const s = at(k, 31), b = worldBox(s, s.objects.get("ojo-l")!), o = s.objects.get(made.id) as any, e = evalPose(o.rig.bones, o.rig.pose), c = m4.point(worldMatrix(s, o), e.head[e.index.get("ojo.l")!])
  assert.ok(v3.dist(v3.scale(v3.add(b.min, b.max), 0.5), c) < 1e-4, "gira sobre su centro")
})

test("se guarda, se abre y se exporta con todo", async () => {
  const { k, made } = ready()
  run(k, { op: "anim.face", target: "cabeza", mood: "angry" }, { op: "anim.say", target: "cabeza", text: "¡Fuera de aquí!", start: 0.5 })
  const p = JSON.stringify(spots(at(k, 0.9), "cabeza").slice(0, 900).flat().map((x) => Math.round(x * 1e5)))
  await k.io({ action: "save", file: "cara" } as any)
  const b = fresh()
  mkdirSync(join(b.root, "proyectos"), { recursive: true })
  cpSync(join(k.root, "proyectos"), join(b.root, "proyectos"), { recursive: true })
  await b.io({ action: "open", file: "cara" } as any)
  assert.equal(JSON.stringify(spots(at(b, 0.9), "cabeza").slice(0, 900).flat().map((x) => Math.round(x * 1e5))), p)
  assert.ok((b.doc.state.objects.get(made.id) as any).rig.bones.filter((x: any) => x.apart).length === 6)
  const out = (await k.io({ action: "export", file: "cara", format: "glb" } as any)) as any
  assert.ok(out.bytes > 1000 || out.size > 1000 || out.file, JSON.stringify(out).slice(0, 200))
  // Añadir un hueso a mano no rehace los pesos de los párpados
  run(k, { op: "rig.edit", target: made.id, add: [{ name: "coleta", parent: "cabeza", head: [0, 0.1, 1.7], tail: [0, 0.2, 1.6] }] })
  assert.equal(k.doc.state.objects.get("parpado.l")!.skin!.bone, "parpado.l")
})

test("todas las caras con nombre se notan y ninguna deja la piel del revés", () => {
  const { k } = ready(), names = Object.keys(MOODS), rest = spots(k.doc.state, "cabeza"), before = neutralMesh(k.doc.state.objects.get("cabeza")!).faceNormals()
  names.forEach((mood, i) => run(k, { op: "anim.face", target: "cabeza", mood, start: i, duration: 0.05, blink: false }))
  const seen = names.map((_, i) => { const s = at(k, i + 0.5); return { p: spots(s, "cabeza"), n: evaluatedMesh(s.objects.get("cabeza")!).faceNormals(), lids: spots(s, "parpado.l") } })
  seen.forEach((x, i) => {
    const moved = Math.max(...x.p.map((p, v) => v3.dist(p, rest[v])))
    if (names[i] !== "neutral") assert.ok(moved > 2e-3 || names[i] === "asleep", `${names[i]} mueve ${moved}`)
    let turned = 0
    for (let f = 0; f < before.length; f += 3) if (before[f] * x.n[f] + before[f + 1] * x.n[f + 1] + before[f + 2] * x.n[f + 2] < -0.3) turned++
    assert.ok(turned < 0.004 * (before.length / 3), `${names[i]}: ${turned} caras del revés`)
  })
  for (let i = 0; i < names.length; i++) for (let j = 0; j < i; j++) assert.ok(Math.max(...seen[i].p.map((p, v) => v3.dist(p, seen[j].p[v])), ...seen[i].lids.map((p, v) => v3.dist(p, seen[j].lids[v]))) > 1e-3, `${names[i]} y ${names[j]} son iguales`)
  assert.equal(slit(1).length, 36)
  assert.ok(teethMesh({ eyes: [], mouth: { at: [0, 0, 0], width: 1 }, gap: 1, back: 2 }, true).nf > 200)
  assert.ok(Object.keys(fieldsOf({ eyes: [{ at: [0, 0, 1], r: 0.2, side: 0 }], mouth: { at: [0, 0, 0], width: 1 }, gap: 1, back: 2 })).includes("cejas"), "un cíclope tiene una sola ceja")
})

test("una animación que se suma no tapa: los giros se componen, los gestos se añaden y los pies no la cuentan", () => {
  const turn = (deg: number) => ({ q: qaxis([1, 0, 0], deg) }), base = { cabeza: turn(30), brazo: turn(10) }, none = { faces: {}, bones: null }
  const deg = (q: any) => (2 * Math.atan2(q[0], q[3]) * 180) / Math.PI
  const pose = mixPoses(base, [{ ...none, pose: { cabeza: turn(20) }, weight: 0.5, adds: true }])
  near(deg(pose.cabeza.q), 40, 1e-9), near(deg(pose.brazo.q), 10, 1e-9)
  near(deg(mixPoses(base, [{ ...none, pose: { cabeza: turn(20) }, weight: 1 }]).cabeza.q), 20, 1e-9, "sin sumarse, tapa")
  assert.deepEqual(mixPoses(base, [{ ...none, pose: { cabeza: turn(20) }, weight: 1, bones: new Set(["brazo"]), adds: true }]), base, "solo en sus huesos")
  const face = (a: object, more = {}) => ({ pose: {}, faces: { cara: a } as any, weight: 1, bones: null, ...more }), mixed = mixFaces([face({ abre: 0.5, risa: 1 }), face({ abre: 0.4, cierra: 1 }, { weight: 0.5, adds: true })], () => ({})).cara
  near(mixed.abre, 0.7, 1e-12), near(mixed.risa, 1, 1e-12), near(mixed.cierra, 0.5, 1e-12)
  near(mixFaces([face({ abre: 0.4 }, { adds: true })], () => ({ abre: 0.1 })).cara.abre, 0.5, 1e-12, "sobre lo que ya llevaba puesto")
  assert.deepEqual(sharesOf([{ weight: 1, bones: null }, { weight: 1, bones: null, adds: true }], "pie"), { base: 0, each: [1, 0] })
})

test("una cara desde el segundo 0 ya está puesta en el segundo 0; más tarde, o si se pide, llega fundiéndose", () => {
  const { k, made } = ready(), open = gape(k, made), rest = open(at(k, 0))
  run(k, { op: "anim.face", target: "cabeza", skin: { abre: 1 }, blink: false })
  const full = open(at(k, 1))
  assert.ok(full > rest + 0.005, `${rest} → ${full}`)
  near(open(at(k, 0)), full, 1e-6, "en el segundo 0")
  // Y si se quita, se va fundiéndose, como siempre
  const goes = ready(), mouth = gape(goes.k, goes.made)
  run(goes.k, { op: "anim.face", target: "cabeza", skin: { abre: 1 }, blink: false, until: 1 })
  near(mouth(at(goes.k, 0)), full, 1e-6, "puesta")
  assert.ok(mouth(at(goes.k, 1.1)) > rest + 0.001 && mouth(at(goes.k, 1.1)) < full - 0.0005, `a medio irse: ${mouth(at(goes.k, 1.1))}`)
  near(mouth(at(goes.k, 1.4)), rest, 1e-6, "ida")
  const slow = ready()
  run(slow.k, { op: "anim.face", target: "cabeza", skin: { abre: 1 }, blink: false, duration: 0.4 })
  near(gape(slow.k, slow.made)(at(slow.k, 0)), rest, 1e-6, "con duration, funde")
  const late = ready()
  run(late.k, { op: "anim.face", target: "cabeza", skin: { abre: 1 }, blink: false, start: 1 })
  const g = gape(late.k, late.made)
  near(g(at(late.k, 1)), rest, 1e-6, "al empezar")
  assert.ok(g(at(late.k, 1.17)) > rest + 0.001 && g(at(late.k, 1.17)) < full - 0.001, "a medio camino")
})
