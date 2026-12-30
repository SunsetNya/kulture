// Rodar un vídeo: qué se rueda si no se dice nada, que la cámara no dé tumbos, que lo que se cuenta sin verlo sea verdad, y que un
// trabajo largo se pueda parar, retomar y compartir con otros.

import { test, after } from "node:test"
import assert from "./asegura.ts"
import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, existsSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Kulture } from "../src/engine.ts"
import type { State } from "../src/core/doc.ts"
import { posesKept, worldBox, worldMatrix } from "../src/core/doc.ts"
import { eyeOf, onImage } from "../src/core/eye.ts"
import { boxCenter, v3, type Vec3 } from "../src/math/vec.ts"
import { readImage } from "../src/io/image.ts"
import { createRenderer } from "../src/render/render.ts"
import { packScene } from "../src/render/scene.ts"
import { type Shot, planShot, rateOf, turned } from "../src/video/shot.ts"
import { coverOf, readMP4 } from "../src/video/mp4.ts"
import { encodePNG } from "../src/look/png.ts"
import { Shoot } from "../src/video/shoot.ts"
import { Watch } from "../src/video/watch.ts"

const open: { close(): Promise<void> }[] = [], roots: string[] = []
after(async () => {
  for (const x of open) await x.close()
  for (const r of roots) rmSync(r, { recursive: true, force: true })
})
const fresh = () => {
  roots.push(mkdtempSync(join(tmpdir(), "kulture-rodaje-")))
  const k = new Kulture(roots.at(-1)!)
  open.push(k)
  return k
}
const run = (k: Kulture, ...ops: object[]) => {
  const r = k.do({ ops } as any) as any
  assert.ok(r.ok, JSON.stringify(r.error))
  return r
}
const plan = (state: State, video: unknown, more: object = {}): Shot => planShot(state, video, { camera: null, view: { azimuth: 35, elevation: 22 }, aspect: 16 / 9, ...more })
/** Cuántos fotogramas dice llevar un MP4, y por dónde se puede empezar a ver. */
const framesIn = (b: Buffer): number => b.readUInt32BE(b.indexOf("stsz") + 12)
const near = (a: number, b: number, e: number, why: string) => assert.ok(Math.abs(a - b) <= e, `${why}: ${a} y ${b}`)

test("sin decir nada: la escena entera, o una vuelta alrededor si nada se mueve", () => {
  const k = fresh()
  run(k, { op: "mesh.box", name: "caja", size: [1, 0.5, 0.4], at: [0, 0, 0.2] })
  const turn = plan(k.doc.state, true)
  assert.deepEqual([turn.turn, turn.frames, turn.loop, turn.from, turn.to], [360, 144, true, 0, 6])
  assert.match(turn.notes[0], /vuelta alrededor/)
  assert.throws(() => plan(k.doc.state, { turntable: false }), /Nada se mueve/)
  // Media vuelta no empalma, y lleva un fotograma más: el del final
  const half = plan(k.doc.state, { turntable: 180, seconds: 2, fps: 30 })
  assert.deepEqual([half.turn, half.frames, half.loop], [180, 61, false])

  run(k, { op: "anim.tween", target: "caja", move: [2, 0, 0], start: 0, end: 3 })
  const walk = plan(k.doc.state, true)
  assert.deepEqual([walk.turn, walk.from, walk.to, walk.frames, walk.loop, [...walk.cast.keys()]], [0, 0, 3, 73, false, ["caja"]])
  assert.deepEqual([plan(k.doc.state, { from: 1, to: 2, fps: 10 }).frames, plan(k.doc.state, { from: 1, to: 2, fps: 10 }).time(10)], [11, 2])
  assert.match(plan(k.doc.state, { to: 5 }).notes[0], /acaba en el segundo 3/)
  // Una rueda que no para sigue girando: no hay nada que avisar, y dos vueltas suyas empalman
  run(k, { op: "mesh.box", name: "rueda", size: 0.3, at: [0, 3, 0.2] }, { op: "anim.tween", target: "rueda", turn: 360, axis: "x", loop: true, ease: "linear", duration: 1.5 })
  assert.deepEqual(plan(k.doc.state, { from: 3, to: 6 }).notes, [])
  assert.equal(plan(k.doc.state, { from: 3, to: 6 }).loop, true)
  run(k, { op: "object.delete", target: "rueda" })
  // Lo que vuelve a donde estaba se puede repetir
  run(k, { op: "anim.delete", target: "caja", all: true }, { op: "anim.tween", target: "caja", move: [2, 0, 0], start: 0, end: 3, back: true })
  assert.equal(plan(k.doc.state, true).loop, true)
  assert.equal(plan(k.doc.state, { to: 1.5 }).loop, false)

  assert.deepEqual([rateOf(24), rateOf(23.976), rateOf(29.97), rateOf(12.5)], [[24, 1], [24000, 1001], [30000, 1001], [12500, 1000]])
  for (const [v, why] of [[{ fps: 0 }, /fotogramas por segundo/], [{ from: 2, to: 1 }, /después de/], [{ duration: 3 }, /Parámetro desconocido "video.duration"/], [{ to: 2, seconds: 2 }, /de dos maneras/], [{ to: 9999 }, /fotogramas; caben/], ["si", /`video` es true/]] as const)
    assert.throws(() => plan(k.doc.state, v), why)
})

test("la vuelta es la del plato: da lo mismo que girar la pieza con la cámara y las luces quietas", async () => {
  const k = fresh()
  run(k, { op: "mesh.box", name: "ele", size: [1.2, 0.4, 0.3], at: [0.2, 0, 0.15] }, { op: "mesh.box", name: "palo", size: [0.3, 0.3, 0.8], at: [-0.3, 0.1, 0.5] }, { op: "light.create", name: "foco", type: "area", at: [2, -2, 2.5], lookAt: [0, 0, 0.3], power: 20 }, { op: "scene.environment", preset: "sky", sunElevation: 25, sunAzimuth: -60 },
    { op: "camera.create", name: "cam", at: [1.5, -3, 1.6], lookAt: [0.3, 0, 0.3], active: true }, { op: "mesh.sphere", name: "lampara", radius: 0.1, at: [0.5, 0.5, 0.6] }, { op: "light.create", name: "bombilla", type: "point", at: [0.5, 0.5, 0.8], power: 5 }, { op: "object.parent", target: "bombilla", parent: "lampara" })
  const about: Vec3 = [0, 0, 0], camera = turned(k.doc.state, about, 40)
  // La misma foto, girando lo que se retrata
  run(k, { op: "object.empty", name: "plato", at: about }, { op: "object.parent", target: ["ele", "palo", "lampara"], parent: "plato" }, { op: "object.transform", target: "plato", rotate: [0, 0, -40] })
  const plate = k.doc.state, r = createRenderer({ threads: 0 }), W = 48, H = 36
  open.push(r)
  const shoot = async (s: State): Promise<Uint8Array> => (await r.frame(packScene(s, { width: W, height: H }).scene, { samples: 48, maxSeconds: 0, denoise: false, develop: { exposure: 0, tone: "neutral", background: "#000000", floor: false } }))!.rgba
  const [a, b, c] = [await shoot(camera), await shoot(plate), await shoot(turned(k.doc.state, about, 40))]
  const apart = (x: Uint8Array, y: Uint8Array): number => x.reduce((s, v, i) => s + Math.abs(v - y[i]), 0) / x.length
  // Con el cielo sin girar se apartaría 1,3
  assert.ok(apart(a, b) < 0.7, `se parecen: ${apart(a, b)}`)
  assert.ok(apart(b, c) > 6, `y girar cambia la foto: ${apart(b, c)}`)
  // La bombilla va con su lámpara, no con la cámara
  const at = (s: State, id: string): Vec3 => { const w = worldMatrix(s, s.objects.get(id)!); return [w[12], w[13], w[14]] }
  assert.deepEqual(at(camera, "bombilla").map((v) => Math.round(v * 1e6)), [0.5, 0.5, 0.8].map((v) => Math.round(v * 1e6)))
  assert.ok(v3.dist(at(camera, "foco"), [2, -2, 2.5]) > 1)
  // Y a donde mira la cámara, que es donde enfoca, gira con ella
  const aim = camera.objects.get("cam")!.camera!.aim!, a40 = (40 * Math.PI) / 180
  assert.ok(v3.dist(aim, [0.3 * Math.cos(a40), 0.3 * Math.sin(a40), 0.3]) < 1e-9, `${aim}`)
})

test("dentro de una habitación gira la cámara sola: el sol sigue entrando por su ventana", () => {
  const k = fresh()
  run(k, { op: "mesh.box", name: "suelo", size: [6, 6, 0.1], at: [0, 0, -0.05] }, { op: "mesh.box", name: "pared", size: [0.1, 6, 3], at: [3, 0, 1.5] }, { op: "mesh.box", name: "mesa", size: [1, 1, 0.7], at: [0, 0, 0.35] }, { op: "light.create", name: "sol", type: "sun", at: [9, 0, 9], lookAt: [0, 0, 0] })
  const at = (s: State, id: string): number[] => [...worldMatrix(s, s.objects.get(id)!)].map((v) => Math.round(v * 1e6) / 1e6), turn = { turntable: 90, seconds: 1 }, lights = (p: Shot): boolean => { const s = p.at(p.frames - 1).state; return JSON.stringify(at(s, "sol")) !== JSON.stringify(at(k.doc.state, "sol")) || s.scene.environment.rotation !== 0 }
  run(k, { op: "camera.create", name: "dentro", at: [0, -2, 1.5], lookAt: [0, 0, 0.5] }, { op: "camera.create", name: "fuera", at: [0, -9, 5], lookAt: [0, 0, 0.5] })
  const inside = plan(k.doc.state, turn, { camera: "dentro" }), outside = plan(k.doc.state, turn, { camera: "fuera" })
  assert.deepEqual([lights(inside), lights(outside)], [false, true])
  assert.match(inside.notes.join(), /dentro de la escena/)
  assert.deepEqual(outside.notes, [])
  // Un cuarto de vuelta alrededor de lo que hay
  const c = inside.at(inside.frames - 1).state, about = boxCenter({ min: [-3, -3, -0.1], max: [3.05, 3, 3] })
  assert.ok(v3.dist(at(c, "dentro").slice(12, 15) as Vec3, [about[0] + 2 + about[1], about[1] - about[0], 1.5]) < 0.6, `${at(c, "dentro").slice(12, 15)}`)
})

test("sin cámara, el encuadre vale para todo el plano, y con `focus` va con quien se aleja sin dar tumbos", () => {
  const k = fresh()
  run(k, { op: "mesh.box", name: "caja", size: [0.4, 0.2, 1], at: [0, 0, 0.5] }, { op: "mesh.sphere", name: "poste", radius: 0.2, at: [6, 1, 0.2] }, { op: "anim.tween", target: "caja", move: [8, 0, 0], start: 0, end: 4, ease: "linear" }, { op: "anim.tween", target: "caja", move: [0, 0, 0.12], start: 0, end: 0.4, back: true, repeat: 10, name: "salta" })
  const corners = (s: State, id: string): Vec3[] => { const b = worldBox(s, s.objects.get(id)!); return Array.from({ length: 8 }, (_, i) => [i & 1 ? b.max[0] : b.min[0], i & 2 ? b.max[1] : b.min[1], i & 4 ? b.max[2] : b.min[2]]) }
  const wide = plan(k.doc.state, true)
  assert.equal(wide.follows, false)
  const first = wide.at(0).eye!
  for (let i = 0; i < wide.frames; i += 8) {
    const { state, eye } = wide.at(i)
    assert.deepEqual(eye, first, "la cámara no se mueve")
    for (const p of corners(state, "caja")) { const [x, y] = onImage(eye!, p); assert.ok(x > 0 && x < 1 && y > 0 && y < 1, `fotograma ${i}: ${x}, ${y}`) }
  }
  const with_ = plan(k.doc.state, true, { focus: ["caja"] })
  assert.ok(with_.follows)
  const path = Array.from({ length: with_.frames }, (_, i) => with_.at(i)), eyes = path.map((p) => p.eye!.eye)
  assert.ok(v3.dist(eyes[0], eyes.at(-1)!) > 6, "va con ella")
  path.forEach(({ state, eye }, i) => { const [x, y] = onImage(eye!, boxCenter(worldBox(state, state.objects.get("caja")!))); assert.ok(Math.abs(x - 0.5) < 0.2 && Math.abs(y - 0.5) < 0.12, `fotograma ${i}: ${x}, ${y}`) })
  // Y no copia los saltitos: la altura de la cámara casi no cambia, y nunca acelera de golpe
  const jolt = Math.max(...eyes.slice(2).map((e, i) => v3.len(v3.add(v3.sub(e, v3.scale(eyes[i + 1], 2)), eyes[i]))))
  assert.ok(jolt < 0.006, `tirón de ${jolt} m entre fotogramas`)
  // La vuelta alrededor de algo alargado: que quepa también de lado
  run(k, { op: "anim.delete", target: "caja", all: true })
  const turn = plan(k.doc.state, true, { view: { azimuth: 90, elevation: 10 } })
  for (let i = 0; i < turn.frames; i += 6) { const { state, eye } = turn.at(i); for (const id of ["caja", "poste"]) for (const p of corners(state, id)) { const [x, y] = onImage(eye!, p); assert.ok(x > 0 && x < 1 && y > 0 && y < 1, `vuelta, ${i}: ${x}, ${y}`) } }
})

test("cortes: cada plano por su cámara, con su exposición, y un corte no es un salto", async () => {
  const k = little()
  run(k, { op: "camera.create", name: "general", at: [1, -5, 2], lookAt: [0.7, 0, 0.3], active: true }, { op: "camera.create", name: "detalle", at: [2, -1.5, 0.6], lookAt: [0.8, 0, 0.3] }, { op: "camera.create", name: "noche", at: [0.5, 3, 1], lookAt: [0.7, 0, 0.3] }, { op: "scene.environment", strength: 0.03 }, { op: "scene.set", background: "#101418" })
  const named = (ref: unknown): string => (k.doc.state.objects.get(String(ref))?.camera ? String(ref) : assert.fail(`no hay ${ref}`)), cuts = [{ at: 0.9, camera: "noche" }, { at: 0.5, camera: "detalle" }], p = plan(k.doc.state, { cuts }, { camera: "general", named })
  assert.deepEqual(p.cuts, [{ frame: 12, camera: "detalle" }, { frame: 22, camera: "noche" }])
  assert.deepEqual([0, 11, 12, 21, 22, 30].map((i) => p.at(i).camera), ["general", "general", "detalle", "detalle", "noche", "noche"])
  // Sin cámara de partida, el primer plano es un encuadre propio
  const own = plan(k.doc.state, { cuts }, { named })
  assert.deepEqual([!!own.at(3).eye, own.at(3).camera, own.at(12).eye, own.at(12).camera], [true, null, null, "detalle"])
  for (const [bad, why] of [[[{ at: 0, camera: "detalle" }], /Para empezar por otra cámara/], [[{ at: 9, camera: "detalle" }], /fuera del vídeo/], [{ at: 1 }, /en qué segundo/]] as const) assert.throws(() => plan(k.doc.state, { cuts: bad }, { camera: "general", named }), why)
  assert.throws(() => plan(k.doc.state, { cuts, turntable: true }, { camera: "general", named }), /no lleva cortes/)

  const r: any = await k.render({ video: { cuts }, ...FAST, samples: 8, exposure: "auto" })
  assert.equal(r.status, "done", JSON.stringify(r.info))
  assert.deepEqual(r.info.cuts, [{ at: 0.5, camera: "detalle" }, { at: 0.917, camera: "noche" }])
  // A contraluz hace falta más luz que de frente
  assert.equal(r.info.exposure.ev.length, 3)
  assert.ok(r.info.exposure.ev[2] > r.info.exposure.ev[0] + 0.5, JSON.stringify(r.info.exposure))
  assert.deepEqual(r.info.problems.filter((x: any) => x.what === "salta"), [])
  // Y se usa: el último plano es el mismo que si se le pide esa exposición a mano
  const by: any = await k.render({ video: { cuts }, ...FAST, samples: 8, exposure: r.info.exposure.ev[2] }), last = async (job: string): Promise<Buffer> => ((await k.render({ job, times: [1.2] })) as any).png
  assert.equal(Buffer.compare(await last(r.job), await last(by.job)), 0)
  // Por cada corte se puede empezar a ver
  const mp4 = readFileSync(r.file), at = mp4.indexOf("stss") + 4
  assert.deepEqual(Array.from({ length: mp4.readUInt32BE(at + 4) }, (_, i) => mp4.readUInt32BE(at + 8 + i * 4) - 1), [0, 12, 22])
  // Parado a medias, sigue por el último corte
  const first: any = await k.render({ video: { cuts }, ...FAST, samples: 2, wait: 0 })
  let half: any
  do half = await k.render({ job: first.job, wait: 0.01 })
  while (half.info.video.frames.done < 24)
  const n = ((await k.render({ job: first.job, cancel: true, wait: true })) as any).info.video.frames.done
  assert.ok(n < 31, `ya había acabado: ${n}`)
  assert.match((((await k.render({ video: { cuts }, ...FAST, samples: 2 })) as any).info.warnings ?? []).join(" "), /22 fotogramas ya estaban hechos/)
})

/** Un vídeo de mentira: una mancha que se mueve sobre un fondo. `paint(i)`: su sitio, su luz y la del fondo. */
function watched(frames: number, paint: (i: number) => { x: number; light?: number; back?: number; grain?: number }, seen: (i: number) => { px: [number, number, number, number]; pixels: number } | null = () => null): Watch {
  const w = 160, h = 90, watch = new Watch(w, h, frames)
  for (let i = 0; i < frames; i++) {
    const { x, light = 220, back = 90, grain = 0 } = paint(i), px = new Uint8Array(w * h * 3)
    let s = i * 7919 + 1
    for (let p = 0; p < w * h; p++) {
      const on = Math.hypot((p % w) - x, Math.floor(p / w) - 45) < 12
      // Manchas de ruido del tamaño que deja un filtro
      if (grain && p % 16 === 0) s = (Math.imul(s ^ Math.floor(p / w / 12), 1103515245) + 12345) | 0
      px.fill(Math.max(0, Math.min(255, (on ? light : back) + (grain ? (((s >>> 16) & 255) / 255 - 0.5) * grain : 0))), p * 3, p * 3 + 3)
    }
    const c = seen(i)
    watch.add(i / 24, px, 3, c ? [{ id: "bola", ...c }] : [])
  }
  return watch
}
const kinds = (w: Watch, loop = false): string[] => w.report({ fps: 24, loop }).problems.map((p) => p.what)

test("lo que se cuenta de un vídeo sin verlo: saltos, parpadeo, quién se sale, y nada cuando está bien", () => {
  const smooth = watched(48, (i) => ({ x: 20 + i * 2.5 }))
  assert.deepEqual(kinds(smooth), [])
  // Al repetirlo sí se nota: acaba al otro lado
  assert.deepEqual(kinds(smooth, true), ["no empalma"])
  assert.deepEqual(kinds(watched(48, (i) => ({ x: 80 + 30 * Math.sin((i / 48) * 2 * Math.PI) })), true), [])

  // Lo mismo, avisando de que ahí se cambia de cámara
  const cut = new Watch(160, 90, 48, [30]), moved = watched(48, (i) => ({ x: (i < 30 ? 20 : 60) + i }))
  moved.notes.forEach((n, i) => cut.push(n, moved.thumbs[i]))
  assert.deepEqual(kinds(cut), [])
  const jump = watched(48, (i) => ({ x: (i < 30 ? 20 : 60) + i })).report({ fps: 24, loop: false }).problems
  assert.deepEqual(jump.map((p) => [p.what, p.t]), [["salta", 1.25]])
  const blink = watched(48, (i) => ({ x: 20 + i * 2, grain: 14 })).report({ fps: 24, loop: false, more: { quality: "normal" } }).problems
  assert.deepEqual(blink.map((p) => [p.what, p.try]), [["parpadea", { quality: "normal" }]])
  const night = watched(48, (i) => ({ x: 20 + i * 2, back: i > 20 && i < 31 ? 2 : 90, light: i > 20 && i < 31 ? 6 : 220 })).report({ fps: 24, loop: false, ev: 0.5 }).problems.filter((p) => p.what === "oscuro")
  assert.deepEqual(night.map((p) => [p.t, p.to, p.try]), [[0.875, 1.25, { exposure: 2 }]])
  assert.deepEqual(kinds(watched(72, (i) => ({ x: 20 + Math.min(i, 24) * 3 }))), ["quieto"])

  // La bola: entera, cortada por la derecha y fuera
  const leaves = watched(48, (i) => ({ x: 100 + i * 2 }), (i) => { const x = 100 + i * 2; return x - 12 >= 160 ? null : { px: [x - 12, 33, Math.min(159, x + 12), 57], pixels: x + 12 > 159 ? 200 : 450 } }).report({ fps: 24, loop: false }).problems
  assert.deepEqual(leaves.filter((p) => p.objects).map((p) => [p.what, p.t, p.to, p.objects]), [["cortado", 1, 1.458, ["bola"]], ["fuera del cuadro", 1.5, 1.958, ["bola"]]])
  assert.deepEqual(kinds(watched(12, (i) => ({ x: 50 + i }), () => ({ px: [0, 0, 0, 0], pixels: 0 }))), ["no se ve"])
})

test("la hoja: el primero, el último y los de en medio repartidos por lo que cambia", () => {
  // Medio vídeo quieto y luego acción
  const w = watched(80, (i) => ({ x: 20 + Math.max(0, i - 40) * 3 })), pick = w.chosen(8)
  assert.deepEqual([pick.length, pick[0], pick.at(-1)], [8, 0, 79])
  assert.ok(pick.filter((i) => i > 40).length >= 5, `${pick}`)
  assert.ok(pick.some((i) => i > 0 && i <= 40), `también un poco de lo quieto: ${pick}`)
  assert.deepEqual(watched(3, () => ({ x: 9 })).chosen(8), [0, 1, 2])
  assert.deepEqual(w.nearest([0.5, 0.51, 3]), [12, 72])
  // La de un vídeo larguísimo cabe en memoria
  assert.ok(new Watch(1920, 1080, 7200).tw * new Watch(1920, 1080, 7200).th * 3 * 7200 <= 96e6)
})

const FAST = { samples: 2, threads: 0, width: 64, aspect: "16:9", denoise: false, exposure: 0, wait: true }
const little = () => {
  const k = fresh()
  run(k, { op: "mesh.box", name: "caja", size: 0.6, at: [0, 0, 0.3] }, { op: "light.create", name: "sol", type: "sun", at: [2, -3, 4], lookAt: [0, 0, 0], power: 3 }, { op: "anim.tween", target: "caja", move: [1.5, 0, 0], turn: 90, axis: "z", start: 0, end: 1.25 })
  return k
}

test("render { video }: un MP4 con todos sus fotogramas y su portada, la hoja y los números", async () => {
  const k = little(), r: any = await k.render({ video: true, ...FAST, file: "renders/paseo" })
  assert.equal(r.status, "done", JSON.stringify(r.info))
  assert.ok(r.file.endsWith("paseo.mp4"))
  const mp4 = readFileSync(r.file), cover = readImage(Buffer.from(coverOf(mp4)!), "portada")
  assert.equal(framesIn(mp4), 31)
  assert.ok(cover.width >= 320 && cover.width * 9 === cover.height * 16, `${cover.width}×${cover.height}`)
  assert.deepEqual(r.info.video, { seconds: 1.292, fps: 24, size: [64, 36], frames: { done: 31, of: 31 }, loops: false, MB: r.info.video.MB })
  assert.deepEqual([r.info.sheet.length, r.info.sheet[0], r.info.sheet.at(-1)], [8, 0, 1.25])
  assert.equal(r.info.exposure.fixed, true)
  assert.deepEqual(r.info.problems.filter((p: any) => p.what !== "parpadea"), [])
  const sheet = readImage(r.png, "hoja")
  assert.ok(sheet.width > 4 * 64 && sheet.height > 2 * 36)
  // Mirar un trozo del que ya está hecho
  const part: any = await k.render({ job: r.job, times: { from: 0.5, to: 0.6, count: 3 } })
  assert.deepEqual(part.info.sheet, [0.5, 0.542, 0.583])
  await assert.rejects(async () => k.render({ times: [1] }), /vídeo por dentro/)
  // No queda nada a medias por ahí
  assert.deepEqual(readdirSync(join(k.root, ".kulture", "rodajes")), [])
})

test("un boceto cuenta lo mismo en un momento, y una vuelta empalma", async () => {
  const k = little(), r: any = await k.render({ video: { fps: 12 }, quality: "sketch", width: 96, wait: true })
  assert.deepEqual([r.status, r.info.video.frames.done, r.info.device], ["done", 16, "boceto"])
  run(k, { op: "anim.delete", target: "caja", all: true })
  const t: any = await k.render({ video: { seconds: 1, fps: 12 }, quality: "sketch", width: 96, wait: true })
  assert.deepEqual([t.info.video.turntable, t.info.video.loops, t.info.problems], [360, true, []])
  assert.match(t.info.warnings.join(" "), /vuelta alrededor/)
  // Con wait 0 se contesta ya, con dos bocetos para ver el encuadre
  const now: any = await k.render({ video: { seconds: 1 }, ...FAST, wait: 0 })
  assert.equal(now.status, "running")
  assert.match(now.info.warnings.join(" "), /bocetos del plano|Sigue rodando/)
  assert.equal(((await k.render({ job: now.job, wait: true })) as any).status, "done")
})

test("parado a medias, sigue por donde iba y sale el mismo archivo; si la escena cambia, empieza otro", async () => {
  const whole = readFileSync(((await little().render({ video: true, ...FAST })) as any).file)
  const k = little(), first: any = await k.render({ video: true, ...FAST, wait: 0 }), kept = () => readdirSync(join(k.root, ".kulture", "rodajes"))
  let half: any
  do half = await k.render({ job: first.job, wait: 0.01 })
  while (half.info.video.frames.done < 26)
  const stopped: any = await k.render({ job: first.job, cancel: true, wait: true })
  assert.equal(stopped.status, "cancelled")
  assert.match(stopped.info.warnings.join(" "), /sigue por donde iba/)
  assert.ok(stopped.info.video.frames.done < 31 && !existsSync(stopped.file ?? "nada"))
  assert.equal(kept().length, 1)
  // Un corte de luz a mitad de escribir el último
  const log = join(k.root, ".kulture", "rodajes", kept()[0]), b = readFileSync(log)
  writeFileSync(log, b.subarray(0, b.length - 7))
  // Y al día siguiente, en otro motor, el proyecto se abre del disco
  await k.io({ action: "save", file: "paseo" })
  const next = new Kulture(k.root)
  open.push(next)
  await next.io({ action: "open", file: "paseo" })
  const again: any = await next.render({ video: true, ...FAST })
  assert.match(again.info.warnings.join(" "), /24 fotogramas ya estaban hechos/)
  assert.equal(Buffer.compare(readFileSync(again.file), whole), 0)
  assert.deepEqual(again.info.sheet, ((await little().render({ video: true, ...FAST })) as any).info.sheet)
  assert.deepEqual(kept(), [])

  // Otra vez a medias, y ahora la caja es de otro color: lo hecho no vale
  const second: any = await k.render({ video: true, ...FAST, wait: 0 })
  do half = await k.render({ job: second.job, wait: 0.01 })
  while (half.info.video.frames.done < 26)
  await k.render({ job: second.job, cancel: true, wait: true })
  run(k, { op: "material.create", name: "rojo", color: "#c02020" }, { op: "material.assign", target: "caja", material: "rojo" })
  const other: any = await k.render({ video: true, ...FAST })
  assert.doesNotMatch((other.info.warnings ?? []).join(" "), /ya estaban hechos/)
})

test("un render suelto pasa delante y el vídeo sale entero; otro vídeo del mismo agente quita el de antes, y el de otro espera", async () => {
  const slow = { ...FAST, samples: 12, width: 96 }, whole = readFileSync(((await little().render({ video: { fps: 16 }, ...slow })) as any).file), k = little(), so = async (job: string): Promise<number> => ((await k.render({ job, wait: 0 })) as any).info.video.frames.done
  const film: any = await k.render({ video: { fps: 16 }, ...slow, wait: 0.05, agent: "ana" }), before = await so(film.job)
  // Llega a mitad de un fotograma: ese se corta, y no empieza otro hasta que acaba la imagen
  const still: any = await k.render({ width: 320, samples: 24, threads: 0, agent: "bea", wait: true }), after = await so(film.job)
  assert.equal(still.status, "done")
  assert.ok(after <= before + 6 && after < 21, `llevaba ${before} fotogramas y al acabar la imagen, ${after}`)
  const done: any = await k.render({ job: film.job, wait: true })
  assert.equal(done.status, "done")
  assert.equal(Buffer.compare(readFileSync(done.file), whole), 0)
  // `reuse` sigue siendo del render suelto, no del último fotograma
  assert.equal(((await k.render({ reuse: true, exposure: 1 })) as any).job, still.job)

  const one: any = await k.render({ video: true, ...FAST, wait: 0, agent: "ana" }), two: any = await k.render({ video: { fps: 12 }, ...FAST, wait: 0, agent: "ana" }), three: any = await k.render({ video: { fps: 8 }, ...FAST, agent: "bea" })
  assert.match(two.info.warnings.join(" "), new RegExp(`He parado ${one.job}`))
  assert.match(three.info.warnings.join(" "), new RegExp(`Espera a que acabe ${two.job}, de ana`))
  // Cuando acaba el tercero, el segundo, que iba delante, ya había acabado
  assert.deepEqual([(await k.render({ job: one.job, wait: 0 }) as any).status, (await k.render({ job: two.job, wait: 0 }) as any).status, three.status], ["cancelled", "done", "done"])
})

test("a un fotograma cortado por otro trabajo se le da otra vuelta, sin perderlo ni repetirlo", async () => {
  const k = little(), shot = plan(k.doc.state, { to: 0.5 }), real = createRenderer({ threads: 0 }), size = { width: 64, height: 36 }
  open.push(real)
  const film = async (cut: (call: number) => boolean): Promise<Buffer> => {
    let calls = 0
    const file = join(k.root, `${roots.length}-${Math.random()}.mp4`), renderer = { ...real, frame: async (...a: Parameters<typeof real.frame>) => (cut(++calls) ? null : real.frame(...a)) }
    const s = new Shoot({ state: k.doc.state, shot, ...size, render: { samples: 1, threads: 0, denoise: false, develop: { exposure: 0, tone: "agx", background: "#334455", floor: false } }, maxSeconds: 0, file, keep: join(k.root, "a-medias"), renderer, image: () => assert.fail() }, () => {})
    await s.done
    assert.deepEqual([s.status, s.frames, s.error], ["done", 13, null])
    return readFileSync(file)
  }
  assert.equal(Buffer.compare(await film((n) => n % 3 === 1), await film(() => false)), 0)
})

test("la exposición es la misma en todo el plano: si una luz se apaga, se ve apagarse", async () => {
  const k = little()
  run(k, { op: "anim.delete", target: "caja", all: true }, { op: "scene.environment", strength: 0.05 }, { op: "anim.tween", target: "sol", power: 0.2, start: 0, end: 1 })
  const r: any = await k.render({ video: { fps: 8 }, ...FAST, exposure: "auto", background: "#000000", camera: undefined })
  assert.equal(r.status, "done")
  assert.ok(r.info.light.max > 2.5 * r.info.light.min, JSON.stringify(r.info.light))
  assert.equal(r.info.exposure.fixed, true)
})

test("lo que no puede ser se dice con su arreglo", async () => {
  const k = little()
  for (const [req, why] of [
    [{ video: true, time: 1 }, /`video` y `time` no van juntos/], [{ video: true, background: "transparent" }, /no puede ser transparente/], [{ video: true, file: "a.png" }, /se guarda en \.mp4/], [{ file: "a.mp4" }, /se guarda en \.png/],
    [{ video: true, quality: "ultra" }, /sketch, preview/], [{ movie: true }, /¿Quisiste decir "video"\?$/], [{ video: true, view: "arriba" }, /Vistas: front/], [{ video: true, aspect: "ancho" }, /16:9/], [{ fps: 30 }, /Va dentro de `video`/], [{ video: true, camera: "nadie" }, /nadie/],
  ] as const) await assert.rejects(async () => k.render(req as any), (e: any) => why.test(`${e.message} ${e.details?.hint ?? ""}`) || assert.fail(`${JSON.stringify(req)}: ${e.message} ${e.details?.hint}`))
  // Y a quien lo busca donde no es se le dice dónde está
  await assert.rejects(async () => k.look({ video: true }), (e: any) => /render \{ video: true \}/.test(e.details.hint))
  await assert.rejects(async () => k.io({ action: "export", format: "mp4" }), (e: any) => /render \{ video: true \}/.test(e.details.hint))
  assert.match(JSON.stringify(k.help("video")), /render \{ video: true \}/)
})

test("video: { join } monta planos ya rodados: en orden, a su ritmo, fundidos donde se pide y con el sonido de la escena", async () => {
  const k = fresh(), W = 64, H = 36, dir = (name: string, n: number, color: number[], ramp = 0) => { const at = join(k.root, "proyectos", "planos", name); mkdirSync(at, { recursive: true }); for (let i = 0; i < n; i++) writeFileSync(join(at, `${String(i).padStart(4, "0")}.png`), encodePNG(W, H, Uint8Array.from({ length: W * H * 3 }, (_, j) => Math.min(255, color[j % 3] + ramp * i)), 3)) }
  dir("a", 24, [200, 20, 20]); dir("b", 48, [20, 20, 200]); dir("c", 24, [10, 10, 10], 8)
  run(k, { op: "sound.add", make: "chime", name: "campana", times: [0.5] })
  const r = await k.render({ video: { join: [{ file: "planos/a" }, { file: "planos/b", from: 0.5, to: 1.5, mix: 0.5 }, "planos/c"], fade: { out: 0.25 } }, file: "corto" } as any) as any
  assert.ok(r.ok, JSON.stringify(r.error))
  // 24 + 24 − 12 del fundido + 24
  assert.equal(r.info.video.frames, 60); assert.deepEqual(r.info.clips.map((c: any) => c.at), [0, 0.5, 1.5]); assert.ok(r.info.sound?.sounds.includes("campana"), JSON.stringify(r.info.sound))
  assert.equal(readMP4(readFileSync(r.file))!.frames.length, 60)
  const raw = spawnSync("ffmpeg", ["-v", "error", "-i", r.file, "-map", "0:v:0", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], { maxBuffer: 1 << 28 }).stdout
  const at = (i: number) => { const q = i * W * H * 3 + (H / 2 * W + W / 2) * 3; return [raw[q], raw[q + 1], raw[q + 2]] }, near = (i: number, want: number[], tol = 14) => at(i).forEach((v, c) => assert.ok(Math.abs(v - want[c]) <= tol, `fotograma ${i}: ${at(i)} y tenía que ser ${want}`))
  if (raw?.length) near(5, [200, 20, 20]), near(17, [118, 20, 102], 24), near(30, [20, 20, 200]), near(36, [10, 10, 10]), near(46, [90, 90, 90]), near(59, [0, 0, 0])
  // Una fila de más o de menos (669 y 670) no es otro tamaño; el canto se repite
  const odd = join(k.root, "proyectos", "planos", "e"); mkdirSync(odd); for (let i = 0; i < 4; i++) writeFileSync(join(odd, `${i}.png`), encodePNG(W, H - 1, new Uint8Array(W * (H - 1) * 3).fill(120), 3))
  const mixed = await k.render({ video: { join: ["planos/a", "planos/e"] }, file: "casi" } as any) as any; assert.equal(mixed.info.video.frames, 28)
  const tail = spawnSync("ffmpeg", ["-v", "error", "-i", mixed.file, "-map", "0:v:0", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], { maxBuffer: 1 << 28 }).stdout
  if (tail?.length) for (const y of [2, H - 1]) assert.ok(Math.abs(tail[(26 * H * W + y * W + 30) * 3] - 120) < 14, `fila ${y}: ${tail[(26 * H * W + y * W + 30) * 3]}`)
  const small = join(k.root, "proyectos", "planos", "d"); mkdirSync(small); for (let i = 0; i < 2; i++) writeFileSync(join(small, `${i}.png`), encodePNG(32, 18, new Uint8Array(32 * 18 * 3), 3))
  // Uno de otra medida se ajusta a la de la película
  assert.deepEqual((await k.render({ video: { join: ["planos/a", "planos/d"] }, file: "medidas" } as any) as any).info.size, [W, H])
  for (const [join, path] of [[[{ file: "planos/a", mix: 1 }], "video.join[0].mix"], [[{ file: "planos/a", to: 3 }], "video.join[0].to"], [[{ file: "nada" }], "video.join[0].file"], ["planos/a", "video.join"]] as const) {
    await assert.rejects(async () => k.render({ video: { join } } as any), (e: any) => (assert.equal(e.details?.path, path), true))
  }
})

test("un vídeo a una carpeta deja los fotogramas sueltos, no repite los que ya están y se monta después", async () => {
  const k = fresh()
  run(k, { op: "mesh.box", name: "caja", size: 0.5 }, { op: "anim.tween", target: "caja", move: [1, 0, 0], start: 0, duration: 0.3 }, { op: "camera.create", name: "cam", at: [0, -4, 0.5], lookAt: [0.3, 0, 0], active: true })
  const shoot = async () => { let r = await k.render({ video: { from: 0, to: 0.3, fps: 24 }, quality: "sketch", width: 96, file: "planos/uno/", wait: true } as any) as any; while (r.status === "running") r = await k.render({ job: r.job, wait: true } as any); return r }
  const r = await shoot(), dir = join(k.root, "proyectos", "planos", "uno"), all = () => readdirSync(dir).filter((f) => f.endsWith(".png")).sort()
  assert.equal(r.status, "done", JSON.stringify(r)); const n = all().length
  assert.equal(all()[0], "00001.png"); assert.ok(n >= 7 && n <= 9, String(n))
  const first = readImage(readFileSync(join(dir, "00001.png"))), last = readImage(readFileSync(join(dir, all().at(-1)!)))
  assert.equal(first.width, 96); assert.ok(first.data.some((v, i) => Math.abs(v - last.data[i]) > 40), "la caja se ha movido")
  // Se borra uno: solo se rehace ese
  const others = readFileSync(join(dir, "00002.png")); rmSync(join(dir, "00004.png")); writeFileSync(join(dir, "00002.png"), readFileSync(join(dir, "00001.png")))
  await shoot(); assert.equal(all().length, n); assert.ok(!readFileSync(join(dir, "00002.png")).equals(others), "los que ya están se respetan")
  const film = await k.render({ video: { join: ["planos/uno"] }, file: "dos" } as any) as any; assert.equal(film.info.video.frames, n)
})

test("un rodaje no se va quedando con las poses de los fotogramas pasados", async () => {
  const k = fresh()
  run(k, { op: "rig.create", name: "tubo", template: "chain", from: [0, 0, 0], to: [0, 0, 1], count: 4 }, { op: "mesh.cylinder", name: "carne", radius: 0.08, height: 1, segments: 12, at: [0, 0, 0.5] }, { op: "rig.bind", target: "carne", rig: "tubo" })
  const bone = [...k.doc.state.objects.values()].find((o) => o.name === "tubo")!.rig!.bones[1].name
  run(k, { op: "anim.pose", target: "tubo", bones: { [bone]: { rotate: [60, 0, 0] } }, start: 0, duration: 0.8 }, { op: "camera.create", name: "cam", at: [0, -3, 0.5], lookAt: [0, 0, 0.5], active: true })
  let r = await k.render({ video: { from: 0, to: 0.8, fps: 24 }, quality: "sketch", width: 96, file: "planos/tubo/", wait: true } as any) as any
  while (r.status === "running") r = await k.render({ job: r.job, wait: true } as any)
  assert.equal(r.status, "done", JSON.stringify(r))
  const dir = join(k.root, "proyectos", "planos", "tubo"), all = readdirSync(dir).filter((f) => f.endsWith(".png")).sort(), a = readImage(readFileSync(join(dir, all[0]))), b = readImage(readFileSync(join(dir, all.at(-1)!)))
  assert.ok(all.length >= 19 && a.data.some((v, i) => Math.abs(v - b.data[i]) > 40), "el tubo se ha doblado")
  // Veinte fotogramas y una pieza con pose: sin soltarlas quedaban veinte (y la ropa de un personaje, 11 GB)
  assert.ok(posesKept() <= 6, `se han quedado ${posesKept()} poses`)
})
